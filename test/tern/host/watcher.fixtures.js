// The tower answers test/tern/host/watcher.cases.luau draws: real towerView output (src/tower/tower-view.ts), as `roundhouse tower --watch` prints it.
import { towerView } from "../../../src/tower/tower-view.ts";

const NOW = 1_800_000_000_000;
const status = (o = {}) => ({ running: true, slots: 2, main: { status: "ok" }, pending: [], recent: [], active: [], ...o });
const session = (id, title, tab, reported) => ({ runId: `r-${id}`, id, role: "generator", state: "running", start: NOW - 60_000, tab, title, session: `alpha-${id}`, ...(reported ? { reported } : {}) });
const repo = (o = {}) => ({ dir: "/r/alpha", name: "alpha", listed: true, last: null, error: null, waiting: [], status: status(), ...o });
const view = (repos, agents, asked, outage, seen) => JSON.stringify(towerView(repos, NOW, agents, asked, outage, seen));
const at = new Date(NOW - 30_000).toISOString();
const busy = repo({ status: status({ active: [session("g1", "Fix the widget", "7")] }) });
const asking = repo({ status: status({ active: [session("g1", "Fix the widget", "7", { state: "waiting_input", since: at, ask: { id: "call-1", since: at } })] }) });

// Answers chained as the watcher chains them: each given the seen of the one before (the first, none: it only learns).
const chain = (steps) => {
	let seen = null;
	return Object.fromEntries(steps.map(([name, repos, agents = {}]) => {
		const v = towerView(repos, NOW, agents, {}, null, seen);
		seen = v.seen;
		return [name, JSON.stringify(v)];
	}));
};
const fed = (sec, issue, text, kind) => ({ time: new Date(NOW - sec * 1000).toISOString(), level: "alert", issue, text, ...(kind ? { kind } : {}) });
const approve = (sec, tool) => fed(sec, "g1", `g1 (Fix the widget) is waiting for you to approve ${tool} in its tab.`, "approval");
const approving = { ...session("g1", "Fix the widget", "7", { state: "waiting_approval", since: at, tool: { name: "bash" } }), alert: "approval" };
const beta = (o = {}) => repo({ dir: "/r/beta", name: "beta", ...o });
const held = { id: "t5", title: "Pick a name", why: "which product name?" };
const holds = [
	repo({ feed: [fed(20, "t1", "t1 (generator) is blocked: its tab is gone"), fed(10, null, "main fails the check at abcdef12: t9 is the only work admitted.")] }),
	beta({ feed: [fed(5, null, "The loop is draining: this run spent $1.25 of its $1.00 budget.")], status: status({ waitingOnYou: [{ id: "b2", title: "Tidy config", why: "proposes a change to AGENTS.md" }, { id: "b3", title: "Big refactor", why: "reached its issue budget ($5.00 of $5.00)" }] }) }),
];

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
		"host-waiting": view([asking], { 7: "waiting_input" }, { 7: "Proceed?" }),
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
		// a live approval Tern announces itself: the loop's alert for it toasts nothing, from the answer it appears in through
		// repeated polls, its resolution and a covered recurrence; one whose tab is gone (no native coverage) still toasts.
		// The first answer is a restart: an approval and an issue already waiting on you, which it only learns.
		...chain([
			["live-restart", [repo({ feed: [approve(300, "read")], status: status({ active: [approving], waitingOnYou: [held] }) }), beta()], { 7: "waiting_input" }],
			["live-approval", [repo({ feed: [approve(60, "bash"), approve(300, "read")], status: status({ active: [approving], waitingOnYou: [held] }) }), beta()], { 7: "waiting_input" }],
			["live-again", [repo({ feed: [approve(60, "bash"), approve(300, "read")], status: status({ active: [approving], waitingOnYou: [held] }) }), beta()], { 7: "waiting_input" }],
			["live-resolved", [repo({ feed: [approve(60, "bash"), approve(300, "read")], status: status({ active: [session("g1", "Fix the widget", "7")], waitingOnYou: [held] }) }), beta()], { 7: "working" }],
			["live-recurs", [repo({ feed: [approve(30, "edit"), approve(60, "bash"), approve(300, "read")], status: status({ active: [approving], waitingOnYou: [held] }) }), beta()], { 7: "waiting_input" }],
			["live-uncovered", [repo({ feed: [approve(10, "write"), approve(30, "edit"), approve(60, "bash")], status: status({ active: [approving], waitingOnYou: [held] }) }), beta()], {}],
		]),
		// durable holds in two projects at once, no session tab anywhere: alpha's blocked run and failing main, beta's proposal,
		// budget hold and run budget; each toasts once, a repeat nothing, its resolution nothing, its recurrence again
		...chain([
			["hold-quiet", [repo(), beta()]],
			["hold-new", holds],
			["hold-again", holds],
			["hold-cleared", [repo(), beta()]],
			["hold-recurs", [repo(), beta({ status: status({ waitingOnYou: [{ id: "b3", title: "Big refactor", why: "reached its issue budget ($5.00 of $5.00)" }] }) })]],
		]),
		// an agent's live ask (Tern's to announce: no toast), then its session hands off the question as a durable hold
		...chain([
			["ask-quiet", [busy], { 7: "working" }],
			["ask-live", [asking], { 7: "waiting_input" }],
			["ask-held", [repo({ status: status({ waitingOnYou: [{ id: "g1", title: "Fix the widget", why: "which colour?" }] }) })], {}],
		]),
	};
}
