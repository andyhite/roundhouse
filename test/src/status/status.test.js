import { expect, spyOn } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { history, main } from "../../../src/status/status.ts";
import { concurrent as test } from "../../support/loop-fixture.js";
import { repoWorld } from "../../support/repo-world.js";

// Each command runs in-process on a repo world: no process, no real git, no real time.
function fixture({ identified = true } = {}) {
	const w = repoWorld({ prefix: "status-" });
	const r = identified ? w.identified(join(w.base, "repo")) : w.repo(join(w.base, "repo"));
	const state = identified ? r.state : join(w.env.XDG_STATE_HOME, "roundhouse/projects/none");
	const put = (file, data) => { mkdirSync(join(state, file, ".."), { recursive: true }); writeFileSync(join(state, file), JSON.stringify(data)); };
	return { w, dir: r.dir, state, sha: r.refs.get("main"), put, cli: (...args) => w.main(main, args, { cwd: r.dir }) };
}

test("status and history need neither initialization nor Tern and create no state", async () => {
	const f = fixture();
	const r = (await f.cli("status", "--json"));
	expect(r.code).toBe(0);
	expect(JSON.parse(r.out)).toMatchObject({ running: false, pid: null, main: { sha: f.sha, status: "unknown" }, active: [], pending: [], unreadable: [], recent: [], stateProblem: null });
	expect(JSON.parse((await f.cli("history", "--json")).out)).toEqual([]);
	expect(readdirSync(f.state)).toEqual(["project.json"]); // the identity's record, nothing the commands added
});

// A repo roundhouse init never set up has no state dir to read: status says why and the next step, and makes nothing, in
// the repo or in the user's state home.
test("status --json in a repo with no identity reports the problem and creates nothing", async () => {
	const f = fixture({ identified: false });
	const tree = (d) => (existsSync(d) ? readdirSync(d, { recursive: true }).sort() : null);
	const before = [tree(f.dir), tree(f.w.env.XDG_STATE_HOME)];
	const r = await f.cli("status", "--json");
	expect(r.code).toBe(0);
	expect(JSON.parse(r.out)).toMatchObject({ running: false, active: [], pending: [], recent: [], stateProblem: { why: expect.stringContaining("no roundhouse identity"), next: expect.stringContaining("roundhouse init") } });
	expect((await f.cli("status")).out).toContain("No state: ");
	expect(JSON.parse((await f.cli("history", "--json")).out)).toEqual([]);
	expect([tree(f.dir), tree(f.w.env.XDG_STATE_HOME)]).toEqual(before);
});

test("status separates saved active and blocked runs, ignores sidecars and reports main and costs", async () => {
	const f = fixture();
	f.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, token: "owner" });
	f.put("runs/a.json", { runId: "a", id: "g1", role: "generator", state: "running", title: "Active", start: 1, ompFile: join(f.state, "runs/a.omp.json") });
	f.put("runs/a.omp.json", { id: "session-a", file: "/nonexistent/transcript.jsonl" });
	f.put("runs/b.json", { runId: "b", id: "g2", role: "evaluator", state: "blocked", reason: "ambiguous launch", start: 2 });
	f.put("checks.json", { results: { [f.sha]: { status: "fail", at: 10 } }, repair: { sha: f.sha, issue: "fix1" } });
	const done = { runId: "done", id: "g0", role: "evaluator", status: "closed", exit: 0, end: "2026-01-01T00:00:00Z", omp: { session: "finished-session", cost: 1.25 }, handoff: { commit: f.sha } };
	writeFileSync(join(f.state, "log.jsonl"), JSON.stringify(done) + "\n");
	const before = readFileSync(join(f.state, "runs/a.json"), "utf8");
	const r = (await f.cli("status", "--json")), s = JSON.parse(r.out);
	expect(r.code).toBe(0);
	expect(s.running).toBe(true);
	expect(s.active.map((r) => [r.id, r.omp.session])).toEqual([["g1", "session-a"]]);
	expect(s.pending.map((r) => [r.id, r.reason])).toEqual([["g2", "ambiguous launch"]]);
	// a blocked run's steps, in order, naming its record
	expect(s.pending[0].clear.lead).toStartWith("Nothing is released or deleted for you.");
	expect(s.pending[0].clear.steps).toHaveLength(5);
	expect(s.pending[0].clear.steps[4][0]).toMatchObject({ t: expect.stringContaining(join(f.state, "runs/b.json")), s: "code" });
	expect(s.main).toEqual({ sha: f.sha, status: "fail", checkedAt: 10, repair: { sha: f.sha, issue: "fix1" } });
	expect(s.recent).toEqual([{ ...done, publish: null }]); // not landed: no publication
	expect(readFileSync(join(f.state, "runs/a.json"), "utf8")).toBe(before);
	expect(readdirSync(join(f.state, "runs")).sort()).toEqual(["a.json", "a.omp.json", "b.json"]);
	const text = (await f.cli("status")).out;
	expect(text).toContain("ambiguous launch");
	expect(text).toContain("4) Release only a claim you have proven is this run's: kata meta set g2 work.status <status> --if-value reviewing");
	expect(text).toContain("$1.25");
	expect(text).toContain("finished-session");
});

