// roundhouse upgrade and state-dir (src/projects/upgrade.ts, state-dir.ts) in-process against real git and real files in
// a temp HOME and XDG state home. A legacy repo has a committed .roundhouse.json and a populated <git dir>/roundhouse; the
// tests check what moves, what is rewritten, what refuses (changing nothing) and that a rerun converges.
import { expect } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { main } from "../../../src/projects/upgrade.ts";
import { main as stateDirMain } from "../../../src/projects/state-dir.ts";
import { fileLock } from "../../../src/runtime/file-lock.ts";
import { projectsDir } from "../../../src/runtime/project-state.ts";
import { runCommand } from "../../../src/runtime/command.ts";
import { git, gitEnv } from "../../support/git.js";
import { concurrent as test, scratchDir } from "../../support/loop-fixture.js";

const CONFIG = `{ "check": "true",\r\n  "push": false }`; // not what JSON.stringify prints: the move must keep the bytes
const RECORD = (old, state = "done") => ({ runId: "r1", id: "x-1", title: "t", role: "generator", token: "tok", session: "s", state, start: 1, wt: "/wt/x-1", tab: null, done: {}, notes: [], launch: {}, statusFile: `${old}/runs/r1.status` });
const MOVED = ["feed.jsonl", "log.jsonl", "plans", "project.json", "runs", "verify"];

// A real repo on main with a committed .roundhouse.json (config: null: none) and, when populated, a legacy store: runs/ (a
// finished run record naming the old dir), log.jsonl, feed.jsonl, verify/key, plans/. run(main, argv): a command in-process.
async function fixture({ config = CONFIG, populated = true } = {}) {
	const dir = scratchDir("roundhouse-upgrade-"), repo = join(dir, "repo"), home = join(dir, "home");
	for (const d of [repo, home]) mkdirSync(d);
	const env = gitEnv({ HOME: home, XDG_STATE_HOME: join(home, ".state") });
	await git(repo, "init", "-q", "-b", "main");
	writeFileSync(join(repo, "f.txt"), "one\n");
	if (config !== null) writeFileSync(join(repo, ".roundhouse.json"), config);
	await git(repo, "add", "."); await git(repo, "commit", "-q", "-m", "one");
	const old = join(realpathSync(repo), ".git/roundhouse");
	if (populated) {
		for (const d of ["runs", "verify", "plans"]) mkdirSync(join(old, d), { recursive: true });
		writeFileSync(join(old, "runs/r1.json"), JSON.stringify(RECORD(old)));
		writeFileSync(join(old, "log.jsonl"), `{"end":"2026-01-01"}\n`);
		writeFileSync(join(old, "feed.jsonl"), `{"line":"writing ${old}/feed.jsonl, not ${old}-other"}\n`);
		writeFileSync(join(old, "verify/key"), "secret-key");
		writeFileSync(join(old, "plans/p1.md"), "plan\n");
	}
	const out = [], err = [];
	const run = async (cmd, argv, deps = {}) => { out.length = err.length = 0; const code = await cmd({ argv, cwd: repo, env, stdout: (t) => out.push(t), stderr: (t) => err.push(t), ...deps }); return { code, out: out.join("\n"), err: err.join("\n") }; };
	return { dir, repo, home, env, old, git: (...a) => git(repo, ...a), upgrade: (deps) => run(main, ["upgrade"], deps), stateDir: (deps) => run(stateDirMain, ["state-dir"], deps), state: () => join(projectsDir(env), readdirSync(projectsDir(env))[0]) };
}

// Every file's content and mode; directories by existence. skip: a name not walked.
function tree(root, skip = []) {
	const out = {};
	const walk = (dir) => {
		for (const name of readdirSync(dir)) {
			if (skip.includes(name)) continue;
			const p = join(dir, name), st = lstatSync(p);
			if (st.isDirectory()) { out[p] = "dir"; walk(p); } else out[p] = `${st.mode} ${createHash("sha1").update(readFileSync(p)).digest("hex")}`;
		}
	};
	walk(root);
	return out;
}
// The working tree, the legacy store and the user's home (the state home): what a refusal must leave alone.
const everything = (f) => ({ ...tree(f.repo, [".git"]), ...(existsSync(f.old) ? tree(f.old) : {}), ...tree(f.home) });

