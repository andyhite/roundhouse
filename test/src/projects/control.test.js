// The CLI's registry and loop operations (src/projects/control.ts, src/projects/projects.ts) in this process, against a
// real in-process daemon (src/daemon/server.ts) serving the real registry and supervisor over its socket, on a fake
// clock and fake loops: a loop is a pid the fake spawn hands out, and a loop.lock the case writes as that loop would.
// Covered: targeting (ambiguous names, ids, paths), host precedence without Tern and an unavailable preferred host, a
// repeated start, a conflicting host, a paused restart, a Runs-only loop, stale bulk targets with the no-terminal
// confirmation, and the foreground run's follow, signals and exit. Nothing starts a process apart from git.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connect } from "../../../src/daemon/client.ts";
import { startDaemon } from "../../../src/daemon/server.ts";
import { makeSupervisor } from "../../../src/daemon/supervisor.ts";
import { registryMethods } from "../../../src/projects/registry-methods.ts";
import { runCommand } from "../../../src/runtime/command.ts";
import { main as control } from "../../../src/projects/control.ts";
import { main as projects } from "../../../src/projects/projects.ts";
import { identify } from "../../support/identity.js";

let cleanup = [];
afterEach(async () => { for (const f of cleanup.reverse()) await f(); cleanup = []; });

async function world({ ready = () => null } = {}) {
	const root = realpathSync(mkdtempSync(join(process.platform === "win32" ? process.env.TEMP : "/tmp", "rhc-")));
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	const env = { HOME: root, XDG_STATE_HOME: join(root, "state"), LOCALAPPDATA: join(root, "state"), PATH: process.env.PATH };
	const home = join(env.XDG_STATE_HOME, "roundhouse");
	let t = 1_000_000, nextPid = 80_001;
	const timers = [], live = new Set(), launches = [], signals = [];
	const sup = makeSupervisor({
		env, now: () => t, roundhouse: ["roundhouse"], hostReady: (h) => ready(h),
		timer: (ms, fn) => { const x = { at: t + ms, fn, dead: false }; timers.push(x); return () => { x.dead = true; }; },
		alive: (pid) => live.has(pid),
		flock: async () => ({ code: 0, fd: -1, release() {} }),
		spawn: (argv, { cwd, stderr }) => {
			const pid = nextPid++, { promise, resolve } = Promise.withResolvers();
			writeFileSync(stderr, "");
			live.add(pid);
			launches.push({ pid, argv: argv.slice(1), cwd, launch: argv[argv.indexOf("--launch") + 1], exit: (code) => { live.delete(pid); resolve(code); } });
			return { pid, exited: promise };
		},
		signal: async (st, owner, name) => { signals.push({ pid: owner.pid, name }); return true; },
	});
	cleanup.push(() => sup.close());
	const d = await startDaemon({ env, release: "1.0.0", methods: { ...registryMethods({ env, run: runCommand }), ...sup.methods } });
	expect(d.code).toBe(0);
	cleanup.push(() => d.stop());
	const out = [], err = [];
	const io = { env, alive: (pid) => live.has(pid), connect: (o) => connect({ ...o, release: "1.0.0", start: false, timeout: 5000 }), stdout: (s) => out.push(s), stderr: (s) => err.push(s) };
	// A git checkout with a roundhouse identity, under parent/name.
	const checkout = (name, parent = "src") => {
		const dir = join(root, parent, name);
		mkdirSync(dir, { recursive: true });
		Bun.spawnSync(["git", "init", "-q", dir]);
		const st = identify(dir, env);
		return { dir, st, id: JSON.parse(readFileSync(join(dir, ".roundhouse/state.json"), "utf8")).id };
	};
	const cli = async (argv, { cwd = root, ...more } = {}) => {
		out.length = 0; err.length = 0;
		const code = await (argv[0] === "projects" ? projects : control)({ ...io, argv, cwd, ...more });
		return { code, out: out.join("\n"), err: err.join("\n") };
	};
	const loops = () => { try { return JSON.parse(readFileSync(join(home, "loops.json"), "utf8")).loops; } catch { return {}; } };
	// The loop a launch brings up takes its lock (naming the launch id), as a real one does.
	const takeLock = (p, l) => {
		const pid = l.pid + 500_000;
		live.add(pid);
		mkdirSync(join(p.st, "loop.lock"), { recursive: true });
		writeFileSync(join(p.st, "loop.lock/owner.json"), JSON.stringify({ pid, protocol: 2, token: `t${l.pid}`, run: l.pid * 10, launch: l.launch, ...(l.argv.includes("headless") ? { host: "headless" } : {}) }));
		return pid;
	};
	const exitLoop = (p, l, code, stopped = true) => {
		rmSync(join(p.st, "loop.lock"), { recursive: true, force: true });
		if (stopped) writeFileSync(join(p.st, "stopped.json"), JSON.stringify({ at: t, how: "drain" }));
		live.delete(l.pid + 500_000);
		l.exit(code);
	};
	const settle = async (...ps) => { for (let i = 0; i < 3; i++) { await Bun.sleep(5); for (const p of ps) await sup.reconcile(p.id); } };
	const advance = async (ms) => { t += ms; for (const x of timers.filter((x) => !x.dead && x.at <= t)) { x.dead = true; x.fn(); } await Bun.sleep(5); };
	return { root, env, home, sup, cli, checkout, loops, launches, signals, takeLock, exitLoop, settle, advance };
}

