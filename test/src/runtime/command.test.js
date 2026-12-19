import { expect, test } from "bun:test";
import { dlopen, ptr } from "bun:ffi";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { killTree, onExit, runCommand, ZOMBIE_ASK_MS, zombieWatch } from "../../../src/runtime/command.ts";
import { slack, until } from "../../support/loop-fixture.js";
// The kill's own 2 s, not the harness's patience: the test's 5 s timeout bounds it.
const gone = (child) => until(`pid ${child} killed`, () => { try { process.kill(child, 0); return false; } catch { return true; } }, 2000, { every: 20, scale: (t) => t });

test("a deadline kills a shell and its child instead of waiting on inherited pipes", async () => {
	const r = await runCommand(["sh", "-c", "trap '' TERM; sleep 30 & echo $!; wait"], { timeout: 300 });
	expect(r.code).toBe(124);
	expect(r.timedOut).toBe(true);
	expect(r.err).toContain("timed out");
	const child = Number(r.out);
	expect(Number.isInteger(child) && child > 0).toBe(true);
	await gone(child);
}, 5000);

test("input reaches the command's stdin whole, past an argument's 128 KiB; a command that never reads it still returns", async () => {
	const big = "x".repeat(300_000);
	expect((await runCommand(["wc", "-c"], { input: big, timeout: 5000 })).out).toBe("300000");
	expect(await runCommand(["true"], { input: big, timeout: 5000 })).toMatchObject({ code: 0, timedOut: false });
}, 10_000);

test("unbounded project commands preserve output and real exit status", async () => {
	const r = await runCommand(["sh", "-c", "sleep 0.05; printf output; printf problem >&2; exit 7"], { timeout: 0 });
	expect(r).toEqual({ code: 7, signal: null, out: "output", err: "problem", timedOut: false });
	const missing = await runCommand(["/nonexistent/roundhouse-command"]);
	expect(missing.code).toBe(127);
	expect(missing.timedOut).toBe(false);
});

test("signal termination cannot masquerade as a negative Git query result", async () => {
	const r = await runCommand(["sh", "-c", "kill -TERM $$"]);
	expect(r.code).toBe(143);
	expect(r.signal).toBe("SIGTERM");
	expect(r.timedOut).toBe(false);
});

// Seen with bun 1.4.4: a child that exited, its streams over and its exitCode set, whose exit and close never came.
test("a command whose close event never comes still returns its status and output once it has exited", async () => {
	const child = (status) => (file, args) => {
		const p = Object.assign(new EventEmitter(), { pid: 4_000_001, exitCode: null, signalCode: null, stdout: new PassThrough(), stderr: new PassThrough(), kill() {} });
		queueMicrotask(() => {
			p.stdout.write(`ran ${file} ${args.join(" ")}`);
			for (const s of [p.stdout, p.stderr]) { s.end(); s.on("end", () => s.destroy()); }
			Object.assign(p, status); // and no exit, no close
		});
		return p;
	};
	expect(await runCommand(["git", "init"], { spawn: child({ exitCode: 3 }) })).toEqual({ code: 3, signal: null, out: "ran git init", err: "", timedOut: false });
	expect(await runCommand(["git", "init"], { spawn: child({ signalCode: "SIGTERM" }) })).toMatchObject({ code: 143, signal: "SIGTERM", err: "git terminated by SIGTERM" });
	const seen = new Promise((resolve) => {
		const p = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null });
		onExit(p, (code, signal) => resolve([code, signal]));
		p.exitCode = 5; // a check that ended, by its status alone
	});
	expect(await seen).toEqual([5, null]);
});

