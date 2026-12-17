// The tower's sessions: each project's Sessions rows (its running sessions, a card per free slot, checks and waits for
// verification, blocked runs, issues whose pull request it follows), its finished sessions (the dock, Recent), each
// session's state, inspector detail and issue history, and their targets, and the dashboard's Sessions tab
// (shellSessionsOf). Pure, on the facts src/tower/facts.js decides; towerView (src/tower/tower-view.js) composes it.
import { modelShown } from "../config/models.js";
import { parseHandoff } from "../issues/handoff.js";
import { reworkLabel } from "../issues/status.js";
import { landedOf, outcomeOf } from "../loop/records.js";
import { homePath } from "../runtime/platform.js";
import { ago, mins } from "../runtime/time.js";
import { diagnosticReport } from "../status/diagnostic.js";
import { LIFE_AT, LIFECYCLE, reportedText, stepLook, usageLimitOf } from "../status/reported.js";
import { ALERT_WHY, BUDGET_TONE, rowsOf, targetBase, WAITING_WHY } from "./facts.js";

export const OUTCOME_TONE = { closed: "success", approved: "success", "needs-human": "warning", "sent back": "warning", "to review": "info", interrupted: "info", blocked: "error", failed: "error", "tab closed": "error" };
// A finished session's row badge: a handed-off one reads as done like a landed one, the rest as OUTCOME_TONE.
const BADGE_TONE = { ...OUTCOME_TONE, "to review": "success" };
// A landed record's push outcome (status --json's publish.push; roundhouse merge's published/<sha>.json),
// as the block and notices name it (13 characters at most). unknown: no record (legacy, or published some other way).
// already: the merge was a no-op, main already had it (whatever carried it there pushed it, or will).
const PUSH = { pushed: ["pushed", "success"], failed: ["push failed", "error"], disabled: ["push disabled", "muted"], already: ["already there", "muted"], unknown: ["push unknown", "warning"] };
export const pushOf = (p) => PUSH[p?.push] ?? PUSH.unknown;
// Recent keeps the latest DOCK finished sessions and shows DOCK_PAGE at a time.
const DOCK = 100, DOCK_PAGE = 20;
// A session's state while the loop's watch alerts about it, and while its agent waits for input (by its input kind).
export const ALERT_STATE = { approval: { dot: "warning", text: "wants approval" }, stuck: { dot: "error", text: "looks stuck" }, provider: { dot: "error", text: "provider failing" } };
const WAITING_STATE = { ask: { dot: "warning", text: "asks you" }, approval: { dot: "warning", text: "wants approval" }, unknown: { dot: "warning", text: "needs you" } };
// the tooltips of a project's Sessions rows that take no click: a free slot's, a followed merge's and one a person must merge
const IDLE_TIP = "A free slot: the loop starts a session here when it can.";
const MERGING_TIP = "Roundhouse follows this pull request until it merges; nothing to do here.";
const MERGE_TIP = "Approved and checked, but nobody has merged this pull request: merge it at its link. Roundhouse closes the issue the round after.";
// An agent's question as a line or another model reads it: its first CUT_TEXT characters.
const CUT_TEXT = 200;
export const cutText = (s) => (!s ? null : s.length > CUT_TEXT ? `${s.slice(0, CUT_TEXT - 1)}…` : s);
const roleBadge = (role) => (role ? { text: role, tone: role === "evaluator" ? "accent" : "info" } : null);
const unknown = [{ t: "unknown", s: "muted" }];

// Issues whose pull request the loop follows (status merging, board merging), and its line: the pull request, who can
// approve it while it waits for review, who merges it while it waits for a person to (wait "merge": autoMerge off,
// approved or needing no approval, checks done; not while a round couldn't read it, which keeps its last wait), its link.
export const mergingOf = (s) => rowsOf(s.merging).filter((m) => m.pr?.number);
export const inReview = (m) => String(m.state).startsWith("waiting for review");
const notFollowed = (m) => String(m.state).startsWith("not followed");
export const awaitingMerge = (m) => m.wait === "merge" && !notFollowed(m);
export const prLine = (m) => [`pull request #${m.pr.number}`, inReview(m) ? `${m.approvers?.length ? m.approvers.join(", ") : "anyone allowed to approve it"} can approve` : awaitingMerge(m) ? "anyone allowed to merge it can merge" : null, m.pr.url].filter(Boolean).join(" · ");

