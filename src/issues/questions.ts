// A question left for a person: its shape, the problems a malformed one has, and the writes that store it.
import { createHash } from "node:crypto";
import { statusWrites } from "./status.ts";
import type { KataComment, KataIssue, KataShow } from "./status.ts";
import { isObject } from "../config/load.ts";

// The one shape of a question (questionProblems checks it, isQuestion narrows by it).
export interface Question { decision: string; options: { answer: string; consequence: string }[]; recommended: string; why: string; context?: string | null }
// The comment questionOf found, with the reason beside it.
export interface Asked extends KataComment { reason: KataComment | null }

// An issue waiting on you asks its newest comment that is neither yours nor roundhouse's (a session's question), with
// roundhouse's newest comment after it as reason: a loop escalation (limits, budget) says why it stopped there, beside
// the question that is still open. A question you already replied to is answered: roundhouse's newer comment, when
// there is one, is the question then. When your comment is the newest (an earlier reply went out but the hold
// stayed), the newest comment that isn't yours. Returns the comment, with reason (a comment or null), or null.
export function questionOf(comments: KataComment[], human: string): Asked | null {
	const last = (f: (c: KataComment) => boolean) => comments.findLastIndex(f);
	const yours = last((c) => c.author === human), real = last((c) => c.author !== human && c.author !== "roundhouse"), ours = last((c) => c.author === "roundhouse");
	const at = real > yours ? real : ours > yours ? ours : Math.max(real, ours);
	if (at < 0) return null;
	return { ...comments[at], reason: at === real && ours > real ? comments[ours] ?? null : null };
}

// Which hold a reply answers (shown: normalizeShow's): the issue; the newest session comment and the newest roundhouse
// comment, each by identity and text (questionOf's question and reason are always among them; kata edits a comment in
// place under the same uid, so the text is what tells an edited question apart; a new question or escalation always
// posts one; yours never count, so posting a reply keeps the hold); work.question (its at: the same words asked again
// are another hold), the attempt that held it (work.run), the hold's status, cause and attention, and why (attention_msg).
// 16 hex digits: roundhouse waiting lists it, roundhouse reply --hold refuses a reply typed against another.
export function holdOf(shown: KataShow, human: string): string {
	const m = shown.issue.metadata ?? {}, of = (c: KataComment | undefined) => (c ? [c.uid ?? c.id ?? null, c.author, c.created_at, c.body ?? null] : null);
	const parts = [shown.issue.uid ?? shown.issue.short_id,
		of(shown.comments.findLast((x) => x.author !== human && x.author !== "roundhouse")), of(shown.comments.findLast((x) => x.author === "roundhouse" && x.author !== human)),
		...["work.question", "work.run", "work.status", "work.status_reason", "work.attention", "work.attention_msg"].map((k) => m[k] ?? null)];
	return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16);
}

// The one shape of a question a session leaves for a person: the handoff tool's `question`, stored as work.question
// (with by, the role, and at, when it was asked) and posted as questionText. decision: one sentence a person who hasn't
// read the issue understands; options: 2 to 4 { answer, consequence }, one line each; recommended: one option's answer;
// why: that recommendation, in one line; context: at most CONTEXT_LINES lines, optional. Its problems, [] when it fits.
const CONTEXT_LINES = 5;

