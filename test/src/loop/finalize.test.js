// loop/finalize.js: finalize, a run's end (merge, release, worktree, claim token).
import { describe, expect } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { snapshot } from "../../../src/issues/handoff.ts";
import { makeCounters } from "../../../src/loop/counters.ts";
import { finalize } from "../../../src/loop/finalize.ts";
import { makeRecords } from "../../../src/loop/records.ts";
import { concurrent as test, scratchDir } from "../../support/loop-fixture.js";
import { git, gitEnv } from "../../support/git.js";
import { runCommand } from "../../../src/runtime/command.ts";

const tmp = () => scratchDir("roundhouse-core-");
const sha = "a".repeat(40);
function harness({ shown, run, kataFail, release, lock = null } = {}) {
	const dir = tmp(), calls = [];
	const ctx = {
		calls,
		run: async (cmd, o) => { calls.push(cmd.join(" ")); return run?.(cmd, o) ?? { code: 0, out: cmd[1] === "rev-parse" ? sha : "", err: "" }; },
		show: async () => shown ?? show(),
		kataDo: async (a, who) => { calls.push(`kata ${a.join(" ")} as ${who}`); await kataFail?.(a); return ""; },
		escalate: async (id, m) => void calls.push(`escalate ${id}: ${m}`),
		clearWorking: async () => void calls.push("clearWorking"),
		release: async () => { calls.push("release"); await release?.(); },
		lock,
		host: { close: async () => void calls.push("tern close"), label: async () => null },
		records: makeRecords(join(dir, "runs")), counters: makeCounters(join(dir, "c.json")), logFile: join(dir, "log.jsonl"),
		retry: { tries: 3, delay: 0, sleep: async () => {} },
	};
	ctx.must = async (cmd, o) => { const r = await ctx.run(cmd, o); if (r.code) throw Object.assign(new Error(r.err || `status ${r.code}`), { status: r.code, timedOut: r.timedOut }); return r.out; };
	return ctx;
}
const show = (over = {}) => ({ issue: { status: "closed", ...over.issue, metadata: { "work.branch": "b1", "work.status": "building", ...over.issue?.metadata } }, labels: over.labels ?? [], children: [], comments: [] });
const record = (over = {}) => ({ runId: "r1", id: "abcd", title: "T", role: "generator", session: "abcd-r1", state: "running", start: Date.now(), wt: "/wt", tab: "9", exit: 0, done: {}, notes: [], pre: snapshot(show({ issue: { status: "open" } }), "old"), ...over });
const idx = (ctx, prefix) => ctx.calls.findIndex((c) => c.startsWith(prefix));
const ranGit = (cmd) => (cmd[1] === "merge-base" ? { code: 0, out: "", err: "" } : cmd[1] === "worktree" ? { code: 0, out: "", err: "" } : { code: 0, out: cmd[1] === "status" ? "" : sha, err: "" });

