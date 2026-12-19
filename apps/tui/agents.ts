// One agent session as the terminal views show it (no OpenTUI): what `roundhouse agent show <attempt> --json` answers
// (src/integrations/agent-command.ts Agent), narrowed; its transcript entries (`agent transcript --json`) as lines; the
// session overlay's details; and which session the next-waiting key goes to. Every action the overlay offers is one
// `agent show` gives a command for, sent through that CLI (./ops.ts), which checks it again. One rule is the overlay's
// own: a steer or permission goes only bound to the generation shown (--generation), so with none known it offers
// neither, rather than let the command take whichever run is current when it is sent. Agent and transcript text is
// untrusted: it is drawn as text.
import { isRecord } from "../../src/runtime/files.ts";
import { approvalScopes, type ApprovalScope } from "../../src/integrations/omp-rpc.ts";
import { askLines, type AskOption, type AskPart } from "../../src/integrations/omp-ask.ts";
import type { Attempt } from "./ops.ts";

// command: what runs it now; else why not, and unsupported when its host never can.
export interface AgentAction { command: string | null; why: string | null; unsupported: boolean }
export const ACTIONS = ["transcript", "steer", "answer", "permission", "reveal"] as const;
export type ActionName = (typeof ACTIONS)[number];
export interface AgentRequest { id: string; title: string | null; options: string[] }
export interface AgentHandoff { message: string | null; blocker: string | null; status: string | null; commit: string | null }
export interface AgentInfo {
	attempt: string; issue: string; title: string; role: string; run: string; host: string; instance: string | null;
	state: string | null; since: string | null; tool: string | null; cost: number | null; generation: string | null;
	question: string | null; permission: boolean; requests: AgentRequest[] | null; transcript: boolean;
	handoff: AgentHandoff | null; actions: Record<ActionName, AgentAction>;
}

const str = (v: unknown): v is string => typeof v === "string";
const nstr = (v: unknown): string | null => (str(v) ? v : null);
const action = (v: unknown): AgentAction | null => !isRecord(v) ? null
	: str(v.command) ? { command: v.command, why: null, unsupported: false }
	: str(v.why) ? { command: null, why: v.why, unsupported: v.unsupported === true } : null;
const request = (v: unknown): AgentRequest | null => (isRecord(v) && str(v.id) ? { id: v.id, title: nstr(v.title), options: Array.isArray(v.options) ? v.options.filter(str) : [] } : null);
// why a steer or permission is off while the generation is unknown: the details re-read every 2 s (app.ts readAgent)
export const UNBOUND = "its omp hasn't said which run it is (its generation) yet, so nothing can be bound to it: these details are read again every few seconds; try again once they show a generation";
const bound = (x: AgentAction, generation: string | null): AgentAction => (x.command && !generation ? { command: null, why: UNBOUND, unsupported: false } : x);

// One `agent show --json` (or `agent list --json` element), or null when it isn't one.
export function agentOf(v: unknown): AgentInfo | null {
	if (!isRecord(v) || !str(v.attempt) || !str(v.issue) || !str(v.role) || !str(v.run) || !str(v.host) || !isRecord(v.actions)) return null;
	const acts = v.actions, [transcript, steer, answer, permission, reveal] = ACTIONS.map((k) => action(acts[k]));
	if (!transcript || !steer || !answer || !permission || !reveal) return null;
	let requests: AgentRequest[] | null = null;
	if (Array.isArray(v.requests)) {
		requests = [];
		for (const x of v.requests) { const r = request(x); if (!r) return null; requests.push(r); }
	}
	const h = isRecord(v.handoff) ? v.handoff : null, generation = nstr(v.generation);
	return {
		attempt: v.attempt, issue: v.issue, title: nstr(v.title) ?? "", role: v.role, run: v.run, host: v.host, instance: nstr(v.instance),
		state: nstr(v.state), since: nstr(v.since), tool: nstr(v.tool), cost: typeof v.cost === "number" && Number.isFinite(v.cost) ? v.cost : null,
		generation, question: nstr(v.question), permission: v.permission === true, requests, transcript: str(v.transcript),
		handoff: h && { message: nstr(h.message), blocker: nstr(h.blocker), status: nstr(h.status), commit: nstr(h.commit) },
		actions: { transcript, steer: bound(steer, generation), answer, permission: bound(permission, generation), reveal },
	};
}

