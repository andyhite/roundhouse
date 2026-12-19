// The Tern execution host (src/loop/host.ts's ExecutionHost): each session runs as the program of a visible tab in the
// loop's Tern session (--session) of one window key (window: TERN_WINDOW_KEY when the loop started, else the first
// window's ""). Every tern call names that key (--window), so it reaches the same window's sessions however
// the loop was started (a pane that moved windows, the plugin's host). makeTernHost(deps) is called once by the loop,
// which passes session, window, platform and tool (what the tab's program is: tabProgram), run and must (commands),
// spawn (each `tern wait`, and the view's `tern events` child), root and env (where and with what they run), time, ms
// and after (the clock, its test scale and its timers), gone() (the loop has exited), alert, broke(why) (the events
// child ended) and cleanups (what an exit ends). start() makes the view the loop's recovery reads (makeTernView: tern
// inspect, kept current by tern events), before any other call; view() is it, for what only Tern has.
import { readFileSync } from "node:fs";
import { isObject } from "../config/load.ts";
import { LAUNCH_VAR } from "../loop/host.ts";
import type { Attempt, ExecutionHost, Identity, Presence } from "../loop/host.ts";
import type { RunRecord } from "../loop/records.ts";
import { tabProgram } from "../loop/sessions.ts";
import { flagOf, messageOf } from "../loop/types.ts";
import type { LoopTime, Must, Run } from "../loop/types.ts";
import { makeTernView } from "./tern-view.ts";
import type { TernSpawn, TernView } from "./tern-view.ts";

// A block of a tern inspect listing: its id, the folder it runs in, the session it is in (null: parked, in no tab), its
// command (args joined: "" when tern lists none) and the launch token that carries (null: none, or a command tern doesn't show).
export interface SessionBlock { id: string; cwd: string; session: string | null; command: string; token: string | null }
// The child `tern wait` runs as: bun's subprocess, or a test's stand-in.
export interface WaitChild { stdout: ReadableStream<Uint8Array>; exited: Promise<unknown>; kill(): unknown }
export type SpawnWait = (cmd: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; stdin: "ignore"; stdout: "pipe"; stderr: "ignore" }) => WaitChild;

export interface TernHostDeps {
	session: string; window: string; platform: NodeJS.Platform; tool: string; root: string; env: NodeJS.ProcessEnv;
	run: Run; must: Must; spawn: SpawnWait & TernSpawn;
	time: Pick<LoopTime, "sleep">; ms: (n: number) => number; after: (fn: () => void, ms: number) => unknown;
	gone: () => boolean; alert: (text: string) => void; broke: (why: string) => void; cleanups: (() => void)[];
}
export interface TernHost extends ExecutionHost { start(): Promise<void>; view(): TernView }

// A block's command, its args as tern inspect lists them (`env … ROUNDHOUSE_LAUNCH=<token> … omp …`), and the launch token in it.
// shortcut: on Windows the variables are in the launcher's env file, not the command, so no block carries one; read the file if that matters
const commandOf = (args: unknown): string => (Array.isArray(args) ? args.map(String).join(" ") : "");
const tokenIn = (command: string): string | null => new RegExp(`(?:^|\\s)${LAUNCH_VAR}=([\\w-]+)`).exec(command)?.[1] ?? null;

// `tern inspect --json`: its sessions' names, and its blocks: those in a session's tabs, and the parked ones (detached, in
// no tab), alive all the same.
export function inspected(text: string): { names: string[]; blocks: SessionBlock[] } {
	const r: unknown = JSON.parse(text);
	if (!isObject(r) || !Array.isArray(r.sessions)) throw new Error("tern inspect printed no sessions");
	const block = (session: string | null) => (b: unknown): SessionBlock[] => { if (!isObject(b)) return []; const command = commandOf(b.args); return [{ id: String(b.id), cwd: typeof b.cwd === "string" ? b.cwd : "", session, command, token: tokenIn(command) }]; };
	const sessions = r.sessions.flatMap((s) => (isObject(s) && typeof s.name === "string" ? [{ name: s.name, tabs: Array.isArray(s.tabs) ? s.tabs : [] }] : []));
	const inTabs = sessions.flatMap((s) => s.tabs.flatMap((t): unknown[] => (isObject(t) && Array.isArray(t.blocks) ? t.blocks : [])).flatMap(block(s.name)));
	return { names: sessions.map((s) => s.name), blocks: [...inTabs, ...(Array.isArray(r.detached) ? r.detached.flatMap(block(null)) : [])] };
}
// A launch whose outcome can't be told: tern may have made its tab (src/loop/host.ts's unknown).
const uncertain = (why: string): Error => Object.assign(new Error(why), { unknown: true });
// What a tern refusal says of Tern itself (docs/standalone/parking.md#telling-the-states-apart): its session daemon isn't
// running (daemon), no window has the host's key (window: a key other than the first's needs its window open), or the
// block is gone (pane: a dead pane, closed); null when it says none of those. The first two prove tern made nothing.
export type TernFault = "daemon" | "window" | "pane";
export const faultOf = (text: string): TernFault | null =>
	/no Tern is running/.test(text) ? "daemon" : /no window has key/.test(text) ? "window" : /no block is called/.test(text) ? "pane" : null;
