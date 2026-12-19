// The terminal views on @opentui/core (no React or Solid): the Dashboard (every registered project, its sessions, what
// needs you and the Activity across them) and the Project (one project's issues beside an inspector). ./main.ts loads
// this only once the renderer exists. The whole tree is rebuilt from the views (./feeds.ts) and the navigation state
// (./state.ts) on every change, key and resize, so a relayout or Back restores selection and focus from state, never
// from the tree.
// - Below 80×24 nothing but that floor is drawn and nothing but quit and resize is heard; width classes (wide ≥ 120, mid 100–119, narrow < 100) pick the layout.
// - The focused region's selected row is marked ▌, a selected row in an unfocused region ▏, so focus shows without colour.
// - Banners say when what is shown may be stale: the daemon is down or was replaced, the watch ended, the project's own
//   read is stale or its checkout missing, or the project is no longer registered.
// - Every handler runs inside one boundary: an error tears the renderer down, restoring the terminal, then reports it.
// The Project page's browser draws ./browser.ts's Tree, List, Board and Graph of the view's issues, and beside them (keys
// 1 2 3) its Queue and Needs you (./work.ts); its inspector reads one issue (`roundhouse issue <id> --json` and its
// findings, ./ops.ts) when it is selected and again when its row's updated time moves, and draws ./inspector.ts's blocks
// with the issue's Run; on Needs you it shows the selected request whole. Its edits, Runs, boosts and answers are the Tern
// block's own commands (./ops.ts), run in the project's checkout when a dialog submits (state.ts's effects); their answers
// go back through state.ts's settled. A Run start that made its process the project's loop settles once the view lists it.
// Unblock with agent, Walk me through all and Plan with agent hand the terminal over: the renderer is suspended (cooked
// mode, main screen, cursor and mouse modes restored, stdin no longer read), the command runs in the foreground on this
// terminal, then the renderer resumes and the page draws from the same navigation state, selection and drafts as before;
// what happened (ended, exited N, interrupted, couldn't start) is a notice. While it runs nothing is drawn, and Ctrl-C's
// SIGINT belongs to the command (./main.ts leaves this process running).
// The Dashboard's dialogs send their loop actions (./actions.ts) through the daemon, and their outcome shows here as a
// notice line and in every open client as the views change: no other notifier (no desktop notification, no terminal bell).
// The Settings page (, from the Dashboard: Global; from a Project: its own) draws ./settings.ts's model of `roundhouse config
// view`, read on opening, after each write and every POLL ms while it is the page shown, so a change made elsewhere (a
// shell's config set) shows without reopening it; its writes are the commands its rows carry (./settings.ts SettingsOps).
// Nothing is sent by quitting: loops, Runs and sessions keep running.
// The session overlay (state.ts nav.session) reads its session through `roundhouse agent show` (again every 2 s while it
// runs) and the issue's history, and its transcript through `agent transcript --from <cursor>` (every second while it
// runs and the transcript shows; a finished one once, to its end), in the session's project checkout, bound to the
// project's id like every other command. Its steer, permission and reveal are those commands too.
import { BoxRenderable, MarkdownRenderable, ScrollBoxRenderable, SyntaxStyle, TextRenderable, type CliRenderer, type KeyEvent, type Renderable } from "@opentui/core";
import type { Connection } from "../../src/daemon/client.ts";
import { short } from "../../src/runtime/time.ts";
import type { ShellIssues } from "../../src/tower/issues.ts";
import type { ShellNeeds } from "../../src/tower/needs.ts";
import type { ProjectView } from "../../src/views/model.ts";
import { runOp, type OpsDeps } from "./actions.ts";
import { detailLines, transcriptFollow, waitingOutcome, CHOICE_LABEL, type AgentInfo, type QuestionRead, type SessionRef, type TranscriptFollow, type WaitingRead } from "./agents.ts";
import { canvas, CLOSED, graphLevel, groupsFor, LAYOUTS, lanes, linkRefusal, lines, outline, SORTS, stacked, stateLabel, type GraphLevel, type Line } from "./browser.ts";
import { activityRows, allDialog, cellsOf, failureOf, findOpen, footerOf, found, loopWord, menuOf, moveOp, moveWhy, needRows as needRowsOf, openOf, orphaned, restartDialog, rowsOf, sessionLine, sheetOf, updateLine, type Dialog as DashDialog, type Op } from "./dashboard.ts";
import { follow, type Feed } from "./feeds.ts";
import { blocks, items, pubChanges, pubEditor, TABS, type Block } from "./inspector.ts";
import { checkoutFor, type Attempt, type Detail, type Findings, type Ops, type Result } from "./ops.ts";
import { valueText, type Model, type Row as SRow, type SettingsOps } from "./settings.ts";
import {
	arrive, beside, controlsOf, DESTS, draftKey, draftOf, FLOOR, fits, focus, liveDraft, mayQuit, needDraft, overlay, press, reconcile, selected, selectedKey, settled, settledAgent, settledSetting, settingsShown, steerDraft, top, UNBOUND_ANSWER, widthOf,
	type AgentEdit, type Ctx, type Effect, type Foreground, type Nav, type Overlay, type Page, type ProjectCtx, type ProjectPage, type Region, type Scroll, type SettingsPage, type Sight, type Width,
} from "./state.ts";
import { fit, freeText, oneLine, right, wrap } from "./text.ts";
import { guideNow, liveKey, liveNow, needBlocks, needLines, needNow, questionLines, queueLines, runBlocks, runNow, runStarts, type QLine } from "./work.ts";
import type { LiveAsk } from "../../src/views/model.ts";

// Moves a laid-out inspector box as the key asked; the native box bounds it to its content.
function scrollBox(box: ScrollBoxRenderable, s: Scroll) {
	if (s === "start") box.scrollTo(0);
	else if (s === "end") box.scrollTo(Infinity);
	else box.scrollBy("lines" in s ? s.lines : s.pages, "lines" in s ? "absolute" : "viewport");
}

// The rows free text s takes wrapped at width cells: its own line breaks, then words by display width (an estimate of
// OpenTUI's word wrap, for sizing a sheet; whatever it misses, a draft's scroll box absorbs).
const rowsIn = (s: string, width: number) => freeText(s).split("\n").reduce((n, l) => n + wrap(l, width).length, 0);

const C = { fg: "#d8d8d8", muted: "#8a8a8a", accent: "#7fc8b0", warn: "#e0b060", ok: "#8fc88f", error: "#e07a6a", sel: "#2f4f47", selDim: "#2a2a2a", border: "#555555" };
const POLL = 1_500; // how often the Settings page shown reads its settings again

export const KEYS = [
	["↑ ↓  j k", "move the selection; in the inspector, its items, then scroll"],
	["PgUp PgDn", "move by ten; in the inspector or a dialog, scroll a page"],
	["Home End", "first, last; in the inspector or a dialog, top, bottom"],
	["Tab", "next region (Shift-Tab: the previous one)"],
	["Enter", "open the selected project, session or request; inspect the issue"],
	["Esc", "back: a dialog, the inspector, a Project"],
	["a", "the selected project's actions: start, pause, stop, settings, sync…"],
	["A  r", "all loops; on the Dashboard while offline, reconnect now"],
	["Space s S", "fold sessions; sort by the next column; reverse it"],
	["[  ]", "move the project up or down the list"],
	["n  /  ,", "add a project; find; settings (Global, or the Project's): s r x save, revert, reset"],
	["/  v", "Project: search the issues; View options (layout, group, sort)"],
	["← →", "Tree: fold, unfold; Board: lanes; Graph: up, into; inspector: tabs"],
	["c r l p", "comment, reply, labels, publication of the issue"],
	["1 2 3", "Project: the Issues, the Queue (Runs, boost) or Needs you"],
	["R b a u U P X", "Run; boost; answer; unblock, walk all, plan; restart the loop"],
	["L  d", "Graph: link two issues; remove a dependency"],
	["i  w", "a session's details, transcript, steer, permit, reveal; the next agent waiting on you"],
	["?", "show or hide these keys"],
	["q  Ctrl-C", "quit: loops and sessions keep running"],
];

// handed: a guided command has the terminal now (./main.ts leaves its SIGINT to it)
export interface App { done: Promise<number>; quit: (code: number, message?: string) => void; redraw: () => void; handed: () => boolean }
// One issue's reads for the inspector, kept until its row's updated time moves, its checkout path changes or an edit to it
// succeeds. path: the checkout they ran in. held: refused before it ran (checkoutFor), so it is tried again on the next draw.
interface Got { updated: string | undefined; path: string | null; detail: Detail | null; detailError: string | null; findings: Findings | null; findingsError: string | null; held: boolean }
type Row = ShellIssues["rows"][number];
// What the issue list draws now: lines (Tree, List, narrow Board, Graph outline), the wide Board's lanes, or the Graph's drawing.
type ListModel =
	| { kind: "lines"; lines: Line[] }
	| { kind: "board"; lanes: { key: string; label: string; cards: string[]; folded: number }[] }
	| { kind: "canvas"; level: GraphLevel };
// What a Project page shows now: its view's issues and requests, the selected list's model (dest Issues: its layout's;
// Queue: queueLines), its selectable keys, the selected issue (one of the rows) and request (on Needs you).
interface Shown { iv: ShellIssues | null; nv: ShellNeeds | null; asking: LiveAsk[]; m: ListModel | null; q: QLine[]; keys: string[]; issue: string | null; need: string | null }

