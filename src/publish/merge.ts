// roundhouse merge <branch> --verified <full-sha>: publishes a VERIFIED branch candidate to main by fast-forward only;
// never creates merge commits. <full-sha> is the caller's attestation that it checked/walked exactly that commit. If
// main already contains <full-sha>, it says so and exits 0 at once: nothing to check or publish, no verification wait
// (checked first, and again whenever main is reread); it records that as push "already" when <full-sha> has no record
// yet. Otherwise refuses (main untouched, exit 1) unless: sha == branch
// HEAD, branch worktree clean, main is an ancestor of sha (stale/divergent: rebase the branch onto main, then recheck
// and re-walk affected slices).
// Then takes the publish lock (one merge at a time per repo) and holds it through the check, the fast-forward and the
// push, so no landing can throw away a check in flight.
// The train: a merge waiting for the lock lists itself in <project state dir>/merge-queue/<pid>.json. The
// merge that takes the lock claims every live waiter (renamed <pid>.claimed.json; a claimed one no longer times out,
// it waits for its outcome) and stacks them after its own candidate in arrival order: a member the stack's tip is an
// ancestor of stays as it is, any other (main moved past it while it waited) is rebased onto the tip, its own commits
// only, in a detached worktree of this merge's own (<project state dir>/train-<pid>), made as the loop makes a session's
// (src/loop/worktrees.ts: omp worktree add as a clone of the main checkout unless main's config sets clone false, then its
// shared paths linked), so a check that needs ignored files or shared paths runs there as it does in a session; one
// that doesn't rebase cleanly is left out. The check runs once on the tip; on a pass main fast-forwards to exactly that tip, and each rebased branch is
// moved to its rebased commit (reset --keep in its clean worktree). If the stack's check fails, each member is
// checked alone on the main it then reaches and lands or is refused on its own: a bad member never lands and never
// keeps a good one off main, and main only ever moves to a tree the check passed on. Each waiter's outcome (its lines
// and exit code) is left in <pid>.result.json, which it prints once the lock is its own. Each fast-forward saves its
// landed members' publish records (push "pending", or "disabled") and their waiters' results before the next check
// starts, so a signal during a later member's check leaves what landed recorded, for roundhouse push and its waiter.
// The check is the command named in main's
// .roundhouse/config.json (never the branch's: a candidate can't weaken its own gate), run through roundhouse verify --main
// (src/publish/verify.ts, in this process) in the tip member's worktree when nothing was rebased, else in the train's
// worktree. Verify may reuse a signed, clean pass at this exact SHA
// only when main's check matches the branch HEAD's configured check; otherwise it runs under the repo's verification
// lock (bounded: ROUNDHOUSE_VERIFY_TIMEOUT; a wait that gives up runs nothing and publishes nothing). Then confirms
// each member's HEAD and working state and main did not change and fast-forwards main to exactly the tip. Unless main's config says
// "push": false, it then pushes, bounded by ROUNDHOUSE_PUSH_TIMEOUT and never prompting for credentials
// (GIT_TERMINAL_PROMPT=0); a failed or timed-out push only warns (main stays published, the lock is released) and the
// output says "UNPUSHED: <sha>" with the retry, `roundhouse push` (src/publish/push.ts); the next publication pushes again.
// Each publication's outcome is saved in <project state dir>/published/<sha>.json (one file per SHA, written under the
// lock, so no publication overwrites another's): {sha, branch, at, remote, push} with push "pending" until the push
// returns (an interrupted push stays pending, never success), then "pushed", "failed" (plus error and retry) or
// "disabled". A successful push also marks pushed every earlier failed or pending record for the same remote whose
// SHA it contains. An already-published SHA with no record gets {sha, branch, at, push: "already"} (no lock: nothing
// is published, and a real record is never replaced). After a publication's record, only the newest KEEP (200) records
// by mtime stay, except failed or pending ones, kept until a push resolves them, and submitted ones (a pull request
// still to follow).
// The publish lock is flock(2) on <git common dir>/roundhouse-merge.lock, taken by lockf(1) or flock(1) (fileLock (src/runtime/file-lock.ts); on Windows a byte-range lock held by powershell) on a descriptor only this
// process keeps (the check and the push never inherit it), so the kernel frees it the moment this merge dies, however
// it dies: no stale lock, nothing to remove by hand. The file holds the holder's line, which a waiting merge prints;
// the holder empties it before letting the lock go, so a finished merge is never named.
// SIGINT, SIGTERM or SIGHUP end a wait at once and a check once verify has stopped it (the check is sent SIGTERM),
// and publish nothing of their own: exit 130. A waiter a holder has already claimed stays in that holder's train, so
// its branch may still land after it ended.
// A merge publishes by the publication plan of the issue that owns the branch (src/publish/plan.ts: kept since the issue's
// first claim, else resolved now from main's committed .roundhouse/config.json and the issue's choices, and kept before anything
// is pushed; a worktree task's branch, ROUNDHOUSE_TASK, takes the project's defaults). A plan it can't make (kata
// unreadable, an unsupported or conflicting choice, an epic branch someone else owns) is refused, main untouched: nothing falls through to main.
// publish "merge-request": after the same refusals (snapshot, stale, the managed-session rule, a branch that changes
// .roundhouse/config.json) it takes no publish lock and runs no check. It first records what it means to do (push "requesting":
// branch, sha, base, issue, autoMerge), then reads the branch's head on the remote (a head this repository lacks is
// refused, exit 1) and lists every open pull request from the branch, whatever its base (a push changes each one's head).
// With autoMerge false, any of this repository's requests among them whose auto-merge is on, or whose auto-merge state
// gh doesn't print, is refused before anything is pushed (exit 1): roundhouse never turns someone's auto-merge off, it
// says how to. It reuses only this repository's own request from the branch into the plan's base (a fork's branch of the
// same name is never adopted, nor a request into another base). Then it force-pushes the branch under a lease on that head (bounded like the main
// push) and reuses the request or opens one (gh pr create, titled and described from the kata issue, or "Task <name>"
// under ROUNDHOUSE_TASK: src/loop/tasks.ts). With autoMerge true it turns on auto-merge with a merge commit pinned to the
// verified sha (gh pr merge --auto --merge --match-head-commit), so main gets exactly that commit once CI passes; with
// autoMerge false it never asks GitHub to merge: the request waits for a person to approve and merge it. It then reads
// the request back (gh pr view) and reports success only if it is still this repository's, open (or merged, with
// autoMerge true), from the branch into the base, at the verified sha and, with autoMerge false, with auto-merge off;
// otherwise exit 1, nothing recorded as submitted. Main is untouched. Its record is
// push "submitted" with pr {number, url, head}, the issue gets a comment, and it prints "SUBMITTED: <sha> …" and exits
// 0. A rerun after a failure or a crash between the push and the record finds the same request rather than opening a
// second. It never approves a pull request. A failed push or gh step exits 1. The loop follows the pull request from
// there (src/publish/pulls.ts) and rewrites the record's push once it ends.
// integration, publish and autoMerge in main's copy are checked as readConfig checks them (retiredProblem, publishProblem).
// Epics (src/publish/plan.ts): an issue whose plan integrates it into an epic lands on the epic's branch (the plan's base),
// not main: the same refusals, lock and check (main's), its own commits rebased onto the branch's tip when a sibling landed
// meanwhile, then the branch fast-forwarded; it waits for the lock unlisted and claims no waiter, so no train mixes
// targets. An issue no longer under its epic (read live: kata's parent links) is refused, its epic's branch untouched, under
// the lock before the check and again just before the branch moves: its work would reach main outside the epic it was
// planned into. Nothing is pushed and main is never touched; the record is push "integrated" with target, epic, issue and main's
// ref, kept apart in integrated/<sha>.json (the epic's own publication record for the same tip can't overwrite it, so the
// epic always sees every integration), and it prints "Integrated <branch> at <sha> into <target> …". The epic's own branch publishes to main by the epic's
// plan (merge or merge-request) only while epicState (src/publish/epic.ts) finds every descendant closed and delivered: read
// under the lock before the check and again after it, just before main moves (merge), or before the remote preflight and
// again just before the push (merge-request). It waits for the lock unlisted and claims no waiter, like an epic's issue, so
// no other holder's train lands it unchecked; a branch main moved past is rebased by the train rather than refused.
// A Run's session (its run record names a Run, src/loop/scopes.ts) publishes only while that Run is active and the issue is
// still its: an issue Run's own issue, or, for an epic Run, an issue reserved by it and still under the parent it was
// dispatched for, read live from kata (a reservation alone proves nothing: a Run keeps one for a session it holds). That
// holds whatever the plan integrates into (an issue-integrated one lands on main; an epic Run's parent can be narrower than
// the epic its plan integrates into). Read before the lock, under it before the check, again just before main or the
// epic's branch moves, for each merge a train lands (a waiter's queue file names its Run), and just before a
// merge-request push. A Run that is gone, unreadable or no longer holds the issue refuses: nothing published, the branch
// kept, and the refusal names how to reconcile it.
// Under ROUNDHOUSE_MANAGED=1 (a loop's session) it refuses unless KATA_AUTHOR is evaluator, ROUNDHOUSE_SESSION names a
// run record (<project state dir>/runs/) whose role is evaluator and whose issue is the approved issue `kata list` shows (the
// evaluator hands off with verdict pass before it merges) and whose description holds no checklist intake never imported
// (discrepancyOf in src/issues/criteria.ts)
// and, once the issue carries verification records, whose stored work.verification manifest still holds (manifestProblems in
// src/issues/verification.ts: rebuilt from live kata, for this exact sha, by the run that holds the issue, with the issue
// still approved): read before the lock, under it before the check, again just before main or the epic's branch moves (for
// each managed member a train lands: its queue file names its issue), and just before a merge-request push; at each of
// those reads, records or none, every Task of both roles' plans settled (unsettled in src/issues/plans.ts),
// with work.branch <branch>, and refuses a branch whose diff from main touches any guarded path (GUARDED in src/publish/guarded.ts, any
// case); a human's run has none of these checks and refuses only a change to .roundhouse/config.json (any case).
// Env: ROUNDHOUSE_MERGE_LOCK_TIMEOUT seconds to wait for the publish lock (default: max(1800, 1.5 × checks.timeout) plus
// checks.timeout, 3000 with the default 1200: the holder's whole check, including its own wait for the verification slot). ROUNDHOUSE_PUSH_TIMEOUT seconds the push may run (default
// 120): then its process group is stopped and the push recorded failed.
// Output: usage and the managed-session refusals on stderr; every other line on stdout. Exit: 0 published (pushed
// or not), submitted or already published, 1 refused or failed, 2 usage, 130 a signal.
//
// startMerge(deps) runs one merge in this process and returns its handle at once, like startVerify: every effect goes
// through deps, so tests run what merge decides on a fake git, lock, verify, push and clock (test/support/merge-harness.js);
// bin/roundhouse passes the real ones and wires the process's signals.
//   argv: its arguments as after `roundhouse` (merge <branch> --verified <sha>); cwd: where it was started; env: its
//   environment, which git, kata, gh, verify and the push get; run(cmd, opts): git, kata and gh, with runCommand's options and
//   result; flock(file): fileLock (src/runtime/file-lock.ts) (asks once, without waiting: { code: 0, release } once it is ours, 75 while
//   another holds it); verify(argv, { cwd }): roundhouse verify's handle (startVerify: exited, signal, cleanup);
//   push(cmd, { cwd, env, file }): { exited (a promise of { code, out }), kill(signal) (its process group) };
//   clock: { now, setTimeout, clearTimeout }; pid: the pid its holder line, queue and temp files name; alive(pid):
//   whether a queued merge's process lives (a dead one's queue files are removed, never claimed); exit(code): called
//   once when it ends, after its cleanup; stdout(text), stderr(text): what it prints; platform: process.platform's names,
//   which the default lock, verify and push are told (on Windows: a powershell-held lock, no process groups); which(cmd):
//   where cmd is on env's PATH, for the gh setup a merge request's failed gh call diagnoses.
// The handle: exited (a promise of that code), code (once it ended), signal(name) and cleanup() (what an exit
// releases: the publish lock, its timers, verify's files).
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { killTree, onExit, runCommand, commands, type CommandOptions, type CommandResult, type RunCommand } from "../runtime/command.ts";
import { CHECKS, committedChecks, CONFIG, DEFAULTS, publishProblem, retiredProblem, userConfigFile } from "../config/load.ts";
import { prFindings, type PublishFinding } from "./github.ts";
import { freezePlan, isRootPlan, issueChain, resolvePlan, type ChainEntry, type PlanResult, type RootPlan } from "./plan.ts";
import { epicState, type EpicState } from "./epic.ts";
import { sessionRunId } from "../integrations/session-guard.ts";
import { discrepancyOf } from "../issues/criteria.ts";
import { manifestProblems, verificationRequired } from "../issues/verification.ts";
import { ROLES, unsettled } from "../issues/plans.ts";
import { issueOf, issueStatus, normalizeShow, type KataIssue, type KataShow } from "../issues/status.ts";
import { messageOf } from "../issues/failure.ts";
import { PROJECT_DIR, requireState } from "../runtime/project-state.ts";
import { mergeWait } from "./checks.ts";
import { guardedSpecs } from "./guarded.ts";
import { PUSH_RETRY, type PublishedRecord } from "./published.ts";
import { errCode, isRecord, readJsonSafe } from "../runtime/files.ts";
import { lockTool, type Which } from "../runtime/platform.ts";
import { exitFor, startVerify, type Clock, type Handle, type Timer } from "./verify.ts";
import { fileLock, type FileLockResult } from "../runtime/file-lock.ts";
import { makeWorktrees, type Worktrees } from "../loop/worktrees.ts";
import { readScopes, scopeOf } from "../loop/scopes.ts";
import { TOOL } from "../runtime/tool-root.ts";

