// What the loop decides, run in-process: `run --host headless`: it composes the headless host, starts with no Tern command
// at all, records its host in the lock, and refuses before claiming when the host can't be set up. Run on
// test/support/loop-harness.js (a fake spawnOwner: no owner process starts).
import { afterAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stateDir } from "../../../src/runtime/platform.ts";
import { fixture, startLoop } from "../../support/loop-harness.js";
import { cleanup, exited, concurrent as test, waitFor } from "../../support/loop-fixture.js";

afterAll(() => cleanup());

describe("headless host", () => {
	test("starts with no Tern command, says where sessions run, records host in the lock and starts a worker through the host's owner", async () => {
		const fx = await fixture({});
		const cmds = [], spawned = [], owners = [];
		const loopSpawn = fx.loopSpawn, loopRun = fx.loopRun;
		fx.loopSpawn = (cmd, opts) => { spawned.push(cmd); return loopSpawn(cmd, opts); };
		fx.loopRun = (cmd, opts) => { cmds.push(cmd); return loopRun(cmd, opts); };
		const loop = startLoop(fx, ["--slots", "1"], { headless: true, spawnOwner: (argv, o) => { owners.push({ argv, o }); return { pid: 4_000_001 }; } });
		await waitFor(fx, "a worker's owner to be started", () => owners.length > 0);
		expect(loop.out).toContain("workers headless");
		expect(loop.out).not.toContain("Tern session");
		expect(JSON.parse(readFileSync(join(fx.state, "loop.lock/owner.json"), "utf8"))).toMatchObject({ host: "headless", session: null });
		expect(owners[0].argv).toContain("exec-disclaimed");
		expect(owners[0].argv.some((a) => a.endsWith("owner.ts"))).toBe(true);
		expect(owners[0].o.log).toContain(join(fx.state, "workers"));
		expect([...cmds, ...spawned].filter((c) => c[0] === "tern" || c[0].endsWith("/tern"))).toEqual([]);
		loop.p.kill("SIGUSR1"); // detach: the worker is left for the next loop
		expect(await exited(fx, loop, "the loop to detach")).toBe(0);
	}, 60_000);

	test("off macOS it refuses before claiming anything", async () => {
		const fx = await fixture({});
		const loop = startLoop(fx, ["--slots", "1"], { headless: true, platform: "linux" });
		loop.asked = true;
		expect(await exited(fx, loop, "the loop to refuse")).toBe(1);
		expect(loop.err).toContain("macOS");
		expect(loop.err).toContain("Nothing was claimed.");
		expect(existsSync(join(fx.state, "loop.lock"))).toBe(false);
	}, 30_000);

	// run --issue|--epic from the CLI: neither --session nor --host
	const savedHost = (fx, host) => {
		const id = JSON.parse(readFileSync(join(fx.repo, ".roundhouse/state.json"), "utf8")).id, dir = stateDir(fx.env, "darwin");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "registry.json"), JSON.stringify({ version: 1, revision: 1, projects: [{ id, name: null, slots: null, host, added: "x" }], intents: {}, imports: [] }));
	};
	test("a Run with neither --session nor --host runs headless when the project saves no host: no Tern command, host headless in the lock", async () => {
		const fx = await fixture({});
		savedHost(fx, null);
		const cmds = [], owners = [];
		const loopRun = fx.loopRun;
		fx.loopRun = (cmd, opts) => { cmds.push(cmd); return loopRun(cmd, opts); };
		const loop = startLoop(fx, ["--issue", "g1"], { bare: true, spawnOwner: (argv, o) => { owners.push({ argv, o }); return { pid: 4_000_002 }; } });
		await waitFor(fx, "the Run's worker owner to be started", () => owners.length > 0);
		expect(loop.out).toContain("workers headless");
		expect(JSON.parse(readFileSync(join(fx.state, "loop.lock/owner.json"), "utf8"))).toMatchObject({ host: "headless", session: null, continuous: false });
		expect(cmds.filter((c) => c[0] === "tern" || c[0].endsWith("/tern"))).toEqual([]);
		loop.p.kill("SIGUSR1");
		expect(await exited(fx, loop, "the loop to detach")).toBe(0);
	}, 60_000);

	test("a Run with neither --session nor --host on a project whose saved host is tern is refused, naming both flags, before anything is saved", async () => {
		const fx = await fixture({});
		savedHost(fx, "tern");
		const loop = startLoop(fx, ["--issue", "g1"], { bare: true });
		loop.asked = true;
		expect(await exited(fx, loop, "the Run to be refused")).toBe(1);
		expect(loop.err.trim()).toBe("No Run started: this project's saved host is tern, whose sessions open in a Tern session: pass --session <name> to run it there, or --host headless.");
		expect([existsSync(join(fx.state, "loop.lock")), existsSync(join(fx.state, "scopes")), existsSync(join(fx.state, "start-error.json"))]).toEqual([false, false, false]);
	}, 30_000);
});
