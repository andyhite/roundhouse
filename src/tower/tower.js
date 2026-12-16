// roundhouse tower [--watch] [--agents JSON] [--asked JSON] [--seen JSON] [--names JSON] [--project DIR]... [--keep DIR]... [--wanted DIR]... [--outage WHY] | --forget DIR...: what
// the Tern plugin shows (the roundhouse.loops block, the status line, the toasts for its notices);
// tern/host/main.luau runs it as one long-lived --watch (below), with the projects listed in the block (--project, each a main checkout),
// the loops the block stopped (--keep), the listed projects it keeps running (--wanted: one whose loop isn't
// up shows as starting), the projects' display names (--names, { [dir]: name }: shown in place of the folder's name, here
// and in every toast and status-line segment drawn from it; a blank one is the folder's name) and, as --agents and --asked, the window's { [pane]: agent state } and { [pane]: what
// a waiting agent asked }. Read-only but for its snapshot (below). Dirs are grouped by repo (git common dir); each repo with roundhouse
// state runs `status --json` on its own deadline, so a slow or broken repo costs only its own section. A
// listed project always gets a section, stopped or not set up (no .roundhouse.json) included, and so does a
// listed folder that isn't a repo any more (its error says so). The project list is what finds loops: an
// unlisted repo shows only while it is the repo of a --keep DIR (a loop the block stopped, shown as stopped).
// Each repo's `waiting` list (what's waiting on you) comes with it, and so does the tail of its loop's
// feed.jsonl (readFeed), and a set-up project's issues (issueTree: the queue's kata calls, one of closed issues, and a `kata show` of
// each parent an issue has in its project that neither list holds, its context row; what a show read is kept across a --watch's
// answers while that parent is still wanted, so a poll with nothing new reads none). Each repo's last clean status read is kept in $TERN_PLUGIN_DATA/tower.json (the plugin's data dir,
// set for every process Tern runs; nothing is kept without it) with the dirs its status line covers, so a repo
// whose next read fails (git, status, or a partial read) shows that one, stale (towerView's `last`). The file is merged,
// not replaced: a run keeps the entries of listed repos it didn't read, and the newer read of a repo wins; --forget DIR
// (the host's Remove) deletes a project's entry and nothing else, and no read that started before it brings it back. Project paths are compared resolved (symlinks, trailing
// slash, a linked worktree for its main checkout). --outage WHY
// (the host passes it, alone or with --project, when this command itself failed) runs nothing: it draws the kept
// snapshot, every repo stale with WHY as the error. A running loop whose code (status hash, toolHash at its start)
// isn't this install's gets `update`: an installed update waits for its restart (towerView's all.update). Prints towerView's JSON (src/tower/tower-view.js).
// --watch (first) prints that answer for its inputs, then another whenever its inputs or a read repo's state change, until
// stdin ends. Each stdin line is new inputs, { at, args } (args: the flags above after `tower`), answered at once; each
// answer carries `at`, that of the last line read before it started (0: the argv's), so the host can tell an answer that
// started after something it sent. A read repo's `.git/roundhouse/` (its common dir, until that exists) is watched
// (fs.watch, recursive): a change answers again 100 ms later, changes meanwhile folded into that one. What no file there
// shows (kata's labels, a dead pid, the listed projects) comes with the host's next line: it sends its inputs every 10 s.
// --seen is the answer before's `seen` (towerView's toast is what's new since; without it, as at the host's first watcher,
// the first answer only learns); a watcher carries each answer's seen to its next, whatever its lines' args say. An outage
// answer raises no toast: what it draws is old.
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync, watch as fsWatch } from "node:fs";
import { createInterface } from "node:readline";
import { basename, dirname, join, posix, resolve, win32 } from "node:path";
import { TOOL, toolHash } from "../runtime/tool-root.js";
import { runCommand } from "../runtime/command.js";
import { BOARD, loadConfig } from "../config/load.js";
import { atomicWrite } from "../runtime/files.js";
import { pathWithin } from "../runtime/platform.js";
import { pidAlive } from "../runtime/process.js";
import { readFeed } from "../status/feed.js";
import { issueTree, missingParents, statusShapeError, towerView } from "./tower-view.js";
import { readQueue } from "../loop/next.js";
import { main as reply } from "../issues/reply.js";
import { main as status } from "../status/status.js";

