// roundhouse verify [--fresh] [--main] [--pre] [--for <label>] [--timeout <seconds>]: runs the configured check once,
// holding one of the verification slots, so the expensive checks that compete for this machine run at most
// `checks.concurrent` at a time, per repo or across every repo on the machine (`checks.scope`). Every check
// roundhouse runs or asks for goes through here: a managed generator's check (it calls the `verify` tool, omp/extensions/verify.js,
// which runs this with --pre), roundhouse merge's main-owned check (--main: the check committed on main, not HEAD's) and the loop's main check.
// It runs that committed .roundhouse.json check (`sh -c`, at the checkout's root) and nothing else: it takes no
// command, so a hold is exactly one run of the check. Another run (a retry, a benchmark's next sample) is another
// call, which queues again. The slots are read from main's committed .roundhouse.json (HEAD's when main has none),
// so a branch can't widen its own gate; a bad `checks` runs nothing.
//
// The slots live in verifyDir (src/loop/core.js): <git common dir>/roundhouse/verify in repo scope, $XDG_STATE_HOME
// (else ~/.local/state)/roundhouse/verify in machine scope, shared by every repo that says machine; a repo uses
// slots 0..concurrent-1 there. Slot k is flock(2) on lock.<k>, taken by lockf(1) or flock(1) (fileLock) on a descriptor this
// process keeps open and its command never inherits. A guard (a small sh, in a process group of its own)
// shares that descriptor while the command runs: if this process dies without seeing its command exit
// (a SIGKILL), the guard sees its stdin close, TERMs the command's process group (KILL after 10 s) and
// keeps the slot until that whole group has gone, so no extra check ever starts beside a live one. The kernel
// drops the lock once both are gone, so a dead holder never wedges the next one, no lock file is ever
// removed, and no other process can release it while its holder lives. The command runs in a process group
// of its own; the signals that end this process are passed on to that group. On Windows the slot is a byte-range lock
// on lock.<k> held by a powershell process (fileLock), which is the guard too: it stops the command's whole process
// tree, orphans included, and holds the slot until it is gone (windowsLock).
// ponytail: a SIGKILL in the instant between spawning the command and telling the guard its pid leaves
// that command running outside the lock; spawn the command from the guard if that ever matters.
//
// Every check queues: it takes a ticket, wait-<arrival ms>-<pid>.json beside the slots, and asks for a slot only
// while fewer live tickets are ahead of it than its slots have no live holder, so checks get them in the order
// they asked (flock alone would let a newcomer, such as a holder's own next call, take one first; a dead waiter's
// ticket is skipped, and so is one whose heartbeat, rewritten every 10 s while it waits, is over 60 s old, whatever
// its reused pid says), except as follows (queueRank in src/loop/core.js). A waiting merge's check (--main, or --for
// "merge <branch>": roundhouse merge's) goes ahead of waiting session checks, merges among themselves in arrival order,
// but only 3 merges may start ahead of a session check after it asked: then it takes its arrival place among the merges.
// The loop's main check (--for "main check") goes after every waiting merge and session check, however each arrived, so with
// the line busy it runs once, on main's tip, when the line empties; it can't be starved: once it has waited 15 min it takes
// its arrival place among the session checks (under the 1800 s wait, so the loop's retry never restarts it). While main is
// recorded failing (checks.json has a repair issue when it takes its ticket) it goes ahead with the merges instead: admission
// is narrowed to the repair issue until it passes, so each minute it waits is idle slots. So a waiter only polls (each
// free slot with fileLock, every 200 ms) and, having got one, lets it go again if a merge got ahead meanwhile
// and no other slot is left for it. A free slot with nobody ahead is taken silently. A wait says its place in line
// and who holds its slots (another repo's named by its repo) on stderr (again when its place changes) and in
// feed.jsonl; while it holds slot k, holder.<k>.json ({pid, guard, for, session, issue, repo, common, slot, since, cwd}).
// status --json reports the live ones, the waits in line order with their positions, through verifyState in
// src/loop/core.js, and the Roundhouse block shows them. The hold ends as the check exits: the holder file goes and the
// slot is released before the result is recorded. --for names it (default: the issue of $ROUNDHOUSE_SESSION,
// else the checkout's folder). The wait is bounded: --timeout, else $ROUNDHOUSE_VERIFY_TIMEOUT, else max(1800, 1.5 × checks.timeout) s; giving
// up runs nothing and exits 75 naming the holders. SIGINT, SIGTERM or SIGHUP cancel: a wait ends at once; a
// running command is sent the signal and the slot is kept until it exits. Every exit removes this process's own
// ticket and holder files. Exit: the check's status (128+n for a signal), 75 on timeout, 2 on a usage error or a command.
// checks.timeout (seconds, default 1200; .roundhouse.json replaces it) bounds the run itself: the command's process group
// is TERMed when it passes (KILL 10 s later) and verify exits 124, recording that exit, so no pass stands for the commit.
// A check that ends after that TERM, or after a signal verify passed on, has its group KILLed before the slot is released,
// so a member that ignored the signal never runs beside the next check.
// Clean, successful checks equal to HEAD's are signed and shared by SHA across this repo's worktrees (in
// <git common dir>/roundhouse/verify whatever the scope). --fresh skips reuse. The signing key is initialized only
// under a slot; lookup is repeated after waiting. Each recorded result prunes results/ to the newest KEEP (200) by mtime.
// Every verify that took a ticket or reused a pass leaves one line in <git common dir>/roundhouse/times.jsonl (core.js
// timesFile: its kind, when it asked, its wait in line, its check's run time and outcome), which `roundhouse checks` reads.
//
// --pre (the generator's verify tool always passes it) runs HEAD's committed `precheck` instead, when it has one: the
// fast part of the check, which a generator hands off on while the full check runs at merge. Prechecks have a line of
// their own (precheckDir: one slot per repo, whatever checks.scope says, same tickets and holder files), so a precheck
// never waits behind a full check and two of one repo never run at once. Its result is never recorded or reused, so a
// precheck pass never stands in for the check. It says `roundhouse verify: precheck …` on stderr before anything else,
// which is how the tool names what ran. With no precheck at HEAD, --pre is a plain verify.
//
// startVerify(deps) runs one verify in this process and returns its handle at once. Every effect goes through
// deps, so tests run what verify decides (who is next in line, when a wait gives up, what a timeout does, what
// may be reused) in-process with fakes and a fake clock (test/verify-harness.js); bin/roundhouse passes the real
// ones and wires the process's signals.
//   argv: its arguments as after `roundhouse` (verify [--fresh] …); cwd: where it was started; env: its
//   environment, which its commands get; run(cmd, opts): git, with runCommand's options and result;
//   spawn(file, args, opts): the guard and the check, as node's child_process.spawn;
//   flock(file): asks once for the lock on that file, without waiting: { code: 0, fd, release } once it is ours
//     (release gives it up; fd is what the guard shares; on Windows pid and guard(pid) instead of fd: the holder
//     process, which guards the check itself), { code: 75 } while another holds it, { code, error } otherwise;
//   clock: { now, setTimeout, clearTimeout }; pid: the pid its ticket, holder file and result name;
//   alive(pid): whether that process lives (the tickets and holders this verify counts); kill(pid, signal): stops its
//   check's process tree (killTree: the process group on macOS and Linux, taskkill on Windows); exit(code): called once when it ends, after its cleanup;
//   stdout(text), stderr(text): what it prints (the check's own output is the spawned command's); platform:
//   process.platform's names, which pick the sh the check runs with (findShell: on Windows PATH's, else Git for
//   Windows' own) and whether it gets a process group.
// The handle: exited (a promise of that code), code (once it ended), signal(name) (SIGINT, SIGTERM and SIGHUP as
// above; before it handles them, and for any other, it ends with 128+n) and cleanup() (what an exit releases: its
// ticket and holder file, its guard, a slot it still holds).
import { spawn as nodeSpawn } from "node:child_process";
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { constants } from "node:os";
import { basename, join } from "node:path";
import { killTree, onExit, runCommand } from "../runtime/command.js";
import { appendFeed, atomicWrite, committedChecks, findShell, inLine, lockTool, MAIN_CHECK, NO_SHELL, noLockTool, pidAlive, precheckDir, readJson, readJsonSafe, repoName, sessionIssue, SHELL_NEXT, staleTicket, TICKET_BEAT, TIMES_CAP, timesFile, verifyDir, verifyHeld, verifyHolder, verifyState, verifyWait } from "../loop/core.js";

