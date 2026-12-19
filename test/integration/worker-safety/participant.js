// The worker-safety probe's stand-ins for what sits above an owner (src/integrations/headless/owner.ts), each a process of its own so the probe can kill
// it alone:
//
//   bun participant.js supervisor <spec.json> <out dir>   starts a loop as its child and waits
//   bun participant.js loop <spec.json> <out dir>         starts the attempt's owner, detached in a session of its own and
//                                                         disclaimed (proc exec-disclaimed), attaches as a client, and waits
//   bun participant.js client <spec.json> <out dir> <name> [from]   attaches to the attempt by its record and waits
//
// Each writes <out>/<role>.pid; a client appends every frame it gets to <out>/<name>.frames.jsonl.
import { spawn } from "node:child_process";
import { appendFileSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { workerFiles } from "../../../src/integrations/headless/worker.ts";

const [role, specFile, out, name = role, from = "0"] = process.argv.slice(2);
const spec = JSON.parse(readFileSync(specFile, "utf8"));
writeFileSync(join(out, `${name}.pid`), String(process.pid));

if (role === "supervisor") {
	Bun.spawn([process.execPath, import.meta.path, "loop", specFile, out], { stdio: ["ignore", "inherit", "inherit"] });
} else {
	if (role === "loop") {
		const log = openSync(join(out, "owner.log"), "a");
		spawn(spec.helper, ["exec-disclaimed", process.execPath, join(import.meta.dir, "../../../src/integrations/headless/owner.ts"), specFile], { detached: true, stdio: ["ignore", log, log] }).unref();
	}
	await attach(name, Number(from));
}
setInterval(() => {}, 1 << 30);

// Attach by attempt: the record names the socket; the owner checks the attempt before it answers.
async function attach(who, since) {
	const rec = workerFiles(spec.dir).record;
	for (let i = 0; i < 200; i++) {
		try {
			const r = JSON.parse(readFileSync(rec, "utf8"));
			let buf = "";
			const dec = new TextDecoder();
			await Bun.connect({
				unix: r.socket,
				socket: {
					open(s) { s.write(`${JSON.stringify({ op: "attach", attempt: spec.attempt, from: since })}\n`); },
					data(_s, d) { buf += dec.decode(d, { stream: true }); for (let j; (j = buf.indexOf("\n")) >= 0;) { appendFileSync(join(out, `${who}.frames.jsonl`), `${buf.slice(0, j)}\n`); buf = buf.slice(j + 1); } },
				},
			});
			return;
		} catch {}
		await Bun.sleep(100);
	}
	throw new Error(`no owner for attempt ${spec.attempt}`);
}
