// The tower answers (towerView, src/tower-view.js) the overview cases draw: four listed projects, every answer computed.
//   oalpha: running 3 slots, two sessions (a1 generator, a2 evaluator), a ready and a blocked run in the queue, a
//           recorded check with a series, a failing main with a repair issue and a run limit
//   obeta:  stopped, set up
//   ogamma: running 2 slots, paused, nothing running
//   odelta: running 1 slot, a question waiting
import { towerView } from "../../src/tower-view.js";

const NOW = 1_800_000_000_000, MIN = 60_000;
const good = (over = {}) => ({ running: true, slots: 1, main: { status: "ok" }, pending: [], active: [], recent: [], ...over });
const repo = (name, status, over = {}) => ({ dir: `/r/${name}`, name, listed: true, last: null, error: null, waiting: [], feed: [], status, ...over });
const run = (runId, id, role, title, tab, over = {}) => ({ runId, id, role, title, state: "running", start: NOW - 12 * MIN, tab, model: "anthropic/claude-sonnet-5-5:low", omp: { cost: 1.5 }, ...over });
const check = { full: { last20: { runs: 10, median: 120_000, wait: 45_000 }, slower: false, series: [100_000, 120_000, 140_000, 120_000] } };

const alpha = () => repo("oalpha", good({
	slots: 3, main: { status: "fail", repair: { issue: "fix1" } }, times: check, idle: { slots: 1, reason: null },
	queue: { ready: [{ id: "a4", title: "Next one", role: "generator", priority: 1 }], notReady: [] },
	active: [run("r1", "a1", "generator", "Parse the config", "11", { reported: { state: "waiting_input", since: new Date(NOW - MIN).toISOString(), ask: { id: "call-1", since: new Date(NOW - MIN).toISOString() } } }), run("r2", "a2", "evaluator", "Check the parser", "12")],
	pending: [{ runId: "r3", id: "a3", role: "generator", title: "Old claim", state: "blocked", reason: "claim intent left by a crashed loop", start: NOW - 9 * MIN }],
	budget: { run: { limit: 5, state: "ok", text: "$1.00 of $5.00", spentText: "$1.00", completed: { usd: 1 }, active: { usd: 0 } }, issues: {} },
}));
const beta = () => repo("obeta", good({ running: false, slots: null, main: {} }));
const gamma = () => repo("ogamma", good({ slots: 2, paused: true, idle: { slots: 2, reason: "paused" }, times: check }));
const delta = () => repo("odelta", good({ slots: 1, idle: { slots: 1, reason: "nothing is ready" }, times: check }), {
	waiting: [{ id: "q1", title: "Name the parser", question: { author: "evaluator", at: new Date(NOW - 5 * MIN).toISOString(), body: "Which name?" } }],
});

export function fixtures() {
	return {
		// a1's agent waits for input; a2's works
		overview: JSON.stringify(towerView([alpha(), beta(), gamma(), delta()], NOW, { 11: "waiting_input", 12: "working" }, { 11: "" })),
	};
}
