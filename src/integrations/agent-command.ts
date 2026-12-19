// roundhouse agent: a checkout's live sessions, seen and steered from any terminal, with no UI (docs/cli.md#roundhouse-agent).
// An attempt is a run record's run id (`agent list` prints them). Each action goes through its request's own channel and
// nothing else (src/loop/interaction.ts): a steer through the run's inbox, a permission through the headless owner's frame
// gate, a reveal through the Tern host's tab. A live question is answered with `roundhouse answer` (src/issues/answer.ts),
// an issue's Kata hold with `reply`, a guarded-file proposal with `approve`: none of them is done here.
//   agent list [--waiting] [--json]           the sessions the loop runs now: host, state, generation, what waits on you
//   agent show <attempt> [--json]             one session, with each action's command, or why it is unavailable or unsupported
//   agent transcript <attempt> [--follow] [--from N] [--json]
//                                             its omp transcript from byte N (a line boundary); --follow keeps on until the
//                                             session ends. The cursor after each line (--json) and at the end (stderr)
//                                             resumes a follow with nothing printed twice.
//   agent question <attempt> --ask <id> [--generation G] [--json]
//                                             the words and choices of the live question <id> (src/integrations/omp-ask.ts),
//                                             read only while the session asks that very question (an approval is never
//                                             one), from that ask tool call alone; a form it can't read says so
//   agent steer <attempt> [--generation G] [-m <text>]
//                                             a message to the agent, refused while a question or a permission is open
//   agent permission <attempt> --request <id> --allow-once|--allow-session|--deny [--generation G]
//                                             decides one pending tool approval; headless only (rpc-ui names the request)
//   agent open <attempt>                      shows the session's Tern tab in its window; Tern only
// A steer and a permission are bound to the generation (the run of the session's omp) the state file names: --generation
// refuses them when that isn't G, and the inbox line carries it, so a relaunched omp refuses it with a receipt rather than
// take it. A permission carries that generation and the owner's launch it was checked against to the owner, which
// rechecks both, and the request, as it writes (headless/delivery.ts). main(deps) returns the exit code: 0 done (a
// permission: written to omp's input, which hasn't confirmed it), 1 refused, stale, unavailable or unsupported (why on
// stderr, nothing sent), 2 usage, 3 a permission whose delivery is unknown (never sent again).
// Every subcommand takes --checkout <uuid>: refused (1, before anything is read) when this checkout's project id differs.
// An attempt whose run record is gone is read from its log line (show, transcript); nothing is sent to it.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { isObject } from "../config/load.ts";
import { tellSteer } from "../loop/inbox.ts";
import { interactionRefusal } from "../loop/interaction.ts";
import { logRecords } from "../loop/budget.ts";
import { loadRecords, type HandoffRecord, type LogRecord, type RunRecord } from "../loop/records.ts";
import { messageOf, type CliDeps } from "../projects/setup.ts";
import { runCommand } from "../runtime/command.ts";
import { checkoutOf, isUuid, projectState } from "../runtime/project-state.ts";
import { readReported } from "../status/reported.ts";
import { request as ownerRequest } from "./headless/client.ts";
import { readRecord, workerDir } from "./headless/worker.ts";
import { ompMarks } from "./omp-harness.ts";
import { ompSessionsDir } from "./omp.ts";
import { approvalScopes, type ApprovalScope } from "./omp-rpc.ts";
import { ompSessionFile, ompTranscript, transcriptEntries, type TranscriptEntry } from "./omp-usage.ts";
import { askInTranscript, askLines } from "./omp-ask.ts";
import { identifies, inspected, reachesTarget } from "./tern-host.ts";

const USAGE = [
	"usage: roundhouse agent list [--waiting] [--json] [--checkout <uuid>]",
	"       roundhouse agent show <attempt> [--json] [--checkout <uuid>]",
	"       roundhouse agent transcript <attempt> [--follow] [--from N] [--json] [--checkout <uuid>]",
	"       roundhouse agent question <attempt> --ask <id> [--generation G] [--json] [--checkout <uuid>]",
	"       roundhouse agent steer <attempt> [--generation G] [-m <text>] [--checkout <uuid>]",
	"       roundhouse agent permission <attempt> --request <id> --allow-once|--allow-session|--deny [--generation G] [--checkout <uuid>]",
	"       roundhouse agent open <attempt> [--checkout <uuid>]",
].join("\n");
const WAIT = 10_000, POLL = 200, FOLLOW = 500;

