// The headless execution host (src/loop/host.ts's ExecutionHost): each session runs as omp in `--mode rpc-ui` under a
// per-attempt stdio owner (src/integrations/headless/owner.ts), started detached through the process helper, so omp,
// its stdio and what it spawns outlive this loop (docs/standalone/worker-safety.md). The host never signals anything:
// it writes the attempt's folder (headless/worker.ts: spec.json, then the owner's own files), starts the owner by argv
// and reads what the owner leaves. The handle is the attempt's launch token, the folder workerDir(statusDir, token).
// An attempt is "started" once its owner holds owner.lock or has written owner.json; a folder with only spec.json is
// an owner that never came, so no process is followed there. The owner saves owner.json before it spawns omp and
// `ended` before it removes owner.lock, so a dead owner with no record never ran omp, and one with a record may have.
// Liveness is always asked before the record is read: an owner that ends between the two is seen ended, not lost.
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errCode, isRecord } from "../runtime/files.ts";
import { LAUNCH_VAR } from "../loop/host.ts";
import type { BlockedExit, ExecutionHost, Identity, Presence } from "../loop/host.ts";
import type { RunRecord } from "../loop/records.ts";
import { messageOf } from "../loop/types.ts";
import type { LoopTime, Run } from "../loop/types.ts";
import { SERVICES_VAR, liveness, psStart, readLock, readRecord, socketPath, workerDir, workerFiles, workersDir } from "./headless/worker.ts";
import type { Liveness, OwnerRecord, OwnerSpec, ProcessId } from "./headless/worker.ts";

export interface HeadlessHostDeps {
	statusDir: string; platform: NodeJS.Platform; uid: number;
	tool: string; // the checkout root holding src/
	env: NodeJS.ProcessEnv; // the loop's, which the owner inherits (never written down); invocation.vars go in the spec
	helper: () => string; spawnOwner: (argv: string[], o: { log: string; env: Record<string, string> }) => { pid: number };
	run: Run; time: Pick<LoopTime, "sleep" | "now">; ms: (n: number) => number; alert: (text: string) => void;
	launchTimeoutMs?: number;
}

const MiB = 1024 * 1024;
export const NO_ORPHANS = "BUN_FEATURE_FLAG_NO_ORPHANS";
// A path that exists; throws on any other failure (an unreadable folder is "can't be asked", never "absent").
function has(path: string): boolean {
	try { statSync(path); return true; } catch (e) { if (errCode(e) === "ENOENT") return false; throw e; }
}
const started = (dir: string): boolean => { const f = workerFiles(dir); return has(f.record) || has(f.lock); };

// What lineage.json listed (the owner's last complete scan), at most 10 as "pid command"; "" when unreadable.
function lineage(dir: string): string {
	try {
		const j: unknown = JSON.parse(readFileSync(workerFiles(dir).lineage, "utf8"));
		const list: unknown[] = Array.isArray(j) ? j : isRecord(j) && Array.isArray(j.processes) ? j.processes : [];
		const rows = list.flatMap((p) => (isRecord(p) && typeof p.pid === "number" ? [`${p.pid} ${typeof p.command === "string" ? p.command.slice(0, 80) : ""}`.trim()] : []));
		return rows.length ? `processes at the owner's last scan: ${rows.slice(0, 10).join("; ")}${rows.length > 10 ? `; and ${rows.length - 10} more` : ""}. ` : "";
	} catch { return ""; }
}
const blocked = (dir: string, owner: number, lead: string): BlockedExit =>
	({ blocked: `${lead} Attempt folder: ${dir} (owner pid ${owner}). ${lineage(dir)}Check those processes yourself; remove ${workerFiles(dir).lock} only once you have.` });

