// Run records: one file per session the loop launched, their outcomes, and the steps that clear a stuck one.
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { isObject } from "../config/load.ts";
import { atomicWrite, readJsonSafe } from "../runtime/files.ts";
import { isEnoent } from "./types.ts";
import type { Handoff, Snapshot } from "../issues/handoff.ts";
import type { Role } from "./types.ts";
import type { Attempt } from "./host.ts";

export type RunState = "claiming" | "claimed" | "launching" | "running" | "finalizing" | "recovery" | "blocked" | "done";

// What a session's omp spent (integrations/omp-usage.ts): cost is null while unknown.
export interface OmpUsage { cost?: number | null; session?: string | null }

// An issue as snapshot (src/issues/handoff.ts) captures it before and after a session: what "progress" compares.
export type RunSnapshot = Snapshot;

// A session's handoff as buildHandoff (src/issues/handoff.ts) records it in the log.
export interface HandoffRecord {
	reported: Handoff | null;
	valid: boolean;
	commit: string | null;
	headBefore: string | null;
	acceptance: unknown;
	message: unknown;
	blocker: unknown;
	unverified: unknown;
	status: string;
	work: unknown;
	labels: string[];
}

// A finished session's line in log.jsonl, written by finalize (times as ISO strings). Every field is optional: a line is
// read from disk, and an older loop's lacks what a newer one added.
export interface LogRecord {
	runId?: string;
	start?: string;
	end?: string;
	role?: Role | "task";
	id?: string;
	title?: string;
	model?: string | null;
	preset?: string | null;
	modelRole?: string | null;
	resolved?: string | null;
	tier?: string;
	tierP?: number | null;
	fallback?: string;
	cause?: string | null;
	scope?: string;
	exit?: number;
	status?: string;
	work?: unknown;
	labels?: string[];
	landed?: boolean;
	handoff?: Partial<HandoffRecord>;
	notes?: string[];
	wt?: string;
	host?: string; // where the attempt ran (tern or headless), for `roundhouse agent show` after the run record is gone
	omp?: OmpUsage | null;
	interrupted?: boolean;
}

// One file per session run, <runId>.json under the state dir's runs/: one attempt (src/loop/host.ts). Its fields are set as
// the run advances, so all after state are optional. tab is the attempt's host handle and ompSession its harness session,
// each named for today's adapter (status and the tower read them); attempt is saved before the launch spawns anything
// and is missing only from records an older loop saved.
export interface RunRecord {
	runId: string;
	id: string;
	title: string;
	role: Role;
	token: string;
	session: string;
	state: RunState;
	start: number;
	wt: string;
	tab: string | null;
	done: Record<string, boolean>;
	notes: string[];
	launch: { started?: boolean };
	attempt?: Attempt;
	scope?: string | null;
	model?: string | null;
	preset?: string | null;
	modelRole?: string | null;
	resolved?: string | null;
	tier?: string;
	tierP?: number | null;
	cause?: string | null;
	target?: string;
	pre?: RunSnapshot;
	after?: RunSnapshot;
	exit?: number;
	reason?: string;
	failures?: number;
	alerted?: string | null;
	configFile?: string;
	ompFile?: string;
	stateFile?: string;
	inboxFile?: string;
	ompSession?: string;
	statusFile?: string;
	fallback?: string;
	lockPending?: string | null;
	lockEscalated?: boolean;
	stashIntent?: { branch: string; label: string };
	stashed?: { branch: string; label: string };
	preserve?: string;
	reachable?: boolean;
	landed?: boolean;
	handoff?: HandoffRecord;
	final?: LogRecord;
	omp?: OmpUsage | null;
	limitTold?: unknown;
	budgetTold?: boolean;
}

// A saved record is read back from disk: only a file with these three is one.
const isRunRecord = (v: unknown): v is RunRecord => isObject(v) && Boolean(v.runId) && Boolean(v.id) && Boolean(v.state);

// A Tern span: plain text, or text in a style (the shell commands are code).
export type Span = string | { t: string; s: "code" };
export interface ClearPlan { lead: string; steps: Span[][]; after?: string }

