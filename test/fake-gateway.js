// The fixture's fake `omp auth-gateway stdio` (test/loop-fixture.js's omp runs it; test/core.test.js spawns it):
// the real one's JSON lines, with SystemOne answered by the tests' server at $FAKE_SYSTEMONE (the request's path
// and body forwarded as they came). In $FAKE_DIR: gateway.log gets "start <pid>" per start, "ready <pid>" once it
// answers, and each request line it reads; with gateway-down it fails at once on stderr; with gateway-no-judges
// its /v1/models lists no judge model, as an omp older than can1357/oh-my-pi#18740 does.
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const dir = process.env.FAKE_DIR;
const log = (line) => appendFileSync(join(dir, "gateway.log"), `${line}\n`);
log(`start ${process.pid}`);
if (existsSync(join(dir, "gateway-down"))) {
	console.error("fake gateway is down");
	process.exit(1);
}
log(`ready ${process.pid}`);
const reply = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
reply({ ready: true, version: "0.0.0-fake" });

async function answer({ id, method, path, body }) {
	if (method === "GET" && path === "/v1/models") {
		const data = [{ id: "fake/chat", kind: "chat" }, ...(existsSync(join(dir, "gateway-no-judges")) ? [] : [{ id: "typesafe/jev-1.14.0", kind: "judge" }])];
		return reply({ id, status: 200, body: { object: "list", data } });
	}
	try {
		const res = await fetch(`${process.env.FAKE_SYSTEMONE}${path}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
		const text = await res.text();
		let parsed = null;
		try { parsed = JSON.parse(text); } catch {}
		reply({ id, status: res.status, body: parsed });
	} catch (e) {
		reply({ id, status: 502, body: { error: { message: e.message } } });
	}
}
for await (const line of console) {
	if (!line.trim()) continue;
	log(line);
	void answer(JSON.parse(line)); // concurrently: replies come back in any order, as the real gateway's do
}