// The push as a process: its exit (the code git exited with, and what it printed), and a way to stop its process group.
export interface PushProc { exited: Promise<{ code: number; out: string }>; kill: (signal: NodeJS.Signals) => void }
export interface PushOptions { cwd?: string; env: NodeJS.ProcessEnv; file: string }
export type PushStart = (cmd: string[], opts: PushOptions) => PushProc;
// runPush's outcome: pushed, or why not (why: the remote's own words, text: all of git's output).
export type PushOutcome = { ok: true; out: string } | { ok: false; why: string; text: string };
// An epic's issue's record in integrated/<sha>.json (src/publish/epic.ts reads them); a publication's is PublishedRecord.
export interface IntegratedRecord { sha: string; branch: string; at: string; remote?: string; verified?: string; target: string; epic?: string; issue: string; onto?: string; main: string; push: "integrated" }
// An issue found by its branch in kata's list: its id is known.
interface OwnedIssue extends KataIssue { short_id: string }
// A merge in a train: this one, or a waiting one the holder claimed (its queue file names it). run: the Run it publishes for (a
// queue file's is untrusted: runWhy reads it); vet: a managed merge's issue, whose verification is read again before it lands
// (verifyWhy); at: when it queued; done, code and lines: its outcome; landAs: the commit it lands as.
interface Member { pid: number; branch: string; sha: string; wt: string; run: unknown; vet?: string | null; self?: true; at?: number; lines: string[]; done?: boolean; code?: number; conflict?: string | null }
interface Built extends Member { landAs: string }
interface Landed extends Built { landedAt: string }

// startMerge's dependencies, as the header lists them; each defaults to the real effect.
export interface MergeDeps {
	argv: string[];
	cwd?: string;
	env?: NodeJS.ProcessEnv;
	run?: RunCommand;
	flock?: (file: string) => Promise<FileLockResult>;
	verify?: (argv: string[], opts: { cwd: string }) => Handle;
	push?: PushStart;
	clock?: Clock;
	pid?: number;
	alive?: (pid: number) => boolean;
	exit?: (code: number) => void;
	stdout?: (text: string) => void;
	stderr?: (text: string) => void;
	platform?: NodeJS.Platform;
	which?: Which;
}

const usage = "usage: roundhouse merge <branch> --verified <full-sha>";
const rebase = (b: string, onto = "main") => `Rebase ${b} onto ${onto}, then recheck and re-walk affected slices.`;
// Whether pid is a live process (EPERM: alive, someone else's).
const isAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return errCode(e) === "EPERM"; } };
const STOPPED = Symbol("stopped"); // what an exit throws, so nothing after it runs (process.exit doesn't return)
const KEEP = 200; // publish records kept, newest by mtime (plus every unresolved push)
// Credentials in a URL (scheme://user:token@host) never reach a record or the output.
export const clean = (s: string) => s.replace(/:\/\/[^/@\s]*@/g, "://");
const stamp = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");
const PR_LIST_LIMIT = 100;
// A pull request as gh prints it (pr list or pr view): the fields merge reads, number and url already known to be right.
interface Pull { number: number; url: string; headRefName: string; baseRefName: unknown; isCrossRepository: unknown; autoMergeRequest: unknown }
const pullOf = (p: unknown): Pull | null => (isRecord(p) && typeof p.number === "number" && typeof p.url === "string" && typeof p.headRefName === "string"
	? { number: p.number, url: p.url, headRefName: p.headRefName, baseRefName: p.baseRefName, isCrossRepository: p.isCrossRepository, autoMergeRequest: p.autoMergeRequest } : null);
// Why a pull request gh printed (pr list or pr view with autoMergeRequest) can't be left for a person's review, or null.
// Only an explicit null says auto-merge is off: a missing or malformed field is a state roundhouse can't vouch for.
const manualProblem = (p: { autoMergeRequest?: unknown }) => {
	if (p.autoMergeRequest === null) return null;
	const a = p.autoMergeRequest;
	if (!isRecord(a)) return "doesn't say whether auto-merge is on (gh printed no autoMergeRequest), so roundhouse can't tell it would wait for review";
	const login = isRecord(a.enabledBy) ? a.enabledBy.login : undefined, by = login ? `, turned on by ${login}` : "";
	return `has auto-merge on (${String(a.mergeMethod ?? "unknown method").toLowerCase()}${by}): a push to it could merge without the review this publication asks for`;
};
const manualFix = (n: number) => `roundhouse never turns another person's auto-merge off: turn it off on #${n} (gh pr merge ${n} --disable-auto) to keep it for review, or close #${n} so roundhouse opens a new request, then run roundhouse merge again.`;

// The push: git in a process group of its own (on Windows, where there are none, killTree stops its tree), stdin
// /dev/null and its output in a file, so a hook or ssh the push started can't keep a pipe open past its exit or its
// kill; exited follows git's own exit (onExit: the event can go missing, src/runtime/command.ts).
export function pushCommand(cmd: string[], { cwd, env, file, platform = process.platform }: PushOptions & { platform?: NodeJS.Platform }): PushProc {
	mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
	const fd = openSync(file, "w");
	let p: ChildProcess | undefined;
	const exited = new Promise<{ code: number; out: string }>((resolve) => {
		const done = (code: number) => {
			let out = "";
			try { out = readFileSync(file, "utf8").trim(); } catch {}
			rmSync(file, { force: true });
			resolve({ code, out });
		};
		const git = nodeSpawn(cmd[0], cmd.slice(1), { cwd, env, detached: platform !== "win32", windowsHide: true, stdio: ["ignore", fd, fd] });
		p = git;
		const stop = onExit(git, (code, signal) => done(code ?? exitFor(signal)));
		git.on("error", (e) => { stop(); writeFileSync(file, e.message); done(127); });
	});
	closeSync(fd);
	return { exited, kill: (signal) => { try { if (p?.pid !== undefined) killTree(p.pid, signal, { platform }); } catch {} } };
}