describe("registry operations and targeting", () => {
	test("add, set, move and remove by name, id and path; a name two projects share is refused with both ids", async () => {
		const w = await world();
		const a = w.checkout("app", "work"), b = w.checkout("app", "home"), c = w.checkout("tool");
		for (const p of [a, b, c]) expect((await w.cli(["projects", "add", p.dir])).code).toBe(0);
		expect((await w.cli(["projects", "add", a.dir])).out).toContain("Already listed");
		const amb = await w.cli(["start", "app"]);
		expect(amb.code).toBe(1);
		expect(amb.err).toContain("2 projects are named app");
		expect(amb.err).toContain(a.id.slice(0, 8));
		expect(amb.err).toContain(b.id.slice(0, 8));
		expect(w.launches).toHaveLength(0);
		expect((await w.cli(["projects", "set", a.dir, "--display-name", "work app", "--slots", "3", "--host", "headless"])).code).toBe(0);
		expect((await w.cli(["projects", "move", "tool", "--before", "work app"])).code).toBe(0);
		const list = JSON.parse((await w.cli(["projects", "list", "--json"])).out).projects;
		expect(list.map((p) => [p.id, p.shown, p.slots, p.host])).toEqual([[c.id, "tool", null, null], [a.id, "work app", 3, "headless"], [b.id, "app", null, null]]);
		expect((await w.cli(["projects", "remove", b.id])).code).toBe(0);
		expect((await w.cli(["projects", "remove", "nobody"])).err).toContain("no project is named nobody");
		expect(JSON.parse((await w.cli(["projects", "list", "--json"])).out).projects.map((p) => p.id)).toEqual([c.id, a.id]);
	});

	test("no target is the checkout the command runs in; an unregistered one names the add", async () => {
		const w = await world(), a = w.checkout("alpha");
		const r = await w.cli(["start"], { cwd: a.dir });
		expect([r.code, r.err]).toEqual([1, expect.stringContaining(`isn't a registered project. Add it: roundhouse projects add ${a.dir}`)]);
		await w.cli(["projects", "add", a.dir]);
		expect((await w.cli(["start"], { cwd: a.dir })).code).toBe(0);
	});
});

describe("hosts", () => {
	test("without Tern: a CLI start with no preference is headless; a preferred or explicit tern is refused, nothing launched, no fallback", async () => {
		const w = await world({ ready: (h) => (h === "tern" ? "tern isn't on the daemon's PATH" : null) });
		const a = w.checkout("alpha"), b = w.checkout("beta");
		await w.cli(["projects", "add", a.dir]);
		await w.cli(["projects", "add", b.dir, "--host", "tern"]);
		const ok = await w.cli(["start", "alpha", "--json"]);
		expect(JSON.parse(ok.out)).toMatchObject({ did: "started", desired: { host: "headless" } });
		await w.settle(a);
		expect(w.launches.map((l) => l.argv.slice(0, 3))).toEqual([["run", "--host", "headless"]]);
		const pref = await w.cli(["start", "beta"]);
		expect([pref.code, pref.err]).toEqual([1, expect.stringContaining("can't start on host tern: tern isn't on the daemon's PATH. Nothing was started and no other host is tried")]);
		const explicit = await w.cli(["start", "alpha", "--host", "tern"]); // and a running loop's host never changes
		expect([explicit.code, explicit.err]).toEqual([1, expect.stringContaining("wanted on host headless, not tern")]);
		await w.settle(a, b);
		expect(w.launches).toHaveLength(1);
		expect(w.loops()[b.id]).toBeUndefined();
	});

	test("with Tern: the saved preference launches in a Tern session; a repeated start changes nothing and launches once", async () => {
		const w = await world(), a = w.checkout("alpha");
		await w.cli(["projects", "add", a.dir, "--host", "tern", "--name", "Alpha"]);
		expect((await w.cli(["start", "Alpha", "--slots", "4"])).out).toBe("Started Alpha (" + a.id.slice(0, 8) + ")'s loop on host tern, 4 slots.");
		const again = await w.cli(["start", "Alpha"]);
		expect([again.code, again.out]).toEqual([0, expect.stringContaining("Nothing changed: Alpha")]);
		await w.settle(a);
		expect(w.launches.map((l) => l.argv)).toEqual([["run", "--session", "Alpha", "--checkout", a.id, "--launch", w.launches[0].launch, "--slots", "4"]]);
	});
});

