// The world the test/src/tower/*.test.js files share: `roundhouse tower`'s main run in this process over a world of repos
// (test/support/repo-world.js) and a fake kata, one world per test, found through the test's async context. Verify waiters are
// fake pids that `alive` says live or not.
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { main as towerMain } from "../../src/tower/tower.ts";
import { concurrent } from "./loop-fixture.js";
import { identify } from "./identity.js";
import { repoWorld } from "./repo-world.js";

const current = new AsyncLocalStorage();
export const world = () => current.getStore().w;
export const test = (name, fn) => concurrent(name, () => current.run({ w: repoWorld({ prefix: "tower-" }), live: new Set() }, fn));
// One clock for every file: ages and durations are computed against ROUNDHOUSE_NOW, never the wall clock.
export const NOW = Date.now();
// Never alive; a fake verify waiter's pid is alive until endLive.
export const DEAD_PID = 999_999_999;
let nextPid = 900_000;
export const alive = (pid) => pid === process.pid || current.getStore().live.has(pid);
export const spawnLive = (n) => Array.from({ length: n }, () => { const pid = nextPid++; current.getStore().live.add(pid); return { pid }; });
export const endLive = (procs) => { for (const p of procs) current.getStore().live.delete(p.pid); };
export const root = () => { const r = join(world().base, "r"); mkdirSync(r); return r; };
// A project's committed settings, as roundhouse init writes them.
export const config = (dir, text) => { mkdirSync(join(dir, ".roundhouse"), { recursive: true }); writeFileSync(join(dir, ".roundhouse/config.json"), text); };
// put(file, data) writes into the repo's state dir (XDG, as roundhouse init leaves it); the first put gives the repo its identity,
// as the old .git/roundhouse existing did: a repo that never put is one whose loop never ran.
export async function repo(parent, name) {
	const r = world().repo(join(parent, name)), dir = r.dir, env = world().env;
	let state = null;
	const ensure = () => (state ??= identify(dir, env));
	const put = (file, data) => { const at = join(ensure(), file); mkdirSync(join(at, ".."), { recursive: true }); writeFileSync(at, typeof data === "string" ? data : JSON.stringify(data)); };
	return { dir, sha: r.refs.get("main"), put, r, get state() { return ensure(); } };
}
// Bare dirs are listed projects; flags (--keep DIR, --wanted DIR, ...) pass through with their value.
// ROUNDHOUSE_DEADLINE_SCALE: these tests read what the tower shows, not how fast.
const towerArgs = (args) => args.flatMap((a, i) => (a.startsWith("--") || args[i - 1]?.startsWith("--") ? [a] : ["--project", a]));
export const towerRaw = (args, extra = {}) => world().main(towerMain, ["tower", ...towerArgs(args)], { env: { ROUNDHOUSE_DEADLINE_SCALE: "10", ROUNDHOUSE_NOW: String(NOW), ...extra }, alive });
export const towerIn = async (extra, ...args) => {
	const p = await towerRaw(args, extra);
	if (p.code !== 0 || !p.out) throw new Error(`tower ${args.join(" ")}: exit ${p.code}, empty or failed output; stderr: ${p.err}`);
	return JSON.parse(p.out);
};
export const tower = (...args) => towerIn({}, ...args);
