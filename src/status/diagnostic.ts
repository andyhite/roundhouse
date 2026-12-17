// The diagnostic report of a failed session: the text the block's "Copy diagnostic report…" shows for review and copies.
// diagnosticReport(record, { project, home }) builds it from one log.jsonl record, naming a fixed list of fields and no
// others (no environment, no transcript, no run record): a field the record lacks reads "unavailable", one cut to fit
// says so. Everything printed is sanitized first (sanitize below). The tower attaches it to each failed finished session
// (towerView's target `report`); the block copies it only when you press Copy on the review.
import { homedir } from "node:os";
import { isObject } from "../config/load.ts";
import { modelShown } from "../config/models.ts";
import { outcomeOf } from "../loop/records.ts";
import type { LogRecord } from "../loop/records.ts";
import { dur } from "../runtime/time.ts";

// The outcomes a report is offered for: the sessions that did not end well and whose reason is worth handing to someone.
export const REPORTED = new Set(["failed", "blocked", "tab closed"]);
const LINE = 240; // one field's text, in characters
const NOTES = 6; // the loop's notes on the session, at most
const OUTPUT_LINES = 20, OUTPUT_CHARS = 1500; // the last comment's tail
const RAW = 65_536; // what sanitize reads of a text: more is cut from its start first, so a huge log costs no more than this
const MARK = "[redacted]";

