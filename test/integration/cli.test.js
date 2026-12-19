// Child-process tests of roundhouse's shutdown glue: the real bin, loop, core and managed extension
// run in a scratch git repo against fake kata, tern, omp and caffeinate (test/support/loop-fixture.js).
// A session is a tab: the loop runs `tern new … -- env … omp …`, the fake tern (a shell script) starts that command as a
// child in the tab's directory, and the fake omp records itself, waits for release-<id>, sets the issue to review
// and exits; its status lands in exited-<block>, which `tern wait` reports. Nothing is typed into a tab.
// Nothing here touches the live loop, kata, tern or defaults.
// Only what a process shows is tested here, and each test says what in a `// process: ` line directly above it
// (above the loop, for a test a loop generates): a real signal reaching a real process, --stop and --stop --now
// delivered to another process by the lock's pid, a hard kill and the kernel's view of it, a change to the tool's own
// files under a running loop, supervise, lock takeover from a dead process, a Tern relaunch across restarts.
// What the loop decides is tested in-process in test/src/loop/loop-*.test.js, on test/support/loop-harness.js, which starts no process.
import { afterAll, describe, expect } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pidAlive } from "../../src/runtime/process.ts";
import { checksFile, cleanup, cli, concurrent as test, exited, exitOf, fixture, readRecord, scratchDir, setKata, startLoop, status, until as poll, waitFor, within } from "../support/loop-fixture.js";
import { identify, ignoreFile, stateDirOf } from "../support/identity.js";
import { gitIn } from "../support/git.js";
import { runCommand } from "../../src/runtime/command.ts";

const bun = process.execPath;

afterAll(() => cleanup()); // what a timed-out test left behind

// status --json polled until pred holds; its last read is in the timeout's message.
const until = async (fx, what, pred) => {
	let s;
	await poll(what, async () => pred(s = await status(fx)), 20_000, { every: 100, why: () => `: ${JSON.stringify(s)}${fx.dump()}` });
	return s;
};

// ── the whole way: generator, evaluator, merged on main ─────────────────────────────────────
// process: a real loop launches both sessions as tab programs, the evaluator's real `roundhouse merge` runs main's check
// through roundhouse verify under the real lock tool and fast-forwards main, and --stop drains the loop it all ran under
test("an issue goes from generator to evaluator to merged on main, and --stop drains the loop", async () => {
	const fx = await fixture();
	writeFileSync(fx.f("land-g1"), "");
	fx.release();
	const loop = startLoop(fx);
	await waitFor(fx, "g1 closed by its evaluator", () => fx.issue().status === "closed");
	await waitFor(fx, "the evaluator's run finalized", () => fx.jsonl().some((r) => r.role === "evaluator"));
	expect(fx.jsonl().map((r) => [r.id, r.role, r.exit])).toEqual([["g1", "generator", 0], ["g1", "evaluator", 0]]);
	expect(await gitIn(fx, "show", "main:landed-g1.txt")).toBe("g1");
	expect(await gitIn(fx, "log", "-1", "--format=%s", "main")).toBe("roundhouse#g1: land it");
	expect((await cli(fx, ["--stop"])).code).toBe(0);
	expect(await exited(fx, loop, "the loop to drain and exit")).toBe(0);
	expect(existsSync(fx.lockDir)).toBe(false);
}, 60_000);

// process: the same real loop and evaluator, on an issue filed with no status: kata.log is what the statuses' writes show
test("an issue filed with no status goes triage, ready, building, review, reviewing, approved, and no lane label is ever written", async () => {
	const fx = await fixture();
	setKata(fx, (s) => { s.issues.g1.metadata = {}; });
	writeFileSync(fx.f("land-g1"), "");
	fx.release();
	const loop = startLoop(fx);
	await waitFor(fx, "g1 closed by its evaluator", () => fx.issue().status === "closed");
	await waitFor(fx, "the evaluator's run finalized", () => fx.jsonl().some((r) => r.role === "evaluator"));
	const statuses = fx.lines("kata.log").map((l) => /meta set g1 work\.status (\w+)/.exec(l)?.[1]).filter(Boolean);
	expect([...new Set(statuses)]).toEqual(["triage", "ready", "building", "review", "reviewing", "approved"]);
	expect(fx.count("kata.log", /\blabel (add|rm)\b.*\b(needs-human|generating|evaluating|needs-review|needs-work|merging)\b/)).toBe(0);
	expect((await cli(fx, ["--stop"])).code).toBe(0);
	expect(await exited(fx, loop, "the loop to drain and exit")).toBe(0);
}, 60_000);

