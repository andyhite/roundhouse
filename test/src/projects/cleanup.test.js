// roundhouse cleanup's main() in-process on real git (a temp repo, a bare remote) with a fake kata that lists the closed
// issues: what it removes, what it leaves alone, --dry-run, --remote and the managed refusal.
import { expect } from "bun:test";
import { appendFileSync, chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { main as cleanup } from "../../../src/projects/cleanup.ts";
import { main as doctor } from "../../../src/projects/doctor.ts";
import { git } from "../../support/git.js";
import { concurrent, scratchDir } from "../../support/loop-fixture.js";

// Closed issues: aaaa merged (clean worktree + local branch + remote branch, all in main), bbbb with a commit main lacks,
// cccc with an uncommitted change (its HEAD is in main), dddd whose worktree folder is gone; and open eeee, merged.
async function world(closed = ["aaaa", "bbbb", "cccc", "dddd"]) {
	const dir = scratchDir("roundhouse-cleanup-"), repo = join(dir, "repo"), bin = join(dir, "bin"), home = join(dir, "home");
	for (const d of [repo, bin, home]) mkdirSync(d);
	const env = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
	delete env.ROUNDHOUSE_MANAGED;
	await git(repo, "init", "-q", "-b", "main");
	mkdirSync(join(repo, ".roundhouse"));
	writeFileSync(join(repo, ".roundhouse/config.json"), JSON.stringify({ check: "true" }));
	writeFileSync(join(repo, ".kata.toml"), `[project]\nname = "proj"\n`);
	writeFileSync(join(repo, "f.txt"), "one\n");
	await git(repo, "add", "."); await git(repo, "commit", "-q", "-m", "one");
	appendFileSync(join(repo, ".git/info/exclude"), ".worktrees/\n");
	await git(dir, "init", "-q", "--bare", "remote.git");
	await git(repo, "remote", "add", "origin", join(dir, "remote.git"));
	await git(repo, "push", "-q", "origin", "main");
	const wt = (id) => join(repo, ".worktrees", id);
	for (const id of ["aaaa", "cccc", "dddd", "eeee"]) await git(repo, "worktree", "add", "-q", "-b", `roundhouse/${id}`, wt(id), "main");
	await git(repo, "worktree", "add", "-q", "-b", "roundhouse/bbbb", wt("bbbb"), "main");
	writeFileSync(join(wt("bbbb"), "b.txt"), "x\n");
	await git(wt("bbbb"), "add", "."); await git(wt("bbbb"), "commit", "-q", "-m", "bbbb");
	writeFileSync(join(wt("cccc"), "dirty.txt"), "x\n");
	await git(repo, "push", "-q", "origin", "roundhouse/aaaa");
	Bun.spawnSync(["rm", "-rf", wt("dddd")]);
	writeFileSync(join(bin, "closed.json"), JSON.stringify({ issues: closed.map((short_id) => ({ short_id, status: "closed", metadata: {} })) }));
	writeFileSync(join(bin, "kata"), `#!/bin/sh\ncase "$1" in list) cat "${join(bin, "closed.json")}" ;; *) exit 2 ;; esac\n`);
	chmodSync(join(bin, "kata"), 0o755);
	const run = async (argv, extra = {}) => {
		const out = [], err = [];
		const code = await cleanup({ argv: ["cleanup", ...argv], cwd: repo, env: { ...env, ...extra }, stdout: (t) => out.push(t), stderr: (t) => err.push(t) });
		return { code, out: out.join("\n"), err: err.join("\n") };
	};
	const state = async () => [await git(repo, "worktree", "list", "--porcelain"), await git(repo, "branch", "--list"), await git(repo, "branch", "-r"), await git(repo, "status", "--porcelain")].join("\n");
	return { repo, env, wt, run, state };
}

concurrent("cleanup removes what doctor calls safe, never the worktrees holding commits or uncommitted changes", async () => {
	const { repo, wt, run, env } = await world();
	const r = await run([]);
	expect(r.code).toBe(0);
	expect(r.out).toContain(`removed worktree ${wt("aaaa")}`);
	expect(r.out).toContain(`removed worktree ${wt("dddd")}`); // folder gone: only git's record
	expect(r.out).toContain("deleted branch roundhouse/aaaa");
	expect(r.out).toContain("deleted branch roundhouse/dddd");
	expect(r.out).toContain("skipped: remote branch origin/roundhouse/aaaa of closed issue aaaa is in main: pass --remote to delete it.");
	expect(r.out).toContain("has commits main lacks");
	expect(r.out).toContain("has uncommitted changes");
	// cccc's branch is in main but checked out in the worktree that stays: it stays too
	expect(r.out).toContain(`left alone: branch roundhouse/cccc of closed issue cccc is in main, but it is checked out in ${wt("cccc")}`);
	expect(existsSync(wt("aaaa"))).toBe(false);
	expect(existsSync(wt("bbbb"))).toBe(true);
	expect(existsSync(wt("cccc"))).toBe(true);
	expect(existsSync(wt("eeee"))).toBe(true); // its issue is open
	const branches = (await git(repo, "branch", "--format=%(refname:short)")).split("\n");
	expect(branches).toEqual(expect.arrayContaining(["roundhouse/bbbb", "roundhouse/cccc", "roundhouse/eeee"]));
	expect(branches).not.toContain("roundhouse/aaaa");
	expect(await git(repo, "branch", "-r")).toContain("origin/roundhouse/aaaa");
	const out = [];
	await doctor({ argv: ["doctor", "--json"], cwd: repo, env, stdout: (t) => out.push(t), stderr: () => {} });
	const safe = JSON.parse(out.join("\n")).findings.filter((f) => f.area === "leftovers" && f.data?.safe === true);
	expect(safe.map((f) => [f.data.kind, f.data.remote, f.data.name])).toEqual([["branch", null, "roundhouse/cccc"], ["branch", "origin", "roundhouse/aaaa"]]); // cccc: its worktree stays; the remote one needs --remote
});

concurrent("cleanup treats a worktree task's kept worktree and branch as a session's, and leaves a headless task's worktree and the main check's alone", async () => {
	const { repo, wt, run } = await world([]);
	await git(repo, "worktree", "add", "-q", "-b", "roundhouse/task-bump", wt(".task-bump"), "main"); // a run that committed nothing yet
	await git(repo, "worktree", "add", "-q", "-b", "roundhouse/task-tag", wt(".task-tag"), "main"); // a failed run's, holding a commit
	writeFileSync(join(wt(".task-tag"), "v.txt"), "1\n");
	await git(wt(".task-tag"), "add", "."); await git(wt(".task-tag"), "commit", "-q", "-m", "bump");
	await git(repo, "worktree", "add", "-q", "--detach", wt(".task-report"), "main");
	await git(repo, "worktree", "add", "-q", "--detach", wt(".main-check"), "main");
	const r = await run([]);
	expect(r.code).toBe(0);
	expect(r.out).toContain(`removed worktree ${wt(".task-bump")}`);
	expect(r.out).toContain("deleted branch roundhouse/task-bump");
	expect(r.out).toContain(`left alone: ${wt(".task-tag")} is the worktree of task tag: not safe to remove, its HEAD`);
	expect(r.out).toContain("left alone: branch roundhouse/task-tag belongs to task tag: not safe to delete, it has commits main lacks.");
	expect(r.out).not.toContain(".task-report");
	expect(r.out).not.toContain(".main-check");
	expect([existsSync(wt(".task-bump")), existsSync(wt(".task-tag")), existsSync(wt(".task-report"))]).toEqual([false, true, true]);
});

concurrent("cleanup --dry-run lists the same actions as the real run and changes nothing", async () => {
	const { run, state } = await world();
	const before = await state();
	const dry = await run(["--dry-run", "--remote", "--json"]);
	expect(await state()).toBe(before);
	expect(dry.code).toBe(0);
	const plan = JSON.parse(dry.out);
	expect(plan).toMatchObject({ ok: true, dryRun: true });
	expect(plan.actions.every((a) => a.outcome === "would")).toBe(true);
	const real = JSON.parse((await run(["--remote", "--json"])).out);
	expect(real.actions.map((a) => [a.action, a.command])).toEqual(plan.actions.map((a) => [a.action, a.command]));
	expect(real.actions.every((a) => a.outcome === "done")).toBe(true);
	expect(real.leftAlone).toEqual(plan.leftAlone);
});

concurrent("cleanup --remote deletes the remote branches that are in main; a failed action is reported, the rest still run, and the exit is 1", async () => {
	const { repo, wt, run } = await world();
	await git(repo, "push", "-q", "origin", "roundhouse/bbbb"); // not in main: must survive
	await git(repo, "remote", "set-url", "--push", "origin", join(repo, "nowhere.git"));
	const r = await run(["--remote"]);
	expect(r.code).toBe(1);
	expect(r.out).toMatch(/failed to delete remote branch origin\/roundhouse\/aaaa: /);
	expect(r.out).toContain("deleted branch roundhouse/aaaa"); // an earlier and a later action each still ran
	await git(repo, "remote", "set-url", "--push", "origin", join(repo, "..", "remote.git"));
	expect((await run(["--remote"])).code).toBe(0);
	expect(await git(repo, "ls-remote", "--heads", "origin")).not.toContain("roundhouse/aaaa");
	expect(await git(repo, "ls-remote", "--heads", "origin")).toContain("roundhouse/bbbb");
});

concurrent("cleanup refuses in a loop's session and changes nothing; bad flags are usage errors", async () => {
	const { run, state } = await world();
	const before = await state();
	const r = await run([], { ROUNDHOUSE_MANAGED: "1" });
	expect(r.code).toBe(1);
	expect(r.err).toContain("ROUNDHOUSE_MANAGED=1");
	expect(await state()).toBe(before);
	expect((await run(["--force"])).code).toBe(2);
});

concurrent("after cleanup --remote, doctor reports nothing left behind for closed issues whose worktrees and branches were all safe", async () => {
	const { repo, env, run } = await world(["aaaa", "dddd"]);
	expect((await run(["--remote"])).code).toBe(0);
	const out = [];
	await doctor({ argv: ["doctor", "--json"], cwd: repo, env, stdout: (t) => out.push(t), stderr: () => {} });
	expect(JSON.parse(out.join("\n")).findings.filter((f) => f.area === "leftovers")).toEqual([expect.objectContaining({ status: "ok", text: "no worktree, branch or stash of a closed issue is left behind" })]);
});
