// src/integrations/session-details.ts: the context and subagents a session's omp publishes for its sheet, on a fake clock and timers
// and fake omp calls the test answers when it likes; and omp/internal/session.ts carrying them in the real state file.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contextOf, makeSessionDetails, subagentsOf } from "../../../src/integrations/session-details.ts";
import { registerSession } from "../../../omp/internal/session.ts";

const breakdownOf = (used, over = {}) => ({
	model: { id: "m", apiKey: "secret" }, contextWindow: 200_000, usedTokens: used, autoCompactBufferTokens: 20_000, freeTokens: 200_000 - used - 20_000, thresholdTokens: 180_000,
	categories: [{ id: "systemPrompt", label: "System prompt", tokens: 5_000 }, { id: "messages", label: "Messages", tokens: used - 5_000 }], ...over,
});
const job = (id, over = {}) => ({ id, type: "task", status: "running", label: `${id} label`, intent: "read the secret prompt", command: "rm -rf /", agentId: `Agent${id}`, startTime: 1_000, ...over });

// a world: a fake clock whose timers run when the test moves it, omp's calls answered by the test, every write kept
function world({ breakdown = true, jobs = true } = {}) {
	let t = 0, nextId = 0;
	const timers = new Map(), writes = [], reads = [];
	let running = [];
	const w = {
		writes, reads,
		set running(v) { running = v; },
		// answer the oldest unanswered breakdown read (or the one at i)
		answer: async (value, i = reads.findIndex((r) => !r.done)) => { reads[i].done = true; reads[i].resolve(value); await Bun.sleep(0); },
		advance: async (ms) => {
			t += ms;
			for (const [id, x] of [...timers].sort((a, b) => a[1].at - b[1].at)) if (x.at <= t) { timers.delete(id); x.fn(); }
			await Bun.sleep(0);
		},
		pending: () => timers.size,
	};
	w.d = makeSessionDetails({
		breakdown: breakdown ? () => new Promise((resolve) => reads.push({ resolve, done: false })) : null,
		jobs: jobs ? () => ({ running, recent: [], delivery: {} }) : null,
		write: (d) => writes.push(structuredClone(d)),
		timers: { set: (fn, ms) => { const id = ++nextId; timers.set(id, { fn, at: t + ms }); return id; }, clear: (id) => timers.delete(id) },
		now: () => t,
	});
	return w;
}

test("a breakdown publishes its counts and categories, never its model; a job only its id, agent name, state, start and estimate", () => {
	const c = contextOf(breakdownOf(60_000));
	expect(c).toEqual({ window: 200_000, used: 60_000, free: 120_000, reserve: 20_000, categories: [{ id: "systemPrompt", label: "System prompt", tokens: 5_000 }, { id: "messages", label: "Messages", tokens: 55_000 }] });
	expect(contextOf(breakdownOf(0, { freeTokens: 0, autoCompactBufferTokens: 0 }))).toMatchObject({ used: 0, free: 0, reserve: 0 }); // zero is a count, not unavailable
	expect(contextOf(undefined)).toBeNull();
	expect(contextOf({ categories: [] })).toBeNull();
	const many = contextOf(breakdownOf(1_000, { categories: Array.from({ length: 20 }, (_, i) => ({ id: `c${i}`, label: "x".repeat(500), tokens: 1 })) }));
	expect(many.categories).toHaveLength(8);
	expect(many.categories[0].label).toHaveLength(40);
	const s = subagentsOf({ running: [job("a", { completionPercent: 41.6 }), job("b"), { id: "bash1", type: "bash", status: "running" }] }, 2);
	expect(s).toEqual({ running: 2, finished: 2, jobs: [
		{ id: "a", name: "Agenta", state: "running", since: new Date(1_000).toISOString(), completion: 42 },
		{ id: "b", name: "Agentb", state: "running", since: new Date(1_000).toISOString() },
	] });
	expect(JSON.stringify(s)).not.toMatch(/label|secret|rm -rf/);
	expect(subagentsOf(null, 0)).toBeNull();
	expect(subagentsOf({ running: Array.from({ length: 12 }, (_, i) => job(`j${i}`)) }, 0)).toMatchObject({ running: 12, jobs: expect.any(Array) });
	expect(subagentsOf({ running: Array.from({ length: 12 }, (_, i) => job(`j${i}`)) }, 0).jobs).toHaveLength(8);
});

test("an omp without either call publishes both as unavailable (null), once", async () => {
	const w = world({ breakdown: false, jobs: false });
	expect(w.d.current()).toEqual({});
	w.d.poke();
	await w.advance(0);
	expect(w.writes).toEqual([{ context: null, subagents: null }]);
	expect(w.d.current()).toEqual({ context: null, subagents: null });
	w.d.poke();
	await w.advance(10_000);
	expect(w.writes).toHaveLength(1); // unchanged: no write
});

test("refreshes are throttled: one read in flight, at most one per 5 s, and an unchanged answer writes nothing", async () => {
	const w = world();
	w.d.poke();
	await w.advance(0);
	expect(w.reads).toHaveLength(1);
	for (let i = 0; i < 20; i++) w.d.poke(); // a burst of activity while it reads
	await w.advance(1_000);
	expect(w.reads).toHaveLength(1);
	await w.answer(breakdownOf(10_000));
	expect(w.writes).toHaveLength(1);
	await w.advance(3_000); // 4 s since the read started: not yet
	expect(w.reads).toHaveLength(1);
	await w.advance(1_000);
	expect(w.reads).toHaveLength(2); // the burst's one follow-up
	await w.answer(breakdownOf(10_000));
	expect(w.writes).toHaveLength(1); // the same: nothing written
	await w.advance(60_000);
	expect(w.reads).toHaveLength(2); // no activity: no reads
	w.d.poke();
	await w.advance(0);
	await w.answer(breakdownOf(12_000));
	expect(w.writes.at(-1).context.used).toBe(12_000);
});

