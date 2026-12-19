// The terminal views on @opentui/core (no React or Solid): the Dashboard (every registered project, and what needs you)
// and the Project (one project's issues beside an inspector). ./main.ts loads this only once the renderer exists. The
// whole tree is rebuilt from the views (./feeds.ts) and the navigation state (./state.ts) on every change, key and
// resize, so a relayout or Back restores selection and focus from state, never from the tree.
// - Below 80×24 nothing but that floor is drawn; width classes (wide ≥ 120, mid 100–119, narrow < 100) pick the layout.
// - The focused region's selected row is marked ▌, a selected row in an unfocused region ▏, so focus shows without colour.
// - Banners say when what is shown may be stale: the daemon is down or was replaced, the watch ended, the project's own
//   read is stale or its checkout missing, or the project is no longer registered.
// - Every handler runs inside one boundary: an error tears the renderer down, restoring the terminal, then reports it.
// Nothing here sends an action: quitting stops no loop and no session.
import { BoxRenderable, ScrollBoxRenderable, TextRenderable, type CliRenderer, type KeyEvent, type Renderable } from "@opentui/core";
import type { Connection } from "../../src/daemon/client.ts";
import type { ProjectView } from "../../src/views/model.ts";
import { follow, type Feed } from "./feeds.ts";
import { FLOOR, fits, focus, press, selected, top, widthOf, type Ctx, type Nav, type Page, type Region, type Width } from "./state.ts";
import { fit, right } from "./text.ts";

const C = { fg: "#d8d8d8", muted: "#8a8a8a", accent: "#7fc8b0", warn: "#e0b060", sel: "#2f4f47", selDim: "#2a2a2a", border: "#555555" };

export const KEYS = [
	["↑ ↓  j k", "move the selection; in the inspector, scroll"],
	["PgUp PgDn", "move by ten"],
	["Home End", "first, last"],
	["Tab", "next region (Shift-Tab: the previous one)"],
	["Enter", "open the selected project, or inspect the issue"],
	["Esc", "back: the inspector to its list, a Project to the Dashboard"],
	["?", "show or hide these keys"],
	["q  Ctrl-C", "quit: loops and sessions keep running"],
];

export interface App { done: Promise<number>; quit: (code: number, message?: string) => void; redraw: () => void }

