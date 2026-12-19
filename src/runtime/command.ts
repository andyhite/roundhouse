import { spawn, type ChildProcess } from "node:child_process";
import { constants } from "node:os";
import { dlopen } from "bun:ffi";

// Stops pid's whole process tree. On macOS and Linux that is its process group (pid leads one: it was spawned
// detached), sent signal; throws as process.kill does when the group is gone. Windows has neither groups nor signals:
// `taskkill /T /F` ends pid and every process it started, forcibly, whatever the signal (started, not awaited).
// ponytail: taskkill /T walks parent pids, so a grandchild whose parent already exited is missed; a Job Object
// would catch it, if bun ever offers one.
export type SpawnFn = typeof spawn;
export interface KillOptions { platform?: NodeJS.Platform; kill?: (pid: number, signal: NodeJS.Signals) => unknown; spawn?: SpawnFn }
export function killTree(pid: number, signal: NodeJS.Signals, { platform = process.platform, kill = (p, s) => process.kill(p, s), spawn: start = spawn }: KillOptions = {}): void {
	if (platform !== "win32") return void kill(-pid, signal);
	start("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => {});
}

// Short control operations have a deadline; project builds opt out with timeout: 0.
// Kill the owned process tree (killTree), not just a shell that might leave children holding its pipes.
// An aborted `signal` stops the command the same way (a draining loop stops its main check); once the command has
// finished, an abort signals nothing: its process group is reaped and the pid may already be someone else's.
// spawn: node's child_process.spawn, or a test's stand-in (Windows' taskkill goes through it too). trim: false keeps
// the output as printed (a leading space can be data: the first entry of `git status --porcelain -z`). platform:
// process.platform's names; on Windows the command isn't detached (no groups there; it would get a console of its own).
// grace (ms): a deadline or an abort first TERMs the tree, as a check's checks.timeout does, and KILLs it only if it is
// still running that long after. input: a string written to the command's stdin, then closed (else stdin is /dev/null);
// a command that exits without reading it all loses the rest (EPIPE, ignored), as a shell pipe's reader would.
export interface CommandOptions { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number; signal?: AbortSignal; spawn?: SpawnFn; trim?: boolean; platform?: NodeJS.Platform; grace?: number; input?: string }
export interface CommandResult { code: number; signal: NodeJS.Signals | null; out: string; err: string; timedOut: boolean }
export type RunCommand = (cmd: string[], opts?: CommandOptions) => Promise<CommandResult>;
export function runCommand(cmd: string[], { cwd, env = process.env, timeout = 60_000, signal, spawn: start = spawn, trim = true, platform = process.platform, grace = 0, input }: CommandOptions = {}): Promise<CommandResult> {
	return new Promise((resolve) => {
		let out = "", err = "", error: Error | null = null, timedOut = false, killed = false, done = false, gone = 0, termed: ReturnType<typeof setTimeout> | undefined;
		const p = start(cmd[0], cmd.slice(1), { cwd, env, detached: platform !== "win32" && (timeout > 0 || !!signal), windowsHide: true, stdio: [input == null ? "ignore" : "pipe", "pipe", "pipe"] });
		if (input != null) p.stdin?.on("error", () => {}).end(input);
		// stdout and stderr are always piped (stdio above), so they exist
		const stdout = p.stdout!, stderr = p.stderr!;
		stdout.setEncoding("utf8").on("data", (text) => { out += text; });
		stderr.setEncoding("utf8").on("data", (text) => { err += text; });
		p.on("error", (e) => { error = e; });
		const hard = () => {
			killed = true;
			if (p.pid) try { killTree(p.pid, "SIGKILL", { platform, spawn: start }); } catch { p.kill("SIGKILL"); }
			else p.kill("SIGKILL");
			stdout.destroy();
			stderr.destroy();
		};
		const kill = () => {
			if (!grace || !p.pid) return hard();
			if (termed) return;
			try { killTree(p.pid, "SIGTERM", { platform, spawn: start }); } catch {}
			termed = setTimeout(hard, grace);
		};
		const timer = timeout > 0 ? setTimeout(() => { timedOut = true; kill(); }, timeout) : undefined;
		if (signal?.aborted) kill();
		else signal?.addEventListener("abort", kill, { once: true });
		const finish = (code: number | null, sig: NodeJS.Signals | null) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			clearTimeout(termed);
			clearInterval(watch);
			signal?.removeEventListener("abort", kill);
			const detail = (error as Error | null)?.message ?? (err.trim() || (sig ? `${cmd[0]} terminated by ${sig}` : ""));
			resolve({
				code: timedOut ? 124 : error ? 127 : code ?? 128 + (sig ? constants.signals[sig] ?? 0 : 0), signal: sig ?? null, out: trim ? out.trim() : out, timedOut,
				err: timedOut ? `${cmd.slice(0, 3).join(" ")} timed out after ${timeout}ms; its outcome may be unknown.${detail ? `\n${detail}` : ""}` : detail,
			});
		};
		// A stream is over once it has emitted close, which comes after its last data; destroyed is set before that, so
		// output still on its way can be lost by finishing on it (fake-kata's stderr came back "" under the full check's
		// load, 2026-11-17). Streams this side destroyed at a kill are over at once: what they still held is dropped.
		const over = (s: NonNullable<typeof p.stdout>) => s.closed || (killed && s.destroyed);
		p.once("close", (code, sig) => {
			const open = [stdout, stderr].filter((s) => !over(s));
			let left = open.length;
			if (!left) return finish(code, sig);
			for (const s of open) s.once("close", () => { if (!--left) finish(code, sig); });
		});
		// A child's close can go missing: bun 1.4.4 sometimes gives a child its exitCode and ends its streams without
		// ever emitting exit or close (2 of about 3000 spawns in a parallel test run, both `git init`, 2026-11-17). The
		// command then never returned, and its deadline's kill of a group already gone brought no close either: a
		// test sat out its whole timeout, and a loop's command would wait for good. So the exit is read off the child
		// too: it has a status and both streams are over (nothing more can arrive; a grandchild still holding a pipe
		// keeps them open and is waited for as before), seen twice running, a look apart, in case close is only late.
		// Once this side has killed the group, the status isn't waited for either: it can go missing too (a timed-out
		// judge call sat out a test's 120 s, 2026-11-17), and SIGKILL to the group is the outcome.
		const lost = zombieWatch(p.pid ?? 0, platform);
		const watch = setInterval(() => {
			const exited = p.exitCode != null || p.signalCode != null;
			const reaped = exited || killed ? null : lost();
			if (reaped) return finish(reaped.code, reaped.signal); // its pipes may never report closing either: what came is it
			if (!((exited || killed) && over(stdout) && over(stderr))) gone = 0;
			else if (gone++) finish(p.exitCode, exited ? p.signalCode : "SIGKILL");
		}, 250);
	});
}

