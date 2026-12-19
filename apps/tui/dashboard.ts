// What the terminal Dashboard decides from the shared views (src/views/model.ts), apart from drawing: its table's rows
// (each project, then its failure and, unless folded, its running sessions), their cells, the sort, the Needs you and
// Activity rails merged across projects, Find, the footer, and every dialog its actions open (./state.ts holds the
// open one). What an action may do is the view's own (ProjectView.actions: enabled, why not, and the basis it is
// decided from), never decided here: a dialog names the basis it was opened on, so a view that changed meanwhile is
// refused stale by the daemon rather than acted on. Pure: the app (./app.ts) passes the views in.
import type { Action, ProjectView } from "../../src/views/model.ts";
import type { ActivityRow, ShellSession } from "../../src/tower/overview.ts";
import { FEED_KIND } from "../../src/tower/feed.ts";
import type { FindRow } from "../../src/tower/window.ts";
import type { Goal, Open, Region } from "./state.ts";
import { fit, wrap } from "./text.ts";

export const SORTS = ["order", "name", "loop", "slots", "ready", "needs", "today"] as const;
export type SortCol = (typeof SORTS)[number];
export interface Sort { col: SortCol; desc: boolean }

// What a dialog's choice or an input sends to the daemon (./actions.ts runs it). act and bulk carry the basis each project's
// view showed when the dialog opened; preview asks for a start's dry run first, then a confirm of its own; settings reads
// the registry for Project settings…, whose save (set) carries the revision it was read at; sync runs Sync now.
export interface Target { id: string; name: string; basis: string }
export type Op =
	| { kind: "act"; action: Action; target: Target }
	| { kind: "bulk"; action: Action; label: string; targets: Target[] }
	| { kind: "preview"; id: string }
	| { kind: "move"; id: string; name: string; to: number; order: string[] }
	| { kind: "remove"; id: string; name: string }
	| { kind: "add"; path: string }
	| { kind: "setup"; id: string; name: string; dir: string; check: string; project: string }
	| { kind: "settings"; id: string; name: string }
	| { kind: "set"; id: string; name: string; revision: number; flags: string[]; edits: Partial<Settings> }
	| { kind: "sync"; id: string; name: string; dir: string };
export interface Choice { label: string; enabled: boolean; why: string | null; op?: Op; next?: Dialog }
// Project settings…: a registry member's settings as the form edits them (host none: no preference).
export const HOSTS = ["headless", "tern", "none"] as const;
export interface Settings { name: string; path: string; slots: number; host: (typeof HOSTS)[number] }
export const FIELDS = ["name", "path", "slots", "host", "save", "cancel"] as const;
// top: the first of the lines' wrapped rows shown (PgUp PgDn Home End move it; sheetOf bounds it to the size drawn).
// settings: at is the focused field (FIELDS); was is the member as projects.list answered it at revision, draft the form.
export type Dialog =
	| { kind: "choices"; title: string; lines: string[]; choices: Choice[]; at: number; top?: number }
	| { kind: "input"; purpose: "add" | "find" | "setup"; title: string; lines: string[]; text: string; at: number; top?: number; setup?: Omit<Op & { kind: "setup" }, "check" | "kind"> }
	| { kind: "settings"; title: string; lines: string[]; at: number; top?: number; id: string; name: string; revision: number; was: Settings; draft: Settings };