// Seen with bun 1.4.5 on macOS: a child bun never reaps stays a zombie with no status, no exit, no close and pipes that
// never report closing. A child started here with posix_spawnp is one bun never knew of, so it never reaps it: a
// real zombie, handed to runCommand through its spawn stand-in (pipes that never end) and to onExit.
const zombie = (script) => {
	const { symbols } = dlopen(process.platform === "darwin" ? "libc.dylib" : "libc.so.6", { posix_spawnp: { args: ["ptr", "ptr", "ptr", "ptr", "ptr", "ptr"], returns: "i32" } });
	const cstr = (s) => Buffer.from(`${s}\0`);
	const args = ["sh", "-c", script].map(cstr), file = cstr("sh");
	const argv = new BigUint64Array([...args.map((b) => BigInt(ptr(b))), 0n]);
	const pid = new Int32Array(1);
	expect(symbols.posix_spawnp(ptr(pid), ptr(file), null, null, ptr(argv), ptr(new BigUint64Array(1)))).toBe(0);
	return Object.assign(new EventEmitter(), { pid: pid[0], exitCode: null, signalCode: null, stdout: new PassThrough(), stderr: new PassThrough(), kill() {} });
};
test.skipIf(process.platform === "win32")("a command and onExit end on a child bun never reaped, with its real exit code (no zombies on Windows, skipped there)", async () => {
	const run = (script) => runCommand(["sh", "-c", script], { timeout: 30_000, spawn: () => zombie(script) });
	const exit = (script) => new Promise((resolve) => onExit(zombie(script), (code, signal) => resolve([code, signal])));
	const [three, termed, seen, seenTerm] = await Promise.all([run("exit 3"), run("kill -TERM $$"), exit("exit 3"), exit("kill -TERM $$")]);
	expect(three).toEqual({ code: 3, signal: null, out: "", err: "", timedOut: false });
	expect(termed).toMatchObject({ code: 143, signal: "SIGTERM", timedOut: false });
	expect(seen).toEqual([3, null]);
	expect(seenTerm).toEqual([null, "SIGTERM"]);
}, 15_000);

// The zombie probe's ps, asked about a running child, never answers (a sleeper stands in for it): every look still
// returns at once, with one question outstanding, and that ps is killed ZOMBIE_ASK_MS later and asked again. Its
// synchronous predecessor froze the process for as long as ps ran, a command's deadline with it (roundhouse#p7zg).
test.skipIf(process.platform === "win32")("a zombie probe whose ps never answers blocks nothing, and is given up and asked again (no zombies on Windows, skipped there)", async () => {
	const child = Bun.spawn(["sleep", "30"]);
	const asked = [];
	const hung = (file, args) => { const p = spawn("sleep", ["30"], { stdio: ["ignore", "pipe", "ignore"] }); asked.push({ file, args, pid: p.pid }); return p; };
	try {
		const look = zombieWatch(child.pid, process.platform, hung);
		const t0 = performance.now();
		for (let i = 0; i < 24; i++) expect(look()).toBeNull();
		expect(performance.now() - t0).toBeLessThan(500);
		expect(asked.map(({ file, args }) => [file, ...args])).toEqual([["ps", "-o", "stat=", "-p", String(child.pid)]]);
		await until("the hung ps to be given up", () => { try { process.kill(asked[0].pid, 0); return false; } catch { return true; } }, ZOMBIE_ASK_MS + 2000, { every: 50, scale: (t) => t });
		for (let i = 0; i < 8; i++) expect(look()).toBeNull();
		expect(asked).toHaveLength(2);
	} finally {
		child.kill("SIGKILL");
		for (const { pid } of asked) try { process.kill(pid, "SIGKILL"); } catch {}
	}
}, 15_000);

// A bun child stream as seen under load: destroyed (and the child's status, or its close) before its last data is
// delivered; only the stream's own close says nothing more can come.
const lateStream = () => Object.assign(new EventEmitter(), { destroyed: false, closed: false, setEncoding() { return this; }, destroy() { this.destroyed = true; } });
test("a command's whole stderr comes back even when its stream is destroyed, or the child closes, before the last of it arrives", async () => {
	const child = (closes) => () => {
		const p = Object.assign(new EventEmitter(), { pid: 4_000_003, exitCode: null, signalCode: null, stdout: lateStream(), stderr: lateStream(), kill() {} });
		queueMicrotask(() => {
			p.stdout.destroyed = p.stderr.destroyed = true;
			p.exitCode = 2;
			if (closes) p.emit("close", 2, null);
		});
		setTimeout(() => {
			p.stderr.emit("data", "kata: unknown flag --bogus\n");
			for (const s of [p.stdout, p.stderr]) { s.closed = true; s.emit("close"); }
		}, 700); // past the watch's two looks
		return p;
	};
	for (const closes of [false, true]) expect(await runCommand(["kata", "ready", "--bogus"], { spawn: child(closes) })).toEqual({ code: 2, signal: null, out: "", err: "kata: unknown flag --bogus", timedOut: false });
});

