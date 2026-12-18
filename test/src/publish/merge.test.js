import { expect } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, join } from "node:path";
import { runCommand } from "../../../src/runtime/command.ts";
import { LOCK_TOOLS } from "../../../src/runtime/platform.ts";
import { checklistDigest } from "../../../src/issues/criteria.ts";
import { startMerge } from "../../../src/publish/merge.ts";
import { fileLock } from "../../../src/runtime/file-lock.ts";
import { fakeClock } from "../../support/loop-harness.js";
import { git } from "../../support/git.js";
import { concurrent as test, exitOf, fakeOmpBin, isolatedEnv, needs, onCleanup, scratchDir, until } from "../../support/loop-fixture.js";
import { identify } from "../../support/identity.js";
import { mergeWorld } from "../../support/merge-harness.js";
import { bothPlatforms } from "../../support/verify-harness.js";
import { passRecords } from "../../support/verification-fixture.js";

// 1. What merge decides: startMerge in-process on a fake git, lock, verify, push and clock (test/support/merge-harness.js).
//    These start no process and wait on no real time. Each runs twice: as on macOS and Linux, and with the platform
//    set to Windows (decision: bothPlatforms).
// 2. What only a process shows, at the end: a signal reaching roundhouse merge during its check, the kernel freeing
//    the publish lock of a merge that died, a hook's background process, the push's process group, and one real
//    publish and push.

const usage = "usage: roundhouse merge <branch> --verified <full-sha>";
const answer = (code = 0, out = "", err = "") => ({ code, out, err, signal: null, timedOut: false });
const stamp = (w) => new Date(w.clock.now()).toISOString().replace(/\.\d+Z$/, "Z");
const lockOf = (w) => join(w.common, "roundhouse-merge.lock");
const mergeOf = (w, sha = w.sha, branch = "feat") => [branch, "--verified", sha];
const rebase = (b) => `Rebase ${b} onto main, then recheck and re-walk affected slices.`;
// A world where main and every branch say "push": false, so a publication ends at the fast-forward.
const quiet = () => mergeWorld({ config: { check: "scripts/check", push: false } });

// ── 1. what merge decides ───────────────────────────────────────────────────────────────────
const decision = bothPlatforms(test);

decision("usage: missing --verified, a sha that isn't full lowercase hex and main as the branch exit 2 on stderr; --help prints usage", async () => {
	const w = mergeWorld();
	for (const [args, text] of [
		[["feat"], usage],
		[["feat", "--verified"], usage],
		[mergeOf(w, w.sha.toUpperCase()), `Stopping: --verified needs a full lowercase hex sha. ${usage}`],
		[mergeOf(w, w.sha.slice(0, 12)), `Stopping: --verified needs a full sha. ${usage}`],
		[mergeOf(w, w.sha, "main"), "Stopping: branch must not be main."],
	]) {
		const m = await w.publish(args);
		expect([m.code, m.stderr, m.stdout]).toEqual([2, `${text}\n`, ""]);
	}
	for (const flag of ["--help", "-h"]) {
		const m = await w.publish([flag]);
		expect([m.code, m.stdout, m.stderr]).toEqual([0, `${usage}\n`, ""]);
	}
	expect(w.refs.get("main")).not.toBe(w.sha);
	expect(w.checks).toEqual([]);
});

decision("in a copy carrying another checkout's identity it refuses with the reason and the next step; main untouched", async () => {
	const w = mergeWorld();
	const original = join(dirname(w.root), "original");
	identify(original, w.env, basename(w.state)); // the state's record now names original, which still carries the id
	const m = await w.publish(mergeOf(w));
	expect(m.code).toBe(1);
	expect(m.stderr).toContain("it is a copy");
	expect(m.stderr).toContain(`roundhouse init --new in ${w.root}`);
	expect(m.stderr.trimEnd()).toEndWith("Main untouched.");
	expect(w.refs.get("main")).not.toBe(w.sha);
	expect(w.checks).toEqual([]);
});

// Under ROUNDHOUSE_MANAGED=1 merge needs the evaluator's own run record (.git/roundhouse/runs/<uuid>.json, as the loop
// writes it) for the issue that owns the branch, as `kata list` shows it; `kata show` answers each listed issue, parentless.
const RUN = "77fdc120-e19b-414d-875d-2bf2018a0745";
const managed = (w, author, issues, { record = { role: "evaluator", id: "x" }, session = `x-${RUN}`, env = {} } = {}) => {
	const shown = (id) => (Array.isArray(issues) ? issues : issues?.issues ?? []).find((i) => i.short_id === id);
	w.kata = (args) => (args.join(" ") === "list --limit 0 --json" ? (typeof issues === "function" ? issues() : answer(0, JSON.stringify(issues)))
		: args[0] === "show" && shown(args[1]) ? answer(0, JSON.stringify({ issue: shown(args[1]), links: [] })) : answer(2, "", "unexpected"));
	mkdirSync(join(w.state, "runs"), { recursive: true });
	const file = join(w.state, "runs", `${RUN}.json`);
	if (record === null) rmSync(file, { force: true });
	else writeFileSync(file, typeof record === "string" ? record : JSON.stringify({ runId: RUN, session: `x-${RUN}`, state: "running", ...record }));
	return w.publish(mergeOf(w), { env: { ROUNDHOUSE_MANAGED: "1", KATA_AUTHOR: author, ...(session === null ? {} : { ROUNDHOUSE_SESSION: session }), ...env } });
};
const owns = (status, branch = "feat", id = "x") => [{ short_id: id, labels: [], metadata: { "work.branch": branch, "work.status": status } }];
const refused = (w, m, text) => {
	expect([m.code, m.stderr]).toEqual([1, text]);
	expect(w.refs.get("main")).not.toBe(w.sha);
	expect(w.checks).toEqual([]);
};

decision("managed: a caller that isn't the evaluator is refused, main unchanged, nothing checked or recorded", async () => {
	const w = mergeWorld();
	const m = await managed(w, "generator", owns("approved"));
	refused(w, m, "Stopping: roundhouse merge publishes only as the evaluator (KATA_AUTHOR is 'generator'); main untouched. Finish instead: commit, then call the handoff tool, which hands the issue over for review.\n");
	expect(existsSync(join(w.state, "published"))).toBe(false);
});

decision("managed: a generator's run record is refused even with KATA_AUTHOR=evaluator and its issue approved", async () => {
	const w = mergeWorld();
	const m = await managed(w, "evaluator", owns("approved"), { record: { role: "generator", id: "x" } });
	refused(w, m, `Stopping: the run record for x-${RUN} says role 'generator', not evaluator; main untouched.\n`);
});

decision("managed: an evaluator's run record for issue A can't publish issue B's branch", async () => {
	const w = mergeWorld();
	const m = await managed(w, "evaluator", owns("approved", "feat", "b"), { record: { role: "evaluator", id: "a" } });
	refused(w, m, `Stopping: the run record for x-${RUN} is for issue a, but feat belongs to b; main untouched.\n`);
});

decision("managed: no ROUNDHOUSE_SESSION, no run record, an unreadable one or one of another session is refused", async () => {
	const w = mergeWorld();
	const where = join(w.state, "runs");
	refused(w, await managed(w, "evaluator", owns("approved"), { session: null }), "Stopping: ROUNDHOUSE_MANAGED=1 but ROUNDHOUSE_SESSION is not set, so there is no run record to check; main untouched.\n");
	const none = `Stopping: no readable run record for ROUNDHOUSE_SESSION x-${RUN} in ${where}; main untouched.\n`;
	refused(w, await managed(w, "evaluator", owns("approved"), { record: null }), none);
	refused(w, await managed(w, "evaluator", owns("approved"), { record: "{not json" }), none);
	refused(w, await managed(w, "evaluator", owns("approved"), { record: { session: "x-other" } }), none);
	const odd = await managed(w, "evaluator", owns("approved"), { session: "../../x" }); // a session that isn't <issue>-<uuid> names no file
	refused(w, odd, `Stopping: no readable run record for ROUNDHOUSE_SESSION ../../x in ${where}; main untouched.\n`);
});

decision("managed: the evaluator is refused for a branch no approved issue owns or when kata can't say, and merges when its own issue does", async () => {
	const w = quiet();
	for (const issues of [[], owns("approved", "other"), owns("reviewing"), owns("review"), () => answer(0, "not json")]) {
		const m = await managed(w, "evaluator", issues);
		expect([m.code, m.stderr]).toEqual([1, "Stopping: no issue with work.status approved has work.branch feat: an evaluator hands off with verdict pass (the handoff tool) before it merges; main untouched.\n"]);
	}
	const down = await managed(w, "evaluator", () => answer(1, "", "kata: no daemon"));
	expect([down.code, down.stderr]).toEqual([1, "kata: no daemon\nStopping: can't read kata to check that an approved issue owns feat; main untouched.\n"]);
	expect(w.refs.get("main")).not.toBe(w.sha);
	expect(w.checks).toEqual([]);
	const ok = await managed(w, "evaluator", { issues: owns("approved") }); // kata's { issues } form too
	expect(ok.code).toBe(0);
	expect(ok.out).toContain(`Published feat at ${w.sha} to main.`);
	expect(w.refs.get("main")).toBe(w.sha);
});

decision("managed: an approved issue whose description gained a checklist after intake is held, main untouched; one whose legacy checklist is unchanged merges", async () => {
	const w = quiet();
	const body = "Do it.\n\n## Acceptance\n- [ ] Also this\n";
	const issue = (baseline) => [{ ...owns("approved")[0], body, metadata: { ...owns("approved")[0].metadata, "intake.done": "done", "roundhouse.checklist": baseline } }];
	refused(w, await managed(w, "evaluator", issue("none")), "Stopping: x's description has a ## Acceptance checklist (1 item) that intake never imported: Markdown is read only at intake, so it isn't part of the requirements and isn't merged into them. Put the requirements in its acceptance children (edit, add or retire them) and remove the checklist, or convert it explicitly (roundhouse issue x criteria convert, then --apply). main untouched.\n");
	const ok = await managed(w, "evaluator", issue(checklistDigest(body)));
	expect([ok.code, w.refs.get("main")]).toEqual([0, w.sha]);
});

decision("a verified candidate: main's check through roundhouse verify in the branch's worktree, under the publish lock, then main fast-forwards where it's checked out", async () => {
	const w = mergeWorld(), from = w.refs.get("main");
	w.onCheck = (c) => { c.lock = readFileSync(lockOf(w), "utf8"); c.held = w.locks.has(lockOf(w)); c.exit(0); };
	const m = await w.publish(mergeOf(w));
	expect(m.code).toBe(0);
	expect(m.checks.map((c) => [c.argv, c.cwd, c.held, c.lock])).toEqual([[["verify", "--main", "--for", "merge feat"], w.wt.path, true, `merge feat at ${w.sha} (pid ${m.pid}, since ${stamp(w)})\n`]]);
	expect(w.refs.get("main")).toBe(w.sha);
	expect(m.stdout).toBe([
		`Updating ${from.slice(0, 7)}..${w.sha.slice(0, 7)}`, "Fast-forward",
		`Published feat at ${w.sha} to main.`,
		`UNPUSHED: ${w.sha} (main is published locally; the push to origin failed: fatal: 'origin' does not appear to be a git repository fatal: Could not read from remote repository.). Retry: roundhouse push (the next publication also pushes again).`,
		"",
	].join("\n"));
	expect(w.locks.size).toBe(0);
	expect(w.main.ref).toBe("refs/heads/main");
});

decision("main checked out on another branch: main's ref moves by compare-and-swap, the checkout's branch doesn't", async () => {
	const w = quiet();
	w.refs.set("dev", w.refs.get("main"));
	w.main.ref = "refs/heads/dev";
	const dev = w.refs.get("dev");
	const m = await w.publish(mergeOf(w));
	expect(m.code).toBe(0);
	expect(w.refs.get("main")).toBe(w.sha);
	expect(w.updateRefMessage).toBe("roundhouse merge feat");
	expect([w.main.ref, w.refs.get("dev")]).toEqual(["refs/heads/dev", dev]);
});

decision("a branch that changes .roundhouse/config.json is refused before the lock and any check, main untouched", async () => {
	const w = mergeWorld();
	const sha = w.commit("feat", { config: { check: "true" } });
	w.locks.set(lockOf(w), "another merge"); // asking for the lock would wait
	const before = w.refs.get("main");
	const m = await w.publish(mergeOf(w, sha));
	expect(m.code).toBe(1);
	expect(m.stdout).toBe("Stopping: feat changes .roundhouse/config.json; a human merges that (it sets the gate, notify and lock the loop runs); main untouched.\n");
	expect(w.checks).toEqual([]);
	expect(w.refs.get("main")).toBe(before);
});

decision("managed: a branch that changes a guarded path, in any case, is refused before any check, main untouched; a human's merge of it proceeds", async () => {
	for (const file of ["AGENTS.md", ".OMP/extensions/x.js", ".claude/skills/x/SKILL.md", "Claude.md", ".mcp.json"]) {
		const w = quiet();
		w.sha = w.commit("feat", { files: [file, "src/a.js"] });
		const m = await managed(w, "evaluator", owns("approved"));
		refused(w, m, "");
		expect(m.stdout).toBe(`Stopping: feat changes ${file}; a human merges that (it sets what a loop's sessions load and follow); main untouched.\n`);
		const human = await w.publish(mergeOf(w));
		expect(human.code).toBe(0);
		expect(w.refs.get("main")).toBe(w.sha);
	}
	const w = mergeWorld();
	w.sha = w.commit("feat", { config: { check: "true" }, files: ["AGENTS.md"] }); // .roundhouse/config.json too: its own reason
	expect((await managed(w, "evaluator", owns("approved"))).stdout).toBe("Stopping: feat changes .roundhouse/config.json, AGENTS.md; a human merges that (it sets the gate, notify and lock the loop runs); main untouched.\n");
});

decision("a check that fails or gave up waiting for verification leaves main untouched, nothing pushed or recorded", async () => {
	for (const code of [1, 75]) {
		const w = mergeWorld();
		w.addRemote("origin");
		w.onCheck = (c) => c.exit(code);
		const before = w.refs.get("main");
		const m = await w.publish(mergeOf(w));
		expect(m.code).toBe(1);
		expect(m.stdout).toBe(`Stopping: the check failed or didn't run for ${w.sha} (exit ${code}; roundhouse verify exits 75 when it gave up waiting, see above); main untouched.\n`);
		expect(w.refs.get("main")).toBe(before);
		expect([w.locks.size, w.pushes.length, existsSync(join(w.state, "published"))]).toEqual([0, 0, false]);
	}
});

decision("a wrong sha, a dirty worktree, a branch nobody has checked out and an unknown branch are refused before any check", async () => {
	const w = mergeWorld(), before = w.refs.get("main");
	const cases = [
		[() => {}, mergeOf(w, "a".repeat(40)), `Stopping: feat HEAD is ${w.sha}, not verified ${"a".repeat(40)}.`],
		[() => { w.wt.dirty = "?? untracked"; }, mergeOf(w), `Stopping: ${w.wt.path} has uncommitted or untracked changes.`],
		[() => { w.wt.dirty = ""; w.wt.ref = "refs/heads/other"; }, mergeOf(w), "Stopping: feat is not checked out in any worktree, so its check cannot run."],
		[() => {}, mergeOf(w, w.sha, "nope"), "Stopping: no branch nope."],
	];
	for (const [setup, args, text] of cases) {
		setup();
		const m = await w.publish(args);
		expect([m.code, m.stdout]).toEqual([1, `${text}\n`]);
	}
	expect(w.checks).toEqual([]);
	expect(w.refs.get("main")).toBe(before);
});

decision("main advanced past the candidate: refused before the lock, main unchanged", async () => {
	const w = mergeWorld();
	const main = w.commit("main");
	const m = await w.publish(mergeOf(w));
	expect([m.code, m.stdout]).toEqual([1, `Stopping: main moved past feat (not an ancestor of ${w.sha}). ${rebase("feat")}\n`]);
	expect(w.refs.get("main")).toBe(main);
	expect(w.checks).toEqual([]);
});

decision("a commit main already contains is reported published at once: no check, no wait for the lock, even after main moved past it", async () => {
	const w = quiet();
	expect((await w.publish(mergeOf(w))).code).toBe(0);
	const main = w.commit("main"); // another issue lands on top
	w.locks.set(lockOf(w), "another merge");
	const m = await w.publish(mergeOf(w));
	expect([m.code, m.stdout, m.stderr]).toEqual([0, `Already published: main (${main.slice(0, 7)}) contains ${w.sha}. Nothing to check or merge.\n`, ""]);
	expect(w.checks.length).toBe(1);
	expect(w.refs.get("main")).toBe(main);
	expect(w.pub(w.sha).push).toBe("disabled"); // its own publication's record stands
});

