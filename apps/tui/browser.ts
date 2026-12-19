// What the Project page's issue browser draws, without a terminal (a port of tern/ui/project/browser.luau's grouping,
// sorting, search and fold rules, view.luau's options and graph.luau's drilling): from a ShellIssues (src/tower/issues.ts;
// places are 1-based indexes into its rows) and the user's Browse state it answers lines (Tree, List, narrow Board's
// stacked lanes, the Graph's outline), Board lanes, the Graph's level and its layered text drawing, and whether a
// dependency may be added. Selection keys are issue ids everywhere (a graph's unlisted External card: its qualified ref),
// so a selection survives a layout switch. Edge lines carry what the app needs to draw `└──▶` (direct) and `└╌╌▶` (indirect).
import type { Graph } from "../../src/tower/graph.ts";
import type { ShellIssues } from "../../src/tower/issues.ts";
import { fit } from "./text.ts";

export type Layout = "tree" | "list" | "board" | "graph";
export type Group = "epic" | "status" | "priority" | "activity" | "attention" | "none"; // "none": List only
export type Sort = "project" | "priority" | "updated" | "title";
export type Closed = "collapsed" | "show" | "hide";
export interface ViewOpts { layout: Layout; groups: Record<"tree" | "list" | "board", Group>; sort: Sort; closed: Closed }

export const LAYOUTS: { id: Layout; label: string }[] = [{ id: "tree", label: "Tree" }, { id: "list", label: "List" }, { id: "board", label: "Board" }, { id: "graph", label: "Graph" }];
export const GROUPS: { id: Group; label: string }[] = [{ id: "epic", label: "Epic" }, { id: "status", label: "Ticket status" }, { id: "priority", label: "Priority" },
	{ id: "activity", label: "Activity" }, { id: "attention", label: "Attention" }, { id: "none", label: "None" }];
export const SORTS: { id: Sort; label: string }[] = [{ id: "project", label: "Project order" }, { id: "priority", label: "Priority" }, { id: "updated", label: "Updated" }, { id: "title", label: "Title" }];
export const CLOSED: { id: Closed; label: string }[] = [{ id: "collapsed", label: "Collapsed" }, { id: "show", label: "Show" }, { id: "hide", label: "Hide" }];

export const defaultOpts = (): ViewOpts => ({ layout: "tree", groups: { tree: "epic", list: "status", board: "status" }, sort: "project", closed: "collapsed" });
export const groupsFor = (layout: Layout) => GROUPS.filter((g) => g.id !== "none" || layout === "list");

export interface Browse { q: string; opts: ViewOpts; folds: string[]; more: string[]; gpath: string[] }
export const browse0 = (): Browse => ({ q: "", opts: defaultOpts(), folds: [], more: [], gpath: [] });

export type Line =
	| { kind: "group"; label: string; count: number }
	| { kind: "issue"; key: string; at: number; depth: number; parent: boolean; folded: boolean; context: boolean }
	| { kind: "closed"; key: string; depth: number; count: number; shown: boolean }
	| { kind: "edge"; key: string; depth: number; to: string; direct: boolean; indirect: boolean; pairs: [string, string][] };

type Row = ShellIssues["rows"][number];
type Key = Graph["levels"][number]["edges"][number]["from"];
const TICKETS: Record<string, string> = { backlog: "Backlog", todo: "To do", "in-progress": "In progress", blocked: "Blocked", closed: "Closed" };
const STATUS_ORDER = ["backlog", "todo", "in-progress", "blocked", "closed", "none"];
const PRI = ["Urgent", "High", "Normal", "Low", "Lowest"];
const HOLD: Record<string, string> = { question: "Question", approval: "Proposal" };
const OPEN_STATE: Record<string, string> = { todo: "Ready", backlog: "Not scheduled", "in-progress": "In progress", blocked: "Blocked" };

