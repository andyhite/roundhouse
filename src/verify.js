// roundhouse verify [--for <label>] [--timeout <seconds>] [-- <command>...]: runs one verification while
// holding the repo's verification lock, so the expensive checks that compete for this machine run one at a
// time per repo. Every check roundhouse runs or asks for goes through here: a session's check (the session
// prompt says to run it this way), roundhouse merge's main-owned check and the loop's main check. With no
// command it runs the check in this checkout's .roundhouse.json (`sh -c`, at the checkout's root).
//
// The lock is flock(2) on <git common dir>/roundhouse/verify/lock, taken by lockf(1) on a descriptor this
// process keeps open and its command never inherits. A guard (a small sh, in a process group of its own)
// shares that descriptor while the command runs: if this process dies without seeing its command exit
// (a SIGKILL), the guard sees its stdin close, TERMs the command's process group (KILL after 10 s) and
// keeps the lock until the command has exited, so a second check never starts beside a live one. The kernel
// drops the lock once both are gone, so a dead holder never wedges the next one, no lock file is ever
// removed, and no other process can release it while its holder lives. The command runs in a process group
// of its own; the signals that end this process are passed on to that group.
// ponytail: a SIGKILL in the instant between spawning the command and telling the guard its pid leaves
// that command running outside the lock; spawn the command from the guard if that ever matters.
//
// A free lock is taken silently. Otherwise it writes verify/wait-<pid>.json while it waits and
// verify/holder.json while it holds ({pid, guard, for, session, issue, since, cwd}; status --json reports the live
// ones through verifyState in src/core.js, and the Roundhouse block shows them); a wait's start and end
// also go to feed.jsonl. --for names it (default: the issue of $ROUNDHOUSE_SESSION, else the checkout's
// folder). The wait is bounded: --timeout, else $ROUNDHOUSE_VERIFY_TIMEOUT, else 1800 s; giving up runs
// nothing and exits 75 naming the holder. SIGINT, SIGTERM or SIGHUP cancel: a wait ends at once; a running
// command is sent the signal and the lock is kept until it exits. Every exit removes this process's own wait
// and holder files. Exit: the command's status (128+n for a signal), 75 on timeout, 2 on a usage error.
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, openSync, readdirSync, rmSync } from "node:fs";
import { constants } from "node:os";
import { basename, join } from "node:path";
import { runCommand } from "./command.js";
import { atomicWrite, pidAlive, readJson, verifyHolder, verifyState } from "./core.js";

