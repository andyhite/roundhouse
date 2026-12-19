// Where a project's files live (docs/files.md):
// - .roundhouse/config.json, committed: the project's settings (src/config/load.ts reads it).
// - .roundhouse/.gitignore, committed: holds /state.json, so the identity below is never committed.
// - .roundhouse/state.json, ignored, in the main checkout only: {"id":"<uuid>"}, the checkout's identity. A linked worktree's
//   copy (omp worktree add clones ignored files) is never read: the identity is always the main checkout's, found from git.
// - <state home>/projects/<uuid>/ (stateDir: $XDG_STATE_HOME/roundhouse, ~/.local/state/roundhouse, %LOCALAPPDATA%\roundhouse):
//   the private state every worktree of the checkout shares (records, locks, history, feed), with project.json naming
//   the checkout that owns it, so a copied checkout (same uuid, other path, original still there) is told apart from a
//   moved one (the recorded checkout is gone or holds another id).
// projectState only reads; setUpIdentity (roundhouse init) is the one writer of the identity and the record, and
// requireState (what a command that writes state calls) adopts a move by rewriting the record's checkout.
import { randomUUID } from "node:crypto";
import { linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { atomicWrite, errCode, isRecord } from "./files.ts";
import { fileLock, type FileLockResult } from "./file-lock.ts";
import { samePath, stateDir } from "./platform.ts";
import type { RunCommand } from "./command.ts";

export const PROJECT_DIR = ".roundhouse";
export const CONFIG_FILE = ".roundhouse/config.json";
export const IDENTITY_FILE = ".roundhouse/state.json";
export const IGNORE_FILE = ".roundhouse/.gitignore";
export const IGNORE_LINE = "/state.json";
// Before .roundhouse/: the settings at the repo root and the state in <git common dir>/roundhouse (roundhouse upgrade moves both).
export const LEGACY_CONFIG = ".roundhouse.json";
export const LEGACY_STATE = "roundhouse";
export const RECORD = "project.json";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

// The repo's git common dir and its main checkout (root), each resolved: the main checkout is the common dir's parent,
// or for a separate git dir the first worktree git lists. null outside a git repo.
export interface Checkout { common: string; root: string }

const real = (p: string) => { try { return realpathSync(p); } catch { return p; } };

export async function checkoutOf(run: RunCommand, cwd: string, env: NodeJS.ProcessEnv): Promise<Checkout | null> {
	const r = await run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, env });
	if (r.code || !r.out.trim()) return null;
	const common = real(r.out.trim());
	if (basename(common) === ".git") return { common, root: dirname(common) };
	const w = await run(["git", "worktree", "list", "--porcelain"], { cwd, env });
	const first = w.code ? undefined : w.out.match(/^worktree (.+)$/m)?.[1];
	return { common, root: real(first ?? dirname(common)) };
}

export const projectsDir = (env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform) => join(stateDir(env, platform), "projects");
export const legacyStateDir = (common: string) => join(common, LEGACY_STATE);

// ok: the checkout's state dir (made by setUpIdentity, so it exists); moved: the checkout the record named when this
// one is that checkout moved (requireState rewrites the record), else null.
export interface ProjectState extends Checkout { ok: true; id: string; dir: string; moved: string | null }

// Why there is no usable state, and the next step:
// - absent: no identity and no record naming this path (a fresh clone, a project never set up): roundhouse init.
// - missing: no identity, but a record names this path (git clean -fdx removed it, or a new clone at a reused path):
//   candidates are those records' ids; init --reconnect <id> or init --new.
// - legacy: the state is still in <git common dir>/roundhouse (or an upgrade didn't finish): roundhouse upgrade.
// - malformed: state.json isn't {"id": <uuid>}.
// - unsafe: .roundhouse, state.json or the state dir is a symlink or not what it should be, or the record names another id.
// - tracked: state.json is committed (a clone would carry it).
// - unregistered: the id has no state dir in this user's state home (another user's or state root's, or it was deleted).
// - conflict: a copy: the record's checkout still exists and holds this id.
export type StateKind = "absent" | "missing" | "legacy" | "malformed" | "unsafe" | "tracked" | "unregistered" | "conflict";
export interface StateProblem extends Checkout { ok: false; kind: StateKind; id: string | null; candidates: string[]; why: string; next: string }

// The lstat of p, or null when nothing is there.
const lstatOf = (p: string) => { try { return lstatSync(p); } catch (e) { if (errCode(e) === "ENOENT" || errCode(e) === "ENOTDIR") return null; throw e; } };

