// The Tern plugin driving real loops: Pause, Resume and Stop on a running loop, and Start's panel, Slots and the
// headless loop Start runs under the plugin. In a Tern of its own (test/tern-harness.js), beside the other plugin
// test files.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { pidAlive } from "../src/core.js";
import { cleanup, exited, fixture, slack, startLoop, waitFor } from "./loop-fixture.js";
import { dirname, join, resolve } from "node:path";
import {
	MAIN, addTyped, bar, block, board, button, cardOf, cardText, cardsIn, cellOf, click, ctl, daemonUp, ends, env, focusedNodes, gitEnv, has,
	headed, isButton, node, nodes, onEnd, owner, pickProject, polls, press, primaries, project, projectRow, region, reopenBlock, restartTern,
	run, running, setKv, setProjects, shellIn, shot, shots, shown, showView, start, stop, takenSoFar, test, texts, textsIn, tmp, until,
} from "./tern-harness.js";

beforeAll(start);
afterEach(ends);
afterAll(stop);

// Real loops (test/loop-fixture.js: the real bin/roundhouse with fake kata, tern and omp) in "aardvark" and
// "aardvark2", each with a shell in it. The block's controls, in the selected project's card's action row, drive them
// as `roundhouse --pause/--resume/--stop [--now]` would.
test("Pause and Resume hold and free a loop's admission; Stop asks in a confirm strip in the dock, then drains or exits it; a session row's right-click menu offers what can run there and does what s and p do", async () => {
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
		expect(A()).not.toContain("Stop now");
		// its buttons are in its card's action row, the card's only one
		expect(cardsIn(MAIN)).toBe(1);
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

		// Stop opens one strip in the dock (not the card): its question, what each choice does to the running
		// sessions, Cancel, Let them finish (on ↵) and Stop now; Cancel changes nothing
		const asks = (name) => bar().includes(`Stop ${name}'s loop?`);
		const strip = () => bar().join(" ");
		const enterOn = () => { const b = bar(), at = b.indexOf("⏎"); return at > 0 ? b[at - 1] : null; }; // the ⏎ keycap follows its button's label
		click(button("Stop"));
		await until("Stop's strip", () => asks("aardvark"), 5_000);
		expect(enterOn()).toBe("Let them finish");
		for (const t of ["g1 (evaluator)", "g2 (generator)", "finish first, then exits", "keep running without a loop", "Cancel", "Let them finish", "Stop now"]) expect(strip()).toContain(t);
		expect(A().join(" ")).not.toContain("loop?");
		shot("stop-asks");
		click(button("Cancel"));
		await until("the strip gone", () => !asks("aardvark"), 5_000);
		await polls(2);
		expect(A()).not.toContain("draining");
		expect(loop.p.exitCode).toBeNull();
		expect(existsSync(lf.f("omp-g2.started"))).toBe(true);

		// A right-click on a session row (not selected) offers the actions its keys can run there, then Copy row;
		// a choice selects the row and does what its key does. g2 has no evidence folder: Open evidence is left out.
		await showView("Sessions");
		const items = () => nodes().filter((n) => n.role === "menuitem").map((n) => n.text);
		// by its title: the one column a selected row's card leaves room for
		const titled = (title) => node((n) => /\bsf-tbl-t\b/.test(n.class ?? "") && n.text === title);
		const rightClick = async (title) => {
			await until(`${title}'s row`, () => titled(title), 5_000);
			const n = titled(title);
			ctl("click", String(n.rect[0] + n.rect[2] / 2), String(n.rect[1] + n.rect[3] / 2), "right");
			await until(`${title}'s menu`, () => items().includes("Copy row"), 5_000);
			return items();
		};
		const choose = async (label) => {
			click(nodes().find((n) => n.role === "menuitem" && n.text === label));
			await until("the menu closed", () => items().length === 0, 5_000);
		};
		expect(await rightClick("Issue two")).toEqual(["Show tab", "Open issue", "Pause loop", "Stop loop", "Copy row"]);
		shot("row-menu");
		await choose("Stop loop"); // as s: Stop's strip with Let them finish on ↵
		await until("Stop's strip from the menu", () => asks("aardvark"), 5_000);
		expect(enterOn()).toBe("Let them finish");
		ctl("key", "Escape");
		await until("the strip gone", () => !asks("aardvark"), 5_000);
		await rightClick("Issue two");
		await choose("Pause loop"); // as p
		await until("paused from the menu", () => existsSync(join(lf.repo, ".git/roundhouse/paused")), 5_000);
		await polls(2); // one started after the pause: the menu is drawn from what the last poll saw
		expect(await rightClick("Issue two")).toContain("Resume loop");
		await choose("Resume loop");
		await until("resumed from the menu", () => !existsSync(join(lf.repo, ".git/roundhouse/paused")), 5_000);
		await showView("Projects");
		await until("aardvark running again", () => !A().includes("paused") && A().includes("Pause"), 5_000);

		// s on a selected session row opens it with Let them finish on ↵: the section says draining until the
		// loop exits, then shows the project as stopped
		await showView("Sessions");
		click(titled("Issue two")); // selected already (the menu's choices select it): its card leaves only the title
		ctl("type", '"s"');
		await until("Stop's strip again", () => asks("aardvark"), 5_000);
		expect(enterOn()).toBe("Let them finish");
		shot("stop-asks-s");
		ctl("key", "Enter");
		await showView("Projects");
		await until("aardvark draining", () => A().includes("draining"), 5_000);
		expect(asks("aardvark")).toBe(false);
		shot("draining");

		// while it drains, Stop's strip offers only Stop now; s opens nothing, ⇧S does; Esc cancels
		click(button("Stop"));
		await until("the draining strip", () => asks("aardvark"), 5_000);
		expect(enterOn()).toBe("Stop now");
		expect(strip()).not.toContain("Let them finish");
		shot("draining-asks");
		ctl("key", "Escape");
		await until("the strip gone", () => !asks("aardvark"), 5_000);
		await showView("Sessions");
		click(titled("Issue two"));
		ctl("type", '"s"');
		await takenSoFar();
		expect(asks("aardvark")).toBe(false);
		ctl("type", '"S"');
		await until("⇧S's draining strip", () => asks("aardvark"), 5_000);
		expect(strip()).not.toContain("Let them finish");
		ctl("key", "Escape");
		await until("the strip gone", () => !asks("aardvark"), 5_000);
		await showView("Projects");
		await lf.rounds("pause", 3); // the loop's own rounds go on: still draining
		expect(loop.p.exitCode).toBeNull(); // its sessions finish first
		expect(A()).toContain("draining");
		lf.release("g1");
		lf.release("g2");
		expect(await exited(lf, loop, "the drained loop to exit")).toBe(0);
		await until("aardvark shown as stopped", () => !A().includes("draining") && A().includes("stopped"), 5_000);
		expect(A()).not.toContain("Stop");
		shot("stopped");

		// ⇧S opens the strip with Stop now on ↵, saying the sessions keep running without a loop; Esc
		// cancels; Stop now's button exits the loop within 5 s and its session shows as running with no loop
		// until a loop starts again
		const loop2 = startLoop(lf2);
		await waitFor(lf2, "aardvark2's g1 to start", () => existsSync(lf2.f("omp-g1.started")));
		await shellIn(lf2.repo);
		ctl("plugins", "run", "plugin.roundhouse.loops");
		await showView("Projects");
		await until("aardvark2's controls", () => B().includes("Stop"), 10_000);
		await showView("Sessions", "aardvark2");
		click(row("g1"));
		ctl("type", '"S"');
		await until("⇧S's strip", () => asks("aardvark2"), 5_000);
		expect(enterOn()).toBe("Stop now");
		for (const t of ["g1 (generator)", "keeps running without a loop until a loop is started again", "Let them finish"]) expect(strip()).toContain(t);
		shot("stop-now-asks");
		ctl("key", "Escape");
		await until("the strip gone", () => !asks("aardvark2"), 5_000);
		ctl("type", '"S"');
		await until("⇧S's strip again", () => asks("aardvark2"), 5_000);
		began = Date.now();
		click(button("Stop now"));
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

// xi has three ready issues, one needing you and one blocked: the preview names what each slot count launches.
// Three quick + clicks start one dry run (its `kata ready --limit 0`, which nothing else here asks fake kata), for
// the last click's count.
test("Start's panel shows what the loop would launch with the chosen slots and why the rest is skipped, and follows the slot count; quick stepper clicks start one dry run, for the last click's count", async () => {
	loopTools();
	const issue = (id, more = {}) => ({ short_id: id, title: `Xi ${id}`, status: "open", labels: [], owner: null, priority: 1, created_at: `2026-01-0${id.slice(1)}T00:00:00Z`, metadata: { "intake.done": "done" }, comments: [], ...more });
	const xi = project("xi", {}, { x1: issue("x1"), x2: issue("x2"), x3: issue("x3"), x4: issue("x4", { labels: ["needs-human"] }), x5: issue("x5", { blocked: true }) });
	await restartTern();
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await until("the block", () => button("Add project"), 10_000);
	await addTyped(xi.dir);
	await until("xi listed with Start", () => button("Start", "xi"), 10_000);
	// a stopped project is one row; selected, its card's Start is the screen's only primary button
	expect(region(/\bsf-main\b/, true).filter((n) => n.role === "row" && has(n.children, (c) => c.role === "cell" && has(c, (t) => t.text === "xi"))).length).toBe(1);
	expect(textsIn(projectRow("xi")).map((t) => t.trim()).filter(Boolean)).toEqual(["xi", "stopped", "0"]);
	expect(primaries()).toEqual(["Start"]);
	shot("stopped-selected");
	press("Start", "xi");
	await until("xi's preview at the default 8 slots", () => cardText("xi").includes("With 8 slots it would launch now:"), 15_000);
	let t = cardText("xi");
	for (const s of ["x1", "Xi x1", "x2", "x3", "Skipped:", "x4", "needs-human: waiting on you", "x5"]) expect(t).toContain(s);
	expect(t).not.toContain("Not checked");
	expect(primaries()).toEqual([expect.stringContaining("Start loop")]);
	shot("start-preview-8");
	await startPanel("xi", 2);
	t = cardText("xi");
	expect(t).toContain("With 2 slots it would launch now:");
	expect(t).toContain("no free slot (2 slots, 0 in use)"); // x3
	expect(t.indexOf("x3")).toBeGreaterThan(t.indexOf("Skipped:"));
	shot("start-preview-2");
	await startPanel("xi", 3);
	expect(cardText("xi")).not.toContain("no free slot");
	expect(existsSync(xi.state("loop.lock"))).toBe(false); // a preview starts nothing
	const kataLog = join(xi.dir, "fake-kata.log");
	const dryRuns = () => (existsSync(kataLog) ? readFileSync(kataLog, "utf8").split("\n").filter((l) => l === "ready --limit 0").length : 0);
	const ran = dryRuns();
	for (let i = 0; i < 3; i++) step("xi", "inc");
	await until("xi's preview at 6 slots", () => settled("xi", 6), 30_000);
	await Bun.sleep(1_000); // a dry run any earlier click started would have asked kata by now
	expect(dryRuns() - ran).toBe(1);
	shot("start-preview-quick-6");
	// the stepper never goes below one slot
	await startPanel("xi", 1);
	step("xi", "dec");
	await takenSoFar(true);
	expect(settled("xi", 1)).toBe(true);
	shot("start-preview-1");
	press("Cancel", "xi");
	await until("the panel closed", () => !/With \d+ slots/.test(cardText("xi")), 5_000);
}, 120_000);

// 1p2x: slotted's loop (a shell standing in for it) runs o1 at 2 slots with o2..o5 ready and h1 waiting on you. The
// test plays the loop's part where the block's commands ask it to act: it takes the slot count --slots writes, and the
// pause --pause writes, into its lock and board.
test("a running loop's card has a Slots field that Apply sends once, and a read-only preview at the loop's own slots, refreshed after a slot change, Pause and Resume; a refresh keeps the selection and a half-typed reply", async () => {
	loopTools();
	const om = (id, more = {}) => ({ short_id: id, title: `Slotted ${id}`, status: "open", labels: [], owner: null, priority: 1, created_at: `2026-01-0${id.slice(1)}T00:00:00Z`, metadata: { "intake.done": "done" }, comments: [], ...more });
	const slotted = project("slotted", {}, {
		o1: om("o1", { owner: "generator", labels: ["generating"], metadata: { "intake.done": "done", "work.run": "r1" } }),
		o2: om("o2"), o3: om("o3"), o4: om("o4"), o5: om("o5"),
		h1: om("h1", { labels: ["needs-human"], comments: [{ author: "evaluator", body: "Which name?", created_at: new Date().toISOString() }] }),
	});
	const fakeLoop = Bun.spawn(["sh", "-c", `while [ -d "$0" ]; do sleep 0.1; done`, slotted.dir]); // ends with its repo
	const lock = (slots) => slotted.put("loop.lock/owner.json", { pid: fakeLoop.pid, protocol: 2, token: "t", slots, run: 1 });
	const kataLog = join(slotted.dir, "fake-kata.log"), writes = () => (existsSync(kataLog) ? readFileSync(kataLog, "utf8").split("\n").filter((l) => /^(claim|assign|unassign|label|meta|comment|edit|close|create)\b/.test(l)) : []);
	const kvFile = join(tmp, "config/plugin-data/roundhouse/kv.json");
	const listedBefore = (() => { try { return JSON.parse(readFileSync(kvFile, "utf8")).projects ?? []; } catch { return []; } })();
	try {
		lock(2);
		board(slotted, { paused: false });
		running(slotted, { runId: "r1", id: "o1", title: "Slotted o1" });
		await restartTern();
		setProjects(slotted.dir);
		ctl("plugins", "run", "plugin.roundhouse.loops");
		await showView("Projects");
		const preview = (n, inUse = 1) => `With ${n} slots, ${inUse} in use it would launch`;
		await until("slotted's preview at 2 slots", () => cardText("slotted").includes(`${preview(2)} now:`) && !/Updating…|Working out/.test(cardText("slotted")), 30_000).catch((e) => { throw new Error(`${e.message}; slotted's card:\n${cardText("slotted")}\n--- shown:\n${shown()}`); });
		let t = cardText("slotted");
		expect(t.split("no free slot (2 slots, 1 in use)").length - 1).toBe(3); // o3, o4, o5
		expect(t.indexOf("o2")).toBeLessThan(t.indexOf("Skipped:"));
		expect(t).not.toContain("Not checked");
		expect(t).toContain("owned by generator (generating)"); // o1, the running one
		shot("live-preview");

		// the Slots stepper only changes the field: stepping 2 → 5 sends no --slots. Apply sends one `roundhouse --slots 5`, and
		// is disabled while the field matches the loop's count. Revert and Esc put the field back. Once the loop runs 5, the
		// preview follows and the entry keeps it.
		const field = `.sf-input[data-id$="live-slots ${slotted.dir}"]`;
		const slotsOf = () => Number(ctl("tree", field).nodes[0]?.text?.match(/\d+/)?.[0]);
		const stepLive = (act) => click(ctl("tree", `${field} .sf-in-stepb[data-act="${act}"]`).nodes[0]);
		const applyDisabled = () => { let b = null; has(cardOf("slotted"), (n) => n.tag === "button" && has(n, isButton("Apply")) && (b = n)); return /\bdisabled\b/.test(b?.class ?? ""); };
		const sent = () => existsSync(slotted.state("slots"));
		expect(slotsOf()).toBe(2);
		expect(applyDisabled()).toBe(true);
		expect(button("Revert", "slotted")).toBe(null);
		stepLive("inc");
		await until("the field at 3", () => slotsOf() === 3, 5_000);
		expect(applyDisabled()).toBe(false);
		expect(button("Revert", "slotted")).not.toBe(null);
		stepLive("dec");
		await until("the field back at 2", () => slotsOf() === 2 && applyDisabled() && button("Revert", "slotted") === null, 5_000);
		stepLive("inc"); stepLive("inc"); stepLive("inc");
		await until("the field at 5", () => slotsOf() === 5, 5_000);
		shot("live-slots-draft-5");
		await polls(2);
		expect(sent()).toBe(false);
		expect(cardText("slotted")).toContain(`${preview(2)} now:`); // the preview is still the loop's own
		click(button("Revert", "slotted"));
		await until("Revert", () => slotsOf() === 2 && applyDisabled(), 5_000);
		stepLive("inc");
		await until("the field at 3 again", () => slotsOf() === 3, 5_000);
		ctl("key", "Escape");
		await until("Esc", () => slotsOf() === 2 && applyDisabled(), 5_000);
		stepLive("inc"); stepLive("inc"); stepLive("inc");
		await until("the field at 5 again", () => slotsOf() === 5, 5_000);
		press("Apply", "slotted");
		await until("roundhouse --slots 5", () => { try { return JSON.parse(readFileSync(slotted.state("slots"), "utf8")).slots === 5; } catch { return false; } }, 10_000);
		unlinkSync(slotted.state("slots"));
		await polls(2);
		expect(sent()).toBe(false); // one send
		lock(5);
		await until("the preview at 5 slots", () => cardText("slotted").includes(`${preview(5)} now:`) && !/Updating…/.test(cardText("slotted")), 15_000);
		expect(slotsOf()).toBe(5);
		expect(applyDisabled()).toBe(true);
		await until("the entry keeps 5 slots", () => JSON.parse(readFileSync(join(tmp, "config/plugin-data/roundhouse/kv.json"), "utf8")).projects.find((p) => p.path === slotted.dir)?.slots === 5, 5_000);
		shot("live-slots-5");
		lock(3);
		await until("the preview at 3 slots", () => cardText("slotted").includes(`${preview(3)} now:`) && slotsOf() === 3, 15_000);
		expect(cardText("slotted").split("no free slot (3 slots, 1 in use)").length - 1).toBe(2); // o4 and o5 wait

		// Pause: nothing would launch; Resume: the launches are back
		press("Pause", "slotted");
		await until("roundhouse --pause", () => existsSync(slotted.state("paused")), 10_000);
		board(slotted, { paused: true });
		await until("the paused preview", () => cardText("slotted").includes("The loop is paused: it launches nothing until it's resumed.") && cardText("slotted").includes(`${preview(3)} nothing now.`), 15_000);
		shot("live-paused");
		press("Resume", "slotted");
		await until("roundhouse --resume", () => !existsSync(slotted.state("paused")), 10_000);
		board(slotted, { paused: false });
		await until("the resumed preview", () => cardText("slotted").includes(`${preview(3)} now:`) && !cardText("slotted").includes("The loop is paused"), 15_000);

		// a refresh while slotted's row is selected keeps it selected
		const selected = () => focusedNodes().some((n) => n.role === "row" && n["aria-selected"] === "true" && has(n.children, (c) => c.role === "cell" && has(c, (x) => x.text === "slotted")));
		await until("slotted's row selected", () => selected() || pickProject("slotted"), 5_000);
		lock(2);
		await until("the preview back at 2 slots", () => headed("slotted") && textsIn(headed("slotted")).join("\n").includes(`${preview(2)} now:`), 15_000);
		expect(selected()).toBe(true);

		// a refresh while a reply is half typed in Needs you keeps the selected row and the draft
		await showView("Needs you");
		const draft = () => { const n = node((x) => /\bsf-ed-text\b/.test(x.class ?? "")); return n ? n.text ?? "" : null; };
		await until("h1's row", () => cellOf("h1"), 10_000);
		click(cellOf("h1"));
		await until("h1's reply field", () => draft() === "", 10_000);
		ctl("type", JSON.stringify("Half a rep"));
		await until("the typed draft", () => draft() === "Half a rep", 5_000);
		lock(4);
		await polls(3); // the preview reruns behind this view
		expect(draft()).toBe("Half a rep");
		expect(shown()).toContain("Slotted h1"); // h1 still selected: its card shows
		shot("live-refresh-keeps-reply");
		await showView("Projects");
		await until("slotted's preview at 4 slots", () => cardText("slotted").includes(`${preview(4)} now:`), 5_000);
		await showView("Needs you");
		await until("h1's draft kept", () => draft() === "Half a rep", 5_000);
		expect(writes()).toEqual([]); // no preview claimed, labelled or wrote anything in kata
		expect(existsSync(slotted.state("runs/r1.json")) && readdirSync(slotted.state("runs"))).toEqual(["r1.json"]);
	} finally {
		fakeLoop.kill();
		setKv({ projects: listedBefore }); // the tests after list their own projects beside the earlier ones, not slotted
	}
}, 180_000);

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
	press("Start", "nu"); // offers the slots nu last started with
	await until("nu's panel at 2 slots", () => slotsShown("nu") === "2", 15_000);
	press("Cancel", "nu");
	await until("nu's panel closed", () => !/With \d+ slots/.test(cardText("nu")), 5_000);
	// nu's loop was stopped from the block: Remove drops its card, listed or not, and later polls don't bring it back
	press("Remove", "nu");
	await until("nu's card gone", () => cardOf("nu") === null, 10_000);
	await polls(2);
	expect(cardOf("nu")).toBe(null);
}, 120_000);

