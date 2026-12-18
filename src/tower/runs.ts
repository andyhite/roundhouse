// The tower's Runs: what the Project block's inspector offers and shows about the Runs of one project (runsOf), from its
// status read and its issue tree. Pure; towerView (src/tower/tower-view.ts) hands it each project's facts and issueTree
// list. The Run itself is the loop's (src/loop/scopes.ts); `roundhouse run` and `roundhouse --run` check every start and
// control again, so an offer here is what the block draws, never what lets a Run start.

import { isObject } from "../config/load.ts";
import type { MergeEntry, RunScope, Status } from "./facts.ts";
import type { IssueRow, IssueView, ViewRow } from "./issues.ts";

// What runsOf answers, and what boostOf and batchOf say: the Project block's Runs, the capacity boost on offer and the temporary slots a batch runs.
export interface RunRequest { id: string; number: number | null; wait: string }
export interface ActiveRunView {
	id: string; kind: string; issue: string; state: string; label: string; revision: number; workers: number; busy: number; progress: { closed: number; total: number } | null;
	requests: RunRequest[]; note: string; stop: string; models: { generator: string | null; evaluator: string | null }; batch?: true;
}
export interface Offer { kind: string; open: number; ready: number; waiting: number; external: { id: string; title: string }[] }
export interface Runs {
	owner: string | null; active: ActiveRunView[]; history: Record<string, { id: string; text: string; reason: string; ended: string | null }[]>; offers: Record<string, Offer>; models: string[];
}
export interface BoostOffer {
	from: number; add: number; to: number; starts: { id: string; title: string; role: string }[]; waits: { id: string; title: string; why?: string; text: string }[]; expect: string; plan: string; owner: string;
}
export interface Batch { count: number; slots: number | null }

const PHASE: Record<string, string> = { stopping: "Stopping", paused: "Paused", running: "Running", approval: "Awaiting approval", merge: "Awaiting merge",
	checks: "Checks running", merging: "Merging", request: "Merge request open", waiting: "Waiting" };
// A followed request's wait (src/publish/pulls.ts's merging entry), as liveActivity reads it: a person's approval or merge, its
// checks, the forge merging it, or open with nothing more known (a round that couldn't read it, or no such word). Ordered:
// the first a Run's requests hold is its state.
const WAITS = ["approval", "merge", "checks", "merging", "request"];
const waitOf = (m: MergeEntry): string => (String(m.state).startsWith("not followed") ? "request" : m.wait === "approval" || m.wait === "merge" ? m.wait
	: m.kind === "pending" ? (m.checking ? "checks" : "merging") : "request");
const MAX_MODELS = 12;
const labelled = (i: IssueRow, l: string) => i.labels.includes(l);
// A criterion or a task (src/issues/kind.ts, as a row's labels show it) is never a Run's work, nor makes its issue a parent.
const step = (i: IssueRow) => labelled(i, "acceptance") || labelled(i, "task");
const waitsOnYou = (i: IssueRow) => ["needs-human", "stuck"].includes(i.attention?.state ?? "");
const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
// A model selector as a person reads it: null is the project's own (its model or route).
const modelText = (m: string | null | undefined) => m ?? "Project routing";

// What an ended Run's history line says it came to (scopes.ts endScope's outcome and publication).
function outcomeOf(r: RunScope) {
	const st = r.outcome?.status;
	if (st === "stopped") return "Stopped";
	if (st === "held") return "Held for you";
	if (st !== "closed") return "Ended";
	if (r.publication?.state === "published") return "Merged";
	if (r.publication?.state === "per issue") return "Done";
	return "Closed";
}

// The selectors a Run may pick for a role: the ones the project's config names (model, its roles, the route's tiers),
// each once, at most MAX_MODELS. Never a selector nothing configures.
function modelsOf(config: unknown): string[] {
	const out = new Set<string>(), add = (v: unknown) => { if (typeof v === "string" && v.trim()) out.add(v.trim()); };
	const c = isObject(config) ? config : {}, m = c.model;
	if (typeof m === "string") add(m);
	else if (isObject(m)) for (const k of ["default", "generator", "evaluator"]) add(m[k]);
	const route = isObject(c.route) ? c.route : {};
	for (const t of Object.values(isObject(route.tiers) ? route.tiers : {})) add(typeof t === "string" ? t : isObject(t) ? t.model : undefined);
	return [...out].slice(0, MAX_MODELS);
}