// An entry is kept only if fromSnapshot can draw it: a null, torn or old-format one is dropped, not thrown on.
const usable = (e) => e && typeof e === "object" && typeof e.dir === "string" && typeof e.name === "string" && typeof e.common === "string" && Array.isArray(e.cwds) && e.status && typeof e.status === "object";

// A forgotten dir's mark (its time) outlives every tower answer started before it: each read has a deadline of seconds.
const FORGET_MS = 600_000;

// argv as after `roundhouse` (tower …); returns the exit code, printing through stdout/stderr. Every command runs through
// run with env, and `status --json` and `waiting` run in this process (their mains) on the same run, so tests run it
// in-process (test/loop-harness.js). Time is now() (Date.now: snapshot times) and ROUNDHOUSE_NOW, as ever. --watch
// reads stdin and watches with watch (fs.watch's signature).
export async function main(deps) {
	const { argv, stdin = process.stdin, watch = fsWatch } = deps;
	if (argv[1] !== "--watch") return (await answer(deps, argv.slice(1))).code;
	let args = argv.slice(2), at = 0, busy = false, again = false, timer = null, stop, seen;
	const parents = new Map(); // dir -> Map(parent key -> kata show's issue, or null: unreadable): the context rows' parents, kept between answers
	const stopped = new Promise((r) => { stop = r; }); // an exit code: stdin ended (0), or an input was refused
	const watchers = new Map(); // watched path -> its FSWatcher
	const rewatch = (commons) => {
		const want = new Map(commons.map((c) => (existsSync(join(c, "roundhouse")) ? [join(c, "roundhouse"), true] : [c, false])));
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
	let crash;
	const crashed = new Promise((_, r) => { crash = r; });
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
		let j = null;
		try { j = JSON.parse(l); } catch {}
		if (!Array.isArray(j?.args) || !Number.isFinite(j.at)) return; // not inputs: nothing to answer
		args = j.args;
		at = j.at;
		recompute();
	});
	lines.once("close", () => stop(0));
	recompute();
	try {
		return await Promise.race([stopped, crashed]);
	} finally {
		clearTimeout(timer);
		for (const w of watchers.values()) w.close();
		lines.close();
	}
}

