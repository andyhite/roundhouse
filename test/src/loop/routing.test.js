// loop/routing.js: raiseTier, judgeTier and makeRouter against the fake SystemOne.
import { describe, expect } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkJudges } from "../../../src/integrations/gateway.ts";
import { judgeTier, makeRouter, raiseTier } from "../../../src/loop/routing.ts";
import { patient, serve, slack, concurrent as test, until } from "../../support/loop-fixture.js";

describe("routing", () => {
	test("each evaluation that sent the issue back raises the tier one step, up to heavy", () => {
		expect([0, 1, 2, 3].map((n) => raiseTier("light", n))).toEqual(["light", "standard", "heavy", "heavy"]);
		expect([0, 1].map((n) => raiseTier("standard", n))).toEqual(["standard", "heavy"]);
		expect([0, 4].map((n) => raiseTier("heavy", n))).toEqual(["heavy", "heavy"]);
		expect([raiseTier("light"), raiseTier("heavy", -1), raiseTier("nope", 1)]).toEqual(["light", "heavy", "standard"]);
	});

	const tier = (choice, p = 0.9) => Response.json({ answers: { tier: { type: "choice", choice, confidence: p, probabilities: { [choice]: p } } } });
	const tiers = { light: "p/light", standard: "p/std", heavy: "p/heavy" };

	test("a judgment is one line to `omp auth-gateway stdio`: the selector as the model, replies matched by id in any order", async () => {
		const s = await serve(async (b) => { if (b.state.title === "slow") await Bun.sleep(300); return tier(b.state.title === "slow" ? "heavy" : "light", 0.8); });
		try {
			const [slow, fast] = [judgeTier(s.gateway, "@judge", { title: "slow" }), judgeTier(s.gateway, "openrouter/typesafe/jev-1.14", { title: "fast" })];
			expect(await fast).toEqual({ tier: "light", p: 0.8 });
			expect(await slow).toEqual({ tier: "heavy", p: 0.8 });
			expect(s.spawned).toEqual([["omp", "auth-gateway", "stdio"]]);
			expect(s.seen.map((r) => [r.path, r.body.model]).sort()).toEqual([["/v1/systemone", "@judge"], ["/v1/systemone", "openrouter/typesafe/jev-1.14"]]);
			expect(s.seen[0].body.questions.tier).toMatchObject({ type: "choice", criteria: { light: expect.any(String), standard: expect.any(String), heavy: expect.any(String) } });
			await checkJudges(s.gateway);
			writeFileSync(join(s.dir, "gateway-no-judges"), "");
			await expect(checkJudges(s.gateway)).rejects.toThrow("omp 0.0.0-fake serves no judge models: routing needs omp 18.18.8 or newer");
		} finally { s.stop(); }
	});

	test("the router maps the raised tier to its selector, and on errors, timeouts, out-of-shape answers or a dead gateway runs the standard tier, warning once per run of failures", async () => {
		const failed = { tier: "standard", tierP: null, model: "p/std" };
		let next = () => tier("light", 1);
		const s = await serve(() => next());
		const warned = [];
		const timeoutMs = Math.round(patient(150)); // the timeout step's: a warm round trip through the gateway child, on a loaded machine
		const opts = { timeoutMs: 20_000 }; // every other step must get its answer, so the load can't turn one into a timeout
		const route = makeRouter({ tiers }, "typesafe/j", s.gateway, (l) => warned.push(l), opts);
		const starts = () => (readFileSync(join(s.dir, "gateway.log"), "utf8").match(/^start /gm) ?? []).length;
		try {
			await checkJudges(s.gateway); // the gateway is up (its start has no budget here): timeoutMs covers only round trips
			expect(await route({}, 0)).toEqual({ tier: "light", tierP: 1, model: "p/light" });
			expect(await route({}, 1)).toEqual({ tier: "standard", tierP: 1, model: "p/std" });
			next = () => new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 401 });
			expect(await route({}, 0)).toEqual(failed);
			expect(await route({}, 1)).toEqual({ tier: "heavy", tierP: null, model: "p/heavy" }); // raised as a judged tier is
			next = () => Bun.sleep(timeoutMs * 4).then(() => tier("light"));
			opts.timeoutMs = timeoutMs;
			expect(await route({}, 0)).toEqual(failed);
			opts.timeoutMs = 20_000;
			next = () => tier("enormous");
			expect(await route({}, 0)).toEqual(failed);
			expect(warned).toEqual([expect.stringContaining("The routing judge typesafe/j failed (HTTP 401: bad key)")]);
			next = () => tier("heavy", 0.97);
			expect(await route({}, 0)).toEqual({ tier: "heavy", tierP: 0.97, model: "p/heavy" });
			next = () => Response.json({ answers: {} });
			expect(await route({}, 0)).toEqual(failed);
			expect(warned).toHaveLength(2);
			expect(warned[1]).toContain("answered out of shape");
			// The child dies: judgments fail at once until it is started again, then go through the new one.
			next = () => tier("light", 1);
			expect(await route({}, 0)).toMatchObject({ tier: "light" });
			const pid = Number(readFileSync(join(s.dir, "gateway.log"), "utf8").match(/^start (\d+)/m)[1]), before = starts();
			writeFileSync(join(s.dir, "gateway-down"), "");
			process.kill(pid, "SIGKILL");
			// The router has seen it exit once the gateway starts again (the fake is down, so that start fails at once).
			await until("the gateway restarted after its kill", () => starts() > before);
			expect(await route({}, 0)).toEqual(failed);
			expect(warned[2]).toContain("The routing judge typesafe/j failed (omp auth-gateway exited");
			rmSync(join(s.dir, "gateway-down"));
			await until("the new gateway answering", async () => (await route({}, 0)).tierP !== null, 10_000);
			expect(await route({}, 0)).toMatchObject({ tier: "light" });
			expect(s.spawned.length).toBeGreaterThanOrEqual(3);
		} finally { s.stop(); }
	});

	test("a judgment that outlasts its timeout fails as a timeout, with its request in the gateway's log", async () => {
		const timeoutMs = Math.round(200 * slack());
		const s = await serve(() => Bun.sleep(timeoutMs * 5).then(() => tier("light")));
		try {
			await checkJudges(s.gateway); // up first, so the request is written and the timeout is the answer's alone
			await expect(judgeTier(s.gateway, "typesafe/j", {}, { timeoutMs })).rejects.toThrow(`no answer within ${timeoutMs / 1000} s`);
			// the gateway took the request and was left waiting for the slow server: not a gateway that never started
			await until("the request in gateway.log", () => readFileSync(join(s.dir, "gateway.log"), "utf8").includes("/v1/systemone"));
		} finally { s.stop(); }
	});
});