// A push, bounded and never interactive: GIT_TERMINAL_PROMPT=0 makes git fail where it would ask for credentials;
// past `seconds` its process group is sent SIGTERM, then SIGKILL 2 s on. started(p) is told the push as it starts, so a
// signal can stop it. after(fn, ms) and cancel(timer) are the caller's timers. { ok: true, out } or { ok: false, why, text }:
// text is git's output, why its last lines without the "To <url>" and hint lines, so the remote's own message stays
// (git's output goes to stderr).
// ponytail: ssh passphrase prompts on /dev/tty are only bounded by the timeout.
export async function runPush(push: PushStart, cmd: string[], { cwd, env, file, seconds, after, cancel, started = () => {} }: { cwd?: string; env: NodeJS.ProcessEnv; file: string; seconds: number; after: (fn: () => void, ms: number) => Timer; cancel: (timer: Timer) => void; started?: (p: PushProc) => void }): Promise<PushOutcome> {
	const p = push(cmd, { cwd, env: { ...env, GIT_TERMINAL_PROMPT: "0" }, file });
	started(p);
	let timedOut = false, killer: Timer | null = null;
	const timer = after(() => { timedOut = true; p.kill("SIGTERM"); killer = after(() => p.kill("SIGKILL"), 2000); }, seconds * 1000);
	const pushed = await p.exited;
	cancel(timer);
	if (killer) cancel(killer);
	if (timedOut) p.kill("SIGKILL"); // what the group still holds
	if (pushed.code === 0 && !timedOut) return { ok: true, out: pushed.out };
	const text = clean(pushed.out);
	let why = text.split("\n").filter((l) => l.trim() && !l.startsWith("To ") && !l.startsWith("hint:")).slice(-3).map((l) => `${l} `).join("").slice(0, 300).replace(/ *$/, "");
	if (timedOut) why = `stopped after ${seconds}s (ROUNDHOUSE_PUSH_TIMEOUT)${why ? `: ${why}` : ""}`;
	return { ok: false, why: why || `git ${cmd[3]} failed`, text };
}

export function startMerge({ argv, cwd = process.cwd(), env = process.env, run = runCommand, flock, verify, push, clock = { now: Date.now, setTimeout, clearTimeout }, pid = process.pid, alive = isAlive, exit = (code) => process.exit(code), stdout = console.log, stderr = console.error, platform = process.platform, which = (cmd) => Bun.which(cmd, { PATH: env.PATH }) }: MergeDeps): Handle {
	flock ??= (file) => fileLock(file, Bun.which, platform);
	verify ??= (args, opts) => startVerify({ argv: args, cwd: opts.cwd, env, exit: () => {}, stdout, stderr, platform });
	push ??= (cmd, opts) => pushCommand(cmd, { ...opts, platform });
	const { promise: exited, resolve: resolveExit } = Promise.withResolvers<number>();
	const handle: Handle = {
		exited,
		handlers: {},
		cleanups: [],
		// A signal before merge handles it meets its default action, as a process's would: it ends.
		signal: (name) => (handle.handlers[name] ?? (() => handle.end(exitFor(name))))(),
		cleanup: () => { for (const f of handle.cleanups.splice(0)) try { f(); } catch {} },
		end: (code) => {
			if (handle.code !== undefined) return;
			handle.code = code;
			handle.cleanup();
			resolveExit(code);
			exit(code);
		},
	};
	merge({ argv, cwd, env, run, flock, verify, push, clock, pid, alive, exit, stdout, stderr, platform, which }, handle).catch((e) => {
		if (e === STOPPED) return;
		stderr(`roundhouse merge: ${(e instanceof Error ? e.stack : undefined) ?? String(e)}`);
		handle.end(1);
	});
	return handle;
}

// kata's `list --json` (an array, or { issues }) as issues, or null when it isn't one.
const rowsOf = (text: string): KataIssue[] | null => {
	let list: unknown;
	try { list = JSON.parse(text); } catch { return null; }
	const rows = Array.isArray(list) ? list : isRecord(list) ? list.issues : undefined;
	return Array.isArray(rows) ? rows.map(issueOf) : null;
};
// The short_id of the approved issue (work.status: an evaluator's pass, handed off before it merges) whose work.branch
// is branch in kata's `list --json` (an array, or { issues }), or null.
const ownerOf = (text: string, branch: string) => rowsOf(text)?.find((i) => issueStatus(i) === "approved" && i.metadata?.["work.branch"] === branch)?.short_id ?? null;
// The issue in kata's `list --json` whose work.branch is branch (an approved one first), or null.
const issueFor = (text: string, branch: string) => {
	const mine = (rowsOf(text) ?? []).flatMap((i) => (i.short_id && i.metadata?.["work.branch"] === branch ? [{ ...i, short_id: i.short_id }] : []));
	return mine.find((i) => issueStatus(i) === "approved") ?? mine[0] ?? null;
};

// The source mirror a kata issue is planned under, as { key, url }, or null when its parent isn't a source (or it has
// none): two `kata show --json` reads, the issue's parent link then the parent. Throws when a read fails.
const sourceOf = async (read: (cmd: string[]) => Promise<CommandResult>, id: string) => {
	const showOf = async (ref: string) => {
		const r = await read(["kata", "show", ref, "--json"]);
		if (r.code) throw new Error(r.err || r.out || `exit ${r.code}`);
		return normalizeShow(JSON.parse(r.out));
	};
	const parent = (await showOf(id)).links.find((l) => l.type === "parent" && l.from?.short_id === id)?.to?.short_id;
	if (!parent) return null;
	const { issue } = await showOf(parent);
	if (!(issue.labels ?? []).includes("source")) return null;
	const { "source.key": key, "source.url": url } = issue.metadata ?? {};
	if (typeof key !== "string" || !key.trim()) throw new Error(`${parent} has no source.key`);
	return { key, url: typeof url === "string" ? url : "" };
};
// The pull request's title for issue: its source's key in front (once), else its id.
const prTitle = (issue: { short_id: string; title?: string }, source: { key: string; url: string } | null) => {
	if (!source) return `${issue.short_id}: ${issue.title}`;
	const t = String(issue.title ?? "");
	return t.startsWith(source.key) && !/[\w-]/.test(t[source.key.length] ?? "") ? t : `${source.key}: ${t}`;
};

