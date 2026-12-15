// The tower answers the dashboard preview's Sessions cases draw, each computed by towerView: { shell (as host.luau writes
// shell.json), files ({ [key]: the project's sessions file, towerView's shellSessions }) }:
//   ses:         /r/alpha running 4 slots: a1 (generator, its agent asks call-1 "Which config format?", a very long model
//                that fell back to another), a2 (evaluator, working, its tool steps, its context and subagents with one
//                estimate), one idle slot, a3 blocked with the steps that clear it, m1 merging (no slot), a4 held back;
//                25 finished sessions, newest first: f0 tab closed (its diagnostic report), f1 landed (evidence), the rest
//                sent back; /r/beta: b1, its agent asks call-9 "Which branch?", no metrics (no start, model or cost)
//   ses-asks:    a1's agent asks another question (call-2)
//   ses-ended:   a minute later: a1's session ended (tab closed: done r1 first in Recent), a2 moved to tab 13, the oldest
//                finished one (f24) gone
//   ses-report:  f0's report changed (a later read of its log)
//   ses-big:     alpha with 120 finished sessions whose titles are long and many-byte: past SESSION_BYTES
// and ses-limits, the bounds (towerView's SESSION_*).
import { clearSteps } from "../../src/core.js";
import { contextOf, subagentsOf } from "../../src/session-details.js";
import { issuesKey, SESSION_BYTES, SESSION_READ, towerView } from "../../src/tower-view.js";

const NOW = 1_800_000_000_000, MIN = 60_000;
const iso = (ago) => new Date(NOW - ago).toISOString();
export const LONG_MODEL = "anthropic/claude-opus-5-5-preview-with-a-very-long-experimental-routing-name-that-keeps-going:max";

const a1 = (ask) => ({ runId: "r1", id: "a1", role: "generator", title: "Parse the config", state: "running", start: NOW - 12 * MIN, tab: "11",
	model: LONG_MODEL, fallback: "openai/gpt-6-astra", omp: { cost: 1.5 },
	reported: { state: "waiting_input", since: iso(MIN), ask: { id: ask, since: iso(MIN) }, context: null, subagents: null } });
const a2 = (tab) => ({ runId: "r2", id: "a2", role: "evaluator", title: "Check the parser", state: "running", start: NOW - 5 * MIN, tab, model: "anthropic/claude-sonnet-5-5:low",
	steps: { count: 7, current: { name: "bash", target: "bun test test/loop.test.js", at: NOW - 8000 },
		recent: [{ name: "edit", target: "src/loop.js", ok: true, note: null, ms: 900 }, { name: "bash", target: "bun test test/loop.test.js", ok: false, note: "2 failed", ms: 41_000 }] },
	reported: { state: "working", since: iso(MIN), activity: iso(5000), tool: null,
		context: contextOf({ contextWindow: 200_000, usedTokens: 42_000, freeTokens: 138_000, autoCompactBufferTokens: 20_000, categories: [{ id: "messages", label: "Messages", tokens: 32_800 }] }),
		subagents: subagentsOf({ running: [{ id: "j1", type: "task", status: "running", agentId: "ParserTests", startTime: NOW - 3 * MIN, completionPercent: 40 }, { id: "j2", type: "task", status: "running", agentId: "DocsPass", startTime: NOW - MIN }] }, 1) } });
const logged = (rec) => ({ role: "generator", start: iso(90 * MIN), exit: 0, status: "open", labels: [], landed: false, notes: [], omp: null, work: "rejected", ...rec });

function finished({ ended = false, report = "the agent's tab was closed", n = 25, title = (i) => `Earlier work ${i}` } = {}) {
	const out = [];
	if (ended) out.push(logged({ runId: "r1", id: "a1", title: "Parse the config", start: iso(13 * MIN), end: iso(10_000), exit: -1, notes: ["closed its tab"], omp: { cost: 1.75 } }));
	out.push(logged({ runId: "f0", id: "z0", title: "Crashed work", end: iso(2 * MIN), exit: -1, notes: [report], omp: { cost: 0.4 } }));
	out.push(logged({ runId: "f1", id: "z1", title: "Landed work", role: "evaluator", end: iso(3 * MIN), status: "closed", landed: true, work: "approved", omp: { cost: 1.25 },
		handoff: { commit: "f".repeat(40), acceptance: { changed: [], closed: 2, total: 2 } }, publish: { sha: "f".repeat(40), push: "pushed" } }));
	for (let i = 2; i < n; i++) out.push(logged({ runId: `f${i}`, id: `z${i}`, title: title(i), end: iso((3 + i) * MIN) }));
	return out;
}

function alpha({ ask = "call-1", ended = false, tab = "12", report, big = false } = {}) {
	const status = {
		running: true, slots: 4, main: { status: "ok" }, idle: { slots: 1, reason: null },
		waits: [{ id: "a4", title: "Update the docs", with: "a1", withTitle: "Parse the config", why: "both touch the parser" }],
		active: [...(ended ? [] : [a1(ask)]), a2(tab)],
		pending: [{ runId: "r3", id: "a3", role: "generator", title: "Old claim", state: "blocked", reason: "claim intent left by a crashed loop", start: NOW - 9 * MIN,
			clear: clearSteps({ runId: "r3", id: "a3", role: "generator", session: "alpha-a3", token: "t" }, "/r/alpha/.git/roundhouse/runs/r3.json") }],
		merging: [{ id: "m1", title: "Merge the lexer", state: "waiting for review", pr: { number: 12, url: "https://example.com/pr/12" }, since: NOW - 30 * MIN }],
		recent: big ? finished({ n: 120, title: (i) => `Ünïcödé 🚀 ${"rewrite ".repeat(40)}${i}` }) : finished({ ended, report, n: ended ? 24 : 25 }),
	};
	return { dir: "/r/alpha", name: "alpha", listed: true, last: null, error: null, waiting: [], feed: [], evidence: (id) => id === "z1", status };
}
const beta = { dir: "/r/beta", name: "beta", listed: true, last: null, error: null, waiting: [], feed: [], status: { running: true, slots: 1, main: { status: "ok" }, pending: [], recent: [],
	active: [{ runId: "b1", id: "b1", role: "generator", title: "Fresh session", state: "running", tab: "21", reported: { state: "waiting_input", since: iso(MIN), ask: { id: "call-9", since: iso(MIN) } } }] } };

const answer = (repos, agents = { 11: "waiting_input", 12: "working", 13: "working", 21: "waiting_input" }) => {
	const v = towerView(repos, NOW, agents, { 11: "Which config format?", 21: "Which branch?" });
	return JSON.stringify({ shell: v.shell, files: v.shellSessions });
};

export function fixtures() {
	return {
		ses: answer([alpha(), beta]),
		"ses-asks": answer([alpha({ ask: "call-2" }), beta]),
		"ses-ended": answer([alpha({ ended: true, tab: "13" }), beta]),
		"ses-report": answer([alpha({ report: "the agent's tab was closed after an hour" }), beta]),
		"ses-big": answer([alpha({ big: true })]),
		// the whole answer, as the watcher prints it, for the host half's write
		"ses-whole": JSON.stringify(towerView([alpha(), beta], NOW, { 11: "waiting_input", 12: "working", 21: "waiting_input" }, {})),
		"ses-limits": JSON.stringify({ bytes: SESSION_BYTES, read: SESSION_READ, alpha: issuesKey("/r/alpha"), beta: issuesKey("/r/beta"), model: LONG_MODEL }),
	};
}
