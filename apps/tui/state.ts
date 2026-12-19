// What the terminal views remember between frames, apart from the tree OpenTUI draws: the pages open (Dashboard, then a
// Project opened from it; or a Project alone, launched directly), and on each page its focused region and the selected
// row of every region (the Dashboard's sort and folded projects too), plus the one Dashboard dialog open, if any. A
// selection is kept by key (a project's id, an issue's id), so a list that changes under it keeps the same row, and by
// place, so a row that disappears hands the selection to its neighbour. Back pops a page and the page under it comes
// back as it was left: the focus history is the page stack. A resize keeps all of it; only which regions the width
// shows changes. Pure: the app (./app.ts) feeds it keys and the current rows' keys, and sends the loop action a
// Dashboard key asks for (./actions.ts).
// A Project page also keeps its browser (./browser.ts: layout, View options, search, folds, Graph level), the inspector's
// tab and opened items, the one dialog open over it, and a Graph link being chosen. Edits are never made here: a key
// that submits returns an effect for the app to run (`roundhouse issue …`, ./ops.ts), and its answer comes back through
// settled(). Drafts (a comment and the comment it replies to) are kept per project and issue on the Nav, across
// selection changes, pages, dialogs closed and refusals, until a post succeeds.
import { browse0, groupsFor, LAYOUTS, SORTS, CLOSED, type Browse, type ViewOpts } from "./browser.ts";
import { SORTS as COLUMNS, addDialog, findDialog, type Dialog as DashDialog, type Op, type Sort } from "./dashboard.ts";
import { TABS, type PubField, type Tab } from "./inspector.ts";
import { oneLine } from "./text.ts";

export type Region = "projects" | "needs" | "activity" | "issues" | "detail";
export interface Pick { key: string; at: number }
interface Common { region: Region; sel: Partial<Record<Region, Pick>> }
// A dialog over a Project page. busy: its edit is running (keys wait); error: why the last one was refused (kept draft).
export type Dialog = { busy: boolean; error: string | null } & (
	| { kind: "view"; draft: ViewOpts; field: number }
	| { kind: "comment"; issue: string; focus: "text" | "post" | "cancel" }
	| { kind: "label"; issue: string; text: string; pick: number }
	| { kind: "link"; blocker: string; dependent: string }
	| { kind: "unlink"; pairs: [string, string][]; pick: number }
	| { kind: "pub"; issue: string; rev: string; draft: Record<string, string>; field: number });
export interface ProjectPage extends Common {
	kind: "project"; id: string; inspector: boolean;
	browse: Browse; find: boolean; tab: Tab; expanded: string[]; linking: string | null; dialog: Dialog | null; notice: string | null;
}
export type DashboardPage = Common & { kind: "dashboard"; sort: Sort; folded: string[] };
export type Page = DashboardPage | ProjectPage;
export interface Draft { text: string; reply: string | null }
// dialog: the Dashboard's one dialog (./dashboard.ts: a project's actions, All loops, Add, Set up, Find)
export interface Nav { pages: Page[]; help: boolean; drafts: Record<string, Draft>; dialog: DashDialog | null } // pages never empty

// S04's width classes, recomputed on every resize, and the floor below which no layout is drawn.
export type Width = "wide" | "mid" | "narrow";
export const widthOf = (cols: number): Width => (cols >= 120 ? "wide" : cols >= 100 ? "mid" : "narrow");
export const FLOOR = { cols: 80, rows: 24 };
export const fits = (cols: number, rows: number) => cols >= FLOOR.cols && rows >= FLOOR.rows;

