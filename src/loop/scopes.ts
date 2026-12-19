// Runs: one issue, or the work under one parent, delegated to the repo's loop owner (src/loop/loop.ts) outside continuous
// scheduling. A Run is a scope, kept in the state dir's scopes/<issue>.json from before its first claim until
// it ends: { id (the scope's own id, on each of its run records and log lines as scope), kind "issue" or "epic", issue (an
// epic Run's: its parent), models ({ generator, evaluator }: a selector each, null for the project's model or route), plan
// (the issue's frozen publication plan, src/publish/plan.ts), workers (an epic Run's: how many sessions it runs at once),
// batch (true on an issue Run that is a capacity boost's temporary slot, roundhouse --boost --batch: it retires once its
// issue closes or waits on you), at }. Its file's name is its issue, made with link(2), so two Runs of one issue can't both
// exist. An ended Run moves to scopes/ended/<scope id>.json with ended and outcome, its history.
// An epic Run reserves each issue under its parent (read live, each round) with a member file of the same name,
// scopes/<member>.json { id (the Run's), kind "member", issue, of (the Run's parent) }, made the same exclusive way: the
// one name an issue Run, another epic Run and the loop's claim (scopeOf, src/loop/runs.ts reserve) all check, so no
// issue is ever in two scopes or claimed outside its own. A member is made only after its Run's file and removed before
// it, so one whose Run is gone is a leftover (ended mid-way) that the loop removes.
// Who has a Run once it is saved is decided once, in scopes/<scope id>.decided, made with link(2) too: "taken" by the
// loop's first claim under it (takeScope), "withdrawn" by a start refused after saving it (dropScope). The first to make
// it wins, so a refused start never leaves a claim running without its Run, nor drops a Run the loop already holds.
// An epic Run starts private: its file holds starting { pid (the starting process) } until every issue under it is
// reserved and its start's checks pass (activateScope); so does an issue Run its start saves (hold), until its checks and
// the owner it goes to are read again. The loop admits, publishes and shows only active Runs, so a
// refused start launches nothing; it keeps a starting Run's members, and withdraws one whose starting process is gone.
// A capacity boost's batch (roundhouse --boost --batch) starts private the same way, each of its issue Runs holding
// starting { pid, batch (the batch's id), kept (true once that start keeps the issue's plan: a withdrawal removes it) },
// and becomes active all at once when scopes/<batch id>.batch is made (commitBatch, link(2)): none of it runs before
// every issue of it is saved and checked, and no file of it is rewritten after, so an ended lane never comes back.
// Controls (controlScope: pause, resume, workers, stop) are each a new revision of the Run, scopes/<scope id>.control.<n>
// { revision n, paused, workers, stopping, at }, made with link(2) so two controls of one revision can't both apply; the
// highest is the Run's state, which readScopes puts on it (revision 0: none yet). Its active file is never rewritten by a
// control, so a control racing the Run's end can't bring it back. An ended Run's history (endScope) keeps its last control
// state, its spend and its publication state.
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { planFile } from "../publish/plan.ts";
import { atomicWrite, readJsonSafe } from "../runtime/files.ts";
import { isObject } from "../config/load.ts";
import { classify, kindWhy } from "../issues/kind.ts";
import { issuesOf, waitsOnYou } from "../issues/status.ts";
import { skipReason } from "./admission.ts";
import { logRecords, tally } from "./budget.ts";
import type { Tally } from "./budget.ts";
import { picks } from "./next.ts";
import type { RunRecord } from "./records.ts";
import { hasCode, messageOf } from "./types.ts";
import type { KataIssue, ShowIssue } from "./types.ts";
import type { LabelEntry } from "../issues/status.ts";

