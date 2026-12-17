// Waiting on you (src/loop/loop.ts): the open issues whose work.attention is needs-human or stuck (waitsOnYou in src/issues/status.ts), whatever their status, announced once as they come, and the questions a
// session's agent may decide itself sent back to it (triage). makeWaiting(deps) is called once by the loop, which passes
// the state and effects it uses: human, judge (askModel's), the commands (kata, must, as, showIssue), the feed (say,
// notify, clock and its colours), announceMirror(id, key) (a source mirror is announced as its ticket being yours, once
// with the loop's sync pass) and round. It returns checkWaiting, listWaiting and waiting() (the list last read).

import { issueStatus, issuesOf, moveStatus, waitsOnYou } from "../issues/status.ts";
import { messageOf } from "./types.ts";
import type { CommandOptions } from "../runtime/command.ts";
import type { KataIssue, Must, Paint, Say, ShowIssue } from "./types.ts";

export interface WaitingDeps {
	human: string;
	// askModel's judge: the answers' probabilities by question, or null when it didn't answer.
	judge: (state: Record<string, string>, questions: Record<string, string>) => Promise<Record<string, number> | null | undefined>;
	kata: (...args: string[]) => Promise<unknown>;
	must: Must;
	as: (role: string) => CommandOptions;
	showIssue: ShowIssue;
	say: Say;
	notify: (text: string) => void;
	announceMirror: (id: string, key: string) => void;
	clock: () => string;
	bold: Paint; dim: Paint; red: Paint; yellow: Paint; blue: Paint;
	round: (name: string) => void;
}
// An issue row that names itself: the only kind the loop can act on.
type Listed = KataIssue & { short_id: string };
export interface Waiting { checkWaiting(): Promise<void>; listWaiting(): void; waiting(): Listed[] }

