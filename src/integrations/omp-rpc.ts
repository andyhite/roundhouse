// The omp harness's rpc-ui gate: which frames a headless client may have the attempt's stdio owner send omp
// (docs/standalone/worker-safety.md#ownership). The inbox (src/loop/inbox.ts) is the one way a message reaches the agent,
// so a client's prompt, steer and follow_up are refused, and a question is answered through it too (its receipts are the
// runtime's); the transport carries observation, cancellation and the person's answer to the one pending permission it
// names. src/loop/interaction.ts decides which request a response may satisfy.
import { interactionRefusal, REFUSALS, type Waiting } from "../loop/interaction.ts";
import { isRecord } from "../runtime/files.ts";

// A dialog omp asked the host for (an extension_ui_request awaiting an answer): its request id, whether it is a tool
// approval (a permission) rather than a question's form, and for an approval the options omp offered (the answer must be one).
export interface PendingDialog { id: string; approval: boolean; options?: readonly string[] }

export type ApprovalScope = "allow-once" | "allow-session" | "deny";

// What each option of an approval grants, only when the offer is the form omp is recorded making (test/src/integrations/
// omp-recordings: "Approve", "Approve <subject> for this session", "Deny", in any order); null for any other offer. A
// label's wording is no proof of its scope, so an unknown label (omp's remembered grants, "Approve Once", "Always …"),
// a repeated scope or missing options leave the whole request undecidable here rather than guessed at.
export function approvalScopes(options: readonly string[] | undefined): Map<ApprovalScope, string> | null {
	const scopes = new Map<ApprovalScope, string>();
	for (const o of options ?? []) {
		const s: ApprovalScope | null = o === "Approve" ? "allow-once" : o === "Deny" ? "deny" : /^Approve \S+ for this session$/.test(o) ? "allow-session" : null;
		if (!s || scopes.has(s)) return null;
		scopes.set(s, o);
	}
	return scopes.has("allow-once") && scopes.has("deny") ? scopes : null;
}

const FORWARDED: Record<string, true> = { abort: true, get_state: true, get_messages: true, extension_ui_response: true };
const MESSAGES: Record<string, true> = { prompt: true, steer: true, follow_up: true };

// Why frame mustn't be sent to omp now, or null when it may. running: omp is up to take it.
export function rpcFrameRefusal(frame: unknown, dialogs: readonly PendingDialog[], running: boolean): string | null {
	const type = isRecord(frame) && typeof frame.type === "string" ? frame.type : "";
	const waiting: Waiting = { questions: dialogs.filter((d) => !d.approval).map((d) => d.id), permissions: dialogs.filter((d) => d.approval).map((d) => d.id), hold: null };
	if (MESSAGES[type]) return interactionRefusal({ kind: "steer" }, waiting) === "approval-pending" ? "a permission is pending: answer it first; messages go through the inbox" : "messages go through the inbox, the one delivery path";
	if (type === "extension_ui_response") {
		const id = isRecord(frame) && typeof frame.id === "string" ? frame.id : "";
		if (waiting.questions.includes(id)) return "only a pending permission is answered here; questions are answered through the inbox";
		const why = interactionRefusal({ kind: "permission", request: id }, waiting);
		if (why) return REFUSALS[why];
		const options = dialogs.find((d) => d.id === id)?.options, value = isRecord(frame) ? frame.value : undefined;
		const scopes = approvalScopes(options);
		if (!scopes) return options?.length ? `that approval's options (${options.map((o) => JSON.stringify(o)).join(", ")}) aren't a form whose scope is known` : "that approval offers no options to answer with";
		if (!(typeof value === "string" && [...scopes.values()].includes(value))) return `that approval's options are ${[...scopes.values()].map((o) => JSON.stringify(o)).join(", ")}`;
	} else if (!FORWARDED[type]) return `${type || "a frame without a type"} isn't forwarded`;
	return running ? null : "omp isn't running";
}
