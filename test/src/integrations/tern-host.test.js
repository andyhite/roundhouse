// The Tern host's launch recovery (src/integrations/tern-host.ts) under src/loop/runs.ts, on a fake tern: what tern made
// for a launch is known only by its launch token, so a shell at the worktree is never adopted, closed, renamed or
// followed, and a launch whose outcome is unknown (a timeout, a failed inspect, a tab that won't close, several tabs
// carrying the token) is never launched again or given back.
import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { claimAndLaunch, lifecycleWorld } from "../../support/host-lifecycle.js";
import { reachesTarget } from "../../../src/integrations/tern-host.ts";
import { ternHostWorld } from "../../support/tern-host-world.js";

async function setup(opts) {
	const tern = ternHostWorld(opts?.name ?? "loop", opts), w = lifecycleWorld(tern), loop = w.loop();
	await loop.start();
	return { tern, w, loop, wt: join(w.dir, "wt", "g1") };
}
const news = (tern) => tern.commands().filter((c) => c[0] === "new").length;
// Every close, rename or wait the host ran on block id.
const touched = (tern, id) => tern.commands().filter((c) => ["close", "rename", "wait"].includes(c[0]) && c[1] === id);

describe("Tern host launch recovery", () => {
	test("a shell opened at the worktree while tern refuses the tab is never closed, renamed or followed; only the tab carrying the token is closed", async () => {
		for (const made of [0, 1]) {
			const { tern, w, loop, wt } = await setup();
			tern.refuseNext({ shellAt: wt, made });
			const { rec, launched } = await claimAndLaunch(loop);
			expect(launched).toBe(false); // proven not running: the fill gives the claim back
			expect(rec.tab).toBeNull();
			expect(touched(tern, "101")).toEqual([]);
			expect(tern.closed()).toEqual(made ? ["102"] : []);
			expect(news(tern)).toBe(1);
			expect(w.kata.issue.owner).toBe("generator");
			loop.stop();
		}
	});

	test("a session another maker won, with a shell at the worktree: the shell is never adopted; a tab carrying the token is, else one new tab", async () => {
		for (const made of [0, 1]) {
			const { tern, w, loop, wt } = await setup({ session: false });
			tern.refuseNext({ exists: true, shellAt: wt, made });
			const { rec, launched } = await claimAndLaunch(loop);
			expect(launched).toBe(true);
			expect(rec.tab).toBe("102");
			expect(touched(tern, "101")).toEqual([]);
			expect([news(tern), tern.launches(), w.releases()]).toEqual([made ? 1 : 2, 1, 0]);
			loop.stop();
		}
	});

	test("two tabs carrying the token after a refused session (multiple matches) are blocked: neither adopted, closed or followed, nothing launched again, the claim kept", async () => {
		const { tern, w, loop } = await setup({ session: false });
		tern.refuseNext({ exists: true, made: 2 });
		const { rec, launched } = await claimAndLaunch(loop);
		expect(launched).toBe("keep");
		expect(rec).toMatchObject({ state: "blocked", tab: null, reason: expect.stringContaining("all carry its launch token") });
		expect([...touched(tern, "101"), ...touched(tern, "102")]).toEqual([]);
		expect([news(tern), tern.launches(), w.releases(), w.kata.issue.owner]).toEqual([1, 2, 0, "generator"]);
		loop.stop();
	});

	test("a timeout while making the session is never followed by another tern new: blocked with the claim kept until its tab shows", async () => {
		const { tern, w, loop, wt } = await setup({ session: false });
		tern.shell(wt);
		tern.timeoutNext(false);
		const { rec, launched } = await claimAndLaunch(loop);
		expect(launched).toBe("keep");
		expect(rec).toMatchObject({ state: "blocked", reason: expect.stringContaining("timed out launching it") });
		expect(touched(tern, "101")).toEqual([]);
		expect([news(tern), tern.launches(), w.releases(), w.kata.issue.owner]).toEqual([1, 0, 0, "generator"]);
		loop.stop();
	});

	test("a refused launch tern then can't be asked about is unknown, not a failure: blocked with nothing closed, or the token's tab adopted once tern answers", async () => {
		for (const fails of [2, 1]) {
			const { tern, w, loop, wt } = await setup();
			tern.shell(wt);
			tern.refuseNext({ made: 1 });
			tern.failInspect(fails);
			const { rec, launched } = await claimAndLaunch(loop);
			if (fails === 2) {
				expect(launched).toBe("keep");
				expect(rec).toMatchObject({ state: "blocked", reason: expect.stringContaining("can't tell whether it launched it") });
				expect(tern.closed()).toEqual([]);
			} else {
				expect(launched).toBe(true);
				expect(rec).toMatchObject({ state: "running", tab: "102" });
				expect(rec.notes.at(-1)).toContain("outcome was unknown");
			}
			expect(touched(tern, "101")).toEqual([]);
			expect([news(tern), tern.launches(), w.releases(), w.kata.issue.owner]).toEqual([1, 1, 0, "generator"]);
			loop.stop();
		}
	});

	test("a tab carrying the token that won't close after a refused launch is adopted, never given back with its omp running", async () => {
		const { tern, w, loop } = await setup();
		tern.refuseNext({ made: 1 });
		tern.failClose("101");
		const { rec, launched } = await claimAndLaunch(loop);
		expect(launched).toBe(true);
		expect(rec).toMatchObject({ state: "running", tab: "101" });
		expect([news(tern), tern.launches(), tern.closed(), w.releases()]).toEqual([1, 1, [], 0]);
		loop.stop();
	});
});

