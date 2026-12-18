// What the loop's readers do with each record kind (src/issues/kind.ts): intake, --dry-run's reasons, direct Runs and an
// epic Run's membership never admit a criterion or a malformed record. Pure functions: no process, no clock.
import { expect, test } from "bun:test";
import { skipReason } from "../../../src/loop/admission.ts";
import { intakeKind } from "../../../src/loop/intake.ts";
import { epicRefusal, issueRefusal, membership } from "../../../src/loop/scopes.ts";
import { all, children, kinds, lookalike, malformed } from "../../support/kind-fixtures.js";

const fresh = (r) => ({ ...r, metadata: Object.fromEntries(Object.entries(r.metadata).filter(([k]) => k !== "intake.done" && k !== "work.status")) });

test("intake checks a new issue, exempts a criterion as before, and leaves a malformed record unmarked", () => {
	expect(intakeKind(fresh(kinds.issue), undefined)).toBe("check");
	expect(intakeKind(fresh(kinds.criterion), undefined)).toBe("exempt");
	expect(intakeKind(fresh(lookalike), undefined)).toBe("check");
	for (const [r] of Object.values(malformed)) expect([r.short_id, intakeKind(fresh(r), undefined)]).toEqual([r.short_id, "wait"]);
	// owned or the repair issue: still no mark on a record that is no deliverable
	const [bad] = malformed.criterionAndSource;
	expect(intakeKind({ ...fresh(bad), owner: "generator" }, bad.short_id)).toBe("wait");
});

test("--dry-run names why each child never launches, before its owner or a ready-looking status", () => {
	const c = { open: all, ready: new Set(all.map((r) => r.short_id)), gate: null, limit: () => null, paused: false, slots: 1, inUse: 0 };
	expect(skipReason(kinds.criterion, c)).toBe("acceptance criterion: its parent's evaluator checks it");
	for (const [r, words] of Object.values(malformed)) expect(skipReason(r, c)).toContain(words);
});

test("a direct Run of a criterion or malformed record is refused, as an issue Run and as an epic Run", () => {
	for (const r of children) {
		expect([r.short_id, issueRefusal(r.short_id, { open: all, ready: all })]).toEqual([r.short_id, expect.stringMatching(new RegExp(`^${r.short_id} can't run now: (acceptance criterion|malformed)`))]);
		expect([r.short_id, epicRefusal(r.short_id, { open: all })]).toEqual([r.short_id, expect.stringMatching(new RegExp(`^${r.short_id} can't run now: (acceptance criterion|malformed)`))]);
	}
	expect(issueRefusal("is1", { open: all, ready: all })).toBeNull();
	expect(epicRefusal("ep1", { open: all })).toBeNull();
});

// A show's children carry no parent (real kata), so membership names it.
const tree = (kids) => async (ref) => ({ children: (kids[ref] ?? []).map((r) => ({ ...r, parent: null })) });

test("an epic Run reserves and builds only deliverables: a criterion under an issue neither joins the Run nor holds the issue back", async () => {
	const m = await membership(tree({ ep1: [kinds.issue, kinds.criterion], is1: [{ ...kinds.criterion, short_id: "cr2" }] }), "ep1");
	expect([[...m.all.keys()], m.work]).toEqual([["is1"], ["is1"]]);
});

test("a task-labelled issue is a normal member: it joins the Run, and its parent waits on it", async () => {
	const m = await membership(tree({ ep1: [kinds.issue], is1: [lookalike] }), "ep1");
	expect([[...m.all.keys()], m.work]).toEqual([["is1", "lk1"], ["lk1"]]);
});

test("an open malformed child joins no Run and is never work, but holds its parent back until it is repaired or closed", async () => {
	const bad = malformed.criterionAndSource[0];
	const open = await membership(tree({ ep1: [kinds.issue], is1: [bad] }), "ep1");
	expect([[...open.all.keys()], open.work]).toEqual([["is1"], []]);
	const closed = await membership(tree({ ep1: [kinds.issue], is1: [{ ...bad, status: "closed" }] }), "ep1");
	expect(closed.work).toEqual(["is1"]);
});
