// What the loop decides, run in-process: the capacity boost. The loop's admission projects what more workers would start
// (board.json boost, status --json), roundhouse --boost hands the loop the plan the person confirmed and the loop, its
// owner, takes exactly that plan or refuses it before anything changes (--batch: a temporary slot per issue; --keep: more
// regular slots), and a batch's slots retire one by one. Run on test/support/loop-harness.js (startLoop with the
// fixture's fake commands and a fake clock; no process starts).
import { afterAll, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startLoop as start } from "../../../src/loop/loop.ts";
import { batchId, commitBatch, createScope, readScopes, restageScope } from "../../../src/loop/scopes.ts";
import { cli, fixture, startLoop, status } from "../../support/loop-harness.js";
import { cleanup, exited, concurrent as test, readRecord, setKata, waitFor, within } from "../../support/loop-fixture.js";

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
// can start a, b and d together, never c. The model expects no overlap anywhere else. config: the fixture's.
async function busyLoop(config) {
	const fx = await fixture(config);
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
		waits: [{ id: "c", title: "Issue c", why: "linked in kata", with: "b" }], plan: expect.stringMatching(/^[0-9a-f]{16}$/) });
	// the preview claimed, saved and resized nothing; the manual Run's issue is no pick
	for (const id of ["a", "b", "c", "d"]) expect(claims(fx, id)).toBe(0);
	expect(readScopes(statusDir(fx)).scopes.map((r) => r.issue)).toEqual(["e"]);
	expect(s.slots).toBe(1);
	// the tower hands that same offer to the Queue and the dashboard, under the loop's own (numeric) run
	expect(s.run).toEqual(expect.any(Number));
	const tower = JSON.parse((await cli(fx, ["tower", "--project", fx.repo])).out);
	expect(tower.shell.projects[0].boost).toMatchObject({ from: 1, add: 3, expect: "a,b,d", plan: s.boost.plan, owner: String(s.run) });
	expect(Object.values(tower.shellIssues)[0].boost).toEqual(tower.shell.projects[0].boost);

	// a stale confirmation (another plan) and another loop's are refused, naming the plan now; nothing changes
	const stale = await cli(fx, ["--boost", "--batch", "--expect", "a,b,c", "--plan", s.boost.plan]);
	expect(stale).toMatchObject({ code: 1, err: expect.stringContaining("No slots added: the plan changed since you saw it: now a, b, d can start (you confirmed a, b, c). Check it and confirm again.") });
	expect(await cli(fx, ["--boost", "--batch", "--expect", "a,b,d", "--plan", "0123456789abcdef"])).toMatchObject({ code: 1, err: expect.stringContaining("No slots added: the plan changed since you saw it: a, b, d still start, but that plan isn't the loop's now") });
	expect(await cli(fx, ["--boost", "--batch", "--expect", "a,b,d", "--plan", s.boost.plan, "--owner", "1"])).toMatchObject({ code: 1, err: expect.stringContaining("No slots added: the repo's loop changed since") });
	expect(lanes(fx)).toEqual([]);
	expect(existsSync(join(statusDir(fx), "start-error.json"))).toBe(false); // a control's refusal is no failed start

	const ok = await cli(fx, ["--boost", "--batch", "--expect", "a,b,d", "--plan", s.boost.plan, "--owner", String(s.run)]);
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
	const ok = await cli(fx, ["--boost", "--keep", "--expect", "a,b,d", "--plan", s.boost.plan, "--owner", String(s.run)]);
	expect(ok).toMatchObject({ code: 0, out: expect.stringContaining("runs 4 slots now (was 1): a, b, d can start now") });
	expect(readFileSync(join(statusDir(fx), "slots"), "utf8")).toBe(JSON.stringify({ run: s.run, slots: 4 })); // applied before the answer, not queued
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

const staged = (fx) => readScopes(statusDir(fx)).starting.map((s) => s.issue).sort();
const planned = (fx, id) => existsSync(join(statusDir(fx), "plans", `${id}.json`));
const boostArgs = (s, mode = "--batch") => ["--boost", mode, "--expect", s.boost.starts.map((x) => x.id).join(","), "--plan", s.boost.plan, "--owner", String(s.run)];
// Two whole admissions of the loop after now (a SIGUSR2 starts the first at once).
async function round(fx, loop) {
	const from = fx.mark();
	loop.handle.signal("SIGUSR2");
	await fx.rounds("admit", 2, from);
}

