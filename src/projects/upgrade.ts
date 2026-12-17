// roundhouse upgrade: moves a project from the layout before .roundhouse/ to the current one (docs/files.md#upgrading):
// - the private state, <git common dir>/roundhouse, into the project's state dir (src/runtime/project-state.ts), after the
//   checkout's identity is set up (setUpIdentity, ignoring the legacy store it is about to move);
// - .roundhouse.json into .roundhouse/config.json, byte for byte, committed on main as one commit when it can be (main's
//   checkout is on main and has no local changes to it), else left in the working tree with the git commands that commit it.
// It acts on the repo's main checkout whichever checkout it runs in, and refuses, changing nothing, while anything is active:
// a live loop owner, a verify holding or waiting for a slot, the publish lock held, or a run record whose session may
// still run. The state move is restartable: per top-level entry the legacy one is renamed in when the destination has none
// (across devices: copied to <name>.upgrade-partial there, renamed into place, then the source removed), dropped when the
// destination holds identical content, and refused when it differs (nothing is ever overwritten). Absolute paths of the old
// dir inside the moved files (records name their status files, the feed its own path) are rewritten to the new one.
// Any interruption converges on a rerun. main(deps) (argv as after `roundhouse`) returns the exit code, printing through
// stdout/stderr; commands run in cwd with env through run, alive(pid) is the liveness test and rename the move, so tests run it in-process.
import { cpSync, existsSync, lstatSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import type { Stats } from "node:fs";
import { join } from "node:path";
import { CONFIG } from "../config/load.ts";
import { LEGACY_CONFIG, IGNORE_FILE, IDENTITY_FILE, checkoutOf, legacyStateDir, projectState, setUpIdentity } from "../runtime/project-state.ts";
import { errCode } from "../runtime/files.ts";
import { fileLock } from "../runtime/file-lock.ts";
import { lockOwner, ownerAlive } from "../runtime/owner-lock.ts";
import { pidAlive } from "../runtime/process.ts";
import { runCommand } from "../runtime/command.ts";
import { verifyState } from "../publish/checks.ts";
import { loadRecords } from "../loop/records.ts";
import { messageOf } from "./setup.ts";
import type { CliDeps } from "./setup.ts";

const usage = "usage: roundhouse upgrade";
const PARTIAL = ".upgrade-partial", TMP = ".upgrade-tmp";
export interface UpgradeDeps extends CliDeps { alive?: (pid: unknown) => boolean; rename?: typeof renameSync }

const lstatOf = (p: string): Stats | null => { try { return lstatSync(p); } catch (e) { if (errCode(e) === "ENOENT" || errCode(e) === "ENOTDIR") return null; throw e; } };

// Whether a and b hold the same thing: the same bytes, the same link target, or the same names holding the same things.
function same(a: string, b: string): boolean {
	const x = lstatOf(a), y = lstatOf(b);
	if (!x || !y) return false;
	if (x.isSymbolicLink() || y.isSymbolicLink()) return x.isSymbolicLink() && y.isSymbolicLink() && readlinkSync(a) === readlinkSync(b);
	if (x.isDirectory() || y.isDirectory()) {
		if (!x.isDirectory() || !y.isDirectory()) return false;
		const na = readdirSync(a).sort(), nb = readdirSync(b).sort();
		return na.length === nb.length && na.every((n, i) => n === nb[i] && same(join(a, n), join(b, n)));
	}
	return x.isFile() && y.isFile() && readFileSync(a).equals(readFileSync(b));
}

// Every regular file under dir (links are never followed).
function files(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.isFile() ? [join(dir, e.name)] : []));
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, stdout = console.log, stderr = console.error, platform = process.platform, alive = pidAlive, rename = renameSync }: UpgradeDeps): Promise<number> {
	if (argv.slice(1).some((a) => a === "--help" || a === "-h")) { stdout(usage); return 0; }
	if (argv.length > 1) { stderr(usage); return 2; }
	const refuse = (why: string[], tail = "Nothing changed.") => { stderr(`${why.join("\n")}\n${tail}`); return 1; };
	const checkout = await checkoutOf(run, cwd, env);
	if (!checkout) return refuse(["roundhouse upgrade runs inside a git repository."]);
	const { common, root } = checkout;
	const legacy = legacyStateDir(common), legacyConfig = join(root, LEGACY_CONFIG), config = join(root, CONFIG);
	const legacySt = lstatOf(legacy), hasConfig = lstatOf(legacyConfig) !== null;
	if (!legacySt && !hasConfig) { stdout(`Nothing to upgrade: ${root} has no ${LEGACY_CONFIG} and no ${legacy}.`); return 0; }
	if (legacySt && !legacySt.isDirectory()) return refuse([`${legacy} is not a directory (a link or a file): roundhouse never follows it. Move it aside, then run roundhouse upgrade again.`]);

	// Everything that may still act on the old or new store.
	const current = await projectState(checkout, { env, ignoreLegacy: true });
	const stores = [...(legacySt ? [legacy] : []), ...(current.ok ? [current.dir] : [])];
	const active: string[] = [];
	for (const st of stores) {
		const owner = lockOwner(join(st, "loop.lock"));
		if (ownerAlive(owner, alive)) active.push(`a loop runs (pid ${String(owner?.pid)}, ${join(st, "loop.lock")}): stop it first (roundhouse --stop --now).`);
		for (const sub of ["verify", "verify/pre"]) {
			const v = verifyState(join(st, sub), { alive });
			for (const h of [...v.holders, ...v.waiting]) active.push(`a roundhouse verify (pid ${h.pid}) holds or waits for a check slot (${join(st, sub)}): let it finish.`);
		}
		const { records, unreadable } = loadRecords(join(st, "runs"));
		for (const f of unreadable) active.push(`${f} is not a readable run record, so its session can't be told apart from a live one: check it, then fix or delete it.`);
		for (const r of records) if (r.state !== "done" && r.state !== "blocked") active.push(`${r.role} ${r.id} (run ${r.runId}, ${r.state}) may still be running: let its session finish or stop it, then clear the record.`);
	}
	if (active.length) return refuse([`roundhouse upgrade moves files that are in use:`, ...active.map((a) => `- ${a}`)]);

	// What it would collide with, before anything is moved.
	const clashes: string[] = [];
	if (current.ok && legacySt) for (const n of readdirSync(legacy)) { const d = join(current.dir, n); if (!n.endsWith(PARTIAL) && lstatOf(d) && !same(join(legacy, n), d)) clashes.push(`${join(legacy, n)} and ${d} differ`); }
	if (hasConfig && lstatOf(config) && !same(legacyConfig, config)) clashes.push(`${legacyConfig} and ${config} differ`);
	if (clashes.length) return refuse([...clashes.map((c) => `- ${c}`), "roundhouse never overwrites: keep the one you want, remove or rename the other, then run roundhouse upgrade again."]);

	// The publish lock held (asked once, never waited for) for the whole move, so no merge starts under it. No lock tool: no merge can run either.
	const which = (name: string) => Bun.which(name, { PATH: env.PATH ?? "" });
	const lock = await fileLock(join(common, "roundhouse-merge.lock"), which, platform);
	if (lock.code === 75) return refuse([`${join(common, "roundhouse-merge.lock")} is held: a roundhouse merge is publishing. Let it finish.`]);
	if (lock.code !== 0 && lock.code !== 127) return refuse([`couldn't ask for the publish lock: ${"error" in lock && lock.error ? lock.error : `status ${lock.code}`}`]);
	try {
		const did: string[] = [];
		const { state, did: identity } = await setUpIdentity(run, checkout, { env, ignoreLegacy: true });
		did.push(...identity);

		if (legacySt) {
			did.push(...moveState(legacy, state.dir, rename), ...rewritePaths(state.dir, legacy, await printedCommon(run, cwd, env)));
			rmdirSync(legacy);
			did.push(`removed ${legacy}`);
		}
		if (hasConfig) did.push(...(await moveConfig({ run, env, root, legacyConfig, config })));

		stdout([...did.map((d) => (d.startsWith(" ") ? d : `✓ ${d}`)), "", `State is in ${state.dir}.`, "To go back to the older roundhouse, see docs/files.md#upgrading (Rollback)."].join("\n"));
		return 0;
	} catch (e) {
		return refuse([messageOf(e)], "Run roundhouse upgrade again once that is fixed: what it moved stays moved, and a rerun continues from there.");
	} finally {
		if ("release" in lock) lock.release();
	}
}