// What the row's status cell says (inspector.luau's Inspector.state label).
export function stateLabel(r: Row): string {
	if (r.closed) return r.note ?? "Closed";
	if (r.attention) return HOLD[r.hold ?? ""] ?? "Needs you";
	if (r.activity) return r.activity.label;
	if (r.blockers) return `Blocked by ${r.blockers}`;
	if (r.held) return "Held back";
	return OPEN_STATE[r.ticket ?? ""] ?? "";
}

const prio = (r: Row): number | null => (r.priority ? Number.parseInt(r.priority.slice(1), 10) : null);
const isNum = (n: number | null): n is number => n !== null && !Number.isNaN(n);

interface Prep {
	rows: Row[]; kids: Map<number, number[]>; parent: boolean[]; root: Map<number, number>; match: Map<number, boolean>; state: string[]; less: (a: number, b: number) => number;
}

// Rows as the browser reads them (Browser.prep): work children by parent's place (0: top) sorted, each row's top-level
// ancestor, whether it matches the search (or an ancestor does), and the sort.
function prep(v: ShellIssues, b: Browse): Prep {
	const rows = v.rows, q = b.q.toLowerCase();
	const kids = new Map<number, number[]>(), root = new Map<number, number>(), match = new Map<number, boolean>(), state: string[] = [""];
	rows.forEach((r, n) => {
		const i = n + 1;
		state[i] = stateLabel(r);
		if (r.acceptance) return;
		const up = r.up ?? 0;
		kids.set(up, [...(kids.get(up) ?? []), i]);
		root.set(i, (r.up && root.get(r.up)) || i);
		const own = !q || `${r.title} ${r.issue} ${v.kata ? `${v.kata}#${r.issue}` : r.issue} ${state[i]}`.toLowerCase().includes(q);
		match.set(i, own || (r.up !== undefined && match.get(r.up) === true));
	});
	const parent: boolean[] = [false];
	rows.forEach((r, n) => parent.push(!r.acceptance && (kids.has(n + 1) || (r.kids === 0 && r.children !== undefined))));
	const sort = b.opts.sort;
	const less = (a: number, c: number): number => {
		const x = rows[a - 1], y = rows[c - 1];
		if (!x || !y) return 0;
		if (!!x.closed !== !!y.closed) return x.closed ? 1 : -1;
		if (sort === "priority") { const d = (prio(x) ?? 9) - (prio(y) ?? 9); if (d) return d; }
		else if (sort === "updated") { const ux = x.updated ?? "", uy = y.updated ?? ""; if (ux !== uy) return ux > uy ? -1 : 1; }
		else if (sort === "title") { const tx = x.title.toLowerCase(), ty = y.title.toLowerCase(); if (tx !== ty) return tx < ty ? -1 : 1; }
		return a - c;
	};
	for (const k of kids.values()) k.sort(less);
	return { rows, kids, parent, root, match, state, less };
}

const groupOf = (P: Prep, i: number, g: Group): [string, string] => {
	const r = P.rows[i - 1];
	if (!r) return ["all", ""];
	if (g === "epic") {
		const root = P.root.get(i);
		return root && P.parent[root] ? [`e:${P.rows[root - 1]?.issue}`, P.rows[root - 1]?.title ?? ""] : ["noepic", "No epic"];
	}
	if (g === "status") {
		const t = r.ticket ?? (r.closed ? "closed" : undefined);
		return t && TICKETS[t] ? [t, TICKETS[t]] : ["none", "No status"];
	}
	if (g === "priority") {
		const n = prio(r);
		return isNum(n) && PRI[n] ? [`p${n}`, PRI[n]] : ["p9", "No priority"];
	}
	if (g === "activity") {
		const word = r.closed ? "Closed" : r.attention ? "Needs you" : r.blockers || r.ticket === "blocked" ? "Blocked" : P.state[i] || "No status";
		return [`a:${word}`, word];
	}
	if (g === "attention") return r.attention ? ["needs", "Needs you"] : ["ok", "No action needed"];
	return ["all", ""];
};

interface Bucket { key: string; label: string; items: number[]; root?: number }

