// The Tern plugin's host half (roundhouse#1eaf): a merged toast at its most severe notice's level, the running loops'
// previews shared by every open block, the window's `agents` action asking the watcher only for a change, processes
// killed at their timeout named so, a missing bun starting no --outage, and the window's agents in kv as it loads. In a
// Tern of its own (test/tern-harness.js), beside the other plugin test files.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { block, board, button, cardText, classed, ctl, ends, env, nodes, onEnd, owner, polls, press, projectRow, repo, restartTern, running, setKv, setProjects, shellIn, shot, shown, showView, start, stop, test, textOf, texts, tmp, until, watcherPids } from "./tern-harness.js";

beforeAll(start);
afterEach(ends);
afterAll(stop);

// A bun ahead of the real one on the host's PATH: it logs each spawn's arguments (the bin script, then its subcommand:
// tower, --dry-run, --pause, ...) and, with inputs, each line of inputs the host writes a `tower --watch` (through tee: a
// killed watcher's shell then waits on tee until the next line); runs `sleep` instead of a spawn whose arguments hold a
// word in its hang file (a process that never answers, killed at its timeout); exits 127 for a `tower` while its gone file
// exists (what `env` does when it finds no bun); else runs the real bun.
const spawnShim = (name, inputs = false) => {
	const shim = join(env.HOME, ".bun/bin/bun"), log = join(tmp, `${name}-spawns.log`), lines = join(tmp, `${name}-inputs.log`), hang = join(tmp, `${name}-hang`), gone = join(tmp, `${name}-gone`);
	writeFileSync(shim, `#!/bin/sh\necho "$*" >> '${log}'\nif [ -f '${hang}' ]; then for w in $(cat '${hang}'); do case " $* " in *" $w "*) exec sleep 600;; esac; done; fi\n` +
		`if [ -f '${gone}' ] && [ "$2" = tower ]; then exit 127; fi\n` +
		(inputs ? `if [ "$2" = tower ] && [ "$3" = --watch ]; then tee -a '${lines}' | '${process.execPath}' "$@"; exit $?; fi\n` : "") +
		`exec '${process.execPath}' "$@"\n`, { mode: 0o755 });
	const read = (f) => { try { return readFileSync(f, "utf8").split("\n").filter(Boolean); } catch { return []; } };
	onEnd(() => rmSync(shim, { force: true }));
	return {
		lines: () => read(log),
		inputs: () => read(lines),
		count: (sub) => read(log).filter((l) => l.split(" ")[1] === sub).length,
		hang: (...words) => writeFileSync(hang, words.join(" ")),
		unhang: () => rmSync(hang, { force: true }),
		gone: (on) => (on ? writeFileSync(gone, "") : rmSync(gone, { force: true })),
	};
};

// A one-shot Carly Lua run in the window (cx is its window's), whose string result must be `expected`.
const lua = (code, expected) => {
	ctl("carly", "open");
	try {
		ctl("carly", "lua", JSON.stringify(code));
		ctl("carly", "last", JSON.stringify(expected));
	} finally {
		ctl("carly", "close");
	}
};

// 2bhh: notices new in one answer share one toast, at the most severe one's level.
// Skipped (roundhouse#jy6d): failed on main under check load (0f55b682), not fixed since. Re-enable once fixed.
test.skip("an answer carrying an info notice (an issue waiting on you) and an alert shows one toast at the alert's level, both texts in it", async () => {
	const theta = repo("theta");
	owner(theta, 1);
	board(theta, {});
	onEnd(() => setProjects());
	await restartTern(); // a fresh window loading the plugin (also when this test runs alone)
	setProjects(theta.dir);
	await shellIn(theta.dir);
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await showView("Projects");
	await until("theta's row", () => projectRow("theta"), 10_000);
	await polls(2); // the first answer only learns what exists: the notices below are new to a later one
	// a toast is a `.toast` element whose class carries its level: err for error, warn, info, ok
	const toasts = () => nodes(/\btoast\b/).filter((n) => classed(n, "toast"));
	expect(toasts()).toEqual([]);
	theta.put("feed.jsonl", JSON.stringify({ time: new Date().toISOString(), level: "alert", issue: "t1", text: "t1 (generator) is blocked: its tab is gone" }) + "\n");
	board(theta, { waitingOnYou: [{ id: "t5", title: "Pick a name", why: "which product name?" }] });
	await until("the merged toast", () => toasts().length > 0, 10_000);
	// one toast for both notices, at the alert's level (error), the alert's text first, then the issue's
	expect(toasts().map((n) => n.class)).toEqual(["toast err"]);
	expect(textOf(toasts()[0])).toContain("theta: t1 (generator) is blocked: its tab is gone · theta: Pick a name needs you");
	expect(textOf(toasts()[0])).toContain("t5 · which product name?");
}, 60_000);

