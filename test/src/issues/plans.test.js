// Agent plans' Task operations (src/issues/plans.ts) and their CLI (roundhouse issue <id> tasks|task), on an in-memory
// kata (test/support/fake-plan-kata.js): stable Task ids, role lineage, many-to-many Criterion links, revision fencing,
// idempotency, concurrent and stale writers, a person's edits in kata, recovery after each partial write, and the gate
// that keeps writers off for shared projects. test/probes/plans.js proves the same protocol on the real kata.
import { describe, expect, test } from "bun:test";
import { planKata } from "../../support/fake-plan-kata.js";
import { readPlans, writePlan, PlanError, planKey, createKey, unsettled } from "../../../src/issues/plans.ts";
import { main } from "../../../src/issues/issue.ts";

const ENV = { ROUNDHOUSE_PLAN_WRITES: "isolated" };
const FINDINGS = "token storage written and covered by the unit tests";
const WHY = "superseded by the atomic redemption step: the old approach raced under load";

function world() {
	const w = planKata();
	w.add({ short_id: "a1", title: "Support passwordless login", owner: "generator", metadata: { "work.run": "run-1" } });
	w.add({ short_id: "c1", title: "A valid link signs in", parent: "a1", labels: ["acceptance"] });
	w.add({ short_id: "c2", title: "A link can't be reused", parent: "a1", labels: ["acceptance"] });
	w.add({ short_id: "b1", title: "Another issue", owner: null });
	w.add({ short_id: "cx", title: "A foreign criterion", parent: "b1", labels: ["acceptance"] });
	const write = (op, request, { role = "generator", attempt = "run-1", rev, env = ENV } = {}) =>
		writePlan(w.kata, "a1", { role, attempt, rev: rev ?? record(role)?.rev ?? 0, op, request }, env);
	const record = (role = "generator") => { const v = w.issues.a1.metadata[planKey(role)]; return v === undefined ? null : JSON.parse(v); };
	const plans = (role) => readPlans(w.kata, "a1", role);
	const lead = (owner, run) => Object.assign(w.issues.a1, { owner, metadata: { ...w.issues.a1.metadata, "work.run": run } });
	const children = () => Object.values(w.issues).filter((i) => i.parent === "a1" && i.labels.includes("task"));
	return { w, write, record, plans, lead, children };
}
const append = (title, extra = {}) => ({ kind: "append", title, ...extra });
const refused = async (p, code = "refused") => { const e = await p.then(() => null, (x) => x); expect(e).toBeInstanceOf(PlanError); expect(e.code).toBe(code); return e; };