export const dashboard = (): Page => ({ kind: "dashboard", region: "projects", sel: {}, sort: { col: "order", desc: false }, folded: [] });
export const project = (id: string, issue: string | null = null): ProjectPage => ({
	kind: "project", id, inspector: false, region: "issues", sel: issue ? { issues: { key: issue, at: 0 } } : {},
	browse: browse0(), find: false, tab: "issue", expanded: [], linking: null, dialog: null, notice: null,
});
export const start = (page: Page): Nav => ({ pages: [page], help: false, drafts: {}, dialog: null });
export const top = (nav: Nav): Page => nav.pages[nav.pages.length - 1];
export const draftKey = (projectId: string, issue: string) => `${projectId}\t${issue}`;
export const draftOf = (nav: Nav, projectId: string, issue: string): Draft => nav.drafts[draftKey(projectId, issue)] ?? { text: "", reply: null };

// The regions a page shows at a width, in Tab order. A Project's Tree and List sit beside the inspector from 100 columns;
// narrower, and in Board and Graph (which take the whole width), the list shows alone and Enter opens the inspector as a page.
export const beside = (page: ProjectPage, width: Width) => width !== "narrow" && (page.browse.opts.layout === "tree" || page.browse.opts.layout === "list");
export function regions(page: Page, width: Width): Region[] {
	if (page.kind === "dashboard") return ["projects", "needs", "activity"];
	return beside(page, width) ? ["issues", "detail"] : page.inspector ? ["detail"] : ["issues"];
}
export function focus(page: Page, width: Width): Region {
	const shown = regions(page, width);
	return shown.includes(page.region) ? page.region : shown[0] ?? page.region;
}

// The selected row's index in keys (the region's rows now), -1 when it has none.
export function selected(page: Page, region: Region, keys: string[]): number {
	if (!keys.length) return -1;
	const p = page.sel[region];
	if (!p) return 0;
	const at = keys.indexOf(p.key);
	return at >= 0 ? at : Math.min(p.at, keys.length - 1);
}
export const selectedKey = (page: Page, region: Region, keys: string[]): string | null => keys[selected(page, region, keys)] ?? null;

export interface Key { name: string; sequence?: string; shift?: boolean; ctrl?: boolean; meta?: boolean }
// What a Project page's keys need to know of the rows drawn now (the app answers from the views and ./browser.ts).
export interface ProjectCtx {
	issue: () => string | null; // the selected issue (an issue line's or card's key), null on a fold or edge line
	exists: (issue: string) => boolean; // still among the project's rows
	board: string[][] | null; // the wide Board's lanes of card keys, null in any other layout
	isParent: (issue: string) => boolean;
	parent: (issue: string) => string | null;
	folded: (issue: string) => boolean;
	labels: (issue: string) => { on: string[]; all: string[] }; // the issue's labels, and every label to choose from
	// the publication editor for the choices in draft (which fields show follows what is picked: ./inspector.ts pubEditor)
	pub: (issue: string, draft?: Record<string, string>) => { rev: string; fields: PubField[] } | { why: string };
	refusal: (blocker: string, dependent: string) => string | null; // why that link can't be added (./browser.ts linkRefusal)
	pairs: (key: string) => [string, string][]; // the [blocker, dependent] links an edge line or a Graph card stands for
	comment: (key: string) => boolean; // an inspector item that is a comment (its key, c:<handle>, is what a reply targets)
	toggles: (key: string) => boolean; // an inspector item that opens in place (a criterion's findings)
}
export interface Ctx {
	width: Width;
	keys: (region: Region) => string[]; // the rows a region shows now, in order
	open: (region: Region, key: string) => { id: string; issue: string | null } | null; // the Project a Dashboard row opens
	project?: ProjectCtx;
	menu?: (key: string) => DashDialog | null; // the actions of the project a Dashboard row belongs to
	all?: () => DashDialog; // All loops (allDialog over the views now)
	move?: (key: string, delta: number) => Op | string; // reorder a project row: the op, or why not
	finds?: (text: string) => { id: string; issue: string | null }[]; // Find's results, in order: what each opens
}
// An edit the app runs for a Project page (./ops.ts), whose answer it hands back to settled().
export type Effect =
	| { kind: "comment"; project: string; issue: string; text: string; reply: string | null }
	| { kind: "label"; project: string; issue: string; op: "add" | "rm"; name: string }
	| { kind: "link"; project: string; op: "add" | "rm"; blocker: string; dependent: string }
	| { kind: "pub"; project: string; issue: string; rev: string; draft: Record<string, string> }
	| { kind: "labels"; project: string };