test("status reports the run's and each issue's budget: completed apart from active, unknown never zero, limits gate and drain", async () => {
	const f = fixture(), run = Date.parse("2026-01-02T00:00:00Z");
	writeFileSync(join(f.dir, ".roundhouse/config.json"), JSON.stringify({ check: "true", budget: { issue: 3, run: 10 } }));
	f.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, token: "owner", run });
	const transcript = join(f.dir, "t.jsonl");
	writeFileSync(transcript, JSON.stringify({ type: "message", message: { role: "assistant", usage: { cost: { total: 0.4 } } } }) + "\n");
	f.put("runs/a.json", { runId: "a", id: "g1", role: "evaluator", state: "running", start: 1, ompFile: join(f.state, "runs/a.omp.json") });
	f.put("runs/a.omp.json", { id: "sa", file: transcript });
	f.put("runs/fin.json", { runId: "fin", id: "g2", role: "generator", state: "finalizing", start: 1 }); // logged, record not yet dropped
	f.put("runs/u.json", { runId: "u", id: "g3", role: "generator", state: "running", start: 1 }); // omp hasn't reported yet
	const line = (runId, id, end, cost) => JSON.stringify({ runId, id, role: "generator", status: "open", exit: 0, end, omp: cost === undefined ? null : { session: runId, cost } });
	writeFileSync(join(f.state, "log.jsonl"), [line("old", "g1", "2026-01-01T00:00:00Z", 2), line("g", "g1", "2026-01-03T00:00:00Z", 1.5), line("fin", "g2", "2026-01-03T01:00:00Z", 1), line("lost", "g2", "2026-01-03T02:00:00Z")].join("\n") + "\n");
	const s = JSON.parse((await f.cli("status", "--json")).out).budget;
	expect(s.limits).toEqual({ run: 10, issue: 3 });
	expect(s.run).toMatchObject({ start: run, completed: { usd: 2.5, unknown: 1, sessions: 3 }, active: { usd: 0.4, unknown: 1, sessions: 2 }, headroom: 7.1, state: "ok", incomplete: true });
	expect(s.issues.g1).toMatchObject({ completed: { usd: 3.5, sessions: 2 }, active: { usd: 0.4, sessions: 1 }, state: "over" });
	expect(s.issues.g2).toMatchObject({ completed: { usd: 1, unknown: 1, sessions: 2 }, active: { usd: 0, sessions: 0 } });
	expect(s.issues.g3).toMatchObject({ completed: { usd: 0, sessions: 0 }, active: { usd: null, unknown: 1 } });
	const text = (await f.cli("status")).out;
	expect(text).toContain("Budget (limits gate launches and drain the loop; running sessions are never stopped):");
	expect(text).toContain("  run: $2.50+ (1 cost unknown) completed, $0.40+ (1 cost unknown) active of the $10.00 run limit; at most $7.10 left (incomplete: unknown costs not counted)");
	expect(text).toContain("  g1: $3.50 completed, $0.40 active of the $3.00 issue limit; limit over by $0.50: it isn't launched again and asks you (blocked); a running session continues and can spend more");
	expect(text).toContain("  g3: $0.00 completed, unknown (1 cost unknown) active of the $3.00 issue limit; at most $3.00 left");
	// no loop: no run, limits still shown
	f.put("loop.lock/owner.json", { pid: 999_999_999, protocol: 2, token: "gone", run });
	const stopped = JSON.parse((await f.cli("status", "--json")).out).budget;
	expect(stopped.run).toBe(null);
	expect((await f.cli("status")).out).toContain("  run: no loop running");
});

