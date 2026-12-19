// The omp harness's side of the normalized event contract (src/loop/session-events.ts): what a host observes of an omp
// session, mapped to SessionEvents. A native pane (Tern) gives the host only the managed extension's state file
// (omp/internal/state.ts) and the process's exit; a headless host also reads rpc-ui's frames (docs/standalone/transport.md).
//
// One source per responsibility, per mode (SOURCES), so nothing is counted from two:
// - usage and the usage-limit hold come from the state file in both modes. Only the extension sees a subagent's spend
//   (rpc-ui frames carry the main agent's messages alone) and only it decides a usage-limit hold. Its cost is the
//   attempt's running total, carried across a relaunch of the same session, so a relaunch adds nothing for history it
//   restored; a frame never counts as usage, and neither does get_messages's restored transcript.
// - activity, tools, questions, permissions and retries come from the frames headless (they name the permission's
//   request, which the state file can't) and from the state file natively.
// - start and exit are the host's (a launch, and the process's exit code).
import { isRecord } from "../runtime/files.ts";
import type { SessionEvent, SessionEventBody } from "../loop/session-events.ts";

export type OmpMode = "native" | "rpc-ui";
export type Source = "state" | "frames" | "host";
export type Responsibility = "lifecycle" | "activity" | "interaction" | "retry" | "usage" | "usageLimit";

export const SOURCES: Record<OmpMode, Record<Responsibility, Source>> = {
	native: { lifecycle: "host", activity: "state", interaction: "state", retry: "state", usage: "state", usageLimit: "state" },
	"rpc-ui": { lifecycle: "host", activity: "frames", interaction: "frames", retry: "frames", usage: "state", usageLimit: "state" },
};

// One thing the host observed: a launch of the session's process (resume: on the same conversation), its exit, one
// rpc-ui frame, or one state file the extension wrote. at: ISO time it was seen.
export type OmpObservation =
	| { src: "launch"; resume: boolean; at: string }
	| { src: "exit"; code: number | null; at: string }
	| { src: "frame"; frame: unknown; at: string }
	| { src: "state"; state: unknown; at: string };

const ACTIVE: Record<string, true> = { working: true, waiting_input: true, waiting_approval: true, retrying: true };
const str = (v: unknown) => (typeof v === "string" ? v : null);

