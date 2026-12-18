// The Project inspector's Criteria (src/issues/checklists.ts): each acceptance child's findings by round, stale once the
// Criterion changed, the recorded pass current or stale; a body-only Issue has no section.
import { expect, test } from "bun:test";
import { criterionDigest } from "../../../src/issues/criteria.ts";
import { checklistsOf } from "../../../src/issues/checklists.ts";
import { normalizeShow } from "../../../src/issues/status.ts";
import { passRecords } from "../../support/verification-fixture.js";

const SHA = "a".repeat(40), at = "2026-12-17T10:20:30Z";
const child = (id, title, extra = {}) => ({ short_id: id, uid: `u-${id}`, title, body: "", labels: ["acceptance"], status: "open", metadata: {}, ...extra });
const issue = () => ({ issue: { short_id: "a1", uid: "u-a1", title: "Support login", body: "Sign in", status: "open", metadata: {} }, children: [child("c1", "Links sign in"), child("c2", "Links expire once")] });
const finding = (c, round, result, extra = {}) => ({ op: `f-${c.short_id}-${round}`, round, attempt: `e${round}`, commit: SHA, result, reason: "checked",
	subject: { kind: "criterion", uid: c.uid, id: c.short_id, digest: criterionDigest(c.title, c.body), revision: null, contentRevision: null }, requirementsDigest: "x",
	evidence: [{ kind: "command", command: "bun test auth", exit: result === "passed" ? 0 : 1 }], at, ...extra });
const record = (c, ...rounds) => { c.metadata["roundhouse.findings"] = JSON.stringify({ version: 1, rounds }); };
const view = (raw, legacy = []) => checklistsOf(normalizeShow(raw), legacy);
const rowsOf = (v) => v.sections[0].rows.map((r) => [r.id, r.state, r.label]);

test("a failed round then a pass: newest round first, evidence shown, counts per state", () => {
	const raw = issue(), [c1, c2] = raw.children;
	record(c1, finding(c1, 1, "passed"));
	record(c2, finding(c2, 1, "failed"), finding(c2, 2, "passed"));
	const v = view(raw);
	expect(v.counts.criteria).toEqual({ total: 2, passed: 2, failed: 0, open: 0 });
	expect(v.sections.map((s) => [s.key, s.title, s.count, s.note])).toEqual([["criteria", "Criteria", "2/2", null]]);
	expect(rowsOf(v)).toEqual([["c1", "passed", "Passed in round 1"], ["c2", "passed", "Passed in round 2"]]);
	expect(v.sections[0].rows[1].detail.map((d) => d.head)).toEqual(["Round 2 · Passed", "Round 1 · Failed"]);
	expect(v.sections[0].rows[1].detail[1].facts).toEqual([["Finding", "checked"], ["Commit", SHA.slice(0, 12)], ["Evaluator", "e1"], ["Evidence", "bun test auth (exit 1)"], ["Recorded", "2026-12-17 10:20"]]);
});

test("a failed criterion counts failed; an edited one is stale and no longer passed", () => {
	const raw = issue(), [c1, c2] = raw.children;
	record(c1, finding(c1, 1, "passed"));
	record(c2, finding(c2, 1, "failed"));
	expect(view(raw).counts.criteria).toEqual({ total: 2, passed: 1, failed: 1, open: 0 });
	c1.title = "Links sign in within a minute";
	const v = view(raw);
	expect([rowsOf(v)[0][1], v.counts.criteria]).toEqual(["stale", { total: 2, passed: 0, failed: 1, open: 1 }]);
	expect(v.sections[0].rows[0].detail[0].head).toBe("Round 1 · Passed · stale");
});

test("the recorded pass is the section's note, stale once the criterion moves", () => {
	const raw = issue(), rec = passRecords(raw, { candidate: SHA, attempt: "e1" });
	Object.assign(raw.issue.metadata, rec.issue);
	for (const c of raw.children) Object.assign(c.metadata, rec.children[c.short_id]);
	expect(view(raw).sections[0].note).toBe(`Pass recorded for ${SHA.slice(0, 12)} in round 1`);
	raw.children[0].title = "Links sign in within a minute";
	expect(view(raw).sections[0].note).toContain("The recorded pass is stale");
});

test("no finding yet: the loop's log says it; retired ones are listed, never counted; a body-only issue has no section", () => {
	const raw = issue();
	raw.children.push(child("c3", "Old requirement", { status: "closed", closed_reason: "wontfix" }));
	const v = view(raw, [{ id: "c1", state: "needs-work" }]);
	expect(rowsOf(v)).toEqual([["c1", "needs-work", "Needs work"], ["c2", "not-reviewed", "Not yet reviewed"], ["c3", "retired", "Retired: Won't fix"]]);
	expect([v.sections[0].count, v.sections[0].rows[0].detail[0].head]).toEqual(["0/2", "No finding recorded yet."]);
	raw.children = [];
	expect(view(raw)).toEqual({ counts: { criteria: { total: 0, passed: 0, failed: 0, open: 0 } }, sections: [] });
});
