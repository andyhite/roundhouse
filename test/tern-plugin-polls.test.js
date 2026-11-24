// The Tern plugin's host half following `roundhouse tower --watch`: its idle and open updates, failed and odd answers, and
// what a pane's exit shows between answers. Each test restarts serve at a time scale of its own. In a Tern of its own
// (test/tern-harness.js), beside the other plugin test files.
import { afterAll, beforeAll, expect } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { slack } from "./loop-fixture.js";
import { block, board, button, cardOf, cardText, ctl, env, focusedNodes, has, owner, poll, polls, repo, restartTern, running, setKv, setProjects, shellIn, shot, shots, shown, showView, start, stop, test, textsIn, tmp, until, watcherPids } from "./tern-harness.js";

beforeAll(start);
afterAll(stop);

// A bun ahead of the real one on the host's PATH logs each `roundhouse tower` it starts (its first flag: --watch, --outage).
const towerStarts = (name) => {
	const shim = join(env.HOME, ".bun/bin/bun"), log = join(tmp, `${name}-starts.log`);
	writeFileSync(shim, `#!/bin/sh\n[ "$2" = tower ] && echo "$3" >> '${log}'\nexec '${process.execPath}' "$@"\n`, { mode: 0o755 });
	return { starts: () => { try { return readFileSync(log, "utf8").split("\n").filter(Boolean); } catch { return []; } }, remove: () => rmSync(shim, { force: true }) };
};

// kappa runs a loop the plugin didn't start (none is marked to run) and, after a fresh Tern, no block is open: the
// host's watcher keeps the kv `tower` it sets current (kappa's busy count follows its runs), each change before the
// 5 s backstop (at this scale) could show it, and starts no other tower. Opening the block shows fresh data within 2 s.
// Skipped (roundhouse#jy6d): under check load it times out waiting for "kappa 1/2 busy"; passes alone. Re-enable once fixed.
test.skip("with nothing open the host's watcher shows a run's change ahead of the backstop and starts no other tower; opening the block shows fresh data within 2 s", async () => {
	const kappa = repo("kappa");
	owner(kappa, 2);
	board(kappa, {});
	setProjects(kappa.dir);
	const kv = join(tmp, "config/plugin-data/roundhouse/kv.json");
	const busy = () => {
		try { return JSON.parse(readFileSync(kv, "utf8")).tower?.status?.find((s) => s.dirs.includes(kappa.dir))?.segments[0].text ?? null; } catch { return null; }
	};
	const tower = towerStarts("idle");
	const took = [];
	try {
		await restartTern({ ROUNDHOUSE_TIME_SCALE: "0.5" });
		await shellIn(kappa.dir);
		await until("kappa in the tower", () => busy() === "kappa 0/2 busy", 15_000);
		for (const [n, change] of [[1, () => running(kappa, { runId: "k1", id: "k1", title: "Kappa one" })], [0, () => unlinkSync(kappa.state("runs/k1.json"))]]) {
			const at = Date.now();
			change();
			await poll(`kappa ${n}/2 busy`, () => busy() === `kappa ${n}/2 busy`, 4_000 * slack()); // not 1 s: a full check's burst outruns the lagging load average (roundhouse#28cc); a backstop pickup still fails it
			took.push(Date.now() - at);
		}
		expect(tower.starts()).toEqual(["--watch"]);
	} finally {
		tower.remove();
	}

	running(kappa, { runId: "k2", id: "k2", title: "Kappa two" });
	const opened = Date.now();
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await poll("the open block's Busy tile", () => block().includes("1/2"), 2_000 * slack()); // the 2 s contract: the Busy tile (Overview) ...
	await showView("Sessions", "kappa");
	await poll("the open block's fresh kappa", () => shown().includes("Kappa two"), 2_000 * slack()); // ... and its session (Project mode)
	const fresh = Date.now() - opened;
	shot("poll-fresh");
	setProjects();
	if (process.env.TERN_SHOTS) writeFileSync(join(shots, "poll.json"), JSON.stringify({ changeToKvMs: took, openToFreshMs: fresh }, null, 2));
}, 120_000);