// fn(code, signal), once, when child p has exited: on its exit event, or, since that event can go missing (see
// runCommand), once p shows a status, or once zombieWatch reaps it. For a child whose pipes nobody reads (roundhouse
// verify's lock tool and its check). Returns what stops watching.
export function onExit(p: ChildProcess, fn: (code: number | null, signal: NodeJS.Signals | null) => void): () => void {
	let done = false;
	const end = (code: number | null, signal: NodeJS.Signals | null) => {
		if (done) return;
		done = true;
		clearInterval(watch);
		fn(code, signal);
	};
	const lost = zombieWatch(p.pid ?? 0);
	const watch = setInterval(() => {
		if (p.exitCode != null || p.signalCode != null) return end(p.exitCode, p.signalCode);
		const reaped = lost();
		if (reaped) end(reaped.code, reaped.signal);
	}, 250);
	p.once("exit", end);
	return () => { done = true; clearInterval(watch); };
}

// Bun (1.4.5, macOS) can also lose a child's exit outright: the child stays a zombie it never reaps, with no status,
// and neither exit nor close comes nor do its pipes report closing (3 of 18 runs of test/src/publish/verify.test.js six at a time).
// Returns a look to call every 250 ms while pid shows no status: every 2 s it asks ps whether pid is a zombie, and one
// that is on two answers running (bun had 2 s to reap it) is reaped here with waitpid(2); the look then returns its
// { code, signal } as an exit event gives them, else null. Windows has no zombies: there the look is always null.
// ps is asked without waiting on it: a synchronous ps froze the whole process while it ran, every timer with it (a
// command's deadline too), so a ps that hung left a loop silent past its deadlines.
// One question at a time, given up after ZOMBIE_ASK_MS; start: what spawns ps (a test's stand-in).
export interface Reaped { code: number | null; signal: NodeJS.Signals | null }
export const ZOMBIE_ASK_MS = 5_000;
export function zombieWatch(pid: number, platform: NodeJS.Platform = process.platform, start: SpawnFn = spawn): () => Reaped | null {
	if (platform === "win32" || !pid) return () => null;
	let looks = 0, zombie = 0, asking = false, reaped: Reaped | null = null;
	return () => {
		if (reaped || asking || ++looks % 8) return reaped;
		asking = true;
		void isZombie(pid, start).then((z) => { if (!z) zombie = 0; else if (zombie++) reaped = reap(pid); asking = false; });
		return null;
	};
}
// Whether ps shows pid as a zombie; false when ps fails or doesn't answer within ZOMBIE_ASK_MS (it is killed then).
// Settled on ps's stdout ending, not its exit event, which bun can lose as it can any child's.
function isZombie(pid: number, start: SpawnFn): Promise<boolean> {
	const { promise, resolve } = Promise.withResolvers<boolean>();
	let out = "";
	const p = start("ps", ["-o", "stat=", "-p", String(pid)], { stdio: ["ignore", "pipe", "ignore"] });
	const timer = setTimeout(() => { p.kill("SIGKILL"); resolve(false); }, ZOMBIE_ASK_MS);
	const done = (z: boolean) => { clearTimeout(timer); resolve(z); };
	p.on("error", () => done(false));
	p.stdout?.setEncoding("utf8").on("data", (t: string) => { out += t; }).on("end", () => done(out.trim().startsWith("Z")));
	return promise;
}
let waitpid: ((pid: number, status: Int32Array, options: number) => number) | undefined;
// waitpid(pid, WNOHANG): null when pid isn't ours to reap or hasn't exited.
function reap(pid: number): Reaped | null {
	waitpid ??= dlopen(process.platform === "darwin" ? "libc.dylib" : "libc.so.6", { waitpid: { args: ["i32", "ptr", "i32"], returns: "i32" } }).symbols.waitpid;
	const status = new Int32Array(1);
	if (waitpid(pid, status, 1) !== pid) return null;
	const s = status[0] ?? 0, n = s & 0x7f;
	if (!n) return { code: (s >> 8) & 0xff, signal: null };
	return { code: null, signal: (Object.keys(constants.signals).find((k) => constants.signals[k as NodeJS.Signals] === n) as NodeJS.Signals | undefined) ?? null }; // keys of constants.signals are signal names; Object.keys loses that
}

