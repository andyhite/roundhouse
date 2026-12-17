// What the loop decides, run in-process: the capacity boost. The loop's admission projects what more workers would start
// (board.json boost, status --json), roundhouse --boost takes exactly that plan (--batch: a temporary slot per issue;
// --keep: more regular slots), and a batch's slots retire one by one. Run on test/support/loop-harness.js (startLoop with
// the fixture's fake commands and a fake clock; no process starts).
import { afterAll, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startLoop as start } from "../../../src/loop/loop.ts";
import { batchId, commitBatch, createScope, readScopes, restageScope } from "../../../src/loop/scopes.ts";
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

// `roundhouse --boost <args>` in this process, its commands through via(cmd, opts, run) (run: the fixture's). Untracked, as
// handVia in loop-runs.test.js: a hook may wait for the loop (waitFor moves its clock) while the apply is mid-way.
async function boostVia(fx, loop, args, via) {
	const out = [], err = [], run = fx.loopRun;
	const h = start({ argv: ["--boost", ...args], cwd: fx.repo, env: fx.env, run: (cmd, opts) => via(cmd, opts, run), spawn: fx.loopSpawn, alive: fx.alive, platform: fx.platform, clock: fx.clock, exit: () => {},
		kill: (pid, signal) => loop.handle.signal(signal), stdout: (t) => out.push(String(t)), stderr: (t) => err.push(String(t?.stack ?? t)) });
	const code = await within(h.exited, 30_000, `--boost ${args.join(" ")}`);
	return { code, out: out.join("\n"), err: err.join("\n") };
}
const staged = (fx) => readScopes(statusDir(fx)).starting.map((s) => s.issue).sort();
const planned = (fx, id) => existsSync(join(statusDir(fx), "plans", `${id}.json`));
// Two whole admissions of the loop after now (a SIGUSR2 starts the first at once).
async function round(fx, loop) {
	const from = fx.mark();
	loop.handle.signal("SIGUSR2");
	await fx.rounds("admit", 2, from);
}

test("a batch whose last issue is taken meanwhile starts none of it: the earlier lanes are withdrawn with their plans, nothing is claimed, and the Run that took it runs", async () => {
	const { fx, loop, s } = await busyLoop();
	let taken = null;
	const r = await boostVia(fx, loop, ["--batch", "--expect", "a,b,d", "--owner", String(s.run)], async (cmd, opts, run) => {
		// a and b are saved by now: a Run of d is started beside the apply, as a concurrent run --issue d would
		if (!taken && cmd[0] === "kata" && cmd[1] === "show" && cmd[2] === "d") {
			expect(staged(fx)).toEqual(["a", "b"]);
			taken = createScope(statusDir(fx), { issue: "d", models: { generator: null, evaluator: null }, plan: { integration: "issue", publish: "merge", base: "main" } });
		}
		return run(cmd, opts);
	});
	expect(r).toMatchObject({ code: 1, err: expect.stringContaining(`No slots added: d is taken: a Run of d is already active. Nothing of this batch started`) });
	expect(staged(fx)).toEqual([]);
	expect(lanes(fx)).toEqual([]);
	for (const id of ["a", "b"]) expect(planned(fx, id)).toBe(false);
	await waitFor(fx, "the Run of d", () => existsSync(fx.f("omp-d.started")));
	await round(fx, loop);
	for (const id of ["a", "b"]) expect(claims(fx, id)).toBe(0);
	expect(claims(fx, "d")).toBe(1);
	expect(readScopes(statusDir(fx)).scopes.find((x) => x.issue === "d").id).toBe(taken.id);
	loop.stop();
	for (const id of ["g1", "d", "e"]) fx.release(id);
	await exited(fx, loop, "the drained loop to exit");
}, 120_000);

test("a batch whose second kata read fails starts none of it: every lane is withdrawn and nothing is claimed", async () => {
	const { fx, loop, s } = await busyLoop();
	let lists = 0;
	const r = await boostVia(fx, loop, ["--batch", "--expect", "a,b,d", "--owner", String(s.run)], async (cmd, opts, run) => {
		if (cmd[0] === "kata" && cmd[1] === "list" && ++lists === 2) {
			expect(staged(fx)).toEqual(["a", "b", "d"]);
			return { code: 1, out: "", err: "kata: database is locked" };
		}
		return run(cmd, opts);
	});
	expect(lists).toBe(2);
	expect(r).toMatchObject({ code: 1, err: expect.stringContaining("No slots added: kata couldn't be read again") });
	expect(staged(fx)).toEqual([]);
	expect(lanes(fx)).toEqual([]);
	for (const id of ["a", "b", "d"]) expect(planned(fx, id)).toBe(false);
	await round(fx, loop);
	for (const id of ["a", "b", "d"]) expect(claims(fx, id)).toBe(0);
	loop.stop();
	for (const id of ["g1", "e"]) fx.release(id);
	await exited(fx, loop, "the drained loop to exit");
}, 120_000);

