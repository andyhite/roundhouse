// What's waiting on you, and replying, from any terminal (the Roundhouse block calls them).
// roundhouse waiting: the open issues waiting on you (work.attention needs-human or stuck, waitsOnYou in src/issues/status.ts), and issues
//   with a proposed change to approve (proposalsDir in src/publish/guarded.ts), oldest first, as JSON: [{ id, title, why, question: { author,
//   at, body } | null, reason: { at, body } | null, ask, hold, proposal? }], why being work.attention_msg (for an issue waiting only on its proposal, what to run), question the comment that asks
//   and reason roundhouse's newer comment beside it, a loop escalation's (questionOf in src/issues/questions.ts); hold, which hold a reply answers
//   (holdOf, there: the block passes it back as --hold); ask, the question's structured
//   form when it has one (work.question, storedQuestion in src/issues/questions.ts): { decision, options: [{ answer, consequence }],
//   recommended, why, context }, else null; proposal, only when one is pending: { files, diff (its patch's first 1500 lines or 64 KiB, cut at a line), branch, by, at,
//   commit (the handoff's), digest (the whole patch's sha256, null when the file holds no patch text), path (the stored file), bytes, lines (the whole
//   patch's), truncated (diff is not all of it), stats: [{ path, from, status, binary, adds, dels }] for every file, src/publish/patch.ts }; source,
//   only on a tracker ticket's mirror (labels source, src/issues/sources.ts): its source.key.
// roundhouse reply <id> [--budget <usd>] [--hold <hold>] [-m <text>]: posts the reply (stdin without -m; on a terminal, -m is required; with --budget
//   the text defaults to "Budget for this issue raised to $<usd>.") as your comment, then answers it (answerWrites in src/issues/status.ts):
//   a blocked issue goes back to work.status_before, and work.attention becomes ok. When your comment with this same text is
//   already the newest (an earlier reply went out but the answer didn't) it posts nothing and only answers; its output says which. Before it
//   answers it asks the loop to clear the issue's retry counters (requestClear in src/loop/counters.ts), then wakes a
//   running loop (SIGUSR2; on Windows a file it reads, signalLoop in src/loop/signals.ts), which launches the issue again; with no loop running, the next one applies it. Outside the
//   project's repo it posts nothing; a failure after posting says the reply was posted. On a tracker ticket's mirror (label
//   source, never built) it only posts and answers: no counters, no wake, no --budget (exit 2). On a child
//   holding roundhouse sync's "left your tracker filter" question (src/issues/sources.ts dropsChild), the reply "Drop it" closes it
//   as wontfix (no wake); its mirror closes at the next sync once nothing planned from it is open.
//   --hold <hold> (the block passes the hold its reply was typed against, roundhouse waiting's): refused (exit 2, nothing
//   posted) when the issue holds another now (holdOf: a question or reason edited in place is another too). With or without
//   it, the reply answers only the hold read before posting: one replaced or edited while it went out (a new question, the
//   same words asked again) is left held, the reply posted (exit 1), and the release's first write is kata's --if-match on
//   the issue's revision read after posting, so a write since refuses it; a comment edited after that read moves no revision.
//   --accept <key> (repeatable), on an epic root held for its publication problems (work.status_reason publication): accepts
//   those problems as they are. Each key must name a problem epicState (src/publish/epic.ts) finds now, on the epic branch's
//   current tip; one that doesn't (unknown, from an earlier tip, or the epic held for something else) refuses the whole
//   reply (exit 2): nothing posted, nothing accepted. The reply is posted first; only then are its problems recorded in
//   accepted/<id>.json, all in one write, and then it is answered, so a reply that failed to post accepts nothing; run again,
//   it records them without posting twice. Without -m the text is "Accepted as it is for publication of <branch> at
//   <tip>: <keys>.". A person's call: refused in a loop's session (ROUNDHOUSE_MANAGED=1) (exit 2).
//   --checkout <uuid> (the Project view passes its project's id): refused (exit 1, nothing posted) before kata is asked
//   anything unless the checkout cwd is in holds that identity now (notProject in src/runtime/project-state.ts).
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { runCommand, bounded, commands } from "../runtime/command.ts";
import type { RunCommand } from "../runtime/command.ts";
import { isObject } from "../config/load.ts";
import { messageOf, statusOf } from "./failure.ts";
import { holdOf, questionOf, storedQuestion } from "./questions.ts";
import { answerWrites, causeOf, issueStatus, normalizeShow, issuesOf, statusUnderHold, waitsOnYou } from "./status.ts";
import type { KataIssue } from "./status.ts";
import { loggedSpend, setBudget } from "../loop/budget.ts";
import { requestClear } from "../loop/counters.ts";
import { loopRunning, signalLoop } from "../loop/signals.ts";
import { interactionRefusal, NOTHING_WAITS } from "../loop/interaction.ts";
import { isUuid, notProject, readStateDir, requireState } from "../runtime/project-state.ts";
import { proposalsDir } from "../publish/guarded.ts";
import { atomicWrite, readJsonSafe } from "../runtime/files.ts";
import { ACCEPT_KEY, acceptProblems, epicState } from "../publish/epic.ts";
import type { EpicProblem } from "../publish/epic.ts";
import { isRootPlan, readPlan } from "../publish/plan.ts";
import { lockOwner } from "../runtime/owner-lock.ts";
import { previewPatch } from "../publish/patch.ts";
import { dropsChild } from "./sources.ts";

