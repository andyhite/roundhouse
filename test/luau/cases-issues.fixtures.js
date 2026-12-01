// The tower answers test/luau/cases-issues.luau draws: real towerView output (src/core.js) for alpha's issues, read as
// roundhouse tower reads them (issueTree over kata's open and closed lists and next --queue's answer, src/next.js queue).
import { issueTree, towerView } from "../../src/core.js";
import { queue } from "../../src/next.js";

const NOW = 1_800_000_000_000, HOUR = 3_600_000;
const iso = (agoMs) => new Date(NOW - agoMs).toISOString();
const status = { running: true, slots: 2, main: { status: "ok" }, pending: [], recent: [], active: [] };

// A kata issue as `kata list --json` gives it; n orders creation (and updates, newest last).
const issue = (n, id, title, { parent, priority = null, work = "ready", kids = [0, 0], blockedBy, closedAgo, attention } = {}) => ({
	short_id: id, title, status: closedAgo === undefined ? "open" : "closed", priority, owner: null, labels: [],
	created_at: iso((20 - n) * HOUR), updated_at: iso((10 - (n % 10)) * HOUR), child_counts: { open: kids[0], total: kids[1] },
	metadata: { "intake.done": "done", "work.status": work, ...(attention ? { "work.attention": attention } : {}) },
	...(parent ? { parent: { short_id: parent, status: "open" } } : {}),
	...(blockedBy ? { blocked_by: [{ short_id: blockedBy, status: "open" }] } : {}),
	...(closedAgo !== undefined ? { closed_at: iso(closedAgo), closed_reason: "done" } : {}),
});

// alpha: Parent work (P2) with Child one (P1, ready) and Child two (closed 6 h ago), Child one's Grandchild (waits on
// you); Top task (P0), Blocked work (P1, blocked by top), Epic (P3) with Review me (P2, in review), Low task (P3).
const par = issue(1, "par", "Parent work", { priority: 2, work: "triage", kids: [1, 2] });
const kid1 = issue(2, "kid1", "Child one", { parent: "par", priority: 1, kids: [1, 1] });
const kid2 = issue(3, "kid2", "Child two", { parent: "par", closedAgo: 6 * HOUR });
const gk = issue(4, "gk", "Grandchild", { parent: "kid1", priority: 2, work: "blocked", attention: "needs-human" });
const top = issue(5, "top", "Top task", { priority: 0 });
const blk = issue(6, "blk", "Blocked work", { priority: 1, blockedBy: "top" });
const epic = issue(7, "epic", "Epic", { priority: 3, work: "triage", kids: [1, 1] });
const rev = issue(8, "rev", "Review me", { parent: "epic", priority: 2, work: "review" });
const low = issue(9, "low", "Low task", { priority: 3 });

// What roundhouse tower reads: kata ready (the unblocked issues without open children), kata list's open and closed
// issues, and --queue's answer from them (next.js queue: what `roundhouse next --queue` prints).
const read = (open) => {
	const ready = open.filter((i) => !i.blocked_by && i.child_counts.open === 0);
	const q = queue(ready, open, { today: iso(0).slice(0, 10) });
	return { q, issues: issueTree(open, [kid2], q, NOW) };
};
const alpha = (over) => ({ dir: "/r/alpha", name: "alpha", listed: true, last: null, error: null, waiting: [], feed: [], status, ...over });
const view = (repo) => JSON.stringify(towerView([repo], NOW));

export function fixtures() {
	const all = [par, kid1, gk, top, blk, epic, rev, low], first = read(all);
	return {
		"issues-tree": view(alpha({ issues: first.issues, issuesError: null })),
		// next --queue's picks for it, in order: what the Queue sort numbers
		"issues-picks": JSON.stringify(first.q.ready.map((p) => p.id)),
		// the next answer, Low task gone (closed long ago, out of the list)
		"issues-tree-nolow": view(alpha({ issues: read(all.filter((i) => i !== low)).issues, issuesError: null })),
		"issues-empty": view(alpha({ issues: [], issuesError: null })),
		"issues-error": view(alpha({ issues: null, issuesError: "kata: can't reach the kata daemon" })),
	};
}
