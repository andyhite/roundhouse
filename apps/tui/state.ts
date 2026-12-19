// What the terminal views remember between frames, apart from the tree OpenTUI draws: the pages open (Dashboard, then a
// Project opened from it; or a Project alone, launched directly), and on each page its focused region and the selected
// row of every region (the Dashboard's sort and folded projects too), plus the one Dashboard dialog open, if any. A
// selection is kept by key (a project's id, an issue's id), so a list that changes under it keeps the same row, and by
// place, so a row that disappears hands the selection to its neighbour. Back pops a page and the page under it comes
// back as it was left: the focus history is the page stack. A resize keeps all of it; only which regions the width
// shows changes. Pure: the app (./app.ts) feeds it keys and the current rows' keys, and sends the loop action a
// Dashboard key asks for (./actions.ts).
// A Project page also keeps its browser (./browser.ts: layout, View options, search, folds, Graph level), which list it
// shows (dest: Issues, Queue or Needs you, keys 1 2 3), the inspector's tab and opened items, the one dialog open over it,
// and a Graph link being chosen. Edits are never made here: a key that submits returns an effect for the app to run
// (`roundhouse issue …`, a Run's start or control, a boost, a reply or a proposal's decision: ./ops.ts), and its answer
// comes back through settled(). A dialog keeps the token it was opened on (a Run's revision and the loop's owner, the
// boost's plan, a request's hold and digest, a live question's ask id) and its effect carries it, so the command refuses what changed since.
// u, U and P on Needs you hand the terminal to a guided omp (Unblock with agent, Walk me through all, Plan with agent):
// a foreground effect the app runs with its renderer suspended, leaving this state as it was.
// Drafts (a comment and the comment it replies to; an answer to a request; a live question's answer, per ask and omp run)
// are kept per project and issue or request on the Nav, across selection changes, pages, dialogs closed and refusals, until a post of that very revision succeeds.
// Each submission has its own number: its answer acts only on the dialog still waiting on that number, never on one
// opened since.
// The session overlay (nav.session) sits over either page: one agent session of a project, opened with i on a session
// (a Dashboard session row, a Project's issue with a running session, a History attempt) or with w on the next one
// waiting on you. It shows the session's details, its transcript, and its own actions, each offered only when `agent
// show` gives a command for it (./agents.ts): a steer (its draft kept per attempt until a post of that revision
// succeeds) bound to the generation shown, a permission bound to the exact request and generation shown, a reveal. Its
// edits settle through settledAgent like a dialog's; none is a Kata answer.
// A Project pushed from the Dashboard (a row's Enter, a Find result) carries its goal: the issue, the request waiting on
// you or the session the row names. Until the project's view is read nothing is selected (never a neighbour standing in
// for it); then arrive() selects it, opens a session's overlay, or, when it can't be reached, opens as far as it can (a
// request answered falls back to its issue) and says why on the page's notice line.
// A Settings page (`,` from the Dashboard: Global; from a Project: its own) keeps its category and row selected, its
// filter, the text row being typed in and each row's last refusal; its drafts are Nav's, keyed by scope and row, and its
// writes are effects (SettingEdit) answered through settledSetting(). X on it or on a Project opens the Restart confirmation.
import { browse0, groupsFor, LAYOUTS, SORTS, CLOSED, type Browse, type ViewOpts } from "./browser.ts";
import { SORTS as COLUMNS, FIELDS, HOSTS, addDialog, editsOf, findDialog, scrolled, settingsFlags, type Dialog as DashDialog, type Op, type Sheet, type Sort } from "./dashboard.ts";
import { TABS, type PubField, type Tab } from "./inspector.ts";
import { oneLine } from "./text.ts";
import { argvOf, idOf, shown as shownSections, valueText, type Model, type Part, type Row as SRow, type Section as SSection } from "./settings.ts";
import type { RunOp } from "./ops.ts";
import type { ApprovalScope } from "../../src/integrations/omp-rpc.ts";
import { permitChoices, type AgentInfo, type SessionRef } from "./agents.ts";

export type Region = "projects" | "needs" | "activity" | "issues" | "queue" | "detail" | "cats" | "rows";
export type Dest = "issues" | "queue" | "needs"; // a Project page's lists, each its own region
export const DESTS: { id: Dest; label: string }[] = [{ id: "issues", label: "Issues" }, { id: "queue", label: "Queue" }, { id: "needs", label: "Needs you" }];
export interface Pick { key: string; at: number }
interface Common { region: Region; sel: Partial<Record<Region, Pick>> }
// A dialog over a Project page. busy: the number of its running edit (keys wait); error: why the last one was refused (kept draft).
export type Dialog = { busy: number | null; error: string | null } & (
	| { kind: "view"; draft: ViewOpts; field: number }
	| { kind: "comment"; issue: string; focus: "text" | "post" | "cancel" }
	| { kind: "label"; issue: string; text: string; pick: number }
	| { kind: "link"; blocker: string; dependent: string }
	| { kind: "unlink"; pairs: [string, string][]; pick: number }
	| { kind: "pub"; issue: string; rev: string; draft: Record<string, string>; field: number }
	// Start a Run: models are the choices beside the project's routing (null), max an epic's workers
	| { kind: "run"; issue: string; epic: boolean; max: number; workers: number; models: string[]; generator: string | null; evaluator: string | null; owner: string | null; field: number }
	// a Run's controls, on the revision and loop owner shown; confirm: Stop asks first
	| { kind: "runctl"; run: string; issue: string; revision: number; owner: string; epic: boolean; paused: boolean; workers: number; field: number; confirm: boolean }
	| { kind: "boost"; plan: string; expect: string; owner: string; add: number; to: number; mode: "batch" | "keep"; field: number }
	// a request waiting on you (its Needs you row id), on the question, hold and patch shown; focus: its control (controlsOf)
	| { kind: "answer"; need: string; issue: string; asks: string | null; hold: string | null; digest: string | null; focus: number }
	// a live agent question (its row `live <run>`), on the ask id and omp run shown; focus: the field (0), Send (1) or Use your
	// earlier answer (2); earlier: the drafts key of an answer typed to another ask of this session, kept apart, offered to reuse
	| { kind: "live"; need: string; run: string; ask: string; generation: string | null; issue: string; earlier: string | null; focus: number });
// goal: what the page was opened to show, until its view is read (arrive)
export interface ProjectPage extends Common {
	kind: "project"; id: string; inspector: boolean; dest: Dest; goal: Goal | null;
	browse: Browse; find: boolean; tab: Tab; expanded: string[]; linking: string | null; dialog: Dialog | null; notice: string | null;
}
// What a Dashboard row or Find result opens in its Project: an issue; a request waiting on you (need: its Needs you row's
// id; null: whichever of the issue's waits); a session's issue with the session's details over it.
export type Goal = { kind: "issue"; issue: string } | { kind: "need"; need: string | null; issue: string | null } | { kind: "session"; issue: string; attempt: string };
export interface Open { id: string; goal: Goal | null }
export type DashboardPage = Common & { kind: "dashboard"; sort: Sort; folded: string[] };
// The Settings page (./settings.ts): scope "global" (the user config) or a project's id. Its regions are the categories
// (the view's sections) and the selected one's rows; filter narrows both. editing: the text row taking keys; confirm: the
// row a second press acts on (Remove task), confirmRev the rev it showed at the first; busy: the row whose write runs
// and its submission's number; errors: each row's last refusal, shown under it (its draft kept, in Nav.drafts under
// draftKey(scope, row id)).
export interface SettingsPage extends Common {
	kind: "settings"; scope: string; filter: string; find: boolean; editing: string | null; confirm: string | null; confirmRev: string | null;
	busy: { row: string; sent: number } | null; errors: Record<string, string>; notice: string | null;
}
export type Page = DashboardPage | ProjectPage | SettingsPage;
// rev is the draft's last change, stamped from seq so it never repeats, even after a cleared draft starts over: a
// post's answer clears only the revision it sent, never text typed since. base (a Settings draft's): the rev its row
// showed when it was first edited, what its write is bound to (null: the row wasn't read yet).
export interface Draft { text: string; reply: string | null; rev: number; base?: string | null }
// dialog: the Dashboard's one dialog (./dashboard.ts: a project's actions, All loops, Add, Set up, Find)
// seq: the last number handed to a submission or a draft change. pages never empty.
// session: the session overlay (see above), over whichever page is on top
export interface Nav { pages: Page[]; help: boolean; drafts: Record<string, Draft>; dialog: DashDialog | null; seq: number; session: Overlay | null }
// The session overlay. busy: its running edit's number; error: why the last was refused (the draft kept); note: what
// the last one did. A steer keeps the generation it was opened on, a permission the request and generation shown.
// pick: the permission's row chosen (an index into choices, choices.length its Cancel), null until one is: Enter sends
// nothing before a deliberate choice, so a request too long to read at once never sends a scope by default.
export type Overlay = SessionRef & { busy: number | null; error: string | null; note: string | null } & (
	| { mode: "details" }
	| { mode: "transcript" }
	| { mode: "steer"; generation: string; focus: "text" | "send" | "cancel" }
	| { mode: "permit"; request: string; title: string | null; generation: string; choices: ApprovalScope[]; pick: number | null });
