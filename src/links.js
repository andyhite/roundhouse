// The links roundhouse makes (the user's prompts, a checkout's kata extension, `shared` paths in worktrees), on every OS.
// macOS and Linux: a symlink. Windows: a folder is a junction, which needs no rights; a file is a symlink where the
// system allows it, and where it refuses one (no Developer Mode or admin rights) a copy the tool records as its own:
// copiesDir(env) holds a record per copy (its path, source, kind and the sha256 of the bytes written). A copy is the
// tool's only while its bytes are still those: one edited since is the user's, and nothing here overwrites it.
// symlink: fs.symlinkSync, or a test's stand-in (one that refuses, as Windows without the rights does).
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWrite, sameContent, stateDir } from "./core.js";

export const copiesDir = (env = process.env) => join(stateDir(env), "copies");
const sha = (data) => createHash("sha256").update(data).digest("hex");
const recordFile = (env, path) => join(copiesDir(env), `${sha(path)}.json`);

// The record of the tool's copy at path ({ path, source, kind, sha256 }), or null: no record, or bytes changed since.
export function ownCopy(path, env = process.env) {
	try {
		const r = JSON.parse(readFileSync(recordFile(env, path), "utf8"));
		return r.path === path && r.sha256 === sha(readFileSync(path)) ? r : null;
	} catch { return null; }
}
// Every recorded copy that still is the tool's.
export function ownCopies(env = process.env) {
	let names = [];
	try { names = readdirSync(copiesDir(env)); } catch { return []; }
	return names.flatMap((n) => {
		try { const r = JSON.parse(readFileSync(join(copiesDir(env), n), "utf8")); return ownCopy(r.path, env) ? [r] : []; } catch { return []; }
	});
}
// Writes src's bytes to dest and records dest as the tool's copy of src.
export function writeCopy(src, dest, env, kind) {
	const bytes = readFileSync(src);
	writeFileSync(dest, bytes);
	mkdirSync(copiesDir(env), { recursive: true });
	atomicWrite(recordFile(env, dest), JSON.stringify({ path: dest, source: src, kind, sha256: sha(bytes) }));
}
// True when dest is the tool's copy and src's content changed: dest now has src's bytes.
export function refreshCopy(src, dest, env = process.env) {
	const own = ownCopy(dest, env);
	if (!own || sameContent(dest, src)) return false;
	writeCopy(src, dest, env, own.kind);
	return true;
}
// Puts src at dest, where nothing is: "link", "junction" or "copy"; null on Windows when src doesn't exist yet (whether
// it will be a file or a folder isn't known, so it is placed at a later call). Any other failure throws.
export function place(src, dest, { platform = process.platform, env = process.env, symlink = symlinkSync, kind = null } = {}) {
	if (platform !== "win32") { symlink(src, dest); return "link"; }
	const st = statSync(src, { throwIfNoEntry: false });
	if (!st) return null;
	if (st.isDirectory()) { symlink(src, dest, "junction"); return "junction"; }
	try { symlink(src, dest, "file"); return "link"; } catch (e) { if (e.code !== "EPERM" && e.code !== "EACCES") throw e; }
	writeCopy(src, dest, env, kind);
	return "copy";
}
