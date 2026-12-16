// config/models.js: resolveModels, the model a session ran, presets.
import { describe, expect } from "bun:test";
import { modelShown, readOmpModels, presetRefusal, presetRoles, resolvePresets, resolveModel, resolveModels, routableRoles } from "../../../src/config/models.js";
import { concurrent as test } from "../../support/loop-fixture.js";

describe("resolveModels", () => {
	const all = { default: "c/default", generator: "c/gen", evaluator: "c/eval", judge: "c/judge" };
	test("per role: role flag > --model > config role > config default > omp default; judge > @smol", () => {
		expect(resolveModels({ generatorModel: "f/gen", evaluatorModel: "f/eval", judgeModel: "f/judge", model: "f/any" }, all)).toEqual({ generator: "f/gen", evaluator: "f/eval", judge: "f/judge" });
		expect(resolveModels({ model: "f/any" }, all)).toEqual({ generator: "f/any", evaluator: "f/any", judge: "c/judge" });
		expect(resolveModels({}, all)).toEqual({ generator: "c/gen", evaluator: "c/eval", judge: "c/judge" });
		expect(resolveModels({}, { default: "c/default" })).toEqual({ generator: "c/default", evaluator: "c/default", judge: "@smol" });
		expect(resolveModels({}, { generator: null, default: "c/default" })).toEqual({ generator: "c/default", evaluator: "c/default", judge: "@smol" });
		expect(resolveModels({}, null)).toEqual({ generator: null, evaluator: null, judge: "@smol" });
	});
	test("a config string covers generator and evaluator, never the judge", () => {
		expect(resolveModels({}, "c/str")).toEqual({ generator: "c/str", evaluator: "c/str", judge: "@smol" });
		expect(resolveModels({ evaluatorModel: "f/eval" }, "c/str")).toEqual({ generator: "c/str", evaluator: "f/eval", judge: "@smol" });
	});
	test("a role flag or --model pins a role, so a route never picks its model", () => {
		expect(routableRoles({})).toEqual(["generator", "evaluator"]);
		expect(routableRoles({ generatorModel: "x" })).toEqual(["evaluator"]);
		expect(routableRoles({ evaluatorModel: "x", judgeModel: "j" })).toEqual(["generator"]);
		expect(routableRoles({ model: "x" })).toEqual([]);
	});
});

