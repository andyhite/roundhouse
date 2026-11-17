import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isolatedEnv } from "./loop-fixture.js";

const roots = [];
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const tool = join(import.meta.dir, "../bin/roundhouse");
function fixture() {
	const dir = mkdtempSync(join(tmpdir(), "roundhouse-status-"));
	roots.push(dir);
	const env = isolatedEnv({ TERN_PANE: "" });
	const run = (args) => { const p = Bun.spawnSync(args, { cwd: dir, env }); return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() }; };
	for (const args of [["init", "-q", "-b", "main"], ["commit", "--allow-empty", "-qm", "init"]]) expect(run(["git", ...args]).code).toBe(0);
	const sha = run(["git", "rev-parse", "HEAD"]).out.trim();
	const state = join(dir, ".git/roundhouse");
	const put = (file, data) => { mkdirSync(join(state, file, ".."), { recursive: true }); writeFileSync(join(state, file), JSON.stringify(data)); };
	return { dir, state, sha, put, cli: (...args) => run([process.execPath, tool, ...args]), spawn: (...args) => Bun.spawn([process.execPath, tool, ...args], { cwd: dir, env, stdout: "pipe", stderr: "pipe" }) };
}

test("status and history need neither initialization nor Tern and create no state", () => {
	const f = fixture();
	const r = f.cli("status", "--json");
	expect(r.code).toBe(0);
	expect(JSON.parse(r.out)).toMatchObject({ running: false, pid: null, main: { sha: f.sha, status: "unknown" }, active: [], pending: [], unreadable: [], recent: [] });
	expect(JSON.parse(f.cli("history", "--json").out)).toEqual([]);
	expect(existsSync(f.state)).toBe(false);
});

test("status separates saved active and blocked runs, ignores sidecars and reports main and costs", () => {
	const f = fixture();
	f.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, token: "owner" });
	f.put("runs/a.json", { runId: "a", id: "g1", role: "generator", state: "running", title: "Active", start: 1, ompFile: join(f.state, "runs/a.omp.json") });
	f.put("runs/a.omp.json", { id: "session-a", file: "/nonexistent/transcript.jsonl" });
	f.put("runs/b.json", { runId: "b", id: "g2", role: "evaluator", state: "blocked", reason: "ambiguous launch", start: 2 });
	f.put("checks.json", { results: { [f.sha]: { status: "fail", at: 10 } }, repair: { sha: f.sha, issue: "fix1" } });
	const done = { runId: "done", id: "g0", role: "evaluator", status: "closed", exit: 0, end: "2026-01-01T00:00:00Z", omp: { session: "finished-session", cost: 1.25 }, handoff: { commit: f.sha } };
	writeFileSync(join(f.state, "log.jsonl"), JSON.stringify(done) + "\n");
	const before = readFileSync(join(f.state, "runs/a.json"), "utf8");
	const r = f.cli("status", "--json"), s = JSON.parse(r.out);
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
	const text = f.cli("status").out;
	expect(text).toContain("ambiguous launch");
	expect(text).toContain("4) Release only a claim you have proven is this run's: kata label rm g2 evaluating");
	expect(text).toContain("$1.25");
	expect(text).toContain("finished-session");
});

