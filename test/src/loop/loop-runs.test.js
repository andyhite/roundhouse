// What the loop decides, run in-process: Runs (roundhouse run --issue): one issue delegated to the repo's one loop, outside
// its own scheduling and its slots, and the starts it refuses.
// Run on test/support/loop-harness.js (startLoop with the fixture's fake commands and a fake clock; no process starts); the shared
// helpers are test/support/loop-helpers.js's. What only a process shows is test/integration/cli.test.js's.
import { afterAll, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startLoop as start } from "../../../src/loop/loop.ts";
import { activateScope, controlScope, createScope, dropScope, readScopes, reserveMember, scopeFile, takeScope } from "../../../src/loop/scopes.ts";
import { issuesKey } from "../../../src/tower/issues.ts";
import { towerView } from "../../../src/tower/tower-view.ts";
import { cli, fixture, startLoop, status } from "../../support/loop-harness.js";
import { claimRecord, cleanup, exited, concurrent as test, runsDir, setKata, waitFor, within } from "../../support/loop-fixture.js";

afterAll(() => cleanup());

const issue = (id, over = {}) => ({ short_id: id, title: `Issue ${id}`, status: "open", labels: [], owner: null, priority: 1, created_at: "2026-01-01T00:00:00Z", metadata: { "intake.done": "done", "work.status": "ready" }, comments: [], ...over });
const issues = (fx) => JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues;
const statusDir = (fx) => fx.state;
const ended = (fx) => { const d = join(statusDir(fx), "scopes/ended"); return existsSync(d) ? readdirSync(d).map((n) => JSON.parse(readFileSync(join(d, n), "utf8"))) : []; };
const claims = (fx, id) => fx.count("kata.log", new RegExp(`\\bclaim ${id} --if-unowned`));

// `roundhouse run --session pane <args>` in this process while loop runs: its signal (SIGUSR2) reaches that loop.
async function hand(fx, loop, args) {
	const out = [], err = [];
	const h = start({ argv: ["run", "--session", "pane", ...args], cwd: fx.repo, env: fx.env, run: fx.loopRun, spawn: fx.loopSpawn, clock: fx.clock, exit: () => {},
		kill: (pid, signal) => loop.handle.signal(signal), stdout: (t) => out.push(String(t)), stderr: (t) => err.push(String(t?.stack ?? t)) });
	const code = await fx.track(within(h.exited, 15_000, `run ${args.join(" ")}`));
	return { code, out: out.join("\n"), err: err.join("\n") };
}

test("with no loop running, a Run starts the loop with its scheduling off, takes its issue through generator and evaluator to closed on the Run's models, touches no other issue and exits", async () => {
	const fx = await fixture();
	setKata(fx, (s) => {
		s.issues.g1.priority = 2; // the loop's own pick would be g2
		s.issues.g2 = issue("g2");
		s.issues.g3 = issue("g3", { metadata: {} }); // new: intake would take it
	});
	writeFileSync(fx.f("evaluate-g1"), "close");
	const loop = startLoop(fx, ["--issue", "g1", "--evaluator-model", "good/eval"]);
	await waitFor(fx, "g1's generator", () => existsSync(fx.f("omp-g1.started")));
	const s = await status(fx);
	expect(s).toMatchObject({ running: true, continuous: false, slots: 0, runs: [{ issue: "g1", kind: "issue", models: { generator: null, evaluator: "good/eval" }, plan: { integration: "issue", publish: "merge", base: "main" }, sessions: [{ id: "g1", role: "generator" }] }] });
	expect(fx.lines("probe.log")).toContain("good/eval"); // the Run's model is probed before anything is claimed
	fx.release("g1");
	await waitFor(fx, "the generator's run finalized", () => fx.jsonl().length === 1);
	fx.release("g1");
	expect(await exited(fx, loop, "the loop to exit once its Run is over")).toBe(0);

	const runId = s.runs[0].id;
	expect(fx.jsonl().map((r) => [r.id, r.role, r.exit, r.model, r.scope])).toEqual([["g1", "generator", 0, null, runId], ["g1", "evaluator", 0, "good/eval", runId]]);
	expect(issues(fx).g1).toMatchObject({ status: "closed", owner: null });
	expect(ended(fx)).toMatchObject([{ id: runId, issue: "g1", outcome: { status: "closed", reason: "done" } }]);
	expect(existsSync(scopeFile(statusDir(fx), "g1"))).toBe(false);
	// nothing outside the Run: no claim or session on g2, no intake of g3
	expect(issues(fx).g2).toMatchObject({ owner: null, metadata: { "work.status": "ready" } });
	expect(claims(fx, "g2")).toBe(0);
	expect(existsSync(fx.f("omp-g2.started"))).toBe(false);
	expect(issues(fx).g3.metadata).toEqual({});
	expect(loop.out).toContain("No Run is left");
	// its receipt on stdout (the Project view settles the start on it), naming the Run that ran
	expect(loop.out).toContain(`Run ${runId} of g1: generator on the project's model, evaluator on good/eval, issue integration, merge into main. This process is the repo's loop now, its scheduling off: it runs in none of its slots.`);
	expect(existsSync(fx.lockDir)).toBe(false);
}, 90_000);

test("a Run handed to a loop whose slots are all taken launches at once beside them, and the loop's own next issue still waits for a slot", async () => {
	const fx = await fixture();
	setKata(fx, (s) => { s.issues.g2 = issue("g2", { priority: 3 }); s.issues.g3 = issue("g3", { priority: 2 }); });
	writeFileSync(fx.f("linger-g1"), "");
	writeFileSync(fx.f("linger-g2"), "");
	const loop = startLoop(fx, ["--slots", "1"]);
	await waitFor(fx, "g1 in the loop's one slot", () => existsSync(fx.f("omp-g1.started")));

	const r = await hand(fx, loop, ["--issue", "g2", "--generator-model", "good/gen"]);
	expect(r).toMatchObject({ code: 0, out: expect.stringContaining(`Handed to loop ${process.pid}: it runs in none of its slots.`) });
	// the Run shares the loop's collision check: with no answer on overlap it waits for g1, and goes once the model says none
	await waitFor(fx, "g2's Run held for g1", () => loop.out.includes("g2  waits for g1"));
	expect(existsSync(fx.f("omp-g2.started"))).toBe(false);
	writeFileSync(fx.f("judge.answer"), JSON.stringify({ overlap: 0 }));
	await waitFor(fx, "g2's Run session", () => existsSync(fx.f("omp-g2.started")));
	expect(readFileSync(fx.f("omp-g2.argv"), "utf8")).toContain("--model\ngood/gen\n");
	const running = loop.handle.state().running;
	expect(running.map((t) => [t.id, Boolean(t.scope)])).toEqual([["g1", false], ["g2", true]]);
	const s = await status(fx);
	expect(s).toMatchObject({ continuous: true, slots: 1, idle: null, runs: [{ issue: "g2", sessions: [{ id: "g2", role: "generator", state: "running" }] }] });
	// a second Run of g2 is refused, and so is one of an issue the loop holds
	expect(await hand(fx, loop, ["--issue", "g2"])).toMatchObject({ code: 1, err: expect.stringContaining("No Run started: g2 is held by a generator run of the loop (running)") });
	expect(await hand(fx, loop, ["--issue", "g1"])).toMatchObject({ code: 1, err: expect.stringContaining("g1 is held by a generator run of the loop") });
	await fx.assertQuiet(3, "g3 launched beside the Run", () => !existsSync(fx.f("omp-g3.started")));

	loop.stop();
	fx.release("g1");
	fx.release("g2");
	expect(await exited(fx, loop, "the drained loop to exit")).toBe(0);
	expect(claims(fx, "g3")).toBe(0);
	expect(existsSync(scopeFile(statusDir(fx), "g2"))).toBe(true); // a stop drains the loop; the Run stays for the next one
}, 90_000);

test("a Run is refused before anything is claimed or saved: unknown, owned, waiting on you, not ready, held by a run record, or already active", async () => {
	const fx = await fixture();
	const refused = async (args, why) => {
		const loop = startLoop(fx, args);
		expect(await exited(fx, loop, `the refusal of ${args.join(" ")}`)).toBe(1);
		expect(loop.err).toContain(`No Run started: ${why}`);
		expect(existsSync(fx.lockDir)).toBe(false);
	};
	await refused(["--issue", "zz"], "zz isn't an open issue");
	setKata(fx, (s) => { Object.assign(s.issues.g1, { owner: "generator", metadata: { ...s.issues.g1.metadata, "work.status": "building" } }); });
	await refused(["--issue", "g1"], "g1 can't run now: owned by generator (building)");
	setKata(fx, (s) => { Object.assign(s.issues.g1, { owner: null, metadata: { "intake.done": "done", "work.status": "ready", "work.attention": "needs-human" } }); });
	await refused(["--issue", "g1"], "g1 can't run now: waiting on you");
	setKata(fx, (s) => { s.issues.g1.metadata["work.attention"] = "ok"; s.issues.g2 = issue("g2", { blocks: [{ short_id: "g1" }] }); });
	await refused(["--issue", "g1"], "g1 can't run now: not ready: blocked by g2");
	setKata(fx, (s) => { delete s.issues.g2; });
	mkdirSync(runsDir(fx), { recursive: true });
	writeFileSync(join(runsDir(fx), "t1.json"), JSON.stringify(claimRecord(fx, { state: "blocked", reason: "left for you" })));
	await refused(["--issue", "g1"], "g1 is held by a generator run of the loop (blocked)");
	rmSync(join(runsDir(fx), "t1.json"));
	const other = createScope(statusDir(fx), { issue: "g1", models: { generator: null, evaluator: null }, plan: { integration: "issue", publish: "merge", base: "main" } });
	await refused(["--issue", "g1"], "a Run of g1 is already active");
	expect(JSON.parse(readFileSync(scopeFile(statusDir(fx), "g1"), "utf8")).id).toBe(other.id); // the active one is left as it was

	expect(fx.count("kata.log", /\b(claim|unassign)\b/)).toBe(0);
	expect(issues(fx).g1).toMatchObject({ owner: null, metadata: { "work.status": "ready" } });
	expect(fx.lines("tern.log").filter((l) => l.startsWith("tern new"))).toEqual([]);
}, 90_000);

test("--checkout binds a Run start, a Run's control and a boost to the checkout's identity: another project at this path is refused before anything is read, claimed or saved; its own goes on", async () => {
	const fx = await fixture();
	const own = JSON.parse(readFileSync(join(fx.repo, ".roundhouse/state.json"), "utf8")).id, other = "33333333-3333-4333-8333-333333333333";
	const swapped = ` is project ${own}, not ${other}: its checkout moved or was replaced. Nothing was started or changed. Point ${other} at where its checkout is now (roundhouse projects set <project> --path <dir>), then try again.`;
	const loop = startLoop(fx, ["--issue", "g1", "--checkout", other]);
	expect(await exited(fx, loop, "the swapped Run start's refusal")).toBe(1);
	expect(loop.err).toContain(swapped);
	const boost = ["--boost", "--batch", "--expect", "g1", "--plan", "0123456789abcdef"];
	for (const args of [["--run", "r1", "--pause"], boost]) expect(await cli(fx, [...args, "--checkout", other])).toMatchObject({ code: 1, err: expect.stringContaining(swapped) });
	expect(fx.count("kata.log", /./)).toBe(0); // kata never asked
	expect(["scopes", "boosts", "start-error.json"].filter((n) => existsSync(join(statusDir(fx), n)))).toEqual([]);
	expect(existsSync(fx.lockDir)).toBe(false);
	// its own identity: each goes on to its own checks
	const own1 = startLoop(fx, ["--issue", "zz", "--checkout", own]);
	expect(await exited(fx, own1, "the unknown issue's refusal")).toBe(1);
	expect(own1.err).toContain("No Run started: zz isn't an open issue");
	expect(await cli(fx, ["--run", "r1", "--pause", "--checkout", own])).toMatchObject({ code: 1, err: expect.stringContaining("Run r1 not changed") });
	expect(await cli(fx, [...boost, "--checkout", own])).toMatchObject({ code: 1, err: expect.stringContaining("No slots added: no loop is running.") });
}, 90_000);