export const overlay = (s: SessionRef): Overlay => ({ ...s, mode: "details", busy: null, error: null, note: null });

// S04's width classes, recomputed on every resize, and the floor below which no layout is drawn.
export type Width = "wide" | "mid" | "narrow";
export const widthOf = (cols: number): Width => (cols >= 120 ? "wide" : cols >= 100 ? "mid" : "narrow");
export const FLOOR = { cols: 80, rows: 24 };
export const fits = (cols: number, rows: number) => cols >= FLOOR.cols && rows >= FLOOR.rows;
// Below the floor only quit and resize are heard: Ctrl+C quits; q too, unless it would be typed into a hidden field
// (a dialog, a search or filter, a steer's draft, a setting being edited), where quitting would drop what is being written.
export const mayQuit = (nav: Nav, k: { name?: string; ctrl?: boolean; meta?: boolean }) => {
	const p = top(nav);
	return (k.ctrl === true && k.name === "c") || (k.name === "q" && !k.ctrl && !k.meta && !nav.dialog && nav.session?.mode !== "steer"
		&& !(p.kind === "project" && (p.dialog || p.find)) && !(p.kind === "settings" && (p.editing !== null || p.find)));
};

export const dashboard = (): DashboardPage => ({ kind: "dashboard", region: "projects", sel: {}, sort: { col: "order", desc: false }, folded: [] });
// A goal's row is picked by key at no place (-1): a list that lacks it selects nothing rather than its first row.
export const project = (id: string, goal: Goal | null = null): ProjectPage => {
	const dest: Dest = goal?.kind === "need" ? "needs" : "issues", key = !goal ? null : goal.kind === "need" ? goal.need ?? "" : goal.issue;
	return { kind: "project", id, inspector: false, dest, goal, region: dest, sel: key === null ? {} : { [dest]: { key, at: -1 } },
		browse: browse0(), find: false, tab: "issue", expanded: [], linking: null, dialog: null, notice: null };
};
export const settings = (scope: string): SettingsPage => ({ kind: "settings", scope, region: "cats", sel: {}, filter: "", find: false, editing: null, confirm: null, confirmRev: null, busy: null, errors: {}, notice: null });
export const start = (page: Page): Nav => ({ pages: [page], help: false, drafts: {}, dialog: null, seq: 0, session: null });
export const top = (nav: Nav): Page => nav.pages[nav.pages.length - 1];
export const draftKey = (projectId: string, issue: string) => `${projectId}\t${issue}`;
export const draftOf = (nav: Nav, projectId: string, issue: string): Draft => nav.drafts[draftKey(projectId, issue)] ?? { text: "", reply: null, rev: 0 };
export const needDraft = (need: string) => `need:${need}`; // an answer's draft, keyed by its request beside the issues' own
export const steerDraft = (attempt: string) => `steer:${attempt}`; // a steer's draft, keyed by its attempt
// A live question's answer, keyed by the session (run), the ask and the omp run (generation) it was typed to: an answer to
// one ask never becomes the draft of another, nor of the same ask id asked again after a relaunch.
export const liveDraft = (l: { run: string; ask: string; generation: string | null }) => `live:${l.run}\t${l.ask}\t${l.generation ?? ""}`;
// The newest answer kept for another ask of this session (its drafts key), offered for reuse, never as the current draft.
function earlierLive(nav: Nav, project: string, l: { run: string; ask: string; generation: string | null }): string | null {
	const pre = draftKey(project, `live:${l.run}\t`), now = draftKey(project, liveDraft(l));
	let best: string | null = null;
	for (const [k, v] of Object.entries(nav.drafts)) if (k.startsWith(pre) && k !== now && v.text.trim() && (best === null || v.rev > (nav.drafts[best]?.rev ?? 0))) best = k;
	return best;
}
export const UNBOUND_ANSWER = "Its omp hasn't said which run it is (its generation) yet, so an answer can't be bound to this very question: nothing is sent. Try again once the view shows it.";

