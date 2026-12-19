// What the Project page reads and edits, by running the same CLI the Tern block does in the project's checkout, through an
// injected RunCommand: `roundhouse issue …` (src/issues/issue.ts) for the inspector, and for the Queue, Runs and Needs
// you `run --issue|--epic`, `--run <id>`, `--boost`, `reply`, `approve` and `answer`, each carrying the token its dialog was opened
// on (a Run's revision and the loop's owner, the boost's plan, a question's hold, a proposal's digest), so the command's
// own check refuses what changed since it was shown. Nothing here is OpenTUI.
// - A session's details, transcript, steer, permission, reveal and the waiting list are `roundhouse agent …`
//   (src/integrations/agent-command.ts): a steer always carries the generation shown, a permission the request and
//   generation shown, so a relaunched omp or a request decided since is refused by the command, nothing sent. A transcript is read
//   from a cursor (--from) the last read ended at, so nothing is shown twice.
// - `unblock` and `plan` (guided) run in the foreground on this terminal, handed to them by the app (./app.ts suspends its
//   renderer first).
// - Every command carries the project's id (`issue --project <id>`, the others `--checkout <id>`): the CLI refuses, nothing
//   read, written or claimed, unless the checkout it runs in is that project now, so a path another project took since the
//   view was read never gets its reads, edits, Runs or decisions.
// - checkoutFor says whether the view may name a checkout at all: only a fresh view of a followed project does.
// - A read's JSON is narrowed (outside data is unknown until proven): an answer of the wrong shape is an error result,
//   never a cast. Detail is `issue <id> --json`, Findings `issue <id> findings --json`.
// - An error's text is what the CLI said on stderr (a refusal's sentence), trimmed, else on stdout, else `exit N`.
// - A Run with no loop running makes `roundhouse run` the project's loop, its scheduling off (docs/cli.md): launchDetached
//   starts it in a process group of its own, its output in a file, so quitting the view never stops it.
import { spawn as nodeSpawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunCommand, SpawnFn } from "../../src/runtime/command.ts";
import { isRecord } from "../../src/runtime/files.ts";
import type { ProjectView } from "../../src/views/model.ts";
import type { ApprovalScope } from "../../src/integrations/omp-rpc.ts";
import { agentOf, questionOf, transcriptLine, type AgentInfo, type QuestionRead } from "./agents.ts";
import type { Feed } from "./feeds.ts";

export type Result = { ok: true; message: string } | { ok: false; error: string };
type Read<K extends string, T> = { ok: true } & { [P in K]: T } | { ok: false; error: string };
// done: its exit's result; said: what it has written so far ("" once it ended: done says it then)
export type Launched = { done: Promise<Result>; said: () => string };
export type Launch = (cmd: string[], o: { cwd: string; env: NodeJS.ProcessEnv }) => Launched;
// A command run on this terminal (its stdin, stdout and stderr inherited, in this process group, so Ctrl-C reaches it):
// its exit code, or the signal that ended it. Rejects when it couldn't be started.
export type Handed = { code: number | null; signal: string | null };
export type Hand = (cmd: string[], o: { cwd: string; env: NodeJS.ProcessEnv }) => Promise<Handed>;
export const handOver: Hand = async (cmd, { cwd, env }) => {
	const p = Bun.spawn(cmd, { cwd, env, stdio: ["inherit", "inherit", "inherit"] });
	await p.exited;
	return { code: p.exitCode, signal: p.signalCode === null ? null : String(p.signalCode) };
};

