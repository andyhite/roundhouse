// roundhouse handoff --json: strict input, and a run's ownership checks before the shared recordHandoff runs (src/issues/handoff-command.ts).
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../../../src/issues/handoff-command.ts";
import { parseHandoffInput } from "../../../src/issues/record-handoff.ts";
import { identify } from "../../support/identity.js";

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
