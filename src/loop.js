// Works through kata unattended, up to --slots N issues at once (default 8). Each session gets a
// git worktree (<worktrees>/<id>, see .build-loop.json) and a Tern tab named "<title> · <role>", with
// `/build-loop-next <role> <id>` typed into the tab's shell. Every start goes through
// one admission (fill): build-loop next picks (read-only), the run's token is saved, then next --claim claims it; the loop checks it won't collide
// with work in flight, then launches. A finished session is finalized step by step (stash, check the
// branch reached main, handoff, tab, worktree, claim) and each step is saved in .git/build-loop/runs/,
// so a crash or a flaky kata/tern call resumes instead of guessing. A project lock (config lock) that
// a finished session still holds is recovered, never deleted.
//
// It runs one of two ways, both from the project's main checkout:
// - In a Tern pane: build-loop [--slots N]. Tabs open in the pane's Tern session; the feed scrolls in
//   the pane above a pinned board, and the pane takes keys.
// - Headless: build-loop run --session <name> [--slots N], as a supervisor (the Tern plugin) starts it,
//   with no TTY, stdin or TERN_PANE. Tabs open in Tern session <name>, created by the first launch
//   when missing. Everything the pane would print is appended to .git/build-loop/feed.jsonl instead
//   (one JSON object per line: time, level, issue, text) and stdout stays empty; notifications and the
//   notify hook stay. The keys' jobs are the commands below plus `build-loop waiting` and `reply`.
//   If Tern can't open a tab while no Tern window is open, it launches nothing, counts no
//   infrastructure failure and waits (waitingForWindow in board.json) until a window opens.
// In a pane: Enter lists the issues waiting on you, a number replies to one (the reply is posted
// as your comment and needs-human comes off; when your comment is already the newest, choosing it
// only retries taking needs-human off; `build-loop reply` does the same from any terminal and wakes
// this loop with SIGUSR2), s shows what's running, q or Ctrl-C drains: no new
// sessions or hand-offs, a running main check is stopped (it runs again next loop), running sessions
// finish and are finalized, then it exits. q or Ctrl-C again detaches: it exits now and leaves the
// sessions running for the next loop. SIGTERM and SIGHUP drain too (then one q detaches);
// `build-loop --stop` asks the running loop to drain, `--stop --now` to detach (SIGUSR1). `--pause`
// stops admission (no sessions, hand-offs or repair launch; running ones finish and are finalized)
// until `--resume`. When its own files change it restarts onto
// them at a safe moment (see self-restart below); bin/build-loop runs it and starts it again.
// Each start first probes every distinct omp model selector it will use and exits 1, claiming
// nothing, if one fails.
//
// Merges aren't the loop's job: the evaluator merges with build-loop merge. A closed issue whose
// branch isn't in main is reopened for the evaluator. After main changes, the loop runs the check at
// that SHA unless build-loop merge just ran it there; a failing main admits only its repair issue
// until a later SHA passes. Finished sessions are logged to .git/build-loop/log.jsonl with their
// handoff, the model they ran with, and the omp session's id and cost. budget.issue (USD) stops an
// issue whose logged sessions spent it from launching again and asks you about it; budget.run drains
// the loop once the sessions this run logged spent it (a self-restart is the same run).
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { basename, dirname, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { runCommand } from "./command.js";
import { acquireLock, applyClears, atomicWrite, CONFIG, claimState, clashReason, excludeFromGit, finalize, fit, KATA_EXT, loadConfig, loggedSpend, makeChecks, makeCounters, makeFill, makeJudge, makeRecords, mins, normalizeShow, outcomeOf, parseArgs, pidAlive, probeModels, questionOf, readJson, releaseLock, replied, resolveModels, retry, snapshot, toolHash, usage, WORKING } from "./core.js";

const args = parseArgs(process.argv.slice(2));
if (args.error) { console.error(args.error); process.exit(2); }
if (args.help) { console.log(usage); process.exit(0); }
const slots = args.slots;
const tool = resolve(import.meta.dir, "..");
const startHash = toolHash(tool); // before anything awaits: a change from here on restarts onto it
const gitDir = Bun.spawnSync(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], { stdout: "pipe", stderr: "pipe" });
if (gitDir.exitCode) { console.error("Run build-loop inside the project's git repository."); process.exit(1); }
const common = gitDir.stdout.toString().trim();
const root = dirname(common); // the main checkout, wherever in the repo this was started
process.chdir(root);
const name = basename(root);
const lane = (role) => (role === "evaluator" ? "evaluating" : "generating");