// ── drain: the loop outlives the running agent, then finalizes it and exits ─────────────────
describe("graceful shutdown", () => {
	// process: `roundhouse --stop` SIGTERMs the loop under the bin/roundhouse wrapper through the lock's pid, and the loop (a real process) drains
	test("--stop waits for the running agent and starts no evaluator", async () => {
		const fx = await fixture();
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		expect(fx.issue()).toMatchObject({ owner: "generator" });

		const pid = fx.loopPid(); // the loop under the bin/roundhouse wrapper
		const r = await cli(fx, ["--stop"]);
		expect(r).toMatchObject({ code: 0 });
		expect(r.out).toContain(`Asked loop ${pid} to drain`);
		await waitFor(fx, "the drain notice", () => loop.out.includes("Draining"));
		await fx.rounds("pause", 3); // the loop's own rounds go on: still waiting for the agent
		expect(loop.p.exitCode).toBeNull();
		expect(existsSync(fx.lockDir)).toBe(true);
		expect(fx.jsonl()).toHaveLength(0);

		fx.release(); // the agent ends: it sets g1 to review, which an undrained loop would hand to an evaluator
		expect(await exited(fx, loop, "the loop to exit after the agent ended")).toBe(0);

		expect(fx.jsonl()).toMatchObject([{ id: "g1", role: "generator", exit: 0, work: "review" }]);
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(1);
		expect(fx.count("kata.log", /\bunassign g1 --expect-owner generator/)).toBe(1);
		expect(fx.count("tern.log", /^tern new /)).toBe(1);
		expect(existsSync(fx.f("omp-g1.started")) && !readdirSync(fx.f(".")).some((n) => /^omp-.*\.started$/.test(n) && n !== "omp-g1.started")).toBe(true);
		expect(fx.issue()).toMatchObject({ owner: null, metadata: { "work.status": "review" } });
		expect(fx.records()).toEqual([]);
		expect(existsSync(fx.lockDir)).toBe(false);
	}, 60_000);

	// process: the real caffeinate a real loop starts, waiting on that loop's pid in the kernel's process table, gone once --stop drains the loop.
	// Skipped where there is no /usr/bin/caffeinate: Linux's systemd-inhibit is covered by loop-config.test.js and platform.test.js.
	test.skipIf(process.platform !== "darwin" || !existsSync("/usr/bin/caffeinate"))('keepAwake "idle" (macOS only, skipped elsewhere: needs the real /usr/bin/caffeinate): a real caffeinate -i -w <the loop\'s pid> runs while the loop does and is gone after --stop', async () => {
		const fx = await fixture({ keepAwake: "idle" });
		rmSync(join(fx.dir, "bin/caffeinate"));
		symlinkSync("/usr/bin/caffeinate", join(fx.dir, "bin/caffeinate")); // ahead of the guard's failing fake
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const pid = fx.loopPid(), pattern = `^caffeinate -i -w ${pid}$`;
		const running = async () => (await runCommand(["pgrep", "-f", pattern])).out.trim();
		await poll("caffeinate waiting on the loop", async () => (await running()) !== "", 10_000, { every: 100 });
		expect((await cli(fx, ["--stop"])).code).toBe(0);
		fx.release();
		expect(await exited(fx, loop, "the loop to drain and exit")).toBe(0);
		await poll("caffeinate to be gone", async () => (await running()) === "", 10_000, { every: 100 });
	}, 60_000);

	// process: a lock whose owner.json names a really dead pid is taken over by a real loop, one naming a really live pid is refused
	test("a loop takes over a lock whose owner pid is dead, and refuses one whose owner is alive", async () => {
		const fx = await fixture();
		const dead = Bun.spawn(["true"]);
		await exitOf(dead);
		mkdirSync(fx.lockDir, { recursive: true });
		writeFileSync(join(fx.lockDir, "owner.json"), JSON.stringify({ protocol: 2, pid: dead.pid, token: "old" }));
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const owner = JSON.parse(readFileSync(join(fx.lockDir, "owner.json"), "utf8"));
		expect(owner.pid).toBe(fx.loopPid());
		expect(owner.pid).not.toBe(dead.pid);
		expect(owner.token).not.toBe("old");
		fx.kill9(loop);

		const live = await fixture();
		const holder = Bun.spawn(["sleep", "60"]); // cleanup kills it with the fixture's processes
		live.procs.push(holder);
		mkdirSync(live.lockDir, { recursive: true });
		writeFileSync(join(live.lockDir, "owner.json"), JSON.stringify({ protocol: 2, pid: holder.pid, token: "theirs" }));
		const refused = startLoop(live);
		expect(await exited(live, refused, "the loop to refuse")).toBe(1);
		expect(refused.err + refused.out).toContain(`Another loop is running (pid ${holder.pid})`);
		expect(live.count("kata.log", /\bclaim\b/)).toBe(0);
		expect(JSON.parse(readFileSync(join(live.lockDir, "owner.json"), "utf8")).pid).toBe(holder.pid);
	}, 60_000);

	// process: a daemon's launch through the real bin/roundhouse: the loop is its child, under a pid of its own, and its
	// lock names the launch id; run --pause's paused file is there by the time the lock is
	test("run --checkout --launch: the loop under bin/roundhouse names its launch in its lock; --pause is written before it", async () => {
		const fx = await fixture();
		const id = JSON.parse(readFileSync(join(fx.repo, ".roundhouse/state.json"), "utf8")).id, launch = crypto.randomUUID();
		const loop = startLoop(fx, ["--slots", "1", "--checkout", id, "--launch", launch, "--pause"]);
		await waitFor(fx, "the loop's lock", () => fx.loopPid() !== null);
		const owner = JSON.parse(readFileSync(join(fx.lockDir, "owner.json"), "utf8"));
		expect(owner.launch).toBe(launch);
		expect(owner.pid).not.toBe(loop.p.pid);
		expect(JSON.parse(readFileSync(join(fx.state, "paused"), "utf8"))).toEqual({ run: owner.run });
		loop.stop();
		expect(await exited(fx, loop, "the loop to drain")).toBe(0);
	}, 60_000);

	// process: `roundhouse --stop --now` signals the loop by the lock's pid and the real `sleep 600` of the main check ends with it, while the agent's real process lives on
	test("--stop --now stops a running main check and leaves the session running", async () => {
		const fx = await fixture({ check: `sleep 600 & echo $! > "$FAKE_DIR/check.pid"; wait` });
		const loop = startLoop(fx);
		await waitFor(fx, "the main check to start", () => existsSync(fx.f("check.pid")) && readFileSync(fx.f("check.pid"), "utf8").endsWith("\n")); // the shell creates it before echo writes
		const check = Number(readFileSync(fx.f("check.pid"), "utf8"));
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const agent = Number(readFileSync(fx.f("omp-g1.started"), "utf8").split(" ")[0]);
		expect((await cli(fx, ["--stop", "--now"])).code).toBe(0);
		expect(await exited(fx, loop, "the loop to detach", 10_000)).toBe(0);
		await waitFor(fx, "the check to be gone", () => !pidAlive(check));
		expect(pidAlive(agent)).toBe(true);
	}, 60_000);

	// process: a SIGKILLed loop leaves its real check process running, which the next loop finds by pid (ps) and stops before it resets .main-check
	test("a loop killed outright mid main check leaves the check running; the next loop stops it before it resets .main-check", async () => {
		// The first run (the killed loop's) marks .main-check with an untracked file and sleeps; on SIGTERM it says whether
		// that file is still there, which a reset (git clean) of .main-check under it would have removed. The next run passes.
		const fx = await fixture({ check: `if [ -e "$FAKE_DIR/old-started" ]; then touch "$FAKE_DIR/new-started"; exit 0; fi; touch "$FAKE_DIR/old-started" built-here; trap 'if [ -e built-here ]; then echo intact; else echo reset; fi > "$FAKE_DIR/old-ended"; exit 143' TERM; sleep 600 & echo $! > "$FAKE_DIR/check.pid"; wait` });
		setKata(fx, (s) => { Object.assign(s.issues.g1.metadata, { "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human" }); }); // nothing to launch: the first loop only checks main
		// Not fx.loop(): its bun --no-orphans would pass the flag down to the loop's verify, which then dies with the loop,
		// as a loop the plugin starts doesn't. What this loop leaves running is killed by the fixture's path below.
		const first = Bun.spawn([bun, join(fx.tool, "bin/roundhouse"), "run", "--session", "pane", "--slots", "1"], { cwd: fx.repo, env: fx.env, stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: true });
		fx.procs.push(first);
		await waitFor(fx, "the first loop's main check to start", () => existsSync(fx.f("check.pid")) && readFileSync(fx.f("check.pid"), "utf8").endsWith("\n"));
		const check = Number(readFileSync(fx.f("check.pid"), "utf8"));
		process.kill(fx.loopPid(), "SIGKILL");
		first.kill("SIGKILL");
		await exitOf(first);
		await Bun.sleep(300);
		expect(pidAlive(check)).toBe(true); // its check outlives it
		const loop = startLoop(fx);
		await waitFor(fx, "the next loop's own main check", () => existsSync(fx.f("new-started")));
		expect(readFileSync(fx.f("old-ended"), "utf8").trim()).toBe("intact"); // ended before any reset of .main-check
		expect(pidAlive(check)).toBe(false);
		expect(loop.out).toMatch(/an earlier main check \(roundhouse verify pid \d+\) still runs in \S+\.main-check: asked it to stop/);
		await waitFor(fx, "the pass recorded", async () => checksFile(fx)?.results?.[await gitIn(fx, "rev-parse", "main")]?.status === "ok");
	}, 60_000);
});

