import { expect, test } from "bun:test";
import { runCommand } from "../src/command.js";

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
	const missing = await runCommand(["/nonexistent/build-loop-command"]);
	expect(missing.code).toBe(127);
	expect(missing.timedOut).toBe(false);
});

test("signal termination cannot masquerade as a negative Git query result", async () => {
	const r = await runCommand(["sh", "-c", "kill -TERM $$"]);
	expect(r.code).toBe(143);
	expect(r.signal).toBe("SIGTERM");
	expect(r.timedOut).toBe(false);
});