// One project's Runs (s: its status read, null with none; list: issueTree's rows, the issue view's in the same order;
// live: the read is fresh and whole, so it may offer a start). Returns null with no read, else:
// - owner: the running loop's run as `--owner` takes it (owner.json run, the loop's start in ms, in decimal: the CLI compares
//   String(owner.run)); "none" with no loop; null when the running loop names no such run (from before Runs, or unreadable),
//   so no control is offered under a token the CLI would refuse;
// - active: each active Run { id, kind, issue, state
//   (stopping, paused, running, then by its requests approval, merge, checks, merging or request, else waiting), label (its
//   words), revision, workers (an issue Run's 1), busy (its sessions running now), progress ({ closed, total } of an epic
//   Run's members, live: one added counts, one closed long ago counts closed; null for an issue Run), requests (the merge
//   requests already submitted for its issue or its members, which the loop follows: [{ id, number, wait }]), note (what
//   it waits on: its sessions finishing while it stops, its requests, else, from a live read, what its open work waits on;
//   "" when nothing known says), stop (what Stop does to it, after "Stop unfinished work in <title>."), models
//   ({ generator, evaluator }: selectors, null for the project's) };
// - history: { [issue]: [{ id, text, reason, ended }] }: its ended Runs, newest first, each one line as History shows it;
// - offers: { [issue]: { kind, open, ready, waiting, external: [{ id, title }] } }: the issues a Run may start on now, while
//   live: an issue the loop would pick (in the queue, unowned, a leaf) or a parent with open work under it (unowned, not
//   waiting on you, no acceptance or tracker mirror), neither in a Run nor under or over an issue in one. An epic's open
//   counts its open descendants that are work, ready the ones the loop would pick now, external the open issues outside
//   it that block them (the Run never takes those);
// - models: the selectors the dialog offers beside Project routing (modelsOf).
export function runsOf(s: Status | null, list: IssueRow[], live: boolean): Runs | null {
	if (!s) return null;
	const byId = new Map(list.map((i): [string, IssueRow] => [i.id, i]));
	const runs = Array.isArray(s.runs) ? s.runs.filter((r) => r && typeof r.id === "string" && typeof r.issue === "string") : [];
	const active = s.active ?? [], merging = Array.isArray(s.merging) ? s.merging : [];
	const held = new Set(runs.flatMap((r) => [r.issue, ...(Array.isArray(r.members) ? r.members : [])]));
	const under = (id: string) => list.filter((i) => i.path?.includes(id) && !step(i));
	const owner = !s.running ? "none" : typeof s.run === "number" && Number.isSafeInteger(s.run) && s.run >= 0 ? String(s.run) : null;
	const out: Runs = { owner, active: [], history: {}, offers: {}, models: modelsOf(s.config?.effective) };
	const sessions = new Set([...active, ...(s.pending ?? [])].map((x) => x.id)); // what a session holds now: an owned issue without one is interrupted
	for (const r of runs) {
		const busy = active.filter((x) => x.scope === r.id).length;
		const members = Array.isArray(r.members) ? r.members : [];
		const mine = new Set([r.issue, ...(r.kind === "epic" ? members : [])]);
		const requests = merging.filter((m) => m && mine.has(m.id)).map((m): RunRequest => ({ id: m.id, number: m.pr?.number ?? null, wait: waitOf(m) }))
			.sort((a, b) => Number(b.id === r.issue) - Number(a.id === r.issue) || WAITS.indexOf(a.wait) - WAITS.indexOf(b.wait));
		const first = WAITS.find((w) => requests.some((q) => q.wait === w));
		const state = r.stopping ? "stopping" : r.paused ? "paused" : busy ? "running" : first ?? "waiting";
		const open = members.filter((m) => byId.get(m)?.state === "open").length;
		const ref = (q: RunRequest) => (q.number != null ? `!${q.number}` : q.id);
		const target = r.plan?.root ? "main" : r.plan?.base ?? "main";
		const said = requests.length === 1 ? `Merge request ${ref(requests[0])} · ${requests[0].id === r.issue ? target : byId.get(requests[0].id)?.title ?? requests[0].id}`
			: requests.length ? `${requests.length} merge requests open · ${requests.map((q) => `${ref(q)} ${PHASE[q.wait].toLowerCase()}`).join(" · ")}` : "";
		const note = [r.stopping && busy ? `${plural(busy, "session")} finishing` : "", said || (state === "waiting" && live ? waitingOn(r, members, byId, sessions) : "")].filter(Boolean).join(" · ");
		out.active.push({ id: r.id, kind: r.kind === "epic" ? "epic" : "issue", issue: r.issue, state, label: PHASE[state],
			revision: typeof r.revision === "number" && Number.isSafeInteger(r.revision) ? r.revision : 0, workers: r.kind === "epic" ? r.workers ?? 1 : 1, busy,
			progress: r.kind === "epic" ? { closed: members.length - open, total: members.length } : null, requests, note,
			stop: stopWords(r, busy, requests.map(ref)),
			models: { generator: r.models?.generator ?? null, evaluator: r.models?.evaluator ?? null }, ...(r.batch ? { batch: true } : {}) });
	}
	for (const r of Array.isArray(s.endedRuns) ? s.endedRuns : []) {
		if (!r || typeof r.issue !== "string") continue;
		const p = r.plan ?? {}, n = r.kind === "epic" ? r.workers ?? 1 : 1;
		const usd = typeof r.spend?.usd === "number" ? ` · $${r.spend.usd.toFixed(2)}${r.spend.unknown ? "+" : ""}` : "";
		const text = [`${r.batch ? "Temporary slot" : "Manual Run"} · ${outcomeOf(r)}`, plural(n, "worker"), `${modelText(r.models?.generator)} / ${modelText(r.models?.evaluator)}`,
			p.root ? p.branch : p.base ?? "main", p.publish].filter(Boolean).join(" · ") + usd;
		(out.history[r.issue] ??= []).push({ id: r.id, text, reason: typeof r.outcome?.reason === "string" ? r.outcome.reason : "", ended: r.ended ?? null });
	}
	if (!live) return out;
	for (const i of list) {
		if (i.state !== "open" || i.context || step(i) || labelled(i, "source") || i.owner || held.has(i.id)) continue;
		if (i.path?.some((p) => held.has(p))) continue; // inside a Run already: that Run's
		const work = under(i.id), openWork = work.filter((x) => x.state === "open");
		if (openWork.length) {
			if (waitsOnYou(i) || openWork.some((x) => held.has(x.id))) continue;
			const ids = new Set(work.map((x) => x.id));
			const isLeaf = (x: IssueRow) => !openWork.some((y) => y.parent === x.id);
			// picked by the loop now: in its queue, a leaf, unowned and with no open blocker
			const ready = openWork.filter((x) => x.queue != null && isLeaf(x) && !x.owner && !x.blockedBy.length).length;
			const external = [...new Set(openWork.flatMap((x) => x.blockedBy).filter((b) => !ids.has(b) && b !== i.id))].map((b) => ({ id: b, title: byId.get(b)?.title ?? b }));
			out.offers[i.id] = { kind: "epic", open: openWork.length, ready, waiting: openWork.length - ready, external };
		} else if (i.queue != null && !i.blockedBy.length) {
			out.offers[i.id] = { kind: "issue", open: 1, ready: 1, waiting: 0, external: [] };
		}
	}
	return out;
}

