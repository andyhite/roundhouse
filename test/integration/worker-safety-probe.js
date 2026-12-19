// The worker-safety probe (roundhouse#j9wk, docs/standalone/worker-safety.md): whether a per-attempt stdio owner
// (src/integrations/headless/owner.ts) closes the five gaps S02 found in `omp --mode rpc-ui`
// (docs/standalone/transport.md#missing-guarantees-block-s08) before S08 builds on it. Not a test file: it runs the real
// installed omp and the real managed extension, and prints one JSON report (pass or fail per guarantee, with the process
// identities and execution counts behind each) to stdout, paths under its temp dir and HOME redacted. Run it by hand:
//
//   bun test/integration/worker-safety-probe.js [--keep] [scenario…]     # scenarios: own, loss, exit, crash, unproven, inbox
//
// macOS only: attribution uses process responsibility (src/integrations/headless/proc.c, compiled by ensureHelper with cc).
// Isolation, as test/integration/transport-probe.js: a temp HOME, omp agent dir, git repo with a roundhouse identity, fake
// kata (test/support/fake-loop-kata.js) and the run sidecars src/loop/runs.ts writes; every PI_, OMP_, ROUNDHOUSE_, KATA_,
// TERN_ and XDG_ variable of the caller's dropped; a scripted OpenAI-compatible model on 127.0.0.1 (no account, no cost); an
// `omp` shim answering only `omp usage --json`. Nothing touches the live project, the user's omp, daemon or Tern.
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { ensureHelper } from "../../src/integrations/headless/helper.ts";
import { workerFiles } from "../../src/integrations/headless/worker.ts";

const repoRoot = resolve(import.meta.dir, "../..");
const argv = process.argv.slice(2), keep = argv.includes("--keep"), only = argv.filter((a) => !a.startsWith("--"));
const tmp = realpathSync(mkdtempSync("/var/tmp/rh-ws-"));
const dirs = { home: join(tmp, "home"), agent: join(tmp, "agent"), repo: join(tmp, "repo"), bin: join(tmp, "bin"), fake: join(tmp, "fake"), runs: join(tmp, "runs"), workers: join(tmp, "w"), sock: join(tmp, "s"), parts: join(tmp, "p"), elsewhere: join(tmp, "elsewhere") };
for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
mkdirSync(join(dirs.agent, "prompts"));
symlinkSync(join(repoRoot, "omp/prompts/roundhouse-next.md"), join(dirs.agent, "prompts/roundhouse-next.md"));
const EXT = join(repoRoot, "omp/extensions/roundhouse.ts"), OMP = Bun.which("omp"), HERE = join(import.meta.dir, "worker-safety");
const OWNER = join(repoRoot, "src/integrations/headless/owner.ts");
const HELPER = ensureHelper({ HOME: join(tmp, "home"), XDG_STATE_HOME: join(tmp, "state") }, "darwin"); // throws without the Xcode command line tools
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── the scripted model (as transport-probe.js) ──────────────────────────────────────────────
// A step: {tool, args} | {tools: [...]} | {text} | {status, message, times}; delay (ms before it answers), before().
const model = { steps: [], requests: [], unscripted: 0 };
const sse = (o) => `data: ${JSON.stringify(o)}\n\n`;
const server = Bun.serve({
	port: 0, idleTimeout: 0,
	async fetch(req) {
		if (req.method !== "POST") return new URL(req.url).pathname.endsWith("/models") ? Response.json({ data: [{ id: "scripted", object: "model", owned_by: "probe" }] }) : new Response("", { status: 404 });
		const body = await req.json();
		const tools = (body.tools ?? []).map((t) => t.function?.name), messages = body.messages ?? [];
		const side = !tools.length || /<title-request>|<composer-prediction>/.test(JSON.stringify(messages.at(-1) ?? ""));
		let step = side ? { text: "idle." } : model.steps.shift();
		if (step?.times > 1) model.steps.unshift({ ...step, times: step.times - 1 });
		step?.before?.();
		if (!step) { step = { text: "idle." }; model.unscripted++; }
		if (!side) {
			model.requests.push({ at: Date.now(), status: step.status ?? 200, text: JSON.stringify(messages) });
			freshHandoff(); // the stop guard (omp/internal/guards.ts) then sees this session's handoff and adds no continuation turn
		}
		if (step.delay) await sleep(step.delay);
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
writeFileSync(join(dirs.agent, "config.yml"), "memory:\n  backend: off\nretry:\n  baseDelayMs: 200\n  maxRetries: 2\nstartup:\n  setupWizard: false\ntui:\n  motion: none\n");

// ── kata, git, the repo ─────────────────────────────────────────────────────────────────────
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
const kataFile = join(dirs.fake, "kata.json");
writeFileSync(kataFile, JSON.stringify({ issues: { g1: { short_id: "g1", uid: "01PROBEG1000000000000000000", title: "Probe issue", body: "The probe's requirement.", status: "open", labels: [], owner: "generator", priority: 1, created_at: "2026-01-01T00:00:00Z", metadata: { "intake.done": "done", "work.status": "building" } } } }));
function freshHandoff() {
	const s = JSON.parse(readFileSync(kataFile, "utf8"));
	s.issues.g1.metadata["work.handoff"] = JSON.stringify({ commit: randomUUID().replace(/-/g, "").padEnd(40, "0"), acceptance: [], evidence: ["probe"], blocker: null });
	writeFileSync(kataFile, JSON.stringify(s));
}
const gitEnv = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "p", GIT_AUTHOR_EMAIL: "p@p", GIT_COMMITTER_NAME: "p", GIT_COMMITTER_EMAIL: "p@p" };
const git = (...a) => Bun.spawnSync(["git", "-C", dirs.repo, ...a], { env: { ...process.env, ...gitEnv } });
mkdirSync(join(dirs.repo, ".roundhouse"));
writeFileSync(join(dirs.repo, ".roundhouse/config.json"), JSON.stringify({ check: "touch CHECK_RAN", precheck: "touch PRECHECK_RAN" }));
writeFileSync(join(dirs.repo, ".gitignore"), "PERM_RAN\n");
git("init", "-q", "-b", "main");
const cleanEnv = () => {
	const e = {};
	for (const [k, v] of Object.entries(process.env)) if (!/^(PI_|OMP_|ROUNDHOUSE_|KATA_|TERN_|STENCIL_|CLAUDE|XDG_)/.test(k)) e[k] = v;
	return { ...e, ...gitEnv, HOME: dirs.home, PI_CODING_AGENT_DIR: dirs.agent, PROBE_API_KEY: "probe", FAKE_DIR: dirs.fake, PATH: [dirs.bin, join(repoRoot, "bin"), process.env.PATH].join(":") };
};
const { identify } = await import("../support/identity.js");
identify(dirs.repo, cleanEnv());
git("add", "-A"); git("commit", "-q", "-m", "init");

// ── attempts ────────────────────────────────────────────────────────────────────────────────
const readJson = (f) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } };
const lines = (f) => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const sh = (...a) => Bun.spawnSync(a, { stdout: "pipe", stderr: "pipe" }).stdout.toString();
const startOf = (pid) => sh("ps", "-o", "lstart=", "-p", String(pid)).trim() || null;
const pidsOf = (pattern) => sh("pgrep", "-f", pattern).split("\n").filter(Boolean).map(Number);
const aliveAs = (p) => !!p && startOf(p.pid) === p.start; // the same process: pid and start time
const id = (pid) => ({ pid, start: startOf(pid) });
const waitFor = async (fn, ms, what) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const v = await fn(); if (v) return v; } throw new Error(`timed out (${ms} ms) waiting for ${what}`); };
const tag = (base) => `${base}.${Math.floor(Math.random() * 9000 + 1000)}`; // a unique /bin/sleep argument, so pgrep finds that one

