// The feed (feed.jsonl): appended with a cap, and its tail read back.
import { appendFileSync, closeSync, fstatSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { atomicWrite } from "../runtime/files.js";

// The newest n entries of a headless loop's feed.jsonl ({time, level, issue, text}), newest first; [] when
// there's none. Only the file's last 64 KiB are read; a torn or partial line is skipped.
export function readFeed(file, n = 20) {
	let fd;
	try {
		fd = openSync(file, "r");
		const size = statSync(file).size, start = Math.max(0, size - 65_536), buf = Buffer.alloc(size - start);
		readSync(fd, buf, 0, buf.length, start);
		const lines = buf.toString("utf8").split("\n").slice(start ? 1 : 0);
		const out = [];
		for (let i = lines.length - 1; i >= 0 && out.length < n; i--) {
			try { const e = JSON.parse(lines[i]); if (e && typeof e.text === "string") out.push(e); } catch {}
		}
		return out;
	} catch { return []; } finally { if (fd !== undefined) closeSync(fd); }
}

// The loop's and roundhouse verify's feed.jsonl. An entry after a torn last line (a writer killed mid-append) starts on a
// line of its own, so readFeed still reads it. Past cap bytes the file is cut to its newest quarter, whole lines, first:
// readFeed reads only the last 64 KiB anyway.
// ponytail: the cut is a rewrite, so an append from the other writer during it is lost; a lock if that ever matters.
const FEED_CAP = 1 << 20;

export function appendFeed(file, entry, cap = FEED_CAP) {
	let size = 0, torn = false;
	try {
		const fd = openSync(file, "r"), last = Buffer.alloc(1);
		try { size = fstatSync(fd).size; torn = size > 0 && readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 10; } finally { closeSync(fd); }
	} catch {} // none yet
	const line = `${torn ? "\n" : ""}${JSON.stringify(entry)}\n`;
	if (size + Buffer.byteLength(line) <= cap) return appendFileSync(file, line);
	const tail = readFileSync(file).subarray(-(cap >> 2)).toString("utf8");
	atomicWrite(file, tail.slice(tail.indexOf("\n") + 1) + line); // the tail ends where the file does: line knows if that's torn
}
