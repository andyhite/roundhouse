// The facts every tower feature reads about one repo, decided once per answer (repoFacts): which status read is drawn
// (fresh, kept or none), whether it is stale or partial, the loop's state, which sessions wait for input and for what, the
// verification slots, main's state and each issue's title. The feature modules (overview.js, sessions.js, needs.js,
// feed.js, window.js) build their parts of towerView's answer from these and never re-derive them. Pure: no file,
// process, clock or environment read; what those know comes in on the repo (src/tower/collect.js) and towerView's ctx.
import { homePath } from "../runtime/platform.js";
import { ago } from "../runtime/time.js";
import { inLine, MAIN_CHECK, repoPrefix, verifyHeld, verifyTime } from "../publish/checks.js";

// A check held or waited on past this is drawn in warning.
export const CHECK_WARNING = 15 * 60_000;
// A loop state's dot (the state badge's tone).
export const LOOP_DOT = { running: "success", paused: "warning", draining: "warning", stopped: "muted", failed: "error", "not set up": "warning", starting: "info", unknown: "muted", error: "error", "update ready": "warning" };
// What a session's alert from the loop's watch says, and its state while the watch alerts.
export const ALERT_WHY = { approval: "wants approval for a tool in its tab", stuck: "looks stuck: no activity from its agent for a while", provider: "its model provider keeps failing: omp has retried it for a while" };
// A budget state's tone (status budget's run and issue states).
export const BUDGET_TONE = { "no limit": "muted", ok: "muted", "running past": "warning", reached: "warning", over: "error" };
export const WAITING_WHY = "waiting in its tab: open it to see what for";

// Why a status --json read can't be drawn (null when it can): towerView reads active, pending and main without checks, so a
// repo on an older or newer roundhouse, or a hand-edited file, costs its own section rather than the whole block.
export const statusShapeError = (s) => {
	const bad = ["active", "pending"].filter((k) => !Array.isArray(s?.[k]));
	if (!s?.main || typeof s.main !== "object") bad.push("main");
	return bad.length ? `roundhouse status --json has no usable ${bad.join(", ")}` : null;
};
// A list of run records or issues as towerView draws them: what isn't a list is none, and an element that isn't an object with
// an id is dropped, so one bad row costs only itself.
export const rowsOf = (v) => (Array.isArray(v) ? v.filter((r) => r && typeof r === "object" && r.id != null) : []);

// An issue's evidence folder (its worktree's .evidence/<id>), and the base of every target an action names: its repo's
// main checkout (where `kata ui <id>` runs), the issue, its Tern pane while a session runs, the folder and whether
// it is one (the repo's `evidence`: the ids collect.js found a folder for).
export const evidenceAt = (repo, id) => `${repo.worktrees ?? `${repo.dir}/.worktrees`}/${id}/.evidence/${id}`;
export const hasEvidence = (repo, id) => Array.isArray(repo.evidence) && repo.evidence.includes(id);
export const targetBase = (repo, id, pane) => ({ dir: repo.dir, id, pane: pane ?? null, evidence: evidenceAt(repo, id), hasEvidence: hasEvidence(repo, id) });
// The evidence folder an issue's row offers ({ path, shown }), null without one.
export const evidenceOf = (repo, home) => (id) => {
	const path = evidenceAt(repo, id);
	return hasEvidence(repo, id) ? { path, shown: homePath(path, home) } : null;
};

