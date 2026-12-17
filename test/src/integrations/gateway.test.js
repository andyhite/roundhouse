// integrations/gateway.js: the omp gateway child's start, restart and request timeout.
import { describe, expect } from "bun:test";
import { makeGateway } from "../../../src/integrations/gateway.ts";
import { concurrent as test, until } from "../../support/loop-fixture.js";

describe("degraded omp", () => {
	const quiet = () => new ReadableStream({ start() {} });
	test("an omp gateway that never says ready is killed and started again", async () => {
		const killed = [];
		let n = 0;
		const gw = makeGateway({
			readyMs: 30, after: (fn) => setTimeout(fn, 5),
			spawn: () => {
				let end; const id = n++;
				return { stdout: quiet(), stderr: new ReadableStream({ start(c) { c.close(); } }), stdin: { write() {}, flush() {} }, exited: new Promise((r) => { end = r; }), kill: () => { killed.push(id); end(null); } };
			},
		});
		try {
			await expect(gw.request("/x", {}, { timeoutMs: 1000 })).rejects.toThrow("said nothing within 0.03 s and was killed");
			await until("the gateway started again", () => n >= 2, 1000);
			expect(killed[0]).toBe(0);
			expect(n).toBeGreaterThanOrEqual(2);
		} finally { gw.close(); }
	});
	test("a request's timeout starts once the gateway is up: a slow start leaves the answer its own time", async () => {
		let say;
		const out = new ReadableStream({ start(c) { say = (t) => c.enqueue(new TextEncoder().encode(t)); } });
		const gw = makeGateway({
			readyMs: 5000, after: (fn) => setTimeout(fn, 5),
			spawn: () => ({
				stdout: out, stderr: new ReadableStream({ start(c) { c.close(); } }), exited: new Promise(() => {}), kill() {},
				stdin: { write(line) { const { id } = JSON.parse(line); setTimeout(() => say(`${JSON.stringify({ id, status: 200, body: "ok" })}\n`), 100); }, flush() {} },
			}),
		});
		try {
			const answer = gw.request("/x", {}, { timeoutMs: 150 });
			await Bun.sleep(300); // starting: longer than the request's whole timeout
			say(`${JSON.stringify({ ready: true })}\n`);
			expect(await answer).toMatchObject({ status: 200, body: "ok" });
		} finally { gw.close(); }
	});
});
