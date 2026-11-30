// roundhouse cleanup's main() in-process on real git (a temp repo, a bare remote) with a fake kata that lists the closed
// issues: what it removes, what it leaves alone, --dry-run, --remote and the managed refusal.
import { expect } from "bun:test";
import { appendFileSync, chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { main as cleanup } from "../src/cleanup.js";
import { main as doctor } from "../src/doctor.js";
import { concurrent, scratchDir } from "./loop-fixture.js";

// Closed issues: aaaa merged (clean worktree + local branch + remote branch, all in main), bbbb with a commit main lacks,
// cccc with an uncommitted change (its HEAD is in main), dddd whose worktree folder is gone; and open eeee, merged.
function world(closed = ["aaaa", "bbbb", "cccc", "dddd"]) {
	const dir = scratchDir("roundhouse-cleanup-"), repo = join(dir, "repo"), bin = join(dir, "bin"), home = join(dir, "home");
	for (const d of [repo, bin, home]) mkdirSync(d);
	const env = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
	delete env.ROUNDHOUSE_MANAGED;
	const git = (cwd, ...a) => { const p = Bun.spawnSync(["git", ...a], { cwd, env }); if (p.exitCode) throw new Error(`git ${a.join(" ")}: ${p.stderr}`); return p.stdout.toString().trim(); };
	git(repo, "init", "-q", "-b", "main");
	writeFileSync(join(repo, ".roundhouse.json"), JSON.stringify({ check: "true" }));
	writeFileSync(join(repo, ".kata.toml"), `[project]\nname = "proj"\n`);
	writeFileSync(join(repo, "f.txt"), "one\n");
	git(repo, "add", "."); git(repo, "commit", "-q", "-m", "one");
	appendFileSync(join(repo, ".git/info/exclude"), ".worktrees/\n");
	git(dir, "init", "-q", "--bare", "remote.git");
	git(repo, "remote", "add", "origin", join(dir, "remote.git"));
	git(repo, "push", "-q", "origin", "main");
	const wt = (id) => join(repo, ".worktrees", id);
	for (const id of ["aaaa", "cccc", "dddd", "eeee"]) git(repo, "worktree", "add", "-q", "-b", `roundhouse/${id}`, wt(id), "main");
	git(repo, "worktree", "add", "-q", "-b", "roundhouse/bbbb", wt("bbbb"), "main");
	writeFileSync(join(wt("bbbb"), "b.txt"), "x\n");
	git(wt("bbbb"), "add", "."); git(wt("bbbb"), "commit", "-q", "-m", "bbbb");
	writeFileSync(join(wt("cccc"), "dirty.txt"), "x\n");
	git(repo, "push", "-q", "origin", "roundhouse/aaaa");
	Bun.spawnSync(["rm", "-rf", wt("dddd")]);
	writeFileSync(join(bin, "closed.json"), JSON.stringify({ issues: closed.map((short_id) => ({ short_id, status: "closed", metadata: {} })) }));
	writeFileSync(join(bin, "kata"), `#!/bin/sh\ncase "$1" in list) cat "${join(bin, "closed.json")}" ;; *) exit 2 ;; esac\n`);
	chmodSync(join(bin, "kata"), 0o755);
	const run = async (argv, extra = {}) => {
		const out = [], err = [];
		const code = await cleanup({ argv: ["cleanup", ...argv], cwd: repo, env: { ...env, ...extra }, stdout: (t) => out.push(t), stderr: (t) => err.push(t) });
		return { code, out: out.join("\n"), err: err.join("\n") };
	};
	const state = () => [git(repo, "worktree", "list", "--porcelain"), git(repo, "branch", "--list"), git(repo, "branch", "-r"), git(repo, "status", "--porcelain")].join("\n");
	return { repo, env, git, wt, run, state };
}

concurrent("cleanup removes what doctor calls safe, never the worktrees holding commits or uncommitted changes", async () => {
	const { repo, git, wt, run, env } = world();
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
	const branches = git(repo, "branch", "--format=%(refname:short)").split("\n");
	expect(branches).toEqual(expect.arrayContaining(["roundhouse/bbbb", "roundhouse/cccc", "roundhouse/eeee"]));
	expect(branches).not.toContain("roundhouse/aaaa");
	expect(git(repo, "branch", "-r")).toContain("origin/roundhouse/aaaa");
	const out = [];
	await doctor({ argv: ["doctor", "--json"], cwd: repo, env, stdout: (t) => out.push(t), stderr: () => {} });
	const safe = JSON.parse(out.join("\n")).findings.filter((f) => f.area === "leftovers" && f.data?.safe === true);
	expect(safe.map((f) => [f.data.kind, f.data.remote, f.data.name])).toEqual([["branch", null, "roundhouse/cccc"], ["branch", "origin", "roundhouse/aaaa"]]); // cccc: its worktree stays; the remote one needs --remote
});

concurrent("cleanup --dry-run lists the same actions as the real run and changes nothing", async () => {
	const { run, state } = world();
	const before = state();
	const dry = await run(["--dry-run", "--remote", "--json"]);
	expect(state()).toBe(before);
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
	const { repo, git, wt, run } = world();
	git(repo, "push", "-q", "origin", "roundhouse/bbbb"); // not in main: must survive
	git(repo, "remote", "set-url", "--push", "origin", join(repo, "nowhere.git"));
	const r = await run(["--remote"]);
	expect(r.code).toBe(1);
	expect(r.out).toMatch(/failed to delete remote branch origin\/roundhouse\/aaaa: /);
	expect(r.out).toContain("deleted branch roundhouse/aaaa"); // an earlier and a later action each still ran
	git(repo, "remote", "set-url", "--push", "origin", join(repo, "..", "remote.git"));
	expect((await run(["--remote"])).code).toBe(0);
	expect(git(repo, "ls-remote", "--heads", "origin")).not.toContain("roundhouse/aaaa");
	expect(git(repo, "ls-remote", "--heads", "origin")).toContain("roundhouse/bbbb");
});

concurrent("cleanup refuses in a loop's session and changes nothing; bad flags are usage errors", async () => {
	const { run, state } = world();
	const before = state();
	const r = await run([], { ROUNDHOUSE_MANAGED: "1" });
	expect(r.code).toBe(1);
	expect(r.err).toContain("ROUNDHOUSE_MANAGED=1");
	expect(state()).toBe(before);
	expect((await run(["--force"])).code).toBe(2);
});

concurrent("after cleanup --remote, doctor reports nothing left behind for closed issues whose worktrees and branches were all safe", async () => {
	const { repo, env, run } = world(["aaaa", "dddd"]);
	expect((await run(["--remote"])).code).toBe(0);
	const out = [];
	await doctor({ argv: ["doctor", "--json"], cwd: repo, env, stdout: (t) => out.push(t), stderr: () => {} });
	expect(JSON.parse(out.join("\n")).findings.filter((f) => f.area === "leftovers")).toEqual([expect.objectContaining({ status: "ok", text: "no worktree, branch or stash of a closed issue is left behind" })]);
});
