// The OMP transport probe (roundhouse#2j75, docs/standalone/transport.md): what the landed managed extension
// (omp/extensions/roundhouse.ts) keeps, loses or changes when the installed omp runs headless in `--mode rpc-ui`
// and as `omp acp`, against the same isolated issue and prompt, beside the same omp run interactively ("native":
// in a pseudo-terminal, with the argv the loop gives a Tern tab). Not a test file: it runs the real installed omp,
// and prints one JSON report to stdout. Run it by hand:
//
//   bun test/integration/transport-probe.js [--keep] [--modes=native,rpc-ui,acp] [--record=<dir>] [scenario…]     # --keep leaves the temp dir and prints its path
//
// --record=<dir> also writes each scenario's recording, <dir>/<scenario>.<mode>.jsonl: one line per thing the host could
// observe, in order ({t, src, run, …}): every rpc-ui frame (src frame, message bodies cut to their role and usage), each
// distinct state file the extension wrote (state), each answer receipt (receipt) and inbox line (inbox), each launch and
// exit, and at the end the run's omp transcripts cut to their assistant usage (transcript). Temp paths read <tmp>. The
// harness's event contract replays these (test/src/integrations/omp-events.test.js).
//
// Isolation: a temp dir holds HOME, omp's agent dir (PI_CODING_AGENT_DIR: its config, models.yml and the
// /roundhouse-next prompt, linked as `roundhouse init` links it), a git repo whose committed .roundhouse/config.json
// check is `touch CHECK_RAN`, a fake `kata` (test/support/fake-loop-kata.js, issue g1) and the run sidecars the loop
// writes (src/loop/runs.ts: <run>.config.yml, .env, .omp.json, .state.json, .inbox.jsonl). Every PI_, OMP_,
// ROUNDHOUSE_, KATA_ and TERN_ variable of the caller's is dropped. The model is a scripted OpenAI-compatible server
// on 127.0.0.1 that this process runs: no network, no account, no cost. Each scenario queues the tool calls the
// main agent makes (a step per completion request), so every mode sees the same calls in the same order. An `omp`
// shim ahead of the real one on the session's PATH answers only `omp usage --json` (what the extension asks after an
// error stop), from <fake>/usage.json, so a scenario can report the provider's limit exhausted.
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";

const repoRoot = resolve(import.meta.dir, "../..");
const argv = process.argv.slice(2), keep = argv.includes("--keep"), only = argv.filter((a) => !a.startsWith("--"));
const modes = argv.find((a) => a.startsWith("--modes="))?.slice(8).split(",") ?? ["native", "rpc-ui", "acp"];
const recordDir = argv.find((a) => a.startsWith("--record="))?.slice(9) ?? null;
const tmp = realpathSync(mkdtempSync("/var/tmp/roundhouse-transport-probe-"));
const dirs = { home: join(tmp, "home"), agent: join(tmp, "agent"), repo: join(tmp, "repo"), bin: join(tmp, "bin"), fake: join(tmp, "fake"), runs: join(tmp, "runs") };
for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
mkdirSync(join(dirs.agent, "prompts"));
symlinkSync(join(repoRoot, "omp/prompts/roundhouse-next.md"), join(dirs.agent, "prompts/roundhouse-next.md"));
const EXT = join(repoRoot, "omp/extensions/roundhouse.ts");
const OMP = Bun.which("omp"); // the real one, resolved before the shim joins the session's PATH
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
		// the TUI's own side requests (a session title, a predicted next message) carry the agent's tools but are no turn
		// of it: they get "idle." and stay out of the script and the record
		const side = !tools.length || /<title-request>|<composer-prediction>/.test(JSON.stringify(messages.at(-1) ?? ""));
		const sub = JSON.stringify(messages.find((m) => m.role === "user") ?? "").includes("SUB-MARK");
		const queue = sub ? model.sub : model.steps;
		let step = side ? { text: "idle." } : queue.shift();
		if (step?.times > 1) queue.unshift({ ...step, times: step.times - 1 });
		step?.before?.();
		if (!step) { step = { text: "idle." }; model.unscripted++; }
		if (!side) model.requests.push({ at: Date.now(), model: body.model, tools, messages, sub, status: step.status ?? 200, system: JSON.stringify(messages.filter((m) => m.role === "system" || m.role === "developer")) });
		if (step.status) return new Response(JSON.stringify({ error: { message: step.message ?? `scripted ${step.status}` } }), { status: step.status, headers: { "content-type": "application/json" } });
		const calls = step.tools ?? (step.tool ? [step] : null);
		const id = `c${model.requests.length}`, chunk = (delta, finish = null) => sse({ id, object: "chat.completion.chunk", created: 0, model: "scripted", choices: [{ index: 0, delta, finish_reason: finish }] });
		let out = calls
			? chunk({ role: "assistant", tool_calls: calls.map((c, index) => ({ index, id: `call_${randomUUID().slice(0, 8)}`, type: "function", function: { name: c.tool, arguments: JSON.stringify(c.args ?? {}) } })) }) + chunk({}, "tool_calls")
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
// Session-level retries quick and few, so a scenario sees omp's own retry start and end in seconds.
// The setup wizard off, as on any machine where omp ran before (it would hold the first interactive launch).
writeFileSync(join(dirs.agent, "config.yml"), "memory:\n  backend: off\nretry:\n  baseDelayMs: 200\n  maxRetries: 2\nstartup:\n  setupWizard: false\ntui:\n  motion: none\n");

