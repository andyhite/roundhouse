// src/issues/kind.ts: the one classification of a kata record, and the statuses it leaves (src/issues/status.ts).
import { expect, test } from "bun:test";
import { classify, isDeliverable, kindWhy } from "../../../src/issues/kind.ts";
import { issueStatus, migrateStatuses, normalizeShow, statusMigration } from "../../../src/issues/status.ts";
import { children, kinds, malformed, task } from "../../support/kind-fixtures.js";

test("each of the four kinds, and a source mirror, reads as what its markers say", () => {
	expect(classify(kinds.epic, { children: [kinds.issue, kinds.criterion] })).toEqual({ kind: "epic", problem: null });
	// an issue with only a criterion and a task under it stays an issue: child count never makes an epic
	expect(classify(kinds.issue, { children: [kinds.criterion, kinds.task] }).kind).toBe("issue");
	expect(classify(kinds.issue).kind).toBe("issue");
	expect(classify(kinds.mirror).kind).toBe("issue");
	expect(classify(kinds.criterion).kind).toBe("criterion");
	expect(classify(kinds.task).kind).toBe("task");
	expect(classify({ ...kinds.task, metadata: { ...task, "roundhouse.role": "evaluator", "roundhouse.version": 1 } }).kind).toBe("task");
	// show's shapes: label objects, the parent beside the issue; a show's child carries no parent, its caller names it
	expect(classify(normalizeShow({ issue: { short_id: "tk1", metadata: task }, labels: [{ label: "task" }], parent: { short_id: "is1" } })).kind).toBe("task");
	expect(classify({ ...kinds.task, parent: null }, { parent: "is1" }).kind).toBe("task");
});

test("a missing, partial or conflicting marker is malformed, never an issue or a task, and says why", () => {
	for (const [name, [row, words]] of Object.entries(malformed)) {
		const c = classify(row);
		expect([name, c.kind, c.problem]).toEqual([name, "malformed", expect.stringContaining(words)]);
		expect([name, isDeliverable(row), kindWhy(row)]).toEqual([name, false, expect.stringMatching(/^malformed: .*repair its labels or metadata$/)]);
	}
});

test("only deliverables have a status: children of every kind read as none, whatever their metadata claims", () => {
	expect(issueStatus(kinds.issue)).toBe("ready");
	expect(issueStatus(kinds.epic)).toBe("ready");
	expect(issueStatus(kinds.mirror)).toBeNull();
	for (const c of children) expect([c.short_id, issueStatus(c)]).toEqual([c.short_id, null]);
});

test("status migration writes nothing on a criterion, task or malformed record, lane labels or not", async () => {
	const lane = (r) => ({ ...r, labels: [...r.labels, "needs-review"], metadata: { ...r.metadata, "work.status": undefined } });
	const rows = children.map(lane), writes = [];
	for (const r of rows) expect([r.short_id, statusMigration(r)]).toEqual([r.short_id, null]);
	await migrateStatuses(async (args) => { writes.push(args); }, rows);
	expect(writes).toEqual([]);
	// a plain issue with the same lane label still migrates
	expect(statusMigration(lane(kinds.issue))?.status).toBe("review");
});