const usage = "usage: roundhouse verify [--fresh] [--main] [--pre] [--for <label>] [--timeout <seconds>]";
const exitFor = (sig) => 128 + (constants.signals[sig] ?? 0);
const STOPPED = Symbol("stopped"); // what an exit throws, so nothing after it runs (process.exit doesn't return)
const KEEP = 200; // recorded results kept, newest by mtime
// The guard: fd 3 is the slot's lock; its stdin closes when this process is gone, however it went.
const GUARD = `read c || exit 0
read x
kill -0 -"$c" 2>/dev/null || exit 0
kill -TERM -"$c" 2>/dev/null; n=0
while kill -0 -"$c" 2>/dev/null; do sleep 0.2 3>&-; n=$((n+1)); [ $n = 50 ] && kill -KILL -"$c" 2>/dev/null; done`;

// flock(2) on file through the lock tool (lockTool: lockf, else flock) on a descriptor of this process (its fd 3), asked
// once without waiting: both lock the descriptor they're given and exit 75 while another holds it (flock's -E). The
// lock is the open file description's: it lasts until every descriptor on it is closed, this one and the guard's.
// Its exit is read through onExit: a lost exit event would leave a waiter asking for good, its ticket holding its place.
// With neither tool on PATH: { code: 127, error } naming both and the next step; nothing is opened.
// On Windows (platform win32), windowsLock below instead.
export function fileLock(file, which = Bun.which, platform = process.platform) {
	const tool = lockTool(which, platform);
	if (!tool) return Promise.resolve({ code: 127, error: noLockTool(platform).join(". ") });
	if (platform === "win32") return windowsLock(file, which(tool));
	return new Promise((resolve) => {
		const fd = openSync(file, "a");
		let done = false;
		const end = (r) => {
			if (done) return;
			done = true;
			stop();
			if (r.code !== 0) closeSync(fd);
			resolve(r);
		};
		const p = nodeSpawn(which(tool), tool === "lockf" ? ["-s", "-t", "0", "3"] : ["-n", "-E", "75", "3"], { stdio: ["ignore", "ignore", "inherit", fd] });
		const stop = onExit(p, (code, signal) => end(code === 0 ? { code, fd, release: () => closeSync(fd) } : { code: code ?? exitFor(signal) }));
		p.on("error", (e) => end({ code: 127, error: `can't run ${tool}: ${e.message}.` }));
	});
}

