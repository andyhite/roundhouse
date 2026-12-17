// Reaching a running loop: is it running, and the signals (or, on Windows, the signal files) --stop, --pause and reply send.
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { atomicWrite, readJsonSafe } from "../runtime/files.ts";
import { commandOf, pidAlive } from "../runtime/process.ts";
import { isObject } from "../config/load.ts";
import type { Run } from "./types.ts";

// loop.lock's owner.json, as signals read it (the loop writes more: src/runtime/owner-lock.ts).
export interface LoopOwner { pid: number; run?: unknown; protocol?: number }

// Is owner (loop.lock's owner.json) a loop running now? Its pid alive and its command line naming src/loop/loop.ts (or
// loop.js, a loop started before the tool's modules were TypeScript): after a SIGKILL
// or power loss owner.json outlives the loop, and after a reboot its pid can be another process, which a loop's signals
// (SIGUSR1, SIGUSR2: their default action ends a process) would kill.
export async function loopRunning(owner: LoopOwner | null | undefined, run: Run, { platform = process.platform, alive = pidAlive }: { platform?: NodeJS.Platform; alive?: (pid: number) => boolean } = {}): Promise<boolean> {
	if (owner?.protocol !== 2 || !alive(owner.pid)) return false;
	return /\bsrc[\\/]loop[\\/]loop\.[jt]s\b/.test((await commandOf(owner.pid, run, platform)) ?? "");
}

// A signal for the loop holding loop.lock (statusDir: the project state dir; owner: the lock's owner.json): SIGTERM drains, SIGUSR1
// detaches (--stop --now), SIGUSR2 wakes it for a reply. Windows has no SIGUSR1 or SIGUSR2 and its SIGTERM ends a process
// without running its handlers, so there the signal is a file, statusDir/signals/<name>, naming the owner's run, which that
// loop reads every second (takeSignals) and nothing is sent; elsewhere it is kill(owner.pid, name), which throws as kill does.
const LOOP_SIGNALS = ["SIGTERM", "SIGUSR1", "SIGUSR2"];

export function signalLoop(statusDir: string, owner: LoopOwner, name: string, { platform = process.platform, kill = (pid: number, signal: string) => process.kill(pid, signal) }: { platform?: NodeJS.Platform; kill?: (pid: number, signal: string) => unknown } = {}): void {
	if (platform !== "win32") return void kill(owner.pid, name);
	const dir = join(statusDir, "signals");
	mkdirSync(dir, { recursive: true });
	atomicWrite(join(dir, name), JSON.stringify({ run: owner.run ?? null }));
}

// The loop's side on Windows: the signals waiting for run, each file removed as it is read. One naming another run (sent to
// a loop that exited before reading it) is dropped.
export function takeSignals(statusDir: string, run: unknown): string[] {
	const dir = join(statusDir, "signals"), out: string[] = [];
	let names: string[];
	try { names = readdirSync(dir); } catch { return out; }
	for (const name of names.filter((n) => LOOP_SIGNALS.includes(n))) {
		const file = join(dir, name), v = readJsonSafe(file, null);
		rmSync(file, { force: true });
		if (isObject(v) && v.run === run) out.push(name);
	}
	return out;
}
