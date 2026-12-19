// The headless host's per-attempt stdio owner (docs/standalone/worker-safety.md). One owner per attempt holds
// `omp --mode rpc-ui`'s stdio for the attempt's whole life, apart from the client, the loop and the daemon that started it.
// It is started as `proc exec-disclaimed bun owner.ts <spec.json>` in a session of its own (src/integrations/headless-host.ts),
// so it is the responsible process of omp and of everything omp starts (proc.c): that, while the owner lives, is the proof of
// which processes the attempt owns.
//
// Input: the OwnerSpec in spec.json (worker.ts). Files: workerFiles(spec.dir). Exit: 0 ended (any status, failed included),
// 2 the spec is unreadable or invalid (nothing started), 3 refused (a live owner holds the attempt, it is blocked, or its
// owner was lost).
//
// Rules it holds:
// - One owner per attempt: a lock whose owner is alive, or lost (its owner died without finishing), refuses another.
// - Completion is omp's: the extension's idle rule decides (omp/internal/idle.ts), and rpc-ui acts on its ctx.shutdown() only
//   when a stdin frame arrives, so the owner sends a get_state heartbeat. It never closes stdin or signals omp to finish.
// - One delivery path: messages reach the agent only through the inbox (src/loop/inbox.ts). A client's prompt, steer or
//   follow_up is refused, and so is a reply to anything but a pending permission, which is the human's: the omp harness's
//   gate decides (rpcFrameRefusal in src/integrations/omp-rpc.ts). What a client sends is revalidated and written by
//   delivery.ts, which says whether it was written, failed or its outcome is unknown, and never replays it.
// - omp exiting in a turn leaves the outcome uncertain: the owner kills the attempt's processes (responsible pid = owner,
//   minus registered services and their descendants), then lists suspects it can't attribute (parent launchd, cwd in the
//   checkout, started after the launch, not the owner's). Replacement is allowed only when a complete final scan finds
//   neither and no lookup failed (cleanup.ts: a missing proof is not evidence of absence), and only on an explicit
//   `recover` with ack "uncertain"; the reopened session gets no prompt until an explicit `continue`.
// - Bounded files: each launch's stderr keeps spec.stderrCap bytes. The journal keeps omp's frames and the frames clients sent
//   or had refused while it is within spec.journalCap bytes (UTF-8, as written); owner lifecycle events (LIFECYCLE) may use
//   JOURNAL_RESERVE more, so the end and the exit evidence are kept (owner.json holds them too). The rest is counted
//   (record.dropped), and the first drop is journaled once (`journal-full`).
// - Bounded clients: at most spec.clientCap bytes are outstanding for one client (queued, or replies held behind a frame
//   it is part way through), frames at most half of that (the rest is room for replies), however large one frame is. A
//   frame that doesn't fit whole goes from journal.jsonl in pieces as the socket drains, never truncated: a reply waits
//   for its last byte, and a client cut off mid-frame has only a torn line, no frame. A client that falls behind, and every
//   attach's replay, is fed from the journal the same way; frames the journal doesn't hold reach it as a gap frame
//   (gapFrame, whose after/next is where it resumes). A healthy client gets every frame that fits live, kept or not. Replies
//   held behind a frame are limited to clientCap minus half, so a frame always has room to progress. A client whose replies
//   alone pass that limit, or clientCap, is disconnected.
// - Write order, so a reader of a dead owner's files knows what it may have left: owner.lock appears whole; owner.json is
//   saved before omp is spawned (a record means omp may have run); `ended` is saved before owner.lock is removed.
import { appendFileSync, chmodSync, closeSync, linkSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { isRecord } from "../../runtime/files.ts";
import { readReported } from "../../status/reported.ts";
import { makeCleanup, refuseRecover } from "./cleanup.ts";
import { forward, type Gate, type PendingUi } from "./delivery.ts";
import { gapFrame, liveness, psStart, readLock, readRecord, SERVICES_VAR, workerFiles, type Cleanup, type OwnerLaunch, type OwnerRecord, type OwnerSpec, type ProcessId } from "./worker.ts";

const STRINGS = ["attempt", "dir", "socket", "cwd", "helper"] as const;
const NUMBERS = ["heartbeatMs", "sampleMs", "lingerMs", "stderrCap", "journalCap", "clientCap"] as const;
const LISTS = ["argv", "start", "resume"] as const;

// A spec read back: throws, naming the field, when it isn't an OwnerSpec.
export function parseSpec(text: string): OwnerSpec {
	const s: unknown = JSON.parse(text);
	if (!isRecord(s)) throw new Error("the spec isn't an object");
	for (const k of STRINGS) if (typeof s[k] !== "string" || !s[k]) throw new Error(`spec.${k} must be a non-empty string`);
	if (typeof s.prompt !== "string") throw new Error("spec.prompt must be a string");
	for (const k of NUMBERS) if (typeof s[k] !== "number" || !Number.isFinite(s[k]) || s[k] < 0) throw new Error(`spec.${k} must be a non-negative number`);
	for (const k of LISTS) if (!Array.isArray(s[k]) || !s[k].every((x) => typeof x === "string") || (k === "argv" && !s[k].length)) throw new Error(`spec.${k} must be a list of strings${k === "argv" ? " naming omp" : ""}`);
	if (!isRecord(s.env) || !Object.values(s.env).every((v) => typeof v === "string")) throw new Error("spec.env must map names to strings");
	return s as unknown as OwnerSpec; // every field checked above
}

interface RunResult { code: number | null; stdout: string }
const run = (argv: string[]): RunResult => {
	try { const r = Bun.spawnSync(argv, { stdout: "pipe", stderr: "ignore" }); return { code: r.exitCode, stdout: r.stdout.toString() }; } catch { return { code: null, stdout: "" }; }
};
const now = (): string => new Date().toISOString();
const writeJson = (f: string, o: unknown): void => { writeFileSync(`${f}.tmp`, JSON.stringify(o, null, 1)); renameSync(`${f}.tmp`, f); };
const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

type Omp = Bun.Subprocess<"pipe", "pipe", "pipe">;
// in: the command bytes not yet a line; q: bytes queued for the socket (queued of them); cursor: the last seq wholly put in
// q; pos: journal.jsonl's byte offset of the next byte to send; end: the end of the line being sent (line its seq), pos
// at a line boundary; held: replies waiting for that line's end (heldBytes of them); peak: the most ever outstanding
interface ClientData { in: string; dec: TextDecoder; q: Uint8Array[]; queued: number; cursor: number; pos: number; end: number; line: number; held: Uint8Array[]; heldBytes: number; peak: number }
type Client = Bun.Socket<ClientData>;
type Frame = Record<string, unknown>;

const DIALOGS: Record<string, true> = { select: true, confirm: true, input: true, editor: true, form: true, ask: true }; // the rest (setWidget, notify, …) need no answer
// The owner events that make the attempt's history: one per state change, never one per client request.
const LIFECYCLE: Record<string, true> = { start: true, launch: true, prompt: true, exit: true, cleanup: true, end: true, failed: true, recover: true, continue: true, "journal-full": true };
const JOURNAL_RESERVE = 1 << 20;
const CHUNK = 1 << 16;

function ownerMain(spec: OwnerSpec): void {
	const files = workerFiles(spec.dir);
	const startOf = (pid: number): string | null => run(psStart(pid)).stdout.trim() || null;
	const me: ProcessId = { pid: process.pid, start: startOf(process.pid) };

	// ── one owner per attempt ──────────────────────────────────────────────────────────────
	// The lock appears whole or not at all (link fails when it exists): a reader never sees it empty.
	const lockTmp = `${files.lock}.${me.pid}`;
	try { writeFileSync(lockTmp, `${me.pid} ${me.start}`); linkSync(lockTmp, files.lock); rmSync(lockTmp, { force: true }); } catch {
		rmSync(lockTmp, { force: true });
		let why: string;
		try {
			const holder = readLock(spec.dir);
			const last = readRecord(spec.dir);
			const live = holder ? liveness(holder, run(psStart(holder.pid))) : "unknown";
			why = live === "alive" ? `is owned by live owner ${holder?.pid}`
				: live === "unknown" ? `is held by ${holder ? `owner ${holder.pid}, whose liveness is unknown` : "an owner lock that has vanished"}: it needs a person`
				: last?.status === "blocked" ? `is blocked (${last.cleanup?.why.join("; ")}): it needs a person`
				: `lost its owner ${holder?.pid}: recovery is uncertain and needs a person`;
		} catch (e) { why = `has an owner lock or record that can't be read (${errText(e)}): it needs a person`; }
		process.stderr.write(`attempt ${spec.attempt} ${why}; not starting\n`);
		process.exit(3);
	}
	// The socket's folder is the owner's alone; the registry exists from here on, so cleanup can tell a lost registry from an empty one.
	mkdirSync(dirname(spec.socket), { recursive: true, mode: 0o700 });
	chmodSync(dirname(spec.socket), 0o700);
	appendFileSync(files.services, "");

	const clients = new Set<Client>();
	const enc = new TextEncoder();
	let seq = 0, journalBytes = 0, journalFull = false;
	// Kept within the caps (the header's Bounded files), and sent at once to each client that is caught up and has room.
	const journal = (o: Frame): Frame => {
		const f = { seq: ++seq, at: now(), ...o };
		const b = enc.encode(`${JSON.stringify(f)}\n`);
		const reserve = typeof o.owner === "string" && LIFECYCLE[o.owner] ? JOURNAL_RESERVE : 0;
		const kept = journalBytes + b.length <= spec.journalCap + reserve;
		if (kept) { appendFileSync(files.journal, b); journalBytes += b.length; } else record.dropped.journal += b.length;
		for (const c of clients) {
			if (c.data.cursor === f.seq - 1 && c.data.queued + b.length <= half) { push(c, b); c.data.cursor = f.seq; c.data.pos = c.data.end = journalBytes; }
			else pump(c); // behind, or the frame doesn't fit whole: from the journal in pieces, or a gap
		}
		if (!kept && !journalFull) { journalFull = true; journal({ owner: "journal-full", journalCap: spec.journalCap }); }
		return f;
	};
	const record: OwnerRecord & { dropped: { stderr: number; journal: number } } = { attempt: spec.attempt, owner: me, socket: spec.socket, launches: [], status: "starting", outcome: null, cleanup: null, dropped: { stderr: 0, journal: 0 } };
	const save = (): void => writeJson(files.record, record);

	// ── omp ────────────────────────────────────────────────────────────────────────────────
	let omp: Omp | null = null, turn: string | null = null, hbTimer: ReturnType<typeof setInterval> | undefined, lingerTimer: ReturnType<typeof setTimeout> | undefined, n = 0;
	const pendingUi = new Map<string, PendingUi>(); // dialog extension_ui_request id still unanswered (an approval's title and options, which a client's choice must be one of)
	const gate: Gate = {
		pending: pendingUi, reserved: new Map(),
		launch: () => (omp && omp.exitCode === null ? { index: record.launches.length - 1, sink: omp.stdin } : null),
		generation: () => { const g = readReported(spec.env.ROUNDHOUSE_STATE)?.generation; return typeof g === "string" ? g : null; },
	};
	const tools = new Set<unknown>(); // tool calls started and not ended
	const send = (frame: unknown): boolean => { try { omp?.stdin.write(`${JSON.stringify(frame)}\n`); void omp?.stdin.flush(); return true; } catch { return false; } };

	// omp's stdout: newline-JSON frames, the heartbeat's answers dropped as noise.
	async function readFrames(p: Omp): Promise<void> {
		const dec = new TextDecoder();
		let buf = "";
		for await (const c of p.stdout) {
			buf += dec.decode(c, { stream: true });
			for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
				const line = buf.slice(0, i);
				buf = buf.slice(i + 1);
				let f: unknown;
				try { f = JSON.parse(line); } catch { continue; }
				if (!isRecord(f) || (typeof f.id === "string" && f.id.startsWith("hb-"))) continue;
				observe(f);
				journal({ omp: f });
			}
		}
	}
	// omp's stderr: kept up to spec.stderrCap bytes, the rest counted. It is always drained so omp never blocks on a full pipe.
	async function keepStderr(p: Omp, index: number): Promise<void> {
		const fd = openSync(files.stderr(index), "w");
		let kept = 0;
		try {
			for await (const c of p.stderr) {
				const take = Math.min(c.length, Math.max(0, spec.stderrCap - kept));
				if (take) { writeSync(fd, c, 0, take); kept += take; }
				record.dropped.stderr += c.length - take;
			}
		} finally { closeSync(fd); }
	}

	function launch(resume: boolean): void {
		const index = record.launches.length;
		// Saved before the spawn: from here omp may run, so an owner that dies before it records the launch leaves a record
		// saying it may have started one (the host reads that as uncertain, never as a launch that never happened).
		save();
		let p: Omp;
		try {
			// The loop's environment is the owner's own (inherited); the spec adds only the launch overlay.
			p = Bun.spawn([...spec.argv, ...(resume ? spec.resume : spec.start)], { cwd: spec.cwd, env: { ...process.env, ...spec.env, [SERVICES_VAR]: files.services }, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
		} catch (e) { // omp never ran: nothing of the attempt exists to clean up
			record.failed = `omp couldn't be started: ${errText(e)}`;
			record.status = "failed"; save();
			journal({ owner: "failed", why: record.failed });
			return finish();
		}
		omp = p;
		const l: OwnerLaunch = { pid: p.pid, start: startOf(p.pid), resume, at: now(), exit: null };
		record.launches.push(l); record.status = resume ? "reopened" : "running"; save();
		journal({ owner: "launch", omp: { pid: l.pid, start: l.start }, resume });
		// A frame omp wrote just before exiting (its prompt_result) decides whether the exit was in a turn, so the pipes get a
		// moment to drain first; but a child that inherited them can hold them open forever, so the exit never waits for EOF.
		const reads = Promise.all([readFrames(p), keepStderr(p, index)]).catch(() => {});
		void p.exited.then(async () => { await Promise.race([reads, Bun.sleep(300)]); await exited(l, p.exitCode, typeof p.signalCode === "string" ? p.signalCode : null); });
		clearInterval(hbTimer);
		hbTimer = setInterval(() => send({ id: `hb-${++n}`, type: "get_state" }), spec.heartbeatMs);
	}

	function observe(f: Frame): void {
		if (f.type === "ready" && !record.launches.at(-1)?.resume && !record.prompted) {
			record.prompted = true; turn = "p1"; save();
			journal({ owner: "prompt", id: turn });
			send({ id: turn, type: "prompt", message: spec.prompt });
		}
		if (f.type === "prompt_result") turn = null;
		if (f.type === "tool_execution_start") tools.add(f.toolCallId);
		if (f.type === "tool_execution_end") tools.delete(f.toolCallId);
		if (f.type === "extension_ui_request" && f.method === "cancel") { pendingUi.delete(String(f.targetId)); gate.reserved.delete(String(f.targetId)); }
		else if (f.type === "extension_ui_request" && typeof f.id === "string" && typeof f.method === "string" && DIALOGS[f.method]) {
			const options = Array.isArray(f.options) && f.options.every((o) => typeof o === "string") ? f.options.map(String) : undefined;
			pendingUi.set(f.id, { approval: !!f.approval, method: f.method, ...(typeof f.title === "string" && { title: f.title }), ...(options && { options }) });
		}
	}

	async function exited(l: OwnerLaunch, code: number | null, signal: string | null): Promise<void> {
		clearInterval(hbTimer);
		l.exit = { code, signal, at: now(), inTurn: turn !== null, toolsRunning: tools.size };
		const uncertain = turn !== null || tools.size > 0 || code !== 0;
		journal({ owner: "exit", code, signal, uncertain });
		turn = null; tools.clear(); pendingUi.clear(); gate.reserved.clear();
		if (!uncertain) { record.status = "finished"; save(); return finish(); }
		record.status = "interrupted"; record.outcome = "uncertain"; save();
		const first = record.launches[0];
		let c: Cleanup;
		try { c = await attribution.cleanup(first ? Date.parse(first.at) : Date.now()); } catch (e) {
			c = { at: now(), killed: [], survivors: [], suspects: [], services: [], errors: [`cleanup failed: ${errText(e)}`], why: [`cleanup failed (${errText(e)}): what the attempt left running is unknown; check by hand`], proven: false };
		}
		record.cleanup = c;
		record.status = c.proven ? "replaceable" : "blocked"; save();
		journal({ owner: "cleanup", ...c });
		lingerTimer = setTimeout(finish, spec.lingerMs);
	}

	// ── the attempt's processes (cleanup.ts) ───────────────────────────────────────────────
	const attribution = makeCleanup({
		me, uid: process.getuid?.() ?? -1, cwd: spec.cwd, helper: spec.helper, registry: files.services, run,
		kill: (pid) => { process.kill(pid, "SIGKILL"); }, readFile: (f) => readFileSync(f, "utf8"),
		ompPid: () => (omp && omp.exitCode === null ? omp.pid : null), sleep: (ms) => Bun.sleep(ms), now: Date.now,
	});
	// A failed scan keeps the last complete sample: an empty list written in its place would claim the attempt had no processes.
	const sample = (): void => { const o = attribution.owned(); if (o.error === undefined) writeJson(files.lineage, { at: now(), owner: me, processes: o.mine, services: o.kept }); };
	const sampler = setInterval(sample, spec.sampleMs);

	function finish(): void {
		clearInterval(sampler); clearInterval(hbTimer); clearTimeout(lingerTimer);
		// The end is on disk before the lock goes: a reader that finds no lock always finds the record ended.
		record.ended = now(); save();
		if (record.status !== "blocked") rmSync(files.lock, { force: true }); // blocked keeps the attempt claimed for a person
		journal({ owner: "end", status: record.status });
		// No new client; each one gets what is queued for it and is closed once it has the end. Whoever is still behind
		// when the owner exits reads the rest from the journal (worker follow does).
		ending = true; server.stop(); rmSync(spec.socket, { force: true });
		for (const c of clients) endIfDone(c);
		setTimeout(() => process.exit(0), 100);
	}

	// ── clients ────────────────────────────────────────────────────────────────────────────
	// A socket write takes what fits and drops the rest: queue it, and flush again on drain.
	function flush(s: Client): void {
		const d = s.data;
		while (d.q.length) {
			const head = d.q[0]!, w = s.write(head);
			if (w <= 0) return;
			d.queued -= w;
			if (w < head.length) { d.q[0] = head.subarray(w); return; }
			d.q.shift();
		}
	}
	function push(s: Client, b: Uint8Array): void { const d = s.data; d.q.push(b); d.queued += b.length; d.peak = Math.max(d.peak, d.queued + d.heldBytes); flush(s); }
	let ending = false;
	function endIfDone(s: Client): void { if (ending && s.data.queued === 0 && s.data.cursor === seq) s.end(); }
	// Frames take at most half of clientCap: the other half is the replies'.
	const half = Math.floor(spec.clientCap / 2), scan = Buffer.alloc(CHUNK);
	// Feeds a client that is behind, or part way through a frame, from journal.jsonl in pieces that fit its room; past the
	// file's end it is caught up, and what the journal didn't keep on the way is a gap frame.
	function pump(s: Client): void {
		const d = s.data;
		const gap = (next: number): boolean => {
			const b = enc.encode(`${JSON.stringify(gapFrame(d.cursor, next))}\n`);
			if (d.queued + b.length > half) return false;
			push(s, b); d.cursor = next - 1;
			return true;
		};
		let fd: number | null = null;
		try {
			while (d.cursor < seq && d.queued < half) {
				if (d.pos < d.end) { // the next piece of the line being sent
					const piece = Buffer.alloc(Math.min(CHUNK, d.end - d.pos, half - d.queued));
					const got = readSync((fd ??= openSync(files.journal, "r")), piece, 0, piece.length, d.pos);
					if (!got) return;
					d.pos += got;
					push(s, piece.subarray(0, got));
					if (d.pos === d.end) { d.cursor = d.line; while (d.held.length) { const b = d.held.shift()!; d.heldBytes -= b.length; push(s, b); } } // moved, not counted twice
					continue;
				}
				if (d.pos >= journalBytes) { gap(seq + 1); return; }
				fd ??= openSync(files.journal, "r");
				let at = d.pos, got = readSync(fd, scan, 0, Math.min(CHUNK, journalBytes - at), at);
				const n = Number(/^\{"seq":(\d+)/.exec(scan.subarray(0, Math.min(got, 32)).toString())?.[1]);
				if (n > d.cursor + 1 && !gap(n)) return;
				// The line's end, found a chunk at a time: a line is never held whole.
				let nl = scan.subarray(0, got).indexOf(10);
				while (nl < 0 && got > 0 && at + got < journalBytes) { at += got; got = readSync(fd, scan, 0, Math.min(CHUNK, journalBytes - at), at); nl = scan.subarray(0, got).indexOf(10); }
				const end = nl < 0 ? journalBytes : at + nl + 1;
				if (n > d.cursor) { d.end = end; d.line = n; } else d.pos = d.end = end;
			}
		} finally { if (fd !== null) closeSync(fd); }
	}
	function reply(s: Client, o: Frame): void {
		const d = s.data, b = enc.encode(`${JSON.stringify({ reply: true, ...o })}\n`);
		// Held replies take the half frames don't use, so a frame always has room to progress and queued + held never passes clientCap.
		const inFrame = d.pos < d.end;
		if (d.queued + d.heldBytes + b.length > spec.clientCap || (inFrame && d.heldBytes + b.length > spec.clientCap - half)) { clients.delete(s); s.terminate(); return; } // it sends and never reads
		if (inFrame) { d.held.push(b); d.heldBytes += b.length; d.peak = Math.max(d.peak, d.queued + d.heldBytes); } // never inside a frame
		else push(s, b);
	}
	const refuse = (s: Client, op: string, why: string): void => { journal({ owner: "refused", op, why }); reply(s, { op, ok: false, why }); };
	function command(s: Client, m: Frame): void {
		const op = typeof m.op === "string" ? m.op : "";
		if (op === "attach") {
			if (clients.has(s)) return reply(s, { op, ok: false, why: "already attached" });
			if (m.attempt !== spec.attempt) return reply(s, { op, ok: false, why: `this owner runs attempt ${spec.attempt}, not ${String(m.attempt)}` });
			const l = record.launches.at(-1), from = typeof m.from === "number" && m.from > 0 ? m.from : 0;
			reply(s, { op, ok: true, attempt: spec.attempt, owner: me, omp: l && { pid: l.pid, start: l.start }, status: record.status, seq });
			s.data.cursor = Math.min(from, seq); s.data.pos = s.data.end = s.data.cursor === seq ? journalBytes : 0;
			clients.add(s);
			pump(s);
			return;
		}
		if (!clients.has(s)) return reply(s, { op, ok: false, why: "attach first" });
		if (op === "status") return reply(s, { op, ok: true, record, launch: gate.launch()?.index ?? null, pendingUi: [...pendingUi], tools: tools.size, turn, followers: [...clients].map((c) => ({ seq: c.data.cursor, queued: c.data.queued + c.data.heldBytes, peak: c.data.peak })) });
		if (op === "send") {
			const f = isRecord(m.frame) ? m.frame : {};
			void forward(gate, m).then((r) => {
				journal(r.ok ? { owner: "forwarded", frame: f } : r.delivery === "refused" || r.delivery === "stale" ? { owner: "refused", frame: f, why: r.why } : { owner: "undelivered", frame: f, delivery: r.delivery, why: r.why });
				reply(s, { op, ...r });
			});
			return;
		}
		if (op === "recover") {
			const why = refuseRecover(record, m.ack);
			if (why) return refuse(s, op, why);
			clearTimeout(lingerTimer);
			journal({ owner: "recover", by: m.by ?? null });
			launch(true);
			return reply(s, { op, ok: true });
		}
		if (op === "continue") {
			const why = record.status !== "reopened" ? `the attempt is ${record.status}, not reopened` : turn ? "a turn is running" : typeof m.text !== "string" || typeof m.by !== "string" || !m.by ? "an explicit recovery names who decided and what to tell the agent" : null;
			if (why) return refuse(s, op, why);
			turn = `c${++n}`; record.status = "running"; record.outcome = `continued by ${String(m.by)}`; save();
			journal({ owner: "continue", id: turn, by: m.by });
			send({ id: turn, type: "prompt", message: m.text });
			return reply(s, { op, ok: true });
		}
		reply(s, { op, ok: false, why: "unknown op" });
	}
	rmSync(spec.socket, { force: true });
	const server = Bun.listen<ClientData>({
		unix: spec.socket,
		socket: {
			open(s) { s.data = { in: "", dec: new TextDecoder(), q: [], queued: 0, cursor: seq, pos: journalBytes, end: journalBytes, line: 0, held: [], heldBytes: 0, peak: 0 }; },
			data(s, d) {
				s.data.in += s.data.dec.decode(d, { stream: true });
				for (let i = s.data.in.indexOf("\n"); i >= 0; i = s.data.in.indexOf("\n")) {
					const l = s.data.in.slice(0, i);
					s.data.in = s.data.in.slice(i + 1);
					try { const m: unknown = JSON.parse(l); if (isRecord(m)) command(s, m); else reply(s, { ok: false, why: "a command is a JSON object" }); } catch (e) { reply(s, { ok: false, why: errText(e) }); }
				}
			},
			drain(s) { flush(s); pump(s); endIfDone(s); },
			close(s) { clients.delete(s); },
			error(s) { clients.delete(s); },
		},
	});
	for (const sig of ["SIGHUP", "SIGINT", "SIGTERM", "SIGPIPE"] as const) process.on(sig, () => {}); // only SIGKILL ends an owner early: a lost terminal or loop is not its end
	journal({ owner: "start", owner_: me });
	launch(false);
}

if (import.meta.main) {
	const file = process.argv[2];
	let spec: OwnerSpec;
	try {
		if (!file) throw new Error("usage: owner.ts <spec.json>");
		spec = parseSpec(readFileSync(file, "utf8"));
	} catch (e) {
		process.stderr.write(`the owner's spec can't be used: ${errText(e)}\n`);
		process.exit(2);
	}
	ownerMain(spec);
}
