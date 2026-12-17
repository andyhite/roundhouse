// roundhouse tower [--watch] [--agents JSON] [--asked JSON] [--seen JSON] [--names JSON] [--interactive JSON] [--project DIR]... [--keep DIR]... [--wanted DIR]... [--outage WHY] | --forget DIR...: what
// the Tern plugin shows (the roundhouse.loops block, the status line, the toasts for its notices);
// tern/host/main.luau runs it as one long-lived --watch (below), with the projects listed in the block (--project, each a main checkout),
// the loops the block stopped (--keep), the listed projects it keeps running (--wanted: one whose loop isn't
// up shows as starting), the projects' display names (--names, { [dir]: name }: shown in place of the folder's name, here
// and in every toast and status-line segment drawn from it; a blank one is the folder's name) and, as --agents, --asked and --interactive, the window's { [pane]: agent state },
// { [pane]: what a waiting agent asked } and { [pane]: { cwd, managed } } (src/tower/dojo.ts). Read-only but for its snapshot: src/tower/collect.ts reads the repos and keeps it; --forget DIR
// (the host's Remove) deletes a project's entry and nothing else. --outage WHY (the host passes it, alone or with
// --project, when this command itself failed) runs nothing: it draws the kept snapshot, every repo stale with WHY as
// the error. Prints towerView's JSON (src/tower/tower-view.ts), the repos in --project's order (the block's kv order:
// the user's, by drag or ⌥↑/⌥↓), then the rest by name.
// --watch (first) prints that answer for its inputs, then another whenever its inputs or a read repo's state change, until
// stdin ends. Each stdin line is new inputs, { at, args } (args: the flags above after `tower`), answered at once; each
// answer carries `at`, that of the last line read before it started (0: the argv's), so the host can tell an answer that
// started after something it sent. A read repo's `.git/roundhouse/` (its common dir, until that exists) is watched
// (fs.watch, recursive): a change answers again 100 ms later, changes meanwhile folded into that one. What no file there
// shows (kata's labels, a dead pid, the listed projects) comes with the host's next line: it sends its inputs every 10 s.
// --seen is the answer before's `seen` (towerView's toast is what's new since; without it, as at the host's first watcher,
// the first answer only learns); a watcher carries each answer's seen to its next, whatever its lines' args say. An outage
// answer raises no toast: what it draws is old.
import { existsSync, watch as fsWatch } from "node:fs";
import type { FSWatcher } from "node:fs";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { isObject } from "../config/load.ts";
import { runCommand } from "../runtime/command.ts";
import type { RunCommand } from "../runtime/command.ts";
import { pidAlive } from "../runtime/process.ts";
import { aliasesOf, forget, outageRepos, pathNorm, readRepos } from "./collect.ts";
import type { KataIssue } from "../issues/status.ts";
import type { Repo } from "./facts.ts";
import { towerView } from "./tower-view.ts";

// What roundhouse tower is given (bin/roundhouse passes the real ones, the tests fakes): the argv after `roundhouse`, stdin and
// fs.watch for --watch, and the effects every read goes through.
export interface TowerDeps {
	argv: string[]; stdin?: NodeJS.ReadableStream; watch?: typeof fsWatch; env?: NodeJS.ProcessEnv; run?: RunCommand; alive?: (pid: unknown) => boolean; now?: () => number;
	stdout?: (text: string) => void; stderr?: (text: string) => void; platform?: NodeJS.Platform;
}
// One answer's outcome: the exit code, the git common dirs it read, and its view's seen (none for an outage's).
interface Answered { code: number; watch: string[]; seen?: Record<string, boolean> }