export interface AgentDeps extends CliDeps {
	stdin?: { isTTY?: boolean; text: () => Promise<string> };
	now?: () => number;
	sleep?: (ms: number) => Promise<unknown>;
	request?: typeof ownerRequest; // the headless owner's client
	signal?: AbortSignal; // ends a follow (default: Ctrl-C)
}

// An action on a session now: its command, or why not (unsupported: this host never can; else not now).
export type Action = { command: string } | { why: string; unsupported?: true };
export interface PermissionRequest { id: string; title: string | null; options: string[] }
export interface Agent {
	attempt: string; issue: string; title: string; role: string; run: string;
	host: string; instance: string | null; handle: string | null;
	state: string | null; since: string | null; tool: string | null; cost: number | null; generation: string | null;
	question: string | null; permission: boolean; requests?: PermissionRequest[];
	transcript: string | null;
	handoff: { message: string | null; blocker: string | null; status: string | null; commit: string | null } | null; // null until finalize records it
	actions: { transcript: Action; steer: Action; answer: Action; permission: Action; reveal: Action };
}

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const handoffOf = (h: Partial<HandoffRecord> | undefined): Agent["handoff"] =>
	h ? { message: str(h.message), blocker: str(h.blocker), status: str(h.status), commit: str(h.commit) } : null;
const hostOf = (rec: RunRecord): string => rec.attempt?.host ?? "tern"; // a record from before attempts ran in a Tern tab
const inboxOf = (rec: RunRecord): string | null => (rec.inboxFile && existsSync(rec.inboxFile) ? rec.inboxFile : null);

// What the session is now, from its record and the state file its extension writes; requests: the headless owner's
// pending approvals, when asked.
export function agentOf(rec: RunRecord, sessions: string, requests?: PermissionRequest[]): Agent {
	const rep = readReported(rec.stateFile), host = hostOf(rec), id = rec.runId;
	const question = rep?.state === "waiting_input" && isObject(rep.ask) ? str(rep.ask.id) : null;
	const permission = rep?.state === "waiting_approval", generation = str(rep?.generation);
	const transcript = ompTranscript(rec, sessions), inbox = inboxOf(rec), g = generation ? ` --generation ${generation}` : "";
	const ended = { why: "its session has ended" };
	const asked = requests?.[0], offered = asked && approvalScopes(asked.options);
	return {
		attempt: id, issue: rec.id, title: rec.title ?? "", role: rec.role, run: rec.state,
		host, instance: rec.attempt?.instance ?? null, handle: rec.tab ?? null,
		state: rep?.state ?? null, since: rep?.since ?? null, tool: rep?.tool?.name ?? null, cost: rep?.cost ?? null, generation,
		question, permission, ...(requests && { requests }),
		transcript,
		handoff: handoffOf(rec.handoff),
		actions: {
			transcript: transcript ? { command: `roundhouse agent transcript ${id} --follow` } : { why: "it has no transcript yet" },
			steer: !inbox ? ended : !rep ? { why: "it hasn't reported its state yet" }
				: permission ? { why: "a permission is pending: decide it first" }
				: question ? { why: "it is asking a question: answer it, a message isn't an answer" }
				: { command: `roundhouse agent steer ${id}${g} -m <text>` },
			answer: !inbox ? ended : question ? { command: `roundhouse answer ${id} --ask ${question}${g} -m <text>` } : { why: "it isn't asking a question" },
			permission: host !== "headless" ? { why: "its tool approvals are decided in its Tern tab (roundhouse agent open)", unsupported: true }
				: !permission ? { why: "no permission is pending" }
				: asked && !offered ? { why: `request ${asked.id}'s options aren't a form whose scope is known, so none is chosen for it` }
				: { command: `roundhouse agent permission ${id} --request ${asked?.id ?? "<request>"}${g} ${(["allow-once", "allow-session", "deny"] as const).filter((c) => !offered || offered.has(c)).map((c) => `--${c}`).join("|")}` },
			reveal: host !== "tern" ? { why: "a headless session has no native view: read its transcript", unsupported: true }
				: !rec.tab ? { why: "it has no tab yet" } : rec.state === "done" ? ended : { command: `roundhouse agent open ${id}` },
		},
	};
}

