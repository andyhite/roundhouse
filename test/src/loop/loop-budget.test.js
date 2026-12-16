// What the loop decides, run in-process: Budget and limits: a run's budget, the limits a loop holds itself to, and the send-back path's rounds limit.
// Run on test/support/loop-harness.js (startLoop with the fixture's fake commands and a fake clock; no process starts); the shared
// helpers are test/support/loop-helpers.js's. What only a process shows is test/integration/cli.test.js's.
import { afterAll, describe, expect } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { tell } from "../../../src/loop/inbox.js";
import { kataCall } from "../../support/fake-loop-kata.js";
import { cli, fixture, NOTIFY_LOG, startLoop, status } from "../../support/loop-harness.js";
import { toasts } from "../../support/loop-helpers.js";
import { cleanup, exited, concurrent as test, readRecord, setKata, waitFor } from "../../support/loop-fixture.js";

afterAll(() => cleanup());

// ── budget: spend comes from the omp costs the log recorded ─────────────────────────────────
describe("budget", () => {
	const logged = (fx, entries) => { mkdirSync(join(fx.repo, ".git/roundhouse"), { recursive: true }); writeFileSync(join(fx.repo, ".git/roundhouse/log.jsonl"), entries.map((e) => JSON.stringify(e)).join("\n") + "\n"); };

	test("an issue whose logged sessions reach budget.issue isn't launched again and asks you, stating its spend", async () => {
		const fx = await fixture({ budget: { issue: 2 } });
		logged(fx, [{ runId: "old", id: "g1", role: "generator", end: "2026-01-01T00:00:00Z", omp: { session: "s0", cost: 0.75 } }]);
		writeFileSync(fx.f("cost-g1"), "1.5");
		const loop = startLoop(fx);
		await waitFor(fx, "the generator", () => existsSync(fx.f("omp-g1.started"))); // $0.75 of $2: it runs
		fx.release(); // $2.25 logged, and g1 goes to review
		await waitFor(fx, "the escalation", () => fx.issue().metadata["work.status"] === "blocked");
		expect(fx.lines("kata.log").find((l) => /^meta set g1 work.attention_msg/.test(l))).toContain("g1's sessions spent $2.25 of its $2.00 budget (budget.issue), so it isn't launched again");
		await waitFor(fx, "the spend in the loop's output", () => loop.out.includes("g1's sessions spent $2.25 of its $2.00 budget")); // printed after the label lands
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.count("tern.log", /^tern new /)).toBe(1); // no evaluator
		expect(fx.issue()).toMatchObject({ owner: null, metadata: { "work.status": "blocked", "work.status_before": "review", "work.attention": "needs-human", "work.attention_msg": expect.stringContaining("$2.25 of its $2.00 budget (budget.issue)") } });
	}, 60_000);

	test("reply --budget raises one issue's limit under a running loop with no restart; it is held again at the new limit, a refused amount posts nothing, and another issue stays held at budget.issue", async () => {
		const fx = await fixture({ budget: { issue: 5 } });
		setKata(fx, (s) => {
			delete s.issues.g1;
			for (const [id, at] of [["g2", "2026-01-02"], ["g3", "2026-01-03"]]) s.issues[id] = { short_id: id, title: `Issue ${id}`, status: "open", labels: [], owner: null, priority: 1, created_at: `${at}T00:00:00Z`, metadata: { "intake.done": "done", "work.status": "review" }, comments: [] };
		});
		logged(fx, ["g2", "g3"].map((id) => ({ runId: `old-${id}`, id, role: "generator", end: "2026-01-01T00:00:00Z", omp: { session: `s-${id}`, cost: 6 } })));
		writeFileSync(fx.f("cost-g2"), "6");
		const loop = startLoop(fx, ["--slots", "2"]);
		const issues = () => JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues;
		await waitFor(fx, "both held", () => ["g2", "g3"].every((id) => issues()[id].metadata["work.status"] === "blocked"));
		const budgets = join(fx.repo, ".git/roundhouse/budgets.json");

		const refused = await cli(fx, ["reply", "g2", "--budget", "4"]);
		expect([refused.code, refused.err]).toEqual([2, expect.stringContaining("$6.00")]);
		expect(issues().g2.comments.filter((c) => c.author === "human")).toEqual([]);
		expect(issues().g2.metadata["work.status"]).toBe("blocked");
		expect(existsSync(budgets)).toBe(false);

		const r = await cli(fx, ["reply", "g2", "--budget", "12"]);
		expect(r.code).toBe(0);
		expect(issues().g2.comments.at(-1)).toMatchObject({ author: "human", body: "Budget for this issue raised to $12." });
		await waitFor(fx, "g2's evaluator, with no restart", () => existsSync(fx.f("omp-g2.started")), 15_000);
		expect(JSON.parse(readFileSync(budgets, "utf8"))).toEqual({ g2: 12 });
		const s = await status(fx);
		expect([s.budget.issues.g2.limit, s.budget.issues.g3.limit]).toEqual([12, 5]);
		expect(s.budget.issues.g2.limitText).toContain("$12.00 issue limit");
		fx.release("g2"); // its evaluator costs $6 more: $12 of $12
		await waitFor(fx, "g2 held again", () => issues().g2.metadata["work.status"] === "blocked", 20_000);
		expect(issues().g2.comments.at(-1).body).toContain("roundhouse reply g2 --budget <usd>");
		expect(issues().g2.comments.at(-1).body).toContain("g2's sessions spent $12.00 of its $12.00 budget");
		expect(existsSync(fx.f("omp-g3.started"))).toBe(false);
		expect(issues().g3.metadata["work.status"]).toBe("blocked");
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 90_000);

	test("--dry-run measures an issue against its own limit in budgets.json, and the others against budget.issue", async () => {
		const fx = await fixture({ budget: { issue: 5 } });
		setKata(fx, (s) => {
			delete s.issues.g1;
			for (const id of ["g2", "g3"]) s.issues[id] = { short_id: id, title: `Issue ${id}`, status: "open", labels: [], owner: null, priority: 1, created_at: "2026-01-02T00:00:00Z", metadata: { "intake.done": "done", "work.status": "review" }, comments: [] };
		});
		logged(fx, ["g2", "g3"].map((id) => ({ runId: `old-${id}`, id, role: "generator", end: "2026-01-01T00:00:00Z", omp: { session: `s-${id}`, cost: 6 } })));
		writeFileSync(join(fx.repo, ".git/roundhouse/budgets.json"), JSON.stringify({ g2: 6 }));
		const dry = await cli(fx, ["--dry-run"], 30_000);
		expect(dry.out).toContain("g3  g3's sessions spent $6.00 of its $5.00 budget (budget.issue)");
		expect(dry.out).toContain("g2  g2's sessions spent $6.00 of its $6.00 budget (its own limit, set with roundhouse reply --budget)");
	}, 60_000);

	test("an issue's own limit is dropped from budgets.json once the issue is no longer open, and kept while it is", async () => {
		const fx = await fixture({ budget: { issue: 5 } });
		mkdirSync(join(fx.repo, ".git/roundhouse"), { recursive: true });
		const file = join(fx.repo, ".git/roundhouse/budgets.json");
		writeFileSync(file, JSON.stringify({ g1: 9, gone: 3 }));
		writeFileSync(fx.f("linger-g1"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "the entry of a closed issue to go", () => JSON.stringify(JSON.parse(readFileSync(file, "utf8"))) === JSON.stringify({ g1: 9 }));
		loop.stop();
		fx.release("g1");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("when the run's logged cost reaches budget.run the loop drains and raises one alert; earlier runs don't count", async () => {
		const fx = await fixture({ budget: { run: 1 }, notify: NOTIFY_LOG });
		logged(fx, [{ runId: "old", id: "g0", role: "generator", end: "2026-01-01T00:00:00Z", omp: { session: "s0", cost: 50 } }]);
		writeFileSync(fx.f("cost-g1"), "1.25");
		const loop = startLoop(fx);
		await waitFor(fx, "the generator", () => existsSync(fx.f("omp-g1.started")));
		fx.release(); // g1 goes to review, which an undrained loop would hand to an evaluator
		expect(await exited(fx, loop, "the loop to drain and exit")).toBe(0);
		expect(loop.out).toContain("This run's sessions spent $1.25 of its $1.00 budget (budget.run). Draining");
		expect(await toasts(fx)).toEqual([`error ${basename(fx.repo)}: The loop is draining: this run spent $1.25 of its $1.00 budget.`]);
		await waitFor(fx, "the hook", () => fx.lines("hook.log").includes("The loop is draining: this run spent $1.25 of its $1.00 budget."));
		expect(fx.count("tern.log", /^tern new /)).toBe(1);
		expect(fx.issue()).toMatchObject({ owner: null, metadata: { "work.status": "review" } });
	}, 60_000);

	test("without budget, logged costs change nothing: the evaluator follows", async () => {
		const fx = await fixture();
		logged(fx, [{ runId: "old", id: "g1", role: "generator", end: "2026-01-01T00:00:00Z", omp: { session: "s0", cost: 500 } }]);
		writeFileSync(fx.f("cost-g1"), "100");
		const loop = startLoop(fx);
		fx.release();
		await waitFor(fx, "both sessions", () => fx.jsonl().filter((r) => r.id === "g1").length >= 3);
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.jsonl().slice(1, 3)).toMatchObject([{ role: "generator", omp: { cost: 100 } }, { role: "evaluator", omp: { cost: 100 } }]);
		expect(fx.count("kata.log", /^meta set g1 work.status blocked/)).toBe(0);
	}, 60_000);

	test("a running session whose transcript cost crosses budget.issue is told once, in its inbox and the feed, and runs on; once it ends, a message to it is dropped and leaves no file", async () => {
		const fx = await fixture({ budget: { issue: 2 } });
		logged(fx, [{ runId: "old", id: "g1", role: "generator", end: "2026-01-01T00:00:00Z", omp: { session: "s0", cost: 0.75 } }]);
		writeFileSync(fx.f("cost-g1"), "0.5");
		writeFileSync(fx.f("linger-g1"), ""); // runs until released, however far the clock moves
		const loop = startLoop(fx);
		await waitFor(fx, "g1 to launch", () => existsSync(fx.f("omp-g1.started")));
		const { inboxFile, ompFile } = readRecord(fx, fx.records()[0]);
		const watches = (n) => { const from = fx.lines("ioreg.log").length; return waitFor(fx, `${n} watch(es)`, () => fx.lines("ioreg.log").length >= from + n); };
		const inbox = () => readFileSync(inboxFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).text);
		const fed = () => loop.out.split("\n").filter((l) => l.includes("budget (budget.issue)"));
		await watches(2);
		expect(inbox()).toEqual([]); // $1.25 of $2.00
		appendFileSync(JSON.parse(readFileSync(ompFile, "utf8")).file, `{"type":"message","message":{"role":"assistant","usage":{"cost":{"total":1}}}}\n`);
		await watches(1);
		expect(inbox()).toEqual(["roundhouse: g1's sessions spent $2.25 of its $2.00 budget (budget.issue). Stop here: commit your work, record work.handoff with what remains, and finish."]);
		expect(fed()).toEqual([expect.stringMatching(/⚑ g1 {2}g1's sessions spent \$2\.25 of its \$2\.00 budget \(budget\.issue\): told its session to hand off$/)]);
		await watches(3);
		expect(inbox()).toHaveLength(1);
		expect(fed()).toHaveLength(1);
		expect(fx.count("tern.log", /^tern close/)).toBe(0); // not killed
		expect(readRecord(fx, fx.records()[0])).toMatchObject({ state: "running", budgetTold: true });
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.jsonl().at(-1)).toMatchObject({ id: "g1", exit: 0, omp: { cost: 1.5 } });
		expect(existsSync(inboxFile)).toBe(false); // finalize removed it
		expect(tell(inboxFile, "too late")).toBe(false);
		expect(existsSync(inboxFile)).toBe(false);
	}, 60_000);
});


// ── limits: the retry thresholds come from .roundhouse.json ─────────────────────────────────
describe("limits", () => {
	test("limits.noProgress 1: one session that leaves the issue where it was asks you", async () => {
		const fx = await fixture({ limits: { noProgress: 1 } });
		writeFileSync(fx.f("exit-g1"), "0");
		const loop = startLoop(fx);
		await waitFor(fx, "the escalation", () => fx.issue().metadata["work.status"] === "blocked");
		expect(fx.lines("kata.log").find((l) => /^meta set g1 work.attention_msg/.test(l))).toContain("1 generator sessions in a row left g1 where it was");
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.count("tern.log", /^tern new /)).toBe(1);
	}, 60_000);

	test("work.status and work.attention put back with kata meta set, not roundhouse reply, relaunch the issue in a running loop", async () => {
		const fx = await fixture({ limits: { noProgress: 1 } });
		writeFileSync(fx.f("exit-g1"), "0");
		const loop = startLoop(fx);
		await waitFor(fx, "the escalation", () => fx.issue().metadata["work.status"] === "blocked");
		rmSync(fx.f("exit-g1")); // the next session waits for release
		expect((await kataCall(["meta", "set", "g1", "work.status", "ready"], fx.env)).code).toBe(0);
		expect((await kataCall(["meta", "set", "g1", "work.attention", "ok"], fx.env)).code).toBe(0); // needs-human alone keeps it waiting on you, unpicked
		loop.p.kill("SIGUSR2"); // stands in for the 60 s tick, which would find it the same way
		await waitFor(fx, "the issue launched again", () => fx.count("tern.log", /^tern new /) === 2, 15_000);
		expect(fx.count("kata.log", /^meta set g1 work.status blocked/)).toBe(1);
		expect(JSON.parse(readFileSync(join(fx.repo, ".git/roundhouse/counters.json"), "utf8"))).toMatchObject({ noProgress: {}, escalated: {} });
		fx.release();
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("work.status and work.attention put back with kata meta set while no loop runs: the next loop launches the issue", async () => {
		const fx = await fixture({ limits: { noProgress: 1 } });
		writeFileSync(fx.f("exit-g1"), "0");
		let loop = startLoop(fx);
		await waitFor(fx, "the escalation", () => fx.issue().metadata["work.status"] === "blocked");
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		rmSync(fx.f("exit-g1"));
		expect((await kataCall(["meta", "set", "g1", "work.status", "ready"], fx.env)).code).toBe(0);
		expect((await kataCall(["meta", "set", "g1", "work.attention", "ok"], fx.env)).code).toBe(0);
		loop = startLoop(fx);
		await waitFor(fx, "the issue launched again", () => fx.count("tern.log", /^tern new /) === 2, 15_000);
		expect(fx.count("kata.log", /^meta set g1 work.status blocked/)).toBe(1);
		fx.release();
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("limits.infra 1: one crashed session drains the loop and raises one alert", async () => {
		const fx = await fixture({ limits: { infra: 1 } });
		writeFileSync(fx.f("exit-g1"), "7");
		const loop = startLoop(fx);
		expect(await exited(fx, loop, "the loop to drain and exit")).toBe(0);
		expect(loop.out).toContain("1 infrastructure failures in a row");
		expect(await toasts(fx)).toEqual([`error ${basename(fx.repo)}: The loop stopped: repeated infrastructure failures.`]);
		expect(fx.count("tern.log", /^tern new /)).toBe(1);
	}, 60_000);

	test("an invalid limits value stops the loop and --dry-run at startup, naming it", async () => {
		const fx = await fixture({ limits: { rounds: 0 } });
		const loop = startLoop(fx, ["--slots", "1"]);
		expect(await exited(fx, loop, "the loop to refuse")).not.toBe(0);
		expect(loop.out + loop.err).toContain("limits.rounds 0 must be a positive integer");
		expect(existsSync(fx.f("omp-g1.argv"))).toBe(false);
		const { code, out, err } = await cli(fx, ["--dry-run"], 30_000);
		expect(code).not.toBe(0);
		expect(out + err).toContain("limits.rounds 0 must be");
	}, 60_000);

	test("an invalid checks value stops the loop at startup, naming each bad part", async () => {
		const fx = await fixture({ checks: { concurrent: 0, scope: "galaxy", fast: true } });
		const loop = startLoop(fx, ["--slots", "1"]);
		expect(await exited(fx, loop, "the loop to refuse")).not.toBe(0);
		expect(loop.out + loop.err).toContain("checks has unknown key fast: only concurrent, scope and timeout; checks.concurrent 0 must be a positive integer; checks.scope \"galaxy\" must be repo or machine");
		expect(existsSync(fx.f("omp-g1.argv"))).toBe(false);
	}, 60_000);
});


// ── the send-back path: evaluator rejected, round counting and the rounds limit ─────────────
// evaluate-g1 (see agent() in test/support/loop-harness.js) makes g1's evaluators reject it (back) or close it;
// each fx.release lets one session through, so a test steps g1 through its sessions in turn.
describe("the send-back path", () => {
	const turn = async (fx, role) => {
		await waitFor(fx, `a ${role} on g1`, () => new RegExp(`/roundhouse-next ${role} g1( |$)`).test(fx.lines("omp-g1.argv").at(-1) ?? ""));
		fx.release("g1");
	};
	const counters = (fx) => { const f = join(fx.repo, ".git/roundhouse/counters.json"); return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : { rounds: {} }; };
	const launches = (fx) => fx.jsonl().map((r) => r.role);

	test("an evaluator that sends the issue back makes the loop count one round and leaves it rejected", async () => {
		const fx = await fixture();
		writeFileSync(fx.f("evaluate-g1"), "back");
		const loop = startLoop(fx);
		await turn(fx, "generator");
		await turn(fx, "evaluator");
		await waitFor(fx, "the round to be counted", () => counters(fx).rounds.g1 === 1);
		expect(fx.count("kata.log", /meta set g1 work.status rejected --if-value reviewing/)).toBe(1); // the relaunched generator may already have claimed it
		expect(launches(fx)).toEqual(["generator", "evaluator"]);
		loop.stop();
		fx.release("g1"); // the relaunched generator
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a send-back at limits.rounds escalates to needs-human naming the rounds, and no third generator launches", async () => {
		const fx = await fixture({ limits: { rounds: 2 } });
		writeFileSync(fx.f("evaluate-g1"), "back");
		const loop = startLoop(fx);
		for (const role of ["generator", "evaluator", "generator", "evaluator"]) await turn(fx, role);
		await waitFor(fx, "blocked", () => fx.issue().metadata["work.status"] === "blocked");
		expect(fx.issue().metadata).toMatchObject({ "work.attention": "needs-human", "work.attention_msg": expect.stringContaining("2 evaluation rounds sent g1 back for work") });
		expect(counters(fx).rounds.g1).toBe(2);
		expect(fx.issue().comments.at(-1).body).toContain("2 evaluation rounds sent g1 back for work");
		expect(loop.out).toContain("2 evaluation rounds sent g1 back for work");
		await fx.rounds("admit", 2); // later admissions leave it alone
		expect(launches(fx)).toEqual(["generator", "evaluator", "generator", "evaluator"]);
		expect(fx.lines("omp-g1.argv").at(-1)).toEndWith("/roundhouse-next evaluator g1");
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("after a send-back the issue is relaunched as a generator, told it was rejected", async () => {
		const fx = await fixture();
		writeFileSync(join(fx.repo, ".kata.toml"), '[project]\nname = "p"\n');
		writeFileSync(fx.f("evaluate-g1"), "back");
		const loop = startLoop(fx);
		await turn(fx, "generator");
		await turn(fx, "evaluator");
		await waitFor(fx, "the second generator", () => fx.lines("omp-g1.argv").at(-1)?.endsWith("/roundhouse-next generator g1 p rejected") && launches(fx).length === 2);
		expect(fx.issue()).toMatchObject({ owner: "generator", metadata: { "work.status": "building", "work.status_before": "rejected" } });
		loop.stop();
		fx.release("g1");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(launches(fx)).toEqual(["generator", "evaluator", "generator"]);
		expect(fx.issue().metadata["work.status"]).toBe("review"); // it went on to another review
	}, 60_000);

	test("an evaluator that closes the issue is not relaunched, and its round count is gone", async () => {
		const fx = await fixture();
		writeFileSync(fx.f("evaluate-g1"), "close");
		const loop = startLoop(fx);
		await turn(fx, "generator");
		await turn(fx, "evaluator");
		await waitFor(fx, "the evaluator to be finalized", () => launches(fx).length === 2);
		expect(fx.issue().status).toBe("closed");
		await fx.rounds("admit", 2);
		expect(launches(fx)).toEqual(["generator", "evaluator"]);
		expect(fx.lines("omp-g1.argv").at(-1)).toEndWith("/roundhouse-next evaluator g1");
		expect(counters(fx).rounds.g1).toBeUndefined();
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.issue().metadata["work.status"]).not.toBe("review"); // closed: no status
	}, 60_000);

	test("an evaluator session that leaves the issue open leaves it in review", async () => {
		const fx = await fixture();
		const loop = startLoop(fx);
		await turn(fx, "generator");
		await turn(fx, "evaluator");
		await waitFor(fx, "the evaluator to be finalized", () => launches(fx).length === 2);
		expect(fx.issue()).toMatchObject({ status: "open", metadata: { "work.status": "review" } });
		loop.stop();
		fx.release("g1");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);
});
