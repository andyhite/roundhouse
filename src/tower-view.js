// The control tower's view: what `roundhouse tower` prints (towerView) and the pieces it draws it from: the issue tree and
// board, the session, inbox and feed rows, the charts, the toasts and the key hints. Pure: it reads the repos' status answers
// handed to it and touches no file, process or clock of its own. src/tower.js is its one runtime caller.
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { basename, dirname, relative } from "node:path";
import { ago, BOARD, dur, homePath, homeText, inLine, landedOf, LIFE_AT, LIFECYCLE, MAIN_CHECK, median, mins, modelShown, outcomeOf, parseHandoff, PUSH_RETRY, repoPrefix, reportedText, retry, STATUSES, stepLook, tally, usage, usageLimitOf, usd, verifyHeld, verifyTime } from "./core.js";
import { diagnosticReport } from "./diagnostic.js";
import { patchSections } from "./patch.js";

const OUTCOME_TONE = { closed: "success", approved: "success", "needs-human": "warning", "sent back": "warning", "to review": "info", interrupted: "info", blocked: "error", failed: "error", "tab closed": "error" };
// A finished session's row badge: a handed-off one reads as done like a landed one, the rest as OUTCOME_TONE.
const BADGE_TONE = { ...OUTCOME_TONE, "to review": "success" };
// A landed record's push outcome (status --json's publish.push; roundhouse merge's published/<sha>.json),
// as the block and notices name it (13 characters at most: the dock's commit column). unknown: no record (legacy, or
// published some other way). already: the merge was a no-op, main already had it (whatever carried it there pushed
// it, or will).
const PUSH = { pushed: ["pushed", "success"], failed: ["push failed", "error"], disabled: ["push disabled", "muted"], already: ["already there", "muted"], unknown: ["push unknown", "warning"] };
const pushOf = (p) => PUSH[p?.push] ?? PUSH.unknown;
// Recent keeps the latest DOCK finished sessions and shows DOCK_PAGE at a time, Feed FEED_PAGE entries more at a time;
// a loop's alerts toast from its latest ALERTS feed entries.
const DOCK = 100, DOCK_PAGE = 20, FEED_PAGE = 50, ALERTS = 20, CHECK_WARNING = 15 * 60_000;
// rows cut into pages of size, one empty page for none
const paged = (rows, size) => Array.from({ length: Math.max(1, Math.ceil(rows.length / size)) }, (_, i) => rows.slice(i * size, (i + 1) * size));
// One issue's history for the selected row's card, from its log records in its own repo (status --json's
// issues[id], oldest first) and live, the attempt a session runs now ({ start (ms), role, omp, outcome: spans }),
// else null; now as towerView's. [{ title, facts: [[label, spans]] } or { title, rows: [[cell]] }]:
// - Handoff: the latest work.handoff an attempt reported (commit, blocker, criteria it claims).
// - Attempts: rows (no facts) for a table under #, role, started, ran, outcome, cost: each attempt, then Total
//   (in role) and the known costs' sum naming attempts whose cost isn't known. A running attempt's ran is "—".
// - Acceptance: each criterion the log names (handoffs' claims and state changes), its result from its last
//   change: closed passed, reopened failed; never closed: open once an evaluator ran since it was named, else
//   not evaluated. Criteria the latest count holds but the log never names are unknown.
// - Evidence: the latest handoff's evidence entries, a path under HOME with ~ (homePath).
// Anything the log doesn't hold reads "unknown", never 0 or blank.
function issueHistory(records, live, now) {
	const unknown = [{ t: "unknown", s: "muted" }];
	const money = (n) => `$${n.toFixed(2)}`;
	const attempts = [...records.map((r) => { const o = outcomeOf(r); return { role: r.role, start: Date.parse(r.start), end: Date.parse(r.end), cost: r.omp?.cost, outcome: [{ t: o, s: OUTCOME_TONE[o] ?? "muted" }] }; }),
		...(live ? [{ role: live.role, start: live.start ?? NaN, cost: live.omp?.cost, outcome: live.outcome, live: true }] : [])];
	const known = attempts.filter((a) => typeof a.cost === "number");
	const unknownCost = attempts.length - known.length;
	const spent = known.length ? [{ t: money(known.reduce((s, a) => s + a.cost, 0)), s: "mono" }, ...(unknownCost ? [{ t: ` + ${unknownCost} unknown`, s: "muted" }] : [])] : unknown;
	const attemptRows = attempts.map((a, i) => [
		[{ t: String(i + 1), s: "mono" }],
		[{ t: a.role ?? "unknown", ...(a.role ? {} : { s: "muted" }) }],
		Number.isFinite(a.start) ? [{ t: ago(now, a.start), s: "mono" }] : unknown,
		a.live ? [{ t: "—", s: "muted" }] : Number.isFinite(a.start) && Number.isFinite(a.end) ? [{ t: mins(a.end - a.start), s: "mono" }] : unknown,
		a.outcome,
		typeof a.cost === "number" ? [{ t: money(a.cost), s: "mono" }] : unknown,
	]);
	// a logged claim is used only as parseHandoff reads it valid
	const claims = records.map((r) => parseHandoff(r.handoff?.reported));
	const last = claims.findLastIndex(Boolean), reported = claims[last] ?? null, handed = records[last];
	const handoff = reported ? [
		["Commit", [{ t: reported.commit.slice(0, 8), s: "mono" }, { t: ` (${handed.role})`, s: "muted" }]],
		["Blocker", reported.blocker ? [{ t: reported.blocker, s: "error" }] : [{ t: "none", s: "muted" }]],
		["Claims", reported.acceptance.length ? [{ t: reported.acceptance.join(" "), s: "code" }] : [{ t: "no criteria", s: "muted" }]],
	] : [["Handoff", unknown]];
	// criterion id -> { result, at: index of the attempt that named it last }
	const results = new Map();
	records.forEach((r, i) => {
		for (const id of claims[i]?.acceptance ?? []) if (!results.has(id)) results.set(id, { result: null, at: i });
		for (const c of r.handoff?.acceptance?.changed ?? []) results.set(c.id, { result: c.to === "closed" ? "passed" : c.from === "closed" ? "failed" : null, at: i });
	});
	const evaluatedAfter = (i) => records.some((r, j) => j >= i && r.role === "evaluator");
	const TONE = { passed: "success", failed: "error", open: "warning", "not evaluated": "muted" };
	const criteria = [...results].map(([id, { result, at }]) => {
		const res = result ?? (evaluatedAfter(at) ? "open" : "not evaluated");
		return [id, [{ t: res, s: TONE[res] }]];
	});
	const count = records.findLast((r) => r.handoff?.acceptance)?.handoff.acceptance.total;
	const missing = typeof count === "number" ? count - criteria.length : 0;
	const evidence = reported?.evidence ?? [];
	return [
		{ title: "Handoff", facts: handoff },
		{ title: "Attempts", rows: [...attemptRows, ["", [{ t: "Total" }], "", "", "", spent]] },
		{ title: "Acceptance", facts: criteria.length || missing > 0 ? [...criteria, ...(missing > 0 ? [[`${missing} more`, unknown]] : [])] : [["Criteria", count === 0 ? [{ t: "none", s: "muted" }] : unknown]] },
		{ title: "Evidence links", facts: evidence.length ? evidence.map((e, i) => [`${i + 1}.`, [{ t: homePath(e), s: /^[\w./~-]+$/.test(e) && e.includes("/") ? "path" : "mono" }]]) : [["Links", unknown]] },
	];
}
// One error line of a project at dir: its message in the error style, then the path it names (a Node fs error's,
// whose code and syscall are dropped, or `path`), relative to dir when inside it. The path is mono and muted:
// Tern's `path` style colors a file name over `muted`, and the path is to sit behind the message.
function problem(prefix, msg, dir, path = null) {
	const fs = msg?.match(/^[A-Z][A-Z0-9_]+: (.*), [a-z]+ '([^']+)'$/s);
	if (fs) [msg, path] = fs.slice(1);
	const at = path && (path === dir || path.startsWith(`${dir}/`) ? relative(dir, path) || "." : homePath(path));
	return [{ t: homeText(`${prefix}${msg ?? ""}`), s: "error" }, ...(at ? [" ", { t: at, s: "mono muted" }] : [])];
}


// A project's issues for roundhouse tower (each section's `issues`): open (kata list's open issues), closed (kata list's
// closed ones, of which those closed in the last doneDays (board.doneDays) are kept) and queue (roundhouse next --queue's answer)
// -> rows in display order, each child right after its parent at depth + 1, to any depth. An issue whose parent, in its
// own project, isn't among them gets that parent as a context row above it (and that one's missing ancestors likewise):
// found in closed (closed before doneDays) or context (kata show's answers, as missingParents asked for), flagged
// context: true. An issue whose parent is in neither (another project's, or one kata couldn't read) is top-level
// (depth 0), and so is one the walk never reaches (a parent
// cycle: two issues each other's parent), each issue once. Siblings: open before closed, then the pick
// order's priority (none last) and age. A row: { id, title, state (open or closed), status (work.status, null without
// one), attention ({ state, message } while work.attention isn't ok, else null), owner, priority, labels, parent (its
// id or null), children ({ open, closed } counts), blockedBy (the open blockers' ids), updated (updated_at), created (created_at), closed
// ({ at, reason } for a closed issue, else null) and queue (an open issue's place in the picks, 1 the next, else null) },
// and held ({ at: its place in --queue's notReady, why }) on an open issue the loop holds back.
// Never a body or a comment.
export function issueTree(open, closed, queue, now, doneDays = BOARD.doneDays, context = []) {
	const { all: listed, ctx } = treeIssues(open, closed, now, doneDays, context);
	const aside = new Set(ctx), all = [...listed, ...ctx];
	const key = issueKey, has = new Set(all.map(key));
	const pos = new Map(queue.ready.map((p, n) => [p.id, n + 1]));
	const held = new Map((queue.notReady ?? []).map((p, n) => [p.id, { at: n + 1, why: p.why }]));
	const order = (a, b) => (a.status === "closed") - (b.status === "closed") || (a.priority ?? 1e9) - (b.priority ?? 1e9) || (a.created_at ?? "").localeCompare(b.created_at ?? "");
	const kids = Map.groupBy(all.toSorted(order), (i) => (i.parent && has.has(key(i.parent)) ? key(i.parent) : null));
	const rows = [], reached = new Set();
	const add = (i, depth) => {
		if (reached.has(key(i))) return;
		reached.add(key(i));
		const m = i.metadata ?? {}, att = m["work.attention"], isOpen = i.status !== "closed", c = i.child_counts ?? { open: 0, total: 0 };
		rows.push({ id: i.short_id, title: i.title ?? null, state: i.status, status: m["work.status"] ?? null,
			attention: att && att !== "ok" ? { state: att, message: m["work.attention_msg"] ?? null } : null,
			owner: i.owner ?? null, priority: i.priority ?? null, labels: (i.labels ?? []).map((l) => l?.label ?? l), parent: i.parent?.short_id ?? null, depth,
			children: { open: c.open, closed: c.total - c.open }, blockedBy: (i.blocked_by ?? []).filter((b) => b.status !== "closed").map((b) => b.short_id),
			updated: i.updated_at ?? null, created: i.created_at ?? null, closed: isOpen ? null : { at: i.closed_at ?? null, reason: i.closed_reason ?? null },
			queue: isOpen ? pos.get(i.short_id) ?? null : null, ...(aside.has(i) ? { context: true } : {}), ...(isOpen && held.has(i.short_id) ? { held: held.get(i.short_id) } : {}) });
		for (const k of kids.get(key(i)) ?? []) add(k, depth + 1);
	};
	for (const i of kids.get(null) ?? []) add(i, 0);
	for (const i of all.toSorted(order)) add(i, 0);
	return rows;
}

const issueKey = (i) => i.qualified_id ?? i.short_id;
const projectOf = (r) => r.project ?? r.qualified_id?.split("#")[0] ?? null;
// What issueTree draws: all (the open issues and those closed in the last doneDays), ctx (each one's ancestors in its own
// project that aren't among all, from closed or context) and missing (the parent refs, { short_id, qualified_id, … } as
// kata gives a parent, found in neither: what tower reads with kata show).
function treeIssues(open, closed, now, doneDays, context) {
	const since = now - doneDays * 86_400_000;
	const all = [...open, ...(doneDays > 0 ? closed.filter((i) => i.status === "closed" && Date.parse(i.closed_at) >= since) : [])];
	const has = new Set(all.map(issueKey)), pool = new Map([...closed, ...context].map((i) => [issueKey(i), i]));
	const ctx = [], missing = [];
	const up = (i) => {
		const p = i.parent;
		if (!p || has.has(issueKey(p)) || projectOf(p) !== projectOf(i)) return;
		has.add(issueKey(p));
		const c = pool.get(issueKey(p));
		if (c) { ctx.push(c); up(c); } else missing.push(p);
	};
	for (const i of all) up(i);
	return { all, ctx, missing };
}
// The parents issueTree(open, closed, …, context) would draw as context rows but has no issue for: kata's parent refs.
export const missingParents = (open, closed, now, doneDays = BOARD.doneDays, context = []) => treeIssues(open, closed, now, doneDays, context).missing;

// A project's Issues and Board tabs (towerView's scoped issues), from issueTree's rows (null: none read), the read's error,
// evidence(id) ({ path, shown } of the issue's evidence folder, null without one) and now: { error, statuses (the status
// control's choices past All), rows, orders, board }, kept small: an answer carries every project's. rows, in issueTree's
// order: { id ("issue <dir> <issue id>", the selection's), issue, up (its parent's place in rows, 1 the first; absent
// at the top), depth, kids (how many rows are its children), context (true for an ancestor issueTree added only for
// the issues under it: never a card, never counted, never a match of the block's filters), closed (true for a closed one), status (work.status),
// title, note (a closed one's `closed: <reason>`), badge (the status cell: `blocked` in error, `blocked by <ids>` its
// tooltip, while an open issue blocks it; closed muted; else its status), owner, priority
// (P0-P4), age (how long since it was updated: `5m`, `3h`, `2d`), children (closed/total on a parent), queue (an open
// issue's place in the loop's picks, 1 the next), held (why the loop holds an open issue back, --queue's), evidence, updated
// (updated_at: the issue sheet reads it again when it changes), menu (its right-click actions) }; absent fields are
// empty. orders: { queue (the loop's picks alone, in pick order: the Issues tab's flat Queue list), priority, updated,
// created: every row's place, each child under its parent, siblings open first, then by priority (none last), updated
// and created newest first; ties keep issueTree's order }. board (the project's config: { columns: [{ title, statuses }], doneDays }, BOARD
// without one): the Board tab's columns in its order, each { id (its first status; Done's is "done"), label (its title),
// cards }, then Done unless doneDays is 0: every open issue whose work.status is in the column a card, ordered by its place
// in the loop's picks (none last), then priority (none last), then oldest first; Done the closed ones, newest closed first.
// doneDays: how far back Done and the Issues tab's closed control reach (0: neither); hidden: how many open issues have a
// work.status in no column. A card: { at (its row's place in rows), warn (attention's message, else its state, while it is
// needs-human or stuck), blocked (`blocked by <ids>` while an open issue blocks it) }. An issue labelled acceptance is no card.
const STATUS_TONE = { triage: "muted", ready: "info", building: "accent", review: "info", reviewing: "accent", rejected: "warning", approved: "success", blocked: "warning" };
// How long ago t (an ISO time) was, in one unit: minutes under an hour, hours under two days, else days; "" for a
// time that isn't one or lies after now.
const age = (now, t) => {
	const m = Math.floor((now - Date.parse(t)) / 60_000);
	return !(m >= 0) ? "" : m < 60 ? `${m}m` : m < 2880 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
};
export function issueView(dir, issues, error, evidence = () => null, board = BOARD, now = Date.now()) {
	const list = issues ?? [], stack = [];
	const rows = list.map((i, n) => {
		const closed = i.state === "closed", total = i.children.open + i.children.closed, ev = evidence(i.id);
		stack.length = i.depth;
		const up = stack[i.depth - 1];
		stack.push(n + 1);
		const badge = i.blockedBy.length ? { text: "blocked", tone: "error", title: `blocked by ${i.blockedBy.join(", ")}` }
			: closed ? { text: "closed", tone: "muted" } : i.status ? { text: i.status, tone: STATUS_TONE[i.status] ?? "muted" } : null;
		const since = i.updated ? age(now, i.updated) : "";
		return { id: `issue ${dir} ${i.id}`, issue: i.id, ...(up ? { up } : {}), depth: i.depth, kids: 0, ...(i.context ? { context: true } : {}), ...(closed ? { closed, note: i.closed?.reason ? `closed: ${i.closed.reason}` : "closed" } : {}),
			...(i.status ? { status: i.status } : {}), title: i.title ?? i.id, ...(badge ? { badge } : {}), ...(i.owner ? { owner: i.owner } : {}),
			...(i.priority != null ? { priority: `P${i.priority}` } : {}), ...(since ? { age: since } : {}), ...(total ? { children: `${i.children.closed}/${total}` } : {}),
			...(i.queue != null ? { queue: i.queue } : {}), ...(i.held ? { held: i.held.why } : {}),
			...(ev ? { evidence: ev } : {}), ...(i.updated ? { updated: i.updated } : {}), menu: [...(ev ? ["open-evidence"] : []), "open-issue"] };
	});
	const byParent = Map.groupBy(rows.map((r, n) => ({ r, at: n + 1, i: list[n] })), (x) => x.r.up ?? 0);
	for (const [up, kids] of byParent) if (up) rows[up - 1].kids = kids.length;
	const newest = (k) => (a, b) => (b.i[k] ?? "").localeCompare(a.i[k] ?? "");
	const by = { priority: (a, b) => (a.i.priority ?? 1e9) - (b.i.priority ?? 1e9), updated: newest("updated"), created: newest("created") };
	const orders = Object.fromEntries(Object.entries(by).map(([k, cmp]) => {
		const out = [];
		const walk = (up) => {
			for (const x of (byParent.get(up) ?? []).toSorted((a, b) => (a.r.closed ?? false) - (b.r.closed ?? false) || cmp(a, b))) {
				out.push(x.at);
				walk(x.at);
			}
		};
		walk(0);
		return [k, out];
	}));
	orders.queue = list.map((i, n) => ({ q: i.queue, at: n + 1 })).filter((x) => x.q != null).sort((a, b) => a.q - b.q).map((x) => x.at);
	const colOf = new Map(board.columns.flatMap((c, n) => c.statuses.map((s) => [s, n])));
	const kept = list.map((i, n) => ({ i, at: n + 1 })).filter(({ i }) => !i.context && !i.labels.includes("acceptance") && (i.state === "closed" || i.status));
	const hidden = kept.filter(({ i }) => i.state !== "closed" && !colOf.has(i.status)).length;
	const cards = Map.groupBy(kept, ({ i }) => (i.state === "closed" ? "done" : colOf.get(i.status)));
	const pick = (a, b) => (a.i.queue ?? 1e9) - (b.i.queue ?? 1e9) || (a.i.priority ?? 1e9) - (b.i.priority ?? 1e9) || (a.i.created ?? "").localeCompare(b.i.created ?? "");
	const newestClosed = (a, b) => (b.i.closed?.at ?? "").localeCompare(a.i.closed?.at ?? "");
	const cols = [...board.columns.map((c, n) => ({ id: c.statuses[0], label: c.title, key: n, cmp: pick })), ...(board.doneDays > 0 ? [{ id: "done", label: "Done", key: "done", cmp: newestClosed }] : [])];
	const columns = cols.map(({ id, label, key, cmp }) => ({ id, label, cards: (cards.get(key) ?? []).toSorted(cmp)
		.map(({ i, at }) => ({ at, ...(["needs-human", "stuck"].includes(i.attention?.state) ? { warn: i.attention.message || i.attention.state } : {}),
			...(i.blockedBy.length && i.state !== "closed" ? { blocked: `blocked by ${i.blockedBy.join(", ")}` } : {}) })) }));
	return { ...(error ? { error } : {}), statuses: STATUSES, rows, orders, board: columns, doneDays: board.doneDays, hidden };
}

