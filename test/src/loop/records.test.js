// loop/records.js: run records, corrupt durable state and outcomeOf.
import { describe, expect } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeCounters } from "../../../src/loop/counters.ts";
import { makeChecks } from "../../../src/loop/main-check.ts";
import { loadRecords, makeRecords, outcomeOf } from "../../../src/loop/records.ts";
import { retry } from "../../../src/runtime/retry.ts";
import { concurrent as test, scratchDir } from "../../support/loop-fixture.js";

const tmp = () => scratchDir("roundhouse-core-");
const sha = "a".repeat(40);

describe("corrupt durable state", () => {
	test("counters and checks refuse a malformed file and leave it as it is", () => {
		const dir = tmp();
		for (const [name, make] of [["c.json", makeCounters], ["k.json", makeChecks]]) {
			const f = join(dir, name);
			writeFileSync(f, "{not json");
			expect(() => make(f)).toThrow();
			expect(readFileSync(f, "utf8")).toBe("{not json");
		}
	});
	test("run records without identity are reported unreadable", () => {
		const r = makeRecords(join(tmp(), "runs"));
		writeFileSync(join(r.dir, "bad.json"), "{}");
		writeFileSync(join(r.dir, "bad2.json"), "garbage");
		expect(r.load().unreadable).toHaveLength(2);
	});
	test("loadRecords ignores omp *.omp.json and *.state.json sidecars and a missing directory is empty", () => {
		const dir = join(tmp(), "runs");
		expect(loadRecords(dir)).toEqual({ records: [], unreadable: [] });
		const r = makeRecords(dir);
		r.save({ runId: "r1", id: "a", state: "running" });
		writeFileSync(join(dir, "r1.omp.json"), JSON.stringify({ id: "s1", file: "/x/s1.jsonl" })); // omp's usage sidecar: {id, file}, no run identity
		writeFileSync(join(dir, "r1.state.json"), JSON.stringify({ state: "idle", since: "x", activity: "x", tool: null })); // roundhouse.ts's reported state
		expect(r.load()).toMatchObject({ records: [{ runId: "r1" }], unreadable: [] });
	});
	test("retry never repeats a timed-out command; makeChecks keeps the check a failure was judged by", async () => {
		let n = 0;
		await expect(retry(async () => { n++; throw Object.assign(new Error("slow"), { timedOut: true, status: 124 }); }, { tries: 3, delay: 0, sleep: async () => {} })).rejects.toThrow("slow");
		expect(n).toBe(1);
		const c = makeChecks(join(tmp(), "k.json"));
		c.record(sha, "fail", "make test");
		expect(c.state.broken).toMatchObject({ sha, check: "make test" });
	});
});

describe("outcomeOf", () => {
	test("outcomeOf: the first that holds of interrupted, tab closed, failed, closed, needs-human, blocked, sent back, to review, approved, else unfinished", () => {
		const all = { interrupted: true, exit: -1, status: "closed", work: "blocked", handoff: { reported: { blocker: "b" } } };
		const drop = (r, k) => { const { [k]: _, ...rest } = r; return rest; };
		let r = all;
		const seen = [outcomeOf(r)];
		r = drop(r, "interrupted"); seen.push(outcomeOf(r));
		seen.push(outcomeOf({ ...r, exit: 2 }));
		r = { ...r, exit: 0 }; seen.push(outcomeOf(r));
		r = drop(r, "status"); seen.push(outcomeOf(r));
		r = { ...r, work: "rejected" }; seen.push(outcomeOf(r));
		r = drop(r, "handoff"); seen.push(outcomeOf(r));
		r = { ...r, work: "review" }; seen.push(outcomeOf(r));
		r = { ...r, work: "approved" }; seen.push(outcomeOf(r));
		seen.push(outcomeOf({}));
		expect(seen).toEqual(["interrupted", "tab closed", "failed", "closed", "needs-human", "blocked", "sent back", "to review", "approved", "unfinished"]);
	});
});
