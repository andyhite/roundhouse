// Verification manifests (src/issues/verification.ts) at handoff: the shared handoffPlan both the native handoff tool and
// `roundhouse handoff` run (through recordHandoff), on the in-memory kata (test/support/fake-plan-kata.js) with findings
// recorded by the real writer (recordFinding). A pass rests on a complete, current manifest or is refused with nothing
// written; a stored manifest holds at publication only while a rebuild from live kata equals it.
import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { planKata } from "../../support/fake-plan-kata.js";
import { recordFinding } from "../../../src/issues/findings.ts";
import { handoffPlan } from "../../../src/issues/handoff.ts";
import { recordHandoff } from "../../../src/issues/record-handoff.ts";
import { normalizeShow } from "../../../src/issues/status.ts";
import { ARCHIVE_KEY, MANIFEST_KEY, closable, manifestProblems } from "../../../src/issues/verification.ts";

const SHA = "a".repeat(40), SHA2 = "b".repeat(40);
const ENV = { ROUNDHOUSE_PLAN_WRITES: "isolated" };

// a1 under review by eval-1 on branch feat at SHA, with two active criteria and a retired one
function world({ criteria = true } = {}) {
	const w = planKata();
	w.add({ short_id: "a1", title: "Support passwordless login", owner: "evaluator", metadata: { "work.run": "eval-1", "work.status": "reviewing", "work.branch": "feat" } });
	if (criteria) {
		w.add({ short_id: "c1", title: "A valid link signs in", parent: "a1", labels: ["acceptance"] });
		w.add({ short_id: "c2", title: "A link can't be reused", parent: "a1", labels: ["acceptance"] });
		w.add({ short_id: "c3", title: "An old requirement", parent: "a1", labels: ["acceptance"], status: "closed", closed_reason: "wontfix" });
	}
	let n = 0;
	const find = (criterion, over = {}) => recordFinding(w.kata, "a1", { attempt: "eval-1", op: `f-${++n}`, round: 1, criterion, result: "passed", reason: "verified", commit: SHA, artifacts: [], commands: [{ command: "bun test", exit: 0 }], ...over }, ENV, { root: tmpdir() });
	const shown = async () => normalizeShow(await w.kata("show", "a1"));
	const pass = async (over = {}, input = {}) => handoffPlan("evaluator", "a1", { commit: SHA, acceptance: criteria ? ["c1", "c2"] : [], evidence: ["bun test"], blocker: null, message: "verified", verdict: "pass", ...input }, { shown: await shown(), commit: SHA, head: SHA, exists: () => true, ...over });
	return { w, find, shown, pass };
}
const refusal = (r) => { expect(r.error).toBeDefined(); return r.error; };

