// What omp's session files say about a run: its token spend and the steps it took.
import { existsSync, readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { ompSessionsDir } from "./omp.ts";
import { isRecord, readJsonSafe } from "../runtime/files.ts";
import { redact } from "../runtime/redact.ts";
import { readReported } from "../status/reported.ts";

type Obj = Record<string, unknown>;
// The run record fields these readers use: omp's sidecar file, its session id and the state file its extension writes.
export type UsageRecord = { ompFile?: string | null; ompSession?: string | null; stateFile?: string | null };
export type OmpUsage = { session: string; cost?: number; turns?: number };
export type OmpStep = { name: string; target: string; ok: boolean; note: string | null; ms: number };
export type OpenStep = { name: string; intent?: string; target: string; at: number };
export type OmpSteps = { count: number; current: OpenStep | null; recent: OmpStep[] };

function ompSidecar(rec: UsageRecord): { id: string; file: unknown } | null {
	const s = rec.ompFile ? readJsonSafe(rec.ompFile, null) : null;
	return isRecord(s) && typeof s.id === "string" && s.id && (!rec.ompSession || s.id === rec.ompSession) ? { id: s.id, file: s.file } : null;
}

const knownSession = (rec: UsageRecord) => (rec.ompSession ? { session: rec.ompSession } : null);

export function ompUsage(rec: UsageRecord, sessions = ompSessionsDir()): OmpUsage | null {
	const s = ompSidecar(rec);
	if (!s) return knownSession(rec);
	const file = resolve(String(s.file));
	if (!file.endsWith(".jsonl") || !file.startsWith(sessions + sep)) return { session: s.id };
	const dir = file.replace(/\.jsonl$/, "");
	const files = [file, ...(existsSync(dir) ? new Bun.Glob("**/*.jsonl").scanSync({ cwd: dir, absolute: true }) : [])];
	let cost = 0, turns = 0;
	for (const f of files) {
		let text: string;
		try { text = readFileSync(f, "utf8"); } catch { return { session: s.id }; }
		for (const line of text.split("\n")) {
			if (!line.includes('"assistant"')) continue;
			let e: unknown;
			try { e = JSON.parse(line); } catch { continue; }
			if (!isRecord(e) || e.type !== "message" || !isRecord(e.message) || e.message.role !== "assistant") continue;
			const usage = isRecord(e.message.usage) ? e.message.usage : {}, total = isRecord(usage.cost) ? usage.cost.total : undefined;
			cost += typeof total === "number" ? total : 0;
			if (f === file) turns++;
		}
	}
	return { session: s.id, cost: Math.round(cost * 100) / 100, turns };
}

// A running session's cost: the running total its extension keeps in the state file (the main agent's and its
// subagents'), so a poll never reads transcripts that grow all session. A session without one (an older loop's,
// a missing or torn file) falls back to its transcripts. Finalize still measures with ompUsage, so log.jsonl
// holds the transcripts' figure.
export function runUsage(rec: UsageRecord, sessions?: string): OmpUsage | null {
	const s = ompSidecar(rec);
	if (!s) return knownSession(rec);
	const cost = readReported(rec.stateFile)?.cost;
	return typeof cost === "number" ? { session: s.id, cost: Math.round(cost * 100) / 100 } : ompUsage(rec, sessions);
}

// A run's tool steps, read from its omp transcript (the main agent's: a subagent's calls are in its own file under
// <file minus .jsonl>/): { count, current, recent }. count: every tool call made; current: the call with no result yet
// ({ name, target, at (epoch ms) }, the newest), else null; recent: the last STEPS finished calls, newest first, each
// { name, target, ok, note (why it failed: "exit 101", "2 failed", else the result's first line; null when ok), ms }.
// null when there is no transcript to read (no sidecar yet or not the run's, a file outside omp's session directory, missing or
// unreadable): none, never an empty list that reads as "did nothing". A transcript with no call yet is count 0.
// ponytail: reads the whole file each poll (only lines that mention a tool are parsed); an offset cache if transcripts get big.
export const STEPS = 5;

// A step's intent or target, one line, credentials redacted, empty when there is none.
const oneLine = (v: unknown) => (typeof v === "string" && v.trim() ? redact(v.split("\n")[0].trim()).slice(0, 120) : "");
// A step's target: its intent, else the path, pattern or query it names; never a command's text.
const stepTarget = (a: unknown, intent: unknown) => { const o = isRecord(a) ? a : {}; return oneLine(intent) || oneLine(o.path) || oneLine(o.pattern) || oneLine(o.query); };

// A failed step's note: its exit code, the failure count it reports, else its first line of output, credentials redacted.
const stepNote = (m: Obj) => {
	const code = isRecord(m.details) ? m.details.exitCode : undefined;
	if (Number.isInteger(code) && code) return `exit ${code}`;
	const text = (Array.isArray(m.content) ? m.content : []).map((c) => (isRecord(c) ? c.text : undefined) ?? "").join("\n");
	const n = /(\d+)\s+fail(?:ed|ures?)?\b/i.exec(text);
	return n ? `${n[1]} failed` : redact(text.split("\n").find((l) => l.trim())?.trim() ?? "").slice(0, 60) || "failed";
};

// The run's main transcript file: its sidecar's, when that is the run's and lies in omp's session directory; else null.
export function ompTranscript(rec: UsageRecord, sessions = ompSessionsDir()): string | null {
	const s = ompSidecar(rec);
	if (!s) return null;
	const file = resolve(String(s.file));
	return file.endsWith(".jsonl") && file.startsWith(sessions + sep) ? file : null;
}

// A finished run's transcript: the one file `<sessions>/<encoded cwd>/<timestamp>_<session>.jsonl`; null when none or several.
// Relies on omp's file naming, which nothing here controls.
export function ompSessionFile(session: string, sessions = ompSessionsDir()): string | null {
	if (!/^[A-Za-z0-9-]+$/.test(session)) return null;
	const found = [...new Bun.Glob(`*/*_${session}.jsonl`).scanSync({ cwd: sessions, absolute: true })];
	return found.length === 1 ? found[0] : null;
}

// What one transcript line shows `roundhouse agent transcript`: a person's or the agent's words (text in full, a
// thinking block left out), a tool call (its name and target: never a command's text or a tool's data) or a tool's
// result (ok, or its note); none for the rest (the session header, model changes, …).
export type TranscriptEntry =
	| { at: string | null; kind: "user" | "assistant"; text: string }
	| { at: string | null; kind: "tool"; name: string; target: string }
	| { at: string | null; kind: "result"; name: string | null; ok: boolean; note: string | null };
export function transcriptEntries(e: unknown): TranscriptEntry[] {
	if (!isRecord(e) || e.type !== "message" || !isRecord(e.message)) return [];
	const m = e.message, at = typeof e.timestamp === "string" ? e.timestamp : null;
	const parts = typeof m.content === "string" ? [{ type: "text", text: m.content }] : (Array.isArray(m.content) ? m.content : []).filter(isRecord);
	if (m.role === "toolResult") {
		const ok = !m.isError && !(isRecord(m.details) && m.details.exitCode);
		return [{ at, kind: "result", name: typeof m.toolName === "string" ? m.toolName : null, ok, note: ok ? null : stepNote(m) }];
	}
	if (m.role !== "user" && m.role !== "assistant") return [];
	const role = m.role;
	return parts.flatMap((c): TranscriptEntry[] => c.type === "text" && typeof c.text === "string" && c.text.trim() ? [{ at, kind: role, text: c.text }]
		: c.type === "toolCall" ? [{ at, kind: "tool", name: String(c.name), target: stepTarget(c.arguments, c.intent) }] : []);
}

export function ompSteps(rec: UsageRecord, sessions = ompSessionsDir()): OmpSteps | null {
	const file = ompTranscript(rec, sessions);
	if (!file) return null;
	let text: string;
	try { text = readFileSync(file, "utf8"); } catch { return null; }
	const open = new Map<unknown, OpenStep>(), done: OmpStep[] = [];
	let count = 0;
	for (const line of text.split("\n")) {
		if (!line.includes('"toolCall') && !line.includes('"toolResult"')) continue;
		let e: unknown;
		try { e = JSON.parse(line); } catch { continue; }
		if (!isRecord(e)) continue;
		const m = e.type === "message" && isRecord(e.message) ? e.message : null, at = Date.parse(String(e.timestamp));
		if (m?.role === "assistant") {
			for (const c of (Array.isArray(m.content) ? m.content : []).filter(isRecord)) if (c.type === "toolCall") { count++; open.set(c.id, { name: String(c.name), ...(oneLine(c.intent) && { intent: oneLine(c.intent) }), target: stepTarget(c.arguments, c.intent), at }); }
		} else if (m?.role === "toolResult" && open.has(m.toolCallId)) {
			const c = open.get(m.toolCallId);
			open.delete(m.toolCallId);
			if (!c) continue;
			const ok = !m.isError && !(isRecord(m.details) && m.details.exitCode);
			done.push({ name: c.name, target: c.target, ok, note: ok ? null : stepNote(m), ms: Math.max(0, at - c.at) || 0 });
		}
	}
	const last = [...open.values()].pop();
	return { count, current: last && Number.isFinite(last.at) ? last : null, recent: done.slice(-STEPS).reverse() };
}