describe("plan operations", () => {
	test("a Task keeps its id and uid through rename, reorder, start, complete, reopen and retire; links are many-to-many", async () => {
		const { w, write, plans } = world();
		const t1 = (await write("op-1", append("Store tokens", { phase: "build", criteria: ["c1", "c2"] }))).task;
		const t2 = (await write("op-2", append("Redeem tokens", { criteria: ["UID000003"] }))).task;
		const uid = w.issues[t1].uid;
		expect(w.issues[t1].metadata).toMatchObject({ "roundhouse.kind": "task", "roundhouse.role": "generator", "roundhouse.version": "1", "roundhouse.lineage": "1", "roundhouse.order": "1", "roundhouse.op": "op-1", "roundhouse.phase": "build" });
		expect(w.issues[t1].labels).toEqual(["task"]);
		await write("op-3", { kind: "rename", task: t1, title: "Store hashed tokens" });
		await write("op-4", { kind: "reorder", task: t1, order: 5, phase: "verify" });
		await write("op-5", { kind: "start", task: t1, worker: "delegate-1" });
		expect((await plans()).tasks.find((t) => t.id === t1).state).toBe("active");
		await write("op-6", { kind: "complete", task: t1, message: FINDINGS, evidence: ["test:bun test auth"] });
		expect(w.issues[t1].evidence).toEqual(["test:bun test auth"]);
		await write("op-7", { kind: "reopen", task: t1, message: "the race reproduces again" });
		const r = await write("op-8", { kind: "retire", task: t1, message: WHY });
		expect(r.rev).toBe(8);
		const { tasks } = await plans("generator");
		expect(tasks.map((t) => [t.id, t.uid, t.title, t.order, t.phase, t.state, t.closedReason])).toEqual([
			[t2, w.issues[t2].uid, "Redeem tokens", 2, null, "pending", null],
			[t1, uid, "Store hashed tokens", 5, "verify", "retired", "wontfix"],
		]);
		// c2 is linked by both Tasks, t1 links both Criteria
		expect(tasks.find((t) => t.id === t1).criteria).toEqual([{ uid: "UID000002", id: "c1" }, { uid: "UID000003", id: "c2" }]);
		expect(tasks.filter((t) => t.criteria.some((c) => c.id === "c2")).map((t) => t.id).sort()).toEqual([t1, t2].sort());
	});

	test("only Criteria of the Issue link; Tasks, foreign and unknown ids are refused with nothing written", async () => {
		const { w, write, children } = world();
		const t1 = (await write("op-1", append("Step"))).task;
		for (const ref of [t1, "cx", "zz99"]) await refused(write(`bad-${ref}`, append("Linked", { criteria: [ref] })));
		expect(children().length).toBe(1);
	});

	test("role lineage: each role writes only its own plan, and a replacement generator continues the same one", async () => {
		const { write, record, plans, lead, w } = world();
		const g = (await write("g-1", append("Implement"))).task;
		// the evaluator isn't the lead while the generator holds the issue
		await refused(write("e-1", append("Verify"), { role: "evaluator", attempt: "run-1" }));
		lead("evaluator", "run-2");
		const e = (await write("e-1", append("Reproduce the race"), { role: "evaluator", attempt: "run-2" })).task;
		await refused(write("e-2", { kind: "rename", task: g, title: "Hijacked" }, { role: "evaluator", attempt: "run-2" }));
		await refused(write("g-2", append("Late"), { attempt: "run-1" })); // the old generator: no longer the lead
		expect(w.issues[g].title).toBe("Implement");
		// a new generator attempt takes the plan over: same lineage, every Task kept
		lead("generator", "run-3");
		await write("g-3", { kind: "rename", task: g, title: "Implement atomically" }, { attempt: "run-3" });
		expect(record()).toMatchObject({ lineage: 1, rev: 2, writer: "run-3", pending: null });
		expect(record("evaluator")).toMatchObject({ lineage: 1, rev: 1, writer: "run-2" });
		const all = (await plans()).tasks;
		expect(all.map((t) => [t.id, t.role, t.lineage])).toEqual([[e, "evaluator", 1], [g, "generator", 1]]);
		expect((await plans("evaluator")).tasks.map((t) => t.id)).toEqual([e]);
	});

	test("review rounds: each evaluator attempt starts a new round, earlier rounds stay inspectable and settle only by retire; a sent-back generator keeps its plan", async () => {
		const { w, write, record, plans, lead } = world();
		const g1 = (await write("g-1", append("Store tokens"))).task;
		await write("g-2", { kind: "complete", task: g1, message: FINDINGS, evidence: ["commit:abc123"] });
		const g2 = (await write("g-3", append("Redeem links"))).task;
		// round 1: the evaluator finds the race and fails, leaving its reproduction step open
		lead("evaluator", "run-2");
		const e1 = (await write("e-1", append("Reproduce the race"), { role: "evaluator", attempt: "run-2" })).task;
		expect(record("evaluator")).toMatchObject({ lineage: 1, writer: "run-2" });
		// rejection: the replacement generator finds its whole plan, completed and unfinished, and adds a corrective step
		lead("generator", "run-3");
		expect((await plans("generator")).tasks.map((t) => [t.id, t.state])).toEqual([[g1, "completed"], [g2, "pending"]]);
		const g3 = (await write("g-4", append("Redeem atomically"), { attempt: "run-3" })).task;
		await write("g-5", { kind: "retire", task: g2, message: "superseded by the atomic redemption step", supersededBy: g3 }, { attempt: "run-3" });
		expect(record()).toMatchObject({ lineage: 1, writer: "run-3" });
		// round 2: a new evaluator attempt; its first write opens lineage 2, round 1 stays as it ended
		lead("evaluator", "run-4");
		const e2 = (await write("e-2", append("Race two sessions"), { role: "evaluator", attempt: "run-4" })).task;
		expect(record("evaluator")).toMatchObject({ lineage: 2, writer: "run-4", rev: 2 });
		expect((await plans("evaluator")).tasks.map((t) => [t.id, t.lineage, t.state])).toEqual([[e1, 1, "pending"], [e2, 2, "pending"]]);
		// an earlier round's task can't be completed, renamed or started in this round: only a truthful retire settles it
		for (const req of [{ kind: "complete", task: e1, message: FINDINGS, evidence: ["test:bun test"] }, { kind: "rename", task: e1, title: "Mine now" }, { kind: "start", task: e1, worker: "w" }])
			expect((await refused(write(`x-${req.kind}`, req, { role: "evaluator", attempt: "run-4" }))).message).toMatch(/earlier round: only retire settles it/);
		await write("e-3", { kind: "retire", task: e1, message: WHY }, { role: "evaluator", attempt: "run-4" });
		expect(w.issues[e1]).toMatchObject({ status: "closed", closed_reason: "wontfix" });
		// the round-1 evaluator resuming late is no lead, and can't reach either plan
		await refused(write("e-late", append("Late"), { role: "evaluator", attempt: "run-2" }));
		expect(record("evaluator")).toMatchObject({ lineage: 2, rev: 3, writer: "run-4" });
		// the same attempt writing again stays in its round
		await write("e-4", append("Check reuse"), { role: "evaluator", attempt: "run-4" });
		expect(record("evaluator").lineage).toBe(2);
	});

	test("unsettled names every open task of the roles asked, an interrupted write and a broken marker; a closed plan is settled", async () => {
		const { w, write, lead } = world();
		const g = (await write("g-1", append("Implement"))).task;
		lead("evaluator", "run-2");
		await write("e-1", append("Verify"), { role: "evaluator", attempt: "run-2" });
		const shown = () => ({ issue: w.issues.a1, children: Object.values(w.issues).filter((i) => i.parent === "a1") });
		expect(unsettled("a1", shown(), ["generator"])).toEqual([`generator task ${g} (Implement) is open`]);
		expect(unsettled("a1", shown(), ["generator", "evaluator"])).toHaveLength(2);
		w.issues[g].status = "closed";
		expect(unsettled("a1", shown(), ["generator"])).toEqual([]);
		w.add({ short_id: "m1", title: "Half a task", parent: "a1", labels: ["task"] });
		expect(unsettled("a1", shown(), ["generator"])).toEqual([expect.stringMatching(/^m1 carries task markers/)]);
		expect(unsettled("b1", { issue: w.issues.b1, children: [] }, ["generator", "evaluator"])).toEqual([]);
	});

	test("a stale expected revision is a conflict with nothing written", async () => {
		const { w, write, record } = world();
		await write("op-1", append("One"));
		const before = w.calls.length;
		await refused(write("op-2", append("Two"), { rev: 0 }), "conflict");
		expect(w.calls.slice(before).map((c) => c[0])).toEqual(["show"]);
		expect(record().rev).toBe(1);
	});

	test("a retried operation answers its receipt: no second Task, no second revision", async () => {
		const { write, children } = world();
		const first = await write("op-1", append("One"), { rev: 0 });
		expect(await write("op-1", append("One"), { rev: 0 })).toEqual({ applied: false, rev: 1, task: first.task });
		await write("op-2", append("Two"));
		// its receipt is gone now, but the Task it made still answers for it
		expect(await write("op-1", append("One"), { rev: 0 })).toEqual({ applied: false, rev: 2, task: first.task });
		expect(children().length).toBe(2);
	});

	test("a lost acknowledgment of the last write: the retry finds the operation done", async () => {
		const { w, write, record, children } = world();
		let lose = true;
		w.before = (args) => { if (lose && args[0] === "meta" && args[3] === planKey("generator") && JSON.parse(args[4]).rev === 1) { lose = false; w.before = null; w.kata(...args).catch(() => {}); throw Object.assign(new Error("kata: connection reset"), { status: 1 }); } };
		await refused(write("op-1", append("One")), "interrupted");
		expect(record()).toMatchObject({ rev: 1, pending: null, last: { op: "op-1" } });
		expect((await write("op-1", append("One"), { rev: 0 })).applied).toBe(false);
		expect(children().length).toBe(1);
	});

	test("concurrent writers at one revision: one lands, the other conflicts and writes nothing", async () => {
		const { write, record, children } = world();
		const results = await Promise.allSettled([write("op-a", append("From checkout A"), { rev: 0 }), write("op-b", append("From checkout B"), { rev: 0 })]);
		expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
		expect(results.find((r) => r.status === "rejected").reason.code).toBe("conflict");
		expect(children().length).toBe(1);
		expect(record().rev).toBe(1);
	});

	test("an old worker resuming mid-operation after a takeover can't advance the plan; its operation is finished once", async () => {
		const { w, write, record, lead, children } = world();
		let paused = null;
		// worker run-1 stops right after recording its intent
		w.before = async (args) => {
			if (args[0] === "show" && record()?.pending?.op === "old-op" && !paused) {
				paused = true;
				w.before = null;
				lead("generator", "run-2");
				await write("new-op", append("Replacement's step"), { attempt: "run-2", rev: 1 }).then(() => {}, (e) => { paused = e; });
			}
		};
		const old = await write("old-op", append("Old worker's step"), { rev: 0 }).then(() => null, (e) => e);
		// the replacement finished the old operation first (rev 1), so its own expected rev 1 holds and lands (rev 2)
		expect(paused).toBe(true);
		expect(old.code).toBe("conflict");
		expect(record()).toMatchObject({ rev: 2, writer: "run-2", pending: null, last: { op: "new-op" } });
		expect(children().map((c) => c.title).sort()).toEqual(["Old worker's step", "Replacement's step"]);
	});

	test("a person's edits in kata are kept, read and respected", async () => {
		const { w, write, plans, children } = world();
		const t1 = (await write("op-1", append("Store tokens"))).task;
		const t2 = (await write("op-2", append("Redeem tokens"))).task;
		const t3 = (await write("op-3", append("Write the concurrency test"))).task;
		w.issues[t1].title = "Store tokens (renamed by hand)";
		Object.assign(w.issues[t2], { status: "closed", closed_reason: "done" });
		w.add({ title: "Added by hand", parent: "a1", labels: ["task"], metadata: { "roundhouse.kind": "task", "roundhouse.role": "generator", "roundhouse.version": "1" } });
		w.issues[t3].labels = []; // a person removed the task label: malformed, never acted on
		await write("op-4", { kind: "reorder", task: t1, order: 9, phase: null });
		await refused(write("op-5", { kind: "complete", task: t2, message: FINDINGS, evidence: ["test:x"] }));
		await refused(write("op-6", { kind: "rename", task: t3, title: "x" }));
		const p = await plans();
		expect(p.tasks.map((t) => [t.title, t.state])).toEqual([["Redeem tokens", "completed"], ["Store tokens (renamed by hand)", "pending"], ["Added by hand", "pending"]]);
		expect(p.problems).toEqual([{ id: t3, problem: expect.stringContaining("no task label") }]);
		expect(children().length).toBe(3);
	});

	describe("recovery after a partial operation", () => {
		const crashOn = (w, when) => { w.before = (args) => { if (when(args)) { w.before = null; throw Object.assign(new Error("kata: daemon went away"), { status: 1 }); } }; };
		test("crashed after its intent, before the create: the retry creates it once", async () => {
			const { w, write, record, children } = world();
			crashOn(w, (a) => a[0] === "create");
			await refused(write("op-1", append("One")), "interrupted");
			expect(record()).toMatchObject({ rev: 0, pending: { op: "op-1" } });
			expect(children().length).toBe(0);
			expect(await write("op-1", append("One"), { rev: 0 })).toMatchObject({ applied: true, rev: 1 });
			expect(children().length).toBe(1);
		});
		test("crashed after the create, before the receipt: the next write finishes it without a duplicate", async () => {
			const { w, write, record, children } = world();
			crashOn(w, (a) => a[0] === "meta" && a[3] === planKey("generator") && JSON.parse(a[4]).rev === 1);
			await refused(write("op-1", append("One")), "interrupted");
			expect(children().length).toBe(1);
			// another operation finishes op-1 first; its own expected rev 0 is then stale
			await refused(write("op-2", append("Two"), { rev: 0 }), "conflict");
			expect(record()).toMatchObject({ rev: 1, pending: null, last: { op: "op-1" } });
			expect(children().length).toBe(1);
		});
		test("crashed after the close, before the receipt: the retry doesn't close twice", async () => {
			const { w, write, record } = world();
			const t = (await write("op-1", append("One"))).task;
			crashOn(w, (a) => a[0] === "meta" && a[3] === planKey("generator") && JSON.parse(a[4]).rev === 2);
			await refused(write("op-2", { kind: "complete", task: t, message: FINDINGS, evidence: ["commit:abc123"] }), "interrupted");
			const closes = () => w.calls.filter((c) => c[0] === "close").length;
			const n = closes();
			expect((await write("op-2", { kind: "complete", task: t, message: FINDINGS, evidence: ["commit:abc123"] }, { rev: 1 })).rev).toBe(2);
			expect(closes()).toBe(n); // the replay reads it closed and leaves it
			expect(w.issues[t].status).toBe("closed");
			expect(record().pending).toBeNull();
		});
		test("an operation kata refuses for good is abandoned: the plan stays as it was", async () => {
			const { w, write, record } = world();
			const t = (await write("op-1", append("One"))).task;
			w.before = (a) => { if (a[0] === "close") throw Object.assign(new Error("kata: validation"), { status: 3 }); };
			await refused(write("op-2", { kind: "retire", task: t, message: WHY }));
			expect(record()).toMatchObject({ rev: 1, pending: null, last: { op: "op-1" } });
		});
	});

	test("writers stay off for shared projects, in managed sessions and for an unreadable record", async () => {
		const { w, write, plans } = world();
		await refused(write("op-1", append("One"), { env: {} }));
		await refused(write("op-1", append("One"), { env: { ...ENV, ROUNDHOUSE_MANAGED: "1" } }));
		expect(w.calls.length).toBe(0);
		w.issues.a1.metadata[planKey("generator")] = "{not json";
		await refused(write("op-1", append("One"), { rev: 0 }));
		expect((await plans()).plans.generator).toEqual({ error: expect.stringContaining("can't be read") });
		expect(Object.values(w.issues).filter((i) => i.parent === "a1").length).toBe(2);
	});

	test("creation keys are stable per Issue, role and operation", () => {
		expect(createKey("U1", "generator", "op-1")).toBe(createKey("U1", "generator", "op-1"));
		expect(new Set([createKey("U1", "generator", "op-1"), createKey("U1", "evaluator", "op-1"), createKey("U2", "generator", "op-1"), createKey("U1", "generator", "op-2")]).size).toBe(4);
	});
});