// A transcript line from `agent transcript --json` ({ cursor, at, kind, … }): its cursor and the text drawn, or null.
export function transcriptLine(v: unknown): { cursor: number; text: string } | null {
	if (!isRecord(v) || typeof v.cursor !== "number" || !Number.isSafeInteger(v.cursor)) return null;
	const at = str(v.at) ? `${v.at.slice(11, 19)} ` : "";
	const text = v.kind === "tool" && str(v.name) ? `${at}→ ${v.name}${str(v.target) && v.target ? ` ${v.target}` : ""}`
		: v.kind === "result" ? `${at}← ${nstr(v.name) ?? "tool"} ${v.ok === true ? "ok" : `failed: ${nstr(v.note) ?? ""}`}`
		: (v.kind === "user" || v.kind === "assistant") && str(v.text) ? `${at}${v.kind === "user" ? "user" : "agent"}: ${v.text.trimEnd()}`
		: null;
	return text === null ? null : { cursor: v.cursor, text };
}

// A live question as the views draw it: its lines (askLines), or why its words can't be shown (its form unreadable, or
// the read refused: answered, replaced, an approval instead).
export type QuestionRead = { lines: { text: string; head: boolean }[] } | { lines: null; why: string };
const optionOf = (o: unknown): AskOption | null => (isRecord(o) && str(o.label) ? { label: o.label, checked: o.checked === true } : null);
const partOf = (p: unknown): AskPart | null => {
	if (!isRecord(p)) return null;
	if (p.kind === "text" && str(p.text)) return { kind: "text", text: p.text, head: p.head === true };
	if (p.kind === "field" && str(p.label)) return { kind: "field", label: p.label };
	if (p.kind === "card" && str(p.text) && str(p.yes) && str(p.no)) return { kind: "card", text: p.text, yes: p.yes, no: p.no };
	const options = p.kind === "choice" && Array.isArray(p.options) ? p.options.map(optionOf) : null;
	return options && options.every((o) => o !== null) ? { kind: "choice", name: nstr(p.name) ?? "", multiple: p.multiple === true, options } : null;
};
// One `agent question --json`, or null when it isn't one.
export function questionOf(v: unknown): QuestionRead | null {
	if (!isRecord(v)) return null;
	if (v.parts === null) return str(v.why) ? { lines: null, why: v.why } : null;
	const parts = Array.isArray(v.parts) ? v.parts.map(partOf) : null;
	return parts && parts.every((p) => p !== null) ? { lines: askLines(parts) } : null;
}

// The choices a permission may send for the request shown (omp's own form, src/integrations/omp-rpc.ts approvalScopes),
// in the order the CLI takes them; [] when its options aren't that form, so nothing is chosen for it.
export function permitChoices(r: AgentRequest): ApprovalScope[] {
	const offered = approvalScopes(r.options);
	return offered ? (["allow-once", "allow-session", "deny"] as const).filter((c) => offered.has(c)) : [];
}
export const CHOICE_LABEL: Record<ApprovalScope, string> = { "allow-once": "Allow once", "allow-session": "Allow for this session", deny: "Deny" };

const money = (n: number) => `$${n.toFixed(2)}`;
// The overlay's details: the session, what it waits on, its recorded handoff, the issue's attempts (history: the
// issue's `issue <id> --json` history, null until read) and each action, its key and command, or why not.
export function detailLines(a: AgentInfo, history: Attempt[] | null): { text: string; style?: "head" | "muted" | "warn" | "ok" }[] {
	const ended = a.run === "done";
	const out: { text: string; style?: "head" | "muted" | "warn" | "ok" }[] = [
		{ text: `${a.issue}${a.title ? ` · ${a.title}` : ""}`, style: "head" },
		{ text: [a.role, `attempt ${a.attempt}`, `host ${a.host}${a.instance ? ` (${a.instance})` : ""}`].join(" · ") },
		{ text: [ended ? "ended" : `state ${a.state ?? "unknown"}${a.since ? ` since ${a.since}` : ""}`, a.tool && `tool ${a.tool}`,
			a.generation && `generation ${a.generation}`, a.cost === null ? "cost unknown" : money(a.cost)].filter(Boolean).join(" · ") },
	];
	if (a.question) out.push({ text: `It asks you a question (${a.question}): answer it from Needs you; a steer isn't an answer.`, style: "warn" });
	if (a.permission) out.push({ text: a.requests?.length ? `It waits for a tool approval: ${a.requests.map((r) => `${r.id}${r.title ? ` (${r.title.split("\n").join(" · ")})` : ""}`).join(", ")}` : "It waits for a tool approval.", style: "warn" });
	if (a.handoff) {
		const h = a.handoff;
		out.push({ text: "Handoff (recorded)", style: "head" });
		out.push({ text: [h.message ?? "no message", h.status && `status ${h.status}`, h.commit && `commit ${h.commit.slice(0, 12)}`].filter(Boolean).join(" · ") });
		if (h.blocker) out.push({ text: `blocker: ${h.blocker}`, style: "warn" });
	}
	out.push({ text: `History of ${a.issue}`, style: "head" });
	if (!history) out.push({ text: "Reading…", style: "muted" });
	else if (!history.length) out.push({ text: "No attempt recorded yet.", style: "muted" });
	else for (const h of history) out.push({ text: `${h.run === a.attempt ? "▸ " : "  "}${[h.label, h.outcome, h.running ? "running" : null, h.cost === null ? "cost unknown" : money(h.cost)].filter(Boolean).join(" · ")}`, ...(h.run === a.attempt ? {} : { style: "muted" as const }) });
	out.push({ text: "Actions", style: "head" });
	const keyOf: Record<ActionName, string> = { transcript: "t Transcript", steer: "s Steer", answer: "  Answer", permission: "p Permit or deny", reveal: "o Reveal" };
	for (const k of ACTIONS) {
		const x = a.actions[k];
		out.push(x.command ? { text: `${keyOf[k]}: ${x.command}` } : { text: `${keyOf[k]}: ${x.unsupported ? "unsupported" : "unavailable"}: ${x.why ?? ""}`, style: "muted" });
	}
	return out;
}

