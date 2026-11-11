// Loaded by roundhouse (src/loop.js) through `omp -e`. Ends the session once the agent has finished
// and stayed idle, so the shell records its exit and the loop can finalize it before admitting more work.
// Writes {id, file} of this omp session to ROUNDHOUSE_OMP, so the loop logs its id and cost.
// With ROUNDHOUSE_SUBAGENT_MODEL set (route.subagents: the loop resolved that tier's selector), every subagent this
// session spawns runs on it, whatever omp's roles would pick; unset, subagents are left alone.
// Writes the main session's state to ROUNDHOUSE_STATE (atomically, on every event below), which the loop's
// watch reads instead of the screen: { state: working | idle | waiting_approval | waiting_input, since (when
// state last changed), activity (last event of any agent, subagents included), tool: { name, command (bash
// only, first 200 chars), since } | null (the longest-running tool of the main agent) }. Times are ISO strings.
// In a managed session (ROUNDHOUSE_MANAGED=1) it holds the agent to the session prompt's rules (src/core.js decides):
// a bash command the role must not run (bashRefusal) is blocked before it runs, in subagents too, and the main session
// can't end while its issue lacks this session's work.handoff (handoffRefusal), up to 3 refusals; a kata it can't read
// lets it end, as the loop's finalize already handles a missing handoff and a session must never be trapped.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bashRefusal, handoffRefusal, sessionIssue, snapshot } from "../src/core.js";

function guard(pi) {
	const role = process.env.KATA_AUTHOR, id = sessionIssue(process.env.ROUNDHOUSE_SESSION);
	pi.on("tool_call", (event, ctx) => {
		if (event.toolName !== "bash" || typeof event.input?.command !== "string") return;
		let check = null;
		try { check = JSON.parse(readFileSync(join(ctx.cwd, ".roundhouse.json"), "utf8")).check; } catch {} // none: no check to refuse
		const reason = bashRefusal(event.input.command, { role, check, id });
		if (reason) return { block: true, reason };
	});
	if (!id) return;
	const show = async (cwd) => {
		const r = await pi.exec("kata", ["show", id, "--json"], { cwd, timeout: 10_000 });
		if (r.code !== 0) throw new Error(r.stderr);
		return JSON.parse(r.stdout);
	};
	let start, refusals = 0; // start: work.handoff as the session found it (undefined: unread)
	pi.on("session_start", async (_event, ctx) => {
		if (ctx.agent?.kind === "sub") return;
		try { start = snapshot(await show(ctx.cwd)).meta.handoff; } catch {}
	});
	pi.on("session_stop", async (_event, ctx) => {
		if (refusals >= 3) return;
		let shown;
		try { shown = await show(ctx.cwd); } catch { return; }
		const reason = handoffRefusal(id, start, shown);
		if (!reason) return;
		refusals++;
		return { decision: "block", reason };
	});
}

export default function oneShot(pi) {
	if (process.env.ROUNDHOUSE_MANAGED === "1") guard(pi);
	pi.on("session_start", (_event, ctx) => {
		const out = process.env.ROUNDHOUSE_OMP;
		if (out && ctx.agent?.kind !== "sub") writeFileSync(out, JSON.stringify({ id: ctx.sessionManager.getSessionId(), file: ctx.sessionManager.getSessionFile() }));
	});
	const subagentModel = process.env.ROUNDHOUSE_SUBAGENT_MODEL;
	if (subagentModel) pi.on("before_subagent_spawn", () => ({ model: subagentModel, note: "roundhouse route.subagents" }));
	let timer;
	pi.on("agent_end", (_event, ctx) => {
		// The pause lets a mechanical "Continue" nudge start its run before the check. A later
		// agent_end restarts the pause, so only one check is ever pending.
		clearTimeout(timer);
		timer = setTimeout(() => {
			if (ctx.isIdle() && !ctx.hasPendingMessages()) ctx.shutdown();
		}, 10_000);
	});

	const file = process.env.ROUNDHOUSE_STATE;
	if (!file) return;
	const now = () => new Date().toISOString();
	const tools = new Map(); // the main agent's running tools by call id, oldest first
	let base = "working", approvals = 0, state = null, since = now();
	const write = (s) => {
		writeFileSync(`${file}.tmp`, JSON.stringify(s));
		renameSync(`${file}.tmp`, file);
	};
	const report = () => {
		const s = approvals ? "waiting_approval" : [...tools.values()].some((t) => t.name === "ask") ? "waiting_input" : base;
		if (s !== state) { state = s; since = now(); }
		write({ state, since, activity: now(), tool: tools.values().next().value ?? null });
	};
	// A subagent runs its own copy of this extension, so its events only move the main session's activity in
	// the file (sync read and write: nothing else runs between them); the main agent's set its state.
	const on = (name, fn = () => {}) => pi.on(name, (event, ctx) => {
		if (ctx.agent?.kind !== "sub") { fn(event); return report(); }
		try { write({ ...JSON.parse(readFileSync(file, "utf8")), activity: now() }); } catch {} // no main state yet: nothing to move
	});
	on("agent_start", () => { base = "working"; });
	on("agent_end", () => { base = "idle"; tools.clear(); approvals = 0; });
	on("message_end");
	on("tool_execution_start", (e) => {
		const command = e.toolName === "bash" && typeof e.args?.command === "string" ? e.args.command.slice(0, 200) : undefined;
		tools.set(e.toolCallId, { name: e.toolName, ...(command !== undefined && { command }), since: now() });
	});
	on("tool_execution_end", (e) => { tools.delete(e.toolCallId); });
	on("tool_approval_requested", () => { approvals++; });
	on("tool_approval_resolved", () => { approvals = Math.max(0, approvals - 1); });
}