describe("roundhouse issue <id> tasks|task", () => {
	const cli = async (w, argv, env = ENV) => {
		const out = [], err = [];
		const run = async (cmd) => { try { return { code: 0, out: JSON.stringify(await w.kata(...cmd.slice(1))), err: "", signal: null, timedOut: false }; } catch (e) { return { code: e.status, out: "", err: e.message, signal: null, timedOut: false }; } };
		const code = await main({ argv: ["issue", "a1", ...argv], env, run, stdout: (t) => out.push(t), stderr: (t) => err.push(t) });
		return { code, out: out.join("\n"), err: err.join("\n") };
	};
	const lead = ["--role", "generator", "--attempt", "run-1", "--op"];
	test("append, read, conflict, refusal and usage exit codes", async () => {
		const { w } = world();
		const made = await cli(w, ["task", "append", "--title", "Store tokens", "--criterion", "c1", "--criterion", "c2", "--phase", "build", ...lead, "op-1", "--rev", "0", "--json"]);
		expect(made.code).toBe(0);
		const { task } = JSON.parse(made.out);
		const read = await cli(w, ["tasks", "--role", "generator", "--json"]);
		expect(JSON.parse(read.out)).toMatchObject({ issue: "a1", plans: { generator: { rev: 1, writer: "run-1" }, evaluator: null }, tasks: [{ id: task, title: "Store tokens", phase: "build", criteria: [{ id: "c1" }, { id: "c2" }] }] });
		expect(await cli(w, ["task", "rename", task, "--title", "x", ...lead, "op-2", "--rev", "0"])).toMatchObject({ code: 3, err: expect.stringContaining("revision 1") });
		expect(await cli(w, ["task", "rename", task, "--title", "Store hashed tokens", ...lead, "op-2", "--rev", "1"])).toMatchObject({ code: 0, out: expect.stringContaining("revision 2") });
		expect(await cli(w, ["task", "rename", task, "--title", "Store hashed tokens", ...lead, "op-2", "--rev", "1"])).toMatchObject({ code: 0, out: expect.stringMatching(/^Already wrote/) });
		expect(await cli(w, ["task", "complete", task, "-m", "too short", "--evidence", "test:x", ...lead, "op-3", "--rev", "2"])).toMatchObject({ code: 1, err: expect.stringContaining("nothing written") });
		expect(await cli(w, ["task", "append", "--title", "x", ...lead, "op-4", "--rev", "2"], {})).toMatchObject({ code: 1, err: expect.stringContaining("ROUNDHOUSE_PLAN_WRITES=isolated") });
		for (const bad of [["task", "append", "--title", "x", ...lead, "op-5"], ["task", "start", ...lead, "op-5", "--rev", "2"], ["task", "fly", task, ...lead, "op-5", "--rev", "2"], ["tasks"], ["task", "append", "--title", "x", "--bogus", "1", ...lead, "op-5", "--rev", "2"]])
			expect((await cli(w, bad)).code).toBe(2);
	});
	test("issue <id> label add task is refused like acceptance and source", async () => {
		const { w } = world();
		expect(await cli(w, ["label", "add", "task"])).toMatchObject({ code: 2, err: expect.stringContaining("task marks a step") });
	});
});
