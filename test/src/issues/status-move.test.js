// moveStatus, statusWrites and statusMigration (src/issues/status.js): each transition the loop makes is one conditional
// work.status write plus its companions, as the same actor; an expected status the issue doesn't show writes nothing.
import { expect, test } from "bun:test";
import { moveStatus, statusMigration } from "../../../src/issues/status.js";

const row = (status, more = {}, labels = []) => ({ short_id: "a1", status: "open", labels, metadata: { "intake.done": "done", ...(status ? { "work.status": status } : {}), ...more } });
const shown = (status, more = {}) => ({ issue: { short_id: "a1", status: "open", metadata: { "intake.done": "done", "work.status": status, ...more } }, labels: [] });
async function calls(r, from, to, opts) {
	const made = [];
	await moveStatus(async (args, as) => void made.push([...args, as ?? null]), "a1", r, from, to, opts);
	return made;
}
const set = (k, v, as = null) => ["meta", "set", "a1", k, "--", v, as];

test("claim as generator and as evaluator", async () => {
	expect(await calls(row("ready"), ["ready", "rejected"], "building", { as: "generator" })).toEqual([
		["meta", "set", "a1", "work.status", "building", "--if-value", "ready", "generator"], set("work.status_by", "generator", "generator"), set("work.status_before", "ready", "generator")]);
	expect((await calls(row("rejected"), ["ready", "rejected"], "building", { as: "generator" })).at(-1)).toEqual(set("work.status_before", "rejected", "generator"));
	expect(await calls(row("review"), "review", "reviewing", { as: "evaluator" })).toEqual([
		["meta", "set", "a1", "work.status", "reviewing", "--if-value", "review", "evaluator"], set("work.status_by", "evaluator", "evaluator")]);
});

test("a row with no work.status yet moves --if-absent", async () => {
	expect(await calls(row(null), "ready", "building")).toEqual([["meta", "set", "a1", "work.status", "building", "--if-absent", null], set("work.status_before", "ready")]);
});

test("generator handoff, evaluator fail and evaluator pass", async () => {
	expect(await calls(row("building"), "building", "review", { as: "generator" })).toEqual([
		["meta", "set", "a1", "work.status", "review", "--if-value", "building", "generator"], set("work.status_by", "generator", "generator")]);
	expect(await calls(row("reviewing"), ["reviewing", "approved", "rejected"], "rejected", { as: "evaluator" })).toEqual([
		["meta", "set", "a1", "work.status", "rejected", "--if-value", "reviewing", "evaluator"], set("work.status_by", "evaluator", "evaluator")]);
	expect(await calls(row("reviewing"), ["reviewing", "approved", "rejected"], "approved", { as: "evaluator" })).toEqual([
		["meta", "set", "a1", "work.status", "approved", "--if-value", "reviewing", "evaluator"], set("work.status_by", "evaluator", "evaluator")]);
});

test("release: the loop's own undo of a claim", async () => {
	expect(await calls(shown("building", { "work.status_before": "rejected" }), "building", "rejected", { as: "roundhouse" })).toEqual([
		["meta", "set", "a1", "work.status", "rejected", "--if-value", "building", "roundhouse"], set("work.status_by", "roundhouse", "roundhouse")]);
});

test("escalate: blocked with its before, attention, reason and comment", async () => {
	expect(await calls(row("building", { "work.status_before": "rejected" }), undefined, "blocked", { as: "roundhouse", attention: "needs-human", reason: "why", comment: "roundhouse: why\nmore" })).toEqual([
		["meta", "set", "a1", "work.status", "blocked", "--if-value", "building", "roundhouse"], set("work.status_by", "roundhouse", "roundhouse"),
		set("work.status_before", "rejected", "roundhouse"), set("work.attention", "needs-human", "roundhouse"), set("work.attention_msg", "why", "roundhouse"),
		["comment", "a1", "-m", "roundhouse: why\nmore", "roundhouse"]]);
	expect((await calls(row("review"), undefined, "blocked", { before: "ready" }))[1]).toEqual(set("work.status_before", "ready"));
	expect(await calls(null, undefined, "blocked", { comment: "c" })).toEqual([["meta", "set", "a1", "work.status", "blocked", null], ["comment", "a1", "-m", "c", null]]);
});

test("reply/unblock: back to status_before, attention ok, message cleared; status_before stays for the claim that may follow", async () => {
	expect(await calls(shown("blocked", { "work.status_before": "review" }), "blocked", undefined, { as: "andy", comment: "go" })).toEqual([
		["meta", "set", "a1", "work.status", "review", "--if-value", "blocked", "andy"], set("work.status_by", "andy", "andy"), set("work.attention", "ok", "andy"),
		["meta", "unset", "a1", "work.attention_msg", "andy"], ["comment", "a1", "-m", "go", "andy"]]);
});

test("an issue already blocked: no move, only the hold's own fields", async () => {
	expect(await calls(row("blocked", { "work.status_before": "ready" }), undefined, "blocked", { attention: "needs-human", reason: "r", comment: "c" })).toEqual([
		set("work.attention", "needs-human"), set("work.attention_msg", "r"), ["comment", "a1", "-m", "c", null]]);
	expect(await calls(row("blocked"), undefined, "blocked", { before: "review" })).toEqual([set("work.status_before", "review")]);
	expect(await calls(row("blocked"), undefined, "blocked")).toEqual([]);
});