describe("finalize", () => {
	test("landed and closed: worktree removed without force, claim released last, one log line", async () => {
		const ctx = harness({ run: ranGit });
		const rec = await finalize(ctx, record());
		expect(rec.state).toBe("done");
		expect(ctx.calls.some((c) => c.includes("--force"))).toBe(false);
		expect(ctx.calls).toContain("git worktree remove /wt");
		expect(ctx.calls).toContain("git branch -d b1");
		expect(idx(ctx, "clearWorking")).toBeGreaterThan(idx(ctx, "git worktree remove"));
		expect(idx(ctx, "release")).toBeGreaterThan(idx(ctx, "clearWorking"));
		expect(ctx.calls.at(-1)).toBe("release");
		expect(readFileSync(ctx.logFile, "utf8").trim().split("\n")).toHaveLength(1);
		expect(ctx.records.load().records).toHaveLength(0);
	});
	test("the issue's status survives the whole finalization until the end", async () => {
		const ctx = harness({ run: ranGit });
		await finalize(ctx, record());
		expect(idx(ctx, "clearWorking")).toBeGreaterThan(idx(ctx, "tern close"));
		expect(ctx.calls.slice(0, idx(ctx, "clearWorking")).some((c) => c.startsWith("kata meta set") || c.startsWith("kata label"))).toBe(false);
	});
	test("closed but not in main: reopened to review for the evaluator, no merge, not blocked, worktree kept; also after a nonzero exit", async () => {
		for (const exit of [0, 1]) {
			const ctx = harness({ run: (cmd) => (cmd[1] === "merge-base" ? { code: 1, out: "", err: "" } : ranGit(cmd)) });
			const rec = await finalize(ctx, record({ exit }));
			expect(ctx.calls).toContain("kata reopen abcd as roundhouse");
			expect(ctx.calls).toContain("kata meta set abcd work.status review as roundhouse");
			expect(ctx.calls).toContain("kata meta set abcd work.status_by -- roundhouse as roundhouse");
			expect(ctx.calls.find((c) => c.startsWith("kata comment abcd"))).toContain(`--verified ${sha}`);
			expect(ctx.calls.some((c) => c.includes("work.status blocked") || c.includes("needs-human") || c.includes("roundhouse merge") && !c.startsWith("kata"))).toBe(false);
			expect(ctx.calls.some((c) => c.startsWith("git worktree remove"))).toBe(false);
			expect(rec.final.status).toBe("open");
			expect(rec.final.work).toBe("review");
		}
	});
	test("no local branch is not success: worktree kept", async () => {
		const ctx = harness({ run: (cmd) => (cmd[1] === "rev-parse" && cmd.includes("--quiet") ? { code: 1, out: "", err: "" } : ranGit(cmd)) });
		await finalize(ctx, record());
		expect(ctx.calls.some((c) => c.startsWith("git worktree remove"))).toBe(false);
		expect(ctx.calls).toContain("kata reopen abcd as roundhouse");
		expect(ctx.calls.some((c) => c.startsWith("kata comment abcd") && c.includes("doesn't exist locally"))).toBe(true);
	});
	test("a closed issue whose work.branch is main, -x or not a ref name is reopened in one pass: never landed, never deleted, no git sees it as an option", async () => {
		for (const branch of ["main", "Main", "--help", "a..b", "x.lock", "a/"]) {
			const ctx = harness({ shown: show({ issue: { metadata: { "work.branch": branch } } }), run: ranGit });
			const rec = await finalize(ctx, record());
			expect(rec.state).toBe("done");
			expect(rec.landed).toBeFalsy();
			expect(ctx.calls).toContain("kata reopen abcd as roundhouse");
			expect(ctx.calls.some((c) => c.startsWith("git branch -d") || c.startsWith("git worktree remove"))).toBe(false);
			expect(ctx.calls.some((c) => c.startsWith("git merge-base") && !c.includes("HEAD"))).toBe(false);
			expect(rec.notes.join("\n")).toMatch(/isn't a usable branch/);
		}
	});
	test("a valid feature branch still lands and is deleted", async () => {
		const ctx = harness({ shown: show({ issue: { metadata: { "work.branch": "feat-x" } } }), run: ranGit });
		const rec = await finalize(ctx, record());
		expect(rec.landed).toBe(true);
		expect(rec.notes).toContain("deleted feat-x");
	});
	test("a closed issue on branch heads/foo whose work isn't in main is reopened, though main has a branch foo: git is given the sha, never the bare name", async () => {
		const repo = tmp();
		await git(repo, "init", "-q", "-b", "main");
		await git(repo, "commit", "-q", "--allow-empty", "-m", "base");
		await git(repo, "branch", "foo"); // refs/heads/foo, in main: what a bare heads/foo resolves to
		await git(repo, "switch", "-q", "-c", "heads/foo");
		await git(repo, "commit", "-q", "--allow-empty", "-m", "work");
		await git(repo, "switch", "-q", "main");
		const real = (cmd) => runCommand(cmd, { cwd: repo, env: gitEnv() });
		const ctx = harness({ shown: show({ issue: { metadata: { "work.branch": "heads/foo" } } }), run: (cmd) => (["rev-parse", "merge-base"].includes(cmd[1]) ? real(cmd) : ranGit(cmd)) });
		const rec = await finalize(ctx, record());
		expect(rec.landed).toBeFalsy();
		expect(ctx.calls).toContain("kata reopen abcd as roundhouse");
		expect(rec.notes.join("\n")).toContain("heads/foo isn't in main");
		expect(ctx.calls.some((c) => c.startsWith("git branch -d") || c.startsWith("git worktree remove"))).toBe(false);
	});
	test("blocked and open issues keep their worktree", async () => {
		for (const s of [show({ issue: { status: "open", metadata: { "work.branch": "b1", "work.status": "blocked" } } }), show({ issue: { status: "open", metadata: {} } })]) {
			const ctx = harness({ shown: s, run: ranGit });
			await finalize(ctx, record());
			expect(ctx.calls.some((c) => c.startsWith("git worktree remove"))).toBe(false);
		}
	});
	test("a failed session keeps its tab and worktree and counts as infrastructure", async () => {
		const ctx = harness({ run: ranGit, shown: show({ issue: { status: "open", metadata: {} } }) });
		await finalize(ctx, record({ exit: 3 }));
		expect(ctx.calls.some((c) => c.startsWith("git worktree remove") || c === "tern close")).toBe(false);
		expect(ctx.counters.state.infra).toBe(1);
		expect(ctx.counters.state.noProgress).toEqual({});
	});
	test("uncommitted work is stashed and escalated; a stash failure preserves the worktree", async () => {
		const dirty = (stashCode) => (cmd) => (cmd[1] === "status" ? { code: 0, out: " M a.swift", err: "" } : cmd[1] === "stash" ? { code: stashCode, out: "", err: "boom" } : cmd[1] === "branch" ? { code: 0, out: "b1", err: "" } : ranGit(cmd));
		const ok = harness({ run: dirty(0) });
		await finalize(ok, record());
		expect(ok.calls.some((c) => c.startsWith("escalate abcd") && c.includes("git stash"))).toBe(true);
		const bad = harness({ run: dirty(1) });
		const rec = await finalize(bad, record());
		expect(rec.preserve).toMatch(/stash failed/);
		expect(bad.calls.some((c) => c.startsWith("git worktree remove"))).toBe(false);
		expect(bad.calls.some((c) => c.startsWith("escalate abcd"))).toBe(true);
	});
	test("a git status error preserves the worktree", async () => {
		const ctx = harness({ run: (cmd) => (cmd[1] === "status" ? { code: 128, out: "", err: "not a repo" } : ranGit(cmd)) });
		const rec = await finalize(ctx, record());
		expect(rec.preserve).toMatch(/git status/);
		expect(ctx.calls.some((c) => c.startsWith("git worktree remove"))).toBe(false);
	});
	test("transient kata failures are retried; a failure that outlasts retries resumes later without repeating steps", async () => {
		let fails = 4;
		const ctx = harness({ run: ranGit, release: async () => { if (fails-- > 0) throw Object.assign(new Error("kata flaked"), { status: 7 }); } });
		const rec = record({ pre: snapshot(show(), sha) }); // unchanged: no progress
		await expect(finalize(ctx, rec)).rejects.toThrow("kata flaked");
		expect(rec.state).toBe("finalizing");
		expect(ctx.records.load().records[0].done.counted).toBe(true);
		await finalize(ctx, rec);
		expect(rec.state).toBe("done");
		expect(ctx.counters.state.noProgress["generator abcd"]).toBe(1);
		expect(readFileSync(ctx.logFile, "utf8").trim().split("\n")).toHaveLength(1);
		expect(ctx.calls.filter((c) => c === "tern close")).toHaveLength(1);
	});
	test("counting is once per run even if the record's step marker was lost", async () => {
		const ctx = harness({ run: ranGit });
		const rec = record({ pre: snapshot(show(), sha) });
		await finalize(ctx, rec);
		const again = record({ pre: snapshot(show(), sha) });
		await finalize(ctx, again);
		expect(ctx.counters.state.noProgress["generator abcd"]).toBe(1);
		expect(readFileSync(ctx.logFile, "utf8").trim().split("\n")).toHaveLength(1);
	});
	test("lock recovery that fails keeps worktree, labels and claim; a later success finishes", async () => {
		let ok = false;
		const ctx = harness({ run: ranGit, lock: { command: "scripts/app-lock", holder: async () => "abcd-r1", recover: async () => { if (!ok) throw new Error("app still running"); } } });
		const rec = await finalize(ctx, record());
		expect(rec.state).toBe("recovery");
		expect(ctx.calls.some((c) => c.startsWith("git worktree remove") || c === "release" || c === "clearWorking")).toBe(false);
		expect(ctx.calls.filter((c) => c.startsWith("escalate abcd")).length).toBe(1);
		expect(ctx.calls.find((c) => c.startsWith("escalate abcd"))).toContain("ROUNDHOUSE_SESSION=abcd-r1 scripts/app-lock release");
		await finalize(ctx, rec);
		expect(rec.state).toBe("recovery");
		expect(ctx.calls.filter((c) => c.startsWith("escalate abcd")).length).toBe(1); // asked once
		ok = true;
		await finalize(ctx, rec);
		expect(rec.state).toBe("done");
		expect(ctx.calls.at(-1)).toBe("release");
		expect(ctx.calls).toContain("git worktree remove /wt");
	});
	describe("stash handoff survives crashes and timeouts", () => {
		const label = "roundhouse: generator abcd left these on b1 [r1]";
		const gitState = (s) => (cmd) => {
			if (cmd[1] === "status") return { code: 0, out: s.dirty ? " M a.swift" : "", err: "" };
			if (cmd[1] === "branch") return { code: 0, out: "b1", err: "" };
			if (cmd[1] === "stash" && cmd[2] === "list") return { code: 0, out: s.stashes.join("\n"), err: "" };
			if (cmd[1] === "stash") { s.pushes++; s.stashes.push(`On b1: ${cmd.at(-1)}`); s.dirty = false; return s.timeout ? { code: 124, out: "", err: "timed out", timedOut: true } : { code: 0, out: "", err: "" }; }
			return ranGit(cmd);
		};
		const escalations = (ctx) => ctx.calls.filter((c) => c.startsWith("escalate abcd"));
		test("the stash is named for the run and its intent is saved before the push", async () => {
			const s = { dirty: true, stashes: [], pushes: 0 };
			const ctx = harness({ run: gitState(s) });
			const saved = [];
			const save = ctx.records.save;
			ctx.records.save = (r) => { saved.push(r.stashIntent?.label ?? null); save(r); };
			const rec = await finalize(ctx, record());
			expect(s.stashes).toEqual([`On b1: ${label}`]);
			expect(saved.indexOf(label)).toBeGreaterThanOrEqual(0);
			expect(rec.stashed).toMatchObject({ label });
			expect(ctx.calls.some((c) => c.startsWith("git worktree remove"))).toBe(false); // the human decides the stash: worktree and branch stay
			expect(escalations(ctx)).toHaveLength(1);
		});
		test("a stash made before a crash is found by its intent on a clean worktree: no second push, the handoff still goes out", async () => {
			const s = { dirty: false, stashes: [`On b1: ${label}`], pushes: 0 };
			const ctx = harness({ run: gitState(s) });
			const rec = await finalize(ctx, record({ stashIntent: { branch: "b1", label } }));
			expect(s.pushes).toBe(0);
			expect(rec.stashed).toMatchObject({ label });
			expect(escalations(ctx)).toHaveLength(1);
			expect(escalations(ctx)[0]).toContain("git stash");
		});
		test("a push that timed out is reconciled by looking for the stash, not repeated", async () => {
			const s = { dirty: true, stashes: [], pushes: 0, timeout: true };
			const rec = await finalize(harness({ run: gitState(s) }), record());
			expect(s.pushes).toBe(1);
			expect(rec.stashed).toMatchObject({ label });
			expect(rec.preserve).toBeUndefined();
		});
		test("an intent with no stash and a clean worktree is escalated, never skipped, and keeps the worktree", async () => {
			const s = { dirty: false, stashes: [], pushes: 0 };
			const ctx = harness({ run: gitState(s) });
			const rec = await finalize(ctx, record({ stashIntent: { branch: "b1", label } }));
			expect(rec.preserve).toMatch(/isn't in git stash list/);
			expect(s.pushes).toBe(0);
			expect(escalations(ctx)).toHaveLength(1);
			expect(ctx.calls.some((c) => c.startsWith("git worktree remove"))).toBe(false);
		});
		// Real git only for what git's own behaviour is the point of: the stash push and the list its subject is read from.
		// status and branch answer in-process: a git child whose exit bun never reports sat out runCommand's 60 s deadline
		// here under the check's load (main at ebc724b4), which read as a worktree it couldn't check.
		test("real git: a replay after the push (clean worktree, record lost the result) finds git's own 'On <branch>: <label>' stash and escalates it", async () => {
			const repo = tmp();
			await git(repo, "init", "-q", "-b", "main");
			writeFileSync(join(repo, "a.txt"), "1");
			await git(repo, "add", "-A");
			await git(repo, "commit", "-q", "-m", "init");
			writeFileSync(join(repo, "a.txt"), "2");
			writeFileSync(join(repo, "new.txt"), "x");
			let pushed = false; // the worktree is clean once git's own stash push has run
			const run = async (cmd, o) => {
				if (cmd[0] !== "git") return ranGit(cmd);
				if (cmd[1] === "status") return { code: 0, out: pushed ? "" : " M a.txt\n?? new.txt", err: "" };
				if (cmd[1] === "branch") return { code: 0, out: "main", err: "" };
				if (cmd[1] !== "stash") return ranGit(cmd);
				if (cmd[2] === "push") pushed = true;
				return runCommand(cmd, { cwd: o?.cwd ?? repo, env: gitEnv() });
			};
			const first = await finalize(harness({ run }), record({ wt: repo }));
			expect(first.stashed.label).toBe(label.replace("b1", "main"));
			expect(await git(repo, "stash", "list", "--format=%gs")).toBe(`On main: ${first.stashed.label}`);
			// the loop died before it saved the result: same intent, nothing done, worktree now clean
			const ctx = harness({ run });
			const replay = await finalize(ctx, record({ wt: repo, stashIntent: first.stashIntent }));
			expect(replay.stashed).toMatchObject({ label: first.stashed.label });
			expect(replay.preserve).toBeUndefined();
			expect((await git(repo, "stash", "list")).split("\n")).toHaveLength(1); // no second stash
			expect(escalations(ctx)).toHaveLength(1);
			expect(escalations(ctx)[0]).toContain("git stash");
		});
		test("an escalation that timed out is marked ambiguous and not retried", async () => {
			const s = { dirty: true, stashes: [], pushes: 0 };
			const ctx = harness({ run: gitState(s) });
			let tries = 0;
			ctx.escalate = async () => { tries++; throw Object.assign(new Error("kata timed out"), { timedOut: true }); };
			await expect(finalize(ctx, record())).rejects.toMatchObject({ ambiguous: true });
			expect(tries).toBe(1);
		});
	});
	test("a lock held by someone else is left alone", async () => {
		const ctx = harness({ run: ranGit, lock: { command: "scripts/app-lock", holder: async () => "other-r9", recover: async () => { throw new Error("must not be called"); } } });
		expect((await finalize(ctx, record())).state).toBe("done");
	});
});

describe("claim tokens and detached commits", () => {
	test("finalize hands its record's token to the lane and claim writes", async () => {
		const ctx = harness({ run: ranGit });
		const seen = [];
		ctx.clearWorking = async (id, role, token) => void seen.push(["clear", token]);
		ctx.release = async (id, role, token) => void seen.push(["release", token]);
		await finalize(ctx, record({ token: "tok-1" }));
		expect(seen).toEqual([["clear", "tok-1"], ["release", "tok-1"]]);
		const legacy = harness({ run: ranGit });
		const seen2 = [];
		legacy.clearWorking = async (i, r, token) => void seen2.push(token);
		legacy.release = async (i, r, token) => void seen2.push(token);
		await finalize(legacy, record());
		expect(seen2).toEqual([null, null]);
	});
	test("a worktree whose HEAD has commits main lacks is kept even if its branch is in main", async () => {
		const ctx = harness({ run: (cmd) => (cmd[1] === "merge-base" && cmd[3] === "HEAD" ? { code: 1, out: "", err: "" } : ranGit(cmd)) });
		const rec = await finalize(ctx, record());
		expect(ctx.calls.some((c) => c.startsWith("git worktree remove"))).toBe(false);
		expect(rec.notes.join("\n")).toMatch(/commits main lacks/);
		expect(rec.state).toBe("done"); // everything else still completes
	});
	test("an unverifiable HEAD also keeps it", async () => {
		const ctx = harness({ run: (cmd) => (cmd[1] === "merge-base" && cmd[3] === "HEAD" ? { code: 128, out: "", err: "bad" } : ranGit(cmd)) });
		await finalize(ctx, record());
		expect(ctx.calls.some((c) => c.startsWith("git worktree remove"))).toBe(false);
	});
});
