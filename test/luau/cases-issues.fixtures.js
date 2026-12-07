// The tower answers test/luau/cases-issues.luau draws: real towerView output (src/tower-view.js) for alpha's issues, read as
// roundhouse tower reads them (issueTree over kata's open and closed lists and next --queue's answer, src/next.js queue).
import { main as issueMain } from "../../src/issue.js";
import { issueTree, towerView } from "../../src/tower-view.js";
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
// Orphan (ready) whose parent Old epic closed 30 days ago, past doneDays: Old epic is its context row
const old = issue(10, "old", "Old epic", { closedAgo: 30 * 24 * HOUR, kids: [1, 1] });
const orph = issue(11, "orph", "Orphan", { parent: "old", priority: 1 });

// What roundhouse tower reads: kata ready (the unblocked issues without open children), kata list's open and closed
// issues, and --queue's answer from them (next.js queue: what `roundhouse next --queue` prints).
const read = (open, closed = [kid2]) => {
	const ready = open.filter((i) => !i.blocked_by && i.child_counts.open === 0);
	const q = queue(ready, open, { today: iso(0).slice(0, 10) });
	return { q, issues: issueTree(open, closed, q, NOW) };
};
const alpha = (over) => ({ dir: "/r/alpha", name: "alpha", listed: true, last: null, error: null, waiting: [], feed: [], status, ...over });
const view = (repo) => JSON.stringify(towerView([repo], NOW));

// `roundhouse issue <id> --json`'s answer (src/issue.js, run in-process on kata show answers as kata gives them):
// Child one with its parent, its child, a blocker, a body holding a shell code block and two comments, `more` after them.
async function detail(id, more = []) {
	const ref = (x) => ({ short_id: x, status: "open" });
	const shown = {
		kid1: { issue: { ...kid1, body: "Split it.\n\n```sh\nrm -rf build\n```", owner: "generator", metadata: { ...kid1.metadata, "work.attention": "needs-human", "work.attention_msg": "which lexer?" } },
			labels: [{ label: "bug" }, { label: "enhancement" }, { label: "acceptance" }], children: [gk], links: [{ type: "blocks", from: ref("top"), to: ref("kid1") }],
			comments: [{ author: "evaluator", created_at: "2026-01-02T10:00:00Z", body: "Sent back: **tests** missing." }, { author: "generator", created_at: "2026-01-01T09:30:00Z", body: "Plan: split the lexer." }, ...more] },
		gk: { issue: { ...gk, body: "Name them." }, children: [], links: [], comments: [] },
		kid2: { issue: { ...kid2, body: "Shipped." }, labels: [{ label: "bug" }, { label: "source" }], children: [], links: [], comments: [] },
		par: { issue: par }, top: { issue: top },
	};
	// kata docbank attachments ls: Child one has two files (kata's order: a screenshot, then a note), the others none
	const files = { kid1: { "01A": { name: "shot.png", media_type: "image/png", size: 2048 }, "01B": { name: "notes.txt", media_type: "text/plain", size: 12 } } };
	const out = [];
	await issueMain({ argv: ["issue", id, "--json"], run: async (cmd) => ({ code: 0, out: JSON.stringify(cmd[1] === "docbank" ? { attachments: files[cmd[4]] ?? {} } : shown[cmd[2]]), err: "" }), stdout: (s) => out.push(s), stderr: () => {} });
	return out.join("");
}

export async function fixtures() {
	const all = [par, kid1, gk, top, blk, epic, rev, low], first = read(all);
	return {
		"issues-tree": view(alpha({ issues: first.issues, issuesError: null })),
		// next --queue's picks for it, in order: what the Queue sort lists
		"issues-picks": JSON.stringify(first.q.ready.map((p) => p.id)),
		// the next answer, Low task gone (closed long ago, out of the list)
		"issues-tree-nolow": view(alpha({ issues: read(all.filter((i) => i !== low)).issues, issuesError: null })),
		// the next answer, Top task gone: every row after it moves up one
		"issues-tree-notop": view(alpha({ issues: read(all.filter((i) => i !== top)).issues, issuesError: null })),
		// open issues the loop would pick none of: Grandchild waits on you, its ancestors have it open under them
		"issues-nopicks": view(alpha({ issues: read([par, kid1, gk]).issues, issuesError: null })),
		// the next answer, Child one updated since (a comment on it), nothing else changed
		"issues-tree-touched": view(alpha({ issues: read(all.map((i) => (i === kid1 ? { ...kid1, updated_at: iso(-HOUR) } : i))).issues, issuesError: null })),
		"issues-empty": view(alpha({ issues: [], issuesError: null })),
		// Orphan added, its parent Old epic closed 30 days ago: a context row above it
		"issues-context": view(alpha({ issues: read([...all, orph], [kid2, old]).issues, issuesError: null })),
		"issues-error": view(alpha({ issues: null, issuesError: "kata: can't reach the kata daemon" })),
		"issue-kid1": await detail("kid1"),
		"issue-gk": await detail("gk"),
		"issue-kid2": await detail("kid2"),
		// after the user's comment "Looks good" was posted on it
		"issue-kid1-posted": await detail("kid1", [{ author: "andy", created_at: "2026-01-03T10:00:00Z", body: "Looks good" }]),
	};
}
