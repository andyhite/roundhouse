import { expect } from "bun:test";
import { existsSync, writeFileSync, mkdirSync, chmodSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { concurrent as test, onCleanup, scratchDir, isolatedEnv, patient } from "./loop-fixture.js";
import { runCommand } from "../src/command.js";

// Every test is concurrent and owns its scratch dir and processes (scratchDir / spawnTracked clean up per test).
// Spawned processes run detached; their whole groups go even when a test fails before releasing them. Their output
// is drained into p.log from the start, so a test can wait for a line (a positive signal) before asserting a negative.
const until = async (what, ok, ms = 10_000) => {
  for (const end = Date.now() + patient(ms); Date.now() < end; await Bun.sleep(20)) if (await ok()) return;
  throw new Error(`timed out waiting for ${what}`);
};
const spawnTracked = (cmd, opts) => {
  const p = Bun.spawn(cmd, { ...opts, detached: true });
  onCleanup(() => { try { process.kill(-p.pid, "SIGKILL"); } catch {} });
  p.log = "";
  p.drained = Promise.all(["stdout", "stderr"].map(async (k) => {
    if (!(p[k] instanceof ReadableStream)) return;
    const dec = new TextDecoder();
    for await (const c of p[k]) p.log += dec.decode(c, { stream: true });
  }));
  return p;
};
const toolBin = join(import.meta.dir, "../bin/roundhouse");
const run = async (cwd, cmd, env = {}) => {
  const r = await runCommand(cmd, { cwd, env: isolatedEnv(env) });
  return { code: r.code, out: [r.out, r.err].filter(Boolean).join("\n") };
};
const git = async (cwd, ...a) => {
  const r = await run(cwd, ["git", ...a]);
  if (r.code) throw new Error(r.out);
  if (a[0] === "rev-parse" && !r.out) throw new Error(`git ${a.join(" ")} printed nothing`);
  return r.out;
};

async function fixture(checkBody = "exit 0", config = {}) {
  const base = scratchDir("gate-");
  const root = join(base, "repo");
  mkdirSync(join(root, "scripts"), { recursive: true });
  await git(root, "init", "-q", "-b", "main");
  writeFileSync(join(root, ".roundhouse.json"), JSON.stringify({ check: "scripts/check", ...config }));
  const setCheck = (dir, body) => { writeFileSync(join(dir, "scripts/check"), `#!/bin/sh\n${body}\n`); chmodSync(join(dir, "scripts/check"), 0o755); };
  setCheck(root, checkBody);
  // The temp dir in the root commit makes every SHA in this repo its own: tests match their merges' processes by
  // `merge-to-main <branch> --verified <sha>`, and other checks (another worktree's) run these same tests beside them.
  await git(root, "add", "-A"); await git(root, "commit", "-qm", `init ${base}`);
  const wt = join(base, "wt");
  await git(root, "worktree", "add", "-q", "-b", "feat", wt);
  writeFileSync(join(wt, "f.txt"), "x");
  await git(wt, "add", "-A"); await git(wt, "commit", "-qm", "feat");
  const merge = (...a) => run(root, [toolBin, "merge", ...a], { ROUNDHOUSE_MERGE_LOCK_TIMEOUT: "2" });
  return { root, wt, merge, sha: await git(wt, "rev-parse", "HEAD"), setCheck };
}

test("missing --verified prints usage", async () => { const f = await fixture();
const r = await f.merge("feat");
expect(r.code).toBe(2);
expect(r.out).toContain("usage:");
expect(await git(f.root, "rev-parse", "main")).not.toBe(f.sha); });

test("--help prints usage on stdout and exits 0; nothing is checked or merged", async () => { const f = await fixture();
for (const flag of ["--help", "-h"]) {
  const r = await runCommand([toolBin, "merge", flag], { cwd: f.root, env: isolatedEnv({}) });
  expect(r.code).toBe(0);
  expect(r.out).toBe("usage: roundhouse merge <branch> --verified <full-sha>");
  expect(r.err).toBe("");
}
expect(await git(f.root, "rev-parse", "main")).not.toBe(f.sha); });

// Under ROUNDHOUSE_MANAGED=1 merge needs the evaluator of an issue that owns the branch; kata is a fake on PATH
// whose `list --json` prints `issues` (a JSON array).
async function managed(f, author, issues) {
  const bin = scratchDir("kata-");
  writeFileSync(join(bin, "kata"), `#!/bin/sh\n[ "$1 $2" = "list --limit" ] && [ "$3" = 0 ] && [ "$4" = --json ] || exit 2\ncat <<'EOF'\n${JSON.stringify(issues)}\nEOF\n`);
  chmodSync(join(bin, "kata"), 0o755);
  return await run(f.root, [toolBin, "merge", "feat", "--verified", f.sha], { ROUNDHOUSE_MERGE_LOCK_TIMEOUT: "2", ROUNDHOUSE_MANAGED: "1", KATA_AUTHOR: author, PATH: `${bin}:${process.env.PATH}` });
}
const owns = (labels, branch = "feat") => [{ short_id: "x", labels, metadata: { "work.branch": branch } }];

test("managed: a caller that isn't the evaluator is refused, main unchanged, nothing pushed", async () => { const f = await fixture();
const r = await managed(f, "generator", owns(["evaluating"]));
expect(r.code).not.toBe(0);
expect(r.out).toContain("only as the evaluator");
expect(await git(f.root, "rev-parse", "main")).not.toBe(f.sha);
expect(existsSync(join(f.root, ".git/roundhouse/published"))).toBe(false); });

test("managed: the evaluator is refused for a branch no evaluating issue owns, and merges when one does", async () => { const f = await fixture();
for (const issues of [[], owns(["evaluating"], "other"), owns(["needs-review", "generating"])]) {
  const r = await managed(f, "evaluator", issues);
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("no issue labelled evaluating has work.branch feat");
  expect(await git(f.root, "rev-parse", "main")).not.toBe(f.sha);
}
const ok = await managed(f, "evaluator", owns(["needs-review", "evaluating"]));
expect(ok.out).toContain(`Published feat at ${f.sha}`);
expect(await git(f.root, "rev-parse", "main")).toBe(f.sha); });

test("verified candidate fast-forwards main, no merge commit, reports unpushed", async () => { const f = await fixture();
const r = await f.merge("feat", "--verified", f.sha);
expect(r.code).toBe(0);
expect(r.out).toContain(`UNPUSHED: ${f.sha}`);
expect(await git(f.root, "rev-parse", "main")).toBe(f.sha);
expect((await git(f.root, "rev-list", "--merges", "main")).length).toBe(0); });

test("a branch that changes .roundhouse.json is refused and main stays put", async () => { const f = await fixture();
writeFileSync(join(f.wt, ".roundhouse.json"), JSON.stringify({ check: "true" }));
await git(f.wt, "commit", "-qam", "weaken");
const sha = await git(f.wt, "rev-parse", "HEAD");
const before = await git(f.root, "rev-parse", "main");
const r = await f.merge("feat", "--verified", sha);
expect(r.code).toBe(1);
expect(r.out).toContain("changes .roundhouse.json; a human merges that");
expect(await git(f.root, "rev-parse", "main")).toBe(before); });

test("merge reuses a clean configured verification of the exact candidate SHA", async () => { const f = await fixture("exit 0", { push: false });
const marker = join(f.root, "../check.log");
f.setCheck(f.wt, `echo ran >> "${marker}"`);
await git(f.wt, "commit", "-qam", "logging check");
const sha = await git(f.wt, "rev-parse", "HEAD");
expect((await run(f.wt, [toolBin, "verify"])).code).toBe(0);
expect(readFileSync(marker, "utf8")).toBe("ran\n");
expect(await git(f.root, "rev-parse", "main")).not.toBe(sha);

const r = await f.merge("feat", "--verified", sha);
expect(r.code).toBe(0);
expect(readFileSync(marker, "utf8")).toBe("ran\n");
expect(await git(f.root, "rev-parse", "main")).toBe(sha);
expect(r.out).toContain(`Published feat at ${sha} to main.`); }, 15_000);

test('"push": false publishes without pushing', async () => { const f = await fixture("exit 0", { push: false });
const r = await f.merge("feat", "--verified", f.sha);
expect(r.code).toBe(0);
expect(r.out).toContain("Not pushed");
expect(r.out).not.toContain("UNPUSHED");
expect(await git(f.root, "rev-parse", "main")).toBe(f.sha); });

test("main checkout on another branch: main moves, the checkout's branch and edits don't", async () => { const f = await fixture();
await git(f.root, "switch", "-q", "-c", "dev");
writeFileSync(join(f.root, "wip.txt"), "mine");
const r = await f.merge("feat", "--verified", f.sha);
expect(r.code).toBe(0);
expect(await git(f.root, "rev-parse", "main")).toBe(f.sha);
expect(await git(f.root, "branch", "--show-current")).toBe("dev");
expect(readFileSync(join(f.root, "wip.txt"), "utf8")).toBe("mine"); });

test("failing check leaves main untouched", async () => { const f = await fixture();
f.setCheck(f.wt, "exit 1");
await git(f.wt, "commit", "-qam", "bad check");
const sha = await git(f.wt, "rev-parse", "HEAD");
const before = await git(f.root, "rev-parse", "main");
const r = await f.merge("feat", "--verified", sha);
expect(r.code).toBe(1);
expect(r.out).toContain("the check failed");
expect(await git(f.root, "rev-parse", "main")).toBe(before); });

test("a branch can't swap in its own check: changing .roundhouse.json is refused even with a recorded cheap pass", async () => { const f = await fixture("exit 0", { check: "test ! -e broken" });
writeFileSync(join(f.wt, "broken"), "");
writeFileSync(join(f.wt, ".roundhouse.json"), JSON.stringify({ check: "true" }));
await git(f.wt, "add", "-A"); await git(f.wt, "commit", "-qm", "swap the check");
const sha = await git(f.wt, "rev-parse", "HEAD");
const before = await git(f.root, "rev-parse", "main");
expect((await run(f.wt, [toolBin, "verify"])).code).toBe(0);
const r = await f.merge("feat", "--verified", sha);
expect(r.code).toBe(1);
expect(r.out).toContain("changes .roundhouse.json");
expect(await git(f.root, "rev-parse", "main")).toBe(before); }, 15_000);

test("wrong sha and dirty tree are refused", async () => { const f = await fixture();
const before = await git(f.root, "rev-parse", "main");
const wrong = await f.merge("feat", "--verified", "a".repeat(40));
expect(wrong.code).toBe(1);
expect(wrong.out).toContain(`feat HEAD is ${f.sha}, not verified ${"a".repeat(40)}.`);
writeFileSync(join(f.wt, "untracked"), "x");
const r = await f.merge("feat", "--verified", f.sha);
expect(r.code).toBe(1);
expect(r.out).toContain("uncommitted or untracked");
expect(await git(f.root, "rev-parse", "main")).toBe(before); });

test("main advanced: stale candidate refused, main unchanged", async () => { const f = await fixture();
writeFileSync(join(f.root, "m.txt"), "m");
await git(f.root, "add", "-A"); await git(f.root, "commit", "-qm", "main moves");
const before = await git(f.root, "rev-parse", "main");
const r = await f.merge("feat", "--verified", f.sha);
expect(r.code).toBe(1);
expect(r.out).toContain("Rebase feat onto main");
expect(await git(f.root, "rev-parse", "main")).toBe(before); });

test("a commit main already contains is reported published at once: no check, no wait, even after main moved past it", async () => { const f = await fixture("exit 0", { push: false });
const marker = join(f.root, "../check.log");
f.setCheck(f.wt, `echo ran >> "${marker}"`);
await git(f.wt, "commit", "-qam", "logging check");
const sha = await git(f.wt, "rev-parse", "HEAD");
expect((await f.merge("feat", "--verified", sha)).code).toBe(0);
expect(readFileSync(marker, "utf8")).toBe("ran\n");
writeFileSync(join(f.root, "m.txt"), "m"); // another issue lands on top
await git(f.root, "add", "-A"); await git(f.root, "commit", "-qm", "main moves");
const main = await git(f.root, "rev-parse", "main");
const verify = join(f.root, ".git/roundhouse/verify"), seen = () => readdirSync(verify, { recursive: true }).sort();
const before = seen();
const r = await f.merge("feat", "--verified", sha);
expect(r.code).toBe(0);
expect(r.out.trim()).toBe(`Already published: main (${main.slice(0, 7)}) contains ${sha}. Nothing to check or merge.`);
expect(readFileSync(marker, "utf8")).toBe("ran\n");
expect(seen()).toEqual(before);
expect(await git(f.root, "rev-parse", "main")).toBe(main); });

test("merging advanced main into a verified branch requires a check at the new merge SHA", async () => { const f = await fixture("exit 0", { push: false });
const marker = join(f.root, "../check.log");
f.setCheck(f.wt, `echo ran >> "${marker}"`);
await git(f.wt, "commit", "-qam", "logging check");
const oldSha = await git(f.wt, "rev-parse", "HEAD");
expect((await run(f.wt, [toolBin, "verify"])).code).toBe(0);
expect(readFileSync(marker, "utf8")).toBe("ran\n");

writeFileSync(join(f.root, "m.txt"), "main advances");
await git(f.root, "add", "-A"); await git(f.root, "commit", "-qm", "main advances");
const mainSha = await git(f.root, "rev-parse", "main");
await git(f.wt, "merge", "--no-ff", "-qm", "incorporate main", "main");
const sha = await git(f.wt, "rev-parse", "HEAD");
expect(sha).not.toBe(oldSha);
expect(await git(f.wt, "show", "-s", "--format=%P", "HEAD")).toBe(`${oldSha} ${mainSha}`);
expect(readFileSync(marker, "utf8")).toBe("ran\n");

const r = await f.merge("feat", "--verified", sha);
expect(r.code).toBe(0);
expect(readFileSync(marker, "utf8")).toBe("ran\nran\n");
expect(await git(f.root, "rev-parse", "main")).toBe(sha); }, 15_000);

test("main advancing during check is caught by the recheck after it", async () => { const f = await fixture();
f.setCheck(f.wt, `cd "${f.root}" && echo m > m.txt && git add -A && git commit -qm race`);
await git(f.wt, "commit", "-qam", "racing check");
const sha = await git(f.wt, "rev-parse", "HEAD");
const r = await f.merge("feat", "--verified", sha);
expect(r.code).toBe(1);
expect(r.out).toContain("Rebase feat onto main");
expect(await git(f.root, "rev-parse", "main")).not.toBe(sha); });

test("main fast-forwarding during the check with identical config is refused", async () => { const f = await fixture();
const mid = await git(f.wt, "rev-parse", "HEAD");
f.setCheck(f.wt, `git -C "${f.root}" update-ref refs/heads/main ${mid}`);
await git(f.wt, "commit", "-qam", "moving check");
const sha = await git(f.wt, "rev-parse", "HEAD");
const r = await f.merge("feat", "--verified", sha);
expect(r.code).toBe(1);
expect(r.out).toContain("main changed during the check");
expect(await git(f.root, "rev-parse", "main")).toBe(mid); });

test("main's policy changing during the check is refused: the pinned config is the one that gated", async () => { const f = await fixture();
f.setCheck(f.wt, `cd "${f.root}" && echo '{"check":"true"}' > .roundhouse.json && git commit -qam policy`);
await git(f.wt, "commit", "-qam", "check edits main's policy");
const sha = await git(f.wt, "rev-parse", "HEAD");
const r = await f.merge("feat", "--verified", sha);
expect(r.code).toBe(1);
expect(r.out).toContain("main changed during the check");
expect(await git(f.root, "rev-parse", "main")).not.toBe(sha); });

test("unchecked-out main changed just before update-ref: CAS refuses, no rewind", async () => { const f = await fixture();
await git(f.root, "switch", "-q", "-c", "dev");
const realGit = Bun.which("git");
const shimDir = scratchDir("shim-");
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
const r = await run(f.root, [toolBin, "merge", "feat", "--verified", f.sha], { PATH: `${shimDir}:${process.env.PATH}`, ROUNDHOUSE_MERGE_LOCK_TIMEOUT: "2" });
expect(r.code).toBe(1);
expect(r.out).toContain("main moved concurrently");
expect(existsSync(racer)).toBe(true);
expect(await git(f.root, "rev-parse", "main")).not.toBe(f.sha); });

test("check that dirties the worktree is refused", async () => { const f = await fixture();
f.setCheck(f.wt, "echo junk > junk.txt");
await git(f.wt, "commit", "-qam", "dirtying check");
const sha = await git(f.wt, "rev-parse", "HEAD");
const r = await f.merge("feat", "--verified", sha);
expect(r.code).toBe(1);
expect(r.out).toContain("changed during the check"); });

test("check that corrupts git status fails closed", async () => { const f = await fixture();
f.setCheck(f.wt, 'echo garbage > "$(git rev-parse --absolute-git-dir)/index"');
await git(f.wt, "commit", "-qam", "corrupting check");
const sha = await git(f.wt, "rev-parse", "HEAD");
const before = await git(f.root, "rev-parse", "main");
const r = await f.merge("feat", "--verified", sha);
expect(r.code).toBe(1);
expect(r.out).toContain(`Stopping: cannot read git status of ${realpathSync(f.wt)}.`);
expect(await git(f.root, "rev-parse", "main")).toBe(before); });

test("check that switches the worktree branch is refused", async () => { const f = await fixture();
f.setCheck(f.wt, "git switch -q -c other");
await git(f.wt, "commit", "-qam", "switching check");
const sha = await git(f.wt, "rev-parse", "HEAD");
const before = await git(f.root, "rev-parse", "main");
const r = await f.merge("feat", "--verified", sha);
expect(r.code).toBe(1);
expect(r.out).toContain(`Stopping: ${realpathSync(f.wt)} is on refs/heads/other, not feat.`);
expect(r.out).toContain("changed during the check");
expect(await git(f.root, "rev-parse", "main")).toBe(before); });

// The branch is then checked out nowhere, so it's refused before the snapshot (and the check) ever runs.
test("worktree on another branch is refused before check", async () => { const f = await fixture();
await git(f.wt, "switch", "-q", "-c", "other");
const before = await git(f.root, "rev-parse", "main");
const r = await f.merge("feat", "--verified", f.sha);
expect(r.code).toBe(1);
expect(r.out).toContain("Stopping: feat is not checked out in any worktree, so its check cannot run.");
expect(await git(f.root, "rev-parse", "main")).toBe(before); });

test("bad lock timeout is rejected", async () => { const f = await fixture();
const r = await run(f.root, [toolBin, "merge", "feat", "--verified", f.sha], { ROUNDHOUSE_MERGE_LOCK_TIMEOUT: "abc" });
expect(r.code).toBe(1);
expect(r.out).toContain("whole seconds"); });

test("main checked out with uncommitted changes: refused, main and the user's edit untouched", async () => {
  const f = await fixture();
  writeFileSync(join(f.root, "scripts/check"), "#!/bin/sh\nmy edit\n");
  const before = await git(f.root, "rev-parse", "main");
  const r = await f.merge("feat", "--verified", f.sha);
  expect(r.code).toBe(1);
  expect(r.out).toContain(`${f.root} has main checked out with uncommitted changes; main untouched.`);
  expect(await git(f.root, "rev-parse", "main")).toBe(before);
  expect(readFileSync(join(f.root, "scripts/check"), "utf8")).toBe("#!/bin/sh\nmy edit\n");
  expect(existsSync(join(f.root, "f.txt"))).toBe(false);
});

// Main's config is read from main's commit; the branch must carry the same bytes or the config-diff guard refuses first.
for (const [name, setup, message] of [
  ["missing", (root) => git(root, "rm", "-q", ".roundhouse.json"), "main has no .roundhouse.json"],
  ["unparseable", (root) => writeFileSync(join(root, ".roundhouse.json"), "{ not json"), "can't parse main's .roundhouse.json"],
  ["without a check", (root) => writeFileSync(join(root, ".roundhouse.json"), "{}"), "main's .roundhouse.json has no check"],
]) {
  test(`main's .roundhouse.json ${name}: refused naming the problem, main untouched`, async () => {
    const f = await fixture();
    await setup(f.root);
    await git(f.root, "add", "-A"); await git(f.root, "commit", "-qm", "break main's config");
    await git(f.wt, "rebase", "-q", "main");
    const sha = await git(f.wt, "rev-parse", "HEAD"), before = await git(f.root, "rev-parse", "main");
    const r = await f.merge("feat", "--verified", sha);
    expect(r.code).toBe(1);
    expect(r.out).toContain(message);
    expect(await git(f.root, "rev-parse", "main")).toBe(before);
  });
}

test("a publish lock path that is a directory is refused with the older-merge message, main untouched", async () => {
  const f = await fixture();
  const lock = join(await commonOf(f), "roundhouse-merge.lock");
  mkdirSync(lock);
  const before = await git(f.root, "rev-parse", "main");
  const r = await f.merge("feat", "--verified", f.sha);
  expect(r.code).toBe(1);
  expect(r.out).toContain(`${lock} is a directory left by an older roundhouse merge; main untouched.`);
  expect(await git(f.root, "rev-parse", "main")).toBe(before);
});

test("a fast-forward git refuses is reported, main untouched", async () => {
  const f = await fixture();
  const before = await git(f.root, "rev-parse", "main");
  writeFileSync(join(await commonOf(f), "refs/heads/main.lock"), ""); // git can't take main's ref lock
  const r = await f.merge("feat", "--verified", f.sha);
  expect(r.code).toBe(1);
  expect(r.out).toContain(`could not fast-forward main to ${f.sha}.`);
  expect(await git(f.root, "rev-parse", "main")).toBe(before);
});

// ── the publish lock: one merge at a time, held from before the check through the fast-forward ──
const mergeScript = join(import.meta.dir, "../libexec/merge-to-main");
const commonOf = (f) => git(f.root, "rev-parse", "--path-format=absolute", "--git-common-dir");
const lockFree = async (f) => (await run(f.root, ["lockf", "-s", "-t", "0", join(await commonOf(f), "roundhouse-merge.lock"), "true"])).code === 0;
// feat's check logs its start and holds until ../go exists; spawned as the sh itself so a test can signal it.
async function holding() {
  const f = await fixture();
  const log = join(f.root, "../check.log"), go = join(f.root, "../go");
  f.setCheck(f.wt, `echo start-feat >> "${log}"; until [ -e "${go}" ]; do sleep 0.02; done`);
  await git(f.wt, "commit", "-qam", "holding check");
  const sha = await git(f.wt, "rev-parse", "HEAD");
  const start = (b = "feat", s = sha, env = {}) => spawnTracked([mergeScript, b, "--verified", s], { cwd: f.root, env: isolatedEnv({ ROUNDHOUSE_SESSION: "", ...env }), stdout: "pipe", stderr: "pipe" });
  const ran = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
  const out = async (p) => { await p.drained; return p.log; };
  // b's merge printed that it is waiting for the lock: it ran and reached the lock, so "still running" means something.
  const waiting = (p) => until("the merge to wait for the publish lock", () => p.log.includes("Waiting up to"));
  return { f, sha, go, start, ran, out, waiting, started: () => until("feat's check to start", () => ran().includes("start-feat")) };
}
// A second branch in its own worktree, from `from`, whose check logs that it ran.
async function second(h, from) {
  const wt2 = join(h.f.root, "..", "wt2");
  await git(h.f.root, "worktree", "add", "-q", "-b", "feat2", wt2, from);
  h.f.setCheck(wt2, `echo ran-feat2 >> "${join(h.f.root, "../check.log")}"`);
  writeFileSync(join(wt2, "g.txt"), "y");
  await git(wt2, "add", "-A"); await git(wt2, "commit", "-qm", "feat2");
  return await git(wt2, "rev-parse", "HEAD");
}

test("a merge based on main, started while another checks, starts its check only after that one lands", async () => {
  const h = await holding();
  const sha2 = await second(h, h.sha); // stacked on feat: still based on main once feat lands
  const a = h.start(); await h.started();
  const b = h.start("feat2", sha2);
  await h.waiting(b);
  expect(b.exitCode).toBeNull();
  expect(h.ran()).toBe("start-feat\n"); // b's check hasn't started beside a's
  writeFileSync(h.go, "");
  expect(await a.exited).toBe(0);
  expect(await b.exited).toBe(0);
  expect(await h.out(b)).toContain(`held by merge feat at ${h.sha}`);
  expect(h.ran()).toBe("start-feat\nran-feat2\n");
  expect(await git(h.f.root, "rev-parse", "main")).toBe(sha2);
}, 20_000);

test("a merge not based on the main another merge lands while it waits stops without running its check", async () => {
  const h = await holding();
  const sha2 = await second(h, "main"); // diverges from feat
  const a = h.start(); await h.started();
  const b = h.start("feat2", sha2);
  await h.waiting(b);
  expect(b.exitCode).toBeNull();
  writeFileSync(h.go, "");
  expect(await a.exited).toBe(0);
  expect(await b.exited).toBe(1);
  const out = await h.out(b);
  expect(out).toContain("main moved past feat2");
  expect(out).toContain("Rebase feat2 onto main, then recheck");
  expect(h.ran()).toBe("start-feat\n"); // no check ran for feat2
  expect(await git(h.f.root, "rev-parse", "main")).toBe(h.sha);
}, 20_000);

test("a merge waiting for the publish lock names its holder and gives up after ROUNDHOUSE_MERGE_LOCK_TIMEOUT, main untouched", async () => {
  const h = await holding();
  const sha2 = await second(h, h.sha);
  const before = await git(h.f.root, "rev-parse", "main");
  const a = h.start(); await h.started();
  const t0 = Date.now();
  const r = await run(h.f.root, [toolBin, "merge", "feat2", "--verified", sha2], { ROUNDHOUSE_MERGE_LOCK_TIMEOUT: "1", ROUNDHOUSE_SESSION: "" });
  expect(Date.now() - t0).toBeLessThan(patient(10_000));
  expect(r.code).toBe(1);
  expect(r.out).toContain(`Waiting up to 1s for the publish lock, held by merge feat at ${h.sha} (pid ${a.pid}`);
  expect(r.out).toContain(`timed out after 1s waiting for the publish lock, held by merge feat at ${h.sha}`);
  expect(r.out).toContain("main untouched");
  expect(h.ran()).toBe("start-feat\n");
  expect(await git(h.f.root, "rev-parse", "main")).toBe(before);
  writeFileSync(h.go, "");
  expect(await a.exited).toBe(0);
}, 20_000);

test("a merge killed during its check frees the publish lock, and the next merge proceeds", async () => {
  const h = await holding();
  const before = await git(h.f.root, "rev-parse", "main");
  // SIGTERM: the merge ends at once (its check is stopped), publishing nothing.
  const a = h.start(); await h.started();
  expect(await lockFree(h.f)).toBe(false);
  a.kill("SIGTERM");
  expect(await a.exited).not.toBe(0);
  expect(await lockFree(h.f)).toBe(true);
  expect(await git(h.f.root, "rev-parse", "main")).toBe(before);
  // SIGKILL: no trap runs, yet the kernel drops the lock; nothing is left to remove by hand.
  rmSync(join(h.f.root, "../check.log"));
  const b = h.start(); await h.started();
  b.kill("SIGKILL");
  await b.exited;
  expect(await lockFree(h.f)).toBe(true);
  writeFileSync(h.go, ""); // lets the orphaned check finish and give up the verification lock
  const r = await h.f.merge("feat", "--verified", h.sha);
  expect(r.out).not.toContain("Waiting");
  expect(r.code).toBe(0);
  expect(await git(h.f.root, "rev-parse", "main")).toBe(h.sha);
}, 30_000);

// Killing the bin/roundhouse wrapper (not the script) must still stop the script.
test("killing the roundhouse merge wrapper with SIGTERM during the check leaves no merge running and main unpublished", async () => {
  const h = await holding();
  const before = await git(h.f.root, "rev-parse", "main");
  const a = spawnTracked([toolBin, "merge", "feat", "--verified", h.sha], { cwd: h.f.root, env: isolatedEnv({ ROUNDHOUSE_SESSION: "" }), stdout: "pipe", stderr: "pipe" });
  await h.started();
  a.kill("SIGTERM");
  await a.exited;
  await until("the lock to be free", () => lockFree(h.f));
  expect((await run(h.f.root, ["pgrep", "-g", String(a.pid), "-f", `merge-to-main feat --verified ${h.sha}`])).code).not.toBe(0); // only this test's group
  // The script is proven gone (pgrep above, lock free), so nothing is left that could publish once the check is released.
  writeFileSync(h.go, "");
  expect(await git(h.f.root, "rev-parse", "main")).toBe(before);
}, 30_000);

test("killing the roundhouse merge wrapper with SIGHUP while it waits for the publish lock ends the merge script", async () => {
  const h = await holding();
  const sha2 = await second(h, h.sha);
  const a = h.start(); await h.started();
  const b = spawnTracked([toolBin, "merge", "feat2", "--verified", sha2], { cwd: h.f.root, env: isolatedEnv({ ROUNDHOUSE_SESSION: "" }), stdout: "pipe", stderr: "pipe" });
  await h.waiting(b);
  b.kill("SIGHUP");
  await b.exited;
  await until("the waiting script to end", async () => (await run(h.f.root, ["pgrep", "-g", String(b.pid), "-f", `merge-to-main feat2 --verified ${sha2}`])).code !== 0);
  writeFileSync(h.go, "");
  expect(await a.exited).toBe(0);
}, 30_000);

// The merge's main-owned check runs through roundhouse verify: the same boundary as sessions' and the loop's checks.
// verify runs only a committed check, so the holder runs main's from the root checkout, which waits for go when HOLD is set.
const holdCheck = 'if [ -n "$HOLD" ]; then until [ -e "$HOLD" ]; do sleep 0.02; done; fi';
const holdVerify = (root, go) => {
  const p = spawnTracked([toolBin, "verify", "--fresh", "--for", "session check"], { cwd: root, env: isolatedEnv({ HOLD: go }), stdout: "ignore", stderr: "ignore" });
  const holder = join(root, ".git/roundhouse/verify/holder.0.json");
  return { p, held: () => until("the holder to hold", () => existsSync(holder)) };
};

test("the merge's check waits for the verification lock another check holds, then runs and publishes", async () => {
  const f = await fixture(holdCheck);
  f.setCheck(f.wt, `echo ran >> "${join(f.root, "..", "check.log")}"`);
  await git(f.wt, "commit", "-qam", "logging check");
  const sha = await git(f.wt, "rev-parse", "HEAD");
  const go = join(f.root, "../go");
  const h = holdVerify(f.root, go);
  await h.held();
  const m = spawnTracked([toolBin, "merge", "feat", "--verified", sha], { cwd: f.root, env: isolatedEnv({ ROUNDHOUSE_SESSION: "" }), stdout: "pipe", stderr: "pipe" });
  // its own waiting line, not just its ticket: verify takes the ticket first and says it waits after it found the slot held
  await until("the merge's check to say it waits", () => m.log.includes("waiting for verification: 1st in line, held by session check"));
  expect(existsSync(join(f.root, "../check.log"))).toBe(false); // the merge's check hasn't started beside the holder
  expect(m.exitCode).toBeNull();
  writeFileSync(go, "");
  expect(await m.exited).toBe(0);
  await m.drained; const out = m.log;
  expect(out).toContain("waiting for verification: 1st in line, held by session check");
  expect(readFileSync(join(f.root, "../check.log"), "utf8")).toBe("ran\n");
  expect(await git(f.root, "rev-parse", "main")).toBe(sha);
}, 15_000);

test("a merge whose check gives up waiting for the verification lock publishes nothing", async () => {
  const f = await fixture(holdCheck);
  const go = join(f.root, "../go");
  const h = holdVerify(f.root, go);
  await h.held();
  const before = await git(f.root, "rev-parse", "main");
  const r = await run(f.root, [toolBin, "merge", "feat", "--verified", f.sha], { ROUNDHOUSE_VERIFY_TIMEOUT: "1", ROUNDHOUSE_SESSION: "" });
  writeFileSync(go, "");
  await h.p.exited;
  expect(r.code).toBe(1);
  expect(r.out).toContain("gave up after 1s waiting for verification, held by session check");
  expect(r.out).toContain("the check failed or didn't run");
  expect(await git(f.root, "rev-parse", "main")).toBe(before);
}, 15_000);

test("a background process a hook starts during the publish does not keep the publish lock", async () => { const f = await fixture(), sleeper = await sleepIn(f);
for (const name of ["post-merge", "reference-transaction"]) {
  const h = join(f.root, ".git/hooks", name);
  writeFileSync(h, `#!/bin/sh\n"${sleeper}" 20 >/dev/null 2>&1 &\n`); chmodSync(h, 0o755);
}
try {
  expect((await f.merge("feat", "--verified", f.sha)).code).toBe(0);
  expect((await run(f.root, ["lockf", "-s", "-t", "0", join(f.root, ".git/roundhouse-merge.lock"), "true"])).code).toBe(0);
} finally { await run(f.root, ["pkill", "-f", sleeper]); } }, 15_000);

// sleep under a path in the fixture's temp dir, so pgrep and pkill -f find this test's sleeps and never another check's
const sleepIn = async (f) => { const p = join(f.root, "..", "sleep"); symlinkSync((await run(f.root, ["which", "sleep"])).out, p); return p; };

// ── publication outcomes: .git/roundhouse/published/<sha>.json, shown by status and history ──
const pub = (f, sha) => JSON.parse(readFileSync(join(f.root, ".git/roundhouse/published", `${sha}.json`), "utf8"));
const hook = (dir, body) => { const h = join(dir, "hooks/pre-receive"); if (body === null) return rmSync(h, { force: true }); writeFileSync(h, `#!/bin/sh\n${body}\n`); chmodSync(h, 0o755); };
// A local bare remote added to the fixture; reject: a pre-receive hook body that refuses pushes.
async function bareRemote(f, name, reject = null) {
  const dir = join(f.root, "..", `${name}.git`);
  await git(f.root, "init", "-q", "--bare", dir);
  await git(f.root, "remote", "add", name, dir);
  if (reject) hook(dir, reject);
  return dir;
}
const remoteMain = async (dir) => (await run(dir, ["git", "rev-parse", "--verify", "-q", "refs/heads/main"])).out;
const advance = async (f, name) => { writeFileSync(join(f.wt, name), name); await git(f.wt, "add", "-A"); await git(f.wt, "commit", "-qm", name); return await git(f.wt, "rev-parse", "HEAD"); };
// log.jsonl lines as the loop's finalize writes them for sessions whose work landed at these SHAs
const landed = (f, shas) => {
  mkdirSync(join(f.root, ".git/roundhouse"), { recursive: true });
  writeFileSync(join(f.root, ".git/roundhouse/log.jsonl"), shas.map((sha, i) => JSON.stringify({ runId: `r${i}`, id: `i${i}`, role: "evaluator", status: "closed", exit: 0, end: `2026-01-0${i + 1}T00:00:00Z`, landed: true, handoff: { commit: sha } })).join("\n") + "\n");
};
const cli = (f, ...a) => run(f.root, [toolBin, ...a]);
const json = async (f, ...a) => JSON.parse((await cli(f, ...a, "--json")).out);

test("pushed, push failed and push disabled each keep main published and are reported apart", async () => { // a requested push that succeeds
const ok = await fixture(), okRemote = await bareRemote(ok, "origin");
const r1 = await ok.merge("feat", "--verified", ok.sha);
expect(r1.code).toBe(0);
expect(r1.out).toContain(`PUSHED: ${ok.sha}`);
expect(await remoteMain(okRemote)).toBe(ok.sha);
expect(pub(ok, ok.sha)).toMatchObject({ sha: ok.sha, branch: "feat", remote: "origin", push: "pushed" });

// a requested push the remote rejects: main stays published and verified, the failure says how to retry
const bad = await fixture(), badRemote = await bareRemote(bad, "origin", 'echo "denied by policy" >&2; exit 1');
const r2 = await bad.merge("feat", "--verified", bad.sha);
expect(r2.code).toBe(0);
expect(r2.out).toContain(`Published feat at ${bad.sha} to main.`);
expect(r2.out).toContain(`UNPUSHED: ${bad.sha}`);
expect(r2.out).toContain("Retry: git push origin main");
expect(await git(bad.root, "rev-parse", "main")).toBe(bad.sha);
expect(await remoteMain(badRemote)).toBe("");
expect(pub(bad, bad.sha)).toMatchObject({ sha: bad.sha, remote: "origin", push: "failed", retry: "git push origin main" });
expect(pub(bad, bad.sha).error).toContain("denied by policy");

// push: false
const off = await fixture("exit 0", { push: false }), offRemote = await bareRemote(off, "origin");
const r3 = await off.merge("feat", "--verified", off.sha);
expect(r3.code).toBe(0);
expect(r3.out).toContain("Not pushed");
expect(await git(off.root, "rev-parse", "main")).toBe(off.sha);
expect(await remoteMain(offRemote)).toBe("");
expect(pub(off, off.sha)).toMatchObject({ sha: off.sha, push: "disabled" });

// what status and history say about each
for (const f of [ok, bad, off]) landed(f, [f.sha]);
expect((await json(ok, "history"))[0].publish.push).toBe("pushed");
expect((await json(bad, "history"))[0].publish.push).toBe("failed");
expect((await json(off, "history"))[0].publish.push).toBe("disabled");
expect((await cli(ok, "history")).out).toContain("on main, pushed to origin");
expect((await cli(off, "history")).out).toContain("on main, push disabled");
expect((await cli(bad, "history")).out).toContain("on main, push to origin failed: ");
expect((await cli(bad, "history")).out).toContain("Retry: git push origin main");
expect((await json(ok, "status")).unpushed).toEqual([]);
expect((await json(off, "status")).unpushed).toEqual([]);
expect((await json(bad, "status")).unpushed.map((p) => [p.sha, p.push])).toEqual([[bad.sha, "failed"]]);
expect((await cli(bad, "status")).out).toContain(`Unpushed: ${bad.sha.slice(0, 12)} (feat) is on main; its push to origin failed: `); }, 60_000);

test("a failed push never shows the credentials in its remote URL", async () => { const f = await fixture();
await git(f.root, "config", "branch.main.remote", "https://user:s3cret@127.0.0.1:1/x.git");
const r = await run(f.root, [toolBin, "merge", "feat", "--verified", f.sha], { GIT_TERMINAL_PROMPT: "0" });
expect(r.code).toBe(0);
expect(r.out).toContain(`UNPUSHED: ${f.sha}`);
expect(r.out).toContain("Retry: git push https://127.0.0.1:1/x.git main");
expect(r.out).not.toContain("s3cret");
expect(readFileSync(join(f.root, ".git/roundhouse/published", `${f.sha}.json`), "utf8")).not.toContain("s3cret"); });

test("a hanging push is stopped after ROUNDHOUSE_PUSH_TIMEOUT, recorded failed with the retry command, and the lock is free", async () => { const f = await fixture(), sleeper = await sleepIn(f), origin = await bareRemote(f, "origin", `"${sleeper}" 21`);
const t0 = Date.now();
const r = await run(f.root, [toolBin, "merge", "feat", "--verified", f.sha], { ROUNDHOUSE_PUSH_TIMEOUT: "1", ROUNDHOUSE_MERGE_LOCK_TIMEOUT: "2" });
try {
  expect(Date.now() - t0).toBeLessThan(15_000);
  expect(r.code).toBe(0);
  expect(r.out).toContain(`UNPUSHED: ${f.sha}`);
  expect(r.out).toContain("stopped after 1s");
  expect(r.out).toContain("Retry: git push origin main");
  expect(await git(f.root, "rev-parse", "main")).toBe(f.sha);
  expect(await remoteMain(origin)).toBe("");
  expect(pub(f, f.sha)).toMatchObject({ push: "failed", retry: "git push origin main" });
  expect(pub(f, f.sha).error).toContain("stopped after 1s");
  expect((await run(f.root, ["lockf", "-s", "-t", "0", join(f.root, ".git/roundhouse-merge.lock"), "true"])).code).toBe(0);
  expect((await run(f.root, ["pgrep", "-f", sleeper])).code).toBe(1); // the hook the push started is gone too
  expect(readdirSync(join(f.root, ".git/roundhouse/published"))).toEqual([`${f.sha}.json`]);
} finally { await run(f.root, ["pkill", "-f", sleeper]); } }, 30_000);

test("a push never prompts for credentials: git runs with GIT_TERMINAL_PROMPT=0 and the merge ends", async () => { const f = await fixture();
const realGit = (await run(f.root, ["which", "git"])).out;
const shim = scratchDir("git-");
const seen = join(shim, "seen");
writeFileSync(join(shim, "git"), `#!/bin/sh\ncase " $* " in *" push "*) echo "prompt=$GIT_TERMINAL_PROMPT" > "${seen}"; echo "fatal: could not read Username" >&2; exit 128;; esac\nexec "${realGit}" "$@"\n`);
chmodSync(join(shim, "git"), 0o755);
await git(f.root, "remote", "add", "origin", "https://example.invalid/x.git");
const r = await run(f.root, [toolBin, "merge", "feat", "--verified", f.sha], { PATH: `${shim}:${process.env.PATH}`, GIT_TERMINAL_PROMPT: "1", ROUNDHOUSE_MERGE_LOCK_TIMEOUT: "2" });
expect(r.code).toBe(0);
expect(readFileSync(seen, "utf8").trim()).toBe("prompt=0");
expect(r.out).toContain(`UNPUSHED: ${f.sha}`);
expect(pub(f, f.sha).push).toBe("failed"); });

test("ROUNDHOUSE_PUSH_TIMEOUT must be whole seconds above 0, refused before anything is published", async () => { const f = await fixture();
const r = await run(f.root, [toolBin, "merge", "feat", "--verified", f.sha], { ROUNDHOUSE_PUSH_TIMEOUT: "0" });
expect(r.code).toBe(1);
expect(r.out).toContain("ROUNDHOUSE_PUSH_TIMEOUT must be whole seconds");
expect(await git(f.root, "rev-parse", "main")).not.toBe(f.sha); });

test("outcomes survive re-reading, stay bound to their own SHA, and an interrupted push stays pending; legacy records are unknown", async () => {
  const f = await fixture(), origin = await bareRemote(f, "origin", "exit 1");
  const legacy = "a".repeat(40); // landed before roundhouse recorded pushes
  expect((await f.merge("feat", "--verified", f.sha)).code).toBe(0);
  const first = pub(f, f.sha);
  // the next publication's push is interrupted: the merge is killed while the remote holds the push
  const sha2 = await advance(f, "g.txt");
  const mark = join(f.root, "..", "mark");
  hook(origin, `touch "${mark}.started"; sleep 2; touch "${mark}.done"; exit 1`);
  // the script itself, not the bin/roundhouse wrapper, so SIGKILL lands on the process recording the push
  const p = spawnTracked([join(import.meta.dir, "../libexec/merge-to-main"), "feat", "--verified", sha2], { cwd: f.root, env: isolatedEnv(), stdout: "ignore", stderr: "ignore" });
  await until(`the hook's marker ${mark}.started`, () => existsSync(`${mark}.started`));
  expect(pub(f, sha2).push).toBe("pending");
  p.kill("SIGKILL");
  await p.exited;
  await until(`the hook's marker ${mark}.done`, () => existsSync(`${mark}.done`));
  // the push watchdog follows the push it watched: nothing of the killed merge outlives the push
  await until("the killed merge's watchdog to exit", async () => (await run(f.root, ["pgrep", "-f", `merge-to-main feat --verified ${sha2}`])).code !== 0);
  expect(await git(f.root, "rev-parse", "main")).toBe(sha2);
  expect(pub(f, sha2).push).toBe("pending");
  expect(pub(f, f.sha)).toEqual(first); // the later publication left the earlier one's outcome alone

  landed(f, [f.sha, sha2, legacy]);
  for (let n = 0; n < 2; n++) { // as a restarted loop or a fresh shell reads them
    expect((await json(f, "history")).map((r) => [r.handoff.commit, r.publish.push])).toEqual([[legacy, "unknown"], [sha2, "pending"], [f.sha, "failed"]]);
    expect((await json(f, "status")).unpushed.map((p) => `${p.sha} ${p.push}`).sort()).toEqual([`${f.sha} failed`, `${sha2} pending`].sort());
  }
  const text = (await cli(f, "history")).out;
  expect(text).toContain("on main, push unknown (no push recorded)");
  expect(text).toContain("on main, push to origin unknown (interrupted or still running)");
  expect(text).not.toContain("pushed to");
}, 60_000);

test("a later successful push resolves the earlier failures it carries, and only those", async () => { const f = await fixture();
const origin = await bareRemote(f, "origin", "exit 1"), other = await bareRemote(f, "other", "exit 1");
// sha1's push to other fails
await git(f.root, "config", "branch.main.remote", "other");
expect((await f.merge("feat", "--verified", f.sha)).out).toContain("Retry: git push other main");
// sha2's push to origin fails
await git(f.root, "config", "--unset", "branch.main.remote");
const sha2 = await advance(f, "g.txt");
expect((await f.merge("feat", "--verified", sha2)).out).toContain(`UNPUSHED: ${sha2}`);
// a failed origin record for a commit main doesn't contain
await git(f.root, "branch", "side", f.sha);
writeFileSync(join(f.root, "side.txt"), "s");
const side = await (async () => { await git(f.root, "switch", "-q", "side"); await git(f.root, "add", "side.txt"); await git(f.root, "commit", "-qm", "side"); const s = await git(f.root, "rev-parse", "HEAD"); await git(f.root, "switch", "-q", "main"); return s; })();
writeFileSync(join(f.root, ".git/roundhouse/published", `${side}.json`), JSON.stringify({ sha: side, branch: "side", at: "2026-01-01T00:00:00Z", remote: "origin", push: "failed", error: "x", retry: "git push origin main" }));
// a descendant pushes to origin
hook(origin, null);
const sha3 = await advance(f, "h.txt");
const r = await f.merge("feat", "--verified", sha3);
expect(r.out).toContain(`PUSHED: ${sha3}`);
expect(await remoteMain(origin)).toBe(sha3);
expect(pub(f, sha2)).toMatchObject({ push: "pushed", resolvedBy: sha3 });
expect(pub(f, sha2).error).toBeUndefined();
expect(pub(f, f.sha).push).toBe("failed"); // another remote
expect(pub(f, side).push).toBe("failed"); // not carried by that push
landed(f, [f.sha, sha2, sha3]);
expect((await json(f, "status")).unpushed.map((p) => p.sha).sort()).toEqual([f.sha, side].sort());
expect((await json(f, "history")).map((r) => r.publish.push)).toEqual(["pushed", "pushed", "failed"]);
// the printed retry, run by hand, resolves sha1 for status through other's tracking ref
hook(other, null);
await git(f.root, "push", "-q", "other", "main");
expect((await json(f, "status")).unpushed.map((p) => p.sha)).toEqual([side]);
expect((await json(f, "history")).at(-1).publish).toMatchObject({ sha: f.sha, push: "pushed", resolvedBy: "refs/remotes/other/main" });
expect(await remoteMain(other)).toBe(sha3); }, 60_000);