// ── cleanup(): what it kills ─────────────────────────────────────────────────────────────────
// process: real processes and the kernel's view of their working directories (lsof, /proc on Linux), which a recycled pid can't fake
test("cleanup kills the fixture's own leftover, not a process that got a recorded pid or names the fixture in its argv", async () => {
	const fx = await fixture();
	const sh = (cwd, ...args) => Bun.spawn(["/bin/sh", "-c", "sleep 60; :", ...args], { cwd, stdin: "ignore", stdout: "ignore", stderr: "ignore" }); // `; :`: sh stays, its argv with it
	const own = sh(fx.repo); // detached from any spawn of the fixture's, as a session's sh is
	const reused = sh("/"); // an unrelated process that now has a pid the fixture recorded
	const naming = sh("/", `${fx.dir}/`); // an unrelated process whose argv names the fixture
	try {
		writeFileSync(fx.f("omp-x.started"), `${reused.pid} x`);
		writeFileSync(fx.f("check.pid"), String(own.pid));
		await cleanup([fx]);
		expect(await within(exitOf(own), 5_000, "the fixture's own process to die")).toBe(137);
		expect([pidAlive(reused.pid), pidAlive(naming.pid)]).toEqual([true, true]);
	} finally { reused.kill("SIGKILL"); naming.kill("SIGKILL"); own.kill("SIGKILL"); }
});

// ── files that real processes write at once: tower.json by concurrent towers, kata.json by concurrent kata calls ──
describe("files shared between processes", () => {
	// process: separate `roundhouse tower` processes racing to write tower.json (85a5): whole JSON each time, no temp file left
	test("tower.json survives concurrent towers", async () => {
		const fx = await fixture({}, { name: "alpha" });
		const dataDir = join(fx.dir, "plugin-data"), snapshotFile = join(dataDir, "tower.json");
		const beta = join(fx.dir, "beta");
		mkdirSync(beta);
		ignoreFile(beta);
		for (const args of [["init", "-q", "-b", "main"], ["add", ".roundhouse/.gitignore"], ["commit", "--allow-empty", "-qm", "init"]]) expect((await runCommand(["git", ...args], { cwd: beta, env: fx.env })).code).toBe(0);
		identify(beta, fx.env); // state present: a read, not "never run"
		const tower = async (...args) => {
			const p = await runCommand([bun, join(fx.tool, "bin/roundhouse"), "tower", ...args], { cwd: fx.repo, env: { ...fx.env, TERN_PLUGIN_DATA: dataDir } });
			expect(p.code).toBe(0);
			return JSON.parse(p.out);
		};
		const snapshot = () => JSON.parse(readFileSync(snapshotFile, "utf8")).repos;
		const project = (dir) => ["--project", dir];

		await tower(...project(fx.repo), ...project(beta));
		// concurrent towers over a large snapshot: always whole JSON, no temp file left behind
		const repos = snapshot();
		for (let i = 0; i < 300; i++) repos[`/gone/${i}`] = { ...repos[beta], dir: `/gone/${i}`, at: 1, status: { ...repos[beta].status, pad: "x".repeat(2_000) } };
		writeFileSync(snapshotFile, JSON.stringify({ repos }));
		await Promise.all(Array.from({ length: 8 }, (_, i) => tower(...project(i % 2 ? fx.repo : beta))));
		expect(Object.keys(snapshot())).toHaveLength(302);
		expect(readdirSync(dataDir)).toEqual(["tower.json"]);

		// --forget drops one project's entry (the host's Remove) and nothing else, even over the large snapshot
		expect((await runCommand([bun, join(fx.tool, "bin/roundhouse"), "tower", "--forget", `${beta}/`], { cwd: fx.repo, env: { ...fx.env, TERN_PLUGIN_DATA: dataDir } })).code).toBe(0);
		expect([beta in snapshot(), fx.repo in snapshot(), Object.keys(snapshot()).length]).toEqual([false, true, 301]);
	}, 60_000);

	// process: setKata's lock against the kata calls of a separate process writing kata.json at the same time
	test("setKata keeps kata.json whole and loses no write of a concurrent kata call", async () => {
		const fx = await fixture();
		const script = `const { kataCall } = await import(${JSON.stringify(join(import.meta.dir, "../support/fake-loop-kata.js"))}); for (let i = 0; i < 200; i++) await kataCall(["label", "add", "g1", "l" + i], process.env);`;
		const child = Bun.spawn([process.execPath, "-e", script], { env: fx.env, stdout: "pipe", stderr: "pipe" });
		for (let i = 0; i < 200; i++) setKata(fx, (s) => { s.issues.g1.metadata[`m${i}`] = i; });
		expect(await exitOf(child)).toBe(0);
		const g1 = fx.issue();
		expect(g1.labels.length).toBe(200);
		expect(Object.keys(g1.metadata).length).toBe(202); // intake.done, work.status and m0..m199
	}, 30_000);
});

// ── control from another terminal: --stop [--now] ───────────────────────────────────────────
describe("--stop, --pause, --resume and --slots", () => {
	const runs = (fx) => fx.lines("tern.log").filter((l) => /^tern new /.test(l));

	// process: `roundhouse --stop --now` signals (SIGUSR1) the real loop by the lock's pid; the loop exits at once, its agent's real process still alive, its lock gone, and the next real loop picks the session up
	test("--stop --now exits at once, leaving the running session for the next loop", async () => {
		const fx = await fixture();
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const pid = fx.loopPid();
		const r = await cli(fx, ["--stop", "--now"]);
		expect(r.code).toBe(0);
		expect(r.out).toContain(`Asked loop ${pid} to exit now`);
		expect(await exited(fx, loop, "the loop to exit now", 10_000)).toBe(0);
		expect(loop.out).toContain("Detaching: 1 session left running");
		expect(pidAlive(Number(readFileSync(fx.f("omp-g1.started"), "utf8").split(" ")[0]))).toBe(true);
		expect(fx.records().map((n) => readRecord(fx, n))).toMatchObject([{ id: "g1", state: "running" }]);
		expect(existsSync(fx.lockDir)).toBe(false);

		const next = startLoop(fx);
		await waitFor(fx, "the next loop to pick the session up", () => next.out.includes("picked up from the last run"));
		next.stop(); // a SIGTERM the loop may not have handled yet: wait for it, or g1's evaluator could launch
		await waitFor(fx, "the next loop to drain", () => next.out.includes("Draining"));
		fx.release();
		expect(await exited(fx, next, "the next loop to finalize and exit")).toBe(0);
		expect(fx.jsonl()).toMatchObject([{ id: "g1", exit: 0 }]);
		expect(runs(fx)).toHaveLength(1);
	}, 60_000);

	// process: on Windows `roundhouse --stop --now` leaves its signal as a file (signalLoop in src/loop/signals.ts) and a real headless loop
	// under the real bin/roundhouse reads it and exits
	test.skipIf(process.platform !== "win32")("--stop --now makes a real headless loop exit within 5 s (Windows only, skipped elsewhere: there --stop --now is a file the loop reads, not SIGUSR1)", async () => {
		const fx = await fixture();
		const loop = startLoop(fx);
		await fx.rounds("pause", 1); // past startup: its once-a-second rounds have begun
		expect((await cli(fx, ["--stop", "--now"])).code).toBe(0);
		const from = Date.now();
		expect(await exited(fx, loop, "the loop to exit now", 5_000)).toBe(0);
		expect(Date.now() - from).toBeLessThan(5_000);
		expect(existsSync(fx.lockDir)).toBe(false);
	}, 60_000);
});

