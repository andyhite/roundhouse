// src/loop/interaction.ts: an answer, a permission decision, a steer and a reply each satisfy only their own kind of
// request, and the headless transport's gate (src/integrations/omp-rpc.ts) holds to it.
import { expect, test } from "bun:test";
import { interactionRefusal, NOTHING_WAITS } from "../../../src/loop/interaction.ts";
import { rpcFrameRefusal } from "../../../src/integrations/omp-rpc.ts";

// One open request of each kind, alone: what each response does to it.
const question = { ...NOTHING_WAITS, questions: ["call_ask"] };
const permission = { ...NOTHING_WAITS, permissions: ["ui_perm"] };
const hold = { ...NOTHING_WAITS, hold: "0123456789abcdef" };
const responses = {
	answer: { kind: "answer", question: "call_ask" },
	permission: { kind: "permission", request: "ui_perm" },
	steer: { kind: "steer" },
	reply: { kind: "reply", hold: "0123456789abcdef" },
};

test("each response satisfies only its own kind of request: never a question, permission or Kata hold of another kind", () => {
	const table = Object.fromEntries(Object.entries({ question, permission, hold }).map(([k, w]) => [k, Object.fromEntries(Object.entries(responses).map(([r, resp]) => [r, interactionRefusal(resp, w)]))]));
	expect(table).toEqual({
		question: { answer: null, permission: "no-approval", steer: "question-open", reply: "not-held" },
		permission: { answer: "approval-pending", permission: null, steer: "approval-pending", reply: "not-held" },
		// a steer with only a Kata hold goes (a message to the agent), and takes the hold off nothing: only a reply does
		hold: { answer: "not-asking", permission: "no-approval", steer: null, reply: null },
	});
});

test("ids never cross kinds: a question's id is no approval, an approval's id no answer, a live ask no hold", () => {
	const both = { questions: ["call_ask"], permissions: ["ui_perm"], hold: "0123456789abcdef" };
	expect(interactionRefusal({ kind: "permission", request: "call_ask" }, both)).toBe("approval-changed");
	expect(interactionRefusal({ kind: "answer", question: "ui_perm" }, { ...both, permissions: [] })).toBe("question-changed");
	expect(interactionRefusal({ kind: "reply", hold: "call_ask" }, both)).toBe("hold-changed");
	// an approval the observer can't name (a native pane's) blocks answers and steers, and is decided only where it shows
	expect(interactionRefusal({ kind: "permission", request: "anything" }, { ...NOTHING_WAITS, permissions: [null] })).toBe("approval-changed");
	expect(interactionRefusal({ kind: "answer", question: "call_ask" }, { ...question, permissions: [null] })).toBe("approval-pending");
	// stale: a response to a request no longer open
	expect(interactionRefusal({ kind: "answer", question: "call_old" }, question)).toBe("question-changed");
	expect(interactionRefusal({ kind: "reply", hold: "fedcba9876543210" }, hold)).toBe("hold-changed");
});

test("the rpc-ui gate forwards only a pending permission's answer, cancellation and reads; messages and question answers go through the inbox", () => {
	const dialogs = [{ id: "ui_form", approval: false }, { id: "ui_perm", approval: true }];
	expect(rpcFrameRefusal({ type: "extension_ui_response", id: "ui_perm", value: "Deny" }, dialogs, true)).toBeNull();
	expect(rpcFrameRefusal({ type: "extension_ui_response", id: "ui_form", data: {} }, dialogs, true)).toBe("only a pending permission is answered here; questions are answered through the inbox");
	expect(rpcFrameRefusal({ type: "extension_ui_response", id: "ui_gone", value: "Approve" }, dialogs, true)).toBe("that approval isn't pending now");
	expect(rpcFrameRefusal({ type: "steer", message: "yes" }, dialogs, true)).toBe("a permission is pending: answer it first; messages go through the inbox");
	expect(rpcFrameRefusal({ type: "prompt", message: "go" }, [], true)).toBe("messages go through the inbox, the one delivery path");
	expect(rpcFrameRefusal({ type: "abort" }, dialogs, true)).toBeNull();
	expect(rpcFrameRefusal({ type: "set_model" }, [], true)).toBe("set_model isn't forwarded");
	expect(rpcFrameRefusal({ type: "abort" }, [], false)).toBe("omp isn't running");
});

test("a permission's answer must be one of the options omp offered for it", () => {
	const dialogs = [{ id: "ui_perm", approval: true, options: ["Approve", "Approve bash for this session", "Deny"] }];
	expect(rpcFrameRefusal({ type: "extension_ui_response", id: "ui_perm", value: "Deny" }, dialogs, true)).toBeNull();
	expect(rpcFrameRefusal({ type: "extension_ui_response", id: "ui_perm", value: "Approve always" }, dialogs, true)).toBe('that approval\'s options are "Approve", "Approve bash for this session", "Deny"');
	expect(rpcFrameRefusal({ type: "extension_ui_response", id: "ui_perm" }, dialogs, true)).toBe('that approval\'s options are "Approve", "Approve bash for this session", "Deny"');
});