decision("a no-op merge of a commit published some other way records it already published: history and status show it on main with no push warning", async () => {
	const w = mergeWorld(), origin = w.addRemote("origin");
	w.refs.set("main", w.sha); // carried to main without a record of its own
	const m = await w.publish(mergeOf(w));
	expect([m.code, w.checks.length, w.pushes.length, origin.main]).toEqual([0, 0, 0, null]);
	expect(w.pub(w.sha)).toEqual({ sha: w.sha, branch: "feat", at: stamp(w), push: "already" });
	w.landed([w.sha]);
	expect((await w.json("history"))[0].publish.push).toBe("already");
	const text = (await w.cli("history")).out;
	expect(text).toContain("on main, already published");
	expect(text).not.toContain("push unknown");
	expect((await w.json("status")).unpushed).toEqual([]);
});

decision("a branch that merged advanced main in publishes at the merge commit, after its own check", async () => {
	const w = quiet();
	const main = w.commit("main");
	const sha = w.commit("feat", { parents: [w.sha, main] });
	const m = await w.publish(mergeOf(w, sha));
	expect(m.code).toBe(0);
	expect(m.checks.length).toBe(1);
	expect(w.refs.get("main")).toBe(sha);
});

decision("main or the worktree changing during the check is refused after it, main untouched", async () => {
	const changes = [
		["main gains a commit", (w) => w.commit("main"), (w, before) => `Stopping: main changed during the check (was ${before}, now ${w.refs.get("main")}); main untouched. ${rebase("feat")}`],
		["main's policy changes", (w) => w.commit("main", { config: { check: "true" } }), (w, before) => `Stopping: main changed during the check (was ${before}, now ${w.refs.get("main")}); main untouched. ${rebase("feat")}`],
		["the check dirties the worktree", (w) => { w.wt.dirty = "?? junk.txt"; }, (w) => `Stopping: ${w.wt.path} has uncommitted or untracked changes.\nStopping: feat HEAD, branch or working state changed during the check; main untouched.`],
		["the check corrupts git status", (w) => { w.wt.broken = true; }, (w) => `Stopping: cannot read git status of ${w.wt.path}.\nStopping: feat HEAD, branch or working state changed during the check; main untouched.`],
		["the check switches the worktree's branch", (w) => { w.refs.set("other", w.sha); w.wt.ref = "refs/heads/other"; }, (w) => `Stopping: ${w.wt.path} is on refs/heads/other, not feat.\nStopping: feat HEAD, branch or working state changed during the check; main untouched.`],
	];
	for (const [name, change, text] of changes) {
		const w = mergeWorld(), before = w.refs.get("main");
		w.onCheck = (c) => { change(w); c.exit(0); };
		const m = await w.publish(mergeOf(w));
		expect([name, m.code, m.stdout]).toEqual([name, 1, `${text(w, before)}\n`]);
		expect(w.refs.get("main")).not.toBe(w.sha);
		expect(w.locks.size).toBe(0);
	}
});

decision("main fast-forwarding during the check with the same config is refused: main stays where it moved", async () => {
	const w = mergeWorld(), mid = w.sha;
	const sha = w.commit("feat");
	w.onCheck = (c) => { w.refs.set("main", mid); c.exit(0); };
	const m = await w.publish(mergeOf(w, sha));
	expect(m.code).toBe(1);
	expect(m.stdout).toContain("Stopping: main changed during the check");
	expect(w.refs.get("main")).toBe(mid);
});

decision("main moving just before the compare-and-swap: refused, main not rewound", async () => {
	const w = mergeWorld();
	w.refs.set("dev", w.refs.get("main"));
	w.main.ref = "refs/heads/dev";
	let raced = null;
	w.onGit = (a) => { if (a[0] === "update-ref" && !raced) raced = w.commit("main"); };
	const m = await w.publish(mergeOf(w));
	expect(m.code).toBe(1);
	expect(m.stdout).toBe(`Stopping: could not fast-forward main to ${w.sha} (main moved concurrently); main untouched.\n`);
	expect(m.stderr).toContain("cannot lock ref 'refs/heads/main'");
	expect(w.refs.get("main")).toBe(raced);
});

decision("a fast-forward git refuses is reported with git's error, main untouched", async () => {
	const w = mergeWorld(), before = w.refs.get("main");
	w.refLocked = true;
	const m = await w.publish(mergeOf(w));
	expect([m.code, m.stdout]).toEqual([1, `Stopping: could not fast-forward main to ${w.sha}.\n`]);
	expect(m.stderr).toContain("refs/heads/main.lock': File exists.");
	expect(w.refs.get("main")).toBe(before);
});

decision("main checked out with modified or staged tracked files: refused after the check, main untouched; untracked files there don't block", async () => {
	for (const dirty of [" M scripts/check", "M  scripts/check\n?? notes.txt"]) {
		const w = mergeWorld(), before = w.refs.get("main");
		w.main.dirty = dirty;
		const m = await w.publish(mergeOf(w));
		expect([m.code, m.stdout]).toEqual([1, `Stopping: ${w.root} has main checked out with uncommitted changes; main untouched.\n`]);
		expect(w.refs.get("main")).toBe(before);
	}
	const w = quiet();
	w.main.dirty = "?? .DS_Store\n?? notes.txt";
	const m = await w.publish(mergeOf(w));
	expect(m.code).toBe(0);
	expect(m.stdout).toContain(`Published feat at ${w.sha} to main.`);
	expect(w.refs.get("main")).toBe(w.sha);
});

decision("timeouts that aren't whole seconds are refused before anything is published", async () => {
	for (const [env, text] of [
		[{ ROUNDHOUSE_MERGE_LOCK_TIMEOUT: "abc" }, "Stopping: ROUNDHOUSE_MERGE_LOCK_TIMEOUT must be whole seconds, got 'abc'."],
		[{ ROUNDHOUSE_PUSH_TIMEOUT: "0" }, "Stopping: ROUNDHOUSE_PUSH_TIMEOUT must be whole seconds above 0, got '0'."],
		[{ ROUNDHOUSE_PUSH_TIMEOUT: "1.5" }, "Stopping: ROUNDHOUSE_PUSH_TIMEOUT must be whole seconds above 0, got '1.5'."],
	]) {
		const w = mergeWorld();
		const m = await w.publish(mergeOf(w), { env });
		expect([m.code, m.stdout]).toEqual([1, `${text}\n`]);
		expect(w.checks).toEqual([]);
		expect(w.refs.get("main")).not.toBe(w.sha);
	}
});

// Main's config is read from main's commit; the branch carries the same bytes, or the config-diff guard refuses first.
for (const [name, config, text] of [
	["missing", null, "Stopping: main has no .roundhouse/config.json; merge the branch that adds it by hand."],
	["unparseable", "{ not json", "Stopping: can't parse main's .roundhouse/config.json."],
	["not an object", "[]", "Stopping: can't parse main's .roundhouse/config.json."],
	["without a check", {}, "Stopping: main's .roundhouse/config.json has no check."],
]) {
	test(`main's .roundhouse/config.json ${name}: refused naming the problem, no check, main untouched`, async () => {
		const w = mergeWorld({ config });
		const m = await w.publish(mergeOf(w));
		expect([m.code, m.stdout]).toEqual([1, `${text}\n`]);
		expect(w.checks).toEqual([]);
		expect(w.refs.get("main")).not.toBe(w.sha);
	});
}

decision("a publish lock path that is a directory is refused with the older-merge message, main untouched", async () => {
	const w = mergeWorld();
	mkdirSync(lockOf(w));
	const m = await w.publish(mergeOf(w));
	expect([m.code, m.stdout]).toEqual([1, `Stopping: ${lockOf(w)} is a directory left by an older roundhouse merge; main untouched. If no merge is running, remove it: rm -rf ${lockOf(w)}\n`]);
	expect(w.checks).toEqual([]);
});

// ── the publish lock: one merge at a time, held from before the check through the push ──
// feat's check holds until the test ends it; feat2 is a second branch in its own worktree, from `from`.
const holding = (w) => { w.onCheck = (c) => { if (c.argv.at(-1) !== "merge feat") c.exit(0); }; };
const second = (w, from) => {
	w.refs.set("feat2", from);
	w.worktree(join(w.root, "../wt2"), "feat2");
	return w.commit("feat2");
};
const checking = async (w, m) => { await w.until("feat's check to start", () => m.checks.length === 1); return m.checks[0]; };
const waiting = (w, m) => w.until("the merge to wait for the publish lock", () => m.out.includes("Waiting up to"));

decision("a merge based on main, started while another checks, waits for the lock naming its holder, and checks only after that one lands", async () => {
	const w = quiet();
	holding(w);
	const sha2 = second(w, w.sha); // stacked on feat: still based on main once feat lands
	const a = w.merge(mergeOf(w));
	const check = await checking(w, a);
	const since = stamp(w);
	const b = w.merge(mergeOf(w, sha2, "feat2"));
	await waiting(w, b);
	expect(b.stdout).toBe(`Waiting up to 3000s for the publish lock, held by merge feat at ${w.sha} (pid ${a.pid}, since ${since}).\n`);
	for (let i = 0; i < 25; i++) w.clock.next(); // 5 s of asking again
	await w.until("a moment", () => true);
	expect([b.code, b.checks.length]).toEqual([undefined, 0]); // b's check hasn't started beside a's
	check.exit(0);
	await w.ended(a);
	await w.ended(b);
	expect([a.code, b.code, b.checks.length]).toEqual([0, 0, 1]);
	expect(w.refs.get("main")).toBe(sha2);
	expect(readFileSync(lockOf(w), "utf8")).toBe(""); // both finished: the lock file names neither
});

// A branch name's own worktree (../<name>) and one commit on it, from `from` (default: main as it is now).
const branchOff = (w, name, from = w.refs.get("main")) => {
	w.refs.set(name, from);
	w.worktree(join(w.root, `../${name}`), name);
	return w.commit(name);
};
const train = (w, m) => join(w.state, `train-${m.pid}`);

decision("a merge main moved past while it waited is rebased onto main, checked once on the result in a worktree of its own, and its branch follows what landed", async () => {
	const w = quiet();
	holding(w);
	const sha2 = second(w, w.refs.get("main")); // diverges from feat
	const a = w.merge(mergeOf(w));
	const check = await checking(w, a);
	const b = w.merge(mergeOf(w, sha2, "feat2"));
	await waiting(w, b);
	check.exit(0);
	await w.ended(b);
	const main = w.refs.get("main");
	expect(b.code).toBe(0);
	expect(b.checks.map((c) => [c.argv, c.cwd])).toEqual([[["verify", "--main", "--for", "merge feat2"], train(w, b)]]);
	expect(w.added).toEqual([["omp", "worktree", "add", "-q", "--detach", "-C", w.root, train(w, b), w.sha]]); // made as a session's worktree is
	expect(w.carries(main, w.sha) && w.carries(main, sha2)).toBe(true);
	expect(main).not.toBe(sha2);
	expect(b.stdout).toContain(`Published feat2 at ${main} to main (rebased from ${sha2}).\nNot pushed`);
	expect(w.refs.get("feat2")).toBe(main); // the branch is what main has
	expect(w.worktrees.some((t) => t.path === train(w, b))).toBe(false); // its worktree is gone
	expect(w.pub(main)).toMatchObject({ sha: main, branch: "feat2", push: "disabled" });
});

decision("a rebased merge whose branch git won't move (reset --keep refuses) still publishes, and warns that main has it and the branch needs resetting by hand", async () => {
	const w = quiet();
	holding(w);
	const sha2 = second(w, w.refs.get("main"));
	w.keepFails = true;
	const a = w.merge(mergeOf(w));
	const check = await checking(w, a);
	const b = w.merge(mergeOf(w, sha2, "feat2"));
	await waiting(w, b);
	check.exit(0);
	await w.ended(b);
	const main = w.refs.get("main");
	expect(b.code).toBe(0);
	expect(w.carries(main, sha2)).toBe(true);
	expect(b.stdout).toContain(`Published feat2 at ${main} to main (rebased from ${sha2}).`);
	expect(`${b.stdout}${b.stderr}`).toMatch(new RegExp(`Warning: couldn't move feat2 to ${main} in \\S+ \\(error: Entry 'f\\.txt' not uptodate\\. Cannot merge\\.\\nfatal: Could not reset index file to revision '${main}'\\.\\); main has it, reset the branch there by hand\\.`));
	expect(w.refs.get("feat2")).toBe(sha2); // left where it was
});

decision("a waiting merge that doesn't rebase cleanly onto the main that landed stops without a check, naming the conflict", async () => {
	const w = quiet();
	holding(w);
	const sha2 = second(w, w.refs.get("main"));
	w.conflicts.add(sha2);
	const a = w.merge(mergeOf(w));
	const check = await checking(w, a);
	const b = w.merge(mergeOf(w, sha2, "feat2"));
	await waiting(w, b);
	check.exit(0);
	await w.ended(b);
	expect(b.code).toBe(1);
	expect(b.stdout).toContain(`Stopping: main moved past feat2 and it doesn't rebase onto main (${w.sha.slice(0, 7)}) cleanly: CONFLICT (content): Merge conflict in f.txt; main untouched. ${rebase("feat2")}`);
	expect(b.checks).toEqual([]);
	expect([w.refs.get("main"), w.refs.get("feat2")]).toEqual([w.sha, sha2]);
});

// feat's check holds; three branches off the same main wait behind it. Every tip main moves to is recorded with
// whether a check passed on exactly that tree first.
const queued = async (w, names) => {
	const shas = Object.fromEntries(names.map((n) => [n, branchOff(w, n)]));
	const passed = new Set(), moves = [];
	w.onGit = (a, dir) => {
		if (a[0] === "merge" && a[1] === "--ff-only") moves.push([a[2], passed.has(a[2])]);
		if (a[0] === "update-ref") moves.push([a[4], passed.has(a[4])]);
	};
	const x = w.merge(mergeOf(w));
	const check = await checking(w, x);
	const ms = Object.fromEntries(names.map((n) => [n, w.merge(mergeOf(w, shas[n], n))]));
	for (const n of names) await waiting(w, ms[n]);
	return { shas, ms, moves, passed, release: () => check.exit(0) };
};

decision("three verified branches waiting behind a merge land together on one full check, each told what landed for it", async () => {
	const w = quiet();
	const names = ["feat-a", "feat-b", "feat-c"];
	w.onCheck = (c) => { if (c.argv.at(-1) !== "merge feat") c.exit(0); };
	const q = await queued(w, names);
	const before = w.checks.length;
	w.onCheck = (c) => { q.passed.add(w.headAt(c.cwd)); c.exit(0); };
	q.release();
	for (const n of names) await w.ended(q.ms[n]);
	const main = w.refs.get("main");
	expect(names.map((n) => q.ms[n].code)).toEqual([0, 0, 0]);
	expect(w.checks.length - before).toBe(1); // one full check for the three, not three
	expect(names.every((n) => w.carries(main, q.shas[n]))).toBe(true);
	expect(q.moves).toEqual([[w.sha, false], [main, true]]); // feat (its check ran before recording began), then the train's checked tip
	for (const n of names) {
		const m = q.ms[n], others = names.filter((o) => o !== n);
		expect(w.carries(w.refs.get(n), q.shas[n]) && w.carries(main, w.refs.get(n))).toBe(true); // each branch moved to its landed commit
		expect(m.stdout).toMatch(new RegExp(`Published ${n} at ${w.refs.get(n)} to main \\(rebased from ${q.shas[n]}; checked together with (${others.join(", ")}|${others.toReversed().join(", ")})\\)\\.`));
		expect(w.pub(w.refs.get(n))).toMatchObject({ branch: n, push: "disabled" });
	}
	const label = w.checks.at(-1).argv.at(-1);
	expect(label.startsWith("merge ") && names.every((n) => label.includes(n))).toBe(true);
	expect(readdirSync(join(w.state, "merge-queue"))).toEqual([]); // every waiter cleaned up after itself
});

