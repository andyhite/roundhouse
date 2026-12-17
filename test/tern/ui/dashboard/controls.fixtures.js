// The tower answers the dashboard block's control cases draw (test/tern/ui/dashboard/controls.cases.luau), each a whole towerView answer (the
// host's watcher prints it):
//   ctl:          /r/alpha running 2 slots (pid 4242, Tern session rh-alpha shown in status), r1 (a1, tab 7) working;
//                 /r/beta stopped; /r/gamma running 1 slot, idle, an installed update waiting for its Restart
//   ctl-draining: the same with alpha draining (Stop offers only Stop now)
//   ctl-stopped:  the same with alpha stopped (no Stop at all)
//   ctl-slots-3:  the same with alpha running 3 slots
//   ctl-gone:     alpha and gamma: beta no longer listed
//   ctl-failed:   the same as ctl with beta's last start failed (Retry in Start's place)
//   ctl-starting: the same as ctl with beta wanted and its loop not up yet (Cancel)
//   ctl-no-gamma: alpha and beta: gamma no longer listed
//   ctl-runs:     the same as ctl with beta's loop (pid 5151) running only a Run's session (scheduling off): stopped, Start offered
import { towerView } from "../../../../src/tower/tower-view.js";

const NOW = 1_800_000_000_000, MIN = 60_000;
const run = (runId, id, title, tab) => ({ runId, id, role: "generator", title, state: "running", start: NOW - 12 * MIN, tab });
const repo = (dir, name, status, over = {}) => ({ dir, name, listed: true, last: null, error: null, waiting: [], feed: [], status, ...over });
const alpha = (over = {}) => repo("/r/alpha", "alpha", { running: true, pid: 4242, session: "rh-alpha", slots: 2, main: { status: "ok" }, pending: [], recent: [], active: [run("r1", "a1", "Parse the config", "7")], ...over });
const beta = (over = {}) => repo("/r/beta", "beta", { running: false, slots: null, main: {}, pending: [], active: [], recent: [], ...over });
const gamma = () => repo("/r/gamma", "gamma", { running: true, pid: 4343, session: "rh-gamma", slots: 1, main: { status: "ok" }, pending: [], recent: [], active: [] }, { update: true });
const answer = (repos) => JSON.stringify(towerView(repos, NOW, { 7: "working" }, {}));

export function fixtures() {
	return {
		ctl: answer([alpha(), beta(), gamma()]),
		"ctl-draining": answer([alpha({ draining: true }), beta(), gamma()]),
		"ctl-stopped": answer([alpha({ running: false, pid: null, session: null, slots: null, active: [] }), beta(), gamma()]),
		"ctl-slots-3": answer([alpha({ slots: 3 }), beta(), gamma()]),
		"ctl-gone": answer([alpha(), gamma()]),
		"ctl-failed": answer([alpha(), beta({ startError: { at: NOW - MIN, error: "omp not found" } }), gamma()]),
		"ctl-starting": answer([alpha(), { ...beta(), wanted: true }, gamma()]),
		"ctl-no-gamma": answer([alpha(), beta()]),
		"ctl-runs": answer([alpha(), beta({ running: true, continuous: false, pid: 5151, session: "beta", slots: 2, run: "loop9",
			active: [{ ...run("m1", "b1", "Build it", "8"), scope: "run1" }], runs: [{ id: "run1", kind: "issue", issue: "b1", models: {}, plan: { integration: "issue", publish: "merge" }, revision: 0 }] }), gamma()]),
	};
}