test("status reports the run's and each issue's budget: completed apart from active, unknown never zero, limits gate and drain", () => {
	const f = fixture(), run = Date.parse("2026-01-02T00:00:00Z");
	writeFileSync(join(f.dir, ".roundhouse.json"), JSON.stringify({ check: "true", budget: { issue: 3, run: 10 } }));
	f.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, token: "owner", run });
	const transcript = join(f.dir, "t.jsonl");
	writeFileSync(transcript, JSON.stringify({ type: "message", message: { role: "assistant", usage: { cost: { total: 0.4 } } } }) + "\n");
	f.put("runs/a.json", { runId: "a", id: "g1", role: "evaluator", state: "running", start: 1, ompFile: join(f.state, "runs/a.omp.json") });
	f.put("runs/a.omp.json", { id: "sa", file: transcript });
	f.put("runs/fin.json", { runId: "fin", id: "g2", role: "generator", state: "finalizing", start: 1 }); // logged, record not yet dropped
	f.put("runs/u.json", { runId: "u", id: "g3", role: "generator", state: "running", start: 1 }); // omp hasn't reported yet
	const line = (runId, id, end, cost) => JSON.stringify({ runId, id, role: "generator", status: "open", exit: 0, end, omp: cost === undefined ? null : { session: runId, cost } });
	writeFileSync(join(f.state, "log.jsonl"), [line("old", "g1", "2026-01-01T00:00:00Z", 2), line("g", "g1", "2026-01-03T00:00:00Z", 1.5), line("fin", "g2", "2026-01-03T01:00:00Z", 1), line("lost", "g2", "2026-01-03T02:00:00Z")].join("\n") + "\n");
	const s = JSON.parse(f.cli("status", "--json").out).budget;
	expect(s.limits).toEqual({ run: 10, issue: 3 });
	expect(s.run).toMatchObject({ start: run, completed: { usd: 2.5, unknown: 1, sessions: 3 }, active: { usd: 0.4, unknown: 1, sessions: 2 }, headroom: 7.1, state: "ok", incomplete: true });
	expect(s.issues.g1).toMatchObject({ completed: { usd: 3.5, sessions: 2 }, active: { usd: 0.4, sessions: 1 }, state: "over" });
	expect(s.issues.g2).toMatchObject({ completed: { usd: 1, unknown: 1, sessions: 2 }, active: { usd: 0, sessions: 0 } });
	expect(s.issues.g3).toMatchObject({ completed: { usd: 0, sessions: 0 }, active: { usd: null, unknown: 1 } });
	const text = f.cli("status").out;
	expect(text).toContain("Budget (limits gate launches and drain the loop; running sessions are never stopped):");
	expect(text).toContain("  run: $2.50+ (1 cost unknown) completed, $0.40+ (1 cost unknown) active of the $10.00 run limit; at most $7.10 left (incomplete: unknown costs not counted)");
	expect(text).toContain("  g1: $3.50 completed, $0.40 active of the $3.00 issue limit; limit over by $0.50: it isn't launched again and asks you (needs-human); a running session continues and can spend more");
	expect(text).toContain("  g3: $0.00 completed, unknown (1 cost unknown) active of the $3.00 issue limit; at most $3.00 left");
	// no loop: no run, limits still shown
	f.put("loop.lock/owner.json", { pid: 999_999_999, protocol: 2, token: "gone", run });
	const stopped = JSON.parse(f.cli("status", "--json").out).budget;
	expect(stopped.run).toBe(null);
	expect(f.cli("status").out).toContain("  run: no loop running");
});

test("history returns newest outcomes first and validates its limit", () => {
	const f = fixture();
	mkdirSync(f.state);
	writeFileSync(join(f.state, "log.jsonl"), [1, 2, 3].map((n) => JSON.stringify({ runId: `r${n}`, id: `g${n}`, exit: n, handoff: { blocker: `reason-${n}` } })).join("\n") + "\n");
	const r = f.cli("history", "--limit", "2", "--json");
	expect(r.code).toBe(0);
	expect(JSON.parse(r.out).map((r) => [r.id, r.handoff.blocker])).toEqual([["g3", "reason-3"], ["g2", "reason-2"]]);
	for (const value of ["0", "-1", "2.5", "nope", "9007199254740992"]) expect(f.cli("history", "--limit", value).code).toBe(2);
	expect(f.cli("status", "--limit", "2").code).toBe(2);
});

