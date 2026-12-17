// loop/main-check.js: the main checks recorded by SHA.
import { describe, expect } from "bun:test";
import { join } from "node:path";
import { makeChecks } from "../../../src/loop/main-check.ts";
import { concurrent as test, scratchDir } from "../../support/loop-fixture.js";

const tmp = () => scratchDir("roundhouse-core-");

describe("main checks by SHA", () => {
	test("failing main restricts admission to its repair issue, survives restart, resets on a pass", () => {
		const f = join(tmp(), "checks.json");
		let c = makeChecks(f);
		expect(c.gate()).toBeNull();
		c.record("s1", "fail");
		expect(c.gate()).toEqual({ block: true }); // no repair issue yet
		c.setRepair("s1", "fix1");
		c = makeChecks(f);
		expect(c.gate()).toEqual({ only: "fix1" });
		expect(c.needs("s1")).toBe(false); // already judged: no duplicate repair on restart
		expect(c.state.repair.sha).toBe("s1");
		c.record("s2", "ok");
		expect(c.gate()).toBeNull();
		expect(c.state.repair).toBeNull();
	});
	test("unknown is never ok and is retried after a pause", () => {
		let t = 0;
		const c = makeChecks(join(tmp(), "checks.json"), () => t);
		expect(c.needs("s1")).toBe(true);
		c.record("s1", "unknown");
		expect(c.needs("s1")).toBe(false);
		t = 6 * 60_000;
		expect(c.needs("s1")).toBe(true);
	});
	test("re-recording a SHA makes it newest for eviction", () => {
		const c = makeChecks(join(tmp(), "checks.json"));
		c.record("x", "fail"); c.record("y", "ok"); c.record("x", "ok");
		c.record("x", "unknown");
		for (let i = 0; i < 49; i++) c.record(`n${i}`, "ok");
		expect(Object.keys(c.state.results)).toContain("x");
		expect(Object.keys(c.state.results)).not.toContain("y");
	});
	test("results keep the newest 50 SHAs: the 50th recorded keeps all, the 51st evicts only the oldest", () => {
		const f = join(tmp(), "checks.json"), c = makeChecks(f);
		for (let i = 0; i < 50; i++) c.record(`s${i}`, "ok");
		expect(Object.keys(c.state.results)).toHaveLength(50);
		c.record("s50", "fail");
		const kept = Object.keys(makeChecks(f).state.results); // as saved
		expect(kept).toHaveLength(50);
		expect(kept[0]).toBe("s1");
		expect(kept.at(-1)).toBe("s50");
		expect(c.needs("s0")).toBe(true); // evicted: checked again
	});
});
