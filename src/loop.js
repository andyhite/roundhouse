// Works through kata unattended, up to --slots N issues at once (default 8). Each session gets a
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
// src/supervise.js); anyone can run that command the same way. Tabs open in Tern session <name>, created
// by the first launch when missing. What it reports is appended to .git/roundhouse/feed.jsonl (one JSON
// object per line: time, level, issue, text), which the block shows; stdout stays empty. What it shows
// now is saved in loop.lock/board.json for `roundhouse status --json` and the block. The block toasts alerts (feed level
// alert) and issues waiting on you; the notify hook gets every notification as it happens. If Tern can't open a tab while no Tern window is open, it launches
// nothing, counts no infrastructure failure and waits (waitingForWindow in board.json) until a window opens.
// What it knows of Tern (its tabs, the windows) comes from one `tern events` child, with `tern inspect` read
// at startup and whenever that child ends (makeTernView in src/core.js).
// Controls come from the block or another terminal: `roundhouse waiting` and `reply` answer issues waiting
// on you (reply wakes this loop with SIGUSR2); SIGTERM, SIGHUP, Ctrl-C (SIGINT) or `roundhouse --stop`
// drain: no new sessions or hand-offs, a running main check is stopped (it runs again next loop), running
// sessions finish and are finalized, then it exits. `--stop --now` (SIGUSR1), or a second Ctrl-C, detaches:
// it exits now and leaves the sessions running for the next loop. `--pause` stops admission (no sessions,
// hand-offs or repair launch; running ones finish and are finalized) until `--resume`. `--slots N` changes the
// slot count of the running loop: more slots admit work at once; fewer stop or detach nothing, running sessions
// finish and nothing new starts (hand-offs included) until it is under N. It runs the code it started with
// until it is stopped: the hash of its own files at start goes into its lock's owner.json, where `roundhouse tower`
// tells an installed update from it (a restart runs it: the block's Restart, or Stop then Start). The lock is its own only while owner.json carries its
// token: removed by hand or taken over by another loop, it drains with an alert and writes nothing more into loop.lock.
// Each start first probes every distinct omp model selector it will use (with a route, every tier's
// too) and, with route.judge set, starts omp's gateway and asks its judge one tiny judgment; it exits 1, claiming nothing,
// if one fails. With a route, each launch of a role no flag pins asks the judge, through that gateway, how hard the
// issue is and runs that tier's selector (makeRouter in core.js); a failed judgment launches on the role's own model. A role route.roles pins
// to a tier runs that tier's selector with no judgment. Before each admission pass, intake marks every new open issue
// (intake.done) once, giving it a priority if it has none and, with route.judge, checking that it is buildable, not
// oversized and not a duplicate; roundhouse next skips an issue until intake has marked it (see intake below).
//
// Merges aren't the loop's job: the evaluator merges with roundhouse merge. With publish "pr" that merge only submits a
// pull request; the issue waits in merging (no slot) while the loop follows it with gh each round (followPulls). A closed issue whose
// branch isn't in main is reopened for the evaluator. A closed issue whose branch is (a landing) has the open issues
// tied to it checked once against what it delivered, beside admission (checkLandings). After main changes, the loop runs the check at
// that SHA in its pristine .main-check, through roundhouse verify --fresh (src/verify.js), so it takes its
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
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { constants, homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { runCommand } from "./command.js";
import { acquireLock, appendFeed, applyClears, atomicWrite, budgetReason, checkJudges, claimState, clashReason, clearSteps as clearPlan, commandOut, commands, CONFIG, excludeFromGit, finalize, gatewayModels, gatewayProbe, GUARDED, guardedFiles, guardedNamed, intakeKind, intakeOutcome, intakeQuestions, judgeIntake, judgeTier, KATA_EXT, landingPrompt, loggedSpend, MAIN_CHECK, makeChecks, makeCounters, makeFill, makeGateway, makeJudge, makeLandings, makeRecords, makeRouter, makeTernView, mins, normalizeShow, ompPrint, ompProbe, ompSessionsDir, outcomeOf, paneless, parseArgs, pidAlive, PR_FIELDS, pruneBudgets, prState, precheckDir, probeModels, publishedWork, selectorListed, userConfigFile, readBudgets, readCi, readJson, readLanding, readConfig, readModelRoles, readReported, releaseLock, resolveModel, resolveModels, retry, retryLabel, routableRoles, routeRoles, selectorRole, runEnvFile, runUsage, sessionAlert, snapshot, stepLines, submittedWork, tabName, tell, toolHash, usage, verifyDir, verifyState, WORKING, localTime, usageLimitOf } from "./core.js";
import { nextRun } from "./next.js";
import { lockf } from "./verify.js";

// ── the module ──────────────────────────────────────────────────────────────────────────────
// startLoop(deps) runs a loop in this process and returns its handle at once. Every effect goes through deps,
// so tests run the loop's decisions in-process with fakes and a fake clock (test/loop-harness.js); run as a script
// (bin/roundhouse's child), the bottom of this file passes the real ones and wires the process's signals.
//   argv: its arguments as after `roundhouse` (run --session <name> [--slots N] …); cwd: where it was started;
//   env: its environment, which every command it runs gets;
//   run(cmd, opts): every command it runs and waits for (git, kata, tern, omp, roundhouse verify, the
//     project lock, cache copies), with runCommand's options and result;
//   spawn(cmd, opts): what it starts and doesn't wait for, or waits for as long as a session runs (the notify hook,
//     caffeinate, the gateway, `tern events`, each session's `tern wait`), as Bun.spawn;
//   clock: { now, setTimeout, clearTimeout, setInterval, clearInterval, sleep }; pid: the pid its lock names;
//   flock(file): verify's lockf (asks once, without waiting: { code: 0, release } once it is ours, 75 while another
//     holds it), for the machine's startup lock;
//   exit(code): called once when it ends, after its cleanup (the script's process exits with that code);
//   stdout(text), stderr(text): what it prints, only at startup (the rest goes to the feed); console's by default.
// The handle: exited (a promise of that code), ready (settles once startup is done or failed), signal(name)
// (SIGTERM/SIGHUP drain, SIGINT interrupts, SIGUSR1 detaches, SIGUSR2 is a reply), stop() (drain), pause(),
// resume(), tick(), state() (what it holds now) and cleanup() (what an exit releases: the lock, start-error.json).
export const realClock = { now: Date.now, setTimeout, clearTimeout, setInterval, clearInterval, sleep: (n) => Bun.sleep(n) };
export function startLoop({ argv, cwd = process.cwd(), env = process.env, run = runCommand, spawn = Bun.spawn, clock = realClock, pid = process.pid, flock = lockf, exit = (code) => process.exit(code), stdout = console.log, stderr = console.error }) {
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
	handle.ready = loop({ argv, cwd, env, run, spawn, clock, pid, flock, stdout, stderr }, handle).catch((e) => {
		if (e === STOPPED) return;
		handle.error = e;
		stderr(e);
		handle.end(1);
	});
	return handle;
}
const STOPPED = Symbol("stopped"); // what a startup exit throws, so nothing after it runs (process.exit doesn't return)

async function loop({ argv, cwd, env, run: exec, spawn, clock: time, pid, flock, stdout, stderr }, handle) {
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
	const tool = resolve(import.meta.dir, "..");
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
	function feed(lines, level) {
		if (gone()) return;
		const text = lines.join("\n"), plain = text.replace(/\x1b\[\d+m/g, "");
		const colour = /\x1b\[(3[1-6])m/.exec(text)?.[1];
		const known = started ? new Set([...running.values(), ...pending.values(), ...finished, ...waiting].map((r) => r.id ?? r.short_id).concat([...clashes.keys()])) : new Set();
		// Capped: a reader skips a feed line over 64 KiB, and a command's error can be any size.
		const entry = { time: new Date(time.now()).toISOString(), level: level ?? ({ 31: "error", 33: "warn", 32: "ok" }[colour] ?? "info"), issue: plain.match(/[\w-]+/g)?.find((w) => known.has(w)) ?? null, text: clip(plain.trim(), 8000) };
		try { appendFeed(feedFile, entry); } catch {} // bounded, and readable after a torn line (core appendFeed)
		if (started) saveBoard();
	}
	const say = (...lines) => void (lines.length && feed(lines));
	let hookFailed = false; // the notify hook's first failure is reported; later ones would only repeat it
	// Notifications go only to the user's notify hook: Tern toasts what the user sees (alerts in the feed, the
	// board's issues waiting on you).
	function notify(text) {
		if (gone() || !config.notify) return;
		const failed = (why) => {
			if (hookFailed) return;
			hookFailed = true;
			say(yellow(`${clock()}  The notify command failed (${why}); the loop goes on, and further failures aren't reported.`));
		};
		// The message is $1, an argument of its own: it never becomes shell text.
		try {
			spawn(["sh", "-c", config.notify, "roundhouse-notify", clip(text, 2000)], { cwd: root, stdin: "ignore", stdout: "ignore", stderr: "ignore" }) // an argv too long throws E2BIG
				.exited.then((code) => code && failed(`exit ${code}`), (e) => failed(e.message));
		} catch (e) {
			failed(e.message);
		}
	}
	function alert(text) {
		feed([text], "alert");
		notify(text);
	}
	// Every fail() is at startup. Its message is also saved in start-error.json for `status --json` (the Tern
	// block shows it on a stopped project), until a loop gets through startup or a running one exits.
	function fail(text) {
		if (args.session) feed([text], "error");
		stderr(text);
		if (!(args.stop || args.pause || args.resume || control)) saveStartError(text);
		quit(1);
	}
	function saveStartError(text) { try { atomicWrite(startErrorFile, JSON.stringify({ at: time.now(), error: text })); } catch {} }

	// ── commands ────────────────────────────────────────────────────────────────────────────────
	// Short controls have a deadline (runCommand's default); project checks and cache copies pass timeout: 0.
	// Once the loop has exited a command never settles: what was waiting on it ends with the loop.
	const run = (cmd, opts = {}) => (gone() ? new Promise(() => {}) : exec(cmd, { cwd: root, env, ...opts }));
	// A failure's text (core commandOut) is its last 2000 characters (where a command says what went wrong): it goes on into
	// the feed, run records and the notify hook's argv, worded as roundhouse reply and --dry-run word it.
	const { must, kata } = commands(run);
	// roundhouse next (src/next.js) in this process, its kata calls through run, failing as must does.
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
	const escalate = (id, message) => kataDo(["label", "add", id, "needs-human", "--comment", message], "roundhouse");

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
		if (owner?.protocol !== 2 || !pidAlive(owner.pid)) fail("No loop is running.");
		if (args.stop) {
			// It can exit between pidAlive and the signal: say so, not a stack.
			try { process.kill(owner.pid, args.now ? "SIGUSR1" : "SIGTERM"); } catch (e) { fail(e.code === "ESRCH" ? "The loop exited meanwhile." : `Couldn't signal loop ${owner.pid}: ${e.message}`); }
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

	const { config, sources } = (() => { try { return readConfig(root, env); } catch (e) { return fail(e.message); } })();
	const models = resolveModels(args, config.model); // read once: a running loop never switches models
	// Without route.judge, the startup probe and every judge call run omp -p through core.js's ompPrint on this loop's run.
	const routeFor = config.route ? routeRoles(config.route) : {}; // each role: "auto" or its pinned tier
	const subagentTier = config.route?.subagents ?? null; // route.subagents: sessions' subagents run on this tier's selector (omp/one-shot.js)
	const pinned = config.route ? routableRoles(args).filter((role) => routeFor[role] !== "auto") : []; // launch on their tier, no judgment
	const routed = config.route ? routableRoles(args).filter((role) => routeFor[role] === "auto") : []; // the roles a judgment picks the model for
	let router = null; // (state, rounds) → { tier, tierP, model } | null, once startup has seen the judge answer
	let judge = null; // askModel's calls (clashes, agents' questions): route.judge through the gateway if it is set, else omp -p
	let gateway = null; // route.judge's `omp auth-gateway stdio` child: routing's judgments and intake's
	const wtDir = resolve(root, config.worktrees);
	const runStart = time.now();
	// The count `roundhouse --slots N` asked this run for, else null.
	const slotsAsked = () => { try { const v = readJson(slotsFile, null); return v?.run === runStart && Number.isSafeInteger(v.slots) && v.slots >= 1 ? v.slots : null; } catch { return null; } };
	const usd = (n) => `$${n.toFixed(2)}`;
	// roundhouse reply sends SIGUSR2 once it asked for a clear (statusDir/replied) and took needs-human off:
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
	// The startup check below starts omps (the judge's gateway, or without it a probe per model), each a few seconds of CPU alone. Loops
	// started together (Start all, Restart all, Tern starting the kept ones) ran them all at once and timed out long
	// before an answer (seven loops: 35 omps, the gateway up after about 95 s, past the judge's 30 s). So one loop on this
	// machine checks at a time: flock(2) on a file in the state home, which the kernel frees if its holder dies, asked
	// again every 200 ms (lockf -t would block where no signal or fake clock reaches it). The checks' deadlines start
	// once it is this loop's.
	const startupLock = join(env.XDG_STATE_HOME || join(env.HOME || homedir(), ".local/state"), "roundhouse/startup.lock");
	mkdirSync(dirname(startupLock), { recursive: true });
	let startup = await flock(startupLock);
	while (startup.code === 75) {
		await new Promise((r) => after(r, ms(200)));
		startup = await flock(startupLock);
	}
	if (startup.code !== 0) fail(`Couldn't take the startup lock ${startupLock} (lockf exit ${startup.code}${startup.error ? `: ${startup.error}` : ""}). Nothing was claimed.`);
	let releaseStartup = startup.release;
	const startupDone = () => { const r = releaseStartup; releaseStartup = null; r?.(); }; // once: its fd number may be reused after
	handle.cleanups.push(startupDone);
	{
		const tiers = routed.length || pinned.length ? Object.fromEntries(Object.entries(config.route.tiers).map(([t, sel]) => [`tier ${t}`, sel]))
			: subagentTier ? { [`tier ${subagentTier}`]: config.route.tiers[subagentTier] } : {};
		const warn = (line) => say(yellow(line));
		// With route.judge set, one `omp auth-gateway stdio` child serves every judgment (routing's and intake's),
		// askModel's questions and the startup probes for the loop's life (it ends with the loop). Before anything is
		// claimed, its omp has to serve judge models and the judge has to answer one tiny judgment. Without it each probe
		// is an omp -p and the judge model (pi/smol) answers askModel through omp -p.
		const s1 = config.route?.judge ? { judge: config.route.judge, gateway: makeGateway({ spawn, env, cwd: tmpdir(), after }) } : null;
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
				if (routed.length) router = makeRouter(config.route, s1.gateway, warn);
				return null;
			} catch (e) { return e.message; }
		})();
		const probe = s1 ? async (model) => {
			const l = await listed;
			if (l.m && selectorListed(l.m, model) === false) throw Object.assign(new Error("is not in the gateway's model list: check its spelling (omp models find <pattern> lists what omp serves)"), { notListed: true });
			await gatewayProbe(s1.gateway, model, { timeoutMs: 60_000 });
		} : (model) => ompProbe(model, 60_000, run);
		const [failed, judgeWhy] = await Promise.all([probeModels({ generator: models.generator, evaluator: models.evaluator, judge: s1 ? null : models.judge, ...tiers }, { exec: probe }), judged]);
		// The file a role's selector came from, for the line that refuses it.
		const fileOf = (source) => source === "user" ? userConfigFile(env) : source === "project" ? join(root, CONFIG) : "the defaults";
		const from = (role) => role.startsWith("tier ") ? fileOf(sources.route) : args[`${role}Model`] ?? args.model ? "the command line" : fileOf(sources.model);
		if (failed.length || judgeWhy) fail([...(judgeWhy ? [`Routing judge ${config.route.judge} failed its startup judgment: ${judgeWhy}`] : []),
			...failed.map((f) => f.notListed ? `Model ${f.selector} (${f.roles.map((r) => `${r}, from ${from(r)}`).join("; ")}) ${f.why}`
				: `Model ${f.selector} (${f.roles.join(", ")}) failed its startup probe: ${f.why}`)].join("\n")
			+ "\nNothing was claimed. Fix the model flags, or model or route in .roundhouse.json or the user config, then start again.");
		judge = makeJudge(models.judge, warn, (prompt, timeoutMs, model) => ompPrint(prompt, timeoutMs, model, run), s1);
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
				const seen = !draining && !checkPause() ? await intake().catch((e) => { say(red(`${clock()}  intake: ${e.message}`)); return null; }) : null;
				checkSlots();
				clashes.clear(); // this fill says again what still waits
				releaseHolds();
				await checkLock();
				await fill();
				if (!draining) await refreshQueue(seen && `${seen} ${ids().join(" ")}`);
			} finally { admitting--; saveBoard(); detachIfAsked(); finishIfDone(); } // the board follows what this admission settled, not its last say()
		} finally { round("admit done"); }
	}

	// ── worktrees ───────────────────────────────────────────────────────────────────────────────
	// Shared paths (config shared, globs allowed) stay in the main checkout and are symlinked into every
	// worktree. They, the kata extension link and a worktrees folder inside the repo stay out of git
	// status via info/exclude. A missing shared path is left for whoever creates it, file or folder:
	// its link dangles until then and is relinked on each launch. The one exception is .evidence, the
	// folder the session prompt writes to: it's created in the main checkout when missing, because a
	// worktree can't create a folder through a dangling link (mkdir -p fails on it).
	const glob = (p) => /[*?[]/.test(p);
	// Globs are expanded at each launch: a match created after the loop started is linked too.
	const shared = () => config.shared.flatMap((p) => (glob(p) ? [...new Bun.Glob(p).scanSync({ cwd: root, onlyFiles: false, dot: true })] : [p]));
	{
		const inRepo = relative(root, wtDir);
		excludeFromGit(common, [...config.shared, KATA_EXT, ...(inRepo.startsWith("..") ? [] : [inRepo])]);
	}
	// Build caches (config caches) cloned (APFS, no extra disk) into a new worktree, only from a source
	// proven idle: the loop's main check when it isn't running, else the main checkout when nothing
	// matching config busy runs. Otherwise the worktree builds from scratch. A copy goes to <cache>.partial and is
	// renamed into place once whole, so a cache is never half a copy; a .partial left by a loop killed mid-copy is
	// removed and its cache copied again, even into a worktree that already exists (fresh: one just made).
	const mainCheck = join(wtDir, ".main-check");
	let checking = false, checkingSha = null, seeding = 0, stopCheck = null, movedTo = null; // stopCheck: aborts the running main check; movedTo: main's tip that superseded it
	async function idleSource(dir) {
		if (dir === mainCheck) return !checking;
		if (!config.busy) return false; // nothing says what a build looks like: never assume it's idle
		return (await run(["pgrep", "-f", config.busy])).code === 1; // 1 = nothing found; anything else is unknown
	}
	async function seedCaches(wt, fresh) {
		seeding++;
		try {
			for (const cache of config.caches) {
				const to = resolve(wt, cache), partial = `${to}.partial`; // resolve: a trailing slash would put .partial inside it
				const torn = existsSync(partial);
				if (torn) rmSync(partial, { recursive: true, force: true });
				if (existsSync(to) || !(fresh || torn)) continue;
				let from = null;
				for (const dir of [mainCheck, root]) {
					const path = resolve(dir, cache);
					if (path !== to && existsSync(path) && (await idleSource(dir))) { from = path; break; }
				}
				if (!from) continue;
				mkdirSync(dirname(to), { recursive: true });
				const r = await run(["cp", "-c", "-R", from, partial], { timeout: 0 }); // size has no short deadline
				if (r.code) rmSync(partial, { recursive: true, force: true }); // build from scratch
				else renameSync(partial, to);
			}
		} finally { seeding--; }
	}
	function linkShared(wt) {
		for (const path of shared()) { // a dangling link (its target removed) fails existsSync but still blocks symlinkSync
			const link = join(wt, path);
			if (path === ".evidence" && !existsSync(join(root, path))) mkdirSync(join(root, path), { recursive: true });
			if (!existsSync(link)) { rmSync(link, { force: true }); mkdirSync(dirname(link), { recursive: true }); symlinkSync(join(root, path), link); } // its parent may be untracked
		}
	}
	async function worktree(id) {
		const wt = join(wtDir, id);
		const fresh = !existsSync(wt);
		if (fresh) {
			await syncMain(); // publish "pr": new work starts from what the remote's main has
			// -f: a folder deleted while still registered makes a plain add refuse ("missing but already
			// registered"). It overrides only that for this path; --detach means no branch is in use anywhere.
			await must(["git", "worktree", "add", "-f", "--detach", wt, "main"]);
		}
		await seedCaches(wt, fresh);
		linkShared(wt);
		// Anything but the expected link is relinked, unless main tracks the path (a project's own copy wins; a change to
		// it on the branch or in the worktree is what guardEvaluator refuses): a regular file or foreign link there is
		// code the generator left for the evaluator to load.
		const ext = join(wt, KATA_EXT), want = join(tool, "omp/kata.js");
		const linked = (() => { try { return lstatSync(ext).isSymbolicLink() && readlinkSync(ext) === want; } catch { return false; } })();
		if (!linked && (await run(["git", "cat-file", "-e", `main:${KATA_EXT}`])).code !== 0) {
			rmSync(ext, { recursive: true, force: true }); mkdirSync(dirname(ext), { recursive: true }); symlinkSync(want, ext);
		}
		return wt;
	}

	// ── main stays green ────────────────────────────────────────────────────────────────────────
	// Checked by SHA, saved in checks.json. Failing: a harness issue, and admission narrows to it.
	async function ensureRepair(detail) {
		const b = checks.state.broken;
		if (!b) return;
		// A deleted repair issue (kata show: issue_not_found) is replaced even for the same SHA: admission
		// narrowed to an issue that no longer exists admits nothing. Any other read failure is left to retry.
		// A closed one on the same SHA (a flaky check the repair session couldn't reproduce, or a hand close)
		// first has the check rerun there: a pass clears broken; a fresh failure (detail given) reopens it.
		// A rerun that ended unknown keeps its result, so needs()'s backoff spaces the next one. Returns the
		// closed issue's id then: admission stays narrowed to it until a rerun decides.
		const prev = checks.state.repair?.issue;
		let status = prev && (await showIssue(prev).then((s) => s.issue.status, (e) => { if (/issue_not_found/.test(e.message)) return "deleted"; throw e; }));
		const same = checks.state.repair?.sha === b.sha;
		if (same && status === "closed") {
			if (detail === undefined) {
				if (checks.state.results[b.sha]?.status !== "unknown") checks.forget(b.sha);
				return prev;
			}
			await kataDo(["reopen", prev], "roundhouse");
			alert(`main still fails the check at ${b.sha.slice(0, 8)}: ${prev} is reopened and the only work admitted.`);
			status = "open";
		} else if (same && status !== "deleted") return;
		const text = detail ?? b.detail; // a round with no fresh failure files with the output checks.json kept
		const body = `The check (\`${b.check ?? `committed in ${CONFIG} at that commit`}\`) fails on main at ${b.sha.slice(0, 12)}:\n\n${text ?? "(details were in the loop's output; run the check on that commit)"}\n\nFix it on a branch and merge it as usual.`;
		if (status === "open") {
			await kataDo(["comment", prev, "-m", body], "roundhouse");
			checks.setRepair(b.sha, prev);
			return;
		}
		// --force-new: kata refuses a title like a closed earlier repair issue's ("Fix main: the check fails at <other sha>");
		// the idempotency key is what keeps one issue per failing SHA.
		const key = `main-fail-${b.sha}${status === "deleted" ? `-after-${prev}` : ""}`; // the old key may still name the deleted issue
		const created = JSON.parse(await must(["kata", "create", `Fix main: the check fails at ${b.sha.slice(0, 8)}`, "--label", "harness", "--priority", "0", "--body", body, "--idempotency-key", key, "--force-new", "--json"], as("roundhouse")));
		checks.setRepair(b.sha, created.issue.short_id);
		alert(`main fails the check at ${b.sha.slice(0, 8)}: ${created.issue.short_id} is the only work admitted.`);
	}
	// A failing main check's whole output goes to .git/roundhouse/main-fail-<sha>.log; the repair issue gets that
	// path and a short tail. Check output is untrusted text (it can print env values, or text written to steer an
	// agent), and kata is shared with everyone the daemon serves: a tail is enough to start from.
	function mainFailDetail(sha, output) {
		const tail = output.split("\n").filter((l) => !/^ok\s/.test(l)).join("\n").trim().split("\n").slice(-20).map((l) => l.slice(0, 300)).join("\n");
		const log = join(statusDir, `main-fail-${sha}.log`);
		let where = `Its full output is in ${log}.`;
		try { atomicWrite(log, output); } catch (e) { where = `Its full output couldn't be saved (${e.message}): run the check on that commit.`; }
		return `${where} Its last lines:\n\n\`\`\`\n${tail}\n\`\`\``;
	}
	// The check main is judged by is the one committed at that SHA, never the startup checkout's config.
	async function committedCheck(sha) {
		const r = await run(["git", "show", `${sha}:${CONFIG}`]);
		if (r.code) throw new Error(`${CONFIG} can't be read at ${sha.slice(0, 8)}: ${r.err || r.code}`);
		let check;
		try { check = JSON.parse(r.out)?.check; } catch { throw new Error(`${CONFIG} at ${sha.slice(0, 8)} isn't valid JSON`); }
		if (typeof check !== "string" || !check.trim()) throw new Error(`${CONFIG} at ${sha.slice(0, 8)} has no check command`);
		return check;
	}
	// null when .main-check is a detached, clean checkout of sha (ignored caches don't count), else why not.
	async function mainCheckDrift(sha) {
		const git = (...a) => run(["git", ...a], { cwd: mainCheck });
		const head = await git("rev-parse", "HEAD");
		if (head.code || head.out !== sha) return `its HEAD is ${head.out.slice(0, 8) || "unreadable"}, not ${sha.slice(0, 8)}`;
		if ((await git("symbolic-ref", "-q", "HEAD")).code !== 1) return "its HEAD isn't detached";
		const status = await git("status", "--porcelain");
		if (status.code || status.out) return status.code ? `git status failed: ${status.err}` : "it has uncommitted or untracked files";
		return null;
	}
	// Only the loop's own .main-check is reset: tracked changes dropped, untracked (not ignored) files cleaned,
	// then detached at sha. Ignored build caches stay. Anything that isn't that worktree is left alone.
	async function refreshMainCheck(sha) {
		const fresh = !existsSync(mainCheck);
		if (fresh) await must(["git", "worktree", "add", "-f", "--detach", mainCheck, sha]); // -f: see worktree()
		else {
			const git = (...a) => must(["git", ...a], { cwd: mainCheck });
			const [top, gc] = [await git("rev-parse", "--show-toplevel"), await git("rev-parse", "--path-format=absolute", "--git-common-dir")];
			if (realpathSync(top) !== realpathSync(mainCheck) || realpathSync(gc) !== realpathSync(common)) throw new Error(`${mainCheck} isn't this repository's worktree; left alone`);
			await git("reset", "--hard", "-q");
			await git("clean", "-fdq");
			await git("switch", "--detach", "-q", sha);
		}
		await seedCaches(mainCheck, fresh);
		linkShared(mainCheck); // the check reads shared inputs (fixtures, models' references) like any worktree's
		const drift = await mainCheckDrift(sha);
		if (drift) throw new Error(`${mainCheck} couldn't be made a clean checkout of ${sha.slice(0, 8)}: ${drift}`);
	}
	// A main check this loop didn't start can still be building in .main-check: roundhouse verify runs in a process group
	// of its own, so a loop killed outright (SIGKILL) leaves its check running, and resetting .main-check under it would
	// make it pass or fail spuriously. The live verifies for the main check at .main-check (verifyState: a holder whose
	// pid or guard lives, or a waiting ticket), their pids. Each one ps confirms is a roundhouse verify is sent SIGTERM
	// once, which verify passes on to its check's process group, keeping its slot until that exits. A record whose pid
	// is alive but no longer a roundhouse verify (reused) is stale: skipped.
	const termed = new Set();
	async function earlierChecks() {
		const real = (dir) => { try { return realpathSync(dir); } catch { return dir; } };
		const v = verifyState(verifyDir(common, config.checks, env), config.checks), here = real(mainCheck), live = [];
		for (const r of [...v.holders, ...v.waiting]) {
			if (r.for !== MAIN_CHECK || !r.cwd || real(r.cwd) !== here) continue;
			if (pidAlive(r.pid)) {
				if (!/\broundhouse verify\b/.test((await run(["ps", "-o", "command=", "-p", String(r.pid)])).out)) continue;
				if (!termed.has(r.pid)) { termed.add(r.pid); try { process.kill(r.pid, "SIGTERM"); } catch {} }
			}
			live.push(r.pid);
		}
		return live;
	}
	let checkSoon = false, toldEarlier = "";
	// While a check (or its wait for the verification lock) runs at X, main moving on stops it: X's result no
	// longer says anything about main. Asked on each tick and after each finalize, which call checkMain().
	async function stopIfMainMoved() {
		const sha = checkingSha, stop = stopCheck;
		if (!sha || !stop || stop.signal.aborted) return;
		const tip = await run(["git", "rev-parse", "main"]);
		if (tip.code || tip.out === sha || stop !== stopCheck) return;
		movedTo = tip.out;
		stop.abort();
	}
	// Main passes at sha while a repair issue filed for an earlier SHA is open: with no run on it (no saved run
	// record, no owner) it's closed; a session working on it is left to finish and told.
	async function settleRepair(repair, sha) {
		const shown = await showIssue(repair.issue);
		if (shown.issue.status !== "open") return;
		const { records: saved, unreadable } = records.load();
		const worked = unreadable.length || shown.issue.owner || saved.some((r) => r.id === repair.issue);
		if (worked) {
			await kataDo(["comment", repair.issue, "-m", `Main now passes the check at ${sha.slice(0, 12)}; this issue was filed for ${repair.sha.slice(0, 12)}. Left open for the session working on it.`], "roundhouse");
			return say(dim(`${clock()}  main passes at ${sha.slice(0, 8)}: ${repair.issue} has a session on it, so it stays open (commented)`));
		}
		await kataDo(["close", repair.issue, "--done", "-m", `Main passes the check at ${sha.slice(0, 12)}, after it failed at ${repair.sha.slice(0, 12)}, the commit this issue was filed for.`, "--commit", sha], "roundhouse");
		say(`${clock()}  ${green("✓")} closed ${repair.issue}: main passes the check at ${sha.slice(0, 8)}`);
	}
	async function checkMain() { // a "main" round (fx.rounds): a test waits on one to show no other check ran
		round("main");
		try { await checkMainRound(); } finally { round("main done"); }
	}
	async function checkMainRound() {
		if (checking) return void stopIfMainMoved().catch((e) => say(red(`${clock()}  checking whether main moved: ${e.message}`)));
		if (seeding || draining) return; // a draining loop exits; the next one checks main
		checking = true;
		stopCheck = new AbortController();
		movedTo = null;
		let again = false; // main moved on: check its new tip at once
		// The errors this round says, by once key: a key a round ends without is forgotten, so the same error after
		// a round that went through is said again, while one that repeats each round is said once (feed.jsonl is cut at 1 MiB).
		const erred = new Set();
		const sayErr = (key, text) => { erred.add(key); once(key, text, (t) => say(red(`${clock()}  ${t}`))); };
		try {
			const closedRepair = await ensureRepair();
			const ci = config.publish === "pr"; // CI is the check: the remote main head's status is read, and nothing runs here
			let sha;
			try { sha = ci ? await remoteMain() : await must(["git", "rev-parse", "main"]); } catch (e) { if (!ci) throw e; return void once("ci", e.message, (t) => say(red(`${clock()}  checking main: ${t}`))); }
			// a failed CI is read again each round, so a rerun that passes closes the repair issue
			if (!checks.needs(sha) && !(ci && checks.state.results[sha]?.status === "fail")) return;
			const earlier = ci ? [] : await earlierChecks();
			if (earlier.length) { // nothing recorded: this SHA is checked once they're gone, polled every 2 s
				if (toldEarlier !== String(earlier)) say(yellow(`${clock()}  an earlier main check (roundhouse verify pid ${earlier.join(", ")}) still runs in ${mainCheck}: asked it to stop; checking main at ${sha.slice(0, 8)} waits until it has ended`));
				toldEarlier = String(earlier);
				if (!checkSoon) { checkSoon = true; after(() => { checkSoon = false; void checkMain(); }, ms(2000)); }
				return;
			}
			let status = "unknown", detail, check = null, why = "it couldn't run";
			if (ci) {
				const r = await readMainCI(sha);
				if (r.status === "pending") return; // nothing recorded: read again next round
				if (r.status !== "ok" && checks.state.results[sha]?.status === "fail") return; // its repair issue is filed; only a pass changes that
				({ status, check, detail } = r);
				why = r.why ?? why;
			} else try {
				check = await committedCheck(sha); // missing or invalid is never a pass
				// Always in the pristine .main-check, even if roundhouse merge just ran it: merge's worktree can hold ignored files (node_modules, .env) that a fresh checkout lacks.
				// --fresh: verify shares passes by SHA across worktrees, and merge's would otherwise stand in for this one.
				await refreshMainCheck(sha);
				checkingSha = sha;
				say(dim(`${clock()}  checking main at ${sha.slice(0, 8)}…`));
				// through roundhouse verify: it waits its turn behind sessions' and merges' checks (bounded; a drain's abort kills the wait too)
				const { ROUNDHOUSE_SESSION: _, ...verifyEnv } = env;
				const r = await run([process.execPath, join(tool, "bin/roundhouse"), "verify", "--fresh", "--for", MAIN_CHECK], { cwd: mainCheck, env: verifyEnv, timeout: 0, signal: stopCheck.signal }); // a project build has no short deadline; mainCheck is at sha, so HEAD's check is this one
				// A drain stopped it: record nothing, so the next loop runs it again at this SHA at once.
				if (stopCheck.signal.aborted && (draining || !movedTo)) return say(yellow(`${clock()}  checking main at ${sha.slice(0, 8)} stopped by the drain; the next loop runs it again`));
				// Main moved on: record nothing for this SHA and check the new tip.
				if (stopCheck.signal.aborted) return void (again = true, say(yellow(`${clock()}  checking main at ${sha.slice(0, 8)} stopped because main is now ${movedTo.slice(0, 8)}`)));
				if (!r.code) {
					const drift = await mainCheckDrift(sha);
					if (drift) { why = `it passed but ${drift}`; say(yellow(`${clock()}  the check passed at ${sha.slice(0, 8)} but ${drift}: not recorded as ok; it runs again`)); }
					else { status = "ok"; say(`${clock()}  ${green("✓")} main passes the check at ${sha.slice(0, 8)}`); }
				} else if (r.signal) { why = `it was interrupted (${r.signal})`; say(yellow(`${clock()}  checking main at ${sha.slice(0, 8)} was interrupted (${r.signal}); it runs again`)); }
				else if (/^roundhouse verify: .*nothing ran\b/.test(r.err.split("\n").at(-1))) { why = r.err.split("\n").at(-1).replace(/^roundhouse verify: /, ""); say(yellow(`${clock()}  checking main at ${sha.slice(0, 8)} didn't run: ${why} It runs again.`)); }
				else { status = "fail"; detail = mainFailDetail(sha, [r.out, r.err].join("\n")); }
			} catch (e) {
				why = e.message;
				sayErr("main-run", `checking main: ${e.message}`);
			}
			// A result for a SHA main has left says nothing about main: nothing is recorded, filed or narrowed.
			const tip = ci ? await remoteMain() : await must(["git", "rev-parse", "main"]);
			if (tip !== sha) return void (again = true, say(yellow(`${clock()}  the check at ${sha.slice(0, 8)} ended ${status}, but main is now ${tip.slice(0, 8)}: not recorded; checking ${tip.slice(0, 8)}`)));
			const wasBroken = !!checks.state.broken, repair = checks.state.repair;
			checks.record(sha, status, check, detail);
			if (status === "fail") await ensureRepair(detail);
			else if (status === "unknown" && closedRepair) alert(`the check couldn't be rerun at ${sha.slice(0, 8)} (${why}); ${closedRepair} is closed, so no work is admitted until it reruns in 5 minutes.`);
			else {
				if (status === "ok" && repair?.issue && (repair.sha !== sha || ci)) await settleRepair(repair, sha).catch((e) => sayErr("main-settle", `settling repair issue ${repair.issue}: ${e.message}`)); // CI can pass on a rerun of the commit it failed on
				if (wasBroken && !checks.state.broken) void tick(); // admission opens now, not at the next minute's tick
			}
		} catch (e) {
			sayErr("main-round", `checking main: ${e.message}`);
		} finally {
			for (const k of ["main-run", "main-settle", "main-round"]) if (!erred.has(k)) toldOnce.delete(k);
			checking = false;
			checkingSha = null;
			stopCheck = null;
			if (again) void checkMain();
			finishIfDone();
		}
	}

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
		run, must, kataDo, escalate, records, counters, logFile, retry: { tries: 3, delay: 1000, sleep: time.sleep }, now: time.now, sessions: ompSessionsDir(env),
		show: showIssue,
		// Lane labels and the claim are touched only while work.run still matches this record's token
		// (claimState): a newer worker, even the same actor, is never disturbed. A failed write is
		// forgiven only if a fresh read shows the issue is no longer ours to change.
		clearWorking: async (id, role, token) => {
			const s = await showIssue(id);
			if (claimState(s, role, token) !== "ours") return;
			for (const label of WORKING) {
				if (!s.labels.some((l) => l.label === label)) continue;
				try { await must(["kata", "label", "rm", id, label], as("roundhouse")); } catch (e) {
					const again = await showIssue(id);
					if (claimState(again, role, token) === "ours" && again.labels.some((l) => l.label === label)) throw e;
				}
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
		records.save(rec);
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
	const screenIsLocked = async () => /"CGSSessionScreenIsLocked"=Yes/.test((await run(["ioreg", "-n", "Root", "-d1"])).out);
	async function checkLock() {
		if (!config.holdWhenLocked) return;
		const locked = await screenIsLocked();
		if (locked === lockHeld) return;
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
		// What the session will run: rec.model, the selector it is passed (null: omp's own default role), and the concrete model omp's
		// roles map it to in the worktree, once now so the record (and log.jsonl) keep what ran if the roles change later.
		Object.assign(rec, resolveModel(rec.model, selectorRole(rec.model) === null ? null : await readModelRoles(run, rec.wt))); // a concrete selector needs no roles
		if (draining) return false;
		// omp's ask.timeout bounds the session's question to you (prompts/roundhouse-next.md, Rule 2); the prompt reads
		// ROUNDHOUSE_ASK_TIMEOUT to skip the ask at 0. compaction.methodOrder soft: only the summarizing model sees what
		// omp/one-shot.js's session.compacting adds (the issue, criteria, handoff rule); remote and snapcompact archives
		// would drop it. bash.reapBackground: omp ends the `&` jobs the session's bash tool started when the session ends
		// (omp's default, set here so a user's own config can't turn it off for a managed session). JSON is YAML, which
		// --config overlays are. The overlay is the run's own, so its path names the run.
		const askTimeout = config.ask.timeoutSeconds;
		rec.configFile = join(records.dir, `${rec.runId}.config.yml`);
		atomicWrite(rec.configFile, JSON.stringify({ ask: { timeout: askTimeout }, compaction: { methodOrder: ["soft"] }, bash: { reapBackground: true } }));
		rec.ompFile = join(records.dir, `${rec.runId}.omp.json`);
		rec.stateFile = join(records.dir, `${rec.runId}.state.json`); // omp/one-shot.js reports the session's state there
		rec.inboxFile = join(records.dir, `${rec.runId}.inbox.jsonl`); // and delivers what the loop tells it from here (tell)
		atomicWrite(rec.inboxFile, "");
		// The tab's program: omp with the session's env, set through env. PATH is the tool's bin, so the session's
		// `roundhouse next`/`merge` are this loop's, installed or not, then the loop's own PATH, which already finds omp,
		// kata and bun (its model probe ran omp from it).
		// After a Tern restart (its daemon quit, crashed or the machine rebooted) Tern runs the tab's omp again itself, in
		// the same block: omp's own arguments and `--restore <its session>`, without the `env` before them or the prompt
		// after (tern 0.9.40, .evidence/1g2z). The loop adopts that omp rather than keeping Tern from running it: the session
		// goes on where it stopped, its work and context kept, and exitCode's wait asks the same block again, so the run
		// still has one omp and starts no other. What Tern drops comes back from the overlay's path: the env is saved beside
		// it (runEnvFile), and omp/one-shot.js reads it back into an omp that runs without it (restoredEnv).
		const vars = {
			PATH: `${join(tool, "bin")}:${env.PATH ?? ""}`, KATA_AUTHOR: role, ROUNDHOUSE_MANAGED: "1", ROUNDHOUSE_SESSION: rec.session, ROUNDHOUSE_ISSUE: id,
			ROUNDHOUSE_OMP: rec.ompFile, ROUNDHOUSE_STATE: rec.stateFile, ROUNDHOUSE_INBOX: rec.inboxFile, ROUNDHOUSE_ASK_TIMEOUT: String(askTimeout),
			...(subagentTier ? { ROUNDHOUSE_SUBAGENT_MODEL: config.route.tiers[subagentTier] } : {}),
		};
		atomicWrite(runEnvFile(rec.configFile), JSON.stringify(vars));
		const command = ["env", ...Object.entries(vars).map(([k, v]) => `${k}=${v}`),
			"omp", ...(rec.model ? ["--model", rec.model] : []), "--config", rec.configFile, "-e", join(tool, "omp/one-shot.js"), "-e", join(tool, "omp/verify.js"), `/roundhouse-next ${role} ${id}`];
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
		return { role, title: i.title, body: String(i.body ?? "").slice(0, 8000), labels: shown.labels.map((l) => l.label ?? l), priority: i.priority ?? null, rounds: counters.state.rounds[i.short_id] ?? 0, ...(diff !== undefined ? { diff } : {}) };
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
			say(red(`${clock()}  finalizing ${rec.id}: ${e.message}`));
			if (e.ambiguous) block(rec, `a command timed out and may have taken effect, so finalizing stopped instead of repeating it: ${e.message}`);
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
			: r.labels.includes("needs-human") ? yellow("⚑ needs you")
			: r.labels.includes("needs-work") ? magenta("↺ needs work")
			: r.labels.includes("needs-review") ? blue("→ review")
			: dim("… unfinished");
		return [`${clock()}  ${outcome.padEnd(13)} ${roleTag(r.role)} ${bold(r.id)}  ${dim(mins(Date.parse(r.end) - Date.parse(r.start)))}  ${dim(r.labels.join(", "))}`,
			...r.notes.map((n) => `       ${dim("·")} ${n}`)];
	}

	// ── admission ───────────────────────────────────────────────────────────────────────────────
	const toldClash = new Set(), clashCache = new Map(), clashes = new Map(); // clashes: id -> {with, why, title, withTitle} from the latest fill
	const toldSkip = new Map(); // id -> the admission failure the feed last reported for it, so one that repeats each pass is said once
	// What the loop would pick next, in order (next --queue: the order its picks come in), after each fill, for
	// board.json's queue and the block's Queue tab. null until read, or when the last read failed (said once per run of failures).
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
	// code on main. It's finalized here instead: closed when every acceptance entry is, else needs-human naming
	// the open ones. One whose branch head roundhouse merge submitted as a pull request goes to merging instead
	// (followPulls). Returns whether it was settled (the claim then goes back through unreserve).
	async function settlePublished(id) {
		const shown = await showIssue(id);
		const branch = shown.issue.metadata?.["work.branch"];
		const pub = await publishedWork(statusDir, branch, run);
		if (!pub) {
			const sub = await submittedHead(branch);
			if (!sub) return false;
			await adoptMerging(id, shown.labels.map((l) => l.label), sub);
			void followPulls();
			return true;
		}
		const open = shown.children.filter((c) => c.status !== "closed").map((c) => c.short_id);
		const { was } = pub;
		if (open.length) {
			const why = `${was}, but acceptance ${open.join(", ")} ${open.length === 1 ? "is" : "are"} still open`;
			await escalate(id, `roundhouse: ${why}. No evaluator is launched to re-verify a commit main already has. Close what is met and then the issue, or label it needs-work with what is missing, then reply.`);
			say(`${clock()}  ${yellow("⚑")} ${bold(id)}  ${why}: needs you`);
		} else {
			await kataDo(["close", id, "--done", "--commit", pub.sha, "-m", `roundhouse: ${was} and every acceptance entry is closed, so it's closed instead of launching another evaluator.`], "roundhouse");
			if (landings.add(id, pub.sha)) void checkLandings();
			for (const lane of ["needs-review", "needs-work"]) if (shown.labels.some((l) => l.label === lane)) await kataDo(["label", "rm", id, lane], "roundhouse"); // a closed issue is in no lane
			say(`${clock()}  ${green("✓")} ${bold(id)}  ${was}: closed without another evaluator`);
		}
		return true;
	}

	// ── pull requests (publish "pr") ────────────────────────────────────────────────────────────
	// An evaluator's roundhouse merge in a publish "pr" project submits a pull request (its record's push "submitted",
	// src/merge.js) and leaves the issue open. The issue then waits labelled merging, which roundhouse next never picks:
	// no slot, no session. Each round (followPulls: every tick and after each finalize) the loop reads each merging
	// issue's pull request with gh (prState) and acts on it: merged lands it as a local publish would (landPull);
	// failed checks send it back for work (needs-work) and count a failed round toward limits.rounds; a conflict, or
	// behind a main it must be up to date with, sends it back to be rebased, uncounted; closed unmerged asks you
	// (needs-human); waiting for a required approval stays merging and files nothing, the feed and notify hook told once
	// (the record's notified). An issue for review that isn't claimed and whose branch head is a submitted record's is
	// put in merging here and before an evaluator would be planned (settlePublished), so a restart needs only kata and
	// the records. A failure to read or act is said once per issue and tried again the next round; the board shows each
	// merging issue with its pull request's state (merging).
	const merging = new Map(); // id -> { id, title, pr: { number, url }, state, approvers, since }
	const prWarned = new Map(); // id -> the failure the feed last said for it
	let followingPulls = false;
	const prWords = (pub) => `pull request #${pub.pr.number}${pub.pr.url ? ` (${pub.pr.url})` : ""}`;
	const saveRecord = (pub, change) => { const { file, ...rec } = pub; atomicWrite(file, JSON.stringify({ ...rec, ...change })); };
	const labelOf = (l) => l?.label ?? l;
	// branch's submitted record, while it is for the branch's head: newer commits are work an evaluator hasn't checked
	async function submittedHead(branch) {
		const sub = submittedWork(statusDir, branch);
		return sub && (await run(["git", "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).out === sub.sha ? sub : null;
	}
	async function adoptMerging(id, labels, pub) {
		if (!labels.includes("merging")) await kataDo(["label", "add", id, "merging"], "roundhouse");
		for (const lane of ["needs-review", "needs-work"]) if (labels.includes(lane)) await kataDo(["label", "rm", id, lane], "roundhouse");
		say(`${clock()}  ${blue("⇡")} ${bold(id)}  ${pub.branch} submitted as ${prWords(pub)}: merging, in no slot, until it merges`);
	}
	async function followPulls() {
		if (followingPulls || draining || gone()) return;
		followingPulls = true;
		round("merging");
		try {
			const open = await kata("list", "--status", "open", "--limit", "0");
			prWarned.delete("");
			const seen = new Set();
			for (const i of open.issues ?? open) {
				const id = i.short_id, labels = i.labels ?? [], branch = i.metadata?.["work.branch"];
				const tracked = labels.includes("merging");
				if (!tracked && !(labels.includes("needs-review") && !i.owner && !labels.some((l) => WORKING.includes(l) || l === "needs-human"))) continue;
				let pub = null;
				try {
					if (tracked) pub = submittedWork(statusDir, branch);
					else if ((pub = await submittedHead(branch))) await adoptMerging(id, labels, pub);
					else continue;
					seen.add(id);
					if (!pub) throw new Error(`no submitted pull request is recorded for ${branch ?? "its work.branch"} (${join(statusDir, "published")})`);
					await followPull(i, pub);
					prWarned.delete(id);
				} catch (e) {
					merging.set(id, { ...(merging.get(id) ?? { id, title: i.title ?? id, pr: pub ? { number: pub.pr.number, url: pub.pr.url ?? null } : null, approvers: null, since: null }), state: `not followed: ${e.message}` });
					if (prWarned.get(id) !== e.message) say(red(`${clock()}  ✗ ${bold(id)}  merging: ${e.message}; tried again next round`));
					prWarned.set(id, e.message);
				}
			}
			for (const id of merging.keys()) if (!seen.has(id)) merging.delete(id);
		} catch (e) {
			if (prWarned.get("") !== e.message) say(red(`${clock()}  merging: ${e.message}; tried again next round`));
			prWarned.set("", e.message);
		} finally { followingPulls = false; saveBoard(); round("merging done"); finishIfDone(); }
	}
	async function followPull(i, pub) {
		const id = i.short_id, n = pub.pr.number, labels = i.labels ?? [];
		const out = await must(["gh", "pr", "view", String(n), "--json", PR_FIELDS], { env: { ...env, GH_PROMPT_DISABLED: "1" } });
		let st;
		try { st = prState(JSON.parse(out)); } catch { throw new Error(`gh pr view ${n} printed no JSON: ${clip(out, 200)}`); }
		merging.set(id, { id, title: i.title ?? id, pr: { number: n, url: pub.pr.url ?? null }, state: st.text, approvers: st.approvers ?? null, since: Date.parse(pub.at) || null });
		if (st.kind === "pending") return;
		if (st.kind === "review") {
			if (pub.notified === "review") return;
			const who = st.approvers.length ? st.approvers.join(", ") : "anyone allowed to approve pull requests in the repository";
			say(`${clock()}  ${yellow("⏸")} ${bold(id)}  ${prWords(pub)} is ${st.text}: ${who} can approve it, and it merges once approved`);
			notify(`${id} waits for review: ${prWords(pub)}; ${who} can approve it.`);
			return saveRecord(pub, { notified: "review" });
		}
		if (st.kind === "merged") return landPull(i, pub);
		// back to work: the lane first, so the issue is never in none; the record last, so a retry finds it again
		const back = async (lane, why) => {
			if (!labels.includes(lane)) lane === "needs-human" ? await escalate(id, why) : await kataDo(["label", "add", id, lane, "--comment", why], "roundhouse");
			await kataDo(["label", "rm", id, "merging"], "roundhouse");
			saveRecord(pub, { push: "returned", outcome: st.kind });
			merging.delete(id);
		};
		if (st.kind === "closed") {
			await back("needs-human", `roundhouse: ${prWords(pub)} was closed without merging, so ${pub.branch} isn't on main: should it be reworked and submitted again, or should ${id} be closed?`);
			return say(`${clock()}  ${yellow("⚑")} ${bold(id)}  ${prWords(pub)} was closed without merging: needs you`);
		}
		if (st.kind === "conflict") {
			await back("needs-work", `roundhouse: ${prWords(pub)} can't merge: it ${st.text}. Rebase ${pub.branch} onto main, resolve what conflicts, check the work again and hand it off; the evaluator submits it again. This isn't a failed round.`);
			return say(`${clock()}  ${magenta("↺")} ${bold(id)}  ${prWords(pub)} ${st.text}: back to rebase`);
		}
		counters.failedRound(`pr ${n} ${pub.sha}`, id);
		await back("needs-work", `roundhouse: ${prWords(pub)} can't merge: its checks failed.\n${st.checks.map((c) => `- ${c.name}${c.url ? `: ${c.url}` : ""}`).join("\n")}\nFix them on ${pub.branch} and hand it off; the evaluator submits it again. This counts as a failed round (limits.rounds).`);
		say(`${clock()}  ${magenta("↺")} ${bold(id)}  ${prWords(pub)}: ${st.checks.map((c) => c.name).join(", ")} failed: needs work`);
	}
	// A merged pull request lands as a local publish does: main fetched and fast-forwarded, the acceptance entries (the
	// evaluator verified each) and the issue closed with the pull request as evidence, the worktree and branch removed
	// once main has them, and the landing's tied issues checked (checkLandings).
	async function landPull(i, pub) {
		const id = i.short_id, url = pub.pr.url ? ["--pr", pub.pr.url] : [];
		const { remote, tip } = await fetchMain();
		if ((await run(["git", "merge-base", "--is-ancestor", pub.sha, tip])).code !== 0) throw new Error(`${prWords(pub)} merged, but ${remote}'s main (${tip.slice(0, 8)}) doesn't contain ${pub.sha.slice(0, 8)}`);
		await fastForward(tip);
		const shown = await showIssue(id);
		for (const c of shown.children.filter((c) => c.status !== "closed" && (c.labels ?? []).some((l) => labelOf(l) === "acceptance")))
			await kataDo(["close", c.short_id, "--done", "--commit", pub.sha, ...url, "-m", `roundhouse: the evaluator verified this at ${pub.sha}, and ${prWords(pub)} merged it into main.`], "roundhouse");
		await kataDo(["close", id, "--done", "--commit", pub.sha, ...url, "-m", `roundhouse: ${prWords(pub)} merged ${pub.branch} at ${pub.sha} into main (${tip.slice(0, 12)}), so it's closed.`], "roundhouse");
		for (const l of ["merging", "needs-review", "needs-work"]) if (shown.labels.some((x) => x.label === l)) await kataDo(["label", "rm", id, l], "roundhouse"); // a closed issue is in no lane
		saveRecord(pub, { push: "merged", merged: tip });
		merging.delete(id);
		const notes = [];
		const wt = join(wtDir, id);
		if (existsSync(wt) && ![...running.values(), ...pending.values()].some((r) => r.id === id)) {
			const kept = (await run(["git", "merge-base", "--is-ancestor", "HEAD", "main"], { cwd: wt })).code || (await run(["git", "worktree", "remove", wt])).code;
			notes.push(kept ? `kept ${wt}` : `removed ${wt}`);
		}
		if (!(await run(["git", "branch", "-d", pub.branch])).code) notes.push(`deleted ${pub.branch}`);
		if (landings.add(id, pub.sha)) void checkLandings();
		say(green(`${clock()}  ✓ ${bold(id)}  ${prWords(pub)} merged: main is at ${tip.slice(0, 8)} and ${id} is closed${notes.length ? `; ${notes.join(", ")}` : ""}`));
	}
	// main to tip, fast-forward only: where it's checked out (a clean checkout only, as roundhouse merge asks), else the ref
	// alone, compare-and-swap. Never switches a checkout's branch.
	async function fastForward(tip) {
		if ((await run(["git", "merge-base", "--is-ancestor", tip, "main"])).code === 0) return; // main has it
		const at = (await must(["git", "worktree", "list", "--porcelain"])).split("\n\n").find((b) => b.split("\n").includes("branch refs/heads/main"))?.match(/^worktree (.+)$/m)?.[1];
		if (at) {
			if (await must(["git", "status", "--porcelain"], { cwd: at })) throw new Error(`${at} has main checked out with uncommitted changes, so main can't be fast-forwarded to ${tip.slice(0, 8)}`);
			await must(["git", "merge", "--ff-only", "--quiet", tip], { cwd: at });
		} else await must(["git", "update-ref", "-m", "roundhouse: pull request merged", "refs/heads/main", tip, await must(["git", "rev-parse", "--verify", "refs/heads/main"])]);
	}

	// ── local main follows the remote's (publish "pr") ──────────────────────────────────────────
	// With "pr" GitHub merges, so main moves on the remote and local main goes stale. Each round (tick) and before a
	// worktree is made, the remote's main is fetched and local main fast-forwarded to it (fastForward, as landing a
	// merged pull request does). Local main with commits the remote lacks is never forced: a notice, once per pair.
	const toldOnce = new Map(); // key -> the text last said under it: what repeats each round is said once
	const once = (key, text, tell = (t) => say(yellow(`${clock()}  ${t}`))) => { if (toldOnce.get(key) === text) return; toldOnce.set(key, text); tell(text); };
	const mainRemote = async () => (await run(["git", "config", "branch.main.remote"])).out || "origin";
	async function fetchMain() {
		const remote = await mainRemote();
		await must(["git", "fetch", "--quiet", remote, "main"], { env: { ...env, GIT_TERMINAL_PROMPT: "0" }, timeout: 60_000 });
		return { remote, tip: await must(["git", "rev-parse", "--verify", `refs/remotes/${remote}/main`]) };
	}
	// the remote main head as last fetched: what a "pr" project's main check reads CI for
	const remoteMain = async () => must(["git", "rev-parse", "--verify", `refs/remotes/${await mainRemote()}/main`]);
	let syncing = null;
	const syncMain = () => (config.publish === "pr" && !draining ? (syncing ??= syncMainNow().finally(() => { syncing = null; })) : Promise.resolve());
	async function syncMainNow() {
		try {
			const { remote, tip } = await fetchMain();
			const main = await must(["git", "rev-parse", "--verify", "refs/heads/main"]);
			if (main !== tip) {
				if ((await run(["git", "merge-base", "--is-ancestor", main, tip])).code === 0) {
					await fastForward(tip);
					say(dim(`${clock()}  main fast-forwarded to ${remote}'s ${tip.slice(0, 8)} (was ${main.slice(0, 8)})`));
				} else once("ahead", `main (${main.slice(0, 8)}) has commits ${remote}'s main (${tip.slice(0, 8)}) lacks, so it isn't fast-forwarded and nothing is forced: push them or reset main yourself.`, alert);
			}
			toldOnce.delete("sync");
		} catch (e) { once("sync", `syncing main with its remote: ${e.message}`, (t) => say(red(`${clock()}  ${t}`))); }
	}
	// The CI status of main's head sha, as a main check's outcome: { status: ok | fail | pending | unknown, check, detail?, why? }.
	// pending records nothing; none (no status at all) and a failed read are unknown, never fail.
	async function readMainCI(sha) {
		const short = sha.slice(0, 8), check = "CI on GitHub";
		let r;
		try { r = await readCi({ run, cwd: root, env }, sha); } catch (e) { once("ci", e.message, (t) => say(red(`${clock()}  checking main: ${t}`))); return { status: "unknown", check, why: e.message }; }
		toldOnce.delete("ci");
		if (r.kind === "ok") return say(`${clock()}  ${green("✓")} CI passes on main at ${short}`), { status: "ok", check };
		if (r.kind === "pending") return once("pending", `CI on main at ${short} is still running`, (t) => say(dim(`${clock()}  ${t}`))), { status: "pending" };
		if (r.kind === "failed") {
			const list = r.checks.map((c) => `- ${clip(c.name, 200)}${c.url ? `: ${clip(c.url, 300)}` : ""}`).join("\n"); // GitHub's text is untrusted: a name and a link each, bounded
			return { status: "fail", check, detail: `Failing checks:\n${list || r.text}` };
		}
		const why = r.kind === "none" ? `GitHub reports no CI status for main at ${short}` : `${r.text} (${short})`;
		say(yellow(`${clock()}  ${why}: main isn't known to be red or green, read again in 5 minutes`));
		return { status: "unknown", check, why };
	}
	// The generator and the evaluator share a worktree, and what the evaluator loads from it (omp extensions and
	// commands, AGENTS.md) and what its merge trusts (.roundhouse.json) must not be the generator's to write: a branch that
	// changes them (GUARDED), or leaves untracked or ignored files under .omp, gets no evaluator, only a human who reads them.
	async function guardEvaluator(id) {
		const branch = (await showIssue(id)).issue.metadata?.["work.branch"];
		let wt;
		try { wt = await worktree(id); } catch { return true; } // launch reports a worktree it can't open
		const has = branch && !(await run(["git", "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).code;
		// The kata link worktree() just made is expected and ignored; any other path under .omp (one main tracks, edited here, too) is not.
		const files = guardedFiles(
			has ? await must(["git", "diff", "--name-only", `main...${branch}`, "--", ...GUARDED]) : "",
			await must(["git", "status", "--porcelain", "--ignored", "--untracked-files=all", "--", ...GUARDED], { cwd: wt }));
		if (!files.length) return true;
		const list = files.join(", ");
		await escalate(id, `roundhouse: ${branch ?? "the worktree"} changes ${list}. A session that builds the work must not decide what the evaluator loads, follows or trusts, so no evaluator is launched. Read those changes: if they're intended, merge them by hand or remove them and label ${id} needs-review again, then reply.`);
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
		if (why) { // needs-human came off some other way (the kata board, kata label rm): that's the answer
			counters.clearIssue(id);
			say(`${clock()}  ${blue("↩")} ${bold(id)}  ${dim("needs-human was taken off: its retry counters start again")}`);
		}
		return plan(role, id);
	}
	// The model a launch runs, known before the claim, so a launch onto a failing provider waits unclaimed (hold) and
	// opens nothing. Returns the record's starting fields ({ model, tier, tierP }), or false while it's held.
	async function plan(role, id) {
		let p = { model: models[role] }; // unrouted or the judgment failed; null: omp's own default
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
		return p;
	}
	// A running session omp reports retrying (omp/one-shot.js: its provider rate-limits it or is down) or stopped at its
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

	// ── intake ──────────────────────────────────────────────────────────────────────────────────
	// Before each admission pass, every open issue without intake.done goes through intake once (roundhouse next skips it
	// until then; see intakeKind, intakeQuestions and intakeOutcome in core.js): with route.judge, one SystemOne request
	// per issue through the gateway; without it, only a priority for an issue that has none. A failed request leaves the
	// issue for the next pass and skips this pass's other judged issues; it warns once per run of failures. An issue whose
	// author isn't trusted (you, generator, evaluator, roundhouse or config.authors) is held with needs-human, unjudged.
	// Intake never edits a title or body, closes an issue or changes a priority it didn't set. One pass at a time: an
	// admission that finds one running admits without waiting for it. A write that fails for one issue is warned once per
	// issue and leaves it for the next pass; the others still go through.
	let intaking = false, intakeFailing = false;
	const intakeWarned = new Set();
	const trusted = new Set([human, "generator", "evaluator", "roundhouse", ...config.authors]);
	// Returns what it listed (with which schedules have come due, the one change in readiness no edit makes), for
	// refreshQueue; null when another pass is running.
	async function intake() {
		if (intaking) return null;
		intaking = true;
		try {
			const listed = await kata("list", "--status", "open", "--limit", "0");
			pruneBudgets(statusDir, (listed.issues ?? listed).map((i) => i.short_id)); // a closed issue's own budget ends with it
			const now = time.now(), seen = JSON.stringify([listed, (listed.issues ?? listed).filter((i) => i.scheduled_on && Date.parse(i.scheduled_on) <= now).map((i) => i.short_id)]);
			let judgeDown = false;
			for (const i of (listed.issues ?? listed).filter((i) => i.metadata?.["intake.done"] == null)) {
				if (draining || gone()) return seen;
				const id = i.short_id;
				try {
					const kind = intakeKind(i, checks.state.repair?.issue);
					if (kind === "wait") continue;
					if (kind === "exempt") { await kataDo(["meta", "set", id, "intake.done", "exempt"], "roundhouse"); intakeWarned.delete(id); continue; }
					const stranger = !trusted.has(i.author);
					if (judgeDown && !stranger) continue;
					let judged = null;
					if (gateway && !stranger) {
						try {
							judged = await judgeIssue(i);
							intakeFailing = false;
						} catch (e) {
							if (!intakeFailing) say(yellow(`${clock()}  The intake judge ${config.route.judge} failed on ${id} (${e.message}); new issues wait for intake until it answers.`));
							intakeFailing = judgeDown = true;
							continue;
						}
					}
					const o = intakeOutcome(i, judged, config.intake.defaultPriority, stranger);
					if (o.priority != null) {
						await kataDo(["edit", id, "--priority", String(o.priority)], "roundhouse");
						await kataDo(["meta", "set", id, "priority.source", o.source], "roundhouse");
					}
					if (o.related) await kataDo(["edit", id, "--related", o.related], "roundhouse");
					// A loop that ended between the comment and intake.done (a kill) finds its comment here: never post it twice.
					if (o.notes.length && !(await showIssue(id)).comments.some((c) => c.author === "roundhouse" && String(c.body).startsWith("roundhouse intake:"))) await kataDo(["comment", id, "-m", `roundhouse intake: ${o.notes.join("\n\n")}`], "roundhouse");
					if (o.ask) await kataDo(["label", "add", id, "needs-human"], "roundhouse");
					await kataDo(["meta", "set", id, "intake.done", o.ask ? "asked" : "done"], "roundhouse");
					intakeWarned.delete(id);
					say(`${clock()}  intake ${bold(id)}: ${o.feed.join(" · ")}`);
				} catch (e) { // this issue's write failed: the rest still go through intake; it's tried again next pass
					if (!intakeWarned.has(id)) say(red(`${clock()}  intake ${id}: ${e.message}; it waits for the next pass.`));
					intakeWarned.add(id);
				}
			}
			return seen;
		} finally { intaking = false; }
	}
	// The judge's one request for an issue: its text and acceptance children, and up to 5 open, non-acceptance issues
	// kata search finds by its title as duplicate candidates. ponytail: body cut at a fixed length, as routeState's; and
	// kata's lexical search (no embeddings configured) matches every word of the title, so it finds few candidates.
	async function judgeIssue(i) {
		const shown = await showIssue(i.short_id);
		const found = JSON.parse(await must(["kata", "search", "--json", "--status", "open", "--no-label", "acceptance", "--limit", "6", "--", i.title]));
		const candidates = (found.results ?? []).map((r) => r.issue).filter((c) => c?.short_id && c.short_id !== i.short_id && c.short_id !== "none").slice(0, 5);
		const state = {
			title: i.title, body: String(shown.issue.body ?? "").slice(0, 8000),
			acceptance: shown.children.filter((c) => (c.labels ?? []).includes("acceptance")).map((c) => ({ title: c.title, body: String(c.body ?? "").slice(0, 1000) })),
		};
		return judgeIntake(gateway, config.route.judge, state, intakeQuestions({ needsPriority: i.priority == null, candidates }));
	}

	// ── after a landing ─────────────────────────────────────────────────────────────────────────
	// Each landing queued in landings.json (finalize's landing step, settlePublished's close) has the open issues tied to
	// it (tiedTo) checked once against what it delivered: one omp -p request on the evaluator's model (omp's default when
	// none is set) answers, per tied issue, holds, update (its new body or acceptance entries) or done (landingPrompt and
	// readLanding in core.js). An update is applied with kata edit and explained in one comment; holds changes nothing.
	// An issue a session is generating or evaluating now isn't edited under it: the note goes to that session's inbox
	// (tell) and onto the issue as a comment. A done issue is never closed: it asks you (needs-human). An answer that
	// names a guarded path its issue's text didn't (guardedNamed) is neither applied nor passed on. It runs beside
	// admission, never in front of it, one landing at a time, and starts none while draining (a pending one waits for the
	// next loop); only the tied issues themselves aren't admitted while their landing is pending (fill's busy). The feed
	// gets one line per landing: the issues checked and what was done to them, or, when the model or kata failed, the
	// landing and the error; a failed landing isn't tried again.
	let landing = false;
	async function checkLandings() {
		if (landing || initializing || draining || gone()) return;
		landing = true;
		round("landings");
		try {
			for (const l of landings.pending()) {
				if (draining || gone()) break;
				try { await checkLanding(l); } catch (e) {
					l.state = "failed";
					l.error = e.message;
					try { landings.save(); } catch {}
					const handled = Object.keys(l.done);
					say(red(`${clock()}  ${l.id} landed at ${l.sha.slice(0, 8)}, but checking the issues tied to it failed: ${e.message}. It isn't tried again${handled.length ? ` (${handled.join(", ")} handled before it failed)` : ""}: read ${l.tied?.length ? l.tied.join(", ") : "them"} against what landed yourself.`));
				}
			}
		} finally { landing = false; round("landings done"); finishIfDone(); }
	}
	async function checkLanding(l) {
		const shown = await showIssue(l.id);
		if (!l.tied) { l.tied = await tiedTo(shown); landings.save(); }
		const deps = [];
		for (const id of l.tied) deps.push(await showIssue(id));
		const entries = (s) => s.children.filter((c) => (c.labels ?? []).includes("acceptance")).map((c) => ({ id: c.short_id, title: c.title, body: String(c.body ?? "") }));
		const texts = deps.map((s) => ({ id: s.issue.short_id, title: s.issue.title, body: String(s.issue.body ?? ""), acceptance: entries(s) }));
		if (texts.length && !l.plan) {
			l.plan = readLanding(await askLanding(shown, l.sha, texts), texts);
			landings.save();
		}
		const what = `${l.id} (${shown.issue.title}) landed at ${l.sha.slice(0, 12)}`;
		for (const [n, s] of deps.entries()) {
			const id = s.issue.short_id, p = l.plan[id];
			if (l.done[id] || p.verdict === "holds") continue;
			const t = texts[n];
			const named = guardedNamed([t.body, ...t.acceptance.flatMap((e) => [e.title, e.body])].join("\n"), [p.why, p.body ?? "", ...p.entries.flatMap((e) => [e.title ?? "", e.body ?? ""])].join("\n"));
			const proposed = [...(p.body ? [`Its body would become:\n\n${p.body}`] : []), ...p.entries.map((e) => `Acceptance entry ${e.id} would become: ${[e.title, e.body].filter(Boolean).join("\n\n")}`)].join("\n\n");
			const change = p.verdict === "done" ? `it looks to have delivered this issue's work already: ${p.why}` : `what it delivered changes this issue's plan: ${p.why}`;
			const session = [...running.values()].find((r) => r.id === id && r.state === "running");
			if (named.length) l.done[id] = `refused (names ${named.join(", ")})`;
			else if (session || s.labels.some((x) => WORKING.includes(x.label))) {
				const note = `roundhouse: ${what}, and ${change}${proposed ? `\n\n${proposed}` : ""}`;
				const sent = session ? tell(session.inboxFile, note, time.now()) : false;
				await kataDo(["comment", id, "-m", `${note}\n\nA session is working on this issue now, so its text isn't edited under it: ${sent ? "this note went to that session's inbox" : "that session has no inbox this loop can reach, so read this before its handoff"}.`], "roundhouse");
				l.done[id] = "told";
			} else if (p.verdict === "done") {
				await escalate(id, `roundhouse: ${what}, and ${change}\n\nIs this issue done? It stays open: close it if so, or reply with what is left to build.`);
				l.done[id] = "asked";
			} else {
				if (p.body) await kataDo(["edit", id, "--body", p.body], "roundhouse");
				for (const e of p.entries) await kataDo(["edit", e.id, ...(e.title ? ["--title", e.title] : []), ...(e.body ? ["--body", e.body] : [])], "roundhouse");
				const changed = [...(p.body ? ["its body"] : []), ...p.entries.map((e) => `acceptance entry ${e.id}`)].map((c, n) => (n ? c : `${c[0].toUpperCase()}${c.slice(1)}`));
				await kataDo(["comment", id, "-m", `roundhouse: ${what}. ${change[0].toUpperCase()}${change.slice(1)}${/[.!?]$/.test(change) ? "" : "."} ${changed.join(" and ")} ${changed.length === 1 ? "was" : "were"} updated to match.`], "roundhouse");
				l.done[id] = "updated";
			}
			landings.save();
		}
		l.state = "checked";
		landings.save();
		const ids = (pred) => Object.entries(l.done).filter(([, v]) => pred(v)).map(([k, v]) => (v.startsWith("refused") ? `${k} ${v}` : k));
		const [told, asked, refused] = [ids((v) => v === "told"), ids((v) => v === "asked"), ids((v) => v.startsWith("refused"))];
		say(`${clock()}  ${l.id} landed at ${l.sha.slice(0, 8)}: checked ${l.tied.join(", ") || "none (no open issue is tied to it)"} · updated ${ids((v) => v === "updated").join(", ") || "none"}`
			+ (told.length ? ` · told the sessions on ${told.join(", ")}` : "") + (asked.length ? ` · asks you whether ${asked.join(", ")} ${asked.length === 1 ? "is" : "are"} done` : "") + (refused.length ? ` · not applied: ${refused.join(", ")}` : ""));
	}
	// The open issues tied to a landed issue (shown): blocked by it, related to it, under its parent, or naming its id in
	// their own title or body or in an acceptance entry's (the entry stands for the issue it belongs to). Its own entries,
	// acceptance entries, closed issues and other projects' issues are left out. Their ids, sorted.
	async function tiedTo(shown) {
		const id = shown.issue.short_id, me = (end) => end?.short_id === id;
		const project = shown.links.flatMap((l) => [l.from, l.to]).find(me)?.project;
		const ids = new Set();
		for (const l of shown.links) {
			const other = me(l.from) ? l.to : l.from;
			if (other?.project !== project) continue;
			if (l.type === "blocks" && me(l.from)) ids.add(l.to.short_id);
			else if (l.type === "related") ids.add(other.short_id);
			else if (l.type === "parent" && me(l.from)) for (const c of (await showIssue(l.to.short_id)).children) ids.add(c.short_id);
		}
		const names = new RegExp(`(^|[^\\w])${id}($|[^\\w])`);
		const open = await kata("list", "--status", "open", "--limit", "0");
		for (const i of open.issues ?? open) {
			if (!names.test(`${i.title}\n${i.body ?? ""}`)) continue;
			if (!(i.labels ?? []).includes("acceptance")) { ids.add(i.short_id); continue; }
			const parent = (await showIssue(i.short_id)).links.find((l) => l.type === "parent" && l.from.short_id === i.short_id)?.to.short_id;
			if (parent) ids.add(parent);
		}
		for (const c of shown.children) ids.delete(c.short_id);
		ids.delete(id);
		const tied = [];
		for (const t of [...ids].sort()) {
			const s = await showIssue(t);
			if (s.issue.status === "open" && !s.labels.some((x) => x.label === "acceptance")) tied.push(t);
		}
		return tied;
	}
	// The model's answer for a landing (its text, for readLanding): the landed issue with its handoff, its evaluator's
	// last comments and its commits (those whose message names it, as the session prompt asks), and the tied issues.
	async function askLanding(shown, sha, dependents) {
		const i = shown.issue, id = i.short_id, handoff = i.metadata?.["work.handoff"] ?? null;
		const log = await run(["git", "log", "-n", "20", "--stat=120", "--format=%h %s%n%b", "-E", `--grep=(^|[^[:alnum:]])${id}($|[^[:alnum:]])`, sha]);
		const landed = {
			id, title: i.title, commit: sha, body: clip(String(i.body ?? ""), 8000),
			acceptance: shown.children.filter((c) => (c.labels ?? []).includes("acceptance")).map((c) => ({ id: c.short_id, title: c.title, body: clip(String(c.body ?? ""), 2000) })),
			handoff: clip(typeof handoff === "string" ? handoff : JSON.stringify(handoff), 4000),
			evaluatorComments: shown.comments.filter((c) => c.author === "evaluator").slice(-3).map((c) => clip(String(c.body ?? ""), 4000)),
			commits: clip(log.code ? "" : log.out, 12000),
		};
		const prompt = landingPrompt(landed, dependents);
		// ponytail: one request per landing, its argv kept well under ARG_MAX; batch the tied issues if this is ever hit
		if (prompt.length > 400_000) throw new Error(`its ${dependents.length} tied issues are too long for one model request (${prompt.length} characters)`);
		const who = `the model ${models.evaluator ?? "omp's default"}`;
		try { return await ompPrint(prompt, 600_000, models.evaluator, run); } catch (e) { throw new Error(e.timedOut ? `${who} gave no answer within 10 minutes` : `${who} failed: ${e.message}`); }
	}

	// ── waiting on you ──────────────────────────────────────────────────────────────────────────
	// seen: what the last list held, null until one is read. The first list only learns it: a restarted loop doesn't
	// announce or judge again what was already waiting. retriage: those whose triage failed, judged again on each check
	// while they wait (announced once, when they came).
	let waiting = [], seen = null, retriage = new Set(), waitingBusy = false;
	// Runs beside admission, never in front of it: the model can be slow. A "waiting" round (fx.rounds): one done has
	// triaged every issue its list read fresh and every one whose triage failed before.
	async function checkWaiting() {
		if (waitingBusy) return;
		waitingBusy = true;
		round("waiting");
		try {
			const list = await kata("list", "--label", "needs-human", "--status", "open");
			const all = (list.issues ?? list).sort((a, b) => a.created_at.localeCompare(b.created_at));
			const fresh = seen ? all.filter((i) => !seen.has(i.short_id)) : [];
			seen = new Set(all.map((i) => i.short_id));
			retriage = new Set([...retriage].filter((id) => seen.has(id))); // gone from the list: its next arrival is fresh
			const again = all.filter((i) => retriage.has(i.short_id));
			waiting = all;
			const bounced = new Set();
			for (const i of [...again, ...fresh]) {
				let sent = null;
				try { sent = await triage(i); } catch (e) { if (!retriage.has(i.short_id)) say(red(`${clock()}  triage ${i.short_id}: ${e.message}`)); } // said once, not on every retry
				if (sent === null) retriage.add(i.short_id);
				else retriage.delete(i.short_id);
				if (sent) bounced.add(i.short_id);
			}
			waiting = all.filter((i) => !bounced.has(i.short_id));
			const news = fresh.filter((i) => !bounced.has(i.short_id));
			if (news.length) {
				say(...news.map((i) => `${clock()}  ${yellow("⚑")} ${bold(i.short_id)}  ${i.title}${i.metadata?.["work.attention_msg"] ? dim(` · ${i.metadata["work.attention_msg"]}`) : ""}`),
					dim(`       The Roundhouse block lists them and takes your reply; so do roundhouse waiting and roundhouse reply <id>.`));
				notify(news.length === 1 ? `${news[0].short_id} needs you: ${news[0].title}` : `${news.length} issues need you.`);
			}
		} catch (e) {
			say(red(`${clock()}  waiting list: ${e.message}`));
		} finally { waitingBusy = false; round("waiting done"); }
	}

	// A question /roundhouse-next's decision rule lets the agent answer goes back to it instead of to you: the model
	// has to find it technical (≥ 0.8) and none of your kinds of decision (all < 0.5). Once per question. Only a
	// needs-human a loop session (generator or evaluator) added is judged, on that session's own comment: one anyone
	// else added (you, to park an issue, or another person on a shared kata) is a hold no model argues away.
	const humanKinds = {
		product: "Is this about what the product should do, its UI wording or copy, or what is in or out of scope?",
		money: "Does this involve spending money, signing up for a service, or a personal account, login or credential?",
		physical: "Does a person need to physically do or approve something at the computer?",
		contract: "Does it say an acceptance entry or the spec itself looks wrong?",
		review: "Is it asking the owner to read a finished result and sign it off?",
	};
	async function triage(issue) {
		if ((issue.labels ?? []).includes("spike")) return false;
		const { comments, labels } = await showIssue(issue.short_id);
		const by = labels.find((l) => l.label === "needs-human")?.author;
		if (by !== "generator" && by !== "evaluator") return false;
		const since = comments.slice(comments.findLastIndex((c) => c.author === human) + 1);
		const question = since.findLast((c) => c.author === by);
		if (!question || since.some((c) => c.author === "roundhouse")) return false;
		const questions = { technical: "Is this an engineering choice: code structure, which library or API, issue tracking, dependencies between tasks, or how to test?", ...humanKinds };
		const a = await judge({ "question from a coding agent": question.body.slice(-8000) }, questions);
		if (!a) return null; // the judge didn't answer: a failed triage, which checkWaiting runs again
		const yours = Math.max(...Object.keys(humanKinds).map((k) => a[k]));
		if (a.technical < 0.8 || yours >= 0.5) return false;
		await must(["kata", "label", "rm", issue.short_id, "needs-human", "--comment",
			`roundhouse: this looks like a decision /roundhouse-next's decision rule lets you make (technical ${a.technical.toFixed(2)}, ${human}'s kind ${yours.toFixed(2)}). Decide it, say what you decided and why, and carry on. If it really is ${human}'s call, add needs-human again and say which kind: product, copy or scope, money, accounts or credentials, a wrong acceptance entry, or a step at the computer.`], as("roundhouse"));
		say(`${clock()}  ${blue("↩")} ${bold(issue.short_id)}  ${dim("question sent back to the agent: it's the agent's to decide")}`);
		return true;
	}
	function listWaiting() {
		if (!waiting.length) return say(dim("Nothing is waiting on you."));
		say(bold("Waiting on you:"), ...waiting.map((i) => `  ${bold(i.short_id)}  ${i.title}${i.metadata?.["work.attention_msg"] ? `\n       ${dim(i.metadata["work.attention_msg"])}` : ""}`));
	}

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
			checking: checkingSha,
			waitingOnYou: waiting.map((i) => ({ id: i.short_id, title: i.title, why: i.metadata?.["work.attention_msg"] ?? null })),
			merging: [...merging.values()], // issues whose submitted pull request the loop follows (followPulls)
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
		if (draining && !initializing && !admitting && !running.size && !checking && !finalizing.size && !landing && !followingPulls) finish();
	}
	function finish() {
		const counts = {};
		for (const r of finished) counts[outcomeOf(r)] = (counts[outcomeOf(r)] ?? 0) + 1;
		say("", bold(`This run: ${finished.length} sessions`) + (finished.length ? dim(` · ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(" · ")}`) : ""),
			...finished.map((r) => `  ${new Date(r.end).toTimeString().slice(0, 5)}  ${roleTag(r.role)} ${bold(r.id)}  ${dim(r.exit === -1 ? "tab closed" : r.exit ? `exited ${r.exit}` : [r.status, ...r.labels].join(", "))}`));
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
				say(`${clock()}  ${dim("Nothing is ready.")}${waiting.length ? ` ${yellow(`${waiting.length} waiting on you`)}` : ""}`);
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
	// Once a minute: a locked screen, and what each session's omp reports (omp/one-shot.js, sessionAlert): a tool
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
			const locked = await screenIsLocked();
			if (locked && !screenLocked) alert("The screen is locked: sessions that use the screen can't see it. Unlock it.");
			screenLocked = locked;
			for (const t of active) {
				const reported = readReported(t.stateFile), a = sessionAlert(reported, time.now());
				if (reported?.fallback?.to && reported.fallback.to !== t.fallback) { t.fallback = reported.fallback.to; records.save(t); }
				// a check waiting its turn for a verification slot (or a precheck for its own) is waiting, not stuck: the block shows who holds them
				const inLine = () => [verifyDir(common, config.checks, env), precheckDir(common)].some((dir) => verifyState(dir).waiting.some((w) => w.session === t.session));
				const kind = a?.kind === "stuck" && inLine() ? null : a?.kind ?? null;
				if (kind && kind !== t.alerted) alert(`${t.id} (${t.title}) ${a.why}.`);
				t.alerted = kind;
				overBudget(t);
				resumeAfterLimit(t, reported);
			}
		} finally { watching = false; }
	}
	// A session omp holds at its provider's usage limit (omp/one-shot.js) is told once, when the reset has passed, to carry on:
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
		stopCheck?.abort(); // a main check has no deadline: never let it hold the exit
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
		stopCheck?.abort(); // the check runs in its own process group and would outlive this exit, building in .main-check unowned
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

	try { spawn(["caffeinate", "-dims", "-w", String(pid)]); } // the evaluator needs an awake, unlocked screen
	catch (e) { say(yellow(`caffeinate couldn't start (${e.message}): the screen may sleep or lock while sessions run.`)); }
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
	if ((await run(["git", "branch", "--show-current"])).out === "main" && (await must(["git", "status", "--porcelain"]))) say(yellow("The main checkout is on main with uncommitted changes: the evaluator's merges into main will fail until it's clean."));
	if (config.lock) holderNow = (await run([config.lock, "holder"])).out; // watch() reads it again once a minute

	repeat(tick, 60_000);
	const every = (name, fn, period) => repeat(async () => { round(name); try { await fn(); } finally { round(`${name} done`); } }, period);
	every("pause", () => { ownLock(); checkPause(); checkSlots(); }, ms(1000));
	every("window", checkWindow, ms(2000));
	repeat(() => watch().catch((e) => say(red(`watching: ${e.message}`))), 60_000);
	initializing = false;
	rmSync(startErrorFile, { force: true });
	// What the handle offers besides signals: a drain, the pause --pause and --resume write, a tick, and a look inside.
	Object.assign(handle, {
		stop: () => handle.signal("SIGTERM"), // as --stop asks
		pause: () => { atomicWrite(pauseFile, JSON.stringify({ run: runStart })); checkPause(); },
		resume: () => { rmSync(pauseFile, { force: true }); checkPause(); },
		tick,
		state: () => ({ running: [...running.values()], pending: [...pending.values()], finished: [...finished], waiting: [...waiting], draining, paused, idle, checking: checkingSha, admitting }),
	});
	detachIfAsked();
	finishIfDone();
	tick();
}

// ── the script: bin/roundhouse runs this file as its child, with real effects and the process's signals ──
if (import.meta.main) {
	const loop = startLoop({ argv: process.argv.slice(2) });
	for (const signal of ["SIGTERM", "SIGHUP", "SIGINT", "SIGUSR1", "SIGUSR2"]) process.on(signal, () => loop.signal(signal));
	process.on("unhandledRejection", (e) => (loop.unhandled ? loop.unhandled(e) : (console.error(e), loop.end(1))));
	process.on("exit", loop.cleanup); // however the process ends, the lock goes with it
}