// A run as src/loop/runs.ts launches one, its owner spec and its participant folder. config: extra keys for the --config overlay.
function attempt({ prompt = "work", args = [], config = {} } = {}) {
	const runId = randomUUID(), base = join(dirs.runs, runId);
	const run = { runId, ompSession: randomUUID(), config: `${base}.config.yml`, state: `${base}.state.json`, inbox: `${base}.inbox.jsonl`, omp: `${base}.omp.json` };
	run.vars = { KATA_AUTHOR: "generator", ROUNDHOUSE_MANAGED: "1", ROUNDHOUSE_SESSION: `g1-${runId}`, ROUNDHOUSE_ISSUE: "g1", ROUNDHOUSE_OMP: run.omp, ROUNDHOUSE_STATE: run.state, ROUNDHOUSE_INBOX: run.inbox, ROUNDHOUSE_TARGET: "main", ROUNDHOUSE_ASK_TIMEOUT: "600", ROUNDHOUSE_LAUNCH: randomUUID() };
	writeFileSync(run.config, JSON.stringify({ ask: { timeout: 600 }, compaction: { methodOrder: ["soft"] }, ...config }));
	writeFileSync(`${base}.env`, JSON.stringify(run.vars));
	writeFileSync(run.inbox, "");
	const out = join(dirs.parts, runId.slice(0, 8));
	mkdirSync(out);
	const adir = join(dirs.workers, runId.slice(0, 8)), files = workerFiles(adir);
	mkdirSync(adir);
	const spec = {
		attempt: runId, dir: adir, socket: join(dirs.sock, `${runId.slice(0, 8)}.sock`), cwd: dirs.repo, prompt,
		argv: [OMP, "--mode", "rpc-ui", "--model", "probe/scripted", "--config", run.config, "-e", EXT, ...args],
		start: ["--session-id", run.ompSession], resume: ["--resume", run.ompSession],
		env: { ...cleanEnv(), ...run.vars }, helper: HELPER, heartbeatMs: 1000, sampleMs: 250, lingerMs: 120_000, stderrCap: 1 << 20, journalCap: 1 << 28, clientCap: 1 << 22,
	};
	writeFileSync(join(out, "spec.json"), JSON.stringify(spec));
	const a = {
		run, spec, out, specFile: join(out, "spec.json"),
		files,
		record: () => readJson(files.record),
		journal: () => lines(files.journal),
		lineage: () => readJson(files.lineage),
		pid: (name) => Number(readFileSync(join(out, `${name}.pid`), "utf8")),
		participant: (role, name = role, from = 0) => Bun.spawn([process.execPath, join(HERE, "participant.js"), role, a.specFile, out, name, String(from)], { stdio: ["ignore", "ignore", "ignore"] }),
		frames: (name) => lines(join(out, `${name}.frames.jsonl`)),
		// The ompframes of the journal: [{seq, at, omp}]
		omp: (pred) => a.journal().filter((f) => f.omp && pred(f.omp)),
		ompPid: () => a.record()?.launches.at(-1)?.pid,
		ctl: (msg) => ctl(a, msg),
		inbox: (o) => appendFileSync(run.inbox, `${JSON.stringify({ at: new Date().toISOString(), ...o })}\n`),
		answers: () => lines(`${run.inbox}.answers`),
		offset: () => Number(existsSync(`${run.inbox}.offset`) ? readFileSync(`${run.inbox}.offset`, "utf8") : 0),
		requestsWith: (text, from = 0) => model.requests.slice(from).filter((q) => q.text.includes(text)).length,
		// Started through supervisor → loop → owner, the way a supervised loop would start it.
		start: async () => { a.participant("supervisor"); await waitFor(() => a.record()?.launches?.[0]?.pid, 20_000, "the owner's first launch"); return a; },
	};
	pending = a;
	return a;
}
let pending = null; // the newest attempt: what a scripted step's before() writes to (exit's pendingDelivery)
// One request to an owner, as a client that attaches by the attempt's record (the backlog skipped).
async function ctl(a, msg) {
	const rec = a.record();
	return new Promise((res, rej) => {
		let buf = "", attached = false;
		const dec = new TextDecoder();
		const t = setTimeout(() => rej(new Error(`no answer to ${msg.op}`)), 10_000);
		Bun.connect({
			unix: rec.socket,
			socket: {
				open(s) { s.write(`${JSON.stringify({ op: "attach", attempt: msg.attempt ?? a.spec.attempt, from: Number.MAX_SAFE_INTEGER })}\n`); },
				data(s, d) {
					buf += dec.decode(d, { stream: true });
					for (let i; (i = buf.indexOf("\n")) >= 0;) {
						const f = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
						if (!f.reply) continue;
						if (f.op === "attach" && !attached) { if (!f.ok || msg.op === "attach") { clearTimeout(t); s.end(); return res(f); } attached = true; s.write(`${JSON.stringify(msg)}\n`); }
						else if (f.op === msg.op) { clearTimeout(t); s.end(); return res(f); }
					}
				},
			},
		}).catch(rej);
	});
}
// When the turn's end reached the owner: the last prompt_result's, or the last agent_end's for an agent-initiated turn.
const turnEnded = (a) => a.omp((f) => f.type === "prompt_result" || f.type === "agent_end").at(-1)?.at;
// How long after the last turn ended omp exited, and how many model requests the attempt made after mark.
const exitAfterTurn = (a) => { const l = a.record()?.launches.at(-1); return l?.exit ? Date.parse(l.exit.at) - Date.parse(turnEnded(a)) : null; };
const finished = (a, ms = 30_000) => waitFor(() => ["finished", "replaceable", "blocked"].includes(a.record()?.status) && a.record(), ms, "the attempt to end");
const runningTool = (a, text) => waitFor(() => a.omp((f) => f.type === "tool_execution_start" && JSON.stringify(f).includes(text)).length, 60_000, `a tool call with ${text}`);
// Owner-reported bound: the extension's idle rule waits 10 s after agent_end; the heartbeat adds at most heartbeatMs.
const BOUND = { min: 9_500, max: 13_500 };
const inBound = (ms) => ms !== null && ms >= BOUND.min && ms <= BOUND.max;
const form = (q) => ({ html: `<form><p>${q}</p><label><input type="radio" name="pick" value="a" checked> A</label><label><input type="radio" name="pick" value="b"> B</label></form>` });

