// The Project page's Queue, Runs and Needs you as data (no OpenTUI), from the Project scope's view: ShellIssues' queue,
// runs and boost (src/tower/issues.ts, runs.ts) and ShellNeeds (src/tower/needs.ts), which the Tern block draws too.
// - queueLines: what the loop schedules (Up next, In flight, Held back with why) after the active Runs and the boost on
//   offer; a selectable line's key is `<section>:<id>`, its issue what the inspector beside it shows.
// - runBlocks: the inspector's Run section for one issue: its active Run, the Run it may start, its ended Runs.
// - runNow and needNow: what the R key and the answer dialog act on, read from the same offers, owner token and answer
//   controls the block uses, never decided again here: the command each control runs checks it once more.
// - needLines and needBlocks: the project's requests waiting on you, and one request whole (its question, options or patch),
//   then its sessions' live questions (the view's asking: key `live <run>`), which a Kata reply never answers, with the
//   question's own words and choices read on demand (questionLines: `roundhouse agent question`, never in the view).
// - liveNow and guideNow: what the answer dialog sends a live question against (the ask shown, the omp run it is bound to),
//   and the guided commands a request offers (Unblock with agent, Walk me through all, Plan with agent).
// Text from issues and agents is untrusted: it is drawn as text, a question's body only as inert Markdown.
import type { ShellIssues } from "../../src/tower/issues.ts";
import type { ShellNeeds } from "../../src/tower/needs.ts";
import type { LiveAsk } from "../../src/views/model.ts";
import { ago } from "../../src/runtime/time.ts";
import { isRecord } from "../../src/runtime/files.ts";
import type { Block } from "./inspector.ts";
import type { Guide, LiveNow, NeedNow, RunNow } from "./state.ts";
import type { Launched, Result } from "./ops.ts";
import type { QuestionRead } from "./agents.ts";

export interface QLine { key: string | null; issue: string | null; text: string; style?: "head" | "muted" | "warn" }
const HELD: Record<string, string> = { collision: "Collision", blocker: "Blocked", schedule: "Scheduled", someday: "Someday", intake: "Intake", you: "Needs you", source: "Ticket" };
const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
const text = (t: string, style?: Extract<Block, { kind: "text" }>["style"]): Block => ({ kind: "text", text: t, ...(style ? { style } : {}) });
type Run = NonNullable<ShellIssues["runs"]>["active"][number];
// A Run in one line: its state, its workers (an epic's, busy of its count) and an epic's progress. Its sessions take no
// regular slot, which the line says.
const runLine = (r: Run) => [r.label, r.kind === "epic" ? `${r.busy} of ${plural(r.workers, "worker")} busy` : r.busy ? "1 session running" : "",
	r.progress ? `${r.progress.closed}/${r.progress.total} closed` : "", r.batch ? "temporary slot" : "outside the regular slots"].filter(Boolean).join(" · ");

export function queueLines(iv: ShellIssues): QLine[] {
	const row = (at: number) => iv.rows[at - 1];
	const entry = (section: string, at: number, line: string, style?: QLine["style"]): QLine => ({ key: `${section}:${row(at)?.issue ?? at}`, issue: row(at)?.issue ?? null, text: `${row(at)?.title ?? "?"} · ${line}`, ...(style ? { style } : {}) });
	const head = (label: string, n: number, none: string): QLine[] => [{ key: null, issue: null, text: `${label} · ${n}`, style: "head" }, ...(n ? [] : [{ key: null, issue: null, text: none, style: "muted" as const }])];
	const out: QLine[] = [];
	const b = iv.boost;
	if (b) out.push({ key: null, issue: null, text: `Capacity boost on offer: ${b.add} more could start now (${b.from} → ${b.to} slots). b reviews it.`, style: "warn" });
	const runs = iv.runs?.active ?? [];
	if (runs.length) {
		out.push(...head("Runs", runs.length, ""));
		for (const r of runs) out.push({ key: `run:${r.id}`, issue: r.issue, text: `${iv.rows.find((x) => x.issue === r.issue)?.title ?? r.issue} · ${runLine(r)}` });
	}
	const q = iv.queue;
	out.push(...head("Up next", q.next.length, "Nothing the loop would pick now."));
	for (const x of q.next) out.push({ ...entry("next", x.at, x.role), text: `${x.rank}. ${row(x.at)?.title ?? "?"} · ${x.role}` });
	out.push(...head("In flight", q.flight.length, "No session of the loop is working."));
	for (const x of q.flight) out.push(entry("flight", x.at, x.since ? `for ${x.since}` : "running"));
	out.push(...head("Held back", q.held.length, "Nothing is held back."));
	for (const x of q.held) out.push(entry("held", x.at, `${HELD[x.kind] ?? x.kind}: ${x.why}`, x.kind === "you" ? "warn" : "muted"));
	return out;
}

