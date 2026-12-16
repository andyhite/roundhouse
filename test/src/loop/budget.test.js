// loop/budget.js: logged spend and budgetSummary, the per-run and per-issue limits' states.
import { describe, expect } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { budgetSummary, loggedSpend } from "../../../src/loop/budget.js";
import { concurrent as test, scratchDir } from "../../support/loop-fixture.js";

const tmp = () => scratchDir("roundhouse-core-");

describe("logged spend", () => {
	test("sums known costs per issue or since a time; unknown costs and torn lines add nothing", () => {
		const f = join(tmp(), "log.jsonl");
		expect(loggedSpend(f, { id: "a" })).toBe(0);
		const line = (id, end, omp) => JSON.stringify({ runId: `${id}${end}`, id, end, omp });
		writeFileSync(f, [line("a", "2026-01-01T00:00:00Z", { session: "s", cost: 1.25 }), line("b", "2026-01-02T00:00:00Z", { session: "s", cost: 4 }),
			line("a", "2026-01-03T00:00:00Z", { session: "s" }), line("a", "2026-01-04T00:00:00Z", null), "{torn", line("a", "2026-01-05T00:00:00Z", { cost: 0.1 })].join("\n"));
		expect(loggedSpend(f, { id: "a" })).toBe(1.35);
		expect(loggedSpend(f, { since: Date.parse("2026-01-02T00:00:00Z") })).toBe(4.1);
		expect(loggedSpend(f)).toBe(5.35);
	});
});

describe("budget summary", () => {
	const runStart = Date.parse("2026-01-02T00:00:00Z");
	const log = (entries) => { const f = join(tmp(), "log.jsonl"); writeFileSync(f, entries.map((e) => JSON.stringify(e)).join("\n") + "\n{torn"); return f; };
	const ended = (runId, id, end, cost, role = "generator") => ({ runId, id, role, end, omp: cost === undefined ? null : { session: runId, cost } });
	const live = (runId, id, cost) => ({ runId, id, omp: cost === undefined ? null : { session: runId, cost } });

	test("completed and active stay apart; a finishing session counts once; the run boundary excludes earlier runs, the issue counts every attempt", () => {
		const f = log([
			ended("old", "g1", "2026-01-01T00:00:00Z", 2), // an earlier run: the issue's, not this run's
			ended("gen", "g1", "2026-01-03T00:00:00Z", 1.5),
			ended("eval", "g1", "2026-01-03T01:00:00Z", 0.5, "evaluator"),
			ended("fin", "g2", "2026-01-03T02:00:00Z", 1), // logged, record not yet dropped
		]);
		const b = budgetSummary(f, { issue: 5, run: 10 }, { run: runStart, records: [live("now", "g1", 0.25), live("fin", "g2", 1)], ids: ["g1", "g2", "g1"] });
		expect(b.limits).toEqual({ run: 10, issue: 5 });
		expect(b.run).toMatchObject({ start: runStart, limit: 10, completed: { usd: 3, unknown: 0, sessions: 3 }, active: { usd: 0.25, unknown: 0, sessions: 1 }, headroom: 6.75, state: "ok", incomplete: false });
		expect(b.run.text).toBe("$3.00 completed, $0.25 active of the $10.00 run limit; $6.75 left");
		expect(Object.keys(b.issues)).toEqual(["g1", "g2"]);
		expect(b.issues.g1).toMatchObject({ completed: { usd: 4, sessions: 3 }, active: { usd: 0.25, sessions: 1 }, headroom: 0.75, state: "ok" });
		expect(b.issues.g2).toMatchObject({ completed: { usd: 1, sessions: 1 }, active: { usd: 0, sessions: 0 }, headroom: 4 });
		// once finalize drops the record, the same totals; a fresh run's boundary starts from nothing
		expect(budgetSummary(f, { run: 10 }, { run: runStart, records: [live("now", "g1", 0.25)] }).run.completed).toEqual(b.run.completed);
		expect(budgetSummary(f, { run: 10 }, { run: Date.parse("2026-01-04T00:00:00Z") }).run).toMatchObject({ completed: { usd: 0, sessions: 0 }, headroom: 10 });
		expect(budgetSummary(f, { run: 10 }, {}).run).toBe(null); // no loop running: no run
		expect(loggedSpend(f, { since: runStart })).toBe(3); // enforcement reads the same ledger, unchanged
		expect(loggedSpend(f, { id: "g1" })).toBe(4);
	});

	test("unknown costs and absent limits never read as zero", () => {
		const f = log([ended("a", "x1", "2026-01-03T00:00:00Z", 1), ended("b", "x1", "2026-01-03T00:00:00Z"), ended("c", "x2", "2026-01-03T00:00:00Z")]);
		const none = budgetSummary(f, null, { run: runStart, records: [live("d", "x2")], ids: ["x1", "x2"] });
		expect(none.limits).toEqual({ run: null, issue: null });
		expect(none.run).toMatchObject({ limit: null, headroom: null, state: "no limit", incomplete: true, completed: { usd: 1, unknown: 2, sessions: 3 }, active: { usd: null, unknown: 1, sessions: 1 } });
		expect(none.run.text).toBe("$1.00+ (2 costs unknown) completed, unknown (1 cost unknown) active; no run limit configured");
		expect(none.issues.x2.text).toBe("unknown (1 cost unknown) completed, unknown (1 cost unknown) active; no issue limit configured");
		const capped = budgetSummary(f, { run: 4 }, { run: runStart, records: [] });
		expect(capped.run).toMatchObject({ headroom: 3, incomplete: true });
		expect(capped.run.text).toBe("$1.00+ (2 costs unknown) completed, $0.00 active of the $4.00 run limit; at most $3.00 left (incomplete: unknown costs not counted)");
	});

	test("at and past a limit: admission stops or the loop drains; running sessions keep spending", () => {
		const f = log([ended("a", "x1", "2026-01-03T00:00:00Z", 2)]);
		const at = (limit, active) => budgetSummary(f, { issue: limit, run: limit }, { run: runStart, records: active === undefined ? [] : [live("r", "x1", active)], ids: ["x1"] });
		const past = at(2.5, 1);
		expect([past.run.state, past.run.headroom]).toEqual(["running past", -0.5]);
		expect(past.run.text).toBe("$2.00 completed, $1.00 active of the $2.50 run limit; active sessions are past it: the loop drains once a finished session's cost is logged; running sessions continue and can spend more");
		expect(past.issues.x1.text).toContain("the issue isn't launched again once its cost is logged; a running session continues and can spend more");
		const reached = at(2, 3);
		expect([reached.run.state, reached.run.headroom]).toEqual(["reached", -3]);
		expect(reached.run.text).toBe("$2.00 completed, $3.00 active of the $2.00 run limit; limit reached: the loop drains, starting no new sessions; running sessions continue and can spend more");
		expect(reached.issues.x1.text).toBe("$2.00 completed, $3.00 active of the $2.00 issue limit; limit reached: it isn't launched again and asks you (blocked); a running session continues and can spend more");
		const over = at(1.5);
		expect(over.run.state).toBe("over");
		expect(over.run.text).toContain("limit over by $0.50: the loop drains");
		for (const b of [past, reached, over]) for (const s of [b.run, b.issues.x1]) expect(s.text).not.toMatch(/stop(ped|s)? (running|the session)|terminat|kill|cap/i);
	});
});

