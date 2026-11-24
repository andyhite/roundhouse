// The Tern plugin's host half following `roundhouse tower --watch` in a real Tern: what a real pane's exit and agent reports
// show in the block, and the error a real failed spawn draws. The host's decisions (poll cadence, failed and odd answers,
// restarts, retry, kv writes that raise, what a pane's exit sends the watcher) are in test/luau/cases-host.luau. Each test
// restarts serve at a time scale of its own. In a Tern of its own (test/tern-harness.js), beside the other plugin test files.
import { afterAll, beforeAll, expect } from "bun:test";
import { mkdirSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { slack } from "./loop-fixture.js";
import { board, button, cardOf, ctl, has, focusedNodes, owner, poll, repo, restartTern, running, setProjects, shellIn, shot, shots, shown, showView, start, stop, test, textsIn, tmp, until } from "./tern-harness.js";

beforeAll(start);
afterAll(stop);

// xi1's session runs a stand-in omp, exec'd in its tab's shell (so its exit ends the pane), which Tern lists as an
// agent from the progress it prints every 0.1 s (the state file's "1": working; Tern can miss a report sent as the
// command starts). At this scale the polls come a minute apart even while hot (the window's agent backstop five):
// the row changes only on what Tern reports. The agent waiting for input (the window's agent_state, then its
// `agents` action to the block) shows as needs you, and the pane's exit (the host's pane_exited: Tern reports no
// agent_finished for an agent typed into a shell) turns the row from working to running, each within 1 s: the
// contract, stretched by slack() alone.
test("a real agent's progress and its pane's exit reach the block's row within a second, without waiting for the poll", async () => {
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

// No earlier data: tower.json is a directory, so nothing is kept to draw stale (nor saved), and the only listed path
// is too long for an argument list, so the watcher fails to start with the error Tern's spawn raises.
test("a tower that can't start draws Tern's spawn error in code, with Retry, in an error-toned card", async () => {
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
		expect(shown()).toMatch(/roundhouse tower couldn't start: .*Argument list too long/);
		expect(button("Retry", "Can't read the loops")).not.toBe(null);
		expect(shown()).not.toContain("No projects yet");
		expect(ctl("tree", ".sf-skeleton").nodes.length).toBe(0);
		shot("tower-error");
	} finally {
		rmSync(towerFile, { recursive: true, force: true });
		setProjects();
	}
}, 120_000);