// A running or blocked session's state ({ dot, text }): muted for idle (nothing to do), warning for what wants you
// (approval, input), error for a failure to act on; a stale or partly read one's is what it was, its dot muted.
export function sessionState(f, r, agents) {
	const c = f.checks;
	const st = r.alert ? ALERT_STATE[r.alert] ?? { dot: "error", text: r.alert }
		: r.reported?.state === "retrying" ? { dot: "warning", text: "retrying" } // its provider fails; omp retries on its own
		: usageLimitOf(r.reported) !== null ? { dot: "info", text: "usage limit" } // waits for the provider's limit to reset, then continues on its own
		: c.sessionWait(r) ? { dot: c.tone(c.sessionWait(r)), text: "waiting for verification" }
		: c.sessionHold(r) ? { dot: c.tone(c.sessionHold(r)), text: "checking" }
		: agents[r.tab] === "waiting_input" ? WAITING_STATE[f.inputs.get(r)]
		: { working: { dot: "success", text: "working" }, idle: { dot: "muted", text: "idle" } }[agents[r.tab]]
		?? { dot: r.state === "running" ? "success" : "info", text: r.state };
	return f.dim ? { dot: "muted", text: `${st.text} (${f.stale ? "stale" : "partial"})` } : st;
}

// One issue's history for the selected row's card, from its log records in its own repo (status --json's
// issues[id], oldest first) and live, the attempt a session runs now ({ start (ms), role, omp, outcome: spans }),
// else null. [{ title, facts: [[label, spans]] } or { title, rows: [[cell]] }]:
// - Handoff: the latest work.handoff an attempt reported (commit, blocker, criteria it claims).
// - Attempts: rows (no facts) for a table under #, role, started, ran, outcome, cost: each attempt, then Total
//   (in role) and the known costs' sum naming attempts whose cost isn't known. A running attempt's ran is "—".
// - Acceptance: each criterion the log names (handoffs' claims and state changes), its result from its last
//   change: closed passed, reopened failed; never closed: open once an evaluator ran since it was named, else
//   not evaluated. Criteria the latest count holds but the log never names are unknown.
// - Evidence: the latest handoff's evidence entries, a path under home with ~.
// Anything the log doesn't hold reads "unknown", never 0 or blank.
export function issueHistory(records, live, now, home) {
	const money = (n) => `$${n.toFixed(2)}`;
	const attempts = [...records.map((r) => { const o = outcomeOf(r); return { role: r.role, cause: r.cause, start: Date.parse(r.start), end: Date.parse(r.end), cost: r.omp?.cost, outcome: [{ t: o, s: OUTCOME_TONE[o] ?? "muted" }] }; }),
		...(live ? [{ role: live.role, cause: live.cause, start: live.start ?? NaN, cost: live.omp?.cost, outcome: live.outcome, live: true }] : [])];
	const known = attempts.filter((a) => typeof a.cost === "number");
	const unknownCost = attempts.length - known.length;
	const spent = known.length ? [{ t: money(known.reduce((s, a) => s + a.cost, 0)), s: "mono" }, ...(unknownCost ? [{ t: ` + ${unknownCost} unknown`, s: "muted" }] : [])] : unknown;
	const attemptRows = attempts.map((a, i) => [
		[{ t: String(i + 1), s: "mono" }],
		[{ t: a.role ?? "unknown", ...(a.role ? {} : { s: "muted" }) }, ...(reworkLabel(a.cause) ? [{ t: ` · ${reworkLabel(a.cause)}`, s: "muted" }] : [])],
		Number.isFinite(a.start) ? [{ t: ago(now, a.start), s: "mono" }] : unknown,
		a.live ? [{ t: "—", s: "muted" }] : Number.isFinite(a.start) && Number.isFinite(a.end) ? [{ t: mins(a.end - a.start), s: "mono" }] : unknown,
		a.outcome,
		typeof a.cost === "number" ? [{ t: money(a.cost), s: "mono" }] : unknown,
	]);
	// a logged claim is used only as parseHandoff reads it valid
	const claims = records.map((r) => parseHandoff(r.handoff?.reported));
	const last = claims.findLastIndex(Boolean), reported = claims[last] ?? null, handed = records[last];
	const handoff = reported ? [
		["Commit", [{ t: reported.commit.slice(0, 8), s: "mono" }, { t: ` (${handed.role})`, s: "muted" }]],
		["Blocker", reported.blocker ? [{ t: reported.blocker, s: "error" }] : [{ t: "none", s: "muted" }]],
		["Claims", reported.acceptance.length ? [{ t: reported.acceptance.join(" "), s: "code" }] : [{ t: "no criteria", s: "muted" }]],
	] : [["Handoff", unknown]];
	// criterion id -> { result, at: index of the attempt that named it last }
	const results = new Map();
	records.forEach((r, i) => {
		for (const id of claims[i]?.acceptance ?? []) if (!results.has(id)) results.set(id, { result: null, at: i });
		for (const c of r.handoff?.acceptance?.changed ?? []) results.set(c.id, { result: c.to === "closed" ? "passed" : c.from === "closed" ? "failed" : null, at: i });
	});
	const evaluatedAfter = (i) => records.some((r, j) => j >= i && r.role === "evaluator");
	const TONE = { passed: "success", failed: "error", open: "warning", "not evaluated": "muted" };
	const criteria = [...results].map(([id, { result, at }]) => {
		const res = result ?? (evaluatedAfter(at) ? "open" : "not evaluated");
		return [id, [{ t: res, s: TONE[res] }]];
	});
	const count = records.findLast((r) => r.handoff?.acceptance)?.handoff.acceptance.total;
	const missing = typeof count === "number" ? count - criteria.length : 0;
	const evidence = reported?.evidence ?? [];
	return [
		{ title: "Handoff", facts: handoff },
		{ title: "Attempts", rows: [...attemptRows, ["", [{ t: "Total" }], "", "", "", spent]] },
		{ title: "Acceptance", facts: criteria.length || missing > 0 ? [...criteria, ...(missing > 0 ? [[`${missing} more`, unknown]] : [])] : [["Criteria", count === 0 ? [{ t: "none", s: "muted" }] : unknown]] },
		{ title: "Evidence links", facts: evidence.length ? evidence.map((e, i) => [`${i + 1}.`, [{ t: homePath(e, home), s: /^[\w./~-]+$/.test(e) && e.includes("/") ? "path" : "mono" }]]) : [["Links", unknown]] },
	];
}

