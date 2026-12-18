// omp/internal/session.ts's shutdown pause: a check that finds the session busy is repeated until it is idle; a session stopped at
// its provider's usage limit, with a reset time known, isn't finished until its next turn starts; nor is one with an inbox
// line it hasn't taken, and once it asks to end, it takes none.
import { expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerSession } from "../../../omp/internal/session.ts";

// Run the extension against a fake pi with a manual clock (the pause is a plain setTimeout). usage: what `omp usage
// --json` answers (the extension's only exec) as its `reports`; given, the extension also reports its state to a file.
function setup(usage, inbox) {
	const handlers = {};
	const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
	let now = 0, next = 1;
	const timers = new Map();
	globalThis.setTimeout = (fn, ms) => { timers.set(next, [now + ms, fn]); return next++; };
	globalThis.clearTimeout = (id) => timers.delete(id);
	const kept = process.env.ROUNDHOUSE_STATE, state = join(mkdtempSync(join(tmpdir(), "roundhouse-oneshot-")), "state.json");
	if (usage) process.env.ROUNDHOUSE_STATE = state; else delete process.env.ROUNDHOUSE_STATE;
	const keptInbox = process.env.ROUNDHOUSE_INBOX, sent = [];
	if (inbox) process.env.ROUNDHOUSE_INBOX = inbox; else delete process.env.ROUNDHOUSE_INBOX;
	registerSession({ on: (n, fn) => (handlers[n] ??= []).push(fn), exec: async () => ({ code: 0, stdout: JSON.stringify({ reports: usage ?? [] }) }), sendUserMessage: (text) => sent.push(text) });
	if (kept !== undefined) process.env.ROUNDHOUSE_STATE = kept; else delete process.env.ROUNDHOUSE_STATE;
	if (keptInbox !== undefined) process.env.ROUNDHOUSE_INBOX = keptInbox; else delete process.env.ROUNDHOUSE_INBOX;
	const advance = (ms) => {
		const end = now + ms;
		for (;;) {
			const due = [...timers].filter(([, [t]]) => t <= end).sort((a, b) => a[1][0] - b[1][0])[0];
			if (!due) break;
			timers.delete(due[0]);
			now = due[1][0];
			due[1][1]();
		}
		now = end;
	};
	// every handler of an event, in registration order, as omp calls them
	const emit = async (name, event, ctx) => { for (const h of handlers[name] ?? []) await h(event, ctx); };
	return { handlers, advance, emit, sent, reported: () => JSON.parse(readFileSync(state, "utf8")), restore: () => Object.assign(globalThis, real) };
}

test("a busy check is repeated and shuts down once idle, with no further agent_end", () => {
	const t = setup();
	try {
		let idle = false, shutdowns = 0;
		const ctx = { isIdle: () => idle, hasPendingMessages: () => false, shutdown: () => shutdowns++ };
		t.handlers.agent_end[0]({}, ctx);
		t.advance(10_000);
		t.advance(20_000);
		expect(shutdowns).toBe(0); // still busy: kept checking
		idle = true;
		t.advance(10_000);
		expect(shutdowns).toBe(1);
		t.advance(60_000);
		expect(shutdowns).toBe(1); // checking stopped after the shutdown
	} finally { t.restore(); }
});

test("a running retry is not shut down; the check resumes when it ends", () => {
	const t = setup();
	try {
		let shutdowns = 0;
		const ctx = { isIdle: () => true, hasPendingMessages: () => false, shutdown: () => shutdowns++ };
		t.handlers.auto_retry_start[0]({}, ctx);
		t.handlers.agent_end[0]({}, ctx);
		t.advance(60_000);
		expect(shutdowns).toBe(0);
		t.handlers.auto_retry_end[0]({}, ctx);
		t.advance(10_000);
		expect(shutdowns).toBe(1);
	} finally { t.restore(); }
});

