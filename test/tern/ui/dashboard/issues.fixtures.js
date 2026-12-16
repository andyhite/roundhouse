// The tower answers the dashboard block's Issues cases draw, each computed by towerView (the watcher's whole answer):
//   iss:         /r/alpha running, its issues: p1 (P1, ready) holding c1 (building, its session r1 on tab 7, an evidence
//                folder) over g1 (held: blocked by c2), c2 (ready, the loop's first pick) and acceptance child a1; u1 (a long
//                Ünïcödé title, triage, the second pick); b1 (blocked by c2); x1 closed a day ago (done); /r/beta: none
//   iss-moved:   the same a minute later: c2 closed past the window (gone from the list), c1 updated since
//   iss-big:     alpha with 600 issues, 40 parents of 14 children each, long many-byte titles: past ISSUE_ROWS
//   iss-empty:   alpha with no issues at all
//   iss-nopicks: alpha with open issues and nothing the loop would pick
//   iss-context: orph (ready) whose parent old closed 30 days ago, past doneDays: old is its muted context row
// and iss-limits, the bounds (towerView's ISSUE_*).
import { ISSUE_BYTES, ISSUE_ROWS, issueTree } from "../../../../src/tower/issues.js";
import { towerView } from "../../../../src/tower/tower-view.js";

const NOW = 1_800_000_000_000, MIN = 60_000, DAY = 86_400_000;
const iso = (ago) => new Date(NOW - ago).toISOString();
const ref = (id) => ({ short_id: id, project: "alpha", qualified_id: `alpha#${id}`, status: "open" });
const issue = (id, title, work, extra = {}) => ({ short_id: id, qualified_id: `alpha#${id}`, project: "alpha", title, status: "open", priority: 2, labels: [], created_at: iso(5 * DAY),
	updated_at: iso(2 * 60 * MIN), child_counts: { open: 0, total: 0 }, metadata: work ? { "work.status": work } : {}, ...extra });
const run = { runId: "r1", id: "c1", role: "generator", title: "Port the rows", state: "running", start: NOW - 12 * MIN, tab: "7" };

function alpha({ moved = false, picks = true } = {}) {
	const open = [
		issue("p1", "Rebuild the tree", "ready", { priority: 1, child_counts: { open: 3, total: 3 } }),
		issue("c1", "Port the rows", "building", { owner: "generator", parent: ref("p1"), child_counts: { open: 1, total: 1 }, ...(moved ? { updated_at: iso(MIN) } : {}) }),
		issue("g1", "Keys for the rows", "ready", { parent: ref("c1") }),
		...(moved ? [] : [issue("c2", "Port the sheet", "ready", { parent: ref("p1") })]),
		issue("a1", "The sheet keeps drafts", "ready", { parent: ref("p1"), labels: [{ label: "acceptance" }] }),
		issue("u1", `Ünïcödé 🚀 ${"wide title ".repeat(30)}`, "triage", { priority: 3 }),
		issue("b1", "Blocked work", "ready", { blocked_by: [{ short_id: "c2", status: "open" }] }),
	];
	const closed = [issue("x1", "Old work", null, { status: "closed", closed_at: iso(DAY), closed_reason: "done", metadata: { "work.status": "approved" } })];
	const queue = { ready: !picks ? [] : moved ? [{ id: "u1" }] : [{ id: "c2" }, { id: "u1" }], notReady: [{ id: "g1", why: "blocked by c2" }] };
	return { dir: "/r/alpha", name: "alpha", listed: true, last: null, error: null, waiting: [], feed: [], evidence: ["c1"],
		status: { running: true, slots: 2, main: { status: "ok" }, pending: [], recent: [], active: [run] }, issues: issueTree(open, closed, queue, NOW, 3) };
}
const beta = { dir: "/r/beta", name: "beta", listed: true, last: null, error: null, waiting: [], feed: [], issues: [], status: { running: false, slots: null, main: {}, pending: [], active: [], recent: [] } };

function big() {
	const long = (i) => `Ünïcödé 🚀 rewrite ${i} `.repeat(12);
	const open = [];
	for (let p = 0; p < 40; p++) {
		open.push(issue(`e${p}`, long(p), "ready", { child_counts: { open: 14, total: 14 } }));
		for (let c = 0; c < 14; c++) open.push(issue(`e${p}k${c}`, long(c), "ready", { parent: ref(`e${p}`) }));
	}
	return { ...alpha(), issues: issueTree(open, [], { ready: [], notReady: [] }, NOW, 3) };
}

const answer = (repos) => JSON.stringify(towerView(repos, NOW, { 7: "working" }, {}));

export function fixtures() {
	return {
		iss: answer([alpha(), beta]),
		"iss-moved": answer([alpha({ moved: true }), beta]),
		"iss-big": answer([big()]),
		"iss-empty": answer([{ ...alpha(), issues: issueTree([], [], { ready: [], notReady: [] }, NOW, 3) }]),
		"iss-nopicks": answer([alpha({ picks: false })]),
		"iss-context": answer([{ ...alpha(), issues: issueTree([issue("orph", "Orphaned child", "ready", { parent: ref("old") })], [issue("old", "Old epic", null, { status: "closed", closed_at: iso(30 * DAY), closed_reason: "done", metadata: { "work.status": "approved" } })], { ready: [], notReady: [] }, NOW, 3) }]),
		"iss-limits": JSON.stringify({ rows: ISSUE_ROWS, bytes: ISSUE_BYTES }),
	};
}
