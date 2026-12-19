// The session events of a roundhouse omp session, in the order omp must see them registered: the session file
// (ROUNDHOUSE_OMP: {id, file} of this omp session, so the loop logs its id and cost), the subagent model
// (ROUNDHOUSE_SUBAGENT_MODEL, route.subagents: every subagent runs on it; unset, subagents are left alone), approvals,
// the inbox, the idle shutdown, then the state file.
import { writeFileSync } from "node:fs";
import type { OmpApi } from "./api.ts";
import { registerIdle } from "./idle.ts";
import { registerInbox } from "./inbox.ts";
import { newLive, pendingApprovals } from "./live.ts";
import { registerState } from "./state.ts";

export function registerSession(pi: OmpApi) {
	const live = newLive();
	const out = process.env.ROUNDHOUSE_OMP; // read as the other files are, at registration: the restored environment's
	pi.on("session_start", (_event, ctx) => {
		if (out && ctx.agent?.kind !== "sub") writeFileSync(out, JSON.stringify({ id: ctx.sessionManager.getSessionId(), file: ctx.sessionManager.getSessionFile() }));
	});
	const subagentModel = process.env.ROUNDHOUSE_SUBAGENT_MODEL;
	if (subagentModel) pi.on("before_subagent_spawn", () => ({ model: subagentModel, note: "roundhouse route.subagents" }));
	pi.on("tool_approval_requested", (e) => { pendingApprovals.add(e?.approvalId); });
	pi.on("tool_approval_resolved", (e) => { pendingApprovals.delete(e?.approvalId); });
	registerInbox(pi, live);
	registerIdle(pi, live);
	registerState(pi, live);
}
