// The per-user daemon (`roundhouse daemon run`, which the shared client starts on demand): it takes daemon.lock, which
// it holds for its life, so of any number started at once one serves and the rest exit; only the holder removes a socket
// left by a dead daemon, so a live one is never displaced. It publishes daemon.json (endpoint and a fresh token) only
// once the private socket (a named pipe on Windows) is ready, answering the protocol in ./protocol.ts. A connection that
// gives no valid hello in time, sends a frame over the limit or one that isn't JSON-RPC is answered with the error and,
// for the first two and a bad hello, closed. It never runs a command a client names or takes an executable or environment
// from one (a checkout path is data: the registry resolves it with git). It serves its own lifecycle (daemon.status, daemon.stop) and what
// `methods` adds (the project registry's projects.*, src/projects/registry-methods.ts); a method throws MethodError to
// answer with a kind of its own (refused, stale, …), anything else is internal. A method may push notifications on its
// connection (conn.notify, for a subscription): notify answers false, sending nothing, while more than maxBuffer bytes
// wait to go out to that client (a slow one is never buffered for without bound); conn.onDrain says when they've gone.
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { appendFileSync, chmodSync, renameSync, rmSync, statSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { atomicWrite } from "../runtime/files.ts";
import { fileLock } from "../runtime/file-lock.ts";
import { redact } from "../runtime/redact.ts";
import { TOOL, toolVersion } from "../runtime/tool-root.ts";
import { daemonPaths, ensurePrivateDir, pipeName, readInfo, socketMax, type DaemonInfo } from "./paths.ts";
import { MAX_FRAME, PROTOCOL, MethodError, encode, errorResponse, frameReader, negotiate, parseHello, parseRequest, rpcError, type Hello, type Id, type Notification, type Response, type RpcError } from "./protocol.ts";

// read: any client; write: a writer on the daemon's release; lifecycle: any client, so a newer CLI can stop an older daemon.
export type Access = "read" | "write" | "lifecycle";
// The connection a method runs for: notify pushes a notification (false: not sent, the client is behind or it is over
// the frame limit), onClose and onDrain register what to do when it closes or its backlog has gone out.
export interface Conn { id: number; notify: (method: string, params: Record<string, unknown>) => boolean; onClose: (fn: () => void) => () => void; onDrain: (fn: () => void) => void }
export interface Session { hello: Hello; protocol: number; conn: Conn }
// unsent: the answer run returned was over the frame limit, so the client got a too-large error instead: whatever run
// registered for that answer (a subscription the client never learns the id of) is released here.
export interface Method { access: Access; run: (params: Record<string, unknown>, session: Session) => unknown; unsent?: (result: unknown, session: Session) => void }

export interface DaemonDeps {
	env?: NodeJS.ProcessEnv;
	platform?: NodeJS.Platform;
	release?: string;
	methods?: Record<string, Method>;
	signals?: boolean; // stop on SIGTERM, SIGINT and SIGHUP (the real process; tests stop it themselves)
	// Why a client's daemon.stop is refused now (what the daemon is still responsible for), or null; restart: the client
	// starts the next daemon at once, which adopts what this one leaves running.
	refuseStop?: (restart: boolean) => RpcError | null;
	helloTimeout?: number;
	maxClients?: number;
	maxBuffer?: number; // bytes waiting to go out to one client past which notify sends nothing
	instance?: string; // this run's generation (a fresh uuid): what clients tell a replaced daemon by
}

export type Started =
	| { code: 0; info: DaemonInfo; stop: (why?: string) => Promise<void>; stopped: Promise<void>; clients: () => number }
	| { code: number; error: string };

// Kept under LOG_MAX bytes: past it the log becomes daemon.log.1 (the one before is dropped). Every line is redacted.
export const LOG_MAX = 1 << 20;

export function logger(file: string): (line: string) => void {
	return (line) => {
		try {
			try { if (statSync(file).size > LOG_MAX) renameSync(file, `${file}.1`); } catch {}
			appendFileSync(file, `${new Date().toISOString()} ${redact(line).replaceAll("\n", " ")}\n`, { mode: 0o600 });
		} catch {} // a log that can't be written mustn't stop the service
	};
}

const sameSecret = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export async function startDaemon({ env = process.env, platform = process.platform, release = toolVersion(TOOL) ?? "unknown", methods = {}, signals = false, refuseStop, helloTimeout = 5000, maxClients = 64, maxBuffer = 4 << 20, instance = randomUUID() }: DaemonDeps = {}): Promise<Started> {
	const paths = daemonPaths(env, platform);
	const unsafe = ensurePrivateDir(paths.dir, platform);
	if (unsafe) return { code: 1, error: `the daemon's folder isn't private: ${unsafe}` };
	const held = await fileLock(paths.lock, Bun.which, platform);
	if (held.code === 75) return { code: 75, error: "another daemon holds daemon.lock: it is running" };
	if (!("release" in held)) return { code: 1, error: `can't take daemon.lock: ${held.error ?? `exit ${held.code}`}` };
	const lock = held;
	const log = logger(paths.log);
	const endpoint = platform === "win32" ? pipeName(instance) : paths.socket;
	if (platform !== "win32" && Buffer.byteLength(endpoint) > socketMax(platform)) {
		lock.release();
		return { code: 1, error: `the socket path ${endpoint} is over ${socketMax(platform)} bytes: set XDG_STATE_HOME to a shorter absolute path` };
	}
	// Holding the lock proves no daemon serves: what's at the socket's path is a dead one's.
	rmSync(paths.info, { force: true });
	if (platform !== "win32") rmSync(endpoint, { force: true });
	const info: DaemonInfo = { pid: process.pid, instance, release, protocol: { ...PROTOCOL }, endpoint, token: randomBytes(32).toString("hex"), started: new Date().toISOString() };

	const table: Record<string, Method> = {
		"daemon.status": { access: "read", run: () => ({ pid: info.pid, instance, release, protocol: info.protocol, endpoint, started: info.started, clients: sockets.size }) },
		"daemon.stop": { access: "lifecycle", run: (p) => {
			const no = refuseStop?.(p.restart === true);
			if (no) throw new MethodError(no);
			setTimeout(() => void stop("asked by a client"), 0);
			return { stopping: true };
		} },
		...methods,
	};
	const sockets = new Set<Socket>();
	let conns = 0;
	const server = createServer((socket) => {
		if (sockets.size >= maxClients) { socket.end(encode(errorResponse(null, rpcError("unavailable", `the daemon already serves ${maxClients} clients`, "Close another client and try again.")))); return; }
		sockets.add(socket);
		const closers = new Set<() => void>();
		socket.on("close", () => { sockets.delete(socket); const now = [...closers]; closers.clear(); for (const f of now) f(); });
		socket.on("error", () => socket.destroy());
		let session: Session | null = null;
		let ended = false; // after a closing error nothing more is read or written
		const timer = setTimeout(() => { if (!session) socket.destroy(); }, helloTimeout);
		// "replaced": an answer over the frame limit went out as a too-large error instead
		const send = (frame: Response | Notification, close = false): false | "sent" | "replaced" => {
			if (ended || socket.destroyed) return false;
			let text: string, sent: "sent" | "replaced" = "sent";
			try { text = encode(frame); } catch (e) {
				log(`didn't send a frame: ${e instanceof Error ? e.message : String(e)}`);
				if (!("id" in frame)) return false;
				text = encode(errorResponse(frame.id, rpcError("too-large", "the answer is over the frame limit", "Ask for a narrower scope.")));
				sent = "replaced";
			}
			if (close) { ended = true; clearTimeout(timer); socket.end(text); } else socket.write(text);
			return sent;
		};
		const write = (frame: Response, close = false) => { send(frame, close); };
		const fail = (id: Id | null, e: RpcError, close = false) => write(errorResponse(id, e), close);
		const conn: Conn = {
			id: ++conns,
			notify: (method, params) => !ended && !socket.destroyed && socket.writableLength <= maxBuffer && send({ jsonrpc: "2.0", method, params }) === "sent",
			onClose: (fn) => { if (socket.destroyed) { fn(); return () => {}; } closers.add(fn); return () => { closers.delete(fn); }; },
			onDrain: (fn) => { if (socket.writableLength === 0) setImmediate(fn); else socket.once("drain", fn); },
		};
		const reader = frameReader(async (text) => {
			if (ended) return;
			const parsed = parseRequest(text);
			if ("error" in parsed) { write(parsed.error); return; }
			const { id, method, params } = parsed.request;
			if (!session) {
				if (method !== "hello") { fail(id, rpcError("refused", "the first request must be hello", "Connect with roundhouse's own client."), true); return; }
				const hello = parseHello(params);
				if (!("token" in hello)) { log(`refused a hello: ${hello.message}`); fail(id, hello, true); return; }
				if (hello.token.length !== info.token.length || !timingSafeEqual(Buffer.from(hello.token), Buffer.from(info.token))) {
					log(`refused ${hello.client}: wrong token`);
					fail(id, rpcError("unauthorized", "the token is not this daemon's", "Connect with roundhouse's own client, as the daemon's user."), true);
					return;
				}
				const agreed = negotiate(hello, info);
				if (!("protocol" in agreed)) { log(`refused ${hello.client} ${hello.release} (${hello.role}): ${agreed.message}`); fail(id, agreed, true); return; }
				clearTimeout(timer);
				session = { hello, protocol: agreed.protocol, conn };
				write({ jsonrpc: "2.0", id, result: { protocol: agreed.protocol, release, instance, pid: info.pid, role: hello.role, capabilities: Object.keys(table).sort() } });
				return;
			}
			const m = table[method];
			if (!m) { fail(id, rpcError("method", `no method ${method}`)); return; }
			if (m.access === "write" && session.hello.role !== "writer") { fail(id, rpcError("refused", `${method} changes state: connect as a writer`)); return; }
			let result: unknown;
			try { result = await m.run(params, session); } catch (e) {
				if (e instanceof MethodError) { log(`${method} refused: ${e.error.data.kind}`); fail(id, e.error); return; }
				log(`${method} failed: ${e instanceof Error ? e.message : String(e)}`);
				fail(id, rpcError("internal", `${method} failed`, "See roundhouse daemon logs."));
				return;
			}
			if (send({ jsonrpc: "2.0", id, result }) === "replaced") m.unsent?.(result, session);
		});
		socket.on("data", (chunk: Buffer) => {
			if (!ended && reader.push(chunk) === "overflow") { log("closed a connection: a frame over the size limit"); fail(null, rpcError("too-large", `a frame is over ${MAX_FRAME} bytes`), true); }
		});
	});

	const listening = await new Promise<Error | null>((resolve) => {
		server.once("error", resolve);
		server.listen(endpoint, () => { server.off("error", resolve); resolve(null); });
	});
	if (listening) {
		lock.release();
		return { code: 1, error: `can't listen on ${endpoint}: ${listening.message}` };
	}
	// Clients reject a public socket permanently, so don't advertise it between bind and chmod.
	try {
		if (platform !== "win32") chmodSync(endpoint, 0o600);
		atomicWrite(paths.info, `${JSON.stringify(info, null, "\t")}\n`);
		if (platform !== "win32") chmodSync(paths.info, 0o600);
	} catch (e) {
		const closed = Promise.withResolvers<void>();
		server.close(() => closed.resolve());
		await closed.promise;
		try { rmSync(paths.info, { force: true }); } finally { lock.release(); }
		return { code: 1, error: `can't publish daemon endpoint: ${e instanceof Error ? e.message : e}` };
	}
	log(`started: pid ${info.pid}, release ${release}, protocol ${PROTOCOL.min}-${PROTOCOL.max}, ${endpoint}`);

	const { promise: stopped, resolve: done } = Promise.withResolvers<void>();
	let stopping: Promise<void> | null = null;
	const stop = (why = "stopped") => stopping ??= (async () => {
		log(`stopping: ${why}`);
		await new Promise<void>((r) => { server.close(() => r()); for (const s of sockets) s.destroy(); });
		// Only this instance's files go: by now another daemon may have taken over (it can't before the lock is released).
		if (readInfo(paths.info)?.instance === instance) rmSync(paths.info, { force: true });
		if (platform !== "win32") rmSync(endpoint, { force: true });
		lock.release();
		log("stopped");
		done();
	})();
	if (signals) for (const s of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(s, () => void stop(s));
	return { code: 0, info, stop, stopped, clients: () => sockets.size };
}