// A dialog laid out on a cols×rows screen: the sheet's width, height and inner width; the rows of its lines shown (from
// top, of total) and its controls (each choice; or the field, then Find's results), each wrapped into rows; the key hint.
// The controls and the hint always fit: only the lines scroll, so what Enter does is always on screen beside the
// position in what it applies to.
export interface Sheet { w: number; h: number; iw: number; body: string[]; top: number; total: number; controls: string[][]; hint: string }
export function sheetOf(d: Dialog, hits: string[], cols: number, rows: number): Sheet {
	const w = Math.min(84, cols - 4), iw = w - 4;
	const all = d.lines.flatMap((l) => wrap(l, iw));
	const controls = d.kind === "choices" ? d.choices.map((c) => wrap(`${c.label}${c.enabled ? "" : ` — ${c.why ?? "not available now"}`}`, iw - 1))
		: d.kind === "settings" ? settingsRows(d).map((l) => wrap(l, iw - 1))
		: [wrap(`> ${d.text}▏`, iw), ...(d.purpose !== "find" ? [] : hits.length ? hits.map((h) => [fit(h, iw - 1)]) : [[d.text ? "Nothing matches." : "Type to find a project, session, queued or held issue."]])];
	const fixed = controls.reduce((n, c) => n + c.length, 0);
	const shown = Math.min(all.length, Math.max(1, rows - 2 - 2 - fixed - 1)), top = Math.max(0, Math.min(d.top ?? 0, all.length - shown));
	const keys = d.kind === "choices" ? "↑↓ choose · Enter · Esc closes" : d.kind === "settings" ? "↑↓ field · type or paste · ←→ change · Enter saves · Esc closes"
		: d.purpose === "find" ? "type · ↑↓ choose · Enter opens · Esc closes" : "type or paste · Enter · Esc closes";
	const hint = shown < all.length ? `${top + 1}–${top + shown} of ${all.length} · PgUp PgDn Home End scroll · ${keys}` : keys;
	return { w, iw, h: shown + fixed + 3, body: all.slice(top, top + shown), top, total: all.length, controls, hint };
}
// d's lines scrolled by key (pageup, pagedown, home, end) on its sheet; null for any other key. End keeps the last line
// shown at any size (a resize rewraps the lines); a page keeps its first line's row.
export function scrolled(d: Dialog, key: string, sheet: Sheet): Dialog | null {
	const page = sheet.body.length, last = sheet.total - page;
	const top = key === "home" ? 0 : key === "end" ? Infinity : key === "pageup" ? sheet.top - page : key === "pagedown" ? sheet.top + page : null;
	return top === null ? null : { ...d, top: top === Infinity ? top : Math.max(0, Math.min(last, top)) };
}

export type Row =
	| { kind: "project"; key: string; v: ProjectView; open: boolean }
	| { kind: "session"; key: string; v: ProjectView; s: ShellSession }
	| { kind: "note"; key: null; v: ProjectView; text: string; error: boolean };

// A project's last start failure (the supervisor's, or its status's start error), null when it didn't fail or a start
// is wanted again since.
export function failureOf(v: ProjectView): string | null {
	const d = v.loop.desired;
	if (d?.run) return null;
	if (d?.stop === "failed") return typeof d.error === "string" ? d.error : "its last start failed";
	if (v.summary?.loop.key === "failed") return typeof v.loop.observed?.error === "string" ? v.loop.observed.error : "its last start failed";
	return null;
}
export const loopWord = (v: ProjectView): string => (failureOf(v) ? "Failed" : v.summary?.loop.text ?? (v.loop.desired?.run ? "Starting" : "Stopped"));
// today's spend as overview.ts's usd() writes it ("$1.20"; "—" unknown): the number, null when unknown.
const dollars = (text: string | undefined): number | null => (text && /^\$\d+(\.\d+)?$/.test(text) ? Number(text.slice(1)) : null);

// A project row's cells. Slots: regular sessions busy of the loop's slots, then what runs in no regular slot (manual
// Run workers and a boost's temporary slots) as "+N run"; a loop that isn't running shows its saved count. Today: "+"
// when some session's cost is unknown.
export function cellsOf(v: ProjectView): Record<"loop" | "slots" | "ready" | "needs" | "today" | "state", string> {
	const s = v.summary, m = s?.marks;
	const slots = m ? `${m.slots ? `${m.busy}/${m.slots}` : "—"}${m.extra ? ` +${m.extra} run` : ""}` : v.settings.slots === null ? "" : `—/${v.settings.slots}`;
	const today = s ? `${s.today.text}${s.today.partial && s.today.text !== "—" ? "+" : ""}` : "";
	return { loop: loopWord(v), slots, ready: s?.ready == null ? "" : String(s.ready), needs: v.needs.length ? String(v.needs.length) : "", today, state: v.state === "fresh" ? "" : v.state };
}

const sortKey: Record<SortCol, (v: ProjectView) => number | string> = {
	order: (v) => v.settings.order, name: (v) => v.settings.name.toLowerCase(), loop: loopWord,
	slots: (v) => v.summary?.marks?.busy ?? -1, ready: (v) => v.summary?.ready ?? -1, needs: (v) => v.needs.length, today: (v) => dollars(v.summary?.today.text) ?? -1,
};
export function sorted(views: ProjectView[], sort: Sort): ProjectView[] {
	const key = sortKey[sort.col], dir = sort.desc ? -1 : 1;
	return [...views].sort((a, b) => { const x = key(a), y = key(b); return (x < y ? -dir : x > y ? dir : 0) || a.settings.order - b.settings.order; });
}

