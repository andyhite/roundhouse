// integrations/omp.js: askModel and probeModels against the fake omp gateway.
import { describe, expect } from "bun:test";
import { askModel, makeJudge, ompPrint, probeModels } from "../../../src/integrations/omp.js";
import { serve, slack, concurrent as test } from "../../support/loop-fixture.js";

describe("askModel", () => {
	const q = { a: "?" };
	const says = (out) => ({ exec: async () => out });
	test("valid answers pass, 0 and 1 included; errors, bad shapes, out-of-range and oversized requests are null", async () => {
		expect(await askModel({}, q, says('{"a": 0.5}\n'))).toEqual({ a: 0.5 });
		expect(await askModel({}, q, says('{"a": 0}'))).toEqual({ a: 0 });
		expect(await askModel({}, q, says('{"a": 1}'))).toEqual({ a: 1 });
		expect(await askModel({}, q, says('Working...\n{"a": 0.5}\n'))).toBeNull(); // structured output is the object alone
		for (const bad of ["not json", '{"a": 1.5}', '{"a": -0.1}', '{"a": "0.9"}', '{"a": null}', "{}", '{"a": 0.5, "b": 0.5}', "[0.5]", "null", "0.5", ""])
			expect(await askModel({}, q, says(bad))).toBeNull();
		expect(await askModel({ big: "x".repeat(200) }, q, { ...says('{"a": 0.5}'), maxRequest: 100 })).toBeNull();
		expect(await askModel({}, q, { exec: async () => { throw new Error("omp failed"); } })).toBeNull();
	});
	test("omp gets a strict object schema of the question ids: each a number 0..1, all required, no extras; several questions answer together", async () => {
		const seen = [];
		const qs = { a: "Is it a?", b: "Is it b?", c: "Is it c?" };
		const exec = async (_p, _ms, _m, schema) => { seen.push(schema); return '{"a": 0, "b": 1, "c": 0.25}'; };
		expect(await askModel({}, qs, { exec })).toEqual({ a: 0, b: 1, c: 0.25 });
		const number = { type: "number", minimum: 0, maximum: 1 };
		expect(seen).toEqual([{ type: "object", properties: { a: number, b: number, c: number }, required: ["a", "b", "c"], additionalProperties: false }]);
		for (const bad of ['{"a": 0, "b": 1}', '{"a": 0, "b": 1, "c": 2}', '{"a": 0, "b": 1, "c": 0.5, "d": 0}', '{"a": 0, "b": 1, "c": "0.5"}'])
			expect(await askModel({}, qs, says(bad))).toBeNull();
	});
	test("omp's schema arguments: --output-schema carries the schema; the prompt stays on stdin; exit 4 is a named schema failure; no schema, no flag", async () => {
		const calls = [];
		const run = (result) => async (argv, o) => { calls.push({ argv, input: o.input }); return result; };
		const schema = { type: "object" };
		expect(await ompPrint("p", 1000, "m/x", run({ code: 0, out: "{}", err: "" }), schema)).toBe("{}");
		expect(calls[0]).toEqual({ argv: ["omp", "-p", "--no-session", "--no-tools", "--model", "m/x", "--output-schema", '{"type":"object"}'], input: "p" });
		await ompPrint("p", 1000, "m/x", run({ code: 0, out: "OK", err: "" }));
		expect(calls[1].argv).not.toContain("--output-schema");
		await expect(ompPrint("p", 1000, "m/x", run({ code: 4, out: "", err: "Working...\nyield data violates the schema\n" }), schema)).rejects.toThrow("omp's answer broke the schema (exit 4)");
		await expect(ompPrint("p", 1000, "m/x", run({ code: 2, out: "", err: "Error: unknown flag: --output-schema\nRun `omp --help` for available flags.\n" }), schema)).rejects.toMatchObject({ noSchema: true });
		await expect(ompPrint("p", 1000, "m/x", run({ code: 2, out: "", err: "Error: unknown flag: --output-schema\n" }))).rejects.not.toMatchObject({ noSchema: true });
	});
	test("every failure of a structured judge warns once; the next valid answer ends the outage, so the following failure warns again; none is retried unrestricted", async () => {
		const replies = [];
		let calls = 0;
		const exec = async () => { calls++; const r = replies.shift(); if (r instanceof Error) throw r; return r; };
		const warned = [];
		const judge = makeJudge("x/judge", (l) => warned.push(l), exec);
		const failures = [
			[new Error("omp's answer broke the schema (exit 4)"), "omp's answer broke the schema (exit 4)"],
			[Object.assign(new Error("no answer within 60 s"), { timedOut: true }), "no answer within 60 s"],
			["garbage", "not a JSON object"],
			['{"a": 2}', "answered out of shape"],
			["{}", "answered out of shape"],
		];
		for (const [reply, why] of failures) {
			replies.push(reply, reply, '{"a": 0}'); // a second failure of the outage, then recovery
			const before = warned.length;
			expect(await judge({}, q)).toBeNull();
			expect(await judge({}, q)).toBeNull();
			expect(warned.length - before).toBe(1);
			expect(warned.at(-1)).toContain(why);
			expect(await judge({}, q)).toEqual({ a: 0 }); // recovered: the next outage warns again
		}
		expect(calls).toBe(failures.length * 3);
		expect(warned).toHaveLength(failures.length);
	});
	test("an omp without --output-schema is said once and then asked unstructured, with the same strict checks; a failed call there is still a failure", async () => {
		const schemas = [];
		let out = '{"a": 0.5}';
		const exec = async (_p, _ms, _m, schema) => {
			schemas.push(schema);
			if (schema) throw Object.assign(new Error("this omp has no --output-schema (it needs omp 19.5.1 or newer)"), { noSchema: true });
			return out;
		};
		const warned = [];
		const judge = makeJudge("x/judge", (l) => warned.push(l), exec);
		expect(await judge({}, q)).toEqual({ a: 0.5 }); // found it out, asked again, same call
		expect(await judge({}, q)).toEqual({ a: 0.5 });
		expect(schemas.map(Boolean)).toEqual([true, false, false]); // later calls don't try the flag again
		expect(warned).toEqual(["this omp has no --output-schema (it needs omp 19.5.1 or newer); the judge's answers are read from free text until omp is upgraded."]);
		out = 'Working...\n{"a": 0}\ndone';
		expect(await judge({}, q)).toEqual({ a: 0 });
		for (const bad of ["no object here", '{"a": 3}', "{}"]) {
			out = bad;
			expect(await judge({}, q)).toBeNull();
		}
		expect(warned).toHaveLength(2);
		expect(warned[1]).toContain("failed (answered out of shape");
		out = '{"a": 1}';
		expect(await judge({}, q)).toEqual({ a: 1 });
	});
	test("a request over maxRequest is never sent and reaches onExec with its size and the limit; one under it reports success", async () => {
		const seen = [], sent = [];
		const exec = async (p) => { sent.push(p); return '{"a": 0.5}'; };
		const opts = (more) => ({ exec, onExec: (e) => seen.push(e?.message ?? null), ...more });
		expect(await askModel({ big: "x".repeat(200) }, q, opts({ maxRequest: 100 }))).toBeNull();
		expect(seen).toEqual([expect.stringMatching(/^request too large \(\d+ > 100\)$/)]);
		expect(sent).toEqual([]);
		expect(await askModel({}, q, opts())).toEqual({ a: 0.5 });
		expect(seen).toHaveLength(2);
		expect(seen[1]).toBeNull();
	});
	test("the same over a systemOne body", async () => {
		const s = await serve(() => Response.json({ answers: { a: { type: "noul", noul: 0.5 } } }));
		const seen = [];
		const opts = (more) => ({ systemOne: { gateway: s.gateway, judge: "typesafe/jev" }, onExec: (e) => seen.push(e?.message ?? null), ...more });
		try {
			expect(await askModel({ big: "x".repeat(200) }, q, opts({ maxRequest: 100 }))).toBeNull();
			expect(seen).toEqual([expect.stringMatching(/^request too large \(\d+ > 100\)$/)]);
			expect(s.seen).toHaveLength(0);
			expect(await askModel({}, q, opts())).toEqual({ a: 0.5 });
			expect(seen[1]).toBeNull();
		} finally { s.stop(); }
	});
	test("an oversized request warns once through makeJudge", async () => {
		const warned = [];
		const judge = makeJudge("x/judge", (l) => warned.push(l), async () => '{"a": 0.5}');
		// makeJudge fixes maxRequest at its default, so a state past 100 000 characters is what trips it
		expect(await judge({ big: "x".repeat(100_001) }, q)).toBeNull();
		expect(await judge({ big: "x".repeat(100_001) }, q)).toBeNull();
		expect(warned).toHaveLength(1);
		expect(warned[0]).toContain("request too large");
	});
	test("the call uses the judge model it is given, @smol by default", async () => {
		const seen = [];
		const exec = async (_prompt, _ms, model) => { seen.push(model); return '{"a": 0.5}'; };
		await askModel({}, q, { exec });
		await askModel({}, q, { exec, model: "x/judge" });
		expect(seen).toEqual(["@smol", "x/judge"]);
	});
	test("A timed-out `omp -p` judge call is reported as a timeout even when omp printed a warning first", async () => {
		// The run is a fake: a real omp stand-in waited on a child's exit, and bun sometimes never reports one under the full check's load (main at 1ab570d: 61 s, then the wrong error)
		const ask = async (result, timeoutMs) => {
			const seen = [];
			expect(await askModel({}, q, { timeoutMs, exec: (prompt, ms, model) => ompPrint(prompt, ms, model, async () => result), onExec: (e) => seen.push(e?.message ?? null) })).toBeNull();
			return seen;
		};
		expect(await ask({ code: 124, timedOut: true, out: "", err: "omp -p --no-session timed out after 300ms; its outcome may be unknown.\nwarning: config is old" }, 300)).toEqual(["no answer within 0.3 s"]);
		expect(await ask({ code: 1, timedOut: false, out: "", err: "Model @smol not found" }, 60_000)).toEqual(["Model @smol not found"]);
	});
	test("a failing judge warns once with the failure, and again only after a success in between", async () => {
		let fail = true;
		const exec = async () => { if (fail) throw new Error("Model x/judge not found"); return '{"a": 0.5}'; };
		const warned = [];
		const judge = makeJudge("x/judge", (line) => warned.push(line), exec);
		expect(await judge({}, q)).toBeNull();
		expect(await judge({}, q)).toBeNull();
		expect(warned).toEqual(["The judge model x/judge failed (Model x/judge not found); plain rules decide until it answers."]);
		fail = false;
		expect(await judge({}, q)).toEqual({ a: 0.5 });
		fail = true;
		expect(await judge({}, q)).toBeNull();
		expect(warned).toHaveLength(2);
	});
	test("with systemOne: one request of noul questions through the gateway; each answer's noul back; failures, gaps, out-of-range, timeouts and oversized bodies are null and reach onExec", async () => {
		let reply = () => Response.json({ answers: { a: { type: "noul", noul: 0.7 }, b: { type: "noul", noul: 0 } } });
		const s = await serve(() => reply());
		const errs = [];
		const opts = (more = {}) => ({ systemOne: { gateway: s.gateway, judge: "typesafe/jev" }, exec: async () => { throw new Error("omp ran"); }, onExec: (e) => errs.push(e?.message ?? null), ...more });
		const qs = { a: "Is it a?", b: "Is it b?" };
		try {
			expect(await askModel({ s: 1 }, qs, opts())).toEqual({ a: 0.7, b: 0 });
			expect(s.seen).toEqual([{ path: "/v1/systemone", body: { model: "typesafe/jev", state: { s: 1 }, questions: { a: { type: "noul", instructions: "Is it a?" }, b: { type: "noul", instructions: "Is it b?" } } } }]);
			reply = () => new Response("{}", { status: 500 });
			expect(await askModel({}, qs, opts())).toBeNull();
			reply = () => Response.json({ answers: { a: { type: "noul", noul: 0.5 } } });
			expect(await askModel({}, qs, opts())).toBeNull();
			reply = () => Response.json({ answers: { a: { noul: 0.5 }, b: { noul: -0.1 } } });
			expect(await askModel({}, qs, opts())).toBeNull();
			const ms = Math.round(50 * slack());
			reply = () => Bun.sleep(ms * 6).then(() => Response.json({}));
			expect(await askModel({}, qs, opts({ timeoutMs: ms }))).toBeNull();
			expect(errs).toEqual([null, "HTTP 500", expect.stringContaining("answered out of shape"), expect.stringContaining("answered out of shape"), `no answer within ${ms / 1000} s`]);
			const n = s.seen.length;
			expect(await askModel({ big: "x".repeat(200) }, qs, opts({ maxRequest: 200 }))).toBeNull(); // the body, not just the state, is measured
			expect(s.seen).toHaveLength(n);
		} finally { s.stop(); }
	});
	test("makeJudge with systemOne warns once naming the SystemOne judge", async () => {
		const s = await serve(() => new Response("{}", { status: 503 }));
		const warned = [];
		const judge = makeJudge("@smol", (l) => warned.push(l), async () => "{}", { gateway: s.gateway, judge: "typesafe/jev" });
		try {
			expect(await judge({}, q)).toBeNull();
			expect(await judge({}, q)).toBeNull();
			expect(warned).toEqual(["The judge model typesafe/jev failed (HTTP 503); plain rules decide until it answers."]);
		} finally { s.stop(); }
	});
});

describe("probeModels", () => {
	test("each distinct selector is tried once; a failure names its selector, every role using it and why; omp's default is not tried", async () => {
		const tried = [];
		const exec = async (sel) => { tried.push(sel); if (sel.startsWith("bad/")) throw new Error(`Model "${sel}" not found`); };
		expect(await probeModels({ generator: "bad/x", evaluator: "bad/x", judge: "@smol", other: null }, { exec }))
			.toEqual([{ selector: "bad/x", roles: ["generator", "evaluator"], why: 'Model "bad/x" not found' }]);
		expect(tried.sort()).toEqual(["@smol", "bad/x"]);
		expect(await probeModels({ generator: "ok/a", evaluator: "ok/b", judge: "@smol" }, { exec })).toEqual([]);
	});
});
