// src/daemon/supervisor.ts in this process, on a fake clock and fake loops: every state transition of
// docs/standalone/README.md#state-and-supervision (a client closing, pause and resume, drain, stop now, a loop restart, a
// daemon restart and stop, a crash and stale data) plus the Runs-only mode, host choice, op ids and revisions, and one
// checkout's failure beside another's progress. A loop here is a pid the fake spawn hands out (bin/roundhouse's, the
// wrapper), its loop a child with a pid of its own, and a loop.lock the case writes as that loop would, naming the
// launch id it was given; nothing starts a process. The same cases with real loops and locks are in
// test/integration/supervisor.test.js.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { LAUNCH_GRACE, OPS_KEEP, makeSupervisor } from "../../../src/daemon/supervisor.ts";
import { MIN_TERN } from "../../../src/runtime/platform.ts";
import { makeViews } from "../../../src/views/service.ts";
import { startDaemon } from "../../../src/daemon/server.ts";
import { connect } from "../../../src/daemon/client.ts";
import { identify } from "../../support/identity.js";
import { removeProject, setProject } from "../../../src/projects/registry.ts";

let cleanup = [];
afterEach(async () => { for (const f of cleanup.reverse()) await f(); cleanup = []; });

// A temp state home (under /tmp: a daemon's socket must stay short), registered checkouts, a fake clock and fake loops.
function world() {
	const root = realpathSync(mkdtempSync(join(process.platform === "win32" ? process.env.TEMP : "/tmp", "rhs-")));
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	const env = { HOME: root, XDG_STATE_HOME: join(root, "state"), LOCALAPPDATA: join(root, "state"), PATH: process.env.PATH };
	const home = join(env.XDG_STATE_HOME, "roundhouse");
	const members = [];
	const project = (name, { slots = null, host = "tern", identity = true } = {}) => {
		const dir = join(root, name);
		mkdirSync(dir, { recursive: true });
		const st = identity ? identify(dir, env) : null;
		const id = st ? JSON.parse(readFileSync(join(dir, ".roundhouse/state.json"), "utf8")).id : crypto.randomUUID();
		members.push({ id, name, slots, host, added: "2026-12-18T00:00:00Z" });
		mkdirSync(home, { recursive: true });
		writeFileSync(join(home, "registry.json"), JSON.stringify({ version: 1, revision: members.length, projects: members, intents: {}, imports: [] }));
		return { id, dir, st: st ?? join(home, "projects", id) };
	};
	let t = 1_000_000, nextPid = 70_001;
	const CHILD = 500_000; // a launch's loop is its wrapper's child: pid + CHILD, never the pid the daemon saw
	const timers = [], live = new Set(), launches = [], signals = [], logs = [];
	const hung = new Set(); // ids whose signal never answers
	const deps = {
		env, now: () => t,
		timer: (ms, fn) => { const x = { at: t + ms, fn, dead: false }; timers.push(x); return () => { x.dead = true; }; },
		alive: (pid) => live.has(pid),
		flock: async () => ({ code: 0, fd: -1, release() {} }),
		roundhouse: ["roundhouse"],
		log: (l) => logs.push(l),
		hostReady: () => null, // every host can run here unless a case says otherwise
		spawn: (argv, { cwd, stderr }) => {
			const pid = nextPid++, { promise, resolve } = Promise.withResolvers();
			writeFileSync(stderr, "");
			live.add(pid);
			launches.push({ pid, argv, cwd, launch: argv[argv.indexOf("--launch") + 1], exit: (code, said = "") => { if (said) writeFileSync(stderr, said); live.delete(pid); resolve(code); } });
			return { pid, exited: promise };
		},
		signal: async (st, owner, name) => {
			signals.push({ pid: owner.pid, name, wanted: loops()[st.split(/[\\/]/).at(-1)]?.run });
			if (hung.has(st.split(/[\\/]/).at(-1))) await new Promise(() => {});
			return true;
		},
	};
	const loops = () => { try { return JSON.parse(readFileSync(join(home, "loops.json"), "utf8")).loops; } catch { return {}; } };
	const sup = (over = {}) => { const s = makeSupervisor({ ...deps, ...over }); cleanup.push(() => s.close()); return s; };
	// What a loop does: take its lock (owner.json naming its pid, run, its host when given and the launch id it was given),
	// and exit (stopped.json first for a stop). takeLock(p, a launch's pid) is that launch's loop, its own pid the wrapper's
	// + CHILD, which it returns; any other pid is a loop started by hand, naming no launch.
	const takeLock = (p, pid, host) => {
		const l = launches.find((x) => x.pid === pid), loop = l ? pid + CHILD : pid;
		live.add(loop);
		mkdirSync(join(p.st, "loop.lock"), { recursive: true });
		writeFileSync(join(p.st, "loop.lock/owner.json"), JSON.stringify({ pid: loop, protocol: 2, token: `t${pid}`, run: pid * 10, ...(l ? { launch: l.launch } : {}), ...(host ? { host } : {}) }));
		return loop;
	};
	const exitLoop = (p, pid, code, { stopped = false, said = "" } = {}) => {
		rmSync(join(p.st, "loop.lock"), { recursive: true, force: true });
		if (stopped) writeFileSync(join(p.st, "stopped.json"), JSON.stringify({ at: t, how: "drain" }));
		live.delete(pid + CHILD); // the loop, then its wrapper
		const l = launches.find((x) => x.pid === pid);
		if (l) l.exit(code, said); else live.delete(pid);
	};
	const advance = async (s, ms, ...ids) => {
		t += ms;
		for (const x of timers.filter((x) => !x.dead && x.at <= t)) { x.dead = true; x.fn(); }
		for (const id of ids) await s.reconcile(id);
	};
	const client = (name = "tern") => ({ client: name });
	return { root, env, home, project, deps, sup, live, launches, signals, logs, hung, loops, takeLock, exitLoop, advance, client, CHILD, now: () => t, setNow: (v) => { t = v; } };
}
const kind = (p) => p.then(() => null, (e) => e.error?.data?.kind ?? e.message);
const argsOf = (l) => l.argv.slice(1);

describe("starting and adopting", () => {
	test("a start launches one loop in the checkout with its session and slots; the loop taking its lock makes it running", async () => {
		const w = world(), a = w.project("alpha", { slots: 3 }), s = w.sup();
		const r = await s.act("start", { id: a.id, ...w.client() });
		expect(r).toMatchObject({ id: a.id, did: "started", revision: 1, desired: { run: true, mode: "continuous", host: "tern", slots: 3, session: "alpha", paused: false } });
		await s.reconcile(a.id);
		expect(w.launches.map((l) => [argsOf(l), l.cwd])).toEqual([[["run", "--session", "alpha", "--checkout", a.id, "--launch", w.launches[0].launch, "--slots", "3"], a.dir]]);
		// published before the spawn, the pid after
		expect(w.loops()[a.id].launch).toEqual({ at: w.now(), pid: w.launches[0].pid, id: w.launches[0].launch });
		expect(w.launches[0].launch).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
		expect((await s.list()).loops[0].observed).toMatchObject({ act: "starting", stale: false });
		const loop = w.takeLock(a, w.launches[0].pid);
		await w.advance(s, 1000, a.id);
		expect((await s.list()).loops[0].observed).toMatchObject({ act: "running", alive: true, pid: loop });
		expect(w.loops()[a.id].launch).toBeNull();
		await w.advance(s, 60_000, a.id);
		expect(w.launches).toHaveLength(1);
	});

	test("two starts at once make one owner: one launch, the second answered already", async () => {
		const w = world(), a = w.project("alpha"), s = w.sup();
		const [x, y] = await Promise.all([s.act("start", { id: a.id, ...w.client() }), s.act("start", { id: a.id, ...w.client() })]);
		await s.reconcile(a.id);
		expect([x.did, y.did]).toEqual(["started", "already"]);
		expect(w.launches).toHaveLength(1);
	});

	test("the Tern host's start checks the Tern floor: no tern or one older than MIN_TERN is refused with nothing started; a current one, or one naming no version, starts; headless never asks tern", async () => {
		// a fresh world per answer; said: what `tern --version` answers, null: no tern on PATH
		const start = async (said, project = "tern") => {
			const w = world(), a = w.project("alpha", { host: project }), bin = join(w.root, "bin"), asked = [];
			mkdirSync(bin);
			if (said) writeFileSync(join(bin, "tern"), "#!/bin/sh\n", { mode: 0o755 });
			const s = w.sup({ hostReady: undefined, platform: "darwin", env: { ...w.env, PATH: bin }, run: async (cmd) => { asked.push(cmd); return said; } });
			const r = await s.act("start", { id: a.id, ...w.client() }).then((x) => x.did, (e) => e.error.message);
			return { r, asked, launches: w.launches.length, tern: join(bin, "tern") };
		};
		const old = await start({ code: 0, out: "tern 0.9.54 (201d3ca)", err: "" });
		expect(old).toMatchObject({ launches: 0, asked: [["tern", "--version"]] });
		expect(old.r).toContain(`tern 0.9.54 at ${old.tern} is older than ${MIN_TERN}`);
		const none = await start(null);
		expect(none).toMatchObject({ launches: 0, asked: [] });
		expect(none.r).toContain("tern isn't on the daemon's PATH");
		for (const out of [`tern ${MIN_TERN} (201d3ca)`, "tern 0.10.0 (201d3ca)"]) expect((await start({ code: 0, out, err: "" })).r).toBe("started");
		expect((await start({ code: 1, out: "", err: "tern: unknown flag" })).r).toBe("started");
		expect(await start({ code: 0, out: "tern 0.9.54 (201d3ca)", err: "" }, "headless")).toMatchObject({ r: "started", asked: [] });
	});

	test("a loop already holding the lock (started by hand) is adopted, never started twice", async () => {
		const w = world(), a = w.project("alpha"), s = w.sup();
		w.live.add(555); w.takeLock(a, 555);
		expect((await s.act("start", { id: a.id, ...w.client() })).did).toBe("adopted");
		await s.reconcile(a.id);
		await w.advance(s, 30_000, a.id);
		expect(w.launches).toHaveLength(0);
		expect(w.loops()[a.id].since).toBe(w.now() - 30_000); // adopted: a stop from now on is a stop, not a crash
	});

	test("an unregistered project or one with no usable state is refused, and nothing is written", async () => {
		const w = world(), s = w.sup(), a = w.project("alpha", { identity: false });
		expect(await kind(s.act("start", { id: crypto.randomUUID(), ...w.client() }))).toBe("refused");
		expect(await kind(s.act("start", { id: a.id, ...w.client() }))).toBe("refused");
		expect(w.loops()).toEqual({});
	});

	test("another state root's daemon can't start a checkout this root owns: its identity has no state there", async () => {
		const w = world(), a = w.project("alpha"), s = w.sup();
		await s.act("start", { id: a.id, ...w.client() });
		await s.reconcile(a.id);
		const other = join(w.root, "other-state"), home2 = join(other, "roundhouse");
		mkdirSync(home2, { recursive: true });
		writeFileSync(join(home2, "registry.json"), JSON.stringify({ version: 1, revision: 1, projects: [{ id: a.id, name: "alpha", slots: null, host: "tern", added: "x" }], intents: {}, imports: [] }));
		const s2 = w.sup({ env: { ...w.env, XDG_STATE_HOME: other, LOCALAPPDATA: other } });
		expect(await kind(s2.act("start", { id: a.id, ...w.client() }))).toBe("refused");
		expect(w.launches).toHaveLength(1);
	});
});

