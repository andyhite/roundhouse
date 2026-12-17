// The tabs the loop's sessions run in (src/loop/loop.ts): opening one in the loop's Tern session, cleaning up after a
// launch tern refused, and the status a session's omp exited with. makeTabs(deps) is called once by the loop, which passes
// the effects it uses: session (the Tern session named by --session), view() (the loop's makeTernView, made just before
// recovery), run and must (commands), spawn (each `tern wait`), root and env (where and with what they run), time and ms
// (the clock and its test scale), gone() (the loop has exited), alert and cleanups (what an exit ends). It returns
// openTab, sessionBlocks, closeTab and exitCode, and changed(id), which the view calls when an event or a fresh read
// touched a tab (every tab when id is undefined).
import { readFileSync } from "node:fs";

export function makeTabs({ session: ternSession, view, run, must, spawn, root, env, time, ms, gone, alert, cleanups }) {
	const inSession = (s) => s.name === ternSession;
	const wakers = new Map(); // tab → what wakes its exitCode wait when an event or a fresh read touched it
	const changed = (id) => { for (const [tab, wake] of wakers) if (id === undefined || tab === id) wake(); };
	// A tab in the session whose program is command (argv: Tern runs it with $SHELL -c), its block id. --keep-open
	// keeps it once omp exits: a session that exits 0 has it closed by finalize, a failed one leaves it to read. The
	// first launch makes the session (as tern-kata's worker does). A new session that loses a race to another maker
	// becomes a new tab after all, unless tern made ours before it failed (made(): the blocks it left for this launch),
	// so omp never runs twice; a tab that tern refuses in a session the view still lists (gone since) makes the session again.
	// After a Tern restart, Tern runs the tab's omp again in the same block, without its env; the loop adopts that omp (see
	// launch's command for why, and how the session gets its env back).
	async function openTab(cwd, command, made) {
		const make = async (what) => String(JSON.parse(await must(["tern", "new", what, ternSession, "--cwd", cwd, "--keep-open", "--json", "--", ...command])).block);
		const exists = async () => JSON.parse(await must(["tern", "inspect", "--json"])).sessions.some(inSession); // only once tern refused
		let tab = null;
		if (view().hasSession(ternSession)) try { tab = await make("tab"); } catch (e) { if (await exists()) throw e; }
		if (tab === null) try { tab = await make("session"); } catch (e) { if (!(await exists())) throw e; tab = (await made())[0] ?? await make("tab"); }
		view().add(tab, ternSession);
		return tab;
	}
	// This session's blocks, as tern inspect lists them: only to clean up after a launch tern refused.
	async function sessionBlocks() {
		const { sessions } = JSON.parse(await must(["tern", "inspect", "--json"]));
		return sessions.find(inSession)?.tabs.flatMap((t) => t.blocks) ?? [];
	}
	// Abandoning a launch: a tab that won't close is reported with its id, never dropped.
	async function closeTab(tab, id) {
		const r = await run(["tern", "close", tab]);
		if (r.code) alert(`couldn't close tab ${tab} (${id}): ${r.err || r.out || `status ${r.code}`}. Close it yourself.`);
	}
	const waits = new Set(); // the running `tern wait` children: an exiting loop ends them
	cleanups.push(() => { for (const p of waits) p.kill(); });
	// One `tern wait <tab> --until exit --json`: the status its JSON names (-1 when it names none), or null when it
	// printed none, as a wait that failed does (the block closed or unknown, Tern gone or restarting).
	async function ternWait(tab) {
		if (gone()) return new Promise(() => {});
		const p = spawn(["tern", "wait", tab, "--until", "exit", "--json"], { cwd: root, env, stdin: "ignore", stdout: "pipe", stderr: "ignore" });
		waits.add(p);
		try {
			const [out] = await Promise.all([new Response(p.stdout).text(), p.exited]);
			const r = JSON.parse(out);
			return r && typeof r === "object" && "block" in r ? (Number.isInteger(r.status) ? r.status : -1) : null;
		} catch { return null; } finally { waits.delete(p); }
	}
	// The status the session's omp exited with, as `tern wait` reports it (a tab kept open answers even after the fact,
	// so a restarted loop asks the same way), or -1 once the view says the tab is gone with no status given. A wait
	// that ends without one while the tab is still there (Tern restarted and is running its command again, or tern
	// failed) asks again once an event or fresh read touches the tab, or in 2 s.
	async function exitCode(rec) {
		if (rec.statusFile) return typedExit(rec);
		try {
			for (;;) {
				const status = await ternWait(rec.tab);
				if (status !== null) return status;
				if (view().block(rec.tab) === undefined) return -1;
				await Promise.race([time.sleep(ms(2000)), new Promise((r) => wakers.set(rec.tab, r))]);
			}
		} finally { wakers.delete(rec.tab); }
	}
	// A run an older loop typed into a shell tab: its command line wrote omp's status to rec.statusFile, read every
	// 2 s (sooner when an event touches the tab), or -1 once the tab is gone and none came.
	// ponytail: only for runs started before omp became the tab's program (sp08); drop once none can still be running.
	async function typedExit(rec) {
		const read = () => { try { const t = readFileSync(rec.statusFile, "utf8").trim(); return /^-?\d+$/.test(t) ? Number(t) : null; } catch { return null; } };
		try {
			for (;;) {
				await Promise.race([time.sleep(ms(2000)), new Promise((r) => wakers.set(rec.tab, r))]);
				const code = read(), b = view().block(rec.tab);
				if (code !== null) return code;
				if (b !== null && (!b || b.exited != null)) { await time.sleep(ms(2000)); return read() ?? -1; }
			}
		} finally { wakers.delete(rec.tab); }
	}
	return { openTab, sessionBlocks, closeTab, exitCode, changed };
}
