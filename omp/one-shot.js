// Loaded by roundhouse (src/loop.js) through `omp -e`. Ends the session once the agent has finished
// and stayed idle, so the shell records its exit and the loop can finalize it before admitting more work.
// Writes {id, file} of this omp session to ROUNDHOUSE_OMP, so the loop logs its id and cost.
import { writeFileSync } from "node:fs";

export default function oneShot(pi) {
	pi.on("session_start", (_event, ctx) => {
		const out = process.env.ROUNDHOUSE_OMP;
		if (out && ctx.agent?.kind !== "sub") writeFileSync(out, JSON.stringify({ id: ctx.sessionManager.getSessionId(), file: ctx.sessionManager.getSessionFile() }));
	});
	let timer;
	pi.on("agent_end", (_event, ctx) => {
		// The pause lets a mechanical "Continue" nudge start its run before the check. A later
		// agent_end restarts the pause, so only one check is ever pending.
		clearTimeout(timer);
		timer = setTimeout(() => {
			if (ctx.isIdle() && !ctx.hasPendingMessages()) ctx.shutdown();
		}, 10_000);
	});
}