// quit: leave the app; scroll: how to move the focused inspector's viewport (the app bounds it); effect: an issue edit to
// run; op: a loop action to send (./actions.ts); notice: a line to show.
export type Scroll = { lines: number } | { pages: number } | "start" | "end";
export interface Outcome { nav: Nav; quit?: true; scroll?: Scroll; effect?: Effect; op?: Op; notice?: string }

const MOVES: Record<string, number> = { down: 1, j: 1, up: -1, k: -1, pagedown: 10, pageup: -10, end: Infinity, home: -Infinity };
const scrollOf = (step: number): Scroll => (step === Infinity ? "end" : step === -Infinity ? "start" : Math.abs(step) === 1 ? { lines: step } : { pages: Math.sign(step) });
const ARROWS: Record<string, number> = { down: 1, up: -1, pagedown: 10, pageup: -10, end: Infinity, home: -Infinity };
const segmenter = new Intl.Segmenter();
const chopped = (s: string) => { const all = [...segmenter.segment(s)]; return all.slice(0, -1).map((x) => x.segment).join(""); };
// A key that types text: a paste (its text) or one printable character.
const typed = (key: Key): string | null => {
	if (key.name === "paste") return key.sequence ?? "";
	if (key.ctrl || key.meta || !key.sequence || /[\u0000-\u001f\u007f]/.test(key.sequence)) return null;
	return key.sequence;
};
const line = (s: string) => s.replace(/\r\n?|\n/g, " "); // a single-line field: a pasted line break is a space
const clamp = (n: number, len: number) => Math.max(0, Math.min(len - 1, n));
const cycle = <T>(list: readonly T[], at: T, by: number): T => list[(list.indexOf(at) + by + list.length) % list.length] ?? at;

// A Dashboard dialog's keys: choices move and pick (a disabled one says why), an input takes text (a paste's line breaks
// become spaces: a field is one line); Esc closes either.
function inDialog(nav: Nav, d: DashDialog, key: Key, ctx: Ctx): Outcome {
	const set = (x: DashDialog | null): Nav => ({ ...nav, dialog: x });
	if (key.name === "escape") return { nav: set(null) };
	const step = key.name === "down" || key.name === "tab" ? 1 : key.name === "up" ? -1 : 0;
	if (d.kind === "choices") {
		if (step) return { nav: set({ ...d, at: (d.at + step + d.choices.length) % d.choices.length }) };
		if (key.name === "j" || key.name === "k") return { nav: set({ ...d, at: (d.at + (key.name === "j" ? 1 : -1) + d.choices.length) % d.choices.length }) };
		if (key.name !== "return") return { nav };
		const c = d.choices[d.at];
		if (!c) return { nav };
		if (!c.enabled) return { nav, notice: `${c.label}: ${c.why ?? "not available now"}` };
		return c.next ? { nav: set(c.next) } : { nav: set(null), ...(c.op ? { op: c.op } : {}) };
	}
	if (d.purpose === "find" && step) {
		const n = ctx.finds?.(d.text).length ?? 0;
		return { nav: set({ ...d, at: n ? Math.max(0, Math.min(n - 1, d.at + step)) : 0 }) };
	}
	if (key.name === "backspace") return { nav: set({ ...d, text: [...d.text].slice(0, -1).join(""), at: 0 }) };
	if (key.name === "return") {
		const text = d.text.trim();
		if (d.purpose === "find") {
			const hit = ctx.finds?.(d.text)[d.at];
			if (!hit) return { nav };
			return { nav: { ...nav, dialog: null, pages: [...nav.pages, project(hit.id, hit.issue)] } };
		}
		if (!text) return { nav, notice: d.purpose === "add" ? "Type a checkout's folder first." : "Type the check command first." };
		if (d.purpose === "add") return { nav: set(null), op: { kind: "add", path: text } };
		return d.setup ? { nav: set(null), op: { kind: "setup", ...d.setup, check: text } } : { nav };
	}
	const text = typed(key);
	return text !== null ? { nav: set({ ...d, text: d.text + oneLine(text), at: 0 }) } : { nav };
}

