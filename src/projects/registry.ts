// The user's project registry (docs/files.md#the-project-registry): which checkouts are listed, in what order, under
// what display name, with which slots and local host preference, in <state home>/registry.json. A member is a checkout
// UUID that d549's resolver (src/runtime/project-state.ts) validated; its location is never stored here: it is the
// checkout the id's state record names. Explicit run intent is kept apart from membership (intents), and an imported one
// is unconfirmed: nothing here starts, stops or adopts a loop.
// Every write takes registry.lock, rereads the file, checks the caller's expected revision, and replaces the file whole
// (atomicWrite), bumping its revision: an interrupted write leaves the previous registry. A registry.json that can't be
// read is refused, never replaced. Removal drops membership only: the id's state dir (its history) is never touched, and
// a project with live or unresolved work can't be removed.
// The Tern plugin's own list (its kv `projects`) is imported with previewImport/applyImport: a preview reports what each
// entry resolves to, and an apply executes exactly the preview it names (its digest), so a changed registry or checkout
// makes it stale instead of doing something else. Importing again changes nothing already imported.
// The daemon serves these through registryMethods (projects.*); `roundhouse projects` (./projects.ts) is their CLI.
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, realpathSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { atomicWrite, isRecord, readJson } from "../runtime/files.ts";
import { fileLock } from "../runtime/file-lock.ts";
import { lockOwner, ownerAlive } from "../runtime/owner-lock.ts";
import { pidAlive } from "../runtime/process.ts";
import { samePath, stateDir } from "../runtime/platform.ts";
import { checkoutOf, isUuid, projectState, projectsDir, recordAt, recordsNaming, requireState, type Flock } from "../runtime/project-state.ts";
import type { RunCommand } from "../runtime/command.ts";
import { clearSteps, loadRecords, stepLines } from "../loop/records.ts";
import { readScopes } from "../loop/scopes.ts";

export const REGISTRY_FILE = "registry.json";
export const REGISTRY_LOCK = "registry.lock";
export const LOOPS_FILE = "loops.json"; // the daemon's desired loops (src/daemon/supervisor.ts); removal reads it
export const HOSTS = ["tern", "headless"] as const;
export type Host = (typeof HOSTS)[number];

export interface Member { id: string; name: string | null; slots: number | null; host: Host | null; added: string }
// run: whether the loop should run; source: who said so (an import's is unconfirmed until a person confirms it).
export interface Intent { run: boolean; host: Host | null; source: "import" | "user"; confirmed: boolean; at: string }
export interface ImportRecord { digest: string; source: string; at: string; added: string[] }
export interface Registry { version: 1; revision: number; projects: Member[]; intents: Record<string, Intent>; imports: ImportRecord[] }

// Why an operation didn't happen: refused (the target or the request can't be used; next says what to do), stale (the
// registry or a checkout changed since the caller's revision or preview), unreadable (registry.json is torn or foreign).
export class RegistryError extends Error {
	constructor(readonly kind: "refused" | "stale" | "unreadable", message: string, readonly next: string | null = null) { super(message); }
}

export interface RegistryDeps {
	env?: NodeJS.ProcessEnv;
	platform?: NodeJS.Platform;
	run: RunCommand;
	write?: (path: string, text: string) => void; // atomicWrite; a test's stand-in fails it
	flock?: Flock;
	now?: () => Date;
}

const files = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform) => {
	const dir = stateDir(env, platform);
	return { dir, file: join(dir, REGISTRY_FILE), lock: join(dir, REGISTRY_LOCK) };
};

const NAME = /^[^\x00-\x1f\x7f]{1,64}$/;
export const validName = (v: unknown): v is string => typeof v === "string" && v === v.trim() && NAME.test(v);
export const validSlots = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 1 && v <= 1000;
export const validHost = (v: unknown): v is Host => typeof v === "string" && (HOSTS as readonly string[]).includes(v);
const nullOr = <T>(ok: (v: unknown) => v is T) => (v: unknown): v is T | null => v === null || ok(v);

const empty = (): Registry => ({ version: 1, revision: 0, projects: [], intents: {}, imports: [] });

