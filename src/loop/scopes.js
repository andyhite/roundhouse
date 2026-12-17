// Runs: one issue delegated to the repo's loop owner (src/loop/loop.js) outside continuous scheduling. A Run is a scope,
// kept in <git common dir>/roundhouse/scopes/<issue>.json from before its first claim until its issue is closed:
// { id (the scope's own id, on each of its run records and log lines as scope), kind "issue", issue, models
// ({ generator, evaluator }: a selector each, null for the project's model or route), plan (the issue's frozen publication
// plan, src/publish/plan.js), at }. Its file's name is its issue, made with link(2), so two Runs of one issue can't both
// exist. An ended Run moves to scopes/ended/<scope id>.json with ended and outcome, its history.
// Who has a Run once it is saved is decided once, in scopes/<scope id>.decided, made with link(2) too: "taken" by the
// loop's first claim under it (takeScope), "withdrawn" by a start refused after saving it (dropScope). The first to make
// it wins, so a refused start never leaves a claim running without its Run, nor drops a Run the loop already holds.
import { randomBytes } from "node:crypto";
import { closeSync, fsyncSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWrite, readJsonSafe } from "../runtime/files.js";
import { skipReason } from "./admission.js";
import { picks } from "./next.js";

const ID = /^[a-z0-9]+$/; // a kata short id: it names a file and a worktree
export const validIssue = (id) => ID.test(id ?? "");
const dirOf = (statusDir) => join(statusDir, "scopes");
export const scopeFile = (statusDir, issue) => join(dirOf(statusDir), `${issue}.json`);

// The active Runs, by issue: { scopes, unreadable (paths) }.
export function readScopes(statusDir) {
	const scopes = [], unreadable = [];
	let names = [];
	try { names = readdirSync(dirOf(statusDir)); } catch {}
	for (const n of names.filter((n) => n.endsWith(".json")).sort()) {
		const s = readJsonSafe(join(dirOf(statusDir), n), null);
		if (s?.id && s.issue === n.slice(0, -5) && s.models && s.plan) scopes.push(s); else unreadable.push(join(dirOf(statusDir), n));
	}
	return { scopes, unreadable };
}

// The active Run's id for issue, or null; read on every claim, so a claim and a Run's start never both take one issue.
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

// Saves a new Run for issue, or returns null when one already exists. Exclusive: the whole file is written aside, then
// linked to its name, which fails if the name is taken.
export function createScope(statusDir, { issue, models, plan }, now = Date.now()) {
	mkdirSync(dirOf(statusDir), { recursive: true, mode: 0o700 });
	const scope = { id: randomBytes(8).toString("hex"), kind: "issue", issue, models, plan, at: new Date(now).toISOString() };
	const text = JSON.stringify(scope);
	return linkOnce(scopeFile(statusDir, issue), text) === text ? scope : null;
}

// The loop claims under scope (src/loop/runs.js reserve, its record already saved): true when the Run is the loop's,
// false when its start was withdrawn. The scope is read after the decision, so a withdrawal that removed the file (and
// its decision) before this made a new one still refuses the claim.
export function takeScope(statusDir, scope) {
	const path = decidedFile(statusDir, scope);
	if (linkOnce(path, "taken") !== "taken") return false;
	if (scopeOf(statusDir, scope.issue) === scope.id) return true;
	rmSync(path, { force: true });
	return false;
}

// Removes a Run whose start was refused after it was saved, unless the loop already took it: true when it was removed,
// false when the loop holds it (the Run started after all).
export function dropScope(statusDir, scope) {
	const path = decidedFile(statusDir, scope);
	if (linkOnce(path, "withdrawn") !== "withdrawn") return false;
	if (scopeOf(statusDir, scope.issue) === scope.id) rmSync(scopeFile(statusDir, scope.issue), { force: true });
	rmSync(path, { force: true });
	return true;
}

// Ends a Run: its record goes to scopes/ended with its outcome, then its active file goes. Ending one already ended is a no-op.
export function endScope(statusDir, scope, outcome, now = Date.now()) {
	if (scopeOf(statusDir, scope.issue) !== scope.id) return false;
	mkdirSync(join(dirOf(statusDir), "ended"), { recursive: true, mode: 0o700 });
	atomicWrite(join(dirOf(statusDir), "ended", `${scope.id}.json`), JSON.stringify({ ...scope, ended: new Date(now).toISOString(), outcome }));
	rmSync(scopeFile(statusDir, scope.issue), { force: true });
	rmSync(decidedFile(statusDir, scope), { force: true });
	return true;
}

const issues = (v) => (Array.isArray(v) ? v : v?.issues ?? []);
// Why issue id can't start a Run now, or null: open is kata list's open issues, ready kata ready's, as roundhouse next
// reads them; records the loop's saved run records (one for id holds it). A Run takes only what the loop itself would pick.
export function issueRefusal(id, { open, ready, records = [] }) {
	const held = records.find((r) => r.id === id);
	if (held) return `${id} is held by a ${held.role} run of the loop (${held.state})`;
	if (picks(ready, { only: id }).length) return null;
	const issue = issues(open).find((i) => i.short_id === id);
	if (!issue) return `${id} isn't an open issue`;
	return `${id} can't run now: ${skipReason(issue, { open: issues(open), ready: new Set(issues(ready).map((i) => i.short_id)), gate: null, limit: () => null, paused: false, slots: 0, inUse: 0 })}`;
}
