// Works through kata unattended, up to --slots N issues at once (default 2). Each session gets a
// git worktree (<worktrees>/<id>, see .roundhouse/config.json) and a Tern tab named "<title> · <role>" whose program
// is omp running `/roundhouse-next <role> <id>`; `tern wait` reports its exit status. Every start goes through
// one admission (fill): roundhouse next picks (read-only); the loop checks it won't collide with work in flight, is
// within its budget and limits and its model's provider isn't failing; only then is the run's token saved and next
// --claim claims it, and it launches. A finished session is finalized step by step (stash, check the
// branch reached main, handoff, tab, worktree, claim) and each step is saved in the state dir's runs/,
// so a crash or a flaky kata/tern call resumes instead of guessing. A project lock (config lock) that
// a finished session still holds is recovered, never deleted.
//
// The Tern plugin runs it (Start in the Roundhouse block) from the project's main checkout as
// `roundhouse run --session <name> [--slots N]`, with no TTY, stdin or pane, and keeps it running (see
// src/projects/supervise.ts); anyone can run that command the same way. Tabs open in Tern session <name>, created
// by the first launch when missing. What it reports is appended to the state dir's feed.jsonl (one JSON
// object per line: time, level, issue, text), which the block shows; stdout stays empty. What it shows
// now is saved in loop.lock/board.json for `roundhouse status --json` and the block. The block toasts alerts (feed level
// alert) and issues waiting on you; the notify hook gets every notification as it happens. If Tern can't open a tab while no Tern window is open, it launches
// nothing, counts no infrastructure failure and waits (waitingForWindow in board.json) until a window opens.
// What it knows of Tern (its tabs, the windows) comes from one `tern events` child, with `tern inspect` read
// at startup and whenever that child ends (makeTernView in src/integrations/tern-view.ts).
// Controls come from the block or another terminal: `roundhouse waiting` and `reply` answer issues waiting
// on you (reply wakes this loop with SIGUSR2); SIGTERM, SIGHUP, Ctrl-C (SIGINT) or `roundhouse --stop`
// drain: no new sessions or hand-offs, a running main check is stopped (it runs again next loop), running
// sessions finish and are finalized, then it exits. `--stop --now` (SIGUSR1), or a second Ctrl-C, detaches:
// it exits now and leaves the sessions running for the next loop. (On Windows, which has no SIGUSR1 or SIGUSR2, --stop,
// --stop --now and reply leave a file the loop reads each second instead: signalLoop in src/loop/signals.ts. Closing the console
// arrives as SIGHUP.) `--pause` stops admission (no sessions,
// hand-offs or repair launch; running ones finish and are finalized) until `--resume`. `--slots N` changes the
// slot count of the running loop: more slots admit work at once; fewer stop or detach nothing, running sessions
// finish and nothing new starts (hand-offs included) until it is under N. It runs the code it started with
// until it is stopped: the hash of its own files at start goes into its lock's owner.json, where `roundhouse tower`
// tells an installed update from it (a restart runs it: the block's Restart, or Stop then Start). The lock is its own only while owner.json carries its
// token: removed by hand or taken over by another loop, it drains with an alert and writes nothing more into loop.lock.
// Each start first refuses a repo whose main branch is missing or holds no .roundhouse/config.json (start-error.json, no retry), then probes every distinct omp model selector it will use (with a route, every tier's
// too) and, with model.judgeType systemone, starts omp's gateway and asks its judge one tiny judgment; it exits 1, claiming nothing,
// if one fails. With a route, each launch of a role no flag pins asks the judge, through that gateway, how hard the
// issue is and runs that tier's selector (makeRouter in src/loop/routing.ts); a failed judgment launches on the standard tier. A role route.roles pins
// to a tier runs that tier's selector with no judgment. Before each admission pass, intake gives every open issue
// with no work.status triage, and marks every new one (intake.done) once, giving it a priority if it has none and, with
// judgeType systemone, checking that it is buildable, not oversized and not a duplicate, then moves it to ready (or
// holds it: blocked); roundhouse next skips a triage issue (see intake below). At startup, open issues from before
// work.status get theirs from their lane labels, which come off (statusMigration in src/issues/status.ts). With source
// configured, a reconcile of its tickets runs at startup and every source.every seconds beside admission (makeSourcePass
// in src/issues/sources.ts), never two at once, never beside a hand-run roundhouse sync, and not while draining. With tasks
// configured, each runs when due beside admission, headless at main, in no slot (makeTasks in src/loop/tasks.ts): one run of a
// task at a time, none started while draining, and a drain waits for the ones running.
//
// Merges aren't the loop's job: the evaluator merges with roundhouse merge. With publish "merge-request" that merge only submits a
// pull request; the issue waits approved (no slot) while the loop follows it with gh each round (followPulls). A closed issue whose
// branch isn't in main is reopened for the evaluator. A closed issue whose branch is (a landing) has the open issues
// tied to it checked once against what it delivered, beside admission (checkLandings). After main changes, the loop runs the check at
// that SHA in its pristine .main-check, through roundhouse verify --fresh (src/publish/verify.ts), so it takes its
// turn with the sessions' and merges' checks and never reuses a pass recorded in another worktree; a wait
// that gives up runs nothing and records nothing. A failing main admits only its repair issue
// until a later SHA passes. With publish "merge-request" the loop's local main follows the remote's (syncMain: fetched and
// fast-forwarded each round and before a worktree is made, never forced), and CI is main's check: nothing runs in
// .main-check; the CI status of the remote main head is read with gh (readMainCI): failed files the same repair
// issue, pending waits, no status at all is unknown. Finished sessions are logged to the state dir's log.jsonl with their
// handoff, the model they ran with, and the omp session's id and cost. budget.issue (USD) stops an
// issue whose logged sessions spent it from launching again and asks you about it, and tells a running session
// that takes its issue past it, once, to hand off (through the run's inbox, see tell in src/loop/inbox.ts); budget.run drains
// the loop once the sessions this run logged spent it (a run is one loop, from Start to its exit).
// Runs (`roundhouse run --session <name> --issue <id>`, or --epic <id> [--workers N], src/loop/scopes.ts): one issue, or the
// issues under one parent, taken through every role to their close, outside the loop's scheduling and slots, under the same
// checks, budgets and locks. Handed to a running loop (saved, then SIGUSR2), or with none running, this loop starts with its
// continuous scheduling off (no intake, status migration, tasks, source sync, main check, landing follow-ups or the
// publication of other epics) and drains once no Run is left (`run --session <name> --runs` starts such a loop for the saved
// Runs alone). Each Run has its own controls (`roundhouse --run <id> --pause | --resume | --workers N | --stop --confirm`,
// controlScope in src/loop/scopes.ts), applied on the loop's next round; a loop's own stop or detach never ends a Run.
import { paneless, parseArgs, usage } from "../cli/args.ts";
import { CONFIG, heldWithoutDetection, judgeTypeOf, userConfigFile, readConfig, routeRoles, settingsDigest } from "../config/load.ts";
import { readOmpModels, presetRefusal, presetRoles, resolvePresets, resolveModel, resolveModels, routableRoles } from "../config/models.ts";
import { checkJudges, gatewayModels, makeGateway, selectorListed } from "../integrations/gateway.ts";
import { OMP_LOGIN, OMP_MISSING, ompMissing, ompSignedOut, probeTransient, gatewayProbe, makeJudge, ompPrint, ompWorktreeProblem, probeModels, ompMcpProblem } from "../integrations/omp.ts";
import { makeOmpHarness } from "../integrations/omp-harness.ts";
import { makeTernHost } from "../integrations/tern-host.ts";
import { makeHeadlessHost } from "../integrations/headless-host.ts";
import { ensureHelper } from "../integrations/headless/helper.ts";

import { moveStatus, normalizeShow, holdReason, migrateStatuses, closureOf, issueStatus, issuesOf, waitsOnYou } from "../issues/status.ts";
import { submittedWork } from "../publish/published.ts";
import { makeAdmission } from "./admission.ts";
import type { ProjectedWait, Projection } from "./admission.ts";
import { makeRuns } from "./runs.ts";
import { loggedSpend, readBudgets, usd } from "./budget.ts";
import { applyClears, makeCounters } from "./counters.ts";

import { tell } from "./inbox.ts";
import { loadRecords, makeRecords, outcomeOf } from "./records.ts";
import { activateScope, batchId, commitBatch, controlScope, createScope, dropScope, endScope, epicRefusal, heldBy, issueRefusal, membership, readScopes, releaseMember, reserveAll, reserveMember, restageScope, settleScope, stoppedOutcome, sweepBatches } from "./scopes.ts";
import { pidAlive } from "../runtime/process.ts";
import { freezePlan, issueChain, readPlan, resolvePlan } from "../publish/plan.ts";
import { judgeTier, makeRouter } from "./routing.ts";

import { loopRunning, signalLoop, takeSignals } from "./signals.ts";
import { trunkRefusal } from "../projects/setup.ts";
import { readRegistry } from "../projects/registry.ts";
import { precheckDir, verifyDir, verifyState } from "../publish/checks.ts";

import { atomicWrite, readJson, readJsonSafe } from "../runtime/files.ts";
import { acquireLock, type LockResult, releaseLock } from "../runtime/owner-lock.ts";
import { bunProblem, featureLine, lockTool, inhibitorCommand, platformFeatures, stateDir } from "../runtime/platform.ts";

import { appendFeed } from "../status/feed.ts";
import { readReported, sessionAlert, usageLimitOf } from "../status/reported.ts";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { spawn as nodeSpawn } from "node:child_process";
import { requireState } from "../runtime/project-state.ts";
import { createHash } from "node:crypto";
import type { Config } from "../config/load.ts";
import type { Router } from "./routing.ts";
import type { ModelArgs } from "../config/models.ts";
import type { Gateway } from "../integrations/gateway.ts";
import type { Judge } from "../integrations/omp.ts";
import type { CommandResult } from "../runtime/command.ts";
import type { LogRecord, RunRecord } from "./records.ts";
import { flagOf, messageOf } from "./types.ts";
import type { KataDo, LoopTime, Paint, Run, Say, ShowIssue, Timer } from "./types.ts";
import type { LoopOwner } from "./signals.ts";
import type { Plan, PlanResult } from "../publish/plan.ts";
import type { ActiveScope, ControlAction, Scope } from "./scopes.ts";
import type { GatewayChild, GatewayModel, GatewaySpawn } from "../integrations/gateway.ts";
import type { TernSpawn } from "../integrations/tern-view.ts";
import type { SpawnWait, WaitChild } from "../integrations/tern-host.ts";
import type { Role } from "./types.ts";
import { isObject } from "../config/load.ts";