// What a live Run with no session and no request waits on, from its open work (an epic's open members, an issue Run's
// issue) as kata and the loop say it: needs you, a claim no session holds (interrupted), an open blocker, picked by the
// loop next; else that none of it is ready, or that all of it is closed. Never a reason nothing shows.
function waitingOn(r: RunScope, members: string[], byId: Map<string, IssueRow>, sessions: Set<string>): string {
	const work = (r.kind === "epic" ? members : [r.issue]).flatMap((id) => { const i = byId.get(id); return i?.state === "open" ? [i] : []; });
	if (!work.length) return r.kind === "epic" ? "Every issue under it is closed" : "";
	const count = (f: (i: IssueRow) => unknown) => work.filter(f).length;
	const parts: [number, string, string][] = [[count(waitsOnYou), "needs you", "need you"], [count((i) => !waitsOnYou(i) && i.owner && !sessions.has(i.id)), "interrupted", "interrupted"],
		[count((i) => i.blockedBy.length && !i.owner), "blocked", "blocked"], [count((i) => i.queue != null && !i.owner && !i.blockedBy.length && !waitsOnYou(i)), "ready to start", "ready to start"]];
	const said = parts.filter(([n]) => n).map(([n, one, many]) => (r.kind === "epic" ? `${n} ${n === 1 ? one : many}` : one[0].toUpperCase() + one.slice(1)));
	return said.length ? said.join(" · ") : r.kind === "epic" ? `${plural(work.length, "open issue")}, none ready to start` : "Not ready to start";
}

// What Stop does to Run r (busy: its sessions now; refs: its submitted requests' words), as the loop does it
// (src/loop/loop.ts holdStopped, requestsOf): its sessions finish and are kept, nothing new starts; a submitted request is
// neither closed nor cancelled, so it can still merge while the loop follows it; an epic integrated on its own branch
// with no request of its own is held unpublished; the project loop goes on. Then when the Run ends.
function stopWords(r: RunScope, busy: number, refs: string[]): string {
	const n = refs.length, list = n > 1 ? `${refs.slice(0, -1).join(", ")} and ${refs.at(-1)}` : refs[0];
	const out = [busy === 1 ? "Its running session finishes and is kept; nothing new starts." : busy ? `Its ${busy} running sessions finish and are kept; nothing new starts.` : "Nothing new starts."];
	if (n) out.push(`Merge request${n === 1 ? "" : "s"} ${list} ${n === 1 ? "was" : "were"} already submitted: the stop doesn't close or cancel ${n === 1 ? "it" : "them"}, so ${n === 1 ? "it" : "each"} can still merge. The loop follows ${n === 1 ? "it" : "each"} with no new work.`);
	if (r.kind === "epic" && r.plan?.root && !refs.length) out.push(`What is integrated on ${r.plan.branch ?? "its branch"} stays unpublished: the epic is held for you until you reply.`);
	out.push("Completed work stays and the project loop is left alone.");
	const end = busy === 1 ? "it finishes" : "they finish", merged = n === 1 ? "the request merges or closes" : "every request has merged or closed";
	out.push(busy && n ? `It ends once ${end} and ${merged}.` : busy ? `It ends once ${end}.` : n ? `It ends once ${merged}.` : "It ends now.");
	return out.join(" ");
}

