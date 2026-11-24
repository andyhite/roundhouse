// wny7: Restart on one project's loop, the head's Start all, Stop all and Restart all, the update notice and the
// palette commands, on real loops the block runs headless under the plugin (as tern-plugin-loops.test.js's Start).
// That the next loop adopts a running session's tab is test/cli.test.js's (Restart's supervise steps on real
// processes): a loop the plugin starts here runs the real tern, where the fixture's fake session tabs don't exist.
// In a Tern of its own (test/tern-harness.js), beside the other plugin test files.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pidAlive } from "../src/core.js";
import { bar, board, button, cardText, ctl, daemonUp, ends, env, gitEnv, polls, press, project, restartTern, setKv, shot, showView, start, stop, test, texts, MAIN, tmp, until } from "./tern-harness.js";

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
const head = () => texts(MAIN).join("\n");

test("Restart restarts one loop with its slots and session; Start all, Stop all and Restart all act on every listed project they apply to, naming a failed one; the update notice restarts only the loops on older code; the palette runs them", async () => {
	loopTools();
	await restartTern();
	await daemonUp();
	const rho = project("rho"), sigma = project("sigma"), tau = project("tau"), phi = project("phi");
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

		// The update notice: only while a loop runs other code than this install, counting those, and its Restart
		// restarts only them
		expect(head()).not.toContain("Update ready");
		const o = ownerOf(sigma);
		writeFileSync(sigma.state("loop.lock/owner.json"), JSON.stringify({ ...o, hash: "older" }));
		await until("the update notice", () => head().includes("Update ready: restart 1 loop"), 10_000);
		shot("update-ready");
		const mid = Object.fromEntries(all.map((r) => [r.dir, pidOf(r)]));
		press("Restart", "Update ready: restart 1 loop");
		await until("sigma restarted", () => pidOf(sigma) && pidOf(sigma) !== mid[sigma.dir], 20_000);
		expect([ownerOf(sigma).slots, ownerOf(sigma).session]).toEqual([3, "sigma"]);
		expect([pidOf(rho), pidOf(tau)]).toEqual([mid[rho.dir], mid[tau.dir]]);
		await until("the notice gone", () => !head().includes("Update ready"), 10_000);

		// tau stopped; phi listed with a lock whose loop can't be signalled (pid 1): Restart all restarts rho and
		// sigma, leaves tau stopped, and names phi with its error
		press("Stop", "tau");
		await until("Stop's strip", () => button("Stop now", "Stop tau's loop?"), 5_000);
		press("Stop now", "Stop tau's loop?");
		await until("tau stopped", () => !running(tau) && !keptRunning(tau), 15_000);
		phi.put("loop.lock/owner.json", { pid: 1, protocol: 2, token: "t", slots: 1, session: "phi" });
		board(phi, {});
		setKv({ projects: [{ path: rho.dir, slots: 2 }, { path: sigma.dir, slots: 3 }, { path: tau.dir, slots: 1 }, { path: phi.dir }] });
		await until("phi shown running", () => cardText("phi").includes("Restart"), 10_000);
		const pre = Object.fromEntries(all.map((r) => [r.dir, pidOf(r)]));
		press("Restart all");
		await until("Restart all's failure, naming phi", () => /Restart all: 1 project failed\nDismiss\nphi:\nCouldn't signal loop 1: /.test(head()), 15_000, { why: () => `\n${head()}` });
		await until("rho and sigma restarted", () => [rho, sigma].every((r) => pidOf(r) && pidOf(r) !== pre[r.dir]), 20_000);
		await polls(3);
		expect([running(tau), keptRunning(tau), pidOf(tau)]).toEqual([false, false, null]);
		shot("restart-all-failed");
		press("Dismiss");
		await until("the failure dismissed", () => !head().includes("project failed"), 5_000);
		rmSync(phi.state("loop.lock"), { recursive: true, force: true });
		await until("phi shown stopped", () => cardText("phi").split("\n").includes("stopped"), 10_000);

		// The palette: Start all starts the stopped ones (tau, phi); Restart all restarts every running loop; Stop all
		// asks in Stop all's strip, and Stop now stops them all
		const four = [...all, phi];
		const kept = Object.fromEntries([rho, sigma].map((r) => [r.dir, pidOf(r)]));
		ctl("plugins", "run", "plugin.roundhouse.start-all");
		await until("tau and phi running", () => running(tau) && running(phi), 20_000);
		expect([pidOf(rho), pidOf(sigma)]).toEqual([kept[rho.dir], kept[sigma.dir]]);
		await polls(2);
		const prior = Object.fromEntries(four.map((r) => [r.dir, pidOf(r)]));
		ctl("plugins", "run", "plugin.roundhouse.restart-all");
		await until("every loop restarted", () => four.every((r) => pidOf(r) && pidOf(r) !== prior[r.dir]), 30_000);
		await polls(2);
		ctl("plugins", "run", "plugin.roundhouse.stop-all");
		await until("Stop all's strip", () => bar().includes("Stop 4 loops?"), 10_000);
		shot("stop-all-asks");
		press("Stop now", "Stop 4 loops?");
		await until("every loop stopped", () => four.every((r) => !running(r) && !keptRunning(r)), 20_000);
		await until("Stop all's strip closed, Start all enabled", () => !bar().includes("Stop 4 loops?") && button("Start all"), 10_000);
		shot("stopped-all");
	} finally {
		setKv({ projects: [] }); // nothing left for the supervisor to start again
		for (const r of [rho, sigma, tau, phi]) roundhouse(r.dir, "--stop", "--now");
	}
}, 180_000);
