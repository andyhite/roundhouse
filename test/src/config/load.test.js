// config/load.js: loadConfig and readConfig, every field's validation, user and project merge, checksProblem.
import { describe, expect } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig, readConfig, routeRoles, checksProblem, committedChecks, loadConfig as loadConfigRaw, BOARD } from "../../../src/config/load.ts";
import { concurrent as test, scratchDir } from "../../support/loop-fixture.js";

const tmp = () => scratchDir("roundhouse-core-");

describe("loadConfig", () => {
	const SYS = { judge: "typesafe/j", judgeType: "systemone" };
	const at = (config) => { const dir = tmp(); if (config !== undefined) { mkdirSync(join(dir, ".roundhouse"), { recursive: true }); } if (config !== undefined) writeFileSync(join(dir, ".roundhouse/config.json"), JSON.stringify(config)); return dir; };
	// No user config unless a test writes one: the developer's own ~/.config/roundhouse never leaks in. The env is passed, not patched
	// into process.env, which concurrent tests share. A HOME of its own with no config file, for every call that names no env.
	const noUser = { HOME: scratchDir("roundhouse-core-home-") };
	const loadConfig = (root, env = noUser) => loadConfigRaw(root, env);
	const withUser = (user) => { const home = tmp(); mkdirSync(join(home, ".config/roundhouse"), { recursive: true }); writeFileSync(join(home, ".config/roundhouse/config.json"), JSON.stringify(user)); return { HOME: home }; };
	test("a missing config points at init", () => {
		expect(() => loadConfig(at())).toThrow("run roundhouse init");
	});
	test("only check is required; the rest defaults", () => {
		expect(loadConfig(at({ check: "make test" }))).toEqual({ check: "make test", worktrees: ".worktrees", shared: [], clone: true, lock: null, push: true, integration: "issue", publish: "merge", autoMerge: false, holdWhenLocked: false, keepAwake: "idle", budget: null, notify: null, route: null, authors: [], limits: { noProgress: 3, rounds: 3, infra: 3 }, intake: { defaultPriority: 2 }, ask: { timeoutSeconds: 600 }, checks: { concurrent: 1, scope: "repo", timeout: 1200 }, board: BOARD });
	});
	test("every bad field is named, and absolute shared paths are refused", () => {
		expect(() => loadConfig(at({ check: " ", shared: ["/etc"], push: "yes" }))).toThrow(/check must be a command; shared must be a list of relative paths; push must be true or false/);
	});
	test("an unknown top-level key is refused, naming it and the file; every known key still loads", () => {
		const root = at({ check: "x", budjet: { run: 1 } });
		expect(() => loadConfig(root)).toThrow(`${join(root, ".roundhouse/config.json")}: budjet is not a setting: it takes only worktrees, shared, clone, lock, push, integration, publish, autoMerge, holdWhenLocked, keepAwake, budget, notify, route, authors, check, precheck, model, limits, intake, ask, checks`);
		expect(() => loadConfig(at({ check: "x", chek: 1, worktree: "y" }))).toThrow(/chek, worktree are not settings/);
		expect(loadConfig(at({ check: "x", worktrees: "w", shared: ["a"], clone: false, lock: "l", push: false, holdWhenLocked: true, budget: { run: 1 }, notify: "n", route: null, model: "a/b", limits: { rounds: 2 }, intake: {}, ask: {}, checks: {} })).worktrees).toBe("w");
		expect(() => loadConfig(at({ check: "x", holdWhenLocked: "yes" }))).toThrow(/holdWhenLocked must be true or false/);
		expect(() => loadConfig(at({ check: "x", clone: "yes" }))).toThrow(/clone must be true or false/);
		expect(() => loadConfig(at({ check: "x" }), withUser({ shared: ["a"] }))).toThrow(/shared is project-only/);
	});
	test("keepAwake: false is off and true system; anything else is refused, naming the key and the file", () => {
		expect(loadConfig(at({ check: "x", keepAwake: false })).keepAwake).toBe("off");
		expect(loadConfig(at({ check: "x", keepAwake: true })).keepAwake).toBe("system");
		expect(loadConfig(at({ check: "x" }), withUser({ keepAwake: "idle" })).keepAwake).toBe("idle");
		const root = at({ check: "x", keepAwake: "sometimes" });
		expect(() => loadConfig(root)).toThrow(`${join(root, ".roundhouse/config.json")}: keepAwake must be "off", "idle", "display" or "system" (false is "off", true "system"), got "sometimes"`);
	});
	test("caches and busy are gone: either stops the load, naming the key, the file and clone", () => {
		const root = at({ check: "x", caches: ["node_modules"], busy: "xcodebuild" });
		expect(() => loadConfig(root)).toThrow(`${join(root, ".roundhouse/config.json")}: caches is no longer a setting (worktrees are cloned by omp worktree add, which carries ignored files such as build folders); busy is no longer a setting (worktrees are cloned from the main checkout by omp worktree add, with nothing to wait for): remove them; "clone" replaces them`);
		expect(() => loadConfig(at({ check: "x", busy: null }))).toThrow(/busy is no longer a setting.*: remove it; "clone" replaces it/);
	});
	test("precheck is optional; a blank or non-string one is refused, naming the key; it is project-only", () => {
		expect(loadConfig(at({ check: "x", precheck: "bun test fast" })).precheck).toBe("bun test fast");
		expect(loadConfig(at({ check: "x" })).precheck).toBeUndefined();
		for (const precheck of ["", "  ", 3, ["a"]]) expect(() => loadConfig(at({ check: "x", precheck }))).toThrow(/precheck must be a command/);
		expect(loadConfig(at({ check: "x", precheck: null })).precheck).toBeUndefined(); // null is the default: left out
		expect(() => loadConfig(at({ check: "x" }), withUser({ precheck: "y" }))).toThrow(/precheck is project-only/);
	});
	test('publish is "merge" or "merge-request", autoMerge a boolean, integration "issue" or "epic": all project-only; retired values are refused with what to write instead, and the file is left as it was', () => {
		expect(loadConfig(at({ check: "x", publish: "merge-request", autoMerge: true }))).toMatchObject({ integration: "issue", publish: "merge-request", autoMerge: true });
		expect(loadConfig(at({ check: "x", publish: "merge", integration: "issue" })).publish).toBe("merge");
		expect(loadConfig(at({ check: "x", publish: "merge-request", integration: "epic" }))).toMatchObject({ integration: "epic", publish: "merge-request", autoMerge: false });
		expect(loadConfig(at({ check: "x", publish: null, autoMerge: null }))).toMatchObject({ publish: "merge", autoMerge: false });
		for (const [config, why] of [
			[{ publish: "pr" }, 'publish "pr" is no longer a value: use "merge-request" (a merge request now waits for a person to merge it; add "autoMerge": true to have it merge once its checks pass)'],
			[{ publish: "local" }, 'publish "local" is no longer a value: use "merge"'],
			[{ publish: "merge-request", publishMethod: "merge" }, 'publishMethod is no longer a setting (a merge request always merges with a merge commit, so main keeps the verified sha: remove it). roundhouse config can\'t repair this file: it validates the whole file, so it refuses each change while a retired value remains. Edit .roundhouse/config.json by hand (delete "publishMethod", in one edit)'],
			[{ publish: "pr", publishMethod: "merge" }, 'publishMethod is no longer a setting (a merge request always merges with a merge commit, so main keeps the verified sha: remove it); publish "pr" is no longer a value: use "merge-request" (a merge request now waits for a person to merge it; add "autoMerge": true to have it merge once its checks pass). roundhouse config can\'t repair this file: it validates the whole file, so it refuses each change while a retired value remains. Edit .roundhouse/config.json by hand (delete "publishMethod" and change "publish": "pr" to "merge-request", in one edit), commit it to main, then start the loop again; or move it aside, run roundhouse init to write a new one and copy back the settings you keep'],
			[{ integration: "individual" }, 'integration must be "issue" or "epic", got "individual"'],
			[{ autoMerge: "on" }, 'autoMerge must be true or false, got "on"'],
			[{ publish: "github" }, 'publish must be "merge" or "merge-request", got "github"'],
			[{ publish: true }, 'publish must be "merge" or "merge-request", got true'],
			[{ publish: "merge-request", push: false }, 'publish "merge-request" pushes the branch: it needs push true'],
		]) {
			const root = at({ check: "x", ...config }), file = join(root, ".roundhouse/config.json"), bytes = readFileSync(file);
			expect(() => loadConfig(root)).toThrow(`${file}: ${why}`);
			expect(readFileSync(file).equals(bytes)).toBe(true); // refused, never rewritten
		}
		for (const k of ["publish", "autoMerge", "integration"]) expect(() => loadConfig(at({ check: "x" }), withUser({ [k]: k === "autoMerge" ? true : "merge" }))).toThrow(new RegExp(`${k} is project-only`));
	});
	test("a shared entry with a .. segment is refused; nested paths and dotted names are fine", () => {
		expect(() => loadConfig(at({ check: "x", shared: ["../x"] }))).toThrow(/shared entry "\.\.\/x" must not contain a \.\. segment/);
		expect(() => loadConfig(at({ check: "x", shared: ["a/../../b"] }))).toThrow(/shared entry "a\/\.\.\/\.\.\/b"/);
		expect(loadConfig(at({ check: "x", shared: ["a/b", "..env", "a..b/c"] })).shared).toEqual(["a/b", "..env", "a..b/c"]);
	});
	test("model is optional; null is unset; bad values are refused", () => {
		expect(loadConfig(at({ check: "x", model: "a/b" })).model).toBe("a/b");
		expect(loadConfig(at({ check: "x", model: null })).model).toBeNull();
		for (const model of ["", "  ", 3, ["a"]]) expect(() => loadConfig(at({ check: "x", model }))).toThrow(/model must be a non-blank/);
	});
	test("model may be an object of per-role selectors; other shapes are refused", () => {
		const model = { default: "a/d", generator: "a/g", evaluator: null, judge: "a/j" };
		expect(loadConfig(at({ check: "x", model })).model).toEqual(model);
		expect(loadConfig(at({ check: "x", model: {} })).model).toEqual({});
		for (const [bad, why] of [[{ planner: "a/b" }, "model has unknown key planner: only default, generator, evaluator, judge, judgeType, generatorPreset and evaluatorPreset"], [{ generator: "" }, 'model.generator "" must be'], [{ judge: " " }, 'model.judge " " must be'],
			[{ evaluator: 3 }, "model.evaluator 3 must be"], [{ default: ["a"] }, 'model.default ["a"] must be'], [{ generator: { x: 1 } }, 'model.generator {"x":1} must be'], [{ generatorPreset: "" }, 'model.generatorPreset "" must be a non-blank omp preset name or null']])
			expect(() => loadConfig(at({ check: "x", model: bad }))).toThrow(why);
	});
	test("budget takes optional positive issue and run amounts; other shapes are refused", () => {
		expect(loadConfig(at({ check: "x", budget: { issue: 2.5, run: null } })).budget).toEqual({ issue: 2.5, run: null });
		expect(loadConfig(at({ check: "x", budget: {} })).budget).toEqual({});
		for (const bad of [5, []]) expect(() => loadConfig(at({ check: "x", budget: bad }))).toThrow(/budget must be/);
		for (const [bad, why] of [[{ issue: 0 }, "budget.issue 0 must be a positive number of USD or null"], [{ run: -1 }, "budget.run -1 must be"], [{ issue: "5" }, 'budget.issue "5" must be'],
			[{ run: { usd: 1 } }, 'budget.run {"usd":1} must be'], [{ isue: 5 }, "budget has unknown key isue: only issue and run"]])
			expect(() => loadConfig(at({ check: "x", budget: bad }))).toThrow(why);
	});
	test("limits merge positive integers over the defaults; other shapes are refused", () => {
		expect(loadConfig(at({ check: "x", limits: { rounds: 5 } })).limits).toEqual({ noProgress: 3, rounds: 5, infra: 3 });
		for (const bad of [3, []]) expect(() => loadConfig(at({ check: "x", limits: bad }))).toThrow(/limits must be/);
		for (const [bad, why] of [[{ rounds: 0 }, "limits.rounds 0 must be a positive integer"], [{ infra: -1 }, "limits.infra -1 must be"], [{ noProgress: 1.5 }, "limits.noProgress 1.5 must be"],
			[{ rounds: "5" }, 'limits.rounds "5" must be'], [{ retries: 2 }, "limits has unknown key retries: only noProgress, rounds and infra"]])
			expect(() => loadConfig(at({ check: "x", limits: bad }))).toThrow(why);
	});
	test("intake.defaultPriority takes 0 to 4 over the default 2; other values and keys are refused, named", () => {
		expect(loadConfig(at({ check: "x", intake: { defaultPriority: 0 } })).intake).toEqual({ defaultPriority: 0 });
		expect(loadConfig(at({ check: "x", intake: {} })).intake).toEqual({ defaultPriority: 2 });
		for (const bad of [5, -1, 1.5, "2", null]) expect(() => loadConfig(at({ check: "x", intake: { defaultPriority: bad } }))).toThrow(`intake.defaultPriority ${JSON.stringify(bad)} must be an integer from 0 to 4`);
		expect(() => loadConfig(at({ check: "x", intake: { defaultPriority: 1, judge: "a", size: 3 } }))).toThrow("intake has unknown keys judge, size: only defaultPriority");
		for (const bad of [3, []]) expect(() => loadConfig(at({ check: "x", intake: bad }))).toThrow("intake must be an object with only defaultPriority");
	});
	test("ask.timeoutSeconds takes 0 or more whole seconds over the default 600; other values and keys are refused, named", () => {
		expect(loadConfig(at({ check: "x", ask: { timeoutSeconds: 0 } })).ask).toEqual({ timeoutSeconds: 0 });
		expect(loadConfig(at({ check: "x", ask: {} })).ask).toEqual({ timeoutSeconds: 600 });
		for (const bad of [-1, 1.5, "60", null]) expect(() => loadConfig(at({ check: "x", ask: { timeoutSeconds: bad } }))).toThrow(`ask.timeoutSeconds ${JSON.stringify(bad)} must be a whole number of seconds, 0 or more`);
		for (const bad of [3, [], { timeout: 60 }]) expect(() => loadConfig(at({ check: "x", ask: bad }))).toThrow("ask must be an object with only timeoutSeconds");
	});
	test("board takes columns and doneDays over the default; the user config sets it and the project's keys win; each bad value is refused naming board.columns or board.doneDays", () => {
		const cols = [{ title: "Todo", statuses: ["triage", "ready"] }, { title: "Rest", statuses: ["building"] }];
		expect(loadConfig(at({ check: "x", board: { columns: cols } })).board).toEqual({ columns: cols, doneDays: 3 });
		expect(loadConfig(at({ check: "x", board: { doneDays: 0 } })).board).toEqual({ columns: BOARD.columns, doneDays: 0 });
		expect(loadConfig(at({ check: "x", board: null }), withUser({ board: { doneDays: 9 } })).board).toEqual(BOARD);
		expect(loadConfig(at({ check: "x", board: { doneDays: 30 } }), withUser({ board: { columns: cols, doneDays: 9 } })).board).toEqual({ columns: cols, doneDays: 30 });
		const bad = (board) => () => loadConfig(at({ check: "x", board }));
		expect(bad({ columns: [] })).toThrow("board.columns must be a non-empty list");
		expect(bad({ columns: "all" })).toThrow("board.columns must be a non-empty list");
		expect(bad({ columns: [{ statuses: ["ready"] }] })).toThrow("board.columns[0] needs a title");
		expect(bad({ columns: [{ title: " ", statuses: ["ready"] }] })).toThrow("board.columns[0] needs a title");
		expect(bad({ columns: [{ title: "A" }] })).toThrow("board.columns[0] (A) needs statuses");
		expect(bad({ columns: [{ title: "A", statuses: [] }] })).toThrow("board.columns[0] (A) needs statuses");
		expect(bad({ columns: [{ title: "A", statuses: ["doing"] }] })).toThrow('board.columns[0] has unknown status "doing"');
		expect(bad({ columns: [{ title: "A", statuses: ["ready"] }, { title: "B", statuses: ["ready"] }] })).toThrow("board.columns lists status ready more than once");
		for (const v of [-1, 31, 1.5, "3", null]) expect(bad({ doneDays: v })).toThrow(`board.doneDays ${JSON.stringify(v)} must be a whole number of days from 0 to 30`);
		expect(bad({ doneDays: 1, rows: [] })).toThrow("board has unknown key rows: only columns and doneDays");
		expect(() => loadConfig(at({ check: "x" }), withUser({ board: { doneDays: 31 } }))).toThrow(/config\.json: board\.doneDays 31 must be/);
	});
	test("authors is a list of kata actors, from the project or the user config; other shapes are refused", () => {
		expect(loadConfig(at({ check: "x", authors: ["review-loop"] })).authors).toEqual(["review-loop"]);
		expect(loadConfig(at({ check: "x" }), withUser({ authors: ["bot"] })).authors).toEqual(["bot"]);
		for (const bad of ["bot", [""], [" "], [3]]) expect(() => loadConfig(at({ check: "x", authors: bad }))).toThrow("authors must be a list of kata actors");
	});
	test("notify is a command or null", () => {
		expect(loadConfig(at({ check: "x", notify: null })).notify).toBeNull();
		expect(loadConfig(at({ check: "x", notify: "say \"$1\"" })).notify).toBe("say \"$1\"");
		for (const bad of ["", " ", 5, ["say"]]) expect(() => loadConfig(at({ check: "x", notify: bad }))).toThrow(/notify must be/);
	});
	test("checks merge a positive concurrent, a repo or machine scope and a timeout (1200 s unless set) over the defaults; every bad part is named", () => {
		expect(loadConfig(at({ check: "x" })).checks).toEqual({ concurrent: 1, scope: "repo", timeout: 1200 });
		expect(loadConfig(at({ check: "x", checks: { concurrent: 3 } })).checks).toEqual({ concurrent: 3, scope: "repo", timeout: 1200 });
		expect(loadConfig(at({ check: "x", checks: { scope: "machine" } })).checks).toEqual({ concurrent: 1, scope: "machine", timeout: 1200 });
		for (const [bad, why] of [[{ concurrent: 0 }, "checks.concurrent 0 must be a positive integer"], [{ concurrent: 1.5 }, "checks.concurrent 1.5 must be a positive integer"],
			[{ concurrent: "2" }, 'checks.concurrent "2" must be a positive integer'], [{ scope: "host" }, 'checks.scope "host" must be repo or machine'],
			[{ timeout: 0 }, "checks.timeout 0 must be a positive number of seconds"], [{ timeout: -5 }, "checks.timeout -5 must be a positive number of seconds"],
			[{ timeout: "60" }, 'checks.timeout "60" must be a positive number of seconds'], [{ timeout: null }, "checks.timeout null must be a positive number of seconds"],
			[{ slots: 2, max: 1 }, "checks has unknown keys slots, max: only concurrent, scope and timeout"], [[2], "checks must be an object"]])
			expect(() => loadConfig(at({ check: "x", checks: bad }))).toThrow(why);
		expect(() => loadConfig(at({ check: "x", checks: { concurrent: -1, scope: "all", x: 1 } }))).toThrow("checks has unknown key x: only concurrent, scope and timeout; checks.concurrent -1 must be a positive integer; checks.scope \"all\" must be repo or machine");
		for (const timeout of [90, 5000]) expect(loadConfig(at({ check: "x", checks: { timeout } })).checks).toEqual({ concurrent: 1, scope: "repo", timeout });
	});
	test("route names all three tiers, and a SystemOne judge, any omp selector, comes from model; other shapes are refused, naming what's wrong", () => {
		const tiers = { light: "a/l:low", standard: "a/s", heavy: "a/h:high" };
		for (const judge of ["@judge", "typesafe/jev-1.14.0", "openrouter/typesafe/jev-1.14", "typesafe/jev-latest,openrouter/typesafe/jev-1.14"])
			expect(loadConfig(at({ check: "x", model: { judge, judgeType: "systemone" }, route: { tiers } })).route).toEqual({ tiers });
		expect(loadConfig(at({ check: "x", route: null })).route).toBeNull();
		const bad = {
			"route must be null": [5, [], "typesafe/jev"],
			"route has unknown key extra": [{ tiers, extra: 1 }],
			"route.tiers must have exactly light, standard and heavy": [{}, { tiers: { light: "a", standard: "b" } },
				{ tiers: { ...tiers, heavy: " " } }, { tiers: { ...tiers, huge: "c" } }, { tiers: { ...tiers, light: 3 } }],
		};
		for (const [why, routes] of Object.entries(bad)) for (const route of routes) expect(() => loadConfig(at({ check: "x", model: SYS, route }))).toThrow(why);
		for (const model of [{ judgeType: "gateway" }, { judgeType: 5 }]) expect(() => loadConfig(at({ check: "x", model }))).toThrow("judgeType of llm or systemone");
	});
	test("route.judge moved to model.judge with model.judgeType systemone: a config file that has it is refused, naming the file", () => {
		const tiers = { light: "a/l", standard: "a/s", heavy: "a/h" };
		const refusal = (file) => `${file}: route.judge moved to model.judge with model.judgeType "systemone"`;
		const dir = at({ check: "x", route: { judge: "typesafe/j", tiers, roles: "light" } });
		expect(() => loadConfig(dir)).toThrow(refusal(join(dir, ".roundhouse/config.json")));
		const env = withUser({ route: { judge: "u/j", tiers } });
		expect(() => loadConfig(at({ check: "x" }), env)).toThrow(refusal(join(env.HOME, ".config/roundhouse/config.json")));
	});
	test("route.roles pins either role to a tier or leaves it auto; a role left auto needs model.judgeType systemone", () => {
		const tiers = { light: "a/l", standard: "a/s", heavy: "a/h" };
		expect(routeRoles(loadConfig(at({ check: "x", model: SYS, route: { tiers } })).route)).toEqual({ generator: "auto", evaluator: "auto" });
		expect(routeRoles(loadConfig(at({ check: "x", model: SYS, route: { tiers, roles: { evaluator: "heavy" } } })).route)).toEqual({ generator: "auto", evaluator: "heavy" });
		expect(routeRoles(loadConfig(at({ check: "x", route: { tiers, roles: "light" } })).route)).toEqual({ generator: "light", evaluator: "light" });
		expect(routeRoles(loadConfig(at({ check: "x", route: { tiers, roles: { generator: "standard", evaluator: "heavy" } } })).route)).toEqual({ generator: "standard", evaluator: "heavy" });
		const bad = {
			'route.roles "medium" must be auto, light, standard, heavy': [{ tiers, roles: "medium" }],
			'route.roles.evaluator "medium" must be': [{ tiers, roles: { evaluator: "medium" } }],
			"route.roles has unknown key planner: only generator and evaluator": [{ tiers, roles: { planner: "light" } }],
			"route.roles must be a string or": [{ tiers, roles: ["light"] }],
		};
		for (const [why, routes] of Object.entries(bad)) for (const route of routes) expect(() => loadConfig(at({ check: "x", model: SYS, route }))).toThrow(why);
		for (const model of [undefined, { judge: "typesafe/j" }, { judge: "typesafe/j", judgeType: "llm" }, "x/m"])
			for (const route of [{ tiers, roles: { evaluator: "heavy" } }, { tiers, roles: "auto" }, { tiers }])
				expect(() => loadConfig(at({ check: "x", model, route }))).toThrow('needs a SystemOne judge: set model.judgeType to "systemone"');
	});
	test("route.subagents names a tier; a value that is no tier is refused, naming the key", () => {
		const tiers = { light: "a/l", standard: "a/s", heavy: "a/h" };
		expect(loadConfig(at({ check: "x", model: SYS, route: { tiers, subagents: "light" } })).route.subagents).toBe("light");
		expect(loadConfig(at({ check: "x", model: SYS, route: { tiers } })).route.subagents).toBeUndefined();
		for (const subagents of ["medium", "auto", "", 3, null, ["light"]])
			expect(() => loadConfig(at({ check: "x", model: SYS, route: { tiers, subagents } }))).toThrow("route.subagents " + JSON.stringify(subagents) + " must be light, standard, heavy");
	});
	describe("user config", () => {
		const tiers = { light: "u/l", standard: "u/s", heavy: "u/h" };
		test("its keys apply where the project doesn't set them; the project's own win; XDG_CONFIG_HOME is honoured", () => {
			const env = withUser({ model: "user/m", notify: "say hi", push: false });
			expect(loadConfig(at({ check: "x" }), env)).toMatchObject({ model: "user/m", notify: "say hi", push: false });
			expect(loadConfig(at({ check: "x", model: "proj/m", push: true }), env)).toMatchObject({ model: "proj/m", notify: "say hi", push: true });
			const xdg = tmp();
			mkdirSync(join(xdg, "roundhouse"));
			writeFileSync(join(xdg, "roundhouse/config.json"), JSON.stringify({ model: "xdg/m" }));
			expect(loadConfig(at({ check: "x" }), { ...env, XDG_CONFIG_HOME: xdg }).model).toBe("xdg/m");
			expect(loadConfig(at({ check: "x" }), { HOME: tmp() })).toEqual(loadConfig(at({ check: "x" }))); // no file: as before
		});
		test("limits, budget and model merge one level, route merges tiers and roles, and a project null is the built-in default", () => {
			const env = withUser({ limits: { rounds: 5 }, budget: { run: 9 }, model: { default: "u/d", judge: "u/j", judgeType: "systemone" }, route: { tiers, roles: { evaluator: "heavy" } }, notify: "say hi", push: false });
			const c = loadConfig(at({ check: "x", limits: { infra: 2 }, budget: { issue: 1 }, model: { generator: "p/g" }, route: { tiers: { light: "p/l" }, roles: { generator: "light" } } }), env);
			expect(c.limits).toEqual({ noProgress: 3, rounds: 5, infra: 2 });
			expect(c.budget).toEqual({ run: 9, issue: 1 });
			expect(c.model).toEqual({ default: "u/d", judge: "u/j", judgeType: "systemone", generator: "p/g" });
			expect(c.route).toEqual({ tiers: { ...tiers, light: "p/l" }, roles: { evaluator: "heavy", generator: "light" } });
			const off = loadConfig(at({ check: "x", route: null, limits: null, budget: null, model: null, notify: null, push: null }), env);
			expect(off).toMatchObject({ route: null, limits: { noProgress: 3, rounds: 3, infra: 3 }, budget: null, model: null, notify: null, push: true });
		});
		test("a project null is the built-in default whether or not the user config sets the key", () => {
			const keys = { limits: null, intake: null, ask: null, checks: null, keepAwake: null, worktrees: null, clone: null, push: null, authors: null, holdWhenLocked: null, budget: null, route: null, notify: null, model: null, shared: null, lock: null, publish: null, autoMerge: null, source: null };
			const builtIn = { limits: { noProgress: 3, rounds: 3, infra: 3 }, intake: { defaultPriority: 2 }, ask: { timeoutSeconds: 600 }, checks: { concurrent: 1, scope: "repo", timeout: 1200 }, keepAwake: "idle", worktrees: ".worktrees", clone: true, push: true, authors: [], holdWhenLocked: false, budget: null, route: null, notify: null, model: null, shared: [], lock: null, publish: "merge", autoMerge: false, source: null };
			const user = withUser({ limits: { rounds: 5 }, intake: { defaultPriority: 4 }, ask: { timeoutSeconds: 60 }, checks: { concurrent: 3 }, keepAwake: "system", worktrees: "../wt", clone: false, push: false, authors: ["bot"], holdWhenLocked: true, budget: { run: 9 }, notify: "say", model: "u/m" });
			for (const env of [{ HOME: tmp() }, user]) expect(loadConfig(at({ check: "x", precheck: null, ...keys }), env)).toMatchObject(builtIn);
		});
		test("ask, intake, checks, holdWhenLocked, worktrees and clone: a user value applies, a project value wins, a project null is the built-in default, and a project leaf keeps the user's other leaves", () => {
			const user = { ask: { timeoutSeconds: 60 }, intake: { defaultPriority: 4 }, checks: { concurrent: 3, timeout: 90 }, holdWhenLocked: true, worktrees: "../wt", clone: false };
			const env = withUser(user);
			expect(loadConfig(at({ check: "x" }), env)).toMatchObject({ ...user, checks: { concurrent: 3, scope: "repo", timeout: 90 } });
			const own = { ask: { timeoutSeconds: 0 }, intake: { defaultPriority: 1 }, checks: { concurrent: 2, timeout: 30 }, holdWhenLocked: false, worktrees: "w", clone: true };
			expect(loadConfig(at({ check: "x", ...own }), env)).toMatchObject({ ...own, checks: { concurrent: 2, scope: "repo", timeout: 30 } });
			expect(loadConfig(at({ check: "x", ask: null, intake: null, checks: null, holdWhenLocked: null, worktrees: null, clone: null }), env))
				.toMatchObject({ ask: { timeoutSeconds: 600 }, intake: { defaultPriority: 2 }, checks: { concurrent: 1, scope: "repo", timeout: 1200 }, holdWhenLocked: false, worktrees: ".worktrees", clone: true });
			expect(loadConfig(at({ check: "x", checks: { scope: "machine" } }), env).checks).toEqual({ concurrent: 3, scope: "machine", timeout: 90 });
			const both = withUser({ ask: { timeoutSeconds: 60 }, intake: { defaultPriority: 4 } });
			expect(loadConfig(at({ check: "x", ask: {}, intake: {} }), both)).toMatchObject({ ask: { timeoutSeconds: 60 }, intake: { defaultPriority: 4 } });
			const bad = withUser({ checks: { concurrent: 0 }, clone: "yes" }), file = join(bad.HOME, ".config/roundhouse/config.json");
			expect(() => loadConfig(at({ check: "x" }), bad)).toThrow(`${file}: clone must be true or false; checks.concurrent 0 must be a positive integer`);
		});
		test("committedChecks overlays the user config's checks on a raw project copy, as loadConfig does", () => {
			const env = withUser({ checks: { concurrent: 3, timeout: 90 } });
			expect(committedChecks(undefined, env)).toEqual({ checks: { concurrent: 3, scope: "repo", timeout: 90 } });
			expect(committedChecks({ timeout: 30 }, env)).toEqual({ checks: { concurrent: 3, scope: "repo", timeout: 30 } });
			expect(committedChecks(null, env)).toEqual({ checks: { concurrent: 1, scope: "repo", timeout: 1200 } });
			expect(committedChecks({ scope: "x" }, env).problem).toBe(`.roundhouse/config.json merged over ${join(env.HOME, ".config/roundhouse/config.json")}: checks.scope "x" must be repo or machine`);
			expect(committedChecks({ scope: "x" }, { HOME: tmp() }).problem).toBe('.roundhouse/config.json: checks.scope "x" must be repo or machine');
			// a user value the project's hides is no problem: what's validated is what applies
			expect(committedChecks({ timeout: 600 }, withUser({ checks: { timeout: -1 } }))).toEqual({ checks: { concurrent: 1, scope: "repo", timeout: 600 } });
			expect(committedChecks(undefined, withUser({ checks: { concurrent: 0 } })).problem).toMatch(/config\.json: checks\.concurrent 0 must be a positive integer$/);
			expect(committedChecks(undefined, { HOME: tmp() })).toEqual({ checks: { concurrent: 1, scope: "repo", timeout: 1200 } });
		});
		test("project-only and unknown keys in it are refused, naming the key and the file", () => {
			const env = withUser({ check: "make", precheck: "p", shared: [], lock: "scripts/lock", publish: "merge-request", autoMerge: true, colour: "red" });
			expect(() => loadConfig(at({ check: "x" }), env)).toThrow(`${join(env.HOME, ".config/roundhouse/config.json")}: check is project-only; precheck is project-only; shared is project-only; lock is project-only; publish is project-only; autoMerge is project-only; colour is not a setting`);
			const bad = withUser([]);
			expect(() => loadConfig(at({ check: "x" }), bad)).toThrow("config.json must be a JSON object");
		});
		test("a bad merged value names the file it came from", () => {
			const env = withUser({ notify: " ", limits: { rounds: 0 } }), user = join(env.HOME, ".config/roundhouse/config.json");
			const root = at({ check: "x", push: "yes", limits: { infra: 2 } });
			expect(() => loadConfig(root, env)).toThrow(`${join(root, ".roundhouse/config.json")}: push must be true or false; ${join(root, ".roundhouse/config.json")} merged over ${user}: limits.rounds 0 must be a positive integer; ${user}: notify must be a command or null`);
			try { loadConfig(root, env); } catch (e) { expect(e.files).toEqual([join(root, ".roundhouse/config.json"), user]); }
		});
		test("readConfig says where each top-level key came from", () => {
			const env = withUser({ model: "u/m", limits: { rounds: 5 }, notify: "say hi" });
			const { sources } = readConfig(at({ check: "x", limits: { infra: 2 }, shared: [".evidence"] }), env);
			expect(sources).toEqual({ worktrees: "default", shared: "project", clone: "default", lock: "default", push: "default", integration: "default", publish: "default", autoMerge: "default", holdWhenLocked: "default", keepAwake: "default", budget: "default", notify: "user", route: "default", authors: "default", check: "project", precheck: "default", model: "user", limits: "project", intake: "default", ask: "default", checks: "default", board: "default", source: "default", tasks: "default", mcpServers: "default" });
		});
	});
});

