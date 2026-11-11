// Child-process tests of roundhouse's shutdown glue: the real bin, loop, core, one-shot and
// next-issue run in a scratch git repo against fake kata, tern, omp and macOS commands.
// The fake agent is a finite shell that runs the loop's own typed command, so the real status
// file is written when it exits. Nothing here touches the live loop, kata, tern or defaults.
// These are what only a process shows: signals, drains, --stop --now, self-restart, supervise, a loop
// killed mid-claim, lock takeover, relaunched tabs across restarts. What the loop decides is tested
// in-process in test/loop.test.js.
import { afterAll, describe, expect } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { lockOwner, ownerAlive, pidAlive, stepLines } from "../src/core.js";
import { checksFile, claimRecord, cleanup, cli, concurrent as test, exited, fixture, gitIn, owned, patient, readRecord, runsDir, setKata, startLoop, status, waitFor, within } from "./loop-fixture.js";

const bun = process.execPath;

afterAll(() => cleanup()); // what a timed-out test left behind

const until = async (fx, what, pred) => { const end = Date.now() + patient(20_000); let s; while (!pred(s = await status(fx))) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(s)}${fx.dump()}`); await Bun.sleep(100); } return s; };

// ── drain: the loop outlives the running agent, then finalizes it and exits ─────────────────
describe("graceful shutdown", () => {
	const triggers = {
		SIGTERM: (fx, loop) => loop.p.kill("SIGTERM"),
		"--stop": async (fx, loop) => {
			const pid = fx.loopPid(); // the loop under the bin/roundhouse wrapper
			const r = await cli(fx, ["--stop"]);
			expect(r).toMatchObject({ code: 0 });
			expect(r.out).toContain(`Asked loop ${pid} to drain`);
		},
	};
	for (const [name, trigger] of Object.entries(triggers)) {
		test(`${name} waits for the running agent and starts no evaluator`, async () => {
			const fx = fixture();
			const loop = startLoop(fx);
			await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
			expect(fx.issue()).toMatchObject({ owner: "generator" });

			await trigger(fx, loop);
			await waitFor(fx, "the drain notice", () => loop.out.includes("Draining"));
			await fx.rounds("status", 3); // the loop's status polls go on: still waiting for the agent
			expect(loop.p.exitCode).toBeNull();
			expect(existsSync(fx.lockDir)).toBe(true);
			expect(fx.jsonl()).toHaveLength(0);

			fx.release(); // the agent ends: it marks g1 needs-review, which an undrained loop would hand to an evaluator
			expect(await exited(fx, loop, "the loop to exit after the agent ended")).toBe(0);

			expect(fx.jsonl()).toMatchObject([{ id: "g1", role: "generator", exit: 0, labels: ["needs-review"] }]);
			expect(fx.count("kata.log", /\bclaim\b/)).toBe(1);
			expect(fx.count("kata.log", /\bunassign g1 --expect-owner generator/)).toBe(1);
			expect(fx.count("tern.log", /^tern run /)).toBe(1);
			expect(existsSync(fx.f("omp-g1.started")) && !readdirSync(fx.f(".")).some((n) => /^omp-.*\.started$/.test(n) && n !== "omp-g1.started")).toBe(true);
			expect(fx.issue()).toMatchObject({ owner: null, labels: ["needs-review"] });
			expect(fx.records()).toEqual([]);
			expect(existsSync(fx.lockDir)).toBe(false);
		}, 60_000);
	}

	test("a stop that arrives during next-issue --claim releases the claim before the loop exits", async () => {
		const fx = fixture();
		writeFileSync(fx.f("hold-claim"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "kata claim to be pending", () => existsSync(fx.f("claim-started")));

		loop.p.kill("SIGTERM");
		await waitFor(fx, "the drain notice", () => loop.out.includes("Draining"));
		await fx.rounds("pause", 3);
		expect(loop.p.exitCode).toBeNull(); // the claim is still in flight: the loop must wait for it

		rmSync(fx.f("hold-claim")); // the claim lands
		expect(await exited(fx, loop, "the loop to exit after releasing the claim")).toBe(0);

		expect(fx.issue()).toMatchObject({ owner: null, labels: [] }); // no owner, no generating lane
		expect(fx.count("kata.log", /\bunassign g1 --expect-owner generator/)).toBe(1);
		expect(fx.count("tern.log", /^tern (new|run) /)).toBe(0);
		expect(fx.records()).toEqual([]);
		expect(fx.jsonl()).toEqual([]);
	}, 60_000);

	test("after a SIGTERM drain, a single Ctrl-C detaches and leaves the session running", async () => {
		const fx = fixture();
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		loop.p.kill("SIGTERM");
		await waitFor(fx, "the drain notice", () => loop.out.includes("Draining"));
		process.kill(fx.loopPid(), "SIGINT");
		expect(await exited(fx, loop, "the loop to detach")).toBe(0);
		expect(loop.out).toContain("Detaching: 1 session left running");
		const agent = Number(readFileSync(fx.f("omp-g1.started"), "utf8").split(" ")[0]);
		expect(pidAlive(agent)).toBe(true);
		expect(fx.records()).toHaveLength(1);
	}, 60_000);

	test("a drain stops a hung main check and exits without it; the next loop runs that check again", async () => {
		const fx = fixture({ check: `sleep 600 & echo $! > "$FAKE_DIR/check.pid"; wait` });
		const sha = await gitIn(fx, "rev-parse", "main");
		const loop = startLoop(fx);
		await waitFor(fx, "the main check to start", () => existsSync(fx.f("check.pid")));
		const check = Number(readFileSync(fx.f("check.pid"), "utf8"));
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		loop.stop();
		await waitFor(fx, "the drain notice", () => loop.out.includes("Draining"));
		fx.release();
		expect(await exited(fx, loop, "the loop to exit with the check still hung")).toBe(0);
		expect(loop.out).toContain("stopped by the drain");
		expect(pidAlive(check)).toBe(false);
		expect(checksFile(fx)?.results?.[sha]).toBeUndefined(); // never ok, and nothing to delay the rerun

		rmSync(fx.f("check.pid"));
		startLoop(fx);
		await waitFor(fx, "the next loop to run the check again", () => existsSync(fx.f("check.pid")));
	}, 60_000);

	test("--stop --now stops a running main check and leaves the session running", async () => {
		const fx = fixture({ check: `sleep 600 & echo $! > "$FAKE_DIR/check.pid"; wait` });
		const loop = startLoop(fx);
		await waitFor(fx, "the main check to start", () => existsSync(fx.f("check.pid")));
		const check = Number(readFileSync(fx.f("check.pid"), "utf8"));
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const agent = Number(readFileSync(fx.f("omp-g1.started"), "utf8").split(" ")[0]);
		expect((await cli(fx, ["--stop", "--now"])).code).toBe(0);
		expect(await exited(fx, loop, "the loop to detach", 10_000)).toBe(0);
		await waitFor(fx, "the check to be gone", () => !pidAlive(check));
		expect(pidAlive(agent)).toBe(true);
	}, 60_000);
});


// ── headless: roundhouse run, as a supervisor starts it ─────────────────────────────────────
describe("roundhouse run (no terminal)", () => {
	// Piped stdout and stderr, no stdin and no TERN_PANE: what a supervisor gives it.
	const headless = (fx, args = []) => { const l = fx.spawn(["run", "--session", "T", ...args]); fx.loops.push(l); return l; };
	const feed = (fx) => { const f = join(fx.repo, ".git/roundhouse/feed.jsonl"); return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []; };
	const sessionOf = (fx) => (existsSync(fx.f("where")) ? readdirSync(fx.f("where")).map((b) => readFileSync(fx.f(`where/${b}`), "utf8")) : []);

	test("takes the lock, launches the ready issues in Tern session T (made by the first launch) and feeds feed.jsonl, never stdout", async () => {
		const fx = fixture();
		writeFileSync(fx.f("no-window"), ""); // no Tern window: tern still opens tabs, so it launches as usual
		setKata(fx, (s) => { s.issues.e1 = { ...s.issues.g1, short_id: "e1", title: "Issue e", labels: ["needs-review"] }; });
		const loop = headless(fx, ["--slots", "2"]);
		await waitFor(fx, "both agents to start", () => existsSync(fx.f("omp-g1.started")) && existsSync(fx.f("omp-e1.started")));
		expect(await status(fx)).toMatchObject({ running: true, slots: 2, session: "T", waitingForWindow: false });
		expect(fx.lines("tern.log").filter((l) => /^tern new /.test(l))).toEqual([expect.stringMatching(/^tern new session T --cwd .*\/e1 --json$/), expect.stringMatching(/^tern new tab T --cwd .*\/g1 --json$/)]);
		expect(sessionOf(fx)).toEqual(["T", "T"]); // no other session got a tab
		await waitFor(fx, "both launches in the feed", () => ["g1", "e1"].every((id) => feed(fx).some((e) => e.issue === id && e.text.includes("▶"))));
		fx.release("g1");
		fx.release("e1");
		await waitFor(fx, "both outcomes in the feed", () => ["g1", "e1"].every((id) => feed(fx).some((e) => e.issue === id && e.text.includes("→ review"))));
		expect((await cli(fx, ["--stop"])).code).toBe(0);
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		const entries = feed(fx);
		for (const e of entries) expect(Object.keys(e)).toEqual(["time", "level", "issue", "text"]);
		expect(entries.some((e) => e.text.includes("Draining") && e.level === "warn")).toBe(true);
		expect(entries.some((e) => /\x1b\[/.test(e.text))).toBe(false);
		expect(loop.out).toBe("");
		expect(loop.err).toBe("");
	}, 60_000);

	// What the Tern block draws for that loop (roundhouse tower, as the plugin runs it with its data dir).
	// A `git` that can't read main, on status's PATH alone, makes its status read fail; the loop's git is the real one.
	test("the block's row shows its session's last recorded event; a failed status read keeps the last rows, stale, until a read succeeds", async () => {
		const fx = fixture({}, { name: "alpha" });
		const shim = join(fx.dir, "shim"), real = Bun.which("git");
		mkdirSync(shim);
		writeFileSync(join(shim, "git"), `#!/bin/sh\n[ "$1 $2" = "rev-parse --verify" ] && { echo "fatal: main is unreadable" >&2; exit 128; }\nexec ${real} "$@"\n`);
		chmodSync(join(shim, "git"), 0o755);
		const tower = (broken, outage = null) => {
			const env = { ...fx.env, TERN_PLUGIN_DATA: join(fx.dir, "plugin-data"), PATH: broken ? `${shim}:${fx.env.PATH}` : fx.env.PATH };
			const p = Bun.spawnSync([bun, join(fx.tool, "bin/roundhouse"), "tower", ...(outage ? ["--outage", outage] : ["--project", fx.repo])], { cwd: fx.repo, env });
			expect(p.exitCode).toBe(0);
			return JSON.parse(p.stdout.toString());
		};
		const cell = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((s) => s.t).join("") : c.text ?? c.badge.text);
		const row = (v) => v.sections[0].rows.find((r) => r.id.startsWith("run ")).cells.map(cell);
		const worktree = join(fx.dir, "status-worktree");
		expect(Bun.spawnSync(["git", "worktree", "add", "-q", "-b", "status-worktree", worktree], { cwd: fx.repo, env: fx.env }).exitCode).toBe(0);
		const loop = headless(fx);
		await waitFor(fx, "g1's launch in the feed", () => feed(fx).some((e) => e.issue === "g1" && e.text.includes("▶")));

		let v = tower(false);
		expect(row(v)[0]).toBe("running");
		expect(row(v)[5]).toMatch(/^\d+s ago · ▶ generator g1 Issue one$/);
		expect([v.head.updated, v.head.stale, v.sections[0].errors]).toEqual(["updated just now", false, []]);
		expect(v.status[0].segments[0].text).toBe("alpha 1/8 busy"); // headless: 8 slots
		expect(v.status[0].dirs).toContain(worktree);

		v = tower(true);
		const [alpha] = v.sections;
		expect(alpha.errors.flat().map((s) => s.t ?? s).join("")).toContain("main is unreadable");
		expect(row(v)[0]).toBe("running (stale)");
		expect(alpha.rows.find((r) => r.id.startsWith("run ")).cells[0].dot).toBe("muted");
		expect(row(v)[5]).toMatch(/ago · ▶ generator g1 Issue one$/);
		expect(v.head).toMatchObject({ stale: true, updated: expect.stringMatching(/^stale · alpha updated \d+s ago$/) });
		expect(v.status[0].segments[1]).toEqual({ text: expect.stringMatching(/^stale · updated \d+s ago$/), tone: "warning" });
		expect(v.status[0].dirs).toContain(worktree); // cached coverage survives the failed read
		const snapshotFile = join(fx.dir, "plugin-data/tower.json");
		const snapshot = JSON.parse(readFileSync(snapshotFile, "utf8"));
		snapshot.repos[fx.repo].at = Date.now() - 4 * 60_000;
		writeFileSync(snapshotFile, JSON.stringify(snapshot));
		v = tower(false, "tower failed");
		expect(v.head).toMatchObject({ error: "tower failed", stale: true, updated: "stale · alpha updated 4m ago" });
		expect(row(v)[0]).toBe("running (stale)");
		expect(v.sections[0].errors.flat().map((s) => s.t ?? s).join("")).toContain("tower failed");
		expect(v.status[0].dirs).toContain(worktree);
		expect(v.status[0].segments[1]).toEqual({ text: "stale · updated 4m ago", tone: "warning" });

		v = tower(false);
		expect(row(v)[0]).toBe("running");
		expect([v.head.updated, v.head.stale, v.sections[0].errors, v.sections[0].row.cells[2]]).toEqual(["updated just now", false, [], "1/8"]);
		expect(v.status[0].segments[1].tone).not.toBe("warning");
		fx.release("g1");
		expect((await cli(fx, ["--stop"])).code).toBe(0);
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("an alert goes to the feed, the macOS notification and the notify hook", async () => {
		const fx = fixture({ check: "exit 1", notify: `printf '%s\\n' "$1" >> "$FAKE_DIR/hook.log"` });
		setKata(fx, (s) => { delete s.issues.g1; });
		const loop = headless(fx);
		await waitFor(fx, "the alert in the feed", () => feed(fx).some((e) => e.level === "alert" && e.text.startsWith("main fails the check")));
		await waitFor(fx, "the hook", () => fx.lines("hook.log").some((l) => l.startsWith("main fails the check")));
		expect(fx.lines("osascript.log").some((l) => l.includes("main fails the check"))).toBe(true);
		expect((await cli(fx, ["--stop"])).code).toBe(0);
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(loop.out).toBe("");
	}, 30_000);

	test("a run it blocks feeds the alert and the steps to clear it, and status --json carries the steps", async () => {
		const fx = fixture();
		mkdirSync(runsDir(fx), { recursive: true });
		writeFileSync(join(runsDir(fx), "t1.json"), JSON.stringify(claimRecord(fx)));
		const loop = headless(fx);
		await waitFor(fx, "the alert and the steps in the feed", () => feed(fx).some((e) => e.level === "alert" && e.text.startsWith("g1 (generator) is blocked")) && feed(fx).some((e) => e.text.includes("4) Release only a claim")));
		const s = await status(fx);
		expect(s.pending.map((r) => [r.id, r.state])).toEqual([["g1", "blocked"]]);
		const steps = feed(fx).find((e) => e.text.includes("4) Release only a claim")).text;
		expect(steps.split("\n").map((l) => l.trim())).toEqual(stepLines(s.pending[0].clear));
		expect((await cli(fx, ["--stop"])).code).toBe(0);
		expect(await exited(fx, loop, "the loop to exit")).toBe(1); // a run left blocked for you
	}, 30_000);

	test("when Tern can't open a tab with no window open it waits, counting no infrastructure failure, and launches once a window opens", async () => {
		const fx = fixture({ limits: { infra: 1 } }); // one counted failure would drain it
		writeFileSync(fx.f("no-window"), "");
		writeFileSync(fx.f("refuse-new"), "");
		const loop = headless(fx, ["--slots", "1"]);
		const s = await until(fx, "waiting for a window", (s) => s.waitingForWindow && s.idle?.slots === 1); // once the claim is given back
		expect(s).toMatchObject({ running: true, draining: false, idle: { slots: 1, reason: "waiting for a Tern window" } });
		await waitFor(fx, "the claim given back", () => fx.issue().owner === null && !fx.issue().labels.includes("generating"));
		expect(feed(fx).some((e) => e.text.includes("Waiting for a Tern window"))).toBe(true);
		await fx.rounds("window", 3); // a few window checks: still nothing launched or claimed again
		expect(existsSync(fx.f("omp-g1.started"))).toBe(false);
		expect(fx.count("tern.log", /^tern new /)).toBe(1);
		const counters = join(fx.repo, ".git/roundhouse/counters.json");
		expect(existsSync(counters) ? JSON.parse(readFileSync(counters, "utf8")).infra : 0).toBe(0);
		rmSync(fx.f("refuse-new"));
		rmSync(fx.f("no-window"));
		await waitFor(fx, "the agent to start once a window opens", () => existsSync(fx.f("omp-g1.started")));
		expect((await status(fx)).waitingForWindow).toBe(false);
		expect(sessionOf(fx)).toEqual(["T"]);
		fx.release();
		expect((await cli(fx, ["--stop"])).code).toBe(0);
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(loop.out).toBe("");
	}, 60_000);
});