describe("budgetSummary states", () => {
	const runStart = Date.parse("2026-01-02T00:00:00Z");
	const f = (() => { const p = join(tmp(), "log.jsonl"); writeFileSync(p, `${JSON.stringify({ runId: "a", id: "x1", end: "2026-01-03T00:00:00Z", omp: { cost: 2 } })}\n`); return p; })();
	test("each state at its boundary, for the run and the issue alike", () => {
		// [limit, active cost (undefined: none running, null: unknown), state, headroom, the limit half]
		const rows = [
			[null, 0.5, "no limit", null, (k) => `no ${k} limit configured`],
			[3, 0.5, "ok", 0.5, (k) => `$3.00 ${k} limit; $0.50 left`],
			[3, null, "ok", 1, (k) => `$3.00 ${k} limit; at most $1.00 left (incomplete: unknown costs not counted)`],
			[2.5, 0.5, "running past", 0, (k) => `$2.50 ${k} limit; active sessions are past it: `],
			[2, undefined, "reached", 0, (k) => `$2.00 ${k} limit; limit reached: `],
			[1.5, undefined, "over", -0.5, (k) => `$1.50 ${k} limit; limit over by $0.50: `],
		];
		for (const [limit, active, state, headroom, half] of rows) {
			// a record without omp has its usage computed (none readable here: unknown)
			const records = active === undefined ? [] : [active === null ? { runId: "r", id: "x1" } : { runId: "r", id: "x1", omp: { cost: active } }];
			const b = budgetSummary(f, { run: limit, issue: limit }, { run: runStart, records, ids: ["x1"] });
			for (const [kind, s] of [["run", b.run], ["issue", b.issues.x1]]) {
				expect([limit, kind, s.state, s.headroom, s.incomplete]).toEqual([limit, kind, state, headroom, active === null]);
				expect(s.spentText).toBe(`$2.00 completed, ${active === null ? "unknown (1 cost unknown)" : `$${(active ?? 0).toFixed(2)}`} active`);
				expect(s.limitText.startsWith(half(kind))).toBe(true);
				expect(s.text).toBe(limit === null ? `${s.spentText}; ${s.limitText}` : `${s.spentText} of the ${s.limitText}`);
			}
		}
		expect(budgetSummary(f, null, { run: runStart }).issues).toEqual({});
	});
	test("A sub-cent budget limit reads as a sentence with no `null` in it", () => {
		const empty = join(tmp(), "log.jsonl");
		writeFileSync(empty, "");
		for (const [kind, b] of [["run", budgetSummary(empty, { run: 0.004 }, { run: 0 }).run], ["issue", budgetSummary(empty, { issue: 0.004 }, { ids: ["x"] }).issues.x]]) {
			expect([b.state, b.headroom]).toEqual(["ok", 0]);
			expect(b.text).toBe(`$0.00 completed, $0.00 active of the $0.00 ${kind} limit; less than $0.01 left`);
		}
	});
});
