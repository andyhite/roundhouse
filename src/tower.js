// build-loop tower [--agents JSON] [--asked JSON] [--project DIR]... [--keep DIR]... [--wanted DIR]... [DIR...]: what
// the Tern plugin shows (the build-loop.loops block, the status line, the toast for a session waiting on you);
// tern/host.luau runs it every 2 s with the projects listed in the block (--project, each a main checkout),
// the loops the block stopped (--keep), the listed projects it keeps running (--wanted: one whose loop isn't
// up shows as starting), the working directory of every pane on its host and, as --agents and
// --asked, the window's { [pane]: agent state } and { [pane]: what a waiting agent asked }. Read-only. Dirs
// are grouped by repo (git common dir); each repo with build-loop state runs `status --json` on its own
// deadline, so a slow or broken repo costs only its own section. A listed project always gets a section,
// stopped or not set up (no .build-loop.json) included, and so does a listed folder that isn't a repo any
// more (its error says so). An unlisted repo is kept, by folder name, while it has a running loop, saved
// active sessions or state that can't be read, or while it is the repo of a --keep DIR (a loop the block
// stopped, shown as stopped). Each kept repo's `waiting` list (what's waiting on you) comes with it, and so
// does the tail of its loop's feed.jsonl (readFeed). Prints towerView's JSON (src/core.js) plus `bin`, this
// checkout's bin/build-loop, which the block runs `reply`, `project` and the loop controls through.
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { runCommand } from "./command.js";
import { readFeed, towerView } from "./core.js";

const bin = join(import.meta.dir, "../bin/build-loop");
const listed = new Set(), dirs = new Set(), keep = new Set(), wanted = new Set();
let agents = {}, asked = {};
for (let a = process.argv.slice(3), i = 0; i < a.length; i++) {
	if (a[i] === "--project") listed.add(a[++i]);
	else if (a[i] === "--keep") keep.add(a[++i]);
	else if (a[i] === "--wanted") wanted.add(a[++i]);
	else if (a[i] === "--agents") { try { agents = JSON.parse(a[++i]) ?? {}; } catch {} } // a torn kv value only costs the live states
	else if (a[i] === "--asked") { try { asked = JSON.parse(a[++i]) ?? {}; } catch {} }
	else dirs.add(a[i]);
}
const repos = new Map(); // git common dir -> { cwds: the dirs inside it, a listed one first; listed }
const kept = new Set(); // git common dirs of the --keep DIRs
const lost = []; // listed dirs that aren't in a repo
await Promise.all([...new Set([...listed, ...dirs, ...keep])].map(async (cwd) => {
	const r = await runCommand(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, timeout: 2_000 });
	if (r.code) { if (listed.has(cwd)) lost.push({ dir: cwd, name: basename(cwd), listed: true, status: null, error: `${cwd} isn't a git checkout: ${r.err || `git exited ${r.code}`}`, waiting: [] }); return; }
	if (keep.has(cwd)) kept.add(r.out);
	const known = repos.get(r.out);
	if (listed.has(cwd)) repos.set(r.out, { cwds: [cwd, ...(known?.cwds ?? [])], listed: true });
	else if (known) known.cwds.push(cwd);
	else if (existsSync(join(r.out, "build-loop"))) repos.set(r.out, { cwds: [cwd], listed: false });
}));
// git names paths resolved, but a pane reports the path it was given (an agent: /var for /private/var)
const unresolved = (p) => { try { return p.startsWith("/private/") && realpathSync(p.slice(8)) === p ? [p.slice(8)] : []; } catch { return []; } };
const shown = await Promise.all([...repos].map(async ([common, { cwds, listed }]) => {
	const dir = dirname(common), name = basename(dir), cwd = cwds[0];
	const evidence = (id) => existsSync(join(dir, ".evidence", id));
	const setup = !listed || existsSync(join(dir, ".build-loop.json")) ? null : { check: existsSync(join(dir, "scripts/check")) ? "scripts/check" : "" };
	const base = { dir, name, evidence, listed, setup, wanted: listed && cwds.some((c) => wanted.has(c)), feed: readFeed(join(common, "build-loop/feed.jsonl")) };
	if (!existsSync(join(common, "build-loop"))) return { ...base, status: null, error: null, waiting: [] }; // listed, never run
	const r = await runCommand([process.execPath, bin, "status", "--json"], { cwd, timeout: 3_000 });
	let s = null;
	try { s = JSON.parse(r.out); } catch {}
	// exit 1 with a report names its unreadable files (towerView shows them); anything else is the error
	if (!s || s.error) return { ...base, status: null, error: s?.error || r.err || `build-loop status --json exited ${r.code}`, ...(await waiting(cwd)) };
	if (!listed && !kept.has(common) && !s.running && !s.active.length && !s.unreadable.length) return null;
	// a running loop's status line shows in its repo, every worktree of it wherever those are, and the panes' own spellings of them
	const wt = s.running ? await runCommand(["git", "worktree", "list", "--porcelain"], { cwd, timeout: 2_000 }) : { out: "" };
	const resolved = [dir, ...wt.out.split("\n").filter((l) => l.startsWith("worktree ")).map((l) => l.slice(9))];
	const dirs = s.running ? [...new Set([...resolved, ...resolved.flatMap(unresolved), ...cwds])] : [];
	return { ...base, dirs, status: s, error: r.code && !s.unreadable.length ? r.err || `build-loop status --json exited ${r.code}` : null, ...(await waiting(cwd)) };
}));
async function waiting(cwd) {
	const r = await runCommand([process.execPath, bin, "waiting"], { cwd, timeout: 5_000 });
	try { if (!r.code) return { waiting: JSON.parse(r.out), waitingError: null }; } catch {}
	return { waiting: null, waitingError: r.err || `build-loop waiting exited ${r.code}` };
}
console.log(JSON.stringify({ ...towerView([...shown.filter(Boolean), ...lost].sort((a, b) => a.name.localeCompare(b.name) || a.dir.localeCompare(b.dir)), Date.now(), agents, asked), bin }));
