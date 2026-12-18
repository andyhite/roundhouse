// src/daemon/server.ts and src/daemon/client.ts in this process, on a real Unix socket in a temp state home (a socket's
// own behaviour is the point): hello and negotiation, malformed and oversized input, a wrong token, an endpoint that
// isn't private, the singleton lock, redacted logs, and `roundhouse daemon status|logs` read offline. Spawned daemons
// (lazy start, concurrent first clients, a killed daemon's stale socket) are in test/integration/daemon.test.js.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect as netConnect, Server } from "node:net";
import { join } from "node:path";
import { DaemonError, connect } from "../../../src/daemon/client.ts";
import { main } from "../../../src/daemon/daemon.ts";
import { daemonPaths, readInfo } from "../../../src/daemon/paths.ts";
import { startDaemon } from "../../../src/daemon/server.ts";

const posix = process.platform !== "win32";
let cleanup = [];
afterEach(async () => { for (const f of cleanup.reverse()) await f(); cleanup = []; });

// A temp state home short enough for a socket path (/tmp, not macOS's long $TMPDIR).
function home() {
	const dir = mkdtempSync(join(posix ? "/tmp" : process.env.TEMP, "rhd-"));
	cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
	return { HOME: dir, XDG_STATE_HOME: dir, LOCALAPPDATA: dir, PATH: process.env.PATH };
}
async function daemon(env, deps = {}) {
	const d = await startDaemon({ env, release: "1.0.0", ...deps });
	expect(d.code).toBe(0);
	cleanup.push(() => d.stop());
	return d;
}
const client = (env, over = {}) => connect({ env, release: "1.0.0", timeout: 2000, ...over });
const refusal = (p) => p.then(() => null, (e) => (e instanceof DaemonError ? e.kind : e));

// Raw frames to the socket: every line it answers until it closes the connection (closed: true) or goes quiet.
async function raw(endpoint, frames, quiet = 300) {
	const s = netConnect(endpoint);
	let text = "", closed = false;
	s.on("data", (b) => { text += b; });
	const done = new Promise((r) => { s.on("close", () => { closed = true; r(); }); s.on("error", () => {}); });
	await new Promise((r) => s.once("connect", r));
	for (const f of frames) s.write(f);
	await Promise.race([done, Bun.sleep(quiet)]);
	s.destroy();
	return { lines: text.split("\n").filter(Boolean).map((l) => JSON.parse(l)), closed };
}
const helloFrame = (token, over = {}) => `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "hello", params: { token, protocol: { min: 1, max: 1 }, release: "1.0.0", role: "reader", ...over } })}\n`;

