// issueStatus and statusUnderHold (src/core.js): an issue's one status from its labels and intake.done meta.
import { expect, test } from "bun:test";
import { issueStatus, statusUnderHold } from "../src/core.js";

const row = (labels, { intake = true, status = "open" } = {}) => ({ short_id: "a1", status, labels, metadata: intake ? { "intake.done": "done" } : {} });

test("each rule on its own", () => {
	for (const [labels, want] of [[["needs-human"], "blocked"], [["evaluating"], "reviewing"], [["generating"], "building"], [["merging"], "approved"], [["needs-review"], "review"], [["needs-work"], "rejected"], [["bug"], "ready"]])
		expect([labels, issueStatus(row(labels))]).toEqual([labels, want]);
	expect(issueStatus(row([], { intake: false }))).toBe("triage");
	expect(issueStatus({ short_id: "a1", labels: [] })).toBe("triage");
});

test("first match wins", () => {
	for (const [labels, want] of [
		[["needs-review", "evaluating"], "reviewing"], [["needs-human", "needs-review"], "blocked"], [["needs-human", "evaluating"], "blocked"],
		[["evaluating", "generating"], "reviewing"], [["generating", "merging"], "building"], [["merging", "needs-review"], "approved"],
		[["needs-work", "needs-review"], "review"], [["needs-work", "generating"], "building"],
	]) expect([labels, issueStatus(row(labels))]).toEqual([labels, want]);
	expect(issueStatus(row(["needs-work"], { intake: false }))).toBe("rejected"); // a lane beats triage
});

test("statusUnderHold skips needs-human and nothing else", () => {
	expect(statusUnderHold(row(["needs-human", "needs-review"]))).toBe("review");
	expect(statusUnderHold(row(["needs-human", "needs-work", "generating"]))).toBe("building");
	expect(statusUnderHold(row(["needs-human"]))).toBe("ready");
	expect(statusUnderHold(row(["needs-human"], { intake: false }))).toBe("triage");
	expect(statusUnderHold(row(["evaluating", "needs-review"]))).toBe("reviewing");
});

test("acceptance, source and closed issues are no pipeline item", () => {
	for (const f of [issueStatus, statusUnderHold]) {
		expect(f(row(["acceptance"]))).toBeNull();
		expect(f(row(["source", "needs-human"]))).toBeNull();
		expect(f(row(["acceptance", "needs-review"]))).toBeNull();
		expect(f(row(["needs-review"], { status: "closed" }))).toBeNull();
	}
});

test("kata show's shape: label objects beside the issue", () => {
	const shown = (labels, status = "open") => ({ issue: { short_id: "a1", status, labels, metadata: { "intake.done": "done" } }, labels: labels.map((label) => ({ label, author: "x" })) });
	expect(issueStatus(shown(["needs-human", "needs-work"]))).toBe("blocked");
	expect(statusUnderHold(shown(["needs-human", "needs-work"]))).toBe("rejected");
	expect(issueStatus(shown(["needs-review"], "closed"))).toBeNull();
	expect(issueStatus({ issue: { status: "open" }, labels: [{ label: "evaluating" }] })).toBe("reviewing");
});
