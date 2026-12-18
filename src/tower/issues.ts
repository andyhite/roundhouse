// The tower's issues: a project's issue tree from its kata reads (issueTree, and missingParents: the parents collect.ts
// reads with kata show), its Issues and Board tabs (issueView) and the dashboard's tree, columns and issue sheet
// (shellIssuesOf, under issuesKey). Pure; towerView (src/tower/tower-view.ts) composes it.
import { createHash } from "node:crypto";
import { BOARD, isObject } from "../config/load.ts";
import { classify } from "../issues/kind.ts";
import { activityOf, causeOf, closureOf, liveActivity, STATUSES, TICKETS, ticketOf } from "../issues/status.ts";
import type { Activity, KataIssue, LiveInfo, Ticket } from "../issues/status.ts";
import type { QueueAnswer } from "../loop/next.ts";
import { ago } from "../runtime/time.ts";
import type { Wait } from "./facts.ts";
import { graphOf } from "./graph.ts";
import type { Edge, Graph, Key, Level } from "./graph.ts";
import type { Batch, BoostOffer, Runs } from "./runs.ts";

// The project's board config (config's `board`; BOARD without one).
export interface Board { readonly columns: readonly { readonly title: string; readonly statuses: readonly string[] }[]; readonly doneDays: number }
// One row of issueTree's answer (each section's `issues`; the fields are described below).
export interface IssueRow {
	id: string; project: string | null; title: string | null; state?: string; status: string | null; ticket: Ticket | null; activity: Activity | null;
	cause: { hold: string | null; returned: string | null } | null; attention: { state: string; message: string | null } | null; owner: string | null; priority: number | null;
	labels: string[]; parent: string | null; path: string[]; depth: number; children: { open: number; closed: number }; blockedBy: string[];
	prereqs: { id: string; ref: string; closed: boolean }[]; updated: string | null; created: string | null;
	closed: { at: string | null; reason?: string | null; label?: string; delivered?: boolean | null } | null; queue: number | null; pick?: string; context?: true; held?: { at: number; why: string };
}
// One row of issueView's `rows` (the Runs' markRuns changes ticket and activity in place).
export interface ViewRow {
	id: string; issue: string; up?: number; path?: string[]; depth: number; kids: number; context?: true; closed?: boolean; note?: string; status?: string; ticket?: string;
	activity?: { key: string; label: string; waiting?: boolean; run?: boolean }; title: string; badge?: { text: string; tone: string; title?: string }; owner?: string; priority?: string;
	age?: string; children?: string; elapsed?: string; queue?: number; held?: string; attention?: string; hold?: string; blockers?: number; acceptance?: true;
	evidence?: { path: string; shown: string }; updated?: string;
}
export interface Queue {
	next: { at: number; rank: number; role: string }[]; flight: { at: number; since: string }[];
	held: { at: number; kind: string; why: string; with: string[] }[];
}
export interface BoardColumn { id: string; label: string; cards: { at: number; warn?: string; blocked?: string }[] }
export interface IssueView {
	error?: string; kata: string | null; statuses: typeof STATUSES; rows: ViewRow[]; orders: Record<string, number[]>; board: BoardColumn[]; doneDays: number; hidden: number;
	queue: Queue; graph: Graph; runs?: Runs | null; boost?: BoostOffer | null; batch?: Batch | null;
}
// What only the loops know of an issue (tower-view.ts's loop reads): liveActivity's, and since: when its live session started.
export type LoopOf = (id: string) => LiveInfo & { since?: number };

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
// tree, outermost first), children ({ open, closed } counts of its deliverable children: closed counts every resolved one,
// shipped or not; a Criterion, Task or malformed record under it is no child here, src/issues/kind.ts; a Task is no row either),
// blockedBy (the open blockers' ids), prereqs (every blocked_by link, open or closed: { id, ref (its qualified id), closed }: the
// Graph's, graph.ts), updated (updated_at), created (created_at), closed ({ at, reason, label,
// delivered }: closureOf's, for a closed issue, else null), queue (an open issue's place in the picks, 1 the next, else
// null) and pick (the role that picks it, generator or evaluator, while queue is set) }, and held ({ at: its place in
// --queue's notReady, why }) on an open issue the loop holds back.
// Never a body or a comment.
export function issueTree(open: KataIssue[], closed: KataIssue[], queue: QueueAnswer, now: number, doneDays: number = BOARD.doneDays, context: KataIssue[] = []): IssueRow[] {
	// a Task is a step of its parent's plan, never a row (the parent's plans --json shows it)
	const notTask = (i: KataIssue) => classify(i).kind !== "task";
	const { all: listed, ctx } = treeIssues(open.filter(notTask), closed.filter(notTask), now, doneDays, context);
	const aside = new Set(ctx), all = [...listed, ...ctx];
	const key = issueKey, has = new Set(all.map(key));
	const pos = new Map(queue.ready.map((p, n): [string, { at: number; role: string | null }] => [p.id, { at: n + 1, role: p.role ?? null }]));
	const held = new Map((queue.notReady ?? []).map((p, n): [string, { at: number; why: string }] => [p.id, { at: n + 1, why: p.why }]));
	const order = (a: KataIssue, b: KataIssue) => Number(a.status === "closed") - Number(b.status === "closed") || (numberOf(a.priority) ?? 1e9) - (numberOf(b.priority) ?? 1e9) || (a.created_at ?? "").localeCompare(b.created_at ?? "");
	const kids = Map.groupBy(all.toSorted(order), (i) => (i.parent && has.has(key(i.parent)) ? key(i.parent) : null));
	// kata's child_counts count children of every kind: the Criteria, Tasks and malformed records listed under an issue come
	// off them, so the counts are deliverables alone and its first Task or Criterion changes none. shortcut: one closed
	// before the closed list's newest 200 stays in closed; read each parent's children if that skews a count.
	const steps = Map.groupBy([...open, ...closed].filter((i) => i.parent && ["task", "criterion", "malformed"].includes(classify(i).kind)), (i) => key(i.parent ?? {}));
	const rows: IssueRow[] = [], reached = new Set<string>();
	const add = (i: KataIssue, depth: number, path: string[]) => {
		if (reached.has(key(i))) return;
		reached.add(key(i));
		const id = i.short_id ?? "", m = i.metadata ?? {}, att = m["work.attention"], isOpen = i.status !== "closed", cause = causeOf(i);
		const k = countsOf(i), mine = steps.get(key(i)) ?? [], shut = mine.filter((s) => s.status === "closed").length;
		const c = { open: Math.max(0, k.open - (mine.length - shut)), closed: Math.max(0, k.total - k.open - shut) };
		const place = pos.get(id), hold = held.get(id);
		rows.push({ id, project: projectOf(i), title: i.title ?? null, state: i.status, status: textOf(m["work.status"]), ticket: ticketOf(i), activity: activityOf(i),
			cause: cause.hold || cause.returned ? cause : null, attention: typeof att === "string" && att && att !== "ok" ? { state: att, message: textOf(m["work.attention_msg"]) } : null,
			owner: i.owner ?? null, priority: numberOf(i.priority), labels: (i.labels ?? []).map((l) => (typeof l === "string" ? l : l.label)), parent: i.parent?.short_id ?? null, path, depth,
			children: c, blockedBy: (i.blocked_by ?? []).filter((b) => b.status !== "closed").map((b) => b.short_id ?? ""),
			prereqs: (i.blocked_by ?? []).map((b) => ({ id: b.short_id ?? "", ref: b.qualified_id ?? `${b.project ?? projectOf(i) ?? ""}#${b.short_id}`, closed: b.status === "closed" })),
			updated: i.updated_at ?? null, created: i.created_at ?? null, closed: isOpen ? null : { at: i.closed_at ?? null, ...closureOf(i) },
			queue: isOpen ? place?.at ?? null : null, ...(isOpen && place?.role ? { pick: place.role } : {}),
			...(aside.has(i) ? { context: true as const } : {}), ...(isOpen && hold ? { held: hold } : {}) });
		for (const k of kids.get(key(i)) ?? []) add(k, depth + 1, [...path, id]);
	};
	for (const i of kids.get(null) ?? []) add(i, 0, []);
	for (const i of all.toSorted(order)) add(i, 0, []);
	return rows;
}