test("a Run whose launch fails gives its claim back and stays active; one stopped during startup saves nothing and claims nothing", async () => {
	const fx = await fixture();
	writeFileSync(fx.f("refuse-new"), "");
	const loop = startLoop(fx, ["--issue", "g1"]);
	await waitFor(fx, "the failed launch", () => claims(fx, "g1") === 1 && issues(fx).g1.owner === null && loop.out.includes("can't start generator g1"));
	expect(issues(fx).g1.metadata["work.status"]).toBe("ready");
	loop.stop();
	expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	expect(fx.records()).toEqual([]);
	expect(existsSync(scopeFile(statusDir(fx), "g1"))).toBe(true); // the next loop runs it

	const fy = await fixture();
	writeFileSync(fy.f("probe-hold"), ""); // the Run's model probe waits: startup is in flight
	const held = startLoop(fy, ["--issue", "g1", "--model", "good/m"]);
	await waitFor(fy, "the loop to hold the lock", () => existsSync(fy.lockDir));
	held.stop();
	rmSync(fy.f("probe-hold"));
	expect(await exited(fy, held, "the stopped start to exit")).toBe(0);
	expect(existsSync(scopeFile(statusDir(fy), "g1"))).toBe(false);
	expect(claims(fy, "g1")).toBe(0);
	expect(issues(fy).g1).toMatchObject({ owner: null, metadata: { "work.status": "ready" } });
}, 90_000);

test("a Run that starts between the loop's pick and its claim keeps the issue: the loop gives up its claim before making it, and the Run claims it once", async () => {
	const fx = await fixture();
	setKata(fx, (s) => { s.issues.g2 = issue("g2", { priority: 2 }); });
	writeFileSync(fx.f("judge.answer"), JSON.stringify({ overlap: 0 })); // g1's Run and g2 side by side
	writeFileSync(fx.f("linger-g1"), "");
	let scope = null;
	const run = fx.loopRun;
	// The Run is saved right after the loop's first pick reads kata ready, before its claim: as a run --issue would race it.
	fx.loopRun = async (cmd, opts) => {
		const r = await run(cmd, opts);
		if (!scope && cmd[0] === "kata" && cmd[1] === "ready") scope = createScope(statusDir(fx), { issue: "g1", models: { generator: null, evaluator: null }, plan: { integration: "issue", publish: "merge", base: "main" } });
		return r;
	};
	const loop = startLoop(fx, ["--slots", "1"]);
	await waitFor(fx, "g1 under the Run", () => loop.handle.state?.().running.some((t) => t.id === "g1" && t.scope === scope?.id && t.state === "running"));
	await waitFor(fx, "g2 in the loop's slot", () => existsSync(fx.f("omp-g2.started")));
	expect(claims(fx, "g1")).toBe(1);
	loop.stop();
	fx.release("g1");
	fx.release("g2");
	expect(await exited(fx, loop, "the drained loop to exit")).toBe(0);
}, 90_000);

// `roundhouse run --session pane <args>` against loop, its commands through cliRun(cmd, opts, run) where run is the fixture's.
// Untracked, unlike hand: the hook may wait for the loop (waitFor moves its clock) while this start is mid-way.
async function handVia(fx, loop, args, cliRun) {
	const out = [], err = [], run = fx.loopRun;
	const h = start({ argv: ["run", "--session", "pane", ...args], cwd: fx.repo, env: fx.env, run: (cmd, opts) => cliRun(cmd, opts, run), spawn: fx.loopSpawn, clock: fx.clock, exit: () => {},
		kill: (pid, signal) => loop.handle.signal(signal), stdout: (t) => out.push(String(t)), stderr: (t) => err.push(String(t?.stack ?? t)) });
	const code = await within(h.exited, 30_000, `run ${args.join(" ")}`);
	return { code, out: out.join("\n"), err: err.join("\n") };
}
const scopesDir = (fx) => join(statusDir(fx), "scopes");
const afterScope = (fx) => (cmd) => cmd[0] === "kata" && cmd[1] === "list" && existsSync(scopeFile(statusDir(fx), "g2"));

test("an issue Run is private until its start's last checks pass: an owner round between its save and its second read claims nothing, and the handed Run then runs once, its models holding through review", async () => {
	const fx = await fixture();
	setKata(fx, (s) => { s.issues.g2 = issue("g2", { priority: 3 }); });
	writeFileSync(fx.f("judge.answer"), JSON.stringify({ overlap: 0 })); // the Run beside g1
	writeFileSync(fx.f("linger-g1"), "");
	writeFileSync(fx.f("evaluate-g2"), "close");
	const loop = startLoop(fx, ["--slots", "1"]);
	await waitFor(fx, "g1 in the loop's one slot", () => existsSync(fx.f("omp-g1.started")));

	let ticked = false;
	const r = await handVia(fx, loop, ["--issue", "g2", "--generator-model", "good/gen", "--evaluator-model", "good/eval"], async (cmd, opts, run) => {
		if (!ticked && afterScope(fx)(cmd)) { // the owner's admission tick, between the save and the second read
			ticked = true;
			expect(readScopes(statusDir(fx))).toMatchObject({ scopes: [], starting: [{ issue: "g2" }] });
			loop.handle.signal("SIGUSR2");
			await fx.assertQuiet(3, "g2 launched under a starting Run", () => !existsSync(fx.f("omp-g2.started")));
		}
		return run(cmd, opts);
	});
	expect(ticked).toBe(true);
	expect(r).toMatchObject({ code: 0, out: expect.stringContaining(`Handed to loop ${process.pid}`) });
	expect(r.err).toBe("");
	await waitFor(fx, "g2's generator", () => existsSync(fx.f("omp-g2.started")));
	expect(readFileSync(fx.f("omp-g2.argv"), "utf8")).toContain("--model\ngood/gen\n");
	const scope = JSON.parse(readFileSync(scopeFile(statusDir(fx), "g2"), "utf8"));
	expect(scope.models).toEqual({ generator: "good/gen", evaluator: "good/eval" });
	fx.release("g2");
	await waitFor(fx, "g2's generator finalized", () => fx.jsonl().filter((x) => x.id === "g2").length === 1);
	fx.release("g2");
	await waitFor(fx, "g2's evaluator finalized", () => fx.jsonl().filter((x) => x.id === "g2").length === 2);
	expect(fx.jsonl().filter((x) => x.id === "g2").map((x) => [x.role, x.model, x.scope])).toEqual([["generator", "good/gen", scope.id], ["evaluator", "good/eval", scope.id]]);
	expect(claims(fx, "g2")).toBe(2); // one claim per role: exactly one launch of each
	expect(fx.lines("tern.log").filter((l) => l.startsWith("tern new") && l.includes("g2-")).length).toBe(2);
	expect(issues(fx).g2).toMatchObject({ status: "closed" });
	expect(ended(fx)).toMatchObject([{ id: scope.id, issue: "g2", outcome: { status: "closed" } }]);
	expect(readdirSync(scopesDir(fx)).filter((n) => n !== "ended")).toEqual([]);
	loop.stop();
	fx.release("g1");
	expect(await exited(fx, loop, "the drained loop to exit")).toBe(0);
}, 90_000);

// The reviewed loop replaced while a start reads Kata: owner.json names a new lock generation (its run). Returns the undo.
const replaceOwner = (fx) => {
	const f = join(fx.lockDir, "owner.json"), was = readFileSync(f, "utf8");
	writeFileSync(f, JSON.stringify({ ...JSON.parse(was), run: Number(JSON.parse(was).run) + 1 }));
	return () => writeFileSync(f, was);
};

test("a loop replaced or draining while an issue Run's start reads Kata refuses it: the Run is withdrawn, nothing is claimed or launched, and no other loop is named as having it", async () => {
	const fx = await fixture();
	setKata(fx, (s) => { s.issues.g2 = issue("g2", { priority: 3 }); });
	writeFileSync(fx.f("linger-g1"), "");
	const loop = startLoop(fx, ["--slots", "1"]);
	await waitFor(fx, "g1 in the loop's one slot", () => existsSync(fx.f("omp-g1.started")));
	// replaced at the second eligibility read, after the Run was saved
	let undo = null;
	const r = await handVia(fx, loop, ["--issue", "g2"], async (cmd, opts, run) => {
		if (!undo && afterScope(fx)(cmd)) undo = replaceOwner(fx);
		return run(cmd, opts);
	});
	undo();
	expect(r).toMatchObject({ code: 1, out: "", err: expect.stringContaining(`No Run started: the repo's loop changed while the Run was being started (loop ${process.pid} then, loop ${process.pid} now): start it again.`) });
	expect(readdirSync(scopesDir(fx))).toEqual([]);
	// replaced at the first read (kata ready), before anything was saved
	undo = null;
	const early = await handVia(fx, loop, ["--issue", "g2"], async (cmd, opts, run) => {
		if (!undo && cmd[0] === "kata" && cmd[1] === "ready") undo = replaceOwner(fx);
		return run(cmd, opts);
	});
	undo();
	expect(early).toMatchObject({ code: 1, out: "", err: expect.stringContaining("changed while the Run was being started") });
	expect(readdirSync(scopesDir(fx))).toEqual([]);
	loop.handle.signal("SIGUSR2");
	await fx.assertQuiet(3, "g2 launched after its Run was withdrawn", () => !existsSync(fx.f("omp-g2.started")));
	expect(claims(fx, "g2")).toBe(0);
	// stopped (draining) during the second read: refused the same way
	let stopped = false;
	const drained = await handVia(fx, loop, ["--issue", "g2"], async (cmd, opts, run) => {
		if (!stopped && afterScope(fx)(cmd)) {
			stopped = true;
			loop.stop();
			await waitFor(fx, "the loop to draw draining", () => JSON.parse(readFileSync(join(fx.lockDir, "board.json"), "utf8")).draining === true);
		}
		return run(cmd, opts);
	});
	expect(drained).toMatchObject({ code: 1, out: "", err: expect.stringContaining(`No Run started: loop ${process.pid} is draining. Start the Run once it has exited.`) });
	expect(readdirSync(scopesDir(fx))).toEqual([]);
	fx.release("g1");
	expect(await exited(fx, loop, "the drained loop to exit")).toBe(0);
	expect(claims(fx, "g2")).toBe(0);
}, 90_000);

test("a loop replaced while an epic Run's start reads its issues refuses it: the Run and every reservation are withdrawn and nothing under it is claimed", async () => {
	const fx = await fixture();
	setKata(fx, (s) => { s.issues.w1 = issue("w1", { priority: 3 }); for (const id of ["a1", "a3"]) s.issues[id] = issue(id, { parent: "w1", priority: 3 }); });
	writeFileSync(fx.f("linger-g1"), "");
	const loop = startLoop(fx, ["--slots", "1"]);
	await waitFor(fx, "g1 in the loop's one slot", () => existsSync(fx.f("omp-g1.started")));
	let undo = null;
	const r = await handVia(fx, loop, ["--epic", "w1"], async (cmd, opts, run) => {
		if (!undo && readsW1(fx, cmd)) undo = replaceOwner(fx);
		return run(cmd, opts);
	});
	undo();
	expect(r).toMatchObject({ code: 1, out: "", err: expect.stringContaining("No Run started: the repo's loop changed while the Run was being started") });
	expect(readdirSync(scopesDir(fx))).toEqual([]);
	loop.handle.signal("SIGUSR2");
	await fx.assertQuiet(3, "a member launched after the Run was withdrawn", () => !["a1", "a3"].some((id) => existsSync(fx.f(`omp-${id}.started`))));
	expect([claims(fx, "a1"), claims(fx, "a3"), claims(fx, "w1")]).toEqual([0, 0, 0]);
	loop.stop();
	fx.release("g1");
	expect(await exited(fx, loop, "the drained loop to exit")).toBe(0);
}, 90_000);

test("a Run refused at its second read, with no claim under it, is withdrawn: nothing is claimed or launched and no scope file is left", async () => {
	const fx = await fixture();
	setKata(fx, (s) => { s.issues.g2 = issue("g2", { priority: 3 }); });
	writeFileSync(fx.f("linger-g1"), "");
	const loop = startLoop(fx, ["--slots", "1"]);
	await waitFor(fx, "g1 in the loop's one slot", () => existsSync(fx.f("omp-g1.started")));
	const r = await handVia(fx, loop, ["--issue", "g2"], async (cmd, opts, run) => {
		if (afterScope(fx)(cmd)) setKata(fx, (s) => { Object.assign(s.issues.g2, { owner: "generator", metadata: { ...s.issues.g2.metadata, "work.status": "building" } }); });
		return run(cmd, opts);
	});
	expect(r).toMatchObject({ code: 1, err: expect.stringContaining("No Run started: g2 can't run now: owned by generator (building)") });
	expect(readdirSync(scopesDir(fx))).toEqual([]);
	loop.handle.signal("SIGUSR2");
	await fx.assertQuiet(3, "g2 launched after its Run was withdrawn", () => !existsSync(fx.f("omp-g2.started")));
	expect(claims(fx, "g2")).toBe(0);
	loop.stop();
	fx.release("g1");
	expect(await exited(fx, loop, "the drained loop to exit")).toBe(0);
});

