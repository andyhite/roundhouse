// What the tower hands Tern's window and the block's host besides the block's own models: the status line's segments,
// the agents waiting for input (by pane), Carly's context, the Find… list, the toasts and the block's status. Pure, on
// the facts src/tower/facts.js decides and the sessions and sections towerView (src/tower/tower-view.js) composes.
import { landedOf } from "../loop/records.js";
import { PUSH_RETRY } from "../publish/published.js";
import { ALERT_STATE, cutText, inReview, mergingOf, prLine, pushOf } from "./sessions.js";

const CARLY_MAX = 400;
const CARLY_WHY = { ask: "asks a question", approval: "wants approval", unknown: "waiting in its tab" };
const plural = (n) => `${n} need${n === 1 ? "s" : ""} you`;
const count = (n, what) => `${n} ${what}${n === 1 ? "" : "s"}`;

// A running loop's status-line segments (facts f with a read), for a pane at or under any of its dirs: loop, main, who
// needs you ("2 need you: 1 question, 1 approval": after the count, among the sessions that need you, N question(s) (a
// live ask), N approval(s) (a waiting approval, or the watch's approval alert) and N other, the nonzero parts), then
// `updated just now` (muted; `partly read`, warning, for a partial status), or while stale the muted loop and
// `stale · updated <age> ago` (warning). null while its loop isn't running.
export function statusLineOf(f) {
	const { name, s, active, main, dirs, partial, staleLine } = f;
	if (!s.running) return null;
	const loop = { text: `${name} ${active.length}/${s.slots ?? "?"} busy`, icon: "repeat", command: "plugin.roundhouse.loops" };
	if (staleLine) return { dirs, segments: [{ ...loop, tone: "muted" }, { text: staleLine, tone: "warning" }] };
	const needing = active.filter(f.needs);
	const wants = (r) => (r.alert ? (r.alert === "approval" ? "approval" : "other") : { ask: "question", approval: "approval" }[f.inputs.get(r)] ?? "other");
	const kinds = needing.map(wants);
	const parts = [["question", "questions"], ["approval", "approvals"], ["other", "other"]].map(([one, many]) => [kinds.filter((k) => k === one).length, one, many]).filter(([n]) => n).map(([n, one, many]) => `${n} ${n === 1 ? one : many}`);
	return { dirs, segments: [
		loop,
		{ text: main.line.t, tone: main.line.s },
		needing.length ? { text: `${plural(needing.length)}${parts.length ? `: ${parts.join(", ")}` : ""}`, tone: "warning" } : { text: "none need you", tone: "muted" },
		{ text: partial ? "partly read" : "updated just now", tone: partial ? "warning" : "muted" },
	] };
}

// The loop sessions whose agent waits for input (a waiting agent no loop session runs isn't one), from every project's
// sessions by pane (sessionsOf's panes), in pane order: { pane, project, issue, role, title, input (its kind), run (its
// run id, null for none), ask (the ask's id, only for kind ask, else null), dir (its repo's main checkout), asked (what
// it asked: "" unless kind ask) }; the window's Next waiting agent cycles every one, Answer waiting agent… lists kind ask.
// Tern's pane ids run to 1e13 and more: nothing here is sized by one.
export const waitingOf = (panes, agents, asked) => Object.entries(panes).filter(([pane]) => agents[pane] === "waiting_input")
	.map(([pane, { wait, ...s }]) => ({ pane: Number(pane), project: s.project, issue: s.issue, role: s.role, title: s.title, ...(wait ?? { input: "unknown", run: null, ask: null, dir: null }), asked: wait?.input === "ask" ? asked[pane] ?? "" : "" })).sort((a, b) => a.pane - b.pane);