describe("user and project config merge", () => {
	test("sources name each key's file; a project null puts a user setting back to its default", () => {
		const home = tmp(), root = tmp();
		mkdirSync(join(home, ".config/roundhouse"), { recursive: true });
		writeFileSync(join(home, ".config/roundhouse/config.json"), JSON.stringify({ model: "u/m", limits: { rounds: 5 }, budget: { run: 9 }, notify: "say", push: false, route: { tiers: { light: "l", standard: "s", heavy: "h" }, roles: "light" } }));
		mkdirSync(join(root, ".roundhouse"));
		writeFileSync(join(root, ".roundhouse/config.json"), JSON.stringify({ check: "x", model: "p/m", limits: null, budget: { issue: 1 }, notify: null, push: null }));
		const { config, sources } = readConfig(root, { HOME: home });
		expect(config).toMatchObject({ model: "p/m", limits: { noProgress: 3, rounds: 3, infra: 3 }, budget: { run: 9, issue: 1 }, notify: null, push: true, route: { roles: "light" } });
		expect(sources).toEqual({ worktrees: "default", shared: "default", clone: "default", lock: "default", push: "project", integration: "default", publish: "default", autoMerge: "default", budget: "project", notify: "project", route: "user", check: "project", precheck: "default", model: "project", limits: "project", intake: "default", ask: "default", checks: "default", board: "default", authors: "default", holdWhenLocked: "default", keepAwake: "default", source: "default", tasks: "default", mcpServers: "default" });
	});
});

