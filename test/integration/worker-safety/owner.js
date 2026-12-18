// The worker-safety probe's per-attempt stdio owner (docs/standalone/worker-safety.md): an experiment, not the S10 host. One
// owner per attempt holds `omp --mode rpc-ui`'s stdio for the attempt's whole life, apart from the client, the loop and the
// supervisor that started it. It is started as `proc exec-disclaimed bun owner.js <spec.json>` in a session of its own, so it
// is the responsible process of omp and of everything omp starts (proc.c): that, while the owner lives, is the proof of which
// processes the attempt owns.
//
// spec: { attempt, dir, socket, cwd, argv (omp's, without --session-id/--resume), env, session, prompt, helper (proc),
//         services (the intentional-services registry: one JSON line {pid} each), heartbeatMs, sampleMs, lingerMs }
// Files in dir, each <attempt>.*: owner.lock (who owns the attempt: "<pid> <start>", kept after a lost owner), owner.json
// (the record: identities, status, outcome), journal.jsonl (every omp frame and owner event, numbered), lineage.json (the
// attempt's processes at the last sample, for a reader once the owner is gone).
//
// Rules it holds:
// - One owner per attempt: a lock whose owner is alive, or lost (its owner died without finishing), refuses another.
// - Completion is omp's: the extension's idle rule decides (omp/internal/idle.ts), and rpc-ui acts on its ctx.shutdown() only
//   when a stdin frame arrives, so the owner sends a get_state heartbeat. It never closes stdin or signals omp to finish.
// - One delivery path: messages reach the agent only through the inbox (src/loop/inbox.ts). A client's prompt, steer or
//   follow_up is refused, and so is a reply to anything but a pending permission, which is the human's.
// - omp exiting in a turn leaves the outcome uncertain: the owner kills the attempt's processes (responsible pid = owner,
//   minus registered services and their descendants), then lists suspects it can't attribute (parent launchd, cwd in the
//   checkout, started after the launch, not the owner's). Replacement is allowed only when a complete final scan finds
//   neither and no lookup failed (cleanup.js: a missing proof is not evidence of absence), and only on an explicit
//   `recover` with ack "uncertain"; the reopened session gets no prompt until an explicit `continue`.
import { appendFileSync, existsSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, closeSync } from "node:fs";
import { join } from "node:path";
import { makeCleanup, refuseRecover } from "./cleanup.js";

const spec = JSON.parse(readFileSync(process.argv[2], "utf8"));
const file = (ext) => join(spec.dir, `${spec.attempt}.${ext}`);
const run = (argv) => { try { const r = Bun.spawnSync(argv, { stdout: "pipe", stderr: "ignore" }); return { code: r.exitCode, stdout: r.stdout.toString() }; } catch { return { code: null, stdout: "" }; } };
const startOf = (pid) => run(["ps", "-o", "lstart=", "-p", String(pid)]).stdout.trim() || null;
const now = () => new Date().toISOString();
const writeJson = (f, o) => { writeFileSync(`${f}.tmp`, JSON.stringify(o, null, 1)); renameSync(`${f}.tmp`, f); };
const me = { pid: process.pid, start: startOf(process.pid) };

// ── one owner per attempt ──────────────────────────────────────────────────────────────────
try { closeSync(openSync(file("owner.lock"), "wx")); writeFileSync(file("owner.lock"), `${me.pid} ${me.start}`); } catch {
	const [pid, ...start] = readFileSync(file("owner.lock"), "utf8").split(" ");
	const alive = startOf(Number(pid)) === start.join(" ");
	let last = null; try { last = JSON.parse(readFileSync(file("owner.json"), "utf8")); } catch {}
	const why = alive ? `is owned by live owner ${pid}`
		: last?.status === "blocked" ? `is blocked (${last.cleanup?.why?.join("; ")}): it needs a person`
		: `lost its owner ${pid}: recovery is uncertain and needs a person`;
	process.stderr.write(`attempt ${spec.attempt} ${why}; not starting\n`);
	process.exit(3);
}
// The registry exists from here on, so cleanup can tell a lost registry from an empty one.
appendFileSync(spec.services, "");

let seq = 0;
const journal = (o) => { const f = { seq: ++seq, at: now(), ...o }; appendFileSync(file("journal.jsonl"), `${JSON.stringify(f)}\n`); for (const c of clients) out(c, `${JSON.stringify(f)}\n`); return f; };
const record = { attempt: spec.attempt, owner: me, socket: spec.socket, session: spec.session, launches: [], status: "starting", outcome: null, cleanup: null };
const save = () => writeJson(file("owner.json"), record);

