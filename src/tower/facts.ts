// The facts every tower feature reads about one repo, decided once per answer (repoFacts): which status read is drawn
// (fresh, kept or none), whether it is stale or partial, the loop's state, which sessions wait for input and for what, the
// verification slots, main's state and each issue's title. The feature modules (overview.ts, sessions.ts, needs.ts,
// feed.ts, window.ts) build their parts of towerView's answer from these and never re-derive them. Pure: no file,
// process, clock or environment read; what those know comes in on the repo (src/tower/collect.ts) and towerView's ctx.
import { isObject } from "../config/load.ts";
import { homePath } from "../runtime/platform.ts";
import { ago } from "../runtime/time.ts";
import { inLine, MAIN_CHECK, repoPrefix, verifyHeld, verifyTime } from "../publish/checks.ts";
import type { Holder, SlotRecord, VerifyState, Waiting } from "../publish/checks.ts";
import type { ClearPlan, LogRecord, OmpUsage } from "../loop/records.ts";
import type { FeedEntry } from "../status/feed.ts";
import type { Reported } from "../status/reported.ts";
import type { Target } from "./sessions.ts";
import type { Board, IssueRow } from "./issues.ts";

// What the tower reads, as its modules draw it. A status read and a run record are the status command's contract
// (docs/cli.md), a Repo is collect.ts's: the fields below are what towerView consumes, every other one is ignored.
// agents maps a Tern pane id to the state Tern reports for it (working, waiting_input, idle, exited).
export type Agents = Record<string, string>;
export interface Step { name: string; target?: string; intent?: string; at?: number; ok?: boolean; ms?: number; note?: string }
export interface Steps { count: number; current?: Step | null; recent: Step[] }
// A live row of status's active and pending (start in ms; the loop's run record with what status adds: the tab's reported state,
// its steps, the watch's alert, why a blocked run is blocked and how to clear it).
export interface ActiveRun {
	runId: string; id: string; title?: string | null; role?: string | null; state?: string; tab?: string | null; start: number; alert?: string | null; reason?: string | null;
	clear?: ClearPlan | null; lockPending?: string | null; scope?: string | null; session?: string; cause?: string | null; reported?: Reported | null; omp?: OmpUsage | null; steps?: Steps | null;
	model?: string | null; modelRole?: string | null; resolved?: string | null; fallback?: string | null; wt?: string | null; end?: undefined;
}
// A finished session's line (status's recent, issues[id]): the log record with its publication.
export type LogRow = LogRecord & { runId: string; id: string; publish?: { push?: string } | null };
// roundhouse verify's state (src/publish/checks.ts), and the precheck's own line.
export type Verify = Pick<VerifyState, "concurrent" | "holders" | "waiting"> & { common?: string | null };
export interface MergeEntry { id: string; title?: string; state?: string; wait?: string; kind?: string; checking?: boolean; pr?: { number?: number; url?: string }; approvers?: string[] }
export interface RunScope {
	id: string; issue: string; kind?: string; batch?: boolean; members?: string[]; stopping?: boolean; paused?: boolean; revision?: number; workers?: number;
	plan?: { root?: boolean; base?: string; branch?: string; publish?: string }; models?: { generator?: string | null; evaluator?: string | null };
	outcome?: { status?: string; reason?: string }; publication?: { state?: string }; spend?: { usd?: number; unknown?: number }; ended?: string;
}
export interface Wait { id: string; with?: string; withTitle?: string; why?: string; title?: string }
export interface Boost { slots: number; starts: { id: string; title?: string; role?: string }[]; waits?: Wait[]; plan?: unknown }
export interface Source { at?: number; ok?: boolean; error?: string }
export interface Budget { spentText: string; limit?: number | null; limitText: string; state: string }
export interface Waiter { id: string; title?: string; why?: string }
export interface Status {
	active: ActiveRun[]; pending: ActiveRun[]; main: { status?: string; repair?: { issue?: string } };
	recent?: LogRow[]; waitingOnYou?: Waiter[]; slots?: number | null; running?: boolean | null; draining?: boolean; paused?: boolean; continuous?: boolean;
	pid?: number; run?: number; session?: string; hash?: string; settingsChanged?: boolean | null; startError?: { at?: number; error?: unknown }; checking?: string; verify?: VerifyState;
	precheck?: { holders: Holder[]; waiting: Waiting[] }; runs?: RunScope[]; endedRuns?: RunScope[]; merging?: MergeEntry[]; boost?: Boost; waits?: Wait[];
	source?: Source; budget?: { issues?: Record<string, Budget> }; issues?: Record<string, LogRow[]>; unpushed?: { sha: string; remote?: string; push?: string }[];
	config?: { effective?: unknown }; unreadable?: string[]; error?: string;
}
// A status as repoFacts draws it: its lists cleaned (rowsOf) and slots a count or null.
export interface ReadStatus extends Status { recent: LogRow[]; waitingOnYou: Waiter[]; slots: number | null }
// A roundhouse waiting entry (src/issues/reply.ts); ask and proposal are checked where they are read (needs.ts).
export interface WaitingEntry {
	id: string; title?: string; uid?: string; question?: { author?: string; at?: string; body?: string }; ask?: unknown; reason?: { body?: string };
	why?: string; hold?: string; source?: string; proposal?: unknown;
}
export interface Setup { check: string; project: string; bound: boolean }
// towerView's repo entry (src/tower/tower-view.ts says what each field is). status, last.status and waiting are what the
// command printed: repoFacts checks them (isStatus, rowsOf) before anything draws them.
export interface Repo {
	dir: string; name: string; dirs?: string[]; status?: unknown; error?: string | null; last?: { at: number; status: unknown } | null; worktrees?: string; evidence?: string[];
	liveWorktrees?: string[]; waiting?: unknown; waitingError?: string | null; listed?: boolean; setup?: Setup | null; wanted?: boolean; update?: boolean; feed?: FeedEntry[];
	issues?: IssueRow[] | null; issuesError?: string | null; board?: Board;
}

