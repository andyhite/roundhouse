// roundhouse daemon status|start|stop|restart|logs|run: the per-user daemon's lifecycle (./server.ts) through the shared
// client (./client.ts). status and logs are read-only and work while the daemon is down or hung: status never starts
// it, and when nothing answers it reports from the daemon's files, labelled offline. start is the client's lazy start;
// run is the daemon itself in the foreground (what a lazy start spawns). main(deps) (argv as after `roundhouse`) returns
// the exit code, printing through stdout/stderr, so tests run it in-process.
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileLock } from "../runtime/file-lock.ts";
import { redact } from "../runtime/redact.ts";
import { DaemonError, connect, type ConnectOptions, type SpawnDaemon } from "./client.ts";
import { daemonPaths, readInfo } from "./paths.ts";
import { isRecord } from "../runtime/files.ts";
import { logger, startDaemon } from "./server.ts";
import { registryMethods } from "../projects/registry-methods.ts";
import { makeSupervisor } from "./supervisor.ts";
import { runCommand } from "../runtime/command.ts";
import { pidAlive } from "../runtime/process.ts";
import { listProjects } from "../projects/registry.ts";
import { makeViews, repoReader, watchDir } from "../views/service.ts";

export const USAGE = "usage: roundhouse daemon status [--json] | start | stop | restart | logs [--lines N] | run";

export interface DaemonCliDeps {
	argv: string[];
	env?: NodeJS.ProcessEnv;
	platform?: NodeJS.Platform;
	stdout?: (s: string) => void;
	stderr?: (s: string) => void;
	spawnDaemon?: SpawnDaemon;
	timeout?: number;
}

// Whether a daemon holds daemon.lock: true, false, or null when that can't be asked (no lock tool). Asked only when the
// lock file is there, so a read creates nothing.
async function lockHeld(lock: string, platform: NodeJS.Platform): Promise<boolean | null> {
	if (!existsSync(lock)) return false;
	const r = await fileLock(lock, Bun.which, platform);
	if (r.code === 0 && "release" in r) { r.release(); return false; }
	return r.code === 75 ? true : null;
}

interface Report { state: "running" | "stopped" | "unresponsive" | "refused" | "unknown"; source: "daemon" | "offline"; pid: number | null; release: string | null; instance: string | null; protocol: unknown; endpoint: string | null; started: string | null; clients: number | null; problem: string | null; next: string | null }

async function report(opts: ConnectOptions, platform: NodeJS.Platform): Promise<Report> {
	const paths = daemonPaths(opts.env, platform);
	try {
		const c = await connect({ ...opts, role: "reader" });
		try {
			const s = await c.call("daemon.status");
			const r = isRecord(s) ? s : {};
			return { state: "running", source: "daemon", pid: c.hello.pid, release: c.hello.release, instance: c.hello.instance, protocol: r.protocol ?? null, endpoint: typeof r.endpoint === "string" ? r.endpoint : null, started: typeof r.started === "string" ? r.started : null, clients: typeof r.clients === "number" ? r.clients : null, problem: null, next: null };
		} finally { c.close(); }
	} catch (e) {
		if (!(e instanceof DaemonError)) throw e;
		const info = readInfo(paths.info), held = await lockHeld(paths.lock, platform);
		const base = { source: "offline" as const, pid: info?.pid ?? null, release: info?.release ?? null, instance: info?.instance ?? null, protocol: info?.protocol ?? null, endpoint: info?.endpoint ?? null, started: info?.started ?? null, clients: null };
		if (e.kind !== "unavailable") return { ...base, state: "refused", problem: e.message, next: e.next };
		if (held === true) return { ...base, state: "unresponsive", problem: `pid ${info?.pid ?? "?"} holds daemon.lock but doesn't answer: ${e.message}`, next: `See roundhouse daemon logs; if it stays so, end pid ${info?.pid ?? "?"} and run roundhouse daemon start.` };
		if (held === null) return { ...base, state: "unknown", problem: `no daemon answers and daemon.lock can't be asked: ${e.message}`, next: "Put lockf or flock on PATH." };
		const leftovers = [info && `daemon.json from pid ${info.pid}`, platform !== "win32" && existsSync(paths.socket) && `socket ${paths.socket}`].filter(Boolean);
		return { ...base, state: "stopped", problem: leftovers.length ? `left by a daemon that didn't stop cleanly: ${leftovers.join(", ")} (the next start replaces them)` : null, next: "Run roundhouse daemon start." };
	}
}

const describe = (r: Report) => [
	`daemon: ${r.state}${r.source === "offline" ? " (offline report: no daemon answered)" : ""}`,
	...(r.state === "running" || r.state === "unresponsive" || r.state === "refused" ? [`pid: ${r.pid ?? "?"}`, `release: ${r.release ?? "?"}`, `instance: ${r.instance ?? "?"}`, `endpoint: ${r.endpoint ?? "?"}`, `started: ${r.started ?? "?"}`] : []),
	...(r.clients === null ? [] : [`clients: ${r.clients}`]),
	...(r.problem ? [`problem: ${r.problem}`] : []),
	...(r.next ? [`next: ${r.next}`] : []),
].map(redact).join("\n");

