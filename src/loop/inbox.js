// A session's inbox: lines the loop writes for the main agent to read (omp/extensions/one-shot.js delivers them).
import { appendFileSync, existsSync, readFileSync } from "node:fs";

// The loop's messages to a running session: one JSON line {at, text} each in the run's inboxFile, which launch creates
// empty (ROUNDHOUSE_INBOX) and finalize removes, with the <inboxFile>.offset omp/extensions/one-shot.js keeps of what it delivered
// (readInbox), so each line reaches the agent once even across a relaunched omp. A person's answer to a live question is a
// line {at, answer: {id, ask, text, until}} (tellAnswer; roundhouse answer): omp/extensions/one-shot.js delivers it only while that
// question is still open and answers in <inboxFile>.answers, one receipt line {id, ok, why?} per answer (finalize removes it too).
// Best effort, never awaited: false when the file is gone (the run was finalized, or an older loop started it, with no
// inbox) or the write fails. It never creates the file, so a message to an ended run leaves nothing behind.
export function tell(file, text, at = Date.now()) {
	return appendLine(file, { at: new Date(at).toISOString(), text });
}

export function tellAnswer(file, answer, at = Date.now()) {
	return appendLine(file, { at: new Date(at).toISOString(), answer });
}

function appendLine(file, line) {
	if (!file || !existsSync(file)) return false;
	try { appendFileSync(file, `${JSON.stringify(line)}\n`); return true; } catch { return false; }
}

// The messages and answers after byte offset in an inbox, and the offset past them: only complete lines (a line still being
// written is read next time), so a reader that keeps the offset delivers each once. A missing file has none.
// texts: [string]; answers: [{ id, ask, text, until }] (all four strings), each in file order.
export function readInbox(file, offset = 0) {
	let buf;
	try { buf = readFileSync(file); } catch { return { texts: [], answers: [], offset }; }
	const end = buf.lastIndexOf(10) + 1;
	if (end <= offset) return { texts: [], answers: [], offset };
	const texts = [], answers = [];
	for (const line of buf.subarray(offset, end).toString().split("\n")) {
		try {
			const m = JSON.parse(line), a = m?.answer;
			if (typeof m?.text === "string" && m.text) texts.push(m.text);
			else if ([a?.id, a?.ask, a?.text, a?.until].every((v) => typeof v === "string")) answers.push({ id: a.id, ask: a.ask, text: a.text, until: a.until });
		} catch {} // blank or torn: nothing to deliver
	}
	return { texts, answers, offset: end };
}