describe("hosts: chosen once, never switched silently", () => {
	test("explicit host, then the member's preference, then the client's interface: a CLI client with no preference gets headless", async () => {
		const w = world(), a = w.project("alpha", { host: null }), b = w.project("beta", { host: "tern" }), c = w.project("gamma", { host: null }), s = w.sup();
		expect((await s.act("start", { id: a.id, client: "cli" })).desired.host).toBe("headless");
		expect((await s.act("start", { id: b.id, client: "cli" })).desired.host).toBe("tern");
		expect((await s.act("start", { id: c.id, client: "tern" })).desired.host).toBe("tern");
		expect(w.loops()[a.id].host).toBe("headless");
	});

	test("a headless start launches `run --host headless` with no session, and keeps that host across a relaunch", async () => {
		const w = world(), a = w.project("alpha", { host: "headless", slots: 3 }), s = w.sup();
		await s.act("start", { id: a.id, ...w.client() });
		await s.reconcile(a.id);
		expect(w.launches.map((l) => argsOf(l))).toEqual([["run", "--host", "headless", "--checkout", a.id, "--launch", w.launches[0].launch, "--slots", "3"]]);
		w.takeLock(a, w.launches[0].pid, "headless");
		await w.advance(s, 1000, a.id);
		expect((await s.list()).loops[0].desired.host).toBe("headless");
	});

	test("a running loop's host is its lock's: headless there is adopted by a headless start and refused to a tern one; no host recorded is tern", async () => {
		const w = world(), a = w.project("alpha", { host: null }), b = w.project("beta", { host: null }), s = w.sup();
		w.live.add(701); w.takeLock(a, 701, "headless");
		const e = await s.act("start", { id: a.id, host: "tern", ...w.client() }).catch((x) => x.error);
		expect(e.message).toContain("loop 701 already runs");
		expect(e.message).toContain("on host headless");
		expect((await s.act("start", { id: a.id, host: "headless", ...w.client() })).did).toBe("adopted");
		w.live.add(702); w.takeLock(b, 702);
		expect((await kind(s.act("start", { id: b.id, host: "headless", ...w.client() })))).toBe("refused");
	});

	test("a start on another host than the wanted or running loop's is refused, naming the owner", async () => {
		const w = world(), a = w.project("alpha"), b = w.project("beta", { host: null }), s = w.sup();
		await s.act("start", { id: a.id, ...w.client() });
		const e = await s.act("start", { id: a.id, host: "headless", ...w.client() }).catch((x) => x.error);
		expect(e.data).toMatchObject({ kind: "refused" });
		expect(e.message).toContain("wanted on host tern");
		w.live.add(777); w.takeLock(b, 777);
		const f = await s.act("start", { id: b.id, client: "cli" }).catch((x) => x.error);
		expect(f.message).toContain("loop 777 already runs");
		expect(w.loops()[a.id]).toMatchObject({ host: "tern", run: true, revision: 1 });
	});
});

describe("pause and resume", () => {
	test("pause writes the running loop's paused file and persists; a restart relaunches it paused; resume clears it", async () => {
		const w = world(), a = w.project("alpha"), s = w.sup();
		await s.act("start", { id: a.id, ...w.client() });
		await s.reconcile(a.id);
		const first = w.launches[0].pid;
		w.takeLock(a, first);
		await s.reconcile(a.id);
		expect((await s.act("pause", { id: a.id, ...w.client() })).did).toBe("paused");
		expect(JSON.parse(readFileSync(join(a.st, "paused"), "utf8"))).toEqual({ run: first * 10 });
		expect((await s.act("pause", { id: a.id, ...w.client() })).did).toBe("already");
		await s.act("restart", { id: a.id, ...w.client() });
		w.exitLoop(a, first, 0, { stopped: true });
		await s.reconcile(a.id);
		await s.reconcile(a.id);
		expect(argsOf(w.launches[1])).toEqual(["run", "--session", "alpha", "--checkout", a.id, "--launch", w.launches[1].launch, "--slots", "2", "--pause"]);
		w.takeLock(a, w.launches[1].pid);
		await s.reconcile(a.id);
		expect((await s.act("resume", { id: a.id, ...w.client() })).did).toBe("resumed");
		expect(existsSync(join(a.st, "paused"))).toBe(false);
		expect(w.loops()[a.id]).toMatchObject({ paused: false, run: true });
	});

	test("an adopted loop that isn't paused is paused when the daemon wants it paused", async () => {
		const w = world(), a = w.project("alpha"), s = w.sup();
		await s.act("start", { id: a.id, paused: true, ...w.client() });
		w.live.add(901); w.takeLock(a, 901);
		await s.reconcile(a.id);
		expect(JSON.parse(readFileSync(join(a.st, "paused"), "utf8"))).toEqual({ run: 9010 });
	});

	test("a Runs-only loop runs run --runs, has no scheduling to pause, and exiting 0 once no Run is left stops it", async () => {
		const w = world(), a = w.project("alpha"), s = w.sup();
		expect(await kind(s.act("start", { id: a.id, mode: "runs", paused: true, ...w.client() }))).toBe("refused");
		await s.act("start", { id: a.id, mode: "runs", ...w.client() });
		await s.reconcile(a.id);
		expect(argsOf(w.launches[0])).toEqual(["run", "--session", "alpha", "--checkout", a.id, "--launch", w.launches[0].launch, "--runs"]);
		expect(await kind(s.act("pause", { id: a.id, ...w.client() }))).toBe("refused");
		expect(await kind(s.act("start", { id: a.id, ...w.client() }))).toBe("refused"); // a continuous start of a Runs-only loop
		w.takeLock(a, w.launches[0].pid);
		await w.advance(s, 70_000, a.id);
		w.exitLoop(a, w.launches[0].pid, 0);
		await s.reconcile(a.id);
		await w.advance(s, 120_000, a.id);
		expect(w.launches).toHaveLength(1);
		expect(w.loops()[a.id]).toMatchObject({ run: false, stop: "stopped" });
	});
});

