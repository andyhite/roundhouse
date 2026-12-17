// What the loop decides, run in-process: Runs (roundhouse run --issue): one issue delegated to the repo's one loop, outside
// its own scheduling and its slots, and the starts it refuses.
// Run on test/support/loop-harness.js (startLoop with the fixture's fake commands and a fake clock; no process starts); the shared
// helpers are test/support/loop-helpers.js's. What only a process shows is test/integration/cli.test.js's.
import { afterAll, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startLoop as start } from "../../../src/loop/loop.js";
import { createScope, dropScope, scopeFile, takeScope } from "../../../src/loop/scopes.js";
import { fixture, startLoop, status } from "../../support/loop-harness.js";
import { claimRecord, cleanup, exited, concurrent as test, runsDir, setKata, waitFor, within } from "../../support/loop-fixture.js";

afterAll(() => cleanup());

const issue = (id, over = {}) => ({ short_id: id, title: `Issue ${id}`, status: "open", labels: [], owner: null, priority: 1, created_at: "2026-01-01T00:00:00Z", metadata: { "intake.done": "done", "work.status": "ready" }, comments: [], ...over });
const issues = (fx) => JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues;
const statusDir = (fx) => join(fx.repo, ".git/roundhouse");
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

for (const when of ["before", "after"]) {
	test(`a live loop that claims a Run's issue ${when} its kata claim, between the Run's save and its second read, runs it once: the start says it was handed over and its models hold through review`, async () => {
		const fx = await fixture();
		setKata(fx, (s) => { s.issues.g2 = issue("g2", { priority: 3 }); });
		writeFileSync(fx.f("judge.answer"), JSON.stringify({ overlap: 0 })); // the Run beside g1
		writeFileSync(fx.f("linger-g1"), "");
		writeFileSync(fx.f("evaluate-g2"), "close");
		// The loop's claim of g2 waits ("before") until the start has returned: its record is saved and the Run taken.
		let atClaim = false, letClaim;
		const claimGate = new Promise((r) => { letClaim = r; });
		const run = fx.loopRun;
		fx.loopRun = async (cmd, opts) => {
			if (when === "before" && cmd[0] === "kata" && cmd.slice(3, 5).join(" ") === "claim g2") { atClaim = true; await claimGate; } // kata --as <role> claim g2
			return run(cmd, opts);
		};
		const loop = startLoop(fx, ["--slots", "1"]);
		await waitFor(fx, "g1 in the loop's one slot", () => existsSync(fx.f("omp-g1.started")));

		let ticked = false, hookError = null;
		const r = await handVia(fx, loop, ["--issue", "g2", "--generator-model", "good/gen", "--evaluator-model", "good/eval"], async (cmd, opts, run) => {
			if (!ticked && afterScope(fx)(cmd)) { // the owner's admission tick, between the save and the second read
				ticked = true;
				loop.handle.signal("SIGUSR2");
				// a failed wait would read as a refusal of the start: kept, to fail the test itself
				await waitFor(fx, `the loop's claim of g2 (${when})`, () => (when === "before" ? atClaim : existsSync(fx.f("omp-g2.started")))).catch((e) => { hookError = e; });
			}
			return run(cmd, opts);
		});
		letClaim();
		if (hookError) throw hookError;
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
}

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