// What a facts' checks say: tone, hold and wait lines per session and for main (checksOf).
export interface Checks {
	tone: (r: SlotRecord) => string; holdText: (h: SlotRecord) => string; waitText: (w: Waiting) => string;
	sessionWait: (r: { session?: string }) => Waiting | undefined; sessionHold: (r: { session?: string }) => Holder | undefined;
	mainHold: Holder | undefined; mainWait: Waiting | null | undefined; attempt: (r: { session?: string }) => "running" | "waiting" | null;
}
export interface MainState { word: string; line: { t: string; s: string }; repair: string | undefined; tone: string }
export interface Cell { dot: string; text: string }
// The facts of one repo (repoFacts). Without a read (s null) a repo has only what its entry and error say.
export interface FactsBase {
	repo: Repo; dir: string; name: string; dirs: string[]; listed: boolean; setup: Setup | null; wanted: boolean; update: boolean; fresh: Status | null; error: string | null | undefined;
	partial: boolean; stale: boolean; staleAt: number | null; staleLine: string | null; dim: boolean; failedStart: { at?: number; error?: unknown } | null; canStart: boolean;
	runsOnly: boolean; loopState: string; staleText: (t: string) => string; stateCell: Cell; unreadAll: string | null; cant: string | null; waiting: WaitingEntry[];
	titles: Map<string, string>; entries: (FeedEntry & { level: string })[]; inputs: Map<ActiveRun, string>; needs: (r: ActiveRun) => boolean;
}
export interface UnreadFacts extends FactsBase { s: null }
export interface ReadFacts extends FactsBase { s: ReadStatus; active: ActiveRun[]; checks: Checks; main: MainState }
export type Facts = UnreadFacts | ReadFacts;
// towerView's ctx: what every feature reads beside the facts. asked is what each waiting agent asked, by pane; targets (by row id)
// is what sessions.ts and needs.ts fill in.
export interface Ctx { now: number; agents: Agents; asked: Record<string, string>; home: string; targets: Record<string, Target> }