// The table's rows: each project, its failure (always: it is why Retry is offered), then its sessions unless folded.
export function rowsOf(views: ProjectView[], sort: Sort, folded: string[]): Row[] {
	return sorted(views, sort).flatMap((v): Row[] => {
		const open = !folded.includes(v.id), fail = failureOf(v), sessions = v.summary?.sessions ?? [];
		return [{ kind: "project", key: v.id, v, open },
			...(fail ? [{ kind: "note" as const, key: null, v, text: `Failed to start: ${fail}`, error: true }] : []),
			...(open ? sessions.map((s): Row => ({ kind: "session", key: `${v.id}\t${s.id}`, v, s })) : [])];
	});
}
export const sessionLine = (s: ShellSession) => `${s.issue} ${s.title} · ${s.activity.label} · ${s.origin === "Regular slot" ? "regular slot" : `${s.origin === "Manual Run" ? "Run worker" : "temporary slot"}: no regular slot`}${s.since ? ` · ${s.since}` : ""}`;

export const needRows = (views: ProjectView[]) => views.flatMap((v) => v.needs.map((n) => ({ v, n, key: `${v.id}\t${n.id}` })));
// Every project's Activity, newest first (undated last), keyed by project and row.
export const activityRows = (views: ProjectView[], max = 50): { v: ProjectView; a: ActivityRow; key: string }[] =>
	views.flatMap((v) => v.activity.map((a) => ({ v, a, key: `${v.id}\t${a.id}` }))).sort((x, y) => (y.a.at ?? -Infinity) - (x.a.at ?? -Infinity)).slice(0, max);

// Find: every project's find rows (the project, its sessions, queued and held issues) whose words hold each word typed.
export function found(views: ProjectView[], text: string): { v: ProjectView; f: FindRow }[] {
	const words = text.toLowerCase().split(/\s+/).filter(Boolean);
	return views.flatMap((v) => v.find.map((f) => ({ v, f }))).filter(({ f }) => { const hay = `${f.label} ${f.detail}`.toLowerCase(); return words.every((w) => hay.includes(w)); });
}

// What a Dashboard row or Find result opens in its Project (state.ts arrive reaches it): a session its issue with the
// session's details (a session with no run id only its issue); a request that request; an Activity row its issue, or for
// an approval asked the issue's request still waiting. Feed entries name no Run, so a Run's activity opens its issue,
// whose inspector shows the Run. A project row, Find's project and "more" rows open the project alone.
const sessionGoal = (id: string, issue: string): Goal => (id.startsWith("run ") ? { kind: "session", issue, attempt: id.slice(4) } : { kind: "issue", issue });
export function openOf(views: ProjectView[], rows: Row[], region: Region, key: string): Open | null {
	if (region === "projects") {
		const x = rows.find((t) => t.key === key);
		return !x ? null : { id: x.v.id, goal: x.kind === "session" ? sessionGoal(x.s.id, x.s.issue) : null };
	}
	if (region === "activity") {
		const x = activityRows(views).find((r) => r.key === key), issue = x?.a.issue;
		return !x ? null : { id: x.v.id, goal: !issue ? null : x.a.event === FEED_KIND.approval?.words ? { kind: "need", need: null, issue } : { kind: "issue", issue } };
	}
	const x = needRows(views).find((r) => r.key === key);
	return x ? { id: x.v.id, goal: { kind: "need", need: x.n.id, issue: x.n.issue } } : null;
}
export const findOpen = ({ v, f }: { v: ProjectView; f: FindRow }): Open =>
	({ id: v.id, goal: !f.issue ? null : f.kind === "session" ? sessionGoal(f.id, f.issue) : f.kind === "issue" ? { kind: "issue", issue: f.issue } : null });

