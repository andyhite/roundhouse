// What the loop decides, run in-process: `run --host headless`: it composes the headless host, starts with no Tern command
// at all, records its host in the lock, and refuses before claiming when the host can't be set up. Run on
// test/support/loop-harness.js (a fake spawnOwner: no owner process starts).
import { afterAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startLoop as startMain } from "../../../src/loop/loop.ts";
import { readScopes } from "../../../src/loop/scopes.ts";
import { stateDir } from "../../../src/runtime/platform.ts";
import { fixture, startLoop } from "../../support/loop-harness.js";
import { cleanup, exited, concurrent as test, setKata, waitFor, within } from "../../support/loop-fixture.js";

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

	// `roundhouse run <args>` with neither --session nor --host (as the CLI and the Project view start a Run) while loop runs,
	// in this process: its SIGUSR2 reaches that loop. run: its commands (the fixture's by default).
	async function bareRun(fx, loop, args, { platform = "darwin", run = fx.loopRun } = {}) {
		const out = [], err = [];
		const h = startMain({ argv: ["run", ...args], cwd: fx.repo, env: fx.env, run, spawn: fx.loopSpawn, clock: fx.clock, exit: () => {}, platform,
			kill: (pid, signal) => loop.handle.signal(signal), stdout: (t) => out.push(String(t)), stderr: (t) => err.push(String(t?.stack ?? t)) });
		const code = await fx.track(within(h.exited, 15_000, `run ${args.join(" ")}`));
		return { code, out: out.join("\n"), err: err.join("\n") };
	}
	// A Tern loop (run --session pane) holding g1 in its one slot, g2 ready beside it.
	async function ternLoop(saved) {
		const fx = await fixture({});
		savedHost(fx, saved);
		setKata(fx, (s) => { s.issues.g2 = { ...s.issues.g1, short_id: "g2", title: "Issue two", priority: 3 }; });
		writeFileSync(fx.f("linger-g1"), "");
		const loop = startLoop(fx, ["--slots", "1"]);
		await waitFor(fx, "g1 in the Tern loop's slot", () => existsSync(fx.f("omp-g1.started")));
		return { fx, loop, run: String(JSON.parse(readFileSync(join(fx.state, "loop.lock/owner.json"), "utf8")).run) };
	}
	const detach = async (fx, loop) => { loop.p.kill("SIGUSR1"); expect(await exited(fx, loop, "the loop to detach")).toBe(0); };

	for (const [what, saved, platform] of [["a saved tern host", "tern", "darwin"], ["no headless helper (off macOS)", null, "linux"]]) {
		test(`a Run with neither --session nor --host goes to the running Tern loop with ${what}: no other host's prerequisite is asked`, async () => {
			const { fx, loop, run } = await ternLoop(saved);
			const r = await bareRun(fx, loop, ["--issue", "g2", "--owner", run], { platform });
			expect(r).toMatchObject({ code: 0, out: expect.stringContaining(`Handed to loop ${process.pid}: it runs in none of its slots.`) });
			expect(r.err).toBe("");
			expect(readScopes(fx.state).scopes.map((s) => s.issue)).toEqual(["g2"]);
			expect(JSON.parse(readFileSync(join(fx.state, "loop.lock/owner.json"), "utf8"))).toMatchObject({ host: "tern", pid: process.pid }); // the same owner: none competes
			await detach(fx, loop);
		}, 60_000);
	}

	test("a Run decided under another loop, one whose loop changed while it started, or one naming another host than the running loop's is refused, nothing saved", async () => {
		const { fx, loop, run } = await ternLoop(null);
		const none = async (r, text) => { expect(r).toMatchObject({ code: 1, err: expect.stringContaining(text) }); expect(readScopes(fx.state).scopes).toEqual([]); };
		// confirmed in the Project view while no loop ran, or under a loop that has been replaced since
		await none(await bareRun(fx, loop, ["--issue", "g2", "--owner", "none"]), `No Run started: the repo's loop changed since (you saw no loop; loop run ${run} runs now): read it again.`);
		await none(await bareRun(fx, loop, ["--issue", "g2", "--owner", String(Number(run) + 1)]), "the repo's loop changed since");
		// the loop exits between the Run's first read of it and the hand-off: refused, never a second owner started on headless
		let ps = 0;
		const gone = (cmd, o) => (cmd[0] === "ps" && ++ps > 1 ? Promise.resolve({ code: 1, signal: null, out: "", err: "", timedOut: false }) : fx.loopRun(cmd, o));
		await none(await bareRun(fx, loop, ["--issue", "g2"], { run: gone, platform: "linux" }), `No Run started: the repo's loop changed while the Run was being started (loop ${process.pid} then, no loop now): start it again.`);
		// an explicit host that isn't the running loop's: never switched
		const h = await bareRun(fx, loop, ["--host", "headless", "--issue", "g2"]);
		await none(h, `No Run started: loop ${process.pid} runs this repo on host tern, not headless`);
		expect(existsSync(join(fx.state, "start-error.json"))).toBe(false);
		await detach(fx, loop);
	}, 60_000);
});
