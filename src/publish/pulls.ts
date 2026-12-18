// Pull requests (publish "merge-request", src/loop/loop.ts): the approved issues the loop follows with gh each round. makePulls(deps) is
// called once by the loop, which passes the state and effects it uses: env, statusDir, wtDir, running and pending (its
// run records' maps), counters, landings (landings.json), the commands (run, must, kata, kataDo, showIssue), keepEvidence (src/loop/evidence.ts),
// the feed (say, notify, clock, clip and its colours), round, saveBoard, finishIfDone, checkLandings (src/loop/landings.ts),
// fetchMain and fastForward (src/loop/main-check.ts), draining() and gone() as getters, and only() (null, or the issues it
// follows alone: a loop running only Runs follows theirs). It returns followPulls,
// submittedHead and adoptMerging (an issue for review whose head was submitted goes to approved), merging() (board.json's
// merging) and following() (a pass in flight, which the drain waits for).
import { existsSync } from "node:fs";
import { join } from "node:path";
import { holdReason, issueOf, issueStatus, moveStatus, type KataIssue } from "../issues/status.ts";
import { messageOf } from "../issues/failure.ts";
import type { Counters } from "../loop/counters.ts";
import type { KataDo, Must, Paint, Run, Say, ShowIssue } from "../loop/types.ts";
import { atomicWrite, isRecord } from "../runtime/files.ts";
import { PR_FIELDS, prState, type PrState } from "./github.ts";
import { isCriterion } from "../issues/kind.ts";
import { closable, verificationRequired, type Closable } from "../issues/verification.ts";
import { submittedWork, type SubmittedWork } from "./published.ts";

// What the board shows of a followed issue (merging: its text, wait "approval" or "merge" while it waits on a person, and kind and
// checking, prState's); a round that couldn't follow it clears kind.
export interface Merging {
	id: string; title: string; pr: { number: number; url: string | null } | null; state: string; wait: string | null; kind: string | null;
	checking?: boolean; approvers: string[] | null; since: number | null;
}

// The loop's state and effects this part uses (src/loop/loop.ts passes them, as the header lists).
export interface PullsDeps {
	env: NodeJS.ProcessEnv;
	statusDir: string;
	wtDir: string;
	running: Map<string, { id: string }>;
	pending: Map<string, { id: string }>;
	counters: Pick<Counters, "failedRound">;
	landings: { add(id: string, sha: string): boolean };
	run: Run;
	must: Must;
	kata: (...args: string[]) => Promise<unknown>;
	kataDo: KataDo;
	showIssue: ShowIssue;
	keepEvidence: (id: string, wt: string, handoff: unknown) => Promise<string | null>;
	say: Say;
	notify: (text: string) => void;
	clock: () => string;
	clip: (text: string, n: number) => string;
	bold: Paint; blue: Paint; red: Paint; yellow: Paint; magenta: Paint; green: Paint;
	round: (what: string) => void;
	saveBoard: () => void;
	finishIfDone: () => void;
	checkLandings: () => Promise<unknown>;
	fetchMain: () => Promise<{ remote: string; tip: string }>;
	fastForward: (tip: string) => Promise<unknown>;
	draining: () => boolean;
	gone: () => boolean;
	only?: () => Set<string> | null;
}