// omi's loop, started from the block, is removed while Stop's strip asks about it, then killed: the strip goes with
// the card, and nothing of omi is left for the supervisor to restart (its kv entry and the host half's own state for it
// are gone), though a killed loop it keeps running is started again within a second or so (nu's test).
test("removing a project clears its supervisor and per-block state: Stop's strip goes, and its loop, killed, isn't started again", async () => {
	loopTools();
	const omi = project("omi");
	await reopenBlock();
	await addTyped(omi.dir);
	await until("omi listed with Start", () => button("Start", "omi"), 10_000);
	const asks = () => bar().includes("Stop omi's loop?");
	try {
		await startPanel("omi", 1);
		press("Start loop", "omi");
		await until("omi running at 0/1 busy", () => cardText("omi").includes("0/1 busy"), 15_000);
		const first = ownerOf(omi);
		press("Stop", "omi");
		await until("Stop's strip", asks, 5_000);
		press("Remove", "omi");
		await until("omi gone, the strip with it", () => cardOf("omi") === null && !asks(), 10_000);
		expect(keptRunning(omi.dir)).toBe(false);
		process.kill(first.pid, "SIGKILL");
		await until("its loop gone", () => !pidAlive(first.pid), 5_000);
		await Bun.sleep(5_000); // several supervise rounds, past any restart's delay
		await polls(1);
		const now = ownerOf(omi);
		expect(now === null || !pidAlive(now.pid)).toBe(true);
		expect([asks(), cardOf("omi")]).toEqual([false, null]);
		shot("removed-not-restarted");
	} finally {
		stopLoop(omi.dir);
	}
}, 120_000);