// argv as after `roundhouse` (tower …); returns the exit code, printing through stdout/stderr. Every command runs through
// run with env, and `status --json` and `waiting` run in this process (their mains) on the same run, so tests run it
// in-process (test/support/loop-harness.js). Time is now() (Date.now: snapshot times) and ROUNDHOUSE_NOW, as ever. --watch
// reads stdin and watches with watch (fs.watch's signature).
export async function main(deps: TowerDeps): Promise<number> {
	const { argv, stdin = process.stdin, watch = fsWatch } = deps;
	if (argv[1] !== "--watch") return (await answer(deps, argv.slice(1))).code;
	let args = argv.slice(2), at = 0, busy = false, again = false, timer: ReturnType<typeof setTimeout> | null = null, seen: Record<string, boolean> | null | undefined;
	const parents = new Map<string, Map<string, KataIssue | null>>(); // dir -> Map(parent key -> kata show's issue, or null: unreadable): the context rows' parents, kept between answers
	const { promise: stopped, resolve: stop } = Promise.withResolvers<number>(); // an exit code: stdin ended (0), or an input was refused
	const watchers = new Map<string, FSWatcher>(); // watched path -> its FSWatcher
	const rewatch = (commons: string[]) => {
		const want = new Map(commons.map((c): [string, boolean] => (existsSync(join(c, "roundhouse")) ? [join(c, "roundhouse"), true] : [c, false])));
		for (const [p, w] of watchers) if (!want.has(p)) { w.close(); watchers.delete(p); }
		for (const [p, recursive] of want) {
			if (watchers.has(p)) continue;
			try {
				const w = watch(p, { recursive }, () => { timer ??= setTimeout(() => { timer = null; recompute(); }, 100); });
				w.on?.("error", () => { w.close(); watchers.delete(p); }); // gone: the next answer watches it again if it's back
				watchers.set(p, w);
			} catch {} // not there now: the next answer tries again
		}
	};
	// One answer at a time; inputs or a change while one runs make one more after it.
	const { promise: crashed, reject: crash } = Promise.withResolvers<number>();
	const recompute = async () => {
		if (busy) { again = true; return; }
		busy = true;
		try {
			do {
				again = false;
				const r = await answer(deps, args, at, seen, parents);
				if (r.code) return stop(r.code);
				rewatch(r.watch);
				seen = r.seen ?? seen;
			} while (again);
		} catch (e) { crash(e); } finally { busy = false; }
	};
	const lines = createInterface({ input: stdin });
	lines.on("line", (l) => {
		let j: unknown = null;
		try { j = JSON.parse(l); } catch {}
		if (!isObject(j) || !Array.isArray(j.args) || typeof j.at !== "number" || !Number.isFinite(j.at)) return; // not inputs: nothing to answer
		args = j.args;
		at = j.at;
		recompute();
	});
	lines.once("close", () => stop(0));
	recompute();
	try {
		return await Promise.race([stopped, crashed]);
	} finally {
		clearTimeout(timer ?? undefined);
		for (const w of watchers.values()) w.close();
		lines.close();
	}
}

const USAGE = "usage: roundhouse tower [--watch] [--agents JSON] [--asked JSON] [--seen JSON] [--names JSON] [--interactive JSON] [--project DIR]... [--keep DIR]... [--wanted DIR]... [--outage WHY] | --forget DIR...";