const nothingMade = (e: unknown): boolean => { const f = faultOf(messageOf(e)); return f === "daemon" || f === "window"; };

// Whether a host on window key window and daemon socket daemon (null: Tern's default, which roundhouse can't name)
// reaches a launch's target: true, false, or null when it can't tell. An attempt recorded before targets has only its
// instance, `<session>` or `<session> (window <key>)`, whose session may itself end in such a suffix: a bare name was
// the first window's, a suffixed one either's, and neither names a daemon.
export function reachesTarget(window: string, daemon: string | null, { instance, target }: Pick<Attempt, "instance" | "target">): boolean | null {
	if (target === undefined) {
		const suffix = /.*\(window (.*)\)$/.exec(instance)?.[1]; // the last suffix: a tab was on the first window or this one
		return window === "" || window === suffix ? null : false;
	}
	const w = target.window, d = target.daemon;
	if (typeof w !== "string" || (typeof d !== "string" && d !== null)) return null; // not a target this host recorded
	if (w !== window) return false;
	if (d === daemon) return true;
	return d === null || daemon === null ? null : false;
}
// Whether a block's command shows it is the attempt's: its launch token when it carries one, else (a Tern that restored it
// without its env, or Windows) every mark; neither (a shell, another program in a reused id) never is.
export function identifies(command: string, { token, marks }: Identity): boolean {
	const has = tokenIn(command);
	return has ? has === token : marks.length > 0 && marks.every((m) => command.includes(m));
}

