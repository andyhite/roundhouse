// The tower answer the dashboard preview's entry-point cases draw (cases-dashboard-routes.luau), computed by towerView:
// { answer (the whole answer, as the watcher prints it), files ({ [name]: what roundhouse's host half writes beside
// shell.json: sidebar.json, shell.json's shell, needs.json, issues-<key>.json and sessions-<key>.json }) }:
//   route:      /r/alpha running 2 slots, a worktree /r/alpha/.worktrees/c1, r1 (c1, tab 7) working, its issues p1
//               holding c1 and u1 ready; /r/beta stopped, q1 asking which name (a question on you)
//   route-long: the same in folders as deep as a temp folder's (/private/var/tmp/roundhouse-tern-501/…)
import { issuesKey, issueTree, towerView } from "../../src/tower-view.js";

const NOW = 1_800_000_000_000, MIN = 60_000, DAY = 86_400_000;
const iso = (ago) => new Date(NOW - ago).toISOString();
const ref = (id) => ({ short_id: id, project: "alpha", qualified_id: `alpha#${id}`, status: "open" });
const issue = (id, title, work, extra = {}) => ({ short_id: id, qualified_id: `alpha#${id}`, project: "alpha", title, status: "open", priority: 2, labels: [], created_at: iso(5 * DAY),
	updated_at: iso(2 * 60 * MIN), child_counts: { open: 0, total: 0 }, metadata: work ? { "work.status": work } : {}, ...extra });
const run = { runId: "r1", id: "c1", role: "generator", title: "Port the rows", state: "running", start: NOW - 12 * MIN, tab: "7" };

function answer(root) {
	const A = `${root}/alpha`, B = `${root}/beta`;
	const alpha = { dir: A, dirs: [A, `${A}/.worktrees/c1`], name: "alpha", listed: true, last: null, error: null, waiting: [], feed: [],
		status: { running: true, pid: 4242, session: "rh-alpha", slots: 2, main: { status: "ok" }, pending: [], recent: [], active: [run] },
		issues: issueTree([issue("p1", "Rebuild the tree", "ready", { child_counts: { open: 1, total: 1 } }), issue("c1", "Port the rows", "building", { owner: "generator", parent: ref("p1") }),
			issue("u1", "Untangle the keys", "ready")], [], { ready: [{ id: "u1" }], notReady: [] }, NOW, 3) };
	const beta = { dir: B, name: "beta", listed: true, last: null, error: null, feed: [], issues: [],
		waiting: [{ id: "q1", title: "Name the parser", question: { author: "evaluator", at: iso(5 * MIN), body: "Which name for the parser?" } }],
		status: { running: false, slots: null, main: {}, pending: [], active: [], recent: [] } };
	const v = towerView([alpha, beta], NOW, { 7: "working" }, {});
	const files = { "sidebar.json": { sidebar: v.sidebar }, "shell.json": { shell: v.shell }, "needs.json": v.shellNeeds };
	for (const dir of [A, B]) {
		files[`issues-${issuesKey(dir)}.json`] = v.shellIssues[issuesKey(dir)];
		files[`sessions-${issuesKey(dir)}.json`] = v.shellSessions[issuesKey(dir)];
	}
	return JSON.stringify({ answer: v, files });
}

export function fixtures() {
	return { route: answer("/r"), "route-long": answer("/private/var/tmp/roundhouse-tern-501/12860-sPCAQ2/projects") };
}