export function press(nav: Nav, key: Key, ctx: Ctx): Outcome {
	const page = top(nav), region = focus(page, ctx.width);
	const put = (p: Page): Nav => ({ ...nav, pages: [...nav.pages.slice(0, -1), p] });
	if (key.ctrl && key.name === "c") return { nav, quit: true };
	if (nav.dialog) return inDialog(nav, nav.dialog, key, ctx);
	if (page.kind === "project" && ctx.project && (page.dialog || page.find)) return projectModal(nav, page, key, ctx.project, put);
	if (key.name === "q") return { nav, quit: true };
	if (key.sequence === "?") return { nav: { ...nav, help: !nav.help } };
	if (nav.help) return { nav: key.name === "escape" ? { ...nav, help: false } : nav };
	if (page.kind === "project" && ctx.project) {
		const out = projectKey(nav, { ...page, notice: null }, region, key, ctx, ctx.project, put);
		if (out) return out;
	}
	if (key.name === "tab") {
		const shown = regions(page, ctx.width), at = shown.indexOf(region);
		return { nav: put({ ...page, region: shown[(at + (key.shift ? shown.length - 1 : 1)) % shown.length] ?? region }) };
	}
	const step = MOVES[key.name];
	if (step !== undefined) {
		if (region === "detail") {
			// The inspector's items take ↑↓ until the first or last; paging, Home/End and ↑↓ past an end scroll what the items don't reach.
			const keys = ctx.keys("detail"), at = selected(page, region, keys);
			if (Math.abs(step) !== 1 || (step < 0 ? at <= 0 : at >= keys.length - 1)) return { nav, scroll: scrollOf(step) };
		}
		return { nav: put(move(page, region, ctx.keys(region), step)) };
	}
	if (key.name === "return") {
		const keys = ctx.keys(region), row = keys[selected(page, region, keys)];
		if (row === undefined) return { nav };
		if (page.kind === "dashboard") {
			const to = ctx.open(region, row);
			return to ? { nav: { ...nav, pages: [...nav.pages, project(to.id, to.issue)] } } : { nav };
		}
		if (region === "issues") return { nav: put({ ...page, region: "detail", inspector: !beside(page, ctx.width) || page.inspector }) };
		return { nav };
	}
	if (key.name === "escape" || key.name === "backspace") {
		if (page.kind === "project" && (page.inspector || region === "detail")) return { nav: put({ ...page, inspector: false, region: "issues" }) };
		if (nav.pages.length > 1) return { nav: { ...nav, pages: nav.pages.slice(0, -1) } };
		return { nav };
	}
	if (page.kind !== "dashboard" || key.name === "paste") return { nav };
	// The Dashboard's own keys.
	const ch = key.sequence ?? "";
	if (ch === "A") return ctx.all ? { nav: { ...nav, dialog: ctx.all() } } : { nav };
	if (ch === "n" || ch === "+") return { nav: { ...nav, dialog: addDialog() } };
	if (ch === "/") return { nav: { ...nav, dialog: findDialog() } };
	if (ch === "s" || ch === "S") {
		const col = ch === "s" ? COLUMNS[(COLUMNS.indexOf(page.sort.col) + 1) % COLUMNS.length] : page.sort.col;
		return { nav: put({ ...page, sort: { col, desc: ch === "S" ? !page.sort.desc : false } }), notice: `Sorted by ${col}${ch === "S" && !page.sort.desc ? ", descending" : ""}` };
	}
	if (region !== "projects") return { nav };
	const keys = ctx.keys("projects"), row = keys[selected(page, "projects", keys)];
	if (row === undefined) return { nav };
	const id = row.split("\t")[0] ?? row;
	if (ch === "a" || ch === "m") { const d = ctx.menu?.(row); return d ? { nav: { ...nav, dialog: d } } : { nav }; }
	if (key.name === "space" || ch === " ") {
		const folded = page.folded.includes(id) ? page.folded.filter((x) => x !== id) : [...page.folded, id];
		return { nav: put({ ...page, folded, sel: { ...page.sel, projects: { key: id, at: keys.indexOf(id) } } }) };
	}
	if ((ch === "[" || ch === "]") && ctx.move) {
		const out = ctx.move(row, ch === "[" ? -1 : 1);
		return typeof out === "string" ? { nav, notice: `Can't move it: ${out}` } : { nav, op: out };
	}
	return { nav };
}

