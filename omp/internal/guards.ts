// Intercept commands in every agent. Only the main agent gets issue context and must leave a handoff.
import { CONFIG, isObject } from "../../src/config/load.ts";
import { bashRefusal, sessionIssue } from "../../src/integrations/session-guard.ts";
import { handoffRefusal, snapshot } from "../../src/issues/handoff.ts";
import { compactionContext } from "../../src/issues/session-context.ts";
import { normalizeShow, type KataShow } from "../../src/issues/status.ts";
import type { OmpApi } from "./api.ts";
import { registerHandoff } from "./handoff.ts";

export function registerGuards(pi: OmpApi) {
	const role = process.env.KATA_AUTHOR, id = sessionIssue(process.env.ROUNDHOUSE_SESSION);
	// The check is main's committed one (as verify and merge run it), read from git so a branch's own copy of the file
	// can't change what's refused and a session in a subdirectory still finds it. When main's copy can't be read (git
	// fails or times out, the file isn't JSON), the last one read in this process stands; with none yet, the copy at
	// the session's HEAD; with neither, there is no check to refuse.
	let lastMain: Record<string, unknown> | undefined;
	const read = async (ref: string, cwd: string): Promise<Record<string, unknown> | undefined> => {
		try {
			const r = await pi.exec("git", ["show", `${ref}:${CONFIG}`], { cwd, timeout: 10_000 });
			if (r.code === 0) { const parsed: unknown = JSON.parse(r.stdout); return isObject(parsed) ? parsed : {}; }
		} catch {}
	};
	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName !== "bash" || typeof event.input?.command !== "string") return;
		lastMain = (await read("refs/heads/main", ctx.cwd)) ?? lastMain;
		const config = lastMain ?? (await read("HEAD", ctx.cwd)) ?? {};
		const reason = bashRefusal(event.input.command, { role, check: config.check, precheck: config.precheck, id });
		if (reason) return { block: true, reason };
	});
	const show = async (id: string, cwd: string): Promise<KataShow> => {
		const r = await pi.exec("kata", ["show", id, "--json"], { cwd, timeout: 10_000 });
		if (r.code !== 0) throw new Error(r.stderr);
		return normalizeShow(JSON.parse(r.stdout));
	};
	const issue = process.env.ROUNDHOUSE_ISSUE;
	let lastIds: string[] = [];
	pi.on("session.compacting", async (_event, ctx) => {
		if (!issue || ctx.agent?.kind === "sub") return;
		let shown: KataShow | null = null;
		try { shown = await show(issue, ctx.cwd); } catch {}
		const { context, ids } = compactionContext(issue, role ?? "agent", shown, lastIds);
		lastIds = ids;
		return { context };
	});
	if (!id) return;
	// start: work.handoff as the session found it (undefined: unread); handed: the handoff tool succeeded in this process
	let start: unknown, handed = false, refusals = 0;
	registerHandoff(pi, id, role, () => { handed = true; });
	pi.on("session_start", async (_event, ctx) => {
		if (ctx.agent?.kind === "sub") return;
		try { start = snapshot(await show(id, ctx.cwd)).meta.handoff; } catch {}
	});
	pi.on("session_stop", async (_event, ctx) => {
		if (ctx.agent?.kind === "sub" || handed || refusals >= 3) return;
		let shown: KataShow;
		try { shown = await show(id, ctx.cwd); } catch { return; }
		const reason = handoffRefusal(id, start, shown);
		if (!reason) return;
		refusals++;
		return { decision: "block", reason };
	});
}
