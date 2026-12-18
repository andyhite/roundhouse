// Run a session's verification through the real queue and guard, with progress and cancellation but no shell deadline.
// roundhouse verify's stdout and stderr go to one temp file, read as it grows and once more at the exit, not to pipes:
// under a loaded check bun lost a stand-in's whole stderr from a pipe (even with 5 s to drain it after the exit), and a
// background process the check leaves may hold a pipe open for good; a file holds every byte written before the exit.
import { spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onExit } from "../runtime/command.ts";
import { BIN, TOOL } from "../runtime/tool-root.ts";

const TAIL = 8000;
const POLL = 250;

export async function verifySession(cwd: string, fresh: boolean, signal?: AbortSignal, progress?: (line: string) => void,
	{ bin = join(TOOL, BIN, "roundhouse"), grace = 10_000 }: { bin?: string; grace?: number } = {}) {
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
			progress?.(l);
		}
	};
	let kill: NodeJS.Timeout | undefined, poll: NodeJS.Timeout | undefined;
	let code: number | null | undefined, sig: NodeJS.Signals | null | undefined, error: Error | undefined;
	try {
		const child = spawn(bin, ["verify", "--pre", ...(fresh ? ["--fresh"] : [])], { cwd, env: process.env, stdio: ["ignore", fd, fd] });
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
	return `${what} passed: roundhouse verify exited 0\n${tail}`;
}
