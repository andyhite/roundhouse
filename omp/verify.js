// Loaded by roundhouse (src/loop.js) through `omp -e`, beside one-shot.js. Gives the session a `verify` tool that runs
// this checkout's `roundhouse verify --pre [--fresh]` (src/verify.js keeps the queue, the slot and the signed result) in the
// session's cwd with its env, so its ticket names ROUNDHOUSE_SESSION and the loop's watch treats a wait here as
// waiting in line. --pre: HEAD's committed `precheck` when .roundhouse.json has one (the full check then runs at merge),
// else the full check; the result says which ran, from verify's `roundhouse verify: precheck …` line. A bash call has a
// deadline and may be moved to the background; this tool has none beyond
// roundhouse verify's own wait bound, and its call ends only with the check. Each `roundhouse verify:` line (its place
// in line and who holds the slots) goes out as a progress update. Returns the exit status and the output's tail; a
// non-zero exit is a tool error carrying that tail, which says the check failed only when it ran: roundhouse verify's
// own last line `roundhouse verify: … nothing ran` (as src/loop.js reads it) means it didn't, and exit 75 means it
// gave up waiting for a slot. A call whose signal is already aborted starts nothing. Aborting the call (Esc) sends
// roundhouse verify SIGTERM, which ends a wait at once or passes the signal to the check's process group, and returns
// once it has exited, so the slot is free; one that hasn't exited after the grace is KILLed (its guard then ends the
// check's group). The evaluator never runs the check itself (roundhouse merge does): it gets no tool.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { onExit } from "../src/command.js";

const BIN = fileURLToPath(new URL("../bin/roundhouse", import.meta.url));
const TAIL = 8000;
const DRAIN = 5000;

export default function verify(pi) { tool(pi); }

// bin and grace are seams for tests (test/verify-tool.test.js): a stand-in roundhouse and a short grace.
export function tool(pi, { bin = BIN, grace = 10_000 } = {}) {
	if (process.env.KATA_AUTHOR === "evaluator") return;
	const z = pi.zod;
	pi.registerTool({
		name: "verify",
		label: "Verify",
		description: "Run this project's configured check once through `roundhouse verify --pre`: it waits its turn behind the repo's other checks (progress says its place in line and who holds the turn), then runs the check and returns its exit status and the output's tail. When .roundhouse.json sets `precheck`, it runs that precheck instead (its own line, never behind a full check) and the result says so; the full check then runs at merge. A failing check is an error with the failing output. No timeout to set: the call ends when the check does. `fresh` skips reusing a recorded pass of this clean commit.",
		parameters: z.object({ fresh: z.boolean().optional().describe("run the check even if this clean commit already has a recorded pass") }),
		loadMode: "essential",
		async execute(_id, params, signal, onUpdate, ctx) {
			if (signal?.aborted) throw new Error("cancelled before roundhouse verify started; nothing ran");
			const child = spawn(bin, ["verify", "--pre", ...(params?.fresh ? ["--fresh"] : [])], { cwd: ctx.cwd, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
			let out = "", line = "", what = "the check";
			const add = (s) => { out = (out + s).slice(-4 * TAIL); };
			child.stdout.on("data", (b) => add(b.toString()));
			child.stderr.on("data", (b) => {
				const s = b.toString();
				add(s);
				const lines = (line + s).split("\n");
				line = lines.pop();
				for (const l of lines) if (l.startsWith("roundhouse verify:")) {
					if (l.startsWith("roundhouse verify: precheck ")) what = "the precheck";
					onUpdate?.({ content: [{ type: "text", text: l }] });
				}
			});
			let kill;
			const stop = () => {
				child.kill("SIGTERM");
				kill = setTimeout(() => child.kill("SIGKILL"), grace);
			};
			signal?.addEventListener("abort", stop, { once: true });
			const closed = new Promise((resolve) => child.on("close", resolve));
			// onExit, not the exit event alone: bun can drop it (src/command.js), which would leave the call waiting for good
			const { code, sig, error } = await new Promise((resolve) => {
				const unwatch = onExit(child, (code, sig) => resolve({ code, sig }));
				child.on("error", (error) => { unwatch(); resolve({ error }); });
			});
			signal?.removeEventListener("abort", stop);
			clearTimeout(kill);
			if (error) throw new Error(`couldn't run ${bin}: ${error.message}`);
			// exit, not close: a background process the check left may keep the pipes open; give the last output a few
			// seconds (under load the pipes' last data can land well after the exit: 1 s lost a stand-in's whole stderr)
			await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, DRAIN))]);
			const tail = out.trim().slice(-TAIL) || "(no output)";
			const status = code ?? `signal ${sig}`;
			if (signal?.aborted) throw new Error(`cancelled: roundhouse verify ended (exit ${status})\n${tail}`);
			if (code !== 0 && /^roundhouse verify: .*nothing ran\b/.test(tail.split("\n").at(-1))) {
				throw new Error(code === 75
					? `gave up waiting for a verification slot; nothing ran. Call verify again.\n${tail}`
					: `roundhouse verify couldn't run ${what} (exit ${status}); nothing ran.\n${tail}`);
			}
			if (code !== 0) throw new Error(`${what} failed: roundhouse verify exited ${status}\n${tail}`);
			return { content: [{ type: "text", text: `${what} passed: roundhouse verify exited 0\n${tail}` }], details: { exit: code } };
		},
	});
}
