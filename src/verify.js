// roundhouse verify [--fresh] [--main] [--for <label>] [--timeout <seconds>]: runs the configured check once,
// holding one of the verification slots, so the expensive checks that compete for this machine run at most
// `checks.concurrent` at a time, per repo or across every repo on the machine (`checks.scope`). Every check
// roundhouse runs or asks for goes through here: a session's check (the session prompt says to run it this way),
// roundhouse merge's main-owned check (--main: the check committed on main, not HEAD's) and the loop's main check.
// It runs that committed .roundhouse.json check (`sh -c`, at the checkout's root) and nothing else: it takes no
// command, so a hold is exactly one run of the check. Another run (a retry, a benchmark's next sample) is another
// call, which queues again. The slots are read from main's committed .roundhouse.json (HEAD's when main has none),
// so a branch can't widen its own gate; a bad `checks` runs nothing.
//
// The slots live in verifyDir (src/core.js): <git common dir>/roundhouse/verify in repo scope, $XDG_STATE_HOME
// (else ~/.local/state)/roundhouse/verify in machine scope, shared by every repo that says machine; a repo uses
// slots 0..concurrent-1 there. Slot k is flock(2) on lock.<k>, taken by lockf(1) on a descriptor this
// process keeps open and its command never inherits. A guard (a small sh, in a process group of its own)
// shares that descriptor while the command runs: if this process dies without seeing its command exit
// (a SIGKILL), the guard sees its stdin close, TERMs the command's process group (KILL after 10 s) and
// keeps the slot until the command has exited, so no extra check ever starts beside a live one. The kernel
// drops the lock once both are gone, so a dead holder never wedges the next one, no lock file is ever
// removed, and no other process can release it while its holder lives. The command runs in a process group
// of its own; the signals that end this process are passed on to that group.
// ponytail: a SIGKILL in the instant between spawning the command and telling the guard its pid leaves
// that command running outside the lock; spawn the command from the guard if that ever matters.
//
// Every check queues: it takes a ticket, wait-<arrival ms>-<pid>.json beside the slots, and asks for a slot only
// while fewer live tickets are ahead of it than its slots have no live holder, so checks get them in the order
// they asked (flock alone would let a newcomer, such as a holder's own next call, take one first; a dead waiter's
// ticket is skipped), except that a waiting merge's check (--main, or --for "merge <branch>": roundhouse merge's)
// goes ahead of waiting session checks, merges among themselves in arrival order. So a waiter only polls (each
// free slot with lockf -t 0, every 200 ms) and, having got one, lets it go again if a merge got ahead meanwhile
// and no other slot is left for it. A free slot with nobody ahead is taken silently. A wait says its place in line
// and who holds its slots (another repo's named by its repo) on stderr (again when its place changes) and in
// feed.jsonl; while it holds slot k, holder.<k>.json ({pid, guard, for, session, issue, repo, slot, since, cwd}).
// status --json reports the live ones, the waits in line order with their positions, through verifyState in
// src/core.js, and the Roundhouse block shows them. The hold ends as the check exits: the holder file goes and the
// slot is released before the result is recorded. --for names it (default: the issue of $ROUNDHOUSE_SESSION,
// else the checkout's folder). The wait is bounded: --timeout, else $ROUNDHOUSE_VERIFY_TIMEOUT, else 1800 s; giving
// up runs nothing and exits 75 naming the holders. SIGINT, SIGTERM or SIGHUP cancel: a wait ends at once; a
// running command is sent the signal and the slot is kept until it exits. Every exit removes this process's own
// ticket and holder files. Exit: the check's status (128+n for a signal), 75 on timeout, 2 on a usage error or a command.
// checks.timeout (seconds, optional) bounds the run itself: the command's process group is TERMed when it passes
// (KILL 10 s later) and verify exits 124, recording that exit, so no pass stands for the commit.
// Clean, successful checks equal to HEAD's are signed and shared by SHA across this repo's worktrees (in
// <git common dir>/roundhouse/verify whatever the scope). --fresh skips reuse. The signing key is initialized only
// under a slot; lookup is repeated after waiting.
import { spawn } from "node:child_process";
import { appendFileSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { constants } from "node:os";
import { basename, join } from "node:path";
import { runCommand } from "./command.js";
import { atomicWrite, CHECKS, checksProblem, inLine, pidAlive, readJson, repoName, sessionIssue, verifyDir, verifyHeld, verifyHolder, verifyState } from "./core.js";

const usage = "usage: roundhouse verify [--fresh] [--main] [--for <label>] [--timeout <seconds>]";
const die = (text, code = 1) => { console.error(text); process.exit(code); };
let label = null, timeout = process.env.ROUNDHOUSE_VERIFY_TIMEOUT || "1800", fresh = false, fromMain = false, command = false;
for (let a = process.argv.slice(3), i = 0; i < a.length; i++) {
	if (a[i] === "--for" && i + 1 < a.length) label = a[++i];
	else if (a[i] === "--timeout" && i + 1 < a.length) timeout = a[++i];
	else if (a[i] === "--fresh") fresh = true;
	else if (a[i] === "--main") fromMain = true;
	else if (a[i] === "--") { command = true; break; }
	else if (a[i] === "--help" || a[i] === "-h") { console.log(usage); process.exit(0); }
	else die(usage, 2);
}
if (!/^\d+$/.test(timeout)) die(`roundhouse verify: the timeout must be whole seconds, got '${timeout}'.`, 2);

const git = async (...a) => {
	const r = await runCommand(["git", ...a]);
	if (r.code) die(`roundhouse verify: ${r.err || `git ${a.join(" ")} exited ${r.code}`}`);
	return r.out;
};
const common = await git("rev-parse", "--path-format=absolute", "--git-common-dir");
const root = await git("rev-parse", "--show-toplevel"), cwd = root;
const snapshot = async () => {
	const head = await runCommand(["git", "rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
	const status = await runCommand(["git", "status", "--porcelain=v1", "--untracked-files=all"]);
	const end = await runCommand(["git", "rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
	const sha = !head.code && !end.code && head.out === end.out && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head.out) ? head.out : null;
	return { sha, clean: !!sha && !status.code && !status.out };
};
// The check committed at rev (a SHA, or main), with the whole config, or why there is none.
const committed = async (rev, name) => {
	if (!rev) return { check: null, config: null, problem: "HEAD has no committed .roundhouse.json check" };
	const file = await runCommand(["git", "show", `${rev}:.roundhouse.json`]);
	if (file.code) return { check: null, config: null, problem: `can't read .roundhouse.json at ${name}: ${file.err}` };
	let config;
	try { config = JSON.parse(file.out); } catch { return { check: null, config: null, problem: `.roundhouse.json at ${name} isn't valid JSON` }; }
	const check = config?.check;
	return typeof check === "string" && check.trim() ? { check, config, problem: null } : { check: null, config, problem: `.roundhouse.json at ${name} has no check` };
};
let cmd = null;
const prepare = async () => {
	const state = await snapshot();
	const head = await committed(state.sha, state.sha?.slice(0, 8));
	const own = fromMain ? await committed("refs/heads/main", "main") : head;
	if (!own.check) die(`roundhouse verify: ${own.problem}; nothing ran.`);
	cmd = ["sh", "-c", own.check];
	return { ...state, check: own.check, configured: own.check === head.check };
};
if (command) {
	const own = fromMain ? await committed("refs/heads/main", "main") : await committed((await snapshot()).sha, "HEAD");
	die(`roundhouse verify runs only the configured check, ${own.check ? `\`${own.check}\`` : "`check`"} in .roundhouse.json${fromMain ? " on main" : ""}, and takes no command; nothing ran. Run other commands outside it; another run of the check is another roundhouse verify call.`, 2);
}
const session = process.env.ROUNDHOUSE_SESSION || null;
const issue = sessionIssue(session);
label ??= issue ?? basename(cwd);

const dir = join(common, "roundhouse/verify"), keyFile = join(dir, "key"), results = join(dir, "results");
const readKey = () => {
	try { const key = readFileSync(keyFile); return key.length === 32 ? key : null; } catch { return null; }
};
const signature = (key, payload) => createHmac("sha256", key).update(JSON.stringify(payload)).digest("hex");
const reuse = (state, key) => {
	if (fresh || !state.sha || !state.clean || !state.configured || !key) return false;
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
		console.log(`check passed at ${state.sha} (run ${payload.at}, by ${payload.by}); not rerun`);
		return true;
	} catch { return false; }
};
let before = await prepare();
if (reuse(before, readKey())) process.exit(0);
// The slots: main's committed checks (HEAD's when main has no .roundhouse.json), read once, before the wait.
const policy = (await committed("refs/heads/main", "main")).config ?? (await committed(before.sha, "HEAD")).config;
const bad = checksProblem(policy?.checks);
if (bad) die(`roundhouse verify: .roundhouse.json: ${bad}; nothing ran.`);
const checks = { ...CHECKS, ...policy?.checks }, repo = repoName(common), slotDir = verifyDir(common, checks);
mkdirSync(dir, { recursive: true });
mkdirSync(slotDir, { recursive: true });
// A waiter killed outright leaves its ticket; readers already skip it, this keeps the folder small. A ticket's name
// holds its arrival ms and pid, a pair no later process gets, so a name pruned here is never a live waiter's.
for (const n of readdirSync(slotDir)) {
	const pid = Number(/^wait-(?:\d+-)?(\d+)\.json$/.exec(n)?.[1]);
	if (pid && !pidAlive(pid)) rmSync(join(slotDir, n), { force: true });
}
const since = Date.now();
const lockFile = (k) => join(slotDir, `lock.${k}`), waitFile = join(slotDir, `wait-${since}-${process.pid}.json`);
let fd = null, slot = null, holderFile = null; // the slot this process holds, once it does
const merge = fromMain || /^merge /.test(label);
const me = (since, extra) => JSON.stringify({ pid: process.pid, for: label, session, issue, repo, since, cwd, ...(merge ? { merge } : {}), ...extra });
const feed = (level, text) => { try { appendFileSync(join(common, "roundhouse/feed.jsonl"), `${JSON.stringify({ time: new Date().toISOString(), level, issue, text })}\n`); } catch {} };
process.on("exit", () => {
	rmSync(waitFile, { force: true });
	try { if (holderFile && readJson(holderFile)?.pid === process.pid) rmSync(holderFile, { force: true }); } catch {}
});

let child = null, locking = null, said = null; // said: the place in line this wait last reported, null before it waited
const exitFor = (sig) => 128 + (constants.signals[sig] ?? 0);
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => {
	if (child) { try { process.kill(-child.pid, sig); } catch {} return; } // the command decides when it's done; the slot stays ours until then
	if (locking) locking.kill("SIGKILL");
	if (locking || said !== null) feed("warn", `${label}: verification cancelled (${sig}) while waiting; nothing ran`);
	process.exit(exitFor(sig));
});
// lockf on descriptor f (its fd 3): 0 once the lock is ours, 75 when it isn't within secs.
const lock = (f, secs) => new Promise((resolve) => {
	locking = spawn("lockf", ["-s", "-t", String(secs), "3"], { stdio: ["ignore", "ignore", "inherit", f] });
	locking.on("error", (e) => die(`roundhouse verify: can't run lockf: ${e.message}`));
	locking.on("close", (code) => { locking = null; resolve(code); });
});

// The queue: the ticket is taken before anything else, so checks reach the slots in the order they arrived. A waiter
// asks the kernel for a slot (lockf, which wakes its waiters in no particular order) only while fewer waiters are
// ahead of it than its slots have no live holder; the rest watch their place. A ticket never grants a slot: it only
// decides who may ask for one.
atomicWrite(waitFile, me(since));
const deadline = since + Number(timeout) * 1000;
const state = () => verifyState(slotDir, { ...checks, repo });
const position = (s = state()) => s.waiting.find((w) => w.pid === process.pid)?.position;
const free = (s) => Array.from({ length: checks.concurrent }, (_, k) => k).filter((k) => !s.holders.some((h) => h.slot === k));
const held = () => verifyHeld(state(), (h) => verifyHolder(h, repo));
let got = null;
// Asks for a slot while its turn: 0 once one is ours and we may still keep it, null to keep waiting. The first in line
// asks whatever the holder files say (a stale one never wedges the line); the ones behind only while the holder
// files leave a slot for each waiter ahead of them. Every slot is asked in order: the kernel alone grants it.
const take = async () => {
	const s = state(), place = position(s);
	if (!place || place > Math.max(1, free(s).length)) return null;
	for (let k = 0; k < checks.concurrent; k++) {
		const f = openSync(lockFile(k), "a");
		const r = await lock(f, 0);
		if (r === 0) {
			const now = state(), p = position(now);
			// a merge got ahead while we asked: keep this slot only if one is left for each waiter ahead
			if (p && p - 1 <= free(now).filter((x) => x !== k).length) { fd = f; slot = k; return 0; }
			closeSync(f);
			return null;
		}
		closeSync(f);
		if (r !== 75) return r;
	}
	return null;
};
while (got === null) {
	const place = position();
	if (!place) { atomicWrite(waitFile, me(since)); continue; } // someone deleted our ticket: it keeps its place
	if (said === null && (got = await take()) !== null) break; // nobody ahead and a slot free: taken silently
	const now = position() ?? place;
	if (now !== said) { // every new place is said before a slot is asked for in it
		const text = `waiting for verification: ${inLine(now)}, ${held()}`;
		feed("info", `${label}: ${text}`);
		console.error(`roundhouse verify: ${text}${said === null ? `; giving up after ${timeout}s` : ""}.`);
		said = now;
	}
	if ((got = await take()) !== null) break;
	if (deadline - Date.now() <= 0) got = 75;
	else await new Promise((r) => setTimeout(r, 200));
}
if (got === 75) {
	const text = `${label}: gave up after ${timeout}s waiting for verification, ${held()}; nothing ran. Holders keep their slots while they live: retry later, or raise ROUNDHOUSE_VERIFY_TIMEOUT.`;
	feed("warn", text);
	die(`roundhouse verify: ${text}`, 75);
}
if (got !== 0) die(`roundhouse verify: couldn't take a verification slot in ${slotDir} (lockf exited ${got}); nothing ran.`);
// Name the new holder before leaving the line, so the waits behind, told their new place, never see the slot unheld.
holderFile = join(slotDir, `holder.${slot}.json`);
atomicWrite(holderFile, me(Date.now(), { slot }));
rmSync(waitFile, { force: true });
if (said !== null) feed("info", `${label}: verification starts after waiting ${Math.round((Date.now() - since) / 1000)}s`);
before = await prepare(); // the checkout may have changed while this process waited
if (reuse(before, readKey())) process.exit(0);
let key = null;
if (before.sha) {
	key = readKey();
	if (!key) {
		let keyFd;
		try {
			key = randomBytes(32);
			keyFd = openSync(keyFile, "wx", 0o600);
			writeFileSync(keyFd, key);
			fsyncSync(keyFd);
		} catch (e) { die(`roundhouse verify: can't initialize its signing key: ${e.message}; nothing ran.`); }
		finally { if (keyFd !== undefined) closeSync(keyFd); }
	}
	mkdirSync(results, { recursive: true });
}
const run = randomUUID();
// The guard: fd 3 is the slot's lock; its stdin closes when this process is gone, however it went.
const guard = spawn("sh", ["-c", `read c || exit 0
read x
kill -0 "$c" 2>/dev/null || exit 0
kill -TERM -"$c" 2>/dev/null; n=0
while kill -0 "$c" 2>/dev/null; do sleep 0.2 3>&-; n=$((n+1)); [ $n = 50 ] && kill -KILL -"$c" 2>/dev/null; done`], { stdio: ["pipe", "ignore", "ignore", fd], detached: true });
guard.on("error", (e) => die(`roundhouse verify: can't run its guard: ${e.message}`));
process.on("exit", () => { try { guard.kill("SIGKILL"); } catch {} }); // a normal exit: the command is done
child = spawn(cmd[0], cmd.slice(1), { cwd, stdio: "inherit", detached: true });
guard.stdin.write(`${child.pid}\n`);
atomicWrite(holderFile, me(Date.now(), { slot, guard: guard.pid }));
// checks.timeout: a check still running after it is TERMed, KILLed 10 s on, as its group, and counts as exit 124.
let timedOut = false;
if (checks.timeout) setTimeout(() => {
	if (!child) return;
	timedOut = true;
	console.error(`roundhouse verify: the check outlived checks.timeout (${checks.timeout}s); terminating it.`);
	feed("warn", `${label}: the check outlived checks.timeout (${checks.timeout}s) and was terminated`);
	const group = child.pid;
	try { process.kill(-group, "SIGTERM"); } catch {}
	setTimeout(() => { try { process.kill(-group, "SIGKILL"); } catch {} }, 10_000);
}, Math.min(checks.timeout * 1000, 2 ** 31 - 1)); // setTimeout fires at once past 2^31-1 ms (~24 days)
child.on("error", (e) => die(`roundhouse verify: can't run ${cmd[0]}: ${e.message}`, 127));
child.on("exit", async (code, sig) => { // not close: a background process of its own may keep our stdio open
	const exit = timedOut ? 124 : code ?? exitFor(sig);
	child = null; // later signals must not target the exited command's process group while we record
	// The hold is the run: end it now (the holder file, the guard's and our descriptor), then record.
	try { if (readJson(holderFile)?.pid === process.pid) rmSync(holderFile, { force: true }); } catch {}
	try { guard.kill("SIGKILL"); } catch {}
	closeSync(fd);
	if (before.sha) {
		try {
			const after = await snapshot();
			const payload = { sha: before.sha, clean: before.clean && after.clean && before.sha === after.sha, check: before.check,
				command: cmd, cwd, configured: before.configured, exit, at: new Date().toISOString(), by: label, pid: process.pid, run, session };
			atomicWrite(join(results, `${before.sha}.json`), JSON.stringify({ ...payload, signature: signature(key, payload) }));
		} catch (e) { console.error(`roundhouse verify: couldn't record its observed result: ${e.message}`); }
	}
	process.exit(exit);
});