// Grouping g's groups in order, those with items (Board by ticket status: every column but "No status").
function groups(P: Prep, g: Group, board: boolean): Bucket[] {
	const by = new Map<string, Bucket>(), order: Bucket[] = [];
	const add = (key: string, label: string, root?: number) => { const x: Bucket = { key, label, items: [], root }; by.set(key, x); order.push(x); };
	if (g === "status") for (const k of STATUS_ORDER) add(k, TICKETS[k] ?? "No status");
	else if (g === "priority") { PRI.forEach((label, n) => add(`p${n}`, label)); add("p9", "No priority"); }
	else if (g === "attention") { add("needs", "Needs you"); add("ok", "No action needed"); }
	else if (g === "epic") {
		for (const i of P.kids.get(0) ?? []) if (P.parent[i]) add(`e:${P.rows[i - 1]?.issue}`, P.rows[i - 1]?.title ?? "", i);
		add("noepic", "No epic");
	}
	for (const i of [...P.root.keys()].sort(P.less)) {
		const [k, label] = groupOf(P, i, g);
		if (!by.has(k)) add(k, label);
		by.get(k)?.items.push(i);
	}
	return order.filter((x) => x.items.length > 0 || (board && g === "status" && x.key !== "none"));
}

interface Fold { key: string; count: number; shown: boolean }

// Places a group draws ("self": its own, "ctx": an ancestor drawn for what is under it) and the closed issues Closed
// folds per container ("<gkey>><parent's id>", "" at top; flat: "<gkey>>"). fit: which items it draws (lists: no parents).
function include(P: Prep, b: Browse, items: number[], gkey: string, fit?: (i: number) => boolean, flat?: boolean) {
	const inc = new Map<number, "self" | "ctx">(), closed = new Map<string, Fold>();
	for (const i of items) {
		const r = P.rows[i - 1];
		if (!r || r.context || !P.match.get(i) || (fit && !fit(i))) continue;
		let ok = true;
		if (r.closed) {
			const c = flat ? `${gkey}>` : `${gkey}>${r.up ? P.rows[r.up - 1]?.issue ?? "" : ""}`;
			if (b.opts.closed === "hide") ok = false;
			else if (b.opts.closed === "collapsed" && b.q === "") {
				const x = closed.get(c) ?? { key: c, count: 0, shown: b.more.includes(c) };
				closed.set(c, x);
				x.count++;
				ok = x.shown;
			}
		}
		if (!ok) continue;
		inc.set(i, "self");
		for (let up = r.up; up && !inc.has(up); up = P.rows[up - 1]?.up) inc.set(up, "ctx");
	}
	return { inc, closed };
}

const issueLine = (P: Prep, i: number, depth: number, context: boolean, folds: string[]): Line => {
	const issue = P.rows[i - 1]?.issue ?? "";
	return { kind: "issue", key: issue, at: i, depth, parent: P.parent[i] === true, folded: P.parent[i] === true && folds.includes(issue), context };
};
const closedLine = (x: Fold, depth: number): Line => ({ kind: "closed", key: `more:${x.key}`, depth, count: x.count, shown: x.shown });
const countOf = (inc: Map<number, "self" | "ctx">) => [...inc.values()].filter((v) => v === "self").length;