// ── supervise: what the Tern plugin does about a project it keeps running ───────────────────
describe("supervise", () => {
	const ask = async (fx, p = {}) => {
		const r = await cli(fx, ["supervise", "--projects", JSON.stringify([{ dir: fx.repo, slots: 2, own: false, exit: null, since: null, backoff: 0, ...p }])]);
		expect(r.code).toBe(0);
		const a = JSON.parse(r.out);
		return { now: a.now, ...a.projects[0] };
	};
	// what the plugin gives it: no stdin, no TERN_PANE
	const headless = (fx, args) => { const l = fx.spawn(args); fx.loops.push(l); return l; };
	const ended = async (fx, loop, what) => { const code = await exited(fx, loop, what); return { status: code, stderr: loop.err, timedOut: false }; };

	// process: supervise starts real headless loops under the real bin/roundhouse wrapper, adopts them by the lock's pid, and sees a --stop --now detach as a stop
	test("Start opens agents in the project's session despite a pane elsewhere; a running loop is adopted, never started twice; a detach is a stop", async () => {
		const fx = await fixture({}, { name: "proj" });
		expect(await ask(fx)).toMatchObject({ act: "start", delay: 0, args: ["run", "--session", "proj", "--slots", "2"] });
		writeFileSync(fx.f("tabs/150"), join(fx.repo, "sub")); // a pane in the repo, in fake tern's session "pane"
		const a = await ask(fx, { name: "My Project" });
		expect(a.args).toEqual(["run", "--session", "My Project", "--slots", "2"]);
		const loop = headless(fx, a.args);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		expect(fx.count("tern.log", /^tern new session My Project --cwd /)).toBe(1);
		expect(await ask(fx, { since: a.now, own: true })).toMatchObject({ act: "running" });
		expect(await ask(fx, { since: null })).toMatchObject({ act: "running" }); // after a reload, or started by hand
		expect(await ask(fx, { since: null, restart: fx.loopPid() })).toMatchObject({ act: "restarting" }); // a Restart waits for the loop it detached
		expect(await ask(fx, { since: null, restart: fx.loopPid() + 1 })).toMatchObject({ act: "running" });
		await cli(fx, ["--stop", "--now"]);
		const exit = await ended(fx, loop, "the loop to detach");
		expect(exit.status).toBe(0);
		expect(await ask(fx, { since: a.now, exit: { ...exit, ms: 5_000 } })).toMatchObject({ act: "stopped" });
		expect(await ask(fx, { since: a.now })).toMatchObject({ act: "stopped" }); // what a reload sees: stopped.json
		expect(JSON.parse(readFileSync(join(fx.state, "stopped.json"), "utf8"))).toMatchObject({ how: "detached" });
	}, 60_000);

	// process: change the target session across a real detach while keeping the agent's process alive in its original tab.
	test("Restart waits for the old loop, adopts its agent and targets the project name with the same slots", async () => {
		const fx = await fixture({}, { name: "proj" });
		const loop = headless(fx, ["run", "--session", "S", "--slots", "2"]);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const old = await until(fx, "the loop's status", (s) => s.running && s.active.length === 1);
		expect(old).toMatchObject({ session: "S", slots: 2 });
		const kept = { since: null, restart: old.pid, name: "Project", slots: old.slots };
		expect(await ask(fx, kept)).toMatchObject({ act: "restarting" });
		expect((await cli(fx, ["--stop", "--now"])).code).toBe(0);
		const exit = await ended(fx, loop, "the loop to detach");
		const next = await ask(fx, { ...kept, exit: { ...exit, ms: 5_000 } }); // its detach wrote stopped.json and exited 0: no stop
		expect(next).toMatchObject({ act: "start", delay: 0, args: ["run", "--session", "Project", "--slots", "2"] });
		headless(fx, next.args);
		const now = await until(fx, "the next loop to adopt g1", (s) => s.running && s.pid !== old.pid && s.active.some((r) => r.id === "g1" && r.state === "running"));
		expect(now).toMatchObject({ session: "Project", slots: 2 });
		expect(pidAlive(Number(readFileSync(fx.f("omp-g1.started"), "utf8").split(" ")[0]))).toBe(true);
		expect(fx.count("tern.log", /^tern new /)).toBe(1); // adopted, not launched again
	}, 60_000);

	// process: a real loop SIGKILLed under its wrapper exits with a signal status and silent stderr, and real failing starts (a bad model probe, a missing bun) show their stderr to supervise
	test("a killed loop is started again, backing off; one that fails at startup, or exits at once saying why, is stopped with its error shown", async () => {
		const fx = await fixture();
		const since = (await ask(fx)).now;
		const loop = headless(fx, ["run", "--session", "T"]);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		process.kill(fx.loopPid(), "SIGKILL");
		const killed = await ended(fx, loop, "the wrapper to exit");
		expect(killed.stderr).toBe(""); // nothing said: a kill, not a failed start
		expect(await ask(fx, { since, exit: { ...killed, ms: 3_000 }, backoff: 4_000 })).toMatchObject({ act: "start", delay: 8_000 });
		expect(await ask(fx, { since, exit: { ...killed, ms: 90_000 }, backoff: 4_000 })).toMatchObject({ act: "start", delay: 1_000 });

		writeFileSync(join(fx.repo, ".roundhouse/config.json"), JSON.stringify({ check: "exit 0", model: "bad/x" }));
		const again = (await ask(fx, { since })).now;
		const bad = await ended(fx, headless(fx, ["run", "--session", "T"]), "the model probe to fail");
		expect(bad.status).toBe(1);
		const failed = await ask(fx, { since: again, exit: { ...bad, ms: 2_000 } });
		expect(failed).toMatchObject({ act: "failed" });
		expect(failed.error).toContain("Model bad/x (generator, evaluator) failed its startup probe");

		const late = (await ask(fx)).now;
		expect(await ask(fx, { since: late, exit: { status: 127, ms: 40, stderr: "env: bun: No such file or directory\n", timedOut: false } }))
			.toMatchObject({ act: "failed", error: "env: bun: No such file or directory" });
		expect((await status(fx)).startError).toMatchObject({ error: "env: bun: No such file or directory" }); // the block shows it
	}, 60_000);

	// process: supervise's real git (a shim that hangs or fails on PATH, killed on its real timeout) and a lock naming a really live pid
	test("a git that times out or fails transiently is retried, not a failure; a missing folder or one that isn't a checkout still fails", async () => {
		const fx = await fixture();
		const owner = Bun.spawn(["sleep", "60"]); // a live loop's pid; cleanup kills the lock's owner
		fx.procs.push(owner);
		mkdirSync(fx.lockDir, { recursive: true });
		writeFileSync(join(fx.lockDir, "owner.json"), JSON.stringify({ protocol: 2, pid: owner.pid }));
		expect(await ask(fx, { since: 1 })).toMatchObject({ act: "running" });
		const real = Bun.which("git");
		writeFileSync(join(fx.dir, "bin/git"), `#!/bin/sh\ncase "$*" in *--git-common-dir*) [ -e "$FAKE_DIR/git-hang" ] && exec sleep 30; [ -e "$FAKE_DIR/git-fail" ] && { echo "fatal: unable to read index: Resource busy" >&2; exit 128; } ;; esac\nexec ${real} "$@"\n`);
		chmodSync(join(fx.dir, "bin/git"), 0o755);
		writeFileSync(fx.f("git-hang"), "");
		const hung = await ask(fx, { since: 1 });
		expect(hung).toMatchObject({ act: "retry" });
		expect(hung.error).toContain("timed out");
		rmSync(fx.f("git-hang"));
		writeFileSync(fx.f("git-fail"), "");
		expect(await ask(fx, { since: 1 })).toMatchObject({ act: "retry", error: expect.stringContaining("Resource busy") });
		rmSync(fx.f("git-fail"));
		expect(await ask(fx, { since: 1 })).toMatchObject({ act: "running" });

		const missing = join(fx.dir, "nope"), plain = join(fx.dir, "plain");
		mkdirSync(plain);
		expect(await ask(fx, { dir: missing })).toMatchObject({ act: "failed", error: expect.stringContaining(`${missing} isn't a git checkout`) });
		expect(await ask(fx, { dir: plain })).toMatchObject({ act: "failed", error: expect.stringContaining(`${plain} isn't a git checkout: fatal: not a git repository`) });
	}, 60_000);

	// process: supervise's real git (a shim that fails with a real stderr, or hangs, on PATH) as the supervise process reads it
	test("a git that keeps failing other than by timing out is reported failed with its error once it has lasted a minute", async () => {
		const fx = await fixture();
		const real = Bun.which("git");
		writeFileSync(join(fx.dir, "bin/git"), `#!/bin/sh\ncase "$*" in *--git-common-dir*) [ -e "$FAKE_DIR/git-hang" ] && exec sleep 30; echo "fatal: detected dubious ownership in repository at '$PWD'" >&2; exit 128 ;; esac\nexec ${real} "$@"\n`);
		chmodSync(join(fx.dir, "bin/git"), 0o755);
		const first = await ask(fx, { since: 1 });
		expect(first).toMatchObject({ act: "retry", error: expect.stringContaining("detected dubious ownership") });
		expect(await ask(fx, { since: 1, retrying: first.now - 30_000 })).toMatchObject({ act: "retry" });
		expect(await ask(fx, { since: 1, retrying: first.now - 61_000 })).toMatchObject({ act: "failed", error: expect.stringContaining("fatal: detected dubious ownership") });
		writeFileSync(fx.f("git-hang"), "");
		expect(await ask(fx, { since: 1, retrying: first.now - 600_000 })).toMatchObject({ act: "retry", error: expect.stringContaining("timed out") }); // a timeout never ends a live loop's run
	}, 60_000);

	// process: supervise reads a real read-only state dir (EACCES).
	test("one malformed or unwritable project gets retry with its error while a healthy one is answered", async () => {
		const fx = await fixture({}, { name: "proj" });
		const other = join(fx.dir, "other");
		expect((await runCommand(["git", "init", "-q", other])).code).toBe(0);
		const otherState = identify(other, fx.env);
		chmodSync(otherState, 0o555); // its start-error.json can't be saved
		const good = { dir: fx.repo, slots: 2, own: false, exit: null, since: null, backoff: 0 };
		const crashed = { ...good, dir: other, since: 1, exit: { status: 127, ms: 40, stderr: "env: bun: No such file or directory\n", timedOut: false } };
		const r = await cli(fx, ["supervise", "--projects", JSON.stringify([{ slots: 2 }, crashed, good])]);
		chmodSync(otherState, 0o755);
		expect(r.code).toBe(0);
		const [none, bad, ok] = JSON.parse(r.out).projects;
		expect(none).toMatchObject({ dir: null, act: "retry", error: expect.stringContaining("without a dir") });
		expect(bad).toMatchObject({ dir: other, act: "retry", error: expect.stringContaining("EACCES") });
		expect(ok).toMatchObject({ dir: fx.repo, act: "start", args: ["run", "--session", "proj", "--slots", "2"] });
	}, 60_000);
});

