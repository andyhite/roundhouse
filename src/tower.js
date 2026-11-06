// build-loop tower [--project DIR]... [DIR...]: what the Tern block build-loop.loops shows; tern/host.luau
// runs it every 2 s with the projects listed in the block (--project, each a main checkout) and the
// working directory of every pane on its host. Read-only. Dirs are grouped by repo (git common dir); each
// repo with build-loop state runs `status --json` on its own deadline, so a slow or broken repo costs
// only its own section. A listed project always gets a section, stopped or not set up (no .build-loop.json)
// included, and so does a listed folder that isn't a repo any more (its error says so). An unlisted repo
// is kept, by folder name, while it has a running loop, saved active sessions or state that can't be read.
// Each kept repo's `waiting` list (what's waiting on you) comes with it. Prints towerView's JSON
// (src/core.js) plus `bin`, this checkout's bin/build-loop, which the block runs `reply` and `project`
// through.
import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { runCommand } from "./command.js";
import { towerView } from "./core.js";

const bin = join(import.meta.dir, "../bin/build-loop");
const listed = new Set(), dirs = new Set();
for (let a = process.argv.slice(3), i = 0; i < a.length; i++) a[i] === "--project" ? listed.add(a[++i]) : dirs.add(a[i]);
const repos = new Map(); // git common dir -> { cwd: a dir inside it, listed }
const lost = []; // listed dirs that aren't in a repo
await Promise.all([...new Set([...listed, ...dirs])].map(async (cwd) => {
	const r = await runCommand(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, timeout: 2_000 });
	if (r.code) { if (listed.has(cwd)) lost.push({ dir: cwd, name: basename(cwd), listed: true, status: null, error: `${cwd} isn't a git checkout: ${r.err || `git exited ${r.code}`}`, waiting: [] }); return; }
	const known = repos.get(r.out);
	if (listed.has(cwd)) repos.set(r.out, { cwd, listed: true });
	else if (!known && existsSync(join(r.out, "build-loop"))) repos.set(r.out, { cwd, listed: false });
}));
const shown = await Promise.all([...repos].map(async ([common, { cwd, listed }]) => {
	const dir = dirname(common), name = basename(dir);
	const evidence = (id) => existsSync(join(dir, ".evidence", id));
	const setup = !listed || existsSync(join(dir, ".build-loop.json")) ? null : { check: existsSync(join(dir, "scripts/check")) ? "scripts/check" : "" };
	const base = { dir, name, evidence, listed, setup };
	if (!existsSync(join(common, "build-loop"))) return { ...base, status: null, error: null, waiting: [] }; // listed, never run
	const r = await runCommand([process.execPath, bin, "status", "--json"], { cwd, timeout: 3_000 });
	let s = null;
	try { s = JSON.parse(r.out); } catch {}
	// exit 1 with a report names its unreadable files (towerView shows them); anything else is the error
	if (!s || s.error) return { ...base, status: null, error: s?.error || r.err || `build-loop status --json exited ${r.code}`, ...(await waiting(cwd)) };
	const keep = listed || s.running || s.active.length || s.unreadable.length;
	return keep ? { ...base, status: s, error: r.code && !s.unreadable.length ? r.err || `build-loop status --json exited ${r.code}` : null, ...(await waiting(cwd)) } : null;
}));
async function waiting(cwd) {
	const r = await runCommand([process.execPath, bin, "waiting"], { cwd, timeout: 5_000 });
	try { if (!r.code) return { waiting: JSON.parse(r.out), waitingError: null }; } catch {}
	return { waiting: null, waitingError: r.err || `build-loop waiting exited ${r.code}` };
}
console.log(JSON.stringify({ ...towerView([...shown.filter(Boolean), ...lost].sort((a, b) => a.name.localeCompare(b.name) || a.dir.localeCompare(b.dir))), bin }));
