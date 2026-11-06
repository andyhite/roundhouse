// build-loop tower [DIR...]: what the Tern block build-loop.loops shows; tern/host.luau runs it every
// 2 s with the working directory of every pane on its host. Read-only. DIRs are grouped by repo (git
// common dir); each repo with build-loop state runs `status --json` on its own deadline, so a slow or
// broken repo costs only its own section. Repos with a running loop, saved active sessions or state
// that can't be read are kept, by folder name. Prints towerView's JSON (src/core.js).
import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { runCommand } from "./command.js";
import { towerView } from "./core.js";

const bin = join(import.meta.dir, "../bin/build-loop");
const repos = new Map(); // git common dir -> a DIR inside it
await Promise.all([...new Set(process.argv.slice(3))].map(async (cwd) => {
	const r = await runCommand(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, timeout: 2_000 });
	if (!r.code && existsSync(join(r.out, "build-loop")) && !repos.has(r.out)) repos.set(r.out, cwd);
}));
const shown = await Promise.all([...repos].map(async ([common, cwd]) => {
	const dir = dirname(common), name = basename(dir);
	const r = await runCommand([process.execPath, bin, "status", "--json"], { cwd, timeout: 3_000 });
	let s = null;
	try { s = JSON.parse(r.out); } catch {}
	// exit 1 with a report names its unreadable files (towerView shows them); anything else is the error
	if (!s || s.error) return { dir, name, status: null, error: s?.error || r.err || `build-loop status --json exited ${r.code}` };
	const keep = s.running || s.active.length || s.unreadable.length;
	return keep ? { dir, name, status: s, error: r.code && !s.unreadable.length ? r.err || `build-loop status --json exited ${r.code}` : null } : null;
}));
console.log(JSON.stringify(towerView(shown.filter(Boolean).sort((a, b) => a.name.localeCompare(b.name) || a.dir.localeCompare(b.dir)))));
