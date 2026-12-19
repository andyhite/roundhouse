// The omp harness's event mapping (src/integrations/omp-events.ts) replayed on recorded sessions: real omp 19.8.2 with the
// managed extension, native (in a terminal, as a Tern tab runs it) and headless (--mode rpc-ui), recorded by
// `bun test/integration/transport-probe.js --record=<dir> --modes=native,rpc-ui <scenario…>` (scripted model, temp HOME;
// see its header) and kept in omp-recordings/<scenario>.<mode>.jsonl. Both modes map into the one contract of
// src/loop/session-events.ts, and src/loop/interaction.ts decides on what it folds to.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { makeOmpObserver, SOURCES } from "../../../src/integrations/omp-events.ts";
import { emptyView, foldEvents, waitingOf } from "../../../src/loop/session-events.ts";
import { interactionRefusal, REFUSALS } from "../../../src/loop/interaction.ts";

const DIR = join(import.meta.dir, "omp-recordings");
const KINDS = new Set(["started", "exited", "activity", "tool", "question", "permission", "retry", "usage_limit", "usage"]);

// A recording replayed: per run (an attempt), its lines, and with each line the events it mapped to and all so far.
function replay(file) {
	const mode = file.includes(".native.") ? "native" : "rpc-ui";
	const runs = new Map();
	for (const l of readFileSync(join(DIR, file), "utf8").split("\n").filter(Boolean).map((x) => JSON.parse(x))) {
		if (!runs.has(l.run)) runs.set(l.run, { mode, observe: makeOmpObserver({ checkout: "probe", attempt: l.run, mode }), events: [], steps: [] });
		const r = runs.get(l.run), at = new Date(l.t).toISOString();
		const o = l.src === "launch" ? { src: "launch", resume: l.resume, at } : l.src === "exit" ? { src: "exit", code: l.code, at }
			: l.src === "frame" ? { src: "frame", frame: l.frame, at } : l.src === "state" ? { src: "state", state: l.state, at } : null;
		const mapped = o ? r.observe(o) : [];
		r.events.push(...mapped);
		r.steps.push({ line: l, mapped, upTo: r.events.length });
	}
	return [...runs.values()].map((r) => ({ ...r, view: foldEvents(emptyView(), r.events), viewAt: (pred) => foldEvents(emptyView(), r.events.slice(0, r.steps.find((s) => pred(s.line)).upTo)) }));
}
const only = (file) => { const runs = replay(file); expect(runs).toHaveLength(1); return runs[0]; };
const assistantCost = (entries) => entries.filter((e) => e.message?.role === "assistant").reduce((n, e) => n + (e.message.usage?.cost?.total ?? 0), 0);
const transcripts = (r) => r.steps.filter((s) => s.line.src === "transcript").map((s) => s.line);
const lastState = (r) => r.steps.filter((s) => s.line.src === "state").at(-1)?.line.state;
const near = (a, b) => expect(Math.abs(a - b)).toBeLessThan(1e-9);
const files = readdirSync(DIR).filter((f) => f.endsWith(".jsonl")).sort();

test("every recorded case, native and headless, maps into the one event contract, numbered by launch", () => {
	expect(files.filter((f) => f.includes(".native.")).length).toBeGreaterThanOrEqual(6);
	expect(files.filter((f) => f.includes(".rpc-ui.")).length).toBeGreaterThanOrEqual(7);
	for (const file of files) for (const r of replay(file)) {
		const launches = r.steps.filter((s) => s.line.src === "launch").length;
		expect(new Set(r.events.map((e) => e.generation)).size).toBe(launches);
		for (const e of r.events) {
			expect(KINDS.has(e.kind)).toBe(true);
			expect(e.checkout).toBe("probe");
			expect(Number.isNaN(Date.parse(e.at))).toBe(false);
		}
		for (let i = 1; i < r.events.length; i++) {
			const [a, b] = [r.events[i - 1], r.events[i]];
			expect(b.generation > a.generation || (b.generation === a.generation && b.seq > a.seq)).toBe(true);
		}
		// each launch starts, and once the last one exited nothing is left running or waiting on a person
		expect(r.events.filter((e) => e.kind === "started")).toHaveLength(launches);
		if (r.steps.findLastIndex((s) => s.line.src === "exit") > r.steps.findLastIndex((s) => s.line.src === "launch")) {
			expect(r.view.running).toBe(false);
			expect(r.view.questions).toEqual([]);
			expect(r.view.permissions).toEqual([]);
		}
	}
});

test("a reconnect replays nothing twice: the journal sent again folds to the same view", () => {
	for (const file of files) for (const r of replay(file)) expect(foldEvents(r.view, r.events)).toEqual(r.view);
});

