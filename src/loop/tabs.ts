// The tabs the loop's sessions run in (src/loop/loop.ts): opening one in the loop's Tern session, cleaning up after a
// launch tern refused, and the status a session's omp exited with. makeTabs(deps) is called once by the loop, which passes
// the effects it uses: session (the Tern session named by --session), view() (the loop's makeTernView, made just before
// recovery), run and must (commands), spawn (each `tern wait`), root and env (where and with what they run), time and ms
// (the clock and its test scale), gone() (the loop has exited), alert and cleanups (what an exit ends). It returns
// openTab, sessionBlocks, closeTab and exitCode, and changed(id), which the view calls when an event or a fresh read
// touched a tab (every tab when id is undefined).
import { readFileSync } from "node:fs";
import { isObject } from "../config/load.ts";
import type { Must, Run, LoopTime } from "./types.ts";
import type { RunRecord } from "./records.ts";

// What the loop's Tern view (src/integrations/tern-view.ts) answers: block() is the block as Tern shows it, undefined once it
// is gone and null while nothing is known; windows() is null while nothing is known.
export interface TernBlock { id?: unknown; exited?: number | null }
export interface TernViewApi {
	hasSession(name: string): boolean;
	add(tab: string, session: string): void;
	block(tab: string): TernBlock | null | undefined;
	known(): boolean;
	ids(): string[];
	windows(): number | null;
}
// A block of a tern inspect listing: its id and the folder it runs in.
export interface SessionBlock { id: string; cwd: string }
// The child `tern wait` runs as: bun's subprocess, or a test's stand-in.
export interface WaitChild { stdout: ReadableStream<Uint8Array>; exited: Promise<unknown>; kill(): unknown }
export type SpawnWait = (cmd: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; stdin: "ignore"; stdout: "pipe"; stderr: "ignore" }) => WaitChild;

export interface TabsDeps {
	session: string; view: () => TernViewApi; run: Run; must: Must; spawn: SpawnWait; root: string; env: NodeJS.ProcessEnv;
	time: Pick<LoopTime, "sleep">; ms: (n: number) => number; gone: () => boolean; alert: (text: string) => void; cleanups: (() => void)[];
}
export interface Tabs {
	openTab(cwd: string, command: string[], made: () => Promise<string[]>): Promise<string>;
	sessionBlocks(): Promise<SessionBlock[]>;
	closeTab(tab: string, id: string): Promise<void>;
	exitCode(rec: Pick<RunRecord, "tab" | "statusFile">): Promise<number>;
	changed(id?: string): void;
}

// `tern inspect --json`'s sessions: the name of each, and the blocks of its tabs.
interface InspectedSession { name: string; blocks: SessionBlock[] }
function inspected(text: string): InspectedSession[] {
	const r: unknown = JSON.parse(text);
	if (!isObject(r) || !Array.isArray(r.sessions)) throw new Error("tern inspect printed no sessions");
	return r.sessions.flatMap((s): InspectedSession[] => {
		if (!isObject(s) || typeof s.name !== "string") return [];
		const tabs: unknown[] = Array.isArray(s.tabs) ? s.tabs : [];
		const blocks = tabs.flatMap((t): unknown[] => (isObject(t) && Array.isArray(t.blocks) ? t.blocks : []));
		return [{ name: s.name, blocks: blocks.flatMap((b): SessionBlock[] => (isObject(b) ? [{ id: String(b.id), cwd: typeof b.cwd === "string" ? b.cwd : "" }] : [])) }];
	});
}