// A failed command reads the same in the loop, roundhouse reply and waiting, and --dry-run: its words up to the first
// flag (at most three: "kata list", "kata label rm"), then the last 2000 characters of its stderr, else its stdout,
// else its status (where a command says what went wrong; the loop's feed, run records and notify hook carry it).
// Throws that, with status and timedOut, for a failure; else returns its output.
export interface CommandFailure extends Error { status: number; timedOut: boolean }
export function commandOut(cmd: string[], r: CommandResult): string {
	if (!r.code) return r.out;
	const flag = cmd.findIndex((w) => w.startsWith("-")), name = cmd.slice(0, Math.min(3, flag < 0 ? cmd.length : flag)).join(" ");
	const said = r.err || r.out || `status ${r.code}`;
	throw Object.assign(new Error(`${name}: ${said.length > 2000 ? `…${said.slice(-2000)}` : said}`), { status: r.code, timedOut: r.timedOut });
}

// must(cmd, opts) runs cmd through run with opts over base and fails as commandOut; kata(...args) is kata's --json output, parsed.
export function commands(run: RunCommand, base: CommandOptions = {}) {
	const must = async (cmd: string[], opts?: CommandOptions) => commandOut(cmd, await run(cmd, { ...base, ...opts }));
	return { must, kata: async (...args: string[]): Promise<unknown> => JSON.parse(await must(["kata", ...args, "--json"])) };
}

// fn, with at most n of its calls running at once; the rest wait their turn, first come first served.
export function bounded<A extends unknown[], R>(n: number, fn: (...args: A) => Promise<R> | R): (...args: A) => Promise<R> {
	let active = 0;
	const queue: (() => void)[] = [];
	return async (...args) => {
		if (active >= n) await new Promise<void>((go) => queue.push(go)); // a finishing call hands its place straight over
		else active++;
		try { return await fn(...args); } finally { const go = queue.shift(); if (go) go(); else active--; }
	};
}