async function waitUnlocked(lock: string, platform: NodeJS.Platform, timeout: number): Promise<boolean> {
	for (const end = Date.now() + timeout; Date.now() < end; await Bun.sleep(50)) if (await lockHeld(lock, platform) === false) return true;
	return false;
}

export async function main({ argv, env = process.env, platform = process.platform, stdout = console.log, stderr = console.error, spawnDaemon, timeout = 10_000 }: DaemonCliDeps): Promise<number> {
	const [, sub, ...rest] = argv;
	const paths = daemonPaths(env, platform);
	const opts: ConnectOptions = { env, platform, timeout, spawnDaemon };
	if (sub === undefined || sub === "--help" || sub === "-h" || rest.includes("--help")) { (sub === undefined ? stderr : stdout)(USAGE); return sub === undefined ? 2 : 0; }
	const bad = () => { stderr(USAGE); return 2; };

	if (sub === "status") {
		if (rest.length > 1 || (rest.length === 1 && rest[0] !== "--json")) return bad();
		const r = await report({ ...opts, timeout: Math.min(timeout, 3000) }, platform);
		stdout(rest[0] === "--json" ? JSON.stringify(r) : describe(r));
		return r.state === "running" ? 0 : r.state === "stopped" ? 3 : 1;
	}
	if (sub === "logs") {
		const n = rest.length === 0 ? 50 : rest.length === 2 && rest[0] === "--lines" && /^\d+$/.test(rest[1] ?? "") ? Number(rest[1]) : null;
		if (n === null) return bad();
		if (!existsSync(paths.log)) { stdout(`no daemon log yet (${paths.log})`); return 0; }
		const text = [`${paths.log}.1`, paths.log].filter(existsSync).map((f) => readFileSync(f, "utf8")).join("");
		const lines = text.split("\n").filter(Boolean);
		if (n > 0) stdout(lines.slice(-n).map(redact).join("\n"));
		return 0;
	}
	if (rest.length) return bad();
	if (sub === "run") {
		const sup = makeSupervisor({ env, platform, log: logger(paths.log) });
		const instance = randomUUID();
		const views = makeViews({ instance, env, platform, log: logger(paths.log), list: () => listProjects({ env, platform, run: runCommand }), loops: sup.list, act: sup.act,
			read: repoReader({ env, platform, run: runCommand, alive: pidAlive }), watch: watchDir });
		// every registry and loop write refreshes the views, so each client sees it without asking
		const d = await startDaemon({ env, platform, signals: true, instance, methods: { ...views.afterWrites({ ...registryMethods({ env, platform, run: runCommand }), ...sup.methods }), ...views.methods }, refuseStop: sup.refuseStop });
		if ("error" in d) {
			if (d.code !== 75 && existsSync(paths.dir)) logger(paths.log)(`didn't start: ${d.error}`);
			stderr(`roundhouse daemon: ${d.error}`);
			return d.code;
		}
		stdout(`roundhouse daemon: pid ${d.info.pid} serving ${d.info.endpoint}`);
		void sup.start(); // after the lock: one supervisor per user; it reconciles every loop before acting on one
		void views.start();
		await d.stopped;
		sup.close(); // the loops keep running; the next daemon adopts them
		views.close();
		return 0;
	}
	if (sub === "start" || sub === "stop" || sub === "restart") {
		try {
			if (sub !== "start") {
				let c;
				try { c = await connect({ ...opts, role: "reader", timeout: Math.min(timeout, 3000) }); } catch (e) {
					if (!(e instanceof DaemonError) || e.kind !== "unavailable") throw e;
					const held = await lockHeld(paths.lock, platform);
					if (held !== false) { stderr(`roundhouse daemon: ${held ? `pid ${readInfo(paths.info)?.pid ?? "?"} holds daemon.lock but doesn't answer` : "daemon.lock can't be asked"}; see roundhouse daemon status.`); return 1; }
					if (sub === "stop") { stdout("daemon: not running"); return 0; }
				}
				if (c) {
					const pid = c.hello.pid;
					await c.call("daemon.stop", sub === "restart" ? { restart: true } : {}).finally(c.close);
					if (!(await waitUnlocked(paths.lock, platform, timeout))) { stderr(`roundhouse daemon: pid ${pid} was asked to stop but still holds daemon.lock; see roundhouse daemon logs.`); return 1; }
					stdout(`daemon: stopped pid ${pid}`);
				}
				if (sub === "stop") return 0;
			}
			let already = true;
			const c = await connect({ ...opts, role: "reader" }).catch((e) => {
				if (!(e instanceof DaemonError) || e.kind !== "unavailable") throw e;
				already = false;
				return connect({ ...opts, role: "reader", start: true });
			});
			c.close();
			stdout(`daemon: ${already ? "already running" : "started"}: pid ${c.hello.pid}, release ${c.hello.release}, protocol ${c.hello.protocol}`);
			return 0;
		} catch (e) {
			if (!(e instanceof DaemonError)) throw e;
			stderr(redact(`roundhouse daemon: ${e.message}${e.next ? `. ${e.next}` : ""}`));
			return 1;
		}
	}
	return bad();
}

if (import.meta.main) process.exit(await main({ argv: process.argv.slice(2) }));
