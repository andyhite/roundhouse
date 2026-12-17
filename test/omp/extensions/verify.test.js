// omp/internal/verify.ts against stand-ins for bin/roundhouse (its `registerVerify` seam takes the bin and the grace): what a call
// reports when roundhouse verify itself couldn't run the check, and how an aborted call ends. test/src/publish/verify.test.js
// drives the tool against the real roundhouse verify.
import { afterAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { registerVerify } from "../../../omp/internal/verify.ts";
import { pidAlive } from "../../../src/runtime/process.ts";
import { slack } from "../../support/patience.js";

const scratch = [];
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }); });

function standIn(body, grace) {
	const dir = mkdtempSync("/tmp/roundhouse-verify-tool-");
	scratch.push(dir);
	const bin = join(dir, "roundhouse");
	writeFileSync(bin, `#!/bin/sh\necho $$ > "${dir}/pid"\n${body}\n`);
	chmodSync(bin, 0o755);
	const chain = () => ({ optional: chain, describe: chain });
	let t;
	// the tool reads the role when it registers (an evaluator gets none); the check runs in sessions' envs, merge's too
	const saved = { ...process.env };
	for (const k of Object.keys(process.env)) if (/^(ROUNDHOUSE_|KATA_)/.test(k)) delete process.env[k];
	registerVerify({ zod: { object: (o) => o, boolean: chain }, registerTool: (x) => { t = x; } }, { bin, grace });
	Object.assign(process.env, saved);
	const run = (signal) => t.execute("t", {}, signal, undefined, { cwd: dir });
	return { dir, run, pid: () => Number(readFileSync(join(dir, "pid"), "utf8")) };
}

test("roundhouse verify's own failures say nothing ran, never that the check failed; a check's own exit 1 still fails", async () => {
	const gaveUp = standIn("echo 'roundhouse verify: waiting for verification: 1st in line, held by h (pid 1); giving up after 1s.' >&2\necho 'roundhouse verify: i1: gave up after 1s waiting for verification, held by h (pid 1); nothing ran. Holders keep their slots while they live: retry later, or raise ROUNDHOUSE_VERIFY_TIMEOUT.' >&2\nexit 75");
	const e75 = await gaveUp.run().catch((e) => e.message);
	expect(e75).toStartWith("gave up waiting for a verification slot; nothing ran. Call verify again.\n");
	expect(e75).not.toContain("the check failed");
	for (const [code, line] of [[2, "roundhouse verify: unknown argument '--x'; usage: roundhouse verify [--fresh]; nothing ran."], [1, "roundhouse verify: fatal: not a git repository; nothing ran."]]) {
		const e = await standIn(`echo "${line}" >&2\nexit ${code}`).run().catch((e) => e.message);
		expect(e).toStartWith(`roundhouse verify couldn't run the check (exit ${code}); nothing ran.\n`);
		expect(e).not.toContain("the check failed");
	}
	const failed = await standIn("echo '1 test failed: expected 2, got 3'\nexit 1").run().catch((e) => e.message);
	expect(failed).toBe("the check failed: roundhouse verify exited 1\n1 test failed: expected 2, got 3");
});

test("an already aborted call starts nothing; an aborted one whose roundhouse verify ignores TERM is KILLed after the grace", async () => {
	const never = standIn("echo started > started");
	const abort = new AbortController();
	abort.abort();
	await expect(never.run(abort.signal)).rejects.toThrow(/^cancelled/);
	expect(existsSync(join(never.dir, "started"))).toBe(false);

	const stubborn = standIn("trap '' TERM\necho ready > ready\nwhile :; do sleep 0.05; done", 300);
	const live = new AbortController();
	const res = stubborn.run(live.signal);
	res.catch(() => {});
	for (let i = 0; !existsSync(join(stubborn.dir, "ready")); i++) { if (i > 200) throw new Error("the stand-in never started"); await Bun.sleep(20); }
	const pid = stubborn.pid();
	const at = Date.now();
	live.abort();
	await expect(res).rejects.toThrow(/^cancelled: roundhouse verify ended \(exit signal SIGKILL\)/);
	// the grace, then the exit's notice (onExit's 250 ms poll at worst), with room for a loaded check
	expect(Date.now() - at).toBeLessThan(300 + 3000 * slack());
	expect(Date.now() - at).toBeGreaterThanOrEqual(290);
	expect(pidAlive(pid)).toBe(false);
});
