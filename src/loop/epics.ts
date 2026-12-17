// Epics (src/publish/plan.ts): the loop publishes each epic root's branch once, after its issues. makeEpics(deps) is
// called once by the loop, which passes what it uses: statusDir, root, wtDir, tool and env; the commands (run, must,
// kataDo, escalate, showIssue); makeTree(wt, branch) (a worktree with branch checked out, made as a session's);
// submittedHead and followPulls (src/publish/pulls.ts); landings and checkLandings; the feed (say, clock and its colours);
// and draining(), gone() and held() (the roots no new publication may start for: a paused or stopping Run's, read when
// asked) as getters. It returns checkEpics(only), run each round beside admission (only: a Set of the roots to look at,
// null for every one), publishing() (a publication in flight, which the drain waits for) and busy(id) (a check or a
// publication of id in flight: a stopping Run of it ends only once neither is).
//
// Each round, for every kept epic root that is open, unowned, not held for you and not held by a paused or stopping Run (held(), read again just before a publication starts): while any of its descendants is open
// (read live: one added since the epic started counts, one moved away doesn't) it waits, said once. Once all are closed
// it asks epicState whether publishing is safe: integrated work detached from the epic, or integrated by an issue that
// closed without delivering, still in its tip; a done issue's integrated work no longer in it (or not provable: a damaged
// record, a deleted branch with no record); or nothing integrated at all holds the epic for you (blocked, needs you) and
// publishes nothing, until a person fixes it or accepts each problem (roundhouse reply <epic> --accept <key>). Otherwise it makes the epic's worktree with its branch checked
// out, records the branch as the epic's work.branch, moves it to approved and runs roundhouse merge <branch> --verified
// <tip> (not as a session): merge reads the membership once more under its lock, checks the assembled epic on main (rebased
// when main moved meanwhile) and fast-forwards main, or for publish "merge-request" opens or reuses one pull request that
// followPulls then follows like an issue's. The epic is closed only once main has its branch's head, never on a submit or
// an approval; a failed merge holds it for you with its output. A loop that stopped after main took the branch but
// before the close runs merge again, which says it is already published: the epic closes once, and nothing publishes twice.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { issueStatus, moveStatus, waitsOnYou } from "../issues/status.ts";
import { epicState } from "../publish/epic.ts";
import { rootPlans } from "../publish/plan.ts";
import type { RootPlan } from "../publish/plan.ts";
import { messageOf } from "./types.ts";
import type { KataDo, Must, Paint, Run, Say, ShowIssue, KataShow } from "./types.ts";

// A kept epic plan (src/publish/plan.ts).
export type EpicPlan = RootPlan;
export interface EpicsDeps {
	statusDir: string; root: string; wtDir: string; tool: string; env: NodeJS.ProcessEnv;
	run: Run; must: Must; kataDo: KataDo;
	escalate: (id: string, text: string, opts?: { cause?: string }) => Promise<unknown>;
	showIssue: ShowIssue;
	makeTree: (wt: string, branch: string) => Promise<unknown>;
	submittedHead: (branch: string) => Promise<unknown>;
	followPulls: () => Promise<unknown> | void;
	landings: { add(id: string, sha: string): boolean };
	checkLandings: () => Promise<unknown>;
	say: Say; clock: () => string;
	green: Paint; yellow: Paint; red: Paint; bold: Paint; dim: Paint;
	finishIfDone?: () => void;
	draining: () => boolean; gone: () => boolean;
	held?: () => Set<string>;
}
export interface Epics { checkEpics(only?: Set<string> | null): Promise<void>; publishing(): boolean; busy(id: string): boolean }