// The capacity boost one project's loop offers, as the Project block's Queue and the dashboard's slots draw it (s: its
// status read; view: its issueView, for titles and the Queue's words for each role; live: the read is fresh and whole).
// null with no offer (none, no gain, or a read that isn't fresh enough to act on), else { from (the regular slots now), add
// (how many would start), to, starts: [{ id, title, role }] in the loop's order, waits: [{ id, title, text, why? }] (each
// pick that would still wait: one sentence, and a collision's evidence), expect (what `roundhouse --boost --expect` takes: the starts' ids), plan (the
// offer's key, what --plan takes), owner (the loop's run, what --owner takes) }. The offer is the loop's own projection; the loop checks
// that plan again before anything changes. An offer with no key (a loop that predates it) is none: it couldn't be confirmed.
export function boostOf(s: Status | null, view: Pick<IssueView, "rows" | "queue">, live: boolean): BoostOffer | null {
	// the loop keeps its run as a number (owner.json), --owner takes its digits, as runsOf encodes it
	const run = s?.run, owner = typeof run === "number" && Number.isSafeInteger(run) && run >= 0 ? String(run) : null;
	const b = live && s?.running && owner ? s.boost : null;
	if (!owner || !b || !Number.isSafeInteger(b.slots) || !Array.isArray(b.starts) || !b.starts.length || typeof b.plan !== "string") return null;
	const row = (id: string) => view.rows.find((r) => r.issue === id && !r.context);
	const title = (id: string, t?: string) => row(id)?.title ?? t ?? id;
	const roles = new Map(view.queue?.next.flatMap((x) => { const id = view.rows[x.at - 1]?.issue; return id === undefined ? [] : [[id, x.role] as const]; }));
	const starts = b.starts.map((p) => ({ id: p.id, title: title(p.id, p.title), role: roles.get(p.id) ?? (p.role === "evaluator" ? "Review" : "Implement") }));
	// a collision names the work it waits for, as the Queue's Held back does; its evidence (shared files, a link) is the why
	const waits = (Array.isArray(b.waits) ? b.waits : []).map((w) => ({ id: w.id, title: title(w.id, w.title), ...(w.with ? { why: w.why } : {}),
		text: w.with ? `“${title(w.id, w.title)}” would wait. It may change the same files as “${title(w.with)}”.` : `“${title(w.id, w.title)}” would wait: ${w.why}.` }));
	return { from: b.slots, add: starts.length, to: b.slots + starts.length, starts, waits, expect: starts.map((x) => x.id).join(","), plan: b.plan, owner };
}

// A capacity boost's temporary slots now (s: the status read): { count, slots (the regular limit they return to) }, else null.
export function batchOf(s: Status | null): Batch | null {
	const count = (Array.isArray(s?.runs) ? s.runs : []).filter((r) => r?.batch).length;
	return count && s ? { count, slots: typeof s.slots === "number" && Number.isSafeInteger(s.slots) ? s.slots : null } : null;
}

// The Issues rows say a Run's state on its own issue (rows: issueView's, changed in place): an epic Run's parent, and an
// issue Run's issue while no session shows its own activity. Its key is the browser's: run (it runs), run-wait (paused,
// stopping or waiting for work), awaiting-approval or awaiting-merge (its merge requests'), verifying or merging (their
// checks, the forge merging one). Its ticket says the issue is in progress while a Run works it (backlog or to do
// otherwise reads as untouched beside the Run's state).
const RUN_KEY: Record<string, string> = { running: "run", paused: "run-wait", stopping: "run-wait", waiting: "run-wait", request: "run-wait", approval: "awaiting-approval",
	merge: "awaiting-merge", checks: "verifying", merging: "merging" };
export function markRuns(rows: ViewRow[], runs: Runs | null | undefined): void {
	for (const r of runs?.active ?? []) {
		const row = rows.find((x) => x.issue === r.issue && !x.closed && !x.context);
		if (!row) continue;
		if (row.ticket === "backlog" || row.ticket === "todo") row.ticket = "in-progress";
		if (r.kind === "epic" || !row.activity) row.activity = { key: RUN_KEY[r.state], label: r.label, run: true };
	}
}
