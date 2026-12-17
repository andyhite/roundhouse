// What the loop decides, run in-process: the capacity boost. The loop's admission projects what more workers would start
// (board.json boost, status --json), roundhouse --boost takes exactly that plan (--batch: a temporary slot per issue;
// --keep: more regular slots), and a batch's slots retire one by one. Run on test/support/loop-harness.js (startLoop with
// the fixture's fake commands and a fake clock; no process starts).
import { afterAll, expect } from "bun:test";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startLoop as start } from "../../../src/loop/loop.js";
import { createScope, readScopes } from "../../../src/loop/scopes.js";
import { cli, fixture, startLoop, status } from "../../support/loop-harness.js";
import { cleanup, exited, concurrent as test, setKata, waitFor, within } from "../../support/loop-fixture.js";

afterAll(() => cleanup());

const issue = (id, over = {}) => ({ short_id: id, title: `Issue ${id}`, status: "open", labels: [], owner: null, priority: 2, created_at: `2026-01-01T00:00:0${"abcdefg".indexOf(id) + 1}Z`, metadata: { "intake.done": "done", "work.status": "ready" }, comments: [], ...over });
const statusDir = (fx) => join(fx.repo, ".git/roundhouse");
const ended = (fx) => { const d = join(statusDir(fx), "scopes/ended"); return existsSync(d) ? readdirSync(d).map((n) => JSON.parse(readFileSync(join(d, n), "utf8"))) : []; };
const claims = (fx, id) => fx.count("kata.log", new RegExp(`\\bclaim ${id} --if-unowned`));
const lanes = (fx) => readScopes(statusDir(fx)).scopes.filter((s) => s.batch).map((s) => s.issue).sort();

// `roundhouse run --session pane <args>` in this process while loop runs: its signal (SIGUSR2) reaches that loop.
async function hand(fx, loop, args) {
	const h = start({ argv: ["run", "--session", "pane", ...args], cwd: fx.repo, env: fx.env, run: fx.loopRun, spawn: fx.loopSpawn, clock: fx.clock, exit: () => {},
		kill: (pid, signal) => loop.handle.signal(signal), stdout: () => {}, stderr: () => {} });
	return fx.track(within(h.exited, 15_000, `run ${args.join(" ")}`));
}

// Four ready issues (a, b, c, d) and a manual Run's e beside the loop's one slot (g1): b and c are linked, so the boost
// can start a, b and d together, never c. The model expects no overlap anywhere else.
async function busyLoop() {
	const fx = await fixture();
	setKata(fx, (s) => {
		for (const id of ["a", "b", "c", "d", "e"]) s.issues[id] = issue(id);
		s.issues.b.related = ["c"];
		s.issues.c.related = ["b"];
	});
	writeFileSync(fx.f("judge.answer"), JSON.stringify({ overlap: 0 }));
	for (const id of ["g1", "a", "b", "c", "d", "e"]) writeFileSync(fx.f(`linger-${id}`), "");
	const loop = startLoop(fx, ["--slots", "1"]);
	fx.kill = (pid, signal) => loop.handle.signal(signal); // the controls' SIGUSR2 reaches this loop
	await waitFor(fx, "g1 in the loop's one slot", () => existsSync(fx.f("omp-g1.started")));
	expect(await hand(fx, loop, ["--issue", "e"])).toBe(0);
	await waitFor(fx, "e's manual Run", () => existsSync(fx.f("omp-e.started")));
	let s;
	await waitFor(fx, "the boost offer", async () => (s = await status(fx)).boost?.starts?.length > 0);
	return { fx, loop, s };
}

