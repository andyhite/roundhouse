// Runs: one issue, or the work under one parent, delegated to the repo's loop owner (src/loop/loop.js) outside continuous
// scheduling. A Run is a scope, kept in <git common dir>/roundhouse/scopes/<issue>.json from before its first claim until
// it ends: { id (the scope's own id, on each of its run records and log lines as scope), kind "issue" or "epic", issue (an
// epic Run's: its parent), models ({ generator, evaluator }: a selector each, null for the project's model or route), plan
// (the issue's frozen publication plan, src/publish/plan.js), workers (an epic Run's: how many sessions it runs at once),
// at }. Its file's name is its issue, made with link(2), so two Runs of one issue can't both exist. An ended Run moves to
// scopes/ended/<scope id>.json with ended and outcome, its history.
// An epic Run reserves each issue under its parent (read live, each round) with a member file of the same name,
// scopes/<member>.json { id (the Run's), kind "member", issue, of (the Run's parent) }, made the same exclusive way: the
// one name an issue Run, another epic Run and the loop's claim (scopeOf, src/loop/runs.js reserve) all check, so no
// issue is ever in two scopes or claimed outside its own. A member is made only after its Run's file and removed before
// it, so one whose Run is gone is a leftover (ended mid-way) that the loop removes.
// Who has a Run once it is saved is decided once, in scopes/<scope id>.decided, made with link(2) too: "taken" by the
// loop's first claim under it (takeScope), "withdrawn" by a start refused after saving it (dropScope). The first to make
// it wins, so a refused start never leaves a claim running without its Run, nor drops a Run the loop already holds.
// An epic Run starts private: its file holds starting { pid (the starting process) } until every issue under it is
// reserved and its start's checks pass (activateScope). The loop admits, publishes and shows only active Runs, so a
// refused start launches nothing; it keeps a starting Run's members, and withdraws one whose starting process is gone.
import { randomBytes } from "node:crypto";
import { closeSync, fsyncSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWrite, readJsonSafe } from "../runtime/files.js";
import { waitsOnYou } from "../issues/status.js";
import { skipReason } from "./admission.js";
import { picks } from "./next.js";

const ID = /^[a-z0-9]+$/; // a kata short id: it names a file and a worktree
export const validIssue = (id) => ID.test(id ?? "");
const dirOf = (statusDir) => join(statusDir, "scopes");
export const scopeFile = (statusDir, issue) => join(dirOf(statusDir), `${issue}.json`);
const labelled = (c, l) => (c.labels ?? []).some((x) => (x?.label ?? x) === l);

// The active Runs, by issue, and their members: { scopes (an epic Run's with members, its member ids), starting (the
// epic Runs still being started, never admitted), members, unreadable (paths) }.
export function readScopes(statusDir) {
	const scopes = [], starting = [], members = [], unreadable = [];
	let names = [];
	try { names = readdirSync(dirOf(statusDir)); } catch {}
	for (const n of names.filter((n) => n.endsWith(".json")).sort()) {
		const s = readJsonSafe(join(dirOf(statusDir), n), null), issue = n.slice(0, -5);
		if (s?.kind === "member" && s.id && s.issue === issue && validIssue(s.of)) members.push(s);
		else if (s?.id && s.issue === issue && s.models && s.plan) (s.starting ? starting : scopes).push(s);
		else unreadable.push(join(dirOf(statusDir), n));
	}
	for (const s of scopes) if (s.kind === "epic") s.members = members.filter((m) => m.id === s.id).map((m) => m.issue);
	return { scopes, starting, members, unreadable };
}