// feeds holds the root page's feed already read once (under "dashboard" or the project's id); connect reaches the daemon.
export function runApp(r: CliRenderer, nav0: Nav, feeds: Map<string, Feed>, connect: () => Promise<Connection>): App {
	let nav = nav0, finished = false, detail: ScrollBoxRenderable | null = null;
	const { promise: done, resolve } = Promise.withResolvers<number>();

	const quit = (code: number, message?: string) => {
		if (finished) return;
		finished = true;
		for (const f of feeds.values()) f.stop();
		r.destroy();
		void r.closed.then(() => { if (message) process.stderr.write(`${message}\n`); resolve(code); });
	};
	const guard = (fn: () => void) => () => {
		if (finished) return;
		try { fn(); } catch (e) { quit(1, `roundhouse: ${e instanceof Error ? e.stack ?? e.message : String(e)}`); }
	};
	const redraw = guard(() => draw());

	// One feed per page open: a Project pushed from the Dashboard follows its own scope until Back closes it.
	const sync = () => {
		const want = new Set(nav.pages.map((p) => (p.kind === "dashboard" ? "dashboard" : p.id)));
		for (const [k, f] of feeds) if (!want.has(k)) { f.stop(); feeds.delete(k); }
		for (const p of nav.pages) if (p.kind === "project" && !feeds.has(p.id)) feeds.set(p.id, follow(connect, { scope: "project", id: p.id }, redraw));
	};

	const views = () => feeds.get("dashboard")?.state?.projects ?? [];
	const needRows = () => views().flatMap((v) => v.needs.map((n) => ({ v, n, key: `${v.id}\t${n.id}` })));
	const viewOf = (id: string): ProjectView | null => feeds.get(id)?.state?.projects.find((p) => p.id === id) ?? null;
	const issueRows = (id: string) => viewOf(id)?.issues?.rows ?? [];
	const ctx = (width: Width): Ctx => ({
		width,
		keys: (region) => region === "projects" ? views().map((v) => v.id) : region === "needs" ? needRows().map((x) => x.key)
			: region === "issues" && top(nav).kind === "project" ? issueRows((top(nav) as Page & { kind: "project" }).id).map((x) => x.issue) : [],
		open: (region, key) => {
			if (region === "projects") return { id: key, issue: null };
			const hit = needRows().find((x) => x.key === key);
			return hit ? { id: hit.v.id, issue: hit.n.issue } : null;
		},
	});

	// ── drawing ────────────────────────────────────────────────────────────────────────────────────────────────
	const text = (content: string, o: Record<string, unknown> = {}) => new TextRenderable(r, { content, fg: C.fg, wrapMode: "none", truncate: false, flexShrink: 0, ...o });
	const wrapped = (content: string, o: Record<string, unknown> = {}) => text(content, { wrapMode: "word", ...o });
	const box = (o: Record<string, unknown> = {}) => new BoxRenderable(r, o);
	const scroller = (o: Record<string, unknown> = {}) => new ScrollBoxRenderable(r, { flexGrow: 1, scrollY: true, viewportCulling: false, ...o });
	// A selectable row: its mark, then line, on the selection's background.
	const row = (line: string, mark: string, o: Record<string, unknown> = {}) =>
		text(`${mark}${line}`, { ...(mark === "▌" ? { bg: C.sel } : mark === "▏" ? { bg: C.selDim } : {}), ...o });
	const markOf = (page: Page, region: Region, i: number, at: number, width: Width) => (i !== at ? " " : focus(page, width) === region && !nav.help ? "▌" : "▏");
	const title = (page: Page, region: Region, label: string, width: Width) => text(`${focus(page, width) === region ? "▌" : " "}${label}`, { attributes: 1 });

	function banners(page: Page): string[] {
		const feed = feeds.get(page.kind === "dashboard" ? "dashboard" : page.id), out: string[] = [];
		if (!feed) return out;
		if (feed.ended) out.push(`Not following: ${feed.ended}. Showing the last state read.`);
		else if (feed.down) out.push(`Offline: ${feed.down}. Showing the last state read; reconnecting…`);
		if (feed.generation) out.push("The daemon restarted; this view was read afresh.");
		if (page.kind === "project" && feed.state) {
			const v = viewOf(page.id);
			if (!v) out.push("This project is no longer registered.");
			else if (v.state !== "fresh") out.push(`${{ stale: "Stale", missing: "Missing", reading: "Reading" }[v.state]}${v.problem ? `: ${v.problem}` : v.state === "reading" ? ": not read yet" : ""}`);
		}
		return out;
	}

	const loopText = (v: ProjectView) => v.summary?.loop.text ?? (typeof v.loop.observed?.act === "string" ? v.loop.observed.act : v.loop.desired?.run ? "starting" : "stopped");

	function dashboardBody(page: Page, body: BoxRenderable, inner: number, width: Width) {
		const list = views(), wide = width === "wide";
		const split = box({ flexDirection: wide ? "row" : "column", flexGrow: 1 });
		body.add(split);
		const left = box({ flexDirection: "column", flexGrow: 1, flexShrink: 1 });
		split.add(left);
		const tw = wide ? inner - 41 : inner;
		const cols: [string, number][] = [["Loop", 12], ...(width !== "narrow" ? [["Slots", 11] as [string, number]] : []), ["Ready", 5], ["Needs", 5], ["State", 8]];
		const nw = tw - 3 - cols.reduce((n, [, w]) => n + w + 1, 0);
		left.add(title(page, "projects", "Projects", width));
		left.add(text(` ${fit("Project", nw, true)}${cols.map(([h, w]) => ` ${h === "Loop" || h === "Slots" || h === "State" ? fit(h, w, true) : right(h, w)}`).join("")}`, { fg: C.muted }));
		const sc = scroller();
		left.add(sc);
		const at = selected(page, "projects", list.map((v) => v.id));
		let chosen: Renderable | null = null;
		if (!list.length) sc.add(text(" No projects registered. Add one: roundhouse projects add <dir>", { fg: C.muted }));
		list.forEach((v, i) => {
			const cells: Record<string, string> = { Loop: loopText(v), Slots: v.summary?.marks?.text ?? (v.settings.slots === null ? "" : String(v.settings.slots)), Ready: v.summary?.ready == null ? "" : String(v.summary.ready), Needs: v.needs.length ? String(v.needs.length) : "", State: v.state === "fresh" ? "" : v.state };
			const line = `${fit(v.settings.name, nw, true)}${cols.map(([h, w]) => ` ${h === "Ready" || h === "Needs" ? right(cells[h] ?? "", w) : fit(cells[h] ?? "", w, true)}`).join("")}`;
			const t = row(line, markOf(page, "projects", i, at, width), v.state === "fresh" ? {} : { fg: C.warn });
			sc.add(t);
			if (i === at) chosen = t;
		});
		const rail = box({ flexDirection: "column", flexShrink: 0, ...(wide ? { width: 40, border: ["left"] } : { height: 10, border: ["top"] }), borderColor: C.border });
		split.add(rail);
		const needs = needRows(), nat = selected(page, "needs", needs.map((x) => x.key)), rw = (wide ? 39 : inner) - 1;
		rail.add(title(page, "needs", `Needs you${needs.length ? `  ${needs.length}` : ""}`, width));
		const rs = scroller();
		rail.add(rs);
		let need: Renderable | null = null;
		if (!needs.length) rs.add(text(" Nothing needs you.", { fg: C.muted }));
		needs.forEach((x, i) => {
			const t = row(fit(`${x.v.settings.name} · ${x.n.issue ? `${x.n.issue} ` : ""}${x.n.title}`, rw), markOf(page, "needs", i, nat, width));
			rs.add(t);
			if (i === nat) need = t;
		});
		return () => { if (chosen) sc.scrollChildIntoView(chosen); if (need) rs.scrollChildIntoView(need); };
	}

	function projectBody(page: Page & { kind: "project" }, body: BoxRenderable, inner: number, width: Width) {
		const v = viewOf(page.id), rows = issueRows(page.id), narrow = width === "narrow";
		const keys = rows.map((x) => x.issue), at = selected(page, "issues", keys), shown = focus(page, width);
		const issue = at >= 0 ? rows[at] : undefined;
		if (v) body.add(text(` ${fit(`${v.settings.name} · ${loopText(v)} · ${rows.length} issue${rows.length === 1 ? "" : "s"}${v.issues?.more ? ` (+${v.issues.more} more)` : ""} · Needs you ${v.decisions?.rows.length ?? v.needs.length}`, inner - 1)}`, { attributes: 1 }));
		const split = box({ flexDirection: "row", flexGrow: 1, border: ["top"], borderColor: C.border });
		body.add(split);
		let chosen: Renderable | null = null, sc: ScrollBoxRenderable | null = null;
		const lw = narrow ? inner : Math.floor(inner * 0.42);
		if (!narrow || shown === "issues") {
			const list = box({ flexDirection: "column", width: lw, flexShrink: 0, ...(narrow ? {} : { border: ["right"], borderColor: C.border }) });
			split.add(list);
			list.add(title(page, "issues", "Issues", width));
			const s = scroller();
			sc = s;
			list.add(s);
			const iw = lw - (narrow ? 0 : 1) - 2; // the mark, and the scrollbar a long list shows
			if (!rows.length) s.add(text(` ${v?.issues?.error ?? (v?.issues ? "No issues." : "Issues not read.")}`, { fg: C.muted }));
			rows.forEach((x, i) => {
				const status = x.closed ? "closed" : x.status ?? "", sw = Math.min(12, Math.floor(iw / 4));
				const t = row(`${fit(`${"  ".repeat(Math.min(x.depth, 4))}${x.title}`, iw - sw - 1, true)} ${right(status, sw)}`, markOf(page, "issues", i, at, width), x.closed ? { fg: C.muted } : {});
				s.add(t);
				if (i === at) chosen = t;
			});
		}
		if (!narrow || shown === "detail") {
			const pane = box({ flexDirection: "column", flexGrow: 1 });
			split.add(pane);
			pane.add(title(page, "detail", narrow ? "Inspector · Esc returns to the list" : "Inspector", width));
			const d = scroller({ paddingX: 1 });
			detail = d;
			pane.add(d);
			if (!issue) d.add(text("No issue selected.", { fg: C.muted }));
			else {
				d.add(wrapped([...new Set([issue.issue, issue.ticket, issue.closed ? "closed" : issue.status].filter(Boolean))].join(" · "), { fg: C.muted }));
				d.add(wrapped(issue.title, { attributes: 1, marginTop: 1 }));
				const facts: [string, string | number | undefined][] = [["Owner", issue.owner], ["Priority", issue.priority], ["Children", issue.children], ["Blocked by", issue.blockers],
					["Held", issue.held], ["Attention", issue.attention], ["Hold", issue.hold], ["Note", issue.note], ["Evidence", issue.evidence?.shown], ["Updated", issue.updated ?? issue.age]];
				const lines = facts.filter(([, val]) => val !== undefined && val !== "").map(([k, val]) => `${k}: ${val}`);
				if (lines.length) d.add(wrapped(lines.join("\n"), { marginTop: 1 }));
			}
		}
		return () => { if (chosen && sc) sc.scrollChildIntoView(chosen); };
	}

	function draw() {
		for (const c of r.root.getChildren()) { r.root.remove(c); c.destroyRecursively(); }
		detail = null;
		if (!fits(r.width, r.height)) {
			r.root.add(wrapped(`Roundhouse needs at least ${FLOOR.cols}×${FLOOR.rows} (now ${r.width}×${r.height}).`, { fg: C.warn }));
			return;
		}
		const width = widthOf(r.width), page = top(nav), inner = r.width - 2;
		const root = box({ flexDirection: "column", width: "100%", height: "100%" });
		const name = page.kind === "dashboard" ? "Dashboard" : `Project · ${viewOf(page.id)?.settings.name ?? page.id.slice(0, 8)}`;
		root.add(text(` ${fit(`Roundhouse · ${name}`, r.width - 12, true)}${right(`${r.width}×${r.height}`, 10)}`, { attributes: 1 }));
		for (const b of banners(page)) root.add(text(` ${fit(b, r.width - 2)}`, { fg: C.warn }));
		const body = box({ flexDirection: "column", flexGrow: 1, border: true, borderColor: C.border });
		root.add(body);
		const back = nav.pages.length > 1 ? " · Esc back" : "";
		const help = page.kind === "dashboard" ? "↑↓ move · Tab region · Enter open · ? keys · q quit"
			: width === "narrow" && focus(page, width) === "detail" ? "↑↓ scroll · Esc list · ? keys · q quit"
			: `↑↓ move · ${width === "narrow" ? "Enter inspect" : "Tab region · Enter inspect"}${back} · ? keys · q quit`;
		root.add(text(` ${fit(help, r.width - 2)}`, { fg: C.muted }));
		const after = page.kind === "dashboard" ? dashboardBody(page, body, inner, width) : projectBody(page, body, inner, width);
		if (nav.help) {
			const w = Math.min(64, r.width - 4), h = Math.min(KEYS.length + 4, r.height - 2);
			const sheet = box({ position: "absolute", left: Math.floor((r.width - w) / 2), top: Math.floor((r.height - h) / 2), width: w, height: h, border: true, borderColor: C.accent, backgroundColor: "#1c1c1c", flexDirection: "column", paddingX: 1, title: " Keys " });
			for (const [k, what] of KEYS) sheet.add(text(`${fit(k, 11, true)} ${fit(what, w - 16)}`));
			sheet.add(text("? or Esc closes this", { fg: C.muted, marginTop: 1 }));
			root.add(sheet);
		}
		r.root.add(root);
		after();
	}

	r.keyInput.on("keypress", (k: KeyEvent) => guard(() => {
		for (const f of feeds.values()) f.generation = false; // the restart note is seen once something is pressed
		const out = press(nav, k, ctx(widthOf(r.width)));
		if (out.quit) { quit(0); return; }
		if (out.scroll !== undefined && detail) detail.scrollBy(out.scroll);
		nav = out.nav;
		sync();
		draw();
	})());
	r.on("resize", redraw);
	for (const ev of ["uncaughtException", "unhandledRejection"] as const) process.on(ev, (e: unknown) => quit(1, `roundhouse: ${e instanceof Error ? e.stack ?? e.message : String(e)}`));
	sync();
	redraw();
	return { done, quit, redraw };
}