export function makeWaiting({ human, judge, kata, must, as, showIssue, say, notify, announceMirror, clock, bold, dim, red, yellow, blue, round }: WaitingDeps): Waiting {
	// ── waiting on you ──────────────────────────────────────────────────────────────────────────
	// seen: what the last list held, null until one is read. The first list only learns it: a restarted loop doesn't
	// announce or judge again what was already waiting. retriage: those whose triage failed, judged again on each check
	// while they wait (announced once, when they came).
	let waiting: Listed[] = [], seen: Set<string> | null = null, retriage = new Set<string>(), waitingBusy = false;
	// Runs beside admission, never in front of it: the model can be slow. A "waiting" round (fx.rounds): one done has
	// triaged every issue its list read fresh and every one whose triage failed before.
	async function checkWaiting() {
		if (waitingBusy) return;
		waitingBusy = true;
		round("waiting");
		try {
			const list = await kata("list", "--status", "open", "--limit", "0");
			const all = issuesOf(list).filter((i): i is Listed => typeof i.short_id === "string").filter(waitsOnYou).sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? ""));
			const known = seen;
			const fresh = known ? all.filter((i) => !known.has(i.short_id)) : [];
			const now = new Set(all.map((i) => i.short_id));
			seen = now;
			retriage = new Set([...retriage].filter((id) => now.has(id))); // gone from the list: its next arrival is fresh
			const again = all.filter((i) => retriage.has(i.short_id));
			waiting = all;
			const bounced = new Set<string>();
			for (const i of [...again, ...fresh]) {
				let sent: boolean | null = null;
				try { sent = await triage(i); } catch (e) { if (!retriage.has(i.short_id)) say(red(`${clock()}  triage ${i.short_id}: ${messageOf(e)}`)); } // said once, not on every retry
				if (sent === null) retriage.add(i.short_id);
				else retriage.delete(i.short_id);
				if (sent) bounced.add(i.short_id);
			}
			waiting = all.filter((i) => !bounced.has(i.short_id));
			const mirrorKey = (i: KataIssue) => { const k = i.metadata?.["source.key"]; return (i.labels ?? []).includes("source") && typeof k === "string" ? k : null; };
			for (const i of fresh) { const key = mirrorKey(i); if (key !== null) announceMirror(i.short_id, key); }
			const news = fresh.filter((i) => !bounced.has(i.short_id) && mirrorKey(i) === null);
			if (news.length) {
				say(...news.map((i) => `${clock()}  ${yellow("⚑")} ${bold(i.short_id)}  ${i.title}${i.metadata?.["work.attention_msg"] ? dim(` · ${String(i.metadata["work.attention_msg"])}`) : ""}`),
					dim(`       The Roundhouse block lists them and takes your reply; so do roundhouse waiting and roundhouse reply <id>.`));
				notify(news.length === 1 ? `${news[0]?.short_id} needs you: ${news[0]?.title}` : `${news.length} issues need you.`);
			}
		} catch (e) {
			say(red(`${clock()}  waiting list: ${messageOf(e)}`));
		} finally { waitingBusy = false; round("waiting done"); }
	}

	// A question /roundhouse-next's decision rule lets the agent answer goes back to it instead of to you: the model
	// has to find it technical (≥ 0.8) and none of your kinds of decision (all < 0.5). Once per question. Only a
	// question a loop session (generator or evaluator) left (the issue blocked by it: work.status_by) is judged, on that
	// session's own comment: a hold anyone else put on (you, the loop, another person on a shared kata) is one no model
	// argues away. So is any on a spike or a source issue (a tracker ticket's mirror, which no session builds).
	const humanKinds = {
		product: "Is this about what the product should do, its UI wording or copy, or what is in or out of scope?",
		money: "Does this involve spending money, signing up for a service, or a personal account, login or credential?",
		physical: "Does a person need to physically do or approve something at the computer?",
		contract: "Does it say an acceptance entry or the spec itself looks wrong?",
		review: "Is it asking the owner to read a finished result and sign it off?",
	};
	async function triage(issue: Listed): Promise<boolean | null> {
		if (["spike", "source"].some((l) => (issue.labels ?? []).includes(l))) return false;
		const shown = await showIssue(issue.short_id), { comments } = shown;
		const by = issueStatus(shown) === "blocked" ? shown.issue.metadata?.["work.status_by"] : null;
		if (by !== "generator" && by !== "evaluator") return false;
		const since = comments.slice(comments.findLastIndex((c) => c.author === human) + 1);
		const question = since.findLast((c) => c.author === by);
		if (!question || since.some((c) => c.author === "roundhouse")) return false;
		const questions = { technical: "Is this an engineering choice: code structure, which library or API, issue tracking, dependencies between tasks, or how to test?", ...humanKinds };
		const a = await judge({ "question from a coding agent": (question.body ?? "").slice(-8000) }, questions);
		if (!a) return null; // the judge didn't answer: a failed triage, which checkWaiting runs again
		const yours = Math.max(...Object.keys(humanKinds).map((k) => a[k]));
		if (a.technical < 0.8 || yours >= 0.5) return false;
		await moveStatus((w) => must(["kata", ...w], as("roundhouse")), issue.short_id, shown, "blocked", undefined, { as: "roundhouse", comment:
			`roundhouse: this looks like a decision /roundhouse-next's decision rule lets you make (technical ${a.technical.toFixed(2)}, ${human}'s kind ${yours.toFixed(2)}). Decide it, say what you decided and why, and carry on. If it really is ${human}'s call, leave the question again (the handoff tool's question) and say which kind: product, copy or scope, money, accounts or credentials, a wrong acceptance entry, or a step at the computer.` });
		say(`${clock()}  ${blue("↩")} ${bold(issue.short_id)}  ${dim("question sent back to the agent: it's the agent's to decide")}`);
		return true;
	}
	function listWaiting(): void {
		if (!waiting.length) return say(dim("Nothing is waiting on you."));
		say(bold("Waiting on you:"), ...waiting.map((i) => `  ${bold(i.short_id)}  ${i.title}${i.metadata?.["work.attention_msg"] ? `\n       ${dim(String(i.metadata["work.attention_msg"]))}` : ""}`));
	}
	return { checkWaiting, listWaiting, waiting: () => waiting };
}
