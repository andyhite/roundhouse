// The normalized session events (docs/standalone/README.md#harness-and-normalized-events): what a harness reports of a
// running session, in one shape whatever it was observed through (a native pane's sidecars, a headless transport's
// frames). A harness maps its native signals into these (src/integrations/omp-events.ts); core reads only these.
//
// Each event names its checkout and attempt, its generation (one per launch of the session's process: a relaunch on
// the same conversation is the next one) and its sequence within that generation. A reader that saw an event's
// (generation, seq) already drops it (foldEvents), so a client that reconnects and is sent the journal again counts
// nothing twice. usage is fresh spend only: a harness never reports restored history as usage, and a spend it can't
// know is null, which leaves the session's spend unknown, never 0.
import type { Waiting } from "./interaction.ts";

export interface Origin { checkout: string; attempt: string; generation: number; seq: number; at: string }

export type SessionEventBody =
	| { kind: "started"; resumed: boolean }
	| { kind: "exited"; code: number | null; outcome: "finished" | "uncertain" }
	| { kind: "activity"; state: "working" | "idle" }
	| { kind: "tool"; phase: "started" | "ended"; call: string | null; name: string | null }
	| { kind: "question"; phase: "opened" | "resolved"; request: string }
	| { kind: "permission"; phase: "requested" | "resolved"; request: string | null }
	| { kind: "retry"; phase: "started" | "ended" }
	| { kind: "usage_limit"; phase: "held" | "lifted"; resetsAt: string | null }
	| { kind: "usage"; cost: number | null };

export type SessionEvent = Origin & SessionEventBody;

// What a session is now, folded from its events. cost: the fresh spend reported so far (null: none reported yet);
// costUnknown: some spend couldn't be known, so cost is a floor, not the total.
export interface SessionView {
	generation: number; seq: number;
	running: boolean; activity: "working" | "idle" | null; outcome: "finished" | "uncertain" | null;
	tools: number; retrying: boolean; usageLimit: string | null; limited: boolean;
	questions: string[]; permissions: (string | null)[];
	cost: number | null; costUnknown: boolean;
}

export const emptyView = (): SessionView => ({ generation: -1, seq: -1, running: false, activity: null, outcome: null, tools: 0, retrying: false, usageLimit: null, limited: false, questions: [], permissions: [], cost: null, costUnknown: false });

// Folds events into view, in order, dropping each one already seen (an older generation, or this one's seq at or
// below the last applied): replaying a journal after a reconnect changes nothing.
export function foldEvents(view: SessionView, events: Iterable<SessionEvent>): SessionView {
	const v = { ...view, questions: [...view.questions], permissions: [...view.permissions] };
	for (const e of events) {
		if (e.generation < v.generation || (e.generation === v.generation && e.seq <= v.seq)) continue;
		if (e.generation > v.generation) { v.tools = 0; v.questions = []; v.permissions = []; v.retrying = false; } // a new process: nothing of the last is open in it
		v.generation = e.generation; v.seq = e.seq;
		switch (e.kind) {
			case "started": v.running = true; v.outcome = null; break;
			case "exited": v.running = false; v.outcome = e.outcome; v.activity = null; v.tools = 0; v.questions = []; v.permissions = []; v.retrying = false; break;
			case "activity": v.activity = e.state; if (e.state === "idle") v.tools = 0; break;
			case "tool": v.tools = Math.max(0, v.tools + (e.phase === "started" ? 1 : -1)); break;
			case "question": v.questions = e.phase === "opened" ? [...v.questions.filter((q) => q !== e.request), e.request] : v.questions.filter((q) => q !== e.request); break;
			case "permission": {
				if (e.phase === "requested") v.permissions.push(e.request);
				else { const i = v.permissions.indexOf(e.request); if (i >= 0) v.permissions.splice(i, 1); }
				break;
			}
			case "retry": v.retrying = e.phase === "started"; break;
			case "usage_limit": v.limited = e.phase === "held"; v.usageLimit = e.phase === "held" ? e.resetsAt : null; break;
			case "usage": if (e.cost === null) v.costUnknown = true; else v.cost = Math.round(((v.cost ?? 0) + e.cost) * 1e9) / 1e9; break;
		}
	}
	return v;
}

// What the session waits on a person for, for interactionRefusal (src/loop/interaction.ts); hold is the issue's.
export const waitingOf = (v: SessionView, hold: string | null = null): Waiting => ({ questions: v.questions, permissions: v.permissions, hold });
