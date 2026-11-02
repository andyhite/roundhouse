// Loaded by build-loop (src/loop.js) through `omp -e`. Ends the session once the agent has finished
// and stayed idle, so the shell records its exit and the loop can finalize it before admitting more work.
export default function oneShot(pi) {
	pi.on("agent_end", (_event, ctx) => {
		// The pause lets a mechanical "Continue" nudge start its run before the check.
		setTimeout(() => {
			if (ctx.isIdle() && !ctx.hasPendingMessages()) ctx.shutdown();
		}, 10_000);
	});
}