// ── output ──────────────────────────────────────────────────────────────────────────────────
const headless = Boolean(args.session); // build-loop run
const tty = !headless && process.stdout.isTTY;
// Headless output keeps its colour codes until feed() reads a line's level from them.
const ansi = (n) => (s) => (tty || headless ? `\x1b[${n}m${s}\x1b[0m` : String(s));
const [dim, bold, red, green, yellow, blue, magenta, cyan] = [2, 1, 31, 32, 33, 34, 35, 36].map(ansi);
const clock = () => new Date().toTimeString().slice(0, 5);
const roleTag = (role) => (role === "evaluator" ? magenta : cyan)(role.padEnd(9));
// In a terminal the board (what's happening now) stays pinned under the feed (what happened):
// say() lifts the board off, prints its lines into the feed and pins the board again. Piped output
// gets no board, so trace() lines, state the board shows, appear only there.
let rl, started = false, replying = false, drawn = 0, shown = "";
const held = [];
function unpin() {
	if (tty) process.stdout.write(`\r\x1b[K${drawn ? `\x1b[${drawn}A\x1b[J` : ""}`);
	drawn = 0;
}
function say(...lines) {
	if (headless) return void (lines.length && feed(lines));
	if (replying) return void held.push(...lines);
	unpin();
	for (const line of lines) console.log(line);
	if (started) saveBoard();
	if (tty && rl) {
		const b = board();
		shown = b.join("\n");
		drawn = b.length;
		console.log(shown);
	}
	rl?.prompt(true);
}
// Headless: one say() is one feed entry. Its level is its first colour (red error, yellow warn, else
// info) unless given; its issue is the first word naming an issue the loop knows (running, pending,
// finished, waiting on you, or waiting on another session).
const feedFile = join(common, "build-loop", "feed.jsonl");
function feed(lines, level) {
	const text = lines.join("\n"), plain = text.replace(/\x1b\[\d+m/g, "");
	const colour = /\x1b\[(3[1-6])m/.exec(text)?.[1];
	const known = started ? new Set([...running.values(), ...pending.values(), ...finished, ...waiting].map((r) => r.id ?? r.short_id).concat([...clashes.keys()])) : new Set();
	const entry = { time: new Date().toISOString(), level: level ?? (colour === "31" ? "error" : colour === "33" ? "warn" : "info"), issue: plain.match(/[\w-]+/g)?.find((w) => known.has(w)) ?? null, text: plain.trim() };
	try { appendFileSync(feedFile, `${JSON.stringify(entry)}\n`); } catch {} // ponytail: feed.jsonl only grows; rotate it if long runs make it large
	if (started) saveBoard();
}
const trace = (...lines) => say(...(tty ? [] : lines));
let hookFailed = false; // the notify hook's first failure is reported; later ones would only repeat it
function notify(text, sound) {
	Bun.spawn(["osascript", "-e", `display notification ${JSON.stringify(text)} with title ${JSON.stringify(`${name} build loop`)}${sound ? ` sound name "${sound}"` : ""}`]);
	if (!config.notify) return;
	const failed = (why) => {
		if (hookFailed) return;
		hookFailed = true;
		say(yellow(`${clock()}  The notify command failed (${why}); the loop goes on, and further failures aren't reported.`));
	};
	// The message is $1, an argument of its own: it never becomes shell text.
	try {
		Bun.spawn(["sh", "-c", config.notify, "build-loop-notify", text], { cwd: root, stdin: "ignore", stdout: "ignore", stderr: "ignore" })
			.exited.then((code) => code && failed(`exit ${code}`), (e) => failed(e.message));
	} catch (e) {
		failed(e.message);
	}
}
function alert(text) {
	if (headless) feed([text], "alert");
	else say(`${clock()}  ${yellow("⏰")} ${text}`);
	notify(text, "Glass");
}
// Every fail() is at startup. Its message is also saved in start-error.json for `status --json` (the Tern
// block shows it on a stopped project), until a loop gets through startup or a running one exits.
function fail(text) {
	if (headless) feed([text], "error");
	console.error(text);
	if (!(args.stop || args.pause || args.resume)) try { atomicWrite(startErrorFile, JSON.stringify({ at: Date.now(), error: text })); } catch {}
	process.exit(1);
}

// ── commands ────────────────────────────────────────────────────────────────────────────────
// Short controls have a deadline (runCommand's default); project checks and cache copies pass timeout: 0.
const run = (cmd, opts = {}) => runCommand(cmd, { cwd: root, ...opts });
async function must(cmd, opts) {
	const r = await run(cmd, opts);
	if (r.code) throw Object.assign(new Error(`${cmd.slice(0, 3).join(" ")}: ${r.err || r.out || `status ${r.code}`}`), { status: r.code, timedOut: r.timedOut });
	return r.out;
}
const kata = async (...args) => JSON.parse(await must(["kata", ...args, "--json"]));
const showIssue = async (id) => normalizeShow(await kata("show", id));
// The human's own writes (replies) and the loop's, whatever the pane's KATA_* says.
const as = (author) => {
	const env = { ...process.env };
	delete env.KATA_TEAMMATE;
	if (author) env.KATA_AUTHOR = author;
	else delete env.KATA_AUTHOR;
	return { env };
};
const kataDo = (args, who) => must(["kata", ...args], as(who));
const escalate = (id, message) => kataDo(["label", "add", id, "needs-human", "--comment", message], "build-loop");
const quote = (s) => `'${s.replaceAll("'", `'\\''`)}'`;

// ── state ───────────────────────────────────────────────────────────────────────────────────
const statusDir = join(common, "build-loop");
const lockDir = join(statusDir, "loop.lock");
mkdirSync(statusDir, { recursive: true });
const startErrorFile = join(statusDir, "start-error.json");
let throughStartup = false; // from then on exit clears start-error.json

// Controls from another terminal. --pause writes the running loop's run id (owner.json run, which
// bin/build-loop keeps across self-restarts) to pauseFile: a loop is paused only while it names its
// own run, so a self-restart stays paused and a later loop starts unpaused. The loop rereads it.
const pauseFile = join(statusDir, "paused");
if (args.stop || args.pause || args.resume) {
	const owner = readJson(join(lockDir, "owner.json"), null);
	if (owner?.protocol !== 2 || !pidAlive(owner.pid)) fail("No build loop is running.");
	if (args.stop) {
		process.kill(owner.pid, args.now ? "SIGUSR1" : "SIGTERM");
		console.log(args.now ? `Asked build loop ${owner.pid} to exit now: running sessions are left for the next loop.` : `Asked build loop ${owner.pid} to drain: no new sessions, it exits when the running ones are finalized.`);
	} else if (args.resume) {
		rmSync(pauseFile, { force: true });
		console.log(`Resumed build loop ${owner.pid}.`);
	} else if (owner.run == null) fail(`Build loop ${owner.pid} predates --pause; it understands it once it restarts onto new code.`);
	else {
		atomicWrite(pauseFile, JSON.stringify({ run: owner.run }));
		console.log(`Paused build loop ${owner.pid}: no new sessions or hand-offs; running ones finish and are finalized. build-loop --resume resumes it.`);
	}
	process.exit(0);
}

const config = (() => { try { return loadConfig(root); } catch (e) { return fail(e.message); } })();
const models = resolveModels(args, config.model); // read once: a running loop never switches models
const judge = makeJudge(models.judge, (line) => say(yellow(line))); // every small-model call
const wtDir = resolve(root, config.worktrees);
const runStart = Number(process.env.BUILD_LOOP_RUN_START) || Date.now(); // bin/build-loop keeps it across self-restarts
const usd = (n) => `$${n.toFixed(2)}`;
if (!headless && !process.env.TERN_PANE) fail("Run build-loop in a Tern pane, or with no terminal: build-loop run --session <name>.");
// build-loop reply sends SIGUSR2 once it asked for a clear (statusDir/replied) and took needs-human off:
// apply it and look for work now. In before the lock is ours, so the signal never meets its default action (exit).
let woken = () => {};
process.on("SIGUSR2", () => woken());
// build-loop --stop --now; acted on once startup is done (detachIfAsked).
let detachAsked = false, detachSoon = () => {};
process.on("SIGUSR1", () => { detachAsked = true; detachSoon(); });
let lockToken = null;
{
	const pane = headless ? null : process.env.TERN_PANE;
	const got = acquireLock(lockDir, { info: { slots, pane: /^\d+$/.test(pane) ? Number(pane) : pane, session: args.session, run: runStart } }); // build-loop status --json reads slots, pane and session; --pause names run
	if (!got.ok) fail(`Another build loop is running${got.pid ? ` (pid ${got.pid})` : ""}${got.why ? `: ${got.why}` : ""}.`);
	lockToken = got.token;
}
process.on("exit", () => {
	releaseLock(lockDir, lockToken);
	if (throughStartup) rmSync(startErrorFile, { force: true }); // a loop that ran: an earlier failed start's error is stale
});
const pausedNow = () => { try { return readJson(pauseFile)?.run === runStart; } catch { return false; } };
if (!pausedNow()) rmSync(pauseFile, { force: true }); // an earlier run's pause ended with it; only the lock's holder clears it
{
	const failed = await probeModels(models);
	if (failed.length) fail(failed.map((f) => `Model ${f.selector} (${f.roles.join(", ")}) failed its startup probe: ${f.why}`).join("\n")
		+ "\nNothing was claimed. Fix the model flags or model in .build-loop.json, then start again.");
}
const human = JSON.parse(await must(["kata", "whoami", "--json"], as())).actor; // whose comments are the human's

const records = makeRecords(join(statusDir, "runs"));
// Corrupt durable state is reported and left as it is, never reset to zero.
const strict = (file, make) => { try { return make(file); } catch (e) { return fail(`${file} is unreadable (${e.message}). Left untouched: fix or delete it, then start again.`); } };
const counters = strict(join(statusDir, "counters.json"), (f) => makeCounters(f, config.limits));
const checks = strict(join(statusDir, "checks.json"), (f) => makeChecks(f));
const logFile = join(statusDir, "log.jsonl");
applyClears(statusDir, counters); // replies made while no loop ran
if (counters.state.infra >= config.limits.infra) { say(yellow(`The last loop stopped after ${counters.state.infra} infrastructure failures; starting again counts as acknowledging them.`)); counters.resetInfra(); }

const running = new Map(); // runId -> record: launching, running or finalizing: holds a slot
const pending = new Map(); // runId -> record: recovery or blocked: no slot, claim and worktree kept
const finalizing = new Set();
const finished = [];
let draining = false, paused = false, idle = false, interrupts = 0, ticking = false, tickAgain = false, watching = false, cancelReply = null, holderNow = "", screenLocked = false, restartPending = false, replies = 0;
let initializing = true, admitting = 0; // no exit until startup is done and no claim is in flight
// Drain handlers go in before anything awaits, so a signal never meets the default action.
for (const signal of ["SIGTERM", "SIGHUP"]) process.on(signal, () => drain(signal));
if (!tty) process.on("SIGINT", interrupt);
process.on("unhandledRejection", (e) => say(red(`${clock()}  ${e?.message ?? e}`)));
async function admit() { // every fill, counted until its claim is launched or released
	if (initializing || restartPending) return; // recovery is still registering the earlier loop's records, or a restart waits: don't start anything beside it
	admitting++;
	clashes.clear(); // this fill says again what still waits
	try { await fill(); } finally { admitting--; detachIfAsked(); finishIfDone(); }
}

// ── worktrees ───────────────────────────────────────────────────────────────────────────────
// Shared paths (config shared, globs allowed) stay in the main checkout and are symlinked into every
// worktree. They, the kata extension link and a worktrees folder inside the repo stay out of git
// status via info/exclude.
const glob = (p) => /[*?[]/.test(p);
const shared = config.shared.flatMap((p) => (glob(p) ? [...new Bun.Glob(p).scanSync({ cwd: root, onlyFiles: false, dot: true })] : [p]));
{
	const inRepo = relative(root, wtDir);
	excludeFromGit(common, [...config.shared, KATA_EXT, ...(inRepo.startsWith("..") ? [] : [inRepo])]);
	for (const p of config.shared) if (!glob(p)) mkdirSync(join(root, p), { recursive: true });
}
// Build caches (config caches) cloned (APFS, no extra disk) into a new worktree, only from a source
// proven idle: the loop's main check when it isn't running, else the main checkout when nothing
// matching config busy runs. Otherwise the worktree builds from scratch.
const mainCheck = join(wtDir, ".main-check");
let checking = false, checkingSha = null, seeding = 0, stopCheck = null; // stopCheck: aborts the running main check
async function idleSource(dir) {
	if (dir === mainCheck) return !checking;
	if (!config.busy) return false; // nothing says what a build looks like: never assume it's idle
	return (await run(["pgrep", "-f", config.busy])).code === 1; // 1 = nothing found; anything else is unknown
}
async function seedCaches(wt) {
	seeding++;
	try {
		for (const cache of config.caches) {
			if (existsSync(join(wt, cache))) continue;
			let from = null;
			for (const dir of [mainCheck, root]) {
				const path = join(dir, cache);
				if (path !== join(wt, cache) && existsSync(path) && (await idleSource(dir))) { from = path; break; }
			}
			if (!from) continue;
			mkdirSync(dirname(join(wt, cache)), { recursive: true });
			const r = await run(["cp", "-c", "-R", from, join(wt, cache)], { timeout: 0 }); // size has no short deadline
			// A partial copy would be taken for a seeded cache (the existsSync skip above): drop it and build from scratch.
			if (r.code) rmSync(join(wt, cache), { recursive: true, force: true });
		}
	} finally { seeding--; }
}
async function worktree(id) {
	const wt = join(wtDir, id);
	if (!existsSync(wt)) {
		await must(["git", "worktree", "add", "--detach", wt, "main"]);
		await seedCaches(wt);
	}
	for (const path of shared) { // a dangling link (its target removed) fails existsSync but still blocks symlinkSync
		const link = join(wt, path);
		if (!existsSync(link)) { rmSync(link, { force: true }); mkdirSync(dirname(link), { recursive: true }); symlinkSync(join(root, path), link); } // its parent may be untracked
	}
	const ext = join(wt, KATA_EXT); // a project's own tracked copy wins
	if (!existsSync(ext)) { rmSync(ext, { force: true }); mkdirSync(dirname(ext), { recursive: true }); symlinkSync(join(tool, "omp/kata.js"), ext); }
	return wt;
}

// ── main stays green ────────────────────────────────────────────────────────────────────────
// Checked by SHA, saved in checks.json. Failing: a harness issue, and admission narrows to it.
async function ensureRepair(detail) {
	const b = checks.state.broken;
	if (!b) return;
	// A deleted repair issue (kata show: issue_not_found) is replaced even for the same SHA: admission
	// narrowed to an issue that no longer exists admits nothing. Any other read failure is left to retry.
	const prev = checks.state.repair?.issue;
	const status = prev && (await showIssue(prev).then((s) => s.issue.status, (e) => { if (/issue_not_found/.test(e.message)) return "deleted"; throw e; }));
	if (checks.state.repair?.sha === b.sha && status !== "deleted") return;
	const body = `The check (\`${b.check ?? `committed in ${CONFIG} at that commit`}\`) fails on main at ${b.sha.slice(0, 12)}:\n\n${detail ?? "(details were in the loop's output; run the check on that commit)"}\n\nFix it on a branch and merge it as usual.`;
	if (status === "open") {
		await kataDo(["comment", prev, "-m", body], "build-loop");
		checks.setRepair(b.sha, prev);
		return;
	}
	const key = `main-fail-${b.sha}${status === "deleted" ? `-after-${prev}` : ""}`; // the old key may still name the deleted issue
	const created = JSON.parse(await must(["kata", "create", `Fix main: the check fails at ${b.sha.slice(0, 8)}`, "--label", "harness", "--priority", "0", "--body", body, "--idempotency-key", key, "--json"], as("build-loop")));
	checks.setRepair(b.sha, created.issue.short_id);
	alert(`main fails the check at ${b.sha.slice(0, 8)}: ${created.issue.short_id} is the only work admitted.`);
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
	if (!existsSync(mainCheck)) {
		await must(["git", "worktree", "add", "--detach", mainCheck, sha]);
		await seedCaches(mainCheck);
	} else {
		const git = (...a) => must(["git", ...a], { cwd: mainCheck });
		const [top, gc] = [await git("rev-parse", "--show-toplevel"), await git("rev-parse", "--path-format=absolute", "--git-common-dir")];
		if (realpathSync(top) !== realpathSync(mainCheck) || realpathSync(gc) !== realpathSync(common)) throw new Error(`${mainCheck} isn't this repository's worktree; left alone`);
		await git("reset", "--hard", "-q");
		await git("clean", "-fdq");
		await git("switch", "--detach", "-q", sha);
	}
	const drift = await mainCheckDrift(sha);
	if (drift) throw new Error(`${mainCheck} couldn't be made a clean checkout of ${sha.slice(0, 8)}: ${drift}`);
}
async function checkMain() {
	if (checking || seeding || draining || restartPending) return; // a draining or restarting loop exits; the next one checks main
	checking = true;
	stopCheck = new AbortController();
	try {
		await ensureRepair();
		const sha = await must(["git", "rev-parse", "main"]);
		if (!checks.needs(sha)) return;
		let status = "unknown", detail, check = null;
		try {
			check = await committedCheck(sha); // missing or invalid is never a pass
			// build-loop merge just ran this check on this exact commit (verified.json): don't run it again.
			const merged = (() => { try { return readJson(join(statusDir, "verified.json")); } catch { return null; } })();
			if (merged?.sha === sha && merged.check === check) {
				status = "ok";
				trace(`${clock()}  ${green("✓")} main passes the check at ${sha.slice(0, 8)} (build-loop merge ran it)`);
			} else {
				await refreshMainCheck(sha);
				checkingSha = sha;
				trace(dim(`${clock()}  checking main at ${sha.slice(0, 8)}…`));
				const r = await run(["sh", "-c", check], { cwd: mainCheck, timeout: 0, signal: stopCheck.signal }); // a project build has no short deadline
				// A drain stopped it: record nothing, so the next loop runs it again at this SHA at once.
				if (stopCheck.signal.aborted) return say(yellow(`${clock()}  checking main at ${sha.slice(0, 8)} stopped by the drain; the next loop runs it again`));
				if (!r.code) {
					const drift = await mainCheckDrift(sha);
					if (drift) say(yellow(`${clock()}  the check passed at ${sha.slice(0, 8)} but ${drift}: not recorded as ok; it runs again`));
					else { status = "ok"; trace(`${clock()}  ${green("✓")} main passes the check at ${sha.slice(0, 8)}`); }
				} else if (r.signal) say(yellow(`${clock()}  checking main at ${sha.slice(0, 8)} was interrupted (${r.signal}); it runs again`));
				else { status = "fail"; detail = [r.out, r.err].join("\n").split("\n").filter((l) => !/^ok\s/.test(l)).join("\n").trim().slice(-8000); }
			}
		} catch (e) {
			say(red(`${clock()}  checking main: ${e.message}`));
		}
		checks.record(sha, status, check);
		if (status === "fail") await ensureRepair(detail);
	} catch (e) {
		say(red(`${clock()}  checking main: ${e.message}`));
	} finally {
		checking = false;
		checkingSha = null;
		stopCheck = null;
		finishIfDone();
	}
}

// ── tabs ────────────────────────────────────────────────────────────────────────────────────
// Pane mode: the pane's session, by id. Headless: the session named by --session.
const ternSession = headless ? args.session : await (async () => {
	const { sessions } = JSON.parse(await must(["tern", "inspect", "--json"]));
	const mine = sessions.find((s) => s.tabs.some((t) => t.blocks.some((b) => String(b.id) === process.env.TERN_PANE)));
	return mine ? String(mine.id) : fail("Can't find this pane's Tern session.");
})();
const inSession = (s) => (headless ? s.name === ternSession : String(s.id) === ternSession);
// A shell tab in the session, its block id. Headless, the first launch makes the session (as tern-kata's
// worker does); a new session that loses a race to another maker becomes a new tab after all.
async function openTab(cwd) {
	const make = async (what) => String(JSON.parse(await must(["tern", "new", what, ternSession, "--cwd", cwd, "--json"])).block);
	if (!headless) return make("tab");
	const exists = async () => JSON.parse(await must(["tern", "inspect", "--json"])).sessions.some(inSession);
	if (await exists()) return make("tab");
	try { return await make("session"); } catch (e) { if (await exists()) return make("tab"); throw e; }
}
// Headless: Tern windows open now (tern inspect's clients of kind window), or null when tern couldn't say.
async function windows() {
	try { return JSON.parse(await must(["tern", "inspect", "--json"])).clients.filter((c) => c.kind === "window").length; } catch { return null; }
}
// true / false, or null when tern couldn't say: that never means the tab is gone.
async function tabAlive(tab) {
	try {
		const { sessions } = JSON.parse(await must(["tern", "inspect", "--json"]));
		const block = sessions.flatMap((s) => s.tabs.flatMap((t) => t.blocks)).find((b) => String(b.id) === tab);
		return Boolean(block && block.exited == null);
	} catch { return null; }
}
// This session's blocks, as tern inspect lists them.
async function sessionBlocks() {
	const { sessions } = JSON.parse(await must(["tern", "inspect", "--json"]));
	return sessions.find(inSession)?.tabs.flatMap((t) => t.blocks) ?? [];
}
// Abandoning a launch: a tab that won't close is reported with its id, never dropped.
async function closeTab(tab, id) {
	const r = await run(["tern", "close", tab]);
	if (r.code) alert(`couldn't close tab ${tab} (${id}): ${r.err || r.out || `status ${r.code}`}. Close it yourself.`);
}
const readStatus = (file) => { try { const t = readFileSync(file, "utf8").trim(); return /^-?\d+$/.test(t) ? Number(t) : null; } catch { return null; } };
// The code the typed command wrote when omp exited; -1 once tern says the tab is gone and no code came.
async function exitCode(rec) {
	for (let i = 1; ; i++) {
		await Bun.sleep(2000);
		const code = readStatus(rec.statusFile);
		if (code !== null) return code;
		if (i % 15 === 0 && (await tabAlive(rec.tab)) === false) {
			await Bun.sleep(2000);
			return readStatus(rec.statusFile) ?? -1;
		}
	}
}
// Keeps observing until the exit is recorded: a failed save or tern hiccup schedules another look, never a silent stop.
function watchExit(rec) {
	Object.assign(rec, { screen: "", changed: Date.now(), alerted: null });
	const observe = () => exitCode(rec).then((code) => ended(rec, code)).catch((e) => {
		say(red(`${rec.id}: ${e.message}`));
		setTimeout(observe, 5000);
	});
	observe();
}

// ── sessions ────────────────────────────────────────────────────────────────────────────────
const occupied = () => running.size;
const ids = () => [...running.values(), ...pending.values()].map((r) => r.id);
const ctx = {
	run, must, kataDo, escalate, records, counters, logFile, retry: { tries: 3, delay: 1000 },
	show: showIssue,
	// Lane labels and the claim are touched only while work.run still matches this record's token
	// (claimState): a newer worker, even the same actor, is never disturbed. A failed write is
	// forgiven only if a fresh read shows the issue is no longer ours to change.
	clearWorking: async (id, role, token) => {
		const s = await showIssue(id);
		if (claimState(s, role, token) !== "ours") return;
		for (const label of WORKING) {
			if (!s.labels.some((l) => l.label === label)) continue;
			try { await must(["kata", "label", "rm", id, label], as("build-loop")); } catch (e) {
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
		recover: (session) => must([config.lock, "recover"], { env: { ...process.env, BUILD_LOOP_SESSION: session } }),
	},
	tern: { close: (tab) => must(["tern", "close", tab]), rename: (tab, name) => must(["tern", "rename", tab, name]) },
	onFinished: (record) => finished.push(record),
};

// The run's token (it becomes the issue's work.run) is saved in a "claiming" record before next-issue
// claims, so there is no window where a claim exists that no record explains. Whatever follows (a
// conflict, a crash, a timeout) is settled by what the issue says about that token.
async function reserve(role, id) {
	const token = randomUUID();
	const rec = { runId: token, id, title: id, role, token, session: `${id}-${token}`, state: "claiming", start: Date.now(), wt: join(wtDir, id), tab: null, statusFile: join(records.dir, `${token}.status`), done: {}, notes: [], launch: {} };
	records.save(rec);
	running.set(token, rec);
	idle = false;
	let out;
	try { out = await must([join(tool, "libexec/next-issue"), "--claim", "--only", id, "--role", role, "--run", token]); } catch (e) {
		// A deadline means the outcome is unknown (a submitted claim may still land): never reconcile it away.
		if (e.timedOut) block(rec, `the claim command for ${id} timed out and may have taken effect: ${e.message}`);
		else await settleClaim(rec);
		throw e;
	}
	if (!out) { running.delete(token); records.remove(token); return null; } // someone else got it first
	if (out !== `${role} ${id}`) { block(rec, `next-issue printed "${out}" while claiming ${role} ${id}`); throw new Error(`${id}: unexpected claim output`); }
	rec.state = "claimed";
	records.save(rec);
	const shown = await showIssue(id).catch((e) => { block(rec, `couldn't read ${id} after claiming it: ${e.message}`); throw e; });
	if (shown.issue.owner !== role || claimState(shown, role, token) !== "ours") {
		block(rec, `next-issue claimed ${id} as ${role} but its owner is ${shown.issue.owner ?? "nobody"} and work.run is ${shown.issue.metadata?.["work.run"] ?? "unset"}, not ${token}`);
		throw new Error(`${id}: claim not held by ${role}`);
	}
	return rec;
}
// next-issue returned (or was killed with its process group) without a usable answer. work.run == the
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
// Headless: Tern couldn't open a tab while no window was open. Admission stops (fill's draining) until
// checkWindow sees a window, then it ticks.
let windowWait = false, lookingForWindow = false;
function waitForWindow(why) {
	if (!windowWait) say(yellow(`${clock()}  Waiting for a Tern window: Tern couldn't open a tab while none is open (${why}). Nothing launches until one opens.`));
	windowWait = true;
}
async function checkWindow() {
	if (!windowWait || lookingForWindow) return;
	lookingForWindow = true;
	try { if (!((await windows()) > 0)) return; } finally { lookingForWindow = false; }
	windowWait = false;
	say(green(`${clock()}  A Tern window is open: launching again`));
	void tick();
}
async function launch(rec) {
	const { role, id } = rec;
	rec.state = "launching";
	records.save(rec);
	let before = null; // the session's block ids just before tern new tab, while its answer is still owed
	const clean = async (why) => {
		if (rec.tab) await closeTab(rec.tab, id);
		else if (before) { // tern may have made the tab and then failed: a new block in this worktree is it
			try {
				const wt = [rec.wt, realpathSync(rec.wt)];
				for (const b of await sessionBlocks()) if (!before.has(String(b.id)) && wt.includes(b.cwd)) await closeTab(String(b.id), id);
			} catch (e) {
				why += `. tern may have left a tab open for it in session ${ternSession} at ${rec.wt} and couldn't be asked (${e.message}): close it if it's there`;
			}
		}
		rec.tab = null;
		say(red(`${clock()}  ✗ can't start ${role} ${id}: ${why}`));
		return false;
	};
	try {
		const shown = await showIssue(id);
		rec.title = shown.issue.title;
		const branch = shown.issue.metadata?.["work.branch"];
		rec.wt = await worktree(id);
		rec.pre = snapshot(shown, (await run(["git", "rev-parse", "--verify", "--quiet", branch ? `refs/heads/${branch}` : "HEAD"], { cwd: rec.wt })).out || null);
		before = new Set((await sessionBlocks()).map((b) => String(b.id)));
		const tab = await openTab(rec.wt);
		rec.tab = String(tab);
		before = null;
		records.save(rec);
		await must(["tern", "wait", rec.tab, "--until", "prompt", "--timeout", "30"]); // no prompt, no typing
		await must(["tern", "rename", rec.tab, `${rec.title} · ${role}`]);
	} catch (e) {
		if (before && headless && (await windows()) === 0) { waitForWindow(e.message); return clean(e.message); } // not an infrastructure failure
		infraCheck(counters.infraFail(rec.runId), `couldn't open ${id}`);
		return clean(e.message);
	}
	if (draining) return clean("the loop is draining");
	if (checkPause()) return clean("the loop is paused");
	// From here a failure is ambiguous: the command may have been typed. Never retried.
	rec.launch.typing = true;
	rec.ompFile = join(records.dir, `${rec.runId}.omp.json`);
	rec.model = models[role]; // null: omp's own default
	records.save(rec);
	try {
		// cd first: the tab's shell may sit in a directory that was removed and made again.
		await must(["tern", "run", rec.tab, `cd ${quote(rec.wt)} && KATA_AUTHOR=${quote(role)} BUILD_LOOP_MANAGED=1 BUILD_LOOP_SESSION=${quote(rec.session)} BUILD_LOOP_OMP=${quote(rec.ompFile)} omp${rec.model ? ` --model ${quote(rec.model)}` : ""} -e ${quote(join(tool, "omp/one-shot.js"))} ${quote(`/build-loop-next ${role} ${id}`)}; echo $? > ${quote(rec.statusFile + ".tmp")} && mv ${quote(rec.statusFile + ".tmp")} ${quote(rec.statusFile)}`]);
	} catch (e) {
		block(rec, `typing the command into tab ${rec.tab} failed and it may have run: ${e.message}`);
		infraCheck(counters.infraFail(rec.runId + ":type"), `couldn't start ${role} ${id}`);
		return "keep";
	}
	rec.state = "running";
	records.save(rec);
	clashes.delete(id);
	trace(`${clock()}  ${green("▶")} ${roleTag(role)} ${bold(id)}  ${rec.title}`);
	watchExit(rec);
	return true;
}
// Ambiguous: only the human can say what happened. The claim, tab and worktree stay.
function block(rec, why) {
	rec.state = "blocked";
	rec.reason = why;
	records.save(rec);
	running.delete(rec.runId);
	pending.set(rec.runId, rec);
	alert(`${rec.id} (${rec.role}) is blocked: ${why}`);
	if (tty) say(dim(`       s shows how to clear it.`));
	else say(...clearSteps(rec));
}
// Shown by s (and printed when piped): nothing is released or deleted for the human.
function clearSteps(rec) {
	const file = join(records.dir, `${rec.runId}.json`), mine = rec.token ?? "(none)";
	return [dim(`       Nothing is released or deleted for you. To clear it, in order: 1) stop or detach this loop (q, then q again).`),
		dim(`       2) Confirm nothing for run ${rec.runId} (session ${rec.session}) can still act: its tab ${rec.tab ?? "(none)"} and status file ${rec.statusFile}, and no libexec/next-issue, kata claim or setup process for ${rec.id} still running (ps).`),
		dim(`       3) kata show ${rec.id}. If the owner is ${rec.role} and work.run is ${mine}, the claim is this run's. If the owner is ${rec.role} under any other work.run (or none), it may still be this run's claim, interrupted before it was stamped: don't release or delete it yet, keep this record.`),
		dim(`       4) Release only a claim you have proven is this run's: kata label rm ${rec.id} ${lane(rec.role)}; kata --as ${rec.role} unassign ${rec.id} --expect-owner ${rec.role}`),
		dim(`       5) rm ${quote(file)} only once the claim is released, or a newer owner is established and no claim for ${rec.id} can still land. Otherwise leave it blocked. Then start the loop again.`)];
}
function infraCheck(n, why) {
	if (n < config.limits.infra || draining) return;
	drain(`${n} infrastructure failures in a row, the last: ${why}`);
	notify("The build loop stopped: repeated infrastructure failures.");
}
// budget.run: once this run's logged sessions spent it, nothing new starts; running sessions finish.
function runBudget() {
	const limit = config.budget?.run;
	if (limit == null || draining) return;
	const spent = loggedSpend(logFile, { since: runStart });
	if (spent < limit) return;
	drain(`This run's sessions spent ${usd(spent)} of its ${usd(limit)} budget (budget.run)`);
	notify(`The build loop is draining: this run spent ${usd(spent)} of its ${usd(limit)} budget.`, "Glass");
}
async function ended(rec, code) {
	rec.exit = code;
	rec.state = "finalizing";
	records.save(rec);
	if (code > 0) rec.notes.push(`exited ${code}`);
	await finalizeRun(rec);
}
async function finalizeRun(rec) {
	if (finalizing.has(rec.runId)) return;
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
			trace(yellow(`${clock()}  ⚑ ${rec.id}: lock recovery pending (${rec.lockPending}); worktree and claim kept`));
		}
	} catch (e) {
		rec.failures = (rec.failures ?? 0) + 1;
		say(red(`${clock()}  finalizing ${rec.id}: ${e.message}`));
		if (e.ambiguous) block(rec, `a command timed out and may have taken effect, so finalizing stopped instead of repeating it: ${e.message}`);
		else if (draining && rec.failures >= 3) block(rec, `finalizing failed ${rec.failures} times: ${e.message}`);
		else { rec.state = "finalizing"; records.save(rec); setTimeout(() => finalizeRun(rec), Math.min(60, 5 * rec.failures) * 1000); }
	} finally {
		finalizing.delete(rec.runId);
	}
	void checkMain();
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
	return [`${clock()}  ${outcome.padEnd(tty ? 22 : 13)} ${roleTag(r.role)} ${bold(r.id)}  ${dim(mins(Date.parse(r.end) - Date.parse(r.start)))}  ${dim(r.labels.join(", "))}`,
		...r.notes.map((n) => `       ${dim("·")} ${n}`)];
}

// ── admission ───────────────────────────────────────────────────────────────────────────────
const toldClash = new Set(), clashCache = new Map(), clashes = new Map(); // clashes: id -> {with, why} from the latest fill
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
		if (hit && Date.now() - hit.at < 10 * 60_000) { if (hit.clash) return hit.clash; continue; }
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
		const result = why ? { with: t.id, why } : null;
		if (score !== null || linked || why?.startsWith("both change")) clashCache.set(key, { clash: result, at: Date.now() }); // a fallback answer isn't kept: the model may answer next time
		if (result) return result;
	}
	return null;
}
async function allowed(role, id) {
	const limit = config.budget?.issue, spent = limit == null ? 0 : loggedSpend(logFile, { id });
	if (limit != null && spent >= limit) {
		const why = `${id}'s sessions spent ${usd(spent)} of its ${usd(limit)} budget (budget.issue)`;
		await escalate(id, `build-loop: ${why}, so it isn't launched again. To let it continue, raise budget.issue in ${CONFIG} and restart the loop, then reply.`);
		say(`${clock()}  ${yellow("⚑")} ${bold(id)}  ${why}: needs you`);
		return false;
	}
	applyClears(statusDir, counters); // a reply from another terminal clears the counters before they're read
	const why = counters.blockedReason(role, id);
	if (!why) return true;
	await escalate(id, `build-loop: ${why}. Read their comments, then reply.`);
	say(`${clock()}  ${yellow("⚑")} ${bold(id)}  ${why}: needs you`);
	return false;
}
const fill = makeFill({
	slots: () => slots,
	occupied,
	busy: ids,
	draining: () => draining || checkPause() || windowWait, // paused, or waiting for a Tern window, admits nothing either
	gate: () => checks.gate(),
	nextIssue: ({ exclude, only }) => must([join(tool, "libexec/next-issue"), ...exclude.flatMap((id) => ["--exclude", id]), ...(only ? ["--only", only] : [])]),
	reserve,
	unreserve,
	clash,
	onClash(id, c) {
		const key = `${id} ${c.with}`;
		clashes.set(id, c);
		if (!toldClash.has(key)) trace(`${clock()}  ${dim("⏸")} ${bold(id)}  ${dim(`waits for ${c.with}: ${c.why}`)}`);
		toldClash.add(key);
	},
	allowed,
	launch,
});

// ── waiting on you ──────────────────────────────────────────────────────────────────────────
let waiting = [], seen = new Set(), waitingBusy = false;
// Runs beside admission, never in front of it: the model can be slow.
async function checkWaiting() {
	if (waitingBusy) return;
	waitingBusy = true;
	try {
		const list = await kata("list", "--label", "needs-human", "--status", "open");
		const all = (list.issues ?? list).sort((a, b) => a.created_at.localeCompare(b.created_at));
		const fresh = all.filter((i) => !seen.has(i.short_id));
		seen = new Set(all.map((i) => i.short_id));
		waiting = all;
		const bounced = new Set();
		for (const i of fresh) {
			try { if (await triage(i)) bounced.add(i.short_id); } catch (e) { say(red(`${clock()}  triage ${i.short_id}: ${e.message}`)); }
		}
		waiting = all.filter((i) => !bounced.has(i.short_id));
		const news = fresh.filter((i) => !bounced.has(i.short_id));
		if (news.length) {
			say(...news.map((i) => `${clock()}  ${yellow("⚑")} ${bold(i.short_id)}  ${i.title}${i.metadata?.["work.attention_msg"] ? dim(` · ${i.metadata["work.attention_msg"]}`) : ""}`),
				dim(headless ? `       build-loop waiting lists them; build-loop reply <id> answers one.` : `       Enter lists what's waiting on you; type its number to reply.`));
			notify(news.length === 1 ? `${news[0].short_id} needs you: ${news[0].title}` : `${news.length} issues need you.`);
		}
	} catch (e) {
		say(red(`${clock()}  waiting list: ${e.message}`));
	} finally { waitingBusy = false; }
}

// A question /build-loop-next's decision rule lets the agent answer goes back to it instead of to you: the model
// has to find it technical (≥ 0.8) and none of your kinds of decision (all < 0.5). Once per question.
const humanKinds = {
	product: "Is this about what the product should do, its UI wording or copy, or what is in or out of scope?",
	money: "Does this involve spending money, signing up for a service, or a personal account, login or credential?",
	physical: "Does a person need to physically do or approve something at the computer?",
	contract: "Does it say an acceptance entry or the spec itself looks wrong?",
	review: "Is it asking the owner to read a finished result and sign it off?",
};
async function triage(issue) {
	if ((issue.labels ?? []).includes("spike")) return false;
	const { comments } = await showIssue(issue.short_id);
	const since = comments.slice(comments.findLastIndex((c) => c.author === human) + 1);
	const question = since.at(-1);
	if (!question || since.some((c) => c.author === "build-loop")) return false;
	const questions = { technical: "Is this an engineering choice: code structure, which library or API, issue tracking, dependencies between tasks, or how to test?", ...humanKinds };
	const a = await judge({ "question from a coding agent": question.body.slice(-8000) }, questions);
	if (!a) return false;
	const yours = Math.max(...Object.keys(humanKinds).map((k) => a[k]));
	if (a.technical < 0.8 || yours >= 0.5) return false;
	await must(["kata", "label", "rm", issue.short_id, "needs-human", "--comment",
		`build-loop: this looks like a decision /build-loop-next's decision rule lets you make (technical ${a.technical.toFixed(2)}, ${human}'s kind ${yours.toFixed(2)}). Decide it, say what you decided and why, and carry on. If it really is ${human}'s call, add needs-human again and say which kind: product, copy or scope, money, accounts or credentials, a wrong acceptance entry, or a step at the computer.`], as("build-loop"));
	say(`${clock()}  ${blue("↩")} ${bold(issue.short_id)}  ${dim("question sent back to the agent: it's the agent's to decide")}`);
	return true;
}
function listWaiting() {
	if (!waiting.length) return say(dim("Nothing is waiting on you."));
	say(bold("Waiting on you:"), ...waiting.map((i, n) => `  ${yellow(`${n + 1}`)}  ${bold(i.short_id)}  ${i.title}${i.metadata?.["work.attention_msg"] ? `\n       ${dim(i.metadata["work.attention_msg"])}` : ""}`));
}

async function reply(issue) {
	const { comments } = await showIssue(issue.short_id);
	const question = questionOf(comments, human);
	// Newest comment already the human's: the reply went out but needs-human stayed. Don't post it twice.
	if (replied(comments, human)) {
		say(dim(`Your reply on ${issue.short_id} is already posted; removing needs-human again.`));
		await unlabel(issue.short_id);
		return tick();
	}
	unpin(); // the reply is typed under the question, not under the board; the next say() pins it again
	replying = true;
	for (const line of ["", `${bold(issue.short_id)}  ${issue.title}`,
		...(question ? [dim(`${question.author}, ${question.created_at.slice(0, 16).replace("T", " ")}:`), question.body.replace(/^/gm, "  ")] : []),
		"", dim("Your reply; an empty line ends it, an empty reply cancels:")]) console.log(line);
	const abort = new AbortController();
	cancelReply = () => abort.abort();
	const lines = [];
	try {
		for (;;) {
			const line = await rl.question(lines.length ? "  " : "› ", { signal: abort.signal });
			if (!line.trim()) break;
			lines.push(line);
		}
	} catch {
		lines.length = 0;
	} finally {
		replying = false;
		cancelReply = null;
	}
	if (lines.length) {
		await must(["kata", "comment", issue.short_id, "-m", lines.join("\n")], as());
		await unlabel(issue.short_id);
	} else say(dim("Not sent."));
	say(...held.splice(0));
	tick();
}
async function unlabel(id) {
	try {
		await must(["kata", "label", "rm", id, "needs-human"], as());
	} catch (e) {
		return say(red(`Your reply on ${id} is posted, but removing needs-human failed: ${e.message}`),
			dim(`Choose ${id} again to retry the removal (the reply isn't posted twice), or: kata label rm ${id} needs-human`));
	}
	counters.clearIssue(id);
	say(green(`Replied on ${id}; it's back in the queue.`));
}

function status() {
	const lines = [...running.values()].map((t) => `  ${roleTag(t.role)} ${bold(t.id)}  ${dim(`${t.state} ${mins(Date.now() - t.start)}`)}  ${t.title}`);
	const stuck = [...pending.values()].flatMap((t) => [`  ${yellow(t.state)} ${bold(t.id)}  ${dim(t.reason ?? t.lockPending ?? "")}`, ...(t.state === "blocked" ? clearSteps(t) : [])]);
	say(bold(`${running.size} of ${slots} slots busy${draining ? ", draining" : ""}${paused ? ", paused" : ""}`), ...lines, ...stuck,
		dim(`  ${config.lock ? `lock: ${holderNow || "free"} · ` : ""}main: ${checking ? "checking" : checks.label()} · infra failures: ${counters.state.infra} · this run: ${finished.length} sessions · waiting on you: ${waiting.length}`));
}
// What's happening now, pinned under the feed in a terminal: one row per running session, then what
// waits (on another session, on a recovery, on you).
function board() {
	const width = (process.stdout.columns || 80) - 1, now = Date.now();
	const label = checks.label();
	const main = checkingSha ? yellow(`checking ${checkingSha.slice(0, 8)}…`) : checks.state.broken ? red(label) : label === "ok" ? green("✓ ok") : dim(label);
	const icon = { running: green("▶"), finalizing: blue("⇢") };
	const free = slots - running.size;
	const rows = [
		dim("─".repeat(width)),
		[bold(name), `${running.size}/${slots} busy`, draining && yellow("draining"), paused && yellow("paused"), `main ${main}`, config.lock && `lock ${holderNow || "free"}`, `${finished.length} done`, counters.state.infra && red(`${counters.state.infra} infra failures`)].filter(Boolean).join(dim("  ·  ")),
		...[...running.values()].map((t) => ` ${icon[t.state] ?? dim("…")} ${roleTag(t.role)} ${bold(t.id)}  ${dim(mins(now - t.start).padStart(5))}  ${t.alerted ? yellow(t.alerted === "approval" ? "⚠ wants approval  " : "⚠ looks stuck  ") : ""}${t.title}`),
		...(free && !draining ? [` ${dim(`· ${free} idle${paused ? ": paused" : idle ? ": nothing is ready" : ""}`)}`] : []),
		...[...clashes].map(([id, c]) => ` ${dim("⏸")} ${bold(id)}  ${dim(`waits for ${c.with}: ${c.why}`)}`),
		...[...pending.values()].map((t) => ` ${yellow("⚠")} ${bold(t.id)}  ${yellow(t.state)}  ${dim(t.reason ?? t.lockPending ?? "")}`),
		`${waiting.length ? `${yellow(`⚑ ${waiting.length} waiting on you`)}  ` : ""}${dim("Enter: list · <n>: reply · s: details · q: drain, again detaches")}`,
	];
	return rows.map((r) => fit(r, width));
}
// What the board shows, as data, in loop.lock/board.json for `build-loop status --json`: rewritten
// when it changes, and gone with the lock when the loop exits.
let savedBoard = "";
function saveBoard() {
	const free = slots - running.size;
	const text = JSON.stringify({
		draining,
		paused,
		idle: free && !draining ? { slots: free, reason: paused ? "paused" : windowWait ? "waiting for a Tern window" : idle ? "nothing is ready" : null } : null,
		waitingForWindow: windowWait,
		waits: [...clashes].map(([id, c]) => ({ id, with: c.with, why: c.why })),
		alerts: Object.fromEntries([...running.values()].filter((t) => t.alerted).map((t) => [t.runId, t.alerted])),
		checking: checkingSha,
		waitingOnYou: waiting.map((i) => ({ id: i.short_id, title: i.title, why: i.metadata?.["work.attention_msg"] ?? null })),
	});
	if (text === savedBoard) return;
	try { atomicWrite(join(lockDir, "board.json"), text); savedBoard = text; } catch {} // a snapshot for readers only: the next change writes it again
}
setInterval(() => started && saveBoard(), 1000); // state no say() announced (an alert set after it was said)
if (tty) {
	setInterval(() => { if (rl && !replying && board().join("\n") !== shown) say(); }, 1000); // elapsed times, and state no say() announced
	process.stdout.on("resize", () => say()); // ponytail: lines a narrower pane wrapped are left behind; a full redraw if that bothers
}

function finishIfDone() {
	if (draining && !initializing && !admitting && !running.size && !checking && !finalizing.size) finish();
}
function finish() {
	rl?.close();
	rl = null;
	const counts = {};
	for (const r of finished) counts[outcomeOf(r)] = (counts[outcomeOf(r)] ?? 0) + 1;
	say("", bold(`This run: ${finished.length} sessions`) + (finished.length ? dim(` · ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(" · ")}`) : ""),
		...finished.map((r) => `  ${new Date(r.end).toTimeString().slice(0, 5)}  ${roleTag(r.role)} ${bold(r.id)}  ${dim(r.exit === -1 ? "tab closed" : r.exit ? `exited ${r.exit}` : [r.status, ...r.labels].join(", "))}`));
	listWaiting();
	for (const r of pending.values()) say(yellow(`Left for you: ${r.id} (${r.role}) ${r.state}: ${r.reason ?? r.lockPending}. Record ${join(records.dir, r.runId + ".json")}`));
	notify("The build loop stopped.");
	process.exit(pending.size ? 1 : 0);
}

// ── loop ────────────────────────────────────────────────────────────────────────────────────
async function tick() {
	if (ticking) return void (tickAgain = true); // a reply asked for it mid-tick: once more after this one
	ticking = true;
	try {
		void checkWaiting();
		void checkMain();
		for (const rec of [...running.values()].filter((r) => r.state === "finalizing")) void finalizeRun(rec);
		if (!draining) for (const rec of [...pending.values()].filter((r) => r.state === "recovery")) void finalizeRun(rec);
		await admit();
		if (!running.size && !idle && !draining && !paused && !windowWait) {
			idle = true;
			trace(`${clock()}  ${dim("Nothing is ready.")}${waiting.length ? ` ${yellow(`${waiting.length} waiting on you`)}${headless ? "" : ": press Enter."}` : ""}`);
			notify("Nothing is ready: waiting on you.");
		}
		finishIfDone();
	} catch (e) {
		say(red(`${clock()}  ${e.message}`), dim("       Trying again in a minute."));
	} finally {
		ticking = false;
		if (tickAgain) { tickAgain = false; setTimeout(tick, 0); }
	}
}

// ── watching sessions ───────────────────────────────────────────────────────────────────────
// Once a minute: a locked screen, a session waiting for you to approve something on screen,
// and a session whose screen hasn't changed for 15 minutes (45 if the model sees a long command
// running) get an alert. Only letters count as change, so clocks and spinners don't.
async function watch() {
	if (watching) return;
	watching = true;
	try {
		if (config.lock) holderNow = (await run([config.lock, "holder"])).out;
		const active = [...running.values()].filter((t) => t.state === "running");
		// Idle, nothing uses the screen: forget the last lock reading so the first watch after
		// sessions start alerts for a lock that began (or came back) while idle.
		if (!active.length) { screenLocked = false; return; }
		const locked = /"CGSSessionScreenIsLocked"=Yes/.test((await run(["ioreg", "-n", "Root", "-d1"])).out);
		if (locked && !screenLocked) alert("The screen is locked: sessions that use the screen can't see it. Unlock it.");
		screenLocked = locked;
		for (const t of active) {
			const r = await run(["tern", "capture", t.tab, "--surfaces"]);
			if (r.code) continue;
			const screen = r.out.split("\n").slice(-60).join("\n");
			const letters = screen.replace(/[^A-Za-z]/g, "");
			const state = { "terminal screen of an AI coding agent": screen.slice(-6000) };
			if (letters !== t.screen) {
				Object.assign(t, { screen: letters, changed: Date.now() });
				const a = await judge(state, { approval: "Is the agent waiting right now for a person to approve, allow or confirm something, such as taking control of the screen?" });
				if (a?.approval >= 0.8) {
					if (t.alerted !== "approval") alert(`${t.id} (${t.title}) is waiting for you to approve something in its tab.`);
					t.alerted = "approval";
				} else t.alerted = null;
				continue;
			}
			const still = (Date.now() - t.changed) / 60_000;
			if (t.alerted || still < 15) continue;
			const a = await judge(state, { busy: "Is a long-running command, such as a build, test run, download or training, still in progress?" });
			if ((a?.busy ?? 0) >= 0.5 && still < 45) continue;
			t.alerted = "stuck";
			alert(`${t.id} (${t.title}) hasn't changed for ${Math.round(still)} min: it looks stuck.`);
		}
	} finally { watching = false; }
}

// ── shutdown ────────────────────────────────────────────────────────────────────────────────
// The first interrupt (q, Ctrl-C), SIGTERM or SIGHUP drains: nothing new starts, no hand-offs,
// running sessions finish and are finalized (bounded retries, then blocked), then it exits. A
// second q or Ctrl-C detaches: exit now; every record is already on disk for the next loop.
function drain(why) {
	if (draining) return;
	draining = true;
	interrupts = 1; // whatever started the drain, the next q or Ctrl-C detaches
	stopCheck?.abort(); // a main check has no deadline: never let it hold the exit
	say(yellow(`${why ? `${why}. ` : ""}Draining: no new sessions; exiting once ${running.size} running session${running.size === 1 ? " is" : "s are"} finalized. ${headless ? "build-loop --stop --now" : "q or Ctrl-C again"} detaches and leaves them running.`));
	finishIfDone();
}
function interrupt() {
	if (cancelReply) return cancelReply();
	if (++interrupts > 1) {
		if (admitting) { // a claim may be mid-flight with no record yet: leaving now would orphan it
			interrupts = 1;
			return say(yellow("A claim is being recorded; press q or Ctrl-C again in a moment to detach."));
		}
		detach();
	}
	drain("");
}
function detach() {
	say(yellow(`Detaching: ${running.size} session${running.size === 1 ? "" : "s"} left running; the next loop picks them up.`));
	process.exit(0);
}
// build-loop --stop --now: a second q from another terminal. A claim in flight (or startup recovery)
// is let finish instead of refusing: nobody is at the keyboard to press again.
function detachIfAsked() {
	if (!detachAsked) return;
	if (!initializing && !admitting) return detach();
	if (detachAsked !== "told") say(yellow(`${clock()}  Asked to exit now: once the claim or startup recovery in flight is recorded.`));
	detachAsked = "told";
}
// --pause / --resume take effect here: on every admission check and once a second.
function checkPause() {
	const now = pausedNow();
	if (now === paused) return paused;
	paused = now;
	say(paused ? yellow(`${clock()}  ⏸ Paused: no new sessions or hand-offs; running sessions finish and are finalized. build-loop --resume resumes.`) : green(`${clock()}  ▶ Resumed`));
	if (!paused && !initializing) void tick();
	return paused;
}

// ── self-restart ────────────────────────────────────────────────────────────────────────────
// A merge fast-forwards the checkout this loop runs from. When its own files change, it stops
// admitting and, once nothing is half done (claim, finalization, reply, main check), releases the
// lock and exits RESTART: bin/build-loop starts it again with the same arguments, and startup
// recovery picks the running sessions up. A draining loop exits as it would anyway.
const RESTART = 75; // keep in step with bin/build-loop
function restartIfChanged() {
	if (draining) return;
	if (!restartPending) {
		try { if (toolHash(tool) === startHash) return; } catch { return; } // mid-checkout (a file vanished): look again next time
		restartPending = true;
		say(blue(`${clock()}  ↻ build-loop's own files changed: restarting onto them once nothing is half done`));
	}
	if (initializing || admitting || checking || replies || finalizing.size || [...running.values()].some((r) => r.state === "claiming")) return;
	say(blue(`${clock()}  ↻ restarting: ${running.size} running session${running.size === 1 ? "" : "s"} carr${running.size === 1 ? "ies" : "y"} over`));
	unpin();
	rl?.close();
	process.exit(RESTART);
}

Bun.spawn(["caffeinate", "-dims", "-w", String(process.pid)]); // the evaluator needs an awake, unlocked screen
started = true;
if (!headless) rl = createInterface({ input: process.stdin, output: process.stdout, prompt: dim("› ") });
rl?.on("SIGINT", interrupt);
rl?.on("line", (line) => {
	if (drawn) drawn++; // Enter moved the cursor below the prompt line: lift that line with the board
	const cmd = line.trim();
	if (!cmd || cmd === "l") return listWaiting();
	if (/^\d+$/.test(cmd)) {
		const issue = waiting[Number(cmd) - 1];
		if (!issue) return say(dim(`No issue ${cmd}; Enter lists them.`));
		replies++; // from the question until the reply is posted: no restart in between
		return reply(issue).catch((e) => say(red(e.message))).finally(() => replies--);
	}
	if (cmd === "s") return status();
	if (cmd === "q") return interrupt();
	say(dim("Enter: what's waiting on you · <number>: reply · s: status · q: drain and exit, again detaches"));
});
trace(`${bold(`${name} build loop`)}  ${dim(`${slots} slot${slots === 1 ? "" : "s"} · ${headless ? `headless, tabs in Tern session ${ternSession}` : "Enter: what's waiting on you · <number>: reply · s: status · q: drain and exit, again detaches"}`)}`);

// ── recovery of what an earlier loop left ───────────────────────────────────────────────────
{
	const { records: saved, unreadable } = records.load();
	if (unreadable.length) fail(`Refusing to start: unreadable run record${unreadable.length === 1 ? "" : "s"} (can't tell which issue or process is live):\n  ${unreadable.join("\n  ")}\nLeft untouched. Check them, then fix or delete them and start again.`);
	for (const rec of saved) {
		if (rec.state === "blocked" || rec.state === "recovery") { pending.set(rec.runId, rec); continue; }
		// The loop died around next-issue --claim, whose process may outlive it and still claim: only a human can say it's over.
		if (rec.state === "claiming") { block(rec, `the loop stopped while next-issue was claiming ${rec.id}; the claim may exist, may be half set up, or may still land`); continue; }
		if (rec.state === "claimed" || (rec.state === "launching" && !rec.launch?.typing)) { // never reached the shell: nothing ran
			if (rec.tab) await closeTab(rec.tab, rec.id);
			await unreserve(rec);
			continue;
		}
		running.set(rec.runId, rec);
		if (rec.state === "finalizing") { trace(`${clock()}  ${blue("↻")} ${roleTag(rec.role)} ${bold(rec.id)}  ${dim("finishing its completion")}`); finalizeRun(rec); continue; }
		const code = readStatus(rec.statusFile);
		const alive = rec.tab ? await tabAlive(rec.tab) : false;
		if (rec.state === "launching" && code === null && alive !== true) { block(rec, "launch state unknown and its tab is gone"); continue; }
		if (rec.state === "launching") { rec.state = "running"; rec.notes.push("launch was interrupted: adopted its running tab"); records.save(rec); }
		trace(`${clock()}  ${blue("↻")} ${roleTag(rec.role)} ${bold(rec.id)}  ${rec.title}  ${dim("picked up from the last run")}`);
		watchExit(rec);
	}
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

setInterval(tick, 60_000);
setInterval(checkPause, 1000);
setInterval(checkWindow, 2000);
setInterval(restartIfChanged, 5_000); // hashing a few dozen small files is cheap; a restart lands well within a tick
setInterval(() => watch().catch((e) => say(red(`watching: ${e.message}`))), 60_000);
woken = () => { applyClears(statusDir, counters); tick(); };
checkPause(); // a self-restarted loop says it is still paused
initializing = false;
throughStartup = true;
rmSync(startErrorFile, { force: true });
detachSoon = detachIfAsked;
detachIfAsked();
finishIfDone();
tick();