// One answer for args (the flags after `tower`), printed with `at` when it's given: { code, watch: the git common
// dirs of the repos it read, seen: the answer's seen }. carried, when given, is the seen --seen would pass. parents: the
// context rows' parents read before ({ [dir]: Map }); this answer leaves in it only those it still wants.
async function answer({ env = process.env, run = runCommand, alive = pidAlive, now = Date.now, stdout = console.log, stderr = console.error, platform = process.platform }, args, at, carried, parents = new Map()) {
	const installed = (() => { try { return toolHash(TOOL); } catch { return null; } })(); // mid-install (a file vanished): no notice this read
	const file = env.TERN_PLUGIN_DATA ? join(env.TERN_PLUGIN_DATA, "tower.json") : null;
	const started = now(); // an entry's `at`: what this run reads is the state as of its start
	const read = () => { try { const j = JSON.parse(readFileSync(file, "utf8")); return { repos: Object.fromEntries(Object.entries(j.repos).filter(([, e]) => usable(e))), forgot: j.forgot ?? {} }; } catch { return { repos: {}, forgot: {} }; } }; // repos: { [dir]: entry }; no file, bad JSON or no repos object: none
	const loaded = read(), kept = loaded.repos;
	// Merged into the file as it is now, not as this run found it: another tower may have saved since, and a run that
	// read fewer repos (or older ones) mustn't drop or replace theirs. The newer `at` wins per repo. Entries of repos only
	// --keep named are this run's alone (the host passes them all), so they don't pile up. `drop` names projects to forget:
	// each gets a mark in `forgot` ({ [dir]: ms }), and an entry whose `at` isn't after its dir's mark is dropped, so a run
	// that was reading a project when Remove forgot it (the poll before the Remove, still in flight) can't save it back.
	// ponytail: read-merge-write isn't locked, so two writers in the same instant can still lose one's fresh entry; the next read restores it.
	// the file as it is now; a FIFO (the plugin test holds the first poll on one) can be read once, so it isn't read again
	const current = () => { try { return statSync(file).isFile() ? read() : loaded; } catch { return loaded; } };
	const save = (repos, drop = []) => {
		if (!file) return;
		try {
			mkdirSync(dirname(file), { recursive: true });
			const t = now(), was = current();
			const forgot = Object.fromEntries(Object.entries(was.forgot).filter(([, m]) => typeof m === "number" && m > t - FORGET_MS));
			for (const d of drop) forgot[d] = t;
			const cur = Object.fromEntries(Object.entries(was.repos).filter(([, e]) => e.listed));
			for (const [d, e] of Object.entries(repos)) if (!(cur[d]?.at > e.at)) cur[d] = e;
			for (const [d, e] of Object.entries(cur)) if (forgot[d] >= e.at) delete cur[d];
			atomicWrite(file, JSON.stringify({ repos: cur, forgot }));
		} catch {}
	};
	// One spelling per dir, the one project add stores (realpathSync): symlinks resolved (/var for /private/var), trailing
	// slash gone, and on Windows git's C:/… as C:\…. A dir that isn't there keeps its path as given, resolved by the platform's rules.
	const paths = platform === "win32" ? win32 : posix;
	const norm = (p) => { try { return realpathSync(p); } catch { return paths.resolve(p ?? ""); } };
	// --forget: a removed project's snapshot entry, so an outage doesn't bring it back
	const listed = new Set(), keep = new Set(), wanted = new Set(), forget = new Set();
	const dirFlags = new Map([["--project", listed], ["--keep", keep], ["--wanted", wanted], ["--forget", forget]]);
	// a torn kv value (bad JSON, or not an { [pane]: … } object) only costs the live states
	const paneMap = (s) => { try { const v = JSON.parse(s); return v && typeof v === "object" && !Array.isArray(v) ? v : {}; } catch { return {}; } };
	let agents = {}, asked = {}, outage = null, seen = null, names = {};
	for (let a = args, i = 0; i < a.length; i++) {
		const dirs = dirFlags.get(a[i]);
		// a dir flag with no dir is the host's bug: a usage error, not the cwd (norm(undefined))
		if (dirs && a[i + 1] !== undefined) dirs.add(norm(a[++i]));
		else if (a[i] === "--outage") outage = a[++i] || "roundhouse tower failed";
		else if (a[i] === "--agents") agents = paneMap(a[++i]);
		else if (a[i] === "--asked") asked = paneMap(a[++i]);
		else if (a[i] === "--names") names = paneMap(a[++i]); // unreadable: the folders' names
		else if (a[i] === "--seen") seen = paneMap(a[++i]); // unreadable: this answer only learns, as the first does
		else { stderr("usage: roundhouse tower [--watch] [--agents JSON] [--asked JSON] [--seen JSON] [--names JSON] [--project DIR]... [--keep DIR]... [--wanted DIR]... [--outage WHY] | --forget DIR..."); return { code: 2, watch: [] }; }
	}
	if (carried !== undefined) seen = carried;
	if (forget.size) { save({}, forget); return { code: 0, watch: [] }; }
	// A session's evidence is its worktree's own .evidence/<id> (src/loop/worktrees.js), so it goes with the worktree (what a handoff
	// cites is first attached to the issue: src/loop/evidence.js). It is
	// offered (and opened by the block) only for a real directory under a .evidence that is no link, whose real path lies
	// inside it: a file, an executable or a link out of the folder, which the session can write, never qualifies.
	const worktreesOf = (dir) => { try { return resolve(dir, loadConfig(dir, env).worktrees); } catch { return join(dir, ".worktrees"); } };
	const evidenceOf = (worktrees) => (id) => {
		try {
			const at = join(worktrees, id, ".evidence");
			if (!lstatSync(at).isDirectory()) return false;
			const root = realpathSync(at), p = realpathSync(join(root, id));
			return p !== root && pathWithin(p, root) && statSync(p).isDirectory();
		} catch { return false; }
	};
	const evidenceFor = (dir) => { const worktrees = worktreesOf(dir); return { worktrees, evidence: evidenceOf(worktrees) }; };
	// The block's refresh deadlines; tests stretch them (ROUNDHOUSE_DEADLINE_SCALE) so a loaded machine can't turn a
	// slow but healthy git or `status --json` read into a missing section. ROUNDHOUSE_NOW (ms) pins the clock the view's
	// ages are drawn against, so a test's expected ages don't depend on how long it ran.
	const deadline = (ms) => ms * (Number(env.ROUNDHOUSE_DEADLINE_SCALE) || 1);
	// Listed projects in --project's order (the block's kv order: the user's, by drag or ⌥↑/⌥↓), then the rest by name.
	// `rank` maps a row to its place among the listed.
	// A listed project's display name replaces its folder's on its row (a row is built afresh each answer; the kept snapshot holds the folder's).
	const named = new Map(Object.entries(names).filter(([, n]) => typeof n === "string" && n.trim()).map(([p, n]) => [norm(p), n.trim()]));
	const print = (rs, rank = new Map()) => { for (const r of rs) if (named.has(norm(r.dir))) r.name = named.get(norm(r.dir)); const place = (r) => rank.get(r) ?? Infinity; const view = towerView(rs.sort((a, b) => (place(a) === place(b) ? 0 : place(a) < place(b) ? -1 : 1) || a.name.localeCompare(b.name) || a.dir.localeCompare(b.dir)), Number(env.ROUNDHOUSE_NOW) || Date.now(), agents, asked, outage, outage === null ? seen : null); stdout(JSON.stringify(at === undefined ? view : { ...view, at })); return view.seen; };
	// a kept entry as a repo whose read failed: its last clean status, stale, with the error
	const fromSnapshot = (e, error) => ({
		dir: e.dir, name: e.name, ...evidenceFor(e.dir), listed: e.listed, setup: e.setup, wanted: e.listed && e.cwds.some((c) => wanted.has(c)),
		feed: readFeed(join(e.common, "roundhouse/feed.jsonl"), 200), status: null, last: { at: e.at, status: e.status }, dirs: e.dirs,
		error, waiting: e.waiting, waitingError: e.waitingError,
	});
	const next = {}; // the snapshot to keep: this read's clean repos, the old entry of one that failed

	// A checkout's git common dir without running anything (an outage runs nothing): `.git` itself, or what a linked
	// worktree's or a separate-git-dir checkout's `.git` file points at. null: not a checkout.
	const commonOf = (p) => {
		try {
			const g = join(p, ".git");
			if (statSync(g).isDirectory()) return norm(g);
			const m = readFileSync(g, "utf8").match(/^gitdir: (.+)$/m);
			return m && norm(resolve(p, m[1].trim().replace(/[\\/]worktrees[\\/][^\\/]+$/, "")));
		} catch { return null; }
	};
	// the main checkout of a repo whose common dir is `.git` (a linked worktree's own path isn't the project); else as listed
	const mainOf = (p, c) => (c && basename(c) === ".git" ? dirname(c) : p);

	if (outage !== null) {
		// every kept repo (with --project: only the listed ones among the listed); a listed project never read has only the error.
		// A listed path is matched to its repo by dir or git common dir, so any spelling of it (symlink, trailing slash,
		// linked worktree) is the one section.
		const want = [...listed].map((p) => { const c = commonOf(p); return { c, dir: mainOf(p, c) }; });
		const is = (e, t) => e.dir === t.dir || (t.c !== null && norm(e.common) === t.c);
		const rows = new Map(), rank = new Map();
		const first = (is) => { const i = want.findIndex(is); return i < 0 ? Infinity : i; };
		for (const e of Object.values(kept)) if (!listed.size || !e.listed || want.some((t) => is(e, t))) { const row = fromSnapshot(e, outage); rows.set(e.dir, row); rank.set(row, first((t) => is(e, t))); }
		for (const t of want) if (!Object.values(kept).some((e) => is(e, t))) { const row = { dir: t.dir, name: basename(t.dir), listed: true, status: null, error: outage, waiting: [] }; rows.set(t.dir, row); rank.set(row, first((u) => u === t)); }
		print([...rows.values()], rank);
		return { code: 0, watch: [] };
	}

	// A sibling script's main in this process, as a command with runCommand's result: it gives up after ms (code 124).
	const script = async (m, args, cwd, ms) => {
		const out = [], err = [];
		let timer;
		const code = await Promise.race([m({ argv: args, cwd, env, run, alive, stdout: (t) => out.push(t), stderr: (t) => err.push(t) }).catch((e) => { err.push(e.message); return 1; }), new Promise((r) => { timer = setTimeout(() => r(124), ms); })]);
		clearTimeout(timer);
		return { code, out: out.join("\n").trim(), err: code === 124 ? `roundhouse ${args[0]} timed out after ${ms}ms` : err.join("\n").trim() };
	};
	const repos = new Map(); // git common dir -> { cwds: the dirs inside it, a listed one first; listed }
	const lost = []; // listed dirs that aren't in a repo
	const order = [...listed], rank = new Map(); // --project's order; each row's place among the listed (see print)
	await Promise.all([...new Set([...listed, ...keep])].map(async (cwd) => {
		const r = await run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, env, timeout: deadline(2_000) });
		if (r.code) {
			if (!listed.has(cwd)) return;
			const old = kept[cwd]; // a git failure keeps the last clean read and its snapshot entry
			const error = `${cwd} isn't a git checkout: ${r.err || `git exited ${r.code}`}`;
			if (old) next[cwd] = old;
			const row = old ? fromSnapshot(old, error) : { dir: cwd, name: basename(cwd), listed: true, status: null, error, waiting: [] };
			rank.set(row, order.indexOf(cwd));
			lost.push(row);
			return;
		}
		const known = repos.get(r.out);
		if (listed.has(cwd)) repos.set(r.out, { cwds: [cwd, ...(known?.cwds ?? [])], listed: true });
		else if (known) known.cwds.push(cwd);
		else if (keep.has(cwd) && existsSync(join(r.out, "roundhouse"))) repos.set(r.out, { cwds: [cwd], listed: false });
	}));
	// git names paths resolved, but a pane reports the path it was given (an agent: /var for /private/var)
	const unresolved = (p) => { try { return p.startsWith("/private/") && realpathSync(p.slice(8)) === p ? [p.slice(8)] : []; } catch { return []; } };
	const waiting = async (cwd) => {
		const r = await script(reply, ["waiting"], cwd, deadline(5_000));
		try { if (!r.code) return { waiting: JSON.parse(r.out), waitingError: null }; } catch {}
		return { waiting: null, waitingError: r.err || `roundhouse waiting exited ${r.code}` };
	};
	const shown = await Promise.all([...repos].map(async ([common, { cwds, listed }]) => {
		const cwd = cwds[0];
		// a bare or separate-git-dir repo's common dir isn't `<checkout>/.git`: its main worktree is the first one git lists
		const dir = norm(basename(common) === ".git" ? dirname(common) : ((await run(["git", "worktree", "list", "--porcelain"], { cwd, env, timeout: deadline(2_000) })).out.match(/^worktree (.+)$/m)?.[1] ?? dirname(common))), name = paths.basename(dir);
		// Set up's suggestions: the check (scripts/check when there is one) and the kata project, .kata.toml's when it binds
		// one (bound: Set up keeps it), else the name roundhouse init would give it.
		const kataName = () => { try { return Bun.TOML.parse(readFileSync(join(dir, ".kata.toml"), "utf8")).project?.name ?? null; } catch { return null; } };
		const bound = !listed || existsSync(join(dir, ".roundhouse.json")) ? undefined : kataName();
		const setup = bound === undefined ? null
			: { check: existsSync(join(dir, "scripts/check")) ? "scripts/check" : "", project: bound ?? name.toLowerCase(), bound: bound !== null };
		// The feed is read after the status, never before: a notice in the feed that a status change goes with (a caller writing the
		// feed, then the board) then shows no later than the status does, and not an answer apart from it.
		const feedOf = () => readFeed(join(common, "roundhouse/feed.jsonl"), 200);
		// The project's board config; one that can't be read (status says why) draws the default board.
		const board = (() => { try { return loadConfig(dir, env).board; } catch { return BOARD; } })();
		const base = { dir, name, ...evidenceFor(dir), listed, setup, board, wanted: listed && cwds.some((c) => wanted.has(c)) };
		// A set-up project's issues, whatever its loop's state: the queue's kata calls (whose open list is the issues'),
		// and one bounded list of closed ones (newest first) for those closed lately. A failed read is the section's issuesError.
		// ponytail: a closed issue past the 200 most recently updated closed ones is missed; page with --cursor if that bites.
		const issuesRead = setup ? Promise.resolve({}) : (async () => {
			const json = async (...a) => {
				const k = await run(["kata", ...a], { cwd: dir, env, timeout: deadline(5_000) });
				if (k.code) throw new Error(k.err || `kata ${a[0]} exited ${k.code}`);
				return JSON.parse(k.out);
			};
			try {
				const t = Number(env.ROUNDHOUSE_NOW) || Date.now();
				const [{ open, queue }, closedList] = await Promise.all([readQueue(json, { today: new Date(t).toISOString().slice(0, 10) }), json("list", "--status", "closed", "--limit", "200", "--json")]);
				const closed = closedList.issues ?? closedList;
				// the parents neither list holds, a level at a time (a grandparent is known once its child is): each read
				// once, kept from an earlier answer when it was read there; null for one kata can't read (its child stays top-level)
				const had = parents.get(dir) ?? new Map(), got = new Map();
				const context = () => [...got.values()].filter(Boolean);
				for (let want; (want = missingParents(open, closed, t, board.doneDays, context()).filter((p) => !got.has(p.qualified_id ?? p.short_id))).length;) {
					await Promise.all(want.map(async (p) => {
						const k = p.qualified_id ?? p.short_id;
						if (had.has(k)) return got.set(k, had.get(k));
						const s = await run(["kata", "show", p.short_id, "--json"], { cwd: dir, env, timeout: deadline(5_000) });
						let shown = null;
						try { if (!s.code) shown = JSON.parse(s.out); } catch {}
						const links = shown?.links ?? [], kids = links.filter((l) => l.type === "parent" && l.to?.short_id === p.short_id);
						got.set(k, shown?.issue ? { ...shown.issue, qualified_id: p.qualified_id, parent: links.find((l) => l.type === "parent" && l.from?.short_id === p.short_id)?.to ?? null,
							child_counts: { open: kids.filter((l) => l.from.status !== "closed").length, total: kids.length } } : null);
					}));
				}
				parents.set(dir, got);
				return { issues: issueTree(open, closed, queue, t, board.doneDays, context()), issuesError: null };
			} catch (e) { return { issues: null, issuesError: e.message }; }
		})();
		if (!existsSync(join(common, "roundhouse"))) return { ...base, ...(await issuesRead), feed: feedOf(), status: null, error: null, waiting: [] }; // listed, never run
		// The reads are independent; don't add the waiting-list or issues latency to every status refresh.
		const [r, w, iss] = await Promise.all([
			script(status, ["status", "--json"], cwd, deadline(3_000)),
			waiting(cwd),
			issuesRead,
		]);
		Object.assign(base, iss);
		let s = null;
		try { s = JSON.parse(r.out); } catch {}
		const old = kept[dir];
		// no status, a status naming an error, a status of the wrong shape, or a partial one (exit 1: its unreadable files): not a clean read.
		// With one kept, that is drawn, stale, with this read's error; without, a partial status is drawn muted.
		const partial = s && !s.error && (r.code || s.unreadable?.length);
		const shape = s && !s.error ? statusShapeError(s) : null;
		if (!s || s.error || shape || partial) {
			const error = s?.unreadable?.length ? s.unreadable.map((f) => `Unreadable state: ${f}`).join("\n") : s?.error || shape || r.err || `roundhouse status --json exited ${r.code}`;
			if (old) { next[dir] = old; return { ...fromSnapshot(old, error), ...base, feed: feedOf(), ...w, status: null, last: { at: old.at, status: old.status }, dirs: old.dirs, error }; }
			if (!partial) return { ...base, feed: feedOf(), status: null, error, ...w };
		}
		// a repo's dirs (its checkout and every worktree, in the spellings panes report): a running loop's status line shows in
		// them, and the palette's Open this pane's project finds the project from them, running or not
		const wt = await run(["git", "worktree", "list", "--porcelain"], { cwd, env, timeout: deadline(2_000) });
		const resolved = [dir, ...wt.out.split("\n").filter((l) => l.startsWith("worktree ")).map((l) => l.slice(9))];
		const dirs = [...new Set([...resolved, ...resolved.flatMap(unresolved), ...cwds])];
		if (!partial) next[dir] = { at: started, common, dir, name, listed, setup, cwds, status: s, dirs, waiting: w.waiting, waitingError: w.waitingError };
		const update = Boolean(s.running && s.hash && installed && s.hash !== installed);
		return { ...base, feed: feedOf(), dirs, status: s, update, error: partial && !s.unreadable?.length ? s.error ?? (r.err || `roundhouse status --json exited ${r.code}`) : null, ...w };
	}));
	save(next);
	// a repo's place among the listed: its first listed dir's
	[...repos.values()].forEach(({ cwds }, i) => rank.set(shown[i], Math.min(Infinity, ...cwds.map((c) => order.indexOf(c)).filter((i) => i >= 0))));
	return { code: 0, watch: [...repos.keys()], seen: print([...shown, ...lost], rank) };
}