// A session's tool steps for its detail (status's `steps`, from ompSteps): the running call's age counts on from now.
// null when the read has none (no transcript yet, or an unreadable one): the fields are then left out, not emptied.
function toolsOf(r, now) {
	const s = r.steps;
	if (!s || !Number.isFinite(s.count) || !Array.isArray(s.recent)) return null;
	const c = s.current;
	return { count: s.count, current: c && Number.isFinite(c.at) ? { name: c.name, target: c.target, ran: Math.max(0, now - c.at) } : null, recent: s.recent };
}
// A session's lifecycle for its sheet's checklist: each step done before its stage, active at it, pending after; a
// stage the reads can't place (unknown) leaves every step pending. An evaluator only launches on a handed-off branch,
// whose precheck passed, so its stage marks the generator's steps done.
function lifecycleOf(stage) {
	const at = LIFE_AT[stage] ?? -1;
	return LIFECYCLE.map(([id, text], i) => ({ id, text, status: at < 0 || i > at ? "pending" : i < at ? "done" : "active" }));
}
// Its steps as `trace` lines, oldest first, the call in progress last; a failed one is an error with its note.
const traceOf = (tools) => [
	...tools.recent.toReversed().map((s, i) => ({ id: `s${i}`, icon: stepLook(s.name).icon, title: stepLook(s.name).done, target: s.target, status: s.ok ? "done" : "error", took: s.ms, ...(s.note ? { detail: s.note } : {}) })),
	...(tools.current ? [{ id: "now", icon: stepLook(tools.current.name).icon, title: stepLook(tools.current.name).now, target: tools.current.target, status: "running", age: tools.current.ran }] : []),
];
// A running session's context and subagents for its sheet (detail.live; its state file's, src/integrations/session-details.js),
// each part { title, facts: [[label, spans]], lines?: trace lines }: "unavailable" when its omp can't say, never 0; an
// estimate is marked so; a finished subagent leaves the lines and counts as finished. [] while the state file holds
// neither (no read has answered yet, an older omp/extensions/one-shot.js).
const tokens = (n) => (n < 1_000 ? String(n) : `${(n / 1_000).toFixed(n < 10_000 ? 1 : 0)}k`);
const cantSay = [{ t: "unavailable", s: "muted" }];
const tokenCell = (n) => (Number.isFinite(n) ? [{ t: tokens(n), s: "mono" }] : cantSay);
function liveOf(rep, now) {
	if (!rep || !("context" in rep || "subagents" in rep)) return [];
	const c = rep.context, s = rep.subagents;
	return [
		{ title: "Context", facts: c ? [
			["Used", [{ t: `${tokens(c.used)} of ${tokens(c.window)}${c.window > 0 ? ` (${Math.round((100 * c.used) / c.window)}%)` : ""}`, s: "mono" }]],
			["Free", tokenCell(c.free)], ["Compaction reserve", tokenCell(c.reserve)],
			...(Array.isArray(c.categories) ? c.categories : []).map((k) => [k.label, tokenCell(k.tokens)]),
		] : [["Context", cantSay]] },
		s ? { title: "Subagents", facts: [["Running", [{ t: String(s.running), s: "mono" }]], ["Finished", [{ t: String(s.finished), s: "mono" }]]],
			lines: (Array.isArray(s.jobs) ? s.jobs : []).map((j) => ({ id: `agent ${j.id}`, icon: "app-omp", title: j.name, target: j.state, status: "running",
				...(Number.isFinite(Date.parse(j.since)) && { age: Math.max(0, now - Date.parse(j.since)) }),
				detail: Number.isFinite(j.completion) ? `~${j.completion}% done (estimate)` : "no estimate" })) }
			: { title: "Subagents", facts: [["Subagents", cantSay]] },
	];
}
// A session's worktree on its card: the path with ~; a finished one's marked once cleanup or the user removed it (it is
// not among the repo's liveWorktrees, collect.js's), "not recorded" for a log record from before the loop logged it.
function worktreeFact(repo, r, home) {
	if (!r.end) return r.wt ? [{ t: homePath(r.wt, home), s: "path" }] : unknown;
	if (!r.wt) return [{ t: "not recorded", s: "muted" }];
	const there = Array.isArray(repo.liveWorktrees) && repo.liveWorktrees.includes(r.wt);
	return there ? [{ t: homePath(r.wt, home), s: "path" }] : [{ t: homePath(r.wt, home), s: "path" }, { t: " · removed", s: "muted" }];
}
// A session's detail (its target's, what its sheet shows): head (spans: issue id and title), meta (project · role), sub
// (its line under the title: meta, its state toned, its model when known), tone (its state's), facts ([label, spans,
// slot], slot where its sheet shows it: head, tile or kv; its state or outcome first, as given, then role, model,
// project, the rest given, cost, worktree, and the issue's spend and limit in its repo when it has a budget), agent (an
// `agent` node's props, for a session; null otherwise), stage and lifecycle, tools and trace while its transcript says,
// live (running sessions: liveOf) and history (issueHistory).
function detailOf(repo, r, facts, { now, home }, agent = null, stage = "unknown", running = false) {
	const s = repo.status ?? repo.last?.status, b = s?.budget?.issues?.[r.id], tools = toolsOf(r, now), model = modelShown(r);
	const meta = `${repo.name} · ${r.role}`, state = facts[0][2] === "head" ? facts[0][1][0] : null;
	const sub = [{ t: meta, s: "muted" }, ...(state ? [{ t: " · ", s: "muted" }, state] : []), ...(model ? [{ t: ` · ${model}`, s: "muted" }] : [])];
	return { head: [{ t: r.id, s: "code" }, { t: `  ${r.title ?? r.id}` }], meta, sub, tone: state?.s ?? null, facts: [
		facts[0], ["Role", [{ t: r.role ?? "unknown" }], "head"], ["Model", model ? [{ t: model, s: "code" }] : unknown, "head"], ["Project", [{ t: repo.name }], "head"], ...facts.slice(1),
		["Cost", typeof r.omp?.cost === "number" ? [{ t: `$${r.omp.cost.toFixed(2)}`, s: "mono" }] : unknown, "tile"], ["Worktree", worktreeFact(repo, r, home), "kv"],
		...(b ? [["Issue spend", [{ t: b.spentText }], "kv"], ...(b.limit == null ? [] : [["Issue limit", [{ t: b.limitText, s: BUDGET_TONE[b.state] }], "kv"]])] : []),
	], agent, stage, lifecycle: lifecycleOf(stage), ...(tools && { tools, trace: traceOf(tools) }), ...(running && { live: liveOf(r.reported, now) }), history: issueHistory(s?.issues?.[r.id] ?? [], agent ? { ...r, outcome: facts[0][1] } : null, now, home) };
}
// A session row's target: targetBase's, then what its agent waits for (input: { kind, run, ask } while it waits, asked:
// what a live ask said, "" when nothing), the watch's alert, why a blocked run is blocked and how to clear it, detail.
function sessionTarget(repo, r, pane, kind, asked, detail) {
	return { ...targetBase(repo, r.id, pane), asked: pane !== null && kind === "ask" ? asked[r.tab] ?? "" : null, input: kind ? { kind, run: r.runId, ask: kind === "ask" ? r.reported.ask.id : null } : null,
		alert: ALERT_WHY[r.alert] ?? null, reason: r.reason ?? null, clear: r.clear ?? null, question: null, detail };
}

