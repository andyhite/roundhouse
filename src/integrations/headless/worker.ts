// The headless host's worker files (docs/standalone/worker-safety.md): what an attempt's stdio owner
// (src/integrations/headless/owner.ts) is started with and what it leaves, shared by the owner, the host that starts and
// follows it (src/integrations/headless-host.ts) and the clients that attach to it (src/integrations/headless/client.ts).
//
// Each attempt has a folder of its own, <state dir>/workers/<attempt> (the attempt is the run's launch token):
//   spec.json      what the owner runs (OwnerSpec), written by the host before it starts the owner
//   owner.lock     "<pid> <start>" of the owner that holds the attempt; kept when the attempt is blocked or the owner died
//   owner.json     the owner's record (OwnerRecord): identities, each launch and exit, status, outcome, cleanup
//   journal.jsonl  every omp frame and owner event, numbered; bounded in bytes by spec.journalCap (lifecycle events: plus a reserve)
//   lineage.json   the attempt's processes at the owner's last complete scan, for a person once the owner is gone
//   services.jsonl the intentional-services registry ({"pid":<pid>} a line), created empty by the owner
//   omp<N>.stderr  launch N's stderr, bounded by spec.stderrCap
//   owner.log      the owner's own stdout and stderr
//   closed         written once the loop closed the handle: the attempt is over and nothing is followed
// The owner's socket is outside it (socketPath): a Unix socket path is limited to about 100 bytes.
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errCode, isRecord } from "../../runtime/files.ts";

// The variable that names the services registry in the session's environment: a process the session starts on purpose,
// meant to outlive the attempt, is kept by appending {"pid":<pid>} to that file.
export const SERVICES_VAR = "ROUNDHOUSE_SERVICES";

// A process's identity: its pid and start time (`ps -o lstart`); a reused pid is never the same process.
export interface ProcessId { pid: number; start: string | null }

export interface OwnerSpec {
	attempt: string;
	dir: string; // the attempt's folder (workerFiles)
	socket: string;
	cwd: string;
	argv: string[]; // omp's, without the session arguments
	env: Record<string, string>; // the launch overlay only, over the owner's inherited environment: never the loop's own
	prompt: string; // sent once, on the first launch
	start: string[]; // the session arguments of the first launch
	resume: string[]; // and of a reopen
	helper: string; // the process helper (proc.c)
	heartbeatMs: number;
	sampleMs: number;
	lingerMs: number; // how long an owner whose omp exited uncertain waits for an explicit recover before it ends
	stderrCap: number; // bytes of each launch's stderr kept
	journalCap: number; // bytes of journal kept for omp's frames and clients' frames; owner lifecycle events get JOURNAL_RESERVE more
	clientCap: number; // bytes the owner queues for one client; a client behind it is paced from the journal (gapFrame)
}

export type OwnerStatus = "starting" | "running" | "finished" | "interrupted" | "replaceable" | "blocked" | "reopened" | "failed";
export interface LaunchExit { code: number | null; signal: string | null; at: string; inTurn: boolean; toolsRunning: number }
export interface OwnerLaunch { pid: number; start: string | null; resume: boolean; at: string; exit: LaunchExit | null }
export interface ScannedProcess { pid: number; ppid: number; pgid: number; state: string; start: string; command: string; cwd?: string | null }
export interface Cleanup {
	at: string;
	killed: { pid: number; start: string; pgid: number; command: string }[];
	survivors: ScannedProcess[];
	suspects: ScannedProcess[];
	services: ScannedProcess[];
	errors: string[];
	why: string[];
	proven: boolean;
}
export interface OwnerRecord {
	attempt: string;
	owner: ProcessId;
	socket: string;
	launches: OwnerLaunch[];
	status: OwnerStatus;
	outcome: string | null;
	cleanup: Cleanup | null;
	prompted?: boolean;
	failed?: string; // why omp couldn't be started (status failed): nothing ran
	ended?: string; // when the owner ended: nothing of the attempt is observed any more
	dropped?: { stderr: number; journal: number }; // bytes the caps kept out
}