const modelText = (m: string | null) => m ?? "Project routing";
export function runBlocks(iv: ShellIssues | null, issue: string): Block[] {
	const runs = iv?.runs;
	if (!runs) return [];
	const r = runs.active.find((x) => x.issue === issue), o = runs.offers[issue], past = runs.history[issue] ?? [];
	if (!r && !o && !past.length) return [];
	const out: Block[] = [text("Run", "head")];
	if (r) out.push(text(runLine(r)), ...(r.note ? [text(r.note, "muted")] : []), text(`Generator: ${modelText(r.models.generator)} · Evaluator: ${modelText(r.models.evaluator)}`, "muted"), text("R: Run controls", "muted"));
	else if (o) out.push(text(o.kind === "epic" ? `It can run as an epic Run: ${plural(o.open, "open issue")} under it, ${o.ready} ready now${o.external.length ? `, waiting on ${plural(o.external.length, "issue")} outside it` : ""}.`
		: "It can run now as a Run of its own, in none of the loop's regular slots."), text("R: Start Run…", "muted"));
	for (const h of past.slice(0, 3)) out.push(text(`${h.text}${h.reason ? ` · ${h.reason}` : ""}`, "muted"));
	return out;
}

// What R does on issue: the active Run's controls under the loop's owner token, else the Run it may start, else why not.
// host: the project's saved host. With no loop running a Run starts the project's loop, and a saved tern needs a Tern
// session this view can't name: said before anything is sent, never run on another host.
export function runNow(iv: ShellIssues | null, issue: string, host: string | null = null): RunNow {
	const runs = iv?.runs;
	if (!runs) return { why: "This project's Runs aren't read yet." };
	const r = runs.active.find((x) => x.issue === issue);
	if (r) return runs.owner === null ? { why: "Its loop predates Run controls: stop and start it to control this Run." }
		: { run: r.id, epic: r.kind === "epic", revision: r.revision, owner: runs.owner, paused: r.state === "paused", workers: r.workers };
	const o = runs.offers[issue];
	if (o) return runs.owner === "none" && host === "tern"
		? { why: "No loop runs this project and its saved host is tern, whose sessions open in a Tern session: start its loop to hand the Run to it, or save headless as its host (roundhouse projects set <project> --host headless)." }
		: { epic: o.kind === "epic", open: o.open, models: runs.models, owner: runs.owner };
	const inside = runs.active.find((x) => iv?.rows.find((y) => y.issue === issue)?.path?.includes(x.issue));
	return { why: inside ? `It is part of the Run of ${inside.issue}: R on that issue controls it.` : "It can't start a Run now: only an open, ready, unowned issue (or a parent with open work) that waits on no one and is in no other Run can." };
}

const answerOf = (o: unknown): string | null => (typeof o === "string" ? o : isRecord(o) && typeof o.answer === "string" ? o.answer : null);
const ACTS = ["reject", "approve", "send"] as const;
export function needNow(nv: ShellNeeds | null | undefined, id: string): NeedNow | null {
	const t = nv?.targets[id];
	if (!t || !t.inbox || nv?.rows.find((r) => r.id === id)?.disabled) return null;
	const buttons = t.inbox.buttons.flatMap((b) => ACTS.filter((a) => a === b.act));
	return { issue: t.issue, asks: t.asks, hold: t.hold, digest: t.proposal?.digest ?? null, options: (t.ask?.options ?? []).flatMap((o) => answerOf(o) ?? []),
		buttons, off: t.inbox.buttons.find((b) => b.act === "approve")?.off ?? null };
}

export const liveKey = (run: string) => `live ${run}`;
const liveOf = (asking: LiveAsk[] | undefined, id: string) => (asking ?? []).find((a) => liveKey(a.run) === id) ?? null;
export function liveNow(asking: LiveAsk[] | undefined, id: string): LiveNow | null {
	const a = liveOf(asking, id);
	return a && { run: a.run, ask: a.ask, generation: a.generation, issue: a.issue };
}
// Unblock with agent: a question a reply answers (not a proposal alone, nor a ticket's mirror); plan: a ticket's mirror,
// planned with an agent; all: how many questions a reply answers the project has (Walk me through all), whatever row is
// selected. issue: the row's, null for a row no request stands behind (a live question).
export function guideNow(nv: ShellNeeds | null | undefined, id: string): Guide | null {
	if (!nv) return null;
	const t = nv.targets[id];
	return { issue: t?.issue ?? null, unblock: Boolean(t && t.unblock !== null), plan: Boolean(t?.plan), all: Object.values(nv.targets).find((x) => x.unblock !== null)?.unblock ?? 0 };
}

const TYPE: Record<string, string> = { question: "Question", proposal: "Proposal", blocked: "Blocked run" };
export const needLines = (nv: ShellNeeds | null | undefined, asking: LiveAsk[] = []): { key: string; text: string; muted: boolean }[] => [
	...(nv?.rows ?? []).map((r) => ({ key: r.id, text: `${TYPE[r.item.type] ?? "Alert"} · ${r.item.label}${r.item.value ? ` · ${r.item.value}` : ""}`, muted: Boolean(r.disabled) })),
	...asking.map((a) => ({ key: liveKey(a.run), text: `Agent question · ${a.title}${a.role ? ` · ${a.role}` : ""}`, muted: false })),
];