export function makeHeadlessHost(deps: HeadlessHostDeps): ExecutionHost & { start(): Promise<void> } {
	const { statusDir, platform, uid, tool, run, time, ms, alert } = deps;
	const launchTimeout = deps.launchTimeoutMs ?? 30_000;
	const dirOf = (handle: string) => workerDir(statusDir, handle);
	const closedIn = (dir: string) => has(workerFiles(dir).closed);

	// Whether id still runs: ps's answer, unknown when ps can't be asked.
	async function alive(id: ProcessId): Promise<Liveness> {
		try { const r = await run(psStart(id.pid)); return liveness(id, { code: r.code, stdout: r.out }); } catch { return "unknown"; }
	}
	const tail = (log: string): string => { try { return readFileSync(log, "utf8").trim().slice(-400); } catch { return ""; } };

	async function launch({ cwd, invocation }: Parameters<ExecutionHost["launch"]>[0]): Promise<string> {
		const token = invocation.vars[LAUNCH_VAR];
		if (!token) throw new Error("the invocation carries no launch token");
		if (!invocation.rpc) throw new Error("the headless host runs omp over rpc-ui, but the harness gave a terminal invocation");
		if (platform !== "darwin") throw Object.assign(new Error("the headless host needs macOS process attribution"), { notReady: true });
		const helper = deps.helper(); // a throw: nothing made
		const dir = dirOf(token), f = workerFiles(dir);
		mkdirSync(workersDir(statusDir), { recursive: true });
		try { mkdirSync(dir, { mode: 0o700 }); } catch (e) {
			if (errCode(e) === "EEXIST") throw Object.assign(new Error(`${dir} exists: another launch holds this attempt`), { unknown: true });
			throw e;
		}
		// The spec holds only the launch overlay: the loop's own environment (credentials included) reaches the owner by
		// inheritance, so no file of the attempt keeps a copy of it. Not BUN_FEATURE_FLAG_NO_ORPHANS (a loop run under
		// `bun --no-orphans` has it): it ties a Bun process to its parent, and omp and what it starts must outlive this loop as the owner does.
		const pick = (from: NodeJS.ProcessEnv, into: Record<string, string>) => { for (const [k, v] of Object.entries(from)) if (v !== undefined && k !== NO_ORPHANS) into[k] = v; return into; };
		const env = pick(invocation.vars, { [SERVICES_VAR]: f.services });
		const spec: OwnerSpec = {
			attempt: token, dir, socket: socketPath(token, uid), cwd, argv: invocation.argv, env,
			prompt: invocation.rpc.prompt, start: invocation.rpc.start, resume: invocation.rpc.resume,
			helper, heartbeatMs: 1000, sampleMs: 250, lingerMs: 0, stderrCap: MiB, journalCap: 32 * MiB, clientCap: 4 * MiB,
		};
		let pid: number;
		try {
			writeFileSync(f.spec, JSON.stringify(spec), { mode: 0o600 });
			({ pid } = deps.spawnOwner([helper, "exec-disclaimed", process.execPath, join(tool, "src/integrations/headless/owner.ts"), f.spec], { log: f.log, env: pick(deps.env, {}) }));
		} catch (e) { rmSync(dir, { recursive: true, force: true }); throw e; }

		const deadline = time.now() + launchTimeout;
		for (;;) {
			let lock: ProcessId | null = null;
			try { lock = readLock(dir); } catch { /* look again */ }
			const owner = await alive(lock ?? { pid, start: null });
			let rec: OwnerRecord | null = null, unreadable = false;
			try { rec = readRecord(dir); } catch { unreadable = true; } // torn or unreadable: look again
			if (rec?.status === "failed") throw new Error(`the owner couldn't start omp (failed): ${rec.failed ?? "no reason given"}`);
			if (rec && rec.launches.length > 0) return token;
			if (owner === "dead") {
				const log = tail(f.log);
				// No record: it died before it could spawn omp, a failure like any other. A record (or one that can't be read)
				// means omp may have run: unknown, so the claim is kept and only the token's folder (carrying) is followed.
				if (rec || unreadable) throw Object.assign(new Error(`the owner died while starting omp, which may have run${log ? `: ${log}` : ""}`), { unknown: true });
				throw new Error(`the owner exited before omp started${log ? `: ${log}` : ""}`);
			}
			if (time.now() >= deadline) throw Object.assign(new Error(`timed out launching it (${launchTimeout} ms)`), { timedOut: true });
			await time.sleep(ms(200));
		}
	}

	// The handle's folder when this attempt's owner started and the loop hasn't closed it, else null. Throws when it can't be read.
	const live = (handle: string): string | null => { const dir = dirOf(handle); return !closedIn(dir) && started(dir) ? dir : null; };
	async function carrying(token: string): Promise<string[]> {
		const dir = live(token);
		if (!dir) return [];
		const rec = readRecord(dir);
		return rec && rec.attempt !== token ? [] : [token];
	}
	async function at(dirs: string[]): Promise<string[]> {
		let names: string[];
		try { names = readdirSync(workersDir(statusDir)); } catch (e) { if (errCode(e) === "ENOENT") return []; throw e; }
		const found: string[] = [];
		for (const name of names) {
			const dir = live(name);
			if (!dir) continue;
			let spec: unknown;
			try { spec = JSON.parse(readFileSync(workerFiles(dir).spec, "utf8")); } catch (e) { if (e instanceof SyntaxError || errCode(e) === "ENOENT") continue; throw e; }
			if (isRecord(spec) && typeof spec.cwd === "string" && dirs.includes(spec.cwd)) found.push(name);
		}
		return found;
	}
	async function presence(handle: string, { token }: Identity): Promise<Presence> {
		if (token && token !== handle) return "other";
		try {
			const dir = dirOf(handle);
			if (closedIn(dir)) return "gone";
			const rec = readRecord(dir);
			if (rec) return rec.attempt === handle ? "there" : "other";
			return started(dir) ? "there" : "gone";
		} catch { return "unknown"; }
	}

	// The outcome once the owner says so or is gone, null while it is still running (or can't be asked).
	async function outcome(handle: string): Promise<number | BlockedExit | null> {
		const dir = dirOf(handle);
		if (closedIn(dir)) return -1;
		const lock = readLock(dir);
		const owner = lock ? await alive(lock) : null;
		const rec = readRecord(dir);
		if (!rec) return lock && owner !== "dead" ? null : -1; // nothing started, or its owner died before it could spawn omp
		if (rec.status === "failed") return 1;
		if (rec.status === "blocked") return blocked(dir, rec.owner.pid, `The attempt's processes can't be proven gone (${rec.cleanup?.why.join("; ") || "no reason recorded"}).`);
		if (rec.ended) {
			const code = rec.launches.at(-1)?.exit?.code ?? null;
			if (rec.status === "finished") return code ?? 1;
			return code !== null && code > 0 ? code : 1; // uncertain is never 0
		}
		if (!lock) return blocked(dir, rec.owner.pid, `The attempt's owner lock is gone but its owner never ended the attempt.`);
		if (owner === "dead") return blocked(dir, lock.pid, `The attempt's owner was lost: it is gone without ending the attempt${rec.launches.length ? "" : ", after it may have started omp"}.`);
		return null;
	}
	async function exit(rec: Pick<RunRecord, "tab" | "statusFile">): Promise<number | BlockedExit> {
		if (rec.tab === null) return -1;
		for (;;) {
			let out: number | BlockedExit | null = null;
			try { out = await outcome(rec.tab); } catch { /* can't be asked: wait */ }
			if (out !== null) return out;
			await time.sleep(ms(1000));
		}
	}
	const close = async (handle: string): Promise<void> => {
		try { writeFileSync(workerFiles(dirOf(handle)).closed, `${new Date(time.now()).toISOString()}\n`); } catch (e) { if (errCode(e) !== "ENOENT") throw e; }
	};

	return {
		kind: "headless", instance: "local", target: { host: "local" }, transport: "rpc-ui", noun: "worker", place: "the headless host", adoptsLegacy: false,
		start: async () => {}, launch, carrying, at, presence, exit, close,
		label: async () => null,
		abandon: async (handle, id) => { try { await close(handle); } catch (e) { alert(`couldn't mark worker ${handle} (${id}) closed: ${messageOf(e)}. Close it yourself.`); } },
		// One local host per state dir: every attempt it recorded is in reach.
		reaches: ({ instance, target }) => (target === undefined ? instance : target.host) === "local",
		ready: () => platform === "darwin",
		waiting: { what: "macOS", why: "the headless host needs macOS process attribution", back: "The headless host can launch" },
	};
}