test("moving to the status it already has writes no move (idempotent), only the comment", async () => {
	expect(await calls(row("review"), ["building", "review"], "review")).toEqual([]);
	expect(await calls(row("review"), ["building", "review"], "review", { comment: "again" })).toEqual([["comment", "a1", "-m", "again", null]]);
});

test("a wrong expected status writes nothing and reports the lost race", async () => {
	const made = [];
	const err = await moveStatus(async (a) => void made.push(a), "a1", row("review"), ["ready", "rejected"], "building").catch((e) => e);
	expect(made).toEqual([]);
	expect(err).toMatchObject({ lost: true, status: 5 });
	expect(err.message).toContain("a1 is review, not ready or rejected");
	expect(await moveStatus(async (a) => void made.push(a), "a1", row("ready"), "blocked", "review").catch((e) => e.lost)).toBe(true);
	expect(made).toEqual([]);
});

test("kata's exit 5 on the move is a lost race and nothing after it is written", async () => {
	const made = [];
	const kata = async (a) => { made.push(a); if (a[3] === "work.status") throw Object.assign(new Error("conflict"), { status: 5 }); };
	const err = await moveStatus(kata, "a1", row("ready"), "ready", "building", { as: "generator" }).catch((e) => e);
	expect(err).toMatchObject({ lost: true, status: 5 });
	expect(made).toHaveLength(1);
	const other = await moveStatus(async () => { throw Object.assign(new Error("boom"), { status: 1 }); }, "a1", row("ready"), "ready", "building").catch((e) => e);
	expect(other.lost).toBeUndefined();
});

test("statusMigration: each lane label combination maps to a status, with its writes and the label removals", () => {
	const mig = (labels, meta = { "intake.done": "done" }) => statusMigration({ short_id: "a1", status: "open", labels, metadata: meta });
	const head = (s) => [["meta", "set", "a1", "work.status", s, "--if-absent"], ["meta", "set", "a1", "work.status_by", "roundhouse"]];
	const rm = (...ls) => ls.map((l) => ["label", "rm", "a1", l]);
	const bef = (s) => ["meta", "set", "a1", "work.status_before", s];
	const att = ["meta", "set", "a1", "work.attention", "needs-human"];
	const cases = [
		[["evaluating"], "reviewing", null, [...head("reviewing"), ...rm("evaluating")]],
		[["evaluating", "needs-review"], "reviewing", null, [...head("reviewing"), ...rm("evaluating", "needs-review")]],
		[["generating"], "building", null, [...head("building"), bef("ready"), ...rm("generating")]],
		[["generating", "needs-work"], "building", null, [...head("building"), bef("rejected"), ...rm("generating", "needs-work")]],
		[["merging"], "approved", null, [...head("approved"), ...rm("merging")]],
		[["needs-review"], "review", null, [...head("review"), ...rm("needs-review")]],
		[["needs-work"], "rejected", null, [...head("rejected"), ...rm("needs-work")]],
		[["bug"], "ready", null, head("ready")],
		[[], "ready", null, head("ready")],
		[["needs-human"], "blocked", "ready", [...head("blocked"), bef("ready"), att, ...rm("needs-human")]],
		[["needs-human", "needs-review"], "blocked", "review", [...head("blocked"), bef("review"), att, ...rm("needs-human", "needs-review")]],
		[["needs-human", "generating", "needs-work"], "blocked", "building", [...head("blocked"), bef("building"), att, ...rm("needs-human", "generating", "needs-work")]],
	];
	for (const [labels, status, before, writes] of cases) {
		const got = mig(labels);
		expect([labels, got.status, got.before]).toEqual([labels, status, before]);
		expect([labels, got.writes.map((w) => w.join(" "))].flat(2)).toEqual([labels, writes.map((w) => w.join(" "))].flat(2));
	}
	expect(mig([], {})).toMatchObject({ status: "triage", before: null });
	expect(mig(["needs-human"], {})).toMatchObject({ status: "blocked", before: "triage" });
	expect(mig(["needs-work"], {}).status).toBe("rejected");
});

test("statusMigration: an issue with work.status and no lane label, closed, acceptance or source needs none", () => {
	const r = (o) => ({ short_id: "a1", status: "open", labels: ["needs-review"], metadata: { "intake.done": "done" }, ...o });
	expect(statusMigration(r({ labels: ["bug"], metadata: { "work.status": "review" } }))).toBeNull();
	expect(statusMigration(r({ status: "closed" }))).toBeNull();
	expect(statusMigration(r({ labels: ["acceptance", "needs-review"] }))).toBeNull();
	expect(statusMigration(r({ labels: ["source", "needs-human"] }))).toBeNull();
});

test("statusMigration: a work.status beside a lane label finishes the cut-short migration, or only takes the labels off a status another writer set", () => {
	const mig = (labels, meta) => statusMigration({ short_id: "a1", status: "open", labels, metadata: { "intake.done": "done", ...meta } }).writes.map((w) => w.join(" "));
	expect(mig(["needs-human", "needs-review"], { "work.status": "blocked" })).toEqual([
		"meta set a1 work.status_by roundhouse", "meta set a1 work.status_before review", "meta set a1 work.attention needs-human", "label rm a1 needs-human", "label rm a1 needs-review"]);
	expect(mig(["needs-review"], { "work.status": "review" })).toEqual(["meta set a1 work.status_by roundhouse", "label rm a1 needs-review"]);
	expect(mig(["needs-review"], { "work.status": "building" })).toEqual(["label rm a1 needs-review"]);
});
