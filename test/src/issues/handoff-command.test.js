// roundhouse handoff --json: strict input, and a run's ownership checks before the shared recordHandoff runs (src/issues/handoff-command.ts).
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../../../src/issues/handoff-command.ts";
import { parseHandoffInput } from "../../../src/issues/record-handoff.ts";
import { identify } from "../../support/identity.js";
import { planKata } from "../../support/fake-plan-kata.js";
import { recordFinding } from "../../../src/issues/findings.ts";

const RUN = "0a1b2c3d-0000-4000-8000-000000000001";
const good = { commit: "abc", acceptance: [], evidence: ["ran"], blocker: null, message: "done" };

function world({ state = "running" } = {}) {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "roundhouse-handoff-cmd-"))), env = { HOME: dir, XDG_STATE_HOME: join(dir, "xdg") };
	const runs = join(identify(dir, env), "runs"), wt = join(dir, "wt");
	mkdirSync(runs, { recursive: true }); mkdirSync(wt);
	writeFileSync(join(runs, `${RUN}.json`), JSON.stringify({ runId: RUN, token: RUN, id: "a1", role: "generator", state, start: 1, wt }));
	const calls = [], out = [], err = [];
	const run = async (cmd) => cmd[0] === "kata" ? (calls.push(cmd), { code: 1, out: "", err: "kata down" }) : ({ code: 0, out: cmd[1] === "ls-files" ? "" : join(dir, ".git"), err: "" });
	const go = async (body, { argv = ["handoff", RUN, "--json"], cwd = wt, over = {} } = {}) =>
		({ code: await main({ argv, cwd, env: { ...env, ...over }, run, stdin: { isTTY: false, text: async () => typeof body === "string" ? body : JSON.stringify(body) }, stdout: (s) => out.push(s), stderr: (s) => err.push(s) }), calls, err: err.join("\n") });
	return { dir, wt, go, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("an unknown field or a wrong type is a usage error that reads nothing", async () => {
	expect(parseHandoffInput({ ...good, extra: 1 })).toMatch(/unknown field: extra/);
	expect(parseHandoffInput({ ...good, verdict: "maybe" })).toMatch(/verdict must be/);
	expect(parseHandoffInput(good)).toEqual(good);
	const w = world();
	try {
		const r = await w.go({ ...good, extra: 1 });
		expect(r.code).toBe(2);
		expect(r.calls).toEqual([]);
		expect((await w.go("not json")).code).toBe(2);
	} finally { w.done(); }
});

test("it refuses a managed session, another run's shell, another role, a stopped run and a foreign directory without running anything", async () => {
	const w = world(), stopped = world({ state: "done" });
	try {
		for (const [over, cwd] of [[{ ROUNDHOUSE_MANAGED: "1" }], [{ ROUNDHOUSE_SESSION: "a1-0a1b2c3d-0000-4000-8000-000000000002" }], [{ KATA_AUTHOR: "evaluator" }], [{}, w.dir]]) {
			const r = await w.go(good, { over, cwd });
			expect(r.code).toBe(1);
		}
		expect((await stopped.go(good)).code).toBe(1);
		expect((await stopped.go(good)).calls).toEqual([]);
		expect((await w.go(good)).calls).toEqual([["kata", "show", "a1", "--json"]]);
		expect((await w.go(good, { argv: ["handoff", RUN] })).code).toBe(2);
	} finally { w.done(); stopped.done(); }
});

test("an owned run's issue and role come from its record", async () => {
	const w = world();
	try {
		const r = await w.go(good, { over: { ROUNDHOUSE_SESSION: `a1-${RUN}`, KATA_AUTHOR: "generator" } });
		expect(r.code).toBe(1);
		expect(r.calls[0]).toEqual(["kata", "show", "a1", "--json"]);
		expect(r.err).toMatch(/kata down/);
	} finally { w.done(); }
});

test("the CLI refuses an evaluator's pass whose findings don't cover the candidate, as the handoff tool does, writing nothing", async () => {
	const SHA = "a".repeat(40);
	const w = planKata();
	w.add({ short_id: "a1", title: "Support passwordless login", owner: "evaluator", metadata: { "work.run": RUN, "work.status": "reviewing", "work.branch": "feat" } });
	w.add({ short_id: "c1", title: "A valid link signs in", parent: "a1", labels: ["acceptance"] });
	w.add({ short_id: "c2", title: "A link can't be reused", parent: "a1", labels: ["acceptance"] });
	await recordFinding(w.kata, "a1", { attempt: RUN, op: "f-1", round: 1, criterion: "c1", result: "passed", reason: "signs in", commit: SHA, artifacts: [], commands: [{ command: "bun test", exit: 0 }] }, { ROUNDHOUSE_PLAN_WRITES: "isolated" }, { root: tmpdir() });
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "roundhouse-handoff-cmd-"))), env = { HOME: dir, XDG_STATE_HOME: join(dir, "xdg") };
	try {
		const runs = join(identify(dir, env), "runs"), wt = join(dir, "wt");
		mkdirSync(runs, { recursive: true }); mkdirSync(wt);
		writeFileSync(join(runs, `${RUN}.json`), JSON.stringify({ runId: RUN, token: RUN, id: "a1", role: "evaluator", state: "running", start: 1, wt }));
		const run = async (cmd) => {
			if (cmd[0] === "kata") try { return { code: 0, out: JSON.stringify(await w.kata(...cmd.slice(1))), err: "" }; } catch (e) { return { code: 1, out: "", err: e.message }; }
			return { code: 0, out: cmd[1] === "ls-files" ? "" : cmd.at(-1).endsWith("^{commit}") ? SHA : join(dir, ".git"), err: "" };
		};
		const writes = w.calls.length, err = [];
		const code = await main({ argv: ["handoff", RUN, "--json"], cwd: wt, env, run, stdin: { isTTY: false, text: async () => JSON.stringify({ commit: SHA, acceptance: ["c1", "c2"], evidence: ["bun test"], blocker: null, message: "verified", verdict: "pass" }) }, stdout: () => {}, stderr: (s) => err.push(s) });
		expect(code).toBe(1);
		expect(err.join("\n")).toContain("criterion c2 has no finding");
		expect(w.calls.slice(writes).every((c) => c[0] === "show")).toBe(true);
	} finally { rmSync(dir, { recursive: true, force: true }); }
});