test("status --json carries a running session's context and subagents as its omp reported them, null kept as unavailable", async () => {
	const f = fixture();
	const context = { window: 200_000, used: 42_000, free: 138_000, reserve: 20_000, categories: [{ id: "messages", label: "Messages", tokens: 0 }] };
	const subagents = { running: 1, finished: 2, jobs: [{ id: "j1", name: "ParserTests", state: "running", completion: 40 }] };
	f.put("runs/a.json", { runId: "a", id: "g1", role: "generator", state: "running", start: 1, stateFile: join(f.state, "runs/a.state.json") });
	f.put("runs/a.state.json", { state: "working", since: "x", activity: "x", tool: null, context, subagents });
	f.put("runs/b.json", { runId: "b", id: "g2", role: "generator", state: "running", start: 1, stateFile: join(f.state, "runs/b.state.json") });
	f.put("runs/b.state.json", { state: "working", since: "x", activity: "x", tool: null, context: null, subagents: null });
	const active = Object.fromEntries(JSON.parse((await f.cli("status", "--json")).out).active.map((r) => [r.id, r.reported]));
	expect(active.g1).toMatchObject({ context, subagents });
	expect(active.g2).toMatchObject({ context: null, subagents: null });
});

test("history returns newest outcomes first and validates its limit", async () => {
	const f = fixture();
	mkdirSync(f.state, { recursive: true });
	writeFileSync(join(f.state, "log.jsonl"), [1, 2, 3].map((n) => JSON.stringify({ runId: `r${n}`, id: `g${n}`, exit: n, handoff: { blocker: `reason-${n}` } })).join("\n") + "\n");
	const r = (await f.cli("history", "--limit", "2", "--json"));
	expect(r.code).toBe(0);
	expect(JSON.parse(r.out).map((r) => [r.id, r.handoff.blocker])).toEqual([["g3", "reason-3"], ["g2", "reason-2"]]);
	for (const value of ["0", "-1", "2.5", "nope", "9007199254740992"]) expect((await f.cli("history", "--limit", value)).code).toBe(2);
	expect((await f.cli("status", "--limit", "2")).code).toBe(2);
});

test("history --sent-back gives the rate over every evaluation and lists only the ones sent back, newest first", async () => {
	const f = fixture();
	mkdirSync(f.state, { recursive: true });
	const rec = (runId, id, role, work, extra = {}) => JSON.stringify({ runId, id, role, title: `T ${id}`, end: `2026-01-0${runId.slice(1)}T00:00:00Z`, exit: 0, status: "open", work, ...extra });
	writeFileSync(join(f.state, "log.jsonl"), [
		rec("r1", "a", "evaluator", "rejected", { handoff: { message: "old one" } }),
		rec("r2", "b", "generator", "rejected"), // a generator's status doesn't make it an evaluation
		rec("r3", "c", "evaluator", null, { status: "closed" }),
		rec("r4", "d", "evaluator", "rejected", { resolved: { model: "m/x" }, handoff: { message: "no test\nfor the edge", unverified: { lastComment: { body: "ignored" } } } }),
		rec("r5", "e", "evaluator", "review"),
	].join("\n") + "\n");
	const r = await f.cli("history", "--sent-back");
	expect(r.code).toBe(0);
	expect(r.out.split("\n")[0]).toBe("2 of 4 evaluations sent back (50%)");
	expect(r.out.indexOf("T d")).toBeLessThan(r.out.indexOf("T a"));
	expect(r.out).toContain("no test for the edge");
	const one = JSON.parse((await f.cli("history", "--sent-back", "--limit", "1", "--json")).out);
	expect(one).toMatchObject({ sentBack: 2, evaluations: 4, rate: 0.5 });
	expect(one.sessions.map((s) => [s.id, s.title, s.end, s.message])).toEqual([["d", "T d", "2026-01-04T00:00:00Z", "no test for the edge"]]);
});

