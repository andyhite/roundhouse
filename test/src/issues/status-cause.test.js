// An issue's ticket status, activity, causes and closure (src/issues/status.js): what each reads from kata alone, and
// how work.status_reason follows the status writes through a retry, a hold and an old record that has none.
import { describe, expect, test } from "bun:test";
import { activityOf, causeOf, closureOf, liveActivity, statusWrites, ticketOf, waitsOnYou } from "../../../src/issues/status.js";

// a kata list row with metadata m (intake done), owned by owner
const row = (m = {}, { owner = null, status = "open", ...rest } = {}) => ({ short_id: "a1", status, owner, labels: [], metadata: { "intake.done": "done", ...m }, ...rest });
// kata's writes applied to the row as the fake kata would: a refused --if-value writes nothing after it (a lost race)
function apply(r, writes) {
	const m = { ...r.metadata };
	for (const w of writes) {
		if (w[0] === "comment") continue;
		const [, op, , key] = w;
		if (op === "unset") { delete m[key]; continue; }
		const guard = w.indexOf("--if-value");
		if (guard > 0 && m[key] !== w[guard + 1]) throw Object.assign(new Error("conflict"), { status: 5 });
		m[key] = w[w.length - 1 - (guard > 0 ? 2 : 0)];
	}
	return { ...r, metadata: m };
}
const move = (r, from, to, opts = {}) => apply(r, statusWrites("a1", r, from, to, opts));
const word = (r, opts) => activityOf(r, opts)?.label ?? null;

describe("ticket status, activity and attention are three things", () => {
	test("each work.status reads as one ticket status; a ready issue behind an open blocked-by is Blocked by that alone, and waits on no one", () => {
		const t = (s, extra) => ticketOf(row({ "work.status": s }, extra));
		expect(["triage", "ready", "building", "review", "reviewing", "rejected", "approved", "blocked"].map((s) => t(s))).toEqual(["backlog", "todo", "in-progress", "in-progress", "in-progress", "in-progress", "in-progress", "blocked"]);
		const behind = row({ "work.status": "ready" }, { blocked_by: [{ short_id: "b1", status: "open" }] });
		expect([ticketOf(behind), waitsOnYou(behind)]).toEqual(["blocked", false]);
		expect(ticketOf(row({ "work.status": "ready" }, { blocked_by: [{ short_id: "b1", status: "closed" }] }))).toBe("todo");
		expect(ticketOf(row({}, { labels: ["acceptance"] }))).toBeNull();
		expect(ticketOf(row({ "work.status": "approved" }, { status: "closed" }))).toBe("closed");
	});
	test("attention stays apart from the status: needs-human and stuck wait on you on any status, and a hold with attention ok doesn't", () => {
		for (const s of ["building", "review", "blocked"]) for (const a of ["needs-human", "stuck"]) expect([s, a, waitsOnYou(row({ "work.status": s, "work.attention": a }))]).toEqual([s, a, true]);
		expect(waitsOnYou(row({ "work.status": "blocked", "work.attention": "ok" }))).toBe(false);
		expect(ticketOf(row({ "work.status": "review", "work.attention": "stuck" }))).toBe("in-progress");
	});
	test("activity: working while a session holds it, waiting otherwise; merging only while claimed; a verification stage, a wait on a person and an interrupted claim only once the loop's state says so", () => {
		const a = (m, o, opts) => activityOf(row(m, o), opts);
		expect(a({ "work.status": "building" }, { owner: "generator" })).toEqual({ key: "implementing", label: "Implementing", waiting: false });
		expect(a({ "work.status": "review" })).toEqual({ key: "awaiting-review", label: "Awaiting review", waiting: true });
		expect(word(row({ "work.status": "reviewing" }, { owner: "evaluator" }))).toBe("Reviewing");
		// an approved issue no session holds: kata alone can't say what its pull request waits for
		expect([word(row({ "work.status": "approved" }, { owner: "evaluator" })), word(row({ "work.status": "approved" }))]).toEqual(["Merging", "Unknown"]);
		const pr = (pull) => word(row({ "work.status": "approved" }), { pull });
		// a record with no kind (an older loop's) still says its wait; a round that couldn't read it keeps its last wait for the notice, not the activity
		expect([pr({ wait: "approval" }), pr({ wait: "merge" }), pr({ kind: "pending", checking: true }), pr({ kind: "pending", checking: false }), pr({ kind: null, state: "not followed: gh failed" }),
			pr({ wait: "approval", kind: null, state: "not followed: gh failed" }), pr({ wait: "merge", kind: null, state: "not followed: gh failed" })])
			.toEqual(["Awaiting approval", "Awaiting merge", "Verifying", "Merging", "Unknown", "Unknown", "Unknown"]);
		// its own session's check: waiting in line, then running; a claim no session holds is interrupted whatever its check
		const merge = row({ "work.status": "approved" }, { owner: "evaluator" });
		expect([word(merge, { live: true, check: "waiting" }), word(merge, { live: true, check: "running" }), word(merge, { live: false, check: "running" })]).toEqual(["Awaiting verification", "Verifying", "Interrupted"]);
		expect(word(row({ "work.status": "building", "work.status_before": "rejected", "work.status_reason": "verification" }, { owner: "generator" }), { check: "running" })).toBe("Verifying");
		expect(word(row({ "work.status": "review" }), { check: "running" })).toBe("Awaiting review"); // a waiting one has no session of its own to check
		// a claim no session of the loop holds (live false): interrupted; unknown (undefined) keeps what kata says
		expect(a({ "work.status": "building" }, { owner: "generator" }, { live: false })).toEqual({ key: "interrupted", label: "Interrupted", waiting: true });
		expect(word(row({ "work.status": "building" }, { owner: "generator" }), { live: true })).toBe("Implementing");
		expect(liveActivity(a({ "work.status": "review" }), { live: false })?.key).toBe("awaiting-review"); // waiting needs no session
		expect([a({ "work.status": "ready" }), a({ "work.status": "blocked" }), a({}, { status: "closed" })]).toEqual([null, null, null]);
	});
	test("closure: kata's reasons by name, delivered only for done; a reason kata never gave stays unknown", () => {
		const c = (reason) => closureOf(row({}, { status: "closed", closed_reason: reason }));
		expect(["done", "wontfix", "duplicate", "superseded", "audit-no-change", null, "toString"].map(c)).toEqual([
			{ reason: "done", label: "Done", delivered: true }, { reason: "wontfix", label: "Won't fix", delivered: false }, { reason: "duplicate", label: "Duplicate", delivered: false },
			{ reason: "superseded", label: "Superseded", delivered: false }, { reason: "audit-no-change", label: "No change needed", delivered: false },
			{ reason: null, label: "Closed", delivered: null }, { reason: "toString", label: "Closed", delivered: null }]);
		expect(closureOf(row())).toBeNull();
	});
});