export interface SessionRef { project: string; attempt: string; issue: string }
// The next waiting session after current (in the order listed, wrapping), or null when none waits. current itself
// when it is the only one.
export function nextWaiting(waiting: SessionRef[], current: { project: string; attempt: string } | null): SessionRef | null {
	if (!waiting.length) return null;
	const at = current ? waiting.findIndex((w) => w.project === current.project && w.attempt === current.attempt) : -1;
	return waiting[(at + 1) % waiting.length] ?? null;
}

// One project's `agent list --waiting` for w: its waiting agents, or why it couldn't be read (its checkout unknown, the
// command refused).
export type WaitingRead<A extends { attempt: string; issue: string }> = { project: string; name: string } & ({ agents: A[] } | { why: string });
// What w found across reads: the next waiting agent after current with how many wait, and what to say about the reads that
// failed. none: the notice when nothing was found, "none waits" only when every read answered, since an unread project
// may hold a pending decision; missed: the failed reads named with why ("" when none failed), for a notice with a pick.
export function waitingOutcome<A extends { attempt: string; issue: string }>(reads: WaitingRead<A>[], current: { project: string; attempt: string } | null, scope: "project" | "dashboard") {
	const found = reads.flatMap((r) => ("agents" in r ? r.agents.map((a) => ({ project: r.project, a })) : []));
	const failed = reads.flatMap((r) => ("why" in r ? [`${r.name}: ${r.why}`] : []));
	const ref = nextWaiting(found.map(({ project, a }) => ({ project, attempt: a.attempt, issue: a.issue })), current);
	const pick = (ref && found.find((x) => x.project === ref.project && x.a.attempt === ref.attempt)) || null;
	const unread = failed.join(" · ");
	const none = !failed.length ? (scope === "project" ? "No agent of this project is waiting on you." : "No agent is waiting on you.")
		: scope === "project" ? `Couldn't read whether an agent of this project waits on you: ${unread}`
		: failed.length < reads.length ? `No agent waits on you in the projects read; couldn't read whether one waits in ${unread}`
		: `Couldn't read whether an agent waits on you in ${unread}`;
	return { pick, count: found.length, none, missed: failed.length ? ` Couldn't read whether one waits in ${unread}` : "" };
}

// A session's transcript as the overlay reads it: open() starts the first read, the one drawing the overlay may start;
// tick() (the overlay's one-second timer) starts each later one. A result only updates the state and calls changed (a
// redraw), which never reads again, so a read costs one process at a time, at most one per tick, whatever the results
// (empty, refused) or the redraws; none once a session that had ended (ended() when the read started) was read to its end.
// shortcut: keeps the last 2000 lines (older ones stay in the CLI's transcript), raise it if sessions need more on screen
export type TranscriptRead = (from: number) => Promise<{ ok: true; transcript: { lines: string[]; next: number } } | { ok: false; error: string }>;
export interface TranscriptState { lines: string[]; next: number; reading: boolean; error: string | null; done: boolean; started: boolean }
export interface TranscriptFollow { state: TranscriptState; open: () => void; tick: () => void }
export function transcriptFollow(read: TranscriptRead, ended: () => boolean, changed: () => void): TranscriptFollow {
	const t: TranscriptState = { lines: [], next: 0, reading: false, error: null, done: false, started: false };
	const tick = () => {
		if (t.reading || t.done) return;
		const end = ended();
		t.reading = t.started = true;
		void read(t.next).then((x) => {
			t.reading = false;
			if (x.ok) { t.lines = [...t.lines, ...x.transcript.lines].slice(-2_000); t.next = x.transcript.next; t.error = null; t.done = end; }
			else t.error = x.error;
			changed();
		});
	};
	return { state: t, tick, open: () => { if (!t.started) tick(); } };
}