// ── kata, git and the repo ──────────────────────────────────────────────────────────────────
writeFileSync(join(dirs.bin, "kata"), `#!${process.execPath}
const { kataCall } = await import(${JSON.stringify(join(repoRoot, "test/support/fake-loop-kata.js"))});
const r = await kataCall(process.argv.slice(2), process.env);
process.stdout.write(r.out); process.stderr.write(r.err); process.exit(r.code);
`);
chmodSync(join(dirs.bin, "kata"), 0o755);
writeFileSync(join(dirs.bin, "omp"), `#!/bin/sh\nif [ "$1" = usage ]; then cat "$FAKE_DIR/usage.json"; exit 0; fi\nexec ${JSON.stringify(OMP)} "$@"\n`);
chmodSync(join(dirs.bin, "omp"), 0o755);
const usage = (reports) => writeFileSync(join(dirs.fake, "usage.json"), JSON.stringify({ reports }));
usage([]);
// g1: a generator's issue (building); a scenario may make it the evaluator's. uid and body make its requirements digest.
const resetKata = (meta = {}, owner = "generator") => writeFileSync(join(dirs.fake, "kata.json"), JSON.stringify({ issues: { g1: { short_id: "g1", uid: "01PROBEG1000000000000000000", title: "Probe issue", body: "The probe's requirement.", status: "open", labels: [], owner, priority: 1, created_at: "2026-01-01T00:00:00Z", metadata: { "intake.done": "done", "work.status": "building", ...meta } } } }));
const editKata = (fn) => { const f = join(dirs.fake, "kata.json"), s = JSON.parse(readFileSync(f, "utf8")); fn(s.issues.g1); writeFileSync(f, JSON.stringify(s)); };
const gitOut = (...a) => git(...a).stdout.toString().trim();
const kata = () => JSON.parse(readFileSync(join(dirs.fake, "kata.json"), "utf8")).issues.g1;
const gitEnv = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "p", GIT_AUTHOR_EMAIL: "p@p", GIT_COMMITTER_NAME: "p", GIT_COMMITTER_EMAIL: "p@p" };
const git = (...a) => Bun.spawnSync(["git", "-C", dirs.repo, ...a], { env: { ...process.env, ...gitEnv } });
mkdirSync(join(dirs.repo, ".roundhouse"));
writeFileSync(join(dirs.repo, ".roundhouse/config.json"), JSON.stringify({ check: "touch CHECK_RAN", precheck: "touch PRECHECK_RAN" }));
writeFileSync(join(dirs.repo, ".gitignore"), ".evidence/\nCHECK_RAN\nPRECHECK_RAN\nPERM_RAN\n*.pid\n");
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
function newRun(role = "generator") {
	const runId = randomUUID(), base = join(dirs.runs, runId);
	const run = { runId, role, ompSession: randomUUID(), config: `${base}.config.yml`, env: `${base}.env`, omp: `${base}.omp.json`, state: `${base}.state.json`, inbox: `${base}.inbox.jsonl` };
	run.vars = { KATA_AUTHOR: role, ROUNDHOUSE_MANAGED: "1", ROUNDHOUSE_SESSION: `g1-${runId}`, ROUNDHOUSE_ISSUE: "g1", ROUNDHOUSE_OMP: run.omp, ROUNDHOUSE_STATE: run.state, ROUNDHOUSE_INBOX: run.inbox, ROUNDHOUSE_TARGET: "main", ROUNDHOUSE_ASK_TIMEOUT: "600" };
	writeFileSync(run.config, JSON.stringify({ ask: { timeout: 600 }, compaction: { methodOrder: ["soft"] } }));
	writeFileSync(run.env, JSON.stringify(run.vars));
	writeFileSync(run.inbox, "");
	tapeRuns.add(run);
	return run;
}