decision("a bad branch in the train doesn't land and doesn't keep the good ones off main; main only ever moves to a checked tree", async () => {
	const w = quiet();
	const names = ["feat-a", "feat-bad", "feat-c"];
	w.onCheck = (c) => { if (c.argv.at(-1) !== "merge feat") c.exit(0); };
	const q = await queued(w, names);
	w.onCheck = (c) => {
		const tip = w.headAt(c.cwd), bad = w.carries(tip, q.shas["feat-bad"]);
		if (!bad) q.passed.add(tip);
		c.exit(bad ? 1 : 0);
	};
	q.release();
	for (const n of names) await w.ended(q.ms[n]);
	const main = w.refs.get("main"), bad = q.ms["feat-bad"];
	expect(names.map((n) => q.ms[n].code)).toEqual([0, 1, 0]);
	expect(w.carries(main, q.shas["feat-a"]) && w.carries(main, q.shas["feat-c"])).toBe(true);
	expect(w.carries(main, q.shas["feat-bad"])).toBe(false);
	expect(w.refs.get("feat-bad")).toBe(q.shas["feat-bad"]); // its branch stays as verified
	expect(q.moves.slice(1).every(([, checked]) => checked)).toBe(true);
	expect(bad.stdout).toContain("The check failed on ");
	expect(bad.stdout).toMatch(/Stopping: the check failed or didn't run for [0-9a-f]{40} \(exit 1; .*main untouched\.\n$/);
	for (const n of ["feat-a", "feat-c"]) expect(q.ms[n].stdout).toContain(`Published ${n} at ${w.refs.get(n)} to main`);
});

decision("a waiter the holder has claimed doesn't give up at its lock timeout: it waits for the train's outcome", async () => {
	const w = quiet();
	holding(w);
	const sha2 = branchOff(w, "feat-a"), sha3 = branchOff(w, "feat-b");
	const x = w.merge(mergeOf(w));
	const check = await checking(w, x);
	const a = w.merge(mergeOf(w, sha2, "feat-a"));
	await waiting(w, a);
	const b = w.merge(mergeOf(w, sha3, "feat-b"), { env: { ROUNDHOUSE_MERGE_LOCK_TIMEOUT: "5" } });
	await waiting(w, b);
	let group = null;
	w.onCheck = (c) => { group = c; }; // the train's check holds past feat-b's deadline
	check.exit(0);
	await w.until("the train's check to start", () => group);
	const t0 = w.clock.now();
	while (w.clock.now() - t0 < 10_000) { w.clock.next(); await w.until("a moment", () => true); }
	expect([a.code, b.code]).toEqual([undefined, undefined]);
	group.exit(0);
	await w.ended(a);
	await w.ended(b);
	expect([a.code, b.code, w.checks.length]).toEqual([0, 0, 2]);
	expect(w.carries(w.refs.get("main"), sha3)).toBe(true);
});

decision("a member landed before a later member's check is stopped keeps its publish record and its result, and roundhouse push pushes it", async () => {
	const w = mergeWorld(), origin = w.addRemote("origin");
	const names = ["feat-y", "feat-a", "feat-b"];
	w.onCheck = (c) => { if (c.argv.at(-1) !== "merge feat") c.exit(0); };
	const q = await queued(w, names); // feat-y takes the lock next and claims feat-a and feat-b
	const held = [];
	w.onCheck = (c) => {
		const tip = w.headAt(c.cwd);
		if (w.carries(tip, q.shas["feat-y"])) c.exit(1); // feat-y never passes: feat-a is the first to land
		else if (w.carries(tip, q.shas["feat-b"])) held.push(c);
		else c.exit(0);
	};
	q.release();
	await w.until("feat-b's own check", () => held.length === 1);
	const landed = w.refs.get("feat-a");
	expect(w.refs.get("main")).toBe(landed);
	expect(w.pub(landed)).toMatchObject({ sha: landed, branch: "feat-a", remote: "origin", push: "pending" });
	q.ms["feat-y"].signal("SIGTERM");
	await w.ended(q.ms["feat-y"]);
	await w.ended(q.ms["feat-a"]);
	expect([q.ms["feat-y"].code, q.ms["feat-a"].code]).toEqual([130, 0]);
	expect(q.ms["feat-a"].stdout).toContain(`Published feat-a at ${landed} to main (rebased from ${q.shas["feat-a"]}).`);
	await w.until("feat-b to check on its own", () => held.length === 2); // its claim had no result: it runs itself
	const r = await w.pushRetry();
	expect(r.code).toBe(0);
	expect(r.out).toContain(`PUSHED: ${landed}`);
	expect([origin.main, w.pub(landed).push]).toEqual([landed, "pushed"]);
	held[1].exit(0);
	await w.ended(q.ms["feat-b"]);
	expect(q.ms["feat-b"].code).toBe(0);
});

decision("a waiter a train landed isn't claimed again by the next lock holder before it reads its result, whatever the phase of their polls", async () => {
	for (const phase of [50, 100, 150]) {
		const w = quiet();
		const gates = [];
		w.onCheck = (c) => { gates.push(c); };
		const a0 = branchOff(w, "feat-a"), b0 = branchOff(w, "feat-b");
		const x = w.merge(mergeOf(w));
		await w.until("feat's check", () => gates.length === 1);
		const a = w.merge(mergeOf(w, a0, "feat-a"));
		await waiting(w, a);
		const b = w.merge(mergeOf(w, b0, "feat-b"));
		await waiting(w, b);
		gates[0].exit(0);
		await w.until("the train's check", () => gates.length === 2);
		let fired = false;
		w.clock.setTimeout(() => { fired = true; }, phase);
		await w.until("the phase", () => fired);
		const d = w.merge(mergeOf(w, branchOff(w, "feat-d"), "feat-d")); // queues during the train's check
		await waiting(w, d);
		w.onCheck = (c) => c.exit(0);
		w.clock.setTimeout(() => gates[1].exit(0), 210 - phase); // the train lands just before feat-d's next poll, ahead of feat-b's
		for (const m of [x, a, b, d]) await w.ended(m);
		expect([phase, x.code, a.code, b.code, d.code]).toEqual([phase, 0, 0, 0, 0]);
		expect(b.stdout).toContain(`Published feat-b at ${w.refs.get("feat-b")} to main`);
		expect(w.carries(w.refs.get("main"), w.refs.get("feat-d"))).toBe(true);
	}
});

decision("a merge waiting for the publish lock gives up after exactly ROUNDHOUSE_MERGE_LOCK_TIMEOUT, naming the holder, main untouched", async () => {
	const w = quiet();
	holding(w);
	const sha2 = second(w, w.sha), before = w.refs.get("main");
	const a = w.merge(mergeOf(w));
	const check = await checking(w, a);
	const holder = `merge feat at ${w.sha} (pid ${a.pid}, since ${stamp(w)})`, t0 = w.clock.now();
	const b = await w.publish(mergeOf(w, sha2, "feat2"), { env: { ROUNDHOUSE_MERGE_LOCK_TIMEOUT: "1" } });
	expect(w.clock.now() - t0).toBe(1000);
	expect([b.code, b.stdout]).toEqual([1, `Waiting up to 1s for the publish lock, held by ${holder}.\nStopping: timed out after 1s waiting for the publish lock, held by ${holder}; main untouched. Retry once it has landed or given up.\n`]);
	expect(b.checks).toEqual([]);
	expect(w.refs.get("main")).toBe(before);
	check.exit(0);
	expect((await w.ended(a)).code).toBe(0);
});

decision("without ROUNDHOUSE_MERGE_LOCK_TIMEOUT the publish-lock wait is max(1800, 1.5 × checks.timeout) + checks.timeout: 6000 s at 2400, not 3600", async () => {
	const w = mergeWorld({ config: { check: "scripts/check", push: false, checks: { timeout: 2400 } } });
	holding(w);
	const sha2 = second(w, w.sha), before = w.refs.get("main");
	const a = w.merge(mergeOf(w));
	const check = await checking(w, a);
	const t0 = w.clock.now(), b = w.merge(mergeOf(w, sha2, "feat2"));
	await waiting(w, b);
	expect(b.stdout).toStartWith("Waiting up to 6000s for the publish lock");
	let over = false;
	w.clock.setTimeout(() => { over = true; }, 3_601_000); // past the old 3600 s bound
	await w.until("3601 s to pass", () => over);
	expect(b.code).toBeUndefined();
	await w.ended(b);
	expect([w.clock.now() - t0, b.code]).toEqual([6_000_000, 1]);
	expect(b.stdout).toContain("timed out after 6000s waiting for the publish lock");
	expect(b.checks).toEqual([]);
	expect(w.refs.get("main")).toBe(before);
	check.exit(0);
	expect((await w.ended(a)).code).toBe(0);
});

decision("a signal ends a wait for the publish lock at once with 130, publishing nothing; the holder goes on", async () => {
	const w = quiet();
	holding(w);
	const sha2 = second(w, w.sha);
	const a = w.merge(mergeOf(w));
	const check = await checking(w, a);
	const b = w.merge(mergeOf(w, sha2, "feat2"));
	await waiting(w, b);
	const t0 = w.clock.now();
	b.signal("SIGHUP");
	await w.ended(b);
	expect([b.code, w.clock.now() - t0, b.checks.length]).toEqual([130, 0, 0]);
	check.exit(0);
	expect((await w.ended(a)).code).toBe(0);
	expect(w.refs.get("main")).toBe(w.sha);
});

decision("a signal during the check is passed to verify as SIGTERM; the merge ends with 130 once the check has, publishing nothing", async () => {
	const w = mergeWorld();
	w.addRemote("origin");
	holding(w);
	const before = w.refs.get("main");
	const m = w.merge(mergeOf(w));
	const check = await checking(w, m);
	check.stubborn = true; // the check takes its time to stop
	m.signal("SIGINT");
	await w.until("a moment", () => true);
	expect([check.signals, m.code, w.locks.size]).toEqual([["SIGTERM"], undefined, 1]); // the lock is held while the check still runs
	check.exit(143);
	await w.ended(m);
	expect([m.code, w.locks.size, w.pushes.length]).toEqual([130, 0, 0]);
	expect(w.refs.get("main")).toBe(before);
	expect(existsSync(join(w.state, "published"))).toBe(false);
});

// ── publication outcomes: .git/roundhouse/published/<sha>.json, shown by status and history ──

decision("pushed, push failed and push disabled each keep main published and are recorded and reported apart", async () => {
	// a requested push that succeeds: git never asks for credentials, whatever the env said
	const ok = mergeWorld(), origin = ok.addRemote("origin");
	const r1 = await ok.publish(mergeOf(ok), { env: { GIT_TERMINAL_PROMPT: "1" } });
	expect(r1.code).toBe(0);
	expect(r1.stdout.split("\n").slice(-3)).toEqual([`Published feat at ${ok.sha} to main.`, `PUSHED: ${ok.sha}`, ""]);
	expect([ok.pushes.length, ok.pushes[0].cmd, ok.pushes[0].env.GIT_TERMINAL_PROMPT]).toEqual([1, ["git", "-C", ok.root, "push", "--quiet", "origin", "main"], "0"]);
	expect(origin.main).toBe(ok.sha);
	expect(ok.pub(ok.sha)).toEqual({ sha: ok.sha, branch: "feat", at: stamp(ok), remote: "origin", push: "pushed", pushedAt: stamp(ok) });
	expect(ok.locks.size).toBe(0);

	// a requested push the remote rejects: main stays published, the failure says how to retry, git's own lines go to stderr
	const bad = mergeWorld(), badRemote = bad.addRemote("origin", { reject: "denied by policy" });
	const r2 = await bad.publish(mergeOf(bad));
	expect(r2.code).toBe(0);
	expect(r2.stdout).toContain(`Published feat at ${bad.sha} to main.`);
	const why = `remote: denied by policy  ! [remote rejected] main -> main (pre-receive hook declined) error: failed to push some refs to '${join(bad.root, "..")}/origin.git'`;
	expect(r2.stdout).toContain(`UNPUSHED: ${bad.sha} (main is published locally; the push to origin failed: ${why}). Retry: roundhouse push (the next publication also pushes again).`);
	expect(r2.stderr).toContain("To "); // git's whole output, the To line too
	expect(bad.refs.get("main")).toBe(bad.sha);
	expect(badRemote.main).toBe(null);
	expect(bad.pub(bad.sha)).toEqual({ sha: bad.sha, branch: "feat", at: stamp(bad), remote: "origin", push: "failed", error: why, retry: "roundhouse push" });

	// push: false
	const off = quiet(), offRemote = off.addRemote("origin");
	const r3 = await off.publish(mergeOf(off));
	expect([r3.code, r3.stdout.split("\n").slice(-2)]).toEqual([0, ['Not pushed: .roundhouse/config.json says "push": false.', ""]]);
	expect([off.pushes.length, offRemote.main]).toEqual([0, null]);
	expect(off.pub(off.sha)).toEqual({ sha: off.sha, branch: "feat", at: stamp(off), remote: "origin", push: "disabled" });

	// what status and history say about each
	for (const w of [ok, bad, off]) w.landed([w.sha]);
	expect((await ok.json("history"))[0].publish.push).toBe("pushed");
	expect((await bad.json("history"))[0].publish.push).toBe("failed");
	expect((await off.json("history"))[0].publish.push).toBe("disabled");
	expect((await ok.cli("history")).out).toContain("on main, pushed to origin");
	expect((await off.cli("history")).out).toContain("on main, push disabled");
	expect((await bad.cli("history")).out).toContain(`on main, push to origin failed: ${why}. Retry: roundhouse push`);
	expect((await ok.json("status")).unpushed).toEqual([]);
	expect((await off.json("status")).unpushed).toEqual([]);
	expect((await bad.json("status")).unpushed.map((p) => [p.sha, p.push])).toEqual([[bad.sha, "failed"]]);
	expect((await bad.cli("status")).out).toContain(`Unpushed: ${bad.sha.slice(0, 12)} (feat) is on main; its push to origin failed: `);
});

decision("a publication keeps the newest 200 records by mtime and every failed or pending one, pushed or not", async () => {
	const ok = mergeWorld();
	ok.addRemote("origin");
	for (const w of [ok, quiet()]) {
		const dir = join(w.state, "published");
		mkdirSync(dir, { recursive: true });
		// 206 older records, oldest first: a failed and a pending push (to a remote no push here resolves), an unreadable
		// one, then pushed, disabled and already ones. The new record makes 207: of the 7 oldest only the 3 unresolved stay.
		const old = Array.from({ length: 206 }, (_, i) => String(i).padStart(40, "0"));
		old.forEach((sha, i) => {
			const push = ["failed", "pending"][i] ?? ["pushed", "disabled", "already"][i % 3];
			writeFileSync(join(dir, `${sha}.json`), i === 2 ? "{torn" : JSON.stringify({ sha, branch: `b${i}`, at: "2026-01-01T00:00:00Z", remote: "elsewhere", push }));
			utimesSync(join(dir, `${sha}.json`), 1_000_000 + i, 1_000_000 + i);
		});
		expect((await w.publish(mergeOf(w))).code).toBe(0);
		expect(readdirSync(dir).sort()).toEqual([...old.slice(0, 3), ...old.slice(7), w.sha].map((s) => `${s}.json`).sort());
		expect((await w.json("status")).unpushed.map((p) => p.push)).toEqual(["failed", "pending"]);
	}
});

decision("a failed push never shows the credentials in its remote URL", async () => {
	const w = mergeWorld();
	w.remote = "https://user:s3cret@127.0.0.1:1/x.git";
	const m = await w.publish(mergeOf(w));
	expect(m.code).toBe(0);
	expect(w.pushes[0].cmd.at(-2)).toBe(w.remote); // git gets the URL it was configured with
	expect(m.out).toContain(`UNPUSHED: ${w.sha}`);
	expect(m.out).toContain("the push to https://127.0.0.1:1/x.git failed");
	expect(m.out).not.toContain("s3cret");
	expect(JSON.stringify(w.pub(w.sha))).not.toContain("s3cret");
});

decision("a hanging push is stopped at exactly ROUNDHOUSE_PUSH_TIMEOUT (SIGTERM, SIGKILL 2 s on), recorded failed with the retry, and the lock is free", async () => {
	for (const stubborn of [false, true]) {
		const w = mergeWorld(), origin = w.addRemote("origin", { hang: true });
		const m = w.merge(mergeOf(w), { env: { ROUNDHOUSE_PUSH_TIMEOUT: "1" } });
		await w.until("the push to start", () => m.pushes.length === 1);
		const p = m.pushes[0], t0 = w.clock.now();
		expect(w.pub(w.sha).push).toBe("pending");
		if (stubborn) { const kill = p.kill; p.kill = (sig) => (sig === "SIGKILL" ? kill(sig) : p.signals.push(sig)); }
		await w.ended(m);
		expect(w.clock.now() - t0).toBe(stubborn ? 3000 : 1000);
		expect(p.signals).toEqual(stubborn ? ["SIGTERM", "SIGKILL", "SIGKILL"] : ["SIGTERM", "SIGKILL"]); // the last: what the group still holds
		expect(m.code).toBe(0);
		expect(m.stdout).toContain(`UNPUSHED: ${w.sha} (main is published locally; the push to origin failed: stopped after 1s (ROUNDHOUSE_PUSH_TIMEOUT)). Retry: roundhouse push`);
		expect(w.refs.get("main")).toBe(w.sha);
		expect(origin.main).toBe(null);
		expect(w.pub(w.sha)).toMatchObject({ push: "failed", error: "stopped after 1s (ROUNDHOUSE_PUSH_TIMEOUT)", retry: "roundhouse push" });
		expect(w.locks.size).toBe(0);
		expect(readdirSync(join(w.state, "published"))).toEqual([`${w.sha}.json`]);
	}
});

decision("a record that can't be saved only warns: main stays published and the merge exits 0", async () => {
	const w = quiet();
	writeFileSync(join(w.state, "published"), ""); // a file where the folder goes
	const m = await w.publish(mergeOf(w));
	expect(m.code).toBe(0);
	expect(m.stdout).toContain(`Warning: couldn't record the push outcome for ${w.sha} in ${join(w.state, "published")}.`);
	expect(w.refs.get("main")).toBe(w.sha);
});

decision("outcomes survive re-reading, stay bound to their own SHA, and a push a signal interrupts stays pending; legacy records are unknown", async () => {
	const w = mergeWorld(), origin = w.addRemote("origin", { reject: "no" });
	const legacy = "a".repeat(40); // landed before roundhouse recorded pushes
	expect((await w.publish(mergeOf(w))).code).toBe(0);
	const first = w.pub(w.sha);
	// the next publication's push is interrupted: the merge is stopped while the remote holds the push
	Object.assign(origin, { reject: null, hang: true });
	const sha2 = w.commit("feat");
	const m = w.merge(mergeOf(w, sha2));
	await w.until("the push to start", () => m.pushes.length === 1);
	expect(w.pub(sha2).push).toBe("pending");
	m.signal("SIGTERM");
	await w.ended(m);
	expect([m.code, m.pushes[0].signals, w.locks.size]).toEqual([130, ["SIGTERM"], 0]);
	expect(w.refs.get("main")).toBe(sha2);
	expect(w.pub(sha2).push).toBe("pending");
	expect(w.pub(w.sha)).toEqual(first); // the later publication left the earlier one's outcome alone

	w.landed([w.sha, sha2, legacy]);
	for (let n = 0; n < 2; n++) { // as a restarted loop or a fresh shell reads them
		expect((await w.json("history")).map((r) => [r.handoff.commit, r.publish.push])).toEqual([[legacy, "unknown"], [sha2, "pending"], [w.sha, "failed"]]);
		expect((await w.json("status")).unpushed.map((p) => `${p.sha} ${p.push}`).sort()).toEqual([`${w.sha} failed`, `${sha2} pending`].sort());
	}
	const text = (await w.cli("history")).out;
	expect(text).toContain("on main, push unknown (no push recorded)");
	expect(text).toContain("on main, push to origin unknown (interrupted or still running)");
	expect(text).not.toContain("pushed to");
});

decision("a later successful push resolves the earlier failures it carries, and only those", async () => {
	const w = mergeWorld(), origin = w.addRemote("origin", { reject: "no" }), other = w.addRemote("other", { reject: "no" });
	// sha1's push to other fails
	w.remote = "other";
	expect((await w.publish(mergeOf(w))).out).toContain("Retry: roundhouse push");
	// sha2's push to origin fails
	w.remote = null;
	const sha2 = w.commit("feat");
	expect((await w.publish(mergeOf(w, sha2))).out).toContain(`UNPUSHED: ${sha2}`);
	// a failed origin record for a commit main doesn't contain
	w.refs.set("side", w.sha);
	const side = w.commit("side");
	writeFileSync(join(w.state, "published", `${side}.json`), JSON.stringify({ sha: side, branch: "side", at: "2026-01-01T00:00:00Z", remote: "origin", push: "failed", error: "x", retry: "git push origin main" }));
	// a descendant pushes to origin
	origin.reject = null;
	const sha3 = w.commit("feat");
	const r = await w.publish(mergeOf(w, sha3));
	expect(r.out).toContain(`PUSHED: ${sha3}`);
	expect(origin.main).toBe(sha3);
	const at = stamp(w);
	expect(w.pub(sha2)).toEqual({ sha: sha2, branch: "feat", at, remote: "origin", push: "pushed", pushedAt: at, resolvedBy: sha3 });
	expect(w.pub(w.sha).push).toBe("failed"); // another remote
	expect(w.pub(side).push).toBe("failed"); // not carried by that push
	w.landed([w.sha, sha2, sha3]);
	expect((await w.json("status")).unpushed.map((p) => p.sha).sort()).toEqual([w.sha, side].sort());
	expect((await w.json("history")).map((x) => x.publish.push)).toEqual(["pushed", "pushed", "failed"]);
	// the printed retry, run by hand, resolves sha1 for status through other's tracking ref
	other.reject = null;
	w.pushByHand("other");
	expect((await w.json("status")).unpushed.map((p) => p.sha)).toEqual([side]);
	expect((await w.json("history")).at(-1).publish).toMatchObject({ sha: w.sha, push: "pushed", resolvedBy: "refs/remotes/other/main" });
	expect(other.main).toBe(sha3);
});

// publish "merge-request" (auto-merge on unless config says otherwise): a world whose main says so, a remote the branch
// goes to, GitHub through a fake gh, and a kata that lists the issue owning the branch (ab12, its metadata kata.meta) and
// takes comments (kata.comments).
const prWorld = (config = {}, github = {}) => {
	const w = mergeWorld({ config: { check: "scripts/check", publish: "merge-request", autoMerge: true, ...config } });
	w.addRemote("origin");
	const g = w.github(github), kata = { comments: [], parent: null, showFails: false, meta: {} };
	// kata.parent: the issue's parent as `kata show --json` answers for it ({ labels, metadata }), or null for none.
	w.kata = (args) => {
		if (args.join(" ") === "list --limit 0 --json") return answer(0, JSON.stringify([{ short_id: "ab12", title: "Ship it", body: "## Problem\nIt isn't shipped.", labels: [], metadata: { "work.branch": "feat", "work.status": "approved" } }]));
		if (args[0] === "comment") { kata.comments.push(args.slice(1)); return answer(0); }
		if (args[0] === "show" && args[2] === "--json") {
			if (kata.showFails) return answer(1, "", "kata: no daemon");
			if (args[1] === "ab12") return answer(0, JSON.stringify({ issue: { short_id: "ab12", metadata: kata.meta }, links: kata.parent ? [{ type: "parent", from: { short_id: "ab12" }, to: { short_id: "mir1" } }] : [] }));
			if (args[1] === "mir1" && kata.parent) return answer(0, JSON.stringify({ issue: { short_id: "mir1", ...kata.parent } }));
		}
		return answer(2, "", "unexpected");
	};
	return { w, g, kata };
};
// ab12's kept publication plan, as the loop leaves it before the first claim (src/publish/plan.ts).
const freeze = (w, plan) => {
	mkdirSync(join(w.state, "plans"), { recursive: true });
	writeFileSync(join(w.state, "plans/ab12.json"), JSON.stringify({ integration: "issue", base: "main", from: {}, ...plan }));
};

const mirror = { labels: ["source"], metadata: { "source.key": "PROJ-12", "source.url": "https://x/PROJ-12" } };
const plainBody = (sha) => `## Problem\nIt isn't shipped.\n\n---\nkata issue ab12, verified at ${sha}; opened by roundhouse merge.`;

decision('publish "merge-request": an issue planned under a source mirror gets the ticket key in its pull request title and a Source line, and nothing else changes', async () => {
	const { w, g, kata } = prWorld();
	kata.parent = mirror;
	const m = await w.publish(mergeOf(w));
	expect(m.code).toBe(0);
	expect(g.prs.map((p) => [p.title, p.body])).toEqual([["PROJ-12: Ship it", `${plainBody(w.sha)}\nSource: https://x/PROJ-12`]]);
	expect(m.stdout).toStartWith("Opened pull request #100 for feat:");

	// no url: the key alone
	const { w: n, g: gn, kata: kn } = prWorld();
	kn.parent = { ...mirror, metadata: { "source.key": "PROJ-12", "source.url": "" } };
	await n.publish(mergeOf(n));
	expect(gn.prs[0].body).toEndWith("\nSource: PROJ-12");
});

decision('publish "merge-request": no parent, or a parent without the source label, gives the title and body it always did', async () => {
	const { w, g } = prWorld();
	const none = await w.publish(mergeOf(w));
	const { w: p, g: gp, kata } = prWorld();
	kata.parent = { labels: ["acceptance"], metadata: { "source.key": "PROJ-12", "source.url": "https://x/PROJ-12" } };
	const plain = await p.publish(mergeOf(p));
	expect([g.prs[0].title, g.prs[0].body]).toEqual(["ab12: Ship it", plainBody(w.sha)]);
	expect([gp.prs[0].title, gp.prs[0].body]).toEqual(["ab12: Ship it", plainBody(p.sha)]);
	expect([none.stdout, plain.stdout].every((o) => !o.includes("Warning"))).toBe(true);
});

decision("publish \"merge-request\": a title that already starts with the key isn't given it twice", async () => {
	for (const [title, want] of [["PROJ-12: fix it", "PROJ-12: fix it"], ["PROJ-123: other", "PROJ-12: PROJ-123: other"]]) {
		const { w, g, kata } = prWorld();
		kata.parent = mirror;
		const list = w.kata;
		w.kata = (args) => (args.join(" ") === "list --limit 0 --json" ? answer(0, JSON.stringify([{ short_id: "ab12", title, body: "", labels: [], metadata: { "work.branch": "feat", "work.status": "approved" } }])) : list(args));
		expect((await w.publish(mergeOf(w))).code).toBe(0);
		expect(g.prs[0].title).toBe(want);
	}
});

decision('publish "merge-request": a worktree task\'s branch (ROUNDHOUSE_TASK) opens a pull request titled "Task <name>", reading no kata issue', async () => {
	const { w, g, kata } = prWorld();
	w.kata = () => answer(2, "", "unexpected");
	const m = await w.publish(mergeOf(w), { env: { ROUNDHOUSE_TASK: "bump" } });
	expect(m.code).toBe(0);
	expect([g.prs[0].title, g.prs[0].body, g.prs[0].auto]).toEqual(["Task bump", `roundhouse task bump, verified at ${w.sha}; opened by roundhouse merge.`, "merge"]);
	expect(kata.comments).toEqual([]);
});

decision('publish "merge-request": a failed read of the parent opens the pull request with the plain title, exits as a normal publish, and says the key was left out', async () => {
	const { w, g, kata } = prWorld();
	kata.parent = mirror;
	freeze(w, { publish: "merge-request", autoMerge: true }); // its plan is kept, so only the source read fails
	kata.showFails = true;
	const m = await w.publish(mergeOf(w));
	expect(m.code).toBe(0);
	expect([g.prs[0].title, g.prs[0].body]).toEqual(["ab12: Ship it", plainBody(w.sha)]);
	expect(m.stdout).toStartWith("Warning: couldn't read the source of kata issue ab12 (kata: no daemon), so its source key is left out of the pull request's title.\nOpened pull request #100");
	expect(m.stdout).toContain("SUBMITTED:");
});

decision("publish \"merge-request\": a pull request already open for the branch is reused with its title unchanged, and its source isn't read", async () => {
	const { w, g, kata } = prWorld();
	g.prs.push({ number: 7, url: "https://github.com/o/r/pull/7", head: "feat", base: "main", title: "old title", body: "old", state: "OPEN", auto: null });
	kata.parent = mirror;
	freeze(w, { publish: "merge-request", autoMerge: true });
	kata.showFails = true; // would warn if it were read
	const m = await w.publish(mergeOf(w));
	expect(m.code).toBe(0);
	expect(m.stdout).toStartWith("Reusing pull request #7 for feat:");
	expect(m.stdout).not.toContain("Warning");
	expect(g.prs.map((p) => [p.title, p.body])).toEqual([["old title", "old"]]);
	expect(g.calls.some((a) => a[1] === "create" || a[1] === "edit")).toBe(false);
});

decision('publish "merge-request": the branch is pushed and a pull request from the kata issue gets auto-merge with a merge commit on the verified sha; no lock, no check, main untouched; a second run for the branch reuses it', async () => {
	const { w, g, kata } = prWorld(), main = w.refs.get("main"), origin = w.remotes.get("origin");
	const m = await w.publish(mergeOf(w));
	expect(m.code).toBe(0);
	expect([w.checks, w.locks.size, existsSync(lockOf(w)), w.refs.get("main"), origin.main]).toEqual([[], 0, false, main, null]);
	expect(m.pushes.map((p) => [p.cmd, p.env.GIT_TERMINAL_PROMPT])).toEqual([[["git", "-C", w.wt.path, "push", "--quiet", "--force-with-lease=refs/heads/feat:", "origin", `${w.sha}:refs/heads/feat`], "0"]]);
	expect(m.reads.map((p) => p.cmd)).toEqual([["git", "-C", w.wt.path, "ls-remote", "origin", "refs/heads/feat"]]);
	expect(origin.branches.get("feat")).toBe(w.sha);
	const url = "https://github.com/o/r/pull/100";
	expect(g.prs).toEqual([{ number: 100, url, head: "feat", base: "main", title: "ab12: Ship it", body: `## Problem\nIt isn't shipped.\n\n---\nkata issue ab12, verified at ${w.sha}; opened by roundhouse merge.`, state: "OPEN", auto: "merge" }]);
	expect(g.calls.filter((a) => a[1] === "merge")).toEqual([["pr", "merge", "100", "--auto", "--merge", "--match-head-commit", w.sha]]);
	expect(g.calls.at(-1).slice(0, 3)).toEqual(["pr", "view", "100"]); // read back before it reports
	expect(g.calls.some((a) => a.includes("--approve") || a[1] === "review")).toBe(false); // it never approves
	expect(g.envs.every((e) => e.GH_PROMPT_DISABLED === "1")).toBe(true);
	expect(w.pub(w.sha)).toEqual({ sha: w.sha, branch: "feat", at: stamp(w), remote: "origin", base: "main", issue: "ab12", autoMerge: true, push: "submitted", pr: { number: 100, url, head: w.sha } });
	expect(JSON.parse(readFileSync(join(w.state, "plans/ab12.json"), "utf8"))).toMatchObject({ integration: "issue", publish: "merge-request", autoMerge: true, base: "main", from: { integration: "project", publish: "project", autoMerge: "project" } });
	expect(kata.comments).toEqual([["ab12", "-m", `Submitted feat at ${w.sha} as pull request #100 (${url}), auto-merge on with a merge commit: it merges once its checks pass. main is untouched until then.`]]);
	expect(m.stdout).toBe(`Opened pull request #100 for feat: ${url}\nSUBMITTED: ${w.sha} as pull request #100 (${url}), auto-merge on with a merge commit; main is untouched until it merges.\n`);
	expect(m.stdout).not.toContain("Published");

	// rework on the branch: the same pull request, now at the new commit
	const sha2 = w.commit("feat");
	const again = await w.publish(mergeOf(w, sha2));
	expect(again.code).toBe(0);
	expect(again.stdout).toStartWith(`Reusing pull request #100 for feat: ${url}\nSUBMITTED: ${sha2} as pull request #100`);
	expect(g.prs.length).toBe(1);
	expect(g.calls.filter((a) => a[1] === "create").length).toBe(1);
	expect(origin.branches.get("feat")).toBe(sha2);
	expect(g.calls.filter((a) => a[1] === "merge").at(-1)).toEqual(["pr", "merge", "100", "--auto", "--merge", "--match-head-commit", sha2]);
	expect(w.pub(sha2).pr).toEqual({ number: 100, url, head: sha2 });
	expect([w.refs.get("main"), w.checks]).toEqual([main, []]);
});

decision('publish "merge-request": a commit on the remote branch this repository lacks is refused, naming it; the remote keeps it and nothing is opened', async () => {
	const { w, g } = prWorld(), origin = w.remotes.get("origin"), theirs = "a".repeat(40);
	origin.branches.set("feat", theirs);
	const m = await w.publish(mergeOf(w));
	expect([m.code, m.stdout]).toEqual([1, `Stopping: feat on origin holds ${theirs}, a commit this repository doesn't have (pushed by someone else?); no pull request opened, main untouched. Fetch it (git fetch origin feat), fold it into feat, then recheck.\n`]);
	expect([origin.branches.get("feat"), m.pushes, g.calls, w.refs.get("main") === w.sha]).toEqual([theirs, [], [], false]);
});

decision('publish "merge-request": a remote branch that is an earlier version of this work (before a rebase) is pushed over under a lease on that head, and its pull request reused', async () => {
	const { w, g } = prWorld(), origin = w.remotes.get("origin");
	expect((await w.publish(mergeOf(w))).code).toBe(0);
	const before = w.sha;
	w.commit("main"); // main moves; feat is rebased onto it
	const after = w.commit("feat", { parents: [w.refs.get("main")] });
	const m = await w.publish(mergeOf(w, after));
	expect(m.code).toBe(0);
	expect(m.pushes.map((p) => p.cmd.at(-3))).toEqual([`--force-with-lease=refs/heads/feat:${before}`]);
	expect(origin.branches.get("feat")).toBe(after);
	expect(m.stdout).toStartWith("Reusing pull request #100 for feat:");
	expect(g.prs.length).toBe(1);
});

decision('publish "merge-request": a commit pushed to the branch between the read and the push fails the push instead of being overwritten', async () => {
	const { w, g } = prWorld(), origin = w.remotes.get("origin"), theirs = "b".repeat(40);
	origin.onRead = () => origin.branches.set("feat", theirs);
	const m = await w.publish(mergeOf(w));
	expect(m.code).toBe(1);
	expect(m.stdout).toContain("Stopping: couldn't push feat to origin: ");
	expect(m.stdout).toContain("(stale info)");
	expect([origin.branches.get("feat"), g.calls.map((a) => a[1])]).toEqual([theirs, ["list"]]);
});

decision('publish "merge-request" keeps merge\'s refusals: a branch changing .roundhouse/config.json, a stale branch, a dirty worktree and a managed generator open no pull request', async () => {
	const { w, g } = prWorld();
	w.commit("feat", { config: { check: "true", publish: "merge-request" } });
	w.sha = w.refs.get("feat");
	expect((await w.publish(mergeOf(w))).stdout).toBe("Stopping: feat changes .roundhouse/config.json; a human merges that (it sets the gate, notify and lock the loop runs); main untouched.\n");
	const { w: s, g: gs } = prWorld();
	s.commit("main");
	expect((await s.publish(mergeOf(s))).stdout).toBe(`Stopping: main moved past feat (not an ancestor of ${s.sha}). ${rebase("feat")}\n`);
	const { w: d, g: gd } = prWorld();
	d.wt.dirty = "?? x";
	expect((await d.publish(mergeOf(d))).code).toBe(1);
	const { w: n, g: gn } = prWorld();
	expect((await n.publish(mergeOf(n), { env: { ROUNDHOUSE_MANAGED: "1", KATA_AUTHOR: "generator" } })).code).toBe(1);
	for (const [x, gx] of [[w, g], [s, gs], [d, gd], [n, gn]]) expect([gx.calls, x.pushes, x.checks, existsSync(join(x.state, "published"))]).toEqual([[], [], [], false]);
});

decision('publish "merge-request": a rejected push opens nothing, and auto-merge GitHub refuses leaves the pull request open; both exit 1, their intent recorded, nothing submitted', async () => {
	const { w, g } = prWorld();
	w.remotes.get("origin").reject = "protected branch";
	const m = await w.publish(mergeOf(w));
	expect([m.code, m.stdout]).toEqual([1, "Stopping: couldn't push feat to origin: remote: protected branch  ! [remote rejected] main -> main (pre-receive hook declined) error: failed to push some refs to '" + join(w.root, "..") + "/origin.git'; no pull request opened, main untouched.\n"]);
	expect(g.calls.map((a) => a[1])).toEqual(["list"]);

	const { w: a, g: ga } = prWorld({}, { autoMergeAllowed: false });
	const off = await a.publish(mergeOf(a));
	expect(off.code).toBe(1);
	expect(off.stdout).toEndWith("Stopping: couldn't turn on auto-merge for pull request #100 (https://github.com/o/r/pull/100): GraphQL: Auto merge is not allowed for this repository (enablePullRequestAutoMerge); it stays open, main untouched. This pull request's plan is publish \"merge-request\" with auto-merge on, kept since its run started. o/r has auto-merge disabled: roundhouse merge can't leave a pull request to merge once its checks pass (\"autoMerge\": true). Turn on \"Allow auto-merge\" in Settings → General → Pull Requests of o/r. No loop restart is needed: fix that, then reply (or run roundhouse merge again).\n");
	expect(ga.prs.map((p) => [p.state, p.auto])).toEqual([["OPEN", null]]);
	for (const x of [w, a]) expect(x.pub(x.sha)).toEqual({ sha: x.sha, branch: "feat", at: stamp(x), remote: "origin", base: "main", issue: "ab12", autoMerge: true, push: "requesting" });

	const { w: l } = prWorld({}, { fail: { "pr list": "gh: To get started with GitHub CLI, please run:  gh auth login", "auth status": "You are not logged into any GitHub hosts." } });
	const out = await l.publish(mergeOf(l));
	expect([out.code, out.stdout]).toEqual([1, "Stopping: gh pr list failed: gh: To get started with GitHub CLI, please run:  gh auth login; nothing pushed, main untouched. This pull request's plan is publish \"merge-request\" with auto-merge on, kept since its run started. gh isn't signed in to GitHub: roundhouse merge can't open pull requests. Run gh auth login. No loop restart is needed: fix that, then reply (or run roundhouse merge again).\n"]);
	expect(out.pushes).toEqual([]);
});

decision("main's .roundhouse/config.json with a retired publish value, publishMethod, an unknown integration or merge-request without push is refused before anything is pushed, recorded or planned", async () => {
	for (const [config, why] of [
		[{ publish: "pr", autoMerge: undefined }, 'publish "pr" is no longer a value: use "merge-request" (a merge request now waits for a person to merge it; add "autoMerge": true to have it merge once its checks pass). roundhouse config can\'t repair this file: it validates the whole file, so it refuses each change while a retired value remains. Edit .roundhouse/config.json by hand (change "publish": "pr" to "merge-request", in one edit), commit it to main, then start the loop again; or move it aside, run roundhouse init to write a new one and copy back the settings you keep'],
		[{ publish: "local" }, 'publish "local" is no longer a value: use "merge". roundhouse config can\'t repair this file: it validates the whole file, so it refuses each change while a retired value remains. Edit .roundhouse/config.json by hand (change "publish": "local" to "merge", in one edit), commit it to main, then start the loop again; or move it aside, run roundhouse init to write a new one and copy back the settings you keep'],
		[{ publishMethod: "merge" }, "publishMethod is no longer a setting (a merge request always merges with a merge commit, so main keeps the verified sha: remove it). roundhouse config can't repair this file: it validates the whole file, so it refuses each change while a retired value remains. Edit .roundhouse/config.json by hand (delete \"publishMethod\", in one edit), commit it to main, then start the loop again; or move it aside, run roundhouse init to write a new one and copy back the settings you keep"],
		[{ publish: "pr", publishMethod: "merge" }, "publishMethod is no longer a setting (a merge request always merges with a merge commit, so main keeps the verified sha: remove it); publish \"pr\" is no longer a value: use \"merge-request\" (a merge request now waits for a person to merge it; add \"autoMerge\": true to have it merge once its checks pass). roundhouse config can't repair this file: it validates the whole file, so it refuses each change while a retired value remains. Edit .roundhouse/config.json by hand (delete \"publishMethod\" and change \"publish\": \"pr\" to \"merge-request\", in one edit), commit it to main, then start the loop again; or move it aside, run roundhouse init to write a new one and copy back the settings you keep"],
		[{ publish: "github" }, 'publish must be "merge" or "merge-request", got "github"'],
		[{ integration: "individual" }, 'integration must be "issue" or "epic", got "individual"'],
		[{ autoMerge: "yes" }, 'autoMerge must be true or false, got "yes"'],
		[{ push: false }, 'publish "merge-request" pushes the branch: it needs push true'],
	]) {
		const { w, g } = prWorld(config);
		const m = await w.publish(mergeOf(w));
		expect([m.code, m.stdout]).toEqual([1, `Stopping: main's .roundhouse/config.json: ${why}; main untouched.\n`]);
		expect([g.calls, w.pushes, w.checks, existsSync(join(w.state, "published")), existsSync(join(w.state, "plans"))]).toEqual([[], [], [], false, false]);
	}
});

decision('publish "merge-request" with autoMerge false: the request is opened and left for a person; GitHub is never asked to merge it, and the record and comment say so', async () => {
	const { w, g, kata } = prWorld({ autoMerge: false });
	const m = await w.publish(mergeOf(w));
	const url = "https://github.com/o/r/pull/100";
	expect(m.code).toBe(0);
	expect(g.calls.map((a) => a.slice(0, 2).join(" "))).toEqual(["pr list", "pr create", "pr view"]);
	expect(g.prs.map((p) => [p.state, p.auto])).toEqual([["OPEN", null]]);
	expect(w.pub(w.sha)).toMatchObject({ push: "submitted", autoMerge: false, base: "main", pr: { number: 100, url, head: w.sha } });
	expect(kata.comments).toEqual([["ab12", "-m", `Submitted feat at ${w.sha} as pull request #100 (${url}), auto-merge off: it waits for a person to approve and merge it. main is untouched until then.`]]);
	expect(m.stdout).toEndWith(`SUBMITTED: ${w.sha} as pull request #100 (${url}), auto-merge off; main is untouched until it merges.\n`);
	expect(w.refs.get("main")).not.toBe(w.sha);
});

// autoMerge false over a request that already exists: a request set to merge by itself (or one whose state gh doesn't
// print) gets no push, and nothing is reported as left for review.
const manualFix = (n) => `roundhouse never turns another person's auto-merge off: turn it off on #${n} (gh pr merge ${n} --disable-auto) to keep it for review, or close #${n} so roundhouse opens a new request, then run roundhouse merge again.`;
const manualWorld = (auto) => {
	const r = prWorld({ autoMerge: false });
	r.g.prs.push({ number: 7, url: "https://github.com/o/r/pull/7", head: "feat", base: "main", title: "t", body: "b", state: "OPEN", auto, autoBy: "alice" });
	return r;
};

decision('publish "merge-request" with autoMerge false: an existing request with auto-merge on, or whose auto-merge state is unknown, is refused before the push; nothing is turned off, merged or reported submitted', async () => {
	for (const [auto, why] of [
		["squash", "has auto-merge on (squash, turned on by alice): a push to it could merge without the review this publication asks for"],
		[undefined, "doesn't say whether auto-merge is on (gh printed no autoMergeRequest), so roundhouse can't tell it would wait for review"],
	]) {
		const { w, g, kata } = manualWorld(auto), main = w.refs.get("main");
		const m = await w.publish(mergeOf(w));
		expect([m.code, m.stdout]).toEqual([1, `Stopping: pull request #7 (https://github.com/o/r/pull/7) ${why}; nothing pushed, main untouched. ${manualFix(7)}\n`]);
		expect([m.pushes, w.remotes.get("origin").branches.has("feat"), g.calls.map((a) => a[1])]).toEqual([[], false, ["list"]]);
		expect(g.prs.map((p) => [p.state, p.auto])).toEqual([["OPEN", auto]]);
		expect([w.pub(w.sha).push, kata.comments, w.refs.get("main")]).toEqual(["requesting", [], main]);
	}
});

decision('publish "merge-request" with autoMerge false: an existing request with auto-merge off is reused, read back and submitted; GitHub is never asked to merge it', async () => {
	const { w, g } = manualWorld(null);
	const m = await w.publish(mergeOf(w));
	expect(m.code).toBe(0);
	expect(m.stdout).toStartWith("Reusing pull request #7 for feat:");
	expect(m.stdout).toEndWith("auto-merge off; main is untouched until it merges.\n");
	expect(g.calls.map((a) => a[1])).toEqual(["list", "view"]);
	expect(w.pub(w.sha)).toMatchObject({ push: "submitted", autoMerge: false, pr: { number: 7, head: w.sha } });
});

decision('publish "merge-request" with autoMerge false: a fork\'s auto-merging request from a branch of the same name is left alone and this repository\'s own request is opened', async () => {
	const { w, g } = prWorld({ autoMerge: false });
	g.prs.push({ number: 7, url: "https://github.com/o/r/pull/7", head: "feat", base: "main", title: "fork", body: "", state: "OPEN", auto: "merge", cross: true });
	const m = await w.publish(mergeOf(w));
	expect(m.code).toBe(0);
	expect(m.stdout).toStartWith("Opened pull request #101 for feat:");
	expect(g.prs.map((p) => [p.number, p.auto, Boolean(p.cross)])).toEqual([[7, "merge", true], [101, null, false]]);
	expect(g.calls.some((a) => a[1] === "merge" || (a[1] === "view" && a[2] === "7"))).toBe(false);
	expect(w.pub(w.sha).pr.number).toBe(101);
});

// A push moves the head of every request from this repository's branch, not only the one into the plan's base.
const release = (auto, extra = {}) => ({ number: 9, url: "https://github.com/o/r/pull/9", head: "feat", base: "release", title: "r", body: "", state: "OPEN", auto, autoBy: "carol", ...extra });
const releaseWhy = `Stopping: pull request #9 (https://github.com/o/r/pull/9) into release has auto-merge on (merge, turned on by carol): a push to it could merge without the review this publication asks for; nothing pushed, main untouched. ${manualFix(9)}\n`;

decision('publish "merge-request" with autoMerge false: an auto-merging request from the same branch into another base is refused before the push, alone, beside a safe request into the plan\'s base, and beside a fork\'s', async () => {
	for (const others of [[], [{ number: 7, url: "https://github.com/o/r/pull/7", head: "feat", base: "main", state: "OPEN", auto: null }], [{ number: 8, url: "https://github.com/o/r/pull/8", head: "feat", base: "main", state: "OPEN", auto: "merge", cross: true }]]) {
		const { w, g, kata } = prWorld({ autoMerge: false }), main = w.refs.get("main");
		g.prs.push(...others, release("merge"));
		const m = await w.publish(mergeOf(w));
		expect([m.code, m.stdout]).toEqual([1, releaseWhy]);
		expect(g.calls).toEqual([["pr", "list", "--head", "feat", "--state", "open", "--limit", "100", "--json", "number,url,headRefName,baseRefName,isCrossRepository,autoMergeRequest"]]);
		expect([m.pushes, w.remotes.get("origin").branches.has("feat"), g.prs.map((p) => p.auto)]).toEqual([[], false, [...others.map((p) => p.auto), "merge"]]);
		expect([w.pub(w.sha).push, kata.comments, w.refs.get("main")]).toEqual(["requesting", [], main]);
	}
});

// gh pr list answers at most its --limit and says nothing of the rest: a full page can't show that no unsafe request is beyond it.
const safeOnes = (n) => Array.from({ length: n }, (_, i) => ({ number: 200 + i, url: `https://github.com/o/r/pull/${200 + i}`, head: "feat", base: `b${i}`, state: "OPEN", auto: null }));
const fullPage = (n) => `Stopping: gh pr list returned ${n} open pull requests from feat, as many as roundhouse asks for, so it can't tell none of the rest is set to merge by itself; nothing pushed, main untouched. Close the pull requests from feat that you don't need, then run roundhouse merge again.\n`;

decision('publish "merge-request" with autoMerge false: a request list below gh\'s cap still authorizes the push; a full page, even of safe requests with an unsafe one beyond it, is refused before the push', async () => {
	const below = prWorld({ autoMerge: false });
	below.g.prs.push(...safeOnes(99));
	const ok = await below.w.publish(mergeOf(below.w));
	expect([ok.code, ok.stdout]).toEqual([0, expect.stringContaining("Opened pull request #199 for feat:")]);
	expect(below.g.calls[0].slice(6, 8)).toEqual(["--limit", "100"]);

	for (const [safe, unseen] of [[100, 0], [100, 1]]) {
		const { w, g, kata } = prWorld({ autoMerge: false }), main = w.refs.get("main");
		g.prs.push(...safeOnes(safe), ...(unseen ? [{ ...release("merge"), number: 999 }] : []));
		const m = await w.publish(mergeOf(w));
		expect([m.code, m.stdout]).toEqual([1, fullPage(100)]);
		expect([m.pushes, w.remotes.get("origin").branches.has("feat"), g.calls.map((a) => a[1])]).toEqual([[], false, ["list"]]);
		expect([w.pub(w.sha).push, kata.comments, w.refs.get("main")]).toEqual(["requesting", [], main]);
	}
});

decision('publish "merge-request" with autoMerge false: a request into another base whose auto-merge state gh doesn\'t print is refused too; one with auto-merge off is pushed but never reused', async () => {
	const u = prWorld({ autoMerge: false });
	u.g.prs.push(release(undefined));
	const m = await u.w.publish(mergeOf(u.w));
	expect([m.code, m.pushes, m.stdout]).toEqual([1, [], `Stopping: pull request #9 (https://github.com/o/r/pull/9) into release doesn't say whether auto-merge is on (gh printed no autoMergeRequest), so roundhouse can't tell it would wait for review; nothing pushed, main untouched. ${manualFix(9)}\n`]);
	for (const intended of [false, true]) {
		const { w, g } = intended ? manualWorld(null) : prWorld({ autoMerge: false });
		g.prs.push(release(null));
		const s = await w.publish(mergeOf(w));
		expect(s.code).toBe(0);
		expect(s.stdout).toStartWith(intended ? "Reusing pull request #7 for feat:" : "Opened pull request #101 for feat:");
		expect(w.pub(w.sha)).toMatchObject({ push: "submitted", base: "main", pr: { number: intended ? 7 : 101, head: w.sha } });
		expect(g.calls.some((a) => a[1] === "merge" || a[2] === "9")).toBe(false);
		expect(g.prs.find((p) => p.number === 9)).toMatchObject({ base: "release", auto: null, state: "OPEN" });
	}
});

decision('publish "merge-request": a request read back retargeted, moved off the verified commit, from a fork, closed, or (autoMerge false) turned to auto-merge after the push is reported, never recorded as submitted', async () => {
	for (const [autoMerge, change, why] of [
		[false, (p) => { p.base = "release"; }, "targets release, not main"],
		[true, (p) => { p.base = "release"; }, "targets release, not main"],
		[false, (p) => { p.oid = "c".repeat(40); }, `has head ${"c".repeat(40)}, not the verified SHA`],
		[true, (p) => { p.oid = "c".repeat(40); }, `has head ${"c".repeat(40)}, not the verified SHA`],
		[false, (p) => { p.head = "other"; }, "is from other, not feat"],
		[false, (p) => { p.cross = true; }, "isn't from this repository"],
		[false, (p) => { p.state = "CLOSED"; }, "is closed, not open"],
		[false, (p) => { p.auto = "merge"; p.autoBy = "bob"; }, "has auto-merge on (merge, turned on by bob): a push to it could merge without the review this publication asks for"],
	]) {
		const { w, g, kata } = prWorld({ autoMerge }, { on: { "pr view": () => change(g.prs[0]) } });
		const m = await w.publish(mergeOf(w));
		const fix = autoMerge || !why.startsWith("has auto-merge") ? "Check the request, then run roundhouse merge again." : manualFix(100);
		expect([m.code, m.stdout.split("\n").at(-2)]).toEqual([1, `Stopping: pull request #100 (https://github.com/o/r/pull/100) ${why.replace("SHA", w.sha)}; feat was pushed to origin at ${w.sha}, but nothing is recorded as submitted and main is untouched. ${fix}`]);
		expect([w.pub(w.sha).push, kata.comments, m.stdout.includes("SUBMITTED")]).toEqual(["requesting", [], false]);
		expect(g.calls.filter((a) => a[1] === "merge").length).toBe(autoMerge ? 1 : 0);
	}
});

decision('publish "merge-request": a submission interrupted after the request was opened is recovered by a rerun, which reuses that request and records it submitted', async () => {
	for (const autoMerge of [false, true]) {
		const { w, g } = prWorld({ autoMerge }, { fail: { "pr view": "gh: connection reset" } });
		const first = await w.publish(mergeOf(w));
		expect([first.code, w.pub(w.sha).push, g.prs.length]).toEqual([1, "requesting", 1]);
		expect(first.stdout).toContain("couldn't be read back (gh pr view: gh: connection reset)");
		delete g.fail["pr view"];
		const again = await w.publish(mergeOf(w));
		expect(again.code).toBe(0);
		expect(again.stdout).toStartWith("Reusing pull request #100 for feat:");
		expect([g.prs.length, g.prs[0].auto, w.pub(w.sha).push]).toEqual([1, autoMerge ? "merge" : null, "submitted"]);
	}
});

decision("an issue's own choice wins over the project's default, and its kept plan wins over both once made: a default changed after the plan redirects nothing", async () => {
	// project merges; the issue (via its parent) asks for a merge request without auto-merge
	const { w, g, kata } = prWorld({ publish: "merge", autoMerge: true });
	kata.parent = { labels: [], metadata: { "publication.publish": "merge-request", "publication.autoMerge": "false" } };
	const m = await w.publish(mergeOf(w));
	expect(m.code).toBe(0);
	expect([w.checks, g.calls.map((a) => a[1])]).toEqual([[], ["list", "create", "view"]]);
	expect(JSON.parse(readFileSync(join(w.state, "plans/ab12.json"), "utf8"))).toMatchObject({ publish: "merge-request", autoMerge: false, from: { integration: "project", publish: "mir1", autoMerge: "mir1" } });

	// a plan kept before the defaults changed: main now says merge request with auto-merge, the issue chooses nothing
	const { w: k, g: gk, kata: kk } = prWorld({ autoMerge: true });
	freeze(k, { publish: "merge-request", autoMerge: false });
	kk.showFails = true; // a kept plan reads no choices
	expect((await k.publish(mergeOf(k))).code).toBe(0);
	expect(gk.calls.some((a) => a[1] === "merge")).toBe(false);
	// and one kept as merge publishes to main through the check, though main's default is now a merge request
	const { w: d, g: gd } = prWorld();
	freeze(d, { publish: "merge", autoMerge: false });
	const direct = await d.publish(mergeOf(d));
	expect([direct.code, d.refs.get("main"), d.checks.length, gd.calls]).toEqual([0, d.sha, 1, []]);
});

decision("a gh failure for an issue's own merge-request choice in a merge project names that plan and what gh and the repo actually say, never doctor (which checks only the project's default)", async () => {
	const { w, g, kata } = prWorld({ publish: "merge", autoMerge: false }, { autoMergeAllowed: false });
	kata.meta = { "publication.publish": "merge-request", "publication.autoMerge": "true" };
	const m = await w.publish(mergeOf(w));
	expect(m.code).toBe(1);
	expect(m.stdout).toEndWith("it stays open, main untouched. This pull request's plan is publish \"merge-request\" with auto-merge on (set by ab12's publication.publish and ab12's publication.autoMerge), kept since its run started. o/r has auto-merge disabled: roundhouse merge can't leave a pull request to merge once its checks pass (\"autoMerge\": true). Turn on \"Allow auto-merge\" in Settings → General → Pull Requests of o/r. No loop restart is needed: fix that, then reply (or run roundhouse merge again).\n");
	expect(m.stdout).not.toContain("doctor");
	expect(g.calls.map((a) => a.slice(0, 2).join(" "))).toEqual(["pr list", "pr create", "pr merge", "auth status", "repo view", "api repos/o/r/rules/branches/main", "api repos/o/r/branches/main/protection/required_pull_request_reviews"]);

	// gh and the repo fine: the message says so rather than sending anyone to fix a setup that works
	const { w: o, g: go, kata: ko } = prWorld({ publish: "merge" }, { fail: { "pr list": "HTTP 502: Bad Gateway" } });
	ko.meta = { "publication.publish": "merge-request" };
	const bad = await o.publish(mergeOf(o));
	expect(bad.stdout).toBe("Stopping: gh pr list failed: HTTP 502: Bad Gateway; nothing pushed, main untouched. This pull request's plan is publish \"merge-request\" with auto-merge on (set by ab12's publication.publish), kept since its run started; gh is signed in and the repository allows what it needs, so the failure is gh's message above.\n");
	expect([o.pushes, go.calls.some((a) => a[1] === "merge")]).toEqual([[], false]);
});

decision("a valid local-only project (merge, push false) publishes to main without asking gh anything", async () => {
	const { w, g } = prWorld({ publish: "merge", autoMerge: false, push: false });
	const m = await w.publish(mergeOf(w));
	expect([m.code, w.refs.get("main"), w.checks.length, w.pushes, g.calls]).toEqual([0, w.sha, 1, [], []]);
});

decision("a plan that can't be made is refused before anything is pushed: an unsupported issue choice, choices kata can't read, or kata unreadable", async () => {
	const { w, g, kata } = prWorld({ publish: "merge" });
	kata.meta = { "publication.integration": "individual" };
	const epic = await w.publish(mergeOf(w));
	expect([epic.code, epic.stdout]).toEqual([1, 'Stopping: ab12\'s publication plan: integration must be "issue" or "epic", got "individual" (with ab12\'s publication.integration); main untouched.\n']);
	expect([w.checks, w.pushes, g.calls, w.refs.get("main") === w.sha, existsSync(join(w.state, "plans"))]).toEqual([[], [], [], false, false]);

	kata.meta = {};
	kata.showFails = true;
	expect((await w.publish(mergeOf(w))).stdout).toBe("Stopping: can't read the publication choices of ab12 and its parents: kata: no daemon; main untouched.\n");
	w.kata = () => answer(7, "", "kata: daemon unavailable");
	expect((await w.publish(mergeOf(w))).stdout).toBe("Stopping: can't read kata to find the publication plan of the issue that owns feat: kata: daemon unavailable; main untouched.\n");
	expect([w.checks, w.pushes, g.calls]).toEqual([[], [], []]);
});

decision("a merge that stopped after the push and the request but before recording it, run again, finds that request: one request, recorded once", async () => {
	// the first run dies between gh pr create and the record (auto-merge refused stands in for the crash)
	const { w, g } = prWorld({}, { fail: { "pr merge": "connection reset" } });
	expect((await w.publish(mergeOf(w))).code).toBe(1);
	expect([g.prs.length, w.pub(w.sha).push]).toEqual([1, "requesting"]);
	delete g.fail["pr merge"];
	const again = await w.publish(mergeOf(w));
	expect(again.code).toBe(0);
	expect(again.stdout).toStartWith("Reusing pull request #100 for feat:");
	expect([g.prs.length, g.calls.filter((a) => a[1] === "create").length, w.pub(w.sha).push, w.pub(w.sha).pr.number]).toEqual([1, 1, "submitted", 100]);
});

decision("an unrelated request is never adopted: a fork's branch of the same name, or one into another base, gets a request of its own", async () => {
	const { w, g } = prWorld();
	g.prs.push({ number: 7, url: "https://github.com/o/r/pull/7", head: "feat", base: "main", state: "OPEN", auto: null, cross: true });
	g.prs.push({ number: 8, url: "https://github.com/o/r/pull/8", head: "feat", base: "release", state: "OPEN", auto: null });
	const m = await w.publish(mergeOf(w));
	expect(m.code).toBe(0);
	expect(m.stdout).toStartWith("Opened pull request #102 for feat:");
	expect(w.pub(w.sha).pr.number).toBe(102);
	expect(g.prs.filter((p) => p.auto).map((p) => p.number)).toEqual([102]);
});

// A Run's publication: an evaluator of a Run publishes only while its Run is active and its issue is still under the
// parent the Run was dispatched for, whatever the issue's plan integrates into.
const UUID = (n) => `77fdc120-e19b-414d-875d-2bf2018a07${String(n).padStart(2, "0")}`;

// main's config; outer parent E (outerMeta) over P1 and P2; c1 under P1, its branch feat (w.sha) approved. An epic Run r1
// dispatched for P1 reserves c1. evaluator(id, n) writes that issue's evaluator run record under r1 and returns its env.
const runWorld = ({ config = {}, outerMeta = {}, github = null } = {}) => {
	const w = mergeWorld({ config: { check: "scripts/check", ...config } });
	w.addRemote("origin");
	const g = github ? w.github(github) : null;
	const issues = {
		E: { meta: outerMeta, parent: null },
		P1: { meta: {}, parent: "E" },
		P2: { meta: {}, parent: "E" },
		c1: { meta: { "work.branch": "feat", "work.status": "approved" }, parent: "P1" },
	};
	const row = (id) => ({ short_id: id, uid: `uid-${id}`, title: issues[id].title ?? `Issue ${id}`, body: issues[id].body ?? "", labels: issues[id].labels ?? [], status: issues[id].status ?? "open", metadata: issues[id].meta });
	w.kata = (args) => {
		if (args.join(" ") === "list --limit 0 --json") return answer(0, JSON.stringify(Object.keys(issues).map(row)));
		if (args[0] === "comment") return answer(0);
		const id = args[1];
		if (args[0] === "show" && args[2] === "--json" && issues[id]) {
			const links = issues[id].parent ? [{ type: "parent", from: { short_id: id }, to: { short_id: issues[id].parent } }] : [];
			return answer(0, JSON.stringify({ issue: row(id), links, children: Object.keys(issues).filter((k) => issues[k].parent === id).map(row) }));
		}
		return answer(2, "", `unexpected kata ${args.join(" ")}`);
	};
	const scopes = join(w.state, "scopes");
	mkdirSync(scopes, { recursive: true });
	w.scopes = scopes;
	w.reserve = (id) => writeFileSync(join(scopes, `${id}.json`), JSON.stringify({ id: "r1", kind: "member", issue: id, of: "P1" }));
	writeFileSync(join(scopes, "P1.json"), JSON.stringify({ id: "r1", kind: "epic", issue: "P1", models: { generator: null, evaluator: null }, plan: {}, workers: 2, at: 0 }));
	w.reserve("c1");
	w.evaluator = (id, n = 1, scope = "r1") => {
		mkdirSync(join(w.state, "runs"), { recursive: true });
		writeFileSync(join(w.state, "runs", `${UUID(n)}.json`), JSON.stringify({ runId: UUID(n), session: `${id}-${UUID(n)}`, state: "running", role: "evaluator", id, ...(scope ? { scope } : {}) }));
		return { env: { ROUNDHOUSE_MANAGED: "1", KATA_AUTHOR: "evaluator", ROUNDHOUSE_SESSION: `${id}-${UUID(n)}` } };
	};
	// another issue under parent, its branch one commit past main in a worktree of its own
	w.sibling = (id, branch, parent = "P1") => {
		w.refs.set(branch, w.refs.get("main"));
		const wt = w.worktree(join(w.root, "..", `wt-${branch}`), branch);
		const sha = w.commit(branch);
		issues[id] = { meta: { "work.branch": branch, "work.status": "approved" }, parent };
		return { sha, wt };
	};
	return { w, g, issues };
};
const left = (w, id = "c1", branch = "feat", sha = w.sha, target = "main") => `${id} has left Run r1 of P1: it is no longer under P1, so publishing it would land work outside the Run; nothing published; ${target} untouched and ${branch} kept at ${sha}. To reconcile, move ${id} back under P1 and merge again, or, to publish it outside the Run, merge ${branch} by hand from your own shell (roundhouse merge ${branch} --verified ${sha}).`;

decision("issue integration + merge: a Run's issue still under its parent publishes; one moved out during its check is refused before main moves, its branch kept", async () => {
	const { w, issues } = runWorld(), main = w.refs.get("main");
	w.onCheck = (c) => { issues.c1.parent = "E"; c.exit(0); }; // still under the outer E, no longer under P1
	const m = await w.publish(["feat", "--verified", w.sha], w.evaluator("c1"));
	expect([m.code, m.stdout]).toEqual([1, `Stopping: ${left(w)}\n`]);
	expect([w.refs.get("main"), w.refs.get("feat"), w.pushes, w.checks.length, existsSync(join(w.state, "published", `${w.sha}.json`))]).toEqual([main, w.sha, [], 1, false]);
	// moved out before the merge: refused before it waits for the lock, nothing checked
	const early = await w.publish(["feat", "--verified", w.sha], w.evaluator("c1"));
	expect([early.code, early.stdout, w.checks.length]).toEqual([1, `Stopping: ${left(w)}\n`, 1]);
	// moved back: it publishes
	issues.c1.parent = "P1";
	w.onCheck = (c) => c.exit(0);
	const ok = await w.publish(["feat", "--verified", w.sha], w.evaluator("c1"));
	expect([ok.code, w.refs.get("main"), w.pub(w.sha).push]).toEqual([0, w.sha, "pushed"]);
});

decision("continuous publishing is unchanged: an evaluator no Run holds publishes wherever its issue sits", async () => {
	const { w, issues } = runWorld();
	issues.c1.parent = null;
	const m = await w.publish(["feat", "--verified", w.sha], w.evaluator("c1", 1, null));
	expect([m.code, w.refs.get("main")]).toEqual([0, w.sha]);
});

decision("issue integration + merge-request: a Run's issue moved out during the remote preflight pushes nothing and opens no request; in place, it is submitted", async () => {
	const { w, g, issues } = runWorld({ config: { publish: "merge-request" }, github: {} }), main = w.refs.get("main");
	w.remotes.get("origin").onRead = () => { issues.c1.parent = "P2"; };
	const m = await w.publish(["feat", "--verified", w.sha], w.evaluator("c1"));
	expect([m.code, m.stdout]).toEqual([1, `Stopping: ${left(w)}\n`]);
	expect([w.remotes.get("origin").branches.has("feat"), w.pushes, g.prs, w.refs.get("main")]).toEqual([false, [], [], main]);
	issues.c1.parent = "P1";
	w.remotes.get("origin").onRead = null;
	const ok = await w.publish(["feat", "--verified", w.sha], w.evaluator("c1"));
	expect([ok.code, w.remotes.get("origin").branches.get("feat"), g.prs.length, w.pub(w.sha).push]).toEqual([0, w.sha, 1, "submitted"]);
});

decision("epic integration, a Run of a nested parent: moved to a sibling subtree of the same outer epic during the check, it stays in the epic but leaves the Run, so nothing integrates", async () => {
	const { w, issues } = runWorld({ outerMeta: { "publication.integration": "epic" } }), main = w.refs.get("main");
	w.onCheck = (c) => { issues.c1.parent = "P2"; c.exit(0); };
	const m = await w.publish(["feat", "--verified", w.sha], w.evaluator("c1"));
	expect([m.code, m.stdout]).toEqual([1, `Stopping: ${left(w, "c1", "feat", w.sha, "epic/E")}\n`]);
	expect([w.refs.get("epic/E"), w.refs.get("main"), w.refs.get("feat"), existsSync(join(w.state, "integrated", `${w.sha}.json`))]).toEqual([main, main, w.sha, false]);
	// back under P1: it integrates into the outer epic's branch
	issues.c1.parent = "P1";
	w.onCheck = (c) => c.exit(0);
	const ok = await w.publish(["feat", "--verified", w.sha], w.evaluator("c1"));
	expect([ok.code, w.refs.get("epic/E"), w.integ(w.sha).push]).toEqual([0, w.sha, "integrated"]);
});

decision("a Run that is gone, a reservation the Run gave back, or kata unreadable during the check refuses: nothing published, the branch kept", async () => {
	const keep = (w) => `nothing published; main untouched and feat kept at ${w.sha}`;
	const byHand = (w) => `to publish it outside the Run, merge feat by hand from your own shell (roundhouse merge feat --verified ${w.sha})`;
	{
		const { w } = runWorld(), main = w.refs.get("main");
		rmSync(w.scopes, { recursive: true });
		const m = await w.publish(["feat", "--verified", w.sha], w.evaluator("c1"));
		expect([m.code, m.stdout, w.refs.get("main"), w.checks.length]).toEqual([1, `Stopping: c1's Run r1 is no longer active, so nothing says c1 is still in it; ${keep(w)}. To reconcile, ${byHand(w)}.\n`, main, 0]);
	}
	{
		const { w } = runWorld(), main = w.refs.get("main");
		w.onCheck = (c) => { rmSync(join(w.scopes, "c1.json")); c.exit(0); };
		const m = await w.publish(["feat", "--verified", w.sha], w.evaluator("c1"));
		expect([m.code, m.stdout, w.refs.get("main")]).toEqual([1, `Stopping: c1 has left Run r1 of P1: the Run no longer reserves it; ${keep(w)}. To reconcile, move c1 back under P1 and merge again, or, ${byHand(w)}.\n`, main]);
	}
	{
		const { w } = runWorld(), main = w.refs.get("main");
		w.onCheck = (c) => { const kata = w.kata; w.kata = (a) => (a[0] === "show" ? answer(1, "", "kata: database is locked") : kata(a)); c.exit(0); };
		const m = await w.publish(["feat", "--verified", w.sha], w.evaluator("c1"));
		expect([m.code, m.stdout, w.refs.get("main"), w.refs.get("feat")]).toEqual([1, `Stopping: can't read c1's parents to check it is still under P1, the parent its Run r1 was dispatched for: kata: database is locked; ${keep(w)}. Merge again once kata answers.\n`, main, w.sha]);
	}
});

decision("a train: of two of a Run's merges stacked behind another, the one moved out during the stacked check is refused alone; the other lands on its own check", async () => {
	const { w, issues } = runWorld({ config: { push: false } }), main = w.refs.get("main");
	const two = w.sibling("c2", "feat2");
	w.reserve("c2");
	const other = w.sibling("x1", "other", null); // no Run: holds the lock first
	w.onCheck = () => {};
	const m0 = w.merge(["other", "--verified", other.sha]);
	await w.until("the first check", () => w.checks.length === 1);
	const m1 = w.merge(["feat", "--verified", w.sha], w.evaluator("c1", 1));
	const m2 = w.merge(["feat2", "--verified", two.sha], w.evaluator("c2", 2));
	await w.until("both to wait", () => m1.stdout.includes("Waiting up to") && m2.stdout.includes("Waiting up to"));
	w.onCheck = (c) => { issues.c2.parent = null; w.onCheck = (d) => d.exit(0); c.exit(0); };
	w.checks[0].exit(0);
	for (const m of [m0, m1, m2]) await w.ended(m);
	const tip = w.refs.get("main");
	expect([m0.code, m1.code, m2.code, w.checks.length]).toEqual([0, 0, 1, 3]); // other, the stack, feat alone
	expect(m2.stdout).toContain(`Stopping: ${left(w, "c2", "feat2", two.sha)}`);
	expect([w.carries(tip, other.sha), w.carries(tip, w.sha), w.carries(tip, two.sha), w.refs.get("feat2"), tip !== main]).toEqual([true, true, false, two.sha, true]);
});

// Verification at publication: c1's criteria k1 and k2, and the records a pass of candidate by c1's evaluator run (UUID(1))
// leaves (test/support/verification-fixture.js). The manifest is read again before the lock, under it, just before the
// target moves and just before a merge-request push: a change at any of those points publishes nothing.
const verifiedWorld = (opts) => {
	const r = runWorld(opts), { w, issues } = r;
	issues.k1 = { meta: {}, parent: "c1", labels: ["acceptance"], title: "A valid link signs in" };
	issues.k2 = { meta: {}, parent: "c1", labels: ["acceptance"], title: "A link can't be reused" };
	issues.c1.meta["work.run"] = UUID(1);
	const rec = passRecords(JSON.parse(w.kata(["show", "c1", "--json"]).out), { candidate: w.sha, attempt: UUID(1) });
	Object.assign(issues.c1.meta, rec.issue);
	for (const [id, m] of Object.entries(rec.children)) Object.assign(issues[id].meta, m);
	return r;
};
const stale = (w, why, target = "main") => `Stopping: c1's verification doesn't hold for ${w.sha}: ${why}; nothing published; ${target} untouched and feat kept at ${w.sha}. Verify it again and hand off a new pass.\n`;

decision("verification, local merge: a manifest that still holds publishes; an edited criterion, another attempt holding the issue or a criterion added since is refused before any check", async () => {
	const { w, issues } = verifiedWorld(), main = w.refs.get("main");
	issues.k2.title = "A link can be used twice";
	const edited = await w.publish(["feat", "--verified", w.sha], w.evaluator("c1"));
	expect([edited.code, edited.stdout]).toEqual([1, stale(w, "criterion k2's round 1 can't support a pass: it reviewed an earlier version of the criterion")]);
	issues.k2.title = "A link can't be reused";
	issues.c1.meta["work.run"] = UUID(2);
	const other = await w.publish(["feat", "--verified", w.sha], w.evaluator("c1"));
	expect(other.stdout).toBe(stale(w, `the pass was recorded by attempt ${UUID(1)}, but ${UUID(2)} holds the issue now`));
	issues.c1.meta["work.run"] = UUID(1);
	issues.k3 = { meta: {}, parent: "c1", labels: ["acceptance"], title: "Links expire" };
	const added = await w.publish(["feat", "--verified", w.sha], w.evaluator("c1"));
	expect(added.stdout).toBe(stale(w, `criterion k3 has no finding: record one for ${w.sha.slice(0, 12)} before passing`));
	expect([w.checks.length, w.refs.get("main")]).toEqual([0, main]);
	delete issues.k3;
	const ok = await w.publish(["feat", "--verified", w.sha], w.evaluator("c1"));
	expect([ok.code, w.refs.get("main"), w.pub(w.sha).push]).toEqual([0, w.sha, "pushed"]);
});

decision("verification, local merge: requirements changed or the approval withdrawn during the check publishes nothing, the branch kept", async () => {
	const { w, issues } = verifiedWorld(), main = w.refs.get("main");
	w.onCheck = (c) => { issues.c1.body = "Links must also expire."; c.exit(0); };
	const m = await w.publish(["feat", "--verified", w.sha], w.evaluator("c1"));
	expect([m.code, m.stdout]).toEqual([1, stale(w, "criterion k1's round 1 can't support a pass: it reviewed earlier issue requirements; criterion k2's round 1 can't support a pass: it reviewed earlier issue requirements")]);
	expect([w.checks.length, w.refs.get("main"), w.refs.get("feat"), existsSync(join(w.state, "published", `${w.sha}.json`))]).toEqual([1, main, w.sha, false]);
	issues.c1.body = "";
	w.onCheck = (c) => { issues.c1.meta["work.status"] = "rejected"; c.exit(0); };
	const back = await w.publish(["feat", "--verified", w.sha], w.evaluator("c1"));
	expect([back.code, back.stdout, w.refs.get("main")]).toEqual([1, `Stopping: c1 is rejected now, not approved; nothing published; main untouched and feat kept at ${w.sha}.\n`, main]);
});

decision("verification, epic integration: a criterion changed during the check integrates nothing; a pass that holds integrates into the epic's branch", async () => {
	const { w, issues } = verifiedWorld({ outerMeta: { "publication.integration": "epic" } }), main = w.refs.get("main");
	w.onCheck = (c) => { issues.k1.title = "A valid link signs in within a second"; c.exit(0); };
	const m = await w.publish(["feat", "--verified", w.sha], w.evaluator("c1"));
	expect([m.code, m.stdout]).toEqual([1, stale(w, "criterion k1's round 1 can't support a pass: it reviewed an earlier version of the criterion", "epic/E")]);
	expect([w.refs.get("epic/E"), w.refs.get("main"), existsSync(join(w.state, "integrated", `${w.sha}.json`))]).toEqual([main, main, false]);
	issues.k1.title = "A valid link signs in";
	w.onCheck = (c) => c.exit(0);
	const ok = await w.publish(["feat", "--verified", w.sha], w.evaluator("c1"));
	expect([ok.code, w.refs.get("epic/E"), w.integ(w.sha).push]).toEqual([0, w.sha, "integrated"]);
});

decision("verification, deferred publication (merge-request): a pass gone stale during the remote preflight pushes nothing and opens no request", async () => {
	const { w, g, issues } = verifiedWorld({ config: { publish: "merge-request" }, github: {} }), main = w.refs.get("main");
	w.remotes.get("origin").onRead = () => { issues.k2.title = "A link can be used twice"; };
	const m = await w.publish(["feat", "--verified", w.sha], w.evaluator("c1"));
	expect([m.code, m.stdout]).toEqual([1, stale(w, "criterion k2's round 1 can't support a pass: it reviewed an earlier version of the criterion")]);
	expect([w.remotes.get("origin").branches.has("feat"), w.pushes, g.prs, w.refs.get("main")]).toEqual([false, [], [], main]);
	issues.k2.title = "A link can't be reused";
	w.remotes.get("origin").onRead = null;
	const ok = await w.publish(["feat", "--verified", w.sha], w.evaluator("c1"));
	expect([ok.code, g.prs.length, w.pub(w.sha).push]).toEqual([0, 1, "submitted"]);
});

decision("plans at publication: an open task of either role, before the merge or reopened during its check, publishes nothing, records or none", async () => {
	const { w, issues } = runWorld(), main = w.refs.get("main");
	const task = (role) => ({ meta: { "roundhouse.kind": "task", "roundhouse.role": role, "roundhouse.version": "1" }, parent: "c1", labels: ["task"], title: `${role} step`, status: "open" });
	const held = (t) => `Stopping: c1's plans aren't settled: ${t}; nothing published; main untouched and feat kept at ${w.sha}. Complete or retire each (roundhouse issue c1 task), then hand off a new pass.\n`;
	issues.t1 = task("generator");
	const early = await w.publish(["feat", "--verified", w.sha], w.evaluator("c1"));
	expect([early.code, early.stdout, w.checks.length]).toEqual([1, held("generator task t1 (generator step) is open"), 0]);
	issues.t1.status = "closed";
	issues.t2 = { ...task("evaluator"), status: "closed" };
	w.onCheck = (c) => { issues.t2.status = "open"; c.exit(0); }; // a person reopens the evaluator's step while it checks
	const during = await w.publish(["feat", "--verified", w.sha], w.evaluator("c1"));
	expect([during.code, during.stdout, w.refs.get("main"), existsSync(join(w.state, "published", `${w.sha}.json`))]).toEqual([1, held("evaluator task t2 (evaluator step) is open"), main, false]);
	issues.t2.status = "closed";
	w.onCheck = (c) => c.exit(0);
	const ok = await w.publish(["feat", "--verified", w.sha], w.evaluator("c1"));
	expect([ok.code, w.refs.get("main")]).toEqual([0, w.sha]);
});

// ── 2. what only a process shows ────────────────────────────────────────────────────────────
// Each test owns its scratch dir and processes (scratchDir / spawnTracked clean up per test). Spawned processes run
// detached; their whole groups go even when a test fails first. Their output is drained into p.log from the start.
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
const toolBin = join(import.meta.dir, "../../../bin/roundhouse");
// The fake omp first on PATH: a train's worktree is made with omp worktree add, never the developer's omp.
const ompBin = fakeOmpBin();
const procEnv = (extra = {}) => isolatedEnv({ PATH: [ompBin, process.env.PATH].join(delimiter), ...extra });
const run = async (cwd, cmd, env = {}) => {
	const r = await runCommand(cmd, { cwd, env: procEnv(env) });
	return { code: r.code, out: [r.out, r.err].filter(Boolean).join("\n") };
};
const lockFree = async (f) => { const r = await fileLock(join(f.root, ".git/roundhouse-merge.lock")); r.release?.(); return r.code === 0; };
// the hooks below record the pid of the sleep they start, so a test waits for and kills that pid and never a pattern's matches
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleepPids = (file) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map(Number) : []);
const hook = (dir, name, body) => { const h = join(dir, "hooks", name); writeFileSync(h, `#!/bin/sh\n${body}\n`); chmodSync(h, 0o755); };

