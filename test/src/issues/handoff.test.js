// issues/handoff.js: buildHandoff, parseHandoff and handoffPlan's refusals and branches.
import { describe, expect } from "bun:test";
import { checklistDigest } from "../../../src/issues/criteria.ts";
import { buildHandoff, handoffPlan, parseHandoff, snapshot } from "../../../src/issues/handoff.ts";
import { parseNext } from "../../../src/loop/admission.ts";
import { concurrent as test } from "../../support/loop-fixture.js";

const sha = "a".repeat(40);
const show = (over = {}) => ({ issue: { status: "closed", ...over.issue, metadata: { "work.branch": "b1", "work.status": "building", ...over.issue?.metadata } }, labels: over.labels ?? [], children: [], comments: [] });

describe("handoff", () => {
	const good = { commit: sha, acceptance: ["e1"], evidence: ["bun test"], blocker: null };
	test("a valid work.handoff is carried (object or JSON string)", () => {
		expect(parseHandoff(good)).toEqual(good);
		expect(parseHandoff(JSON.stringify(good))).toEqual(good);
	});
	test("invalid ones are rejected and only kept as unverified reference", () => {
		for (const bad of [null, "nope", { ...good, commit: "abc" }, { ...good, evidence: "tests pass" }, { ...good, blocker: 3 }]) expect(parseHandoff(bad)).toBeNull();
		const after = snapshot(show({ issue: { metadata: { "work.handoff": "all tests pass", "work.evidence": "see comment" } } }), sha);
		const h = buildHandoff(null, after);
		expect(h.valid).toBe(false);
		expect(h.reported).toBeNull();
		expect(h.unverified.rawHandoff).toBe("all tests pass");
	});
	test("acceptance changes and blocker come from the issue", () => {
		const before = snapshot({ ...show(), children: [{ short_id: "e1", status: "open" }] }, "old");
		const after = snapshot({ ...show({ issue: { metadata: { "work.status": "blocked", "work.attention_msg": "need a login" } } }), children: [{ short_id: "e1", status: "closed" }] }, sha);
		const h = buildHandoff(before, after);
		expect(h.acceptance.changed).toEqual([{ id: "e1", from: "open", to: "closed" }]);
		expect(h.blocker).toBe("need a login");
		expect(h.commit).toBe(sha);
		expect(h.headBefore).toBe("old");
	});
});

