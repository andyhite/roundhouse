// src/runtime/project-state.ts: a checkout's identity and where its state lives, on real files in a scratch HOME, with
// git answered by a fake (rev-parse's common dir is the checkout's .git, ls-files says whether state.json is tracked).
import { expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkoutOf, projectState, projectsDir, readStateDir, requireState, setUpIdentity, SETUP_LOCK } from "../../../src/runtime/project-state.ts";
import { fileLock } from "../../../src/runtime/file-lock.ts";
import { scratchDir } from "../../support/loop-fixture.js";

function world() {
	const base = scratchDir("roundhouse-identity-");
	const env = { HOME: join(base, "home"), XDG_STATE_HOME: join(base, "state"), PATH: process.env.PATH };
	const tracked = new Set();
	// cwd is a checkout (a .git dir) or a linked worktree (a .git file naming <common>/worktrees/<name>)
	const run = async (cmd, { cwd }) => {
		const ok = (out) => ({ code: 0, out, err: "" });
		if (cmd[1] === "rev-parse") {
			let d = cwd;
			while (!existsSync(join(d, ".git"))) { if (d === "/") return { code: 128, out: "", err: "fatal: not a git repository" }; d = join(d, ".."); }
			const g = join(d, ".git");
			return ok(statSync(g).isDirectory() ? g : readFileSync(g, "utf8").match(/^gitdir: (.+)$/m)[1].replace(/\/worktrees\/[^/]+$/, ""));
		}
		if (cmd[1] === "ls-files") return ok(tracked.has(cwd) ? ".roundhouse/state.json\0" : "");
		throw new Error(`unexpected ${cmd.join(" ")}`);
	};
	const repo = (name) => { const dir = join(base, name); mkdirSync(join(dir, ".git"), { recursive: true }); return dir; };
	const at = async (dir) => checkoutOf(run, dir, env);
	const init = async (dir, opts = {}) => setUpIdentity(run, await at(dir), { env, ...opts });
	const state = async (dir) => projectState(await at(dir), { env, run });
	const idOf = (dir) => JSON.parse(readFileSync(join(dir, ".roundhouse/state.json"), "utf8")).id;
	return { base, env, run, tracked, repo, at, init, state, idOf };
}

test("init makes an ignored identity and a private state dir once; a rerun keeps both and the user's ignore lines", async () => {
	const w = world(), dir = w.repo("a");
	expect((await w.state(dir)).kind).toBe("absent");
	expect(await readStateDir(w.run, dir, { env: w.env })).toBeNull(); // a read makes nothing
	expect(existsSync(join(dir, ".roundhouse"))).toBe(false);
	const first = await w.init(dir);
	const id = w.idOf(dir);
	expect(first.state.dir).toBe(join(w.env.XDG_STATE_HOME, "roundhouse/projects", id));
	expect(readFileSync(join(dir, ".roundhouse/.gitignore"), "utf8")).toBe("/state.json\n");
	expect(statSync(first.state.dir).mode & 0o777).toBe(0o700);
	expect(JSON.parse(readFileSync(join(first.state.dir, "project.json"), "utf8"))).toMatchObject({ id, checkout: dir });
	writeFileSync(join(dir, ".roundhouse/.gitignore"), "/scratch\n");
	const again = await w.init(dir);
	expect(again.state.id).toBe(id);
	expect(readFileSync(join(dir, ".roundhouse/.gitignore"), "utf8")).toBe("/scratch\n/state.json\n");
});

test("a linked worktree resolves the main checkout's identity and ignores its own copy", async () => {
	const w = world(), dir = w.repo("a");
	const { state } = await w.init(dir);
	const wt = join(w.base, "wt");
	mkdirSync(join(wt, ".roundhouse"), { recursive: true });
	writeFileSync(join(wt, ".git"), `gitdir: ${join(dir, ".git/worktrees/wt")}\n`);
	writeFileSync(join(wt, ".roundhouse/state.json"), JSON.stringify({ id: "00000000-0000-4000-8000-000000000000" }));
	expect(await readStateDir(w.run, wt, { env: w.env })).toBe(state.dir);
});

test("separate clones get separate identities; two inits at once end with one", async () => {
	const w = world(), a = w.repo("a"), b = w.repo("b");
	const [x, y] = await Promise.all([w.init(a), w.init(a)]);
	expect(x.state.id).toBe(y.state.id);
	expect((await w.init(b)).state.id).not.toBe(x.state.id);
});

test("an init that starts while another is between its record and its state.json waits, then keeps that identity", async () => {
	const w = world(), a = w.repo("a"), id = "0b1c2d3e-4f50-4617-8899-aabbccddeeff", dir = join(projectsDir(w.env), id);
	const lock = await fileLock(join(a, ".git", SETUP_LOCK));
	expect(lock.code).toBe(0);
	// the other init, mid-way: its state dir and record name this path, its state.json isn't there yet
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "project.json"), JSON.stringify({ id, checkout: a }));
	let settled = false;
	const second = w.init(a).finally(() => { settled = true; });
	await Bun.sleep(300);
	expect(settled).toBe(false);
	mkdirSync(join(a, ".roundhouse"), { recursive: true });
	writeFileSync(join(a, ".roundhouse/state.json"), JSON.stringify({ id }));
	lock.release();
	expect((await second).state.id).toBe(id);
});

