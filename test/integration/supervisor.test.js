// src/daemon/supervisor.ts with real loop processes, real loop.lock and real signals: what only processes show. The
// daemon spawns a fake bin/roundhouse that does what apps/cli/main.ts does for run (the loop as a child process of its
// own, so the pid the daemon sees is never the loop's); its fake loop (a script at <tmp>/src/loop/loop.ts, so the
// signals' command-line check takes it for a loop) records its pid, waits while the case holds its barrier (a `hold`
// file) or its delay, writes run --pause's paused file, takes the real loop.lock (src/runtime/owner-lock.ts) naming its
// --launch id, and on SIGTERM or SIGUSR1 writes stopped.json and exits 0, as the loop does. A daemon that crashes after
// recording a launch doesn't duplicate it; two clients racing to start over the real socket produce one loop; a
// SIGKILLed loop is started again, its dead lock taken over; a drain reaches the real process; controls asked before a
// launch's loop takes its lock reach that loop and never a loop started by hand; a checkout that can't launch doesn't
// hold up another. The decisions themselves are in test/src/daemon/supervisor.test.js on a fake clock.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeSupervisor } from "../../src/daemon/supervisor.ts";
import { startDaemon } from "../../src/daemon/server.ts";
import { connect } from "../../src/daemon/client.ts";
import { identify } from "../support/identity.js";

const posix = process.platform !== "win32";
const src = join(import.meta.dir, "../../src");
let cleanup = [];
afterEach(async () => { for (const f of cleanup.reverse()) await f(); cleanup = []; });

