// The Project inspector's Criteria and Tasks (src/issues/checklists.ts) on the docs' example as the real writers leave it
// (test/support/plan-fixtures.js): mid-revision, a failed Criterion and a delegated Task; at the pass, each round kept.
import { expect, test } from "bun:test";
import { checklistsOf } from "../../../src/issues/checklists.ts";
import { criteriaOf } from "../../../src/issues/issue.ts";
import { plansView } from "../../../src/issues/projection.ts";
import { normalizeShow } from "../../../src/issues/status.ts";
import { planScenario } from "../../support/plan-fixtures.js";

const checklists = async (w, logged = []) => { const s = normalizeShow(await w.kata("show", "a1")); return checklistsOf(plansView(s), criteriaOf(s.children, logged)); };
const section = (v, key) => v.sections.find((s) => s.key === key);
const rowsOf = (v, key) => section(v, key).rows.map((r) => [r.id, r.state, r.label]);

test("mid-revision: c2 failed in round 1 with its evidence, the delegated Task in progress, the review round apart, counts per kind", async () => {
	const { w, tasks: t } = await planScenario({ upTo: "delegated" });
	const v = await checklists(w);
	expect(v.sections.map((s) => [s.key, s.title, s.count, s.note])).toEqual([["criteria", "Criteria", "1/2", null], ["plan-generator", "Generator tasks", "3/4", null],
		["plan-evaluator", "Evaluator tasks", "1/1", null]]);
	expect(v.counts).toMatchObject({ criteria: { total: 2, passed: 1, failed: 1, open: 0 }, generator: { active: 1, completed: 3, total: 4 }, evaluator: { completed: 1, total: 1 } });
	expect(rowsOf(v, "criteria")).toEqual([["c1", "passed", "Passed in round 1"], ["c2", "failed", "Failed in round 1"]]);
	const c2 = section(v, "criteria").rows[1];
	expect([c2.icon, c2.tone]).toEqual(["warn", "warning"]);
	expect(c2.detail).toEqual([
		{ head: "Round 1 · Failed", facts: [["Finding", "two sessions redeemed one link"], ["Commit", "111111111111"], ["Evaluator", "e1"], ["Evidence", "bun test auth (exit 1)"], ["Recorded", expect.any(String)]] },
		{ head: null, facts: [["Tasks", [t.redeem, t.race, t.atomic, t.repro].join(", ")]] },
	]);
	const atomic = section(v, "plan-generator").rows.find((r) => r.id === t.atomic);
	expect(atomic).toMatchObject({ title: "Atomic redemption", state: "active", label: "Delegated to delegate-2", icon: "activity", tone: "accent",
		detail: [{ head: null, facts: [["Phase", "build"], ["Round", "Plan"], ["Covers", "c2"], ["Delegate", "delegate-2"], ["Attempt", "g2"], ["Task", t.atomic]] }] });
	expect(rowsOf(v, "plan-evaluator")).toEqual([[t.repro, "completed", "Done"]]);
});

test("at the pass: the newest round first, the earlier failure kept; the current review round before the earlier one, said so", async () => {
	const { w, tasks: t } = await planScenario();
	const v = await checklists(w);
	expect(section(v, "criteria")).toMatchObject({ count: "2/2", note: "Pass recorded for 222222222222 in round 2" });
	expect(section(v, "criteria").rows[1].detail.map((d) => d.head)).toEqual(["Round 2 · Passed", "Round 1 · Failed", null]);
	expect(rowsOf(v, "plan-evaluator")).toEqual([[t.retest, "completed", "Done"], [t.repro, "completed", "Done · Review round 1"]]);
	// an edited Criterion: its result is stale and no longer counts as passed; the recorded pass is stale too
	w.issues.c1.title = "A valid link signs the user in within a minute";
	const edited = await checklists(w);
	expect([rowsOf(edited, "criteria")[0][1], edited.counts.criteria, section(edited, "criteria").note]).toEqual(["stale", { total: 2, passed: 1, failed: 0, open: 1 },
		expect.stringContaining("The recorded pass is stale")]);
});

test("no finding yet: the loop's log says it; retired ones are listed but never counted; no Task, no Tasks section", async () => {
	const { w } = await planScenario({ upTo: "delegated" });
	for (const c of ["c1", "c2"]) delete w.issues[c].metadata["roundhouse.findings"];
	w.add({ short_id: "c3", title: "Old requirement", parent: "a1", labels: ["acceptance"], status: "closed", closed_reason: "wontfix" });
	const v = await checklists(w, [{ role: "evaluator", start: "2999-01-01T00:00:00Z" }]);
	expect(rowsOf(v, "criteria")).toEqual([["c1", "needs-work", "Needs work"], ["c2", "needs-work", "Needs work"], ["c3", "retired", "Retired: Won't fix"]]);
	expect([section(v, "criteria").count, section(v, "criteria").rows[0].detail[0].head]).toEqual(["0/2", "No finding recorded yet."]);
	const { w: bare } = await planScenario({ upTo: "delegated" });
	for (const [id, i] of Object.entries(bare.issues)) if (i.labels.includes("task")) delete bare.issues[id];
	for (const r of ["generator", "evaluator"]) delete bare.issues.a1.metadata[`roundhouse.plan.${r}`];
	expect((await checklists(bare)).sections.map((s) => s.key)).toEqual(["criteria"]);
});