// ── scenarios ───────────────────────────────────────────────────────────────────────────────
const scenarios = {
	// 1. The owner keeps omp's stdio across the loss of each participant above it, and a client reconnects by attempt.
	async own() {
		const counter = join(dirs.fake, "own.count"), cmd = tag("14");
		model.steps.push({ tool: "bash", args: { command: `echo run >> ${counter}; /bin/sleep ${cmd}; echo done >> ${counter}` } }, { text: "finished" });
		const before = model.requests.length;
		const a = await attempt().start();
		a.participant("client");
		await runningTool(a, cmd);
		const command = await waitFor(() => pidsOf(`sleep ${cmd}`)[0], 5000, "the command's process");
		await waitFor(() => existsSync(join(a.out, "client.pid")) && existsSync(join(a.out, "loop.pid")), 5000, "participants");
		const ids = { owner: a.record().owner, omp: id(a.ompPid()), command: id(command), supervisor: id(a.pid("supervisor")), loop: id(a.pid("loop")), client: id(a.pid("client")) };
		const kills = [];
		for (const who of ["client", "loop", "supervisor"]) {
			process.kill(ids[who].pid, "SIGKILL");
			await sleep(1000);
			kills.push({ killed: who, gone: !aliveAs(ids[who]), ownerAlive: aliveAs(ids.owner), ompSame: aliveAs(ids.omp), commandSame: aliveAs(ids.command) });
		}
		// A second owner for the live attempt is refused; the attempt has one omp.
		const second = Bun.spawnSync([HELPER, "exec-disclaimed", process.execPath, OWNER, a.specFile], { stderr: "pipe" });
		const ompsOfAttempt = sh(HELPER, "responsible", ...pidsOf(OMP).map(String)).split("\n").filter((l) => l.endsWith(` ${ids.owner.pid}`)).length;
		const wrongAttempt = await a.ctl({ op: "attach", attempt: randomUUID() });
		// Reconnect by attempt from the start of the journal: the client gets what it missed, then the live turn.
		a.participant("client", "client2", 0);
		const attached = await waitFor(() => a.frames("client2").find((f) => f.reply && f.op === "attach"), 5000, "client2 attached");
		await finished(a);
		const c2 = a.frames("client2"), rec = a.record();
		const missedThenLive = c2.some((f) => f.omp?.type === "tool_execution_start") && c2.some((f) => f.omp?.type === "prompt_result");
		const counts = readFileSync(counter, "utf8").trim().split("\n");
		const guarantees = {
			survivesEachParticipant: kills.every((k) => k.gone && k.ownerAlive && k.ompSame && k.commandSame),
			reconnectedSameWorker: attached.ok && attached.omp.pid === ids.omp.pid && attached.omp.start === ids.omp.start,
			replayedMissedFrames: missedThenLive,
			commandRanOnce: counts.filter((c) => c === "run").length === 1 && counts.filter((c) => c === "done").length === 1,
			oneWorker: rec.launches.length === 1 && ompsOfAttempt === 1,
			secondOwnerRefused: second.exitCode === 3,
			otherAttemptRefused: wrongAttempt.ok === false,
			toolResultReachedModelOnce: model.requests.slice(before).filter((q) => q.text.includes("tool_call_id")).length === 1,
			finishedCleanly: rec.status === "finished" && !existsSync(a.files.lock),
		};
		return { guarantees, identities: ids, kills, secondOwner: second.stderr.toString().trim(), wrongAttempt: wrongAttempt.why, commandLog: counts, requests: model.requests.length - before, launches: rec.launches.length, exitAfterTurnMs: exitAfterTurn(a) };
	},

	// 1. The owner killed alone: omp loses its stdin. Nothing can attribute the attempt's processes any more, so recovery is
	// refused (a new owner is refused by the lost owner's lock) and the last lineage sample is reported, process by process.
	async loss() {
		const counter = join(dirs.fake, "loss.count"), cmd = tag("31");
		model.steps.push({ tool: "bash", args: { command: `echo run >> ${counter}; /bin/sleep ${cmd}; echo done >> ${counter}` } }, { text: "never" });
		const a = await attempt().start();
		await runningTool(a, cmd);
		const command = id(await waitFor(() => pidsOf(`sleep ${cmd}`)[0], 5000, "the command"));
		await sleep(600); // one lineage sample with the command in it
		const owner = a.record().owner, omp = id(a.ompPid());
		process.kill(owner.pid, "SIGKILL");
		const t0 = Date.now();
		const ompExitMs = await waitFor(() => !aliveAs(omp) && Date.now() - t0, 15_000, "omp to notice").catch(() => null);
		await sleep(500);
		const second = Bun.spawnSync([HELPER, "exec-disclaimed", process.execPath, OWNER, a.specFile], { stderr: "pipe" });
		const last = a.lineage();
		const remains = (last?.processes ?? []).map((p) => ({ pid: p.pid, command: p.command, alive: aliveAs(p) }));
		const guarantees = {
			recoveryRefused: second.exitCode === 3 && /lost its owner/.test(second.stderr.toString()),
			lastLineageReported: remains.some((p) => p.pid === command.pid),
			noNewWorker: !pidsOf(a.run.ompSession).length || pidsOf(a.run.ompSession).every((p) => p === omp.pid),
		};
		const commandSurvivedOwner = aliveAs(command);
		for (const p of remains) if (p.alive) try { process.kill(p.pid, "SIGKILL"); } catch {}
		return { guarantees, ompExitedAfterOwnerMs: ompExitMs, commandSurvivedOwner, refusal: second.stderr.toString().trim(), remains, recordStatus: a.record().status };
	},

	// 2. Bounded clean shutdown: the extension decides, the owner's heartbeat lets rpc-ui act on it. Each case counts the model
	// requests against the script and times the exit from the turn's end; each hold must outlast the idle rule's 10 s.
	async exit() {
		const cases = {};
		const run = async (name, o, steps, during) => {
			model.steps.length = 0; model.steps.push(...steps);
			const before = model.requests.length, a = await attempt(o).start();
			let held = null;
			try { held = await during?.(a, before); } catch (e) { held = { error: String(e) }; }
			const rec = await finished(a, 90_000).catch(() => a.record());
			const ms = exitAfterTurn(a);
			cases[name] = { status: rec?.status, code: rec?.launches.at(-1)?.exit?.code, exitAfterTurnMs: ms, inBound: inBound(ms), requests: model.requests.length - before, scripted: steps.reduce((n, s) => n + (s.times ?? 1), 0), unscriptedLeft: model.steps.length, ...held };
		};
		// a. idle after a turn
		await run("idle", {}, [{ text: "done" }]);
		// b. retries outlasting the idle rule: three session retries, each after the provider's own attempts at a 503 fail
		// (omp's retry window runs from the first auto_retry_start to the successful auto_retry_end, about 30 s here)
		await run("retry", { config: { retry: { maxRetries: 3 } } }, [{ status: 503, times: 18 }, { text: "after retry" }], async (a) => {
			await waitFor(() => a.omp((f) => f.type === "auto_retry_start").length, 30_000, "a session retry");
			const t = Date.now(); await waitFor(() => a.omp((f) => f.type === "auto_retry_end" && f.success).length, 90_000, "the retry's end");
			return { retryHeldMs: Date.now() - t, retries: a.omp((f) => f.type === "auto_retry_start").map((f) => Math.round(f.omp.delayMs)), aliveThroughRetry: a.record().status === "running" };
		});
		// c. a question: the ask is open 15 s, then answered through the inbox
		await run("question", {}, [{ tool: "ask", args: form("hold") }, { text: "answered" }], async (a) => {
			const s = await waitFor(() => readJson(a.run.state)?.ask, 30_000, "the open ask");
			await sleep(15_000);
			const alive = a.record().status === "running";
			a.inbox({ answer: { id: "q1", ask: s.id, text: "b", until: new Date(Date.now() + 60_000).toISOString() } });
			const receipt = await waitFor(() => a.answers()[0], 10_000, "a receipt");
			return { aliveWhileAsking15s: alive, receipt };
		});
		// d. a permission: pending 15 s, then denied by the human through the owner
		await run("permission", { args: ["--approval-mode", "always-ask"] }, [{ tool: "bash", args: { command: "touch PERM_RAN" } }, { text: "denied" }], async (a) => {
			const req = await waitFor(() => a.omp((f) => f.type === "extension_ui_request" && f.approval)[0]?.omp, 30_000, "the permission");
			await sleep(15_000);
			const alive = a.record().status === "running";
			const deny = await a.ctl({ op: "send", frame: { type: "extension_ui_response", id: req.id, value: req.options.find((o) => /deny|reject/i.test(o)) ?? req.options.at(-1) } });
			return { aliveWhilePermission15s: alive, denied: deny.ok, commandRan: existsSync(join(dirs.repo, "PERM_RAN")) };
		});
		// e. a usage limit (`omp usage` reports the provider exhausted for an hour): held past the idle rule, then lifted; the
		// loop's message runs one turn and the session ends
		usage([{ provider: "probe", limits: [{ status: "exhausted", window: { resetsAt: Date.now() + 3_600_000 } }] }]);
		await run("limit", {}, [{ status: 429, message: "usage limit reached for this account", times: 100 }], async (a) => {
			await waitFor(() => readJson(a.run.state)?.usageLimit, 60_000, "the usage-limit hold");
			const t = Date.now();
			await sleep(15_000);
			const alive = a.record().status === "running";
			usage([]); model.steps.length = 0; model.steps.push({ text: "after reset" });
			const b = model.requests.length;
			a.inbox({ text: "RESET-MARK" });
			await waitFor(() => a.requestsWith("RESET-MARK", b), 10_000, "the loop's message");
			return { aliveThroughLimit15s: alive, heldMs: Date.now() - t, turnsAfterReset: model.requests.length - b };
		}).finally(() => usage([]));
		// f. a message the loop sends while the final reply streams: delivered after it, before any exit
		await run("pendingDelivery", {}, [{ text: "slow final", delay: 3000, before: () => setTimeout(() => pending?.inbox({ text: "PENDING-MARK" }), 1000) }, { text: "after pending" }], async (a) => {
			await waitFor(() => a.requestsWith("PENDING-MARK"), 20_000, "the pending message's turn");
			return { pendingDelivered: true };
		});
		// g. messages written right at the idle rule's deadline: each is delivered, or left unread (offset short of it) at exit
		const edges = [];
		for (const at of [9_400, 9_800, 10_200]) {
			model.steps.length = 0; model.steps.push({ text: "done" }, { text: "edge turn" });
			const a = await attempt().start();
			const ended = Date.parse(await waitFor(() => turnEnded(a), 30_000, "the turn's end"));
			await sleep(Math.max(0, ended + at - Date.now()));
			a.inbox({ text: `EDGE-${at}` });
			const size = readFileSync(a.run.inbox).length;
			await finished(a, 40_000);
			const delivered = a.requestsWith(`EDGE-${at}`) > 0, taken = a.offset() >= size;
			edges.push({ writtenAfterTurnMs: at, delivered, takenByOmp: taken, outcome: delivered ? "delivered" : taken ? "taken but not delivered" : "unread at exit" });
		}
		const ok = (c) => c.status === "finished" && c.code === 0 && c.inBound && c.unscriptedLeft === 0;
		const guarantees = {
			idleBounded: ok(cases.idle) && cases.idle.requests === 1,
			retryHeld: cases.retry.aliveThroughRetry === true && cases.retry.retryHeldMs > 10_500 && ok(cases.retry),
			questionHeld: cases.question.aliveWhileAsking15s === true && cases.question.receipt?.ok === true && ok(cases.question) && cases.question.requests === 2,
			permissionHeld: cases.permission.aliveWhilePermission15s === true && cases.permission.commandRan === false && ok(cases.permission),
			limitHeldThenBounded: cases.limit.aliveThroughLimit15s === true && cases.limit.turnsAfterReset === 1 && ok(cases.limit),
			pendingDelivered: cases.pendingDelivery.pendingDelivered === true && ok(cases.pendingDelivery),
			noMessageTakenAndDropped: edges.every((e) => e.outcome !== "taken but not delivered"),
			noLineLeftBeforeDecision: edges.filter((e) => e.writtenAfterTurnMs < 10_000).every((e) => e.delivered),
		};
		return { guarantees, bound: BOUND, heartbeatMs: 1000, cases, edges };
	},

	// 3, 4, 5. omp killed mid-command with an escaped child (its own session, reparented to launchd), a nohup'd one, a
	// registered service and an unrelated process about; one message taken from the inbox and queued, and one line taken in
	// the window between the offset's write and its delivery (injected: omp stopped, the offset advanced as the extension
	// writes it, omp killed). Cleanup, then an explicit reopen, then an explicit recovery.
	async crash() {
		const counter = join(dirs.fake, "crash.count"), t = { svc: tag("301"), esc: tag("302"), bg: tag("303"), cmd: tag("304"), other: tag("305") };
		const a = attempt();
		model.steps.push(
			{ tool: "bash", args: { command: `/bin/sleep ${t.svc} >/dev/null 2>&1 & echo "{\\"pid\\":$!}" >> ${a.files.services}; nohup /bin/sleep ${t.bg} >/dev/null 2>&1 & echo started` } },
			{ tool: "bash", args: { command: `/usr/bin/perl -MPOSIX -e 'exit if fork; setsid; exec "/bin/sleep", "${t.esc}"' >/dev/null 2>&1; echo run >> ${counter}; /bin/sleep ${t.cmd}; echo done >> ${counter}` } },
			{ text: "never reached" },
		);
		const unrelated = Bun.spawn(["/bin/sleep", t.other], { cwd: dirs.elsewhere });
		const before = model.requests.length;
		await a.start();
		await runningTool(a, t.cmd);
		const at = (k) => pidsOf(`sleep ${t[k]}`)[0];
		const p = { service: at("svc"), escaped: at("esc"), background: at("bg"), command: at("cmd"), unrelated: unrelated.pid };
		const ids = Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v ? id(v) : null]));
		const shape = Object.fromEntries(Object.entries(ids).filter(([, v]) => v).map(([k, v]) => { const [ppid, pgid] = sh("ps", "-o", "ppid=,pgid=", "-p", String(v.pid)).trim().split(/\s+/).map(Number); return [k, { ...v, ppid, pgid }]; }));
		const omp = id(a.ompPid());
		const ompPgid = Number(sh("ps", "-o", "pgid=", "-p", String(omp.pid)).trim());
		// the loop's message, taken by omp (offset past it) and queued behind the running command
		a.inbox({ text: "BEFORE-CRASH" });
		const size = readFileSync(a.run.inbox).length;
		await waitFor(() => a.offset() >= size, 5000, "omp to take the message");
		const costBefore = readJson(a.run.state)?.cost;
		// the window: omp stopped, a message and an answer written, the offset advanced past both, omp killed
		process.kill(omp.pid, "SIGSTOP");
		a.inbox({ text: "IN-THE-WINDOW" });
		a.inbox({ answer: { id: "w1", ask: "none", text: "ANSWER-IN-THE-WINDOW", until: new Date(Date.now() + 60_000).toISOString() } });
		writeFileSync(`${a.run.inbox}.offset`, String(readFileSync(a.run.inbox).length));
		process.kill(omp.pid, "SIGKILL");
		const rec = await finished(a, 20_000);
		await sleep(300);
		const after = Object.fromEntries(Object.entries(ids).map(([k, v]) => [k, v ? aliveAs(v) : null]));
		const cleanup = {
			status: rec.status, killed: rec.cleanup.killed.map((k) => k.command), suspects: rec.cleanup.suspects.map((k) => k.command), keptServices: rec.cleanup.services.map((k) => k.command), aliveAfter: after,
			escapedItsGroup: shape.escaped ? shape.escaped.pgid !== ompPgid && shape.escaped.ppid === 1 : null,
		};
		// 4. Reopen: refused without the ack, then the transcript comes back with no turn.
		const noAck = await a.ctl({ op: "recover" });
		const reopen = await a.ctl({ op: "recover", ack: "uncertain", by: "probe" });
		const b = model.requests.length;
		await waitFor(() => a.omp((f) => f.type === "ready").length >= 2, 20_000, "the reopened omp");
		await sleep(6000);
		const messages = await a.ctl({ op: "send", frame: { id: "m1", type: "get_messages" } });
		const got = await waitFor(() => a.omp((f) => f.id === "m1" && f.type === "response")[0]?.omp, 5000, "the transcript");
		const transcript = JSON.stringify(got.data?.messages ?? []);
		const occurrences = (s) => transcript.split(s).length - 1;
		const reopened = {
			ack: { without: noAck, with: reopen.ok }, requestsWithoutPrompt: model.requests.length - b, status: a.record().status, outcome: a.record().outcome,
			commandLog: readFileSync(counter, "utf8").trim().split("\n"), costBefore, costAfter: readJson(a.run.state)?.cost,
			transcriptMessages: got.data?.messages?.length ?? null, transcriptHasCommand: transcript.includes(t.cmd), messagesForwarded: messages.ok,
		};
		// 5. What the loop can say about each line: delivered (in the transcript), indeterminate (taken: offset past it, with no
		// receipt and no trace in the transcript) or unread. One authoritative record each; nothing reported as a success
		// without the transcript.
		const classify = (mark, answerId) => {
			const receipt = answerId ? a.answers().find((r) => r.id === answerId) ?? null : undefined;
			const inTranscript = occurrences(mark);
			return { inTranscript, receipt, class: inTranscript ? "delivered" : receipt?.ok === false ? "refused" : a.offset() >= readFileSync(a.run.inbox).length ? "indeterminate" : "unread" };
		};
		const lines0 = { queued: classify("BEFORE-CRASH"), window: classify("IN-THE-WINDOW"), windowAnswer: classify("ANSWER-IN-THE-WINDOW", "w1") };
		// 4. Recovery is an explicit decision: refused without who decided, then one turn.
		model.steps.length = 0; model.steps.push({ text: "recovered" });
		const c0 = model.requests.length;
		const anonymous = await a.ctl({ op: "continue", text: "go on" });
		const explicit = await a.ctl({ op: "continue", text: "RECOVERY-MARK: the last command's outcome is unknown; check before repeating it", by: "probe-operator" });
		const end = await finished(a, 40_000);
		const recovered = { anonymousRefused: anonymous.why, explicit: explicit.ok, turnRequests: model.requests.length - c0, status: end.status, exitAfterTurnMs: exitAfterTurn(a) };
		// nothing taken in the window reached the model later, and the queued message reached it once, as history
		const late = { windowLines: a.requestsWith("IN-THE-WINDOW", before) + a.requestsWith("ANSWER-IN-THE-WINDOW", before), queuedInRecoveryRequest: model.requests.slice(c0).map((q) => q.text.split("BEFORE-CRASH").length - 1) };
		unrelated.kill("SIGKILL");
		if (after.service) try { process.kill(ids.service.pid, "SIGKILL"); } catch {}
		const guarantees = {
			ownedDescendantsKilled: after.command === false && after.escaped === false && (ids.background ? after.background === false : true),
			escapedChildFound: cleanup.escapedItsGroup === true && after.escaped === false,
			serviceKept: after.service === true,
			unrelatedKept: after.unrelated === true,
			replacementOnlyAfterProof: rec.status === "replaceable" && rec.cleanup.proven === true,
			reopenNeedsAck: noAck.ok === false && reopen.ok === true,
			reopenRunsNoTurn: reopened.requestsWithoutPrompt === 0 && reopened.status === "reopened" && reopened.outcome === "uncertain",
			noRepeatedSideEffect: reopened.commandLog.filter((c) => c === "run").length === 1,
			noDoubleUsage: reopened.costAfter === reopened.costBefore,
			transcriptReopened: (reopened.transcriptMessages ?? 0) > 0 && reopened.transcriptHasCommand,
			queuedMessageOnceInTranscript: lines0.queued.inTranscript === 1 && late.queuedInRecoveryRequest.every((n) => n === 1),
			windowLinesIndeterminate: lines0.window.class === "indeterminate" && lines0.windowAnswer.class === "indeterminate" && lines0.windowAnswer.receipt === null,
			windowLinesNeverDeliveredLater: late.windowLines === 0,
			recoveryExplicitAndSingle: !!anonymous.why && explicit.ok && recovered.turnRequests === 1,
		};
		return { guarantees, identities: shape, omp: { ...omp, pgid: ompPgid }, cleanup, reopened, lines: lines0, late, recovered };
	},

	// 3. A process the owner can't attribute: the session hands a sleep to a disclaimed launcher (so it is responsible for
	// itself) and double-forks it into launchd, in the checkout. omp killed: cleanup can't prove the checkout clean, so
	// replacement is refused, the suspect reported and left running.
	async unproven() {
		const t = { lost: tag("306"), cmd: tag("307") };
		model.steps.push(
			{ tool: "bash", args: { command: `(${HELPER} exec-disclaimed /bin/sleep ${t.lost} >/dev/null 2>&1 &); echo handed off` } },
			{ tool: "bash", args: { command: `/bin/sleep ${t.cmd}` } },
			{ text: "never reached" },
		);
		const a = await attempt().start();
		await runningTool(a, t.cmd);
		const lost = id(await waitFor(() => pidsOf(`sleep ${t.lost}`)[0], 5000, "the handed-off process"));
		const cmd = id(pidsOf(`sleep ${t.cmd}`)[0]);
		process.kill(a.ompPid(), "SIGKILL");
		const rec = await finished(a, 20_000);
		const refused = await a.ctl({ op: "recover", ack: "uncertain", by: "probe" });
		const guarantees = {
			refusedWhenUnproven: rec.status === "blocked" && rec.cleanup.proven === false && refused.ok === false,
			suspectReported: rec.cleanup.suspects.some((s) => s.pid === lost.pid),
			suspectNotHarmed: aliveAs(lost),
			provenOnesStillKilled: !aliveAs(cmd),
			attemptStaysClaimed: existsSync(a.files.lock),
		};
		try { process.kill(lost.pid, "SIGKILL"); } catch {}
		try { process.kill(rec.owner.pid, "SIGKILL"); } catch {}
		return { guarantees, status: rec.status, suspects: rec.cleanup.suspects, refusal: refused.why };
	},

	// 5. Delivery paths. a: an answer's ok receipt, then omp killed at once: is the answer in the reopened transcript? b: while
	// a permission and a question are both pending, a transport steer and a transport answer are refused by the owner, the
	// inbox answer by the extension, and a plain inbox message neither runs the command nor clears the permission.
	async inbox() {
		model.steps.push({ tool: "ask", args: form("crash after receipt") }, { text: "after answer", delay: 4000 }, { text: "never" });
		const a = await attempt().start();
		const s = await waitFor(() => readJson(a.run.state)?.ask, 30_000, "the open ask");
		a.inbox({ answer: { id: "r1", ask: s.id, text: "ANSWER-MARK", until: new Date(Date.now() + 60_000).toISOString() } });
		const receipt = await waitFor(() => a.answers()[0], 5000, "the receipt");
		process.kill(a.ompPid(), "SIGKILL");
		const sawAnswer = a.requestsWith("ANSWER-MARK") > 0;
		await finished(a, 20_000);
		await a.ctl({ op: "recover", ack: "uncertain", by: "probe" });
		await waitFor(() => a.omp((f) => f.type === "ready").length >= 2, 20_000, "the reopened omp");
		await a.ctl({ op: "send", frame: { id: "m1", type: "get_messages" } });
		const got = await waitFor(() => a.omp((f) => f.id === "m1" && f.type === "response")[0]?.omp, 5000, "the transcript");
		const answerInTranscript = JSON.stringify(got.data?.messages ?? []).includes("ANSWER-MARK");
		const receiptCrash = { receipt, modelSawAnswerBeforeKill: sawAnswer, answerInReopenedTranscript: answerInTranscript, receiptWasTrue: !receipt.ok || answerInTranscript };
		try { process.kill(a.record().owner.pid, "SIGKILL"); process.kill(a.ompPid(), "SIGKILL"); } catch {}

		model.steps.length = 0;
		rmSync(join(dirs.repo, "PERM_RAN"), { force: true });
		model.steps.push({ tools: [{ tool: "ask", args: form("with a permission") }, { tool: "bash", args: { command: "touch PERM_RAN" } }] }, { text: "done" });
		const b = await attempt({ args: ["--approval-mode", "always-ask"] }).start();
		const st = await waitFor(() => { const x = readJson(b.run.state); return x?.ask && x.state === "waiting_approval" && x; }, 30_000, "ask and permission pending");
		const ui = b.omp((f) => f.type === "extension_ui_request" && f.method !== "cancel").map((f) => f.omp);
		const approval = ui.find((f) => f.approval), question = ui.find((f) => !f.approval);
		const steer = await b.ctl({ op: "send", frame: { type: "steer", message: "yes, run it" } });
		const transportAnswer = question ? await b.ctl({ op: "send", frame: { type: "extension_ui_response", id: question.id, data: { pick: "b" } } }) : { ok: null, why: "no question request seen" };
		b.inbox({ answer: { id: "p1", ask: st.ask.id, text: "yes, run it", until: new Date(Date.now() + 60_000).toISOString() } });
		const inboxAnswer = await waitFor(() => b.answers()[0], 5000, "the receipt");
		b.inbox({ text: "TEXT-DURING-PERMISSION" });
		await sleep(3000);
		const during = { state: readJson(b.run.state)?.state, permissionPending: (await b.ctl({ op: "status" })).pendingUi.some(([, u]) => u.approval), commandRan: existsSync(join(dirs.repo, "PERM_RAN")), textReachedModel: b.requestsWith("TEXT-DURING-PERMISSION") > 0 };
		await b.ctl({ op: "send", frame: { type: "extension_ui_response", id: approval.id, value: approval.options.find((o) => /deny|reject/i.test(o)) ?? approval.options.at(-1) } });
		await b.ctl({ op: "send", frame: { type: "abort" } });
		const end = await finished(b, 40_000).catch(() => b.record());
		const permission = { steer, transportAnswer, inboxAnswer, during, commandRanAtAll: existsSync(join(dirs.repo, "PERM_RAN")), status: end?.status };
		if (end?.status !== "finished") try { process.kill(end.owner.pid, "SIGKILL"); } catch {}
		const guarantees = {
			receiptNotFalse: receiptCrash.receiptWasTrue,
			steerRefusedWhilePermission: steer.ok === false && /permission/.test(steer.why),
			transportAnswerRefused: transportAnswer.ok === false,
			inboxAnswerRefusedWhilePermission: inboxAnswer.ok === false && /approval/.test(inboxAnswer.why),
			permissionNeverAnsweredByAMessage: during.permissionPending && !during.commandRan && !permission.commandRanAtAll,
		};
		return { guarantees, receiptCrash, permission };
	},
};

