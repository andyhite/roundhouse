// omp/internal/session.ts's live answers: the state file's ask, and delivery of an inbox answer only to the question still open.
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tellAnswer, tellSteer } from "../../../src/loop/inbox.ts";
import { registerSession } from "../../../omp/internal/session.ts";

// One omp process: the extension's factory on a fake pi, its session_start (the poll is captured, run by hand) and an
// emit that calls every handler of an event as omp does. A second `process` on the same dir shares the module (as a
// subagent's copy in omp does) or is a relaunch.
function omp(dir, { sub = false } = {}) {
	const saved = { ...process.env }, handlers = {}, sent = [];
	for (const k of Object.keys(process.env)) if (/^(ROUNDHOUSE_|KATA_)/.test(k)) delete process.env[k];
	Object.assign(process.env, { ROUNDHOUSE_INBOX: join(dir, "inbox.jsonl"), ROUNDHOUSE_STATE: join(dir, "state.json") });
	let poll;
	try {
		registerSession({ on: (n, fn) => (handlers[n] ??= []).push(fn), sendUserMessage: (text, opts) => sent.push({ text, opts }), exec: async () => ({ code: 1, stdout: "" }) });
	} finally { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); }
	const ctx = { agent: { kind: sub ? "sub" : "main" }, setInterval: (fn) => { poll = fn; }, setTimeout: () => 0, clearTimer() {}, sessionManager: { getSessionId: () => "s", getSessionFile: () => "f" }, isIdle: () => false, hasPendingMessages: () => false, shutdown() {} };
	const emit = (name, event) => { for (const h of handlers[name] ?? []) h(event, ctx); };
	emit("session_start", {});
	return {
		sent, emit, poll: () => poll(),
		ask: (id) => emit("tool_execution_start", { toolCallId: id, toolName: "ask", args: {} }),
		answered: (id) => emit("tool_execution_end", { toolCallId: id }),
		state: () => JSON.parse(readFileSync(join(dir, "state.json"), "utf8")),
	};
}
const fixture = () => {
	const dir = mkdtempSync(join(tmpdir(), "roundhouse-answer-"));
	writeFileSync(join(dir, "inbox.jsonl"), "");
	const inbox = join(dir, "inbox.jsonl");
	const answer = (id, ask, text = "yes", over = {}) => tellAnswer(inbox, { id, ask, text, until: new Date(Date.now() + 10_000).toISOString(), ...over });
	const receipts = () => (existsSync(`${inbox}.answers`) ? readFileSync(`${inbox}.answers`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
	return { dir, inbox, answer, receipts, done: () => rmSync(dir, { recursive: true, force: true }) };
};

test("the state file names the open ask while the main agent's ask tool runs, and drops it after", () => {
	const f = fixture();
	try {
		const o = omp(f.dir);
		o.emit("agent_start", {});
		expect(o.state().ask).toBeUndefined();
		o.ask("c1");
		expect(o.state()).toMatchObject({ state: "waiting_input", ask: { id: "c1" } });
		expect(typeof o.state().ask.since).toBe("string");
		o.ask("c2"); // the oldest running ask is the open one
		expect(o.state().ask.id).toBe("c1");
		o.answered("c1");
		expect(o.state().ask.id).toBe("c2");
		o.answered("c2");
		expect(o.state()).toMatchObject({ state: "working" });
		expect(o.state().ask).toBeUndefined();
	} finally { f.done(); }
});

test("an answer for the open ask is delivered once, as a steer, with an ok receipt; a second answer to it is refused", () => {
	const f = fixture();
	try {
		const o = omp(f.dir);
		o.ask("c1");
		f.answer("a1", "c1", "go ahead");
		o.poll();
		expect(o.sent).toEqual([{ text: "go ahead", opts: { deliverAs: "steer" } }]);
		expect(f.receipts()).toEqual([{ id: "a1", ok: true }]);
		f.answer("a2", "c1", "again"); // the tool hasn't ended yet: still the same ask
		o.poll();
		o.poll(); // nothing new in the inbox: nothing again
		expect(o.sent).toHaveLength(1);
		expect(f.receipts()[1]).toEqual({ id: "a2", ok: false, why: "that question was already answered" });
	} finally { f.done(); }
});

test("an answer is refused when its question changed, none is open, or the deadline passed; nothing is sent", () => {
	const f = fixture();
	try {
		const o = omp(f.dir);
		f.answer("a1", "c1"); // nothing asks
		o.poll();
		o.ask("c2"); // a new question with the same last message: only the ask id tells
		f.answer("a2", "c1");
		o.poll();
		f.answer("a3", "c2", "late", { until: new Date(Date.now() - 1).toISOString() });
		o.poll();
		expect(o.sent).toEqual([]);
		expect(f.receipts()).toEqual([{ id: "a1", ok: false, why: "it isn't asking anything now" }, { id: "a2", ok: false, why: "its question changed" }, { id: "a3", ok: false, why: "it came after its deadline" }]);
	} finally { f.done(); }
});

test("an ask that turns into an approval is refused, the main agent's or a subagent's, with no last message involved; never delivered later", () => {
	const f = fixture();
	try {
		const o = omp(f.dir), sub = omp(f.dir, { sub: true });
		o.ask("c1");
		o.emit("tool_approval_requested", { approvalId: "p1" });
		expect(o.state().state).toBe("waiting_approval");
		f.answer("a1", "c1");
		o.poll();
		o.emit("tool_approval_resolved", { approvalId: "p1" });
		o.poll();
		expect(o.sent).toEqual([]);
		// a subagent's approval, in the same process, blocks it too
		sub.emit("tool_approval_requested", { approvalId: "p2" });
		f.answer("a2", "c1");
		o.poll();
		sub.emit("tool_approval_resolved", { approvalId: "p2" });
		expect(o.sent).toEqual([]);
		expect(f.receipts().map((r) => r.why)).toEqual(["the agent is waiting for an approval, not a question", "the agent is waiting for an approval, not a question"]);
		// resolved, the question still open: a fresh answer goes through
		f.answer("a3", "c1");
		o.poll();
		expect(o.sent).toHaveLength(1);
		expect(f.receipts()[2]).toEqual({ id: "a3", ok: true });
	} finally { f.done(); }
});

test("a loop message is never an answer or an approval: held while an ask is open or an approval pending, sent once neither is", () => {
	const f = fixture();
	try {
		const o = omp(f.dir);
		const text = (t) => writeFileSync(f.inbox, `${readFileSync(f.inbox, "utf8")}${JSON.stringify({ at: new Date().toISOString(), text: t })}\n`);
		o.ask("c1");
		text("budget: stop here");
		f.answer("a1", "c1", "b");
		o.poll();
		// the answer goes to the question; the message waits: omp would take it into the ask, which then took no answer
		expect(o.sent).toEqual([{ text: "b", opts: { deliverAs: "steer" } }]);
		o.poll();
		expect(o.sent).toHaveLength(1);
		o.answered("c1");
		o.emit("tool_approval_requested", { approvalId: "p1" });
		o.poll();
		expect(o.sent).toHaveLength(1); // a pending approval holds it too
		o.emit("tool_approval_resolved", { approvalId: "p1" });
		o.poll();
		expect(o.sent).toEqual([{ text: "b", opts: { deliverAs: "steer" } }, { text: "budget: stop here", opts: { attribution: "agent" } }]);
		o.poll();
		expect(o.sent).toHaveLength(2);
	} finally { f.done(); }
});

test("a relaunched omp delivers nothing it delivered before, and an answer read by a fresh process is refused", () => {
	const f = fixture();
	try {
		const first = omp(f.dir);
		first.ask("c1");
		f.answer("a1", "c1");
		first.poll();
		expect(first.sent).toHaveLength(1);
		// Tern restarts the tab: the same inbox and its offset; the tool map is empty, so even a new answer for that ask id is refused
		const again = omp(f.dir);
		again.poll();
		expect(again.sent).toEqual([]);
		expect(f.receipts()).toHaveLength(1);
		f.answer("a2", "c1");
		again.poll();
		expect(again.sent).toEqual([]);
		expect(f.receipts()[1]).toEqual({ id: "a2", ok: false, why: "it isn't asking anything now" });
		// without the offset a fresh process reads the old answers again: refused, not delivered
		rmSync(`${f.inbox}.offset`);
		const fresh = omp(f.dir);
		fresh.poll();
		expect(fresh.sent).toEqual([]);
	} finally { f.done(); }
});

test("simultaneous native and CLI answers: whichever lands first answers, the other is refused, nothing goes twice", () => {
	const f = fixture();
	try {
		// the person answers in the native pane first: the ask ends before omp reads the CLI's line
		const o = omp(f.dir);
		o.ask("c1");
		f.answer("a1", "c1", "from the CLI");
		o.answered("c1");
		o.poll();
		expect(o.sent).toEqual([]);
		expect(f.receipts()).toEqual([{ id: "a1", ok: false, why: "it isn't asking anything now" }]);
		// the CLI's answer lands first: delivered once; a second CLI answer, raced in before the ask ended, is refused
		o.ask("c2");
		f.answer("a2", "c2", "first");
		f.answer("a3", "c2", "second");
		o.poll();
		expect(o.sent).toEqual([{ text: "first", opts: { deliverAs: "steer" } }]);
		expect(f.receipts().slice(1)).toEqual([{ id: "a2", ok: true }, { id: "a3", ok: false, why: "that question was already answered" }]);
	} finally { f.done(); }
});

test("the state file names this omp's generation; an answer or steer checked against another is refused with a receipt, never sent", () => {
	const f = fixture();
	try {
		const old = omp(f.dir);
		old.emit("agent_start", {});
		const was = old.state().generation;
		expect(typeof was).toBe("string");
		const o = omp(f.dir); // a relaunch: another generation
		o.emit("agent_start", {});
		const now = o.state().generation;
		expect(now).not.toBe(was);
		o.ask("c1");
		f.answer("a1", "c1", "stale", { generation: was });
		tellSteer(f.inbox, { id: "s1", text: "stale steer", generation: was });
		o.poll();
		o.answered("c1");
		o.poll();
		expect(o.sent).toEqual([]);
		expect(f.receipts()).toEqual([{ id: "s1", ok: false, why: "it was for an earlier run of the session's omp" }, { id: "a1", ok: false, why: "it was for an earlier run of the session's omp" }]);
	} finally { f.done(); }
});

test("a person's steer is held while a question is open, then sent as their own message with an ok receipt", () => {
	const f = fixture();
	try {
		const o = omp(f.dir);
		o.emit("agent_start", {});
		const generation = o.state().generation;
		o.ask("c1");
		tellSteer(f.inbox, { id: "s1", text: "check the docs too", generation });
		o.poll();
		expect(o.sent).toEqual([]);
		expect(f.receipts()).toEqual([]);
		o.answered("c1");
		o.poll();
		expect(o.sent).toEqual([{ text: "check the docs too", opts: undefined }]);
		expect(f.receipts()).toEqual([{ id: "s1", ok: true }]);
	} finally { f.done(); }
});