// What the Tern block roundhouse.loops shows, from each repo's `status --json` and `waiting` (src/tower.js):
// repos = [{ dir, name, dirs, status | null, error | null, last: { at, status } | null (the last clean status
// that was read, kept for when this refresh's fails), worktrees (where its sessions' worktrees are; default <dir>/.worktrees),
// evidence(id) -> bool (whether <worktrees>/<id>/.evidence/<id> is a folder), waiting: [roundhouse waiting
// entries] | null, waitingError | null, listed (the block lists it), setup: null (set up) | { check, project, bound }, wanted
// (the plugin keeps its loop running: stopped means starting), feed: readFeed's entries, issues: issueTree's rows | null,
// issuesError | null, board: the project's config board ({ columns, doneDays }; BOARD without one) }], dirs
// being every spelling of the repo's folder and its worktrees' that a pane may report; agents = { [pane]: state }
// as Tern's cx.agents:list() gives it (working, waiting_input, idle, exited), matched to a run by its tab, and
// asked = { [pane]: what a waiting agent asked } (window.luau; used only for a live ask, see input kinds below); outage = why the whole refresh failed (tower
// run again from its kept snapshot, every repo `last` only), else null. A repo whose status can't be read this
// time but was before (last) is drawn from that status, stale: its error kept, its meta saying how old it is,
// its rows' state dots muted and a stale segment on its status line. A status that is partial (an error or
// unreadable files) is drawn, never called fresh. A waiting_input agent says nothing of what it waits for, so each such session
// has an input kind from its omp's reported state (status's `reported`, omp/one-shot.js): ask (a fresh, whole read reports
// waiting_input with an ask id: a live omp question, the only one a free-text answer goes to), approval (reported
// waiting_approval), else unknown (a dialog, a stale or partial read, an omp that reports no ask): approvals and unknown
// offer Show tab alone, never an inferred answer. Returns:
// - title: the running loops' busy/slots (fresh reads only) and how many rows the Needs you tab counts (see views).
// - head: { meta, updated, stale, error } for the block's head row: how many projects are listed and loops
//   running; updated: "updated just now", or "stale · <name> updated <age> ago" for the oldest stale section,
//   or "partial · <names> not fully read", or "unavailable · no data read yet" (stale: true for all but the
//   first); error: outage, else null.
// - stats: the strip under the head row, four tiles ({label, value, sub, tone?}): Busy (busy/slots across
//   running loops with a fresh read), Needs you (the Needs you tab's count, sub its breakdown by kind: questions,
//   proposals, agent asks, alerts, blocked runs), Main (running loops with a fresh read whose main fails, each named in
//   sub with its repair issue; all ok while at least one such loop runs, else none running) and Spent today (all.spent).
//   null while no project is listed.
// - each section's `card`, its Overview card: { status (the card's chip: running, or error for failed and error; null
//   otherwise and while stale or partly read), badge ({text, tone}: the state where no chip says it, none for stopped),
//   tone (error while its main fails), needs ("N need(s) you" or null), collapsed (folded to its head: no loop running
//   and no session), menu (its "…" items: the loop controls by act, Stop's with "…" and danger, a "-", open, remove for a
//   listed one), meter ({busy, slots, text} or null), main ({text, tone}), queue (the ready count while its loop runs),
//   check ({text: the full check's median, tone, series: its last runs' times} or null), sessions (its running sessions'
//   row ids, as its Sessions rows) }; meter, main, queue and check null with no read.
// - sections: one per repo, its row in the Overview's Projects table as `row` ({id: "project <dir>", cells}: Project,
//   State (running, paused, draining, stopped, not set up, starting, unknown, error, or update ready while an installed
//   update waits for its loop's Restart, with a dot; a stale or partly read one muted and saying so), Sessions, Queue
//   and Needs you (the counts of its own Project mode's Sessions and Needs you tabs, and its loop's ready issues; Sessions and Queue empty with
//   no read, Queue while its loop isn't running), Main (its state word, ok, failing, checking or not verified, in its
//   tone), Check (the full check's typical run time, the median of its last 20 runs, and its average wait in line, with
//   `slower` in warning while checkTimes marks it; empty with no run recorded)), `dirs` (its repo's dirs, worktrees
//   included), `source` (status's last sync pass, null without a configured source) and `sync` (its line on the
//   project's page: { text: `Synced 2m ago`, `Not synced yet` or the failed pass's error, tone: muted or error }, null
//   without a source), `issues` and `issuesError` (the project's issues, issueTree's rows, read by tower.js for a set-up
//   project whatever its loop's state; null with the kata read's error, or for one not set up), `issueView` (its Issues tab: issueView, whose rows
//   are targets with a right-click menu: open-evidence while it has a folder, open-issue), and its rows as Tern table rows ({id, cells})
//   under the columns state, role, model, issue, title, activity, time, cost (model: see modelCell). A session's activity (the block heads
//   it "Activity") is the state its omp reports (reportedText: "running bun test · 4 min", "waiting for approval",
//   "retrying anthropic/claude-x (429 …) · 3 min", "idle"; its state cell "retrying" until the watch's provider alert),
//   else the newest feed entry naming its issue since it started, as "<age> ago · <text>" (the feed is sparse,
//   so never a current step), else "no recorded activity" (unknown, never stuck). Sessions that
//   need you (an alert from the loop's watch, or an agent waiting for input) lead, then the other sessions,
//   idle slots, external checks holding or waiting for a verification slot (status `verify`, another repo's too in machine scope) and blocked runs.
//   A session's check shows on its row and the loop's main check on main, with hold/wait durations; holds or waits
//   over CHECK_WARNING use warning tones. An idle row (one per free slot, `idle <dir> <n>`) is a placeholder: `disabled` (its
//   reason, the row's tooltip), so nothing selects it. Issues the loop holds back (status `waits`) have no rows of their own: free slots
//   they leave empty say so in the first idle row's reason. Title and reason cells carry their whole text as `title` (hover
//   shows it). `listed` and `setup` (the check to suggest, "" for none, and the kata project: .kata.toml's, bound, or
//   the name roundhouse init would give it, while it has no .roundhouse.json) come through; a listed project's card offers Remove. `buttons` are its card head's
//   ({act, label, variant, control?}): Start (primary) for a listed, set-up project whose loop is stopped and not
//   wanted (Retry, act "retry-start", in its place while its last start failed), else Set up (primary) while a listed one isn't set up; then its loop controls (control: true; Stop
//   danger); then Cancel start for a wanted one whose loop isn't up, and Add for a repo the block doesn't list.
//   `facts` are its card's kv ([label, spans]): Update (the repo's `update`, from tower.js: an installed update waits for Stop and Start), Slots ("n/m busy", "shrinking" as Busy says), sessions running without a loop, Main (its whole state),
//   Check (the check slots' holders and waits), Check time (the Check column's figures, and what `slower` compares), Unpushed, Lock (with one configured), Infra failures, Done this run
//   (while it runs) and Run budget (status budget.run; its limit part only with a run limit configured), each only when its status says so; Start failed (how long ago) first
//   while its last start failed. `path` is dir as the card shows it (homePath). A stopped, unwanted loop's failed start (status startError: state "failed") is among its `errors`: one Tern span list per error (see
//   problem). A running loop's section has `controls`, its
//   loop buttons ({act, label, args?: the roundhouse flags it runs, confirm?}): Pause or Resume, then Stop, which
//   runs nothing itself but asks in a modal (`confirm`: {head, lead: how many sessions run, running: that count, choices:
//   [{act, label, args, what: what the choice does to the running sessions, danger?}]}): Stop now (act stop-now, the
//   default) and Let them finish (act stop); while it drains, only Stop, offering only Stop now. `live`, for a running loop that isn't draining: { slots, paused,
//   key }: its card's Slots stepper (roundhouse --slots N) and preview (roundhouse --dry-run --json, rerun by the host
//   whenever key changes: the slot count, Pause or Resume, its sessions); null otherwise. A loop with no free slots has no idle
//   rows. An unknown cost cell reads "?". Each row also carries `agent`: the props of the `agent` node a
//   project's Sessions draws it as (name its issue id, task its title, status from its state's dot, badges its role and,
//   unless plain working or running, its state, model, the tool it runs now, stats cost and age; an idle row "idle", idle).
//   `page`: its Project page's head badge ({text, tone}: the State it shows) and stats strip ([{label, value, sub?,
//   tone?}]: Slots busy/slots with the roles busy, Main, Check (the full check's median of its last runs and its wait),
//   and Run budget only with a run limit configured; with no read, Slots "?" and Main unknown). `rail`: its rail
//   entry's { detail: "busy/slots · state" (the state alone with no read), tone: error while main fails, else the state's dot }.
// - rail: the block's rail (and its narrow dropdown), [{ id, label, icon, detail?, value?, tone? }]: Overview (id
//   "overview"), Needs you (id "needs", value the count its page shows, warning while above 0), then each section (id
//   its dir, label its scope label, detail and tone its `rail`, value its Needs you count; "" for none).
// - scopes: the block's modes, [{ id, label }]: the Overview (id "all"), then each section's Project mode (id its dir,
//   label its name, with its parent folder while another section has that name, its whole path with ~ while even that
//   is shared; the label heads its group in the Overview's Needs you too). Every row in the lists carries `dir`, its project's.
// - views: each scope's tabs, { [scope]: [{id, label, count, empty?}] }: the Overview's Projects (sections) and Needs you
//   (needs rows but the disabled unknown ones); a project's Sessions (its session rows), Needs you, Issues (its open
//   issues; empty `No open issues`), Board (its open cards, issueView's board) and Feed (its feed entries). empty: the
//   line the view's table shows with no rows.
// - scoped: { [dir]: { rows, needs, issues } }: what a project's Project mode draws, its own rows of rows and needs, and
//   its section's issueView, and nothing of another project's.
// - needs come grouped by project, in section order, each project's rows in their own order: the Overview's inbox lists
//   them so, each item naming its project (host.luau), so they (rows and dock too) carry no project cell.
// - rows: the Sessions view's rows: every section's, under state, role, model, issue, title, activity, time, cost.
// - needs: the Needs you view's rows, every condition waiting on you, each project's by rank, under kind (a dot:
//   question and agent asks pending, approval and waiting (an agent waiting in its tab for something unknown) pending, alert warning,
//   blocked error, unknown muted), issue (its title, the id muted after it; the id alone while no read names a title), reason, age:
//   issues waiting on you (row id "ask <dir>#<issue>", reason its question; an issue with a pending proposed change to the guarded files,
//   roundhouse waiting's `proposal`, is kind "proposal", reason its question else the files it proposes), agents waiting for input (kind "agent asks" for a live ask, "approval" for a pending tool approval, "waiting" for the rest) and sessions the
//   loop's watch alerts about (approval, stuck, provider; their session row's id), blocked runs (theirs), then one disabled
//   unknown row per project that can't be read (no fresh status: none of its stale rows show; a partial read or
//   failed waiting list: beside what was read). Each condition is listed once (one issue in two clones of its
//   kata project too) and only while its source says it holds.
//   Each row carries `item`, its inbox entry (the Needs you page's list, host.luau): { kind, filter (questions: a
//   question or an agent asking; proposals; approvals: an alert; null for a blocked run or unknown row, shown under All
//   alone), icon, tone, label, detail (project · issue · reason), value (its age), issue, meta (project · who · when),
//   author (whose words the item shows) }.
// - inbox: { [scope]: { meta ("N items · oldest Xm", "Nothing needs you"), filters: [{ id: all | questions | proposals |
//   approvals, label, count }] } }: each scope's Needs you page's head line and filters, counted as its tab counts.
// - dock: the latest DOCK finished sessions across the repos, newest first, as rows under ended, issue,
//   title (the issue's, else its id), role, model, outcome, acceptance, commit (a landed one's SHA and push outcome), cost,
//   and as an `agent` node's props like a Sessions row's: its glyph (done, failed or aborted by its outcome's tone), role,
//   the outcome (a handed-off or landed one success, sent back warning, failed or crashed error) and how long ago it ended
//   as badges, its model, cost and, as its timer, how long it ran.
// - recent: the Recent section under a project's Sessions: { size (DOCK_PAGE), empty (its line with no rows), pages: { [dir]:
//   that project's dock rows cut into pages of size, [[]] for none } }.
// - feed: the Feed view: { size (FEED_PAGE: how many entries each Show more adds), rows: { [dir]: that project's
//   entries, newest first (a bad date last), as feedRow's timeline lines, the issue named as Needs you does (the title
//   a read of its repo gives, from its sessions, recent ones and what waits on you) }, charts: { [dir]: landedCharts of
//   its section's landed, null with none } }.
// - feed rows carry `find`: their issue id, title and text, lower case, which the block's `/` filter searches.
// - rows, needs and dock rows that aren't disabled carry `menu` while any of their right-click actions can run, as
//   Tern action names: Sessions: show-tab (↵), open-evidence (e), open-issue (i: kata's web UI for it), pause-loop or
//   resume-loop (p), stop-loop (s: opens Stop's confirm); Needs you: reply (selects it, showing its field),
//   unblock-with-agent (a question's) or plan-with-agent (a mirror's), show-tab, open-issue; Recent: open-evidence,
//   open-issue; Issues: open-evidence, open-issue. An action its key can't run on that row (no tab, no evidence folder,
//   no running loop, a draining one) is left out. menuKeys: { [action]: the key it runs, or reply }.
// - targets: per selectable row id (unique across rows, needs and dock), what its row actions act on:
//   { name, dir (its repo's main checkout, where `kata ui <id>` runs), id, pane (its Tern pane while it runs), evidence (path: the
//   issue's worktree's .evidence/<id>) and evidenceShown (with ~), hasEvidence,
//   asked: what its agent asked while it waits for a live ask ("" when nothing was said), else null (also while it waits for an approval or something unknown),
//   input: for a session whose agent waits for input { kind: ask | approval | unknown, run (its run id), ask (the omp ask's id, only for ask, else null) }, else null,
//   alert: what the loop's watch says of the session (ALERT_WHY), else null,
//   reason and clear: why a blocked run is blocked and the steps to clear it (clearSteps), else null,
//   question and from: an issue waiting on you's question (null: none asked) and who asked how long ago; ask: its
//   structured form (roundhouse waiting's ask: decision, options, recommended, why, context; the row's reason is its
//   decision) else null; said: roundhouse's comment after it (a loop escalation's why) else null,
//   proposal: for an issue with a pending proposal (the inbox shows its facts and one diff per file, with Approve and Reject; absent
//   otherwise) proposalOf's { files, branch, by, when (how long ago, bare), commit, digest (the patch's sha256: what Approve and Reject pass
//   as --patch; null when no patch text is stored), path and shown (the stored file, shown with ~), patch (digest and commit in one line, null
//   with neither), parts, notice, full }, plan: a tracker ticket's mirror's key (roundhouse
//   waiting's `source`: Plan with agent runs `roundhouse plan <id>`; absent otherwise), unblock: on a question there is
//   to reply to (not a proposal alone, not a mirror), how many its project has (Unblock with agent, Walk me through all N),
//   inbox (a target its Needs you row shows under Questions or Proposals): its answer controls (inboxAnswer),
//   detail: its card beside the table: { head (spans: issue id and title), meta (project · role), facts
//   ([label, spans] for a kv; a session's [label, spans, slot], slot where its sheet shows it: head (its head says it: the
//   state in sub, project, role and model in meta and sub), tile (the stats strip) or kv): state or outcome, project, started or ended and the like, cost, worktree (with ~); "unknown"
//   where not recorded, but a finished session's worktree is its path with ~, "· removed" after it once the
//   directory is gone, or "not recorded" for a log record from before the loop logged it; then Issue spend and,
//   with an issue limit configured, Issue limit: the two halves of the issue's budget summary in its repo,
//   status budget.issues spentText and limitText, when it has one),
//   agent (an `agent` node's props, stats { cost, age }, for a session; null otherwise), and for a session sub (spans: the
//   sheet's line under its title: meta, its state toned, its model when known) and tone (its state's, null when it has none),
//   history: the issue's history in its own project (issueHistory: Handoff, Attempts as table rows, Acceptance,
//   Evidence), from that repo's status issues[id] and, for a session, the attempt it runs now; and for a running
//   session live: its context and subagents (liveOf: [{ title, facts, lines? }], [] until its omp has said) },
//   report: for a finished session that failed, was blocked or had its tab closed, the text its sheet's Copy diagnostic report… reviews
//   and copies (diagnosticReport: an allowlist of the log record's fields, sanitized, "unavailable" or "[truncated]" where so); absent otherwise.
// - ids: { [row id]: true } for every row the block can select (rows, needs, dock and projects' rows, not disabled). A selection a
//   restored block saved is kept only while its row is here.
// - keys: the key hints for the block's bar, each [{key, what}], naming only keys that act on the selection. The selection's
//   actions (↵ Show tab, e Evidence, i Open issue, r Retry) are not here: the block puts them first from its own ACTIONS.
//   none (nothing selected): ↑↓ select while there are rows, then the loop keys (scoped: { [dir]: the same in that
//   project's Project mode, its own loop's keys }); field (an open reply or
//   answer field): ⌘↵ send, Esc closes (proposal: Esc closes alone, for a proposal row with no question, where ⌘↵ sends nothing); rows: per row id,
//   the loop keys. The loop keys are those of the loop p and s act on (the selected row's own
//   project's running loop, none when that project has none; a project's row: ↵ open, then its own loop only): p pause / resume, s stop (its modal, Stop now on ↵), as its
//   controls and Stop's choices allow. none and rows end with ⇥ views while there's a section (the tabs show).
//   issues: { [dir]: an Issues row's in that project: ↑↓, / filter, its loop's keys, ⇥ views }; fold: the ←→
//   hint the block puts after ↑↓ on a parent row. board: { [dir]: a Board card's: ↑↓ within its column, ←→ the next
//   column's, its loop's keys, ⇥ views }.
//   pages: the one hint ({key, what}) for ←→, which the block adds while its view has more than one page; more: the Feed's
//   (←→ fewer or more), while it has more entries than a page; divider: Needs you's (⌥←→), while its split shows; back: Esc's
//   on the page, to the rail; rail: { all | [dir]: the keys while the rail holds them: ↑↓ move, ↵ page, then the loop keys of
//   that entry's page (a project's own loop, the Overview's only running one) and, for a project, ⇥ views }.
// - notices: what raises a toast once: an alert in a loop's feed (first, as an error; its sub the issue's title
//   when the text doesn't already say it), a session whose work reached main (with its push outcome), a publication
//   whose push failed and is still unpushed, an installed update a running loop waits on (once per loop), an issue
//   waiting on you (named by its title, its id and why below), a loop that failed to start (its error's first line below).
//   Each has a key that stays the same while it's true, its repo's dir, and the level, text and sub line of the toast;
//   quiet: true on a live approval's alert Tern itself announces (seen, never toasted).
// - toast and seen: toastOf's, given the seen of the answer before (seen: null, the first answer, learns only).
// - select: selection's: what the block's selection, paging and primary-button rules give each row.
// - sessions: { [pane]: { project, issue, role, title } } names each session for the window's waiting-agent picks.
// - waiting: every loop session whose agent waits for input, by pane: { pane, project, issue, role, title, input (its kind),
//   run (its run id, null for none), ask (the ask's id, only for kind ask, else null), dir (its repo's main checkout), asked
//   (what it asked: "" unless kind ask) }; the window's Next waiting agent cycles every one, Answer waiting agent… lists kind ask.
// - status: [{ dirs, segments }] per repo with a running loop: the status-line segments for a pane at or
// under any of dirs: loop, main, who needs you ("2 need you: 1 question, 1 approval": after the count, among the sessions that need you, N question(s) (a live ask),
// N approval(s) (a waiting approval, or the watch's approval alert) and N other, the nonzero parts), then `updated just now` (muted; `partly read`, warning, for a
// partial status), or while stale the muted loop and `stale · updated <age> ago` (warning).
// - blockStatus: what the block reports to Tern (cx:status; host.luau passes it on and clears it when null): { state: "error",
//   msg } naming each project whose loop exited at startup or whose main fails its check (the issues waiting on your
//   reply counted after them), else null. Never `blocked`: Tern pushes "An agent needs you" to a paired phone for a blocked
//   block, every time it opens, and no agent waits. Never `working`; agents waiting for input are Tern's own to report.
// - carly: what window.luau hands Carly. context: `N loops running; M need you: <project issue, …>` over the
//   listed projects, cut to CARLY_MAX characters. loops (the `loops` export): per listed project { project, dir,
//   state (running, paused, draining, stopped, failed, starting, not set up, unknown, error), busy, slots, needsYou:
//   [{ kind: session | issue, issue, title, why (a session's: asks a question, wants approval, waiting in its tab, or its alert's), question (what it asked: only for a live ask, else null), role?, pane? }] }. why and
//   question are kata's or an agent's text, which another model reads: only their first CARLY_TEXT characters.
// - sidebar: the bounded summary the roundhouse-sidebar package draws (sidebarOf, below), which host.luau writes to a file.
// - shell: the bounded model the roundhouse-sidebar package's dashboard preview draws (shellOf, below), which host.luau
//   writes to a file of its own.
// - shellIssues: { [key]: each listed project's Issues tab for the preview's native tree (shellIssuesOf, below) }, which
//   host.luau writes to a file each, named by its key.
// - shellNeeds: the preview's native Needs you inbox (shellNeedsOf, below), which host.luau writes to needs.json.
// - find: what the window's Roundhouse: Find… picks from (findOf, below), which host.luau hands over in kv tower.
const CARLY_MAX = 400;
const CARLY_TEXT = 200;
const carlyCap = (s) => (!s ? null : s.length > CARLY_TEXT ? `${s.slice(0, CARLY_TEXT - 1)}…` : s);
// Why a status --json read can't be drawn (null when it can): towerView reads active, pending and main without checks, so a
// repo on an older or newer roundhouse, or a hand-edited file, costs its own section rather than the whole block.
export const statusShapeError = (s) => {
	const bad = ["active", "pending"].filter((k) => !Array.isArray(s?.[k]));
	if (!s?.main || typeof s.main !== "object") bad.push("main");
	return bad.length ? `roundhouse status --json has no usable ${bad.join(", ")}` : null;
};
// Issues that reached main per local hour over the LANDED_DAYS days ending with now's: { days: [{ date: "YYYY-MM-DD", hours:
// [24 counts] }] oldest first, every day and hour there, 0 when nothing landed; total (the window's), today (now's day) }.
// landings are timestamps (status --json's landings); one that isn't a parseable string, or is outside the window, counts nowhere.
const LANDED_DAYS = 7;
const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
function landedByHour(landings, now) {
	const t = new Date(now);
	const days = Array.from({ length: LANDED_DAYS }, (_, i) => ({ date: dayKey(new Date(t.getFullYear(), t.getMonth(), t.getDate() - (LANDED_DAYS - 1 - i))), hours: Array(24).fill(0) }));
	const byDate = new Map(days.map((d) => [d.date, d]));
	let total = 0;
	for (const at of landings) {
		const d = typeof at === "string" && Number.isFinite(Date.parse(at)) ? new Date(at) : null, day = d && byDate.get(dayKey(d));
		if (day) { day.hours[d.getHours()]++; total++; }
	}
	return { days, total, today: days[LANDED_DAYS - 1].hours.reduce((s, n) => s + n, 0) };
}
// A list of run records or issues as towerView draws them: what isn't a list is none, and an element that isn't an object with
// an id is dropped, so one bad row costs only itself.
const rowsOf = (v) => (Array.isArray(v) ? v.filter((r) => r && typeof r === "object" && r.id != null) : []);
// The toast this answer raises (toast), and what it shows for the next one to compare (seen: { [notice key or
// section dir]: true }). A notice toasts when the answer before (seen; null for none: the first only learns) showed
// its repo but not it, so a repo coming into view, or a reload, repeats nothing. Notices new together share one
// toast (a toast replaces the one before): at the most severe one's level (TOAST_RANK), their texts most severe
// first, their sub lines likewise. null when nothing is new.
const TOAST_RANK = { error: 0, warning: 1, info: 2, success: 3 };
export function toastOf(notices, sections, seen) {
	const now = Object.fromEntries([...sections.map((s) => [s.dir, true]), ...notices.map((n) => [n.key, true])]);
	const fresh = (seen ? notices.filter((n) => !n.quiet && seen[n.dir] && !seen[n.key]) : []).toSorted((a, b) => (TOAST_RANK[a.level] ?? 2) - (TOAST_RANK[b.level] ?? 2));
	if (!fresh.length) return { toast: null, seen: now };
	const subs = fresh.map((n) => n.sub).filter(Boolean);
	return { toast: { level: fresh[0].level, text: fresh.map((n) => n.text).join(" · "), sub: subs.length ? subs.join(" · ") : null }, seen: now };
}
// What the block's selection rules give each row, looked up by host.luau (Luau can't call into here, and a process per
// key would lag): from towerView's lists.
// - loops: { [row id]: the dir of the running loop p, s and ⇧S act on with that row selected, false for none }: its own
//   project's (a session's, a Needs you, Recent or Issues row's, a project's row), none while that project's loop isn't running.
//   only: the loop they act on with nothing selected (or a row no list shows): the one running loop, else null.
// - pages: { [scope]: { [view]: [[row id]] } }: each scope's views' pages (the Overview's, "all": Projects and Needs you;
//   a project's: Sessions, Needs you, Issues, Board and Feed), each page the row ids ↑/↓ step through, in the order
//   they're drawn and without disabled rows: Projects and Needs you one page; Sessions one page per page of its Recent
//   section, each the running rows then that page's recent rows; Feed one, with nothing to select; Issues and Board
//   one, empty: the block orders the rows (cards) it shows itself.
// - primary: { [row id]: "send" | "start" | "retry-start" | "setup" }: the one primary button while that row is selected and no overlay,
//   confirm strip or Start panel takes it: Send for an issue waiting on you and a session whose agent waits for a live ask
//   (their fields), else a project's card's primary (Start, Retry or Set up).
export function selection({ sections, rows, needs, dock, scoped, recent, targets }) {
	const running = sections.filter((s) => s.controls.length);
	const loopOf = (dir) => (running.some((s) => s.dir === dir) ? dir : false);
	const loops = Object.fromEntries([...rows, ...needs, ...dock, ...sections.map((s) => ({ ...s.row, dir: s.dir }))].map((r) => [r.id, loopOf(r.dir)]));
	const ids = (list) => list.filter((r) => !r.disabled).map((r) => r.id);
	const pages = { all: { projects: [sections.map((s) => s.row.id)], needs: [ids(needs)] }, ...Object.fromEntries(sections.map((s) => [s.dir, {
		sessions: recent.pages[s.dir].map((pg) => [...ids(scoped[s.dir].rows), ...ids(pg)]),
		needs: [ids(scoped[s.dir].needs)],
		issues: [[]], // the block steps through the Issues rows it shows (its sort, filters and closed parents)
		board: [[]], // and through the Board's cards, column by column
		feed: [[]],
	}])) };
	const primary = {};
	for (const r of needs) if (r.id.startsWith("ask ")) primary[r.id] = "send"; // the prefix, not a "#": a project's dir may hold one
	for (const [id, t] of Object.entries(targets)) if (typeof t.asked === "string" && typeof t.pane === "number") primary[id] = "send";
	for (const s of sections) if (s.buttons[0]?.variant === "primary") primary[s.row.id] = s.buttons[0].act;
	return { loops, only: running.length === 1 ? running[0].dir : null, pages, primary };
}
// Today's spend across the listed projects' sessions: running ones (all of them: they end today) and finished ones that
// ended at or after local midnight, each run once. A session without a known cost makes the total partial, never $0.
// ponytail: finished sessions come from status's recent list (100 newest per project), so a project that finishes more than
// 100 sessions in a day undercounts; make status read back to midnight if that happens.
function spentToday(running, finished, now) {
	const midnight = new Date(now).setHours(0, 0, 0, 0), seen = new Set(running.map((r) => r.runId));
	const today = finished.filter((r) => Date.parse(r.end) >= midnight && !seen.has(r.runId) && seen.add(r.runId));
	const t = tally([...running, ...today]);
	return { usd: t.usd, sessions: t.sessions, unknown: t.unknown, text: t.usd === null ? "unknown" : `${usd(t.usd)}${t.unknown ? "+" : ""}` };
}
export function towerView(repos, now = Date.now(), agents, asked, outage = null, seen = null) {
	agents ??= {}; asked ??= {}; // null from a caller is no map, as undefined is
	let busy = 0, slots = 0, loops = 0, oldest = null;
	const partial = [], unavailable = [];
	const failing = [], startFailed = [];
	let questions = 0;
	const targets = {}, finished = [], fed = [], notices = [], alerted = [], sessions = {}, status = [], carly = [], sideSessions = [];
	const ranToday = { running: [], finished: [] }; // the listed projects' sessions, for spentToday
	// the Needs you view: one { rank, at, row } per condition key, the first kept, so a condition shows once. A row's
	// `item` is the inbox list's entry (host.luau): its kind and the filter that shows it (none: All only), icon, tone,
	// label (the issue's title, else its id, else the project), detail (project · issue · reason), value (its age), and
	// the selected item's head: issue (its id), meta (project · who · when) and author (who wrote what it shows), and body:
	// what it shows as markdown (an issue's question, what a waiting agent said; inertMarkdown: untrusted, so no link), else null.
	const needed = new Map();
	const need = (key, rank, id, [kind, dot, icon, tone, filter], dir, name, issue, reason, at, { disabled = null, meta = name, author = null, body = null } = {}) => needed.has(key) || needed.set(key, { rank, kind, at, reason: String(reason).replace(/\s+/g, " "), row: {
		id, dir, ...(disabled ? { disabled } : {}), cells: fitRow([{ dot, text: kind }, issue ? issueCell(issue.id, issue.title) : "", full(String(reason).replace(/\s+/g, " ")), ago(now, at, { bare: true })], NEED_W),
		item: { kind, filter, icon, tone, label: issue ? issue.title ?? issue.id : name, detail: [name, issue?.id, String(reason).replace(/\s+/g, " ")].filter(Boolean).join(" · "), value: ago(now, at, { bare: true }),
			issue: issue?.id ?? null, meta, author, body: typeof body === "string" && /\S/.test(body) ? inertMarkdown(body) : null },
	} });
	// a project's Needs you count: its rows there but the unknown one, which says only that nothing is known
	const needsOf = (dir) => [...needed.values()].filter(({ row }) => row.dir === dir && !row.disabled).length;
	const needs = (r) => !!r.alert || agents[r.tab] === "waiting_input";
	const plural = (n) => `${n} need${n === 1 ? "s" : ""} you`;
	const wait = {}; // by pane: what each waiting loop session waits for (the waiting list's input, run, ask, dir)
	// What a session whose agent Tern lists as waiting_input waits for, from the state its omp reported (omp/one-shot.js), by
	// run record: ask (a live omp ask: free text answers it), approval (a tool's), or unknown (a dialog, a read that isn't
	// fresh and whole, an omp that reports no ask). Only ask is answered from here, never inferred from a stale read.
	const inputs = new Map();
	const inputOf = (r, trusted) => (!trusted ? "unknown" : r.reported?.state === "waiting_input" && r.reported.ask?.id ? "ask" : r.reported?.state === "waiting_approval" ? "approval" : "unknown");
	// a needing session's part in the status line's breakdown
	const wants = (r) => (r.alert ? (r.alert === "approval" ? "approval" : "other") : { ask: "question", approval: "approval" }[inputs.get(r)] ?? "other");
	const evidenceAt = (repo, id) => `${repo.worktrees ?? `${repo.dir}/.worktrees`}/${id}/.evidence/${id}`;
	// detail: what the selected row's card shows ({ head: spans, meta, facts: [[label, spans]], agent: agent node props | null })
	const target = (row, repo, r, pane = null, detail = null) => {
		const evidence = evidenceAt(repo, r.id);
		const kind = inputs.get(r) ?? null;
		targets[row] = { dir: repo.dir, id: r.id, pane: pane ?? null, evidence, evidenceShown: homePath(evidence), hasEvidence: Boolean(repo.evidence?.(r.id)),
			asked: pane !== null && kind === "ask" ? asked[r.tab] ?? "" : null, input: kind && { kind, run: r.runId, ask: kind === "ask" ? r.reported.ask.id : null }, alert: ALERT_WHY[r.alert] ?? null, reason: r.reason ?? null, clear: r.clear ?? null, question: null, detail };
	};
	const unknown = [{ t: "unknown", s: "muted" }];
	// each project's Issues tab (issueView), by dir: scoped's, apart from sections so the answer carries it once
	const issueViews = {}, issueLists = {};
	const issuesOf = (repo, issues, error) => {
		issueLists[repo.dir] = issues ?? [];
		issueViews[repo.dir] = issueView(repo.dir, issues, error, (id) => {
			const path = evidenceAt(repo, id);
			return repo.evidence?.(id) ? { path, shown: homePath(path) } : null;
		}, repo.board, now);
	};
	// A session's tool steps for its detail (status's `steps`, from ompSteps): the running call's age counts on from now.
	// null when the read has none (no transcript yet, or an unreadable one): the fields are then left out, not emptied.
	const toolsOf = (r, now) => {
		const s = r.steps;
		if (!s || !Number.isFinite(s.count) || !Array.isArray(s.recent)) return null;
		const c = s.current;
		return { count: s.count, current: c && Number.isFinite(c.at) ? { name: c.name, target: c.target, ran: Math.max(0, now - c.at) } : null, recent: s.recent };
	};
	// A session's lifecycle for its sheet's checklist: each step done before its stage, active at it, pending after; a
	// stage the reads can't place (unknown) leaves every step pending. An evaluator only launches on a handed-off branch,
	// whose precheck passed, so its stage marks the generator's steps done.
	const lifecycleOf = (stage) => {
		const at = LIFE_AT[stage] ?? -1;
		return LIFECYCLE.map(([id, text], i) => ({ id, text, status: at < 0 || i > at ? "pending" : i < at ? "done" : "active" }));
	};
	// Its steps as `trace` lines, oldest first, the call in progress last; a failed one is an error with its note.
	const traceOf = (tools) => [
		...tools.recent.toReversed().map((s, i) => ({ id: `s${i}`, icon: stepLook(s.name).icon, title: stepLook(s.name).done, target: s.target, status: s.ok ? "done" : "error", took: s.ms, ...(s.note ? { detail: s.note } : {}) })),
		...(tools.current ? [{ id: "now", icon: stepLook(tools.current.name).icon, title: stepLook(tools.current.name).now, target: tools.current.target, status: "running", age: tools.current.ran }] : []),
	];
	// A running session's context and subagents for its sheet (detail.live; its state file's, src/session-details.js),
	// each part { title, facts: [[label, spans]], lines?: trace lines }: "unavailable" when its omp can't say, never 0; an
	// estimate is marked so; a finished subagent leaves the lines and counts as finished. [] while the state file holds
	// neither (no read has answered yet, an older omp/one-shot.js).
	const tokens = (n) => (n < 1_000 ? String(n) : `${(n / 1_000).toFixed(n < 10_000 ? 1 : 0)}k`);
	const cantSay = [{ t: "unavailable", s: "muted" }];
	const tokenCell = (n) => (Number.isFinite(n) ? [{ t: tokens(n), s: "mono" }] : cantSay);
	const liveOf = (rep) => {
		if (!rep || !("context" in rep || "subagents" in rep)) return [];
		const c = rep.context, s = rep.subagents;
		return [
			{ title: "Context", facts: c ? [
				["Used", [{ t: `${tokens(c.used)} of ${tokens(c.window)}${c.window > 0 ? ` (${Math.round((100 * c.used) / c.window)}%)` : ""}`, s: "mono" }]],
				["Free", tokenCell(c.free)], ["Compaction reserve", tokenCell(c.reserve)],
				...(Array.isArray(c.categories) ? c.categories : []).map((k) => [k.label, tokenCell(k.tokens)]),
			] : [["Context", cantSay]] },
			s ? { title: "Subagents", facts: [["Running", [{ t: String(s.running), s: "mono" }]], ["Finished", [{ t: String(s.finished), s: "mono" }]]],
				lines: (Array.isArray(s.jobs) ? s.jobs : []).map((j) => ({ id: `agent ${j.id}`, icon: "app-omp", title: j.name, target: j.state, status: "running",
					...(Number.isFinite(Date.parse(j.since)) && { age: Math.max(0, now - Date.parse(j.since)) }),
					detail: Number.isFinite(j.completion) ? `~${j.completion}% done (estimate)` : "no estimate" })) }
				: { title: "Subagents", facts: [["Subagents", cantSay]] },
		];
	};
	// a session's detail; facts: its state or outcome, then the rest of what its kind knows, each [label, spans, slot]
	const detailOf = (repo, r, facts, agent = null, stage = "unknown", running = false) => {
		const s = repo.status ?? repo.last?.status, b = s?.budget?.issues?.[r.id], tools = toolsOf(r, now), model = modelCell(r);
		const meta = `${repo.name} · ${r.role}`, state = facts[0][2] === "head" ? facts[0][1][0] : null;
		const sub = [{ t: meta, s: "muted" }, ...(state ? [{ t: " · ", s: "muted" }, state] : []), ...(model ? [{ t: ` · ${model}`, s: "muted" }] : [])];
		return { head: [{ t: r.id, s: "code" }, { t: `  ${r.title ?? r.id}` }], meta, sub, tone: state?.s ?? null, facts: [
			facts[0], ["Role", [{ t: r.role ?? "unknown" }], "head"], ["Model", model ? [{ t: model, s: "code" }] : unknown, "head"], ["Project", [{ t: repo.name }], "head"], ...facts.slice(1),
			["Cost", typeof r.omp?.cost === "number" ? [{ t: cost(r.omp), s: "mono" }] : unknown, "tile"], ["Worktree", r.end ? endedWorktree(r.wt) : r.wt ? [{ t: homePath(r.wt), s: "path" }] : unknown, "kv"],
			...(b ? [["Issue spend", [{ t: b.spentText }], "kv"], ...(b.limit == null ? [] : [["Issue limit", [{ t: b.limitText, s: BUDGET_TONE[b.state] }], "kv"]])] : []),
		], agent, stage, lifecycle: lifecycleOf(stage), ...(tools && { tools, trace: traceOf(tools) }), ...(running && { live: liveOf(r.reported) }), history: issueHistory(s?.issues?.[r.id] ?? [], agent ? { ...r, outcome: facts[0][1] } : null, now) };
	};
	const sections = repos.map((repo) => {
		const { dir, name, dirs = [dir], status: freshRead, last = null, error: readError, waiting: w = null, waitingError = null, listed = false, setup = null, wanted = false, feed = [], update = false, issues = null, issuesError = null } = repo;
		issuesOf(repo, issues, issuesError);
		// a status (fresh or kept) of the wrong shape is no read at all: the repo shows as an error section, as for `error`
		const badFresh = freshRead ? statusShapeError(freshRead) : null, badLast = last?.status ? statusShapeError(last.status) : null;
		const fresh = badFresh ? null : freshRead, error = readError ?? badFresh ?? (fresh ? null : badLast);
		const entries = (Array.isArray(feed) ? feed.filter((e) => e && typeof e === "object") : []).map((e) => (typeof e.level === "string" ? e : { ...e, level: "info" }));
		const read = fresh ?? (badLast ? null : last?.status) ?? null;
		// the shape statusShapeError can't check: the lists' elements, and slots that isn't a count
		const s = read && { ...read, active: rowsOf(read.active), pending: rowsOf(read.pending), recent: rowsOf(read.recent), waitingOnYou: rowsOf(read.waitingOnYou), slots: Number.isFinite(read.slots) ? read.slots : null };
		const partialRepo = Boolean(fresh && (error || fresh.unreadable?.length));
		for (const r of s?.active ?? []) if (agents[r.tab] === "waiting_input") inputs.set(r, inputOf(r, Boolean(fresh) && !partialRepo));
		if (partialRepo) partial.push(name); else if (!s && error) unavailable.push(name);
		const staleAt = !fresh && s ? last.at : null;
		// a stopped, unwanted loop whose last start failed (status startError, kept only while no loop runs): its own state,
		// Retry in Start's place, a toast, and the block's error status
		const failedStart = !wanted && s?.running === false && s.startError ? s.startError : null;
		if (failedStart) startFailed.push(name);
		if (staleAt !== null && (oldest === null || staleAt < oldest.at)) oldest = { at: staleAt, name };
		const stale = staleAt !== null ? `stale · updated ${ago(now, staleAt, { secs: true })}` : null;
		// Start: a listed, set-up project whose loop is known to be stopped and that the plugin isn't starting
		// (wanted: it keeps the loop running, so a stopped one is about to start).
		const canStart = listed && !setup && !error && !wanted && (s ? s.running === false : true);
		// the card's action row: primary first, danger (Stop) last; Remove is the card's own and follows them
		const lead = failedStart && canStart ? [{ act: "retry-start", label: "Retry", variant: "primary" }]
			: canStart ? [{ act: "start", label: "Start", variant: "primary" }] : listed && setup ? [{ act: "setup", label: "Set up", variant: "primary" }] : [];
		const tail = [...(wanted && !s?.running ? [{ act: "unwant", label: "Cancel start", variant: "default" }] : []), ...(listed ? [] : [{ act: "add", label: "Add", variant: "default" }])];
		const ctlButton = (c) => ({ act: c.act, label: c.label, variant: c.confirm ? "danger" : "default", control: true });
		const buttonsOf = (ctl) => [...lead, ...ctl.filter((c) => !c.confirm).map(ctlButton), ...tail, ...ctl.filter((c) => c.confirm).map(ctlButton)];
		const loopState = s?.running ? (s.draining ? "draining" : s.paused ? "paused" : "running") : s?.running === null ? "unknown"
			: error ? "error" : setup ? "not set up" : wanted ? "starting" : failedStart ? "failed" : "stopped";
		const staleText = (t) => (stale || partialRepo ? `${t} (${stale ? "stale" : "partial"})` : t);
		const stateCell = { dot: stale || partialRepo ? "muted" : LOOP_DOT[loopState], text: staleText(loopState) };
		// error is one line per problem; tower.js gives a stale read's unreadable files as "Unreadable state: <path>" lines
		const unread = "Unreadable state: ";
		const errors = [...(error ? error.split("\n").map((l) => (l.startsWith(unread) ? problem("Unreadable state:", null, dir, l.slice(unread.length)) : problem("", l, dir))) : []),
			failedStart && problem("The loop exited at startup: ", failedStart.error, dir),
			...(s?.unreadable ?? []).map((f) => problem("Unreadable state:", null, dir, f)), waitingError && problem("Can't list what's waiting on you: ", waitingError, dir)].filter(Boolean);
		// Needs you: a project with no fresh read is one unknown row, never its stale rows or an all-clear; a
		// partial read or a failed waiting list adds one beside what was read.
		const unreadAll = !fresh && error ? error.split("\n")[0] : null;
		const cant = unreadAll ?? (partialRepo ? (error ? error.split("\n")[0] : `${unread}${fresh.unreadable[0]}`) : waitingError ? `Can't list what's waiting on you: ${waitingError}` : null);
		if (cant) need(`unknown ${dir}`, 4, `unknown ${dir}`, NEED.unknown, dir, name, null, cant, NaN, { disabled: "Nothing here can be answered until its next read succeeds." });
		const waiting = rowsOf(w);
		// what this repo's reads call each issue: Needs you and Feed rows and the toasts name an issue by it
		const titles = new Map([...(s?.recent ?? []), ...(s?.active ?? []), ...(s?.pending ?? []), ...(s?.waitingOnYou ?? []), ...waiting].filter((r) => r.title).map((r) => [r.id, r.title]));
		const replyable = []; // this project's question targets: each card's Unblock with agent, and Walk me through all N once there are two
		for (const i of waiting) {
			const from = i.question ? [i.question.author, ago(now, Date.parse(i.question.at))].filter(Boolean).join(" · ") : "";
			const question = i.question?.body ?? null, id = `ask ${dir}#${i.id}`; // the prefix, not the "#": a project's dir may hold one
			const ask = Array.isArray(i.ask?.options) && typeof i.ask.decision === "string" ? i.ask : null, said = i.reason?.body ?? null;
			// a pending proposed change to the guarded files (roundhouse waiting's `proposal`): its row, like a question's, carries
			// the files and the diff, which the card shows beside its Approve and Reject
			const p = Array.isArray(i.proposal?.files) && typeof i.proposal.diff === "string" ? i.proposal : null;
			// a tracker ticket's mirror (roundhouse waiting's `source`, its key): Plan with agent, not Unblock with agent
			const mirror = typeof i.source === "string" ? i.source : null;
			const key = `${p ? "proposal" : "question"} ${i.id} ${i.title} ${question}`;
			// the same issue (two clones of one kata project) is one question, replied to from the first
			if (!unreadAll && !needed.has(key)) {
				questions++;
				const at = Date.parse(i.question?.at ?? p?.at), who = i.question?.author ?? p?.by ?? null;
				need(key, 0, id, p ? NEED.proposal : NEED.question, dir, name, { id: i.id, title: i.title }, ask?.decision ?? question ?? (p ? `proposes a change to ${p.files.join(", ")}` : i.why ?? "no question asked"), at,
					{ meta: [name, who, ago(now, at) && `${p && !question ? "proposed" : "asked"} ${ago(now, at)}`].filter(Boolean).join(" · "), author: who, body: question });
				targets[id] = { dir, id: i.id, pane: null, evidence: evidenceAt(repo, i.id), evidenceShown: homePath(evidenceAt(repo, i.id)), hasEvidence: Boolean(repo.evidence?.(i.id)), ...(mirror ? { plan: mirror } : {}),
					asked: null, alert: null, reason: null, clear: null, question, ask, said, from, ...(p ? { proposal: proposalOf(p, i.id, now) } : {}),
					detail: { head: [{ t: i.id, s: "code" }, { t: `  ${i.title ?? i.id}` }], meta: `${name} · waiting on you`,
						facts: [["Project", [{ t: name }]], ...(mirror ? [["Ticket", [{ t: mirror, s: "mono" }]]] : []), ["Asked", from ? [{ t: from, s: "mono" }] : unknown], ...(i.why ? [["Why", [{ t: i.why }]]] : []),
							...(p ? [["Proposes", [{ t: p.files.join(", "), s: "mono" }]], ...(p.branch ? [["Branch", [{ t: p.branch, s: "mono" }]]] : [])] : [])], agent: null,
						history: issueHistory(s?.issues?.[i.id] ?? [], null, now) } };
				// a proposal alone is approved, not replied to, and a mirror is planned (src/unblock.js takes the same ones)
				if (!mirror && (question || !p)) replyable.push(targets[id]);
			}
		}
		for (const t of replyable) t.unblock = replyable.length;
		// a live approval Tern lists as waiting (its own needs-you card and system notification announce it) is quiet: seen,
		// never toasted, even once it resolves; one with no native coverage (its tab gone, no agent listed) still toasts
		const native = (e) => e.kind === "approval" && (s?.active ?? []).some((r) => r.id === e.issue && agents[r.tab] === "waiting_input");
		for (const e of entries.slice(0, ALERTS)) {
			if (e.level === "alert") alerted.push({ key: `alert ${dir} ${e.time} ${e.text}`, dir, level: "error", text: `${name}: ${e.text}`, sub: titles.has(e.issue) && !e.text.includes(titles.get(e.issue)) ? titles.get(e.issue) : "", ...(native(e) && { quiet: true }) });
		}
		// a timeline line per entry (feedRow): its kind's icon and tone, the issue and its title, its time and day
		// keyed by its time and its place among the entries of the same time, counted from the oldest, so a new entry never
		// renames an older one (the preview's native rows keep their elements: shellFeedOf)
		const sameTime = new Map(), keys = [];
		for (let i = entries.length - 1; i >= 0; i--) {
			const t = typeof entries[i].time === "string" ? entries[i].time : "undated", n = sameTime.get(t) ?? 0;
			sameTime.set(t, n + 1);
			keys[i] = n ? `${t}#${n}` : t;
		}
		entries.forEach((e, i) => fed.push({ at: Date.parse(e.time), row: { ...feedRow(e, `feed ${dir} ${i}`, dir, titles.get(e.issue), now), key: keys[i] } }));
		const waitingItems = waiting.map((i) => ({ kind: "issue", issue: i.id, title: i.title, why: carlyCap(i.why || "waiting on you"), question: carlyCap(i.question?.body) }));
		const loopOf = (busy, sessionItems) => listed && carly.push({ project: name, dir, state: loopState, busy, slots: s?.slots ?? null, needsYou: [...sessionItems, ...waitingItems] });
		// the loop's clock ("14:32  ") leads most entries; the age says it, first, so a cut cell keeps it.
		// The newest valid event naming the issue since this run started; a bad date or an older run's is skipped.
		// A session's own reported state (status.js's reported) is current, so it comes first.
		const activity = (r) => {
			if (r.reported) return [{ t: reportedText(r.reported, now) }];
			let e = null, at = -Infinity;
			for (const c of entries) {
				const t = Date.parse(c.time);
				if (c.issue === r.id && Number.isFinite(t) && t >= r.start && t > at) { e = c; at = t; }
			}
			return e ? [{ t: ago(now, at, { secs: true }) && `${ago(now, at, { secs: true })} · `, s: "muted" }, { t: e.text.replace(/^\d\d:\d\d\s+/, "").replace(/\s+/g, " ") }]
				: [{ t: "no recorded activity", s: "muted" }];
		};
		// the Overview's row: Project, State, Sessions, Queue, Main, Needs you, Check, each count the length of that list (its
		// Sessions tab's selectable rows, its loop's ready issues, its Needs you rows). Its
		// name stays plain text: every row there is a project, and a tag's padding would hide State in a narrow block. Check:
		// the full check's typical run time (the median of its last 20 runs, status times.full), its average wait in line,
		// and `slower` while checkTimes marks it; empty with no run recorded.
		const fullTimes = s?.times?.full, recent = fullTimes?.last20;
		const checkCell = recent?.runs ? [{ t: dur(recent.median), s: "mono" }, ...(recent.wait === null ? [] : [{ t: ` · wait ${dur(recent.wait)}`, s: "muted" }]), ...(fullTimes.slower ? [{ t: " · slower", s: "warning" }] : [])] : "";
		const projectRow = (stateShown, sessions, queue, mainCell, needCount) => ({ id: `project ${dir}`, cells: fitRow([name, stateShown, sessions, queue, mainCell, String(needCount), checkCell], PROJECT_W) });
		// its Overview card: the state as the card's status chip where one says it (running; failed and error as Failed), else
		// as a badge (none for stopped: its Start says so), toned error while its main fails, the needs-you badge, folded
		// while no loop runs and no session does, and its "…" menu: the loop controls, Slots… for a live loop, Open, then
		// Remove for a listed one. The body (null with no read): its slot meter, main, queue and check figures, then its
		// running sessions' row ids.
		const cardOf = (shown, ctl, body) => {
			const chip = stale || partialRepo ? null : CARD_CHIP[shown.text] ?? null;
			const n = needsOf(dir);
			return { status: chip, badge: chip || shown.text === "stopped" ? null : { text: shown.text, tone: shown.dot }, tone: body?.main.text === "failing" && !stale && !partialRepo ? "error" : null,
				needs: n ? plural(n) : null, collapsed: !body?.sessions.length && !s?.running,
				menu: [...ctl.map((c) => ({ id: c.act, label: c.confirm ? `${c.label}…` : c.label, ...(c.confirm ? { danger: true } : {}) })), ...(body?.live ? [{ id: "slots", label: "Slots…" }] : []), ...(ctl.length ? ["-"] : []),
					{ id: "open", label: "Open" }, ...(listed ? [{ id: "remove", label: "Remove", danger: true }] : [])],
				meter: body?.meter ?? null, main: body?.main ?? null, queue: body?.queue ?? null, check: body?.check ?? null, sessions: body?.sessions ?? [] };
		};
		if (!s) {
			loopOf(0, []);
			// no read: its page says only the state it shows, and the rail the same
			const tone = stateCell.dot;
			return { dir, dirs, path: homePath(dir), name, listed, setup, startable: canStart, update: false, source: null, sync: null, issues, issuesError, row: projectRow(stateCell, "", "", "", needsOf(dir)), buttons: buttonsOf([]), facts: [], rows: [], errors, controls: [], live: null, landed: null, waiting: 0, card: cardOf(stateCell, [], null),
				page: { badge: { text: stateCell.text, tone }, stats: [{ label: "Slots", value: "?", sub: "not read" }, { label: "Main", value: "unknown", tone: "muted" }] }, rail: { detail: stateCell.text, tone } };
		}
		const active = [...s.active].sort((a, b) => !needs(a) - !needs(b) || a.start - b.start);
		const needing = active.filter(needs).length;
		// a stale read is what was, not what is: its loop counts in no total
		const inTotals = Boolean(fresh && s.running);
		// more sessions than slots: `roundhouse --slots N` lowered the count and the excess drains as they end
		const shrinking = Boolean(s.running) && Number.isFinite(s.slots) && active.length > s.slots;
		const busyText = `${active.length}/${s.slots ?? "?"}`, shrinkNote = { t: "  shrinking", s: "muted" };
		loopOf(active.length, active.filter(needs).map((r) => ({ kind: "session", issue: r.id, title: r.title ?? r.id, role: r.role, pane: r.tab ? Number(r.tab) : null,
			why: carlyCap(r.alert ? ALERT_STATE[r.alert]?.text ?? r.alert : CARLY_WHY[inputs.get(r)]), question: inputs.get(r) === "ask" ? carlyCap(asked[r.tab]) : null })));
		if (inTotals) { busy += active.length; slots += s.slots ?? 0; loops++; }
		if (listed) { ranToday.running.push(...s.active); ranToday.finished.push(...(s.recent ?? [])); }
		// a session's alert from the loop's watch (approval, stuck, provider), its agent's question, a blocked run: while they hold
		if (!unreadAll) {
			for (const r of active) if (needs(r)) {
				const at = Date.parse(r.reported?.activity ?? ""), since = Number.isFinite(at) ? at : r.start;
				const kind = inputs.get(r), [look, why] = r.alert ? [NEED.alert, ALERT_WHY[r.alert]] : kind === "ask" ? [NEED.asks, asked[r.tab] || "waiting for an answer"] : kind === "approval" ? [NEED.approval, ALERT_WHY.approval] : [NEED.waiting, WAITING_WHY];
				need(`run ${r.runId}`, r.alert ? 2 : 1, `run ${r.runId}`, look, dir, name, { id: r.id, title: r.title }, why, since,
					{ meta: [name, r.role, ago(now, since) && `waiting ${ago(now, since, { bare: true })}`].filter(Boolean).join(" · "), author: [r.id, r.role].filter(Boolean).join(" "), body: !r.alert && kind === "ask" ? asked[r.tab] : null });
			}
			for (const r of s.pending) need(`run ${r.runId}`, 3, `run ${r.runId}`, NEED.blocked, dir, name, { id: r.id, title: r.title }, r.reason ?? r.lockPending ?? r.state, r.start, { meta: [name, r.role].filter(Boolean).join(" · ") });
		}
		const repair = s.main.repair?.issue;
		// roundhouse verify's checks: a session's shows on its row, main's on main, and the rest (another repo's too, in
		// machine scope, named by its repo) as their own rows.
		const verify = s.verify ?? { concurrent: 1, holders: [], waiting: [] }, holders = verify.holders;
		const elapsed = (r) => Math.max(0, now - r.since);
		const tone = (r) => elapsed(r) > CHECK_WARNING ? "warning" : "info";
		const own = (r) => !repoPrefix(r, verify.common);
		const short = (r) => `${repoPrefix(r, verify.common)}${r.issue ?? r.for}`;
		const held = verifyHeld(verify, (h) => `${short(h)} (${verifyTime(h, now)})`);
		const holdText = (h) => `runs the check · ${verifyTime(h, now)}`;
		const waitText = (w) => `waits for the check, ${inLine(w.position)} · ${verifyTime(w, now)} · ${held}`;
		const sessionWait = (r) => verify.waiting.find((w) => w.session && w.session === r.session);
		const sessionHold = (r) => holders.find((h) => h.session && h.session === r.session);
		const mainHold = holders.find((h) => !h.session && h.for === MAIN_CHECK && own(h));
		const mainWait = s.checking ? verify.waiting.find((w) => !w.session && w.for === MAIN_CHECK && own(w)) : null;
		const otherWaits = verify.waiting.filter((w) => w !== mainWait && !s.active.some((r) => sessionWait(r) === w));
		const otherHolds = holders.filter((h) => h !== mainHold && !s.active.some((r) => sessionHold(r) === h));
		const longest = verify.waiting.reduce((a, b) => !a || b.since < a.since ? b : a, null);
		const checkSummary = [
			...(holders.length ? [holders.map((h) => `${short(h)} ${verifyTime(h, now)}`).join(", ")] : []),
			...(longest ? [`${verify.waiting.length} waiting, longest ${verifyTime(longest, now)}`] : []),
		].join(" · ");
		const [mainWord, main] = mainHold ? ["checking", { t: `main · ${holdText(mainHold)}`, s: tone(mainHold) }]
			: mainWait ? ["checking", { t: `main ${waitText(mainWait)}`, s: tone(mainWait) }]
			: s.checking ? ["checking", { t: `checking ${s.checking.slice(0, 8)}`, s: "info" }]
			: repair || s.main.status === "fail" ? ["failing", { t: `main failing${repair ? ` · repair ${repair}` : ""}`, s: "error" }]
			: s.main.status === "ok" ? ["ok", { t: "main ✓ ok", s: "success" }] : ["not verified", { t: "main not verified", s: "muted" }];
		if (inTotals && main.s === "error") failing.push({ name, why: repair ? `${name} · repair ${repair}` : name });
		const run = s.budget?.run;
		const ctl = s.running ? controls(name, s, active, listed) : [];
		// tower.js's update: the loop runs older code than this install; it runs the new code only from its next start,
		// which Restart is for a listed project's loop (towerView's all.update restarts each one that has it)
		const restartable = ctl.some((c) => c.act === "restart"), runsIt = restartable ? "Restart runs it" : "Stop, then Start, runs it";
		// the selected project's card: a kv of its loop's facts
		const facts = [
			...(update ? [["Update", [{ t: `installed; ${runsIt}`, s: "warning" }]]] : []),
			...(failedStart ? [["Start failed", [{ t: ago(now, failedStart.at, { secs: true }) || "unknown", s: "error" }]]] : []),
			["Slots", s.running ? [{ t: `${busyText} busy`, s: "mono" }, ...(shrinking ? [shrinkNote] : [])] : [{ t: s.running === null ? "loop unknown" : "loop not running", s: "muted" }]],
			// sessions a stopped loop left running: a loop adopts them when it starts
			...(s.running === false && active.length ? [["Without a loop", [{ t: `${active.length} running`, s: "warning" }]]] : []),
			["Main", [main]],
			// check durations, the main check's and other sessions' and repos' sharing its slots
			...(checkSummary ? [["Check", [{ t: checkSummary, s: [...holders, longest].some((r) => r && elapsed(r) > CHECK_WARNING) ? "warning" : "info" }]]] : []),
			// the full check's typical time, as its row's Check says, and what the slower mark compares
			...(recent?.runs ? [["Check time", [{ t: `${dur(recent.median)} median of ${recent.runs} run${recent.runs === 1 ? "" : "s"}${recent.wait === null ? "" : `, ${dur(recent.wait)} wait`}`, s: "mono" },
				...(fullTimes.slower ? [{ t: `  slower than the 20 before (${dur(fullTimes.before20.median)})`, s: "warning" }] : [])]]] : []),
			// publications whose push failed or never finished (status unpushed): they stay until a push carries them
			...(s.unpushed?.length ? [["Unpushed", [{ t: String(s.unpushed.length), s: "error" }]]] : []),
			// the project lock's holder (with a lock configured), infrastructure failures in a row, sessions this run finished
			...(s.lock ? [["Lock", [{ t: s.lock.holder ?? "free" }]]] : []),
			["Infra failures", [{ t: String(s.infra ?? 0), s: s.infra ? "error" : "mono" }]],
			...(s.running ? [["Done this run", [{ t: String(s.done ?? 0), s: "mono" }]]] : []),
			// with no run limit configured, only what was spent: no limit row or text
			...(run ? [["Run budget", [{ t: run.limit == null ? run.spentText : run.text, s: BUDGET_TONE[run.state] }]]] : []),
		];
		const loopSegment = { text: `${name} ${active.length}/${s.slots ?? "?"} busy`, icon: "repeat", command: "plugin.roundhouse.loops" };
		if (s.running) status.push({ dirs, segments: stale ? [{ ...loopSegment, tone: "muted" }, { text: stale, tone: "warning" }] : [
			loopSegment,
			{ text: main.t, tone: main.s },
			needing ? { text: `${plural(needing)}${needBreakdown(active.filter(needs).map(wants))}`, tone: "warning" } : { text: "none need you", tone: "muted" },
			{ text: partialRepo ? "partly read" : "updated just now", tone: partialRepo ? "warning" : "muted" },
		] });
		// muted for idle (nothing to do), warning for what wants you (approval, input), error for a failure to act on;
		// a stale or partly read row's state is what it was: its dot muted, never drawn as live
		const state = (r) => {
			const st = r.alert ? ALERT_STATE[r.alert] ?? { dot: "error", text: r.alert }
				: r.reported?.state === "retrying" ? { dot: "warning", text: "retrying" } // its provider fails; omp retries on its own
				: usageLimitOf(r.reported) !== null ? { dot: "info", text: "usage limit" } // waits for the provider's limit to reset, then continues on its own
				: sessionWait(r) ? { dot: tone(sessionWait(r)), text: "waiting for verification" }
				: sessionHold(r) ? { dot: tone(sessionHold(r)), text: "checking" }
				: agents[r.tab] === "waiting_input" ? WAITING_STATE[inputs.get(r)]
				: { working: { dot: "success", text: "working" }, idle: { dot: "muted", text: "idle" } }[agents[r.tab]]
				?? { dot: r.state === "running" ? "success" : "info", text: r.state };
			return stale || partialRepo ? { dot: "muted", text: `${st.text} (${stale ? "stale" : "partial"})` } : st;
		};
		for (const r of active) if (r.tab) {
			sessions[r.tab] = { project: name, issue: r.id, role: r.role, title: r.title ?? r.id };
			if (inputs.has(r)) wait[r.tab] = { input: inputs.get(r), run: r.runId, ask: inputs.get(r) === "ask" ? r.reported.ask.id : null, dir };
			sideSessions.push({ id: `run ${r.runId}`, dir, issue: r.id, title: r.title ?? r.id, role: r.role ?? null, state: state(r).text, tone: state(r).dot, pane: Number(r.tab) });
		}
		// a session's card: its facts, and its agent with cost and age, the age counting on while it runs
		const started = (r) => ["Started", r.start ? [{ t: ago(now, r.start, { secs: true }), s: "mono" }] : unknown, "tile"];
		const agentOf = (r, live) => ({ name: r.id, task: r.title ?? r.id, status: live && !stale && !partialRepo ? "running" : "parked", badges: [{ text: r.role, tone: r.role === "evaluator" ? "accent" : "info" }],
			stats: { ...(typeof r.omp?.cost === "number" ? { cost: r.omp.cost } : {}), ...(r.start ? { age: Math.max(0, now - r.start) } : {}) } });
		const stateFact = (st) => ["State", [{ t: st.text, s: st.dot }], "head"];
		// The lifecycle stage the reads can place; anything else is "unknown", never a guess. A session waiting for or
		// running a check is its generator's precheck (verify --pre) or its evaluator's merge (roundhouse merge's check).
		const stage = (r) => {
			if (["claiming", "claimed", "launching"].includes(r.state)) return "claimed";
			if (r.state !== "running" || !["generator", "evaluator"].includes(r.role)) return "unknown";
			if (sessionWait(r) || sessionHold(r)) return r.role === "generator" ? "precheck" : "merging";
			return r.role === "generator" ? "generator working" : "evaluator reviewing";
		};
		for (const r of s.active) target(`run ${r.runId}`, repo, r, r.tab ? Number(r.tab) : null, detailOf(repo, r, [stateFact(state(r)), started(r)], agentOf(r, true), stage(r), true));
		for (const r of s.pending) target(`run ${r.runId}`, repo, r, null, detailOf(repo, r, [stateFact({ dot: stale || partialRepo ? "muted" : "error", text: r.state }), started(r)], agentOf(r, false)));
		for (const r of s.recent ?? []) {
			finished.push({ repo, r });
			if (landedOf(r)) notices.push({ key: `main ${dir} ${r.runId}`, dir, level: "success", text: `${name}: ${r.id} reached main, ${pushOf(r.publish)[0]}`, sub: r.title ?? "" });
		}
		for (const p of s.unpushed ?? []) if (p.push === "failed") {
			notices.push({ key: `push ${dir} ${p.sha}`, dir, level: "error", text: `${name}: ${p.sha.slice(0, 8)} is on main but its push to ${p.remote} failed`, sub: `Retry: ${PUSH_RETRY}` });
		}
		if (update) notices.push({ key: `update ${dir} ${s.pid}`, dir, level: "info", text: `${name}: an update is installed`, sub: runsIt });
		if (failedStart) notices.push({ key: `start ${dir} ${failedStart.at}`, dir, level: "error", text: `${name}: the loop failed to start`, sub: String(failedStart.error ?? "").split("\n")[0] });
		for (const w of s.waitingOnYou ?? []) notices.push({ key: `human ${dir} ${w.id}`, dir, level: "info", text: `${name}: ${w.title ?? w.id} needs you`, sub: [w.title && w.id, w.why].filter(Boolean).join(" · ") });
		// issues whose pull request the loop follows (board merging): one toast each time one comes to wait for review
		const merging = rowsOf(s.merging).filter((m) => m.pr?.number), inReview = (m) => String(m.state).startsWith("waiting for review");
		const prLine = (m) => [`pull request #${m.pr.number}`, inReview(m) ? `${m.approvers?.length ? m.approvers.join(", ") : "anyone allowed to approve it"} can approve` : null, m.pr.url].filter(Boolean).join(" · ");
		for (const m of merging) if (inReview(m)) notices.push({ key: `review ${dir} ${m.id} ${m.pr.number}`, dir, level: "info", text: `${name}: ${m.title ?? m.id} waits for review`, sub: prLine(m) });
		// Idle slots are a placeholder nothing acts on: disabled (Tern sends nothing for it). Every free slot reads the same,
		// the loop's idle reason, else "Waiting for a ready issue": a free slot says nothing about the loop as a whole. Issues
		// held back by clash detection aren't slots: the project's `held` line names them, once, under its Sessions rows.
		const holds = (s.waits ?? []).map((w) => `${w.id} waits for ${w.with} (${w.why})`);
		const heldLine = holds.length ? `${holds.length} held back: ${holds.join("; ")}` : null;
		const idleReason = s.idle?.reason ?? null;
		// one placeholder per free slot, after the busy ones, so a loop's size and fullness read at a glance
		const idleRows = Array.from({ length: s.idle?.slots > 0 ? s.idle.slots : 0 }, (_, i) => ({ id: `idle ${dir} ${i + 1}`, disabled: IDLE_TIP,
			cells: [{ dot: "muted", text: "idle" }, "", "", "", full(idleReason ?? "free"), "", "", ""],
			agent: { name: "idle", task: idleReason ?? "Waiting for a ready issue", status: "idle" }, cols: { role: null, state: null, line: { text: "" } } }));
		// Each row also as an `agent` node's props (an Overview card draws them, host.luau): its issue id, its role and, unless
		// it is plain working, its state as badges, its title as the task, model, tool count, cost and age (the age counting
		// on while it runs) and the tool it runs now; its state's dot gives the glyph. And as a project's Sessions draws it,
		// in columns (cols): its role and state badges (null: none) and its second line (line: { tool } the tool a plain
		// working session runs now, else { text }: "Working…" without one, what a state means, a reason, or "").
		const AGENT_STATUS = { success: "running", error: "failed", muted: "idle" };
		const plain = (st) => st.text === "working" || st.text === "running";
		const sessionView = (st, a, line) => {
			const roleBadge = a.role ? { text: a.role, tone: a.role === "evaluator" ? "accent" : "info" } : null, stateBadge = plain(st) ? null : { text: st.text, tone: st.dot };
			return { agent: { name: a.name, task: a.task, status: stale || partialRepo ? "parked" : AGENT_STATUS[st.dot] ?? "pending",
				badges: [roleBadge, stateBadge].filter(Boolean), ...(a.model ? { model: a.model } : {}), ...(a.tool ? { tool: a.tool } : {}),
				stats: { ...(a.tools ? { tools: a.tools } : {}), ...(typeof a.cost === "number" ? { cost: a.cost } : {}), ...(Number.isFinite(a.start) ? { age: Math.max(0, now - a.start) } : {}) } },
				cols: { role: roleBadge, state: stateBadge, line: typeof line === "string" ? { text: line } : line } };
		};
		// the tool it runs now: its transcript's call in progress (its steps), else what its state file reports
		const toolNow = (r) => {
			const c = toolsOf(r, now)?.current;
			if (c) return { name: c.name, ...(c.target ? { intent: c.target } : {}), age: c.ran };
			const t = r.reported?.tool;
			const cmd = t?.command?.split("\n")[0].trim();
			return t?.name ? { name: t.name, ...(cmd ? { intent: cmd } : {}), ...(Number.isFinite(Date.parse(t.since)) ? { age: Math.max(0, now - Date.parse(t.since)) } : {}) } : null;
		};
		// a session's second line: the tool a plain working one runs, "Working…" without one; else what its state means
		// (the state badge names it): an alert's why, its check's place, the question it asks, its provider's retry or limit
		const sessionLine = (r, st) => {
			if (stale || partialRepo) return st.text;
			if (plain(st)) return toolNow(r) ? { tool: toolNow(r) } : "Working…";
			const w = sessionWait(r), h = sessionHold(r);
			if (r.alert) return ALERT_WHY[r.alert] ?? st.text;
			if (r.reported && (r.reported.state === "retrying" || usageLimitOf(r.reported) !== null)) return reportedText(r.reported, now);
			if (w || h) return w ? waitText(w) : holdText(h);
			if (agents[r.tab] === "waiting_input") return { ask: carlyCap(asked[r.tab]) || "waiting for an answer", approval: ALERT_WHY.approval }[inputs.get(r)] ?? WAITING_WHY;
			return agents[r.tab] === "idle" ? "its turn ended; nothing runs" : st.text;
		};
		const rows = [
			...active.map((r) => ({ id: `run ${r.runId}`, ...(toolsOf(r, now)?.current && { tool: toolsOf(r, now).current }), cells: [
				state(r), role(r.role), modelCell(r), r.id, sessionWait(r) || sessionHold(r) ? [{ t: `${r.title ?? r.id} · ${sessionWait(r) ? waitText(sessionWait(r)) : holdText(sessionHold(r))}`, s: tone(sessionWait(r) ?? sessionHold(r)) }] : full(r.title ?? r.id), activity(r), mins(now - r.start), cost(r.omp),
			], ...sessionView(state(r), { name: r.id, task: r.title ?? r.id, role: r.role, model: modelCell(r), cost: r.omp?.cost, start: r.start, tool: toolNow(r), tools: toolsOf(r, now)?.count }, sessionLine(r, state(r))) })),
			...idleRows,
			...otherHolds.map((h) => ({ id: `verify ${dir} ${h.pid}`, cells: [{ dot: stale || partialRepo ? "muted" : tone(h), text: "checking" }, "", "", own(h) ? h.issue ?? "" : "", [{ t: `${repoPrefix(h, verify.common)}${h.for} · ${holdText(h)}`, s: tone(h) }], "", verifyTime(h, now), ""],
				...sessionView({ dot: tone(h), text: "checking" }, { name: short(h), task: `${repoPrefix(h, verify.common)}${h.for}` }, holdText(h)) })),
			...otherWaits.map((w) => ({ id: `verify ${dir} ${w.pid}`, cells: [{ dot: stale || partialRepo ? "muted" : tone(w), text: "waiting for verification" }, "", "", own(w) ? w.issue ?? "" : "", [{ t: `${repoPrefix(w, verify.common)}${w.for} · ${waitText(w)}`, s: tone(w) }], "", verifyTime(w, now), ""],
				...sessionView({ dot: tone(w), text: "waiting for verification" }, { name: short(w), task: `${repoPrefix(w, verify.common)}${w.for}` }, waitText(w)) })),
			...s.pending.map((r) => ({ id: `run ${r.runId}`, cells: [
				{ dot: stale || partialRepo ? "muted" : "error", text: r.state }, role(r.role), modelCell(r), r.id, full(r.reason ?? r.lockPending ?? ""), "", r.start ? mins(now - r.start) : "", "",
			], ...sessionView({ dot: "error", text: r.state }, { name: r.id, task: r.title ?? r.id, role: r.role, model: modelCell(r), cost: r.omp?.cost, start: r.start }, r.reason ?? r.lockPending ?? "") })),
			// merging: no slot and nothing to act on here (disabled); its pull request's state, who can approve and its link
			...merging.map((m) => ({ id: `merging ${dir} ${m.id}`, disabled: MERGING_TIP, cells: [
				{ dot: stale || partialRepo ? "muted" : inReview(m) ? "warning" : "info", text: String(m.state).startsWith("not followed") ? "not followed" : m.state }, "", "", m.id, full(`${m.title ?? m.id} · ${prLine(m)}`), "", Number.isFinite(m.since) ? mins(now - m.since) : "", "",
			], ...sessionView({ dot: inReview(m) ? "warning" : "info", text: String(m.state).startsWith("not followed") ? "not followed" : m.state }, { name: m.id, task: m.title ?? m.id }, prLine(m)) })),
		];
		// a running, not draining loop's preview: the host reruns its dry run whenever key changes (slots, Pause or Resume, its sessions)
		const live = s.running && !s.draining && Number.isFinite(s.slots) ? { slots: s.slots, paused: Boolean(s.paused), key: [s.slots, Boolean(s.paused), ...active.map((r) => r.runId).sort()].join(" ") } : null;
		// the loop's picks: a running loop's only (a stopped one's would be a guess); its card's and row's queue figure
		const queued = s.running ? (s.queue?.ready ?? []).length : 0;
		// an installed update waiting for this loop's Restart is what its row's State says, over running, paused or draining
		const updateReady = Boolean(update && restartable);
		const stateShown = updateReady ? { dot: stale || partialRepo ? "muted" : LOOP_DOT["update ready"], text: staleText("update ready") } : stateCell;
		// its Project page: the state badge in its head, then the stats strip (Slots with the roles busy, Main, the full
		// check's median and wait, and Run budget only with a run limit configured); the rail's entry: busy/slots · state,
		// toned by main failing (error), else by the state's dot
		const roles = Object.entries(Object.groupBy(active, (r) => r.role ?? "session")).map(([r, list]) => `${list.length} ${r}${list.length === 1 ? "" : "s"}`);
		const mainTone = { failing: "error", ok: "success", checking: "info" }[mainWord] ?? "muted";
		const spent = run ? Math.round(((run.completed?.usd ?? 0) + (run.active?.usd ?? 0)) * 100) / 100 : 0;
		const stats = [
			{ label: "Slots", value: `${active.length} / ${s.slots ?? "?"}`, sub: [roles.length ? roles.join(" · ") : s.running ? "none busy" : s.running === null ? "loop unknown" : "loop not running", ...(shrinking ? ["shrinking"] : [])].join(" · ") },
			{ label: "Main", value: mainWord, tone: mainTone, ...(mainWord === "failing" ? { sub: repair ? `repair ${repair}` : "its check fails" } : mainWord === "checking" ? { sub: main.t.replace(/^main( ·)? /, "") } : {}) },
			recent?.runs ? { label: "Check", value: dur(recent.median), sub: `median of ${recent.runs}${recent.wait === null ? "" : ` · wait ${dur(recent.wait)}`}${fullTimes.slower ? " · slower" : ""}`, ...(fullTimes.slower ? { tone: "warning" } : {}) }
				: { label: "Check", value: "–", sub: "no check recorded" },
			...(run && run.limit != null ? [{ label: "Run budget", value: usd(spent), sub: `of ${usd(run.limit)} · ${Math.round((spent / run.limit) * 100)}%`, ...(BUDGET_TONE[run.state] !== "muted" ? { tone: BUDGET_TONE[run.state] } : {}) }] : []),
		];
		const railTone = stale || partialRepo ? "muted" : mainWord === "failing" ? "error" : stateShown.dot;
		// source: status's last sync pass of the project's source ({ at, ok, error, mirrors, since }), null without one;
		// sync: what the block's source line says of it ({ text, tone }: `Synced 2m ago` muted, or the failed pass's error)
		const src = s.source ?? null;
		const sync = !src ? null : src.ok === false ? { text: src.error || "the last sync failed", tone: "error" }
			: { text: src.ok ? `Synced ${ago(now, src.at, { secs: true }) || "just now"}` : "Not synced yet", tone: "muted" };
		return { dir, dirs, path: homePath(dir), name, listed, setup, startable: canStart, update: updateReady, source: src, sync, issues, issuesError, waiting: active.filter((r) => inputs.has(r)).length,
			row: projectRow(stateShown, String(active.length + s.pending.length), s.running ? String(queued) : "", [{ t: mainWord, s: main.s }], needsOf(dir)),
			// landed: issues that reached main per local day and hour (landedByHour); null when no read says (a status from before landings)
			buttons: buttonsOf(ctl), facts, rows, held: heldLine, errors, controls: ctl, live, landed: Array.isArray(s.landings) ? landedByHour(s.landings, now) : null,
			card: cardOf(stateShown, ctl, {
				meter: Number.isFinite(s.slots) ? { busy: active.length, slots: s.slots, text: `${busyText} busy` } : null,
				main: { text: mainWord, tone: mainTone }, queue: s.running ? queued : null,
				check: recent?.runs ? { text: dur(recent.median), tone: fullTimes.slower ? "warning" : "success", series: Array.isArray(fullTimes.series) ? fullTimes.series : [] } : null,
				sessions: [...active.map((r) => `run ${r.runId}`), ...idleRows.map((r) => r.id)], live: Boolean(live) }),
			page: { badge: { text: stateShown.text, tone: stateShown.dot }, stats }, rail: { detail: `${active.length}/${s.slots ?? "?"} · ${stateShown.text}`, tone: railTone } };
	});
	const endMs = (r) => Date.parse(r.end) || 0; // a record without `end` sorts last
	const dock = finished.sort((a, b) => endMs(b.r) - endMs(a.r)).slice(0, DOCK).map(({ repo, r }) => {
		const id = `done ${r.runId}`, outcome = outcomeOf(r), acc = r.handoff?.acceptance, ended = now - Date.parse(r.end);
		const commit = landedOf(r) && r.handoff?.commit ? { dot: pushOf(r.publish)[1], text: `${r.handoff.commit.slice(0, 8)} ${pushOf(r.publish)[0]}` } : "";
		const when = ended < 86_400_000 ? ago(now, Date.parse(r.end)) : String(r.end ?? "").slice(0, 10);
		target(id, repo, r, null, detailOf(repo, r, [["Outcome", [{ t: outcome, s: OUTCOME_TONE[outcome] ?? "muted" }], "kv"], ["Ended", [{ t: when, s: "mono" }], "kv"],
			...(acc?.total ? [["Criteria", [{ t: `${acc.closed}/${acc.total}`, s: "mono" }], "kv"]] : []),
			...(commit ? [["Commit", [{ t: commit.text.slice(0, 8), s: "mono" }, { t: commit.text.slice(8), s: commit.dot }], "kv"]] : [])], null, landedOf(r) ? "on main" : "unknown"));
		// a failed, blocked or tab-closed run: the report its sheet's Copy diagnostic report… reviews and copies (src/diagnostic.js)
		const report = diagnosticReport(r, { project: repo.name });
		if (report) targets[id].report = report;
		const tone = landedOf(r) ? "success" : BADGE_TONE[outcome] ?? "muted", ran = Date.parse(r.end) - Date.parse(r.start);
		const row = { id, dir: repo.dir, cells: fitRow([
			when, r.id, full(r.title ?? r.id), role(r.role), modelCell(r),
			{ dot: OUTCOME_TONE[outcome] ?? "muted", text: outcome },
			acc?.total ? `${acc.closed}/${acc.total}` : "", commit, cost(r.omp),
		], DOCK_W) };
		// as a running row's agent (same name, role and model), its state a finished one's glyph, the outcome a badge, the
		// run's length frozen as its timer; in Sessions' columns its second line says when it ended
		const roleBadge = r.role ? { text: r.role, tone: r.role === "evaluator" ? "accent" : "info" } : null;
		return { ...row, agent: { name: r.id, task: r.title ?? r.id, status: { success: "done", error: "failed" }[tone] ?? "aborted",
			badges: [...(roleBadge ? [roleBadge] : []), { text: outcome, tone }],
			...(modelCell(r) ? { model: modelCell(r) } : {}),
			stats: { ...(typeof r.omp?.cost === "number" ? { cost: r.omp.cost } : {}), ...(ran >= 0 ? { took: ran } : {}) } },
			cols: { role: roleBadge, state: { text: outcome, tone }, line: { text: when ? `ended ${when}` : "" } } };
	});
	// The one counting rule: a number that says what needs you counts Needs you rows, each condition once (two clones'
	// question is one row) and only where it's drawn (a stale or unreadable project has only its unknown row), leaving
	// out the disabled unknown rows as Sessions leaves out idle ones. The Needs you tab counts all of them, the title
	// says the same number, and so does the Needs you tile, its sub splitting it by kind (NEED's order). A project's row
	// counts its own.
	const counted = [...needed.values()].filter(({ row }) => !row.disabled);
	const byKind = Object.groupBy(counted, (n) => n.kind);
	const kinds = Object.values(NEED).map(([kind]) => kind).filter((k) => byKind[k]).map((k) => `${byKind[k].length} ${NEED_PLURAL[k][byKind[k].length === 1 ? 0 : 1]}`);
	const title = ["Roundhouse", ...(slots ? [`${busy}/${slots} busy`] : []), ...(counted.length ? [plural(counted.length)] : [])].join(" · ");
	const count = (n, what) => `${n} ${what}${n === 1 ? "" : "s"}`;
	const projects = repos.filter((r) => r.listed).length;
	const bad = [...partial, ...unavailable];
	const head = { meta: `${count(projects, "project")} · ${count(loops, "loop")} running`, error: outage,
		updated: [oldest && `stale · ${oldest.name} updated ${ago(now, oldest.at, { secs: true })}`, bad.length && `${oldest ? "" : "partial · "}${bad.join(", ")} not fully read`,
			outage && !oldest && "unavailable · no data read yet"].filter(Boolean).join(" · ") || "updated just now",
		stale: Boolean(oldest || bad.length || outage) };
	const spent = spentToday(ranToday.running, ranToday.finished, now);
	const spentSub = `${count(spent.sessions, "session")}${spent.unknown ? ` · ${spent.unknown} cost${spent.unknown === 1 ? "" : "s"} unknown` : ""}`;
	const stats = projects ? [
		{ label: "Busy", value: `${busy}/${slots}`, sub: `${count(loops, "loop")} running` },
		{ label: "Needs you", value: String(counted.length), sub: kinds.length ? kinds.join(" · ") : "nothing waits", ...(counted.length ? { tone: "pending" } : {}) },
		failing.length ? { label: "Main", value: `${failing.length} failing`, sub: failing.map((f) => f.why).join(", "), tone: "error" } : loops ? { label: "Main", value: "all ok", tone: "success" } : { label: "Main", value: "none running" },
		{ label: "Spent today", value: spent.text, sub: spentSub },
	] : null;
	// what the block tells Tern (host.luau's cx:status): an error, nothing otherwise. Never `blocked` (Tern reads it as an
	// agent needing you and pushes that to a paired phone) and never `working` (Tern asks before closing a working or
	// blocked pane, and the headless loops outlive the block). Issues waiting on your reply are the block's Needs you.
	const broken = [...startFailed.map((n) => `${n}: the loop exited at startup`), ...failing.map((f) => `${f.name}: main fails its check`)];
	const waits = questions ? `${count(questions, "issue")} wait${questions === 1 ? "s" : ""} on your reply` : null;
	const blockStatus = broken.length ? { state: "error", msg: [...broken, waits].filter(Boolean).join(" · ") } : null;
	// The head's all-actions (Start all, Stop all, Restart all) and the update notice: each acts on every listed project
	// it applies to (dirs), and the block runs that project's own action for each (Start loop at its kept slots, the Stop
	// choice picked, Restart), one at a time per project, so one that fails leaves the others acted on. none: why the
	// button is disabled when it applies to none. update: the loops running older code than this install that Restart
	// can restart, null when there are none.
	const dirsWith = (ok) => sections.filter((s) => s.listed && ok(s)).map((s) => s.dir);
	const offers = (act) => dirsWith((s) => s.controls.some((c) => c.act === act || c.confirm?.choices.some((x) => x.act === act)));
	const loopCount = (n) => `${n} loop${n === 1 ? "" : "s"}`;
	const stops = offers("stop-now"), finishing = dirsWith((s) => s.controls.some((c) => c.confirm?.choices.some((x) => x.act === "stop"))), updates = sections.filter((s) => s.listed && s.update);
	const stopping = stops.reduce((n, dir) => n + (sections.find((s) => s.dir === dir).controls.find((c) => c.confirm)?.confirm.running ?? 0), 0);
	const all = {
		start: { act: "start", label: "Start all", dirs: dirsWith((s) => s.startable), none: "No stopped project to start" },
		stop: { act: "stop", label: "Stop all", dirs: stops, none: "No loop is running", confirm: { head: `Stop ${loopCount(stops.length)}?`,
			lead: stopping ? `${stopping === 1 ? "1 session is" : `${stopping} sessions are`} running across them.` : "No session is running.", running: stopping, choices: [
			{ act: "stop-now", label: "Stop now", dirs: stops, danger: true, what: "Each exits at once; its running sessions keep running without a loop, and its next start picks them up." },
			...(finishing.length ? [{ act: "stop", label: "Let them finish", dirs: finishing, what: "Each starts nothing new, lets its running sessions finish first, then exits." }] : []),
		] } },
		restart: { act: "restart", label: "Restart all", dirs: offers("restart"), none: "No loop is running" },
		update: updates.length ? { act: "restart", text: `Update ready: restart ${loopCount(updates.length)}`, sub: updates.map((s) => s.name).join(", "), label: "Restart", dirs: updates.map((s) => s.dir) } : null,
		// today's spend ("$14.20", "$14.20+" when some cost is unknown) and the sessions it covers, from local midnight
		spent: { ...spent, sub: spentSub },
	};
	// Right-click menus. Tern (0.9.16) takes a table row's menu as action names only, labelled from the name
	// (show-tab reads Show tab): no keys, disabled rows or danger tone, so an action its key can't run on that row is
	// left out. menuKeys maps each name to the key the block runs on the row (`reply` selects it, showing its reply or
	// answer field), so a choice does exactly what its key does. The loop actions act on the loop p and s act on: the
	// row's section's running loop, none when that project has no running loop.
	const running = sections.filter((s) => s.controls.length);
	const loopFor = (id) => running.find((s) => s.rows.some((r) => r.id === id)) ?? null;
	const showTab = (t) => (t?.pane != null ? ["show-tab"] : []);
	const targetActs = (t) => [...(t?.hasEvidence ? ["open-evidence"] : []), ...(t ? ["open-issue"] : [])];
	const loopActs = (s) => {
		const pause = s?.controls.find((c) => c.act === "pause" || c.act === "resume");
		const stop = s?.controls.some((c) => c.confirm?.choices.some((x) => x.act === "stop"));
		return [...(pause ? [`${pause.act}-loop`] : []), ...(stop ? ["stop-loop"] : [])];
	};
	const withMenu = (r, menu) => (r.disabled || !menu.length ? r : { ...r, menu });
	// the Overview draws Needs you one table per project, under its name: the list comes grouped by project in section
	// order (a stable sort keeps each project's own order), and its rows carry no project cell
	const place = new Map(sections.map((s, i) => [s.dir, i]));
	const byProject = (list) => list.toSorted((a, b) => place.get(a.dir) - place.get(b.dir));
	// the Sessions view's rows: every section's, in section order
	const rows = sections.flatMap((s) => s.rows.map((r) => withMenu({ ...r, dir: s.dir, cells: fitRow(r.cells, SESSION_W) },
		[...showTab(targets[r.id]), ...targetActs(targets[r.id]), ...loopActs(loopFor(r.id))])));
	// the Needs you view's: questions, agents asking, alerts, blocked runs, then projects that can't be read. Reply is
	// for a question or an agent waiting for input (its answer field).
	const needList = byProject([...needed.values()].sort((a, b) => a.rank - b.rank).map(({ row }) => row)).map((row) => {
		const t = targets[row.id];
		return withMenu(row, [...(row.id.startsWith("ask ") || t?.asked != null ? ["reply"] : []), ...(t?.unblock ? ["unblock-with-agent"] : []), ...(t?.plan ? ["plan-with-agent"] : []), ...showTab(t), ...(t ? ["open-issue"] : [])]);
	});
	// what the inbox draws under a question or proposal it shows (its answer controls), on its target: inboxAnswer's
	for (const row of needList) if (targets[row.id] && ["questions", "proposals"].includes(row.item.filter)) targets[row.id].inbox = inboxAnswer(targets[row.id], row.item);
	for (const [i, r] of dock.entries()) dock[i] = withMenu(r, targetActs(targets[r.id]));
	const menuKeys = { "show-tab": "enter", "open-evidence": "e", "open-issue": "i", "pause-loop": "p", "resume-loop": "p", "stop-loop": "s", reply: "reply", "unblock-with-agent": "unblock", "plan-with-agent": "plan" };
	const ids = Object.fromEntries([...rows, ...needList, ...dock, ...sections.map((s) => s.row), ...Object.values(issueViews).flatMap((v) => v.rows)].filter((r) => !r.disabled).map((r) => [r.id, true]));
	// the Feed view: newest first (an entry with a bad date last)
	fed.sort((a, b) => (b.at || 0) - (a.at || 0));
	const feedRows = fed.map((f) => f.row);
	// The block's two modes: the Overview (scope "all": every project's row and one Needs you across them) and Project mode
	// (scope a project's dir: Sessions, Needs you, Issues, Board and Feed, only that project's rows). A scope's label (also
	// a Needs you group's heading) is the project's name, with its parent folder when another project has the same name,
	// and its whole path (~ for HOME) when even that is shared.
	const tally = (key) => sections.reduce((m, s) => m.set(key(s), (m.get(key(s)) ?? 0) + 1), new Map());
	const parented = (s) => `${basename(dirname(s.dir))}/${s.name}`;
	const names = tally((s) => s.name), parents = tally(parented);
	const labelOf = (s) => (names.get(s.name) === 1 ? s.name : parents.get(parented(s)) === 1 ? parented(s) : homePath(s.dir));
	const scopes = [{ id: "all", label: "All projects" }, ...sections.map((s) => ({ id: s.dir, label: labelOf(s) }))];
	const own = (list, dir) => list.filter((r) => r.dir === dir);
	const byDir = (f) => Object.fromEntries(sections.map((s) => [s.dir, f(s)]));
	const feed = { size: FEED_PAGE, rows: byDir((s) => own(feedRows, s.dir)), charts: byDir((s) => landedCharts(s.landed)) };
	const recent = { size: DOCK_PAGE, empty: "No finished sessions yet", pages: byDir((s) => paged(own(dock, s.dir), DOCK_PAGE)) };
	// each project's lists as its Project mode draws them
	const scoped = byDir((s) => ({ rows: own(rows, s.dir), needs: own(needList, s.dir), issues: issueViews[s.dir], held: s.held }));
	// each scope's tabs, `empty` the line a table shows with no rows; a project's counts are what its Overview row says
	const selectable = rows.filter((r) => targets[r.id]);
	const neededRows = counted.map(({ row }) => row);
	const needsView = (list) => ({ id: "needs", label: "Needs you", count: list.length, empty: "Nothing needs you" });
	// The inbox (each scope's Needs you page): its head line (how many, the oldest's age) and its filters, each counting the
	// rows it shows by the same rule as the tab and the rail (All every counted row; a blocked run shows under All alone)
	const inboxOf = (list) => {
		const oldest = Math.min(...list.map((n) => n.at).filter(Number.isFinite));
		return { meta: list.length ? `${count(list.length, "item")}${Number.isFinite(oldest) ? ` · oldest ${ago(now, oldest, { bare: true })}` : ""}` : "Nothing needs you",
			filters: INBOX_FILTERS.map(([id, label]) => ({ id, label, count: id === "all" ? list.length : list.filter((n) => n.row.item.filter === id).length })) };
	};
	const inbox = { all: inboxOf(counted), ...byDir((s) => inboxOf(counted.filter((n) => n.row.dir === s.dir))) };
	const views = { all: [{ id: "projects", label: "Projects", count: sections.length }, needsView(neededRows)], ...byDir((s) => [
		{ id: "sessions", label: "Sessions", count: own(selectable, s.dir).length, empty: "Nothing is running" }, needsView(own(neededRows, s.dir)),
		{ id: "issues", label: "Issues", count: issueViews[s.dir].rows.filter((r) => !r.closed && !r.context).length, empty: "No open issues" },
		{ id: "board", label: "Board", count: issueViews[s.dir].board.reduce((n, c) => n + (c.id === "done" ? 0 : c.cards.length), 0), empty: "No open issues" },
		{ id: "feed", label: "Feed", count: own(feedRows, s.dir).length, empty: "No loop events yet" }]) };
	// The block's rail (its dropdown in a narrow block): Overview, Needs you with the count its page shows, then each
	// section by its scope label, its busy/slots · state, the needs-you count of its own page and its tone (main failing:
	// error, else its state's dot). An entry's id is what the block opens: "overview", "needs" or the project's dir.
	const shownCount = (n) => (n ? String(n) : "");
	const rail = [
		{ id: "overview", label: "Overview", icon: "home" },
		{ id: "needs", label: "Needs you", icon: "inbox", value: shownCount(neededRows.length), ...(neededRows.length ? { tone: "warning" } : {}) },
		...sections.map((s) => ({ id: s.dir, label: labelOf(s), detail: s.rail.detail, icon: "repeat", tone: s.rail.tone, value: shownCount(own(neededRows, s.dir).length) })),
	];
	// The block's status bar (host.luau's dock), in order; side "right" at its right edge. priority: as the block narrows,
	// the lowest drops first (the host's ? seg, the keys, ranks above them all, spend next); min: truncates down to it instead.
	const needN = neededRows.length;
	const bar = [
		{ key: "loops", icon: "repeat", text: `${count(loops, "loop")} running · ${busy}/${slots} busy`, priority: 2 },
		{ key: "needs", icon: "inbox", text: `${needN} need${needN === 1 ? "s" : ""} you`, ...(needN ? { tone: "warning" } : {}), act: "needs", priority: 3 },
		...(failing.length ? [{ key: "failing", icon: "x-circle", text: `main failing: ${failing.map((f) => f.name).join(", ")}`, tone: "error", priority: 4, min: "16ch" }] : []),
		{ key: "spent", side: "right", text: spent.usd === null ? "spend unknown" : `${spent.text} today`, title: all.spent.sub, priority: 5 },
		{ key: "updated", side: "right", icon: "clock", text: head.updated, ...(head.stale ? { tone: "warning" } : {}), priority: 1 },
	];
	const shown = toastOf([...alerted, ...notices], sections, seen);
	// The loop sessions whose agent waits for input, by pane (a waiting agent no loop session runs isn't one): the window's
	// Next waiting agent picks from it in this order. Tern's pane ids run to 1e13 and more: nothing here is sized by one.
	const waiting = Object.entries(sessions).filter(([pane]) => agents[pane] === "waiting_input")
		.map(([pane, s]) => ({ pane: Number(pane), project: s.project, issue: s.issue, role: s.role, title: s.title, ...(wait[pane] ?? { input: "unknown", run: null, ask: null, dir: null }), asked: wait[pane]?.input === "ask" ? asked[pane] ?? "" : "" })).sort((a, b) => a.pane - b.pane);
	// the window's Roundhouse: Find… list (findOf), handed over in kv tower
	const find = findOf(sections.map((s) => ({ dir: s.dir, name: labelOf(s), detail: s.rail.detail, sessions: own(sideSessions, s.dir), issues: issueLists[s.dir] ?? [] })));
	// the sidebar package's summary (sidebarOf): every list and text bounded, so the file host.luau writes stays small
	const reasons = new Map([...needed.values()].map((n) => [n.row.id, n.reason]));
	const sideNeeds = needList.filter((r) => !r.disabled).map((r) => ({ id: r.id, dir: r.dir, kind: r.item.kind, tone: r.item.tone, issue: r.item.issue, title: r.item.label, why: reasons.get(r.id), pane: targets[r.id]?.pane ?? null }));
	const totals = { loops, busy, slots, needs: needN };
	const sidebar = sidebarOf({ head, totals, label: (dir) => labelOf(sections.find((s) => s.dir === dir)),
		projects: sections.map((s) => ({ dir: s.dir, name: labelOf(s), detail: s.rail.detail, tone: s.rail.tone, needs: own(neededRows, s.dir).length, controls: s.controls.filter((c) => SIDEBAR_CONTROLS.includes(c.act)).map((c) => ({ act: c.act, label: c.label })) })),
		sessions: sideSessions, needs: sideNeeds });
	// the dashboard preview's model (shellOf): the Overview's figures, each project's card, page tiles, tabs and controls,
	// and the all-actions, bounded
	const shell = shellOf({ head, stats, bar, totals, all,
		projects: sections.map((s) => ({ dir: s.dir, dirs: (s.dirs ?? []).filter((d) => d !== s.dir), name: labelOf(s), path: s.path, detail: s.rail.detail, tone: s.rail.tone, needs: own(neededRows, s.dir).length, badge: s.page.badge,
			listed: s.listed, setup: s.setup, sync: s.sync,
			main: s.card.main, meter: s.card.meter, queue: s.card.queue, check: s.card.check && { text: s.card.check.text, tone: s.card.check.tone }, stats: s.page.stats,
			waiting: s.waiting, update: s.update, collapsed: s.card.collapsed, live: s.live, buttons: s.buttons.map((b) => shellButton(b, s.controls)),
			tabs: views[s.dir].map(({ id, label, count }) => ({ id, label, count })), sessions: own(sideSessions, s.dir).map(({ dir, ...x }) => x), issues: issuesKey(s.dir) })),
		needs: sideNeeds.map((n) => ({ ...n, project: labelOf(sections.find((s) => s.dir === n.dir)) })) });
	// each listed project's Issues, Sessions and Feed tabs for the preview's native pages (shellIssuesOf, shellSessionsOf,
	// shellFeedOf), by its files' key
	const shellIssues = Object.fromEntries(sections.map((s) => [issuesKey(s.dir), shellIssuesOf(issueViews[s.dir])]));
	const shellSessions = Object.fromEntries(sections.map((s) => [issuesKey(s.dir), shellSessionsOf(scoped[s.dir], own(dock, s.dir), targets)]));
	const shellFeed = Object.fromEntries(sections.map((s) => [issuesKey(s.dir), shellFeedOf(feed.rows[s.dir], feed.charts[s.dir], issueViews[s.dir].rows)]));
	// the preview's native Needs you inbox (shellNeedsOf): every scope's filters, the rows and what each one's item shows
	const shellNeeds = shellNeedsOf(inbox, needList, targets, (dir) => labelOf(sections.find((s) => s.dir === dir)));
	return { title, head, stats, all, bar, views, scopes, scoped, rows, needs: needList, inbox, sections, dock, recent, feed, targets, ids, menuKeys, keys: hintKeys(sections, dock, targets, sections.length > 0), notices: [...alerted, ...notices], toast: shown.toast, seen: shown.seen, rail,
		select: selection({ sections, rows, needs: needList, dock, scoped, recent, targets }), sessions, waiting, status, blockStatus, carly: { context: carlyContext(carly), loops: carly }, sidebar, shell, shellIssues, shellSessions, shellFeed, shellNeeds, find };
}