// The id a checkout's state.json holds: { id }, null (no file), or { bad } (why it can't be used).
function identityAt(root: string): { id: string } | { bad: string; unsafe: boolean } | null {
	const dir = lstatOf(join(root, PROJECT_DIR));
	if (!dir) return null;
	if (!dir.isDirectory()) return { bad: `${join(root, PROJECT_DIR)} is ${dir.isSymbolicLink() ? "a symlink" : "not a directory"}`, unsafe: true };
	const file = join(root, IDENTITY_FILE), st = lstatOf(file);
	if (!st) return null;
	if (!st.isFile()) return { bad: `${file} is ${st.isSymbolicLink() ? "a symlink" : "not a file"}`, unsafe: true };
	let parsed: unknown;
	try { parsed = JSON.parse(readFileSync(file, "utf8")); } catch { return { bad: `${file} isn't valid JSON`, unsafe: false }; }
	if (!isRecord(parsed) || !isUuid(parsed.id)) return { bad: `${file} must be {"id": "<uuid>"}, a lowercase UUID`, unsafe: false };
	return { id: parsed.id };
}

// The record of a state dir: its checkout, or why it can't be trusted.
export function recordAt(dir: string, id: string): { checkout: string } | { bad: string } | null {
	const st = lstatOf(dir);
	if (!st) return null;
	if (!st.isDirectory()) return { bad: `${dir} is ${st.isSymbolicLink() ? "a symlink" : "not a directory"}` };
	const file = join(dir, RECORD), f = lstatOf(file);
	if (!f || !f.isFile()) return { bad: `${file} is ${f ? "not a file" : "missing"}` };
	let parsed: unknown;
	try { parsed = JSON.parse(readFileSync(file, "utf8")); } catch { return { bad: `${file} isn't valid JSON` }; }
	if (!isRecord(parsed) || parsed.id !== id || typeof parsed.checkout !== "string") return { bad: `${file} doesn't name id ${id} and a checkout` };
	return { checkout: parsed.checkout };
}

// Where id's loop may be launched now: the checkout its record names, links in that path followed, holding id's own
// identity; else why not and the next step. Read only. The daemon spawns at path (not the recorded name), so a link
// retargeted after this check can't move the launch; run --checkout <id> catches a path replaced in between.
export function launchCheckout(id: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): { path: string } | { why: string; next: string } {
	const dir = join(projectsDir(env, platform), id), rec = recordAt(dir, id);
	if (rec === null) return { why: `no state for ${id} in ${projectsDir(env, platform)}`, next: "Run roundhouse doctor in its checkout." };
	if ("bad" in rec) return { why: rec.bad, next: `Move ${dir} aside and restore it from a backup.` };
	const relocate = `If ${id}'s checkout moved, point the project at where it is now (projects.relocate), then start its loop again.`;
	let path: string;
	try { path = realpathSync(rec.checkout); } catch { return { why: `${rec.checkout} doesn't exist`, next: relocate }; }
	const there = identityAt(path);
	if (there === null) return { why: `${rec.checkout} holds no roundhouse identity`, next: relocate };
	if ("bad" in there) return { why: there.bad, next: relocate };
	if (there.id !== id) return { why: `${rec.checkout} now holds project ${there.id}, not ${id}`, next: relocate };
	return { path };
}

// The ids whose records name root as their checkout (the histories a checkout that lost its identity could reconnect to).
export function recordsNaming(root: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
	let names: string[];
	try { names = readdirSync(projectsDir(env, platform)); } catch { return []; }
	return names.filter((id) => { if (!isUuid(id)) return false; const r = recordAt(join(projectsDir(env, platform), id), id); return r !== null && "checkout" in r && samePath(r.checkout, root, platform); }).sort();
}

export interface StateOptions { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; run?: RunCommand; ignoreLegacy?: boolean; flock?: Flock }