// A real repo: main with scripts/check as its check, feat one commit ahead in its own worktree.
async function fixture(checkBody = "exit 0", config = {}) {
	needs(...LOCK_TOOLS); // the publish lock, and lockFree's look at it
	const base = scratchDir("gate-"), root = join(base, "repo"), wt = join(base, "wt");
	mkdirSync(join(root, "scripts"), { recursive: true });
	await git(root, "init", "-q", "-b", "main");
	mkdirSync(join(root, ".roundhouse"), { recursive: true });
	writeFileSync(join(root, ".roundhouse/config.json"), JSON.stringify({ check: "scripts/check", ...config }));
	const state = identify(root, isolatedEnv()); // the project state dir the merge process finds through the same XDG_STATE_HOME
	const setCheck = (dir, body) => { writeFileSync(join(dir, "scripts/check"), `#!/bin/sh\n${body}\n`); chmodSync(join(dir, "scripts/check"), 0o755); };
	setCheck(root, checkBody);
	await git(root, "add", "-A"); await git(root, "commit", "-qm", "init");
	await git(root, "worktree", "add", "-q", "-b", "feat", wt);
	writeFileSync(join(wt, "f.txt"), "x");
	await git(wt, "add", "-A"); await git(wt, "commit", "-qm", "feat");
	const merge = (sha, env = {}) => run(root, [toolBin, "merge", "feat", "--verified", sha], { ROUNDHOUSE_MERGE_LOCK_TIMEOUT: "2", ...env });
	return { base, root, wt, state, merge, setCheck, sha: await git(wt, "rev-parse", "HEAD") };
}
// feat's check writes its pid and holds until ../go exists.
async function holdingFixture() {
	const f = await fixture();
	const pidFile = join(f.base, "check.pid"), go = join(f.base, "go");
	f.setCheck(f.wt, `echo $$ > "${pidFile}"; until [ -e "${go}" ]; do sleep 0.02; done`);
	await git(f.wt, "commit", "-qam", "holding check");
	const sha = await git(f.wt, "rev-parse", "HEAD");
	const start = () => spawnTracked([toolBin, "merge", "feat", "--verified", sha], { cwd: f.root, env: procEnv(), stdout: "pipe", stderr: "pipe" });
	const started = async () => { await until("feat's check to start", () => existsSync(pidFile) && readFileSync(pidFile, "utf8").endsWith("\n")); return Number(readFileSync(pidFile, "utf8")); };
	const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
	return { ...f, sha, go, pidFile, start, started, alive };
}

