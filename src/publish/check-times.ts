// How long checks take: roundhouse verify's times.jsonl, read back as each kind's recent run times.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isRecord } from "../runtime/files.ts";

// <git common dir>/roundhouse/times.jsonl: one line per roundhouse verify that took a ticket or reused a signed pass
// (src/publish/verify.ts), { kind, at, wait, run, outcome }. kind: precheck, check (a full check a session asked for), main (the
// loop's main check) or merge (roundhouse merge's). at: when it asked (ISO). wait: ms in line, null for a pass reused
// before it queued. run: ms the check ran, null when none ran. outcome: pass, fail, timeout (checks.timeout ended it),
// interrupted (a signal ended its wait or its check), gave-up (its wait timed out, nothing ran) or reused (a signed pass).
// Bounded as the feed is (appendFeed): past TIMES_CAP bytes it is cut to its newest quarter, so it holds a few hundred
// to about two thousand entries.
export const TIMES_CAP = 1 << 18;

export const timesFile = (common: string) => join(common, "roundhouse/times.jsonl");

// One line of times.jsonl, as readTimes keeps it: a field of another type reads as absent (at "", wait and run null).
export interface TimesEntry { kind: string; at: string; wait: number | null; run: number | null; outcome: string }

export function readTimes(file: string): TimesEntry[] {
	let text: string;
	try { text = readFileSync(file, "utf8"); } catch { return []; }
	return text.split("\n").flatMap((l) => {
		try {
			const e: unknown = JSON.parse(l);
			if (!isRecord(e) || typeof e.kind !== "string") return [];
			return [{ kind: e.kind, at: typeof e.at === "string" ? e.at : "", wait: typeof e.wait === "number" ? e.wait : null, run: typeof e.run === "number" ? e.run : null, outcome: typeof e.outcome === "string" ? e.outcome : "" }];
		} catch { return []; }
	});
}

// The full check's kinds: the same committed `check`, so the block's typical full-check time pools them.
const CHECK_KINDS = ["precheck", "check", "main", "merge"], FULL_KINDS = new Set(["check", "main", "merge"]);

// A kind is marked slower when the median of its last 20 runs is at least SLOWER times the median of the 20 before,
// each window holding at least SLOWER_MIN runs: medians, so one hung run doesn't mark it.
export const SLOWER = 1.25, SLOWER_MIN = 5;

const RAN = new Set(["pass", "fail", "timeout"]); // ran to an end: the only entries in run-time figures and the pass rate

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export const median = (xs: number[]) => {
	if (!xs.length) return null;
	const s = xs.toSorted((a, b) => a - b), m = s.length >> 1;
	return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// The entries that ran to an end, with their run time.
const ranOf = (es: TimesEntry[]) => es.flatMap((e) => (RAN.has(e.outcome) && e.run !== null && Number.isFinite(e.run) ? [{ ...e, run: e.run }] : []));

// One window's figures: runs, average and median run ms, average wait ms (of every entry that queued), pass rate
// (passes / runs), and how many were reused, interrupted or gave up. No run: null figures, never 0.
function timesOf(entries: TimesEntry[]) {
	const runs = ranOf(entries).map((e) => e.run);
	const count = (o: string) => entries.filter((e) => e.outcome === o).length;
	return { runs: runs.length, average: mean(runs), median: median(runs), wait: mean(entries.flatMap((e) => (e.wait !== null && Number.isFinite(e.wait) ? [e.wait] : []))),
		passRate: runs.length ? count("pass") / runs.length : null, reused: count("reused"), interrupted: count("interrupted"), gaveUp: count("gave-up") };
}

// roundhouse checks' report of a times.jsonl (readTimes), per kind and for `full` (the full-check kinds pooled): week, the
// last 7 days' entries; last20, the last 20 runs; before20, the 20 runs before them (runs only, so a reused pass or an
// interrupted check moves neither window); slower, as SLOWER says; series, the last 20 runs' run times oldest first (the
// Overview card's sparkline).
export function checkTimes(entries: TimesEntry[], now = Date.now()) {
	const report = (es: TimesEntry[]) => {
		const runs = ranOf(es);
		const last20 = timesOf(runs.slice(-20)), before20 = timesOf(runs.slice(-40, -20));
		return { week: timesOf(es.filter((e) => now - Date.parse(e.at) <= 7 * 86_400_000)), last20, before20, series: runs.slice(-20).map((e) => e.run),
			slower: last20.median !== null && before20.median !== null && last20.runs >= SLOWER_MIN && before20.runs >= SLOWER_MIN && last20.median >= SLOWER * before20.median };
	};
	return { full: report(entries.filter((e) => FULL_KINDS.has(e.kind))), ...Object.fromEntries(CHECK_KINDS.map((k) => [k, report(entries.filter((e) => e.kind === k))])) };
}
