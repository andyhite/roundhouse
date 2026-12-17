import { expect } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { main } from "../../../src/status/costs.ts";
import { concurrent as test } from "../../support/loop-fixture.js";
import { repoWorld } from "../../support/repo-world.js";

const NOW = new Date(2026, 0, 10, 12).getTime();
const at = (day, hour = 10) => new Date(2026, 0, day, hour).toISOString();
const rec = (o) => ({ role: "generator", id: "a1", title: "A", exit: 0, status: "open", ...o, omp: "cost" in o ? { cost: o.cost } : undefined });

function fixture(records) {
	const w = repoWorld({ prefix: "costs-" });
	const r = w.repo(join(w.base, "repo"));
	if (records) {
		mkdirSync(join(r.common, "roundhouse"), { recursive: true });
		writeFileSync(join(r.common, "roundhouse/log.jsonl"), records.map((x) => JSON.stringify(x)).join("\n") + "\n");
	}
	return (...args) => w.main(main, ["costs", ...args], { cwd: r.dir, env: { ROUNDHOUSE_NOW: String(NOW) } });
}
const LOG = [
	rec({ end: at(8), cost: 1.5, tier: "heavy", id: "a1", title: "Alpha" }),
	rec({ end: at(8, 15), cost: 0.25, tier: "standard", id: "b2", title: "Beta, the \"second\"", landed: true }),
	rec({ end: at(9), cost: 0.1, id: "a1", title: "Alpha 2", role: "evaluator" }),
	rec({ end: at(9, 11), id: "b2", title: "Beta, the \"second\"", tier: "heavy" }), // cost unknown
	rec({ end: at(1), cost: 100, id: "old" }), // outside 7d, inside 30d
];

test("costs --since 30d: one row per day, total is the sum, unknown cost is counted and adds nothing", async () => {
	const r = await fixture(LOG)("--since", "30d", "--json");
	const j = JSON.parse(r.out);
	expect(r.code).toBe(0);
	expect(j.rows.map((x) => x.key)).toEqual(["2026-01-01", "2026-01-08", "2026-01-09"]);
	expect(j.total.cost).toBeCloseTo(101.85, 6);
	expect(j.total.cost).toBeCloseTo(j.rows.reduce((s, x) => s + x.cost, 0), 6);
	expect(j.rows[2]).toMatchObject({ sessions: 2, cost: 0.1, unknown: 1, average: 0.1 }); // the unknown session is not $0
	expect(j.total).toMatchObject({ sessions: 5, unknown: 1 });
	expect(j.by).toBe("day");
});

test("costs defaults to the last 7 days by day, as a table with a total row", async () => {
	const r = await fixture(LOG)();
	expect(r.code).toBe(0);
	expect(r.out).not.toContain("2026-01-01");
	expect(r.out).toMatch(/2026-01-09\s+2\s+\$0\.10\s+\$0\.10\s+1/);
	expect(r.out).toMatch(/total\s+4\s+\$1\.85/);
});

test("costs --by tier groups tier-less sessions as unrouted and sums to the total", async () => {
	const j = JSON.parse((await fixture(LOG)("--by", "tier", "--json")).out);
	expect(j.rows.map((x) => [x.key, x.cost])).toEqual([["heavy", 1.5], ["standard", 0.25], ["unrouted", 0.1]]);
	expect(j.rows.reduce((s, x) => s + x.cost, 0)).toBeCloseTo(j.total.cost, 6);
});

test("costs --by model falls back to @role, --by issue adds title and landed and sorts by cost", async () => {
	const f = fixture([...LOG, rec({ end: at(9), cost: 2, id: "c3", title: "Gamma", model: "@smol", modelRole: "smol", resolved: "p/m:high" })]);
	const m = JSON.parse((await f("--by", "model", "--json")).out);
	expect(m.rows.map((x) => x.key)).toEqual(["@evaluator", "@generator", "m:high"]);
	const i = JSON.parse((await f("--by", "issue", "--json")).out);
	expect(i.rows.map((x) => x.key)).toEqual(["c3", "a1", "b2"]);
	expect(i.rows.find((x) => x.key === "b2")).toMatchObject({ title: "Beta, the \"second\"", landed: true, sessions: 2, unknown: 1 });
	expect(i.rows.find((x) => x.key === "a1")).toMatchObject({ title: "Alpha 2", landed: false });
});

test("costs --by issue --csv is one line per issue plus header and total, quoted where needed", async () => {
	const r = await fixture(LOG)("--by", "issue", "--csv");
	const lines = r.out.trimEnd().split("\n");
	expect(lines).toEqual([
		"issue,title,landed,sessions,cost,average,unknown",
		"a1,Alpha 2,false,2,1.6,0.8,0",
		"b2,\"Beta, the \"\"second\"\"\",true,2,0.25,0.25,1",
		"total,,,4,1.85,0.616667,1",
	]);
});

test("costs rejects a bad --by, --since, flag or --json with --csv with the usage and exit 2", async () => {
	const f = fixture(LOG);
	for (const args of [["--by", "nonsense"], ["--by"], ["--since", "0d"], ["--since", "2026-02-30"], ["--since", "week"], ["--json", "--csv"], ["--x"]]) {
		const r = await f(...args);
		expect([args, r.code, r.err]).toEqual([args, 2, expect.stringContaining("usage: roundhouse costs")]);
		expect(r.out).toBe("");
	}
});

test("costs --since <date> starts at that local midnight; no log or no session in the window says so and exits 0", async () => {
	const f = fixture(LOG);
	const j = JSON.parse((await f("--since", "2026-01-09", "--json")).out);
	expect(j.rows.map((x) => x.key)).toEqual(["2026-01-09"]);
	const none = await f("--since", "2026-01-10");
	expect([none.code, none.out]).toEqual([0, "No sessions since 2026-01-10.\n"]);
	const empty = await fixture()();
	expect([empty.code, empty.out]).toEqual([0, "No finished sessions recorded.\n"]);
});