// The checkout's state, read only: nothing is made, moved or rewritten. With run, a committed state.json is refused
// (tracked; one git call); without it that check is skipped (a read that must stay cheap: the tower's refresh). ignoreLegacy:
// a legacy store beside the identity isn't a problem (roundhouse upgrade, which moves it).
export async function projectState(checkout: Checkout, { env = process.env, platform = process.platform, run, ignoreLegacy = false }: StateOptions = {}): Promise<ProjectState | StateProblem> {
	const { common, root } = checkout;
	const problem = (kind: StateKind, why: string, next: string, id: string | null = null, candidates: string[] = []): StateProblem => ({ ok: false, common, root, kind, id, candidates, why, next });
	const legacy = !ignoreLegacy && lstatOf(legacyStateDir(common));
	const upgrade = () => problem("legacy", `${root} still keeps its state in ${legacyStateDir(common)}`, `Stop its loop and sessions, then run roundhouse upgrade in ${root} (docs/files.md#upgrading).`);
	const own = identityAt(root);
	if (own === null) {
		if (legacy) return upgrade();
		const candidates = recordsNaming(root, env, platform);
		if (candidates.length) return problem("missing", `${join(root, IDENTITY_FILE)} is missing, and the state ${candidates.length > 1 ? `of ${candidates.length} projects names` : "of a project names"} this path (${candidates.join(", ")})`,
			`If this is that checkout (its ${IDENTITY_FILE} was removed, as git clean -fdx does), run roundhouse init --reconnect ${candidates[0]}; if it is a new clone at a reused path, run roundhouse init --new for an identity of its own.`, null, candidates);
		return problem("absent", `${root} has no roundhouse identity (${IDENTITY_FILE})`, `Run roundhouse init in ${root}.`);
	}
	if ("bad" in own) return own.unsafe
		? problem("unsafe", `${own.bad}: roundhouse never follows a link there`, `Replace it with a real directory and file, then run roundhouse init.`)
		: problem("malformed", own.bad, `Restore it, or run roundhouse init --reconnect <id> with the id this checkout had (roundhouse doctor lists the state that names this path), or roundhouse init --new for a fresh identity.`, null, recordsNaming(root, env, platform));
	const { id } = own;
	if (run && (await run(["git", "ls-files", "-z", "--", IDENTITY_FILE], { cwd: root, env })).out.trim())
		return problem("tracked", `${IDENTITY_FILE} is committed, so every clone would carry this checkout's identity`, `Run git rm --cached ${IDENTITY_FILE} in ${root}, commit it, and keep ${IGNORE_LINE} in ${IGNORE_FILE}.`, id);
	if (legacy) return upgrade();
	const dir = join(projectsDir(env, platform), id), rec = recordAt(dir, id);
	if (rec === null) return problem("unregistered", `${root}'s identity ${id} has no state in ${projectsDir(env, platform)} (another user's or state home's, or it was deleted)`,
		`Run roundhouse in the state home that holds it (its XDG_STATE_HOME), or roundhouse init --new for a fresh identity and history here.`, id);
	if ("bad" in rec) return problem("unsafe", rec.bad, `Move ${dir} aside and restore it from a backup, or run roundhouse init --new for a fresh identity.`, id);
	if (samePath(rec.checkout, root, platform)) return { ok: true, common, root, id, dir, moved: null };
	const there = identityAt(rec.checkout);
	if (there && "id" in there && there.id === id)
		return problem("conflict", `${root} carries the identity of ${rec.checkout}, which still exists: it is a copy`,
			`Give this copy an identity of its own with roundhouse init --new in ${root}: ${rec.checkout} and its state stay as they are.`, id);
	return { ok: true, common, root, id, dir, moved: rec.checkout };
}

// The state of the checkout cwd is in, for a command that writes it: the state dir, or an Error naming why there is none
// and the next step. A moved checkout's record is rewritten to name it. expect: the id the caller was asked to run (run
// --checkout); another is refused before anything is written.
export async function requireState(run: RunCommand, cwd: string, { env = process.env, platform = process.platform, expect }: StateOptions & { expect?: string } = {}): Promise<ProjectState> {
	const checkout = await checkoutOf(run, cwd, env);
	if (!checkout) throw new Error(`${cwd} isn't in a git repo`);
	const s = await projectState(checkout, { env, platform, run });
	if (!s.ok) throw Object.assign(new Error(`${s.why}. ${s.next}`), { state: s });
	if (expect !== undefined && s.id !== expect) throw new Error(`${s.root} is project ${s.id}, not ${expect}: its checkout moved or was replaced. Nothing was started or changed. Point ${expect} at where its checkout is now (roundhouse projects set <project> --path <dir>), then try again.`);
	if (s.moved) writeRecord(s.dir, s.id, s.root);
	return s;
}