describe("drain, stop now and restart", () => {
	test("drain saves stopped intent before its SIGTERM; the loop drains and is not started again", async () => {
		const w = world(), a = w.project("alpha"), s = w.sup();
		await s.act("start", { id: a.id, ...w.client() });
		await s.reconcile(a.id);
		const pid = w.launches[0].pid;
		w.takeLock(a, pid);
		await s.reconcile(a.id);
		expect((await s.act("drain", { id: a.id, ...w.client() })).did).toBe("draining");
		expect(w.signals).toEqual([{ pid: pid + w.CHILD, name: "SIGTERM", wanted: false }]);
		await s.reconcile(a.id);
		expect((await s.list()).loops[0].observed.act).toBe("draining");
		expect(await kind(s.act("start", { id: a.id, ...w.client() }))).toBe("refused"); // while it drains
		w.exitLoop(a, pid, 0, { stopped: true });
		await s.reconcile(a.id);
		await w.advance(s, 120_000, a.id);
		expect(w.launches).toHaveLength(1);
		expect(w.loops()[a.id]).toMatchObject({ run: false, stop: "drain" });
		expect((await s.act("drain", { id: a.id, ...w.client() })).did).toBe("already");
	});

	test("stop now sends SIGUSR1 after the intent; a drain asked while the launch hasn't taken the lock is sent once it has", async () => {
		const w = world(), a = w.project("alpha"), b = w.project("beta"), s = w.sup();
		await s.act("start", { id: a.id, ...w.client() });
		await s.reconcile(a.id);
		w.takeLock(a, w.launches[0].pid);
		await s.reconcile(a.id);
		expect((await s.act("detach", { id: a.id, ...w.client() })).did).toBe("detached");
		expect(w.signals.at(-1)).toEqual({ pid: w.launches[0].pid + w.CHILD, name: "SIGUSR1", wanted: false });
		await s.act("start", { id: b.id, ...w.client() });
		await s.reconcile(b.id);
		await s.act("drain", { id: b.id, ...w.client() }); // its loop hasn't the lock yet
		expect(w.loops()[b.id]).toMatchObject({ run: false, effects: [{ kind: "drain", token: null, launch: { pid: w.launches[1].pid, id: w.launches[1].launch } }] });
		const loop = w.takeLock(b, w.launches[1].pid);
		await s.reconcile(b.id);
		expect(loop).not.toBe(w.launches[1].pid); // the loop is the wrapper's child: the signal goes to it, by its launch id
		expect(w.signals.at(-1)).toEqual({ pid: loop, name: "SIGTERM", wanted: false });
		expect(w.loops()[b.id].effects).toEqual([]);
	});

	test("restart detaches the loop, waits for it to go, then starts at once with the same host, mode and pause", async () => {
		const w = world(), a = w.project("alpha"), s = w.sup();
		await s.act("start", { id: a.id, ...w.client() });
		await s.reconcile(a.id);
		const old = w.launches[0].pid;
		w.takeLock(a, old);
		await s.reconcile(a.id);
		expect((await s.act("restart", { id: a.id, ...w.client() })).did).toBe("restarting");
		expect(w.signals.at(-1)).toMatchObject({ pid: old + w.CHILD, name: "SIGUSR1", wanted: true });
		await w.advance(s, 5000, a.id);
		expect((await s.list()).loops[0].observed.act).toBe("restarting");
		expect(w.launches).toHaveLength(1);
		w.exitLoop(a, old, 0, { stopped: true }); // a detach writes stopped.json: not a stop here
		await s.reconcile(a.id);
		await s.reconcile(a.id);
		expect(w.launches).toHaveLength(2);
		expect(w.loops()[a.id]).toMatchObject({ run: true, host: "tern", mode: "continuous", restart: null });
	});

	test("restart and pause of a loop the daemon doesn't keep running are refused", async () => {
		const w = world(), a = w.project("alpha"), s = w.sup();
		for (const k of ["restart", "pause", "resume"]) expect(await kind(s.act(k, { id: a.id, ...w.client() }))).toBe("refused");
		expect((await s.act("drain", { id: a.id, ...w.client() })).did).toBe("already");
	});
});

