// The tower answers test/luau/cases-board.luau draws: real towerView output (src/tower-view.js) for beta's issues, read as
// roundhouse tower reads them (issueTree over kata's open and closed lists and next --queue's answer, src/next.js queue).
import { BOARD } from "../../src/core.js";
import { issueTree, towerView } from "../../src/tower-view.js";
import { queue } from "../../src/next.js";

const NOW = 1_800_000_000_000, HOUR = 3_600_000;
const iso = (agoMs) => new Date(NOW - agoMs).toISOString();
const status = { running: true, slots: 2, main: { status: "ok" }, pending: [], recent: [], active: [] };

// A kata issue as `kata list --json` gives it; n orders creation.
const issue = (n, id, title, work, { parent, priority = 2, kids = [0, 0], blockedBy, closedAgo, attention, owner = null, labels = [] } = {}) => ({
	short_id: id, title, status: closedAgo === undefined ? "open" : "closed", priority, owner, labels: labels.map((label) => ({ label })),
	created_at: iso((40 - n) * HOUR), updated_at: iso((20 - n) * HOUR), child_counts: { open: kids[0], total: kids[1] },
	metadata: { "intake.done": "done", ...(work ? { "work.status": work } : {}), ...(attention ? { "work.attention": attention.state, "work.attention_msg": attention.msg } : {}) },
	...(parent ? { parent: { short_id: parent, status: "open" } } : {}),
	...(blockedBy ? { blocked_by: [{ short_id: blockedBy, status: "open" }] } : {}),
	...(closedAgo !== undefined ? { closed_at: iso(closedAgo), closed_reason: "done" } : {}),
});

// beta: one open issue in each status, the Ready one with an acceptance child (labelled acceptance, no card) and a closed
// one (closed long ago: kata counts it, the list doesn't hold it), the Rejected one waiting on you, the Blocked one
// blocked by the Triage one, one with no status (no card); Shipped closed 2 h ago (Done).
const tri = issue(1, "tri", "Sort the inbox", "triage");
const rdy = issue(2, "rdy", "Parse the config", "ready", { kids: [1, 2] });
const acc = issue(3, "acc", "Config errors name the key", "ready", { parent: "rdy", labels: ["acceptance"] });
const bld = issue(4, "bld", "Build the lexer", "building", { owner: "generator", priority: 1 });
const rev = issue(5, "rev", "Review the docs", "review");
const rvw = issue(6, "rvw", "Check the parser", "reviewing", { owner: "evaluator" });
const rej = issue(7, "rej", "Rename the flags", "rejected", { attention: { state: "needs-human", msg: "which name?" } });
const app = issue(8, "app", "Ship the theme", "approved");
const blk = issue(9, "blk", "Wire the plugin", "blocked", { blockedBy: "tri" });
const nos = issue(10, "nos", "No status yet", null);
const done = issue(11, "done", "Shipped", "approved", { closedAgo: 2 * HOUR });

const read = (open, closed = [done], doneDays) => {
	const ready = open.filter((i) => !i.blocked_by && i.child_counts.open === 0);
	const q = queue(ready, open, { today: iso(0).slice(0, 10) });
	return issueTree(open, closed, q, NOW, doneDays);
};
// board: the project's board config as the tower reads it from .roundhouse.json (core loadConfig's board), none for the default.
const beta = (open, board, closed) => JSON.stringify(towerView([{ dir: "/r/beta", name: "beta", listed: true, last: null, error: null, waiting: [], feed: [], status, issues: read(open, closed, board?.doneDays), issuesError: null, ...(board ? { board: { ...BOARD, ...board } } : {}) }], NOW));

// Shipped long before: past the default 3 days, inside 7.
const old = issue(12, "old", "Shipped last week", "approved", { closedAgo: 5 * 24 * HOUR });

export function fixtures() {
	const all = [tri, rdy, acc, bld, rev, rvw, rej, app, blk, nos];
	const three = [
		{ title: "Todo", statuses: ["triage", "ready"] },
		{ title: "In progress", statuses: ["building", "review", "reviewing", "rejected", "approved"] },
		{ title: "Blocked", statuses: ["blocked"] },
	];
	return {
		"board-each": beta(all),
		// the next answer: Build the lexer handed off, now in review
		"board-moved": beta(all.map((i) => (i === bld ? { ...bld, metadata: { ...bld.metadata, "work.status": "review" } } : i))),
		"board-three": beta(all, { columns: three }),
		"board-hidden": beta(all, { columns: three.slice(0, 2) }),
		"board-no-done": beta(all, { doneDays: 0 }, [done, old]),
		"board-seven": beta(all, { doneDays: 7 }, [done, old]),
		"board-default-window": beta(all, undefined, [done, old]),
	};
}
