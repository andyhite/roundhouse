import { test, expect, afterEach } from "bun:test";
import { existsSync, mkdtempSync, writeFileSync, mkdirSync, chmodSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const scratch = [];
afterEach(() => { for (const d of scratch.splice(0)) rmSync(d, { recursive: true, force: true }); });
const toolBin = join(import.meta.dir, "../bin/roundhouse");
const run = (cwd, cmd, env = {}) => {
  const p = Bun.spawnSync(cmd, { cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", ...env } });
  return { code: p.exitCode, out: p.stdout.toString() + p.stderr.toString() };
};
const git = (cwd, ...a) => { const r = run(cwd, ["git", ...a]); if (r.code) throw new Error(r.out); return r.out.trim(); };

function fixture(checkBody = "exit 0", config = {}) {
  const base = mkdtempSync(join(tmpdir(), "gate-"));
  scratch.push(base, base + "-wt");
  const root = join(base, "repo");
  mkdirSync(join(root, "scripts"), { recursive: true });
  git(root, "init", "-q", "-b", "main");
  writeFileSync(join(root, ".roundhouse.json"), JSON.stringify({ check: "scripts/check", ...config }));
  const setCheck = (dir, body) => { writeFileSync(join(dir, "scripts/check"), `#!/bin/sh\n${body}\n`); chmodSync(join(dir, "scripts/check"), 0o755); };
  setCheck(root, checkBody);
  git(root, "add", "-A"); git(root, "commit", "-qm", "init");
  const wt = base + "-wt";
  git(root, "worktree", "add", "-q", "-b", "feat", wt);
  writeFileSync(join(wt, "f.txt"), "x");
  git(wt, "add", "-A"); git(wt, "commit", "-qm", "feat");
  const merge = (...a) => run(root, [toolBin, "merge", ...a], { ROUNDHOUSE_MERGE_LOCK_TIMEOUT: "2" });
  return { root, wt, merge, sha: git(wt, "rev-parse", "HEAD"), setCheck };
}

test("missing --verified prints usage", () => {
  const f = fixture();
  const r = f.merge("feat");
  expect(r.code).toBe(2);
  expect(r.out).toContain("usage:");
  expect(git(f.root, "rev-parse", "main")).not.toBe(f.sha);
});

test("verified candidate fast-forwards main, no merge commit, reports unpushed", () => {
  const f = fixture();
  const r = f.merge("feat", "--verified", f.sha);
  expect(r.code).toBe(0);
  expect(r.out).toContain(`UNPUSHED: ${f.sha}`);
  expect(git(f.root, "rev-parse", "main")).toBe(f.sha);
  expect(git(f.root, "rev-list", "--merges", "main").length).toBe(0);
  expect(JSON.parse(readFileSync(join(f.root, ".git/roundhouse/verified.json"), "utf8"))).toEqual({ sha: f.sha, check: "scripts/check" });
});

test('"push": false publishes without pushing', () => {
  const f = fixture("exit 0", { push: false });
  const r = f.merge("feat", "--verified", f.sha);
  expect(r.code).toBe(0);
  expect(r.out).toContain("Not pushed");
  expect(r.out).not.toContain("UNPUSHED");
  expect(git(f.root, "rev-parse", "main")).toBe(f.sha);
});

test("main checkout on another branch: main moves, the checkout's branch and edits don't", () => {
  const f = fixture();
  git(f.root, "switch", "-q", "-c", "dev");
  writeFileSync(join(f.root, "wip.txt"), "mine");
  const r = f.merge("feat", "--verified", f.sha);
  expect(r.code).toBe(0);
  expect(git(f.root, "rev-parse", "main")).toBe(f.sha);
  expect(git(f.root, "branch", "--show-current")).toBe("dev");
  expect(readFileSync(join(f.root, "wip.txt"), "utf8")).toBe("mine");
});

test("failing check leaves main untouched", () => {
  const f = fixture();
  f.setCheck(f.wt, "exit 1");
  git(f.wt, "commit", "-qam", "bad check");
  const sha = git(f.wt, "rev-parse", "HEAD");
  const before = git(f.root, "rev-parse", "main");
  const r = f.merge("feat", "--verified", sha);
  expect(r.code).toBe(1);
  expect(r.out).toContain("the check failed");
  expect(git(f.root, "rev-parse", "main")).toBe(before);
  expect(existsSync(join(f.root, ".git/roundhouse/verified.json"))).toBe(false);
});

test("the check comes from main: a branch can't swap in its own", () => {
  const f = fixture("exit 0", { check: "test ! -e broken" });
  writeFileSync(join(f.wt, "broken"), "");
  writeFileSync(join(f.wt, ".roundhouse.json"), JSON.stringify({ check: "true" }));
  git(f.wt, "add", "-A"); git(f.wt, "commit", "-qm", "swap the check");
  const sha = git(f.wt, "rev-parse", "HEAD");
  const before = git(f.root, "rev-parse", "main");
  const r = f.merge("feat", "--verified", sha);
  expect(r.code).toBe(1);
  expect(r.out).toContain("the check failed");
  expect(git(f.root, "rev-parse", "main")).toBe(before);
});

test("wrong sha and dirty tree are refused", () => {
  const f = fixture();
  const before = git(f.root, "rev-parse", "main");
  expect(f.merge("feat", "--verified", "a".repeat(40)).code).toBe(1);
  writeFileSync(join(f.wt, "untracked"), "x");
  const r = f.merge("feat", "--verified", f.sha);
  expect(r.code).toBe(1);
  expect(r.out).toContain("uncommitted or untracked");
  expect(git(f.root, "rev-parse", "main")).toBe(before);
});

test("main advanced: stale candidate refused, main unchanged", () => {
  const f = fixture();
  writeFileSync(join(f.root, "m.txt"), "m");
  git(f.root, "add", "-A"); git(f.root, "commit", "-qm", "main moves");
  const before = git(f.root, "rev-parse", "main");
  const r = f.merge("feat", "--verified", f.sha);
  expect(r.code).toBe(1);
  expect(r.out).toContain("Merge main into feat");
  expect(git(f.root, "rev-parse", "main")).toBe(before);
});

test("main advancing during check is caught by the post-lock recheck", () => {
  const f = fixture();
  f.setCheck(f.wt, `cd "${f.root}" && echo m > m.txt && git add -A && git commit -qm race`);
  git(f.wt, "commit", "-qam", "racing check");
  const sha = git(f.wt, "rev-parse", "HEAD");
  const r = f.merge("feat", "--verified", sha);
  expect(r.code).toBe(1);
  expect(r.out).toContain("Merge main into feat");
  expect(git(f.root, "rev-parse", "main")).not.toBe(sha);
});

test("main fast-forwarding during the check with identical config is refused", () => {
  const f = fixture();
  const mid = git(f.wt, "rev-parse", "HEAD");
  f.setCheck(f.wt, `git -C "${f.root}" update-ref refs/heads/main ${mid}`);
  git(f.wt, "commit", "-qam", "moving check");
  const sha = git(f.wt, "rev-parse", "HEAD");
  const r = f.merge("feat", "--verified", sha);
  expect(r.code).toBe(1);
  expect(r.out).toContain("main changed during the check");
  expect(git(f.root, "rev-parse", "main")).toBe(mid);
  const common = git(f.root, "rev-parse", "--path-format=absolute", "--git-common-dir");
  expect(existsSync(join(common, "roundhouse/verified.json"))).toBe(false);
});

test("main's policy changing during the check is refused even if main stays an ancestor", () => {
  const f = fixture();
  writeFileSync(join(f.wt, ".roundhouse.json"), JSON.stringify({ check: "scripts/check", push: false }));
  git(f.wt, "commit", "-qam", "stricter policy");
  const mid = git(f.wt, "rev-parse", "HEAD");
  f.setCheck(f.wt, `git -C "${f.root}" update-ref refs/heads/main ${mid}`);
  git(f.wt, "commit", "-qam", "moving check");
  const sha = git(f.wt, "rev-parse", "HEAD");
  const r = f.merge("feat", "--verified", sha);
  expect(r.code).toBe(1);
  expect(r.out).toContain("changed during the check");
  expect(git(f.root, "rev-parse", "main")).toBe(mid);
  const common = git(f.root, "rev-parse", "--path-format=absolute", "--git-common-dir");
  expect(existsSync(join(common, "roundhouse/verified.json"))).toBe(false);
});

test("unchecked-out main changed just before update-ref: CAS refuses, no rewind", () => {
  const f = fixture();
  git(f.root, "switch", "-q", "-c", "dev");
  const realGit = Bun.which("git");
  const shimDir = mkdtempSync(join(tmpdir(), "shim-"));
  scratch.push(shimDir);
  const racer = join(shimDir, "racer");
  writeFileSync(join(shimDir, "git"), `#!/bin/sh
if [ "$1" = -C ] && [ "$3" = update-ref ] && [ ! -e "${racer}" ]; then
  : > "${racer}"
  t=$("${realGit}" -C "$2" rev-parse main^{tree})
  n=$("${realGit}" -C "$2" commit-tree -p main -m external "$t")
  "${realGit}" -C "$2" update-ref refs/heads/main "$n"
fi
exec "${realGit}" "$@"
`);
  chmodSync(join(shimDir, "git"), 0o755);
  const r = run(f.root, [toolBin, "merge", "feat", "--verified", f.sha], { PATH: `${shimDir}:${process.env.PATH}`, ROUNDHOUSE_MERGE_LOCK_TIMEOUT: "2" });
  expect(r.code).toBe(1);
  expect(existsSync(racer)).toBe(true);
  expect(git(f.root, "rev-parse", "main")).not.toBe(f.sha);
});

test("check that dirties the worktree is refused", () => {
  const f = fixture();
  f.setCheck(f.wt, "echo junk > junk.txt");
  git(f.wt, "commit", "-qam", "dirtying check");
  const sha = git(f.wt, "rev-parse", "HEAD");
  const r = f.merge("feat", "--verified", sha);
  expect(r.code).toBe(1);
  expect(r.out).toContain("changed during the check");
});

test("check that corrupts git status fails closed", () => {
  const f = fixture();
  f.setCheck(f.wt, 'echo garbage > "$(git rev-parse --absolute-git-dir)/index"');
  git(f.wt, "commit", "-qam", "corrupting check");
  const sha = git(f.wt, "rev-parse", "HEAD");
  const before = git(f.root, "rev-parse", "main");
  const r = f.merge("feat", "--verified", sha);
  expect(r.code).toBe(1);
  expect(git(f.root, "rev-parse", "main")).toBe(before);
});

test("check that switches the worktree branch is refused", () => {
  const f = fixture();
  f.setCheck(f.wt, "git switch -q -c other");
  git(f.wt, "commit", "-qam", "switching check");
  const sha = git(f.wt, "rev-parse", "HEAD");
  const before = git(f.root, "rev-parse", "main");
  const r = f.merge("feat", "--verified", sha);
  expect(r.code).toBe(1);
  expect(r.out).toContain("changed during the check");
  expect(git(f.root, "rev-parse", "main")).toBe(before);
});

test("worktree on another branch is refused before check", () => {
  const f = fixture();
  git(f.wt, "switch", "-q", "-c", "other");
  const before = git(f.root, "rev-parse", "main");
  const r = f.merge("feat", "--verified", f.sha);
  expect(r.code).toBe(1);
  expect(git(f.root, "rev-parse", "main")).toBe(before);
});

test("bad lock timeout is rejected", () => {
  const f = fixture();
  const r = run(f.root, [toolBin, "merge", "feat", "--verified", f.sha], { ROUNDHOUSE_MERGE_LOCK_TIMEOUT: "abc" });
  expect(r.code).toBe(1);
  expect(r.out).toContain("whole seconds");
});

test("live lock owner times out; dead owner refused with manual recovery", () => {
  const f = fixture();
  const lock = join(git(f.root, "rev-parse", "--path-format=absolute", "--git-common-dir"), "roundhouse-merge.lock");
  mkdirSync(lock);
  writeFileSync(join(lock, "owner"), `${process.pid} live\n`);
  const r = f.merge("feat", "--verified", f.sha);
  expect(r.code).toBe(1);
  expect(r.out).toContain("timed out");
  expect(readFileSync(join(lock, "owner"), "utf8")).toContain("live");
  writeFileSync(join(lock, "owner"), "999999 dead\n");
  const r2 = f.merge("feat", "--verified", f.sha);
  expect(r2.code).toBe(1);
  expect(r2.out).toContain("rm -rf");
  expect(readFileSync(join(lock, "owner"), "utf8")).toContain("dead");
  rmSync(lock, { recursive: true });
  expect(f.merge("feat", "--verified", f.sha).code).toBe(0);
  expect(git(f.root, "rev-parse", "main")).toBe(f.sha);
});