// The regions a page shows at a width, in Tab order. A Project's Tree and List, its Queue and its Needs you sit beside
// the inspector from 100 columns; narrower, and in Board and Graph (which take the whole width), the list shows alone
// and Enter opens the inspector as a page.
export const beside = (page: ProjectPage, width: Width) => width !== "narrow" && (page.dest !== "issues" || page.browse.opts.layout === "tree" || page.browse.opts.layout === "list");
export function regions(page: Page, width: Width): Region[] {
	if (page.kind === "dashboard") return ["projects", "needs", "activity"];
	if (page.kind === "settings") return ["cats", "rows"];
	return beside(page, width) ? [page.dest, "detail"] : page.inspector ? ["detail"] : [page.dest];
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

// What the R key finds on an issue: its active Run's controls (owner: the loop's run, as --owner takes it), the Run it
// may start (open: an epic's open work, its workers' ceiling; owner: the loop it goes to, null when that loop names no run), or why neither.
export type RunNow = { run: string; epic: boolean; revision: number; owner: string; paused: boolean; workers: number } | { epic: boolean; open: number; models: string[]; owner: string | null } | { why: string };
// A request's answer: its issue, the question, hold and patch it is answered against, a structured question's options
// (their answers), and its buttons in order (the inbox's, src/tower/needs.ts inboxAnswer: reject, approve, send) with
// off: why Approve can't apply (no patch), else null.
export interface NeedNow { issue: string; asks: string | null; hold: string | null; digest: string | null; options: string[]; buttons: ("reject" | "approve" | "send")[]; off: string | null }
// The answer dialog's controls in focus order: a structured question's options, then its own answer and its Send; else
// the reply field, then the buttons.
export const controlsOf = (n: NeedNow): string[] => (n.options.length ? [...n.options.map((_, i) => `opt:${i}`), "text", "send"] : ["text", ...n.buttons]);
// A live question's answer: the ask it goes to and the run of the session's omp it is bound to (roundhouse answer --generation).
export interface LiveNow { run: string; ask: string; generation: string | null; issue: string }
// The guided commands a request offers: Unblock with agent (unblock), Plan with agent (plan), for its issue (null: no
// request stands behind the row); all: Walk me through all N.
export interface Guide { issue: string | null; unblock: boolean; plan: boolean; all: number }
export interface Key { name: string; sequence?: string; shift?: boolean; ctrl?: boolean; meta?: boolean }
// What a Project page's keys need to know of the rows drawn now (the app answers from the views and ./browser.ts).
export interface ProjectCtx {
	issue: () => string | null; // the selected issue (an issue line's or card's key, a Queue entry's or a request's issue), null on a fold or edge line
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
	run: (issue: string) => RunNow;
	boost: () => { plan: string; expect: string; owner: string; add: number; to: number } | null; // the capacity boost on offer
	need: (id: string) => NeedNow | null; // a Needs you row's answer, null for one nothing answers here
	live: (id: string) => LiveNow | null; // a live agent question's row, null for any other
	guide: (id: string) => Guide | null; // a request's guided commands, null for a row with none
}
export interface Ctx {
	width: Width;
	keys: (region: Region) => string[]; // the rows a region shows now, in order
	open: (region: Region, key: string) => Open | null; // the Project a Dashboard row opens, and what in it
	project?: ProjectCtx;
	menu?: (key: string) => DashDialog | null; // the actions of the project a Dashboard row belongs to
	all?: () => DashDialog; // All loops (allDialog over the views now)
	move?: (key: string, delta: number) => Op | string; // reorder a project row: the op, or why not
	finds?: (text: string) => Open[]; // Find's results, in order: what each opens
	sheet?: (d: DashDialog) => Sheet; // how the open Dashboard dialog is laid out on the screen now
	session?: () => SessionRef | { why: string }; // the session i opens here (the selected row's, issue's or attempt's), or why none
	agent?: (project: string, attempt: string) => AgentInfo | null; // its `agent show` as last read, null until read
	settings?: Model | null; // the open Settings page's model, null until read
	restart?: (scope: string) => DashDialog | string; // the Restart confirmation of a project ("global": every one whose settings changed), or why none
}
// An edit the app runs for a Project page (./ops.ts), whose answer it hands back to settled() with its submission's
// number (sent); rev: the draft revision it sends, the only one its success clears.
export type Edit =
	| { kind: "comment"; sent: number; project: string; issue: string; text: string; reply: string | null; rev: number }
	| { kind: "label"; sent: number; project: string; issue: string; op: "add" | "rm"; name: string }
	| { kind: "link"; sent: number; project: string; op: "add" | "rm"; blocker: string; dependent: string }
	| { kind: "pub"; sent: number; project: string; issue: string; rev: string; draft: Record<string, string> }
	| { kind: "runStart"; sent: number; project: string; issue: string; epic: boolean; workers: number; generator: string | null; evaluator: string | null; owner: string | null }
	| { kind: "runCtl"; sent: number; project: string; run: string; issue: string; op: RunOp; revision: number; owner: string; workers: number }
	| { kind: "boost"; sent: number; project: string; mode: "batch" | "keep"; expect: string; plan: string; owner: string; to: number }
	| { kind: "reply"; sent: number; project: string; need: string; issue: string; text: string; hold: string | null; rev: number }
	| { kind: "approve"; sent: number; project: string; need: string; issue: string; digest: string | null; reject: string | null; rev: number }
	| { kind: "answer"; sent: number; project: string; need: string; issue: string; run: string; ask: string; generation: string; text: string; rev: number };
// An edit of the session overlay, settled by settledAgent.
export type AgentEdit =
	| { kind: "steer"; sent: number; project: string; attempt: string; issue: string; generation: string; text: string; rev: number }
	| { kind: "permit"; sent: number; project: string; attempt: string; issue: string; request: string; choice: ApprovalScope; generation: string }
	| { kind: "reveal"; sent: number; project: string; attempt: string; issue: string };
// target: the issue, null for every one waiting on a reply (unblock --all)
export type Foreground = { kind: "foreground"; project: string; command: "unblock" | "plan"; target: string | null };
// nextAgent: go to the next session waiting on you (the app lists them: `agent list --waiting`, ./agents.ts nextWaiting)
export type Effect = Edit | AgentEdit | Foreground | SettingEdit | { kind: "labels"; project: string } | { kind: "nextAgent" };
// A Settings write (./settings.ts SettingsOps.write): project is the page's scope; drafts: the drafts its success clears
// when still at the revision sent; then: the row the page edits next once it succeeded.
export interface SettingEdit { kind: "setting"; sent: number; project: string; row: string; label: string; argv: string[]; timeout: number; drafts: { id: string; rev: number }[]; then: string | null }
// quit: leave the app; scroll: how to move the focused inspector's viewport (the app bounds it); effect: an edit to
// run; op: a loop action to send (./actions.ts); notice: a line to show; reconnect: retry the daemon now (Dashboard r).
export type Scroll = { lines: number } | { pages: number } | "start" | "end";
export interface Outcome { nav: Nav; quit?: true; scroll?: Scroll; effect?: Effect; op?: Op; notice?: string; reconnect?: true }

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
// become spaces: a field is one line); Project settings' fields move with ↑↓ and Tab, its text fields take text, ←→ step
// the slots and host, and Enter (but on Cancel) saves what changed; PgUp PgDn Home End scroll its lines as laid out now;
// Esc closes any.
function inDialog(nav: Nav, d: DashDialog, key: Key, ctx: Ctx): Outcome {
	const set = (x: DashDialog | null): Nav => ({ ...nav, dialog: x });
	if (key.name === "escape") return { nav: set(null) };
	const moved = ctx.sheet ? scrolled(d, key.name, ctx.sheet(d)) : null;
	if (moved) return { nav: set(moved) };
	const step = key.name === "down" || key.name === "tab" ? 1 : key.name === "up" ? -1 : 0;
	if (d.kind === "settings") {
		const n = FIELDS.length, f = FIELDS[d.at], by = key.name === "left" ? -1 : key.name === "right" ? 1 : 0;
		if (step) return { nav: set({ ...d, at: (d.at + step + n) % n }) };
		if (by && f === "slots") return { nav: set({ ...d, draft: { ...d.draft, slots: Math.max(1, Math.min(1000, d.draft.slots + by)) } }) };
		if (by && f === "host") return { nav: set({ ...d, draft: { ...d.draft, host: cycle(HOSTS, d.draft.host, by) } }) };
		if (key.name === "return") {
			if (f === "cancel") return { nav: set(null) };
			const edits = editsOf(d), flags = settingsFlags(edits);
			if (!flags.length) return { nav, notice: "Nothing to save: every setting is as it was." };
			return { nav: set(null), op: { kind: "set", id: d.id, name: d.name, revision: d.revision, flags, edits } };
		}
		if (f !== "name" && f !== "path") return { nav };
		const add = typed(key), text = key.name === "backspace" ? chopped(d.draft[f]) : add === null ? null : d.draft[f] + oneLine(add);
		return text === null ? { nav } : { nav: set({ ...d, draft: { ...d.draft, [f]: text } }) };
	}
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
			return { nav: { ...nav, dialog: null, pages: [...nav.pages, project(hit.id, hit.goal)] } };
		}
		if (!text) return { nav, notice: d.purpose === "add" ? "Type a checkout's folder first." : "Type the check command first." };
		if (d.purpose === "add") return { nav: set(null), op: { kind: "add", path: text } };
		return d.setup ? { nav: set(null), op: { kind: "setup", ...d.setup, check: text } } : { nav };
	}
	const text = typed(key);
	return text !== null ? { nav: set({ ...d, text: d.text + oneLine(text), at: 0 }) } : { nav };
}

