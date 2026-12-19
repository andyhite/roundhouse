// Finalizing a session once it ends: what it left, the status moves, counters and records that follow.
import { rmSync } from "node:fs";
import { buildHandoff, sigOf, snapshot, validBranch } from "../issues/handoff.ts";
import { moveStatus } from "../issues/status.ts";
import { runEnvFile, tabName } from "./sessions.ts";
import { appendOnce } from "../runtime/files.ts";
import { retry } from "../runtime/retry.ts";
import { readReported } from "../status/reported.ts";
import { flagOf, messageOf } from "./types.ts";
import type { ExecutionHost } from "./host.ts";
import type { LogRecord, OmpUsage, Records, RunRecord } from "./records.ts";
import type { Counters } from "./counters.ts";
import type { KataDo, Must, Role, Run, ShowIssue } from "./types.ts";

// What finalize needs of the loop (runs.ts builds it): the commands, the claim's release, the run's lock, the host its
// handle is closed or labelled on, and what records the outcome: usage, what the session spent (the harness's word).
// Every optional member is a step the caller may leave out.
export interface FinalizeCtx {
	run: Run; must: Must; show: ShowIssue; kataDo: KataDo;
	escalate: (id: string, text: string) => Promise<unknown>;
	clearWorking: (id: string, role: Role, token: string | null) => Promise<void>;
	release: (id: string, role: Role, token: string | null) => Promise<void>;
	lock: null | { command: string; holder: () => Promise<string>; recover: (session: string) => Promise<unknown> };
	host: Pick<ExecutionHost, "close" | "label">;
	records: Pick<Records, "save" | "remove">; counters: Counters; logFile: string;
	onFinished?: (record: LogRecord, rec: RunRecord) => void;
	landed?: (id: string, sha: string) => unknown;
	keepEvidence?: (id: string, wt: string, handoff: unknown) => Promise<string | null>;
	retry: { tries: number; delay: number; sleep: (ms: number) => Promise<unknown> };
	now?: () => number;
	usage?: (rec: RunRecord) => OmpUsage | null;
}

