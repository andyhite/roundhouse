// roundhouse config: what it reports and what it refuses run in-process on the loop harness (test/support/loop-harness.js) with
// its fake git; the commits to main run on a realGit fixture, since git's own commit and fast-forward are the point.
import { afterAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { edited, main as configMain, fromText, leaf, reportKeys, SCHEMA } from "../../../src/config/config.ts";
import { settingsView } from "../../../src/config/settings.ts";
import { mergeConfig } from "../../../src/config/load.ts";
import { bashRefusal } from "../../../src/integrations/session-guard.ts";
import { cli, fixture, gitIn as fakeGit, memLock, status } from "../../support/loop-harness.js";
import { cleanup, concurrent as test } from "../../support/loop-fixture.js";
import { fileLock } from "../../../src/runtime/file-lock.ts";
import { gitIn } from "../../support/git.js";

afterAll(() => cleanup());

const userFile = (fx) => join(fx.env.HOME, ".config/roundhouse/config.json");
const putUser = (fx, config) => {
	mkdirSync(join(fx.env.HOME, ".config/roundhouse"), { recursive: true });
	writeFileSync(userFile(fx), JSON.stringify(config, null, 2));
};
const read = (f) => (existsSync(f) ? readFileSync(f, "utf8") : null);
const config = async (fx, args = []) => {
	const r = await cli(fx, ["config", ...args, "--json"]);
	if (r.code) throw new Error(`config --json exit ${r.code}: ${r.err}`);
	return Object.fromEntries(JSON.parse(r.out).keys.map((k) => [k.key, k]));
};

describe("roundhouse config", () => {
	test("--json reports each leaf's schema, both files' values, the effective value and its source, agreeing with status --json", async () => {
		const fx = await fixture({ limits: { infra: 5 }, budget: { issue: 10 }, checks: { concurrent: 2 } });
		putUser(fx, { limits: { rounds: 4 }, model: "user/model", notify: "echo", budget: { run: 50 } });
		const keys = await config(fx);
		const { config: st } = await status(fx);
		for (const k of Object.values(keys)) {
			const path = k.key.split("."), top = path[0];
			const v = leaf(st.effective, path);
			expect([k.key, k.value]).toEqual([k.key, v === undefined ? k.default : v]);
			if (path.length === 1) expect([k.key, k.source]).toEqual([k.key, st.sources[top]]);
			// a leaf of a key status calls project may be the user's where the two files' objects merge, or a default either leaves out
			else expect({ key: k.key, ok: [st.sources[top], "default", ...(st.sources[top] === "project" ? ["user"] : [])].includes(k.source) }).toEqual({ key: k.key, ok: true });
		}
		expect(keys["limits.rounds"]).toMatchObject({ type: "integer", min: 1, default: 3, user: true, userValue: 4, value: 4, source: "user" });
		expect(keys["limits.rounds"].projectValue).toBeUndefined();
		expect(keys["limits.infra"]).toMatchObject({ projectValue: 5, value: 5, source: "project" });
		expect(keys["limits.noProgress"]).toMatchObject({ value: 3, source: "default" });
		expect(keys["budget.issue"]).toMatchObject({ projectValue: 10, value: 10, source: "project" });
		expect(keys["budget.run"]).toMatchObject({ userValue: 50, value: 50, source: "user" });
		expect(keys["model.default"]).toMatchObject({ userValue: "user/model", value: "user/model", source: "user" });
		expect(keys["checks.concurrent"]).toMatchObject({ user: true, projectValue: 2, value: 2, source: "project" });
		expect(keys["checks.timeout"]).toMatchObject({ value: 1200, source: "default" });
		expect(keys.publish).toMatchObject({ type: "enum", enum: ["merge", "merge-request"], default: "merge", source: "default" });
		expect(keys.autoMerge).toMatchObject({ type: "boolean", default: false, value: false, source: "default" });
		expect(keys.check).toMatchObject({ projectValue: "exit 0", source: "project" });
		expect(typeof keys.check.doc).toBe("string");
		expect(keys["limits.rounds"].label).toBe("Review rounds");
		// --user: the user file's keys alone
		const user = await config(fx, ["--user"]);
		expect(user.check).toBeUndefined();
		expect(user["limits.rounds"]).toMatchObject({ value: 4, source: "user" });
	});

	test("each published range is exactly what the loop accepts: a bound inside it passes, the value just past it is refused", () => {
		// source.every is only read beside a source.command
		const base = { check: "x", source: { command: "true" } };
		const loads = (key, v) => { try { mergeConfig(edited(base, key.split("."), v), {}, { projectFile: "p", userFile: "u" }); return true; } catch { return false; } };
		const bounded = SCHEMA.filter((s) => "min" in s || "max" in s || "exclusiveMin" in s);
		expect(bounded.map((s) => s.key)).toContain("budget.issue");
		for (const s of bounded) {
			const step = s.type === "integer" ? 1 : 0.5, cases = [];
			if ("min" in s) cases.push([s.min, true], [s.min - step, false]);
			if ("max" in s) cases.push([s.max, true], [s.max + step, false]);
			if ("exclusiveMin" in s) cases.push([s.exclusiveMin, false], [s.exclusiveMin + step, true]);
			for (const [v, ok] of cases) expect([s.key, v, loads(s.key, v)]).toEqual([s.key, v, ok]);
		}
	});

	test("set --user writes the user file (folder made, key order kept, 2-space JSON) and it becomes effective with source user", async () => {
		const fx = await fixture();
		let r = await cli(fx, ["config", "set", "--user", "limits.rounds", "5"]);
		expect(r.code).toBe(0);
		expect(JSON.parse(read(userFile(fx)))).toEqual({ limits: { rounds: 5 } });
		expect((await config(fx))["limits.rounds"]).toMatchObject({ userValue: 5, value: 5, source: "user" });
		putUser(fx, { notify: "echo", limits: { infra: 2 } });
		r = await cli(fx, ["config", "set", "--user", "limits.rounds", "6"]);
		expect(r.code).toBe(0);
		expect(read(userFile(fx))).toBe(`${JSON.stringify({ notify: "echo", limits: { infra: 2, rounds: 6 } }, null, 2)}\n`);
		r = await cli(fx, ["config", "unset", "--user", "notify"]);
		expect(r.code).toBe(0);
		expect(JSON.parse(read(userFile(fx)))).toEqual({ limits: { infra: 2, rounds: 6 } });
	});

	test("an invalid value is refused with the loop's own message, and leaves both files and main unchanged", async () => {
		const fx = await fixture();
		putUser(fx, { notify: "echo" });
		const before = { user: read(userFile(fx)), project: read(join(fx.repo, ".roundhouse/config.json")), main: await fakeGit(fx, "rev-parse", "main") };
		const cases = [
			[["--project", "limits.rounds", "-1"], "limits.rounds -1 must be a positive integer"],
			[["--user", "limits.rounds", "-1"], `${userFile(fx)}: limits.rounds -1 must be a positive integer`],
			[["--project", "budjet", "{\"issue\": 5}"], "budjet is not a setting"],
			[["--project", "budget.issue", "0"], "budget.issue 0 must be a positive number of USD or null"],
			...["check", "precheck", "shared", "lock", "publish", "autoMerge"].map((k) => [["--user", k, k === "shared" ? "[]" : k === "autoMerge" ? "true" : "\"x\""], `${userFile(fx)}: ${k} is project-only`]),
			[["--project", "publish", "\"pr\""], 'publish "pr" is no longer a value: use "merge-request"'],
			[["--project", "publishMethod", "\"merge\""], "publishMethod is no longer a setting"],
		];
		for (const [args, message] of cases) {
			const r = await cli(fx, ["config", "set", ...args]);
			expect([args, r.code]).toEqual([args, 1]);
			expect(r.err).toContain(message);
			expect(r.err).toContain("Nothing changed.");
		}
		expect((await cli(fx, ["config", "set", "--project", "limits.rounds", "five"])).code).toBe(2); // not JSON
		expect({ user: read(userFile(fx)), project: read(join(fx.repo, ".roundhouse/config.json")), main: await fakeGit(fx, "rev-parse", "main") }).toEqual(before);
	});

	test("a file holding both publish \"pr\" and publishMethod can't be repaired one key at a time: each change is refused with the whole hand edit, and the file and main stay as they were", async () => {
		const fx = await fixture({ publish: "pr", publishMethod: "merge" });
		const file = join(fx.repo, ".roundhouse/config.json"), before = { project: read(file), main: await fakeGit(fx, "rev-parse", "main") };
		// Fixing publish leaves publishMethod, and any other change leaves both: each candidate is refused with its hand edit.
		for (const [args, edit] of [[["--project", "publish", "\"merge-request\""], 'delete "publishMethod", in one edit'], [["--project", "autoMerge", "true"], 'delete "publishMethod" and change "publish": "pr" to "merge-request", in one edit']]) {
			const r = await cli(fx, ["config", "set", ...args]);
			expect([args, r.code]).toEqual([args, 1]);
			expect(r.err).toContain("publishMethod is no longer a setting");
			expect(r.err).toContain(`roundhouse config can't repair this file: it validates the whole file, so it refuses each change while a retired value remains. Edit .roundhouse/config.json by hand (${edit}), commit it to main, then start the loop again; or move it aside, run roundhouse init to write a new one and copy back the settings you keep. Nothing changed.`);
		}
		expect({ project: read(file), main: await fakeGit(fx, "rev-parse", "main") }).toEqual(before);
	});

	test("ask, intake, checks, holdWhenLocked, worktrees and clone: set, reported and unset in the user config; a project inheriting one shows it as Global", async () => {
		const fx = await fixture({ checks: { scope: "repo" } });
		for (const [key, value] of [["ask.timeoutSeconds", "120"], ["intake.defaultPriority", "1"], ["checks.concurrent", "3"], ["holdWhenLocked", "true"], ["worktrees", "\"../wt\""], ["clone", "false"]])
			expect([key, (await cli(fx, ["config", "set", "--user", key, value])).code]).toEqual([key, 0]);
		expect(JSON.parse(read(userFile(fx)))).toEqual({ ask: { timeoutSeconds: 120 }, intake: { defaultPriority: 1 }, checks: { concurrent: 3 }, holdWhenLocked: true, worktrees: "../wt", clone: false });
		const user = await config(fx, ["--user"]);
		for (const [key, value] of [["ask.timeoutSeconds", 120], ["intake.defaultPriority", 1], ["checks.concurrent", 3], ["checks.scope", "repo"], ["holdWhenLocked", true], ["worktrees", "../wt"], ["clone", false]])
			expect([key, user[key]?.user, user[key]?.value]).toEqual([key, true, value]);
		const keys = await config(fx);
		expect(keys["checks.concurrent"]).toMatchObject({ userValue: 3, value: 3, source: "user" }); // the project's checks.scope keeps it
		expect(keys["checks.scope"]).toMatchObject({ projectValue: "repo", source: "project" });
		expect(keys.worktrees).toMatchObject({ userValue: "../wt", value: "../wt", source: "user" });
		const v = JSON.parse((await cli(fx, ["config", "view", fx.repo])).out);
		const rows = Object.fromEntries(v.sections.flatMap((s) => s.rows.map((row) => [row.id, row])));
		expect(rows["holdWhenLocked@global"]).toMatchObject({ changed: true, control: { k: "switch", on: true } });
		expect(rows["checks.concurrent@global"]).toMatchObject({ changed: true, control: { k: "number", value: 3 } });
		expect(rows[`checks.concurrent@${fx.repo}`]).toMatchObject({ changed: false, defaultLabel: "Global: 3", control: { value: 3 } });
		expect(rows[`clone@${fx.repo}`]).toMatchObject({ changed: false, defaultLabel: "Global: false", control: { k: "switch", on: false } });
		expect(rows[`ask.timeoutSeconds@${fx.repo}`]).toMatchObject({ defaultLabel: "Global: 120", control: { value: 120 } });
		expect((await cli(fx, ["config", "unset", "--user", "checks.concurrent"])).code).toBe(0);
		expect(JSON.parse(read(userFile(fx))).checks).toBeUndefined();
	});

	test("board: set --user with JSON and --text (settings row), shown with the project's file winning key by key; each invalid value is refused naming its key", async () => {
		const fx = await fixture({ board: { doneDays: 7 } });
		const cols = [{ title: "Todo", statuses: ["triage", "ready"] }, { title: "Rest", statuses: ["building", "review"] }];
		expect((await cli(fx, ["config", "set", "--user", "board.columns", JSON.stringify(cols)])).code).toBe(0);
		expect((await cli(fx, ["config", "set", "--user", "board.doneDays", "9"])).code).toBe(0);
		expect((await cli(fx, ["config", "set", "--user", "--text", "board.columns", JSON.stringify(cols.slice(0, 1))])).code).toBe(0);
		expect(JSON.parse(read(userFile(fx))).board).toEqual({ columns: cols.slice(0, 1), doneDays: 9 });
		const keys = await config(fx);
		expect(keys["board.columns"]).toMatchObject({ userValue: cols.slice(0, 1), value: cols.slice(0, 1), source: "user" });
		expect(keys["board.doneDays"]).toMatchObject({ userValue: 9, projectValue: 7, value: 7, source: "project" });
		const v = JSON.parse((await cli(fx, ["config", "view", fx.repo])).out);
		const row = v.sections.flatMap((s) => s.rows).find((r) => r.id === `board.columns@${fx.repo}`);
		expect(row.control).toMatchObject({ k: "text", value: "", placeholder: JSON.stringify(cols.slice(0, 1)) });
		for (const [args, message] of [
			[["--user", "board.columns", "[]"], "board.columns must be a non-empty list"],
			[["--user", "board.columns", JSON.stringify([{ title: "A", statuses: ["nope"] }])], 'board.columns[0] has unknown status "nope"'],
			[["--user", "board.columns", JSON.stringify([{ title: "A", statuses: ["ready"] }, { title: "B", statuses: ["ready"] }])], "board.columns lists status ready more than once"],
			[["--user", "board.columns", JSON.stringify([{ statuses: ["ready"] }])], "board.columns[0] needs a title"],
			[["--user", "board.columns", JSON.stringify([{ title: "A", statuses: [] }])], "board.columns[0] (A) needs statuses"],
			[["--project", "board.doneDays", "31"], "board.doneDays 31 must be a whole number of days from 0 to 30"],
			[["--project", "board.doneDays", "1.5"], "board.doneDays 1.5 must be a whole number of days from 0 to 30"],
		]) {
			const r = await cli(fx, ["config", "set", ...args]);
			expect([args, r.code]).toEqual([args, 1]);
			expect(r.err).toContain(message);
		}
		expect((await cli(fx, ["config", "set", "--user", "--text", "board.columns", "not json"])).err).toContain("board.columns must be JSON");
	});

	test("under ROUNDHOUSE_MANAGED=1 every write refuses before reading anything; a read still works", async () => {
		const fx = await fixture();
		writeFileSync(join(fx.env.HOME, "unreadable"), "");
		const runs = [];
		const env = { ...fx.env, ROUNDHOUSE_MANAGED: "1", XDG_CONFIG_HOME: join(fx.env.HOME, "nowhere") };
		for (const args of [["set", "--user", "limits.rounds", "5"], ["set", "--project", "route", "null"], ["unset", "--user", "notify"], ["unset", "--project", "limits"]]) {
			const err = [];
			const code = await configMain({ argv: ["config", ...args], cwd: fx.repo, env, run: (cmd) => { runs.push(cmd); throw new Error("ran"); }, stdout: () => {}, stderr: (t) => err.push(t) });
			expect(code).toBe(1);
			expect(err.join("")).toContain("they refuse in a loop's session (ROUNDHOUSE_MANAGED=1). Nothing changed.");
		}
		expect(runs).toEqual([]);
		expect(existsSync(join(fx.env.HOME, "nowhere"))).toBe(false);
		expect(bashRefusal("roundhouse config set --project limits.rounds 9", { role: "generator" })).toContain("never runs `roundhouse config set`");
		expect(bashRefusal("cd x && roundhouse config unset --user notify", { role: "evaluator" })).toContain("never runs `roundhouse config set`");
		expect(bashRefusal("roundhouse config --json", { role: "generator" })).toBeNull();
	});

	test("view: the settings page's pages, rows and controls, from both files; a dir with no config is a disabled page", async () => {
		const fx = await fixture({ push: false, shared: [".env"], limits: { infra: 4 } });
		putUser(fx, { limits: { rounds: 5 } });
		const none = join(fx.env.HOME, "plain");
		mkdirSync(none);
		const r = await cli(fx, ["config", "view", "--names", JSON.stringify({ [fx.repo]: "Mine", [none]: " " }), fx.repo, none]);
		expect(r.code).toBe(0);
		const v = JSON.parse(r.out);
		expect(v.pages.map((p) => [p.id, p.group, p.changed, p.disabled])).toEqual([["global", undefined, 1, undefined], [fx.repo, "Projects", 4, undefined], [none, "Projects", undefined, expect.stringContaining("not in a git repository")]]);
		// --names titles a page; a blank one is the folder's
		expect(v.pages.map((p) => p.label)).toEqual(["Global", "Mine", "plain"]);
		const rows = Object.fromEntries(v.sections.flatMap((s) => s.rows.map((row) => [row.id, { ...row, page: s.page, section: s.title }])));
		// Global: only the user config's keys
		expect(["check", "precheck", "shared", "lock", "publish", "autoMerge"].filter((k) => rows[`${k}@global`])).toEqual([]);
		expect(rows["limits.rounds@global"]).toMatchObject({ page: "global", section: "Budget and limits", changed: true, defaultLabel: "Default: 3", control: { k: "number", value: 5, min: 1 } });
		// a project: every key, its effective value, changed where its file sets it, the inherited value as defaultLabel
		const at = (k) => rows[`${k}@${fx.repo}`];
		// every key but those a lone leaf can't write while there's no route (route.roles.*, route.subagents) and autoMerge,
		// which only a merge request reads (publish is merge here), and Turn on routing
		expect(v.sections.filter((s) => s.page === fx.repo).flatMap((s) => s.rows).map((r) => r.id.split("@")[0]).filter((id) => !/^task/.test(id)).sort()).toEqual([...SCHEMA.map((s) => s.key).filter((k) => !/^route\.(roles|subagents)/.test(k) && k !== "autoMerge"), "route-on"].sort());
		expect(at("push")).toMatchObject({ changed: true, defaultLabel: "Default: true", control: { k: "switch", on: false } });
		expect(at("limits.rounds")).toMatchObject({ changed: false, defaultLabel: "Global: 5", control: { k: "number", value: 5 } });
		expect(at("limits.infra")).toMatchObject({ changed: true, control: { value: 4 } });
		expect(at("publish").control).toEqual({ k: "choice", value: "merge", options: [{ value: "merge", label: "Merge to main" }, { value: "merge-request", label: "Merge request" }] });
		expect(at("autoMerge")).toBeUndefined(); // nothing reads it while publish is merge
		expect(at("integration")).toMatchObject({ section: "Publishing", changed: false, control: { k: "choice", value: "issue" } });
		expect(at("publish")).toMatchObject({ label: "Publish method", hint: expect.stringContaining("(publish)") });
		expect(at("limits.rounds")).toMatchObject({ label: "Review rounds", hint: "Evaluations in a row that may send an issue back. (limits.rounds)" });
		expect(at("route.tiers.light")).toMatchObject({ section: "Routing", draft: true, control: { k: "text", value: "" } });
		expect(at("route.judge")).toBeUndefined();
		expect(at("model.judgeType")).toMatchObject({ section: "Models", label: "Judge type", control: { k: "choice", value: "llm", options: [{ value: "llm", label: "LLM" }, { value: "systemone", label: "SystemOne" }] } });
		expect(at("route-on")).toMatchObject({ needs: ["route.tiers.light", "route.tiers.standard", "route.tiers.heavy"].map((k) => `${k}@${fx.repo}`), control: { k: "action", act: "route-on" } });
		expect(at("source.every")).toMatchObject({ section: "Source", changed: false, control: { k: "number", value: 300, min: 60 } });
		expect(rows["source.command@global"]).toBeUndefined();
		expect(at("shared")).toMatchObject({ section: "Worktrees", control: { k: "text", value: ".env", mono: true } });
		expect(at("notify")).toMatchObject({ section: "Notifications", changed: false, control: { k: "text", value: "", placeholder: "Not set" } });
		// an unset field with a default holds nothing: the default is its placeholder (a project's, the inherited value)
		expect(at("worktrees").control).toMatchObject({ k: "text", value: "", placeholder: ".worktrees" });
		expect(rows["checks.timeout@global"].control).toMatchObject({ k: "text", value: "", placeholder: "1200" });
		// models: the judge's @smol; a role's model, with no Default model set, omp's own default role
		expect([at("model.judge").control.placeholder, at("model.generator").control.placeholder, at("model.default").control.placeholder]).toEqual(["@smol", "@default", "@default"]);
		const withDefault = settingsView({ keys: SCHEMA.filter((s) => s.user).map((s) => ({ ...s, value: s.key === "model.default" ? "c/m" : s.default, userValue: s.key === "model.default" ? "c/m" : undefined })) }, []);
		expect(withDefault.sections.flatMap((s) => s.rows).find((r) => r.id === "model.evaluator@global").control).toMatchObject({ value: "", placeholder: "c/m" });
		expect(at("ask.timeoutSeconds").control).toMatchObject({ k: "number", step: 60 });
		expect(at("check")).toMatchObject({ section: "Checks", changed: true, control: { k: "text", value: "exit 0" } });
		// no loop runs: no restart notice
		expect([v.leads, at("restart")]).toEqual([{}, undefined]);
	});

	test("settingsView: a running loop's page leads with the notice and a Restart row; Global lists the running loops with Restart all", () => {
		const keys = (user) => SCHEMA.filter((s) => !user || s.user).map((s) => ({ ...s, value: s.default }));
		const v = settingsView({ keys: keys(true) }, [{ dir: "/r/a", name: "a", report: { running: true, keys: keys(false) } }, { dir: "/r/b", name: "b", report: { running: false, keys: keys(false) } }]);
		expect(v.leads).toEqual({ global: "Running loops read settings when they start. Running now: a.", "/r/a": "Running loops read settings when they start. This project's loop is running." });
		const first = (page) => v.sections.find((s) => s.page === page);
		expect(first("global").rows).toEqual([expect.objectContaining({ id: "restart-all@global", control: { k: "action", act: "restart-all", label: "Restart all" } })]);
		expect(first("/r/a").rows).toEqual([expect.objectContaining({ id: "restart@/r/a", control: { k: "action", act: "restart", label: "Restart" } })]);
		expect(first("/r/b").title).toBe("Models");
	});

	test("every schema key has a label: sentence case, a few words, never its keypath; an enum's optionLabels name only its values; each settings row shows it", () => {
		for (const s of SCHEMA) {
			expect({ key: s.key, label: typeof s.label }).toEqual({ key: s.key, label: "string" });
			expect({ key: s.key, sentenceCase: /^[A-Z][a-z-]*( [a-z-]+)*$/.test(s.label), few: s.label.split(" ").length <= 5, keypath: s.label === s.key }).toEqual({ key: s.key, sentenceCase: true, few: true, keypath: false });
			if (s.optionLabels) expect(Object.keys(s.optionLabels).every((v) => s.enum.includes(v))).toBe(true);
		}
		expect(new Set(SCHEMA.map((s) => s.label)).size).toBe(SCHEMA.length);
		// a page with a route and merge requests: every key its own row but the role models (a route launches on its tiers), beside Turn off routing
		const keys = SCHEMA.map((s) => ({ ...s, value: s.key === "route.tiers.light" ? "l" : s.key === "publish" ? "merge-request" : s.default }));
		const v = settingsView({ keys: keys.filter((s) => s.user) }, [{ dir: "/r/a", name: "a", report: { running: false, keys } }]);
		for (const s of v.sections) for (const row of s.rows) expect({ id: row.id, label: row.label }).not.toEqual({ id: row.id, label: row.id.split("@")[0] });
		const rows = v.sections.flatMap((s) => s.rows).filter((r) => r.id.endsWith("@/r/a") && r.control.k !== "action" && !/^task/.test(r.id));
		expect(rows.map((r) => r.label).sort()).toEqual(SCHEMA.filter((s) => !/^model\.(default|generator|evaluator)$/.test(s.key)).map((s) => s.label).sort());
		// unrouted, the role models are back
		const plain = settingsView({ keys: [] }, [{ dir: "/r/a", name: "a", report: { running: false, keys: SCHEMA.map((s) => ({ ...s, value: s.default })) } }]).sections.flatMap((s) => s.rows);
		expect(["default", "generator", "evaluator"].every((r) => plain.some((x) => x.id === `model.${r}@/r/a`))).toBe(true);
		expect(rows.find((r) => r.id === "route.roles.generator@/r/a").control.options.map((o) => [o.value, o.label])).toEqual([["auto", "Auto (the judge picks)"], ["light", "Light"], ["standard", "Standard"], ["heavy", "Heavy"]]);
		expect(rows.find((r) => r.id === "route.subagents@/r/a").control.options[0]).toEqual({ value: "", label: "Not set" });
		// unset anywhere, route.roles.* merge to null: the row shows the default the loop reads, auto
		expect(["generator", "evaluator"].map((r) => rows.find((x) => x.id === `route.roles.${r}@/r/a`).control.value)).toEqual(["auto", "auto"]);
		const off = (userRoute) => settingsView({ keys: [] }, [{ dir: "/r/a", name: "a", report: { running: false, keys: keys.map((k) => ({ ...k, userValue: userRoute && k.key === "route.tiers.light" ? "l" : undefined })) } }]).sections.flatMap((s) => s.rows).find((r) => r.id === "route-off@/r/a");
		// Turn off routing removes the project's route, or sets it null where the user's would apply again
		expect([off(false).run, off(true).run]).toEqual([["config", "unset", "--project", "route"], ["config", "set", "--project", "route", "null"]]);
	});

	test("settingsView: each row's write is the whole config argv: a leaf's set and unset, Turn on routing's route, a task's add, swap and remove", () => {
		const project = { check: "exit 0", tasks: { nightly: { at: "02:00", command: "make" } } };
		const keys = reportKeys({}, project, mergeConfig(project, {}, { projectFile: ".roundhouse/config.json", userFile: "config.json" }).config, false);
		const tasks = [{ name: "nightly", task: project.tasks.nightly, line: "never run" }];
		const v = settingsView({ keys: keys.filter((s) => s.user) }, [{ dir: "/r/a", name: "a", report: { running: false, keys, tasks } }]);
		const row = Object.fromEntries(v.sections.flatMap((s) => s.rows).map((r) => [r.id, r]));
		expect([row["push@/r/a"].set, row["push@/r/a"].unset]).toEqual([["config", "set", "--project", "--text", "push", { value: true }], ["config", "unset", "--project", "push"]]);
		expect([row["limits.rounds@global"].set, row["limits.rounds@global"].unset]).toEqual([["config", "set", "--user", "--text", "limits.rounds", { value: true }], ["config", "unset", "--user", "limits.rounds"]]);
		expect(row["tasks.nightly.command@/r/a"].set).toEqual(["config", "set", "--project", "--text", "tasks.nightly.command", { value: true }]);
		// a draft row writes nothing of its own: Turn on routing writes the three as one route
		expect([row["route.tiers.light@/r/a"].set, row["route.tiers.light@/r/a"].unset]).toEqual([undefined, undefined]);
		const on = row["route-on@/r/a"].run;
		expect(on.slice(0, 4)).toEqual(["config", "set", "--project", "route"]);
		const drafts = { "route.tiers.light@/r/a": 'l/"m"', "route.tiers.standard@/r/a": "s/m", "route.tiers.heavy@/r/a": "h/m" };
		const route = on[4].map((p) => (typeof p === "string" ? p : JSON.stringify(drafts[p.draft]))).join("");
		expect(route).toBe('{"tiers":{"light":"l/\\"m\\"","standard":"s/m","heavy":"h/m"}}');
		expect(JSON.parse(route)).toEqual({ tiers: { light: 'l/"m"', standard: "s/m", heavy: "h/m" } });
		expect(row["task-add@/r/a"].run).toEqual(["config", "set", "--project", "--new", ["tasks.", { draft: "task-name@/r/a" }], '{"at":"09:00"}']);
		expect(row["task-add@/r/a"].then).toEqual({ id: ["tasks.", { draft: "task-name@/r/a" }, ".command@/r/a"], set: ["config", "set", "--project", "--text", ["tasks.", { draft: "task-name@/r/a" }, ".command"], { value: true }] });
		expect(row["tasks.nightly.action@/r/a"].swaps).toEqual({ issue: ["config", "set", "--project", "tasks.nightly", '{"at":"02:00","issue":{"title":"Task nightly"}}'] });
		expect(row["tasks.nightly.trigger@/r/a"].swaps).toEqual({ every: ["config", "set", "--project", "tasks.nightly", '{"command":"make","every":3600}'] });
		expect(row["task-remove.nightly@/r/a"].run).toEqual(["config", "unset", "--project", "tasks.nightly"]);
	});

	test("set --text reads a settings field's text by the key's schema; a blank check is refused with the loop's message", async () => {
		const fx = await fixture();
		const cases = [["shared", " .env , .envrc,", [".env", ".envrc"]], ["limits.rounds", "6", 6], ["budget.run", " ", null], ["push", "false", false], ["notify", "say hi", "say hi"], ["route.subagents", "", null], ["publish", "merge-request", "merge-request"], ["autoMerge", "true", true], ["mcpServers", " allowed, other ", ["allowed", "other"]], ["mcpServers", " ", null]];
		for (const [key, text, value] of cases) expect([key, fromText(key, text)]).toEqual([key, value]);
		expect(() => fromText("limits.rounds", "five")).toThrow("limits.rounds must be a number");
		let r = await cli(fx, ["config", "set", "--user", "--text", "limits.rounds", "6"]);
		expect(r.code).toBe(0);
		expect(JSON.parse(read(userFile(fx)))).toEqual({ limits: { rounds: 6 } });
		const before = await fakeGit(fx, "rev-parse", "main");
		r = await cli(fx, ["config", "set", "--project", "--text", "check", ""]);
		expect(r.code).toBe(1);
		expect(r.err).toContain("check must be a command");
		expect(await fakeGit(fx, "rev-parse", "main")).toBe(before);
		expect((await cli(fx, ["config", "unset", "--project", "--text", "check"])).code).toBe(2);
		// mcpServers: an empty list, which omp would read as every server, is refused; it is project-only
		r = await cli(fx, ["config", "set", "--project", "mcpServers", "[]"]);
		expect(r.code).toBe(1);
		expect(r.err).toContain("mcpServers must name at least one MCP server: omp reads an empty list as every server");
		expect(await fakeGit(fx, "rev-parse", "main")).toBe(before);
		r = await cli(fx, ["config", "set", "--user", "mcpServers", '["allowed"]']);
		expect(r.code).toBe(1);
		expect(r.err).toContain("mcpServers is project-only");
	});

	test("route: a leaf that leaves no complete route is refused with the one-step write; the whole route in one step is taken, then leaves edit it", async () => {
		const fx = await fixture({}, { realGit: true });
		const before = read(join(fx.repo, ".roundhouse/config.json"));
		for (const [scope, key, value] of [["--project", "route.tiers.light", "x"], ["--project", "route.tiers.light", '"x"'], ["--user", "route.tiers.light", '"x"']]) {
			const r = await cli(fx, ["config", "set", scope, key, value]);
			expect([key, r.code]).toEqual([key, 1]);
			expect(r.err).toContain(`set route in one step: roundhouse config set ${scope} route '{"tiers":{"light":"<selector>","standard":"<selector>","heavy":"<selector>"}}'. Nothing changed.`);
		}
		expect(read(join(fx.repo, ".roundhouse/config.json"))).toBe(before);
		for (const key of ["route.judge"]) {
			const r = await cli(fx, ["config", "set", "--project", key, '"x"']);
			expect([r.code, r.err]).toEqual([1, expect.stringContaining('route.judge moved to model.judge with model.judgeType "systemone"')]);
		}
		let r = await cli(fx, ["config", "set", "--user", "route", '{"tiers":{"light":"b","standard":"c","heavy":"d"},"roles":"light"}']);
		expect(r.code).toBe(0);
		r = await cli(fx, ["config", "set", "--user", "route.subagents", '"light"']);
		expect(r.code).toBe(0);
		expect(JSON.parse(read(userFile(fx))).route).toEqual({ tiers: { light: "b", standard: "c", heavy: "d" }, roles: "light", subagents: "light" });
		// the settings page's Not set for the subagent tier: an unset, and the file loses the key
		r = await cli(fx, ["config", "unset", "--user", "route.subagents"]);
		expect(r.code).toBe(0);
		expect(JSON.parse(read(userFile(fx))).route).toEqual({ tiers: { light: "b", standard: "c", heavy: "d" }, roles: "light" });
		r = await cli(fx, ["config", "unset", "--user", "route.tiers.heavy"]);
		expect(r.code).toBe(1);
		expect(r.err).toContain("set route in one step");
		r = await cli(fx, ["config", "set", "--project", "route", '{"tiers":{"light":"b","standard":"c","heavy":"d"},"roles":"light"}']);
		expect(r.code).toBe(0);
		expect(JSON.parse(read(join(fx.repo, ".roundhouse/config.json"))).route).toEqual({ tiers: { light: "b", standard: "c", heavy: "d" }, roles: "light" });
	});

	test("shared: an entry absolute on either platform or with a .. segment under either separator is refused, on Windows too", async () => {
		const fx = await fixture({}, { realGit: true });
		const before = read(join(fx.repo, ".roundhouse/config.json"));
		for (const [entry, why] of [["..\\x", 'shared entry "..\\\\x" must not contain a .. segment'], ["a\\..\\..\\x", "must not contain a .. segment"], ["C:\\x", "shared must be a list of relative paths"], ["C:/x", "shared must be a list of relative paths"], ["\\x", "shared must be a list of relative paths"], ["/x", "shared must be a list of relative paths"]]) {
			const r = await cli(fx, ["config", "set", "--project", "shared", JSON.stringify([entry])], undefined, undefined, "win32");
			expect([entry, r.code, r.err]).toEqual([entry, 1, expect.stringContaining(why)]);
		}
		expect(read(join(fx.repo, ".roundhouse/config.json"))).toBe(before);
		const ok = await cli(fx, ["config", "set", "--project", "shared", JSON.stringify([".env", "a\\b..c"])], undefined, undefined, "win32");
		expect([ok.code, ok.err]).toEqual([0, ""]);
	});

	test("source.command and source.every are settings: project-only, every 60 or more; config --json and view list them", async () => {
		const fx = await fixture({}, { realGit: true });
		let r = await cli(fx, ["config", "set", "--user", "--text", "source.command", "x"]);
		expect(r.code).toBe(1);
		expect(r.err).toContain("source is project-only");
		expect((await config(fx, ["--user"]))["source.command"]).toBeUndefined();
		const keys = await config(fx);
		expect(keys["source.command"]).toMatchObject({ type: "string", user: false, value: null, source: "default" });
		expect(keys["source.every"]).toMatchObject({ type: "integer", min: 60, default: 300, user: false });
		r = await cli(fx, ["config", "set", "--project", "--text", "source.command", "cat tickets.json"]);
		expect([r.code, r.err]).toEqual([0, ""]);
		r = await cli(fx, ["config", "set", "--project", "source.every", "30"]);
		expect(r.code).toBe(1);
		expect(r.err).toContain("source.every 30 must be a whole number of seconds, 60 or more");
		const v = JSON.parse((await cli(fx, ["config", "view", "--json"])).out);
		const rows = Object.fromEntries(v.sections.flatMap((s) => s.rows.map((row) => [row.id, { ...row, section: s.title }])));
		expect(rows[`source.command@${fx.repo}`]).toMatchObject({ section: "Source", changed: true, control: { k: "text", value: "cat tickets.json" } });
		expect((await config(fx))["source.every"]).toMatchObject({ value: 300 });
	});
});

describe("roundhouse config --project: one commit on main", () => {
	const project = (fx) => JSON.parse(readFileSync(join(fx.repo, ".roundhouse/config.json"), "utf8"));
	const git = (fx, ...a) => gitIn(fx, ...a);

	test("set leaves main's checkout clean and main one commit ahead touching only .roundhouse/config.json; local changes to it are refused", async () => {
		const fx = await fixture({}, { realGit: true });
		const before = await git(fx, "rev-parse", "main");
		const r = await cli(fx, ["config", "set", "--project", "budget.issue", "25"]);
		expect(r.code).toBe(0);
		const after = await git(fx, "rev-parse", "main");
		expect(r.out).toContain(`committed to main as ${after.slice(0, 12)}`);
		expect(await git(fx, "rev-parse", `${after}^`)).toBe(before);
		expect(await git(fx, "diff", "--name-only", before, after)).toBe(".roundhouse/config.json");
		expect(await git(fx, "log", "-1", "--format=%s", after)).toBe("roundhouse config: set budget.issue");
		expect(await git(fx, "status", "--porcelain")).toBe("");
		expect(project(fx)).toEqual({ check: "exit 0", budget: { issue: 25 } });

		writeFileSync(join(fx.repo, ".roundhouse/config.json"), JSON.stringify({ check: "exit 0", budget: { issue: 25 }, push: false }));
		const dirty = read(join(fx.repo, ".roundhouse/config.json"));
		const refused = await cli(fx, ["config", "set", "--project", "limits.rounds", "4"]);
		expect(refused.code).toBe(1);
		expect(refused.err).toContain("has local changes: commit or discard them first");
		expect(await git(fx, "rev-parse", "main")).toBe(after);
		expect(read(join(fx.repo, ".roundhouse/config.json"))).toBe(dirty);
	});

	test("--checkout binds config and task run to the checkout's identity: another project at this path is refused, nothing read or changed; its own goes on", async () => {
		const fx = await fixture({ tasks: { tidy: { every: 3600, command: "exit 0" } } }, { realGit: true });
		const own = JSON.parse(readFileSync(join(fx.repo, ".roundhouse/state.json"), "utf8")).id, other = "33333333-3333-4333-8333-333333333333";
		const before = await git(fx, "rev-parse", "main");
		const swapped = ` is project ${own} now, not ${other}: its checkout moved or was replaced.`;
		for (const args of [["config", "set", "--checkout", other, "--project", "limits.rounds", "3"], ["config", "unset", "--checkout", other, "--project", "tasks.tidy"], ["config", "view", "--checkout", other, "--json"]]) {
			const r = await cli(fx, args);
			expect([r.code, r.err]).toEqual([1, expect.stringContaining(`${swapped} Point ${other} at where its checkout is now (roundhouse projects set <project> --path <dir>), then try again. Nothing changed.`)]);
		}
		const ran = await cli(fx, ["task", "run", "tidy", "--checkout", other]);
		expect([ran.code, ran.err]).toEqual([1, expect.stringContaining(`${swapped}`)]);
		expect(ran.err).toContain("Nothing ran.");
		for (const args of [["config", "set", "--checkout", "nope", "--project", "limits.rounds", "3"], ["task", "run", "tidy", "--checkout", "nope"]]) expect((await cli(fx, args)).code).toBe(2);
		expect(await git(fx, "rev-parse", "main")).toBe(before);
		expect((await cli(fx, ["config", "set", "--checkout", own, "--project", "limits.rounds", "3"])).code).toBe(0);
		expect(project(fx).limits).toEqual({ rounds: 3 });
	});

	test("unset falls back to the user value; set route null turns the user's routing off for the project", async () => {
		const fx = await fixture({ limits: { rounds: 7 } }, { realGit: true });
		putUser(fx, { limits: { rounds: 4 }, route: { tiers: { light: "a", standard: "b", heavy: "c" }, roles: "light" } });
		expect((await config(fx))["limits.rounds"]).toMatchObject({ value: 7, source: "project" });
		expect((await config(fx))["route.tiers.light"]).toMatchObject({ value: "a", source: "user" });
		let r = await cli(fx, ["config", "unset", "--project", "limits.rounds"]);
		expect(r.code).toBe(0);
		expect(project(fx)).toEqual({ check: "exit 0" });
		expect((await config(fx))["limits.rounds"]).toMatchObject({ value: 4, source: "user" });
		r = await cli(fx, ["config", "set", "--project", "route", "null"]);
		expect(r.code).toBe(0);
		expect(project(fx)).toEqual({ check: "exit 0", route: null });
		const keys = await config(fx);
		expect(keys["route.tiers.light"]).toMatchObject({ userValue: "a", projectValue: null, value: null, source: "project" });
		const { config: st } = await status(fx);
		expect(st.effective.route).toBeNull();
		expect(st.sources.route).toBe("project");
		expect(await git(fx, "status", "--porcelain")).toBe("");
	});

	test("tasks: each task's leaves are rows; a new task is a draft until it has a trigger and an action, then one commit; unset removes it; an invalid task is refused", async () => {
		const tasks = { nightly: { at: "02:00", command: "make nightly", worktree: true }, triage: { every: 3600, issue: { title: "Triage", labels: ["chore"] } } };
		const fx = await fixture({ tasks }, { realGit: true });
		let keys = await config(fx);
		const leaves = ["every", "at", "if", "command", "worktree", "timeout", "issue.title", "issue.body", "issue.priority", "issue.labels"];
		for (const n of ["nightly", "triage"]) for (const l of leaves) expect(keys[`tasks.${n}.${l}`]).toMatchObject({ task: n, user: false });
		expect(keys["tasks.nightly.at"]).toMatchObject({ type: "string", projectValue: "02:00", value: "02:00", source: "project" });
		expect(keys["tasks.nightly.worktree"]).toMatchObject({ type: "boolean", projectValue: true, value: true });
		expect(keys["tasks.nightly.timeout"]).toMatchObject({ value: 600, source: "default" });
		expect(keys["tasks.triage.every"]).toMatchObject({ type: "integer", min: 60, value: 3600 });
		expect(keys["tasks.triage.issue.title"]).toMatchObject({ value: "Triage", source: "project" });
		expect(keys["tasks.triage.issue.labels"]).toMatchObject({ type: "string[]", value: ["chore"] });
		expect(keys["tasks.triage.command"].projectValue).toBeUndefined();

		const before = await git(fx, "rev-parse", "main");
		let r = await cli(fx, ["config", "set", "tasks.new.at", "09:00"]);
		expect([r.code, r.out]).toEqual([0, expect.stringContaining("kept as a draft")]);
		expect(r.out).toContain("tasks.new needs exactly one action: command or issue");
		expect(await git(fx, "rev-parse", "main")).toBe(before);
		keys = await config(fx);
		expect(keys["tasks.new.at"]).toMatchObject({ draft: true, projectValue: "09:00" });
		r = await cli(fx, ["config", "set", "tasks.new.command", "true"]);
		expect(r.code).toBe(0);
		expect(project(fx).tasks.new).toEqual({ at: "09:00", command: "true" });
		expect((await config(fx))["tasks.new.at"].draft).toBeUndefined();
		expect((await status(fx)).config.effective.tasks.new).toEqual({ at: "09:00", command: "true", timeout: 600 });

		// a taken name, two triggers, two actions, a bad name: refused, main and the drafts unchanged
		const now = await git(fx, "rev-parse", "main");
		for (const [args, why] of [
			[["set", "--project", "--new", "tasks.new", '{"at":"10:00"}'], "a task named new exists already"],
			[["set", "tasks.new.every", "120"], "tasks.new needs exactly one trigger, every or at"],
			[["set", "tasks.new.issue", '{"title":"x"}'], "tasks.new has both command and issue"],
			[["set", "tasks.other", '{"at":"09:00","every":60}'], "tasks.other needs exactly one trigger, every or at"],
			[["set", "tasks.Bad.at", "09:00"], "a task's name must be lowercase letters, digits and -"],
			[["set", "tasks.other.at", "25:00"], 'tasks.other.at "25:00" must be "HH:MM"'],
		]) {
			r = await cli(fx, ["config", ...args]);
			expect([args, r.code, r.err]).toEqual([args, 1, expect.stringContaining(why)]);
		}
		expect(await git(fx, "rev-parse", "main")).toBe(now);
		expect((await config(fx))["tasks.other.at"]).toBeUndefined();

		r = await cli(fx, ["config", "unset", "tasks.new"]);
		expect(r.code).toBe(0);
		expect(Object.keys(project(fx).tasks)).toEqual(["nightly", "triage"]);
		// a draft goes with unset too
		await cli(fx, ["config", "set", "tasks.half.every", "300"]);
		expect((await config(fx))["tasks.half.every"]).toMatchObject({ draft: true, projectValue: 300 });
		expect((await cli(fx, ["config", "unset", "tasks.half"])).out).toContain("the draft task half is removed");
		expect((await config(fx))["tasks.half.every"]).toBeUndefined();
		expect(await git(fx, "status", "--porcelain")).toBe("");
	});

	test("--rev binds a write to what was reviewed: a value, route or task another write changed since is refused naming it now, nothing written; an unrelated change doesn't; the fresh rev writes", async () => {
		const fx = await fixture({ tasks: { tidy: { every: 3600, command: "exit 0" } } }, { realGit: true });
		const rev = async (key, args = []) => (await config(fx, args))[key].rev;
		const write = (...a) => cli(fx, ["config", ...a]);
		const refused = (r, why) => expect([r.code, r.err]).toEqual([1, expect.stringContaining(why)]);

		// user: a value set elsewhere since; an unrelated key changed since is no conflict
		const rounds = await rev("limits.rounds", ["--user"]);
		expect((await write("set", "--user", "notify", "echo")).code).toBe(0);
		expect((await write("set", "--user", "--rev", rounds, "limits.rounds", "6")).code).toBe(0);
		const six = await rev("limits.rounds", ["--user"]);
		expect(six).not.toBe(rounds);
		expect((await write("set", "--user", "limits.rounds", "5")).code).toBe(0); // client B
		refused(await write("set", "--user", "--rev", six, "limits.rounds", "8"), "limits.rounds changed since it was shown: it is 5 now. Nothing changed");
		refused(await write("unset", "--user", "--rev", six, "limits.rounds"), "it is 5 now");
		expect(JSON.parse(read(userFile(fx))).limits).toEqual({ rounds: 5 });
		expect((await write("unset", "--user", "--rev", await rev("limits.rounds", ["--user"]), "limits.rounds")).code).toBe(0); // reviewed again: Reset goes

		// project: a leaf, Reset, the route and a task replaced under its name; main stays where B left it
		const was = { rounds: await rev("limits.rounds"), route: await rev("route.tiers.light"), tidy: (await config(fx))["tasks.tidy.command"].rev };
		expect(was.route).toBe(await rev("route.roles.generator")); // every route leaf is bound to the route
		expect((await write("set", "--project", "limits.rounds", "3")).code).toBe(0);
		expect((await write("set", "--project", "route", '{"tiers":{"light":"a","standard":"b","heavy":"c"},"roles":"standard"}')).code).toBe(0);
		expect((await write("unset", "--project", "tasks.tidy")).code).toBe(0);
		expect((await write("set", "--project", "tasks.tidy", '{"every":7200,"command":"exit 0"}')).code).toBe(0);
		const main = await git(fx, "rev-parse", "main");
		refused(await write("set", "--project", "--rev", was.rounds, "--text", "limits.rounds", "9"), "limits.rounds changed since it was shown: it is 3 now");
		refused(await write("unset", "--project", "--rev", was.rounds, "limits.rounds"), "it is 3 now");
		refused(await write("set", "--project", "--rev", was.route, "route.tiers.light", "x"), 'The route changed since it was shown: it is {"tiers":{"light":"a","standard":"b","heavy":"c"},"roles":"standard"} now');
		refused(await write("unset", "--project", "--rev", was.tidy, "tasks.tidy"), 'Task tidy changed since it was shown: it is {"every":7200,"command":"exit 0"} now');
		refused(await write("set", "--project", "--rev", was.tidy, "tasks.tidy.command", "make"), "Task tidy changed since it was shown");
		expect([await git(fx, "rev-parse", "main"), project(fx).tasks.tidy, project(fx).limits]).toEqual([main, { every: 7200, command: "exit 0" }, { rounds: 3 }]);
		// a removed task: the write that would bring it back is refused too
		const tidy = (await config(fx))["tasks.tidy.command"].rev;
		expect((await write("unset", "--project", "tasks.tidy")).code).toBe(0);
		refused(await write("set", "--project", "--rev", tidy, "tasks.tidy.command", "make"), "Task tidy changed since it was shown: it isn't set now");
		expect(project(fx).tasks).toBeUndefined();

		// reviewed again, each goes
		expect((await write("set", "--project", "--rev", await rev("limits.rounds"), "limits.rounds", "9")).code).toBe(0);
		expect((await write("unset", "--project", "--rev", await rev("route.tiers.light"), "route")).code).toBe(0);
		expect((await write("set", "--project", "--new", "tasks.tidy", '{"at":"09:00","command":"x"}')).code).toBe(0);
		const t = await rev("tasks.tidy.at");
		expect(JSON.parse((await cli(fx, ["config", "--json"])).out).tasks[0].rev).toBe(t);
		expect((await write("unset", "--project", "--rev", t, "tasks.tidy")).code).toBe(0);
		expect(project(fx)).toEqual({ check: "exit 0", limits: { rounds: 9 } });
		// a rev that isn't one, or on a read: usage
		for (const a of [["set", "--project", "--rev", "nope", "limits.rounds", "3"], ["set", "--project", "limits.rounds", "3", "--rev"], ["view", "--json", "--rev", t]]) expect((await write(...a)).code).toBe(2);
	});

	// A config write whose run, at the first command at(cmd) matches, first awaits then(): another write or commit lands
	// right there, between what this write read and what it writes.
	const racing = (fx, args, at, then) => {
		const out = [], err = [];
		let fired = false;
		const run = async (cmd, opts) => { if (at && !fired && at(cmd)) { fired = true; await then(); } return fx.loopRun(cmd, opts); };
		return configMain({ argv: ["config", ...args], cwd: fx.repo, env: fx.env, run, alive: fx.alive, flock: memLock(fx), sleep: () => new Promise(setImmediate), stdout: (t) => out.push(t), stderr: (t) => err.push(t) })
			.then((code) => ({ code, out: out.join("\n"), err: err.join("\n") }));
	};
	const staging = (cmd) => cmd[1] === "hash-object";

	test("a project write refuses when main moved after its config was read, keeping that commit; run again it keeps both", async () => {
		const fx = await fixture({}, { realGit: true });
		const between = async () => {
			writeFileSync(join(fx.repo, ".roundhouse/config.json"), `${JSON.stringify({ check: "exit 0", budget: { issue: 25 } }, null, 2)}\n`);
			await git(fx, "commit", "-qam", "elsewhere");
		};
		const r = await racing(fx, ["set", "--project", "limits.rounds", "4"], staging, between);
		expect([r.code, r.err]).toEqual([1, expect.stringContaining("Main is untouched, keeping what moved it")]);
		expect(await git(fx, "log", "-1", "--format=%s", "main")).toBe("elsewhere");
		expect(project(fx)).toEqual({ check: "exit 0", budget: { issue: 25 } });
		expect((await cli(fx, ["config", "set", "--project", "limits.rounds", "4"])).code).toBe(0);
		expect(project(fx)).toEqual({ check: "exit 0", budget: { issue: 25 }, limits: { rounds: 4 } });
	});

	test("overlapping writes apply one after the other: a different key keeps both, the same key reviewed before is refused", async () => {
		const fx = await fixture({}, { realGit: true });
		const rev = async (args = []) => (await config(fx, args))["limits.rounds"].rev;
		// project: B and C start while A is between its read and its commit
		const was = await rev();
		let b, c;
		const a = await racing(fx, ["set", "--project", "limits.rounds", "3"], staging, () => {
			b = racing(fx, ["set", "--project", "budget.issue", "25"]);
			c = racing(fx, ["set", "--project", "--rev", was, "limits.rounds", "9"]);
		});
		expect(a.code).toBe(0);
		expect((await b).code).toBe(0);
		expect(await c).toEqual({ code: 1, out: "", err: expect.stringContaining("limits.rounds changed since it was shown: it is 3 now") });
		expect(project(fx)).toEqual({ check: "exit 0", limits: { rounds: 3 }, budget: { issue: 25 } });
		expect(await git(fx, "log", "-3", "--format=%s", "main")).toBe("roundhouse config: set budget.issue\nroundhouse config: set limits.rounds\ninit");

		// user: B and C start after A read the user config, before it writes it
		const userWas = await rev(["--user"]);
		const u = await racing(fx, ["set", "--user", "limits.rounds", "6"], () => true, () => {
			b = racing(fx, ["set", "--user", "notify", "echo"]);
			c = racing(fx, ["unset", "--user", "--rev", userWas, "limits.rounds"]);
		});
		expect(u.code).toBe(0);
		expect((await b).code).toBe(0);
		expect(await c).toEqual({ code: 1, out: "", err: expect.stringContaining("limits.rounds changed since it was shown: it is 6 now") });
		expect(JSON.parse(read(userFile(fx)))).toEqual({ limits: { rounds: 6 }, notify: "echo" });
	});

	test("a draft's promotion and writes overlapping it: another draft is kept, a leaf of the promoted task lands in main, no draft comes back", async () => {
		const fx = await fixture({}, { realGit: true });
		expect((await cli(fx, ["config", "set", "tasks.half.every", "300"])).out).toContain("kept as a draft");
		let b, c;
		const a = await racing(fx, ["set", "tasks.half.command", "exit 0"], staging, () => {
			b = racing(fx, ["set", "tasks.other.every", "60"]);
			c = racing(fx, ["set", "tasks.half.timeout", "30"]);
		});
		expect(a.out).toContain("committed to main");
		expect((await b).out).toContain("kept as a draft");
		expect((await c).out).toContain("committed to main");
		expect(project(fx).tasks).toEqual({ half: { every: 300, command: "exit 0", timeout: 30 } });
		const keys = await config(fx);
		expect([keys["tasks.half.every"].draft, keys["tasks.other.every"]]).toEqual([undefined, expect.objectContaining({ draft: true, projectValue: 60 })]);
	});

	test("with no lock tool on PATH a user edit, a project write and a task draft are refused naming the tools, nothing changed; a read still works", async () => {
		const fx = await fixture({}, { realGit: true });
		putUser(fx, { limits: { rounds: 4 } });
		const run = (args) => {
			const out = [], err = [];
			return configMain({ argv: ["config", ...args], cwd: fx.repo, env: fx.env, run: fx.loopRun, alive: fx.alive, flock: (f) => fileLock(f, () => null), stdout: (t) => out.push(t), stderr: (t) => err.push(t) })
				.then((code) => ({ code, out: out.join("\n"), err: err.join("\n") }));
		};
		const before = async () => [read(userFile(fx)), read(join(fx.repo, ".roundhouse/config.json")), await git(fx, "rev-parse", "main"), read(join(fx.env.HOME, ".config/roundhouse/config.lock"))];
		const was = await before();
		for (const args of [["set", "--user", "limits.rounds", "9"], ["unset", "--user", "limits.rounds"], ["set", "--project", "limits.rounds", "3"], ["set", "tasks.half.every", "300"]]) {
			const r = await run(args);
			expect([args.join(" "), r.code, r.out, r.err]).toEqual([args.join(" "), 1, "", expect.stringMatching(/neither lockf nor flock is on PATH.*Install flock.*Nothing changed\./s)]);
		}
		expect(await before()).toEqual(was);
		const view = await run(["--json"]);
		expect([view.code, JSON.parse(view.out).keys.find((k) => k.key === "limits.rounds").value]).toEqual([0, 4]);
	});
});