function move<P extends Page>(page: P, region: Region, keys: string[], step: number): P {
	const at = selected(page, region, keys);
	if (at < 0) return page;
	const to = clamp(at + step, keys.length);
	return { ...page, sel: { ...page.sel, [region]: { key: keys[to] ?? "", at: to } } };
}
const choose = (page: ProjectPage, region: Region, key: string, keys: string[]): ProjectPage =>
	({ ...page, sel: { ...page.sel, [region]: { key, at: Math.max(0, keys.indexOf(key)) } } });

// A Project page's own keys, before the generic ones; null hands the key on.
function projectKey(nav: Nav, page: ProjectPage, region: Region, key: Key, ctx: Ctx, pc: ProjectCtx, put: (p: Page) => Nav): Outcome | null {
	const issue = pc.issue(), b = page.browse, layout = b.opts.layout, keys = ctx.keys(region);
	const sel = selectedKey(page, region, keys);
	const browse = (x: Partial<Browse>): Nav => put({ ...page, browse: { ...b, ...x } });
	const dialog = (d: Dialog): Nav => put({ ...page, dialog: d });
	const fresh = { busy: false, error: null };
	const s = key.sequence;
	if (s === "/") return { nav: put({ ...page, find: true, region: "issues", inspector: false }) };
	if (s === "v") return { nav: dialog({ kind: "view", draft: structuredClone(b.opts), field: 0, ...fresh }) };
	if (page.linking && key.name === "escape") return { nav: put({ ...page, linking: null }) };
	// Comment drops the reply target, Reply on a comment sets it; the text written so far stays either way
	const comment = (on: string, reply: string | null): Outcome =>
		({ nav: { ...put({ ...page, dialog: { kind: "comment", issue: on, focus: "text", ...fresh } }), drafts: { ...nav.drafts, [draftKey(page.id, on)]: { ...draftOf(nav, page.id, on), reply } } } });
	if (issue && s === "c") return comment(issue, null);
	if (issue && s === "r" && region === "detail" && sel && pc.comment(sel)) return comment(issue, sel);
	if (issue && s === "l") return { nav: dialog({ kind: "label", issue, text: "", pick: 0, ...fresh }), effect: { kind: "labels", project: page.id } };
	if (issue && s === "p") {
		const ed = pc.pub(issue);
		if ("why" in ed) return { nav: put({ ...page, notice: ed.why }) };
		return { nav: dialog({ kind: "pub", issue, rev: ed.rev, draft: Object.fromEntries(ed.fields.map((f) => [f.key, f.value])), field: 0, ...fresh }) };
	}
	if (region === "detail") {
		if (key.name === "left" || key.name === "right" || s === "[" || s === "]") {
			const by = key.name === "left" || s === "[" ? -1 : 1;
			return { nav: put({ ...page, tab: cycle(TABS.map((t) => t.id), page.tab, by), sel: { ...page.sel, detail: undefined } }), scroll: "start" };
		}
		if (key.name === "return" && sel && pc.toggles(sel))
			return { nav: put({ ...page, expanded: page.expanded.includes(sel) ? page.expanded.filter((k) => k !== sel) : [...page.expanded, sel] }) };
		return null;
	}
	// the issue list, in whichever layout
	if (layout === "graph") {
		if (s === "L" || (page.linking && key.name === "return")) {
			if (!issue) return { nav };
			if (!page.linking) return { nav: put({ ...page, linking: issue, notice: "Link: pick the issue it blocks, then Enter (Esc cancels)." }) };
			if (page.linking === issue) return { nav: put({ ...page, linking: null }) };
			return { nav: put({ ...page, linking: null, dialog: { kind: "link", blocker: page.linking, dependent: issue, ...fresh } }) };
		}
		if (s === "d" && sel) {
			const pairs = pc.pairs(sel);
			return pairs.length ? { nav: dialog({ kind: "unlink", pairs, pick: 0, ...fresh }) } : { nav: put({ ...page, notice: "No dependency to remove here." }) };
		}
		if ((s === "o" || key.name === "right") && issue && pc.isParent(issue)) return { nav: put({ ...browseOf(page, { gpath: [...b.gpath, issue] }), sel: { ...page.sel, issues: undefined } }) };
		if ((key.name === "escape" || key.name === "backspace" || key.name === "left") && b.gpath.length) {
			const up = b.gpath[b.gpath.length - 1] ?? "";
			return { nav: put({ ...browseOf(page, { gpath: b.gpath.slice(0, -1) }), sel: { ...page.sel, issues: { key: up, at: 0 } } }) };
		}
	}
	if (layout === "tree" && issue && (key.name === "left" || key.name === "right")) {
		const isOpen = pc.isParent(issue) && !pc.folded(issue);
		if (key.name === "right" && pc.isParent(issue) && pc.folded(issue)) return { nav: browse({ folds: b.folds.filter((f) => f !== issue) }) };
		if (key.name === "left" && isOpen) return { nav: browse({ folds: [...b.folds, issue] }) };
		const up = key.name === "left" ? pc.parent(issue) : null;
		if (up && keys.includes(up)) return { nav: put(choose(page, "issues", up, keys)) };
		return { nav };
	}
	if (layout === "board" && pc.board && (key.name === "left" || key.name === "right")) {
		const lanes = pc.board, li = lanes.findIndex((l) => sel !== null && l.includes(sel));
		if (li < 0) return { nav };
		const by = key.name === "left" ? -1 : 1, at = lanes[li]?.indexOf(sel ?? "") ?? 0;
		for (let j = li + by; j >= 0 && j < lanes.length; j += by) {
			const lane = lanes[j] ?? [];
			if (lane.length) return { nav: put(choose(page, "issues", lane[Math.min(at, lane.length - 1)] ?? "", keys)) };
		}
		return { nav };
	}
	if (key.name === "return" && sel?.startsWith("more:")) {
		const k = sel.slice(5);
		return { nav: browse({ more: b.more.includes(k) ? b.more.filter((x) => x !== k) : [...b.more, k] }) };
	}
	if (key.name === "return" && !issue) return { nav }; // an edge line opens nothing
	return null;
}
const browseOf = (page: ProjectPage, x: Partial<Browse>): ProjectPage => ({ ...page, browse: { ...page.browse, ...x } });