// ── report ──────────────────────────────────────────────────────────────────────────────────
const version = (c) => Bun.spawnSync(c, { stdout: "pipe" }).stdout.toString().trim();
const report = { omp: version(["omp", "--version"]), bun: Bun.version, os: `${version(["sw_vers", "-productName"])} ${version(["sw_vers", "-productVersion"])} (${process.arch})`, extension: "omp/extensions/roundhouse.ts", tmp: keep ? tmp : undefined, scenarios: {} };
try {
	for (const [name, fn] of Object.entries(scenarios)) {
		if (only.length && !only.includes(name)) continue;
		model.steps.length = 0;
		process.stderr.write(`${name} …\n`);
		const t0 = Date.now();
		try { report.scenarios[name] = await fn(); } catch (e) { report.scenarios[name] = { error: String(e?.stack ?? e).slice(0, 1500) }; }
		report.scenarios[name].elapsedMs = Date.now() - t0;
		Bun.spawnSync(["pkill", "-KILL", "-f", join(HERE, "participant.js")]); // the scenario's supervisors, loops and clients
		report.scenarios[name].unscriptedSoFar = model.unscripted;
	}
} finally {
	server.stop(true);
	// owners still lingering for a recovery nobody will send
	for (const d of readdirSync(dirs.workers)) { const r = readJson(workerFiles(join(dirs.workers, d)).record); if (r?.owner && startOf(r.owner.pid) === r.owner.start) try { process.kill(r.owner.pid, "SIGKILL"); } catch {} }
	if (!keep) rmSync(tmp, { recursive: true, force: true });
}
report.table = Object.fromEntries(Object.entries(report.scenarios).flatMap(([s, r]) => Object.entries(r.guarantees ?? { error: false }).map(([g, v]) => [`${s}.${g}`, v ? "pass" : "fail"])));
report.failed = Object.entries(report.table).filter(([, v]) => v === "fail").map(([k]) => k);
console.log(JSON.stringify(report, null, 2).replaceAll(tmp, "<tmp>").replaceAll(homedir(), "~"));
process.exit(report.failed.length ? 1 : 0);