test("end to end (a process): roundhouse merge runs main's check through roundhouse verify, fast-forwards main and pushes to a bare remote", async () => {
	const f = await fixture();
	const marker = join(f.base, "check.log"), origin = join(f.base, "origin.git");
	f.setCheck(f.wt, `echo ran >> "${marker}"`);
	await git(f.wt, "commit", "-qam", "logging check");
	const sha = await git(f.wt, "rev-parse", "HEAD");
	await git(f.root, "init", "-q", "--bare", origin);
	await git(f.root, "remote", "add", "origin", origin);
	const r = await f.merge(sha);
	expect(r.code).toBe(0);
	expect(r.out).toContain(`Published feat at ${sha} to main.`);
	expect(r.out).toContain(`PUSHED: ${sha}`);
	expect(readFileSync(marker, "utf8")).toBe("ran\n");
	expect(await git(f.root, "rev-parse", "main")).toBe(sha);
	expect(await git(f.root, "rev-list", "--merges", "main")).toBe("");
	expect(await git(origin, "rev-parse", "main")).toBe(sha);
	expect(JSON.parse(readFileSync(join(f.state, "published", `${sha}.json`), "utf8"))).toMatchObject({ sha, branch: "feat", remote: "origin", push: "pushed" });
	expect(readdirSync(join(f.state, "published"))).toEqual([`${sha}.json`]);
	expect(await lockFree(f)).toBe(true);
}, 20_000);

