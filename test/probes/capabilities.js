#!/usr/bin/env bun
// The Kata and OMP capability probe behind docs/agent-plans-capabilities.md (roundhouse P01). Run by hand, never by the
// check: `bun test/probes/capabilities.js [--out <file.json>] [--keep]`. It drives the real `kata`, `docbank` and `omp`
// on PATH, each against state of its own in one temp root (HOME, KATA_HOME, DOCBANK_HOME, PI_CODING_AGENT_DIR), with
// every KATA_/TERN_/ROUNDHOUSE_/PI_/OMP_ variable of the caller's dropped, and OMP talking to a scripted model on
// loopback: no user tracker, daemon, plugin, session or paid model is touched. Each observation is checked against the
// verdict the doc records; a drift (a newer kata or omp behaving differently) exits 1 naming the row, so the matrix is
// re-proved rather than trusted. --out writes the observations as JSON; --keep leaves the temp root for inspection.
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const outFile = args.includes("--out") ? args[args.indexOf("--out") + 1] : undefined;
const keep = args.includes("--keep");
const root = realpathSync(mkdtempSync(join(tmpdir(), "rh-capabilities-")));
const home = join(root, "home");
mkdirSync(home);

const baseEnv = {};
for (const [k, v] of Object.entries(process.env)) if (!/^(KATA_|TERN_|ROUNDHOUSE_|PI_|OMP_|DOCBANK_|STENCIL_)/.test(k)) baseEnv[k] = v;
Object.assign(baseEnv, {
	HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_STATE_HOME: join(home, ".state"), XDG_DATA_HOME: join(home, ".local/share"),
	KATA_HOME: join(root, "kata"), DOCBANK_HOME: join(root, "docbank"), KATA_AUTHOR: "probe",
	PI_CODING_AGENT_DIR: join(root, "omp-agent"), PI_NO_TITLE: "1",
});

const rows = [];
let drift = 0;
// One matrix row: what was observed, the verdict the doc records, and whether the observation still matches it.
function row(id, area, guarantee, verdict, observed, holds, fallback) {
	rows.push({ id, area, guarantee, verdict, observed, holds, fallback });
	if (!holds) drift++;
	console.error(`${holds ? "ok   " : "DRIFT"} ${id} ${guarantee}: ${JSON.stringify(observed)}`);
}

function run(cmd, argv, { cwd = root, env = {}, input } = {}) {
	const r = Bun.spawnSync([cmd, ...argv], { cwd, env: { ...baseEnv, ...env }, stdin: input === undefined ? "ignore" : Buffer.from(input), stdout: "pipe", stderr: "pipe" });
	const stdout = r.stdout.toString(), stderr = r.stderr.toString();
	let json, error;
	try { json = JSON.parse(stdout); } catch {}
	try { error = JSON.parse(stderr.trim().split("\n").pop()).error; } catch {}
	return { code: r.exitCode, json, error, stdout, stderr };
}
const kata = (argv, opts) => run("kata", [...argv, "--json"], opts);
const version = (cmd, argv) => run(cmd, argv).stdout.trim().split("\n")[0];

async function freePort() {
	const s = Bun.serve({ port: 0, fetch: () => new Response() });
	const p = s.port;
	s.stop(true);
	return p;
}