// The session overlay's keys (all but Ctrl-C). Details: t transcript, s steer, p permit or deny, o reveal, w the next
// waiting session, Esc closes; each action only where `agent show` gives it a command (else why, nothing sent). The
// transcript scrolls (End follows its end again); Esc returns to the details. Steer and permit are dialogs of their own:
// Esc returns to the details, the draft kept; PgUp PgDn Home End scroll the draft or the request, whose controls stay below.
function inSession(nav: Nav, o: Overlay, key: Key, ctx: Ctx): Outcome {
	const set = (x: Overlay | null): Nav => ({ ...nav, session: x });
	const base = { project: o.project, attempt: o.attempt, issue: o.issue, busy: null, error: null, note: null };
	const details = (x: Partial<Overlay> = {}): Outcome => ({ nav: set({ ...base, ...x, mode: "details" }) });
	if (o.busy !== null) return key.name === "escape" ? { nav: set(null) } : { nav };
	const a = ctx.agent?.(o.project, o.attempt) ?? null, s = key.sequence, step = MOVES[key.name], sent = nav.seq + 1;
	const busy = (effect: AgentEdit): Outcome => ({ nav: { ...set({ ...o, busy: sent, error: null, note: null }), seq: sent }, effect });
	const why = (x: { command: string | null; why: string | null } | undefined) => (a ? x?.why ?? "" : "Its details are still being read: try again in a moment.");
	switch (o.mode) {
		case "details": {
			if (key.name === "escape") return { nav: set(null) };
			if (step !== undefined) return { nav, scroll: scrollOf(step) };
			if (s === "w") return { nav, effect: { kind: "nextAgent" } };
			if (s === "t") return { nav: set({ ...base, mode: "transcript" }), scroll: "end" };
			if (s === "s") {
				const x = a?.actions.steer;
				return a?.generation && x?.command ? { nav: set({ ...base, mode: "steer", generation: a.generation, focus: "text" }) } : details({ error: `Steer: ${why(x)}` });
			}
			if (s === "p") {
				const x = a?.actions.permission, r = a?.requests?.[0];
				if (!a?.generation || !x?.command) return details({ error: `Permit or deny: ${why(x)}` });
				if (!r) return details({ error: "Permit or deny: its request isn't named yet: try again once its details are read again." });
				const choices = permitChoices(r);
				if (!choices.length) return details({ error: `Permit or deny: request ${r.id}'s options aren't a form whose scope is known, so none is chosen for it.` });
				return { nav: set({ ...base, mode: "permit", request: r.id, title: r.title, generation: a.generation, choices, pick: null }) };
			}
			if (s === "o") {
				const x = a?.actions.reveal;
				return a && x?.command ? busy({ kind: "reveal", sent, project: o.project, attempt: o.attempt, issue: o.issue }) : details({ error: `Reveal: ${why(x)}` });
			}
			return { nav };
		}
		case "transcript":
			if (key.name === "escape") return details();
			return step !== undefined ? { nav, scroll: scrollOf(step) } : { nav };
		case "steer": {
			if (key.name === "escape") return details();
			if (step !== undefined && Math.abs(step) > 1) return { nav, scroll: scrollOf(step) }; // PgUp PgDn Home End: the draft's field
			const dk = draftKey(o.project, steerDraft(o.attempt)), draft = draftOf(nav, o.project, steerDraft(o.attempt));
			if (key.name === "tab") return { nav: set({ ...o, focus: cycle(["text", "send", "cancel"] as const, o.focus, key.shift ? -1 : 1) }) };
			if (o.focus === "text") {
				const text = typed(key);
				const edit = (t: string): Outcome => ({ nav: { ...set({ ...o, error: null }), seq: sent, drafts: { ...nav.drafts, [dk]: { ...draft, text: t, rev: sent } } } });
				if (key.name === "return") return edit(`${draft.text}\n`);
				if (key.name === "backspace") return edit(chopped(draft.text));
				return text !== null ? edit(draft.text + text.replace(/\r\n?/g, "\n")) : { nav };
			}
			if (key.name !== "return") return { nav };
			if (o.focus === "cancel") return details();
			if (!draft.text.trim()) return { nav: set({ ...o, error: "Write something first: an empty message isn't sent." }) };
			// a question or approval opened since: refused here too, the draft kept (the command refuses it as well)
			const x = a?.actions.steer;
			if (!x?.command) return { nav: set({ ...o, error: `${why(x)} Nothing was sent; your draft is kept.` }) };
			return busy({ kind: "steer", sent, project: o.project, attempt: o.attempt, issue: o.issue, generation: o.generation, text: draft.text, rev: draft.rev });
		}
		case "permit": {
			if (key.name === "escape") return details();
			if (step !== undefined && Math.abs(step) > 1) return { nav, scroll: scrollOf(step) }; // PgUp PgDn Home End: the request's text
			const rows = o.choices.length + 1; // the scopes, then Cancel
			if (key.name === "tab" || key.name === "down" || key.name === "up" || key.name === "left" || key.name === "right") {
				const by = key.name === "up" || key.name === "left" || key.shift ? -1 : 1;
				return { nav: set({ ...o, error: null, pick: o.pick === null ? (by > 0 ? 0 : rows - 1) : (o.pick + by + rows) % rows }) };
			}
			if (key.name !== "return") return { nav };
			if (o.pick === null) return { nav: set({ ...o, error: "Choose with ↑↓ first: nothing was sent." }) };
			const choice = o.choices[o.pick];
			if (!choice) return details(); // Cancel
			return busy({ kind: "permit", sent, project: o.project, attempt: o.attempt, issue: o.issue, request: o.request, choice, generation: o.generation });
		}
	}
}

// An overlay edit's answer goes to the overlay waiting on its submission: done returns it to the details with what it
// did, a refusal keeps it (and a steer's draft) with why. A steer's draft goes only if it is still the revision sent.
// With that overlay gone, the answer is a notice naming the edit.
export function settledAgent(nav: Nav, e: AgentEdit, result: { ok: true; message: string } | { ok: false; error: string }): { nav: Nav; notice?: string } {
	let drafts = nav.drafts;
	const dk = e.kind === "steer" ? draftKey(e.project, steerDraft(e.attempt)) : null;
	if (dk && result.ok && e.kind === "steer" && drafts[dk]?.rev === e.rev) {
		const { [dk]: _gone, ...rest } = drafts;
		drafts = rest;
	}
	const o = nav.session;
	if (o?.busy !== e.sent) {
		const what = e.kind === "steer" ? `Steering ${e.issue}'s agent` : e.kind === "permit" ? `Deciding ${e.issue}'s request ${e.request}` : `Revealing ${e.issue}'s session`;
		return { nav: { ...nav, drafts }, notice: result.ok ? result.message : `${what} failed: ${result.error}${dk && drafts[dk] ? " (your draft is kept)" : ""}` };
	}
	if (result.ok) return { nav: { ...nav, drafts, session: { project: o.project, attempt: o.attempt, issue: o.issue, mode: "details", busy: null, error: null, note: result.message } } };
	return { nav: { ...nav, drafts, session: { ...o, busy: null, error: result.error } } };
}