// One repo's facts (see the header), from towerView's repo entry (src/tower/tower-view.js says its fields) and ctx { now,
// agents }. s is the read drawn (fresh, else the kept one; null with neither), its lists cleaned (rowsOf); dim: true while
// what's drawn isn't live (stale or partial), so its dots are muted. With s, also active (its sessions, those needing you
// first, then oldest), checks (checksOf) and main (mainOf).
export function repoFacts(repo, { now, agents }) {
	const { dir, name, dirs = [dir], status: freshRead, last = null, error: readError, waiting: w = null, waitingError = null, listed = false, setup = null, wanted = false, feed = [], update = false } = repo;
	// a status (fresh or kept) of the wrong shape is no read at all: the repo shows as an error section, as for `error`
	const badFresh = freshRead ? statusShapeError(freshRead) : null, badLast = last?.status ? statusShapeError(last.status) : null;
	const fresh = badFresh ? null : freshRead, error = readError ?? badFresh ?? (fresh ? null : badLast);
	const entries = (Array.isArray(feed) ? feed.filter((e) => e && typeof e === "object") : []).map((e) => (typeof e.level === "string" ? e : { ...e, level: "info" }));
	const read = fresh ?? (badLast ? null : last?.status) ?? null;
	// the shape statusShapeError can't check: the lists' elements, and slots that isn't a count
	const s = read && { ...read, active: rowsOf(read.active), pending: rowsOf(read.pending), recent: rowsOf(read.recent), waitingOnYou: rowsOf(read.waitingOnYou), slots: Number.isFinite(read.slots) ? read.slots : null };
	const partial = Boolean(fresh && (error || fresh.unreadable?.length));
	// What a session whose agent Tern lists as waiting_input waits for, from the state its omp reported (omp/extensions/one-shot.js), by
	// run record: ask (a live omp ask: free text answers it), approval (a tool's), or unknown (a dialog, a read that isn't
	// fresh and whole, an omp that reports no ask). Only ask is answered from here, never inferred from a stale read.
	const inputs = new Map(), trusted = Boolean(fresh) && !partial;
	for (const r of s?.active ?? []) if (agents[r.tab] === "waiting_input") {
		inputs.set(r, !trusted ? "unknown" : r.reported?.state === "waiting_input" && r.reported.ask?.id ? "ask" : r.reported?.state === "waiting_approval" ? "approval" : "unknown");
	}
	const staleAt = !fresh && s ? last.at : null;
	const stale = staleAt !== null, staleLine = stale ? `stale · updated ${ago(now, staleAt, { secs: true })}` : null;
	// a stopped, unwanted loop whose last start failed (status startError, kept only while no loop runs): its own state,
	// Retry in Start's place, a toast, and the block's error status
	const failedStart = !wanted && s?.running === false && s.startError ? s.startError : null;
	// Start: a listed, set-up project whose loop is known to be stopped and that the plugin isn't starting
	// (wanted: it keeps the loop running, so a stopped one is about to start).
	const canStart = listed && !setup && !error && !wanted && (s ? s.running === false : true);
	const loopState = s?.running ? (s.draining ? "draining" : s.paused ? "paused" : "running") : s?.running === null ? "unknown"
		: error ? "error" : setup ? "not set up" : wanted ? "starting" : failedStart ? "failed" : "stopped";
	const dim = stale || partial;
	const staleText = (t) => (dim ? `${t} (${stale ? "stale" : "partial"})` : t);
	const stateCell = { dot: dim ? "muted" : LOOP_DOT[loopState], text: staleText(loopState) };
	// no fresh read: Needs you has one unknown row for it, never its stale rows or an all-clear; a partial read or a failed
	// waiting list adds one beside what was read (cant: what it says)
	const unread = "Unreadable state: ";
	const unreadAll = !fresh && error ? error.split("\n")[0] : null;
	const cant = unreadAll ?? (partial ? (error ? error.split("\n")[0] : `${unread}${fresh.unreadable[0]}`) : waitingError ? `Can't list what's waiting on you: ${waitingError}` : null);
	const waiting = rowsOf(w);
	// what this repo's reads call each issue: Needs you and Feed rows and the toasts name an issue by it
	const titles = new Map([...(s?.recent ?? []), ...(s?.active ?? []), ...(s?.pending ?? []), ...(s?.waitingOnYou ?? []), ...waiting].filter((r) => r.title).map((r) => [r.id, r.title]));
	const needs = (r) => !!r.alert || agents[r.tab] === "waiting_input";
	const f = { repo, dir, name, dirs, listed, setup, wanted, update, fresh, s, error, partial, stale, staleAt, staleLine, dim, failedStart, canStart, loopState, staleText, stateCell,
		unreadAll, cant, waiting, titles, entries, inputs, needs };
	if (!s) return f;
	f.active = [...s.active].sort((a, b) => !needs(a) - !needs(b) || a.start - b.start);
	f.checks = checksOf(s, now);
	f.main = mainOf(s, f.checks);
	return f;
}