test("four ready, two colliding: the loop offers exactly three, the preview writes nothing, a stale plan is refused with the new one, and This batch runs three temporary slots that retire one by one and never refill", async () => {
	const { fx, loop, s } = await busyLoop();
	expect(s.boost).toEqual({ slots: 1, busy: 1, starts: [{ role: "generator", id: "a", title: "Issue a" }, { role: "generator", id: "b", title: "Issue b" }, { role: "generator", id: "d", title: "Issue d" }],
		waits: [{ id: "c", title: "Issue c", why: "linked in kata", with: "b" }] });
	// the preview claimed, saved and resized nothing; the manual Run's issue is no pick
	for (const id of ["a", "b", "c", "d"]) expect(claims(fx, id)).toBe(0);
	expect(readScopes(statusDir(fx)).scopes.map((r) => r.issue)).toEqual(["e"]);
	expect(s.slots).toBe(1);
	// the tower hands that same offer to the Queue and the dashboard, under the loop's own (numeric) run
	expect(s.run).toEqual(expect.any(Number));
	const tower = JSON.parse((await cli(fx, ["tower", "--project", fx.repo])).out);
	expect(tower.shell.projects[0].boost).toMatchObject({ from: 1, add: 3, expect: "a,b,d", owner: String(s.run) });
	expect(Object.values(tower.shellIssues)[0].boost).toEqual(tower.shell.projects[0].boost);

	// a stale confirmation (another plan) and another loop's are refused, naming the plan now; nothing changes
	const stale = await cli(fx, ["--boost", "--batch", "--expect", "a,b,c"]);
	expect(stale).toMatchObject({ code: 1, err: expect.stringContaining("No slots added: the plan changed since you saw it: now a, b, d can start (you confirmed a, b, c). Check it and confirm again.") });
	expect(await cli(fx, ["--boost", "--batch", "--expect", "a,b,d", "--owner", "1"])).toMatchObject({ code: 1, err: expect.stringContaining("No slots added: the repo's loop changed since") });
	expect(lanes(fx)).toEqual([]);
	expect(existsSync(join(statusDir(fx), "start-error.json"))).toBe(false); // a control's refusal is no failed start

	const ok = await cli(fx, ["--boost", "--batch", "--expect", "a,b,d", "--owner", String(s.run)]);
	expect(ok).toMatchObject({ code: 0, out: expect.stringContaining("Added 3 temporary slots for this batch (a, b, d)") });
	await waitFor(fx, "three temporary slots running", () => ["a", "b", "d"].every((id) => existsSync(fx.f(`omp-${id}.started`))));
	let after = await status(fx);
	expect(after.slots).toBe(1); // the regular limit stays
	expect(after.runs.map((r) => [r.issue, Boolean(r.batch)]).sort()).toEqual([["a", true], ["b", true], ["d", true], ["e", false]]);
	expect(after.active.filter((r) => !r.scope).map((r) => r.id)).toEqual(["g1"]);
	await waitFor(fx, "no gain, no offer: c still collides with b", async () => (after = await status(fx)).boost === null);
	for (const id of ["a", "b", "d"]) expect(claims(fx, id)).toBe(1); // claimed once, by its own lane

	// a closes: its slot alone retires, and nothing else takes it
	writeFileSync(fx.f("evaluate-a"), "close");
	fx.release("a");
	await waitFor(fx, "a's evaluator", () => fx.jsonl().some((r) => r.id === "a" && r.role === "generator"));
	fx.release("a");
	await waitFor(fx, "a's slot retired", () => ended(fx).some((r) => r.issue === "a" && r.batch && r.outcome.status === "closed"));
	expect(lanes(fx)).toEqual(["b", "d"]);
	expect(loop.out).toContain("a  its temporary slot retired: closed");

	// d waits on you: its slot retires too, and c, which only waits for b, is never taken by a temporary slot
	writeFileSync(fx.f("ask-d"), "Which shortcut should open search?");
	fx.release("d");
	await waitFor(fx, "d's slot retired, held for you", () => ended(fx).some((r) => r.issue === "d" && r.outcome.status === "held"));
	expect(lanes(fx)).toEqual(["b"]);
	expect(claims(fx, "c")).toBe(0);

	loop.stop();
	for (const id of ["g1", "b", "e"]) fx.release(id);
	await exited(fx, loop, "the drained loop to exit");
}, 120_000);

test("Keep slots raises the regular limit instead: the three start in regular slots, no temporary slot is saved, and the loop keeps the count", async () => {
	const { fx, loop, s } = await busyLoop();
	const ok = await cli(fx, ["--boost", "--keep", "--expect", "a,b,d", "--owner", String(s.run)]);
	expect(ok).toMatchObject({ code: 0, out: expect.stringContaining("to run 4 slots (was 1): a, b, d can start now") });
	await waitFor(fx, "the three in regular slots", () => ["a", "b", "d"].every((id) => existsSync(fx.f(`omp-${id}.started`))));
	const after = await status(fx);
	expect(after.slots).toBe(4);
	expect(lanes(fx)).toEqual([]);
	expect(after.active.filter((r) => !r.scope).map((r) => r.id).sort()).toEqual(["a", "b", "d", "g1"]);
	expect(claims(fx, "c")).toBe(0);
	// with every slot busy and c held by b, nothing more is offered
	expect(after.boost).toBeNull();

	loop.stop();
	for (const id of ["g1", "a", "b", "d", "e"]) fx.release(id);
	await exited(fx, loop, "the drained loop to exit");
}, 120_000);

test("a batch's saved slots outlive the loop: the next loop runs them beside its full slots, and one whose issue already waits on you retires without a session", async () => {
	const fx = await fixture();
	setKata(fx, (s) => {
		s.issues.x = issue("x");
		s.issues.y = issue("y", { metadata: { "intake.done": "done", "work.status": "ready", "work.attention": "needs-human" } });
	});
	writeFileSync(fx.f("judge.answer"), JSON.stringify({ overlap: 0 }));
	for (const id of ["g1", "x"]) writeFileSync(fx.f(`linger-${id}`), "");
	const plan = { integration: "issue", publish: "merge", base: "main", autoMerge: false };
	for (const id of ["x", "y"]) createScope(statusDir(fx), { kind: "issue", issue: id, models: { generator: null, evaluator: null }, plan, batch: true });
	const loop = startLoop(fx, ["--slots", "1"]);
	await waitFor(fx, "g1 and x's temporary slot", () => existsSync(fx.f("omp-g1.started")) && existsSync(fx.f("omp-x.started")));
	await waitFor(fx, "y's slot retired", () => ended(fx).some((r) => r.issue === "y" && r.outcome.status === "held"));
	expect(claims(fx, "y")).toBe(0);
	const s = await status(fx);
	expect(s.runs).toMatchObject([{ issue: "x", batch: true, sessions: [{ id: "x", role: "generator" }] }]);
	expect(s.active.find((r) => r.id === "x").scope).toBe(s.runs[0].id);
	loop.stop();
	fx.release("g1");
	fx.release("x");
	await exited(fx, loop, "the drained loop to exit");
}, 90_000);