// A Run's frozen publication plan (src/publish/plan.ts), as far as the loop reads it.
export interface ScopePlan { root?: unknown; branch?: string; base?: string | null; epicBase?: string; integration?: string; publish?: string }
// A Run, as saved in scopes/<issue>.json. Its `kind` is "issue" or "epic"; `starting` marks an epic Run, or a boost batch's
// issue Run, still being started (batch: the batch's id; kept: the start keeps the issue's plan).
export interface Scope {
	id: string; kind: string; issue: string;
	models: { generator: string | null; evaluator: string | null } | null;
	plan: ScopePlan;
	workers?: number | null; batch?: boolean; starting?: { pid: number; batch?: string; kept?: boolean }; at: string;
}
// An active Run as readScopes gives it: the saved Run with its latest control state (and an epic Run's members).
export interface ActiveScope extends Scope { revision: number; paused: boolean; stopping: boolean; members?: string[] }
// An epic Run's reservation of one issue under its parent (scopes/<member>.json).
export interface MemberScope { id: string; kind: "member"; issue: string; of: string }
export interface ScopeOutcome { status: string; reason?: string | null; why?: string }
export interface ControlRecord { revision: number; paused?: boolean; workers?: number | null; stopping?: boolean; at?: string }
export type ControlAction = "pause" | "resume" | "workers" | "stop";
// Read directly: refused is set (and nothing else) when the control didn't apply; else scope and control, and unchanged when it already was so.
export type ControlResult = { refused: string; scope?: undefined; control?: undefined; unchanged?: undefined } | { refused?: undefined; scope: ActiveScope; control: ControlRecord; unchanged?: boolean };
export interface Publication { state: "per issue" | "published" | "not published"; target: string | null }
// An ended Run's history (scopes/ended/<id>.json).
export interface EndedScope extends Scope { ended: string; outcome: ScopeOutcome | null; spend: Tally; publication: Publication }
export interface ScopesRead { scopes: ActiveScope[]; starting: Scope[]; members: MemberScope[]; unreadable: string[] }

const isScope = (v: unknown, issue: string): v is Scope => isObject(v) && typeof v.id === "string" && Boolean(v.id) && v.issue === issue && isObject(v.models) && isObject(v.plan);
const isMember = (v: unknown, issue: string): v is MemberScope => isObject(v) && v.kind === "member" && typeof v.id === "string" && Boolean(v.id) && v.issue === issue && typeof v.of === "string" && validIssue(v.of);

const ID = /^[a-z0-9]+$/; // a kata short id: it names a file and a worktree
export const validIssue = (id: string | null | undefined): boolean => ID.test(id ?? "");
const dirOf = (statusDir: string) => join(statusDir, "scopes");
export const scopeFile = (statusDir: string, issue: string): string => join(dirOf(statusDir), `${issue}.json`);
const labelled = (c: { labels?: LabelEntry[] }, l: string) => (c.labels ?? []).some((x) => (typeof x === "string" ? x : x.label) === l);

// The active Runs, by issue, and their members: { scopes (an epic Run's with members, its member ids; each with its control
// state: revision, paused, stopping, and an epic Run's workers as last set), starting (the epic Runs still being started,
// never admitted), members, unreadable (paths) }.
export function readScopes(statusDir: string): ScopesRead {
	const saved: Scope[] = [], starting: Scope[] = [], members: MemberScope[] = [], unreadable: string[] = [];
	let names: string[] = [];
	try { names = readdirSync(dirOf(statusDir)); } catch {}
	const committed = new Set(names.filter((n) => n.endsWith(".batch")).map((n) => n.slice(0, -6)));
	for (const n of names.filter((n) => n.endsWith(".json")).sort()) {
		const s = readJsonSafe(join(dirOf(statusDir), n), null), issue = n.slice(0, -5);
		if (isMember(s, issue)) members.push(s);
		else if (isScope(s, issue)) {
			if (s.starting?.batch && committed.has(s.starting.batch)) { const { starting: _, ...active } = s; saved.push(active); }
			else (s.starting ? starting : saved).push(s);
		} else unreadable.push(join(dirOf(statusDir), n));
	}
	const scopes = saved.map((s) => {
		const c = controlOf(statusDir, s.id, names);
		const active: ActiveScope = Object.assign(s, { revision: c.revision, paused: Boolean(c.paused), stopping: Boolean(c.stopping) }, s.kind === "epic" && c.workers ? { workers: c.workers } : {});
		if (s.kind === "epic") active.members = members.filter((m) => m.id === s.id).map((m) => m.issue);
		return active;
	});
	return { scopes, starting, members, unreadable };
}