// roundhouse verify's checks as a repo's read gives them: a session's shows on its row, main's on main, and the rest
// (another repo's too, in machine scope, named by its repo) as their own rows. attempt(r): where an active run's own
// session is in this repo's lines, the check's or the precheck's: "running", "waiting" or null; never another repo's
// record, nor one with no session (a check run by hand or the main check).
function checksOf(s, now) {
	const verify = s.verify ?? { concurrent: 1, holders: [], waiting: [] }, holders = verify.holders;
	const elapsed = (r) => Math.max(0, now - r.since);
	const tone = (r) => (elapsed(r) > CHECK_WARNING ? "warning" : "info");
	const own = (r) => !repoPrefix(r, verify.common);
	const short = (r) => `${repoPrefix(r, verify.common)}${r.issue ?? r.for}`;
	const held = verifyHeld(verify, (h) => `${short(h)} (${verifyTime(h, now)})`);
	const holdText = (h) => `runs the check · ${verifyTime(h, now)}`;
	const waitText = (w) => `waits for the check, ${inLine(w.position)} · ${verifyTime(w, now)} · ${held}`;
	const sessionWait = (r) => verify.waiting.find((w) => w.session && w.session === r.session);
	const sessionHold = (r) => holders.find((h) => h.session && h.session === r.session);
	const mainHold = holders.find((h) => !h.session && h.for === MAIN_CHECK && own(h));
	const mainWait = s.checking ? verify.waiting.find((w) => !w.session && w.for === MAIN_CHECK && own(w)) : null;
	const otherWaits = verify.waiting.filter((w) => w !== mainWait && !s.active.some((r) => sessionWait(r) === w));
	const otherHolds = holders.filter((h) => h !== mainHold && !s.active.some((r) => sessionHold(r) === h));
	const longest = verify.waiting.reduce((a, b) => (!a || b.since < a.since ? b : a), null);
	const summary = [
		...(holders.length ? [holders.map((h) => `${short(h)} ${verifyTime(h, now)}`).join(", ")] : []),
		...(longest ? [`${verify.waiting.length} waiting, longest ${verifyTime(longest, now)}`] : []),
	].join(" · ");
	const warn = [...holders, longest].some((r) => r && elapsed(r) > CHECK_WARNING);
	const pre = s.precheck ?? { holders: [], waiting: [] };
	const mine = (r, list) => r.session != null && list.some((x) => x.session === r.session && own(x));
	const attempt = (r) => (mine(r, [...holders, ...pre.holders]) ? "running" : mine(r, [...verify.waiting, ...pre.waiting]) ? "waiting" : null);
	return { verify, holders, tone, own, short, holdText, waitText, sessionWait, sessionHold, mainHold, mainWait, otherWaits, otherHolds, summary, warn, attempt,
		prefix: (r) => repoPrefix(r, verify.common), time: (r) => verifyTime(r, now) };
}

// main's state: word (checking, failing, ok or not verified), its line ({ t, s }), tone and repair issue.
function mainOf(s, c) {
	const repair = s.main.repair?.issue;
	const [word, line] = c.mainHold ? ["checking", { t: `main · ${c.holdText(c.mainHold)}`, s: c.tone(c.mainHold) }]
		: c.mainWait ? ["checking", { t: `main ${c.waitText(c.mainWait)}`, s: c.tone(c.mainWait) }]
		: s.checking ? ["checking", { t: `checking ${s.checking.slice(0, 8)}`, s: "info" }]
		: repair || s.main.status === "fail" ? ["failing", { t: `main failing${repair ? ` · repair ${repair}` : ""}`, s: "error" }]
		: s.main.status === "ok" ? ["ok", { t: "main ✓ ok", s: "success" }] : ["not verified", { t: "main not verified", s: "muted" }];
	return { word, line, repair, tone: { failing: "error", ok: "success", checking: "info" }[word] ?? "muted" };
}