// Windows has no flock(2) and no lockf or flock: the lock is LockFileEx's exclusive byte-range lock (.NET's
// FileStream.Lock) on one byte at 2^62, far past anything written to the file, which is opened sharing read, write and
// delete, so its own bytes stay usable (merge keeps its holder's line there). A powershell process (Windows ships it;
// detached, so no job object of ours takes it down with us) takes it, asked once: 75 on a lock violation, else
// it prints ok and holds it while it reads its stdin. release() tells it "release"; its stdin closing without that (this
// process died, however) ends it too, and Windows drops the lock with it. Held: { code: 0, pid, guard, release }.
// guard(pid) makes it verify's guard: if its stdin then closes without "release", it first stops every process
// descended from pid (by Win32_Process's parent links, created since pid started, so the check's processes are found
// even after its sh is gone, which taskkill /T misses) and waits until none is left; the slot stays held until then.
// ponytail: a powershell start per ask (about 0.3 s): a waiter polls slower than with lockf; an in-process
// LockFileEx (bun:ffi) would remove it, if that ever matters.
// ponytail: a descendant whose own parent exited before the guard looked is missed, and pid's reuse once it exited isn't
// checked; a Job Object would catch both, if bun ever offers one.
const LOCK_SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue' # its stderr is closed once it holds the lock: nothing may write there
try {
	$f = [IO.File]::Open($env:ROUNDHOUSE_LOCK_FILE, 'OpenOrCreate', 'ReadWrite', 'ReadWrite, Delete')
	$f.Lock(4611686018427387904, 1)
} catch {
	$e = $_.Exception
	while ($e.InnerException) { $e = $e.InnerException }
	if (($e.HResult -band 0xFFFF) -in 32, 33) { exit 75 }
	[Console]::Error.WriteLine($e.Message)
	exit 1
}
[Console]::Out.WriteLine('ok')
[Console]::Out.Flush()
$c = 0
while ($true) {
	$l = [Console]::In.ReadLine()
	if ($null -eq $l) { break }
	if ($l -eq 'release') { exit 0 }
	$c = [int]$l
	$born = $null
	try { $born = (Get-CimInstance Win32_Process -Filter ('ProcessId=' + $c)).CreationDate } catch {}
	if (-not $born) { $born = (Get-Date).AddSeconds(-5) }
}
if (-not $c) { exit 0 }
$tree = @{ $c = $true }
while ($true) {
	$all = @(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, CreationDate -ErrorAction SilentlyContinue)
	do {
		$n = $tree.Count
		foreach ($p in $all) { if ($tree.ContainsKey([int]$p.ParentProcessId) -and $p.CreationDate -ge $born -and [int]$p.ProcessId -ne $PID) { $tree[[int]$p.ProcessId] = $true } }
	} while ($tree.Count -ne $n)
	$live = @($all | Where-Object { $tree.ContainsKey([int]$_.ProcessId) })
	if ($live.Count -eq 0) { exit 0 }
	foreach ($p in $live) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
	Start-Sleep -Milliseconds 200
}`;
function windowsLock(file, powershell) {
	return new Promise((resolve) => {
		let done = false, said = "", err = "";
		const end = (r) => {
			if (done) return;
			done = true;
			stop();
			resolve(r);
		};
		const p = nodeSpawn(powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(LOCK_SCRIPT, "utf16le").toString("base64")], {
			stdio: ["pipe", "pipe", "pipe"], detached: true, windowsHide: true, env: { ...process.env, ROUNDHOUSE_LOCK_FILE: file },
		});
		p.stdout.setEncoding("utf8").on("data", (t) => {
			if (!/^ok\r?$/m.test(said += t)) return;
			p.stdout.destroy();
			p.stderr.destroy();
			p.unref(); // a lock never keeps its owner running
			end({ code: 0, pid: p.pid, guard: (pid) => p.stdin.write(`${pid}\n`), release: () => { try { p.stdin.end("release\n"); } catch {} } });
		});
		p.stderr.setEncoding("utf8").on("data", (t) => { err += t; });
		const stop = onExit(p, (code) => end(code === 75 ? { code } : { code: code || 1, error: `powershell couldn't lock ${file}${err.trim() ? `: ${err.trim()}` : ""}.` }));
		p.on("error", (e) => end({ code: 127, error: `can't run powershell: ${e.message}.` }));
	});
}