// xi1's session runs a stand-in omp, exec'd in its tab's shell (so its exit ends the pane), which Tern lists as an
// agent from the progress it prints every 0.1 s (the state file's "1": working; Tern can miss a report sent as the
// command starts). At this scale the polls come a minute apart even while hot (the window's agent backstop five):
// the row changes only on what Tern reports. The agent waiting for input (the window's agent_state, then its
// `agents` action to the block) shows as needs you, and the pane's exit (the host's pane_exited: Tern reports no
// agent_finished for an agent typed into a shell) turns the row from working to running, each within 1 s: the
// contract, stretched by slack() alone.
test("a session whose pane exits updates its row within a second, without waiting for the poll", async () => {
	const ex = repo("exits"), bin = join(tmp, "exit-bin"), file = join(bin, "state");
	owner(ex, 2);
	board(ex, {});
	setProjects(ex.dir);
	await restartTern({ ROUNDHOUSE_TIME_SCALE: "30" });
	mkdirSync(bin, { recursive: true });
	writeFileSync(join(bin, "omp"), `#!/bin/sh\nwhile :; do s=$(cat "$1" 2>/dev/null); [ "$s" = exit ] && printf '\\033]9;4;0;0\\007' && exit 0; printf '\\033]9;4;%s;50\\007' "$s"; sleep 0.1; done\n`, { mode: 0o755 });
	writeFileSync(file, "1");
	const pane = await shellIn(ex.dir);
	ctl("type", JSON.stringify(`PATH=${bin}:$PATH; exec omp ${file}`));
	ctl("key", "Enter");
	running(ex, { runId: "x1", id: "xi1", title: "Exits soon", tab: String(pane) });
	const kv = () => JSON.parse(readFileSync(join(tmp, "config/plugin-data/roundhouse/kv.json"), "utf8"));
	await until("xi1's agent working in kv", () => (ctl("wait", "100"), kv().agents?.[pane] === "working"), 10_000);
	ctl("plugins", "run", "plugin.roundhouse.loops"); // polls at once, with the agent working
	await showView("Sessions", "exits");
	const rowOf = () => focusedNodes().find((n) => n.role === "row" && has(n.children, (c) => c.text === "Exits soon")) ?? null;
	const rowState = () => { const r = rowOf(); return r ? textsIn(r).map((t) => t.trim()).find((t) => t === "working" || t === "running") ?? null : null; };
	await until("xi1's row working", () => rowState() === "working", 10_000);
	shot("exit-before");
	// the agent waiting for input: the window's agent_state, and its `agents` action to the block
	writeFileSync(file, "4");
	await poll("xi1's row needing you", () => (ctl("wait", "20"), textsIn(rowOf()).some((t) => t.trim() === "needs you")), 1_000 * slack());
	writeFileSync(file, "1");
	await poll("xi1's row working again", () => (ctl("wait", "20"), rowState() === "working"), 1_000 * slack());
	writeFileSync(file, "exit");
	const at = Date.now();
	await poll("xi1's row running", () => (ctl("wait", "20"), rowState() === "running"), 1_000 * slack());
	const took = Date.now() - at;
	shot("exit-after");
	if (process.env.TERN_SHOTS) writeFileSync(join(shots, "exit-took.json"), JSON.stringify({ paneExitToRowMs: took, pollMs: 60_000 }, null, 2));
}, 120_000);

