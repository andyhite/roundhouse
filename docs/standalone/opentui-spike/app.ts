// OpenTUI spike: the five reference states on @opentui/core alone (no React/Solid). Rebuilds its tree from `st` on every
// change and resize; selection and focus live in `st`, so a rebuild, a closed dialog or Back restores them.
//   bun app.ts <dashboard|inspector|graph|board|decision> [--crash-start]
// Keys: Tab/Shift-Tab region, ↑↓/j k move, ←→/h l across, Enter open, Esc back/close, e expand, 1-5 screen, ! throw, q quit.
import { BoxRenderable, TextRenderable, ScrollBoxRenderable, InputRenderable, MarkdownRenderable, SyntaxStyle, createCliRenderer, t, fg, bold, dim, type Renderable, type KeyEvent } from "@opentui/core";
import { appendFileSync } from "node:fs";
import * as D from "./data.ts";

const C = { fg: "#d8d8d8", muted: "#8a8a8a", accent: "#7fc8b0", warn: "#e0b060", err: "#e07070", sel: "#2f4f47", selDim: "#2a2a2a", border: "#555555", focus: "#7fc8b0" };
const LOG = process.env.SPIKE_LOG;
const log = (o: object) => { if (LOG) appendFileSync(LOG, JSON.stringify(o) + "\n"); };
const SCREENS = ["dashboard", "inspector", "graph", "board", "decision"] as const;
type Screen = (typeof SCREENS)[number];

if (process.argv.includes("--crash-start")) setTimeout(() => { throw new Error("spike: crash during startup"); }, 300);

// --safe: what a product entry would do. OpenTUI's default on an uncaught error is to open its console overlay and keep
// running; --safe turns that off and tears the renderer down before reporting the error on the restored screen.
const SAFE = process.argv.includes("--safe");
const r = await createCliRenderer({ exitOnCtrlC: true, targetFps: 30, openConsoleOnError: !SAFE });
function fatal(e: unknown) {
	r.destroy();
	void r.closed.then(() => { process.stderr.write(`roundhouse: ${e instanceof Error ? e.message : String(e)}\n`); process.exit(1); });
}
if (SAFE) for (const ev of ["uncaughtException", "unhandledRejection"] as const) process.on(ev, fatal);
const st = {
	screen: (SCREENS.find((s) => process.argv[2] === s) ?? "dashboard") as Screen,
	region: 0, sel: {} as Record<string, number>, page: "list" as "list" | "detail", expanded: true,
	dialog: false, choice: 0, other: "", dlgFocus: "options" as "options" | "other" | "buttons", button: 1,
};
const syntax = SyntaxStyle.fromStyles({ "markup.heading": { fg: C.accent, bold: true }, "markup.strong": { bold: true }, "markup.raw": { fg: C.warn }, "markup.link": { fg: C.accent, underline: true } }, r.nativeScene);

const text = (content: string | ReturnType<typeof t>, o: Record<string, unknown> = {}) => new TextRenderable(r, { content, fg: C.fg, wrapMode: "none", truncate: true, ...o });
const box = (o: Record<string, unknown> = {}) => new BoxRenderable(r, o);
// `sel: [region, i]` marks a selectable row: background plus a ▌ (focused) / ▏ (selected, unfocused) gutter, so plain-text captures show focus.
const row = (cells: Renderable[], o: Record<string, unknown> = {}) => {
	const { sel: s, ...rest } = o as { sel?: [string, number] };
	const b = box({ flexDirection: "row", height: 1, flexShrink: 0, gap: 1, ...rest, ...(s ? { backgroundColor: selBg(s[0], s[1]) } : {}) });
	if (s) b.add(text(mark(s[0], s[1]), { width: 1, fg: C.focus }));
	for (const c of cells) b.add(c);
	return b;
};
const mark = (region: string, i: number) => (sel(region) !== i ? " " : regions[st.region] === region && !st.dialog ? "▌" : "▏");
const sel = (region: string) => st.sel[region] ?? 0;
const wide = () => r.width >= 120, mid = () => r.width >= 100;
let regions: string[] = [], counts: Record<string, number> = {}, input: InputRenderable | null = null;

function selBg(region: string, i: number) {
	if (sel(region) !== i) return undefined;
	return regions[st.region] === region && !st.dialog ? C.sel : C.selDim;
}