// A project's sessions (facts f with a read; ctx { now, agents, asked, home, targets }): rows (its Sessions rows, each { id,
// disabled (why nothing acts on it, else absent), agent (an `agent` node's props), cols (its role and state badges, null:
// none, and its second line: { tool } the tool a plain working session runs now, else { text }) }), idle (its free slots'
// row ids), held (the issues clash detection holds back, one line, else null), side (each running session with a tab:
// { id, dir, issue, title, role, state, tone, pane }) and panes (by tab: { project, issue, role, title, wait: { input, run,
// ask, dir } while its agent waits }). Its running and blocked sessions' targets go in ctx.targets, by row id.
export function sessionsOf(f, ctx) {
	const { repo, dir, name, s, active, checks: c, dim, inputs } = f;
	const { now, agents, asked, targets } = ctx;
	const state = (r) => sessionState(f, r, agents);
	const side = [], panes = {};
	for (const r of active) if (r.tab) {
		const kind = inputs.get(r);
		panes[r.tab] = { project: name, issue: r.id, role: r.role, title: r.title ?? r.id, ...(inputs.has(r) ? { wait: { input: kind, run: r.runId, ask: kind === "ask" ? r.reported.ask.id : null, dir } } : {}) };
		side.push({ id: `run ${r.runId}`, dir, issue: r.id, title: r.title ?? r.id, role: r.role ?? null, state: state(r).text, tone: state(r).dot, pane: Number(r.tab) });
	}
	// a session's card: its facts, and its agent with cost and age, the age counting on while it runs
	const started = (r) => ["Started", r.start ? [{ t: ago(now, r.start, { secs: true }), s: "mono" }] : unknown, "tile"];
	const agentOf = (r, live) => ({ name: r.id, task: r.title ?? r.id, status: live && !dim ? "running" : "parked", badges: [{ text: r.role, tone: r.role === "evaluator" ? "accent" : "info" }],
		stats: { ...(typeof r.omp?.cost === "number" ? { cost: r.omp.cost } : {}), ...(r.start ? { age: Math.max(0, now - r.start) } : {}) } });
	const stateFact = (st) => ["State", [{ t: st.text, s: st.dot }], "head"];
	// The lifecycle stage the reads can place; anything else is "unknown", never a guess. A session waiting for or
	// running a check is its generator's precheck (verify --pre) or its evaluator's merge (roundhouse merge's check).
	const stage = (r) => {
		if (["claiming", "claimed", "launching"].includes(r.state)) return "claimed";
		if (r.state !== "running" || !["generator", "evaluator"].includes(r.role)) return "unknown";
		if (c.sessionWait(r) || c.sessionHold(r)) return r.role === "generator" ? "precheck" : "merging";
		return r.role === "generator" ? "generator working" : "evaluator reviewing";
	};
	for (const r of s.active) targets[`run ${r.runId}`] = sessionTarget(repo, r, r.tab ? Number(r.tab) : null, inputs.get(r) ?? null, asked, detailOf(repo, r, [stateFact(state(r)), started(r)], ctx, agentOf(r, true), stage(r), true));
	for (const r of s.pending) targets[`run ${r.runId}`] = sessionTarget(repo, r, null, null, asked, detailOf(repo, r, [stateFact({ dot: dim ? "muted" : "error", text: r.state }), started(r)], ctx, agentOf(r, false)));
	// Idle slots are a placeholder nothing acts on: disabled (Tern sends nothing for it). Every free slot reads the same,
	// the loop's idle reason, else "Waiting for a ready issue": a free slot says nothing about the loop as a whole. Issues
	// held back by clash detection aren't slots: the project's `held` line names them, once, under its Sessions rows.
	const holds = (s.waits ?? []).map((w) => `${w.id} waits for ${w.with} (${w.why})`);
	const idleReason = s.idle?.reason ?? null;
	// one placeholder per free slot, after the busy ones, so a loop's size and fullness read at a glance
	const idleRows = Array.from({ length: s.idle?.slots > 0 ? s.idle.slots : 0 }, (_, i) => ({ id: `idle ${dir} ${i + 1}`, disabled: IDLE_TIP,
		agent: { name: "idle", task: idleReason ?? "Waiting for a ready issue", status: "idle" }, cols: { role: null, state: null, line: { text: "" } } }));
	// Each row as an `agent` node's props: its issue id, its role and, unless it is plain working, its state as badges, its
	// title as the task, model, tool count, cost and age (the age counting on while it runs) and the tool it runs now; its
	// state's dot gives the glyph. And in columns (cols): its role and state badges and its second line.
	const AGENT_STATUS = { success: "running", error: "failed", muted: "idle" };
	const plain = (st) => st.text === "working" || st.text === "running";
	const sessionView = (st, a, line) => {
		const role = roleBadge(a.role), stateBadge = plain(st) ? null : { text: st.text, tone: st.dot };
		return { agent: { name: a.name, task: a.task, status: dim ? "parked" : AGENT_STATUS[st.dot] ?? "pending",
			badges: [role, stateBadge].filter(Boolean), ...(a.model ? { model: a.model } : {}), ...(a.tool ? { tool: a.tool } : {}),
			stats: { ...(a.tools ? { tools: a.tools } : {}), ...(typeof a.cost === "number" ? { cost: a.cost } : {}), ...(Number.isFinite(a.start) ? { age: Math.max(0, now - a.start) } : {}) } },
			cols: { role, state: stateBadge, line: typeof line === "string" ? { text: line } : line } };
	};
	// the tool it runs now: its transcript's call in progress (its steps, whose target is never a command), else the
	// tool its state file reports, by name alone
	const toolNow = (r) => {
		const t0 = toolsOf(r, now)?.current;
		if (t0) return { name: t0.name, ...(t0.target ? { intent: t0.target } : {}), age: t0.ran };
		const t = r.reported?.tool;
		return t?.name ? { name: t.name, ...(Number.isFinite(Date.parse(t.since)) ? { age: Math.max(0, now - Date.parse(t.since)) } : {}) } : null;
	};
	// a session's second line: the tool a plain working one runs, "Working…" without one; else what its state means
	// (the state badge names it): an alert's why, its check's place, the question it asks, its provider's retry or limit
	const sessionLine = (r, st) => {
		if (dim) return st.text;
		if (plain(st)) return toolNow(r) ? { tool: toolNow(r) } : "Working…";
		const w = c.sessionWait(r), h = c.sessionHold(r);
		if (r.alert) return ALERT_WHY[r.alert] ?? st.text;
		if (r.reported && (r.reported.state === "retrying" || usageLimitOf(r.reported) !== null)) return reportedText(r.reported, now);
		if (w || h) return w ? c.waitText(w) : c.holdText(h);
		if (agents[r.tab] === "waiting_input") return { ask: cutText(asked[r.tab]) || "waiting for an answer", approval: ALERT_WHY.approval }[inputs.get(r)] ?? WAITING_WHY;
		return agents[r.tab] === "idle" ? "its turn ended; nothing runs" : st.text;
	};
	const followed = (m) => (String(m.state).startsWith("not followed") ? "not followed" : m.state);
	const rows = [
		...active.map((r) => ({ id: `run ${r.runId}`, ...sessionView(state(r), { name: r.id, task: r.title ?? r.id, role: r.role, model: modelShown(r), cost: r.omp?.cost, start: r.start, tool: toolNow(r), tools: toolsOf(r, now)?.count }, sessionLine(r, state(r))) })),
		...idleRows,
		...c.otherHolds.map((h) => ({ id: `verify ${dir} ${h.pid}`, ...sessionView({ dot: c.tone(h), text: "checking" }, { name: c.short(h), task: `${c.prefix(h)}${h.for}` }, c.holdText(h)) })),
		...c.otherWaits.map((w) => ({ id: `verify ${dir} ${w.pid}`, ...sessionView({ dot: c.tone(w), text: "waiting for verification" }, { name: c.short(w), task: `${c.prefix(w)}${w.for}` }, c.waitText(w)) })),
		...s.pending.map((r) => ({ id: `run ${r.runId}`, ...sessionView({ dot: "error", text: r.state }, { name: r.id, task: r.title ?? r.id, role: r.role, model: modelShown(r), cost: r.omp?.cost, start: r.start }, r.reason ?? r.lockPending ?? "") })),
		// merging: no slot and nothing to act on here (disabled); its pull request's state, who can approve or merge it and its
		// link. Waiting on a person (review or a manual merge) reads warning; a manual merge's tip says what to do.
		...mergingOf(s).map((m) => ({ id: `merging ${dir} ${m.id}`, disabled: awaitingMerge(m) ? MERGE_TIP : MERGING_TIP, ...sessionView({ dot: inReview(m) || awaitingMerge(m) ? "warning" : "info", text: followed(m) }, { name: m.id, task: m.title ?? m.id }, prLine(m)) })),
	];
	return { rows, idle: idleRows.map((r) => r.id), held: holds.length ? `${holds.length} held back: ${holds.join("; ")}` : null, side, panes };
}