// A check held or waited on past this is drawn in warning.
export const CHECK_WARNING = 15 * 60_000;
// A loop state's dot (the state badge's tone).
export const LOOP_DOT: Record<string, string> = { running: "success", paused: "warning", draining: "warning", stopped: "muted", failed: "error", "not set up": "warning", starting: "info", unknown: "muted", error: "error", "update ready": "warning" };
// What a session's alert from the loop's watch says, and its state while the watch alerts.
export const ALERT_WHY: Record<string, string> = { approval: "wants approval for a tool in its tab", stuck: "looks stuck: no activity from its agent for a while", provider: "its model provider keeps failing: omp has retried it for a while" };
// A budget state's tone (status budget's run and issue states).
export const BUDGET_TONE: Record<string, string> = { "no limit": "muted", ok: "muted", "running past": "warning", reached: "warning", over: "error" };
export const WAITING_WHY = "waiting in its tab: open it to see what for";

// Why a status --json read can't be drawn (null when it can): towerView reads active, pending and main without checks, so a
// repo on an older or newer roundhouse, or a hand-edited file, costs its own section rather than the whole block.
export const statusShapeError = (s: unknown): string | null => {
	const o = isObject(s) ? s : {};
	const bad = ["active", "pending"].filter((k) => !Array.isArray(o[k]));
	if (!o.main || typeof o.main !== "object") bad.push("main");
	return bad.length ? `roundhouse status --json has no usable ${bad.join(", ")}` : null;
};
export const isStatus = (s: unknown): s is Status => statusShapeError(s) === null;
// A list of run records or issues as towerView draws them: what isn't a list is none, and an element that isn't an object with
// an id is dropped, so one bad row costs only itself.
// shortcut: T is the producer's contract (status, waiting); only the id is checked here, each reader tolerates the other fields missing.
export const rowsOf = <T extends { id: unknown }>(v: unknown): T[] => (Array.isArray(v) ? v.filter((r): r is T => isObject(r) && r.id != null) : []);
// The state Tern reports for a run's tab (undefined: no tab, or no agent listed there).
export const paneState = (agents: Agents, tab: string | null | undefined): string | undefined => (tab == null ? undefined : agents[tab]);
// The id of the live ask a session's agent reported (omp's), null without one: its state file is the session's own, so it is checked here.
export const askIdOf = (r: { reported?: Reported | null }): string | null => {
	const ask = r.reported?.ask;
	return isObject(ask) && typeof ask.id === "string" && ask.id ? ask.id : null;
};
// The status a repo's entry holds: its fresh read, else the kept one; null with neither or one of the wrong shape.
export const statusOf = (repo: Repo): Status | null => {
	const s = repo.status ?? repo.last?.status;
	return isStatus(s) ? s : null;
};

// An issue's evidence folder (its worktree's .evidence/<id>), and the base of every target an action names: its repo's
// main checkout (where `kata ui <id>` runs), the issue, its Tern pane while a session runs, the folder and whether
// it is one (the repo's `evidence`: the ids collect.ts found a folder for).
export const evidenceAt = (repo: Repo, id: string): string => `${repo.worktrees ?? `${repo.dir}/.worktrees`}/${id}/.evidence/${id}`;
export const hasEvidence = (repo: Repo, id: string): boolean => Array.isArray(repo.evidence) && repo.evidence.includes(id);
export const targetBase = (repo: Repo, id: string, pane?: number | null) => ({ dir: repo.dir, id, pane: pane ?? null, evidence: evidenceAt(repo, id), hasEvidence: hasEvidence(repo, id) });
// The evidence folder an issue's row offers ({ path, shown }), null without one.
export const evidenceOf = (repo: Repo, home: string) => (id: string): { path: string; shown: string } | null => {
	const path = evidenceAt(repo, id);
	return hasEvidence(repo, id) ? { path, shown: homePath(path, home) } : null;
};

