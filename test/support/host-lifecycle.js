// The shared lifecycle suite of an execution host (src/loop/host.ts): src/loop/runs.ts's claim, launch, recovery and
// finalization run in-process against a host world, on a fake kata, git, harness and clock, so the cases decide what the
// loop's runs do whatever the host is. lifecycleSuite(name, world) runs every case on world(), a fresh host world each:
//
//   world.host({ dir, time, after, gone, alert })  one loop's adapter on the world: { host, start(), stop() }; a loop
//                                               restarted makes another on the same world, as a real one starts its own
//   world.timeoutNext(created)                  the next launch times out, the process made (created) or not
//   world.exit(handle, status)                  the session's process exits
//   world.lose() / world.restore()              the host can't be asked / answers again
//   world.reuse(handle)                         the handle now runs another launch
//   world.shellIn(handle)                       the handle now runs a shell: no launch token, none of the run's marks
//   world.launches()                            how many processes the host made
//   world.closed()                              the handles closed
//
// A new host (S09's Tern, S10's headless) passes this suite. test/src/loop/host-lifecycle.test.js runs it on the
// reference memory host (memoryHostWorld, below) and on the Tern host over a fake tern (test/support/tern-host-world.js).
import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeCounters } from "../../src/loop/counters.ts";
import { makeRecords } from "../../src/loop/records.ts";
import { makeRuns } from "../../src/loop/runs.ts";
import { LAUNCH_VAR } from "../../src/loop/host.ts";
import { scratchDir } from "./loop-fixture.js";

const SHA = "a".repeat(40);

// A clock only the case moves: sleeps and timers wait for advance().
export function fakeTime(start = 1_700_000_000_000) {
	let now = start;
	const sleeps = [], timers = [];
	return {
		now: () => now,
		setTimeout: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
		clearTimeout: (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); },
		sleep: () => { const { promise, resolve } = Promise.withResolvers(); sleeps.push(resolve); return promise; },
		advance() { now += 1000; for (const r of sleeps.splice(0)) r(); for (const t of timers.splice(0)) t.fn(); },
	};
}
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };

// The reference host: processes in memory, each a handle with its folder, the launch token its variables carry, its
// exit status and whether it was closed.
export function memoryHostWorld() {
	const procs = new Map(), listeners = new Set();
	let next = 1, lost = false, timeout = null;
	const changed = () => { for (const l of [...listeners]) l(); };
	const make = (cwd, token) => { const h = `p${next++}`; procs.set(h, { cwd, token, exited: null, closed: false }); return h; };
	return {
		launches: () => next - 1,
		closed: () => [...procs].filter(([, p]) => p.closed).map(([h]) => h),
		timeoutNext: (created) => { timeout = { created }; },
		lose: () => { lost = true; changed(); },
		restore: () => { lost = false; changed(); },
		exit: (h, status) => { procs.get(h).exited = status; changed(); },
		reuse: (h) => { procs.get(h).token = "another-launch"; },
		shellIn: (h) => { procs.get(h).token = null; },
		host() {
			let dead = false;
			const change = () => { const { promise, resolve } = Promise.withResolvers(); listeners.add(resolve); return promise.finally(() => listeners.delete(resolve)); };
			const ask = () => { if (lost) throw new Error("the memory host can't be asked"); };
			const host = {
				kind: "memory", instance: "test", target: { host: "test" }, transport: "terminal", noun: "process", place: "the memory host", adoptsLegacy: false,
				async launch({ cwd, invocation }) {
					ask();
					const token = invocation.vars[LAUNCH_VAR];
					if (timeout) { const t = timeout; timeout = null; if (t.created) make(cwd, token); throw Object.assign(new Error("launching timed out"), { timedOut: true }); }
					return make(cwd, token);
				},
				async carrying(token) { ask(); return [...procs].filter(([, p]) => !p.closed && p.token === token).map(([h]) => h); },
				async at(dirs) { ask(); return [...procs].filter(([, p]) => !p.closed && dirs.includes(p.cwd)).map(([h]) => h); },
				async presence(h, { token }) {
					if (lost) return "unknown";
					const p = procs.get(h);
					if (!p || p.closed) return "gone";
					return token && p.token !== token ? "other" : "there";
				},
				async exit(rec) {
					for (;;) {
						if (dead) return new Promise(() => {});
						const p = procs.get(rec.tab);
						if (!lost && (!p || p.closed)) return -1;
						if (!lost && p.exited !== null) return p.exited;
						await change();
					}
				},
				label: async () => null,
				async close(h) { ask(); procs.get(h).closed = true; changed(); },
				async abandon(h) { procs.get(h).closed = true; changed(); },
				reaches: ({ target }) => target?.host === "test",
				ready: () => !lost,
				waiting: { what: "the memory host", why: "it couldn't be asked", back: "The memory host answers" },
			};
			return { host, start: async () => {}, stop: () => { dead = true; changed(); } };
		},
	};
}