describe("the model a session ran", () => {
	const roles = { default: "anthropic/claude-opus-5-5:medium", smol: "anthropic/claude-haiku-5-5:low" };
	test("no selector is omp's default role, pi/<role> and @<role> name that role, a concrete selector is itself", () => {
		expect(resolveModel(null, roles)).toEqual({ modelRole: "default", resolved: "anthropic/claude-opus-5-5:medium" });
		expect(resolveModel("@smol", roles)).toEqual({ modelRole: "smol", resolved: "anthropic/claude-haiku-5-5:low" });
		expect(resolveModel("@smol", roles)).toEqual({ modelRole: "smol", resolved: "anthropic/claude-haiku-5-5:low" });
		expect(resolveModel("@smol:high", roles)).toEqual({ modelRole: "smol", resolved: "anthropic/claude-haiku-5-5:high" });
		expect(resolveModel("openai/gpt-6:high", roles)).toEqual({ modelRole: null, resolved: "openai/gpt-6:high" });
		expect(resolveModel("@judge", roles)).toEqual({ modelRole: "judge", resolved: null }); // no such role in omp's map
		expect(resolveModel(null, null)).toEqual({ modelRole: "default", resolved: null });
	});
	test("shown as the resolved model without its provider, else @role; old null records read @default; unlaunched is empty", () => {
		expect(modelShown({ model: null, modelRole: "default", resolved: "anthropic/claude-opus-5-5:medium" })).toBe("claude-opus-5-5:medium");
		expect(modelShown({ model: null, modelRole: "default", resolved: null })).toBe("@default");
		expect(modelShown({ model: "@smol", modelRole: "smol", resolved: null })).toBe("@smol");
		expect(modelShown({ model: null })).toBe("@default"); // logged before roles were recorded
		expect(modelShown({ model: "@smol" })).toBe("@smol");
		expect(modelShown({ model: "a/b:high", modelRole: null, resolved: "a/b:high" })).toBe("b:high");
		expect(modelShown({ model: "a/b:high", modelRole: null, resolved: "a/b:high" }, { bare: false })).toBe("a/b:high");
		expect(modelShown({ model: "a/b:high" }, { bare: false })).toBe("a/b:high");
		expect(modelShown({})).toBe("");
	});
	test("omp's roles and presets come from one `omp config list --json` in the given directory; a failure reads as unknown", async () => {
		const calls = [];
		const answer = (r) => async (cmd, opts) => { calls.push([cmd.join(" "), opts.cwd]); return r; };
		const list = { modelRoles: { value: roles }, modelPresets: { value: { fast: { modelRoles: { default: "p/fast" } } } }, modelPreset: { value: "fast" }, other: { value: 1 } };
		expect(await readOmpModels(answer({ code: 0, out: JSON.stringify(list) }), "/wt")).toEqual({ roles, presets: list.modelPresets.value, preset: "fast" });
		expect(calls).toEqual([["omp config list --json", "/wt"]]);
		// unset keys carry no value; an omp before 19.6.1 has no modelPreset key at all
		expect(await readOmpModels(answer({ code: 0, out: JSON.stringify({ modelRoles: { value: roles }, modelPresets: {}, modelPreset: {} }) }), "/wt")).toEqual({ roles, presets: {}, preset: null });
		expect(await readOmpModels(answer({ code: 0, out: JSON.stringify({ modelRoles: { value: roles } }) }), "/wt")).toEqual({ roles, presets: null, preset: null });
		for (const r of [{ code: 1, out: "" }, { code: 0, out: "not json" }, { code: 0, out: "[]" }])
			expect(await readOmpModels(answer(r), "/wt")).toBeNull();
		expect(await readOmpModels(async () => { throw new Error("no omp"); }, "/wt")).toBeNull();
	});
	test("a preset maps only the roles it sets, null unsets one, the rest inherit; no name is omp's default preset when it has it", () => {
		const omp = { roles: { default: "a/opus", smol: "a/haiku", slow: "a/max" }, presets: { fast: { modelRoles: { default: "a/sonnet:low", slow: null } }, bare: {} }, preset: null };
		expect(presetRoles(omp, "fast")).toEqual({ default: "a/sonnet:low", smol: "a/haiku" });
		expect(presetRoles(omp, "bare")).toEqual(omp.roles); // a preset with no roles changes none
		expect(presetRoles(omp)).toEqual(omp.roles);
		expect(presetRoles({ ...omp, preset: "fast" })).toEqual({ default: "a/sonnet:low", smol: "a/haiku" }); // omp's default preset
		expect(presetRoles({ ...omp, preset: "gone" })).toEqual(omp.roles); // a default naming no preset: omp ignores it
		expect(presetRoles({ ...omp, presets: null }, "fast")).toEqual(omp.roles); // an omp before 19.6.1
		expect(presetRoles(null, "fast")).toBeNull();
		expect(resolveModel(null, presetRoles(omp, "fast"))).toEqual({ modelRole: "default", resolved: "a/sonnet:low" });
		expect(resolveModel("@slow", presetRoles(omp, "fast"))).toEqual({ modelRole: "slow", resolved: null }); // unset by the preset
		expect(resolveModel("x/y", presetRoles(omp, "fast"))).toEqual({ modelRole: null, resolved: "x/y" }); // an explicit model beats it
	});
	test("the configured presets refuse a start when omp has no such preset, predates 19.6.1 or can't be read; none configured never does", () => {
		const omp = { roles: {}, presets: { fast: { modelRoles: {} }, deep: {}, broken: "x" }, preset: null };
		const from = (role) => `${role}.json`;
		expect(resolvePresets({ generatorPreset: "fast" })).toEqual({ generator: "fast", evaluator: null });
		expect(resolvePresets("a/b")).toEqual({ generator: null, evaluator: null });
		expect(presetRefusal(null, { generator: null, evaluator: null }, from)).toBeNull();
		expect(presetRefusal(omp, { generator: "fast", evaluator: "deep" }, from)).toBeNull();
		expect(presetRefusal(omp, { generator: "nope", evaluator: "broken" }, from)).toBe("Model preset nope (generator, from generator.json) is not one of omp's presets (deep, fast).\nModel preset broken (evaluator, from evaluator.json) is not one of omp's presets (deep, fast).");
		expect(presetRefusal({ ...omp, presets: null }, { generator: "fast", evaluator: null }, from)).toBe("The installed omp has no modelPreset setting: model presets need omp 19.6.1 or newer (generator preset fast, from generator.json). Update omp, or remove the preset.");
		expect(presetRefusal(null, { generator: null, evaluator: "fast" }, from)).toContain("omp's model presets can't be read");
	});
});