// ggeq: the running loops' previews are the host's, one per loop and live key however many blocks are open, and the
// window's `agents` action writes the watcher a line of inputs only when the agents changed.
test("two open blocks run one dry run per loop and key; agents actions that change nothing ask the watcher nothing", async () => {
	const mu = repo("mu");
	owner(mu, 2);
	board(mu, {});
	setProjects(mu.dir);
	onEnd(() => { setKv({ agents: {} }); setProjects(); });
	const spawns = spawnShim("ggeq", true);
	await restartTern({ ROUNDHOUSE_TIME_SCALE: "1" }); // the backstop's line every 10 s
	for (let i = 0; i < 2; i++) {
		await shellIn(mu.dir);
		ctl("plugins", "run", "plugin.roundhouse.loops");
		await until("a block's mu", () => block().length > 0, 10_000);
	}
	const pane = ctl("state").focused.id;
	lua(`local n = 0\nfor _, p in cx.session:panes() do if p.block == "roundhouse.loops" then n += 1 end end\nreturn tostring(n)`, "2");
	await until("mu's first dry run", () => spawns.count("--dry-run") >= 1, 15_000);
	await Bun.sleep(1_000);
	expect(spawns.count("--dry-run")).toBe(1); // two blocks, one preview
	// the loop's live key changes (a session starts): both blocks open, one more dry run
	running(mu, { runId: "m1", id: "m1", title: "Mu one" });
	await until("the dry run for the new key", () => spawns.count("--dry-run") > 1, 15_000);
	await polls(1);
	await Bun.sleep(1_000);
	expect(spawns.count("--dry-run")).toBe(2);

	// twenty `agents` actions with the agents as they were: no line of inputs (the backstop's comes 10 s apart)
	const quiet = spawns.inputs().length;
	lua(`for _ = 1, 20 do pcall(cx.session.event, cx.session, ${pane}, { ev = "action", act = "agents" }) end\nreturn "sent"`, "sent");
	await Bun.sleep(2_000);
	expect(spawns.inputs().length - quiet).toBeLessThanOrEqual(1);
	// one for agents that did change: a line, with them
	setKv({ agents: { 4242: "working" } });
	lua(`pcall(cx.session.event, cx.session, ${pane}, { ev = "action", act = "agents" })\nreturn "sent"`, "sent");
	await until("a line with the changed agents", () => spawns.inputs().at(-1)?.includes("4242"), 3_000);
	expect(spawns.count("tower")).toBe(1); // all of it went to the one watcher
}, 120_000);

