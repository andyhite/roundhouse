// Files: atomic writes, JSON reads, append-once JSONL and git's info/exclude.
import { randomBytes } from "node:crypto";
import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Readers see the old file or the whole new one, never half of it. The fsync makes the data durable
// before the rename, so a power loss can't leave an empty file under the real name; a failed write
// removes its temp file and leaves the target as it was.
export function atomicWrite(path, text) {
	const tmp = `${path}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
	const fd = openSync(tmp, "w");
	try {
		try { writeFileSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
		renameSync(tmp, path);
	} catch (e) {
		rmSync(tmp, { force: true });
		throw e;
	}
}

// True when both paths read as files with the same bytes (a link into another checkout's copy of a file counts as this tool's).
export function sameContent(a, b) {
	try { return readFileSync(a).equals(readFileSync(b)); } catch { return false; }
}

export function readJson(path, fallback = null) {
	try { return JSON.parse(readFileSync(path, "utf8")); } catch (e) { if (e.code === "ENOENT") return fallback; throw e; }
}

export const readJsonSafe = (path, fallback) => { try { return readJson(path, fallback); } catch { return fallback; } };

export function excludeFromGit(common, paths) {
	const exclude = join(common, "info", "exclude");
	const have = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
	const lines = paths.map((p) => `/${p}`).filter((line) => !have.split("\n").includes(line));
	if (lines.length) { mkdirSync(join(common, "info"), { recursive: true }); appendFileSync(exclude, (have && !have.endsWith("\n") ? "\n" : "") + lines.join("\n") + "\n"); }
}

// A crash mid-append leaves a partial last line: it doesn't count as written, and the next record
// starts on a new line instead of gluing onto it.
export function appendOnce(file, record) {
	mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
	const text = existsSync(file) ? readFileSync(file, "utf8") : "";
	const complete = text.slice(0, text.lastIndexOf("\n") + 1);
	if (complete.includes(`"runId":${JSON.stringify(record.runId)}`)) return false;
	appendFileSync(file, (complete === text ? "" : "\n") + JSON.stringify(record) + "\n");
	return true;
}