export function press(nav: Nav, key: Key, ctx: Ctx): Outcome {
	const page = top(nav), region = focus(page, ctx.width);
	const put = (p: Page): Nav => ({ ...nav, pages: [...nav.pages.slice(0, -1), p] });
	if (key.ctrl && key.name === "c") return { nav, quit: true };
	if (nav.session) return inSession(nav, nav.session, key, ctx);
	if (nav.dialog) return inDialog(nav, nav.dialog, key, ctx);
	if (page.kind === "project" && ctx.project && (page.dialog || page.find)) return projectModal(nav, page, key, ctx.project, put);
	if (page.kind === "settings" && (page.find || page.editing)) return settingsKey(nav, { ...page, notice: null }, region, key, ctx, put) ?? { nav };
	if (key.name === "q") return { nav, quit: true };
	if (key.sequence === "?") return { nav: { ...nav, help: !nav.help } };
	if (nav.help) return { nav: key.name === "escape" ? { ...nav, help: false } : nav };
	if (key.sequence === "i" && ctx.session) {
		const s = ctx.session();
		return "why" in s ? { nav, notice: s.why } : { nav: { ...nav, session: overlay(s) } };
	}
	if (key.sequence === "w") return { nav, effect: { kind: "nextAgent" } };
	if (page.kind === "project" && ctx.project) {
		const out = projectKey(nav, { ...page, notice: null }, region, key, ctx, ctx.project, put);
		if (out) return out;
	}
	if (page.kind === "settings") {
		const out = settingsKey(nav, { ...page, notice: null }, region, key, ctx, put);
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
			return to ? { nav: { ...nav, pages: [...nav.pages, project(to.id, to.goal)] } } : { nav };
		}
		if (page.kind === "project" && region !== "detail") return { nav: put({ ...page, region: "detail", inspector: !beside(page, ctx.width) || page.inspector }) };
		return { nav };
	}
	if (key.name === "escape" || key.name === "backspace") {
		if (page.kind === "project" && (page.inspector || region === "detail")) return { nav: put({ ...page, inspector: false, region: page.dest }) };
		if (nav.pages.length > 1) return { nav: { ...nav, pages: nav.pages.slice(0, -1) } };
		return { nav };
	}
	if (page.kind !== "dashboard" || key.name === "paste") return { nav };
	// The Dashboard's own keys.
	const ch = key.sequence ?? "";
	if (ch === "r") return { nav, reconnect: true };
	if (ch === "A") return ctx.all ? { nav: { ...nav, dialog: ctx.all() } } : { nav };
	if (ch === "n" || ch === "+") return { nav: { ...nav, dialog: addDialog() } };
	if (ch === "/") return { nav: { ...nav, dialog: findDialog() } };
	if (ch === ",") return { nav: { ...nav, pages: [...nav.pages, settings("global")] } };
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
	if (!keys.length) return page;
	const to = at < 0 ? 0 : clamp(at + step, keys.length); // nothing selected (a goal that wasn't there): the first row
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
	const fresh = { busy: null, error: null };
	const s = key.sequence;
	const dest = s && /^[1-3]$/.test(s) ? DESTS[Number(s) - 1]?.id : undefined;
	if (dest) return { nav: put({ ...page, dest, region: dest, inspector: false, linking: null }) };
	if (s === "/") return { nav: put({ ...page, find: true, dest: "issues", region: "issues", inspector: false }) };
	if (s === "v") return { nav: dialog({ kind: "view", draft: structuredClone(b.opts), field: 0, ...fresh }) };
	if (s === ",") return { nav: { ...nav, pages: [...nav.pages, settings(page.id)] } };
	if (s === "X") return restartOf(nav, ctx, page.id, (notice) => put({ ...page, notice }));
	if (page.linking && key.name === "escape") return { nav: put({ ...page, linking: null }) };
	// Comment drops the reply target, Reply on a comment sets it; the text written so far stays either way
	const comment = (on: string, reply: string | null): Outcome => {
		const was = draftOf(nav, page.id, on), changed = was.reply !== reply, seq = nav.seq + (changed ? 1 : 0);
		return { nav: { ...put({ ...page, dialog: { kind: "comment", issue: on, focus: "text", ...fresh } }), seq, drafts: { ...nav.drafts, [draftKey(page.id, on)]: { ...was, reply, rev: changed ? seq : was.rev } } } };
	};
	if (issue && s === "c") return comment(issue, null);
	if (issue && s === "r" && region === "detail" && sel && pc.comment(sel)) return comment(issue, sel);
	if (issue && s === "l") return { nav: dialog({ kind: "label", issue, text: "", pick: 0, ...fresh }), effect: { kind: "labels", project: page.id } };
	if (issue && s === "p") {
		const ed = pc.pub(issue);
		if ("why" in ed) return { nav: put({ ...page, notice: ed.why }) };
		return { nav: dialog({ kind: "pub", issue, rev: ed.rev, draft: Object.fromEntries(ed.fields.map((f) => [f.key, f.value])), field: 0, ...fresh }) };
	}
	if (issue && s === "R") {
		const r = pc.run(issue);
		if ("why" in r) return { nav: put({ ...page, notice: r.why }) };
		if ("run" in r) return { nav: dialog({ kind: "runctl", issue, ...r, field: 0, confirm: false, ...fresh }) };
		return { nav: dialog({ kind: "run", issue, epic: r.epic, max: Math.max(1, r.open), workers: 1, models: r.models, generator: null, evaluator: null, owner: r.owner, field: 0, ...fresh }) };
	}
	if (s === "b") {
		const o = pc.boost();
		return { nav: o ? dialog({ kind: "boost", ...o, mode: "batch", field: 0, ...fresh }) : put({ ...page, notice: "No capacity boost is on offer: the loop offers one while every regular slot is busy and more could start now." }) };
	}
	const need = page.dest === "needs" ? selectedKey(page, "needs", ctx.keys("needs")) : null;
	if (need && (s === "a" || (region === "detail" && key.name === "return"))) {
		const l = pc.live(need);
		if (l) return { nav: dialog({ kind: "live", need, ...l, earlier: earlierLive(nav, page.id, l), focus: 0, ...fresh }) };
		const n = pc.need(need);
		if (!n) return { nav: put({ ...page, notice: "Nothing here is answered from this view: it says what it waits on." }) };
		return { nav: dialog({ kind: "answer", need, issue: n.issue, asks: n.asks, hold: n.hold, digest: n.digest, focus: 0, ...fresh }) };
	}
	// the guided commands: the app hands them the terminal, leaving this page as it is
	if (page.dest === "needs" && (s === "u" || s === "U" || s === "P")) {
		const g = pc.guide(need ?? "");
		const fg = (command: Foreground["command"], target: string | null): Outcome => ({ nav, effect: { kind: "foreground", project: page.id, command, target } });
		if (s === "U") return g?.all ? fg("unblock", null) : { nav: put({ ...page, notice: "No question here waits on a reply: there is nothing to walk through." }) };
		if (s === "u") return g?.unblock && g.issue ? fg("unblock", g.issue) : { nav: put({ ...page, notice: "Unblock with agent is for a question a reply answers: pick one (a proposal is approved, a ticket is planned with P)." }) };
		return g?.plan && g.issue ? fg("plan", g.issue) : { nav: put({ ...page, notice: "Plan with agent is for a tracker ticket's mirror: pick a Ticket." }) };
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
	if (region !== "issues") return null; // the Queue and Needs you lists take only the generic keys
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

// The Restart confirmation for scope (a project's id, or "global"), or why there is none, as a notice through say.
const restartOf = (nav: Nav, ctx: Ctx, scope: string, say: (why: string) => Nav): Outcome => {
	const d = ctx.restart?.(scope) ?? "Restart isn't available here.";
	return typeof d === "string" ? { nav: say(d) } : { nav: { ...nav, dialog: d } };
};

// The Settings page's sections and rows shown now (the filter's), the selected category's rows and the selected row.
export function settingsShown(page: SettingsPage, m: Model | null): { sections: SSection[]; rows: SRow[]; row: SRow | null } {
	const sections = shownSections(m, page.filter), cat = selectedKey(page, "cats", sections.map((s) => s.id));
	const rows = sections.find((s) => s.id === cat)?.rows ?? [];
	return { sections, rows, row: rows[selected(page, "rows", rows.map((r) => r.id))] ?? null };
}
const rowIn = (m: Model | null, id: string) => m?.sections.flatMap((s) => s.rows).find((r) => r.id === id) ?? null;

// A Settings page's keys (see SettingsPage); null hands the key on (moves, Tab, Back). A value changed with Space, ←→ or
// typing is a draft until Save (Enter or s) writes it; r reverts the draft, x resets (unsets) what this page's file sets.
// An action row runs its write (Turn on routing, Add task, Run now; Remove asks for a second press); its needs are the
// draft rows it writes together. A write's refusal stays under its row, the draft kept (settledSetting).
// Each write is bound (--rev) to what was reviewed: a draft to its row's rev when first edited, Remove to the rev at its
// first press, Reset and Turn off routing to the rev shown. One that changed before the page read it again is the CLI's
// refusal; one the page has read since is refused here, the draft kept and rebound, so the next Save writes over it.
function settingsKey(nav: Nav, page0: SettingsPage, region: Region, key: Key, ctx: Ctx, put: (p: Page) => Nav): Outcome | null {
	const m = ctx.settings ?? null, text = typed(key), s = key.sequence;
	// a pending Remove asks again after any other key
	let page: SettingsPage = key.name === "return" ? page0 : { ...page0, confirm: null };
	const dk = (id: string) => draftKey(page.scope, id), draftText = (id: string) => nav.drafts[dk(id)]?.text;
	const say = (notice: string): Outcome => ({ nav: put({ ...page, notice }) });
	const refuse = (row: SRow, why: string): Outcome => ({ nav: put({ ...page, errors: { ...page.errors, [row.id]: why } }) });
	const edit = (id: string, t: string): Outcome => {
		const seq = nav.seq + 1, { [id]: _gone, ...errors } = page.errors, base = nav.drafts[dk(id)]?.base ?? rowIn(m, id)?.rev ?? null;
		return { nav: { ...put({ ...page, errors }), seq, drafts: { ...nav.drafts, [dk(id)]: { text: t, reply: null, rev: seq, base } } } };
	};
	// what changed under a row whose rev moved: a task's rows are bound to the task, routing's to the route
	const changed = (row: SRow) => {
		const task = row.id.match(/^(?:tasks|task-remove)\.([^.@]+)/)?.[1];
		return task ? `Task ${task} changed since you started here.` : /^route[.-]/.test(row.id) ? "The route changed since you started here."
			: `${row.label} changed since you started here: it is ${valueText(row.control) || "not set"} now.`;
	};
	// ids' drafts made on another rev than row's now: refused, each rebound to it (see above)
	const stale = (row: SRow, ids: string[]): Outcome | null => {
		const old = ids.filter((id) => { const b = nav.drafts[dk(id)]?.base; return row.rev !== null && b != null && b !== row.rev; });
		if (!old.length) return null;
		const drafts = { ...nav.drafts, ...Object.fromEntries(old.flatMap((id) => { const d = nav.drafts[dk(id)]; return d ? [[dk(id), { ...d, base: row.rev }]] : []; })) };
		return { nav: { ...refuse(row, `${changed(row)} Your draft is kept: save again to write it over that.`).nav, drafts } };
	};
	const send = (row: SRow, argv: string[], o: { timeout?: number; clears?: string[]; then?: Part | Part[]; rev?: string | null }): Outcome => {
		if (page.busy) return say("Wait: the last change is still being written.");
		const sent = nav.seq + 1, { [row.id]: _gone, ...errors } = page.errors;
		const drafts = (o.clears ?? []).flatMap((id) => { const d = nav.drafts[dk(id)]; return d ? [{ id, rev: d.rev }] : []; });
		const then = o.then ? idOf(o.then, (id) => draftText(id) ?? "") : null;
		const bound = o.rev ? [...argv.slice(0, 2), "--rev", o.rev, ...argv.slice(2)] : argv;
		return { nav: { ...put({ ...page, busy: { row: row.id, sent }, errors, confirm: null, editing: null }), seq: sent },
			effect: { kind: "setting", sent, project: page.scope, row: row.id, label: row.label, argv: bound, timeout: o.timeout ?? 30_000, drafts, then } };
	};
	const save = (row: SRow): Outcome => {
		if (row.disabled) return refuse(row, row.disabled);
		if (row.draft) return say(`${row.label} is written together with the others by the action below it.`);
		const d = draftText(row.id);
		if (d === undefined || d === valueText(row.control)) return say(`Nothing to save: ${row.label} is as the file has it.`);
		const a = row.swaps ? row.swaps[d] ?? null : row.control.k === "choice" && d === "" ? row.unset : row.set;
		if (!a) return refuse(row, "This value can't be written from here.");
		const old = stale(row, [row.id]);
		if (old) return old;
		return send(row, argvOf(a, (id) => draftText(id) ?? "", d), { clears: [row.id], then: row.swaps ? row.then[d] : undefined, rev: nav.drafts[dk(row.id)]?.base ?? row.rev });
	};
	const act = (row: SRow, act: string): Outcome => {
		if (row.disabled) return refuse(row, row.disabled);
		if (act === "restart" || act === "restart-all") return restartOf(nav, ctx, page.scope, (notice) => put({ ...page, notice }));
		if (act === "task-run" && row.task) return send(row, ["task", "run", row.task], { timeout: row.wait ?? 600_000 });
		if (row.confirm && page.confirm !== row.id) return { nav: put({ ...page, confirm: row.id, confirmRev: row.rev }) };
		if (row.confirm && page.confirmRev !== row.rev) { page = { ...page, confirm: null }; return refuse(row, `${changed(row)} Press ${row.label} again to apply it to what is there now.`); }
		const missing = row.needs.filter((id) => !(draftText(id) ?? "").trim());
		if (missing.length) return refuse(row, `Fill in ${missing.map((id) => rowIn(m, id)?.label ?? id).join(", ")} first.`);
		if (!row.run) return refuse(row, "This action can't run from here.");
		const old = stale(row, row.needs);
		if (old) return old;
		return send(row, argvOf(row.run, (id) => draftText(id) ?? ""), { clears: row.needs, then: row.then[""], rev: row.confirm ? page.confirmRev : row.rev });
	};

	if (page.find) { // the filter: every key types, Esc clears it, Enter ↓ or Tab goes back to the rows
		if (key.name === "escape") return { nav: put({ ...page, find: false, filter: "" }) };
		if (key.name === "return" || key.name === "down" || key.name === "tab") return { nav: put({ ...page, find: false }) };
		if (key.name === "backspace") return { nav: put({ ...page, filter: chopped(page.filter) }) };
		return text !== null ? { nav: put({ ...page, filter: page.filter + line(text) }) } : { nav };
	}
	if (page.editing) { // a text row's field: Enter saves, Esc or Tab leaves it (the draft kept)
		const id = page.editing, row = rowIn(m, id), base = draftText(id) ?? (row ? valueText(row.control) : "");
		if (key.name === "escape" || key.name === "tab") return { nav: put({ ...page, editing: null }) };
		if (key.name === "return") { page = { ...page, editing: null }; return row && !row.draft ? save(row) : { nav: put(page) }; }
		if (key.name === "backspace") return edit(id, chopped(base));
		return text !== null ? edit(id, base + line(text)) : { nav };
	}
	if (s === "/") return { nav: put({ ...page, find: true }) };
	if (s === "X") return restartOf(nav, ctx, page.scope, (notice) => put({ ...page, notice }));
	if (key.name === "escape" || key.name === "backspace") {
		if (page0.confirm) return { nav: put(page) };
		if (page.filter) return { nav: put({ ...page, filter: "" }) };
		return null; // Back
	}
	if (region === "cats") return key.name === "return" || key.name === "right" ? { nav: put({ ...page, region: "rows" }) } : null;
	const { row } = settingsShown(page, m);
	if (!row) return key.name === "left" ? { nav: put({ ...page, region: "cats" }) } : key.name === "return" ? { nav } : null;
	const c = row.control;
	if ((c.k === "switch" || c.k === "choice" || c.k === "number") && (key.name === "left" || key.name === "right" || key.name === "space" || s === " ")) {
		if (row.disabled) return refuse(row, row.disabled);
		const cur = draftText(row.id) ?? valueText(c), by = key.name === "left" ? -1 : 1;
		if (c.k === "switch") return edit(row.id, String(cur !== "true"));
		if (c.k === "choice") return edit(row.id, cycle(c.options.map((o) => o.value), cur, by));
		return edit(row.id, String(Math.min(c.max ?? Infinity, Math.max(c.min ?? -Infinity, (Number(cur) || 0) + by * c.step))));
	}
	if (key.name === "left") return { nav: put({ ...page, region: "cats" }) };
	if (key.name === "return") return c.k === "action" ? act(row, c.act) : c.k === "text" ? (row.disabled ? refuse(row, row.disabled) : { nav: put({ ...page, editing: row.id }) }) : save(row);
	if (s === "s") return c.k === "action" ? { nav: put(page) } : save(row);
	if (s === "r") { // Revert: the field shows what the file has again
		const { [dk(row.id)]: _draft, ...drafts } = nav.drafts, { [row.id]: _error, ...errors } = page.errors;
		return { nav: { ...put({ ...page, errors }), drafts } };
	}
	if (s === "x") {
		if (row.disabled) return refuse(row, row.disabled);
		if (!row.changed || !row.unset) return say(`Nothing to reset: this page's file doesn't set ${row.label}.`);
		return send(row, argvOf(row.unset, (id) => draftText(id) ?? ""), { clears: [row.id], rev: row.rev });
	}
	return null;
}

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
	if (d.busy !== null) return key.name === "escape" ? set({ dialog: null }) : { nav };
	if (key.name === "escape") return set({ dialog: null });
	const project = page.id, sent = nav.seq + 1;
	// The dialog waits on this submission's number; its answer comes back to settled() with it.
	const send = (effect: Edit): Outcome => ({ nav: { ...put({ ...page, dialog: { ...d, busy: sent, error: null } }), seq: sent }, effect });
	// PgUp PgDn Home End scroll a draft's field from any focus, typing and sending nothing (↑↓ still move between controls)
	const step = ARROWS[key.name];
	if ((d.kind === "comment" || d.kind === "answer" || d.kind === "live") && step !== undefined && Math.abs(step) > 1) return { nav, scroll: scrollOf(step) };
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
				const edit = (t: string): Outcome => ({ nav: { ...put({ ...page, dialog: { ...d, error: null } }), seq: sent, drafts: { ...nav.drafts, [dk]: { ...draft, text: t, rev: sent } } } });
				if (key.name === "return") return edit(`${draft.text}\n`); // free text keeps its line breaks
				if (key.name === "backspace") return edit(chopped(draft.text));
				if (text !== null) return edit(draft.text + text.replace(/\r\n?/g, "\n"));
				return { nav };
			}
			if (key.name !== "return") return { nav };
			if (d.focus === "cancel") return set({ dialog: null });
			if (!draft.text.trim()) return setD({ error: "Write something first: an empty comment isn't posted." });
			return send({ kind: "comment", sent, project, issue: d.issue, text: draft.text, reply: draft.reply, rev: draft.rev });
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
				return send({ kind: "label", sent, project, issue: d.issue, op: on.includes(name) ? "rm" : "add", name });
			}
			if (text !== null) return setD({ text: d.text + line(text), pick: 0, error: null });
			return { nav };
		}
		case "link": {
			if (key.name === "tab" || key.sequence === "r") return setD({ blocker: d.dependent, dependent: d.blocker, error: null });
			if (key.name !== "return") return { nav };
			const why = pc.refusal(d.blocker, d.dependent);
			if (why) return setD({ error: why });
			return send({ kind: "link", sent, project, op: "add", blocker: d.blocker, dependent: d.dependent });
		}
		case "unlink": {
			const step = ARROWS[key.name];
			if (step !== undefined && Number.isFinite(step)) return setD({ pick: clamp(d.pick + step, d.pairs.length) });
			const pair = d.pairs[d.pick];
			if (key.name !== "return" || !pair) return { nav };
			return send({ kind: "link", sent, project, op: "rm", blocker: pair[0], dependent: pair[1] });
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
			return send({ kind: "pub", sent, project, issue: d.issue, rev: d.rev, draft: d.draft });
		}
		case "run": { // Start Run: an epic's workers, then each role's model (null: the project's routing), then Start; Enter starts
			const fields = [...(d.epic ? ["workers"] : []), "generator", "evaluator", "start"], f = fields[d.field];
			if (key.name === "tab" || key.name === "up" || key.name === "down") return setD({ field: (d.field + (key.name === "up" || key.shift ? fields.length - 1 : 1)) % fields.length });
			const by = key.name === "left" ? -1 : key.name === "right" || key.name === "space" ? 1 : 0;
			if (by && f === "workers") return setD({ workers: Math.max(1, Math.min(d.max, d.workers + by)), error: null });
			if (by && (f === "generator" || f === "evaluator")) return setD({ [f]: cycle([null, ...d.models], d[f], by), error: null });
			if (key.name !== "return") return { nav };
			return send({ kind: "runStart", sent, project, issue: d.issue, epic: d.epic, workers: d.workers, generator: d.generator, evaluator: d.evaluator, owner: d.owner });
		}
		case "runctl": { // Pause or Resume, an epic's Workers, Stop… (which asks first: Stop Run or Cancel)
			const fields = d.confirm ? ["stop", "cancel"] : [d.paused ? "resume" : "pause", ...(d.epic ? ["workers"] : []), "stop"], f = fields[d.field];
			if (key.name === "tab" || key.name === "up" || key.name === "down" || (d.confirm && (key.name === "left" || key.name === "right")))
				return setD({ field: (d.field + (key.name === "up" || key.name === "left" || key.shift ? fields.length - 1 : 1)) % fields.length });
			if (f === "workers" && (key.name === "left" || key.name === "right")) return setD({ workers: Math.max(1, Math.min(64, d.workers + (key.name === "left" ? -1 : 1))), error: null });
			if (key.name !== "return") return { nav };
			if (f === "cancel") return setD({ confirm: false, field: 0 });
			if (f === "stop" && !d.confirm) return setD({ confirm: true, field: 0, error: null });
			const op = f === "stop" ? "stop" : f === "workers" ? "workers" : f === "resume" ? "resume" : "pause";
			return send({ kind: "runCtl", sent, project, run: d.run, issue: d.issue, op, revision: d.revision, owner: d.owner, workers: d.workers });
		}
		case "boost": { // This batch or Keep slots, then Add N: the plan shown is what is confirmed
			if (key.name === "tab" || key.name === "up" || key.name === "down") return setD({ field: d.field ? 0 : 1 });
			if (d.field === 0 && (key.name === "left" || key.name === "right" || key.name === "space")) return setD({ mode: d.mode === "batch" ? "keep" : "batch", error: null });
			if (key.name !== "return") return { nav };
			return send({ kind: "boost", sent, project, mode: d.mode, expect: d.expect, plan: d.plan, owner: d.owner, to: d.to });
		}
		case "answer": {
			const n = pc.need(d.need);
			if (!n) return setD({ error: "It no longer waits on you here: nothing is sent." });
			const ctl = controlsOf(n), at = clamp(d.focus, ctl.length), c = ctl[at] ?? "text";
			const dk = draftKey(project, needDraft(d.need)), draft = draftOf(nav, project, needDraft(d.need));
			if (key.name === "tab") return setD({ focus: (at + (key.shift ? ctl.length - 1 : 1)) % ctl.length });
			if (c === "text") {
				const edit = (t: string): Outcome => ({ nav: { ...put({ ...page, dialog: { ...d, error: null } }), seq: sent, drafts: { ...nav.drafts, [dk]: { ...draft, text: t, rev: sent } } } });
				if (key.name === "return") return edit(`${draft.text}\n`); // free text keeps its line breaks
				if (key.name === "backspace") return edit(chopped(draft.text));
				if (text !== null) return edit(draft.text + text.replace(/\r\n?/g, "\n"));
				return { nav };
			}
			if (key.name === "up" || key.name === "down") return setD({ focus: clamp(at + (key.name === "up" ? -1 : 1), ctl.length) });
			if (key.name !== "return") return { nav };
			const base = { sent, project, need: d.need, issue: d.issue, rev: draft.rev };
			if (c === "approve") return n.off ? setD({ error: n.off }) : send({ kind: "approve", ...base, digest: d.digest, reject: null });
			if (c === "reject") return draft.text.trim() ? send({ kind: "approve", ...base, digest: d.digest, reject: draft.text }) : setD({ error: "Type the reason first." });
			// a question asked again or edited since this opened (the inbox's asks): read it, then Enter answers what shows
			if (n.asks !== d.asks) return setD({ asks: n.asks, hold: n.hold, digest: n.digest, error: "What it asks changed since you opened this: read it again; Enter now answers what is shown." });
			const reply = c.startsWith("opt:") ? n.options[Number(c.slice(4))] ?? "" : draft.text;
			if (!reply.trim()) return setD({ error: "Type a reply first." });
			return send({ kind: "reply", ...base, text: reply, hold: d.hold });
		}
		case "live": { // the field, Send, then Use your earlier answer while one is kept; Enter sends to the ask shown, never to one asked since
			const dk = draftKey(project, liveDraft(d)), draft = draftOf(nav, project, liveDraft(d)), earlier = d.earlier ? nav.drafts[d.earlier] ?? null : null;
			const n = earlier ? 3 : 2, at = Math.min(d.focus, n - 1);
			if (key.name === "tab") return setD({ focus: (at + (key.shift ? n - 1 : 1)) % n });
			if (at > 0 && (key.name === "up" || key.name === "down")) return setD({ focus: clamp(at + (key.name === "up" ? -1 : 1), n) });
			if (at === 0) {
				const edit = (t: string): Outcome => ({ nav: { ...put({ ...page, dialog: { ...d, error: null } }), seq: sent, drafts: { ...nav.drafts, [dk]: { ...draft, text: t, rev: sent } } } });
				if (key.name === "return") return edit(`${draft.text}\n`);
				if (key.name === "backspace") return edit(chopped(draft.text));
				if (text !== null) return edit(draft.text + text.replace(/\r\n?/g, "\n"));
				return { nav };
			}
			if (key.name !== "return") return { nav };
			if (at === 2 && earlier && d.earlier) { // moved into the field, after what is typed there; sending it is still Send's
				const { [d.earlier]: _moved, ...rest } = nav.drafts;
				const t = draft.text.trim() ? `${draft.text}\n${earlier.text}` : earlier.text;
				return { nav: { ...put({ ...page, dialog: { ...d, earlier: null, focus: 0, error: null } }), seq: sent, drafts: { ...rest, [dk]: { ...draft, text: t, rev: sent } } } };
			}
			const l = pc.live(d.need);
			if (!l) return setD({ error: "Its agent no longer asks anything: nothing is sent." });
			if (l.ask !== d.ask || l.generation !== d.generation) { // the answer typed so far stays with its ask; the new one starts empty
				const kept = draft.text.trim() ? dk : d.earlier;
				return setD({ ask: l.ask, generation: l.generation, earlier: kept, focus: 0, error: `Its agent asks something else now than when you opened this: nothing was sent. Read its new question${kept ? "; your answer to the one before is kept apart (Use your earlier answer puts it in the field)" : ""}.` });
			}
			if (!d.generation) return setD({ error: UNBOUND_ANSWER });
			if (!draft.text.trim()) return setD({ error: "Type an answer first." });
			return send({ kind: "answer", sent, project, need: d.need, issue: d.issue, run: d.run, ask: d.ask, generation: d.generation, text: draft.text, rev: draft.rev });
		}
	}
}