// The collision judge as the loop asks it: loop.via records each clash question's pair as [A (in progress), B] titles, and
// answers git for the branches in files (branch -> its changed files), as a branch the issue's work.branch names.
function judging(loop, files = {}) {
	const judged = [];
	loop.via = async (cmd, opts, run) => {
		if (cmd[0] === "omp" && opts.input?.includes("Two coding agents would build")) {
			const state = JSON.parse(opts.input.slice(opts.input.indexOf("STATE:\n") + 7));
			judged.push([state["work A (in progress)"].title, state["work B"].title]);
		}
		const branch = cmd[0] === "git" && (cmd[1] === "rev-parse" ? cmd.at(-1).replace("refs/heads/", "") : cmd[1] === "diff" ? cmd.at(-1).replace("main...", "") : null);
		if (branch && branch in files) return { code: 0, out: cmd[1] === "diff" ? files[branch].join("\n") : "", err: "" };
		return run(cmd, opts);
	};
	return judged;
}

test("with every slot busy the loop judges a new pair once, in the background, for the offer; rounds and a quarter hour ask nothing more; a change to the ticket's text, an entry, a link or its files asks again, and the confirmation and the fill reuse the answer", async () => {
	const fx = await fixture();
	setKata(fx, (s) => { s.issues.a = issue("a", { body: "Make the search faster." }); });
	writeFileSync(fx.f("judge.answer"), JSON.stringify({ overlap: 0 }));
	for (const id of ["g1", "a"]) writeFileSync(fx.f(`linger-${id}`), "");
	const loop = startLoop(fx, ["--slots", "1"]);
	fx.kill = (pid, signal) => loop.handle.signal(signal);
	const files = {}, judged = judging(loop, files);
	await waitFor(fx, "g1 in the loop's one slot", () => existsSync(fx.f("omp-g1.started")));
	let s;
	await waitFor(fx, "the offer", async () => (s = await status(fx)).boost?.starts?.length > 0);
	expect(s.boost.starts.map((x) => x.id)).toEqual(["a"]);
	expect(judged).toEqual([["Issue one", "Issue a"]]); // judged while the slot was full: the fill had nothing to admit
	await fx.assertQuiet(15, "a pair judged again with nothing changed", () => judged.length === 1);
	expect((await status(fx)).boost.plan).toBe(s.boost.plan);
	const changes = [
		["its text", () => setKata(fx, (k) => { k.issues.a.body = "Make the search faster, and cache it."; })],
		["an acceptance entry", () => setKata(fx, (k) => { k.issues.a.children = [{ short_id: "a1", title: "p95 under 100 ms", status: "open" }]; })],
		["a dependency", () => setKata(fx, (k) => { k.issues.a.related = ["z"]; })],
		["the files its branch changes", () => { files["feat/a"] = ["src/search.ts"]; setKata(fx, (k) => { k.issues.a.metadata["work.branch"] = "feat/a"; }); }],
	];
	for (const [what, change] of changes) {
		const n = judged.length;
		change();
		await waitFor(fx, `a judged again for ${what}`, () => judged.length > n);
		expect(judged.slice(n)).toEqual([["Issue one", "Issue a"]]);
		await fx.assertQuiet(2, `a judged more than once for ${what}`, () => judged.length === n + 1);
	}
	// back to what the last but one judgment stood on: that answer is still kept, nothing is asked
	setKata(fx, (k) => { delete k.issues.a.metadata["work.branch"]; });
	await fx.assertQuiet(2, "a kept judgment asked again", () => judged.length === 5);
	await waitFor(fx, "the offer now", async () => (s = await status(fx)).boost?.starts?.length > 0);
	expect(await cli(fx, boostArgs(s, "--keep"))).toMatchObject({ code: 0, out: expect.stringContaining("runs 2 slots now (was 1): a can start now") });
	await waitFor(fx, "a in the new slot", () => existsSync(fx.f("omp-a.started")));
	expect(judged.length).toBe(5); // the owner's check and the fill's clash check took the kept answer
	loop.via = null;
	loop.stop();
	for (const id of ["g1", "a"]) fx.release(id);
	await exited(fx, loop, "the drained loop to exit");
}, 120_000);