const FAKE_LOOP = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { acquireLock, releaseLock } from ${JSON.stringify(join(src, "runtime/owner-lock.ts"))};
import { projectsDir } from ${JSON.stringify(join(src, "runtime/project-state.ts"))};
const st = join(projectsDir(), JSON.parse(readFileSync(".roundhouse/state.json", "utf8")).id);
const arg = (flag) => { const i = process.argv.indexOf(flag); return i < 0 ? null : process.argv[i + 1]; };
appendFileSync(join(st, "pids"), process.pid + " " + process.argv.slice(2).join(" ") + "\\n");
const delay = existsSync(join(st, "delay")) ? Number(readFileSync(join(st, "delay"), "utf8")) : 0;
await Bun.sleep(delay);
while (arg("--launch") && existsSync(join(st, "hold"))) await Bun.sleep(20); // the case's barrier holds a launch's loop, not one started by hand
const run = Date.now();
if (process.argv.includes("--pause")) writeFileSync(join(st, "paused"), JSON.stringify({ run }));
const got = acquireLock(join(st, "loop.lock"), { info: { run, launch: arg("--launch") } });
if (!got.ok) { console.error("another loop holds loop.lock"); process.exit(1); }
for (const s of ["SIGTERM", "SIGUSR1"]) process.on(s, () => {
	writeFileSync(join(st, "stopped.json"), JSON.stringify({ at: Date.now(), how: s }));
	releaseLock(join(st, "loop.lock"), got.token);
	process.exit(0);
});
setInterval(() => {}, 1000);
`;
// What apps/cli/main.ts does for run: the loop a child of its own, SIGTERM and SIGHUP passed on, its exit code this one's.
const FAKE_WRAPPER = (loop) => `
const child = Bun.spawn([process.execPath, ${JSON.stringify(loop)}, ...process.argv.slice(2)], { stdio: ["inherit", "inherit", "inherit"] });
for (const s of ["SIGTERM", "SIGHUP"]) process.on(s, () => child.kill(s));
process.on("SIGINT", () => {});
process.exit((await child.exited) ?? 1);
`;

function world() {
	const root = realpathSync(mkdtempSync(join(posix ? "/tmp" : process.env.TEMP, "rhl-")));
	const env = { HOME: root, XDG_STATE_HOME: join(root, "state"), LOCALAPPDATA: join(root, "state"), PATH: process.env.PATH };
	mkdirSync(join(root, "tool/src/loop"), { recursive: true });
	mkdirSync(join(root, "tool/bin"), { recursive: true });
	const loopScript = join(root, "tool/src/loop/loop.ts"), wrapper = join(root, "tool/bin/roundhouse.ts");
	writeFileSync(loopScript, FAKE_LOOP);
	writeFileSync(wrapper, FAKE_WRAPPER(loopScript));
	const home = join(env.XDG_STATE_HOME, "roundhouse"), members = [];
	const projects = [];
	cleanup.push(() => {
		for (const p of projects) for (const pid of pidsOf(p)) try { process.kill(pid, "SIGKILL"); } catch {}
		rmSync(root, { recursive: true, force: true });
	});
	const project = (name, { delay = 0, hold = false } = {}) => {
		const dir = join(root, name);
		mkdirSync(dir, { recursive: true });
		const st = identify(dir, env), id = JSON.parse(readFileSync(join(dir, ".roundhouse/state.json"), "utf8")).id;
		if (delay) writeFileSync(join(st, "delay"), String(delay));
		if (hold) writeFileSync(join(st, "hold"), "");
		members.push({ id, name, slots: null, host: "tern", added: "2026-12-18T00:00:00Z" });
		writeFileSync(join(home, "registry.json"), JSON.stringify({ version: 1, revision: members.length, projects: members, intents: {}, imports: [] }));
		const p = { id, dir, st, release: () => rmSync(join(st, "hold"), { force: true }) };
		projects.push(p);
		return p;
	};
	const sup = () => { const s = makeSupervisor({ env, roundhouse: [process.execPath, wrapper], hostReady: () => null }); cleanup.push(() => s.close()); return s; };
	const loops = () => JSON.parse(readFileSync(join(home, "loops.json"), "utf8")).loops;
	return { env, home, loopScript, wrapper, project, sup, loops };
}
const pidsOf = (p) => (existsSync(join(p.st, "pids")) ? readFileSync(join(p.st, "pids"), "utf8").trim().split("\n").filter(Boolean).map((l) => Number(l.split(" ")[0])) : []);
const holder = (p) => { try { return JSON.parse(readFileSync(join(p.st, "loop.lock/owner.json"), "utf8")).pid; } catch { return null; } };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(what, ok, ms = 8000) {
	for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(50)) if (await ok()) return;
	throw new Error(`timed out waiting for ${what}`);
}

test.skipIf(!posix)("a daemon that crashes after recording a launch doesn't duplicate it; a SIGKILLed loop is started again over its dead lock", async () => {
	const w = world(), a = w.project("alpha", { delay: 1500 }), s1 = w.sup();
	await s1.act("start", { id: a.id, client: "tern" });
	await s1.reconcile(a.id);
	await until("the first loop to start", () => pidsOf(a).length === 1);
	s1.close(); // crashed: its loop is still coming up, without the lock
	const s2 = w.sup();
	await s2.start();
	expect(holder(a)).toBeNull();
	await until("the first loop's lock", () => holder(a) !== null);
	await s2.reconcile(a.id);
	await Bun.sleep(1000);
	await s2.reconcile(a.id);
	expect(pidsOf(a)).toHaveLength(1);
	expect((await s2.list()).loops[0].observed).toMatchObject({ act: "running", pid: pidsOf(a)[0] });

	const first = pidsOf(a)[0];
	process.kill(first, "SIGKILL");
	await until("the killed loop to go", () => !alive(first));
	await s2.reconcile(a.id); // the backstop round's, sooner
	await until("a second loop holding the lock", () => pidsOf(a).length === 2 && holder(a) === pidsOf(a)[1]);
	expect(alive(pidsOf(a)[1])).toBe(true);
	await Bun.sleep(1500); // the closed first daemon saw its child die too: it must not have launched one
	expect(pidsOf(a)).toHaveLength(2);
}, 20_000);

test.skipIf(!posix)("two clients racing to start over the socket produce one loop; a drain's SIGTERM reaches it and it stays stopped", async () => {
	const w = world(), a = w.project("alpha"), s = w.sup();
	const d = await startDaemon({ env: w.env, release: "1.0.0", methods: s.methods, refuseStop: s.refuseStop });
	expect(d.code).toBe(0);
	cleanup.push(() => d.stop());
	const [c1, c2] = await Promise.all([1, 2].map(() => connect({ env: w.env, release: "1.0.0", role: "writer", client: "tern", timeout: 5000 })));
	const answers = await Promise.all([c1.call("loops.start", { id: a.id }), c2.call("loops.start", { id: a.id })]);
	expect(answers.map((r) => r.did).sort()).toEqual(["already", "started"]);
	await until("the loop's lock", () => holder(a) !== null);
	await Bun.sleep(500);
	expect(pidsOf(a)).toHaveLength(1);
	expect(await c1.call("daemon.stop").catch((e) => e.kind)).toBe("refused");

	const pid = pidsOf(a)[0];
	expect((await c2.call("loops.drain", { id: a.id })).did).toBe("draining");
	await until("the drained loop to exit", () => !alive(pid));
	await until("its exit reconciled", async () => (await c1.call("loops.list")).loops[0].observed.act === "stopped");
	await Bun.sleep(1500);
	expect(pidsOf(a)).toHaveLength(1);
	expect(JSON.parse(readFileSync(join(a.st, "stopped.json"), "utf8")).how).toBe("SIGTERM");
	expect(await c1.call("daemon.stop")).toEqual({ stopping: true });
	c1.close(); c2.close();
}, 20_000);

test.skipIf(!posix)("a checkout that can't launch fails alone: the other starts and holds its lock", async () => {
	const w = world(), a = w.project("alpha"), b = w.project("beta"), s = w.sup();
	rmSync(a.dir, { recursive: true, force: true }); // its record names a checkout that's gone
	const [x, y] = await Promise.allSettled([s.act("start", { id: a.id, client: "tern" }), s.act("start", { id: b.id, client: "tern" })]);
	expect(x.status === "rejected" && x.reason.error.data.kind).toBe("refused");
	expect(y.status === "fulfilled" && y.value.did).toBe("started");
	await Promise.all([s.reconcile(a.id), s.reconcile(b.id)]);
	await until("beta's lock", () => holder(b) !== null);
	expect(pidsOf(a)).toHaveLength(0);
	expect(pidsOf(b)).toHaveLength(1);
}, 20_000);

// name's loop started by s and held at its barrier: up, as the wrapper's child with a pid of its own, without the lock
const held = async (w, s, name, start = {}) => {
	const p = w.project(name, { hold: true });
	await s.act("start", { id: p.id, client: "tern", ...start });
	await s.reconcile(p.id);
	await until(`${name}'s loop at its barrier`, () => pidsOf(p).length === 1);
	const wrapper = w.loops()[p.id].launch.pid, loop = pidsOf(p)[0];
	expect(loop).not.toBe(wrapper);
	expect(alive(wrapper)).toBe(true);
	return { p, loop };
};
const stoppedHow = (p) => { try { return JSON.parse(readFileSync(join(p.st, "stopped.json"), "utf8")).how; } catch { return null; } };
const ownerOf = (p) => JSON.parse(readFileSync(join(p.st, "loop.lock/owner.json"), "utf8"));

