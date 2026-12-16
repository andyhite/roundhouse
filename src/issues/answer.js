// roundhouse answer <run id> --ask <ask id> [-m <text>]: answers a live omp question (the `ask` tool) of a running session, from any
// terminal (the Roundhouse block's Send and its Answer waiting agent… palette command run it). The text comes from -m, else stdin.
// It sends only while the session's reported state (its ROUNDHOUSE_STATE file, omp/extensions/one-shot.js) is waiting_input on that very ask
// id, appends the answer to the run's inbox (tellAnswer in src/loop/inbox.js, valid for 10 s) and waits for omp's receipt in <inbox>.answers, which
// re-checks everything at the moment it delivers (the question changed, an approval pending, the deadline). Exit 0: "Answered
// <issue>'s agent."; 1: nothing was sent, or the agent didn't take it (why on stderr; it is never delivered later); 2: usage.
// It never interrupts or approves anything, and never posts to kata (an issue's reply is `roundhouse reply`).
import { join } from "node:path";
import { runCommand } from "../runtime/command.js";
import { tellAnswer } from "../loop/inbox.js";
import { loadRecords } from "../loop/records.js";
import { readReported } from "../status/reported.js";

const WAIT = 10_000, GRACE = 2_000, POLL = 200;
const usage = "usage: roundhouse answer <run id> --ask <ask id> [-m <text>]";

// argv as after `roundhouse`; returns the exit code. Everything it touches comes in through deps, so tests run it in-process.
export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, stdin = { isTTY: process.stdin.isTTY, text: () => Bun.stdin.text() }, stdout = console.log, stderr = console.error, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
	const [command, ...rest] = argv;
	let runId = null, ask = null, text = null;
	for (let i = 0; i < rest.length; i++) {
		const a = rest[i];
		if (a === "--ask" && ask === null && rest[i + 1] !== undefined) ask = rest[++i];
		else if (a === "-m" && text === null && rest[i + 1] !== undefined) text = rest[++i];
		else if (!a.startsWith("-") && runId === null) runId = a;
		else { stderr(usage); return 2; }
	}
	if (command !== "answer" || !runId || !ask || (text === null && stdin.isTTY)) { stderr(usage); return 2; }
	text ??= await stdin.text();
	if (!/\S/.test(text)) { stderr(`${usage}\nThe answer is empty.`); return 2; }
	const gone = "That session has ended; nothing was sent.";
	const common = await run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, env });
	const rec = common.code ? null : loadRecords(join(common.out, "roundhouse/runs")).records.find((r) => r.runId === runId);
	if (!rec) { stderr(gone); return 1; }
	const who = `${rec.id}'s agent`, reported = readReported(rec.stateFile);
	const refusal = reported?.state === "waiting_input" && reported.ask?.id === ask ? null
		: reported?.state === "waiting_approval" ? `${who} is waiting for an approval, not a question: answer it in its tab. Nothing was sent.`
		: reported?.state === "waiting_input" && reported.ask?.id ? `${who} asks something else now: read its new question first. Nothing was sent.`
		: `${who} isn't asking anything now. Nothing was sent.`;
	if (refusal) { stderr(refusal); return 1; }
	const id = crypto.randomUUID(), start = now(), until = start + WAIT;
	if (!tellAnswer(rec.inboxFile, { id, ask, text, until: new Date(until).toISOString() }, start)) { stderr(gone); return 1; }
	const receipts = `${rec.inboxFile}.answers`;
	while (true) {
		const got = (await Bun.file(receipts).text().catch(() => "")).split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((r) => r?.id === id);
		if (got?.ok) { stdout(`Answered ${who}.`); return 0; }
		if (got) { stderr(`${who} didn't take the answer: ${got.why}.`); return 1; }
		if (now() > until + GRACE) { stderr(`${who} didn't take the answer within 10 s (is its omp running?). It won't get it later.`); return 1; }
		await sleep(POLL);
	}
}