test("a populated legacy store moves with its contents and the old path rewritten; the config moves byte for byte and is committed on main; a rerun has nothing to do", async () => {
	const f = await fixture();
	const before = await f.git("rev-parse", "main");
	const r = await f.upgrade();
	expect([r.code, r.err]).toEqual([0, ""]);
	const state = f.state();
	expect(existsSync(f.old)).toBe(false);
	expect(readdirSync(state).sort()).toEqual(MOVED);
	expect(readFileSync(join(state, "log.jsonl"), "utf8")).toBe(`{"end":"2026-01-01"}\n`);
	expect(readFileSync(join(state, "verify/key"), "utf8")).toBe("secret-key");
	expect(readFileSync(join(state, "plans/p1.md"), "utf8")).toBe("plan\n");
	expect(JSON.parse(readFileSync(join(state, "runs/r1.json"), "utf8")).statusFile).toBe(`${state}/runs/r1.status`);
	// only the old dir's own path: a name that merely starts with it is left alone
	expect(readFileSync(join(state, "feed.jsonl"), "utf8")).toBe(`{"line":"writing ${state}/feed.jsonl, not ${f.old}-other"}\n`);
	expect(readFileSync(join(f.repo, ".roundhouse/config.json"), "utf8")).toBe(CONFIG);
	expect(existsSync(join(f.repo, ".roundhouse.json"))).toBe(false);
	expect(readFileSync(join(f.repo, ".roundhouse/.gitignore"), "utf8")).toBe("/state.json\n");
	expect(r.out).toContain("committed on main: chore: move .roundhouse.json to .roundhouse/config.json");
	expect(await f.git("rev-parse", "main^")).toBe(before);
	expect(await f.git("log", "-1", "--format=%s")).toBe("chore: move .roundhouse.json to .roundhouse/config.json");
	expect(await f.git("ls-tree", "-r", "--name-only", "main")).toBe(["f.txt", ".roundhouse/.gitignore", ".roundhouse/config.json"].sort().join("\n"));
	expect(await f.git("show", "main:.roundhouse/config.json")).toBe(CONFIG);
	expect(await f.git("status", "--porcelain")).toBe(""); // state.json is ignored
	const again = await f.upgrade();
	expect([again.code, again.out]).toEqual([0, expect.stringContaining("Nothing to upgrade")]);
});

test("a live loop owner, a verify holding a slot, a held publish lock or a run that may still run refuse the upgrade and change nothing", async () => {
	const f = await fixture();
	// each refusal: the scene as planted stays exactly as it was
	const no = async (why) => { const before = everything(f), r = await f.upgrade(); expect([why, r.code, r.err]).toEqual([why, 1, expect.stringContaining(why)]); expect(everything(f)).toEqual(before); };
	const put = (rel, text) => { mkdirSync(join(f.old, rel, ".."), { recursive: true }); writeFileSync(join(f.old, rel), text); };
	// a live loop (this process is alive)
	put("loop.lock/owner.json", JSON.stringify({ protocol: 2, pid: process.pid, token: "t" }));
	await no("a loop runs");
	rmSync(join(f.old, "loop.lock"), { recursive: true });
	// a verify holding a check slot
	put("verify/holder.0.json", JSON.stringify({ pid: process.pid, since: Date.now(), for: "check" }));
	await no("roundhouse verify");
	rmSync(join(f.old, "verify/holder.0.json"));
	// a run whose session may still run, and a record it can't read
	put("runs/r2.json", JSON.stringify({ ...RECORD(f.old, "running"), runId: "r2" }));
	await no("may still be running");
	rmSync(join(f.old, "runs/r2.json"));
	put("runs/torn.json", "{");
	await no("not a readable run record");
	rmSync(join(f.old, "runs/torn.json"));
	// the publish lock held by a roundhouse merge
	const lock = await fileLock(join(realpathSync(f.repo), ".git/roundhouse-merge.lock"));
	expect(lock.code).toBe(0);
	try { await no("roundhouse merge is publishing"); } finally { lock.release(); }
	// all clear: it goes through
	expect((await f.upgrade()).code).toBe(0);
});

test("an interrupted upgrade (some entries moved, a stale partial copy) completes on a rerun; across devices an entry is copied then renamed into place", async () => {
	const f = await fixture();
	let moves = 0;
	const crash = (from, to) => { if (++moves === 3) throw new Error("killed"); renameSync(from, to); };
	const first = await f.upgrade({ rename: crash });
	expect(first.code).toBe(1);
	expect(first.err).toContain("Run roundhouse upgrade again");
	const state = f.state();
	expect(readdirSync(f.old).length).toBeGreaterThan(0); // not done
	expect(readdirSync(state).length).toBeGreaterThan(1); // but some entries are across
	mkdirSync(join(state, "plans.upgrade-partial"), { recursive: true }); // a stale copy of an interrupted EXDEV move
	writeFileSync(join(state, "plans.upgrade-partial/junk"), "x");
	const exdev = () => { throw Object.assign(new Error("cross-device"), { code: "EXDEV" }); };
	const second = await f.upgrade({ rename: exdev });
	expect([second.code, second.err]).toEqual([0, ""]);
	expect(existsSync(f.old)).toBe(false);
	expect(readdirSync(state).sort()).toEqual(MOVED);
	expect(readFileSync(join(state, "plans/p1.md"), "utf8")).toBe("plan\n");
	expect(JSON.parse(readFileSync(join(state, "runs/r1.json"), "utf8")).statusFile).toBe(`${state}/runs/r1.status`);
	expect(readFileSync(join(f.repo, ".roundhouse/config.json"), "utf8")).toBe(CONFIG);
});