// What the window's Roundhouse: Find… picks from (towerView's find, kv tower's): every listed project in the block's
// order (projects: { dir, name (its scope label), detail (its rail's), sessions (sideSessions'), issues (issueTree's rows) }),
// each its project row, its running sessions with a tab, the loop's picks in pick order, then the open issues it holds
// back in --queue's order with why. A row: { id, kind (project | session | issue | more), dir, project (its name: the
// picker's group), label, detail, issue, pane (a session's tab) }. An issue row's id holds its project's dir and its
// detail leads with the project's name, so one id in two projects is two rows told apart. Each project lists at most
// FIND_ROWS sessions and issues, then a `more` row counting the rest (it opens the project's Issues tab); each text its
// first FIND_TEXT characters.
export const FIND_ROWS = 50;
const FIND_TEXT = 120;
export function findOf(projects) {
	const cap = (s) => (s.length > FIND_TEXT ? `${s.slice(0, FIND_TEXT - 1)}…` : s);
	return projects.flatMap(({ dir, name, detail, sessions, issues }) => {
		const project = cap(name), open = issues.filter((i) => !i.context && i.state !== "closed");
		const issueRow = (i, what) => ({ id: `issue ${dir} ${i.id}`, kind: "issue", dir, project, issue: i.id, label: cap(`${i.id} ${i.title ?? i.id}`), detail: cap(`${name} · ${what}`) });
		const rows = [
			...sessions.map((r) => ({ id: r.id, kind: "session", dir, project, issue: r.issue, pane: r.pane, label: cap(`${r.issue} ${r.title}`), detail: cap([name, r.role, r.state].filter(Boolean).join(" · ")) })),
			...open.filter((i) => i.queue != null).sort((a, b) => a.queue - b.queue).map((i) => issueRow(i, `#${i.queue} in queue`)),
			...open.filter((i) => i.held).sort((a, b) => a.held.at - b.held.at).map((i) => issueRow(i, `held: ${i.held.why}`)),
		];
		const more = rows.length - FIND_ROWS;
		return [{ id: `project ${dir}`, kind: "project", dir, project, label: project, detail: cap(detail ?? "") }, ...rows.slice(0, FIND_ROWS),
			...(more > 0 ? [{ id: `more ${dir}`, kind: "more", dir, project, label: `${more} more in ${project}`, detail: "opens its Issues tab" }] : [])];
	});
}

