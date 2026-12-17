// The tower's issues: a project's issue tree from its kata reads (issueTree, and missingParents: the parents collect.ts
// reads with kata show), its Issues and Board tabs (issueView) and the dashboard's tree, columns and issue sheet
// (shellIssuesOf, under issuesKey). Pure; towerView (src/tower/tower-view.ts) composes it.
import { createHash } from "node:crypto";
import { BOARD } from "../config/load.ts";
import { activityOf, causeOf, closureOf, liveActivity, STATUSES, TICKETS, ticketOf } from "../issues/status.ts";
import { ago } from "../runtime/time.ts";
import { graphOf } from "./graph.ts";

// A project's issues for roundhouse tower (each section's `issues`): open (kata list's open issues), closed (kata list's
// closed ones, of which those closed in the last doneDays (board.doneDays) are kept) and queue (roundhouse next --queue's answer)
// -> rows in display order, each child right after its parent at depth + 1, to any depth. An issue whose parent, in its
// own project, isn't among them gets that parent as a context row above it (and that one's missing ancestors likewise):
// found in closed (closed before doneDays) or context (kata show's answers, as missingParents asked for), flagged
// context: true. An issue whose parent is in neither (another project's, or one kata couldn't read) is top-level
// (depth 0), and so is one the walk never reaches (a parent
// cycle: two issues each other's parent), each issue once. Siblings: open before closed, then the pick
// order's priority (none last) and age. A row: { id, title, state (open or closed), status (work.status, null without
// one), ticket (ticketOf: backlog, todo, in-progress, blocked or closed; null for an open acceptance or source issue),
// activity (activityOf, read from kata alone: { key, label, waiting } while in progress, else null), cause (causeOf's
// { hold, returned } while either is set, else null), attention ({ state, message } while work.attention isn't ok, else
// null: durable, whatever the status), owner, priority, labels, parent (its id or null), path (its ancestors' ids in the
// tree, outermost first), children ({ open, closed } counts: closed counts every resolved child, shipped or not),
// blockedBy (the open blockers' ids), prereqs (every blocked_by link, open or closed: { id, ref (its qualified id), closed }: the
// Graph's, graph.ts), updated (updated_at), created (created_at), closed ({ at, reason, label,
// delivered }: closureOf's, for a closed issue, else null), queue (an open issue's place in the picks, 1 the next, else
// null) and pick (the role that picks it, generator or evaluator, while queue is set) }, and held ({ at: its place in
// --queue's notReady, why }) on an open issue the loop holds back.
// Never a body or a comment.
export function issueTree(open, closed, queue, now, doneDays = BOARD.doneDays, context = []) {
	const { all: listed, ctx } = treeIssues(open, closed, now, doneDays, context);
	const aside = new Set(ctx), all = [...listed, ...ctx];
	const key = issueKey, has = new Set(all.map(key));
	const pos = new Map(queue.ready.map((p, n) => [p.id, { at: n + 1, role: p.role ?? null }]));
	const held = new Map((queue.notReady ?? []).map((p, n) => [p.id, { at: n + 1, why: p.why }]));
	const order = (a, b) => (a.status === "closed") - (b.status === "closed") || (a.priority ?? 1e9) - (b.priority ?? 1e9) || (a.created_at ?? "").localeCompare(b.created_at ?? "");
	const kids = Map.groupBy(all.toSorted(order), (i) => (i.parent && has.has(key(i.parent)) ? key(i.parent) : null));
	const rows = [], reached = new Set();
	const add = (i, depth, path) => {
		if (reached.has(key(i))) return;
		reached.add(key(i));
		const m = i.metadata ?? {}, att = m["work.attention"], isOpen = i.status !== "closed", c = i.child_counts ?? { open: 0, total: 0 }, cause = causeOf(i);
		rows.push({ id: i.short_id, project: projectOf(i), title: i.title ?? null, state: i.status, status: m["work.status"] ?? null, ticket: ticketOf(i), activity: activityOf(i),
			cause: cause.hold || cause.returned ? cause : null, attention: att && att !== "ok" ? { state: att, message: m["work.attention_msg"] ?? null } : null,
			owner: i.owner ?? null, priority: i.priority ?? null, labels: (i.labels ?? []).map((l) => l?.label ?? l), parent: i.parent?.short_id ?? null, path, depth,
			children: { open: c.open, closed: c.total - c.open }, blockedBy: (i.blocked_by ?? []).filter((b) => b.status !== "closed").map((b) => b.short_id),
			prereqs: (i.blocked_by ?? []).map((b) => ({ id: b.short_id, ref: b.qualified_id ?? `${b.project ?? projectOf(i) ?? ""}#${b.short_id}`, closed: b.status === "closed" })),
			updated: i.updated_at ?? null, created: i.created_at ?? null, closed: isOpen ? null : { at: i.closed_at ?? null, ...closureOf(i) },
			queue: isOpen ? pos.get(i.short_id)?.at ?? null : null, ...(isOpen && pos.get(i.short_id)?.role ? { pick: pos.get(i.short_id).role } : {}),
			...(aside.has(i) ? { context: true } : {}), ...(isOpen && held.has(i.short_id) ? { held: held.get(i.short_id) } : {}) });
		for (const k of kids.get(key(i)) ?? []) add(k, depth + 1, [...path, i.short_id]);
	};
	for (const i of kids.get(null) ?? []) add(i, 0, []);
	for (const i of all.toSorted(order)) add(i, 0, []);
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

// A project's Issues and Board tabs, from issueTree's rows (null: none read), the read's error, evidence(id) ({ path,
// shown } of the issue's evidence folder, null without one), its board config, now and loop(id): what only the loops
// know of the issue (liveActivity's { live, check, pull }, and since: when its live session started, from the answer's
// whole reads; loop null: not known), and { waits, started } (queueOf's, what the loop knows of its own project):
// { error, statuses (the status control's choices past
// All), rows, orders, board, kata }, kept small: an answer carries every project's. kata: the kata project its rows are
// in (a qualified id is `<kata>#<issue>`; null with no rows). rows, in issueTree's order: { id ("issue
// <dir> <issue id>", the selection's), issue, up (its parent's place in rows, 1 the first; absent at the top), path
// (issueTree's: its ancestors' ids, outermost first), depth, kids (how many rows are its children), context (true for an
// ancestor issueTree added only for the issues under it: never a card, never counted, never a match of the block's
// filters), closed (true for a closed one), status (work.status), ticket (issueTree's), activity (issueTree's, with
// liveActivity: a working one no live session holds is interrupted, its session's check is a verification stage, a
// followed pull request says what it waits for), title, note (how a closed one was closed, closureOf's label: Done,
// Won't fix, Duplicate, Superseded, No change needed; Closed when kata gave no reason), badge (the status cell: Blocked
// in error, `blocked by <ids>` its tooltip, while an open issue blocks it; a closed one's Closed muted; else its
// activity's label, else its ticket's, toned by its status), owner, priority
// (P0-P4), age (how long since it was updated: `5m`, `3h`, `2d`), children (closed/total on a parent: resolved, not
// necessarily delivered), elapsed (how long an open one's live session has run, `4m`, from loop's since: never guessed
// from another time), queue (an open issue's place in the loop's picks, 1 the next), held (why the loop holds an
// open issue back, --queue's), attention (needs-human or stuck: work.attention while it waits on a person), hold (a
// blocked one's typed cause: question, retry_limit, budget, stuck, approval or publication), blockers (how many open issues block an
// open one), acceptance (true for an issue labelled acceptance: a criterion, not work), evidence and updated (updated_at:
// the issue sheet reads it again when it changes) }; absent fields are
// empty. orders: { queue (the loop's picks alone, in pick order: the Issues tab's flat Queue list), priority, updated,
// created: every row's place, each child under its parent, siblings open first, then by priority (none last), updated
// and created newest first; ties keep issueTree's order }. board (the project's config: { columns: [{ title, statuses }], doneDays }, BOARD
// without one): the Board tab's columns in its order, each { id (its first status; Done's is "done"), label (its title),
// cards }, then Done unless doneDays is 0: every open issue whose work.status is in the column a card, ordered by its place
// in the loop's picks (none last), then priority (none last), then oldest first; Done the closed ones, newest closed first.
// doneDays: how far back Done and the Issues tab's closed control reach (0: neither); hidden: how many open issues have a
// work.status in no column. A card: { at (its row's place in rows), warn (attention's message, else its state, while it is
// needs-human or stuck), blocked (`blocked by <ids>` while an open issue blocks it) }. An issue labelled acceptance is no card.
// queue: queueOf's, the Project block's Queue. graph: graphOf's (src/tower/graph.ts), the Project block's Graph.
const STATUS_TONE = { triage: "muted", ready: "info", building: "accent", review: "info", reviewing: "accent", rejected: "warning", approved: "success", blocked: "warning" };
// How long ago t (an ISO time) was, in one unit: minutes under an hour, hours under two days, else days; "" for a
// time that isn't one or lies after now.
const age = (now, t) => {
	const m = Math.floor((now - Date.parse(t)) / 60_000);
	return !(m >= 0) ? "" : m < 60 ? `${m}m` : m < 2880 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
};

// The Project block's Queue, what the loop schedules (never a backlog a person orders), from issueTree's list, the
// rows' places (at, 1 the first) and what only the loop knows: waits (status --json's: the picks clash detection holds
// back this fill, { id, with, withTitle, why }) and started (id -> when a session of the loop took it, ms):
// - next: the picks in the loop's order, each { at, rank (its absolute place among the picks: a search keeps it), role
//   (what the session will do: Implement, Review, Revise after a review, Fix after a failed check, Rebase after a
//   conflict, Rework when an old record says no cause) }, less the ones a clash holds back;
// - flight: the issues a session works on now, longest running first, each { at, since (`4m`; "" unknown) };
// - held: the picks a clash holds back, then the open issues no role would pick, in --queue's order, each { at, kind,
//   why (one sentence), with (the related issues' ids: the session it waits for, the open blockers) }; kind collision (a
//   temporary wait: it may change the same files as a running session), blocker (open blocked-by issues in kata),
//   schedule, someday, intake, you (it waits on your answer: Needs you) or source (a tracker ticket's mirror). A parent
//   with open children isn't held back: its children are the work, and each says why it waits.
const ROLE = { review: "Revise", verification: "Fix", conflict: "Rebase" };
const and = (xs) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
function queueOf(list, now, waits, started) {
	const at = new Map(list.map((i, n) => [i.id, n + 1]));
	const title = (id) => list[at.get(id) - 1]?.title ?? id;
	const clash = new Map(waits.filter((w) => at.has(w.id)).map((w) => [w.id, w]));
	const open = list.filter((i) => i.state !== "closed" && !i.context);
	const next = open.filter((i) => i.queue != null && !clash.has(i.id)).sort((a, b) => a.queue - b.queue)
		.map((i) => ({ at: at.get(i.id), rank: i.queue, role: i.pick === "evaluator" ? "Review" : ROLE[i.cause?.returned] ?? (i.status === "rejected" ? "Rework" : "Implement") }));
	const flight = open.filter((i) => i.activity && !i.activity.waiting && started.has(i.id)).sort((a, b) => started.get(a.id) - started.get(b.id))
		.map((i) => ({ at: at.get(i.id), since: age(now, new Date(started.get(i.id)).toISOString()) }));
	const heldOf = (i) => {
		const why = i.held.why ?? "";
		if (/^blocked by /.test(why)) {
			const ids = i.blockedBy.length ? i.blockedBy : why.slice(11).split(", ");
			return { kind: "blocker", why: `Waiting for ${ids.length === 1 ? "" : `${ids.length} issues: `}${and(ids.map(title))}.`, with: ids };
		}
		const kinds = [[/^scheduled for /, "schedule", `Scheduled for ${why.slice(14)}.`], [/^someday$/, "someday", "Set aside for someday."],
			[/^waits for intake$/, "intake", "Waiting for intake to admit it."], [/^waiting on you$/, "you", "Waiting on your answer under Needs you."]];
		const [, kind, text] = kinds.find(([re]) => re.test(why)) ?? [null, i.labels.includes("source") ? "source" : "blocker", why ? `${why[0].toUpperCase()}${why.slice(1)}.` : "Not ready yet."];
		return { kind, why: text, with: [] };
	};
	const held = [
		...open.filter((i) => clash.has(i.id)).sort((a, b) => (a.queue ?? 1e9) - (b.queue ?? 1e9)).map((i) => {
			const w = clash.get(i.id);
			return { at: at.get(i.id), kind: "collision", why: `May change the same files as “${w.withTitle ?? title(w.with)}” (${w.why}). The loop checks again when that session finishes.`, with: [w.with] };
		}),
		...open.filter((i) => i.held && !clash.has(i.id) && !(i.children?.open > 0)).sort((a, b) => a.held.at - b.held.at).map((i) => ({ at: at.get(i.id), ...heldOf(i) })),
	];
	return { next, flight, held };
}
export function issueView(dir, issues, error, evidence, board, now, loop = null, { waits = [], started = new Map() } = {}) {
	const list = issues ?? [], stack = [];
	const rows = list.map((i, n) => {
		const closed = i.state === "closed", total = i.children.open + i.children.closed, ev = evidence(i.id);
		stack.length = i.depth;
		const up = stack[i.depth - 1];
		stack.push(n + 1);
		const lp = loop?.(i.id) ?? {}, activity = liveActivity(i.activity ?? null, lp);
		const word = activity?.label ?? TICKETS[i.ticket];
		const badge = i.blockedBy.length && !closed ? { text: TICKETS.blocked, tone: "error", title: `blocked by ${i.blockedBy.join(", ")}` }
			: closed ? { text: TICKETS.closed, tone: "muted" } : word ? { text: word, tone: { interrupted: "warning", unknown: "muted" }[activity?.key] ?? STATUS_TONE[i.status] ?? "muted" } : null;
		const since = i.updated ? age(now, i.updated) : "", elapsed = !closed && lp.since != null ? ago(now, lp.since, { secs: true, bare: true }) : "";
		return { id: `issue ${dir} ${i.id}`, issue: i.id, ...(up ? { up } : {}), ...(i.path?.length ? { path: i.path } : {}), depth: i.depth, kids: 0, ...(i.context ? { context: true } : {}),
			...(closed ? { closed, note: i.closed?.label ?? "Closed" } : {}), ...(i.status ? { status: i.status } : {}), ...(i.ticket ? { ticket: i.ticket } : {}), ...(activity ? { activity } : {}),
			title: i.title ?? i.id, ...(badge ? { badge } : {}), ...(i.owner ? { owner: i.owner } : {}),
			...(i.priority != null ? { priority: `P${i.priority}` } : {}), ...(since ? { age: since } : {}), ...(total ? { children: `${i.children.closed}/${total}` } : {}),
			...(elapsed ? { elapsed } : {}), ...(i.queue != null ? { queue: i.queue } : {}), ...(i.held ? { held: i.held.why } : {}),
			...(i.attention && !closed ? { attention: i.attention.state } : {}), ...(i.cause?.hold && !closed ? { hold: i.cause.hold } : {}),
			...(i.blockedBy.length && !closed ? { blockers: i.blockedBy.length } : {}), ...(i.labels.includes("acceptance") ? { acceptance: true } : {}),
			...(ev ? { evidence: ev } : {}), ...(i.updated ? { updated: i.updated } : {}) };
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
	return { ...(error ? { error } : {}), kata: list.find((i) => i.project)?.project ?? null, statuses: STATUSES, rows, orders, board: columns, doneDays: board.doneDays, hidden,
		queue: queueOf(list, now, waits, started), graph: graphOf(rows, list) };
}

// A listed project's Issues and Board tabs as the dashboard's tree, columns and issue sheet draw them (tern/ui/dashboard/issues.luau,
// board.luau) and the Project block's browser (tern/ui/project/browser.luau), from issueView's: { kata, statuses, doneDays,
// error (the issues read's, or absent), rows, orders, board, hidden, queue, more, runs (runsOf's, src/tower/runs.ts, which
// towerView puts on the view: the Run actions and states the inspector draws) }, under its key in shellIssues (issuesKey of its
// dir, which shell.projects[].issues names). A row is issueView's without its id and menu (its issue is the key here, its
// project the view's), its title its first TITLE_TEXT characters and each other text its first ISSUE_TEXT. A board column is
// issueView's with count, how many cards it has before any cut. A project with
// more than ISSUE_ROWS rows, or still over ISSUE_BYTES of JSON, keeps the first rows in the tree's order (a row's parent
// comes before it, so every kept row's parent is kept), more counting the rest: orders, the board's cards, the queue's
// entries and the graph's levels, cards and edges keep the kept rows (a held entry's why its first ISSUE_TEXT characters, an
// edge's pairs those between kept rows, what the graph cut counted in more: keepGraph), each row's kids counts its kept children.
export const ISSUE_ROWS = 500, ISSUE_BYTES = 128 * 1024;
const ISSUE_TEXT = 200, TITLE_TEXT = 400; // a title stays whole well past the 300 characters the Project browser is checked with
export const issuesKey = (dir) => createHash("sha256").update(dir).digest("hex").slice(0, 16);
export function shellIssuesOf(view) {
	const cap = (s, n = ISSUE_TEXT) => (typeof s === "string" && s.length > n ? `${s.slice(0, n - 1)}…` : s);
	const all = view.rows.map(({ id, ...r }) => ({ ...r, title: cap(r.title, TITLE_TEXT), ...(r.note ? { note: cap(r.note) } : {}), ...(r.owner ? { owner: cap(r.owner) } : {}),
		...(r.held ? { held: cap(r.held) } : {}), ...(r.badge?.title ? { badge: { ...r.badge, title: cap(r.badge.title) } } : {}) }));
	const keep = (n) => {
		const rows = all.slice(0, n).map((r) => ({ ...r, kids: 0 }));
		for (const r of rows) if (r.up) rows[r.up - 1].kids++;
		const kept = (list) => list.filter((at) => at <= n);
		return { ...(view.error ? { error: view.error } : {}), kata: view.kata ?? null, statuses: view.statuses, doneDays: view.doneDays, rows,
			orders: Object.fromEntries(Object.entries(view.orders).map(([k, list]) => [k, kept(list)])),
			board: view.board.map((c) => ({ ...c, count: c.cards.length, cards: c.cards.filter((k) => k.at <= n) })), hidden: view.hidden,
			queue: { next: view.queue.next.filter((x) => x.at <= n), flight: view.queue.flight.filter((x) => x.at <= n), held: view.queue.held.filter((x) => x.at <= n).map((x) => ({ ...x, why: cap(x.why) })) },
			graph: keepGraph(view.graph, n), ...(view.runs ? { runs: view.runs } : {}), boost: view.boost ?? null, batch: view.batch ?? null,
			more: all.length - n };
	};
	let n = Math.min(all.length, ISSUE_ROWS), out = keep(n);
	while (n > 0 && Buffer.byteLength(JSON.stringify(out)) > ISSUE_BYTES) out = keep(n = Math.floor(n * 0.9));
	return out;
}

// graph (graphOf's) with only what the first n rows draw: their levels, cards and edges, each edge's pairs between them.
// Neither flag of a kept edge changes: its direct pair joins its two kept cards, so only indirect pairs are cut, and its
// dashed arrow stays even with none left to list. What is cut is counted, never made up: an edge's more (its pairs left
// out) and a level's more (every pair it left out, those of edges cut with an endpoint too), each only when above 0.
function keepGraph(graph, n) {
	const ok = (k) => typeof k !== "number" || k <= n;
	const level = (l) => {
		let more = 0;
		const edges = [];
		for (const e of l.edges) {
			const pairs = e.pairs.filter(([b, d]) => ok(b) && ok(d)), cut = e.pairs.length - pairs.length;
			more += cut;
			if (ok(e.from) && ok(e.to)) edges.push({ ...e, pairs, ...(cut ? { more: cut } : {}) });
		}
		return { ...l, cards: l.cards.filter((c) => ok(c.at ?? c.ref)), edges, ...(more ? { more } : {}) };
	};
	return { links: graph.links.filter(([b, d]) => b <= n && d <= n), levels: graph.levels.filter((l) => l.at <= n).map(level) };
}