// One repo's facts (see the header), from towerView's repo entry (src/tower/tower-view.ts says its fields) and ctx { now,
// agents }. s is the read drawn (fresh, else the kept one; null with neither), its lists cleaned (rowsOf); dim: true while
// what's drawn isn't live (stale or partial), so its dots are muted. With s, also active (its sessions, those needing you
// first, then oldest), checks (checksOf) and main (mainOf).
export function repoFacts(repo: Repo, { now, agents }: { now: number; agents: Agents }): Facts {
	const { dir, name, dirs = [dir], status: freshRead, last = null, error: readError, waiting: w = null, waitingError = null, listed = false, setup = null, wanted = false, feed = [], update = false } = repo;
	// a status (fresh or kept) of the wrong shape is no read at all: the repo shows as an error section, as for `error`
	const badFresh = freshRead ? statusShapeError(freshRead) : null, badLast = last?.status ? statusShapeError(last.status) : null;
	const fresh = isStatus(freshRead) ? freshRead : null, error = readError ?? badFresh ?? (fresh ? null : badLast);
	const entries = (Array.isArray(feed) ? feed.filter((e) => e && typeof e === "object") : []).map((e): FeedEntry & { level: string } => (typeof e.level === "string" ? { ...e, level: e.level } : { ...e, level: "info" }));
	const read = fresh ?? (isStatus(last?.status) ? last.status : null);
	// the shape statusShapeError can't check: the lists' elements, and slots that isn't a count
	const s: ReadStatus | null = read && { ...read, active: rowsOf<ActiveRun>(read.active), pending: rowsOf<ActiveRun>(read.pending), recent: rowsOf<LogRow>(read.recent), waitingOnYou: rowsOf<Waiter>(read.waitingOnYou),
		slots: typeof read.slots === "number" && Number.isFinite(read.slots) ? read.slots : null };
	const partial = Boolean(fresh && (error || fresh.unreadable?.length));
	// What a session whose agent Tern lists as waiting_input waits for, from the state its omp reported (omp/extensions/roundhouse.ts), by
	// run record: ask (a live omp ask: free text answers it), approval (a tool's), or unknown (a dialog, a read that isn't
	// fresh and whole, an omp that reports no ask). Only ask is answered from here, never inferred from a stale read.
	const inputs = new Map<ActiveRun, string>(), trusted = Boolean(fresh) && !partial;
	for (const r of s?.active ?? []) if (paneState(agents, r.tab) === "waiting_input") {
		inputs.set(r, !trusted ? "unknown" : r.reported?.state === "waiting_input" && askIdOf(r) ? "ask" : r.reported?.state === "waiting_approval" ? "approval" : "unknown");
	}
	const staleAt = !fresh && s && last ? last.at : null;
	const stale = staleAt !== null, staleLine = stale ? `stale · updated ${ago(now, staleAt, { secs: true })}` : null;
	// a stopped, unwanted loop whose last start failed (status startError, kept only while no loop runs): its own state,
	// Retry in Start's place, a toast, and the block's error status
	const failedStart = !wanted && s?.running === false && s.startError ? s.startError : null;
	// a loop with its continuous scheduling off runs only saved Runs (run --issue, --epic, --runs): the project's loop is
	// stopped as far as its own scheduling goes, and Start (the host detaches that loop first) turns scheduling on
	const runsOnly = Boolean(s?.running && s.continuous === false);
	// Start: a listed, set-up project whose loop is known to be stopped and that the plugin isn't starting
	// (wanted: it keeps the loop running, so a stopped one is about to start).
	const canStart = listed && !setup && !error && !wanted && (s ? s.running === false || runsOnly : true);
	const loopState = runsOnly ? (wanted ? "starting" : "stopped") : s?.running ? (s.draining ? "draining" : s.paused ? "paused" : "running") : s?.running === null ? "unknown"
		: error ? "error" : setup ? "not set up" : wanted ? "starting" : failedStart ? "failed" : "stopped";
	const dim = stale || partial;
	const staleText = (t: string) => (dim ? `${t} (${stale ? "stale" : "partial"})` : t);
	const stateCell = { dot: dim ? "muted" : LOOP_DOT[loopState], text: staleText(loopState) };
	// no fresh read: Needs you has one unknown row for it, never its stale rows or an all-clear; a partial read or a failed
	// waiting list adds one beside what was read (cant: what it says)
	const unread = "Unreadable state: ";
	const unreadAll = !fresh && error ? error.split("\n")[0] : null;
	const cant = unreadAll ?? (partial ? (error ? error.split("\n")[0] : `${unread}${fresh?.unreadable?.[0]}`) : waitingError ? `Can't list what's waiting on you: ${waitingError}` : null);
	const waiting = rowsOf<WaitingEntry>(w);
	// what this repo's reads call each issue: Needs you and Feed rows and the toasts name an issue by it
	const titles = new Map<string, string>([...(s?.recent ?? []), ...(s?.active ?? []), ...(s?.pending ?? []), ...(s?.waitingOnYou ?? []), ...waiting].flatMap((r) => (r.title ? [[r.id, r.title] as const] : [])));
	const needs = (r: ActiveRun) => !!r.alert || paneState(agents, r.tab) === "waiting_input";
	const f: FactsBase = { repo, dir, name, dirs, listed, setup, wanted, update, fresh, error, partial, stale, staleAt, staleLine, dim, failedStart, canStart, runsOnly, loopState, staleText, stateCell,
		unreadAll, cant, waiting, titles, entries, inputs, needs };
	if (!s) return { ...f, s };
	const active = [...s.active].sort((a, b) => Number(!needs(a)) - Number(!needs(b)) || a.start - b.start);
	const checks = checksOf(s, now);
	return { ...f, s, active, checks, main: mainOf(s, checks) };
}

