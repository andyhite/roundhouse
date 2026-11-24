// The Tern plugin's host and window halves as a real Tern loads them (roundhouse#1eaf): the window's agents in kv as it loads,
// with a real agent waiting. What the host decides (a merged toast, one preview per loop and key, the agents action asking
// the watcher only for a change, processes killed at their timeout named so, a missing bun starting no --outage) is in
// test/luau/cases-host.luau. In a Tern of its own (test/tern-harness.js), beside the other plugin test files.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { board, ctl, ends, onEnd, owner, repo, restartTern, running, setKv, setProjects, shellIn, start, stop, test, tmp, until } from "./tern-harness.js";

beforeAll(start);
afterEach(ends);
afterAll(stop);

const kvNow = () => JSON.parse(readFileSync(join(tmp, "config/plugin-data/roundhouse/kv.json"), "utf8"));
// nxz4: the window's first sync is as it loads, not at the first 10 s timer. kv `agents`/`asked` are emptied and the
// plugin loaded again with an agent waiting: no ctl wait or draw comes between the load and the read.
test("a window that loads with a real agent waiting writes kv agents and asked at once", async () => {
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
}, 90_000);
