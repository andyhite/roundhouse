// The tower answers the capacity boost cases draw (test/tern/ui/project/boost.cases.luau, the Project block's Queue and sheet;
// test/tern/ui/dashboard/boost.cases.luau, the Dashboard's chip), each real towerView output on proj-rich's kite
// (project.fixtures.js: three regular slots, all busy) with what `status --json` says of the loop's offer and batch:
//   boost-offer:   kite's loop running, run 41: two issues (k10, a1) would start with two more slots, k9 would still
//                  wait on k10's files
//   boost-changed: the same loop a poll later: three would start (k10, a1, a2), nothing waits
//   boost-role:    the same two ids a poll later, a1 now to review: another plan (another key) with the same expect
//   boost-batch:   a batch running: two temporary slots (k10, a1), no offer
//   boost-mixed:   a batch running and another offer beside it
//   boost-stopped: kite's loop stopped, its leftover offer still in the status
//   boost-none:    the loop running, nothing more would start
import { issuesKey } from "../../../../src/tower/issues.ts";
import { towerView } from "../../../../src/tower/tower-view.ts";
import { kite2, NOW, rich } from "./project.fixtures.js";

const MIN = 60_000;
const OFFER = { slots: 3, busy: 3, starts: [{ role: "generator", id: "k10", title: "k10" }, { role: "generator", id: "a1", title: "a1" }],
	waits: [{ id: "k9", title: "k9", why: "linked in kata", with: "k10" }], plan: "00000000000000a1" };
const CHANGED = { slots: 3, busy: 3, starts: [...OFFER.starts, { role: "generator", id: "a2", title: "a2" }], waits: [], plan: "00000000000000c2" };
const ROLE = { ...OFFER, starts: [OFFER.starts[0], { role: "evaluator", id: "a1", title: "a1" }], plan: "00000000000000e1" };
const lane = (id, issue) => ({ id, kind: "issue", issue, batch: true, models: { generator: null, evaluator: null }, plan: { integration: "issue", publish: "merge", base: "main" },
	revision: 0, paused: false, stopping: false, at: new Date(NOW - 5 * MIN).toISOString() });
const worker = (runId, id, tab, scope) => ({ runId, id, role: "generator", title: id, state: "running", start: NOW - 3 * MIN, tab, scope });

function kite(over = {}, extra = []) {
	const r = rich();
	return { ...r, status: { ...r.status, run: 41, continuous: true, runs: [], endedRuns: [], merging: [], active: [...r.status.active, ...extra], ...over } };
}
const answer = (repo) => JSON.stringify(towerView([repo, kite2], NOW, { 7: "working", 8: "working", 9: "working", 11: "working", 12: "working" }, {}));
const batch = () => ({ runs: [lane("b1", "k10"), lane("b2", "a1")] });
const lanes = [worker("w1", "k10", "11", "b1"), worker("w2", "a1", "12", "b2")];

export function fixtures() {
	const out = {
		"boost-offer": answer(kite({ boost: OFFER })),
		"boost-changed": answer(kite({ boost: CHANGED })),
		"boost-role": answer(kite({ boost: ROLE })),
		"boost-batch": answer(kite(batch(), lanes)),
		"boost-mixed": answer(kite({ ...batch(), boost: OFFER }, lanes)),
		"boost-stopped": answer(kite({ running: false, continuous: false, slots: null, run: null, active: [], boost: OFFER })),
		"boost-none": answer(kite()),
	};
	// the fixtures say what these cases take for granted, or none of them is worth reading
	const part = (name) => JSON.parse(out[name]);
	const view = (name) => part(name).shellIssues[issuesKey("/r/kite")];
	const row = (name) => part(name).shell.projects.find((p) => p.dir === "/r/kite");
	if (view("boost-offer").boost?.expect !== "k10,a1" || view("boost-offer").boost.waits.length !== 1 || row("boost-offer").boost?.owner !== "41"
		|| view("boost-changed").boost?.expect !== "k10,a1,a2" || view("boost-role").boost?.expect !== "k10,a1" || view("boost-role").boost.plan === view("boost-offer").boost.plan
		|| view("boost-batch").batch?.count !== 2 || view("boost-batch").boost !== null
		|| view("boost-mixed").boost === null || view("boost-mixed").batch?.count !== 2 || row("boost-mixed").marks?.extra !== 2
		|| view("boost-stopped").boost !== null || row("boost-stopped").boost !== null || view("boost-none").boost !== null || view("boost-none").batch !== null) {
		throw new Error("boost fixtures drifted");
	}
	return out;
}