async function merge({ argv, cwd: start, env, run, flock, verify, push, clock, pid, alive, stdout, stderr, platform, which }: Required<MergeDeps>, handle: Handle) {
	// Once it has ended nothing more happens, as with a process that's gone: what a command in flight brings back is dropped.
	const gone = () => handle.code !== undefined;
	const up = <T>(v: T): T => { if (gone()) throw STOPPED; return v; };
	const quit: (code: number) => never = (code) => { handle.end(code); throw STOPPED; };
	const fail: (text: string) => never = (text) => { stdout(`Stopping: ${text}`); quit(1); };
	const timers = new Set<Timer>();
	handle.cleanups.push(() => { for (const t of timers) clock.clearTimeout(t); });
	const after = (fn: () => void, ms: number) => { const t = clock.setTimeout(() => { timers.delete(t); if (!gone()) fn(); }, ms); timers.add(t); return t; };
	const cancel = (t: Timer) => { clock.clearTimeout(t); timers.delete(t); };

	const a = argv.slice(1);
	if (a[0] === "-h" || a[0] === "--help") { stdout(usage); quit(0); }
	if (a.length !== 3 || a[1] !== "--verified") { stderr(usage); quit(2); }
	const [branch, , sha] = a;
	if (/[^0-9a-f]/.test(sha)) { stderr(`Stopping: --verified needs a full lowercase hex sha. ${usage}`); quit(2); }
	if (sha.length !== 40 && sha.length !== 64) { stderr(`Stopping: --verified needs a full sha. ${usage}`); quit(2); }
	if (branch === "main") { stderr("Stopping: branch must not be main."); quit(2); }
	// A session the loop manages publishes only as the evaluator of an issue that owns this branch. The omp extension
	// refuses a typed generator merge, but it can't see inside sh -c or eval, so the rule lives here, where every route
	// ends. KATA_AUTHOR and work.status are the session's own to set, so the run record the loop wrote for ROUNDHOUSE_SESSION
	// must also say evaluator, of the issue that owns the branch. Not a sandbox: a session can still run git by hand, and
	// run records are plain files any process of the same user can write. Unmanaged (human) runs skip it.
	const found = up(await run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: start, env }));
	if (found.code) { stderr(found.err); quit(found.code); }
	const common = found.out, root = dirname(common);
	// Records live in the project's state dir (shared by every worktree); the publish lock alone stays in the git dir.
	let stateDir: string;
	try { stateDir = (await requireState(run, start, { env })).dir; } catch (e) { stderr(`Stopping: ${messageOf(e)} Main untouched.`); quit(1); }
	let listed: string | null = null; // kata list --json's output, once read
	let bound: { issue: string; scope: string } | null = null; // the Run this publication belongs to: a managed session's run record names it
	let vetted: string | null = null; // a managed session's issue: its verification is read again before anything moves
	if (env.ROUNDHOUSE_MANAGED === "1") {
		const author = env.KATA_AUTHOR ?? "";
		if (author !== "evaluator") { stderr(`Stopping: roundhouse merge publishes only as the evaluator (KATA_AUTHOR is '${author}'); main untouched. Finish instead: commit, then call the handoff tool, which hands the issue over for review.`); quit(1); }
		const session = env.ROUNDHOUSE_SESSION ?? "";
		if (!session) { stderr("Stopping: ROUNDHOUSE_MANAGED=1 but ROUNDHOUSE_SESSION is not set, so there is no run record to check; main untouched."); quit(1); }
		const runId = sessionRunId(session);
		const runRec: unknown = runId ? readJsonSafe(join(stateDir, "runs", `${runId}.json`), null) : null;
		const rec = isRecord(runRec) ? runRec : null;
		if (!rec || rec.session !== session) { stderr(`Stopping: no readable run record for ROUNDHOUSE_SESSION ${session} in ${join(stateDir, "runs")}; main untouched.`); quit(1); }
		if (rec.role !== "evaluator") { stderr(`Stopping: the run record for ${session} says role '${rec.role}', not evaluator; main untouched.`); quit(1); }
		const issues = up(await run(["kata", "list", "--limit", "0", "--json"], { cwd: start, env }));
		if (issues.code) { if (issues.err) stderr(issues.err); stderr(`Stopping: can't read kata to check that an approved issue owns ${branch}; main untouched.`); quit(1); }
		const owner = ownerOf(issues.out, branch);
		listed = issues.out;
		if (!owner) { stderr(`Stopping: no issue with work.status approved has work.branch ${branch}: an evaluator hands off with verdict pass (the handoff tool) before it merges; main untouched.`); quit(1); }
		if (owner !== rec.id) { stderr(`Stopping: the run record for ${session} is for issue ${rec.id}, but ${branch} belongs to ${owner}; main untouched.`); quit(1); }
		// requirements a person changed in Markdown after intake hold publication until they're resolved (discrepancyOf)
		const changed = discrepancyOf(rowsOf(issues.out)?.find((i) => i.short_id === owner) ?? {});
		if (changed) { stderr(`Stopping: ${changed}. main untouched.`); quit(1); }
		if (rec.scope != null) bound = { issue: owner, scope: String(rec.scope) }; // owner is rec.id: checked above
		vetted = owner;
	}

	const git = async (dir: string, ...args: string[]) => up(await run(["git", "-C", dir, ...args], { cwd: start, env }));
	// git's own output of a step that changes main, as the script showed it
	const echo = (r: CommandResult) => { if (r.out) stdout(r.out); if (r.err) stderr(r.err); };

	// A commit already on main was published (by an earlier merge, or carried by a later one): checking it again would
	// only spend the verification lock on code main has. Its record says so (push "already") unless it has one, so
	// status shows it on main rather than as a push nobody recorded; a real publication's record is never replaced.
	const pubs = join(stateDir, "published"), integ = join(stateDir, "integrated");
	// Atomic per-SHA write. Main is already published, so a failed save only warns.
	const save = (s: string, record: PublishedRecord | IntegratedRecord, dir = pubs) => {
		try {
			mkdirSync(dir, { recursive: true, mode: 0o700 });
			writeFileSync(join(dir, `${s}.json.${pid}`), `${JSON.stringify(record)}\n`);
			renameSync(join(dir, `${s}.json.${pid}`), join(dir, `${s}.json`));
		} catch { stdout(`Warning: couldn't record the push outcome for ${s} in ${dir}.`); }
	};
	// Only the newest KEEP records by mtime stay, but a failed or pending one is a push still owed (status lists it) and
	// stays until a push resolves it. Best effort under the lock, after main is published: nothing here fails the merge,
	// and a name that isn't a regular file (a read that could hang) or that can't be read is kept.
	const prune = () => {
		try {
			const aged = readdirSync(pubs).filter((n) => n.endsWith(".json")).flatMap((n): [string, number][] => {
				try { const st = lstatSync(join(pubs, n)); return st.isFile() ? [[n, st.mtimeMs]] : []; } catch { return []; }
			});
			for (const [n] of aged.sort((a, b) => b[1] - a[1]).slice(KEEP)) {
				let p: unknown;
				try { const old: unknown = JSON.parse(readFileSync(join(pubs, n), "utf8")); p = isRecord(old) ? old.push : undefined; } catch { continue; }
				if (p === "pushed" || p === "disabled" || p === "already") rmSync(join(pubs, n), { force: true });
			}
		} catch (e) { stdout(`Warning: couldn't prune old publish records in ${pubs}: ${messageOf(e)}`); }
	};
	let target = "main", child = false; // an epic's issue lands on its epic's branch (target), never on main (src/publish/plan.ts)
	const already = async () => {
		if (child && !(await git(root, "merge-base", "--is-ancestor", sha, `refs/heads/${target}`)).code) {
			stdout(`Already integrated: ${target} contains ${sha}. Nothing to check or merge.`);
			// The epic proves each done issue's work by its record (src/publish/epic.ts): one that never landed itself keeps one too.
			if (!existsSync(join(integ, `${sha}.json`))) save(sha, { sha, branch, at: stamp(clock.now()), target, epic: plan.epic, issue: issue?.short_id ?? "", main: (await git(root, "rev-parse", "--verify", "-q", "refs/heads/main")).out, push: "integrated" }, integ);
			quit(0);
		}
		if ((await git(root, "merge-base", "--is-ancestor", sha, "refs/heads/main")).code) return;
		stdout(`Already published: main (${(await git(root, "rev-parse", "--short", "refs/heads/main")).out}) contains ${sha}. Nothing to check or merge.`);
		if (!existsSync(join(pubs, `${sha}.json`))) save(sha, { sha, branch, at: stamp(clock.now()), push: "already" });
		quit(0);
	};
	await already();
	if ((await git(root, "rev-parse", "--verify", "-q", `refs/heads/${branch}`)).code) fail(`no branch ${branch}.`);
	// The worktree that has refs/heads/<name> checked out, "" if none, or null when git can't list them.
	const checkoutOf = async (name: string) => {
		const r = await git(root, "worktree", "list", "--porcelain");
		if (r.code) return null;
		let path = "";
		for (const line of r.out.split("\n")) {
			if (line.startsWith("worktree ")) path = line.slice("worktree ".length);
			else if (line === `branch refs/heads/${name}`) return path;
		}
		return "";
	};
	const wt = await checkoutOf(branch);
	if (!wt) fail(`${branch} is not checked out in any worktree, so its check cannot run.`);

	// main's committed .roundhouse/config.json at rev, refused where it can't say how to publish.
	const policyAt = async (rev: string): Promise<Record<string, unknown>> => {
		const config = await git(root, "show", `${rev}:${CONFIG}`);
		if (config.code) fail(`main has no ${CONFIG}; merge the branch that adds it by hand.`);
		let policy: unknown;
		try { policy = JSON.parse(config.out); } catch { fail(`can't parse main's ${CONFIG}.`); }
		if (!isRecord(policy)) fail(`can't parse main's ${CONFIG}.`);
		if (typeof policy.check !== "string" || !policy.check) fail(`main's ${CONFIG} has no check.`);
		const why = retiredProblem(policy) ?? publishProblem(policy);
		if (why) fail(`main's ${CONFIG}: ${why}; main untouched.`);
		return policy;
	};
	const first = await policyAt("refs/heads/main");
	const task = env.ROUNDHOUSE_TASK || null;
	const said = (r: CommandResult) => r.err || r.out || `exit ${r.code}`;
	let issue: OwnedIssue | null = null;
	if (!task) {
		if (listed === null) {
			const found = up(await run(["kata", "list", "--limit", "0", "--json"], { cwd: start, env }));
			if (found.code) fail(`can't read kata to find the publication plan of the issue that owns ${branch}: ${said(found)}; main untouched.`);
			listed = found.out;
		}
		issue = issueFor(listed, branch);
	}
	const show = async (ref: string): Promise<KataShow> => {
		const r = up(await run(["kata", "show", ref, "--json"], { cwd: start, env }));
		if (r.code) throw new Error(said(r));
		return normalizeShow(JSON.parse(r.out));
	};
	const statusDir = stateDir;
	let planned: PlanResult;
	try { planned = issue ? await freezePlan(statusDir, issue.short_id, first, show, clock.now(), (a) => git(root, ...a)) : resolvePlan(first); } catch (e) {
		if (e === STOPPED) throw e;
		fail(`can't read the publication choices of ${issue?.short_id} and its parents: ${messageOf(e)}; main untouched.`);
	}
	const prefix = issue ? `${issue.short_id}'s publication plan: ` : "";
	if ("problem" in planned) fail(`${prefix}${planned.problem}; main untouched.`);
	const plan = planned.plan;
	const unplanned = publishProblem({ ...plan, push: first.push });
	if (unplanned) fail(`${prefix}${unplanned}; main untouched.`);
	// An epic's issue integrates into the epic's branch: checked there, recorded as integrated, never pushed, main untouched.
	// The epic itself (its root) publishes its branch to main once, and only while every descendant is closed and delivered.
	const rootPlan: RootPlan | null = isRootPlan(plan) ? plan : null, epicRoot = rootPlan ? rootPlan.epic : null;
	if (plan.integration === "epic" && !plan.root) {
		target = plan.base;
		child = true;
		if ((await git(root, "rev-parse", "--verify", "-q", `refs/heads/${target}`)).code) fail(`${issue?.short_id}'s epic branch ${target} is gone; main untouched.`);
		await already();
	}
	if (epicRoot && plan.branch !== branch) fail(`epic ${epicRoot} publishes its branch ${plan.branch}, not ${branch}; main untouched.`);
	// The epic's live membership, how each closed and what was integrated, read now: anything unsafe publishes nothing.
	const epicGate = async (tip: string) => {
		if (!rootPlan) return;
		let st: EpicState;
		try { st = await epicState({ id: rootPlan.epic, plan: rootPlan, statusDir, show, git: (a) => git(root, ...a), tip }); } catch (e) {
			if (e === STOPPED) throw e;
			fail(`can't read epic ${epicRoot}'s issues: ${messageOf(e)}; main untouched.`);
		}
		if (st.open.length) fail(`epic ${epicRoot} isn't finished: ${st.open.join(", ")} ${st.open.length === 1 ? "is" : "are"} still open; main untouched.`);
		if (st.problems.length) fail(`epic ${epicRoot} can't publish: ${st.problems.join("; ")}; main untouched.`);
	};
	// An epic's issue integrates only while it is still under that epic: one moved out keeps its branch for a person.
	const memberGate = async () => {
		const id = issue?.short_id;
		if (!id) return;
		let chain: ChainEntry[];
		try { chain = await issueChain(show, id); } catch (e) {
			if (e === STOPPED) throw e;
			fail(`can't read ${id}'s parents to check it is still under epic ${plan.epic}: ${messageOf(e)}; ${target} untouched.`);
		}
		if (!chain.some((c) => c.id === plan.epic)) fail(`${id} is no longer under epic ${plan.epic}: integrating it into ${target} would publish it outside that epic. Nothing integrated; ${target} untouched. Move it back under ${plan.epic}, or settle its branch ${branch} by hand.`);
	};
	const scopeGate = (tip: string) => (epicRoot ? epicGate(tip) : child ? memberGate() : null);
	// Why merge m (this one, or a waiter a train lands) can't publish for its Run now, or null (no Run holds it).
	const runWhy = async (m: Member) => {
		const b = m.run;
		if (!b) return null;
		const keep = `nothing published; ${target} untouched and ${m.branch} kept at ${m.sha}`;
		const byHand = `to publish it outside the Run, merge ${m.branch} by hand from your own shell (roundhouse merge ${m.branch} --verified ${m.sha})`;
		if (!isRecord(b) || typeof b.issue !== "string" || typeof b.scope !== "string") return `${m.branch}'s Run can't be read from its place in the merge queue; ${keep}.`;
		const { issue: bi, scope: bs } = b;
		const { scopes, unreadable } = readScopes(statusDir);
		const s = scopes.find((x) => x.id === bs);
		if (!s) return `${bi}'s Run ${bs} ${unreadable.length ? `can't be read (${unreadable.join(", ")})` : "is no longer active"}, so nothing says ${bi} is still in it; ${keep}. To reconcile, ${byHand}.`;
		if (s.issue === bi) return null;
		if (s.kind !== "epic") return `${bi}'s Run ${s.id} is of ${s.issue}, not ${bi}; ${keep}.`;
		const outside = `${bi} has left Run ${s.id} of ${s.issue}`, fix = `To reconcile, move ${bi} back under ${s.issue} and merge again, or, ${byHand}.`;
		if (scopeOf(statusDir, bi) !== s.id) return `${outside}: the Run no longer reserves it; ${keep}. ${fix}`;
		let chain: ChainEntry[];
		try { chain = await issueChain(show, bi); } catch (e) {
			if (e === STOPPED) throw e;
			return `can't read ${bi}'s parents to check it is still under ${s.issue}, the parent its Run ${s.id} was dispatched for: ${messageOf(e)}; ${keep}. Merge again once kata answers.`;
		}
		if (!chain.some((c) => c.id === s.issue)) return `${outside}: it is no longer under ${s.issue}, so publishing it would land work outside the Run; ${keep}. ${fix}`;
		return null;
	};
	const runGate = async () => { const why = await runWhy(me); if (why) fail(why); };
	// Why member m's issue's verification no longer authorizes publishing m.sha, or null (no managed issue, or one with no
	// verification records: the legacy contract). Read live each time: approval, attempt, candidate, requirements, membership.
	const verifyWhy = async (m: Member) => {
		const id = m.vet;
		if (!id) return null;
		const keep = `nothing published; ${target} untouched and ${m.branch} kept at ${m.sha}`;
		let shown: KataShow;
		try { shown = await show(id); } catch (e) {
			if (e === STOPPED) throw e;
			return `can't read ${id} to check its verification: ${messageOf(e)}; ${keep}. Merge again once kata answers.`;
		}
		// every plan settled before anything irreversible, records or none: kata closes no issue with an open Task
		const open = unsettled(id, shown, ROLES);
		if (open.length) return `${id}'s plans aren't settled: ${open.join("; ")}; ${keep}. Complete or retire each (roundhouse issue ${id} task), then hand off a new pass.`;
		if (!verificationRequired(shown)) return null;
		const status = issueStatus(shown.issue), run = shown.issue.metadata?.["work.run"];
		if (status !== "approved") return `${id} is ${status ?? "not approved"} now, not approved; ${keep}.`;
		const why = manifestProblems(shown, { candidates: [m.sha], attempt: typeof run === "string" ? run : "" });
		return why.length ? `${id}'s verification doesn't hold for ${m.sha}: ${why.join("; ")}; ${keep}. Verify it again and hand off a new pass.` : null;
	};
	const vetGate = async () => { const why = await verifyWhy(me); if (why) fail(why); };

	// Fail closed: each probe that fails is a refusal. The snapshot must be exactly the attested commit on the attested
	// branch, clean, so the check runs against what is being published. Returns why not, or null. A waiting merge the
	// holder takes into its train is snapshotted the same way, by its own branch, sha and worktree.
	const me: Member = { pid, branch, sha, wt, run: bound, vet: vetted, self: true, lines: [] };
	const snapshot = async ({ branch, sha, wt }: Pick<Member, "branch" | "sha" | "wt"> = me) => {
		const ref = await git(wt, "symbolic-ref", "-q", "HEAD");
		if (ref.code) return `${wt} HEAD is not on a branch.`;
		const head = await git(wt, "rev-parse", "--verify", "-q", "HEAD");
		if (head.code) return `cannot read HEAD of ${wt}.`;
		const bref = await git(wt, "rev-parse", "--verify", "-q", `refs/heads/${branch}`);
		if (bref.code) return `cannot read ${branch}.`;
		const state = await git(wt, "status", "--porcelain", "--untracked-files=all");
		if (state.code) return `cannot read git status of ${wt}.`;
		if (ref.out !== `refs/heads/${branch}`) return `${wt} is on ${ref.out}, not ${branch}.`;
		if (head.out !== sha || bref.out !== sha) return `${branch} HEAD is ${head.out}, not verified ${sha}.`;
		if (state.out) return `${wt} has uncommitted or untracked changes.`;
		return null;
	};
	// Pins main as base. Before the lock, main must be an ancestor of the candidate (a stale one is refused before it
	// waits). Under the lock (behind: true), a main that moved past it while it waited is fine: the train rebases it.
	let base = ""; // current() pins it before anything reads it
	const current = async (behind = false) => {
		await already();
		const why = await snapshot();
		if (why) fail(why);
		const now = await git(root, "rev-parse", "--verify", "-q", `refs/heads/${target}`);
		if (now.code) fail(`cannot read ${target}.`);
		base = now.out;
		const stale = (await git(root, "merge-base", "--is-ancestor", base, sha)).code !== 0;
		// An epic's final publication may be behind main: the train rebases its branch onto main and checks that.
		if (stale && !behind && !epicRoot) fail(`${target} moved past ${branch} (not an ancestor of ${sha}). ${rebase(branch, target)}`);
		// Stale, the candidate's own change to them was checked before it waited; the diff from main would show main's.
		// A loop's session may change no guarded path (a guardEvaluator after the evaluator launched can't see its own
		// commits); a human's merge refuses only a change to .roundhouse/. Both ignore case, as a case-insensitive disk does.
		if (stale) return;
		const d = await git(root, "diff", "--name-only", base, sha, "--", ...(env.ROUNDHOUSE_MANAGED === "1" ? guardedSpecs() : [`:(icase)${PROJECT_DIR}`]));
		if (d.code) fail(`cannot diff ${branch} from main.`);
		const files = d.out.split("\n").filter(Boolean);
		const sets = files.some((f) => f.toLowerCase() === CONFIG) ? "it sets the gate, notify and lock the loop runs" : "it sets what a loop's sessions load and follow";
		if (files.length) fail(`${branch} changes ${files.join(", ")}; a human merges that (${sets}); main untouched.`);
	};

	const lockTimeout = env.ROUNDHOUSE_MERGE_LOCK_TIMEOUT || null;
	if (lockTimeout !== null && !/^\d+$/.test(lockTimeout)) fail(`ROUNDHOUSE_MERGE_LOCK_TIMEOUT must be whole seconds, got '${lockTimeout}'.`);
	const pushTo = env.ROUNDHOUSE_PUSH_TIMEOUT || "120";
	if (!/^\d+$/.test(pushTo) || pushTo === "0") fail(`ROUNDHOUSE_PUSH_TIMEOUT must be whole seconds above 0, got '${pushTo}'.`);

	await current(); // stale already: stop before waiting for the lock
	await runGate();
	await vetGate();
	// From here a signal ends it: at once, or (during the check) once verify has stopped the check.
	let step: { check?: Handle; push?: PushProc } | null = null; // the long step a signal stops: the check or the push
	let stopping = false;
	for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) handle.handlers[sig] = () => {
		if (step?.check) { stopping = true; step.check.signal("SIGTERM"); return; }
		step?.push?.kill("SIGTERM");
		handle.end(130);
	};

	const named = await git(root, "config", "branch.main.remote");
	const remote = named.code ? "origin" : named.out, rname = clean(remote);
	// A push, bounded and never interactive (runPush); a signal stops it (step).
	const sendPush = async (cmd: string[], file: string) => {
		const r = await runPush(push, cmd, { cwd: start, env, file, seconds: Number(pushTo), after, cancel, started: (p) => { step = { push: p }; } });
		step = null;
		if (gone()) throw STOPPED;
		if (!r.ok && r.text) stderr(r.text);
		return r;
	};

	let mainAt = (await git(root, "rev-parse", "--verify", "-q", "refs/heads/main")).out; // an epic's issue records main's ref beside its integration
	// No env var: the lock wait follows checks.timeout, as verify's does (a problem in checks is verify's to report).
	const committed = committedChecks(first.checks, env);
	const timeout = lockTimeout ?? String(mergeWait("checks" in committed ? committed.checks : CHECKS));
	// publish "merge-request": CI is the check and GitHub merges, so no lock and no local check; main stays as it is.
	if (plan.publish === "merge-request" && !child) {
		if (epicRoot) await epicGate(sha);
		const intent = { sha, branch, at: stamp(clock.now()), remote: rname, base: plan.base, issue: issue?.short_id ?? null, autoMerge: plan.autoMerge, ...(epicRoot ? { epic: epicRoot } : {}) };
		// What it means to do, before anything reaches the remote. A rerun at a submitted sha keeps that record until it replaces it.
		const prior: unknown = readJsonSafe(join(pubs, `${sha}.json`), null);
		if (!(isRecord(prior) && prior.push === "submitted")) save(sha, { ...intent, push: "requesting" });
		// Never discard what someone else pushed to the branch: read its remote head first. A head this repository lacks
		// is theirs (an earlier version of this work, from before a rebase, is always here): refuse. Otherwise the push
		// holds a lease on exactly that head (empty: the branch must not exist yet), so a push in between fails it.
		const ref = `refs/heads/${branch}`;
		const read = await sendPush(["git", "-C", wt, "ls-remote", remote, ref], join(pubs, `${sha}.lsremote.${pid}`));
		if (!read.ok) fail(`couldn't read ${branch} on ${rname}: ${read.why}; no pull request opened, main untouched.`);
		const theirs = read.out.split("\n").map((l) => l.split("\t")).find(([, name]) => name === ref)?.[0] ?? "";
		if (theirs && (await git(wt, "cat-file", "-e", `${theirs}^{commit}`)).code) fail(`${branch} on ${rname} holds ${theirs}, a commit this repository doesn't have (pushed by someone else?); no pull request opened, main untouched. Fetch it (git fetch ${rname} ${branch}), fold it into ${branch}, then recheck.`);
		const gh = async (...args: string[]) => up(await run(["gh", ...args], { cwd: wt, env: { ...env, GH_PROMPT_DISABLED: "1" } }));
		// What gh and the repo say of this request's own policy, for a gh failure. Not doctor: it checks the project's
		// defaults, and this plan may be an issue's choice (merge-request in a merge project, or autoMerge on). The plan is
		// kept, so only gh and GitHub's settings can fix it, and those need no loop restart.
		const setup = async () => {
			const chose = Object.entries(plan.from ?? {}).filter(([k, f]) => f !== "project" && k !== "integration").map(([k, f]) => `${f}'s publication.${k}`);
			const policy = `This pull request's plan is publish "merge-request" with auto-merge ${plan.autoMerge ? "on" : "off"}${chose.length ? ` (set by ${chose.join(" and ")})` : ""}${issue ? ", kept since its run started" : ""}`;
			let found: PublishFinding[];
			try { found = await prFindings({ run: async (cmd, o) => up(await run(cmd, o)), cwd: wt, env, which, autoMerge: plan.autoMerge, fixed: true }); } catch (e) {
				if (e === STOPPED) throw e;
				return ` ${policy}; its gh setup couldn't be read: ${messageOf(e)}.`;
			}
			const bad = found.filter((x) => x.status === "fail").map((x) => `${x.text}${x.next ? ` ${x.next}` : ""}`);
			if (!bad.length) return ` ${policy}; gh is signed in and the repository allows what it needs, so the failure is gh's message above.`;
			return ` ${policy}. ${bad.join(" ")} No loop restart is needed: fix that, then reply (or run roundhouse merge again).`;
		};
		// Find this work's request before the push. Every open request from this repository's branch, whatever its base,
		// gets the pushed commit as its head, so the list isn't filtered by base: with auto-merge off, none of them may be
		// set to merge by itself (one whose repository gh doesn't state counts as this one's), or the verified commit could
		// land on some base without review.
		const open = await gh("pr", "list", "--head", branch, "--state", "open", "--limit", String(PR_LIST_LIMIT), "--json", "number,url,headRefName,baseRefName,isCrossRepository,autoMergeRequest");
		let list: unknown;
		try { list = open.code ? undefined : JSON.parse(open.out); } catch {}
		if (!Array.isArray(list)) fail(`gh pr list failed: ${said(open)}; nothing pushed, main untouched.${await setup()}`);
		// gh pr list stops at --limit without saying so: a full page may hide an unsafe request, so with auto-merge off it can't authorize the push.
		if (!plan.autoMerge && list.length >= PR_LIST_LIMIT) fail(`gh pr list returned ${list.length} open pull requests from ${branch}, as many as roundhouse asks for, so it can't tell none of the rest is set to merge by itself; nothing pushed, main untouched. Close the pull requests from ${branch} that you don't need, then run roundhouse merge again.`);
		const ours = list.flatMap((row: unknown) => { const p = pullOf(row); return p && p.headRefName === branch && p.isCrossRepository !== true ? [p] : []; });
		if (!plan.autoMerge) for (const p of ours) {
			const unsafe = manualProblem(p);
			if (unsafe) fail(`pull request #${p.number} (${p.url})${p.baseRefName === plan.base ? "" : ` into ${p.baseRefName}`} ${unsafe}; nothing pushed, main untouched. ${manualFix(p.number)}`);
		}
		// Only this repository's own request from exactly this branch into the plan's base is reused: a fork's branch of
		// the same name is someone else's, a request into another base another publication's.
		let pr: { number: number; url: string } | null = ours.find((p) => p.isCrossRepository === false && p.baseRefName === plan.base) ?? null;
		if (epicRoot) await epicGate(sha); // the preflight took time: membership read again at the last point before the push
		await runGate();
		await vetGate();
		const sent = await sendPush(["git", "-C", wt, "push", "--quiet", `--force-with-lease=${ref}:${theirs}`, remote, `${sha}:${ref}`], join(pubs, `${sha}.push.${pid}`));
		if (!sent.ok) fail(`couldn't push ${branch} to ${rname}: ${sent.why}; no pull request opened, main untouched.`);
		if (pr) stdout(`Reusing pull request #${pr.number} for ${branch}: ${pr.url}`);
		else {
			let source: { key: string; url: string } | null = null;
			if (issue) {
				try { source = await sourceOf(async (cmd) => up(await run(cmd, { cwd: start, env })), issue.short_id); } catch (e) { if (e === STOPPED) throw e; stdout(`Warning: couldn't read the source of kata issue ${issue.short_id} (${messageOf(e)}), so its source key is left out of the pull request's title.`); }
			}
			const title = task ? `Task ${task}` : issue ? prTitle(issue, source) : branch;
			const body = `${issue?.body ? `${issue.body}\n\n---\n` : ""}${issue ? `kata issue ${issue.short_id}, ` : task ? `roundhouse task ${task}, ` : ""}verified at ${sha}; opened by roundhouse merge.${source ? `\nSource: ${source.url || source.key}` : ""}`;
			const made = await gh("pr", "create", "--base", plan.base, "--head", branch, "--title", title, "--body", body);
			const num = /\/pull\/(\d+)\s*$/.exec(made.out);
			if (made.code || !num) fail(`gh pr create failed: ${said(made)}; main untouched.`);
			pr = { number: Number(num[1]), url: made.out.trim() };
			stdout(`Opened pull request #${pr.number} for ${branch}: ${pr.url}`);
		}
		if (plan.autoMerge) {
			// --match-head-commit: GitHub merges exactly the verified commit, or refuses if the branch moved meanwhile.
			const auto = await gh("pr", "merge", String(pr.number), "--auto", "--merge", "--match-head-commit", sha);
			if (auto.code) fail(`couldn't turn on auto-merge for pull request #${pr.number} (${pr.url}): ${said(auto)}; it stays open, main untouched.${await setup()}`);
		}
		// Reconcile before reporting: the request read back must still be this repository's, from this branch into the
		// plan's base, at the verified commit, and (auto-merge off) not set to merge by itself. A request someone changed
		// meanwhile is reported, never recorded as submitted.
		const seen = await gh("pr", "view", String(pr.number), "--json", "number,url,state,headRefName,baseRefName,headRefOid,isCrossRepository,autoMergeRequest");
		let view: unknown;
		try { view = seen.code ? null : JSON.parse(seen.out); } catch {}
		const v = isRecord(view) ? view : null;
		const wrong = !v ? `couldn't be read back (gh pr view: ${said(seen)})`
			: v.number !== pr.number ? `read back as #${v.number}`
			: !(v.state === "OPEN" || (plan.autoMerge && v.state === "MERGED")) ? `is ${String(v.state).toLowerCase()}, not open`
			: v.isCrossRepository !== false ? "isn't from this repository"
			: v.headRefName !== branch ? `is from ${v.headRefName}, not ${branch}`
			: v.baseRefName !== plan.base ? `targets ${v.baseRefName}, not ${plan.base}`
			: v.headRefOid !== sha ? `has head ${v.headRefOid}, not the verified ${sha}`
			: plan.autoMerge ? null : manualProblem(v);
		if (wrong) fail(`pull request #${pr.number} (${pr.url}) ${wrong}; ${branch} was pushed to ${rname} at ${sha}, but nothing is recorded as submitted and main is untouched.${plan.autoMerge || !v || v.autoMergeRequest === null ? " Check the request, then run roundhouse merge again." : ` ${manualFix(pr.number)}`}`);
		save(sha, { ...intent, push: "submitted", pr: { number: pr.number, url: pr.url, head: sha } });
		const how = plan.autoMerge ? "auto-merge on with a merge commit" : "auto-merge off";
		if (issue) {
			const c = up(await run(["kata", "comment", issue.short_id, "-m", `Submitted ${branch} at ${sha} as pull request #${pr.number} (${pr.url}), ${how}: ${plan.autoMerge ? "it merges once its checks pass" : "it waits for a person to approve and merge it"}. main is untouched until then.`], { cwd: start, env }));
			if (c.code) stdout(`Warning: couldn't comment the pull request on kata issue ${issue.short_id}: ${said(c)}`);
		}
		stdout(`SUBMITTED: ${sha} as pull request #${pr.number} (${pr.url}), ${how}; main is untouched until it merges.`);
		prune();
		quit(0);
	}

	const lock = join(common, "roundhouse-merge.lock");
	let isDir = false;
	try { isDir = statSync(lock).isDirectory(); } catch {}
	if (isDir) fail(`${lock} is a directory left by an older roundhouse merge; main untouched. If no merge is running, remove it: rm -rf ${lock}`);
	const holder = () => { try { return readFileSync(lock, "utf8").replace(/\n+$/, "") || "another merge"; } catch { return "another merge"; } };
	const ask = async (): Promise<FileLockResult> => {
		let r: FileLockResult;
		try { r = await flock(lock); } catch { fail(`cannot open ${lock}.`); }
		if (gone()) { if ("release" in r) r.release(); throw STOPPED; } // ended while it asked: a lock granted meanwhile goes back
		return r;
	};
	// The merge queue: a merge waiting for the lock is a file here, <pid>.json ({pid, branch, sha, wt, at}). The lock's
	// next holder claims every live one (renamed <pid>.claimed.json, which a dead holder's claim leaves for the next) and
	// leaves each its outcome in <pid>.result.json, which the waiter reads once the lock is its own.
	const queue = join(stateDir, "merge-queue");
	const qfile = (p: number, kind = "") => join(queue, `${p}${kind}.json`);
	handle.cleanups.push(() => { for (const k of ["", ".claimed", ".result"]) rmSync(qfile(pid, k), { force: true }); });
	let hold = await ask();
	if (hold.code === 75) {
		stdout(`Waiting up to ${timeout}s for the publish lock, held by ${holder()}.`);
		// An epic's issue or root waits unlisted: no holder for another target or without the epic's gate may stack it, and it stacks nothing of theirs.
		if (!child && !epicRoot) try {
			mkdirSync(queue, { recursive: true, mode: 0o700 });
			writeFileSync(qfile(pid), `${JSON.stringify({ pid, branch, sha, wt, run: bound, vet: vetted, at: clock.now() })}\n`);
		} catch {} // unlisted, it still publishes, only on its own
		// A blocking lock (lockf -t, flock -w) would block where no signal or fake clock reaches it: asked again every 200 ms until the deadline.
		const deadline = clock.now() + Number(timeout) * 1000;
		while (hold.code === 75) {
			if (clock.now() >= deadline) {
				// It gives up only by leaving the queue: once claimed, its outcome is the holder's, so it waits for that.
				let claimed = false;
				try { rmSync(qfile(pid)); } catch { claimed = existsSync(qfile(pid, ".claimed")); }
				if (!claimed) fail(`timed out after ${timeout}s waiting for the publish lock, held by ${holder()}; main untouched. Retry once it has landed or given up.`);
			}
			const left = deadline - clock.now();
			up(await new Promise<void>((r) => after(r, left > 0 ? Math.min(200, left) : 200)));
			hold = await ask();
		}
	}
	if (hold.code !== 0 || !("release" in hold)) fail(`couldn't take the publish lock ${lock}: ${("error" in hold ? hold.error : undefined) ?? `${lockTool(Bun.which, platform)} exited ${hold.code}.`} Main untouched.`);
	// Emptied while still ours, so a finished merge is never named as holder; a SIGKILLed one's line stays until the next takes it.
	const held = hold;
	handle.cleanups.push(() => { try { writeFileSync(lock, ""); } catch {} held.release(); });
	let told: unknown;
	try { told = JSON.parse(readFileSync(qfile(pid, ".result"), "utf8")); } catch {}
	if (isRecord(told) && Array.isArray(told.lines) && typeof told.code === "number") { for (const line of told.lines) stdout(String(line)); quit(told.code); } // a holder's train settled it
	writeFileSync(lock, `merge ${branch} at ${sha} (pid ${pid}, since ${stamp(clock.now())})\n`);
	// Pin the target again: a landing while this merge waited is fine; the train rebases the candidate onto it.
	await current(true);
	const policy = await policyAt("refs/heads/main");
	await runGate();
	await vetGate();
	await scopeGate(sha);

	// The train: this candidate, then each waiting merge it claims, in arrival order. A member's lines are its own
	// output: this merge's on stdout, a waiter's into its result.
	const say = (m: Member, line: string) => { if (m.self) stdout(line); else m.lines.push(line); };
	const refuse = (m: Member, ...why: string[]) => { for (const w of why) say(m, `Stopping: ${w}`); m.done = true; m.code = 1; };
	const waiters: Member[] = [];
	let names: string[] = [];
	if (!child && !epicRoot) try { names = readdirSync(queue); } catch {}
	for (const n of names) {
		const q = /^(\d+)(\.claimed|\.result)?\.json$/.exec(n);
		if (!q || Number(q[1]) === pid) continue;
		const p = Number(q[1]);
		if (!alive(p)) { rmSync(join(queue, n), { force: true }); continue; } // its merge is gone: nobody reads it
		// Settled by an earlier train (its result waits for it to take the lock): never claimed again. Only a claim a
		// holder died in, which left no result, passes to the next holder.
		if (q[2] === ".result" || existsSync(qfile(p, ".result"))) continue;
		let e: unknown;
		try { e = JSON.parse(readFileSync(join(queue, n), "utf8")); } catch {}
		if (!isRecord(e) || e.pid !== p || typeof e.branch !== "string" || typeof e.sha !== "string" || typeof e.wt !== "string") continue;
		if (!q[2]) try { renameSync(qfile(p), qfile(p, ".claimed")); } catch { continue; } // it gave up meanwhile
		waiters.push({ pid: p, branch: e.branch, sha: e.sha, wt: e.wt, run: e.run ?? null, vet: typeof e.vet === "string" ? e.vet : null, at: Number(e.at) || 0, lines: [] });
	}
	waiters.sort((a, b) => (a.at ?? 0) - (b.at ?? 0) || a.pid - b.pid);
	const members: Member[] = [me];
	for (const m of waiters) {
		const why = (await snapshot(m)) ?? (await runWhy(m)) ?? (await verifyWhy(m));
		if (why) refuse(m, why);
		else if (!(await git(root, "merge-base", "--is-ancestor", m.sha, base)).code) {
			say(m, `Already published: main (${base.slice(0, 7)}) contains ${m.sha}. Nothing to check or merge.`);
			m.done = true;
			m.code = 0;
		} else members.push(m);
	}
	const tell = () => {
		for (const m of waiters) if (m.done) try { writeFileSync(qfile(m.pid, ".result"), `${JSON.stringify({ code: m.code, lines: m.lines })}\n`); } catch {}
	};

	// Stacks list on main (base): a member main already is an ancestor of stays as it is; any other is rebased onto
	// the stack's tip in a detached worktree of this merge's own. One that doesn't rebase cleanly is left out (m.conflict).
	const train = join(stateDir, `train-${pid}`);
	let trainMade = false, made: Worktrees | null = null;
	// The loop's worktree maker on main's committed config (a key it sets to null is the default; one it leaves out, the
	// user config's, as readConfig merges them), its commands bound to the main checkout.
	const trees = (): Worktrees => {
		if (made) return made;
		const userConfig: unknown = readJsonSafe(userConfigFile(env, platform), {});
		const user = isRecord(userConfig) ? userConfig : {};
		const pick = (k: keyof typeof DEFAULTS): unknown => policy[k] ?? (policy[k] === null ? DEFAULTS[k] : user[k] ?? DEFAULTS[k]);
		const wrun = async (cmd: string[], o?: CommandOptions) => up(await run(cmd, { cwd: root, env, ...o }));
		handle.cleanups.push(() => rmSync(train, { recursive: true, force: true }));
		const folder = pick("worktrees"), shared = policy.shared;
		return (made = makeWorktrees({
			config: { shared: Array.isArray(shared) ? shared.filter((s): s is string => typeof s === "string") : [], clone: pick("clone") !== false }, root, common, statusDir: stateDir, wtDir: join(root, typeof folder === "string" ? folder : DEFAULTS.worktrees),
			tool: TOOL, syncMain: async () => undefined, // the train only add()s and links: worktree(), which needs both, is the loop's
			run: wrun, must: commands(wrun).must, warn: (text) => stdout(`Warning: ${text}`), platform, env,
		}));
	};
	const build = async (list: Member[]) => {
		const built: Built[] = [];
		let tip = base;
		for (const m of list) {
			m.conflict = null;
			if (!(await git(root, "merge-base", "--is-ancestor", tip, m.sha)).code) { built.push(Object.assign(m, { landAs: m.sha })); tip = m.sha; continue; }
			if (!trainMade) {
				await git(root, "worktree", "prune");
				try {
					await trees().add(train, base);
					await trees().linkShared(train, true);
				} catch (e) {
					if (e === STOPPED) throw e;
					refuse(m, `couldn't make a worktree at ${train} to rebase ${m.branch} in (${messageOf(e)}); main untouched.`);
					continue;
				}
				trainMade = true;
			}
			// Only m's own commits: from the newest earlier member it is built on, else from main.
			let upstream = base;
			for (const b of built.toReversed()) if (!(await git(root, "merge-base", "--is-ancestor", b.sha, m.sha)).code) { upstream = b.sha; break; }
			const r = await git(train, "rebase", "--onto", tip, upstream, m.sha);
			if (r.code) {
				await git(train, "rebase", "--abort");
				m.conflict = `${r.err}\n${r.out}`.split("\n").map((l) => l.trim()).filter(Boolean).find((l) => /^(CONFLICT|error|fatal)/.test(l)) ?? "git rebase failed";
				continue;
			}
			const h = await git(train, "rev-parse", "--verify", "-q", "HEAD");
			if (h.code) { refuse(m, `cannot read HEAD of ${train}.`); continue; }
			tip = h.out;
			built.push(Object.assign(m, { landAs: h.out }));
		}
		return built;
	};

	// Stops the train: every member not settled yet is refused with why(m), and nothing more is checked or landed.
	let halted = false;
	const halt = (why: (m: Member) => string) => { for (const m of members) if (!m.done) refuse(m, why(m)); halted = true; };
	const landed: Landed[] = [];
	const rec = (m: Landed): PublishedRecord => ({ sha: m.landAs, branch: m.branch, at: m.landedAt, remote: rname, ...(m.landAs !== m.sha ? { verified: m.sha } : {}), ...(m.self && epicRoot ? { epic: epicRoot } : {}) });
	// One check on built's tip, then main fast-forwards to exactly that tip. Returns whether it landed; a group whose
	// check failed is left unsettled for the one-at-a-time pass, a single member is refused.
	const checkLand = async (built: Built[]) => {
		const last = built[built.length - 1], tip = last.landAs, names = built.map((m) => m.branch).join(", ");
		let dir = last.wt;
		if (tip !== last.sha) {
			dir = train;
			const co = await git(train, "checkout", "-q", "--detach", tip);
			if (co.code) { for (const m of built) refuse(m, `couldn't check out ${tip} in ${train}; main untouched.`); return false; }
		}
		const check = verify(["verify", "--main", "--for", `merge ${names}`], { cwd: dir });
		handle.cleanups.push(() => check.cleanup?.());
		step = { check };
		const rc = up(await check.exited);
		step = null;
		if (stopping) quit(130);
		if (rc !== 0) {
			// 75: verify gave up waiting for a slot. Nothing failed, and checking each alone would only wait again.
			if (rc === 75 || built.length === 1) { for (const m of built) refuse(m, `the check failed or didn't run for ${tip} (exit ${rc}; roundhouse verify exits 75 when it gave up waiting, see above); main untouched.`); return false; }
			for (const m of built) say(m, `The check failed on ${names} stacked on main (exit ${rc}); checking each alone.`);
			return false;
		}
		let changed = false;
		for (const m of built) {
			const why = await snapshot(m);
			if (why) { refuse(m, why, `${m.branch} HEAD, branch or working state changed during the check; main untouched.`); changed = true; }
		}
		if (changed) return false;
		// The check took time: an issue that left its Run, or whose verification moved, meanwhile is refused alone, before main moves.
		for (const m of built) {
			const why = (await runWhy(m)) ?? (await verifyWhy(m));
			if (why) { refuse(m, why); changed = true; }
		}
		if (changed) return false;
		// The check took time: a child attached, detached or closed meanwhile is seen here, before main moves.
		await scopeGate(sha);
		const now = await git(root, "rev-parse", "--verify", "-q", `refs/heads/${target}`);
		if (now.code) { halt(() => `cannot read ${target}.`); return false; }
		if (now.out !== base) { halt((m) => `${target} changed during the check (was ${base}, now ${now.out}); ${target} untouched. ${rebase(m.branch, target)}`); return false; }
		// Fast-forward the target where it's checked out; if it isn't, move the ref alone (compare-and-swap). Never switches a
		// checkout's branch: the main checkout is the human's.
		// ponytail: a hook here that backgrounds a process holding git's stdout keeps runCommand waiting to its 60 s deadline.
		const mainWt = await checkoutOf(target);
		if (mainWt === null) { halt(() => "cannot list worktrees."); return false; }
		if (mainWt) {
			// Untracked files don't block: --ff-only itself refuses to overwrite one.
			const st = await git(mainWt, "status", "--porcelain", "--untracked-files=no");
			if (st.code) { halt(() => `cannot read git status of ${mainWt}.`); return false; }
			if (st.out) { halt(() => `${mainWt} has ${target} checked out with uncommitted changes; ${target} untouched.`); return false; }
			const ff = await git(mainWt, "merge", "--ff-only", tip);
			echo(ff);
			if (ff.code) { halt(() => `could not fast-forward ${target} to ${tip}.`); return false; }
		} else {
			const moved = await git(root, "update-ref", "-m", `roundhouse merge ${names}`, `refs/heads/${target}`, tip, base);
			echo(moved);
			if (moved.code) { halt(() => `could not fast-forward ${target} to ${tip} (${target} moved concurrently); ${target} untouched.`); return false; }
		}
		const onto = base; // an epic's issue's own commits are onto..landAs: what epicState proves is in the epic's tip
		base = tip;
		const at = stamp(clock.now());
		for (const m of built) {
			const notes: string[] = [];
			if (m.landAs !== m.sha) notes.push(`rebased from ${m.sha}`);
			if (built.length > 1) notes.push(`checked together with ${built.filter((o) => o !== m).map((o) => o.branch).join(", ")}`);
			if (child) say(m, `Integrated ${m.branch} at ${m.landAs} into ${target}, epic ${plan.epic}'s branch${notes.length ? ` (${notes.join("; ")})` : ""}; main untouched at ${mainAt.slice(0, 12)}.`);
			else say(m, `Published ${m.branch} at ${m.landAs} to main${notes.length ? ` (${notes.join("; ")})` : ""}.`);
			m.done = true;
			m.code = 0;
			const l = Object.assign(m, { landedAt: at });
			landed.push(l);
			// Recorded now, not after the train: a signal during a later member's check must not leave main moved unrecorded.
			// An epic's issue is integrated, not published: its record names the epic, the issue and main's ref, and no push is owed.
			if (child) save(m.landAs, { ...rec(l), target, onto, epic: plan.epic, issue: issue?.short_id ?? "", main: mainAt, push: "integrated" }, integ);
			else save(m.landAs, { ...rec(l), push: policy.push === false ? "disabled" : "pending" });
			if (m.landAs === m.sha) continue;
			// The branch follows what landed, so its issue's branch is the one main has. Its worktree was just seen
			// clean on the old commit; --keep refuses anything it would lose.
			const moved = await git(m.wt, "reset", "-q", "--keep", m.landAs);
			if (moved.code) say(m, `Warning: couldn't move ${m.branch} to ${m.landAs} in ${m.wt} (${moved.err || moved.out}); ${target} has it, reset the branch there by hand.`);
		}
		tell();
		return true;
	};

	// Every member stacked, one check; if that fails, each alone on the main it reaches, so a bad member never lands
	// and never keeps a good one off main.
	if (members.length > 1) {
		const built = await build(members);
		if (built.length > 1) await checkLand(built);
	}
	for (const m of members) {
		if (halted) break;
		if (m.done) continue;
		const one = await build([m]);
		if (one.length) await checkLand(one);
		else if (!m.done) refuse(m, `${target} moved past ${m.branch} and it doesn't rebase onto ${target} (${base.slice(0, 7)}) cleanly: ${m.conflict}; ${target} untouched. ${rebase(m.branch, target)}`);
	}
	if (trainMade) await git(root, "worktree", "remove", "--force", train);
	tell(); // so far: a signal during the push leaves the waiters at least what landed
	if (!landed.length) quit(me.code ?? 1);

	const finish = () => { prune(); tell(); handle.end(me.code ?? 1); };
	if (child) { tell(); return handle.end(me.code ?? 1); } // nothing of an epic's issue is pushed or saved in published/: its epic publishes it
	if (policy.push === false) {
		for (const m of landed) say(m, `Not pushed: ${CONFIG} says "push": false.`);
		return finish();
	}
	// The lock is held through this push, so a hung remote or a credential prompt would stall every other merge: bounded.
	const sent = await sendPush(["git", "-C", root, "push", "--quiet", remote, "main"], join(pubs, `${base}.push.${pid}`));
	if (sent.ok) {
		const at = stamp(clock.now()), mine = new Set(landed.map((m) => m.landAs));
		for (const m of landed) save(m.landAs, { ...rec(m), push: "pushed", pushedAt: at });
		// Earlier failed or interrupted pushes to this remote that this one carried are resolved now.
		for (const n of readdirSync(pubs).filter((n) => n.endsWith(".json")).sort()) {
			let old: unknown;
			try { old = JSON.parse(readFileSync(join(pubs, n), "utf8")); } catch { continue; }
			if (!isRecord(old) || old.remote !== rname || (old.push !== "failed" && old.push !== "pending")) continue;
			if (typeof old.sha !== "string" || typeof old.at !== "string" || !/^[0-9a-f]+$/.test(old.sha) || mine.has(old.sha)) continue;
			if ((await git(root, "merge-base", "--is-ancestor", old.sha, base)).code) continue;
			const { error, retry, ...kept } = old;
			save(old.sha, { ...kept, sha: old.sha, at: old.at, push: "pushed", pushedAt: at, resolvedBy: base });
		}
		for (const m of landed) say(m, `PUSHED: ${m.landAs}`);
	} else {
		const why = sent.why;
		for (const m of landed) {
			save(m.landAs, { ...rec(m), push: "failed", error: why, retry: PUSH_RETRY });
			say(m, `UNPUSHED: ${m.landAs} (main is published locally; the push to ${rname} failed: ${why}). Retry: ${PUSH_RETRY} (the next publication also pushes again).`);
		}
	}
	finish();
}
