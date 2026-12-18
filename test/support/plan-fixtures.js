// The docs' example (docs/agent-plans.md#example) as the real operations leave it on the in-memory kata
// (test/support/fake-plan-kata.js), for every client of the plan projection (src/issues/projection.ts): the CLI's reads now,
// native Tern and the later standalone clients. planScenario() runs it through writePlan and recordFinding, never by
// writing their records by hand, so a reader is tested on what the writers really store:
// - a1 "Support passwordless login", Criteria c1 (a valid link signs in) and c2 (a link can't be reused);
// - generator g1 plans three Tasks, a delegate (delegate-1) runs the concurrency tests, all three complete;
// - evaluator e1 (review round 1) reproduces the race: c1 passed, c2 failed, its own Task completed; the Issue goes back;
// - generator g2 continues the same plan and adds atomic redemption, run by delegate-2;
// - evaluator e2 (round 2) passes both on SHA2 with an Issue-level check, and the pass's manifest is stored.
// logged is what the loop's log.jsonl holds for those four sessions (attemptsOf's input). Pure data and the fake: no
// process, no clock, no live harness.
import { normalizeShow } from "../../src/issues/status.ts";
import { planKey, writePlan } from "../../src/issues/plans.ts";
import { recordFinding } from "../../src/issues/findings.ts";
import { buildManifest, MANIFEST_KEY } from "../../src/issues/verification.ts";
import { planKata } from "./fake-plan-kata.js";

export const SHA1 = "1".repeat(40), SHA2 = "2".repeat(40);
const ENV = { ROUNDHOUSE_PLAN_WRITES: "isolated" };
const at = (min) => new Date(Date.UTC(2026, 11, 17, 10, min)).toISOString();
const log = (runId, role, start, end, work, extra = {}) => ({ runId, id: "a1", role, start: at(start), end: at(end), exit: 0, status: "open", labels: [], landed: false, work, notes: [], omp: null, ...extra });
export const logged = [
	log("g1", "generator", 0, 10, "review", { handoff: { message: "Tokens stored and redeemed", reported: { commit: SHA1, acceptance: ["c1", "c2"], evidence: [], blocker: null } } }),
	log("e1", "evaluator", 11, 20, "rejected", { handoff: { message: "Two sessions redeem one link", acceptance: { changed: [{ id: "c1", from: "open", to: "closed" }] } } }),
	log("g2", "generator", 21, 30, "review", { cause: "review", handoff: { message: "Redemption is atomic", reported: { commit: SHA2, acceptance: ["c2"], evidence: [], blocker: null } } }),
	log("e2", "evaluator", 31, 40, "approved", { handoff: { message: "Both criteria verified on the new candidate" } }),
];

// upTo "delegated": stop once g2's delegate runs atomic redemption, before its completion: c2's latest round failed.
export async function planScenario({ upTo = null } = {}) {
	const w = planKata();
	w.add({ short_id: "a1", title: "Support passwordless login", owner: "generator", metadata: { "work.run": "g1" } });
	w.add({ short_id: "c1", title: "A valid link signs the user in", parent: "a1", labels: ["acceptance"] });
	w.add({ short_id: "c2", title: "A previously redeemed link cannot sign the user in again", parent: "a1", labels: ["acceptance"] });
	const lead = (owner, run) => Object.assign(w.issues.a1, { owner, metadata: { ...w.issues.a1.metadata, "work.run": run } });
	const rev = (role) => { const v = w.issues.a1.metadata[planKey(role)]; return v === undefined ? 0 : JSON.parse(v).rev; };
	const write = async (role, attempt, op, request) => (await writePlan(w.kata, "a1", { role, attempt, rev: rev(role), op, request }, ENV)).task;
	const done = (role, attempt, op, task) => write(role, attempt, op, { kind: "complete", task, message: "done and covered by the tests named in its evidence", evidence: ["test:bun test auth"] });
	const find = (attempt, op, round, criterion, result, commit) => recordFinding(w.kata, "a1", { attempt, op, round, criterion, result, reason: result === "passed" ? "verified" : "two sessions redeemed one link",
		commit, artifacts: [], commands: [{ command: "bun test auth", exit: result === "passed" ? 0 : 1 }] }, ENV, { root: "/nowhere" });

	// generator g1: three Tasks, the concurrency tests by a delegate
	const store = await write("generator", "g1", "g1-1", { kind: "append", title: "Store tokens", phase: "build", criteria: ["c1"] });
	const redeem = await write("generator", "g1", "g1-2", { kind: "append", title: "Redeem tokens", phase: "build", criteria: ["c1", "c2"] });
	const race = await write("generator", "g1", "g1-3", { kind: "append", title: "Concurrency tests", phase: "test", criteria: ["c2"] });
	await write("generator", "g1", "g1-4", { kind: "start", task: race, worker: "delegate-1" });
	for (const [n, t] of [store, redeem, race].entries()) await done("generator", "g1", `g1-done-${n}`, t);
	// evaluator e1, review round 1: the race reproduces
	lead("evaluator", "e1");
	const repro = await write("evaluator", "e1", "e1-1", { kind: "append", title: "Reproduce reuse with two sessions", criteria: ["c2"] });
	await done("evaluator", "e1", "e1-2", repro);
	await find("e1", "e1-f1", 1, "c1", "passed", SHA1);
	await find("e1", "e1-f2", 1, "c2", "failed", SHA1);
	// generator g2 continues the same plan
	lead("generator", "g2");
	const atomic = await write("generator", "g2", "g2-1", { kind: "append", title: "Atomic redemption", phase: "build", criteria: ["c2"] });
	await write("generator", "g2", "g2-2", { kind: "start", task: atomic, worker: "delegate-2" });
	if (upTo === "delegated") return { w, tasks: { store, redeem, race, repro, atomic } };
	await done("generator", "g2", "g2-3", atomic);
	// evaluator e2, review round 2: passes on SHA2
	lead("evaluator", "e2");
	const retest = await write("evaluator", "e2", "e2-1", { kind: "append", title: "Retest the race on the new candidate", criteria: ["c2"] });
	await done("evaluator", "e2", "e2-2", retest);
	await find("e2", "e2-f1", 2, "c1", "passed", SHA2);
	await find("e2", "e2-f2", 2, "c2", "passed", SHA2);
	await find("e2", "e2-f3", 2, null, "passed", SHA2);
	const built = buildManifest(normalizeShow(await w.kata("show", "a1")), { candidate: SHA2, attempt: "e2" });
	if (built.problems) throw new Error(built.problems.join("; "));
	w.issues.a1.metadata[MANIFEST_KEY] = JSON.stringify(built.manifest);
	return { w, tasks: { store, redeem, race, repro, atomic, retest } };
}
