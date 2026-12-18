// One channel per request (docs/standalone/README.md#harness-and-normalized-events): what a session or its issue waits on
// now, what a person or the loop sends it, and whether that response may go. An answer targets a live question (the
// agent's `ask`, by its call id), a permission decision targets one pending tool approval, a reply targets the issue's
// durable Kata hold (holdOf in src/issues/questions.ts), and a steer is a message to the agent that targets nothing.
// None of them stands in for another: a question's id never approves a tool, a steer never answers a question or a
// permission, a live answer never takes a Kata hold off. Every route that delivers a response checks it here first:
// the managed extension's inbox (omp/internal/inbox.ts), `roundhouse answer` (src/issues/answer.ts), `roundhouse reply`
// (src/issues/reply.ts) and the headless transport's gate (src/integrations/omp-rpc.ts).

// What waits on a person now. permissions: the pending approvals' request ids, null where the observer can't name one
// (a native pane's state file says only that one is pending): such a permission blocks answers and steers but can be
// decided only where it is shown. hold: the issue's Kata hold, null when none.
export interface Waiting { questions: readonly string[]; permissions: readonly (string | null)[]; hold: string | null }

export type Response =
	| { kind: "answer"; question: string }
	| { kind: "permission"; request: string }
	| { kind: "steer" }
	| { kind: "reply"; hold: string };

export type Refusal = "approval-pending" | "not-asking" | "question-changed" | "question-open" | "no-approval" | "approval-changed" | "not-held" | "hold-changed";

export const REFUSALS: Record<Refusal, string> = {
	"approval-pending": "the agent is waiting for an approval, not a question",
	"not-asking": "it isn't asking anything now",
	"question-changed": "its question changed",
	"question-open": "the agent is asking a question: answer it, a message isn't an answer",
	"no-approval": "nothing is waiting for an approval",
	"approval-changed": "that approval isn't pending now",
	"not-held": "the issue isn't waiting on a reply",
	"hold-changed": "the issue asks something else now",
};

export const NOTHING_WAITS: Waiting = { questions: [], permissions: [], hold: null };

// Why r can't go now, or null when it may. A steer that may go resolves nothing; it is held while any request is open,
// since omp would take a message during an open question as its answer and a steer must never touch a pending permission.
export function interactionRefusal(r: Response, w: Waiting): Refusal | null {
	switch (r.kind) {
		case "answer":
			if (w.permissions.length) return "approval-pending";
			if (!w.questions.length) return "not-asking";
			return w.questions.includes(r.question) ? null : "question-changed";
		case "permission":
			if (!w.permissions.length) return "no-approval";
			return w.permissions.includes(r.request) ? null : "approval-changed";
		case "steer":
			return w.permissions.length ? "approval-pending" : w.questions.length ? "question-open" : null;
		case "reply":
			if (w.hold === null) return "not-held";
			return w.hold === r.hold ? null : "hold-changed";
	}
}
