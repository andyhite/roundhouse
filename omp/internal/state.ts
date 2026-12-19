// Writes the main session's state to ROUNDHOUSE_STATE (atomically, on every event below), which the loop's watch reads
// instead of the screen: { state, since, activity, tool, cost, generation, ask?, retry?, usageLimit?, fallback?, ...details }.
// generation names this omp process (Live.generation): a relaunch of the session writes another.
// The state's priority is src/status/reported.ts sessionState. A tool is its name only: a command line can carry a token.
// Subagents' events only move the main session's activity and cost; the main agent's set its state. The session's
// context and subagents (src/integrations/session-details.ts) are refreshed on any agent's activity, and written
// without moving state, since or activity.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { isObject } from "../../src/config/load.ts";
import type { OmpApi, OmpContext, OmpEvent } from "./api.ts";
import { makeSessionDetails } from "../../src/integrations/session-details.ts";
import { sessionState } from "../../src/status/reported.ts";
import { openAsk, type Live } from "./live.ts";

// What omp's retry events leave in the state file.
interface Retry { attempt?: number; maxAttempts?: number; error: string | null; model: string | null | undefined }
interface Fallback { from?: string; to?: string }

// Every agent refreshes the main session’s details.
let details: ReturnType<typeof makeSessionDetails> | null = null;

export function registerState(pi: OmpApi, live: Live) {
	const file = process.env.ROUNDHOUSE_STATE;
	if (!file) return;
	const now = () => new Date().toISOString();
	let base = "working", approvals = 0, state: string | null = null, since = now(), retry: Retry | null = null, fallback: Fallback | null = null;
	const write = (s: object) => {
		writeFileSync(`${file}.tmp`, JSON.stringify(s));
		renameSync(`${file}.tmp`, file);
	};
	const readState = (): Record<string, unknown> => {
		const s: unknown = JSON.parse(readFileSync(file, "utf8"));
		if (!isObject(s)) throw new Error("state file is not an object");
		return s;
	};
	// retrying until omp's auto_retry_end: the failing request is the main agent's whatever it was doing
	const report = (paid = 0) => {
		const ask = openAsk(live);
		const s = sessionState(approvals, !!ask, !!retry, !!live.usageLimit, base);
		if (s !== state) { state = s; since = now(); }
		let cost = 0; // subagents add to it in the file between the main agent's events
		try { const c = readState().cost; if (typeof c === "number") cost = c; } catch {}
		write({ state, since, activity: now(), tool: live.tools.values().next().value ?? null, cost: cost + paid, generation: live.generation, ...(ask && { ask }), ...(retry && { retry }), ...(live.usageLimit && { usageLimit: live.usageLimit }), ...(fallback && { fallback }), ...details?.current() });
	};
	live.rewrite = () => report();
	const on = (name: string, fn: (event: OmpEvent, ctx: OmpContext) => void = () => {}) => pi.on(name, (event, ctx) => {
		const paid = name === "message_end" && event.message?.role === "assistant" ? event.message.usage?.cost?.total ?? 0 : 0;
		details?.poke();
		if (ctx.agent?.kind !== "sub") { fn(event, ctx); return report(paid); }
		try { const s = readState(); write({ ...s, activity: now(), cost: (typeof s.cost === "number" ? s.cost : 0) + paid }); } catch {} // no main state yet: nothing to move
	});
	pi.on("session_start", (_event, ctx) => {
		if (ctx.agent?.kind === "sub") return;
		details?.stop(); // a new main session in this process: the last one's reads are over
		details = makeSessionDetails({
			breakdown: typeof ctx.getContextBreakdown === "function" ? () => ctx.getContextBreakdown?.() : null,
			jobs: typeof ctx.getAsyncJobSnapshot === "function" ? () => ctx.getAsyncJobSnapshot?.() : null,
			write: (d: Record<string, unknown>) => { try { write({ ...readState(), ...d }); } catch {} }, // no main state yet: report() carries them
			timers: { set: (fn: () => void, ms: number) => ctx.setTimeout(fn, ms), clear: (t: unknown) => ctx.clearTimer(t) },
			now: Date.now,
		});
		details.poke();
	});
	for (const name of ["session_compact", "auto_compaction_end"]) pi.on(name, (_event, ctx) => { if (ctx.agent?.kind !== "sub") details?.compacted(); });
	pi.on("session_shutdown", (_event, ctx) => { if (ctx.agent?.kind !== "sub") { details?.stop(); details = null; } });
	const current = (ctx: OmpContext) => { const m = ctx.models?.current?.(); return m ? `${m.provider}/${m.id}` : null; };
	on("agent_start", () => { base = "working"; });
	on("agent_end", () => { base = "idle"; live.tools.clear(); approvals = 0; });
	on("message_end");
	on("tool_execution_start", (e) => { live.tools.set(e.toolCallId, { name: e.toolName, since: now() }); });
	on("tool_execution_end", (e) => { live.tools.delete(e.toolCallId); });
	on("tool_approval_requested", () => { approvals++; });
	on("tool_approval_resolved", () => { approvals = Math.max(0, approvals - 1); });
	on("auto_retry_start", (e, ctx) => { retry = { attempt: e.attempt, maxAttempts: e.maxAttempts, error: e.errorMessage ?? null, model: current(ctx) }; });
	on("auto_retry_end", () => { retry = null; });
	// the provider answered: working again, though omp ends the retry only once the reply has arrived
	on("after_provider_response", (e) => { if (typeof e.status === "number" && e.status < 400) retry = null; });
	on("retry_fallback_applied", (e) => { fallback = { from: e.from, to: e.to }; if (retry) retry = { ...retry, model: e.to }; });
	on("retry_fallback_succeeded");
	on("credential_disabled");
}