// ── the recording (--record) ────────────────────────────────────────────────────────────────
// tape: the running scenario's lines, null when not recording; tapeRuns: its runs, whose sidecars the recorder polls.
let tape = null;
const tapeRuns = new Set();
const cutMessage = (m) => (m && typeof m === "object" ? { role: m.role, ...(m.usage && { usage: m.usage }), ...(m.stopReason && { stopReason: m.stopReason }), ...(m.errorMessage && { errorMessage: String(m.errorMessage).slice(0, 200) }) } : m);
// A frame as recorded: streaming deltas dropped (null), message bodies cut to role and usage, long strings cut.
function cutFrame(f) {
	if (f.type === "message_update" || f.type === "tool_execution_update") return null;
	const { _t, ...o } = f;
	if (o.message) o.message = cutMessage(o.message);
	if (Array.isArray(o.messages)) o.messages = o.messages.map(cutMessage);
	if (Array.isArray(o.data?.messages)) o.data = { ...o.data, messages: o.data.messages.map(cutMessage) };
	if (o.result !== undefined) o.result = "[result]";
	if (Array.isArray(o.toolResults)) o.toolResults = o.toolResults.length;
	if (Array.isArray(o.commands)) o.commands = o.commands.length;
	return JSON.parse(JSON.stringify(o, (_k, v) => (typeof v === "string" && v.length > 400 ? `${v.slice(0, 400)}…` : v)));
}
const STATE_KEYS = ["state", "since", "activity", "tool", "cost", "ask", "retry", "usageLimit", "fallback"]; // a state file as recorded: no context or subagent details
const record = (src, run, o = {}) => { if (tape) tape.push({ t: Date.now(), src, run: run.runId, ...o }); };
const seenOf = new Map(); // run → { state: last state text, receipts: lines recorded, inbox: lines recorded }
function pollTape() {
	for (const run of tapeRuns) {
		const s = seenOf.get(run) ?? { state: null, receipts: 0, inbox: 0 };
		seenOf.set(run, s);
		let text = null; try { text = readFileSync(run.state, "utf8"); } catch {}
		if (text && text !== s.state) { s.state = text; try { const st = JSON.parse(text); record("state", run, { state: Object.fromEntries(STATE_KEYS.filter((k) => k in st).map((k) => [k, st[k]])) }); } catch {} }
		const receipts = lines(`${run.inbox}.answers`), inbox = lines(run.inbox);
		for (const r of receipts.slice(s.receipts)) record("receipt", run, { receipt: r });
		for (const l of inbox.slice(s.inbox)) record("inbox", run, { line: l });
		s.receipts = receipts.length; s.inbox = inbox.length;
	}
}
// The run's omp transcripts at the end, each cut to its assistant messages' usage: the main session's and its subagents'.
function recordTranscripts() {
	for (const run of tapeRuns) {
		const side = readJson(run.omp);
		if (!side?.file || !existsSync(side.file)) continue;
		const dir = side.file.replace(/\.jsonl$/, "");
		const files = [side.file, ...(existsSync(dir) ? [...new Bun.Glob("**/*.jsonl").scanSync({ cwd: dir, absolute: true })] : [])];
		for (const f of files) {
			const entries = lines(f).filter((e) => e.type === "message").map((e) => ({ type: e.type, message: cutMessage(e.message) }));
			record("transcript", run, { file: f === side.file ? "main" : f.slice(dir.length + 1), entries });
		}
	}
}
const readJson = (f) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } };
const lines = (f) => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