// An edit's answer goes to the dialog waiting on its submission: done closes it, a refusal keeps it and its draft with
// the reason. A posted comment's or answer's draft goes only if it is still the revision posted. When that dialog is gone
// (Esc, Back, a page reopened) the answer is a notice that names the edit, so it never reads as the dialog open now.
export function settled(nav: Nav, effect: Edit, result: { ok: true; message: string } | { ok: false; error: string }): Nav {
	let drafts = nav.drafts;
	const dk = effect.kind === "comment" ? draftKey(effect.project, effect.issue) : effect.kind === "reply" || effect.kind === "approve" ? draftKey(effect.project, needDraft(effect.need)) : effect.kind === "answer" ? draftKey(effect.project, liveDraft(effect)) : null;
	if (dk && result.ok && "rev" in effect && drafts[dk]?.rev === effect.rev) {
		const { [dk]: _gone, ...rest } = drafts;
		drafts = rest;
	}
	const notice = result.ok ? result.message : `${what(effect)} failed: ${result.error}${dk && drafts[dk] ? " (your draft is kept)" : ""}`;
	const pages = nav.pages.map((p): Page => {
		if (p.kind !== "project" || p.id !== effect.project) return p;
		const d = p.dialog;
		if (d?.busy !== effect.sent) return { ...p, notice };
		if (result.ok) return { ...p, dialog: null, notice: result.message };
		return { ...p, dialog: { ...d, busy: null, error: result.error } };
	});
	return { ...nav, pages, drafts };
}
// A Settings write's answer goes to its page while it still waits on that submission: a refusal stays under the row (its
// draft kept), a success clears the drafts it wrote (still at the revision sent) and moves to the row it edits next, if
// any (a task's first field). Any other page of that scope only gets the line as a notice.
export function settledSetting(nav: Nav, e: SettingEdit, res: { ok: true; message: string } | { ok: false; error: string }): Nav {
	let drafts = nav.drafts;
	if (res.ok) for (const d of e.drafts) { const k = draftKey(e.project, d.id); if (drafts[k]?.rev === d.rev) { const { [k]: _gone, ...rest } = drafts; drafts = rest; } }
	const said = res.ok ? res.message.split("\n").filter((l) => l.trim()).pop() ?? `${e.label}: done.` : `${e.label}: ${res.error}`;
	const pages = nav.pages.map((p): Page => {
		if (p.kind !== "settings" || p.scope !== e.project) return p;
		if (p.busy?.sent !== e.sent) return { ...p, notice: said };
		const { [e.row]: _gone, ...errors } = p.errors;
		if (!res.ok) return { ...p, busy: null, errors: { ...errors, [e.row]: res.error } };
		// a task leaf's row id is tasks.<name>.<leaf>@<dir>: its section is task.<name>@<dir> (src/config/settings.ts)
		const then = e.then, cat = then?.match(/^tasks\.([^.@]+)\.[^@]*@(.*)$/);
		return { ...p, busy: null, errors, notice: said, ...(then && { editing: then, region: "rows" as const, sel: { ...p.sel, rows: { key: then, at: 0 }, ...(cat && { cats: { key: `task.${cat[1]}@${cat[2]}`, at: 0 } }) } }) };
	});
	return { ...nav, pages, drafts };
}
const what = (e: Edit) =>
	e.kind === "comment" ? `Posting your ${e.reply ? "reply" : "comment"} on ${e.issue}`
	: e.kind === "label" ? `${e.op === "add" ? "Adding" : "Removing"} label ${e.name} ${e.op === "add" ? "to" : "from"} ${e.issue}`
	: e.kind === "link" ? `${e.op === "add" ? "Making" : "Removing"} ${e.blocker} ${e.op === "add" ? "block" : "blocking"} ${e.dependent}`
	: e.kind === "pub" ? `Saving ${e.issue}'s publication`
	: e.kind === "runStart" ? `Starting a Run of ${e.issue}`
	: e.kind === "runCtl" ? `${{ pause: "Pausing", resume: "Resuming", stop: "Stopping", workers: "Setting the workers of" }[e.op]} the Run of ${e.issue}`
	: e.kind === "boost" ? "The capacity boost"
	: e.kind === "reply" ? `Answering ${e.issue}`
	: e.kind === "answer" ? `Answering ${e.issue}'s agent`
	: `${e.reject === null ? "Approving" : "Rejecting"} ${e.issue}'s proposal`;

