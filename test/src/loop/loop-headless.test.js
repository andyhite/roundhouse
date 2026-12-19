// What the loop decides, run in-process: `run --host headless`: it composes the headless host, starts with no Tern command
// at all, records its host in the lock, and refuses before claiming when the host can't be set up. Run on
// test/support/loop-harness.js (a fake spawnOwner: no owner process starts).
import { afterAll, describe, expect } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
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
});