// One project, its loop kept running (adopted: its lock's owner is this test process), and an open block, with no
// change. A bun ahead of the real one on the host's PATH logs each `roundhouse tower` and `roundhouse supervise` it
// starts. Once the block's opening has settled, a minute (scaled) starts no tower (the watcher answers what changes, and
// the backstop is a line to it) and at most a quarter of the supervise rounds the 2 s timers this replaced started.
test("an idle block starts no tower process and at most a quarter of the supervise processes the 2 s timers did", async () => {
	const quiet = repo("quiet"), scale = 0.25;
	owner(quiet, 2);
	board(quiet, {});
	setKv({ projects: [{ path: quiet.dir, run: true }] });
	const shim = join(env.HOME, ".bun/bin/bun"), log = join(tmp, "bun-starts.log");
	writeFileSync(shim, `#!/bin/sh\necho "$2" >> '${log}'\nexec '${process.execPath}' "$@"\n`, { mode: 0o755 });
	try {
		await restartTern({ ROUNDHOUSE_TIME_SCALE: String(scale) });
		await shellIn(quiet.dir);
		ctl("type", JSON.stringify("while :; do date; sleep 1; done")); // serve's clock runs only while something draws
		ctl("key", "Enter");
		ctl("plugins", "run", "plugin.roundhouse.loops");
		await until("quiet's session count", () => block().includes("0/2"), 10_000);
		await Bun.sleep(10_000 * scale + 1_000);
		const starts = () => { try { return readFileSync(log, "utf8").split("\n"); } catch { return []; } };
		const from = starts().length, minute = 60_000 * scale;
		await Bun.sleep(minute);
		const seen = starts().slice(from - 1);
		const counts = { tower: seen.filter((l) => l === "tower").length, supervise: seen.filter((l) => l === "supervise").length };
		const before = { tower: minute / (2_000 * scale), supervise: minute / (2_000 * scale) };
		if (process.env.TERN_SHOTS) writeFileSync(join(shots, "idle-starts.json"), JSON.stringify({ scale, windowMs: minute, counts, timers2s: before }, null, 2));
		expect(counts.supervise).toBeGreaterThan(0); // the loop is kept running: supervise rounds go on
		expect(counts.tower).toBe(0);
		expect(counts.supervise).toBeLessThanOrEqual(before.supervise / 4);
	} finally {
		rmSync(shim, { force: true });
		setProjects();
	}
}, 120_000);