function chrome(title: string, help: string) {
	const root = box({ flexDirection: "column", width: "100%", height: "100%" });
	root.add(row([text(t`${bold("Roundhouse")} ${fg(C.muted)(title + " · Sample data")}`, { flexGrow: 1 }), text(`${r.width}×${r.height}`, { fg: C.muted, width: 8, textAlign: "right" })], { paddingX: 1 }));
	const body = box({ flexGrow: 1, flexDirection: "column", border: true, borderColor: C.border });
	root.add(body);
	root.add(text(help, { fg: C.muted, paddingLeft: 1, height: 1, flexShrink: 0 }));
	return { root, body };
}

function scroller(o: Record<string, unknown> = {}) { return new ScrollBoxRenderable(r, { flexGrow: 1, scrollY: true, viewportCulling: false, ...o }); }

// ── Dashboard: table + Needs you and Activity rails ───────────────────────────────────────────────────────────────
function dashboard() {
	regions = ["table", "needs", "activity"];
	const { root, body } = chrome("Dashboard", "Tab rail · ↑↓ row · Enter fold · 1-5 screen · q quit");
	body.add(row([text(t`${bold("Roundhouse")}  4/7 running  9/13 slots busy  ${fg(C.accent)("+2 extra")}  ${bold("$66.04")} today · partial`, { flexGrow: 1 })], { paddingX: 1 }));
	const split = box({ flexDirection: wide() ? "row" : "column", flexGrow: 1 });
	body.add(split);
	const left = box({ flexDirection: "column", flexGrow: 1, flexShrink: 1, minHeight: 6 });
	split.add(left);
	const cols: [string, number][] = mid() ? [["Loop", 10], ["Slots", 8], ["Ready", 5], ["Main", 8], ["Today", 7]] : [["Loop", 10], ["Slots", 8], ["Ready", 5], ["Today", 7]];
	left.add(row([text("Project", { fg: C.muted, flexGrow: 1 }), ...cols.map(([h, w]) => text(h, { fg: C.muted, width: w, textAlign: h === "Ready" || h === "Today" ? "right" : "left" }))], { paddingX: 1 }));
	const sc = scroller();
	left.add(sc);
	let i = 0; const flat: Renderable[] = [];
	for (const p of D.projects) {
		const n = i++;
		const slots = p.slots.map((s) => (s === 2 ? "▆" : s ? "▇" : "▁")).join("") + (p.extra ? " +3" : "");
		const loop = p.loop === "Running" ? "● Running" : p.loop === "Paused" ? "● Paused" : "○ Stopped";
		const main = mid() ? [text(p.main, { fg: p.main === "Failing" ? C.err : C.muted, width: 8 })] : [];
		const name = `${p.sessions.length ? (p.open ? "▾" : "▸") : " "} ${p.name}${!mid() && p.main === "Failing" ? " ✗" : ""}`;
		const rw = row([text(name, { flexGrow: 1, attributes: 1 }), text(loop, { width: 10, fg: p.loop === "Running" ? C.accent : C.muted }), text(slots, { width: 8, fg: C.accent }), text(String(p.ready), { width: 5, textAlign: "right" }), ...main, text(p.today, { width: 7, textAlign: "right" })], { paddingRight: 1, sel: ["table", n] });
		sc.add(rw); flat.push(rw);
		if (p.open) for (const [who, what, doing] of p.sessions) {
			const m = i++;
			const s = row([text(who, { width: wide() ? 22 : 20, fg: C.accent }), text(what, { flexGrow: 1, flexShrink: 1 }), ...(wide() ? [text(doing, { width: 28, fg: C.muted, textAlign: "right" })] : [])], { paddingLeft: 0, paddingRight: 1, sel: ["table", m], gap: 2 });
			sc.add(s); flat.push(s);
		}
	}
	counts.table = i;
	const rails = box({ flexDirection: "column", width: wide() ? 40 : "100%", height: wide() ? "100%" : 10, flexShrink: 0, border: wide() ? ["left"] : ["top"], borderColor: C.border });
	split.add(rails);
	const rail = (name: string, title: string, items: string[][], max: number) => {
		const focused = regions[st.region] === name && !st.dialog;
		rails.add(row([text(t`${bold(title)}${name === "needs" ? fg(C.warn)("  3") : ""}`, { flexGrow: 1, fg: focused ? C.focus : C.fg }), text(name === "activity" ? "Today" : "", { width: 6, fg: C.muted, textAlign: "right" })], { paddingX: 1 }));
		const s = scroller({ flexGrow: wide() ? 1 : 0, height: wide() ? undefined : max });
		items.forEach(([icon, a, b, ago], k) => {
			const line = row([text(icon!, { width: 2, fg: icon === "⚠" ? C.warn : C.muted }), text(a!, { flexGrow: 1, flexShrink: 1 }), text(ago!, { width: 4, fg: C.muted, textAlign: "right" })], { paddingRight: 1, sel: [name, k] });
			s.add(line);
			if (wide()) s.add(row([text("  " + b, { fg: C.muted, flexGrow: 1 })], { paddingX: 1 }));
		});
		counts[name] = items.length;
		rails.add(s);
	};
	if (wide()) { rail("needs", "Needs you", D.needs, 0); rail("activity", "Activity", D.activity, 0); }
	else { // narrow: the rails share one strip; Tab moves into it and the focused rail fills it
		const which = regions[st.region] === "activity" ? "activity" : "needs";
		rail(which, which === "needs" ? "Needs you" : "Activity", which === "needs" ? D.needs : D.activity, 7);
		rails.add(text(which === "needs" ? "Tab → Activity" : "Shift-Tab → Needs you", { fg: C.muted, paddingLeft: 1 }));
	}
	r.root.add(root);
	if (regions[st.region] === "table") sc.scrollChildIntoView(flat[sel("table")]!);
}