// ---------------------------------------------------------------- Kata
async function probeKata() {
	baseEnv.DOCBANK_API_PORT = String(await freePort());
	const a = join(root, "checkout-a"), b = join(root, "checkout-b");
	for (const d of [a, b]) {
		run("git", ["init", "-q", d]);
		const r = run("kata", ["init", "--project", "capability-probe", "--agent"], { cwd: d });
		if (r.code !== 0) throw new Error(`kata init in ${d}: ${r.stderr}`);
	}
	const daemon = run("kata", ["daemon", "status"], { cwd: a }).stdout;
	row("K0", "versions", "kata version", "recorded", { kata: version("kata", ["version"]), docbank: version("docbank", ["version"]), daemon: daemon.split("\n")[0] }, true, "—");

	const parent = kata(["create", "Probe issue", "--body", "deliverable"], { cwd: a }).json.issue;
	const create = ["create", "Probe task", "--body", "step", "--parent", parent.short_id, "--label", "task",
		"--meta", "roundhouse.kind=task", "--meta", "roundhouse.role=generator", "--idempotency-key", "probe-task-1"];
	const made = kata(create, { cwd: a });
	const child = made.json.issue;
	const back = kata(["show", child.short_id], { cwd: a }).json;
	const parentLink = (back.links ?? []).find((l) => l.type === "parent");
	const events = kata(["events", "--after", "0", "--limit", "1000"], { cwd: a }).json;
	const childEvents = (events?.events ?? []).filter((e) => e.issue_uid === child.uid);
	const payload = JSON.parse(made.json.event.payload);
	row("K1", "create", "parent, reserved label and metadata land in one create", "supported",
		{ events: childEvents.map((e) => e.type), label: back.issue.labels, meta: back.issue.metadata, parent: parentLink?.to.short_id, payloadKeys: Object.keys(payload).sort() },
		childEvents.length === 1 && back.issue.labels?.includes("task") && back.issue.metadata["roundhouse.kind"] === "task" && parentLink?.to.uid === parent.uid,
		"none needed; still verify parent, label and metadata on read-back");

	const replay = kata(create, { cwd: b });
	const changed = kata([...create.slice(0, -2), "--meta", "roundhouse.phase=1", "--idempotency-key", "probe-task-1"], { cwd: b });
	row("K2", "create", "a lost create acknowledgment replays to the same record from another checkout", "supported",
		{ replayUid: replay.json?.issue.uid === child.uid, replayEvent: replay.json?.event, changedFields: changed.code, changedCode: changed.error?.code, changedNames: changed.error?.data?.uid === child.uid },
		replay.json?.issue.uid === child.uid && replay.json?.event === null && changed.code === 5 && changed.error?.code === "idempotency_mismatch",
		"derive keys from project, Issue UID, role and operation id; the window is seven days, so reconcile by listing children after it");

	const parentAfter = kata(["show", parent.short_id], { cwd: a }).json.issue.revision;
	row("K3", "revisions", "a child's creation advances the parent's revision", "unsupported",
		{ before: parent.revision, after: parentAfter },
		parentAfter === parent.revision,
		"fence the child set by re-listing children, not by the parent's revision; keep a plan revision in Issue metadata advanced by CAS");

	const rev = kata(["show", parent.short_id], { cwd: a }).json.issue.revision;
	const first = kata(["meta", "set", parent.short_id, "work.plan", "{\"rev\":1}", "--if-match", String(rev)], { cwd: a });
	const stale = kata(["meta", "set", parent.short_id, "work.plan", "{\"rev\":1,\"b\":true}", "--if-match", String(rev)], { cwd: b });
	// the first write's acknowledgment "lost": its retry conflicts with the write itself, so only a read-back tells
	const retry = kata(["meta", "set", parent.short_id, "work.plan", "{\"rev\":1}", "--if-match", String(rev)], { cwd: a });
	const landed = kata(["meta", "get", parent.short_id, "work.plan"], { cwd: a });
	const childRev = child.revision;
	kata(["meta", "set", child.short_id, "roundhouse.phase", "1"], { cwd: a });
	const staleClose = kata(["close", child.short_id, "--done", "-m", "stale close attempt from the second checkout of the probe", "--test", "probe", "--if-match", String(childRev)], { cwd: b });
	const r1 = kata(["show", parent.short_id], { cwd: a }).json.issue.revision;
	kata(["comment", parent.short_id, "-m", "does a comment advance the revision?"], { cwd: a });
	kata(["label", "add", parent.short_id, "probe"], { cwd: a });
	const r2 = kata(["show", parent.short_id], { cwd: a }).json.issue.revision;
	row("K4", "revisions", "metadata and close writes take an expected revision across checkouts", "supported",
		{ first: first.code, stale: stale.code, staleCode: stale.error?.code, lostAckRetry: retry.error?.code, readBack: landed.json?.value ?? landed.json, staleClose: staleClose.code, staleCloseCode: staleClose.error?.code, commentAndLabelAdvance: r2 - r1 },
		first.code === 0 && stale.code === 6 && stale.error?.code === "revision_conflict" && retry.error?.code === "revision_conflict" && staleClose.code === 6 && r2 === r1,
		"treat exit 6 revision_conflict as read-back first (a lost acknowledgment looks the same), then reload and retry, never replay; comments and labels do not advance the revision, so they cannot invalidate a plan read");

	const noFence = Object.fromEntries(["edit", "label add", "label rm", "comment", "claim", "reopen", "docbank attachments add"].map((c) => [c, /--if-match/.test(run("kata", [...c.split(" "), "--help"]).stdout)]));
	row("K5", "revisions", "title/body/parent edits, labels, comments, claims and attachments take an expected revision", "unsupported",
		noFence, Object.values(noFence).every((v) => !v),
		"route every plan write through a metadata CAS on the plan record first; edits that cannot be conditioned run only after it and re-read their target");

	const casA = kata(["meta", "set", parent.short_id, "work.plan_writer", "attempt-A", "--if-absent"], { cwd: a });
	const casB = kata(["meta", "set", parent.short_id, "work.plan_writer", "attempt-B", "--if-absent"], { cwd: b });
	const takeover = kata(["meta", "set", parent.short_id, "work.plan_writer", "attempt-B", "--if-value", "attempt-A"], { cwd: b });
	const oldResumes = kata(["meta", "set", parent.short_id, "work.plan", "{\"rev\":2}", "--if-value", "attempt-A"], { cwd: a });
	const oldGuardKey = kata(["meta", "set", parent.short_id, "work.plan_writer", "attempt-A", "--if-value", "attempt-A"], { cwd: a });
	const oldComment = kata(["comment", parent.short_id, "-m", "an old worker's unconditional comment"], { cwd: a });
	row("K6", "fencing", "a writer token fences an old worker resuming mid-operation", "partial",
		{ firstWriter: casA.code, secondAbsent: casB.error?.code, takeover: takeover.code, oldTokenWrite: oldGuardKey.error?.code, oldOtherKeyGuard: oldResumes.code, oldComment: oldComment.code },
		casA.code === 0 && casB.error?.code === "metadata_guard_failed" && takeover.code === 0 && oldGuardKey.error?.code === "metadata_guard_failed" && oldComment.code === 0,
		"--if-value guards only the key it writes: keep the writer token and the plan revision in one metadata value and CAS it before each write; unconditional writes (comments, labels, edits) stay unfenced, so a stale worker can add noise but not advance the plan");

	const claimA = kata(["claim", child.short_id, "--if-unowned"], { cwd: a, env: { KATA_AUTHOR: "lead-a" } });
	const claimB = kata(["claim", child.short_id, "--if-unowned"], { cwd: b, env: { KATA_AUTHOR: "lead-b" } });
	const force = kata(["claim", child.short_id, "--force"], { cwd: b, env: { KATA_AUTHOR: "lead-b" } });
	const metaByOldOwner = kata(["meta", "set", child.short_id, "roundhouse.phase", "2"], { cwd: a, env: { KATA_AUTHOR: "lead-a" } });
	row("K7", "fencing", "Kata ownership refuses writes from a previous owner", "unsupported",
		{ claimA: claimA.code, claimB: claimB.error?.code, force: force.code, oldOwnerWrite: metaByOldOwner.code },
		claimA.code === 0 && claimB.error?.code === "already_claimed" && force.code === 0 && metaByOldOwner.code === 0,
		"owner is a label for display, not a fence: use the K6 token for writes and never --force a Task claim");

	const rmLabel = kata(["label", "rm", child.short_id, "task"], { cwd: b, env: { KATA_AUTHOR: "someone" } });
	const addLabel = kata(["label", "add", child.short_id, "acceptance"], { cwd: b, env: { KATA_AUTHOR: "someone" } });
	const rmMeta = kata(["meta", "unset", child.short_id, "roundhouse.kind"], { cwd: b, env: { KATA_AUTHOR: "someone" } });
	row("K8", "markers", "reserved kind markers are protected against ordinary label and metadata edits", "unsupported",
		{ labelRm: rmLabel.code, labelAddAcceptance: addLabel.code, metaUnset: rmMeta.code },
		rmLabel.code === 0 && addLabel.code === 0 && rmMeta.code === 0,
		"classify from label and metadata together, both from the creation event; a missing, extra or conflicting marker is visible and ineligible (P02), never re-guessed");

	const retired = kata(["create", "Retired task", "--body", "dropped step", "--parent", parent.short_id, "--label", "task", "--meta", "roundhouse.kind=task"], { cwd: a }).json.issue;
	const closeParent = kata(["close", parent.short_id, "--done", "-m", "closing a parent whose Task child is still open in the probe", "--test", "probe"], { cwd: a });
	const shortWontfix = kata(["close", retired.short_id, "--wontfix", "-m", "too short to retire"], { cwd: a });
	const supersededNoRef = kata(["close", retired.short_id, "--reason", "superseded", "-m", "retired: superseded by later plan step"], { cwd: a });
	const supersededBy = supersededNoRef.code === 0 ? supersededNoRef : kata(["close", retired.short_id, "--superseded-by", child.short_id, "-m", "retired: superseded by later plan step"], { cwd: a });
	const closeChild = kata(["close", child.short_id, "--done", "-m", "probe task finished with the probe's own test evidence", "--test", "probe"], { cwd: a });
	const closeParent2 = kata(["close", parent.short_id, "--done", "-m", "closing the parent after its only child closed in the probe", "--test", "probe"], { cwd: a });
	const reopenChild = kata(["reopen", child.short_id], { cwd: a });
	const parentAfterReopen = kata(["show", parent.short_id], { cwd: a }).json.issue.status;
	row("K9", "closure", "a parent closes only after its children; retirement needs a reason; a child reopens under a closed parent", "supported (reopen leaves the parent closed)",
		{ parentWithOpenChild: closeParent.error?.code, shortWontfix: shortWontfix.error?.code ?? shortWontfix.code, supersededNoRef: supersededNoRef.error?.code ?? supersededNoRef.code, supersededBy: supersededBy.code, child: closeChild.code, parent: closeParent2.code, reopenChild: reopenChild.code, parentStatus: parentAfterReopen },
		closeParent.error?.code === "parent_has_open_children" && shortWontfix.code !== 0 && supersededNoRef.code !== 0 && supersededBy.code === 0 && closeChild.code === 0 && closeParent2.code === 0 && reopenChild.code === 0 && parentAfterReopen === "closed",
		"settle Tasks before the Issue closes; retire with --wontfix (60+ chars) or --superseded-by <ref>; a Task reopened after landing leaves a closed Issue with an open child, which P10 reconciles");

	const big = (n) => JSON.stringify({ pad: "x".repeat(n) });
	const sizes = {};
	// 1 MB is near the argv limit, the CLI's only way in for a value
	for (const n of [16_000, 256_000, 1_000_000]) sizes[n] = kata(["meta", "set", child.short_id, "work.verification", big(n), "--json-value"], { cwd: a }).code;
	row("K10", "evidence", "a verification manifest fits in one metadata value", "recorded",
		sizes, sizes[16_000] === 0,
		"keep work.verification an index of ids and digests; put artifacts in attachments");

	const setup = run("kata", ["docbank", "setup", "--yes", "--agent"], { cwd: a });
	const file = join(root, "evidence.txt");
	writeFileSync(file, "probe evidence\n");
	const add1 = kata(["docbank", "attachments", "add", child.short_id, file], { cwd: a });
	const add2 = kata(["docbank", "attachments", "add", child.short_id, file], { cwd: b });
	const add3 = kata(["docbank", "attachments", "add", child.short_id, file, "--reuse-existing"], { cwd: b });
	const onParent = kata(["docbank", "attachments", "add", parent.short_id, file], { cwd: a });
	const ls = kata(["docbank", "attachments", "ls", child.short_id], { cwd: a });
	const ids = (r) => (r.json?.results ?? []).map((x) => x.attachment_id);
	const listed = Object.values(ls.json?.attachments ?? {});
	row("K11", "evidence", "an attachment has a stable identity; a retried upload can reuse it", setup.code === 0 ? "supported" : "unavailable without Docbank",
		{ setup: setup.code, first: ids(add1), retry: ids(add2), reuse: ids(add3), otherOwner: ids(onParent), listed: listed.length, contentVersions: [...new Set(listed.map((x) => x.docbank_version))].length },
		setup.code === 0 ? ids(add1)[0] && ids(add3)[0] === ids(add1)[0] && ids(add2)[0] !== ids(add1)[0] && listed.length === 2 : add1.error?.code === "docbank_not_configured",
		"retry uploads with --reuse-existing (a plain retry adds a second attachment id over the same content version); without Docbank, record command evidence (`close --test`) and keep the worktree while evidence is outstanding");
}