// pi's .roundhouse.json names a model the probe refuses; once that's fixed, Retry starts it.
test("a loop that exits at startup shows its error, a toast and Retry on the failed project and isn't started again; Retry starts it", async () => {
	loopTools();
	const pi = project("pi", { model: "bad/nope" });
	await reopenBlock();
	await addTyped(pi.dir);
	await until("pi listed with Start", () => button("Start", "pi"), 10_000);
	await startPanel("pi", 3);
	press("Start loop", "pi");
	const toast = () => texts(/\btoast\b/).join(" | ");
	await until("pi's startup error", () => cardText("pi").includes("The loop exited at startup: Model bad/nope (generator, evaluator) failed its startup probe"), 15_000);
	await until("its toast", () => toast().includes("pi: the loop failed to start"), 5_000);
	expect(cardText("pi").split("\n")).toContain("failed");
	expect(cardText("pi")).toContain("Start failed");
	expect([button("Retry", "pi") !== null, button("Start", "pi")]).toEqual([true, null]);
	const at = JSON.parse(readFileSync(pi.state("start-error.json"), "utf8")).at;
	await until("pi no longer kept running", () => !keptRunning(pi.dir), 5_000);
	await polls(2);
	expect(JSON.parse(readFileSync(pi.state("start-error.json"), "utf8")).at).toBe(at);
	expect(cardText("pi").split("\n")).toContain("failed");
	shot("start-failed");
	writeFileSync(join(pi.dir, ".roundhouse.json"), JSON.stringify({ check: "true" }));
	for (const args of [["add", ".roundhouse.json"], ["commit", "-qm", "fix the model"]]) expect(Bun.spawnSync(["git", ...args], { cwd: pi.dir, env: gitEnv }).exitCode).toBe(0);
	try {
		press("Retry", "pi");
		await until("pi running at 0/3 busy after Retry", () => cardText("pi").includes("0/3 busy"), 15_000);
		expect(keptRunning(pi.dir)).toBe(true);
		expect(cardText("pi")).not.toContain("The loop exited at startup");
		shot("start-retried");
	} finally {
		stopLoop(pi.dir);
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

// roundhouse#jvww: cs's loop process is launched but held before it takes its lock (a bun first on the host's PATH that
// waits for a file before `run --session`): its card says starting and offers no Cancel start, since the block can't
// cancel a launched loop, only Stop it once it's up.
test("Cancel start isn't offered once the block has launched the loop's process", async () => {
	loopTools();
	const cs = project("cs");
	const wrapper = join(env.HOME, ".bun/bin/bun"), held = join(tmp, "run-held"), go = join(tmp, "run-go");
	writeFileSync(wrapper, `#!/bin/sh\ncase " $* " in *" run --session "*) touch "${held}"; while [ ! -e "${go}" ]; do sleep 0.05; done;; esac\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 });
	try {
		setProjects(cs.dir);
		ctl("plugins", "fixtures"); // its PATH now has the folders loopTools made
		await reopenBlock();
		await showView("Projects");
		await until("cs with Start", () => button("Start", "cs"), 10_000);
		await startPanel("cs", 1);
		press("Start loop", "cs");
		await until("the loop's process launched and held", () => existsSync(held), 10_000);
		await polls(2);
		expect(cardText("cs").split("\n")).toContain("starting");
		expect(button("Cancel start", "cs")).toBe(null);
		shot("launched-no-cancel-start");
		writeFileSync(go, "");
		await until("cs running, with Stop", () => statusOf(cs.dir).running === true && button("Stop", "cs"), 15_000);
		expect(button("Cancel start", "cs")).toBe(null);
	} finally {
		writeFileSync(go, "");
		rmSync(wrapper, { force: true });
		stopLoop(cs.dir);
	}
	await until("cs no longer kept running", () => !keptRunning(cs.dir), 10_000);
}, 120_000);

// rmpanel's loop isn't running; its card's Start panel is open when Remove drops it. Listed again, its card shows no panel.
test("Remove with a project's Start panel open drops the panel with it: listed again, its card offers Start and no panel", async () => {
	loopTools();
	const rp = project("rmpanel");
	setProjects(rp.dir);
	ctl("plugins", "fixtures"); // its PATH has the folders loopTools made
	await reopenBlock();
	await showView("Projects");
	await until("rmpanel with Start", () => button("Start", "rmpanel"), 10_000);
	press("Start", "rmpanel");
	await until("its Start panel", () => /With \d+ slots/.test(cardText("rmpanel")), 15_000);
	press("Remove", "rmpanel");
	await until("rmpanel gone", () => !shown().includes("rmpanel"), 10_000);
	setProjects(rp.dir);
	await showView("Projects");
	await until("rmpanel listed again, with Start", () => button("Start", "rmpanel"), 10_000);
	expect([button("Start loop", "rmpanel"), /With \d+ slots/.test(cardText("rmpanel"))]).toEqual([null, false]);
	expect(primaries()).toEqual(["Start"]);
	ctl("close");
	setProjects();
}, 60_000);

// startfail's Start panel opens on a working preview; then its kata can't be reached (test/fake-kata.js's fail-kata),
// and then its .roundhouse.json isn't JSON: each step of the slot count reruns the dry run, which says why it can't tell.
test("Start's panel says why it can't tell what the loop would launch: kata unreachable, or a .roundhouse.json that isn't valid", async () => {
	loopTools();
	const sf = project("startfail");
	setProjects(sf.dir);
	ctl("plugins", "fixtures"); // its PATH has the folders loopTools made
	await reopenBlock();
	await showView("Projects");
	await until("startfail with Start", () => button("Start", "startfail"), 10_000);
	press("Start", "startfail");
	await until("its preview at 8 slots", () => cardText("startfail").includes("With 8 slots it would launch nothing now."), 15_000);
	const cant = (why) => () => { const t = cardText("startfail"); return t.includes("Can't tell what it would launch:") && t.includes(why); };
	writeFileSync(join(sf.dir, "fail-kata"), "");
	step("startfail", "inc");
	await until("kata's error", cant("can't reach the kata daemon"), 15_000);
	expect(button("Start loop", "startfail")).not.toBe(null);
	shot("start-kata-unreachable");
	rmSync(join(sf.dir, "fail-kata"));
	writeFileSync(join(sf.dir, ".roundhouse.json"), "{ bad");
	step("startfail", "dec");
	await until("the config's error", cant(".roundhouse.json isn't valid JSON"), 15_000);
	expect(cardText("startfail")).not.toContain("can't reach the kata daemon");
	shot("start-config-invalid");
	press("Cancel", "startfail");
	ctl("close");
	setProjects();
}, 60_000);

// slotfail's loop (a shell standing in for it) runs 2 slots from a lock with no run id, which `roundhouse --slots`
// refuses: Apply shows that error in the card, and the field keeps its count with Apply enabled, to fix and try again.
test("a Slots Apply that fails shows roundhouse's error in the card and keeps the field's count for a retry", async () => {
	loopTools();
	const sl = project("slotfail");
	const fakeLoop = Bun.spawn(["sh", "-c", `while [ -d "$0" ]; do sleep 0.1; done`, sl.dir]); // ends with its repo
	onEnd(() => fakeLoop.kill());
	sl.put("loop.lock/owner.json", { pid: fakeLoop.pid, protocol: 2, token: "t", slots: 2 }); // no run: it predates --slots
	board(sl, {});
	setProjects(sl.dir);
	ctl("plugins", "fixtures"); // its PATH has the folders loopTools made
	await reopenBlock();
	await showView("Projects");
	const field = `.sf-input[data-id$="live-slots ${sl.dir}"]`;
	const slots = () => Number(ctl("tree", field).nodes[0]?.text?.match(/\d+/)?.[0]);
	const applyDisabled = () => { let b = null; has(cardOf("slotfail"), (n) => n.tag === "button" && has(n, isButton("Apply")) && (b = n)); return /\bdisabled\b/.test(b?.class ?? ""); };
	await until("slotfail's Slots field at 2", () => cardOf("slotfail") && slots() === 2, 15_000);
	click(ctl("tree", `${field} .sf-in-stepb[data-act="inc"]`).nodes[0]);
	await until("the field at 3", () => slots() === 3 && !applyDisabled(), 5_000);
	press("Apply", "slotfail");
	await until("--slots's error in the card", () => cardText("slotfail").includes(`Loop ${fakeLoop.pid} predates --slots; Stop and Start it to use it.`), 15_000);
	expect([slots(), applyDisabled(), existsSync(sl.state("slots"))]).toEqual([3, false, false]);
	shot("slots-apply-failed");
	ctl("close");
	setProjects();
}, 60_000);