// A Run's latest control ({ revision: 0 } before any): names, the scopes folder's listing when the caller has it.
const controlPrefix = (id: string) => `${id}.control.`;
function controlOf(statusDir: string, id: string, names: string[] | null = null): ControlRecord {
	try { names ??= readdirSync(dirOf(statusDir)); } catch { names = []; }
	const top = Math.max(0, ...names.filter((n) => n.startsWith(controlPrefix(id))).map((n) => Number(n.slice(controlPrefix(id).length))).filter(Number.isSafeInteger));
	if (!top) return { revision: 0 };
	const c = readJsonSafe(join(dirOf(statusDir), `${controlPrefix(id)}${top}`), null);
	return isObject(c) ? { revision: typeof c.revision === "number" ? c.revision : top, paused: Boolean(c.paused), stopping: Boolean(c.stopping), workers: typeof c.workers === "number" ? c.workers : null } : { revision: top };
}
const endedFile = (statusDir: string, id: string) => join(dirOf(statusDir), "ended", `${id}.json`);

// Applies a control to the active Run id: action "pause", "resume", "workers" (with workers: an epic Run's, 1 or more) or
// "stop". revision: the Run's revision the control was decided on (null: any). Returns { scope, control, unchanged? } (the
// Run as it is now; unchanged: it already was so, nothing written) or { refused } (why, as the command says it).
export function controlScope(statusDir: string, id: string, action: ControlAction, { revision = null, workers = null, now = Date.now() }: { revision?: number | null; workers?: number | null; now?: number } = {}): ControlResult {
	const r = readScopes(statusDir), scope = r.scopes.find((s) => s.id === id);
	if (!scope) {
		if (r.starting.some((s) => s.id === id)) return { refused: `Run ${id} is still starting: control it once it has started` };
		const ended = validIssue(id) ? readJsonSafe(endedFile(statusDir, id), null) : null;
		const outcome = isObject(ended) && isObject(ended.outcome) ? ended.outcome.status : undefined;
		return { refused: isObject(ended) ? `Run ${id} of ${String(ended.issue)} has ended (${typeof outcome === "string" ? outcome : "ended"}): nothing to control` : `No active Run ${id}` };
	}
	if (revision !== null && revision !== scope.revision) return { refused: `Run ${id} changed since revision ${revision} (it is at ${scope.revision}): read it again` };
	if (scope.stopping) return { refused: `Run ${id} is stopping: it ends once its sessions are finalized` };
	if (action === "workers" && scope.kind !== "epic") return { refused: `Run ${id} runs one issue, one session at a time: only an epic Run takes --workers` };
	const next: { paused: boolean; workers: number | null | undefined; stopping: boolean } = { paused: scope.paused, workers: scope.kind === "epic" ? scope.workers : null, stopping: false };
	if (action === "pause") next.paused = true;
	else if (action === "resume") next.paused = false;
	else if (action === "workers") next.workers = workers;
	else next.stopping = true;
	if (next.paused === scope.paused && next.workers === (scope.kind === "epic" ? scope.workers : null) && !next.stopping) return { scope, control: { revision: scope.revision }, unchanged: true };
	const control: ControlRecord & { revision: number } = { revision: scope.revision + 1, ...next, at: new Date(now).toISOString() };
	if (!linkNew(statusDir, join(dirOf(statusDir), `${controlPrefix(id)}${control.revision}`), control)) return { refused: `Run ${id} changed meanwhile (another control took revision ${control.revision}): read it again` };
	// the Run may have ended between the read and the write: its control then holds nothing
	if (scopeOf(statusDir, scope.issue) !== id) return { refused: `Run ${id} ended meanwhile: nothing to control` };
	return { scope: { ...scope, ...control, workers: next.workers ?? scope.workers }, control };
}