// ── updates: a loop runs the code it started with until it is stopped ─────────────────────
describe("updates", () => {
	// process: the tool's own source files change on disk under a running real loop, which keeps the code it loaded, and a restarted real loop loads the new code
	test("a change to the tool's own files neither stops nor restarts the loop; the tower says an update waits until a restart runs it", async () => {
		const fx = await fixture({}, { ownTool: true });
		// the Update fact roundhouse tower (run from the changed tool, as the plugin's install runs it) gives the project's card
		const update = async () => {
			const p = await runCommand([bun, join(fx.tool, "bin/roundhouse"), "tower", "--project", fx.repo], { cwd: fx.repo, env: fx.env });
			expect(p.code).toBe(0);
			return JSON.parse(p.out).notices.find((n) => n.key.startsWith("update "))?.sub ?? null;
		};
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const pid = fx.loopPid();
		expect(await update()).toBeNull();

		const f = join(fx.tool, "src/loop/loop.ts");
		writeFileSync(f, `${readFileSync(f, "utf8")}\nconsole.log("new code running");\n`);
		for (const d of ["bin", "omp/extensions", "omp/prompts"]) writeFileSync(join(fx.tool, d, "changed.txt"), "");
		expect(await update()).toBe("Restart runs it"); // a listed project's loop: the block's Restart
		setKata(fx, (s) => { s.issues.g2 = { short_id: "g2", title: "Issue g2", status: "open", labels: [], owner: null, priority: 1, created_at: "2026-01-02T00:00:00Z", metadata: {} }; });
		fx.release(); // g1's generator ends: this loop finalizes it and admits g2 (and g1's evaluator)
		await waitFor(fx, "g1 to be finalized", () => fx.jsonl().some((r) => r.id === "g1" && r.role === "generator"));
		await waitFor(fx, "g2 to launch", () => existsSync(fx.f("omp-g2.started")));
		expect([fx.loopPid(), loop.p.exitCode]).toEqual([pid, null]);
		expect(loop.out).not.toContain("new code running");
		expect(await update()).toBe("Restart runs it");
		loop.stop();
		fx.release("g2");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);

		const next = startLoop(fx);
		await until(fx, "the next loop", (s) => s.running);
		expect(next.out).toContain("new code running");
		expect(await update()).toBeNull();
		next.stop();
		expect(await exited(fx, next, "the next loop to exit")).toBe(0);
	}, 90_000);

	// process: the loop's modules (src/loop/loop.ts's parts in files of their own) are code the running loop loaded at start, as src/loop/loop.ts is
	test("a change to any of the loop's modules under a running loop shows the update, as a change to src/loop/loop.ts does", async () => {
		const fx = await fixture({}, { ownTool: true });
		const update = async () => {
			const p = await runCommand([bun, join(fx.tool, "bin/roundhouse"), "tower", "--project", fx.repo], { cwd: fx.repo, env: fx.env });
			expect(p.code).toBe(0);
			return JSON.parse(p.out).notices.find((n) => n.key.startsWith("update "))?.sub ?? null;
		};
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		expect(await update()).toBeNull();
		for (const m of ["loop/intake", "loop/landings", "loop/main-check", "publish/pulls", "loop/waiting", "loop/worktrees", "integrations/tern-host", "loop/runs", "loop/admission", "issues/status"]) {
			const f = join(fx.tool, `src/${m}.ts`), was = readFileSync(f, "utf8");
			writeFileSync(f, `${was}\n// changed\n`);
			expect([m, await update()]).toEqual([m, "Restart runs it"]);
			writeFileSync(f, was);
			expect([m, await update()]).toEqual([m, null]);
		}
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 90_000);
});

