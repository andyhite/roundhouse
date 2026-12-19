// The shared Dashboard and Project views every client draws (docs/standalone/README.md#local-api): one ProjectView per
// registered project, composed from what already decides each part, so no client keeps a second model:
// - summary (the Dashboard's project row), needs (its Needs you rows), activity (its Activity rows, newest first), find
//   (what Find picks from: the project, its sessions, queued and held issues), issues (the Project's issues, queue, Runs
//   and capacity boost) and decisions (the Project's Needs you inbox, with each question's answer controls) are
//   towerView's shell, find, shellIssues and shellNeeds (src/tower/tower-view.ts) for the project's read alone;
// - settings are the registry member (src/projects/registry.ts), loop the supervisor's desired and observed state;
// - actions are the loop actions with whether each is enabled now and why not, decided here (actionsOf), once for every
//   client, each with its basis; receipts are the outcomes of the last actions taken through a view.
// - asking (the Project scope's alone): the sessions whose agent asks a live omp question now, by the state file each
//   session's omp reports (status --json's reported), as `roundhouse answer` checks it: the view has no Tern to say so.
// A view never carries a session's transcript (its tool steps: stripTranscripts); those are read on demand for one
// project (transcriptOf). An action's basis is what it is decided from (basisOf: the daemon instance, the checkout's
// location, the loop's revision and what was observed, the owner generation it reaches and, for a start or restart, the
// checkout and launch settings it runs with: expectOf): an action names the basis its view showed for it, and one whose
// basis isn't the current one is a stale view's, never applied. What a view only shows (its repo read, receipts, a
// project's display name) is in no basis. Pure: the reads come in.
import { createHash } from "node:crypto";
import { isRecord } from "../runtime/files.ts";
import type { Listed } from "../projects/registry.ts";
import type { Expect } from "../daemon/supervisor.ts";
import type { Repo } from "../tower/facts.ts";
import { askIdOf, rowsOf } from "../tower/facts.ts";
import type { Reported } from "../status/reported.ts";
import type { ShellIssues } from "../tower/issues.ts";
import { issuesKey } from "../tower/issues.ts";
import type { ShellNeeds } from "../tower/needs.ts";
import type { ActivityRow, ShellNeedRow, ShellProject } from "../tower/overview.ts";
import type { FindRow } from "../tower/window.ts";
import { towerView } from "../tower/tower-view.ts";

export const ACTIONS = ["start", "pause", "resume", "drain", "detach", "restart"] as const;
export type Action = (typeof ACTIONS)[number];
export type Scope = { kind: "dashboard" } | { kind: "project"; id: string };
// fresh: read now; stale: the last read is shown (this one failed); missing: the checkout isn't where its state says
// (the last read, if any, is shown); reading: not read yet since the daemon started.
export type ViewState = "fresh" | "stale" | "missing" | "reading";
export interface ActionState { enabled: boolean; why: string | null; basis: string }
type Decision = Omit<ActionState, "basis">;
export interface Receipt { op: string | null; action: Action; outcome: string; message: string | null; client: string; at: number }
// The loop's part as loops.list answers it (src/daemon/supervisor.ts): desired (no op) and observed, null without an entry.
export interface Loop { desired: Record<string, unknown> | null; observed: Record<string, unknown> | null }
export interface ProjectView {
	id: string; revision: number; at: number; state: ViewState; problem: string | null;
	// restart: the running loop started with other settings than the project has now (status settingsChanged): a restart applies them
	settings: { name: string; path: string | null; order: number; slots: number | null; host: string | null; location: string; restart: boolean };
	loop: Loop; actions: Record<Action, ActionState>; receipts: Receipt[];
	summary: ShellProject | null; needs: ShellNeedRow[]; activity: ActivityRow[]; find: FindRow[];
	issues?: ShellIssues | null; decisions?: ShellNeeds | null; asking?: LiveAsk[]; // the Project scope's alone
}
// A live omp question: the session's run id, the ask's id and the run of its omp (generation) an answer is bound to.
export interface LiveAsk { run: string; ask: string; generation: string | null; issue: string; title: string; role: string; since: string | null }

// From a fresh, whole read only: a stale or partial one may name a question already answered.
export function askingOf(repo: Repo | null): LiveAsk[] {
	const s = repo?.status;
	if (!repo || repo.error || !isRecord(s) || (Array.isArray(s.unreadable) && s.unreadable.length)) return [];
	return rowsOf<{ id: unknown; runId?: unknown; title?: unknown; role?: unknown; reported?: Reported | null }>(s.active).flatMap((r) => {
		const ask = r.reported?.state === "waiting_input" ? askIdOf(r) : null;
		return ask && typeof r.runId === "string" && typeof r.id === "string"
			? [{ run: r.runId, ask, generation: typeof r.reported?.generation === "string" ? r.reported.generation : null, issue: r.id, title: typeof r.title === "string" ? r.title : r.id, role: typeof r.role === "string" ? r.role : "", since: r.reported?.since ?? null }] : [];
	});
}

// A status's sessions without their transcripts' steps; the rest as it is.
const withoutSteps = (status: unknown): unknown => {
	if (!isRecord(status)) return status;
	const strip = (list: unknown) => (Array.isArray(list) ? list.map((r) => { if (!isRecord(r)) return r; const { steps: _, ...rest } = r; return rest; }) : list);
	return { ...status, active: strip(status.active), pending: strip(status.pending) };
};
export const stripTranscripts = (repo: Repo): Repo => ({ ...repo, status: withoutSteps(repo.status), ...(repo.last ? { last: { ...repo.last, status: withoutSteps(repo.last.status) } } : {}) });

