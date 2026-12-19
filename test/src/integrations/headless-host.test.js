// The headless host's own decisions (src/integrations/headless-host.ts): how the owner's files map to an exit, what a
// launch waits for and what it writes for the owner. In-process on a real temp folder, a fake clock and a fake ps.
import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { makeHeadlessHost } from "../../../src/integrations/headless-host.ts";
import { workerDir, workerFiles } from "../../../src/integrations/headless/worker.ts";
import { claimAndLaunch, lifecycleWorld } from "../../support/host-lifecycle.js";
import { headlessHostWorld } from "../../support/headless-host-world.js";
import { scratchDir } from "../../support/loop-fixture.js";

const START = "Mon Dec 18 10:00:00 2026";
const rpc = { prompt: "go", start: ["--session-id", "s"], resume: ["--resume", "s"] };
const inv = (over = {}) => ({ argv: ["omp", "--mode", "rpc-ui"], vars: { ROUNDHOUSE_LAUNCH: "tok", B: "vars" }, envFile: "", rpc, ...over });

function setup(over = {}) {
	const statusDir = scratchDir("roundhouse-headless-"), ps = new Map(), spawned = [];
	let now = 0;
	const sleeps = [];
	const time = { now: () => now, sleep: async () => { now += 200; for (const f of sleeps) f(); } };
	const run = async (cmd) => (ps.has(Number(cmd[4])) ? { code: 0, out: ps.get(Number(cmd[4])) } : { code: 1, out: "" });
	const alerts = [];
	const host = makeHeadlessHost({
		statusDir, platform: "darwin", uid: 7, tool: "/tool", env: { A: "env", B: "env" }, helper: () => "/h", run, time, ms: (n) => n, alert: (t) => alerts.push(t),
		spawnOwner: (argv, o) => { spawned.push({ argv, o }); return { pid: 900 }; }, launchTimeoutMs: 1000, ...over,
	});
	const dir = workerDir(statusDir, "tok"), f = workerFiles(dir);
	const record = (r) => writeFileSync(f.record, JSON.stringify({ attempt: "tok", owner: { pid: 900, start: START }, socket: "", launches: [{ pid: 901, start: null, resume: false, at: "t", exit: null }], status: "running", outcome: null, cleanup: null, ...r }));
	const exit = (r) => host.exit({ tab: "tok", statusFile: null, ...r });
	return { statusDir, ps, spawned, host, dir, f, record, exit, alerts, time, tick: (fn) => sleeps.push(fn) };
}
const launched = (t) => { mkdirSync(t.dir, { recursive: true }); };
const done = (code) => ({ status: "finished", ended: "t", launches: [{ pid: 901, start: null, resume: false, at: "t", exit: { code, signal: null, at: "t", inTurn: false, toolsRunning: 0 } }] });

describe("headless host exit", () => {
	test("finished answers the last launch's code; replaceable its code when positive, else 1; failed 1", async () => {
		const t = setup(); launched(t);
		t.record(done(0)); expect(await t.exit()).toBe(0);
		t.record(done(3)); expect(await t.exit()).toBe(3);
		t.record({ ...done(0), status: "replaceable" }); expect(await t.exit()).toBe(1);
		t.record({ ...done(7), status: "replaceable" }); expect(await t.exit()).toBe(7);
		t.record({ status: "failed", failed: "no omp", launches: [], ended: "t" }); expect(await t.exit()).toBe(1);
	});

	test("a blocked attempt names its folder, owner pid, lineage and that owner.lock stays until checked", async () => {
		const t = setup(); launched(t);
		writeFileSync(t.f.lineage, JSON.stringify(Array.from({ length: 12 }, (_, i) => ({ pid: 500 + i, command: `proc${i}` }))));
		t.record({ status: "blocked", ended: "t", cleanup: { why: ["pid 500 survived"] } });
		const out = await t.exit();
		expect(out.blocked).toContain(t.dir);
		expect(out.blocked).toContain("owner pid 900");
		expect(out.blocked).toContain("pid 500 survived");
		expect(out.blocked).toContain("509 proc9");
		expect(out.blocked).not.toContain("510 proc10");
		expect(out.blocked).toContain(`remove ${t.f.lock} only once`);
	});

	test("an owner that is gone without ending the attempt blocks it; a live or unreadable one waits", async () => {
		const t = setup(); launched(t);
		t.record({}); writeFileSync(t.f.lock, `900 ${START}`);
		writeFileSync(t.f.lineage, JSON.stringify({ processes: [{ pid: 901, command: "omp" }] }));
		t.ps.set(900, START);
		let n = 0;
		const waiting = t.exit();
		t.tick(() => { if (++n === 3) t.ps.delete(900); });
		const out = await waiting;
		expect(n).toBeGreaterThanOrEqual(3);
		expect(out.blocked).toContain("owner pid 900");
		expect(out.blocked).toContain("901 omp");
		expect(out.blocked).toContain("owner was lost");
	});

	test("an unreadable record waits, then answers once it reads", async () => {
		const t = setup(); launched(t);
		writeFileSync(t.f.record, "{torn");
		let n = 0;
		t.tick(() => { if (++n === 2) t.record(done(0)); });
		expect(await t.exit()).toBe(0);
	});

	test("closed, no folder, or no tab answers -1", async () => {
		const t = setup(); launched(t);
		t.record({});
		await t.host.close("tok");
		expect(await t.exit()).toBe(-1);
		expect(await t.exit({ tab: "nothing" })).toBe(-1);
		expect(await t.exit({ tab: null })).toBe(-1);
	});
});