// After the rows change: a dialog or Link bound to what is no longer listed (an issue, a request waiting on you, an
// active Run, the boost on offer, a live question) closes, its draft kept, and says so.
export type Bound = "issue" | "need" | "run" | "boost";
export function reconcile(nav: Nav, exists: (projectId: string, kind: Bound, key: string) => boolean): Nav {
	let changed = false;
	const pages = nav.pages.map((p): Page => {
		if (p.kind !== "project") return p;
		const d = p.dialog, gone = (i: string) => !exists(p.id, "issue", i);
		const bound = !d ? null : d.kind === "comment" || d.kind === "label" || d.kind === "pub" || d.kind === "run" ? d.issue : d.kind === "link" ? [d.blocker, d.dependent].find(gone) ?? null : null;
		const left = d?.kind === "answer" && !exists(p.id, "need", d.need) ? "That request no longer waits on you (answered or withdrawn): its dialog closed; your draft is kept."
			: d?.kind === "live" && !exists(p.id, "need", d.need) ? "Its agent no longer asks anything (answered, or its session moved on): its dialog closed; your draft is kept."
			: d?.kind === "runctl" && !exists(p.id, "run", d.run) ? "That Run is no longer active: its dialog closed."
			: d?.kind === "boost" && !exists(p.id, "boost", d.plan) ? "The capacity boost is no longer on offer: its dialog closed." : null;
		let out = p;
		if (bound && gone(bound)) out = { ...out, dialog: null, notice: `${bound} is no longer in the list: its dialog closed${d?.kind === "comment" ? "; your draft is kept" : ""}.` };
		if (left) out = { ...out, dialog: null, notice: left };
		if (p.linking && gone(p.linking)) out = { ...out, linking: null, notice: `${p.linking} is no longer in the list: Link was cancelled.` };
		if (out !== p) changed = true;
		return out;
	});
	return changed ? { ...nav, pages } : nav;
}