export function makeEpics({ statusDir, root, wtDir, tool, env, run, must, kataDo, escalate, showIssue, makeTree, submittedHead, followPulls, landings, checkLandings, say, clock, green, yellow, red, bold, dim, finishIfDone = () => {}, draining, gone, held = () => new Set() }: EpicsDeps): Epics {
	const publishing = new Set<string>(), checking = new Set<string>(); // checking: overlapping rounds never check one root at once
	const told = new Map<string, string>(); // id -> what the feed last said of it, so a wait that repeats each round is said once
	const once = (id: string, text: string, show: (text: string) => void) => { if (told.get(id) !== text) show(text); told.set(id, text); };
	const git = (a: string[]) => run(["git", ...a]);
	const inMain = async (sha: string) => (await git(["merge-base", "--is-ancestor", sha, "refs/heads/main"])).code === 0;

	async function checkEpics(only: Set<string> | null = null) {
		if (draining() || gone()) return;
		for (const { id, plan } of rootPlans(statusDir)) {
			if (only && !only.has(id)) continue;
			if (publishing.has(id) || checking.has(id) || held().has(id)) continue;
			checking.add(id);
			try { await checkEpic(id, plan); } catch (e) { once(id, messageOf(e), (t) => say(red(`${clock()}  ✗ ${bold(id)}  epic: ${t}; tried again next round`))); } finally { checking.delete(id); }
		}
	}

	async function checkEpic(id: string, plan: EpicPlan) {
		const shown = await showIssue(id), i = shown.issue;
		if (i.status === "closed" || i.owner || issueStatus(shown) === "blocked" || waitsOnYou(shown)) return;
		const head = await git(["rev-parse", "--verify", "-q", `refs/heads/${plan.branch}`]);
		if (head.code) {
			await escalate(id, `roundhouse: epic ${id}'s branch ${plan.branch} is gone, and the work integrated into it with it; nothing was published. Restore it (it started at ${plan.epicBase}), then reply.`);
			return say(`${clock()}  ${yellow("⚑")} ${bold(id)}  its epic branch ${plan.branch} is gone: needs you`);
		}
		const tip = head.out;
		if (issueStatus(shown) === "approved" && (await submittedHead(plan.branch))) return; // its pull request is followed (followPulls)
		// Main already has it (a loop that stopped after publishing it, before closing it): merge says so, and the epic closes.
		if (!(issueStatus(shown) === "approved" && tip !== plan.epicBase && (await inMain(tip)))) {
			const st = await epicState({ id, plan, statusDir, show: showIssue, git, tip });
			if (st.open.length) return once(id, `waits for ${st.open.join(", ")}`, (t) => say(`${clock()}  ${dim("⏸")} ${bold(id)}  ${dim(`epic ${t}`)}`));
			if (st.problems.length) {
				await escalate(id, `roundhouse: epic ${id} can't publish ${plan.branch}: ${st.problems.join("; ")}. Nothing was published and ${plan.branch} is kept as it is; reply once that's resolved and it is tried again.`, { cause: "publication" });
				return say(`${clock()}  ${yellow("⚑")} ${bold(id)}  epic can't publish safely: needs you`);
			}
		}
		if (held().has(id)) return; // paused or stopped while this round read it: nothing starts on the Run's behalf
		publishing.add(id);
		told.delete(id);
		void publish(id, plan, tip, shown).catch((e) => say(red(`${clock()}  ✗ ${bold(id)}  publishing epic: ${messageOf(e)}; tried again next round`))).finally(() => { publishing.delete(id); finishIfDone(); });
	}

	async function publish(id: string, plan: EpicPlan, tip: string, shown: KataShow) {
		const wt = join(wtDir, id);
		if (!existsSync(wt)) await makeTree(wt, plan.branch);
		if (shown.issue.metadata?.["work.branch"] !== plan.branch) await kataDo(["meta", "set", id, "work.branch", plan.branch], "roundhouse");
		if (issueStatus(shown) !== "approved") await moveStatus(kataDo, id, shown, issueStatus(shown), "approved", { as: "roundhouse", comment: `roundhouse: every issue of epic ${id} is closed and integrated into ${plan.branch} at ${tip}: publishing it (${plan.publish}${plan.publish === "merge-request" ? `, auto-merge ${plan.autoMerge ? "on" : "off"}` : ""}).` });
		say(`${clock()}  ${bold(id)}  publishing epic ${plan.branch} at ${tip.slice(0, 8)}…`);
		const { ROUNDHOUSE_SESSION: _, ROUNDHOUSE_MANAGED: __, BUN_FEATURE_FLAG_NO_ORPHANS: ___, ...menv } = env;
		const r = await run([process.execPath, join(tool, "bin/roundhouse"), "merge", plan.branch, "--verified", tip], { cwd: root, env: menv, timeout: 0 });
		const out = [r.out, r.err].filter(Boolean).join("\n");
		if (r.code) {
			await escalate(id, `roundhouse: publishing epic ${id} (${plan.branch} at ${tip}) failed (exit ${r.code}); main is untouched:\n${out.split("\n").slice(-20).join("\n")}\nReply once it's fixed and it is tried again.`);
			return say(red(`${clock()}  ✗ ${bold(id)}  publishing epic ${plan.branch} failed: needs you`));
		}
		if (/^SUBMITTED: /m.test(out)) {
			say(`${clock()}  ${bold(id)}  epic ${plan.branch} submitted: ${(out.split("\n").find((l) => l.startsWith("SUBMITTED: ")) ?? "").slice("SUBMITTED: ".length)}`);
			return void followPulls();
		}
		// merge may have rebased the branch onto main (and moved it there): what main has is the branch's head now.
		const landed = await must(["git", "rev-parse", "--verify", `refs/heads/${plan.branch}`]);
		if (!(await inMain(landed))) throw new Error(`roundhouse merge exited 0 but main doesn't contain ${plan.branch} at ${landed.slice(0, 12)}`);
		const main = await must(["git", "rev-parse", "--verify", "refs/heads/main"]);
		await kataDo(["close", id, "--done", "--commit", landed, "-m", `roundhouse: epic ${id} is published: ${plan.branch} at ${landed} is on main (${main.slice(0, 12)}). Each of its issues was verified as it integrated, and the assembled epic passed the check before main took it.`], "roundhouse");
		const notes: string[] = [];
		if (!(await run(["git", "worktree", "remove", wt])).code) notes.push(`removed ${wt}`);
		if (!(await run(["git", "branch", "-d", plan.branch])).code) notes.push(`deleted ${plan.branch}`);
		if (landings.add(id, landed)) void checkLandings();
		say(green(`${clock()}  ✓ ${bold(id)}  epic published: main is at ${main.slice(0, 8)} and ${id} is closed${notes.length ? `; ${notes.join(", ")}` : ""}`));
	}

	return { checkEpics, publishing: () => publishing.size > 0, busy: (id: string) => checking.has(id) || publishing.has(id) };
}