// A listed project's entry in what Carly reads (carly.loops): { project, dir, state, busy, slots, needsYou: [{ kind: session |
// issue, issue, title, why (a session's: asks a question, wants approval, waiting in its tab, or its alert's), question
// (what it asked: only for a live ask, else null), role?, pane? }] }. why and question are kata's or an agent's text,
// which another model reads: only their first characters (cutText).
export function carlyLoopOf(f, asked) {
	const { name, dir, s, loopState, waiting, inputs } = f;
	const sessions = s ? f.active.filter(f.needs).map((r) => ({ kind: "session", issue: r.id, title: r.title ?? r.id, role: r.role, pane: r.tab ? Number(r.tab) : null,
		why: cutText(r.alert ? ALERT_STATE[r.alert]?.text ?? r.alert : CARLY_WHY[inputs.get(r)]), question: inputs.get(r) === "ask" ? cutText(asked[r.tab]) : null })) : [];
	const issues = waiting.map((i) => ({ kind: "issue", issue: i.id, title: i.title, why: cutText(i.why || "waiting on you"), question: cutText(i.question?.body) }));
	return { project: name, dir, state: loopState, busy: s ? f.active.length : 0, slots: s?.slots ?? null, needsYou: [...sessions, ...issues] };
}
// Carly's one line: `N loops running; M need you: <project issue, …>`; items past CARLY_MAX characters are cut, an
// ellipsis saying so.
export function carlyContext(loops) {
	const running = loops.filter((l) => ["running", "paused", "draining"].includes(l.state)).length;
	const items = [...new Set(loops.flatMap((l) => l.needsYou.map((n) => `${l.project} ${n.issue}`)))];
	const head = `${running} loop${running === 1 ? "" : "s"} running; ${items.length} need${items.length === 1 ? "s" : ""} you`;
	for (let n = items.length; n >= 0; n--) {
		const line = head + (n ? `: ${items.slice(0, n).join(", ")}${n < items.length ? ", …" : ""}` : items.length ? ": …" : "");
		if (line.length <= CARLY_MAX) return line;
	}
	return head.slice(0, CARLY_MAX);
}

// What a repo's feed alerts (its latest ALERTS entries at level alert) raise once, as an error toast, its sub the issue's
// title when the text doesn't already say it. A live approval Tern lists as waiting (its own needs-you card and system
// notification announce it) is quiet: seen, never toasted, even once it resolves; one with no native coverage (its tab
// gone, no agent listed) still toasts.
const ALERTS = 20;
export function alertsOf(f, agents) {
	const { dir, name, s, entries, titles } = f;
	const native = (e) => e.kind === "approval" && (s?.active ?? []).some((r) => r.id === e.issue && agents[r.tab] === "waiting_input");
	return entries.slice(0, ALERTS).filter((e) => e.level === "alert").map((e) => ({ key: `alert ${dir} ${e.time} ${e.text}`, dir, level: "error", text: `${name}: ${e.text}`,
		sub: titles.has(e.issue) && !e.text.includes(titles.get(e.issue)) ? titles.get(e.issue) : "", ...(native(e) && { quiet: true }) }));
}
// What else a repo with a read raises once (controls: its section's): a session whose work reached main (with its push
// outcome), a publication whose push failed and is still unpushed, an installed update a running loop waits on (once per
// loop; Restart runs it where the loop offers Restart), a loop that failed to start (its error's first line below), an
// issue waiting on you (named by its title, its id and why below), and a pull request the loop follows coming to wait
// for review. Each has a key that stays the same while it's true, its repo's dir, and the toast's level, text and sub line.
export function noticesOf(f, controls) {
	const { dir, name, s, update, failedStart } = f, notices = [];
	const runsIt = controls.some((c) => c.act === "restart") ? "Restart runs it" : "Stop, then Start, runs it";
	for (const r of s.recent) if (landedOf(r)) notices.push({ key: `main ${dir} ${r.runId}`, dir, level: "success", text: `${name}: ${r.id} reached main, ${pushOf(r.publish)[0]}`, sub: r.title ?? "" });
	for (const p of s.unpushed ?? []) if (p.push === "failed") {
		notices.push({ key: `push ${dir} ${p.sha}`, dir, level: "error", text: `${name}: ${p.sha.slice(0, 8)} is on main but its push to ${p.remote} failed`, sub: `Retry: ${PUSH_RETRY}` });
	}
	if (update) notices.push({ key: `update ${dir} ${s.pid}`, dir, level: "info", text: `${name}: an update is installed`, sub: runsIt });
	if (failedStart) notices.push({ key: `start ${dir} ${failedStart.at}`, dir, level: "error", text: `${name}: the loop failed to start`, sub: String(failedStart.error ?? "").split("\n")[0] });
	for (const w of s.waitingOnYou) notices.push({ key: `human ${dir} ${w.id}`, dir, level: "info", text: `${name}: ${w.title ?? w.id} needs you`, sub: [w.title && w.id, w.why].filter(Boolean).join(" · ") });
	for (const m of mergingOf(s)) if (inReview(m)) notices.push({ key: `review ${dir} ${m.id} ${m.pr.number}`, dir, level: "info", text: `${name}: ${m.title ?? m.id} waits for review`, sub: prLine(m) });
	return notices;
}
// The toast this answer raises (toast), and what it shows for the next one to compare (seen: { [notice key or
// section dir]: true }). A notice toasts when the answer before (seen; null for none: the first only learns) showed
// its repo but not it, so a repo coming into view, or a reload, repeats nothing. Notices new together share one
// toast (a toast replaces the one before): at the most severe one's level (TOAST_RANK), their texts most severe
// first, their sub lines likewise. null when nothing is new. An outage answer passes no seen: what it draws is old.
const TOAST_RANK = { error: 0, warning: 1, info: 2, success: 3 };
export function toastOf(notices, sections, seen) {
	const now = Object.fromEntries([...sections.map((s) => [s.dir, true]), ...notices.map((n) => [n.key, true])]);
	const fresh = (seen ? notices.filter((n) => !n.quiet && seen[n.dir] && !seen[n.key]) : []).toSorted((a, b) => (TOAST_RANK[a.level] ?? 2) - (TOAST_RANK[b.level] ?? 2));
	if (!fresh.length) return { toast: null, seen: now };
	const subs = fresh.map((n) => n.sub).filter(Boolean);
	return { toast: { level: fresh[0].level, text: fresh.map((n) => n.text).join(" · "), sub: subs.length ? subs.join(" · ") : null }, seen: now };
}