// A Dashboard dialog whose project left the registry (an action, a bulk, a reorder, Set up, a start's preview) closes
// rather than act on what is no longer listed: why, with what was typed into it, so nothing typed is lost; null while
// every project it acts on is still listed.
export function orphaned(d: Dialog, listed: (id: string) => boolean): string | null {
	const of = (op: Op | undefined): { id: string; name?: string }[] => !op || op.kind === "add" ? [] : op.kind === "act" ? [op.target] : op.kind === "bulk" ? op.targets : [{ id: op.id, ...("name" in op ? { name: op.name } : {}) }];
	const all = (x: Dialog): { id: string; name?: string }[] => x.kind === "input" ? (x.setup ? [x.setup] : []) : x.kind === "settings" ? [{ id: x.id, name: x.name }] : x.choices.flatMap((c) => [...of(c.op), ...(c.next ? all(c.next) : [])]);
	const names = new Map<string, string>(); // a preview names only its id
	for (const t of all(d)) if (!listed(t.id)) names.set(t.id, t.name ?? names.get(t.id) ?? t.id);
	const gone = [...names.values()];
	if (!gone.length) return null;
	return `${gone.join(", ")} ${gone.length > 1 ? "are" : "is"} no longer registered: ${d.title} closed${d.kind === "input" && d.text ? `; what you typed: ${d.text}` : ""}.`;
}

// The footer's figures across every project: loops running, regular sessions of their slots, what runs in no regular
// slot, today's spend ("+" when some session's cost is unknown) and how many requests need you.
export function footerOf(views: ProjectView[]): string {
	const running = views.filter((v) => ["running", "paused", "draining", "update"].includes(v.summary?.loop.key ?? "")).length; // update: a running loop on older code
	let busy = 0, slots = 0, extra = 0, spend = 0, known = false, partial = false;
	for (const v of views) {
		const m = v.summary?.marks, t = v.summary?.today;
		if (m) { busy += m.busy; slots += m.slots; extra += m.extra; }
		const d = dollars(t?.text);
		if (d !== null) { spend += d; known = true; }
		if (!t || t.partial) partial = true;
	}
	const needs = views.reduce((n, v) => n + v.needs.length, 0);
	return [`${views.length} project${views.length === 1 ? "" : "s"}`, `${running} running`, `${busy}/${slots} busy${extra ? ` +${extra} run` : ""}`,
		`today ${known ? `$${spend.toFixed(2)}${partial ? "+" : ""}` : "—"}`, `${needs} need${needs === 1 ? "s" : ""} you`].join(" · ");
}

const target = (v: ProjectView, action: Action): Target => ({ id: v.id, name: v.settings.name, basis: v.actions[action].basis });
const choice = (v: ProjectView, action: Action, label: string, rest: Partial<Choice>): Choice => ({ label, enabled: v.actions[action].enabled, why: v.actions[action].why, ...rest });
const cancel: Choice = { label: "Cancel", enabled: true, why: null };

// What Stop asks: Stop now (detach: its sessions run on and the next loop picks them up) or Let them finish (drain).
export function stopDialog(v: ProjectView): Dialog {
	const n = v.summary?.sessions.length ?? 0;
	return { kind: "choices", title: `Stop ${v.settings.name}'s loop?`, at: 0,
		lines: [n ? `${n === 1 ? "1 session is" : `${n} sessions are`} running.` : "No session is running."],
		choices: [choice(v, "detach", "Stop now: it exits at once; its sessions keep running and the next start picks them up", { op: { kind: "act", action: "detach", target: target(v, "detach") } }),
			choice(v, "drain", "Let them finish: it starts nothing new and exits once they're done", { op: { kind: "act", action: "drain", target: target(v, "drain") } }), cancel] };
}

// What Start shows before it starts: the host and slots it runs with and what it would launch now (dry: the dry run's
// JSON, or why it couldn't be read). Its Start carries the basis of the view the preview was made for.
export function startDialog(v: ProjectView, dry: unknown, error: string | null): Dialog {
	const lines = [`Host: ${v.settings.host ?? "headless"} · slots: ${v.settings.slots ?? 2} · checkout: ${v.settings.path ?? "missing"}`];
	const d = dry !== null && typeof dry === "object" ? dry as Record<string, unknown> : null;
	if (error || !d) lines.push(`No preview: ${error ?? "the dry run answered nothing"}`);
	else if (typeof d.error === "string") lines.push(`No preview: ${d.error}`);
	else {
		const launch = Array.isArray(d.launch) ? d.launch as Record<string, unknown>[] : [], skipped = Array.isArray(d.skipped) ? d.skipped.length : 0;
		lines.push(launch.length ? `Would launch: ${launch.map((l) => `${String(l.role)} ${String(l.id)}${l.title ? ` ${String(l.title)}` : ""}`).join(", ")}` : "Would launch nothing now.");
		if (skipped) lines.push(`${skipped} other open issue${skipped === 1 ? "" : "s"} skipped (roundhouse --dry-run says why).`);
	}
	const fail = failureOf(v);
	if (fail) lines.push(`The last start failed: ${fail}`);
	return { kind: "choices", title: `${fail ? "Retry" : "Start"} ${v.settings.name}?`, lines, at: 0,
		choices: [choice(v, "start", fail ? "Retry" : "Start", { op: { kind: "act", action: "start", target: target(v, "start") } }), cancel] };
}

