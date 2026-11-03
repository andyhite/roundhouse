import { spawn } from "node:child_process";
import { constants } from "node:os";

// Short control operations have a deadline; project builds opt out with timeout: 0.
// Kill the owned process group, not just a shell that might leave children holding its pipes.
// An aborted `signal` stops the command the same way (a draining loop stops its main check).
export function runCommand(cmd, { cwd, env = process.env, timeout = 60_000, signal } = {}) {
	return new Promise((resolve) => {
		let out = "", err = "", error = null, timedOut = false;
		const p = spawn(cmd[0], cmd.slice(1), { cwd, env, detached: timeout > 0 || !!signal, stdio: ["ignore", "pipe", "pipe"] });
		p.stdout.setEncoding("utf8").on("data", (text) => { out += text; });
		p.stderr.setEncoding("utf8").on("data", (text) => { err += text; });
		p.on("error", (e) => { error = e; });
		const kill = () => {
			try { process.kill(-p.pid, "SIGKILL"); } catch { p.kill("SIGKILL"); }
			p.stdout.destroy();
			p.stderr.destroy();
		};
		const timer = timeout > 0 ? setTimeout(() => { timedOut = true; kill(); }, timeout) : null;
		if (signal?.aborted) kill();
		else signal?.addEventListener("abort", kill, { once: true });
		p.once("close", (code, signal) => {
			clearTimeout(timer);
			const detail = error?.message ?? (err.trim() || (signal ? `${cmd[0]} terminated by ${signal}` : ""));
			resolve({
				code: timedOut ? 124 : error ? 127 : code ?? 128 + (constants.signals[signal] ?? 0), signal: signal ?? null, out: out.trim(), timedOut,
				err: timedOut ? `${cmd.slice(0, 3).join(" ")} timed out after ${timeout}ms; its outcome may be unknown.${detail ? `\n${detail}` : ""}` : detail,
			});
		});
	});
}
