// The Tern plugin driving real loop processes: Pause, Resume and Stop on a running loop, and the headless loop Start runs
// under the plugin (PATH, no pane, started again when killed, an exit after a plugin reload). What the block runs for each
// control and what it shows and decides about answers is test/luau/cases-loops.luau's, on the fake SDK. In a Tern of its
// own (test/tern-harness.js), beside the other plugin test files.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { pidAlive } from "../src/core.js";
import { cleanup, exited, fixture, slack, startLoop, waitFor } from "./loop-fixture.js";
import { dirname, join, resolve } from "node:path";
import {
	addTyped, bar, block, button, cardText, cellOf, click, ctl, daemonUp, ends, env, gitEnv, polls, press, project, restartTern, run,
	setProjects, shellIn, shot, shots, showView, start, stop, test, tmp, until,
} from "./tern-harness.js";

beforeAll(start);
afterEach(ends);
afterAll(stop);

// Real loops (test/loop-fixture.js: the real bin/roundhouse with fake kata, tern and omp) in "aardvark" and
// "aardvark2", each with a shell in it. The block's controls drive them as `roundhouse --pause/--resume/--stop [--now]`
// would; what each control runs, its Stop strip, its keys and the sessions' right-click menu are the Luau cases'.
test("Pause and Resume hold and free a real loop's admission; Let them finish drains it until its sessions end; Stop now exits it within 5 s and leaves its session running until a new loop adopts it", async () => {
	ctl("plugins", "fixtures"); // loads the plugin: this file's first test
	const row = cellOf;
	// what one project shows in the Projects view: its row and its card, selected
	const section = (name) => cardText(name).split("\n");
	const took = {};
	const lf = await fixture({}, { name: "aardvark" }), lf2 = await fixture({}, { name: "aardvark2" });
	const launches = (fx) => fx.lines("tern.log").filter((l) => /^tern new /.test(l)).map((l) => {
		const m = /roundhouse-next (\w+ \w+)/.exec(l);
		if (!m) throw new Error(`a tern new line that names no "roundhouse-next <role> <id>": ${l}`);
		return m[1];
	});
	const kata = (fx, change) => { const s = JSON.parse(readFileSync(fx.f("kata.json"), "utf8")); change(s); writeFileSync(fx.f("kata.json"), JSON.stringify(s)); };
	try {
		const loop = startLoop(lf, ["--slots", "2"]);
		await waitFor(lf, "g1 to start", () => existsSync(lf.f("omp-g1.started")));
		setProjects(lf.repo, lf2.repo);
		await shellIn(lf.repo);
		ctl("plugins", "run", "plugin.roundhouse.loops");
		const A = () => section("aardvark"), B = () => section("aardvark2");
		await showView("Projects");
		await until("aardvark's controls", () => A().includes("Pause") && A().includes("Stop"), 10_000);
		shot("controls");

		// Pause: the section says paused and the loop launches nothing: not g1's evaluator, not the ready g2
		click(button("Pause"));
		await until("aardvark paused", () => A().includes("paused") && A().includes("Resume"), 5_000);
		expect(existsSync(join(lf.repo, ".git/roundhouse/paused"))).toBe(true);
		kata(lf, (s) => { s.issues.g2 = { short_id: "g2", title: "Issue two", status: "open", labels: [], owner: null, priority: 1, created_at: "2026-01-02T00:00:00Z", metadata: {} }; });
		const m = lf.mark();
		lf.release();
		await waitFor(lf, "g1 to be finalized", () => lf.jsonl().length === 1);
		unlinkSync(lf.f("release-g1")); // g1's evaluator, once launched, waits
		await lf.rounds("admit", 1, m); // the admission g1's end runs, paused
		await polls(1);
		expect(launches(lf)).toEqual(["generator g1"]);
		expect(A()).toContain("paused");
		shot("paused");

		// Resume: the loop launches again and the section stops saying paused
		let began = Date.now();
		click(button("Resume"));
		await until("aardvark resumed", () => !A().includes("paused") && A().includes("Pause") && launches(lf).length === 3, 10_000);
		took.resumeLaunches = Date.now() - began;
		expect(launches(lf).slice(1).sort()).toEqual(["evaluator g1", "generator g2"]);
		await until("both sessions shown", () => A().includes("2/2 busy"), 5_000);

		// Stop asks in a strip; Let them finish drains the loop: the section says draining until it exits
		const asks = (name) => bar().includes(`Stop ${name}'s loop?`);
		click(button("Stop"));
		await until("Stop's strip", () => asks("aardvark"), 5_000);
		click(button("Let them finish"));
		await until("aardvark draining", () => A().includes("draining"), 5_000);
		expect(asks("aardvark")).toBe(false);
		shot("draining");
		await lf.rounds("pause", 3); // the loop's own rounds go on: still draining
		expect(loop.p.exitCode).toBeNull(); // its sessions finish first
		expect(A()).toContain("draining");
		lf.release("g1");
		lf.release("g2");
		expect(await exited(lf, loop, "the drained loop to exit")).toBe(0);
		await until("aardvark shown as stopped", () => !A().includes("draining") && A().includes("stopped"), 5_000);
		expect(A()).not.toContain("Stop");
		shot("stopped");

		// Stop now: the loop exits within 5 s and its session shows as running with no loop until a loop starts again
		const loop2 = startLoop(lf2);
		await waitFor(lf2, "aardvark2's g1 to start", () => existsSync(lf2.f("omp-g1.started")));
		await shellIn(lf2.repo);
		ctl("plugins", "run", "plugin.roundhouse.loops");
		await showView("Projects");
		await until("aardvark2's controls", () => B().includes("Stop"), 10_000);
		press("Stop", "aardvark2");
		await until("aardvark2's Stop strip", () => asks("aardvark2"), 5_000);
		began = Date.now();
		press("Stop now", "Stop aardvark2's loop?");
		expect(await exited(lf2, loop2, "the loop to exit now", 5_000)).toBe(0);
		took.stopNowExits = Date.now() - began;
		expect(took.stopNowExits).toBeLessThan(5_000 * slack()); // the 5 s contract, as within5s
		await showView("Projects");
		await until("aardvark2's session running without a loop", () => B().includes("Without a loop") && B().includes("stopped"), 5_000);
		await showView("Sessions", "aardvark2");
		await until("its session still running", () => row("g1") && block().includes("running"), 5_000);
		await showView("Projects");
		expect(pidAlive(Number(readFileSync(lf2.f("omp-g1.started"), "utf8").split(" ")[0]))).toBe(true);
		shot("stopped-now");
		const loop3 = startLoop(lf2);
		await until("a new loop adopting it", () => !B().includes("Without a loop") && B().includes("1/1 busy") && B().includes("Pause"), 10_000);
		loop3.stop();
		lf2.release();
		expect(await exited(lf2, loop3, "the new loop to exit")).toBe(0);
		if (process.env.TERN_SHOTS) writeFileSync(join(shots, "controls-took.json"), JSON.stringify(took, null, 2));
	} finally {
		await cleanup();
	}
}, 180_000);