test("headless questions carry the id the state file and `roundhouse answer` use, and both modes open and close them", () => {
	for (const scenario of ["ask", "asktext", "askperm"]) {
		const h = only(`${scenario}.rpc-ui.jsonl`), n = only(`${scenario}.native.jsonl`);
		const fromFrames = new Set(h.events.filter((e) => e.kind === "question").map((e) => e.request));
		const fromState = new Set(h.steps.filter((s) => s.line.src === "state" && s.line.state.ask).map((s) => s.line.state.ask.id));
		expect(fromFrames.size).toBeGreaterThan(0);
		expect([...fromState].every((id) => fromFrames.has(id))).toBe(true);
		for (const r of [h, n]) {
			const opened = r.events.filter((e) => e.kind === "question" && e.phase === "opened").map((e) => e.request);
			const resolved = r.events.filter((e) => e.kind === "question" && e.phase === "resolved").map((e) => e.request);
			expect(opened.length).toBeGreaterThan(0);
			expect(resolved.sort()).toEqual(opened.sort());
		}
	}
});

test("an answer goes only to the open question: the recorded receipts are what the interaction rule decides on the folded view", () => {
	for (const mode of ["native", "rpc-ui"]) {
		const r = only(`ask.${mode}.jsonl`);
		const first = r.steps.find((s) => s.line.src === "inbox" && s.line.line.answer).line.line.answer;
		const view = r.viewAt((l) => l.src === "inbox" && l.line.answer?.id === first.id);
		expect(interactionRefusal({ kind: "answer", question: first.ask }, waitingOf(view))).toBeNull();
		expect(r.steps.find((s) => s.line.src === "receipt" && s.line.receipt.id === first.id).line.receipt).toEqual({ id: first.id, ok: true });
	}
});

test("a question and a permission pending at once: an answer, a steer and the question's id are each refused, in both modes", () => {
	for (const mode of ["native", "rpc-ui"]) {
		const r = only(`askperm.${mode}.jsonl`);
		const a = r.steps.find((s) => s.line.src === "inbox").line.line.answer;
		const view = r.viewAt((l) => l.src === "inbox");
		expect(view.questions).toEqual([a.ask]);
		expect(view.permissions).toHaveLength(1);
		const w = waitingOf(view);
		const why = interactionRefusal({ kind: "answer", question: a.ask }, w);
		expect(why).toBe("approval-pending");
		// the extension refused it in the recording with the rule's own words
		expect(r.steps.find((s) => s.line.src === "receipt").line.receipt).toEqual({ id: a.id, ok: false, why: REFUSALS[why] });
		expect(interactionRefusal({ kind: "steer" }, w)).toBe("approval-pending");
		expect(interactionRefusal({ kind: "permission", request: a.ask }, w)).toBe("approval-changed");
		expect(interactionRefusal({ kind: "reply", hold: a.ask }, w)).toBe("not-held");
		if (mode === "rpc-ui") {
			// headless, the permission is named: the approval dialog's request, which a person may answer through the transport
			const select = r.steps.find((s) => s.line.frame?.method === "select" && s.line.frame.approval).line.frame;
			expect(view.permissions).toEqual([select.id]);
			expect(interactionRefusal({ kind: "permission", request: select.id }, w)).toBeNull();
		} else expect(view.permissions).toEqual([null]); // natively it is answered in its pane, nowhere else
	}
});

test("a loop message while a question is open is held, not taken as its answer; the answer then ends the ask", () => {
	for (const mode of ["native", "rpc-ui"]) {
		const r = only(`asktext.${mode}.jsonl`);
		const view = r.viewAt((l) => l.src === "inbox" && l.line.text);
		expect(view.questions).toHaveLength(1);
		expect(interactionRefusal({ kind: "steer" }, waitingOf(view))).toBe("question-open");
		const answer = r.steps.find((s) => s.line.src === "inbox" && s.line.line.answer).line.line.answer;
		expect(answer.ask).toBe(view.questions[0]);
		expect(r.steps.find((s) => s.line.src === "receipt").line.receipt).toEqual({ id: answer.id, ok: true });
		const resolvedAt = r.events.findIndex((e) => e.kind === "question" && e.phase === "resolved" && e.request === answer.ask);
		expect(resolvedAt).toBeGreaterThanOrEqual(r.steps.find((s) => s.line.src === "inbox" && s.line.line.answer).upTo);
	}
});

test("restored history does not inflate cost: a relaunch on the same session adds nothing, natively and headless", () => {
	for (const mode of ["native", "rpc-ui"]) {
		const runs = replay(`recovery.${mode}.jsonl`);
		expect(runs).toHaveLength(2); // the transport lost by EOF, then by SIGKILL
		for (const r of runs) {
			const resumed = r.events.find((e) => e.kind === "started" && e.resumed);
			expect(resumed).toBeDefined();
			expect(r.events.filter((e) => e.kind === "usage" && e.generation >= resumed.generation)).toEqual([]);
			const [main] = transcripts(r).filter((t) => t.file === "main");
			near(r.view.cost, assistantCost(main.entries)); // each message once, not again for the reopened transcript
			near(r.view.cost, lastState(r).cost);
			expect(r.view.costUnknown).toBe(false);
			if (mode === "rpc-ui") {
				// the relaunch's get_messages hands back the restored transcript, usage and all: never counted
				const restored = r.steps.find((s) => s.line.frame?.command === "get_messages").line.frame.data.messages;
				expect(assistantCost(restored.map((message) => ({ message })))).toBeGreaterThan(0);
			}
		}
	}
});