test("a Run's take and its withdrawal decide once, whichever comes first: a withdrawn Run refuses the claim, a taken one stays", async () => {
	const fx = await fixture();
	const dir = statusDir(fx), save = () => createScope(dir, { issue: "g2", models: { generator: null, evaluator: null }, plan: { integration: "issue", publish: "merge", base: "main" } });
	const withdrawn = save();
	expect(dropScope(dir, withdrawn)).toBe(true);
	expect(takeScope(dir, withdrawn)).toBe(false); // its file is gone: the claim backs out
	expect(readdirSync(scopesDir(fx))).toEqual([]);
	const taken = save();
	expect(takeScope(dir, taken)).toBe(true);
	expect(takeScope(dir, taken)).toBe(true); // the evaluator's claim under the same Run
	expect(dropScope(dir, taken)).toBe(false); // the loop holds it: the start reports it started
	expect(JSON.parse(readFileSync(scopeFile(dir, "g2"), "utf8")).id).toBe(taken.id);
});

test("an epic Run's start refused after reserving is withdrawn with every member, unless the loop already claimed one under it: then all its members stay", async () => {
	const fx = await fixture();
	const dir = statusDir(fx), save = (issue) => createScope(dir, { kind: "epic", issue, models: { generator: null, evaluator: null }, plan: { integration: "issue", publish: "merge", base: "main" } });
	const withdrawn = save("e1");
	for (const m of ["m1", "m2"]) expect(reserveMember(dir, withdrawn, m)).toBe(null);
	expect(dropScope(dir, withdrawn)).toBe(true);
	expect(takeScope(dir, { id: withdrawn.id, issue: "m1" })).toBe(false); // the member is gone: the claim backs out
	expect(readdirSync(scopesDir(fx))).toEqual([]);
	const started = save("e2");
	for (const m of ["m3", "m4"]) expect(reserveMember(dir, started, m)).toBe(null);
	const taken = activateScope(dir, started); // only an active Run is claimed under
	expect(takeScope(dir, { id: taken.id, issue: "m3" })).toBe(true);
	expect(dropScope(dir, taken)).toBe(false);
	expect(readScopes(dir).scopes.find((s) => s.id === taken.id).members).toEqual(["m3", "m4"]);
});

// An epic Run's start under a live loop, w1 over a1 (free) and a2 (in an issue Run): the loop's slot holds g1.
async function startingEpic() {
	const fx = await fixture();
	setKata(fx, (s) => { s.issues.w1 = issue("w1", { priority: 3 }); for (const id of ["a1", "a2"]) s.issues[id] = issue(id, { parent: "w1", priority: 3 }); });
	for (const id of ["g1", "a2"]) writeFileSync(fx.f(`linger-${id}`), "");
	writeFileSync(fx.f("judge.answer"), JSON.stringify({ overlap: 0 }));
	const a2 = createScope(statusDir(fx), { issue: "a2", models: { generator: null, evaluator: null }, plan: { integration: "issue", publish: "merge", base: "main" } });
	const loop = startLoop(fx, ["--slots", "1"]);
	await waitFor(fx, "g1 in the loop's slot, a2 in its Run", () => ["g1", "a2"].every((id) => existsSync(fx.f(`omp-${id}.started`))));
	const done = async () => { loop.stop(); for (const id of ["g1", "a2"]) fx.release(id); expect(await exited(fx, loop, "the drained loop to exit")).toBe(0); };
	return { fx, loop, a2, done };
}
const readsW1 = (fx, cmd) => cmd[0] === "kata" && cmd[1] === "show" && cmd[2] === "w1" && existsSync(scopeFile(statusDir(fx), "w1"));

test("an epic Run's start is private while it reserves: an owner round during its read of the issues launches nothing, and a start refused for an issue another Run holds leaves nothing reserved, claimed or published", async () => {
	const { fx, loop, a2, done } = await startingEpic();
	let ticked = false;
	const r = await handVia(fx, loop, ["--epic", "w1"], async (cmd, opts, run) => {
		if (!ticked && readsW1(fx, cmd)) {
			ticked = true;
			expect(readScopes(statusDir(fx)).scopes.map((s) => s.issue)).toEqual(["a2"]); // w1 is saved, but not active
			loop.handle.signal("SIGUSR2");
			await fx.assertQuiet(3, "a1 launched under a starting Run", () => !existsSync(fx.f("omp-a1.started")));
		}
		return run(cmd, opts);
	});
	expect(ticked).toBe(true);
	expect(r).toMatchObject({ code: 1, err: expect.stringContaining(`No Run started: w1 overlaps other Runs, so none of its issues was taken: a2 (Run ${a2.id} of a2)`) });
	expect(scopeNames(fx)).toEqual(["a2.json"]);
	loop.handle.signal("SIGUSR2");
	await fx.assertQuiet(2, "a1 launched after the refusal", () => !existsSync(fx.f("omp-a1.started")));
	expect([claims(fx, "a1"), claims(fx, "w1")]).toEqual([0, 0]);
	expect(loop.out).not.toContain("joins the Run of w1");
	expect((await status(fx)).runs.map((s) => s.issue)).toEqual(["a2"]);
	await done();
}, 90_000);

test("an epic Run's start whose read of its issues fails, or that a second start of it races, is refused whole; one cut off mid-start is withdrawn by the loop with what it reserved, and none of them runs anything", async () => {
	const { fx, loop, done } = await startingEpic();
	let second = null;
	const r = await handVia(fx, loop, ["--epic", "w1"], async (cmd, opts, run) => {
		if (!readsW1(fx, cmd)) return run(cmd, opts);
		second ??= await handVia(fx, loop, ["--epic", "w1"], (c, o, rr) => rr(c, o)); // racing start: w1 is already saved
		return { code: 1, out: "", err: "kata is down", signal: null, timedOut: false };
	});
	expect(second).toMatchObject({ code: 1, err: expect.stringContaining("No Run started: a Run of w1 is already active") });
	expect(r).toMatchObject({ code: 1, err: expect.stringContaining("No Run started: can't read the issues under w1") });
	expect(scopeNames(fx)).not.toContain("w1.json");

	// a start cut off after reserving a1: its process is gone, so the loop withdraws it and a1 goes back to nobody's
	const cut = createScope(statusDir(fx), { kind: "epic", issue: "w1", models: { generator: null, evaluator: null }, plan: { integration: "issue", publish: "merge", base: "main" }, workers: 1 }, Date.now(), 2 ** 30);
	expect(reserveMember(statusDir(fx), cut, "a1")).toBeNull();
	loop.handle.signal("SIGUSR2");
	await waitFor(fx, "the cut-off start withdrawn", () => loop.out.includes(`Run ${cut.id}'s start was cut off: withdrawn`));
	expect(scopeNames(fx).filter((n) => ["w1.json", "a1.json"].includes(n))).toEqual([]);
	expect(loop.out).not.toContain("joins the Run of w1");
	expect(fx.jsonl().some((rec) => rec.scope === cut.id)).toBe(false);
	await done();
}, 90_000);

test("an epic Run is saved starting, its members kept but never admitted, until its start activates it", async () => {
	const fx = await fixture();
	const dir = statusDir(fx);
	const s = createScope(dir, { kind: "epic", issue: "e1", models: { generator: null, evaluator: null }, plan: { integration: "issue", publish: "merge", base: "main" }, workers: 1 });
	expect(reserveMember(dir, s, "m1")).toBeNull();
	expect(readScopes(dir)).toMatchObject({ scopes: [], starting: [{ id: s.id }] });
	const active = activateScope(dir, s);
	expect(active.starting).toBeUndefined();
	expect(readScopes(dir)).toMatchObject({ scopes: [{ id: s.id, members: ["m1"] }], starting: [] });
});
// ── epic Runs (run --epic) ──────────────────────────────────────────────────────────────────────
// WEB-142 · Account recovery, the redesign's day-job scenario: a parent publishing as one epic over two independent issues
// (a1, a2), one held for you (h1), one blocked by an issue outside it (b1, by x1) and one that waits for a1 (r1).
function web142(s) {
	s.issues.w1 = issue("w1", { title: "WEB-142 · Account recovery", metadata: { "intake.done": "done", "work.status": "ready", "publication.integration": "epic" } });
	for (const id of ["a1", "a2", "b1", "r1"]) s.issues[id] = issue(id, { parent: "w1" });
	s.issues.h1 = issue("h1", { parent: "w1", metadata: { "intake.done": "done", "work.status": "ready", "work.attention": "needs-human" } });
	s.issues.x1 = issue("x1", { title: "External template approval", blocks: [{ short_id: "b1" }] });
	s.issues.a1.blocks = [{ short_id: "r1" }];
}
// id through its generator and its evaluator to closed: each of its sessions waits for a release.
const finish = (fx, id) => {
	writeFileSync(fx.f(`evaluate-${id}`), "close");
	return waitFor(fx, `${id} closed`, () => { if (!existsSync(fx.f(`release-${id}`))) fx.release(id); return issues(fx)[id].status === "closed"; });
};
const sessions = (loop) => (loop.handle.state?.().running ?? []).map((t) => [t.id, t.role, t.scope ?? null]);
const scopeNames = (fx) => readdirSync(join(statusDir(fx), "scopes")).filter((n) => n.endsWith(".json")).sort();

test("WEB-142 with two workers: independent issues run side by side, an issue added under it joins and one moved away is skipped; a held issue and one blocked from outside wait with no worker held, the outside issue is never taken, and the epic publishes once, after all of them", async () => {
	const fx = await fixture();
	setKata(fx, web142); // g1 (the fixture's) is ready outside the epic
	writeFileSync(fx.f("judge.answer"), JSON.stringify({ overlap: 0 })); // a1 and a2 don't collide
	for (const id of ["a1", "a2"]) writeFileSync(fx.f(`linger-${id}`), "");
	const merges = [];
	fx.programs.set(process.execPath, (args) => { // the epic's one publication: main takes the branch's head
		merges.push(args.slice(1));
		const tip = args[args.indexOf("--verified") + 1];
		fx.r.refs.set("main", tip);
		return { code: 0, out: `Published ${args[2]} at ${tip} to main.\nPUSHED: ${tip}`, err: "", signal: null, timedOut: false };
	});
	const loop = startLoop(fx, ["--epic", "w1", "--workers", "2"]);
	await waitFor(fx, "a1 and a2 side by side", () => ["a1", "a2"].every((id) => existsSync(fx.f(`omp-${id}.started`))));
	const s = await status(fx), runId = s.runs[0].id;
	expect(s).toMatchObject({ continuous: false, slots: 0, runs: [{ kind: "epic", issue: "w1", workers: 2, members: ["a1", "a2", "b1", "h1", "r1"], plan: { integration: "epic", root: true, branch: "epic/w1" } }] });
	expect(sessions(loop)).toEqual([["a1", "generator", runId], ["a2", "generator", runId]]);

	// live membership: p1 with n1 under it is added, r1 moves away before it is ever ready
	setKata(fx, (k) => { k.issues.p1 = issue("p1", { parent: "w1" }); k.issues.n1 = issue("n1", { parent: "p1" }); delete k.issues.r1.parent; });
	await waitFor(fx, "n1 to join and r1 to leave", () => loop.out.includes("n1  joins the Run of w1") && loop.out.includes("r1  is no longer under w1"));
	expect((await status(fx)).runs[0].members).toEqual(["a1", "a2", "b1", "h1", "n1", "p1"]);
	await fx.assertQuiet(2, "a third session beside two workers", () => !existsSync(fx.f("omp-n1.started")));

	await finish(fx, "a1");
	// a1's work is integrated into the epic's branch (as its evaluator's merge would), so the epic has something to publish
	const base = fx.r.refs.get("epic/w1"), tip = "e".repeat(40);
	fx.r.commits.set(tip, { parent: base, message: "a1", files: fx.r.files(base) });
	fx.r.refs.set("epic/w1", tip);
	for (const id of ["a2", "n1", "p1"]) await finish(fx, id); // p1 runs once n1, the only issue under it, is closed
	// h1 waits on you and b1 on x1: no worker is held for either, nothing outside the epic is taken, and nothing publishes
	await waitFor(fx, "p1's last session finalized", () => sessions(loop).length === 0);
	await fx.assertQuiet(3, "a session or a publication while h1 and b1 wait", () => sessions(loop).length === 0 && merges.length === 0);
	expect((await status(fx)).runs[0]).toMatchObject({ id: runId, sessions: [] });

	// x1 closes (outside, by someone else) and you answer h1: both run, and then the epic publishes, once
	setKata(fx, (k) => { k.issues.x1.status = "closed"; k.issues.h1.metadata["work.attention"] = "ok"; });
	for (const id of ["b1", "h1"]) await finish(fx, id);
	expect(await exited(fx, loop, "the loop to exit once the epic is published")).toBe(0);
	expect(merges).toEqual([["merge", "epic/w1", "--verified", tip]]);
	expect(issues(fx).w1).toMatchObject({ status: "closed" });
	expect(ended(fx)).toMatchObject([{ id: runId, kind: "epic", issue: "w1", outcome: { status: "closed", reason: "done" } }]);
	expect(scopeNames(fx)).toEqual([]); // no member left reserved
	for (const id of ["x1", "g1", "r1", "w1"]) expect([id, claims(fx, id)]).toEqual([id, 0]);
	expect(new Set(fx.jsonl().map((r) => r.scope))).toEqual(new Set([runId]));
	expect(fx.jsonl().filter((r) => r.role === "generator").map((r) => r.id).sort()).toEqual(["a1", "a2", "b1", "h1", "n1", "p1"]);
}, 120_000);