// What the block reports to Tern (cx:status; tern/host/main.luau passes it on and clears it when null): { state: "error",
// msg } naming each project whose loop exited at startup (startFailed: names) or whose main fails its check (failing: {
// name }), the issues waiting on your reply (questions) counted after them, else null. Never `blocked`: Tern pushes "An
// agent needs you" to a paired phone for a blocked block, every time it opens, and no agent waits. Never `working` (Tern
// asks before closing a working pane, and the headless loops outlive the block); agents waiting for input are Tern's own
// to report.
export function blockStatusOf(startFailed, failing, questions) {
	const broken = [...startFailed.map((n) => `${n}: the loop exited at startup`), ...failing.map((f) => `${f.name}: main fails its check`)];
	const waits = questions ? `${count(questions, "issue")} wait${questions === 1 ? "s" : ""} on your reply` : null;
	return broken.length ? { state: "error", msg: [...broken, waits].filter(Boolean).join(" · ") } : null;
}

// What the window's Roundhouse: Find… picks from (towerView's find, kv tower's): every listed project in the block's
// order (projects: { dir, name (its scope label), detail (its rail's), sessions (sessionsOf's side), issues (issueTree's rows) }),
// each its project row, its running sessions with a tab, the loop's picks in pick order, then the open issues it holds
// back in --queue's order with why. A row: { id, kind (project | session | issue | more), dir, project (its name: the
// picker's group), label, detail, issue, pane (a session's tab) }. An issue row's id holds its project's dir and its
// detail leads with the project's name, so one id in two projects is two rows told apart. Each project lists at most
// FIND_ROWS sessions and issues, then a `more` row counting the rest (it opens the project's Issues tab); each text its
// first FIND_TEXT characters.
export const FIND_ROWS = 50;
const FIND_TEXT = 120;
export function findOf(projects) {
	const cap = (s) => (s.length > FIND_TEXT ? `${s.slice(0, FIND_TEXT - 1)}…` : s);
	return projects.flatMap(({ dir, name, detail, sessions, issues }) => {
		const project = cap(name), open = issues.filter((i) => !i.context && i.state !== "closed");
		const issueRow = (i, what) => ({ id: `issue ${dir} ${i.id}`, kind: "issue", dir, project, issue: i.id, label: cap(`${i.id} ${i.title ?? i.id}`), detail: cap(`${name} · ${what}`) });
		const rows = [
			...sessions.map((r) => ({ id: r.id, kind: "session", dir, project, issue: r.issue, pane: r.pane, label: cap(`${r.issue} ${r.title}`), detail: cap([name, r.role, r.state].filter(Boolean).join(" · ")) })),
			...open.filter((i) => i.queue != null).sort((a, b) => a.queue - b.queue).map((i) => issueRow(i, `#${i.queue} in queue`)),
			...open.filter((i) => i.held).sort((a, b) => a.held.at - b.held.at).map((i) => issueRow(i, `held: ${i.held.why}`)),
		];
		const more = rows.length - FIND_ROWS;
		return [{ id: `project ${dir}`, kind: "project", dir, project, label: project, detail: cap(detail ?? "") }, ...rows.slice(0, FIND_ROWS),
			...(more > 0 ? [{ id: `more ${dir}`, kind: "more", dir, project, label: `${more} more in ${project}`, detail: "opens its Issues tab" }] : [])];
	});
}