// One issue, g1, in a fake kata: claimed by `roundhouse next --claim`, released by `kata unassign`.
function kataWorld() {
	const issue = { owner: null, status: "open", metadata: { "work.status": "ready", "intake.done": "done" } };
	const log = [];
	return {
		issue, log,
		show: async (id) => ({ issue: { id, short_id: id, title: "Issue one", status: issue.status, owner: issue.owner, metadata: { ...issue.metadata } }, labels: [], children: [], comments: [], links: [] }),
		next: async (...args) => {
			const at = (k) => args[args.indexOf(k) + 1];
			log.push("claim");
			Object.assign(issue, { owner: at("--role") });
			Object.assign(issue.metadata, { "work.run": at("--run"), "work.status": "building", "work.status_before": "ready" });
			return `${at("--role")} ${at("--only")}`;
		},
		kataDo: async (args) => { log.push(args.join(" ")); if (args[0] === "meta" && args[1] === "set") issue.metadata[args[3]] = args[4]; return ""; },
		// what the session's handoff leaves: the generator's review, or closed with its branch in main
		handOff: (closed = false) => { if (closed) Object.assign(issue, { status: "closed" }), Object.assign(issue.metadata, { "work.branch": "b1" }); else issue.metadata["work.status"] = "review"; },
	};
}

