// roundhouse project: the Add project picker's candidates, typed paths and Set up, against temp repos, a
// temp HOME and TMPDIR, and the fake kata (test/fake-kata.js).
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tool = join(import.meta.dir, "../bin/roundhouse");
const root = realpathSync(mkdtempSync(join(tmpdir(), "roundhouse-project-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const home = join(root, "home"), bin = join(root, "bin"), temp = join(root, "tmp"), code = join(root, "code");
for (const d of [home, bin, temp, code]) mkdirSync(d);
symlinkSync(join(import.meta.dir, "fake-kata.js"), join(bin, "kata"));
const env = { ...process.env, HOME: home, TMPDIR: temp, PATH: `${bin}:${process.env.PATH}`, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = (cwd, ...a) => expect(Bun.spawnSync(["git", ...a], { cwd, env }).exitCode).toBe(0);
const repo = (dir) => { mkdirSync(dir, { recursive: true }); git(dir, "init", "-q", "-b", "main"); git(dir, "commit", "--allow-empty", "-qm", "init"); return dir; };
const project = (...args) => {
	const p = Bun.spawnSync([process.execPath, tool, "project", ...args], { env, cwd: root });
	return { code: p.exitCode, json: JSON.parse(p.stdout.toString() || "null") };
};

test("candidates: each kata project's main checkouts, not its worktrees, missing or temp folders; then running loops; listed ones left out", () => {
	const alpha = repo(join(code, "alpha")), beta = repo(join(code, "beta")), gamma = repo(join(code, "gamma"));
	git(alpha, "worktree", "add", "-q", join(alpha, ".worktrees/x"), "-b", "x");
	const scratch = repo(join(temp, "scratch")); // a temp checkout that still exists
	const running = repo(join(code, "runner"));
	writeFileSync(join(home, "fake-kata-projects.json"), JSON.stringify({
		alpha: [alpha, join(alpha, ".worktrees/x"), join(temp, "deleted-run/repo"), scratch, join(alpha, "sub-folder-gone")],
		beta: [beta],
		gamma: [gamma],
	}));
	let r = project("candidates", "--listed", gamma, running, join(alpha, ".worktrees/x"));
	expect(r.code).toBe(0);
	expect(r.json.error).toBe(null);
	expect(r.json.items).toEqual([
		{ path: alpha, name: "alpha", group: "kata projects", detail: `alpha · ${alpha}` },
		{ path: beta, name: "beta", group: "kata projects", detail: `beta · ${beta}` },
		{ path: running, name: "runner", group: "Loops running", detail: running },
	]);
	// kata failing still offers the running loops, and says why kata's are missing
	writeFileSync(join(home, "fake-kata-projects.json"), "{");
	r = project("candidates", running);
	expect(r.json.items.map((i) => i.path)).toEqual([running]);
	expect(r.json.error).toContain("JSON");
	rmSync(join(home, "fake-kata-projects.json"));
});

test("candidates: a project kata knows only by its remote is the main checkout beside a known folder with that remote", () => {
	const near = join(code, "near"), moved = repo(join(code, "moved")), plotroom = repo(join(code, "plotroom")), other = repo(join(code, "other"));
	git(moved, "remote", "add", "origin", "git@github.com:o/Moved.git");
	git(plotroom, "remote", "add", "upstream", "https://github.com/o/plotroom");
	git(other, "remote", "add", "origin", "https://github.com/o/unrelated.git");
	git(plotroom, "worktree", "add", "-q", join(code, "plotroom-wt"), "-b", "wt"); // beside it too, but a worktree
	writeFileSync(join(home, "fake-kata-projects.json"), JSON.stringify({
		moved: [near, "github.com/o/moved"], // its old folder is gone; its parent is still where to look
		plotroom: ["github.com/o/plotroom"],
		nowhere: ["github.com/o/nowhere"],
	}));
	const r = project("candidates");
	expect(r.json.error).toBe(null);
	expect(r.json.items).toEqual([
		{ path: moved, name: "moved", group: "kata projects", detail: `moved · ${moved}` },
		{ path: plotroom, name: "plotroom", group: "kata projects", detail: `plotroom · ${plotroom}` },
	]);
	rmSync(join(home, "fake-kata-projects.json"));
});

test("resolve: a typed path, ~ or a worktree names its repo's main checkout; anything else says why", () => {
	const delta = repo(join(home, "delta"));
	git(delta, "worktree", "add", "-q", join(delta, ".worktrees/y"), "-b", "y");
	mkdirSync(join(delta, "src"));
	for (const typed of [delta, " ~/delta ", join(delta, "src"), join(delta, ".worktrees/y")]) expect(project("resolve", typed)).toEqual({ code: 0, json: { path: delta, name: "delta" } });
	mkdirSync(join(root, "plain"));
	const no = (typed, why) => { const r = project("resolve", typed); expect(r.code).toBe(1); expect(r.json.error).toContain(why); };
	no(join(root, "plain"), "isn't in a git repository");
	no(join(root, "nowhere"), "doesn't exist");
	no("delta", "full path");
});

test("setup: runs roundhouse init with the check in the checkout and lists the files it wrote; init's failure is the error", () => {
	const eps = repo(join(code, "epsilon"));
	let r = project("setup", eps, "--check", "bun test");
	expect(r.code).toBe(0);
	expect(r.json.ok).toBe(true);
	expect(r.json.wrote).toEqual([".kata.toml", ".roundhouse.json"]);
	expect(r.json.output).toContain("wrote .roundhouse.json (check: bun test)");
	expect(r.json.error).toBe(null);

	const zeta = repo(join(code, "zeta"));
	writeFileSync(join(home, "fail-kata-init"), "");
	r = project("setup", zeta, "--check", "make check");
	expect(r.code).toBe(1);
	expect(r.json.ok).toBe(false);
	expect(r.json.error).toContain("kata init failed: kata: init refused: no daemon");
	expect(r.json.wrote).toEqual([]);
	expect(existsSync(join(zeta, ".roundhouse.json"))).toBe(false);
	rmSync(join(home, "fail-kata-init"));
});

test("setup: lists a tracked .gitignore init changes by its exact path, already dirty or not; an untouched dirty file isn't listed", () => {
	writeFileSync(join(home, "kata-init-gitignore"), "");
	const eta = repo(join(code, "eta"));
	writeFileSync(join(eta, ".gitignore"), "node_modules/\n");
	git(eta, "add", ".gitignore");
	git(eta, "commit", "-qm", "ignore");
	expect(project("setup", eta, "--check", "bun test").json.wrote).toEqual([".gitignore", ".kata.toml", ".roundhouse.json"]);

	const theta = repo(join(code, "theta"));
	writeFileSync(join(theta, ".gitignore"), "node_modules/\n");
	writeFileSync(join(theta, "notes.md"), "a\n");
	git(theta, "add", ".gitignore", "notes.md");
	git(theta, "commit", "-qm", "ignore");
	writeFileSync(join(theta, ".gitignore"), "node_modules/\ndist/\n"); // uncommitted edits before Set up
	writeFileSync(join(theta, "notes.md"), "b\n");
	expect(project("setup", theta, "--check", "bun test").json.wrote).toEqual([".gitignore", ".kata.toml", ".roundhouse.json"]);
	rmSync(join(home, "kata-init-gitignore"));
});
