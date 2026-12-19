// The shared client every roundhouse interface uses to reach the per-user daemon: it finds the endpoint and token in
// the daemon's private folder, refuses an endpoint that isn't the user's own and private (sending it nothing), says
// hello with this release's protocol range and role, and then sends requests and matches their answers. Notifications
// the daemon pushes (a subscription's) go, in the order they arrive, to every onNotify listener; onClose's listeners
// hear once why the connection ended. Each registration returns its disposer, so a listener lives no longer than its user.
// connect({ start: true }) starts the daemon when none answers (lazy start): it spawns `roundhouse daemon run` detached
// and waits for whichever daemon wins daemon.lock, so any number of first clients end up on one daemon. Without
// start, a missing daemon is an `unavailable` error: a read-only command never starts one.
import { spawn as nodeSpawn } from "node:child_process";
import { existsSync } from "node:fs";
import { connect as netConnect, type Socket } from "node:net";
import { join } from "node:path";
import { errCode, isRecord } from "../runtime/files.ts";
import { TOOL, toolVersion } from "../runtime/tool-root.ts";
import { daemonPaths, privacyProblem, readInfo, type DaemonInfo } from "./paths.ts";
import { PROTOCOL, encode, frameReader, parseNotification, parseResponse, type ErrorKind, type Id, type Response, type Role } from "./protocol.ts";

export class DaemonError extends Error {
	constructor(readonly kind: ErrorKind, message: string, readonly next: string | null = null) { super(message); }
}

export interface HelloResult { protocol: number; release: string; instance: string; pid: number; role: Role; capabilities: string[] }
export interface Connection {
	hello: HelloResult; info: DaemonInfo; call: (method: string, params?: Record<string, unknown>) => Promise<unknown>; close: () => void;
	onNotify: (fn: (method: string, params: Record<string, unknown>) => void) => () => void;
	onClose: (fn: (why: DaemonError) => void) => () => void;
}

// How a lazy start runs the daemon; resolves with its exit code if it exits (75: another daemon won the lock).
export type SpawnDaemon = (env: NodeJS.ProcessEnv) => { exited: Promise<number | null> };

export interface ConnectOptions {
	env?: NodeJS.ProcessEnv;
	platform?: NodeJS.Platform;
	role?: Role;
	client?: string;
	release?: string;
	protocol?: { min: number; max: number };
	start?: boolean;
	timeout?: number; // ms for the whole connect (a lazy start included) and for each call
	spawnDaemon?: SpawnDaemon;
}

const START = "Run roundhouse daemon start.";

export const spawnDaemon: SpawnDaemon = (env) => {
	const child = nodeSpawn(process.execPath, [join(TOOL, "src/daemon/daemon.ts"), "daemon", "run"], { detached: true, stdio: "ignore", env, windowsHide: true });
	const exited = new Promise<number | null>((resolve) => { child.once("exit", (code) => resolve(code)); child.once("error", () => resolve(127)); });
	child.unref();
	return { exited };
};