// The id of the active Run issue is in (its own, or the epic Run it is a member of), or null; read on every claim, so a
// claim and a Run never both take one issue.
export const scopeOf = (statusDir: string, issue: string): string | null => {
	if (!validIssue(issue)) return null;
	const s = readJsonSafe(scopeFile(statusDir, issue), null);
	return isObject(s) && typeof s.id === "string" ? s.id : null;
};
// Makes path hold text, or leaves the text another writer put there first: returns what the file holds (null: it was
// removed meanwhile).
function linkOnce(path: string, text: string): string | null {
	const tmp = `${path}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
	const fd = openSync(tmp, "w");
	try {
		try { writeFileSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
		linkSync(tmp, path);
		return text;
	} catch (e) {
		if (hasCode(e, "EEXIST")) { try { return readFileSync(path, "utf8"); } catch { return null; } }
		throw e;
	} finally { rmSync(tmp, { force: true }); }
}
const decidedFile = (statusDir: string, scope: Pick<Scope, "id">) => join(dirOf(statusDir), `${scope.id}.decided`);

// What holds issue, as a refusal says it: "a Run of g1 is already active", "g1 is in Run <id> of e1".
export function heldBy(statusDir: string, issue: string): string {
	const s = readJsonSafe(scopeFile(statusDir, issue), null);
	return isObject(s) && s.kind === "member" ? `${issue} is in Run ${String(s.id)} of ${String(s.of)}` : `a Run of ${issue} is already active`;
}

// Writes data as file's whole content, or returns false when the name is taken: written aside, then linked to its name.
function linkNew(statusDir: string, file: string, data: object): boolean {
	mkdirSync(dirOf(statusDir), { recursive: true, mode: 0o700 });
	const text = JSON.stringify(data);
	return linkOnce(file, text) === text;
}

// Saves a new Run for issue, or returns null when the issue already is in one. An epic Run is saved starting (pid's), and
// so is an issue Run saved with hold (its start's checks still to come, until activateScope) and a batch's issue Run
// (stage: the batch's id, from batchId) until commitBatch.
export function createScope(statusDir: string, { kind = "issue", issue, models, plan, workers = 1, batch = false, stage = null, hold = false }: { kind?: string; issue: string; models: Scope["models"]; plan: ScopePlan; workers?: number | null; batch?: boolean; stage?: string | null; hold?: boolean }, now = Date.now(), pid = process.pid): Scope | null {
	const scope: Scope = { id: randomBytes(8).toString("hex"), kind, issue, models, plan, ...(kind === "epic" ? { workers, starting: { pid } } : {}), ...(batch && kind === "issue" ? { batch: true, ...(stage ? { starting: { pid, batch: stage } } : {}) } : hold && kind === "issue" ? { starting: { pid } } : {}), at: new Date(now).toISOString() };
	return linkNew(statusDir, scopeFile(statusDir, issue), scope) ? scope : null;
}

// Makes a started epic or held issue Run active, for the loop to admit: only its starting process calls it, once all is
// reserved and checked.
export function activateScope(statusDir: string, scope: Scope): Omit<Scope, "starting"> {
	const { starting, ...active } = scope;
	atomicWrite(scopeFile(statusDir, scope.issue), JSON.stringify(active));
	return active;
}

// A batch's lane, still private, saved again by its starting process (its kept mark, its frozen plan): the new scope.
export function restageScope(statusDir: string, scope: Scope): Scope {
	atomicWrite(scopeFile(statusDir, scope.issue), JSON.stringify(scope));
	return scope;
}

// A batch: its id, then every issue Run of it made active at once by its starting process (a single link(2)).
export const batchId = (): string => randomBytes(8).toString("hex");
const batchFile = (statusDir: string, id: string) => join(dirOf(statusDir), `${id}.batch`);
export const commitBatch = (statusDir: string, id: string, now = Date.now()): boolean => linkNew(statusDir, batchFile(statusDir, id), { at: new Date(now).toISOString() });
// Removes each batch file no Run names any more (its lanes all ended); the loop calls it each round. A batch file is made
// only after its lanes, so one that names none is done with.
export function sweepBatches(statusDir: string): void {
	let names: string[] = [];
	try { names = readdirSync(dirOf(statusDir)); } catch {}
	const done = names.filter((n) => n.endsWith(".batch"));
	if (!done.length) return;
	const used = new Set(names.filter((n) => n.endsWith(".json")).map((n) => { const s = readJsonSafe(join(dirOf(statusDir), n), null); return isObject(s) && isObject(s.starting) ? s.starting.batch : undefined; }));
	for (const n of done) if (!used.has(n.slice(0, -6))) rmSync(join(dirOf(statusDir), n), { force: true });
}

// Reserves issue for epic Run scope: null once it is the Run's, else what holds it (its scope or member file; {} if unreadable).
export function reserveMember(statusDir: string, scope: Pick<Scope, "id" | "issue">, issue: string): Record<string, unknown> | null {
	if (linkNew(statusDir, scopeFile(statusDir, issue), { id: scope.id, kind: "member", issue, of: scope.issue })) return null;
	const s = readJsonSafe(scopeFile(statusDir, issue), null);
	if (isObject(s) && s.id === scope.id) return null;
	return isObject(s) ? s : {};
}

// Gives back an epic Run's member: only while the file is still that Run's.
export function releaseMember(statusDir: string, scope: Pick<Scope, "id">, issue: string): void {
	if (scopeOf(statusDir, issue) === scope.id) rmSync(scopeFile(statusDir, issue), { force: true });
}
const releaseMembers = (statusDir: string, scope: Pick<Scope, "id">) => { for (const m of readScopes(statusDir).members) if (m.id === scope.id) releaseMember(statusDir, scope, m.issue); };

// The loop claims under scope (src/loop/runs.ts reserve, its record already saved; for an epic Run's member, scope.issue is
// the member): true when the Run is the loop's, false when its start was withdrawn. The scope is read after the decision,
// so a withdrawal that removed the file (and its decision) before this made a new one still refuses the claim.
export function takeScope(statusDir: string, scope: Pick<Scope, "id" | "issue">): boolean {
	const path = decidedFile(statusDir, scope);
	if (linkOnce(path, "taken") !== "taken") return false;
	if (scopeOf(statusDir, scope.issue) === scope.id) return true;
	rmSync(path, { force: true });
	return false;
}

// Removes a Run whose start was refused after it was saved, members first, unless the loop already took it: true when it
// was removed, false when the loop holds it (the Run started after all).
export function dropScope(statusDir: string, scope: Pick<Scope, "id" | "issue" | "starting">): boolean {
	const path = decidedFile(statusDir, scope);
	if (linkOnce(path, "withdrawn") !== "withdrawn") return false;
	withdraw(statusDir, scope);
	return true;
}
// A batch lane's start that kept its issue's plan takes it back too: nothing of a withdrawn batch stays frozen.
const withdraw = (statusDir: string, scope: Pick<Scope, "id" | "issue" | "starting">) => {
	releaseMembers(statusDir, scope);
	if (scopeOf(statusDir, scope.issue) === scope.id) {
		if (scope.starting?.kept) rmSync(planFile(statusDir, scope.issue), { force: true });
		rmSync(scopeFile(statusDir, scope.issue), { force: true });
	}
	rmSync(decidedFile(statusDir, scope), { force: true });
};

// Ends a Run: its record goes to scopes/ended with its outcome and history (its last control state; spend: the sessions it
// logged, { usd, unknown, sessions }; publication: { state "published", "not published" or "per issue" (a parent that
// publishes nothing of its own: each issue by its own plan), target }), then its members, its control and its active file.
// Returns true once it wrote that record; ending one already ended (or ended part-way: the record is there) writes nothing
// again and only finishes the removal.
export function endScope(statusDir: string, scope: Scope, outcome: ScopeOutcome | null, now = Date.now()): boolean {
	if (scopeOf(statusDir, scope.issue) !== scope.id) return false;
	const fresh = !existsSync(endedFile(statusDir, scope.id));
	if (fresh) {
		mkdirSync(join(dirOf(statusDir), "ended"), { recursive: true, mode: 0o700 });
		const spend = tally(logRecords(join(statusDir, "log.jsonl")).filter((r) => r.scope === scope.id));
		const done = outcome?.status === "closed" && outcome.reason === "done";
		const publication: Publication = { state: scope.kind === "epic" && !scope.plan.root ? "per issue" : done ? "published" : "not published", target: scope.plan.root ? `${scope.plan.branch} into main` : scope.plan.base ?? null };
		atomicWrite(endedFile(statusDir, scope.id), JSON.stringify({ ...scope, ended: new Date(now).toISOString(), outcome, spend, publication }));
	}
	releaseMembers(statusDir, scope);
	let names: string[] = [];
	try { names = readdirSync(dirOf(statusDir)); } catch {}
	for (const n of names.filter((n) => n.startsWith(controlPrefix(scope.id)))) rmSync(join(dirOf(statusDir), n), { force: true });
	rmSync(scopeFile(statusDir, scope.issue), { force: true });
	rmSync(decidedFile(statusDir, scope), { force: true });
	return fresh;
}

// What a stopped Run ends with: nothing more of it runs and its finished work stays; an epic root's branch is not published.
export const stoppedOutcome = (scope: Scope): ScopeOutcome => ({ status: "stopped", reason: `stopped by you: nothing more of it runs and finished work stays${scope.kind === "epic" && scope.plan.root ? `; ${scope.plan.branch} keeps what was integrated, unpublished` : ""}` });

// A Run a cut-off writer left part-way: a withdrawal decided (its .decided says withdrawn) but its files still there, or
// an end whose history is written but whose active file is still there. Finished here, once and quietly, as the writer
// would have: only files still naming this Run go, so a newer Run of the same issue keeps its own. Returns what it
// finished ("withdrawn", "ended") or null for a Run that is whole.
export function settleScope(statusDir: string, scope: Scope): "ended" | "withdrawn" | null {
	if (scopeOf(statusDir, scope.issue) !== scope.id) return null;
	if (existsSync(endedFile(statusDir, scope.id))) { endScope(statusDir, scope, null); return "ended"; }
	let decided: string | null = null;
	try { decided = readFileSync(decidedFile(statusDir, scope), "utf8"); } catch {}
	if (decided !== "withdrawn") return null;
	withdraw(statusDir, scope);
	return "withdrawn";
}

// The ended Runs, newest first (at most limit): their history as endScope wrote it.
const isEnded = (v: unknown): v is EndedScope => isObject(v) && typeof v.id === "string" && Boolean(v.id) && typeof v.ended === "string" && Boolean(v.ended);
export function endedScopes(statusDir: string, limit = 20): EndedScope[] {
	let names: string[] = [];
	try { names = readdirSync(join(dirOf(statusDir), "ended")); } catch {}
	return names.filter((n) => n.endsWith(".json")).map((n) => readJsonSafe(join(dirOf(statusDir), "ended", n), null)).filter(isEnded)
		.sort((a, b) => b.ended.localeCompare(a.ended)).slice(0, limit);
}

// The issues under parent id, read live: { all (id -> kata's child row, every deliverable descendant: no criterion
// or malformed record, nor anything under one), work (the open ones a session builds now: not a source record, and no
// open issue under it; a parent of others is built only once they are closed, as the issue that rounds them off) }. An
// open malformed child is never work but still holds its parent back, since it may be a deliverable whose markers broke.
// show(ref): `kata show <ref> --json`, parsed.
export interface Membership { all: Map<string, KataIssue>; work: string[] }
export async function membership(show: ShowIssue, id: string): Promise<Membership> {
	const all = new Map<string, KataIssue>(), waiting = new Set<string>(), todo = [id];
	for (let ref = todo.shift(); ref !== undefined; ref = todo.shift()) {
		for (const c of (await show(ref)).children ?? []) {
			const cid = c.short_id, kind = classify(c, { parent: ref }).kind;
			if (kind === "malformed" && c.status !== "closed") waiting.add(ref);
			if (cid === undefined || (kind !== "issue" && kind !== "epic") || cid === id || all.has(cid)) continue;
			all.set(cid, c);
			if (c.status !== "closed") waiting.add(ref);
			todo.push(cid);
		}
	}
	return { all, work: [...all].filter(([cid, c]) => c.status !== "closed" && !waiting.has(cid) && !labelled(c, "source")).map(([cid]) => cid) };
}

// Reserves every issue under scope's parent: { members } once all are the Run's, else { conflicts } (each "id (what
// holds it)"), or { problem } when kata can't be read. A refused start gives back what it reserved with dropScope, which
// leaves them to a loop that already claimed under the Run, so the unit is withdrawn or kept whole.
export async function reserveAll(statusDir: string, scope: Scope, show: ShowIssue): Promise<{ members: string[] } | { conflicts: string[] } | { problem: string }> {
	let tree: Membership;
	try { tree = await membership(show, scope.issue); } catch (e) { return { problem: `can't read the issues under ${scope.issue}: ${messageOf(e)}` }; }
	const conflicts: string[] = [];
	for (const id of tree.all.keys()) {
		const h = reserveMember(statusDir, scope, id);
		if (h) conflicts.push(`${id} (${h.kind === "member" ? `in Run ${String(h.id)} of ${String(h.of)}` : h.id ? `Run ${String(h.id)} of ${String(h.issue)}` : "an unreadable Run file"})`);
	}
	if (conflicts.length) return { conflicts };
	return { members: [...tree.all.keys()] };
}

