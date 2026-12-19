// landed() (test/support/loop-fixture.js) on files laid out as the fakes and the loop leave them: closure in kata and the
// evaluator's finalized run are separate facts, so a finalized run never passes for a closed issue, nor the reverse.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { landed } from "./loop-fixture.js";

const dirs = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
// g1 approved by its evaluator and released: status open or closed, runs the loop's log.jsonl records
function world(status, runs) {
	const dir = mkdtempSync(join(tmpdir(), "landed-"));
	dirs.push(dir);
	writeFileSync(join(dir, "kata.json"), JSON.stringify({ issues: { g1: { short_id: "g1", status, owner: null, metadata: { "work.status": "approved" } } } }));
	const fx = { f: (n) => join(dir, n), lines: () => [], jsonl: () => runs, dump: () => "" };
	return { fx, loop: { p: { pid: -1, exitCode: null, signalCode: null } } }; // pid -1: no process is under it
}
const generator = { id: "g1", role: "generator", exit: 0 }, evaluator = { id: "g1", role: "evaluator", exit: 0 };

test("a finalized evaluator run with the issue still open fails at once, for closure and for finalization alike", async () => {
	for (const target of ["evaluator finalizing", "finalized"]) {
		const { fx, loop } = world("open", [generator, evaluator]);
		await expect(landed(fx, loop, "g1 closed", target, 5_000)).rejects.toThrow(/lifecycle failed in phase "unexpected \(status open, owner null, work.status approved\)": the loop finalized the evaluator's run but g1 is still open in kata/);
	}
});

test("a closed issue whose evaluator run isn't finalized is closed but not finalized", async () => {
	const { fx, loop } = world("closed", [generator]);
	await landed(fx, loop, "g1 closed", "evaluator finalizing");
	await expect(landed(fx, loop, "finalized", "finalized", 100)).rejects.toThrow(/stalled in phase "evaluator finalizing"/);
});

test("closed and finalized lands both", async () => {
	const { fx, loop } = world("closed", [generator, evaluator]);
	await landed(fx, loop, "g1 closed", "evaluator finalizing");
	await landed(fx, loop, "finalized", "finalized");
});