export function makeTabs({ session: ternSession, view, run, must, spawn, root, env, time, ms, gone, alert, cleanups }: TabsDeps): Tabs {
	const inSession = (s: InspectedSession) => s.name === ternSession;
	const wakers = new Map<string, () => void>(); // tab → what wakes its exitCode wait when an event or a fresh read touched it
	const changed = (id?: string) => { for (const [tab, wake] of wakers) if (id === undefined || tab === id) wake(); };
	// A tab in the session whose program is command (argv: Tern runs it with $SHELL -c), its block id. --keep-open
	// keeps it once omp exits: a session that exits 0 has it closed by finalize, a failed one leaves it to read. The
	// first launch makes the session (as tern-kata's worker does). A new session that loses a race to another maker
	// becomes a new tab after all, unless tern made ours before it failed (made(): the blocks it left for this launch),
	// so omp never runs twice; a tab that tern refuses in a session the view still lists (gone since) makes the session again.
	// After a Tern restart, Tern runs the tab's omp again in the same block, without its env; the loop adopts that omp (see
	// launch's command for why, and how the session gets its env back).
	async function openTab(cwd: string, command: string[], made: () => Promise<string[]>): Promise<string> {
		const make = async (what: string): Promise<string> => {
			const r: unknown = JSON.parse(await must(["tern", "new", what, ternSession, "--cwd", cwd, "--keep-open", "--json", "--", ...command]));
			if (!isObject(r)) throw new Error("tern new printed no block");
			return String(r.block);
		};
		const exists = async () => inspected(await must(["tern", "inspect", "--json"])).some(inSession); // only once tern refused
		let tab: string | null = null;
		if (view().hasSession(ternSession)) try { tab = await make("tab"); } catch (e) { if (await exists()) throw e; }
		if (tab === null) try { tab = await make("session"); } catch (e) { if (!(await exists())) throw e; tab = (await made())[0] ?? await make("tab"); }
		view().add(tab, ternSession);
		return tab;
	}
	// This session's blocks, as tern inspect lists them: only to clean up after a launch tern refused.
	async function sessionBlocks(): Promise<SessionBlock[]> {
		return inspected(await must(["tern", "inspect", "--json"])).find(inSession)?.blocks ?? [];
	}
	// Abandoning a launch: a tab that won't close is reported with its id, never dropped.
	async function closeTab(tab: string, id: string): Promise<void> {
		const r = await run(["tern", "close", tab]);
		if (r.code) alert(`couldn't close tab ${tab} (${id}): ${r.err || r.out || `status ${r.code}`}. Close it yourself.`);
	}
	const waits = new Set<WaitChild>(); // the running `tern wait` children: an exiting loop ends them
	cleanups.push(() => { for (const p of waits) p.kill(); });
	// One `tern wait <tab> --until exit --json`: the status its JSON names (-1 when it names none), or null when it
	// printed none, as a wait that failed does (the block closed or unknown, Tern gone or restarting).
	async function ternWait(tab: string): Promise<number | null> {
		if (gone()) return new Promise(() => {});
		const p = spawn(["tern", "wait", tab, "--until", "exit", "--json"], { cwd: root, env, stdin: "ignore", stdout: "pipe", stderr: "ignore" });
		waits.add(p);
		try {
			const [out] = await Promise.all([new Response(p.stdout).text(), p.exited]);
			const r: unknown = JSON.parse(out);
			return isObject(r) && "block" in r ? (typeof r.status === "number" && Number.isInteger(r.status) ? r.status : -1) : null;
		} catch { return null; } finally { waits.delete(p); }
	}
	// The status the session's omp exited with, as `tern wait` reports it (a tab kept open answers even after the fact,
	// so a restarted loop asks the same way), or -1 once the view says the tab is gone with no status given. A wait
	// that ends without one while the tab is still there (Tern restarted and is running its command again, or tern
	// failed) asks again once an event or fresh read touches the tab, or in 2 s.
	async function exitCode(rec: Pick<RunRecord, "tab" | "statusFile">): Promise<number> {
		const tab = rec.tab;
		if (tab === null) return -1; // a run with no tab has no omp to wait on
		if (rec.statusFile) return typedExit(rec.statusFile, tab);
		try {
			for (;;) {
				const status = await ternWait(tab);
				if (status !== null) return status;
				if (view().block(tab) === undefined) return -1;
				await Promise.race([time.sleep(ms(2000)), new Promise<void>((r) => wakers.set(tab, r))]);
			}
		} finally { wakers.delete(tab); }
	}
	// A run an older loop typed into a shell tab: its command line wrote omp's status to rec.statusFile, read every
	// 2 s (sooner when an event touches the tab), or -1 once the tab is gone and none came.
	// ponytail: only for runs started before omp became the tab's program (sp08); drop once none can still be running.
	async function typedExit(statusFile: string, tab: string): Promise<number> {
		const read = () => { try { const t = readFileSync(statusFile, "utf8").trim(); return /^-?\d+$/.test(t) ? Number(t) : null; } catch { return null; } };
		try {
			for (;;) {
				await Promise.race([time.sleep(ms(2000)), new Promise<void>((r) => wakers.set(tab, r))]);
				const code = read(), b = view().block(tab);
				if (code !== null) return code;
				if (b !== null && (!b || b.exited != null)) { await time.sleep(ms(2000)); return read() ?? -1; }
			}
		} finally { wakers.delete(tab); }
	}
	return { openTab, sessionBlocks, closeTab, exitCode, changed };
}