test("a moved checkout keeps its state; a copy is refused until it takes a fresh identity, leaving the original's", async () => {
	const w = world(), a = w.repo("a");
	const { state } = await w.init(a);
	writeFileSync(join(state.dir, "log.jsonl"), "{}\n");
	const moved = join(w.base, "moved");
	renameSync(a, moved);
	const s = await requireState(w.run, moved, { env: w.env });
	expect(s.dir).toBe(state.dir);
	expect(JSON.parse(readFileSync(join(state.dir, "project.json"), "utf8")).checkout).toBe(moved);

	const copy = join(w.base, "copy");
	cpSync(moved, copy, { recursive: true });
	expect((await w.state(copy)).kind).toBe("conflict");
	await expect(requireState(w.run, copy, { env: w.env })).rejects.toThrow(/copy/);
	await expect(w.init(copy, { reconnect: state.id })).rejects.toThrow();
	const fresh = await w.init(copy, { fresh: true });
	expect(fresh.state.id).not.toBe(state.id);
	expect(w.idOf(moved)).toBe(state.id);
	expect((await w.state(moved)).dir).toBe(state.dir);
	await expect(w.init(moved, { fresh: true })).rejects.toThrow(/already has identity/);
});

test("requireState with an expected id refuses another project at the path before writing; the moved checkout itself is adopted", async () => {
	const w = world(), a = w.repo("a");
	const { state } = await w.init(a);
	const moved = join(w.base, "moved");
	renameSync(a, moved);
	const b = w.repo("a"); // another project at the old path
	const other = (await w.init(b, { fresh: true })).state; // its record names this path: a new clone takes --new
	const records = () => [state.dir, other.dir].map((d) => readFileSync(join(d, "project.json"), "utf8"));
	const before = records();
	await expect(requireState(w.run, b, { env: w.env, expect: state.id })).rejects.toThrow(`${b} is project ${other.id}, not ${state.id}`);
	expect(records()).toEqual(before);
	expect((await requireState(w.run, moved, { env: w.env, expect: state.id })).dir).toBe(state.dir);
	expect(JSON.parse(readFileSync(join(state.dir, "project.json"), "utf8")).checkout).toBe(moved);
});

test("a lost identity is reconnected only on request; missing, malformed, unsafe, tracked and unregistered are told apart", async () => {
	const w = world(), a = w.repo("a");
	const { state } = await w.init(a);
	rmSync(join(a, ".roundhouse/state.json"));
	const missing = await w.state(a);
	expect(missing).toMatchObject({ kind: "missing", candidates: [state.id] });
	await expect(w.init(a)).rejects.toThrow(/--reconnect/);
	await expect(w.init(a, { reconnect: "../../etc" })).rejects.toThrow(/UUID/);
	expect((await w.init(a, { reconnect: state.id })).state.dir).toBe(state.dir);

	writeFileSync(join(a, ".roundhouse/state.json"), "{");
	expect((await w.state(a)).kind).toBe("malformed");
	writeFileSync(join(a, ".roundhouse/state.json"), JSON.stringify({ id: "../x" }));
	expect((await w.state(a)).kind).toBe("malformed");
	rmSync(join(a, ".roundhouse/state.json"));
	symlinkSync(join(w.base, "elsewhere.json"), join(a, ".roundhouse/state.json"));
	expect((await w.state(a)).kind).toBe("unsafe");
	rmSync(join(a, ".roundhouse/state.json"));
	writeFileSync(join(a, ".roundhouse/state.json"), JSON.stringify({ id: state.id }));

	w.tracked.add(a);
	expect((await w.state(a)).kind).toBe("tracked");
	w.tracked.delete(a);

	const other = { ...w.env, XDG_STATE_HOME: join(w.base, "other-state") };
	expect((await projectState(await w.at(a), { env: other })).kind).toBe("unregistered");
	await expect(setUpIdentity(w.run, await w.at(a), { env: other })).rejects.toThrow(/no state/);
	expect(existsSync(projectsDir(other))).toBe(false);
});

test("a legacy store is named for roundhouse upgrade and holds back every state read", async () => {
	const w = world(), a = w.repo("a");
	mkdirSync(join(a, ".git/roundhouse"));
	expect((await w.state(a)).kind).toBe("legacy");
	await expect(w.init(a)).rejects.toThrow(/roundhouse upgrade/);
	const { state } = await w.init(a, { ignoreLegacy: true });
	expect((await w.state(a)).kind).toBe("legacy");
	rmSync(join(a, ".git/roundhouse"), { recursive: true });
	expect((await w.state(a)).dir).toBe(state.dir);
});