const FAILED = Symbol("failed"); // what fail() throws, so nothing after it runs (it exits the process's script)
const hasId = (i: KataIssue): i is KataIssue & { short_id: string } => i.short_id !== undefined;

export interface ReplyDeps {
	argv: string[]; cwd?: string; env?: NodeJS.ProcessEnv; run?: RunCommand; stdin?: { isTTY?: boolean; text: () => Promise<string> };
	stdout?: (text: string) => void; stderr?: (text: string) => void; platform?: NodeJS.Platform; kill?: (pid: number, signal: string) => unknown;
}

// argv as after `roundhouse` (waiting | reply <id> [--budget <usd>] [--accept <key>]… [-m <text>]); returns the exit code. Commands run in cwd through
// run, so tests run it in-process (test/support/loop-harness.js); stdin ({ isTTY, text() }: reply without -m) is the process's;
// platform and kill are how it wakes the running loop (signalLoop in src/loop/signals.ts).
export async function main({ argv, cwd = process.cwd(), env: processEnv = process.env, run = runCommand, stdin = { isTTY: process.stdin.isTTY, text: () => Bun.stdin.text() }, stdout = console.log, stderr = console.error, platform = process.platform, kill = (pid: number, signal: string) => process.kill(pid, signal) }: ReplyDeps): Promise<number> {
	const [command, ...rest] = argv;
	const usage = command === "waiting" ? "usage: roundhouse waiting" : "usage: roundhouse reply <id> [--budget <usd>] [--hold <hold>] [--accept <key>]… [--checkout <uuid>] [-m <text>]";
	// Your own reads and writes, whatever this terminal's KATA_* says.
	const env: NodeJS.ProcessEnv = { ...processEnv };
	delete env.KATA_TEAMMATE;
	delete env.KATA_AUTHOR;
	const { must, kata } = commands(run, { cwd, env });
	// waiting's shows, at most 8 at once: one process each, and a long waiting list would start them all together
	const show = bounded(8, async (id: string) => normalizeShow(await kata("show", id)));
	let code = 0;
	const fail: (text: string, c?: number) => never = (text, c = 1) => { stderr(text); code = c; throw FAILED; };

	let id: string | null = null, message: string | null = null, budget: string | null = null, held: string | null = null, checkout: string | null = null;
	const accept: string[] = [];
	try {
		if (command === "reply") {
			[id] = rest;
			const flags = rest.slice(1);
			for (let i = 0; i < flags.length; i += 2) {
				if (flags[i] === "-m" && message === null && i + 1 < flags.length) message = flags[i + 1];
				else if (flags[i] === "--budget" && budget === null && i + 1 < flags.length) budget = flags[i + 1];
				else if (flags[i] === "--accept" && i + 1 < flags.length) accept.push(flags[i + 1]);
				else if (flags[i] === "--hold" && held === null && i + 1 < flags.length && /^[0-9a-f]{16}$/.test(flags[i + 1])) held = flags[i + 1];
				else if (flags[i] === "--checkout" && checkout === null && i + 1 < flags.length && isUuid(flags[i + 1])) checkout = flags[i + 1];
				else fail(usage, 2);
			}
			if (!id || id.startsWith("-")) fail(usage, 2);
			if (budget !== null && !(/^\d+(\.\d+)?$/.test(budget) && Number(budget) > 0)) fail(`--budget needs a number of USD above 0, not ${JSON.stringify(budget)}: nothing posted.`, 2);
			const bad = accept.find((k) => !ACCEPT_KEY.test(k));
			if (bad !== undefined) fail(`--accept takes a key a publication problem names (16 hex digits), not ${JSON.stringify(bad)}: nothing posted.`, 2);
			if (accept.length && processEnv.ROUNDHOUSE_MANAGED === "1") fail("--accept is a person's call, not a loop session's: nothing posted.", 2);
			if (checkout !== null) { const why = await notProject(run, cwd, env, checkout); if (why) fail(`${why} Nothing was posted.`); }
		} else if (rest.length) fail(usage, 2);
		if (command === "reply" && message === null && budget === null && !accept.length && stdin.isTTY) fail(usage, 2); // reading a terminal would only sit there, saying nothing
		// waiting's kata calls run side by side: the block gives it 5 s (src/tower/tower.ts), and one after another
		// they took longer under load, one process per waiting issue (roundhouse#7as2)
		const [me, list, stateDir] = await Promise.all([
			kata("whoami"),
			command === "waiting" ? kata("list", "--status", "open", "--limit", "0") : null,
			command === "waiting" ? readStateDir(run, cwd, { env }) : null, // read only: no state, no proposals
		]);
		const human = isObject(me) && typeof me.actor === "string" ? me.actor : "";
		if (command === "waiting") {
			const issues = issuesOf(list).filter(waitsOnYou).filter(hasId);
			const proposals = new Map<string, Record<string, unknown> & { files: string[] }>();
			const pdir = stateDir ? proposalsDir(stateDir) : null;
			let names: string[] = [];
			try { names = pdir ? readdirSync(pdir) : []; } catch {} // none proposed yet
			if (pdir) for (const n of names.filter((n) => n.endsWith(".json"))) {
				const p = readJsonSafe(join(pdir, n), null);
				if (!isObject(p) || typeof p.id !== "string" || !p.id) continue;
				// the patch as the block shows it: its text bounded, its sha256 (what approve --patch checks), every file's stats; a proposal with
				// no patch text is still listed (digest null), so the block says so rather than hiding it
				const text = typeof p.patch === "string" ? p.patch : "", v = previewPatch(text);
				proposals.set(p.id, { files: Array.isArray(p.files) ? p.files.filter((f: unknown) => typeof f === "string") : [], diff: v.diff, branch: p.branch ?? null, by: p.by ?? null, at: p.at ?? null, commit: p.commit ?? null, digest: text.trim() ? v.digest : null,
					path: join(pdir, n), bytes: v.bytes, lines: v.lines, truncated: v.truncated, stats: v.stats });
			}
			const withProposal = <E extends { id: string }>(e: E) => { const proposal = proposals.get(e.id); return proposal ? { ...e, proposal } : e; };
			const asked = issues.map(async (i) => {
				const shown = await show(i.short_id), q = questionOf(shown.comments, human);
				const key = i.metadata?.["source.key"], mirror = (i.labels ?? []).includes("source") && typeof key === "string";
				return [i.created_at ?? "", withProposal({ id: i.short_id, uid: i.uid ?? null, title: i.title, why: i.metadata?.["work.attention_msg"] ?? null,
					question: q && { author: q.author, at: q.created_at, body: q.body }, reason: q?.reason ? { at: q.reason.created_at, body: q.reason.body } : null,
					ask: storedQuestion(shown.issue, q), hold: holdOf(shown, human), ...(mirror ? { source: key } : {}) })] as const;
			});
			// An issue waiting only on its proposal (its session handed off; it may be closed, landed): no question to answer.
			const proposed = [...proposals].filter(([id]) => !issues.some((i) => i.short_id === id)).map(async ([id, proposal]) => {
				let issue: KataIssue = {};
				try { issue = (await show(id)).issue; } catch {} // gone from kata: still listed, to approve or reject
				return [issue.created_at ?? "", withProposal({ id, uid: issue.uid ?? null, title: issue.title ?? null, why: `proposes a change to ${proposal.files.join(", ")}: roundhouse approve ${id} applies it to main, --reject -m <why> drops it`, question: null, reason: null, ask: null })] as const;
			});
			const out = (await Promise.all([...asked, ...proposed])).sort(([a], [b]) => a.localeCompare(b)).map(([, e]) => e);
			stdout(JSON.stringify(out, null, 2));
		} else {
			if (!id) fail(usage, 2); // reply's own check, above, already refused this
			const shown = normalizeShow(await kata("show", id));
			const short = shown.issue.short_id ?? id;
			// waiting on you, or held some other way (blocked whatever its work.attention says): a reply is what takes a hold off
			if (!waitsOnYou(shown.issue) && issueStatus(shown) !== "blocked") fail(`${short} isn't waiting on you (its work.attention is ${shown.issue.metadata?.["work.attention"] ?? "unset"}): nothing posted.`);
			// the hold this reply answers: the one it was typed against, else the one read now (a reply takes off a Kata hold,
			// never a live question or approval: interactionRefusal in src/loop/interaction.ts)
			const hold = holdOf(shown, human);
			if (held !== null && interactionRefusal({ kind: "reply", hold: held }, { ...NOTHING_WAITS, hold }) !== null) fail(`${short} asks something else now than what you replied to (a new question, or the same one asked again): nothing posted. Read what it asks now, then reply.`, 2);
			// a tracker ticket's mirror (src/issues/sources.ts) is never built: a reply to it posts and answers, nothing else
			const source = shown.labels.some((l) => l.label === "source");
			if (source && budget !== null) fail(`${short} is a tracker ticket's mirror, which is never built: no budget to set, nothing posted.`, 2);
			// Where the loop's state is, before anything is posted: outside the repo nothing is sent.
			const dir = (await requireState(run, cwd, { env }).catch((e: unknown) => fail(`${messageOf(e)}\nNothing posted.`))).dir;
			// The problems accepted: each a current one of this epic's publication hold, read now, or the whole reply is refused.
			let accepting: EpicProblem[] = [], at = "";
			if (accept.length) {
				const plan = readPlan(dir, short);
				if (!plan || !isRootPlan(plan)) fail(`${short} isn't an epic root, so there is no publication to accept anything for: nothing posted.`, 2);
				if (issueStatus(shown) !== "blocked" || causeOf(shown).hold !== "publication") fail(`${short} isn't held for its publication problems, so there is nothing to accept: nothing posted.`, 2);
				const head = await run(["git", "rev-parse", "--verify", "-q", `refs/heads/${plan.branch}`], { cwd, env });
				if (head.code) fail(`${short}'s epic branch ${plan.branch} is gone, so its problems can't be read: nothing posted.`, 2);
				const st = await epicState({ id: short, plan, statusDir: dir, show: async (ref: string) => normalizeShow(await kata("show", ref)), git: (a: string[]) => run(["git", ...a], { cwd, env }), tip: head.out });
				const byKey = new Map(st.found.map((p) => [p.key, p]));
				const unknown = accept.filter((k) => !byKey.has(k));
				if (unknown.length) fail(`${unknown.join(", ")} ${unknown.length === 1 ? "isn't a problem" : "aren't problems"} ${short} has now at ${head.out.slice(0, 12)}${st.found.length ? ` (its problems: ${st.found.map((p) => p.key).join(", ")})` : ""}: nothing posted, nothing accepted.`, 2);
				accepting = [...new Set(accept)].flatMap((k) => byKey.get(k) ?? []);
				at = `${plan.branch} at ${head.out.slice(0, 12)}`;
			}
			const text = (message ?? (budget !== null ? `Budget for this issue raised to $${budget}.` : accept.length ? `Accepted as it is for publication of ${at}: ${accept.join(", ")}.` : await stdin.text())).trimEnd(); // not /\s+$/: that's quadratic on a long run of spaces
			if (!text.trim()) fail("Empty reply: nothing posted.", 2);
			if (budget !== null) {
				const spent = loggedSpend(join(dir, "log.jsonl"), { id: short });
				if (!(Number(budget) > spent)) fail(`--budget $${budget} is not more than the $${spent.toFixed(2)} ${short}'s finished sessions already cost: nothing posted.`, 2);
				setBudget(dir, short, Number(budget)); // before the answer, so the loop never sees the issue ready under the old limit
			}
			// the retry case (reply went out, the answer failed): same author and same text. Author alone isn't
			// enough: a question filed by the same actor must not swallow the answer.
			const last = shown.comments.at(-1);
			const posted = !(last?.author === human && (last.body ?? "").trimEnd() === text);
			if (posted) {
				await must(["kata", "comment", short, "-m", text]);
			}
			const was = posted ? "Posted your reply" : "Your reply was already posted, so nothing was posted";
			// read again after posting: a hold that replaced this one while the reply went out isn't answered by it
			const now = normalizeShow(await kata("show", short));
			if (holdOf(now, human) !== hold) fail(`${was} on ${short}, but a new question replaced the one you replied to while it went out: nothing answered, it still waits on you. Read what it asks now, then reply to it.`);
			// the first write after that read lands only on the issue as read (kata comments don't move its revision; writes do)
			let guard: string[] = Number.isInteger(now.issue.revision) ? ["--if-match", String(now.issue.revision)] : [];
			const guarded = (w: string[]) => { const g = guard; guard = []; return ["kata", ...w, ...g]; };
			const replaced = (e: unknown) => (statusOf(e) === 6 ? `${was} on ${short}, but its hold changed as it was answered: nothing answered, it still waits on you. Read what it asks now, then reply to it.` : null);
			// after the post (a reply that never went out accepts nothing) and before the answer (the loop never re-checks the
			// epic without them)
			if (accepting.length) {
				try { acceptProblems(dir, short, accepting, { by: human, at: new Date().toISOString(), reply: text }); } catch (e) {
					fail(`${was} on ${short}, but recording what it accepts failed: ${messageOf(e)}\nNothing is accepted yet. Run the same command again to retry; the reply isn't posted twice.`);
				}
			}
			const drop = !source && dropsChild(shown.issue, text);
			// kata refuses a --wontfix message under 60 characters
			if (drop) await must(guarded(["close", short, "--wontfix", "-m", "Dropped on your reply: its tracker ticket left your filter, so this child won't be built."]))
				.catch((e: unknown) => fail(replaced(e) ?? `${was} on ${short}, but closing it failed: ${messageOf(e)}\nRun the same command again to retry; the reply isn't posted twice.`));
			try {
				if (!source && !drop) requestClear(dir, short); // before the answer, so the loop never re-checks the old counters
				// a dropped child closed above keeps the status it closed with: only answered
				for (const w of answerWrites(short, drop ? { ...now, issue: { ...now.issue, status: "closed" } } : now, human)) await must(guarded(w));
			} catch (e) {
				fail(replaced(e) ?? `${was} on ${short}, but answering it failed: ${messageOf(e)}\nRun the same command again to retry; the reply isn't posted twice.`);
			}
			const done = `${posted ? `Posted your reply on ${short}` : `Your reply on ${short} was already the newest comment, so nothing was posted again`}; ${issueStatus(shown) === "blocked" ? `back to ${statusUnderHold(shown)}` : "answered"}.`;
			if (source) { stdout(`${done} It's a tracker ticket's mirror, which is never built: it stays open${shown.children.length ? "" : `; plan it with roundhouse plan ${short}`}.`); return 0; }
			if (drop) { stdout(`${done} Closed ${short} as wontfix: its tracker ticket left your filter. Its mirror closes at the next sync once nothing planned from it is open.`); return 0; }
			const lock = lockOwner(join(dir, "loop.lock")), owner = lock && typeof lock.pid === "number" ? { ...lock, pid: lock.pid } : null;
			let woke = false;
			if (owner && await loopRunning(owner, run, { platform })) try { signalLoop(dir, owner, "SIGUSR2", { platform, kill }); woke = true; } catch {} // gone since: the next loop applies it
			stdout(`${done}${budget === null ? "" : ` Its own budget is now $${budget}.`} It's back in the queue${woke ? ": the running loop picks it up now" : ": no loop is running, so the next loop picks it up"}.`);
		}
		return 0;
	} catch (e) {
		if (e !== FAILED) { stderr(messageOf(e)); return 1; }
		return code;
	}
}