test("a delayed read that answers after a newer one is dropped", async () => {
	const w = world();
	w.d.poke();
	await w.advance(0);
	await w.advance(31_000); // the first read hangs past the stale mark
	w.d.poke();
	await w.advance(0);
	expect(w.reads).toHaveLength(2);
	await w.answer(breakdownOf(90_000), 1); // the newer answers first
	await w.answer(breakdownOf(30_000), 0); // then the old one, late
	expect(w.writes.map((x) => x.context.used)).toEqual([90_000]);
	expect(w.d.current().context.used).toBe(90_000);
});

test("a compaction reads again at once and drops the read from before it", async () => {
	const w = world();
	w.d.poke();
	await w.advance(0);
	await w.answer(breakdownOf(170_000));
	w.d.poke();
	await w.advance(5_000); // a read in flight as the compaction lands
	w.d.compacted();
	await w.advance(0);
	expect(w.reads).toHaveLength(3);
	await w.answer(breakdownOf(171_000), 1); // from before the compaction: dropped
	await w.answer(breakdownOf(40_000), 2);
	expect(w.writes.map((x) => x.context.used)).toEqual([170_000, 40_000]);
});

test("concurrent jobs: each running one listed, finished ones retired and counted, their estimates when omp has one", async () => {
	const w = world();
	w.running = [job("a"), job("b", { completionPercent: 10 })];
	w.d.poke();
	await w.advance(0);
	await w.answer(breakdownOf(1_000));
	expect(w.writes.at(-1).subagents).toMatchObject({ running: 2, finished: 0, jobs: [{ id: "a" }, { id: "b", completion: 10 }] });
	expect(w.writes.at(-1).subagents.jobs[0]).not.toHaveProperty("completion"); // none given: none claimed
	w.running = [job("b", { completionPercent: 60 }), job("c")];
	w.d.poke();
	await w.advance(5_000);
	await w.answer(breakdownOf(1_000));
	expect(w.writes.at(-1).subagents).toMatchObject({ running: 2, finished: 1, jobs: [{ id: "b", completion: 60 }, { id: "c" }] });
	w.running = [];
	w.d.poke();
	await w.advance(5_000);
	await w.answer(breakdownOf(1_000));
	expect(w.writes.at(-1).subagents).toEqual({ running: 0, finished: 3, jobs: [] });
});

test("after the session's exit nothing is read or written, a read in flight included", async () => {
	const w = world();
	w.d.poke();
	await w.advance(0);
	w.d.poke();
	w.d.stop();
	await w.answer(breakdownOf(5_000));
	w.d.poke();
	w.d.compacted();
	await w.advance(60_000);
	expect(w.writes).toEqual([]);
	expect(w.reads).toHaveLength(1);
	expect(w.pending()).toBe(0);
});

// The extension end to end on a fake pi: its state file carries the details, keeps state, since and activity as the
// events left them, and stops at shutdown.
test("roundhouse.ts writes the details into the state file without moving its state, since or activity", async () => {
	const dir = mkdtempSync(join(tmpdir(), "roundhouse-details-"));
	const saved = { ...process.env }, handlers = {}, timers = [];
	try {
		for (const k of Object.keys(process.env)) if (/^(ROUNDHOUSE_|KATA_)/.test(k)) delete process.env[k];
		process.env.ROUNDHOUSE_STATE = join(dir, "state.json");
		try { registerSession({ on: (n, fn) => (handlers[n] ??= []).push(fn), sendUserMessage() {}, exec: async () => ({ code: 1, stdout: "" }) }); }
		finally { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); }
		let resolve;
		const ctx = { agent: { kind: "main" }, sessionManager: { getSessionId: () => "s", getSessionFile: () => "f" }, isIdle: () => false, hasPendingMessages: () => false, shutdown() {},
			setTimeout: (fn) => { timers.push(fn); return timers.length; }, clearTimer() {}, setInterval() {},
			getContextBreakdown: () => new Promise((r) => { resolve = r; }), getAsyncJobSnapshot: () => ({ running: [job("a", { completionPercent: 30 })], recent: [], delivery: {} }) };
		const emit = async (name, event = {}) => { for (const h of handlers[name] ?? []) await h(event, ctx); };
		await emit("session_start");
		await emit("agent_start");
		const read = () => JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
		const before = read();
		expect(before).not.toHaveProperty("context"); // nothing read yet
		timers.shift()();
		await Bun.sleep(5);
		resolve(breakdownOf(42_000));
		await Bun.sleep(5);
		const after = read();
		expect(after).toMatchObject({ state: before.state, since: before.since, activity: before.activity, context: { used: 42_000 }, subagents: { running: 1, jobs: [{ name: "Agenta", completion: 30 }] } });
		await emit("message_end", { message: { role: "user" } });
		expect(read().context.used).toBe(42_000); // the main agent's events keep them
		writeFileSync(join(dir, "state.json"), JSON.stringify({ ...read(), activity: "kept" }));
		await emit("session_shutdown");
		for (const fn of timers.splice(0)) fn();
		await Bun.sleep(5);
		expect(read().activity).toBe("kept");
	} finally { rmSync(dir, { recursive: true, force: true }); }
});