describe("loop controls", () => {
	test("a paused loop restarts paused, with its saved slots and models", async () => {
		const w = await world(), a = w.checkout("alpha");
		await w.cli(["projects", "add", a.dir, "--slots", "2"]);
		await w.cli(["start", "alpha", "--paused"]);
		await w.settle(a);
		const first = w.launches[0];
		expect(first.argv).toContain("--pause");
		w.takeLock(a, first);
		await w.settle(a);
		await w.cli(["projects", "set", "alpha", "--slots", "5"]);
		expect(JSON.parse(readFileSync(join(a.st, "slots"), "utf8"))).toEqual({ run: first.pid * 10, slots: 5 }); // the running loop takes it now
		expect((await w.cli(["restart", "alpha"])).out).toContain("Restarting alpha");
		expect(w.signals).toEqual([{ pid: first.pid + 500_000, name: "SIGUSR1" }]);
		w.exitLoop(a, first, 0, false);
		await w.settle(a);
		expect(w.launches).toHaveLength(2);
		expect(w.launches[1].argv.slice(-3)).toEqual(["--slots", "5", "--pause"]);
		expect((await w.cli(["resume", "alpha"])).out).toBe(`Resumed alpha (${a.id.slice(0, 8)})'s loop.`);
	});

	test("a Runs-only loop: started with --runs, it has no scheduling to pause", async () => {
		const w = await world(), a = w.checkout("alpha");
		await w.cli(["projects", "add", a.dir]);
		expect((await w.cli(["start", "alpha", "--runs"])).out).toContain("its saved Runs alone");
		await w.settle(a);
		expect(w.launches[0].argv).toContain("--runs");
		const p = await w.cli(["pause", "alpha"]);
		expect([p.code, p.err]).toEqual([1, expect.stringContaining("a Runs-only loop has no scheduling to pause")]);
		expect((await w.cli(["start", "alpha", "--runs", "--paused"])).code).toBe(2);
	});

	test("stop --all: no terminal previews and does nothing; --confirm acts on exactly that set, skipping what changed or left", async () => {
		const w = await world(), a = w.checkout("alpha"), b = w.checkout("beta"), c = w.checkout("gamma");
		for (const p of [a, b]) { await w.cli(["projects", "add", p.dir]); await w.cli(["start", p.dir]); }
		await w.settle(a, b);
		const preview = await w.cli(["stop", "--all"], { ask: null });
		expect(preview.code).toBe(2);
		expect(preview.out).toContain("Nothing was done");
		const set = /--confirm (\S+)/.exec(preview.out)[1];
		expect(set.split(",")).toEqual([`${a.id}@1`, `${b.id}@1`]);
		expect([w.loops()[a.id].run, w.loops()[b.id].run]).toEqual([true, true]);
		// meanwhile: beta changes, gamma joins and starts
		await w.cli(["pause", "beta"]);
		await w.cli(["projects", "add", c.dir]);
		await w.cli(["start", "gamma"]);
		const gone = "00000000-0000-4000-8000-000000000000";
		const r = await w.cli(["stop", "--all", "--confirm", `${set},${gone}@0`, "--json"]);
		expect(r.code).toBe(1);
		expect(JSON.parse(r.out).results.map((x) => [x.id, x.outcome, x.did])).toEqual([[a.id, "done", "draining"], [b.id, "skipped", null], [gone, "skipped", null]]);
		expect([w.loops()[a.id].run, w.loops()[b.id].run, w.loops()[c.id].run]).toEqual([false, true, true]);
		// a terminal asks first, and acts on the set it showed
		const asked = [];
		expect((await w.cli(["stop", "--all"], { ask: async (q) => { asked.push(q); return true; } })).code).toBe(0);
		expect(asked).toEqual(["Stop these? [y/N] "]);
		expect([w.loops()[b.id].run, w.loops()[c.id].run]).toEqual([false, false]);
	});
});