// Start runs the real bin/roundhouse headless under the plugin's host half (here serve's), with no tab or
// pane of its own. $HOME/.local/bin, which the plugin puts on its processes' PATH ahead of Tern's own, holds
// fake omp (its model probe fails bad/* selectors) and caffeinate; bun is found where mise keeps it
// ($HOME/.local/share/mise/installs/bun/<version>/bin) and kata is the fake one in $HOME/.bun/bin. Each
// project's issues are fake-kata.json in its checkout. The plugin reads these folders as it loads: restart
// Tern after this.
const loopTools = () => {
	const bin = join(env.HOME, ".local/bin"), mise = join(env.HOME, ".local/share/mise/installs/bun/1.0.0/bin");
	if (existsSync(bin)) return;
	mkdirSync(bin, { recursive: true });
	const put = (name, text) => writeFileSync(join(bin, name), text, { mode: 0o755 });
	put("omp", `#!/bin/sh\nprev=; for a; do [ "$prev" = --model ] && model=$a; prev=$a; done\ncase $model in bad/*) printf 'Model "%s" not found\\n' "$model" >&2; exit 1;; esac\necho OK\n`);
	put("caffeinate", "#!/bin/sh\nexit 0\n");
	mkdirSync(mise, { recursive: true });
	symlinkSync(process.execPath, join(mise, "bun"));
};
const stopLoop = (dir) => Bun.spawnSync([process.execPath, resolve(import.meta.dir, "../bin/roundhouse"), "--stop", "--now"], { cwd: dir, env: gitEnv });
const statusOf = (dir) => JSON.parse(Bun.spawnSync([process.execPath, resolve(import.meta.dir, "../bin/roundhouse"), "status", "--json"], { cwd: dir, env: gitEnv }).stdout.toString());
const ownerOf = (r) => { try { return JSON.parse(readFileSync(r.state("loop.lock/owner.json"), "utf8")); } catch { return null; } };
// Whether the host half keeps dir's loop running (its kv entry's run, set by Start, cleared by a stop): supervise
// starts only those.
const keptRunning = (dir) => {
	try { return JSON.parse(readFileSync(join(tmp, "config/plugin-data/roundhouse/kv.json"), "utf8")).projects.some((p) => p.path === dir && p.run === true); } catch { return false; }
};
const slotsShown = (name) => (cardText(name).match(/With (\d+) slots/) ?? [])[1];
// The panel's slot field (the input keyed "slots <dir>"), its count, and a click on its stepper's inc or dec.
const slotsField = (name) => `.sf-input[data-id$="slots ${join(tmp, "repos", name)}"]`;
const counter = (name) => Number(ctl("tree", slotsField(name)).nodes[0]?.text?.match(/\d+/)?.[0]);
const step = (name, act) => click(ctl("tree", `${slotsField(name)} .sf-in-stepb[data-act="${act}"]`).nodes[0]);
// Whether the panel and its preview show count n, settled.
const settled = (name, n) => counter(name) === n && slotsShown(name) === String(n) && !/Updating…|Working out/.test(cardText(name));
// Opens Start's panel on `name` (unless open) and sets its slot count with the stepper, waiting for each preview.
const startPanel = async (name, slots) => {
	const seen = async (what, ok) => {
		try { await until(what, ok, 30_000); } catch (e) { throw new Error(`${e.message}; ${name}'s card:\n${cardText(name)}`); }
	};
	if (!button("Start loop", name)) {
		press("Start", name);
		await seen(`${name}'s preview`, () => counter(name) > 0 && settled(name, counter(name)));
	}
	while (counter(name) !== slots) {
		const at = counter(name), next = at > slots ? at - 1 : at + 1;
		step(name, at > slots ? "dec" : "inc");
		await seen(`${name}'s preview for ${next} slots`, () => settled(name, next));
	}
};
const sessions = () => ctl("state").sessions.map((s) => `${s.name}:${s.tabs}${s.current ? "*" : ""}`);

