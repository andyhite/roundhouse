// wny7: Start all and Restart on real loops the block runs headless under the plugin (as tern-plugin-loops.test.js's
// Start). What each button runs, the update notice, Restart all's and Stop all's failures and the palette commands are
// test/luau/cases-loops.luau's, on the fake SDK. That the next loop adopts a running session's tab is test/cli.test.js's
// (Restart's supervise steps on real processes): a loop the plugin starts here runs the real tern, where the fixture's fake
// session tabs don't exist. In a Tern of its own (test/tern-harness.js), beside the other plugin test files.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pidAlive } from "../src/core.js";
import { button, cardText, ctl, daemonUp, ends, env, gitEnv, press, project, restartTern, setKv, shot, showView, start, stop, test, tmp, until } from "./tern-harness.js";

beforeAll(start);
afterEach(ends);
afterAll(stop);

// The plugin's processes find fake omp (its model probe answers) and caffeinate in $HOME/.local/bin, bun where mise keeps
// it: read as the plugin loads, so Tern restarts after this.
const loopTools = () => {
	const bin = join(env.HOME, ".local/bin"), mise = join(env.HOME, ".local/share/mise/installs/bun/1.0.0/bin");
	if (existsSync(bin)) return;
	mkdirSync(bin, { recursive: true });
	const put = (name, text) => writeFileSync(join(bin, name), text, { mode: 0o755 });
	put("omp", "#!/bin/sh\necho OK\n");
	put("caffeinate", "#!/bin/sh\nexit 0\n");
	mkdirSync(mise, { recursive: true });
	symlinkSync(process.execPath, join(mise, "bun"));
};
const roundhouse = (dir, ...args) => Bun.spawnSync([process.execPath, resolve(import.meta.dir, "../bin/roundhouse"), ...args], { cwd: dir, env: gitEnv });
const running = (r) => { try { return JSON.parse(roundhouse(r.dir, "status", "--json").stdout.toString()).running === true; } catch { return false; } };
const ownerOf = (r) => { try { return JSON.parse(readFileSync(r.state("loop.lock/owner.json"), "utf8")); } catch { return null; } };
const pidOf = (r) => { const o = ownerOf(r); return o && pidAlive(o.pid) ? o.pid : null; };
const keptRunning = (r) => { try { return JSON.parse(readFileSync(join(tmp, "config/plugin-data/roundhouse/kv.json"), "utf8")).projects.some((p) => p.path === r.dir && p.run === true); } catch { return false; } };

test("Start all starts a real loop for each stopped project at its kept slots, in a session named after it; Restart on one project restarts its real loop under a new pid with the same slots and session, the others untouched", async () => {
	loopTools();
	await restartTern();
	await daemonUp();
	const rho = project("rho"), sigma = project("sigma"), tau = project("tau");
	const all = [rho, sigma, tau];
	// each project's kept slot count, which Start all starts it with
	setKv({ projects: [{ path: rho.dir, slots: 2 }, { path: sigma.dir, slots: 3 }, { path: tau.dir, slots: 1 }] });
	try {
		ctl("plugins", "run", "plugin.roundhouse.loops");
		await until("the block", () => button("Add project"), 10_000);
		await showView("Projects");

		// Start all: every stopped project's loop starts, at its kept slots, in a session named after it
		await until("Start all", () => button("Start all") && button("Restart all"), 10_000);
		press("Start all");
		await until("every loop running", () => all.every(running), 20_000);
		expect(all.map((r) => ownerOf(r)).map((o) => [o.slots, o.session])).toEqual([[2, "rho"], [3, "sigma"], [1, "tau"]]);
		await until("each card running", () => cardText("rho").includes("0/2 busy") && cardText("tau").includes("0/1 busy"), 10_000);
		shot("started-all");

		// Restart on one project: a new pid, the same slots and session, the others untouched
		const before = Object.fromEntries(all.map((r) => [r.dir, pidOf(r)]));
		press("Restart", "rho");
		await until("rho running again under a new pid", () => pidOf(rho) && pidOf(rho) !== before[rho.dir], 20_000);
		expect([ownerOf(rho).slots, ownerOf(rho).session, keptRunning(rho)]).toEqual([2, "rho", true]);
		expect([pidOf(sigma), pidOf(tau)]).toEqual([before[sigma.dir], before[tau.dir]]);
		await until("rho's card running again", () => cardText("rho").includes("0/2 busy"), 10_000);
	} finally {
		setKv({ projects: [] }); // nothing left for the supervisor to start again
		for (const r of all) roundhouse(r.dir, "--stop", "--now");
	}
}, 120_000);