// A world the loops of one case share: its folder, kata, git, landings and clock, and the host world. A host's own
// cases (test/src/integrations/tern-host.test.js) run on it too.
export function lifecycleWorld(hostWorld) {
	const dir = scratchDir("roundhouse-lifecycle-"), time = fakeTime(), kata = kataWorld(), git = [], landings = [];
	let failRelease = 0, failSave = null;
	const run = async (cmd) => {
		if (cmd[0] === "git") {
			git.push(cmd.slice(1).join(" "));
			return { code: 0, out: cmd[1] === "rev-parse" ? SHA : "", err: "", signal: null, timedOut: false };
		}
		if (cmd[0] === "kata" && cmd[1] === "unassign") {
			if (failRelease > 0) { failRelease--; return { code: 1, out: "", err: "kata: the database is busy", signal: null, timedOut: false }; }
			kata.log.push("unassign");
			kata.issue.owner = null;
			return { code: 0, out: "", err: "", signal: null, timedOut: false };
		}
		throw new Error(`unexpected command: ${cmd.join(" ")}`);
	};
	const must = async (cmd, o) => { const r = await run(cmd, o); if (r.code) throw Object.assign(new Error(r.err || `status ${r.code}`), { status: r.code, timedOut: r.timedOut }); return r.out; };
	const w = {
		dir, time, kata, git, landings, hostWorld,
		failNextRelease: () => { failRelease = 3; }, // every try of one finalization's release step
		failSaveWhen: (pred) => { failSave = pred; }, // the first save of a record pred matches throws, as a full disk would
		logged: () => { try { return readFileSync(join(dir, "log.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } },
		claims: () => kata.log.filter((l) => l === "claim").length,
		releases: () => kata.log.filter((l) => l === "unassign").length,
		removals: () => git.filter((l) => l.startsWith("worktree remove")).length,
		// One loop's runs on the world, as a loop process makes them; stop() is that loop gone.
		loop() {
			let dead = false;
			const running = new Map(), pending = new Map(), feed = [], alerts = [];
			const after = (fn, ms) => time.setTimeout(() => { if (!dead) fn(); }, ms);
			const alert = (t) => alerts.push(t);
			const { host, start, stop } = hostWorld.host({ dir, time, after, gone: () => dead, alert });
			const harness = {
				kind: "fake", adoptsLegacy: false, resolve: async () => {}, usage: () => null, marks: (rec) => [`--run ${rec.runId}`],
				invocation: (rec, { transport }) => ({ argv: ["agent", rec.id, "--run", rec.runId], vars: { ROUNDHOUSE_SESSION: rec.session, [LAUNCH_VAR]: rec.attempt.launchToken }, envFile: "",
					...(transport === "rpc-ui" && { rpc: { prompt: `go ${rec.id}`, start: ["--session", rec.runId], resume: ["--resume", rec.runId] } }) }),
			};
			const paint = (t) => t;
			const records = makeRecords(join(dir, "runs")), save = records.save.bind(records);
			records.save = (rec) => { if (failSave?.(rec)) { failSave = null; throw new Error("ENOSPC: no space left on device"); } save(rec); };
			const runs = makeRuns({
				config: { lock: null, limits: { infra: 99 } }, env: {}, root: dir, statusDir: join(dir, "state"), wtDir: join(dir, "wt"),
				host, harness, release: { version: "0.0.0-test", hash: "h" }, records, counters: makeCounters(join(dir, "counters.json")),
				landings: { add: (id, sha) => landings.push(`${id} ${sha}`) }, logFile: join(dir, "log.jsonl"), runStart: time.now(), running, pending, finished: [],
				time, ms: (n) => n, after, run, must, kataDo: kata.kataDo, as: () => ({}), escalate: async () => {}, showIssue: kata.show, next: kata.next,
				worktree: async (id) => { const wt = join(dir, "wt", id); mkdirSync(wt, { recursive: true }); return wt; },
				keepEvidence: async () => null, submittedHead: async () => false, checkMain: () => {}, checkLandings: () => {}, followPulls: () => {}, admit: async () => {}, finishIfDone: () => {}, tick: () => {},
				say: (...l) => feed.push(...l), alert, clock: () => "00:00", roleTag: (r) => r, red: paint, yellow: paint, green: paint, blue: paint, magenta: paint, dim: paint, bold: paint,
				draining: () => false, checkPause: () => false, drain: () => {}, onReserve: () => {}, launched: () => {},
			});
			return { runs, host, start, running, pending, feed, alerts, records: () => makeRecords(join(dir, "runs")).load().records, stop: () => { dead = true; stop(); } };
		},
		// Settles promises, moving the clock between rounds, until cond holds.
		async until(cond, what) {
			for (let i = 0; i < 100; i++) { await settle(); if (cond()) return; time.advance(); }
			throw new Error(`never happened: ${what}`);
		},
	};
	return w;
}

// The loop's claim and launch of g1, as a fill makes them.
export async function claimAndLaunch(loop) {
	const rec = await loop.runs.reserve("generator", "g1", { model: null });
	expect(rec).not.toBeNull();
	return { rec, launched: await loop.runs.launch(rec) };
}
// A loop restarted on the world: its host started, then what the last loop saved recovered.
async function restart(w) {
	const loop = w.loop();
	await loop.start();
	await loop.runs.recover(loop.records());
	return loop;
}
const saved = (loop) => loop.records().find((r) => r.id === "g1");
const rewrite = (w, rec) => writeFileSync(join(w.dir, "runs", `${rec.runId}.json`), JSON.stringify(rec));

export function lifecycleSuite(name, makeHostWorld) {
	describe(`${name}: the session lifecycle`, () => {
		test("a launch that times out with nothing made is blocked once: never launched again, claimed again, released or cleaned up, across a restart too", async () => {
			const w = lifecycleWorld(makeHostWorld()), loop = w.loop();
			await loop.start();
			w.hostWorld.timeoutNext(false);
			const { rec, launched } = await claimAndLaunch(loop);
			expect(launched).toBe("keep");
			expect(rec.state).toBe("blocked");
			expect(rec.reason).toContain("timed out launching it");
			expect(saved(loop).attempt).toMatchObject({ host: loop.host.kind, harness: "fake", release: { version: "0.0.0-test", hash: "h" } });
			loop.stop();
			const next = await restart(w);
			await w.until(() => true, "");
			expect(next.pending.has(rec.runId)).toBe(true);
			expect([w.claims(), w.hostWorld.launches(), w.releases(), w.removals(), w.hostWorld.closed().length, w.logged().length]).toEqual([1, 0, 0, 0, 0, 0]);
			expect(w.kata.issue.owner).toBe("generator");
			next.stop();
		});

		test("a launch that times out after the host made it adopts that process by its launch token: one launch, and its exit finalizes once", async () => {
			const w = lifecycleWorld(makeHostWorld()), loop = w.loop();
			await loop.start();
			w.hostWorld.timeoutNext(true);
			const { rec, launched } = await claimAndLaunch(loop);
			expect(launched).toBe(true);
			expect(rec.state).toBe("running");
			expect(rec.notes.at(-1)).toContain("carries its launch token: adopted");
			w.kata.handOff();
			w.hostWorld.exit(rec.tab, 0);
			await w.until(() => w.logged().length === 1, "the session's finalization");
			expect([w.claims(), w.hostWorld.launches(), w.releases(), w.hostWorld.closed()]).toEqual([1, 1, 1, [rec.tab]]);
			loop.stop();
		});

		test("a session whose loop stopped (detached) is reattached by the next loop without launching it again, and finalized once when it exits", async () => {
			const w = lifecycleWorld(makeHostWorld()), first = w.loop();
			await first.start();
			const { rec } = await claimAndLaunch(first);
			first.stop();
			const next = await restart(w);
			expect(next.running.get(rec.runId)?.state).toBe("running");
			w.kata.handOff();
			w.hostWorld.exit(rec.tab, 0);
			await w.until(() => w.logged().length === 1, "the session's finalization");
			expect([w.claims(), w.hostWorld.launches(), w.releases(), w.hostWorld.closed()]).toEqual([1, 1, 1, [rec.tab]]);
			expect(next.records()).toEqual([]);
			next.stop();
		});

		test("while the host can't be asked (lost) nothing is finalized, released, cleaned up or launched; once it answers, the session's exit finalizes once", async () => {
			const w = lifecycleWorld(makeHostWorld()), first = w.loop();
			await first.start();
			const { rec } = await claimAndLaunch(first);
			first.stop();
			w.hostWorld.lose();
			const next = await restart(w);
			w.kata.handOff();
			for (let i = 0; i < 5; i++) { w.time.advance(); await w.until(() => true, ""); }
			expect([w.logged().length, w.releases(), w.hostWorld.closed().length, w.hostWorld.launches()]).toEqual([0, 0, 0, 1]);
			expect(next.running.get(rec.runId)?.state).toBe("running");
			w.hostWorld.restore();
			w.hostWorld.exit(rec.tab, 0);
			await w.until(() => w.logged().length === 1, "the session's finalization");
			expect([w.claims(), w.hostWorld.launches(), w.releases(), w.hostWorld.closed()]).toEqual([1, 1, 1, [rec.tab]]);
			next.stop();
		});

		test("a launching record the host can't be asked about is blocked, not adopted, released or cleaned up", async () => {
			const w = lifecycleWorld(makeHostWorld()), first = w.loop();
			await first.start();
			const { rec } = await claimAndLaunch(first);
			first.stop();
			rewrite(w, { ...saved(first), state: "launching" });
			w.hostWorld.lose();
			const next = await restart(w);
			expect(saved(next)).toMatchObject({ state: "blocked", reason: expect.stringContaining("couldn't be asked") });
			w.hostWorld.restore();
			w.hostWorld.exit(rec.tab, 0);
			for (let i = 0; i < 5; i++) { w.time.advance(); await w.until(() => true, ""); }
			expect([w.claims(), w.hostWorld.launches(), w.releases(), w.hostWorld.closed().length, w.logged().length]).toEqual([1, 1, 0, 0, 0]);
			next.stop();
		});

		test("a saved handle that now runs another launch (reused) is blocked: never watched, closed, released or published", async () => {
			const w = lifecycleWorld(makeHostWorld()), first = w.loop();
			await first.start();
			const { rec } = await claimAndLaunch(first);
			first.stop();
			w.hostWorld.reuse(rec.tab);
			const next = await restart(w);
			expect(saved(next)).toMatchObject({ state: "blocked", reason: expect.stringContaining("now runs another launch") });
			w.kata.handOff(true);
			w.hostWorld.exit(rec.tab, 0);
			for (let i = 0; i < 5; i++) { w.time.advance(); await w.until(() => true, ""); }
			expect([w.claims(), w.hostWorld.launches(), w.releases(), w.hostWorld.closed().length, w.removals(), w.landings.length, w.logged().length]).toEqual([1, 1, 0, 0, 0, 0, 0]);
			next.stop();
		});

		test("a saved handle that now runs a tokenless shell is blocked, running or launching: its exit never finalizes the run, nothing is closed, released or launched again", async () => {
			for (const state of ["running", "launching"]) {
				const w = lifecycleWorld(makeHostWorld()), first = w.loop();
				await first.start();
				const { rec } = await claimAndLaunch(first);
				first.stop();
				if (state === "launching") rewrite(w, { ...saved(first), state });
				w.hostWorld.shellIn(rec.tab);
				const next = await restart(w);
				expect(saved(next)).toMatchObject({ state: "blocked", reason: expect.stringContaining("doesn't show this run's launch token") });
				w.kata.handOff(true);
				w.hostWorld.exit(rec.tab, 0);
				for (let i = 0; i < 5; i++) { w.time.advance(); await w.until(() => true, ""); }
				expect([w.claims(), w.hostWorld.launches(), w.releases(), w.hostWorld.closed().length, w.removals(), w.landings.length, w.logged().length, next.running.size]).toEqual([1, 1, 0, 0, 0, 0, 0, 0]);
				expect(w.kata.issue.owner).toBe("generator");
				next.stop();
			}
		});

		test("two saved records naming one handle are both blocked: neither is adopted", async () => {
			const w = lifecycleWorld(makeHostWorld()), first = w.loop();
			await first.start();
			const { rec } = await claimAndLaunch(first);
			first.stop();
			rewrite(w, { ...saved(first), runId: "twin", id: "g2", session: "g2-twin" });
			const next = await restart(w);
			expect(next.records().map((r) => [r.runId === rec.runId, r.state])).toEqual(expect.arrayContaining([[true, "blocked"], [false, "blocked"]]));
			expect(next.running.size).toBe(0);
			next.stop();
		});

		test("a loop that stopped between the launch and saving its handle (unknown launch): the process carrying its launch token is adopted, once; with none, it is blocked", async () => {
			for (const made of [true, false]) {
				const w = lifecycleWorld(makeHostWorld()), first = w.loop();
				await first.start();
				const { rec } = await claimAndLaunch(first);
				first.stop();
				const handle = rec.tab;
				// the record as a loop that died inside the launch left it: started, no handle saved
				const left = { ...saved(first), state: "launching", tab: null };
				if (!made) { left.attempt = { ...left.attempt, launchToken: "never-launched" }; w.hostWorld.exit(handle, 0); }
				rewrite(w, left);
				const next = await restart(w);
				if (made) {
					expect(next.running.get(rec.runId)).toMatchObject({ state: "running", tab: handle });
					w.kata.handOff();
					w.hostWorld.exit(handle, 0);
					await w.until(() => w.logged().length === 1, "the adopted session's finalization");
					expect([w.hostWorld.launches(), w.releases()]).toEqual([1, 1]);
				} else {
					expect(saved(next)).toMatchObject({ state: "blocked", reason: expect.stringContaining("launch state unknown") });
					for (let i = 0; i < 5; i++) { w.time.advance(); await w.until(() => true, ""); }
					expect([w.claims(), w.hostWorld.launches(), w.releases(), w.logged().length]).toEqual([1, 1, 0, 0]);
				}
				next.stop();
			}
		});

		test("another attempt's process at the same worktree is never adopted: a launching record with no handle is blocked, and that process is neither followed, closed nor finalized", async () => {
			const w = lifecycleWorld(makeHostWorld()), first = w.loop();
			await first.start();
			const { rec } = await claimAndLaunch(first);
			first.stop();
			const theirs = rec.tab; // still running at g1's worktree, with its own launch token
			rewrite(w, { ...saved(first), state: "launching", tab: null, attempt: { ...saved(first).attempt, launchToken: "this-attempt" } });
			const next = await restart(w);
			expect(saved(next)).toMatchObject({ state: "blocked", reason: expect.stringContaining("launch state unknown") });
			expect(saved(next).tab).toBeNull();
			w.hostWorld.exit(theirs, 0);
			for (let i = 0; i < 5; i++) { w.time.advance(); await w.until(() => true, ""); }
			expect([w.hostWorld.launches(), w.hostWorld.closed().length, w.releases(), w.logged().length]).toEqual([1, 0, 0, 0]);
			next.stop();
		});

		test("an exit the host reports twice (duplicate exit) finalizes once: one log line, release, close and landing", async () => {
			const w = lifecycleWorld(makeHostWorld()), loop = w.loop();
			await loop.start();
			const { rec } = await claimAndLaunch(loop);
			await loop.runs.recover([rec]); // a second watcher of the same session: the host's word of its exit reaches both
			w.kata.handOff(true);
			w.hostWorld.exit(rec.tab, 0);
			await w.until(() => w.logged().length === 1, "the session's finalization");
			for (let i = 0; i < 5; i++) { w.time.advance(); await w.until(() => true, ""); }
			expect([w.logged().length, w.releases(), w.hostWorld.closed().length, w.removals(), w.landings.length]).toEqual([1, 1, 1, 1, 1]);
			expect(loop.records()).toEqual([]);
			loop.stop();
		});

		test("an exit whose first save fails (a full disk) is saved again without another word from the host: finalized once, released, cleaned up and its slot freed, nothing launched again", async () => {
			const w = lifecycleWorld(makeHostWorld()), loop = w.loop();
			await loop.start();
			const { rec } = await claimAndLaunch(loop);
			w.kata.handOff(true);
			w.failSaveWhen((r) => r.exit !== undefined);
			w.hostWorld.exit(rec.tab, 0);
			await w.until(() => w.logged().length === 1, "the session's finalization");
			for (let i = 0; i < 5; i++) { w.time.advance(); await w.until(() => true, ""); }
			expect(loop.feed.some((l) => l.includes("its exit couldn't be saved"))).toBe(true);
			expect(w.logged()[0]).toMatchObject({ exit: 0 });
			expect([w.claims(), w.hostWorld.launches(), w.logged().length, w.releases(), w.hostWorld.closed(), w.removals(), w.landings.length]).toEqual([1, 1, 1, 1, [rec.tab], 1, 1]);
			expect([loop.running.size, loop.pending.size, loop.runs.finalizing()]).toEqual([0, 0, 0]);
			expect(loop.records()).toEqual([]);
			loop.stop();
		});

		test("a failed finalization whose retry's save fails still retries: finalized once, released, its slot freed, nothing launched again", async () => {
			const w = lifecycleWorld(makeHostWorld()), loop = w.loop();
			await loop.start();
			const { rec } = await claimAndLaunch(loop);
			w.kata.handOff(true);
			w.failNextRelease();
			w.failSaveWhen((r) => r.failures === 1);
			w.hostWorld.exit(rec.tab, 0);
			await w.until(() => w.logged().length === 1, "the retried finalization");
			for (let i = 0; i < 5; i++) { w.time.advance(); await w.until(() => true, ""); }
			expect(loop.feed.some((l) => l.includes("its finalizing record couldn't be saved"))).toBe(true);
			expect([w.claims(), w.hostWorld.launches(), w.logged().length, w.releases(), w.hostWorld.closed(), w.removals(), w.landings.length]).toEqual([1, 1, 1, 1, [rec.tab], 1, 1]);
			expect([loop.running.size, loop.pending.size, loop.runs.finalizing()]).toEqual([0, 0, 0]);
			expect(loop.records()).toEqual([]);
			loop.stop();
		});

		test("a finalization interrupted part-way (its loop stopped) resumes where it stopped: nothing it did is done again", async () => {
			const w = lifecycleWorld(makeHostWorld()), first = w.loop();
			await first.start();
			const { rec } = await claimAndLaunch(first);
			w.kata.handOff(true);
			w.failNextRelease();
			w.hostWorld.exit(rec.tab, 0);
			await w.until(() => saved(first)?.done?.cleanup && saved(first).state === "finalizing" && first.feed.some((l) => l.includes("finalizing g1")), "the failed release");
			first.stop();
			expect([w.hostWorld.closed().length, w.removals(), w.releases(), w.logged().length]).toEqual([1, 1, 0, 0]);
			const next = await restart(w);
			await w.until(() => w.logged().length === 1, "the resumed finalization");
			for (let i = 0; i < 5; i++) { w.time.advance(); await w.until(() => true, ""); }
			expect([w.claims(), w.hostWorld.launches(), w.hostWorld.closed().length, w.removals(), w.releases(), w.landings.length, w.logged().length]).toEqual([1, 1, 1, 1, 1, 1, 1]);
			next.stop();
		});

		test("a record from another host, another instance it doesn't reach, or from before attempts on a host that didn't run them, is refused: blocked, nothing of it released or cleaned up", async () => {
			const w = lifecycleWorld(makeHostWorld()), first = w.loop();
			await first.start();
			const { rec } = await claimAndLaunch(first);
			first.stop();
			const { attempt, ...legacy } = saved(first);
			for (const left of [{ ...saved(first), attempt: { ...attempt, host: "elsewhere" } }, { ...saved(first), attempt: { ...attempt, target: Object.fromEntries(Object.keys(attempt.target).map((k) => [k, "elsewhere"])) } }, legacy]) {
				rewrite(w, left);
				const next = await restart(w);
				expect(saved(next)).toMatchObject({ state: "blocked", reason: expect.stringContaining("this loop can't adopt it") });
				expect([w.releases(), w.hostWorld.closed().length, w.hostWorld.launches()]).toEqual([0, 0, 1]);
				next.stop();
			}
			expect(rec.attempt.launchToken).toBe(attempt.launchToken);
		});
	});
}