// What the roundhouse-sidebar package (sidebar/) draws, from the one file host.luau writes on each answer: head { updated,
// stale, error } (towerView's head), totals { loops, busy, slots, needs }, projects [{ dir, name (its scope label), detail
// (its rail's busy/slots · state), tone, needs, controls ([{ act, label }]: its loop's pause or resume and stop, as the dashboard
// offers them now; Restart isn't one)], sessions (each running session with a tab: { id (its Sessions row's id),
// dir, project, issue, title, role, state, tone, pane }), needs (the counted Needs you rows in their order: { id (its
// row's id), dir, project, kind, tone, issue, title, why, pane (its session's tab, else null) }) and groups, what the
// sidebar panel draws: one per project, in projects' order, that has a Needs you row or a running session ({ dir, name (its
// scope label), needs, sessions (its rows as the lists above, without dir and project), more (its rows left out) }).
// Rows fill the groups' lists in that order, each group's needs first, until SIDEBAR_ROWS are kept in all; a project whose
// rows are all left out has no group, more.groups counting them. projects, sessions and needs are the status bar popover's
// flat lists (an id is what the dashboard's `item` action selects). Each list keeps its first SIDEBAR_ROWS (more: how many
// each leaves out) and each text its first SIDEBAR_TEXT characters: issue titles and an agent's words have no bound of their own.
export const SIDEBAR_ROWS = 20;
const SIDEBAR_CONTROLS = ["pause", "resume", "stop"];
const SIDEBAR_TEXT = 120;
const sideCap = (s) => (typeof s !== "string" ? s ?? null : s.length > SIDEBAR_TEXT ? `${s.slice(0, SIDEBAR_TEXT - 1)}…` : s);
function sidebarOf({ head, totals, label, projects, sessions, needs }) {
	const capRow = (r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, k === "id" || k === "dir" ? v : sideCap(v)]));
	const list = (rows) => rows.slice(0, SIDEBAR_ROWS).map(capRow);
	const withProject = (r) => ({ ...r, project: label(r.dir) });
	let room = SIDEBAR_ROWS, hidden = 0;
	const groups = [];
	for (const { dir, name } of projects) {
		const own = (rows) => rows.filter((r) => r.dir === dir);
		const mine = [own(needs), own(sessions)], total = mine[0].length + mine[1].length;
		const [n, s] = mine.map((rows) => { const kept = rows.slice(0, room); room -= kept.length; return kept.map(({ dir: _d, project: _p, ...r }) => capRow(r)); });
		const kept = n.length + s.length;
		if (kept) groups.push({ dir, name, needs: n, sessions: s, more: total - kept });
		else hidden += total;
	}
	return { head: { updated: head.updated, stale: head.stale, error: sideCap(head.error ?? null) }, totals, projects: list(projects), sessions: list(sessions.map(withProject)), needs: list(needs.map(withProject)), groups,
		more: { projects: Math.max(0, projects.length - SIDEBAR_ROWS), sessions: Math.max(0, sessions.length - SIDEBAR_ROWS), needs: Math.max(0, needs.length - SIDEBAR_ROWS), groups: hidden } };
}

