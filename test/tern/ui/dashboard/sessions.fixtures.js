// The tower answers the dashboard block's Sessions cases draw, each towerView's whole output (what the watcher prints):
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
//   rep:         /r/gamma, stopped, with six finished sessions: f1 a crash whose notes, handoff and last comment hold synthetic
//                secrets, paths and terminal escapes; f2 a crash the log kept almost nothing of; f3 a crash with a huge last
//                comment; f4 a closed tab; f5 a session that landed; f6 one that handed off with a blocker
//   rep-changed: the same with f1's notes changed (its report differs); rep-gone: without f1
//   rep-secrets: the synthetic credentials and paths (JSON list) no report may hold
import { clearSteps } from "../../../../src/loop/records.js";
import { contextOf, subagentsOf } from "../../../../src/integrations/session-details.js";
import { towerView } from "../../../../src/tower/tower-view.js";

const NOW = 1_800_000_000_000, MIN = 60_000;
const iso = (ago) => new Date(NOW - ago).toISOString();
export const LONG_MODEL = "anthropic/claude-opus-5-5-preview-with-a-very-long-experimental-routing-name-that-keeps-going:max";

const a1 = (ask) => ({ runId: "r1", id: "a1", role: "generator", title: "Parse the config", state: "running", start: NOW - 12 * MIN, tab: "11",
	model: LONG_MODEL, fallback: "openai/gpt-6-astra", omp: { cost: 1.5 },
	reported: { state: "waiting_input", since: iso(MIN), ask: { id: ask, since: iso(MIN) }, context: null, subagents: null } });
const a2 = (tab) => ({ runId: "r2", id: "a2", role: "evaluator", title: "Check the parser", state: "running", start: NOW - 5 * MIN, tab, model: "anthropic/claude-sonnet-5-5:low",
	steps: { count: 7, current: { name: "bash", target: "bun test test/loop.test.js", at: NOW - 8000 },
		recent: [{ name: "edit", target: "src/loop/loop.js", ok: true, note: null, ms: 900 }, { name: "bash", target: "bun test test/loop.test.js", ok: false, note: "2 failed", ms: 41_000 }] },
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
		merging: [{ id: "m1", title: "Merge the lexer", state: "waiting for review", pr: { number: 12, url: "https://example.com/pr/12" }, since: NOW - 30 * MIN },
			{ id: "m2", title: "Ship the parser", state: "waiting for someone to merge it", wait: "merge", pr: { number: 13, url: "https://example.com/pr/13" }, since: NOW - 20 * MIN }],
		recent: big ? finished({ n: 120, title: (i) => `Ünïcödé 🚀 ${"rewrite ".repeat(40)}${i}` }) : finished({ ended, report, n: ended ? 24 : 25 }),
	};
	return { dir: "/r/alpha", name: "alpha", listed: true, last: null, error: null, waiting: [], feed: [], evidence: ["z1"], status };
}
const beta = { dir: "/r/beta", name: "beta", listed: true, last: null, error: null, waiting: [], feed: [], status: { running: true, slots: 1, main: { status: "ok" }, pending: [], recent: [],
	active: [{ runId: "b1", id: "b1", role: "generator", title: "Fresh session", state: "running", tab: "21", reported: { state: "waiting_input", since: iso(MIN), ask: { id: "call-9", since: iso(MIN) } } }] } };

const answer = (repos, agents = { 11: "waiting_input", 12: "working", 13: "working", 21: "waiting_input" }) =>
	JSON.stringify(towerView(repos, NOW, agents, { 11: "Which config format?", 21: "Which branch?" }));

const SECRETS = {
	github: `ghp_${"a1B2c3D4e5".repeat(4)}`,
	anthropic: `sk-ant-api03-${"Zy9".repeat(12)}`,
	bearer: "tok_1234567890abcdefXYZ",
	password: "hunter2hunter2",
	url: "s3cr3tpw",
	key: "MIIEvQIBADANBgkqhkiG9w0BAQEFAASC",
	home: "/Users/zed",
};
const PEM = `${["-----BEGIN", "PRIVATE", "KEY-----"].join(" ")}\n${SECRETS.key}\n${["-----END", "PRIVATE", "KEY-----"].join(" ")}`;
const SECRET_TEXTS = [SECRETS.github, SECRETS.anthropic, SECRETS.bearer, SECRETS.password, SECRETS.url, SECRETS.key, SECRETS.home, "\u001b", "\u0007"];
const crashed = (id, over) => ({ runId: `${id}r`, id, role: "generator", title: `Session ${id}`, start: iso(60 * MIN), end: iso(50 * MIN), exit: 0, status: "open", labels: [], landed: false, notes: [], omp: null, ...over });
const reports = (notes) => [
	crashed("f1", {
		title: "Crash with secrets", model: "openai-codex/gpt-6-astra:high", exit: 1, omp: { session: "0f2a9a53-7d2c-4c43-9d4e-1b5b6f6f0a11", cost: 0.4 },
		notes: ["exited 1", ...notes, `its tab and ${SECRETS.home}/Code/gamma/.worktrees/f1 stay for you to read`, `GITHUB_TOKEN=${SECRETS.github}`],
		handoff: { reported: null, commit: "c".repeat(40), message: `precheck failed; used ${SECRETS.anthropic}`, acceptance: { closed: 0, total: 0 },
			unverified: { lastComment: { author: "generator", at: iso(51 * MIN), body: [
				"bun test failed", `Authorization: Bearer ${SECRETS.bearer}`, "\u001b[31mFAIL\u001b[0m test/x.test.js \u001b]0;pwned\u0007",
				`password=${SECRETS.password}`, `postgres://admin:${SECRETS.url}@db.internal/app`,
				PEM,
				`open ${SECRETS.home}/.ssh/id_rsa`, "1 fail",
			].join("\n") } } },
	}),
	crashed("f2", { title: undefined, exit: 2, start: undefined }),
	crashed("f3", { exit: 1, handoff: { reported: null, commit: "d".repeat(40), message: null, acceptance: { closed: 0, total: 0 },
		unverified: { lastComment: { author: "generator", at: iso(51 * MIN), body: `${Array.from({ length: 60_000 }, (_, i) => `noise line ${i}`).join("\n")}\nthe last line ${SECRETS.github}` } } } }),
	crashed("f4", { exit: -1 }),
	crashed("f5", { status: "closed", landed: true, work: "approved", handoff: { reported: null, commit: "e".repeat(40) } }),
	crashed("f6", { work: "review", handoff: { reported: { commit: "f".repeat(40), acceptance: [], evidence: [], blocker: "needs the staging key" }, commit: "f".repeat(40) }, }),
];
const gamma = (recent) => ({ dir: "/r/gamma", name: "gamma", listed: true, last: null, error: null, waiting: [], feed: [], evidence: [],
	status: { running: false, slots: null, main: {}, pending: [], active: [], recent } });
const tower = (recent) => JSON.stringify(towerView([gamma(recent)], NOW, {}, {}));

export function fixtures() {
	return {
		ses: answer([alpha(), beta]),
		"ses-asks": answer([alpha({ ask: "call-2" }), beta]),
		"ses-ended": answer([alpha({ ended: true, tab: "13" }), beta]),
		"ses-report": answer([alpha({ report: "the agent's tab was closed after an hour" }), beta]),
		"ses-big": answer([alpha({ big: true })]),
		rep: tower(reports([])),
		"rep-changed": tower(reports(["a later note"])),
		"rep-gone": tower(reports([]).filter((r) => r.id !== "f1")),
		"rep-secrets": JSON.stringify(SECRET_TEXTS),
	};
}
