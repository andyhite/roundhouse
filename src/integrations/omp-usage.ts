// What omp's session files say about a run: its token spend and the steps it took.
import { existsSync, readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { ompSessionsDir } from "./omp.ts";
import { readJsonSafe } from "../runtime/files.ts";
import { redact } from "../status/diagnostic.ts";
import { readReported } from "../status/reported.ts";

function ompSidecar(rec) {
	const s = rec.ompFile ? readJsonSafe(rec.ompFile, null) : null;
	return s?.id && (!rec.ompSession || s.id === rec.ompSession) ? s : null;
}

const knownSession = (rec) => (rec.ompSession ? { session: rec.ompSession } : null);

export function ompUsage(rec, sessions = ompSessionsDir()) {
	const s = ompSidecar(rec);
	if (!s) return knownSession(rec);
	const file = resolve(String(s.file));
	if (!file.endsWith(".jsonl") || !file.startsWith(sessions + sep)) return { session: s.id };
	const dir = file.replace(/\.jsonl$/, "");
	const files = [file, ...(existsSync(dir) ? new Bun.Glob("**/*.jsonl").scanSync({ cwd: dir, absolute: true }) : [])];
	let cost = 0, turns = 0;
	for (const f of files) {
		let text;
		try { text = readFileSync(f, "utf8"); } catch { return { session: s.id }; }
		for (const line of text.split("\n")) {
			if (!line.includes('"assistant"')) continue;
			let e;
			try { e = JSON.parse(line); } catch { continue; }
			if (e.type !== "message" || e.message?.role !== "assistant") continue;
			cost += e.message.usage?.cost?.total ?? 0;
			if (f === file) turns++;
		}
	}
	return { session: s.id, cost: Math.round(cost * 100) / 100, turns };
}

// A running session's cost: the running total its extension keeps in the state file (the main agent's and its
// subagents'), so a poll never reads transcripts that grow all session. A session without one (an older loop's,
// a missing or torn file) falls back to its transcripts. Finalize still measures with ompUsage, so log.jsonl
// holds the transcripts' figure.
export function runUsage(rec, sessions) {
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
const oneLine = (v) => (typeof v === "string" && v.trim() ? redact(v.split("\n")[0].trim()).slice(0, 120) : "");
// A step's target: its intent, else the path, pattern or query it names; never a command's text.
const stepTarget = (a, intent) => oneLine(intent) || oneLine(a?.path) || oneLine(a?.pattern) || oneLine(a?.query);

// A failed step's note: its exit code, the failure count it reports, else its first line of output, credentials redacted.
const stepNote = (m) => {
	const code = m.details?.exitCode;
	if (Number.isInteger(code) && code) return `exit ${code}`;
	const text = (Array.isArray(m.content) ? m.content : []).map((c) => c?.text ?? "").join("\n");
	const n = /(\d+)\s+fail(?:ed|ures?)?\b/i.exec(text);
	return n ? `${n[1]} failed` : redact(text.split("\n").find((l) => l.trim())?.trim() ?? "").slice(0, 60) || "failed";
};

export function ompSteps(rec, sessions = ompSessionsDir()) {
	const s = ompSidecar(rec);
	if (!s) return null;
	const file = resolve(String(s.file));
	if (!file.endsWith(".jsonl") || !file.startsWith(sessions + sep)) return null;
	let text;
	try { text = readFileSync(file, "utf8"); } catch { return null; }
	const open = new Map(), done = [];
	let count = 0;
	for (const line of text.split("\n")) {
		if (!line.includes('"toolCall') && !line.includes('"toolResult"')) continue;
		let e;
		try { e = JSON.parse(line); } catch { continue; }
		const m = e.type === "message" ? e.message : null, at = Date.parse(e.timestamp);
		if (m?.role === "assistant") {
			for (const c of Array.isArray(m.content) ? m.content : []) if (c?.type === "toolCall") { count++; open.set(c.id, { name: String(c.name), ...(oneLine(c.intent) && { intent: oneLine(c.intent) }), target: stepTarget(c.arguments, c.intent), at }); }
		} else if (m?.role === "toolResult" && open.has(m.toolCallId)) {
			const c = open.get(m.toolCallId);
			open.delete(m.toolCallId);
			const ok = !m.isError && !m.details?.exitCode;
			done.push({ name: c.name, target: c.target, ok, note: ok ? null : stepNote(m), ms: Math.max(0, at - c.at) || 0 });
		}
	}
	const last = [...open.values()].pop();
	return { count, current: last && Number.isFinite(last.at) ? last : null, recent: done.slice(-STEPS).reverse() };
}