export function makePulls({ env, statusDir, wtDir, running, pending, counters, landings, run, must, kata, kataDo, showIssue, keepEvidence, say, notify, clock, clip, bold, blue, red, yellow, magenta, green, round, saveBoard, finishIfDone, checkLandings, fetchMain, fastForward, draining, gone, only = () => null }: PullsDeps) {
	// ── pull requests (publish "merge-request") ─────────────────────────────────────────────────
	// An evaluator's roundhouse merge under a "merge-request" plan submits a pull request (its record's push "submitted",
	// src/publish/merge.ts) and leaves the issue open, approved (the evaluator's pass). It waits there, which roundhouse next never picks:
	// no slot, no session. Each round (followPulls: every tick and after each finalize) the loop reads each approved
	// issue's pull request with gh (prState, by the record's autoMerge: a record from before it is auto-merge on) and acts
	// on it: merged lands it as a local publish would (landPull);
	// failed checks send it back for work (rejected) and count a failed round toward limits.rounds; a conflict, or
	// behind a main it must be up to date with, sends it back to be rebased, uncounted; closed unmerged asks you
	// (blocked, back to ready once answered); awaiting approval (a required approval not given) and awaiting merge
	// (autoMerge false: approved, its checks done, nobody has merged it) stay approved and file nothing, the feed and
	// notify hook told once per wait (the record's notified). Only a merge closes the issue, never an approval.
	// An issue with verification records is read each round against its stored pass (src/issues/verification.ts): a
	// change while the request waits (requirements, Criteria, findings) flags the approval stale, once per reason (the
	// feed, the notify hook, a comment and the record's stale); a request that merged anyway lands main as it is, but
	// nothing is closed on the stale pass: the issue is held for you (blocked) saying it merged unverified.
	// An issue for review that isn't claimed and whose branch head is a submitted record's is
	// moved to approved here and before an evaluator would be planned (settlePublished), so a restart needs only kata and
	// the records. A failure to read or act is said once per issue and tried again the next round; the board shows each
	// followed issue with its pull request's state (merging: its text, wait "approval" or "merge" while it waits on a person,
	// and kind and checking, prState's, what the block's issue activity reads; a round that couldn't follow it clears kind).
	const merging = new Map<string, Merging>(); // id -> { id, title, pr: { number, url }, state, wait, kind, checking, approvers, since }
	const prWarned = new Map<string, string>(); // id -> the failure the feed last said for it
	let followingPulls = false;
	const prWords = (pub: SubmittedWork) => `pull request #${pub.pr.number}${pub.pr.url ? ` (${pub.pr.url})` : ""}`;
	const saveRecord = (pub: SubmittedWork, change: Record<string, unknown>) => { const { file, ...rec } = pub; atomicWrite(file, JSON.stringify({ ...rec, ...change })); };
	// branch's submitted record, while it is for the branch's head: newer commits are work an evaluator hasn't checked
	async function submittedHead(branch: unknown) {
		const sub = submittedWork(statusDir, branch);
		return sub && (await run(["git", "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).out === sub.sha ? sub : null;
	}
	// row: the issue as read (kata list's or show's); returns it as it reads after the move
	async function adoptMerging(id: string, row: unknown, pub: SubmittedWork): Promise<KataIssue> {
		await moveStatus(kataDo, id, row, ["review", "rejected"], "approved", { as: "roundhouse" });
		say(`${clock()}  ${blue("⇡")} ${bold(id)}  ${pub.branch} submitted as ${prWords(pub)}: approved, in no slot, until it merges`);
		const i = issueOf(isRecord(row) && isRecord(row.issue) ? row.issue : row);
		return { ...i, metadata: { ...i.metadata, "work.status": "approved" } };
	}
	async function followPulls() {
		if (followingPulls || draining() || gone()) return;
		followingPulls = true;
		round("merging");
		try {
			const open = await kata("list", "--status", "open", "--limit", "0");
			prWarned.delete("");
			const seen = new Set<string>(), mine = only();
			const rows = isRecord(open) ? open.issues : open;
			if (!Array.isArray(rows)) throw new TypeError("kata list printed no issues");
			for (const row of rows) {
				let i = issueOf(row);
				const id = i.short_id;
				if (!id || (mine && !mine.has(id))) continue;
				const branch = i.metadata?.["work.branch"];
				// owned: its evaluator is still in roundhouse merge (it hands off approved first, in every publish mode)
				const tracked = issueStatus(i) === "approved" && !i.owner;
				if (!tracked && !(issueStatus(i) === "review" && !i.owner)) continue;
				let pub: SubmittedWork | null = null;
				try {
					if (tracked) pub = submittedWork(statusDir, branch);
					else if ((pub = await submittedHead(branch))) i = await adoptMerging(id, i, pub); // followed as it now is
					else continue;
					seen.add(id);
					if (!pub) throw new Error(`no submitted pull request is recorded for ${branch ?? "its work.branch"} (${join(statusDir, "published")})`);
					await followPull(id, i, pub);
					prWarned.delete(id);
				} catch (e) {
					const why = messageOf(e);
					merging.set(id, { ...(merging.get(id) ?? { id, title: i.title ?? id, pr: pub ? { number: pub.pr.number, url: pub.pr.url ?? null } : null, wait: null, approvers: null, since: null }), state: `not followed: ${why}`, kind: null });
					if (prWarned.get(id) !== why) say(red(`${clock()}  ✗ ${bold(id)}  merging: ${why}; tried again next round`));
					prWarned.set(id, why);
				}
			}
			for (const id of merging.keys()) if (!seen.has(id)) merging.delete(id);
		} catch (e) {
			const why = messageOf(e);
			if (prWarned.get("") !== why) say(red(`${clock()}  merging: ${why}; tried again next round`));
			prWarned.set("", why);
		} finally { followingPulls = false; saveBoard(); round("merging done"); finishIfDone(); }
	}
	async function followPull(id: string, i: KataIssue, pub: SubmittedWork) {
		const n = pub.pr.number;
		const shown = await showIssue(id), vouched = verificationRequired(shown) ? closable(shown, [pub.sha]) : null;
		const stale = vouched && "problems" in vouched ? vouched.problems.join("; ") : null;
		const out = await must(["gh", "pr", "view", String(n), "--json", PR_FIELDS], { env: { ...env, GH_PROMPT_DISABLED: "1" } });
		let st: PrState;
		try { st = prState(JSON.parse(out), pub.autoMerge !== false); } catch { throw new Error(`gh pr view ${n} printed no JSON: ${clip(out, 200)}`); }
		if (st.kind === "merged") return landPull(id, pub, vouched);
		if (stale && pub.stale !== stale) {
			const text = `${id}'s approval of ${prWords(pub)} is stale: ${stale}. It hasn't merged; close it, or let ${id} be verified again before it merges.`;
			await kataDo(["comment", id, "-m", `roundhouse: ${text}`], "roundhouse");
			say(`${clock()}  ${yellow("⚑")} ${bold(id)}  ${text}`);
			notify(text);
			saveRecord(pub, { stale });
			pub = { ...pub, stale };
		}
		const wait = st.kind === "review" ? "approval" : st.kind === "merge" ? "merge" : null;
		const approvers = st.kind === "review" ? st.approvers : null;
		merging.set(id, { id, title: i.title ?? id, pr: { number: n, url: pub.pr.url ?? null }, state: st.text, wait, kind: st.kind, checking: st.kind === "pending" ? st.checking : false, approvers, since: Date.parse(pub.at) || null });
		if (st.kind === "pending") return;
		if (st.kind === "review" || st.kind === "merge") {
			if (pub.notified === st.kind) return;
			const who = approvers?.length ? approvers.join(", ") : `anyone allowed to ${wait === "approval" ? "approve" : "merge"} pull requests in the repository`;
			const next = wait === "merge" ? "can merge it; it stays open until then" : pub.autoMerge === false ? "can approve it, and then someone merges it" : "can approve it, and it merges once approved";
			say(`${clock()}  ${yellow("⏸")} ${bold(id)}  ${prWords(pub)} is ${st.text}: ${who} ${next}`);
			notify(`${id} ${wait === "merge" ? "waits for someone to merge it" : "waits for review"}: ${prWords(pub)}; ${who} ${next}.`);
			return saveRecord(pub, { notified: st.kind });
		}
		// back to work, the record last, so a retry finds it again. Closed unmerged is held (blocked), back to ready once answered.
		const back = async (to: string, why: string, cause: string | null = null) => {
			await moveStatus(kataDo, id, i, "approved", to, { comment: why, as: "roundhouse", cause, ...(to === "blocked" ? { before: "ready", attention: "needs-human", reason: holdReason(why) } : {}) });
			saveRecord(pub, { push: "returned", outcome: st.kind });
			merging.delete(id);
		};
		if (st.kind === "closed") {
			await back("blocked", `roundhouse: ${prWords(pub)} was closed without merging, so ${pub.branch} isn't on main: should it be reworked and submitted again, or should ${id} be closed?`);
			return say(`${clock()}  ${yellow("⚑")} ${bold(id)}  ${prWords(pub)} was closed without merging: needs you`);
		}
		// An epic's request (pub.epic) has no session to rework it: what blocks its merge waits for a person, who fixes the
		// epic's branch and replies; the loop then submits it again (src/loop/epics.ts).
		if (pub.epic) {
			await back("blocked", `roundhouse: ${prWords(pub)} for epic ${id} can't merge: ${st.kind === "conflict" ? `it ${st.text}` : `its checks failed (${st.checks.map((c) => c.name).join(", ")})`}. Fix ${pub.branch} (rebase it onto main, or fix what fails), then reply: the epic is submitted again.`);
			return say(`${clock()}  ${yellow("⚑")} ${bold(id)}  ${prWords(pub)} can't merge: needs you`);
		}
		if (st.kind === "conflict") {
			await back("rejected", `roundhouse: ${prWords(pub)} can't merge: it ${st.text}. Rebase ${pub.branch} onto main, resolve what conflicts, check the work again and hand it off; the evaluator submits it again. This isn't a failed round.`, "conflict");
			return say(`${clock()}  ${magenta("↺")} ${bold(id)}  ${prWords(pub)} ${st.text}: back to rebase`);
		}
		counters.failedRound(`pr ${n} ${pub.sha}`, id);
		await back("rejected", `roundhouse: ${prWords(pub)} can't merge: its checks failed.\n${st.checks.map((c) => `- ${c.name}${c.url ? `: ${c.url}` : ""}`).join("\n")}\nFix them on ${pub.branch} and hand it off; the evaluator submits it again. This counts as a failed round (limits.rounds).`, "verification");
		say(`${clock()}  ${magenta("↺")} ${bold(id)}  ${prWords(pub)}: ${st.checks.map((c) => c.name).join(", ")} failed: needs work`);
	}
	// A merged pull request lands as a local publish does: main fetched and fast-forwarded, the acceptance entries (the
	// evaluator verified each; with verification records, those its still-valid pass vouches for) and the issue closed with
	// the pull request as evidence, the worktree and branch removed once main has them and what its handoffs cite of
	// .evidence/ is the issue's attachments (src/loop/evidence.ts: a failed upload keeps the worktree), and the landing's tied
	// issues checked (checkLandings). One whose pass went stale while it waited merged all the same: main takes it, the
	// issue is held for you naming why, and nothing is closed as verified.
	async function landPull(id: string, pub: SubmittedWork, vouched: Closable | null) {
		const url = pub.pr.url ? ["--pr", pub.pr.url] : [];
		const { remote, tip } = await fetchMain();
		if ((await run(["git", "merge-base", "--is-ancestor", pub.sha, tip])).code !== 0) throw new Error(`${prWords(pub)} merged, but ${remote}'s main (${tip.slice(0, 8)}) doesn't contain ${pub.sha.slice(0, 8)}`);
		await fastForward(tip);
		const shown = await showIssue(id);
		if (vouched && "problems" in vouched) {
			const why = `roundhouse: ${prWords(pub)} merged ${pub.branch} at ${pub.sha} into main (${tip.slice(0, 12)}), but its approval was stale: ${vouched.problems.join("; ")}. Nothing is closed as verified. Verify what main now has against ${id}'s requirements, then close its criteria and ${id}, or reply with what is missing.`;
			await moveStatus(kataDo, id, shown.issue, "approved", "blocked", { comment: why, as: "roundhouse", before: "review", attention: "needs-human", reason: holdReason(why) });
			saveRecord(pub, { push: "merged", merged: tip, outcome: "stale" });
			merging.delete(id);
			if (landings.add(id, pub.sha)) void checkLandings();
			return say(`${clock()}  ${yellow("⚑")} ${bold(id)}  ${prWords(pub)} merged with a stale approval: main is at ${tip.slice(0, 8)}, needs you`);
		}
		const ids = vouched ? vouched.ids : shown.children.flatMap((c) => (c.status !== "closed" && isCriterion(c) && c.short_id ? [c.short_id] : []));
		for (const cid of ids)
			await kataDo(["close", cid, "--done", "--commit", pub.sha, ...url, "-m", `roundhouse: the evaluator verified this at ${pub.sha}, and ${prWords(pub)} merged it into main.`], "roundhouse");
		// the remote merged already: an open Task (reopened, or added by hand, after the pass) or any other open child
		// holds the issue for you, named, and is never closed for it; a retry closes nothing twice (the record says merged)
		const open = (await showIssue(id)).children.filter((c) => c.status !== "closed");
		if (open.length) {
			const why = `roundhouse: ${prWords(pub)} merged ${pub.branch} at ${pub.sha} into main (${tip.slice(0, 12)}), but ${open.map((c) => c.short_id).join(", ")} ${open.length === 1 ? "is" : "are"} still open, so ${id} can't close. Nothing else is closed for it: finish or retire ${open.length === 1 ? "it" : "them"}, then close ${id}.`;
			await moveStatus(kataDo, id, shown.issue, "approved", "blocked", { comment: why, as: "roundhouse", before: "review", attention: "needs-human", reason: holdReason(why) });
			saveRecord(pub, { push: "merged", merged: tip, outcome: "held" });
			merging.delete(id);
			if (landings.add(id, pub.sha)) void checkLandings();
			return say(`${clock()}  ${yellow("⚑")} ${bold(id)}  ${prWords(pub)} merged, but ${open.map((c) => c.short_id).join(", ")} still open: main is at ${tip.slice(0, 8)}, needs you`);
		}
		await kataDo(["close", id, "--done", "--commit", pub.sha, ...url, "-m", `roundhouse: ${prWords(pub)} merged ${pub.branch} at ${pub.sha} into main (${tip.slice(0, 12)}), so it's closed.`], "roundhouse");
		saveRecord(pub, { push: "merged", merged: tip });
		merging.delete(id);
		const notes: string[] = [];
		const wt = join(wtDir, id);
		if (existsSync(wt) && ![...running.values(), ...pending.values()].some((r) => r.id === id)) {
			const behind = (await run(["git", "merge-base", "--is-ancestor", "HEAD", "main"], { cwd: wt })).code;
			const unkept = behind ? null : await keepEvidence(id, wt, shown.issue.metadata?.["work.handoff"]);
			const kept = behind || unkept || (await run(["git", "worktree", "remove", wt])).code;
			notes.push(kept ? `kept ${wt}${unkept ? `: ${unkept}` : ""}` : `removed ${wt}`);
		}
		if (!(await run(["git", "branch", "-d", pub.branch])).code) notes.push(`deleted ${pub.branch}`);
		if (landings.add(id, pub.sha)) void checkLandings();
		say(green(`${clock()}  ✓ ${bold(id)}  ${prWords(pub)} merged: main is at ${tip.slice(0, 8)} and ${id} is closed${notes.length ? `; ${notes.join(", ")}` : ""}`));
	}
	return { followPulls, submittedHead, adoptMerging, merging: () => [...merging.values()], following: () => followingPulls };
}