// The id of the active Run issue is in (its own, or the epic Run it is a member of), or null; read on every claim, so a
// claim and a Run never both take one issue.
export const scopeOf = (statusDir, issue) => (validIssue(issue) ? readJsonSafe(scopeFile(statusDir, issue), null)?.id ?? null : null);
// Makes path hold text, or leaves the text another writer put there first: returns what the file holds (null: it was
// removed meanwhile).
function linkOnce(path, text) {
	const tmp = `${path}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
	const fd = openSync(tmp, "w");
	try {
		try { writeFileSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
		linkSync(tmp, path);
		return text;
	} catch (e) {
		if (e.code === "EEXIST") { try { return readFileSync(path, "utf8"); } catch { return null; } }
		throw e;
	} finally { rmSync(tmp, { force: true }); }
}
const decidedFile = (statusDir, scope) => join(dirOf(statusDir), `${scope.id}.decided`);

// What holds issue, as a refusal says it: "a Run of g1 is already active", "g1 is in Run <id> of e1".
export function heldBy(statusDir, issue) {
	const s = readJsonSafe(scopeFile(statusDir, issue), null);
	return s?.kind === "member" ? `${issue} is in Run ${s.id} of ${s.of}` : `a Run of ${issue} is already active`;
}

// Writes data as file's whole content, or returns false when the name is taken: written aside, then linked to its name.
function linkNew(statusDir, file, data) {
	mkdirSync(dirOf(statusDir), { recursive: true, mode: 0o700 });
	const text = JSON.stringify(data);
	return linkOnce(file, text) === text;
}

// Saves a new Run for issue, or returns null when the issue already is in one. An epic Run is saved starting (pid's).
export function createScope(statusDir, { kind = "issue", issue, models, plan, workers = 1 }, now = Date.now(), pid = process.pid) {
	const scope = { id: randomBytes(8).toString("hex"), kind, issue, models, plan, ...(kind === "epic" ? { workers, starting: { pid } } : {}), at: new Date(now).toISOString() };
	return linkNew(statusDir, scopeFile(statusDir, issue), scope) ? scope : null;
}

// Makes a started epic Run active, for the loop to admit: only its starting process calls it, once all is reserved.
export function activateScope(statusDir, scope) {
	const { starting, ...active } = scope;
	atomicWrite(scopeFile(statusDir, scope.issue), JSON.stringify(active));
	return active;
}

// Reserves issue for epic Run scope: null once it is the Run's, else what holds it (its scope or member file; {} if unreadable).
export function reserveMember(statusDir, scope, issue) {
	if (linkNew(statusDir, scopeFile(statusDir, issue), { id: scope.id, kind: "member", issue, of: scope.issue })) return null;
	const s = readJsonSafe(scopeFile(statusDir, issue), null);
	return s?.id === scope.id ? null : s ?? {};
}

// Gives back an epic Run's member: only while the file is still that Run's.
export function releaseMember(statusDir, scope, issue) {
	if (scopeOf(statusDir, issue) === scope.id) rmSync(scopeFile(statusDir, issue), { force: true });
}
const releaseMembers = (statusDir, scope) => { for (const m of readScopes(statusDir).members) if (m.id === scope.id) releaseMember(statusDir, scope, m.issue); };

// The loop claims under scope (src/loop/runs.js reserve, its record already saved; for an epic Run's member, scope.issue is
// the member): true when the Run is the loop's, false when its start was withdrawn. The scope is read after the decision,
// so a withdrawal that removed the file (and its decision) before this made a new one still refuses the claim.
export function takeScope(statusDir, scope) {
	const path = decidedFile(statusDir, scope);
	if (linkOnce(path, "taken") !== "taken") return false;
	if (scopeOf(statusDir, scope.issue) === scope.id) return true;
	rmSync(path, { force: true });
	return false;
}

// Removes a Run whose start was refused after it was saved, members first, unless the loop already took it: true when it
// was removed, false when the loop holds it (the Run started after all).
export function dropScope(statusDir, scope) {
	const path = decidedFile(statusDir, scope);
	if (linkOnce(path, "withdrawn") !== "withdrawn") return false;
	releaseMembers(statusDir, scope);
	if (scopeOf(statusDir, scope.issue) === scope.id) rmSync(scopeFile(statusDir, scope.issue), { force: true });
	rmSync(path, { force: true });
	return true;
}

// Ends a Run: its record goes to scopes/ended with its outcome, then its members, then its active file. Ending one already ended is a no-op.
export function endScope(statusDir, scope, outcome, now = Date.now()) {
	if (scopeOf(statusDir, scope.issue) !== scope.id) return false;
	mkdirSync(join(dirOf(statusDir), "ended"), { recursive: true, mode: 0o700 });
	atomicWrite(join(dirOf(statusDir), "ended", `${scope.id}.json`), JSON.stringify({ ...scope, ended: new Date(now).toISOString(), outcome }));
	releaseMembers(statusDir, scope);
	rmSync(scopeFile(statusDir, scope.issue), { force: true });
	rmSync(decidedFile(statusDir, scope), { force: true });
	return true;
}

// The issues under parent id, read live: { all (id -> kata's child row, every descendant but acceptance entries), work (the
// open ones a session builds now: not a source record, and no open issue under it; a parent of others is built only once
// they are closed, as the issue that rounds them off) }. show(ref): `kata show <ref> --json`, parsed.
export async function membership(show, id) {
	const all = new Map(), waiting = new Set(), todo = [id];
	while (todo.length) {
		const ref = todo.shift();
		for (const c of (await show(ref)).children ?? []) {
			if (labelled(c, "acceptance") || c.short_id === id || all.has(c.short_id)) continue;
			all.set(c.short_id, c);
			if (c.status !== "closed") waiting.add(ref);
			todo.push(c.short_id);
		}
	}
	return { all, work: [...all.values()].filter((c) => c.status !== "closed" && !waiting.has(c.short_id) && !labelled(c, "source")).map((c) => c.short_id) };
}

// Reserves every issue under scope's parent: { members } once all are the Run's, else { conflicts } (each "id (what
// holds it)"), or { problem } when kata can't be read. A refused start gives back what it reserved with dropScope, which
// leaves them to a loop that already claimed under the Run, so the unit is withdrawn or kept whole.
export async function reserveAll(statusDir, scope, show) {
	let tree;
	try { tree = await membership(show, scope.issue); } catch (e) { return { problem: `can't read the issues under ${scope.issue}: ${e.message}` }; }
	const conflicts = [];
	for (const id of tree.all.keys()) {
		const h = reserveMember(statusDir, scope, id);
		if (h) conflicts.push(`${id} (${h.kind === "member" ? `in Run ${h.id} of ${h.of}` : h.id ? `Run ${h.id} of ${h.issue}` : "an unreadable Run file"})`);
	}
	if (conflicts.length) return { conflicts };
	return { members: [...tree.all.keys()] };
}