// cmd in a process group of its own (on Windows, none: not detached there), its stdout and stderr in a file, never
// waited on by this process's exit. done settles when it exits: 0 with what it said, else its output as the refusal. A loop
// it became never exits here: said() reads its receipt (the Run line it prints once the Run is its own, src/loop/loop.ts).
export const launchDetached = (spawn: SpawnFn = nodeSpawn): Launch => (cmd, { cwd, env }) => {
	const { promise, resolve } = Promise.withResolvers<Result>();
	const dir = mkdtempSync(join(tmpdir(), "rh-run-")), log = join(dir, "out");
	const fd = openSync(log, "w");
	let ended = false;
	const end = (r: Result) => { ended = true; rmSync(dir, { recursive: true, force: true }); resolve(r); };
	try {
		const child = spawn(cmd[0] ?? "", cmd.slice(1), { cwd, env, detached: process.platform !== "win32", stdio: ["ignore", fd, fd], windowsHide: true });
		child.unref();
		child.on("error", (e) => end({ ok: false, error: e.message }));
		child.on("exit", (code) => {
			let out = "";
			try { out = readFileSync(log, "utf8").trim(); } catch {}
			end(code === 0 ? { ok: true, message: out } : { ok: false, error: out || `exit ${code}` });
		});
	} finally { closeSync(fd); }
	return { done: promise, said: () => { if (ended) return ""; try { return readFileSync(log, "utf8"); } catch { return ""; } } };
};

// owner: the loop the dialog was opened under (--owner: the CLI refuses the Run if another runs now), null when it names no run
export interface RunStart { issue: string; epic: boolean; workers: number; generator: string | null; evaluator: string | null; owner: string | null }
export type RunOp = "pause" | "resume" | "workers" | "stop";

export interface Rel { id: string; title: string | null; open: boolean }
// A child as the Issues list draws a status from it (src/issues/issue.ts childOf).
export interface Child { id: string; title: string | null; closed: boolean; note: string | null; ticket: string | null; activity: string | null; attention: boolean; blockers: number }
export interface Criterion { id: string; title: string | null; state: string; label: string }
export interface Comment { ref: string | null; author: string | null; at: string | null; body: string; reply: { ref: string | null; kind: string; author: string | null; body: string } | null }
// cost, ran and model are null when not recorded: never 0.
export interface Attempt { run: string | null; label: string; outcome: string; running: boolean; ran: number | null; cost: number | null; model: string | null; message: string | null }
export interface History { attempts: Attempt[]; ran: number; cost: number | null; unknownCost: number }
export interface PubEditor { id: string; title: string; parent: boolean; rev: string; own: Record<string, unknown>; inherit: Record<string, unknown>; unfinished: string | null }
export interface Publication { error: string | null; source: string | null; path: string | null; line: string | null; problem: string | null; locked: string | null; editor: PubEditor | null }
export interface Detail {
	id: string; title: string | null; owner: string | null; priority: string | null; labels: string[]; branch: string | null;
	attention: { state: string; message: string | null } | null; closed: { at: string | null; reason: string | null } | null;
	parent: { id: string; title: string | null } | null; children: Child[]; criteria: Criterion[]; blockedBy: Rel[]; blocks: Rel[];
	body: string; comments: Comment[]; history: History | null; publication: Publication | null;
}
export interface Round { round: number; attempt: string; commit: string; result: "passed" | "failed"; reason: string; evidence: string[]; at: string; stale: boolean }
export interface Owner { id: string; kind: "criterion" | "issue"; state: string; error: string | null; rounds: Round[] }
export interface Findings { issue: string; owners: Owner[] }