describe("headless host launch", () => {
	test("returns the token once omp launched, and writes the spec: only the vars overlay (the loop's env goes to the owner), lingerMs 0, the rpc prompt and session arguments", async () => {
		const t = setup(); t.ps.set(900, START);
		const p = t.host.launch({ cwd: "/wt", invocation: inv(), id: "g1" });
		await Promise.resolve();
		t.record({});
		expect(await p).toBe("tok");
		const spec = JSON.parse(readFileSync(t.f.spec, "utf8"));
		expect(spec).toMatchObject({ attempt: "tok", dir: t.dir, cwd: "/wt", argv: ["omp", "--mode", "rpc-ui"], prompt: "go", start: rpc.start, resume: rpc.resume, helper: "/h", lingerMs: 0 });
		expect(spec.env).toEqual({ B: "vars", ROUNDHOUSE_LAUNCH: "tok", ROUNDHOUSE_SERVICES: t.f.services });
		expect(t.spawned[0].o.env).toEqual({ A: "env", B: "env" });
		expect(t.spawned[0].argv).toEqual(["/h", "exec-disclaimed", process.execPath, "/tool/src/integrations/headless/owner.ts", t.f.spec]);
		expect(t.spawned[0].o.log).toBe(t.f.log);
	});

	test("a failed owner throws naming failed; a dead owner throws with the log tail; neither is a timeout", async () => {
		const t = setup(); t.ps.set(900, START);
		const p = t.host.launch({ cwd: "/wt", invocation: inv(), id: "g1" });
		await Promise.resolve();
		t.record({ status: "failed", failed: "omp isn't installed", launches: [] });
		const e = await p.catch((x) => x);
		expect(e.message).toContain("failed");
		expect(e.message).toContain("omp isn't installed");
		expect(e.timedOut).toBeUndefined();

		const d = setup(); // pid 900 isn't in ps: dead
		d.spawned.length = 0;
		const dead = d.host.launch({ cwd: "/wt", invocation: inv(), id: "g1" });
		writeFileSync(d.f.log, `${"x".repeat(1000)}boom`);
		const e2 = await dead.catch((x) => x);
		expect(e2.message).toMatch(/exited before omp started: x+boom$/);
		expect(e2.message.length).toBeLessThan(500);
		expect(e2.timedOut).toBeUndefined();
	});

	test("an owner that never launches omp times out (timedOut), keeping its folder for carrying", async () => {
		const t = setup(); t.ps.set(900, START);
		const e = await t.host.launch({ cwd: "/wt", invocation: inv(), id: "g1" }).catch((x) => x);
		expect(e.timedOut).toBe(true);
		expect(existsSync(t.dir)).toBe(true);
	});

	test("a spawn that throws removes the folder; a helper that throws makes nothing; a terminal invocation and a taken attempt are refused", async () => {
		const t = setup({ spawnOwner: () => { throw new Error("no fork"); } });
		await expect(t.host.launch({ cwd: "/wt", invocation: inv(), id: "g1" })).rejects.toThrow("no fork");
		expect(existsSync(t.dir)).toBe(false);
		const h = setup({ helper: () => { throw new Error("install the Xcode command line tools"); } });
		await expect(h.host.launch({ cwd: "/wt", invocation: inv(), id: "g1" })).rejects.toThrow("Xcode");
		expect(existsSync(h.dir)).toBe(false);
		await expect(setup().host.launch({ cwd: "/wt", invocation: inv({ rpc: undefined }), id: "g1" })).rejects.toThrow("terminal invocation");
		const taken = setup(); launched(taken);
		await expect(taken.host.launch({ cwd: "/wt", invocation: inv(), id: "g1" })).rejects.toMatchObject({ unknown: true });
		const linux = setup({ platform: "linux" });
		await expect(linux.host.launch({ cwd: "/wt", invocation: inv(), id: "g1" })).rejects.toMatchObject({ notReady: true });
		expect(linux.host.ready()).toBe(false);
	});
});

