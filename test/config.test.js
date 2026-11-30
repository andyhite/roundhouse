// roundhouse config: what it reports and what it refuses run in-process on the loop harness (test/loop-harness.js) with
// its fake git; the commits to main run on a realGit fixture, since git's own commit and fast-forward are the point.
import { afterAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { main as configMain, leaf } from "../src/config.js";
import { bashRefusal } from "../src/core.js";
import { cli, fixture, gitIn as fakeGit, status } from "./loop-harness.js";
import { cleanup, concurrent as test } from "./loop-fixture.js";
import { gitIn } from "./git.js";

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
		expect(keys["checks.concurrent"]).toMatchObject({ user: false, projectValue: 2, value: 2, source: "project" });
		expect(keys["checks.timeout"]).toMatchObject({ value: 1200, source: "default" });
		expect(keys.publish).toMatchObject({ type: "enum", enum: ["local", "pr"], default: "local", source: "default" });
		expect(keys.check).toMatchObject({ projectValue: "exit 0", source: "project" });
		expect(typeof keys.check.doc).toBe("string");
		// --user: the user file's keys alone
		const user = await config(fx, ["--user"]);
		expect(user.check).toBeUndefined();
		expect(user["limits.rounds"]).toMatchObject({ value: 4, source: "user" });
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
		const before = { user: read(userFile(fx)), project: read(join(fx.repo, ".roundhouse.json")), main: await fakeGit(fx, "rev-parse", "main") };
		const cases = [
			[["--project", "limits.rounds", "-1"], "limits must be an object with only noProgress, rounds and infra, each a positive integer"],
			[["--user", "limits.rounds", "-1"], `${userFile(fx)}: limits must be an object with only noProgress, rounds and infra, each a positive integer`],
			[["--project", "budjet", "{\"issue\": 5}"], "budjet is not a setting"],
			[["--user", "check", "\"make\""], `${userFile(fx)}: check is project-only`],
			[["--project", "publishMethod", "\"squash\""], 'publishMethod must be "merge", got "squash"'],
		];
		for (const [args, message] of cases) {
			const r = await cli(fx, ["config", "set", ...args]);
			expect([args, r.code]).toEqual([args, 1]);
			expect(r.err).toContain(message);
			expect(r.err).toContain("Nothing changed.");
		}
		expect((await cli(fx, ["config", "set", "--project", "limits.rounds", "five"])).code).toBe(2); // not JSON
		expect({ user: read(userFile(fx)), project: read(join(fx.repo, ".roundhouse.json")), main: await fakeGit(fx, "rev-parse", "main") }).toEqual(before);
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
});

describe("roundhouse config --project: one commit on main", () => {
	const project = (fx) => JSON.parse(readFileSync(join(fx.repo, ".roundhouse.json"), "utf8"));
	const git = (fx, ...a) => gitIn(fx, ...a);

	test("set leaves main's checkout clean and main one commit ahead touching only .roundhouse.json; local changes to it are refused", async () => {
		const fx = await fixture({}, { realGit: true });
		const before = await git(fx, "rev-parse", "main");
		const r = await cli(fx, ["config", "set", "--project", "budget.issue", "25"]);
		expect(r.code).toBe(0);
		const after = await git(fx, "rev-parse", "main");
		expect(r.out).toContain(`committed to main as ${after.slice(0, 12)}`);
		expect(await git(fx, "rev-parse", `${after}^`)).toBe(before);
		expect(await git(fx, "diff", "--name-only", before, after)).toBe(".roundhouse.json");
		expect(await git(fx, "log", "-1", "--format=%s", after)).toBe("roundhouse config: set budget.issue");
		expect(await git(fx, "status", "--porcelain")).toBe("");
		expect(project(fx)).toEqual({ check: "exit 0", budget: { issue: 25 } });

		writeFileSync(join(fx.repo, ".roundhouse.json"), JSON.stringify({ check: "exit 0", budget: { issue: 25 }, push: false }));
		const dirty = read(join(fx.repo, ".roundhouse.json"));
		const refused = await cli(fx, ["config", "set", "--project", "limits.rounds", "4"]);
		expect(refused.code).toBe(1);
		expect(refused.err).toContain("has local changes: commit or discard them first");
		expect(await git(fx, "rev-parse", "main")).toBe(after);
		expect(read(join(fx.repo, ".roundhouse.json"))).toBe(dirty);
	});

	test("unset falls back to the user value; set route null turns the user's routing off for the project", async () => {
		const fx = await fixture({ limits: { rounds: 7 } }, { realGit: true });
		putUser(fx, { limits: { rounds: 4 }, route: { judge: "j", tiers: { light: "a", standard: "b", heavy: "c" } } });
		expect((await config(fx))["limits.rounds"]).toMatchObject({ value: 7, source: "project" });
		expect((await config(fx))["route.judge"]).toMatchObject({ value: "j", source: "user" });
		let r = await cli(fx, ["config", "unset", "--project", "limits.rounds"]);
		expect(r.code).toBe(0);
		expect(project(fx)).toEqual({ check: "exit 0" });
		expect((await config(fx))["limits.rounds"]).toMatchObject({ value: 4, source: "user" });
		r = await cli(fx, ["config", "set", "--project", "route", "null"]);
		expect(r.code).toBe(0);
		expect(project(fx)).toEqual({ check: "exit 0", route: null });
		const keys = await config(fx);
		expect(keys["route.judge"]).toMatchObject({ userValue: "j", projectValue: null, value: null, source: "project" });
		const { config: st } = await status(fx);
		expect(st.effective.route).toBeNull();
		expect(st.sources.route).toBe("project");
		expect(await git(fx, "status", "--porcelain")).toBe("");
	});
});
