// The tower answers the loops cases (test/tern/host/loops.cases.luau) draw: towerView's own output (src/tower/tower-view.js) for the
// loop states a project's card, the head and the strips react to.
import { towerView } from "../../../src/tower/tower-view.js";

const NOW = 1_800_000_000_000;
const repo = (name, more = {}) => ({ dir: `/r/${name}`, name, listed: true, last: null, error: null, waiting: [], ...more });
const session = (id, role, n) => ({ runId: `r${n}`, id, role, state: "running", start: NOW - 60_000, tab: String(6 + n), title: `Issue ${id}`, session: `${id}-${role}` });
const loop = (name, more = {}) => ({ running: true, slots: 2, pid: 4242, session: name, main: { status: "ok" }, pending: [], recent: [], active: [], ...more });
const stopped = (more = {}) => ({ running: false, slots: null, main: { status: "ok" }, pending: [], recent: [], active: [], ...more });
const view = (repos, seen = null) => towerView(repos, NOW, {}, {}, null, seen);
const json = (repos, seen = null) => JSON.stringify(view(repos, seen));

// h1 waits on a reply: the Needs you view's row "ask /r/alpha#h1"
const waiting = [{ id: "h1", title: "Slotted h1", question: { author: "evaluator", at: new Date(NOW - 120_000).toISOString(), body: "Which name?" } }];
const two = [session("g1", "evaluator", 1), session("g2", "generator", 2)];
const alpha = (status, more = {}) => repo("alpha", { status, ...more });
// the four projects of the all-actions: rho, sigma and tau run at 2, 3 and 1 slots; phi's loop is pid 1
const NAMES = ["rho", "sigma", "tau", "phi"], SLOTS = [2, 3, 1, 1];
const fleet = (running, update = []) => json(NAMES.map((n, i) => repo(n, { update: update.includes(n), status: running.includes(n) ? loop(n, { slots: SLOTS[i], pid: n === "phi" ? 1 : 11 + i }) : stopped() })));
// the same without the projects `gone` (removed since an earlier answer)
const fleetWithout = (running, gone) => json(NAMES.filter((n) => !gone.includes(n)).map((n) => repo(n, { status: running.includes(n) ? loop(n, { slots: SLOTS[NAMES.indexOf(n)], pid: n === "phi" ? 1 : 11 + NAMES.indexOf(n) }) : stopped() })));

export function fixtures() {
	const before = view([alpha(stopped())]);
	return {
		// no project listed
		"loops-empty": json([]),
		// alpha's loop stopped / starting (the plugin keeps it running, no process yet) / failed at startup (a tower answer after the stopped one, so it toasts)
		"loops-stopped": JSON.stringify(before),
		"loops-starting": json([alpha(stopped(), { wanted: true })]),
		"loops-failed": json([alpha(stopped({ startError: { at: NOW - 5_000, error: "Model bad/nope (generator, evaluator) failed its startup probe" } }))], before.seen),
		"loops-failed-silent": json([alpha(stopped({ startError: { at: NOW - 5_000, error: "exited 137 after 0.2 s with no output, 5 times in a row" } }))], before.seen),
		// alpha's loop running g1 (evaluator) and g2 (generator), with h1 waiting on a reply: at 2 slots, paused, draining, at other slot counts
		"loops-running": json([alpha(loop("alpha", { active: two }), { waiting })]),
		"loops-paused": json([alpha(loop("alpha", { active: two, paused: true }), { waiting })]),
		"loops-draining": json([alpha(loop("alpha", { active: two, draining: true }), { waiting })]),
		"loops-slots-3": json([alpha(loop("alpha", { slots: 3, active: two }), { waiting })]),
		"loops-slots-5": json([alpha(loop("alpha", { slots: 5, active: two }), { waiting })]),
		// the four projects: all stopped, rho/sigma/tau running, the same with sigma on older code, rho/sigma/phi running, all four running
		"loops-fleet-stopped": fleet([]),
		"loops-fleet-two": fleet(["rho", "sigma"]),
		"loops-fleet-three": fleet(["rho", "sigma", "tau"]),
		"loops-fleet-update": fleet(["rho", "sigma", "tau"], ["sigma"]),
		"loops-fleet-phi": fleet(["rho", "sigma", "phi"]),
		"loops-fleet-four": fleet(NAMES),
		// rho and tau run, phi is stopped, sigma is no longer listed
		"loops-fleet-no-sigma": fleetWithout(["rho", "tau"], ["sigma"]),
	};
}