describe("interrupted and undelivered actions", () => {
	// alpha's loop launched by s and holding its lock; its pid
	const running = async (w, s, p) => {
		await s.act("start", { id: p.id, ...w.client() });
		await s.reconcile(p.id);
		const pid = w.launches.at(-1).pid;
		w.takeLock(p, pid);
		await s.reconcile(p.id);
		return pid;
	};
	const never = () => new Promise(() => {}); // the daemon dies here

	test("a crash between saving a drain, detach or restart and its signal: the next daemon sends it to that owner", async () => {
		for (const k of ["drain", "detach", "restart"]) {
			const w = world(), a = w.project("alpha"), s1 = w.sup({ signal: never });
			const pid = await running(w, s1, a);
			void s1.act(k, { id: a.id, op: "x", revision: 1, ...w.client() });
			await Bun.sleep(0);
			s1.close();
			expect(w.loops()[a.id].effects).toEqual([{ kind: k, token: `t${pid}`, launch: null }]);
			expect(w.signals).toEqual([]);
			const s2 = w.sup();
			await s2.start();
			expect(w.signals).toEqual([{ pid: pid + w.CHILD, name: k === "drain" ? "SIGTERM" : "SIGUSR1", wanted: k === "restart" }]);
			expect(w.loops()[a.id].effects).toEqual([]);
			// a client retrying its op gets the known answer and nothing is sent twice
			expect(await s2.act(k, { id: a.id, op: "x", revision: 1, ...w.client() })).toMatchObject({ did: { drain: "draining", detach: "detached", restart: "restarting" }[k] });
			expect(w.signals).toHaveLength(1);
			if (k === "restart") { // not stuck restarting: the old loop goes, a new one starts
				w.exitLoop(a, pid, 0, { stopped: true });
				await s2.reconcile(a.id);
				await s2.reconcile(a.id);
				expect(w.launches).toHaveLength(2);
			}
		}
	});

	test("a crash after the signal, before it was acknowledged: sent again to the same owner, which takes a second drain as the first", async () => {
		const w = world(), a = w.project("alpha");
		let stall = false;
		const s1 = w.sup({ signal: async (...x) => { stall = true; return w.deps.signal(...x); }, flock: async () => (stall ? never() : { code: 0, fd: -1, release() {} }) });
		const pid = await running(w, s1, a);
		void s1.act("drain", { id: a.id, ...w.client() });
		await Bun.sleep(0);
		s1.close();
		expect(w.loops()[a.id]).toMatchObject({ run: false, effects: [{ kind: "drain" }] });
		const s2 = w.sup();
		await s2.start();
		expect(w.signals.map((x) => [x.pid, x.name])).toEqual([[pid + w.CHILD, "SIGTERM"], [pid + w.CHILD, "SIGTERM"]]);
		expect(w.loops()[a.id].effects).toEqual([]);
	});

	test("a signal that doesn't take is kept, not reported delivered, and the backstop sends it again", async () => {
		const w = world(), a = w.project("alpha");
		let fails = 3; // the action's attempt, the reconcile it queues and the next one
		const s = w.sup({ signal: async (...x) => { const r = await w.deps.signal(...x); return fails-- > 0 ? false : r; } });
		const pid = await running(w, s, a);
		await s.start();
		const r = await s.act("drain", { id: a.id, ...w.client() });
		expect(r).toMatchObject({ did: "draining", desired: { run: false, effects: [{ kind: "drain", token: `t${pid}` }] } });
		await s.reconcile(a.id);
		expect((await s.list()).loops[0].observed.act).toBe("running"); // not draining: it wasn't told yet
		expect(w.signals).toHaveLength(3);
		await w.advance(s, 10_000);
		await Bun.sleep(0);
		expect(w.signals).toHaveLength(4);
		expect(w.loops()[a.id].effects).toEqual([]);
		expect((await s.list()).loops[0].observed.act).toBe("draining");
	});

	test("an owed signal is never sent to a replacement owner: the loop it was for stopped and another took the lock", async () => {
		const w = world(), a = w.project("alpha");
		const s = w.sup({ signal: async () => false });
		const pid = await running(w, s, a);
		await s.act("detach", { id: a.id, ...w.client() });
		await s.reconcile(a.id); // the reconcile the detach queued has settled: the next daemon starts after this one
		expect(w.loops()[a.id].effects).toHaveLength(1);
		w.exitLoop(a, pid, 0);
		w.live.add(999); w.takeLock(a, 999); // started by hand
		const s2 = w.sup();
		await s2.start();
		expect(w.signals).toEqual([]);
		expect(w.loops()[a.id].effects).toEqual([]);
		// and stopped with no replacement: dropped, the loop reported stopped
		const b = w.project("beta"), bp = await running(w, s, b);
		await s.act("drain", { id: b.id, ...w.client() });
		w.exitLoop(b, bp, 0, { stopped: true });
		await s.reconcile(b.id);
		expect(w.loops()[b.id].effects).toEqual([]);
		expect((await s.list()).loops.find((l) => l.id === b.id).observed.act).toBe("stopped");
	});

	test("a resume saved before its paused file was removed: the next daemon removes it", async () => {
		const w = world(), a = w.project("alpha"), s1 = w.sup();
		const pid = await running(w, s1, a);
		await s1.act("pause", { id: a.id, ...w.client() });
		s1.close();
		// what loops.json holds when the daemon dies between the resume's save and the file's removal
		const file = JSON.parse(readFileSync(join(w.home, "loops.json"), "utf8"));
		Object.assign(file.loops[a.id], { paused: false, revision: file.loops[a.id].revision + 1, effects: [{ kind: "resume", token: `t${pid}`, launch: null }] });
		writeFileSync(join(w.home, "loops.json"), JSON.stringify(file));
		expect(existsSync(join(a.st, "paused"))).toBe(true);
		await w.sup().start();
		expect(existsSync(join(a.st, "paused"))).toBe(false);
		expect(w.loops()[a.id]).toMatchObject({ paused: false, effects: [] });
	});

	test("while starting: a resume reaches the launch's loop once it holds the lock, across a daemon crash; a launch that never took it owes nothing", async () => {
		const w = world(), a = w.project("alpha"), s1 = w.sup();
		await s1.act("start", { id: a.id, paused: true, ...w.client() });
		await s1.reconcile(a.id);
		const pid = w.launches[0].pid;
		expect(argsOf(w.launches[0])).toContain("--pause");
		expect((await s1.act("resume", { id: a.id, ...w.client() })).desired.effects).toEqual([{ kind: "resume", token: null, launch: { at: w.now(), pid, id: w.launches[0].launch } }]);
		s1.close();
		const s2 = w.sup();
		await s2.start();
		w.takeLock(a, pid);
		writeFileSync(join(a.st, "paused"), JSON.stringify({ run: pid * 10 })); // what run --pause does
		await s2.reconcile(a.id);
		expect(existsSync(join(a.st, "paused"))).toBe(false);
		expect(w.loops()[a.id].effects).toEqual([]);
		// beta: drained while starting, its launch exits before the lock and a hand-started loop takes it
		const b = w.project("beta");
		await s2.act("start", { id: b.id, ...w.client() });
		await s2.reconcile(b.id);
		await s2.act("drain", { id: b.id, ...w.client() });
		w.exitLoop(b, w.launches[1].pid, 1);
		w.live.add(998); w.takeLock(b, 998);
		await s2.reconcile(b.id);
		expect(w.signals).toEqual([]);
		expect(w.loops()[b.id].effects).toEqual([]);
	});

	test("a drain asked while starting waits out another loop holding the lock, then reaches the launch's own loop", async () => {
		const w = world(), a = w.project("alpha"), s = w.sup();
		await s.act("start", { id: a.id, ...w.client() });
		await s.reconcile(a.id);
		await s.act("drain", { id: a.id, ...w.client() });
		w.live.add(998); w.takeLock(a, 998); // started by hand while the launch is still coming up
		await s.reconcile(a.id);
		expect(w.signals).toEqual([]);
		expect(w.loops()[a.id]).toMatchObject({ launch: { id: w.launches[0].launch }, effects: [{ kind: "drain", token: null }] });
		w.exitLoop(a, 998, 0);
		const loop = w.takeLock(a, w.launches[0].pid);
		await s.reconcile(a.id);
		expect(w.signals).toEqual([{ pid: loop, name: "SIGTERM", wanted: false }]);
		expect(w.loops()[a.id]).toMatchObject({ launch: null, effects: [] });
	});

	// alpha's loop gone and its loops.json launch replaced by one recorded before its pid (a daemon that died there)
	const crashedBeforePid = async (launch) => {
		const w = world(), a = w.project("alpha"), s1 = w.sup();
		const first = await running(w, s1, a);
		s1.close();
		w.exitLoop(a, first, 0);
		const file = JSON.parse(readFileSync(join(w.home, "loops.json"), "utf8"));
		Object.assign(file.loops[a.id], { launch });
		writeFileSync(join(w.home, "loops.json"), JSON.stringify(file));
		return { w, a, s: w.sup() };
	};
	const owner = (a, o) => { mkdirSync(join(a.st, "loop.lock"), { recursive: true }); writeFileSync(join(a.st, "loop.lock/owner.json"), JSON.stringify({ protocol: 2, ...o })); };

	test("a launch with no recorded pid is matched by its launch id alone: a loop started by hand after it is never told", async () => {
		const id = crypto.randomUUID(), t0 = 1_000_000;
		const { w, a, s } = await crashedBeforePid({ at: t0, pid: null, id });
		await s.act("detach", { id: a.id, ...w.client() });
		w.live.add(997); owner(a, { pid: 997, token: "hand", run: 1, at: t0 + 5 }); // took the lock after the launch's timestamp
		await s.reconcile(a.id);
		expect(w.signals).toEqual([]);
		expect(w.loops()[a.id].effects).toEqual([{ kind: "detach", token: null, launch: { at: t0, pid: null, id } }]); // its launch may still come up
		rmSync(join(a.st, "loop.lock"), { recursive: true }); w.live.delete(997);
		w.live.add(996); owner(a, { pid: 996, token: "ours", run: 2, at: t0 + 9, launch: id }); // the launch's own loop
		await s.reconcile(a.id);
		expect(w.signals.map((x) => [x.pid, x.name])).toEqual([[996, "SIGUSR1"]]);
		expect(w.loops()[a.id]).toMatchObject({ launch: null, effects: [] });
	});

	test("an action owed to a launch an older daemon recorded (no launch id) is never sent: kept and reported while a loop may be its, then dropped", async () => {
		const t0 = 1_000_000;
		const { w, a, s } = await crashedBeforePid({ at: t0, pid: null });
		await s.act("detach", { id: a.id, ...w.client() });
		w.live.add(997); owner(a, { pid: 997, token: "who", run: 1, at: t0 + 5, launch: crypto.randomUUID() });
		await s.reconcile(a.id);
		await w.advance(s, LAUNCH_GRACE, a.id);
		expect(w.signals).toEqual([]);
		expect(w.loops()[a.id]).toMatchObject({ launch: null, effects: [{ kind: "detach", token: null }] });
		const { error } = (await s.list()).loops[0].observed;
		expect(error).toContain("can't be matched to loop 997");
		expect(error).toContain("--stop --now");
		rmSync(join(a.st, "loop.lock"), { recursive: true }); w.live.delete(997);
		await s.reconcile(a.id);
		expect(w.signals).toEqual([]);
		expect(w.loops()[a.id].effects).toEqual([]);
		expect((await s.list()).loops[0].observed).toMatchObject({ act: "stopped", error: null });
	});

	test("a loops.json from before effects: its waiting drain becomes one, which, with no launch id to match, is never sent", async () => {
		const w = world(), a = w.project("alpha"), s1 = w.sup();
		await s1.act("start", { id: a.id, ...w.client() });
		await s1.reconcile(a.id);
		s1.close();
		const file = JSON.parse(readFileSync(join(w.home, "loops.json"), "utf8")), e = file.loops[a.id];
		delete e.effects;
		Object.assign(e, { run: false, stop: "drain", pending: "SIGTERM", launch: { at: e.launch.at, pid: e.launch.pid } }); // that daemon recorded no launch id
		writeFileSync(join(w.home, "loops.json"), JSON.stringify(file));
		const s2 = w.sup();
		w.takeLock(a, w.launches[0].pid);
		await s2.start();
		expect(w.signals).toEqual([]);
		expect(w.loops()[a.id].effects).toEqual([{ kind: "drain", token: null, launch: { at: e.launch.at, pid: e.launch.pid } }]);
		expect((await s2.list()).loops[0].observed.error).toContain("drain");
	});
});

