// omp/extensions/roundhouse.ts's compaction context: what a managed session's summary keeps of its contract. The extension
// itself (session.compacting, the env gate, kata through pi.exec) runs against a fake pi.
import { describe, expect, test } from "bun:test";
import { compactionContext } from "../../../src/issues/session-context.ts";
import roundhouse from "../../../omp/extensions/roundhouse.ts";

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
		const text = compactionContext("x1", "generator", show).context.join("\n");
		expect(text).toContain("generator for kata issue x1 (Do it)");
		expect(text).toContain("work.branch): feat/x");
		expect(text).toContain("a1: First\nthe first, as   written");
		expect(text).toContain("a2: Second");
		expect(text).not.toContain("Not criteria");
		expect(text).toContain("`handoff` tool");
	});
	test("without acceptance children the issue's own text is the criteria", () => {
		const text = compactionContext("x1", "generator", { issue: show.issue, children: [] }).context.join("\n");
		expect(text).toContain("x1: Do it\nown text");
	});
	test("when kata failed it names the ids last seen, never invented text", () => {
		const { ids } = compactionContext("x1", "generator", show);
		const text = compactionContext("x1", "generator", null, ids).context.join("\n");
		expect(text).toContain("a1, a2");
		expect(text).not.toContain("the first");
		expect(text).toContain("none recorded");
	});
	test("it keeps the same requirements every reader takes: active criteria only, the retired named apart, a held checklist named", () => {
		const children = [...show.children, { short_id: "r9", title: "Old rule", status: "closed", closed_reason: "superseded", labels: ["acceptance"] }];
		const issue = { ...show.issue, body: "own text\n\n## Acceptance\n- [ ] sneaked in\n", metadata: { ...show.issue.metadata, "intake.done": "done", "roundhouse.checklist": "none" } };
		const { context, ids } = compactionContext("x1", "generator", { issue, children });
		const text = context.join("\n");
		expect(ids).toEqual(["a1", "a2"]);
		expect(text).not.toContain("r9: Old rule");
		expect(text).toContain("Retired, no longer required: r9 (superseded).");
		expect(text).toContain("Held: x1's description has a ## Acceptance checklist (1 item) that intake never imported");
		// every criterion retired: the issue's own text is the contract again
		expect(compactionContext("x1", "generator", { issue: show.issue, children: [children.at(-1)] }).context.join("\n")).toContain("(no active acceptance criteria: the issue's own text)\nx1: Do it\nown text");
	});
});

describe("the session.compacting handler", () => {
	function handler(env, exec) {
		const saved = { ...process.env };
		Object.assign(process.env, env);
		let compact;
		try {
			roundhouse({ on: (name, fn) => { if (name === "session.compacting") compact = fn; }, exec });
		} finally {
			for (const k of Object.keys(env)) k in saved ? (process.env[k] = saved[k]) : delete process.env[k];
		}
		return (ctx) => compact?.({}, ctx);
	}
	const run = (env, ctx, exec) => handler(env, exec)(ctx);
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
		for (const exec of [async () => { throw new Error("gone"); }, async () => ({ code: 1, stdout: "" }), async () => ({ code: 0, stdout: "not json" }),
			// children kata failed to read: a failed read, never "no criteria, so the issue's text"
			async () => ({ code: 0, stdout: JSON.stringify({ ...show, children: { error: "partial" } }) })]) {
			const calls = [ok, exec];
			const compact = handler(managed, () => calls.shift()());
			await compact({ cwd: "/w" });
			const text = (await compact({ cwd: "/w" })).context.join("\n");
			expect(text).toContain("kata was unavailable");
			expect(text).toContain("its active criteria (a1, a2)");
		}
	});
	test("subagents, unmanaged sessions and sessions without an issue add nothing", async () => {
		const never = async () => { throw new Error("must not run kata"); };
		expect(await run(managed, { agent: { kind: "sub" } }, never)).toBeUndefined();
		expect(await run({ ...managed, ROUNDHOUSE_MANAGED: "0" }, {}, never)).toBeUndefined();
		expect(await run({ ...managed, ROUNDHOUSE_ISSUE: "" }, {}, never)).toBeUndefined();
	});
});