test("a real queue (processes, real git): three branches waiting behind a merge land on one more full check, main linear", async () => {
	const f = await fixture('git rev-parse HEAD >> "$CHECK_LOG"');
	const log = join(f.base, "checks.log"), go = join(f.base, "go");
	const env = procEnv({ CHECK_LOG: log, ROUNDHOUSE_MERGE_LOCK_TIMEOUT: "60" });
	f.setCheck(f.wt, `git rev-parse HEAD >> "$CHECK_LOG"; until [ -e "${go}" ]; do sleep 0.02; done`);
	await git(f.wt, "commit", "-qam", "holding check");
	const sha = await git(f.wt, "rev-parse", "HEAD");
	const names = ["feat-a", "feat-b", "feat-c"], shas = {};
	for (const n of names) {
		const wt = join(f.base, n);
		await git(f.root, "worktree", "add", "-q", "-b", n, wt, "main");
		writeFileSync(join(wt, `${n}.txt`), n);
		await git(wt, "add", "-A"); await git(wt, "commit", "-qm", n);
		shas[n] = await git(wt, "rev-parse", "HEAD");
	}
	const start = (b, s) => spawnTracked([toolBin, "merge", b, "--verified", s], { cwd: f.root, env, stdout: "pipe", stderr: "pipe" });
	const lines = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
	const x = start("feat", sha);
	await until("feat's check to start", () => lines().length === 1);
	const ps = names.map((n) => start(n, shas[n]));
	await until("the three to wait for the publish lock", () => ps.every((p) => p.log.includes("Waiting up to")));
	writeFileSync(go, "");
	const codes = await Promise.all([x, ...ps].map(exitOf));
	await Promise.all(ps.map((p) => p.drained));
	expect(codes).toEqual([0, 0, 0, 0]);
	const main = await git(f.root, "rev-parse", "main");
	expect(lines()).toEqual([sha, main]); // feat's check, then one for the three, on exactly the tree main holds
	expect(await git(f.root, "rev-list", "--merges", "main")).toBe("");
	expect((await git(f.root, "ls-tree", "--name-only", "main")).split("\n")).toEqual(expect.arrayContaining(["f.txt", ...names.map((n) => `${n}.txt`)]));
	for (const [n, p] of names.map((n, i) => [n, ps[i]])) {
		const at = await git(f.root, "rev-parse", n);
		expect((await run(f.root, ["git", "merge-base", "--is-ancestor", at, "main"])).code).toBe(0); // the branch is what landed
		expect(p.log).toContain(`Published ${n} at ${at} to main`);
		expect(await git(join(f.base, n), "status", "--porcelain")).toBe("");
	}
	expect(await git(f.root, "worktree", "list")).not.toContain("train-");
	expect(await lockFree(f)).toBe(true);
}, 30_000);