describe("crashes and failures", () => {
	test("a crash after a healthy run restarts after 1 s; quick exits back off; one that says why at startup fails and stays stopped", async () => {
		const w = world(), a = w.project("alpha"), s = w.sup();
		await s.act("start", { id: a.id, ...w.client() });
		await s.reconcile(a.id);
		w.takeLock(a, w.launches[0].pid);
		await w.advance(s, 61_000, a.id);
		w.exitLoop(a, w.launches[0].pid, 1);
		await s.reconcile(a.id);
		expect(w.launches).toHaveLength(1);
		await w.advance(s, 1000, a.id);
		expect(w.launches).toHaveLength(2);
		await w.advance(s, 2000, a.id);
		w.exitLoop(a, w.launches[1].pid, 1, { said: "No such kata project" });
		await s.reconcile(a.id);
		await w.advance(s, 120_000, a.id);
		expect(w.launches).toHaveLength(2);
		expect(w.loops()[a.id]).toMatchObject({ run: false, stop: "failed", error: "No such kata project" });
		expect(JSON.parse(readFileSync(join(a.st, "start-error.json"), "utf8")).error).toBe("No such kata project");
		expect((await s.act("start", { id: a.id, ...w.client() })).did).toBe("started"); // a person's start tries again
	});

	test("a spawn that throws is a failed start, not a hang", async () => {
		const w = world(), a = w.project("alpha"), s = w.sup({ spawn: () => { throw new Error("ENOENT bun"); } });
		await s.act("start", { id: a.id, ...w.client() });
		await s.reconcile(a.id);
		await s.reconcile(a.id);
		expect(w.loops()[a.id]).toMatchObject({ run: false, stop: "failed", error: "ENOENT bun", launch: null });
	});

	test("a failing checkout doesn't stop another: a hung signal stalls only its own queue, a broken record fails only its own start", async () => {
		const w = world(), a = w.project("alpha"), b = w.project("beta"), c = w.project("gamma"), s = w.sup();
		await s.act("start", { id: a.id, ...w.client() });
		await s.reconcile(a.id);
		w.takeLock(a, w.launches[0].pid);
		await s.reconcile(a.id);
		w.hung.add(a.id);
		void s.act("drain", { id: a.id, ...w.client() }); // never answers
		await s.act("start", { id: c.id, ...w.client() });
		writeFileSync(join(c.st, "project.json"), "{"); // its record can't be trusted now
		await s.act("start", { id: b.id, ...w.client() });
		await s.reconcile(b.id);
		await s.reconcile(c.id);
		expect(w.launches.map((l) => l.cwd)).toEqual([a.dir, b.dir]);
		expect(w.loops()[c.id]).toMatchObject({ run: false, stop: "failed" });
	});
});

