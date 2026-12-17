// A session's inbox: lines the loop writes for the main agent to read (omp/extensions/roundhouse.ts delivers them).
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { isObject } from "../config/load.ts";

// A person's answer to a live question (roundhouse answer): all four are strings.
export interface InboxAnswer { id: string; ask: string; text: string; until: string }

// The loop's messages to a running session: one JSON line {at, text} each in the run's inboxFile, which launch creates
// empty (ROUNDHOUSE_INBOX) and finalize removes, with the <inboxFile>.offset omp/extensions/roundhouse.ts keeps of what it delivered
// (readInbox), so each line reaches the agent once even across a relaunched omp. A person's answer to a live question is a
// line {at, answer: {id, ask, text, until}} (tellAnswer; roundhouse answer): omp/extensions/roundhouse.ts delivers it only while that
// question is still open and answers in <inboxFile>.answers, one receipt line {id, ok, why?} per answer (finalize removes it too).
// Best effort, never awaited: false when the file is gone (the run was finalized, or an older loop started it, with no
// inbox) or the write fails. It never creates the file, so a message to an ended run leaves nothing behind.
export function tell(file: string | null | undefined, text: string, at = Date.now()): boolean {
	return appendLine(file, { at: new Date(at).toISOString(), text });
}

export function tellAnswer(file: string | null | undefined, answer: InboxAnswer, at = Date.now()): boolean {
	return appendLine(file, { at: new Date(at).toISOString(), answer });
}

function appendLine(file: string | null | undefined, line: object): boolean {
	if (!file || !existsSync(file)) return false;
	try { appendFileSync(file, `${JSON.stringify(line)}\n`); return true; } catch { return false; }
}

// The messages and answers after byte offset in an inbox, and the offset past them: only complete lines (a line still being
// written is read next time), so a reader that keeps the offset delivers each once. A missing file has none.
// texts: [string]; answers: [{ id, ask, text, until }] (all four strings), each in file order.
export function readInbox(file: string, offset = 0): { texts: string[]; answers: InboxAnswer[]; offset: number } {
	let buf: Buffer;
	try { buf = readFileSync(file); } catch { return { texts: [], answers: [], offset }; }
	const end = buf.lastIndexOf(10) + 1;
	if (end <= offset) return { texts: [], answers: [], offset };
	const texts: string[] = [], answers: InboxAnswer[] = [];
	for (const line of buf.subarray(offset, end).toString().split("\n")) {
		try {
			const m: unknown = JSON.parse(line), a = isObject(m) ? m.answer : undefined;
			if (isObject(m) && typeof m.text === "string" && m.text) texts.push(m.text);
			else if (isObject(a) && typeof a.id === "string" && typeof a.ask === "string" && typeof a.text === "string" && typeof a.until === "string") answers.push({ id: a.id, ask: a.ask, text: a.text, until: a.until });
		} catch {} // blank or torn: nothing to deliver
	}
	return { texts, answers, offset: end };
}

// Why a live answer can't be delivered now, or null when it can: its deadline passed, that ask was answered already,
// a tool approval is pending (an answer is never an approval), no ask is running, or the running one isn't it.
export function answerRefusal(a: InboxAnswer, at: number, delivered: ReadonlySet<unknown>, approvalsPending: boolean, open: { id: unknown } | null): string | null {
	if (!(at <= Date.parse(a.until))) return "it came after its deadline";
	if (delivered.has(a.ask)) return "that question was already answered";
	if (approvalsPending) return "the agent is waiting for an approval, not a question";
	if (!open) return "it isn't asking anything now";
	return open.id !== a.ask ? "its question changed" : null;
}
