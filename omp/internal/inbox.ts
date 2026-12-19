// Delivers what the loop writes to ROUNDHOUSE_INBOX (src/loop/inbox.ts) to the main agent, each line once, polled every
// second: a steer while it works, a new turn while it's idle. No deliverAs: omp's explicit "steer" queues even when
// idle, and a queued message would keep the idle shutdown from ever ending the session. The offset read so far is
// kept in <inbox>.offset, written before the lines are sent, so a relaunched omp of the same run delivers only what
// came after. A live answer (src/loop/inbox.ts answerRefusal decides) is sent as a "steer" message, which omp takes as
// the answer; each gets one receipt line {id, ok, why?} in <inbox>.answers. A loop message is never an answer or an
// approval (src/loop/interaction.ts): while a question is open or a tool approval pending it is held here and sent once
// neither is (omp would otherwise take it into the open question, which then took no answer). A held message the
// process dies with is past the offset and never sent: indeterminate, as any line taken and not yet delivered.
// A person's steer (roundhouse agent steer) is held and sent as a loop message is, and gets a receipt once sent. An
// answer or steer checked against another run of the session's omp (its generation, Live.generation) is refused with a
// receipt, never delivered to this one.
// live.unread tells the idle rule (omp/internal/idle.ts) a line is waiting, held or unread; once that rule has asked
// omp to end (live.closing), nothing more is taken.
import { appendFileSync, readFileSync } from "node:fs";
import type { OmpApi } from "./api.ts";
import { answerRefusal, generationRefusal, readInbox } from "../../src/loop/inbox.ts";
import { interactionRefusal, type Waiting } from "../../src/loop/interaction.ts";
import { atomicWrite } from "../../src/runtime/files.ts";
import { openAsk, pendingApprovals, type Live } from "./live.ts";

export function registerInbox(pi: OmpApi, live: Live) {
	const delivered = new Set<unknown>(); // ask ids this process already delivered an answer to
	const held: { text: string; steer?: string }[] = []; // loop messages and steers (their id) taken while a question or approval was open, in order
	const inbox = process.env.ROUNDHOUSE_INBOX;
	const waiting = (): Waiting => {
		const ask = openAsk(live);
		return { questions: ask ? [String(ask.id)] : [], permissions: [...pendingApprovals].map((id) => (id == null ? null : String(id))), hold: null };
	};
	if (inbox) pi.on("session_start", (_event, ctx) => {
		if (ctx.agent?.kind === "sub") return; // a subagent's copy shares the env: only the main session reads it
		const kept = `${inbox}.offset`;
		let offset = 0;
		try { offset = Number(readFileSync(kept, "utf8")) || 0; } catch {} // none yet: this run's first omp
		live.unread = () => held.length > 0 || readInbox(inbox, offset).offset !== offset;
		// ctx.setInterval: a throw in a raw timer would end the session
		ctx.setInterval(() => {
			if (live.closing) return;
			const got = readInbox(inbox, offset);
			const receipt = (id: string, why: string | null) => { try { appendFileSync(`${inbox}.answers`, `${JSON.stringify(why ? { id, ok: false, why } : { id, ok: true })}\n`); } catch {} };
			if (got.offset !== offset) {
				atomicWrite(kept, String(got.offset));
				offset = got.offset;
				held.push(...got.texts.map((text) => ({ text })));
				for (const s of got.steers) {
					const why = generationRefusal(s, live.generation);
					if (why) receipt(s.id, why); else held.push({ text: s.text, steer: s.id });
				}
				for (const a of got.answers) {
					let why = answerRefusal(a, Date.now(), delivered, waiting(), live.generation);
					if (!why) {
						try { pi.sendUserMessage(a.text, { deliverAs: "steer" }); delivered.add(a.ask); } catch { why = "omp wouldn't take it"; }
					}
					receipt(a.id, why);
				}
			}
			// an answer sent above ends its ask only once omp takes it: the messages wait for a later tick
			if (held.length && interactionRefusal({ kind: "steer" }, waiting()) === null) for (const m of held.splice(0)) {
				let why: string | null = null;
				try { if (m.steer) pi.sendUserMessage(m.text); else pi.sendUserMessage(m.text, { attribution: "agent" }); } catch { why = "omp wouldn't take it"; } // a person's steer is theirs, the loop's attributed to the agent
				if (m.steer) receipt(m.steer, why);
			}
		}, 1_000);
	});
}