// registry.json, validated: an empty registry when there is none; RegistryError unreadable when it isn't one.
export function readRegistry(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Registry {
	const { file } = files(env, platform);
	const absent = Symbol("absent");
	let v: unknown;
	try { v = readJson(file, absent); } catch (e) { throw unreadable(file, e instanceof Error ? e.message : String(e)); }
	if (v === absent) return empty();
	const bad = (why: string) => unreadable(file, why);
	if (!isRecord(v) || v.version !== 1 || typeof v.revision !== "number" || !Number.isSafeInteger(v.revision) || !Array.isArray(v.projects) || !isRecord(v.intents) || !Array.isArray(v.imports)) throw bad("not a version 1 registry");
	const seen = new Set<string>();
	const projects = v.projects.map((p): Member => {
		if (!isRecord(p) || !isUuid(p.id) || seen.has(p.id) || !nullOr(validName)(p.name) || !nullOr(validSlots)(p.slots) || !nullOr(validHost)(p.host) || typeof p.added !== "string") throw bad("a project entry is malformed or repeated");
		seen.add(p.id);
		return { id: p.id, name: p.name, slots: p.slots, host: p.host, added: p.added };
	});
	const intents: Record<string, Intent> = {};
	for (const [id, i] of Object.entries(v.intents)) {
		if (!isUuid(id) || !isRecord(i) || typeof i.run !== "boolean" || !nullOr(validHost)(i.host) || (i.source !== "import" && i.source !== "user") || typeof i.confirmed !== "boolean" || typeof i.at !== "string") throw bad("an intent is malformed");
		intents[id] = { run: i.run, host: i.host, source: i.source, confirmed: i.confirmed, at: i.at };
	}
	const imports = v.imports.map((r): ImportRecord => {
		if (!isRecord(r) || typeof r.digest !== "string" || typeof r.source !== "string" || typeof r.at !== "string" || !Array.isArray(r.added) || !r.added.every(isUuid)) throw bad("an import record is malformed");
		return { digest: r.digest, source: r.source, at: r.at, added: r.added };
	});
	return { version: 1, revision: v.revision, projects, intents, imports };
}
const unreadable = (file: string, why: string) => new RegistryError("unreadable", `can't read ${file}: ${why}`, `Restore it from a backup or move it aside; roundhouse never writes over a registry it can't read.`);

// Runs fn on the registry with registry.lock held (waited for up to 10 s), then writes what fn left, one revision on,
// when fn says it changed something. expected: the revision the caller saw; another is stale.
async function update<T>(deps: RegistryDeps, expected: number | undefined, fn: (r: Registry) => Promise<{ result: T; changed: boolean }>): Promise<T> {
	const { env = process.env, platform = process.platform, write = atomicWrite, flock = (f: string) => fileLock(f, Bun.which, platform) } = deps;
	const { dir, file, lock } = files(env, platform);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	let held = await flock(lock);
	for (const end = Date.now() + 10_000; held.code === 75 && Date.now() < end;) { await Bun.sleep(25); held = await flock(lock); }
	if (held.code === 75) throw new RegistryError("refused", "another change to the registry is still running", "Try again in a moment.");
	// 127: no lock tool; the write is still whole (atomicWrite), as roundhouse init runs unlocked then (withSetupLock)
	if (held.code !== 0 && held.code !== 127) throw new RegistryError("refused", `can't take ${lock}: ${"error" in held ? held.error : `exit ${held.code}`}`);
	try {
		const reg = readRegistry(env, platform);
		if (expected !== undefined && expected !== reg.revision) throw new RegistryError("stale", `the registry is at revision ${reg.revision}, not ${expected}`, "List the projects again and retry with the new revision.");
		const { result, changed } = await fn(reg);
		if (changed) {
			reg.revision += 1;
			write(file, `${JSON.stringify(reg, null, "\t")}\n`);
			if (platform !== "win32") chmodSync(file, 0o600);
		}
		return result;
	} finally {
		if ("release" in held) held.release();
	}
}

const real = (p: string) => { try { return realpathSync(p); } catch { return p; } };

// What a path resolves to: the validated identity of the main checkout it sits in (alias: the path isn't that checkout
// itself, e.g. a linked worktree), or why it can't be listed and the next step.
export type Outcome = "missing" | "uninitialized" | "conflict" | "legacy" | "unresolved";
export type Resolved =
	| { ok: true; id: string; root: string; moved: string | null; alias: boolean }
	| { ok: false; outcome: Outcome; id: string | null; root: string | null; candidates: string[]; why: string; next: string };

export async function resolvePath(deps: RegistryDeps, path: string): Promise<Resolved> {
	const { env = process.env, platform = process.platform, run } = deps;
	if (!existsSync(path)) {
		const candidates = recordsNaming(path, env, platform);
		return { ok: false, outcome: "missing", id: null, root: null, candidates, why: `${path} doesn't exist${candidates.length ? `; the history of ${candidates.join(", ")} names it` : ""}`, next: "If the checkout moved, add or import it from where it is now (its history is kept); else leave it out." };
	}
	const c = await checkoutOf(run, path, env);
	if (!c) return { ok: false, outcome: "unresolved", id: null, root: null, candidates: [], why: `${path} isn't in a git repository`, next: "Pick the project's checkout." };
	const s = await projectState(c, { env, platform, run });
	if (s.ok) return { ok: true, id: s.id, root: s.root, moved: s.moved, alias: !samePath(real(path), s.root, platform) };
	const outcome: Outcome = s.kind === "absent" ? "uninitialized" : s.kind === "missing" ? "missing" : s.kind === "conflict" ? "conflict" : s.kind === "legacy" ? "legacy" : "unresolved";
	return { ok: false, outcome, id: s.id, root: s.root, candidates: s.candidates, why: s.why, next: s.next };
}

// What in the state dir removing or repointing its project would strand, and the next step; null: nothing. A live loop
// (its owner lock), a run record (a blocked one too: its launch or finalizing may still have an outcome, so only the
// human's clearing steps settle it), a record that can't be read, or a saved Run (src/loop/scopes.ts). Unreadable counts.
export function unresolvedWork(st: string): { why: string; next: string } | null {
	const stop = "Stop its loop and finish or resolve that work first; removing it would strand it.";
	if (ownerAlive(lockOwner(join(st, "loop.lock")), pidAlive)) return { why: "a running loop", next: stop };
	try {
		const runs = loadRecords(join(st, "runs")), sc = readScopes(st);
		const blocked = runs.records.filter((r) => r.state === "blocked");
		if (runs.unreadable.length > 0 || runs.records.length > blocked.length || [sc.scopes, sc.starting, sc.members, sc.unreadable].some((l) => l.length > 0)) return { why: "live or recovering sessions, unreadable session records or saved Runs", next: stop };
		if (!blocked.length) return null;
		return {
			why: `blocked sessions whose outcome is unknown: ${blocked.map((r) => `${r.role} ${r.id} (run ${r.runId})`).join(", ")}`,
			next: blocked.map((r) => [`${r.role} ${r.id} (run ${r.runId}):`, ...stepLines(clearSteps(r, join(st, "runs", `${r.runId}.json`)))].join("\n")).join("\n\n"),
		};
	} catch { return { why: "state that can't be read", next: stop }; }
}
export const stateBusy = (st: string): boolean => unresolvedWork(st) !== null;

// Where a member's checkout is, as its state record says, and whether it is there: ok, missing (the folder is gone),
// elsewhere (the folder holds another identity or none: the checkout moved somewhere unknown), forgotten (no state dir:
// deleted, or another state home's) or unsafe (the record can't be trusted).
export type Status = "ok" | "missing" | "elsewhere" | "forgotten" | "unsafe";
export async function locate(deps: RegistryDeps, id: string): Promise<{ path: string | null; status: Status; why: string | null }> {
	const { env = process.env, platform = process.platform, run } = deps;
	const rec = recordAt(join(projectsDir(env, platform), id), id);
	if (rec === null) return { path: null, status: "forgotten", why: `no state for ${id} in ${projectsDir(env, platform)}` };
	if ("bad" in rec) return { path: null, status: "unsafe", why: rec.bad };
	const path = rec.checkout;
	if (!existsSync(path)) return { path, status: "missing", why: `${path} doesn't exist: if it moved, relocate the project to where it is now` };
	const c = await checkoutOf(run, path, env);
	const s = c ? await projectState(c, { env, platform }) : null;
	if (s?.ok && s.id === id) return { path, status: "ok", why: null };
	return { path, status: "elsewhere", why: `${path} no longer holds this project's identity${s && !s.ok ? ` (${s.why})` : ""}` };
}

export interface Listed extends Member { shown: string; path: string | null; status: Status; why: string | null; intent: Intent | null }

export async function listProjects(deps: RegistryDeps): Promise<{ revision: number; projects: Listed[] }> {
	const reg = readRegistry(deps.env, deps.platform);
	const projects = await Promise.all(reg.projects.map(async (m) => {
		const at = await locate(deps, m.id);
		return { ...m, shown: m.name ?? (at.path ? basename(at.path) : m.id), ...at, intent: reg.intents[m.id] ?? null };
	}));
	return { revision: reg.revision, projects };
}

const member = (reg: Registry, id: string) => {
	const i = reg.projects.findIndex((m) => m.id === id);
	if (i < 0) throw new RegistryError("refused", `${id} isn't a listed project`, "List the projects to see their ids.");
	return { i, m: reg.projects[i] as Member };
};

export interface AddRequest { path: string; name?: string | null; slots?: number | null; host?: Host | null; revision?: number }
// Lists the checkout path is in. Adding one already listed returns it unchanged (a retried add), with added false.
export function addProject(deps: RegistryDeps, req: AddRequest): Promise<{ member: Member; added: boolean }> {
	return update<{ member: Member; added: boolean }>(deps, req.revision, async (reg) => {
		const r = await resolvePath(deps, req.path);
		if (!r.ok) throw new RegistryError("refused", r.why, r.next);
		const had = reg.projects.find((m) => m.id === r.id);
		if (had) return { result: { member: had, added: false }, changed: false };
		if (r.moved) await requireState(deps.run, r.root, deps);
		const m: Member = { id: r.id, name: req.name ?? null, slots: req.slots ?? null, host: req.host ?? null, added: (deps.now?.() ?? new Date()).toISOString() };
		reg.projects.push(m);
		return { result: { member: m, added: true }, changed: true };
	});
}

// Unlists id. Its state dir and history stay; refused while that state holds live or unresolved work, or while the
// daemon still wants its loop or hasn't resolved its launch (a backoff's next launch included): unlisted, its intent
// would be stranded.
export function removeProject(deps: RegistryDeps, req: { id: string; revision?: number }): Promise<{ removed: string }> {
	return update(deps, req.revision, async (reg) => {
		const { i } = member(reg, req.id);
		const st = join(projectsDir(deps.env, deps.platform), req.id);
		const work = existsSync(st) ? unresolvedWork(st) : null;
		if (work) throw new RegistryError("refused", `${req.id} has ${work.why}`, work.next);
		const wanted = loopWanted(req.id, deps.env, deps.platform);
		if (wanted) throw new RegistryError("refused", `${req.id} ${wanted}`, "Drain its loop (loops.drain) and let it exit, then remove it.");
		reg.projects.splice(i, 1);
		delete reg.intents[req.id];
		return { result: { removed: req.id }, changed: true };
	});
}

// Why the daemon's loops.json still holds id's loop (wanted, or a launch or signal not yet resolved), or null. A file
// that can't be read counts: what it holds can't be told.
function loopWanted(id: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
	const file = join(stateDir(env, platform), LOOPS_FILE);
	let v: unknown;
	try { v = readJson(file, null); } catch { return `has a loop the daemon can't account for (${file} can't be read)`; }
	if (v === null) return null;
	if (!isRecord(v) || !isRecord(v.loops)) return `has a loop the daemon can't account for (${file} isn't a loops file)`;
	const d = v.loops[id];
	if (!isRecord(d)) return null;
	if (d.run === true) return "has a loop the daemon keeps running";
	return d.launch != null || d.pending != null ? "has a loop launch the daemon hasn't resolved yet" : null;
}

// Moves id to the 0-based place `to` (clamped).
export function moveProject(deps: RegistryDeps, req: { id: string; to: number; revision?: number }): Promise<{ order: string[] }> {
	return update(deps, req.revision, async (reg) => {
		const { i, m } = member(reg, req.id);
		const to = Math.max(0, Math.min(req.to, reg.projects.length - 1));
		if (to !== i) { reg.projects.splice(i, 1); reg.projects.splice(to, 0, m); }
		return { result: { order: reg.projects.map((p) => p.id) }, changed: to !== i };
	});
}

// Sets id's display name, slots or host preference (null clears one; an absent field is left).
export function setProject(deps: RegistryDeps, req: { id: string; name?: string | null; slots?: number | null; host?: Host | null; revision?: number }): Promise<{ member: Member }> {
	return update(deps, req.revision, async (reg) => {
		const { m } = member(reg, req.id);
		const before = JSON.stringify(m);
		if (req.name !== undefined) m.name = req.name;
		if (req.slots !== undefined) m.slots = req.slots;
		if (req.host !== undefined) m.host = req.host;
		return { result: { member: m }, changed: JSON.stringify(m) !== before };
	});
}

// Points id at the checkout path: only one that holds id's own identity (a moved checkout, whose record is rewritten).
// A copy, another project or a checkout with no identity is refused, so membership never moves by name or path alone.
export function relocateProject(deps: RegistryDeps, req: { id: string; path: string; revision?: number }): Promise<{ id: string; path: string }> {
	return update(deps, req.revision, async (reg) => {
		member(reg, req.id);
		const r = await resolvePath(deps, req.path);
		if (!r.ok) throw new RegistryError("refused", r.why, r.next);
		if (r.id !== req.id) throw new RegistryError("refused", `${r.root} is project ${r.id}, not ${req.id}`, "Pick the checkout that holds this project's identity, or add that one as a project of its own.");
		if (r.moved) await requireState(deps.run, r.root, deps);
		return { result: { id: r.id, path: r.root }, changed: false };
	});
}

// ── importing the Tern plugin's list ──────────────────────────────────────────────────────────────

// kv.json's `projects`, as the plugin wrote it ({ path, name?, slots?, run?, since?, restart?, pid? } each, in order):
// the entries, or why the file can't be imported. No projects key is an empty list; a torn file is an error, never one.
export function parseTernKv(text: string): unknown[] | { error: string } {
	let v: unknown;
	try { v = JSON.parse(text); } catch (e) { return { error: `it isn't valid JSON (${e instanceof Error ? e.message : String(e)})` }; }
	if (!isRecord(v)) return { error: "it isn't a JSON object" };
	if (v.projects === undefined || v.projects === null) return [];
	return Array.isArray(v.projects) ? v.projects : { error: "its projects isn't a list" };
}

export type ImportOutcome = "add" | "match" | "alias" | "differs" | Outcome | "invalid";
export interface ImportEntry {
	index: number; path: string | null; name: string | null; slots: number | null; run: boolean; moved: string | null;
	outcome: ImportOutcome; id: string | null; root: string | null; candidates: string[]; sameName: string[];
	intent: boolean; // this import records the entry's run as an unconfirmed intent
	why: string | null; next: string | null;
}
export interface ImportPreview { source: string; revision: number; entries: ImportEntry[]; changes: number; digest: string }

// What importing entries would do, against reg: nothing is written. Each entry, in order: add (a new member), match (listed
// already with the same values), alias (another path of a checkout an earlier entry already brings), differs (listed
// already with another name or slots: the registry's are kept), or why it can't be listed (conflict: a copied identity;
// missing, uninitialized, legacy, unresolved, invalid). pid, since and restart are the old supervisor's bookkeeping, not intent.
async function preview(deps: RegistryDeps, reg: Registry, entries: unknown[], source: string): Promise<ImportPreview> {
	const out: ImportEntry[] = [];
	const firstOf = new Map<string, ImportEntry>();
	for (const [index, raw] of entries.entries()) {
		const e: ImportEntry = { index, path: null, name: null, slots: null, run: false, moved: null, outcome: "invalid", id: null, root: null, candidates: [], sameName: [], intent: false, why: null, next: null };
		out.push(e);
		if (!isRecord(raw) || typeof raw.path !== "string" || !isAbsolute(raw.path)) { e.why = "the entry has no absolute path"; e.next = "Leave it out, or add the checkout by hand."; continue; }
		e.path = raw.path;
		e.name = typeof raw.name === "string" && validName(raw.name.trim()) ? raw.name.trim() : null;
		e.slots = validSlots(raw.slots) ? raw.slots : null;
		e.run = raw.run === true;
		const r = await resolvePath(deps, raw.path);
		if (!r.ok) { Object.assign(e, { outcome: r.outcome, id: r.id, root: r.root, candidates: r.candidates, why: r.why, next: r.next }); continue; }
		e.id = r.id; e.root = r.root; e.moved = r.moved;
		const notes = [r.alias ? `${raw.path} is in the checkout ${r.root}` : null, r.moved ? `moved from ${r.moved}` : null];
		const first = firstOf.get(r.id), had = reg.projects.find((m) => m.id === r.id);
		if (first) {
			e.outcome = "alias";
			notes.push(`the same project as entry ${first.index + 1}${(e.name !== null && e.name !== first.name) || (e.slots !== null && e.slots !== first.slots) ? "; its name and slots aren't used" : ""}`);
		} else {
			firstOf.set(r.id, e);
			const differs = had && [(e.name !== null && e.name !== had.name) ? `name ${JSON.stringify(had.name)} (the Tern list says ${JSON.stringify(e.name)})` : null, (e.slots !== null && e.slots !== had.slots) ? `slots ${had.slots} (the Tern list says ${e.slots})` : null].filter(Boolean);
			e.outcome = !had ? "add" : differs && differs.length ? "differs" : "match";
			if (e.outcome === "differs" && differs) { notes.push(`listed already with ${differs.join(" and ")}: the registry's are kept`); e.next = "Rename it or set its slots if you want the Tern list's."; }
			e.intent = e.run && !reg.intents[r.id];
		}
		e.why = notes.filter(Boolean).join("; ") || null;
	}
	// The same display name on different checkouts (two clones of one repo): shown, never merged.
	const shownOf = new Map<string, string>(); // id -> name it is shown by
	for (const m of reg.projects) {
		const rec = m.name ? null : recordAt(join(projectsDir(deps.env, deps.platform), m.id), m.id);
		shownOf.set(m.id, m.name ?? (rec && "checkout" in rec ? basename(rec.checkout) : m.id));
	}
	const listable = (e: ImportEntry) => e.id !== null && (e.outcome === "add" || e.outcome === "match" || e.outcome === "differs");
	for (const e of out) if (listable(e) && e.id && !shownOf.has(e.id)) shownOf.set(e.id, e.name ?? basename(e.root ?? ""));
	for (const e of out) {
		if (!listable(e) || !e.id) continue;
		const mine = shownOf.get(e.id), self = e.id;
		e.sameName = [...shownOf].filter(([id, n]) => id !== self && n === mine).map(([id]) => id).sort();
	}
	const changes = out.filter((e) => e.outcome === "add").length + out.filter((e) => e.intent).length;
	const digest = createHash("sha256").update(JSON.stringify({ source, revision: reg.revision, entries: out })).digest("hex");
	return { source, revision: reg.revision, entries: out, changes, digest };
}

export async function previewImport(deps: RegistryDeps, entries: unknown[], source: string): Promise<ImportPreview> {
	return preview(deps, readRegistry(deps.env, deps.platform), entries, source);
}

// Executes the preview named by digest, and only it: under the lock the preview is made again, and a different one (the
// registry, a checkout or the list changed) is stale. Adds the new members in the list's order after the existing ones
// and records each run as an unconfirmed intent. Nothing starts. Applying the same list again changes nothing.
export function applyImport(deps: RegistryDeps, entries: unknown[], source: string, digest: string): Promise<ImportPreview & { applied: true }> {
	return update(deps, undefined, async (reg) => {
		const p = await preview(deps, reg, entries, source);
		if (p.digest !== digest) throw new RegistryError("stale", "the registry, a checkout or the Tern list changed since the preview", "Preview the import again and apply the new one.");
		const at = (deps.now?.() ?? new Date()).toISOString(), added: string[] = [];
		for (const e of p.entries) {
			if (!e.id) continue;
			if (e.outcome === "add") {
				if (e.moved && e.root) await requireState(deps.run, e.root, deps);
				reg.projects.push({ id: e.id, name: e.name, slots: e.slots, host: null, added: at });
				added.push(e.id);
			}
			if (e.intent) reg.intents[e.id] = { run: true, host: "tern", source: "import", confirmed: false, at };
		}
		if (p.changes) reg.imports.push({ digest, source, at, added });
		return { result: { ...p, applied: true as const }, changed: p.changes > 0 };
	});
}