test("an issue Run of one child of an epic integrating its children runs that child alone: no sibling is claimed, not even one it unblocks, and the epic isn't published", async () => {
	const fx = await fixture();
	setKata(fx, web142);
	const merges = [];
	fx.programs.set(process.execPath, (args) => { merges.push(args.slice(1)); return { code: 0, out: "", err: "", signal: null, timedOut: false }; });
	const loop = startLoop(fx, ["--issue", "a1"]);
	await waitFor(fx, "a1's generator", () => existsSync(fx.f("omp-a1.started")));
	const s = await status(fx), runId = s.runs[0].id;
	expect(s).toMatchObject({ continuous: false, runs: [{ kind: "issue", issue: "a1", plan: { integration: "epic" } }] });
	expect(s.runs[0].plan.root).toBeFalsy(); // it integrates into the epic's branch; only the epic's own plan publishes it
	await finish(fx, "a1"); // a1 closed: r1, which waited for it, is ready now
	expect(await exited(fx, loop, "the loop to exit once its one issue is done")).toBe(0);
	expect(ended(fx)).toMatchObject([{ id: runId, kind: "issue", issue: "a1", outcome: { status: "closed" } }]);
	for (const id of ["a2", "b1", "r1", "h1", "w1", "x1"]) expect([id, claims(fx, id)]).toEqual([id, 0]);
	expect(new Set(fx.jsonl().map((r) => r.id))).toEqual(new Set(["a1"]));
	expect(merges).toEqual([]); // no publication of the epic
	expect(issues(fx).w1.status).toBe("open");
}, 90_000);

test("an issue moved out of the epic mid-session finishes that session and gets no further role in the Run; with nothing left under it, the Run of a parent that publishes nothing of its own ends", async () => {
	const fx = await fixture();
	setKata(fx, (s) => { s.issues.w1 = issue("w1"); s.issues.a1 = issue("a1", { parent: "w1" }); s.issues.a2 = issue("a2", { parent: "w1" }); });
	writeFileSync(fx.f("linger-a1"), "");
	const loop = startLoop(fx, ["--epic", "w1"]);
	await waitFor(fx, "a1's generator", () => existsSync(fx.f("omp-a1.started")));
	setKata(fx, (s) => { delete s.issues.a1.parent; });
	await waitFor(fx, "a1 to leave mid-session", () => loop.out.includes("a1  left w1 mid-session"));
	expect(scopeNames(fx)).toEqual(["a1.json", "a2.json", "w1.json"]); // a1 stays the Run's while its session holds it
	fx.release("a1");
	await waitFor(fx, "a1 out of the Run", () => loop.out.includes("a1  is no longer under w1: out of its Run"));
	expect(issues(fx).a1).toMatchObject({ owner: null, metadata: { "work.status": "review" } }); // its work kept, waiting for review
	await finish(fx, "a2");
	expect(await exited(fx, loop, "the loop to exit once the Run is done")).toBe(0);
	expect(ended(fx)).toMatchObject([{ kind: "epic", issue: "w1", outcome: { status: "done", reason: "1 issue closed" } }]);
	expect(fx.jsonl().map((r) => [r.id, r.role])).toEqual([["a1", "generator"], ["a2", "generator"], ["a2", "evaluator"]]); // no evaluator for a1
	expect(issues(fx).w1.status).toBe("open");
}, 90_000);

test("an epic Run beside a continuous loop: an issue the loop already holds is never taken from it, the Run takes its next role; a member reserved between the loop's pick and its claim stays the Run's", async () => {
	const fx = await fixture();
	setKata(fx, (s) => { web142(s); s.issues.a1.priority = 0; s.issues.a2.priority = 0; });
	writeFileSync(fx.f("judge.answer"), JSON.stringify({ overlap: 0 }));
	for (const id of ["a1", "g1"]) writeFileSync(fx.f(`linger-${id}`), "");
	const loop = startLoop(fx, ["--slots", "1"]);
	await waitFor(fx, "a1 in the loop's slot", () => existsSync(fx.f("omp-a1.started")));
	const r = await hand(fx, loop, ["--epic", "w1"]);
	expect(r).toMatchObject({ code: 0, out: expect.stringContaining("Handed to loop") });
	const runId = JSON.parse(readFileSync(scopeFile(statusDir(fx), "w1"), "utf8")).id;
	await waitFor(fx, "a2 under the Run", () => sessions(loop).some(([id, , scope]) => id === "a2" && scope === runId));
	expect(sessions(loop)).toEqual([["a1", "generator", null], ["a2", "generator", runId]]); // a1 stays the loop's
	// a1's generator ends: its evaluator is the Run's, and the loop's freed slot takes g1, outside the epic
	fx.release("a1");
	await waitFor(fx, "a1's evaluator under the Run, g1 in the loop's slot", () => sessions(loop).some(([id, role, scope]) => id === "a1" && role === "evaluator" && scope === runId) && existsSync(fx.f("omp-g1.started")));
	expect([claims(fx, "a1"), claims(fx, "a2"), claims(fx, "x1"), claims(fx, "b1")]).toEqual([2, 1, 0, 0]);
	loop.stop();
	for (const id of ["a1", "a2", "g1"]) fx.release(id);
	expect(await exited(fx, loop, "the drained loop to exit")).toBe(0);

	// the race: the Run reserves a2 after the loop's pick reads kata ready and before its claim
	const fy = await fixture();
	setKata(fy, (s) => { web142(s); s.issues.a2.priority = 0; });
	for (const id of ["a2", "g1"]) writeFileSync(fy.f(`linger-${id}`), "");
	writeFileSync(fy.f("judge.answer"), JSON.stringify({ overlap: 0 }));
	let scope = null;
	const run = fy.loopRun;
	fy.loopRun = async (cmd, opts) => {
		const out = await run(cmd, opts);
		if (!scope && cmd[0] === "kata" && cmd[1] === "ready") {
			scope = createScope(statusDir(fy), { kind: "epic", issue: "w1", models: { generator: null, evaluator: null }, plan: { integration: "epic", root: true, epic: "w1", branch: "epic/w1", publish: "merge", base: "main" }, workers: 1 });
			for (const id of ["a1", "a2", "b1", "h1", "r1"]) expect(reserveMember(statusDir(fy), scope, id)).toBeNull();
			scope = activateScope(statusDir(fy), scope);
		}
		return out;
	};
	const other = startLoop(fy, ["--slots", "1"]);
	await waitFor(fy, "a2 under the Run, g1 in the loop's slot", () => sessions(other).some(([id, , s]) => id === "a2" && s === scope?.id) && existsSync(fy.f("omp-g1.started")));
	expect(claims(fy, "a2")).toBe(1);
	other.stop();
	for (const id of ["a2", "g1"]) fy.release(id);
	expect(await exited(fy, other, "the drained loop to exit")).toBe(0);
}, 120_000);

test("overlapping Runs are refused as a unit, naming what overlaps, with nothing reserved or claimed; a Run racing an epic Run's start for one of its issues keeps it whole", async () => {
	const fx = await fixture();
	setKata(fx, (s) => { web142(s); s.issues.p1 = issue("p1", { parent: "w1" }); s.issues.n1 = issue("n1", { parent: "p1" }); });
	const refused = async (args, why) => {
		const loop = startLoop(fx, args);
		expect(await exited(fx, loop, `the refusal of ${args.join(" ")}`)).toBe(1);
		expect(loop.err).toContain(`No Run started: ${why}`);
		expect(existsSync(fx.lockDir)).toBe(false);
		return loop;
	};
	const models = { generator: null, evaluator: null }, plan = { integration: "issue", publish: "merge", base: "main" };
	// an issue Run of a2: w1 overlaps it
	const a2 = createScope(statusDir(fx), { issue: "a2", models, plan });
	await refused(["--epic", "w1"], `w1 overlaps other Runs, so none of its issues was taken: a2 (Run ${a2.id} of a2)`);
	expect(scopeNames(fx)).toEqual(["a2.json"]);
	rmSync(scopeFile(statusDir(fx), "a2"));
	// an epic Run of p1 (n1 under it): w1 overlaps both
	const p1 = createScope(statusDir(fx), { kind: "epic", issue: "p1", models, plan, workers: 1 });
	expect(reserveMember(statusDir(fx), p1, "n1")).toBeNull();
	await refused(["--epic", "w1"], `w1 overlaps other Runs, so none of its issues was taken: p1 (Run ${p1.id} of p1), n1 (in Run ${p1.id} of p1)`);
	expect(scopeNames(fx)).toEqual(["n1.json", "p1.json"]);
	for (const f of ["n1", "p1"]) rmSync(scopeFile(statusDir(fx), f));
	// an epic Run of w1 active: an issue Run of one of its issues, or an epic Run of a parent inside it, is refused
	const w1 = createScope(statusDir(fx), { kind: "epic", issue: "w1", models, plan, workers: 1 });
	for (const id of ["a1", "a2", "b1", "h1", "n1", "p1", "r1"]) reserveMember(statusDir(fx), w1, id);
	await refused(["--issue", "a2"], `a2 is in Run ${w1.id} of w1`);
	await refused(["--epic", "p1"], `p1 is in Run ${w1.id} of w1`);
	await refused(["--epic", "a2"], "a2 has no issues under it: run it with --issue a2");
	expect(readScopes(statusDir(fx)).members.every((m) => m.id === w1.id)).toBe(true);
	rmSync(join(statusDir(fx), "scopes"), { recursive: true });

	// the race: an issue Run of a2 starts while the epic Run of w1 reads its issues; w1 is refused whole and a2's stays
	let racer = null;
	const run = fx.loopRun;
	fx.loopRun = async (cmd, opts) => {
		if (!racer && cmd[0] === "kata" && cmd[1] === "show" && cmd[2] === "p1" && existsSync(scopeFile(statusDir(fx), "w1"))) racer = createScope(statusDir(fx), { issue: "a2", models, plan });
		return run(cmd, opts);
	};
	const raced = await refused(["--epic", "w1"], "w1 overlaps other Runs, so none of its issues was taken: a2 (Run ");
	expect(racer).not.toBeNull();
	expect(raced.err).toContain(`a2 (Run ${racer.id} of a2)`);
	expect(scopeNames(fx)).toEqual(["a2.json"]);
	expect(JSON.parse(readFileSync(scopeFile(statusDir(fx), "a2"), "utf8")).id).toBe(racer.id);
	expect(fx.count("kata.log", /\b(claim|unassign)\b/)).toBe(0);
	expect(fx.lines("tern.log").filter((l) => l.startsWith("tern new"))).toEqual([]);
}, 90_000);

// ── a Run's controls (roundhouse --run <run id> …) ─────────────────────────────────────────────
const control = (fx, ...args) => cli(fx, ["--run", ...args]);
const runOf = async (fx, issue) => (await status(fx)).runs.find((r) => r.issue === issue);
const has = (loop, id, role) => sessions(loop).some(([i, r]) => i === id && r === role);
const models0 = { generator: null, evaluator: null }, plan0 = { integration: "issue", publish: "merge", base: "main" };