export function makeTernHost({ session: ternSession, window, platform, tool, root, env, run, must, spawn, time, ms, after, gone, alert, broke, cleanups }: TernHostDeps): TernHost {
	// The daemon every tern call reaches: its socket as the env names it (TERN_DAEMON_SOCKET, else a pane's
	// TERN_PANE_SOCKET), never its pid, which a restart changes. null: Tern's default socket.
	const daemon = env.TERN_DAEMON_SOCKET || env.TERN_PANE_SOCKET || null;
	// Every tern call names the host's window key: TERN_PANE and TERN_WINDOW_KEY are only defaults, and a key no window
	// has falls back to the first window's sessions unless --window names it.
	const W = ["--window", window];
	let tern: TernView | null = null;
	// What the last launch tern refused for waited on (daemon or window), which ready() and waiting follow.
	let waitingOn: "daemon" | "window" = "window";
	const view = (): TernView => { if (!tern) throw new Error("Tern's view isn't made yet"); return tern; };
	const listing = async () => inspected(await must(["tern", "inspect", "--json", ...W]));
	const wakers = new Map<string, () => void>(); // tab → what wakes its exit wait when an event or a fresh read touched it
	const changed = (id?: string) => { for (const [tab, wake] of wakers) if (id === undefined || tab === id) wake(); };

	async function start(): Promise<void> {
		tern = makeTernView({ spawn, env, cwd: root, window, after, ms, inspect: async () => JSON.parse(await must(["tern", "inspect", "--json", ...W])), changed, broke });
		cleanups.push(() => tern?.close());
		await tern.ready;
	}

	// A tab in the session whose program is command (argv: Tern runs it with $SHELL -c), its block id. --keep-open
	// keeps it once omp exits: a session that exits 0 has it closed by finalize, a failed one leaves it to read. The
	// first launch makes the session (as tern-kata's worker does). A new session that loses a race to another maker
	// becomes a new tab after all, unless tern made ours before it failed (ours(): the blocks carrying this launch's
	// token), so omp never runs twice; a tab that tern refuses in a session the view still lists (gone since) makes the
	// session again. A tern new that timed out is never followed by another: tern may still open it (runs reconcile it
	// by the token).
	// After a Tern restart, Tern runs the tab's omp again in the same block, without its env; the loop adopts that omp (see
	// the omp harness's invocation for why, and how the session gets its env back).
	async function openTab(cwd: string, command: string[], ours: () => Promise<{ names: string[]; ids: string[] }>): Promise<string> {
		const make = async (what: string): Promise<string> => {
			const r: unknown = JSON.parse(await must(["tern", "new", what, ternSession, "--cwd", cwd, "--keep-open", "--json", ...W, "--", ...command]));
			if (!isObject(r)) throw new Error("tern new printed no block");
			return String(r.block);
		};
		let tab: string | null = null;
		if (view().hasSession(ternSession)) try { tab = await make("tab"); } catch (e) {
			if (flagOf(e, "timedOut") || nothingMade(e)) throw e;
			const l = await ours();
			if (l.names.includes(ternSession) || l.ids.length) throw e; // refused in a session that's there: the caller cleans up
		}
		if (tab === null) try { tab = await make("session"); } catch (e) {
			if (flagOf(e, "timedOut") || nothingMade(e)) throw e;
			const l = await ours();
			if (l.ids.length > 1) throw uncertain(`${messageOf(e)}; tabs ${l.ids.join(", ")} all carry its launch token`);
			if (!l.names.includes(ternSession) && !l.ids.length) throw e;
			tab = l.ids[0] ?? await make("tab");
		}
		view().add(tab, ternSession);
		return tab;
	}
	// What tern made for a launch is only ever known by its launch token: a tab at the worktree without it (a shell you
	// opened there, another launch's tab) is never adopted, closed or followed. A launch tern refused closes the tabs
	// carrying the token; when that can't be proven done (tern couldn't be asked, a tab wouldn't close, or the token
	// can't be seen) it throws unknown, as a timeout throws timedOut: the runs reconcile it by the token, never by
	// launching again or releasing the claim.
	async function launch({ cwd, invocation, id }: Parameters<ExecutionHost["launch"]>[0]): Promise<string> {
		const token = invocation.vars[LAUNCH_VAR];
		const ours = async (): Promise<{ names: string[]; ids: string[] }> => {
			// shortcut: on Windows no block shows its token (tokenIn), so nothing tern made can be told apart; identify by the run's env file if Windows matters
			if (!token || platform === "win32") throw uncertain(`tern's tabs don't show the launch token of ${id} here, so whether tern made one can't be told`);
			let l: { names: string[]; blocks: SessionBlock[] };
			try { l = await listing(); } catch (e) { throw uncertain(`tern couldn't be asked whether it made a tab for ${id} (${messageOf(e)})`); }
			return { names: l.names, ids: l.blocks.filter((b) => b.token === token).map((b) => b.id) };
		};
		try {
			return await openTab(cwd, tabProgram(platform, invocation.vars, invocation.envFile, invocation.argv, tool), ours);
		} catch (e) {
			if (flagOf(e, "timedOut") || flagOf(e, "unknown")) throw e; // tern may have opened it, with omp in it
			const why = messageOf(e);
			// No daemon, or no window with the host's key: tern made nothing, and launches once it's back (ready()).
			const fault = faultOf(why);
			if (fault === "daemon" || fault === "window") { waitingOn = fault; throw Object.assign(new Error(why), { notReady: true }); }
			let left: string[];
			try { left = (await ours()).ids; } catch (e2) { throw uncertain(`${why}; ${messageOf(e2)}`); }
			for (const b of left) {
				const r = await run(["tern", "close", b, ...W]).catch((e2: unknown) => ({ code: 1, out: "", err: messageOf(e2) }));
				if (r.code) throw uncertain(`${why}; tab ${b} in session ${ternSession} carries its launch token and wouldn't close: ${r.err.trim() || r.out.trim() || `status ${r.code}`}`);
			}
			waitingOn = "window";
			throw Object.assign(new Error(why), { notReady: view().windows(window) === 0 });
		}
	}
	async function carrying(token: string): Promise<string[]> {
		const found = (await listing()).blocks.filter((b) => b.token === token);
		for (const b of found) if (b.session !== null) view().add(b.id, b.session);
		return found.map((b) => b.id);
	}
	// The blocks at one of dirs in the loop's session, and the parked ones (a worker you parked: inspect names no session
	// for it), named for the human and never adopted.
	const at = async (dirs: string[]) => (await listing()).blocks.filter((b) => (b.session === ternSession || b.session === null) && dirs.includes(b.cwd)).map((b) => b.id);
	// A tab that's there, running or exited (kept open, its status still to be had), is a record from before attempts'
	// (no token: its tab is all it has). A token-bearing attempt's tab is its own only on positive evidence: its command
	// carries the token or, without one (a Tern that restored it without its env, or Windows), every mark; another
	// launch's token or neither (a shell, another program in a reused id) is other. The view's block shows its command
	// once a read listed it; a block it knows nothing of, or only as a pane_spawned event or add() left it, is asked of
	// tern inspect afresh.
	async function presence(tab: string, { token, marks }: Identity): Promise<Presence> {
		const b = view().block(tab);
		if (b === undefined) return "gone";
		if (!token) return b === null ? "unknown" : "there";
		let command: string;
		if (b !== null && Array.isArray(b.args)) command = commandOf(b.args);
		else {
			let fresh: SessionBlock | undefined;
			try { fresh = (await listing()).blocks.find((x) => x.id === tab); } catch { return "unknown"; }
			if (!fresh) return "gone";
			command = fresh.command;
		}
		return identifies(command, { token, marks }) ? "there" : "other";
	}
	// Abandoning a launch: a tab that won't close is reported with its id, never dropped; one already gone (a dead pane) is closed.
	async function abandon(tab: string, id: string): Promise<void> {
		const r = await run(["tern", "close", tab, ...W]);
		if (r.code && faultOf(r.err) !== "pane") alert(`couldn't close tab ${tab} (${id}): ${r.err || r.out || `status ${r.code}`}. Close it yourself.`);
	}
	async function label(tab: string, name: string): Promise<string | null> {
		const r = await run(["tern", "rename", tab, name, ...W]);
		return r.code ? r.err.trim() || r.out.trim() || `status ${r.code}` : null;
	}

	const waits = new Set<WaitChild>(); // the running `tern wait` children: an exiting loop ends them
	cleanups.push(() => { for (const p of waits) p.kill(); });
	// One `tern wait <tab> --until exit --json`: the status its JSON names (-1 when it names none), or null when it
	// printed none, as a wait that failed does (the block closed or unknown, Tern gone or restarting).
	async function ternWait(tab: string): Promise<number | null> {
		if (gone()) return new Promise(() => {});
		const p = spawn(["tern", "wait", tab, "--until", "exit", "--json", ...W], { cwd: root, env, stdin: "ignore", stdout: "pipe", stderr: "ignore" });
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
	async function exit(rec: Pick<RunRecord, "tab" | "statusFile">): Promise<number> {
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

	const daemonWait = { what: "Tern", why: "Tern's session daemon isn't running", back: "Tern is running again" };
	const windowWait = { what: window === "" ? "a Tern window" : `Tern window ${window}`, why: window === "" ? "Tern couldn't open a tab while none is open" : `Tern can't open a tab while no window has key ${window}`, back: window === "" ? "A Tern window is open" : `Tern window ${window} is open` };
	return {
		kind: "tern", instance: window === "" ? ternSession : `${ternSession} (window ${window})`, target: { window, daemon }, transport: "terminal", noun: "tab",
		place: window === "" ? `session ${ternSession}` : `session ${ternSession} of window ${window}`, adoptsLegacy: true,
		start, view, launch, carrying, at, presence, exit, label, abandon,
		// A launch on another window key's sessions, or on another daemon, is out of reach: its tab would read as gone
		// here. The session name may change (a renamed project) without moving a tab.
		reaches: (attempt) => reachesTarget(window, daemon, attempt),
		close: async (tab) => { const r = await run(["tern", "close", tab, ...W]); if (r.code && faultOf(r.err) !== "pane") throw new Error(r.err.trim() || r.out.trim() || `status ${r.code}`); },
		// Waiting on the daemon: it answers again. On a window: one with the host's key is open.
		ready: () => { const w = view().windows(window); return w === null ? null : waitingOn === "daemon" || w > 0; },
		get waiting() { return waitingOn === "daemon" ? daemonWait : windowWait; },
	};
}
