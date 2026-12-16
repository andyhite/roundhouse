// test/support/fake-gateway.js and the loop harness's in-process gateway: one request script, the same answers.
import { describe, expect } from "bun:test";
import { existsSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { kataCall } from "./fake-loop-kata.js";
import { CHAT } from "./fake-gateway.js";
import { gateway as harnessGateway } from "./loop-harness.js";
import { exitOf, scratchDir, serve, concurrent as test, until } from "./loop-fixture.js";

const tmp = () => scratchDir("roundhouse-core-");

describe("the test fakes", () => {
	// The loop tests' in-process gateway (test/support/loop-harness.js) stands in for the spawned test/support/fake-gateway.js, which the
	// fixture's fake omp execs: one request script gets the same ready line, the same replies and the same exit on kill.
	test("the in-process gateway and the spawned fake gateway answer one request script alike", async () => {
		const s = await serve((b) => (b.fail ? new Response("not json", { status: 500 }) : Response.json({ echo: b })));
		try {
			const env = { FAKE_DIR: s.dir, FAKE_SYSTEMONE: s.url };
			const script = [
				{ id: "m", method: "GET", path: "/v1/models" },
				{ id: "a", method: "POST", path: "/v1/systemone", body: { n: 1 } },
				{ id: "b", method: "POST", path: "/v1/systemone", body: { fail: true } },
			];
			const run = async (child) => {
				const reader = child.stdout.getReader(), dec = new TextDecoder();
				let buf = "";
				const line = async () => {
					while (!buf.includes("\n")) {
						const { value, done } = await reader.read();
						if (done) throw new Error(`the gateway's stdout ended at ${JSON.stringify(buf)}`);
						buf += dec.decode(value, { stream: true });
					}
					const l = buf.slice(0, buf.indexOf("\n"));
					buf = buf.slice(l.length + 1);
					return JSON.parse(l);
				};
				const ready = await line();
				child.stdin.write(script.map((r) => `${JSON.stringify(r)}\n`).join(""));
				child.stdin.flush();
				const replies = [];
				for (const _ of script) replies.push(await line());
				child.kill();
				return { ready, replies: replies.sort((x, y) => x.id.localeCompare(y.id)), killed: await exitOf(child) };
			};
			const inProcess = await run(harnessGateway({ gateways: [] }, env, (p) => p));
			const spawned = await run(Bun.spawn([process.execPath, join(import.meta.dir, "fake-gateway.js")], { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env, ...env } }));
			expect(spawned).toEqual({
				ready: { ready: true, version: "0.0.0-fake" },
				replies: [
					{ id: "a", status: 200, body: { echo: { n: 1 } } },
					{ id: "b", status: 500, body: null },
					{ id: "m", status: 200, body: { object: "list", data: [...CHAT.map((id) => ({ id, kind: "chat" })), { id: "typesafe/jev-1.14.0", kind: "judge" }] } },
				],
				killed: 143,
			});
			expect(inProcess).toEqual(spawned);
		} finally { s.stop(); }
	});

	// test/support/fake-loop-kata.js's lock goes to another call only when its holder is dead, never by age: a call held in it
	// (hold-lock) whose lock reads a minute old, past the old 5 s steal window, keeps it, and the next call waits.
	test("a fake loop kata call held in its lock past the old 5 s window keeps it; the next waits and no update is lost", async () => {
		const dir = tmp(), env = { FAKE_DIR: dir }, lock = join(dir, "kata.json.lock");
		writeFileSync(join(dir, "kata.json"), JSON.stringify({ issues: { g1: { short_id: "g1", status: "open", labels: [], metadata: {} } } }));
		writeFileSync(join(dir, "hold-lock"), "");
		const first = kataCall(["meta", "set", "g1", "first", "1"], env); // loads kata.json, then holds the lock
		await until("the first call holding the lock", () => existsSync(join(dir, "lock-held")));
		const old = new Date(Date.now() - 60_000);
		utimesSync(lock, old, old); // as old as a lock held for a minute
		let settled = false;
		const second = kataCall(["meta", "set", "g1", "second", "2"], env).finally(() => { settled = true; });
		await until("the second call started", () => readFileSync(join(dir, "kata.log"), "utf8").includes("second"));
		await Bun.sleep(200); // 40 of its 5 ms tries at the lock
		expect(settled).toBe(false);
		expect(readFileSync(join(dir, "lock-held"), "utf8")).toBe("meta set g1 first 1\n");
		rmSync(join(dir, "hold-lock"));
		expect([(await first).code, (await second).code]).toEqual([0, 0]);
		expect(JSON.parse(readFileSync(join(dir, "kata.json"), "utf8")).issues.g1.metadata).toEqual({ first: "1", second: "2" });
	});
});