test("two Runs on their own models beside the continuous loop: fewer workers stop nothing, a paused Run starts no session or hand-off while the other Run and the loop go on, resumed it waits for a worker, more workers start it at once; stale controls are refused", async () => {
	const fx = await fixture();
	setKata(fx, (s) => {
		s.issues.w1 = issue("w1", { priority: 3 });
		for (const id of ["a1", "a2"]) s.issues[id] = issue(id, { parent: "w1", priority: 3 });
		s.issues.i1 = issue("i1", { priority: 3 }); // g1 (priority 1) is the loop's own pick
	});
	for (const id of ["g1", "a1", "a2", "i1"]) writeFileSync(fx.f(`linger-${id}`), "");
	writeFileSync(fx.f("judge.answer"), JSON.stringify({ overlap: 0 }));
	const loop = startLoop(fx, ["--slots", "1"]);
	await waitFor(fx, "g1 in the loop's slot", () => existsSync(fx.f("omp-g1.started")));
	expect((await hand(fx, loop, ["--epic", "w1", "--workers", "2", "--generator-model", "good/epic"])).code).toBe(0);
	expect((await hand(fx, loop, ["--issue", "i1", "--model", "good/issue"])).code).toBe(0);
	await waitFor(fx, "a1, a2 and i1 beside g1", () => ["a1", "a2", "i1"].every((id) => existsSync(fx.f(`omp-${id}.started`))));
	expect(readFileSync(fx.f("omp-a1.argv"), "utf8")).toContain("--model\ngood/epic\n");
	expect(readFileSync(fx.f("omp-i1.argv"), "utf8")).toContain("--model\ngood/issue\n");
	const s = await status(fx), w1 = s.runs.find((r) => r.issue === "w1"), i1 = s.runs.find((r) => r.issue === "i1");
	expect(w1).toMatchObject({ revision: 0, paused: false, stopping: false, workers: 2, owner: s.run });

	// fewer workers: both sessions run on
	expect(await control(fx, w1.id, "--workers", "1", "--revision", "0", "--owner", String(s.run))).toMatchObject({ code: 0, out: expect.stringContaining(`Run ${w1.id} of w1 runs 1 worker from now on (revision 1)`) });
	await waitFor(fx, "the resize applied", () => loop.out.includes(`Run ${w1.id} of w1: workers 2 → 1 (2 running sessions, none stopped`));
	await fx.assertQuiet(2, "a session stopped by the resize", () => has(loop, "a1", "generator") && has(loop, "a2", "generator"));

	// stale: a revision or a loop that changed since, and --workers of an issue Run
	expect(await control(fx, w1.id, "--pause", "--revision", "0")).toMatchObject({ code: 1, err: expect.stringContaining(`Run ${w1.id} not changed: Run ${w1.id} changed since revision 0 (it is at 1): read it again.`) });
	expect(await control(fx, w1.id, "--pause", "--owner", "1")).toMatchObject({ code: 1, err: expect.stringContaining("the repo's loop changed since") });
	expect(await control(fx, w1.id, "--pause", "--owner", "none")).toMatchObject({ code: 1, err: expect.stringContaining("the repo's loop changed since") });
	expect(await control(fx, i1.id, "--workers", "2")).toMatchObject({ code: 1, err: expect.stringContaining("only an epic Run takes --workers") });
	expect((await runOf(fx, "w1")).revision).toBe(1);

	// paused: w1 hands nothing off; i1 and the loop are untouched
	expect(await control(fx, w1.id, "--pause", "--revision", "1")).toMatchObject({ code: 0, out: expect.stringContaining(`Paused Run ${w1.id} of w1 (revision 2)`) });
	await waitFor(fx, "w1 paused", () => loop.out.includes(`⏸ Run ${w1.id} of w1 is paused`));
	expect(await control(fx, w1.id, "--pause")).toMatchObject({ code: 0, out: expect.stringContaining("already is paused (revision 2): nothing changed") });
	fx.release("a1");
	fx.release("i1");
	await waitFor(fx, "i1's evaluator", () => has(loop, "i1", "evaluator"));
	await fx.assertQuiet(3, "a hand-off of the paused Run", () => !has(loop, "a1", "evaluator") && has(loop, "a2", "generator") && has(loop, "g1", "generator"));
	const p = await status(fx);
	expect(p.paused).toBe(false); // the loop isn't
	expect(p.runs.map((r) => [r.issue, r.paused, r.revision])).toEqual([["i1", false, 0], ["w1", true, 2]]);

	// resumed with one worker busy (a2): a1's evaluator waits; two workers start it at once
	expect((await control(fx, w1.id, "--resume")).code).toBe(0);
	await waitFor(fx, "w1 resumed", () => loop.out.includes(`▶ Run ${w1.id} of w1 resumed`));
	await fx.assertQuiet(2, "a second session of a Run with one worker", () => !has(loop, "a1", "evaluator"));
	expect((await control(fx, w1.id, "--workers", "2")).code).toBe(0);
	await waitFor(fx, "a1's evaluator once w1 runs two", () => has(loop, "a1", "evaluator"));

	loop.stop();
	await waitFor(fx, "the drain", () => loop.out.includes("Draining"));
	for (const id of ["a1", "a2", "i1", "g1"]) fx.release(id);
	expect(await exited(fx, loop, "the drained loop to exit")).toBe(0);
	expect(loop.out).toContain(`Runs ${i1.id} of i1, ${w1.id} of w1 stay saved: the next loop runs them (roundhouse run --session pane --runs for the Runs alone).`);
	const models = Object.fromEntries(fx.jsonl().filter((r) => r.role === "generator").map((r) => [r.id, r.model]));
	expect(models).toMatchObject({ g1: null, a1: "good/epic", a2: "good/epic", i1: "good/issue" });
	expect(claims(fx, "w1")).toBe(0);
}, 150_000);

test("a confirmed stop drains the Run's sessions, starts nothing more of it, gives back what it reserved and ends it: finished work stays, the unfinished epic is never published, and its history keeps its models, spend and publication", async () => {
	const fx = await fixture();
	setKata(fx, (s) => {
		s.issues.w1 = issue("w1", { title: "WEB-142 · Account recovery", metadata: { "intake.done": "done", "work.status": "ready", "publication.integration": "epic" } });
		for (const id of ["a1", "a2", "b1"]) s.issues[id] = issue(id, { parent: "w1" });
		s.issues.x1 = issue("x1", { title: "External template approval", blocks: [{ short_id: "b1" }] });
	});
	writeFileSync(fx.f("judge.answer"), JSON.stringify({ overlap: 0 }));
	for (const id of ["a1", "a2"]) writeFileSync(fx.f(`linger-${id}`), "");
	writeFileSync(fx.f("cost-a1"), "0.5");
	writeFileSync(fx.f("cost-a2"), "0.25");
	const merges = [];
	fx.programs.set(process.execPath, (args) => { merges.push(args.slice(1)); return { code: 1, out: "", err: "no publication expected", signal: null, timedOut: false }; });
	const loop = startLoop(fx, ["--epic", "w1", "--workers", "2", "--evaluator-model", "good/eval"]);
	await waitFor(fx, "a1 and a2 side by side", () => ["a1", "a2"].every((id) => existsSync(fx.f(`omp-${id}.started`))));
	const runId = (await runOf(fx, "w1")).id;
	await finish(fx, "a1");

	expect(await control(fx, runId, "--stop")).toMatchObject({ code: 2, err: expect.stringContaining("--stop needs --confirm") });
	expect((await runOf(fx, "w1")).revision).toBe(0);
	expect(await control(fx, runId, "--stop", "--confirm")).toMatchObject({ code: 0, out: expect.stringContaining(`Stopping Run ${runId} of w1 (revision 1): its running sessions finish, nothing more of it starts, then it ends and gives back what it reserved; finished work stays and epic/w1 is not published.`) });
	await waitFor(fx, "the stop applied", () => loop.out.includes(`■ Run ${runId} of w1 is stopping: 1 running session finish`));
	expect(await control(fx, runId, "--pause")).toMatchObject({ code: 1, err: expect.stringContaining("is stopping") });
	expect(scopeNames(fx)).toEqual(["a1.json", "a2.json", "b1.json", "w1.json"]); // reserved until it ends

	fx.release("a2"); // its session finishes; no evaluator follows it
	expect(await exited(fx, loop, "the loop to exit once its stopped Run ended")).toBe(0);
	expect(loop.out).toContain(`Run ${runId} ended: stopped (stopped by you: nothing more of it runs and finished work stays; epic/w1 keeps what was integrated, unpublished)`);
	expect(fx.jsonl().map((r) => [r.id, r.role]).sort()).toEqual([["a1", "evaluator"], ["a1", "generator"], ["a2", "generator"]]);
	expect(merges).toEqual([]);
	expect(scopeNames(fx)).toEqual([]);
	expect(issues(fx).w1.status).toBe("open");
	expect(issues(fx).a1.status).toBe("closed");
	expect(issues(fx).a2).toMatchObject({ status: "open", owner: null, metadata: { "work.status": "review" } }); // its work kept
	for (const id of ["b1", "x1", "w1"]) expect([id, claims(fx, id)]).toEqual([id, 0]);
	const history = (await status(fx)).endedRuns;
	expect(history).toMatchObject([{ id: runId, kind: "epic", issue: "w1", models: { generator: null, evaluator: "good/eval" }, workers: 2, stopping: true, revision: 1,
		outcome: { status: "stopped" }, spend: { usd: 1.25, unknown: 0, sessions: 3 }, publication: { state: "not published", target: "epic/w1 into main" } }]);
	expect(await control(fx, runId, "--resume")).toMatchObject({ code: 1, err: expect.stringContaining(`Run ${runId} of w1 has ended (stopped): nothing to control`) });
}, 120_000);

test("with no loop running a control is saved for the next loop: a stop of a Run with no session ends it at once under the lock, and a --runs loop adopts the saved Runs as they were, the paused one claiming nothing, and starts nothing else", async () => {
	const fx = await fixture();
	setKata(fx, (s) => { s.issues.g2 = issue("g2"); s.issues.g3 = issue("g3", { metadata: {} }); s.issues.g4 = issue("g4"); });
	const none = startLoop(fx, ["--runs"]);
	expect(await exited(fx, none, "--runs with no Run saved")).toBe(1);
	expect(none.err).toContain("No Run is saved: start one with run --issue <id> or --epic <id>.");
	const a = createScope(statusDir(fx), { issue: "g1", models: models0, plan: plan0 }), b = createScope(statusDir(fx), { issue: "g2", models: models0, plan: plan0 });
	expect(await control(fx, a.id, "--pause", "--owner", "none")).toMatchObject({ code: 0, out: expect.stringContaining("no loop runs: the next one applies it") });
	expect(await control(fx, b.id, "--stop", "--confirm")).toMatchObject({ code: 0, out: expect.stringContaining(`Stopped Run ${b.id} of g2 (revision 1): no session of it was left, so it ended now`) });
	expect(existsSync(fx.lockDir)).toBe(false); // the lock the stop took is given back
	expect(scopeNames(fx)).toEqual(["g1.json"]);
	expect(ended(fx)).toMatchObject([{ id: b.id, outcome: { status: "stopped" }, spend: { usd: 0, sessions: 0 }, publication: { state: "not published", target: "main" } }]);
	expect(await control(fx, b.id, "--resume")).toMatchObject({ code: 1, err: expect.stringContaining(`Run ${b.id} of g2 has ended (stopped)`) });
	expect(await control(fx, "nope1", "--resume")).toMatchObject({ code: 1, err: expect.stringContaining("No active Run nope1") });

	const loop = startLoop(fx, ["--runs"]);
	await waitFor(fx, "g1's Run adopted paused", () => loop.out.includes(`⏸ Run ${a.id} of g1 is paused`));
	await fx.assertQuiet(3, "a claim while the only Run is paused", () => fx.count("kata.log", /\bclaim\b/) === 0);
	expect(await status(fx)).toMatchObject({ continuous: false, slots: 0, runs: [{ id: a.id, paused: true, revision: 1 }] });
	expect(await control(fx, a.id, "--resume", "--owner", "none")).toMatchObject({ code: 1, err: expect.stringContaining("the repo's loop changed since") });
	expect((await control(fx, a.id, "--resume")).code).toBe(0);
	await finish(fx, "g1");
	expect(await exited(fx, loop, "the loop to exit once its Run is over")).toBe(0);
	expect(ended(fx).find((r) => r.id === a.id)).toMatchObject({ outcome: { status: "closed", reason: "done" }, publication: { state: "published", target: "main" }, spend: { sessions: 2 } });
	for (const id of ["g2", "g3", "g4"]) expect([id, claims(fx, id)]).toEqual([id, 0]);
	expect(issues(fx).g3.metadata).toEqual({}); // no intake
}, 120_000);