describe("foreground run", () => {
	// run in a's checkout, with fake signals and a sleep that lets the case act between polls
	const follow = (w, a, argv, step) => {
		let send = () => {}, n = 0;
		return w.cli(argv, { cwd: a.dir, onSignal: (fn) => { send = fn; return () => {}; }, sleep: async () => { await step(n++, send); await w.settle(a); } });
	};

	test("starts the loop, follows it; Ctrl-C drains it and run exits 0 once it stopped", async () => {
		const w = await world(), a = w.checkout("alpha");
		await w.cli(["projects", "add", a.dir]);
		const r = await follow(w, a, ["run", "--host", "headless", "--model", "m1"], async (n, send) => {
			if (n === 0) w.takeLock(a, w.launches[0]);
			if (n === 1) send("SIGINT");
			if (n === 2) w.exitLoop(a, w.launches[0], 0);
		});
		expect(r.code).toBe(0);
		expect(w.launches.map((l) => l.argv.slice(-2))).toEqual([["--model", "m1"]]);
		expect(w.signals.map((s) => s.name)).toEqual(["SIGTERM"]);
		expect(r.out).toContain("Draining the loop");
		expect(r.out).toEndWith("The loop has exited.");
	});

	test("a second Ctrl-C stops it now; a hangup ends only the following, leaving the loop wanted", async () => {
		const w = await world(), a = w.checkout("alpha");
		await w.cli(["projects", "add", a.dir]);
		const twice = await follow(w, a, ["run"], async (n, send) => {
			if (n === 0) w.takeLock(a, w.launches[0]);
			if (n === 1) { send("SIGINT"); send("SIGINT"); }
			if (n === 2) w.exitLoop(a, w.launches[0], 0, false);
		});
		expect(twice.code).toBe(0);
		expect(w.signals.map((s) => s.name)).toEqual(["SIGTERM", "SIGUSR1"]);
		const hup = await follow(w, a, ["run"], async (n, send) => { if (n === 0) send("SIGHUP"); });
		expect([hup.code, hup.out]).toEqual([129, expect.stringContaining("the daemon keeps the loop running")]);
		expect(w.loops()[a.id].run).toBe(true);
	});

	test("a loop that fails to start again ends run with exit 1 and why", async () => {
		const w = await world(), a = w.checkout("alpha");
		await w.cli(["projects", "add", a.dir]);
		const r = await follow(w, a, ["run"], async (n) => {
			if (n === 0) { rmSync(join(a.dir, ".roundhouse/state.json")); w.launches[0].exit(1); } // its checkout lost its identity, then the loop died
			if (n > 0) await w.advance(120_000);
		});
		expect(r.code).toBe(1);
		expect(r.err).toContain("roundhouse run: the loop failed");
	});
});

describe("dispatch", () => {
	test("singular project is the Project view, never an old setup call; refused views and non-TUI commands never load OpenTUI", () => {
		const root = realpathSync(mkdtempSync(join(process.platform === "win32" ? process.env.TEMP : "/tmp", "rhd-")));
		cleanup.push(() => rmSync(root, { recursive: true, force: true }));
		const guard = join(root, "guard.js");
		writeFileSync(guard, `Bun.plugin({ setup(b) { b.onResolve({ filter: /opentui/ }, () => { throw new Error("OpenTUI loaded"); }); } });\n`);
		const main = join(import.meta.dir, "../../../apps/cli/main.ts");
		const env = { HOME: root, XDG_STATE_HOME: root, PATH: process.env.PATH };
		const run = (...args) => Bun.spawnSync([process.execPath, "--preload", guard, main, ...args], { cwd: root, env });
		const old = run("project", "setup", root, "--check", "true");
		expect([old.exitCode, old.stderr.toString()]).toEqual([2, expect.stringContaining("it is `roundhouse projects setup` now")]);
		for (const args of [["dashboard"], ["project", "alpha"]]) { // no terminal here: refused before anything loads
			const r = run(...args);
			expect([args, r.exitCode, r.stderr.toString()]).toEqual([args, 2, expect.stringContaining("the terminal views need a terminal")]);
		}
		for (const args of [["projects", "--help"], ["start", "--help"], ["stop", "--help"], ["--help"]]) {
			const r = run(...args);
			expect([args, r.exitCode, r.stderr.toString()]).toEqual([args, 0, ""]);
		}
	});
});