test("a pair the judge hasn't answered keeps its issue out of the offer, though the fill's fallback would let it start; once the judge answers, it is offered", async () => {
	const fx = await fixture();
	setKata(fx, (s) => { s.issues.a = issue("a", { metadata: { "intake.done": "done", "work.status": "ready", "work.branch": "feat/a" } }); });
	for (const id of ["g1", "a"]) writeFileSync(fx.f(`linger-${id}`), "");
	const loop = startLoop(fx, ["--slots", "1"]);
	fx.kill = (pid, signal) => loop.handle.signal(signal);
	// different areas: with no answer, clashReason would let the fill start a beside g1
	const judged = judging(loop, { "feat/g1": ["src/loop/x.ts"], "feat/a": ["docs-site/pages/y.md"] });
	await waitFor(fx, "g1 in the loop's one slot", () => existsSync(fx.f("omp-g1.started")));
	setKata(fx, (k) => { k.issues.g1.metadata["work.branch"] = "feat/g1"; });
	await waitFor(fx, "the judge asked", () => judged.length > 0);
	await fx.assertQuiet(3, "an offer with an unjudged pair", async () => (await status(fx)).boost === null);
	writeFileSync(fx.f("judge.answer"), JSON.stringify({ overlap: 0.1 }));
	let s;
	await waitFor(fx, "the offer once the judge answers", async () => (s = await status(fx)).boost?.starts?.length > 0);
	expect(s.boost.starts.map((x) => x.id)).toEqual(["a"]);
	loop.via = null;
	setKata(fx, (k) => { delete k.issues.g1.metadata["work.branch"]; });
	loop.stop();
	for (const id of ["g1", "a"]) fx.release(id);
	await exited(fx, loop, "the drained loop to exit");
}, 120_000);

test("a batch whose last issue is taken meanwhile starts none of it: the earlier lanes are withdrawn with their plans, nothing is claimed, and the Run that took it runs", async () => {
	const { fx, loop, s } = await busyLoop();
	let taken = null;
	loop.via = async (cmd, opts, run) => {
		// the loop has saved a and b and reads d's plan: a Run of d is started beside it, as a concurrent run --issue d would
		if (!taken && cmd[0] === "kata" && cmd[1] === "show" && cmd[2] === "d" && staged(fx).length === 2) {
			expect(staged(fx)).toEqual(["a", "b"]);
			taken = createScope(statusDir(fx), { issue: "d", models: { generator: null, evaluator: null }, plan: { integration: "issue", publish: "merge", base: "main" } });
		}
		return run(cmd, opts);
	};
	const r = await cli(fx, boostArgs(s));
	expect(taken).not.toBeNull();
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
	let failed = false;
	loop.via = async (cmd, opts, run) => {
		if (!failed && cmd[0] === "kata" && cmd[1] === "list" && staged(fx).length === 3) {
			failed = true;
			return { code: 1, out: "", err: "kata: database is locked" };
		}
		return run(cmd, opts);
	};
	const r = await cli(fx, boostArgs(s));
	expect(failed).toBe(true);
	expect(r).toMatchObject({ code: 1, err: expect.stringContaining("No slots added: kata couldn't be read again") });
	expect(staged(fx)).toEqual([]);
	expect(lanes(fx)).toEqual([]);
	for (const id of ["a", "b", "d"]) expect(planned(fx, id)).toBe(false);
	loop.via = null;
	await round(fx, loop);
	for (const id of ["a", "b", "d"]) expect(claims(fx, id)).toBe(0);
	loop.stop();
	for (const id of ["g1", "e"]) fx.release(id);
	await exited(fx, loop, "the drained loop to exit");
}, 120_000);