const usage = "usage: roundhouse verify [--for <label>] [--timeout <seconds>] [-- <command>...]";
const die = (text, code = 1) => { console.error(text); process.exit(code); };
let label = null, timeout = process.env.ROUNDHOUSE_VERIFY_TIMEOUT || "1800", cmd = null;
for (let a = process.argv.slice(3), i = 0; i < a.length; i++) {
	if (a[i] === "--for" && i + 1 < a.length) label = a[++i];
	else if (a[i] === "--timeout" && i + 1 < a.length) timeout = a[++i];
	else if (a[i] === "--" && i + 1 < a.length) { cmd = a.slice(i + 1); break; }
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
let cwd = process.cwd();
if (!cmd) {
	cwd = await git("rev-parse", "--show-toplevel");
	let check;
	try { check = readJson(join(cwd, ".roundhouse.json"))?.check; } catch (e) { die(`roundhouse verify: can't read ${join(cwd, ".roundhouse.json")}: ${e.message}`); }
	if (typeof check !== "string" || !check.trim()) die(`roundhouse verify: ${join(cwd, ".roundhouse.json")} has no check; pass the command after --.`);
	cmd = ["sh", "-c", check];
}
const session = process.env.ROUNDHOUSE_SESSION || null;
const issue = session?.replace(/-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, "") ?? null; // <issue>-<run uuid>
label ??= issue ?? basename(cwd);

const dir = join(common, "roundhouse/verify");
mkdirSync(dir, { recursive: true });
// A waiter killed outright leaves its file; readers already skip it, this keeps the folder small.
for (const n of readdirSync(dir)) {
	const pid = Number(/^wait-(\d+)\.json$/.exec(n)?.[1]);
	if (pid && !pidAlive(pid)) rmSync(join(dir, n), { force: true });
}
const lockFile = join(dir, "lock"), waitFile = join(dir, `wait-${process.pid}.json`), holderFile = join(dir, "holder.json");
const fd = openSync(lockFile, "a");
const me = (since, extra) => JSON.stringify({ pid: process.pid, for: label, session, issue, since, cwd, ...extra });
const feed = (level, text) => { try { appendFileSync(join(common, "roundhouse/feed.jsonl"), `${JSON.stringify({ time: new Date().toISOString(), level, issue, text })}\n`); } catch {} };
process.on("exit", () => {
	rmSync(waitFile, { force: true });
	try { if (readJson(holderFile)?.pid === process.pid) rmSync(holderFile, { force: true }); } catch {}
});

let child = null, locking = null;
const exitFor = (sig) => 128 + (constants.signals[sig] ?? 0);
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => {
	if (child) { try { process.kill(-child.pid, sig); } catch {} return; } // the command decides when it's done; the lock stays ours until then
	if (locking) {
		locking.kill("SIGKILL");
		feed("warn", `${label}: verification cancelled (${sig}) while waiting; nothing ran`);
	}
	process.exit(exitFor(sig));
});
// lockf on our descriptor (its fd 3): 0 once the lock is ours, 75 when it isn't within secs.
const lock = (secs) => new Promise((resolve) => {
	locking = spawn("lockf", ["-s", "-t", String(secs), "3"], { stdio: ["ignore", "ignore", "inherit", fd] });
	locking.on("error", (e) => die(`roundhouse verify: can't run lockf: ${e.message}`));
	locking.on("close", (code) => { locking = null; resolve(code); });
});

let got = await lock(0);
if (got === 75) {
	const since = Date.now(), who = verifyHolder(verifyState(dir).holder);
	atomicWrite(waitFile, me(since));
	console.error(`roundhouse verify: waiting for the verification lock, held by ${who}; giving up after ${timeout}s.`);
	feed("info", `${label}: waiting for verification, held by ${who}`);
	got = await lock(timeout);
	rmSync(waitFile, { force: true });
	const waited = `${Math.round((Date.now() - since) / 1000)}s`;
	if (got === 75) {
		const text = `${label}: gave up after ${timeout}s waiting for verification, held by ${verifyHolder(verifyState(dir).holder)}; nothing ran. The holder is alive and keeps its lock: retry later, or raise ROUNDHOUSE_VERIFY_TIMEOUT.`;
		feed("warn", text);
		die(`roundhouse verify: ${text}`, 75);
	}
	if (got === 0) feed("info", `${label}: verification starts after waiting ${waited}`);
}
if (got !== 0) die(`roundhouse verify: couldn't take the verification lock ${lockFile} (lockf exited ${got}); nothing ran.`);
// The guard: fd 3 is the lock; its stdin closes when this process is gone, however it went.
const guard = spawn("sh", ["-c", `read c || exit 0
read x
kill -0 "$c" 2>/dev/null || exit 0
kill -TERM -"$c" 2>/dev/null; n=0
while kill -0 "$c" 2>/dev/null; do sleep 0.2 3>&-; n=$((n+1)); [ $n = 50 ] && kill -KILL -"$c" 2>/dev/null; done`], { stdio: ["pipe", "ignore", "ignore", fd], detached: true });
guard.on("error", (e) => die(`roundhouse verify: can't run its guard: ${e.message}`));
process.on("exit", () => { try { guard.kill("SIGKILL"); } catch {} }); // a normal exit: the command is done
child = spawn(cmd[0], cmd.slice(1), { cwd, stdio: "inherit", detached: true });
guard.stdin.write(`${child.pid}\n`);
atomicWrite(holderFile, me(Date.now(), { guard: guard.pid }));
child.on("error", (e) => die(`roundhouse verify: can't run ${cmd[0]}: ${e.message}`, 127));
child.on("exit", (code, sig) => process.exit(code ?? exitFor(sig))); // not close: a background process of its own may keep our stdio open