function treeLines(v: ShellIssues, b: Browse): Line[] {
	const P = prep(v, b), g = b.opts.groups.tree, out: Line[] = [];
	const top: Fold = { key: ">", count: 0, shown: b.more.includes(">") };
	for (const x of groups(P, g, false)) {
		const gk = g === "epic" ? "" : x.key;
		const { inc, closed } = include(P, b, x.items, gk);
		const cTop = closed.get(`${gk}>`);
		if (g === "epic" && cTop) top.count += cTop.count;
		if (inc.size === 0 && !(g !== "epic" && cTop)) continue;
		const walk = (under: number, depth: number) => {
			for (const i of P.kids.get(under) ?? []) {
				const how = inc.get(i);
				if (!how) continue;
				const line = issueLine(P, i, depth, how === "ctx", b.folds);
				out.push(line);
				if (line.kind === "issue" && line.parent && !line.folded) walk(i, depth + 1);
			}
			const f = under > 0 ? closed.get(`${gk}>${P.rows[under - 1]?.issue}`) : undefined;
			if (f) out.push(closedLine(f, depth));
		};
		if (x.root && inc.has(x.root)) { // an epic is its own heading
			const line = issueLine(P, x.root, 0, inc.get(x.root) === "ctx", b.folds);
			out.push(line);
			if (line.kind === "issue" && !line.folded) walk(x.root, 1);
		} else {
			out.push({ kind: "group", label: x.label, count: countOf(inc) });
			walk(0, 0);
			if (g !== "epic" && cTop) out.push(closedLine(cTop, 0));
		}
	}
	if (top.count > 0) out.push(closedLine(top, 0));
	return out;
}

// The lanes of a flat layout (List groups, Board lanes): each group's drawn non-parent places and its closed fold.
function flat(v: ShellIssues, b: Browse, g: Group, board: boolean) {
	const P = prep(v, b);
	return groups(P, g, board).map((x) => {
		const { inc, closed } = include(P, b, x.items, x.key, (i) => !P.parent[i], true);
		const cards = x.items.filter((i) => inc.get(i) === "self");
		const cx = closed.get(`${x.key}>`);
		return { P, x, cards, cx, total: cards.length + (cx && !cx.shown ? cx.count : 0) };
	});
}

function listLines(v: ShellIssues, b: Browse): Line[] {
	const g = b.opts.groups.list, out: Line[] = [];
	for (const { P, x, cards, cx, total } of flat(v, b, g, false)) {
		if (cards.length === 0 && !cx) continue;
		if (g !== "none") out.push({ kind: "group", label: x.label, count: total });
		for (const i of cards) out.push(issueLine(P, i, 0, false, b.folds));
		if (cx) out.push(closedLine(cx, 0));
	}
	return out;
}

// Tree or List per the layout (search, folds, closed modes, grouping, sort); Board and Graph draw elsewhere: none.
export function lines(v: ShellIssues, b: Browse): Line[] {
	return b.opts.layout === "tree" ? treeLines(v, b) : b.opts.layout === "list" ? listLines(v, b) : [];
}

// Board lanes per its Group by: every ticket column always shown by status; no parents as cards. folded: the closed
// cards View's Closed (collapsed) keeps out of the lane.
export const lanes = (v: ShellIssues, b: Browse): { key: string; label: string; cards: number[]; folded: number }[] =>
	flat(v, b, b.opts.groups.board, true).map(({ x, cards, cx }) => ({ key: x.key, label: x.label, cards, folded: cx && !cx.shown ? cx.count : 0 }));

// The narrow Board: each lane's group line, its cards, then its closed fold.
export function stacked(v: ShellIssues, b: Browse): Line[] {
	const out: Line[] = [];
	for (const { P, x, cards, cx, total } of flat(v, b, b.opts.groups.board, true)) {
		out.push({ kind: "group", label: x.label, count: total });
		for (const i of cards) out.push(issueLine(P, i, 0, false, b.folds));
		if (cx) out.push(closedLine(cx, 0));
	}
	return out;
}

export interface GraphLevel {
	at: number; path: { id: string; title: string }[];
	cards: { key: string; at?: number; ref?: string; ext: boolean; x: number; y: number; label: string; parent: boolean }[]; edges: Graph["levels"][number]["edges"];
}