describe("the daemon and its client", () => {
	test("a reader says hello, reads daemon.status and learns the protocol, release, instance and capabilities", async () => {
		const env = home(), d = await daemon(env);
		const c = await client(env);
		expect(c.hello).toEqual({ protocol: 1, release: "1.0.0", instance: d.info.instance, pid: process.pid, role: "reader", capabilities: ["daemon.status", "daemon.stop"] });
		expect(await c.call("daemon.status")).toMatchObject({ pid: process.pid, release: "1.0.0", clients: 1, endpoint: daemonPaths(env).socket });
		expect(await refusal(c.call("nope.nothing"))).toBe("method");
		c.close();
	});

	test.skipIf(!posix)("the folder, socket and daemon.json are the user's own and private", async () => {
		const env = home(), d = await daemon(env), p = daemonPaths(env);
		for (const [f, mode] of [[p.dir, 0o700], [p.socket, 0o600], [p.info, 0o600]]) expect([f, statSync(f).mode & 0o777]).toEqual([f, mode]);
		expect(readInfo(p.info)).toEqual(d.info);
	});

	test.skipIf(!posix)("a first client during bind sees an unavailable daemon, not an unsafe socket", async () => {
		const env = home(), paths = daemonPaths(env);
		// Observe the real socket before the daemon's listen callback secures it, regardless of umask.
		let during;
		const listen = Server.prototype.listen;
		const hook = spyOn(Server.prototype, "listen").mockImplementation(function (...args) {
			if (args[0] === paths.socket) this.once("listening", () => {
				chmodSync(paths.socket, 0o755);
				during = refusal(client(env));
			});
			return listen.apply(this, args);
		});
		try {
			await daemon(env);
		} finally {
			hook.mockRestore();
		}
		expect(await during).toBe("unavailable");
		(await client(env)).close();
	});

	test("a writer on another release is refused; a reader on it, and a writer on the daemon's own, connect", async () => {
		const env = home();
		await daemon(env);
		expect(await refusal(client(env, { role: "writer", release: "2.0.0" }))).toBe("incompatible");
		expect(await refusal(client(env, { protocol: { min: 2, max: 3 } }))).toBe("incompatible");
		(await client(env, { release: "2.0.0" })).close();
		(await client(env, { role: "writer" })).close();
	});

	test("a method that writes answers a writer and refuses a reader", async () => {
		const env = home();
		const writes = [];
		await daemon(env, { methods: { "test.write": { access: "write", run: (params) => { writes.push(params); return { ok: true }; } } } });
		const reader = await client(env);
		expect(await refusal(reader.call("test.write", { n: 1 }))).toBe("refused");
		const writer = await client(env, { role: "writer" });
		expect(await writer.call("test.write", { n: 2 })).toEqual({ ok: true });
		expect(writes).toEqual([{ n: 2 }]);
		reader.close(); writer.close();
	});

	test("malformed frames are answered and the connection goes on; a request before hello, a wrong token and an oversized frame close it", async () => {
		const env = home(), d = await daemon(env);
		const ok = await raw(d.info.endpoint, ["{nope\n", '{"jsonrpc":"2.0","id":7,"method":"x","params":[]}\n', helloFrame(d.info.token), '{"jsonrpc":"2.0","id":2,"method":"daemon.status"}\n']);
		expect(ok.lines.map((l) => l.error?.data.kind ?? (l.result && "ok"))).toEqual(["parse", "invalid", "ok", "ok"]);
		expect(ok.closed).toBe(false);
		const early = await raw(d.info.endpoint, ['{"jsonrpc":"2.0","id":1,"method":"daemon.stop"}\n', helloFrame(d.info.token)]);
		expect([early.lines.map((l) => l.error.data.kind), early.closed]).toEqual([["refused"], true]);
		const wrong = await raw(d.info.endpoint, [helloFrame("cd".repeat(32)), '{"jsonrpc":"2.0","id":2,"method":"daemon.status"}\n']);
		expect([wrong.lines.map((l) => l.error.data.kind), wrong.closed]).toEqual([["unauthorized"], true]);
		const big = await raw(d.info.endpoint, [helloFrame(d.info.token), "x".repeat((1 << 20) + 10)]);
		expect([big.lines.map((l) => l.error?.data.kind ?? "ok"), big.closed]).toEqual([["ok", "too-large"], true]);
		// it still serves
		(await client(env)).close();
	});

	test("a connection that never says hello is dropped", async () => {
		const env = home(), d = await daemon(env, { helloTimeout: 50 });
		expect((await raw(d.info.endpoint, [], 2000)).closed).toBe(true);
	});

	test.skipIf(!posix)("the client refuses an endpoint that isn't private or isn't the daemon's own, sending it nothing", async () => {
		const env = home(), d = await daemon(env), p = daemonPaths(env);
		chmodSync(p.dir, 0o755);
		expect(await refusal(client(env))).toBe("unauthorized");
		chmodSync(p.dir, 0o700);
		chmodSync(p.socket, 0o666);
		expect(await refusal(client(env))).toBe("unauthorized");
		chmodSync(p.socket, 0o600);
		writeFileSync(p.info, JSON.stringify({ ...d.info, endpoint: "/tmp/elsewhere.sock" }));
		expect(await refusal(client(env))).toBe("unauthorized");
		writeFileSync(p.info, JSON.stringify(d.info));
		expect(d.clients()).toBe(0); // none of those connected
		(await client(env)).close();
	});

	test("a second daemon on the same state home exits 75 and leaves the live one's socket and token alone", async () => {
		const env = home(), d = await daemon(env), p = daemonPaths(env);
		const before = statSync(p.socket).ino;
		expect(await startDaemon({ env, release: "1.0.0" })).toEqual({ code: 75, error: "another daemon holds daemon.lock: it is running" });
		expect([statSync(p.socket).ino, readInfo(p.info)]).toEqual([before, d.info]);
		(await client(env)).close();
	});

	test("stop answers, closes the socket, removes its files and frees the lock for the next daemon", async () => {
		const env = home(), d = await daemon(env), p = daemonPaths(env);
		const c = await client(env);
		expect(await c.call("daemon.stop")).toEqual({ stopping: true });
		await d.stopped;
		expect([readInfo(p.info), posix && statSync(p.socket, { throwIfNoEntry: false })]).toEqual([null, posix ? undefined : false]);
		expect(await refusal(client(env))).toBe("unavailable");
		await daemon(env);
	});

	test("the log is redacted and holds no token; daemon logs prints its tail redacted", async () => {
		const env = home(), d = await daemon(env), p = daemonPaths(env);
		await raw(d.info.endpoint, [helloFrame("cd".repeat(32), { client: "api_key=abc123secret" })]);
		await raw(d.info.endpoint, [helloFrame(d.info.token, { role: "writer", release: "9.0.0", client: "Bearer abcdefghijklmnop" })]);
		const log = readFileSync(p.log, "utf8");
		expect(log).toContain("wrong token");
		expect(log).toContain("may only read");
		for (const secret of ["abc123secret", "abcdefghijklmnop", d.info.token, "cd".repeat(32)]) expect(log).not.toContain(secret);
		writeFileSync(p.log, `${log}planted GITHUB_TOKEN=ghp_${"x1".repeat(20)}\n`);
		const out = [];
		expect(await main({ argv: ["daemon", "logs", "--lines", "1"], env, stdout: (s) => out.push(s) })).toBe(0);
		expect(out).toEqual(["planted GITHUB_TOKEN=[redacted]"]);
	});
});