// ── Project inspector: issue list + inspector (narrow: list page → detail page) ──────────────────────────────────
function inspector() {
	regions = !mid() && st.page === "detail" ? ["detail"] : mid() ? ["issues", "detail"] : ["issues"];
	const { root, body } = chrome("Project", mid() ? "Tab pane · ↑↓ move · e expand evidence · q quit" : st.page === "list" ? "↑↓ move · Enter open · q quit" : "Esc back · ↑↓ scroll · e expand evidence");
	body.add(row([text(t`${bold("▣ Ballast 漢字")}  ${fg(C.accent)(bold("Issues"))}  Queue 6  Needs you ${fg(C.warn)("3")}`, { flexGrow: 1 }), text("▮▮▮ Running · 3/3", { width: 18, fg: C.accent, textAlign: "right" })], { paddingX: 1 }));
	const split = box({ flexDirection: "row", flexGrow: 1, border: ["top"], borderColor: C.border });
	body.add(split);
	if (mid() || st.page === "list") {
		const list = box({ flexDirection: "column", width: mid() ? "42%" : "100%", flexShrink: 0, ...(mid() ? { border: ["right"] } : {}), borderColor: C.border });
		list.add(row([text("⌕ Search issues", { fg: C.muted, flexGrow: 1 }), text("/", { width: 1, fg: C.muted })], { paddingX: 1 }));
		const sc = scroller(); list.add(sc);
		let i = 0; const flat: Renderable[] = [];
		for (const g of D.issues) {
			sc.add(row([text(`▾ ${g.group}`, { attributes: 1, flexGrow: 1 })], { paddingX: 1 }));
			for (const [icon, title, status] of g.items) {
				const n = i++;
				const w = row([text(icon!, { width: 2, fg: icon === "⚠" ? C.warn : C.muted }), text(title!, { flexGrow: 1, flexShrink: 1 }), text(status!, { width: 12, textAlign: "right", fg: status === "Needs you" ? C.warn : C.muted })], { paddingLeft: 1, paddingRight: 1, sel: ["issues", n] });
				sc.add(w); flat.push(w);
			}
		}
		counts.issues = i;
		split.add(list);
		r.root.add(root);
		sc.scrollChildIntoView(flat[sel("issues")]!);
		if (!mid()) return;
	}
	const detail = scroller({ paddingX: 2 });
	split.add(detail);
	const focused = regions[st.region] === "detail";
	detail.add(text(t`${fg(C.muted)("Window restoration ›")} ${fg(C.muted)("ballast#n601")}${focused ? fg(C.focus)("   ◆ focused") : ""}`));
	detail.add(text(t`${bold("Restore windows after a crash without reopening the last active window twice — 再起動 🚀")}`, { wrapMode: "word", truncate: false, marginTop: 1 }));
	detail.add(text(t`Blocked · ${fg(C.warn)("Needs you")} · ▂▄▆ Urgent`));
	detail.add(row([text(t`${bold("[ Issue ]")}`, { width: 10 }), text("Comments 2", { width: 11, fg: C.muted }), text("History 6", { width: 9, fg: C.muted })], { marginTop: 1 }));
	const notice = box({ border: true, borderColor: C.warn, padding: 0, paddingX: 1, marginTop: 1, flexDirection: "column", flexShrink: 0 });
	notice.add(text("Retry limit reached", { fg: C.warn, attributes: 1 }));
	notice.add(text("The last window reopens twice after an unexpected quit. Three reviews flagged this issue.", { wrapMode: "word", truncate: false }));
	notice.add(text(t`${bold("[ Reply and unblock… ]")}  ${fg(C.accent)("Review attempts")}`));
	detail.add(notice);
	detail.add(text(t`${bold("Description")}`, { marginTop: 1 }));
	detail.add(new MarkdownRenderable(r, { content: D.description, syntaxStyle: syntax, fg: C.fg, conceal: true, flexShrink: 0, tableOptions: { style: "grid", wrapMode: "word" } }));
	detail.add(text(t`${bold("Acceptance criteria")}  ${fg(C.muted)("2/3 · The recorded pass is stale: the criterion changed since round 2")}`, { marginTop: 1, wrapMode: "word", truncate: false }));
	for (const c of D.criteria) {
		detail.add(text(t`${fg(c.mark === "✓" ? C.accent : C.warn)(c.mark)} ${c.title}`, { wrapMode: "word", truncate: false }));
		detail.add(text(`  ${c.label}`, { fg: c.rounds.length ? C.warn : C.muted, wrapMode: "word", truncate: false }));
		if (st.expanded) for (const rd of c.rounds) {
			const ev = box({ border: ["left"], borderColor: rd[0]!.includes("stale") ? C.warn : C.border, paddingLeft: 1, marginLeft: 2, flexDirection: "column", flexShrink: 0 });
			ev.add(text(rd[0]!, { attributes: 1, fg: rd[0]!.includes("stale") ? C.warn : C.fg }));
			for (const f of rd.slice(1)) ev.add(text(f, { fg: C.muted, wrapMode: "word", truncate: false }));
			detail.add(ev);
		}
	}
	detail.add(text(t`${bold("Blocks")}`, { marginTop: 1 }));
	detail.add(text("⊘ Recover unsaved documents when a display disconnects during save"));
	if (!mid()) r.root.add(root);
	if (focused) detail.focus();
}