const heldByRecord = (id: string, records: RunRecord[]) => {
	const held = records.find((r) => r.id === id);
	return held ? `${id} is held by a ${held.role} run of the loop (${held.state})` : null;
};
// Why issue id can't start a Run now, or null: open is kata list's open issues, ready kata ready's, as roundhouse next
// reads them; records the loop's saved run records (one for id holds it). A Run takes only what the loop itself would pick.
export function issueRefusal(id: string, { open, ready, records = [] }: { open: unknown; ready: unknown; records?: RunRecord[] }): string | null {
	const held = heldByRecord(id, records);
	if (held) return held;
	if (picks(ready, { only: id }).length) return null;
	const issue = issuesOf(open).find((i) => i.short_id === id);
	if (!issue) return `${id} isn't an open issue`;
	return `${id} can't run now: ${skipReason(issue, { open: issuesOf(open), ready: new Set(issuesOf(ready).map((i) => i.short_id)), gate: null, limit: () => null, paused: false, slots: 0, inUse: 0 })}`;
}

// Why parent id can't start an epic Run now, or null: open and records as issueRefusal's. The parent itself is never built,
// so its readiness doesn't matter (its issues wait for their own blockers); a claimed, held or waiting parent is refused.
export function epicRefusal(id: string, { open, records = [] }: { open: unknown; records?: RunRecord[] }): string | null {
	const held = heldByRecord(id, records);
	if (held) return held;
	const issue = issuesOf(open).find((i) => i.short_id === id);
	if (!issue) return `${id} isn't an open issue`;
	if (issue.owner) return `${id} can't run now: owned by ${issue.owner}`;
	const kind = kindWhy(issue);
	if (kind) return `${id} can't run now: ${kind}`;
	if (labelled(issue, "source")) return `${id} is a tracker ticket's mirror: plan it into issues under a parent of its own first`;
	if (waitsOnYou(issue)) return `${id} can't run now: waiting on you`;
	return null;
}