// The headless owner's running launch and pending approvals for rec (requests [] when none), or null when the owner can't be asked.
async function pendingRequests(rec: RunRecord, stateDir: string, request: typeof ownerRequest): Promise<{ launch: number | null; requests: PermissionRequest[] } | null> {
	if (!rec.tab) return null;
	try {
		const owner = readRecord(workerDir(stateDir, rec.tab));
		if (!owner) return null;
		const r = await request(owner.socket, rec.tab, { op: "status" }, 5_000);
		if (r.ok !== true || !Array.isArray(r.pendingUi)) return null;
		const requests = r.pendingUi.flatMap((p: unknown): PermissionRequest[] => {
			const [id, u] = Array.isArray(p) ? p : [];
			return typeof id === "string" && isObject(u) && u.approval === true
				? [{ id, title: str(u.title), options: Array.isArray(u.options) ? u.options.filter((o): o is string => typeof o === "string") : [] }] : [];
		});
		return { launch: typeof r.launch === "number" ? r.launch : null, requests };
	} catch { return null; }
}

// An attempt whose run record is gone: what its log line kept. Nothing live is known, so no action but the transcript.
function finishedAgent(l: LogRecord, attempt: string, transcript: string | null): Agent {
	const ended = { why: "its session has ended" }, host = l.host ?? "unknown";
	return {
		attempt, issue: l.id ?? "", title: l.title ?? "", role: l.role ?? "", run: "done",
		host, instance: null, handle: null, state: null, since: null, tool: null,
		cost: typeof l.omp?.cost === "number" ? l.omp.cost : null, generation: null,
		question: null, permission: false, transcript, handoff: handoffOf(l.handoff),
		actions: {
			transcript: transcript ? { command: `roundhouse agent transcript ${attempt}` } : { why: "it has no transcript" },
			steer: ended, answer: ended,
			permission: host === "headless" ? ended : { why: "its tool approvals are decided in its Tern tab (roundhouse agent open)", unsupported: true },
			reveal: host === "tern" ? ended : { why: "a headless session has no native view: read its transcript", unsupported: true },
		},
	};
}

function agentText(a: Agent): string[] {
	const line = (...parts: (string | null | false)[]) => parts.filter(Boolean).join(" · ");
	return [
		`${a.attempt}  ${a.issue}${a.title ? ` · ${a.title}` : ""}`,
		`  ${line(a.role, `run ${a.run}`, `host ${a.host}${a.instance ? ` (${a.instance})` : ""}`, a.handle && `handle ${a.handle}`)}`,
		`  ${line(`state ${a.state ?? "unknown"}${a.since ? ` since ${a.since}` : ""}`, a.tool && `tool ${a.tool}`, a.cost !== null && `$${a.cost.toFixed(2)}`, a.generation && `generation ${a.generation}`)}`,
		...(a.question ? [`  question ${a.question}`] : []),
		...(a.handoff?.message ? [`  handoff: ${a.handoff.message}${a.handoff.blocker ? ` · blocker ${a.handoff.blocker}` : ""}`] : []),
		...(a.permission ? [`  permission pending${a.requests ? "" : " (its request isn't named here)"}`] : []),
		...(a.requests ?? []).map((r) => `  request ${r.id}${r.title ? `: ${r.title.split("\n").join(" · ")}` : ""}${r.options.length ? ` [${r.options.join(" | ")}]` : ""}`),
		...Object.entries(a.actions).map(([k, v]) => `  ${k}: ${"command" in v ? v.command : `${v.unsupported ? "unsupported" : "unavailable"}: ${v.why}`}`),
	];
}