// One answer for args (the flags after `tower`), printed with `at` when it's given: { code, watch: the git common
// dirs of the repos it read, seen: the answer's seen }. carried, when given, is the seen --seen would pass. parents: the
// context rows' parents read before ({ [dir]: Map }); this answer leaves in it only those it still wants.
async function answer(deps: TowerDeps, args: string[], at?: number, carried?: Record<string, boolean> | null, parents: Map<string, Map<string, KataIssue | null>> = new Map()): Promise<Answered> {
	const { env = process.env, run = runCommand, alive = pidAlive, now = Date.now, stdout = console.log, stderr = console.error, platform = process.platform } = deps;
	const norm = pathNorm(platform);
	const listed = new Set<string>(), keep = new Set<string>(), wanted = new Set<string>(), forgot = new Set<string>();
	const dirFlags = new Map([["--project", listed], ["--keep", keep], ["--wanted", wanted], ["--forget", forgot]]);
	// a torn kv value (bad JSON, or not an { [pane]: … } object) only costs the live states
	const paneMap = (s: string): Record<string, unknown> => { try { const v: unknown = JSON.parse(s); return isObject(v) ? v : {}; } catch { return {}; } };
	// what a window map holds: the entries of the kind a feature reads, never another (it costs only that entry's live state)
	const only = <T>(m: Record<string, unknown>, ok: (v: unknown) => v is T): Record<string, T> => Object.fromEntries(Object.entries(m).flatMap(([k, v]): [string, T][] => (ok(v) ? [[k, v]] : [])));
	const isText = (v: unknown): v is string => typeof v === "string", isFlag = (v: unknown): v is boolean => typeof v === "boolean";
	let agents: Record<string, string> = {}, asked: Record<string, string> = {}, interactive: Record<string, unknown> = {}, outage: string | null = null, seen: Record<string, boolean> | null = null, names: Record<string, unknown> = {};
	for (let a = args, i = 0; i < a.length; i++) {
		const dirs = dirFlags.get(a[i]);
		// a dir flag with no dir is the host's bug: a usage error, not the cwd (norm(undefined))
		if (dirs && a[i + 1] !== undefined) dirs.add(norm(a[++i]));
		else if (a[i] === "--outage") outage = a[++i] || "roundhouse tower failed";
		else if (a[i] === "--agents") agents = only(paneMap(a[++i]), isText);
		else if (a[i] === "--asked") asked = only(paneMap(a[++i]), isText);
		else if (a[i] === "--interactive") interactive = paneMap(a[++i]);
		else if (a[i] === "--names") names = paneMap(a[++i]); // unreadable: the folders' names
		else if (a[i] === "--seen") seen = only(paneMap(a[++i]), isFlag); // unreadable: this answer only learns, as the first does
		else { stderr(USAGE); return { code: 2, watch: [] }; }
	}
	if (carried !== undefined) seen = carried;
	// a Dojo agent's folder by every spelling verified here (what the window rechecks a live cwd against), never the host's word
	for (const a of Object.values(interactive)) if (isObject(a)) a.aliases = typeof a.cwd === "string" ? aliasesOf(a.cwd) : [];
	if (forgot.size) { forget({ env, now }, forgot); return { code: 0, watch: [] }; }
	const read = outage !== null ? { ...outageRepos({ env, now, platform }, { listed, wanted, outage }), watch: [] as string[] }
		: await readRepos({ env, run, alive, now, platform }, { listed, keep, wanted }, parents);
	// A listed project's display name replaces its folder's on its row (a row is built afresh each answer; the kept
	// snapshot holds the folder's). ROUNDHOUSE_NOW (ms) pins the clock the view's ages are drawn against, so a test's
	// expected ages don't depend on how long it ran.
	const named = new Map(Object.entries(names).flatMap(([p, n]): [string, string][] => (typeof n === "string" && n.trim() ? [[norm(p), n.trim()]] : [])));
	for (const r of read.rows) { const n = named.get(norm(r.dir)); if (n !== undefined) r.name = n; }
	const place = (r: Repo) => read.rank.get(r) ?? Infinity;
	const rows = read.rows.sort((a, b) => (place(a) === place(b) ? 0 : place(a) < place(b) ? -1 : 1) || a.name.localeCompare(b.name) || a.dir.localeCompare(b.dir));
	const view = towerView(rows, Number(env.ROUNDHOUSE_NOW) || Date.now(), agents, asked, outage, outage === null ? seen : null, env.HOME || homedir(), interactive);
	stdout(JSON.stringify(at === undefined ? view : { ...view, at }));
	return { code: 0, watch: read.watch, ...(outage === null ? { seen: view.seen } : {}) }; // an outage's seen is of what's old: the watcher keeps the one before
}