export function startVerify({ argv, cwd = process.cwd(), env = process.env, run = runCommand, spawn = nodeSpawn, flock = fileLock, clock = { now: Date.now, setTimeout, clearTimeout }, pid = process.pid, alive = pidAlive, platform = process.platform, kill = (p, signal) => killTree(p, signal, { platform }), exit = (code) => process.exit(code), stdout = console.log, stderr = console.error }) {
	let resolveExit;
	const handle = { exited: new Promise((r) => { resolveExit = r; }), handlers: {}, cleanups: [] };
	// A signal before verify handles it meets its default action, as a process's would: it ends.
	handle.signal = (name) => (handle.handlers[name] ?? (() => handle.end(exitFor(name))))();
	handle.cleanup = () => { for (const f of handle.cleanups.splice(0)) try { f(); } catch {} };
	handle.end = (code) => {
		if (handle.code !== undefined) return;
		handle.code = code;
		handle.cleanup();
		resolveExit(code);
		exit(code);
	};
	verify({ argv, cwd, env, run, spawn, flock, clock, pid, alive, kill, platform, stdout, stderr }, handle).catch((e) => {
		if (e === STOPPED) return;
		stderr(`roundhouse verify: ${e?.stack ?? e}`);
		handle.end(1);
	});
	return handle;
}

