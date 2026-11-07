// build-loop supervise --projects JSON: what the Tern plugin (tern/host.luau) does about each project it keeps
// running, by supervision() in src/core.js, which says why. JSON: [{ dir (the main checkout), slots, own, exit,
// since, backoff }], what the plugin knows (see supervision()). Reads each repo's loop lock, stopped.json and
// start-error.json; a failure it finds on stderr is saved as start-error.json, so `status --json` (and the
// block) show it like the loop's own. Prints { now (epoch ms: the plugin's `since` for a launch it makes on
// this answer), projects: [{ dir, act, delay?, error?, args? }] }, args being what follows bin/build-loop for a
// start: run --session <the Tern session holding a pane in the repo, else one named after it> --slots N.
import { mkdirSync } from "node:fs";
import { basename, join } from "node:path";
import { runCommand } from "./command.js";
import { atomicWrite, lockOwner, ownerAlive, readJson, supervision } from "./core.js";

let projects;
try {
	const at = process.argv.indexOf("--projects");
	projects = JSON.parse(process.argv[at + 1]);
	if (at < 0 || !Array.isArray(projects)) throw new Error();
} catch { console.error("usage: build-loop supervise --projects JSON"); process.exit(2); }

const now = Date.now();
const safe = (f) => { try { return readJson(f); } catch { return null; } };
let tern = null; // tern inspect's sessions, read once and only for a start
const sessions = async () => (tern ??= runCommand(["tern", "inspect", "--json"], { timeout: 5_000 }).then((r) => { try { return JSON.parse(r.out).sessions ?? []; } catch { return []; } }));
const inside = (cwd, dir) => typeof cwd === "string" && (cwd === dir || cwd.startsWith(`${dir}/`) || cwd === `/private${dir}` || cwd.startsWith(`/private${dir}/`));
const out = await Promise.all(projects.map(async (p) => {
	const r = await runCommand(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: p.dir, timeout: 5_000 });
	if (r.code) return { dir: p.dir, act: "failed", error: `${p.dir} isn't a git checkout: ${r.err || `git exited ${r.code}`}` };
	const state = join(r.out, "build-loop");
	const d = supervision(p, { alive: ownerAlive(lockOwner(join(state, "loop.lock"))), stopped: safe(join(state, "stopped.json")), startError: safe(join(state, "start-error.json")) });
	if (d.save) { mkdirSync(state, { recursive: true }); atomicWrite(join(state, "start-error.json"), JSON.stringify({ at: now, error: d.error })); }
	const { save, ...answer } = d;
	if (d.act !== "start") return { dir: p.dir, ...answer };
	const held = (await sessions()).find((s) => s.tabs?.some((t) => t.blocks?.some((b) => inside(b.cwd, p.dir))));
	return { dir: p.dir, ...answer, args: ["run", "--session", held?.name ?? basename(p.dir), "--slots", String(p.slots ?? 8)] };
}));
console.log(JSON.stringify({ now, projects: out }));
