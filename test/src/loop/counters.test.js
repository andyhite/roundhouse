// loop/counters.js: the counters file and reply clears.
import { describe, expect } from "bun:test";
import * as fs from "node:fs";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../../../src/config/load.ts";
import { makeCounters, applyClears, pendingClears, requestClear } from "../../../src/loop/counters.ts";
import { concurrent as test, scratchDir } from "../../support/loop-fixture.js";

const tmp = () => scratchDir("roundhouse-core-");

describe("counters", () => {
	test("a corrupt or non-object counters.json and .roundhouse/config.json fail naming the file", () => {
		const d = tmp(), f = join(d, "c.json");
		writeFileSync(f, "{bad");
		expect(() => makeCounters(f)).toThrow(`${f} isn't valid JSON`);
		writeFileSync(f, "5");
		expect(() => makeCounters(f)).toThrow(`${f} must be a JSON object`);
		const p = join(d, ".roundhouse/config.json");
		mkdirSync(join(d, ".roundhouse"));
		writeFileSync(p, "{bad");
		expect(() => loadConfig(d, { HOME: d })).toThrow(`${p} isn't valid JSON`);
		writeFileSync(p, "[]");
		expect(() => loadConfig(d, { HOME: d })).toThrow(`${p} must be a JSON object`);
	});
	test("a run counts once, even if replayed after a crash, and survives a reload", () => {
		const f = join(tmp(), "c.json");
		let c = makeCounters(f);
		c.session("r1", { role: "generator", id: "x1", progressed: false });
		c.session("r1", { role: "generator", id: "x1", progressed: false });
		c.infraFail("r2"); c.infraFail("r2");
		c = makeCounters(f);
		expect(c.state.noProgress["generator x1"]).toBe(1);
		expect(c.state.infra).toBe(1);
		c.session("r1", { role: "generator", id: "x1", progressed: false });
		expect(c.state.noProgress["generator x1"]).toBe(1);
	});
	test("3 no-progress sessions block; progress and a reply clear", () => {
		const c = makeCounters(join(tmp(), "c.json"));
		for (const r of ["a", "b"]) c.session(r, { role: "generator", id: "x1", progressed: false });
		expect(c.blockedReason("generator", "x1")).toBeNull();
		c.session("c", { role: "generator", id: "x1", progressed: false });
		expect(c.blockedReason("generator", "x1")).toMatch(/3 generator sessions/);
		c.session("d", { role: "generator", id: "x1", progressed: true });
		expect(c.blockedReason("generator", "x1")).toBeNull();
	});
	test("failed rounds: only evaluators move them; 3 block; generators don't reset", () => {
		const c = makeCounters(join(tmp(), "c.json"));
		for (const r of ["a", "b"]) {
			c.session(`e${r}`, { role: "evaluator", id: "x1", progressed: true, sentBack: true });
			c.session(`g${r}`, { role: "generator", id: "x1", progressed: true });
		}
		expect(c.state.rounds.x1).toBe(2);
		c.session("e3", { role: "evaluator", id: "x1", progressed: true, sentBack: true });
		expect(c.blockedReason("generator", "x1")).toMatch(/3 evaluation rounds/);
		c.session("e4", { role: "evaluator", id: "x1", progressed: true, sentBack: false });
		expect(c.blockedReason("generator", "x1")).toBeNull();
	});
	test("a successful session resets the infrastructure streak", () => {
		const c = makeCounters(join(tmp(), "c.json"));
		c.infraFail("a"); c.infraFail("b");
		c.session("c", { role: "generator", id: "x", progressed: true });
		expect(c.state.infra).toBe(0);
	});
	test("configured limits move both thresholds", () => {
		const c = makeCounters(join(tmp(), "c.json"), { noProgress: 1, rounds: 5, infra: 3 });
		c.session("a", { role: "generator", id: "x1", progressed: false });
		expect(c.blockedReason("generator", "x1")).toMatch(/1 generator sessions/);
		for (const r of ["1", "2", "3", "4"]) c.session(`e${r}`, { role: "evaluator", id: "x2", progressed: true, sentBack: true });
		expect(c.blockedReason("generator", "x2")).toBeNull();
		c.session("e5", { role: "evaluator", id: "x2", progressed: true, sentBack: true });
		expect(c.blockedReason("generator", "x2")).toMatch(/5 evaluation rounds/);
	});
	test("an escalation is kept until the issue's counters clear; a file from before it marks what is at a limit", () => {
		const f = join(tmp(), "c.json");
		let c = makeCounters(f, { noProgress: 1, rounds: 3, infra: 3 });
		c.session("a", { role: "generator", id: "x1", progressed: false });
		c.escalated("x1");
		expect(makeCounters(f).state.escalated).toEqual({ x1: true });
		c.clearIssue("x1");
		expect(makeCounters(f).state.escalated).toEqual({});
		writeFileSync(f, JSON.stringify({ infra: 0, noProgress: { "generator x1": 3, "generator x2": 2 }, rounds: { x3: 3, x4: 1 }, counted: [] }));
		expect(makeCounters(f).state.escalated).toEqual({ x1: true, x3: true });
		writeFileSync(f, JSON.stringify({ infra: 0, noProgress: { "generator x1": 3 }, rounds: {}, counted: [], escalated: {} }));
		expect(makeCounters(f).state.escalated).toEqual({});
	});
});

describe("reply clears", () => {
	test("requested ids round-trip whatever their characters; applying clears each once and removes its file; dotfiles are ignored", () => {
		const dir = tmp(), cleared = [];
		expect(pendingClears(dir)).toEqual([]);
		for (const id of ["proj#a1", "a/b%c", "x1", "x1"]) requestClear(dir, id);
		writeFileSync(join(dir, "replied", ".DS_Store"), "");
		expect(pendingClears(dir).sort()).toEqual(["a/b%c", "proj#a1", "x1"]);
		applyClears(dir, { clearIssue: (id) => cleared.push(id) });
		expect(cleared.sort()).toEqual(["a/b%c", "proj#a1", "x1"]);
		expect(pendingClears(dir)).toEqual([]);
		expect(fs.readdirSync(join(dir, "replied"))).toEqual([".DS_Store"]);
	});
	test("A stray file named `%zz` in `replied/` is skipped and `pendingClears` still returns the valid ids", () => {
		const dir = tmp(), cleared = [];
		requestClear(dir, "x1");
		writeFileSync(join(dir, "replied", "%zz"), "");
		expect(pendingClears(dir)).toEqual(["x1"]);
		applyClears(dir, { clearIssue: (id) => cleared.push(id) });
		expect(cleared).toEqual(["x1"]);
		expect(pendingClears(dir)).toEqual([]);
	});
});