async function verify({ argv, cwd: start, env, run, spawn, flock, clock, pid, alive, kill, platform, stdout, stderr }, handle) {
	// Once it has ended nothing more happens, as with a process that's gone: what a command in flight brings back is dropped.
	const gone = () => handle.code !== undefined;
	const up = (v) => { if (gone()) throw STOPPED; return v; };
	const quit = (code) => { handle.end(code); throw STOPPED; };
	const die = (text, code = 1) => { stderr(text); quit(code); };
	const timers = new Set();
	handle.cleanups.push(() => { for (const t of timers) clock.clearTimeout(t); });
	const after = (fn, n) => { const t = clock.setTimeout(() => { timers.delete(t); if (!gone()) fn(); }, n); timers.add(t); };

	let label = null, timeout = env.ROUNDHOUSE_VERIFY_TIMEOUT || null, fresh = false, fromMain = false, wantPre = false, command = false;
	for (let a = argv.slice(1), i = 0; i < a.length; i++) {
		if (a[i] === "--for" && i + 1 < a.length) label = a[++i];
		else if (a[i] === "--timeout" && i + 1 < a.length) timeout = a[++i];
		else if (a[i] === "--fresh") fresh = true;
		else if (a[i] === "--main") fromMain = true;
		else if (a[i] === "--pre") wantPre = true;
		else if (a[i] === "--") { command = true; break; }
		else if (a[i] === "--help" || a[i] === "-h") { stdout(usage); quit(0); }
		else die(`roundhouse verify: unknown argument '${a[i]}'; ${usage}; nothing ran.`, 2);
	}
	if (fromMain && wantPre) die(`roundhouse verify: --pre runs HEAD's precheck, --main main's check: not both. ${usage}; nothing ran.`, 2);
	if (timeout !== null && !/^\d+$/.test(timeout)) die(`roundhouse verify: the timeout must be whole seconds, got '${timeout}'; nothing ran.`, 2);

	const here = { cwd: start, env };
	const git = async (...a) => {
		const r = up(await run(["git", ...a], here));
		if (r.code) die(`roundhouse verify: ${(r.err || `git ${a.join(" ")} exited ${r.code}`).replace(/\s*\n\s*/g, "; ")}; nothing ran.`);
		return r.out;
	};
	const common = await git("rev-parse", "--path-format=absolute", "--git-common-dir");
	const root = await git("rev-parse", "--show-toplevel"), cwd = root;
	const snapshot = async () => {
		const head = up(await run(["git", "rev-parse", "--verify", "--quiet", "HEAD^{commit}"], here));
		const status = up(await run(["git", "status", "--porcelain=v1", "--untracked-files=all"], here));
		const end = up(await run(["git", "rev-parse", "--verify", "--quiet", "HEAD^{commit}"], here));
		const sha = !head.code && !end.code && head.out === end.out && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head.out) ? head.out : null;
		return { sha, clean: !!sha && !status.code && !status.out };
	};
	// The check committed at rev (a SHA, or main), with the whole config, or why there is none.
	const committed = async (rev, name) => {
		if (!rev) return { check: null, config: null, problem: "HEAD has no committed .roundhouse.json check" };
		const file = up(await run(["git", "show", `${rev}:.roundhouse.json`], here));
		if (file.code) return { check: null, config: null, problem: `can't read .roundhouse.json at ${name}: ${file.err}` };
		let config;
		try { config = JSON.parse(file.out); } catch { return { check: null, config: null, problem: `.roundhouse.json at ${name} isn't valid JSON` }; }
		const check = config?.check;
		return typeof check === "string" && check.trim() ? { check, config, problem: null } : { check: null, config, problem: `.roundhouse.json at ${name} has no check` };
	};
	let cmd = null, pre = null; // pre: whether this verify runs the precheck, settled by the first prepare (it picks the line)
	const prepare = async () => {
		const state = await snapshot();
		const head = await committed(state.sha, state.sha?.slice(0, 8));
		const own = fromMain ? await committed("refs/heads/main", "main") : head;
		const precheck = wantPre ? head.config?.precheck : undefined;
		if (precheck !== undefined && (typeof precheck !== "string" || !precheck.trim())) die(`roundhouse verify: .roundhouse.json at ${state.sha?.slice(0, 8)} has a precheck that isn't a command; nothing ran.`);
		pre ??= precheck !== undefined;
		if (pre && precheck === undefined) die(`roundhouse verify: .roundhouse.json at ${state.sha?.slice(0, 8)} no longer has a precheck; nothing ran.`);
		if (!pre && !own.check) die(`roundhouse verify: ${own.problem}; nothing ran.`);
		cmd = ["sh", "-c", pre ? precheck : own.check];
		return { ...state, check: own.check, configured: own.check === head.check };
	};
	if (command) {
		const own = fromMain ? await committed("refs/heads/main", "main") : await committed((await snapshot()).sha, "HEAD");
		die(`roundhouse verify runs only the configured check, ${own.check ? `\`${own.check}\`` : "`check`"} in .roundhouse.json${fromMain ? " on main" : ""}, and takes no command; nothing ran. Run other commands outside it; another run of the check is another roundhouse verify call.`, 2);
	}
	const session = env.ROUNDHOUSE_SESSION || null;
	const issue = sessionIssue(session);
	label ??= issue ?? basename(cwd);

	const dir = join(common, "roundhouse/verify"), keyFile = join(dir, "key"), results = join(dir, "results");
	const readKey = () => {
		try { const key = readFileSync(keyFile); return key.length === 32 ? key : null; } catch { return null; }
	};
	const signature = (key, payload) => createHmac("sha256", key).update(JSON.stringify(payload)).digest("hex");
	const reuse = (state, key) => {
		if (pre || fresh || !state.sha || !state.clean || !state.configured || !key) return false;
		try {
			const record = readJson(join(results, `${state.sha}.json`));
			if (!record || Array.isArray(record)) return false;
			const { signature: mac, ...payload } = record;
			if (payload.sha !== state.sha || payload.clean !== true || payload.configured !== true || payload.check !== state.check || payload.exit !== 0
				|| JSON.stringify(payload.command) !== JSON.stringify(["sh", "-c", state.check]) || typeof payload.cwd !== "string"
				|| typeof payload.by !== "string" || !Number.isSafeInteger(payload.pid) || payload.pid <= 0
				|| typeof payload.run !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(payload.run)
				|| !(payload.session === null || typeof payload.session === "string")
				|| typeof payload.at !== "string" || new Date(payload.at).toISOString() !== payload.at
				|| typeof mac !== "string" || !/^[0-9a-f]{64}$/.test(mac)
				|| !timingSafeEqual(Buffer.from(mac, "hex"), Buffer.from(signature(key, payload), "hex"))) return false;
			stdout(`check passed at ${state.sha} (run ${payload.at}, by ${payload.by}); not rerun`);
			return true;
		} catch { return false; }
	};
	let before = await prepare();
	if (pre) stderr(`roundhouse verify: precheck \`${cmd[2]}\`, not the check; the full check runs at merge.`);
	// Its entry in times.jsonl (core.js timesFile), best effort: a lost line costs a figure, never the check.
	const kind = pre ? "precheck" : fromMain || /^merge /.test(label) ? "merge" : label === MAIN_CHECK ? "main" : "check";
	const time = (at, wait, run, outcome) => { try { appendFeed(timesFile(common), { kind, at: new Date(at).toISOString(), wait, run, outcome }, TIMES_CAP); } catch {} };
	if (reuse(before, readKey())) { time(clock.now(), null, null, "reused"); quit(0); }
	const sh = findShell(platform, (n) => Bun.which(n, { PATH: env.PATH ?? "" })).path;
	if (!sh) die(`roundhouse verify: can't run sh: ${NO_SHELL}. ${SHELL_NEXT} Nothing ran.`);
	// The slots: main's committed checks (HEAD's when main has no .roundhouse.json) over the user config's, read once, before the wait.
	const policy = (await committed("refs/heads/main", "main")).config ?? (await committed(before.sha, "HEAD")).config;
	const merged = committedChecks(policy?.checks, env);
	if (merged.problem) die(`roundhouse verify: ${merged.problem}; nothing ran.`);
	// A precheck's line is the repo's own, one at a time: it never waits behind a full check.
	const checks = { ...merged.checks, ...(pre && { concurrent: 1, scope: "repo" }) }, repo = repoName(common);
	const slotDir = pre ? precheckDir(common) : verifyDir(common, checks, env), what = pre ? "the precheck" : "verification";
	timeout ??= String(verifyWait(checks)); // no --timeout or env var: it follows checks.timeout
	mkdirSync(dir, { recursive: true, mode: 0o700 }); // 0700: its key, holders and tickets are this user's alone
	mkdirSync(slotDir, { recursive: true, mode: 0o700 });
	// A waiter killed outright leaves its ticket; readers already skip it, this keeps the folder small. A ticket's name
	// holds its arrival ms and pid, a pair no later process gets, so a name pruned here is never a live waiter's; nor is
	// a ticket whose heartbeat went stale (staleTicket: its pid may be another process's now).
	for (const n of readdirSync(slotDir)) {
		const owner = Number(/^wait-(?:\d+-)?(\d+)\.json$/.exec(n)?.[1]);
		if (owner && (!alive(owner) || staleTicket(readJsonSafe(join(slotDir, n), null), clock.now()))) rmSync(join(slotDir, n), { force: true });
	}
	const since = clock.now();
	const lockFile = (k) => join(slotDir, `lock.${k}`), waitFile = join(slotDir, `wait-${since}-${pid}.json`);
	let hold = null, slot = null, holderFile = null; // the slot this verify holds, once it does
	const merge = fromMain || /^merge /.test(label);
	// While main is recorded failing (checks.json has a repair issue) the loop's main check is what reopens admission: its ticket says so, read once.
	const repair = label === MAIN_CHECK && !!readJsonSafe(join(common, "roundhouse/checks.json"), null)?.repair?.issue;
	const me = (since, extra) => JSON.stringify({ pid, for: label, session, issue, repo, common, since, cwd, ...(merge ? { merge } : {}), ...(repair ? { repair } : {}), ...extra });
	const feed = (level, text) => { try { appendFeed(join(common, "roundhouse/feed.jsonl"), { time: new Date(clock.now()).toISOString(), level, issue, text }); } catch {} };
	const dropHolder = () => { try { if (holderFile && readJson(holderFile)?.pid === pid) rmSync(holderFile, { force: true }); } catch {} };
	// What the process's exit releases: its ticket, its holder file, and (the kernel's part) a slot it still holds.
	handle.cleanups.push(() => {
		rmSync(waitFile, { force: true });
		dropHolder();
		hold?.release();
		hold = null;
	});

	let child = null, asking = false, said = null, stopped = false; // said: the place in line this wait last reported, null before it waited
	for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) handle.handlers[sig] = () => {
		if (child) { stopped = true; try { kill(child.pid, sig); } catch {} return; } // the command decides when it's done; the slot stays ours until then
		if (asking || said !== null) feed("warn", `${label}: verification cancelled (${sig}) while waiting; nothing ran`);
		time(since, clock.now() - since, null, "interrupted");
		handle.end(exitFor(sig));
	};

	// The queue: the ticket is taken before anything else, so checks reach the slots in the order they arrived. A waiter
	// asks the kernel for a slot (fileLock, whose tool wakes its waiters in no particular order) only while fewer waiters are
	// ahead of it than its slots have no live holder; the rest watch their place. A ticket never grants a slot: it only
	// decides who may ask for one. The ticket is rewritten with seen (its heartbeat, every TICKET_BEAT) and bumped: how
	// many merges have started a check since it asked (each holder file a merge wrote after its arrival, counted once),
	// which queueRank caps at MERGE_BUMPS.
	const bumps = new Set();
	let beat = since;
	const ticket = () => { beat = clock.now(); atomicWrite(waitFile, me(since, { seen: beat, ...(bumps.size ? { bumped: bumps.size } : {}) })); };
	ticket();
	const deadline = since + Number(timeout) * 1000;
	const state = () => verifyState(slotDir, { ...checks, repo, common, alive }, clock.now());
	const position = (s = state()) => s.waiting.find((w) => w.pid === pid)?.position;
	const free = (s) => Array.from({ length: checks.concurrent }, (_, k) => k).filter((k) => !s.holders.some((h) => h.slot === k));
	const held = () => verifyHeld(state(), (h) => verifyHolder(h, common));
	let got = null;
	// Asks for a slot while its turn: 0 once one is ours and we may still keep it, null to keep waiting. The first in line
	// asks whatever the holder files say (a stale one never wedges the line); the ones behind only while the holder
	// files leave a slot for each waiter ahead of them. Every slot is asked in order: the kernel alone grants it.
	const take = async () => {
		const s = state(), place = position(s);
		if (!place || place > Math.max(1, free(s).length)) return null;
		for (let k = 0; k < checks.concurrent; k++) {
			asking = true;
			const r = await flock(lockFile(k));
			asking = false;
			if (gone()) { r.release?.(); throw STOPPED; } // cancelled while it asked: a slot granted meanwhile goes back
			if (r.error) die(`roundhouse verify: couldn't take a verification slot: ${r.error} Nothing ran.`);
			if (r.code === 0) {
				const now = state(), p = position(now);
				// a merge got ahead while we asked: keep this slot only if one is left for each waiter ahead
				if (p && p - 1 <= free(now).filter((x) => x !== k).length) { hold = r; slot = k; return 0; }
				r.release();
				return null;
			}
			if (r.code !== 75) return r.code;
		}
		return null;
	};
	while (got === null) {
		const s = state(), place = position(s);
		if (!place) { ticket(); continue; } // someone deleted our ticket: it keeps its place
		const merged = s.holders.filter((h) => h.merge === true && h.since >= since && !bumps.has(`${h.pid}-${h.since}`));
		for (const h of merged) bumps.add(`${h.pid}-${h.since}`);
		if (merged.length || clock.now() - beat >= TICKET_BEAT) ticket();
		if (said === null && (got = await take()) !== null) break; // nobody ahead and a slot free: taken silently
		const now = position() ?? place;
		if (now !== said) { // every new place is said before a slot is asked for in it
			const text = `waiting for ${what}: ${inLine(now)}, ${held()}`;
			feed("info", `${label}: ${text}`);
			stderr(`roundhouse verify: ${text}${said === null ? `; giving up after ${timeout}s` : ""}.`);
			said = now;
		}
		if ((got = await take()) !== null) break;
		if (deadline - clock.now() <= 0) got = 75;
		else up(await new Promise((r) => after(r, 200)));
	}
	if (got === 75) {
		const text = `${label}: gave up after ${timeout}s waiting for ${what}, ${held()}; nothing ran. Holders keep their slots while they live: retry later, or raise ROUNDHOUSE_VERIFY_TIMEOUT.`;
		feed("warn", text);
		time(since, clock.now() - since, null, "gave-up");
		die(`roundhouse verify: ${text}`, 75);
	}
	if (got !== 0) die(`roundhouse verify: couldn't take a verification slot in ${slotDir} (${lockTool(Bun.which, platform)} exited ${got}); nothing ran.`);
	// Name the new holder before leaving the line, so the waits behind, told their new place, never see the slot unheld.
	holderFile = join(slotDir, `holder.${slot}.json`);
	const heldSince = clock.now(); // kept when the file is rewritten: a waiter counts a merge once, by pid and since
	atomicWrite(holderFile, me(heldSince, { slot }));
	rmSync(waitFile, { force: true });
	const waited = clock.now() - since;
	if (said !== null) feed("info", `${label}: ${what} starts after waiting ${Math.round(waited / 1000)}s`);
	before = await prepare(); // the checkout may have changed while this verify waited
	if (reuse(before, readKey())) { time(since, waited, null, "reused"); quit(0); }
	let key = null;
	if (before.sha && !pre) { // a precheck's result is never recorded: it must not stand in for the check
		key = readKey();
		if (!key) {
			let keyFd;
			try {
				key = randomBytes(32);
				keyFd = openSync(keyFile, "wx", 0o600);
				writeFileSync(keyFd, key);
				fsyncSync(keyFd);
			} catch (e) {
				if (e.code !== "EEXIST") die(`roundhouse verify: can't initialize its signing key: ${e.message}; nothing ran.`);
				// another holder's first check created it a moment ago: use its key once it has been written
				const until = clock.now() + 5000;
				while (!(key = readKey())) {
					if (clock.now() >= until) die(`roundhouse verify: its signing key ${keyFile} is still incomplete after 5s; nothing ran.`);
					up(await new Promise((r) => after(r, 50)));
				}
			}
			finally { if (keyFd !== undefined) closeSync(keyFd); }
		}
		mkdirSync(results, { recursive: true, mode: 0o700 });
	}
	const runId = randomUUID();
	// From here its end comes from the check's exit (or a signal once that has gone), never from this function returning.
	const fail = (text, code) => { if (gone()) return; stderr(text); handle.end(code); };
	// On Windows the lock's own holder is the guard (hold.guard: windowsLock); elsewhere a sh sharing its descriptor.
	const guard = hold.guard ? null : spawn("sh", ["-c", GUARD], { stdio: ["pipe", "ignore", "ignore", hold.fd], detached: true });
	guard?.on("error", (e) => fail(`roundhouse verify: can't run its guard: ${e.message}`, 1));
	handle.cleanups.push(() => { try { guard?.kill("SIGKILL"); } catch {} }); // a normal exit: the command is done
	child = spawn(sh, cmd.slice(1), { cwd, env, stdio: "inherit", detached: platform !== "win32" });
	const started = clock.now();
	if (guard) guard.stdin.write(`${child.pid}\n`);
	else hold.guard(child.pid);
	atomicWrite(holderFile, me(heldSince, { slot, guard: guard?.pid ?? hold.pid }));
	// checks.timeout: a check still running after it is TERMed, KILLed 10 s on, as its group, and counts as exit 124.
	let timedOut = false;
	if (checks.timeout) after(() => {
		if (!child) return;
		timedOut = true;
		stderr(`roundhouse verify: the check outlived checks.timeout (${checks.timeout}s); terminating it.`);
		feed("warn", `${label}: the check outlived checks.timeout (${checks.timeout}s) and was terminated`);
		const group = child.pid;
		try { kill(group, "SIGTERM"); } catch {}
		after(() => { try { kill(group, "SIGKILL"); } catch {} }, 10_000);
	}, Math.min(checks.timeout * 1000, 2 ** 31 - 1)); // setTimeout fires at once past 2^31-1 ms (~24 days)
	child.on("error", (e) => fail(`roundhouse verify: can't run ${cmd[0]}: ${e.message}; nothing ran.`, 127));
	// onExit, not close: a background process of the check's own may keep our stdio open; nor only the exit event,
	// which can go missing (src/runtime/command.js) and would leave this verify holding its slot with nothing running.
	handle.cleanups.push(onExit(child, async (code, sig) => {
		if (gone()) return;
		const exit = timedOut ? 124 : code ?? exitFor(sig);
		const group = child.pid;
		child = null; // later signals must not target the exited command's process group while we record
		// TERMed (a timeout, a signal passed on): whatever of its group ignored that goes now, before the slot does.
		if (timedOut || stopped) try { kill(group, "SIGKILL"); } catch {}
		// The hold is the run: end it now (the holder file, the guard's and our descriptor), then record.
		dropHolder();
		try { guard?.kill("SIGKILL"); } catch {}
		hold.release();
		hold = null;
		try {
			if (before.sha && !pre) {
				try {
					const end = await snapshot();
					const payload = { sha: before.sha, clean: before.clean && end.clean && before.sha === end.sha, check: before.check,
						command: cmd, cwd, configured: before.configured, exit, at: new Date(clock.now()).toISOString(), by: label, pid, run: runId, session };
					atomicWrite(join(results, `${before.sha}.json`), JSON.stringify({ ...payload, signature: signature(key, payload) }));
					// Only the newest KEEP results by mtime stay: an older SHA is rarely checked again, and then runs its check.
					const aged = readdirSync(results).filter((n) => n.endsWith(".json")).flatMap((n) => { try { return [[n, statSync(join(results, n)).mtimeMs]]; } catch { return []; } });
					for (const [n] of aged.sort((a, b) => b[1] - a[1]).slice(KEEP)) rmSync(join(results, n), { force: true });
				} catch (e) {
					if (e === STOPPED) throw e;
					stderr(`roundhouse verify: couldn't record its observed result, or prune old ones: ${e.message}`);
				}
			}
			// a signal ended the check (one passed on, or another's): it didn't run to an end, so it has no run time
			const cut = stopped || (sig && !timedOut);
			time(since, waited, cut ? null : clock.now() - started, timedOut ? "timeout" : cut ? "interrupted" : exit === 0 ? "pass" : "fail");
			handle.end(exit);
		} catch (e) { if (e !== STOPPED) throw e; } // a signal ended it while it recorded
	}));
}
