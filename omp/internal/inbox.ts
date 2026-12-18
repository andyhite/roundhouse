// Delivers what the loop writes to ROUNDHOUSE_INBOX (src/loop/inbox.ts) to the main agent, each line once, polled every
// second: a steer while it works, a new turn while it's idle. No deliverAs: omp's explicit "steer" queues even when
// idle, and a queued message would keep the idle shutdown from ever ending the session. The offset read so far is
// kept in <inbox>.offset, written before the lines are sent, so a relaunched omp of the same run delivers only what
// came after. A live answer (src/loop/inbox.ts answerRefusal decides) is sent as a "steer" message, which omp takes as
// the answer; each gets one receipt line {id, ok, why?} in <inbox>.answers. live.unread tells the idle rule
// (omp/internal/idle.ts) a line is waiting; once that rule has asked omp to end (live.closing), nothing more is taken.
import { appendFileSync, readFileSync } from "node:fs";
import type { OmpApi } from "./api.ts";
import { answerRefusal, readInbox } from "../../src/loop/inbox.ts";
import { atomicWrite } from "../../src/runtime/files.ts";
import { openAsk, pendingApprovals, type Live } from "./live.ts";

export function registerInbox(pi: OmpApi, live: Live) {
	const delivered = new Set<unknown>(); // ask ids this process already delivered an answer to
	const inbox = process.env.ROUNDHOUSE_INBOX;
	if (inbox) pi.on("session_start", (_event, ctx) => {
		if (ctx.agent?.kind === "sub") return; // a subagent's copy shares the env: only the main session reads it
		const kept = `${inbox}.offset`;
		let offset = 0;
		try { offset = Number(readFileSync(kept, "utf8")) || 0; } catch {} // none yet: this run's first omp
		live.unread = () => readInbox(inbox, offset).offset !== offset;
		// ctx.setInterval: a throw in a raw timer would end the session
		ctx.setInterval(() => {
			if (live.closing) return;
			const got = readInbox(inbox, offset);
			if (got.offset === offset) return;
			atomicWrite(kept, String(got.offset));
			offset = got.offset;
			for (const text of got.texts) pi.sendUserMessage(text, { attribution: "agent" });
			for (const a of got.answers) {
				let why = answerRefusal(a, Date.now(), delivered, pendingApprovals.size > 0, openAsk(live));
				if (!why) {
					try { pi.sendUserMessage(a.text, { deliverAs: "steer" }); delivered.add(a.ask); } catch { why = "omp wouldn't take it"; }
				}
				try { appendFileSync(`${inbox}.answers`, `${JSON.stringify(why ? { id: a.id, ok: false, why } : { id: a.id, ok: true })}\n`); } catch {}
			}
		}, 1_000);
	});
}