// The Project block's controls as they reach the CLI: the real loop's `status --json` through towerView (runsOf), the owner
// and revision it projects passed to `roundhouse --run` as tern/host/project.luau passes them.
const towerRuns = (fx, s) => towerView([{ dir: fx.repo, name: "p", listed: true, last: null, error: null, waiting: [], feed: [], status: s, issues: [] }], Date.now(), {}, {})
	.shellIssues[issuesKey(fx.repo)].runs;
for (const continuous of [true, false]) test(`the owner the tower projects from a real ${continuous ? "continuous" : "Runs-only"} loop's numeric run is what --owner takes: pause, resume, workers and a confirmed stop under it; a stale owner or revision is refused`, async () => {
	const fx = await fixture();
	setKata(fx, (s) => {
		s.issues.w1 = issue("w1", { priority: 3 });
		for (const id of ["a1", "a2"]) s.issues[id] = issue(id, { parent: "w1", priority: 3 });
	});
	for (const id of ["g1", "a1", "a2"]) writeFileSync(fx.f(`linger-${id}`), "");
	writeFileSync(fx.f("judge.answer"), JSON.stringify({ overlap: 0 }));
	let loop;
	if (continuous) {
		loop = startLoop(fx, ["--slots", "1"]);
		await waitFor(fx, "g1 in the loop's slot", () => existsSync(fx.f("omp-g1.started")));
		expect((await hand(fx, loop, ["--epic", "w1", "--workers", "2"])).code).toBe(0);
	} else loop = startLoop(fx, ["--epic", "w1", "--workers", "2"]);
	await waitFor(fx, "a1 and a2 side by side", () => ["a1", "a2"].every((id) => existsSync(fx.f(`omp-${id}.started`))));
	const s = await status(fx);
	expect(s.continuous).toBe(continuous);
	expect(typeof s.run).toBe("number");
	const runs = towerRuns(fx, s), runId = runs.active[0].id, owner = runs.owner;
	expect(owner).toBe(String(s.run));
	// what the block sends: the Run's id, the tower's revision and owner, read again before each click
	const ctl = async (...args) => {
		const now = towerRuns(fx, await status(fx));
		expect(now.owner).toBe(owner);
		return control(fx, runId, ...args, "--revision", String(now.active[0].revision), "--owner", now.owner);
	};
	expect(await control(fx, runId, "--pause", "--revision", "0", "--owner", String(s.run + 1))).toMatchObject({ code: 1, err: expect.stringContaining("the repo's loop changed since") });
	expect(await control(fx, runId, "--pause", "--revision", "0", "--owner", "none")).toMatchObject({ code: 1, err: expect.stringContaining("the repo's loop changed since") });
	expect((await ctl("--pause")).code).toBe(0);
	await waitFor(fx, "the pause applied", () => loop.out.includes(`⏸ Run ${runId} of w1 is paused`));
	expect(await control(fx, runId, "--resume", "--revision", "0", "--owner", owner)).toMatchObject({ code: 1, err: expect.stringContaining(`Run ${runId} changed since revision 0 (it is at 1)`) });
	expect((await ctl("--resume")).code).toBe(0);
	await waitFor(fx, "the resume applied", () => loop.out.includes(`▶ Run ${runId} of w1 resumed`));
	expect((await ctl("--workers", "1")).code).toBe(0);
	await waitFor(fx, "the resize applied", () => loop.out.includes(`Run ${runId} of w1: workers 2 → 1`));
	expect((await ctl("--stop", "--confirm")).code).toBe(0);
	await waitFor(fx, "the stop applied", () => loop.out.includes(`■ Run ${runId} of w1 is stopping`));
	expect((await runOf(fx, "w1")).revision).toBe(4);
	for (const id of ["a1", "a2"]) fx.release(id);
	if (continuous) {
		await waitFor(fx, "the Run ended", () => loop.out.includes(`Run ${runId} ended: stopped`));
		loop.stop();
		await waitFor(fx, "the drain", () => loop.out.includes("Draining"));
		fx.release("g1");
	}
	expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	expect(ended(fx)).toMatchObject([{ id: runId, outcome: { status: "stopped" } }]);
}, 150_000);

// ── a Run's controls and its epic's publication, scheduling on ─────────────────────────────────
// w1, an epic root over a1, run as an epic Run beside a continuous loop with nothing else to pick (g1 is gone); merges: the
// epic publications roundhouse merge was asked for (main takes the branch's head). Returns the Run once a1's evaluator runs
// (it closes a1 when released) and w1's branch holds a1's work, as its evaluator's integration would.
async function epicUnderway(fx, loop, merges) {
	fx.programs.set(process.execPath, (args) => {
		merges.push(args[2]);
		const tip = args[args.indexOf("--verified") + 1];
		fx.r.refs.set("main", tip);
		return { code: 0, out: `Published ${args[2]} at ${tip} to main.\nPUSHED: ${tip}`, err: "", signal: null, timedOut: false };
	});
	expect((await hand(fx, loop, ["--epic", "w1"])).code).toBe(0);
	await waitFor(fx, "a1's generator", () => existsSync(fx.f("omp-a1.started")));
	writeFileSync(fx.f("evaluate-a1"), "close");
	fx.release("a1");
	await waitFor(fx, "a1's evaluator", () => has(loop, "a1", "evaluator"));
	const base = fx.r.refs.get("epic/w1"), tip = "e".repeat(40);
	fx.r.commits.set(tip, { parent: base, message: "a1", files: fx.r.files(base) });
	fx.r.refs.set("epic/w1", tip);
	return runOf(fx, "w1");
}
const epicRoot = (s) => {
	delete s.issues.g1;
	s.issues.w1 = issue("w1", { metadata: { "intake.done": "done", "work.status": "ready", "publication.integration": "epic" } });
	s.issues.a1 = issue("a1", { parent: "w1" });
};

test("scheduling on: an epic Run paused while its last issue closes publishes nothing, across a loop restart too, while the loop publishes another epic; resumed, its epic publishes exactly once", async () => {
	const fx = await fixture();
	setKata(fx, epicRoot);
	writeFileSync(fx.f("linger-a1"), "");
	const merges = [];
	const loop = startLoop(fx, ["--slots", "1"]);
	const run = await epicUnderway(fx, loop, merges);
	expect((await control(fx, run.id, "--pause")).code).toBe(0);
	await waitFor(fx, "the pause applied", () => loop.out.includes(`⏸ Run ${run.id} of w1 is paused`));
	fx.release("a1"); // the running evaluator finishes and closes a1: w1's last issue
	await waitFor(fx, "a1 closed", () => issues(fx).a1.status === "closed");

	// e2, an epic root no Run holds, with its one issue closed and its work on its branch: the loop publishes it
	const plan = JSON.parse(readFileSync(join(statusDir(fx), "plans/w1.json"), "utf8")), e2tip = "f".repeat(40), main = fx.r.refs.get("main");
	writeFileSync(join(statusDir(fx), "plans/e2.json"), JSON.stringify({ ...plan, epic: "e2", branch: "epic/e2", epicBase: main }));
	fx.r.commits.set(e2tip, { parent: main, message: "c2", files: fx.r.files(main) });
	fx.r.refs.set("epic/e2", e2tip);
	setKata(fx, (s) => { s.issues.e2 = issue("e2", { metadata: { "intake.done": "done", "work.status": "approved" } }); s.issues.c2 = issue("c2", { parent: "e2", status: "closed", closed_reason: "done" }); });
	await waitFor(fx, "e2 published", () => issues(fx).e2.status === "closed");
	await fx.assertQuiet(3, "a publication of the paused Run's epic", () => merges.join() === "epic/e2");

	loop.stop();
	expect(await exited(fx, loop, "the drained loop to exit")).toBe(0);
	const again = startLoop(fx, ["--slots", "1"]); // a new owner adopts the Run paused
	await waitFor(fx, "the Run adopted paused", () => again.out.includes(`⏸ Run ${run.id} of w1 is paused`));
	await fx.assertQuiet(3, "a publication of the paused Run's epic after the restart", () => merges.join() === "epic/e2");

	expect((await control(fx, run.id, "--resume")).code).toBe(0);
	await waitFor(fx, "w1 published", () => issues(fx).w1.status === "closed");
	await waitFor(fx, "the Run ended", () => ended(fx).length === 1);
	await fx.assertQuiet(2, "a second publication", () => merges.join() === "epic/e2,epic/w1");
	expect(ended(fx)).toMatchObject([{ id: run.id, outcome: { status: "closed", reason: "done" }, publication: { state: "published" } }]);
	again.stop();
	expect(await exited(fx, again, "the drained loop to exit")).toBe(0);
}, 150_000);

test("scheduling on: a confirmed stop while the epic's last session drains leaves its branch unpublished after the Run ends, held for you, until your reply hands it to the loop, which publishes it once; a stop with no loop holds the epic the same way", async () => {
	const fx = await fixture();
	setKata(fx, epicRoot);
	writeFileSync(fx.f("linger-a1"), "");
	const merges = [];
	const loop = startLoop(fx, ["--slots", "1"]);
	const run = await epicUnderway(fx, loop, merges);
	expect((await control(fx, run.id, "--stop", "--confirm")).code).toBe(0);
	await waitFor(fx, "the stop applied", () => loop.out.includes(`■ Run ${run.id} of w1 is stopping`));
	fx.release("a1"); // the draining evaluator closes a1: w1's last issue
	await waitFor(fx, "the Run ended", () => ended(fx).length === 1);
	expect(ended(fx)).toMatchObject([{ id: run.id, outcome: { status: "stopped" }, publication: { state: "not published" } }]);
	expect(issues(fx).a1.status).toBe("closed");
	expect(issues(fx).w1).toMatchObject({ status: "open", metadata: { "work.status": "blocked", "work.attention": "needs-human" } });
	await fx.assertQuiet(3, "continuous scheduling publishing the stopped Run's epic", () => merges.length === 0 && issues(fx).w1.status === "open");

	expect((await cli(fx, ["reply", "w1", "-m", "Publish it."])).code).toBe(0);
	await waitFor(fx, "w1 published", () => issues(fx).w1.status === "closed");
	await fx.assertQuiet(2, "a second publication", () => merges.join() === "epic/w1");
	loop.stop();
	expect(await exited(fx, loop, "the drained loop to exit")).toBe(0);

	// no loop: the stop ends the Run at once, holding its epic first
	setKata(fx, (s) => { s.issues.w3 = issue("w3", { metadata: { "intake.done": "done", "work.status": "ready" } }); });
	const w3 = activateScope(statusDir(fx), createScope(statusDir(fx), { kind: "epic", issue: "w3", models: models0, plan: { integration: "epic", root: true, epic: "w3", branch: "epic/w3", publish: "merge", base: "main" }, workers: 1 }));
	expect(await control(fx, w3.id, "--stop", "--confirm")).toMatchObject({ code: 0, out: expect.stringContaining("epic/w3 is not published: it waits for your reply") });
	expect(issues(fx).w3.metadata).toMatchObject({ "work.status": "blocked", "work.attention": "needs-human" });
	expect(ended(fx).find((r) => r.id === w3.id)).toMatchObject({ outcome: { status: "stopped" } });
}, 150_000);