// A credential's own shape, wherever it sits in a line.
const SECRETS = [
	/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
	/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
	/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/g, // a JWT
	/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g, // OpenAI, Anthropic and the like
	/\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}/g,
	/\bxox[abposr]-[A-Za-z0-9-]{10,}/g,
	/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b|\bAIza[0-9A-Za-z_-]{30,}/g,
	/(?<=:\/\/)[^\s/:@]+:[^\s/@]+(?=@)/g, // user:password@ in a URL
];
// NAME=value, NAME: value, "name": "value" for a name that says what it holds.
const NAMED = /([A-Za-z0-9_.-]{0,40}(?:api[_-]?key|token|secret|passw(?:or)?d|pwd|credential|private[_-]?key|authorization|auth(?!or))[A-Za-z0-9_.-]{0,40})(["']?\s*[:=]\s*["']?)(?!\[redacted\])[^\s"',;]+/gi;
// An absolute path (POSIX, ~/, or a Windows drive) of two or more parts, at the start of a word.
const PATHS = /(?<![\w.:/\\-])(?:~?\/|[A-Za-z]:\\)(?:[^\s"'`<>()[\]{}|,;:\\/]+[\\/])+[^\s"'`<>()[\]{}|,;:\\/]*/g;
// Terminal escapes: CSI and OSC sequences, any other ESC pair, then every control character but newline and tab, DEL, the C1 range
// and the bidirectional overrides that make text read as something else.
const ESCAPES = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b\[[0-?]*[ -/]*[@-~]?|\x1b[@-_]?|[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g;

// text with terminal escapes removed and credentials replaced, nothing else changed.
export function redact(text: unknown) {
	let s = String(text ?? "").replace(/\r\n?/g, "\n").replace(ESCAPES, "");
	for (const re of SECRETS) s = s.replace(re, MARK);
	return s.replace(NAMED, (_, name, sep) => `${name}${sep}${MARK}`);
}

// text with escapes removed, credentials and paths replaced; the whole of it, however long (read from its last RAW
// characters). home: the user's home folder, which no path may name.
export function sanitize(text: unknown, home = process.env.HOME || homedir()) {
	let s = String(text ?? "");
	if (s.length > RAW) s = s.slice(-RAW);
	s = redact(s);
	if (home && home !== "/") s = s.split(home).join("~");
	// a path names its last part only: where a checkout, a worktree or a home folder sits is not the report's business
	return s.replace(PATHS, (p) => `…/${p.replace(/[\\/]+$/, "").split(/[\\/]/).pop()}`);
}

// One line of text for a field: sanitized, whitespace folded, cut to LINE characters (marked); null for none.
function line(value: unknown, home: string) {
	if (typeof value !== "string" || !value.trim()) return null;
	const t = sanitize(value, home).replace(/\s+/g, " ").trim();
	return t.length > LINE ? `${t.slice(0, LINE - 1)}… [truncated]` : t;
}

// The last lines of a text, sanitized: at most OUTPUT_LINES lines and OUTPUT_CHARS characters, the start left out and said so.
function tail(value: unknown, home: string) {
	if (typeof value !== "string" || !value.trim()) return null;
	const lines = sanitize(value, home).split("\n").map((l) => l.trimEnd());
	while (lines.length && !lines[0].trim()) lines.shift();
	while (lines.length && !lines.at(-1)?.trim()) lines.pop();
	const kept = lines.slice(-OUTPUT_LINES);
	let out = kept.join("\n"), cut = kept.length < lines.length || String(value).length > RAW;
	if (out.length > OUTPUT_CHARS) out = out.slice(-OUTPUT_CHARS), cut = true;
	return { text: out, cut };
}

const when = (iso: unknown) => (typeof iso === "string" && Number.isFinite(Date.parse(iso)) ? new Date(iso).toISOString() : null);

// The report for log record r of project (its display name), or null when r's outcome isn't one it is offered for.
export function diagnosticReport(r: LogRecord, { project, home = process.env.HOME || homedir() }: { project?: string | null; home?: string } = {}) {
	const outcome = outcomeOf(r);
	if (!REPORTED.has(outcome)) return null;
	const none = "unavailable";
	const reasons = [];
	if (outcome === "failed") reasons.push(`exit code ${Number.isInteger(r.exit) ? r.exit : none}`);
	else if (outcome === "tab closed") reasons.push("its tab was closed");
	const blocker = line(r.handoff?.reported?.blocker ?? r.handoff?.blocker, home);
	if (blocker) reasons.push(`blocker: ${blocker}`);
	const notes = (Array.isArray(r.notes) ? r.notes : []).filter((n) => typeof n === "string");
	for (const n of notes.slice(0, NOTES)) { const l = line(n, home); if (l) reasons.push(`note: ${l}`); }
	if (notes.length > NOTES) reasons.push(`${notes.length - NOTES} more notes left out [truncated]`);
	const message = line(r.handoff?.message, home);
	const unverified = r.handoff?.unverified;
	const output = tail(isObject(unverified) && isObject(unverified.lastComment) ? unverified.lastComment.body : undefined, home);
	const start = Date.parse(r.start ?? ""), end = Date.parse(r.end ?? ""), took = end >= start ? dur(end - start) : "";
	const model = line(modelShown(r, { bare: false }), home);
	const rows = [
		["Project", line(project, home)],
		["Issue", [line(r.id, home), line(r.title, home)].filter(Boolean).join(" · ") || null],
		["Role", line(r.role, home)],
		["Run", line(r.runId, home)],
		["omp session", line(r.omp?.session, home)],
		["Model", model],
		["Started", when(r.start)],
		["Ended", when(r.end)],
		["Ran", took || null],
		["Outcome", outcome],
	];
	const out = ["Roundhouse diagnostic report", ""];
	for (const [label, value] of rows) out.push(`${label}: ${value ?? none}`);
	out.push("Failure reason:");
	for (const x of reasons.length ? reasons : [none]) out.push(`  ${x}`);
	out.push(`Handoff message: ${message ?? none}`);
	if (output) {
		out.push(`Last comment on the issue when it ended (the loop keeps no check output of its own${output.cut ? "; the start is left out [truncated]" : ""}):`);
		for (const l of output.text.split("\n")) out.push(`  ${l}`);
	} else out.push(`Last comment on the issue when it ended: ${none}`);
	out.push("", "Not included: the environment, the session's transcript and any credential; paths are cut to their last part.");
	return out.join("\n");
}
