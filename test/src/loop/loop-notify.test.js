// What the loop decides, run in-process: Notify hook and dry run: what the loop tells the hook, and `--dry-run`'s preview.
// Run on test/support/loop-harness.js (startLoop with the fixture's fake commands and a fake clock; no process starts); the shared
// helpers are test/support/loop-helpers.js's. What only a process shows is test/integration/cli.test.js's.
import { afterAll, describe, expect } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { cli, fixture, NOTIFY_LOG, startLoop } from "../../support/loop-harness.js";
import { arrives, toasts, until } from "../../support/loop-helpers.js";
import { cleanup, exited, concurrent as test, readRecord, setKata, waitFor } from "../../support/loop-fixture.js";

afterAll(() => cleanup());

// ── notify: the optional hook, the loop's only notification channel besides the block's toasts ─
describe("notify hook", () => {
	const title = `say "hi" $(touch "$FAKE_DIR/pwned") \`touch "$FAKE_DIR/pwned2"\`; touch "$FAKE_DIR/pwned3" 'x'`;
	// g1 gone: nothing to launch, so the loop says nothing is ready; then h1 comes to wait on you.
	const nothing = (fx) => setKata(fx, (s) => { delete s.issues.g1; });
	const waitingOnYou = (fx) => arrives(fx, (s) => { s.issues.h1 = { short_id: "h1", title, status: "open", labels: [], owner: null, priority: 1, created_at: "2026-01-02T00:00:00Z", metadata: { "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human" } }; });

	test("runs for every notification with the message as one argument, never as shell text", async () => {
		const fx = await fixture({ notify: NOTIFY_LOG });
		nothing(fx);
		const loop = startLoop(fx);
		await waitingOnYou(fx);
		await waitFor(fx, "the waiting notification", () => fx.lines("hook.log").includes(`h1 needs you: ${title}`));
		expect(await toasts(fx)).toEqual([`info ${basename(fx.repo)}: ${title} needs you`]); // one toast, from the board; the feed line is no alert
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		await waitFor(fx, "the stop notification", () => fx.lines("hook.log").includes("The loop stopped."));
		const hook = fx.lines("hook.log");
		expect(hook).toContain(`h1 needs you: ${title}`);
		expect(hook).toContain("Nothing is ready: waiting on you.");
		expect(["pwned", "pwned2", "pwned3"].filter((f) => existsSync(fx.f(f)))).toEqual([]);
	}, 30_000);

	test("a failing hook is reported once and the loop carries on", async () => {
		const hook = `echo x >> "$FAKE_DIR/hook.log"; exit 3`;
		const fx = await fixture({ notify: hook });
		fx.hooks.set(hook, () => { appendFileSync(fx.f("hook.log"), "x\n"); return 3; });
		nothing(fx);
		const loop = startLoop(fx);
		await waitingOnYou(fx);
		await waitFor(fx, "two hook runs", () => fx.lines("hook.log").length >= 2);
		await fx.rounds("pause", 3);
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(loop.out.split("The notify command failed (exit 3)").length - 1).toBe(1);
	}, 30_000);

	test("a notify command that can't be started (on Windows, through the sh found there) is reported once and the loop carries on", async () => {
		const hook = "a hook its sh can't start";
		const fx = await fixture({ notify: hook });
		let tries = 0;
		fx.hooks.set(hook, () => { tries++; throw Object.assign(new Error("spawn sh ENOENT"), { code: "ENOENT" }); }); // as spawn throws for a program it can't start
		nothing(fx);
		const loop = startLoop(fx, undefined, { platform: "win32" });
		await waitingOnYou(fx);
		await waitFor(fx, "two attempts", () => tries >= 2);
		await fx.rounds("pause", 3);
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(loop.out.split("The notify command failed (spawn sh ENOENT)").length - 1).toBe(1);
	}, 30_000);
});


