// roundhouse answer <run id> --ask <ask id> [--generation <g>] [--checkout <uuid>] [-m <text>]: answers a live omp question (the `ask` tool) of a running session, from any
// terminal (the Roundhouse block's Send, its Answer waiting agent… palette command and the Project view's run it). The text comes from -m, else stdin.
// --checkout <uuid> (the Project view passes its project's id): refused (exit 1, nothing read or sent) unless the checkout cwd
// is in holds that identity now (notProject in src/runtime/project-state.ts).
// It sends only while the session's reported state (its ROUNDHOUSE_STATE file, omp/extensions/roundhouse.ts) has that very ask
// open and no approval pending (interactionRefusal in src/loop/interaction.ts: an answer satisfies a live question, nothing
// else), appends the answer to the run's inbox (tellAnswer in src/loop/inbox.ts, valid for 10 s, bound to the generation, the
// run of the session's omp, the state file names: --generation refuses it when that isn't <g>) and waits for omp's receipt in <inbox>.answers, which
// re-checks everything at the moment it delivers (the question changed, an approval pending, the deadline). Exit 0: "Answered
// <issue>'s agent."; 1: nothing was sent, the agent refused it, or no receipt came: then whether it got the answer is unknown
// (omp can stop between taking the line and writing the receipt), never reported as taken or refused, and it is never
// delivered later (why on stderr); 2: usage.
// It never interrupts or approves anything, and never posts to kata (an issue's reply is `roundhouse reply`).
import { join } from "node:path";
import { runCommand } from "../runtime/command.ts";
import type { RunCommand } from "../runtime/command.ts";
import { isObject } from "../config/load.ts";
import { tellAnswer } from "../loop/inbox.ts";
import { interactionRefusal } from "../loop/interaction.ts";
import { isUuid, notProject, requireState } from "../runtime/project-state.ts";
import { loadRecords } from "../loop/records.ts";
import { readReported } from "../status/reported.ts";

const WAIT = 10_000, GRACE = 2_000, POLL = 200;
const usage = "usage: roundhouse answer <run id> --ask <ask id> [--generation <g>] [--checkout <uuid>] [-m <text>]";

export interface AnswerDeps {
	argv: string[]; cwd?: string; env?: NodeJS.ProcessEnv; run?: RunCommand; stdin?: { isTTY?: boolean; text: () => Promise<string> };
	stdout?: (text: string) => void; stderr?: (text: string) => void; now?: () => number; sleep?: (ms: number) => Promise<unknown>;
}

// argv as after `roundhouse`; returns the exit code. Everything it touches comes in through deps, so tests run it in-process.
export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, stdin = { isTTY: process.stdin.isTTY, text: () => Bun.stdin.text() }, stdout = console.log, stderr = console.error, now = Date.now, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms)) }: AnswerDeps): Promise<number> {
	const [command, ...rest] = argv;
	let runId: string | null = null, ask: string | null = null, text: string | null = null, generation: string | null = null, checkout: string | null = null;
	for (let i = 0; i < rest.length; i++) {
		const a = rest[i];
		if (a === "--ask" && ask === null && rest[i + 1] !== undefined) ask = rest[++i];
		else if (a === "--checkout" && checkout === null && isUuid(rest[i + 1])) checkout = rest[++i];
		else if (a === "--generation" && generation === null && rest[i + 1] !== undefined) generation = rest[++i];
		else if (a === "-m" && text === null && rest[i + 1] !== undefined) text = rest[++i];
		else if (!a.startsWith("-") && runId === null) runId = a;
		else { stderr(usage); return 2; }
	}
	if (command !== "answer" || !runId || !ask || (text === null && stdin.isTTY)) { stderr(usage); return 2; }
	if (checkout !== null) { const why = await notProject(run, cwd, env, checkout); if (why) { stderr(`${why} Nothing was sent.`); return 1; } }
	text ??= await stdin.text();
	if (!/\S/.test(text)) { stderr(`${usage}\nThe answer is empty.`); return 2; }
	const gone = "That session has ended; nothing was sent.";
	let dir: string;
	try { dir = (await requireState(run, cwd, { env })).dir; } catch (e) { stderr(e instanceof Error ? e.message : String(e)); return 1; }
	const rec = loadRecords(join(dir, "runs")).records.find((r) => r.runId === runId);
	if (!rec) { stderr(gone); return 1; }
	const who = `${rec.id}'s agent`, reported = readReported(rec.stateFile), asking = isObject(reported?.ask) && reported.state === "waiting_input" ? reported.ask.id : undefined;
	const current = typeof reported?.generation === "string" ? reported.generation : undefined;
	if (generation !== null && generation !== current) { stderr(`${rec.id}'s omp ${current ? `was relaunched (generation ${current} now, not ${generation})` : "doesn't report its generation"}: read its question again. Nothing was sent.`); return 1; }
	const why = interactionRefusal({ kind: "answer", question: ask }, { questions: typeof asking === "string" ? [asking] : [], permissions: reported?.state === "waiting_approval" ? [null] : [], hold: null });
	const refusal = why === null ? null
		: why === "approval-pending" ? `${who} is waiting for an approval, not a question: answer it in its tab. Nothing was sent.`
		: why === "question-changed" ? `${who} asks something else now: read its new question first. Nothing was sent.`
		: `${who} isn't asking anything now. Nothing was sent.`;
	if (refusal) { stderr(refusal); return 1; }
	const id = crypto.randomUUID(), start = now(), until = start + WAIT;
	if (!tellAnswer(rec.inboxFile, { id, ask, text, until: new Date(until).toISOString(), ...(current && { generation: current }) }, start)) { stderr(gone); return 1; }
	const receipts = `${rec.inboxFile}.answers`;
	while (true) {
		const got = (await Bun.file(receipts).text().catch(() => "")).split("\n").map((l) => { try { const r: unknown = JSON.parse(l); return isObject(r) ? r : null; } catch { return null; } }).find((r) => r?.id === id);
		if (got?.ok) { stdout(`Answered ${who}.`); return 0; }
		if (got) { stderr(`${who} didn't take the answer: ${got.why}.`); return 1; }
		if (now() > until + GRACE) { stderr(`${who} sent no receipt within 10 s (is its omp running?): whether it got the answer is unknown. It won't get it later.`); return 1; }
		await sleep(POLL);
	}
}
