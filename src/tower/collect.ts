// What `roundhouse tower` reads for towerView (src/tower/tower-view.ts): every file, process and environment fact the model
// needs, gathered here so the model reads none. Dirs are grouped by repo (git common dir); each repo with roundhouse state
// runs `status --json` on its own deadline, so a slow or broken repo costs only its own section. A listed project always
// gets a section, stopped or not set up (no .roundhouse.json) included, and so does a listed folder that isn't a repo any
// more (its error says so). The project list is what finds loops: an unlisted repo shows only while it is the repo of a
// --keep DIR (a loop the block stopped, shown as stopped). Each repo's `waiting` list (what's waiting on you) comes with
// it, and so does the tail of its loop's feed.jsonl (readFeed), a set-up project's issues (issueTree: the queue's kata
// calls, one of closed issues, and a `kata show` of each parent an issue has in its project that neither list holds, its
// context row; what a show read is kept across a --watch's answers while that parent is still wanted, so a poll with
// nothing new reads none), the issue ids with an evidence folder (evidence) and which of its finished sessions'
// worktrees are still there (liveWorktrees). Each repo's last clean status read is kept in $TERN_PLUGIN_DATA/tower.json
// (the plugin's data dir, set for every process Tern runs; nothing is kept without it) with the dirs its status line
// covers, so a repo whose next read fails (git, status, or a partial read) shows that one, stale (towerView's `last`).
// The file is merged, not replaced: a run keeps the entries of listed repos it didn't read, and the newer read of a repo
// wins; forget deletes a project's entry and nothing else, and no read that started before it brings it back. Project
// paths are compared resolved (symlinks, trailing slash, a linked worktree for its main checkout). A running loop whose
// code (status hash, toolHash at its start) isn't this install's gets `update`.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, posix, resolve, win32 } from "node:path";
import { TOOL, toolHash } from "../runtime/tool-root.ts";
import { BOARD, loadConfig } from "../config/load.ts";
import { atomicWrite } from "../runtime/files.ts";
import { pathWithin } from "../runtime/platform.ts";
import { readFeed } from "../status/feed.ts";
import { readQueue } from "../loop/next.ts";
import { main as reply } from "../issues/reply.ts";
import { main as status } from "../status/status.ts";
import { statusShapeError } from "./facts.ts";
import { issueTree, missingParents } from "./issues.ts";

// An entry is kept only if fromSnapshot can draw it: a null, torn or old-format one is dropped, not thrown on.
const usable = (e) => e && typeof e === "object" && typeof e.dir === "string" && typeof e.name === "string" && typeof e.common === "string" && Array.isArray(e.cwds) && e.status && typeof e.status === "object";

// A forgotten dir's mark (its time) outlives every tower answer started before it: each read has a deadline of seconds.
const FORGET_MS = 600_000;

// One spelling per dir, the one project add stores (realpathSync): symlinks resolved (/var for /private/var), trailing
// slash gone, and on Windows git's C:/… as C:\…. A dir that isn't there keeps its path as given, resolved by the platform's rules.
export const pathNorm = (platform) => {
	const paths = platform === "win32" ? win32 : posix;
	return (p) => { try { return realpathSync(p); } catch { return paths.resolve(p ?? ""); } };
};

// The other spellings of folder p the filesystem shows are p itself: its realpath and, for macOS's /var and /tmp (links
// into /private), the one without /private when that resolves to the same folder. Never a prefix assumed: a /private/…
// path that is another folder, or doesn't exist, is no alias. A p that can't be resolved has none (its identity unknown).
export function aliasesOf(p) {
	let real;
	try { real = realpathSync(p); } catch { return []; }
	const out = new Set([real]);
	for (const q of [p, real]) if (q.startsWith("/private/")) { try { if (realpathSync(q.slice(8)) === real) out.add(q.slice(8)); } catch {} }
	out.delete(p);
	return [...out];
}