// git's own spelling of the common dir (a path with a link in it may differ from its realpath), for the paths files hold.
async function printedCommon(run: typeof runCommand, cwd: string, env: NodeJS.ProcessEnv): Promise<string | null> {
	const r = await run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, env });
	return r.code ? null : r.out.trim() || null;
}

// Each top-level entry of src into dest: see the header. Returns the lines for the report.
function moveState(src: string, dest: string, rename: typeof renameSync): string[] {
	const did: string[] = [];
	for (const n of readdirSync(dest)) if (n.endsWith(PARTIAL)) rmSync(join(dest, n), { recursive: true, force: true }); // an interrupted copy: redone below, or its source is gone
	for (const n of readdirSync(src)) {
		const from = join(src, n), to = join(dest, n);
		if (lstatOf(to)) {
			if (!same(from, to)) throw new Error(`${from} and ${to} differ: roundhouse never overwrites. Keep the one you want, remove or rename the other, then run roundhouse upgrade again`);
			rmSync(from, { recursive: true, force: true });
			did.push(`dropped ${from} (${to} already holds the same)`);
			continue;
		}
		try { rename(from, to); } catch (e) {
			if (errCode(e) !== "EXDEV") throw e;
			const partial = `${to}${PARTIAL}`;
			cpSync(from, partial, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
			renameSync(partial, to);
			rmSync(from, { recursive: true, force: true });
		}
		did.push(`moved ${n}`);
	}
	return did;
}

// The old dir's absolute path (as git prints it and as it resolves) inside every regular file of dir becomes dir itself.
// A path followed by more name (<git dir>/roundhouse-merge.lock) isn't the old dir's.
function rewritePaths(dir: string, legacy: string, printed: string | null): string[] {
	const olds = [...new Set([legacy, ...(printed ? [join(printed, "roundhouse")] : [])])];
	const re = new RegExp(`(?:${olds.map(escape).join("|")})(?![\\w.-])`, "g");
	for (const f of files(dir)) if (f.endsWith(TMP)) unlinkSync(f); // an interrupted rewrite's
	let n = 0;
	for (const f of files(dir)) {
		const bytes = readFileSync(f);
		if (!olds.some((o) => bytes.includes(o))) continue;
		const text = bytes.toString("utf8"), next = text.replace(re, () => dir);
		if (next === text) continue;
		const tmp = `${f}${TMP}`, mode = lstatSync(f).mode & 0o777;
		writeFileSync(tmp, next, { mode });
		renameSync(tmp, f);
		n++;
	}
	return n ? [`rewrote the old state path in ${n} file${n === 1 ? "" : "s"}`] : [];
}

interface ConfigMove { run: typeof runCommand; env: NodeJS.ProcessEnv; root: string; legacyConfig: string; config: string }

// .roundhouse.json to .roundhouse/config.json (the same bytes), and its commit on main when that is safe.
async function moveConfig({ run, env, root, legacyConfig, config }: ConfigMove): Promise<string[]> {
	const git = (...a: string[]) => run(["git", ...a], { cwd: root, env });
	const paths = [LEGACY_CONFIG, CONFIG, IGNORE_FILE];
	const onMain = (await git("symbolic-ref", "--short", "-q", "HEAD")).out === "main";
	const tracked = Boolean((await git("ls-files", "-z", "--", LEGACY_CONFIG)).out.trim());
	const dirty = Boolean((await git("status", "--porcelain", "--untracked-files=no", "--", LEGACY_CONFIG)).out.trim());
	if (lstatOf(config)) unlinkSync(legacyConfig); // identical (checked before): the move was half done
	else renameSync(legacyConfig, config);
	const did = [`moved ${LEGACY_CONFIG} to ${CONFIG}`];
	const message = `chore: move ${LEGACY_CONFIG} to ${CONFIG}`;
	const manual = `git -C ${root} add -- ${paths.join(" ")} && git -C ${root} commit -m '${message}' -- ${paths.join(" ")}`;
	if (!tracked) return [...did, `${LEGACY_CONFIG} wasn't committed: commit ${CONFIG} and ${IGNORE_FILE} (never ${IDENTITY_FILE}) when you are ready.`];
	if (!onMain || dirty) return [...did, `not committed (${onMain ? `${LEGACY_CONFIG} has local changes` : "the main checkout isn't on main"}); to commit it on main:`, `  ${manual}`];
	const added = await git("add", "--", ...paths), committed = added.code ? added : await git("commit", "-m", message, "--", ...paths);
	if (committed.code) return [...did, `couldn't commit (${committed.err || committed.out}); to commit it on main:`, `  ${manual}`];
	return [...did, `committed on main: ${message}`];
}