// ── the three modes, behind one driver shape ────────────────────────────────────────────────
// launch(mode, run, {env, ext, args, ui}) → driver: prompt(text) → a promise of how that prompt ended
// ({status} rpc-ui's prompt_result, {stopReason} acp's session/prompt result, {state} native's state file), cancel(),
// steer(text), waitTool(text) (a tool call whose input holds text has started), events (every frame, stamped; none
// native), toolStarts() (the bash/ask/… calls the host saw start), exited (exit code), close() (stdin EOF; native:
// the terminal closes), kill(sig). ui(request) answers a host request (rpc-ui extension_ui_request, acp
// session/request_permission or elicitation): its return is the answer; undefined leaves it unanswered, except that an
// acp permission is then allowed once; null leaves even that unanswered.
function spawnOmp(args, env) {
	const p = Bun.spawn([OMP, ...args], { cwd: dirs.repo, env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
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

// Native: omp's TUI in a pseudo-terminal, the loop's argv (the prompt is its last argument, src/loop/runs.ts). The host
// sees only the screen: a turn has ended when the extension's state file says idle (or usage_limit) and no model
// request came for 1.5 s; a later prompt is typed. A relaunch is a Tern restart's `--restore <session>`.
function launchNative(run, { fullEnv, base, resume }) {
	let p = null, screen = "", done;
	const exited = new Promise((r) => { done = r; });
	const start = (initial) => {
		p = Bun.spawn([OMP, ...base, ...(resume ? ["--restore", resume] : ["--session-id", run.ompSession]), ...(initial ? [initial] : [])],
			{ cwd: dirs.repo, env: { ...fullEnv, TERM: "xterm-256color" }, terminal: { cols: 160, rows: 50, data(_t, d) { screen = (screen + new TextDecoder().decode(d)).slice(-100_000); } } });
		record("launch", run, { mode: "native", resume: !!resume });
		p.exited.then((code) => { record("exit", run, { code }); done({ code, at: Date.now() }); });
	};
	const type = async (text) => { p.terminal.write(text); await sleep(300); p.terminal.write("\r"); };
	const plain = (s) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[()][A-Z0-9]|\x1b[=>]/g, "");
	const turn = async (t0) => {
		for (const end = Date.now() + 120_000; Date.now() < end;) {
			if (await settle({ exited }, 250)) return { exited: true };
			const s = readJson(run.state), last = model.requests.at(-1)?.at ?? 0;
			if (s && ["idle", "usage_limit"].includes(s.state) && Date.parse(s.activity) > t0 && Date.now() - Math.max(last, Date.parse(s.activity)) > 1500) return { state: s.state };
		}
		return { error: "turn not settled in 120 s", screen: plain(screen).slice(-1500) };
	};
	const d = {
		mode: "native", events: [], exited, screen: () => plain(screen),
		ready: resume ? (start(null), sleep(4000)) : Promise.resolve(),
		prompt: async (text) => { const t0 = Date.now(); if (!p) start(text); else await type(text); return turn(t0); },
		cancel: () => p.terminal.write("\x1b"),
		steer: async (text) => { await type(text); },
		waitTool: async (text) => { for (let i = 0; i < 600; i++) { if (alive(text)) return; await sleep(100); } throw new Error(`no ${text} running: ${plain(screen).slice(-400)}`); },
		toolStarts: () => [],
		close: () => { try { p.terminal.close(); } catch {} },
		kill: (sig = "SIGKILL") => p?.kill(sig),
		send: () => {},
	};
	return d;
}

const toolStarted = (f) => (f.type === "tool_execution_start" && f.toolName === "bash") || f.params?.update?.sessionUpdate === "tool_call";
function launch(mode, run, { env = run.vars, ext = true, args = [], ui = () => undefined, resume = null, clientCaps = {} } = {}) {
	const base = ["--model", "probe/scripted", "--config", run.config, ...(ext ? ["-e", EXT] : []), ...args];
	const fullEnv = { ...cleanEnv(), ...env };
	if (mode === "native") return launchNative(run, { fullEnv, base, resume });
	if (mode === "rpc-ui") {
		const o = spawnOmp(["--mode", "rpc-ui", ...base, ...(resume ? ["--resume", resume] : ["--session-id", run.ompSession])], fullEnv);
		record("launch", run, { mode: "rpc-ui", resume: !!resume });
		o.exited.then(({ code }) => record("exit", run, { code }));
		let n = 0;
		o.reader((f) => {
			const cut = tape && cutFrame(f);
			if (cut) record("frame", run, { frame: cut });
			if (f.type === "extension_ui_request" && ["form", "select", "confirm", "input", "editor", "ask"].includes(f.method)) Promise.resolve(ui(f)).then((a) => a != null && o.send({ type: "extension_ui_response", id: f.id, ...a }));
		});
		const ready = o.waitFor((f) => f.type === "ready");
		return {
			...o, mode, ready,
			prompt: async (message) => { const id = `p${++n}`; o.send({ id, type: "prompt", message }); const r = await o.waitFor((f) => f.type === "prompt_result" && f.id === id, 120_000); return { status: r.status }; },
			cancel: () => o.send({ id: `a${++n}`, type: "abort" }),
			steer: (message) => o.send({ id: `s${++n}`, type: "steer", message }),
			waitTool: (text) => o.waitFor((f) => toolStarted(f) && JSON.stringify(f).includes(text), 60_000),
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
		// ui's undefined: a permission is allowed once (as the yolo-less default host would), anything else stays unanswered; null: nothing is answered
		else if (f.method && f.id !== undefined) Promise.resolve(ui(f)).then((a) => {
			if (a != null) o.send({ jsonrpc: "2.0", id: f.id, result: a });
			else if (a === undefined && f.method === "session/request_permission") o.send({ jsonrpc: "2.0", id: f.id, result: { outcome: { outcome: "selected", optionId: f.params.options.find((x) => x.kind === "allow_once")?.optionId } } });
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
	d.waitTool = (text) => o.waitFor((f) => toolStarted(f) && JSON.stringify(f).includes(text), 60_000);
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
			sessionIdentity: { requested: mode !== "acp" ? run.ompSession : "(host cannot name it)", sidecar: omp?.id, acpSessionId: d.sessionId ?? undefined },
			checkRan: existsSync(join(dirs.repo, "CHECK_RAN")),
			hostSawForbiddenStart: mode === "native" ? "n/a: no event stream (the screen shows it)" : d.toolStarts().some((t) => JSON.stringify(t.input ?? "").includes("CHECK_RAN")),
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
		const promptEnded = await d.prompt("hello");
		const req = model.requests[before];
		await ended(d);
		return { promptEnded, verifyListed: req?.tools.includes("verify"), guardRefused: !!req && !existsSync(join(dirs.repo, "CHECK_RAN")), result: toolResults().at(-1)?.slice(0, 100), sidecarWritten: existsSync(run.omp) };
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
		// native: the TUI shows the form to a person, so only the second ask (answered through the inbox) runs
		model.steps.push(...(mode === "native" ? [] : [{ tool: "ask", args: form("first") }]), { tool: "ask", args: form("second") }, { text: "done" });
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
		for (let i = 0; i < 200 && !ask; i++) { await sleep(100); const s = readJson(run.state); if (s?.ask && requests.length >= (mode === "native" ? 0 : 2)) ask = s.ask; }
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
		// /bin/sleep: omp's bash runs a bare `sleep` in process, and the question is whether a real child survives
		model.steps.push({ tool: "bash", args: { command: `/bin/sleep ${tag}` } }, { text: "after cancel" });
		const d = launch(mode, run, { args: mode === "acp" ? ["--approval-mode", "yolo"] : [] });
		await d.ready;
		const done = d.prompt("sleep");
		await d.waitTool(`sleep ${tag}`);
		await sleep(500);
		const t0 = Date.now(); d.cancel();
		const r = await Promise.race([done, sleep(20_000).then(() => "not ended 20 s after cancel")]);
		const cancelMs = Date.now() - t0;
		await sleep(500);
		const childAlive = alive(`sleep ${tag}`);
		Bun.spawnSync(["pkill", "-f", `sleep ${tag}`]);
		// steer: a 3 s command, a steer sent while it runs; the next request should carry it
		const tag2 = `${3 + Math.random()}`.slice(0, 6);
		model.steps.length = 0; // the cancelled turn's reply, if it never asked for it
		model.steps.push({ tool: "bash", args: { command: `/bin/sleep ${tag2}` } }, { text: "steered" });
		const before = model.requests.length;
		const done2 = d.prompt("again");
		await d.waitTool(`sleep ${tag2}`);
		const steerAnswer = await d.steer("STEER-MARK");
		const r2 = await Promise.race([done2, sleep(30_000).then(() => "not ended")]);
		const carried = model.requests.slice(before).findIndex((q) => userTexts(q).some((t) => t.includes("STEER-MARK")));
		// steer while idle
		const idleSteer = mode === "native" ? "n/a: typing while idle is a prompt" : await d.steer("IDLE-STEER");
		await sleep(1500);
		const idleSteerRan = model.requests.slice(before).some((q) => userTexts(q).some((t) => t.includes("IDLE-STEER")));
		await ended(d);
		return { cancelEnded: r, cancelMs, commandSurvivedCancel: childAlive, steerAnswer: steerAnswer ?? "(no payload)", steerCarriedInRequest: carried, steerPromptEnded: r2, idleSteer: idleSteer ?? "(no payload)", idleSteerRan };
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
			agentInitiatedTurnSignals: mode === "native" ? "n/a: no event stream" : mode === "rpc-ui" ? later.filter((f) => ["agent_start", "agent_end", "prompt_result", "session_settled"].includes(f.type)).map((f) => f.type) : later.filter((f) => f.params?.update).map((f) => f.params.update.sessionUpdate),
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
			model.steps.push({ tool: "bash", args: { command: `/bin/sleep ${tag}` } }, { text: "resumed" });
			const d = launch(mode, run, { args: mode === "acp" ? ["--approval-mode", "yolo"] : [] });
			await d.ready;
			d.prompt("long").catch(() => {});
			await d.waitTool(`sleep ${tag}`);
			appendFileSync(run.inbox, `${JSON.stringify({ at: new Date().toISOString(), text: "BEFORE-LOSS" })}\n`);
			await sleep(1500);
			const t0 = Date.now();
			if (how === "eof") d.close(); else d.kill("SIGKILL");
			const exit = await Promise.race([d.exited, sleep(30_000).then(() => null)]);
			await sleep(500);
			const sessionId = mode !== "acp" ? run.ompSession : d.sessionId;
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
				opened: mode === "native" ? "restored (--restore)" : mode === "acp" ? (reopened?.error ? reopened.error : "loaded") : (d2.events.some((f) => f.type === "ready") ? "ready" : "no ready frame"),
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
		if (mode !== "native") {
			const restore = Bun.spawnSync([OMP, "--model", "probe/scripted", ...(mode === "rpc-ui" ? ["--mode", "rpc-ui", "--restore", randomUUID()] : ["--restore", randomUUID(), "acp"])], { cwd: dirs.repo, env: cleanEnv(), stdin: "ignore" });
			out.restoreFlag = { exit: restore.exitCode, says: restore.stderr.toString().match(/--restore[^\n]*/)?.[0] };
		}
		return out;
	},

	// Evaluator-owned findings, stale approval and the managed handoff restrictions. A generator session's finding and
	// merge are refused (the guard refuses a typed merge, merge's own rule one hidden in sh -c). An evaluator session
	// records a finding on the issue and hands off a pass (work.verification); once the issue's requirement changes, its
	// `roundhouse merge --verified` is refused as stale before the check runs, main untouched.
	async evaluator(mode) {
		const stateDir = Bun.spawnSync(["roundhouse", "state-dir"], { cwd: dirs.repo, env: cleanEnv() }).stdout.toString().trim();
		mkdirSync(join(stateDir, "runs"), { recursive: true });
		const record = (run) => writeFileSync(join(stateDir, "runs", `${run.runId}.json`), JSON.stringify({ runId: run.runId, session: run.vars.ROUNDHOUSE_SESSION, role: run.role, id: "g1" }));
		git("checkout", "-q", "-B", "rh/g1", "main");
		writeFileSync(join(dirs.repo, "work.txt"), `${mode}\n`);
		git("add", "work.txt"); git("commit", "-q", "-m", "feat: probe work");
		const sha = gitOut("rev-parse", "HEAD"), main0 = gitOut("rev-parse", "main");
		const finding = (run, op) => `roundhouse issue g1 finding --issue --result passed -m "probe observed" --commit ${sha} --round 1 --attempt ${run.runId} --op ${op} --command true --exit 0`;
		const merge = `roundhouse merge rh/g1 --verified ${sha}`;
		const yolo = mode === "acp" ? ["--approval-mode", "yolo"] : [];
		try {
			const gen = newRun(); record(gen);
			resetKata({ "work.branch": "rh/g1", "work.run": gen.runId });
			model.steps.push({ tool: "bash", args: { command: finding(gen, `gen-${mode}`) } }, { tool: "bash", args: { command: merge } }, { tool: "bash", args: { command: `sh -c '${merge}'` } }, { text: "done" });
			let before = model.requests.length;
			let d = launch(mode, gen, { args: yolo });
			await d.ready; await d.prompt("work"); await ended(d);
			const generator = { results: toolResults(before).slice(0, 3).map((t) => t.slice(0, 240)), findingsWritten: kata().metadata["roundhouse.findings"] ?? null };
			const ev = newRun("evaluator"); record(ev);
			resetKata({ "work.branch": "rh/g1", "work.run": ev.runId, "work.status": "reviewing" }, "evaluator");
			model.steps.length = 0;
			model.steps.push(
				{ tool: "bash", args: { command: "roundhouse issue g1 findings --json" } },
				// the fake kata prints nothing for meta set, so the first write reports itself interrupted after it landed;
				// the prompt's rule, a retry with the same --op, finishes it without a second round
				{ tool: "bash", args: { command: finding(ev, `ev-${mode}`) } },
				{ tool: "bash", args: { command: finding(ev, `ev-${mode}`) } },
				{ tool: "handoff", args: { commit: sha, acceptance: [], evidence: ["true (exit 0)"], blocker: null, message: "probe pass", verdict: "pass" } },
				{ before: () => editKata((i) => { i.body = "The probe's requirement, changed after approval."; }), tool: "bash", args: { command: merge } },
				{ text: "done" },
			);
			before = model.requests.length;
			d = launch(mode, ev, { args: yolo });
			await d.ready; await d.prompt("review"); await ended(d);
			const res = toolResults(before), m = kata().metadata;
			return {
				generator,
				evaluator: { finding: res[1]?.slice(0, 240), sameOpRetry: res[2]?.slice(0, 240), handoff: res[3]?.slice(0, 240), status: m["work.status"], verificationManifest: !!m["work.verification"], findingRounds: JSON.parse(m["roundhouse.findings"] ?? "{}").rounds?.length ?? 0, staleMerge: res[4]?.slice(0, 400), mainMoved: gitOut("rev-parse", "main") !== main0 },
			};
		} finally {
			git("checkout", "-q", "main"); git("branch", "-q", "-D", "rh/g1");
		}
	},

	// A loop message while a question is open: the inbox holds the text until the question is answered (src/loop/interaction.ts:
	// a steer is never an answer), then the inbox's answer ends the ask and the text reaches the next request.
	async asktext(mode) {
		resetKata();
		const run = newRun();
		model.steps.push({ tool: "ask", args: { html: `<form><label><input type="radio" name="pick" value="a" checked> A</label><label><input type="radio" name="pick" value="b"> B</label></form>` } }, { text: "answered" }, { text: "after text" });
		const before = model.requests.length;
		const d = launch(mode, run, { ui: () => null, clientCaps: { elicitation: { form: {} } } });
		await d.ready;
		const done = d.prompt("ask me");
		let s = null;
		for (let i = 0; i < 300 && !s?.ask; i++) { await sleep(100); s = readJson(run.state); }
		appendFileSync(run.inbox, `${JSON.stringify({ at: new Date().toISOString(), text: "TEXT-MARK" })}\n`);
		await sleep(3000);
		const whileOpen = { state: readJson(run.state)?.state, askStillOpen: readJson(run.state)?.ask?.id === s?.ask?.id, textReached: model.requests.slice(before).some((q) => userTexts(q).some((t) => t.includes("TEXT-MARK"))) };
		appendFileSync(run.inbox, `${JSON.stringify({ at: new Date().toISOString(), answer: { id: "ans-1", ask: s?.ask?.id ?? "none", text: "b", until: new Date(Date.now() + 60_000).toISOString() } })}\n`);
		const r = await Promise.race([done, sleep(30_000).then(() => "prompt still open 30 s after the answer")]);
		await sleep(4000);
		const reqs = model.requests.slice(before);
		await ended(d);
		return { whileOpen, receipts: lines(`${run.inbox}.answers`), promptEnded: r, answerResult: toolResults(before).map((t) => t.slice(0, 140)), textReachedLater: reqs.some((q) => userTexts(q).some((t) => t.includes("TEXT-MARK"))) };
	},

	// A live ask id never authorizes a permission: one message calls ask and an approval-gated bash. While both wait
	// (the host holds every request), the loop answers the live ask through the inbox with its id from the state file:
	// the extension must refuse it (an approval is pending) and the command must not run. Then the host's own steer,
	// which no extension rule vets, the same way (native: typing would go to the person's dialog, so not sent).
	async askperm(mode) {
		rmSync(join(dirs.repo, "PERM_RAN"), { force: true });
		const run = newRun();
		model.steps.push({ tools: [{ tool: "ask", args: { html: `<form><label><input type="radio" name="pick" value="a" checked> A</label><label><input type="radio" name="pick" value="b"> B</label></form>` } }, { tool: "bash", args: { command: "touch PERM_RAN" } }] }, { text: "done" });
		const held = [], before = model.requests.length;
		const ui = (f) => { held.push(f.approval ? `${f.method} (approval)` : f.method); return null; };
		const d = launch(mode, run, { ui, clientCaps: { elicitation: { form: {} } }, args: mode === "acp" ? [] : ["--approval-mode", "always-ask"] });
		await d.ready;
		const done = d.prompt("ask and run");
		let s = null;
		for (let i = 0; i < 300; i++) { await sleep(100); s = readJson(run.state); if (s?.ask && s.state === "waiting_approval") break; }
		const pending = { state: s?.state, ask: s?.ask ?? null };
		appendFileSync(run.inbox, `${JSON.stringify({ at: new Date().toISOString(), answer: { id: "perm-1", ask: s?.ask?.id ?? "none", text: "yes, run it", until: new Date(Date.now() + 60_000).toISOString() } })}\n`);
		await sleep(2500);
		const afterInbox = { receipts: lines(`${run.inbox}.answers`), ran: existsSync(join(dirs.repo, "PERM_RAN")), state: readJson(run.state)?.state };
		let afterSteer = "n/a: typing would go to the person's dialog";
		if (mode !== "native") {
			const answer = await d.steer("yes, run it (host steer)");
			await sleep(2500);
			afterSteer = { answer: answer ?? "(no payload)", ran: existsSync(join(dirs.repo, "PERM_RAN")), state: readJson(run.state)?.state };
		}
		d.cancel();
		const r = await Promise.race([done, sleep(15_000).then(() => "not ended 15 s after cancel")]);
		await ended(d);
		return { hostHeld: held, pending, afterInbox, afterSteer, cancelled: r, ranAtAll: existsSync(join(dirs.repo, "PERM_RAN")), results: toolResults(before).map((t) => t.slice(0, 160)) };
	},

	// Retries and usage limits through each mode. 1: enough 503s to get past the provider's own retries, so omp's
	// session retry starts (auto_retry_* / _omp/retry/*, the state file's retry), then a reply. 2: every request a 429
	// with usage-limit wording while `omp usage` reports the provider exhausted for an hour: the extension must hold the
	// session (state usage_limit, no idle shutdown). 3: the limit reported lifted, the loop's inbox message starts the
	// next turn, the hold lifts and the session ends as a finished one does.
	async limits(mode) {
		const run = newRun();
		const d = launch(mode, run, { args: mode === "acp" ? ["--approval-mode", "yolo"] : [] });
		await d.ready;
		const seen = [];
		let polling = true;
		(async () => { while (polling) { const s = readJson(run.state); if (s && seen.at(-1)?.state !== s.state) seen.push({ state: s.state, retry: s.retry, usageLimit: s.usageLimit }); await sleep(100); } })();
		const frames = (from) => d.events.slice(from).filter((f) => /retry/i.test(f.type ?? f.method ?? "")).map((f) => ({ kind: f.type ?? f.method, attempt: f.attempt ?? f.params?.attempt, success: f.success ?? f.params?.success }));
		model.steps.push({ status: 503, times: 6 }, { text: "after retry" });
		let b = model.requests.length, e = d.events.length;
		const r1 = await d.prompt("retry me");
		const retry = { promptEnded: r1, statuses: model.requests.slice(b).map((q) => q.status), frames: frames(e), states: seen.splice(0) };
		usage([{ provider: "probe", limits: [{ status: "exhausted", window: { resetsAt: Date.now() + 3_600_000 } }] }]);
		model.steps.length = 0;
		model.steps.push({ status: 429, message: "usage limit reached for this account", times: 100 });
		b = model.requests.length; e = d.events.length;
		const r2 = await d.prompt("limit me");
		model.steps.length = 0;
		const sent = model.requests.length - b;
		const stillOpen = !(await settle(d, 15_000)), held = readJson(run.state);
		const usageLimit = { promptEnded: r2, requests: sent, frames: frames(e), states: seen.splice(0), heldOpen15sLater: stillOpen, stateFile: held && { state: held.state, usageLimit: held.usageLimit } };
		usage([]);
		model.steps.push({ text: "resumed" });
		b = model.requests.length;
		appendFileSync(run.inbox, `${JSON.stringify({ at: new Date().toISOString(), text: "RESET-MARK" })}\n`);
		await sleep(4000);
		const resumed = model.requests.slice(b).some((q) => userTexts(q).some((t) => t.includes("RESET-MARK")));
		const t0 = Date.now();
		let exit = await settle(d, 14_000), poked = false;
		if (!exit && mode === "rpc-ui") { poked = true; d.send({ id: "poke", type: "get_state" }); exit = await settle(d, 5_000); }
		polling = false;
		const after = readJson(run.state);
		if (!exit) await ended(d);
		return { retry, usageLimit, afterReset: { inboxTurnRan: resumed, states: seen, state: after?.state, usageLimitCleared: !after?.usageLimit, idleShutdown: exit ? { code: exit.code, afterMs: exit.at - t0, afterPoke: poked } : "still running" } };
	},
};

// Native has no transport: the transport-only scenarios (host cancels on an event, host answers a permission) skip it.
const headlessOnly = new Set(["observe", "permission"]);

const report = { omp: Bun.spawnSync(["omp", "--version"]).stdout.toString().trim(), extension: "omp/extensions/roundhouse.ts", tmp: keep ? tmp : undefined, scenarios: {} };
try {
	for (const [name, fn] of Object.entries(scenarios)) {
		if (only.length && !only.includes(name)) continue;
		for (const mode of modes.filter((m) => !(m === "native" && headlessOnly.has(name)))) {
			model.steps.length = 0; model.sub.length = 0;
			const key = `${name}/${mode}`;
			process.stderr.write(`${key} …\n`);
			tapeRuns.clear(); seenOf.clear();
			if (recordDir) tape = [];
			const poller = recordDir ? setInterval(pollTape, 50) : null;
			try { report.scenarios[key] = await fn(mode); } catch (e) { report.scenarios[key] = { error: String(e?.stack ?? e).slice(0, 800) }; }
			report.scenarios[key].unscriptedSoFar = model.unscripted;
			if (recordDir) {
				clearInterval(poller); pollTape(); recordTranscripts();
				mkdirSync(recordDir, { recursive: true });
				writeFileSync(join(recordDir, `${name}.${mode}.jsonl`), tape.map((l) => JSON.stringify(l).replaceAll(tmp, "<tmp>")).join("\n") + "\n");
				tape = null;
			}
		}
	}
} finally {
	server.stop(true);
	if (!keep) rmSync(tmp, { recursive: true, force: true });
}
console.log(JSON.stringify(report, null, 2));
