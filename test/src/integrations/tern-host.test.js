// The Tern host's launch recovery (src/integrations/tern-host.ts) under src/loop/runs.ts, on a fake tern: what tern made
// for a launch is known only by its launch token, so a shell at the worktree is never adopted, closed, renamed or
// followed, and a launch whose outcome is unknown (a timeout, a failed inspect, a tab that won't close, several tabs
// carrying the token) is never launched again or given back.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { claimAndLaunch, lifecycleWorld } from "../../support/host-lifecycle.js";
import { ternHostWorld } from "../../support/tern-host-world.js";

async function setup(opts) {
	const tern = ternHostWorld("loop", opts), w = lifecycleWorld(tern), loop = w.loop();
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