// A loop that stopped with g1's session in tab 101: the next loop's world, before it starts. state rewrites the saved
// record (running, or launching: stopped before it saved running); opts are ternHostWorld's.
async function stopped(state = "running", opts) {
	const { tern, w, loop } = await setup(opts);
	const { rec } = await claimAndLaunch(loop);
	loop.stop();
	if (state === "launching") writeFileSync(join(w.dir, "runs", `${rec.runId}.json`), JSON.stringify({ ...loop.records()[0], state }));
	return { tern, w, rec };
}
const recovered = async (w, next) => { await next.runs.recover(next.records()); return next.records().find((r) => r.id === "g1"); };
const rounds = async (w) => { for (let i = 0; i < 5; i++) { w.time.advance(); await w.until(() => true, ""); } };
// Every close, rename or wait on block id since the first n tern commands.
const touchedSince = (tern, n, id) => tern.commands().slice(n).filter((c) => ["close", "rename", "wait"].includes(c[0]) && c[1] === id);

describe("Tern host recovery of a saved tab", () => {
	test("a reused id the view knows only from pane_spawned is read afresh: a shell there blocks the run, running or launching, never waited on, closed or finalized", async () => {
		for (const state of ["running", "launching"]) {
			const { tern, w, rec } = await stopped(state);
			const next = w.loop();
			await next.start();
			tern.respawn(rec.tab);
			await w.until(() => next.host.view().block(rec.tab) && !("args" in next.host.view().block(rec.tab)), "the view's pane_spawned stub");
			const n = tern.commands().length;
			expect(await recovered(w, next)).toMatchObject({ state: "blocked", reason: expect.stringContaining("doesn't show this run's launch token") });
			expect(tern.commands().slice(n).some((c) => c[0] === "inspect")).toBe(true);
			w.kata.handOff(true);
			tern.exit(rec.tab, 0);
			await rounds(w);
			expect(touchedSince(tern, n, rec.tab)).toEqual([]);
			expect([news(tern), w.releases(), w.logged().length, next.running.size, w.kata.issue.owner]).toEqual([1, 0, 0, 0, "generator"]);
			next.stop();
		}
	});

	test("with the view lost (its read failed), recovery asks tern afresh: a tokenless shell is blocked, the run's own tab followed and finalized once, running or launching", async () => {
		for (const [state, shell] of [["running", true], ["running", false], ["launching", true], ["launching", false]]) {
			const { tern, w, rec } = await stopped(state);
			if (shell) tern.shellIn(rec.tab);
			tern.failInspect(1);
			const next = w.loop();
			await next.start();
			expect(next.host.view().known()).toBe(false);
			const n = tern.commands().length;
			const left = await recovered(w, next);
			w.kata.handOff();
			tern.exit(rec.tab, 0);
			if (shell) {
				expect(left).toMatchObject({ state: "blocked", reason: expect.stringContaining("doesn't show this run's launch token") });
				await rounds(w);
				expect(touchedSince(tern, n, rec.tab)).toEqual([]);
				expect([w.releases(), w.logged().length]).toEqual([0, 0]);
			} else {
				await w.until(() => w.logged().length === 1, "the run's finalization");
				expect([w.releases(), tern.closed()]).toEqual([1, [rec.tab]]);
			}
			expect(news(tern)).toBe(1);
			next.stop();
		}
	});

	test("while tern can't be asked a running run holds its claim and is never waited on; once tern answers, a shell in its tab is blocked and its own tab finalized once", async () => {
		for (const shell of [true, false]) {
			const { tern, w, rec } = await stopped();
			tern.lose();
			const next = w.loop();
			await next.start();
			const n = tern.commands().length;
			await next.runs.recover(next.records());
			await rounds(w);
			expect(next.running.get(rec.runId)?.state).toBe("running");
			expect(next.feed.filter((l) => l.includes("isn't followed until tern shows it"))).toHaveLength(1);
			expect(touchedSince(tern, n, rec.tab)).toEqual([]);
			if (shell) tern.shellIn(rec.tab);
			w.kata.handOff();
			tern.exit(rec.tab, 0);
			tern.restore();
			if (shell) {
				await w.until(() => next.records()[0]?.state === "blocked", "the run blocked");
				await rounds(w);
				expect(touchedSince(tern, n, rec.tab)).toEqual([]);
				expect([w.releases(), w.logged().length, next.running.size]).toEqual([0, 0, 0]);
			} else {
				await w.until(() => w.logged().length === 1, "the run's finalization");
				expect(w.releases()).toBe(1);
			}
			expect(news(tern)).toBe(1);
			next.stop();
		}
	});

	test("a tab Tern restored without its env is the run's by its harness's marks (omp: overlay and session): followed, and its exit finalizes once", async () => {
		const { tern, w, rec } = await stopped();
		tern.restoreBare(rec.tab);
		const next = w.loop();
		await next.start();
		await next.runs.recover(next.records());
		expect(next.running.get(rec.runId)?.state).toBe("running");
		w.kata.handOff();
		tern.exit(rec.tab, 0);
		await w.until(() => w.logged().length === 1, "the run's finalization");
		expect([news(tern), w.releases(), tern.closed()]).toEqual([1, 1, [rec.tab]]);
		next.stop();
	});
});