test("a merge the train rebases (processes, real git) is checked in a clone of the main checkout: its ignored files are there and its shared paths linked", async () => {
	const check = 'pwd >> "$CHECK_LOG"; until [ -e "$GO" ]; do sleep 0.02; done\ntest "$(cat build/out.txt)" = built && test -L cache && test "$(cat cache/data.txt)" = shared';
	const f = await fixture(check, { shared: ["cache"], push: false });
	const log = join(f.base, "checks.log"), go = join(f.base, "go"), a = join(f.base, "feat-a");
	const env = procEnv({ CHECK_LOG: log, GO: go, ROUNDHOUSE_MERGE_LOCK_TIMEOUT: "60" });
	// The main checkout holds a build output git ignores and the shared folder, as a project's would.
	for (const [dir, file, text] of [["build", "out.txt", "built"], ["cache", "data.txt", "shared"]]) {
		mkdirSync(join(f.root, dir));
		writeFileSync(join(f.root, dir, file), text);
	}
	writeFileSync(join(f.root, ".git/info/exclude"), "/build\n/cache\n");
	// feat-a lands first, from a worktree that has both (a session's, as the loop makes it); feat waits, so main moves past it.
	await git(f.root, "worktree", "add", "-q", "-b", "feat-a", a, "main");
	writeFileSync(join(a, "a.txt"), "a");
	await git(a, "add", "-A"); await git(a, "commit", "-qm", "feat-a");
	mkdirSync(join(a, "build"));
	writeFileSync(join(a, "build/out.txt"), "built");
	symlinkSync(join(f.root, "cache"), join(a, "cache"));
	const start = (b, s) => spawnTracked([toolBin, "merge", b, "--verified", s], { cwd: f.root, env, stdout: "pipe", stderr: "pipe" });
	const lines = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
	const x = start("feat-a", await git(a, "rev-parse", "HEAD"));
	await until("feat-a's check to start", () => lines().length === 1);
	const y = start("feat", f.sha);
	await until("feat to wait for the publish lock", () => y.log.includes("Waiting up to"));
	writeFileSync(go, "");
	expect([await x.exited, await y.exited]).toEqual([0, 0]);
	await y.drained;
	const main = await git(f.root, "rev-parse", "main");
	expect(y.log).toContain(`Published feat at ${main} to main (rebased from ${f.sha}).`);
	expect(lines()[1]).toContain("train-");
	expect((await git(f.root, "ls-tree", "--name-only", "main")).split("\n")).toEqual(expect.arrayContaining(["a.txt", "f.txt"]));
	expect(await git(f.root, "worktree", "list")).not.toContain("train-");
}, 30_000);