describe("a pass at handoff", () => {
	test("rests on a complete manifest of the evaluator's current findings: written first, before the handoff and the move to approved", async () => {
		const { w, find, pass, shown } = world();
		await find("c1");
		await find("c2");
		const r = await pass();
		expect(r.error).toBeUndefined();
		expect(r.writes.map((a) => a.slice(0, 4))).toEqual([["meta", "set", "a1", MANIFEST_KEY], ["meta", "set", "a1", "work.handoff"], ["meta", "set", "a1", "work.attention"], ["meta", "set", "a1", "work.attention_msg"], ...r.writes.slice(4).map((a) => a.slice(0, 4))]);
		expect(r.writes[0].at(-1)).toBe("--if-absent");
		const m = JSON.parse(r.writes[0][4]);
		expect(m).toMatchObject({ version: 1, issue: w.issues.a1.uid, issueId: "a1", candidate: SHA, round: 1, attempt: "eval-1", verdict: "pass", issueFinding: null });
		expect(m.criteria.map((c) => [c.short, c.round, c.evidence])).toEqual([["c1", 1, [{ kind: "command", command: "bun test", exit: 0 }]], ["c2", 1, [{ kind: "command", command: "bun test", exit: 0 }]]]);
		// stored, it holds for exactly that candidate and attempt
		w.issues.a1.metadata[MANIFEST_KEY] = r.writes[0][4];
		expect(manifestProblems(await shown(), { candidates: [SHA], attempt: "eval-1" })).toEqual([]);
		expect(manifestProblems(await shown(), { candidates: [SHA2] })[0]).toContain("a new candidate needs its own review");
		expect(manifestProblems(await shown(), { candidates: [SHA], attempt: "eval-2" })[0]).toContain("eval-2 holds the issue now");
		// a retry of the same pass writes no manifest twice
		expect((await pass()).writes[0].slice(0, 4)).toEqual(["meta", "set", "a1", "work.handoff"]);
	});

	test("an incomplete pass is refused with nothing written: a criterion with no finding, or a failed latest round", async () => {
		const { find, pass } = world();
		await find("c1");
		expect(refusal(await pass())).toContain("criterion c2 has no finding");
		await find("c2", { result: "failed", reason: "a second use signs in" });
		expect(refusal(await pass())).toContain("criterion c2's round 1 can't support a pass: it failed: a second use signs in");
		await find("c2", { round: 2 });
		expect((await pass()).error).toBeUndefined();
	});

	test("a stale pass is refused: a changed candidate, an edited criterion, edited issue requirements, another attempt's findings", async () => {
		const { w, find, pass } = world();
		await find("c1");
		await find("c2");
		expect(refusal(await pass({ commit: SHA2, head: SHA2 }, { commit: SHA2 }))).toContain(`it reviewed ${SHA.slice(0, 12)}, not the candidate ${SHA2.slice(0, 12)}`);
		w.issues.c2.body = "and only once per browser";
		expect(refusal(await pass())).toContain("criterion c2's round 1 can't support a pass: it reviewed an earlier version of the criterion");
		w.issues.c2.body = "";
		w.issues.a1.body = "Sign in by email link.";
		expect(refusal(await pass())).toContain("it reviewed earlier issue requirements");
		w.issues.a1.body = "";
		w.issues.a1.metadata["work.run"] = "eval-2";
		expect(refusal(await pass())).toContain("attempt eval-1 recorded it, not this evaluator's eval-2");
	});

	test("changed membership is refused: a criterion added since, a retired one listed, a duplicate id", async () => {
		const { w, find, pass } = world();
		await find("c1");
		await find("c2");
		w.add({ short_id: "c4", title: "Links expire after an hour", parent: "a1", labels: ["acceptance"] });
		const added = refusal(await pass({}, { acceptance: ["c1", "c2", "c4"] }));
		expect(added).toContain("criterion c4 has no finding");
		w.issues.c4.status = "closed"; w.issues.c4.closed_reason = "superseded";
		expect(refusal(await pass({}, { acceptance: ["c1", "c2", "c3"] }))).toContain("acceptance c3 is retired: only an active criterion can pass");
		expect(refusal(await pass({}, { acceptance: ["c1", "c2", "c2"] }))).toContain("acceptance lists c2 more than once");
		expect((await pass()).error).toBeUndefined();
	});

	test("without criteria the issue's own finding is the proof; evidence uploads still outstanding hold it", async () => {
		const { w, find, pass } = world({ criteria: false });
		await find(null);
		const r = await pass();
		expect(r.error).toBeUndefined();
		expect(JSON.parse(r.writes[0][4])).toMatchObject({ criteria: [], issueFinding: { short: "a1", round: 1 } });
		w.issues.a1.metadata["roundhouse.evidence"] = JSON.stringify({ version: 1, receipts: [], pending: { op: "f-9", attempt: "eval-1", files: ["check.log"] } });
		expect(refusal(await pass())).toContain("evidence uploads of f-9 (check.log) are outstanding");
	});

	test("a replaced manifest is archived first, both writes guarded on what was read", async () => {
		const { w, find, pass } = world();
		await find("c1");
		await find("c2");
		const first = (await pass()).writes[0][4];
		w.issues.a1.metadata[MANIFEST_KEY] = first;
		await find("c1", { round: 2, commit: SHA2 });
		await find("c2", { round: 2, commit: SHA2 });
		const r = await pass({ commit: SHA2, head: SHA2 }, { commit: SHA2 });
		expect(r.writes[0]).toEqual(["meta", "set", "a1", ARCHIVE_KEY, JSON.stringify({ version: 1, manifests: [JSON.parse(first)] }), "--if-absent"]);
		expect(r.writes[1].slice(0, 4)).toEqual(["meta", "set", "a1", MANIFEST_KEY]);
		expect(r.writes[1].slice(-2)).toEqual(["--if-value", first]);
		expect(JSON.parse(r.writes[1][4])).toMatchObject({ candidate: SHA2, round: 2 });
	});

	test("an issue with no verification records keeps the legacy contract; a fail and a generator's handoff write no manifest", async () => {
		const { find, pass } = world();
		expect((await pass()).writes[0].slice(0, 4)).toEqual(["meta", "set", "a1", "work.handoff"]);
		await find("c1", { result: "failed", reason: "no" });
		expect((await pass({}, { verdict: "fail" })).writes.some((a) => a[3] === MANIFEST_KEY)).toBe(false);
	});
});

