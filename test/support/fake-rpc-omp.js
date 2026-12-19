// A stand-in for `omp --mode rpc-ui` for the headless host's tests (test/integration/headless-owner.test.js and the loop tests
// that run the host): same stdio protocol (newline JSON), scripted behaviour, real child processes. Run it as
// `bun test/support/fake-rpc-omp.js [any omp arguments, ignored]`.
//
// Protocol: prints {"type":"ready"}; answers every get_state with {"type":"response","command":"get_state","id",…}; on a
// `prompt` frame it answers the prompt, emits agent_start and turn_start, runs the script's steps in order, then emits
// turn_end, agent_end and {"type":"prompt_result","id"} and exits (the idle-exit stand-in) with the script's exit code.
//
// The script is JSON, from the file named by env FAKE_RPC or inline in env FAKE_RPC_JSON (none: no steps):
//   { "steps": [ <step>… ], "exit": 0 }
// Steps:
//   { "do": "sh", "cmd": "…" }              a tool call (tool_execution_start/end frames) that really runs `sh -c cmd` and waits
//   { "do": "write", "path", "text" }       writes a file
//   { "do": "stderr", "bytes": N }          writes N bytes of "x" to stderr
//   { "do": "sleep", "ms": N }              waits
//   { "do": "frames", "count": N, "text" }  emits N {"type":"message_update","n":i,"text"} frames, 10 at a time 2 ms apart
//   { "do": "crash", "code": N }            exits N now, mid-turn, with no prompt_result
//   { "do": "hang" }                        never finishes the turn (the heartbeat is still answered)
// The tool's own stdout is discarded (it would be omp's protocol stream); its stderr is inherited.
// Session mode (env FAKE_SESSION_OMP = the loop fixture's terminal fake omp, test/support/loop-fixture.js): the prompt frame's
// message is run as that fake's prompt (this process's arguments minus `--mode rpc-ui`, then the message), so its release/land/exit
// controls decide the turn: exit 0 ends it with prompt_result, any other exit is a crash mid-turn. Stdin EOF kills only the fake's
// own process, as omp's death does; what it started stays.
import { readFileSync, writeFileSync } from "node:fs";

const sessionOmp = process.env.FAKE_SESSION_OMP;
let session = null;
const script = process.env.FAKE_RPC_JSON ? JSON.parse(process.env.FAKE_RPC_JSON) : process.env.FAKE_RPC ? JSON.parse(readFileSync(process.env.FAKE_RPC, "utf8")) : {};
const emit = (f) => process.stdout.write(`${JSON.stringify(f)}\n`);

async function turn(id, message) {
	emit({ type: "response", command: "prompt", id, success: true });
	emit({ type: "agent_start" });
	emit({ type: "turn_start" });
	if (sessionOmp) {
		const args = process.argv.slice(2).filter((a, i, all) => a !== "rpc-ui" && !(a === "--mode" && all[i + 1] === "rpc-ui"));
		session = Bun.spawn([sessionOmp, ...args, message], { stdio: ["ignore", "ignore", "inherit"] });
		const code = await session.exited;
		if (code !== 0) process.exit(code);
	}
	let calls = 0;
	for (const step of script.steps ?? []) {
		if (step.do === "sh") {
			const toolCallId = `t${++calls}`;
			emit({ type: "tool_execution_start", toolCallId, toolName: "bash", args: { command: step.cmd } });
			await Bun.spawn(["sh", "-c", step.cmd], { stdio: ["ignore", "ignore", "inherit"] }).exited;
			emit({ type: "tool_execution_end", toolCallId, toolName: "bash", isError: false });
		} else if (step.do === "write") writeFileSync(step.path, step.text ?? "");
		else if (step.do === "stderr") process.stderr.write("x".repeat(step.bytes));
		else if (step.do === "sleep") await Bun.sleep(step.ms);
		else if (step.do === "frames") for (let n = 0; n < step.count; n++) { emit({ type: "message_update", n, text: step.text }); if (n % 10 === 9) await Bun.sleep(2); }
		else if (step.do === "crash") process.exit(step.code ?? 1);
		else if (step.do === "hang") await new Promise(() => {});
		else throw new Error(`unknown step ${JSON.stringify(step)}`);
	}
	emit({ type: "turn_end" });
	emit({ type: "agent_end" });
	emit({ type: "prompt_result", id });
	setTimeout(() => process.exit(script.exit ?? 0), 50);
}

emit({ type: "ready" });
let buf = "";
for await (const chunk of process.stdin) {
	buf += chunk.toString();
	for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
		const line = buf.slice(0, i);
		buf = buf.slice(i + 1);
		const f = JSON.parse(line);
		if (f.type === "get_state") emit({ type: "response", command: "get_state", id: f.id, success: true, data: { isStreaming: false } });
		else if (f.type === "prompt") void turn(f.id, f.message); // any other frame (abort, a permission answer) is ignored
	}
}
session?.kill("SIGKILL");
process.exit(0); // stdin closed (its owner is gone): like omp, stop whatever the turn was doing