const str = (v: unknown): v is string => typeof v === "string";
const nstr = (v: unknown): string | null => (str(v) ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
// Every element through f, or null when one is malformed (null in the list is never skipped).
function each<T>(v: unknown, f: (x: Record<string, unknown>) => T | null): T[] | null {
	if (!Array.isArray(v)) return null;
	const out: T[] = [];
	for (const x of v) { const r = isRecord(x) ? f(x) : null; if (r === null) return null; out.push(r); }
	return out;
}
const rel = (x: Record<string, unknown>): Rel | null => (str(x.id) && typeof x.open === "boolean" ? { id: x.id, title: nstr(x.title), open: x.open } : null);
const child = (x: Record<string, unknown>): Child | null => !str(x.id) ? null : {
	id: x.id, title: nstr(x.title), closed: x.closed === true, note: nstr(x.note), ticket: nstr(x.ticket),
	activity: isRecord(x.activity) ? nstr(x.activity.label) : null, attention: x.attention !== undefined && x.attention !== null, blockers: num(x.blockers) ?? 0 };
const criterion = (x: Record<string, unknown>): Criterion | null => (str(x.id) && str(x.state) && str(x.label) ? { id: x.id, title: nstr(x.title), state: x.state, label: x.label } : null);
const comment = (x: Record<string, unknown>): Comment | null => {
	if (!str(x.body)) return null;
	const r = x.reply, reply = isRecord(r) ? { ref: nstr(r.ref), kind: nstr(r.kind) ?? "reply", author: nstr(r.author), body: nstr(r.body) ?? "" } : null;
	return r !== null && r !== undefined && !reply ? null : { ref: nstr(x.ref), author: nstr(x.author), at: nstr(x.at), body: x.body, reply };
};
const attempt = (x: Record<string, unknown>): Attempt | null => (str(x.label) && str(x.outcome) && typeof x.running === "boolean"
	? { run: nstr(x.run), label: x.label, outcome: x.outcome, running: x.running, ran: num(x.ran), cost: num(x.cost), model: nstr(x.model), message: nstr(x.message) } : null);
function history(v: unknown): History | null | undefined {
	if (v === null) return null;
	if (!isRecord(v)) return undefined;
	const attempts = each(v.attempts, attempt);
	return attempts ? { attempts, ran: num(v.ran) ?? 0, cost: num(v.cost), unknownCost: num(v.unknownCost) ?? 0 } : undefined;
}
function editor(v: unknown): PubEditor | null | undefined {
	if (v === null) return null;
	if (!isRecord(v)) return undefined;
	return str(v.id) && str(v.title) && str(v.rev) && isRecord(v.own) && isRecord(v.inherit)
		? { id: v.id, title: v.title, parent: v.parent === true, rev: v.rev, own: v.own, inherit: v.inherit, unfinished: nstr(v.unfinished) } : undefined;
}
function publication(v: unknown): Publication | null | undefined {
	if (v === null) return null;
	if (!isRecord(v)) return undefined;
	const blank = { source: null, path: null, line: null, problem: null, locked: null, editor: null };
	if (str(v.error)) return { ...blank, error: v.error };
	const e = editor(v.editor ?? null);
	return e === undefined ? undefined : { error: null, source: nstr(v.source), path: nstr(v.path), line: nstr(v.line), problem: nstr(v.problem), locked: nstr(v.locked), editor: e };
}

export function detailOf(v: unknown): Detail | null {
	if (!isRecord(v) || !str(v.id) || !str(v.body) || !Array.isArray(v.labels) || !v.labels.every(str)) return null;
	const children = each(v.children, child), criteria = each(v.criteria, criterion), blockedBy = each(v.blockedBy, rel), blocks = each(v.blocks, rel), comments = each(v.comments, comment);
	const h = history(v.history ?? null), p = publication(v.publication ?? null);
	const parent = v.parent === null || v.parent === undefined ? null : isRecord(v.parent) && str(v.parent.id) ? { id: v.parent.id, title: nstr(v.parent.title) } : undefined;
	const a = v.attention, attention = a === null || a === undefined ? null : isRecord(a) && str(a.state) ? { state: a.state, message: nstr(a.message) } : undefined;
	const c = v.closed, closed = c === null || c === undefined ? null : isRecord(c) ? { at: nstr(c.at), reason: nstr(c.reason) } : undefined;
	if (!children || !criteria || !blockedBy || !blocks || !comments || h === undefined || p === undefined || parent === undefined || attention === undefined || closed === undefined) return null;
	const priority = typeof v.priority === "number" ? `p${v.priority}` : nstr(v.priority);
	return { id: v.id, title: nstr(v.title), owner: nstr(v.owner), priority, labels: v.labels, branch: nstr(v.branch), attention, closed, parent, children, criteria, blockedBy, blocks,
		body: v.body, comments, history: h, publication: p };
}

const round = (x: Record<string, unknown>): Round | null => {
	if (!Number.isSafeInteger(x.round) || !str(x.attempt) || !str(x.commit) || !(x.result === "passed" || x.result === "failed") || !str(x.reason) || !str(x.at) || typeof x.stale !== "boolean") return null;
	const evidence = each(x.evidence, (r) => (r.kind === "command" && str(r.command) && num(r.exit) !== null ? `${r.command} (exit ${r.exit})` : r.kind === "attachment" && str(r.name) ? r.name : null));
	return evidence ? { round: x.round as number, attempt: x.attempt, commit: x.commit, result: x.result, reason: x.reason, evidence, at: x.at, stale: x.stale } : null;
};
const owner = (x: Record<string, unknown>): Owner | null => {
	const rounds = each(x.rounds, round);
	return str(x.id) && (x.kind === "criterion" || x.kind === "issue") && str(x.state) && rounds ? { id: x.id, kind: x.kind, state: x.state, error: nstr(x.error), rounds } : null;
};
export function findingsOf(v: unknown): Findings | null {
	if (!isRecord(v) || !str(v.issue)) return null;
	const owners = each(v.owners, owner);
	return owners ? { issue: v.issue, owners } : null;
}

export interface Ops {
	detail(id: string): Promise<Read<"detail", Detail>>;
	findings(id: string): Promise<Read<"findings", Findings>>;
	labels(): Promise<Read<"labels", string[]>>;
	comment(id: string, text: string, reply: string | null): Promise<Result>;
	label(id: string, op: "add" | "rm", name: string): Promise<Result>;
	link(op: "add" | "rm", blocker: string, dependent: string): Promise<Result>;
	// values as the CLI flags take them (autoMerge "true"/"false"), "inherit" to unset
	publication(id: string, rev: string, changes: Partial<Record<"integration" | "publish" | "autoMerge" | "branch", string>>): Promise<Result>;
	runStart(r: RunStart): Launched;
	runControl(run: string, op: RunOp, revision: number, owner: string, workers: number): Promise<Result>;
	// keep: the project's saved slots become to as well (projects set), as the Tern block saves them
	boost(mode: "batch" | "keep", expect: string, plan: string, owner: string, keep: { project: string; to: number } | null): Promise<Result>;
	reply(id: string, text: string, hold: string | null): Promise<Result>;
	approve(id: string, digest: string | null, reject: string | null): Promise<Result>;
	agentShow(attempt: string): Promise<Read<"agent", AgentInfo>>;
	agentWaiting(): Promise<Read<"agents", AgentInfo[]>>;
	// the lines after byte from, and the cursor the next read starts at
	agentTranscript(attempt: string, from: number): Promise<Read<"transcript", { lines: string[]; next: number }>>;
	// the words and choices of live question ask, read only while the session still asks it in that run of its omp
	agentQuestion(attempt: string, ask: string, generation: string | null): Promise<Read<"question", QuestionRead>>;
	agentSteer(attempt: string, generation: string, text: string): Promise<Result>;
	agentPermit(attempt: string, request: string, choice: ApprovalScope, generation: string): Promise<Result>;
	agentOpen(attempt: string): Promise<Result>;
	// a live agent question's answer, to the ask id and omp run shown (always bound: the TUI sends none while it is unknown)
	answer(run: string, ask: string, generation: string, text: string): Promise<Result>;
	// Unblock with agent (target null: every one waiting on a reply) or Plan with agent, on this terminal
	guided(command: "unblock" | "plan", target: string | null): Promise<Handed>;
}

// Where a project's issue commands may run now: the checkout its view names and the id the CLI must find there, or why
// not and the next step. While the feed is down or ended, or the view isn't fresh, its path may be out of date.
export function checkoutFor(feed: Pick<Feed, "state" | "down" | "ended"> | undefined, view: ProjectView | null): { path: string; project: string } | { why: string } {
	const none = "nothing was read or changed";
	if (!feed?.state || feed.ended) return { why: `This project isn't being followed${feed?.ended ? ` (${feed.ended})` : ""}, so where its checkout is now isn't known: ${none}. Open it again to follow it.` };
	if (feed.down) return { why: `The daemon isn't answering, so where this project's checkout is now isn't known: ${none}. Try again once it reconnects.` };
	if (!view) return { why: `This project is no longer registered: ${none}.` };
	if (view.state === "missing") return { why: `Its checkout is missing${view.problem ? ` (${view.problem})` : ""}: ${none}. Point it at where its checkout is now (roundhouse projects set ${view.id} --path <dir>), then try again.` };
	if (view.state !== "fresh") return { why: `This project's view is ${view.state === "stale" ? `stale${view.problem ? ` (${view.problem})` : ""}` : "not read yet"}: ${none}. Try again once it is read afresh.` };
	if (!view.settings.path) return { why: `This project's checkout isn't known: ${none}.` };
	return { path: view.settings.path, project: view.id };
}

const FLAGS = { integration: "--integration", publish: "--publish", autoMerge: "--auto-merge", branch: "--branch" } as const;

// roundhouse: the argv that runs the CLI (this process's Bun and bin/roundhouse), so no command depends on PATH's Bun.
export function issueOps({ run, cwd, project, env, roundhouse, launch = launchDetached(), hand = handOver }: { run: RunCommand; cwd: string; project: string; env: NodeJS.ProcessEnv; roundhouse: string[]; launch?: Launch; hand?: Hand }): Ops {
	const cli = async (args: string[], timeout?: number): Promise<Result> => {
		const r = await run([...roundhouse, ...args], { cwd, env, ...(timeout ? { timeout } : {}) });
		return r.code === 0 ? { ok: true, message: r.out.trim() } : { ok: false, error: r.err.trim() || r.out.trim() || `exit ${r.code}` };
	};
	const json = async <T>(args: string[], narrow: (v: unknown) => T | null): Promise<{ ok: true; value: T } | { ok: false; error: string }> => {
		const r = await cli(["issue", "--project", project, ...args]);
		if (!r.ok) return r;
		let v: unknown;
		try { v = JSON.parse(r.message); } catch { return { ok: false, error: `roundhouse issue ${args.join(" ")} answered something that isn't JSON` }; }
		const value = narrow(v);
		return value === null ? { ok: false, error: `roundhouse issue ${args.join(" ")} answered something unexpected` } : { ok: true, value };
	};
	const done = (args: string[]) => cli(["issue", "--project", project, ...args]);
	return {
		detail: async (id) => { const r = await json([id, "--json"], detailOf); return r.ok ? { ok: true, detail: r.value } : r; },
		findings: async (id) => { const r = await json([id, "findings", "--json"], findingsOf); return r.ok ? { ok: true, findings: r.value } : r; },
		labels: async () => { const r = await json(["--labels"], (v) => (Array.isArray(v) && v.every(str) ? v : null)); return r.ok ? { ok: true, labels: r.value } : r; },
		comment: (id, text, reply) => done([id, "comment", "-m", text, ...(reply ? ["--reply", reply] : [])]),
		label: (id, op, name) => done([id, "label", op, name]),
		link: (op, blocker, dependent) => done([dependent, "blocked-by", op, blocker]),
		publication: (id, rev, changes) => done([id, "publication", "--rev", rev, ...Object.entries(FLAGS).flatMap(([k, flag]) => { const v = changes[k as keyof typeof FLAGS]; return v === undefined ? [] : [flag, v]; })]),
		runStart: (r) => launch([...roundhouse, "run", r.epic ? "--epic" : "--issue", r.issue, ...(r.epic ? ["--workers", String(r.workers)] : []),
			...(r.generator ? ["--generator-model", r.generator] : []), ...(r.evaluator ? ["--evaluator-model", r.evaluator] : []), ...(r.owner !== null ? ["--owner", r.owner] : []), "--checkout", project], { cwd, env }),
		runControl: (id, op, revision, owner, workers) => cli(["--run", id, ...(op === "stop" ? ["--stop", "--confirm"] : op === "workers" ? ["--workers", String(workers)] : [`--${op}`]),
			"--revision", String(revision), "--owner", owner, "--checkout", project]),
		// the loop answers a boost in its next admission: the command waits up to a minute for it
		boost: async (mode, expect, plan, owner, keep) => {
			const r = await cli(["--boost", `--${mode}`, "--expect", expect, "--plan", plan, "--owner", owner, "--checkout", project], 90_000);
			if (!r.ok || !keep) return r;
			const saved = await cli(["projects", "set", keep.project, "--slots", String(keep.to)]);
			return saved.ok ? r : { ok: true, message: `${r.message} The loop runs them, but the project's saved slots couldn't be changed (${saved.error}), so a restart goes back to its count.` };
		},
		reply: (id, text, hold) => cli(["reply", id, ...(hold ? ["--hold", hold] : []), "--checkout", project, "-m", text], 30_000),
		approve: (id, digest, reject) => cli(["approve", id, ...(reject !== null ? ["--reject", "-m", reject] : []), ...(digest ? ["--patch", digest] : []), "--checkout", project], 60_000),
		agentShow: async (attempt) => {
			const r = await cli(["agent", "show", attempt, "--json", "--checkout", project], 15_000);
			if (!r.ok) return r;
			let v: unknown;
			try { v = JSON.parse(r.message); } catch { v = null; }
			const agent = agentOf(v);
			return agent ? { ok: true, agent } : { ok: false, error: "roundhouse agent show answered something unexpected" };
		},
		agentWaiting: async () => {
			const r = await cli(["agent", "list", "--waiting", "--json", "--checkout", project], 15_000);
			if (!r.ok) return r;
			let v: unknown;
			try { v = JSON.parse(r.message); } catch { v = null; }
			const agents = Array.isArray(v) ? v.map(agentOf) : null;
			return agents && agents.every((a) => a !== null) ? { ok: true, agents: agents.filter((a) => a !== null) } : { ok: false, error: "roundhouse agent list answered something unexpected" };
		},
		// the cursor after the last line read, else the one the command ends with on stderr (lines it shows nothing for)
		agentTranscript: async (attempt, from) => {
			const r = await run([...roundhouse, "agent", "transcript", attempt, "--from", String(from), "--json", "--checkout", project], { cwd, env, timeout: 15_000 });
			if (r.code !== 0) return { ok: false, error: r.err.trim() || r.out.trim() || `exit ${r.code}` };
			const lines: string[] = [];
			let next = from;
			for (const l of r.out.split("\n")) {
				if (!l.trim()) continue;
				let v: unknown;
				try { v = JSON.parse(l); } catch { v = null; }
				const t = transcriptLine(v);
				if (!t) return { ok: false, error: "roundhouse agent transcript answered something unexpected" };
				lines.push(t.text);
				next = t.cursor;
			}
			const end = /--from (\d+) continues/.exec(r.err)?.[1];
			return { ok: true, transcript: { lines, next: end === undefined ? next : Math.max(next, Number(end)) } };
		},
		agentQuestion: async (attempt, ask, generation) => {
			const r = await cli(["agent", "question", attempt, "--ask", ask, ...(generation ? ["--generation", generation] : []), "--json", "--checkout", project], 15_000);
			if (!r.ok) return r;
			let v: unknown;
			try { v = JSON.parse(r.message); } catch { v = null; }
			const question = questionOf(v);
			return question ? { ok: true, question } : { ok: false, error: "roundhouse agent question answered something unexpected" };
		},
		agentSteer: (attempt, generation, text) => cli(["agent", "steer", attempt, "--generation", generation, "--checkout", project, "-m", text], 30_000),
		agentPermit: (attempt, request, choice, generation) => cli(["agent", "permission", attempt, "--request", request, `--${choice}`, "--generation", generation, "--checkout", project], 30_000),
		agentOpen: (attempt) => cli(["agent", "open", attempt, "--checkout", project], 30_000),
		// answer waits up to about 12 s for omp's receipt
		answer: (id, ask, generation, text) => cli(["answer", id, "--ask", ask, "--generation", generation, "--checkout", project, "-m", text], 30_000),
		guided: (command, target) => hand([...roundhouse, command, target ?? "--all", "--checkout", project], { cwd, env }),
	};
}
