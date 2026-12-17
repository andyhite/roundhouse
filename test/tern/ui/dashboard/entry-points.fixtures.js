// The tower answers the dashboard's entry-point and restore cases draw (entry-points.cases.luau, restore.cases.luau), each the
// whole answer as the watcher prints it, computed by towerView:
//   route:       /r/alpha running 2 slots, a worktree /r/alpha/.worktrees/c1, r1 (c1, tab 7) working, its issues p1
//                holding c1 and u1 ready; /r/beta stopped, q1 asking which name (a question on you)
//   route-long:  the same in folders as deep as a temp folder's (/private/var/tmp/roundhouse-tern-501/…)
//   route-dup:   the same, beta also holding an issue u1 of its own ("Weigh the beta keys"), ready
//   route-moved: route-dup with beta moved above alpha in the list
import { issueTree } from "../../../../src/tower/issues.ts";
import { towerView } from "../../../../src/tower/tower-view.ts";

const NOW = 1_800_000_000_000, MIN = 60_000, DAY = 86_400_000;
const iso = (ago) => new Date(NOW - ago).toISOString();
const ref = (id) => ({ short_id: id, project: "alpha", qualified_id: `alpha#${id}`, status: "open" });
const issue = (id, title, work, extra = {}, project = "alpha") => ({ short_id: id, qualified_id: `${project}#${id}`, project, title, status: "open", priority: 2, labels: [], created_at: iso(5 * DAY),
	updated_at: iso(2 * 60 * MIN), child_counts: { open: 0, total: 0 }, metadata: work ? { "work.status": work } : {}, ...extra });
const run = { runId: "r1", id: "c1", role: "generator", title: "Port the rows", state: "running", start: NOW - 12 * MIN, tab: "7" };

function answer(root, { dup = false, moved = false } = {}) {
	const A = `${root}/alpha`, B = `${root}/beta`;
	const alpha = { dir: A, dirs: [A, `${A}/.worktrees/c1`], name: "alpha", listed: true, last: null, error: null, waiting: [], feed: [],
		status: { running: true, pid: 4242, session: "rh-alpha", slots: 2, main: { status: "ok" }, pending: [], recent: [], active: [run] },
		issues: issueTree([issue("p1", "Rebuild the tree", "ready", { child_counts: { open: 1, total: 1 } }), issue("c1", "Port the rows", "building", { owner: "generator", parent: ref("p1") }),
			issue("u1", "Untangle the keys", "ready")], [], { ready: [{ id: "u1" }], notReady: [] }, NOW, 3) };
	const beta = { dir: B, name: "beta", listed: true, last: null, error: null, feed: [],
		issues: dup ? issueTree([issue("u1", "Weigh the beta keys", "ready", {}, "beta")], [], { ready: [{ id: "u1" }], notReady: [] }, NOW, 3) : [],
		waiting: [{ id: "q1", title: "Name the parser", question: { author: "evaluator", at: iso(5 * MIN), body: "Which name for the parser?" } }],
		status: { running: false, slots: null, main: {}, pending: [], active: [], recent: [] } };
	return JSON.stringify(towerView(moved ? [beta, alpha] : [alpha, beta], NOW, { 7: "working" }, {}));
}

export function fixtures() {
	return { route: answer("/r"), "route-long": answer("/private/var/tmp/roundhouse-tern-501/12860-sPCAQ2/projects"),
		"route-dup": answer("/r", { dup: true }), "route-moved": answer("/r", { dup: true, moved: true }) };
}