test("status --watch redraws until interrupted, picks up new state and writes none", async () => {
	const f = fixture();
	const p = f.spawn("status", "--watch", "--interval", "0.1");
	const reader = p.stdout.getReader(), decoder = new TextDecoder();
	let out = "";
	// a deadline, not a hang: a watch that never draws what's awaited fails with what it drew instead
	const until = async (pattern, ms = 15_000) => {
		const end = Date.now() + ms;
		while (!pattern.test(out)) {
			let timer;
			const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`watch never drew ${pattern} within ${ms} ms; drew:\n${out}`)), Math.max(0, end - Date.now())); });
			try {
				const { value, done } = await Promise.race([reader.read(), late]);
				if (done) throw new Error(`watch exited early:\n${out}`);
				out += decoder.decode(value);
			} finally { clearTimeout(timer); }
		}
	};
	try {
		await until(/Saved sessions: 0 active/);
		expect(existsSync(f.state)).toBe(false);
		f.put("runs/a.json", { runId: "a", id: "g1", role: "generator", state: "running", title: "Appeared", start: 1 });
		await until(/Appeared/);
		expect(out.split("\x1b[H\x1b[2J").length).toBeGreaterThan(2);
		p.kill("SIGINT");
		expect(await p.exited).not.toBe(0);
		expect(readdirSync(f.state, { recursive: true })).toEqual(["runs", "runs/a.json"]);
	} finally { p.kill("SIGKILL"); } // an assertion or the deadline must not leave the watch running
});

test("status --watch refuses --json, and --interval needs --watch and a positive number", () => {
	const f = fixture();
	const r = f.cli("status", "--watch", "--json");
	expect(r.code).toBe(2);
	expect(r.err).toContain("can't be combined with --json");
	for (const args of [["--interval", "1"], ["--watch", "--interval", "0"], ["--watch", "--interval", "x"], ["--watch", "--interval"]]) expect(f.cli("status", ...args).code).toBe(2);
	expect(f.cli("history", "--watch").code).toBe(2);
});

test("corrupt run records are reported without hiding intact runs or changing files", () => {
	const f = fixture();
	f.put("runs/good.json", { runId: "good", id: "g1", role: "generator", state: "claiming", start: 1 });
	writeFileSync(join(f.state, "runs/bad.json"), "{");
	const r = f.cli("status", "--json"), s = JSON.parse(r.out);
	expect(r.code).toBe(1);
	expect(s.active.map((r) => r.id)).toEqual(["g1"]);
	expect(s.unreadable.map((f) => f.split("/").at(-1))).toEqual(["bad.json"]);
	expect(readFileSync(join(f.state, "runs/bad.json"), "utf8")).toBe("{");
});

test("damaged state and torn log lines leave the remaining diagnostics readable", () => {
	const f = fixture();
	f.put("runs/active.json", { runId: "active", id: "g1", role: "generator", state: "running", start: 1 });
	f.put("loop.lock/owner.json", {});
	writeFileSync(join(f.state, "loop.lock/owner.json"), "{");
	writeFileSync(join(f.state, "checks.json"), "{");
	const text = '{"runId":"r1","id":"done1"}\n{torn\n{"runId":"r2","id":"done2"}\n{torn';
	writeFileSync(join(f.state, "log.jsonl"), text);
	const r = f.cli("status", "--json"), s = JSON.parse(r.out);
	expect(r.code).toBe(1);
	expect(s.running).toBeNull();
	expect(s.active.map((r) => r.id)).toEqual(["g1"]);
	expect(s.main).toMatchObject({ sha: f.sha, status: "unknown" });
	expect(s.recent.map((r) => r.id)).toEqual(["done2", "done1"]);
	expect(s.unreadable.map((f) => f.split("/").at(-1)).sort()).toEqual(["checks.json", "log.jsonl:2", "log.jsonl:4", "owner.json"]);
	const history = f.cli("history", "--limit", "2", "--json");
	expect(history.code).toBe(1);
	expect(JSON.parse(history.out).map((r) => r.id)).toEqual(["done2", "done1"]);
	expect(history.err).toContain("log.jsonl:2");
	expect(history.err).toContain("log.jsonl:4");
	expect(readFileSync(join(f.state, "log.jsonl"), "utf8")).toBe(text);
});