// ── Dependency graph: absolute node boxes over an edge canvas (outline when the layered drawing does not fit) ─────
// 4 layers × 8 rows + chrome: the drawing needs ≥100 columns and ≥35 rows.
const graphFits = () => r.width >= 100 && r.height >= 35;
function graph() {
	regions = ["graph"];
	const fits = graphFits();
	const { root, body } = chrome("Project · Graph", fits ? "←→↑↓ node · Enter open · q quit   ── direct  ╌╌ indirect  prerequisite → dependent" : "↑↓ node · Enter open · q quit · ── direct ╌╌ indirect");
	body.add(row([text(t`${bold("Ballast 漢字")}  ${fg(C.muted)("Issues › View › Graph")}`, { flexGrow: 1 }), text("− 100% +", { width: 9, fg: C.muted })], { paddingX: 1 }));
	const nodes = D.graph.nodes;
	counts.graph = nodes.length;
	const cur = nodes[sel("graph")]!;
	if (!fits) { // outline: one line per node, edges as indented arrows under their prerequisite
		const sc = scroller({ paddingX: 1 }); body.add(sc);
		nodes.forEach((n, k) => {
			sc.add(row([text(`${n.epic ? "◫" : "□"} ${n.title}`, { flexGrow: 1, flexShrink: 1, attributes: n.epic ? 1 : 0 }), text(n.meta, { width: 20, fg: C.muted, textAlign: "right" })], { sel: ["graph", k] }));
			for (const [a, b, kind] of D.graph.edges) if (a === n.id) sc.add(text(`  ${kind === "direct" ? "└──▶" : "└╌╌▶"} ${nodes.find((x) => x.id === b)!.title}`, { fg: C.muted }));
		});
		r.root.add(root); return;
	}
	const area = box({ flexGrow: 1, position: "relative" });
	body.add(area);
	const W = Math.min(34, Math.floor((r.width - 8) / 3) - 2), H = 4, GAP = 2, layerH = H + 4;
	const pos = new Map<string, { x: number; y: number }>();
	for (let L = 0; L <= 3; L++) {
		const row_ = nodes.filter((n) => n.layer === L), total = row_.length * W + (row_.length - 1) * GAP, x0 = Math.max(0, Math.floor((r.width - 4 - total) / 2));
		row_.forEach((n, k) => pos.set(n.id, { x: x0 + k * (W + GAP), y: L * layerH }));
	}
	const rows = Math.max(...[...pos.values()].map((p) => p.y)) + H + 1, colsN = r.width - 2;
	const grid = Array.from({ length: rows }, () => Array<string>(colsN).fill(" "));
	const put = (x: number, y: number, ch: string) => { if (y >= 0 && y < rows && x >= 0 && x < colsN) grid[y]![x] = ch; };
	const lanes = new Map<number, number>(); // one horizontal lane per edge leaving a layer, so bends never share a row
	const hz: [number, number, number, boolean][] = [], vt: [number, number, number, boolean][] = [];
	for (const [a, b, kind] of D.graph.edges) {
		const pa = pos.get(a!)!, pb = pos.get(b!)!, dashed = kind !== "direct";
		const xa = pa.x + Math.floor(W / 2) + (dashed ? -3 : 3), xb = pb.x + Math.floor(W / 2) + (dashed ? -3 : 3), y0 = pa.y + H, y1 = pb.y - 1;
		const lane = lanes.get(y0) ?? 0; lanes.set(y0, lane + 1);
		const ym = y0 + 1 + (lane % Math.max(1, y1 - y0 - 1));
		vt.push([xa, y0, ym - 1, dashed], [xb, ym + 1, y1 - 1, dashed]);
		if (xa === xb) vt.push([xa, ym, ym, dashed]);
		else { hz.push([Math.min(xa, xb) + 1, Math.max(xa, xb) - 1, ym, dashed]); put(xa, ym, xa < xb ? "╰" : "╯"); put(xb, ym, xa < xb ? "╮" : "╭"); }
		put(xb, y1, "▼");
	}
	for (const [x0, x1, y, d] of hz) for (let x = x0; x <= x1; x++) put(x, y, grid[y]![x] === " " ? (d ? "╌" : "─") : "┼");
	for (const [x, y0, y1, d] of vt) for (let y = y0; y <= y1; y++) put(x, y, grid[y]![x] === " " ? (d ? "╎" : "│") : "┼");
	area.add(text(grid.map((l) => l.join("")).join("\n"), { position: "absolute", top: 0, left: 0, fg: C.muted, truncate: false }));
	nodes.forEach((n, k) => {
		const p = pos.get(n.id)!, on = k === sel("graph");
		const b = box({ position: "absolute", top: p.y, left: p.x, width: W, height: H, border: true, borderStyle: on ? "double" : "rounded", borderColor: on ? C.focus : n.epic ? C.accent : C.border, backgroundColor: on ? C.sel : undefined, zIndex: 2, flexDirection: "column", paddingX: 1 });
		b.add(text(`${n.epic ? "◫ " : ""}${n.title}`, { attributes: 1 }));
		b.add(text(n.meta, { fg: C.muted }));
		area.add(b);
	});
	body.add(text(`Selected: ${cur.title} — prerequisites: ${D.graph.edges.filter((e) => e[1] === cur.id).map((e) => nodes.find((x) => x.id === e[0])!.title).join(", ") || "none"}`, { fg: C.muted, paddingX: 1, height: 1, flexShrink: 0 }));
	r.root.add(root);
}

