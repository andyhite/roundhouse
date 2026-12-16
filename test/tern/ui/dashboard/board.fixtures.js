// The tower answers the dashboard block's Board cases draw, each computed by towerView (the watcher's whole answer):
//   brd:       /r/alpha running with its own board.columns: Inbox (triage), Ready (ready), Doing (building, review) and
//              Stuck (rejected, none), doneDays 3. Its issues: p1 (P1, ready) holding c1 (building, its session r1 on tab 7,
//              an evidence folder) and acceptance child a1 (no card); c2 (ready, the loop's first pick); u1 (triage, the
//              second pick); b1 (ready, blocked by c2); w1 (review, waiting on a person); h1 and h2 (approved: in no
//              column, hidden); x1 closed a day ago (Done)
//   brd-moved: the same a minute later: c1 moved to review (still Doing), c2 to building (Doing now), x1 gone past nothing
//   brd-wide:  alpha with the default board (every status a column) and 12 more columns of their own statuses, 40 cards
//   brd-none:  alpha with doneDays 0 (no Done column) and no issues at all
//   brd-cut:   alpha with 600 ready issues: past ISSUE_ROWS, so Ready's cards are cut and its count says so
import { BOARD } from "../../../../src/config/load.js";
import { issueTree } from "../../../../src/tower/issues.js";
import { towerView } from "../../../../src/tower/tower-view.js";

const NOW = 1_800_000_000_000, MIN = 60_000, DAY = 86_400_000;
const iso = (ago) => new Date(NOW - ago).toISOString();
const ref = (id) => ({ short_id: id, project: "alpha", qualified_id: `alpha#${id}`, status: "open" });
const issue = (id, title, work, extra = {}) => ({ short_id: id, qualified_id: `alpha#${id}`, project: "alpha", title, status: "open", priority: 2, labels: [], created_at: iso(5 * DAY),
	updated_at: iso(2 * 60 * MIN), child_counts: { open: 0, total: 0 }, ...extra, metadata: { ...(work ? { "work.status": work } : {}), ...(extra.metadata ?? {}) } });
const run = { runId: "r1", id: "c1", role: "generator", title: "Port the rows", state: "running", start: NOW - 12 * MIN, tab: "7" };
const COLUMNS = [
	{ title: "Inbox", statuses: ["triage"] },
	{ title: "Ready", statuses: ["ready"] },
	{ title: "Doing", statuses: ["building", "review"] },
	{ title: "Stuck", statuses: ["rejected"] },
];

function alpha({ moved = false, board = { columns: COLUMNS, doneDays: 3 } } = {}) {
	const open = [
		issue("p1", "Rebuild the tree", "ready", { priority: 1, child_counts: { open: 2, total: 2 } }),
		issue("c1", "Port the rows", moved ? "review" : "building", { owner: "generator", parent: ref("p1") }),
		issue("a1", "The sheet keeps drafts", "ready", { parent: ref("p1"), labels: [{ label: "acceptance" }] }),
		issue("c2", "Port the sheet", moved ? "building" : "ready"),
		issue("u1", "Triage me", "triage", { priority: 3 }),
		issue("b1", "Blocked work", "ready", { blocked_by: [{ short_id: "c2", status: "open" }] }),
		issue("w1", "Waits on you", "review", { metadata: { "work.attention": "needs-human", "work.attention_msg": "Pick a name" } }),
		issue("h1", "Approved one", "approved"),
		issue("h2", "Approved two", "approved"),
	];
	const closed = [
		issue("x1", "Old work", null, { status: "closed", closed_at: iso(DAY), closed_reason: "done", metadata: { "work.status": "approved" } }),
		issue("x5", "Shipped last week", null, { status: "closed", closed_at: iso(5 * DAY), closed_reason: "done", metadata: { "work.status": "approved" } }),
	];
	const queue = { ready: moved ? [{ id: "u1" }] : [{ id: "c2" }, { id: "u1" }], notReady: [] };
	return { dir: "/r/alpha", name: "alpha", listed: true, last: null, error: null, waiting: [], feed: [], evidence: ["c1"], board, open, closed, queue,
		status: { running: true, slots: 2, main: { status: "ok" }, pending: [], recent: [], active: [run] }, issues: issueTree(open, closed, queue, NOW, board.doneDays) };
}

function wide() {
	const extra = Array.from({ length: 12 }, (_, n) => `stage${n}`);
	const board = { columns: [...BOARD.columns, ...extra.map((s) => ({ title: `Stage ${s.slice(5)}`, statuses: [s] }))], doneDays: 3 };
	const open = Array.from({ length: 40 }, (_, n) => issue(`k${n}`, `Card ${n}`, n < 4 ? "triage" : extra[n % 12]));
	return { ...alpha({ board }), issues: issueTree(open, [], { ready: [], notReady: [] }, NOW, 3) };
}

function cut() {
	const open = Array.from({ length: 600 }, (_, n) => issue(`r${n}`, `Ünïcödé 🚀 ${"ready work ".repeat(14)}${n}`, "ready"));
	return { ...alpha(), issues: issueTree(open, [], { ready: [], notReady: [] }, NOW, 3) };
}

const answer = (repos) => JSON.stringify(towerView(repos, NOW, { 7: "working" }, {}));

export function fixtures() {
	return {
		brd: answer([alpha()]),
		"brd-moved": answer([alpha({ moved: true })]),
		"brd-wide": answer([wide()]),
		"brd-none": answer([{ ...alpha({ board: { columns: COLUMNS, doneDays: 0 } }), issues: [] }]),
		"brd-seven": answer([alpha({ board: { columns: COLUMNS, doneDays: 7 } })]),
		"brd-nodone": answer([alpha({ board: { columns: COLUMNS, doneDays: 0 } })]),
		"brd-default": answer([(() => { const r = alpha(); delete r.board; r.issues = issueTree(r.open, r.closed, r.queue, NOW); return r; })()]),
		"brd-cut": answer([cut()]),
	};
}
