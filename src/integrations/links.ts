// The links roundhouse makes (the user's prompts, `shared` paths in worktrees), on every OS.
// macOS and Linux: a symlink. Windows: a folder is a junction, which needs no rights; a file is a symlink where the
// system allows it, and where it refuses one (no Developer Mode or admin rights) a copy the tool records as its own:
// copiesDir(env) holds a record per copy (its path, source, kind and the sha256 of the bytes written). A copy is the
// tool's only while its bytes are still those: one edited since is the user's, and nothing here overwrites it.
// symlink: fs.symlinkSync, or a test's stand-in (one that refuses, as Windows without the rights does).
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import type { Stats } from "node:fs";
import { dirname, join } from "node:path";
import { atomicWrite, errCode, isRecord, sameContent } from "../runtime/files.ts";
import type { RunCommand } from "../runtime/command.ts";
import { stateDir } from "../runtime/platform.ts";

// A recorded copy: where it is, what it was copied from, how it was made, the sha256 of the bytes written.
export type CopyRecord = { path: string; source: string; kind: string | null; sha256: string };
type SymlinkFn = typeof symlinkSync;
// What place did: "link", "junction" or "copy", or null (Windows, src not there yet).
export type Placed = "link" | "junction" | "copy" | null;

export const copiesDir = (env: NodeJS.ProcessEnv = process.env) => join(stateDir(env), "copies");
const sha = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const recordFile = (env: NodeJS.ProcessEnv, path: string) => join(copiesDir(env), `${sha(path)}.json`);
const isCopyRecord = (r: unknown): r is CopyRecord => isRecord(r) && typeof r.path === "string" && typeof r.source === "string" && typeof r.sha256 === "string" && (r.kind === null || typeof r.kind === "string");

// The record of the tool's copy at path ({ path, source, kind, sha256 }), or null: no record, or bytes changed since.
export function ownCopy(path: string, env: NodeJS.ProcessEnv = process.env): CopyRecord | null {
	try {
		const r: unknown = JSON.parse(readFileSync(recordFile(env, path), "utf8"));
		return isCopyRecord(r) && r.path === path && r.sha256 === sha(readFileSync(path)) ? r : null;
	} catch { return null; }
}
// Every recorded copy that still is the tool's.
export function ownCopies(env: NodeJS.ProcessEnv = process.env): CopyRecord[] {
	let names: string[] = [];
	try { names = readdirSync(copiesDir(env)); } catch { return []; }
	return names.flatMap((n) => {
		try { const r: unknown = JSON.parse(readFileSync(join(copiesDir(env), n), "utf8")); return isCopyRecord(r) && ownCopy(r.path, env) ? [r] : []; } catch { return []; }
	});
}
// Writes src's bytes to dest and records dest as the tool's copy of src.
export function writeCopy(src: string, dest: string, env: NodeJS.ProcessEnv, kind: string | null): void {
	const bytes = readFileSync(src);
	writeFileSync(dest, bytes);
	mkdirSync(copiesDir(env), { recursive: true });
	atomicWrite(recordFile(env, dest), JSON.stringify({ path: dest, source: src, kind, sha256: sha(bytes) }));
}
// Retire only an untracked link to this install (including its pre-TypeScript path), or our unedited Windows copy.
// Never follow a symlinked parent out of the checkout or remove a file when git cannot confirm ownership.
export async function removeLegacyKataLink(checkout: string, tool: string, env: NodeJS.ProcessEnv, run: RunCommand) {
	const path = ".omp/extensions/kata.js", dest = join(checkout, path);
	let link: boolean;
	try {
		if (!lstatSync(join(checkout, ".omp")).isDirectory() || !lstatSync(dirname(dest)).isDirectory()) return false;
		link = lstatSync(dest).isSymbolicLink();
	} catch (e) { if (errCode(e) === "ENOENT") return false; throw e; }
	const source = link ? readlinkSync(dest) : ownCopy(dest, env)?.source;
	if (source !== join(tool, "omp/extensions/kata.ts") && source !== join(tool, "omp/kata.js")) return false;
	const tracked = await run(["git", "ls-files", "-z", "--", path], { cwd: checkout, env });
	if (tracked.code || tracked.out) return false;
	rmSync(dest, { force: true });
	if (!link) rmSync(recordFile(env, dest), { force: true });
	return true;
}
// True when dest is the tool's copy and src's content changed: dest now has src's bytes.
export function refreshCopy(src: string, dest: string, env: NodeJS.ProcessEnv = process.env): boolean {
	const own = ownCopy(dest, env);
	if (!own || sameContent(dest, src)) return false;
	writeCopy(src, dest, env, own.kind);
	return true;
}
// Puts src at dest, where nothing is: "link", "junction" or "copy"; null on Windows when src doesn't exist yet (whether
// it will be a file or a folder isn't known, so it is placed at a later call). Any other failure throws.
export function place(src: string, dest: string, { platform = process.platform, env = process.env, symlink = symlinkSync, kind = null }: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; symlink?: SymlinkFn; kind?: string | null } = {}): Placed {
	if (platform !== "win32") { symlink(src, dest); return "link"; }
	const st = statSync(src, { throwIfNoEntry: false });
	if (!st) return null;
	if (st.isDirectory()) { symlink(src, dest, "junction"); return "junction"; }
	try { symlink(src, dest, "file"); return "link"; } catch (e) { const code = errCode(e); if (code !== "EPERM" && code !== "EACCES") throw e; }
	writeCopy(src, dest, env, kind);
	return "copy";
}
// Links dest to the tool's src as init does (and the loop at start, for the prompts): a link or the tool's copy with src's
// content is kept, a link elsewhere or dangling is relinked, the tool's stale copy refreshed, a file of the user's kept.
// Returns what it did, a line starting "kept" when nothing changed.
export function linkTool(src: string, dest: string, { platform = process.platform, env = process.env, symlink = symlinkSync }: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; symlink?: SymlinkFn } = {}): string {
	let st: Stats | null = null;
	try { st = lstatSync(dest); } catch {}
	let old: string | null = null;
	if (st) {
		if (!st.isSymbolicLink()) {
			if (!ownCopy(dest, env) || sameContent(dest, src)) return `kept ${dest}`;
			refreshCopy(src, dest, env);
			return `refreshed ${dest} from ${src} (roundhouse's copy: this system refuses symlinks)`;
		}
		old = readlinkSync(dest);
		if (sameContent(dest, src)) return `kept ${dest}`;
		rmSync(dest, { force: true });
	}
	mkdirSync(dirname(dest), { recursive: true });
	// The prompts are links under HOME, shared by every repo's init and loop: another can make one between the lstat and
	// here. Its link is to this same tool, so it is kept.
	let how: Placed;
	try { how = place(src, dest, { platform, env, symlink }); } catch (e) { if (errCode(e) === "EEXIST") return `kept ${dest}`; throw e; }
	return how === "copy" ? `copied ${src} to ${dest} (this system refuses symlinks; init refreshes the copy when the tool's file changes)`
		: old === null ? `linked ${dest} → ${src}` : `relinked ${dest} → ${src} (was ${old})`;
}