describe("headless host observation", () => {
	test("carrying, at and presence read the attempt's folder: a spec alone is no process; another attempt's record is other; closed is gone", async () => {
		const t = setup(); launched(t);
		writeFileSync(t.f.spec, JSON.stringify({ cwd: "/wt" }));
		expect(await t.host.carrying("tok")).toEqual([]);
		expect(await t.host.presence("tok", { token: "tok", marks: [] })).toBe("gone");
		t.record({});
		expect(await t.host.carrying("tok")).toEqual(["tok"]);
		expect(await t.host.at(["/wt"])).toEqual(["tok"]);
		expect(await t.host.at(["/elsewhere"])).toEqual([]);
		expect(await t.host.presence("tok", { token: "tok", marks: [] })).toBe("there");
		expect(await t.host.presence("tok", { token: "other", marks: [] })).toBe("other");
		t.record({ attempt: "another" });
		expect(await t.host.presence("tok", { token: "tok", marks: [] })).toBe("other");
		expect(await t.host.carrying("tok")).toEqual([]);
		t.record({});
		await t.host.close("tok");
		expect(await t.host.presence("tok", { token: "tok", marks: [] })).toBe("gone");
		expect(await t.host.carrying("tok")).toEqual([]);
		expect(await t.host.at(["/wt"])).toEqual([]);
	});

	test("an unreadable workers folder can't be asked: presence unknown, carrying and at throw", async () => {
		const t = setup(); launched(t); t.record({});
		const workers = join(t.statusDir, "workers");
		chmodSync(workers, 0o000);
		try {
			expect(await t.host.presence("tok", { token: "tok", marks: [] })).toBe("unknown");
			await expect(t.host.carrying("tok")).rejects.toThrow();
			await expect(t.host.at(["/wt"])).rejects.toThrow();
		} finally { chmodSync(workers, 0o755); }
	});
});

