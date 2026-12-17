// Per-issue counters (rounds, no-progress, infra failures) against the limits, and the clears roundhouse reply asks for.
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isObject, LIMITS } from "../config/load.ts";
import { atomicWrite, readJson } from "../runtime/files.ts";
import { isEnoent, messageOf } from "./types.ts";
import type { Role } from "./types.ts";

// counters.json: the retry counters the loop persists. noProgress keys are "<role> <id>".
export interface CounterState { infra: number; noProgress: Record<string, number>; rounds: Record<string, number>; counted: string[]; escalated: Record<string, boolean> }
export interface CounterLimits { noProgress: number; rounds: number; infra: number }
export interface SessionOutcome { role: Role; id: string; progressed: boolean; sentBack: boolean }
export interface Counters {
	state: CounterState;
	infraFail(runId?: string): number;
	resetInfra(): void;
	session(runId: string, outcome: SessionOutcome): void;
	failedRound(key: string, id: string): void;
	forget(id: string): void;
	clearIssue(id: string): void;
	escalated(id: string): void;
	blockedReason(role: Role, id: string): string | null;
}

const numbers = (v: unknown): Record<string, number> => (isObject(v) ? Object.fromEntries(Object.entries(v).filter((e): e is [string, number] => typeof e[1] === "number")) : {});

// infra: sessions that crashed or whose tab/tern broke (consecutive). rounds: evaluations that sent
// an issue back for work (rejected). noProgress: finished sessions that left HEAD, acceptance, state and status as they were.
// escalated: issues the loop held (blocked) for reaching a limit. Such an issue back in kata ready had its hold taken off
// by someone (roundhouse reply, or kata itself): that is the answer, so its counters clear.
export function makeCounters(file: string, limits: CounterLimits = LIMITS): Counters {
	let raw: unknown;
	try { raw = readJson(file, null) ?? {}; } catch (e) { throw new Error(`${file} isn't valid JSON: ${messageOf(e)}`); } // only a missing file starts empty
	if (!isObject(raw)) throw new Error(`${file} must be a JSON object`);
	const s: CounterState = { ...raw, infra: typeof raw.infra === "number" ? raw.infra : 0, noProgress: numbers(raw.noProgress), rounds: numbers(raw.rounds), counted: Array.isArray(raw.counted) ? raw.counted.filter((c) => typeof c === "string") : [], escalated: {} };
	// A file from before escalated was kept: every issue at a limit was escalated or about to be, so it counts as
	// escalated. At worst one never escalated gets one session past its limit, instead of bouncing an answered one.
	if (isObject(raw.escalated)) s.escalated = Object.fromEntries(Object.entries(raw.escalated).map(([k, v]) => [k, Boolean(v)]));
	else {
		for (const [k, n] of Object.entries(s.noProgress)) if (n >= limits.noProgress) s.escalated[k.slice(k.indexOf(" ") + 1)] = true;
		for (const [id, n] of Object.entries(s.rounds)) if (n >= limits.rounds) s.escalated[id] = true;
	}
	const save = () => atomicWrite(file, JSON.stringify(s));
	const dropKeys = (id: string) => { for (const k of Object.keys(s.noProgress)) if (k.endsWith(` ${id}`)) delete s.noProgress[k]; };
	const forget = (id: string) => { dropKeys(id); delete s.rounds[id]; delete s.escalated[id]; };
	// Each run changes the counters once: its id goes into the same write as its effect.
	const once = (runId: string | undefined, fn: () => void) => {
		if (runId) { if (s.counted.includes(runId)) return; s.counted = [...s.counted.slice(-199), runId]; }
		fn();
		save();
	};
	return {
		state: s,
		infraFail(runId?: string) { once(runId, () => { s.infra++; }); return s.infra; },
		resetInfra() { s.infra = 0; save(); },
		// A session that exited 0: progressed = HEAD, acceptance, state or labels moved. Only evaluators
		// move the failed-round count: a fail verdict (rejected) adds one, anything else clears it.
		session(runId, { role, id, progressed, sentBack }) {
			once(runId, () => {
				s.infra = 0;
				if (progressed) dropKeys(id); else s.noProgress[`${role} ${id}`] = (s.noProgress[`${role} ${id}`] ?? 0) + 1;
				if (role === "evaluator") { if (sentBack) s.rounds[id] = (s.rounds[id] ?? 0) + 1; else delete s.rounds[id]; }
			});
		},
		// A merging issue's pull request whose checks failed went back for work: a failed round, as an evaluator's fail
		// verdict is. key (its pull request and commit) counts it once.
		failedRound(key, id) { once(key, () => { s.rounds[id] = (s.rounds[id] ?? 0) + 1; }); },
		// forget: the clear in memory only (roundhouse --dry-run shows a pending reply without writing).
		forget,
		clearIssue(id) { forget(id); save(); },
		escalated(id) { s.escalated[id] = true; save(); },
		// Why this role shouldn't start on this issue, or null.
		blockedReason(role, id) {
			const n = s.noProgress[`${role} ${id}`] ?? 0;
			if (n >= limits.noProgress) return `${n} ${role} sessions in a row left ${id} where it was`;
			if ((s.rounds[id] ?? 0) >= limits.rounds) return `${s.rounds[id]} evaluation rounds sent ${id} back for work`;
			return null;
		},
	};
}

// A reply from outside the loop (roundhouse reply) puts the issue back in the queue by asking the loop,
// counters.json's only writer, to clear its retry counters: one empty file per issue in <dir>/replied.
// The loop applies them before every admission check, so the clear lands before the hold's removal can count.
export function requestClear(dir: string, id: string): void {
	mkdirSync(join(dir, "replied"), { recursive: true, mode: 0o700 });
	writeFileSync(join(dir, "replied", encodeURIComponent(id)), "");
}

// The ids roundhouse reply asked to clear that no loop has applied yet. Dotfiles and names that aren't an encoded id
// (a stray `%zz`) are skipped, so one stray file can't stop every admission pass (applyClears runs before each).
export function pendingClears(dir: string): string[] {
	let names: string[];
	try { names = readdirSync(join(dir, "replied")); } catch (e) { if (isEnoent(e)) return []; throw e; }
	return names.filter((n) => !n.startsWith(".")).flatMap((n) => { try { return [decodeURIComponent(n)]; } catch { return []; } });
}

export function applyClears(dir: string, counters: Pick<Counters, "clearIssue">): void {
	for (const id of pendingClears(dir)) {
		counters.clearIssue(id);
		rmSync(join(dir, "replied", encodeURIComponent(id)), { force: true });
	}
}