// ── Board: columns (narrow: stacked groups) ──────────────────────────────────────────────────────────────────────
function board() {
	regions = ["board"];
	const { root, body } = chrome("Project · Board", mid() ? "←→ column · ↑↓ card · q quit" : "↑↓ card · q quit   (stacked groups below 100 columns)");
	body.add(row([text(t`${bold("Ballast 漢字")}  ${fg(C.muted)("Group by")} Ticket status`, { flexGrow: 1 })], { paddingX: 1 }));
	const flat: { g: number; c: number }[] = [];
	D.board.forEach((g, gi) => g.cards.forEach((_, ci) => flat.push({ g: gi, c: ci })));
	counts.board = flat.length;
	const at = flat[sel("board")]!;
	const card = (cd: string[], on: boolean) => {
		const b = box({ flexDirection: "column", flexShrink: 0, paddingRight: 1, backgroundColor: on ? C.sel : undefined, marginBottom: mid() ? 1 : 0 });
		b.add(mid() ? text(`${on ? "▌" : " "}${cd[0]}`, { attributes: 1, wrapMode: "word", truncate: false }) : row([text(`${on ? "▌" : " "}${cd[0]}`, { attributes: 1, flexGrow: 1, flexShrink: 1 }), text(cd[2]!, { width: 16, fg: C.muted, textAlign: "right" })], { gap: 1 }));
		b.add(text(` ${cd[1]}`, { fg: C.muted }));
		if (mid()) b.add(text(` ${cd[2]}`, { fg: C.muted }));
		return b;
	};
	if (mid()) {
		const cols = box({ flexDirection: "row", flexGrow: 1, gap: 1 }); body.add(cols);
		D.board.forEach((g, gi) => {
			const col = box({ flexDirection: "column", flexGrow: 1, flexBasis: 0, border: true, borderColor: gi === at.g ? C.focus : C.border, title: ` ${g.name} ${g.cards.length} ` });
			const sc = scroller(); col.add(sc); let target: Renderable | undefined;
			g.cards.forEach((cd, ci) => { const c = card(cd, gi === at.g && ci === at.c); sc.add(c); if (gi === at.g && ci === at.c) target = c; });
			cols.add(col); if (target) queueMicrotask(() => sc.scrollChildIntoView(target!));
		});
		r.root.add(root); return;
	}
	const sc = scroller(); body.add(sc); let target: Renderable | undefined;
	D.board.forEach((g, gi) => {
		sc.add(row([text(`▾ ${g.name}  ${g.cards.length}`, { attributes: 1, flexGrow: 1 })], { paddingX: 1, marginTop: gi ? 1 : 0 }));
		g.cards.forEach((cd, ci) => { const c = card(cd, gi === at.g && ci === at.c); sc.add(c); if (gi === at.g && ci === at.c) target = c; });
	});
	r.root.add(root);
	sc.scrollChildIntoView(target!);
}