// recordHandoff, the one implementation behind the native tool and `roundhouse handoff`, on the in-memory kata and a fake git
describe("recordHandoff", () => {
	const exec = (w) => async (command, args) => {
		if (command === "git") return args[0] === "rev-parse" && args.at(-1).endsWith("^{commit}") ? { code: 0, stdout: SHA, stderr: "" } : { code: 0, stdout: "/repo", stderr: "" };
		try { return { code: 0, stdout: JSON.stringify(await w.kata(...args)), stderr: "" }; } catch (e) { return { code: e.status ?? 1, stdout: "", stderr: e.message }; }
	};
	const input = { commit: SHA, acceptance: ["c1", "c2"], evidence: ["bun test"], blocker: null, message: "verified", verdict: "pass" };
	const record = (w) => recordHandoff({ exec: exec(w), cwd: "/repo", env: {}, id: "a1", role: "evaluator", runId: "eval-1", input });

	test("an incomplete pass is refused before any write", async () => {
		const { w, find } = world();
		await find("c1");
		const calls = w.calls.length;
		expect(await record(w).then(() => null, (e) => e.message)).toContain("criterion c2 has no finding");
		expect(w.calls.slice(calls).every((c) => c[0] === "show")).toBe(true);
	});

	test("a write that fails after the manifest leaves no approval, and the retry finishes it without writing the manifest again", async () => {
		const { w, find } = world();
		await find("c1");
		await find("c2");
		let down = true;
		w.before = (args) => { if (down && args[0] === "meta" && args[3] === "work.handoff") throw Object.assign(new Error("kata: connection lost"), { status: 1 }); };
		expect(await record(w).then(() => null, (e) => e.message)).toContain("failed after 1 of");
		expect(w.issues.a1.metadata[MANIFEST_KEY]).toBeDefined();
		expect(w.issues.a1.metadata["work.status"]).toBe("reviewing"); // nothing for roundhouse merge to publish
		down = false;
		const from = w.calls.length;
		expect((await record(w)).text).toStartWith("Recorded the handoff on a1");
		expect(w.calls.slice(from).some((c) => c[3] === MANIFEST_KEY)).toBe(false);
		expect(w.issues.a1.metadata["work.status"]).toBe("approved");
	});
});

describe("closure after publication", () => {
	test("a still-valid pass vouches for its open criteria; a closed one stays done; an edit since vouches for none", async () => {
		const { w, find, pass, shown } = world();
		await find("c1");
		await find("c2");
		w.issues.a1.metadata[MANIFEST_KEY] = (await pass()).writes[0][4];
		expect(closable(await shown(), [SHA2, SHA])).toEqual({ ids: ["c1", "c2"] });
		w.issues.c1.status = "closed"; w.issues.c1.closed_reason = "done";
		expect(closable(await shown(), [SHA])).toEqual({ ids: ["c2"] }); // a retry after a partial closure
		w.issues.c2.title = "A link can be used twice";
		expect(closable(await shown(), [SHA]).problems[0]).toContain("criterion c2's round 1 can't support a pass");
	});
});