// What a Project's view shows now, as arrive() needs it: null while it isn't read yet; why nothing of it can be reached
// (no longer registered, its issues unread, not followed); else issues: the issue list's rows (keys) as the page shows
// them; row: an issue among the project's, null when it isn't; needs: the requests waiting on you, in order; session:
// whether that attempt still runs; stale: why what's shown may be out of date (offline, a failed read), else null.
export type Sight = null | { why: string } | {
	issues: string[]; row: (issue: string) => { closed: boolean } | null; needs: { id: string; issue: string | null }[];
	session: (attempt: string) => boolean; stale: string | null;
};
// Each Project page still on its way to a goal reaches it once its view is read: the row selected, a session's overlay
// opened (on the top page, unless another overlay is open), or the page opened as far as it can with why on its notice.
export function arrive(nav: Nav, sight: (page: ProjectPage) => Sight): Nav {
	if (!nav.pages.some((p) => p.kind === "project" && p.goal && sight(p))) return nav; // nothing to reach yet
	let session = nav.session;
	const pages = nav.pages.map((p, i): Page => {
		if (p.kind !== "project" || !p.goal) return p;
		const s = sight(p), g = p.goal;
		if (!s) return p;
		const what = g.kind === "need" ? "that request" : g.issue;
		if ("why" in s) return { ...p, goal: null, notice: `Can't open ${what}: ${s.why}.` };
		const notes: string[] = [];
		let out: ProjectPage = { ...p, goal: null };
		const toIssue = (issue: string) => {
			const at = s.issues.indexOf(issue), row = s.row(issue);
			out = { ...out, dest: "issues", region: "issues", sel: { ...out.sel, issues: { key: issue, at } } };
			if (at < 0) notes.push(!row ? `${issue} is no longer among this project's issues (closed and dropped, moved or deleted).`
				: row.closed ? `${issue} is closed, and closed issues are folded away here: v › Closed issues shows them.`
				: `${issue} isn't shown by this view (its search, folds or layout).`);
		};
		if (g.kind === "need") {
			const at = s.needs.findIndex((n) => (g.need ? n.id === g.need : n.issue === g.issue)), hit = s.needs[at];
			if (hit) out = { ...out, sel: { ...out.sel, needs: { key: hit.id, at } } };
			else {
				notes.push(g.need ? "That request no longer waits on you (answered or withdrawn)." : `No request of ${g.issue} waits on you now.`);
				if (g.issue) toIssue(g.issue);
			}
		} else {
			toIssue(g.issue);
			if (g.kind === "session") {
				if (!s.session(g.attempt)) notes.push(`${g.issue}'s session has ended: its History tab lists it (select it, then i).`);
				else if (i === nav.pages.length - 1 && !session) session = overlay({ project: p.id, attempt: g.attempt, issue: g.issue });
			}
		}
		if (notes.length && s.stale) notes.push(`This view may be out of date (${s.stale}).`);
		return notes.length ? { ...out, notice: notes.join(" ") } : out;
	});
	return { ...nav, pages, session };
}