const issues = (v) => (Array.isArray(v) ? v : v?.issues ?? []);
const heldByRecord = (id, records) => {
	const held = records.find((r) => r.id === id);
	return held ? `${id} is held by a ${held.role} run of the loop (${held.state})` : null;
};
// Why issue id can't start a Run now, or null: open is kata list's open issues, ready kata ready's, as roundhouse next
// reads them; records the loop's saved run records (one for id holds it). A Run takes only what the loop itself would pick.
export function issueRefusal(id, { open, ready, records = [] }) {
	const held = heldByRecord(id, records);
	if (held) return held;
	if (picks(ready, { only: id }).length) return null;
	const issue = issues(open).find((i) => i.short_id === id);
	if (!issue) return `${id} isn't an open issue`;
	return `${id} can't run now: ${skipReason(issue, { open: issues(open), ready: new Set(issues(ready).map((i) => i.short_id)), gate: null, limit: () => null, paused: false, slots: 0, inUse: 0 })}`;
}

// Why parent id can't start an epic Run now, or null: open and records as issueRefusal's. The parent itself is never built,
// so its readiness doesn't matter (its issues wait for their own blockers); a claimed, held or waiting parent is refused.
export function epicRefusal(id, { open, records = [] }) {
	const held = heldByRecord(id, records);
	if (held) return held;
	const issue = issues(open).find((i) => i.short_id === id);
	if (!issue) return `${id} isn't an open issue`;
	if (issue.owner) return `${id} can't run now: owned by ${issue.owner}`;
	if (labelled(issue, "acceptance")) return `${id} is an acceptance criterion: its parent's evaluator checks it`;
	if (labelled(issue, "source")) return `${id} is a tracker ticket's mirror: plan it into issues under a parent of its own first`;
	if (waitsOnYou(issue)) return `${id} can't run now: waiting on you`;
	return null;
}
