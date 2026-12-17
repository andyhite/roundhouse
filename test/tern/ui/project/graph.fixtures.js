// The tower answers the Graph's cases draw (test/tern/ui/project/graph.cases.luau), each real towerView output:
//   graph:       /r/ballast, its loop running three sessions, shaped like the Graph study (test/support/graph-fixture.js),
//                and /r/ballast-2 (a similar name) with its own win (the same id, another issue)
//   graph-moved: the same a minute later: split back to implementing, every priority changed (a progress refresh)
//   graph-big:   /r/ballast with 160 generated issues under 8 epics and links within and across them
import { issueTree } from "../../../../src/tower/issues.ts";
import { towerView } from "../../../../src/tower/tower-view.ts";
import { ballastIssues, ballastRepo, NOW } from "../../../support/graph-fixture.js";

const other = { dir: "/r/ballast-2", dirs: ["/r/ballast-2"], name: "ballast-2", listed: true, last: null, error: null, waiting: [], feed: [],
	status: { running: false, slots: null, main: {}, pending: [], active: [], recent: [] },
	issues: issueTree([{ short_id: "win", qualified_id: "ballast-2#win", project: "ballast-2", title: "Ballast-2's own window issue", status: "open", priority: 2, labels: [],
		created_at: new Date(NOW - 86_400_000).toISOString(), child_counts: { open: 0, total: 0 }, metadata: { "work.status": "ready" } }], [], { ready: [], notReady: [] }, NOW, 3) };

function big() {
	const repo = ballastRepo(issueTree);
	const open = [];
	let seed = 11;
	const rand = (n) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
	for (let e = 0; e < 8; e++) {
		open.push({ short_id: `e${e}`, qualified_id: `ballast#e${e}`, project: "ballast", title: `Epic ${e}`, status: "open", priority: 2, labels: [],
			created_at: new Date(NOW - (200 - e) * 60_000).toISOString(), child_counts: { open: 19, total: 19 }, metadata: {} });
	}
	for (let n = 0; n < 152; n++) {
		const e = n % 8, b = n > 8 && rand(2) === 0 ? `g${rand(n)}` : null;
		open.push({ short_id: `g${n}`, qualified_id: `ballast#g${n}`, project: "ballast", title: `Generated issue ${n} of epic ${e}`, status: "open", priority: 2, labels: [],
			created_at: new Date(NOW - (150 - n) * 60_000).toISOString(), child_counts: { open: 0, total: 0 }, metadata: { "work.status": "ready" },
			parent: { short_id: `e${e}`, project: "ballast", qualified_id: `ballast#e${e}`, status: "open" },
			...(b ? { blocked_by: [{ short_id: b, project: "ballast", qualified_id: `ballast#${b}`, status: "open" }] } : {}) });
	}
	return { ...repo, status: { ...repo.status, active: [] }, issues: issueTree(open, [], { ready: [], notReady: [] }, NOW, 3) };
}

const answer = (repos) => JSON.stringify(towerView(repos, NOW, { 7: "working", 8: "working", 9: "working" }, {}));

export function fixtures() {
	const moved = ballastIssues({ progress: true });
	for (const i of moved.open) i.priority = i.priority === 0 ? 3 : 0;
	const repo = ballastRepo(issueTree);
	return {
		graph: answer([repo, other]),
		"graph-moved": answer([{ ...repo, issues: issueTree(moved.open, moved.closed, moved.queue, NOW, 3) }, other]),
		"graph-big": answer([big(), other]),
	};
}
