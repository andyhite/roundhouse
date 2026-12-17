// The tower answers the Project block's cases draw (test/tern/ui/project/project.cases.luau, and the window's Open Project
// Beside in test/tern/window/project-beside.cases.luau), each real towerView output:
//   proj:        /r/kite, its loop stopped, a worktree at /r/kite/.worktrees/k2: e1 (an epic) over k1 and k2, k3 alone, x1
//                closed a day ago; /r/kite-2 (a similar name), its loop running, its own k1 (the same id, another issue)
//   proj-moved:  the same a minute later: kite's k2 updated (its row changed, so the model did)
//   proj-one:    kite alone: kite-2 is no longer listed
//   proj-shared: kite, and /r/kite/.worktrees/k2 listed as a project of its own (fork): a folder under that worktree is
//                in both at the same depth
//   proj-rich:   kite as the browser's cases read it: w142 (an epic, no status of its own) over a1 (ready, the next
//                pick), a2 (blocked by a1), a3 (implementing, with an acceptance criterion ac1) and a4 (closed: Won't
//                fix); win (an epic) over n601 (urgent, a timed-out question: needs you; a long title), lay (a nested
//                parent, urgent) over y7hp (reviewing) and qjvn (fixing after a failed check), long (a 300-character
//                title, held back) and d1 (closed: Done); k9 (backlog) and k10 (ready, urgent) with no parent
//   proj-rich-moved: the same a minute later, y7hp updated
//   proj-rich-times: proj-rich with a3's session of no known start, and kite-2's loop running a session on its own k10
//                (kite's k10 is another issue, still kite's second pick)
//   proj-empty:  kite with no issues at all
import { issueTree } from "../../../../src/tower/issues.ts";
import { towerView } from "../../../../src/tower/tower-view.ts";

export const NOW = 1_800_000_000_000;
const MIN = 60_000, DAY = 86_400_000;
const iso = (ago) => new Date(NOW - ago).toISOString();
const issue = (project, id, title, work, extra = {}) => ({ short_id: id, qualified_id: `${project}#${id}`, project, title, status: "open", priority: 2, labels: [],
	created_at: iso(5 * DAY), updated_at: iso(2 * 60 * MIN), child_counts: { open: 0, total: 0 }, metadata: work ? { "work.status": work } : {}, ...extra });
const ref = (project, id) => ({ short_id: id, project, qualified_id: `${project}#${id}`, status: "open" });
const stopped = { running: false, slots: null, main: {}, pending: [], active: [], recent: [] };

function kite({ moved = false } = {}) {
	const open = [
		issue("kite", "e1", "Restore windows after a crash", "ready", { priority: 1, child_counts: { open: 2, total: 2 } }),
		issue("kite", "k1", "Reopen each window exactly once", "ready", { parent: ref("kite", "e1") }),
		issue("kite", "k2", "Keep split positions", "review", { parent: ref("kite", "e1"), ...(moved ? { updated_at: iso(MIN) } : {}) }),
		issue("kite", "k3", "Publish the Homebrew formula", "triage", { priority: 3 }),
	];
	const closed = [issue("kite", "x1", "Old work", null, { status: "closed", closed_at: iso(DAY), closed_reason: "done", metadata: { "work.status": "approved" } })];
	return { dir: "/r/kite", dirs: ["/r/kite", "/r/kite/.worktrees/k2"], name: "kite", listed: true, last: null, error: null, waiting: [], feed: [], status: stopped,
		issues: issueTree(open, closed, { ready: [], notReady: [] }, NOW, 3) };
}
export const kite2 = { dir: "/r/kite-2", name: "kite-2", listed: true, last: null, error: null, waiting: [], feed: [],
	status: { running: true, slots: 2, main: { status: "ok" }, pending: [], recent: [], active: [] },
	issues: issueTree([issue("kite-2", "k1", "Kite-2's own first issue", "ready")], [], { ready: [{ id: "k1" }], notReady: [] }, NOW, 3) };
const fork = { dir: "/r/kite/.worktrees/k2", name: "fork", listed: true, last: null, error: null, waiting: [], feed: [], status: stopped,
	issues: issueTree([], [], { ready: [], notReady: [] }, NOW, 3) };