// What the roundhouse-sidebar package's dashboard preview (sidebar/dashboard.luau) draws, from the file host.luau writes on
// each answer beside the sidebar's: head (towerView's: meta, updated, stale, error), stats (the Overview's tiles, null with no
// project listed), bar (the dock's segments: key, icon, text, tone, side, as the block's), totals { loops, busy, slots, needs },
// projects [{ dir, dirs (its worktrees beside its checkout dir, whole: what a path an entry point names is matched to), name
// (its scope label), path, detail (its rail's busy/slots · state), tone (its rail's), needs (its count),
// badge ({ text, tone }: its state), main ({ text, tone } or null with no read), meter ({ busy, slots, text } or null), queue
// (its loop's ready issues while it runs, else null), check ({ text, tone } or null), stats (its page's tiles), tabs ([{ id,
// label, count }]: its Project mode's), sessions (its running sessions with a tab: { id, issue, title, role, state, tone,
// pane }), more (sessions left out), waiting (its sessions whose agent waits for input), update (an installed update waits
// for its Restart), collapsed (its card folds to its head: no loop and no session), live (the section's: { slots, paused,
// key } for a running, not draining loop, else null), buttons (its card's, shellButton's: { act, label, variant, confirm? }),
// issues (its Issues and Sessions files' key: shellIssuesOf, shellSessionsOf), listed (the block lists it: else a loop found
// running, which Add lists), setup (null once set up, else Set up's suggestions: { check, project, bound }) and sync (its
// source's last sync, { text, tone }, null with no source) }], all (the head's all-actions, as counts: { start, stop,
// restart: { label, count, none }, stop's confirm { head, lead, choices: [{ act, label, what, danger, count }] }, update:
// { text, sub, label, count } or null }) and needs (the counted Needs you rows, as the sidebar's, with project). Projects and
// needs keep their first SHELL_ROWS, each project's sessions its first SHELL_SESSIONS, each text its first SHELL_TEXT
// characters (ids, dirs and Set up's suggested check whole: they're what an event names or a field holds), more counting what each leaves out; a model still over
// SHELL_BYTES of JSON (long titles in many-byte characters) drops sessions, then needs, then projects from the end until it
// fits, counted the same. The window half reads the file at most SHELL_READ bytes: room for the model whatever the host's
// JSON encoder makes of those characters (\u escapes at most triple them), and no more.
export const SHELL_ROWS = 30, SHELL_SESSIONS = 8, SHELL_BYTES = 64 * 1024, SHELL_READ = 256 * 1024;
const SHELL_TEXT = 120;
const shellCap = (v, key) => (typeof v === "string" ? (key === "id" || key === "dir" || key === "check" || v.length <= SHELL_TEXT ? v : `${v.slice(0, SHELL_TEXT - 1)}…`)
	: Array.isArray(v) ? v.map((x) => shellCap(x, key === "dirs" ? "dir" : undefined)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shellCap(x, k)])) : v ?? null);