// tycj: a process killed at its timeout reads as timed out; a watcher that finds no bun (exit 127) starts no --outage.
test("a roundhouse process that times out is reported as timed out (a control, a dry run); a missing bun spawns no --outage", async () => {
	const nu = repo("nu"), xi = repo("xi");
	owner(nu, 2);
	board(nu, {});
	writeFileSync(join(xi.dir, ".roundhouse.json"), "{}\n"); // set up, not running: Start offers its panel
	setProjects(nu.dir, xi.dir);
	onEnd(() => setProjects());
	const spawns = spawnShim("tycj");
	await restartTern({ ROUNDHOUSE_TIME_SCALE: "0.5" });
	await shellIn(nu.dir);
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await showView("Projects");
	await until("nu's Pause", () => button("Pause", "nu"), 10_000);
	spawns.hang("--pause", "--dry-run");
	press("Pause", "nu");
	press("Start", "xi");
	running(nu, { runId: "n1", id: "n1", title: "Nu one" }); // a new live key: nu's own dry run, which hangs too
	// the Pause's 15 s and both dry runs' 30 s run together; the clock is real time, as a Tern daemon's
	await until("the Pause and both dry runs timed out", () => /after 30 s/.test(cardText("nu")) && /after 30 s/.test(cardText("xi")), 60_000);
	const timedOut = (text) => text.split("\n").some((t) => t.includes("roundhouse --dry-run timed out after 30 s"));
	expect(cardText("nu")).toContain("roundhouse --pause timed out after 15 s");
	expect(timedOut(cardText("nu"))).toBe(true); // the running loop's preview: "Can't tell what it would launch: …"
	expect(cardText("nu")).toContain("Can't tell what it would launch:");
	expect(timedOut(cardText("xi"))).toBe(true); // the Start panel's Slots preview
	expect(cardText("xi")).toContain("Can't tell what it would launch:");
	shot("timed-out");

	// no bun to run (env's 127): the watcher killed, each start after finds none and draws the error, with no --outage
	spawns.unhang();
	spawns.gone(true);
	const [pid] = watcherPids();
	const from = spawns.lines().length;
	process.kill(pid, "SIGKILL");
	await until("the 127 watcher's error", () => shown().includes("roundhouse tower --watch exited 127"), 15_000);
	const since = () => spawns.lines().slice(from);
	await until("three watcher starts that found no bun", () => since().filter((l) => l.includes(" tower --watch")).length >= 3, 30_000);
	// only the killed watcher's exit (not a 127) asked for the kept snapshot
	expect(since().filter((l) => l.includes(" tower --outage ")).length).toBe(1);
	spawns.gone(false);
}, 180_000);

const kvNow = () => JSON.parse(readFileSync(join(tmp, "config/plugin-data/roundhouse/kv.json"), "utf8"));
// nxz4: the window's first sync is as it loads, not at the first 10 s timer. kv `agents`/`asked` are emptied and the
// plugin loaded again with an agent waiting: no ctl wait or draw comes between the load and the read.
test("the window writes the agents and asked lists to kv as soon as it loads, and Answer waiting agent is there", async () => {
	const pi = repo("pi"), bin = join(tmp, "nxz4-bin");
	owner(pi, 1);
	board(pi, {});
	setProjects(pi.dir);
	mkdirSync(bin, { recursive: true });
	writeFileSync(join(bin, "omp"), `#!/bin/sh\nprintf '\\033]9;4;4;0\\007'\nwhile :; do IFS= read -r line; done\n`, { mode: 0o755 }); // paused progress: waiting for input
	onEnd(() => { unlinkSync(pi.state("runs/p1.json")); Bun.spawnSync(["pkill", "-f", join(bin, "omp")]); setProjects(); });
	await restartTern();
	const pane = await shellIn(pi.dir);
	ctl("type", JSON.stringify(`PATH=${bin}:$PATH; omp`));
	ctl("key", "Enter");
	running(pi, { runId: "p1", id: "p1", title: "Pi one", tab: String(pane) });
	ctl("plugins", "run", "plugin.roundhouse.loops"); // its watcher's answer names the pane's session in kv `tower`
	await until("pi's agent waiting, named by the tower", () => (ctl("wait", "100"), kvNow().agents?.[pane] === "waiting_input" && kvNow().tower?.sessions?.[pane]), 20_000);
	setKv({ agents: {}, asked: {} });
	ctl("plugins", "fixtures"); // the plugin loads again, with its window up
	const kv = kvNow();
	expect({ agents: kv.agents, asked: Object.keys(kv.asked) }).toEqual({ agents: { [pane]: "waiting_input" }, asked: [String(pane)] });
	ctl("plugins", "run", "plugin.roundhouse.answer");
	await until("the answer pick", () => texts().includes("p1 (generator)"), 5_000);
	ctl("key", "Escape");
}, 90_000);
