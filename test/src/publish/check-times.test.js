// publish/check-times.js: checkTimes, the per-check run times behind `roundhouse checks`.
import { describe, expect } from "bun:test";
import { checkTimes } from "../../../src/publish/check-times.ts";
import { concurrent as test } from "../../support/loop-fixture.js";


describe("check times (checkTimes, roundhouse checks)", () => {
	const NOW = Date.parse("2026-11-24T12:00:00.000Z"), at = (daysAgo) => new Date(NOW - daysAgo * 86_400_000).toISOString();
	const e = (outcome, run, wait, daysAgo = 1, kind = "check") => ({ kind, at: at(daysAgo), wait, run, outcome });
	// one 8 days old, then 4 runs this week, a reused pass and an interrupted check
	const record = [e("pass", 600_000, 0, 8), e("pass", 60_000, 10_000), e("fail", 120_000, 20_000), e("timeout", 300_000, 0), e("pass", 30_000, 50_000), e("reused", null, null), e("interrupted", null, 5_000)];
	test("averages, medians, waits and pass rates match the hand-computed figures", () => {
		const { check, full, precheck } = checkTimes(record, NOW);
		// week: runs 60, 120, 300, 30 s; waits of every entry that queued: 10, 20, 0, 50, 5 s
		expect(check.week).toEqual({ runs: 4, average: 127_500, median: 90_000, wait: 17_000, passRate: 0.5, reused: 1, interrupted: 1, gaveUp: 0 });
		// last 20: every run, the 8-day-old one too: 600, 60, 120, 300, 30 s; waits 0, 10, 20, 0, 50 s
		expect(check.last20).toEqual({ runs: 5, average: 222_000, median: 120_000, wait: 16_000, passRate: 0.6, reused: 0, interrupted: 0, gaveUp: 0 });
		expect(full).toEqual(check); // the full check pools check, main and merge
		expect(check.slower).toBe(false); // no 20 before
		expect(precheck.week).toEqual({ runs: 0, average: null, median: null, wait: null, passRate: null, reused: 0, interrupted: 0, gaveUp: 0 }); // no runs: no figure, not 0
	});
	test("a reused pass changes no run-time figure", () => {
		const runTimes = (r) => ["week", "last20", "before20"].map((w) => [r.full[w].runs, r.full[w].average, r.full[w].median, r.full[w].passRate]);
		const without = record.filter((x) => x.outcome !== "reused");
		expect(runTimes(checkTimes(record, NOW))).toEqual(runTimes(checkTimes(without, NOW)));
		expect(runTimes(checkTimes([...record, e("reused", null, null, 0, "merge")], NOW))).toEqual(runTimes(checkTimes(record, NOW)));
	});
	test("slower: the last 20 runs' median at least 1.25x the 20 before's, each window at least 5 runs", () => {
		const runs = (n, ms) => Array.from({ length: n }, () => e("pass", ms, 0, 1, "merge"));
		expect(checkTimes([...runs(20, 100_000), ...runs(20, 125_000)], NOW).full).toMatchObject({ slower: true, last20: { median: 125_000 }, before20: { median: 100_000 } });
		expect(checkTimes([...runs(20, 100_000), ...runs(20, 124_000)], NOW).full.slower).toBe(false);
		expect(checkTimes([...runs(4, 100_000), ...runs(20, 200_000)], NOW).full.slower).toBe(false); // 4 runs before: too few to say
		expect(checkTimes([...runs(5, 100_000), ...runs(20, 200_000)], NOW).merge.slower).toBe(true);
	});
	test("series: the last 20 runs' times, oldest first, without a reused pass", () => {
		const runs = Array.from({ length: 22 }, (_, i) => e("pass", (i + 1) * 1000, 0, 1, "merge"));
		expect(checkTimes([...runs, e("reused", null, null, 0, "merge")], NOW).full.series).toEqual(runs.slice(-20).map((r) => r.run));
	});
});