describe("the checkout a launch runs in", () => {
	// alpha launched, healthy for a minute, then crashed: its relaunch is due 1 s on
	const crashed = async (w, s, a) => {
		await s.act("start", { id: a.id, ...w.client() });
		await s.reconcile(a.id);
		w.takeLock(a, w.launches[0].pid);
		await w.advance(s, 61_000, a.id);
		w.exitLoop(a, w.launches[0].pid, 1);
		await s.reconcile(a.id);
		expect(w.loops()[a.id]).toMatchObject({ run: true });
	};
	const filesOf = (dir) => readdirSync(dir).sort();

	test("another project placed at a moved checkout's old path is never launched as it, at the start or at a retry", async () => {
		const w = world(), a = w.project("alpha"), s = w.sup();
		await crashed(w, s, a);
		renameSync(a.dir, join(w.root, "alpha-moved"));
		mkdirSync(a.dir);
		const bSt = identify(a.dir, w.env), bId = JSON.parse(readFileSync(join(a.dir, ".roundhouse/state.json"), "utf8")).id;
		await w.advance(s, 1000, a.id);
		await w.advance(s, 120_000, a.id);
		expect(w.launches).toHaveLength(1);
		const d = w.loops()[a.id];
		expect(d).toMatchObject({ run: false, stop: "failed", launch: null });
		expect(d.error).toContain(`${a.dir} now holds project ${bId}, not ${a.id}`);
		expect(d.error).toContain("projects.relocate");
		expect(filesOf(bSt)).toEqual(["project.json"]); // nothing written in B's state
		expect((await s.list()).loops[0].observed).toMatchObject({ act: "stopped" });
		// a person's start now is refused, with the same step, and launches nothing
		expect(await kind(s.act("start", { id: a.id, ...w.client() }))).toBe("refused");
		expect(w.launches).toHaveLength(1);
		expect(w.loops()[a.id].run).toBe(false);
	});

	test("a checkout that is gone fails its retry with the relocate step, launching nothing", async () => {
		const w = world(), a = w.project("alpha"), s = w.sup();
		await crashed(w, s, a);
		rmSync(a.dir, { recursive: true });
		await w.advance(s, 1000, a.id);
		expect(w.launches).toHaveLength(1);
		expect(w.loops()[a.id]).toMatchObject({ run: false, stop: "failed" });
		expect(w.loops()[a.id].error).toMatch(/doesn't exist: nothing was launched\. If .* moved, point the project at where it is now \(projects\.relocate\)/);
	});

	test("a recorded path that is a link launches in the checkout it points to, and a link retargeted to another project launches nothing", async () => {
		const w = world(), a = w.project("alpha"), b = w.project("beta"), s = w.sup();
		const link = join(w.root, "alpha-link");
		symlinkSync(a.dir, link);
		writeFileSync(join(a.st, "project.json"), JSON.stringify({ id: a.id, checkout: link }));
		await crashed(w, s, a);
		expect(w.launches[0].cwd).toBe(a.dir); // the checked path, not the link: retargeting it later can't move this launch
		rmSync(link);
		symlinkSync(b.dir, link);
		await w.advance(s, 1000, a.id);
		expect(w.launches).toHaveLength(1);
		expect(w.loops()[a.id]).toMatchObject({ run: false, stop: "failed" });
		expect(w.loops()[a.id].error).toContain(`${link} now holds project ${b.id}, not ${a.id}`);
		expect(filesOf(b.st)).toEqual(["project.json"]);
	});

	// removeProject against this world's state home; the error, or null when it removed the project
	const remove = (w, id) => removeProject({ env: w.env, run: async () => ({ code: 1, out: "", err: "" }), flock: w.deps.flock }, { id }).then(() => null, (e) => e);
	const bytes = (w) => ["registry.json", "loops.json"].map((f) => { try { return readFileSync(join(w.home, f), "utf8"); } catch { return null; } });

	test("removal is refused while a backoff's launch is still wanted; a member gone from the registry by its retry is never launched", async () => {
		const w = world(), a = w.project("alpha"), s = w.sup();
		await crashed(w, s, a);
		const before = bytes(w);
		const refused = await remove(w, a.id);
		expect(refused).toMatchObject({ kind: "refused", next: "Drain its loop (loops.drain) and let it exit, then remove it." });
		expect(refused.message).toContain("has a loop the daemon keeps running");
		expect(bytes(w)).toEqual(before);
		// a registry rewritten without it anyway (by hand, or an older client) before the retry
		writeFileSync(join(w.home, "registry.json"), JSON.stringify({ version: 1, revision: 9, projects: [], intents: {}, imports: [] }));
		await w.advance(s, 1000, a.id);
		expect(w.launches).toHaveLength(1);
		expect(w.loops()[a.id]).toMatchObject({ run: false, stop: "failed" });
		expect(w.loops()[a.id].error).toContain(`${a.id} isn't a registered project any more: nothing was launched. Add it again (projects.add)`);
	});

	test("a drained loop's project can be removed: no intent is left behind", async () => {
		const w = world(), a = w.project("alpha"), s = w.sup();
		await crashed(w, s, a);
		await s.act("drain", { id: a.id, ...w.client() });
		await s.reconcile(a.id);
		expect(await remove(w, a.id)).toBeNull();
	});

	test("with no loops.json at all a project can be removed", async () => {
		const w = world(), a = w.project("alpha");
		expect(bytes(w)[1]).toBeNull();
		expect(await remove(w, a.id)).toBeNull();
		expect(JSON.parse(readFileSync(join(w.home, "registry.json"), "utf8")).projects).toEqual([]);
	});

	// Each a loops.json the supervisor refuses too: removal can't tell whether a launch is pending, so it refuses with
	// the repair step (not a drain the daemon can't do) and leaves both files byte for byte.
	const stopped = { revision: 2, run: false, mode: "continuous", paused: false, host: "tern", slots: 2, session: "alpha", since: null, launch: null, restart: null, effects: [], stop: "drain", error: null, op: null, at: 1 };
	test.each([
		["torn", () => "{torn"],
		["literal null", () => "null"],
		["an unsupported version", (id) => JSON.stringify({ version: 2, loops: { [id]: stopped } })],
		["a null entry for the project", (id) => JSON.stringify({ version: 1, loops: { [id]: null } })],
		["a malformed entry for the project", (id) => JSON.stringify({ version: 1, loops: { [id]: { ...stopped, run: "no" } } })],
		["no run or launch fields for the project", (id) => JSON.stringify({ version: 1, loops: { [id]: { stop: "drain" } } })],
		["a malformed effect for the project", (id) => JSON.stringify({ version: 1, loops: { [id]: { ...stopped, effects: [{ kind: "start", token: null, launch: null }] } } })],
		["a malformed entry for another project", (id) => JSON.stringify({ version: 1, loops: { [id]: stopped, [crypto.randomUUID()]: { run: true } } })],
		["a malformed op receipt", (id) => JSON.stringify({ version: 1, loops: { [id]: stopped }, ops: [{ op: "o1" }] })],
		["a launch id that isn't a string", (id) => JSON.stringify({ version: 1, loops: { [id]: { ...stopped, launch: { at: 1, pid: null, id: 7 } } } })],
	])("a loops.json with %s refuses removal with the repair step and changes nothing", async (_, text) => {
		const w = world(), a = w.project("alpha");
		writeFileSync(join(w.home, "loops.json"), text(a.id));
		await expect(w.sup().list()).rejects.toThrow(); // the supervisor can't read it either
		const before = bytes(w);
		const refused = await remove(w, a.id);
		expect(refused).toMatchObject({ kind: "refused" });
		expect(refused.message).toContain("may have a loop the daemon can't account for");
		expect(refused.next).toBe(`Restore ${join(w.home, "loops.json")} from a backup, or move it aside (the daemon can't read it either and treats a missing one as no loops), then remove it again.`);
		expect(bytes(w)).toEqual(before);
		// moved aside, as the step says: removal goes ahead
		renameSync(join(w.home, "loops.json"), join(w.home, "loops.json.bad"));
		expect(await remove(w, a.id)).toBeNull();
	});

	test("a valid stopped entry with a launch or an outstanding effect refuses removal; one with neither is removed", async () => {
		const w = world(), a = w.project("alpha");
		const { effects: _, ...legacy } = stopped;
		for (const [entry, why] of [
			[{ ...stopped, launch: { at: 1, pid: null } }, "has a loop launch the daemon hasn't resolved yet"], // an older daemon's, with no launch id
			[{ ...stopped, launch: { at: 1, pid: 42, id: "l1" } }, "has a loop launch the daemon hasn't resolved yet"],
			[{ ...stopped, effects: [{ kind: "drain", token: null, launch: { at: 1, pid: null, id: "l1" } }] }, "has a loop action the daemon hasn't delivered yet"],
			[{ ...stopped, effects: [{ kind: "drain", token: "t1", launch: null }] }, "has a loop action the daemon hasn't delivered yet"],
			[{ ...legacy, pending: "SIGTERM" }, "has a loop action the daemon hasn't delivered yet"], // from before effects: read as one
		]) {
			writeFileSync(join(w.home, "loops.json"), JSON.stringify({ version: 1, loops: { [a.id]: entry } }));
			const before = bytes(w);
			const refused = await remove(w, a.id);
			expect(refused).toMatchObject({ kind: "refused", next: "Drain its loop (loops.drain) and let it exit, then remove it." });
			expect(refused.message).toContain(why);
			expect(bytes(w)).toEqual(before);
		}
		writeFileSync(join(w.home, "loops.json"), JSON.stringify({ version: 1, loops: { [a.id]: stopped } }));
		expect(await remove(w, a.id)).toBeNull();
	});

	test("a checkout moved and pointed at its new path (as projects.relocate leaves its record) relaunches there", async () => {
		const w = world(), a = w.project("alpha"), s = w.sup();
		await crashed(w, s, a);
		const moved = join(w.root, "alpha-moved");
		renameSync(a.dir, moved);
		writeFileSync(join(a.st, "project.json"), JSON.stringify({ id: a.id, checkout: moved }));
		await w.advance(s, 1000, a.id);
		expect(w.launches.map((l) => l.cwd)).toEqual([a.dir, moved]);
		expect(argsOf(w.launches[1])).toEqual(["run", "--session", "alpha", "--checkout", a.id, "--launch", w.launches[1].launch, "--slots", "2"]);
		expect(w.loops()[a.id]).toMatchObject({ run: true, error: null });
	});
});

describe("daemon restart, stop and stale data", () => {
	test("a new daemon adopts a healthy loop and never launches a second one", async () => {
		const w = world(), a = w.project("alpha"), s1 = w.sup();
		await s1.act("start", { id: a.id, ...w.client() });
		await s1.reconcile(a.id);
		w.takeLock(a, w.launches[0].pid);
		s1.close(); // the daemon goes; the loop stays
		const s2 = w.sup();
		expect((await s2.list()).loops[0].observed.stale).toBe(true);
		await s2.start();
		await w.advance(s2, 120_000, a.id);
		expect(w.launches).toHaveLength(1);
		expect((await s2.list()).loops[0].observed).toMatchObject({ stale: false, act: "running" });
	});

	test("a crash after recording intent doesn't duplicate the loop: a recorded pid is waited on; no pid is waited on for the grace, then started", async () => {
		const w = world(), a = w.project("alpha"), b = w.project("beta"), s1 = w.sup();
		await s1.act("start", { id: a.id, ...w.client() });
		await s1.reconcile(a.id);
		s1.close(); // crashed after the launch, before its loop took the lock
		const s2 = w.sup();
		await s2.start();
		await w.advance(s2, 120_000, a.id);
		expect(w.launches).toHaveLength(1); // its pid lives: an uncertain owner, waited on
		expect((await s2.list()).loops[0].observed.act).toBe("starting");
		w.takeLock(a, w.launches[0].pid);
		await w.advance(s2, 10_000, a.id);
		expect((await s2.list()).loops[0].observed.act).toBe("running");
		expect(w.launches).toHaveLength(1);
		// beta: intent saved, the daemon died before the spawn returned its pid
		const t0 = w.now();
		const loops = JSON.parse(readFileSync(join(w.home, "loops.json"), "utf8"));
		loops.loops[b.id] = { ...loops.loops[a.id], session: "beta", since: t0, launch: { at: t0, pid: null }, op: null };
		writeFileSync(join(w.home, "loops.json"), JSON.stringify(loops));
		const s3 = w.sup();
		await s3.start();
		await w.advance(s3, LAUNCH_GRACE - 1000, b.id);
		expect(w.launches).toHaveLength(1);
		await w.advance(s3, 2000, b.id);
		await w.advance(s3, 1000, b.id);
		expect(w.launches.map((l) => l.cwd)).toEqual([a.dir, b.dir]);
	});

	test("daemon.stop is refused while a loop is wanted, running, launching or a detach left work; a restart is not; a client closing changes nothing", async () => {
		const w = world(), a = w.project("alpha"), s = w.sup();
		expect(s.refuseStop(false)).toBeNull();
		await s.act("start", { id: a.id, ...w.client() });
		expect(s.refuseStop(false)?.data.kind).toBe("refused");
		expect(s.refuseStop(false).message).toContain(a.id);
		expect(s.refuseStop(true)).toBeNull();
		await s.reconcile(a.id);
		w.takeLock(a, w.launches[0].pid);
		await s.reconcile(a.id);
		await s.act("detach", { id: a.id, ...w.client() });
		w.exitLoop(a, w.launches[0].pid, 0, { stopped: true });
		await s.reconcile(a.id);
		mkdirSync(join(a.st, "runs"), { recursive: true });
		writeFileSync(join(a.st, "runs/r1.json"), "{"); // a record the detached loop left: unresolved work
		expect(s.refuseStop(false)?.message).toContain("a detached loop left work running");
		rmSync(join(a.st, "runs"), { recursive: true });
		expect(s.refuseStop(false)).toBeNull();

		// over the socket: a writer's actions, a stop refused with its next step, and a client closing changing nothing
		const b = w.project("beta");
		const d = await startDaemon({ env: w.env, release: "1.0.0", methods: s.methods, refuseStop: s.refuseStop });
		expect(d.code).toBe(0);
		cleanup.push(() => d.stop());
		const c = await connect({ env: w.env, release: "1.0.0", role: "writer", client: "tern", timeout: 2000 });
		const [x, y] = await Promise.all([c.call("loops.start", { id: b.id, op: "op-1", revision: 0 }), c.call("loops.start", { id: b.id, op: "op-1", revision: 0 })]);
		expect(x).toEqual(y);
		const stop = await c.call("daemon.stop").catch((e) => e);
		expect([stop.kind, stop.next]).toEqual(["refused", expect.stringContaining("loops.drain")]);
		for (const expect_ of [{}, { owner: 1 }, { owner: null, launch: { host: "x", slots: null, name: null } }, { owner: null, launch: { host: null, slots: 0, name: null } }])
			expect(await c.call("loops.drain", { id: b.id, expect: expect_ }).catch((e) => e.kind)).toBe("params");
		expect(w.loops()[b.id].run).toBe(true);
		const before = w.loops()[b.id];
		c.close();
		await s.reconcile(b.id);
		expect(w.loops()[b.id]).toMatchObject({ run: before.run, revision: before.revision, host: "tern" });
		const r = await connect({ env: w.env, release: "1.0.0", role: "reader", timeout: 2000 });
		expect(await r.call("loops.start", { id: b.id }).catch((e) => e.kind)).toBe("refused"); // a reader changes nothing
		expect(await r.call("loops.pause", { id: b.id, host: "tern" }).catch((e) => e.kind)).toBe("refused");
		r.close();
	});

	test("op receipts bind the whole action: a retry after later actions and a daemon restart returns its result and changes nothing; reuse on another action is refused", async () => {
		const w = world(), a = w.project("alpha"), b = w.project("beta"), s = w.sup();
		const first = await s.act("start", { id: a.id, op: "o1", revision: 0, ...w.client() });
		expect(first).toMatchObject({ revision: 1, did: "started" });
		const paused = await s.act("pause", { id: a.id, op: "o2", revision: 1, ...w.client() });
		expect(await s.act("resume", { id: a.id, op: "o3", revision: 2, ...w.client() })).toMatchObject({ did: "resumed", revision: 3 });
		// the delayed retry of the pause: its first answer, and the resume after it stands
		expect(await s.act("pause", { id: a.id, op: "o2", revision: 1, ...w.client() })).toEqual(paused);
		expect(w.loops()[a.id]).toMatchObject({ paused: false, revision: 3 });
		// the same id on another verb, input or project: refused, nothing changed
		expect(await kind(s.act("start", { id: a.id, op: "o2", revision: 1, ...w.client() }))).toBe("refused");
		expect(await kind(s.act("pause", { id: a.id, op: "o2", revision: 3, ...w.client() }))).toBe("refused");
		expect(await kind(s.act("start", { id: b.id, op: "o1", revision: 0, ...w.client() }))).toBe("refused");
		expect(b.id in w.loops()).toBe(false);
		// a start's id reused with another host, mode or pause: refused, never the first start's success
		for (const other of [{ host: "headless" }, { mode: "runs" }, { paused: true }]) expect(await kind(s.act("start", { id: a.id, op: "o1", revision: 0, ...other, ...w.client() }))).toBe("refused");
		expect(await kind(s.act("start", { id: a.id, op: "o1", revision: 0, ...w.client("cli") }))).toBe("refused"); // another client picks another default host
		// a new daemon keeps the receipts
		s.close();
		const s2 = w.sup();
		expect(await s2.act("pause", { id: a.id, op: "o2", revision: 1, ...w.client() })).toEqual(paused);
		expect(await s2.act("start", { id: a.id, op: "o1", revision: 0, ...w.client() })).toEqual(first);
		expect(await kind(s2.act("pause", { id: a.id, op: "o2", revision: 1, host: "tern", ...w.client() }))).toBe("refused");
		expect(w.loops()[a.id]).toMatchObject({ paused: false, revision: 3 });
		expect(w.launches).toHaveLength(1);
		// revisions still hold, and an op must carry one
		expect(await kind(s2.act("resume", { id: a.id, revision: 1, ...w.client() }))).toBe("stale");
		expect(await kind(s2.act("pause", { id: a.id, op: "o4", ...w.client() }))).toBe("params");
	});

	test("a no-op leaves a receipt even with no entry: no-op drain, start, then the delayed drain retry doesn't stop the loop", async () => {
		const w = world(), a = w.project("alpha"), s = w.sup();
		const noop = await s.act("drain", { id: a.id, op: "d1", revision: 0, ...w.client() });
		expect(noop).toMatchObject({ id: a.id, did: "already", revision: 1, desired: { run: false, stop: null, effects: [] } });
		expect(w.loops()[a.id]).toMatchObject({ run: false, revision: 1 }); // the no-op's own revision: its retry can't pass for a fresh drain
		await s.act("start", { id: a.id, op: "s1", revision: 1, ...w.client() });
		expect(await s.act("drain", { id: a.id, op: "d1", revision: 0, ...w.client() })).toEqual(noop);
		s.close();
		expect(await w.sup().act("drain", { id: a.id, op: "d1", revision: 0, ...w.client() })).toEqual(noop);
		expect(w.loops()[a.id]).toMatchObject({ run: true, revision: 2 });
		expect(w.signals).toHaveLength(0);
	});

	// The no-op's receipt evicted by another checkout's ops, the daemon restarted, then a loop started by hand (no
	// loops.start) takes the lock: the old retry is stale, signals nothing and changes nothing; a fresh control still works.
	for (const [name, verb, signal] of [["no prior entry", "drain", "SIGTERM"], ["a stopped entry", "detach", "SIGUSR1"]]) {
		test(`an expired no-op ${verb} on ${name} never stops a loop started by hand later`, async () => {
			const w = world(), a = w.project("alpha"), b = w.project("beta"), s = w.sup();
			let rev = 0;
			if (name === "a stopped entry") {
				await s.act("start", { id: a.id, ...w.client() });
				await s.reconcile(a.id);
				const pid = w.launches[0].pid;
				w.takeLock(a, pid);
				await w.advance(s, 1000, a.id);
				await s.act("drain", { id: a.id, ...w.client() });
				w.exitLoop(a, pid, 0, { stopped: true });
				await w.advance(s, 1000, a.id);
				rev = w.loops()[a.id].revision;
				expect(w.loops()[a.id]).toMatchObject({ run: false, stop: "drain", effects: [] });
				w.signals.length = 0;
			}
			const noop = await s.act(verb, { id: a.id, op: "old", revision: rev, ...w.client() });
			expect(noop).toMatchObject({ did: "already", revision: rev + 1 });
			// unrelated churn: OPS_KEEP receipts on beta evict alpha's
			await s.act("start", { id: b.id, op: "b0", revision: 0, ...w.client() });
			for (let i = 0; i < OPS_KEEP; i++) await s.act("resume", { id: b.id, op: `b${i + 1}`, revision: 1, ...w.client() });
			expect(JSON.parse(readFileSync(join(w.home, "loops.json"), "utf8")).ops.some((r) => r.op === "old")).toBe(false);
			s.close();
			const s2 = w.sup();
			w.live.add(555);
			w.takeLock(a, 555); // started by hand, not through loops.start
			await s2.reconcile(a.id);
			const before = w.loops()[a.id];
			expect(await kind(s2.act(verb, { id: a.id, op: "old", revision: rev, ...w.client() }))).toBe("stale");
			expect(w.signals.filter((x) => x.pid === 555)).toEqual([]);
			expect(w.loops()[a.id]).toEqual(before);
			// a fresh, deliberate control on the current revision still reaches that loop
			expect(await s2.act(verb, { id: a.id, op: "new", revision: rev + 1, ...w.client() })).toMatchObject({ did: verb === "drain" ? "draining" : "detached", revision: rev + 2 });
			expect(w.signals.filter((x) => x.pid === 555).map((x) => x.name)).toEqual([signal]);
		});
	}

	test(`receipts are bounded to the newest ${OPS_KEEP}: a retry whose receipt has gone is stale, never run again`, async () => {
		const w = world(), a = w.project("alpha"), s = w.sup();
		await s.act("start", { id: a.id, op: "s1", revision: 0, ...w.client() });
		await s.act("pause", { id: a.id, op: "p1", revision: 1, ...w.client() });
		await s.act("resume", { id: a.id, op: "r1", revision: 2, ...w.client() });
		for (let i = 0; i < OPS_KEEP - 3; i++) await s.act("resume", { id: a.id, op: `n${i}`, revision: 3, ...w.client() }); // no-ops
		expect(await s.act("start", { id: a.id, op: "s1", revision: 0, ...w.client() })).toMatchObject({ did: "started", revision: 1 }); // the oldest still kept
		await s.act("resume", { id: a.id, op: "last", revision: 3, ...w.client() });
		const ops = JSON.parse(readFileSync(join(w.home, "loops.json"), "utf8")).ops;
		expect(ops).toHaveLength(OPS_KEEP);
		expect(ops.some((r) => r.op === "s1")).toBe(false);
		expect(await kind(s.act("start", { id: a.id, op: "s1", revision: 0, ...w.client() }))).toBe("stale");
		expect(w.loops()[a.id]).toMatchObject({ run: true, paused: false, revision: 3 });
	});

	test("a loops.json that can't be read is never written over: actions and lists refuse, stop refuses", async () => {
		const w = world(), a = w.project("alpha"), s = w.sup();
		mkdirSync(w.home, { recursive: true });
		writeFileSync(join(w.home, "loops.json"), "{torn");
		expect(await kind(s.list())).toBe("refused");
		await expect(s.act("start", { id: a.id, ...w.client() })).rejects.toThrow();
		expect(readFileSync(join(w.home, "loops.json"), "utf8")).toBe("{torn");
		expect(s.refuseStop(false)?.data.kind).toBe("refused");
	});
});

// The shared views (src/views/service.ts) over this supervisor, the registry listed as the daemon lists it: an action
// taken from a view is checked again by the supervisor, at the action, against the live owner, record and registry.
describe("actions from a view", () => {
	const views = async (w, s, over = {}) => {
		const reg = () => JSON.parse(readFileSync(join(w.home, "registry.json"), "utf8"));
		const checkout = (id) => JSON.parse(readFileSync(join(w.home, "projects", id, "project.json"), "utf8")).checkout;
		const v = makeViews({
			instance: "i1", env: w.env, now: w.now, timer: () => () => {},
			list: async () => ({ revision: 1, projects: reg().projects.map((m) => ({ ...m, shown: m.name, path: checkout(m.id), status: "ok", why: null, intent: null })) }),
			loops: s.list, act: s.act, read: async (dir, id) => ({ dir, name: id, listed: true, status: null, error: null, waiting: [] }), ...over,
		});
		await v.start();
		return v;
	};
	const act = (v, p) => v.methods["views.act"].run(p, { hello: { client: "tern" } });
	const basisOf = (v, id, action) => v.view(id).actions[action].basis;
	// a running loop; then its crash and the supervisor's relaunch holding the lock, the loop's revision unchanged
	const running = async (w, s, a) => {
		await s.act("start", { id: a.id, ...w.client() });
		await s.reconcile(a.id);
		w.takeLock(a, w.launches[0].pid);
		await w.advance(s, 61_000, a.id);
	};
	const replace = async (w, s, a) => {
		const revision = w.loops()[a.id].revision;
		w.exitLoop(a, w.launches[0].pid, 1);
		await s.reconcile(a.id);
		await w.advance(s, 1000, a.id);
		expect(w.launches).toHaveLength(2);
		w.takeLock(a, w.launches[1].pid);
		await s.reconcile(a.id);
		expect(w.loops()[a.id].revision).toBe(revision);
		expect((await s.list()).loops[0].observed).toMatchObject({ alive: true, act: "running" });
	};

	test("a loop replaced after the view was taken, revision unchanged: the old view's drain is stale, the replacement gets no signal; a fresh view's reaches it", async () => {
		const w = world(), a = w.project("alpha"), s = w.sup();
		await running(w, s, a);
		const v = await views(w, s);
		const old = basisOf(v, a.id, "drain");
		await replace(w, s, a);
		expect(await kind(act(v, { id: a.id, action: "drain", basis: old }))).toBe("stale");
		expect(w.signals).toEqual([]);
		expect(w.loops()[a.id]).toMatchObject({ run: true, effects: [] });
		await v.refresh(a.id);
		expect((await act(v, { id: a.id, action: "drain", basis: basisOf(v, a.id, "drain") })).receipt.outcome).toBe("draining");
		expect(w.signals).toEqual([{ pid: w.launches[1].pid + w.CHILD, name: "SIGTERM", wanted: false }]);
	});

	test("a loop replaced between the view's refresh and the action: the supervisor refuses it as stale and signals nothing", async () => {
		for (const action of ["drain", "detach", "restart", "pause"]) {
			const w = world(), a = w.project("alpha"), s = w.sup();
			await running(w, s, a);
			const v = await views(w, s, { act: async (k, ask) => { await replace(w, s, a); return s.act(k, ask); } });
			const before = w.loops()[a.id];
			expect([action, await kind(act(v, { id: a.id, action, basis: basisOf(v, a.id, action) }))]).toEqual([action, "stale"]);
			expect(w.signals).toEqual([]);
			expect(w.loops()[a.id]).toMatchObject({ run: true, paused: false, revision: before.revision, effects: [] });
			expect(existsSync(join(a.st, "paused"))).toBe(false);
			expect(w.launches).toHaveLength(2);
		}
	});

	test("a start whose slots, host, session name or checkout changed between the view's refresh and the action launches nothing", async () => {
		const changes = {
			slots: (w) => member(w, { slots: 5 }), host: (w) => member(w, { host: "headless" }), name: (w) => member(w, { name: "other" }),
			checkout: (w, a) => { const moved = join(w.root, "alpha-moved"); renameSync(a.dir, moved); const f = join(a.st, "project.json"); writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, "utf8")), checkout: moved })); },
		};
		const member = (w, patch) => { const f = join(w.home, "registry.json"), r = JSON.parse(readFileSync(f, "utf8")); Object.assign(r.projects[0], patch); writeFileSync(f, JSON.stringify(r)); };
		for (const [k, change] of Object.entries(changes)) {
			const w = world(), a = w.project("alpha"), s = w.sup();
			const v = await views(w, s, { act: async (verb, ask) => { change(w, a); return s.act(verb, ask); } });
			expect([k, await kind(act(v, { id: a.id, action: "start", basis: basisOf(v, a.id, "start"), op: "o1" }))]).toEqual([k, "stale"]);
			await s.reconcile(a.id);
			expect(w.launches).toHaveLength(0);
			expect(w.loops()[a.id]).toBeUndefined();
		}
		// nothing changed: it starts, and its op receipt answers a retry of the same action
		const w = world(), a = w.project("alpha"), s = w.sup();
		const v = await views(w, s);
		const ask = { id: a.id, op: "o1", revision: 0, client: "tern", expect: { owner: null, checkout: a.dir, launch: { host: "tern", slots: null, name: "alpha" } } };
		const r = await act(v, { id: a.id, action: "start", basis: basisOf(v, a.id, "start"), op: "o1" });
		expect(r.result).toMatchObject({ did: "started", revision: 1 });
		expect(await s.act("start", ask)).toEqual(r.result);
		await s.reconcile(a.id);
		expect(w.launches.map((l) => l.cwd)).toEqual([a.dir]);
	});

	test("a reviewed start whose slots or owner changed while the Tern probe was pending launches nothing; an unchanged one starts with what was reviewed", async () => {
		const changes = {
			slots: (w, a) => setProject({ env: w.env, run: async () => ({ code: 1, out: "", err: "" }), flock: w.deps.flock }, { id: a.id, slots: 10 }),
			owner: (w, a) => { w.takeLock(a, 9_999); },
			unchanged: () => {},
		};
		for (const [k, change] of Object.entries(changes)) {
			const w = world(), a = w.project("alpha", { slots: 2 });
			const probe = Promise.withResolvers(), asked = [];
			const s = w.sup({ hostReady: (h) => { asked.push(h); return probe.promise; } });
			const ask = { id: a.id, op: "o1", revision: 0, client: "tern", expect: { owner: null, checkout: a.dir, launch: { host: "tern", slots: 2, name: "alpha" } } };
			const started = s.act("start", ask);
			while (!asked.length) await Bun.sleep(0);
			await change(w, a); // in-process, while the probe is held: the checkout's queue isn't
			probe.resolve(null);
			const r = await started.then((x) => x.did, (e) => e.error?.data?.kind ?? e.message);
			await s.reconcile(a.id);
			expect([k, asked]).toEqual([k, ["tern"]]);
			if (k === "unchanged") {
				expect(r).toBe("started");
				expect(w.launches.map((l) => argsOf(l).slice(-2))).toEqual([["--slots", "2"]]);
			} else {
				expect([k, r, w.launches.length, w.loops()[a.id]]).toEqual([k, "stale", 0, undefined]);
			}
		}
	});

	test("a restart whose saved slots changed after the view, or between its refresh and the action, signals nothing; a fresh one relaunches with them", async () => {
		const member = (w, slots) => { const f = join(w.home, "registry.json"), r = JSON.parse(readFileSync(f, "utf8")); r.projects[0].slots = slots; writeFileSync(f, JSON.stringify(r)); };
		const w = world(), a = w.project("alpha"), s = w.sup();
		await running(w, s, a);
		// changed between the view's refresh and the action: the supervisor's own check
		const racing = await views(w, s, { act: async (k, ask) => { member(w, 5); return s.act(k, ask); } });
		expect(await kind(act(racing, { id: a.id, action: "restart", basis: basisOf(racing, a.id, "restart") }))).toBe("stale");
		// changed after the view was taken (a registry-only edit: the loop's revision doesn't move): the view's basis
		const v = await views(w, s), old = basisOf(v, a.id, "restart"), revision = w.loops()[a.id].revision;
		member(w, 7);
		await v.refresh(a.id);
		expect(w.loops()[a.id].revision).toBe(revision);
		expect(await kind(act(v, { id: a.id, action: "restart", basis: old }))).toBe("stale");
		expect(w.signals).toEqual([]);
		expect(w.launches).toHaveLength(1);
		expect(w.loops()[a.id]).toMatchObject({ run: true, revision, restart: null, effects: [] });
		// what the supervisor checks: the slots the relaunch takes
		expect(await kind(s.act("restart", { id: a.id, revision, client: "tern", expect: { owner: (await s.list()).loops[0].observed.owner, checkout: a.dir, slots: 5 } }))).toBe("stale");
		const r = await act(v, { id: a.id, action: "restart", basis: basisOf(v, a.id, "restart") });
		expect([r.receipt.outcome, r.result.desired.slots]).toEqual(["restarting", 7]);
		expect(w.signals).toEqual([{ pid: w.launches[0].pid + w.CHILD, name: "SIGUSR1", wanted: true }]);
		w.exitLoop(a, w.launches[0].pid, 0);
		await s.reconcile(a.id);
		await w.advance(s, 1000, a.id);
		expect(w.launches.at(-1).argv.slice(-2)).toEqual(["--slots", "7"]);
	});
});