// A card button as the shell draws it: Stop's carries its confirm (its choices, each what it does), none of the flags a
// control runs (the host's own section has those).
const shellChoice = ({ act, label, what, danger, dirs }) => ({ act, label, what, danger: Boolean(danger), ...(dirs ? { count: dirs.length } : {}) });
function shellButton({ act, label, variant }, controls) {
	const c = controls.find((x) => x.act === act && x.confirm)?.confirm;
	return { act, label, variant, ...(c ? { confirm: { head: c.head, lead: c.lead, choices: c.choices.map(shellChoice) } } : {}) };
}
function shellOf({ head, stats, bar, totals, all, projects, needs }) {
	const counted = ({ label, dirs, none }) => ({ label, count: dirs.length, none });
	const allShown = { start: counted(all.start), restart: counted(all.restart),
		stop: { ...counted(all.stop), confirm: { head: all.stop.confirm.head, lead: all.stop.confirm.lead, choices: all.stop.confirm.choices.map(shellChoice) } },
		update: all.update && { text: all.update.text, sub: all.update.sub, label: all.update.label, count: all.update.dirs.length } };
	const shell = shellCap({ head: { meta: head.meta, updated: head.updated, stale: head.stale, error: head.error ?? null }, stats, bar: bar.map(({ key, icon, text, tone, side }) => ({ key, icon, text, tone, side })), totals, all: allShown,
		projects: projects.slice(0, SHELL_ROWS).map((p) => ({ ...p, sessions: p.sessions.slice(0, SHELL_SESSIONS), more: Math.max(0, p.sessions.length - SHELL_SESSIONS) })),
		needs: needs.slice(0, SHELL_ROWS), more: { projects: Math.max(0, projects.length - SHELL_ROWS), needs: Math.max(0, needs.length - SHELL_ROWS) } });
	const bytes = (x) => Buffer.byteLength(JSON.stringify(x));
	let over = bytes(shell) - SHELL_BYTES;
	for (const p of [...shell.projects].reverse()) {
		while (over > 0 && p.sessions.length) { over -= bytes(p.sessions.pop()) + 1; p.more++; }
	}
	while (over > 0 && shell.needs.length) { over -= bytes(shell.needs.pop()) + 1; shell.more.needs++; }
	while (over > 0 && shell.projects.length) { over -= bytes(shell.projects.pop()) + 1; shell.more.projects++; }
	return shell;
}

