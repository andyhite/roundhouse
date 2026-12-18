// `roundhouse daemon` as real processes, in a temp state home: what only processes show. Concurrent first clients
// end on one daemon; a daemon killed with SIGKILL leaves its socket and daemon.json, which status reports offline and
// the next start replaces; a second `daemon run` beside a live one exits 75 and displaces nothing; stop ends the
// process. The decisions (frames, hello, refusals) are in test/src/daemon/.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { daemonPaths, readInfo } from "../../src/daemon/paths.ts";
import { exitOf, within } from "../support/loop-fixture.js";

const posix = process.platform !== "win32";
const bin = join(import.meta.dir, "../../bin/roundhouse");
const dir = mkdtempSync(join(posix ? "/tmp" : process.env.TEMP, "rhd-"));
const env = { ...(posix ? { PATH: process.env.PATH } : process.env), HOME: dir, XDG_STATE_HOME: dir, LOCALAPPDATA: dir }; // Windows' lock needs powershell's own variables
const paths = daemonPaths(env);
afterAll(async () => {
	const pid = readInfo(paths.info)?.pid;
	if (pid) try { process.kill(pid, "SIGKILL"); } catch {}
	rmSync(dir, { recursive: true, force: true });
});

async function rh(...args) {
	const p = Bun.spawn([process.execPath, bin, ...args], { env, stdout: "pipe", stderr: "pipe" });
	const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), within(exitOf(p), 20_000, args.join(" "))]);
	return { code, out: out.trim(), err: err.trim() };
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test.skipIf(!posix)("concurrent first clients elect one daemon; a killed one's socket is reported and replaced; a live one isn't displaced; stop ends it", async () => {
	const starts = await Promise.all(Array.from({ length: 6 }, () => rh("daemon", "start")));
	expect(starts.map((r) => r.code)).toEqual([0, 0, 0, 0, 0, 0]);
	const pids = new Set(starts.map((r) => r.out.match(/pid (\d+)/)?.[1]));
	expect(pids.size).toBe(1);
	const first = Number([...pids][0]);
	expect(readInfo(paths.info).pid).toBe(first);

	// a second daemon beside the live one: exit 75, same socket, same token, the first still answers
	const ino = statSync(paths.socket).ino, token = readInfo(paths.info).token;
	const second = await rh("daemon", "run");
	expect([second.code, second.err]).toEqual([75, "roundhouse daemon: another daemon holds daemon.lock: it is running"]);
	expect([statSync(paths.socket).ino, readInfo(paths.info).token]).toEqual([ino, token]);
	expect((await rh("daemon", "status")).code).toBe(0);

	// SIGKILL: no cleanup, so the socket and daemon.json stay behind
	process.kill(first, "SIGKILL");
	for (let i = 0; alive(first) && i < 100; i++) await Bun.sleep(50);
	const stale = await rh("daemon", "status", "--json");
	expect(stale.code).toBe(3);
	expect(JSON.parse(stale.out)).toMatchObject({ state: "stopped", source: "offline", pid: first, problem: `left by a daemon that didn't stop cleanly: daemon.json from pid ${first}, socket ${paths.socket} (the next start replaces them)` });
	const again = await rh("daemon", "start");
	expect(again.code).toBe(0);
	const next = readInfo(paths.info).pid;
	expect(next).not.toBe(first);
	expect(again.out).toBe(`daemon: started: pid ${next}, release ${readInfo(paths.info).release}, protocol 1`);
	expect((await rh("daemon", "start")).out).toStartWith("daemon: already running");

	expect(await rh("daemon", "stop")).toEqual({ code: 0, out: `daemon: stopped pid ${next}`, err: "" });
	for (let i = 0; alive(next) && i < 100; i++) await Bun.sleep(50);
	expect(alive(next)).toBe(false);
	expect(await rh("daemon", "stop")).toEqual({ code: 0, out: "daemon: not running", err: "" });
}, 60_000);

test.skipIf(posix)("Windows: the daemon serves a named pipe of a random name; concurrent starts share it; a second daemon exits 75; stop ends it (Windows only, skipped elsewhere)", async () => {
	const starts = await Promise.all(Array.from({ length: 3 }, () => rh("daemon", "start")));
	expect(starts.map((r) => r.code)).toEqual([0, 0, 0]);
	const info = readInfo(paths.info);
	expect(info.endpoint).toMatch(/^\\\\\.\\pipe\\roundhouse-[0-9a-f-]{36}$/);
	expect(new Set(starts.map((r) => r.out.match(/pid (\d+)/)?.[1]))).toEqual(new Set([String(info.pid)]));
	expect((await rh("daemon", "run")).code).toBe(75);
	expect((await rh("daemon", "status")).code).toBe(0);
	expect(await rh("daemon", "stop")).toEqual({ code: 0, out: `daemon: stopped pid ${info.pid}`, err: "" });
	expect((await rh("daemon", "status")).code).toBe(3);
}, 60_000);