// R10's gate: the whole of WEB-142 on one repo, its owner detached and then killed under it.
test("WEB-142 end to end beside a continuous loop and an issue Run: overlaps refused, a restart and a killed owner pick up every session once, the claim cut off is blocked not repeated, the loop keeps its one slot, nothing outside is taken, and the epic publishes once", async () => {
	const fx = await fixture();
	setKata(fx, (s) => { web142(s); s.issues.g1.priority = 0; s.issues.i1 = issue("i1", { priority: 3 }); s.issues.g2 = issue("g2", { priority: 2 }); });
	writeFileSync(fx.f("judge.answer"), JSON.stringify({ overlap: 0 }));
	for (const id of ["g1", "a1", "a2"]) writeFileSync(fx.f(`linger-${id}`), "");
	const merges = [];
	fx.programs.set(process.execPath, (args) => {
		merges.push(args.slice(1));
		const tip = args[args.indexOf("--verified") + 1];
		fx.r.refs.set("main", tip);
		return { code: 0, out: `Published ${args[2]} at ${tip} to main.\nPUSHED: ${tip}`, err: "", signal: null, timedOut: false };
	});
	const regular = (loop) => sessions(loop).filter(([, , scope]) => scope === null).map(([id]) => id);
	let loop = startLoop(fx, ["--slots", "1"]);
	await waitFor(fx, "g1 in the loop's one slot", () => existsSync(fx.f("omp-g1.started")));
	expect((await hand(fx, loop, ["--epic", "w1", "--workers", "2"])).code).toBe(0);
	await waitFor(fx, "a1 and a2 under the Run", () => ["a1", "a2"].every((id) => existsSync(fx.f(`omp-${id}.started`))));
	const runId = (await runOf(fx, "w1")).id;
	expect(sessions(loop)).toEqual([["g1", "generator", null], ["a1", "generator", runId], ["a2", "generator", runId]]);

	// overlapping Runs are refused whole while it runs
	for (const args of [["--issue", "a2"], ["--epic", "w1"]]) expect(await hand(fx, loop, args)).toMatchObject({ code: 1, err: expect.stringContaining("No Run started") });
	expect(readScopes(statusDir(fx)).scopes.map((s) => s.id)).toEqual([runId]);

	// the project loop restarted (detached, then started again): every session is picked up, none relaunched or claimed again
	loop.p.kill("SIGUSR1");
	expect(await exited(fx, loop, "the loop to detach")).toBe(0);
	loop = startLoop(fx, ["--slots", "1"]);
	await waitFor(fx, "g1, a1 and a2 picked up", () => (loop.out.match(/picked up from the last run/g) ?? []).length === 3 && sessions(loop).length === 3);
	expect(sessions(loop).sort()).toEqual([["a1", "generator", runId], ["a2", "generator", runId], ["g1", "generator", null]]);
	expect(fx.count("tern.log", /^tern new /)).toBe(3);

	// an issue Run beside them, its owner killed mid-claim: the restarted owner blocks that claim once and adopts the rest
	writeFileSync(fx.f("hold-claim"), "");
	expect((await hand(fx, loop, ["--issue", "i1"])).code).toBe(0);
	await waitFor(fx, "i1's claim pending", () => existsSync(fx.f("claim-started")));
	const i1Run = (await runOf(fx, "i1")).id;
	fx.kill9(loop);
	setKata(fx, (s) => { s.issues.i1.owner = "generator"; }); // the dead owner's claim lands
	loop = startLoop(fx, ["--slots", "1"]);
	await waitFor(fx, "i1's claim blocked and the sessions picked up", () => loop.out.includes("i1 (generator) is blocked") && (loop.out.match(/picked up from the last run/g) ?? []).length === 3);
	rmSync(fx.f("hold-claim")); // the dead owner's held claim call ends only after the restart read its record
	await waitFor(fx, "the sessions held by the restarted owner", () => sessions(loop).length === 3);
	expect(sessions(loop).sort()).toEqual([["a1", "generator", runId], ["a2", "generator", runId], ["g1", "generator", null]]);
	expect((await status(fx)).runs.map((r) => r.id).sort()).toEqual([i1Run, runId].sort());

	// the Run goes on to the end: partial work kept, h1 and b1 wait, then the epic publishes once
	await finish(fx, "a1");
	const base = fx.r.refs.get("epic/w1"), tip = "e".repeat(40);
	fx.r.commits.set(tip, { parent: base, message: "a1", files: fx.r.files(base) });
	fx.r.refs.set("epic/w1", tip);
	for (const id of ["a2", "r1"]) await finish(fx, id);
	await waitFor(fx, "r1's last session finalized", () => !sessions(loop).some(([, , s]) => s === runId));
	await fx.assertQuiet(3, "a publication while h1 and b1 wait", () => merges.length === 0 && !sessions(loop).some(([, , s]) => s === runId));
	setKata(fx, (k) => { k.issues.x1.status = "closed"; k.issues.h1.metadata["work.attention"] = "ok"; });
	for (const id of ["b1", "h1"]) await finish(fx, id);
	await waitFor(fx, "the epic published and its Run ended", () => issues(fx).w1.status === "closed" && ended(fx).length === 1);
	expect(merges).toEqual([["merge", "epic/w1", "--verified", tip]]);
	expect(ended(fx)).toMatchObject([{ id: runId, outcome: { status: "closed", reason: "done" }, publication: { state: "published" } }]);

	// one claim per role, i1's never repeated, nothing outside taken, and the loop never ran a second session of its own
	expect(Object.fromEntries(["a1", "a2", "b1", "h1", "r1", "g1", "i1", "x1", "g2", "w1"].map((id) => [id, claims(fx, id)]))).toEqual({ a1: 2, a2: 2, b1: 2, h1: 2, r1: 2, g1: 1, i1: 1, x1: 0, g2: 0, w1: 0 });
	expect(regular(loop)).toEqual(["g1"]);
	expect(fx.jsonl().every((r) => r.scope === runId)).toBe(true);
	expect(fx.count("kata.log", /\bunassign i1\b/)).toBe(0); // the blocked claim is the human's to clear, not released
	expect(issues(fx).i1).toMatchObject({ status: "open", owner: "generator" });
	expect((await status(fx)).runs.map((r) => r.id)).toEqual([i1Run]); // i1's Run stays, held by its blocked claim
	fx.kill9(loop);
}, 180_000);

// ── a stop after the Run's epic was already submitted as a pull request (publish "merge-request"; no live forge: gh is faked) ──
const PR = "https://github.com/o/r/pull/7";
const passed = [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }];
const prView = (over = {}) => ({ state: "OPEN", mergeable: "MERGEABLE", mergeStateStatus: "BLOCKED", reviewDecision: "", reviewRequests: [], statusCheckRollup: passed, mergeCommit: null, ...over });
const prFixture = async () => { const fx = await fixture({ publish: "merge-request", limits: { infra: 1000 } }); fx.r.remote("origin", "https://github.com/o/r.git"); return fx; };
// roundhouse merge's record of epic/w1 at tip submitted as pull request #7
const submittedRecord = (fx, tip, autoMerge = true) => {
	mkdirSync(join(statusDir(fx), "published"), { recursive: true });
	writeFileSync(join(statusDir(fx), `published/${tip}.json`), JSON.stringify({ sha: tip, branch: "epic/w1", at: "2026-01-02T00:00:00Z", remote: "origin", push: "submitted", pr: { number: 7, url: PR, head: tip }, autoMerge, epic: "w1" }));
};
// gh answers gh.view and records each call (`pr view` is all the loop may run: it never closes or edits a request)
const fakeGh = (fx, view) => {
	const gh = { view, calls: [] };
	fx.programs.set("gh", (args) => { gh.calls.push(args.slice(0, 2).join(" ")); return { code: 0, out: JSON.stringify(gh.view), err: "", signal: null, timedOut: false }; });
	return gh;
};
// GitHub merged it: a merge commit on the request's head, which a fetch of origin's main brings
const mergedPr = (fx, tip, gh) => {
	const m = "f".repeat(40);
	fx.r.commits.set(m, { parent: tip, message: "Merge pull request #7", files: fx.r.files(tip) });
	fx.r.remoteBranch("origin", "main", m);
	gh.view = prView({ state: "MERGED", mergeCommit: { oid: m } });
};
// w1, an epic root whose one issue a1 is closed, already submitted as pull request #7 (approved, its record), run by an
// active epic Run; merges: any new publication roundhouse merge is asked for (none is expected).
function submittedEpic(fx, { autoMerge = true, view = prView() } = {}) {
	const main = fx.r.refs.get("main"), tip = "e".repeat(40);
	fx.r.commits.set(tip, { parent: main, message: "a1", files: fx.r.files(main) });
	fx.r.refs.set("epic/w1", tip);
	submittedRecord(fx, tip, autoMerge);
	setKata(fx, (s) => {
		delete s.issues.g1;
		s.issues.w1 = issue("w1", { metadata: { "intake.done": "done", "work.status": "approved", "work.branch": "epic/w1", "publication.integration": "epic" } });
		s.issues.a1 = issue("a1", { parent: "w1", status: "closed", closed_reason: "done" });
	});
	const merges = [];
	fx.programs.set(process.execPath, (args) => { merges.push(args[2]); return { code: 1, out: "", err: "no publication expected", signal: null, timedOut: false }; });
	const run = activateScope(statusDir(fx), createScope(statusDir(fx), { kind: "epic", issue: "w1", models: models0, plan: { integration: "epic", root: true, epic: "w1", branch: "epic/w1", epicBase: main, publish: "merge-request", autoMerge, base: "main" }, workers: 1 }));
	return { tip, gh: fakeGh(fx, view), merges, run };
}
const followed = (fx, state) => waitFor(fx, `w1's pull request ${state}`, async () => (await status(fx)).merging?.find((m) => m.id === "w1")?.state === state);
const told = (run) => `■ Run ${run.id} of w1 is stopping: epic/w1 was already submitted as pull request #7 (${PR}), which the stop doesn't close or cancel`;