// How to clear a blocked run (file: its record): { lead, steps, after? }, each step a Tern span list (plain
// strings, and the shell commands as code spans). status --json gives it as `clear` and the block draws it; the
// loop's feed and plain `roundhouse status` give it as stepLines. Nothing is released or deleted for the human.
export function clearSteps(rec: Pick<RunRecord, "id" | "runId" | "session" | "role" | "token" | "tab" | "statusFile">, file: string): ClearPlan {
	const code = (t: string): Span => ({ t, s: "code" });
	const mine = rec.token ?? "(none)", [claimed, back] = rec.role === "evaluator" ? ["reviewing", "review"] : ["building", "ready (rejected when its work.status_before is rejected)"];
	return { lead: "Nothing is released or deleted for you. To clear it, in order:", steps: [
		["Stop the loop now (Stop now in the Roundhouse block, or ", code("roundhouse --stop --now"), ")."],
		[`Confirm nothing for run ${rec.runId} (session ${rec.session}) can still act: its tab ${rec.tab ?? "(none)"}${rec.statusFile ? ` and status file ${rec.statusFile}` : ""}, and no roundhouse loop, kata claim or setup process for ${rec.id} still running (`, code("ps"), ")."],
		[code(`kata show ${rec.id}`), `. If the owner is ${rec.role} and work.run is ${mine}, the claim is this run's. If the owner is ${rec.role} under any other work.run (or none), it may still be this run's claim, interrupted before it was stamped: don't release or delete it yet, keep this record.`],
		["Release only a claim you have proven is this run's: ", code(`kata meta set ${rec.id} work.status <status> --if-value ${claimed}`), `, the status being ${back}; `, code(`kata --as ${rec.role} unassign ${rec.id} --expect-owner ${rec.role}`)],
		[code(`rm '${file.replaceAll("'", `'\\''`)}'`), ` only once the claim is released, or a newer owner is established and no claim for ${rec.id} can still land. Otherwise leave it blocked. Then start the loop again.`],
	] };
}

// clearSteps as plain lines: the lead, the steps numbered "1) ", then what comes after.
export const stepLines = ({ lead, steps, after }: ClearPlan): string[] => [lead, ...steps.map((s, i) => `${i + 1}) ${s.map((p) => (typeof p === "string" ? p : p.t)).join("")}`), ...(after ? [after] : [])];

// One file per session run: launching → running → finalizing → (recovery) → removed after its
// line is in the log. blocked = something is ambiguous and only the human can clear it.
export function loadRecords(dir: string): { records: RunRecord[]; unreadable: string[] } {
	const records: RunRecord[] = [], unreadable: string[] = [];
	let names: string[];
	// Sorted by name (runId), so records that tie on what a reader orders by keep one order on every file system (APFS lists
	// sorted, ext4 in hash order).
	try { names = readdirSync(dir).sort(); } catch (e) { if (isEnoent(e)) return { records, unreadable }; throw e; }
	// *.omp.json is omp's {id, file} usage sidecar and *.state.json the session's reported state, not run records.
	for (const f of names.filter((f) => f.endsWith(".json") && !f.endsWith(".omp.json") && !f.endsWith(".state.json"))) {
		const rec = readJsonSafe(join(dir, f), null);
		if (isRunRecord(rec)) records.push(rec); else unreadable.push(join(dir, f));
	}
	return { records, unreadable };
}

export interface Records {
	dir: string;
	save(rec: RunRecord): void;
	remove(runId: string): void;
	load(): { records: RunRecord[]; unreadable: string[] };
}

export function makeRecords(dir: string): Records {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const file = (runId: string) => join(dir, `${runId}.json`);
	return {
		dir,
		save: (rec) => atomicWrite(file(rec.runId), JSON.stringify(rec)),
		remove: (runId) => rmSync(file(runId), { force: true }),
		load: () => loadRecords(dir),
	};
}

// A finished session's outcome (a log.jsonl record), as the loop's closing summary and the tower's dock name it. It reads
// the status the session left (work, its work.status), not the issue's status now: a closed issue's hold is still a blocker.
export const outcomeOf = (r: LogRecord): string => r.interrupted ? "interrupted" : r.exit === -1 ? "tab closed" : r.exit ? "failed" : r.status === "closed" ? "closed"
	: r.work === "blocked" ? "needs-human" : r.handoff?.reported?.blocker ? "blocked"
	: r.work === "rejected" ? "sent back" : r.work === "review" ? "to review" : r.work === "approved" ? "approved" : "unfinished";

// Records logged before `landed` was name it only in their notes.
export const landedOf = (r: LogRecord): boolean => r.landed ?? Boolean(r.notes?.some((n) => n.endsWith(" is in main")));