// docs/standalone/parking.md#telling-the-states-apart: what the host does on each.
describe("Tern host targeting and the states it tells apart", () => {
	test("every tern call names the host's window key, never left to the pane the loop started in; the attempt names that instance", async () => {
		const { tern, loop } = await setup({ window: "2" });
		const { rec, launched } = await claimAndLaunch(loop);
		expect(launched).toBe(true);
		expect(tern.commands().length).toBeGreaterThan(2);
		expect(tern.commands().filter((c) => !c.includes("--window") || c[c.indexOf("--window") + 1] !== "2")).toEqual([]);
		expect(rec.attempt).toMatchObject({ instance: "loop (window 2)", target: { window: "2", daemon: null } });
		const at = (target) => loop.host.reaches({ instance: "x", target });
		expect([at({ window: "2", daemon: null }), at({ window: "", daemon: null }), at({ window: "3", daemon: null }), at({ window: "2", daemon: "/tmp/other.sock" })]).toEqual([true, false, false, null]);
		loop.stop();
	});

	test("an unavailable daemon at launch made nothing: the launch waits for Tern (not blocked, the claim given back by fill) and goes on once Tern runs again", async () => {
		const { tern, w, loop } = await setup();
		tern.lose();
		const { rec, launched } = await claimAndLaunch(loop);
		expect(launched).toBe(false);
		expect(rec.state).not.toBe("blocked");
		expect(loop.feed.filter((l) => l.includes("Waiting for Tern: Tern's session daemon isn't running (tern new: no Tern is running"))).toHaveLength(1);
		expect([loop.pending.size, tern.launches(), loop.host.ready()]).toEqual([0, 0, null]);
		tern.restore();
		await w.until(() => loop.host.ready() === true, "the view reading Tern again");
		loop.runs.checkWindow();
		expect(loop.feed.at(-1)).toContain("Tern is running again: launching again");
		loop.stop();
	});

	test("a missing window (none has the host's key) made nothing: the launch waits for that window, not for Tern, until it opens", async () => {
		const { tern, w, loop } = await setup({ window: "2" });
		tern.closeWindow();
		await w.until(() => loop.host.view().windows("2") === 0, "the window gone from the view");
		const { rec, launched } = await claimAndLaunch(loop);
		expect(launched).toBe(false);
		expect(rec.state).not.toBe("blocked");
		expect(loop.feed.filter((l) => l.includes("Waiting for Tern window 2: Tern can't open a tab while no window has key 2"))).toHaveLength(1);
		expect([loop.pending.size, tern.launches(), loop.host.ready()]).toEqual([0, 0, false]);
		tern.openWindow();
		await w.until(() => loop.host.ready() === true, "the window back in the view");
		loop.stop();
	});

	test("a dead pane (closed) reads as gone: its exit is -1 and closing it again is done, not a failure; a refusal still throws", async () => {
		const { tern, loop } = await setup();
		const { rec } = await claimAndLaunch(loop);
		await loop.host.close(rec.tab);
		expect(await loop.host.presence(rec.tab, { token: rec.attempt.launchToken, marks: [] })).toBe("gone");
		expect(await loop.host.exit(rec)).toBe(-1);
		await loop.host.close(rec.tab);
		await loop.host.abandon(rec.tab, "g1");
		expect(loop.alerts).toEqual([]);
		const other = tern.shell("/elsewhere");
		tern.failClose(other);
		await expect(loop.host.close(other)).rejects.toThrow("the block is busy");
		loop.stop();
	});

	test("a worker parked by hand is still its run's: followed and finalized once; one at the worktree with another token is named, never adopted", async () => {
		const { tern, w, rec } = await stopped();
		tern.park(rec.tab);
		const next = w.loop();
		await next.start();
		expect(next.host.view().block(rec.tab)).toMatchObject({ session: null });
		await next.runs.recover(next.records());
		expect(next.running.get(rec.runId)?.state).toBe("running");
		w.kata.handOff();
		tern.exit(rec.tab, 0);
		await w.until(() => w.logged().length === 1, "the parked run's finalization");
		next.stop();

		const again = await stopped();
		again.tern.park(again.rec.tab);
		writeFileSync(join(again.w.dir, "runs", `${again.rec.runId}.json`), JSON.stringify({ ...again.rec, state: "launching", tab: null, attempt: { ...again.rec.attempt, launchToken: "this-attempt" } }));
		const third = again.w.loop();
		await third.start();
		expect(await recovered(again.w, third)).toMatchObject({ state: "blocked", reason: expect.stringContaining(`tab ${again.rec.tab} in session loop is at its worktree`) });
		expect(again.tern.closed()).toEqual([]);
		third.stop();
	});
});