const issueKey = (i: KataIssue): string => i.qualified_id ?? i.short_id ?? "";
const projectOf = (r: KataIssue): string | null => r.project ?? r.qualified_id?.split("#")[0] ?? null;
// kata's priority and child counts reach us as unknown: only numbers count.
const numberOf = (v: unknown): number | null => (typeof v === "number" ? v : null);
const textOf = (v: unknown): string | null => (typeof v === "string" ? v : null);
const countsOf = (i: KataIssue): { open: number; total: number } => {
	const c = i.child_counts;
	return isObject(c) && typeof c.open === "number" && typeof c.total === "number" ? { open: c.open, total: c.total } : { open: 0, total: 0 };
};
// What issueTree draws: all (the open issues and those closed in the last doneDays), ctx (each one's ancestors in its own
// project that aren't among all, from closed or context) and missing (the parent refs, { short_id, qualified_id, … } as
// kata gives a parent, found in neither: what tower reads with kata show).
function treeIssues(open: KataIssue[], closed: KataIssue[], now: number, doneDays: number, context: KataIssue[]): { all: KataIssue[]; ctx: KataIssue[]; missing: KataIssue[] } {
	const since = now - doneDays * 86_400_000;
	const all = [...open, ...(doneDays > 0 ? closed.filter((i) => i.status === "closed" && Date.parse(i.closed_at ?? "") >= since) : [])];
	const has = new Set(all.map(issueKey)), pool = new Map([...closed, ...context].map((i): [string, KataIssue] => [issueKey(i), i]));
	const ctx: KataIssue[] = [], missing: KataIssue[] = [];
	const up = (i: KataIssue) => {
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
export const missingParents = (open: KataIssue[], closed: KataIssue[], now: number, doneDays: number = BOARD.doneDays, context: KataIssue[] = []): KataIssue[] => treeIssues(open, closed, now, doneDays, context).missing;
const KEY_TONE: Record<string, string> = { interrupted: "warning", unknown: "muted" };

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
const STATUS_TONE: Record<string, string> = { triage: "muted", ready: "info", building: "accent", review: "info", reviewing: "accent", rejected: "warning", approved: "success", blocked: "warning" };
// How long ago t (an ISO time) was, in one unit: minutes under an hour, hours under two days, else days; "" for a
// time that isn't one or lies after now.
const age = (now: number, t: string) => {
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
const ROLE: Record<string, string> = { review: "Revise", verification: "Fix", conflict: "Rebase" };
const and = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
function queueOf(list: IssueRow[], now: number, waits: Wait[], started: Map<string, number>): Queue {
	const at = new Map(list.map((i, n): [string, number] => [i.id, n + 1]));
	const place = (id: string) => at.get(id) ?? 0; // the rows' places: waits and started only name listed issues
	const title = (id: string) => list[place(id) - 1]?.title ?? id;
	const clash = new Map(waits.filter((w) => at.has(w.id)).map((w): [string, Wait] => [w.id, w]));
	const open = list.filter((i) => i.state !== "closed" && !i.context);
	const next = open.filter((i) => i.queue != null && !clash.has(i.id)).sort((a, b) => (a.queue ?? 0) - (b.queue ?? 0))
		.map((i) => ({ at: place(i.id), rank: i.queue ?? 0, role: i.pick === "evaluator" ? "Review" : ROLE[i.cause?.returned ?? ""] ?? (i.status === "rejected" ? "Rework" : "Implement") }));
	const flight = open.filter((i) => i.activity && !i.activity.waiting && started.has(i.id)).sort((a, b) => (started.get(a.id) ?? 0) - (started.get(b.id) ?? 0))
		.map((i) => ({ at: place(i.id), since: age(now, new Date(started.get(i.id) ?? 0).toISOString()) }));
	const heldOf = (i: IssueRow, held: { why?: string }): { kind: string; why: string; with: string[] } => {
		const why = held.why ?? "";
		if (/^blocked by /.test(why)) {
			const ids = i.blockedBy.length ? i.blockedBy : why.slice(11).split(", ");
			return { kind: "blocker", why: `Waiting for ${ids.length === 1 ? "" : `${ids.length} issues: `}${and(ids.map(title))}.`, with: ids };
		}
		const kinds: [RegExp, string, string][] = [[/^scheduled for /, "schedule", `Scheduled for ${why.slice(14)}.`], [/^someday$/, "someday", "Set aside for someday."],
			[/^waits for intake$/, "intake", "Waiting for intake to admit it."], [/^waiting on you$/, "you", "Waiting on your answer under Needs you."]];
		const found = kinds.find(([re]) => re.test(why));
		return { kind: found?.[1] ?? (i.labels.includes("source") ? "source" : "blocker"), why: found?.[2] ?? (why ? `${why[0].toUpperCase()}${why.slice(1)}.` : "Not ready yet."), with: [] };
	};
	const held = [
		...open.filter((i) => clash.has(i.id)).sort((a, b) => (a.queue ?? 1e9) - (b.queue ?? 1e9)).flatMap((i) => {
			const w = clash.get(i.id);
			return w ? [{ at: place(i.id), kind: "collision", why: `May change the same files as “${w.withTitle ?? title(w.with ?? "")}” (${w.why}). The loop checks again when that session finishes.`, with: [w.with ?? ""] }] : [];
		}),
		...open.flatMap((i) => (i.held && !clash.has(i.id) && !(i.children.open > 0) ? [{ i, held: i.held }] : [])).sort((a, b) => a.held.at - b.held.at).map(({ i, held }) => ({ at: place(i.id), ...heldOf(i, held) })),
	];
	return { next, flight, held };
}
export function issueView(dir: string, issues: IssueRow[] | null, error: string | null, evidence: (id: string) => { path: string; shown: string } | null, board: Board, now: number, loop: LoopOf | null = null,
	{ waits = [], started = new Map() }: { waits?: Wait[]; started?: Map<string, number> } = {}): IssueView {
	const list = issues ?? [], stack: number[] = [];
	const rows = list.map((i, n): ViewRow => {
		const closed = i.state === "closed", total = i.children.open + i.children.closed, ev = evidence(i.id);
		stack.length = i.depth;
		const up = stack[i.depth - 1];
		stack.push(n + 1);
		const lp = loop?.(i.id) ?? {}, activity = liveActivity(i.activity ?? null, lp);
		const word = activity?.label ?? (i.ticket ? TICKETS[i.ticket] : undefined);
		const tone = (activity ? KEY_TONE[activity.key] : undefined) ?? (i.status ? STATUS_TONE[i.status] : undefined) ?? "muted";
		const badge = i.blockedBy.length && !closed ? { text: TICKETS.blocked, tone: "error", title: `blocked by ${i.blockedBy.join(", ")}` }
			: closed ? { text: TICKETS.closed, tone: "muted" } : word ? { text: word, tone } : null;
		const since = i.updated ? age(now, i.updated) : "", elapsed = !closed && lp.since != null ? ago(now, lp.since, { secs: true, bare: true }) : "";
		return { id: `issue ${dir} ${i.id}`, issue: i.id, ...(up ? { up } : {}), ...(i.path?.length ? { path: i.path } : {}), depth: i.depth, kids: 0, ...(i.context ? { context: true as const } : {}),
			...(closed ? { closed, note: i.closed?.label ?? "Closed" } : {}), ...(i.status ? { status: i.status } : {}), ...(i.ticket ? { ticket: i.ticket } : {}), ...(activity ? { activity } : {}),
			title: i.title ?? i.id, ...(badge ? { badge } : {}), ...(i.owner ? { owner: i.owner } : {}),
			...(i.priority != null ? { priority: `P${i.priority}` } : {}), ...(since ? { age: since } : {}), ...(total ? { children: `${i.children.closed}/${total}` } : {}),
			...(elapsed ? { elapsed } : {}), ...(i.queue != null ? { queue: i.queue } : {}), ...(i.held ? { held: i.held.why } : {}),
			...(i.attention && !closed ? { attention: i.attention.state } : {}), ...(i.cause?.hold && !closed ? { hold: i.cause.hold } : {}),
			...(i.blockedBy.length && !closed ? { blockers: i.blockedBy.length } : {}), ...(i.labels.includes("acceptance") ? { acceptance: true } : {}),
			...(ev ? { evidence: ev } : {}), ...(i.updated ? { updated: i.updated } : {}) };
	});
	type Entry = { r: ViewRow; at: number; i: IssueRow };
	const byParent = Map.groupBy(rows.map((r, n): Entry => ({ r, at: n + 1, i: list[n] })), (x) => x.r.up ?? 0);
	for (const [up, kids] of byParent) if (up) rows[up - 1].kids = kids.length;
	const newest = (k: "updated" | "created") => (a: Entry, b: Entry) => (b.i[k] ?? "").localeCompare(a.i[k] ?? "");
	const by: Record<string, (a: Entry, b: Entry) => number> = { priority: (a, b) => (a.i.priority ?? 1e9) - (b.i.priority ?? 1e9), updated: newest("updated"), created: newest("created") };
	const orders: Record<string, number[]> = Object.fromEntries(Object.entries(by).map(([k, cmp]) => {
		const out: number[] = [];
		const walk = (up: number) => {
			for (const x of (byParent.get(up) ?? []).toSorted((a, b) => Number(a.r.closed ?? false) - Number(b.r.closed ?? false) || cmp(a, b))) {
				out.push(x.at);
				walk(x.at);
			}
		};
		walk(0);
		return [k, out];
	}));
	orders.queue = list.flatMap((i, n) => (i.queue != null ? [{ q: i.queue, at: n + 1 }] : [])).sort((a, b) => a.q - b.q).map((x) => x.at);
	const colOf = new Map(board.columns.flatMap((c, n) => c.statuses.map((s): [string, number] => [s, n])));
	const kept = list.map((i, n) => ({ i, at: n + 1 })).filter(({ i }) => !i.context && !i.labels.includes("acceptance") && (i.state === "closed" || i.status));
	const hidden = kept.filter(({ i }) => i.state !== "closed" && !colOf.has(i.status ?? "")).length;
	const cards = Map.groupBy(kept, ({ i }) => (i.state === "closed" ? "done" : colOf.get(i.status ?? "")));
	type Kept = (typeof kept)[number];
	const pick = (a: Kept, b: Kept) => (a.i.queue ?? 1e9) - (b.i.queue ?? 1e9) || (a.i.priority ?? 1e9) - (b.i.priority ?? 1e9) || (a.i.created ?? "").localeCompare(b.i.created ?? "");
	const newestClosed = (a: Kept, b: Kept) => (b.i.closed?.at ?? "").localeCompare(a.i.closed?.at ?? "");
	const cols: { id: string; label: string; key: number | "done"; cmp: (a: Kept, b: Kept) => number }[] = [...board.columns.map((c, n) => ({ id: c.statuses[0], label: c.title, key: n, cmp: pick })),
		...(board.doneDays > 0 ? [{ id: "done", label: "Done", key: "done" as const, cmp: newestClosed }] : [])];
	const columns = cols.map(({ id, label, key, cmp }) => ({ id, label, cards: (cards.get(key) ?? []).toSorted(cmp)
		.map(({ i, at }) => ({ at, ...(i.attention && ["needs-human", "stuck"].includes(i.attention.state) ? { warn: i.attention.message || i.attention.state } : {}),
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
export const issuesKey = (dir: string) => createHash("sha256").update(dir).digest("hex").slice(0, 16);
// A project's Issues view as the dashboard draws it (shellIssuesOf).
export interface ShellIssues {
	error?: string; kata: string | null; statuses: typeof STATUSES; doneDays: number; rows: Omit<ViewRow, "id">[]; orders: Record<string, number[]>; board: (BoardColumn & { count: number })[]; hidden: number;
	queue: Queue; graph: Graph; runs?: Runs | null; boost: BoostOffer | null; batch: Batch | null; more: number;
}
export function shellIssuesOf(view: IssueView): ShellIssues {
	const cap = (s: string, n = ISSUE_TEXT) => (typeof s === "string" && s.length > n ? `${s.slice(0, n - 1)}…` : s);
	const all = view.rows.map(({ id, ...r }) => ({ ...r, title: cap(r.title, TITLE_TEXT), ...(r.note ? { note: cap(r.note) } : {}), ...(r.owner ? { owner: cap(r.owner) } : {}),
		...(r.held ? { held: cap(r.held) } : {}), ...(r.badge?.title ? { badge: { ...r.badge, title: cap(r.badge.title) } } : {}) }));
	const keep = (n: number): ShellIssues => {
		const rows = all.slice(0, n).map((r) => ({ ...r, kids: 0 }));
		for (const r of rows) if (r.up) rows[r.up - 1].kids++;
		const kept = (list: number[]) => list.filter((at) => at <= n);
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
function keepGraph(graph: Graph, n: number): Graph {
	const ok = (k: Key) => typeof k !== "number" || k <= n;
	const level = (l: Level): Level => {
		let more = 0;
		const edges: Edge[] = [];
		for (const e of l.edges) {
			const pairs = e.pairs.filter(([b, d]) => ok(b) && ok(d)), cut = e.pairs.length - pairs.length;
			more += cut;
			if (ok(e.from) && ok(e.to)) edges.push({ ...e, pairs, ...(cut ? { more: cut } : {}) });
		}
		return { ...l, cards: l.cards.filter((c) => ok(c.at ?? c.ref ?? "")), edges, ...(more ? { more } : {}) };
	};
	return { links: graph.links.filter(([b, d]) => b <= n && d <= n), levels: graph.levels.filter((l) => l.at <= n).map(level) };
}
