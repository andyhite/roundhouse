// What the loop decides, run in-process: Restarts, drains and controls: signals, drain and detach, headless runs, controls of a running loop, recovery, lost locks and sessions across restarts.
// Run on test/support/loop-harness.js (startLoop with the fixture's fake commands and a fake clock; no process starts); the shared
// helpers are test/support/loop-helpers.js's. What only a process shows is test/integration/cli.test.js's.
import { afterAll, describe, expect, spyOn } from "bun:test";
import * as fs from "node:fs";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { stepLines } from "../../../src/loop/records.ts";
import { createScope, dropScope, endScope, readScopes, reserveMember, settleScope } from "../../../src/loop/scopes.ts";
import { main as towerMain } from "../../../src/tower/tower.ts";
import { cli, fixture, gitIn, NOTIFY_LOG, startLoop, status } from "../../support/loop-harness.js";
import { identify } from "../../support/identity.js";
import { feed, until } from "../../support/loop-helpers.js";
import { checksFile, claimRecord, cleanup, exited, concurrent as test, owned, readRecord, runsDir, setKata, waitFor } from "../../support/loop-fixture.js";

afterAll(() => cleanup());

// ── signals and controls the loop must survive or answer briefly ───────────────────────────
describe("signals and controls", () => {
	test("a second Ctrl-C during startup recovery waits for recovery, then detaches", async () => {
		const fx = await fixture();
		const real = fx.loopRun;
		let held = false, release;
		const hold = new Promise((r) => { release = r; });
		// recovery's first command: the tern view's tern inspect (nothing before it asks tern anything)
		fx.loopRun = (cmd, opts) => (cmd[0] === "tern" && cmd[1] === "inspect" && !held ? (held = true, fx.track(hold.then(() => real(cmd, opts)))) : real(cmd, opts));
		const loop = startLoop(fx);
		await waitFor(fx, "recovery's tern inspect", () => held);
		loop.p.kill("SIGINT");
		loop.p.kill("SIGINT");
		for (let i = 0; i < 50; i++) await fx.step();
		expect(loop.handle.code).toBeUndefined(); // recovery is still in flight
		expect(loop.out).toContain("Asked to exit now");
		release();
		expect(await exited(fx, loop, "the loop to detach after recovery")).toBe(0);
		expect(loop.out).toContain("Detaching");
		expect(fx.count("kata.log", /\bclaim g1\b/)).toBe(0); // it admitted nothing on its way out
	}, 30_000);

	test("an owner that can't be written (a full disk) ends the start with no loop.lock left, so the next start runs", async () => {
		const fx = await fixture();
		const lock = join(fx.state, "loop.lock"), real = fs.openSync;
		const full = spyOn(fs, "openSync").mockImplementation((p, ...rest) => {
			if (typeof p === "string" && p.startsWith(join(lock, "owner.json"))) throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
			return real(p, ...rest);
		});
		let loop;
		try {
			loop = startLoop(fx);
			expect(await exited(fx, loop, "the failed start")).not.toBe(0);
		} finally { full.mockRestore(); }
		expect(loop.err + loop.out).toContain("ENOSPC");
		expect(existsSync(lock)).toBe(false);
		const next = startLoop(fx);
		await waitFor(fx, "the next start to take the lock", () => existsSync(join(lock, "owner.json")));
		next.stop();
		fx.release();
		expect(await exited(fx, next, "the next loop to drain")).toBe(0);
	}, 30_000);

	test("a loop starts and runs when caffeinate is on PATH but can't start", async () => {
		const fx = await fixture();
		const real = fx.loopSpawn;
		fx.loopSpawn = (cmd, opts) => {
			if (cmd[0] === "caffeinate") throw Object.assign(new Error('Executable not found in $PATH: "caffeinate"'), { code: "ENOENT" }); // as Bun.spawn throws it
			return real(cmd, opts);
		};
		const loop = startLoop(fx);
		await waitFor(fx, "the session to start", () => existsSync(fx.f("omp-g1.argv")));
		expect(loop.out).toContain('caffeinate couldn\'t start (Executable not found in $PATH: "caffeinate")');
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 30_000);

	test("on Linux without systemd-inhibit on PATH, the feed says so once, no inhibitor starts, and sessions launch with their keepAwake", async () => {
		const fx = await fixture();
		// A PATH with no systemd-inhibit, whatever this host has (Ubuntu's is in /usr/bin): each directory holding one is
		// replaced by a directory of links to everything else in it.
		fx.env.PATH = fx.env.PATH.split(":").map((d, i) => {
			if (!existsSync(join(d, "systemd-inhibit"))) return d;
			const copy = fx.f(`path-${i}`);
			mkdirSync(copy);
			for (const name of readdirSync(d)) if (name !== "systemd-inhibit") symlinkSync(join(d, name), join(copy, name));
			return copy;
		}).join(":");
		const real = fx.loopSpawn, spawned = [];
		fx.loopSpawn = (cmd, opts) => { spawned.push(cmd[0]); return real(cmd, opts); };
		const loop = startLoop(fx, undefined, { platform: "linux" });
		await waitFor(fx, "the session to start", () => existsSync(fx.f("omp-g1.overlay")));
		expect(loop.out.split("keep-awake off: systemd-inhibit isn't on PATH; the machine may sleep while sessions run.").length - 1).toBe(1);
		expect(spawned.filter((c) => c === "caffeinate" || c === "systemd-inhibit")).toEqual([]);
		expect(JSON.parse(readFileSync(fx.f("omp-g1.overlay"), "utf8")).power).toEqual({ sleepPrevention: "idle" });
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 30_000);

	test("a reply's clear that can't be applied is reported and the loop keeps running", async () => {
		const fx = await fixture();
		setKata(fx, (s) => { s.issues.g1.metadata = { "intake.done": "done", "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human" }; }); // nothing to launch
		const loop = startLoop(fx);
		await waitFor(fx, "startup to finish", () => loop.handle.state); // a SIGUSR2 before it is left to startup's own applyClears
		const replied = join(fx.state, "replied");
		mkdirSync(replied, { recursive: true });
		writeFileSync(join(replied, "g1"), "");
		chmodSync(replied, 0o555); // the clear's rmSync fails
		try {
			loop.p.kill("SIGUSR2");
			await waitFor(fx, "the report", () => loop.out.includes("applying a reply's clear: EACCES"));
			for (let i = 0; i < 20; i++) await fx.step();
			expect(loop.handle.code).toBeUndefined();
		} finally { chmodSync(replied, 0o755); }
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 30_000);

	test("--stop against a loop that exits before the signal says so in one line", async () => {
		const fx = await fixture();
		const pid = 4_000_003; // the lock's owner: alive at pidAlive, a loop by its command line, gone by the signal
		fx.loopPids.add(pid);
		mkdirSync(join(fx.state, "loop.lock"), { recursive: true });
		writeFileSync(join(fx.state, "loop.lock/owner.json"), JSON.stringify({ protocol: 2, pid }));
		const real = process.kill;
		process.kill = (target, sig) => {
			if (target !== pid) return real.call(process, target, sig);
			if (sig === 0) return true;
			throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH" });
		};
		try {
			const r = await cli(fx, ["--stop"]);
			expect(r.code).toBe(1);
			expect(r.err).toBe("The loop exited meanwhile.\n");
		} finally { process.kill = real; }
	}, 30_000);
});


// ── drain and detach: a stop, a hangup or Ctrl-C, and what the loop leaves behind ───────────
// How --stop and --stop --now reach a real loop (the lock's pid) is test/integration/cli.test.js's; here the signal they send is
// loop.p.kill(signal).
describe("drain and detach", () => {
	const started = (fx) => waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
	const draining = (fx, loop) => waitFor(fx, "the drain notice", () => loop.out.includes("Draining"));
	// the clock stands still while a command (a held claim) is in flight, so the loop's rounds can't show it still waits:
	// look a few times that it has not exited
	const stillRunning = async (fx, loop) => { for (let i = 0; i < 20; i++) await fx.step(); expect(loop.handle.code).toBeUndefined(); };
	const tabGoesOn = (fx) => expect(existsSync(fx.f("exited-101")) || existsSync(fx.f("closed-101"))).toBe(false); // the agent in its tab is still running

	test("SIGTERM waits for the running agent and starts no evaluator", async () => {
		const fx = await fixture();
		const loop = startLoop(fx);
		await started(fx);
		expect(fx.issue()).toMatchObject({ owner: "generator" });

		loop.p.kill("SIGTERM");
		await draining(fx, loop);
		await fx.rounds("pause", 3); // the loop's own rounds go on: still waiting for the agent
		expect(loop.handle.code).toBeUndefined();
		expect(existsSync(fx.lockDir)).toBe(true);
		expect(fx.jsonl()).toHaveLength(0);

		fx.release(); // the agent ends: it moves g1 to review, which an undrained loop would hand to an evaluator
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

	test("a stop that arrives during next --claim releases the claim before the loop exits", async () => {
		const fx = await fixture();
		writeFileSync(fx.f("hold-claim"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "kata claim to be pending", () => existsSync(fx.f("claim-started")));

		loop.p.kill("SIGTERM");
		await draining(fx, loop);
		await stillRunning(fx, loop); // the claim is still in flight: the loop must wait for it

		rmSync(fx.f("hold-claim")); // the claim lands
		expect(await exited(fx, loop, "the loop to exit after releasing the claim")).toBe(0);

		expect(fx.issue()).toMatchObject({ owner: null, metadata: { "work.status": "ready" } }); // no owner, released back to ready
		expect(fx.count("kata.log", /\bunassign g1 --expect-owner generator/)).toBe(1);
		expect(fx.count("tern.log", /^tern (new|run) /)).toBe(0);
		expect(fx.records()).toEqual([]);
		expect(fx.jsonl()).toEqual([]);
	}, 60_000);

	test("after a SIGTERM drain, a single Ctrl-C detaches and leaves the session running", async () => {
		const fx = await fixture();
		const loop = startLoop(fx);
		await started(fx);
		loop.p.kill("SIGTERM");
		await draining(fx, loop);
		loop.p.kill("SIGINT");
		expect(await exited(fx, loop, "the loop to detach")).toBe(0);
		expect(loop.out).toContain("Detaching: 1 session left running");
		tabGoesOn(fx);
		expect(fx.records()).toHaveLength(1);
	}, 60_000);

	// A hung main check: its effect never ends, as the real check's `sleep 600` wouldn't (a drain or an exit-now signal
	// stops it).
	const hung = async () => {
		const fx = await fixture({ check: "a check that hangs" });
		const check = { count: 0 };
		fx.checks.set("a check that hangs", () => { check.count++; });
		return [fx, check];
	};
	test("a drain stops a hung main check and exits without it; the next loop runs that check again", async () => {
		const [fx, check] = await hung();
		const sha = await gitIn(fx, "rev-parse", "main");
		const loop = startLoop(fx);
		await waitFor(fx, "the main check to start", () => check.count === 1);
		await started(fx);
		loop.stop();
		await draining(fx, loop);
		fx.release();
		expect(await exited(fx, loop, "the loop to exit with the check still hung")).toBe(0);
		expect(loop.out).toContain("stopped by the drain");
		expect((await status(fx)).verify.holders).toEqual([]); // the check is gone, not left holding its slot
		expect(checksFile(fx)?.results?.[sha]).toBeUndefined(); // never ok, and nothing to delay the rerun

		startLoop(fx);
		await waitFor(fx, "the next loop to run the check again", () => check.count === 2);
	}, 60_000);

	test("an exit-now signal (SIGUSR1, what --stop --now sends) stops a running main check and leaves the session running", async () => {
		const [fx, check] = await hung();
		const loop = startLoop(fx);
		await waitFor(fx, "the main check to start", () => check.count === 1);
		await started(fx);
		loop.p.kill("SIGUSR1");
		expect(await exited(fx, loop, "the loop to detach", 10_000)).toBe(0);
		expect((await status(fx)).verify.holders).toEqual([]); // the check is gone
		tabGoesOn(fx);
	}, 60_000);

	test("an exit-now signal during a claim waits for the claim to be recorded, then exits", async () => {
		const fx = await fixture();
		writeFileSync(fx.f("hold-claim"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "kata claim to be pending", () => existsSync(fx.f("claim-started")));
		loop.p.kill("SIGUSR1");
		await waitFor(fx, "the deferred exit notice", () => loop.out.includes("Asked to exit now"));
		await stillRunning(fx, loop); // the claim is still in flight
		rmSync(fx.f("hold-claim")); // the claim lands
		expect(await exited(fx, loop, "the loop to exit after the claim")).toBe(0);
		expect(loop.out).not.toContain("is blocked");
		expect(fx.issue()).toMatchObject({ owner: "generator" });
		expect(fx.records().map((n) => readRecord(fx, n))).toMatchObject([{ id: "g1", state: "running" }]);
	}, 60_000);

	test("an exit-now signal during the first of 3 claims (3 ready issues, 3 slots) lets that claim launch and makes no other", async () => {
		const fx = await fixture();
		// g2 and g3 up for review: an evaluator has no clash check to keep it waiting for g1
		setKata(fx, (s) => { for (const id of ["g2", "g3"]) s.issues[id] = { ...s.issues.g1, short_id: id, title: `Issue ${id}`, metadata: { ...s.issues.g1.metadata, "work.status": "review" } }; });
		writeFileSync(fx.f("hold-claim"), "");
		const loop = startLoop(fx, ["--slots", "3"]);
		await waitFor(fx, "kata claim to be pending", () => existsSync(fx.f("claim-started")));
		loop.p.kill("SIGUSR1");
		await waitFor(fx, "the deferred exit notice", () => loop.out.includes("Asked to exit now"));
		rmSync(fx.f("hold-claim"));
		expect(await exited(fx, loop, "the loop to exit after the claim")).toBe(0);
		expect(fx.lines("kata.log").filter((l) => /\bclaim g\d\b/.test(l))).toHaveLength(1);
		expect(fx.records().map((n) => readRecord(fx, n))).toMatchObject([{ state: "running" }]);
	}, 60_000);

	// Windows (the platform the loop and its controls are told): no SIGUSR1, SIGUSR2 or catchable SIGTERM, so the controls
	// reach the loop as a file it reads each second (signalLoop in src/loop/signals.ts); fx.kill records any signal they send.
	const windows = async () => {
		const fx = await fixture();
		const kills = [];
		Object.assign(fx, { platform: "win32", kills, kill: (pid, signal) => { kills.push(signal); } });
		return [fx, startLoop(fx, undefined, { platform: "win32" })];
	};
	test("on Windows --stop --now detaches within 2 s with no signal sent: the session's tab stays open and stopped.json says detached", async () => {
		const [fx, loop] = await windows();
		await started(fx);
		const r = await cli(fx, ["--stop", "--now"]);
		expect([r.code, r.err]).toEqual([0, ""]);
		const from = fx.clock.now();
		expect(await exited(fx, loop, "the loop to detach")).toBe(0);
		expect(fx.clock.now() - from).toBeLessThanOrEqual(2000);
		expect(loop.out).toContain("Detaching: 1 session left running");
		tabGoesOn(fx);
		expect(fx.count("tern.log", /^tern close /)).toBe(0);
		expect(JSON.parse(readFileSync(join(fx.state, "stopped.json"), "utf8"))).toMatchObject({ how: "detached" });
		expect(fx.records().map((n) => readRecord(fx, n))).toMatchObject([{ id: "g1", state: "running" }]);
		expect(fx.kills).toEqual([]);
	}, 60_000);
	test("on Windows --slots N, --pause, --resume and --stop reach the loop with no signal sent; --stop drains", async () => {
		const [fx, loop] = await windows();
		await started(fx);
		expect((await cli(fx, ["--slots", "3"])).code).toBe(0);
		await waitFor(fx, "3 slots", async () => (await status(fx)).slots === 3);
		expect((await cli(fx, ["--pause"])).code).toBe(0);
		await waitFor(fx, "paused", async () => (await status(fx)).paused === true);
		expect((await cli(fx, ["--resume"])).code).toBe(0);
		await waitFor(fx, "resumed", async () => (await status(fx)).paused === false);
		expect((await cli(fx, ["--stop"])).code).toBe(0);
		await draining(fx, loop);
		tabGoesOn(fx);
		fx.release();
		expect(await exited(fx, loop, "the loop to exit after the session ended")).toBe(0);
		expect(fx.jsonl()).toMatchObject([{ id: "g1", exit: 0 }]);
		expect(JSON.parse(readFileSync(join(fx.state, "stopped.json"), "utf8"))).toMatchObject({ how: "drained" });
		expect(fx.kills).toEqual([]);
	}, 60_000);

	// a --stop --now left for a loop that exited before reading it names that loop's run: the next loop drops it
	test("on Windows a signal file naming another run is dropped, not acted on", async () => {
		const fx = await fixture();
		const dir = join(fx.state, "signals");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "SIGUSR1"), JSON.stringify({ run: 1 }));
		const loop = startLoop(fx, undefined, { platform: "win32" });
		await started(fx);
		await fx.rounds("pause", 2);
		expect(existsSync(join(dir, "SIGUSR1"))).toBe(false);
		expect(loop.handle.code).toBeUndefined();
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);
});


// ── headless: roundhouse run --session T, as a supervisor starts it ─────────────────────────
describe("roundhouse run (no terminal)", () => {
	// Tern session T; a headless loop's output is feed.jsonl's alone (loop.printed is what it wrote to stdout).
	const headless = (fx, args = []) => startLoop(fx, ["--session", "T", ...args]);
	const sessionOf = (fx) => (existsSync(fx.f("where")) ? readdirSync(fx.f("where")).map((b) => readFileSync(fx.f(`where/${b}`), "utf8")) : []);

	test("takes the lock, launches the ready issues in Tern session T (made by the first launch) at 2 slots with no --slots, and feeds feed.jsonl, never stdout", async () => {
		const fx = await fixture();
		writeFileSync(fx.f("no-window"), ""); // no Tern window: tern still opens tabs, so it launches as usual
		setKata(fx, (s) => { s.issues.e1 = { ...s.issues.g1, short_id: "e1", title: "Issue e", metadata: { "intake.done": "done", "work.status": "review" } }; });
		const loop = headless(fx); // no --slots: the default 2
		await waitFor(fx, "both agents to start", () => existsSync(fx.f("omp-g1.started")) && existsSync(fx.f("omp-e1.started")));
		expect(await status(fx)).toMatchObject({ running: true, slots: 2, session: "T", waitingForWindow: false });
		expect(fx.lines("tern.log").filter((l) => /^tern new /.test(l))).toEqual([expect.stringMatching(/^tern new session T --cwd .*\/e1 --keep-open --json --window  -- env .* \/roundhouse-next evaluator e1$/), expect.stringMatching(/^tern new tab T --cwd .*\/g1 --keep-open --json --window  -- env .* \/roundhouse-next generator g1$/)]);
		expect(sessionOf(fx)).toEqual(["T", "T"]); // no other session got a tab
		await waitFor(fx, "both launches in the feed", () => ["g1", "e1"].every((id) => feed(fx).some((e) => e.issue === id && e.text.includes("▶"))));
		fx.release("g1");
		fx.release("e1");
		await waitFor(fx, "both outcomes in the feed", () => feed(fx).some((e) => e.issue === "g1" && e.text.includes("→ review")) && feed(fx).some((e) => e.issue === "e1" && e.text.includes("unfinished"))); // the fake evaluator leaves e1 in review
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		const entries = feed(fx);
		for (const e of entries) expect(Object.keys(e)).toEqual(["time", "level", "issue", "text"]);
		expect(entries.some((e) => e.text.includes("Draining") && e.level === "warn")).toBe(true);
		expect(entries.some((e) => /\x1b\[/.test(e.text))).toBe(false);
		expect(loop.printed).toBe("");
		expect(loop.err).toBe("");
	}, 60_000);

	// What the Tern block draws for that loop (roundhouse tower, as the plugin runs it with its data dir): src/tower/tower.ts's
	// main on the fixture's fakes and clock. A tower with `broken` has a git that can't read main, so its status read
	// fails; the loop's own git (fx.loopRun) is the model's, unbroken.
	const towerIn = (fx, dataDir) => async (args, { broken = false } = {}) => {
		const run = (cmd, opts) => (broken && basename(cmd[0]) === "git" && cmd[1] === "rev-parse" && cmd[2] === "--verify"
			? { code: 128, out: "", err: "fatal: main is unreadable", signal: null, timedOut: false } : fx.loopRun(cmd, opts));
		const out = [];
		const env = { ...fx.env, TERN_PLUGIN_DATA: dataDir, ROUNDHOUSE_NOW: String(fx.clock.now()) };
		const code = await fx.track(towerMain({ argv: ["tower", ...args], cwd: fx.repo, env, run, alive: fx.alive, now: fx.clock.now, stdout: (t) => out.push(t), stderr: (t) => out.push(t) }));
		expect(code).toBe(0);
		return out.length ? JSON.parse(out.join("\n")) : null; // --forget prints nothing
	};
	test("the block's row shows its session's last recorded event; a failed status read keeps the last rows, stale, until a read succeeds", async () => {
		const fx = await fixture({}, { name: "alpha" });
		const dataDir = join(fx.dir, "plugin-data");
		const run = towerIn(fx, dataDir);
		const tower = (broken, outage = null) => run(outage ? ["--outage", outage] : ["--project", fx.repo], { broken });
		const badge = (v) => v.shell.projects[0].badge;
		const worktree = join(fx.dir, "status-worktree");
		await gitIn(fx, "worktree", "add", "-q", "-b", "status-worktree", worktree);
		const loop = headless(fx);
		await waitFor(fx, "g1's launch in the feed", () => feed(fx).some((e) => e.issue === "g1" && e.text.includes("▶")));

		let v = await tower(false);
		expect(badge(v)).toEqual({ text: "running", tone: "success" });
		expect([v.head.updated, v.head.stale]).toEqual(["updated just now", false]);
		expect(JSON.stringify(v.shellNeeds)).not.toContain('"unknown"');
		expect(v.status[0].segments[0].text).toBe("alpha 1/2 busy"); // headless: 2 slots
		expect(v.status[0].dirs).toContain(worktree);

		v = await tower(true);
		const unknown = (v) => v.shellNeeds.rows.filter((r) => r.item.kind === "unknown").map((r) => r.item.detail).join("");
		expect(unknown(v)).toContain("main is unreadable");
		expect(badge(v)).toEqual({ text: "running (stale)", tone: "muted" });
		expect(v.head).toMatchObject({ stale: true, updated: expect.stringMatching(/^stale · alpha updated \d+s ago$/) });
		expect(v.status[0].segments[1]).toEqual({ text: expect.stringMatching(/^stale · updated \d+s ago$/), tone: "warning" });
		expect(v.status[0].dirs).toContain(worktree); // cached coverage survives the failed read
		const snapshotFile = join(dataDir, "tower.json");
		const snapshot = JSON.parse(readFileSync(snapshotFile, "utf8"));
		snapshot.repos[fx.repo].at = fx.clock.now() - 4 * 60_000;
		writeFileSync(snapshotFile, JSON.stringify(snapshot));
		v = await tower(false, "tower failed");
		expect(v.head).toMatchObject({ error: "tower failed", stale: true, updated: "stale · alpha updated 4m ago" });
		expect(badge(v).text).toBe("running (stale)");
		expect(unknown(v)).toContain("tower failed");
		expect(v.status[0].dirs).toContain(worktree);
		expect(v.status[0].segments[1]).toEqual({ text: "stale · updated 4m ago", tone: "warning" });

		// a null entry and one without cwds are dropped; the good one still shows
		snapshot.repos["/null"] = null;
		snapshot.repos["/nocwds"] = { dir: "/nocwds", name: "nocwds", common: "/nocwds/.git", status: snapshot.repos[fx.repo].status };
		writeFileSync(snapshotFile, JSON.stringify(snapshot));
		v = await tower(false, "tower failed");
		expect(v.sections).toHaveLength(1);
		expect(badge(v).text).toBe("running (stale)");
		// an old-format or unrelated snapshot is an empty, valid view
		for (const old of [{ repos: { "/y": null } }, [], null, "x"]) {
			writeFileSync(snapshotFile, JSON.stringify(old));
			v = await tower(false, "tower failed");
			expect([v.sections, v.head.error]).toEqual([[], "tower failed"]);
		}

		v = await tower(false);
		expect(badge(v).text).toBe("running");
		expect([v.head.updated, v.head.stale, unknown(v), v.sections[0].card.meter.text]).toEqual(["updated just now", false, "", "1/2 busy"]);
		expect(v.status[0].segments[1].tone).not.toBe("warning");
		fx.release("g1");
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	// 85a5: tower.json is written whole and merged, never narrowed; any spelling of a project is one section in an outage.
	// (Towers racing on the file as separate processes: test/integration/cli.test.js.)
	test("tower.json keeps repos a run didn't read, drops a forgotten one, and an outage maps symlink, slash and worktree spellings to one section", async () => {
		const fx = await fixture({}, { name: "alpha" });
		const dataDir = join(fx.dir, "plugin-data"), snapshotFile = join(dataDir, "tower.json");
		const run = towerIn(fx, dataDir);
		const beta = join(fx.dir, "beta");
		mkdirSync(beta);
		fx.model.repo(beta);
		identify(beta, fx.env); // an identity and its state dir: a read, not "never run"
		const tower = (...args) => run(args);
		const snapshot = () => JSON.parse(readFileSync(snapshotFile, "utf8")).repos;
		const project = (dir) => ["--project", dir];

		// a run with fewer or no projects keeps the others' clean reads
		await tower(...project(fx.repo), ...project(beta));
		expect(Object.keys(snapshot()).sort()).toEqual([fx.repo, beta].sort());
		await tower(...project(fx.repo));
		expect(Object.keys(snapshot()).sort()).toEqual([fx.repo, beta].sort());
		await tower();
		expect(Object.keys(snapshot()).sort()).toEqual([fx.repo, beta].sort());

		// an entry newer than this run's read stays
		const repos = snapshot(), future = fx.clock.now() + 3_600_000;
		repos[fx.repo].at = future;
		writeFileSync(snapshotFile, JSON.stringify({ repos }));
		await tower(...project(fx.repo));
		expect(snapshot()[fx.repo].at).toBe(future);

		// --forget drops one project's entry (the host's Remove) and nothing else
		await tower("--forget", `${beta}/`);
		expect([beta in snapshot(), fx.repo in snapshot(), Object.keys(snapshot()).length]).toEqual([false, true, 1]);

		// outage: the link, the trailing slash and a linked worktree of the project are the one section, with one error
		const link = join(fx.dir, "alpha-link"), worktree = join(fx.dir, "alpha-wt");
		symlinkSync(fx.repo, link);
		await gitIn(fx, "worktree", "add", "-q", "-b", "alpha-wt", worktree);
		const outage = (...dirs) => tower("--outage", "tower failed", ...dirs.flatMap(project));
		for (const dirs of [[link], [`${fx.repo}/`], [worktree], [fx.repo, link, `${fx.repo}/`, worktree]]) {
			const v = await outage(...dirs);
			expect(v.sections.map((s) => s.name)).toEqual(["alpha"]);
			expect(v.shellNeeds.rows.filter((r) => r.item.kind === "unknown")).toHaveLength(1);
		}
		// never read: still one row per project, whichever spelling
		const fresh = join(fx.dir, "fresh");
		mkdirSync(fresh);
		fx.model.repo(fresh);
		expect((await outage(fresh, `${fresh}/`)).sections.map((s) => s.name)).toEqual(["fresh"]);
	}, 60_000);

	test("an alert goes to the feed (the block's toast) and the notify hook", async () => {
		const fx = await fixture({ check: "exit 1", notify: NOTIFY_LOG });
		setKata(fx, (s) => { delete s.issues.g1; });
		const loop = headless(fx);
		await waitFor(fx, "the alert in the feed", () => feed(fx).some((e) => e.level === "alert" && e.text.startsWith("main fails the check")));
		await waitFor(fx, "the hook", () => fx.lines("hook.log").some((l) => l.startsWith("main fails the check")));
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(loop.printed).toBe("");
	}, 30_000);

	test("a run it blocks feeds the alert and the steps to clear it, and status --json carries the steps", async () => {
		const fx = await fixture();
		mkdirSync(runsDir(fx), { recursive: true });
		writeFileSync(join(runsDir(fx), "t1.json"), JSON.stringify(claimRecord(fx)));
		const loop = headless(fx);
		await waitFor(fx, "the alert and the steps in the feed", () => feed(fx).some((e) => e.level === "alert" && e.text.startsWith("g1 (generator) is blocked")) && feed(fx).some((e) => e.text.includes("4) Release only a claim")));
		const s = await status(fx);
		expect(s.pending.map((r) => [r.id, r.state])).toEqual([["g1", "blocked"]]);
		const steps = feed(fx).find((e) => e.text.includes("4) Release only a claim")).text;
		expect(steps.split("\n").map((l) => l.trim())).toEqual(stepLines(s.pending[0].clear));
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(1); // a run left blocked for you
	}, 30_000);

	test("when Tern can't open a tab with no window open it waits, counting no infrastructure failure, and launches once a window opens", async () => {
		const fx = await fixture({ limits: { infra: 1 } }); // one counted failure would drain it
		writeFileSync(fx.f("no-window"), "");
		writeFileSync(fx.f("refuse-new"), "");
		const loop = headless(fx, ["--slots", "1"]);
		const s = await until(fx, "waiting for a window", (s) => s.waitingForWindow && s.idle?.slots === 1); // once the claim is given back
		expect(s).toMatchObject({ running: true, draining: false, idle: { slots: 1, reason: "waiting for a Tern window" } });
		await waitFor(fx, "the claim given back", () => fx.issue().owner === null && fx.issue().metadata["work.status"] === "ready");
		expect(feed(fx).some((e) => e.text.includes("Waiting for a Tern window"))).toBe(true);
		await fx.rounds("window", 3); // a few window checks: still nothing launched or claimed again
		expect(existsSync(fx.f("omp-g1.started"))).toBe(false);
		expect(fx.count("tern.log", /^tern new /)).toBe(1);
		const counters = join(fx.state, "counters.json");
		expect(existsSync(counters) ? JSON.parse(readFileSync(counters, "utf8")).infra : 0).toBe(0);
		rmSync(fx.f("refuse-new"));
		rmSync(fx.f("no-window"));
		fx.event({ event: "client_connected", kind: "window", conn: 2 }); // a window opens: what Tern's event stream says
		await waitFor(fx, "the agent to start once a window opens", () => existsSync(fx.f("omp-g1.started")));
		expect((await status(fx)).waitingForWindow).toBe(false);
		expect(sessionOf(fx)).toEqual(["T"]);
		fx.release();
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(loop.printed).toBe("");
	}, 60_000);
});


// ── control from another terminal: --pause, --resume, --slots N ─────────────────────────────
describe("controls of a running loop", () => {
	const runs = (fx) => fx.lines("tern.log").filter((l) => /^tern new /.test(l));
	const pauseFile = (fx) => join(fx.state, "paused");
	// A loop's run is its start time on the clock, and what --pause and --slots write names it: the next loop starts
	// later, as one started by hand or by the plugin after the last one's exit does.
	const later = async (fx) => { const t = fx.clock.now(); fx.clock.setTimeout(() => {}, 1_000); await waitFor(fx, "the clock to move on", () => fx.clock.now() > t); };

	test("say so when no loop runs; --now goes only with --stop", async () => {
		const fx = await fixture();
		for (const args of [["--stop"], ["--stop", "--now"], ["--pause"], ["--resume"]]) {
			const r = await cli(fx, args);
			expect(r.code).toBe(1);
			expect(r.err).toContain("No loop is running");
		}
		expect((await cli(fx, ["--now"])).code).toBe(2);
		// --slots N: a whole number, 1 or more, for a running loop
		const two = await cli(fx, ["--slots", "2"]);
		expect(two).toMatchObject({ code: 1, out: "" });
		expect(two.err.trim()).toBe("No loop is running.");
		for (const v of ["0", "x"]) {
			const r = await cli(fx, ["--slots", v]);
			expect(r.code).toBe(2);
			expect(r.err).toContain(`--slots takes a whole number, 1 or more, not "${v}".`);
		}
		expect((await cli(fx, ["--slots", "2", "--pause"])).code).toBe(2);
		expect(existsSync(join(fx.state, "slots"))).toBe(false);
	}, 30_000);

	test("a live pid in owner.json whose command line isn't a loop's (reused after a reboot) gets no signal: --stop and --stop --now say no loop is running", async () => {
		const fx = await fixture();
		mkdirSync(fx.lockDir, { recursive: true });
		writeFileSync(join(fx.lockDir, "owner.json"), JSON.stringify({ pid: process.pid, protocol: 2, token: "t", run: 1 })); // alive, and no loop of this test runs
		const sent = [];
		fx.kill = (pid, signal) => sent.push([pid, signal]);
		for (const args of [["--stop", "--now"], ["--stop"]]) {
			const r = await cli(fx, args);
			expect([r.code, r.out, r.err.trim()]).toEqual([1, "", "No loop is running."]);
		}
		expect(sent).toEqual([]);
	}, 30_000);

	test("--slots and --pause refuse a running loop whose lock names no run: it predates them", async () => {
		const fx = await fixture();
		const lock = join(fx.state, "loop.lock");
		mkdirSync(lock, { recursive: true });
		writeFileSync(join(lock, "owner.json"), JSON.stringify({ pid: process.pid, protocol: 2, token: "t", slots: 1 })); // a live pid, no run
		fx.loopPids.add(process.pid); // a loop's, by its command line
		for (const [args, word] of [[["--slots", "2"], "slots"], [["--pause"], "pause"]]) {
			const r = await cli(fx, args);
			expect(r).toMatchObject({ code: 1, out: "" });
			expect(r.err.trim()).toBe(`Loop ${process.pid} predates --${word}; Stop and Start it to use it.`);
		}
		expect(existsSync(join(fx.state, "slots"))).toBe(false);
		expect(existsSync(join(fx.state, "paused"))).toBe(false);
	}, 30_000);

	test("a paused loop finalizes its running generator but launches neither its evaluator nor another ready issue until --resume", async () => {
		const fx = await fixture();
		const loop = startLoop(fx, ["--slots", "2"]);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const pid = fx.loopPid();
		const r = await cli(fx, ["--pause"]);
		expect(r.code).toBe(0);
		expect(r.out).toContain(`Paused loop ${pid}`);
		await waitFor(fx, "the pause notice", () => loop.out.includes("⏸ Paused"));
		setKata(fx, (s) => { s.issues.g2 = { short_id: "g2", title: "Issue two", status: "open", labels: [], owner: null, priority: 1, created_at: "2026-01-02T00:00:00Z", metadata: { "intake.done": "done", "work.status": "ready" } }; }); // ready, with a slot free
		const m = fx.mark();
		fx.release(); // g1 ends: it moves itself to review, which an unpaused loop hands to an evaluator
		await waitFor(fx, "g1 to be finalized", () => fx.jsonl().length === 1);
		await fx.rounds("admit", 1, m); // the admission its end runs, paused
		expect(runs(fx)).toHaveLength(1);
		expect(fx.issue()).toMatchObject({ owner: null, metadata: { "work.status": "review" } });
		expect(await status(fx)).toMatchObject({ running: true, paused: true, idle: { slots: 2, reason: "paused" } });

		const resumed = await cli(fx, ["--resume"]);
		expect(resumed.code).toBe(0);
		expect(resumed.out.trim()).toBe(`Resumed loop ${pid}.`);
		const launched = () => runs(fx).slice(1).map((l) => /roundhouse-next (\w+ \w+)/.exec(l)[1]);
		await waitFor(fx, "both to launch", () => launched().includes("evaluator g1") && launched().includes("generator g2")); // the fake evaluator may run again: it leaves g1 in review
		expect(loop.out).toContain("▶ Resumed");
		expect((await status(fx)).paused).toBe(false);
		loop.stop();
		fx.release("g2");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a loop started after the paused one stops starts unpaused", async () => {
		const fx = await fixture();
		setKata(fx, (s) => { s.issues.g1.metadata = { "intake.done": "done", "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human" }; }); // nothing ready yet
		const loop = startLoop(fx);
		await until(fx, "the loop to run", (s) => s.running && s.paused === false);
		expect((await cli(fx, ["--pause"])).code).toBe(0);
		await until(fx, "paused", (s) => s.paused);
		setKata(fx, (s) => { s.issues.g1.metadata = { "intake.done": "done", "work.status": "ready", "work.attention": "ok" }; }); // ready: a loop that isn't paused launches it
		loop.stop();
		expect(await exited(fx, loop, "the paused loop to exit")).toBe(0);
		expect(existsSync(pauseFile(fx))).toBe(true); // what a later loop must not obey

		await later(fx);
		const next = startLoop(fx);
		await waitFor(fx, "the next loop to launch g1", () => existsSync(fx.f("omp-g1.started")));
		expect((await status(fx)).paused).toBe(false);
		expect(existsSync(pauseFile(fx))).toBe(false);
		next.stop();
		fx.release();
		expect(await exited(fx, next, "the next loop to exit")).toBe(0);
	}, 90_000);

	test("run --pause starts paused (what a supervisor's restart of a paused loop passes): nothing launches until --resume", async () => {
		const fx = await fixture();
		const loop = startLoop(fx, ["--pause"]);
		await until(fx, "the loop to run paused", (s) => s.running && s.paused === true);
		await fx.rounds("admit", 1, fx.mark());
		expect(runs(fx)).toHaveLength(0);
		expect((await cli(fx, ["--resume"])).code).toBe(0);
		await waitFor(fx, "g1 to launch", () => existsSync(fx.f("omp-g1.started")));
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 90_000);

	// Two run --pause starts at once on a free lock, their run ids apart (one a millisecond later), each held at its last
	// command before the lock (git cat-file, the trunk check) until both are, so both pass every check before the lock
	// (both see no owner) and then race for it step by step.
	test("two run --pause starts at once: one owns the lock, paused under its own run; the loser writes nothing; nothing is claimed until --resume", async () => {
		const fx = await fixture();
		const gate = Promise.withResolvers();
		const held = new Set();
		const hold = (loop) => { loop.via = (cmd, opts, run) => { if (cmd[1] !== "cat-file" || held.has(loop)) return run(cmd, opts); return fx.track(run(cmd, opts).then((r) => { held.add(loop); return gate.promise.then(() => r); })); }; return loop; };
		const a = hold(startLoop(fx, ["--pause"]));
		const b = hold(startLoop(fx, ["--pause"], { clock: { ...fx.clock, now: () => fx.clock.now() + 1 } }));
		b.asked = a.asked = true; // one of them is meant to lose
		await waitFor(fx, "both starts past their last command before the lock", () => held.size === 2);
		gate.resolve();
		await waitFor(fx, "one start to fail at the lock", () => a.handle.code !== undefined || b.handle.code !== undefined);
		const [winner, loser] = a.handle.code === undefined ? [a, b] : [b, a];
		expect(loser.handle.code).toBe(1);
		expect(loser.err).toContain("Another loop is running");
		await until(fx, "the winner to run paused", (s) => s.running && s.paused === true);
		const owner = JSON.parse(readFileSync(join(fx.lockDir, "owner.json"), "utf8"));
		expect(JSON.parse(readFileSync(pauseFile(fx), "utf8"))).toEqual({ run: owner.run }); // the winner's pause, not the loser's
		await fx.rounds("admit", 1, fx.mark());
		expect(runs(fx)).toHaveLength(0);
		expect(fx.issue()).toMatchObject({ owner: null, metadata: { "work.status": "ready" } }); // nothing claimed while paused

		expect((await cli(fx, ["--resume"])).code).toBe(0);
		await waitFor(fx, "g1 to launch", () => existsSync(fx.f("omp-g1.started")));
		expect(existsSync(pauseFile(fx))).toBe(false); // the resume stands: nothing wrote the pause again
		winner.stop();
		fx.release();
		expect(await exited(fx, winner, "the winner to exit")).toBe(0);
	}, 90_000);

	test("a run --pause start that loses to a running loop it resumed leaves the resume standing", async () => {
		const fx = await fixture();
		const first = startLoop(fx, ["--pause"]);
		await until(fx, "the first loop to run paused", (s) => s.running && s.paused === true);
		expect((await cli(fx, ["--resume"])).code).toBe(0); // acknowledged: the running loop is resumed
		const loser = startLoop(fx, ["--pause"], { clock: { ...fx.clock, now: () => fx.clock.now() + 1 } });
		loser.asked = true;
		expect(await exited(fx, loser, "the second start to fail")).toBe(1);
		expect(loser.err).toContain("Another loop is running");
		expect(existsSync(pauseFile(fx))).toBe(false);
		await waitFor(fx, "g1 to launch", () => existsSync(fx.f("omp-g1.started")));
		first.stop();
		fx.release();
		expect(await exited(fx, first, "the first loop to exit")).toBe(0);
	}, 90_000);

	test("a loop started later uses its own --slots and drops the count --slots set for the one before", async () => {
		const fx = await fixture();
		setKata(fx, (s) => { s.issues.g1.metadata = { "intake.done": "done", "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human" }; }); // nothing to launch
		const slotsFile = join(fx.state, "slots");
		const loop = startLoop(fx, ["--slots", "1"]);
		await until(fx, "the loop at 1 slot", (s) => s.running && s.slots === 1);
		const pid = fx.loopPid();
		const r = await cli(fx, ["--slots", "3"]);
		expect(r.code).toBe(0);
		expect(r.out).toContain(`Asked loop ${pid} to run 3 slots (was 1)`);
		await until(fx, "3 slots", (s) => s.slots === 3);
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(existsSync(slotsFile)).toBe(true); // what a later loop must not obey

		await later(fx);
		const next = startLoop(fx, ["--slots", "2"]);
		expect((await until(fx, "the next loop", (s) => s.running && s.slots !== null)).slots).toBe(2);
		expect(existsSync(slotsFile)).toBe(false);
		next.stop();
		expect(await exited(fx, next, "the next loop to exit")).toBe(0);
	}, 90_000);
});


// ── restart ─────────────────────────────────────────────────────────────────────────────────
describe("restart", () => {
	test("a run that finished while no loop ran is finalized once", async () => {
		const fx = await fixture();
		const first = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		first.p.kill("SIGUSR1"); // --stop --now: detach, leaving the agent running
		expect(await exited(fx, first, "the first loop to detach", 15_000)).toBe(0);
		expect(fx.records()).toHaveLength(1);
		const rec = JSON.parse(readFileSync(join(fx.state, "runs", fx.records()[0]), "utf8"));
		expect(rec.state).toBe("running");
		expect(fx.jsonl()).toEqual([]);

		fx.release();
		await waitFor(fx, "the agent to exit", () => existsSync(fx.f(`exited-${rec.tab}`)), 15_000); // its tab, kept open, holds its status
		// Hold finalization until the new loop is draining, so its next evaluator cannot race the stop.
		writeFileSync(fx.f("hold-show-g1"), "");

		const second = startLoop(fx);
		await waitFor(fx, "the second loop to pick the run up", () => second.out.includes("picked up from the last run"));
		second.stop();
		await waitFor(fx, "the recovered loop to drain", () => second.out.includes("Draining"));
		rmSync(fx.f("hold-show-g1"));
		expect(await exited(fx, second, "the second loop to finalize and exit")).toBe(0);

		expect(rec.ompSession).toMatch(/^[0-9a-f-]{36}$/);
		expect(fx.jsonl()).toMatchObject([{ id: "g1", runId: rec.runId, exit: 0, omp: { session: rec.ompSession } }]); // the omp sidecar sat in runs/ across the restart
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(1);
		expect(fx.count("kata.log", /\bunassign g1 --expect-owner generator/)).toBe(1);
		expect(fx.count("tern.log", /^tern new /)).toBe(1);
		expect(fx.issue()).toMatchObject({ owner: null, metadata: { "work.status": "review" } });
		expect(fx.records()).toEqual([]);
	}, 90_000);
});


test("a run's id is the claim's work.run token", async () => {
	const fx = await fixture();
	const loop = startLoop(fx);
	await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
	const token = fx.issue().metadata["work.run"];
	expect(token).toMatch(/^[0-9A-Fa-f-]{36}$/);
	expect(fx.records()).toEqual([`${token}.json`]);
	loop.stop();
	fx.release();
	expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	expect(fx.jsonl()).toMatchObject([{ runId: token }]);
}, 60_000);

// ── claims and startup recovery ─────────────────────────────────────────────────────────────
describe("claiming", () => {
	test("the token is on disk before kata claims; a loop killed mid-claim leaves a blocked record that names how to clear it, never an orphan", async () => {
		const fx = await fixture();
		writeFileSync(fx.f("hold-claim"), "");
		const first = startLoop(fx);
		await waitFor(fx, "kata claim to be pending", () => existsSync(fx.f("claim-started")));
		expect(fx.records()).toHaveLength(1);
		const name = fx.records()[0], rec = readRecord(fx, name);
		expect(rec).toMatchObject({ state: "claiming", id: "g1", role: "generator" });
		expect(rec.token).toBe(rec.runId);
		expect(name).toBe(`${rec.token}.json`);
		expect(fx.issue().owner).toBeNull();
		fx.kill9(first);
		// A real kata claim outlives its loop and may still land: land it as it would, owned, and unstamped, since the
		// loop isn't there to stamp it. The dead loop's own claim call stays held (hold-claim) until the restart has read
		// the record: released first, the dead loop's code would finish the claim and drop the record in a race with the restart.
		setKata(fx, (s) => { s.issues.g1.owner = "generator"; });

		const second = startLoop(fx);
		await waitFor(fx, "the restart to report the interrupted claim", () => second.out.includes("is blocked"));
		rmSync(fx.f("hold-claim"));
		expect(readRecord(fx, name)).toMatchObject({ state: "blocked" });
		expect(fx.issue().owner).toBe("generator"); // not stolen, not released
		expect(fx.count("kata.log", /\bunassign\b/)).toBe(0);
		expect(fx.count("tern.log", /^tern (new|run) /)).toBe(0);
	}, 60_000);

	test("a claim lost to someone else drops the intent and leaves their ownership alone", async () => {
		const fx = await fixture();
		writeFileSync(fx.f("hold-claim"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "kata claim to be pending", () => existsSync(fx.f("claim-started")));
		expect(fx.records()).toHaveLength(1);
		setKata(fx, (s) => Object.assign(s.issues.g1, owned("theirs")));
		rmSync(fx.f("hold-claim"));
		await waitFor(fx, "the record to be dropped", () => fx.records().length === 0);
		const m = fx.mark();
		loop.p.kill("SIGUSR2"); // stands in for the 60 s tick
		await fx.rounds("admit", 1, m); // a whole admission after the drop: the one that made the claim is over
		expect(fx.issue()).toMatchObject({ owner: "generator", metadata: { "work.run": "theirs" } });
		expect(fx.count("kata.log", /\bunassign\b/)).toBe(0);
		expect(fx.count("tern.log", /^tern (new|run) /)).toBe(0);
		expect(loop.handle.code).toBeUndefined();
	}, 60_000);

	test("a restart blocks an unfinished claiming intent whatever the issue says", async () => {
		for (const state of [{ owner: null, labels: [], metadata: { "intake.done": "done", "work.status": "ready" } }, { owner: "generator", labels: [], metadata: { "intake.done": "done", "work.status": "ready" } }, owned("newer")]) {
			const fx = await fixture();
			setKata(fx, (s) => Object.assign(s.issues.g1, state));
			mkdirSync(runsDir(fx), { recursive: true });
			writeFileSync(join(runsDir(fx), "t1.json"), JSON.stringify(claimRecord(fx)));
			const loop = startLoop(fx);
			await waitFor(fx, "the claiming intent to be reported", () => loop.out.includes("is blocked"));
			expect(readRecord(fx, "t1.json")).toMatchObject({ state: "blocked" });
			expect(fx.count("kata.log", /\bunassign\b/)).toBe(0);
			expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
			fx.kill9(loop);
		}
	}, 90_000);

	// The loop died after saving the record (its omp session id with it) and before the tab: the id stays on the blocked
	// record, which status names.
	test("a launching record whose tab is gone is blocked, visible in the record with its omp session id, and leaves the claim untouched", async () => {
		const fx = await fixture();
		const sid = "0b6f6a2e-1f6c-4c3e-9d2a-5d1c2b3a4f5e";
		setKata(fx, (s) => Object.assign(s.issues.g1, owned("t1")));
		mkdirSync(runsDir(fx), { recursive: true });
		writeFileSync(join(runsDir(fx), "t1.json"), JSON.stringify(claimRecord(fx, { state: "launching", launch: { started: true }, ompSession: sid })));
		const loop = startLoop(fx);
		await waitFor(fx, "the block alert", () => loop.out.includes("is blocked"));
		expect(readRecord(fx, "t1.json")).toMatchObject({ state: "blocked", ompSession: sid });
		expect((await cli(fx, ["status"])).out).toContain(`omp ${sid}`);
		expect(fx.issue()).toMatchObject({ owner: "generator", metadata: { "work.status": "building", "work.run": "t1" } });
		expect(fx.count("kata.log", /\bunassign\b|\bmeta set g1 work\.status\b/)).toBe(0);
	}, 30_000);
	test("a launching record whose tab you parked is adopted, not blocked: a parked tab is in no tab list, yet alive", async () => {
		const fx = await fixture();
		setKata(fx, (s) => Object.assign(s.issues.g1, owned("t1")));
		mkdirSync(fx.f("tabs"), { recursive: true });
		writeFileSync(fx.f("tabs/101"), join(fx.repo, ".worktrees/g1"));
		writeFileSync(fx.f("parked-101"), ""); // Tern's Park pane: inspect lists it under detached
		mkdirSync(runsDir(fx), { recursive: true });
		writeFileSync(join(runsDir(fx), "t1.json"), JSON.stringify(claimRecord(fx, { state: "launching", launch: { started: true }, tab: "101" })));
		const loop = startLoop(fx);
		await waitFor(fx, "g1 picked up", () => loop.out.includes("picked up from the last run"));
		expect(readRecord(fx, "t1.json")).toMatchObject({ state: "running", tab: "101", notes: ["launch was interrupted: adopted its running tab"] });
		expect(loop.out).not.toContain("is blocked");
	}, 30_000);
});


describe("startup recovery", () => {
	test("no admission while earlier records are still being registered, even when one finishes finalizing first", async () => {
		const fx = await fixture();
		setKata(fx, (s) => {
			Object.assign(s.issues.g1, owned("tok1"));
			s.issues.g2 = { ...s.issues.g1, short_id: "g2", title: "Issue two", ...owned("tok2") };
			s.issues.g3 = { ...s.issues.g1, short_id: "g3", title: "Issue three", ...owned("tok3") };
		});
		mkdirSync(runsDir(fx), { recursive: true });
		for (const n of ["x1", "x2", "x3"]) writeFileSync(join(runsDir(fx), `${n}.json`), "{}");
		const [finName, laterName, heldName] = readdirSync(runsDir(fx)).sort(); // the order the loop will meet them in (loadRecords sorts)
		const [fin, later, held] = [finName, laterName, heldName].map((n) => n.replace(".json", ""));
		// g1's record names its omp session (no sidecar is left); g3's is an older loop's, with none
		const finalizing = (runId, id, title, token) => claimRecord(fx, { runId, id, title, token, session: `${id}-${token}`, state: "finalizing", exit: 0, tab: id === "g1" ? "55" : "56", wt: fx.repo, launch: { started: true }, ...(id === "g1" && { ompSession: "0b6f6a2e-1f6c-4c3e-9d2a-5d1c2b3a4f5e" }) });
		writeFileSync(join(runsDir(fx), finName), JSON.stringify(finalizing(fin, "g1", "Issue one", "tok1")));
		writeFileSync(join(runsDir(fx), laterName), JSON.stringify(finalizing(later, "g3", "Issue three", "tok3")));
		writeFileSync(join(runsDir(fx), heldName), JSON.stringify(claimRecord(fx, { runId: held, id: "g2", title: "Issue two", token: "tok2", session: "g2-tok2", state: "claimed", wt: join(fx.repo, ".worktrees/g2") })));
		writeFileSync(fx.f("hold-show-g2"), ""); // registering the claimed record stays stuck until released
		writeFileSync(fx.f("hold-show-g3"), ""); // and so does the second finalizing record, until the first is in
		const loop = startLoop(fx, ["--slots", "2"]);
		await waitFor(fx, "the finalizing record to finish", () => fx.jsonl().some((r) => r.runId === fin));
		expect(fx.jsonl().find((r) => r.runId === fin).omp).toEqual({ session: "0b6f6a2e-1f6c-4c3e-9d2a-5d1c2b3a4f5e" });
		// The first record's admission ran as it finished, before the test could see it: the second record finishing
		// brings a whole admission after this mark, still during recovery.
		const m = fx.mark();
		rmSync(fx.f("hold-show-g3"));
		await waitFor(fx, "the second finalizing record to finish", () => fx.jsonl().some((r) => r.runId === later));
		expect(fx.jsonl().find((r) => r.runId === later).omp).toBeNull();
		await fx.rounds("admit", 1, m); // a whole admission after the finalized record, refused while recovery runs
		expect(fx.count("kata.log", /^ready\b/)).toBe(0); // nothing was picked
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
		expect(fx.count("tern.log", /^tern (new|run) /)).toBe(0);
		rmSync(fx.f("hold-show-g2"));
		await waitFor(fx, "the held record to be released", () => fx.count("kata.log", /\bunassign g2 --expect-owner generator/) >= 1);
		expect(loop.handle.code).toBeUndefined();
	}, 60_000);
});


// ── a lost lock: removed by hand or taken over, the loop drains and leaves the lock dir alone ───
describe("a lost lock", () => {
	const cases = {
		// what another loop's acquireLock leaves: a fresh dir and its owner.json, naming a live process (the parent's, not
		// this one's: the harness delivers signals to this pid's loops)
		"taken over by another loop": (fx) => {
			rmSync(fx.lockDir, { recursive: true, force: true });
			mkdirSync(fx.lockDir);
			writeFileSync(join(fx.lockDir, "owner.json"), JSON.stringify({ pid: process.ppid, protocol: 2, token: "another-loop", at: fx.clock.now() }));
		},
		removed: (fx) => rmSync(fx.lockDir, { recursive: true, force: true }),
	};
	for (const [name, lose] of Object.entries(cases)) {
		test(`${name}: the running loop alerts and drains within seconds, finalizes its session and writes nothing into the lock dir`, async () => {
			const fx = await fixture();
			writeFileSync(fx.f("linger-g1"), "");
			const loop = startLoop(fx);
			await waitFor(fx, "g1 to launch and the board to be saved", () => existsSync(fx.f("omp-g1.started")) && existsSync(join(fx.lockDir, "board.json")));
			const before = name === "removed" ? null : readFileSync(join(fx.lockDir, "owner.json"), "utf8");
			lose(fx);
			const lost = fx.clock.now();
			const owner = name === "removed" ? null : readFileSync(join(fx.lockDir, "owner.json"), "utf8");
			await waitFor(fx, "the lost-lock alert", () => feed(fx).some((e) => e.level === "alert" && e.text.startsWith("The loop lost its lock")));
			expect(fx.clock.now() - lost).toBeLessThan(5_000); // the loop's clock: within seconds
			expect(feed(fx).some((e) => e.text.includes("Lost the lock") && e.text.includes("Draining"))).toBe(true);
			fx.release("g1"); // its session ends: the drain finalizes it (feed lines that each used to rewrite board.json) and exits
			expect(await exited(fx, loop, "the loop to drain and exit")).toBe(0);
			expect(fx.jsonl().map((r) => r.id)).toEqual(["g1"]);
			expect(fx.count("tern.log", /^tern new /)).toBe(1); // no evaluator for g1's hand-off
			if (name === "removed") expect(existsSync(fx.lockDir)).toBe(false);
			else {
				expect(readdirSync(fx.lockDir)).toEqual(["owner.json"]); // no board.json in the other loop's lock
				expect(readFileSync(join(fx.lockDir, "owner.json"), "utf8")).toBe(owner);
				expect(owner).not.toBe(before);
			}
		}, 60_000);
	}
});


// ── a session across restarts: of the loop ──────────────────────────────────────────────────
// A restarted loop has no `tern wait` of the last one's: it adopts the session's tab and asks again. (A Tern restart's
// relaunch of a live tab, which restarts the tab's real omp: test/integration/cli.test.js.)
describe("a session across restarts", () => {
	test("a loop killed while a session runs and started again adopts its tab and finalizes the run with its omp's status", async () => {
		const fx = await fixture();
		const first = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		await waitFor(fx, "the first loop to wait on the tab", () => fx.count("tern.log", /^tern wait 101 /) === 1);
		fx.kill9(first);
		await exited(fx, first, "the first loop to die", 10_000);
		const loop = startLoop(fx);
		await waitFor(fx, "the next loop to pick g1 up", () => loop.out.includes("picked up from the last run"));
		loop.stop(); // drain: no evaluator after it
		fx.release();
		expect(await exited(fx, loop, "the loop to finalize g1 and exit")).toBe(0);
		// g1's run, finalized once with that status: launched once, its claim released, no record left
		expect(fx.jsonl()).toMatchObject([{ id: "g1", exit: 0 }]);
		expect(fx.count("tern.log", /^tern new /)).toBe(1);
		expect(fx.count("kata.log", /\bunassign g1 --expect-owner generator/)).toBe(1);
		expect(fx.records()).toEqual([]);
		expect(fx.count("tern.log", /^tern close 101 --window $/)).toBe(1); // exit 0 closes its tab
		expect(fx.jsonl()[0].work).toBe("review");
		expect(fx.count("tern.log", /^tern wait 101 --until exit --json --window $/)).toBe(2); // one per loop
	}, 60_000);

	test("a closed tab ends its run as -1 and counts as an infrastructure failure", async () => {
		const fx = await fixture({ limits: { infra: 1 } }); // one counted failure drains it
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		fx.event({ event: "pane_closed", pane: 101, by: 9 }); // you closed it in Tern
		expect(await exited(fx, loop, "the loop to drain and exit")).toBe(0);
		expect(fx.jsonl()).toMatchObject([{ id: "g1", exit: -1 }]);
		expect(loop.out).toContain("1 infrastructure failures in a row");
		expect(feed(fx).some((e) => e.level === "alert" && e.text.includes("repeated infrastructure failures"))).toBe(true);
	}, 60_000);
});

// ── Runs across restarts: a loop's death, a lost worker, a pull request in review, and a Run's own writes cut off ──
describe("Runs across restarts", () => {
	const issue = (id, over = {}) => ({ short_id: id, title: `Issue ${id}`, status: "open", labels: [], owner: null, priority: 1, created_at: "2026-01-01T00:00:00Z", metadata: { "intake.done": "done", "work.status": "ready" }, comments: [], ...over });
	const statusDir = (fx) => fx.state;
	const scopeNames = (fx) => readdirSync(join(statusDir(fx), "scopes")).filter((n) => n.endsWith(".json")).sort();
	const endedOf = (fx) => { const d = join(statusDir(fx), "scopes/ended"); return existsSync(d) ? readdirSync(d).map((n) => JSON.parse(readFileSync(join(d, n), "utf8"))) : []; };
	const claimsOf = (fx, id) => fx.count("kata.log", new RegExp(`\\bclaim ${id} --if-unowned`));
	const models = { generator: null, evaluator: null }, plan = { integration: "issue", publish: "merge", base: "main" };

	test("an owner killed mid-claim under a Run is recovered once: the loop restarted for the Runs alone blocks the interrupted claim, claims it and nothing else again, and keeps the Run", async () => {
		const fx = await fixture();
		setKata(fx, (s) => { s.issues.g2 = issue("g2"); });
		writeFileSync(fx.f("hold-claim"), "");
		const first = startLoop(fx, ["--issue", "g1"]);
		await waitFor(fx, "kata claim to be pending", () => existsSync(fx.f("claim-started")));
		const name = fx.records()[0], runId = readScopes(statusDir(fx)).scopes[0].id;
		expect(readRecord(fx, name)).toMatchObject({ state: "claiming", id: "g1", scope: runId });
		fx.kill9(first);
		setKata(fx, (s) => { s.issues.g1.owner = "generator"; }); // the dead loop's claim lands

		const second = startLoop(fx, ["--runs"]);
		await waitFor(fx, "the interrupted claim blocked", () => second.out.includes("is blocked"));
		expect(readRecord(fx, name)).toMatchObject({ state: "blocked", scope: runId });
		// the dead loop's claim (logged as it began) stays held: a killed process finishes nothing, and its command holds the
		// fake clock still, so later admissions come from wake-ups (SIGUSR2); none claims again or launches
		for (let i = 0; i < 3; i++) { const m = fx.mark(); second.p.kill("SIGUSR2"); await fx.rounds("admit", 1, m); }
		expect([fx.count("kata.log", /\bclaim\b/), fx.count("tern.log", /^tern (new|run) /)]).toEqual([1, 0]);
		expect(readRecord(fx, name)).toMatchObject({ state: "blocked", scope: runId });
		expect(fx.count("kata.log", /\bunassign\b/)).toBe(0);
		expect(claimsOf(fx, "g2")).toBe(0);
		expect(scopeNames(fx)).toEqual(["g1.json"]); // the Run stays, held by the blocked claim
		expect(second.handle.code).toBeUndefined(); // and keeps its loop
		fx.kill9(second);
	}, 60_000);

	test("a Run's worker lost mid-session (its tab closed) is settled once and the Run goes on with one new session; a detached Run's running session is adopted once by the loop restarted for the Runs alone", async () => {
		const fx = await fixture();
		setKata(fx, (s) => { s.issues.g2 = issue("g2"); });
		writeFileSync(fx.f("linger-g1"), "");
		const first = startLoop(fx, ["--issue", "g1"]);
		await waitFor(fx, "g1's generator", () => existsSync(fx.f("omp-g1.started")));
		const runId = readScopes(statusDir(fx)).scopes[0].id;
		fx.event({ event: "pane_closed", pane: Number(first.handle.state().running[0].tab), by: 9 });
		await waitFor(fx, "a second session of the Run", () => fx.count("tern.log", /^tern new /) === 2 && first.handle.state().running.length === 1);
		expect(fx.jsonl()).toMatchObject([{ id: "g1", role: "generator", exit: -1, scope: runId }]);
		expect(first.handle.state().running.map((r) => [r.id, r.role, r.scope])).toEqual([["g1", "generator", runId]]);

		first.p.kill("SIGUSR1"); // --stop --now: the session stays, and so does the Run
		expect(await exited(fx, first, "the loop to detach")).toBe(0);
		expect(first.out).toContain(`Run ${runId} of g1 stays saved: the next loop runs it (roundhouse run --session pane --runs for the Runs alone).`);
		const second = startLoop(fx, ["--runs"]);
		await waitFor(fx, "g1's session picked up", () => second.out.includes("picked up from the last run"));
		writeFileSync(fx.f("evaluate-g1"), "close");
		await waitFor(fx, "g1 closed", () => { if (!existsSync(fx.f("release-g1"))) fx.release("g1"); return JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues.g1.status === "closed"; });
		expect(await exited(fx, second, "the loop to exit once its Run is over")).toBe(0);
		expect(fx.jsonl().map((r) => [r.role, r.exit, r.scope])).toEqual([["generator", -1, runId], ["generator", 0, runId], ["evaluator", 0, runId]]);
		expect(fx.count("tern.log", /^tern new /)).toBe(3);
		expect(claimsOf(fx, "g2")).toBe(0);
		expect(endedOf(fx)).toMatchObject([{ id: runId, outcome: { status: "closed" }, spend: { sessions: 3 } }]);
	}, 90_000);

	test("a restart while a Run's pull request waits for review follows it from the records alone and closes it once merged: one landing, one end of the Run, published", async () => {
		const fx = await fixture({ publish: "merge-request", limits: { infra: 1000 } });
		const URL = "https://github.com/o/r/pull/7";
		await gitIn(fx, "checkout", "-q", "-b", "roundhouse/g1");
		writeFileSync(join(fx.repo, "work.txt"), "work\n");
		await gitIn(fx, "commit", "-qam", "work");
		const sha = await gitIn(fx, "rev-parse", "HEAD");
		await gitIn(fx, "checkout", "-q", "main");
		fx.r.remote("origin", "https://github.com/o/r.git");
		mkdirSync(join(statusDir(fx), "published"), { recursive: true });
		writeFileSync(join(statusDir(fx), `published/${sha}.json`), JSON.stringify({ sha, branch: "roundhouse/g1", at: "2026-01-02T00:00:00Z", remote: "origin", push: "submitted", pr: { number: 7, url: URL, head: sha } }));
		setKata(fx, (s) => { s.issues.g1.metadata = { "intake.done": "done", "work.branch": "roundhouse/g1", "work.status": "approved" }; s.issues.g2 = issue("g2"); });
		const gh = { view: { state: "OPEN", mergeable: "MERGEABLE", mergeStateStatus: "BLOCKED", reviewDecision: "REVIEW_REQUIRED", reviewRequests: [], statusCheckRollup: [], mergeCommit: null } };
		fx.programs.set("gh", () => ({ code: 0, out: JSON.stringify(gh.view), err: "", signal: null, timedOut: false }));
		const run = createScope(statusDir(fx), { issue: "g1", models, plan: { integration: "issue", publish: "merge-request", autoMerge: false, base: "main" } });

		const first = startLoop(fx, ["--runs"]);
		await until(fx, "g1's pull request followed", (s) => s.merging?.[0]?.id === "g1");
		fx.kill9(first);
		// GitHub merged it while no loop ran
		const m = "f".repeat(40);
		fx.r.commits.set(m, { parent: sha, message: "Merge pull request #7", files: fx.r.files(sha) });
		fx.r.remoteBranch("origin", "main", m);
		gh.view = { ...gh.view, state: "MERGED", mergeCommit: { oid: m } };

		const second = startLoop(fx, ["--runs"]);
		expect(await exited(fx, second, "the loop to exit once its Run is over")).toBe(0);
		expect(fx.count("kata.log", /^close g1 /)).toBe(1);
		expect(second.out.split("\n").filter((l) => l.includes(`Run ${run.id} ended`))).toEqual([expect.stringContaining(`Run ${run.id} ended: closed (done)`)]);
		expect(endedOf(fx)).toMatchObject([{ id: run.id, outcome: { status: "closed", reason: "done" }, publication: { state: "published", target: "main" } }]);
		expect(fx.count("tern.log", /^tern new /)).toBe(0);
		expect(claimsOf(fx, "g2")).toBe(0);
	}, 60_000);

	test("a Run's withdrawal or end cut off part-way is finished once by the next loop: nothing of it is claimed or launched, nothing said twice, a newer Run of its issue keeps its own, and a loop for the Runs alone exits", async () => {
		const fx = await fixture();
		setKata(fx, (s) => { s.issues.w1 = issue("w1"); s.issues.a1 = issue("a1", { parent: "w1" }); s.issues.e1 = issue("e1"); s.issues.k1 = issue("k1"); });
		const dir = statusDir(fx);
		// a withdrawal decided (w1's .decided says withdrawn) and cut off before its files went; a1 meanwhile in a newer Run
		const withdrawn = createScope(dir, { kind: "epic", issue: "w1", models, plan, workers: 1 }, Date.now(), process.pid);
		writeFileSync(join(dir, "scopes", `${withdrawn.id}.decided`), "withdrawn");
		const newer = createScope(dir, { issue: "a1", models, plan });
		expect(reserveMember(dir, withdrawn, "a1")).toMatchObject({ id: newer.id }); // a1 is the newer Run's
		// an end whose history was written and cut off before its active file went
		const over = createScope(dir, { issue: "e1", models, plan });
		mkdirSync(join(dir, "scopes/ended"), { recursive: true });
		const history = JSON.stringify({ ...over, ended: "2026-01-01T00:00:00.000Z", outcome: { status: "closed", reason: "done" } });
		writeFileSync(join(dir, "scopes/ended", `${over.id}.json`), history);
		expect(settleScope(dir, readScopes(dir).scopes.find((s) => s.id === newer.id))).toBeNull(); // a whole Run is left alone
		// a withdrawn Run whose loop already took it: the take wins, nothing to finish
		const kept = createScope(dir, { issue: "k1", models, plan });
		writeFileSync(join(dir, "scopes", `${kept.id}.decided`), "taken");
		expect(dropScope(dir, kept)).toBe(false);
		expect(endScope(dir, kept, { status: "closed", reason: "done" })).toBe(true);

		writeFileSync(fx.f("evaluate-a1"), "close");
		const loop = startLoop(fx, ["--runs"]);
		await waitFor(fx, "a1 closed", () => { if (!existsSync(fx.f("release-a1"))) fx.release("a1"); return JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues.a1.status === "closed"; });
		expect(await exited(fx, loop, "the loop to exit once no Run is left")).toBe(0);
		for (const id of ["w1", "e1", "k1"]) expect([id, claimsOf(fx, id)]).toEqual([id, 0]);
		expect(claimsOf(fx, "a1")).toBe(2); // the newer Run's generator and evaluator
		expect(readFileSync(join(dir, "scopes/ended", `${over.id}.json`), "utf8")).toBe(history); // written once
		expect(loop.out).not.toContain(`Run ${over.id} ended`);
		expect(loop.out).not.toContain(withdrawn.id);
		expect(scopeNames(fx)).toEqual([]);
		expect(readdirSync(join(dir, "scopes")).filter((n) => !n.endsWith(".json") && n !== "ended")).toEqual([]); // no .decided or control left
		expect(endedOf(fx).map((r) => r.issue).sort()).toEqual(["a1", "e1", "k1"]);
	}, 90_000);
});
