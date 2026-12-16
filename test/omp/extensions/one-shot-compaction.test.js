// omp/extensions/one-shot.js's compaction context: what a managed session's summary keeps of its contract. The extension
// itself (session.compacting, the env gate, kata through pi.exec) runs against a fake pi.
import { describe, expect, test } from "bun:test";
import oneShot, { compactionContext } from "../../../omp/extensions/one-shot.js";

const show = {
	issue: { short_id: "x1", title: "Do it", body: "own text", metadata: { "work.branch": "feat/x" } },
	children: [
		{ short_id: "a1", title: "First", body: "the first, as   written", labels: ["acceptance"] },
		{ short_id: "a2", title: "Second", body: "", labels: ["acceptance"] },
		{ short_id: "n1", title: "Not criteria", labels: [] },
	],
};

describe("compactionContext", () => {
	test("carries the issue, role, branch, each criterion verbatim and the handoff rule", () => {
		const text = compactionContext("x1", "generator", show).join("\n");
		expect(text).toContain("generator for kata issue x1 (Do it)");
		expect(text).toContain("work.branch): feat/x");
		expect(text).toContain("a1: First\nthe first, as   written");
		expect(text).toContain("a2: Second");
		expect(text).not.toContain("Not criteria");
		expect(text).toContain("`handoff` tool");
	});
	test("without acceptance children the issue's own text is the criteria", () => {
		const text = compactionContext("x1", "generator", { issue: show.issue, children: [] }).join("\n");
		expect(text).toContain("x1: Do it\nown text");
	});
	test("when kata failed it names the ids last seen, never invented text", () => {
		compactionContext("x1", "generator", show);
		const text = compactionContext("x1", "generator", null).join("\n");
		expect(text).toContain("a1, a2");
		expect(text).not.toContain("the first");
		expect(text).toContain("none recorded");
	});
});

describe("the session.compacting handler", () => {
	const handler = (exec) => {
		let h;
		oneShot({ on: (name, fn) => { if (name === "session.compacting") h = fn; }, exec });
		return h;
	};
	const run = async (env, ctx, exec) => {
		const saved = { ...process.env };
		Object.assign(process.env, env);
		try { return await handler(exec)({}, ctx); } finally { for (const k of Object.keys(env)) k in saved ? (process.env[k] = saved[k]) : delete process.env[k]; }
	};
	const ok = async () => ({ code: 0, stdout: JSON.stringify(show) });
	// ROUNDHOUSE_SESSION is cleared so the guard's `handoff` tool (needs pi.zod) isn't registered when the suite runs inside a managed session.
	const managed = { ROUNDHOUSE_MANAGED: "1", ROUNDHOUSE_ISSUE: "x1", KATA_AUTHOR: "evaluator", ROUNDHOUSE_SESSION: "" };

	test("a managed main session gets the context, read through kata show", async () => {
		const calls = [];
		const r = await run(managed, { cwd: "/w" }, async (cmd, args) => (calls.push([cmd, ...args]), ok()));
		expect(calls).toEqual([["kata", "show", "x1", "--json"]]);
		expect(r.context.join("\n")).toContain("evaluator for kata issue x1");
	});
	test("a kata failure or bad output still returns the ids, not an error", async () => {
		await run(managed, { cwd: "/w" }, ok); // the last successful read, so the test doesn't lean on an earlier one's
		for (const exec of [async () => { throw new Error("gone"); }, async () => ({ code: 1, stdout: "" }), async () => ({ code: 0, stdout: "not json" })]) {
			const text = (await run(managed, { cwd: "/w" }, exec)).context.join("\n");
			expect(text).toContain("kata was unavailable");
			expect(text).toContain("its acceptance children (a1, a2)");
		}
	});
	test("subagents, unmanaged sessions and sessions without an issue add nothing", async () => {
		const never = async () => { throw new Error("must not run kata"); };
		expect(await run(managed, { agent: { kind: "sub" } }, never)).toBeUndefined();
		expect(await run({ ...managed, ROUNDHOUSE_MANAGED: "0" }, {}, never)).toBeUndefined();
		expect(await run({ ...managed, ROUNDHOUSE_ISSUE: "" }, {}, never)).toBeUndefined();
	});
});