// ── Decision form over Needs you ─────────────────────────────────────────────────────────────────────────────────
function decision() {
	regions = ["requests"];
	const { root, body } = chrome("Project · Needs you", st.dialog ? "↑↓ option · Tab field/buttons · Enter confirm · Esc cancel" : "↑↓ request · Enter answer · q quit");
	body.add(row([text(t`${bold("Ballast 漢字")}  Issues  Queue 0  ${fg(C.accent)(bold("Needs you"))} ${fg(C.warn)("3")}`, { flexGrow: 1 })], { paddingX: 1 }));
	const list = scroller({ paddingX: 1 }); body.add(list);
	D.requests.forEach(([kind, title, why], k) => {
		const m = mark("requests", k);
		const b = box({ flexDirection: "column", flexShrink: 0, backgroundColor: selBg("requests", k), marginBottom: 1, paddingRight: 1 });
		b.add(text(`${m}${kind}`, { fg: C.warn })); b.add(text(`${m}${title}`, { attributes: 1 })); b.add(text(`${m}${why}`, { fg: C.muted }));
		list.add(b);
	});
	counts.requests = D.requests.length;
	r.root.add(root);
	if (!st.dialog) { input = null; return; }
	const w = Math.min(64, r.width - 4), h = Math.min(st.choice === 2 ? 19 : 18, r.height - 2); // title + 3×4 options + field + note + buttons + frame
	const dlg = box({ position: "absolute", left: Math.floor((r.width - w) / 2), top: Math.max(1, Math.floor((r.height - h) / 2)), width: w, height: h, border: true, borderStyle: "rounded", borderColor: C.focus, backgroundColor: "#1e1e1e", zIndex: 10, flexDirection: "column", paddingX: 1 });
	dlg.add(text(t`${bold(D.question.title)}`, { wrapMode: "word", truncate: false, flexShrink: 0 }));
	D.question.options.forEach(([label, desc], k) => {
		const on = st.choice === k, cursor = st.dlgFocus === "options" && on;
		const o = box({ border: true, borderStyle: cursor ? "double" : "single", borderColor: cursor ? C.focus : C.border, flexDirection: "column", flexShrink: 0, paddingX: 1 });
		o.add(text(`${on ? "◉" : "○"} ${label}`, { attributes: on ? 1 : 0 })); o.add(text(desc!, { fg: C.muted }));
		dlg.add(o);
	});
	if (st.choice === 2) {
		input = new InputRenderable(r, { value: st.other, placeholder: "Describe a different binding", flexGrow: 1, backgroundColor: "#2a2a2a", focusedBackgroundColor: "#33413c", textColor: C.fg });
		input.on("input", (v: string) => { st.other = v; });
		dlg.add(row([text(st.dlgFocus === "other" ? "▌" : " ", { width: 1, fg: C.focus }), input], { gap: 0 }));
		if (st.dlgFocus === "other") queueMicrotask(() => input?.focus());
	} else input = null;
	dlg.add(text("Preview only · No project files or tickets will change.", { fg: C.muted, flexShrink: 0 }));
	const bf = st.dlgFocus === "buttons";
	dlg.add(row([box({ flexGrow: 1 }), text(bf && st.button === 0 ? "[ Cancel ]" : "  Cancel  ", { width: 10, fg: bf && st.button === 0 ? C.focus : C.fg }), text(bf && st.button === 1 ? "[ Answer and unblock ]" : "  Answer and unblock  ", { width: 22, fg: C.accent, attributes: 1 })], { flexShrink: 0 }));
	r.root.add(dlg);
}