// The latest DOCK finished sessions across the repos (finished: [{ repo, r }], each repo's status recent), newest
// first: rows { id, dir, agent, cols } as a running row's (same name, role and model), its state a finished one's glyph,
// the outcome a badge, the run's length frozen as its timer, its second line when it ended. Their targets go in
// ctx.targets, with a failed, blocked or tab-closed run's diagnostic report.
export function dockOf(finished, ctx) {
	const { now, asked, targets } = ctx;
	const endMs = (r) => Date.parse(r.end) || 0; // a record without `end` sorts last
	return finished.sort((a, b) => endMs(b.r) - endMs(a.r)).slice(0, DOCK).map(({ repo, r }) => {
		const id = `done ${r.runId}`, outcome = outcomeOf(r), acc = r.handoff?.acceptance, ended = now - Date.parse(r.end);
		const commit = landedOf(r) && r.handoff?.commit ? { dot: pushOf(r.publish)[1], text: `${r.handoff.commit.slice(0, 8)} ${pushOf(r.publish)[0]}` } : null;
		const when = ended < 86_400_000 ? ago(now, Date.parse(r.end)) : String(r.end ?? "").slice(0, 10);
		targets[id] = sessionTarget(repo, r, null, null, asked, detailOf(repo, r, [["Outcome", [{ t: outcome, s: OUTCOME_TONE[outcome] ?? "muted" }], "kv"], ["Ended", [{ t: when, s: "mono" }], "kv"],
			...(acc?.total ? [["Criteria", [{ t: `${acc.closed}/${acc.total}`, s: "mono" }], "kv"]] : []),
			...(commit ? [["Commit", [{ t: commit.text.slice(0, 8), s: "mono" }, { t: commit.text.slice(8), s: commit.dot }], "kv"]] : [])], ctx, null, landedOf(r) ? "on main" : "unknown"));
		// a failed, blocked or tab-closed run: the report its sheet's Copy diagnostic report… reviews and copies (src/status/diagnostic.js)
		const report = diagnosticReport(r, { project: repo.name, home: ctx.home });
		if (report) targets[id].report = report;
		const tone = landedOf(r) ? "success" : BADGE_TONE[outcome] ?? "muted", ran = Date.parse(r.end) - Date.parse(r.start);
		const role = roleBadge(r.role);
		return { id, dir: repo.dir, agent: { name: r.id, task: r.title ?? r.id, status: { success: "done", error: "failed" }[tone] ?? "aborted",
			badges: [...(role ? [role] : []), { text: outcome, tone }],
			...(modelShown(r) ? { model: modelShown(r) } : {}),
			stats: { ...(typeof r.omp?.cost === "number" ? { cost: r.omp.cost } : {}), ...(ran >= 0 ? { took: ran } : {}) } },
			cols: { role, state: { text: outcome, tone }, line: { text: when ? `ended ${when}` : "" } } };
	});
}

