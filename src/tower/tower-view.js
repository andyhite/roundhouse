// The control tower's model: towerView, what `roundhouse tower` prints, composed from the feature modules beside it. For
// each repo it decides the shared facts once (facts.js: repoFacts), then each feature builds its part from them:
// overview.js (sections, title, head, all-actions, the dashboard's `shell`), sessions.js (Sessions rows,
// the dock, session details and targets), issues.js (Issues and Board, `shellIssues`), needs.js
// (Needs you, question targets, inboxes, `shellNeeds`), feed.js (Feed rows: the dashboard's Activity), sidebar.js
// (`sidebar`) and window.js (status line, waiting agents, Carly, Find…, toasts, the block's status). Here it only
// composes what several of them share: the targets every action names (built once, by row id), each project's scope
// label and tabs, and the row ids a request may name. Pure: the repos' reads, the time, the window's agents and home
// come in (src/tower/collect.js reads them, src/tower/tower.js passes them); nothing here touches a file, process,
// clock or the environment.
import { homedir } from "node:os";
import { BOARD } from "../config/load.js";
import { dojoOf } from "./dojo.js";
import { evidenceOf, repoFacts } from "./facts.js";
import { feedOf } from "./feed.js";
import { issuesKey, issueView, shellIssuesOf } from "./issues.js";
import { batchOf, boostOf, markRuns, runsOf } from "./runs.js";
import { inboxAnswer, inboxOf, needKinds, needsList, repoNeeds, shellNeedsOf } from "./needs.js";
import { activityOf, labelsOf, overviewOf, sectionOf, shellButton, shellOf, shellSessionOf, todayOf } from "./overview.js";
import { dockOf, mergingOf, sessionsOf } from "./sessions.js";
import { sidebarOf } from "./sidebar.js";
import { alertsOf, blockStatusOf, carlyContext, carlyLoopOf, findOf, noticesOf, statusLineOf, toastOf, waitingOf } from "./window.js";