// Keys while the search field or a dialog has them all (but Ctrl-C).
function projectModal(nav: Nav, page: ProjectPage, key: Key, pc: ProjectCtx, put: (p: Page) => Nav): Outcome {
	const d = page.dialog;
	const set = (x: Partial<ProjectPage>): Outcome => ({ nav: put({ ...page, ...x }) });
	const setD = (x: Partial<Dialog>): Outcome => set({ dialog: { ...d, ...x } as Dialog });
	const text = typed(key);
	if (!d) { // the search field: every key types, Esc clears it, Enter or ↓ goes back to the list
		if (key.name === "escape") return set({ find: false, browse: { ...page.browse, q: "" } });
		if (key.name === "return" || key.name === "down" || key.name === "tab") return set({ find: false });
		if (key.name === "backspace") return set({ browse: { ...page.browse, q: chopped(page.browse.q) } });
		if (text !== null) return set({ browse: { ...page.browse, q: page.browse.q + line(text) } });
		return { nav };
	}
	if (d.busy) return key.name === "escape" ? set({ dialog: null }) : { nav };
	if (key.name === "escape") return set({ dialog: null });
	const project = page.id;
	switch (d.kind) {
		case "view": {
			const FIELDS = 4, draft = d.draft, by = key.name === "left" ? -1 : key.name === "right" || key.name === "space" ? 1 : 0;
			const step = ARROWS[key.name];
			if (key.name === "tab") return setD({ field: (d.field + (key.shift ? FIELDS - 1 : 1)) % FIELDS });
			if (step !== undefined && Number.isFinite(step) && Math.abs(step) === 1) return setD({ field: clamp(d.field + step, FIELDS) });
			if (by) {
				const next = structuredClone(draft);
				if (d.field === 0) next.layout = cycle(LAYOUTS.map((x) => x.id), draft.layout, by);
				else if (d.field === 1 && draft.layout !== "graph") next.groups[draft.layout] = cycle(groupsFor(draft.layout).map((x) => x.id), draft.groups[draft.layout], by);
				else if (d.field === 2) next.sort = cycle(SORTS.map((x) => x.id), draft.sort, by);
				else if (d.field === 3) next.closed = cycle(CLOSED.map((x) => x.id), draft.closed, by);
				return setD({ draft: next });
			}
			if (key.name === "return") return set({ dialog: null, browse: { ...page.browse, opts: draft }, sel: { ...page.sel, detail: undefined } });
			return { nav };
		}
		case "comment": {
			const dk = draftKey(project, d.issue), draft = draftOf(nav, project, d.issue);
			const order = ["text", "post", "cancel"] as const;
			if (key.name === "tab") return setD({ focus: cycle(order, d.focus, key.shift ? -1 : 1) });
			if (d.focus === "text") {
				const edit = (t: string): Outcome => ({ nav: { ...put({ ...page, dialog: { ...d, error: null } }), drafts: { ...nav.drafts, [dk]: { ...draft, text: t } } } });
				if (key.name === "return") return edit(`${draft.text}\n`); // free text keeps its line breaks
				if (key.name === "backspace") return edit(chopped(draft.text));
				if (text !== null) return edit(draft.text + text.replace(/\r\n?/g, "\n"));
				return { nav };
			}
			if (key.name !== "return") return { nav };
			if (d.focus === "cancel") return set({ dialog: null });
			if (!draft.text.trim()) return setD({ error: "Write something first: an empty comment isn't posted." });
			return { nav: put({ ...page, dialog: { ...d, busy: true, error: null } }), effect: { kind: "comment", project, issue: d.issue, text: draft.text, reply: draft.reply } };
		}
		case "label": {
			const { on, all } = pc.labels(d.issue);
			const shown = all.filter((l) => l.toLowerCase().includes(d.text.trim().toLowerCase()));
			const step = ARROWS[key.name];
			if (step !== undefined) return setD({ pick: shown.length ? clamp(d.pick + (Number.isFinite(step) ? step : step > 0 ? shown.length : -shown.length), shown.length) : 0 });
			if (key.name === "backspace") return setD({ text: chopped(d.text), pick: 0, error: null });
			if (key.name === "return") {
				const name = shown[d.pick] ?? d.text.trim();
				if (!name) return { nav };
				return { nav: put({ ...page, dialog: { ...d, busy: true, error: null } }), effect: { kind: "label", project, issue: d.issue, op: on.includes(name) ? "rm" : "add", name } };
			}
			if (text !== null) return setD({ text: d.text + line(text), pick: 0, error: null });
			return { nav };
		}
		case "link": {
			if (key.name === "tab" || key.sequence === "r") return setD({ blocker: d.dependent, dependent: d.blocker, error: null });
			if (key.name !== "return") return { nav };
			const why = pc.refusal(d.blocker, d.dependent);
			if (why) return setD({ error: why });
			return { nav: put({ ...page, dialog: { ...d, busy: true, error: null } }), effect: { kind: "link", project, op: "add", blocker: d.blocker, dependent: d.dependent } };
		}
		case "unlink": {
			const step = ARROWS[key.name];
			if (step !== undefined && Number.isFinite(step)) return setD({ pick: clamp(d.pick + step, d.pairs.length) });
			const pair = d.pairs[d.pick];
			if (key.name !== "return" || !pair) return { nav };
			return { nav: put({ ...page, dialog: { ...d, busy: true, error: null } }), effect: { kind: "link", project, op: "rm", blocker: pair[0], dependent: pair[1] } };
		}
		case "pub": {
			const ed = pc.pub(d.issue, d.draft);
			if ("why" in ed) return setD({ error: ed.why });
			const n = ed.fields.length + 1; // the fields, then Save
			const f = ed.fields[d.field];
			if (key.name === "tab") return setD({ field: (d.field + (key.shift ? n - 1 : 1)) % n });
			if (key.name === "up" || key.name === "down") return setD({ field: clamp(d.field + (key.name === "up" ? -1 : 1), n) });
			if (f && f.choices.length && (key.name === "left" || key.name === "right" || key.name === "space")) {
				const ids = f.choices.map((c) => c.id);
				return setD({ draft: { ...d.draft, [f.key]: cycle(ids, d.draft[f.key] ?? f.value, key.name === "left" ? -1 : 1) }, error: null });
			}
			if (f && !f.choices.length) {
				const v = d.draft[f.key] ?? "";
				if (key.name === "backspace") return setD({ draft: { ...d.draft, [f.key]: chopped(v) }, error: null });
				if (text !== null && key.name !== "return") return setD({ draft: { ...d.draft, [f.key]: v + line(text) }, error: null });
			}
			if (key.name !== "return") return { nav };
			return { nav: put({ ...page, dialog: { ...d, busy: true, error: null } }), effect: { kind: "pub", project, issue: d.issue, rev: d.rev, draft: d.draft } };
		}
	}
}