// A listed project's Issues and Board tabs as the dashboard preview's native tree, columns and issue sheet draw them
// (sidebar/issues.luau, sidebar/board.luau), from issueView's: { statuses, doneDays, error (the issues read's, or absent),
// rows, orders, board, hidden, more }, written as issues-<key>.json beside shell.json (key: issuesKey of its dir, which
// shell.projects[].issues names). A row is issueView's without its id and menu (its issue is the key here, its project the
// file's), each text its first ISSUE_TEXT characters. A board column is issueView's with count, how many cards it has
// before any cut. A project with more than ISSUE_ROWS rows, or still over ISSUE_BYTES of JSON, keeps the first rows in the
// tree's order (a row's parent comes before it, so every kept row's parent is kept), more counting the rest: orders and
// the board's cards keep the kept rows, each row's kids counts its kept children. The window half reads a file at most
// ISSUE_READ bytes.
export const ISSUE_ROWS = 500, ISSUE_BYTES = 128 * 1024, ISSUE_READ = 512 * 1024;
const ISSUE_TEXT = 200;
export const issuesKey = (dir) => createHash("sha256").update(dir).digest("hex").slice(0, 16);
function shellIssuesOf(view) {
	const cap = (s) => (typeof s === "string" && s.length > ISSUE_TEXT ? `${s.slice(0, ISSUE_TEXT - 1)}…` : s);
	const all = view.rows.map(({ id, menu, ...r }) => ({ ...r, title: cap(r.title), ...(r.note ? { note: cap(r.note) } : {}), ...(r.owner ? { owner: cap(r.owner) } : {}),
		...(r.held ? { held: cap(r.held) } : {}), ...(r.badge?.title ? { badge: { ...r.badge, title: cap(r.badge.title) } } : {}) }));
	const keep = (n) => {
		const rows = all.slice(0, n).map((r) => ({ ...r, kids: 0 }));
		for (const r of rows) if (r.up) rows[r.up - 1].kids++;
		const kept = (list) => list.filter((at) => at <= n);
		return { ...(view.error ? { error: view.error } : {}), statuses: view.statuses, doneDays: view.doneDays, rows,
			orders: Object.fromEntries(Object.entries(view.orders).map(([k, list]) => [k, kept(list)])),
			board: view.board.map((c) => ({ ...c, count: c.cards.length, cards: c.cards.filter((k) => k.at <= n) })), hidden: view.hidden, more: all.length - n };
	};
	let n = Math.min(all.length, ISSUE_ROWS), out = keep(n);
	while (n > 0 && Buffer.byteLength(JSON.stringify(out)) > ISSUE_BYTES) out = keep(n = Math.floor(n * 0.9));
	return out;
}

// A listed project's Sessions tab as the dashboard preview's native page and session inspector draw it
// (sidebar/sessions.luau, sidebar/session-sheet.luau), written as sessions-<key>.json beside shell.json (key: issuesKey of
// its dir, shell.projects[].issues). rows: its Sessions rows in order (running sessions, a card per idle slot, checks and
// waits for verification, blocked runs, merging issues), each { id, disabled (why nothing acts on it, else absent), agent,
// cols } as the block's cards draw them; held: the issues clash detection holds back, one line, else null; recent: { size
// (a page), rows (its finished sessions, newest first, as rows), more (left out) }; targets: by row id, what its inspector
// shows and acts on ({ issue, pane (its tab, else null), hasEvidence, evidence (the folder), input ({ kind: ask | approval
// | unknown, run, ask } while its agent waits, else null), asked (what a waiting agent asked), alert, reason, clear (a
// blocked run's steps), report (a failed, blocked or tab-closed run's diagnostic report, whole: what Copy copies), detail
// (towerView's: head, meta, sub, tone, facts, stage, lifecycle, trace, live, history) }). Each text its first SESSION_TEXT
// characters (ids, paths and the report whole); a file over SESSION_BYTES of JSON drops recent rows (and their targets)
// from the end, counted in recent.more. The window half reads a file at most SESSION_READ bytes.
export const SESSION_BYTES = 192 * 1024, SESSION_READ = 768 * 1024;
const SESSION_TEXT = 1000;
const SESSION_WHOLE = new Set(["id", "dir", "evidence", "report", "run", "ask"]);
const sessionCap = (v, key) => (typeof v === "string" ? (SESSION_WHOLE.has(key) || v.length <= SESSION_TEXT ? v : `${v.slice(0, SESSION_TEXT - 1)}…`)
	: Array.isArray(v) ? v.map((x) => sessionCap(x)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, sessionCap(x, k)])) : v ?? null);
function shellSessionsOf(scoped, recent, targets) {
	const row = ({ id, disabled, agent, cols }) => ({ id, ...(disabled ? { disabled } : {}), agent, cols });
	const target = ({ id, pane, hasEvidence, evidence, input, asked, alert, reason, clear, report, detail }) => ({ issue: id, pane, hasEvidence, evidence, input, asked, alert, reason, clear,
		report: report ?? null, detail: { head: detail.head, meta: detail.meta, sub: detail.sub, tone: detail.tone, facts: detail.facts, stage: detail.stage, lifecycle: detail.lifecycle,
			trace: detail.trace ?? [], live: detail.live ?? [], history: detail.history ?? [] } });
	const rows = scoped.rows.map(row), done = recent.map(row);
	const out = sessionCap({ rows, held: scoped.held ?? null, recent: { size: DOCK_PAGE, rows: done, more: 0 },
		targets: Object.fromEntries([...rows, ...done].filter((r) => targets[r.id]).map((r) => [r.id, target(targets[r.id])])) });
	const bytes = (x) => Buffer.byteLength(JSON.stringify(x));
	let over = bytes(out) - SESSION_BYTES;
	while (over > 0 && out.recent.rows.length) {
		const r = out.recent.rows.pop();
		over -= bytes(r) + (out.targets[r.id] ? bytes(out.targets[r.id]) + r.id.length + 4 : 0);
		delete out.targets[r.id];
		out.recent.more++;
	}
	return out;
}

// A listed project's Feed tab as the dashboard preview's native page draws it (sidebar/feed.luau), written as
// feed-<key>.json beside shell.json (key: issuesKey of its dir). size: how many entries each Show more adds (FEED_PAGE);
// rows: its feed entries newest first (a bad date last), each { id (stable while the entry is listed: its time, and #n
// after the first of the same time), day (its rule: Today, Yesterday, a date, Undated), clock (HH:MM, else null), words,
// tone and icon (its kind's: feedRow's), status (error or done), issue (the one it names, else null), linked (that issue
// is in the project's Issues tab), title (the issue's: a read's, else its Issues tab's), text (its first line), detail
// (its further lines, else null), warn (Warn+ keeps it), landed (Landed keeps it), find (what the text filter searches,
// lower case) }, each text its first FEED_TEXT characters; more: entries left out; charts: landedCharts' { heat, today }
// (each heat cell rounded to a hundredth, one with any landing at least 0.01), null with none. A file over FEED_BYTES of
// JSON drops entries from the oldest, counted in more. The window half reads a file at most FEED_READ bytes.
export const FEED_BYTES = 128 * 1024, FEED_READ = 512 * 1024;
const FEED_TEXT = 1000;
function shellFeedOf(rows, charts, issueRows) {
	const cap = (s) => (typeof s === "string" && s.length > FEED_TEXT ? `${s.slice(0, FEED_TEXT - 1)}…` : s ?? null);
	const known = new Map(issueRows.map((r) => [r.issue, r.title]));
	const share = (x) => (x > 0 ? Math.max(0.01, Math.round(x * 100) / 100) : 0);
	const out = { size: FEED_PAGE, more: 0, charts: charts && { heat: { ...charts.heat, cells: charts.heat.cells.map((d) => d.map(share)) }, today: charts.today },
		rows: rows.map((r) => {
			const k = FEED_KIND[r.kind], title = r.title ?? known.get(r.issue) ?? null;
			return { id: r.key, day: r.day, clock: r.clock, words: k.words, tone: k.tone, icon: k.icon, status: r.line.status, issue: r.issue, linked: known.has(r.issue),
				title: cap(title), text: cap(r.line.target), detail: cap(r.line.detail), warn: r.warn, landed: r.landed,
				find: cap(r.title || !title ? r.find : `${r.find} ${title.toLowerCase()}`) };
		}) };
	let over = Buffer.byteLength(JSON.stringify(out)) - FEED_BYTES;
	while (over > 0 && out.rows.length) {
		over -= Buffer.byteLength(JSON.stringify(out.rows.pop())) + 1;
		out.more++;
	}
	return out;
}

// The Needs you inbox as the dashboard preview's native inbox draws it (sidebar/needs.luau), written as needs.json beside
// shell.json: inbox (towerView's: each scope's meta and its filters with their counts, "all" and each listed dir), rows (the
// Needs you rows in their order, grouped by project: { id, dir, project (its scope label), disabled (why nothing acts on an
// unknown row, else absent), item (its inbox entry: kind, filter, icon, tone, label, detail, value, issue, meta, author,
// body) }) and targets (by row id, what its item shows and acts on: { issue, pane, hasEvidence, evidence, input, asked,
// alert, reason, clear, from, said, ask, proposal (proposalOf's, each file's diff text with it), plan, unblock, inbox (its
// answer controls, inboxAnswer's), detail: { head, meta, facts } }). Each text its first NEED_TEXT characters (ids, paths,
// the digest, a question's body and a proposal's diffs whole: what an event names, and what's answered or approved); a
// file over NEED_BYTES of JSON drops rows (and their targets) from the end, counted in more. The window half reads it at
// most NEED_READ bytes.
export const NEED_BYTES = 384 * 1024, NEED_READ = 1536 * 1024;
const NEED_TEXT = 2000;
const NEED_WHOLE = new Set(["id", "dir", "evidence", "path", "digest", "body", "text", "run", "ask"]);
const needCap = (v, key) => (typeof v === "string" ? (NEED_WHOLE.has(key) || v.length <= NEED_TEXT ? v : `${v.slice(0, NEED_TEXT - 1)}…`)
	: Array.isArray(v) ? v.map((x) => needCap(x)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, needCap(x, k)])) : v ?? null);
function shellNeedsOf(inbox, needList, targets, label) {
	const target = ({ id, pane, hasEvidence, evidence, input, asked, alert, reason, clear, from, said, ask, proposal, plan, unblock, inbox: answer, detail }) => ({
		issue: id, pane, hasEvidence, evidence, input: input ?? null, asked: asked ?? null, alert: alert ?? null, reason: reason ?? null, clear: clear ?? null, from: from ?? null, said: said ?? null,
		ask: ask ?? null, proposal: proposal ?? null, plan: plan ?? null, unblock: unblock ?? null, inbox: answer ?? null, detail: detail ? { head: detail.head, meta: detail.meta, facts: detail.facts } : null });
	const rows = needList.map(({ id, dir, disabled, item }) => ({ id, dir, project: label(dir), ...(disabled ? { disabled } : {}), item }));
	const out = needCap({ inbox, rows, targets: Object.fromEntries(rows.filter((r) => targets[r.id]).map((r) => [r.id, target(targets[r.id])])), more: 0 });
	const bytes = (x) => Buffer.byteLength(JSON.stringify(x));
	let over = bytes(out) - NEED_BYTES;
	while (over > 0 && out.rows.length) {
		const r = out.rows.pop();
		over -= bytes(r) + (out.targets[r.id] ? bytes(out.targets[r.id]) + r.id.length + 4 : 0);
		delete out.targets[r.id];
		out.more++;
	}
	return out;
}

// One line for Carly; items past CARLY_MAX characters are cut, an ellipsis saying so.
function carlyContext(loops) {
	const running = loops.filter((l) => ["running", "paused", "draining"].includes(l.state)).length;
	const items = [...new Set(loops.flatMap((l) => l.needsYou.map((n) => `${l.project} ${n.issue}`)))];
	const head = `${running} loop${running === 1 ? "" : "s"} running; ${items.length} need${items.length === 1 ? "s" : ""} you`;
	for (let n = items.length; n >= 0; n--) {
		const line = head + (n ? `: ${items.slice(0, n).join(", ")}${n < items.length ? ", …" : ""}` : items.length ? ": …" : "");
		if (line.length <= CARLY_MAX) return line;
	}
	return head.slice(0, CARLY_MAX);
}

// s opens Stop's modal, Stop now its default (↵), Let them finish its other choice: one key, listed on Stop now
const LOOP_KEYS = { pause: { key: "p", what: "pause / resume" }, resume: { key: "p", what: "pause / resume" }, "stop-now": { key: "s", what: "stop" } };
// A loop state's dot in the Projects table.
const LOOP_DOT = { running: "success", paused: "warning", draining: "warning", stopped: "muted", failed: "error", "not set up": "warning", starting: "info", unknown: "muted", error: "error", "update ready": "warning" };
// The keys each place takes, for the block's hint bar. The selection's actions (Show tab, Evidence, Open issue, Retry) are
// not here: the block lists them ahead of these from its own ACTIONS (host/selection.luau), with the palette's labels and
// gates, so the bar, the buttons and the palette never disagree.
function hintKeys(sections, dock, targets, tabs) {
	const loopKeys = (s) => (s ? s.controls.flatMap((c) => (c.confirm ? c.confirm.choices : [c]).map((x) => LOOP_KEYS[x.act]).filter(Boolean)) : []); // Restart has no key
	const running = sections.filter((s) => s.controls.length);
	const only = loopKeys(running.length === 1 ? running[0] : null);
	const views = tabs ? [{ key: "⇥", what: "views" }] : [];
	const rowKeys = (loop) => [...loop, ...views];
	const rows = {};
	for (const s of sections) for (const r of s.rows) if (!r.disabled) rows[r.id] = rowKeys(loopKeys(s));
	// a project's row (the Overview's): ↵ opens its Project mode, then only its own loop's keys
	for (const s of sections) rows[s.row.id] = [{ key: "↵", what: "open" }, ...loopKeys(s), ...views];
	for (const r of dock) rows[r.id] = rowKeys(loopKeys(sections.find((s) => s.dir === r.dir)));
	// an Issues row (the block adds ←→ on a parent): its project's, with its loop's keys
	const issues = Object.fromEntries(sections.map((s) => [s.dir, [{ key: "↑↓", what: "select" }, { key: "/", what: "filter" }, ...loopKeys(s), ...views]]));
	// a Board card: ↑↓ within its column, ←→ to the next column with a card
	const board = Object.fromEntries(sections.map((s) => [s.dir, [{ key: "↑↓", what: "select" }, { key: "←→", what: "column" }, ...loopKeys(s), ...views]]));
	const any = Object.keys(targets).length > 0 || sections.length > 0;
	// nothing selected in a project's Project mode: its own loop's keys, not the only running loop's
	const scoped = Object.fromEntries(sections.map((s) => [s.dir, [{ key: "↑↓", what: "select" }, ...loopKeys(s), ...views]]));
	// the rail holding the keys (Esc from the page, where nothing else takes it): ↑↓ move to the next entry (showing its
	// page), ↵ back to the page, then the keys of the loop its entry's page acts on: a project's own, the Overview's only one
	const railLead = [{ key: "↑↓", what: "move" }, { key: "↵", what: "page" }];
	const rail = { all: [...railLead, ...only], ...Object.fromEntries(sections.map((s) => [s.dir, [...railLead, ...loopKeys(s), ...views]])) };
	return { none: [...(any ? [{ key: "↑↓", what: "select" }] : []), ...only, ...views], scoped, field: [{ key: "⌘↵", what: "reply" }, { key: "Esc", what: "closes" }], proposal: [{ key: "⌘↵", what: "approve" }, { key: "Esc", what: "closes" }], rows, issues, board, fold: { key: "←→", what: "close / open" }, pages: { key: "←→", what: "pages" }, more: { key: "←→", what: "more" }, divider: { key: "⌥←→", what: "divider" }, back: { key: "Esc", what: "rail" }, rail };
}