test("a precheck pass at the candidate SHA (a process) doesn't let merge skip the full check", async () => {
	const f = await fixture("exit 0", { push: false, precheck: "echo pre >> ../pre.log" });
	const marker = join(f.base, "check.log");
	f.setCheck(f.wt, `echo ran >> "${marker}"`);
	await git(f.wt, "commit", "-qam", "logging check");
	const sha = await git(f.wt, "rev-parse", "HEAD");
	const pre = await run(f.wt, [toolBin, "verify", "--pre"]);
	expect(pre.code).toBe(0);
	expect(pre.out).toContain("roundhouse verify: precheck `echo pre >> ../pre.log`");
	expect(readFileSync(join(f.base, "pre.log"), "utf8")).toBe("pre\n");
	expect(existsSync(marker)).toBe(false);
	const r = await f.merge(sha);
	expect(r.code).toBe(0);
	expect(r.out).not.toContain("not rerun");
	expect(readFileSync(marker, "utf8")).toBe("ran\n");
	expect(await git(f.root, "rev-parse", "main")).toBe(sha);
}, 20_000);

test("SIGTERM to roundhouse merge (a process) during its check stops the check, frees the publish lock and publishes nothing", async () => {
	const h = await holdingFixture();
	const before = await git(h.root, "rev-parse", "main");
	const a = h.start();
	const check = await h.started();
	expect(await lockFree(h)).toBe(false);
	a.kill("SIGTERM");
	expect(await exitOf(a)).toBe(130);
	await until("the check to be stopped", () => !h.alive(check));
	expect(await lockFree(h)).toBe(true);
	writeFileSync(h.go, "");
	expect(await git(h.root, "rev-parse", "main")).toBe(before);
	expect(existsSync(join(h.state, "published"))).toBe(false);
}, 30_000);

test("a merge killed with SIGKILL during its check (a process): the kernel frees the publish lock and the next merge proceeds", async () => {
	const h = await holdingFixture();
	const b = h.start();
	const check = await h.started();
	b.kill("SIGKILL");
	await exitOf(b);
	expect(await lockFree(h)).toBe(true);
	await until("verify's guard to stop the orphaned check", () => !h.alive(check));
	rmSync(h.pidFile);
	writeFileSync(h.go, "");
	const r = await h.merge(h.sha);
	expect(r.out).not.toContain("Waiting");
	expect(r.code).toBe(0);
	expect(await git(h.root, "rev-parse", "main")).toBe(h.sha);
}, 30_000);

test("a background process a hook starts during the publish (a process) does not keep the publish lock", async () => {
	const f = await fixture(), pids = join(f.base, "sleep.pids");
	for (const name of ["post-merge", "reference-transaction"]) hook(join(f.root, ".git"), name, `sleep 20 >/dev/null 2>&1 & echo $! >> "${pids}"`);
	try {
		expect((await f.merge(f.sha)).code).toBe(0);
		expect(await lockFree(f)).toBe(true);
	} finally { for (const p of sleepPids(pids)) try { process.kill(p); } catch {} }
}, 15_000);

// The push's bound is on the clock (fake here, moved once the remote's hook runs); stopping it is the process group's.
test("a push stopped at its timeout (a process) takes the remote hook it started down with it, and is recorded failed", async () => {
	const f = await fixture(), origin = join(f.base, "origin.git"), started = join(f.base, "hook.started"), pid = join(f.base, "hook.pid");
	await git(f.root, "init", "-q", "--bare", origin);
	await git(f.root, "remote", "add", "origin", origin);
	hook(origin, "pre-receive", `echo $$ > "${pid}"; : > "${started}"; exec sleep 600`); // exec: $$ is the sleep's own pid; longer than any wait, so a survivor is seen
	const clock = fakeClock();
	let out = "";
	const m = startMerge({
		argv: ["merge", "feat", "--verified", f.sha], cwd: f.root, env: procEnv(), clock, exit: () => {},
		verify: () => ({ exited: Promise.resolve(0), signal() {}, cleanup() {} }),
		stdout: (t) => { out += `${t}\n`; }, stderr: (t) => { out += `${t}\n`; },
	});
	try {
		await until("the remote's hook to run", () => existsSync(started));
		expect(clock.next()).toBe(true); // ROUNDHOUSE_PUSH_TIMEOUT (120 s) passes
		expect(await m.exited).toBe(0);
		expect(out).toContain(`UNPUSHED: ${f.sha} (main is published locally; the push to origin failed: stopped after 120s (ROUNDHOUSE_PUSH_TIMEOUT)`);
		await until("the hook's sleep to be gone", () => !alive(sleepPids(pid)[0]));
		expect(await git(f.root, "rev-parse", "main")).toBe(f.sha);
		expect(JSON.parse(readFileSync(join(f.state, "published", `${f.sha}.json`), "utf8"))).toMatchObject({ push: "failed", retry: "roundhouse push" });
		expect(readdirSync(join(f.state, "published"))).toEqual([`${f.sha}.json`]);
		expect(await lockFree(f)).toBe(true);
	} finally { m.cleanup(); for (const p of sleepPids(pid)) try { process.kill(p); } catch {} }
}, 20_000);

// publish "merge-request" on real git: the lease and the remote's head are git's own behaviour. In-process, git and the push real, gh and kata answered here.
test("publish \"merge-request\" (real git): a first push works, a rebased branch pushes over its earlier version, and a commit someone else pushed is refused and kept", async () => {
	const f = await fixture("exit 0", { publish: "merge-request", autoMerge: true }), origin = join(f.base, "origin.git"), other = join(f.base, "other");
	await git(f.root, "init", "-q", "--bare", origin);
	await git(f.root, "remote", "add", "origin", origin);
	const gh = [];
	const publish = async (sha) => {
		let out = "";
		const m = startMerge({
			argv: ["merge", "feat", "--verified", sha], cwd: f.root, env: isolatedEnv(), exit: () => {},
			run: async (cmd, o) => {
				if (cmd[0] === "git") return runCommand(cmd, o);
				if (cmd[0] === "kata") return answer(0, "[]");
				gh.push(cmd.slice(1, 3).join(" "));
				if (cmd[2] === "view") return answer(0, JSON.stringify({ number: 7, url: "https://github.com/o/r/pull/7", state: "OPEN", headRefName: "feat", baseRefName: "main", headRefOid: await remoteFeat(), isCrossRepository: false, autoMergeRequest: { mergeMethod: "MERGE" } }));
				return answer(0, cmd[2] === "list" ? "[]" : cmd[2] === "create" ? "https://github.com/o/r/pull/7\n" : "");
			},
			stdout: (t) => { out += `${t}\n`; }, stderr: (t) => { out += `${t}\n`; },
		});
		return { code: await m.exited, out };
	};
	const remoteFeat = () => git(origin, "rev-parse", "refs/heads/feat");

	expect((await publish(f.sha)).code).toBe(0); // the branch is not on the remote yet
	expect(await remoteFeat()).toBe(f.sha);

	writeFileSync(join(f.root, "m.txt"), "m"); // main moves, feat is rebased onto it: the remote holds the earlier version
	await git(f.root, "add", "-A"); await git(f.root, "commit", "-qm", "main moves");
	await git(f.wt, "rebase", "-q", "main");
	const rebased = await git(f.wt, "rev-parse", "HEAD");
	expect(rebased).not.toBe(f.sha);
	expect((await publish(rebased)).code).toBe(0);
	expect(await remoteFeat()).toBe(rebased);
	expect(gh.filter((x) => x === "pr create").length).toBe(2); // the fake gh lists no pull request, so each run opens one

	await git(f.root, "clone", "-q", "-b", "feat", origin, other); // a reviewer's fix-up on the remote branch
	writeFileSync(join(other, "fix.txt"), "fix");
	await git(other, "add", "-A"); await git(other, "commit", "-qm", "fix-up"); await git(other, "push", "-q", "origin", "feat");
	const theirs = await git(other, "rev-parse", "HEAD");
	await git(f.wt, "commit", "-q", "--allow-empty", "-m", "more work");
	const refused = await publish(await git(f.wt, "rev-parse", "HEAD"));
	expect(refused.code).toBe(1);
	expect(refused.out).toContain(`feat on origin holds ${theirs}, a commit this repository doesn't have`);
	expect(await remoteFeat()).toBe(theirs);
	expect(gh.length).toBe(8); // nothing was asked of gh for the refused one
}, 20_000);