import { constants, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { TOOL, toolHash, toolVersion } from "../runtime/tool-root.ts";
import { runCommand, commandOut, commands } from "../runtime/command.ts";
import { makeEvidence } from "./evidence.ts";
import { makeIntake } from "./intake.ts";
import { makeLandingCheck, makeLandings } from "./landings.ts";
import { makeMainCheck, makeChecks } from "./main-check.ts";
import { nextRun } from "./next.ts";
import { makePulls } from "../publish/pulls.ts";
import { makeEpics } from "./epics.ts";
import { makeSourcePass } from "../issues/sources.ts";
import { makeTasks } from "./tasks.ts";
import { fileLock } from "../runtime/file-lock.ts";
import { makeWaiting } from "./waiting.ts";
import { makeWorktrees } from "./worktrees.ts";

// ── the module ──────────────────────────────────────────────────────────────────────────────
// startLoop(deps) runs a loop in this process and returns its handle at once. Every effect goes through deps,
// so tests run the loop's decisions in-process with fakes and a fake clock (test/support/loop-harness.js); run as a script
// (bin/roundhouse's child), the bottom of this file passes the real ones and wires the process's signals.
//   argv: its arguments as after `roundhouse` (run --session <name> [--slots N] …); cwd: where it was started;
//   env: its environment, which every command it runs gets;
//   run(cmd, opts): every command it runs and waits for (git, kata, tern, omp, roundhouse verify, the
//     project lock, cache copies), with runCommand's options and result;
//   spawn(cmd, opts): what it starts and doesn't wait for, or waits for as long as a session runs (the notify hook,
//     the keep-awake inhibitor, the gateway, `tern events`, each session's `tern wait`), as Bun.spawn;
//   clock: { now, setTimeout, clearTimeout, setInterval, clearInterval, sleep }; pid: the pid its lock names;
//   flock(file): fileLock (src/runtime/file-lock.ts) (asks once, without waiting: { code: 0, release } once it is ours, 75 while another
//     holds it), for the machine's startup lock;
//   exit(code): called once when it ends, after its cleanup (the script's process exits with that code);
//   stdout(text), stderr(text): what it prints, only at startup (the rest goes to the feed); console's by default;
//   platform: the OS (process.platform's names), which picks the OS-dependent features (platformFeatures in src/runtime/platform.ts)
//     and how --stop reaches a running loop and this loop hears it (signalLoop, takeSignals in src/loop/signals.ts);
//   kill(pid, signal): how --stop signals the running loop off Windows; process.kill by default;
//   symlink: fs.symlinkSync, with which worktrees get their links (src/integrations/links.ts; a test's can refuse, as Windows does);
//   bun: { version, path }, the Bun it runs on (Bun.version, process.execPath): older than MIN_BUN (src/runtime/platform.ts) it refuses to start.
// The handle: exited (a promise of that code), ready (settles once startup is done or failed), signal(name)
// (SIGTERM/SIGHUP drain, SIGINT interrupts, SIGUSR1 detaches, SIGUSR2 is a reply), stop() (drain), pause(),
// resume(), tick(), state() (what it holds now) and cleanup() (what an exit releases: the lock, start-error.json).
// What the loop starts and doesn't wait for (the notify hook, the keep-awake inhibitor, the gateway, `tern events`, a session's `tern wait`),
// as Bun.spawn runs them: one child shape for all of them.
export type LoopChild = GatewayChild & WaitChild;
export type LoopSpawn = (cmd: string[], opts: Parameters<GatewaySpawn>[1] | Parameters<SpawnWait>[1] | Parameters<TernSpawn>[1] | { cwd?: string; stdin?: "ignore"; stdout?: "ignore"; stderr?: "ignore"; stdio?: ["ignore", "ignore", "ignore"] }) => LoopChild;
export interface LoopClock extends LoopTime { setInterval(fn: () => void, ms: number): Timer; clearInterval(t: Timer): void }
export const realClock: LoopClock = { now: Date.now, setTimeout: (fn, n) => setTimeout(fn, n), clearTimeout: (t) => clearTimeout(t), setInterval: (fn, n) => setInterval(fn, n), clearInterval: (t) => clearInterval(t), sleep: (n) => Bun.sleep(n) };

// Everything the loop does goes through these (see the comment above); each has the real one as its default.
export interface LoopDeps {
	argv: string[];
	cwd?: string;
	env?: NodeJS.ProcessEnv;
	run?: Run;
	spawn?: LoopSpawn;
	clock?: LoopClock;
	pid?: number;
	flock?: typeof fileLock;
	exit?: (code: number) => void;
	stdout?: (text: string) => void;
	stderr?: (text: unknown) => void;
	platform?: NodeJS.Platform;
	kill?: (pid: number, signal: string) => unknown;
	symlink?: typeof symlinkSync;
	bun?: { version: string; path: string };
	spawnOwner?: SpawnOwner; // starts a headless worker's owner process (the headless host's); tests fake it
}
// What the loop is once startLoop returns it: its signals and cleanups, and, once startup is done, the controls (stop … state).
export interface LoopHandle {
	exited: Promise<number>;
	handlers: Record<string, () => void>;
	cleanups: (() => void)[];
	code?: number;
	error?: unknown;
	ready: Promise<void>;
	unhandled?: (e: unknown) => void;
	signal(name: string): void;
	cleanup(): void;
	end(code: number): void;
	stop?(): void;
	pause?(): void;
	resume?(): void;
	tick?(): Promise<void>;
	controlRun?(id: string, action: ControlAction, opts?: { revision?: number | null; workers?: number | null; owner?: unknown }): { refused?: string; unchanged?: boolean; scope?: unknown };
	state?(): { running: RunRecord[]; pending: RunRecord[]; finished: LogRecord[]; waiting: unknown[]; draining: boolean; paused: boolean; idle: boolean; checking: string | null; admitting: number };
}
// TypeScript can't pick one of Bun.spawn's overloads for options that are only known as a union, so the real one is typed by LoopSpawn here.
export const bunSpawn = Bun.spawn as unknown as LoopSpawn;
export type SpawnOwner = (argv: string[], o: { log: string; env: Record<string, string> }) => { pid: number };
// The owner outlives this loop: its own session (detached), no stdin, its output appended to the attempt's log file, and
// the loop's environment as the host gives it (inherited, never in the spec).
export const realSpawnOwner: SpawnOwner = (argv, { log, env }) => {
	const fd = openSync(log, "a");
	try {
		const child = nodeSpawn(argv[0]!, argv.slice(1), { detached: true, stdio: ["ignore", fd, fd], env });
		child.unref();
		if (child.pid === undefined) throw new Error(`${argv[0]} did not start`);
		return { pid: child.pid };
	} finally { closeSync(fd); }
};
export function startLoop({ argv, cwd = process.cwd(), env = process.env, run = runCommand, spawn = bunSpawn, clock = realClock, pid = process.pid, flock = fileLock, exit = (code) => process.exit(code), stdout = console.log, stderr = console.error, platform = process.platform, kill = (p, signal) => process.kill(p, signal), symlink = symlinkSync, bun = { version: Bun.version, path: process.execPath }, spawnOwner = realSpawnOwner }: LoopDeps): LoopHandle {
	let resolveExit: (code: number) => void = () => {};
	const handle: LoopHandle = { exited: new Promise<number>((r) => { resolveExit = r; }), handlers: {}, cleanups: [], ready: Promise.resolve(), signal: () => {}, cleanup: () => {}, end: () => {} };
	// A signal before the loop handles it meets its default action, as a process's would: the loop ends.
	handle.signal = (name) => (handle.handlers[name] ?? (() => handle.end(128 + (constants.signals[name as keyof typeof constants.signals] ?? 0))))();
	handle.cleanup = () => { for (const f of handle.cleanups.splice(0)) try { f(); } catch {} };
	handle.end = (code) => {
		if (handle.code !== undefined) return;
		handle.code = code;
		handle.cleanup();
		resolveExit(code);
		exit(code);
	};
	handle.ready = loop({ argv, cwd, env, run, spawn, clock, pid, flock, exit, stdout, stderr, platform, kill, symlink, bun, spawnOwner }, handle).catch((e) => {
		if (e === STOPPED) return;
		handle.error = e;
		stderr(e);
		handle.end(1);
	}) as Promise<void>;
	return handle;
}
// What the loop reads of loop.lock/owner.json: its pid, the run it is (a ms timestamp), the token that says the lock is its own, its slot count, its host.
interface Owner extends LoopOwner { token?: unknown; slots?: unknown; host?: unknown }
const ownerOf = (v: unknown): Owner | null => (isObject(v) && typeof v.pid === "number" ? { ...v, pid: v.pid } : null);
type Shown = Awaited<ReturnType<ShowIssue>>;
type Submitted = NonNullable<ReturnType<typeof submittedWork>>;
interface Request { id: string; pub: Submitted }
// kata's "no such issue" exits: the issue is gone (see requestsOf).
const isGone = (e: unknown) => [2, 3, 4].includes(Number(isObject(e) ? e.status : NaN));
const STOPPED = Symbol("stopped"); // what a startup exit throws, so nothing after it runs (process.exit doesn't return)

async function loop({ argv, cwd, env, run: exec, spawn, clock: time, pid, flock, stdout, stderr, platform, kill, symlink, bun, spawnOwner }: Required<LoopDeps>, handle: LoopHandle): Promise<void> {
	// Once it has exited nothing more happens, as with a process that's gone: no output, timers or commands.
	const gone = () => handle.code !== undefined;
	const exit = (code: number) => handle.end(code);
	function quit(code: number): never { exit(code); throw STOPPED; } // at startup: nothing after it runs
	const timers = new Set<Timer>();
	handle.cleanups.push(() => { for (const t of timers) { time.clearTimeout(t); time.clearInterval(t); } });
	const after = (fn: () => void, n: number) => { if (gone()) return; const t = time.setTimeout(() => { timers.delete(t); fn(); }, n); timers.add(t); };
	const repeat = (fn: () => unknown, n: number) => { if (gone()) return; timers.add(time.setInterval(fn, n)); };
	const parsed = parseArgs(argv);
	if (parsed.error !== undefined) { stderr(parsed.error); quit(2); }
	const args = parsed;
	if (args.help) { stdout(usage); quit(0); }
	let slots = args.issue || args.runs ? 0 : args.slots; // --slots, until `roundhouse --slots N` names this run (slotsFile); a Run's own loop has none
	// Continuous scheduling: the loop picks work across the project (intake, tasks, its slots, main's repair, landings, epics).
	// Off (run --issue with no loop running, or run --runs for the saved Runs), the loop runs only Runs (src/loop/scopes.ts)
	// and exits once none is left.
	const continuous = !args.issue && !args.runs;
	// A Run's models are its own; the loop's (and its judge's) come from everything else.
	const loopArgs: ModelArgs = args.issue ? { judgeModel: args.judgeModel } : args;
	const runModels = args.issue ? { generator: args.generatorModel ?? args.model ?? null, evaluator: args.evaluatorModel ?? args.model ?? null } : null;
	// bare `roundhouse --slots N`: a control, like --pause
	// a Run's loop names a Tern session, or is headless (which has none); only a bare control has neither
	const isRun = Boolean(args.session) || args.host === "headless";
	const control = args.slotsGiven && !isRun && !args.dryRun;
	const tool = TOOL;
	// The loop's polling periods (not its 60 s tick or the judge's thresholds), scaled down by the tests.
	const ms = (n: number) => n * (Number(env.ROUNDHOUSE_TIME_SCALE) || 1);
	// What tests wait on instead of sleeping, to show something didn't happen: with ROUNDHOUSE_ROUNDS set, each of the
	// loop's rounds (an admission pass, a status read, the periodic checks) appends "<name>" to that file as it
	// starts and "<name> done" as it ends (fx.rounds in test/support/loop-fixture.js).
	const round = (name: string) => { if (env.ROUNDHOUSE_ROUNDS && !gone()) try { appendFileSync(env.ROUNDHOUSE_ROUNDS, `${name}\n`); } catch {} };
	const startHash = toolHash(tool); // before anything awaits: the code this loop runs, for the tower's update notice
	// requireState: no state dir means no feed, lock or start-error.json to write, so the refusal goes to stderr with the exit code.
	// --checkout: the daemon's launch of one project; a checkout holding another identity is refused before anything is written.
	const st = await requireState(exec, cwd, { env, expect: args.checkout ?? undefined }).catch((e: unknown) => { stderr(messageOf(e)); return quit(1); });
	const { common, root } = st; // root: the main checkout, wherever in the repo this was started: every command runs there
	const statusDir = st.dir;
	const name = basename(root);

	// ── output ──────────────────────────────────────────────────────────────────────────────────
	// Lines keep their colour codes until feed() reads a line's level from them.
	const ansi = (n: number): Paint => (s) => `\x1b[${n}m${s}\x1b[0m`;
	const [dim, bold, red, green, yellow, blue, magenta, cyan] = [2, 1, 31, 32, 33, 34, 35, 36].map(ansi);
	const clock = () => new Date(time.now()).toTimeString().slice(0, 5);
	// Text over n characters keeps its first n (its last n with tail), marked where it was cut.
	const clip = (s: string, n: number, tail?: boolean) => (s.length <= n ? s : tail ? `…${s.slice(-n)}` : `${s.slice(0, n)}…`);
	const roleTag = (role: string) => (role === "evaluator" ? magenta : cyan)(role.padEnd(9));
	let started = false;
	// One say() is one feed entry. Its level is its first colour (red error, yellow warn, green ok, else info) unless
	// given; its issue is the first word naming an issue the loop knows (running, pending, finished, waiting
	// on you, or waiting on another session).
	const feedFile = join(statusDir, "feed.jsonl");
	function feed(lines: string[], level?: string, kind?: string) {
		if (gone()) return;
		const text = lines.join("\n"), plain = text.replace(/\x1b\[\d+m/g, "");
		const colour = /\x1b\[(3[1-6])m/.exec(text)?.[1];
		const known = started ? new Set<string | undefined>([...[...running.values(), ...pending.values(), ...finished].map((r) => r.id), ...waitingOn().map((i) => i.short_id), ...clashes.keys()]) : new Set<string | undefined>();
		// Capped: a reader skips a feed line over 64 KiB, and a command's error can be any size.
		const entry = { time: new Date(time.now()).toISOString(), level: level ?? (colour ? { "31": "error", "33": "warn", "32": "ok" }[colour] : undefined) ?? "info", issue: plain.match(/[\w-]+/g)?.find((w) => known.has(w)) ?? null, text: clip(plain.trim(), 8000), ...(kind && { kind }) };
		try { appendFeed(feedFile, entry); } catch {} // bounded, and readable after a torn line (appendFeed in src/status/feed.ts)
		if (started) saveBoard();
	}
	const say: Say = (...lines) => void (lines.length && feed(lines));
	let hookFailed = false; // the notify hook's first failure is reported; later ones would only repeat it
	// Notifications go only to the user's notify hook: Tern toasts what the user sees (alerts in the feed, the
	// board's issues waiting on you). kind: the watch's (approval, stuck, provider), kept on the feed entry so the block
	// can leave a live approval Tern already announces to Tern.
	function notify(text: string) {
		if (gone() || !config.notify) return;
		const failed = (why: string) => {
			if (hookFailed) return;
			hookFailed = true;
			say(yellow(`${clock()}  The notify command failed (${why}); the loop goes on, and further failures aren't reported.`));
		};
		// The message is $1, an argument of its own: it never becomes shell text.
		try {
			spawn([sh, "-c", config.notify, "roundhouse-notify", clip(text, 2000)], { cwd: root, stdin: "ignore", stdout: "ignore", stderr: "ignore" }) // an argv too long throws E2BIG
				.exited.then((code) => code && failed(`exit ${code}`), (e: unknown) => failed(messageOf(e)));
		} catch (e) {
			failed(messageOf(e));
		}
	}
	function alert(text: string, kind?: string) {
		feed([text], "alert", kind);
		notify(text);
	}
	// Every fail() is at startup. Its message is also saved in start-error.json for `status --json` (the Tern
	// block shows it on a stopped project), until a loop gets through startup or a running one exits. retryable: it may
	// pass on its own (a probe's timeout, connection error or 5xx), so supervision starts the loop again after its backoff.
	function fail(text: string, { retryable = false } = {}): never {
		if (isRun) feed([text], "error");
		stderr(text);
		if (!(args.stop || args.pause || args.resume || control || args.boost)) saveStartError(text, retryable);
		quit(1);
	}
	function saveStartError(text: string, retryable = false) { try { atomicWrite(startErrorFile, JSON.stringify({ at: time.now(), error: text, ...(retryable && { retryable }) })); } catch {} }

	// The loop that owns this repo, when its owner.json names a live one.
	const liveOwner = async () => { const owner = ownerOf(readJsonSafe(join(lockDir, "owner.json"), null)); return owner && (await loopRunning(owner, run, { platform })) ? owner : null; };
	// ── commands ────────────────────────────────────────────────────────────────────────────────
	// Short controls have a deadline (runCommand's default); project checks and cache copies pass timeout: 0.
	// Once the loop has exited a command never settles: what was waiting on it ends with the loop.
	const run: Run = (cmd, opts = {}) => (gone() ? new Promise<CommandResult>(() => {}) : exec(cmd, { cwd: root, env, ...opts }));
	// A failure's text (commandOut in src/runtime/command.ts) is its last 2000 characters (where a command says what went wrong): it goes on into
	// the feed, run records and the notify hook's argv, worded as roundhouse reply and --dry-run word it.
	const { must, kata } = commands(run);
	// roundhouse next (src/loop/next.ts) in this process, its kata calls through run, failing as must does.
	const next = async (...a: string[]) => commandOut(["roundhouse", "next", ...a], await nextRun(a, { cwd: root, env, run }));
	const showIssue = async (id: string) => normalizeShow(await kata("show", id));
	// The human's own writes and the loop's, whatever the starting environment's KATA_* says.
	const as = (author?: string | null) => {
		const e = { ...env };
		delete e.KATA_TEAMMATE;
		if (author) e.KATA_AUTHOR = author;
		else delete e.KATA_AUTHOR;
		return { env: e };
	};
	const kataDo = (args: string[], who?: string | Record<string, string | undefined>) => must(["kata", ...args], typeof who === "object" ? { env: who } : as(who));
	// A hold the loop puts on an issue (a budget or a limit reached, a run it can't finish cleanly, a branch no evaluator may
	// see): blocked, work.attention needs-human with the reason, message as a comment; back to before when it's answered
	// (else where it is, its claim released). cause: the hold's typed cause (CAUSES.blocked in src/issues/status.ts), when one fits;
	// returned: the rejected cause a hold that returns to rejected keeps for the attempt after it.
	// Read first, so the move is conditional on the status it holds; one lost race is read again.
	const escalate = async (id: string, message: string, { before = null, cause = null, returned = null }: { before?: string | null; cause?: string | null; returned?: string | null } = {}) => {
		for (let tries = 0; ; tries++) {
			try { return await moveStatus(kataDo, id, await showIssue(id), undefined, "blocked", { comment: message, as: "roundhouse", attention: "needs-human", reason: holdReason(message), before, cause, returned }); } catch (e) { if (!flagOf(e, "lost") || tries) throw e; }
		}
	};
	// A stopped epic Run's root stays unpublished until you hand it back: a hold on the root (unless one is on it already),
	// put before the Run ends, so continuous scheduling (checkEpics leaves a held root alone) can't publish it once the Run
	// is gone, nor can a later loop. Your reply hands it to the loop, which publishes it once every issue under it is closed;
	// a new Run of it needs that reply too. Returns null once it is held (or needs no hold), else the error.
	const holdStopped = async (scope: Scope, shown: Shown): Promise<unknown> => {
		if (scope.kind !== "epic" || !scope.plan.root || shown.issue.status === "closed" || issueStatus(shown) === "blocked") return null;
		try { await escalate(scope.issue, `roundhouse: Run ${scope.id} of ${scope.issue} was stopped: ${scope.plan.branch} keeps what was integrated and is not published. Reply to hand it to the loop, which publishes it once every issue under it is closed (or reply, then start a new Run of it).`); return null; } catch (e) { return e; }
	};
	// A stopped Run whose issue was already handed to the forge (approved, its work.branch's record still "submitted": what
	// followPulls follows) isn't held and doesn't end yet: a stop can't take back a pull request, so the Run stays, stopping,
	// with no session and no new publication, while the loop follows the request (followPulls: a loop running only Runs
	// follows their issues alone), until it merges (the issue closes: the Run ends closed) or is closed unmerged or can't
	// merge (the issue goes where followPulls sends it, held or back for work: the Run ends stopped). Saved stopping, it is followed across a restart the same way.
	// An epic Run's issues are its too (integration "issue": each child is its own request), so the Run stays while any is
	// open; the issues it reserved and never started stay reserved, untouched, until it ends.
	const submittedFor = (shown: Shown) => {
		const branch = shown.issue.metadata?.["work.branch"];
		return shown.issue.status !== "closed" && issueStatus(shown) === "approved" && typeof branch === "string" ? submittedWork(statusDir, branch) : null;
	};
	// The requests a stopping Run waits on, [{ id, pub }]: its issue's (shown: as read, null when closed or gone) and its
	// members'. A member that can't be read now (other than gone) throws: the Run waits a round rather than end past it.
	const requestsOf = async (scope: ActiveScope, shown: Shown | null) => {
		const own = shown && submittedFor(shown), reqs: Request[] = own ? [{ id: scope.issue, pub: own }] : [];
		for (const id of scope.kind === "epic" ? scope.members ?? [] : []) {
			let m: Shown;
			try { m = await showIssue(id); } catch (e) { if (isGone(e)) continue; throw e; }
			const pub = submittedFor(m);
			if (pub) reqs.push({ id, pub });
		}
		return reqs;
	};
	const prWords = (pub: Submitted) => `pull request #${pub.pr.number}${pub.pr.url ? ` (${pub.pr.url})` : ""}`;
	const requestWords = (reqs: Request[]) => {
		if (reqs.length === 1) { const [{ id, pub }] = reqs; return `${pub.branch} was already submitted as ${prWords(pub)}, which the stop doesn't close or cancel: it can still merge there (approved and auto-merged, or merged by someone). The loop follows it with no session and no new publication: merged, ${id} closes and the Run ends; closed unmerged or unable to merge, ${id} is ${pub.epic ? "held for you" : "held for you (closed) or sent back for work (can't merge)"} and the Run ends stopped`; }
		const list = reqs.map(({ id, pub }) => `${id}'s ${pub.branch} as ${prWords(pub)}`);
		return `${reqs.length} requests were already submitted (${list.slice(0, -1).join(", ")} and ${list.at(-1)}), which the stop doesn't close or cancel: each can still merge there (approved and auto-merged, or merged by someone). The loop follows each with no session and no new publication: merged, its issue closes; closed unmerged or unable to merge, its issue is held for you (closed) or sent back for work (can't merge). The Run ends once none is left open; nothing else of it starts`;
	};

	// ── state ───────────────────────────────────────────────────────────────────────────────────
	const lockDir = join(statusDir, "loop.lock");
	const startErrorFile = join(statusDir, "start-error.json");
	let initializing = true; // startup (recovery) not done: signals wait, exit leaves start-error.json

	// Controls from another terminal. --pause writes the running loop's run id (owner.json run) to pauseFile: a loop
	// is paused only while it names its own run, so a later loop starts unpaused. The loop rereads it.
	// --slots N writes { run, slots } to slotsFile the same way: a later loop doesn't take the count.
	const pauseFile = join(statusDir, "paused"), slotsFile = join(statusDir, "slots");
	// A Run's control (--run <id> --pause | --resume | --workers N | --stop --confirm), loop running or not: saved as the Run's
	// next revision (controlScope in src/loop/scopes.ts), which the loop applies on its next round (SIGUSR2 makes that now).
	// --owner names the loop the control was decided under ("none": no loop): another one, or a loop since started or gone,
	// refuses it, as --revision refuses a Run that changed since. A stop of a Run with no loop and no session of it left ends
	// it here, under the loop's lock, so no loop can claim under it meanwhile; else the loop that holds or next adopts it does.
	if (args.runId) {
		function no(text: string): never { stderr(text); return quit(1); }
		const owner = await liveOwner();
		const live = owner !== null;
		const ownerNow = owner ? String(owner.run ?? "") : "none";
		if (args.owner !== null && args.owner !== ownerNow) no(`Run ${args.runId} not changed: the repo's loop changed since (you saw ${args.owner === "none" ? "no loop" : `loop run ${args.owner}`}; ${live ? `loop run ${ownerNow} runs now` : "no loop runs now"}): read it again.`);
		const action = args.pause ? "pause" : args.resume ? "resume" : args.stop ? "stop" : "workers";
		const r = controlScope(statusDir, args.runId, action, { revision: args.revision, workers: args.workers, now: time.now() });
		if (r.refused !== undefined) no(`Run ${args.runId} not changed: ${r.refused}.`);
		const s = r.scope, name = `Run ${s.id} of ${s.issue}`, rev = `revision ${s.revision}`;
		if (r.unchanged) { stdout(`${name} already ${s.paused ? "is paused" : action === "workers" ? `runs ${s.workers} worker${s.workers === 1 ? "" : "s"}` : "runs"} (${rev}): nothing changed.`); quit(0); }
		if (owner) try { signalLoop(statusDir, owner, "SIGUSR2", { platform, kill }); } catch {} // gone meanwhile: the next loop applies it
		const later = owner ? `loop ${owner.pid} applies it now` : `no loop runs: the next one applies it (roundhouse run --session <name> --runs starts one for the saved Runs alone)`;
		if (action === "pause") stdout(`Paused ${name} (${rev}): no new session or hand-off of it; its running sessions finish. roundhouse --run ${s.id} --resume resumes it. ${later}.`);
		else if (action === "resume") stdout(`Resumed ${name} (${rev}): ${later}.`);
		else if (action === "workers") stdout(`${name} runs ${s.workers} worker${s.workers === 1 ? "" : "s"} from now on (${rev}): more start work at once; with fewer, running sessions finish and nothing new starts until it is under ${s.workers}. ${later}.`);
		else if (live) {
			let reqs: Request[] = [];
			try { const shown = await showIssue(s.issue); reqs = await requestsOf(s, shown.issue.status === "closed" ? null : shown); } catch {} // unread: the loop's feed says it once it applies the stop
			stdout(`Stopping ${name} (${rev}): its running sessions finish, nothing more of it starts, then it ends and gives back what it reserved; finished work stays${reqs.length ? `. ${requestWords(reqs)}` : s.kind === "epic" && s.plan.root ? ` and ${s.plan.branch} is not published` : ""}. ${later}.`);
		} else {
			let got = null;
			try { got = acquireLock(lockDir, { pid, now: time.now, info: { control: "run stop" } }); } catch {}
			try {
				const { records: saved, unreadable } = got?.ok ? loadRecords(join(statusDir, "runs")) : { records: [], unreadable: [] };
				const held = saved.some((x) => x.scope === s.id) || unreadable.length > 0, root = s.kind === "epic" && s.plan.root;
				let unheld: unknown = null, reqs: Request[] = [], unread: unknown = null;
				if (got?.ok && !held) try {
					let shown: Shown | null = null;
					try { shown = await showIssue(s.issue); } catch (e) { if (root || !isGone(e)) throw e; }
					reqs = await requestsOf(s, shown?.issue.status === "closed" ? null : shown);
					if (!reqs.length && root && shown) unheld = await holdStopped(s, shown);
				} catch (e) { if (root) unheld = e; else unread = e; }
				if (got?.ok && !held && !unheld && !unread && !reqs.length && endScope(statusDir, s, stoppedOutcome(s), time.now())) stdout(`Stopped ${name} (${rev}): no session of it was left, so it ended now and gave back what it reserved; finished work stays${root ? ` and ${s.plan.branch} is not published: it waits for your reply` : ""}.`);
				else if (reqs.length) stdout(`Stopping ${name} (${rev}): nothing more of it starts. ${requestWords(reqs)}. No loop runs now: the next one follows ${reqs.length === 1 ? "it" : "them"} (roundhouse run --session <name> --runs starts one for the saved Runs alone).`);
				else stdout(`Stopping ${name} (${rev}): ${unheld ? `its epic ${s.issue} couldn't be held (${messageOf(unheld)})` : unread ? `its issues couldn't be read (${messageOf(unread)})` : got?.ok ? "a session of it is still saved" : "a loop is starting"}, so the loop that runs it next lets that finish, starts nothing more of it and then ends it.`);
			} finally { if (got?.ok) releaseLock(lockDir, got.token); }
		}
		quit(0);
	}
	if (args.stop || args.pause || args.resume || control) {
		const owner = await liveOwner();
		if (!owner) return fail("No loop is running.");
		if (args.stop) {
			// It can exit between the check and the signal: say so, not a stack.
			try { signalLoop(statusDir, owner, args.now ? "SIGUSR1" : "SIGTERM", { platform, kill }); } catch (e) { fail(isObject(e) && e.code === "ESRCH" ? "The loop exited meanwhile." : `Couldn't signal loop ${owner.pid}: ${messageOf(e)}`); }
			stdout(args.now ? `Asked loop ${owner.pid} to exit now: running sessions are left for the next loop.` : `Asked loop ${owner.pid} to drain: no new sessions, it exits when the running ones are finalized.`);
		} else if (args.resume) {
			rmSync(pauseFile, { force: true });
			stdout(`Resumed loop ${owner.pid}.`);
		} else if (owner.run == null) fail(`Loop ${owner.pid} predates --${args.pause ? "pause" : "slots"}; Stop and Start it to use it.`);
		else if (control) {
			atomicWrite(slotsFile, JSON.stringify({ run: owner.run, slots }));
			stdout(`Asked loop ${owner.pid} to run ${slots} slot${slots === 1 ? "" : "s"}${owner.slots ? ` (was ${owner.slots})` : ""}: more start work now; with fewer, running sessions finish and nothing new starts until it is under ${slots}.`);
		} else {
			atomicWrite(pauseFile, JSON.stringify({ run: owner.run }));
			stdout(`Paused loop ${owner.pid}: no new sessions or hand-offs; running ones finish and are finalized. roundhouse --resume resumes it.`);
		}
		quit(0);
	}
	if (!isRun && !args.boost) { stderr(paneless); quit(2); } // bin/roundhouse refuses this before it gets here; --boost is a control, below
	// Only doctor and init checked the Bun version; an old Bun starts the loop into the subprocess-wait bug the minimum exists for.
	{ const old = bunProblem(bun); if (old) fail(`${old.text} ${old.next} Nothing was claimed.`); }
	// run --issue|--epic: a loop that already runs this repo takes the Run on its own host, so the prerequisites of another host
	// (a saved tern's --session, the headless helper) are never asked of it. ownerCheck refuses one decided under another loop
	// (--owner) and one whose explicit --host or --session names another host than the running loop's: never run there instead.
	const ownerToken = (o: Owner | null) => (o ? String(o.run ?? "") : "none");
	const ownerCheck = (o: Owner | null) => {
		if (args.owner !== null && args.owner !== ownerToken(o)) refuse(`No Run started: the repo's loop changed since (you saw ${args.owner === "none" ? "no loop" : `loop run ${args.owner}`}; ${o ? `loop run ${ownerToken(o)} runs now` : "no loop runs now"}): read it again.`);
		if (o && (args.hostGiven || args.session) && typeof o.host === "string" && o.host !== args.host) refuse(`No Run started: loop ${o.pid} runs this repo on host ${o.host}, not ${args.host}, and a Run goes to the loop that runs: leave out --host and --session to hand it to that loop, or stop it first.`);
	};
	const runOwner = args.issue ? await liveOwner() : null;
	if (args.issue) ownerCheck(runOwner);
	// run --issue|--epic with no loop running and neither --session nor --host (parsed as headless): the host is the project's
	// saved preference, else headless, the CLI's own. A saved tern needs the Tern session its tabs open in, which only --session
	// names: refused, never run on another host instead.
	if (args.issue && !runOwner && !args.session && !args.hostGiven) {
		let saved: string | null = null;
		try { saved = readRegistry(env, platform).projects.find((p) => p.id === st.id)?.host ?? null; } catch (e) { refuse(`No Run started: can't read the project registry for this project's saved host (${messageOf(e)}): pass --host headless or --session <name>.`); }
		if (saved === "tern") refuse("No Run started: this project's saved host is tern, whose sessions open in a Tern session: pass --session <name> to run it there, or --host headless.");
	}
	// The headless host needs its compiled process helper (macOS only): learned before anything is claimed.
	if (args.host === "headless" && !runOwner) try { ensureHelper(env, platform); } catch (e) { fail(`${messageOf(e)} Nothing was claimed.`); }

	const { config, sources } = (() => { try { return readConfig(root, env); } catch (e) { return fail(messageOf(e)); } })();
	// Before anything is claimed: main must hold the config its checks and merges read (trunkRefusal in src/projects/setup.ts).
	{ const why = await trunkRefusal((cmd) => run(cmd)); if (why) fail(why); }
	// ── a Run (run --issue) ─────────────────────────────────────────────────────────────────────
	// A Run is started only on what the loop itself would pick now, and before anything is claimed: it never takes
	// work another session or Run holds (src/loop/scopes.ts). Refused, it exits 1 having changed nothing. An epic Run
	// (--epic) takes the issues under its parent, read live; the parent itself is never built.
	function refuse(text: string): never { stderr(text); return quit(1); }
	const issueId = args.issue ?? ""; // the Run's issue: what follows only runs once --issue is set
	const runPlan = async (id = issueId): Promise<PlanResult> => { // the issue's publication plan, read-only: { plan } or { problem }
		const kept = readPlan(statusDir, id);
		const r: PlanResult = kept ? { plan: kept } : resolvePlan(config, await issueChain(showIssue, id), (ref) => readPlan(statusDir, ref));
		return "plan" in r && r.plan.root && !args.epic ? { problem: `${id} is an epic: its children are the work; run them with --epic ${id}` } : r;
	};
	const problemOf = (r: PlanResult | { plan: Plan } | { problem: string }) => ("problem" in r ? r.problem : null);
	// own: a Run's id, whose run records (the loop's claims under it) are that Run's progress, not a reason to refuse it.
	const runRefusal = async (own: string | null = null): Promise<string | null> => {
		const [open, ready] = await Promise.all([kata("list", "--status", "open", "--limit", "0"), kata("ready", "--limit", "0")]);
		const records = loadRecords(join(statusDir, "runs")).records.filter((r) => !own || r.scope !== own);
		if (!args.epic) return issueRefusal(issueId, { open, ready, records }) ?? problemOf(await runPlan());
		const why = epicRefusal(issueId, { open, records });
		if (why) return why;
		if (!(await membership(showIssue, issueId)).all.size) return `${issueId} has no issues under it: run it with --issue ${issueId}`;
		return problemOf(await runPlan());
	};
	// Saves the Run (its models and frozen plan) once the issue can run, private (starting) so no loop claims under it yet,
	// and for an epic Run reserves every issue under it (all or none), then checks again: a claim the loop made meanwhile
	// (it saves its run record before it reads the scope file, src/loop/runs.ts reserve) refuses it. Handed to a running
	// loop (reviewed: the owner this start was decided under), it then reads that loop again, after every Kata read: a loop
	// replaced (a new lock generation), gone or draining since refuses it. A refusal withdraws the Run whole, its
	// reservations too, so nothing of it was ever dispatchable. Only then is it activated, and owner.json read once more:
	// a loop that replaced the reviewed one in that last instant has the Run withdrawn, or, when it already took it, is
	// named as the loop that runs it. Returns the scope and the loop it went to (null: this process's own).
	async function startRun(reviewed: Owner | null): Promise<{ scope: Omit<Scope, "starting">; to: Owner | null }> {
		const why = await runRefusal().catch((e: unknown) => messageOf(e));
		if (why) refuse(`No Run started: ${why}.`);
		const frozen = await freezePlan(statusDir, issueId, config, showIssue, time.now(), (a: string[]) => run(["git", ...a])).catch((e: unknown) => ({ problem: messageOf(e) }));
		if ("problem" in frozen) return refuse(`No Run started: ${issueId}'s publication can't be planned: ${frozen.problem}.`);
		const scope = createScope(statusDir, { kind: args.epic ? "epic" : "issue", issue: issueId, models: runModels, plan: frozen.plan, workers: args.workers, hold: true }, time.now(), pid);
		if (!scope) return refuse(`No Run started: ${heldBy(statusDir, issueId)}.`);
		const withdrawn = (text: string): never => { dropScope(statusDir, scope); return refuse(`No Run started: ${text}.`); };
		if (args.epic) {
			const r = await reserveAll(statusDir, scope, showIssue).catch((e: unknown) => ({ problem: messageOf(e) }));
			if (!("members" in r)) withdrawn("problem" in r ? r.problem : `${issueId} overlaps other Runs, so none of its issues was taken: ${"conflicts" in r ? r.conflicts.join(", ") : ""}`);
		}
		const again = await runRefusal(scope.id).catch((e: unknown) => messageOf(e));
		if (again) withdrawn(again);
		if (!reviewed) return { scope: activateScope(statusDir, scope), to: null };
		const changed = (now: Owner | null) => ownerToken(now) !== ownerToken(reviewed) || now?.pid !== reviewed.pid;
		const changedText = (now: Owner | null) => `the repo's loop changed while the Run was being started (loop ${reviewed.pid} then, ${now ? `loop ${now.pid}` : "no loop"} now): start it again`;
		const now = await liveOwner();
		if (changed(now)) withdrawn(changedText(now));
		const board = readJsonSafe(join(lockDir, "board.json"), null);
		if (isObject(board) && board.draining) withdrawn(`loop ${reviewed.pid} is draining. Start the Run once it has exited`);
		const active = activateScope(statusDir, scope);
		const after = ownerOf(readJsonSafe(join(lockDir, "owner.json"), null));
		if (!changed(after)) return { scope: active, to: reviewed };
		if (dropScope(statusDir, active)) refuse(`No Run started: ${changedText(after)}.`);
		return { scope: active, to: after }; // the replacement took it: it runs there, and the start says so
	}
	const runLine = (scope: Omit<Scope, "starting">) => `Run ${scope.id} of ${scope.kind === "epic" ? `the issues under ${scope.issue} (${scope.workers} worker${scope.workers === 1 ? "" : "s"})` : scope.issue}: generator on ${scope.models?.generator ?? "the project's model"}, evaluator on ${scope.models?.evaluator ?? "the project's model"}, ${scope.plan.integration} integration, ${scope.plan.root ? `${scope.plan.publish} of ${scope.plan.branch} into main once all are done` : `${scope.plan.publish} into ${scope.plan.base}`}`;
	// ── a capacity boost (--boost) ──────────────────────────────────────────────────────────────
	// The running loop's offer (board.json boost: its admission's projection) taken for exactly the plan the person
	// confirmed (--plan: the offer's key; --expect: its starts, in order). This process decides nothing and changes nothing
	// itself: it files the request in statusDir/boosts and the loop, the owner, answers it in its next admission
	// (answerBoosts), before any fill, on a fresh read of the queue and a projection that reuses nothing. Any input that
	// changed (the regular count, a pick, its order or role, what's busy, what waits and why, a pause, drain, lock or free
	// slot) refuses it whole, naming the plan now, and nothing is saved, claimed or resized. What it prints is the loop's
	// answer. A request the loop hasn't taken within a minute is withdrawn (nothing changed); one it took is waited for.
	if (args.boost) {
		const expect = args.expect ?? [];
		const owner = await liveOwner();
		if (!owner) return refuse("No slots added: no loop is running.");
		if (args.owner !== null && args.owner !== String(owner.run ?? "")) refuse(`No slots added: the repo's loop changed since (you saw loop run ${args.owner}; loop run ${owner.run ?? "?"} runs now): read it again.`);
		if (owner.run == null) refuse(`No slots added: loop ${owner.pid} predates --boost; Stop and Start it first.`);
		const dir = join(statusDir, "boosts"), id = `${time.now()}-${pid}-${crypto.randomUUID().slice(0, 8)}`;
		const file = join(dir, `${id}.json`), answer = join(dir, `${id}.answer`);
		mkdirSync(dir, { recursive: true });
		atomicWrite(file, JSON.stringify({ run: owner.run, mode: args.boost, expect, plan: args.plan }));
		const withdraw = () => { try { rmSync(file); return true; } catch { return false; } }; // false: the loop took it
		try { signalLoop(statusDir, owner, "SIGUSR2", { platform, kill }); } catch {} // gone meanwhile: the check below says so
		const deadline = time.now() + 60_000;
		const told = () => {
			const a = readJsonSafe(answer, null);
			if (!isObject(a)) return;
			rmSync(answer, { force: true });
			const text = String(a.text);
			if (a.ok === true) { stdout(text); quit(0); }
			refuse(text);
		};
		for (let n = 0; ; n++) {
			told();
			if (n % 10 === 9 && !(await loopRunning(owner, run, { platform }))) {
				told(); // it answered as it exited
				refuse(withdraw() ? "No slots added: the loop exited before it took the request." : `Loop ${owner.pid} exited before it answered: roundhouse status says what it saved.`);
			}
			if (time.now() > deadline && withdraw()) refuse(`No slots added: loop ${owner.pid} didn't take the request within a minute (it may be busy). Nothing changed; try again.`);
			await time.sleep(200);
		}

	}
	if (args.issue) {
		// A loop already owns this repo: the Run is handed to it (it reads the scopes each round; SIGUSR2 makes that now),
		// checked again. One that exited or changed since the read above, which spared this start another host's
		// prerequisites, refuses it; one that started since takes it, as the read above would have.
		const owner = await liveOwner();
		if (runOwner && (ownerToken(owner) !== ownerToken(runOwner) || owner?.pid !== runOwner.pid)) refuse(`No Run started: the repo's loop changed while the Run was being started (loop ${runOwner.pid} then, ${owner ? `loop ${owner.pid}` : "no loop"} now): start it again.`);
		ownerCheck(owner);
		if (owner) {
			const board = readJsonSafe(join(lockDir, "board.json"), null);
			if (isObject(board) && board.draining) refuse(`No Run started: loop ${owner.pid} is draining. Start the Run once it has exited.`);
			const { scope, to } = await startRun(owner);
			const loop = to ?? owner; // the loop that has the Run, as startRun read it last
			try { signalLoop(statusDir, loop, "SIGUSR2", { platform, kill }); } catch {} // gone meanwhile: the next loop adopts the Run
			stdout(`${runLine(scope)}. Handed to loop ${loop.pid}: it runs in none of its slots.`);
			quit(0);
		}
		// None: this process becomes the repo's loop, its scheduling off. Refused now, it starts nothing.
		const why = await runRefusal().catch((e) => e.message);
		if (why) refuse(`No Run started: ${why}.`);
	}
	// run --runs: a loop for the saved Runs alone, as after a stop, detach or crash; with none saved there is nothing to run.
	if (args.runs && !readScopes(statusDir).scopes.length) refuse("No Run is saved: start one with run --issue <id> or --epic <id>.");
	// What this OS and PATH offer: holdWhenLocked needs screen-lock detection, so without it the loop doesn't start
	// (it would never hold); keep-awake is said once below and otherwise skipped. Windows needs an sh (findShell) for
	// notify and for the checks its roundhouse verify runs: without one the loop doesn't start.
	const features = platformFeatures({ platform, env, which: (n) => Bun.which(n, { PATH: env.PATH ?? "" }) });
	{ const held = heldWithoutDetection(config, sources, features.screenLock, root, env); if (held) fail(`${held.text} Set holdWhenLocked to false there, then start again. Nothing was claimed.`); }
	const shell = features.shell;
	if (shell && !shell.path) return fail(`${featureLine(shell)} ${shell.next} Then start again. Nothing was claimed.`);
	const sh = shell?.path ?? "sh";
	// mcpServers: an omp that predates mcp.allowedServers and --only-mcp would load every server, so the loop doesn't
	// start on one, nor on an omp whose version can't be read (ompMcpProblem in src/integrations/omp.ts): the limit is never dropped quietly.
	if (config.mcpServers) {
		const r = await run(["omp", "--version"], { timeout: 15_000 }).catch(() => null);
		const why = ompMcpProblem(r?.code === 0 ? r.out : null);
		if (why) fail(`${why} Nothing was claimed.`);
	}
	const models = resolveModels(loopArgs, config.model); // read once: a running loop never switches models
	const presets = resolvePresets(config.model); // the omp preset each role's sessions start on (null: omp's default preset)
	// With judgeType llm (the default), the startup probe and every judge call run omp -p through ompPrint (src/integrations/omp.ts) on this loop's run.
	const routeFor: Record<string, string> = config.route ? routeRoles(config.route) : {}; // each role: "auto" or its pinned tier
	const subagentTier = config.route?.subagents ?? null; // route.subagents: sessions' subagents run on this tier's selector (omp/extensions/roundhouse.ts)
	const pinned = config.route ? routableRoles(loopArgs).filter((role) => routeFor[role] !== "auto") : []; // launch on their tier, no judgment
	const routed = config.route ? routableRoles(loopArgs).filter((role) => routeFor[role] === "auto") : []; // the roles a judgment picks the model for
	let router: Router | null = null; // (state, rounds) → { tier, tierP, model } | null, once startup has seen the judge answer
	let judge: Judge | null = null; // askModel's calls (clashes, agents' questions): model.judge through the gateway with judgeType systemone, else omp -p
	let gateway: Gateway | null = null; // judgeType systemone's `omp auth-gateway stdio` child: routing's judgments and intake's
	const wtDir = resolve(root, config.worktrees);
	const runStart = time.now();
	// The count `roundhouse --slots N` asked this run for, else null.
	const slotsAsked = (): number | null => { try { const v = readJson(slotsFile, null); return isObject(v) && v.run === runStart && typeof v.slots === "number" && Number.isSafeInteger(v.slots) && v.slots >= 1 ? v.slots : null; } catch { return null; } };
	// roundhouse reply sends SIGUSR2 once it asked for a clear (statusDir/replied) and took the hold off:
	// apply it and look for work now. In before the lock is ours, so the signal never meets its default action (exit).
	// A clear that can't be applied (an unreadable replied folder, a full disk writing counters.json) is said, not
	// thrown: a throw here would be uncaught and end the loop. The next admission applies it again.
	handle.handlers.SIGUSR2 = () => {
		if (initializing) return;
		try { applyClears(statusDir, counters); } catch (e) { say(red(`${clock()}  applying a reply's clear: ${messageOf(e)}; the loop goes on`)); }
		tick();
	};
	// roundhouse --stop --now; acted on once startup is done (detachIfAsked).
	let detachAsked: boolean | "told" = false;
	handle.handlers.SIGUSR1 = () => { detachAsked = true; if (!initializing) detachIfAsked(); };
	let lockToken: string | null = null;
	// run --pause: paused from its first round, written once the lock is this loop's and before its owner.json shows it, so
	// only the winning start ever writes it (a start that loses writes nothing) and a resume, which needs that owner, comes after.
	{
		// launch: the daemon's launch id (run --launch), which tells its supervisor this lock is that launch's loop
		let pauseError: unknown = null;
		const claimed = args.paused ? () => { try { atomicWrite(pauseFile, JSON.stringify({ run: runStart })); } catch (e) { pauseError = e; throw e; } } : undefined;
		let got: LockResult;
		try {
			got = acquireLock(lockDir, { pid, now: time.now, claimed, info: { slots, session: args.session, host: args.host, run: runStart, hash: startHash, settings: settingsDigest(config), continuous, launch: args.launch } }); // roundhouse status --json reads slots, session, host, hash, settings and continuous; --pause names run
		} catch (e) { if (pauseError) fail(`Couldn't start paused: ${messageOf(e)}. Nothing was claimed.`); throw e; }
		if (!got.ok) fail(`Another loop is running${got.pid ? ` (pid ${got.pid})` : ""}${got.why ? `: ${got.why}` : ""}.`);
		lockToken = got.token;
	}
	handle.cleanups.push(() => {
		releaseLock(lockDir, lockToken);
		if (!initializing) rmSync(startErrorFile, { force: true }); // a loop that ran: an earlier failed start's error is stale
	});
	// What sessions run, the omp harness (src/integrations/omp-harness.ts): the prompts they start with are installed now,
	// and every model they would run on is probed through it below.
	const harness = makeOmpHarness({ config, env, platform, tool, dir: join(statusDir, "runs"), subagentTier, run, symlink });
	try { for (const line of harness.install(root)) say(`${clock()}  ${line}`); } catch (e) { fail(`${messageOf(e)}. Run roundhouse init, then start again. Nothing was claimed.`); }
	// Draining to the end or detaching is a stop someone asked for (or a budget or limit): a supervisor
	// (roundhouse supervise) tells it from a crash by this, written as the loop exits.
	const stoppedFile = join(statusDir, "stopped.json");
	const stopped = (how: string) => { try { atomicWrite(stoppedFile, JSON.stringify({ at: time.now(), how })); } catch {} };
	const pausedNow = () => { try { const p = readJson(pauseFile); return isObject(p) && p.run === runStart; } catch { return false; } };
	if (!pausedNow()) rmSync(pauseFile, { force: true }); // an earlier run's pause ended with it; only the lock's holder clears it
	if (slotsAsked() === null) rmSync(slotsFile, { force: true }); // and so did its slot count
	// a boost an earlier loop took or answered is nobody's now; one it never took is answered (refused: another run's) below
	try { for (const n of readdirSync(join(statusDir, "boosts"))) if (!n.endsWith(".json")) rmSync(join(statusDir, "boosts", n), { force: true }); } catch {}
	// Startup awaits probes of up to 60 s with the lock already held: a Stop, hangup or Ctrl-C there has nothing to drain
	// (nothing is claimed), so it is a clean exit a supervisor reads as asked-for, not a crash. Replaced below once startup's awaits are done.
	for (const signal of ["SIGTERM", "SIGHUP", "SIGINT"]) handle.handlers[signal] = () => { stopped("drained"); exit(0); };
	// On Windows --stop, --stop --now and reply leave their signal as a file (signalLoop): read each second from here on, each
	// handled as the signal would be.
	if (platform === "win32") repeat(() => { for (const signal of takeSignals(statusDir, runStart)) handle.signal(signal); }, ms(1000));
	// Worktrees are made by omp worktree add (src/loop/worktrees.ts): an omp without it makes none, so nothing is claimed.
	if (config.clone) { const why = await ompWorktreeProblem(run); if (why) fail(`${why} Nothing was claimed.`); }
	// The startup check below starts omps (the judge's gateway, or without it a probe per model), each a few seconds of CPU alone. Loops
	// started together (Start all, Restart all, Tern starting the kept ones) ran them all at once and timed out long
	// before an answer (seven loops: 35 omps, the gateway up after about 95 s, past the judge's 30 s). So one loop on this
	// machine checks at a time: flock(2) on a file in the state home (on Windows a powershell-held byte-range lock: fileLock), which the kernel frees if its holder dies, asked
	// again every 200 ms (lockf -t or flock -w would block where no signal or fake clock reaches it). The checks' deadlines start
	// once it is this loop's.
	const startupLock = join(stateDir(env), "startup.lock");
	mkdirSync(dirname(startupLock), { recursive: true });
	let startup = await flock(startupLock);
	while (startup.code === 75) {
		await new Promise<void>((r) => after(r, ms(200)));
		startup = await flock(startupLock);
	}
	if (!("release" in startup)) return fail(`Couldn't take the startup lock ${startupLock}: ${("error" in startup && startup.error) || `${lockTool(Bun.which, platform)} exited ${startup.code}.`} Nothing was claimed.`);
	let releaseStartup: (() => void) | null = startup.release;
	const startupDone = () => { const r = releaseStartup; releaseStartup = null; r?.(); }; // once: its fd number may be reused after
	handle.cleanups.push(startupDone);
	{
		// The file a role's selector or preset came from, for the line that refuses it.
		const fileOf = (source: string) => source === "user" ? userConfigFile(env) : source === "project" ? join(root, CONFIG) : "the defaults";
		// A configured preset omp doesn't have (or an omp too old to start sessions on one) refuses the start before any
		// claim or probe: every session of that role would fail. omp's config is read once here, at the main checkout.
		const omp = Object.values(presets).some(Boolean) ? await readOmpModels(run, root) : null;
		{ const why = presetRefusal(omp, presets, () => fileOf(sources.model)); if (why) fail(`${why}\nNothing was claimed. Fix model.generatorPreset or model.evaluatorPreset in .roundhouse/config.json or the user config, or omp's modelPresets, then start again.`); }
		// A role on a preset is probed on the model that preset maps its selector to (a concrete selector stays itself), as its
		// sessions will run: an omp -p or gateway probe takes no preset.
		const onPreset = (role: Role, sel: string | null | undefined) => presets[role] ? resolveModel(sel, presetRoles(omp, presets[role])).resolved ?? sel : sel;
		const tierSelectors: Record<string, string> = config.route?.tiers ?? {};
		const tiers: Record<string, string | undefined> = routed.length || pinned.length ? Object.fromEntries(Object.entries(tierSelectors).map(([t, sel]) => [`tier ${t}`, sel]))
			: subagentTier ? { [`tier ${subagentTier}`]: tierSelectors[subagentTier] } : {};
		const warn = (line: string) => say(yellow(line));
		// With model.judgeType systemone, one `omp auth-gateway stdio` child serves every judgment (routing's and intake's),
		// askModel's questions and the startup probes for the loop's life (it ends with the loop). Before anything is
		// claimed, its omp has to serve judge models and the judge has to answer one tiny judgment. With omp each probe
		// is an omp -p and the judge model (model.judge, @smol by default) answers askModel through omp -p.
		const s1 = judgeTypeOf(config.model) === "systemone" ? { judge: models.judge, gateway: makeGateway({ spawn, env, cwd: tmpdir(), after }) } : null;
		if (s1) handle.cleanups.push(() => s1.gateway.close());
		gateway = s1?.gateway ?? null;
		// Reading the gateway's model list (no model call) comes first: a selector it doesn't list is refused before any chat probe is sent for it.
		const listed: Promise<{ m?: GatewayModel[]; e?: unknown }> | null = !s1 ? null : gatewayModels(s1.gateway).then((m) => ({ m }), (e: unknown) => ({ e }));
		const judged = !s1 ? null : (async () => {
			try {
				const l = await listed;
				if (l?.e) throw l.e;
				await checkJudges(s1.gateway, undefined, l?.m);
				await judgeTier(s1.gateway, s1.judge, { role: "generator", title: "Rename a variable", body: "Rename x to count in one file." }, undefined);
				if (routed.length && config.route) router = makeRouter(config.route, s1.judge, s1.gateway, warn, undefined);
				return null;
			} catch (e) { return messageOf(e); }
		})();
		const probe = s1 ? async (model: string) => {
			const l = await listed;
			if (l?.m && selectorListed(l.m, model) === false) throw Object.assign(new Error("is not in the gateway's model list: check its spelling (omp models find <pattern> lists what omp serves)"), { notListed: true });
			await gatewayProbe(s1.gateway, model, { timeoutMs: 60_000 });
		} : (model: string) => harness.probe(model);
		// A role the route launches (judged or pinned) never runs its own model: only the others are probed.
		// a Run's own models (run --issue): probed as the roles' are, under "run <role>"
		const roles: Role[] = ["generator", "evaluator"];
		const runProbes = runModels ? roles.filter((role) => runModels[role]).map((role) => [`run ${role}`, onPreset(role, runModels[role])] as const) : [];
		const toProbe: Record<string, string | null | undefined> = Object.fromEntries([...roles.map((role) => [role, routed.includes(role) || pinned.includes(role) ? null : onPreset(role, models[role])] as const), ["judge", s1 ? null : models.judge] as const, ...Object.entries(tiers), ...runProbes]);
		const [failed, judgeWhy] = await Promise.all([probeModels(toProbe, { exec: probe }), judged]);
		const from = (role: string) => role.startsWith("tier ") ? fileOf(sources.route) : role.startsWith("run ") || ((role === "generator" ? loopArgs.generatorModel : role === "evaluator" ? loopArgs.evaluatorModel : undefined) ?? loopArgs.model) ? "the command line" : fileOf(sources.model);
		// omp itself missing (clone: false skips the worktree check above) is one cause, whatever each probe said; every probe failing, or one saying
		// there are no credentials, points at omp login.
		const whys = [...failed.map((f) => f.why), judgeWhy];
		if (whys.some(ompMissing)) fail(`${OMP_MISSING} Nothing was claimed.`);
		const probed = new Set(Object.values(toProbe).filter(Boolean));
		const signedOut = (failed.length && failed.length === probed.size) || whys.some(ompSignedOut);
		if (failed.length || judgeWhy) fail([...(judgeWhy ? [`SystemOne judge ${models.judge} failed its startup judgment: ${judgeWhy}`] : []),
			...failed.map((f) => f.notListed ? `Model ${f.selector} (${f.roles.map((r) => `${r}, from ${from(r)}`).join("; ")}) ${f.why}`
				: `Model ${f.selector} (${f.roles.join(", ")}) failed its startup probe: ${f.why}`)].join("\n")
			+ `\nNothing was claimed. Fix the model flags, or model or route in .roundhouse/config.json or the user config, then start again.${signedOut ? ` ${OMP_LOGIN}` : ""}`,
			// A model not listed, or no login, is no passing trouble: only a start whose every probe failed on one is retried.
			{ retryable: !failed.some((f) => f.notListed) && !whys.some(ompSignedOut) && whys.filter(Boolean).every(probeTransient) });
		judge = makeJudge(models.judge, warn, (prompt, timeoutMs, model, schema) => ompPrint(prompt, timeoutMs, model, run, schema), s1 ?? undefined);
	}
	startupDone();
	const whoami: unknown = JSON.parse(await must(["kata", "whoami", "--json"], as()));
	const human = isObject(whoami) && typeof whoami.actor === "string" ? whoami.actor : ""; // whose comments are the human's
	// run --issue with no loop running: its Run is saved now, with the lock held and startup checked, before recovery. Its
	// line on stdout too is the start's receipt (this process never exits to say so): printed only once the Run is active.
	if (args.issue) { const scope = (await startRun(null)).scope; say(runLine(scope)); stdout(`${runLine(scope)}. This process is the repo's loop now, its scheduling off: it runs in none of its slots.`); }
	else if (args.runs) for (const s of readScopes(statusDir).scopes) say(runLine(s));

	const records = makeRecords(join(statusDir, "runs"));
	// Corrupt durable state is reported and left as it is, never reset to zero.
	const strict = <T,>(file: string, make: (f: string) => T): T => { try { return make(file); } catch (e) { return fail(`${file} is unreadable (${messageOf(e)}). Left untouched: fix or delete it, then start again.`); } };
	const counters = strict(join(statusDir, "counters.json"), (f) => makeCounters(f, config.limits));
	const checks = strict(join(statusDir, "checks.json"), (f) => makeChecks(f, time.now));
	const landings = strict(join(statusDir, "landings.json"), (f) => makeLandings(f, time.now)); // checkLandings
	const logFile = join(statusDir, "log.jsonl");
	applyClears(statusDir, counters); // replies made while no loop ran
	// Issues from before work.status: each open one with none gets the status its lane labels map to, and the labels come
	// off (statusMigration in src/issues/status.ts), before recovery releases claims by status. A second start finds nothing to write.
	// A loop running only Runs writes no other issue: the Run's own issue already has its status (it had to be ready).
	if (continuous) {
		try { const open = await kata("list", "--status", "open", "--limit", "0"); await migrateStatuses(kataDo, issuesOf(open)); }
		catch (e) { fail(`Couldn't give the open issues their work.status: ${messageOf(e)}. Nothing was claimed.`); }
	}
	if (counters.state.infra >= config.limits.infra) { say(yellow(`The last loop stopped after ${counters.state.infra} infrastructure failures; starting again counts as acknowledging them.`)); counters.resetInfra(); }

	const running = new Map<string, RunRecord>(); // runId -> record: launching, running or finalizing: holds a slot
	const pending = new Map<string, RunRecord>(); // runId -> record: recovery or blocked: no slot, claim and worktree kept
	const finished: LogRecord[] = [];
	let draining = false, paused = false, idle = false, interrupts = 0, ticking = false, tickAgain = false, watching = false, holderNow = "", screenLocked = false;
	let admitting = 0; // no exit until startup is done and no claim is in flight
	// Drain handlers replace the startup ones; recovery below doesn't await before they matter, so a signal never meets the default action.
	for (const signal of ["SIGTERM", "SIGHUP"]) handle.handlers[signal] = () => drain(signal);
	handle.handlers.SIGINT = interrupt;
	handle.unhandled = (e) => say(red(`${clock()}  ${messageOf(e)}`)); // the script's process routes its unhandled rejections here
	async function admit() { // every fill, counted until its claim is launched or released
		round("admit");
		try {
			if (initializing) return; // recovery is still registering the earlier loop's records: don't start anything beside it
			ownLock(); // a lost lock drains (fill admits nothing) before anything is claimed under it
			// intake's writes count as in flight too: a drain or --stop --now lands after the issue being written has its
			// intake.done, never between its comment and that mark.
			admitting++;
			try {
				// seen: the open issues intake read this round, null when it didn't. With what runs after the fill (a claim
				// that list predates), refreshQueue skips its kata calls while it's what the last read saw.
				// Intake is continuous scheduling's: a loop running only Runs files and admits nothing else.
				const seen = continuous && !draining && !detachAsked && !checkPause() ? await intake().catch((e) => { say(red(`${clock()}  intake: ${e.message}`)); return null; }) : null;
				checkSlots();
				clashes.clear(); // this fill says again what still waits
				releaseHolds();
				await checkLock();
				await answerBoosts(); // before any fill: the plan a boost was confirmed for is checked on what this admission sees
				await admitRuns();
				if (continuous) await fill();
				if (!draining) await refreshQueue(seen && `${seen} ${ids().join(" ")}`);
				boost = await boostNow();
			} finally { admitting--; saveBoard(); detachIfAsked(); finishIfDone(); } // the board follows what this admission settled, not its last say()
		} finally { round("admit done"); }
	}

	// ── the loop's parts ────────────────────────────────────────────────────────────────────────
	// Worktrees (src/loop/worktrees.ts), main stays green (src/loop/main-check.ts), pull requests (src/publish/pulls.ts), intake
	// (src/loop/intake.ts), after a landing (src/loop/landings.ts) and waiting on you (src/loop/waiting.ts) are modules of their own:
	// each gets the state and effects it uses (the loop's changing state as getters) and keeps its own.
	const isDraining = () => draining, isInitializing = () => initializing;
	const mainCheck = join(wtDir, ".main-check");
	const { worktree, add, linkShared, pristine, drift } = makeWorktrees({ config, root, common, statusDir, wtDir, tool, run, must, syncMain: () => syncMain(), warn: (text) => say(yellow(`${clock()}  ${text}`)), platform, env, symlink });
	const { checkMain: mainPass, syncMain, fetchMain, fastForward, checking: mainChecking, checkingSha: mainCheckingSha, stop: stopMainCheck } = makeMainCheck({
		config, env, platform, root, tool, statusDir, mainCheck, records, checks, run, must, as, kataDo, showIssue, say, alert, clock, clip, dim, green, yellow, red,
		after, ms, round, tick, finishIfDone, draining: isDraining, pristine, drift,
	});
	// main's check and its repair issue, and the open issues tied to a landing, are continuous scheduling's: a loop running
	// only Runs leaves them to the next loop that schedules (it checks main's tip, and the landings stay recorded).
	const checkMain = () => (continuous ? mainPass() : Promise.resolve());
	// What a landed issue's handoffs cite of .evidence/ becomes its attachments before its worktree goes (src/loop/evidence.ts).
	const { keep: keepEvidence } = makeEvidence({ logFile, show: showIssue, kata: (args, opts) => must(["kata", ...args], { ...as("roundhouse"), ...opts }), say, clock, yellow });
	const { checkLandings: landingPass, landing: landingNow } = makeLandingCheck({ landings, running, models, time, run, kata, kataDo, escalate, showIssue, say, clock, clip, red, round, finishIfDone, initializing: isInitializing, draining: isDraining, gone });
	const checkLandings = () => (continuous ? landingPass() : Promise.resolve());
	const runIssues = () => { const r = readScopes(statusDir); return [...r.scopes, ...r.starting, ...r.members].map((s) => s.issue); }; // what the Runs hold, starting ones too: the loop's own fill never picks it
	const { followPulls, submittedHead, adoptMerging, merging, following: followingPulls } = makePulls({
		env, statusDir, wtDir, running, pending, counters, landings, run, must, kata, kataDo, showIssue, keepEvidence, say, notify, clock, clip, bold, blue, red, yellow, magenta, green,
		round, saveBoard, finishIfDone, checkLandings, fetchMain, fastForward, draining: isDraining, gone,
		only: () => (continuous ? null : new Set(runIssues())), // scheduling off: only the Runs' pull requests (an epic Run's issues' too)
	});
	// Epics: each epic root's branch is published once, after its issues (src/loop/epics.ts); made as a session's worktree.
	const makeTree = async (wt: string, branch: string) => { await add(wt, branch); await linkShared(wt, true); await must(["git", "switch", "-q", branch], { cwd: wt }); };
	const { checkEpics, publishing: publishingEpic, busy: epicBusy } = makeEpics({ statusDir, root, wtDir, tool, env, run, must, kataDo, escalate, showIssue, makeTree, submittedHead, followPulls, landings, checkLandings,
		say, clock, green, yellow, red, bold, dim, finishIfDone, draining: isDraining, gone, held: heldRoots });
	// --stop --now stops intake before its next issue as a drain does: the one being written still gets its intake.done.
	const { intake } = makeIntake({ config, human, gateway, judge: models.judge, statusDir, checks, time, kata, kataDo, must, showIssue, say, clock, bold, red, yellow, draining: () => draining || Boolean(detachAsked), gone });
	// A new source mirror (a tracker ticket now yours) is announced once, by whichever sees it first: the loop's own sync
	// pass that made it, or waiting on you finding one a hand-run roundhouse sync made.
	const mirrorsAnnounced = new Set();
	const mirrorWhy = (key: string) => `${key} was assigned to you: plan it`;
	function announceMirror(id: string, key: string) {
		if (mirrorsAnnounced.has(id)) return;
		mirrorsAnnounced.add(id);
		say(`${clock()}  ${yellow("⚑")} ${bold(id)}  ${mirrorWhy(key)}`);
		notify(mirrorWhy(key));
	}
	const { checkWaiting, listWaiting, waiting: waitingOn } = makeWaiting({ human, judge, kata, must, as, showIssue, say, notify, announceMirror, clock, bold, dim, red, yellow, blue, round });
	// With source configured: a reconcile of its tickets at startup and every source.every seconds (src/issues/sources.ts).
	const sourcePass = continuous && config.source && makeSourcePass({ source: config.source, root, env, statusDir, run, kata: (a: string[]) => kataDo(a, "roundhouse"), flock, now: time.now, cleanups: handle.cleanups,
		announceMirror, say, clock, yellow, red, draining: isDraining, gone, round }).pass;
	// With tasks configured: each runs when due, the ones missed while no loop ran once at startup (src/loop/tasks.ts). A
	// worktree task's landing is a landing for the main check. Scheduled tasks are continuous scheduling's too.
	const tasks = continuous && config.tasks && Object.keys(config.tasks).length ? makeTasks({ tasks: config.tasks, statusDir, wtDir, env, sh, run, must, kata: (a: string[]) => kataDo(a, "roundhouse"), pristine, add, linkShared, tool, flock, time, cleanups: handle.cleanups,
		say, alert, clock, dim, green, landed: () => void checkMain(), draining: isDraining, gone, finishIfDone }) : null;

	// ── host, runs and admission ────────────────────────────────────────────────────────────────
	// The session named by --session.
	const ternSession = args.session ?? ""; // set: only a --boost or Run control gets here without one, and they have exited
	const runsCmd = args.host === "headless" ? "roundhouse run --host headless --runs" : `roundhouse run --session ${ternSession} --runs`;
	const occupied = () => [...running.values()].filter((r) => !r.scope).length; // the loop's slots: a Run's sessions hold none
	const ids = () => [...running.values(), ...pending.values()].map((r) => r.id);
	// Where sessions run, the Tern host (src/integrations/tern-host.ts: tabs in that session, its view started just before
	// recovery), and what they run, the omp harness (above); the runs: claim, launch, finalization
	// and recovery (src/loop/runs.ts), and what each fill may claim (src/loop/admission.ts) are parts of their own too.
	// The Tern window whose sessions the host targets: the key of the one the loop was started in, else the first's.
	const host = args.host === "headless"
		? makeHeadlessHost({ statusDir, platform, uid: process.getuid?.() ?? 0, tool, env, helper: () => ensureHelper(env, platform), spawnOwner, run, time, ms, alert })
		: makeTernHost({ session: ternSession, window: env.TERN_WINDOW_KEY ?? "", platform, tool, root, env, run, must, spawn, time, ms, after, gone, alert, cleanups: handle.cleanups,
			broke: (why) => say(dim(`${clock()}  ${why}: following tern events again after a fresh tern inspect`)) });
	const { reserve, unreserve, launch, block, finalizeRun, recover, finalizing, windowWait, checkWindow } = makeRuns({
		config, env, root, statusDir, wtDir, host, harness, release: { version: toolVersion(tool), hash: startHash }, records, counters, landings, logFile, runStart, running, pending, finished,
		time, ms, after, run, must, kataDo, as, escalate, showIssue, next, worktree, keepEvidence, submittedHead, checkMain, checkLandings, followPulls, admit, finishIfDone, tick,
		say, alert, clock, roleTag, red, yellow, green, blue, magenta, dim, bold, draining: isDraining, checkPause, drain, onReserve: () => { idle = false; }, launched: (id: string) => clashes.delete(id),
	});
	const { fill, fillScope, project, refreshQueue, releaseHolds, checkLock, lockNow, lockHeld, queue, clashes } = makeAdmission({
		config, env, platform, features, statusDir, logFile, counters, checks, landings, running, models, presets, routeFor, pinned, routed, router, judge,
		slots: () => slots, occupied, ids, runIssues, time, run, must, kataDo, escalate, showIssue, next, worktree, submittedHead, adoptMerging, followPulls, checkLandings, reserve, unreserve, launch,
		say, clock, red, yellow, green, blue, dim, bold, draining: isDraining, checkPause, windowWait, stopping: () => Boolean(detachAsked),
	});

	// ── Runs (src/loop/scopes.ts) ───────────────────────────────────────────────────────────────
	const runsWarned = new Set();
	// The active Runs. A Run whose starting process is gone (it died mid-start) is withdrawn with what it reserved; a member
	// file whose Run is gone (it ended or was dropped part-way) is removed: it holds nothing. A starting Run is never admitted.
	// A withdrawal or an end cut off part-way (settleScope) is finished here, quietly: it was decided and said already.
	function activeRuns() {
		let { scopes, starting, members, unreadable } = readScopes(statusDir);
		const settled = [...scopes, ...starting].filter((s) => settleScope(statusDir, s));
		if (settled.length) ({ scopes, starting, members } = readScopes(statusDir));
		for (const f of unreadable) if (!runsWarned.has(f)) { runsWarned.add(f); say(red(`${clock()}  Unreadable Run ${f}: left untouched; fix or delete it.`)); }
		// shortcut: a reused pid keeps a dead start's Run until that process exits; add the start time if that ever matters
		for (const s of starting) if (!pidAlive(s.starting?.pid) && dropScope(statusDir, s)) say(`${clock()}  ${dim("−")} ${bold(s.issue)}  ${dim(`Run ${s.id}'s start was cut off: withdrawn, nothing of it ran`)}`);
		for (const m of members) if (![...scopes, ...starting].some((s) => s.id === m.id)) releaseMember(statusDir, { id: m.id }, m.issue);
		sweepBatches(statusDir); // a batch whose lanes all ended (src/loop/scopes.ts commitBatch)
		return scopes;
	}
	// A session of Run id still running or being finalized (a blocked one waits for you, not for the Run).
	const runHolds = (id: string) => [...running.values(), ...pending.values()].some((r) => r.scope === id && r.state !== "blocked");
	// Each active Run: ended once its issue is closed (or gone from kata) and no session holds it, else admitted on its own
	// (fillScope), beside the loop's slots, unless it is paused. A stopping Run admits nothing and ends (stopped, or closed
	// when its issue closed meanwhile) once none of its sessions, and no check or publication of its epic, is left; one whose
	// issue was already submitted as a pull request is followed until that settles first (submittedFor); an epic root it
	// ends stopped is held for you first (holdStopped). With scheduling off the loop drains once no Run is left; a
	// paused one stays.
	async function admitRuns() {
		let left = 0;
		for (const scope of activeRuns()) {
			sayControl(scope);
			if (scope.stopping) {
				if (runHolds(scope.id) || epicBusy(scope.issue)) { left++; continue; }
				let shown: Shown | null = null;
				const root = scope.kind === "epic" && scope.plan.root;
				try { shown = await showIssue(scope.issue); } catch (e) { if (root && !isGone(e)) { left++; continue; } } // a root unread now is held once it reads
				const closed = shown && shown.issue.status === "closed" ? closureOf(shown)?.reason ?? null : null;
				let reqs: Request[];
				try { reqs = await requestsOf(scope, closed ? null : shown); } catch (e) { runOnce(`${scope.id} requests`, red(`${clock()}  Run ${scope.id} of ${scope.issue}: its stop couldn't read its issues' requests (${messageOf(e)}); tried again next round`)); left++; continue; }
				if (reqs.length) {
					const said = runSaid.get(`${scope.id} request`) ?? "";
					if (reqs.some((r) => !said.includes(r.pub.sha))) say(yellow(`${clock()}  ■ Run ${scope.id} of ${scope.issue} is stopping: ${requestWords(reqs)}`));
					runSaid.set(`${scope.id} request`, `${said} ${reqs.map((r) => r.pub.sha).join(" ")}`);
					left++;
					continue;
				}
				const unheld = shown && !closed ? await holdStopped(scope, shown) : null;
				if (unheld) { runOnce(`${scope.id} hold`, red(`${clock()}  Run ${scope.id} of ${scope.issue}: its stop couldn't hold ${scope.issue} unpublished (${messageOf(unheld)}); tried again next round`)); left++; continue; }
				endRun(scope, closed ? { status: "closed", reason: closed } : stoppedOutcome(scope));
				continue;
			}
			if (scope.kind === "epic") { if (await epicRound(scope)) left++; continue; }
			// A batch's temporary slot (roundhouse --boost --batch) retires once its issue waits on you, as it does once the
			// issue closes: your answer sends the issue back to the loop's own slots, and the lane never takes other work.
			const retire = scope.batch && !runHolds(scope.id);
			if (!ids().includes(scope.issue) || retire) {
				let shown: Shown;
				try { shown = await showIssue(scope.issue); } catch (e) {
					if (isGone(e)) { endRun(scope, { status: "gone", why: messageOf(e) }); continue; }
					say(red(`${clock()}  Run of ${scope.issue}: ${messageOf(e)}; tried again next round`));
					left++;
					continue;
				}
				if (shown.issue.status === "closed") { endRun(scope, { status: "closed", reason: closureOf(shown)?.reason }); continue; }
				if (retire && (waitsOnYou(shown.issue) || issueStatus(shown) === "blocked")) { const msg = shown.issue.metadata?.["work.attention_msg"]; endRun(scope, { status: "held", reason: typeof msg === "string" ? msg : "waits on you" }); continue; }
			}
			left++;
			if (!scope.paused) await fillScope(scope);
		}
		if (!continuous && !left) drain("No Run is left");
	}
	// What a Run's controls changed, said once per revision as the loop first applies it (a Run adopted paused says so too).
	const controlSaid = new Map<string, { revision: unknown; paused: unknown; workers: unknown }>(); // scope id -> { revision, paused, workers } as last said
	function sayControl(scope: ActiveScope) {
		const was = controlSaid.get(scope.id);
		if (was?.revision === scope.revision) return;
		controlSaid.set(scope.id, { revision: scope.revision, paused: scope.paused, workers: scope.workers });
		const name = `Run ${scope.id} of ${scope.issue}`, n = [...running.values()].filter((r) => r.scope === scope.id).length;
		const sessions = `${n} running session${n === 1 ? "" : "s"}`;
		if (scope.stopping) say(yellow(`${clock()}  ■ ${name} is stopping: ${sessions} finish, nothing more of it starts, then it ends and gives back what it reserved`));
		else if (was && was.workers !== scope.workers) say(`${clock()}  ${name}: workers ${was.workers} → ${scope.workers} (${sessions}${scope.workers != null && n > scope.workers ? `, none stopped: nothing new starts until it is under ${scope.workers}` : ""})`);
		else if (scope.paused && !was?.paused) say(yellow(`${clock()}  ⏸ ${name} is paused: no new session or hand-off of it; ${sessions} finish. roundhouse --run ${scope.id} --resume resumes it`));
		else if (!scope.paused && was?.paused) say(green(`${clock()}  ▶ ${name} resumed`));
	}
	const runSaid = new Map<string, string>(); // "<scope id> <issue>" -> what the feed last said of it, so a state that repeats each round is said once
	const runOnce = (key: string, text: string) => { if (runSaid.get(key) !== text) say(text); runSaid.set(key, text); };
	// An epic Run's round: its parent's issues read live. Each new one is reserved (one in another Run is left to it, never
	// taken); each moved away is given back and skipped, or, while a session of this Run holds it, kept until that session
	// ends and given no further role. Its sessions take the open ones kata lists as ready (fillScope). It ends once its
	// parent is closed (an epic root: by its one publication, src/loop/epics.ts), or, a parent that publishes nothing of
	// its own, once every issue under it is closed. Returns whether it is still active.
	async function epicRound(scope: ActiveScope) {
		const holds = (id?: string) => [...running.values(), ...pending.values()].some((r) => r.scope === scope.id && (id === undefined || r.id === id));
		const unread = (e: unknown) => { runOnce(`${scope.id} read`, red(`${clock()}  Run of the issues under ${scope.issue}: ${messageOf(e)}; tried again next round`)); return true; };
		let shown: Shown, tree: Awaited<ReturnType<typeof membership>> | undefined;
		try { shown = await showIssue(scope.issue); } catch (e) {
			if (isGone(e) && !holds()) { endRun(scope, { status: "gone", why: messageOf(e) }); return false; }
			return unread(e);
		}
		try { if (shown.issue.status !== "closed") tree = await membership(showIssue, scope.issue); } catch (e) { return unread(e); }
		runSaid.delete(`${scope.id} read`);
		if (!tree) {
			if (holds()) return true;
			endRun(scope, { status: "closed", reason: closureOf(shown)?.reason });
			return false;
		}
		const mine = new Set(scope.members ?? []);
		for (const id of tree.all.keys()) {
			if (mine.has(id)) continue;
			const h = reserveMember(statusDir, scope, id);
			if (h) { runOnce(`${scope.id} ${id}`, `${clock()}  ${dim("⏸")} ${bold(id)}  ${dim(`is under ${scope.issue} but in ${h.kind === "member" ? `Run ${h.id} of ${h.of}` : `Run ${h.id ?? "?"} of ${h.issue ?? id}`}: left to it`)}`); continue; }
			mine.add(id);
			say(`${clock()}  ${blue("+")} ${bold(id)}  joins the Run of ${scope.issue}`);
		}
		for (const id of scope.members ?? []) {
			if (tree.all.has(id)) continue;
			if (holds(id)) { runOnce(`${scope.id} ${id}`, `${clock()}  ${yellow("⚑")} ${bold(id)}  left ${scope.issue} mid-session: its session finishes, and nothing more of it runs in this Run`); continue; }
			releaseMember(statusDir, scope, id);
			mine.delete(id);
			runSaid.delete(`${scope.id} ${id}`);
			say(`${clock()}  ${dim("−")} ${bold(id)}  ${dim(`is no longer under ${scope.issue}: out of its Run`)}`);
		}
		if (!scope.plan.root && ![...tree.all.values()].some((c) => c.status !== "closed") && !holds()) {
			endRun(scope, { status: "done", reason: `${tree.all.size} issue${tree.all.size === 1 ? "" : "s"} closed` });
			return false;
		}
		if (!scope.paused) await fillScope({ ...scope, members: [...mine] }, tree.work.filter((id) => mine.has(id)));
		return true;
	}
	function endRun(scope: Scope, outcome: { status: string; reason?: string | null; why?: string }) {
		if (!endScope(statusDir, scope, outcome, time.now())) return;
		const why = `${outcome.status}${outcome.reason ? ` (${outcome.reason})` : ""}`;
		say(`${clock()}  ${green("■")} ${bold(scope.issue)}  ${scope.batch ? `its temporary slot retired: ${why}` : `Run ${scope.id} ended: ${why}`}`);
	}
	// The epic roots the Runs publish when scheduling is off (with it on, checkEpics publishes every root); a paused or
	// stopping Run's root publishes nothing (heldRoots).
	const runRoots = () => new Set(readScopes(statusDir).scopes.filter((s) => s.kind === "epic" && s.plan.root).map((s) => s.issue));
	// What no new epic publication starts for, scheduling on or off: a paused or stopping Run's issue and the issues it
	// reserved (a nested root among them publishes by its own plan, but not on the Run's behalf while it is held).
	function heldRoots() {
		return new Set(readScopes(statusDir).scopes.filter((s) => s.paused || s.stopping).flatMap((s) => [s.issue, ...(s.members ?? [])]));
	}

	// The capacity boost the board offers (status --json boost: the blocks' Add N slots), from the admission's projection
	// (project): { slots (the regular count it was made for), busy, starts, waits, plan } only while every regular slot is
	// busy and nothing but a slot holds launches back (boostHold: no pause, drain, Tern window wait or locked screen) and
	// more would start; null otherwise, so a boost with no gain is never offered. Scheduling off has no regular slots to
	// boost. plan: the key of everything the offer stands on (this run, the regular count, each start's role and id in
	// order, what waits and why, the work already holding slots or reserved): roundhouse --boost --plan confirms it, and
	// answerBoosts takes only that plan.
	interface BoostOffer { slots: number; busy: number; starts: Projection["starts"]; waits: ProjectedWait[]; plan: string }
	let boost: BoostOffer | null = null;
	const offered = new Map<string, { offer: BoostOffer; busy: string[] }>(); // plan -> the latest offers, so a refusal can say what changed since
	function boostHold(): string | null {
		if (!continuous) return "this loop runs only Runs: it has no regular slots";
		if (draining || detachAsked) return "the loop is stopping";
		if (checkPause()) return "the loop is paused";
		if (windowWait()) return "the loop is waiting for a Tern window";
		if (lockHeld()) return "the screen is locked";
		if (occupied() < slots) return `a regular slot is free (${occupied()} of ${slots} busy) and the loop fills it first`;
		return null;
	}
	async function boostNow(fresh = false): Promise<BoostOffer | null> {
		if (boostHold()) return null;
		const p = await project({ fresh }).catch(() => null); // each issue's own failure is a wait already: this is the queue unread
		if (!p?.starts.length) return null;
		const plan = createHash("sha256").update(JSON.stringify([runStart, slots, p.starts.map((s) => [s.role, s.id]), p.waits.map((w) => [w.id, w.why, w.with ?? null]), p.busy])).digest("hex").slice(0, 16);
		const offer: BoostOffer = { slots, busy: occupied(), starts: p.starts, waits: p.waits, plan };
		offered.delete(plan);
		offered.set(plan, { offer, busy: p.busy });
		if (offered.size > 16) for (const old of offered.keys()) { offered.delete(old); break; }
		return offer;
	}
	// What differs between the plan a person confirmed (was: offered's entry, null when it's no plan this loop offered
	// lately) and the one now, in words, for a refusal.
	function planChange(was: { offer: BoostOffer; busy: string[] } | null, now: { offer: BoostOffer; busy: string[] }, expect: string[]): string {
		const ids = now.offer.starts.map((s) => s.id);
		if (ids.join(",") !== expect.join(",")) return `now ${ids.join(", ")} can start (you confirmed ${expect.join(", ")})`;
		if (!was) return `${ids.join(", ")} still start, but that plan isn't the loop's now`;
		const out: string[] = [], a = was.offer, b = now.offer;
		if (a.slots !== b.slots) out.push(`the regular limit is ${b.slots} now (was ${a.slots})`);
		for (const s of b.starts) { const old = a.starts.find((x) => x.id === s.id); if (old && old.role !== s.role) out.push(`${s.id} would start as ${s.role} now (was ${old.role})`); }
		const waits = (o: BoostOffer) => JSON.stringify(o.waits.map((w) => [w.id, w.why, w.with ?? null]));
		if (waits(a) !== waits(b)) out.push(b.waits.length ? `what still waits is now ${b.waits.map((w) => `${w.id} (${w.why}${w.with ? ` with ${w.with}` : ""})`).join(", ")}` : "nothing waits now");
		if (was.busy.join(",") !== now.busy.join(",")) out.push(`the work holding slots changed (now ${now.busy.join(", ") || "none"})`);
		return `${ids.join(", ")} still start, but ${out.join("; ") || "what the plan stands on changed"}`;
	}
	// The owner's side of roundhouse --boost: each request filed in statusDir/boosts is taken (renamed, so the CLI can no
	// longer withdraw it), decided on a fresh read of the queue and a fresh projection, and answered in <id>.answer.
	// Nothing is saved, claimed or resized unless the plan now is exactly the one confirmed.
	const boostsDir = join(statusDir, "boosts");
	async function answerBoosts() {
		let names: string[];
		try { names = readdirSync(boostsDir).filter((n) => n.endsWith(".json")).sort(); } catch { return; }
		for (const n of names) {
			const file = join(boostsDir, n), taken = `${file}.taken`;
			try { renameSync(file, taken); } catch { continue; } // withdrawn meanwhile
			let answer: { ok: boolean; text: string };
			try { answer = await applyBoost(readJson(taken, null)); } catch (e) { answer = { ok: false, text: `No slots added: ${messageOf(e)}. Nothing changed.` }; }
			try { atomicWrite(join(boostsDir, `${n.slice(0, -5)}.answer`), JSON.stringify(answer)); } catch (e) { say(red(`${clock()}  answering a boost: ${messageOf(e)}`)); }
			rmSync(taken, { force: true });
			say(answer.ok ? green(`${clock()}  ${answer.text}`) : `${clock()}  ${dim(answer.text)}`);
		}
	}
	async function applyBoost(req: unknown): Promise<{ ok: boolean; text: string }> {
		const no = (why: string) => ({ ok: false, text: `No slots added: ${why}` });
		if (!isObject(req) || (req.mode !== "batch" && req.mode !== "keep") || !Array.isArray(req.expect) || typeof req.plan !== "string") return no("that request can't be read. Nothing changed.");
		const expect = req.expect.map(String);
		if (req.run !== runStart) return no(`it was for loop run ${String(req.run)}, and loop run ${runStart} runs now: read it again.`);
		const was = offered.get(req.plan) ?? null;
		await refreshQueue(null); // the owner's own read now, not the one the offer was made from
		const hold = boostHold();
		if (hold) return no(`${hold}, so more slots would start nothing now. Nothing changed.`);
		const offer = await boostNow(true);
		const now = offer && offered.get(offer.plan);
		if (!offer || !now) return no("more slots would start nothing now. Nothing changed.");
		if (offer.plan !== req.plan || offer.starts.map((s) => s.id).join(",") !== expect.join(",")) return no(`the plan changed since you saw it: ${planChange(was, now, expect)}. Check it and confirm again.`);
		const ids = offer.starts.map((s) => s.id), n = ids.length;
		if (req.mode === "keep") {
			const to = offer.slots + n;
			atomicWrite(slotsFile, JSON.stringify({ run: runStart, slots: to })); // as --slots N: this run's count from now on
			checkSlots();
			return { ok: true, text: `Loop ${pid} runs ${to} slots now (was ${offer.slots}): ${ids.join(", ")} can start now, and later work can use them too.` };
		}
		// This batch, all or nothing: every issue is saved private first (starting, this batch's: no admission picks any of
		// it), kata is read once more (a Run another process started meanwhile keeps its issue), each plan is frozen only
		// then, and one link(2) makes the whole batch active (src/loop/scopes.ts commitBatch). Any refusal before that
		// withdraws every lane saved, with the plans this apply kept; one cut off by the loop's own exit is withdrawn by the
		// next loop (its process is gone), one cut off after the link runs whole.
		const stage = batchId(), saved: Scope[] = [];
		let why: string | null = null;
		try {
			for (const id of ids) {
				const planned = await runPlan(id).catch((e: unknown): PlanResult => ({ problem: messageOf(e) }));
				const scope = "problem" in planned ? null : createScope(statusDir, { kind: "issue", issue: id, models: { generator: null, evaluator: null }, plan: planned.plan, batch: true, stage }, time.now(), pid);
				if (!scope) { why = `${id} ${"problem" in planned ? `can't be planned: ${planned.problem}` : `is taken: ${heldBy(statusDir, id)}`}`; break; }
				saved.push(scope);
			}
			if (!why) {
				const own = new Set(saved.map((s) => s.id));
				const again = await Promise.all([kata("list", "--status", "open", "--limit", "0"), kata("ready", "--limit", "0")]).then(([open, ready]) => {
					const records = loadRecords(join(statusDir, "runs")).records.filter((r) => !own.has(r.scope ?? ""));
					return saved.map((s) => issueRefusal(s.issue, { open, ready, records })).filter(Boolean).join("; ") || null;
				}, (e: unknown) => `kata couldn't be read again: ${messageOf(e)}`);
				why = again;
			}
			for (let i = 0; !why && i < saved.length; i++) {
				const s = readPlan(statusDir, saved[i].issue) ? saved[i] : (saved[i] = restageScope(statusDir, { ...saved[i], starting: { pid, ...saved[i].starting, kept: true } }));
				const frozen = await freezePlan(statusDir, s.issue, config, showIssue, time.now(), (a: string[]) => run(["git", ...a])).catch((e: unknown) => ({ problem: messageOf(e) }));
				if ("problem" in frozen) why = `${s.issue} can't be planned: ${frozen.problem}`;
				else saved[i] = restageScope(statusDir, { ...s, plan: frozen.plan });
			}
			if (!why && !commitBatch(statusDir, stage, time.now())) why = "its batch couldn't be saved";
		} catch (e) { why = `its batch couldn't be saved: ${messageOf(e)}`; }
		if (why) {
			for (const s of saved) dropScope(statusDir, s);
			return no(`${why}. Nothing of this batch started; check the plan again and confirm.`);
		}
		return { ok: true, text: `Added ${n} temporary slot${n === 1 ? "" : "s"} for this batch (${ids.join(", ")}) beside loop ${pid}'s ${offer.slots}: each follows its issue to the end and retires once it closes or waits on you; the regular limit stays ${offer.slots}.` };
	}

	// What's happening now, as data, in loop.lock/board.json for `roundhouse status --json` (and so the
	// block): rewritten when it changes, and gone with the lock when the loop exits.
	let savedBoard = "";
	function saveBoard() {
		const queueNow = queue(), free = Math.max(0, slots - occupied()); // over the count after `--slots N` lowered it: none free
		const text = JSON.stringify({
			continuous,
			// the active Runs, each with its sessions now (role, state)
			runs: readScopes(statusDir).scopes.map((s) => ({ ...s, sessions: [...running.values()].filter((r) => r.scope === s.id).map((r) => ({ id: r.id, role: r.role, state: r.state })) })),
			draining,
			paused,
			idle: free && !draining ? { slots: free, reason: paused ? "paused" : windowWait() ? "waiting for a Tern window" : lockHeld() ? "screen locked" : idle && !clashes.size ? "nothing is ready" : null } : null, // a hold is why slots are empty: the block says which, so never "nothing is ready"
			waitingForWindow: windowWait(),
			held: lockHeld() ? "screen locked" : null,
			boost, // what more workers would start now, while only slots hold them back (boostNow), else null
			waits: [...clashes].map(([id, c]) => ({ id, title: c.title, with: c.with, withTitle: c.withTitle, why: c.why })),
			// held: what clash detection holds the issue back for in the latest fill, else null
			queue: queueNow && { ready: queueNow.ready.map((i) => { const c = clashes.get(i.id); return { ...i, held: c ? { with: c.with, why: c.why } : null }; }), notReady: queueNow.notReady },
			alerts: Object.fromEntries([...running.values()].filter((t) => t.alerted).map((t) => [t.runId, t.alerted])),
			checking: mainCheckingSha(),
			waitingOnYou: waitingOn().map((i) => ({ id: i.short_id, title: i.title, why: i.metadata?.["work.attention_msg"] ?? (i.labels?.includes("source") && typeof i.metadata?.["source.key"] === "string" ? mirrorWhy(i.metadata["source.key"]) : null) })),
			merging: merging(), // issues whose submitted pull request the loop follows (followPulls)
			lock: config.lock ? { holder: holderNow || null } : null,
			infra: counters.state.infra,
			done: finished.length,
		});
		if (text === savedBoard || !ownLock()) return;
		try { atomicWrite(join(lockDir, "board.json"), text); savedBoard = text; } catch {} // a snapshot for readers only: the next change writes it again
	}
	// Whether loop.lock is still this loop's: owner.json carries its token. Removed by hand, rewritten or taken over by
	// another loop, it isn't: the loop drains once, with an alert, and writes nothing more into the lock dir (whose
	// board.json and owner.json are then another loop's, or nobody's). An owner.json that can't be read right now (not
	// missing, not garbled) decides nothing: no write this time, and the next read decides.
	let lockLost = false;
	function ownLock() {
		if (lockLost) return false;
		let raw: unknown;
		try { raw = readJson(join(lockDir, "owner.json"), null); } catch (e) { if (!(e instanceof SyntaxError)) return false; }
		const owner = ownerOf(raw);
		if (owner?.token === lockToken) return true;
		lockLost = true;
		const why = raw === null ? "loop.lock's owner.json is gone" : owner?.pid ? `loop.lock now names pid ${owner.pid}, not this loop` : "loop.lock's owner.json no longer names this loop";
		alert(`The loop lost its lock (${why}): it starts nothing more and exits once its running sessions are finalized.`);
		drain(`Lost the lock: ${why}`);
		return false;
	}
	repeat(() => started && saveBoard(), ms(1000)); // state no say() announced (an alert set after it was said)

	function finishIfDone() {
		if (draining && !initializing && !admitting && !running.size && !mainChecking() && !finalizing() && !landingNow() && !followingPulls() && !publishingEpic() && !tasks?.running()) finish();
	}
	function finish() {
		const counts: Record<string, number> = {};
		for (const r of finished) counts[outcomeOf(r)] = (counts[outcomeOf(r)] ?? 0) + 1;
		say("", bold(`This run: ${finished.length} sessions`) + (finished.length ? dim(` · ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(" · ")}`) : ""),
			...finished.map((r) => `  ${new Date(r.end ?? 0).toTimeString().slice(0, 5)}  ${roleTag(r.role ?? "")} ${bold(r.id ?? "")}  ${dim(r.exit === -1 ? "tab closed" : r.exit ? `exited ${r.exit}` : [r.status, r.work, ...(r.labels ?? [])].filter(Boolean).join(", "))}`));
		listWaiting();
		for (const r of pending.values()) say(yellow(`Left for you: ${r.id} (${r.role}) ${r.state}: ${r.reason ?? r.lockPending}. Record ${join(records.dir, r.runId + ".json")}`));
		notify("The loop stopped.");
		stopped("drained");
		exit(pending.size ? 1 : 0);
	}

	// ── loop ────────────────────────────────────────────────────────────────────────────────────
	async function tick() {
		if (ticking) return void (tickAgain = true); // a reply (SIGUSR2) asked for it mid-tick: once more after this one
		ticking = true;
		try {
			await syncMain(); // publish "merge-request": local main follows the remote's before anything reads it
			void checkWaiting();
			const main = checkMain();
			void checkLandings();
			void followPulls();
			void checkEpics(continuous ? null : runRoots()); // scheduling off: only the epics an epic Run of their root delegated
			for (const rec of [...running.values()].filter((r) => r.state === "finalizing")) void finalizeRun(rec);
			if (!draining) for (const rec of [...pending.values()].filter((r) => r.state === "recovery")) void finalizeRun(rec);
			if (config.publish === "merge-request") await main; // CI is a quick read, not a build: admission below sees a red main
			await admit();
			if (continuous && !running.size && !idle && !draining && !paused && !windowWait() && !lockHeld()) {
				idle = true;
				say(`${clock()}  ${dim("Nothing is ready.")}${waitingOn().length ? ` ${yellow(`${waitingOn().length} waiting on you`)}` : ""}`);
				notify("Nothing is ready: waiting on you.");
			}
			finishIfDone();
		} catch (e) {
			say(red(`${clock()}  ${messageOf(e)}`), dim("       Trying again in a minute."));
		} finally {
			ticking = false;
			if (tickAgain) { tickAgain = false; after(tick, 0); }
		}
	}

	// ── watching sessions ───────────────────────────────────────────────────────────────────────
	// Once a minute: a locked screen, and what each session's omp reports (omp/extensions/roundhouse.ts, sessionAlert): a tool
	// waiting for your approval, no activity for 15 minutes (45 while a tool runs), or 15 minutes of retrying a failing
	// provider. A session without a report (an older loop started it) gets none: no guess. A model omp fell back to is
	// kept on the run (fallback, logged with it), and launches held for a provider that works again resume. And
	// budget.issue: a running session whose spend, with what its issue's logged sessions spent, reaches it is told once
	// (rec.budgetTold, saved) to hand off; never stopped. A session held at its provider's usage limit alerts nothing: it's told
	// to carry on once the limit has reset (resumeAfterLimit).
	async function watch() {
		if (watching) return;
		watching = true;
		try {
			if (releaseHolds()) void tick();
			if (config.lock) holderNow = (await run([config.lock, "holder"])).out;
			const active = [...running.values()].filter((t) => t.state === "running");
			// Idle, nothing uses the screen: forget the last lock reading so the first watch after
			// sessions start alerts for a lock that began (or came back) while idle.
			if (!active.length) { screenLocked = false; return; }
			const locked = features.screenLock.state === "on" && await lockNow() === "locked";
			if (locked && !screenLocked) alert("The screen is locked: sessions that use the screen can't see it. Unlock it.");
			screenLocked = locked;
			for (const t of active) {
				const reported = readReported(t.stateFile), a = sessionAlert(reported, time.now());
				if (reported?.fallback?.to && reported.fallback.to !== t.fallback) { t.fallback = reported.fallback.to; records.save(t); }
				// a check waiting its turn for a verification slot (or a precheck for its own) is waiting, not stuck: the block shows who holds them
				const inLine = () => [verifyDir(common, config.checks, env), precheckDir(common)].some((dir) => verifyState(dir).waiting.some((w) => w.session === t.session));
				const kind = a?.kind === "stuck" && inLine() ? null : a?.kind ?? null;
				if (kind && kind !== t.alerted) alert(`${t.id} (${t.title}) ${a?.why}.`, kind);
				t.alerted = kind;
				overBudget(t);
				resumeAfterLimit(t, reported);
			}
		} finally { watching = false; }
	}
	// A session omp holds at its provider's usage limit (omp/extensions/roundhouse.ts) is told once, when the reset has passed, to carry on:
	// its inbox starts the turn. rec.limitTold is the report's `since` it was told for, so a session that hits the limit again
	// (a new report) is told again at its new reset, and one told but not yet started isn't told twice.
	function resumeAfterLimit(rec: RunRecord, reported: ReturnType<typeof readReported>) {
		const at = usageLimitOf(reported);
		if (at === null || !reported || time.now() < at || rec.limitTold === reported.since) return;
		const told = tell(rec.inboxFile, "roundhouse: your provider's usage limit has reset. Carry on with your work where you stopped.", time.now());
		if (!told) return; // no inbox (an older loop started it): nothing to say, nothing to repeat
		rec.limitTold = reported.since;
		records.save(rec);
		say(`${clock()}  ${green("▶")} ${bold(rec.id)}  its provider's usage limit reset: told its session to continue`);
	}
	function overBudget(rec: RunRecord) {
		const own = readBudgets(statusDir)[rec.id], limit = own ?? config.budget?.issue;
		if (limit == null || rec.budgetTold) return;
		const spent = loggedSpend(logFile, { id: rec.id }) + (harness.spent(rec)?.cost ?? 0);
		if (spent < limit) return;
		const why = `${rec.id}'s sessions spent ${usd(spent)} of its ${usd(limit)} budget (${own == null ? "budget.issue" : "its own limit, set with roundhouse reply --budget"})`;
		const told = tell(rec.inboxFile, `roundhouse: ${why}. Stop here: commit your work, record work.handoff with what remains, and finish.`, time.now());
		rec.budgetTold = true;
		records.save(rec);
		say(`${clock()}  ${yellow("⚑")} ${bold(rec.id)}  ${why}: ${told ? "told its session to hand off" : "its session can't be told (no inbox), so it runs to its end"}`);
	}

	// ── shutdown ────────────────────────────────────────────────────────────────────────────────
	// The first interrupt (Ctrl-C), SIGTERM, SIGHUP or --stop drains: nothing new starts, no hand-offs,
	// running sessions finish and are finalized (bounded retries, then blocked), then it exits. A second
	// Ctrl-C, or --stop --now, detaches: exit now; every record is already on disk for the next loop.
	function drain(why?: string) {
		if (draining) return;
		draining = true;
		interrupts = 1; // whatever started the drain, the next Ctrl-C detaches
		stopMainCheck(); // a main check has no deadline: never let it hold the exit
		say(yellow(`${why ? `${why}. ` : ""}Draining: no new sessions; exiting once ${running.size} running session${running.size === 1 ? " is" : "s are"} finalized. Stop now in the Roundhouse block (roundhouse --stop --now) detaches and leaves them running.${runsLeft()}`));
		finishIfDone();
	}
	function interrupt() {
		// A claim, intake write or startup recovery in flight is let finish first, as for --stop --now: leaving mid-claim
		// would orphan it, and mid-recovery would leave records half registered.
		if (++interrupts > 1) { detachAsked ||= true; return detachIfAsked(); }
		drain("");
	}
	function detach() {
		stopMainCheck(); // the check runs in its own process group and would outlive this exit, building in .main-check unowned
		tasks?.stop(); // so would a task's command
		say(yellow(`Detaching: ${running.size} session${running.size === 1 ? "" : "s"} left running; the next loop picks them up.${runsLeft()}`));
		stopped("detached");
		exit(0);
	}
	// A loop's stop or detach never ends a Run: each stays saved, as said here, for the next loop (run --runs for them alone).
	function runsLeft() {
		const left = readScopes(statusDir).scopes;
		return left.length ? ` ${left.length === 1 ? "Run" : "Runs"} ${left.map((s) => `${s.id} of ${s.issue}`).join(", ")} ${left.length === 1 ? "stays" : "stay"} saved: the next loop runs ${left.length === 1 ? "it" : "them"} (${runsCmd} for the Runs alone).` : "";
	}
	// roundhouse --stop --now (the block's Stop now), or a second Ctrl-C. A claim in flight (or startup recovery) is let
	// finish instead of refusing: nobody may be at a keyboard to ask again.
	function detachIfAsked() {
		if (!detachAsked) return;
		if (!initializing && !admitting) return detach();
		if (detachAsked !== "told") say(yellow(`${clock()}  Asked to exit now: once the claim, intake write or startup recovery in flight is recorded.`));
		detachAsked = "told";
	}
	// --pause / --resume take effect here: on every admission check and once a second.
	function checkPause() {
		const now = pausedNow();
		if (now === paused) return paused;
		paused = now;
		say(paused ? yellow(`${clock()}  ⏸ Paused: no new sessions or hand-offs; running sessions finish and are finalized. roundhouse --resume resumes.`) : green(`${clock()}  ▶ Resumed`));
		if (!paused && !initializing) void tick();
		return paused;
	}
	// `roundhouse --slots N` takes effect here: on every admission check and once a second. More slots fill at once;
	// fewer stop nothing: fill admits only while occupied() < slots, so the excess drains as sessions end. The lock's
	// owner.json says the new count (status --json).
	function checkSlots() {
		const want = slotsAsked();
		if (want === null || want === slots) return;
		const was = slots;
		slots = want;
		say(`${clock()}  slots ${was} → ${slots} (${occupied()} running, draining ${Math.max(0, occupied() - slots)} to fit)`);
		try {
			const owner = ownerOf(readJson(join(lockDir, "owner.json"), null));
			if (owner?.token === lockToken) atomicWrite(join(lockDir, "owner.json"), JSON.stringify({ ...owner, slots }));
		} catch (e) { say(red(`${clock()}  saving the slot count in the lock: ${messageOf(e)}`)); }
		if (slots > was && !initializing) void tick();
	}

	// keepAwake: the loop's own inhibitor for its lifetime (inhibitorCommand ends it with the loop's pid, however the loop
	// ends; a clean exit ends it at once). Without the tool the feed says so once and the sessions' omp still keep awake.
	const inhibitor = features.keepAwake.state === "on" && inhibitorCommand(config.keepAwake, features.keepAwake.tool, pid);
	if (config.keepAwake !== "off" && features.keepAwake.state !== "on") say(yellow(featureLine(features.keepAwake)));
	else if (inhibitor) try { const p = spawn(inhibitor, { stdio: ["ignore", "ignore", "ignore"] }); handle.cleanups.push(() => p.kill()); }
	catch (e) { say(yellow(`${inhibitor[0]} couldn't start (${messageOf(e)}): the machine may sleep while sessions run.`)); }
	started = true;
	say(`${bold(`${name} loop`)}  ${dim(`${continuous ? `${slots} slot${slots === 1 ? "" : "s"}` : "scheduling off: Runs only"} · ${args.host === "headless" ? "workers headless" : `tabs in Tern session ${ternSession}`}`)}`);

	// ── recovery of what an earlier loop left ───────────────────────────────────────────────────
	{
		const { records: saved, unreadable } = records.load();
		if (unreadable.length) fail(`Refusing to start: unreadable run record${unreadable.length === 1 ? "" : "s"} (can't tell which issue or process is live):\n  ${unreadable.join("\n  ")}\nLeft untouched. Check them, then fix or delete them and start again.`);
		await host.start();
		await recover(saved);
	}
	// Worktrees nobody here knows about are reported, never removed.
	{
		const known = new Set([...running.values(), ...pending.values()].map((r) => r.id));
		for (const id of existsSync(wtDir) ? readdirSync(wtDir) : []) {
			if (id.startsWith(".") || known.has(id)) continue;
			say(dim(`Left alone: ${join(wtDir, id)} (no run owns it; remove it yourself when you're done with it).`));
		}
	}
	await run(["git", "worktree", "prune"]);
	if ((await run(["git", "branch", "--show-current"])).out === "main" && (await must(["git", "status", "--porcelain", "--untracked-files=no"]))) say(yellow("The main checkout is on main with uncommitted changes: the evaluator's merges into main will fail until it's clean."));
	if (config.lock) holderNow = (await run([config.lock, "holder"])).out; // watch() reads it again once a minute

	repeat(tick, 60_000);
	const every = (name: string, fn: () => unknown, period: number) => repeat(async () => { round(name); try { await fn(); } finally { round(`${name} done`); } }, period);
	every("pause", () => { ownLock(); checkPause(); checkSlots(); }, ms(1000));
	every("window", checkWindow, ms(2000));
	repeat(() => watch().catch((e) => say(red(`watching: ${e.message}`))), 60_000);
	if (sourcePass && config.source) repeat(sourcePass, config.source.every * 1000);
	initializing = false;
	rmSync(startErrorFile, { force: true });
	// What the handle offers besides signals: a drain, the pause --pause and --resume write, a tick, and a look inside.
	Object.assign(handle, {
		stop: () => handle.signal("SIGTERM"), // as --stop asks
		pause: () => { atomicWrite(pauseFile, JSON.stringify({ run: runStart })); checkPause(); },
		resume: () => { rmSync(pauseFile, { force: true }); checkPause(); },
		tick,
		// A Run's control from the loop's owner, validated as `roundhouse --run` validates one (owner: this loop's run, as
		// status --json says it; undefined: any), applied on the round it starts: controlScope's answer, or { refused }.
		controlRun: (id: string, action: ControlAction, { revision = null, workers = null, owner }: { revision?: number | null; workers?: number | null; owner?: unknown } = {}) => {
			if (owner !== undefined && String(owner) !== String(runStart)) return { refused: `the repo's loop changed since (it is run ${runStart})` };
			const r = controlScope(statusDir, id, action, { revision, workers, now: time.now() });
			if (r.refused === undefined && !r.unchanged) void tick();
			return r;
		},
		state: () => ({ running: [...running.values()], pending: [...pending.values()], finished: [...finished], waiting: [...waitingOn()], draining, paused, idle, checking: mainCheckingSha(), admitting }),
	});
	detachIfAsked();
	finishIfDone();
	tick();
	if (sourcePass) sourcePass(); // beside the first admission, never in front of it
	tasks?.pass(); // the same: what is due now (missed while no loop ran) starts beside it
}

// ── the script: bin/roundhouse runs this file as its child, with real effects and the process's signals ──
if (import.meta.main) {
	const loop = startLoop({ argv: process.argv.slice(2) });
	// Windows delivers Ctrl-C (SIGINT) and closing the console (SIGHUP), and no SIGUSR1 or SIGUSR2 (they come as files there).
	for (const signal of process.platform === "win32" ? ["SIGHUP", "SIGINT"] : ["SIGTERM", "SIGHUP", "SIGINT", "SIGUSR1", "SIGUSR2"]) process.on(signal, () => loop.signal(signal));
	process.on("unhandledRejection", (e) => (loop.unhandled ? loop.unhandled(e) : (console.error(e), loop.end(1))));
	process.on("exit", loop.cleanup); // however the process ends, the lock goes with it
}
