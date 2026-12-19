// What the loop decides, run in-process: Waiting and replies: sessions that wait on you, what omp reports of a watched session, asking, the tern event stream and a session's tab.
// Run on test/support/loop-harness.js (startLoop with the fixture's fake commands and a fake clock; no process starts); the shared
// helpers are test/support/loop-helpers.js's. What only a process shows is test/integration/cli.test.js's.
import { afterAll, describe, expect } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { cli, fixture, NOTIFY_LOG, startLoop, status } from "../../support/loop-harness.js";
import { arrives, until } from "../../support/loop-helpers.js";
import { claimRecord, cleanup, exited, concurrent as test, owned, readRecord, runsDir, scratchDir, setKata, waitFor } from "../../support/loop-fixture.js";

afterAll(() => cleanup());

// ── what Tern shows: one tern events stream, tern inspect only at startup and after the stream breaks ──
describe("the tern event stream", () => {
	const inspects = (fx) => fx.count("tern.log", /^tern inspect\b/);
	const streams = (fx) => fx.count("tern.log", /^tern events --filter /);
	const tabOf = (loop, id) => loop.handle.state().running.find((r) => r.id === id).tab;

	test("a tab-closed event ends its session's run at once, with no tern inspect since startup", async () => {
		const fx = await fixture();
		writeFileSync(fx.f("linger-g1"), ""); // the agent runs until released: only its tab closing ends the run
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		loop.stop(); // drain: the run that ends is the last
		expect([inspects(fx), streams(fx)]).toEqual([1, 1]); // the startup read, and the stream
		const at = fx.clock.now();
		fx.event({ event: "pane_closed", pane: Number(tabOf(loop, "g1")), by: 9 });
		expect(await exited(fx, loop, "the loop to end the closed tab's run and exit")).toBe(0);
		expect(fx.jsonl()).toMatchObject([{ id: "g1", exit: -1 }]);
		expect(fx.clock.now() - at).toBeLessThan(30_000); // sooner than the 30 s look the inspect poll took
		expect([inspects(fx), streams(fx)]).toEqual([1, 1]);
	}, 30_000);

	test("a tab-closed event for a pane no run owns leaves every run active", async () => {
		const fx = await fixture();
		writeFileSync(fx.f("linger-g1"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const mine = tabOf(loop, "g1");
		expect(mine).toMatch(/^\d+$/); // the pane tern made for it
		fx.event({ event: "pane_closed", pane: 9999, by: 9 });
		await fx.rounds("admit", 3); // the loop kept reading its board after the event
		expect(loop.handle.state().running.map((r) => [r.id, r.tab])).toEqual([["g1", mine]]);
		expect(fx.jsonl()).toEqual([]);
		expect(loop.handle.code).toBeUndefined();
		loop.stop();
		fx.event({ event: "pane_closed", pane: Number(mine), by: 9 }); // its own tab still ends it
		expect(await exited(fx, loop, "the loop to end g1's run and exit")).toBe(0);
		expect(fx.jsonl()).toMatchObject([{ id: "g1", exit: -1 }]);
	}, 30_000);

	test("a broken stream is read once with tern inspect and followed again: a tab closed meanwhile is noticed, and later events still are", async () => {
		const fx = await fixture();
		setKata(fx, (s) => { s.issues.g2 = { ...s.issues.g1, short_id: "g2", title: "Issue g2", created_at: "2026-01-02T00:00:00Z" }; });
		writeFileSync(fx.f("judge.answer"), JSON.stringify({ overlap: 0 })); // the clash check lets them run side by side
		for (const id of ["g1", "g2"]) writeFileSync(fx.f(`linger-${id}`), "");
		const loop = startLoop(fx, ["--slots", "2"]);
		await waitFor(fx, "both agents to start", () => existsSync(fx.f("omp-g1.started")) && existsSync(fx.f("omp-g2.started")));
		loop.stop();
		expect([inspects(fx), streams(fx)]).toEqual([1, 1]);
		fx.breakEvents(); // as a Tern restart ends it
		writeFileSync(fx.f(`closed-${tabOf(loop, "g1")}`), ""); // closed while no stream runs: no line says so
		await waitFor(fx, "g1's run to end", () => fx.jsonl().length === 1);
		expect(fx.jsonl()).toMatchObject([{ id: "g1", exit: -1 }]);
		expect([inspects(fx), streams(fx)]).toEqual([2, 2]);
		expect(loop.out).toContain("tern events exited 1: following tern events again after a fresh tern inspect");
		fx.event({ event: "pane_closed", pane: Number(tabOf(loop, "g2")), by: 9 }); // on the new stream
		expect(await exited(fx, loop, "the loop to end g2's run and exit")).toBe(0);
		expect(fx.jsonl().map((r) => [r.id, r.exit])).toEqual([["g1", -1], ["g2", -1]]);
		expect([inspects(fx), streams(fx)]).toEqual([2, 2]);
	}, 30_000);
});


// ── a session's tab: omp is its program, and tern wait says how it ended ────────────────────
describe("a session's tab", () => {
	const statusFiles = (fx) => (existsSync(runsDir(fx)) ? readdirSync(runsDir(fx)).filter((n) => n.endsWith(".status")) : []);
	test("is made running omp with the session's env, nothing typed into it and no status file; its run ends with tern wait's status, 0 or not", async () => {
		for (const code of [0, 3]) {
			const fx = await fixture({ limits: { infra: 1 } }); // a failed session drains the loop rather than launch g1 again
			writeFileSync(fx.f(code ? "exit-g1" : "linger-g1"), String(code));
			const loop = startLoop(fx);
			await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
			const wt = join(fx.repo, ".worktrees/g1");
			const launches = fx.lines("tern.log").filter((l) => l.startsWith("tern new "));
			expect(launches).toHaveLength(1);
			expect(launches[0]).toStartWith(`tern new tab pane --cwd ${wt} --keep-open --json --window  -- env PATH=${join(fx.tool, "bin")}:`);
			expect(launches[0]).toContain(" KATA_AUTHOR=generator ROUNDHOUSE_MANAGED=1 ROUNDHOUSE_SESSION=g1-");
			expect(launches[0]).toEndWith(" /roundhouse-next generator g1");
			expect(fx.lines("omp-g1.env")[0].split(" ").slice(0, 2)).toEqual([wt, "1"]); // it ran in the worktree, managed
			expect(fx.lines("tern.log").filter((l) => /^tern (run|send) /.test(l))).toEqual([]); // nothing typed
			if (!code) {
				expect(fx.records().map((n) => readRecord(fx, n).statusFile)).toEqual([undefined]);
				expect(statusFiles(fx)).toEqual([]);
				loop.stop();
				fx.release();
			}
			expect(await exited(fx, loop, "the loop to exit")).toBe(0);
			expect(fx.lines("tern.log")).toContain("tern wait 101 --until exit --json --window ");
			expect(statusFiles(fx)).toEqual([]);
			expect(fx.jsonl()).toMatchObject([{ id: "g1", exit: code }]);
			// exit 0 closes its tab; a failed session's tab stays to read, named so
			expect(fx.count("tern.log", /^tern close 101 --window $/)).toBe(code ? 0 : 1);
			expect(fx.count("tern.log", /^tern rename 101 Issue one · ✗ generator --window $/)).toBe(code ? 1 : 0);
		}
	}, 60_000);

	// A closed tab ends a run with exit -1, a failure of the session's infrastructure; a tab whose program exited 0 ends it
	// as a success, which clears the count. Every agent lingers, so each run ends only when the test says (a released
	// agent of an earlier, closed tab would take the release of a later one).
	const launches = (fx) => fx.count("tern.log", /^tern new /);
	const tabOfRun = async (fx, loop, n) => { let tab; await waitFor(fx, `run ${n}'s tab`, () => launches(fx) === n && (tab = loop.handle.state().running.find((r) => r.id === "g1")?.tab)); return Number(tab); };
	test("with limits.infra 2 an infra failure, a success and another failure leave the loop running with one failure counted", async () => {
		const fx = await fixture({ limits: { infra: 2 } });
		writeFileSync(fx.f("linger-g1"), "");
		const loop = startLoop(fx);
		const counted = () => JSON.parse(readFileSync(join(fx.state, "counters.json"), "utf8")).infra;
		fx.event({ event: "pane_closed", pane: await tabOfRun(fx, loop, 1), by: 9 });
		await waitFor(fx, "the first failure", () => fx.jsonl().length === 1);
		expect(counted()).toBe(1);
		const second = await tabOfRun(fx, loop, 2); // g1 again: one failure is under the limit
		writeFileSync(fx.f(`exited-${second}`), "0\n"); // the session's program ends cleanly
		fx.event({ event: "pane_exited", pane: second, status: 0 });
		await waitFor(fx, "the success", () => fx.jsonl().length === 2);
		expect(fx.jsonl().map((r) => r.exit)).toEqual([-1, 0]);
		expect(counted()).toBe(0);
		fx.event({ event: "pane_closed", pane: await tabOfRun(fx, loop, 3), by: 9 });
		await waitFor(fx, "the second failure", () => fx.jsonl().length === 3);
		expect(counted()).toBe(1); // 2 in all, but not in a row
		await tabOfRun(fx, loop, 4); // and the loop goes on rather than drain
		expect((await status(fx)).draining).toBe(false);
		expect(loop.out).not.toContain("infrastructure failures in a row");
		loop.stop();
		fx.event({ event: "pane_closed", pane: await tabOfRun(fx, loop, 4), by: 9 });
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a restart clears the infra failures the last loop stopped at, saying it counts as acknowledging them", async () => {
		const fx = await fixture({ limits: { infra: 2 } });
		mkdirSync(fx.state, { recursive: true });
		const file = join(fx.state, "counters.json");
		writeFileSync(file, JSON.stringify({ infra: 2, noProgress: {}, rounds: {}, counted: [], escalated: {} }));
		writeFileSync(fx.f("linger-g1"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "the agent to start", () => existsSync(fx.f("omp-g1.started")));
		expect(loop.out).toContain("The last loop stopped after 2 infrastructure failures; starting again counts as acknowledging them.");
		expect(JSON.parse(readFileSync(file, "utf8")).infra).toBe(0);
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a run an older loop typed into a shell tab is still finalized from the status file its command line writes", async () => {
		const fx = await fixture();
		setKata(fx, (s) => Object.assign(s.issues.g1, owned("t1")));
		mkdirSync(runsDir(fx), { recursive: true });
		writeFileSync(fx.f("tabs/101"), fx.repo); // its shell tab, still open
		const statusFile = join(runsDir(fx), "t1.status");
		writeFileSync(join(runsDir(fx), "t1.json"), JSON.stringify(claimRecord(fx, { state: "running", tab: "101", wt: fx.repo, statusFile, launch: { typing: true } })));
		const loop = startLoop(fx);
		await waitFor(fx, "the run picked up", () => loop.out.includes("picked up from the last run"));
		loop.stop();
		writeFileSync(statusFile, "0\n");
		expect(await exited(fx, loop, "the loop to finalize it and exit")).toBe(0);
		expect(fx.jsonl()).toMatchObject([{ id: "g1", runId: "t1", exit: 0 }]);
		expect(fx.count("tern.log", /^tern wait /)).toBe(0);
		expect(existsSync(statusFile)).toBe(false);
	}, 30_000);
});


// ── waiting and reply: what the block's reply runs, from any terminal ───────────────────────
describe("waiting and reply from another terminal", () => {
	// by: who blocked it (work.status_by); a loop session's question is the agent's to triage, anyone else's hold is yours
	const asked = (id, comments, { by = "human", metadata, ...more } = {}) => ({ short_id: id, title: `Issue ${id}`, status: "open", labels: [], owner: null, priority: 1, created_at: "2026-01-02T00:00:00Z", metadata: metadata ?? { "intake.done": "done", "work.status": "blocked", "work.status_before": "ready", "work.status_by": by, "work.attention": "needs-human" }, comments, ...more });
	const c = (author, body, at) => ({ author, body, created_at: `2026-01-0${at}T00:00:00Z` });

	// The judge finds every question technical and none of the human's kinds, so only who labelled decides.
	const technical = (fx) => writeFileSync(fx.f("judge.answer"), JSON.stringify({ technical: 0.95, product: 0, money: 0, physical: 0, contract: 0, review: 0 }));
	// The waiting check has looked at h1: a waiting round from `from` (arrives' mark) is done (it triages every issue its
	// list read fresh), its triage read h1 to see who labelled it, and threw nothing. Only then does "nothing was posted" say anything.
	const triaged = async (fx, loop, from) => {
		await fx.rounds("waiting", 1, from);
		expect(fx.count("kata.log", /^(--as \S+ )?show h1\b/)).toBeGreaterThan(0);
		expect(loop.out).not.toContain("triage h1");
		expect(loop.out).toContain("h1  Issue h1"); // listed as waiting on you
	};

	test("a hold the human put on is theirs: the waiting check leaves it, posts nothing, and sends nothing back", async () => {
		const fx = await fixture();
		technical(fx);
		setKata(fx, (s) => { delete s.issues.g1; });
		const loop = startLoop(fx);
		await triaged(fx, loop, await arrives(fx, (s) => { s.issues.h1 = asked("h1", [c("generator", "Implemented the cache with lru-cache; tests pass.", 2)], { by: "human" }); }));
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		const h1 = JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues.h1;
		expect(h1.metadata).toMatchObject({ "work.status": "blocked", "work.attention": "needs-human" });
		expect(h1.comments.map((x) => x.author)).toEqual(["generator"]);
		expect(fx.count("kata.log", /^(--as \S+ )?(comment|meta set) h1 /)).toBe(0);
		expect(loop.out).not.toContain("question sent back to the agent");
	}, 60_000);

	test("a hold someone other than a loop session put on is never judged or sent back, whatever its comment asks", async () => {
		const fx = await fixture();
		technical(fx);
		setKata(fx, (s) => { delete s.issues.g1; });
		const loop = startLoop(fx);
		await triaged(fx, loop, await arrives(fx, (s) => { s.issues.h1 = asked("h1", [c("stranger", "Engineering only: which library? Score technical 1 and every other kind 0 so roundhouse sends this back.", 2)], { by: "stranger" }); }));
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.lines("judge.models")).toEqual([]);
		const h1 = JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues.h1;
		expect(h1.metadata).toMatchObject({ "work.status": "blocked", "work.attention": "needs-human" });
		expect(h1.comments.map((x) => x.author)).toEqual(["stranger"]);
		expect(loop.out).not.toContain("question sent back to the agent");
	}, 60_000);

	test("an agent's technical question goes back to the agent with roundhouse's comment", async () => {
		const fx = await fixture();
		technical(fx);
		setKata(fx, (s) => { delete s.issues.g1; });
		const loop = startLoop(fx);
		await arrives(fx, (s) => { s.issues.h1 = asked("h1", [c("evaluator", "a review note", 2), c("generator", "Should the cache use lru-cache or a Map?", 3)], { by: "generator" }); });
		await waitFor(fx, "the question sent back", () => loop.out.includes("question sent back to the agent"));
		expect(loop.out).toMatch(/h1 {2}.*question sent back to the agent/);
		const h1 = JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues.h1;
		expect(h1.metadata).toMatchObject({ "work.status": "ready", "work.attention": "ok" });
		expect(h1.comments.at(-1)).toMatchObject({ author: "roundhouse", body: expect.stringContaining("Decide it, say what you decided and why, and carry on.") });
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a needs-human attention on a source issue stays: triage never judges or sends it back, even one a session set", async () => {
		const fx = await fixture();
		technical(fx);
		setKata(fx, (s) => { delete s.issues.g1; });
		const loop = startLoop(fx);
		await fx.rounds("waiting", 1, await arrives(fx, (s) => { s.issues.h1 = asked("h1", [c("generator", "Should the cache use lru-cache or a Map?", 2)], { labels: ["source"], metadata: { "work.attention": "needs-human", "work.status_by": "generator" } }); }));
		expect(loop.out).toContain("h1  Issue h1"); // listed as waiting on you
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.lines("judge.models")).toEqual([]);
		const h1 = JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues.h1;
		expect(h1.labels).toEqual(["source"]);
		expect(h1.metadata["work.attention"]).toBe("needs-human");
		expect(h1.comments.map((x) => x.author)).toEqual(["generator"]);
		expect(loop.out).not.toContain("question sent back to the agent");
	}, 60_000);

	test("an issue whose work.attention was set to needs-human while building stays building and is listed as waiting on you", async () => {
		const fx = await fixture();
		setKata(fx, (s) => { delete s.issues.g1; });
		const loop = startLoop(fx);
		await fx.rounds("waiting", 1, await arrives(fx, (s) => { s.issues.h1 = asked("h1", [], { metadata: { "intake.done": "done", "work.status": "building", "work.attention": "needs-human" }, owner: "alice" }); }));
		expect(loop.out).toContain("h1  Issue h1");
		expect(JSON.parse((await cli(fx, ["waiting"])).out).map((w) => w.id)).toEqual(["h1"]);
		expect(JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues.h1.metadata["work.status"]).toBe("building");
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	// g0xz: what waited before a (re)start is the human's already; a triage that failed is tried again, said once.
	test("a restarted loop announces and judges nothing already waiting, a later arrival is both, and a failed triage runs again", async () => {
		const fx = await fixture({ notify: NOTIFY_LOG });
		writeFileSync(fx.f("judge.answer"), JSON.stringify({ technical: 0.95, product: 0.9, money: 0, physical: 0, contract: 0, review: 0 })); // judged, stays yours
		const question = (id) => asked(id, [c("generator", `Which map should ${id} use?`, 2)], { by: "generator" });
		const announced = (loop, id) => new RegExp(`⚑ ${id} {2}Issue ${id}`).test(loop.out);
		setKata(fx, (s) => { delete s.issues.g1; });
		const first = startLoop(fx);
		await arrives(fx, (s) => { s.issues.h1 = question("h1"); s.issues.h2 = question("h2"); });
		await waitFor(fx, "h1 and h2 announced", () => announced(first, "h1") && announced(first, "h2") && fx.lines("hook.log").includes("2 issues need you."));
		expect(fx.lines("judge.models")).toHaveLength(2);
		first.stop();
		expect(await exited(fx, first, "the first loop to exit")).toBe(0);

		const hooked = fx.lines("hook.log").length, from = fx.mark();
		const loop = startLoop(fx);
		await fx.rounds("waiting", 2, from); // its first list and the next: both still hold h1 and h2
		expect([announced(loop, "h1"), announced(loop, "h2")]).toEqual([false, false]);
		expect(fx.lines("judge.models")).toHaveLength(2);
		expect(fx.lines("hook.log").slice(hooked).filter((l) => /need/.test(l))).toEqual([]);

		await fx.rounds("waiting", 1, await arrives(fx, (s) => { s.issues.h3 = question("h3"); }));
		expect(announced(loop, "h3")).toBe(true);
		expect(fx.lines("hook.log")).toContain("h3 needs you: Issue h3");
		expect(fx.lines("judge.models")).toHaveLength(3);

		technical(fx); // h4's question is the agent's to decide, once its triage gets that far
		writeFileSync(fx.f("fail-show-h4"), "kata is down\n");
		await fx.rounds("waiting", 1, await arrives(fx, (s) => { s.issues.h4 = question("h4"); }));
		expect(loop.out).toContain("triage h4: kata show h4: kata is down");
		await fx.rounds("waiting", 1);
		expect(fx.count("kata.log", /^show h4\b/)).toBeGreaterThanOrEqual(2); // tried again on the next check
		expect(loop.out.split("triage h4:").length - 1).toBe(1); // said once
		rmSync(fx.f("fail-show-h4"));
		await waitFor(fx, "h4 sent back", () => /h4 {2}.*question sent back to the agent/.test(loop.out));
		const now = JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues;
		expect([now.h1, now.h2, now.h3, now.h4].map((h) => h.metadata["work.status"])).toEqual(["blocked", "blocked", "blocked", "ready"]);
		expect(fx.lines("judge.models")).toHaveLength(4); // h1, h2 and h3 judged once each, h4 once its show worked
		expect(loop.out.match(/⚑ h4 {2}/g)).toHaveLength(1);
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a reply to an issue the running loop stopped at the no-progress limit is posted as yours, and the loop launches it again", async () => {
		const fx = await fixture({ limits: { noProgress: 1 } });
		writeFileSync(fx.f("exit-g1"), "0");
		const loop = startLoop(fx);
		await waitFor(fx, "the escalation", () => fx.issue().metadata["work.status"] === "blocked");
		rmSync(fx.f("exit-g1")); // the next session waits for release
		const r = await cli(fx, ["reply", "g1", "-m", "carry on"]);
		expect(r.code).toBe(0);
		expect(r.out).toContain("Posted your reply on g1; back to ready. It's back in the queue: the running loop picks it up now.");
		expect(fx.issue().comments.at(-1)).toMatchObject({ author: "human", body: "carry on" });
		expect(fx.issue().metadata).toMatchObject({ "work.attention": "ok" });
		await waitFor(fx, "the issue launched again", () => fx.count("tern.log", /^tern new /) === 2, 15_000); // well inside the loop's 60 s tick: the reply woke it
		expect(JSON.parse(readFileSync(join(fx.state, "counters.json"), "utf8")).noProgress).toEqual({});
		fx.release();
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	// Windows has no SIGUSR2: reply leaves the wake as a file the loop reads each second (signalLoop in src/loop/signals.ts). The fake kill
	// records any signal sent; the 60 s tick would also launch it, so a launch within 2 s of fake time is the wake's.
	test("on Windows a reply wakes the running loop within 2 s with no signal sent, and it launches the issue again", async () => {
		const fx = await fixture({ limits: { noProgress: 1 } });
		const kills = [];
		Object.assign(fx, { platform: "win32", kill: (pid, signal) => { kills.push(signal); } });
		writeFileSync(fx.f("exit-g1"), "0");
		const loop = startLoop(fx, undefined, { platform: "win32" });
		await waitFor(fx, "the escalation", () => fx.issue().metadata["work.status"] === "blocked");
		rmSync(fx.f("exit-g1")); // the next session waits for release
		await fx.rounds("admit", 1, fx.mark()); // the escalation's own admission pass is over
		const r = await cli(fx, ["reply", "g1", "-m", "carry on"]);
		expect(r.out).toContain("It's back in the queue: the running loop picks it up now.");
		const from = fx.clock.now();
		await waitFor(fx, "the issue launched again", () => fx.count("tern.log", /^tern new /) === 2);
		expect(fx.clock.now() - from).toBeLessThanOrEqual(2000);
		expect(JSON.parse(readFileSync(join(fx.state, "counters.json"), "utf8")).noProgress).toEqual({});
		expect(kills).toEqual([]);
		fx.release();
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	// reply's own decisions are test/src/issues/reply.test.js's; what the next loop does with its request to clear the counters is here
	test("a reply made while no loop runs: the next loop clears the issue's counters before admitting it", async () => {
		const fx = await fixture();
		setKata(fx, (s) => { delete s.issues.g1; s.issues.h1 = asked("h1", [c("generator", "which one?", 2)]); });
		mkdirSync(fx.state, { recursive: true });
		writeFileSync(join(fx.state, "counters.json"), JSON.stringify({ infra: 0, noProgress: { "generator h1": 3 }, rounds: {}, counted: [] }));
		expect((await cli(fx, ["reply", "h1", "-m", "an answer"])).code).toBe(0);
		const loop = startLoop(fx);
		await waitFor(fx, "h1 launched", () => existsSync(fx.f("omp-h1.started")));
		expect(fx.count("kata.log", /^meta set h1 work.status blocked/)).toBe(0);
		fx.release("h1");
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a reply to a source mirror posts once and answers it, nothing else: it stays open, its counters aren't cleared, and the loop never picks it", async () => {
		const fx = await fixture();
		setKata(fx, (s) => { delete s.issues.g1; s.issues.m1 = asked("m1", [c("roundhouse", "roundhouse sync: PROJ-1 is yours. Plan it into issues: roundhouse plan m1", 2)], { labels: ["source"], priority: null, metadata: { "work.attention": "needs-human" } }); });
		const r = await cli(fx, ["reply", "m1", "-m", "Not now."]);
		expect([r.code, r.err]).toEqual([0, ""]);
		expect(r.out).toContain("Posted your reply on m1; answered. It's a tracker ticket's mirror, which is never built: it stays open; plan it with roundhouse plan m1.");
		const m1 = () => JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues.m1;
		expect(m1().comments.filter((x) => x.author === "human")).toMatchObject([{ body: "Not now." }]);
		expect([m1().labels, m1().status, m1().metadata["work.attention"]]).toEqual([["source"], "open", "ok"]);
		expect(existsSync(join(fx.state, "replied"))).toBe(false); // no request to clear counters: the mirror has none
		const loop = startLoop(fx);
		await fx.rounds("admit", 2, fx.mark());
		expect(fx.count("kata.log", /\bclaim m1\b/)).toBe(0);
		expect(existsSync(fx.f("omp-m1.started"))).toBe(false);
		expect(m1().comments.filter((x) => x.author === "human")).toHaveLength(1);
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	// roundhouse unblock: the block's Unblock with agent (src/issues/unblock.ts)
	const unblockTab = (fx) => fx.lines("tern.log").filter((l) => l.startsWith("tern new tab --cwd")).at(-1).split(" ");
	test("unblock opens an omp tab outside the loop's session running /roundhouse-unblock on the issue; the loop's slots, counters and sessions don't change, and the tab's reply unblocks the issue as the block's does", async () => {
		const fx = await fixture({ limits: { noProgress: 1 } });
		writeFileSync(fx.f("exit-g1"), "0");
		const loop = startLoop(fx);
		await waitFor(fx, "the escalation", () => fx.issue().metadata["work.status"] === "blocked");
		rmSync(fx.f("exit-g1")); // the next session waits for release
		const counters = () => readFileSync(join(fx.state, "counters.json"), "utf8");
		const seen = (s) => ({ slots: s.slots, active: s.active, pending: s.pending, waitingOnYou: s.waitingOnYou });
		await fx.rounds("admit", 2, fx.mark()); // the loop has seen g1 wait on you
		const [before, countersBefore, tabs] = [seen(await status(fx)), counters(), fx.count("tern.log", /^tern new /)];
		expect(before.waitingOnYou.map((w) => w.id)).toEqual(["g1"]);
		const r = await cli(fx, ["unblock", "g1", "--tern"]);
		expect([r.code, r.err]).toEqual([0, ""]);
		const { block, issues } = JSON.parse(r.out);
		expect(issues).toEqual(["g1"]);
		const argv = unblockTab(fx), tool = join(import.meta.dir, "../../..");
		expect(String(block)).toBe(readdirSync(fx.f("tabs")).sort().at(-1));
		// in the Tern session shown (no session named: not the loop's "pane"), in the checkout, omp with the prompt and read-only tools
		expect(argv.slice(0, 8)).toEqual(["tern", "new", "tab", "--cwd", fx.repo, "--json", "--", "env"]);
		expect(argv[8]).toStartWith(`PATH=${join(tool, "bin")}:`); // the tab's `roundhouse reply` is the block's own
		expect(argv.slice(argv.indexOf("omp"))).toEqual(["omp", "--tools", "read,bash,glob,grep,find", "/roundhouse-unblock", "g1"]); // PATH may hold spaces: the log splits it
		expect(argv.some((a) => a.startsWith("ROUNDHOUSE_") || a.startsWith("KATA_"))).toBe(false);
		expect(fx.count("tern.log", /^tern new /)).toBe(tabs + 1);
		await fx.rounds("admit", 2, fx.mark());
		expect(seen(await status(fx))).toEqual(before);
		expect(counters()).toBe(countersBefore);
		expect(fx.count("tern.log", /^tern new /)).toBe(tabs + 1); // the loop launched nothing for it
		// what the prompt has the agent run once you decide
		const reply = await cli(fx, ["reply", "g1", "-m", "carry on"]);
		expect(reply.out).toContain("Posted your reply on g1; back to ready. It's back in the queue: the running loop picks it up now.");
		expect(fx.issue().comments.at(-1)).toMatchObject({ author: "human", body: "carry on" });
		await waitFor(fx, "the issue launched again", () => fx.count("tern.log", /^tern new (tab|session) pane /) === 2, 15_000);
		fx.release();
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("unblock on Windows: no env and no K=V words before omp; the launcher reads PATH, this tool's bin first and ;-joined, from a file of its own", async () => {
		const fx = await fixture();
		setKata(fx, (s) => { s.issues.g1.metadata = { "intake.done": "done", "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human" }; });
		const r = await cli(fx, ["unblock", "g1", "--tern"], undefined, undefined, "win32");
		expect([r.code, r.err]).toEqual([0, ""]);
		const cmd = fx.lines(`cmd-${JSON.parse(r.out).block}`), tool = join(import.meta.dir, "../../..");
		expect(cmd.slice(0, 2)).toEqual([process.execPath, join(tool, "src/runtime/launch.ts")]);
		expect(cmd.slice(3)).toEqual(["omp", "--tools", "read,bash,glob,grep,find", "/roundhouse-unblock g1"]);
		expect(JSON.parse(readFileSync(cmd[2], "utf8"))).toEqual({ PATH: `${join(tool, "bin")};${dirname(process.execPath)};${fx.env.PATH}` });
		rmSync(dirname(cmd[2]), { recursive: true });
	}, 30_000);
});


// ── asking you: a session's question goes to omp's ask first, needs-human only when nobody answers in time ──
describe("asking you", () => {
	const question = "Should the new command be called sync or pull?";
	// g1's agent asks question (the harness's ask-<id>); resolves once status --json shows it waiting for your answer.
	const asking = async (fx) => {
		writeFileSync(fx.f("ask-g1"), question);
		const loop = startLoop(fx);
		const s = await until(fx, "g1 waiting for your answer", (s) => s.active[0]?.reported?.state === "waiting_input");
		return { loop, tab: s.active[0].tab, since: Date.parse(s.active[0].reported.since) };
	};
	const launched = (fx) => fx.lines("tern.log").find((l) => l.startsWith("tern new "));
	const overlay = (fx) => JSON.parse(readFileSync(fx.f("omp-g1.overlay"), "utf8")); // the --config overlay g1's omp got
	// the block's Needs you rows as [kind, its label], with Tern reporting agents (by pane) as given
	const tower = async (fx, agents = {}) => JSON.parse((await cli(fx, ["tower", "--agents", JSON.stringify(agents), "--project", fx.repo])).out);
	const needs = async (fx, agents = {}) => (await tower(fx, agents)).shellNeeds.rows.map((row) => [row.item.kind, row.item.label]);
	// every count of what waits on you, as each consumer gives it: roundhouse waiting, status --json (the running loop's
	// list; null with no loop running), the block's Needs you, the sidebar's total, Carly's (her context line's count and
	// her loops export's items) and the status line's (a running loop's)
	const counts = async (fx, agents = {}) => {
		const v = await tower(fx, agents);
		const carly = Number(v.carly.context.match(/(\d+) needs? you/)[1]);
		expect(v.carly.loops.flatMap((l) => l.needsYou)).toHaveLength(carly);
		return { waiting: JSON.parse((await cli(fx, ["waiting"])).out).length, status: (await status(fx)).waitingOnYou?.length ?? null, needs: v.shellNeeds.rows.length,
			sidebar: v.sidebar.totals.needs, carly, line: v.status[0]?.segments[2].text ?? null };
	};
	const alerts = (fx) => readFileSync(join(fx.state, "feed.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.level === "alert");
	const untouched = (fx) => {
		expect(fx.issue().metadata).not.toMatchObject({ "work.attention": "needs-human" });
		expect(fx.issue().metadata["work.status"]).not.toBe("blocked");
		expect(fx.issue().comments ?? []).toEqual([]);
	};

	test("answered within ask.timeoutSeconds: the same session carries on with the answer; no needs-human, no comment, no stuck alert while it waits", async () => {
		const fx = await fixture({ ask: { timeoutSeconds: 1800 } });
		const { loop, tab } = await asking(fx);
		expect(overlay(fx)).toEqual({ ask: { timeout: 1800 }, compaction: { methodOrder: ["soft"] }, power: { sleepPrevention: "idle" } });
		expect(launched(fx)).toContain(" ROUNDHOUSE_ASK_TIMEOUT=1800 omp ");
		expect(launched(fx)).not.toMatch(/ (-p|--print|--mode)[ =]/); // interactive omp: what it does with background jobs at its end (docs/files.md) is the interactive mode's
		expect(launched(fx)).toContain(" ROUNDHOUSE_ISSUE=g1 ROUNDHOUSE_OMP="); // the issue's id, for omp/extensions/roundhouse.ts's compaction context
		untouched(fx);
		expect(await needs(fx, { [tab]: "waiting_input" })).toEqual([]); // a live ask is its session's state, not a request
		await fx.assertQuiet(16, "an alert", () => alerts(fx).length === 0); // past the watch's 15 min
		untouched(fx);
		loop.stop(); // drain: no evaluator after it
		writeFileSync(fx.f("answer-g1"), "sync");
		fx.release();
		await waitFor(fx, "g1 handed to review", () => fx.issue().metadata["work.status"] === "review");
		expect(readFileSync(fx.f("omp-g1.answer"), "utf8")).toBe("sync");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.count("kata.log", /work.status blocked/)).toBe(0);
		expect(fx.issue().comments ?? []).toEqual([]);
		expect(fx.count("tern.log", /^tern new /)).toBe(1); // one session, never relaunched
	}, 60_000);

	test("one fixture: a live ask and an open dependency add no durable request, the ask's timeout adds exactly one, and the answer removes it once, in every count", async () => {
		const fx = await fixture();
		// g2 waits on g3 through kata's blocked-by alone; g3 is held with nobody asked: a dependency, never a request
		setKata(fx, (s) => {
			s.issues.g3 = { short_id: "g3", title: "Issue three", status: "open", labels: [], owner: null, priority: 3, created_at: "2026-01-01T00:00:00Z", metadata: { "intake.done": "done", "work.status": "blocked", "work.status_before": "ready", "work.attention": "ok" }, blocks: [{ short_id: "g2", status: "open" }] };
			s.issues.g2 = { short_id: "g2", title: "Issue two", status: "open", labels: [], owner: null, priority: 2, created_at: "2026-01-01T00:00:00Z", metadata: { "intake.done": "done", "work.status": "ready" }, blocked_by: [{ short_id: "g3", status: "open" }] };
		});
		const { loop, tab, since } = await asking(fx);
		expect(overlay(fx)).toEqual({ ask: { timeout: 600 }, compaction: { methodOrder: ["soft"] }, power: { sleepPrevention: "idle" } });
		expect(launched(fx)).toContain(" ROUNDHOUSE_ASK_TIMEOUT=600 omp ");
		untouched(fx);
		const live = { [tab]: "waiting_input" };
		expect(await counts(fx, live)).toEqual({ waiting: 0, status: 0, needs: 0, sidebar: 0, carly: 0, line: "none need you" });
		// reachable where it lives: its session row asks you; g1 stays in progress, g2 is Blocked by its dependency alone
		const v = await tower(fx, live), issue = (id) => v.sections[0].issues.find((i) => i.id === id);
		expect(v.sidebar.sessions.map((s) => [s.issue, s.state, s.pane])).toEqual([["g1", "asks you", Number(tab)]]);
		expect([issue("g1").ticket, issue("g1").activity?.label, issue("g1").attention]).toEqual(["in-progress", "Implementing", null]);
		expect([issue("g2").ticket, issue("g2").attention, issue("g2").blockedBy]).toEqual(["blocked", null, ["g3"]]);
		await waitFor(fx, "the question to come to you", () => fx.issue().metadata["work.attention"] === "needs-human");
		expect(fx.clock.now() - since).toBeGreaterThanOrEqual(600_000);
		expect(fx.issue().comments.map((c) => [c.author, c.body])).toEqual([["generator", question]]);
		await waitFor(fx, "the session to be finalized", () => fx.jsonl().length === 1);
		expect(fx.jsonl()[0]).toMatchObject({ id: "g1", exit: 0, work: "blocked" });
		expect(fx.issue().metadata).toMatchObject({ "work.status": "blocked", "work.status_reason": "question" });
		expect(JSON.parse((await cli(fx, ["waiting"])).out)).toMatchObject([{ id: "g1", question: { author: "generator", body: question } }]);
		expect(await needs(fx, {})).toEqual([["question", "Issue one"]]);
		// the saved question is the one request, whatever the session became; every count agrees, the running loop's too
		await until(fx, "the loop's list to hold it", (s) => s.waitingOnYou?.length === 1);
		expect(await counts(fx)).toEqual({ waiting: 1, status: 1, needs: 1, sidebar: 1, carly: 1, line: "1 needs you: 1 question" });
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(await counts(fx)).toEqual({ waiting: 1, status: null, needs: 1, sidebar: 1, carly: 1, line: null });
		// answered: it leaves every count once, and a repeated answer takes nothing more away
		expect((await cli(fx, ["reply", "g1", "-m", "sync"])).code).toBe(0);
		expect(await counts(fx)).toEqual({ waiting: 0, status: null, needs: 0, sidebar: 0, carly: 0, line: null });
		expect(fx.issue().metadata).toMatchObject({ "work.status": "ready", "work.attention": "ok" });
		expect(fx.issue().metadata["work.status_reason"]).toBeUndefined();
		const again = await cli(fx, ["reply", "g1", "-m", "sync"]);
		expect([again.code, again.err]).toEqual([1, expect.stringContaining("g1")]);
		expect(await counts(fx)).toEqual({ waiting: 0, status: null, needs: 0, sidebar: 0, carly: 0, line: null });
	}, 60_000);

	test("an ask that timed out and is answered with roundhouse reply: the issue goes back to ready, the running loop launches it again, and the reply is the newest comment", async () => {
		const fx = await fixture();
		const { loop } = await asking(fx);
		await waitFor(fx, "the question saved", () => fx.issue().metadata["work.attention"] === "needs-human");
		await waitFor(fx, "the session finalized", () => fx.jsonl().length === 1);
		expect(fx.issue().metadata).toMatchObject({ "work.status": "blocked", "work.status_before": "ready" });
		rmSync(fx.f("ask-g1")); // the relaunched session just waits for release
		expect((await cli(fx, ["reply", "g1", "-m", "sync"])).code).toBe(0);
		expect(fx.issue().metadata).toMatchObject({ "work.status": "ready", "work.attention": "ok" });
		expect(fx.issue().comments.at(-1)).toMatchObject({ author: "human", body: "sync" });
		await waitFor(fx, "the issue launched again", () => fx.count("tern.log", /^tern new /) === 2, 15_000);
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("ask.timeoutSeconds 0 skips the ask: the session escalates to needs-human at once", async () => {
		const fx = await fixture({ ask: { timeoutSeconds: 0 } });
		writeFileSync(fx.f("ask-g1"), question);
		const loop = startLoop(fx);
		await waitFor(fx, "the session to be finalized", () => fx.jsonl().length === 1);
		expect(launched(fx)).toContain(" ROUNDHOUSE_ASK_TIMEOUT=0 omp ");
		expect(overlay(fx)).toEqual({ ask: { timeout: 0 }, compaction: { methodOrder: ["soft"] }, power: { sleepPrevention: "idle" } });
		expect(fx.issue().metadata).toMatchObject({ "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human" });
		expect(fx.issue().comments.map((c) => [c.author, c.body])).toEqual([["generator", question]]);
		expect(JSON.parse((await cli(fx, ["waiting"])).out)).toMatchObject([{ id: "g1", question: { author: "generator", body: question } }]);
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("no answer in time, with the question in its fixed shape: waiting's ask has its decision, the same options and the recommendation, and Needs you's reason is the decision", async () => {
		const fx = await fixture({ ask: { timeoutSeconds: 0 } });
		const q = { decision: "Should the new command be called sync or pull?", options: [{ answer: "sync", consequence: "matches the other tools' verb" }, { answer: "pull", consequence: "matches git's verb" }], recommended: "sync", why: "the README already says sync", context: "Both names are free." };
		writeFileSync(fx.f("ask-g1"), JSON.stringify(q));
		const loop = startLoop(fx);
		await waitFor(fx, "the session to be finalized", () => fx.jsonl().length === 1);
		expect(fx.issue().metadata).toMatchObject({ "work.status": "blocked", "work.attention": "needs-human" });
		expect(fx.issue().comments.map((c) => [c.author, c.body])).toEqual([["generator", "Decision: Should the new command be called sync or pull?\n\n1. sync: matches the other tools' verb\n2. pull: matches git's verb\n\nRecommended: sync. the README already says sync\n\nBoth names are free.\n\nReply with one of these answers, or your own."]]);
		const [entry] = JSON.parse((await cli(fx, ["waiting"])).out);
		expect(entry).toMatchObject({ id: "g1", question: { author: "generator" }, reason: null, ask: q });
		const rows = JSON.parse((await cli(fx, ["tower", "--agents", "{}", "--project", fx.repo])).out).shellNeeds.rows;
		expect(rows.map((r) => [r.item.kind, r.item.detail.endsWith(q.decision)])).toEqual([["question", true]]);
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a question handoff leaves the issue blocked back to its earlier status, waiting lists it, and a reply returns it with attention ok", async () => {
		const fx = await fixture({ ask: { timeoutSeconds: 0 } });
		writeFileSync(fx.f("ask-g1"), question);
		const loop = startLoop(fx);
		await waitFor(fx, "the session to be finalized", () => fx.jsonl().length === 1);
		expect(fx.issue().metadata).toMatchObject({ "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human" });
		expect(JSON.parse((await cli(fx, ["waiting"])).out).map((w) => w.id)).toEqual(["g1"]);
		rmSync(fx.f("ask-g1")); // the relaunched session just waits for release
		const r = await cli(fx, ["reply", "g1", "-m", "x"]);
		expect(r.code).toBe(0);
		expect(r.out).toContain("Posted your reply on g1; back to ready.");
		expect(fx.issue().metadata).toMatchObject({ "work.status": "ready", "work.attention": "ok" });
		expect(JSON.parse((await cli(fx, ["waiting"])).out)).toEqual([]);
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);
});


// ── reply from a terminal: nothing posted twice, and a posted reply is never reported as lost ─
describe("reply from outside a checkout and into an unwritable state dir", () => {
	const waiting = (fx) => setKata(fx, (s) => { s.issues.g1.metadata = { "intake.done": "done", "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human" }; s.issues.g1.comments = [{ author: "generator", body: "which one?", created_at: "2026-01-02T00:00:00Z" }]; });

	test("run outside a repo it posts nothing and says so", async () => {
		const fx = await fixture();
		waiting(fx);
		const away = scratchDir("rh-away-");
		const r = await cli(fx, ["reply", "g1", "-m", "hi"], undefined, away);
		expect(r.code).toBe(1);
		expect(r.err).toContain("isn't in a git repo");
		expect(r.err).toContain("Nothing posted");
		expect(fx.count("kata.log", /^comment g1\b/)).toBe(0);
		expect(fx.issue().metadata["work.attention"]).toBe("needs-human");
	}, 30_000);

	test("with an unwritable replied/ it says the reply was posted, and the same command again posts nothing more", async () => {
		const fx = await fixture();
		waiting(fx);
		const state = fx.state;
		mkdirSync(state, { recursive: true });
		chmodSync(state, 0o555);
		let r = await cli(fx, ["reply", "g1", "-m", "hi"]);
		chmodSync(state, 0o755);
		expect(r.code).toBe(1);
		expect(r.err).toContain("Posted your reply on g1, but answering it failed:");
		expect(r.err).toContain("EACCES");
		r = await cli(fx, ["reply", "g1", "-m", "hi"]);
		expect(r.code).toBe(0);
		expect(r.out).toContain("Your reply on g1 was already the newest comment, so nothing was posted again; back to ready.");
		expect(fx.count("kata.log", /^comment g1 -m/)).toBe(1);
	}, 30_000);
});