// a title of exactly 300 characters
export const TITLE300 = "Retain split ratios across display changes, ".repeat(7).slice(0, 300);
export function rich({ moved = false } = {}) {
	const k = (id, title, work, extra = {}) => issue("kite", id, title, work, extra);
	const under = (id) => ({ parent: ref("kite", id) });
	const meta = (m) => ({ metadata: m });
	const open = [
		k("w142", "WEB-142 · Account recovery", null, { priority: 1, child_counts: { open: 3, total: 4 }, metadata: {} }),
		k("a1", "Create single-use recovery tokens", "ready", under("w142")),
		k("a2", "Build the recovery form", "ready", { ...under("w142"), blocked_by: [ref("kite", "a1")] }),
		k("a3", "Send recovery email", "building", { ...under("w142"), owner: "generator", child_counts: { open: 1, total: 1 } }),
		k("ac1", "The email links to a single-use page", null, { ...under("a3"), labels: ["acceptance"], metadata: {} }),
		k("win", "Window restoration", "ready", { priority: 1, child_counts: { open: 4, total: 5 } }),
		k("n601", "Restore windows after a crash without reopening the last active window twice", null, { ...under("win"), priority: 0,
			...meta({ "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human", "work.attention_msg": "Which window wins?", "work.status_reason": "question" }) }),
		k("lay", "Session layout", "ready", { ...under("win"), priority: 0, child_counts: { open: 2, total: 2 } }),
		k("y7hp", "Preserve split positions", "reviewing", { ...under("lay"), owner: "evaluator", ...(moved ? { updated_at: iso(MIN) } : {}) }),
		k("qjvn", "Restore the selected tab", null, { ...under("lay"), owner: "generator",
			...meta({ "work.status": "building", "work.status_before": "rejected", "work.status_reason": "verification" }) }),
		k("long", TITLE300, "ready", { ...under("win"), priority: 3 }),
		k("k9", "Refresh the troubleshooting guide", "triage", { priority: 3 }),
		k("k10", "Check launch performance", "ready", { priority: 0 }),
	];
	const closed = [
		k("a4", "Drop SMS recovery", null, { ...under("w142"), status: "closed", closed_at: iso(DAY), closed_reason: "wontfix", metadata: {} }),
		k("d1", "Reopen each window exactly once", null, { ...under("win"), status: "closed", closed_at: iso(DAY), closed_reason: "done", metadata: { "work.status": "approved" } }),
	];
	const queue = { ready: [{ id: "a1" }, { id: "k10" }], notReady: [{ id: "long", why: "shares files with Preserve split positions" }] };
	const run = (runId, id, role, tab) => ({ runId, id, role, title: id, state: "running", start: NOW - 4 * MIN, tab });
	return { dir: "/r/kite", dirs: ["/r/kite"], name: "kite", listed: true, last: null, error: null, waiting: [], feed: [],
		status: { running: true, slots: 3, main: { status: "ok" }, pending: [], recent: [], active: [run("r1", "a3", "generator", "7"), run("r2", "y7hp", "evaluator", "8"), run("r3", "qjvn", "generator", "9")] },
		issues: issueTree(open, closed, queue, NOW, 3) };
}
// a3's session with no start the loop recorded; kite-2 running its own k10, the same id as kite's next-but-one pick
function richTimes() {
	const r = rich();
	return { ...r, status: { ...r.status, active: r.status.active.map(({ start, ...x }) => (x.id === "a3" ? x : { ...x, start })) } };
}
const kite2Busy = { ...kite2, status: { ...kite2.status, active: [{ runId: "r9", id: "k10", role: "generator", title: "k10", state: "running", start: NOW - 9 * MIN, tab: "10" }] } };

const answer = (repos) => JSON.stringify(towerView(repos, NOW, { 7: "working", 8: "working", 9: "working" }, {}));

export function fixtures() {
	return {
		proj: answer([kite(), kite2]),
		"proj-moved": answer([kite({ moved: true }), kite2]),
		"proj-one": answer([kite()]),
		"proj-shared": answer([kite(), fork]),
		"proj-rich": answer([rich(), kite2]),
		"proj-rich-moved": answer([rich({ moved: true }), kite2]),
		"proj-rich-times": answer([richTimes(), kite2Busy]),
		"proj-empty": answer([{ ...fork, dir: "/r/kite", dirs: ["/r/kite"], name: "kite" }, kite2]),
	};
}
