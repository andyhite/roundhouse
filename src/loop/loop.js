// Works through kata unattended, up to --slots N issues at once (default 2). Each session gets a
// git worktree (<worktrees>/<id>, see .roundhouse.json) and a Tern tab named "<title> · <role>" whose program
// is omp running `/roundhouse-next <role> <id>`; `tern wait` reports its exit status. Every start goes through
// one admission (fill): roundhouse next picks (read-only); the loop checks it won't collide with work in flight, is
// within its budget and limits and its model's provider isn't failing; only then is the run's token saved and next
// --claim claims it, and it launches. A finished session is finalized step by step (stash, check the
// branch reached main, handoff, tab, worktree, claim) and each step is saved in .git/roundhouse/runs/,
// so a crash or a flaky kata/tern call resumes instead of guessing. A project lock (config lock) that
// a finished session still holds is recovered, never deleted.
//
// The Tern plugin runs it (Start in the Roundhouse block) from the project's main checkout as
// `roundhouse run --session <name> [--slots N]`, with no TTY, stdin or pane, and keeps it running (see
// src/projects/supervise.js); anyone can run that command the same way. Tabs open in Tern session <name>, created
// by the first launch when missing. What it reports is appended to .git/roundhouse/feed.jsonl (one JSON
// object per line: time, level, issue, text), which the block shows; stdout stays empty. What it shows
// now is saved in loop.lock/board.json for `roundhouse status --json` and the block. The block toasts alerts (feed level
// alert) and issues waiting on you; the notify hook gets every notification as it happens. If Tern can't open a tab while no Tern window is open, it launches
// nothing, counts no infrastructure failure and waits (waitingForWindow in board.json) until a window opens.
// What it knows of Tern (its tabs, the windows) comes from one `tern events` child, with `tern inspect` read
// at startup and whenever that child ends (makeTernView in src/loop/core.js).
// Controls come from the block or another terminal: `roundhouse waiting` and `reply` answer issues waiting
// on you (reply wakes this loop with SIGUSR2); SIGTERM, SIGHUP, Ctrl-C (SIGINT) or `roundhouse --stop`
// drain: no new sessions or hand-offs, a running main check is stopped (it runs again next loop), running
// sessions finish and are finalized, then it exits. `--stop --now` (SIGUSR1), or a second Ctrl-C, detaches:
// it exits now and leaves the sessions running for the next loop. (On Windows, which has no SIGUSR1 or SIGUSR2, --stop,
// --stop --now and reply leave a file the loop reads each second instead: signalLoop in src/loop/core.js. Closing the console
// arrives as SIGHUP.) `--pause` stops admission (no sessions,
// hand-offs or repair launch; running ones finish and are finalized) until `--resume`. `--slots N` changes the
// slot count of the running loop: more slots admit work at once; fewer stop or detach nothing, running sessions
// finish and nothing new starts (hand-offs included) until it is under N. It runs the code it started with
// until it is stopped: the hash of its own files at start goes into its lock's owner.json, where `roundhouse tower`
// tells an installed update from it (a restart runs it: the block's Restart, or Stop then Start). The lock is its own only while owner.json carries its
// token: removed by hand or taken over by another loop, it drains with an alert and writes nothing more into loop.lock.
// Each start first refuses a repo whose main branch is missing or holds no .roundhouse.json (start-error.json, no retry), then probes every distinct omp model selector it will use (with a route, every tier's
// too) and, with model.judgeType systemone, starts omp's gateway and asks its judge one tiny judgment; it exits 1, claiming nothing,
// if one fails. With a route, each launch of a role no flag pins asks the judge, through that gateway, how hard the
// issue is and runs that tier's selector (makeRouter in core.js); a failed judgment launches on the standard tier. A role route.roles pins
// to a tier runs that tier's selector with no judgment. Before each admission pass, intake gives every open issue
// with no work.status triage, and marks every new one (intake.done) once, giving it a priority if it has none and, with
// judgeType systemone, checking that it is buildable, not oversized and not a duplicate, then moves it to ready (or
// holds it: blocked); roundhouse next skips a triage issue (see intake below). At startup, open issues from before
// work.status get theirs from their lane labels, which come off (core statusMigration). With source
// configured, a reconcile of its tickets runs at startup and every source.every seconds beside admission (makeSourcePass
// in src/issues/sources.js), never two at once, never beside a hand-run roundhouse sync, and not while draining. With tasks
// configured, each runs when due beside admission, headless at main, in no slot (makeTasks in src/loop/tasks.js): one run of a
// task at a time, none started while draining, and a drain waits for the ones running.
//
// Merges aren't the loop's job: the evaluator merges with roundhouse merge. With publish "pr" that merge only submits a
// pull request; the issue waits approved (no slot) while the loop follows it with gh each round (followPulls). A closed issue whose
// branch isn't in main is reopened for the evaluator. A closed issue whose branch is (a landing) has the open issues
// tied to it checked once against what it delivered, beside admission (checkLandings). After main changes, the loop runs the check at
// that SHA in its pristine .main-check, through roundhouse verify --fresh (src/publish/verify.js), so it takes its
// turn with the sessions' and merges' checks and never reuses a pass recorded in another worktree; a wait
// that gives up runs nothing and records nothing. A failing main admits only its repair issue
// until a later SHA passes. With publish "pr" the loop's local main follows the remote's (syncMain: fetched and
// fast-forwarded each round and before a worktree is made, never forced), and CI is main's check: nothing runs in
// .main-check; the CI status of the remote main head is read with gh (readMainCI): failed files the same repair
// issue, pending waits, no status at all is unknown. Finished sessions are logged to .git/roundhouse/log.jsonl with their
// handoff, the model they ran with, and the omp session's id and cost. budget.issue (USD) stops an
// issue whose logged sessions spent it from launching again and asks you about it, and tells a running session
// that takes its issue past it, once, to hand off (through the run's inbox, see tell in core.js); budget.run drains
// the loop once the sessions this run logged spent it (a run is one loop, from Start to its exit).
import { paneless, parseArgs, usage } from "../cli/args.js";
import { CONFIG, heldWithoutDetection, judgeTypeOf, userConfigFile, readConfig, routeRoles } from "../config/load.js";
import { readOmpModels, presetRefusal, presetRoles, resolvePresets, resolveModel, resolveModels, routableRoles, selectorRole } from "../config/models.js";
import { checkJudges, gatewayModels, makeGateway, selectorListed } from "../integrations/gateway.js";
import { runUsage } from "../integrations/omp-usage.js";
import { OMP_LOGIN, OMP_MISSING, ompAgentDir, ompMissing, ompSignedOut, probeTransient, gatewayProbe, makeJudge, ompPrint, ompProbe, ompSessionsDir, ompWorktreeProblem, probeModels, ompMcpProblem } from "../integrations/omp.js";
import { makeTernView } from "../integrations/tern-view.js";
import { snapshot } from "../issues/handoff.js";
import { moveStatus, normalizeShow, holdReason, issueStatus, migrateStatuses, releasedStatus } from "../issues/status.js";
import { claimState, clashReason, makeFill } from "./admission.js";
import { budgetReason, loggedSpend, readBudgets } from "./budget.js";
import { applyClears, makeCounters } from "./counters.js";
import { finalize } from "./finalize.js";
import { tell } from "./inbox.js";
import { clearSteps as clearPlan, makeRecords, outcomeOf, stepLines } from "./records.js";
import { judgeTier, makeRouter } from "./routing.js";
import { runEnvFile, sessionPath, tabName, tabProgram } from "./sessions.js";
import { loopRunning, signalLoop, takeSignals } from "./signals.js";
import { kataProject, trunkRefusal } from "../projects/setup.js";
import { precheckDir, verifyDir, verifyState } from "../publish/checks.js";
import { guardedFiles, guardedSpecs } from "../publish/guarded.js";
import { publishedWork } from "../publish/published.js";
import { atomicWrite, readJson } from "../runtime/files.js";
import { acquireLock, releaseLock } from "../runtime/owner-lock.js";
import { bunProblem, featureLine, lockTool, inhibitorCommand, lockProbe, lockState, platformFeatures, stateDir } from "../runtime/platform.js";
import { retry } from "../runtime/retry.js";
import { mins, localTime } from "../runtime/time.js";
import { appendFeed } from "../status/feed.js";
import { readReported, retryLabel, sessionAlert, usageLimitOf } from "../status/reported.js";
import { linkTool } from "../integrations/links.js";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { constants, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { ONE_SHOT, PROMPTS, TOOL, VERIFY_TOOL, toolHash } from "../runtime/tool-root.js";
import { runCommand, commandOut, commands } from "../runtime/command.js";
import { makeEvidence } from "./evidence.js";
import { makeIntake } from "./intake.js";
import { makeLandingCheck, makeLandings } from "./landings.js";
import { makeMainCheck, makeChecks } from "./main-check.js";
import { nextRun } from "./next.js";
import { makePulls } from "../publish/pulls.js";
import { makeSourcePass } from "../issues/sources.js";
import { makeTasks } from "./tasks.js";
import { fileLock } from "../runtime/file-lock.js";
import { makeWaiting } from "./waiting.js";
import { makeWorktrees } from "./worktrees.js";

// ── the module ──────────────────────────────────────────────────────────────────────────────
// startLoop(deps) runs a loop in this process and returns its handle at once. Every effect goes through deps,
// so tests run the loop's decisions in-process with fakes and a fake clock (test/loop-harness.js); run as a script
// (bin/roundhouse's child), the bottom of this file passes the real ones and wires the process's signals.
//   argv: its arguments as after `roundhouse` (run --session <name> [--slots N] …); cwd: where it was started;
//   env: its environment, which every command it runs gets;
//   run(cmd, opts): every command it runs and waits for (git, kata, tern, omp, roundhouse verify, the
//     project lock, cache copies), with runCommand's options and result;
//   spawn(cmd, opts): what it starts and doesn't wait for, or waits for as long as a session runs (the notify hook,
//     the keep-awake inhibitor, the gateway, `tern events`, each session's `tern wait`), as Bun.spawn;
//   clock: { now, setTimeout, clearTimeout, setInterval, clearInterval, sleep }; pid: the pid its lock names;
//   flock(file): verify's fileLock (asks once, without waiting: { code: 0, release } once it is ours, 75 while another
//     holds it), for the machine's startup lock;
//   exit(code): called once when it ends, after its cleanup (the script's process exits with that code);
//   stdout(text), stderr(text): what it prints, only at startup (the rest goes to the feed); console's by default;
//   platform: the OS (process.platform's names), which picks the OS-dependent features (platformFeatures in src/loop/core.js)
//     and how --stop reaches a running loop and this loop hears it (signalLoop, takeSignals in src/loop/core.js);
//   kill(pid, signal): how --stop signals the running loop off Windows; process.kill by default;
//   symlink: fs.symlinkSync, with which worktrees get their links (src/integrations/links.js; a test's can refuse, as Windows does);
//   bun: { version, path }, the Bun it runs on (Bun.version, process.execPath): older than MIN_BUN (src/loop/core.js) it refuses to start.
// The handle: exited (a promise of that code), ready (settles once startup is done or failed), signal(name)
// (SIGTERM/SIGHUP drain, SIGINT interrupts, SIGUSR1 detaches, SIGUSR2 is a reply), stop() (drain), pause(),
// resume(), tick(), state() (what it holds now) and cleanup() (what an exit releases: the lock, start-error.json).
export const realClock = { now: Date.now, setTimeout, clearTimeout, setInterval, clearInterval, sleep: (n) => Bun.sleep(n) };
export function startLoop({ argv, cwd = process.cwd(), env = process.env, run = runCommand, spawn = Bun.spawn, clock = realClock, pid = process.pid, flock = fileLock, exit = (code) => process.exit(code), stdout = console.log, stderr = console.error, platform = process.platform, kill = (p, signal) => process.kill(p, signal), symlink = symlinkSync, bun = { version: Bun.version, path: process.execPath } }) {
	let resolveExit;
	const handle = { exited: new Promise((r) => { resolveExit = r; }), handlers: {}, cleanups: [] };
	// A signal before the loop handles it meets its default action, as a process's would: the loop ends.
	handle.signal = (name) => (handle.handlers[name] ?? (() => handle.end(128 + (constants.signals[name] ?? 0))))();
	handle.cleanup = () => { for (const f of handle.cleanups.splice(0)) try { f(); } catch {} };
	handle.end = (code) => {
		if (handle.code !== undefined) return;
		handle.code = code;
		handle.cleanup();
		resolveExit(code);
		exit(code);
	};
	handle.ready = loop({ argv, cwd, env, run, spawn, clock, pid, flock, stdout, stderr, platform, kill, symlink, bun }, handle).catch((e) => {
		if (e === STOPPED) return;
		handle.error = e;
		stderr(e);
		handle.end(1);
	});
	return handle;
}
const STOPPED = Symbol("stopped"); // what a startup exit throws, so nothing after it runs (process.exit doesn't return)

async function loop({ argv, cwd, env, run: exec, spawn, clock: time, pid, flock, stdout, stderr, platform, kill, symlink, bun }, handle) {
	// Once it has exited nothing more happens, as with a process that's gone: no output, timers or commands.
	const gone = () => handle.code !== undefined;
	const exit = (code) => handle.end(code);
	const quit = (code) => { exit(code); throw STOPPED; }; // at startup: nothing after it runs
	const timers = new Set();
	handle.cleanups.push(() => { for (const t of timers) { time.clearTimeout(t); time.clearInterval(t); } });
	const after = (fn, n) => { if (gone()) return; const t = time.setTimeout(() => { timers.delete(t); fn(); }, n); timers.add(t); };
	const repeat = (fn, n) => { if (gone()) return; timers.add(time.setInterval(fn, n)); };
	const args = parseArgs(argv);
	if (args.error) { stderr(args.error); quit(2); }
	if (args.help) { stdout(usage); quit(0); }
	let slots = args.slots; // --slots, until `roundhouse --slots N` names this run (slotsFile)
	// bare `roundhouse --slots N`: a control, like --pause
	const control = args.slotsGiven && !args.session && !args.dryRun;
	const tool = TOOL;
	// The loop's polling periods (not its 60 s tick or the judge's thresholds), scaled down by the tests.
	const ms = (n) => n * (Number(env.ROUNDHOUSE_TIME_SCALE) || 1);
	// What tests wait on instead of sleeping, to show something didn't happen: with ROUNDHOUSE_ROUNDS set, each of the
	// loop's rounds (an admission pass, a status read, the periodic checks) appends "<name>" to that file as it
	// starts and "<name> done" as it ends (fx.rounds in test/loop-fixture.js).
	const round = (name) => { if (env.ROUNDHOUSE_ROUNDS && !gone()) try { appendFileSync(env.ROUNDHOUSE_ROUNDS, `${name}\n`); } catch {} };
	const startHash = toolHash(tool); // before anything awaits: the code this loop runs, for the tower's update notice
	// Not Bun.spawnSync: under load it can return git's exit 0 with no output, and an empty path would put the
	// lock, records and feed under ./roundhouse, where no reader (status, --stop, the block) looks.
	const gitDir = await exec(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, env });
	if (gitDir.code) { stderr("Run roundhouse inside the project's git repository."); quit(1); }
	if (!isAbsolute(gitDir.out)) { stderr(`git rev-parse --git-common-dir printed ${JSON.stringify(gitDir.out)}, not a path; start the loop again.`); quit(1); }
	const common = gitDir.out;
	const root = dirname(common); // the main checkout, wherever in the repo this was started: every command runs there
	const name = basename(root);

	// ── output ──────────────────────────────────────────────────────────────────────────────────
	// Lines keep their colour codes until feed() reads a line's level from them.
	const ansi = (n) => (s) => `\x1b[${n}m${s}\x1b[0m`;
	const [dim, bold, red, green, yellow, blue, magenta, cyan] = [2, 1, 31, 32, 33, 34, 35, 36].map(ansi);
	const clock = () => new Date(time.now()).toTimeString().slice(0, 5);
	// Text over n characters keeps its first n (its last n with tail), marked where it was cut.
	const clip = (s, n, tail) => (s.length <= n ? s : tail ? `…${s.slice(-n)}` : `${s.slice(0, n)}…`);
	const roleTag = (role) => (role === "evaluator" ? magenta : cyan)(role.padEnd(9));
	let started = false;
	// One say() is one feed entry. Its level is its first colour (red error, yellow warn, green ok, else info) unless
	// given; its issue is the first word naming an issue the loop knows (running, pending, finished, waiting
	// on you, or waiting on another session).
	const feedFile = join(common, "roundhouse", "feed.jsonl");
	function feed(lines, level, kind) {
		if (gone()) return;
		const text = lines.join("\n"), plain = text.replace(/\x1b\[\d+m/g, "");
		const colour = /\x1b\[(3[1-6])m/.exec(text)?.[1];
		const known = started ? new Set([...running.values(), ...pending.values(), ...finished, ...waitingOn()].map((r) => r.id ?? r.short_id).concat([...clashes.keys()])) : new Set();
		// Capped: a reader skips a feed line over 64 KiB, and a command's error can be any size.
		const entry = { time: new Date(time.now()).toISOString(), level: level ?? ({ 31: "error", 33: "warn", 32: "ok" }[colour] ?? "info"), issue: plain.match(/[\w-]+/g)?.find((w) => known.has(w)) ?? null, text: clip(plain.trim(), 8000), ...(kind && { kind }) };
		try { appendFeed(feedFile, entry); } catch {} // bounded, and readable after a torn line (core appendFeed)
		if (started) saveBoard();
	}
	const say = (...lines) => void (lines.length && feed(lines));
	let hookFailed = false; // the notify hook's first failure is reported; later ones would only repeat it
	// Notifications go only to the user's notify hook: Tern toasts what the user sees (alerts in the feed, the
	// board's issues waiting on you). kind: the watch's (approval, stuck, provider), kept on the feed entry so the block
	// can leave a live approval Tern already announces to Tern.
	function notify(text) {
		if (gone() || !config.notify) return;
		const failed = (why) => {
			if (hookFailed) return;
			hookFailed = true;
			say(yellow(`${clock()}  The notify command failed (${why}); the loop goes on, and further failures aren't reported.`));
		};
		// The message is $1, an argument of its own: it never becomes shell text.
		try {
			spawn([sh, "-c", config.notify, "roundhouse-notify", clip(text, 2000)], { cwd: root, stdin: "ignore", stdout: "ignore", stderr: "ignore" }) // an argv too long throws E2BIG
				.exited.then((code) => code && failed(`exit ${code}`), (e) => failed(e.message));
		} catch (e) {
			failed(e.message);
		}
	}
	function alert(text, kind) {
		feed([text], "alert", kind);
		notify(text);
	}
	// Every fail() is at startup. Its message is also saved in start-error.json for `status --json` (the Tern
	// block shows it on a stopped project), until a loop gets through startup or a running one exits. retryable: it may
	// pass on its own (a probe's timeout, connection error or 5xx), so supervision starts the loop again after its backoff.
	function fail(text, { retryable = false } = {}) {
		if (args.session) feed([text], "error");
		stderr(text);
		if (!(args.stop || args.pause || args.resume || control)) saveStartError(text, retryable);
		quit(1);
	}
	function saveStartError(text, retryable = false) { try { atomicWrite(startErrorFile, JSON.stringify({ at: time.now(), error: text, ...(retryable && { retryable }) })); } catch {} }

	// ── commands ────────────────────────────────────────────────────────────────────────────────
	// Short controls have a deadline (runCommand's default); project checks and cache copies pass timeout: 0.
	// Once the loop has exited a command never settles: what was waiting on it ends with the loop.
	const run = (cmd, opts = {}) => (gone() ? new Promise(() => {}) : exec(cmd, { cwd: root, env, ...opts }));
	// A failure's text (core commandOut) is its last 2000 characters (where a command says what went wrong): it goes on into
	// the feed, run records and the notify hook's argv, worded as roundhouse reply and --dry-run word it.
	const { must, kata } = commands(run);
	// roundhouse next (src/loop/next.js) in this process, its kata calls through run, failing as must does.
	const next = async (...a) => commandOut(["roundhouse", "next", ...a], await nextRun(a, { cwd: root, env, run }));
	const showIssue = async (id) => normalizeShow(await kata("show", id));
	// The human's own writes and the loop's, whatever the starting environment's KATA_* says.
	const as = (author) => {
		const e = { ...env };
		delete e.KATA_TEAMMATE;
		if (author) e.KATA_AUTHOR = author;
		else delete e.KATA_AUTHOR;
		return { env: e };
	};
	const kataDo = (args, who) => must(["kata", ...args], as(who));
	// A hold the loop puts on an issue (a budget or a limit reached, a run it can't finish cleanly, a branch no evaluator may
	// see): blocked, work.attention needs-human with the reason, message as a comment; back to before when it's answered
	// (else where it is, its claim released). Read first, so the move is conditional on the status it holds; one lost race is read again.
	const escalate = async (id, message, { before = null } = {}) => {
		for (let tries = 0; ; tries++) {
			try { return await moveStatus(kataDo, id, await showIssue(id), undefined, "blocked", { comment: message, as: "roundhouse", attention: "needs-human", reason: holdReason(message), before }); } catch (e) { if (!e.lost || tries) throw e; }
		}
	};

	// ── state ───────────────────────────────────────────────────────────────────────────────────
	const statusDir = join(common, "roundhouse");
	const lockDir = join(statusDir, "loop.lock");
	mkdirSync(statusDir, { recursive: true, mode: 0o700 }); // 0700: session inboxes, cost sidecars and locks are this user's alone
	const startErrorFile = join(statusDir, "start-error.json");
	let initializing = true; // startup (recovery) not done: signals wait, exit leaves start-error.json

	// Controls from another terminal. --pause writes the running loop's run id (owner.json run) to pauseFile: a loop
	// is paused only while it names its own run, so a later loop starts unpaused. The loop rereads it.
	// --slots N writes { run, slots } to slotsFile the same way: a later loop doesn't take the count.
	const pauseFile = join(statusDir, "paused"), slotsFile = join(statusDir, "slots");
	if (args.stop || args.pause || args.resume || control) {
		const owner = readJson(join(lockDir, "owner.json"), null);
		if (!(await loopRunning(owner, run, { platform }))) fail("No loop is running.");
		if (args.stop) {
			// It can exit between the check and the signal: say so, not a stack.
			try { signalLoop(statusDir, owner, args.now ? "SIGUSR1" : "SIGTERM", { platform, kill }); } catch (e) { fail(e.code === "ESRCH" ? "The loop exited meanwhile." : `Couldn't signal loop ${owner.pid}: ${e.message}`); }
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
	if (!args.session) { stderr(paneless); quit(2); } // bin/roundhouse refuses this before it gets here
	// Only doctor and init checked the Bun version; an old Bun starts the loop into the subprocess-wait bug the minimum exists for.
	{ const old = bunProblem(bun); if (old) fail(`${old.text} ${old.next} Nothing was claimed.`); }

	const { config, sources } = (() => { try { return readConfig(root, env); } catch (e) { return fail(e.message); } })();
	// Before anything is claimed: main must hold the config its checks and merges read (src/loop/core.js trunkRefusal).
	{ const why = await trunkRefusal((cmd) => run(cmd)); if (why) fail(why); }
	// What this OS and PATH offer: holdWhenLocked needs screen-lock detection, so without it the loop doesn't start
	// (it would never hold); keep-awake is said once below and otherwise skipped. Windows needs an sh (findShell) for
	// notify and for the checks its roundhouse verify runs: without one the loop doesn't start.
	const features = platformFeatures({ platform, env, which: (n) => Bun.which(n, { PATH: env.PATH ?? "" }) });
	{ const held = heldWithoutDetection(config, sources, features.screenLock, root, env); if (held) fail(`${held.text} Set holdWhenLocked to false there, then start again. Nothing was claimed.`); }
	const sh = features.shell ? features.shell.path : "sh";
	if (!sh) fail(`${featureLine(features.shell)} ${features.shell.next} Then start again. Nothing was claimed.`);
	// mcpServers: an omp that predates mcp.allowedServers and --only-mcp would load every server, so the loop doesn't
	// start on one, nor on an omp whose version can't be read (core ompMcpProblem): the limit is never dropped quietly.
	if (config.mcpServers) {
		const r = await run(["omp", "--version"], { timeout: 15_000 }).catch(() => null);
		const why = ompMcpProblem(r?.code === 0 ? r.out : null);
		if (why) fail(`${why} Nothing was claimed.`);
	}
	const models = resolveModels(args, config.model); // read once: a running loop never switches models
	const presets = resolvePresets(config.model); // the omp preset each role's sessions start on (null: omp's default preset)
	// With judgeType llm (the default), the startup probe and every judge call run omp -p through core.js's ompPrint on this loop's run.
	const routeFor = config.route ? routeRoles(config.route) : {}; // each role: "auto" or its pinned tier
	const subagentTier = config.route?.subagents ?? null; // route.subagents: sessions' subagents run on this tier's selector (omp/extensions/one-shot.js)
	const pinned = config.route ? routableRoles(args).filter((role) => routeFor[role] !== "auto") : []; // launch on their tier, no judgment
	const routed = config.route ? routableRoles(args).filter((role) => routeFor[role] === "auto") : []; // the roles a judgment picks the model for
	let router = null; // (state, rounds) → { tier, tierP, model } | null, once startup has seen the judge answer
	let judge = null; // askModel's calls (clashes, agents' questions): model.judge through the gateway with judgeType systemone, else omp -p
	let gateway = null; // judgeType systemone's `omp auth-gateway stdio` child: routing's judgments and intake's
	const wtDir = resolve(root, config.worktrees);
	const runStart = time.now();
	// The count `roundhouse --slots N` asked this run for, else null.
	const slotsAsked = () => { try { const v = readJson(slotsFile, null); return v?.run === runStart && Number.isSafeInteger(v.slots) && v.slots >= 1 ? v.slots : null; } catch { return null; } };
	const usd = (n) => `$${n.toFixed(2)}`;
	// roundhouse reply sends SIGUSR2 once it asked for a clear (statusDir/replied) and took the hold off:
	// apply it and look for work now. In before the lock is ours, so the signal never meets its default action (exit).
	// A clear that can't be applied (an unreadable replied folder, a full disk writing counters.json) is said, not
	// thrown: a throw here would be uncaught and end the loop. The next admission applies it again.
	handle.handlers.SIGUSR2 = () => {
		if (initializing) return;
		try { applyClears(statusDir, counters); } catch (e) { say(red(`${clock()}  applying a reply's clear: ${e.message}; the loop goes on`)); }
		tick();
	};
	// roundhouse --stop --now; acted on once startup is done (detachIfAsked).
	let detachAsked = false;
	handle.handlers.SIGUSR1 = () => { detachAsked = true; if (!initializing) detachIfAsked(); };
	let lockToken = null;
	{
		const got = acquireLock(lockDir, { pid, now: time.now, info: { slots, session: args.session, run: runStart, hash: startHash } }); // roundhouse status --json reads slots, session and hash; --pause names run
		if (!got.ok) fail(`Another loop is running${got.pid ? ` (pid ${got.pid})` : ""}${got.why ? `: ${got.why}` : ""}.`);
		lockToken = got.token;
	}
	handle.cleanups.push(() => {
		releaseLock(lockDir, lockToken);
		if (!initializing) rmSync(startErrorFile, { force: true }); // a loop that ran: an earlier failed start's error is stale
	});
	// The prompts every session starts with (/roundhouse-next) are user-level links only init makes: on another machine or
	// a teammate's clone nothing made them, so the loop links each one a project doesn't override, as init does.
	for (const file of readdirSync(join(tool, PROMPTS)).filter((n) => n.endsWith(".md")).sort()) {
		if (existsSync(join(root, ".omp/commands", file))) continue;
		let did;
		try { did = linkTool(join(tool, PROMPTS, file), join(ompAgentDir(env), "prompts", file), { platform, env, symlink }); } catch (e) { fail(`Couldn't link the prompt ${file}: ${e.message}. Run roundhouse init, then start again. Nothing was claimed.`); }
		if (!did.startsWith("kept ")) say(`${clock()}  ${did[0].toUpperCase()}${did.slice(1)} (the prompt ${file.slice(0, -3)} sessions run)`);
	}
	// Draining to the end or detaching is a stop someone asked for (or a budget or limit): a supervisor
	// (roundhouse supervise) tells it from a crash by this, written as the loop exits.
	const stoppedFile = join(statusDir, "stopped.json");
	const stopped = (how) => { try { atomicWrite(stoppedFile, JSON.stringify({ at: time.now(), how })); } catch {} };
	const pausedNow = () => { try { return readJson(pauseFile)?.run === runStart; } catch { return false; } };
	if (!pausedNow()) rmSync(pauseFile, { force: true }); // an earlier run's pause ended with it; only the lock's holder clears it
	if (slotsAsked() === null) rmSync(slotsFile, { force: true }); // and so did its slot count
	// Startup awaits probes of up to 60 s with the lock already held: a Stop, hangup or Ctrl-C there has nothing to drain
	// (nothing is claimed), so it is a clean exit a supervisor reads as asked-for, not a crash. Replaced below once startup's awaits are done.
	for (const signal of ["SIGTERM", "SIGHUP", "SIGINT"]) handle.handlers[signal] = () => { stopped("drained"); exit(0); };
	// On Windows --stop, --stop --now and reply leave their signal as a file (signalLoop): read each second from here on, each
	// handled as the signal would be.
	if (platform === "win32") repeat(() => { for (const signal of takeSignals(statusDir, runStart)) handle.signal(signal); }, ms(1000));
	// Worktrees are made by omp worktree add (src/loop/worktrees.js): an omp without it makes none, so nothing is claimed.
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
		await new Promise((r) => after(r, ms(200)));
		startup = await flock(startupLock);
	}
	if (startup.code !== 0) fail(`Couldn't take the startup lock ${startupLock}: ${startup.error ?? `${lockTool(Bun.which, platform)} exited ${startup.code}.`} Nothing was claimed.`);
	let releaseStartup = startup.release;
	const startupDone = () => { const r = releaseStartup; releaseStartup = null; r?.(); }; // once: its fd number may be reused after
	handle.cleanups.push(startupDone);
	{
		// The file a role's selector or preset came from, for the line that refuses it.
		const fileOf = (source) => source === "user" ? userConfigFile(env) : source === "project" ? join(root, CONFIG) : "the defaults";
		// A configured preset omp doesn't have (or an omp too old to start sessions on one) refuses the start before any
		// claim or probe: every session of that role would fail. omp's config is read once here, at the main checkout.
		const omp = Object.values(presets).some(Boolean) ? await readOmpModels(run, root) : null;
		{ const why = presetRefusal(omp, presets, () => fileOf(sources.model)); if (why) fail(`${why}\nNothing was claimed. Fix model.generatorPreset or model.evaluatorPreset in .roundhouse.json or the user config, or omp's modelPresets, then start again.`); }
		// A role on a preset is probed on the model that preset maps its selector to (a concrete selector stays itself), as its
		// sessions will run: an omp -p or gateway probe takes no preset.
		const onPreset = (role, sel) => presets[role] ? resolveModel(sel, presetRoles(omp, presets[role])).resolved ?? sel : sel;
		const tiers = routed.length || pinned.length ? Object.fromEntries(Object.entries(config.route.tiers).map(([t, sel]) => [`tier ${t}`, sel]))
			: subagentTier ? { [`tier ${subagentTier}`]: config.route.tiers[subagentTier] } : {};
		const warn = (line) => say(yellow(line));
		// With model.judgeType systemone, one `omp auth-gateway stdio` child serves every judgment (routing's and intake's),
		// askModel's questions and the startup probes for the loop's life (it ends with the loop). Before anything is
		// claimed, its omp has to serve judge models and the judge has to answer one tiny judgment. With omp each probe
		// is an omp -p and the judge model (model.judge, @smol by default) answers askModel through omp -p.
		const s1 = judgeTypeOf(config.model) === "systemone" ? { judge: models.judge, gateway: makeGateway({ spawn, env, cwd: tmpdir(), after }) } : null;
		if (s1) handle.cleanups.push(() => s1.gateway.close());
		gateway = s1?.gateway ?? null;
		// Reading the gateway's model list (no model call) comes first: a selector it doesn't list is refused before any chat probe is sent for it.
		const listed = !s1 ? null : gatewayModels(s1.gateway).then((m) => ({ m }), (e) => ({ e }));
		const judged = !s1 ? null : (async () => {
			try {
				const l = await listed;
				if (l.e) throw l.e;
				await checkJudges(s1.gateway, undefined, l.m);
				await judgeTier(s1.gateway, s1.judge, { role: "generator", title: "Rename a variable", body: "Rename x to count in one file." });
				if (routed.length) router = makeRouter(config.route, s1.judge, s1.gateway, warn);
				return null;
			} catch (e) { return e.message; }
		})();
		const probe = s1 ? async (model) => {
			const l = await listed;
			if (l.m && selectorListed(l.m, model) === false) throw Object.assign(new Error("is not in the gateway's model list: check its spelling (omp models find <pattern> lists what omp serves)"), { notListed: true });
			await gatewayProbe(s1.gateway, model, { timeoutMs: 60_000 });
		} : (model) => ompProbe(model, 60_000, run);
		// A role the route launches (judged or pinned) never runs its own model: only the others are probed.
		const toProbe = Object.fromEntries([...["generator", "evaluator"].map((role) => [role, routed.includes(role) || pinned.includes(role) ? null : onPreset(role, models[role])]), ["judge", s1 ? null : models.judge], ...Object.entries(tiers)]);
		const [failed, judgeWhy] = await Promise.all([probeModels(toProbe, { exec: probe }), judged]);
		const from = (role) => role.startsWith("tier ") ? fileOf(sources.route) : args[`${role}Model`] ?? args.model ? "the command line" : fileOf(sources.model);
		// omp itself missing (clone: false skips the worktree check above) is one cause, whatever each probe said; every probe failing, or one saying
		// there are no credentials, points at omp login.
		const whys = [...failed.map((f) => f.why), judgeWhy];
		if (whys.some(ompMissing)) fail(`${OMP_MISSING} Nothing was claimed.`);
		const probed = new Set(Object.values(toProbe).filter(Boolean));
		const signedOut = (failed.length && failed.length === probed.size) || whys.some(ompSignedOut);
		if (failed.length || judgeWhy) fail([...(judgeWhy ? [`SystemOne judge ${models.judge} failed its startup judgment: ${judgeWhy}`] : []),
			...failed.map((f) => f.notListed ? `Model ${f.selector} (${f.roles.map((r) => `${r}, from ${from(r)}`).join("; ")}) ${f.why}`
				: `Model ${f.selector} (${f.roles.join(", ")}) failed its startup probe: ${f.why}`)].join("\n")
			+ `\nNothing was claimed. Fix the model flags, or model or route in .roundhouse.json or the user config, then start again.${signedOut ? ` ${OMP_LOGIN}` : ""}`,
			// A model not listed, or no login, is no passing trouble: only a start whose every probe failed on one is retried.
			{ retryable: !failed.some((f) => f.notListed) && !whys.some(ompSignedOut) && whys.filter(Boolean).every(probeTransient) });
		judge = makeJudge(models.judge, warn, (prompt, timeoutMs, model, schema) => ompPrint(prompt, timeoutMs, model, run, schema), s1);
	}
	startupDone();
	const human = JSON.parse(await must(["kata", "whoami", "--json"], as())).actor; // whose comments are the human's

	const records = makeRecords(join(statusDir, "runs"));
	// Corrupt durable state is reported and left as it is, never reset to zero.
	const strict = (file, make) => { try { return make(file); } catch (e) { return fail(`${file} is unreadable (${e.message}). Left untouched: fix or delete it, then start again.`); } };
	const counters = strict(join(statusDir, "counters.json"), (f) => makeCounters(f, config.limits));
	const checks = strict(join(statusDir, "checks.json"), (f) => makeChecks(f, time.now));
	const landings = strict(join(statusDir, "landings.json"), (f) => makeLandings(f, time.now)); // checkLandings
	const logFile = join(statusDir, "log.jsonl");
	applyClears(statusDir, counters); // replies made while no loop ran
	// Issues from before work.status: each open one with none gets the status its lane labels map to, and the labels come
	// off (core statusMigration), before recovery releases claims by status. A second start finds nothing to write.
	try { const open = await kata("list", "--status", "open", "--limit", "0"); await migrateStatuses(kataDo, open.issues ?? open); }
	catch (e) { fail(`Couldn't give the open issues their work.status: ${e.message}. Nothing was claimed.`); }
	if (counters.state.infra >= config.limits.infra) { say(yellow(`The last loop stopped after ${counters.state.infra} infrastructure failures; starting again counts as acknowledging them.`)); counters.resetInfra(); }

	const running = new Map(); // runId -> record: launching, running or finalizing: holds a slot
	const pending = new Map(); // runId -> record: recovery or blocked: no slot, claim and worktree kept
	const finalizing = new Set();
	const retries = new Set(); // runIds with the one pending finalization retry: other callers leave it to that timer
	const finished = [];
	let draining = false, paused = false, idle = false, interrupts = 0, ticking = false, tickAgain = false, watching = false, holderNow = "", screenLocked = false, lockHeld = false;
	let admitting = 0; // no exit until startup is done and no claim is in flight
	// Drain handlers replace the startup ones; recovery below doesn't await before they matter, so a signal never meets the default action.
	for (const signal of ["SIGTERM", "SIGHUP"]) handle.handlers[signal] = () => drain(signal);
	handle.handlers.SIGINT = interrupt;
	handle.unhandled = (e) => say(red(`${clock()}  ${e?.message ?? e}`)); // the script's process routes its unhandled rejections here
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
				const seen = !draining && !detachAsked && !checkPause() ? await intake().catch((e) => { say(red(`${clock()}  intake: ${e.message}`)); return null; }) : null;
				checkSlots();
				clashes.clear(); // this fill says again what still waits
				releaseHolds();
				await checkLock();
				await fill();
				if (!draining) await refreshQueue(seen && `${seen} ${ids().join(" ")}`);
			} finally { admitting--; saveBoard(); detachIfAsked(); finishIfDone(); } // the board follows what this admission settled, not its last say()
		} finally { round("admit done"); }
	}

	// ── the loop's parts ────────────────────────────────────────────────────────────────────────
	// Worktrees (src/loop/worktrees.js), main stays green (src/loop/main-check.js), pull requests (src/publish/pulls.js), intake
	// (src/loop/intake.js), after a landing (src/loop/landings.js) and waiting on you (src/loop/waiting.js) are modules of their own:
	// each gets the state and effects it uses (the loop's changing state as getters) and keeps its own.
	const isDraining = () => draining, isInitializing = () => initializing;
	const mainCheck = join(wtDir, ".main-check");
	const { worktree, add, linkShared, pristine, drift } = makeWorktrees({ config, root, common, wtDir, tool, run, must, syncMain: () => syncMain(), warn: (text) => say(yellow(`${clock()}  ${text}`)), platform, env, symlink });
	const { checkMain, syncMain, fetchMain, fastForward, checking: mainChecking, checkingSha: mainCheckingSha, stop: stopMainCheck } = makeMainCheck({
		config, env, platform, root, common, tool, statusDir, mainCheck, records, checks, run, must, as, kataDo, showIssue, say, alert, clock, clip, dim, green, yellow, red,
		after, ms, round, tick, finishIfDone, draining: isDraining, pristine, drift,
	});
	// What a landed issue's handoffs cite of .evidence/ becomes its attachments before its worktree goes (src/loop/evidence.js).
	const { keep: keepEvidence } = makeEvidence({ logFile, show: showIssue, kata: (args, opts) => must(["kata", ...args], { ...as("roundhouse"), ...opts }), say, clock, yellow });
	const { checkLandings, landing: landingNow } = makeLandingCheck({ landings, running, models, time, run, kata, kataDo, escalate, showIssue, say, clock, clip, red, round, finishIfDone, initializing: isInitializing, draining: isDraining, gone });
	const { followPulls, submittedHead, adoptMerging, merging, following: followingPulls } = makePulls({
		env, statusDir, wtDir, running, pending, counters, landings, run, must, kata, kataDo, showIssue, keepEvidence, say, notify, clock, clip, bold, blue, red, yellow, magenta, green,
		round, saveBoard, finishIfDone, checkLandings, fetchMain, fastForward, draining: isDraining, gone,
	});
	// --stop --now stops intake before its next issue as a drain does: the one being written still gets its intake.done.
	const { intake } = makeIntake({ config, human, gateway, judge: models.judge, statusDir, checks, time, kata, kataDo, must, showIssue, say, clock, bold, red, yellow, draining: () => draining || Boolean(detachAsked), gone });
	// A new source mirror (a tracker ticket now yours) is announced once, by whichever sees it first: the loop's own sync
	// pass that made it, or waiting on you finding one a hand-run roundhouse sync made.
	const mirrorsAnnounced = new Set();
	const mirrorWhy = (key) => `${key} was assigned to you: plan it`;
	function announceMirror(id, key) {
		if (mirrorsAnnounced.has(id)) return;
		mirrorsAnnounced.add(id);
		say(`${clock()}  ${yellow("⚑")} ${bold(id)}  ${mirrorWhy(key)}`);
		notify(mirrorWhy(key));
	}
	const { checkWaiting, listWaiting, waiting: waitingOn } = makeWaiting({ human, judge, kata, must, as, showIssue, say, notify, announceMirror, clock, bold, dim, red, yellow, blue, round });
	// With source configured: a reconcile of its tickets at startup and every source.every seconds (src/issues/sources.js).
	const sourcePass = config.source && makeSourcePass({ source: config.source, root, env, statusDir, run, kata: (a) => kataDo(a, "roundhouse"), flock, now: time.now, cleanups: handle.cleanups,
		announceMirror, say, clock, yellow, red, draining: isDraining, gone, round }).pass;
	// With tasks configured: each runs when due, the ones missed while no loop ran once at startup (src/loop/tasks.js). A
	// worktree task's landing is a landing for the main check.
	const tasks = config.tasks && Object.keys(config.tasks).length ? makeTasks({ tasks: config.tasks, statusDir, wtDir, env, sh, run, must, kata: (a) => kataDo(a, "roundhouse"), pristine, add, linkShared, tool, flock, time, cleanups: handle.cleanups,
		say, alert, clock, dim, green, landed: () => void checkMain(), draining: isDraining, gone, finishIfDone }) : null;

	// ── tabs ────────────────────────────────────────────────────────────────────────────────────
	// The session named by --session.
	const ternSession = args.session;
	const inSession = (s) => s.name === ternSession;
	// What the loop knows of Tern (makeTernView): read with tern inspect once as the loop starts and whenever its
	// `tern events` child ends, kept current by that child's lines in between. Made just before recovery.
	let tern = null;
	const wakers = new Map(); // tab → what wakes its exitCode wait when an event or a fresh read touched it
	// A tab in the session whose program is command (argv: Tern runs it with $SHELL -c), its block id. --keep-open
	// keeps it once omp exits: a session that exits 0 has it closed by finalize, a failed one leaves it to read. The
	// first launch makes the session (as tern-kata's worker does). A new session that loses a race to another maker
	// becomes a new tab after all, unless tern made ours before it failed (made(): the blocks it left for this launch),
	// so omp never runs twice; a tab that tern refuses in a session the view still lists (gone since) makes the session again.
	// After a Tern restart, Tern runs the tab's omp again in the same block, without its env; the loop adopts that omp (see
	// launch's command for why, and how the session gets its env back).
	async function openTab(cwd, command, made) {
		const make = async (what) => String(JSON.parse(await must(["tern", "new", what, ternSession, "--cwd", cwd, "--keep-open", "--json", "--", ...command])).block);
		const exists = async () => JSON.parse(await must(["tern", "inspect", "--json"])).sessions.some(inSession); // only once tern refused
		let tab = null;
		if (tern.hasSession(ternSession)) try { tab = await make("tab"); } catch (e) { if (await exists()) throw e; }
		if (tab === null) try { tab = await make("session"); } catch (e) { if (!(await exists())) throw e; tab = (await made())[0] ?? await make("tab"); }
		tern.add(tab, ternSession);
		return tab;
	}
	// This session's blocks, as tern inspect lists them: only to clean up after a launch tern refused.
	async function sessionBlocks() {
		const { sessions } = JSON.parse(await must(["tern", "inspect", "--json"]));
		return sessions.find(inSession)?.tabs.flatMap((t) => t.blocks) ?? [];
	}
	// Abandoning a launch: a tab that won't close is reported with its id, never dropped.
	async function closeTab(tab, id) {
		const r = await run(["tern", "close", tab]);
		if (r.code) alert(`couldn't close tab ${tab} (${id}): ${r.err || r.out || `status ${r.code}`}. Close it yourself.`);
	}
	const waits = new Set(); // the running `tern wait` children: an exiting loop ends them
	handle.cleanups.push(() => { for (const p of waits) p.kill(); });
	// One `tern wait <tab> --until exit --json`: the status its JSON names (-1 when it names none), or null when it
	// printed none, as a wait that failed does (the block closed or unknown, Tern gone or restarting).
	async function ternWait(tab) {
		if (gone()) return new Promise(() => {});
		const p = spawn(["tern", "wait", tab, "--until", "exit", "--json"], { cwd: root, env, stdin: "ignore", stdout: "pipe", stderr: "ignore" });
		waits.add(p);
		try {
			const [out] = await Promise.all([new Response(p.stdout).text(), p.exited]);
			const r = JSON.parse(out);
			return r && typeof r === "object" && "block" in r ? (Number.isInteger(r.status) ? r.status : -1) : null;
		} catch { return null; } finally { waits.delete(p); }
	}
	// The status the session's omp exited with, as `tern wait` reports it (a tab kept open answers even after the fact,
	// so a restarted loop asks the same way), or -1 once the view says the tab is gone with no status given. A wait
	// that ends without one while the tab is still there (Tern restarted and is running its command again, or tern
	// failed) asks again once an event or fresh read touches the tab, or in 2 s.
	async function exitCode(rec) {
		if (rec.statusFile) return typedExit(rec);
		try {
			for (;;) {
				const status = await ternWait(rec.tab);
				if (status !== null) return status;
				if (tern.block(rec.tab) === undefined) return -1;
				await Promise.race([time.sleep(ms(2000)), new Promise((r) => wakers.set(rec.tab, r))]);
			}
		} finally { wakers.delete(rec.tab); }
	}
	// A run an older loop typed into a shell tab: its command line wrote omp's status to rec.statusFile, read every
	// 2 s (sooner when an event touches the tab), or -1 once the tab is gone and none came.
	// ponytail: only for runs started before omp became the tab's program (sp08); drop once none can still be running.
	async function typedExit(rec) {
		const read = () => { try { const t = readFileSync(rec.statusFile, "utf8").trim(); return /^-?\d+$/.test(t) ? Number(t) : null; } catch { return null; } };
		try {
			for (;;) {
				await Promise.race([time.sleep(ms(2000)), new Promise((r) => wakers.set(rec.tab, r))]);
				const code = read(), b = tern.block(rec.tab);
				if (code !== null) return code;
				if (b !== null && (!b || b.exited != null)) { await time.sleep(ms(2000)); return read() ?? -1; }
			}
		} finally { wakers.delete(rec.tab); }
	}
	// Keeps observing until the exit is recorded: a failed save or tern hiccup schedules another look, never a silent stop.
	function watchExit(rec) {
		rec.alerted = null;
		const observe = () => exitCode(rec).then((code) => ended(rec, code)).catch((e) => {
			say(red(`${rec.id}: ${e.message}`));
			after(observe, ms(5000));
		});
		observe();
	}

	// ── sessions ────────────────────────────────────────────────────────────────────────────────
	const occupied = () => running.size;
	const ids = () => [...running.values(), ...pending.values()].map((r) => r.id);
	const ctx = {
		run, must, kataDo, escalate, records, counters, logFile, keepEvidence, retry: { tries: 3, delay: 1000, sleep: time.sleep }, now: time.now, sessions: ompSessionsDir(env),
		show: showIssue,
		// A claim's status and the claim are touched only while work.run still matches this record's token
		// (claimState): a newer worker, even the same actor, is never disturbed. A failed write is
		// forgiven only if a fresh read shows the issue is no longer ours to change. The session's status goes back to
		// where the claim took it from (core releasedStatus); an evaluator's approved issue with no pull request at its
		// branch's head (its merge didn't publish, or it published and the issue was left open) back to review; a hold
		// put over the claim returns to that released status instead of the claim.
		clearWorking: async (id, role, token) => {
			const s = await showIssue(id);
			if (claimState(s, role, token) !== "ours") return;
			const held = role === "evaluator" ? "reviewing" : "building", st = issueStatus(s), before = s.issue.metadata?.["work.status_before"];
			let move = null;
			if (st === held) move = () => moveStatus(kataDo, id, s, held, releasedStatus(s), { as: "roundhouse" });
			else if (st === "approved" && role === "evaluator" && !(await submittedHead(s.issue.metadata?.["work.branch"]))) move = () => moveStatus(kataDo, id, s, "approved", "review", { as: "roundhouse" });
			else if (st === "blocked" && (before === "building" || before === "reviewing")) move = () => kataDo(["meta", "set", id, "work.status_before", before === "reviewing" ? "review" : "ready"], "roundhouse");
			if (!move) return;
			try { await move(); } catch (e) {
				const again = await showIssue(id);
				if (claimState(again, role, token) === "ours" && issueStatus(again) === st) throw e;
			}
		},
		release: async (id, role, token) => {
			if (claimState(await showIssue(id), role, token) !== "ours") return;
			try { await must(["kata", "unassign", id, "--expect-owner", role], as(role)); } catch (e) {
				const again = await showIssue(id);
				if (claimState(again, role, token) === "ours" && again.issue.owner === role) throw e;
			}
		},
		lock: config.lock && {
			command: config.lock,
			holder: () => must([config.lock, "holder"]),
			recover: (session) => must([config.lock, "recover"], { env: { ...env, ROUNDHOUSE_SESSION: session } }),
		},
		tern: { close: (tab) => must(["tern", "close", tab]), rename: (tab, name) => must(["tern", "rename", tab, name]) },
		onFinished: (record) => finished.push(record),
		landed: (id, sha) => landings.add(id, sha), // finalize's landing step; finalizeRun then checks it
	};

	// The run's token (it becomes the issue's work.run) is saved in a "claiming" record before next --claim
	// claims, so there is no window where a claim exists that no record explains. Whatever follows (a
	// conflict, a crash, a timeout) is settled by what the issue says about that token.
	async function reserve(role, id, plan) {
		const token = randomUUID();
		const rec = { runId: token, id, title: id, role, token, session: `${id}-${token}`, state: "claiming", start: time.now(), wt: join(wtDir, id), tab: null, done: {}, notes: [], launch: {}, ...plan };
		records.save(rec);
		running.set(token, rec);
		idle = false;
		let out;
		try { out = await next("--claim", "--only", id, "--role", role, "--run", token); } catch (e) {
			// A deadline means the outcome is unknown (a submitted claim may still land): never reconcile it away.
			if (e.timedOut) block(rec, `the claim command for ${id} timed out and may have taken effect: ${e.message}`);
			else await settleClaim(rec);
			throw e;
		}
		if (!out) { running.delete(token); records.remove(token); return null; } // someone else got it first
		if (out !== `${role} ${id}`) { block(rec, `roundhouse next printed "${out}" while claiming ${role} ${id}`); throw new Error(`${id}: unexpected claim output`); }
		rec.state = "claimed";
		try { records.save(rec); } catch (e) {
			// a claim no saved record explains would sit in running forever (never launched, never released): give it back
			alert(`${id} (${role}): its run record couldn't be saved after claiming it (${e.message}); the claim is given back`);
			await unreserve(rec);
			throw e;
		}
		const shown = await showIssue(id).catch((e) => { block(rec, `couldn't read ${id} after claiming it: ${e.message}`); throw e; });
		if (shown.issue.owner !== role || claimState(shown, role, token) !== "ours") {
			block(rec, `roundhouse next claimed ${id} as ${role} but its owner is ${shown.issue.owner ?? "nobody"} and work.run is ${shown.issue.metadata?.["work.run"] ?? "unset"}, not ${token}`);
			throw new Error(`${id}: claim not held by ${role}`);
		}
		return rec;
	}
	// next --claim returned without a usable answer (a kata call failed mid-claim). work.run == the
	// record's token: ours, give it back. Owned by this role under any other token (or none): could be ours
	// half set up or another session's, so a human decides. Free or another owner: never claimed, drop it.
	async function settleClaim(rec) {
		let shown;
		try { shown = await showIssue(rec.id); } catch (e) { return block(rec, `couldn't read ${rec.id} to settle a claim that may have happened: ${e.message}`); }
		if ((shown.issue.metadata?.["work.run"] ?? null) === rec.token) return unreserve(rec);
		if (shown.issue.owner === rec.role) return block(rec, `${rec.id} is owned by ${rec.role} but its work.run isn't this run's token ${rec.token}: the claim may have been interrupted mid-setup, or it may be another session's`);
		running.delete(rec.runId);
		records.remove(rec.runId);
	}
	// Gives the claim back, if it is still this record's. If that fails the record stays, blocked.
	async function unreserve(rec) {
		running.delete(rec.runId);
		try {
			await retry(async () => { await ctx.release(rec.id, rec.role, rec.token); await ctx.clearWorking(rec.id, rec.role, rec.token); }, ctx.retry);
			records.remove(rec.runId);
		} catch (e) {
			block(rec, `couldn't release the claim on ${rec.id}: ${e.message}`);
		}
	}
	// Tern couldn't open a tab while no window was open. Admission stops (fill's draining) until
	// checkWindow sees a window (the view's window clients), then it ticks.
	let windowWait = false;
	// config.holdWhenLocked: a locked screen admits nothing (fill's draining) until a fill sees it unlocked; running sessions are left alone.
	// A lock probe that can't be read is unknown (null), never unlocked: the feed says so once, and once more when it reads again.
	let lockReadable = true;
	async function lockNow() {
		const r = await run(lockProbe(platform, env)), state = lockState(platform, r);
		if ((state !== null) !== lockReadable) {
			lockReadable = state !== null;
			say(lockReadable ? green(`${clock()}  The screen's lock state can be read again.`)
				: yellow(`${clock()}  Can't read the screen's lock state (${features.screenLock.tool} ${r.code ? `exited ${r.code}` : "said nothing usable"}): ${config.holdWhenLocked ? "launching as if it were unlocked" : "no locked-screen alert"} until it can be read.`));
		}
		return state;
	}
	async function checkLock() {
		if (!config.holdWhenLocked) return;
		const state = await lockNow(), locked = state === "locked";
		if (state === null && lockHeld) lockHeld = false; // the unreadable line said why it launches again
		if (state === null || locked === lockHeld) return;
		lockHeld = locked;
		say(locked ? yellow(`${clock()}  ⏸ Held: screen locked. No new sessions until it's unlocked (holdWhenLocked).`) : green(`${clock()}  ▶ Screen unlocked: launching again`));
	}
	function waitForWindow(why) {
		if (!windowWait) say(yellow(`${clock()}  Waiting for a Tern window: Tern couldn't open a tab while none is open (${why}). Nothing launches until one opens.`));
		windowWait = true;
	}
	function checkWindow() {
		if (!windowWait || !(tern.windows() > 0)) return;
		windowWait = false;
		say(green(`${clock()}  A Tern window is open: launching again`));
		void tick();
	}
	async function launch(rec) {
		const { role, id } = rec;
		rec.state = "launching";
		records.save(rec);
		let before = null; // the block ids just before tern new tab, while its answer is still owed
		// The blocks tern may have made for this launch before it failed: new ones in this worktree.
		const made = async () => {
			const wt = [rec.wt, realpathSync(rec.wt)];
			return (await sessionBlocks()).filter((b) => !before.has(String(b.id)) && wt.includes(b.cwd)).map((b) => String(b.id));
		};
		const clean = async (why) => {
			if (rec.tab) await closeTab(rec.tab, id);
			else if (before) { // tern may have made the tab and then failed: closing it ends the omp it started
				try { for (const b of await made()) await closeTab(b, id); } catch (e) {
					why += `. tern may have left a tab open for it in session ${ternSession} at ${rec.wt} and couldn't be asked (${e.message}): close it if it's there`;
				}
			}
			rec.tab = null;
			say(red(`${clock()}  ✗ can't start ${role} ${id}: ${why}`));
			return false;
		};
		let shown, branch;
		try {
			shown = await showIssue(id);
			rec.title = shown.issue.title;
			branch = shown.issue.metadata?.["work.branch"];
			rec.wt = await worktree(id);
			rec.pre = snapshot(shown, (await run(["git", "rev-parse", "--verify", "--quiet", branch ? `refs/heads/${branch}` : "HEAD"], { cwd: rec.wt })).out || null);
		} catch (e) {
			infraCheck(counters.infraFail(rec.runId), `couldn't open ${id}`);
			return clean(e.message);
		}
		if (draining || checkPause()) return false; // asked for, not a failure: fill gives the claim back
		// What the session will run: rec.model, the selector it is passed (null: omp's own default role), rec.preset, the omp preset
		// it starts on (null: omp's default preset), and the concrete model omp's roles under that preset map it to in the worktree,
		// once now so the record (and log.jsonl) keep what ran if the roles or presets change later.
		Object.assign(rec, resolveModel(rec.model, selectorRole(rec.model) === null ? null : presetRoles(await readOmpModels(run, rec.wt), rec.preset))); // a concrete selector needs no roles
		if (draining) return false;
		// omp's ask.timeout bounds the session's question to you (omp/prompts/roundhouse-next.md, Rule 2); the prompt reads
		// ROUNDHOUSE_ASK_TIMEOUT to skip the ask at 0. compaction.methodOrder soft: only the summarizing model sees what
		// omp/extensions/one-shot.js's session.compacting adds (the issue, criteria, handoff rule); remote and snapcompact archives
		// would drop it. No bash setting: omp 19.4.10 removed bash.reapBackground, and what an interactive omp (as the tab
		// runs it) does with the bash tool's background jobs at its end is its own (docs/files.md). JSON is YAML, which
		// --config overlays are. The overlay is the run's own, so its path names the run.
		const askTimeout = config.ask.timeoutSeconds;
		rec.configFile = join(records.dir, `${rec.runId}.config.yml`);
		// mcpServers: omp's mcp.allowedServers here and --only-mcp below, so the session, and every subagent under it (a
		// subagent sees at most the servers its spawner does, whatever task.agentMcp says), loads only those; both are in
		// the omp arguments a Tern restart runs again, and an omp without --only-mcp refuses to start rather than load
		// every server. It limits MCP discovery only: the session's shell reaches what the user's does.
		atomicWrite(rec.configFile, JSON.stringify({ ask: { timeout: askTimeout }, compaction: { methodOrder: ["soft"] }, power: { sleepPrevention: config.keepAwake }, ...(config.mcpServers && { mcp: { allowedServers: config.mcpServers } }) }));
		rec.ompFile = join(records.dir, `${rec.runId}.omp.json`);
		rec.stateFile = join(records.dir, `${rec.runId}.state.json`); // omp/extensions/one-shot.js reports the session's state there
		rec.inboxFile = join(records.dir, `${rec.runId}.inbox.jsonl`); // and delivers what the loop tells it from here (tell)
		atomicWrite(rec.inboxFile, "");
		// The tab's program (tabProgram): omp with the session's env, set through env, or on Windows through the tool's
		// launcher, which reads it from the run's env file. PATH is the tool's bin, so the session's
		// `roundhouse next`/`merge` are this loop's, installed or not, then the loop's own PATH, which already finds omp,
		// kata and bun (its model probe ran omp from it).
		// After a Tern restart (its daemon quit, crashed or the machine rebooted) Tern runs the tab's omp again itself, in
		// the same block: omp's own arguments and `--restore <its session>`, without the `env` before them or the prompt
		// after (tern 0.9.40). The loop adopts that omp rather than keeping Tern from running it: the session
		// goes on where it stopped, its work and context kept, and exitCode's wait asks the same block again, so the run
		// still has one omp and starts no other. What Tern drops comes back from the overlay's path: the env is saved beside
		// it (runEnvFile), and omp/extensions/one-shot.js reads it back into an omp that runs without it (restoredEnv).
		const vars = {
			PATH: sessionPath(platform, tool, env.PATH), KATA_AUTHOR: role, ROUNDHOUSE_MANAGED: "1", ROUNDHOUSE_SESSION: rec.session, ROUNDHOUSE_ISSUE: id,
			ROUNDHOUSE_OMP: rec.ompFile, ROUNDHOUSE_STATE: rec.stateFile, ROUNDHOUSE_INBOX: rec.inboxFile, ROUNDHOUSE_ASK_TIMEOUT: String(askTimeout),
			...(subagentTier ? { ROUNDHOUSE_SUBAGENT_MODEL: config.route.tiers[subagentTier] } : {}),
		};
		const envFile = runEnvFile(rec.configFile);
		atomicWrite(envFile, JSON.stringify(vars));
		// The prompt's third argument is the kata project, so its commit rule's example names the real Refs: <project>#<id>;
		// a fourth, rejected, tells a generator the issue was sent back (claimed from rejected: work.status_before).
		const project = kataProject(root), sentBack = role === "generator" && shown.issue.metadata?.["work.status_before"] === "rejected";
		// The run's omp session id, fresh for every launch and on the record before omp can run (rec.ompSession): status and
		// log.jsonl name it before (or without) the sidecar, and only a sidecar with this id counts (core ompUsage). A Tern
		// restart keeps omp's arguments, and omp refuses --session-id beside --restore: the plugin's reopen filter
		// (host/reopen.luau) drops it when the session Tern restores is this one.
		rec.ompSession = randomUUID();
		const command = tabProgram(platform, vars, envFile,
			["omp", ...(rec.preset ? ["--preset", rec.preset] : []), ...(rec.model ? ["--model", rec.model] : []), "--config", rec.configFile, ...(config.mcpServers ? ["--only-mcp", config.mcpServers.join(",")] : []), "-e", join(tool, ONE_SHOT), "-e", join(tool, VERIFY_TOOL), "--session-id", rec.ompSession, `/roundhouse-next ${role} ${id}${project ? ` ${project}${sentBack ? " rejected" : ""}` : ""}`], tool);
		// From here omp may be running: a loop that dies before the tab is saved leaves a launching record that
		// recovery blocks, never one it frees.
		rec.launch.started = true;
		records.save(rec);
		try {
			before = new Set(tern.known() ? tern.ids() : (await sessionBlocks()).map((b) => String(b.id)));
			rec.tab = String(await openTab(rec.wt, command, made));
			before = null;
		} catch (e) {
			// A deadline means tern may still open the tab, with omp in it: only the human can say.
			if (e.timedOut) {
				block(rec, `tern new timed out and may still open ${id}'s tab in session ${ternSession}, with omp running in it: ${e.message}`);
				infraCheck(counters.infraFail(rec.runId), `couldn't open ${id}`);
				return "keep";
			}
			if (before && tern.windows() === 0) { waitForWindow(e.message); return clean(e.message); } // not an infrastructure failure
			infraCheck(counters.infraFail(rec.runId), `couldn't open ${id}`);
			return clean(e.message);
		}
		// omp runs in rec.tab now: a failure from here never releases the claim under it (fill's unreserve); it blocks.
		let renamed;
		try {
			records.save(rec);
			renamed = await run(["tern", "rename", rec.tab, tabName(rec.title, role, rec.id)]); // a tab left unnamed still runs its session
			rec.state = "running";
			records.save(rec);
		} catch (e) {
			block(rec, `its session runs in tab ${rec.tab} in session ${ternSession}, but its run record couldn't be saved: ${e.message}`);
			return "keep";
		}
		if (renamed.code) say(yellow(`${clock()}  couldn't name ${id}'s tab (${renamed.err.trim() || renamed.out.trim() || `status ${renamed.code}`}); its session runs unnamed`));
		clashes.delete(id);
		say(`${clock()}  ${green("▶")} ${roleTag(role)} ${bold(id)}  ${rec.title}`);
		watchExit(rec);
		return true;
	}
	// What the routing judge sees: the issue, the evaluations that sent it back, and for an evaluator the branch's
	// diff summary (from the main checkout: the branch is the same ref there). ponytail: body and diff are cut at fixed lengths; summarize them if long issues route badly.
	async function routeState(role, shown, branch) {
		const i = shown.issue;
		const diff = role === "evaluator" && branch ? (await run(["git", "diff", "--stat", `main...${branch}`])).out.slice(0, 4000) : undefined;
		return { role, title: i.title, body: String(i.body ?? "").slice(0, 8000), status: issueStatus(shown), labels: shown.labels.map((l) => l.label ?? l), priority: i.priority ?? null, rounds: counters.state.rounds[i.short_id] ?? 0, ...(diff !== undefined ? { diff } : {}) };
	}
	// Ambiguous: only the human can say what happened. The claim, tab and worktree stay. A record that can't be saved
	// is still blocked here (and said so): throwing would let a caller release what it blocks.
	function block(rec, why) {
		rec.state = "blocked";
		rec.reason = why;
		try { records.save(rec); } catch (e) { why += ` (its blocked record couldn't be saved either: ${e.message}; the record on disk is older)`; }
		running.delete(rec.runId);
		pending.set(rec.runId, rec);
		alert(`${rec.id} (${rec.role}) is blocked: ${why}`);
		say(...clearSteps(rec));
	}
	// Written to the feed (status --json and the block show them too): nothing is released or deleted for the human.
	const clearSteps = (rec) => stepLines(clearPlan(rec, join(records.dir, `${rec.runId}.json`))).map((l) => dim(`       ${l}`));
	function infraCheck(n, why) {
		if (n < config.limits.infra || draining) return;
		drain(`${n} infrastructure failures in a row, the last: ${why}`);
		alert("The loop stopped: repeated infrastructure failures.");
	}
	// budget.run: once this run's logged sessions spent it, nothing new starts; running sessions finish.
	function runBudget() {
		const limit = config.budget?.run;
		if (limit == null || draining) return;
		const spent = loggedSpend(logFile, { since: runStart });
		if (spent < limit) return;
		drain(`This run's sessions spent ${usd(spent)} of its ${usd(limit)} budget (budget.run)`);
		alert(`The loop is draining: this run spent ${usd(spent)} of its ${usd(limit)} budget.`);
	}
	async function ended(rec, code) {
		rec.exit = code;
		rec.state = "finalizing";
		records.save(rec);
		if (code > 0) rec.notes.push(`exited ${code}`);
		await finalizeRun(rec);
	}
	async function finalizeRun(rec, retrying = false) {
		if (retrying) retries.delete(rec.runId);
		else if (retries.has(rec.runId)) return;
		if (rec.state === "done" || finalizing.has(rec.runId)) return;
		finalizing.add(rec.runId);
		try {
			await finalize(ctx, rec);
			if (rec.state === "done") {
				running.delete(rec.runId);
				pending.delete(rec.runId);
				say(...outcomeLines(rec.final));
				if (counters.state.infra >= config.limits.infra) infraCheck(counters.state.infra, `the ${rec.role} session on ${rec.id} ended with ${rec.exit}`);
				runBudget();
			} else if (rec.state === "recovery") {
				running.delete(rec.runId);
				pending.set(rec.runId, rec);
				say(yellow(`${clock()}  ⚑ ${rec.id}: lock recovery pending (${rec.lockPending}); worktree and claim kept`));
			}
		} catch (e) {
			rec.failures = (rec.failures ?? 0) + 1;
			// kata's usage, validation or not-found exits (2-4): the issue was deleted or can't be read as it was claimed;
			// asking again every minute never settles it, so it's blocked at once and frees its slot.
			const lost = [2, 3, 4].includes(e.status) && e.message.startsWith("kata ");
			if (!lost) say(red(`${clock()}  finalizing ${rec.id}: ${e.message}`));
			if (e.ambiguous) block(rec, `a command timed out and may have taken effect, so finalizing stopped instead of repeating it: ${e.message}`);
			else if (lost) block(rec, `${rec.id} is gone from kata or can't be read (${e.message}), so it can't be finalized`);
			else if (draining && rec.failures >= 3) block(rec, `finalizing failed ${rec.failures} times: ${e.message}`);
			else { rec.state = "finalizing"; records.save(rec); retries.add(rec.runId); after(() => finalizeRun(rec, true), ms(Math.min(60, 5 * rec.failures) * 1000)); }
		} finally {
			finalizing.delete(rec.runId);
		}
		void checkMain();
		void checkLandings();
		void followPulls();
		admit().catch((e) => say(red(`${clock()}  ${e.message}`)));
		finishIfDone();
	}
	function outcomeLines(r) {
		const outcome = r.exit === -1 ? yellow("■ tab closed")
			: r.exit !== 0 ? red(`✗ exited ${r.exit}`)
			: r.status === "closed" ? green("✓ closed")
			: r.work === "blocked" ? yellow("⚑ needs you") // the status the session left, as outcomeOf reads it
			: r.work === "rejected" ? magenta("↺ needs work")
			: r.work === "review" ? blue("→ review")
			: r.work === "approved" ? green("✓ approved")
			: dim("… unfinished");
		return [`${clock()}  ${outcome.padEnd(13)} ${roleTag(r.role)} ${bold(r.id)}  ${dim(mins(Date.parse(r.end) - Date.parse(r.start)))}  ${dim([r.work, ...r.labels].filter(Boolean).join(", "))}`,
			...r.notes.map((n) => `       ${dim("·")} ${n}`)];
	}

	// ── admission ───────────────────────────────────────────────────────────────────────────────
	const toldClash = new Set(), clashCache = new Map(), clashes = new Map(); // clashes: id -> {with, why, title, withTitle} from the latest fill
	const toldSkip = new Map(); // id -> the admission failure the feed last reported for it, so one that repeats each pass is said once
	// What the loop would pick next, in order (next --queue: the order its picks come in), after each fill, for
	// board.json's queue and the block's Queue column. null until read, or when the last read failed (said once per run of failures).
	// queueSeen: the admission's key (see admit) the last good read followed; the same key means kata has shown no change since.
	let queue = null, queueFailed = false, queueSeen = null;
	async function refreshQueue(seen) {
		if (seen && seen === queueSeen && queue) return;
		try {
			queue = JSON.parse(await next("--queue"));
			queueFailed = false;
			queueSeen = seen;
		} catch (e) {
			if (!queueFailed) say(red(`${clock()}  queue: ${e.message}`));
			queue = null;
			queueFailed = true;
		}
	}
	async function branchFiles(branch) {
		if (!branch || (await run(["git", "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).code) return [];
		return (await must(["git", "diff", "--name-only", `main...${branch}`])).split("\n").filter((f) => f && !f.startsWith("docs/"));
	}
	async function describe(id) {
		const shown = await showIssue(id);
		return { shown, files: await branchFiles(shown.issue.metadata?.["work.branch"]) };
	}
	async function clash(role, id) {
		const generators = [...running.values()].filter((t) => t.role === "generator" && t.id !== id);
		if (!generators.length) return null;
		const mine = await describe(id);
		for (const t of generators) {
			const key = `${id} ${t.id}`, hit = clashCache.get(key);
			if (hit && time.now() - hit.at < 10 * 60_000) { if (hit.clash) return hit.clash; continue; }
			const theirs = await describe(t.id);
			const linked = mine.shown.links.some((l) => [l.from.short_id, l.to.short_id].includes(t.id));
			let score = null;
			if (!linked && !mine.files.some((f) => theirs.files.includes(f))) {
				const work = ({ shown, files }) => ({ title: shown.issue.title, entries: shown.children.map((c) => c.title), "files changed so far": files });
				const a = await judge({ "work A (in progress)": work(theirs), "work B": work(mine) }, {
					overlap: "Two coding agents would build these two pieces of work at the same time on separate branches of one codebase. Would they likely edit the same source files, shared UI components, or database migrations, so their branches conflict?",
				});
				score = a?.overlap ?? null;
			}
			const why = clashReason({ linked, mineFiles: mine.files, theirFiles: theirs.files, score });
			const result = why ? { with: t.id, why, title: mine.shown.issue.title, withTitle: t.title ?? theirs.shown.issue.title } : null;
			if (score !== null || linked || why?.startsWith("both change")) clashCache.set(key, { clash: result, at: time.now() }); // a fallback answer isn't kept: the model may answer next time
			if (result) return result;
		}
		return null;
	}
	// An issue for review whose work.branch main already contains and that roundhouse merge published from that
	// branch (published/<sha>.json) has nothing left for an evaluator to check: another one would only re-verify
	// code on main. It's finalized here instead: closed when every acceptance entry is, else held (blocked) naming
	// the open ones. One whose branch head roundhouse merge submitted as a pull request goes to merging instead
	// (followPulls). Returns whether it was settled (the claim then goes back through unreserve).
	async function settlePublished(id) {
		const shown = await showIssue(id);
		const branch = shown.issue.metadata?.["work.branch"];
		const pub = await publishedWork(statusDir, branch, run);
		if (!pub) {
			const sub = await submittedHead(branch);
			if (!sub) return false;
			await adoptMerging(id, shown, sub);
			void followPulls();
			return true;
		}
		const open = shown.children.filter((c) => c.status !== "closed").map((c) => c.short_id);
		const { was } = pub;
		if (open.length) {
			const why = `${was}, but acceptance ${open.join(", ")} ${open.length === 1 ? "is" : "are"} still open`;
			await escalate(id, `roundhouse: ${why}. No evaluator is launched to re-verify a commit main already has. Close what is met and then the issue, or reply with what is missing: it goes back to the generator.`, { before: "rejected" });
			say(`${clock()}  ${yellow("⚑")} ${bold(id)}  ${why}: needs you`);
		} else {
			await kataDo(["close", id, "--done", "--commit", pub.sha, "-m", `roundhouse: ${was} and every acceptance entry is closed, so it's closed instead of launching another evaluator.`], "roundhouse");
			if (landings.add(id, pub.sha)) void checkLandings();
			say(`${clock()}  ${green("✓")} ${bold(id)}  ${was}: closed without another evaluator`);
		}
		return true;
	}

	// The generator and the evaluator share a worktree, and what the evaluator loads from it (omp extensions and
	// commands, context files, skills, MCP servers) and what its merge trusts (.roundhouse.json) must not be the
	// generator's to write: a branch that changes them (GUARDED, any case), or leaves untracked or ignored files under
	// them, gets no evaluator, only a human who reads them.
	async function guardEvaluator(id) {
		const branch = (await showIssue(id)).issue.metadata?.["work.branch"];
		let wt;
		try { wt = await worktree(id); } catch { return true; } // launch reports a worktree it can't open
		const has = branch && !(await run(["git", "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).code;
		// The kata link worktree() just made is expected and ignored; any other path under .omp (one main tracks, edited here, too) is not.
		const files = guardedFiles(
			has ? await must(["git", "diff", "--name-only", `main...${branch}`, "--", ...guardedSpecs()]) : "",
			await must(["git", "status", "--porcelain", "--ignored", "--untracked-files=all", "--", ...guardedSpecs()], { cwd: wt }));
		if (!files.length) return true;
		const list = files.join(", ");
		await escalate(id, `roundhouse: ${branch ?? "the worktree"} changes ${list}. A session that builds the work must not decide what the evaluator loads, follows or trusts, so no evaluator is launched. Read those changes: if they're intended, merge them by hand, or remove them from the branch; then reply and it goes back for review.`);
		say(`${clock()}  ${yellow("⚑")} ${bold(id)}  changes ${list}: no evaluator, needs you`);
		return false;
	}
	async function allowed(role, id) {
		if (role === "evaluator" && (await settlePublished(id))) return false;
		if (role === "evaluator" && !(await guardEvaluator(id))) return false;
		const over = budgetReason(config.budget, logFile, id, readBudgets(statusDir)[id]);
		if (over) {
			await escalate(id, `roundhouse: ${over}, so it isn't launched again; to let it go on, reply with \`roundhouse reply ${id} --budget <usd>\` (more than it has spent), which raises the limit for this issue alone with no restart.`);
			say(`${clock()}  ${yellow("⚑")} ${bold(id)}  ${over}: needs you`);
			return false;
		}
		applyClears(statusDir, counters); // a reply from another terminal clears the counters before they're read
		const why = counters.blockedReason(role, id);
		if (why && !counters.state.escalated[id]) {
			await escalate(id, `roundhouse: ${why}, so it isn't launched again; read their comments, then reply with what to do next and it runs again.`);
			counters.escalated(id);
			say(`${clock()}  ${yellow("⚑")} ${bold(id)}  ${why}: needs you`);
			return false;
		}
		if (why) { // the hold came off some other way (kata itself, by hand): that's the answer
			counters.clearIssue(id);
			say(`${clock()}  ${blue("↩")} ${bold(id)}  ${dim("its hold came off: its retry counters start again")}`);
		}
		return plan(role, id);
	}
	// The model a launch runs, known before the claim, so a launch onto a failing provider waits unclaimed (hold) and
	// opens nothing. Returns the record's starting fields ({ model, tier, tierP }), or false while it's held.
	async function plan(role, id) {
		let p = { model: models[role] }; // unrouted; null: omp's own default
		if (pinned.includes(role)) p = { tier: routeFor[role], model: config.route.tiers[routeFor[role]] }; // no judgment, no raise
		else if (router && routed.includes(role)) {
			const shown = await showIssue(id);
			if (draining || checkPause()) return false; // a judgment for a launch that won't happen is spend for nothing
			// Each evaluation that sent the issue back, and each session of this role in a row that left it unchanged, raises the judged tier one step.
			const raise = (counters.state.rounds[id] ?? 0) + (counters.state.noProgress[`${role} ${id}`] ?? 0);
			const routing = await router(await routeState(role, shown, shown.issue.metadata?.["work.branch"]), raise);
			if (routing) p = { model: routing.model, tier: routing.tier, tierP: routing.tierP };
		}
		const by = failingOn(p.model);
		if (by) { hold({ id, model: p.model }, by); return false; }
		return { ...p, preset: presets[role] }; // a route picks the model, never the preset
	}
	// A running session omp reports retrying (omp/extensions/one-shot.js: its provider rate-limits it or is down) or stopped at its
	// provider's usage limit (waiting for the reset) holds every launch that would run the same selector (null: omp's
	// default), since it would only fail the same way: holds maps selector -> { by: that session's issue, ids: issues held },
	// kept out of the picks while the hold lasts. The feed says so once when it starts and once when that selector has no
	// such session left (releaseHolds, from each admission and the watch); a usage limit's hold lasts until its session
	// works again, which it does on its own once the limit resets (watch).
	const holds = new Map();
	const selector = (model) => model ?? "omp's default model";
	const failingOn = (model) => [...running.values()].find((t) => {
		if (t.state !== "running" || (t.model ?? null) !== (model ?? null)) return false;
		const r = readReported(t.stateFile);
		return r?.state === "retrying" || usageLimitOf(r) !== null;
	}) ?? null;
	function hold(rec, by) {
		const key = rec.model ?? null;
		if (!holds.has(key)) {
			holds.set(key, { by: by.id, ids: new Set() });
			const r = readReported(by.stateFile), limit = usageLimitOf(r);
			say(yellow(`${clock()}  ⏸ launches on ${selector(key)} wait: ${by.id} ${limit !== null ? `hit its provider's usage limit, which resets at ${localTime(limit)}. They resume once it continues` : `is retrying ${retryLabel(r?.retry)}, so its provider is failing. They resume once it works again`}.`));
		}
		holds.get(key).ids.add(rec.id);
	}
	function releaseHolds() {
		let released = false;
		for (const [key, h] of holds) if (!failingOn(key)) {
			holds.delete(key);
			released = true;
			say(green(`${clock()}  ▶ ${h.by} works again (or ended): launches on ${selector(key)} resume${h.ids.size ? ` (${[...h.ids].join(", ")})` : ""}`));
		}
		return released;
	}
	const fill = makeFill({
		slots: () => slots,
		occupied,
		busy: () => [...ids(), ...[...holds.values()].flatMap((h) => [...h.ids]), ...landings.pending().flatMap((l) => l.tied ?? [])], // a tied issue waits for its landing's check, not to build on the old plan
		draining: () => draining || checkPause() || windowWait || lockHeld, // paused, waiting for a Tern window or a locked screen (holdWhenLocked) admits nothing either
		stopping: () => Boolean(detachAsked), // --stop --now: no new pick; a claim in flight still launches
		gate: () => checks.gate(),
		nextIssue: ({ exclude, only }) => next(...exclude.flatMap((id) => ["--exclude", id]), ...(only ? ["--only", only] : [])),
		reserve,
		unreserve,
		clash,
		onClash(id, c) {
			const key = `${id} ${c.with}`;
			clashes.set(id, c);
			if (!toldClash.has(key)) say(`${clock()}  ${dim("⏸")} ${bold(id)}  ${dim(`waits for ${c.with}: ${c.why}`)}`);
			toldClash.add(key);
		},
		allowed,
		onSkip(id, e) {
			if (toldSkip.get(id) !== e.message) say(red(`${clock()}  ✗ ${bold(id)}  admission failed, skipped for now: ${e.message}`));
			toldSkip.set(id, e.message);
		},
		launch,
	});

	// What's happening now, as data, in loop.lock/board.json for `roundhouse status --json` (and so the
	// block): rewritten when it changes, and gone with the lock when the loop exits.
	let savedBoard = "";
	function saveBoard() {
		const free = Math.max(0, slots - running.size); // over the count after `--slots N` lowered it: none free
		const text = JSON.stringify({
			draining,
			paused,
			idle: free && !draining ? { slots: free, reason: paused ? "paused" : windowWait ? "waiting for a Tern window" : lockHeld ? "screen locked" : idle && !clashes.size ? "nothing is ready" : null } : null, // a hold is why slots are empty: the block says which, so never "nothing is ready"
			waitingForWindow: windowWait,
			held: lockHeld ? "screen locked" : null,
			waits: [...clashes].map(([id, c]) => ({ id, title: c.title, with: c.with, withTitle: c.withTitle, why: c.why })),
			// held: what clash detection holds the issue back for in the latest fill, else null
			queue: queue && { ready: queue.ready.map((i) => ({ ...i, held: clashes.has(i.id) ? { with: clashes.get(i.id).with, why: clashes.get(i.id).why } : null })), notReady: queue.notReady },
			alerts: Object.fromEntries([...running.values()].filter((t) => t.alerted).map((t) => [t.runId, t.alerted])),
			checking: mainCheckingSha(),
			waitingOnYou: waitingOn().map((i) => ({ id: i.short_id, title: i.title, why: i.metadata?.["work.attention_msg"] ?? (i.labels?.includes("source") && i.metadata?.["source.key"] ? mirrorWhy(i.metadata["source.key"]) : null) })),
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
		let owner;
		try { owner = readJson(join(lockDir, "owner.json"), null); } catch (e) { if (!(e instanceof SyntaxError)) return false; }
		if (owner?.token === lockToken) return true;
		lockLost = true;
		const why = owner === null ? "loop.lock's owner.json is gone" : owner?.pid ? `loop.lock now names pid ${owner.pid}, not this loop` : "loop.lock's owner.json no longer names this loop";
		alert(`The loop lost its lock (${why}): it starts nothing more and exits once its running sessions are finalized.`);
		drain(`Lost the lock: ${why}`);
		return false;
	}
	repeat(() => started && saveBoard(), ms(1000)); // state no say() announced (an alert set after it was said)

	function finishIfDone() {
		if (draining && !initializing && !admitting && !running.size && !mainChecking() && !finalizing.size && !landingNow() && !followingPulls() && !tasks?.running()) finish();
	}
	function finish() {
		const counts = {};
		for (const r of finished) counts[outcomeOf(r)] = (counts[outcomeOf(r)] ?? 0) + 1;
		say("", bold(`This run: ${finished.length} sessions`) + (finished.length ? dim(` · ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(" · ")}`) : ""),
			...finished.map((r) => `  ${new Date(r.end).toTimeString().slice(0, 5)}  ${roleTag(r.role)} ${bold(r.id)}  ${dim(r.exit === -1 ? "tab closed" : r.exit ? `exited ${r.exit}` : [r.status, r.work, ...r.labels].filter(Boolean).join(", "))}`));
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
			await syncMain(); // publish "pr": local main follows the remote's before anything reads it
			void checkWaiting();
			const main = checkMain();
			void checkLandings();
			void followPulls();
			for (const rec of [...running.values()].filter((r) => r.state === "finalizing")) void finalizeRun(rec);
			if (!draining) for (const rec of [...pending.values()].filter((r) => r.state === "recovery")) void finalizeRun(rec);
			if (config.publish === "pr") await main; // CI is a quick read, not a build: admission below sees a red main
			await admit();
			if (!running.size && !idle && !draining && !paused && !windowWait && !lockHeld) {
				idle = true;
				say(`${clock()}  ${dim("Nothing is ready.")}${waitingOn().length ? ` ${yellow(`${waitingOn().length} waiting on you`)}` : ""}`);
				notify("Nothing is ready: waiting on you.");
			}
			finishIfDone();
		} catch (e) {
			say(red(`${clock()}  ${e.message}`), dim("       Trying again in a minute."));
		} finally {
			ticking = false;
			if (tickAgain) { tickAgain = false; after(tick, 0); }
		}
	}

	// ── watching sessions ───────────────────────────────────────────────────────────────────────
	// Once a minute: a locked screen, and what each session's omp reports (omp/extensions/one-shot.js, sessionAlert): a tool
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
				if (kind && kind !== t.alerted) alert(`${t.id} (${t.title}) ${a.why}.`, kind);
				t.alerted = kind;
				overBudget(t);
				resumeAfterLimit(t, reported);
			}
		} finally { watching = false; }
	}
	// A session omp holds at its provider's usage limit (omp/extensions/one-shot.js) is told once, when the reset has passed, to carry on:
	// its inbox starts the turn. rec.limitTold is the report's `since` it was told for, so a session that hits the limit again
	// (a new report) is told again at its new reset, and one told but not yet started isn't told twice.
	function resumeAfterLimit(rec, reported) {
		const at = usageLimitOf(reported);
		if (at === null || time.now() < at || rec.limitTold === reported.since) return;
		const told = tell(rec.inboxFile, "roundhouse: your provider's usage limit has reset. Carry on with your work where you stopped.", time.now());
		if (!told) return; // no inbox (an older loop started it): nothing to say, nothing to repeat
		rec.limitTold = reported.since;
		records.save(rec);
		say(`${clock()}  ${green("▶")} ${bold(rec.id)}  its provider's usage limit reset: told its session to continue`);
	}
	function overBudget(rec) {
		const own = readBudgets(statusDir)[rec.id], limit = own ?? config.budget?.issue;
		if (limit == null || rec.budgetTold) return;
		const spent = loggedSpend(logFile, { id: rec.id }) + (runUsage(rec, ctx.sessions)?.cost ?? 0);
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
	function drain(why) {
		if (draining) return;
		draining = true;
		interrupts = 1; // whatever started the drain, the next Ctrl-C detaches
		stopMainCheck(); // a main check has no deadline: never let it hold the exit
		say(yellow(`${why ? `${why}. ` : ""}Draining: no new sessions; exiting once ${running.size} running session${running.size === 1 ? " is" : "s are"} finalized. Stop now in the Roundhouse block (roundhouse --stop --now) detaches and leaves them running.`));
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
		say(yellow(`Detaching: ${running.size} session${running.size === 1 ? "" : "s"} left running; the next loop picks them up.`));
		stopped("detached");
		exit(0);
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
		say(`${clock()}  slots ${was} → ${slots} (${running.size} running, draining ${Math.max(0, running.size - slots)} to fit)`);
		try {
			const owner = readJson(join(lockDir, "owner.json"), null);
			if (owner?.token === lockToken) atomicWrite(join(lockDir, "owner.json"), JSON.stringify({ ...owner, slots }));
		} catch (e) { say(red(`${clock()}  saving the slot count in the lock: ${e.message}`)); }
		if (slots > was && !initializing) void tick();
	}

	// keepAwake: the loop's own inhibitor for its lifetime (inhibitorCommand ends it with the loop's pid, however the loop
	// ends; a clean exit ends it at once). Without the tool the feed says so once and the sessions' omp still keep awake.
	const inhibitor = features.keepAwake.state === "on" && inhibitorCommand(config.keepAwake, features.keepAwake.tool, pid);
	if (config.keepAwake !== "off" && features.keepAwake.state !== "on") say(yellow(featureLine(features.keepAwake)));
	else if (inhibitor) try { const p = spawn(inhibitor, { stdio: ["ignore", "ignore", "ignore"] }); handle.cleanups.push(() => p.kill()); }
	catch (e) { say(yellow(`${inhibitor[0]} couldn't start (${e.message}): the machine may sleep while sessions run.`)); }
	started = true;
	say(`${bold(`${name} loop`)}  ${dim(`${slots} slot${slots === 1 ? "" : "s"} · tabs in Tern session ${ternSession}`)}`);

	// ── recovery of what an earlier loop left ───────────────────────────────────────────────────
	{
		const { records: saved, unreadable } = records.load();
		if (unreadable.length) fail(`Refusing to start: unreadable run record${unreadable.length === 1 ? "" : "s"} (can't tell which issue or process is live):\n  ${unreadable.join("\n  ")}\nLeft untouched. Check them, then fix or delete them and start again.`);
		tern = makeTernView({
			spawn, env, cwd: root, after, ms, inspect: async () => JSON.parse(await must(["tern", "inspect", "--json"])),
			changed: (id) => { for (const [tab, wake] of wakers) if (id === undefined || tab === id) wake(); },
			broke: (why) => say(dim(`${clock()}  ${why}: following tern events again after a fresh tern inspect`)),
		});
		handle.cleanups.push(() => tern.close());
		await tern.ready;
		for (const rec of saved) {
			if (rec.state === "blocked" || rec.state === "recovery") { pending.set(rec.runId, rec); continue; }
			// The loop died around next --claim, whose kata claim may outlive it and still land: only a human can say it's over.
			if (rec.state === "claiming") { block(rec, `the loop stopped while claiming ${rec.id}; the claim may exist, may be half set up, or may still land`); continue; }
			if (rec.state === "claimed" || (rec.state === "launching" && !rec.launch?.started)) { // its tab never opened: omp never ran
				if (rec.tab) await closeTab(rec.tab, rec.id);
				await unreserve(rec);
				continue;
			}
			running.set(rec.runId, rec);
			if (rec.state === "finalizing") { say(`${clock()}  ${blue("↻")} ${roleTag(rec.role)} ${bold(rec.id)}  ${dim("finishing its completion")}`); finalizeRun(rec); continue; }
			// A tab that's there, running or exited (kept open, its status still to be had), is the run's.
			if (rec.state === "launching" && !(rec.tab && tern.block(rec.tab))) { block(rec, rec.tab ? "launch state unknown and its tab is gone" : await unrecordedTab(rec, saved)); continue; }
			if (rec.state === "launching") { rec.state = "running"; rec.notes.push("launch was interrupted: adopted its running tab"); records.save(rec); }
			say(`${clock()}  ${blue("↻")} ${roleTag(rec.role)} ${bold(rec.id)}  ${rec.title}  ${dim("picked up from the last run")}`);
			watchExit(rec);
		}
	}
	// A loop that died between tern new and saving the tab left omp running in a tab no record names. Tabs in this
	// session at the run's worktree that no other record holds are named for the human, never adopted: a session kept
	// open after it failed, or a shell, can sit at the same worktree. Returns the blocked record's reason.
	async function unrecordedTab(rec, saved) {
		const wt = [rec.wt, (() => { try { return realpathSync(rec.wt); } catch { return rec.wt; } })()];
		const others = new Set(saved.filter((r) => r !== rec && r.tab).map((r) => String(r.tab)));
		let tabs;
		try { tabs = (await sessionBlocks()).filter((b) => wt.includes(b.cwd) && !others.has(String(b.id))).map((b) => String(b.id)); } catch (e) {
			return `launch state unknown: no tab was recorded, and tern couldn't be asked for one at ${rec.wt} (${e.message}); its omp may run in a tab of session ${ternSession} there`;
		}
		return tabs.length ? `launch state unknown: no tab was recorded, but tab ${tabs.join(", ")} in session ${ternSession} is at its worktree ${rec.wt}, where its omp may run`
			: `launch state unknown: no tab was recorded and session ${ternSession} has none at its worktree ${rec.wt}`;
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
	const every = (name, fn, period) => repeat(async () => { round(name); try { await fn(); } finally { round(`${name} done`); } }, period);
	every("pause", () => { ownLock(); checkPause(); checkSlots(); }, ms(1000));
	every("window", checkWindow, ms(2000));
	repeat(() => watch().catch((e) => say(red(`watching: ${e.message}`))), 60_000);
	if (sourcePass) repeat(sourcePass, config.source.every * 1000);
	initializing = false;
	rmSync(startErrorFile, { force: true });
	// What the handle offers besides signals: a drain, the pause --pause and --resume write, a tick, and a look inside.
	Object.assign(handle, {
		stop: () => handle.signal("SIGTERM"), // as --stop asks
		pause: () => { atomicWrite(pauseFile, JSON.stringify({ run: runStart })); checkPause(); },
		resume: () => { rmSync(pauseFile, { force: true }); checkPause(); },
		tick,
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