// nu has a shell in the Tern session "nu-work" of the temp daemon, which the loop's `tern` talks to: its
// sessions open there. serve (whose host half runs the loop) gets a PATH with neither bun nor kata.
test("Start runs the loop under the plugin with no pane, even when Tern's PATH lacks bun; a killed loop is started again; Stop now stops it for good", async () => {
	loopTools();
	const nu = project("nu");
	await restartTern({ PATH: `${dirname(Bun.which("tern"))}:/usr/bin:/bin` });
	expect(Bun.spawnSync(["sh", "-c", "command -v bun || command -v kata"], { env: { PATH: `${dirname(Bun.which("tern"))}:/usr/bin:/bin` } }).exitCode).not.toBe(0);
	await daemonUp();
	expect(run(["tern", "new", "session", "nu-work", "--cwd", nu.dir, "--json"])).toMatchObject({ code: 0 });
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await until("the block", () => button("Add project"), 10_000);
	await addTyped(nu.dir);
	await until("nu listed with Start", () => button("Start", "nu"), 10_000);
	try {
		await startPanel("nu", 2);
		const before = { focused: ctl("state").focused.id, sessions: sessions() };
		press("Start loop", "nu");
		const clicked = Date.now();
		await until("status --json: nu's loop running", () => statusOf(nu.dir).running === true, 5_000);
		const took = Date.now() - clicked;
		if (process.env.TERN_SHOTS) writeFileSync(join(shots, "start-took.json"), JSON.stringify({ nuRunningMsAfterStartLoop: took }, null, 2));
		const lock = ownerOf(nu);
		expect(lock).toMatchObject({ slots: 2, session: "nu-work" }); // headless, its sessions in nu-work
		expect(Bun.spawnSync(["lsof", "-a", "-p", String(lock.pid), "-d", "cwd", "-Fn"]).stdout.toString()).toContain(`n${nu.dir}\n`);
		// bin/roundhouse (the loop's parent) runs under the Tern that runs the plugin, not a shell in a pane
		const ppid = (pid) => Bun.spawnSync(["ps", "-o", "ppid=", "-p", String(pid)]).stdout.toString().trim();
		expect(Bun.spawnSync(["ps", "-o", "comm=", "-p", ppid(ppid(lock.pid))]).stdout.toString()).toMatch(/tern\s*$/);
		expect({ focused: ctl("state").focused.id, sessions: sessions() }).toEqual(before); // no tab or pane of its own
		await until("nu running at 0/2 busy", () => cardText("nu").includes("0/2 busy"), 10_000);
		shot("started");

		process.kill(lock.pid, "SIGKILL");
		await until("nu's loop started again", () => { const o = ownerOf(nu); return o && o.pid !== lock.pid && pidAlive(o.pid); }, 15_000);
		await until("nu running again", () => cardText("nu").includes("0/2 busy"), 10_000);

		press("Stop", "nu");
		await until("Stop's strip", () => button("Stop now", "Stop nu's loop?"), 5_000);
		press("Stop now", "Stop nu's loop?");
		await until("nu stopped, with Start", () => cardText("nu").split("\n").includes("stopped") && button("Start", "nu"), 15_000);
		await until("nu no longer kept running", () => !keptRunning(nu.dir), 5_000); // what supervise acts on
		await polls(2);
		expect(statusOf(nu.dir).running).toBe(false);
		shot("stopped-for-good");
	} finally {
		stopLoop(nu.dir);
	}
}, 120_000);