test.skipIf(!posix)("controls asked before a launch's loop takes its lock reach that loop, the wrapper's child: drain, detach, pause and resume", async () => {
	const w = world(), s = w.sup();
	const drain = await held(w, s, "alpha"), detach = await held(w, s, "beta"), resume = await held(w, s, "gamma", { paused: true }), pause = await held(w, s, "delta");
	expect((await s.act("drain", { id: drain.p.id, client: "tern" })).desired.effects).toMatchObject([{ kind: "drain", token: null }]);
	await s.act("detach", { id: detach.p.id, client: "tern" });
	await s.act("resume", { id: resume.p.id, client: "tern" });
	await s.act("pause", { id: pause.p.id, client: "tern" });
	for (const x of [drain, detach, resume, pause]) x.p.release();
	for (const x of [drain, detach, resume, pause]) {
		await until(`${x.p.id}'s loop holding its lock`, () => holder(x.p) === x.loop);
		expect(ownerOf(x.p).launch).toBe(w.loops()[x.p.id].launch.id);
		await s.reconcile(x.p.id);
		expect(w.loops()[x.p.id].effects).toEqual([]);
	}
	await until("the drained and detached loops to exit", () => !alive(drain.loop) && !alive(detach.loop));
	expect([stoppedHow(drain.p), stoppedHow(detach.p)]).toEqual(["SIGTERM", "SIGUSR1"]);
	expect(existsSync(join(resume.p.st, "paused"))).toBe(false); // its own run --pause, written before its lock, undone
	expect(JSON.parse(readFileSync(join(pause.p.st, "paused"), "utf8")).run).toBe(ownerOf(pause.p).run);
	expect([alive(resume.loop), alive(pause.loop)]).toEqual([true, true]);
}, 30_000);

test.skipIf(!posix)("a launch whose pid the daemon died before saving: a loop started by hand after it is never signalled; the launch's own loop is", async () => {
	const w = world(), s1 = w.sup();
	const { p: a, loop } = await held(w, s1, "alpha");
	s1.close();
	const file = JSON.parse(readFileSync(join(w.home, "loops.json"), "utf8"));
	Object.assign(file.loops[a.id].launch, { at: Date.now(), pid: null });
	writeFileSync(join(w.home, "loops.json"), JSON.stringify(file));
	const s2 = w.sup();
	expect((await s2.act("detach", { id: a.id, client: "tern" })).desired.effects).toMatchObject([{ kind: "detach", token: null }]);
	const hand = Bun.spawn([process.execPath, w.loopScript, "run", "--session", "alpha"], { cwd: a.dir, env: w.env, stdio: ["ignore", "ignore", "ignore"] });
	await until("the hand-started loop holding the lock", () => holder(a) === hand.pid);
	await s2.reconcile(a.id);
	await Bun.sleep(300);
	expect([alive(hand.pid), stoppedHow(a)]).toEqual([true, null]);
	expect(w.loops()[a.id].effects).toMatchObject([{ kind: "detach", token: null }]);
	hand.kill("SIGKILL");
	await hand.exited;
	a.release();
	await until("the launch's loop taking the dead lock over", () => holder(a) === loop);
	await s2.reconcile(a.id);
	await until("the launch's loop to exit", () => !alive(loop));
	expect(stoppedHow(a)).toBe("SIGUSR1");
	expect(w.loops()[a.id].effects).toEqual([]);
}, 30_000);