test("while the loop saves a batch none of it is active or claimed; once all is checked the whole batch starts, each claimed once", async () => {
	const { fx, loop, s } = await busyLoop();
	let seen = false;
	loop.via = async (cmd, opts, run) => {
		// every lane saved and kata read again: its plans are being frozen
		if (!seen && cmd[0] === "kata" && cmd[1] === "show" && staged(fx).length === 3) {
			seen = true;
			expect(lanes(fx)).toEqual([]);
			for (const id of ["a", "b", "d"]) expect(claims(fx, id)).toBe(0);
		}
		return run(cmd, opts);
	};
	const r = await cli(fx, boostArgs(s));
	expect(seen).toBe(true);
	expect(r).toMatchObject({ code: 0, out: expect.stringContaining("Added 3 temporary slots for this batch (a, b, d)") });
	await waitFor(fx, "three temporary slots running", () => ["a", "b", "d"].every((id) => existsSync(fx.f(`omp-${id}.started`))));
	expect(lanes(fx)).toEqual(["a", "b", "d"]);
	expect(staged(fx)).toEqual([]);
	for (const id of ["a", "b", "d"]) expect(claims(fx, id)).toBe(1);
	loop.stop();
	for (const id of ["g1", "a", "b", "d", "e"]) fx.release(id);
	await exited(fx, loop, "the drained loop to exit");
}, 120_000);