// Why the checkout cwd is in isn't project want, or null when it is: read only, so a command bound to a project
// (--project, --checkout) refuses before it reads or writes anything of another one at that path.
export async function notProject(run: RunCommand, cwd: string, env: NodeJS.ProcessEnv, want: string): Promise<string | null> {
	const checkout = await checkoutOf(run, cwd, env);
	if (!checkout) return `${cwd} isn't in a git repo, so it isn't project ${want}.`;
	const s = await projectState(checkout, { env });
	if (!s.ok) return `${s.root} can't be confirmed as project ${want}: ${s.why}. ${s.next}`;
	return s.id === want ? null : `${s.root} is project ${s.id} now, not ${want}: its checkout moved or was replaced. Point ${want} at where its checkout is now (roundhouse projects set <project> --path <dir>), then try again.`;
}

// The state dir of the checkout cwd is in, for a read: the dir, or null with no usable state (nothing made or changed).
export async function readStateDir(run: RunCommand, cwd: string, { env = process.env, platform = process.platform }: StateOptions = {}): Promise<string | null> {
	const checkout = await checkoutOf(run, cwd, env);
	if (!checkout) return null;
	const s = await projectState(checkout, { env, platform });
	return s.ok ? s.dir : null;
}

const writeRecord = (dir: string, id: string, root: string) => atomicWrite(join(dir, RECORD), JSON.stringify({ id, checkout: root, at: new Date().toISOString() }, null, "\t") + "\n");

export const SETUP_LOCK = "roundhouse-setup.lock";

// Runs fn with <git common dir>/roundhouse-setup.lock held, so one init at a time reads and sets up a repo's identity:
// between a winner's record and its state.json, another init would read the path as one that lost its identity
// (missing). Waited for (up to a minute); no lock tool (127): run unlocked, createOnly still picks one winner.
// flock: how the lock is asked for (fileLock by default; a test's world grants it in-process).
export type Flock = (file: string) => Promise<FileLockResult>;
export async function withSetupLock<T>(checkout: Checkout, fn: () => Promise<T>, { env = process.env, platform = process.platform, flock }: StateOptions = {}): Promise<T> {
	const file = join(checkout.common, SETUP_LOCK);
	flock ??= (f) => fileLock(f, (name) => Bun.which(name, { PATH: env.PATH ?? "" }), platform);
	for (const until = Date.now() + 60_000; ;) {
		const lock = await flock(file);
		if ("release" in lock) { try { return await fn(); } finally { lock.release(); } }
		if (lock.code === 127) return fn();
		if (lock.code !== 75) throw new Error(`couldn't take ${file}: ${"error" in lock && lock.error ? lock.error : `status ${lock.code}`}`);
		if (Date.now() > until) throw new Error(`${file} stayed held for a minute: another roundhouse init is setting up ${checkout.root}. Run it again once that one is done`);
		await Bun.sleep(50);
	}
}

// Writes text to path only when nothing is there: a temp file linked into place, so a reader never sees a part and two
// writers can't both win. false: the path was there.
function createOnly(path: string, text: string, mode = 0o600): boolean {
	const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
	writeFileSync(tmp, text, { mode });
	try { linkSync(tmp, path); return true; } catch (e) { if (errCode(e) === "EEXIST") return false; throw e; } finally { rmSync(tmp, { force: true }); }
}

// .roundhouse/ as a real directory, and .roundhouse/.gitignore holding /state.json (its other lines kept). Returns what it wrote.
export function ensureIgnore(root: string): string[] {
	const dir = join(root, PROJECT_DIR), st = lstatOf(dir);
	if (st && !st.isDirectory()) throw new Error(`${dir} is ${st.isSymbolicLink() ? "a symlink" : "not a directory"}: replace it with a directory`);
	if (!st) mkdirSync(dir);
	const file = join(root, IGNORE_FILE), f = lstatOf(file);
	if (f && !f.isFile()) throw new Error(`${file} is ${f.isSymbolicLink() ? "a symlink" : "not a file"}: replace it with a file`);
	if (!f) { if (createOnly(file, `${IGNORE_LINE}\n`, 0o644)) return [IGNORE_FILE]; }
	const text = readFileSync(file, "utf8");
	if (text.split(/\r?\n/).some((l) => l.trim() === IGNORE_LINE)) return [];
	writeFileSync(file, `${text}${text && !text.endsWith("\n") ? "\n" : ""}${IGNORE_LINE}\n`);
	return [IGNORE_FILE];
}