// ---------------------------------------------------------------- OMP
// A model that answers from a script: the last user message names a step (STEP:<name>); after a tool result it ends the turn.
function fakeModel(log) {
	const call = (name, args) => ({ tool: { name, args } });
	const steps = {
		"todo-init": call("todo", { op: "init", list: [{ phase: "Build", items: ["Write probe", "Run probe"] }] }),
		"todo-start": call("todo", { op: "start", task: "Write probe" }),
		"todo-refuse": call("todo", { op: "append", items: ["REFUSE this step"] }),
		"todo-replace": call("todo", { op: "init", list: [{ phase: "Other", items: ["Unrelated step"] }] }),
		"delegate": call("task", { context: "probe", tasks: [{ name: "ProbeDelegate", task: "SUBTASK: answer done.", solutionSpace: "none" }] }),
	};
	let n = 0;
	const sse = (chunks) => new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
	const chunk = (delta, finish = null) => ({ id: `c${n}`, object: "chat.completion.chunk", created: 0, model: "probe-model", choices: [{ index: 0, delta, finish_reason: finish }] });
	return Bun.serve({
		port: 0,
		async fetch(req) {
			if (req.method !== "POST") return new Response("not found", { status: 404 }); // omp's provider discovery probes
			const body = await req.json();
			n++;
			const msgs = body.messages ?? [];
			const last = msgs[msgs.length - 1];
			const text = (m) => typeof m?.content === "string" ? m.content : (m?.content ?? []).map((p) => p.text ?? "").join("");
			const tools = (body.tools ?? []).map((t) => t.function?.name);
			let reply = { text: "ok" };
			if (last?.role === "user") {
				const step = /STEP:([a-z-]+)/.exec(text(last))?.[1];
				if (step && steps[step]) reply = steps[step];
				else if (/SUBTASK/.test(text(last))) {
					const finish = ["yield", "submit_result", "complete"].find((t) => tools.includes(t));
					reply = finish ? call(finish, { result: { data: "done" } }) : { text: "done" };
				}
			}
			log.push({ request: n, last: last?.role, tools: tools.length, reply: reply.tool?.name ?? "text" });
			if (reply.tool) return sse([chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${n}`, type: "function", function: { name: reply.tool.name, arguments: JSON.stringify(reply.tool.args) } }] }), chunk({}, "tool_calls")]);
			return sse([chunk({ role: "assistant", content: reply.text }), chunk({}, "stop")]);
		},
	});
}

// The probe extension: registers the todo backend (and, as a second copy, competes for its id) and logs every callback.
const extensionSource = (name, backendId) => `
import { appendFileSync } from "node:fs";
const log = (e) => appendFileSync(process.env.PROBE_LOG, JSON.stringify({ ext: ${JSON.stringify(name)}, at: Date.now(), ...e }) + "\\n");
export default function (pi) {
	pi.registerTodoBackend({
		id: ${JSON.stringify(backendId)},
		label: "Probe ${name}",
		async apply(change, ctx) {
			log({ event: "apply", op: change.op, previous: change.previous.flatMap((p) => p.tasks.map((t) => t.content)), next: change.next.flatMap((p) => p.tasks.map((t) => t.content)), agent: ctx.agent });
			if (change.next.some((p) => p.tasks.some((t) => t.content.includes("REFUSE")))) return { block: true, reason: "probe refuses" };
			const dropped = change.previous.flatMap((p) => p.tasks.map((t) => t.content)).filter((c) => !change.next.some((p) => p.tasks.some((t) => t.content === c)));
			if (change.op === "init" && dropped.length) return { block: true, reason: "would drop " + dropped.join(", ") };
		},
		async replace(phases, ctx) {
			log({ event: "replace", session: ctx.sessionManager.getSessionId(), tasks: phases.flatMap((p) => p.tasks.map((t) => t.content + ":" + t.status)) });
		},
	});
	pi.on("session_start", (_e, ctx) => log({ event: "session_start", session: ctx.sessionManager.getSessionId(), agent: ctx.agent }));
	pi.on("before_subagent_spawn", (e, ctx) => { log({ event: "before_subagent_spawn", parentToolCallId: e.parentToolCallId, itemIndex: e.itemIndex, spawnKey: e.spawnKey, agent: e.agent, by: ctx.agent }); });
	pi.on("tool_call", (e, ctx) => { if (e.toolName === "task" || e.toolName === "todo") log({ event: "tool_call", tool: e.toolName, toolCallId: e.toolCallId, agent: ctx.agent }); });
}
`;

class Rpc {
	constructor(argv, env) {
		this.frames = [];
		this.waiters = [];
		this.proc = Bun.spawn(["omp", ...argv], { cwd: join(root, "omp-work"), env: { ...baseEnv, ...env }, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
		this.done = (async () => {
			let buf = "";
			for await (const c of this.proc.stdout) {
				buf += new TextDecoder().decode(c);
				let i;
				while ((i = buf.indexOf("\n")) >= 0) {
					const line = buf.slice(0, i);
					buf = buf.slice(i + 1);
					try { this.frames.push(JSON.parse(line)); } catch { continue; }
					this.waiters = this.waiters.filter((w) => !w());
				}
			}
		})();
		this.id = 0;
	}
	wait(pred, ms = 30000, what = "frame") {
		return new Promise((resolve, reject) => {
			const check = () => { const f = this.frames.find(pred); if (f) { clearTimeout(t); resolve(f); return true; } return false; };
			const t = setTimeout(() => reject(new Error(`omp: timed out waiting for ${what}; last frames: ${JSON.stringify(this.frames.slice(-3)).slice(0, 800)}`)), ms);
			if (!check()) this.waiters.push(check);
		});
	}
	async send(cmd) {
		const id = `p${++this.id}`;
		this.proc.stdin.write(JSON.stringify({ id, ...cmd }) + "\n");
		this.proc.stdin.flush();
		const res = await this.wait((f) => f.type === "response" && f.id === id, 30000, cmd.type);
		if (cmd.type === "prompt" && res.data?.agentInvoked !== false) await this.wait((f) => f.type === "prompt_result" && f.id === id, 60000, "prompt_result");
		return res;
	}
	async close() {
		this.proc.stdin.end();
		const timer = setTimeout(() => this.proc.kill(), 30000);
		await this.proc.exited;
		clearTimeout(timer);
		await this.done;
	}
}

async function probeOmp() {
	const modelLog = [];
	const server = fakeModel(modelLog);
	const agentDir = baseEnv.PI_CODING_AGENT_DIR;
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(join(root, "omp-work"));
	run("git", ["init", "-q", join(root, "omp-work")]);
	writeFileSync(join(agentDir, "models.yml"), [
		"providers:", "  probe:", `    baseUrl: http://127.0.0.1:${server.port}/v1`, "    apiKey: PROBE_API_KEY", "    api: openai-completions",
		"    models:", "      - id: probe-model", "        name: Probe", "        reasoning: false", "        input: [text]",
		"        contextWindow: 128000", "        maxTokens: 4096", "        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }", "",
	].join("\n"));
	const ext = join(root, "ext");
	mkdirSync(ext);
	writeFileSync(join(ext, "first.ts"), extensionSource("first", "rh-probe"));
	writeFileSync(join(ext, "second.ts"), extensionSource("second", "rh-probe"));
	const overlay = (backend) => { const f = join(root, `config-${backend}.yml`); writeFileSync(f, `todo:\n  backend: ${backend}\n`); return f; };
	const logFile = join(root, "probe-ext.jsonl");
	const events = () => existsSync(logFile) ? readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
	const common = ["--mode", "rpc", "--no-ui", "--no-extensions", "--no-skills", "--no-rules", "--model", "probe/probe-model", "-e", join(ext, "first.ts"), "-e", join(ext, "second.ts")];
	const env = { PROBE_API_KEY: "probe", PROBE_LOG: logFile };

	row("O0", "versions", "omp version", "recorded", { omp: version("omp", ["--version"]) }, true, "—");

	// Session 1: selection, competing ids, apply/replace order, refusal, replacement init, delegation.
	let omp = new Rpc([...common, "--config", overlay("rh-probe")], env);
	await omp.wait((f) => f.type === "ready", 30000, "ready");
	await omp.wait((f) => f.type === "available_commands_update" || f.type === "extension_error", 30000, "startup");
	await omp.send({ type: "get_state" });
	const start = events().length;
	await omp.send({ type: "prompt", message: "STEP:todo-init" });
	await omp.send({ type: "prompt", message: "STEP:todo-start" });
	const settled = await omp.send({ type: "get_state" });
	await Bun.sleep(500);
	const ev1 = events().slice(start);
	const order = ev1.filter((e) => e.event === "apply" || e.event === "replace").map((e) => `${e.ext}:${e.event}${e.op ? ":" + e.op : ""}`);
	const competing = omp.frames.filter((f) => f.type === "extension_error" && /registers the same id/.test(f.error ?? ""));
	row("O1", "selection", "todo.backend selects one backend; a second extension with the same id is reported and never called", "supported",
		{ called: [...new Set(ev1.filter((e) => e.event === "replace" || e.event === "apply").map((e) => e.ext))], competingErrors: competing.map((f) => ({ path: f.extensionPath.split("/").pop(), error: f.error })) },
		ev1.every((e) => e.ext === "first" || e.event === "session_start" || e.event === "tool_call") && competing.some((f) => f.extensionPath.endsWith("second.ts")),
		"Roundhouse registers a managed-only id and refuses to bind when getTodoBackends()-style competition is reported (extension_error names the loser)");
	row("O2", "ordering", "apply is asked before a todo call commits; replace mirrors the committed list after", "supported",
		{ order, todosAfter: settled.data?.todoPhases?.flatMap((p) => p.tasks.map((t) => t.content + ":" + t.status)) },
		order[0] === "first:apply:init" && order.indexOf("first:replace") > 0 && order.indexOf("first:apply:start") > order.indexOf("first:replace"),
		"validate in apply (pre-commit), persist only after a durable Kata write, and treat replace as a mirror that may arrive late, collapsed or repeated");

	const beforeRefuse = events().length;
	await omp.send({ type: "prompt", message: "STEP:todo-refuse" });
	await omp.send({ type: "prompt", message: "STEP:todo-replace" });
	const afterRefuse = await omp.send({ type: "get_state" });
	await Bun.sleep(500);
	const ev2 = events().slice(beforeRefuse);
	const listNow = afterRefuse.data?.todoPhases?.flatMap((p) => p.tasks.map((t) => t.content)) ?? [];
	row("O3", "ordering", "a refused apply leaves the native list unchanged, including an init that would drop durable Tasks", "supported",
		{ applies: ev2.filter((e) => e.event === "apply").map((e) => e.op), list: listNow, replaces: ev2.filter((e) => e.event === "replace").length },
		!listNow.some((c) => c.includes("REFUSE")) && !listNow.includes("Unrelated step") && listNow.includes("Write probe"),
		"apply refuses a replacement that omits durable Tasks; omission is never a delete");

	const beforeSet = events().length;
	await omp.send({ type: "set_todos", phases: [{ name: "Host", tasks: [{ content: "Set by host", status: "pending" }] }] });
	await Bun.sleep(1000);
	const ev3 = events().slice(beforeSet);
	row("O4", "ordering", "every path that changes the list asks apply first", "unsupported (RPC set_todos, /todo and subagents skip apply)",
		{ applies: ev3.filter((e) => e.event === "apply").length, replaced: ev3.filter((e) => e.event === "replace").map((e) => e.tasks) },
		ev3.filter((e) => e.event === "apply").length === 0 && ev3.some((e) => e.event === "replace"),
		"replace must reconcile against Kata, not overwrite it: an unasked list is a proposal diffed by identity, never a delete");

	const beforeDelegate = events().length;
	await omp.send({ type: "prompt", message: "STEP:delegate" });
	await Bun.sleep(1000);
	const ev4 = events().slice(beforeDelegate);
	const spawn = ev4.find((e) => e.event === "before_subagent_spawn");
	const taskCall = ev4.find((e) => e.event === "tool_call" && e.tool === "task");
	const subStart = ev4.find((e) => e.event === "session_start" && e.agent?.kind === "sub");
	row("O5", "delegation", "a delegate is bound by explicit ids, not by title or timing", "partial",
		{ spawn, taskCallId: taskCall?.toolCallId, subagent: subStart?.agent },
		spawn?.parentToolCallId === taskCall?.toolCallId && spawn?.itemIndex === 0 && subStart?.agent?.parentId !== undefined,
		"bind Task ↔ delegate through parentToolCallId + itemIndex at spawn and ctx.agent.id/parentId in the child; the task tool carries no Task id, so the lead records the binding before spawning");
	await omp.close();
	const sessionId = events().find((e) => e.event === "session_start" && e.agent?.kind === "main")?.session;

	// Session 2: the same session resumed (native restore) and a fresh one (initial empty list).
	const beforeResume = events().length;
	omp = new Rpc([...common, "--config", overlay("rh-probe"), "--continue"], env);
	await omp.wait((f) => f.type === "ready", 30000, "ready");
	await omp.wait((f) => f.type === "available_commands_update", 30000, "startup");
	const resumed = await omp.send({ type: "get_state" });
	await Bun.sleep(1500);
	const ev5 = events().slice(beforeResume);
	const sameSession = ev5.find((e) => e.event === "session_start")?.session === sessionId;
	const resumeReplaces = ev5.filter((e) => e.event === "replace").map((e) => e.tasks);
	row("O6", "restore", "a resumed session restores its native list and re-sends it to the backend; nothing restores from the backend", "partial",
		{ sameSession, restored: resumed.data?.todoPhases?.flatMap((p) => p.tasks.map((t) => t.content)), replaces: resumeReplaces, applies: ev5.filter((e) => e.event === "apply").length },
		sameSession && (resumed.data?.todoPhases?.length ?? 0) > 0 && resumeReplaces.length === 1 && ev5.every((e) => e.event !== "apply"),
		"OMP restores only its own session file: a replacement attempt in a new session starts empty; the extension has no API to load a list, so expose the saved plan in the prompt and CLI and refuse an init that drops it");
	await omp.close();

	const beforeFresh = events().length;
	omp = new Rpc([...common, "--config", overlay("rh-probe")], env);
	await omp.wait((f) => f.type === "ready", 30000, "ready");
	await omp.wait((f) => f.type === "available_commands_update", 30000, "startup");
	const fresh = await omp.send({ type: "get_state" });
	await Bun.sleep(1500);
	const ev6 = events().slice(beforeFresh);
	row("O7", "restore", "a fresh session's empty list is never sent as a delete", "supported",
		{ list: fresh.data?.todoPhases ?? [], replaces: ev6.filter((e) => e.event === "replace").length },
		(fresh.data?.todoPhases ?? []).length === 0 && ev6.filter((e) => e.event === "replace").length === 0,
		"still treat any empty replace as a no-op: /new after a list sends the empty list");
	await omp.close();

	// Session 3: a selected id nobody registers.
	omp = new Rpc(["--mode", "rpc", "--no-ui", "--no-extensions", "--no-skills", "--no-rules", "--model", "probe/probe-model", "--config", overlay("rh-missing")], env);
	await omp.wait((f) => f.type === "ready", 30000, "ready");
	await omp.wait((f) => f.type === "available_commands_update", 30000, "startup");
	await omp.send({ type: "prompt", message: "STEP:todo-init" });
	const missing = await omp.send({ type: "get_state" });
	await Bun.sleep(500);
	const missErr = omp.frames.filter((f) => f.type === "extension_error" && /No enabled extension registers/.test(f.error ?? ""));
	row("O8", "selection", "a missing backend is reported, and todos keep working unmirrored", "supported (reported once, not blocking)",
		{ errors: missErr.map((f) => f.error), list: missing.data?.todoPhases?.flatMap((p) => p.tasks.map((t) => t.content)) },
		missErr.length === 1 && (missing.data?.todoPhases?.length ?? 0) > 0,
		"the managed session checks at session_start that its id is the selected, first-registered backend and otherwise blocks todo writes with a named remedy");
	await omp.close();
	server.stop(true);
	return modelLog;
}

let failed;
try {
	await probeKata();
	await probeOmp();
} catch (e) {
	failed = e;
	console.error(e);
}
// the probe's own daemons, by their state roots: never the caller's
run("kata", ["daemon", "stop"]);
run("docbank", ["daemon", "stop"]);
if (outFile) writeFileSync(outFile, JSON.stringify({ root, rows }, null, "\t") + "\n");
if (keep) console.error(`kept ${root}`);
else rmSync(root, { recursive: true, force: true });
if (failed || drift) {
	console.error(failed ? "probe failed" : `${drift} row(s) drifted from the recorded verdict`);
	process.exit(1);
}
console.error(`${rows.length} rows hold`);
