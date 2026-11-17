import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { onExit, runCommand } from "../src/command.js";

test("a deadline kills a shell and its child instead of waiting on inherited pipes", async () => {
	const r = await runCommand(["sh", "-c", "trap '' TERM; sleep 30 & echo $!; wait"], { timeout: 300 });
	expect(r.code).toBe(124);
	expect(r.timedOut).toBe(true);
	expect(r.err).toContain("timed out");
	const child = Number(r.out);
	expect(Number.isInteger(child) && child > 0).toBe(true);
	const alive = () => { try { process.kill(child, 0); return true; } catch { return false; } };
	const end = Date.now() + 2000;
	while (alive() && Date.now() < end) await Bun.sleep(20);
	expect(alive()).toBe(false);
}, 5000);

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

// The loop's main check runs with timeout 0 and a signal: a drain or a detach aborts it.
test("an abort stops an unbounded command and its child, and resolves with the kill", async () => {
	const ac = new AbortController();
	const run = runCommand(["sh", "-c", "trap '' TERM; sleep 30 & echo $!; wait"], { timeout: 0, signal: ac.signal });
	await Bun.sleep(200);
	ac.abort();
	const r = await run;
	expect(r).toMatchObject({ code: 137, signal: "SIGKILL", timedOut: false });
	const child = Number(r.out);
	const alive = () => { try { process.kill(child, 0); return true; } catch { return false; } };
	const end = Date.now() + 2000;
	while (alive() && Date.now() < end) await Bun.sleep(20);
	expect(alive()).toBe(false);
}, 5000);

test("a signal aborted before the start runs the command no further than its kill", async () => {
	const ac = new AbortController();
	ac.abort();
	const started = Date.now();
	const r = await runCommand(["sh", "-c", "sleep 30; echo ran"], { timeout: 0, signal: ac.signal });
	expect(r.code).toBe(137);
	expect(r.out).toBe("");
	expect(Date.now() - started).toBeLessThan(2000);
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