export function questionProblems(q: unknown): string[] {
	const line = (s: unknown, max: number) => typeof s === "string" && s.trim() !== "" && !s.includes("\n") && s.length <= max;
	if (!isObject(q)) return ["question must be an object"];
	const bad: string[] = [];
	if (!line(q.decision, 300)) bad.push("question.decision must be one sentence on one line (at most 300 characters)");
	const options: unknown[] = Array.isArray(q.options) ? q.options : [];
	const field = (o: unknown, k: string) => (isObject(o) ? o[k] : undefined);
	if (options.length < 2 || options.length > 4) bad.push("question.options must hold 2 to 4 options");
	for (const [n, o] of options.entries()) {
		if (!line(field(o, "answer"), 120)) bad.push(`question.options[${n}].answer must be one line (at most 120 characters)`);
		if (!line(field(o, "consequence"), 200)) bad.push(`question.options[${n}].consequence must be one line (at most 200 characters)`);
	}
	if (new Set(options.map((o) => field(o, "answer"))).size !== options.length) bad.push("question.options must each have a different answer");
	if (!options.some((o) => field(o, "answer") === q.recommended)) bad.push("question.recommended must be one option's answer, exactly");
	if (!line(q.why, 200)) bad.push("question.why must say why it is recommended in one line (at most 200 characters)");
	if (q.context != null && (typeof q.context !== "string" || q.context.trim().split("\n").length > CONTEXT_LINES || q.context.length > 800)) bad.push(`question.context must be at most ${CONTEXT_LINES} lines (800 characters)`);
	return bad;
}

// questionProblems found none, so q has the shape.
export const isQuestion = (q: unknown): q is Question => questionProblems(q).length === 0;
// The readable comment of a question (questionProblems' shape).
function questionText(q: Question) {
	return [`Decision: ${q.decision}`, q.options.map((o, n) => `${n + 1}. ${o.answer}: ${o.consequence}`).join("\n"),
		`Recommended: ${q.recommended}. ${q.why}`, ...(q.context?.trim() ? [q.context.trim()] : []),
		"Reply with one of these answers, or your own."].join("\n\n");
}

// An issue's work.question, when it is the question waiting on you: it fits the shape and questionOf's question is
// its comment (by its author, posted no earlier than at, less a second of the timestamps' rounding), not an older or a
// newer one. Returns { decision, options, recommended, why, context } or null.
export function storedQuestion(issue: KataIssue | undefined, asked: Asked | null | undefined): Question | null {
	let q: unknown = issue?.metadata?.["work.question"];
	if (typeof q === "string") try { q = JSON.parse(q); } catch { return null; }
	const by = isObject(q) ? q.by : undefined, at = isObject(q) ? q.at : undefined;
	const reason = asked?.reason;
	if (by === "roundhouse" && asked?.author !== "roundhouse" && reason?.author === "roundhouse") asked = { ...reason, reason: null }; // roundhouse sync's question: questionOf gives it as the reason beside an older session comment
	if (!isQuestion(q) || !asked || (asked.author === "roundhouse" && by !== "roundhouse") || (by && asked.author !== by)) return null;
	if (typeof at === "string" && at && !(Date.parse(asked.created_at ?? "") >= Date.parse(at) - 1000)) return null;
	return { decision: q.decision, options: q.options.map(({ answer, consequence }) => ({ answer, consequence })), recommended: q.recommended, why: q.why, context: q.context ?? null };
}

// The kata writes that leave a question (questionProblems' shape, already checked) on issue id (row: as read): work.question
// with by (role) and at (now), its questionText as a comment, and the issue blocked by role, returning to before (else
// where its claim would release it), with attention and reason when given (statusWrites), its cause question, and
// returned: the rejected cause it returns to (an evaluator's failing handoff that asks).
export function questionWrites(role: string, id: string, question: Question, row: unknown, now: string, { before = null, attention = null, reason = null, returned = null }: { before?: string | null; attention?: string | null; reason?: string | null; returned?: string | null } = {}): string[][] {
	const { decision, options, recommended, why, context = null } = question;
	const q = { decision, options: options.map(({ answer, consequence }) => ({ answer, consequence })), recommended, why, context, by: role, at: now };
	// ponytail: a retry after the comment went out but the label didn't posts the comment again; kata has no idempotent comment
	return [["meta", "set", id, "work.question", JSON.stringify(q), "--json-value"], ["comment", id, "-m", questionText(q)], ...statusWrites(id, row, undefined, "blocked", { by: role, before, attention, reason, cause: "question", returned })];
}