// roundhouse init's identity step, for the main checkout: .roundhouse/.gitignore, then an identity and its state dir.
// - none yet (absent): a new uuid, its state dir (0700) and record, then state.json, linked into place so two inits at
//   once end with one identity (the loser removes its empty dir and takes the winner's).
// - reconnect: the id must have a state dir here whose record names this path, or a checkout that no longer holds it;
//   state.json is written with it and the record names this checkout. Never another live checkout's.
// - fresh (--new): a new identity, replacing a missing, malformed, unregistered or copied one; nothing else is touched.
// - ok: kept (a moved checkout's record is rewritten). Every other state refuses with why and the next step.
// Returns the state and what it did, as lines for init's report.
export function setUpIdentity(run: RunCommand, checkout: Checkout, opts: StateOptions & { reconnect?: string; fresh?: boolean } = {}): Promise<{ state: ProjectState; did: string[] }> {
	return withSetupLock(checkout, () => setUp(run, checkout, opts), opts);
}

async function setUp(run: RunCommand, checkout: Checkout, { env = process.env, platform = process.platform, reconnect, fresh = false, ignoreLegacy = false }: StateOptions & { reconnect?: string; fresh?: boolean }): Promise<{ state: ProjectState; did: string[] }> {
	const { root } = checkout, did: string[] = [];
	if (reconnect !== undefined && fresh) throw new Error("--reconnect and --new can't be used together");
	if (reconnect !== undefined && !isUuid(reconnect)) throw new Error(`--reconnect takes a lowercase UUID, got ${JSON.stringify(reconnect)}`);
	for (const f of ensureIgnore(root)) did.push(`wrote ${f} (${IGNORE_LINE})`);
	for (let attempt = 0; attempt < 3; attempt++) {
		const s = await projectState(checkout, { env, platform, run, ignoreLegacy });
		if (s.ok && reconnect === undefined && !fresh) {
			if (s.moved) { writeRecord(s.dir, s.id, root); did.push(`kept identity ${s.id} (moved from ${s.moved})`); } else did.push(`kept identity ${s.id}`);
			return { state: s, did };
		}
		if (!s.ok && (s.kind === "legacy" || s.kind === "unsafe" || s.kind === "tracked")) throw new Error(`${s.why}. ${s.next}`);
		if (reconnect !== undefined) {
			if (s.ok && s.id === reconnect) return { state: s, did: [...did, `kept identity ${s.id}`] };
			if (s.ok || (s.kind !== "missing" && s.kind !== "malformed")) throw new Error(`--reconnect is for a checkout whose ${IDENTITY_FILE} is missing or broken; this one ${s.ok ? `has identity ${s.id}` : `is ${s.kind}: ${s.why}`}.`);
			const dir = join(projectsDir(env, platform), reconnect), rec = recordAt(dir, reconnect);
			if (rec === null) throw new Error(`there is no state for ${reconnect} in ${projectsDir(env, platform)}.`);
			if ("bad" in rec) throw new Error(`${rec.bad}.`);
			if (!samePath(rec.checkout, root, platform)) {
				const there = identityAt(rec.checkout);
				if (there && "id" in there && there.id === reconnect) throw new Error(`${reconnect} belongs to ${rec.checkout}, which still holds it: a checkout never takes another's state.`);
			}
			writeRecord(dir, reconnect, root);
			atomicWrite(join(root, IDENTITY_FILE), JSON.stringify({ id: reconnect }) + "\n");
			did.push(`reconnected identity ${reconnect} (its state in ${dir})`);
			return { state: { ok: true, ...checkout, id: reconnect, dir, moved: null }, did };
		}
		if (s.ok && fresh) throw new Error(`${root} already has identity ${s.id}, which owns its state: --new is for a checkout whose identity is missing, broken, unregistered or copied.`);
		if (!s.ok && s.kind !== "absent" && !fresh) throw new Error(`${s.why}. ${s.next}`);
		const id = randomUUID(), dir = join(projectsDir(env, platform), id);
		mkdirSync(projectsDir(env, platform), { recursive: true, mode: 0o700 });
		mkdirSync(dir, { mode: 0o700 });
		writeRecord(dir, id, root);
		const text = JSON.stringify({ id }) + "\n";
		if (fresh) atomicWrite(join(root, IDENTITY_FILE), text);
		else if (!createOnly(join(root, IDENTITY_FILE), text)) { rmSync(dir, { recursive: true, force: true }); continue; } // another init won: take its identity
		did.push(`${fresh && !s.ok && s.kind !== "absent" ? "replaced the identity with" : "made identity"} ${id} (state in ${dir})`);
		return { state: { ok: true, ...checkout, id, dir, moved: null }, did };
	}
	throw new Error(`${join(root, IDENTITY_FILE)} kept changing while init ran: run it again`);
}