// The level gpath (parent ids, outermost first) drills to; an id that is no longer a parent of the level it is under
// (or has no level) ends the walk: the nearest level that still exists.
export function graphLevel(v: ShellIssues, gpath: string[]): GraphLevel {
	const path: GraphLevel["path"] = [];
	let at = 0;
	for (const id of gpath) {
		const n = v.rows.findIndex((r) => r.issue === id) + 1;
		const r = v.rows[n - 1];
		if (!r || (r.up ?? 0) !== at || !v.graph.levels.some((l) => l.at === n)) break;
		at = n;
		path.push({ id, title: r.title });
	}
	const level = v.graph.levels.find((l) => l.at === at);
	if (!level) return { at: 0, path: [], cards: [], edges: [] };
	const cards = level.cards.map((c) => {
		const r = c.at ? v.rows[c.at - 1] : undefined;
		return { key: r?.issue ?? c.ref ?? "", ...(c.at !== undefined ? { at: c.at } : {}), ...(c.ref !== undefined ? { ref: c.ref } : {}), ext: c.ext === true, x: c.x, y: c.y,
			label: r?.title ?? c.ref ?? "", parent: c.at !== undefined && v.graph.levels.some((l) => l.at === c.at) };
	});
	return { at, path, cards, edges: level.edges };
}

// S04 rule 5: one issue line per card in reading order, each outgoing edge an indented edge line under its prerequisite.
// An External card with no row (an unlisted issue's ref) has at 0 and is a context line keyed by its ref.
export function outline(v: ShellIssues, b: Browse): Line[] {
	const level = graphLevel(v, b.gpath), out: Line[] = [];
	const keyOf = (k: Key) => (typeof k === "number" ? v.rows[k - 1]?.issue ?? "" : k);
	const label = new Map(level.cards.map((c) => [c.key, c.label]));
	for (const c of level.cards) {
		out.push({ kind: "issue", key: c.key, at: c.at ?? 0, depth: 0, parent: c.parent, folded: false, context: c.ext });
		for (const e of level.edges) {
			if (keyOf(e.from) !== c.key) continue;
			const to = keyOf(e.to);
			out.push({ kind: "edge", key: `edge:${c.key}>${to}`, depth: 1, to: label.get(to) ?? to, direct: e.direct, indirect: e.indirect, pairs: e.pairs.map(([p, d]) => [keyOf(p), keyOf(d)]) });
		}
	}
	return out;
}

const CARD = 3, PITCH = 8, GAP = 2, MARGIN = 1, MIN_W = 14, MAX_W = 32;