// ── bare roundhouse: loops are started with roundhouse start, or from the Tern block ────────
// process: bin/roundhouse itself refuses a bare invocation (and the pane-era flags) with exit 2 before it starts any loop code
test("bare roundhouse and its pane-era flags start no loop: they point at roundhouse start and the Roundhouse block, list the everyday commands, and exit 2", async () => {
	const fx = await fixture();
	for (const args of [[], ["--model", "a/b"]]) { // bare --slots N is a control of the running loop now (y2vh)
		const r = await cli(fx, args);
		expect(r.code).toBe(2);
		expect(r.out).toBe("");
		expect(r.err).toStartWith("Loops are started with roundhouse start (roundhouse run follows one in the foreground), or from the Roundhouse block in Tern (Roundhouse: Open overview).\nEveryday:\n  roundhouse doctor");
		expect(r.err).not.toContain("no longer");
		expect(r.err).not.toContain("Less often:");
	}
	expect(fx.count("tern.log", /./)).toBe(0);
	expect(fx.count("kata.log", /./)).toBe(0);
	expect(readdirSync(fx.state)).toEqual(["project.json"]); // only the identity record init leaves: nothing written
}, 30_000);

// process: bin/roundhouse prints the same text, exit 0, for help, --help and -h
test("roundhouse help, --help and -h print the usage and the installed version, exit 0", async () => {
	const fx = await fixture();
	const outs = [];
	for (const args of [["help"], ["--help"], ["-h"]]) {
		const r = await cli(fx, args);
		expect([args[0], r.code, r.err]).toEqual([args[0], 0, ""]);
		outs.push(r.out);
	}
	expect(new Set(outs).size).toBe(1);
	const version = (await cli(fx, ["--version"])).out.trim();
	expect(outs[0].split("\n").slice(0, 3).join("\n")).toContain("roundhouse doctor");
	expect(outs[0].split("\n").slice(0, 3).join("\n")).not.toContain("roundhouse run");
	expect(outs[0]).toEndWith(`Every command in full: docs/cli.md\nroundhouse ${version}\n`);
	expect(fx.count("tern.log", /./)).toBe(0);
}, 30_000);

// process: bin/roundhouse names a command it doesn't know (exit 2, usage) and prints doctor's version for --version
test("roundhouse bogus names the unknown command and exits 2; roundhouse --version prints doctor's version", async () => {
	const fx = await fixture();
	const bogus = await cli(fx, ["bogus"]);
	expect([bogus.code, bogus.out]).toEqual([2, ""]);
	expect(bogus.err).toStartWith('roundhouse: unknown command "bogus".\nusage: roundhouse ');
	const doctor = JSON.parse((await cli(fx, ["doctor", "--json"])).out).findings.find((f) => f.area === "tool" && f.data?.version !== undefined).data.version;
	expect(doctor).toMatch(/^\d+\.\d+\.\d+/);
	const v = await cli(fx, ["--version"]);
	expect([v.code, v.out.trim(), v.err]).toEqual([0, doctor, ""]);
	expect(fx.lines("tern.log").filter((l) => l !== "tern --version")).toEqual([]); // doctor asks tern its version, nothing else
}, 30_000);

// process: bin/roundhouse refuses --dry-run beside a subcommand (exit 2, usage) instead of running dry-run or the subcommand
test("--dry-run with a subcommand is a usage error", async () => {
	const fx = await fixture();
	for (const args of [["merge", "b", "--dry-run"], ["verify", "--dry-run"], ["reply", "--dry-run"], ["bogus", "--dry-run"], ["run", "--dry-run"]]) {
		const r = await cli(fx, args);
		expect([args.join(" "), r.code, r.out]).toEqual([args.join(" "), 2, ""]);
		expect(r.err).toContain("usage: roundhouse");
	}
	expect(fx.count("kata.log", /./)).toBe(0);
}, 30_000);

// process: an installed copy reached through a symlink in another folder (as ~/.local/bin/roundhouse is), run from a
// project, finds its own version, help, commands, prompts and extensions, never the checkout the tests run from
test("an installed copy run through a symlink elsewhere resolves itself: version, help, init's links, doctor, and a session's extensions and prompt", async () => {
	const fx = await fixture({}, { ownTool: true });
	const link = join(fx.dir, "local-bin/roundhouse");
	mkdirSync(join(fx.dir, "local-bin"));
	symlinkSync(join(fx.tool, "bin/roundhouse"), link);
	const rh = (...args) => runCommand([bun, link, ...args], { cwd: fx.repo, env: fx.env });
	const version = JSON.parse(readFileSync(join(fx.tool, "package.json"), "utf8")).version;
	expect(await rh("--version")).toMatchObject({ code: 0, out: version });
	expect((await rh("--help")).out).toEndWith(`roundhouse ${version}`);
	writeFileSync(join(fx.repo, ".kata.toml"), `[project]\nname = "repo"\n`); // bound already: this fake kata has no init
	const init = await rh("init", "--check", "exit 0");
	expect([init.code, init.err]).toEqual([0, ""]);
	const prompts = readdirSync(join(fx.tool, "omp/prompts")).filter((n) => n.endsWith(".md")).sort();
	expect(prompts).toContain("roundhouse-next.md");
	const agent = join(fx.env.HOME, ".omp/agent/prompts");
	for (const n of prompts) expect(readlinkSync(join(agent, n))).toBe(join(fx.tool, "omp/prompts", n));
	expect(existsSync(join(fx.repo, ".omp/extensions/kata.js"))).toBe(false);
	const links = async () => JSON.parse((await rh("doctor", "--json")).out).findings.filter((f) => f.area === "links");
	expect((await links()).filter((f) => f.status !== "ok")).toEqual([]); // setup and doctor agree
	rmSync(join(agent, "roundhouse-plan.md"));
	expect((await links()).filter((f) => f.status !== "ok").map((f) => f.data?.path ?? f.text)).toEqual([join(agent, "roundhouse-plan.md")]);

	const loop = startLoop(fx);
	await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.argv")));
	const argv = readFileSync(fx.f("omp-g1.argv"), "utf8").split("\n").filter(Boolean);
	expect(argv.filter((a, i) => argv[i - 1] === "-e")).toEqual([join(fx.tool, "omp/extensions/roundhouse.ts")]);
	expect(argv.at(-1)).toStartWith("/roundhouse-next generator g1");
	for (const n of prompts) expect(readlinkSync(join(agent, n))).toBe(join(fx.tool, "omp/prompts", n)); // the loop relinked the missing one
	loop.stop();
	fx.release();
	expect(await exited(fx, loop, "the loop to exit")).toBe(0);
}, 60_000);

