// What the loop decides, run in-process: its source sync (src/issues/sources.js makeSourcePass): a pass at startup and every
// source.every seconds, never two at once and not while draining, each change a feed line, a new mirror announced once, a
// failure warned once until a pass succeeds, the last pass in status and tower, and --dry-run running no source command.
// Run on test/support/loop-harness.js (startLoop with the fixture's fake commands and a fake clock; no process starts): the
// source command (`sh -c <command>`) is answered here through fx.programs.
import { afterAll, describe, expect } from "bun:test";
import { basename, join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { cli, fixture, NOTIFY_LOG, startLoop, status } from "../../support/loop-harness.js";
import { toasts } from "../../support/loop-helpers.js";
import { cleanup, exited, concurrent as test, setKata, waitFor } from "../../support/loop-fixture.js";

afterAll(() => cleanup());

const COMMAND = "list-tickets";
const ticket = (key) => ({ key, url: `https://tracker.example/${key}`, title: `Title of ${key}`, body: `Body of ${key}` });
const ok = (list) => ({ code: 0, out: JSON.stringify(list), err: "", signal: null, timedOut: false });
const failing = { code: 1, out: "", err: "tracker: 401 unauthorized", signal: null, timedOut: false };
const WARNING = "The source command failed (the source command exited 1: tracker: 401 unauthorized); tickets wait until it answers.";

// A fixture whose source command answers answer() (settable), each call's clock time in fx.calls. g1 is gone unless kept.
async function world({ every = 300, keep = false, config = {} } = {}) {
	const fx = await fixture({ source: { command: COMMAND, every }, notify: NOTIFY_LOG, ...config });
	if (!keep) setKata(fx, (s) => { delete s.issues.g1; });
	fx.calls = [];
	fx.answer = () => ok([]);
	fx.programs.set("sh", (args) => {
		if (args[0] !== "-c" || args[1] !== COMMAND) { fx.errors.push(new Error(`unexpected sh ${args.join(" ")}`)); return failing; }
		fx.calls.push(fx.clock.now());
		return fx.answer();
	});
	return fx;
}
const count = (text, part) => text.split(part).length - 1;
const mirrors = (fx) => Object.values(JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues).filter((i) => i.labels?.includes("source"));
const stopped = async (fx, loop) => { loop.stop(); expect(await exited(fx, loop, "the loop to exit")).toBe(0); };

describe("source sync", () => {
	test("with every 300 it syncs at startup, again 300 s later and not before; a pass still running at the next tick starts no second", async () => {
		const fx = await world();
		const loop = startLoop(fx);
		await waitFor(fx, "the startup pass", () => fx.calls.length === 1);
		const first = fx.calls[0];
		await waitFor(fx, "the second pass", () => fx.calls.length === 2 || fx.clock.now() - first > 400_000);
		expect(fx.calls[1] - first).toBe(300_000);
		// The next pass is slow: while it runs, the clock passes two more ticks (600 s), each of which finds it running.
		fx.answer = () => new Promise((resolve) => {
			const from = fx.clock.now();
			const spin = () => { if (fx.clock.now() - from < 610_000) { fx.clock.next(); setImmediate(spin); } else resolve(ok([])); };
			spin();
		});
		await waitFor(fx, "the slow pass", () => fx.calls.length === 3);
		const slow = fx.calls[2];
		await fx.rounds("source", 1, 0); // let its round end
		await waitFor(fx, "the pass after the slow one", () => fx.calls.length === 4);
		expect(fx.calls[3] - slow).toBeGreaterThanOrEqual(900_000); // the two ticks inside it started nothing
		await stopped(fx, loop);
	}, 60_000);

	test("a hand-run roundhouse sync holding the lock makes the loop skip its pass", async () => {
		const fx = await world();
		fx.locks = new Map([[join(fx.repo, ".git/roundhouse/sync.lock"), "a hand-run sync"]]);
		const loop = startLoop(fx);
		await fx.assertQuiet(6, "a sync pass beside the hand-run one", () => fx.calls.length === 0);
		fx.locks.delete(join(fx.repo, ".git/roundhouse/sync.lock"));
		await waitFor(fx, "the pass once the lock is free", () => fx.calls.length === 1);
		await stopped(fx, loop);
	}, 60_000);

	test("a new ticket becomes a mirror with its feed line and one notification; the same list again says nothing", async () => {
		const fx = await world();
		fx.answer = () => ok([ticket("A-1")]);
		const loop = startLoop(fx);
		await waitFor(fx, "the mirror", () => mirrors(fx).length === 1);
		const id = mirrors(fx)[0].short_id;
		await waitFor(fx, "its feed line and announcement", () => loop.out.includes(`sync A-1: mirrored as ${id}`) && loop.out.includes(`${id}  A-1 was assigned to you: plan it`));
		// past the next pass, and five waiting checks that list the mirror as waiting on you
		await waitFor(fx, "the second pass", () => fx.calls.length === 2);
		await fx.rounds("source", 1, 0);
		await fx.assertQuiet(2);
		expect(mirrors(fx).length).toBe(1);
		expect(count(loop.out, "sync A-1")).toBe(1);
		expect(count(loop.out, "A-1 was assigned to you")).toBe(1);
		expect(fx.lines("hook.log").filter((l) => l.includes("A-1") || l.includes(id))).toEqual(["A-1 was assigned to you: plan it"]);
		expect(await toasts(fx)).toContain(`info ${basename(fx.repo)}: A-1: Title of A-1 needs you`);
		await stopped(fx, loop);
	}, 60_000);

	test("a failing command warns once and writes nothing to kata; after a success the next failure warns again; sessions keep launching", async () => {
		const fx = await world({ keep: true });
		writeFileSync(fx.f("linger-g1"), "");
		writeFileSync(fx.f("judge.answer"), JSON.stringify({ overlap: 0 })); // g2 below doesn't wait for g1 (clash detection)
		fx.answer = () => failing;
		const loop = startLoop(fx, ["--slots", "2"]);
		await waitFor(fx, "the warning", () => loop.out.includes(WARNING));
		await waitFor(fx, "g1's session", () => loop.handle.state?.().running.some((r) => r.id === "g1"));
		await waitFor(fx, "two more failed passes", () => fx.calls.length === 3);
		await fx.rounds("source", 1, 0);
		// a new issue launches while the source keeps failing
		writeFileSync(fx.f("linger-g2"), "");
		setKata(fx, (s) => { s.issues.g2 = { ...s.issues.g1, short_id: "g2", title: "Issue two", owner: null, labels: [], metadata: { "intake.done": "done", "work.status": "ready" } }; });
		await waitFor(fx, "g2's session", () => loop.handle.state().running.some((r) => r.id === "g2"));
		expect(count(loop.out, "The source command failed")).toBe(1);
		expect(fx.lines("kata.log").filter((l) => /source/.test(l))).toEqual([]); // not even the mirrors' list: the pass stops before kata
		expect(mirrors(fx)).toEqual([]);
		const failed = (await status(fx)).source;
		expect(failed).toMatchObject({ ok: false, error: "the source command exited 1: tracker: 401 unauthorized", mirrors: null });
		expect(failed.since).toBe(fx.calls[0]); // since the first failure, not the last
		fx.answer = () => ok([]);
		const n = fx.calls.length;
		await waitFor(fx, "a pass that succeeds", () => fx.calls.length === n + 1);
		await fx.rounds("source", 1, 0);
		fx.answer = () => failing;
		await waitFor(fx, "the next failure's warning", () => count(loop.out, "The source command failed") === 2);
		for (const id of ["g1", "g2"]) writeFileSync(fx.f(`release-${id}`), "");
		await stopped(fx, loop);
	}, 60_000);

	test("status --json and status show the last pass: ok with when and how many mirrors, then failing with the error", async () => {
		const fx = await world();
		fx.answer = () => ok([ticket("A-1"), ticket("B-2")]);
		const loop = startLoop(fx);
		await waitFor(fx, "the first pass's record", async () => (await status(fx)).source?.ok === true);
		const s = (await status(fx)).source;
		expect(s).toEqual({ at: fx.calls[0], ok: true, error: null, mirrors: 2, since: null });
		expect((await cli(fx, ["status"])).out).toMatch(/^Source: synced (\d+s ago|\d+m ago|just now), 2 tickets$/m);
		expect(JSON.parse((await cli(fx, ["tower", "--project", fx.repo])).out).sections[0].source).toEqual(s);
		fx.answer = () => failing;
		await waitFor(fx, "a failed pass's record", async () => (await status(fx)).source?.ok === false);
		const f = (await status(fx)).source;
		expect(f).toMatchObject({ ok: false, error: "the source command exited 1: tracker: 401 unauthorized", mirrors: 2 });
		const hhmm = new Date(f.since).toTimeString().slice(0, 5);
		expect((await cli(fx, ["status"])).out).toContain(`\nSource: failing since ${hhmm}: the source command exited 1: tracker: 401 unauthorized\n`);
		await stopped(fx, loop);
	}, 60_000);

	test("without a source the loop runs no command, status --json says null and status prints no Source line", async () => {
		const fx = await fixture({});
		setKata(fx, (s) => { delete s.issues.g1; });
		fx.programs.set("sh", () => { fx.errors.push(new Error("the loop ran a source command with no source configured")); return failing; });
		const loop = startLoop(fx);
		await fx.assertQuiet(6);
		expect((await status(fx)).source).toBeNull();
		expect((await cli(fx, ["status"])).out).not.toContain("Source:");
		expect(JSON.parse((await cli(fx, ["tower", "--project", fx.repo])).out).sections[0].source).toBeNull();
		await stopped(fx, loop);
	}, 60_000);

	test("while draining no pass starts", async () => {
		const fx = await world({ keep: true });
		writeFileSync(fx.f("linger-g1"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "g1's session and the startup pass", () => loop.handle.state?.().running.some((r) => r.id === "g1" && r.state === "running") && fx.calls.length === 1);
		await fx.rounds("source", 1, 0);
		loop.stop();
		await waitFor(fx, "the drain", () => loop.handle.state().draining);
		await fx.assertQuiet(11, "a sync pass while draining", () => fx.calls.length === 1);
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("--dry-run runs no source command and names the source as configured", async () => {
		const fx = await world();
		fx.programs.set("sh", () => { fx.errors.push(new Error("--dry-run ran the source command")); return failing; });
		const text = await cli(fx, ["--dry-run"], 30_000);
		expect(text.code).toBe(0);
		expect(text.out).toContain(`Source: configured (${COMMAND}); not synced yet. The dry run runs no source command.`);
		const json = await cli(fx, ["--dry-run", "--json"], 30_000);
		expect(JSON.parse(json.out).source).toEqual({ at: null, ok: null, error: null, mirrors: null, since: null });
		expect(fx.errors).toEqual([]);
	}, 60_000);
});