// One attempt: the endpoint daemon.json names, checked, then hello. Throws a DaemonError.
async function attempt({ env = process.env, platform = process.platform, role = "reader", client = "cli", release = toolVersion(TOOL) ?? "unknown", protocol = PROTOCOL, timeout = 10_000 }: ConnectOptions): Promise<Connection> {
	const paths = daemonPaths(env, platform);
	if (!existsSync(paths.dir)) throw new DaemonError("unavailable", "no daemon has run for this user", START);
	const dirProblem = privacyProblem(paths.dir, "directory", platform);
	if (dirProblem) throw new DaemonError("unauthorized", `refusing the daemon's folder: ${dirProblem}`, `Make ${paths.dir} a folder of your own with mode 0700.`);
	const info = readInfo(paths.info);
	if (!info) throw new DaemonError("unavailable", "no daemon is running", START);
	if (platform === "win32" ? !/^\\\\\.\\pipe\\roundhouse-[0-9a-f-]{36}$/.test(info.endpoint) : info.endpoint !== paths.socket) throw new DaemonError("unauthorized", `refusing endpoint ${info.endpoint}: not the daemon's own`, "Run roundhouse daemon restart.");
	if (platform !== "win32" && existsSync(info.endpoint)) {
		const p = privacyProblem(info.endpoint, "socket", platform);
		if (p) throw new DaemonError("unauthorized", `refusing the daemon's socket: ${p}`, "Stop whatever made it, then run roundhouse daemon restart.");
	}
	const socket: Socket = netConnect(info.endpoint);
	const opened = await new Promise<Error | null>((resolve) => { socket.once("connect", () => resolve(null)); socket.once("error", resolve); });
	if (opened) {
		socket.destroy();
		const code = errCode(opened);
		throw new DaemonError("unavailable", code === "ENOENT" || code === "ECONNREFUSED" ? "no daemon answers (it stopped or is starting)" : `can't reach the daemon: ${opened.message}`, START);
	}
	const pending = new Map<Id, (r: Response) => void>();
	const notified = new Set<(method: string, params: Record<string, unknown>) => void>(), closers = new Set<(why: DaemonError) => void>();
	let closed: DaemonError | null = null;
	const fail = (e: DaemonError) => {
		if (!closed) { closed = e; const now = [...closers]; closers.clear(); for (const f of now) f(e); }
		for (const done of pending.values()) done({ jsonrpc: "2.0", id: null, error: { code: 0, message: e.message, data: { kind: e.kind, next: e.next } } });
		pending.clear();
	};
	const reader = frameReader((text) => {
		const r = parseResponse(text);
		if (!r) {
			const n = parseNotification(text);
			if (n) { for (const f of notified) f(n.method, n.params); return; }
			fail(new DaemonError("invalid", "the daemon sent something that isn't a response")); socket.destroy(); return;
		}
		if (r.id === null && "error" in r) { fail(new DaemonError(r.error.data.kind, r.error.message, r.error.data.next)); return; }
		const done = r.id === null ? undefined : pending.get(r.id);
		if (r.id !== null) pending.delete(r.id);
		done?.(r);
	});
	socket.on("data", (chunk: Buffer) => { if (reader.push(chunk) === "overflow") { fail(new DaemonError("too-large", "the daemon sent a frame over the size limit")); socket.destroy(); } });
	socket.on("error", () => {});
	socket.on("close", () => fail(new DaemonError("unavailable", "the daemon closed the connection", START)));
	let next = 0;
	const call = async (method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
		if (closed) throw closed;
		const id = ++next;
		const { promise, resolve } = Promise.withResolvers<Response>();
		pending.set(id, resolve);
		const timer = setTimeout(() => { pending.delete(id); resolve({ jsonrpc: "2.0", id, error: { code: 0, message: `${method} got no answer in ${timeout} ms`, data: { kind: "unavailable", next: "See roundhouse daemon status." } } }); }, timeout);
		socket.write(encode({ jsonrpc: "2.0", id, method, params }));
		const r = await promise;
		clearTimeout(timer);
		if ("error" in r) throw new DaemonError(r.error.data.kind, r.error.message, r.error.data.next);
		return r.result;
	};
	try {
		const h = await call("hello", { token: info.token, protocol, release, role, client });
		if (!isRecord(h) || typeof h.protocol !== "number" || typeof h.release !== "string" || typeof h.instance !== "string" || typeof h.pid !== "number" || (h.role !== "reader" && h.role !== "writer") || !Array.isArray(h.capabilities)) throw new DaemonError("invalid", "the daemon's hello answer isn't one");
		const hello: HelloResult = { protocol: h.protocol, release: h.release, instance: h.instance, pid: h.pid, role: h.role, capabilities: h.capabilities.filter((c): c is string => typeof c === "string") };
		const onNotify = (fn: (method: string, params: Record<string, unknown>) => void) => { notified.add(fn); return () => { notified.delete(fn); }; };
		const onClose = (fn: (why: DaemonError) => void) => {
			if (closed) { fn(closed); return () => {}; }
			closers.add(fn);
			return () => { closers.delete(fn); };
		};
		return { hello, info, call, close: () => socket.end(), onNotify, onClose };
	} catch (e) {
		socket.destroy();
		throw e;
	}
}

// A connection to the daemon, starting it first when start is set and none answers. Throws a DaemonError: unavailable
// (none answers, or a lazy start didn't come up in time), unauthorized, incompatible and the like are never retried.
export async function connect(opts: ConnectOptions = {}): Promise<Connection> {
	if (!opts.start) return attempt(opts);
	const deadline = Date.now() + (opts.timeout ?? 10_000);
	let started: { exited: Promise<number | null> } | null = null, exit: number | null | undefined;
	for (let wait = 20; ; wait = Math.min(wait * 2, 200)) {
		try { return await attempt(opts); } catch (e) {
			if (!(e instanceof DaemonError) || e.kind !== "unavailable") throw e;
			if (!started) { started = (opts.spawnDaemon ?? spawnDaemon)(opts.env ?? process.env); void started.exited.then((c) => { exit = c; }); }
			if (exit !== undefined && exit !== 0 && exit !== 75) throw new DaemonError("unavailable", `the daemon exited with code ${exit} before it answered`, "See roundhouse daemon logs.");
			if (Date.now() + wait > deadline) throw new DaemonError("unavailable", `the daemon didn't answer within ${opts.timeout ?? 10_000} ms`, "See roundhouse daemon status and roundhouse daemon logs.");
		}
		await Bun.sleep(wait);
	}
}