// The kept snapshot ($TERN_PLUGIN_DATA/tower.json): kept ({ [dir]: entry } as this run found it) and save(repos, drop).
// save merges into the file as it is now, not as this run found it: another tower may have saved since, and a run that
// read fewer repos (or older ones) mustn't drop or replace theirs. The newer `at` wins per repo. Entries of repos only
// --keep named are this run's alone (the host passes them all), so they don't pile up. `drop` names projects to forget:
// each gets a mark in `forgot` ({ [dir]: ms }), and an entry whose `at` isn't after its dir's mark is dropped, so a run
// that was reading a project when Remove forgot it (the poll before the Remove, still in flight) can't save it back.
// shortcut: read-merge-write isn't locked, so two writers in the same instant can still lose one's fresh entry; the next read restores it.
function snapshot({ env, now }) {
	const file = env.TERN_PLUGIN_DATA ? join(env.TERN_PLUGIN_DATA, "tower.json") : null;
	const read = () => { try { const j = JSON.parse(readFileSync(file, "utf8")); return { repos: Object.fromEntries(Object.entries(j.repos).filter(([, e]) => usable(e))), forgot: j.forgot ?? {} }; } catch { return { repos: {}, forgot: {} }; } }; // repos: { [dir]: entry }; no file, bad JSON or no repos object: none
	const loaded = read();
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
	return { kept: loaded.repos, save };
}

// --forget: removed projects' snapshot entries (dirs), so an outage doesn't bring them back.
export const forget = ({ env = process.env, now = Date.now }, dirs) => snapshot({ env, now }).save({}, dirs);

// A session's evidence is its worktree's own .evidence/<id> (src/loop/worktrees.ts), so it goes with the worktree (what a handoff
// cites is first attached to the issue: src/loop/evidence.ts). It is offered (and opened by the block) only for a real
// directory under a .evidence that is no link, whose real path lies inside it: a file, an executable or a link out of
// the folder, which the session can write, never qualifies. The ids with one: the worktrees named so that have it.
function evidenceIn(worktrees) {
	const has = (id) => {
		try {
			const at = join(worktrees, id, ".evidence");
			if (!lstatSync(at).isDirectory()) return false;
			const root = realpathSync(at), p = realpathSync(join(root, id));
			return p !== root && pathWithin(p, root) && statSync(p).isDirectory();
		} catch { return false; }
	};
	try { return readdirSync(worktrees).filter(has); } catch { return []; }
}
// The repo's file facts: where its worktrees are, the ids with an evidence folder, and which of its drawn status's
// finished sessions' worktrees are still there.
function filesOf(row, env) {
	const worktrees = (() => { try { return resolve(row.dir, loadConfig(row.dir, env).worktrees); } catch { return join(row.dir, ".worktrees"); } })();
	const recent = (row.status ?? row.last?.status)?.recent;
	const liveWorktrees = Array.isArray(recent) ? recent.filter((r) => typeof r?.wt === "string" && existsSync(r.wt)).map((r) => r.wt) : [];
	return { ...row, worktrees, evidence: evidenceIn(worktrees), liveWorktrees };
}

// A checkout's git common dir without running anything (an outage runs nothing): `.git` itself, or what a linked
// worktree's or a separate-git-dir checkout's `.git` file points at. null: not a checkout.
const commonOf = (p, norm) => {
	try {
		const g = join(p, ".git");
		if (statSync(g).isDirectory()) return norm(g);
		const m = readFileSync(g, "utf8").match(/^gitdir: (.+)$/m);
		return m && norm(resolve(p, m[1].trim().replace(/[\\/]worktrees[\\/][^\\/]+$/, "")));
	} catch { return null; }
};
// the main checkout of a repo whose common dir is `.git` (a linked worktree's own path isn't the project); else as listed
const mainOf = (p, c) => (c && basename(c) === ".git" ? dirname(c) : p);

// A kept entry as a repo whose read failed: its last clean status, stale, with the error.
const fromSnapshot = (e, error, wanted) => ({
	dir: e.dir, name: e.name, listed: e.listed, setup: e.setup, wanted: e.listed && e.cwds.some((c) => wanted.has(c)),
	feed: readFeed(join(e.common, "roundhouse/feed.jsonl"), 200), status: null, last: { at: e.at, status: e.status }, dirs: e.dirs,
	error, waiting: e.waiting, waitingError: e.waitingError,
});