// ── control from another terminal: --stop [--now], --pause, --resume, --slots N ─────────────
describe("--stop, --pause, --resume and --slots", () => {
	const runs = (fx) => fx.lines("tern.log").filter((l) => /^tern run /.test(l));
	const pauseFile = (fx) => join(fx.repo, ".git/roundhouse/paused");

	test("say so when no loop runs; --now goes only with --stop", async () => {
		const fx = fixture();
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
		expect(existsSync(join(fx.repo, ".git/roundhouse/slots"))).toBe(false);
	}, 30_000);

	test("a paused loop finalizes its running generator but launches neither its evaluator nor another ready issue until --resume", async () => {
		const fx = fixture();
		const loop = startLoop(fx, ["--slots", "2"]);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const pid = fx.loopPid();
		const r = await cli(fx, ["--pause"]);
		expect(r.code).toBe(0);
		expect(r.out).toContain(`Paused loop ${pid}`);
		await waitFor(fx, "the pause notice", () => loop.out.includes("⏸ Paused"));
		setKata(fx, (s) => { s.issues.g2 = { short_id: "g2", title: "Issue two", status: "open", labels: [], owner: null, priority: 1, created_at: "2026-01-02T00:00:00Z", metadata: {} }; }); // ready, with a slot free
		const m = fx.mark();
		fx.release(); // g1 ends: it marks itself needs-review, which an unpaused loop hands to an evaluator
		await waitFor(fx, "g1 to be finalized", () => fx.jsonl().length === 1);
		await fx.rounds("admit", 1, m); // the admission its end runs, paused
		expect(runs(fx)).toHaveLength(1);
		expect(fx.issue()).toMatchObject({ owner: null, labels: ["needs-review"] });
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

	test("a pause survives a self-restart and a loop started after the paused one stops starts unpaused", async () => {
		const fx = fixture({}, { ownTool: true });
		setKata(fx, (s) => { s.issues.g1.labels = ["needs-human"]; }); // nothing ready yet
		const loop = startLoop(fx);
		await until(fx, "the loop to run", (s) => s.running && s.paused === false);
		expect((await cli(fx, ["--pause"])).code).toBe(0);
		await until(fx, "paused", (s) => s.paused);
		setKata(fx, (s) => { s.issues.g1.labels = []; }); // ready: a loop that isn't paused launches it
		const pid = fx.loopPid();
		const f = join(fx.tool, "src/loop.js"), m = fx.mark();
		writeFileSync(f, `${readFileSync(f, "utf8")}\n`);
		await waitFor(fx, "the loop to restart", () => loop.out.includes("↻ restarting") && fx.loopPid() && fx.loopPid() !== pid);
		await waitFor(fx, "the restarted loop to say it's paused", () => loop.out.split("⏸ Paused").length === 3);
		const s = await until(fx, "the restarted loop's board", (s) => s.running && s.pid !== pid && s.paused !== null);
		expect(s).toMatchObject({ paused: true });
		await fx.rounds("admit", 1, m); // the restarted loop's first admission, paused
		expect(runs(fx)).toHaveLength(0);
		loop.stop();
		expect(await exited(fx, loop, "the paused loop to exit")).toBe(0);
		expect(existsSync(pauseFile(fx))).toBe(true); // what a later loop must not obey

		const next = startLoop(fx);
		await waitFor(fx, "the next loop to launch g1", () => existsSync(fx.f("omp-g1.started")));
		expect((await status(fx)).paused).toBe(false);
		expect(existsSync(pauseFile(fx))).toBe(false);
		next.stop();
		fx.release();
		expect(await exited(fx, next, "the next loop to exit")).toBe(0);
	}, 90_000);

	test("a slot count --slots set survives a self-restart; a loop started later uses its own --slots and drops the old count", async () => {
		const fx = fixture({}, { ownTool: true });
		setKata(fx, (s) => { s.issues.g1.labels = ["needs-human"]; }); // nothing to launch
		const slotsFile = join(fx.repo, ".git/roundhouse/slots");
		const loop = startLoop(fx, ["--slots", "1"]);
		await until(fx, "the loop at 1 slot", (s) => s.running && s.slots === 1);
		const pid = fx.loopPid();
		const r = await cli(fx, ["--slots", "3"]);
		expect(r.code).toBe(0);
		expect(r.out).toContain(`Asked loop ${pid} to run 3 slots (was 1)`);
		await until(fx, "3 slots", (s) => s.slots === 3);
		const f = join(fx.tool, "src/loop.js");
		writeFileSync(f, `${readFileSync(f, "utf8")}\n`);
		await waitFor(fx, "the loop to restart", () => loop.out.includes("↻ restarting") && fx.loopPid() && fx.loopPid() !== pid);
		const s = await until(fx, "the restarted loop", (s) => s.running && s.pid !== pid);
		expect(s.slots).toBe(3); // bin/roundhouse restarted it with --slots 1; the run's count wins
		expect(loop.out).toContain("loop  3 slots");
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(existsSync(slotsFile)).toBe(true); // what a later loop must not obey

		const next = startLoop(fx, ["--slots", "2"]);
		expect((await until(fx, "the next loop", (s) => s.running && s.slots !== null)).slots).toBe(2);
		expect(existsSync(slotsFile)).toBe(false);
		next.stop();
		expect(await exited(fx, next, "the next loop to exit")).toBe(0);
	}, 90_000);

	test("--stop --now exits at once, leaving the running session for the next loop", async () => {
		const fx = fixture();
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

	test("--stop --now during a claim waits for the claim to be recorded, then exits", async () => {
		const fx = fixture();
		writeFileSync(fx.f("hold-claim"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "kata claim to be pending", () => existsSync(fx.f("claim-started")));
		expect((await cli(fx, ["--stop", "--now"])).code).toBe(0);
		await waitFor(fx, "the deferred exit notice", () => loop.out.includes("Asked to exit now"));
		await fx.rounds("pause", 3);
		expect(loop.p.exitCode).toBeNull(); // the claim is still in flight
		rmSync(fx.f("hold-claim")); // the claim lands
		expect(await exited(fx, loop, "the loop to exit after the claim")).toBe(0);
		expect(loop.out).not.toContain("is blocked");
		expect(fx.issue()).toMatchObject({ owner: "generator" });
		expect(fx.records().map((n) => readRecord(fx, n))).toMatchObject([{ id: "g1", state: "running" }]);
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

	test("Start runs it headless in the Tern session holding a pane in the repo, else one named after it; a running loop is adopted, never started twice; a detach is a stop", async () => {
		const fx = fixture({}, { name: "proj" });
		expect(await ask(fx)).toMatchObject({ act: "start", delay: 0, args: ["run", "--session", "proj", "--slots", "2"] });
		writeFileSync(fx.f("tabs/150"), join(fx.repo, "sub")); // a pane in the repo, in fake tern's session "pane"
		const a = await ask(fx);
		expect(a.args).toEqual(["run", "--session", "pane", "--slots", "2"]);
		rmSync(fx.f("tabs/150"));
		const loop = headless(fx, a.args);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		expect(await ask(fx, { since: a.now, own: true })).toMatchObject({ act: "running" });
		expect(await ask(fx, { since: null })).toMatchObject({ act: "running" }); // after a reload, or started by hand
		await cli(fx, ["--stop", "--now"]);
		const exit = await ended(fx, loop, "the loop to detach");
		expect(exit.status).toBe(0);
		expect(await ask(fx, { since: a.now, exit: { ...exit, ms: 5_000 } })).toMatchObject({ act: "stopped" });
		expect(await ask(fx, { since: a.now })).toMatchObject({ act: "stopped" }); // what a reload sees: stopped.json
		expect(JSON.parse(readFileSync(join(fx.repo, ".git/roundhouse/stopped.json"), "utf8"))).toMatchObject({ how: "detached" });
	}, 60_000);

	test("a killed loop is started again, backing off; one that fails at startup, or exits at once saying why, is stopped with its error shown", async () => {
		const fx = fixture();
		const since = (await ask(fx)).now;
		const loop = headless(fx, ["run", "--session", "T"]);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		process.kill(fx.loopPid(), "SIGKILL");
		const killed = await ended(fx, loop, "the wrapper to exit");
		expect(killed.stderr).toBe(""); // nothing said: a kill, not a failed start
		expect(await ask(fx, { since, exit: { ...killed, ms: 3_000 }, backoff: 4_000 })).toMatchObject({ act: "start", delay: 8_000 });
		expect(await ask(fx, { since, exit: { ...killed, ms: 90_000 }, backoff: 4_000 })).toMatchObject({ act: "start", delay: 1_000 });

		writeFileSync(join(fx.repo, ".roundhouse.json"), JSON.stringify({ check: "exit 0", model: "bad/x" }));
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

	test("a git that times out or fails transiently is retried, not a failure; a missing folder or one that isn't a checkout still fails", async () => {
		const fx = fixture();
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

	test("a git that keeps failing other than by timing out is reported failed with its error once it has lasted a minute", async () => {
		const fx = fixture();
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
});

// ── restart ─────────────────────────────────────────────────────────────────────────────────
describe("restart", () => {
	test("a run that finished while no loop ran is finalized once", async () => {
		const fx = fixture();
		const first = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		expect((await cli(fx, ["--stop", "--now"])).code).toBe(0); // detach: leaves the agent running
		expect(await exited(fx, first, "the first loop to detach", 15_000)).toBe(0);
		expect(fx.records()).toHaveLength(1);
		const rec = JSON.parse(readFileSync(join(fx.repo, ".git/roundhouse/runs", fx.records()[0]), "utf8"));
		expect(rec.state).toBe("running");
		expect(fx.jsonl()).toEqual([]);

		fx.release();
		await waitFor(fx, "the agent's status file", () => existsSync(rec.statusFile), 15_000);
		// Hold finalization until the new loop is draining, so its next evaluator cannot race the stop.
		writeFileSync(fx.f("hold-show-g1"), "");

		const second = startLoop(fx);
		await waitFor(fx, "the second loop to pick the run up", () => second.out.includes("picked up from the last run"));
		second.stop();
		await waitFor(fx, "the recovered loop to drain", () => second.out.includes("Draining"));
		rmSync(fx.f("hold-show-g1"));
		expect(await exited(fx, second, "the second loop to finalize and exit")).toBe(0);

		expect(fx.jsonl()).toMatchObject([{ id: "g1", runId: rec.runId, exit: 0, omp: { session: "s-g1" } }]); // the omp sidecar sat in runs/ across the restart
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(1);
		expect(fx.count("kata.log", /\bunassign g1 --expect-owner generator/)).toBe(1);
		expect(fx.count("tern.log", /^tern run /)).toBe(1);
		expect(fx.issue()).toMatchObject({ owner: null, labels: ["needs-review"] });
		expect(fx.records()).toEqual([]);
		expect(existsSync(rec.statusFile)).toBe(false);
	}, 90_000);
});

// ── self-restart: bin/roundhouse restarts the loop when its own source changes ──────────────
describe("self-restart", () => {
	const change = (fx, code = "") => { const f = join(fx.tool, "src/loop.js"); writeFileSync(f, `${readFileSync(f, "utf8")}\n${code}\n`); };
	const noticed = (fx, loop) => waitFor(fx, "the change to be noticed", () => loop.out.includes("own files changed"));
	const restarted = (fx, loop, pid) => waitFor(fx, "the loop to restart", () => loop.out.includes("↻ restarting") && fx.loopPid() && fx.loopPid() !== pid);
	const runs = (fx) => fx.lines("tern.log").filter((l) => /^tern run /.test(l));
	const issue = (id) => ({ short_id: id, title: `Issue ${id}`, status: "open", labels: [], owner: null, priority: 1, created_at: "2026-01-02T00:00:00Z", metadata: {} });

	test("a source change restarts onto the new code; running sessions, --slots and --model carry over", async () => {
		const fx = fixture({ model: "proj/model" }, { ownTool: true });
		const loop = startLoop(fx, ["--slots", "1", "--model", "cli/model"]);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const pid = fx.loopPid();
		setKata(fx, (s) => { s.issues.g2 = issue("g2"); });
		// the lock never looks free between the two loops: its wrapper holds it, so no other loop could start
		const seen = [lockOwner(fx.lockDir)], m = fx.mark();
		const watch = setInterval(() => seen.push(lockOwner(fx.lockDir)), 1);
		try {
			change(fx, `console.log("new code running");`);
			await restarted(fx, loop, pid);
			seen.push(lockOwner(fx.lockDir));
		} finally { clearInterval(watch); }
		expect(seen.filter((o) => !ownerAlive(o))).toEqual([]);
		expect(new Set(seen.map((o) => o.wrapper))).toEqual(new Set([loop.p.pid]));
		expect(new Set(seen.map((o) => o.pid)).size).toBe(2);
		expect([...new Set(seen.map((o) => o.run))]).toEqual([expect.any(Number)]); // one run across the restart: status's budget boundary
		await waitFor(fx, "the new loop to pick the session up", () => loop.out.includes("picked up from the last run") && loop.out.includes("new code running"));
		expect(loop.p.exitCode).toBeNull();
		expect(loop.out).not.toContain("is blocked");
		expect(fx.records().map((n) => readRecord(fx, n))).toMatchObject([{ id: "g1", state: "running" }]);
		await fx.rounds("admit", 1, m); // the new loop's first admission
		expect(runs(fx)).toHaveLength(1); // --slots 1 kept: g2 waits for g1's slot
		fx.release();
		await waitFor(fx, "the next session", () => runs(fx).length >= 2); // more may follow at once: g1's evaluator needs no release
		expect(runs(fx)[1]).toContain("--model 'cli/model'");
		loop.stop();
		fx.release("g2");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.jsonl().filter((r) => r.id === "g1" && r.role === "generator")).toHaveLength(1);
	}, 90_000);

	test("no restart while a claim is in flight", async () => {
		const fx = fixture({}, { ownTool: true });
		writeFileSync(fx.f("hold-claim"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "kata claim to be pending", () => existsSync(fx.f("claim-started")));
		const pid = fx.loopPid();
		change(fx);
		await noticed(fx, loop);
		await fx.rounds("restart", 2); // restart checks that found the claim in flight
		expect(fx.loopPid()).toBe(pid);
		rmSync(fx.f("hold-claim"));
		await restarted(fx, loop, pid);
		await waitFor(fx, "the session to be picked up", () => loop.out.includes("picked up from the last run"));
		expect(runs(fx)).toHaveLength(1);
		expect(loop.out).not.toContain("is blocked");
		expect(fx.records().map((n) => readRecord(fx, n))).toMatchObject([{ id: "g1", state: "running" }]);
	}, 60_000);

	test("no restart while a session is finalizing", async () => {
		const fx = fixture({}, { ownTool: true });
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const pid = fx.loopPid();
		writeFileSync(fx.f("hold-show-g1"), ""); // finalizing reads the issue: it stays stuck until released
		fx.release();
		await waitFor(fx, "finalizing to start", () => fx.records().some((n) => readRecord(fx, n).state === "finalizing"));
		change(fx);
		await noticed(fx, loop);
		await fx.rounds("restart", 2);
		expect(fx.loopPid()).toBe(pid);
		rmSync(fx.f("hold-show-g1"));
		await restarted(fx, loop, pid);
		expect(fx.jsonl().filter((r) => r.id === "g1" && r.role === "generator")).toHaveLength(1);
		expect(fx.count("kata.log", /\bunassign g1 --expect-owner generator/)).toBe(1);
	}, 60_000);

	// What a loop a pane started before the cutover meets: its old bin/roundhouse restarts src/loop.js with the
	// pane's arguments (no run --session). It must leave everything as it is, so Start picks the sessions up.
	test("a loop restarted with pane arguments exits 0 saying to Start it from the block; the next loop picks its session up once", async () => {
		const fx = fixture();
		const first = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		expect(await cli(fx, ["--stop", "--now"])).toMatchObject({ code: 0 }); // on failure, shows what --stop said
		expect(await exited(fx, first, "the first loop to detach")).toBe(0);
		const before = fx.records().map((n) => readRecord(fx, n));
		const old = Bun.spawn([bun, join(fx.tool, "src/loop.js"), "--slots", "1"], { cwd: fx.repo, env: { ...fx.env, TERN_PANE: "1", ROUNDHOUSE_WRAPPER: String(process.pid) }, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
		expect(await within(old.exited, 15_000, "the pane loop's restart")).toBe(0);
		const err = await new Response(old.stderr).text();
		expect(err).toContain("This loop ran in a Tern pane");
		expect(err).toContain("Roundhouse block (Add project) and Start it");
		expect(await new Response(old.stdout).text()).toBe("");
		expect((await status(fx)).startError.error).toContain("This loop ran in a Tern pane"); // the block shows it on the stopped project
		expect(fx.records().map((n) => readRecord(fx, n))).toEqual(before);
		expect(existsSync(fx.lockDir)).toBe(false);
		expect(pidAlive(Number(readFileSync(fx.f("omp-g1.started"), "utf8").split(" ")[0]))).toBe(true);

		const next = startLoop(fx);
		await waitFor(fx, "the next loop to pick the session up", () => next.out.includes("picked up from the last run"));
		expect((await status(fx)).startError).toBeNull();
		next.stop(); // drain first: g1's needs-review would launch an evaluator before a slow test saw g1 logged.
		await waitFor(fx, "the next loop to drain", () => next.out.includes("Draining")); // stop() only sends SIGTERM
		fx.release();
		expect(await exited(fx, next, "the next loop to finalize g1 and exit")).toBe(0);
		expect(fx.count("tern.log", /^tern run /)).toBe(1); // never launched twice
		expect(fx.jsonl()).toMatchObject([{ id: "g1", exit: 0 }]);
	}, 60_000);

	test("a running main check finishes and is recorded before the restart", async () => {
		const fx = fixture({ check: `touch "$FAKE_DIR/check-started"; while [ -e "$FAKE_DIR/hold-check" ]; do sleep 0.1; done` }, { ownTool: true });
		writeFileSync(fx.f("hold-check"), "");
		const sha = await gitIn(fx, "rev-parse", "main");
		const loop = startLoop(fx);
		await waitFor(fx, "the main check to start", () => existsSync(fx.f("check-started")));
		const pid = fx.loopPid();
		change(fx);
		await noticed(fx, loop);
		await fx.rounds("restart", 2);
		expect(fx.loopPid()).toBe(pid);
		expect(checksFile(fx)?.results?.[sha]).toBeUndefined();
		rmSync(fx.f("hold-check"));
		await restarted(fx, loop, pid);
		expect(checksFile(fx).results[sha].status).toBe("ok");
		expect(loop.out.indexOf("main passes the check")).toBeLessThan(loop.out.indexOf("↻ restarting"));
	}, 60_000);

	test("a restarted loop that fails at startup isn't restarted again; sessions are left alone", async () => {
		const fx = fixture({}, { ownTool: true });
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const [rec] = fx.records();
		change(fx, "this is not javascript (");
		expect(await exited(fx, loop, "the wrapper to give up", 30_000)).not.toBe(0);
		expect(loop.err).toContain("failed at startup");
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(1);
		expect(readRecord(fx, rec)).toMatchObject({ id: "g1", state: "running" });
		expect(fx.issue()).toMatchObject({ owner: "generator", labels: ["generating"] });
		expect(() => process.kill(Number(readFileSync(fx.f("omp-g1.started"), "utf8").split(" ")[0]), 0)).not.toThrow(); // the agent still runs
	}, 60_000);

	test("a draining loop exits as before even though its source changed", async () => {
		const fx = fixture({}, { ownTool: true });
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		loop.stop();
		await waitFor(fx, "the drain notice", () => loop.out.includes("Draining"));
		change(fx);
		await fx.rounds("restart", 2);
		expect(loop.p.exitCode).toBeNull();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(loop.out).not.toContain("own files changed");
		expect(fx.jsonl()).toMatchObject([{ id: "g1", exit: 0 }]);
	}, 60_000);
});

test("a run's id is the claim's work.run token", async () => {
	const fx = fixture();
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


// ── claims, recovery and main checks ───────────────────────────────────────────────────────

describe("claiming", () => {
	test("the token is on disk before kata claims; a loop killed mid-claim leaves a blocked record that names how to clear it, never an orphan", async () => {
		const fx = fixture();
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
		rmSync(fx.f("hold-claim")); // next-issue outlives its loop and finishes the claim
		await waitFor(fx, "the orphaned claim to finish", () => fx.issue().metadata["work.attention"] === "ok");
		expect(fx.issue()).toMatchObject({ owner: "generator", metadata: { "work.run": rec.token } });

		const second = startLoop(fx);
		await waitFor(fx, "the restart to report the interrupted claim", () => second.out.includes("is blocked"));
		expect(readRecord(fx, name)).toMatchObject({ state: "blocked" });
		expect(fx.issue().owner).toBe("generator"); // not stolen, not released
		expect(fx.count("kata.log", /\bunassign\b/)).toBe(0);
		expect(fx.count("tern.log", /^tern (new|run) /)).toBe(0);
	}, 60_000);

	test("a claim lost to someone else drops the intent and leaves their ownership alone", async () => {
		const fx = fixture();
		writeFileSync(fx.f("hold-claim"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "kata claim to be pending", () => existsSync(fx.f("claim-started")));
		expect(fx.records()).toHaveLength(1);
		setKata(fx, (s) => Object.assign(s.issues.g1, owned("theirs", [])));
		rmSync(fx.f("hold-claim"));
		await waitFor(fx, "the record to be dropped", () => fx.records().length === 0);
		await fx.rounds("admit", 1, 0); // the admission that made the claim is over
		expect(fx.issue()).toMatchObject({ owner: "generator", metadata: { "work.run": "theirs" } });
		expect(fx.count("kata.log", /\bunassign\b/)).toBe(0);
		expect(fx.count("tern.log", /^tern (new|run) /)).toBe(0);
		expect(loop.p.exitCode).toBeNull();
	}, 60_000);

	test("a restart blocks an unfinished claiming intent whatever the issue says", async () => {
		for (const state of [{ owner: null, labels: [], metadata: {} }, { owner: "generator", labels: [], metadata: {} }, owned("newer", [])]) {
			const fx = fixture();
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

	test("a launching record whose tab is gone is blocked, visible in the record, and leaves the claim untouched", async () => {
		const fx = fixture();
		setKata(fx, (s) => Object.assign(s.issues.g1, owned("t1")));
		mkdirSync(runsDir(fx), { recursive: true });
		writeFileSync(join(runsDir(fx), "t1.json"), JSON.stringify(claimRecord(fx, { state: "launching", launch: { typing: true } })));
		const loop = startLoop(fx);
		await waitFor(fx, "the block alert", () => loop.out.includes("is blocked"));
		expect(readRecord(fx, "t1.json")).toMatchObject({ state: "blocked" });
		expect(fx.issue()).toMatchObject({ owner: "generator", labels: ["generating"], metadata: { "work.run": "t1" } });
		expect(fx.count("kata.log", /\b(unassign|label rm)\b/)).toBe(0);
	}, 30_000);
});

describe("startup recovery", () => {
	test("no admission while earlier records are still being registered, even when one finishes finalizing first", async () => {
		const fx = fixture();
		setKata(fx, (s) => {
			Object.assign(s.issues.g1, owned("tok1"));
			s.issues.g2 = { ...s.issues.g1, short_id: "g2", title: "Issue two", ...owned("tok2") };
		});
		mkdirSync(runsDir(fx), { recursive: true });
		for (const n of ["x1", "x2"]) writeFileSync(join(runsDir(fx), `${n}.json`), "{}");
		const [firstName, secondName] = readdirSync(runsDir(fx)); // the order the loop will meet them in
		const fin = firstName.replace(".json", ""), held = secondName.replace(".json", "");
		writeFileSync(join(runsDir(fx), firstName), JSON.stringify(claimRecord(fx, { runId: fin, token: "tok1", session: "g1-tok1", state: "finalizing", exit: 0, tab: "55", wt: fx.repo, statusFile: join(runsDir(fx), `${fin}.status`), launch: { typing: true } })));
		writeFileSync(join(runsDir(fx), secondName), JSON.stringify(claimRecord(fx, { runId: held, id: "g2", title: "Issue two", token: "tok2", session: "g2-tok2", state: "claimed", statusFile: join(runsDir(fx), `${held}.status`), wt: join(fx.repo, ".worktrees/g2") })));
		writeFileSync(fx.f("hold-show-g2"), ""); // registering the second record stays stuck until released
		const loop = startLoop(fx, ["--slots", "2"]);
		await waitFor(fx, "the finalizing record to finish", () => fx.jsonl().some((r) => r.runId === fin));
		await fx.rounds("admit", 1, 0); // the finalized record's admission, refused while recovery runs
		expect(fx.count("kata.log", /^ready\b/)).toBe(0); // nothing was picked
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
		expect(fx.count("tern.log", /^tern (new|run) /)).toBe(0);
		rmSync(fx.f("hold-show-g2"));
		await waitFor(fx, "the held record to be released", () => fx.count("kata.log", /\bunassign g2 --expect-owner generator/) >= 1);
		expect(loop.p.exitCode).toBeNull();
	}, 60_000);
});


// ── bare roundhouse: loops are the Tern plugin's to start ───────────────────────────────────
test("bare roundhouse and its pane-era flags start no loop: they point at the Roundhouse block and the headless command, and exit 2", async () => {
	const fx = fixture();
	for (const args of [[], ["--model", "a/b"]]) { // bare --slots N is a control of the running loop now (y2vh)
		const r = await cli(fx, args);
		expect(r.code).toBe(2);
		expect(r.out).toBe("");
		expect(r.err).toContain("Loops are started from the Roundhouse block in Tern");
		expect(r.err).toContain("roundhouse run --session <name>");
	}
	expect(fx.count("tern.log", /./)).toBe(0);
	expect(fx.count("kata.log", /./)).toBe(0);
	expect(existsSync(join(fx.repo, ".git/roundhouse"))).toBe(false);
}, 30_000);


// ── a tab Tern relaunched without the loop's command (as after a restart): no status file or env comes ──
describe("a relaunched tab", () => {
	const relaunch = (fx) => writeFileSync(fx.f("relaunched-101"), "/sessions/g1.jsonl");
	const envOf = (fx) => readFileSync(fx.f("omp-g1.env"), "utf8").trim().split(" "); // cwd, ROUNDHOUSE_MANAGED, ROUNDHOUSE_SESSION, roundhouse on PATH
	// The restored agent is stopped (its tab closed), the run logged as interrupted with no human steps, and the
	// issue launched again in a new tab with the loop's env, in the same worktree; that session then finishes normally.
	async function stoppedAndRelaunched(fx, loop, first) {
		await waitFor(fx, "the relaunched tab to be closed and the run logged", () => existsSync(fx.f("closed-101")) && fx.jsonl().length === 1);
		expect(fx.jsonl()).toMatchObject([{ id: "g1", interrupted: true, notes: [expect.stringContaining("the loop stopped that agent and closed the tab")] }]);
		expect(loop.out).toContain("g1: Tern relaunched its tab 101 without the loop's command or env (it runs omp --restore /sessions/g1.jsonl): stopping that agent and closing the tab, then launching g1 again");
		await waitFor(fx, "the loop to print the interrupted run", () => loop.out.includes("↻ interrupted")); // printed after the record is written
		await waitFor(fx, "g1 to launch again in a new tab", () => fx.count("tern.log", /^tern run 102 /) === 1 && existsSync(fx.f("omp-g1.env")) && envOf(fx)[2] !== first[2]);
		const [cwd, managed, session] = envOf(fx);
		expect([cwd, managed]).toEqual([first[0], "1"]);
		expect(session).toMatch(/^g1-/);
		expect(fx.lines("tern.log").find((l) => l.startsWith("tern run 102 "))).toContain("KATA_AUTHOR='generator' ROUNDHOUSE_MANAGED=1");
		expect(loop.out).not.toContain("is blocked");
		loop.stop(); // drain first: an undrained loop hands the needs-review issue straight to an evaluator
		fx.release();
		expect(await exited(fx, loop, "the loop to exit after the relaunched session ended")).toBe(0);
		expect(fx.jsonl()).toHaveLength(2);
		expect(fx.jsonl()[1]).toMatchObject({ id: "g1", exit: 0, labels: ["needs-review"] });
		expect(fx.records()).toEqual([]);
		expect(fx.issue()).toMatchObject({ owner: null });
	}

	test("its agent is stopped, the run ends interrupted and the issue launches again managed", async () => {
		const fx = fixture();
		writeFileSync(fx.f("vanish-g1"), ""); // the typed command line is gone: its status is never written
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		const first = envOf(fx);
		rmSync(fx.f("vanish-g1"));
		rmSync(fx.f("omp-g1.env"));
		relaunch(fx);
		writeFileSync(fx.f("restart-tern"), ""); // the restart that relaunched it ends the loop's tern events: it reads tern inspect again
		await stoppedAndRelaunched(fx, loop, first);
	}, 60_000);

	test("a restarted loop adopts a run an older loop blocked for it, stops its agent and relaunches the issue", async () => {
		const fx = fixture();
		writeFileSync(fx.f("vanish-g1"), "");
		const old = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		const first = envOf(fx);
		expect((await cli(fx, ["--stop", "--now"])).code).toBe(0);
		expect(await exited(fx, old, "the first loop to detach", 10_000)).toBe(0);
		// as an older loop left it: blocked for the relaunch, from before records noted the tab's shell
		const [name] = fx.records();
		const rec = readRecord(fx, name);
		delete rec.shell;
		Object.assign(rec, { state: "blocked", reason: "Tern relaunched its tab 101 without the loop's command", relaunched: { runs: "omp --restore /sessions/g1.jsonl", handoff: null } });
		writeFileSync(join(runsDir(fx), name), JSON.stringify(rec));
		rmSync(fx.f("vanish-g1"));
		rmSync(fx.f("omp-g1.env"));
		relaunch(fx);
		const loop = startLoop(fx);
		await stoppedAndRelaunched(fx, loop, first);
	}, 90_000);

	// finalizeRun blocks a run whose command timed out and may have taken effect. That block is the human's,
	// even on a record an older loop marked relaunched: a restart neither finalizes it again nor closes its tab.
	test("a relaunched run blocked while finalizing stays blocked across a restart with the human-only steps", async () => {
		const fx = fixture();
		writeFileSync(fx.f("vanish-g1"), "");
		const old = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		expect((await cli(fx, ["--stop", "--now"])).code).toBe(0);
		expect(await exited(fx, old, "the first loop to detach", 10_000)).toBe(0);
		// as finalizeRun's catch left it, after the run ended and a kata command timed out
		const [name] = fx.records();
		const rec = readRecord(fx, name);
		const reason = "a command timed out and may have taken effect, so finalizing stopped instead of repeating it: kata label add: timed out";
		Object.assign(rec, { state: "blocked", exit: 0, reason, failures: 1, relaunched: { runs: "omp --restore /sessions/g1.jsonl", handoff: null } });
		writeFileSync(join(runsDir(fx), name), JSON.stringify(rec));
		relaunch(fx);
		const calls = fx.lines("kata.log").length;

		const loop = startLoop(fx);
		await waitFor(fx, "the next loop to start", () => loop.out.includes("loop "));
		await Bun.sleep(4000); // past the first look at the tab (every 1.5 s under the fixture's time scale)
		expect(fx.records().map((n) => readRecord(fx, n))).toMatchObject([{ id: "g1", state: "blocked", exit: 0, reason }]);
		expect(fx.jsonl()).toEqual([]);
		expect(existsSync(fx.f("closed-101"))).toBe(false);
		expect(loop.out).not.toContain("finalizing g1");
		expect(fx.lines("kata.log").slice(calls).filter((l) => !/^(show|ready|list|whoami)\b/.test(l))).toEqual([]);
		const clear = stepLines((await status(fx)).pending.find((p) => p.id === "g1").clear).join("\n");
		expect(clear).toContain("1) Stop the loop now");
		expect(clear).toContain(`Confirm nothing for run ${rec.runId}`);
		loop.stop();
		expect(await exited(fx, loop, "the loop to drain")).toBe(1);
	}, 60_000);

	// Main's loop stops a relaunched agent itself; a run an older loop blocked for its relaunch could also have its
	// tab closed by the human, as that loop's clear steps said, before this loop's first look at it.
	test("closing the tabs of 3 relaunched runs at the default infra limit finalizes each as a closed tab and the loop keeps running", async () => {
		const fx = fixture(); // limits.infra defaults to 3
		const ids = ["g1", "g2", "g3"];
		setKata(fx, (s) => { for (const id of ids.slice(1)) s.issues[id] = { ...s.issues.g1, short_id: id, title: `Issue ${id}` }; });
		for (const id of ids) writeFileSync(fx.f(`vanish-${id}`), "");
		writeFileSync(fx.f("judge.answer"), JSON.stringify({ overlap: 0 })); // the three may run side by side
		const old = startLoop(fx, ["--slots", "3"]);
		await waitFor(fx, "the fake agents to start", () => ids.every((id) => existsSync(fx.f(`omp-${id}.started`))));
		expect((await cli(fx, ["--stop", "--now"])).code).toBe(0);
		expect(await exited(fx, old, "the first loop to detach", 10_000)).toBe(0);
		const tabs = readdirSync(fx.f("tabs")).sort();
		expect(tabs).toEqual(["101", "102", "103"]);
		for (const name of fx.records()) { // as an older loop left them: blocked for the relaunch
			const rec = readRecord(fx, name);
			delete rec.shell;
			Object.assign(rec, { state: "blocked", reason: `Tern relaunched its tab ${rec.tab} without the loop's command`, relaunched: { runs: "omp --restore /sessions/x.jsonl", handoff: null } });
			writeFileSync(join(runsDir(fx), name), JSON.stringify(rec));
		}
		setKata(fx, (s) => { for (const id of ids) s.issues[id].labels.push("needs-human"); }); // so the freed issues aren't launched again
		for (const b of tabs) writeFileSync(fx.f(`closed-${b}`), ""); // the human quit each agent and closed its tab
		const loop = startLoop(fx, ["--slots", "3"]);
		// finalize logs before it removes the record and releases the claim: wait for all of it
		const released = () => { const is = JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues; return ids.every((id) => is[id].owner == null); };
		await waitFor(fx, "all three to be finalized", () => fx.jsonl().length === 3 && fx.records().length === 0 && released());
		expect(fx.jsonl().map((r) => [r.id, r.exit, Boolean(r.interrupted)]).sort()).toEqual(ids.map((id) => [id, -1, false])); // tab closed, not interrupted
		expect(fx.records()).toEqual([]);
		const issues = JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues;
		for (const id of ids) expect(issues[id].owner).toBeNull();
		const counters = join(fx.repo, ".git/roundhouse/counters.json");
		expect(existsSync(counters) ? JSON.parse(readFileSync(counters, "utf8")).infra : 0).toBe(0);
		const s = await status(fx);
		expect(s).toMatchObject({ running: true, draining: false, infra: 0 });
		expect(loop.out).not.toContain("infrastructure failures in a row");
		expect(fx.lines("osascript.log").some((l) => l.includes("repeated infrastructure failures"))).toBe(false);
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 90_000);

	test("a closed tab of a run that was never relaunched still counts as an infrastructure failure", async () => {
		const fx = fixture({ limits: { infra: 1 } }); // one counted failure drains it
		writeFileSync(fx.f("vanish-g1"), ""); // no status file ever comes
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		writeFileSync(fx.f("closed-101"), "");
		expect(await exited(fx, loop, "the loop to drain and exit")).toBe(0);
		expect(fx.jsonl()).toMatchObject([{ id: "g1", exit: -1 }]);
		expect(loop.out).toContain("1 infrastructure failures in a row");
		expect(fx.lines("osascript.log").some((l) => l.includes("repeated infrastructure failures"))).toBe(true);
	}, 60_000);
});