// A listed project's Sessions tab as the dashboard's page and session inspector draw it (tern/ui/dashboard/sessions.luau,
// session-sheet.luau), under its key in shellSessions (issuesKey of its dir, shell.projects[].issues), from its sessions
// (sessionsOf's rows and held), its dock rows and the targets: rows (its Sessions rows in order), held, recent: { size
// (a page), rows (its finished sessions, newest first), more (left out) }; targets: by row id, what its inspector
// shows and acts on ({ issue, pane (its tab, else null), hasEvidence, evidence (the folder), input ({ kind: ask | approval
// | unknown, run, ask } while its agent waits, else null), asked (what a waiting agent asked), alert, reason, clear (a
// blocked run's steps), report (a failed, blocked or tab-closed run's diagnostic report, whole: what Copy copies), detail
// (detailOf's: head, meta, sub, tone, facts, stage, lifecycle, trace, live, history) }). Each text its first SESSION_TEXT
// characters (ids, paths and the report whole); a view over SESSION_BYTES of JSON drops recent rows (and their targets)
// from the end, counted in recent.more.
export const SESSION_BYTES = 192 * 1024;
const SESSION_TEXT = 1000;
const SESSION_WHOLE = new Set(["id", "dir", "evidence", "report", "run", "ask"]);
const sessionCap = (v, key) => (typeof v === "string" ? (SESSION_WHOLE.has(key) || v.length <= SESSION_TEXT ? v : `${v.slice(0, SESSION_TEXT - 1)}…`)
	: Array.isArray(v) ? v.map((x) => sessionCap(x)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, sessionCap(x, k)])) : v ?? null);