// The level as a layered drawing in `cols` cells: cards in boxes on the tower's grid, an edge leaving the bottom of its
// prerequisite and ending in ▼ above its dependent (dashed when only indirect). ok is false when the grid's columns
// can't each hold MIN_W cells: the caller falls back to the outline. The selected card gets ▌ (focused) or ▏ beside it.
// shortcut: an edge to a card in the same or an earlier layer (a cycle the tower broke) has no room and is not drawn; the outline lists it.
export function canvas(level: GraphLevel, cols: number, sel: string | null, focused: boolean): { lines: string[]; ok: boolean } {
	if (level.cards.length === 0) return { lines: [], ok: true };
	const span = Math.max(...level.cards.map((c) => c.x)) + 1, rowsN = Math.max(...level.cards.map((c) => c.y)) + 1;
	const W = Math.min(MAX_W, Math.floor((cols - MARGIN + GAP) / span) - GAP);
	if (W < MIN_W) return { lines: [], ok: false };
	const height = (rowsN - 1) * PITCH + CARD;
	const grid = Array.from({ length: height }, () => Array<string>(cols).fill(" "));
	const put = (x: number, y: number, ch: string) => { const row = grid[y]; if (row && x >= 0 && x < cols) row[x] = ch; };
	const pos = new Map<string | number, { x: number; y: number }>();
	for (const c of level.cards) pos.set(c.at ?? c.ref ?? "", { x: MARGIN + Math.round(c.x * (W + GAP)), y: c.y * PITCH });
	const laneAt = new Map<number, number>(); // one horizontal lane per edge leaving a row, so bends never share one
	const hz: [number, number, number, boolean][] = [], vt: [number, number, number, boolean][] = [];
	for (const e of level.edges) {
		const pa = pos.get(e.from), pb = pos.get(e.to);
		if (!pa || !pb || pb.y < pa.y + PITCH) continue;
		const dashed = !e.direct, off = dashed ? -3 : 3;
		const xa = pa.x + Math.floor(W / 2) + off, xb = pb.x + Math.floor(W / 2) + off, y0 = pa.y + CARD, y1 = pb.y - 1;
		const lane = laneAt.get(y0) ?? 0;
		laneAt.set(y0, lane + 1);
		const ym = y0 + 1 + (lane % Math.max(1, y1 - y0 - 1));
		vt.push([xa, y0, ym - 1, dashed], [xb, ym + 1, y1 - 1, dashed]);
		if (xa === xb) vt.push([xa, ym, ym, dashed]);
		else { hz.push([Math.min(xa, xb) + 1, Math.max(xa, xb) - 1, ym, dashed]); put(xa, ym, xa < xb ? "╰" : "╯"); put(xb, ym, xa < xb ? "╮" : "╭"); }
		put(xb, y1, "▼");
	}
	// two runs along the same line merge (solid wins); only a perpendicular stroke makes a crossing
	const lay = (x: number, y: number, ch: string, same: string) => { const at = grid[y]?.[x] ?? " "; put(x, y, at === " " ? ch : same.includes(at) ? (ch === "─" || ch === "│" ? ch : at) : "┼"); };
	for (const [x0, x1, y, d] of hz) for (let x = x0; x <= x1; x++) lay(x, y, d ? "╌" : "─", "─╌");
	for (const [x, y0, y1, d] of vt) for (let y = y0; y <= y1; y++) lay(x, y, d ? "╎" : "│", "│╎");
	const seg = new Intl.Segmenter();
	for (const c of level.cards) {
		const p = pos.get(c.at ?? c.ref ?? "");
		if (!p) continue;
		const text = fit(`${c.ext ? "↗ " : c.parent ? "◫ " : ""}${c.label}`, W - 4, true);
		const rows = [`╭${"─".repeat(W - 2)}╮`, `│ ${text} │`, `╰${"─".repeat(W - 2)}╯`];
		rows.forEach((s, dy) => {
			let x = p.x;
			for (const { segment } of seg.segment(s)) { const w = Bun.stringWidth(segment); put(x, p.y + dy, segment); if (w === 2) put(x + 1, p.y + dy, ""); x += w; }
		});
		if (c.key === sel) put(p.x - 1, p.y + 1, focused ? "▌" : "▏");
	}
	return { lines: grid.map((r) => r.join("").trimEnd()), ok: true };
}

// The local pre-check before `issue <dependent> blocked-by add <blocker>` (src/issues/links.ts's sentences), decided on the
// rows' path and closed flags and the graph's links (place pairs, containment included).
export function linkRefusal(v: ShellIssues, blocker: string, dependent: string): string | null {
	const at = (id: string) => v.rows.findIndex((r) => r.issue === id) + 1;
	const b = at(blocker), d = at(dependent);
	if (!d) return `${dependent} isn't an issue of this project.`;
	if (!b) return `${blocker} isn't an issue of this project.`;
	if (blocker === dependent) return "An issue can't block itself.";
	if (v.rows[d - 1]?.path?.includes(blocker) || v.rows[b - 1]?.path?.includes(dependent)) return "A parent and its own child can't be linked: it already contains it.";
	const closed = [blocker, dependent].find((id) => v.rows[at(id) - 1]?.closed);
	if (closed) return `${closed} is closed: its dependencies don't change.`;
	if (v.graph.links.some(([x, y]) => x === b && y === d)) return `${blocker} already blocks ${dependent}.`;
	// a cycle: the dependent is already among the blocker's prerequisites, at any depth
	const seen = new Set([b]);
	for (const queue = [b]; queue.length; ) {
		const k = queue.shift() ?? 0;
		for (const [p, to] of v.graph.links) {
			if (to !== k) continue;
			if (p === d) return `That would make a cycle: ${dependent} already comes before ${blocker}.`;
			if (!seen.has(p)) { seen.add(p); queue.push(p); }
		}
	}
	return null;
}