// feeds holds the root page's feed already read once (under "dashboard" or the project's id); connect reaches the daemon
// to read; opsFor runs the issue commands in a project's checkout, bound to its id; settingsFor reads and writes a Settings
// page ("global", or a project's checkout bound to its id); actions sends the Dashboard's loop actions.
export function runApp(r: CliRenderer, nav0: Nav, feeds: Map<string, Feed>, connect: () => Promise<Connection>, opsFor: (at: { path: string; project: string }) => Ops,
	settingsFor: (at: { path: string; project: string } | null) => SettingsOps, actions: Omit<OpsDeps, "view">): App {
	let nav = nav0, finished = false, handed = false, viewport: { box: ScrollBoxRenderable; key: string; laid: boolean; field?: true } | null = null, notice: string | null = null;
	let moved = 0; // bumped by each key that opens or closes a dialog, page or help, and by each op sent (send)
	let resized = 0; // bumped by each resize: a steer's or a dialog's draft shows its end (the caret) again after one
	// draw() rebuilds the whole tree, so the inspector's viewport is kept here for the issue and tab it shows: its offset, and
	// the item selected when the selection last scrolled into view (a redraw that leaves the selection alone leaves the offset alone).
	let keep: { key: string; top: number; sel: string | null } | null = null;
	// a Project dialog's draft field (field: true in viewport) keeps its offset here, apart, so the inspector under it keeps its own
	let held: { key: string; top: number } | null = null;
	// Scroll keys that reached a box not yet laid out (a burst faster than a frame: each key redraws a fresh box, whose
	// range is still empty, so a scroll there would be clamped to 0 and lost). Applied in order once the box shown is laid out.
	let pend: Scroll[] = [];
	const { promise: done, resolve } = Promise.withResolvers<number>();
	const got = new Map<string, Got>(), labelsOf = new Map<string, string[]>(), syncing = new Set<string>(); // syncing: projects whose Sync now runs
	// each Settings scope's last read: what it showed stays while it reads again; again: a read asked for while one ran
	const cfg = new Map<string, { model: Model | null; error: string | null; reading: boolean; again: boolean }>();
	const starting = runStarts();
	const syntax = SyntaxStyle.fromStyles({ "markup.heading": { fg: C.accent, bold: true }, "markup.strong": { bold: true }, "markup.raw": { fg: C.warn }, "markup.link": { fg: C.accent, underline: true } }, r.nativeScene);

	const quit = (code: number, message?: string) => {
		if (finished) return;
		finished = true;
		clearInterval(poll);
		for (const f of feeds.values()) f.stop();
		clearInterval(tick);
		r.destroy();
		void r.closed.then(() => { if (message) process.stderr.write(`${message}\n`); resolve(code); });
	};
	const guard = (fn: () => void) => () => {
		if (finished) return;
		try { fn(); } catch (e) { quit(1, `roundhouse: ${e instanceof Error ? e.stack ?? e.message : String(e)}`); }
	};
	// A view changed. A Project launched alone whose feed ended (a refusal no retry changes) quits with why; nothing else
	// does. A page opened to a goal reaches it (state.ts arrive), a dialog bound to what left closes (state.ts reconcile;
	// a Dashboard one, dashboard.ts orphaned), a Run start whose process printed its receipt is settled, then the page redraws.
	const redraw = guard(() => {
		if (handed) return; // drawn afresh once the terminal is back
		const root = nav.pages[0], ended = root?.kind === "project" ? feeds.get(root.id)?.ended : null;
		if (root?.kind === "project" && ended) { quit(1, `roundhouse project: ${viewOf(root.id)?.settings.name ?? root.id} isn't being followed any more: ${ended}`); return; }
		nav = arrive(nav, sight);
		nav = reconcile(nav, (pid, kind, key) => {
			const v = viewOf(pid), iv = v?.issues;
			if (!v) return true;
			if (kind === "issue") return !iv || iv.rows.some((x) => x.issue === key);
			if (kind === "need") return !v.decisions || v.decisions.rows.some((r) => r.id === key) || (v.asking ?? []).some((a) => liveKey(a.run) === key);
			if (kind === "run") return !iv?.runs || iv.runs.active.some((r) => r.id === key);
			return !iv || Boolean(iv.boost);
		});
		const why = nav.dialog && feeds.get("dashboard")?.state ? orphaned(nav.dialog, (id) => views().some((v) => v.id === id)) : null;
		if (why) { nav = { ...nav, dialog: null }; notice = why; moved++; }
		starting.checked();
		draw();
	});

	// One feed per page open: a Project pushed from the Dashboard (or its Settings page) follows its own scope until Back closes it.
	const feedKey = (p: Page) => (p.kind === "dashboard" ? "dashboard" : p.kind === "project" ? p.id : p.scope === "global" ? "dashboard" : p.scope);
	const sync = () => {
		const want = new Set(nav.pages.map(feedKey));
		for (const [k, f] of feeds) if (!want.has(k)) { f.stop(); feeds.delete(k); }
		for (const k of want) if (k !== "dashboard" && !feeds.has(k)) feeds.set(k, follow(connect, { scope: "project", id: k }, redraw));
		const p = top(nav);
		if (p.kind === "settings" && !cfg.has(p.scope)) readSettings(p.scope);
	};

	// Reads a Settings scope's model again (a project's in its checkout as its view names it now, bound to its id).
	function readSettings(scope: string) {
		const was = cfg.get(scope);
		if (was?.reading) { was.again = true; return; }
		const at = scope === "global" ? null : checkoutFor(feeds.get(scope), viewOf(scope));
		const entry = { model: was?.model ?? null, error: was?.error ?? null, reading: false, again: false };
		cfg.set(scope, entry);
		if (at && "why" in at) { entry.error = at.why; return; }
		entry.reading = true;
		void settingsFor(at).read().then((x) => guard(() => {
			entry.reading = false;
			if (cfg.get(scope) !== entry) return;
			if (x.ok) { entry.model = x.model; entry.error = null; } else entry.error = x.error;
			if (entry.again) readSettings(scope);
			draw();
		})());
	}

	const views = () => feeds.get("dashboard")?.state?.projects ?? [];
	const dash = (): (Page & { kind: "dashboard" }) | null => { const p = nav.pages[0]; return p?.kind === "dashboard" ? p : null; };
	const tableRows = () => { const d = dash(); return d ? rowsOf(views(), d.sort, d.folded) : []; };
	const viewOf = (id: string): ProjectView | null => feeds.get(id)?.state?.projects.find((p) => p.id === id) ?? null;

	// ── the session overlay's reads ──────────────────────────────────────────────────────────────────────────
	// Any project's checkout: its own page's feed when one follows it, else the Dashboard's.
	const atOf = (pid: string) => checkoutFor(feeds.get(pid) ?? feeds.get("dashboard"), viewOf(pid) ?? views().find((v) => v.id === pid) ?? null);
	const sessionKey = (o: { project: string; attempt: string }) => `${o.project}\t${o.attempt}`;
	// A session's last `agent show` (info) or why it couldn't be read, when, and the issue's attempts (history).
	const agents = new Map<string, { info: AgentInfo | null; error: string | null; at: number; reading: boolean; history: Attempt[] | null }>();
	// A transcript read so far (agents.ts transcriptFollow), per session.
	const transcripts = new Map<string, TranscriptFollow>();
	let follows = true; // the transcript keeps to its end (End again after scrolling up)
	function readAgent(o: SessionRef) {
		const k = sessionKey(o), have = agents.get(k), at = atOf(o.project);
		if (have?.reading || (have && (have.info?.run === "done" || Date.now() - have.at < 2_000))) return;
		const entry = { info: have?.info ?? null, error: null as string | null, at: Date.now(), reading: true, history: have?.history ?? null };
		agents.set(k, entry);
		if ("why" in at) { entry.error = at.why; entry.reading = false; return; }
		const ops = opsFor(at);
		void ops.agentShow(o.attempt).then((x) => { entry.reading = false; entry.at = Date.now(); if (x.ok) entry.info = x.agent; else entry.error = x.error; redraw(); });
		if (!entry.history) void ops.detail(o.issue).then((x) => { if (x.ok) { entry.history = x.detail.history?.attempts ?? []; redraw(); } });
	}
	function transcriptOf(o: SessionRef) {
		const k = sessionKey(o), have = transcripts.get(k);
		if (have) return have;
		const f = transcriptFollow((from) => { const at = atOf(o.project); return "why" in at ? Promise.resolve({ ok: false as const, error: at.why }) : opsFor(at).agentTranscript(o.attempt, from); },
			() => agents.get(k)?.info?.run === "done", redraw); // read once more after it ended: that read reaches its end
		transcripts.set(k, f);
		return f;
	}
	// A live question's words (`agent question`), per project, session, ask and omp run, so a replaced or relaunched ask is
	// a new read and never shows the last one's; read once, a refusal again on a draw 3 s later.
	// shortcut: entries are never dropped (a handful of asks per session); prune by age if a session ever asks hundreds
	const questions = new Map<string, { shown: QuestionRead | null; at: number; reading: boolean }>();
	function questionOf(project: string, a: { run: string; ask: string; generation: string | null }): QuestionRead | null {
		const k = [project, a.run, a.ask, a.generation ?? ""].join("\t"), have = questions.get(k);
		if (have && (have.reading || have.shown?.lines || Date.now() - have.at < 3_000)) return have.shown;
		const entry = { shown: have?.shown ?? null, at: Date.now(), reading: true }, at = atOf(project);
		questions.set(k, entry);
		if ("why" in at) { entry.reading = false; entry.shown = { lines: null, why: at.why }; return entry.shown; }
		void opsFor(at).agentQuestion(a.run, a.ask, a.generation).then((x) => { entry.reading = false; entry.at = Date.now(); entry.shown = x.ok ? x.question : { lines: null, why: x.error }; redraw(); });
		return entry.shown;
	}
	const tick = setInterval(guard(() => {
		const o = nav.session;
		if (!o) return;
		readAgent(o);
		if (o.mode === "transcript") transcriptOf(o).tick();
	}), 1_000);
	// w: the sessions waiting on you (this Project's, or every project's on the Dashboard), the next after the one shown.
	// A project whose view isn't fresh is asked too: its sessions listed may be out of date, so it can't be left out as empty.
	function nextAgent() {
		const page = top(nav), at0 = moved;
		const pids = page.kind === "project" ? [page.id] : views().filter((v) => v.state !== "fresh" || !v.summary || v.summary.sessions.length).map((v) => v.id);
		notice = "Looking for an agent waiting on you…";
		void Promise.all(pids.map(async (pid) => {
			const at = atOf(pid), name = (viewOf(pid) ?? views().find((v) => v.id === pid))?.settings.name ?? pid;
			if ("why" in at) return { project: pid, name, why: at.why };
			const x = await opsFor(at).agentWaiting();
			return x.ok ? { project: pid, name, agents: x.agents } : { project: pid, name, why: x.error };
		})).then((reads: WaitingRead<AgentInfo>[]) => guard(() => {
			const { pick: found, count, none, missed } = waitingOutcome(reads, nav.session, page.kind === "project" ? "project" : "dashboard");
			const pick = found && { project: found.project, attempt: found.a.attempt, issue: found.a.issue }, a = found?.a;
			if (!pick || !a) notice = none;
			else {
				// what it waits on, in the list's words; a key pressed since keeps its place, so this only says it
				const what = `${a.issue}'s ${a.role} ${a.question ? `asks you a question (${a.question})` : "waits for a tool approval"}${count > 1 ? ` · ${count} waiting` : ""}`;
				if (moved !== at0) notice = `Waiting on you: ${what}. Press w again to go to it.${missed}`;
				else {
					agents.set(sessionKey(pick), { info: a, error: null, at: 0, reading: false, history: agents.get(sessionKey(pick))?.history ?? null }); // shown now, read whole (its requests) at once
					nav = { ...nav, session: overlay(pick) };
					notice = `Next waiting agent: ${what}.${missed}`;
				}
			}
			draw();
		})());
	}

	// ── the Project page's model ─────────────────────────────────────────────────────────────────────────────
	const rowOf = (iv: ShellIssues, issue: string): Row | null => iv.rows.find((x) => x.issue === issue) ?? null;
	// The Graph's drawing needs 100×35 (S04); it falls back to the outline when its columns don't fit either.
	const drawn = (page: ProjectPage, width: Width) => page.browse.opts.layout === "graph" && r.width >= 100 && r.height >= 35 && width !== "narrow";
	function listModel(page: ProjectPage, iv: ShellIssues, width: Width): ListModel {
		const b = page.browse, layout = b.opts.layout;
		if (layout === "tree" || layout === "list") return { kind: "lines", lines: lines(iv, b) };
		if (layout === "board") return width === "narrow" ? { kind: "lines", lines: stacked(iv, b) }
			: { kind: "board", lanes: lanes(iv, b).map((l) => ({ ...l, cards: l.cards.map((at) => iv.rows[at - 1]?.issue ?? "") })) };
		const level = graphLevel(iv, b.gpath);
		return drawn(page, width) && canvas(level, r.width - 2, null, false).ok ? { kind: "canvas", level } : { kind: "lines", lines: outline(iv, b) };
	}
	const modelKeys = (m: ListModel): string[] => m.kind === "lines" ? m.lines.flatMap((l) => ("key" in l ? [l.key] : []))
		: m.kind === "board" ? m.lanes.flatMap((l) => l.cards) : m.level.cards.map((c) => c.key);
	const gotKey = (pid: string, issue: string) => `${pid}\t${issue}`;
	// Reads an issue for the inspector when it has none, the row's updated time moved since, the checkout moved (a read
	// the command refused at the old path is read afresh at the new one) or the last try was refused before it ran.
	function want(pid: string, issue: string, row: Row | null) {
		const k = gotKey(pid, issue), have = got.get(k), at = checkoutFor(feeds.get(pid), viewOf(pid));
		const same = !("path" in at) || have?.path === at.path;
		if (have && have.updated === row?.updated && !have.held && same) return;
		const keep = same ? have : undefined; // what another checkout answered isn't this one's
		const entry: Got = { updated: row?.updated, path: "path" in at ? at.path : have?.path ?? null, detail: keep?.detail ?? null, detailError: null, findings: keep?.findings ?? null, findingsError: null, held: "why" in at };
		got.set(k, entry);
		if ("why" in at) { entry.detailError = at.why; return; }
		const ops = opsFor(at);
		// a refusal drops what an earlier read kept, so the inspector says why instead of showing it as current
		void ops.detail(issue).then((x) => { if (got.get(k) !== entry) return; if (x.ok) entry.detail = x.detail; else { entry.detail = null; entry.detailError = x.error; } redraw(); });
		void ops.findings(issue).then((x) => { if (got.get(k) !== entry) return; if (x.ok) entry.findings = x.findings; else { entry.findings = null; entry.findingsError = x.error; } redraw(); });
	}
	function inspectorBlocks(page: ProjectPage, iv: ShellIssues | null, issue: string | null): Block[] {
		if (!iv || !issue) return [];
		const row = rowOf(iv, issue), g = got.get(gotKey(page.id, issue));
		return blocks(page.tab, { row, detail: g?.detail ?? null, detailError: g?.detailError ?? null, findings: g?.findings ?? null, findingsError: g?.findingsError ?? null, expanded: page.expanded, run: runBlocks(iv, issue) });
	}
	function shown(page: ProjectPage, width: Width): Shown {
		const v = viewOf(page.id), iv = v?.issues ?? null, nv = v?.decisions ?? null, asking = v?.asking ?? [];
		const m = iv && page.dest === "issues" ? listModel(page, iv, width) : null;
		const q = iv && page.dest === "queue" ? queueLines(iv) : [];
		const keys = m ? modelKeys(m) : page.dest === "queue" ? q.flatMap((l) => (l.key ? [l.key] : [])) : page.dest === "needs" ? needLines(nv, asking).map((l) => l.key) : [];
		const sel = selectedKey(page, page.dest, keys), need = page.dest === "needs" ? sel : null;
		// an issue line's or card's key (not a fold, edge or another project's card), a Queue line's issue, a request's or live question's issue
		const of = page.dest === "issues" ? sel : page.dest === "queue" ? q.find((l) => l.key === sel)?.issue ?? null
			: nv?.rows.find((r) => r.id === need)?.item.issue ?? (need ? liveNow(asking, need)?.issue : null) ?? null;
		return { iv, nv, asking, m, q, keys, need, issue: iv && of && rowOf(iv, of) ? of : null };
	}
	function projectCtx(page: ProjectPage, width: Width): { pc: ProjectCtx; keys: (region: Region) => string[] } {
		const { iv, nv, asking, m, keys, issue } = shown(page, width), det = (i: string) => got.get(gotKey(page.id, i))?.detail ?? null;
		const lineOf = (k: string) => (m?.kind === "lines" ? m.lines.find((l) => "key" in l && l.key === k) : undefined);
		const pc: ProjectCtx = {
			issue: () => issue,
			exists: (i) => Boolean(iv && rowOf(iv, i)),
			board: m?.kind === "board" ? m.lanes.map((l) => l.cards) : null,
			isParent: (i) => { const x = iv && rowOf(iv, i); return Boolean(x && (x.kids > 0 || (page.browse.opts.layout === "graph" && iv.graph.levels.some((l) => iv.rows[l.at - 1]?.issue === i)))); },
			parent: (i) => { const x = iv && rowOf(iv, i); return x?.up ? iv?.rows[x.up - 1]?.issue ?? null : null; },
			folded: (i) => page.browse.folds.includes(i),
			labels: (i) => { const on = det(i)?.labels ?? []; return { on, all: [...new Set([...on, ...(labelsOf.get(page.id) ?? [])])].sort() }; },
			pub: (i, draft) => { const d = det(i); return d ? pubEditor(d, draft) : { why: "Its detail is still being read: try again in a moment." }; },
			refusal: (b, d) => (iv ? linkRefusal(iv, b, d) : "The issues aren't read yet."),
			pairs: (k) => {
				const l = lineOf(k);
				if (l?.kind === "edge") return l.pairs;
				if (!iv || !rowOf(iv, k)) return [];
				const level = graphLevel(iv, page.browse.gpath), id = (x: number | string) => (typeof x === "number" ? iv.rows[x - 1]?.issue ?? "" : x);
				return level.edges.filter((e) => id(e.from) === k || id(e.to) === k).flatMap((e) => e.pairs.map(([b, d]): [string, string] => [id(b), id(d)]));
			},
			comment: (k) => k.startsWith("c:"),
			toggles: (k) => k.startsWith("criterion:"),
			run: (i) => runNow(iv, i, viewOf(page.id)?.settings.host ?? null),
			boost: () => { const b = iv?.boost; return b ? { plan: b.plan, expect: b.expect, owner: b.owner, add: b.add, to: b.to } : null; },
			need: (id) => needNow(nv, id),
			live: (id) => liveNow(asking, id),
			guide: (id) => guideNow(nv, id),
		};
		const detailKeys = () => (page.dest === "needs" ? [] : items(inspectorBlocks(page, iv, issue)));
		return { pc, keys: (region) => (region === page.dest ? keys : region === "detail" ? detailKeys() : []) };
	}
	// What a page opened to a goal can see of its project now (state.ts Sight): nothing until its feed has read it.
	function sight(page: ProjectPage): Sight {
		const feed = feeds.get(page.id), v = viewOf(page.id);
		if (feed?.ended) return { why: `this project isn't being followed (${feed.ended})` };
		if (!feed?.state) return null;
		if (!v) return { why: "this project is no longer registered" };
		if (v.issues === undefined || (v.state === "reading" && !v.issues)) return null;
		if (!v.issues) return { why: `its issues aren't read${v.problem ? ` (${v.problem})` : ""}` };
		const iv = v.issues;
		return {
			issues: shown({ ...page, dest: "issues" }, widthOf(r.width)).keys,
			row: (i) => { const x = rowOf(iv, i); return x ? { closed: Boolean(x.closed) } : null; },
			needs: (v.decisions?.rows ?? []).map((x) => ({ id: x.id, issue: x.item.issue })),
			session: (attempt) => Boolean(v.summary?.sessions.some((s) => s.id === `run ${attempt}`)),
			stale: feed.down ? `offline: ${feed.down}` : v.state !== "fresh" ? `${v.state}${v.problem ? `: ${v.problem}` : ""}` : null,
		};
	}
	const dashView = (key: string) => views().find((v) => v.id === key.split("\t")[0]) ?? null;
	// What i opens: the Dashboard's selected session row; on a Project, the History attempt selected in its inspector,
	// else the selected issue's running session.
	function sessionHere(width: Width): SessionRef | { why: string } {
		const page = top(nav);
		if (page.kind === "dashboard") {
			const keys = tableRows().flatMap((x) => (x.key === null ? [] : [x.key])), k = selectedKey(page, focus(page, width), keys);
			const x = focus(page, width) === "projects" ? tableRows().find((t) => t.key === k) : undefined;
			return x?.kind === "session" && x.s.id.startsWith("run ") ? { project: x.v.id, attempt: x.s.id.slice(4), issue: x.s.issue } : { why: "Select a session (the rows under a project) first: i shows its details." };
		}
		if (page.kind === "settings") return { why: "Settings shows no session: Esc back, then i on a session or issue." };
		const { issue, iv } = shown(page, width);
		if (!issue) return { why: "Select an issue first: i shows its running session, or a History attempt's." };
		if (focus(page, width) === "detail" && page.tab === "history") {
			const sel = selectedKey(page, "detail", items(inspectorBlocks(page, iv, issue)));
			const run = sel?.startsWith("attempt:") ? sel.slice(8) : null;
			if (run && got.get(gotKey(page.id, issue))?.detail?.history?.attempts.some((a) => a.run === run)) return { project: page.id, attempt: run, issue };
		}
		const s = viewOf(page.id)?.summary?.sessions.find((x) => x.issue === issue && x.id.startsWith("run "));
		return s ? { project: page.id, attempt: s.id.slice(4), issue } : { why: `No session of ${issue} is running: its History tab lists the earlier ones (select one, then i).` };
	}
	// The Restart confirmation for a project, or for Global the loops whose settings changed since they started.
	const restartFor = (scope: string): DashDialog | string => {
		if (scope !== "global") { const v = viewOf(scope) ?? views().find((x) => x.id === scope); return v ? restartDialog(v) : "This project is no longer listed."; }
		const due = views().filter((v) => v.settings.restart);
		if (due.length < 2) return due[0] ? restartDialog(due[0]) : "No running loop started with other settings than it has now: nothing to restart.";
		return { kind: "choices", title: "Restart which loop?", at: 0, lines: ["Each started with other settings than it has now."],
			choices: [...due.map((v) => ({ label: `${v.settings.name}…`, enabled: true, why: null, next: restartDialog(v) })), { label: "Cancel", enabled: true, why: null }] };
	};
	const ctx = (width: Width): Ctx => {
		const page = top(nav), p = page.kind === "project" ? projectCtx(page, width) : null;
		const model = page.kind === "settings" ? cfg.get(page.scope)?.model ?? null : null, set = page.kind === "settings" ? settingsShown(page, model) : null;
		return {
			width,
			keys: (region) => p ? p.keys(region) : set ? (region === "cats" ? set.sections.map((s) => s.id) : region === "rows" ? set.rows.map((x) => x.id) : [])
				: region === "projects" ? tableRows().flatMap((x) => (x.key === null ? [] : [x.key])) : region === "needs" ? needRowsOf(views()).map((x) => x.key)
				: region === "activity" ? activityRows(views()).map((x) => x.key) : [],
			open: (region, key) => openOf(views(), tableRows(), region, key),
			menu: (key) => { const v = dashView(key), d = dash(); return v && d ? menuOf(v, views(), d.sort, syncing.has(v.id)) : null; },
			all: () => allDialog(views()),
			move: (key, delta) => {
				const v = dashView(key), d = dash();
				if (!v || !d) return "it is no longer listed";
				return moveWhy(views(), v.id, delta, d.sort) ?? moveOp(views(), v, delta);
			},
			finds: (q) => found(views(), q).map(findOpen),
			sheet,
			session: () => sessionHere(width),
			agent: (pid, attempt) => agents.get(sessionKey({ project: pid, attempt }))?.info ?? null,
			settings: model,
			restart: restartFor,
			...(p ? { project: p.pc } : {}),
		};
	};

	// ── edits ────────────────────────────────────────────────────────────────────────────────────────────────
	function run(e: Effect) {
		if (e.kind === "nextAgent") { nextAgent(); return; }
		if (e.kind === "steer" || e.kind === "permit" || e.kind === "reveal") { runAgent(e); return; }
		if (e.kind === "setting") {
			const at = e.project === "global" ? null : checkoutFor(feeds.get(e.project), viewOf(e.project));
			const answer = (res: Result) => guard(() => { nav = settledSetting(nav, e, res); readSettings(e.project); draw(); })();
			if (at && "why" in at) answer({ ok: false, error: at.why });
			else void settingsFor(at).write(e.argv, e.timeout).then(answer);
			return;
		}
		const at = checkoutFor(feeds.get(e.project), viewOf(e.project)), ops = "why" in at ? null : opsFor(at);
		if (e.kind === "labels") { void ops?.labels().then((x) => { if (x.ok) { labelsOf.set(e.project, x.labels); redraw(); } }); return; }
		if (e.kind === "foreground") {
			if (ops) void hand(e, ops);
			else { notice = `Nothing was opened: ${"why" in at ? at.why : ""}`; draw(); }
			return;
		}
		const answer = (res: Result) => guard(() => {
			nav = settled(nav, e, res);
			if (res.ok) for (const i of e.kind === "link" ? [e.blocker, e.dependent] : "issue" in e ? [e.issue] : []) got.delete(gotKey(e.project, i));
			draw();
		})();
		if (!ops) { answer({ ok: false, error: "why" in at ? at.why : "" }); return; }
		if (e.kind === "comment") void ops.comment(e.issue, e.text, e.reply).then(answer);
		else if (e.kind === "label") void ops.label(e.issue, e.op, e.name).then(answer);
		else if (e.kind === "link") void ops.link(e.op, e.blocker, e.dependent).then(answer);
		else if (e.kind === "runStart") starting.add(e.sent, ops.runStart(e), answer);
		else if (e.kind === "runCtl") void ops.runControl(e.run, e.op, e.revision, e.owner, e.workers).then(answer);
		else if (e.kind === "boost") void ops.boost(e.mode, e.expect, e.plan, e.owner, e.mode === "keep" ? { project: e.project, to: e.to } : null).then(answer);
		else if (e.kind === "reply") void ops.reply(e.issue, e.text, e.hold).then(answer);
		else if (e.kind === "approve") void ops.approve(e.issue, e.digest, e.reject).then(answer);
		else if (e.kind === "answer") void ops.answer(e.run, e.ask, e.generation, e.text).then(answer);
		else {
			const d = got.get(gotKey(e.project, e.issue))?.detail, ed = d ? pubEditor(d, e.draft) : { why: "Its detail isn't read." };
			if ("why" in ed) { answer({ ok: false, error: ed.why }); return; }
			const changes = pubChanges(ed, e.draft);
			if (!Object.keys(changes).length) { answer({ ok: true, message: "Nothing to save: the choices are as they were." }); return; }
			void ops.publication(e.issue, e.rev, changes).then(answer);
		}
	}
	// A session overlay's edit, in its project's checkout; a done steer or permission reads the session again at once.
	function runAgent(e: AgentEdit) {
		const at = atOf(e.project);
		const answer = (res: Result) => guard(() => {
			const out = settledAgent(nav, e, res);
			nav = out.nav;
			if (out.notice) notice = out.notice;
			const k = agents.get(sessionKey(e));
			if (k) k.at = 0;
			draw();
		})();
		if ("why" in at) { answer({ ok: false, error: at.why }); return; }
		const ops = opsFor(at);
		if (e.kind === "steer") void ops.agentSteer(e.attempt, e.generation, e.text).then(answer);
		else if (e.kind === "permit") void ops.agentPermit(e.attempt, e.request, e.choice, e.generation).then(answer);
		else void ops.agentOpen(e.attempt).then(answer);
	}

	// Hands the terminal to a guided command and takes it back, whatever the command did; one at a time (no key reaches
	// this process meanwhile). A terminal that can't be taken back ends the app, which restores it as it quits.
	async function hand(e: Foreground, ops: Ops) {
		if (handed || finished) return;
		const what = e.command === "plan" ? `Plan with agent on ${e.target}` : e.target ? `Unblock with agent on ${e.target}` : "Walk me through all";
		const why = (x: unknown) => (x instanceof Error ? x.message : String(x)).split("\n")[0];
		handed = true;
		try { await r.suspend(); } catch (x) { handed = false; notice = `${what} didn't start: the terminal couldn't be handed over (${why(x)}).`; redraw(); return; }
		let said: string;
		try {
			const out = await ops.guided(e.command, e.target);
			said = out.signal === "SIGINT" || out.code === 130 ? `${what} was interrupted (Ctrl-C).`
				: out.code === 0 ? `${what} ended.`
				: `${what} exited ${out.code ?? out.signal}: what it said is on the terminal's main screen, under this view.`;
		} catch (x) { said = `${what} couldn't start: ${why(x)}`; }
		try { await r.resume(); } catch (x) { handed = false; quit(1, `${said}\nroundhouse: the terminal couldn't be taken back: ${why(x)}`); return; }
		handed = false;
		notice = said;
		redraw();
	}

	// Sends op; its outcome is a notice or a dialog. Offline, nothing is sent: what a dialog showed can't be checked. A
	// dialog that answers after a newer op, a dialog or page opened, or help shown since (moved: those keys count) is never
	// put over them, where it would take the focus and the next Enter: a preview or the settings form is dropped (choose it
	// again), another dialog's lines (a bulk's results, a refused save's reason) become the notice.
	const send = (op: Op) => {
		const f = feeds.get("dashboard");
		if (f?.down || f?.ended) { notice = "Offline: nothing was sent. Actions come back once the daemon answers."; return; }
		notice = op.kind === "sync" ? `Syncing ${op.name}…` : "Working…";
		const at = ++moved;
		if (op.kind === "sync") syncing.add(op.id);
		void runOp(op, { ...actions, view: (id) => views().find((v) => v.id === id) ?? null }).then((out) => {
			if (op.kind === "sync") syncing.delete(op.id);
			if (finished) return;
			if ("notice" in out) notice = out.notice;
			else if (moved !== at) notice = op.kind === "preview" ? "A start's preview came back after you moved on, so it was dropped: choose Start… again."
				: op.kind === "settings" ? "Project settings opened after you moved on, so they were dropped: choose Project settings… again." : out.dialog.lines.join(" · ");
			else { notice = null; nav = { ...nav, dialog: out.dialog }; }
			redraw();
		});
	};

	// ── drawing ────────────────────────────────────────────────────────────────────────────────────────────────
	const text = (content: string, o: Record<string, unknown> = {}) => new TextRenderable(r, { content, fg: C.fg, wrapMode: "none", truncate: false, flexShrink: 0, ...o });
	const wrapped = (content: string, o: Record<string, unknown> = {}) => text(content, { wrapMode: "word", ...o });
	const box = (o: Record<string, unknown> = {}) => new BoxRenderable(r, o);
	const scroller = (o: Record<string, unknown> = {}) => new ScrollBoxRenderable(r, { flexGrow: 1, scrollY: true, viewportCulling: false, ...o });
	// A selectable row: its mark, then line, on the selection's background.
	const row = (line: string, mark: string, o: Record<string, unknown> = {}) =>
		text(`${mark}${line}`, { ...(mark === "▌" ? { bg: C.sel } : mark === "▏" ? { bg: C.selDim } : {}), ...o });
	const markOf = (page: Page, region: Region, i: number, at: number, width: Width) => (i !== at ? " " : focus(page, width) === region && !nav.help && !nav.dialog && !(page.kind === "project" && page.dialog) ? "▌" : "▏");
	const title = (page: Page, region: Region, label: string, width: Width) => text(`${focus(page, width) === region ? "▌" : " "}${label}`, { attributes: 1 });
	const tone = (style: string | undefined) => (style === "muted" ? { fg: C.muted } : style === "warn" ? { fg: C.warn } : style === "ok" ? { fg: C.ok } : {});

	function banners(page: Page): string[] {
		const feed = feeds.get(feedKey(page)), out: string[] = [];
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

	// A rail (Needs you, Activity): its title, then its rows, each a line fitted to w.
	function rail(page: Page, parent: BoxRenderable, region: Region, label: string, lines: { key: string; line: string; tone?: string }[], none: string, w: number, width: Width, o: Record<string, unknown>) {
		const b = box({ flexDirection: "column", flexGrow: 1, flexBasis: 0, ...o });
		parent.add(b);
		b.add(title(page, region, `${label}${lines.length ? `  ${lines.length}` : ""}`, width));
		const s = scroller();
		b.add(s);
		const at = selected(page, region, lines.map((x) => x.key));
		let chosen: Renderable | null = null;
		if (!lines.length) s.add(text(` ${none}`, { fg: C.muted }));
		lines.forEach((x, i) => {
			const t = row(fit(x.line, w - 2), markOf(page, region, i, at, width), x.tone ? { fg: x.tone } : {});
			s.add(t);
			if (i === at) chosen = t;
		});
		return () => { if (chosen) s.scrollChildIntoView(chosen); };
	}

	function dashboardBody(page: Page & { kind: "dashboard" }, body: BoxRenderable, inner: number, width: Width) {
		const list = views(), wide = width === "wide", now = Date.now();
		const split = box({ flexDirection: wide ? "row" : "column", flexGrow: 1 });
		body.add(split);
		const left = box({ flexDirection: "column", flexGrow: 1, flexShrink: 1 });
		split.add(left);
		const tw = wide ? inner - 41 : inner;
		type Col = "loop" | "slots" | "ready" | "needs" | "today" | "state";
		const cols: [Col, string, number][] = [["loop", "Loop", 10], ...(width !== "narrow" ? [["slots", "Slots", 11] as [Col, string, number]] : []), ["ready", "Ready", 6], ["needs", "Needs", 6], ["today", "Today", 8], ["state", "State", 7]];
		const nw = tw - 3 - cols.reduce((n, [, , w]) => n + w + 1, 0);
		const numeric = (c: Col) => c === "ready" || c === "needs" || c === "today";
		const arrow = (c: string) => (page.sort.col === c ? (page.sort.desc ? "↓" : "↑") : "");
		left.add(title(page, "projects", `Projects${page.sort.col !== "order" || page.sort.desc ? ` · sorted by ${page.sort.col}${page.sort.desc ? ", descending" : ""}` : ""}`, width));
		left.add(text(` ${fit(`  Project${arrow("name")}`, nw, true)}${cols.map(([c, h, w]) => ` ${numeric(c) ? right(`${h}${arrow(c)}`, w) : fit(`${h}${arrow(c)}`, w, true)}`).join("")}`, { fg: C.muted }));
		const sc = scroller();
		left.add(sc);
		const rows = tableRows(), keys = rows.flatMap((x) => (x.key === null ? [] : [x.key])), at = selected(page, "projects", keys);
		let chosen: Renderable | null = null;
		if (!list.length) sc.add(text(" No projects registered. Add one: press n, or roundhouse projects add <dir>.", { fg: C.muted }));
		for (const x of rows) {
			if (x.kind === "note") { sc.add(text(`     ${fit(x.text, tw - 6)}`, { fg: x.error ? C.error : C.muted })); continue; }
			const i = keys.indexOf(x.key), mark = markOf(page, "projects", i, at, width);
			let t: TextRenderable;
			if (x.kind === "session") t = row(`   ${fit(sessionLine(x.s), tw - 5)}`, mark, { fg: C.muted });
			else {
				const v = x.v, cells = cellsOf(v), fold = v.summary?.sessions.length ? (x.open ? "▾ " : "▸ ") : "  ";
				const tone = cells.loop === "Failed" ? { fg: C.error } : v.state === "fresh" ? {} : { fg: C.warn };
				t = row(`${fit(`${fold}${v.settings.name}`, nw, true)}${cols.map(([c, , w]) => ` ${numeric(c) ? right(cells[c], w) : fit(cells[c], w, true)}`).join("")}`, mark, tone);
			}
			sc.add(t);
			if (i === at) chosen = t;
		}
		const rails = box({ flexDirection: wide ? "column" : "row", flexShrink: 0, ...(wide ? { width: 40, border: ["left"] } : { height: 9, border: ["top"] }), borderColor: C.border });
		split.add(rails);
		const rw = wide ? 39 : Math.floor(inner / 2);
		const needs = needRowsOf(list).map((x) => ({ key: x.key, line: `${x.v.settings.name} · ${x.n.type ? `${x.n.type}: ` : ""}${x.n.issue ? `${x.n.issue} ` : ""}${x.n.title}` }));
		const acts = activityRows(list).map((x) => ({ key: x.key, line: `${x.a.at === null ? "  " : short(now, x.a.at)} ${x.v.settings.name} · ${x.a.event}${x.a.detail ? `: ${x.a.detail}` : ""}`,
			...(x.a.tone === "error" ? { tone: C.error } : x.a.tone === "warning" ? { tone: C.warn } : {}) }));
		const n = rail(page, rails, "needs", "Needs you", needs, "Nothing needs you.", rw, width, {});
		const a = rail(page, rails, "activity", "Activity", acts, "No activity yet.", rw, width, wide ? { border: ["top"], borderColor: C.border } : { border: ["left"], borderColor: C.border });
		return () => { if (chosen) sc.scrollChildIntoView(chosen); n(); a(); };
	}

	// The open dialog, over the page, as sheetOf lays it out: its lines (scrolled), then its choices (the selected one
	// marked; a disabled one muted, with why) or its input (and Find's results), then the keys.
	const sheet = (d: DashDialog) => sheetOf(d, d.kind === "input" && d.purpose === "find" ? found(views(), d.text).slice(0, 12).map(({ f }) => `${f.label} · ${f.detail}`) : [], r.width, r.height);
	function dashDialogBox(d: DashDialog): BoxRenderable {
		const s = sheet(d);
		const sheetBox = box({ position: "absolute", left: Math.floor((r.width - s.w) / 2), top: Math.max(1, Math.floor((r.height - s.h) / 2)), width: s.w, height: s.h, border: true, borderColor: C.accent,
			backgroundColor: "#1c1c1c", flexDirection: "column", paddingX: 1, title: ` ${fit(d.title, s.w - 6)} ` });
		for (const l of s.body) sheetBox.add(text(l, { fg: C.muted }));
		s.controls.forEach((rows, i) => {
			const pick = d.kind !== "input", on = pick ? i === d.at : i > 0 && i - 1 === d.at && d.purpose === "find";
			const style = pick ? { ...(d.kind === "choices" && d.choices[i]?.enabled === false ? { fg: C.muted } : {}), ...(on ? { bg: C.sel } : {}) } : i === 0 ? { bg: C.selDim } : on ? { bg: C.sel } : {};
			rows.forEach((l, j) => sheetBox.add(text(pick || i > 0 ? `${on && j === 0 ? "▌" : " "}${l}` : l, style)));
		});
		sheetBox.add(text(fit(s.hint, s.iw), { fg: C.muted }));
		return sheetBox;
	}

	// One issue as a list row in w cells: indent, fold glyph, title, then its state and priority in fixed columns.
	function issueText(iv: ShellIssues, l: Extract<Line, { kind: "issue" }>, w: number, page: ProjectPage): string {
		const x = iv.rows[l.at - 1];
		if (!x) return fit(`↗ ${l.key}`, w, true); // another project's prerequisite on the Graph
		const glyph = l.parent ? (page.browse.opts.layout === "graph" ? "◫ " : l.folded ? "▸ " : "▾ ") : "  ";
		const link = page.linking === l.key ? "⛓ " : "";
		const state = stateLabel(x), sw = Math.min(16, Math.max(8, Math.floor(w / 4))), pw = 3;
		const tw = w - sw - pw - 2, count = l.parent && x.children ? ` ${x.children}` : ""; // a parent's closed/total stays whole after its cut title
		const head = `${"  ".repeat(Math.min(l.depth, 6))}${glyph}${link}`;
		return `${fit(`${head}${fit(x.title, Math.max(1, tw - Bun.stringWidth(head) - count.length))}${count}`, tw, true)} ${right(state, sw)} ${fit(x.priority === "P0" ? "!!" : x.priority ?? "", pw, true)}`;
	}
	function lineText(iv: ShellIssues, l: Line, w: number, page: ProjectPage): string {
		if (l.kind === "issue") return issueText(iv, l, w, page);
		if (l.kind === "closed") return fit(`${"  ".repeat(l.depth)}${l.shown ? "− Hide" : "+ Show"} ${l.count} closed`, w, true);
		if (l.kind === "edge") return fit(`${"  ".repeat(l.depth)}${l.direct ? "└──▶" : "└╌╌▶"} ${l.to}${l.direct ? "" : " (through a child)"}`, w, true);
		return fit(`${l.label}${l.count ? ` · ${l.count}` : ""}`, w, true);
	}

	function listRegion(page: ProjectPage, iv: ShellIssues, parent: BoxRenderable, lw: number, width: Width): () => void {
		const m = listModel(page, iv, width), keys = modelKeys(m), at = selected(page, "issues", keys), sel = keys[at] ?? null;
		const b = page.browse, label = LAYOUTS.find((l) => l.id === b.opts.layout)?.label ?? "";
		const path = b.opts.layout === "graph" ? graphLevel(iv, b.gpath).path : [];
		parent.add(title(page, "issues", `${label}${path.length ? ` · ${["Top", ...path.map((p) => p.title)].join(" › ")}` : ""}`, width));
		if (m.kind === "board") {
			const lanesBox = box({ flexDirection: "row", flexGrow: 1 });
			parent.add(lanesBox);
			const cw = Math.max(12, Math.floor((lw - 1) / Math.max(1, m.lanes.length)) - 1);
			let chosen: { sc: ScrollBoxRenderable; t: Renderable } | null = null;
			m.lanes.forEach((lane, li) => {
				const col = box({ flexDirection: "column", width: cw, flexShrink: 0, ...(li ? { border: ["left"], borderColor: C.border } : {}) });
				lanesBox.add(col);
				col.add(text(fit(` ${lane.label} · ${lane.cards.length + lane.folded}`, cw - 1), { fg: C.muted, attributes: 1 }));
				const sc = scroller();
				col.add(sc);
				lane.cards.forEach((k) => {
					const x = rowOf(iv, k), i = keys.indexOf(k), mark = markOf(page, "issues", i, at, width);
					const t = box({ flexDirection: "column", flexShrink: 0, marginBottom: 1, ...(mark === "▌" ? { backgroundColor: C.sel } : mark === "▏" ? { backgroundColor: C.selDim } : {}) });
					const head = box({ flexDirection: "row", flexShrink: 0 });
					head.add(text(mark));
					head.add(wrapped(freeText(x?.title ?? k), { flexShrink: 1 }));
					t.add(head);
					t.add(text(` ${fit(`${x ? stateLabel(x) : ""}${x?.priority ? ` · ${x.priority}` : ""}`, cw - 2)}`, { fg: C.muted }));
					sc.add(t);
					if (i === at) chosen = { sc, t };
				});
				if (lane.folded) sc.add(text(fit(` + ${lane.folded} closed`, cw - 1), { fg: C.muted }));
				else if (!lane.cards.length) sc.add(text(" No issues", { fg: C.muted }));
			});
			return () => { const c: { sc: ScrollBoxRenderable; t: Renderable } | null = chosen; if (c) c.sc.scrollChildIntoView(c.t); };
		}
		const sc = scroller();
		parent.add(sc);
		if (m.kind === "canvas") {
			const out = canvas(m.level, lw - 1, sel, focus(page, width) === "issues" && !page.dialog);
			for (const l of out.lines) sc.add(text(l));
			if (!m.level.cards.length) sc.add(text(" No issues at this level.", { fg: C.muted }));
			return () => {};
		}
		const iw = lw - 2; // the mark, and the scrollbar a long list shows
		let chosen: Renderable | null = null, i = -1;
		if (!m.lines.length) sc.add(text(` ${iv.error ?? (b.q ? `Nothing matches “${b.q}”.` : "No issues.")}`, { fg: C.muted }));
		for (const l of m.lines) {
			if (!("key" in l)) { sc.add(text(` ${lineText(iv, l, iw, page)}`, { fg: C.muted, attributes: 1 })); continue; }
			i++;
			const x = l.kind === "issue" ? iv.rows[l.at - 1] : undefined;
			const t = row(lineText(iv, l, iw, page), markOf(page, "issues", i, at, width), l.kind !== "issue" || x?.closed || l.context ? { fg: C.muted } : {});
			sc.add(t);
			if (i === at) chosen = t;
		}
		return () => { if (chosen) sc.scrollChildIntoView(chosen); };
	}

	// Queue and Needs you: a list of lines, the selectable ones keyed, the rest headings and notes.
	function linesRegion(page: ProjectPage, label: string, list: { key: string | null; text: string; style?: string }[], empty: string, parent: BoxRenderable, lw: number, width: Width): () => void {
		const region = page.dest, keys = list.flatMap((l) => (l.key ? [l.key] : [])), at = selected(page, region, keys);
		parent.add(title(page, region, label, width));
		const sc = scroller();
		parent.add(sc);
		let chosen: Renderable | null = null, i = -1;
		if (!list.length) sc.add(text(` ${empty}`, { fg: C.muted }));
		for (const l of list) {
			if (!l.key) { sc.add(text(` ${fit(l.text, lw - 2)}`, l.style === "head" ? { fg: C.muted, attributes: 1 } : tone(l.style))); continue; }
			i++;
			const t = row(fit(l.text, lw - 2), markOf(page, region, i, at, width), tone(l.style));
			sc.add(t);
			if (i === at) chosen = t;
		}
		return () => { if (chosen) sc.scrollChildIntoView(chosen); };
	}

	// The inspector of the selected issue (Issues, Queue), or on Needs you the selected request whole.
	function inspectorRegion(page: ProjectPage, sh: Shown, parent: BoxRenderable, width: Width): () => void {
		const pageOnly = !beside(page, width), asks = page.dest === "needs", { iv, issue } = sh;
		parent.add(title(page, "detail", `${asks ? "Request" : "Inspector"}${pageOnly ? " · Esc returns to the list" : ""}`, width));
		const det = issue ? got.get(gotKey(page.id, issue))?.detail : null;
		const count = (t: string) => (!det ? "" : t === "comments" ? ` ${det.comments.length}` : t === "history" && det.history ? ` ${det.history.attempts.length}` : "");
		if (!asks) parent.add(text(` ${TABS.map((t) => (t.id === page.tab ? `[${t.label}${count(t.id)}]` : ` ${t.label}${count(t.id)} `)).join(" ")}  ←→`, { fg: C.muted }));
		const d = scroller({ paddingX: 1 });
		viewport = null;
		parent.add(d);
		if (asks ? !sh.need : !iv || !issue) { d.add(text(asks ? "No request selected." : "No issue selected.", { fg: C.muted })); return () => {}; }
		if (!asks && iv && issue) want(page.id, issue, rowOf(iv, issue));
		const bs = asks ? needBlocks(sh.nv, sh.need ?? "", sh.asking, Date.now(), (a) => questionOf(page.id, a)) : inspectorBlocks(page, iv, issue), keys = items(bs), at = selected(page, "detail", keys);
		let chosen: Renderable | null = null, i = -1;
		for (const b of bs) {
			if (b.kind === "markdown") { d.add(new MarkdownRenderable(r, { content: freeText(b.text), syntaxStyle: syntax, fg: C.fg, conceal: true, flexShrink: 0, tableOptions: { style: "grid", wrapMode: "word" } })); continue; }
			if (b.kind === "text") {
				d.add(wrapped(freeText(b.text), { ...tone(b.style), ...(b.style === "title" || b.style === "head" ? { attributes: 1, marginTop: 1 } : {}) }));
				continue;
			}
			i++;
			const mark = markOf(page, "detail", i, at, width);
			const it = box({ flexDirection: "row", flexShrink: 0, marginTop: b.key.startsWith("c:") || b.key.startsWith("attempt:") ? 1 : 0, ...(mark === "▌" ? { backgroundColor: C.sel } : mark === "▏" ? { backgroundColor: C.selDim } : {}) });
			it.add(text(mark));
			it.add(wrapped(freeText(b.text), { flexShrink: 1, ...tone(b.style) }));
			d.add(it);
			if (i === at) chosen = it;
		}
		const key = `${page.id}\t${issue}\t${page.tab}`, prior = keep?.key === key ? keep : null, selKey = keys[at] ?? null;
		const me = { box: d, key, laid: false };
		viewport = me;
		if (!prior) pend = [];
		return () => {
			if (prior) d.scrollTo(prior.top); // the native box bounds it to the content, again once laid out
			if (chosen && prior && prior.sel !== selKey) d.scrollChildIntoView(chosen);
			keep = { key, top: prior?.top ?? 0, sel: selKey };
			d.afterLayout(() => {
				if (viewport !== me) return; // redrawn before its frame: the next box takes the pending keys
				me.laid = true;
				for (const s of pend) scrollBox(d, s);
				pend = [];
				if (keep?.key === key) keep.top = d.scrollTop;
			});
		};
	}

	function projectBody(page: ProjectPage, body: BoxRenderable, inner: number, width: Width) {
		const v = viewOf(page.id), sh = shown(page, width), iv = sh.iv, rows = iv?.rows ?? [];
		const focused = focus(page, width), side = beside(page, width);
		// the loop's word and a start failure as the Dashboard's row says them, so both views agree on every state
		if (v) body.add(text(` ${fit(`${v.settings.name} · ${loopWord(v)} · ${rows.length} issue${rows.length === 1 ? "" : "s"}${iv?.more ? ` (+${iv.more} more)` : ""}`, inner - 1)}`, { attributes: 1 }));
		const failed = v && failureOf(v);
		if (failed) body.add(text(` ${fit(`Failed to start: ${failed}`, inner - 1)}`, { fg: C.error }));
		// the lists (1 2 3), and the slots: Run workers are counted apart from the regular slots (marks: src/tower/overview.ts)
		const counts = { issues: "", queue: iv ? ` ${iv.queue.next.length}` : "", needs: ` ${(v?.decisions?.rows.length ?? v?.needs.length ?? 0) + sh.asking.length}` };
		const tabs = DESTS.map((x, i) => (x.id === page.dest ? `[${i + 1} ${x.label}${counts[x.id]}]` : ` ${i + 1} ${x.label}${counts[x.id]} `)).join(" ");
		const slots = v?.summary?.marks?.text ?? (v ? `No regular slots in use: its loop isn't running${v.settings.slots === null ? "" : ` (${v.settings.slots} when it runs)`}` : "");
		body.add(text(` ${fit(`${tabs}  ·  ${slots}`, inner - 1)}`, { fg: C.muted }));
		if (page.dest === "issues") {
			const b = page.browse.opts, lay = b.layout, groupLabel = lay === "graph" ? "" : ` · Group: ${groupsFor(lay).find((g) => g.id === b.groups[lay])?.label ?? ""} · Sort: ${SORTS.find((s) => s.id === b.sort)?.label ?? ""} · Closed: ${CLOSED.find((c) => c.id === b.closed)?.label ?? ""}`;
			const find = page.find ? `Search: ${page.browse.q}█` : page.browse.q ? `Search: ${page.browse.q}` : "/ search";
			body.add(text(` ${fit(`${LAYOUTS.find((l) => l.id === b.layout)?.label ?? ""}${groupLabel} · ${find}`, inner - 1)}`, { fg: page.find ? C.accent : C.muted }));
		}
		if (v?.settings.restart) body.add(text(` ${fit("Settings changed since its loop started: X restarts it to apply them (, opens its settings).", inner - 1)}`, { fg: C.warn }));
		const note = page.linking ? `Link from ${(iv && rowOf(iv, page.linking))?.title ?? page.linking}: pick the issue it blocks, then Enter (Esc cancels).` : page.notice;
		if (note) body.add(text(` ${fit(note, inner - 1)}`, { fg: C.warn }));
		const split = box({ flexDirection: "row", flexGrow: 1, border: ["top"], borderColor: C.border });
		body.add(split);
		const after: (() => void)[] = [];
		const lw = side ? Math.floor(inner * 0.42) : inner;
		if (side || focused === page.dest) {
			const list = box({ flexDirection: "column", width: lw, flexShrink: 0, ...(side ? { border: ["right"], borderColor: C.border } : {}) });
			split.add(list);
			const w = lw - (side ? 1 : 0);
			if (page.dest === "needs") after.push(linesRegion(page, "Needs you", needLines(sh.nv, sh.asking).map((l) => ({ ...l, ...(l.muted ? { style: "muted" } : {}) })), "Nothing here waits on you.", list, w, width));
			else if (!iv) list.add(text(` ${v?.issues === null ? "Issues not read." : "Reading the issues…"}`, { fg: C.muted }));
			else if (page.dest === "queue") after.push(linesRegion(page, "Queue", sh.q, "", list, w, width));
			else after.push(listRegion(page, iv, list, w, width));
		}
		if (side || focused === "detail") {
			const pane = box({ flexDirection: "column", flexGrow: 1 });
			split.add(pane);
			after.push(inspectorRegion(page, sh, pane, width));
		}
		return () => { for (const f of after) f(); };
	}

	// The Settings page: the restart note while a running loop started with other settings, the filter, then the
	// categories beside the selected one's rows. A row is its label (• when this page's file sets it) and its value: the
	// draft while there is one (marked edited), its field while typed in; the selected row adds its hint, what it falls
	// back to and why it is disabled; a refusal stays under its row.
	function settingsBody(page: SettingsPage, body: BoxRenderable, inner: number, width: Width) {
		const c = cfg.get(page.scope), m = c?.model ?? null, { sections, rows } = settingsShown(page, m);
		const due = page.scope === "global" ? views().filter((v) => v.settings.restart) : [viewOf(page.scope)].filter((v): v is ProjectView => Boolean(v?.settings.restart));
		if (due.length) body.add(text(` ${fit(page.scope === "global" ? `Settings changed since ${due.map((v) => v.settings.name).join(", ")} started: X restarts ${due.length === 1 ? "it" : "them"} to apply them.` : "Settings changed since its loop started: X restarts it to apply them.", inner - 1)}`, { fg: C.warn }));
		if (c?.error) body.add(wrapped(` ${freeText(c.error)}`, { fg: C.error }));
		if (m?.disabled) body.add(wrapped(` ${m.disabled}`, { fg: C.warn }));
		body.add(text(` ${fit(page.find ? `Filter: ${page.filter}█` : page.filter ? `Filter: ${page.filter} · Esc clears` : "/ filter", inner - 1)}`, { fg: page.find ? C.accent : C.muted }));
		if (page.notice) body.add(text(` ${fit(page.notice, inner - 1)}`, { fg: C.warn }));
		const split = box({ flexDirection: "row", flexGrow: 1, border: ["top"], borderColor: C.border });
		body.add(split);
		const cw = Math.min(26, Math.floor(inner * 0.3)), rw = inner - cw - 2;
		const left = box({ flexDirection: "column", width: cw, flexShrink: 0, border: ["right"], borderColor: C.border });
		split.add(left);
		left.add(title(page, "cats", "Categories", width));
		const cs = scroller();
		left.add(cs);
		const ci = selected(page, "cats", sections.map((s) => s.id));
		let chosenCat: Renderable | null = null, chosen: Renderable | null = null;
		if (!sections.length) cs.add(text(` ${!m ? (c?.reading ? "Reading…" : "Not read.") : "Nothing matches."}`, { fg: C.muted }));
		sections.forEach((s, i) => { const t = row(fit(s.title, cw - 3), markOf(page, "cats", i, ci, width)); cs.add(t); if (i === ci) chosenCat = t; });
		const pane = box({ flexDirection: "column", flexGrow: 1 });
		split.add(pane);
		pane.add(title(page, "rows", sections[ci]?.title ?? "Settings", width));
		const rs = scroller();
		pane.add(rs);
		const ri = selected(page, "rows", rows.map((x) => x.id)), lw = Math.min(30, Math.floor(rw * 0.4));
		rows.forEach((x, i) => {
			const it = box({ flexDirection: "column", flexShrink: 0 });
			it.add(row(`${fit(`${x.changed ? "• " : "  "}${x.label}`, lw, true)} ${fit(valueLine(page, x), rw - lw - 3)}`, markOf(page, "rows", i, ri, width), x.disabled ? { fg: C.muted } : {}));
			if (i === ri) {
				const more = [x.hint, x.changed && x.defaultLabel ? `Reset: ${x.defaultLabel}` : "", x.disabled ? `Not now: ${x.disabled}` : ""].filter(Boolean).join(" · ");
				if (more) it.add(wrapped(`    ${more}`, { fg: C.muted }));
			}
			const err = page.errors[x.id];
			if (err) it.add(wrapped(`    ${freeText(err)}`, { fg: C.error }));
			rs.add(it);
			if (i === ri) chosen = it;
		});
		return () => { if (chosenCat) cs.scrollChildIntoView(chosenCat); if (chosen) rs.scrollChildIntoView(chosen); };
	}
	// A Settings row's value as drawn: its draft, or what the file has (a blank text row its placeholder), and its state.
	function valueLine(page: SettingsPage, x: SRow): string {
		const c = x.control, draft = nav.drafts[draftKey(page.scope, x.id)]?.text, cur = draft ?? valueText(c);
		const v = c.k === "text" ? (page.editing === x.id ? `${cur}█` : cur || `(${c.placeholder})`)
			: c.k === "switch" ? `‹ ${cur === "true" ? "On" : "Off"} ›`
			: c.k === "choice" ? `‹ ${c.options.find((o) => o.value === cur)?.label ?? cur} ›`
			: c.k === "number" ? `‹ ${cur}${c.unit ? ` ${c.unit}` : ""} ›`
			: page.confirm === x.id ? `[ ${x.confirm ?? c.label} Enter removes · Esc keeps ]` : `[ ${c.label} ]`;
		const edited = draft !== undefined && draft !== valueText(c) && !x.draft ? " · edited: Enter saves, r reverts" : "";
		return `${v}${edited}${page.busy?.row === x.id ? " · saving…" : ""}`;
	}

	// The open dialog (S04 rule 7): min(64, cols − 4) wide, at most rows − 2 high, centred; the row that opened it stays ▏.
	// A comment's, a reply's and a live answer's draft scrolls in a field of its own that shrinks to fit (as a steer's does),
	// so the question's start, the controls, a refusal and the way to cancel stay on the sheet however long the draft. A
	// fresh edit, size or opening shows the end, where the caret is; PgUp PgDn Home End move it until the next edit.
	function dialogBox(page: ProjectPage): { box: BoxRenderable; after: () => void; drafted: boolean } | null {
		const d = page.dialog;
		if (!d) return null;
		const v = viewOf(page.id), iv = v?.issues ?? null, name = (i: string) => (iv && rowOf(iv, i)?.title) || i;
		const w = Math.min(64, r.width - 4), iw = w - 4, out: Renderable[] = [];
		const button = (label: string, on: boolean, o: Record<string, unknown> = {}) => out.push(text(`${on ? "▌" : " "}[ ${label} ]`, { ...o, ...(on ? { bg: C.sel } : {}) }));
		const add = (s: string, o: Record<string, unknown> = {}) => out.push(wrapped(s, o));
		const field = (label: string, value: string, on: boolean) => out.push(text(`${on ? "▌" : " "}${fit(label, 14, true)} ${fit(value, iw - 16)}`, on ? { bg: C.sel } : {}));
		let head = "", extra = 0, drafted = false, after = () => {}; // extra: rows a wrapped line takes beyond its first
		const draftField = (dk: string, dr: { text: string; rev: number }, on: boolean, hint: string | null) => {
			const f = box({ border: true, borderColor: on ? C.accent : C.border, flexGrow: 1, flexShrink: 1, minHeight: 3, paddingX: 1, ...(hint ? { title: ` ${hint} ` } : {}) });
			const key = `dialog\t${page.id}\t${dk}\t${dr.rev}\t${resized}`, prior = held?.key === key ? held : null;
			// at its end (fresh, or left there) it stays there as the sheet's rows above it change; scrolled up, where it was
			const sc = scroller(!prior || prior.top === Infinity ? { stickyScroll: true, stickyStart: "bottom" } : {});
			sc.add(wrapped(`${freeText(dr.text)}${on ? "█" : ""}`));
			f.add(sc);
			out.push(f);
			drafted = true;
			extra += rowsIn(`${dr.text}█`, iw - 5) + 1; // its border, beyond the one row out counts
			const me = { box: sc, key, laid: false, field: true as const };
			viewport = me;
			if (!prior) pend = [];
			after = () => {
				if (prior) sc.scrollTo(prior.top);
				held = { key, top: prior?.top ?? Infinity }; // a redraw before layout keeps a fresh one at its end too
				sc.afterLayout(() => {
					if (viewport !== me) return;
					me.laid = true;
					if (!prior) sc.scrollTo(Infinity);
					for (const s of pend) scrollBox(sc, s);
					pend = [];
				});
			};
		};
		switch (d.kind) {
			case "view": {
				head = "View options";
				const o = d.draft, lay = o.layout;
				field("Layout", `‹ ${LAYOUTS.find((l) => l.id === o.layout)?.label} ›`, d.field === 0);
				field("Group by", lay === "graph" ? "—" : `‹ ${groupsFor(lay).find((g) => g.id === o.groups[lay])?.label} ›`, d.field === 1);
				field("Sort by", `‹ ${SORTS.find((s) => s.id === o.sort)?.label} ›`, d.field === 2);
				field("Closed issues", `‹ ${CLOSED.find((c) => c.id === o.closed)?.label} ›`, d.field === 3);
				add(o.layout === "graph" ? "Arrows run from prerequisite to dependent: solid between the two issues, dashed through a child. Narrow panes show an outline."
					: o.layout === "board" ? "Columns stack into sections in narrow panes." : "Tree and List sit beside the inspector from 100 columns.", { fg: C.muted, marginTop: 1 });
				add("↑↓ field · ←→ change · Enter apply · Esc cancel", { fg: C.muted, marginTop: 1 });
				break;
			}
			case "comment": {
				const dr = draftOf(nav, page.id, d.issue), target = dr.reply ? got.get(gotKey(page.id, d.issue))?.detail?.comments.find((c) => c.ref === dr.reply) : null;
				head = dr.reply ? `Reply on ${d.issue}` : `Comment on ${d.issue}`;
				add(fit(name(d.issue), iw), { fg: C.muted });
				if (dr.reply) add(`Replying to ${target?.author ?? dr.reply}: ${fit(freeText(target?.body ?? ""), iw * 2)}`, { fg: C.muted });
				draftField(d.issue, dr, d.focus === "text", null);
				out.push(text(`${d.focus === "post" ? "▌[ Post ]" : " [ Post ]"}  ${d.focus === "cancel" ? "▌[ Cancel ]" : " [ Cancel ]"}`, { marginTop: 1 }));
				add("A comment never changes the issue's status or releases a hold.", { fg: C.muted });
				add("Enter new line · Tab buttons · PgUp PgDn scroll · Esc closes and keeps the draft", { fg: C.muted });
				break;
			}
			case "label": {
				head = `Labels of ${d.issue}`;
				const pc = projectCtx(page, widthOf(r.width)).pc, { on, all } = pc.labels(d.issue);
				const shown = all.filter((l) => l.toLowerCase().includes(d.text.trim().toLowerCase()));
				field("Label", `${d.text}█`, false);
				shown.slice(0, 10).forEach((l, i) => out.push(text(`${i === d.pick ? "▌" : " "}${on.includes(l) ? "✓" : " "} ${fit(l, iw - 4)}`, i === d.pick ? { bg: C.sel } : {})));
				if (!shown.length) add(d.text.trim() ? `Enter adds “${d.text.trim()}”.` : "No labels yet: type one.", { fg: C.muted });
				add("Enter adds or removes the picked label · Esc closes", { fg: C.muted, marginTop: 1 });
				break;
			}
			case "link": {
				head = "Add dependency";
				add(`${name(d.blocker)}  blocks  ${name(d.dependent)}`, { attributes: 1 });
				add(`“${name(d.blocker)}” must finish before “${name(d.dependent)}” can start.`, { fg: C.muted });
				const why = projectCtx(page, widthOf(r.width)).pc.refusal(d.blocker, d.dependent);
				if (why && !d.error) add(why, { fg: C.warn });
				add("Tab reverses · Enter adds · Esc cancels", { fg: C.muted, marginTop: 1 });
				break;
			}
			case "unlink": {
				head = "Remove dependency";
				d.pairs.forEach(([bl, de], i) => out.push(text(`${i === d.pick ? "▌" : " "}${fit(`${name(bl)} blocks ${name(de)}`, iw - 1)}`, i === d.pick ? { bg: C.sel } : {})));
				add("↑↓ pick · Enter removes that one link · Esc cancels", { fg: C.muted, marginTop: 1 });
				break;
			}
			case "pub": {
				head = `Publication of ${d.issue}`;
				const ed = projectCtx(page, widthOf(r.width)).pc.pub(d.issue, d.draft);
				if ("why" in ed) add(ed.why, { fg: C.warn });
				else {
					ed.fields.forEach((f, i) => {
						const v = d.draft[f.key] ?? f.value;
						const shownV = f.choices.length ? `‹ ${f.choices.find((c) => c.id === v)?.label ?? v} ›` : `${v}${i === d.field ? "█" : ""}`;
						field(f.label, shownV, i === d.field);
					});
					out.push(text(`${d.field === ed.fields.length ? "▌" : " "}[ Save ]`, { marginTop: 1, ...(d.field === ed.fields.length ? { bg: C.sel } : {}) }));
				}
				add("↑↓ field · ←→ change · Enter saves · Esc keeps it as it was", { fg: C.muted, marginTop: 1 });
				break;
			}
			case "run": {
				head = d.epic ? `Start an epic Run of ${d.issue}` : `Start a Run of ${d.issue}`;
				add(fit(name(d.issue), iw), { fg: C.muted });
				add(d.epic ? "Runs the issues under it, up to its workers at once, in none of the loop's regular slots." : "Runs it to the end (build, review, publication by its plan) in none of the loop's regular slots.", { fg: C.muted });
				if (iv?.runs?.owner === "none") add("No loop is running: this starts one with its scheduling off, for Runs alone. Quitting this view doesn't stop it.", { fg: C.warn });
				const fields = [...(d.epic ? ["workers"] : []), "generator", "evaluator", "start"];
				fields.forEach((f, i) => {
					if (f === "workers") field("Workers", `‹ ${d.workers} › of ${d.max}`, i === d.field);
					else if (f === "generator") field("Generator", `‹ ${d.generator ?? "Project routing"} ›`, i === d.field);
					else if (f === "evaluator") field("Evaluator", `‹ ${d.evaluator ?? "Project routing"} ›`, i === d.field);
					else button("Start Run", i === d.field, { marginTop: 1 });
				});
				add("↑↓ field · ←→ change · Enter starts · Esc cancels", { fg: C.muted, marginTop: 1 });
				break;
			}
			case "runctl": {
				const runs = iv?.runs, run = runs?.active.find((x) => x.id === d.run);
				head = d.confirm ? "Stop this Run?" : `Run of ${d.issue}`;
				add(fit(name(d.issue), iw), { fg: C.muted });
				if (run) add(`${run.label}${run.note ? ` · ${run.note}` : ""}`);
				// shown, not decided: the command refuses the revision and owner this was opened on once either moved
				if (run && (run.revision !== d.revision || runs?.owner !== d.owner)) add(runs?.owner !== d.owner ? "The loop running this Run restarted since this opened: what you send now is refused. Esc, then R again." : "This Run changed since this opened: what you send now is refused. Esc, then R again.", { fg: C.warn });
				if (d.confirm) {
					add(`Stop unfinished work in ${name(d.issue)}. ${run?.stop ?? ""}`);
					out.push(text(`${d.field === 0 ? "▌" : " "}[ Stop Run ]  ${d.field === 1 ? "▌" : " "}[ Cancel ]`, { marginTop: 1 }));
				} else {
					[d.paused ? "Resume" : "Pause", ...(d.epic ? ["workers"] : []), "Stop…"].forEach((f, i) => (f === "workers" ? field("Workers", `‹ ${d.workers} › Enter applies`, i === d.field) : button(f, i === d.field)));
				}
				add("↑↓ choose · Enter · Esc closes", { fg: C.muted, marginTop: 1 });
				break;
			}
			case "boost": {
				const b = iv?.boost;
				head = `Add ${d.add} to ${v?.settings.name ?? "this project"}?`;
				add(`${d.add} more could start now: ${d.to - d.add} regular slots busy, ${d.to} with these.`);
				if (!b || b.plan !== d.plan || b.owner !== d.owner) add("The plan changed since this opened: Add sends the one you saw, which the loop refuses. Esc, then b to see the new one.", { fg: C.warn });
				for (const s of b?.starts ?? []) add(`+ ${fit(`${s.title} · ${s.role}`, iw - 2)}`);
				for (const x of b?.waits ?? []) add(`· ${fit(`${x.title}: ${x.text}`, iw * 2)}`, { fg: C.muted });
				field("Slots", `‹ ${d.mode === "batch" ? "This batch" : "Keep slots"} ›`, d.field === 0);
				add(d.mode === "batch" ? "A temporary slot per issue above: each follows its issue to the end, then retires; the regular count stays." : `The loop runs ${d.to} regular slots from now on, and the project keeps that count.`, { fg: C.muted });
				button(`Add ${d.add}`, d.field === 1, { marginTop: 1 });
				add("↑↓ field · ←→ change · Enter adds this plan · Esc cancels", { fg: C.muted, marginTop: 1 });
				break;
			}
			case "answer": {
				const n = needNow(v?.decisions, d.need), item = v?.decisions?.rows.find((x) => x.id === d.need)?.item, dr = draftOf(nav, page.id, needDraft(d.need));
				head = item?.type === "proposal" ? `Proposal on ${d.issue}` : `Reply to ${d.issue}`;
				add(fit(item?.head ?? name(d.issue), iw * 2), { attributes: 1 });
				if (!n) { add("It no longer waits on you here.", { fg: C.warn }); break; }
				const labels: Record<string, string> = { send: n.options.length ? "Send your answer" : "Reply", approve: "Approve", reject: "Reject" };
				controlsOf(n).forEach((c, i) => {
					const on = i === d.focus;
					if (c.startsWith("opt:")) out.push(text(`${on ? "▌" : " "}○ ${fit(n.options[Number(c.slice(4))] ?? "", iw - 4)}`, on ? { bg: C.sel } : {}));
					else if (c !== "text") button(`${labels[c] ?? c}${c === "approve" && n.off ? ` (${n.off})` : ""}`, on);
					else draftField(needDraft(d.need), dr, on, n.options.length ? "Something else: your own answer" : n.buttons.includes("send") ? "Your reply" : "Reason for rejecting");
				});
				if (n.digest) add(`Approve applies patch ${n.digest.slice(0, 12)}, the one shown.`, { fg: C.muted });
				add("Tab or ↑↓ moves · Enter in the field is a new line · PgUp PgDn scroll · Esc closes and keeps the draft", { fg: C.muted, marginTop: 1 });
				break;
			}
			case "live": {
				const l = liveNow(v?.asking, d.need), dr = draftOf(nav, page.id, liveDraft(d)), earlier = d.earlier ? nav.drafts[d.earlier] ?? null : null;
				head = `Answer ${d.issue}'s agent`;
				add(fit(name(d.issue), iw), { fg: C.muted });
				const goes = "It goes to this very question, never to one asked since, and interrupts nothing.", hint = "Tab moves · Enter in the field is a new line · PgUp PgDn scroll · Esc closes and keeps the draft";
				const unbound = !!l && l.ask === d.ask && !l.generation;
				if (!l) add("Its agent no longer asks anything.", { fg: C.warn });
				else if (l.ask !== d.ask || l.generation !== d.generation) add("Its agent asks something else now: Enter reads it again before anything is sent.", { fg: C.warn });
				else {
					// the question above the field, as much as fits beside the rows below it (each counted by cell width, the
					// field at its least) and a line saying what is left; the request pane beside Needs you scrolls through all of it
					const q = questionLines(questionOf(page.id, l), l.run);
					const below = 2 + 1 + 3 + 2 + (earlier ? 2 : 0) + (unbound ? rowsIn(UNBOUND_ANSWER, iw) : 0) + rowsIn(goes, iw) + rowsIn(hint, iw)
						+ (d.busy !== null ? 2 : 0) + (d.error ? rowsIn(d.error, iw) + 1 : 0) + 2; // border, issue, field, Send, …, the more-lines note
					let room = Math.max(1, r.height - 2 - below);
					for (const [n, x] of q.entries()) {
						const rows = rowsIn(x.text, iw);
						if (rows > room) { add(`… ${q.length - n} more line${q.length - n === 1 ? "" : "s"} of its question: Esc, then read it whole in the request pane.`, { fg: C.muted }); break; }
						room -= rows;
						extra += rows - 1;
						add(freeText(x.text), x.style === "head" ? { attributes: 1 } : tone(x.style));
					}
				}
				draftField(liveDraft(d), dr, d.focus === 0, "Your answer");
				button("Send", d.focus === 1, { marginTop: 1 });
				if (earlier) {
					button("Use your earlier answer", d.focus === 2);
					add(`Kept from a question it asked before: ${fit(oneLine(earlier.text), iw - 40)}`, { fg: C.muted });
				}
				if (unbound) add(UNBOUND_ANSWER, { fg: C.warn });
				add(goes, { fg: C.muted });
				add(hint, { fg: C.muted });
				break;
			}
		}
		if (d.busy !== null) add("Working…", { fg: C.accent, marginTop: 1 });
		if (d.error) add(d.error, { fg: C.warn, marginTop: 1 });
		const h = Math.min(out.length + extra + 6, r.height - 2);
		// at most rows − 2 high: past that the draft's field (the one row that shrinks) scrolls rather than push the rows below it off
		const sheet = box({ position: "absolute", left: Math.floor((r.width - w) / 2), top: Math.max(1, Math.floor((r.height - h) / 2)), width: w, maxHeight: r.height - 2,
			border: true, borderColor: C.accent, backgroundColor: "#1c1c1c", flexDirection: "column", paddingX: 1, title: ` ${head} ` });
		for (const x of out) sheet.add(x);
		return { box: sheet, after, drafted };
	}

	// The session overlay (state.ts Overlay), nearly the whole screen: details or the transcript scroll (the viewport the
	// scroll keys move; the transcript keeps to its end while follows), a steer's field or a permission's choices. A steer's
	// draft and a permission's request scroll in a box of their own above their controls, which never leave the screen:
	// however long the text, what Enter would send and how to cancel stay in view.
	function sessionBox(o: Overlay): { box: BoxRenderable; after: () => void } {
		readAgent(o);
		if (o.mode === "transcript") transcriptOf(o).open();
		const w = Math.min(100, r.width - 4), iw = w - 4, g = agents.get(sessionKey(o)), a = g?.info ?? null;
		const head = { details: "Session", transcript: "Transcript", steer: "Steer", permit: "Permit or deny" }[o.mode];
		const sheet = box({ position: "absolute", left: Math.floor((r.width - w) / 2), top: 1, width: w, height: r.height - (notice ? 3 : 2), border: true, borderColor: C.accent,
			backgroundColor: "#1c1c1c", flexDirection: "column", paddingX: 1, title: ` ${fit(`${head} · ${o.issue} · ${o.attempt}`, w - 6)} ` });
		const add = (s: string, x: Record<string, unknown> = {}) => sheet.add(wrapped(freeText(s), x));
		let after = () => {};
		// sc becomes the viewport, its offset kept across redraws under key; end(): put it at its end once laid out
		const hold = (sc: ScrollBoxRenderable, key: string, end: () => boolean) => {
			const prior = keep?.key === key ? keep : null, me = { box: sc, key, laid: false };
			viewport = me;
			if (!prior) pend = [];
			after = () => {
				if (prior) sc.scrollTo(prior.top);
				keep = { key, top: prior?.top ?? (end() ? Infinity : 0), sel: null }; // a redraw before layout keeps it at the end too
				sc.afterLayout(() => {
					if (viewport !== me) return;
					me.laid = true;
					for (const s of pend) scrollBox(sc, s);
					pend = [];
					if (end()) sc.scrollTo(Infinity);
					if (keep?.key === key) keep.top = sc.scrollTop;
				});
			};
		};
		if (o.mode === "details" || o.mode === "transcript") {
			const sc = scroller();
			const put = (s: string, x: Record<string, unknown> = {}) => sc.add(wrapped(freeText(s), x));
			if (o.mode === "details") {
				if (!a) put(g?.error ?? "Reading…", g?.error ? { fg: C.warn } : { fg: C.muted });
				else {
					if (g?.error) put(`The last read failed (${g.error}); showing the one before.`, { fg: C.warn });
					for (const l of detailLines(a, g?.history ?? null)) put(l.text, l.style === "head" ? { attributes: 1, marginTop: 1 } : tone(l.style));
				}
			} else {
				const t = transcripts.get(sessionKey(o))?.state;
				if (!t?.lines.length) put(t?.error ?? (t?.done ? "Nothing in its transcript yet." : "Reading…"), t?.error ? { fg: C.warn } : { fg: C.muted });
				for (const l of t?.lines ?? []) put(l);
				if (t?.lines.length && t.error) put(t.error, { fg: C.warn });
			}
			sheet.add(sc);
			if (o.mode === "transcript") {
				const t = transcripts.get(sessionKey(o))?.state;
				add(a?.run === "done" ? (t?.done ? "Ended: read to its end." : "Ended: reading to its end…") : follows ? "Following: new lines appear at the end." : "Scrolled up: End follows the end again.", { fg: C.muted });
			}
			hold(sc, `session\t${sessionKey(o)}\t${o.mode}`, () => o.mode === "transcript" && follows);
		} else if (o.mode === "steer") {
			const dr = draftOf(nav, o.project, steerDraft(o.attempt));
			add(`A message to ${o.issue}'s agent, for the run of its omp shown (generation ${o.generation}): a relaunched omp refuses it and nothing is sent. It isn't an answer: a question is answered from Needs you.`, { fg: C.muted });
			if (a && !a.actions.steer.command) add(`Steer is unavailable now: ${a.actions.steer.why ?? ""}`, { fg: C.warn });
			const field = box({ border: true, borderColor: o.focus === "text" ? C.accent : C.border, flexGrow: 1, flexShrink: 1, minHeight: 4, paddingX: 1, marginTop: 1 });
			const sc = scroller();
			sc.add(wrapped(`${freeText(dr.text)}${o.focus === "text" ? "█" : ""}`));
			field.add(sc);
			sheet.add(field);
			// a fresh edit or size shows the end, where the caret is; PgUp PgDn Home End move it until the next edit
			const key = `session\t${sessionKey(o)}\tsteer\t${dr.rev}\t${resized}`, fresh = keep?.key !== key;
			hold(sc, key, () => fresh);
			sheet.add(text(`${o.focus === "send" ? "▌[ Send ]" : " [ Send ]"}  ${o.focus === "cancel" ? "▌[ Cancel ]" : " [ Cancel ]"}`, { marginTop: 1 }));
		} else {
			const sc = scroller({ flexShrink: 1, minHeight: 2 });
			sc.add(wrapped(freeText(`Request ${o.request}${o.title ? `: ${o.title}` : ""}`), { attributes: 1 }));
			sc.add(wrapped(`Decided for generation ${o.generation} of its omp: a relaunch, or this request decided or gone since, is refused and nothing is sent.`, { fg: C.muted }));
			sheet.add(sc);
			hold(sc, `session\t${sessionKey(o)}\tpermit\t${o.request}`, () => false);
			if (a?.requests && !a.requests.some((x) => x.id === o.request)) add("This request isn't pending now: Esc, then p again.", { fg: C.warn });
			[...o.choices.map((c) => CHOICE_LABEL[c]), "Cancel"].forEach((label, i) => sheet.add(text(`${i === o.pick ? "▌" : " "}[ ${label} ]`, { marginTop: i ? 0 : 1, ...(i === o.pick ? { bg: C.sel } : {}) })));
		}
		if (o.busy !== null) add("Working…", { fg: C.accent, marginTop: 1 });
		if (o.note) add(o.note, { fg: C.ok });
		if (o.error) add(o.error, { fg: C.warn });
		const hint = o.mode === "details" ? "t transcript · s steer · p permit or deny · o reveal · w next waiting · ↑↓ scroll · Esc closes"
			: o.mode === "transcript" ? "↑↓ PgUp PgDn Home scroll · End follows · Esc details"
			: o.mode === "steer" ? "Enter new line · Tab buttons · PgUp PgDn scroll · Esc keeps the draft" : "↑↓ choose · Enter sends the chosen · PgUp PgDn scroll · Esc details";
		sheet.add(text(fit(hint, iw), { fg: C.muted }));
		return { box: sheet, after };
	}

	function footer(page: Page, width: Width): string {
		if (nav.session) return "Esc closes the session · w next waiting agent";
		if (page.kind === "dashboard") return `${feeds.get("dashboard")?.down ? "Offline: r reconnects now · " : ""}↑↓ move · Tab region · Enter open · i session · w waiting agent · a actions · A all loops · Space fold · s sort · / find · n add · , settings · ? keys · q quit`;
		const back = nav.pages.length > 1 ? " · Esc back" : "";
		if (page.kind === "settings") return page.find ? "type to filter · Enter rows · Esc clears" : page.editing ? "type · Enter saves · Esc leaves the field, keeping the draft"
			: `↑↓ move · Tab region · Enter edit, save or run · Space ←→ change · s save · r revert · x reset · / filter · X restart${back} · ? keys`;
		if (page.dialog) return "Esc closes the dialog";
		if (page.find) return "type to search · Enter list · Esc clear";
		const f = focus(page, width);
		if (f === "detail") return page.dest === "needs" ? `↑↓ scroll · a or Enter answers · u unblock · P plan${beside(page, width) ? " · Tab region" : " · Esc list"} · 1 2 3 lists · ? keys`
			: `↑↓ items · ←→ tabs · i session · R Run · c comment · r reply · l labels · p publication${beside(page, width) ? "" : " · Esc list"} · ? keys`;
		const tabs = `1 2 3 lists${beside(page, width) ? " · Tab region" : ""} · , settings${back} · ? keys · q quit`;
		if (page.dest === "queue") return `↑↓ move · Enter inspect · R Run · b boost · ${tabs}`;
		if (page.dest === "needs") return `↑↓ move · a answer · u unblock · U all · P plan · Enter details · ${tabs}`;
		const layout = page.browse.opts.layout;
		const own = layout === "graph" ? "→ into · ← up · L link · d unlink" : layout === "tree" ? "←→ fold" : layout === "board" && width !== "narrow" ? "←→ lanes" : "";
		return `↑↓ move · Enter inspect · i session · R Run · ${own ? `${own} · ` : ""}/ search · v view · ${tabs}`;
	}

	function draw() {
		if (handed) return; // the terminal is a guided command's
		if (viewport?.laid) {
			if (viewport.field) held = { key: viewport.key, top: viewport.box.scrollTop + viewport.box.viewport.height >= viewport.box.scrollHeight ? Infinity : viewport.box.scrollTop };
			else keep = { key: viewport.key, top: viewport.box.scrollTop, sel: keep?.key === viewport.key ? keep.sel : null };
		}
		viewport = null;
		for (const c of r.root.getChildren()) { r.root.remove(c); c.destroyRecursively(); }
		if (!fits(r.width, r.height)) {
			r.root.add(wrapped(`Roundhouse needs at least ${FLOOR.cols}×${FLOOR.rows} (now ${r.width}×${r.height}).`, { fg: C.warn }));
			return;
		}
		const width = widthOf(r.width), page = top(nav), inner = r.width - 2;
		const root = box({ flexDirection: "column", width: "100%", height: "100%" });
		const name = page.kind === "dashboard" ? "Dashboard" : page.kind === "settings" ? `Settings · ${page.scope === "global" ? "Global" : viewOf(page.scope)?.settings.name ?? page.scope.slice(0, 8)}` : `Project · ${viewOf(page.id)?.settings.name ?? page.id.slice(0, 8)}`;
		root.add(text(` ${fit(`Roundhouse · ${name}`, r.width - 12, true)}${right(`${r.width}×${r.height}`, 10)}`, { attributes: 1 }));
		for (const b of banners(page)) root.add(text(` ${fit(b, r.width - 2)}`, { fg: C.warn }));
		const body = box({ flexDirection: "column", flexGrow: 1, border: true, borderColor: C.border });
		root.add(body);
		if (page.kind === "dashboard") {
			const update = updateLine(views());
			if (update) root.add(text(` ${fit(update, r.width - 2)}`, { fg: C.warn }));
			root.add(text(` ${fit(footerOf(views()), r.width - 2)}`));
		}
		if (notice) root.add(text(` ${fit(notice, r.width - 2)}`, { fg: C.accent }));
		root.add(text(` ${fit(footer(page, width), r.width - 2)}`, { fg: C.muted }));
		const after = page.kind === "dashboard" ? dashboardBody(page, body, inner, width) : page.kind === "settings" ? settingsBody(page, body, inner, width) : projectBody(page, body, inner, width);
		const ov = nav.session ? sessionBox(nav.session) : null;
		const pd = !ov && !nav.dialog && page.kind === "project" ? dialogBox(page) : null;
		const dlg = ov ? ov.box : nav.dialog ? dashDialogBox(nav.dialog) : pd?.box ?? null;
		if (dlg) root.add(dlg);
		if (nav.help) {
			const w = Math.min(76, r.width - 4), h = Math.min(KEYS.length + 4, r.height - 2);
			const sheet = box({ position: "absolute", left: Math.floor((r.width - w) / 2), top: Math.floor((r.height - h) / 2), width: w, height: h, border: true, borderColor: C.accent, backgroundColor: "#1c1c1c", flexDirection: "column", paddingX: 1, title: " Keys " });
			for (const [k, what] of KEYS) sheet.add(text(`${fit(k ?? "", 11, true)} ${fit(what ?? "", w - 16)}`));
			sheet.add(text("? or Esc closes this", { fg: C.muted, marginTop: 1 }));
			root.add(sheet);
		}
		r.root.add(root);
		after();
		ov?.after();
		pd?.after();
		if (!pd?.drafted) held = null; // its dialog closed: opened again, a draft shows its end
	}

	// Below the floor only the notice is drawn, so no key or paste may reach `press`: an invisible Enter would run an
	// edit. Quit stays (Ctrl+C; q too unless it would be typed into a hidden field: state.ts mayQuit) and resize redraws; the
	// nav, so a draft and its focus, is untouched and shows again at the floor.
	const hidden = () => !fits(r.width, r.height);
	r.keyInput.on("keypress", (k: KeyEvent) => guard(() => {
		if (hidden()) { if (mayQuit(nav, k)) quit(0); return; }
		for (const f of feeds.values()) f.generation = false; // the restart note is seen once something is pressed
		const out = press(nav, k, ctx(widthOf(r.width)));
		if (out.quit) { quit(0); return; }
		const s = out.scroll;
		if (s && viewport) {
			if (viewport.laid) scrollBox(viewport.box, s);
			else pend.push(s);
		}
		// the transcript follows its end until scrolled up, and again from End
		if (s && out.nav.session?.mode === "transcript") follows = s === "end" || (s !== "start" && ("lines" in s ? s.lines > 0 : s.pages > 0) && follows);
		if (out.nav.dialog !== nav.dialog || out.nav.pages.length !== nav.pages.length || out.nav.help !== nav.help || !out.nav.session !== !nav.session) moved++;
		nav = out.nav;
		if (out.effect) run(out.effect);
		if (out.notice) notice = out.notice;
		if (out.op) send(out.op);
		if (out.reconnect) {
			const down = [...feeds.values()].filter((f) => f.down);
			for (const f of down) f.retry();
			notice = down.length ? "Reconnecting now…" : "The daemon answers: nothing to reconnect.";
		}
		sync();
		draw();
	})());
	// A paste is one edit: a field that takes free text keeps its line breaks, a single-line one makes them spaces (state.ts).
	r.keyInput.on("paste", (e: { bytes: Uint8Array }) => guard(() => {
		if (hidden()) return;
		const out = press(nav, { name: "paste", sequence: new TextDecoder().decode(e.bytes) }, ctx(widthOf(r.width)));
		nav = out.nav;
		draw();
	})());
	r.on("resize", () => { resized++; redraw(); });
	for (const ev of ["uncaughtException", "unhandledRejection"] as const) process.on(ev, (e: unknown) => quit(1, `roundhouse: ${e instanceof Error ? e.stack ?? e.message : String(e)}`));
	// the Settings page shown reads again on a timer, so what another client or a shell changed shows here too
	const poll = setInterval(guard(() => { const p = top(nav); if (p.kind === "settings") readSettings(p.scope); }), POLL);
	sync();
	redraw();
	return { done, quit, redraw, handed: () => handed };
}