export function shellSessionsOf(scoped, recent, targets) {
	const row = ({ id, disabled, agent, cols }) => ({ id, ...(disabled ? { disabled } : {}), agent, cols });
	const target = ({ id, pane, hasEvidence, evidence, input, asked, alert, reason, clear, report, detail }) => ({ issue: id, pane, hasEvidence, evidence, input, asked, alert, reason, clear,
		report: report ?? null, detail: { head: detail.head, meta: detail.meta, sub: detail.sub, tone: detail.tone, facts: detail.facts, stage: detail.stage, lifecycle: detail.lifecycle,
			trace: detail.trace ?? [], live: detail.live ?? [], history: detail.history ?? [] } });
	const rows = scoped.rows.map(row), done = recent.map(row);
	const out = sessionCap({ rows, held: scoped.held ?? null, recent: { size: DOCK_PAGE, rows: done, more: 0 },
		targets: Object.fromEntries([...rows, ...done].filter((r) => targets[r.id]).map((r) => [r.id, target(targets[r.id])])) });
	const bytes = (x) => Buffer.byteLength(JSON.stringify(x));
	let over = bytes(out) - SESSION_BYTES;
	while (over > 0 && out.recent.rows.length) {
		const r = out.recent.rows.pop();
		over -= bytes(r) + (out.targets[r.id] ? bytes(out.targets[r.id]) + r.id.length + 4 : 0);
		delete out.targets[r.id];
		out.recent.more++;
	}
	return out;
}