test("a command killed at its deadline returns even when no exit status or close ever comes", async () => {
	const killed = [];
	const child = () => Object.assign(new EventEmitter(), { pid: 4_000_004, exitCode: null, signalCode: null, stdout: lateStream(), stderr: lateStream(), kill: (s) => killed.push(s) });
	const r = await runCommand(["omp", "-p", "x"], { timeout: 100, spawn: child });
	expect(r).toMatchObject({ code: 124, signal: "SIGKILL", timedOut: true });
	expect(r.err).toContain("timed out after 100ms");
	expect(killed).toEqual(["SIGKILL"]);
	const ac = new AbortController();
	const aborted = runCommand(["omp", "-p", "x"], { timeout: 0, signal: ac.signal, spawn: child });
	ac.abort();
	expect(await aborted).toMatchObject({ code: 137, signal: "SIGKILL", timedOut: false });
}, 5000);

// The loop's main check runs with timeout 0 and a signal: a drain or a detach aborts it.
test("an abort stops an unbounded command and its child, and resolves with the kill", async () => {
	const dir = mkdtempSync(join(tmpdir(), "roundhouse-abort-")), pidFile = join(dir, "pid");
	try {
		const ac = new AbortController();
		// The child writes its sleeper's pid once it runs: the abort waits on that, not on a guess of how long a start takes.
		const run = runCommand(["sh", "-c", `trap '' TERM; sleep 30 & echo $! > "$0.tmp"; mv "$0.tmp" "$0"; wait`, pidFile], { timeout: 0, signal: ac.signal });
		await until("the child to run", () => { try { return Number(readFileSync(pidFile, "utf8")) > 0; } catch { return false; } }, 5000, { every: 20, scale: (t) => t }); // the test's 15 s bounds it
		ac.abort();
		const r = await run;
		expect(r).toMatchObject({ code: 137, signal: "SIGKILL", timedOut: false });
		const child = Number(readFileSync(pidFile, "utf8")); // not its stdout: the abort can land before an echo is read, and pid 0 is our own group
		await gone(child);
	} finally { rmSync(dir, { recursive: true, force: true }); }
}, 15_000);

// A task's command (src/loop/tasks.ts) runs with grace: its abort TERMs the group first, as a check's checks.timeout does.
test("with grace an abort TERMs the command first; one that ignores TERM is KILLed grace ms later", async () => {
	const dir = mkdtempSync(join(tmpdir(), "roundhouse-grace-")), ready = join(dir, "ready");
	const started = (f) => until("the command to run", () => { try { return readFileSync(f, "utf8") === "y"; } catch { return false; } }, 5000, { every: 20, scale: (t) => t });
	try {
		const polite = new AbortController();
		const a = runCommand(["sh", "-c", `trap 'echo termed; exit 7' TERM; printf y > "$0"; while :; do sleep 0.05; done`, `${ready}.a`], { timeout: 0, signal: polite.signal, grace: 5000 });
		await started(`${ready}.a`);
		polite.abort();
		expect(await a).toMatchObject({ code: 7, out: "termed" });
		const stubborn = new AbortController();
		const b = runCommand(["sh", "-c", `trap '' TERM; printf y > "$0"; while :; do sleep 0.05; done`, `${ready}.b`], { timeout: 0, signal: stubborn.signal, grace: 300 });
		await started(`${ready}.b`);
		const at = Date.now();
		stubborn.abort();
		expect(await b).toMatchObject({ code: 137, signal: "SIGKILL" });
		expect(Date.now() - at).toBeGreaterThanOrEqual(290);
	} finally { rmSync(dir, { recursive: true, force: true }); }
}, 15_000);

test("a signal aborted before the start runs the command no further than its kill", async () => {
	const ac = new AbortController();
	ac.abort();
	const started = Date.now();
	const r = await runCommand(["sh", "-c", "sleep 30; echo ran"], { timeout: 0, signal: ac.signal });
	expect(r.code).toBe(137);
	expect(r.out).toBe("");
	expect(Date.now() - started).toBeLessThan(2000 * slack());
}, 5000);