for (const [mode, flags] of [["on", ["--slots", "1"]], ["off", ["--runs"]]]) {
	for (const [name, autoMerge, view, waiting, merges] of [
		["waiting for approval, then auto-merged", true, prView({ reviewDecision: "REVIEW_REQUIRED" }), "waiting for review", true],
		["approved and waiting for a person to merge it (auto-merge off), then merged by hand", false, prView({ reviewDecision: "APPROVED", mergeStateStatus: "CLEAN" }), "waiting for someone to merge it", true],
		["whose checks are running, then auto-merged", true, prView({ statusCheckRollup: [{ __typename: "CheckRun", name: "test", status: "IN_PROGRESS", conclusion: "" }] }), "checks running", true],
		["denied (changes requested), then closed unmerged", true, prView({ reviewDecision: "CHANGES_REQUESTED" }), "waiting for review (changes requested)", false],
	]) test(`scheduling ${mode}: a stop after the epic's pull request was submitted (${name}) neither holds the epic nor ends the Run while the request is open, touches no request, and the Run ends with the request's outcome`, async () => {
		const fx = await prFixture();
		const { tip, gh, merges: published, run } = submittedEpic(fx, { autoMerge, view });
		const loop = startLoop(fx, flags);
		await followed(fx, waiting);
		const { code, out } = await control(fx, run.id, "--stop", "--confirm");
		expect(code).toBe(0);
		expect(out).toContain(`epic/w1 was already submitted as pull request #7 (${PR}), which the stop doesn't close or cancel: it can still merge there`);
		expect(out).not.toContain("is not published");
		await waitFor(fx, "the stop applied", () => loop.out.includes(told(run)));
		await fx.assertQuiet(3, "the stopped Run ending, or w1 held, while its request is open", () => ended(fx).length === 0 && issues(fx).w1.status === "open" && issues(fx).w1.metadata["work.status"] === "approved");
		expect(await runOf(fx, "w1")).toMatchObject({ id: run.id, stopping: true });
		expect((await status(fx)).merging.find((m) => m.id === "w1")).toMatchObject({ state: waiting });

		if (merges) {
			mergedPr(fx, tip, gh);
			await waitFor(fx, "the Run ended", () => ended(fx).length === 1);
			expect(issues(fx).w1.status).toBe("closed");
			expect(ended(fx)).toMatchObject([{ id: run.id, outcome: { status: "closed", reason: "done" }, publication: { state: "published", target: "epic/w1 into main" } }]);
		} else {
			gh.view = prView({ state: "CLOSED" });
			await waitFor(fx, "the Run ended", () => ended(fx).length === 1);
			expect(issues(fx).w1).toMatchObject({ status: "open", metadata: { "work.status": "blocked", "work.attention": "needs-human" } });
			expect(ended(fx)).toMatchObject([{ id: run.id, outcome: { status: "stopped" }, publication: { state: "not published" } }]);
			if (mode === "on") await fx.assertQuiet(2, "a publication of the denied epic", () => published.length === 0 && issues(fx).w1.status === "open"); // off: the loop exits with its last Run
		}
		expect(loop.out.split(told(run)).length).toBe(2); // said once
		expect(fx.count("kata.log", /^comment w1 .*was stopped/)).toBe(0); // never held as a stopped epic
		expect(gh.calls.filter((c) => c.startsWith("pr ") && c !== "pr view")).toEqual([]); // read only: no close, merge or edit
		expect(published).toEqual([]);
		expect(fx.count("tern.log", /^tern new /)).toBe(0);
		if (mode === "on") loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 120_000);
}

test("a stop with no loop running keeps a Run whose epic was already submitted: the next loop for the Runs alone follows the request, across a restart too, and the merge ends the Run closed", async () => {
	const fx = await prFixture();
	const { tip, gh, merges, run } = submittedEpic(fx, { view: prView({ reviewDecision: "REVIEW_REQUIRED" }) });
	const { code, out } = await control(fx, run.id, "--stop", "--confirm");
	expect(code).toBe(0);
	expect(out).toContain(`Stopping Run ${run.id} of w1 (revision 1): nothing more of it starts. epic/w1 was already submitted as pull request #7 (${PR}), which the stop doesn't close or cancel`);
	expect(out).toContain("No loop runs now: the next one follows it");
	expect(scopeNames(fx)).toEqual(["w1.json"]); // still active, stopping
	expect(ended(fx)).toEqual([]);
	expect(issues(fx).w1.metadata["work.status"]).toBe("approved");

	const first = startLoop(fx, ["--runs"]);
	await followed(fx, "waiting for review");
	await waitFor(fx, "the stop applied", () => first.out.includes(told(run)));
	fx.kill9(first);
	mergedPr(fx, tip, gh); // merged on GitHub while no loop ran
	const second = startLoop(fx, ["--runs"]);
	expect(await exited(fx, second, "the loop to exit once its Run is over")).toBe(0);
	expect(fx.count("kata.log", /^close w1 /)).toBe(1);
	expect(ended(fx)).toMatchObject([{ id: run.id, outcome: { status: "closed", reason: "done" }, publication: { state: "published" } }]);
	expect(gh.calls.filter((c) => c.startsWith("pr ") && c !== "pr view")).toEqual([]); // read only: no close, merge or edit
	expect(merges).toEqual([]);
}, 120_000);

test("scheduling on: a stop that lands while roundhouse merge submits the epic waits for the submission, then follows the request it made instead of holding the epic, and its merge ends the Run closed with one publication", async () => {
	const fx = await prFixture();
	setKata(fx, epicRoot);
	writeFileSync(fx.f("linger-a1"), "");
	const loop = startLoop(fx, ["--slots", "1"]);
	const run = await epicUnderway(fx, loop, []);
	const merges = [];
	let stop = null;
	// roundhouse merge opens the request (its record), and the stop is confirmed before merge has returned
	fx.programs.set(process.execPath, async (args) => {
		merges.push(args[2]);
		const tip = args[args.indexOf("--verified") + 1];
		submittedRecord(fx, tip);
		stop = await control(fx, run.id, "--stop", "--confirm");
		expect(ended(fx)).toEqual([]);
		return { code: 0, out: `SUBMITTED: ${tip} as pull request #7 (${PR})`, err: "", signal: null, timedOut: false };
	});
	const gh = fakeGh(fx, prView({ statusCheckRollup: [{ __typename: "CheckRun", name: "test", status: "IN_PROGRESS", conclusion: "" }] }));
	fx.release("a1"); // the evaluator closes a1, w1's last issue: its publication starts
	await waitFor(fx, "the stopped Run following the request", () => loop.out.includes(told(run)));
	expect(stop.code).toBe(0);
	expect(stop.out).toContain("epic/w1 was already submitted as pull request #7");
	await fx.assertQuiet(2, "the Run ending, w1 held or a second publication", () => ended(fx).length === 0 && issues(fx).w1.metadata["work.status"] === "approved" && merges.length === 1);
	mergedPr(fx, fx.r.refs.get("epic/w1"), gh);
	await waitFor(fx, "the Run ended", () => ended(fx).length === 1);
	expect(ended(fx)).toMatchObject([{ id: run.id, outcome: { status: "closed", reason: "done" }, publication: { state: "published" } }]);
	expect(issues(fx).w1.status).toBe("closed");
	expect(merges).toEqual(["epic/w1"]);
	expect(gh.calls.filter((c) => c.startsWith("pr ") && c !== "pr view")).toEqual([]); // read only: no close, merge or edit
	loop.stop();
	expect(await exited(fx, loop, "the drained loop to exit")).toBe(0);
}, 150_000);

// ── a stop of an epic Run (integration "issue", publish "merge-request") after two of its issues were each submitted ──
const prOf = (n) => `https://github.com/o/r/pull/${n}`;
// w1, a parent that publishes nothing of its own; its b1 and b2 approved, each submitted as its own pull request (#8, #9,
// heads c1 and c2 on one line), b3 ready and never started; an active epic Run of w1, paused so nothing of it starts.
// gh answers views[number] and records each call; merges: any publication roundhouse merge is asked for (none is expected).
async function submittedChildren(fx) {
	const main = fx.r.refs.get("main"), c1 = "c".repeat(40), c2 = "d".repeat(40);
	fx.r.commits.set(c1, { parent: main, message: "b1", files: fx.r.files(main) });
	fx.r.commits.set(c2, { parent: c1, message: "b2", files: fx.r.files(main) });
	mkdirSync(join(statusDir(fx), "published"), { recursive: true });
	for (const [id, sha, n] of [["b1", c1, 8], ["b2", c2, 9]]) writeFileSync(join(statusDir(fx), `published/${sha}.json`), JSON.stringify({ sha, branch: `work/${id}`, at: "2026-01-02T00:00:00Z", remote: "origin", push: "submitted", pr: { number: n, url: prOf(n), head: sha }, autoMerge: true }));
	setKata(fx, (s) => {
		delete s.issues.g1;
		s.issues.w1 = issue("w1");
		for (const id of ["b1", "b2"]) s.issues[id] = issue(id, { parent: "w1", metadata: { "intake.done": "done", "work.status": "approved", "work.branch": `work/${id}` } });
		s.issues.b3 = issue("b3", { parent: "w1" });
	});
	const merges = [];
	fx.programs.set(process.execPath, (args) => { merges.push(args[2]); return { code: 1, out: "", err: "no publication expected", signal: null, timedOut: false }; });
	const gh = { views: { 8: prView({ reviewDecision: "REVIEW_REQUIRED" }), 9: prView({ reviewDecision: "REVIEW_REQUIRED" }) }, calls: [] };
	fx.programs.set("gh", (args) => { gh.calls.push(args.slice(0, 3).join(" ")); return { code: 0, out: JSON.stringify(gh.views[args[2]]), err: "", signal: null, timedOut: false }; });
	const run = activateScope(statusDir(fx), createScope(statusDir(fx), { kind: "epic", issue: "w1", models: models0, plan: { integration: "issue", publish: "merge-request", autoMerge: true, base: "main" }, workers: 2 }));
	for (const id of ["b1", "b2", "b3"]) expect(reserveMember(statusDir(fx), run, id)).toBeNull();
	expect((await control(fx, run.id, "--pause")).code).toBe(0);
	return { c1, c2, gh, merges, run };
}
const merged = (fx, gh, n, sha) => { fx.r.remoteBranch("origin", "main", sha); gh.views[n] = prView({ state: "MERGED", mergeCommit: { oid: sha } }); };
const bothWords = `2 requests were already submitted (b1's work/b1 as pull request #8 (${prOf(8)}) and b2's work/b2 as pull request #9 (${prOf(9)})), which the stop doesn't close or cancel`;
const childrenFollowed = (fx) => waitFor(fx, "b1's and b2's pull requests followed", async () => (await status(fx)).merging?.filter((m) => m.state === "waiting for review").map((m) => m.id).sort().join() === "b1,b2");
// b3 never started under the Run: no claim, no session, no record, still ready
const untouched = (fx) => {
	expect(claims(fx, "b3")).toBe(0);
	expect(fx.jsonl().filter((r) => r.id === "b3")).toEqual([]);
	expect(issues(fx).b3).toMatchObject({ status: "open", owner: null, metadata: { "work.status": "ready" } });
};

for (const [mode, flags] of [["on", ["--slots", "1"]], ["off", ["--runs"]]]) test(`scheduling ${mode}: a stop of an epic Run after two of its issues were submitted as their own pull requests keeps the Run, stopping, while either is open, follows each once to its own outcome (one merged, one closed unmerged), touches neither request nor the issue it never started, and then ends stopped`, async () => {
	const fx = await prFixture();
	const { c1, gh, merges, run } = await submittedChildren(fx);
	const loop = startLoop(fx, flags);
	await childrenFollowed(fx);
	const { code, out } = await control(fx, run.id, "--stop", "--confirm");
	expect(code).toBe(0);
	expect(out).toContain(bothWords);
	await waitFor(fx, "the stop applied", () => loop.out.includes(`■ Run ${run.id} of w1 is stopping: ${bothWords}`));
	await fx.assertQuiet(3, "the stopped Run ending while its requests are open", () => ended(fx).length === 0 && readScopes(statusDir(fx)).scopes[0]?.stopping);
	expect((await status(fx)).merging.map((m) => m.id).sort()).toEqual(["b1", "b2"]); // each tracked once

	merged(fx, gh, 8, c1); // b1 merged: the Run stays for b2
	await waitFor(fx, "b1 closed", () => issues(fx).b1.status === "closed");
	await fx.assertQuiet(2, "the Run ending while b2's request is open", () => ended(fx).length === 0);
	gh.views[9] = prView({ state: "CLOSED" }); // b2 closed unmerged: held for you, and nothing of the Run is left open
	await waitFor(fx, "the Run ended", () => ended(fx).length === 1);
	expect(ended(fx)).toMatchObject([{ id: run.id, outcome: { status: "stopped" } }]);
	expect(issues(fx).b2).toMatchObject({ status: "open", metadata: { "work.status": "blocked", "work.attention": "needs-human" } });
	expect(issues(fx).w1.status).toBe("open");
	expect(loop.out.split(`is stopping: ${bothWords}`).length).toBe(2); // said once
	expect(fx.count("kata.log", /^close b1 /)).toBe(1);
	expect(gh.calls.filter((c) => c.startsWith("pr ") && !c.startsWith("pr view"))).toEqual([]); // read only: no close, merge or edit
	expect(merges).toEqual([]);
	expect(fx.jsonl().filter((r) => r.scope === run.id)).toEqual([]); // the stopped Run started nothing
	if (mode === "off") untouched(fx);
	else expect(fx.jsonl().filter((r) => r.id === "b3" && r.scope)).toEqual([]); // given back to the loop's own scheduling once the Run ended
	if (mode === "on") loop.stop();
	expect(await exited(fx, loop, "the loop to exit")).toBe(0);
}, 120_000);

test("a stop of an epic Run with no loop running keeps it while its issues' pull requests are open: the next loop for the Runs alone follows both, across a restart, and ends the Run once both merged, its unstarted issue untouched", async () => {
	const fx = await prFixture();
	const { c1, c2, gh, merges, run } = await submittedChildren(fx);
	const { code, out } = await control(fx, run.id, "--stop", "--confirm");
	expect(code).toBe(0);
	expect(out).toContain(`Stopping Run ${run.id} of w1 (revision 2): nothing more of it starts. ${bothWords}`);
	expect(out).toContain("No loop runs now: the next one follows them");
	expect(ended(fx)).toEqual([]);
	expect(readScopes(statusDir(fx)).scopes).toMatchObject([{ id: run.id, stopping: true, members: ["b1", "b2", "b3"] }]);

	const first = startLoop(fx, ["--runs"]);
	await childrenFollowed(fx);
	merged(fx, gh, 8, c1);
	await waitFor(fx, "b1 closed", () => issues(fx).b1.status === "closed");
	fx.kill9(first);
	merged(fx, gh, 9, c2); // merged on GitHub while no loop ran
	const second = startLoop(fx, ["--runs"]);
	expect(await exited(fx, second, "the loop to exit once its Run is over")).toBe(0);
	expect(ended(fx)).toMatchObject([{ id: run.id, outcome: { status: "stopped" } }]);
	for (const id of ["b1", "b2"]) expect(fx.count("kata.log", new RegExp(`^close ${id} `))).toBe(1);
	expect(gh.calls.filter((c) => c.startsWith("pr ") && !c.startsWith("pr view"))).toEqual([]);
	expect(merges).toEqual([]);
	untouched(fx);
	expect(fx.count("tern.log", /^tern new /)).toBe(0);
}, 120_000);
