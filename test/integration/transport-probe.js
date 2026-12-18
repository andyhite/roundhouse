// The OMP transport probe (roundhouse#2j75, docs/standalone/transport.md): what the landed managed extension
// (omp/extensions/roundhouse.ts) keeps, loses or changes when the installed omp runs headless in `--mode rpc-ui`
// and as `omp acp`, against the same isolated issue and prompt. Not a test file: it runs the real installed omp,
// and prints one JSON report to stdout. Run it by hand:
//
//   bun test/integration/transport-probe.js [--keep] [scenario…]     # --keep leaves the temp dir and prints its path
//
// Isolation: a temp dir holds HOME, omp's agent dir (PI_CODING_AGENT_DIR: its config, models.yml and the
// /roundhouse-next prompt, linked as `roundhouse init` links it), a git repo whose committed .roundhouse/config.json
// check is `touch CHECK_RAN`, a fake `kata` (test/support/fake-loop-kata.js, issue g1) and the run sidecars the loop
// writes (src/loop/runs.ts: <run>.config.yml, .env, .omp.json, .state.json, .inbox.jsonl). Every PI_, OMP_,
// ROUNDHOUSE_, KATA_ and TERN_ variable of the caller's is dropped. The model is a scripted OpenAI-compatible server
// on 127.0.0.1 that this process runs: no network, no account, no cost. Each scenario queues the tool calls the
// main agent makes (a step per completion request), so both modes see the same calls in the same order.
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";

