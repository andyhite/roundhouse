// issueStatus, statusUnderHold and releasedStatus (src/issues/status.ts): an issue's one status from its work.status metadata.
import { describe, expect, test } from "bun:test";
import { snapshot } from "../../../src/issues/handoff.ts";
import { issueStatus, normalizeShow, releasedStatus, statusUnderHold } from "../../../src/issues/status.ts";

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

describe("kata show shape", () => {
	// Real `kata show sghq --json` for a leaf issue: no children key at all.
	const leaf = { comments: [], comments_truncated: false, issue: { short_id: "sghq", status: "open", title: "Leaf", metadata: { "work.branch": "b" } }, kata_api_version: 1, labels: [{ label: "x" }], links: [], parent: null, web_url: "u" };
	test("absent or null collections normalize to empty; every consumer works", () => {
		const n = normalizeShow(leaf);
		expect(n.children).toEqual([]);
		expect(normalizeShow({ issue: {}, children: null, links: null, comments: null, labels: null })).toMatchObject({ children: [], links: [], comments: [], labels: [] });
		expect(snapshot(n, "h").children).toEqual({});
		expect(() => n.children.map((c) => c.title)).not.toThrow();
		expect(() => normalizeShow({})).toThrow("no issue");
	});
	test("children present are kept", () => {
		expect(snapshot(normalizeShow({ ...leaf, children: [{ short_id: "c1", status: "closed", labels: ["acceptance"] }, { short_id: "other", status: "open" }] }), "h").children).toEqual({ c1: "closed" });
	});
});