test("history --sent-back with one of four sent back, and with no evaluation", async () => {
	const f = fixture();
	mkdirSync(f.state, { recursive: true });
	const rec = (n, work) => JSON.stringify({ runId: `r${n}`, id: `g${n}`, role: "evaluator", exit: 0, status: "open", work });
	writeFileSync(join(f.state, "log.jsonl"), [rec(1, "review"), rec(2, "rejected"), rec(3, null), rec(4, "blocked")].join("\n") + "\n");
	expect((await f.cli("history", "--sent-back")).out.split("\n")[0]).toBe("1 of 4 evaluations sent back (25%)");
	expect(JSON.parse((await f.cli("history", "--sent-back", "--json")).out)).toMatchObject({ sentBack: 1, evaluations: 4, rate: 0.25 });
	writeFileSync(join(f.state, "log.jsonl"), JSON.stringify({ runId: "g", id: "g", role: "generator", exit: 0, work: null }) + "\n");
	const none = await f.cli("history", "--sent-back");
	expect([none.code, none.out.trim()]).toEqual([0, "no evaluations"]);
	expect(JSON.parse((await f.cli("history", "--sent-back", "--json")).out)).toEqual({ sentBack: 0, evaluations: 0, rate: null, sessions: [] });
	expect((await f.cli("status", "--sent-back")).code).toBe(2);
});

test("status --watch redraws until interrupted, picks up new state and writes none", async () => {
	const f = fixture(), stop = new Error("interrupted"), waits = [];
	// the injected sleep is the clock: draw 1 sees no state; the first wait writes a run; the third wait ends the loop
	const sleep = async (ms) => {
		waits.push(ms);
		if (waits.length === 1) {
			expect(existsSync(join(f.state, "runs"))).toBe(false);
			f.put("runs/a.json", { runId: "a", id: "g1", role: "generator", state: "running", title: "Appeared", start: 1 });
		}
		if (waits.length === 3) throw stop;
	};
	const r = await f.w.main(main, ["status", "--watch", "--interval", "0.5"], { cwd: f.dir, sleep });
	const draws = r.out.split("\x1b[H\x1b[2J").slice(1);
	expect(r.code).toBe(1);
	expect(r.err).toContain("interrupted");
	expect(waits).toEqual([500, 500, 500]);
	expect(draws).toHaveLength(3);
	expect(draws[0]).toContain("Saved sessions: 0 active");
	expect(draws[0]).not.toContain("Appeared");
	expect(draws[1]).toContain("Appeared");
	expect(draws[2]).toContain("Appeared");
	expect(readdirSync(f.state, { recursive: true }).sort()).toEqual(["project.json", "runs", "runs/a.json"]);
});

test("status --watch refuses --json, and --interval needs --watch and at least 0.5 seconds", async () => {
	const f = fixture();
	const r = (await f.cli("status", "--watch", "--json"));
	expect(r.code).toBe(2);
	expect(r.err).toContain("can't be combined with --json");
	for (const args of [["--interval", "1"], ["--watch", "--interval", "0"], ["--watch", "--interval", "x"], ["--watch", "--interval"], ["--watch", "--interval", "0.49"]]) expect((await f.cli("status", ...args)).code).toBe(2);
	// a sub-second floor: a redraw every millisecond is a hot loop, not a watch
	const fast = await f.cli("status", "--watch", "--interval", "0.001");
	expect([fast.code, fast.err.trim()]).toEqual([2, "usage: roundhouse status [--json | --watch [--interval SECONDS]]"]);
	expect((await f.cli("history", "--watch")).code).toBe(2);
});

test("corrupt run records are reported without hiding intact runs or changing files", async () => {
	const f = fixture();
	f.put("runs/good.json", { runId: "good", id: "g1", role: "generator", state: "claiming", start: 1 });
	writeFileSync(join(f.state, "runs/bad.json"), "{");
	const r = (await f.cli("status", "--json")), s = JSON.parse(r.out);
	expect(r.code).toBe(1);
	expect(s.active.map((r) => r.id)).toEqual(["g1"]);
	expect(s.unreadable.map((f) => f.split("/").at(-1))).toEqual(["bad.json"]);
	expect(readFileSync(join(f.state, "runs/bad.json"), "utf8")).toBe("{");
});

