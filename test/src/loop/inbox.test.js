// loop/inbox.js: the session inbox (tell, tellAnswer, tellSteer, readInbox).
import { describe, expect } from "bun:test";
import * as fs from "node:fs";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readInbox, tell, tellAnswer, tellSteer } from "../../../src/loop/inbox.ts";
import { concurrent as test, scratchDir } from "../../support/loop-fixture.js";

const tmp = () => scratchDir("roundhouse-core-");

describe("session inbox", () => {
	test("each complete line is read once across polls; a line still being written waits for its newline; a missing file is never made", () => {
		const f = join(tmp(), "r.inbox.jsonl");
		expect(tell(f, "nobody")).toBe(false);
		expect(existsSync(f)).toBe(false);
		writeFileSync(f, "");
		expect(tell(f, "one\ntwo lines")).toBe(true);
		let got = readInbox(f);
		expect(got.texts).toEqual(["one\ntwo lines"]);
		expect(readInbox(f, got.offset)).toEqual({ texts: [], answers: [], steers: [], offset: got.offset });
		fs.appendFileSync(f, '{"text":"thr');
		const torn = readInbox(f, got.offset);
		expect(torn).toEqual({ texts: [], answers: [], steers: [], offset: got.offset });
		fs.appendFileSync(f, 'ee"}\n');
		tell(f, "four");
		got = readInbox(f, torn.offset);
		expect(got.texts).toEqual(["three", "four"]);
		expect(readInbox(join(tmp(), "gone"), 7)).toEqual({ texts: [], answers: [], steers: [], offset: 7 });
		// an answer line comes back apart from the texts, all four fields or nothing
		const a = { id: "a1", ask: "call-1", text: "yes", until: "2026-01-01T00:00:10.000Z" };
		expect(tellAnswer(f, a)).toBe(true);
		fs.appendFileSync(f, `${JSON.stringify({ answer: { id: "bad", ask: "x" } })}\n`);
		expect(tellAnswer(join(tmp(), "gone"), a)).toBe(false);
		const answered = readInbox(f, got.offset);
		expect(answered.answers).toEqual([a]);
		expect(answered.texts).toEqual([]);
		// a person's steer comes back apart too, with its id and generation; one without an id or text is nothing
		const s = { id: "s1", text: "look at the tests first", generation: "g1" };
		expect(tellSteer(f, s)).toBe(true);
		fs.appendFileSync(f, `${JSON.stringify({ steer: { text: "no id" } })}\n`);
		const steered = readInbox(f, answered.offset);
		expect(steered).toEqual({ texts: [], answers: [], steers: [s], offset: steered.offset });
	});
	test("a relaunched omp of the same run delivers only lines its earlier process didn't", async () => {
		const f = join(tmp(), "r.inbox.jsonl");
		writeFileSync(f, "");
		tell(f, "one");
		tell(f, "hand off now");
		const { registerSession } = await import("../../../omp/internal/session.ts");
		const start = () => { // one omp process: the extension's factory, its session_start, its poll on a manual clock
			const saved = { ...process.env }, handlers = {}, sent = [];
			let poll;
			for (const k of Object.keys(process.env)) if (/^(ROUNDHOUSE_|KATA_)/.test(k)) delete process.env[k]; // none of this session's files
			process.env.ROUNDHOUSE_INBOX = f;
			try {
				registerSession({ on: (name, fn) => (handlers[name] ??= []).push(fn), sendUserMessage: (text) => sent.push(text) });
				for (const h of handlers.session_start) h({}, { agent: { kind: "main" }, setInterval: (fn) => { poll = fn; } });
			} finally { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); }
			return { sent, poll: () => poll() };
		};
		const first = start();
		first.poll();
		expect(first.sent).toEqual(["one", "hand off now"]);
		const again = start();
		again.poll();
		expect(again.sent).toEqual([]);
		tell(f, "three");
		again.poll();
		again.poll();
		expect(again.sent).toEqual(["three"]);
	});
});
