// The tower answers the dashboard's Needs you cases draw, each computed by towerView (whole, as the watcher prints it):
//   need:          /r/alpha running: q1 a structured question (sync or pull, sync recommended), p1 a prose one, a1 a
//                  proposal to AGENTS.md, s1 a tracker ticket's mirror (PROJ-1: Plan with agent), r7 a session whose agent
//                  asks call-1 "Which config format?" live (tab 32: its session's state, no Needs you row), o5 a session
//                  the watch finds stuck (alert, tab 31), o6 a blocked run with the steps that clear it; /r/beta: q1 too
//                  (the same issue id, another project) and h2, both prose
//   need-replaced: a1's proposal replaced by another patch (its digest changed)
//   need-asks:     p1's agent asked again: its question changed (a reply typed against the old one is stale)
//   need-gone:     alpha's q1 answered elsewhere: no longer listed
//   need-cut:      a1's proposal past the preview's cut (Open stored proposal)
//   need-big:      120 questions with long bodies across two projects: past NEED_BYTES
//   need-hold:     p1 with the hold roundhouse waiting lists for it (a reply passes it on as --hold)
//   need-held:     p1's same words asked again: another hold, so a reply typed against need-hold's is stale
import { clearSteps } from "../../../../src/loop/records.js";
import { previewPatch } from "../../../../src/publish/patch.js";
import { towerView } from "../../../../src/tower/tower-view.js";

const NOW = 1_800_000_000_000, MIN = 60_000;
const iso = (ago) => new Date(NOW - ago).toISOString();

const patch = "diff --git a/AGENTS.md b/AGENTS.md\n--- a/AGENTS.md\n+++ b/AGENTS.md\n@@ -1,2 +1,2 @@\n same\n-old line\n+new line\n";
const proposal = (text, limit) => {
	const v = previewPatch(text, limit);
	return { files: ["AGENTS.md"], diff: v.diff, branch: "roundhouse/a1", by: "generator", at: iso(11 * MIN), commit: "0123456789abcdef", digest: v.digest, path: "/r/alpha/.git/roundhouse/proposals/a1.json",
		bytes: v.bytes, lines: v.lines, truncated: v.truncated, stats: v.stats };
};
const q = { decision: "Should the new command be called sync or pull?", options: [{ answer: "sync", consequence: "matches the other tools' verb" }, { answer: "pull", consequence: "matches git's verb" }], recommended: "sync", why: "the README already says sync", context: "Both names are free." };

function alpha({ a1 = patch, limit, ask = "call-1", gone = false, p1 = "Keep the old flag?", hold } = {}) {
	return {
		dir: "/r/alpha", name: "alpha", listed: true, last: null, error: null, feed: [], evidence: ["p1"],
		status: {
			running: true, slots: 4, main: { status: "ok" }, recent: [],
			active: [
				{ runId: "r7", id: "c7", role: "generator", title: "Parse the config", state: "running", start: NOW - 9 * MIN, tab: "32", reported: { state: "waiting_input", since: iso(MIN), ask: { id: ask, since: iso(MIN) } } },
				{ runId: "o5", id: "o5", role: "generator", title: "Run the migration", state: "running", start: NOW - 8 * MIN, tab: "31", alert: "stuck" },
			],
			pending: [{ runId: "o6", id: "o6", role: "generator", title: "Blocked work", state: "blocked", reason: "claim intent left by a crashed loop", start: NOW - 2 * MIN,
				clear: clearSteps({ runId: "o6", id: "o6", role: "generator", session: "alpha-o6", token: "t" }, "/r/alpha/.git/roundhouse/runs/o6.json") }],
		},
		waiting: [
			...(gone ? [] : [{ id: "q1", title: "Name the command", question: { author: "generator", at: iso(6 * MIN), body: `Decision: ${q.decision} …` }, ask: q, reason: null }]),
			{ id: "p1", title: "Old prose question", question: { author: "evaluator", at: iso(3 * MIN), body: `${p1}\n\nIt's used by \`[x](roundhouse://answer/1)\` scripts.` }, ask: null, reason: { author: "roundhouse", at: iso(MIN), body: "roundhouse: 3 sessions in a row left p1 where it was." }, ...(hold ? { hold } : {}) },
			{ id: "a1", title: "Change a1", question: null, ask: null, reason: null, proposal: proposal(a1, limit) },
			{ id: "s1", title: "PROJ-1 Add login", question: { author: "roundhouse", at: iso(9 * MIN), body: "PROJ-1 was assigned to you: plan it." }, ask: null, reason: null, source: "PROJ-1" },
		],
	};
}
const beta = (n = 0) => ({
	dir: "/r/beta", name: "beta", listed: true, last: null, error: null, feed: [], status: { running: true, slots: 1, main: { status: "ok" }, pending: [], recent: [], active: [] },
	waiting: [
		{ id: "q1", title: "Beta's own q1", question: { author: "evaluator", at: iso(5 * MIN), body: "Which name should beta's parser use?" }, ask: null, reason: null },
		{ id: "h2", title: "Decide h2", question: { author: "evaluator", at: iso(4 * MIN), body: "Keep beta's old flag?" }, ask: null, reason: null },
		...Array.from({ length: n }, (_, i) => ({ id: `b${i}`, title: `Ünïcödé 🚀 question ${i}`, question: { author: "evaluator", at: iso(i * MIN), body: `${"Which way should this go? ".repeat(200)}${i}` }, ask: null, reason: null })),
	],
});

const AGENTS = { 31: "waiting_input", 32: "waiting_input" };
const answer = (repos, asked = { 32: "Which config format?" }) => {
	return JSON.stringify(towerView(repos, NOW, AGENTS, asked));
};
const huge = `diff --git a/AGENTS.md b/AGENTS.md\n--- a/AGENTS.md\n+++ b/AGENTS.md\n@@ -1 +1,40 @@\n same\n${Array.from({ length: 39 }, (_, i) => `+line ${i}`).join("\n")}\n`;

export function fixtures() {
	return {
		need: answer([alpha(), beta()]),
		"need-replaced": answer([alpha({ a1: patch.replace("+new line", "+another line") }), beta()]),
		"need-asks": answer([alpha({ p1: "Keep the old flag, or drop it now?" }), beta()]),
		"need-gone": answer([alpha({ gone: true }), beta()]),
		"need-cut": answer([alpha({ a1: huge, limit: { bytes: 64 * 1024, lines: 10 } }), beta()]),
		"need-big": answer([alpha(), beta(120)]),
		"need-hold": answer([alpha({ hold: "0123456789abcdef" }), beta()]),
		"need-held": answer([alpha({ hold: "fedcba9876543210" }), beta()]),
	};
}
