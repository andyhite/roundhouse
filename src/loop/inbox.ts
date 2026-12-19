// A session's inbox: lines the loop writes for the main agent to read (omp/extensions/roundhouse.ts delivers them).
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { isObject } from "../config/load.ts";
import { interactionRefusal, REFUSALS, type Waiting } from "./interaction.ts";

// A person's answer to a live question (roundhouse answer): all four are strings; generation, when given, is the run of the
// session's omp it was checked against (the state file's generation), and no other omp delivers it.
export interface InboxAnswer { id: string; ask: string; text: string; until: string; generation?: string }
// A person's message to the agent (roundhouse agent steer): id names its receipt; generation as for an answer.
export interface InboxSteer { id: string; text: string; generation?: string }

// The loop's messages to a running session: one JSON line {at, text} each in the run's inboxFile, which launch creates
// empty (ROUNDHOUSE_INBOX) and finalize removes, with the <inboxFile>.offset omp/extensions/roundhouse.ts keeps of what it delivered
// (readInbox), so each line reaches the agent once even across a relaunched omp. A person's answer to a live question is a
// line {at, answer: {id, ask, text, until}} (tellAnswer; roundhouse answer): omp/extensions/roundhouse.ts delivers it only while that
// question is still open and answers in <inboxFile>.answers, one receipt line {id, ok, why?} per answer (finalize removes it too).
// A person's steer is a line {at, steer: {id, text, generation?}} (tellSteer; roundhouse agent steer): delivered as a loop
// message is, and given a receipt in the same file once it is sent or refused.
// Best effort, never awaited: false when the file is gone (the run was finalized, or an older loop started it, with no
// inbox) or the write fails. It never creates the file, so a message to an ended run leaves nothing behind.
export function tell(file: string | null | undefined, text: string, at = Date.now()): boolean {
	return appendLine(file, { at: new Date(at).toISOString(), text });
}

export function tellAnswer(file: string | null | undefined, answer: InboxAnswer, at = Date.now()): boolean {
	return appendLine(file, { at: new Date(at).toISOString(), answer });
}

export function tellSteer(file: string | null | undefined, steer: InboxSteer, at = Date.now()): boolean {
	return appendLine(file, { at: new Date(at).toISOString(), steer });
}

function appendLine(file: string | null | undefined, line: object): boolean {
	if (!file || !existsSync(file)) return false;
	try { appendFileSync(file, `${JSON.stringify(line)}\n`); return true; } catch { return false; }
}

// The messages, answers and steers after byte offset in an inbox, and the offset past them: only complete lines (a line
// still being written is read next time), so a reader that keeps the offset delivers each once. A missing file has none.
// texts: [string]; answers: [{ id, ask, text, until, generation? }]; steers: [{ id, text, generation? }], each in file order.
export function readInbox(file: string, offset = 0): { texts: string[]; answers: InboxAnswer[]; steers: InboxSteer[]; offset: number } {
	let buf: Buffer;
	try { buf = readFileSync(file); } catch { return { texts: [], answers: [], steers: [], offset }; }
	const end = buf.lastIndexOf(10) + 1;
	if (end <= offset) return { texts: [], answers: [], steers: [], offset };
	const texts: string[] = [], answers: InboxAnswer[] = [], steers: InboxSteer[] = [];
	const gen = (o: Record<string, unknown>) => (typeof o.generation === "string" ? { generation: o.generation } : {});
	for (const line of buf.subarray(offset, end).toString().split("\n")) {
		try {
			const m: unknown = JSON.parse(line), a = isObject(m) ? m.answer : undefined, s = isObject(m) ? m.steer : undefined;
			if (isObject(m) && typeof m.text === "string" && m.text) texts.push(m.text);
			else if (isObject(a) && typeof a.id === "string" && typeof a.ask === "string" && typeof a.text === "string" && typeof a.until === "string") answers.push({ id: a.id, ask: a.ask, text: a.text, until: a.until, ...gen(a) });
			else if (isObject(s) && typeof s.id === "string" && typeof s.text === "string" && s.text) steers.push({ id: s.id, text: s.text, ...gen(s) });
		} catch {} // blank or torn: nothing to deliver
	}
	return { texts, answers, steers, offset: end };
}

// Why a line checked against one run of the session's omp can't go to this one (generation: this omp's), or null.
export const generationRefusal = (line: { generation?: string }, generation: string): string | null =>
	line.generation !== undefined && line.generation !== generation ? "it was for an earlier run of the session's omp" : null;

// Why a live answer can't be delivered now, or null when it can: it was for another run of the session's omp, its
// deadline passed, that ask was answered already, or what the session waits on doesn't take it (interactionRefusal: an
// approval is pending, no ask is running, or the running one isn't it).
export function answerRefusal(a: InboxAnswer, at: number, delivered: ReadonlySet<unknown>, waiting: Waiting, generation = ""): string | null {
	const other = generationRefusal(a, generation);
	if (other) return other;
	if (!(at <= Date.parse(a.until))) return "it came after its deadline";
	if (delivered.has(a.ask)) return "that question was already answered";
	const why = interactionRefusal({ kind: "answer", question: a.ask }, waiting);
	return why && REFUSALS[why];
}