// ── roundhouse tower's arguments, as the Tern plugin's host passes them ──────────────────────
// process: bin/roundhouse exits with tower's usage error (2) and prints its usage on stderr, as the host sees them
test("tower --project, --keep or --wanted with no value is a usage error: exit 2, usage on stderr, nothing drawn", async () => {
	const fx = await fixture();
	for (const flag of ["--project", "--keep", "--wanted", "--forget"]) {
		for (const args of [[flag], ["--project", fx.repo, flag]]) {
			const r = await cli(fx, ["tower", ...args]);
			expect([args, r.code, r.out]).toEqual([args, 2, ""]);
			expect(r.err).toStartWith("usage: roundhouse tower ");
		}
	}
}, 30_000);


// ── a session's environment through a real launch ───────────────────────────────────────────
// process: the real loop's `tern new tab … -- env K=V … omp` run by the fake tern as a real program, so env and the shell between them pass the value.
test.skipIf(process.platform === "win32")("a value with spaces, quotes, = and non-ASCII reaches a session's omp intact through a real launch: its PATH, this tool's bin first (macOS and Linux; Windows' launcher has test/src/runtime/launch.test.js)", async () => {
	const fx = await fixture();
	fx.env.PATH += ':/nowhere/a b"c=d é';
	const loop = startLoop(fx);
	await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.argv")));
	expect(readFileSync(fx.f("omp-g1.path"), "utf8")).toBe(`${join(fx.tool, "bin")}:${dirname(process.execPath)}:${fx.env.PATH}`); // then the loop's own Bun
	fx.release();
	loop.stop();
	expect(await exited(fx, loop, "the loop to exit")).toBe(0);
}, 60_000);

