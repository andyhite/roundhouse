// Only generators get the native tool. Keep queue updates and cancellation on the active tool call.
import { verifySession } from "../../src/publish/session-verify.ts";
import type { OmpApi } from "./api.ts";

export function registerVerify(pi: OmpApi, options?: { bin?: string; grace?: number }) {
	if (process.env.KATA_AUTHOR === "evaluator") return;
	const z = pi.zod;
	pi.registerTool<{ fresh?: boolean }>({
		name: "verify",
		label: "Verify",
		description: "Run this project's configured check once through `roundhouse verify --pre`: it waits its turn behind the repo's other checks (progress says its place in line and who holds the turn), then runs the check and returns its exit status and the output's tail. When .roundhouse/config.json sets `precheck`, it runs that precheck instead (its own line, never behind a full check) and the result says so; the full check then runs at merge. A failing check is an error with the failing output. No timeout to set: the call ends when the check does. `fresh` skips reusing a recorded pass of this clean commit.",
		parameters: z.object({ fresh: z.boolean().optional().describe("run the check even if this clean commit already has a recorded pass") }),
		loadMode: "essential",
		async execute(_id, params, signal, onUpdate, ctx) {
			const text = await verifySession(ctx.cwd, !!params?.fresh, signal,
				(line) => onUpdate?.({ content: [{ type: "text", text: line }] }), options);
			return { content: [{ type: "text", text }], details: { exit: 0 } };
		},
	});
}