// A follower is told, in its stream, of frames it will never get: those after `after` and before `next` weren't kept
// (the journal's cap took them before the follower read them). The record's `dropped.journal` counts their bytes.
export const gapFrame = (after: number, next: number) => ({ gap: { after, next, missed: next - after - 1 }, why: "the journal's cap kept these frames out before this follower read them" });

export const workersDir = (statusDir: string): string => join(statusDir, "workers");
export const workerDir = (statusDir: string, attempt: string): string => join(workersDir(statusDir), attempt);
export const workerFiles = (dir: string) => ({
	spec: join(dir, "spec.json"), lock: join(dir, "owner.lock"), record: join(dir, "owner.json"), journal: join(dir, "journal.jsonl"),
	lineage: join(dir, "lineage.json"), services: join(dir, "services.jsonl"), log: join(dir, "owner.log"), closed: join(dir, "closed"),
	stderr: (n: number) => join(dir, `omp${n}.stderr`),
});
// The owner's socket: in a folder of the user's own under the temp dir, named by the attempt (short enough for any temp dir
// macOS gives).
export const socketPath = (attempt: string, uid: number, tmp: string = tmpdir()): string => join(tmp, `rh-${uid}`, `${attempt.replace(/[^0-9a-zA-Z]/g, "").slice(0, 16)}.sock`);

const STATUSES: readonly string[] = ["starting", "running", "finished", "interrupted", "replaceable", "blocked", "reopened", "failed"];
const isId = (v: unknown): v is ProcessId => isRecord(v) && typeof v.pid === "number" && Number.isSafeInteger(v.pid) && (v.start === null || typeof v.start === "string");

// An owner record read back: throws when it isn't one (a person, or a torn write, left something else there).
export function parseRecord(text: string): OwnerRecord {
	const r: unknown = JSON.parse(text);
	if (!isRecord(r) || typeof r.attempt !== "string" || !isId(r.owner) || typeof r.socket !== "string" || !Array.isArray(r.launches)
		|| typeof r.status !== "string" || !STATUSES.includes(r.status) || !r.launches.every(isId)) throw new Error("isn't an owner record");
	return r as unknown as OwnerRecord; // shape checked above where a reader decides on it; the rest is the owner's own write
}
// The record in dir's owner.json, null when there is none yet. Throws when it can't be read or isn't one.
export function readRecord(dir: string): OwnerRecord | null {
	let text: string;
	try { text = readFileSync(workerFiles(dir).record, "utf8"); } catch (e) { if (errCode(e) === "ENOENT") return null; throw e; }
	return parseRecord(text);
}
// The owner's lock: who holds the attempt, null when nobody does. Throws when it can't be read or isn't "<pid> <start>".
export function readLock(dir: string): ProcessId | null {
	let text: string;
	try { text = readFileSync(workerFiles(dir).lock, "utf8"); } catch (e) { if (errCode(e) === "ENOENT") return null; throw e; }
	const m = /^(\d+) (.+)$/.exec(text.trim());
	if (!m) throw new Error(`the owner lock holds "${text.trim().slice(0, 60)}", not "<pid> <start>"`);
	return { pid: Number(m[1]), start: m[2] === "null" ? null : m[2] };
}

// Whether id still runs, from `ps -o lstart= -p <pid>`'s answer: alive (the same start), dead (no such pid, or a reused
// one), or unknown (ps failed, or the identity has no start to compare).
export type Liveness = "alive" | "dead" | "unknown";
export function liveness(id: ProcessId, ps: { code: number | null; stdout: string }): Liveness {
	if (ps.code === 1 && !ps.stdout.trim()) return "dead";
	if (ps.code !== 0 || id.start === null) return "unknown";
	return ps.stdout.trim().split(/\s+/).join(" ") === id.start.split(/\s+/).join(" ") ? "alive" : "dead";
}
export const psStart = (pid: number): string[] => ["ps", "-o", "lstart=", "-p", String(pid)];