// Each boundary where an owner can die while it starts or ends, as the files it leaves there (owner.ts's write order):
// its pid never in ps (dead) unless a case says so.
describe("headless host owner loss", () => {
	const lockOf = (t) => writeFileSync(t.f.lock, `900 ${START}`);
	// An owner that writes what it would at spawnOwner (its lock, then maybe its record), then dies.
	const dying = (write) => ({ spawnOwner: (argv) => { const dir = dirname(argv[4]); write(workerFiles(dir), dir); return { pid: 900 }; } });
	const recordAt = (f, r) => writeFileSync(f.record, JSON.stringify({ attempt: "tok", owner: { pid: 900, start: START }, socket: "", launches: [], status: "starting", outcome: null, cleanup: null, ...r }));

	test("dead after its lock, before any record: omp never ran, so the launch fails as any other, and a recovering loop's exit is -1", async () => {
		const t = setup(dying((f) => writeFileSync(f.lock, `900 ${START}`)));
		const e = await t.host.launch({ cwd: "/wt", invocation: inv(), id: "g1" }).catch((x) => x);
		expect(e.message).toContain("exited before omp started");
		expect([e.unknown, e.timedOut]).toEqual([undefined, undefined]);
		expect(await t.exit()).toBe(-1);
	});

	test("dead after its pre-spawn record: the launch is unknown (omp may have run), carrying finds it, and its exit is blocked, not a wait", async () => {
		const t = setup(dying((f) => { writeFileSync(f.lock, `900 ${START}`); recordAt(f, {}); }));
		const e = await t.host.launch({ cwd: "/wt", invocation: inv(), id: "g1" }).catch((x) => x);
		expect(e.unknown).toBe(true);
		expect(e.message).toContain("may have run");
		expect(await t.host.carrying("tok")).toEqual(["tok"]);
		const out = await t.exit();
		expect(out.blocked).toContain("owner was lost");
		expect(out.blocked).toContain("may have started omp");
		expect(out.blocked).toContain(t.dir);
		expect(out.blocked).toContain(`remove ${t.f.lock} only once`);
	});

	test("dead with an unreadable record: unknown, never an ordinary failure", async () => {
		const t = setup(dying((f) => { writeFileSync(f.lock, `900 ${START}`); writeFileSync(f.record, "{torn"); }));
		await expect(t.host.launch({ cwd: "/wt", invocation: inv(), id: "g1" })).rejects.toMatchObject({ unknown: true });
	});

	test("an owner that finishes between the host's reads and its liveness check is seen ended, at launch and after", async () => {
		let f = null;
		const complete = async () => { if (f) { recordAt(f, done(0)); rmSync(f.lock, { force: true }); } return { code: 1, out: "" }; }; // ends, then ps finds it gone
		const t = setup({ run: complete, spawnOwner: (argv) => { f = workerFiles(dirname(argv[4])); writeFileSync(f.lock, `900 ${START}`); return { pid: 900 }; } });
		expect(await t.host.launch({ cwd: "/wt", invocation: inv(), id: "g1" })).toBe("tok");
		expect(await t.exit()).toBe(0);

		const u = setup({ run: async () => { u.record(done(0)); rmSync(u.f.lock, { force: true }); return { code: 1, out: "" }; } });
		launched(u); u.record({}); lockOf(u);
		expect(await u.exit()).toBe(0);
	});

	test("a lock with no record waits while its owner lives, then answers -1 once it is dead; a record that never ended with no lock is blocked", async () => {
		const t = setup(); launched(t); lockOf(t); t.ps.set(900, START);
		let n = 0;
		t.tick(() => { if (++n === 3) t.ps.delete(900); });
		expect(await t.exit()).toBe(-1);
		expect(n).toBeGreaterThanOrEqual(3);

		const g = setup(); launched(g); g.record({});
		expect((await g.exit()).blocked).toContain("lock is gone");
		const e = setup(); launched(e); e.record(done(0)); lockOf(e); // ended, then died before it removed its lock
		expect(await e.exit()).toBe(0);
	});

	test("the loop: dead after its record keeps the claim, launches once and blocks with the folder to check, across a restart; dead before it releases", async () => {
		const w = lifecycleWorld(headlessHostWorld()), loop = w.loop();
		await loop.start();
		w.hostWorld.dieNext(true);
		const { rec } = await claimAndLaunch(loop);
		await w.until(() => loop.records().find((r) => r.id === "g1")?.state === "blocked", "the run blocked");
		const saved = loop.records().find((r) => r.id === "g1");
		expect(saved.reason).toContain("owner was lost");
		expect(saved.reason).toContain("Attempt folder:");
		expect([w.claims(), w.hostWorld.launches(), w.releases(), w.removals(), w.kata.issue.owner]).toEqual([1, 1, 0, 0, "generator"]);
		loop.stop();
		const next = w.loop();
		await next.start();
		await next.runs.recover(next.records());
		await w.until(() => true, "");
		expect(next.pending.has(rec.runId)).toBe(true);
		expect([w.claims(), w.hostWorld.launches(), w.releases()]).toEqual([1, 1, 0]);
		next.stop();

		const v = lifecycleWorld(headlessHostWorld()), pre = v.loop();
		await pre.start();
		v.hostWorld.dieNext(false);
		const { launched: l } = await claimAndLaunch(pre);
		expect(l).toBe(false); // a failure like any other: fill gives the claim back (runs.ts), nothing is blocked
		expect(pre.records().find((r) => r.id === "g1")?.state).not.toBe("blocked");
		expect(v.hostWorld.launches()).toBe(0);
		pre.stop();
	});
});
