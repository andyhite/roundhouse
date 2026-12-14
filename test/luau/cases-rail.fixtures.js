// The tower answers (towerView, src/tower-view.js) the rail cases draw: three listed projects, every answer computed.
//   ralpha: running 3 slots with a1 (generator, its agent waits for input), a2 (evaluator, working, with its tool steps:
//           a failed test run, an edit and a test run in progress), a blocked run, one idle slot, a failing main and a
//           run limit
//   rbeta:  running 2 slots, nothing busy, main ok, no run limit
//   rcarol: stopped
import { towerView } from "../../src/tower-view.js";
import { contextOf, subagentsOf } from "../../src/session-details.js";

const NOW = 1_800_000_000_000, MIN = 60_000;
const good = (over = {}) => ({ running: true, slots: 1, main: { status: "ok" }, pending: [], active: [], recent: [], ...over });
const repo = (name, status, over = {}) => ({ dir: `/r/${name}`, name, listed: true, last: null, error: null, waiting: [], feed: [], status, ...over });
const run = (runId, id, role, title, tab, over = {}) => ({ runId, id, role, title, state: "running", start: NOW - 12 * MIN, tab, model: "anthropic/claude-sonnet-5-5:low", omp: { cost: 1.5 }, ...over });
const check = { full: { last20: { runs: 10, median: 120_000, wait: 45_000 }, slower: false } };

const alpha = () => repo("ralpha", good({
	slots: 3, main: { status: "fail", repair: { issue: "fix1" } }, times: check, idle: { slots: 1, reason: null },
	active: [run("r1", "a1", "generator", "Parse the config", "11", { reported: { state: "waiting_input", since: new Date(NOW - MIN).toISOString(), ask: { id: "call-1", since: new Date(NOW - MIN).toISOString() } } }), run("r2", "a2", "evaluator", "Check the parser", "12", { steps: {
		count: 7, current: { name: "bash", target: "bun test test/loop.test.js", at: NOW - 8000 },
		recent: [{ name: "edit", target: "src/loop.js", ok: true, note: null, ms: 900 }, { name: "bash", target: "bun test test/loop.test.js", ok: false, note: "2 failed", ms: 41_000 }],
	} })],
	pending: [{ runId: "r3", id: "a3", role: "generator", title: "Old claim", state: "blocked", reason: "claim intent left by a crashed loop", start: NOW - 9 * MIN }],
	budget: { run: { limit: 5, state: "ok", text: "$1.00 of $5.00", spentText: "$1.00", completed: { usd: 1 }, active: { usd: 0 } }, issues: {} },
}));
const beta = () => repo("rbeta", good({ slots: 2, idle: { slots: 2, reason: "nothing is ready" }, times: check }));
const carol = () => repo("rcarol", good({ running: false, slots: null, main: {} }));

const view = (agents, a = alpha()) => JSON.stringify(towerView([a, beta(), carol()], NOW, agents, { 11: "" }));

// ralpha with what each running session's omp publishes (src/session-details.js on omp's own shapes): a2 its context
// (the window a fifth used, its skills at 0) and two subagents, one with omp's estimate, one finished already; a1's omp
// can't say either (null)
const live = () => {
	const a = alpha(), [a1, a2] = a.status.active;
	a1.reported = { ...a1.reported, context: null, subagents: null };
	a2.reported = { state: "working", since: new Date(NOW - MIN).toISOString(), activity: new Date(NOW - 5000).toISOString(), tool: null,
		context: contextOf({ contextWindow: 200_000, usedTokens: 42_000, freeTokens: 138_000, autoCompactBufferTokens: 20_000, categories: [
			{ id: "systemPrompt", label: "System prompt", tokens: 9_200 }, { id: "skills", label: "Skills", tokens: 0 }, { id: "messages", label: "Messages", tokens: 32_800 }] }),
		subagents: subagentsOf({ running: [
			{ id: "j1", type: "task", status: "running", agentId: "ParserTests", startTime: NOW - 3 * MIN, completionPercent: 40 },
			{ id: "j2", type: "task", status: "running", agentId: "DocsPass", startTime: NOW - MIN },
		] }, 1) };
	return a;
};

// towerView's answer as it would be with its "Cost" fact label renamed in src/ (to "Spend"): the sheet places facts by
// their slot, so the renamed one stays a tile
const renamed = (json) => {
	const v = JSON.parse(json);
	for (const t of Object.values(v.targets)) for (const f of t.detail?.facts ?? []) if (f[0] === "Cost") f[0] = "Spend";
	return JSON.stringify(v);
};

export function fixtures() {
	const rail = view({ 11: "waiting_input", 12: "working" });
	return {
		// a1's agent waits for input; a2's works
		rail,
		// the same, its Cost label renamed
		"rail-cost-renamed": renamed(rail),
		// a2's omp reports its context and subagents; a1's can't
		"rail-live": view({ 11: "waiting_input", 12: "working" }, live()),
	};
}
