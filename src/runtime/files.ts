// Files: atomic writes, JSON reads, append-once JSONL and git's info/exclude.
import { randomBytes } from "node:crypto";
import { appendFileSync, closeSync, existsSync, fchmodSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Readers see the old file or the whole new one, never half of it. The fsync makes the data durable
// before the rename, so a power loss can't leave an empty file under the real name; a failed write
// removes its temp file and leaves the target as it was. mode, when given, is set before the rename.
export function atomicWrite(path: string, text: string | Uint8Array, mode?: number): void {
	const tmp = `${path}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
	const fd = openSync(tmp, "w");
	try {
		try { writeFileSync(fd, text); if (mode !== undefined) fchmodSync(fd, mode); fsyncSync(fd); } finally { closeSync(fd); }
		renameSync(tmp, path);
	} catch (e) {
		rmSync(tmp, { force: true });
		throw e;
	}
}

// True when both paths read as files with the same bytes (a link into another checkout's copy of a file counts as this tool's).
export function sameContent(a: string, b: string): boolean {
	try { return readFileSync(a).equals(readFileSync(b)); } catch { return false; }
}

export const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

// An error's errno-style code ("ENOENT", "EEXIST"), else undefined: caught values are unknown.
export const errCode = (e: unknown): unknown => (typeof e === "object" && e !== null && "code" in e ? e.code : undefined);

// The parsed file, or fallback when it doesn't exist; a file that can't be read or parsed throws. The shape is the caller's to check.
export function readJson(path: string, fallback: unknown = null): unknown {
	try { return JSON.parse(readFileSync(path, "utf8")); } catch (e) { if (errCode(e) === "ENOENT") return fallback; throw e; }
}

export const readJsonSafe = (path: string, fallback: unknown = null): unknown => { try { return readJson(path, fallback); } catch { return fallback; } };

export function excludeFromGit(common: string, paths: string[]): void {
	const exclude = join(common, "info", "exclude");
	const have = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
	const lines = paths.map((p) => `/${p}`).filter((line) => !have.split("\n").includes(line));
	if (lines.length) { mkdirSync(join(common, "info"), { recursive: true }); appendFileSync(exclude, (have && !have.endsWith("\n") ? "\n" : "") + lines.join("\n") + "\n"); }
}

// A crash mid-append leaves a partial last line: it doesn't count as written, and the next record
// starts on a new line instead of gluing onto it.
export function appendOnce(file: string, record: { runId?: unknown }): boolean {
	mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
	const text = existsSync(file) ? readFileSync(file, "utf8") : "";
	const complete = text.slice(0, text.lastIndexOf("\n") + 1);
	if (complete.includes(`"runId":${JSON.stringify(record.runId)}`)) return false;
	appendFileSync(file, (complete === text ? "" : "\n") + JSON.stringify(record) + "\n");
	return true;
}