// omega's loop is started by this load of the plugin; the plugin reloads (the loop runs on, its pid in omega's kv
// entry); then the loop dies the way a crash does, with a known line on stderr. A bun wrapper stands in for mise's so
// the test can make it: on SIGUSR1 it kills the loop (SIGKILL, so no stopped.json) and exits 3 with the line. Its bun
// keeps the wrapper's stdin (fd 3: a background job's own is /dev/null), which the host's tower watcher reads.
// Only Tern's process_exit tells the new VM that status and stderr: without them supervise sees a loop that died with no
// exit and starts it again; with them it fails fast, shows the error and doesn't.
test("a loop that exits after a plugin reload reaches supervise with its status and stderr: the block shows its error, not a plain stop", async () => {
	loopTools();
	const omega = project("omega");
	const bun = join(env.HOME, ".local/share/mise/installs/bun/1.0.0/bin/bun");
	const line = "omega loop crashed: known stderr line";
	await restartTern(); // reads $HOME/.local/bin and the mise folder as it loads
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await until("the block", () => button("Add project"), 10_000);
	await addTyped(omega.dir);
	await until("omega listed with Start", () => button("Start", "omega"), 10_000);
	// serve's clock runs only while something draws: a stopped loop's card draws nothing, as a real Tern's daemon clock always does
	let pump = null;
	try {
		await startPanel("omega", 1);
		unlinkSync(bun);
		writeFileSync(bun, `#!/bin/sh\nexec 3<&0\n"${process.execPath}" "$@" <&3 &\nc=$!\ntrap 'pkill -9 -P $c; kill -9 $c; echo "${line}" >&2; exit 3' USR1\nwait $c\nexit $?\n`, { mode: 0o755 });
		press("Start loop", "omega");
		await until("omega's loop running", () => statusOf(omega.dir).running === true, 15_000);
		const lock = ownerOf(omega);
		const kv = () => JSON.parse(readFileSync(join(tmp, "config/plugin-data/roundhouse/kv.json"), "utf8")).projects.find((p) => p.path === omega.dir);
		const pid = kv().pid;
		expect(typeof pid).toBe("number");
		expect(pidAlive(pid)).toBe(true);

		const before = ctl("state").focused.id;
		ctl("plugins", "fixtures"); // a plugin reload: the VM that started the loop is gone
		await until("the reloaded block", () => ctl("state").focused.id === before && button("Add project"), 10_000);
		await polls(2);
		expect(ownerOf(omega)).toEqual(lock); // adopted, not started again
		expect(pidAlive(pid)).toBe(true);
		expect(keptRunning(omega.dir)).toBe(true);

		pump = setInterval(() => ctl("wait", "100"), 200);
		process.kill(pid, "SIGUSR1");
		await until("omega's error", () => cardText("omega").includes(`The loop exited at startup: ${line}`), 15_000);
		expect(cardText("omega").split("\n")).toContain("failed");
		expect(JSON.parse(readFileSync(omega.state("start-error.json"), "utf8")).error).toBe(line);
		await until("omega no longer kept running", () => !keptRunning(omega.dir), 5_000);
		await polls(2);
		expect(pidAlive(lock.pid)).toBe(false); // not started again
		expect(statusOf(omega.dir).running).toBe(false);
		shot("exit-after-reload");
	} finally {
		clearInterval(pump);
		stopLoop(omega.dir);
		unlinkSync(bun);
		symlinkSync(process.execPath, bun);
	}
}, 120_000);