// ── omp ────────────────────────────────────────────────────────────────────────────────────
let omp = null, turn = null, hbTimer = null, lingerTimer = null, n = 0;
const pendingUi = new Map(); // dialog extension_ui_request id → { approval, method } still unanswered
const DIALOGS = new Set(["select", "confirm", "input", "editor", "form", "ask"]); // the rest (setWidget, notify, …) need no answer
const tools = new Set(); // tool calls started and not ended
const send = (frame) => { try { omp.stdin.write(`${JSON.stringify(frame)}\n`); omp.stdin.flush(); return true; } catch { return false; } };

function launch(resume) {
	const argv = [...spec.argv, ...(resume ? ["--resume", spec.session] : ["--session-id", spec.session])];
	omp = Bun.spawn(argv, { cwd: spec.cwd, env: spec.env, stdin: "pipe", stdout: "pipe", stderr: Bun.file(file(`omp${record.launches.length}.stderr`)) });
	const l = { pid: omp.pid, start: startOf(omp.pid), resume, at: now(), exit: null };
	record.launches.push(l); record.status = resume ? "reopened" : "running"; save();
	journal({ owner: "launch", omp: { pid: l.pid, start: l.start }, resume });
	(async () => {
		let buf = "";
		for await (const c of omp.stdout) {
			buf += new TextDecoder().decode(c);
			for (let i; (i = buf.indexOf("\n")) >= 0;) {
				const line = buf.slice(0, i); buf = buf.slice(i + 1);
				let f; try { f = JSON.parse(line); } catch { continue; }
				if (typeof f.id === "string" && f.id.startsWith("hb-")) continue; // heartbeat answers: noise
				observe(f); journal({ omp: f });
			}
		}
	})();
	const p = omp;
	p.exited.then((code) => exited(l, code));
	clearInterval(hbTimer);
	hbTimer = setInterval(() => send({ id: `hb-${++n}`, type: "get_state" }), spec.heartbeatMs);
}

function observe(f) {
	if (f.type === "ready" && !record.launches.at(-1).resume && !record.prompted) {
		record.prompted = true; turn = "p1"; save();
		journal({ owner: "prompt", id: turn });
		send({ id: turn, type: "prompt", message: spec.prompt });
	}
	if (f.type === "prompt_result") turn = null;
	if (f.type === "tool_execution_start") tools.add(f.toolCallId);
	if (f.type === "tool_execution_end") tools.delete(f.toolCallId);
	if (f.type === "extension_ui_request" && f.method === "cancel") pendingUi.delete(f.targetId);
	else if (f.type === "extension_ui_request" && DIALOGS.has(f.method)) pendingUi.set(f.id, { approval: !!f.approval, method: f.method });
}

async function exited(l, code) {
	clearInterval(hbTimer);
	l.exit = { code, at: now(), inTurn: turn !== null, toolsRunning: tools.size };
	const uncertain = turn !== null || tools.size > 0 || code !== 0;
	journal({ owner: "exit", code, uncertain });
	turn = null; tools.clear(); pendingUi.clear();
	if (!uncertain) { record.status = "finished"; save(); return finish(); }
	record.status = "interrupted"; record.outcome = "uncertain"; save();
	try { record.cleanup = await attribution.cleanup(Date.parse(record.launches[0].at)); } catch (e) {
		record.cleanup = { at: now(), killed: [], survivors: [], suspects: [], services: [], errors: [`cleanup failed: ${e}`], why: [`cleanup failed (${e}): what the attempt left running is unknown; check by hand`], proven: false };
	}
	record.status = record.cleanup.proven ? "replaceable" : "blocked"; save();
	journal({ owner: "cleanup", ...record.cleanup });
	lingerTimer = setTimeout(finish, spec.lingerMs);
}

// ── the attempt's processes (cleanup.js) ───────────────────────────────────────────────────
const attribution = makeCleanup({
	me, uid: process.getuid(), cwd: spec.cwd, helper: spec.helper, registry: spec.services, run,
	kill: (pid) => process.kill(pid, "SIGKILL"), readFile: (f) => readFileSync(f, "utf8"),
	ompPid: () => (omp?.exitCode === null ? omp.pid : null), sleep: (ms) => Bun.sleep(ms), now: Date.now,
});
// A failed scan keeps the last complete sample: an empty list written in its place would claim the attempt had no processes.
const sample = () => { const o = attribution.owned(); if (!o.error) writeJson(file("lineage.json"), { at: now(), owner: me, processes: o.mine, services: o.kept }); };
const sampler = setInterval(sample, spec.sampleMs);

function finish() {
	clearInterval(sampler); clearTimeout(lingerTimer);
	if (record.status !== "blocked") rmSync(file("owner.lock"), { force: true }); // blocked keeps the attempt claimed for a person
	record.ended = now(); save();
	journal({ owner: "end", status: record.status });
	server.stop(true); rmSync(spec.socket, { force: true });
	setTimeout(() => process.exit(0), 100);
}