// Restart…'s confirmation: the project's menu and the Settings page's restart note open the same one.
export const restartDialog = (v: ProjectView): Dialog => ({ kind: "choices", title: `Restart ${v.settings.name}'s loop?`, at: 0,
	lines: ["It detaches the loop and starts it again on the same host, mode, slots and pause: a paused loop comes back paused.", ...(v.settings.restart ? ["Its settings changed since it started: the restart applies them."] : [])],
	choices: [choice(v, "restart", "Restart", { op: { kind: "act", action: "restart", target: target(v, "restart") } }), cancel] });

// A project's actions, each enabled or not as its view says (why not beside it). Sync now is offered only for a project
// whose read names a source; syncing: a Sync now of it is still running here.
export function menuOf(v: ProjectView, views: ProjectView[], sort: Sort, syncing = false): Dialog {
	const paused = v.actions.resume.enabled;
	const setup = v.summary?.setup ?? null;
	const move = (delta: number): Choice => {
		const why = moveWhy(views, v.id, delta, sort);
		return { label: delta < 0 ? "Move up" : "Move down", enabled: why === null, why, ...(why === null ? { op: moveOp(views, v, delta) } : {}) };
	};
	const wanted = v.loop.desired?.run === true || v.loop.observed?.alive === true;
	const sync = v.summary?.sync ?? null, dir = v.settings.path;
	const syncWhy = syncing ? "a sync of it is running" : dir === null ? "its checkout is missing" : null;
	return { kind: "choices", title: v.settings.name, at: 0, lines: [`${loopWord(v)} · ${v.settings.path ?? "checkout missing"}`],
		choices: [
			choice(v, "start", failureOf(v) ? "Retry…" : "Start…", { op: { kind: "preview", id: v.id } }),
			paused ? choice(v, "resume", "Resume", { op: { kind: "act", action: "resume", target: target(v, "resume") } }) : choice(v, "pause", "Pause", { op: { kind: "act", action: "pause", target: target(v, "pause") } }),
			choice(v, "restart", "Restart…", { next: restartDialog(v) }),
			{ label: "Stop…", enabled: v.actions.drain.enabled || v.actions.detach.enabled, why: v.actions.drain.why, next: stopDialog(v) },
			{ label: "Set up…", enabled: setup !== null && v.settings.path !== null, why: setup ? "its checkout is missing" : "it is set up",
				...(setup && v.settings.path ? { next: setupDialog(v, setup, v.settings.path) } : {}) },
			{ label: "Project settings…", enabled: true, why: null, op: { kind: "settings", id: v.id, name: v.settings.name } },
			...(sync ? [{ label: `Sync now · ${sync.text}`, enabled: syncWhy === null, why: syncWhy, ...(dir !== null && !syncing ? { op: { kind: "sync" as const, id: v.id, name: v.settings.name, dir } } : {}) }] : []),
			move(-1), move(1),
			{ label: "Remove…", enabled: !wanted, why: wanted ? "its loop runs or is kept running: stop it first" : null,
				next: { kind: "choices", title: `Remove ${v.settings.name} from the list?`, at: 0, lines: ["Its state dir and history stay; roundhouse projects add lists it again. Nothing is deleted."],
					choices: [{ label: "Remove", enabled: true, why: null, op: { kind: "remove", id: v.id, name: v.settings.name } }, cancel] } },
			cancel,
		] };
}