const entryText = (e: TranscriptEntry): string => {
	const at = e.at ? `${e.at.slice(11, 19)} ` : "";
	if (e.kind === "tool") return `${at}→ ${e.name}${e.target ? ` ${e.target}` : ""}`;
	if (e.kind === "result") return `${at}← ${e.name ?? "tool"} ${e.ok ? "ok" : `failed: ${e.note}`}`;
	return `${at}${e.kind === "user" ? "user" : "agent"}: ${e.text.trimEnd().split("\n").join("\n    ")}`;
};

export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, stdout = console.log, stderr = console.error, stdin = { isTTY: process.stdin.isTTY, text: () => Bun.stdin.text() }, now = Date.now, sleep = (ms: number) => Bun.sleep(ms), request = ownerRequest, signal }: AgentDeps): Promise<number> {
	const [, sub, ...rest] = argv;
	const bad = (why?: string) => { stderr(why ? `${USAGE}\n${why}` : USAGE); return 2; };
	if (sub === "--help" || sub === "-h") { stdout(USAGE); return 0; }
	// flags: the ones each subcommand takes, with or without a value
	const takes: Record<string, { flags: string[]; values: string[]; attempt: boolean }> = {
		list: { flags: ["--waiting", "--json"], values: ["--checkout"], attempt: false },
		show: { flags: ["--json"], values: ["--checkout"], attempt: true },
		transcript: { flags: ["--follow", "--json"], values: ["--from", "--checkout"], attempt: true },
		question: { flags: ["--json"], values: ["--ask", "--generation", "--checkout"], attempt: true },
		steer: { flags: [], values: ["--generation", "-m", "--checkout"], attempt: true },
		permission: { flags: ["--allow-once", "--allow-session", "--deny"], values: ["--request", "--generation", "--checkout"], attempt: true },
		open: { flags: [], values: ["--checkout"], attempt: true },
	};
	const spec = sub === undefined ? undefined : takes[sub];
	if (!spec) return bad();
	const flags = new Set<string>(), values = new Map<string, string>();
	let attempt: string | null = null;
	for (let i = 0; i < rest.length; i++) {
		const a = rest[i];
		if (spec.flags.includes(a) && !flags.has(a)) flags.add(a);
		else if (spec.values.includes(a) && !values.has(a) && rest[i + 1] !== undefined) values.set(a, rest[++i]);
		else if (spec.attempt && attempt === null && !a.startsWith("-")) attempt = a;
		else return bad();
	}
	if (spec.attempt && !attempt) return bad();
	const json = flags.has("--json"), generation = values.get("--generation") ?? null, wanted = values.get("--checkout") ?? null;
	if (wanted !== null && !isUuid(wanted)) return bad("--checkout takes the checkout's uuid, a lowercase UUID.");

	const checkout = await checkoutOf(run, cwd, env);
	if (!checkout) { stderr("roundhouse agent runs inside a git repository."); return 1; }
	const s = await projectState(checkout, { env, run });
	if (!s.ok) { stderr(`${s.why}. ${s.next}`); return 1; }
	if (wanted !== null && s.id !== wanted) { stderr(`${s.root} is project ${s.id} now, not ${wanted}: its checkout moved or was replaced. Nothing was read or sent.`); return 1; }
	const sessions = ompSessionsDir(env);
	const records = () => loadRecords(join(s.dir, "runs")).records;

	if (sub === "list") {
		const agents = records().filter((r) => r.state !== "done").map((r) => agentOf(r, sessions))
			.filter((a) => !flags.has("--waiting") || a.question !== null || a.permission);
		if (json) stdout(JSON.stringify(agents));
		else if (!agents.length) stdout(flags.has("--waiting") ? "No agent is waiting on you." : "No agent is running.");
		else for (const a of agents) stdout([a.attempt, a.issue, a.role, a.host, a.state ?? "unknown", a.question ? `asks ${a.question}` : a.permission ? "permission pending" : ""].filter(Boolean).join("  "));
		return 0;
	}

	const rec = records().find((r) => r.runId === attempt);
	// A finished attempt has no run record: its log line, and its omp transcript found by session id, are all that is left.
	const fin = rec ? undefined : logRecords(join(s.dir, "log.jsonl")).findLast((r) => r.runId === attempt);
	if (!rec && !fin) { stderr(`No session ${attempt} in this project: roundhouse agent list names them.`); return 1; }
	const issue = rec?.id ?? fin?.id ?? "";
	const who = `${issue}'s agent`;
	const finFile = fin?.omp?.session ? ompSessionFile(fin.omp.session, sessions) : null;
	const current = rec ? str(readReported(rec.stateFile)?.generation) : null;
	const relaunched = generation !== null && generation !== current
		? `${issue}'s omp ${current ? `was relaunched (generation ${current} now, not ${generation})` : "doesn't report its generation"}: look at it again. Nothing was sent.` : null;

	if (sub === "show") {
		let a: Agent;
		if (rec) {
			const live = hostOf(rec) === "headless" && rec.state !== "done" ? await pendingRequests(rec, s.dir, request) : null;
			a = agentOf(rec, sessions, live?.requests);
		} else a = finishedAgent(fin ?? {}, attempt ?? "", finFile);
		if (json) stdout(JSON.stringify(a)); else for (const l of agentText(a)) stdout(l);
		return 0;
	}

	if (sub === "transcript") {
		const fromText = values.get("--from");
		let offset = fromText === undefined ? 0 : Number(fromText);
		if (!Number.isSafeInteger(offset) || offset < 0) return bad("--from takes a byte offset, 0 or more.");
		const follow = flags.has("--follow");
		let stop = signal;
		let unhook = () => {};
		if (follow && !stop) { const c = new AbortController(); const on = () => c.abort(); process.once("SIGINT", on); unhook = () => process.off("SIGINT", on); stop = c.signal; }
		const { promise: stopped, resolve: halt } = Promise.withResolvers<void>();
		if (stop?.aborted) halt(); else stop?.addEventListener("abort", () => halt(), { once: true });
		let checked = offset === 0;
		// The complete lines past offset, printed; false when offset isn't one of this file's line boundaries.
		const drain = async (file: string): Promise<boolean> => {
			const f = Bun.file(file);
			if (!checked) {
				const before = await f.slice(offset - 1, offset).bytes().catch(() => new Uint8Array());
				if (before[0] !== 10) return false;
				checked = true;
			}
			const bytes = await f.slice(offset).bytes().catch(() => new Uint8Array());
			const end = bytes.lastIndexOf(10) + 1;
			let at = 0;
			while (at < end) {
				const nl = bytes.indexOf(10, at), line = new TextDecoder().decode(bytes.subarray(at, nl));
				at = nl + 1;
				let e: unknown;
				try { e = JSON.parse(line); } catch { continue; }
				const cursor = offset + at;
				for (const x of transcriptEntries(e)) stdout(json ? JSON.stringify({ cursor, ...x }) : entryText(x));
			}
			offset += end;
			return true;
		};
		try {
			let seen = false;
			while (true) {
				const r = records().find((x) => x.runId === attempt), file = r ? ompTranscript(r, sessions) : finFile;
				if (file) {
					seen = true;
					if (!(await drain(file))) { stderr(`${offset} isn't the end of a line in ${who}'s transcript: resume from a cursor it printed. Nothing was printed.`); return 1; }
				}
				if (!follow || !r || r.state === "done" || stop?.aborted) break;
				await Promise.race([sleep(FOLLOW), stopped]);
			}
			if (!seen) { stderr(`${who} has no transcript yet${follow ? ", and its session has ended" : ""}.`); return 1; }
			stderr(`--from ${offset} continues after this.`);
			return 0;
		} finally { unhook(); }
	}

	if (!rec) { stderr(`${who}'s session has ended; nothing was sent.`); return 1; }
	if (sub === "question") {
		const ask = values.get("--ask");
		if (!ask) return bad("Name the question (--ask): agent show names the one open.");
		// why the session's state doesn't let ask be read now, or null; checked again after the read, which takes a moment
		const refused = () => {
			const rep = readReported(rec.stateFile), open = rep?.state === "waiting_input" && isObject(rep.ask) ? str(rep.ask.id) : null, now = str(rep?.generation);
			if (rec.state === "done") return `${who}'s session has ended.`;
			if (generation !== null && generation !== now) return `${issue}'s omp ${now ? `was relaunched (generation ${now} now, not ${generation})` : "doesn't report its generation"}: its questions are a new run's.`;
			if (rep?.state === "waiting_approval") return `${who} is waiting for a tool approval, not a question: an approval isn't shown as one (${hostOf(rec) === "headless" ? `roundhouse agent show ${rec.runId}` : `decide it in its tab: roundhouse agent open ${rec.runId}`}).`;
			if (!open) return `${who} isn't asking anything now.`;
			return open === ask ? null : `${who} asks something else now (question ${open}): read that one instead.`;
		};
		let why = refused();
		if (why) { stderr(`${why} Nothing was read.`); return 1; }
		const file = ompTranscript(rec, sessions);
		const form = file ? askInTranscript(file, ask) : null;
		if (!form) { stderr(`${who}'s question ${ask} isn't in ${file ? "its transcript yet" : "a transcript roundhouse can read"}, so its words can't be shown: ${hostOf(rec) === "tern" ? `read it in its tab (roundhouse agent open ${rec.runId})` : "try again in a moment"}.`); return 1; }
		why = refused();
		if (why) { stderr(`${why} What was read isn't shown.`); return 1; }
		const g = str(readReported(rec.stateFile)?.generation);
		if (json) stdout(JSON.stringify({ attempt: rec.runId, issue, ask, generation: g, parts: form.parts, why: form.parts ? null : form.why }));
		else {
			if (form.parts) for (const l of askLines(form.parts)) stdout(l.text);
			else stdout(`${who}'s question can't be shown here: ${form.why}. Read it in its ${hostOf(rec) === "tern" ? `tab (roundhouse agent open ${rec.runId})` : `transcript (roundhouse agent transcript ${rec.runId})`}.`);
			stdout(`Answer it: roundhouse answer ${rec.runId} --ask ${ask}${g ? ` --generation ${g}` : ""} -m <text>`);
		}
		return 0;
	}
	if (sub === "steer") {
		let text = values.get("-m") ?? null;
		if (text === null && stdin.isTTY) return bad();
		text ??= await stdin.text();
		if (!/\S/.test(text)) return bad("The message is empty.");
		const inbox = inboxOf(rec), rep = readReported(rec.stateFile);
		if (!inbox || rec.state === "done") { stderr(`${who}'s session has ended; nothing was sent.`); return 1; }
		if (!rep) { stderr(`${who} hasn't reported its state yet, so whether it waits on a question or a permission is unknown. Nothing was sent.`); return 1; }
		if (relaunched) { stderr(relaunched); return 1; }
		const ask = rep.state === "waiting_input" && isObject(rep.ask) ? str(rep.ask.id) : null;
		const why = interactionRefusal({ kind: "steer" }, { questions: ask ? [ask] : [], permissions: rep.state === "waiting_approval" ? [null] : [], hold: null });
		if (why === "approval-pending") { stderr(`${who} is waiting for a tool approval: decide it first (${hostOf(rec) === "headless" ? `roundhouse agent permission ${rec.runId}` : "in its tab: roundhouse agent open " + rec.runId}). Nothing was sent.`); return 1; }
		if (why === "question-open") { stderr(`${who} is asking a question: answer it with roundhouse answer ${rec.runId} --ask ${ask}; a message isn't an answer. Nothing was sent.`); return 1; }
		const id = crypto.randomUUID();
		if (!tellSteer(inbox, { id, text, ...(current && { generation: current }) }, now())) { stderr(`${who}'s session has ended; nothing was sent.`); return 1; }
		const until = now() + WAIT;
		while (true) {
			const got = (await Bun.file(`${inbox}.answers`).text().catch(() => "")).split("\n").map((l) => { try { const r: unknown = JSON.parse(l); return isObject(r) ? r : null; } catch { return null; } }).find((r) => r?.id === id);
			if (got?.ok) { stdout(`Sent to ${who}.`); return 0; }
			if (got) { stderr(`${who} didn't take the message: ${String(got.why)}.`); return 1; }
			if (now() > until) { stdout(`Queued for ${who}: no receipt within 10 s. It goes to this run of its omp only, once no question or approval is open; its transcript shows it arrive.`); return 0; }
			await sleep(POLL);
		}
	}

	if (sub === "permission") {
		const choices = (["--allow-once", "--allow-session", "--deny"] as const).filter((c) => flags.has(c));
		const req = values.get("--request");
		if (choices.length !== 1 || !req) return bad("Name the request (--request) and one of --allow-once, --allow-session or --deny.");
		const choice = choices[0].slice(2) as ApprovalScope;
		if (hostOf(rec) !== "headless") { stderr(`${who} runs in a Tern tab, whose tool approvals are decided there: roundhouse agent open ${rec.runId}. Nothing was sent.`); return 1; }
		if (rec.state === "done") { stderr(`${who}'s session has ended; nothing was sent.`); return 1; }
		if (relaunched) { stderr(relaunched); return 1; }
		const pending = await pendingRequests(rec, s.dir, request);
		if (pending === null) { stderr(`${who}'s worker owner can't be asked (roundhouse worker show ${rec.tab ?? ""}). Nothing was sent.`); return 1; }
		const r = pending.requests.find((p) => p.id === req);
		if (!r) { stderr(`Request ${req} isn't pending for ${who} now (decided, cancelled, a question rather than an approval, or its omp was relaunched). Nothing was sent.`); return 1; }
		const offered = approvalScopes(r.options), value = offered?.get(choice) ?? null, list = r.options.map((o) => JSON.stringify(o)).join(", ");
		if (!offered) { stderr(`Request ${req}'s options ${list ? `(${list}) aren't a form whose scope is known` : "are missing"}, so none is chosen for it: a label's wording is no proof of what it grants. Nothing was sent.`); return 1; }
		if (value === null) { stderr(`Request ${req} offers no ${choice} option (it offers ${list}). Nothing was sent.`); return 1; }
		// omp relaunched while the owner was asked: the request read belongs to a run this decision wasn't checked against
		const after = str(readReported(rec.stateFile)?.generation);
		if (after !== current) { stderr(`${rec.id}'s omp was relaunched while it was asked (generation ${after ?? "unknown"} now, not ${current ?? "unknown"}): look at it again. Nothing was sent.`); return 1; }
		try {
			const owner = readRecord(workerDir(s.dir, rec.tab ?? ""));
			const msg = { op: "send", ...(pending.launch !== null && { launch: pending.launch }), ...(current && { generation: current }), frame: { type: "extension_ui_response", id: req, value } };
			const got = owner ? await request(owner.socket, rec.tab ?? "", msg) : { ok: false, why: "its owner has no record" };
			const why = String(got.why);
			if (got.ok === true) { stdout(`${value}: written to ${who}'s input (omp hasn't confirmed it yet).`); return 0; }
			if (got.delivery === "unknown") { stderr(`${who}'s owner wrote it, but ${why}. Look at it again: roundhouse agent show ${rec.runId}.`); return 3; }
			stderr(got.delivery === "stale" ? `${rec.id}'s omp changed before the decision was written: ${why}. Look at it again. Nothing was sent.`
				: got.delivery === "failed" ? `${who}'s owner couldn't write it: ${why}. Nothing was sent.`
				: `${who}'s owner refused it: ${why}. Nothing was sent.`);
		} catch (e) { stderr(`${who}'s worker owner can't be asked (${messageOf(e)}): whether it got the decision is unknown.`); return 3; }
		return 1;
	}

	// open: the Tern host's tab, on the window key and daemon its loop launched it on (Attempt.target), shown only once
	// the tab proves it is the attempt's (identifies, as the loop's recovery does). Where the target can't be proven the
	// one reached (a daemon socket named on one side only, or a record from before targets, whose display name
	// `<session> (window K)` a project's own name can end in: its tab is on window K or the first, on any daemon), only
	// the launch token is proof. A record from before launch tokens has its tab id alone, which a shell can reuse.
	if (hostOf(rec) !== "tern") { stderr(`${who} runs headless, with no native view: read it with roundhouse agent transcript ${rec.runId} --follow.`); return 1; }
	if (!rec.tab || rec.state === "done") { stderr(`${who} has no tab ${rec.tab ? "now: its session has ended" : "yet"}.`); return 1; }
	const at = rec.attempt;
	if (!at?.launchToken) { stderr(`${who}'s run is from before launch tokens, so nothing can show tab ${rec.tab} is still its session. Nothing was shown: look for it in Tern yourself.`); return 1; }
	const { window: tw, daemon: td } = at.target ?? {};
	const targeted = typeof tw === "string" && (typeof td === "string" || td === null);
	const callEnv = targeted && typeof td === "string" ? { ...env, TERN_DAEMON_SOCKET: td } : env; // tern-host's daemon: TERN_DAEMON_SOCKET first
	const daemon = callEnv.TERN_DAEMON_SOCKET || callEnv.TERN_PANE_SOCKET || null;
	const suffix = /.*\(window (.*)\)$/.exec(at.instance)?.[1];
	const keys = targeted ? [tw] : [...new Set([suffix ?? "", ""])];
	const unproven = targeted ? "its loop's Tern daemon and the one reached here can't be told the same (a socket is named on one side only)" : "its run was recorded before roundhouse saved its Tern target";
	let refusal: string | null = null; // the first key's reason, said when no key shows the tab as the run's
	for (const key of keys) {
		const W = ["--window", key], where = key ? `Tern window ${key}` : "Tern's first window";
		const tern = async (cmd: string[]) => { try { return await run(["tern", ...cmd, ...W], { env: callEnv, timeout: 15_000 }); } catch (e) { return { code: 127, out: "", err: messageOf(e), signal: null, timedOut: false }; } };
		const fault = (r: { out: string; err: string; code: number }) => {
			const t = `${r.err}\n${r.out}`;
			return /no Tern is running/.test(t) ? "Tern isn't running, so nothing can show it"
				: /no window has key/.test(t) ? `no ${where} is open: open it, then try again (the agent runs on)`
				: /no block is called/.test(t) ? "its tab is gone"
				: r.code === 127 ? "tern can't be run here" : (t.trim().split("\n")[0] || `tern exited ${r.code}`);
		};
		const inspect = await tern(["inspect", "--json"]);
		if (inspect.code !== 0) { refusal ??= `${who}'s tab can't be shown: ${fault(inspect)}.`; continue; }
		let block;
		try { block = inspected(inspect.out).blocks.find((b) => b.id === rec.tab); } catch (e) { refusal ??= `${who}'s tab can't be shown: ${messageOf(e)}.`; continue; }
		if (!block) { refusal ??= `${who}'s tab ${rec.tab} isn't in ${where}: it is in another window, or gone.`; continue; }
		const sure = reachesTarget(key, daemon, at) === true;
		if (!identifies(block.command, { token: at.launchToken, marks: sure ? ompMarks(rec) : [] })) {
			refusal ??= sure || block.token !== null ? `Tab ${rec.tab} runs something else now, not ${who}. Nothing was shown.`
				: `Tab ${rec.tab} in ${where} doesn't show ${who}'s launch token, and ${unproven}, so it can't be told from a shell or another program there. Nothing was shown.`;
			continue;
		}
		if (block.session === null) { stderr(`${who} is parked (in no tab): Tern's CLI can't reveal a parked block. Show it from ${where}'s Roundhouse block (Show tab).`); return 1; }
		const focus = await tern(["focus", rec.tab]);
		if (focus.code !== 0) { stderr(`${who}'s tab can't be shown: ${fault(focus)}.`); return 1; }
		stdout(`Showing ${who} in ${where} (session ${block.session}, tab ${rec.tab}).`);
		return 0;
	}
	stderr(refusal ?? `${who}'s tab can't be shown.`);
	return 1;
}
