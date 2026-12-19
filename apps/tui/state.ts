// What the terminal views remember between frames, apart from the tree OpenTUI draws: the pages open (Dashboard, then a
// Project opened from it; or a Project alone, launched directly), and on each page its focused region and the selected
// row of every region. A selection is kept by key (a project's id, an issue's id), so a list that changes under it keeps
// the same row, and by place, so a row that disappears hands the selection to its neighbour. Back pops a page and the
// page under it comes back as it was left: the focus history is the page stack. A resize keeps all of it; only which
// regions the width shows changes. Pure: the app (./app.ts) feeds it keys and the current rows' keys.

export type Region = "projects" | "needs" | "issues" | "detail";
export interface Pick { key: string; at: number }
interface Common { region: Region; sel: Partial<Record<Region, Pick>> }
export type Page = (Common & { kind: "dashboard" }) | (Common & { kind: "project"; id: string; inspector: boolean });
export interface Nav { pages: Page[]; help: boolean } // never empty

// S04's width classes, recomputed on every resize, and the floor below which no layout is drawn.
export type Width = "wide" | "mid" | "narrow";
export const widthOf = (cols: number): Width => (cols >= 120 ? "wide" : cols >= 100 ? "mid" : "narrow");
export const FLOOR = { cols: 80, rows: 24 };
export const fits = (cols: number, rows: number) => cols >= FLOOR.cols && rows >= FLOOR.rows;

export const dashboard = (): Page => ({ kind: "dashboard", region: "projects", sel: {} });
export const project = (id: string, issue: string | null = null): Page =>
	({ kind: "project", id, inspector: false, region: "issues", sel: issue ? { issues: { key: issue, at: 0 } } : {} });
export const start = (page: Page): Nav => ({ pages: [page], help: false });
export const top = (nav: Nav): Page => nav.pages[nav.pages.length - 1];

// The regions a page shows at a width, in Tab order. A narrow Project shows its list or, once opened, its inspector.
export function regions(page: Page, width: Width): Region[] {
	if (page.kind === "dashboard") return ["projects", "needs"];
	return width !== "narrow" ? ["issues", "detail"] : page.inspector ? ["detail"] : ["issues"];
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

export interface Key { name: string; sequence?: string; shift?: boolean; ctrl?: boolean }
export interface Ctx {
	width: Width;
	keys: (region: Region) => string[]; // the rows a region shows now, in order
	open: (region: Region, key: string) => { id: string; issue: string | null } | null; // the Project a Dashboard row opens
}
// quit: leave the app; scroll: lines to move the focused inspector by.
export interface Outcome { nav: Nav; quit?: true; scroll?: number }

const MOVES: Record<string, number> = { down: 1, j: 1, up: -1, k: -1, pagedown: 10, pageup: -10, end: Infinity, home: -Infinity };

export function press(nav: Nav, key: Key, ctx: Ctx): Outcome {
	const page = top(nav), region = focus(page, ctx.width);
	const put = (p: Page): Nav => ({ ...nav, pages: [...nav.pages.slice(0, -1), p] });
	if (key.name === "q" || (key.ctrl && key.name === "c")) return { nav, quit: true };
	if (key.sequence === "?") return { nav: { ...nav, help: !nav.help } };
	if (nav.help) return { nav: key.name === "escape" ? { ...nav, help: false } : nav };
	if (key.name === "tab") {
		const shown = regions(page, ctx.width), at = shown.indexOf(region);
		return { nav: put({ ...page, region: shown[(at + (key.shift ? shown.length - 1 : 1)) % shown.length] ?? region }) };
	}
	const step = MOVES[key.name];
	if (step !== undefined) {
		if (region === "detail") return { nav, scroll: Number.isFinite(step) ? step : step * 1e6 };
		const keys = ctx.keys(region), at = selected(page, region, keys);
		if (at < 0) return { nav };
		const to = Math.max(0, Math.min(keys.length - 1, at + step));
		return { nav: put({ ...page, sel: { ...page.sel, [region]: { key: keys[to] ?? "", at: to } } }) };
	}
	if (key.name === "return") {
		const keys = ctx.keys(region), row = keys[selected(page, region, keys)];
		if (row === undefined) return { nav };
		if (page.kind === "dashboard") {
			const to = ctx.open(region, row);
			return to ? { nav: { ...nav, pages: [...nav.pages, project(to.id, to.issue)] } } : { nav };
		}
		if (region === "issues") return { nav: put({ ...page, region: "detail", inspector: ctx.width === "narrow" ? true : page.inspector }) };
		return { nav };
	}
	if (key.name === "escape" || key.name === "backspace") {
		if (page.kind === "project" && (page.inspector || region === "detail")) return { nav: put({ ...page, inspector: false, region: "issues" }) };
		if (nav.pages.length > 1) return { nav: { ...nav, pages: nav.pages.slice(0, -1) } };
	}
	return { nav };
}
