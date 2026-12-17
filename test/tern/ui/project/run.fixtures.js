// The tower answers the Run cases draw (test/tern/ui/project/run.cases.luau), each real towerView output on proj-rich's kite
// (project.fixtures.js) with what `status --json` says of its Runs:
//   run-offer:   kite's loop running (run LOOP, a number as owner.json keeps it) with no Run: w142 and win offer an epic Run, a1 and k10 an issue Run; the
//                config names @slow and @smol
//   run-epic:    an epic Run of w142 (2 workers, @slow implementing), a1's session its own: Running, 1/2 busy, 1 of 4 closed
//   run-paused:  the same Run paused at revision 3
//   run-approval / run-merge: w142's Run with nothing running and its merge request !84 waiting for approval, then merge
//   run-waiting: w142's Run with no session and no request: what its open members wait on
//   run-children: w142's Run integrating each child as its own request (integration issue), nothing running: a1's !12
//                awaiting approval, a2's !13 running its checks
//   run-ended:   the Run gone, its history kept on w142: merged with 2 workers
//   run-only:    kite's loop running Runs alone (scheduling off): its two manual workers and no regular slot
//   run-only-paused: the same, its Run paused at revision 3
//   run-unowned: run-epic under a running loop whose status names no usable run (a string): owner null
//   run-epic-3:  run-epic after another pane set 3 workers: revision 1
//   run-epic-busy: run-epic refreshed with nothing material changed: a2's session busy too (2/2), same revision and owner
//   run-replaced: w142's Run replaced by another, run2, at revision 0 under the same loop
//   run-restarted: run-epic under a loop restarted since (another run, LOOP2)
import { issuesKey } from "../../../../src/tower/issues.ts";
import { towerView } from "../../../../src/tower/tower-view.ts";
import { kite2, NOW, rich } from "./project.fixtures.js";

const MIN = 60_000;
const LOOP = NOW - 40 * MIN; // the loop's run: its start, what `--owner` names in decimal
const LOOP2 = NOW - 5 * MIN; // the same loop restarted
const config = { effective: { model: { default: "@slow" }, route: { tiers: { light: "@smol", heavy: "@slow" } } } };
const RUN = { id: "run1", kind: "epic", issue: "w142", models: { generator: "@slow", evaluator: null }, at: new Date(NOW - 20 * MIN).toISOString(),
	plan: { integration: "epic", publish: "merge-request", autoMerge: false, root: true, branch: "feature/WEB-142-account-recovery" },
	revision: 0, paused: false, stopping: false, workers: 2, members: ["a1", "a2", "a3", "a4"] };
const manual = (runId, id, tab) => ({ runId, id, role: "generator", title: id, state: "running", start: NOW - 3 * MIN, tab, scope: "run1" });

function kite(over = {}, active = null) {
	const r = rich();
	const status = { ...r.status, run: LOOP, continuous: true, runs: [], endedRuns: [], merging: [], config, ...over };
	if (active) status.active = active(r.status.active);
	return { ...r, status };
}
const answer = (repos) => JSON.stringify(towerView(repos, NOW, { 7: "working", 8: "working", 9: "working", 11: "working", 12: "working" }, {}));
const pr = (wait) => [{ id: "w142", title: "WEB-142 · Account recovery", pr: { number: 84, url: "https://example.test/pr/84" }, state: "open", wait, approvers: [], since: NOW - MIN }];

export function fixtures() {
	const out = {
		"run-offer": answer([kite(), kite2]),
		"run-epic": answer([kite({ runs: [RUN] }, (a) => [...a, manual("m1", "a1", "11")]), kite2]),
		"run-paused": answer([kite({ runs: [{ ...RUN, paused: true, revision: 3 }] }), kite2]),
		"run-approval": answer([kite({ runs: [RUN], merging: pr("approval") }), kite2]),
		"run-merge": answer([kite({ runs: [RUN], merging: pr("merge") }), kite2]),
		"run-waiting": answer([kite({ runs: [RUN] }), kite2]),
		"run-children": answer([kite({ runs: [{ ...RUN, plan: { integration: "issue", publish: "merge-request", autoMerge: false, root: false, base: "main" } }], merging: [
			{ id: "a1", title: "a1", pr: { number: 12, url: "https://example.test/pr/12" }, state: "open", wait: "approval", approvers: [], since: NOW - MIN },
			{ id: "a2", title: "a2", pr: { number: 13, url: "https://example.test/pr/13" }, state: "open", wait: null, kind: "pending", checking: true, approvers: [], since: NOW - MIN }] }), kite2]),
		"run-ended": answer([kite({ endedRuns: [{ ...RUN, models: { generator: null, evaluator: null }, ended: new Date(NOW - MIN).toISOString(),
			outcome: { status: "closed", reason: "done" }, spend: { usd: null, unknown: 2, sessions: 2 }, publication: { state: "published", target: "feature/WEB-142-account-recovery into main" } }] }), kite2]),
		"run-only": answer([kite({ continuous: false, pid: 4242, session: "kite", runs: [RUN] }, () => [manual("m1", "a1", "11"), manual("m2", "a2", "12")]), kite2]),
		"run-only-paused": answer([kite({ continuous: false, pid: 4242, session: "kite", runs: [{ ...RUN, paused: true, revision: 3 }] }, () => []), kite2]),
		"run-unowned": answer([kite({ run: "loop1", runs: [RUN] }), kite2]),
		"run-epic-3": answer([kite({ runs: [{ ...RUN, workers: 3, revision: 1 }] }, (a) => [...a, manual("m1", "a1", "11")]), kite2]),
		"run-epic-busy": answer([kite({ runs: [RUN] }, (a) => [...a, manual("m1", "a1", "11"), manual("m2", "a2", "12")]), kite2]),
		"run-replaced": answer([kite({ runs: [{ ...RUN, id: "run2" }] }, (a) => [...a, manual("m1", "a1", "11")]), kite2]),
		"run-restarted": answer([kite({ run: LOOP2, runs: [RUN] }, (a) => [...a, manual("m1", "a1", "11")]), kite2]),
	};
	// the fixtures say what these cases take for granted, or none of them is worth reading
	const runs = (name) => JSON.parse(out[name]).shellIssues[issuesKey("/r/kite")].runs;
	if (runs("run-offer").offers.w142?.kind !== "epic" || runs("run-epic").active[0]?.busy !== 1 || runs("run-approval").active[0]?.state !== "approval"
		|| runs("run-children").active[0]?.requests.length !== 2 || runs("run-waiting").active[0]?.state !== "waiting"
		|| runs("run-epic").owner !== String(LOOP) || runs("run-only").owner !== String(LOOP) || runs("run-unowned").owner !== null
		|| runs("run-epic-3").active[0]?.revision !== 1 || runs("run-epic-busy").active[0]?.busy !== 2 || runs("run-epic-busy").active[0]?.revision !== 0
		|| runs("run-replaced").active[0]?.id !== "run2" || runs("run-restarted").owner !== String(LOOP2)) throw new Error("run fixtures drifted");
	return out;
}