describe("checks and config values", () => {
	test("checksProblem: absent or valid is null; every bad part is named, in order", () => {
		for (const ok of [undefined, {}, { concurrent: 2, scope: "machine", timeout: 1.5 }]) expect(checksProblem(ok)).toBeNull();
		for (const bad of [null, [], "repo", 3]) expect(checksProblem(bad)).toBe("checks must be an object with concurrent, scope and timeout");
		expect(checksProblem({ x: 1 })).toBe("checks has unknown key x: only concurrent, scope and timeout");
		expect(checksProblem({ concurrent: 0, scope: "all", timeout: -1, a: 1, b: 2 })).toBe('checks has unknown keys a, b: only concurrent, scope and timeout; checks.concurrent 0 must be a positive integer; checks.scope "all" must be repo or machine; checks.timeout -1 must be a positive number of seconds');
	});
	test("bad checks, ask and intake values in one project config are all named, in that file", () => {
		const root = tmp();
		mkdirSync(join(root, ".roundhouse"));
		writeFileSync(join(root, ".roundhouse/config.json"), JSON.stringify({ check: "x", intake: { defaultPriority: 9 }, ask: { timeoutSeconds: -1 }, checks: { scope: "x" } }));
		expect(() => readConfig(root, { HOME: tmp() })).toThrow(`${join(root, ".roundhouse/config.json")}: intake.defaultPriority 9 must be an integer from 0 to 4; ask.timeoutSeconds -1 must be a whole number of seconds, 0 or more; checks.scope "x" must be repo or machine`);
	});
});