// ── a session across restarts of Tern ───────────────────────────────────────────────────────
// A Tern restart runs a live tab's omp again in the same block (the fake tern's relaunch), as tern 0.9.40 does: omp's own
// arguments and --restore, without the env or the prompt; the --session-id the loop started it with is dropped (the
// plugin's reopen filter: omp refuses it beside --restore) and names the session restored. The loop adopts it: the session goes on there,
// managed again (the env omp/extensions/roundhouse.ts reads back), under the same omp session id, the loop starts no other omp, and the run's status is what that omp
// exits with. (A restarted loop adopting a session's tab is in-process: test/src/loop/loop-*.test.js.)
describe("a session across restarts", () => {
	const envOf = (fx) => readFileSync(fx.f("omp-g1.env"), "utf8").trim().split(" "); // cwd, ROUNDHOUSE_MANAGED, ROUNDHOUSE_SESSION, roundhouse on PATH
	const sessionOf = (argv) => argv[argv.indexOf("--session-id") + 1];
	// The relaunched omp's own arguments, as Tern runs them: the first omp's from `omp` on, its prompt and --session-id
	// dropped, then --restore and that session's file.
	const relaunched = (fx, argv) => {
		const sid = sessionOf(argv), at = argv.indexOf("--session-id");
		expect(sid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
		expect(fx.lines("omp-g1.argv")).toEqual([...argv.slice(0, at), ...argv.slice(at + 2, -1), "--restore", fx.f(`session-101_${sid}.jsonl`)]);
	};
	const relaunch = async (fx) => expect((await runCommand(["tern", "relaunch", "101"], { env: fx.env })).code).toBe(0);
	// The loop's nth `tern wait` on g1's tab, logged once that wait has found the tab's program (the fake tern's
	// generation): a kill or relaunch before the first would leave that loop no wait on the old omp at all.
	const waited = (fx, n, what) => waitFor(fx, what, () => fx.count("tern.log", /^tern wait 101 /) === n);
	// The first loop launches g1 and is killed (SIGKILL: nothing of it is cleaned up) while it waits on g1's omp.
	async function killedMidSession(fx) {
		const first = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.argv"))); // written last
		const env = envOf(fx), argv = fx.lines("omp-g1.argv");
		await waited(fx, 1, "the first loop to wait on the tab");
		fx.kill9(first);
		await exited(fx, first, "the first loop to die", 10_000);
		return { env, argv };
	}
	const pickedUp = (fx, loop) => waitFor(fx, "the next loop to pick g1 up", () => loop.out.includes("picked up from the last run"));
	// g1's run, finalized once with that status and the first omp's session id: launched once, its claim released, no record left.
	function finalizedWith(fx, exit, first) {
		expect(fx.jsonl()).toMatchObject([{ id: "g1", exit, omp: { session: sessionOf(first.argv) } }]);
		expect(fx.count("tern.log", /^tern new /)).toBe(1);
		expect(fx.count("kata.log", /\bunassign g1 --expect-owner generator/)).toBe(1);
		expect(fx.records()).toEqual([]);
		// exit 0 closes its tab; a failed session's stays to read
		expect(fx.count("tern.log", /^tern close 101 --window $/)).toBe(exit ? 0 : 1);
	}

	// process: a real `tern relaunch` kills the tab's old omp process and starts its command again in the same block while no loop runs; a real next loop adopts it
	test("a tab Tern relaunched while no loop ran: the session goes on in it, managed, and the next loop finalizes it with that run's status", async () => {
		const fx = await fixture({ limits: { infra: 1 } }); // the failed session drains the loop
		const first = await killedMidSession(fx);
		for (const n of ["omp-g1.env", "omp-g1.argv"]) rmSync(fx.f(n));
		await relaunch(fx);
		await waitFor(fx, "the relaunched agent to start", () => existsSync(fx.f("omp-g1.argv")));
		expect(envOf(fx)).toEqual(first.env); // the same worktree, managed, the same session, this tool's roundhouse first on PATH
		relaunched(fx, first.argv);
		const loop = startLoop(fx);
		await pickedUp(fx, loop);
		writeFileSync(fx.f("exit-g1"), "5");
		expect(await exited(fx, loop, "the loop to finalize g1 and drain")).toBe(0);
		finalizedWith(fx, 5, first);
	}, 60_000);

	// process: a real `tern relaunch` kills the old omp process under a running real loop, whose `tern wait` child ends with it and is asked again
	test("a tab Tern relaunches under a running loop: the wait that ended with the old omp is asked again, the run ends with the new omp's status, and its mcpServers limit stays", async () => {
		const fx = await fixture({ limits: { infra: 1 }, mcpServers: ["allowed"] });
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.argv"))); // written last
		const first = { env: envOf(fx), argv: fx.lines("omp-g1.argv") };
		await waited(fx, 1, "the loop to wait on the old omp");
		for (const n of ["omp-g1.env", "omp-g1.argv"]) rmSync(fx.f(n));
		await relaunch(fx); // its old omp is killed: no status from it reaches the run
		await waitFor(fx, "the relaunched agent to start", () => existsSync(fx.f("omp-g1.argv")));
		expect(envOf(fx)).toEqual(first.env);
		relaunched(fx, first.argv);
		// the relaunched omp's own arguments still carry the limit: --only-mcp, and the overlay its --config names
		const again = fx.lines("omp-g1.argv");
		expect(again[again.indexOf("--only-mcp") + 1]).toBe("allowed");
		expect(JSON.parse(readFileSync(again[again.indexOf("--config") + 1], "utf8")).mcp).toEqual({ allowedServers: ["allowed"] });
		await waited(fx, 2, "the loop to wait on the relaunched tab");
		expect(fx.jsonl()).toEqual([]);
		writeFileSync(fx.f("exit-g1"), "5");
		expect(await exited(fx, loop, "the loop to finalize g1 and drain")).toBe(0);
		finalizedWith(fx, 5, first);
	}, 60_000);
});

// ── reply on a terminal ─────────────────────────────────────────────────────────────────────
describe("reply", () => {
	// process: the real bin/roundhouse with a real terminal (a pty) on its stdin, which a reply without -m would sit reading
	test("reply without -m on a terminal exits with the usage line instead of waiting for input, posting nothing", async () => {
		const fx = await fixture();
		setKata(fx, (s) => { Object.assign(s.issues.g1.metadata, { "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human" }); });
		let out = "";
		const dec = new TextDecoder();
		const p = Bun.spawn([bun, join(fx.tool, "bin/roundhouse"), "reply", "g1"], { cwd: fx.repo, env: fx.env, terminal: { cols: 200, rows: 24, data(_, d) { out += dec.decode(d, { stream: true }); } } });
		fx.procs.push(p);
		expect(await within(exitOf(p), 10_000, "roundhouse reply g1 on a terminal")).toBe(2);
		await waitFor(fx, "its output", () => out.includes("usage: roundhouse reply <id> [--budget <usd>] [--hold <hold>] [--accept <key>]… [--checkout <uuid>] [-m <text>]")); // the pty's output can trail the exit
		expect(fx.count("kata.log", /^(comment|label)/)).toBe(0);
		expect(fx.issue().metadata).toMatchObject({ "work.status": "blocked", "work.attention": "needs-human" });
	}, 30_000);
});

// fixture() proves its init commit with rev-parse HEAD, so a git that returns exit 0 and no output (roundhouse#3rn5) fails loudly in setup.
// process: fixture() runs a real git, here a shim on PATH that exits 0 printing nothing for commit and rev-parse
test("fixture names the step when git leaves it without a HEAD", async () => {
	const shim = scratchDir("no-head-"), real = Bun.which("git");
	writeFileSync(join(shim, "git"), `#!/bin/sh\ncase "$*" in *commit*|*rev-parse*) exit 0;; esac\nexec ${real} "$@"\n`);
	chmodSync(join(shim, "git"), 0o755);
	const path = process.env.PATH;
	process.env.PATH = `${shim}:${path}`;
	let made; // fixture() reads PATH before its first await: restoring it at once keeps concurrent tests off the shim
	try { made = fixture(); } finally { process.env.PATH = path; }
	await expect(made).rejects.toThrow("fixture: initial commit left the repo without a HEAD");
});

// ── one project, one state dir ──────────────────────────────────────────────────────────────
// process: a real loop in the main checkout holds the lock in the project's state dir; a real `roundhouse run` from a
// linked worktree of the same repo resolves to that same state dir (through the main checkout's identity) and is refused
test("a loop in the main checkout and roundhouse run from a linked worktree share one lock: the second is refused", async () => {
	const fx = await fixture();
	const loop = startLoop(fx);
	await waitFor(fx, "the loop's lock", () => fx.loopPid() !== null);
	const linked = join(fx.dir, "linked");
	await gitIn(fx, "worktree", "add", "-q", "--detach", linked);
	const second = await cli(fx, ["run", "--session", "other", "--slots", "1"], 15_000, linked);
	expect(second.code).not.toBe(0);
	expect(second.err).toContain(`Another loop is running (pid ${fx.loopPid()})`);
	expect(readdirSync(join(linked, ".roundhouse"))).not.toContain("state.json"); // identity lives in the main checkout only
	expect((await cli(fx, ["--stop"], 15_000, linked)).code).toBe(0); // the linked worktree finds the main checkout's loop too
	expect(await exited(fx, loop, "the first loop to drain and exit")).toBe(0);
}, 60_000);

// process: two real clones of one origin (same folder name, same remote, same committed .kata.toml) each run roundhouse init
// and a loop: the init gives each its own state dir under the shared XDG state home, and neither loop sees the other
test("two clones of the same origin get their own state dirs: their loops hold separate locks and don't see each other", async () => {
	const fx = await fixture({}, { name: "proj" });
	writeFileSync(join(fx.repo, ".kata.toml"), `[project]\nname = "proj"\n`);
	await gitIn(fx, "add", ".kata.toml");
	await gitIn(fx, "commit", "-q", "-m", "bind kata");
	// the fake kata (test/support/loop-fixture.js) can't `projects show`, which init asks; everything else is its own
	const shim = scratchDir("kata-show-");
	writeFileSync(join(shim, "kata"), `#!/bin/sh\n[ "$1 $2" = "projects show" ] && { echo '{"project":{"name":"proj"},"aliases":[]}'; exit 0; }\nexec ${join(fx.dir, "bin/kata")} "$@"\n`);
	chmodSync(join(shim, "kata"), 0o755);
	fx.env.PATH = `${shim}:${fx.env.PATH}`;
	const sh = async (cwd, ...args) => { const r = await runCommand(args, { cwd, env: fx.env }); expect([args.join(" "), r.code, r.err]).toEqual([args.join(" "), 0, ""]); };
	const origin = join(fx.dir, "origin.git");
	await sh(fx.dir, "git", "clone", "-q", "--bare", fx.repo, origin);
	const [a, b] = [join(fx.dir, "a/proj"), join(fx.dir, "b/proj")];
	for (const c of [a, b]) {
		mkdirSync(join(c, ".."), { recursive: true });
		await sh(fx.dir, "git", "clone", "-q", origin, c);
		const init = await cli(fx, ["init"], 30_000, c);
		expect([init.code, init.err]).toEqual([0, ""]);
	}
	const [stateA, stateB] = [stateDirOf(a, fx.env), stateDirOf(b, fx.env)];
	expect(stateA).not.toBe(stateB);
	expect(stateA).not.toBe(fx.state);

	const loopA = fx.spawn(["run", "--session", "a", "--slots", "1"], "ignore", {}, a);
	await waitFor(fx, "clone a's loop lock", () => existsSync(join(stateA, "loop.lock/owner.json")));
	expect(existsSync(join(stateB, "loop.lock"))).toBe(false);
	const stopB = await cli(fx, ["--stop"], 15_000, b); // b has no loop: a's isn't b's
	expect(stopB.code).not.toBe(0);
	expect(stopB.err).toContain("No loop is running");
	expect(existsSync(join(stateA, "loop.lock/owner.json"))).toBe(true);
	expect((await cli(fx, ["--stop"], 15_000, a)).code).toBe(0);
	expect(await exited(fx, loopA, "clone a's loop to drain and exit")).toBe(0);
}, 90_000);