// Set up's form, bound to the project's id and the checkout its view shows: the command refuses a checkout that isn't
// that project's any more (./actions.ts). text: the check to start from; refused: why the last submit was refused.
export function setupDialog(v: ProjectView, setup: { check: string; project: string }, dir: string, text = setup.check, refused: string | null = null): Dialog {
	return { kind: "input", purpose: "setup", title: `Set up ${v.settings.name}`, text, at: 0, setup: { id: v.id, name: v.settings.name, dir, project: setup.project },
		lines: [...(refused ? [`Not set up: ${refused}`, "Your check is kept: check the folder below, then press Enter to try again, or Esc."] : []),
			`Writes .roundhouse/config.json in ${dir} with this check and binds it to Kata project ${setup.project}, as one commit on main (roundhouse projects setup).`,
			"If it fails: roundhouse doctor in the checkout says why; roundhouse init --reconnect <uuid> or --new recovers a moved identity.", "The check command:"] };
}

// Project settings… on a registry member as projects.list answered it at revision: its display name (empty: none, the
// folder's name is shown), checkout, saved slots (2 when none is saved) and host preference. edits: what the user changed
// on an earlier form, kept over the member's values now; refused: why that form's save was refused.
export interface Member { shown: string; name: string | null; path: string | null; slots: number | null; host: string | null }
export function settingsDialog(id: string, m: Member, revision: number, edits: Partial<Settings> = {}, refused: string | null = null): Dialog {
	const was: Settings = { name: m.name ?? "", path: m.path ?? "", slots: m.slots ?? 2, host: m.host === "tern" || m.host === "headless" ? m.host : "none" };
	return { kind: "settings", title: `${m.shown} · Project settings`, id, name: m.shown, revision, was, draft: { ...was, ...edits }, at: 0,
		lines: [...(refused ? [`Not saved: ${refused}`, "Your edits are kept, over the settings the registry has now: Enter tries again, Esc drops them."] : []),
			"An empty name shows the checkout folder's name. Slots apply to a running loop at once; the host to its next start.",
			"A new checkout path must be this project's checkout, moved (it holds the project's identity): nothing is moved."] };
}
// The form's rows in FIELDS order; the focused text field shows the cursor.
export function settingsRows(d: Dialog & { kind: "settings" }): string[] {
	const f = d.draft, at = FIELDS[d.at], cur = (k: string) => (at === k ? "▏" : "");
	return [`Display name  > ${f.name}${cur("name")}${f.name ? "" : " (none: the folder's name)"}`, `Checkout      > ${f.path}${cur("path")}`,
		`Regular slots ‹ ${f.slots} ›`, `Host          ‹ ${f.host === "none" ? "none: the start's default" : f.host} ›`, "Save", "Cancel"];
}
export const editsOf = (d: { was: Settings; draft: Settings }): Partial<Settings> =>
	Object.fromEntries(Object.entries(d.draft).filter(([k, x]) => d.was[k as keyof Settings] !== x)) as Partial<Settings>;
// What `roundhouse projects set` is asked for the edits: an emptied name clears it, an emptied path changes nothing.
export function settingsFlags(e: Partial<Settings>): string[] {
	return [...(e.name === undefined ? [] : e.name.trim() ? ["--display-name", e.name.trim()] : ["--clear-name"]),
		...(e.path?.trim() ? ["--path", e.path.trim()] : []), ...(e.slots === undefined ? [] : ["--slots", String(e.slots)]), ...(e.host === undefined ? [] : ["--host", e.host])];
}

// Reordering moves a project one place in the registry's order, so only that sort shows where it lands.
export function moveWhy(views: ProjectView[], id: string, delta: number, sort: Sort): string | null {
	if (sort.col !== "order" || sort.desc) return "the list is sorted: sort by order (s) to reorder";
	const order = sorted(views, sort).map((v) => v.id), at = order.indexOf(id) + delta;
	return at < 0 ? "it is first" : at >= order.length ? "it is last" : null;
}
export function moveOp(views: ProjectView[], v: ProjectView, delta: number): Op {
	const order = sorted(views, { col: "order", desc: false }).map((x) => x.id);
	return { kind: "move", id: v.id, name: v.settings.name, to: order.indexOf(v.id) + delta, order };
}