const views: Record<Screen, () => void> = { dashboard, inspector, graph, board, decision };
function render() {
	const t0 = performance.now();
	for (const c of r.root.getChildren()) { r.root.remove(c); c.destroyRecursively(); }
	if (r.width < 80 || r.height < 24) { // below the floor every layout rule assumes: say so instead of clipping
		r.root.add(text(`Roundhouse needs at least 80×24 (now ${r.width}×${r.height}).`, { fg: C.warn, wrapMode: "word", truncate: false }));
		return;
	}
	views[st.screen]();
	log({ ev: "render", ms: +(performance.now() - t0).toFixed(2), screen: st.screen, size: [r.width, r.height], widthMethod: r.widthMethod, region: regions[st.region], sel: st.sel, page: st.page, dialog: st.dialog, dlgFocus: st.dlgFocus });
}

function move(d: number) {
	const reg = regions[st.region]!;
	const n = counts[reg] ?? 1;
	st.sel[reg] = Math.max(0, Math.min(n - 1, sel(reg) + d));
}

function onKey(k: KeyEvent) {
	if (k.name === "!" || k.sequence === "!") throw new Error("spike: crash in a key handler");
	if (st.dialog) return dialogKey(k);
	const reg = regions[st.region];
	if (reg === "detail" && ["up", "down", "j", "k", "pageup", "pagedown", "home", "end"].includes(k.name)) return; // the focused ScrollBox scrolls itself
	if (k.name === "q") { r.destroy(); return; }
	if (/^[1-5]$/.test(k.sequence)) { st.screen = SCREENS[Number(k.sequence) - 1]!; st.region = 0; st.page = "list"; }
	else if (k.name === "tab") st.region = (st.region + (k.shift ? regions.length - 1 : 1)) % regions.length;
	else if (k.name === "down" || k.name === "j") { if (reg === "graph") st.sel.graph = nextNode(0, 1); else if (reg === "board" && mid()) st.sel.board = boardStep(0, 1); else move(1); }
	else if (k.name === "up" || k.name === "k") { if (reg === "graph") st.sel.graph = nextNode(0, -1); else if (reg === "board" && mid()) st.sel.board = boardStep(0, -1); else move(-1); }
	else if (k.name === "right" || k.name === "l") { if (reg === "graph") st.sel.graph = nextNode(1, 0); else if (reg === "board") st.sel.board = boardStep(1, 0); }
	else if (k.name === "left" || k.name === "h") { if (reg === "graph") st.sel.graph = nextNode(-1, 0); else if (reg === "board") st.sel.board = boardStep(-1, 0); }
	else if (k.name === "e") st.expanded = !st.expanded;
	else if (k.name === "return") {
		if (st.screen === "inspector" && !mid()) { st.page = "detail"; st.region = 0; }
		else if (st.screen === "decision" && sel("requests") === 2) { st.dialog = true; st.dlgFocus = "options"; }
		else if (st.screen === "dashboard" && reg === "table") toggleFold();
	} else if (k.name === "escape") { if (st.screen === "inspector" && st.page === "detail") { st.page = "list"; st.region = 0; } }
	else return;
	render();
}
// OpenTUI catches a throwing key handler and only logs it (KeyHandler: console.error), leaving the app running in
// whatever state the throw left. --safe owns the boundary: tear down and report, as an uncaught error does.
r.keyInput.on("keypress", (k: KeyEvent) => {
	try { onKey(k); } catch (e) { if (!SAFE) throw e; fatal(e); }
});