// An edit's answer: done closes its dialog (a posted comment's draft goes), a refusal keeps the dialog and its draft
// with the reason. The page it was made on may be gone or show another dialog by now: then the answer is a notice.
export function settled(nav: Nav, effect: Effect, result: { ok: true; message: string } | { ok: false; error: string }): Nav {
	let drafts = nav.drafts;
	if (effect.kind === "comment" && result.ok) {
		const { [draftKey(effect.project, effect.issue)]: _gone, ...rest } = drafts;
		drafts = rest;
	}
	const pages = nav.pages.map((p): Page => {
		if (p.kind !== "project" || p.id !== effect.project) return p;
		const d = p.dialog, mine = d?.busy && (d.kind === effect.kind || (d.kind === "unlink" && effect.kind === "link"));
		if (!mine) return { ...p, notice: result.ok ? result.message : result.error };
		if (result.ok) return { ...p, dialog: null, notice: result.message };
		return { ...p, dialog: { ...d, busy: false, error: result.error } };
	});
	return { ...nav, pages, drafts };
}

// After the rows change: a dialog or Link bound to an issue no longer listed closes, its draft kept, and says so.
export function reconcile(nav: Nav, exists: (projectId: string, issue: string) => boolean): Nav {
	let changed = false;
	const pages = nav.pages.map((p): Page => {
		if (p.kind !== "project") return p;
		const d = p.dialog, gone = (i: string) => !exists(p.id, i);
		const bound = !d ? null : d.kind === "comment" || d.kind === "label" || d.kind === "pub" ? d.issue : d.kind === "link" ? [d.blocker, d.dependent].find(gone) ?? null : null;
		let out = p;
		if (bound && gone(bound)) out = { ...out, dialog: null, notice: `${bound} is no longer in the list: its dialog closed${d?.kind === "comment" ? "; your draft is kept" : ""}.` };
		if (p.linking && gone(p.linking)) out = { ...out, linking: null, notice: `${p.linking} is no longer in the list: Link was cancelled.` };
		if (out !== p) changed = true;
		return out;
	});
	return changed ? { ...nav, pages } : nav;
}

