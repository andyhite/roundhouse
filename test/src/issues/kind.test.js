// src/issues/kind.ts: the one classification of a kata record, and the statuses it leaves (src/issues/status.ts).
import { expect, test } from "bun:test";
import { classify, isDeliverable, kindWhy } from "../../../src/issues/kind.ts";
import { issueStatus, migrateStatuses, normalizeShow, statusMigration } from "../../../src/issues/status.ts";
import { children, kinds, lookalike, malformed } from "../../support/kind-fixtures.js";

test("each kind, and a source mirror, reads as what its labels say", () => {
	expect(classify(kinds.epic, { children: [kinds.issue, kinds.criterion] })).toEqual({ kind: "epic", problem: null });
	// an issue with only a criterion under it stays an issue: child count never makes an epic
	expect(classify(kinds.issue, { children: [kinds.criterion] }).kind).toBe("issue");
	expect(classify(kinds.issue).kind).toBe("issue");
	expect(classify(kinds.mirror).kind).toBe("issue");
	expect(classify(kinds.criterion).kind).toBe("criterion");
	// show's shape: label objects, the parent beside the issue
	expect(classify(normalizeShow({ issue: { short_id: "cr9" }, labels: [{ label: "acceptance" }], parent: { short_id: "is1" } })).kind).toBe("criterion");
});

test("a task label or roundhouse.* metadata reserves nothing: the record is a normal deliverable", () => {
	expect(classify(lookalike).kind).toBe("issue");
	expect(isDeliverable(lookalike)).toBe(true);
	expect(kindWhy(lookalike)).toBeNull();
	expect(classify(kinds.issue, { children: [lookalike] }).kind).toBe("epic");
});

test("conflicting labels are malformed, never an issue or a criterion, and say why", () => {
	for (const [name, [row, words]] of Object.entries(malformed)) {
		const c = classify(row);
		expect([name, c.kind, c.problem]).toEqual([name, "malformed", expect.stringContaining(words)]);
		expect([name, isDeliverable(row), kindWhy(row)]).toEqual([name, false, expect.stringMatching(/^malformed: .*repair its labels or metadata$/)]);
	}
});

test("only deliverables have a status: children of every other kind read as none", () => {
	expect(issueStatus(kinds.issue)).toBe("ready");
	expect(issueStatus(kinds.epic)).toBe("ready");
	expect(issueStatus(kinds.mirror)).toBeNull();
	for (const c of children) expect([c.short_id, issueStatus(c)]).toEqual([c.short_id, null]);
});

test("status migration writes nothing on a criterion or malformed record, lane labels or not", async () => {
	const lane = (r) => ({ ...r, labels: [...r.labels, "needs-review"], metadata: { ...r.metadata, "work.status": undefined } });
	const rows = children.map(lane), writes = [];
	for (const r of rows) expect([r.short_id, statusMigration(r)]).toEqual([r.short_id, null]);
	await migrateStatuses(async (args) => { writes.push(args); }, rows);
	expect(writes).toEqual([]);
	// a plain issue with the same lane label still migrates
	expect(statusMigration(lane(kinds.issue))?.status).toBe("review");
});
