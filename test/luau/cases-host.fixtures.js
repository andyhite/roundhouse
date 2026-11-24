// The tower answers test/luau/cases-host.luau draws: real towerView output (src/core.js), as `roundhouse tower --watch` prints it.
import { towerView } from "../../src/core.js";

const NOW = 1_800_000_000_000;
const status = (o = {}) => ({ running: true, slots: 2, main: { status: "ok" }, pending: [], recent: [], active: [], ...o });
const session = (id, title, tab) => ({ runId: `r-${id}`, id, role: "generator", state: "running", start: NOW - 60_000, tab, title, session: `alpha-${id}` });
const repo = (o = {}) => ({ dir: "/r/alpha", name: "alpha", listed: true, last: null, error: null, waiting: [], status: status(), ...o });
const view = (repos, agents, asked, outage, seen) => JSON.stringify(towerView(repos, NOW, agents, asked, outage, seen));
const busy = repo({ status: status({ active: [session("g1", "Fix the widget", "7")] }) });

export function fixtures() {
	const first = towerView([repo()], NOW);
	const alert = { time: new Date(NOW).toISOString(), level: "alert", issue: "t1", text: "t1 (generator) is blocked: its tab is gone" };
	const waiting = [{ id: "t5", title: "Pick a name", why: "which product name?" }];
	return {
		// alpha's loop running, idle; then one session in pane 7 (a new live key), its agent working, waiting for input, gone
		"host-empty": view([]),
		"host-quiet": view([repo()]),
		"host-busy": view([busy]),
		"host-working": view([busy], { 7: "working" }),
		"host-waiting": view([busy], { 7: "waiting_input" }, { 7: "Proceed?" }),
		"host-ended": view([busy], {}),
		// the first answer only learns; the next one, given its seen, toasts an alert and an issue waiting on you together
		"host-toast-first": JSON.stringify(first),
		"host-toast": view([repo({ feed: [alert], status: status({ waitingOnYou: waiting }) })], {}, {}, null, first.seen),
		// nu's loop running a session beside xi, set up and stopped (Start offers its panel)
		"host-nu-xi": view([
			{ ...busy, dir: "/r/nu", name: "nu" },
			repo({ dir: "/r/xi", name: "xi", status: status({ running: false }) }),
		]),
		// the kept snapshot of alpha's run drawn stale: what `tower --outage <why>` answers
		"host-stale": view([repo({ status: null, last: { at: NOW - 30_000, status: status({ active: [session("g1", "Fix the widget", "7")] }) }, error: "roundhouse tower's answer was unusable" })], {}, {}, "roundhouse tower's answer was unusable"),
		// a session whose tab the loop names "Name the thing · generator" and another named "Renamed · generator"
		"host-tabs": view([repo({ status: status({ active: [session("k1", "Name the thing", "11"), session("k2", "Renamed", "12")] }) })]),
	};
}
