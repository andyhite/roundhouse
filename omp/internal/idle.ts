// Ends the session once the agent has finished and stayed idle. A session omp is retrying isn't finished, nor is one
// the provider's usage limit stopped, when `omp usage --json` says when the limit resets (src/status/reported.ts
// usageResetAt): it stays open until the loop's message starts its next turn. No reset known, it ends as any finished
// session does. Nor is one whose inbox holds a line it hasn't taken yet (it polls once a second): that line starts the
// next turn. Once it asks omp to end, the inbox takes nothing more (omp/internal/inbox.ts), so a line the loop writes
// after that stays unread, never taken and lost; a turn that starts anyway (rpc-ui acts on the request only at its next
// stdin frame) lifts that.
import type { OmpApi, OmpContext } from "./api.ts";
import { isObject } from "../../src/config/load.ts";
import { usageResetAt } from "../../src/status/reported.ts";
import { pendingApprovals, type Live } from "./live.ts";

export function registerIdle(pi: OmpApi, live: Live) {
	let timer: NodeJS.Timeout | undefined, retrying = false, looking = false;
	// The pause lets a mechanical "Continue" nudge start its run before the check. A check that finds the
	// session busy pauses again, so a finished session always ends without a further agent_end; the
	// clearTimeout keeps only one check pending.
	const pause = (ctx: OmpContext) => {
		clearTimeout(timer);
		timer = setTimeout(() => {
			if (!retrying && !live.usageLimit && !looking && ctx.isIdle() && !ctx.hasPendingMessages() && !live.unread()) { live.closing = true; ctx.shutdown(); }
			else pause(ctx);
		}, 10_000);
	};
	pi.on("agent_end", (_event, ctx) => { if (ctx.agent?.kind !== "sub") pendingApprovals.clear(); pause(ctx); }); // no approval outlives the main agent's turn
	// Called for every error stop of the main agent, a failed attempt of omp's own retry included, one lookup at a time.
	pi.on("agent_end", async (event, ctx) => {
		const last = event?.messages?.at(-1);
		if (ctx.agent?.kind === "sub" || looking || last?.role !== "assistant" || last.stopReason !== "error") return;
		looking = true;
		try {
			const provider = last.provider ?? ctx.models?.current?.()?.provider;
			const r = await pi.exec("omp", ["usage", "--json"], { cwd: ctx.cwd, timeout: 30_000 });
			let reports: unknown;
			if (r.code === 0) { const parsed: unknown = JSON.parse(r.stdout); reports = isObject(parsed) ? parsed.reports : undefined; }
			const at = r.code === 0 ? usageResetAt(reports, provider, Date.now()) : null;
			if (at !== null) live.usageLimit = { resetsAt: new Date(at).toISOString(), model: last.model ? `${provider}/${last.model}` : provider, error: String(last.errorMessage ?? "").split("\n")[0].slice(0, 200) };
		} catch {} // omp can't say: an ordinary stop
		looking = false;
		live.rewrite();
		pause(ctx);
	});
	pi.on("agent_start", (_event, ctx) => { if (ctx.agent?.kind !== "sub") { live.usageLimit = null; live.closing = false; } }); // the loop's nudge, or anyone's prompt: working again
	pi.on("auto_retry_start", (_event, ctx) => { if (ctx.agent?.kind !== "sub") retrying = true; });
	pi.on("auto_retry_end", (_event, ctx) => { if (ctx.agent?.kind !== "sub") { retrying = false; pause(ctx); } });
}