// observe(o) → the events o means, in order, numbered on from the last. One observer per attempt and mode: it keeps
// what is open (to close it), the last state file (to diff the next against) and the last cost (across relaunches).
export function makeOmpObserver({ checkout, attempt, mode }: { checkout: string; attempt: string; mode: OmpMode }) {
	const from = SOURCES[mode];
	let generation = -1, seq = 0;
	let activity: "working" | "idle" | null = null, tools = 0;
	let tool: string | null = null, ask: string | null = null, approving = false, retrying = false, limit: string | null = null;
	let cost: number | null = null; // the highest total the state file has shown; null before the first
	let gap = false; // a sample since the last new high was missing or lower: spend in it is unknown
	const approvals = new Map<string, string>(); // a pending approval's request id → its tool call id
	const questions = new Set<string>();

	return function observe(o: OmpObservation): SessionEvent[] {
		const out: SessionEventBody[] = [];
		const act = (state: "working" | "idle") => { if (activity !== state) { activity = state; out.push({ kind: "activity", state }); } };
		if (o.src === "launch") {
			generation++; seq = 0; activity = null; tools = 0; tool = null; ask = null; approving = false; retrying = false;
			approvals.clear(); questions.clear();
			out.push({ kind: "started", resumed: o.resume });
		} else if (o.src === "exit") {
			const outcome = o.code === 0 && activity !== "working" && tools === 0 ? "finished" : "uncertain";
			out.push({ kind: "exited", code: o.code, outcome });
		} else if (o.src === "frame" && isRecord(o.frame)) {
			const f = o.frame;
			if (from.activity === "frames") {
				if (f.type === "agent_start") act("working");
				if (f.type === "tool_execution_start") { tools++; out.push({ kind: "tool", phase: "started", call: str(f.toolCallId), name: str(f.toolName) }); }
				if (f.type === "tool_execution_end") { tools = Math.max(0, tools - 1); out.push({ kind: "tool", phase: "ended", call: str(f.toolCallId), name: str(f.toolName) }); }
			}
			if (from.interaction === "frames") {
				const call = str(f.toolCallId);
				if (f.type === "tool_execution_start" && f.toolName === "ask" && call) { questions.add(call); out.push({ kind: "question", phase: "opened", request: call }); }
				if (f.type === "tool_execution_end" && call) {
					if (questions.delete(call)) out.push({ kind: "question", phase: "resolved", request: call });
					for (const [id, c] of approvals) if (c === call) { approvals.delete(id); out.push({ kind: "permission", phase: "resolved", request: id }); }
				}
				const id = str(f.id);
				if (f.type === "extension_ui_request" && f.approval === true && id) { approvals.set(id, call ?? ""); out.push({ kind: "permission", phase: "requested", request: id }); }
				const target = str(f.targetId);
				if (f.type === "extension_ui_request" && f.method === "cancel" && target && approvals.delete(target)) out.push({ kind: "permission", phase: "resolved", request: target });
				if (f.type === "agent_end") { // the turn is over: nothing in it waits on a person any more
					for (const q of questions) out.push({ kind: "question", phase: "resolved", request: q });
					for (const a of approvals.keys()) out.push({ kind: "permission", phase: "resolved", request: a });
					questions.clear(); approvals.clear();
				}
			}
			if (from.retry === "frames") {
				if (f.type === "auto_retry_start" && !retrying) { retrying = true; out.push({ kind: "retry", phase: "started" }); }
				if (f.type === "auto_retry_end" && retrying) { retrying = false; out.push({ kind: "retry", phase: "ended" }); }
			}
			if (from.activity === "frames" && f.type === "agent_end") { tools = 0; act("idle"); }
		} else if (o.src === "state" && isRecord(o.state)) {
			const s = o.state;
			if (from.activity === "state") {
				const state = str(s.state);
				const t = isRecord(s.tool) && typeof s.tool.name === "string" ? s.tool : null;
				const key = t ? `${t.name} ${String(t.since)}` : null;
				if (key !== tool) {
					if (tool !== null) { tools = 0; out.push({ kind: "tool", phase: "ended", call: null, name: tool.split(" ")[0] }); }
					if (t) { tools = 1; out.push({ kind: "tool", phase: "started", call: null, name: String(t.name) }); }
					tool = key;
				}
				if (state) act(ACTIVE[state] ? "working" : "idle");
			}
			if (from.interaction === "state") {
				const open = isRecord(s.ask) ? str(s.ask.id) : null;
				if (open !== ask) {
					if (ask !== null) out.push({ kind: "question", phase: "resolved", request: ask });
					if (open !== null) out.push({ kind: "question", phase: "opened", request: open });
					ask = open;
				}
				const waiting = s.state === "waiting_approval";
				if (waiting !== approving) { approving = waiting; out.push({ kind: "permission", phase: waiting ? "requested" : "resolved", request: null }); }
			}
			if (from.retry === "state" && !!s.retry !== retrying) { retrying = !!s.retry; out.push({ kind: "retry", phase: retrying ? "started" : "ended" }); }
			if (from.usageLimit === "state") {
				const resets = isRecord(s.usageLimit) ? str(s.usageLimit.resetsAt) ?? "" : null;
				if (resets !== limit) { limit = resets; out.push(resets === null ? { kind: "usage_limit", phase: "lifted", resetsAt: null } : { kind: "usage_limit", phase: "held", resetsAt: resets || null }); }
			}
			if (from.usage === "state") {
				const total = typeof s.cost === "number" && Number.isFinite(s.cost) ? s.cost : null;
				// A total that isn't there or went down (a rewritten or foreign file) is spend nobody can know: say so once, and
				// keep the highest total proven so far, so a total that comes back counts only what passes that high.
				if (total === null || (cost !== null && total < cost)) { if (cost !== null && !gap) { gap = true; out.push({ kind: "usage", cost: null }); } }
				else if (cost === null || total > cost) { out.push({ kind: "usage", cost: Math.round((total - (cost ?? 0)) * 1e9) / 1e9 }); cost = total; gap = false; }
			}
		}
		return out.map((b) => ({ checkout, attempt, generation: Math.max(generation, 0), seq: ++seq, at: o.at, ...b }));
	};
}