describe("handoffPlan refusals", () => {
	const shown = { issue: { metadata: { "work.branch": "feat" } }, labels: [], children: ["a1", "b2", "n3"].map((short_id, i) => ({ short_id, status: "open", labels: [{ label: i < 2 ? "acceptance" : "other" }] })) };
	const env = { shown, commit: sha, head: sha, exists: () => true };
	const input = { commit: sha, acceptance: ["a1", "b2"], evidence: ["bun test"], blocker: null, message: "done", verdict: "pass" };
	// the issue is where the session holds it: generator building, evaluator reviewing
	const held = (role, e) => ({ ...e, shown: { ...e.shown, issue: { metadata: { ...e.shown.issue.metadata, "work.status": role === "generator" ? "building" : "reviewing" } } } });
	const plan = (role, over, e = env) => handoffPlan(role, "x1", { ...input, ...over }, held(role, e));
	// accepted: no refusal and a plan whose first write is work.handoff on the issue
	const accepted = (r) => expect([r.error, r.writes?.[0]?.slice(0, 4)]).toEqual([undefined, ["meta", "set", "x1", "work.handoff"]]);
	test("acceptance ids or an evaluator pass with no evidence are refused; a blocker handoff needs none", () => {
		for (const r of [plan("generator", { evidence: [] }), plan("evaluator", { evidence: [] }), plan("evaluator", { evidence: ["  "] })]) {
			expect(r.error).toMatch(/evidence is empty/);
			expect(r.writes).toBeUndefined();
		}
		accepted(plan("generator", { acceptance: [], evidence: [], blocker: "stuck" }));
		accepted(plan("generator", { evidence: ["bun test"] }));
	});
	test("an evaluator pass must list every acceptance child and names the missing ones", () => {
		const r = plan("evaluator", { acceptance: ["a1"] });
		expect(r.error).toMatch(/missing: b2/);
		expect(r.error).not.toMatch(/n3/);
		expect(r.writes).toBeUndefined();
		accepted(plan("evaluator", { acceptance: ["a1", "b2"] }));
		accepted(plan("evaluator", { acceptance: ["a1"], verdict: "fail" }));
		accepted(plan("evaluator", { acceptance: [], evidence: ["read the issue"] }, { ...env, shown: { ...shown, children: [] } }));
	});
	test("a pass needs the active criteria only, and is held while the description has a checklist intake never imported", () => {
		const retired = { short_id: "r9", status: "closed", closed_reason: "superseded", labels: [{ label: "acceptance" }] };
		const issue = (body, more = {}) => ({ short_id: "x1", body, metadata: { "work.branch": "feat", "work.status": "reviewing", "intake.done": "done", "roundhouse.checklist": "none", ...more } });
		const e = (i) => ({ ...env, shown: { ...shown, issue: i, children: [...shown.children, retired] } });
		// a retired criterion is no requirement: the pass needs a1 and b2, not r9
		accepted(handoffPlan("evaluator", "x1", input, e(issue("Do it."))));
		const list = "Do it.\n\n## Acceptance\n- [ ] Also a new thing\n";
		const r = handoffPlan("evaluator", "x1", input, e(issue(list)));
		expect(r.error).toContain("a pass is held: x1's description has a ## Acceptance checklist (1 item) that intake never imported");
		expect(r.writes).toBeUndefined();
		// a fail still records, so the issue goes back with the hold named; a legacy checklist unchanged holds nothing
		accepted(handoffPlan("evaluator", "x1", { ...input, verdict: "fail", blocker: "a new checklist" }, e(issue(list))));
		accepted(handoffPlan("evaluator", "x1", input, e(issue(list, { "roundhouse.checklist": checklistDigest(list) }))));
	});
	test("a missing .evidence path with spaces is refused", () => {
		const r = plan("generator", { evidence: [".evidence/x1/screen shot.png"] }, { ...env, exists: () => false });
		expect(r.error).toMatch(/does not exist/);
	});
	test("a blank message is refused", () => {
		for (const message of ["", "   "]) {
			const r = plan("generator", { message });
			expect(r.error).toMatch(/message is empty/);
			expect(r.writes).toBeUndefined();
		}
		expect(plan("generator", {}).writes).toBeDefined();
	});
	test("a generator's handoff is refused for guarded files, naming them and what to do; an evaluator's is not", () => {
		const guarded = ["AGENTS.md", ".omp/extensions/x.js"];
		const r = plan("generator", {}, { ...env, guarded });
		expect(r.error).toContain("changes AGENTS.md, .omp/extensions/x.js");
		expect(r.error).toMatch(/Restore them to main's.*propose the change instead: .*`proposal`/);
		expect(r.writes).toBeUndefined();
		expect(plan("evaluator", {}, { ...env, guarded }).writes).toBeDefined();
		expect(plan("generator", {}, { ...env, guarded: [] }).writes).toBeDefined();
	});
	test("a successful handoff or a pass settles its role's tasks first; a blocked, questioned or failed one reports with them open", () => {
		const task = (short_id, role, status = "open", lineage = "1") => ({ short_id, title: `${role} step`, status, closed_reason: status === "closed" ? "done" : null, labels: [{ label: "task" }], metadata: { "roundhouse.kind": "task", "roundhouse.role": role, "roundhouse.version": "1", "roundhouse.lineage": lineage } });
		const withTasks = (...tasks) => ({ ...env, shown: { ...shown, children: [...shown.children, ...tasks] } });
		const question = { decision: "Which name?", options: [{ answer: "a", consequence: "short" }, { answer: "b", consequence: "long" }], recommended: "a", why: "shorter" };
		const g = withTasks(task("t1", "generator"), task("t2", "generator", "closed"), task("t3", "evaluator", "open", "1"));
		const r = plan("generator", {}, g);
		expect(r.error).toMatch(/a successful handoff settles the generator's tasks first:\n {2}generator task t1 \(generator step\) is open\n/);
		expect(r.error).not.toMatch(/t2|t3/); // a closed one is settled; the evaluator's plan isn't the generator's to settle
		expect(r.writes).toBeUndefined();
		accepted(plan("generator", { acceptance: [], evidence: [], blocker: "the login service is down" }, g));
		accepted(plan("generator", { question, attention: "needs-human" }, g));
		// an earlier review round's open task holds a pass too; a fail reports with it open
		const e = withTasks(task("t3", "evaluator", "open", "1"), task("t4", "evaluator", "closed", "2"));
		expect(plan("evaluator", {}, e).error).toMatch(/a pass settles this round's and earlier rounds' tasks first:\n {2}evaluator task t3/);
		accepted(plan("evaluator", { verdict: "fail" }, e));
		accepted(plan("evaluator", {}, withTasks(task("t3", "evaluator", "closed"), task("t1", "generator"))));
		// an interrupted plan write, an unreadable record and a broken task marker all hold it: nothing is read as settled
		const meta = (v) => ({ ...env, shown: { ...shown, issue: { metadata: { ...shown.issue.metadata, "roundhouse.plan.generator": v } } } });
		expect(plan("generator", {}, meta(JSON.stringify({ version: 1, lineage: 1, rev: 3, writer: "run-1", pending: { op: "op-9", attempt: "run-1", action: { kind: "complete" } }, last: null }))).error).toMatch(/operation op-9 was interrupted: retry it with the same --op/);
		expect(plan("generator", {}, meta("{not json")).error).toMatch(/roundhouse.plan.generator can't be read/);
		const broken = { short_id: "m1", status: "open", labels: [{ label: "task" }], metadata: {} };
		expect(plan("generator", {}, withTasks(broken)).error).toMatch(/m1 carries task markers that don't hold together/);
	});
});

describe("handoffPlan branches", () => {
	const other = "b".repeat(40);
	const shown = (status = "building", branch = "feat") => ({ issue: { metadata: { ...(status && { "work.status": status }), ...(branch && { "work.branch": branch }) } }, labels: [], children: [{ short_id: "a1", status: "open", labels: [{ label: "acceptance" }] }] });
	const env = (over = {}) => ({ shown: shown(), commit: sha, head: sha, exists: () => true, ...over });
	const input = { commit: "abc1234", acceptance: ["a1"], evidence: ["bun test"], message: "done" };
	const refused = (role, over, e) => handoffPlan(role, "x1", { ...input, ...over }, env({ shown: shown(role === "generator" ? "building" : "reviewing"), ...e })).error;
	test("a commit that isn't one, an unset or unknown work.branch, and a commit off its head are refused", () => {
		expect(refused("generator", {}, { commit: null })).toBe("handoff refused, nothing was written:\n- commit abc1234 is not a commit in this repository");
		expect(refused("generator", {}, { head: null, shown: shown("building", null) })).toContain("- work.branch is not set");
		expect(refused("generator", {}, { head: null })).toContain("- work.branch (feat) names no branch");
		expect(refused("generator", {}, { head: other })).toContain(`- commit ${sha} is not the head of work.branch feat (${other})`);
	});
	test("an evaluator without a pass or fail verdict, and an id that isn't a child, are refused, every reason listed", () => {
		for (const verdict of [undefined, "maybe"]) expect(refused("evaluator", { verdict })).toContain("- an evaluator's verdict must be pass or fail");
		expect(refused("generator", { acceptance: ["zz"], message: " " }, { commit: null })).toBe("handoff refused, nothing was written:\n- commit abc1234 is not a commit in this repository\n- acceptance zz is not a child of x1\n- message is empty: say the handoff in one line");
		expect(handoffPlan("generator", "x1", { ...input, acceptance: ["roundhouse#a1"] }, env()).writes).toBeDefined(); // a project prefix is the same child
	});
	test("the handoff, attention and message are written first; attention follows the blocker unless given", () => {
		const { writes } = handoffPlan("generator", "x1", input, env());
		expect(writes.slice(0, 3)).toEqual([
			["meta", "set", "x1", "work.handoff", JSON.stringify({ commit: sha, acceptance: ["a1"], evidence: ["bun test"], blocker: null }), "--json-value"],
			["meta", "set", "x1", "work.attention", "ok"],
			["meta", "set", "x1", "work.attention_msg", "--", "done"],
		]);
		expect(handoffPlan("generator", "x1", { ...input, blocker: "main fails" }, env()).writes[1]).toEqual(["meta", "set", "x1", "work.attention", "stuck"]);
		const question = { decision: "Which name?", options: [{ answer: "a", consequence: "short" }, { answer: "b", consequence: "long" }], recommended: "a", why: "shorter" };
		expect(handoffPlan("generator", "x1", { ...input, blocker: "q", question }, env()).writes[1]).toEqual(["meta", "set", "x1", "work.attention", "needs-human"]);
	});
	test("a message starting with - is written after --, so kata takes it as the value: every write succeeds and the message is recorded intact", () => {
		// kata's parser (cobra): an argument before `--` that starts with "-" is a flag, and an unknown one fails the write
		const flags = new Set(["--json-value", "--if-value"]), meta = {};
		const kata = ([cmd, sub, id, key, ...rest]) => {
			const end = rest.indexOf("--"), before = end < 0 ? rest : rest.slice(0, end), after = end < 0 ? [] : rest.slice(end + 1);
			const bad = before.find((a) => a.startsWith("-") && !flags.has(a));
			if (bad) throw new Error(`unknown shorthand flag: '${bad[1]}' in ${bad}`);
			if (cmd === "meta" && sub === "set") meta[key] = [...before.filter((a) => !flags.has(a)), ...after][0];
		};
		const { writes } = handoffPlan("generator", "x1", { ...input, message: "-x is why" }, env());
		for (const w of writes) kata(w);
		expect(meta["work.attention_msg"]).toBe("-x is why");
		expect(() => kata(["meta", "set", "x1", "work.attention_msg", "-x is why"])).toThrow("unknown shorthand flag"); // without the --
	});
	test("parseNext takes only an id of lowercase letters and digits", () => {
		expect(parseNext("generator a1b2\n")).toEqual(["generator", "a1b2"]);
		expect(parseNext("evaluator zeea")).toEqual(["evaluator", "zeea"]);
		for (const out of ["generator ..", "evaluator a/b", "generator A1", "generator -x", "generator a.b"]) expect(() => parseNext(out)).toThrow(`roundhouse next printed "${out}"`);
		expect(parseNext("")).toBeNull();
	});
	test("status moves: the generator hands over for review, an evaluator's fail sends it back and its pass approves; a blocked issue only changes where it returns to; a wrong status is refused", () => {
		const moves = (role, verdict, status) => handoffPlan(role, "x1", { ...input, verdict }, env({ shown: shown(status) })).writes?.slice(3);
		expect(moves("generator", undefined, "building")).toEqual([["meta", "set", "x1", "work.status", "review", "--if-value", "building"], ["meta", "set", "x1", "work.status_by", "--", "generator"]]);
		expect(moves("generator", undefined, "review")).toEqual([]); // a retried handoff: already there
		expect(moves("evaluator", "fail", "reviewing")).toEqual([["meta", "set", "x1", "work.status", "rejected", "--if-value", "reviewing"], ["meta", "set", "x1", "work.status_by", "--", "evaluator"], ["meta", "set", "x1", "work.status_reason", "--", "review"]]);
		// its cause, when it names one: a failed check or a branch that can't merge, not the work
		expect(handoffPlan("evaluator", "x1", { ...input, verdict: "fail", cause: "conflict" }, env({ shown: shown("reviewing") })).writes.at(-1)).toEqual(["meta", "set", "x1", "work.status_reason", "--", "conflict"]);
		expect(refused("evaluator", { verdict: "pass", cause: "conflict" }, { shown: shown("reviewing") })).toContain("cause conflict: only an evaluator's fail names a cause");
		expect(refused("evaluator", { verdict: "fail", cause: "budget" }, { shown: shown("reviewing") })).toContain("cause budget");
		expect(refused("generator", { cause: "review" }, { shown: shown("building") })).toContain("cause review");
		expect(moves("evaluator", "pass", "reviewing")).toEqual([["meta", "set", "x1", "work.status", "approved", "--if-value", "reviewing"], ["meta", "set", "x1", "work.status_by", "--", "evaluator"]]);
		expect(moves("evaluator", "pass", "approved")).toEqual([]);
		expect(moves("generator", undefined, "blocked")).toEqual([["meta", "set", "x1", "work.status_before", "--", "review"]]);
		expect(moves("evaluator", "fail", "blocked")).toEqual([["meta", "set", "x1", "work.status_before", "--", "rejected"], ["meta", "set", "x1", "work.status_reason", "--", "review"]]);
		expect(refused("generator", {}, { shown: shown("ready") })).toContain("x1's work.status is ready, not building");
		expect(refused("evaluator", {}, { shown: shown("building") })).toContain("x1's work.status is building, not reviewing");
		expect(handoffPlan("evaluator", "x1", { ...input, verdict: "pass" }, env({ shown: { ...shown("review"), issue: { status: "closed", metadata: { "work.status": "review", "work.branch": "feat" } } } })).writes).toHaveLength(3); // closed: no status writes
	});
	test("a question blocks the issue, returning to where the handoff sends it", () => {
		const question = { decision: "Which name?", options: [{ answer: "a", consequence: "short" }, { answer: "b", consequence: "long" }], recommended: "a", why: "shorter" };
		const w = (role, verdict) => handoffPlan(role, "x1", { ...input, verdict, question }, env({ shown: shown(role === "generator" ? "building" : "reviewing") })).writes.slice(3);
		expect(w("generator").map((x) => x.slice(0, 5))).toEqual([["meta", "set", "x1", "work.question", expect.any(String)], ["comment", "x1", "-m", expect.any(String)], ["meta", "set", "x1", "work.status", "blocked"], ["meta", "set", "x1", "work.status_by", "--"], ["meta", "set", "x1", "work.status_before", "--"], ["meta", "set", "x1", "work.status_reason", "--"]]);
		expect(w("generator").slice(-2)).toEqual([["meta", "set", "x1", "work.status_before", "--", "review"], ["meta", "set", "x1", "work.status_reason", "--", "question"]]);
		expect(w("evaluator", "pass").slice(-2)).toEqual([["meta", "set", "x1", "work.status_before", "--", "approved"], ["meta", "set", "x1", "work.status_reason", "--", "question"]]);
		// an evaluator's fail that asks: held for the question, returning to rejected with the review that sent it back
		expect(w("evaluator", "fail").slice(-3)).toEqual([["meta", "set", "x1", "work.status_before", "--", "rejected"], ["meta", "set", "x1", "work.status_reason", "--", "question"], ["meta", "set", "x1", "work.status_before_reason", "--", "review"]]);
	});
});