// A live question's words and choices as lines (q null: still being read), or why they can't be shown and where to read them.
export function questionLines(q: QuestionRead | null, run: string): { text: string; style?: "head" | "muted" | "warn" }[] {
	if (!q) return [{ text: "Reading its question…", style: "muted" }];
	if (q.lines) return q.lines.map((l) => (l.head ? { text: l.text, style: "head" } : { text: l.text }));
	return [{ text: `Its question can't be shown here: ${q.why}`, style: "warn" }, { text: `Its transcript has it: roundhouse agent transcript ${run}`, style: "muted" }];
}

// question: the live question's words (app.ts reads them for the ask shown), null while being read
export function needBlocks(nv: ShellNeeds | null | undefined, id: string, asking: LiveAsk[] = [], now = Date.now(), question: (a: LiveAsk) => QuestionRead | null = () => null): Block[] {
	const live = liveOf(asking, id);
	if (live) {
		const since = Date.parse(live.since ?? ""), asked = Number.isFinite(since) ? ago(now, since) : "";
		return [text(["Agent question", live.issue, live.role, asked && `asked ${asked}`].filter(Boolean).join(" · "), "muted"), text(live.title, "title"),
			text("Question", "head"), ...questionLines(question(live), live.run).map((l) => text(l.text, l.style)),
			text("a answers it: your answer goes to this very question. If the agent asks something else first, nothing is sent and your draft is kept.", "muted")];
	}
	const r = nv?.rows.find((x) => x.id === id), t = nv?.targets[id];
	if (!r) return [text("No request selected.", "muted")];
	const i = r.item, out: Block[] = [text([TYPE[i.type] ?? "Alert", i.issue, i.meta].filter(Boolean).join(" · "), "muted"), text(i.head || i.label, "title")];
	if (i.context.length > 1) out.push(text(i.context.join(" › "), "muted"));
	if (i.why && i.why !== i.head) out.push(text(i.why));
	if (r.disabled) out.push(text(r.disabled, "warn"));
	if (i.body && i.body !== i.head) out.push(text("Question", "head"), { kind: "markdown", text: i.body });
	const ask = t?.ask;
	if (ask?.options.length) {
		out.push(text("Options", "head"));
		for (const o of ask.options) {
			const a = answerOf(o), what = isRecord(o) && typeof o.consequence === "string" ? o.consequence : "";
			if (a) out.push(text(`• ${a}${a === ask.recommended ? " (recommended)" : ""}${what ? `: ${what}` : ""}`));
		}
	}
	const p = t?.proposal;
	if (p) {
		out.push(text(`Proposed change · ${p.files.join(", ")}`, "head"), text([p.branch && `Branch ${p.branch}`, p.by && `by ${p.by}`, p.when, p.digest && `patch ${p.digest.slice(0, 12)}`].filter(Boolean).join(" · "), "muted"));
		if (p.notice) out.push(text(p.notice.text, "warn"));
		for (const part of p.parts) out.push(text(`${part.path} · ${part.label}${part.adds !== null ? ` · +${part.adds} −${part.dels ?? 0}` : ""}`, "head"), ...(part.text ? [text(part.text)] : []), ...(part.note ? [text(part.note, "muted")] : []));
	}
	if (t?.inbox) out.push(text(`a answers${t.inbox.buttons.length ? `: ${t.inbox.buttons.map((b) => b.label).join(", ")}` : ""}${ask ? " (or pick an option)" : ""}`, "muted"));
	else if (!r.disabled) out.push(text("Nothing to answer here: it says what it waits on; its session settles it.", "muted"));
	if (t?.plan) out.push(text("P plans it with an agent, in this terminal", "muted"));
	if (t?.unblock) out.push(text(`u unblocks it with an agent, in this terminal${t.unblock > 1 ? ` · U walks you through all ${t.unblock}` : ""}`, "muted"));
	return out;
}

// Run starts waiting to settle, each submission once and only by its own process: by its exit's answer, or (a start that
// made its process the project's loop never exits) by the receipt it printed, `Run <id> of …`, which the CLI prints only
// once that Run is active and can no longer be withdrawn. Another Run of the same issue in the view (another client's, or
// a private one being started) settles nothing. checked() reads the receipts; the caller runs it on each view update.
export function runStarts() {
	const waiting = new Map<number, { said: () => string; answer: (r: Result) => void }>();
	const fin = (sent: number, r: Result) => { const w = waiting.get(sent); if (!w) return; waiting.delete(sent); w.answer(r); };
	return {
		add: (sent: number, started: Launched, answer: (r: Result) => void) => {
			waiting.set(sent, { said: started.said, answer });
			void started.done.then((r) => fin(sent, r));
		},
		checked: () => {
			for (const [sent, w] of waiting) { const line = /^Run \S+ of .*$/m.exec(w.said())?.[0]; if (line) fin(sent, { ok: true, message: line }); }
		},
	};
}