// One session's transcript steps from a read (its active or pending record, by run id or issue id), or null.
export function transcriptOf(repo: Repo | null, session: string): unknown {
	const s = repo?.status;
	if (!isRecord(s)) return null;
	const all = [...(Array.isArray(s.active) ? s.active : []), ...(Array.isArray(s.pending) ? s.pending : [])];
	const r = all.find((x) => isRecord(x) && (x.runId === session || x.id === session));
	return isRecord(r) ? { session, issue: typeof r.id === "string" ? r.id : null, role: typeof r.role === "string" ? r.role : null, steps: r.steps ?? null } : null;
}

const off = (why: string): Decision => ({ enabled: false, why });
const on: Decision = { enabled: true, why: null };
// What each loop action can do now. Nothing is enabled until the daemon has reconciled the loop since it started (its
// owner unknown), and nothing but a stop while the checkout isn't where its state says.
export function actionsOf(loop: Loop, location: { ok: boolean; why: string | null }): Record<Action, Decision> {
	const d = loop.desired, o = loop.observed;
	if (o?.stale === true) { const no = off("the daemon hasn't reconciled this project's loop yet"); return { start: no, pause: no, resume: no, drain: no, detach: no, restart: no }; }
	const wanted = d?.run === true, alive = o?.alive === true;
	const stopping = wanted || alive ? on : off("its loop isn't running");
	const notWanted = off("the daemon doesn't keep its loop running");
	return {
		start: wanted ? off("its loop is already kept running") : !location.ok ? off(location.why ?? "its checkout isn't there") : alive && d?.stop === "drain" ? off("its loop is draining: start it once it has exited") : on,
		pause: !wanted ? notWanted : d?.mode === "runs" ? off("a Runs-only loop has no scheduling to pause") : d?.paused === true ? off("it is paused") : on,
		resume: !wanted ? notWanted : d?.paused === true ? on : off("it isn't paused"),
		drain: stopping, detach: stopping,
		restart: !wanted ? notWanted : !location.ok ? off(location.why ?? "its checkout isn't there") : on,
	};
}

const digest = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 16);
// What action reaches and runs with, which the supervisor checks again when it acts: the owner generation and, for a
// start, the checkout and launch settings; for a restart, the checkout it relaunches in and the slots it relaunches
// with (launchSlots: the saved count, which projects set changes without moving the loop's revision). The CLI's bulk
// actions bind to it too.
export function expectOf(m: Listed, loop: Loop, action: Action): Expect {
	const owner = typeof loop.observed?.owner === "string" ? loop.observed.owner : null;
	if (action === "start") return { owner, checkout: m.path, launch: { host: m.host, slots: m.slots, name: m.name } };
	if (action !== "restart") return { owner };
	const d = loop.desired, saved = typeof d?.slots === "number" ? d.slots : null;
	return { owner, checkout: m.path, slots: d?.mode === "runs" ? null : m.slots ?? saved };
}
// What action on f's project is decided from: a view whose basis for it differs from this can't authorize it.
export const basisOf = (f: Facts, action: Action) => {
	const { desired: d, observed: o } = f.loop;
	return digest([f.instance, f.member.id, f.member.status, action, d?.revision ?? null, d?.run ?? null, o?.stale ?? null, o?.alive ?? null, o?.act ?? null, expectOf(f.member, f.loop, action)]);
};

// The facts a view is made from. repo: the last read (transcripts stripped), null before the first; readError: why
// this read failed (the last one is shown, stale).
export interface Facts { instance: string; member: Listed; order: number; loop: Loop; repo: Repo | null; readError: string | null; receipts: Receipt[] }
// What changes a view's revision: its facts, not the time it is drawn at.
export const factsDigest = (f: Facts) => digest([f.member, f.order, f.loop, f.repo, f.readError, f.receipts]);

// The view of one project from its facts at now; home: where paths are shown under ~.
export function projectView(f: Facts, revision: number, now: number, home: string): ProjectView {
	const { member: m, loop, repo } = f, located = m.status === "ok";
	const state: ViewState = !located ? "missing" : !repo ? (f.readError ? "stale" : "reading") : f.readError || repo.error ? "stale" : "fresh";
	const problem = !located ? m.why ?? `its checkout is ${m.status}` : f.readError ?? repo?.error ?? null;
	const t = repo ? towerView([repo], now, {}, {}, null, null, home) : null;
	return {
		id: m.id, revision, at: now, state, problem,
		settings: { name: m.shown, path: m.path, order: f.order, slots: m.slots, host: m.host, location: m.status, restart: isRecord(repo?.status) && repo.status.settingsChanged === true },
		loop, actions: withBasis(f, actionsOf(loop, { ok: located, why: m.why })), receipts: f.receipts,
		summary: t?.shell.projects[0] ?? null, needs: t?.shell.needs ?? [], activity: t?.shell.activity ?? [], find: t?.find ?? [],
		issues: repo && t ? t.shellIssues[issuesKey(repo.dir)] ?? null : null, decisions: t?.shellNeeds ?? null, asking: askingOf(repo),
	};
}
const withBasis = (f: Facts, states: Record<Action, Decision>): Record<Action, ActionState> => {
	const out = {} as Record<Action, ActionState>;
	for (const a of ACTIONS) out[a] = { ...states[a], basis: basisOf(f, a) };
	return out;
};

// What a subscription of scope sees of a view: the Dashboard has no project's details.
export function scoped(view: ProjectView, scope: Scope): ProjectView {
	if (scope.kind === "project") return view;
	const { issues: _i, decisions: _d, asking: _a, ...rest } = view;
	return rest;
}
export const inScope = (scope: Scope, id: string) => scope.kind === "dashboard" || scope.id === id;