test("damaged state and torn log lines leave the remaining diagnostics readable", async () => {
	const f = fixture();
	f.put("runs/active.json", { runId: "active", id: "g1", role: "generator", state: "running", start: 1 });
	f.put("loop.lock/owner.json", {});
	writeFileSync(join(f.state, "loop.lock/owner.json"), "{");
	writeFileSync(join(f.state, "checks.json"), "{");
	const text = '{"runId":"r1","id":"done1"}\n{torn\n{"runId":"r2","id":"done2"}\n{torn';
	writeFileSync(join(f.state, "log.jsonl"), text);
	const r = (await f.cli("status", "--json")), s = JSON.parse(r.out);
	expect(r.code).toBe(1);
	expect(s.running).toBeNull();
	expect(s.active.map((r) => r.id)).toEqual(["g1"]);
	expect(s.main).toMatchObject({ sha: f.sha, status: "unknown" });
	expect(s.recent.map((r) => r.id)).toEqual(["done2", "done1"]);
	expect(s.unreadable.map((f) => f.split("/").at(-1)).sort()).toEqual(["checks.json", "log.jsonl:2", "log.jsonl:4", "owner.json"]);
	const history = (await f.cli("history", "--limit", "2", "--json"));
	expect(history.code).toBe(1);
	expect(JSON.parse(history.out).map((r) => r.id)).toEqual(["done2", "done1"]);
	expect(history.err).toContain("log.jsonl:2");
	expect(history.err).toContain("log.jsonl:4");
	expect(readFileSync(join(f.state, "log.jsonl"), "utf8")).toBe(text);
});

test("history's issues hold every record of the wanted ids, as a full parse finds them, without parsing other issues' lines", () => {
	const f = fixture();
	mkdirSync(f.state, { recursive: true });
	const rec = (id, i) => ({ runId: `${id}-${i}`, id, role: i % 2 ? "evaluator" : "generator", ...(i % 4 === 2 && { cause: ["review", "verification", "conflict"][i % 3] }), start: i, end: `2026-01-01T00:00:${String(i % 60).padStart(2, "0")}Z`, exit: 0, status: "closed", labels: ["x"], omp: { cost: i / 100, session: "s" }, handoff: i % 3 ? { reported: { commit: "c" }, acceptance: ["a"], extra: 1 } : null });
	const lines = [];
	for (let i = 0; i < 4000; i++) lines.push(JSON.stringify(rec(i % 7 ? `filler${i % 50}` : "w1", i)));
	lines.push("{torn", JSON.stringify(rec("w2", 4000)), JSON.stringify(rec("w1", 4001)));
	writeFileSync(join(f.state, "log.jsonl"), lines.join("\n") + "\n");
	// what parsing every line, then keeping the wanted ids, finds
	const want = new Set(["w1", "w2", "w3"]), expected = {};
	for (const line of lines) {
		let r;
		try { r = JSON.parse(line); } catch { continue; }
		if (!want.has(r.id)) continue;
		const h = r.handoff;
		(expected[r.id] ??= []).push({ runId: r.runId, role: r.role, cause: r.cause ?? null, start: r.start, end: r.end, exit: r.exit, interrupted: r.interrupted, status: r.status, labels: r.labels, work: r.work ?? null, omp: { cost: r.omp.cost }, handoff: h ? { reported: h.reported, acceptance: h.acceptance } : null });
	}
	// synchronous, so no concurrent test's JSON.parse lands in the spy
	const parse = spyOn(JSON, "parse");
	let got, calls;
	try { got = history(f.state, 2, ["w3"]); calls = parse.mock.calls.map(([t]) => t); } finally { parse.mockRestore(); }
	expect(got.records.map((r) => r.runId)).toEqual(["w1-4001", "w2-4000"]);
	expect(got.unreadable).toEqual([]);
	expect(got.issues).toEqual(expected);
	expect(expected.w1.length).toBeGreaterThan(500);
	// the newest 2, then only the wanted issues' lines (the torn one names no id, so it isn't parsed)
	expect(calls.filter((t) => t.includes("filler"))).toEqual([]);
	expect(calls.length).toBe(2 + expected.w1.length + expected.w2.length);
});