describe("roundhouse daemon status", () => {
	test("reports a running daemon from the daemon, and a stopped one offline, labelled, exit 3, creating nothing", async () => {
		const env = home(), p = daemonPaths(env);
		const out = [];
		const status = (args = []) => main({ argv: ["daemon", "status", ...args], env, stdout: (s) => out.push(s) });
		expect(await status()).toBe(3);
		expect(out.pop()).toBe("daemon: stopped (offline report: no daemon answered)\nnext: Run roundhouse daemon start.");
		expect(statSync(p.dir, { throwIfNoEntry: false })).toBeUndefined();
		const d = await daemon(env);
		expect(await status(["--json"])).toBe(0);
		expect(JSON.parse(out.pop())).toMatchObject({ state: "running", source: "daemon", pid: process.pid, instance: d.info.instance, clients: 1 });
		await d.stop();
		expect(await status(["--json"])).toBe(3);
		expect(JSON.parse(out.pop())).toMatchObject({ state: "stopped", source: "offline", problem: null });
	});

	test("usage errors exit 2", async () => {
		const err = [];
		for (const argv of [["daemon"], ["daemon", "nope"], ["daemon", "status", "--yaml"], ["daemon", "logs", "--lines", "x"], ["daemon", "stop", "now"]]) {
			expect([argv, await main({ argv, env: home(), stderr: (s) => err.push(s) })]).toEqual([argv, 2]);
		}
	});
});