test("the same batch confirmed twice at once never leaves part of it: the loop takes one whole and refuses the other, and each issue is claimed once", async () => {
	const { fx, loop, s } = await busyLoop();
	const [one, two] = await Promise.all([cli(fx, boostArgs(s)), cli(fx, boostArgs(s))]);
	expect([one.code, two.code].sort()).toEqual([0, 1]);
	expect([one, two].find((r) => r.code === 1).err).toContain("No slots added");
	expect(staged(fx)).toEqual([]);
	expect(lanes(fx)).toEqual(["a", "b", "d"]);
	// and again, once it has: refused, the lanes as they are
	expect(await cli(fx, boostArgs(s))).toMatchObject({ code: 1, err: expect.stringContaining("No slots added") });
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

// Each input the plan stands on, changed after the offer was read while kata's ready ids stay the same: the loop, the
// owner, refuses the confirmation it was made for, and nothing is saved, claimed or resized. change(fx, loop, s) makes the
// change and returns a predicate on status that holds once the loop has seen it (or nothing); err: what the refusal says.
const refusals = [
	["a role changed on the same id (a now waits for review)", (fx) => setKata(fx, (k) => { k.issues.a.metadata["work.status"] = "review"; }), "a would start as evaluator now (was generator)"],
	["the regular limit changed", (fx, loop, s) => { writeFileSync(join(statusDir(fx), "slots"), JSON.stringify({ run: s.run, slots: 2 })); return (t) => t.slots === 2; }, "No slots added: "],
	["the loop was paused", (fx) => cli(fx, ["--pause"]), "No slots added: the loop is paused"],
	["the loop is draining", (fx, loop) => { loop.stop(); }, "No slots added: the loop is stopping"],
	["its provider is failing", (fx) => writeFileSync(fx.records().map((n) => readRecord(fx, n)).find((r) => r.id === "g1").stateFile, JSON.stringify({ state: "retrying", since: new Date(fx.clock.now()).toISOString(), activity: new Date(fx.clock.now()).toISOString(), tool: null, retry: { attempt: 2, maxAttempts: 10, error: "503 overloaded", model: "x" } })), "No slots added: more slots would start nothing now"],
	["a's budget ran out", (fx) => {
		writeFileSync(join(statusDir(fx), "budgets.json"), JSON.stringify({ a: 0.5 }));
		writeFileSync(join(statusDir(fx), "log.jsonl"), `${JSON.stringify({ id: "a", role: "generator", end: new Date(fx.clock.now()).toISOString(), omp: { cost: 1 } })}\n`);
	}, "now b, d can start (you confirmed a, b, d)"],
	["the screen locked", (fx) => writeFileSync(fx.f("screen-locked"), ""), "No slots added: the screen is locked", { holdWhenLocked: true }],
	["a new collision with running work (d now linked to g1)", (fx) => setKata(fx, (k) => { k.issues.d.related = ["g1"]; }), "now a, b can start (you confirmed a, b, d)"],
	["other work took a reservation (a manual Run of c)", (fx, loop) => hand(fx, loop, ["--issue", "c"]), "the plan changed since you saw it"],
	["a higher priority issue arrived", (fx) => setKata(fx, (k) => { k.issues.h = issue("a", { short_id: "h", title: "Issue h", priority: 0 }); }), "now h, a, b, d can start (you confirmed a, b, d)"],
];
for (const [what, change, err, config] of refusals) {
	test(`a boost confirmed before ${what} is refused by the loop before anything changes, naming the plan now`, async () => {
		const { fx, loop, s } = await busyLoop(config);
		const seen = await change(fx, loop, s);
		if (typeof seen === "function") await waitFor(fx, "the loop to see it", async () => seen(await status(fx)));
		for (const mode of ["--batch", "--keep"]) {
			const r = await cli(fx, ["--boost", mode, "--expect", "a,b,d", "--plan", s.boost.plan, "--owner", String(s.run)]);
			expect(r).toMatchObject({ code: 1, out: "", err: expect.stringContaining(err) });
		}
		expect(lanes(fx)).toEqual([]); // no temporary slot
		expect(readScopes(statusDir(fx)).scopes.filter((x) => x.batch)).toEqual([]);
		const after = await status(fx);
		expect(after.slots).toBe(what === "the regular limit changed" ? 2 : 1); // the boost resized nothing
		if (!["the regular limit changed", "a role changed on the same id (a now waits for review)"].includes(what)) for (const id of ["a", "b", "d"]) expect(claims(fx, id)).toBe(0);
		loop.stop();
		for (const id of ["g1", "a", "b", "c", "d", "e", "h"]) fx.release(id);
		await exited(fx, loop, "the drained loop to exit");
	}, 120_000);
}

test("a request filed for an earlier loop run is answered by the next loop with a refusal, and the next loop takes its own plan", async () => {
	const fx = await fixture();
	mkdirSync(join(statusDir(fx), "boosts"), { recursive: true });
	const stale = join(statusDir(fx), "boosts", "1-1-old.json");
	writeFileSync(stale, JSON.stringify({ run: 1, mode: "keep", expect: ["a", "b", "d"], plan: "0123456789abcdef" }));
	writeFileSync(join(statusDir(fx), "boosts", "0-0-gone.json.taken"), "{}"); // an earlier loop took it and died: nobody waits on it
	setKata(fx, (k) => { for (const id of ["a", "b"]) k.issues[id] = issue(id); });
	writeFileSync(fx.f("judge.answer"), JSON.stringify({ overlap: 0 }));
	for (const id of ["g1", "a", "b"]) writeFileSync(fx.f(`linger-${id}`), "");
	const loop = startLoop(fx, ["--slots", "1"]);
	fx.kill = (pid, signal) => loop.handle.signal(signal);
	const answer = join(statusDir(fx), "boosts", "1-1-old.answer");
	await waitFor(fx, "the stale request's answer", () => existsSync(answer));
	expect(JSON.parse(readFileSync(answer, "utf8"))).toEqual({ ok: false, text: expect.stringMatching(/^No slots added: it was for loop run 1, and loop run \d+ runs now: read it again\.$/) });
	expect(existsSync(join(statusDir(fx), "boosts", "0-0-gone.json.taken"))).toBe(false);
	let s;
	await waitFor(fx, "the offer", async () => (s = await status(fx)).boost?.starts?.length > 0);
	expect(s.slots).toBe(1);
	const ok = await cli(fx, ["--boost", "--keep", "--expect", s.boost.starts.map((x) => x.id).join(","), "--plan", s.boost.plan, "--owner", String(s.run)]);
	expect(ok).toMatchObject({ code: 0, out: expect.stringContaining("runs 3 slots now (was 1)") });
	expect((await status(fx)).slots).toBe(3);
	loop.stop();
	for (const id of ["g1", "a", "b"]) fx.release(id);
	await exited(fx, loop, "the drained loop to exit");
}, 120_000);
