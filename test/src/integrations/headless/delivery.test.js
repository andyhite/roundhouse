// src/integrations/headless/delivery.ts: the owner's delivery of a client's frame. Each case runs forward() on a fake
// omp stdin: what it was written, whether the write threw or the flush failed, and whether omp is still running.
import { expect, test } from "bun:test";
import { forward } from "../../../../src/integrations/headless/delivery.ts";

const OPTIONS = ["Approve", "Approve bash for this session", "Deny"];
const answer = (value = "Deny") => ({ type: "extension_ui_response", id: "p1", value });

// One owner: launch 0 running, approval p1 pending, state-file generation g1. sink.flush resolves at once unless held.
function world() {
	const lines = [];
	const w = { lines, running: true, index: 0, generation: "g1", throwWrite: false, flush: () => {} };
	w.sink = { write: (s) => { if (w.throwWrite) throw new Error("EPIPE"); lines.push(JSON.parse(s)); }, flush: () => w.flush() };
	w.gate = {
		pending: new Map([["p1", { approval: true, method: "select", options: OPTIONS }]]), reserved: new Map(),
		launch: () => (w.running ? { index: w.index, sink: w.sink } : null), generation: () => w.generation,
	};
	w.send = (frame, extra = {}) => forward(w.gate, { op: "send", frame, ...extra });
	return w;
}

test("a decision is written once: a second, competing one is refused and nothing more is written", async () => {
	const w = world();
	let release;
	w.flush = () => new Promise((r) => { release = r; });
	const first = w.send(answer("Approve"), { launch: 0, generation: "g1" });
	expect(await w.send(answer("Deny"))).toEqual({ ok: false, delivery: "refused", why: "another response to that approval was already sent" }); // while the first flushes
	release();
	expect(await first).toEqual({ ok: true, delivery: "written" });
	expect(await w.send(answer("Deny"))).toMatchObject({ ok: false, delivery: "refused" });
	expect(w.lines).toEqual([answer("Approve")]);
	expect([...w.gate.pending.keys(), ...w.gate.reserved.keys()]).toEqual([]);
});

test("a write that throws reaches nothing: failed, and the request is pending again for one later decision", async () => {
	const w = world();
	w.throwWrite = true;
	expect(await w.send(answer())).toEqual({ ok: false, delivery: "failed", why: "omp's input refused the write, so nothing reached omp" });
	expect([...w.gate.pending.keys()]).toEqual(["p1"]);
	w.throwWrite = false;
	expect(await w.send(answer())).toEqual({ ok: true, delivery: "written" });
	expect(w.lines).toEqual([answer()]);
});

test("a failed flush or omp exiting during the write is unknown: never claimed, never replayed, and the request stays reserved", async () => {
	for (const how of ["flush fails", "omp exits"]) {
		const w = world();
		w.flush = how === "flush fails" ? () => Promise.reject(new Error("EPIPE")) : () => { w.running = false; };
		const r = await w.send(answer());
		expect(r).toMatchObject({ ok: false, delivery: "unknown" });
		expect(r.why).toContain("whether omp got it is unknown");
		w.running = true; w.flush = () => {};
		expect(await w.send(answer("Approve"))).toMatchObject({ ok: false, delivery: "refused" });
		expect(w.lines).toEqual([answer()]);
		expect([...w.gate.pending.keys()]).toEqual([]);
	}
	// an abort follows the same path
	const w = world();
	w.flush = () => Promise.reject(new Error("EPIPE"));
	expect(await w.send({ type: "abort" })).toMatchObject({ ok: false, delivery: "unknown" });
});

test("a decision checked against another launch or generation is stale: nothing is written and the request stays pending", async () => {
	const w = world();
	w.index = 1; // omp was relaunched after the client's status
	expect(await w.send(answer(), { launch: 0 })).toEqual({ ok: false, delivery: "stale", why: "omp was relaunched (launch 1 now, not 0)" });
	w.index = 0; w.generation = "g2"; // the state file names another run
	expect(await w.send(answer(), { launch: 0, generation: "g1" })).toEqual({ ok: false, delivery: "stale", why: "the session's generation is g2 now, not g1" });
	w.running = false;
	expect(await w.send(answer(), { launch: 0 })).toEqual({ ok: false, delivery: "stale", why: "omp isn't running now" });
	expect(w.lines).toEqual([]);
	expect([...w.gate.pending.keys()]).toEqual(["p1"]);
});

test("a failed write gives nothing back once omp exited or cancelled the request meanwhile", async () => {
	const w = world();
	w.throwWrite = true;
	w.sink.write = () => { w.gate.reserved.delete("p1"); throw new Error("EPIPE"); }; // omp's cancel arrived first
	expect(await w.send(answer())).toMatchObject({ delivery: "failed" });
	expect([...w.gate.pending.keys()]).toEqual([]);
});