test("an existing destination with other content is refused naming both paths and nothing moves; an identical one is dropped from the source", async () => {
	const f = await fixture();
	expect((await f.upgrade()).code).toBe(0);
	const state = f.state();
	mkdirSync(f.old);
	writeFileSync(join(f.old, "log.jsonl"), `{"end":"other"}\n`);
	const before = everything(f);
	const no = await f.upgrade();
	expect(no.code).toBe(1);
	expect(no.err).toContain(join(f.old, "log.jsonl"));
	expect(no.err).toContain(join(state, "log.jsonl"));
	expect(everything(f)).toEqual(before);
	writeFileSync(join(f.old, "log.jsonl"), `{"end":"2026-01-01"}\n`); // what the destination holds
	const yes = await f.upgrade();
	expect([yes.code, yes.err]).toEqual([0, ""]);
	expect(existsSync(f.old)).toBe(false);
	expect(readFileSync(join(state, "log.jsonl"), "utf8")).toBe(`{"end":"2026-01-01"}\n`);
});

test("a .roundhouse.json with local changes is moved but not committed: the git commands are printed and main is untouched", async () => {
	const f = await fixture({ populated: false });
	const edited = `{"check":"make"}`;
	writeFileSync(join(f.repo, ".roundhouse.json"), edited);
	const before = await f.git("rev-parse", "main");
	const r = await f.upgrade();
	expect(r.code).toBe(0);
	expect(readFileSync(join(f.repo, ".roundhouse/config.json"), "utf8")).toBe(edited);
	expect(await f.git("rev-parse", "main")).toBe(before);
	expect(r.out).toContain("has local changes");
	expect(r.out).toContain("commit -m 'chore: move .roundhouse.json to .roundhouse/config.json'");
	// the printed commands, run: main gets the move and only it (never state.json)
	const line = r.out.split("\n").find((l) => l.includes(" add -- "));
	const ran = await runCommand(["sh", "-c", line.trim()], { cwd: f.repo, env: f.env });
	expect([line, ran.code, ran.err]).toEqual([line, 0, ""]);
	expect(await f.git("ls-tree", "-r", "--name-only", "main")).toBe([".roundhouse/.gitignore", ".roundhouse/config.json", "f.txt"].join("\n"));
	expect(await f.git("show", "main:.roundhouse/config.json")).toBe(edited);
	expect(await f.git("status", "--porcelain")).toBe("");
});

test("a checkout on another branch gets the config moved and the commands to commit it, never a commit on the wrong branch", async () => {
	const f = await fixture({ populated: false });
	await f.git("checkout", "-q", "-b", "side");
	const main = await f.git("rev-parse", "main");
	const r = await f.upgrade();
	expect(r.code).toBe(0);
	expect(r.out).toContain("the main checkout isn't on main");
	expect(await f.git("rev-parse", "main")).toBe(main);
	expect(await f.git("rev-parse", "side")).toBe(main);
	expect(existsSync(join(f.repo, ".roundhouse/config.json"))).toBe(true);
});

test("a repo with nothing to upgrade says so and exits 0 and makes nothing; extra arguments are a usage error; outside git it refuses", async () => {
	const f = await fixture({ config: null, populated: false });
	const before = everything(f);
	expect(await f.upgrade()).toMatchObject({ code: 0, out: expect.stringContaining("Nothing to upgrade") });
	expect(everything(f)).toEqual(before);
	const bad = await f.upgrade({ argv: ["upgrade", "--force"] });
	expect(bad.code).toBe(2);
	const plain = join(f.dir, "plain");
	mkdirSync(plain);
	expect((await f.upgrade({ cwd: plain })).code).toBe(1);
});

test("state-dir prints the state dir, or why there is none and the next step, and makes nothing", async () => {
	const f = await fixture();
	const before = everything(f);
	const legacy = await f.stateDir();
	expect([legacy.code, legacy.out, legacy.err]).toEqual([1, "", expect.stringContaining("roundhouse upgrade")]);
	expect(everything(f)).toEqual(before);
	expect((await f.upgrade()).code).toBe(0);
	const ok = await f.stateDir();
	expect([ok.code, ok.out, ok.err]).toEqual([0, f.state(), ""]);
	const fresh = await fixture({ config: null, populated: false });
	const none = await fresh.stateDir();
	expect([none.code, none.err]).toEqual([1, expect.stringContaining("roundhouse init")]);
	expect(existsSync(projectsDir(fresh.env))).toBe(false);
});