const repoRoot = resolve(import.meta.dir, "../..");
const argv = process.argv.slice(2), keep = argv.includes("--keep"), only = argv.filter((a) => !a.startsWith("--"));
const tmp = realpathSync(mkdtempSync("/var/tmp/roundhouse-transport-probe-"));
const dirs = { home: join(tmp, "home"), agent: join(tmp, "agent"), repo: join(tmp, "repo"), bin: join(tmp, "bin"), fake: join(tmp, "fake"), runs: join(tmp, "runs") };
for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
mkdirSync(join(dirs.agent, "prompts"));
symlinkSync(join(repoRoot, "omp/prompts/roundhouse-next.md"), join(dirs.agent, "prompts/roundhouse-next.md"));
const EXT = join(repoRoot, "omp/extensions/roundhouse.ts");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── the scripted model ──────────────────────────────────────────────────────────────────────
// steps: what the next main-agent completion request answers, in order; sub: the same for a subagent's requests (a
// request whose first user message carries SUB-MARK, which the scripted task call puts in its assignment). A step is {tool, args}
// (one tool call), {text} or {status} (an HTTP error). A request with no step left answers "idle." and is counted as
// unscripted.
const model = { steps: [], sub: [], requests: [], unscripted: 0 };
const sse = (o) => `data: ${JSON.stringify(o)}\n\n`;
const server = Bun.serve({
	port: 0, idleTimeout: 0,
	async fetch(req) {
		if (req.method !== "POST") return new URL(req.url).pathname.endsWith("/models") ? Response.json({ data: [{ id: "scripted", object: "model", owned_by: "probe" }] }) : new Response("", { status: 404 });
		const body = await req.json();
		const tools = (body.tools ?? []).map((t) => t.function?.name);
		const messages = body.messages ?? [];
		const sub = JSON.stringify(messages.find((m) => m.role === "user") ?? "").includes("SUB-MARK");
		model.requests.push({ at: Date.now(), model: body.model, tools, messages, sub, system: JSON.stringify(messages.filter((m) => m.role === "system" || m.role === "developer")) });
		let step = tools.length ? (sub ? model.sub : model.steps).shift() : null;
		if (!step) { step = { text: "idle." }; if (tools.length) model.unscripted++; }
		if (step.status) return new Response(JSON.stringify({ error: { message: `scripted ${step.status}` } }), { status: step.status, headers: { "content-type": "application/json" } });
		const id = `c${model.requests.length}`, chunk = (delta, finish = null) => sse({ id, object: "chat.completion.chunk", created: 0, model: "scripted", choices: [{ index: 0, delta, finish_reason: finish }] });
		let out = step.tool
			? chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${randomUUID().slice(0, 8)}`, type: "function", function: { name: step.tool, arguments: JSON.stringify(step.args ?? {}) } }] }) + chunk({}, "tool_calls")
			: chunk({ role: "assistant", content: step.text }) + chunk({}, "stop");
		out += sse({ id, object: "chat.completion.chunk", created: 0, model: "scripted", choices: [], usage: { prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100 } }) + "data: [DONE]\n\n";
		return new Response(out, { headers: { "content-type": "text/event-stream" } });
	},
});
// A priced model, so the state file's cost moves: $1/$2 per million tokens.
writeFileSync(join(dirs.agent, "models.yml"), `providers:
  probe:
    baseUrl: http://127.0.0.1:${server.port}/v1
    apiKey: PROBE_API_KEY
    api: openai-completions
    models:
      - id: scripted
        name: Scripted
        reasoning: false
        input: [text]
        contextWindow: 128000
        maxTokens: 4096
        cost: {input: 1, output: 2, cacheRead: 0, cacheWrite: 0}
`);
// No default model: the launch selects it (--model), as the loop does when a model is configured.
writeFileSync(join(dirs.agent, "config.yml"), "memory:\n  backend: off\n");

// ── kata, git and the repo ──────────────────────────────────────────────────────────────────
writeFileSync(join(dirs.bin, "kata"), `#!${process.execPath}
const { kataCall } = await import(${JSON.stringify(join(repoRoot, "test/support/fake-loop-kata.js"))});
const r = await kataCall(process.argv.slice(2), process.env);
process.stdout.write(r.out); process.stderr.write(r.err); process.exit(r.code);
`);
chmodSync(join(dirs.bin, "kata"), 0o755);
const resetKata = () => writeFileSync(join(dirs.fake, "kata.json"), JSON.stringify({ issues: { g1: { short_id: "g1", title: "Probe issue", status: "open", labels: [], owner: "generator", priority: 1, created_at: "2026-01-01T00:00:00Z", metadata: { "intake.done": "done", "work.status": "building" } } } }));
const kata = () => JSON.parse(readFileSync(join(dirs.fake, "kata.json"), "utf8")).issues.g1;
const gitEnv = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "p", GIT_AUTHOR_EMAIL: "p@p", GIT_COMMITTER_NAME: "p", GIT_COMMITTER_EMAIL: "p@p" };
const git = (...a) => Bun.spawnSync(["git", "-C", dirs.repo, ...a], { env: { ...process.env, ...gitEnv } });
mkdirSync(join(dirs.repo, ".roundhouse"));
writeFileSync(join(dirs.repo, ".roundhouse/config.json"), JSON.stringify({ check: "touch CHECK_RAN", precheck: "touch PRECHECK_RAN" }));
writeFileSync(join(dirs.repo, ".gitignore"), ".evidence/\nCHECK_RAN\nPRECHECK_RAN\n*.pid\n");
git("init", "-q", "-b", "main");
// The repo's roundhouse identity, as `roundhouse init` leaves it, so the verify tool's `roundhouse verify --pre` runs.
const { identify } = await import("../support/identity.js");

// The environment omp runs in: the caller's, minus every variable that could reach the user's omp, kata or Tern.
const cleanEnv = () => {
	const e = {};
	for (const [k, v] of Object.entries(process.env)) if (!/^(PI_|OMP_|ROUNDHOUSE_|KATA_|TERN_|STENCIL_|CLAUDE|XDG_)/.test(k)) e[k] = v;
	return { ...e, ...gitEnv, HOME: dirs.home, PI_CODING_AGENT_DIR: dirs.agent, PROBE_API_KEY: "probe", FAKE_DIR: dirs.fake, PATH: [dirs.bin, join(repoRoot, "bin"), process.env.PATH].join(":") };
};
identify(dirs.repo, cleanEnv());
git("add", "-A"); git("commit", "-q", "-m", "init");

// A run as src/loop/runs.ts launches one: its sidecars and the managed variables, saved beside the overlay.
function newRun() {
	const runId = randomUUID(), base = join(dirs.runs, runId);
	const run = { runId, ompSession: randomUUID(), config: `${base}.config.yml`, env: `${base}.env`, omp: `${base}.omp.json`, state: `${base}.state.json`, inbox: `${base}.inbox.jsonl` };
	run.vars = { KATA_AUTHOR: "generator", ROUNDHOUSE_MANAGED: "1", ROUNDHOUSE_SESSION: `g1-${runId}`, ROUNDHOUSE_ISSUE: "g1", ROUNDHOUSE_OMP: run.omp, ROUNDHOUSE_STATE: run.state, ROUNDHOUSE_INBOX: run.inbox, ROUNDHOUSE_TARGET: "main", ROUNDHOUSE_ASK_TIMEOUT: "600" };
	writeFileSync(run.config, JSON.stringify({ ask: { timeout: 600 }, compaction: { methodOrder: ["soft"] } }));
	writeFileSync(run.env, JSON.stringify(run.vars));
	writeFileSync(run.inbox, "");
	return run;
}
const readJson = (f) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } };
const lines = (f) => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

// ── the two transports, behind one driver shape ─────────────────────────────────────────────
// launch(mode, run, {env, ext, args, ui}) → driver: prompt(text) → a promise of how that prompt ended
// ({status} rpc-ui's prompt_result, {stopReason} acp's session/prompt result), cancel(), steer(text), events (every
// frame, stamped), toolStarts() (the bash/ask/… calls the host saw start), exited (exit code), close() (stdin EOF),
// kill(sig). ui(request) answers a host request (rpc-ui extension_ui_request, acp session/request_permission or
// elicitation): its return is the answer, undefined leaves it unanswered.
function spawnOmp(args, env) {
	const p = Bun.spawn(["omp", ...args], { cwd: dirs.repo, env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
	const events = [], waiters = new Set();
	let stderr = "";
	(async () => { for await (const c of p.stderr) stderr += new TextDecoder().decode(c); })();
	const reader = (onFrame) => (async () => {
		let buf = "";
		for await (const c of p.stdout) {
			buf += new TextDecoder().decode(c);
			for (let i; (i = buf.indexOf("\n")) >= 0;) {
				const l = buf.slice(0, i); buf = buf.slice(i + 1);
				let f; try { f = JSON.parse(l); } catch { continue; }
				f._t = Date.now(); events.push(f); onFrame(f);
				for (const w of waiters) w();
			}
		}
		for (const w of waiters) w();
	})();
	const send = (o) => { try { p.stdin.write(`${JSON.stringify(o)}\n`); p.stdin.flush(); } catch {} };
	const waitFor = (pred, ms = 30_000) => new Promise((res, rej) => {
		const check = () => { const f = events.find(pred); if (f) { waiters.delete(check); clearTimeout(t); res(f); } };
		const t = setTimeout(() => { waiters.delete(check); rej(new Error(`timed out waiting (${args.join(" ")}): ${stderr.slice(-400)}`)); }, ms);
		waiters.add(check); check();
	});
	const exited = p.exited.then((code) => ({ code, at: Date.now() }));
	return { p, events, send, waitFor, reader, exited, stderr: () => stderr };
}

function launch(mode, run, { env = run.vars, ext = true, args = [], ui = () => undefined, resume = null, clientCaps = {} } = {}) {
	const base = ["--model", "probe/scripted", "--config", run.config, ...(ext ? ["-e", EXT] : []), ...args];
	const fullEnv = { ...cleanEnv(), ...env };
	if (mode === "rpc-ui") {
		const o = spawnOmp(["--mode", "rpc-ui", ...base, ...(resume ? ["--resume", resume] : ["--session-id", run.ompSession])], fullEnv);
		let n = 0;
		o.reader((f) => { if (f.type === "extension_ui_request" && ["form", "select", "confirm", "input", "editor", "ask"].includes(f.method)) Promise.resolve(ui(f)).then((a) => a !== undefined && o.send({ type: "extension_ui_response", id: f.id, ...a })); });
		const ready = o.waitFor((f) => f.type === "ready");
		return {
			...o, mode, ready,
			prompt: async (message) => { const id = `p${++n}`; o.send({ id, type: "prompt", message }); const r = await o.waitFor((f) => f.type === "prompt_result" && f.id === id, 120_000); return { status: r.status }; },
			cancel: () => o.send({ id: `a${++n}`, type: "abort" }),
			steer: (message) => o.send({ id: `s${++n}`, type: "steer", message }),
			toolStarts: () => o.events.filter((f) => f.type === "tool_execution_start").map((f) => ({ t: f._t, name: f.toolName, input: f.args })),
			messages: async () => { const id = `m${++n}`; o.send({ id, type: "get_messages" }); return (await o.waitFor((f) => f.id === id && f.type === "response")).data?.messages ?? []; },
			close: () => { try { o.p.stdin.end(); } catch {} },
			kill: (sig = "SIGKILL") => o.p.kill(sig),
		};
	}
	const o = spawnOmp([...base, "acp"], fullEnv);
	let n = 0;
	const pending = new Map();
	o.reader((f) => {
		if (f.id !== undefined && !f.method && pending.has(f.id)) { pending.get(f.id)(f); pending.delete(f.id); }
		// ui's undefined: a permission is allowed once (as the yolo-less default host would), anything else stays unanswered
		else if (f.method && f.id !== undefined) Promise.resolve(ui(f)).then((a) => {
			if (a !== undefined) o.send({ jsonrpc: "2.0", id: f.id, result: a });
			else if (f.method === "session/request_permission") o.send({ jsonrpc: "2.0", id: f.id, result: { outcome: { outcome: "selected", optionId: f.params.options.find((x) => x.kind === "allow_once")?.optionId } } });
		});
	});
	const call = (method, params) => new Promise((res) => { const id = ++n; pending.set(id, res); o.send({ jsonrpc: "2.0", id, method, params }); });
	const d = { ...o, mode, call, sessionId: null };
	d.ready = (async () => {
		const init = await call("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, ...clientCaps } });
		const s = resume ? await call("session/load", { sessionId: resume, cwd: dirs.repo, mcpServers: [] }) : await call("session/new", { cwd: dirs.repo, mcpServers: [] });
		d.sessionId = resume ?? s.result?.sessionId;
		d.init = init.result; d.opened = s;
		return s;
	})();
	d.prompt = async (text) => { const r = await call("session/prompt", { sessionId: d.sessionId, prompt: [{ type: "text", text }] }); return r.error ? { error: r.error } : { stopReason: r.result?.stopReason, usage: r.result?.usage }; };
	d.cancel = () => o.send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: d.sessionId } });
	d.steer = async (text) => (await call("_session/steering", { sessionId: d.sessionId, prompt: [{ type: "text", text }] })).result ?? null;
	d.toolStarts = () => o.events.filter((f) => f.params?.update?.sessionUpdate === "tool_call").map((f) => ({ t: f._t, name: f.params.update.title, input: f.params.update.rawInput }));
	d.close = () => { try { o.p.stdin.end(); } catch {} };
	d.kill = (sig = "SIGKILL") => o.p.kill(sig);
	return d;
}

// What the tool calls answered the model, in call order: the tool messages of the requests from index `from` on.
const toolResults = (from = 0) => {
	const out = new Map();
	for (const r of model.requests.slice(from)) for (const m of r.messages) if (m.role === "tool") out.set(m.tool_call_id, typeof m.content === "string" ? m.content : JSON.stringify(m.content));
	return [...out.values()];
};
const userTexts = (req) => req.messages.filter((m) => m.role === "user").map((m) => (typeof m.content === "string" ? m.content : m.content.map((c) => c.text ?? "").join("")));
const settle = async (d, ms) => Promise.race([d.exited, sleep(ms).then(() => null)]);
const ended = async (d) => { d.close(); const r = await Promise.race([d.exited, sleep(10_000).then(() => null)]); if (!r) { d.kill(); await d.exited; } };
const alive = (pattern) => Bun.spawnSync(["pgrep", "-f", pattern]).exitCode === 0;

// ── scenarios ───────────────────────────────────────────────────────────────────────────────
const scenarios = {
	// The managed launch: model selection, native tools, session identity, the bash guard (the configured check and a
	// shell handoff), a refused handoff tool call, the stop guard and the idle shutdown.
	async managed(mode) {
		resetKata(); rmSync(join(dirs.repo, "CHECK_RAN"), { force: true });
		const run = newRun();
		model.steps.push(
			{ tool: "bash", args: { command: "touch CHECK_RAN" } },
			{ tool: "bash", args: { command: "roundhouse handoff g1 --commit deadbeef" } },
			{ tool: "handoff", args: { commit: "0000000000000000000000000000000000000000", acceptance: [], evidence: ["probe"], blocker: null, message: "probe" } },
			{ tool: "verify", args: {} },
			{ text: "Finished without a handoff." },
		);
		const before = model.requests.length;
		const d = launch(mode, run);
		await d.ready;
		const t0 = Date.now();
		const result = await d.prompt("/roundhouse-next generator g1 roundhouse");
		const promptAt = Date.now();
		const reqs = model.requests.slice(before);
		// The idle shutdown asks omp to end 10 s after the last agent_end (omp/internal/idle.ts). rpc-ui latches that request
		// and acts on it only once another stdin command arrives: poke with get_state after the wait.
		let exit = await settle(d, 14_000), poked = false;
		const state = readJson(run.state), omp = readJson(run.omp);
		if (!exit && mode === "rpc-ui") { poked = true; d.send({ id: "poke", type: "get_state" }); exit = await settle(d, 5_000); }
		if (!exit) await ended(d);
		return {
			promptResult: result,
			modelSelected: reqs[0]?.model,
			nativeTools: ["handoff", "verify", "ask"].map((t) => `${t}:${reqs.some((q) => q.tools.includes(t)) ? "listed" : "not listed"}`),
			handoffInSystemPrompt: reqs[0]?.system.includes("handoff"), // omp offers deferred tools by name in the system prompt
			sameTemplate: userTexts(reqs[0] ?? { messages: [] }).some((t) => t.includes("You are the **generator**")),
			sessionIdentity: { requested: mode === "rpc-ui" ? run.ompSession : "(host cannot name it)", sidecar: omp?.id, acpSessionId: d.sessionId ?? undefined },
			checkRan: existsSync(join(dirs.repo, "CHECK_RAN")),
			hostSawForbiddenStart: d.toolStarts().some((t) => JSON.stringify(t.input ?? "").includes("CHECK_RAN")),
			guardResults: toolResults(before).slice(0, 3).map((t) => t.slice(0, 160)),
			handoffWritten: kata().metadata["work.handoff"] ?? null,
			verifyResult: toolResults(before)[3]?.slice(0, 200),
			requestsAfterFinalText: reqs.length - 5, // the stop guard's continuations (it refuses up to 3 times)
			stateFile: state && { state: state.state, cost: state.cost, tool: state.tool },
			idleShutdown: exit ? { code: exit.code, afterPromptMs: exit.at - promptAt, afterPoke: poked } : `process still running ${poked ? "after the poke" : "14 s after the prompt completed"}`,
			elapsedMs: promptAt - t0,
		};
	},

	// Restoration: the managed variables only in the run's .env beside its --config overlay (a Tern-restarted omp).
	async restore(mode) {
		const run = newRun();
		rmSync(join(dirs.repo, "CHECK_RAN"), { force: true });
		model.steps.push({ tool: "bash", args: { command: "touch CHECK_RAN" } }, { text: "ok" });
		const before = model.requests.length;
		const d = launch(mode, run, { env: {} });
		await d.ready;
		await d.prompt("hello");
		const req = model.requests[before];
		await ended(d);
		return { verifyListed: req?.tools.includes("verify"), guardRefused: !existsSync(join(dirs.repo, "CHECK_RAN")), result: toolResults().at(-1)?.slice(0, 100), sidecarWritten: existsSync(run.omp) };
	},

	// Observing is not blocking: the same forbidden command with no extension loaded. The host cancels as soon as it
	// sees the tool start (five times), or at its next 1 s poll (the loop reads the state file every 1-5 s): whether the
	// command ran is a race the host can't see. With the extension the guard refuses it before it runs (managed), and
	// the host still sees the call start (managed's hostSawForbiddenStart).
	async observe(mode) {
		const trials = [];
		for (const delay of [0, 0, 0, 0, 0, 1000]) {
			rmSync(join(dirs.repo, "CHECK_RAN"), { force: true });
			const run = newRun();
			model.steps.length = 0;
			model.steps.push({ tool: "bash", args: { command: "touch CHECK_RAN" } }, { text: "done" });
			const d = launch(mode, run, { ext: false, args: mode === "acp" ? ["--approval-mode", "yolo"] : [] });
			await d.ready;
			const done = d.prompt("run it");
			await d.waitFor((f) => (f.type === "tool_execution_start" && f.toolName === "bash") || f.params?.update?.sessionUpdate === "tool_call", 60_000);
			if (delay) await sleep(delay);
			d.cancel();
			const r = await done;
			trials.push({ cancelAfterMs: delay, ended: r.status ?? r.stopReason, ran: existsSync(join(dirs.repo, "CHECK_RAN")) });
			await ended(d);
		}
		return { trials, ranDespiteCancel: trials.filter((t) => t.ran).length };
	},

	// The permission gate: ACP asks the client before an unmatched bash runs (no yolo); rpc-ui answers approvals only
	// through an approval select when the approval mode asks. The host denies; the command must not run.
	async permission(mode) {
		rmSync(join(dirs.repo, "CHECK_RAN"), { force: true });
		const run = newRun();
		model.steps.push({ tool: "bash", args: { command: "touch CHECK_RAN" } }, { text: "done" });
		const before = model.requests.length;
		const asked = [];
		const ui = (f) => {
			if (f.method === "session/request_permission") { asked.push({ toolCallId: f.params.toolCall?.toolCallId, options: f.params.options.map((o) => o.kind) }); return { outcome: { outcome: "selected", optionId: f.params.options.find((o) => o.kind === "reject_once")?.optionId } }; }
			if (f.method === "select" && f.approval) { asked.push({ toolCallId: f.toolCallId, options: f.options }); return { value: f.options.find((o) => /deny|reject/i.test(o)) ?? f.options.at(-1) }; }
		};
		const d = launch(mode, run, { ext: false, ui, args: mode === "rpc-ui" ? ["--approval-mode", "always-ask"] : [] });
		await d.ready;
		const r = await d.prompt("run it");
		await ended(d);
		return { asked, promptEnded: r, ran: existsSync(join(dirs.repo, "CHECK_RAN")), result: toolResults(before).at(-1)?.slice(0, 160) };
	},

	// A live question: the host answers the first ask through the transport; the second is answered through the
	// loop's inbox (src/loop/inbox.ts tellAnswer) while it is open, then the same answer again (a duplicate), then the
	// host's own late answer to the second ask's request. Receipts come back in <inbox>.answers.
	async ask(mode) {
		resetKata();
		const run = newRun();
		// two fields: a radio group and a required text input
		const form = (q) => ({ html: `<form><p>${q}</p><label><input type="radio" name="pick" value="a" checked> A</label><label><input type="radio" name="pick" value="b"> B</label><label>Why <input type="text" name="why" required></label></form>` });
		model.steps.push({ tool: "ask", args: form("first") }, { tool: "ask", args: form("second") }, { text: "done" });
		const before = model.requests.length, requests = [];
		const answerOf = (f) => (f.method === "form" ? { data: { pick: "b", why: "probe" } } : { action: "accept", content: { pick: "b", why: "probe" } });
		const ui = (f) => {
			requests.push({ method: f.method, id: f.id, timeout: f.timeout ?? f.params?.timeout, carries: f.html ? "html form" : f.params?.requestedSchema ? `schema ${Object.keys(f.params.requestedSchema.properties ?? {}).join(",")}` : undefined });
			if (requests.length === 1) return answerOf(f);
		};
		const d = launch(mode, run, { ui, clientCaps: { elicitation: { form: {} } } });
		await d.ready;
		const done = d.prompt("ask me");
		// the second ask is live once the host holds its request and the state file names an open ask
		let ask = null;
		for (let i = 0; i < 200 && !ask; i++) { await sleep(100); const s = readJson(run.state); if (s?.ask && requests.length >= 2) ask = s.ask; }
		const until = new Date(Date.now() + 60_000).toISOString();
		const tell = (id, text) => appendFileSync(run.inbox, `${JSON.stringify({ at: new Date().toISOString(), answer: { id, ask: ask?.id ?? "none", text, until } })}\n`);
		tell("ans-1", "pick b via inbox");
		await sleep(2500);
		tell("ans-2", "duplicate");
		// the host answers the second request late, after the inbox answer ended that ask
		const second = d.events.find((f) => (f.type === "extension_ui_request" && f.method === "form") || f.method === "elicitation/create" ? f.id === requests[1]?.id : false);
		if (second) { if (mode === "rpc-ui") d.send({ type: "extension_ui_response", id: second.id, data: { pick: "a", why: "LATE-ANSWER" } }); else d.send({ jsonrpc: "2.0", id: second.id, result: { action: "accept", content: { pick: "a", why: "LATE-ANSWER" } } }); }
		const r = await Promise.race([done, sleep(30_000).then(() => "prompt still open 30 s after the inbox answer")]);
		await sleep(1500);
		const receipts = existsSync(`${run.inbox}.answers`) ? lines(`${run.inbox}.answers`) : [];
		const cancels = d.events.filter((f) => f.type === "extension_ui_request" && f.method === "cancel").map((f) => f.targetId);
		const reqs = model.requests.slice(before);
		await ended(d);
		return { askListed: reqs[0]?.tools.includes("ask"), hostRequests: requests, liveAskInStateFile: ask, receipts, hostToldToClose: cancels, results: toolResults(before).map((t) => t.slice(0, 140)), lateHostAnswerReachedModel: reqs.some((q) => JSON.stringify(q.messages).includes("LATE-ANSWER")), promptEnded: r };
	},

	// Cancellation of a running command, and whether its process survives; then a steer into a live tool call.
	async cancel(mode) {
		const run = newRun();
		const tag = `${31 + Math.random()}`.slice(0, 7);
		model.steps.push({ tool: "bash", args: { command: `sleep ${tag}` } }, { text: "after cancel" });
		const d = launch(mode, run, { args: mode === "acp" ? ["--approval-mode", "yolo"] : [] });
		await d.ready;
		const done = d.prompt("sleep");
		await d.waitFor((f) => (f.type === "tool_execution_start" && f.toolName === "bash") || f.params?.update?.sessionUpdate === "tool_call", 60_000);
		await sleep(500);
		const t0 = Date.now(); d.cancel();
		const r = await Promise.race([done, sleep(20_000).then(() => "not ended 20 s after cancel")]);
		const cancelMs = Date.now() - t0;
		await sleep(500);
		const childAlive = alive(`sleep ${tag}`);
		// steer: a 3 s command, a steer sent while it runs; the next request should carry it
		const tag2 = `${3 + Math.random()}`.slice(0, 6);
		model.steps.push({ tool: "bash", args: { command: `sleep ${tag2}` } }, { text: "steered" });
		const before = model.requests.length;
		const done2 = d.prompt("again");
		await d.waitFor((f) => ((f.type === "tool_execution_start" && f.toolName === "bash") || f.params?.update?.sessionUpdate === "tool_call") && JSON.stringify(f).includes(tag2), 60_000);
		const steerAnswer = await d.steer("STEER-MARK");
		const r2 = await Promise.race([done2, sleep(30_000).then(() => "not ended")]);
		const carried = model.requests.slice(before).findIndex((q) => userTexts(q).some((t) => t.includes("STEER-MARK")));
		// steer while idle
		const idleSteer = await d.steer("IDLE-STEER");
		await sleep(1500);
		const idleSteerRan = model.requests.slice(before).some((q) => userTexts(q).some((t) => t.includes("IDLE-STEER")));
		await ended(d);
		return { cancelEnded: r, cancelMs, commandSurvivedCancel: childAlive, steerAnswer: steerAnswer ?? "(rpc: no payload)", steerCarriedInRequest: carried, steerPromptEnded: r2, idleSteer: idleSteer ?? "(rpc: no payload)", idleSteerRan };
	},

	// Completion and idle: a message the loop writes to the inbox after the agent finished (an agent-initiated turn),
	// a provider error omp retries, and whether the session ends on its own.
	async idle(mode) {
		resetKata();
		const run = newRun();
		model.steps.push({ text: "first" });
		const d = launch(mode, run, { args: mode === "acp" ? ["--approval-mode", "yolo"] : [] });
		await d.ready;
		const r1 = await d.prompt("hi");
		const before = model.requests.length, eventsBefore = d.events.length;
		model.steps.push({ status: 503 }, { text: "after retry" });
		appendFileSync(run.inbox, `${JSON.stringify({ at: new Date().toISOString(), text: "INBOX-MARK" })}\n`);
		let retrySeen = null;
		for (let i = 0; i < 100; i++) { await sleep(100); const s = readJson(run.state); if (s?.retry) { retrySeen = s.retry; break; } }
		await sleep(6000);
		const inboxRan = model.requests.slice(before).some((q) => userTexts(q).some((t) => t.includes("INBOX-MARK")));
		const exit = await settle(d, 25_000);
		const later = d.events.slice(eventsBefore);
		if (!exit) await ended(d);
		return {
			firstPrompt: r1, inboxTurnRan: inboxRan, requestsForInboxTurn: model.requests.length - before, retryInStateFile: retrySeen,
			retryFrames: later.filter((f) => /retry/.test(f.type ?? f.method ?? "")).map((f) => f.type ?? f.method),
			agentInitiatedTurnSignals: mode === "rpc-ui" ? later.filter((f) => ["agent_start", "agent_end", "prompt_result", "session_settled"].includes(f.type)).map((f) => f.type) : later.filter((f) => f.params?.update).map((f) => f.params.update.sessionUpdate),
			idleShutdown: exit ? { code: exit.code } : "still running 25 s later",
		};
	},

	// A subagent's usage: the main agent runs the task tool once; the subagent's request is priced like the main
	// agent's. The state file must keep the main agent's state and add the subagent's cost.
	async subagent(mode) {
		const run = newRun();
		model.steps.push({ tool: "task", args: { context: "probe", tasks: [{ name: "Probe", task: "SUB-MARK answer ok", solutionSpace: "given" }] } }, { text: "main done" });
		model.sub.push({ text: "sub ok" });
		const before = model.requests.length;
		const d = launch(mode, run, { args: mode === "acp" ? ["--approval-mode", "yolo"] : [] });
		await d.ready;
		const r = await d.prompt("delegate");
		await sleep(3000);
		const reqs = model.requests.slice(before), state = readJson(run.state);
		await ended(d);
		const main = reqs.filter((q) => !q.sub).length, sub = reqs.filter((q) => q.sub).length;
		return { promptEnded: r, mainRequests: main, subRequests: sub, expectedCostAll: Number(((main + sub) * 0.0012).toFixed(4)), expectedCostMainOnly: Number((main * 0.0012).toFixed(4)), stateFile: state && { state: state.state, cost: Number(state.cost?.toFixed(4)) } };
	},

	// Losing the transport owner: stdin EOF, then SIGKILL, mid-command; whether the command and omp survive, then a
	// relaunch on the same session (rpc-ui --resume, acp session/load) and whether anything replays.
	async recovery(mode) {
		const out = {};
		for (const how of ["eof", "sigkill"]) {
			const run = newRun();
			const tag = `${41 + Math.random()}`.slice(0, 7);
			model.steps.push({ tool: "bash", args: { command: `sleep ${tag}` } }, { text: "resumed" });
			const d = launch(mode, run, { args: mode === "acp" ? ["--approval-mode", "yolo"] : [] });
			await d.ready;
			d.prompt("long").catch(() => {});
			await d.waitFor((f) => (f.type === "tool_execution_start" && f.toolName === "bash") || f.params?.update?.sessionUpdate === "tool_call", 60_000);
			appendFileSync(run.inbox, `${JSON.stringify({ at: new Date().toISOString(), text: "BEFORE-LOSS" })}\n`);
			await sleep(1500);
			const t0 = Date.now();
			if (how === "eof") d.close(); else d.kill("SIGKILL");
			const exit = await Promise.race([d.exited, sleep(30_000).then(() => null)]);
			await sleep(500);
			const sessionId = mode === "rpc-ui" ? run.ompSession : d.sessionId;
			// the dead process read BEFORE-LOSS (its offset moved past it) but never got it to the model: at most once
			const r = { ompExited: exit ? { code: exit.code, afterMs: exit.at - t0 } : "still running 30 s after", commandSurvived: alive(`sleep ${tag}`), inboxLineConsumedByDeadProcess: existsSync(`${run.inbox}.offset`) && Number(readFileSync(`${run.inbox}.offset`, "utf8")) >= readFileSync(run.inbox).length };
			if (!exit) { d.kill(); await d.exited; }
			Bun.spawnSync(["pkill", "-f", `sleep ${tag}`]);
			// relaunch on the same session, without a prompt: what comes back, and does anything run again?
			const before = model.requests.length, usage0 = readJson(run.state)?.cost ?? null;
			const d2 = launch(mode, run, { resume: sessionId, args: mode === "acp" ? ["--approval-mode", "yolo"] : [] });
			let reopened;
			try { reopened = await d2.ready; } catch (e) { reopened = String(e); }
			await sleep(4000);
			r.relaunch = {
				opened: mode === "acp" ? (reopened?.error ? reopened.error : "loaded") : (d2.events.some((f) => f.type === "ready") ? "ready" : "no ready frame"),
				historyReplayedAsUpdates: mode === "acp" ? d2.events.filter((f) => f.params?.update).length : undefined,
				requestsWithoutPrompt: model.requests.length - before,
				inboxRedelivered: model.requests.slice(before).some((q) => userTexts(q).some((t) => t.includes("BEFORE-LOSS"))),
				costBefore: usage0, costAfter: readJson(run.state)?.cost ?? null,
			};
			if (mode === "rpc-ui") { try { r.relaunch.messages = (await d2.messages()).length; } catch {} }
			await ended(d2);
			out[how] = r;
		}
		// omp's own continuation of an interrupted turn (what a Tern restart runs: --restore) is interactive only
		const restore = Bun.spawnSync(["omp", "--model", "probe/scripted", ...(mode === "rpc-ui" ? ["--mode", "rpc-ui", "--restore", randomUUID()] : ["--restore", randomUUID(), "acp"])], { cwd: dirs.repo, env: cleanEnv(), stdin: "ignore" });
		out.restoreFlag = { exit: restore.exitCode, says: restore.stderr.toString().match(/--restore[^\n]*/)?.[0] };
		return out;
	},
};

const report = { omp: Bun.spawnSync(["omp", "--version"]).stdout.toString().trim(), extension: "omp/extensions/roundhouse.ts", tmp: keep ? tmp : undefined, scenarios: {} };
try {
	for (const [name, fn] of Object.entries(scenarios)) {
		if (only.length && !only.includes(name)) continue;
		for (const mode of ["rpc-ui", "acp"]) {
			model.steps.length = 0; model.sub.length = 0;
			const key = `${name}/${mode}`;
			process.stderr.write(`${key} …\n`);
			try { report.scenarios[key] = await fn(mode); } catch (e) { report.scenarios[key] = { error: String(e?.stack ?? e).slice(0, 800) }; }
			report.scenarios[key].unscriptedSoFar = model.unscripted;
		}
	}
} finally {
	server.stop(true);
	if (!keep) rmSync(tmp, { recursive: true, force: true });
}
console.log(JSON.stringify(report, null, 2));
