// Loaded by roundhouse (src/loop/loop.ts) through `omp -e`, beside one-shot.ts. Gives the session a `verify` tool that runs
// this checkout's `roundhouse verify --pre [--fresh]` (src/publish/verify.ts keeps the queue, the slot and the signed result) in the
// session's cwd with its env, so its ticket names ROUNDHOUSE_SESSION and the loop's watch treats a wait here as
// waiting in line. --pre: HEAD's committed `precheck` when .roundhouse/config.json has one (the full check then runs at merge),
// else the full check; the result says which ran, from verify's `roundhouse verify: precheck …` line. A bash call has a
// deadline and may be moved to the background; this tool has none beyond
// roundhouse verify's own wait bound, and its call ends only with the check. Each `roundhouse verify:` line (its place
// in line and who holds the slots) goes out as a progress update. Returns the exit status and the output's tail; a
// non-zero exit is a tool error carrying that tail, which says the check failed only when it ran: roundhouse verify's
// own last line `roundhouse verify: … nothing ran` (as src/loop/loop.ts reads it) means it didn't, and exit 75 means it
// gave up waiting for a slot. A call whose signal is already aborted starts nothing. Aborting the call (Esc) sends
// roundhouse verify SIGTERM, which ends a wait at once or passes the signal to the check's process group, and returns
// once it has exited, so the slot is free; one that hasn't exited after the grace is KILLed (its guard then ends the
// check's group). The evaluator never runs the check itself (roundhouse merge does): it gets no tool.
// roundhouse verify's stdout and stderr go to one temp file, read as it grows and once more at the exit, not to pipes:
// under a loaded check bun lost a stand-in's whole stderr from a pipe (even with 5 s to drain it after the exit), and a
// background process the check leaves may hold a pipe open for good; a file holds every byte written before the exit.
import { spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { onExit } from "../../src/runtime/command.ts";
import type { OmpApi } from "../../src/integrations/omp-api.ts";

const BIN = fileURLToPath(new URL("../../bin/roundhouse", import.meta.url));
const TAIL = 8000;
const POLL = 250;

export default function verify(pi: OmpApi) { tool(pi); }

// bin and grace are seams for tests (test/omp/extensions/verify.test.js): a stand-in roundhouse and a short grace.
export function tool(pi: OmpApi, { bin = BIN, grace = 10_000 }: { bin?: string; grace?: number } = {}) {
	if (process.env.KATA_AUTHOR === "evaluator") return;
	const z = pi.zod;
	pi.registerTool<{ fresh?: boolean }>({
		name: "verify",
		label: "Verify",
		description: "Run this project's configured check once through `roundhouse verify --pre`: it waits its turn behind the repo's other checks (progress says its place in line and who holds the turn), then runs the check and returns its exit status and the output's tail. When .roundhouse/config.json sets `precheck`, it runs that precheck instead (its own line, never behind a full check) and the result says so; the full check then runs at merge. A failing check is an error with the failing output. No timeout to set: the call ends when the check does. `fresh` skips reusing a recorded pass of this clean commit.",
		parameters: z.object({ fresh: z.boolean().optional().describe("run the check even if this clean commit already has a recorded pass") }),
		loadMode: "essential",
		async execute(_id, params, signal, onUpdate, ctx) {
			if (signal?.aborted) throw new Error("cancelled before roundhouse verify started; nothing ran");
			const dir = mkdtempSync(join(tmpdir(), "roundhouse-verify-out-"));
			const fd = openSync(join(dir, "out"), "w+");
			let out = "", line = "", what = "the check", pos = 0;
			const buf = Buffer.alloc(64 * 1024), utf8 = new TextDecoder();
			// pread from where the last read stopped: the child's writes move the shared offset, our reads don't
			const read = () => {
				let n, s = "";
				while ((n = readSync(fd, buf, 0, buf.length, pos)) > 0) { pos += n; s += utf8.decode(buf.subarray(0, n), { stream: true }); }
				if (!s) return;
				out = (out + s).slice(-4 * TAIL);
				const lines = (line + s).split("\n");
				line = lines.pop() ?? "";
				for (const l of lines) if (l.startsWith("roundhouse verify:")) {
					if (l.startsWith("roundhouse verify: precheck ")) what = "the precheck";
					onUpdate?.({ content: [{ type: "text", text: l }] });
				}
			};
			let kill: NodeJS.Timeout | undefined, poll: NodeJS.Timeout | undefined;
			let code: number | null | undefined, sig: NodeJS.Signals | null | undefined, error: Error | undefined;
			try {
				const child = spawn(bin, ["verify", "--pre", ...(params?.fresh ? ["--fresh"] : [])], { cwd: ctx.cwd, env: process.env, stdio: ["ignore", fd, fd] });
				const stop = () => {
					child.kill("SIGTERM");
					kill = setTimeout(() => child.kill("SIGKILL"), grace);
				};
				signal?.addEventListener("abort", stop, { once: true });
				poll = setInterval(read, POLL);
				// onExit, not the exit event alone: bun can drop it (src/runtime/command.ts), which would leave the call waiting for good
				({ code, sig, error } = await new Promise<{ code?: number | null; sig?: NodeJS.Signals | null; error?: Error }>((resolve) => {
					const unwatch = onExit(child, (code, sig) => resolve({ code, sig }));
					child.on("error", (error) => { unwatch(); resolve({ error }); });
				}));
				signal?.removeEventListener("abort", stop);
				read();
			} finally {
				clearInterval(poll);
				clearTimeout(kill);
				closeSync(fd);
				rmSync(dir, { recursive: true, force: true });
			}
			if (error) throw new Error(`couldn't run ${bin}: ${error.message}`);
			const tail = out.trim().slice(-TAIL) || "(no output)";
			const status = code ?? `signal ${sig}`;
			if (signal?.aborted) throw new Error(`cancelled: roundhouse verify ended (exit ${status})\n${tail}`);
			if (code !== 0 && /^roundhouse verify: .*nothing ran\b/.test(tail.split("\n").at(-1) ?? "")) {
				throw new Error(code === 75
					? `gave up waiting for a verification slot; nothing ran. Call verify again.\n${tail}`
					: `roundhouse verify couldn't run ${what} (exit ${status}); nothing ran.\n${tail}`);
			}
			if (code !== 0) throw new Error(`${what} failed: roundhouse verify exited ${status}\n${tail}`);
			return { content: [{ type: "text", text: `${what} passed: roundhouse verify exited 0\n${tail}` }], details: { exit: code } };
		},
	});
}