describe("dry run", () => {
	const issue = (short_id, more = {}) => ({ short_id, title: `Issue ${short_id}`, status: "open", labels: [], owner: null, priority: 2, created_at: "2026-01-01T00:00:00Z", metadata: { "intake.done": "done" }, ...more });
	// Every file under .git/roundhouse with its bytes (null when the folder doesn't exist).
	const stateOf = (fx) => {
		const d = join(fx.repo, ".git/roundhouse");
		return existsSync(d) ? readdirSync(d, { recursive: true }).sort().map((f) => [f, existsSync(join(d, f)) && !statSync(join(d, f)).isDirectory() ? readFileSync(join(d, f), "utf8") : "dir"]) : null;
	};
	const dryRun = (fx, args) => cli(fx, ["--dry-run", ...args], 30_000);

	test("a failing kata call reads the same in roundhouse waiting and --dry-run; the loop says it at startup, claiming nothing", async () => {
		const fx = await fixture();
		writeFileSync(fx.f("fail-list"), "");
		const said = "kata list: list failed";
		const waiting = await cli(fx, ["waiting"]);
		expect([waiting.code, waiting.err.trim()]).toEqual([1, said]);
		const dry = await dryRun(fx, []);
		expect([dry.code, dry.err.trim()]).toEqual([1, said]);
		const loop = startLoop(fx);
		expect(await exited(fx, loop, "the loop to refuse")).toBe(1);
		expect(loop.err).toContain(`Couldn't give the open issues their work.status: ${said}. Nothing was claimed.`);
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
	}, 60_000);

	test("a reply made while no loop runs counts as cleared, in memory only", async () => {
		const fx = await fixture({ limits: { noProgress: 1 } });
		writeFileSync(fx.f("exit-g1"), "0");
		const loop = startLoop(fx);
		await waitFor(fx, "the escalation", () => fx.issue().metadata["work.status"] === "blocked");
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect((await cli(fx, ["reply", "g1", "-m", "ok"])).code).toBe(0);
		const dir = join(fx.repo, ".git/roundhouse"), before = stateOf(fx);
		expect(before.map(([f]) => f)).toContain("replied/g1");
		expect(JSON.parse(readFileSync(join(dir, "counters.json"), "utf8")).noProgress).toEqual({ "generator g1": 1 });
		const r = await dryRun(fx, ["--json"]);
		expect(r).toMatchObject({ code: 0, err: "" });
		expect(JSON.parse(r.out).launch).toEqual([{ role: "generator", id: "g1", title: expect.any(String) }]);
		expect(stateOf(fx)).toEqual(before); // replied/g1 and counters.json byte for byte
	}, 60_000);

	test("a running loop that --pause paused launches nothing, and says so; after --resume the issue is listed", async () => {
		const fx = await fixture();
		const loop = startLoop(fx, ["--slots", "1"]); // g1 fills its one slot, so the resumed loop doesn't take g2 itself
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const ctl = async (arg) => expect((await cli(fx, [arg])).code).toBe(0);
		await ctl("--pause");
		await until(fx, "paused", (s) => s.paused);
		setKata(fx, (s) => { s.issues.g2 = issue("g2", { priority: 1 }); });
		let r = await dryRun(fx, ["--slots", "2", "--json"]);
		let out = JSON.parse(r.out);
		expect(out).toMatchObject({ paused: true, launch: [], inUse: [{ role: "generator", id: "g1" }] });
		expect(out.skipped).toContainEqual({ id: "g2", title: "Issue g2", why: "the running loop is paused (roundhouse --resume resumes it)" });
		r = await dryRun(fx, ["--slots", "2"]);
		expect(r.out).toContain("The running loop is paused (roundhouse --resume resumes it): it launches nothing.\nWould launch nothing.\n");

		await ctl("--resume");
		await until(fx, "resumed", (s) => s.paused === false);
		out = JSON.parse((await dryRun(fx, ["--slots", "2", "--json"])).out);
		expect(out).toMatchObject({ paused: false, launch: [{ role: "generator", id: "g2", title: "Issue g2" }] });
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("while a loop runs, its claimed record holds the slot", async () => {
		const fx = await fixture();
		writeFileSync(fx.f("hold-show-g1"), ""); // the loop stops right after claiming g1, its record claimed
		// its publication plan already kept, so the plan needs no show of g1 before the claim (src/loop/runs.ts reserve)
		mkdirSync(join(fx.repo, ".git/roundhouse/plans"), { recursive: true });
		writeFileSync(join(fx.repo, ".git/roundhouse/plans/g1.json"), JSON.stringify({ integration: "issue", publish: "merge", autoMerge: false, base: "main", from: {}, at: "2026-01-01T00:00:00.000Z" }));
		const loop = startLoop(fx, ["--slots", "1"]);
		await waitFor(fx, "the claimed record", () => fx.records().some((n) => readRecord(fx, n).state === "claimed"));
		setKata(fx, (s) => { s.issues.g2 = issue("g2", { priority: 1 }); });
		const out = JSON.parse((await dryRun(fx, ["--slots", "1", "--json"])).out);
		expect(out).toMatchObject({ inUse: [{ role: "generator", id: "g1" }], launch: [] });
		rmSync(fx.f("hold-show-g1"));
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	// 1p2x: a running loop's preview. g2..g5 wait for g1 (the clash check's model doesn't answer), so the loop at 2 slots
	// runs one session; the preview, which can't run clash detection, would launch one more.
	const quiet = (fx) => waitFor(fx, "the loop to settle", () => fx.inflight === 0);
	// The preview changes nothing: .git/roundhouse and kata byte for byte, kata only read, no model called.
	const previewOf = async (fx) => {
		await quiet(fx);
		const before = { state: stateOf(fx), kata: readFileSync(fx.f("kata.json"), "utf8"), models: fx.lines("judge.models").length + fx.lines("probe.log").length };
		const from = fx.lines("kata.log").length;
		const r = await dryRun(fx, ["--json"]);
		expect(r).toMatchObject({ code: 0, err: "" });
		expect({ state: stateOf(fx), kata: readFileSync(fx.f("kata.json"), "utf8"), models: fx.lines("judge.models").length + fx.lines("probe.log").length }).toEqual(before);
		expect(fx.lines("kata.log").slice(from).filter((l) => !/^(ready|list)\b/.test(l))).toEqual([]);
		return JSON.parse(r.out);
	};
	test("a running loop's preview uses its current slots, follows Pause, Resume and --slots, and writes nothing", async () => {
		const fx = await fixture();
		setKata(fx, (s) => { for (const id of ["g2", "g3", "g4", "g5"]) s.issues[id] = issue(id); });
		writeFileSync(fx.f("linger-g1"), ""); // runs until released, however far the clock moves
		const loop = startLoop(fx, ["--slots", "2"]);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		await until(fx, "g1 running and the rest waiting for it", (s) => s.active.length === 1 && s.waits?.length && s.idle?.slots === 1);
		const others = (p) => p.skipped.filter((s) => /^g[2-5]$/.test(s.id));
		let p = await previewOf(fx);
		expect(p).toMatchObject({ slots: 2, paused: false, inUse: [{ role: "generator", id: "g1" }], launch: [{ role: "generator", id: "g2", title: "Issue g2" }] });
		expect(others(p)).toEqual(["g3", "g4", "g5"].map((id) => ({ id, title: `Issue ${id}`, why: "no free slot (2 slots, 1 in use)" })));
		expect(p.notChecked).toContain("clash detection needs the judge model");

		const ctl = async (...args) => expect((await cli(fx, args)).code).toBe(0);
		await ctl("--pause");
		await until(fx, "paused", (s) => s.paused);
		p = await previewOf(fx);
		expect(p).toMatchObject({ paused: true, launch: [] });
		expect(others(p).map((s) => s.why)).toEqual(Array(4).fill("the running loop is paused (roundhouse --resume resumes it)"));
		await ctl("--resume");
		await until(fx, "resumed", (s) => s.paused === false);
		expect((await previewOf(fx)).launch.map((l) => l.id)).toEqual(["g2"]);
		await ctl("--slots", "3");
		await until(fx, "3 slots", (s) => s.slots === 3 && s.idle?.slots === 2);
		p = await previewOf(fx);
		expect(p).toMatchObject({ slots: 3, launch: [{ id: "g2" }, { id: "g3" }] });
		expect(others(p).map((s) => s.why)).toEqual(["no free slot (3 slots, 1 in use)", "no free slot (3 slots, 1 in use)"]);
		expect(fx.count("tern.log", /^tern new /)).toBe(1); // still only g1: the others wait for it
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);
});