// The worker-safety probe (docs/standalone/worker-safety.md) wrote a line 9.8 s after a turn: the check at 10 s ended the
// session before the inbox's next one-second poll took it.
test("an inbox line not yet taken holds the shutdown until its turn; after the decision, a new line is left unread", async () => {
	const dir = mkdtempSync(join(tmpdir(), "roundhouse-inbox-")), inbox = join(dir, "inbox.jsonl");
	writeFileSync(inbox, "");
	const t = setup(undefined, inbox);
	try {
		let shutdowns = 0, poll = null;
		const ctx = { isIdle: () => true, hasPendingMessages: () => false, shutdown: () => shutdowns++, setInterval: (fn) => { poll = fn; } };
		const keptOmp = process.env.ROUNDHOUSE_OMP;
		delete process.env.ROUNDHOUSE_OMP; // session_start would write this session's id there: not a file of this test's
		try { await t.emit("session_start", {}, ctx); } finally { if (keptOmp !== undefined) process.env.ROUNDHOUSE_OMP = keptOmp; }
		await t.emit("agent_end", {}, ctx);
		t.advance(9_800);
		appendFileSync(inbox, `${JSON.stringify({ at: "x", text: "late" })}\n`);
		t.advance(200); // the check comes before the next poll
		expect(shutdowns).toBe(0);
		poll();
		expect(t.sent).toEqual(["late"]);
		await t.emit("agent_start", {}, ctx);
		await t.emit("agent_end", {}, ctx);
		t.advance(10_000);
		expect(shutdowns).toBe(1);
		appendFileSync(inbox, `${JSON.stringify({ at: "x", text: "after the decision" })}\n`);
		poll();
		expect(t.sent).toEqual(["late"]);
		expect(readFileSync(`${inbox}.offset`, "utf8")).toBe(String(readFileSync(inbox).length - `${JSON.stringify({ at: "x", text: "after the decision" })}\n`.length));
	} finally { t.restore(); }
});

// An error stop of the main agent, as omp's agent_end carries it, and the usage report's one provider.
const stop = { messages: [{ role: "user" }, { role: "assistant", stopReason: "error", provider: "anthropic", model: "claude-x", errorMessage: "You've hit your usage limit\nresets later" }] };
const report = (provider, resetsAt, left) => [{ provider, limits: [{ id: "5h", status: left > 0 ? "ok" : "exhausted", window: { resetsAt }, amount: { remainingFraction: left } }] }];

test("an error stop at the provider's usage limit, its reset known, is reported and held open until the next turn starts, then shut down as any finished session", async () => {
	const resetsAt = Date.now() + 3_600_000;
	const t = setup(report("anthropic", resetsAt, 0));
	try {
		let shutdowns = 0;
		const ctx = { isIdle: () => true, hasPendingMessages: () => false, shutdown: () => shutdowns++ };
		await t.emit("agent_start", {}, ctx);
		await t.emit("agent_end", stop, ctx);
		expect(t.reported()).toMatchObject({ state: "usage_limit", usageLimit: { resetsAt: new Date(resetsAt).toISOString(), model: "anthropic/claude-x", error: "You've hit your usage limit" } });
		t.advance(5 * 3_600_000);
		expect(shutdowns).toBe(0); // idle for hours, still open
		await t.emit("agent_start", {}, ctx); // the loop's message started its turn
		expect(t.reported().state).toBe("working");
		expect(t.reported()).not.toHaveProperty("usageLimit");
		await t.emit("agent_end", { messages: [{ role: "assistant", stopReason: "stop" }] }, ctx);
		t.advance(10_000);
		expect(shutdowns).toBe(1);
	} finally { t.restore(); }
});

test("an error stop whose usage-limit reset can't be known ends as any stop does: another provider's report, room left, or a reset already past", async () => {
	for (const usage of [report("openai-codex", Date.now() + 3_600_000, 0), report("anthropic", Date.now() + 3_600_000, 0.3), report("anthropic", Date.now() - 1, 0), []]) {
		const t = setup(usage);
		try {
			let shutdowns = 0;
			const ctx = { isIdle: () => true, hasPendingMessages: () => false, shutdown: () => shutdowns++ };
			await t.emit("agent_end", stop, ctx);
			expect(t.reported().state).toBe("idle");
			t.advance(10_000);
			expect(shutdowns).toBe(1);
		} finally { t.restore(); }
	}
});

test("a stop that isn't an error never asks omp for usage, and a subagent's error stop never holds the main session", async () => {
	const t = setup(report("anthropic", Date.now() + 3_600_000, 0));
	try {
		let shutdowns = 0;
		const ctx = { isIdle: () => true, hasPendingMessages: () => false, shutdown: () => shutdowns++ };
		await t.emit("agent_end", { messages: [{ role: "assistant", stopReason: "stop", provider: "anthropic" }] }, ctx);
		await t.emit("agent_end", stop, { ...ctx, agent: { kind: "sub" } });
		t.advance(10_000);
		expect(shutdowns).toBe(1); // the pause was armed (a new agent_end replaces the pending check) and no usage limit held it
		expect(t.reported().state).not.toBe("usage_limit");
	} finally { t.restore(); }
});