// All loops: start, restart or stop every project that action is enabled for now, previewed as exactly those projects,
// each acted on with the basis shown here (one that changed since is refused stale, never swapped for another). Each is
// named with its id's first 8 (and its checkout when another project shares its name); a start or restart says the host
// and slots it runs with, as `roundhouse start|restart --all` computes them.
export function allDialog(views: ProjectView[]): Dialog {
	const slots = (n: number) => `${n} slot${n === 1 ? "" : "s"}`;
	const launch = (v: ProjectView, action: Action) => {
		const d = v.loop.desired;
		if (action === "start") return ` · on host ${v.settings.host ?? "headless"}, ${slots(v.settings.slots ?? 2)}`;
		if (action !== "restart" || !d) return "";
		const host = typeof d.host === "string" ? d.host : v.settings.host ?? "headless";
		return ` · on host ${host}, ${d.mode === "runs" ? "its saved Runs alone" : `${slots(v.settings.slots ?? (typeof d.slots === "number" ? d.slots : 2))}${d.paused === true ? ", paused" : ""}`}`;
	};
	const set = (action: Action, only: (v: ProjectView) => boolean = () => true) => views.filter((v) => v.actions[action].enabled && only(v)).map((v) => {
		const twin = views.some((x) => x !== v && x.settings.name === v.settings.name);
		const name = `${v.settings.name} (${v.id.slice(0, 8)})${twin ? ` · ${v.settings.path ?? "checkout missing"}` : ""}`;
		return { target: { ...target(v, action), name }, line: `${name}${launch(v, action)}` };
	});
	const preview = (action: Action, label: string, extra: Choice[] = [], only?: (v: ProjectView) => boolean): Choice => {
		const shown = set(action, only), targets = shown.map((x) => x.target);
		return { label: `${label} (${targets.length})`, enabled: targets.length > 0, why: targets.length ? null : `no project can ${action === "drain" ? "stop" : action} now`,
			next: { kind: "choices", title: `${label}: exactly these ${targets.length}?`, at: 0, lines: shown.map((x) => x.line),
				choices: [{ label: `${label} (${targets.length})`, enabled: true, why: null, op: { kind: "bulk", action, label, targets } }, ...extra, cancel] } };
	};
	const stopNow = set("detach").map((x) => x.target), outdated = (v: ProjectView) => v.summary?.update === true;
	return { kind: "choices", title: "All loops", at: 0, lines: ["Each acts on the projects listed in its preview, one at a time; the results are shown per project."],
		choices: [preview("start", "Start all"), preview("restart", "Restart all"), ...(views.some(outdated) ? [preview("restart", "Restart outdated", [], outdated)] : []),
			preview("drain", "Stop all, letting sessions finish", [{ label: `Stop all now instead (${stopNow.length})`, enabled: stopNow.length > 0, why: null, op: { kind: "bulk", action: "detach", label: "Stop all now", targets: stopNow } }]), cancel] };
}

// Update available: the loops that run older code than what is installed now (the install is done; each runs the new code
// from its next start), null when none does. Restarting them is All loops → Restart outdated, or Restart… on each.
export function updateLine(views: ProjectView[]): string | null {
	const old = views.filter((v) => v.summary?.update === true), n = old.length;
	return n ? `Update installed, nothing left to install · ${n} loop${n === 1 ? " still runs" : "s still run"} the old code (${old.map((v) => v.settings.name).join(", ")}): restart ${n === 1 ? "it" : "them"} with A → Restart outdated, or Restart… on each` : null;
}

// A bulk's results, per project in the order acted on: a title with how many it was done to, a first line naming every
// one it wasn't (so a refusal anywhere in a long list shows without scrolling), then each with its outcome.
export function resultsDialog(label: string, past: string, out: { name: string; error: string | null }[]): Dialog {
	const not = out.filter((x) => x.error !== null);
	return { kind: "choices", title: `${label}: results, ${out.length - not.length} of ${out.length} ${past}`, at: 0,
		lines: [not.length ? `Not ${past} (${not.length}): ${not.map((x) => x.name).join(", ")}` : `Every one ${past}.`,
			...out.map((x) => (x.error === null ? `${x.name}: ${past}` : `${x.name}: not ${past}: ${x.error}`))],
		choices: [{ label: "Close", enabled: true, why: null }] };
}

export const addDialog = (): Dialog => ({ kind: "input", purpose: "add", title: "Add project", text: "", at: 0, lines: ["The folder of a checkout (~ and relative paths expand). A worktree adds its main checkout. Adding starts no loop."] });
export const findDialog = (): Dialog => ({ kind: "input", purpose: "find", title: "Find", text: "", at: 0, lines: [] });