describe("a sent-back issue's cause, through the retry", () => {
	const claimed = (r) => move({ ...r, owner: "generator" }, ["ready", "rejected"], "building", { by: "generator" });
	test("review → Awaiting revision → Revising, failed check → Awaiting fix → Fixing, conflict → Awaiting rebase → Rebasing; the handoff clears it", () => {
		for (const [cause, waiting, working] of [["review", "Awaiting revision", "Revising"], ["verification", "Awaiting fix", "Fixing"], ["conflict", "Awaiting rebase", "Rebasing"]]) {
			const back = move(row({ "work.status": "reviewing" }), "reviewing", "rejected", { by: "evaluator", cause });
			expect([cause, back.metadata["work.status_reason"], word(back)]).toEqual([cause, cause, waiting]);
			const retry = claimed(back);
			expect([cause, causeOf(retry).returned, word(retry)]).toEqual([cause, cause, working]);
			// released unfinished: back to rejected, the same cause
			const released = move(retry, "building", "rejected", { by: "roundhouse" });
			expect([cause, word(released)]).toEqual([cause, waiting]);
			// handed off: the cause belonged to that attempt; review starts clean
			const handed = move(retry, "building", "review", { by: "generator" });
			expect([handed.metadata["work.status_reason"], causeOf(handed), word(handed)]).toEqual([undefined, { hold: null, returned: null }, "Awaiting review"]);
		}
	});
	test("an old record with no cause never gets one: Sent back, then Reworking; a cause that doesn't fit its status is no cause", () => {
		const old = row({ "work.status": "rejected" });
		expect([word(old), word(claimed(old))]).toEqual(["Sent back", "Reworking"]);
		expect(causeOf(row({ "work.status": "rejected", "work.status_reason": "budget" })).returned).toBeNull();
		expect(causeOf(row({ "work.status": "review", "work.status_reason": "review" }))).toEqual({ hold: null, returned: null });
		expect(causeOf(row({ "work.status": "building", "work.status_before": "ready", "work.status_reason": "review" })).returned).toBeNull();
	});
	test("a hold over a sent-back issue keeps its cause and names its own; answering it returns to rejected with the cause", () => {
		const back = move(row({ "work.status": "reviewing" }), "reviewing", "rejected", { cause: "verification" });
		const held = move(back, undefined, "blocked", { by: "roundhouse", cause: "retry_limit", attention: "needs-human", reason: "3 rounds" });
		expect(held.metadata).toMatchObject({ "work.status": "blocked", "work.status_before": "rejected", "work.status_reason": "retry_limit", "work.status_before_reason": "verification" });
		expect(causeOf(held)).toEqual({ hold: "retry_limit", returned: "verification" });
		const answered = move(held, "blocked", undefined, { by: "human" });
		expect(answered.metadata).toMatchObject({ "work.status": "rejected", "work.status_reason": "verification", "work.attention": "ok" });
		expect(answered.metadata).not.toHaveProperty("work.status_before_reason");
		expect(word(answered)).toBe("Awaiting fix");
		// a hold with no cause of its own (a lock left behind) keeps the sent-back cause where it is
		const quiet = move(back, undefined, "blocked", { attention: "needs-human" });
		expect([causeOf(quiet), word(move(quiet, "blocked", undefined))]).toEqual([{ hold: null, returned: "verification" }, "Awaiting fix"]);
		// a hold over a ready issue: answered, no cause stays
		const asked = move(row({ "work.status": "ready" }), undefined, "blocked", { cause: "question", attention: "needs-human" });
		expect(move(asked, "blocked", undefined).metadata).not.toHaveProperty("work.status_reason");
	});
	test("a retried write writes no cause again, and a lost race writes none at all", () => {
		const back = move(row({ "work.status": "reviewing" }), "reviewing", "rejected", { cause: "conflict" });
		expect(statusWrites("a1", back, ["reviewing", "rejected"], "rejected", { cause: "conflict" })).toEqual([]);
		// the issue moved under the write: kata refuses the guarded status, and nothing after it is written
		const stale = row({ "work.status": "reviewing" }), moved = { ...stale, metadata: { ...stale.metadata, "work.status": "blocked" } };
		expect(() => apply(moved, statusWrites("a1", stale, "reviewing", "rejected", { cause: "review" }))).toThrow("conflict");
		expect(() => statusWrites("a1", moved, "reviewing", "rejected", { cause: "review" })).toThrow(/moved under this write/);
	});
});
