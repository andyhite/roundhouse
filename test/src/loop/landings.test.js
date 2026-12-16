// loop/landings.js: readLanding and the landing schema.
import { describe, expect } from "bun:test";
import { ompProbe } from "../../../src/integrations/omp.js";
import { LANDING_SCHEMA, readLanding } from "../../../src/loop/landings.js";
import { concurrent as test } from "../../support/loop-fixture.js";

describe("readLanding", () => {
	const deps = [
		{ id: "d1", body: "Old d1.", acceptance: [{ id: "a1", title: "T1", body: "B1" }, { id: "a2", title: "T2", body: "B2" }] },
		{ id: "d2", body: "Old d2.", acceptance: [] },
		{ id: "d3", body: "Old d3.", acceptance: [{ id: "a3", title: "T3", body: "B3" }] },
	];
	const read = (dependents) => readLanding(JSON.stringify({ dependents }), deps);
	const ok = [
		{ id: "d1", verdict: "update", why: " Renamed. ", body: "New d1.", acceptance: [{ id: "a1", title: "New T1" }, { id: "a2", title: "T2", body: "B2" }] },
		{ id: "d2", verdict: "done", why: "Delivered." },
		{ id: "d3", verdict: "holds", why: "Unaffected." },
	];
	test("mixed verdicts read whole; an update that changes nothing holds; edits outside an update are dropped", () => {
		expect(read(ok)).toEqual({
			d1: { verdict: "update", why: "Renamed.", body: "New d1.", entries: [{ id: "a1", title: "New T1", body: null }] },
			d2: { verdict: "done", why: "Delivered.", body: null, entries: [] },
			d3: { verdict: "holds", why: "Unaffected.", body: null, entries: [] },
		});
		expect(read([ok[0], ok[1], { id: "d3", verdict: "update", why: "Same.", body: "Old d3.", acceptance: [{ id: "a3", title: "T3" }] }]).d3.verdict).toBe("holds");
		expect(read([ok[0], { id: "d2", verdict: "done", why: "x", body: "ignored" }, { id: "d3", verdict: "holds", why: "x", acceptance: [{ id: "a3", body: "ignored" }] }]))
			.toMatchObject({ d2: { body: null, entries: [] }, d3: { verdict: "holds", entries: [] } });
	});
	test("an answer out of shape throws why, whatever else it gets right", () => {
		const cases = [
			["garbage", "the model's answer has no JSON"],
			[JSON.stringify({ verdicts: ok }), "the model's answer has no dependents list"],
			[JSON.stringify({ dependents: ok.slice(0, 2) }), "no verdict for d3"], // partial batch
			[JSON.stringify({ dependents: [...ok, { id: "zz", verdict: "holds", why: "x" }] }), `names "zz", which isn't a tied issue`],
			[JSON.stringify({ dependents: [...ok, ok[1]] }), "gives d2 more than once"],
			[JSON.stringify({ dependents: [...ok, null] }), "names undefined, which isn't a tied issue"],
			[JSON.stringify({ dependents: [ok[0], ok[1], { id: "d3", verdict: "maybe", why: "x" }] }), "no verdict for d3"],
			[JSON.stringify({ dependents: [ok[0], ok[1], { id: "d3", verdict: "holds" }] }), "says holds for d3 without why"],
			[JSON.stringify({ dependents: [ok[0], { id: "d2", verdict: "done", why: "  " }, ok[2]] }), "says done for d2 without why"],
			[JSON.stringify({ dependents: [{ ...ok[0], body: 5 }, ok[1], ok[2]] }), "body for d1 that isn't text"],
			[JSON.stringify({ dependents: [{ ...ok[0], acceptance: "a1" }, ok[1], ok[2]] }), "acceptance for d1 that isn't a list"],
			[JSON.stringify({ dependents: [{ ...ok[0], acceptance: [{ id: "a3", body: "x" }] }, ok[1], ok[2]] }), "edits a3, which isn't an acceptance entry of d1"],
			[JSON.stringify({ dependents: [{ ...ok[0], acceptance: [{ id: "a1", body: "x" }, { id: "a1", title: "y" }] }, ok[1], ok[2]] }), "edits a1 more than once"],
			[JSON.stringify({ dependents: [{ ...ok[0], acceptance: [{ id: "a1", title: ["x"] }] }, ok[1], ok[2]] }), "title for a1 that isn't text"],
		];
		for (const [out, why] of cases) expect(() => readLanding(out, deps)).toThrow(why);
	});
	test("the schema omp gets is the same object whatever is tied, and asks for each verdict's why", () => {
		const item = LANDING_SCHEMA.properties.dependents.items;
		expect(item.required).toEqual(["id", "verdict", "why"]);
		expect(item.properties.verdict.enum).toEqual(["holds", "update", "done"]);
		expect(JSON.stringify(LANDING_SCHEMA).length).toBeLessThan(1000);
	});
	test("the startup probe stays a plain request: no schema", async () => {
		const calls = [];
		await ompProbe("m/x", 1000, async (argv, o) => { calls.push({ argv, input: o.input }); return { code: 0, out: "OK", err: "" }; });
		expect(calls).toEqual([{ argv: ["omp", "-p", "--no-session", "--no-tools", "--model", "m/x"], input: "Reply with OK." }]);
	});
});