// The abort's kill is on the process group: once the command is over, its pid may be someone else's.
test("an abort after the command finished signals nothing; one aborted before the start still kills", async () => {
	const pid = 4_000_002, killed = [];
	const child = () => {
		const p = Object.assign(new EventEmitter(), { pid, exitCode: null, signalCode: null, stdout: new PassThrough(), stderr: new PassThrough(), kill: (s) => killed.push(`child ${s}`) });
		queueMicrotask(() => { for (const s of [p.stdout, p.stderr]) s.end(); p.exitCode = 0; p.emit("close", 0, null); });
		return p;
	};
	const real = process.kill;
	process.kill = (target, sig) => (Math.abs(target) === pid ? void killed.push(`${target} ${sig}`) : real.call(process, target, sig));
	try {
		const ac = new AbortController();
		expect(await runCommand(["git", "status"], { timeout: 0, signal: ac.signal, spawn: child })).toMatchObject({ code: 0 });
		expect(() => ac.abort()).not.toThrow();
		expect(killed).toEqual([]);

		const early = new AbortController();
		early.abort();
		await runCommand(["git", "status"], { timeout: 0, signal: early.signal, spawn: child });
		expect(killed).toEqual([`-${pid} SIGKILL`]);
	} finally { process.kill = real; }
});

// Windows has no process groups: a command isn't detached there, and its deadline's kill is taskkill /T /F of its pid,
// spawned like the command, which ends it and everything it started.
test("past its deadline a command's whole tree is stopped: its process group on macOS and Linux, taskkill /T /F on Windows", async () => {
	const pid = 4_000_005;
	const real = process.kill;
	const killed = [];
	process.kill = (target, sig) => (Math.abs(target) === pid ? void killed.push(`${target} ${sig}`) : real.call(process, target, sig));
	try {
		for (const platform of ["darwin", "linux", "win32"]) {
			const spawned = [];
			killed.length = 0;
			const spawn = (file, args, opts) => {
				spawned.push([file, args, opts.detached]);
				return Object.assign(new EventEmitter(), { pid: file === "taskkill" ? pid + 1 : pid, exitCode: null, signalCode: null, stdout: lateStream(), stderr: lateStream(), kill: (s) => killed.push(`child ${s}`) });
			};
			const r = await runCommand(["sh", "-c", "sleep 30 & wait"], { timeout: 100, spawn, platform });
			expect(r).toMatchObject({ code: 124, timedOut: true });
			if (platform === "win32") {
				expect(spawned).toEqual([["sh", ["-c", "sleep 30 & wait"], false], ["taskkill", ["/pid", String(pid), "/T", "/F"], undefined]]);
				expect(killed).toEqual([]); // no signal: taskkill alone, so the tree it walks from pid is still whole
			} else {
				expect(spawned).toEqual([["sh", ["-c", "sleep 30 & wait"], true]]);
				expect(killed).toEqual([`-${pid} SIGKILL`]);
			}
		}
		killed.length = 0;
		killTree(pid, "SIGTERM", { platform: "linux" }); // merge's push and verify's check: the signal they ask for, to the group
		expect(killed).toEqual([`-${pid} SIGTERM`]);
	} finally { process.kill = real; }
}, 10_000);

// For real, in the CI Windows job: three bun processes, each writing its own (Windows) pid as it starts.
test.skipIf(process.platform !== "win32")("on Windows a command past its deadline is stopped with the child it started and that child's sleeping grandchild: none of the three is alive 5 s later (Windows only, skipped elsewhere: taskkill runs only there)", async () => {
	const dir = mkdtempSync(join(tmpdir(), "roundhouse-tree-")), f = (n) => join(dir, n);
	try {
		const level = (name, next) => `require("fs").writeFileSync(${JSON.stringify(f(name))}, String(process.pid));${next ? ` Bun.spawn([process.execPath, "-e", ${JSON.stringify(next)}], { stdio: ["ignore", "ignore", "ignore"] });` : ""} setTimeout(() => {}, 60_000);`;
		const r = await runCommand([process.execPath, "-e", level("command", level("child", level("grandchild")))], { timeout: 8_000 });
		expect(r).toMatchObject({ code: 124, timedOut: true });
		const pids = ["command", "child", "grandchild"].map((n) => Number(readFileSync(f(n), "utf8")));
		await until("all three to be gone", () => pids.every((p) => { try { process.kill(p, 0); return false; } catch { return true; } }), 5_000, { every: 100, scale: (t) => t });
	} finally { rmSync(dir, { recursive: true, force: true }); }
}, 30_000);