// A running loop's buttons. Stop asks first, in a modal: how many sessions run (lead), then its choices, Stop now first
// (the default, on ↵): the loop exits and its sessions run on, and the next loop picks them up, as Restart does; Let
// them finish only winds a project down (it starts nothing new and exits once they're done). Restart (a listed
// project's loop, whose block keeps it running) detaches it as Stop now does and starts it again with the same slots and
// Tern session: its running sessions run on and the new loop adopts them. It names the loop it detaches (pid), so the
// block's supervisor waits for that one to go (supervision's restarting) before it starts the next.
function controls(name, s, active, listed) {
	const n = active.length, list = active.map((r) => `${r.id} (${r.role})`);
	const lead = n ? `${n === 1 ? "1 session is" : `${n} sessions are`} running: ${list.join(", ")}.` : "No session is running.";
	const finish = { act: "stop", label: "Let them finish", args: ["--stop"], what: n
		? `It starts nothing new, lets ${n === 1 ? "it" : "them"} finish first, then exits.`
		: "It starts nothing new and exits." };
	const now = { act: "stop-now", label: "Stop now", args: ["--stop", "--now"], danger: true, what: n
		? `It exits at once; ${n === 1 ? "it keeps" : "they keep"} running without a loop, and the next start picks ${n === 1 ? "it" : "them"} up.`
		: "It exits at once." };
	const stop = { act: "stop", label: "Stop", confirm: { head: `Stop ${name}'s loop?`, lead, running: n, choices: s.draining ? [now] : [now, finish] } };
	const restart = listed && Number.isSafeInteger(s.pid) && typeof s.session === "string" && s.session && Number.isFinite(s.slots)
		? [{ act: "restart", label: "Restart", args: ["--stop", "--now"], restart: { pid: s.pid, session: s.session, slots: s.slots } }] : [];
	if (s.draining) return [...restart, stop];
	return [s.paused ? { act: "resume", label: "Resume", args: ["--resume"] } : { act: "pause", label: "Pause", args: ["--pause"] }, ...restart, stop];
}
const role = (r) => (r ? { badge: { text: r, tone: r === "evaluator" ? "accent" : "info" } } : "");
// An unknown cost shows as "?", never blank or $0.00.
const cost = (omp) => (typeof omp?.cost === "number" ? `$${omp.cost.toFixed(2)}` : "?");
// A finished session's worktree (its log record's wt): the path with ~, marked once cleanup or the user removed it.
function endedWorktree(wt) {
	if (!wt) return [{ t: "not recorded", s: "muted" }];
	return existsSync(wt) ? [{ t: homePath(wt), s: "path" }] : [{ t: homePath(wt), s: "path" }, { t: " · removed", s: "muted" }];
}
const BUDGET_TONE = { "no limit": "muted", ok: "muted", "running past": "warning", reached: "warning", over: "error" };
// The model a session runs with, for people (the routing tier is for records): modelShown.
const modelCell = (r) => modelShown(r);
// A cell a narrow column may cut: hovering it shows the whole text.
const full = (t) => (t ? { text: t, title: t } : "");
// An issue cell: its title, its id muted after it; the id alone while no read names its title.
const issueCell = (id, title) => (!id ? "" : title && title !== id ? [{ t: title }, { t: `  ${id}`, s: "muted" }] : id);
// Untrusted markdown (an issue's comment, what an agent said) made inert for the inbox's `md`: its emphasis, code and
// lists stay, but no link forms. An inline link's `](`, a reference definition's `]:` and an autolink's `<scheme:` are
// escaped, so `[x](roundhouse://answer/1)` reads as written and nothing in it opens.
export const inertMarkdown = (md) => md.replace(/\](\s*)([(:])/g, "]$1\\$2").replace(/<([a-z][a-z0-9+.-]*:)/gi, "\\<$1");
// Tern hides a table's lowest-priority columns until its estimate of their widths fits, and estimates a column from
// its header and cells: characters × 8.7 px + 14 px, a status dot 26 px (3 characters) more, a badge 18 px (2) more,
// trailing spaces included though it trims them when drawing, in a span of their own too; a grow column counts at most
// about 24 characters (Tern 0.9, measured). Its Col has no width. So which columns show depends only
// on the room a table has, never on what's in it, every cell is cut to its column's width (… at the cut, its whole
// text on hover) and padded to it with a span of spaces, styled so Tern draws it apart from the text (whose node stays
// as it was); a grow column's cells only padded, past that cap.
// ponytail: leans on Tern's undocumented estimate; a Col width (or min/max) would replace it.
const DOT = 3, BADGE = 2, GROW = 40;
// Each table's column widths in characters, in host.luau's column order: [n, DOT | BADGE] for a column whose cells
// carry one (a cell without it gets that many more spaces), GROW for its grow column, null for one left as it is:
// Projects' names, which change only as projects are added or removed, not from poll to poll.
const SESSION_W = [[24, DOT], [9, BADGE], 22, 5, GROW, 28, 7, 7];
const NEED_W = [[10, DOT], GROW, GROW, 7];
const DOCK_W = [10, 5, GROW, [9, BADGE], 22, [11, DOT], 5, [22, DOT], 7];
const PROJECT_W = [null, [16, DOT], 8, 5, 12, 4, 28];
const spanText = (s) => (typeof s === "string" ? s : s.t);
// display columns, as a terminal draws them: a CJK character or an emoji takes two
const chars = (s) => Bun.stringWidth(s);
const graphemes = new Intl.Segmenter();
// spans cut to n columns, the last of them "…"; a wide character that won't fit whole is left out (the padding makes up its column)
function cutSpans(spans, n) {
	const out = [];
	let left = n - 1;
	for (const s of spans) {
		const text = spanText(s), w = chars(text);
		if (w <= left) { out.push(s); left -= w; continue; }
		let kept = "";
		for (const { segment } of graphemes.segment(text)) {
			const g = chars(segment);
			if (g > left) break;
			kept += segment; left -= g;
		}
		const t = `${kept.trimEnd()}…`;
		out.push(typeof s === "string" ? t : { ...s, t });
		break;
	}
	return out;
}
// A cell (a string, spans, a text cell or a badge) cut and padded to its column's width w (above).
export function fitCell(cell, w) {
	if (w === null) return cell;
	const [n, mark = 0] = Array.isArray(w) ? w : [w];
	if (cell?.badge) {
		const t = cell.badge.text, over = chars(t) > n, kept = over ? cutSpans([t], n)[0] : t;
		return { badge: { ...cell.badge, text: kept + " ".repeat(Math.max(0, n - chars(kept))), ...(over && !cell.badge.title ? { title: t } : {}) } };
	}
	const isText = cell !== null && typeof cell === "object" && "text" in cell;
	const spans = [isText ? cell.text ?? "" : cell ?? ""].flat().filter((s) => s != null && spanText(s) !== "");
	const plain = spans.map(spanText).join("");
	const width = n === GROW ? GROW : n + mark - (isText && cell.dot ? DOT : 0);
	const over = n !== GROW && chars(plain) > width;
	const kept = over ? cutSpans(spans, width) : spans;
	const padding = " ".repeat(Math.max(0, width - chars(kept.map(spanText).join(""))));
	const text = padding ? [...kept, { t: padding, s: "muted" }] : kept.length === 1 && typeof kept[0] === "string" ? kept[0] : kept;
	if (!isText && !over) return text;
	return { ...(isText ? cell : {}), text, ...(over && !cell?.title ? { title: plain } : {}) };
}
const fitRow = (cells, widths) => cells.map((c, i) => fitCell(c, widths[i]));
// What the Feed's filter searches in a row, lower case (the block lowers what's typed): the issue's id and title and
// the row's text, whole (the cells are cut to their columns).
const findText = (...parts) => parts.filter(Boolean).join(" ").toLowerCase();
// A Feed entry as its timeline draws it (host.luau): { id, dir, find, day (the rule it sits under: Today, Yesterday, else
// its local date; Undated for a bad time), warn (level warn, error or alert: the Warn+ filter), landed (the Landed
// filter), line: a `trace` line { id, icon, title: spans (the local clock time muted, the kind's words in its tone, the
// issue id and its title), target (the text's first line, the loop's clock and a leading status glyph cut), detail (its
// further lines, joined; absent with none), status (error for a failed check and an error, else done) } }. The kind
// comes from what the loop writes (FEED_KINDS, first match), else from the level (alert and error: error).
const FEED_KINDS = [
	["landed", /^\S+ landed at [0-9a-f]+\b/],
	["passed", /\bmain passes the check at\b/],
	["failed", /^main fails the check at\b/],
	["approval", /\bwants approval for a tool\b/],
	["claimed", /^▶ (?:generator|evaluator) /],
	["restart", /^roundhouse loop /],
];
const FEED_KIND = {
	landed: { icon: "merge", words: "Landed", tone: "success" },
	passed: { icon: "check", words: "Check passed", tone: "success" },
	failed: { icon: "x-circle", words: "Check failed", tone: "error", status: "error" },
	approval: { icon: "shield-alert", words: "Approval asked", tone: "warning" },
	claimed: { icon: "play", words: "Claimed", tone: "info" },
	restart: { icon: "repeat", words: "Loop restarted", tone: "muted" },
	error: { icon: "warn", words: "Error", tone: "error", status: "error" },
	warn: { icon: "warn", words: "Warning", tone: "warning" },
	ok: { icon: "check", words: "", tone: "success" },
	info: { icon: "info", words: "", tone: "muted" },
};
const pad2 = (n) => String(n).padStart(2, "0");
function feedRow(e, id, dir, title, now) {
	const at = Date.parse(e.time), lines = String(e.text ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
	const first = (lines[0] ?? "").replace(/^\d\d:\d\d\s+/, "");
	const level = e.level === "alert" ? "error" : e.level;
	const kind = FEED_KINDS.find(([, re]) => re.test(first))?.[0] ?? (FEED_KIND[level] ? level : "info");
	const k = FEED_KIND[kind], d = Number.isFinite(at) ? new Date(at) : null;
	const parts = [d && [`${pad2(d.getHours())}:${pad2(d.getMinutes())}`, "muted"], k.words && [k.words, k.tone], e.issue && [e.issue, "code"], title && [title, "strong"]].filter(Boolean);
	const t = new Date(now), day = !d ? "Undated" : dayKey(d) === dayKey(t) ? "Today"
		: dayKey(d) === dayKey(new Date(t.getFullYear(), t.getMonth(), t.getDate() - 1)) ? "Yesterday" : d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
	return { id, dir, find: findText(e.issue, title, e.text), day, warn: ["warn", "error", "alert"].includes(e.level), landed: kind === "landed", kind, issue: e.issue ?? null, title: title ?? null,
		clock: d && `${pad2(d.getHours())}:${pad2(d.getMinutes())}`, line: {
		id, icon: k.icon, title: parts.map(([s, tone], i) => ({ t: i ? `  ${s}` : s, s: tone })), target: first.replace(/^[▶✓✗⏸→↺↻⚑]\s*/u, "").replace(/\s+/g, " "),
		...(lines.length > 1 ? { detail: lines.slice(1).map((l) => l.replace(/^·\s*/, "")).join(" · ") } : {}), status: k.status ?? "done" } };
}
// The Feed's charts from a section's landed (landedByHour; null with none): heat, a `chart` heatmap with a row per day
// (oldest first, the last "Today") and a cell per hour, each a share of the busiest hour's count, a tip per cell naming its
// day, hour and count, the hours 0, 6, 12 and 18 over their columns, and the week's total; today, `chart` bars of today,
// one per hour, and how many landed today.
function landedCharts(landed) {
	if (!landed?.days?.length) return null;
	const { days, total, today } = landed;
	const dateOf = (s) => new Date(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
	const named = days.map((day, i) => dateOf(day.date).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }) + (i === days.length - 1 ? " (today)" : ""));
	const max = Math.max(...days.flatMap((d) => d.hours));
	const cells = days.map((d) => d.hours.map((n) => (max ? n / max : 0)));
	const tips = days.map((d, i) => d.hours.map((n, h) => `${named[i]}, ${pad2(h)}:00: ${n} landed`));
	const rows = days.map((d, i) => (i === days.length - 1 ? "Today" : dateOf(d.date).toLocaleDateString("en-US", { weekday: "short" })));
	const noun = (n) => `${n} issue${n === 1 ? "" : "s"}`;
	const bars = days[days.length - 1].hours.map((n, h) => ({ label: pad2(h), value: n, title: `${pad2(h)}:00: ${n} landed` }));
	return { heat: { rows, cols: [0, 6, 12, 18].map((h) => ({ at: h, label: pad2(h) })), cells, tips, summary: `${noun(total)} landed in the last ${days.length} days` },
		today: { series: bars, summary: `${noun(today)} landed today` } };
}
// The Needs you view's kinds: each one's cell (kind text, dot tone), its inbox entry's icon and tone, and the inbox
// filter that shows it; and what a session's alert (the loop's watch, board alerts) says.
const NEED = { question: ["question", "pending", "help", "warning", "questions"], proposal: ["proposal", "pending", "file-code", "accent", "proposals"], asks: ["agent asks", "pending", "message", "warning", "questions"],
	approval: ["approval", "pending", "shield-alert", "warning", "approvals"], waiting: ["waiting", "pending", "app-window", "warning", null],
	alert: ["alert", "warning", "warn", "error", "approvals"], blocked: ["blocked", "error", "lock", "error", null], unknown: ["unknown", "muted", "slash-circle", "muted", null] };
const INBOX_FILTERS = [["all", "All"], ["questions", "Questions"], ["proposals", "Proposals"], ["approvals", "Approvals"]];
// The Overview card's status chip for a loop state Tern's card chip says (Running, Failed); other states draw a badge.
const CARD_CHIP = { running: "running", failed: "error", error: "error" };
// The Needs you tile's breakdown: each NEED kind's words for one and for more.
const NEED_PLURAL = { question: ["question", "questions"], proposal: ["proposal", "proposals"], "agent asks": ["agent ask", "agent asks"], approval: ["approval", "approvals"], waiting: ["waiting", "waiting"], alert: ["alert", "alerts"], blocked: ["blocked run", "blocked runs"], unknown: ["unknown", "unknown"] };
const WAITING_WHY = "waiting in its tab: open it to see what for";
const WAITING_STATE = { ask: { dot: "warning", text: "asks you" }, approval: { dot: "warning", text: "wants approval" }, unknown: { dot: "warning", text: "needs you" } };
const CARLY_WHY = { ask: "asks a question", approval: "wants approval", unknown: "waiting in its tab" };
// the status line's ": 1 question, 1 approval" after "2 need you": wants()'s kinds, only the nonzero ones
const needBreakdown = (kinds) => {
	const parts = [["question", "questions"], ["approval", "approvals"], ["other", "other"]].map(([one, many]) => [kinds.filter((k) => k === one).length, one, many]).filter(([n]) => n).map(([n, one, many]) => `${n} ${n === 1 ? one : many}`);
	return parts.length ? `: ${parts.join(", ")}` : "";
};
// the tooltips of a project's Sessions rows that take no click: a free slot's and a followed merge's
const IDLE_TIP = "A free slot: the loop starts a session here when it can.";
const MERGING_TIP = "Roundhouse follows this pull request until it merges; nothing to do here.";
const ALERT_WHY = { approval: "wants approval for a tool in its tab", stuck: "looks stuck: no activity from its agent for a while", provider: "its model provider keeps failing: omp has retried it for a while" };
// A session's state cell while the loop's watch alerts about it.
const ALERT_STATE = { approval: { dot: "warning", text: "wants approval" }, stuck: { dot: "error", text: "looks stuck" }, provider: { dot: "error", text: "provider failing" } };
// A pending proposal (roundhouse waiting's, src/reply.js) as the inbox draws it: { files, branch, by, when, commit, digest, path,
// shown, patch, full (the preview is cut: the block offers the stored file), notice ({ tone, text } what the preview leaves out or
// why nothing can be approved, else null), parts: one per file of the patch, cut or not: { path, from, label (added, deleted,
// modified, renamed from X, with binary), adds, dels (null for a binary file), text (its diff; null for a binary file or one past
// the cut), note (under it: why there is no text, or that the preview ends in it, else null) } }.
const kb = (n) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`);
function proposalOf(p, id, now) {
	const sections = patchSections(p.diff), stats = Array.isArray(p.stats) ? p.stats : sections.map(({ text, ...s }) => s);
	const digest = typeof p.digest === "string" && p.digest ? p.digest : null, truncated = p.truncated === true;
	const parts = stats.map((s, i) => {
		const text = sections[i]?.text ?? null, last = truncated && i === sections.length - 1;
		return { path: s.path, from: s.from ?? null, label: [s.status === "renamed" ? `renamed from ${s.from}` : s.status ?? "modified", s.binary ? "binary" : null].filter(Boolean).join(" · "),
			adds: s.binary ? null : s.adds ?? 0, dels: s.binary ? null : s.dels ?? 0, text: s.binary ? null : text,
			note: s.binary ? "Binary file: git printed no text for it, so there is nothing to preview; its bytes are in the stored proposal." : text === null ? "Past the preview's cut: not shown here." : last ? "The preview ends inside this file." : null };
	});
	const shown = homePath(p.path ?? ""), shownLines = p.diff.split("\n").length - 1;
	const notice = !digest ? { tone: "error", text: `${shown || "The stored proposal"} holds no patch text: there is nothing to review and Approve is off. Reject it with a reason, or have the session propose again.` }
		: truncated ? { tone: "warning", text: `Showing the first ${shownLines} of ${p.lines ?? "?"} lines (${kb(Buffer.byteLength(p.diff))} of ${kb(p.bytes ?? 0)}). Approve applies the whole patch, not only this part. The full patch: \`roundhouse approve ${id} --show\`, or the stored proposal.` }
		: null;
	return { files: p.files, branch: p.branch ?? null, by: p.by ?? null, when: ago(now, Date.parse(p.at), { bare: true }), commit: p.commit ?? null, digest, path: p.path ?? null, shown,
		patch: [digest && `sha256 ${digest.slice(0, 12)}`, p.commit && `commit ${String(p.commit).slice(0, 9)}`].filter(Boolean).join(" · ") || null, full: truncated && Boolean(p.path), notice, parts };
}

// The answer controls the inbox draws under a question or proposal (target t, its row's item):
// - buttons, in order: { key, act (its click is `<act>=<row id>`), label, variant (danger or default), primary (the
//   one the block makes primary while its primary rule gives the inbox its send), keys (its shortcut, else null), needs
//   (its tooltip, disabled, while what it sends is blank: Reject's reason, Reply's reply; null: never disabled), off (only on
//   Approve of a proposal with no patch text: its tooltip, disabled whatever is typed) }.
// - placeholder: the reply field's; null for a structured question, whose own form takes the answer.
// - empty: the line shown in place of what was asked when nothing was; null when there is something to show.
// - keys: which of towerView's key hints its open field takes: proposal (⌘↵ approves) for a proposal alone, else field.
function inboxAnswer(t, item) {
	const p = t.proposal ?? null, q = t.ask ?? null, decideOnly = Boolean(p && !t.question);
	const buttons = [
		...(p ? [{ key: "reject", act: "reject", label: "Reject", variant: "danger", primary: false, keys: null, needs: "Type the reason first" },
			{ key: "approve", act: "approve", label: "Approve", variant: "default", primary: decideOnly, keys: decideOnly ? ["cmd", "enter"] : null, needs: null, ...(p.digest ? {} : { off: "There is no patch to apply" }) }] : []),
		...(!q && (t.question || !p) ? [{ key: "reply", act: "send", label: "Reply", variant: "default", primary: true, keys: ["cmd", "enter"], needs: "Type a reply first" }] : []),
	];
	return { buttons, placeholder: q ? null : decideOnly ? `Reason for rejecting ${t.id}'s proposal` : t.pane ? `Answer ${t.id}'s agent` : `Reply to ${t.id}`,
		empty: item.body || p ? null : t.pane ? "It said nothing before waiting: its tab has the whole conversation." : "No question asked", keys: decideOnly ? "proposal" : "field" };
}
