// omp/kata.js's contract: added to a main session's system prompt, whatever its shape; a failed read says why and
// isn't retried on every prompt.
import { expect, test } from "bun:test";
import kata from "../omp/kata.js";

function setup(exec) {
	const saved = process.env.KATA_REF;
	delete process.env.KATA_REF; // attention tracking is a launcher's; not under test
	const handlers = {}, notices = [];
	let calls = 0;
	try { kata({ on: (name, fn) => (handlers[name] ??= []).push(fn), exec: async (...a) => { calls++; return exec(...a); } }); }
	finally { if (saved !== undefined) process.env.KATA_REF = saved; }
	const prompt = (systemPrompt) => handlers.before_agent_start[0]({ reason: "prompt", systemPrompt }, { cwd: "/", ui: { notify: (text) => notices.push(text) } });
	return { prompt, notices, calls: () => calls };
}
const contract = { code: 0, stdout: JSON.stringify({ hookSpecificOutput: { additionalContext: "the rules" } }), stderr: "" };

test("the contract follows a string system prompt as text and an array one as an entry", async () => {
	const k = setup(async () => contract);
	const s = await k.prompt("You are omp.");
	expect(typeof s.systemPrompt).toBe("string");
	expect(s.systemPrompt).toStartWith("You are omp.");
	expect(s.systemPrompt).toEndWith("<kata_contract>\nthe rules\n</kata_contract>");
	expect((await k.prompt(["a", "b"])).systemPrompt).toEqual(["a", "b", "<kata_contract>\nthe rules\n</kata_contract>"]);
	expect(k.calls()).toBe(1);
});

test("a failed read says why, on every prompt, from one read", async () => {
	const k = setup(async () => ({ code: 1, stdout: "", stderr: "boom\n" }));
	expect((await k.prompt("p"))?.systemPrompt).toBeUndefined();
	expect((await k.prompt("p"))?.systemPrompt).toBeUndefined();
	expect(k.calls()).toBe(1);
	expect(k.notices).toHaveLength(2);
	expect(k.notices[0]).toContain("boom");
	const bad = setup(async () => ({ code: 0, stdout: "not json", stderr: "" }));
	await bad.prompt("p");
	expect(bad.notices[0]).toContain("no JSON");
	const thrown = setup(async () => { throw new Error("spawn kata ENOENT"); });
	await thrown.prompt("p");
	expect(thrown.notices[0]).toContain("ENOENT");
});