// roundhouse verify's checks as a repo's read gives them: a session's state (its wait or hold), main's, and attempt(r):
// where an active run's own session is in this repo's lines, the check's or the precheck's: "running", "waiting" or
// null; never another repo's record, nor one with no session (a check run by hand or the main check).
function checksOf(s: ReadStatus, now: number): Checks {
	const verify: Verify = s.verify ?? { concurrent: 1, holders: [], waiting: [] }, holders = verify.holders, common = verify.common ?? "";
	const elapsed = (r: SlotRecord) => Math.max(0, now - r.since);
	const tone = (r: SlotRecord) => (elapsed(r) > CHECK_WARNING ? "warning" : "info");
	const own = (r: SlotRecord) => !repoPrefix(r, common);
	const short = (r: SlotRecord) => `${repoPrefix(r, common)}${r.issue ?? r.for}`;
	const held = verifyHeld(verify, (h) => `${short(h)} (${verifyTime(h, now)})`);
	const holdText = (h: SlotRecord) => `runs the check · ${verifyTime(h, now)}`;
	const waitText = (w: Waiting) => `waits for the check, ${inLine(w.position)} · ${verifyTime(w, now)} · ${held}`;
	const sessionWait = (r: { session?: string }) => verify.waiting.find((w) => w.session && w.session === r.session);
	const sessionHold = (r: { session?: string }) => holders.find((h) => h.session && h.session === r.session);
	const mainHold = holders.find((h) => !h.session && h.for === MAIN_CHECK && own(h));
	const mainWait = s.checking ? verify.waiting.find((w) => !w.session && w.for === MAIN_CHECK && own(w)) : null;
	const pre = s.precheck ?? { holders: [], waiting: [] };
	const mine = (r: { session?: string }, list: SlotRecord[]) => r.session != null && list.some((x) => x.session === r.session && own(x));
	const attempt = (r: { session?: string }) => (mine(r, [...holders, ...pre.holders]) ? "running" : mine(r, [...verify.waiting, ...pre.waiting]) ? "waiting" : null);
	return { tone, holdText, waitText, sessionWait, sessionHold, mainHold, mainWait, attempt };
}

// main's state: word (checking, failing, ok or not verified), its line ({ t, s }), tone and repair issue.
function mainOf(s: ReadStatus, c: Checks): MainState {
	const repair = s.main.repair?.issue;
	const [word, line]: [string, { t: string; s: string }] = c.mainHold ? ["checking", { t: `main · ${c.holdText(c.mainHold)}`, s: c.tone(c.mainHold) }]
		: c.mainWait ? ["checking", { t: `main ${c.waitText(c.mainWait)}`, s: c.tone(c.mainWait) }]
		: s.checking ? ["checking", { t: `checking ${s.checking.slice(0, 8)}`, s: "info" }]
		: repair || s.main.status === "fail" ? ["failing", { t: `main failing${repair ? ` · repair ${repair}` : ""}`, s: "error" }]
		: s.main.status === "ok" ? ["ok", { t: "main ✓ ok", s: "success" }] : ["not verified", { t: "main not verified", s: "muted" }];
	const tones: Record<string, string> = { failing: "error", ok: "success", checking: "info" };
	return { word, line, repair, tone: tones[word] ?? "muted" };
}