test("the loop's rounds while a batch is being saved admit none of it; once all is checked the whole batch starts, each claimed once", async () => {
	const { fx, loop, s } = await busyLoop();
	let ticked = false;
	const r = await boostVia(fx, loop, ["--batch", "--expect", "a,b,d", "--owner", String(s.run)], async (cmd, opts, run) => {
		// every lane saved and kata read again: its plans are being frozen
		if (!ticked && cmd[0] === "kata" && cmd[1] === "show" && staged(fx).length === 3) {
			ticked = true;
			await round(fx, loop);
			await round(fx, loop);
			for (const id of ["a", "b", "d"]) expect(claims(fx, id)).toBe(0);
			expect(lanes(fx)).toEqual([]);
		}
		return run(cmd, opts);
	});
	expect(ticked).toBe(true);
	expect(r).toMatchObject({ code: 0, out: expect.stringContaining("Added 3 temporary slots for this batch (a, b, d)") });
	await waitFor(fx, "three temporary slots running", () => ["a", "b", "d"].every((id) => existsSync(fx.f(`omp-${id}.started`))));
	expect(lanes(fx)).toEqual(["a", "b", "d"]);
	expect(staged(fx)).toEqual([]);
	for (const id of ["a", "b", "d"]) expect(claims(fx, id)).toBe(1);
	loop.stop();
	for (const id of ["g1", "a", "b", "d", "e"]) fx.release(id);
	await exited(fx, loop, "the drained loop to exit");
}, 120_000);

test("the same batch applied twice at once never leaves part of it: one apply takes it whole or neither does, and each issue is claimed at most once", async () => {
	const { fx, loop, s } = await busyLoop();
	const args = ["--boost", "--batch", "--expect", "a,b,d", "--owner", String(s.run)];
	const [one, two] = await Promise.all([cli(fx, args), cli(fx, args)]);
	expect([one.code, two.code]).toContain(1);
	expect(staged(fx)).toEqual([]);
	const took = one.code === 0 || two.code === 0;
	expect(lanes(fx)).toEqual(took ? ["a", "b", "d"] : []);
	// and again, once it has: refused, the lanes as they are
	if (!took) expect((await cli(fx, args)).code).toBe(0);
	const again = await cli(fx, args);
	expect(again).toMatchObject({ code: 1, err: expect.stringContaining("No slots added") });
	expect(lanes(fx)).toEqual(["a", "b", "d"]);
	await waitFor(fx, "three temporary slots running", () => ["a", "b", "d"].every((id) => existsSync(fx.f(`omp-${id}.started`))));
	await round(fx, loop);
	for (const id of ["a", "b", "d"]) expect(claims(fx, id)).toBe(1);
	loop.stop();
	for (const id of ["g1", "a", "b", "d", "e"]) fx.release(id);
	await exited(fx, loop, "the drained loop to exit");
}, 120_000);

test("an apply cut off mid-way: before its batch was made active the loop withdraws its lanes and the plans it kept; after, the batch runs whole and its batch file goes once its lanes end", async () => {
	const fx = await fixture();
	setKata(fx, (s) => { for (const id of ["x", "y"]) s.issues[id] = issue(id); });
	writeFileSync(fx.f("judge.answer"), JSON.stringify({ overlap: 0 }));
	for (const id of ["g1", "y"]) writeFileSync(fx.f(`linger-${id}`), "");
	writeFileSync(fx.f("evaluate-y"), "close");
	const dir = statusDir(fx), dead = 2 ** 30, models = { generator: null, evaluator: null };
	const plan = { integration: "issue", publish: "merge", base: "main", autoMerge: false };
	// x: saved and its plan kept, then the apply died before its batch was made active
	const cut = createScope(dir, { issue: "x", models, plan, batch: true, stage: batchId() }, Date.now(), dead);
	restageScope(dir, { ...cut, starting: { ...cut.starting, kept: true } });
	mkdirSync(join(dir, "plans"), { recursive: true });
	writeFileSync(join(dir, "plans", "x.json"), JSON.stringify({ ...plan, at: new Date().toISOString() }));
	// y: its batch made active, then the apply died
	const done = batchId();
	createScope(dir, { issue: "y", models, plan, batch: true, stage: done }, Date.now(), dead);
	commitBatch(dir, done);
	expect(lanes(fx)).toEqual(["y"]);
	expect(staged(fx)).toEqual(["x"]);
	const loop = startLoop(fx, ["--slots", "1"]);
	await waitFor(fx, "x's cut-off lane withdrawn", () => !existsSync(join(dir, "scopes", "x.json")));
	expect(planned(fx, "x")).toBe(false);
	expect(loop.out).toContain("x  Run");
	await waitFor(fx, "y's lane running", () => existsSync(fx.f("omp-y.started")));
	fx.release("y");
	await waitFor(fx, "y's evaluator", () => fx.jsonl().some((r) => r.id === "y" && r.role === "generator"));
	fx.release("y");
	await waitFor(fx, "y's lane retired once it closes", () => ended(fx).some((r) => r.issue === "y" && r.batch && r.outcome.status === "closed"));
	await round(fx, loop);
	expect(existsSync(join(dir, "scopes", `${done}.batch`))).toBe(false);
	expect(claims(fx, "x")).toBe(0);
	loop.stop();
	fx.release("g1");
	await exited(fx, loop, "the drained loop to exit");
}, 120_000);