// A state file's cost samples replayed in one attempt, in a mode: each a total, undefined for a file with no cost, or
// "resume" for a relaunch on the same session. → the usage events and the folded view.
function samples(mode, totals) {
	const observe = makeOmpObserver({ checkout: "probe", attempt: "a1", mode });
	const at = new Date(0).toISOString();
	const events = [...observe({ src: "launch", resume: false, at })];
	for (const t of totals) events.push(...observe(t === "resume" ? { src: "launch", resume: true, at } : { src: "state", state: t === undefined ? { state: "working" } : { state: "working", cost: t }, at }));
	return { usage: events.filter((e) => e.kind === "usage").map((e) => e.cost), events, view: foldEvents(emptyView(), events) };
}

test("a missing or lower cost sample is unknown spend, never counted again when the total comes back", () => {
	for (const mode of ["native", "rpc-ui"]) {
		const cases = [
			// [samples, usage events, folded cost, cost unknown, highest proven total]
			[[5, undefined, 5], [5, null], 5, true, 5], // missing field, then the same total
			[[5, 3, 5], [5, null], 5, true, 5], // regression, then the same total
			[[5, undefined, 3, 8], [5, null, 3], 8, true, 8], // recovery past the prior high counts only the excess
			[[5, 3, 4, 2, 9], [5, null, 4], 9, true, 9],
			[[5, "resume", 5, 7], [5, 2], 7, false, 7], // an unchanged resume restores the total: nothing fresh
			[[2, 2, 2.5], [2, 0.5], 2.5, false, 2.5],
		];
		for (const [totals, usage, cost, unknown, proven] of cases) {
			const r = samples(mode, totals);
			expect(r.usage).toEqual(usage);
			expect(r.view.cost).toBe(cost);
			expect(r.view.costUnknown).toBe(unknown);
			expect(r.view.cost).toBeLessThanOrEqual(proven);
			// the journal sent again (a reconnect) and replayed with duplicates adds nothing
			expect(foldEvents(r.view, r.events)).toEqual(r.view);
			expect(foldEvents(emptyView(), r.events.flatMap((e) => [e, e]))).toEqual(r.view);
		}
	}
});

test("usage comes from the extension's state file in both modes: only it carries a subagent's spend", () => {
	expect(SOURCES.native.usage).toBe("state");
	expect(SOURCES["rpc-ui"].usage).toBe("state");
	for (const mode of ["native", "rpc-ui"]) {
		const r = only(`subagent.${mode}.jsonl`);
		const all = transcripts(r).reduce((n, t) => n + assistantCost(t.entries), 0);
		expect(transcripts(r).some((t) => t.file !== "main")).toBe(true);
		near(r.view.cost, all);
		if (mode === "rpc-ui") {
			const framed = r.steps.filter((s) => s.line.frame?.type === "message_end" && s.line.frame.message?.role === "assistant").reduce((n, s) => n + (s.line.frame.message.usage?.cost?.total ?? 0), 0);
			expect(framed).toBeLessThan(all); // the frames miss the subagent: they can't own usage
		}
	}
});

test("retries and the usage-limit hold read the same in both modes", () => {
	const seq = (r) => r.events.filter((e) => e.kind === "retry" || e.kind === "usage_limit").map((e) => `${e.kind} ${e.phase}`);
	const native = only("limits.native.jsonl"), headless = only("limits.rpc-ui.jsonl");
	expect(seq(native)).toEqual(["retry started", "retry ended", "usage_limit held", "usage_limit lifted"]);
	expect(seq(headless)).toEqual(seq(native));
	const held = native.events.find((e) => e.kind === "usage_limit" && e.phase === "held");
	expect(Number.isNaN(Date.parse(held.resetsAt))).toBe(false);
});

test("a headless permission is requested by its dialog and resolved when its tool call ends; no state file leaves spend unreported", () => {
	const r = only("permission.rpc-ui.jsonl");
	const p = r.events.filter((e) => e.kind === "permission");
	expect(p.map((e) => e.phase)).toEqual(["requested", "resolved"]);
	expect(p[0].request).toBe(r.steps.find((s) => s.line.frame?.approval).line.frame.id);
	expect(r.view.cost).toBeNull();
	expect(r.view.outcome).toBe("finished");
});

test("an exit in a turn or with a signal is uncertain; one after the turn ended is finished", () => {
	const r = replay("recovery.rpc-ui.jsonl");
	const exits = r.flatMap((x) => x.events.filter((e) => e.kind === "exited").map((e) => [e.code, e.outcome]));
	expect(exits).toEqual([[0, "finished"], [0, "finished"], [137, "uncertain"], [0, "finished"]]);
	const native = only("cancel.native.jsonl").events.filter((e) => e.kind === "exited");
	expect(native.map((e) => e.outcome)).toEqual(["uncertain"]); // the terminal closed under it: exit 129
});