// The repos an outage draws (inputs { listed, wanted, outage }: sets of normalized dirs and why the refresh failed): every
// kept repo (with listed dirs: only the listed ones among the listed), each stale with the outage as its error; a listed
// project never read has only the error. Runs nothing. A listed path is matched to its repo by dir or git common dir, so
// any spelling of it (symlink, trailing slash, linked worktree) is the one section. Returns { rows, rank: each row's place
// among the listed }.
export function outageRepos({ env = process.env, now = Date.now, platform = process.platform }, { listed, wanted, outage }) {
	const norm = pathNorm(platform), { kept } = snapshot({ env, now });
	const want = [...listed].map((p) => { const c = commonOf(p, norm); return { c, dir: mainOf(p, c) }; });
	const is = (e, t) => e.dir === t.dir || (t.c !== null && norm(e.common) === t.c);
	const rows = new Map(), rank = new Map();
	const first = (is) => { const i = want.findIndex(is); return i < 0 ? Infinity : i; };
	for (const e of Object.values(kept)) if (!listed.size || !e.listed || want.some((t) => is(e, t))) { const row = filesOf(fromSnapshot(e, outage, wanted), env); rows.set(e.dir, row); rank.set(row, first((t) => is(e, t))); }
	for (const t of want) if (!Object.values(kept).some((e) => is(e, t))) { const row = filesOf({ dir: t.dir, name: basename(t.dir), listed: true, status: null, error: outage, waiting: [] }, env); rows.set(t.dir, row); rank.set(row, first((u) => u === t)); }
	return { rows: [...rows.values()], rank };
}

// One read of the repos (inputs { listed, keep, wanted }: sets of normalized dirs; parents: the context rows' parents
// read before ({ [dir]: Map }); this read leaves in it only those it still wants), saving the snapshot: { rows (towerView's
// repos, unordered), rank (each row's place among the listed: its first listed dir's), watch (the git common dirs read) }.
// Every command runs through run with env, and `status --json` and `waiting` run in this process (their mains) on the
// same run. The block's refresh deadlines are stretched by ROUNDHOUSE_DEADLINE_SCALE in tests, so a loaded machine can't
// turn a slow but healthy git or `status --json` read into a missing section; ROUNDHOUSE_NOW (ms) pins the issues' clock.
export async function readRepos({ env = process.env, run, alive, now = Date.now, platform = process.platform }, { listed, keep, wanted }, parents) {
	const installed = (() => { try { return toolHash(TOOL); } catch { return null; } })(); // mid-install (a file vanished): no notice this read
	const started = now(); // an entry's `at`: what this run reads is the state as of its start
	const { kept, save } = snapshot({ env, now });
	const norm = pathNorm(platform), paths = platform === "win32" ? win32 : posix;
	const deadline = (ms) => ms * (Number(env.ROUNDHOUSE_DEADLINE_SCALE) || 1);
	const next = {}; // the snapshot to keep: this read's clean repos, the old entry of one that failed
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
	const order = [...listed], rank = new Map();
	await Promise.all([...new Set([...listed, ...keep])].map(async (cwd) => {
		const r = await run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, env, timeout: deadline(2_000) });
		if (r.code) {
			if (!listed.has(cwd)) return;
			const old = kept[cwd]; // a git failure keeps the last clean read and its snapshot entry
			const error = `${cwd} isn't a git checkout: ${r.err || `git exited ${r.code}`}`;
			if (old) next[cwd] = old;
			const row = old ? fromSnapshot(old, error, wanted) : { dir: cwd, name: basename(cwd), listed: true, status: null, error, waiting: [] };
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
		const base = { dir, name, listed, setup, board, wanted: listed && cwds.some((c) => wanted.has(c)) };
		// A set-up project's issues, whatever its loop's state: the queue's kata calls (whose open list is the issues'),
		// and one bounded list of closed ones (newest first) for those closed lately. A failed read is the section's issuesError.
		// shortcut: a closed issue past the 200 most recently updated closed ones is missed; page with --cursor if that bites.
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
			if (old) { next[dir] = old; return { ...fromSnapshot(old, error, wanted), ...base, feed: feedOf(), ...w, status: null, last: { at: old.at, status: old.status }, dirs: old.dirs, error }; }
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
	const files = new Map([...shown, ...lost].map((row) => [row, filesOf(row, env)]));
	return { rows: [...files.values()], rank: new Map([...rank].map(([row, n]) => [files.get(row), n])), watch: [...repos.keys()] };
}
