// runtime/time.js: mins and ago.
import { describe, expect } from "bun:test";
import { ago, dur, mins } from "../../../src/runtime/time.ts";
import { concurrent as test } from "../../support/loop-fixture.js";

describe("time", () => {
	const now = Date.parse("2026-01-01T01:00:00Z"), at = (min) => new Date(now - min * 60_000).toISOString();
	test("mins: whole minutes, then hours; nothing for a bad or negative duration", () => {
		expect([0, 29_999, 30_000, 59 * 60_000, 3_570_000, 3_600_000, 61 * 60_000, 25 * 3_600_000].map(mins)).toEqual(["0m", "0m", "1m", "59m", "1h00m", "1h00m", "1h01m", "25h00m"]);
		expect([NaN, -60_000, -3_600_000, Infinity, undefined].map(mins)).toEqual(["", "", "", "", ""]);
	});
	test("ago: N ago, seconds under a minute with secs, bare without the word; nothing for a bad or future time", () => {
		expect(ago(now, now - 3 * 60_000)).toBe("3m ago");
		expect(ago(now, now - 4_500, { secs: true })).toBe("4s ago");
		expect(ago(now, now - 4_500)).toBe("0m ago");
		expect(ago(now, now - 90 * 60_000, { secs: true, bare: true })).toBe("1h30m");
		expect([ago(now, now + 60_000), ago(now, now + 60_000, { secs: true }), ago(now, NaN), ago(now, undefined, { bare: true })]).toEqual(["", "", "", ""]);
	});
	test("dur writes seconds, minutes and seconds, then hours and minutes; nothing for no figure", () => {
		expect([dur(45_400), dur(90_000), dur(119_700), dur(3_900_000), dur(null), dur(-1)]).toEqual(["45s", "1m30s", "2m00s", "1h05m", "", ""]);
	});
});

test("a negative duration of any size is empty from mins, never 0m (Math.round(-1 / 60000) is -0)", () => {
	expect([-1, -1000, -29_999, -60_000, -1e12].map(mins)).toEqual(["", "", "", "", ""]);
	expect([0, 29_999, 30_000].map(mins)).toEqual(["0m", "0m", "1m"]);
});

