// The fixture's fake `omp auth-gateway stdio` (test/support/loop-fixture.js's omp runs it; test/support/fake-gateway.test.js and test/support/loop-fixture.js's serve spawn it;
// test/support/loop-harness.js runs fakeGateway in-process, so no bun has to start in time for the loop's 30 s request
// timeout while other test processes start theirs): the real one's JSON lines, with SystemOne answered by the
// tests' server at $FAKE_SYSTEMONE (the request's path and body forwarded as they came). In $FAKE_DIR:
// gateway.log gets "start <pid>" per start, "ready <pid>" once it answers, and each request line it reads; with
// gateway-down it fails at once on stderr; with gateway-no-judges its /v1/models lists no judge model, as an omp
// older than can1357/oh-my-pi#18740 does. A chat completion (a model probe) logs its model in probe.log, as the fake
// omp -p's does, and a bad/* model gets the real gateway's 404.
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";

// The chat models its /v1/models lists: what the tests' fixtures configure, so a selector they misspell (p/hevy, bad/typo) isn't there.
export const CHAT = ["fake/chat", "p/light", "p/std", "p/heavy", "cfg/fallback", "cfg/gen", "cfg/eval", "gen/X"];
// One start: null and why it's down, or { answer(line) } (a promise, settled once its reply is out). reply(m)
// writes one JSON line to stdout.
export function fakeGateway({ dir, systemone, pid, reply }) {
	const log = (line) => appendFileSync(join(dir, "gateway.log"), `${line}\n`);
	log(`start ${pid}`);
	if (existsSync(join(dir, "gateway-down"))) return { down: "fake gateway is down" };
	log(`ready ${pid}`);
	reply({ ready: true, version: "0.0.0-fake" });
	async function respond({ id, method, path, body }) {
		if (method === "GET" && path === "/v1/models") {
			const data = [...CHAT.map((id) => ({ id, kind: "chat" })), ...(existsSync(join(dir, "gateway-no-judges")) ? [] : [{ id: "typesafe/jev-1.14.0", kind: "judge" }])];
			return reply({ id, status: 200, body: { object: "list", data } });
		}
		if (path === "/v1/chat/completions") {
			appendFileSync(join(dir, "probe.log"), `${body.model}\n`);
			return reply(body.model.startsWith("bad/")
				? { id, status: 404, body: { error: { message: `No available model matches "${body.model}"`, type: "invalid_request_error" } } }
				: { id, status: 200, body: { object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "OK" } }] } });
		}
		try {
			const res = await fetch(`${systemone}${path}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
			const text = await res.text();
			let parsed = null;
			try { parsed = JSON.parse(text); } catch {}
			reply({ id, status: res.status, body: parsed });
		} catch (e) {
			reply({ id, status: 502, body: { error: { message: e.message } } });
		}
	}
	return { answer: (line) => { log(line); return respond(JSON.parse(line)); } };
}

if (import.meta.main) {
	const gw = fakeGateway({ dir: process.env.FAKE_DIR, systemone: process.env.FAKE_SYSTEMONE, pid: process.pid, reply: (m) => process.stdout.write(`${JSON.stringify(m)}\n`) });
	if (gw.down) {
		console.error(gw.down);
		process.exit(1);
	}
	for await (const line of console) {
		if (!line.trim()) continue;
		void gw.answer(line); // concurrently: replies come back in any order, as the real gateway's do
	}
}