function dialogKey(k: KeyEvent) {
	if (k.name === "escape") { st.dialog = false; st.dlgFocus = "options"; log({ ev: "cancel" }); render(); return; }
	if (k.name === "tab") { const order = st.choice === 2 ? ["options", "other", "buttons"] as const : ["options", "buttons"] as const; const i = order.indexOf(st.dlgFocus as never); st.dlgFocus = order[(i + (k.shift ? order.length - 1 : 1)) % order.length]!; if (st.dlgFocus !== "other") input?.blur(); render(); return; }
	if (st.dlgFocus === "other") { if (k.name === "return") { st.dlgFocus = "buttons"; render(); } return; } // the Input owns the other keys
	if (st.dlgFocus === "options" && (k.name === "down" || k.name === "up")) { st.choice = Math.max(0, Math.min(2, st.choice + (k.name === "down" ? 1 : -1))); render(); return; }
	if (st.dlgFocus === "buttons" && (k.name === "left" || k.name === "right")) { st.button = k.name === "left" ? 0 : 1; render(); return; }
	if (k.name === "return") {
		if (st.dlgFocus === "options") { st.dlgFocus = st.choice === 2 ? "other" : "buttons"; render(); return; }
		log({ ev: st.button === 1 ? "submit" : "cancel", choice: D.question.options[st.choice]![0], other: st.other });
		st.dialog = false; st.dlgFocus = "options"; render();
	}
}

function toggleFold() {
	let i = 0;
	for (const p of D.projects) { if (i === sel("table")) { if (p.sessions.length) p.open = !p.open; return; } i += 1 + (p.open ? p.sessions.length : 0); }
}
function nextNode(dx: number, dy: number) {
	const ns = D.graph.nodes, cur = ns[sel("graph")]!;
	if (!graphFits()) return Math.max(0, Math.min(ns.length - 1, sel("graph") + dy + dx));
	if (dy) { const tgt = ns.filter((n) => n.layer === cur.layer + dy); if (!tgt.length) return sel("graph"); const k = Math.min(ns.filter((n) => n.layer === cur.layer).indexOf(cur), tgt.length - 1); return ns.indexOf(tgt[k]!); }
	const same = ns.filter((n) => n.layer === cur.layer), k = same.indexOf(cur) + dx;
	return k < 0 || k >= same.length ? sel("graph") : ns.indexOf(same[k]!);
}
function boardStep(dx: number, dy: number) {
	const flat: { g: number; c: number }[] = [];
	D.board.forEach((g, gi) => g.cards.forEach((_, ci) => flat.push({ g: gi, c: ci })));
	const at = flat[sel("board")]!;
	if (!mid()) return Math.max(0, Math.min(flat.length - 1, sel("board") + dx + dy));
	const g = Math.max(0, Math.min(D.board.length - 1, at.g + dx)), c = Math.max(0, Math.min(D.board[g]!.cards.length - 1, dx ? Math.min(at.c, D.board[g]!.cards.length - 1) : at.c + dy));
	return flat.findIndex((f) => f.g === g && f.c === c);
}

r.keyInput.on("paste", (e) => log({ ev: "paste", text: new TextDecoder().decode(e.bytes), focused: st.dlgFocus }));
r.on("resize", () => render());
render();
