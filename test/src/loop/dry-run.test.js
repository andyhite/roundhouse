// roundhouse --dry-run (src/loop/dry-run.ts) in-process: its exit codes (0 a report, 1 a failure with its message or { error } for
// --json, 2 a bad invocation), what it lists and why it skips each other issue, and that it only reads. Run on the loop harness
// (test/support/loop-harness.js): kata, git and the saved state are the fixture's. Previews beside a running loop (its slots, Pause,
// recovery of its records while it runs) are test/src/loop/loop-*.test.js's.
import { afterAll, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { main } from "../../../src/loop/dry-run.ts";
import { cli, fixture, gitIn } from "../../support/loop-harness.js";
import { claimRecord, cleanup, concurrent as test, owned, runsDir, setKata } from "../../support/loop-fixture.js";

afterAll(() => cleanup());

// work: the issue's work.status (none: ready, as an admitted issue with no status reads); metadata replaces the default whole.
const issue = (short_id, { work, ...more } = {}) => ({ short_id, title: `Issue ${short_id}`, status: "open", labels: [], owner: null, priority: 2, created_at: "2026-01-01T00:00:00Z", metadata: { "intake.done": "done", ...(work && { "work.status": work }) }, ...more });
const seed = (fx, list) => writeFileSync(fx.f("kata.json"), JSON.stringify({ issues: Object.fromEntries(list.map((i) => [i.short_id, i])) }));
// Every file under the state dir with its bytes (null when the folder doesn't exist).
const stateOf = (fx) => {
	const d = fx.state;
	return existsSync(d) ? readdirSync(d, { recursive: true }).sort().map((f) => [f, existsSync(join(d, f)) && !statSync(join(d, f)).isDirectory() ? readFileSync(join(d, f), "utf8") : "dir"]) : null;
};
const dryRun = (fx, args) => cli(fx, ["--dry-run", ...args], 30_000);
const readOnly = (fx) => {
	expect(fx.lines("kata.log").every((l) => /^(ready|list)\b/.test(l))).toBe(true); // no claim, label, meta or comment
	expect(fx.lines("tern.log")).toEqual([]);
	expect(existsSync(fx.f("judge.models")) || existsSync(fx.f("probe.log"))).toBe(false);
};

test("lists what would launch and why each other open issue is skipped, creating no state", async () => {
	const fx = await fixture();
	seed(fx, [
		issue("g1", { priority: 1, blocks: [{ short_id: "b1" }] }),
		issue("r1", { work: "review" }),
		issue("g2", { priority: 3 }),
		issue("o1", { owner: "generator", work: "building" }),
		issue("w1", { work: "reviewing" }),
		issue("h1", { work: "blocked" }),
		issue("p1", { work: "approved" }),
		issue("a1", { labels: ["acceptance"] }),
		issue("b1"),
		issue("i0", { priority: 0, metadata: {} }), // first in order, but intake hasn't marked it
	]);
	const r = await dryRun(fx, ["--slots", "2"]);
	expect(r).toMatchObject({ code: 0, err: "" });
	expect(r.out).toContain("Dry run: 2 slots, 0 in use; main not failing. Nothing was claimed or changed.");
	expect(r.out).toContain("Would launch:\n  generator g1  Issue g1\n  evaluator r1  Issue r1\n");
	for (const line of [
		"g2  no free slot (2 slots, 0 in use)",
		"o1  owned by generator (building)",
		"w1  reviewing with no owner",
		"h1  blocked: waiting on you",
		"p1  approved: its pull request has no submitted record; the loop follows it each round, in no slot",
		"a1  acceptance criterion: its parent's evaluator checks it",
		"b1  not ready: blocked by g1",
		"i0  waiting for intake",
	]) expect(r.out).toContain(`  ${line}\n`);
	readOnly(fx);
	expect(stateOf(fx).map(([f]) => f)).toEqual(["project.json"]); // nothing is added to the state dir
}, 60_000);

test("counts saved sessions' slots and shows the main-check gate and retry limits, changing nothing", async () => {
	const fx = await fixture();
	seed(fx, [issue("g1", { priority: 1 }), issue("n1", { priority: 1 }), issue("fix1"), issue("o1", { owner: "generator", work: "building" })]);
	const dir = fx.state;
	mkdirSync(join(dir, "runs"), { recursive: true });
	writeFileSync(join(dir, "runs/x.json"), JSON.stringify({ runId: "x", id: "o1", role: "generator", state: "running" }));
	writeFileSync(join(dir, "counters.json"), JSON.stringify({ infra: 0, noProgress: { "generator n1": 3 }, rounds: {}, counted: [], escalated: {} }));
	const before = stateOf(fx);

	let r = await dryRun(fx, ["--slots", "3"]);
	expect(r).toMatchObject({ code: 0, err: "" });
	expect(r.out).toContain("Dry run: 3 slots, 1 in use (generator o1)");
	expect(r.out).toContain("Would launch:\n  generator g1  Issue g1\n  generator fix1  Issue fix1\n");
	expect(r.out).toContain("  n1  3 generator sessions in a row left n1 where it was\n");
	expect(stateOf(fx)).toEqual(before);

	writeFileSync(join(dir, "checks.json"), JSON.stringify({ results: {}, broken: { sha: "a".repeat(40), at: 1 }, repair: { sha: "a".repeat(40), issue: "fix1" } }));
	const broken = stateOf(fx);
	r = await dryRun(fx, ["--slots", "3"]);
	expect(r.out).toContain("main fails the check at aaaaaaaa");
	expect(r.out).toContain("Would launch:\n  generator fix1  Issue fix1\n");
	expect(r.out).toContain("  g1  main fails the check: only its repair issue fix1 is admitted\n");

	readOnly(fx);
	expect(stateOf(fx)).toEqual(broken);
}, 60_000);

test("--json gives the same as one object, and an error as { error }", async () => {
	const fx = await fixture();
	seed(fx, [issue("g1", { priority: 1 }), issue("r1", { work: "review" }), issue("g2", { priority: 3 }), issue("h1", { work: "blocked" })]);
	let r = await dryRun(fx, ["--slots", "2", "--json"]);
	expect(r).toMatchObject({ code: 0, err: "" });
	expect(JSON.parse(r.out)).toEqual({
		slots: 2, inUse: [], main: { broken: null }, paused: false,
		launch: [{ role: "generator", id: "g1", title: "Issue g1" }, { role: "evaluator", id: "r1", title: "Issue r1" }],
		skipped: [{ id: "g2", title: "Issue g2", why: "no free slot (2 slots, 0 in use)" }, { id: "h1", title: "Issue h1", why: "blocked: waiting on you" }],
		notChecked: "whether a generator would wait for a running one (clash detection needs the judge model)",
	});
	r = await dryRun(fx, ["--slots", "3", "--json"]);
	expect(JSON.parse(r.out).launch.map((l) => l.id)).toEqual(["g1", "r1", "g2"]);
	readOnly(fx);
	writeFileSync(join(fx.repo, ".roundhouse/config.json"), "{ not json");
	r = await dryRun(fx, ["--json"]);
	expect(r.code).toBe(1);
	expect(JSON.parse(r.out).error).toContain(".roundhouse/config.json isn't valid JSON");
}, 60_000);

// 4xhq: the Dashboard's preview names the project it was asked for; another valid project at that path is refused before any
// of its config, state or queue is read, and nothing is offered to confirm. Unscoped, the same checkout previews as before.
test("--checkout refuses another valid project at the path without reading its queue; its own id and no --checkout preview as before", async () => {
	const a = await fixture(), b = await fixture();
	const idOf = (fx) => JSON.parse(readFileSync(join(fx.repo, ".roundhouse/state.json"), "utf8")).id;
	seed(b, [issue("b1", { title: "B's secret issue" })]);
	expect(idOf(a)).not.toBe(idOf(b));
	let r = await dryRun(b, ["--json", "--checkout", idOf(a)]);
	expect(r.code).toBe(1);
	expect(JSON.parse(r.out)).toEqual({ error: expect.stringContaining(`is project ${idOf(b)} now, not ${idOf(a)}: its checkout moved or was replaced. Nothing of it was read.`), refused: "checkout" });
	expect(r.out).not.toContain("B's secret issue");
	r = await dryRun(b, ["--checkout", idOf(a)]);
	expect([r.code, r.out]).toEqual([1, ""]);
	expect(r.err).toContain(`not ${idOf(a)}`);
	expect(b.lines("kata.log")).toEqual([]); // its queue was never listed
	for (const args of [["--json", "--checkout", idOf(b)], ["--json"]])
		expect(JSON.parse((await dryRun(b, args)).out).launch).toEqual([{ role: "generator", id: "b1", title: "B's secret issue" }]);
	readOnly(b);
}, 60_000);

// g0xz: what the loop's settlePublished would close (or ask you about) instead of launching an evaluator.
test("an issue for review whose branch main has, published, is skipped as the loop would settle it, not launched", async () => {
	const fx = await fixture();
	const sha = await gitIn(fx, "rev-parse", "main");
	await gitIn(fx, "branch", "roundhouse/r1", sha); // all of it in main, as after a publish
	mkdirSync(join(fx.state, "published"), { recursive: true });
	writeFileSync(join(fx.state, `published/${sha}.json`), JSON.stringify({ sha, branch: "roundhouse/r1", at: "2026-01-02T00:00:00Z", remote: "origin", push: "disabled" }));
	seed(fx, [issue("r1", { work: "review", metadata: { "intake.done": "done", "work.status": "review", "work.branch": "roundhouse/r1" } }), issue("r2", { work: "review" })]);
	const before = stateOf(fx);
	const r = await dryRun(fx, ["--slots", "2", "--json"]);
	expect(r).toMatchObject({ code: 0, err: "" });
	const out = JSON.parse(r.out);
	expect(out.launch).toEqual([{ role: "evaluator", id: "r2", title: "Issue r2" }]);
	expect(out.skipped).toEqual([{ id: "r1", title: "Issue r1", why: `roundhouse/r1 is in main, published at ${sha.slice(0, 8)} (2026-01-02T00:00:00Z): the loop settles it without another evaluator` }]);
	readOnly(fx);
	expect(stateOf(fx)).toEqual(before);
}, 60_000);

// The pick order and the skips are the picks' (src/loop/next.ts), as --queue reads them: ready, review and rejected issues are
// launched, in-flight ones (review, rejected) first within a priority; triage, blocked, building/reviewing and approved ones are not.
test("launches ready, review and rejected issues, in-flight first within a priority, and skips triage, blocked, building, reviewing and approved ones", async () => {
	const fx = await fixture();
	seed(fx, [
		issue("tri", { priority: 0, metadata: {} }),
		issue("blk", { priority: 0, work: "blocked" }),
		issue("bld", { priority: 0, work: "building" }),
		issue("rvg", { priority: 0, work: "reviewing" }),
		issue("apr", { priority: 0, work: "approved" }),
		issue("rdy", { priority: 1, created_at: "2026-01-01T00:00:00Z" }),
		issue("rej", { priority: 1, work: "rejected", created_at: "2026-01-02T00:00:00Z" }),
		issue("rev", { priority: 1, work: "review", created_at: "2026-01-03T00:00:00Z" }),
	]);
	const out = JSON.parse((await dryRun(fx, ["--slots", "9", "--json"])).out);
	expect(out.launch.map((l) => [l.role, l.id])).toEqual([["generator", "rej"], ["evaluator", "rev"], ["generator", "rdy"]]);
	expect(Object.fromEntries(out.skipped.map((s) => [s.id, s.why]))).toEqual({
		tri: "waiting for intake",
		blk: "blocked: waiting on you",
		bld: "building with no owner",
		rvg: "reviewing with no owner",
		apr: "approved: its pull request has no submitted record; the loop follows it each round, in no slot",
	});
	readOnly(fx);
}, 60_000);

test("with no loop running, leftover records count as startup recovery leaves them: claimed frees its slot and issue, claiming holds neither slot nor launch", async () => {
	const fx = await fixture();
	seed(fx, [issue("x1", { priority: 1, ...owned("t1"), metadata: { "work.run": "t1", "work.status": "building", "intake.done": "exempt" } }), issue("c1", { priority: 1 }), issue("y1", { priority: 2 })]);
	mkdirSync(runsDir(fx), { recursive: true });
	writeFileSync(join(runsDir(fx), "t1.json"), JSON.stringify(claimRecord(fx, { id: "x1", state: "claimed" })));
	writeFileSync(join(runsDir(fx), "t2.json"), JSON.stringify(claimRecord(fx, { runId: "t2", token: "t2", id: "c1", state: "claiming" })));
	const before = stateOf(fx);
	let out = JSON.parse((await dryRun(fx, ["--slots", "1", "--json"])).out);
	expect(out).toMatchObject({ inUse: [], launch: [{ role: "generator", id: "x1", title: "Issue x1" }] });
	expect(out.skipped.map((s) => s.id)).toEqual(["c1", "y1"]);
	expect(stateOf(fx)).toEqual(before);

	// Launching that never typed is freed the same way; a claim no longer the record's isn't launched.
	writeFileSync(join(runsDir(fx), "t1.json"), JSON.stringify(claimRecord(fx, { id: "x1", state: "launching", launch: {} })));
	setKata(fx, (s) => { s.issues.x1.metadata["work.run"] = "other"; });
	out = JSON.parse((await dryRun(fx, ["--slots", "1", "--json"])).out);
	expect(out).toMatchObject({ inUse: [], launch: [{ role: "generator", id: "y1", title: "Issue y1" }] });
	expect(out.skipped).toContainEqual({ id: "x1", title: "Issue x1", why: "owned by generator (building)" });
	readOnly(fx);
}, 60_000);

test("a bad invocation exits 2 with the reason and the usage, running no command", async () => {
	const never = async (cmd) => { throw new Error(`ran ${cmd.join(" ")}`); };
	const exit = async (argv) => {
		const err = [], out = [];
		const code = await main({ argv, cwd: "/", env: {}, run: never, stdout: (t) => out.push(t), stderr: (t) => err.push(t) });
		return { code, err: err.join("\n"), out };
	};
	for (const [argv, why] of [
		[["--dry-run", "--slots", "0"], "--slots takes a whole number, 1 or more, not \"0\"."],
		[["--dry-run", "--slots"], "--slots takes a whole number, 1 or more."],
		[["--dry-run", "--bogus"], "unknown option \"--bogus\"."],
		[["--dry-run", "--now"], "--now goes with --stop."],
		[["--json"], "--json goes with --dry-run."],
		// a control isn't something to preview: refused rather than dropped
		...["--stop", "--pause", "--resume"].map((c) => [["--dry-run", c], "--dry-run takes no --stop, --pause or --resume: it changes nothing."]),
		[["--pause", "--dry-run"], "--dry-run takes no --stop, --pause or --resume: it changes nothing."],
	]) {
		const r = await exit(argv);
		expect([argv, r.code, r.err.startsWith(`${why}\nusage: roundhouse `), r.out]).toEqual([argv, 2, true, []]);
	}
	// --help prints the usage on stdout and exits 0, running no command
	const help = await exit(["--dry-run", "--help"]);
	expect([help.code, help.err, help.out.length, help.out[0]?.startsWith("usage: roundhouse ")]).toEqual([0, "", 1, true]);
});

test("outside a git repository it exits 1 saying so, as { error } for --json", async () => {
	const run = async () => ({ code: 128, out: "", err: "fatal: not a git repository", signal: null, timedOut: false });
	const say = async (argv) => {
		const err = [], out = [];
		const code = await main({ argv, cwd: "/", env: {}, run, stdout: (t) => out.push(t), stderr: (t) => err.push(t) });
		return { code, err, out };
	};
	expect(await say(["--dry-run"])).toEqual({ code: 1, err: ["Run roundhouse inside the project's git repository."], out: [] });
	expect(await say(["--dry-run", "--json"])).toEqual({ code: 1, err: [], out: [JSON.stringify({ error: "Run roundhouse inside the project's git repository." })] });
});

test("run records the loop would refuse to start on make it exit 1, naming them (a path under HOME with ~ for --json), and nothing is changed", async () => {
	const fx = await fixture();
	mkdirSync(runsDir(fx), { recursive: true });
	writeFileSync(join(runsDir(fx), "bad.json"), "{");
	const before = stateOf(fx);
	const r = await dryRun(fx, []);
	expect(r.code).toBe(1);
	expect(r.out).toBe("");
	expect(r.err).toContain(`Unreadable run records (the loop would refuse to start):\n  ${join(runsDir(fx), "bad.json")}`);

	const out = [];
	const code = await main({ argv: ["--dry-run", "--json"], cwd: fx.repo, env: fx.env, run: fx.loopRun, stdout: (t) => out.push(t), stderr: () => {} });
	expect(code).toBe(1);
	expect(JSON.parse(out[0]).error).toContain(`\n  ${join(runsDir(fx), "bad.json").replace(fx.env.HOME, "~")}`);
	expect(stateOf(fx)).toEqual(before);
	readOnly(fx);
});
