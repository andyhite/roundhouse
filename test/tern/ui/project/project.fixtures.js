// The tower answers the Project block's cases draw (test/tern/ui/project/project.cases.luau, and the window's Open Project
// Beside in test/tern/window/project-beside.cases.luau), each real towerView output:
//   proj:        /r/kite, its loop stopped, a worktree at /r/kite/.worktrees/k2: e1 (an epic) over k1 and k2, k3 alone, x1
//                closed a day ago; /r/kite-2 (a similar name), its loop running, its own k1 (the same id, another issue)
//   proj-moved:  the same a minute later: kite's k2 updated (its row changed, so the model did)
//   proj-one:    kite alone: kite-2 is no longer listed
//   proj-shared: kite, and /r/kite/.worktrees/k2 listed as a project of its own (fork): a folder under that worktree is
//                in both at the same depth
import { issueTree } from "../../../../src/tower/issues.js";
import { towerView } from "../../../../src/tower/tower-view.js";

const NOW = 1_800_000_000_000, MIN = 60_000, DAY = 86_400_000;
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
const kite2 = { dir: "/r/kite-2", name: "kite-2", listed: true, last: null, error: null, waiting: [], feed: [],
	status: { running: true, slots: 2, main: { status: "ok" }, pending: [], recent: [], active: [] },
	issues: issueTree([issue("kite-2", "k1", "Kite-2's own first issue", "ready")], [], { ready: [{ id: "k1" }], notReady: [] }, NOW, 3) };
const fork = { dir: "/r/kite/.worktrees/k2", name: "fork", listed: true, last: null, error: null, waiting: [], feed: [], status: stopped,
	issues: issueTree([], [], { ready: [], notReady: [] }, NOW, 3) };

const answer = (repos) => JSON.stringify(towerView(repos, NOW, {}, {}));

export function fixtures() {
	return {
		proj: answer([kite(), kite2]),
		"proj-moved": answer([kite({ moved: true }), kite2]),
		"proj-one": answer([kite()]),
		"proj-shared": answer([kite(), fork]),
	};
}