// ── clients ────────────────────────────────────────────────────────────────────────────────
const clients = new Set();
// A socket write takes what fits and drops the rest: queue it, and flush again on drain.
const enc = new TextEncoder();
function flush(s) { if (!s.data.q?.length) return; const n = s.write(s.data.q); if (n > 0) s.data.q = s.data.q.subarray(n); }
const out = (s, text) => { const b = enc.encode(text); s.data.q = s.data.q?.length ? Buffer.concat([s.data.q, b]) : Buffer.from(b); flush(s); };
const reply = (s, o) => out(s, `${JSON.stringify({ reply: true, ...o })}\n`);
function command(s, m) {
	if (m.op === "attach") {
		if (m.attempt !== spec.attempt) return reply(s, { op: "attach", ok: false, why: `this owner runs attempt ${spec.attempt}, not ${m.attempt}` });
		const l = record.launches.at(-1);
		reply(s, { op: "attach", ok: true, attempt: spec.attempt, owner: me, omp: l && { pid: l.pid, start: l.start }, status: record.status, seq });
		if (existsSync(file("journal.jsonl"))) for (const line of readFileSync(file("journal.jsonl"), "utf8").split("\n").filter(Boolean)) { const f = JSON.parse(line); if (f.seq > (m.from ?? 0)) out(s, `${line}\n`); }
		clients.add(s);
		return;
	}
	if (!clients.has(s)) return reply(s, { op: m.op, ok: false, why: "attach first" });
	if (m.op === "status") return reply(s, { op: "status", ok: true, record, pendingUi: [...pendingUi], tools: tools.size, turn });
	if (m.op === "send") {
		const f = m.frame ?? {};
		const permission = [...pendingUi.values()].some((u) => u.approval);
		let why = null;
		if (["prompt", "steer", "follow_up"].includes(f.type)) why = permission ? "a permission is pending: answer it first; messages go through the inbox" : "messages go through the inbox, the one delivery path";
		else if (f.type === "extension_ui_response" && !pendingUi.get(f.id)?.approval) why = "only a pending permission is answered here; questions are answered through the inbox";
		else if (!["abort", "get_state", "get_messages", "extension_ui_response"].includes(f.type)) why = `${f.type} isn't forwarded`;
		else if (omp?.exitCode !== null) why = "omp isn't running";
		if (why) { journal({ owner: "refused", frame: f, why }); return reply(s, { op: "send", ok: false, why }); }
		if (f.type === "extension_ui_response") pendingUi.delete(f.id);
		send(f); journal({ owner: "forwarded", frame: f });
		return reply(s, { op: "send", ok: true });
	}
	if (m.op === "recover") {
		const why = refuseRecover(record, m.ack);
		if (why) { journal({ owner: "refused", op: "recover", why }); return reply(s, { op: "recover", ok: false, why }); }
		clearTimeout(lingerTimer);
		journal({ owner: "recover", by: m.by ?? null });
		launch(true);
		return reply(s, { op: "recover", ok: true });
	}
	if (m.op === "continue") {
		const why = record.status !== "reopened" ? `the attempt is ${record.status}, not reopened` : turn ? "a turn is running" : typeof m.text !== "string" || !m.by ? "an explicit recovery names who decided and what to tell the agent" : null;
		if (why) { journal({ owner: "refused", op: "continue", why }); return reply(s, { op: "continue", ok: false, why }); }
		turn = `c${++n}`; record.status = "running"; record.outcome = `continued by ${m.by}`; save();
		journal({ owner: "continue", id: turn, by: m.by });
		send({ id: turn, type: "prompt", message: m.text });
		return reply(s, { op: "continue", ok: true });
	}
	reply(s, { op: m.op, ok: false, why: "unknown op" });
}
rmSync(spec.socket, { force: true });
const server = Bun.listen({
	unix: spec.socket,
	socket: {
		open(s) { s.data = { in: "", q: null, dec: new TextDecoder() }; },
		data(s, d) {
			s.data.in += s.data.dec.decode(d, { stream: true });
			for (let i; (i = s.data.in.indexOf("\n")) >= 0;) { const l = s.data.in.slice(0, i); s.data.in = s.data.in.slice(i + 1); try { command(s, JSON.parse(l)); } catch (e) { reply(s, { ok: false, why: String(e) }); } }
		},
		drain: flush,
		close(s) { clients.delete(s); },
		error(s) { clients.delete(s); },
	},
});
for (const sig of ["SIGHUP", "SIGINT", "SIGTERM", "SIGPIPE"]) process.on(sig, () => {}); // only SIGKILL ends an owner early: a lost terminal or loop is not its end
journal({ owner: "start", owner_: me });
launch(false);
