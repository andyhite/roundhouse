// issueStatus, statusUnderHold and releasedStatus (src/loop/core.js): an issue's one status from its work.status metadata.
import { expect, test } from "bun:test";
import { issueStatus, releasedStatus, statusUnderHold } from "../src/issues/status.js";

const row = (meta = {}, { labels = [], status = "open" } = {}) => ({ short_id: "a1", status, labels, metadata: meta });
const st = (s, more = {}) => row({ "intake.done": "done", "work.status": s, ...more });

test("work.status is the status", () => {
	for (const s of ["triage", "ready", "building", "review", "reviewing", "rejected", "approved", "blocked"]) expect(issueStatus(st(s))).toBe(s);
});

test("no work.status yet: triage until intake.done, then ready; an unknown value reads the same", () => {
	expect(issueStatus(row({}))).toBe("triage");
	expect(issueStatus({ short_id: "a1", labels: [] })).toBe("triage");
	expect(issueStatus(row({ "intake.done": "done" }))).toBe("ready");
	expect(issueStatus(row({ "work.status": "bogus", "intake.done": "done" }))).toBe("ready");
	expect(issueStatus(row({ "work.status": "bogus" }))).toBe("triage");
});

test("old lane labels are not read", () => {
	expect(issueStatus(row({ "intake.done": "done" }, { labels: ["needs-human", "generating"] }))).toBe("ready");
	expect(issueStatus(row({ "work.status": "review" }, { labels: ["needs-work"] }))).toBe("review");
});

test("statusUnderHold: a blocked issue's status_before, else triage/ready; anything else its own status", () => {
	expect(statusUnderHold(st("blocked", { "work.status_before": "review" }))).toBe("review");
	expect(statusUnderHold(st("blocked", { "work.status_before": "building" }))).toBe("building");
	expect(statusUnderHold(st("blocked"))).toBe("ready");
	expect(statusUnderHold(row({ "work.status": "blocked" }))).toBe("triage");
	expect(statusUnderHold(st("blocked", { "work.status_before": "blocked" }))).toBe("ready");
	expect(statusUnderHold(st("reviewing", { "work.status_before": "ready" }))).toBe("reviewing");
});

test("releasedStatus: building back to what it was claimed from, reviewing to review", () => {
	expect(releasedStatus(st("building"))).toBe("ready");
	expect(releasedStatus(st("building", { "work.status_before": "ready" }))).toBe("ready");
	expect(releasedStatus(st("building", { "work.status_before": "rejected" }))).toBe("rejected");
	expect(releasedStatus(st("reviewing"))).toBe("review");
	expect(releasedStatus(st("approved"))).toBe("approved");
	expect(releasedStatus(st("blocked"))).toBe("blocked");
});

test("acceptance, source and closed issues are no pipeline item", () => {
	for (const f of [issueStatus, statusUnderHold, releasedStatus]) {
		expect(f(row({ "work.status": "ready" }, { labels: ["acceptance"] }))).toBeNull();
		expect(f(row({}, { labels: ["source"] }))).toBeNull();
		expect(f(row({ "work.status": "review" }, { status: "closed" }))).toBeNull();
	}
});

test("kata show's shape: label objects beside the issue", () => {
	const shown = (meta, labels = [], status = "open") => ({ issue: { short_id: "a1", status, labels, metadata: meta }, labels: labels.map((label) => ({ label, author: "x" })) });
	expect(issueStatus(shown({ "work.status": "blocked", "work.status_before": "rejected" }))).toBe("blocked");
	expect(statusUnderHold(shown({ "work.status": "blocked", "work.status_before": "rejected" }))).toBe("rejected");
	expect(issueStatus(shown({ "work.status": "review" }, [], "closed"))).toBeNull();
	expect(issueStatus(shown({ "work.status": "review" }, ["acceptance"]))).toBeNull();
	expect(issueStatus({ issue: { status: "open", metadata: { "work.status": "reviewing" } } })).toBe("reviewing");
});
