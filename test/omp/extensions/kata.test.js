// omp/extensions/kata.ts, the optional user-level contract: added to a main session's system prompt in a kata project,
// whatever its shape; nothing outside a project, nothing in a roundhouse session (restored ones too), never twice; a
// failed read says why once and isn't retried on every prompt.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import kata from "../../../omp/extensions/kata.ts";

const dirs = [];
const managedEnv = process.env.ROUNDHOUSE_MANAGED;
beforeEach(() => { delete process.env.ROUNDHOUSE_MANAGED; });
afterEach(() => {
	if (managedEnv === undefined) delete process.env.ROUNDHOUSE_MANAGED; else process.env.ROUNDHOUSE_MANAGED = managedEnv;
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "roundhouse-kata-ext-")); dirs.push(d); return d; };
// A folder inside a kata project (a .kata.toml above it), or one with none.
const project = () => { const d = tmp(); writeFileSync(join(d, ".kata.toml"), '[project]\nname = "p"\n'); mkdirSync(join(d, "sub")); return join(d, "sub"); };

function setup(exec, cwd = project()) {
	const handlers = {}, notices = [];
	let calls = 0;
	kata({ on: (name, fn) => (handlers[name] ??= []).push(fn), exec: async (...a) => { calls++; return exec(...a); } });
	const prompt = (systemPrompt, extra = {}) => handlers.before_agent_start[0]({ reason: "prompt", systemPrompt }, { cwd, ui: { notify: (text) => notices.push(text) }, ...extra });
	return { handlers, prompt, notices, calls: () => calls };
}
const contract = { code: 0, stdout: JSON.stringify({ hookSpecificOutput: { additionalContext: "the rules" } }), stderr: "" };

test("the contract follows a string system prompt as text and an array one as an entry, from one read", async () => {
	const k = setup(async () => contract);
	const s = await k.prompt("You are omp.");
	expect(typeof s.systemPrompt).toBe("string");
	expect(s.systemPrompt).toStartWith("You are omp.");
	expect(s.systemPrompt).toEndWith("<kata_contract>\nthe rules\n</kata_contract>");
	expect((await k.prompt(["a", "b"])).systemPrompt).toEqual(["a", "b", "<kata_contract>\nthe rules\n</kata_contract>"]);
	expect(k.calls()).toBe(1);
});

test("a prompt that already holds the contract, or a sub-agent's, is left as it is", async () => {
	const k = setup(async () => contract);
	expect(await k.prompt("p\n\n<kata_contract>\nthe rules\n</kata_contract>")).toBeUndefined();
	expect(await k.prompt(["a", "<kata_contract>\nx\n</kata_contract>"])).toBeUndefined();
	expect(await k.prompt("p", { agent: { kind: "sub" } })).toBeUndefined();
	expect(k.calls()).toBe(0);
});

test("outside a kata project it reads nothing and says nothing", async () => {
	const k = setup(async () => { throw new Error("spawn kata ENOENT"); }, tmp());
	expect(await k.prompt("p")).toBeUndefined();
	expect(k.calls()).toBe(0);
	expect(k.notices).toEqual([]);
});

test("a managed session skips the contract even when the run env is restored after the hook loads", async () => {
	const k = setup(async () => contract);
	process.env.ROUNDHOUSE_MANAGED = "1";
	for (const hook of [k, setup(async () => contract)]) {
		expect(await hook.prompt("p")).toBeUndefined();
		expect(hook.calls()).toBe(0);
	}
});

test("a successful empty contract is silent", async () => {
	const k = setup(async () => ({ code: 0, stdout: JSON.stringify({ hookSpecificOutput: { additionalContext: "" } }) }));
	expect(await k.prompt("p")).toBeUndefined();
	expect(k.notices).toEqual([]);
});

test("a failed read says why once, from one read", async () => {
	const k = setup(async () => ({ code: 1, stdout: "", stderr: "boom\n" }));
	expect((await k.prompt("p"))?.systemPrompt).toBeUndefined();
	expect((await k.prompt("p"))?.systemPrompt).toBeUndefined();
	expect(k.calls()).toBe(1);
	expect(k.notices).toHaveLength(1);
	expect(k.notices[0]).toContain("boom");
	const bad = setup(async () => ({ code: 0, stdout: "not json", stderr: "" }));
	await bad.prompt("p");
	expect(bad.notices[0]).toContain("no JSON");
	const thrown = setup(async () => { throw new Error("spawn kata ENOENT"); });
	await thrown.prompt("p");
	expect(thrown.notices[0]).toContain("ENOENT");
});