// A Needs you row's type label in the dashboard's list, by its kind (an alert is a stuck session).
const NEED_TYPE = { question: "Question", proposal: "Proposal", blocked: "Blocked run", alert: "Stuck session" };
// What the Tern plugin shows, from each repo's reads (src/tower/collect.js): repos = [{ dir, name, dirs (every spelling of
// the repo's folder and its worktrees' that a pane may report), status | null, error | null, last: { at, status } | null
// (the last clean status that was read, kept for when this refresh's fails), worktrees (where its sessions' worktrees
// are; default <dir>/.worktrees), evidence (the issue ids with an evidence folder, <worktrees>/<id>/.evidence/<id>),
// liveWorktrees (the recorded worktrees of its sessions that are still there), waiting: [roundhouse waiting entries] |
// null, waitingError | null, listed (the block lists it), setup: null (set up) | { check, project, bound }, wanted (the
// plugin keeps its loop running: stopped means starting), update (it runs older code than this install), feed:
// readFeed's entries, issues: issueTree's rows | null, issuesError | null, board: the project's config board ({ columns,
// doneDays }; BOARD without one) }]; now; agents = { [pane]: state } as Tern's cx.agents:list() gives it (working,
// waiting_input, idle, exited), matched to a run by its tab; asked = { [pane]: what a waiting agent asked }; outage = why
// the whole refresh failed (every repo `last` only), else null; seen: the answer before's seen (window.js's toastOf);
// home: the HOME paths are shown under with ~; interactive = { [pane]: { cwd, managed } }, the window's agents' folders
// (dojo.js).
// A repo whose status can't be read this time but was before (last) is drawn from that status, stale; a partial
// status (an error or unreadable files) is drawn, never called fresh (facts.js). Returns:
// - title, head, all: overviewOf's. sections: sectionOf's, one per repo, in order.
// - targets: per selectable row id (unique across Sessions, Needs you and the dock), what its actions act on and its
//   inspector shows: sessions.js's session targets, needs.js's question targets, each with the inbox's answer controls
//   (inboxAnswer) while its Needs you row is under Questions or Proposals.
// - ids: { [row id]: true } for every row an action may name (sessions, Needs you, the dock, projects and issues, not
//   disabled): a request for a row no longer here is refused, never applied to another.
// - notices: what raises a toast once, every repo's feed alerts first, then the rest (window.js's alertsOf and
//   noticesOf); toast and seen: toastOf's, from them.
// - sessions: { [pane]: { project, issue, role, title } }, each loop session with a tab: the host polls at once when one's
//   pane exits. waiting, status, blockStatus, carly ({ context, loops }), find: window.js's.
// - places: each listed project's { dir, name, path, dirs (its worktrees beside dir) }, in section order: what the
//   window's Open Project Beside matches the focused pane's directory to.
// - dojo: { [listed project's dir]: [{ pane, cwd, state, aliases? }] }, the interactive agents its Dojo and Discuss may use (dojo.js).
// - sidebar: sidebarOf's. shell: shellOf's (its projects' loop, marks, ready, today and each session's activity, since,
//   path, latest and origin, summary and activity: overview.js documents them). shellIssues: { [issuesKey of a project's
//   dir]: its Issues view }. shellNeeds: the Needs you inbox the Project block reads.
export function towerView(repos, now = Date.now(), agents, asked, outage = null, seen = null, home = process.env.HOME || homedir(), interactive = {}) {
	agents ??= {}; asked ??= {}; // null from a caller is no map, as undefined is
	const targets = {}, ctx = { now, agents, asked, home, targets };
	const needs = needsList(now);
	let questions = 0;
	const parts = repos.map((repo) => {
		const f = repoFacts(repo, ctx);
		questions += repoNeeds(f, ctx, needs);
		const sess = f.s ? sessionsOf(f, ctx) : null;
		const section = sectionOf(f, ctx);
		return { f, section, sess, fed: feedOf(f, now), alerts: alertsOf(f, agents), notices: f.s ? noticesOf(f, section.controls) : [] };
	});
	// What only the loops know about each issue (liveActivity's live, check and pull, and since: when the earliest of its
	// active sessions started), from every whole read, keyed by
	// the kata project its repo is bound to (its issues' project; the repo's own folder while that isn't known) and the
	// issue's id: two clones of one kata project share what either's loop holds, follows or checks, while the same id in
	// another project is another issue. A claim none of them explains reads interrupted.
	const whole = (f) => f.fresh && !f.partial;
	const scopeOf = (f) => (f.repo.issues ?? []).find((i) => i.project)?.project ?? `dir ${f.dir}`;
	const live = new Set(), checks = new Map(), pulls = new Map(), since = new Map();
	for (const { f } of parts) if (whole(f)) {
		const at = (id) => `${scopeOf(f)}\u0000${id}`;
		for (const r of [...f.s.active, ...f.s.pending]) live.add(at(r.id));
		for (const r of f.s.active) { const c = f.checks.attempt(r); if (c && checks.get(at(r.id)) !== "running") checks.set(at(r.id), c); }
		for (const r of f.s.active) if (Number.isFinite(r.start) && !(since.get(at(r.id)) <= r.start)) since.set(at(r.id), r.start);
		for (const m of mergingOf(f.s)) pulls.set(at(m.id), m);
	}
	for (const p of parts) {
		const at = (id) => `${scopeOf(p.f)}\u0000${id}`;
		// what only the loop knows of its own project: the picks a clash holds back, and when each session it runs started
		p.issueView = issueView(p.f.dir, p.f.repo.issues ?? null, p.f.repo.issuesError ?? null, evidenceOf(p.f.repo, home), p.f.repo.board ?? BOARD, now,
			whole(p.f) ? (id) => ({ live: live.has(at(id)), check: checks.get(at(id)), pull: pulls.get(at(id)), since: since.get(at(id)) }) : null,
			{ waits: p.f.fresh && Array.isArray(p.f.s?.waits) ? p.f.s.waits : [], started: new Map(p.f.fresh && p.f.s ? p.f.s.active.filter((r) => Number.isFinite(r.start)).map((r) => [r.id, r.start]) : []) });
		p.issueView.runs = runsOf(p.f.s, p.f.repo.issues ?? [], whole(p.f) && Array.isArray(p.f.repo.issues));
		markRuns(p.issueView.rows, p.issueView.runs);
		// the capacity boost on offer (both blocks draw the same one) and the temporary slots a batch runs now
		p.issueView.boost = boostOf(p.f.s, p.issueView, whole(p.f) && Array.isArray(p.f.repo.issues));
		p.issueView.batch = batchOf(p.f.s);
	}
	const facts = parts.map((p) => p.f), sections = parts.map((p) => p.section);
	const byDir = (fn) => Object.fromEntries(parts.map((p) => [p.f.dir, fn(p)]));
	const own = (list, dir) => list.filter((r) => r.dir === dir);
	// the Sessions rows, every section's in section order
	const rows = parts.flatMap(({ f, sess }) => (sess?.rows ?? []).map((r) => ({ ...r, dir: f.dir })));
	// Needs you, one table per project in section order (a stable sort keeps each project's own order)
	const place = new Map(sections.map((s, i) => [s.dir, i]));
	const needList = needs.rows().toSorted((a, b) => place.get(a.dir) - place.get(b.dir));
	for (const row of needList) if (targets[row.id] && ["questions", "proposals"].includes(row.item.filter)) targets[row.id].inbox = inboxAnswer(targets[row.id], row.item);
	const counted = needs.counted(), neededRows = counted.map(({ row }) => row);
	const dock = dockOf(parts.flatMap(({ f }) => (f.s ? f.s.recent.map((r) => ({ repo: f.repo, r })) : [])), ctx);
	const ids = Object.fromEntries([...rows, ...needList, ...dock, ...sections.map((s) => ({ id: `project ${s.dir}` })), ...parts.flatMap((p) => p.issueView.rows)].filter((r) => !r.disabled).map((r) => [r.id, true]));
	// the Feed, newest first (an entry with a bad date last): the dashboard's Activity
	const feedAll = parts.flatMap((p) => p.fed).sort((a, b) => (b.at || 0) - (a.at || 0));
	const needItem = new Map(needList.map((r) => [r.id, r.item]));
	const { title, head, all, totals, failing, startFailed } = overviewOf({ facts, sections, counted, outage, now });
	const label = labelsOf(sections, home);
	const side = parts.flatMap((p) => p.sess?.side ?? []);
	const reasons = needs.reasons();
	const sideNeeds = needList.filter((r) => !r.disabled).map((r) => ({ id: r.id, dir: r.dir, kind: r.item.kind, tone: r.item.tone, issue: r.item.issue, title: r.item.label, why: reasons.get(r.id), pane: targets[r.id]?.pane ?? null }));
	// the feed's alerts first, as an error, then the rest
	const notices = [...parts.flatMap((p) => p.alerts), ...parts.flatMap((p) => p.notices)], shown = toastOf(notices, sections, seen);
	const carly = parts.filter((p) => p.f.listed).map((p) => carlyLoopOf(p.f, own(sideNeeds, p.f.dir).map((n) => ({ ...n, question: targets[n.id]?.question ?? null }))));
	const inbox = { all: inboxOf(counted, now), ...byDir(({ f }) => inboxOf(counted.filter((n) => n.row.dir === f.dir), now)) };
	const panes = Object.assign({}, ...parts.map((p) => p.sess?.panes ?? {}));
	return { title, head, all, sections, targets, ids, notices, toast: shown.toast, seen: shown.seen,
		sessions: Object.fromEntries(Object.entries(panes).map(([pane, { wait, ...s }]) => [pane, s])), waiting: waitingOf(panes, agents, asked),
		status: parts.map((p) => { const mine = counted.filter((n) => n.row.dir === p.f.dir); return p.f.s ? statusLineOf(p.f, { count: mine.length, kinds: needKinds(mine) }) : null; }).filter(Boolean),
		blockStatus: blockStatusOf(startFailed, failing, questions), carly: { context: carlyContext(carly, sideNeeds.map((n) => `${label(n.dir)} ${n.issue}`)), loops: carly },
		find: findOf(parts.map(({ f, section, issueView: v }) => ({ dir: f.dir, name: label(f.dir), detail: section.rail.detail, sessions: own(side, f.dir), issues: f.repo.issues ?? [] }))),
		places: sections.filter((s) => s.listed).map((s) => ({ dir: s.dir, name: label(s.dir), path: s.path, dirs: (s.dirs ?? []).filter((d) => d !== s.dir) })),
		dojo: dojoOf(repos, interactive, agents, new Set(Object.keys(panes))),
		sidebar: sidebarOf({ head, totals, label, sessions: side, needs: sideNeeds,
			projects: sections.map((s) => ({ dir: s.dir, name: label(s.dir), detail: s.rail.detail, tone: s.rail.tone, needs: own(neededRows, s.dir).length, controls: s.controls })) }),
		shell: shellOf({ head, totals, all, needs: sideNeeds.map((n) => ({ ...n, project: label(n.dir), age: needItem.get(n.id).value, type: NEED_TYPE[n.kind] ?? "Unknown" })), activity: activityOf(feedAll, label, now),
			projects: sections.map((s, i) => ({ dir: s.dir, dirs: (s.dirs ?? []).filter((d) => d !== s.dir), name: label(s.dir), path: s.path, detail: s.rail.detail, tone: s.rail.tone, needs: own(neededRows, s.dir).length, badge: s.page.badge,
				loop: s.loop, marks: s.marks, ready: parts[i].f.repo.issues ? parts[i].issueView.rows.filter((r, n) => r.ticket === "todo" && !r.context && !r.acceptance && !r.closed && !parts[i].f.repo.issues[n].children.open).length : null, today: todayOf(parts[i].f, now),
				listed: s.listed, setup: s.setup, sync: s.sync, main: s.card.main, meter: s.card.meter, boost: parts[i].issueView.boost,
				waiting: s.waiting, update: s.update, live: s.live, buttons: s.buttons.map((b) => shellButton(b, s.controls)),
				sessions: own(side, s.dir).map((x) => shellSessionOf(x, parts[i].sess.live[x.id], parts[i].issueView.rows)), issues: issuesKey(s.dir) })) }),
		shellIssues: Object.fromEntries(parts.map((p) => [issuesKey(p.f.dir), shellIssuesOf(p.issueView)])),
		shellNeeds: shellNeedsOf(inbox, needList, targets, label) };
}