// No earlier data: tower.json is a directory, so nothing is kept to draw stale (nor saved), and the only listed path
// is too long for an argument list, so every watcher fails to start. At this scale its restarts come 30 s and more
// apart: the start `r` makes is at once.
test("a failing tower with no earlier data shows its error in code with Retry, and r starts it again at once", async () => {
	const towerFile = join(tmp, "config/plugin-data/roundhouse/tower.json");
	setProjects(join(tmp, "x".repeat(2 * 1024 * 1024)));
	await until("tower.json a directory", () => { rmSync(towerFile, { recursive: true, force: true }); try { mkdirSync(towerFile); return true; } catch { return false; } }, 5_000);
	try {
		await restartTern({ ROUNDHOUSE_TIME_SCALE: "30" });
		ctl("plugins", "run", "plugin.roundhouse.loops");
		await until("the error card", () => cardOf("Can't read the loops") !== null, 10_000);
		const card = cardOf("Can't read the loops");
		expect(ctl("tree", ".sf-card[data-tone='error'] .sf-head").nodes.map((n) => n.text)).toContain("Can't read the loops");
		// the tool's error in a code block in the card
		const code = [];
		has(card, (n) => { if ((n.class ?? "").split(/\s+/).includes("sf-code")) code.push(n); return false; });
		expect(code.length).toBe(1);
		expect(cardText("Can't read the loops")).toMatch(/roundhouse tower couldn't start: .*Argument list too long/);
		expect(button("Retry", "Can't read the loops")).not.toBe(null);
		expect(shown()).not.toContain("No projects yet");
		expect(ctl("tree", ".sf-skeleton").nodes.length).toBe(0);
		shot("tower-error");
		// fixed, then `r`: the watcher starts at once, not when its backoff ends
		setProjects();
		const pressed = Date.now();
		ctl("key", "r");
		await poll("the watcher r started", () => shown().includes("No projects yet"), 10_000 * slack());
		const took = Date.now() - pressed;
		expect(cardOf("Can't read the loops")).toBe(null);
		shot("tower-retried");
		if (process.env.TERN_SHOTS) writeFileSync(join(shots, "retry.json"), JSON.stringify({ retryToFreshMs: took, restartMs: 30_000 }, null, 2));
	} finally {
		rmSync(towerFile, { recursive: true, force: true });
	}
}, 120_000);

// A bun ahead of the real one on the host's PATH logs each `roundhouse tower` it starts (its first flag) and, while the
// answer file exists, a `tower --watch` it starts is a stand-in that prints the file's text at once and on each line of
// inputs, and exits on a line that comes once the file is gone. kappaStatus is what an answer writes to kv.
const towerShim = (name) => {
	const shim = join(env.HOME, ".bun/bin/bun"), answer = join(tmp, `${name}-answer`), log = join(tmp, `${name}-starts.log`);
	writeFileSync(shim, `#!/bin/sh\nif [ "$2" = tower ]; then\n  echo "$3" >> '${log}'\n  if [ "$3" = --watch ] && [ -f '${answer}' ]; then\n    cat '${answer}'; echo\n    while read l; do [ -f '${answer}' ] || exit 1; cat '${answer}'; echo; done\n    exit 0\n  fi\nfi\nexec '${process.execPath}' "$@"\n`, { mode: 0o755 });
	const starts = (flag) => { try { return readFileSync(log, "utf8").split("\n").filter((l) => l === flag).length; } catch { return 0; } };
	return {
		answer: (text) => writeFileSync(answer, text),
		clear: () => rmSync(answer, { force: true }),
		watchers: () => starts("--watch"),
		outages: () => starts("--outage"),
		remove: () => rmSync(shim, { force: true }),
	};
};
const kappaStatus = (kappa) => { try { return JSON.parse(readFileSync(join(tmp, "config/plugin-data/roundhouse/kv.json"), "utf8")).tower?.status?.find((s) => s.dirs.includes(kappa.dir))?.segments.map((s) => s.text) ?? []; } catch { return []; } };
const stale = (kappa) => kappaStatus(kappa).some((t) => /stale|unavailable/.test(t));

// The watcher killed, the next one (the shim's stand-in) answers null, then {}: each answer is a failure drawn stale
// (an --outage each), and the stand-in runs on, answering every backstop line. With the file gone it exits on its next
// line, and the real watcher, started again, draws fresh data.
test("a tower answer of null or JSON without sections is a failed answer: the status goes stale and the watcher's next answer still lands", async () => {
	const kappa = repo("kappa", { parent: join(tmp, "bad") });
	owner(kappa, 2);
	board(kappa, {});
	setProjects(kappa.dir);
	const tower = towerShim("bad");
	try {
		await restartTern({ ROUNDHOUSE_TIME_SCALE: "0.5" });
		await shellIn(kappa.dir);
		await until("kappa in the tower", () => kappaStatus(kappa).includes("kappa 0/2 busy"), 15_000);
		tower.answer("null");
		process.kill(watcherPids()[0], "SIGKILL");
		await until("the stand-in watcher", () => tower.watchers() === 2, 15_000);
		for (const bad of ["null", "{}"]) {
			tower.answer(bad);
			const from = tower.outages();
			await until(`two failed answers after ${bad}`, () => tower.outages() >= from + 2, 30_000);
			expect(stale(kappa)).toBe(true);
		}
		expect(tower.watchers()).toBe(2); // the stand-in answered all of them
		tower.clear();
		running(kappa, { runId: "b1", id: "b1", title: "Bad one" });
		await until("fresh data after the bad answers", () => kappaStatus(kappa).includes("kappa 1/2 busy") && !stale(kappa), 30_000);
		expect(tower.watchers()).toBe(3);
	} finally {
		tower.remove();
		setProjects();
	}
}, 120_000);

// The kv directory is read-only while an answer changes, so writing the tower raises in the host's callback (an
// --outage follows); the same watcher's next answer lands once it's writable again.
test("a kv write that raises while drawing an answer doesn't stop later answers", async () => {
	const kappa = repo("kappa", { parent: join(tmp, "kv") });
	owner(kappa, 2);
	board(kappa, {});
	setProjects(kappa.dir);
	const dir = join(tmp, "config/plugin-data/roundhouse");
	const tower = towerShim("kv");
	try {
		await restartTern({ ROUNDHOUSE_TIME_SCALE: "0.5" });
		await shellIn(kappa.dir);
		await until("kappa in the tower", () => kappaStatus(kappa).includes("kappa 0/2 busy"), 15_000);
		chmodSync(dir, 0o555);
		const from = tower.outages();
		running(kappa, { runId: "v1", id: "v1", title: "Kv one" });
		await until("the answer that raised", () => tower.outages() > from, 30_000);
		expect(kappaStatus(kappa)).not.toContain("kappa 1/2 busy");
		chmodSync(dir, 0o755);
		await until("the answer after the raise", () => kappaStatus(kappa).includes("kappa 1/2 busy"), 30_000);
		expect(tower.watchers()).toBe(1);
	} finally {
		chmodSync(dir, 0o755);
		tower.remove();
		setProjects();
	}
}, 120_000);