// docs/loop.md#following-tern: a run records the window key and daemon socket it launched on (Attempt.target), apart from
// the session's name, and only a loop on both adopts it; one that can't tell adopts it only once its tab shows its token.
describe("Tern host recovery identity", () => {
	// The next loop (retargeted: to) recovers g1 left running in tab 101; what it left and what tern did since. hide: its
	// tab is out of the next loop's sight; legacy: the record is rewritten as from before targets (its instance alone).
	async function recoverAs(from, to, { hide = false, legacy = false } = {}) {
		const { tern, w, rec } = await stopped("running", from);
		if (legacy) { const { target, ...attempt } = rec.attempt; writeFileSync(join(w.dir, "runs", `${rec.runId}.json`), JSON.stringify({ ...rec, attempt })); }
		if (hide) tern.hide(rec.tab);
		if (to) tern.retarget(to);
		const next = w.loop();
		await next.start();
		const n = tern.commands().length, left = await recovered(w, next);
		return { tern, w, rec, next, left, since: () => touchedSince(tern, n, rec.tab) };
	}
	// A run whose loop refused or blocked it: its tab exits, and nothing of it is waited on, closed, released or finalized.
	async function untouched({ tern, w, rec, next, left, since }, reason) {
		expect(left).toMatchObject({ state: "blocked", reason: expect.stringContaining(reason) });
		w.kata.handOff();
		if (!tern.closed().includes(rec.tab)) tern.exit(rec.tab, 0);
		await rounds(w);
		expect([since(), tern.closed(), w.releases(), w.logged().length, w.kata.issue.owner]).toEqual([[], [], 0, 0, "generator"]);
		next.stop();
	}
	async function finalized({ tern, w, rec, next, left }) {
		expect(left.state).toBe("running");
		w.kata.handOff();
		tern.exit(rec.tab, 0);
		await w.until(() => w.logged().length === 1, "the run's finalization");
		expect([w.releases(), tern.closed(), news(tern)]).toEqual([1, [rec.tab], 1]);
		next.stop();
	}

	test("a session named like a window suffix on the first window is its own: its loop adopts it, renamed or not; a loop on key 2 refuses it", async () => {
		const from = { name: "Build (window 2)" };
		const own = await recoverAs(from);
		expect(own.rec.attempt).toMatchObject({ instance: "Build (window 2)", target: { window: "", daemon: null } });
		await finalized(own);
		await finalized(await recoverAs(from, { session: "Build renamed" }));
		await untouched(await recoverAs(from, { session: "Build", window: "2" }), "doesn't reach");
	});

	test("first and non-first keys: a run is adopted only by a loop on its own key", async () => {
		for (const [a, b] of [["", "2"], ["2", ""], ["2", "3"]]) await untouched(await recoverAs({ window: a }, { window: b }), "doesn't reach");
		await finalized(await recoverAs({ window: "2" }, { session: "renamed" }));
	});

	test("two daemons with the same key: a run on one is refused on the other, even where its tab reads gone; the same socket after a daemon restart adopts it", async () => {
		const from = { window: "2", daemon: "/tmp/a.sock" };
		const other = await recoverAs(from, { daemon: "/tmp/b.sock" }, { hide: true });
		expect(other.rec.attempt.target).toEqual({ window: "2", daemon: "/tmp/a.sock" });
		await untouched(other, "doesn't reach");
		const { tern, w, rec } = await stopped("running", from);
		tern.lose(); // the daemon restarts: the same socket, another pid
		tern.restore();
		const next = w.loop();
		await next.start();
		await finalized({ tern, w, rec, next, left: await recovered(w, next) });
	});

	test("a target it can't tell (a daemon named on one side only, or a run from before targets): adopted while its tab shows its token, blocked when the tab reads gone", async () => {
		// unnamed, then named: the daemon may be the same; a pre-target "loop (window 2)" may be session "loop (window 2)" on the first window
		for (const [from, to, legacy] of [[{ window: "2" }, { daemon: "/tmp/a.sock" }, false], [{ window: "2", daemon: "/tmp/a.sock" }, null, true], [{}, null, true]]) {
			await finalized(await recoverAs(from, to, { legacy }));
			await untouched(await recoverAs(from, to, { legacy, hide: true }), "isn't proof its session ended");
		}
		expect(reachesTarget("", null, { instance: "loop (window 2)" })).toBeNull();
		expect(reachesTarget("3", null, { instance: "loop (window 2)" })).toBe(false);
		expect(reachesTarget("2", null, { instance: "loop" })).toBe(false);
	});
});