// Every step is recorded in rec.done as it completes, so a crash or a transient failure resumes
// where it stopped; the issue's claim is released last. Throws on a transient failure: the record
// stays "finalizing" and the caller runs it again. Returns with rec.state "recovery" when the app
// lock couldn't be recovered: the worktree and the claim stay until it can.
export async function finalize(ctx: FinalizeCtx, rec: RunRecord): Promise<RunRecord> {
	const R = <T>(fn: () => Promise<T>): Promise<T> => retry(fn, ctx.retry);
	// A mutation that timed out may have happened: it is never replayed; the caller blocks the record.
	const M = async <T>(fn: () => Promise<T>): Promise<T> => { try { return await R(fn); } catch (e) { if (e instanceof Error && flagOf(e, "timedOut")) Object.assign(e, { ambiguous: true }); throw e; } };
	rec.done ??= {}; rec.notes ??= [];
	rec.state = "finalizing";
	ctx.records.save(rec);
	const once = async (name: string, fn: () => unknown) => {
		if (rec.done[name]) return;
		await fn();
		rec.done[name] = true;
		ctx.records.save(rec);
	};
	const code = rec.exit;

	// The project's lock (config lock): recovery decides whether it's safe to free; unknown means not.
	if (!rec.done.lock) {
		try {
			const lock = ctx.lock;
			if (lock && (await R(() => lock.holder())) === rec.session) {
				await lock.recover(rec.session);
				rec.notes.push("recovered the lock it held");
			}
			rec.lockPending = null;
			rec.done.lock = true;
		} catch (e) {
			rec.lockPending = messageOf(e);
			if (!rec.lockEscalated) {
				rec.lockEscalated = true;
				await ctx.escalate(rec.id, `roundhouse: the ${rec.role} session ended but its lock (session ${rec.session}) couldn't be recovered: ${messageOf(e)}. Its worktree stays. Run ROUNDHOUSE_SESSION=${rec.session} ${ctx.lock?.command} release, then reply.`).catch(() => {});
			}
		}
		ctx.records.save(rec);
	}

	// The stash is named for this run and that intent is saved before the push, so a crash or a timed-out
	// push is reconciled by looking for the stash, never by pushing again blind or by skipping the handoff.
	const hasStash = async (label: string) => (await R(() => ctx.must(["git", "stash", "list", "--format=%gs"], { cwd: rec.wt }))).split("\n").some((subject) => subject.endsWith(`: ${label}`)); // git's subject is "On <branch>: <label>"
	await once("stash", async () => {
		if (!rec.stashIntent) {
			let dirty = "";
			try { dirty = await R(() => ctx.must(["git", "status", "--porcelain"], { cwd: rec.wt })); } catch (e) { rec.preserve = `couldn't read git status: ${messageOf(e)}`; }
			if (!dirty) return;
			try {
				const branch = (await R(() => ctx.must(["git", "branch", "--show-current"], { cwd: rec.wt }))) || "a detached HEAD";
				rec.stashIntent = { branch, label: `roundhouse: ${rec.role} ${rec.id} left these on ${branch} [${rec.runId}]` };
			} catch (e) { return void (rec.preserve = `couldn't read the branch: ${messageOf(e)}`); }
			ctx.records.save(rec);
		} else if (await hasStash(rec.stashIntent.label)) { // an earlier attempt finished the push
			rec.stashed = rec.stashIntent;
			return void rec.notes.push("left uncommitted changes: stashed");
		}
		const intent = rec.stashIntent;
		if (!intent) return; // set above, or this returned
		const { label } = intent;
		try {
			const dirty = await R(() => ctx.must(["git", "status", "--porcelain"], { cwd: rec.wt }));
			if (!dirty) return void (rec.preserve = `a stash "${label}" was started but isn't in git stash list and the worktree is clean`);
			await R(() => ctx.must(["git", "stash", "push", "--include-untracked", "-m", label], { cwd: rec.wt }));
			rec.stashed = intent;
			rec.notes.push("left uncommitted changes: stashed");
		} catch (e) {
			if (await hasStash(label).catch(() => false)) { rec.stashed = intent; rec.notes.push("left uncommitted changes: stashed"); }
			else rec.preserve = `stash failed: ${messageOf(e)}`;
		}
	});
	await once("stash-escalate", async () => {
		const stashed = rec.stashed;
		if (stashed) await M(() => ctx.escalate(rec.id, `roundhouse: the ${rec.role} session ended with uncommitted changes on ${stashed.branch}. They're in git stash as "${stashed.label}": apply them there (git stash list) or drop them, then reply.`));
		else if (rec.preserve) await M(() => ctx.escalate(rec.id, `roundhouse: couldn't verify or stash the ${rec.role} session's worktree (${rec.preserve}). It's left as it is at ${rec.wt}: check it, then reply.`));
	});

	await once("show", async () => {
		const shown = await R(() => ctx.show(rec.id));
		const wb = shown.issue.metadata?.["work.branch"];
		const head = (await ctx.run(["git", "rev-parse", "--verify", "--quiet", wb ? `refs/heads/${String(wb)}` : "HEAD"], { cwd: rec.wt })).out || null;
		rec.after = snapshot(shown, head);
	});
	const after = rec.after;
	if (!after) throw new Error(`${rec.id}: no snapshot of the issue after its session`);
	const branch = after.branch ? String(after.branch) : "";

	// Approved work belongs on its target (main, or for an epic's issue its epic's branch: rec.target), but the evaluator
	// merges it. A closed issue whose branch isn't an ancestor of the target goes back to the evaluator (a technical
	// problem, not the human's).
	const target = rec.target ?? "main";
	await once("land", async () => {
		if (after.status !== "closed") return;
		// Closed work that can't be proven in main goes back to the evaluator, never silently accepted.
		const reopen = async (why: string, note: string) => {
			try { await M(() => ctx.kataDo(["reopen", rec.id], "roundhouse")); } catch (e) { if (flagOf(e, "ambiguous") || (await ctx.show(rec.id)).issue.status !== "open") throw e; }
			await M(() => moveStatus(ctx.kataDo, rec.id, null, null, "review", { comment: `roundhouse: ${why}`, as: "roundhouse" }));
			after.status = "open";
			after.work = "review";
			rec.notes.push(note);
		};
		if (branch && !validBranch(branch)) return reopen(`the issue was closed with work.branch "${branch}", which isn't a usable branch name (main or not a plain git branch name), so nothing shows its work reached main. Evaluator: find the real branch, set work.branch to it, revalidate, and merge with roundhouse merge <branch> --verified <sha>.`, `work.branch "${branch}" isn't a usable branch: reopened for the evaluator`);
		if (!branch) { // nothing to merge: fine only if the worktree holds nothing main lacks
			const head = await ctx.run(["git", "merge-base", "--is-ancestor", "HEAD", target], { cwd: rec.wt });
			if (head.code === 0) return void (rec.reachable = true);
			if (head.code !== 1) throw new Error(`git merge-base: ${head.err || head.code}`);
			return reopen(`the issue was closed with no work.branch, and its worktree has commits main lacks. Evaluator: find them in ${rec.wt}, revalidate, and merge with roundhouse merge <branch> --verified <sha>.`, "closed without a branch and its commits aren't in main: reopened for the evaluator");
		}
		const ref = await ctx.run(["git", "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
		if (ref.code === 1) return reopen(`the issue was closed but ${branch} doesn't exist locally, so it can't be shown to be in main. Evaluator: revalidate, recover or recreate the branch, then merge with roundhouse merge <branch> --verified <sha>.`, `no local ${branch}: reopened for the evaluator to revalidate; worktree kept`);
		if (ref.code) throw new Error(`git rev-parse: ${ref.err || ref.code}`);
		const anc = await ctx.run(["git", "merge-base", "--is-ancestor", ref.out, target]); // the sha: a bare heads/foo would resolve to refs/heads/foo first
		if (anc.code === 0) { rec.landed = rec.reachable = true; return void rec.notes.push(`${branch} is in ${target}`); }
		if (anc.code !== 1) throw new Error(`git merge-base: ${anc.err || anc.code}`);
		await reopen(`${branch} was closed but isn't in ${target}. Evaluator: revalidate it, then merge it with roundhouse merge ${branch} --verified ${ref.out} before closing.`, `${branch} isn't in ${target}: reopened for the evaluator to revalidate and merge`);
	});

	await once("counted", () => {
		if (code !== 0) return void ctx.counters.infraFail(rec.runId);
		const sentBack = after.status !== "closed" && (after.work === "rejected" || (after.work === "blocked" && after.before === "rejected"));
		ctx.counters.session(rec.runId, { role: rec.role, id: rec.id, progressed: !rec.pre || sigOf(rec.pre) !== sigOf(after), sentBack });
	});
	rec.handoff ??= buildHandoff(rec.pre, after);

	if (rec.lockPending) {
		rec.state = "recovery";
		rec.notes.push(`lock recovery pending (${rec.lockPending}): worktree and claim kept`);
		ctx.records.save(rec);
		return rec;
	}

	// A worktree goes only when its issue is closed and every commit is provably in main; any
	// doubt (no local branch, a hold, a failed session, a git error) keeps it. Never --force.
	const tab = rec.tab ?? "";
	await once("cleanup", async () => {
		if (code !== 0) {
			if (code !== undefined && code > 0) { const why = await ctx.host.label(tab, tabName(rec.title, rec.role, rec.id, true)).catch(messageOf); if (why) rec.notes.push(`couldn't rename its tab: ${why}`); }
			return void rec.notes.push(`its tab and ${rec.wt} stay for you to read`);
		}
		await ctx.host.close(tab).catch((e: unknown) => rec.notes.push(`couldn't close its tab: ${messageOf(e)}`));
		if (rec.preserve) return void rec.notes.push(`kept ${rec.wt}: ${rec.preserve}`);
		if (rec.stashed) return void rec.notes.push(`kept ${rec.wt} and its branch: the stash "${rec.stashed.label}" needs your decision`);
		if (after.status !== "closed" || !rec.reachable) return; // open: the next session reuses it
		// The branch may not be what's checked out: the worktree's own HEAD must be in main too.
		const head = await ctx.run(["git", "merge-base", "--is-ancestor", "HEAD", target], { cwd: rec.wt });
		if (head.code !== 0) return void rec.notes.push(`kept ${rec.wt}: its HEAD ${head.code === 1 ? `has commits ${target} lacks` : "couldn't be checked"}`);
		// What its handoffs cite of .evidence/ becomes the issue's attachments first (src/loop/evidence.ts): a failed upload keeps the worktree.
		const unkept = await ctx.keepEvidence?.(rec.id, rec.wt, after.meta.handoff);
		if (unkept) return void rec.notes.push(`kept ${rec.wt}: ${unkept}`);
		const r = await ctx.run(["git", "worktree", "remove", rec.wt]);
		if (r.code) return void rec.notes.push(`kept ${rec.wt}: ${r.err || r.out}`);
		if (rec.landed && !(await ctx.run(["git", "branch", "-d", branch])).code) rec.notes.push(`deleted ${branch}`);
	});

	// The claim stays until everything above is finished; only then is the issue free again.
	await once("release", async () => {
		await R(() => ctx.clearWorking(rec.id, rec.role, rec.token ?? null));
		await R(() => ctx.release(rec.id, rec.role, rec.token ?? null));
	});

	// A landing is queued for the check of the open issues tied to it (makeLandings), as a step of its own before the
	// log, so a loop that stops between them still checks it, once.
	await once("landing", () => { if (rec.landed && after.head) ctx.landed?.(rec.id, after.head); });

	await once("log", () => {
		// fallback: the model omp switched to on a provider failure, so what ran isn't only `model`
		const fallback = rec.fallback ?? (rec.stateFile ? readReported(rec.stateFile)?.fallback?.to : undefined);
		const record: LogRecord = { runId: rec.runId, start: new Date(rec.start).toISOString(), end: new Date(ctx.now?.() ?? Date.now()).toISOString(), role: rec.role, id: rec.id, title: rec.title, model: rec.model, ...(rec.preset !== undefined && { preset: rec.preset }), modelRole: rec.modelRole, resolved: rec.resolved, ...(rec.tier ? { tier: rec.tier, tierP: rec.tierP } : {}), ...(fallback && { fallback }), ...(rec.cause && { cause: rec.cause }), ...(rec.scope && { scope: rec.scope }), ...(rec.attempt?.host && { host: rec.attempt.host }), exit: code, status: after.status, work: after.work ?? null, labels: after.labels, landed: Boolean(rec.landed), handoff: rec.handoff, notes: rec.notes, wt: rec.wt, omp: ctx.usage?.(rec) ?? null };
		appendOnce(ctx.logFile, record);
		rec.final = record;
		ctx.onFinished?.(record, rec);
	});
	rec.state = "done";
	ctx.records.remove(rec.runId);
	for (const f of [rec.statusFile, rec.ompFile, rec.stateFile, rec.inboxFile, rec.inboxFile && `${rec.inboxFile}.offset`, rec.inboxFile && `${rec.inboxFile}.answers`, rec.configFile, rec.configFile && runEnvFile(rec.configFile)]) if (f) rmSync(f, { force: true });
	return rec;
}
