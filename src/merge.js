// roundhouse merge <branch> --verified <full-sha>: publishes a VERIFIED branch candidate to main by fast-forward only;
// never creates merge commits. <full-sha> is the caller's attestation that it checked/walked exactly that commit. If
// main already contains <full-sha>, it says so and exits 0 at once: nothing to check or publish, no verification wait
// (checked first, and again whenever main is reread); it records that as push "already" when <full-sha> has no record
// yet. Otherwise refuses (main untouched, exit 1) unless: sha == branch
// HEAD, branch worktree clean, main is an ancestor of sha (stale/divergent: rebase the branch onto main, then recheck
// and re-walk affected slices).
// Then takes the publish lock (one merge at a time per repo) and holds it through the check, the fast-forward and the
// push, so no landing can throw away a check in flight. After the wait main is read again: if it moved past the
// candidate meanwhile, it stops at once without running a check. The check is the command named in main's
// .roundhouse.json (never the branch's: a candidate can't weaken its own gate), run in the branch worktree through
// roundhouse verify --main (src/verify.js, in this process). Verify may reuse a signed, clean pass at this exact SHA
// only when main's check matches the branch HEAD's configured check; otherwise it runs under the repo's verification
// lock (bounded: ROUNDHOUSE_VERIFY_TIMEOUT; a wait that gives up runs nothing and publishes nothing). Then confirms
// HEAD, working state and main did not change and fast-forwards main to exactly <full-sha>. Unless main's config says
// "push": false, it then pushes, bounded by ROUNDHOUSE_PUSH_TIMEOUT and never prompting for credentials
// (GIT_TERMINAL_PROMPT=0); a failed or timed-out push only warns (main stays published, the lock is released) and the
// output says "UNPUSHED: <sha>" with the command that retries it; the next publication pushes again.
// Each publication's outcome is saved in .git/roundhouse/published/<sha>.json (one file per SHA, written under the
// lock, so no publication overwrites another's): {sha, branch, at, remote, push} with push "pending" until the push
// returns (an interrupted push stays pending, never success), then "pushed", "failed" (plus error and retry) or
// "disabled". A successful push also marks pushed every earlier failed or pending record for the same remote whose
// SHA it contains. An already-published SHA with no record gets {sha, branch, at, push: "already"} (no lock: nothing
// is published, and a real record is never replaced). After a publication's record, only the newest KEEP (200) records
// by mtime stay, except failed or pending ones, kept until a push resolves them.
// The publish lock is flock(2) on <git common dir>/roundhouse-merge.lock, taken by lockf(1) on a descriptor only this
// process keeps (the check and the push never inherit it), so the kernel frees it the moment this merge dies, however
// it dies: no stale lock, nothing to remove by hand. The file holds the holder's line, which a waiting merge prints;
// the holder empties it before letting the lock go, so a finished merge is never named.
// SIGINT, SIGTERM or SIGHUP end a wait at once and a check once verify has stopped it (the check is sent SIGTERM),
// and publish nothing: exit 130.
// Under ROUNDHOUSE_MANAGED=1 (a loop's session) it refuses unless KATA_AUTHOR is evaluator and `kata list` shows an
// evaluating issue whose work.branch is <branch>; a human's run has neither check.
// Env: ROUNDHOUSE_MERGE_LOCK_TIMEOUT seconds to wait for the publish lock (default 3600: the holder's whole check,
// including its own wait for the verification lock). ROUNDHOUSE_PUSH_TIMEOUT seconds the push may run (default
// 120): then its process group is stopped and the push recorded failed.
// Output: usage and the managed-session refusals on stderr; every other line on stdout. Exit: 0 published (pushed
// or not) or already published, 1 refused or failed, 2 usage, 130 a signal.
//
// startMerge(deps) runs one merge in this process and returns its handle at once, like startVerify: every effect goes
// through deps, so tests run what merge decides on a fake git, lock, verify, push and clock (test/merge-harness.js);
// bin/roundhouse passes the real ones and wires the process's signals.
//   argv: its arguments as after `roundhouse` (merge <branch> --verified <sha>); cwd: where it was started; env: its
//   environment, which git, kata, verify and the push get; run(cmd, opts): git and kata, with runCommand's options and
//   result; flock(file): verify's lockf (asks once, without waiting: { code: 0, release } once it is ours, 75 while
//   another holds it); verify(argv, { cwd }): roundhouse verify's handle (startVerify: exited, signal, cleanup);
//   push(cmd, { cwd, env, file }): { exited (a promise of { code, out }), kill(signal) (its process group) };
//   clock: { now, setTimeout, clearTimeout }; pid: the pid its holder line and temp files name; exit(code): called
//   once when it ends, after its cleanup; stdout(text), stderr(text): what it prints.
// The handle: exited (a promise of that code), code (once it ended), signal(name) and cleanup() (what an exit
// releases: the publish lock, its timers, verify's files).
import { spawn as nodeSpawn } from "node:child_process";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
import { dirname, join } from "node:path";
import { onExit, runCommand } from "./command.js";
import { lockf, startVerify } from "./verify.js";

const usage = "usage: roundhouse merge <branch> --verified <full-sha>";
const exitFor = (sig) => 128 + (constants.signals[sig] ?? 0);
const STOPPED = Symbol("stopped"); // what an exit throws, so nothing after it runs (process.exit doesn't return)
const KEEP = 200; // publish records kept, newest by mtime (plus every unresolved push)
// Credentials in a URL (scheme://user:token@host) never reach a record or the output.
const clean = (s) => s.replace(/:\/\/[^/@\s]*@/g, "://");
const stamp = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");

// The push: git in a process group of its own, stdin /dev/null and its output in a file, so a hook or ssh the push
// started can't keep a pipe open past its exit or its kill; exited follows git's own exit (onExit: the event can go
// missing, src/command.js).
export function pushCommand(cmd, { cwd, env, file }) {
	mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
	const fd = openSync(file, "w");
	let p;
	const exited = new Promise((resolve) => {
		const done = (code) => {
			let out = "";
			try { out = readFileSync(file, "utf8").trim(); } catch {}
			rmSync(file, { force: true });
			resolve({ code, out });
		};
		p = nodeSpawn(cmd[0], cmd.slice(1), { cwd, env, detached: true, stdio: ["ignore", fd, fd] });
		const stop = onExit(p, (code, signal) => done(code ?? exitFor(signal)));
		p.on("error", (e) => { stop(); writeFileSync(file, e.message); done(127); });
	});
	closeSync(fd);
	return { exited, kill: (signal) => { try { process.kill(-p.pid, signal); } catch {} } };
}

export function startMerge({ argv, cwd = process.cwd(), env = process.env, run = runCommand, flock = lockf, verify, push = pushCommand, clock = { now: Date.now, setTimeout, clearTimeout }, pid = process.pid, exit = (code) => process.exit(code), stdout = console.log, stderr = console.error }) {
	verify ??= (args, opts) => startVerify({ argv: args, cwd: opts.cwd, env, exit: () => {}, stdout, stderr });
	let resolveExit;
	const handle = { exited: new Promise((r) => { resolveExit = r; }), handlers: {}, cleanups: [] };
	// A signal before merge handles it meets its default action, as a process's would: it ends.
	handle.signal = (name) => (handle.handlers[name] ?? (() => handle.end(exitFor(name))))();
	handle.cleanup = () => { for (const f of handle.cleanups.splice(0)) try { f(); } catch {} };
	handle.end = (code) => {
		if (handle.code !== undefined) return;
		handle.code = code;
		handle.cleanup();
		resolveExit(code);
		exit(code);
	};
	merge({ argv, cwd, env, run, flock, verify, push, clock, pid, stdout, stderr }, handle).catch((e) => {
		if (e === STOPPED) return;
		stderr(`roundhouse merge: ${e?.stack ?? e}`);
		handle.end(1);
	});
	return handle;
}

// Whether kata's `list --json` (an array, or { issues }) has an issue labelled evaluating whose work.branch is branch.
const owned = (text, branch) => {
	try {
		const list = JSON.parse(text);
		return (Array.isArray(list) ? list : list.issues).some((i) => (i.labels ?? []).includes("evaluating") && i.metadata?.["work.branch"] === branch);
	} catch { return false; }
};

async function merge({ argv, cwd: start, env, run, flock, verify, push, clock, pid, stdout, stderr }, handle) {
	// Once it has ended nothing more happens, as with a process that's gone: what a command in flight brings back is dropped.
	const gone = () => handle.code !== undefined;
	const up = (v) => { if (gone()) throw STOPPED; return v; };
	const quit = (code) => { handle.end(code); throw STOPPED; };
	const fail = (text) => { stdout(`Stopping: ${text}`); quit(1); };
	const timers = new Set();
	handle.cleanups.push(() => { for (const t of timers) clock.clearTimeout(t); });
	const after = (fn, ms) => { const t = clock.setTimeout(() => { timers.delete(t); if (!gone()) fn(); }, ms); timers.add(t); return t; };
	const cancel = (t) => { clock.clearTimeout(t); timers.delete(t); };

	const a = argv.slice(1);
	if (a[0] === "-h" || a[0] === "--help") { stdout(usage); quit(0); }
	if (a.length !== 3 || a[1] !== "--verified") { stderr(usage); quit(2); }
	const [branch, , sha] = a;
	if (/[^0-9a-f]/.test(sha)) { stderr(`Stopping: --verified needs a full lowercase hex sha. ${usage}`); quit(2); }
	if (sha.length !== 40 && sha.length !== 64) { stderr(`Stopping: --verified needs a full sha. ${usage}`); quit(2); }
	if (branch === "main") { stderr("Stopping: branch must not be main."); quit(2); }
	// A session the loop manages publishes only as the evaluator of an issue that owns this branch. The omp extension
	// refuses a typed generator merge, but it can't see inside sh -c or eval, so the rule lives here, where every route
	// ends. Not a sandbox: a session can still run git by hand. Unmanaged (human) runs skip it.
	if (env.ROUNDHOUSE_MANAGED === "1") {
		const author = env.KATA_AUTHOR ?? "";
		if (author !== "evaluator") { stderr(`Stopping: roundhouse merge publishes only as the evaluator (KATA_AUTHOR is '${author}'); main untouched. Finish instead: commit, record work.handoff, label the issue needs-review.`); quit(1); }
		const issues = up(await run(["kata", "list", "--limit", "0", "--json"], { cwd: start, env }));
		if (issues.code) { if (issues.err) stderr(issues.err); stderr(`Stopping: can't read kata to check that an evaluating issue owns ${branch}; main untouched.`); quit(1); }
		if (!owned(issues.out, branch)) { stderr(`Stopping: no issue labelled evaluating has work.branch ${branch}; main untouched.`); quit(1); }
	}

	const found = up(await run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: start, env }));
	if (found.code) { stderr(found.err); quit(found.code); }
	const common = found.out, root = dirname(common);
	const git = async (dir, ...args) => up(await run(["git", "-C", dir, ...args], { cwd: start, env }));
	// git's own output of a step that changes main, as the script showed it
	const echo = (r) => { if (r.out) stdout(r.out); if (r.err) stderr(r.err); };

	// A commit already on main was published (by an earlier merge, or carried by a later one): checking it again would
	// only spend the verification lock on code main has. Its record says so (push "already") unless it has one, so
	// status shows it on main rather than as a push nobody recorded; a real publication's record is never replaced.
	const pubs = join(common, "roundhouse/published");
	// Atomic per-SHA write. Main is already published, so a failed save only warns.
	const save = (s, record) => {
		try {
			mkdirSync(pubs, { recursive: true, mode: 0o700 });
			writeFileSync(join(pubs, `${s}.json.${pid}`), `${JSON.stringify(record)}\n`);
			renameSync(join(pubs, `${s}.json.${pid}`), join(pubs, `${s}.json`));
		} catch { stdout(`Warning: couldn't record the push outcome for ${s} in ${pubs}.`); }
	};
	// Only the newest KEEP records by mtime stay, but a failed or pending one is a push still owed (status lists it) and
	// stays until a push resolves it. Best effort under the lock, after main is published: nothing here fails the merge,
	// and a name that isn't a regular file (a read that could hang) or that can't be read is kept.
	const prune = () => {
		try {
			const aged = readdirSync(pubs).filter((n) => n.endsWith(".json")).flatMap((n) => {
				try { const st = lstatSync(join(pubs, n)); return st.isFile() ? [[n, st.mtimeMs]] : []; } catch { return []; }
			});
			for (const [n] of aged.sort((a, b) => b[1] - a[1]).slice(KEEP)) {
				let p;
				try { p = JSON.parse(readFileSync(join(pubs, n), "utf8")).push; } catch { continue; }
				if (p === "pushed" || p === "disabled" || p === "already") rmSync(join(pubs, n), { force: true });
			}
		} catch (e) { stdout(`Warning: couldn't prune old publish records in ${pubs}: ${e.message}`); }
	};
	const already = async () => {
		if ((await git(root, "merge-base", "--is-ancestor", sha, "refs/heads/main")).code) return;
		stdout(`Already published: main (${(await git(root, "rev-parse", "--short", "refs/heads/main")).out}) contains ${sha}. Nothing to check or merge.`);
		if (!existsSync(join(pubs, `${sha}.json`))) save(sha, { sha, branch, at: stamp(clock.now()), push: "already" });
		quit(0);
	};
	await already();
	if ((await git(root, "rev-parse", "--verify", "-q", `refs/heads/${branch}`)).code) fail(`no branch ${branch}.`);
	// The worktree that has refs/heads/<name> checked out, "" if none, or null when git can't list them.
	const checkoutOf = async (name) => {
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

	// Fail closed: each probe that fails is a refusal. The snapshot must be exactly the attested commit on the attested
	// branch, clean, so the check runs against what is being published. Returns why not, or null.
	const snapshot = async () => {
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
	// Pins main on the first call as base; later calls refuse ANY main change (when says when). Ancestry, the policy
	// read and the final compare-and-swap all use that one SHA.
	let base = null;
	const current = async (when) => {
		await already();
		const why = await snapshot();
		if (why) fail(why);
		const now = await git(root, "rev-parse", "--verify", "-q", "refs/heads/main");
		if (now.code) fail("cannot read main.");
		if (base && now.out !== base) fail(`main changed ${when} (was ${base}, now ${now.out}); main untouched. Rebase ${branch} onto main, then recheck and re-walk affected slices.`);
		base = now.out;
		if ((await git(root, "merge-base", "--is-ancestor", base, sha)).code) fail(`main moved past ${branch} (not an ancestor of ${sha}). Rebase ${branch} onto main, then recheck and re-walk affected slices.`);
		if ((await git(root, "diff", "--quiet", base, sha, "--", ".roundhouse.json")).code) fail(`${branch} changes .roundhouse.json; a human merges that (it sets the gate, notify and lock the loop runs); main untouched.`);
	};

	const timeout = env.ROUNDHOUSE_MERGE_LOCK_TIMEOUT || "3600";
	if (!/^\d+$/.test(timeout)) fail(`ROUNDHOUSE_MERGE_LOCK_TIMEOUT must be whole seconds, got '${timeout}'.`);
	const pushTo = env.ROUNDHOUSE_PUSH_TIMEOUT || "120";
	if (!/^\d+$/.test(pushTo) || pushTo === "0") fail(`ROUNDHOUSE_PUSH_TIMEOUT must be whole seconds above 0, got '${pushTo}'.`);

	await current(); // stale already: stop before waiting for the lock
	// From here a signal ends it: at once, or (during the check) once verify has stopped the check.
	let step = null; // the long step a signal stops: the check or the push
	let stopping = false;
	for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) handle.handlers[sig] = () => {
		if (step?.check) { stopping = true; step.check.signal("SIGTERM"); return; }
		step?.push.kill("SIGTERM");
		handle.end(130);
	};

	const lock = join(common, "roundhouse-merge.lock");
	let isDir = false;
	try { isDir = statSync(lock).isDirectory(); } catch {}
	if (isDir) fail(`${lock} is a directory left by an older roundhouse merge; main untouched. If no merge is running, remove it: rm -rf ${lock}`);
	const holder = () => { try { return readFileSync(lock, "utf8").replace(/\n+$/, "") || "another merge"; } catch { return "another merge"; } };
	const ask = async () => {
		let r;
		try { r = await flock(lock); } catch { fail(`cannot open ${lock}.`); }
		if (gone()) { r.release?.(); throw STOPPED; } // ended while it asked: a lock granted meanwhile goes back
		return r;
	};
	let hold = await ask();
	if (hold.code === 75) {
		stdout(`Waiting up to ${timeout}s for the publish lock, held by ${holder()}.`);
		// lockf -t would block where no signal or fake clock reaches it: asked again every 200 ms until the deadline.
		const deadline = clock.now() + Number(timeout) * 1000;
		while (hold.code === 75 && clock.now() < deadline) {
			up(await new Promise((r) => after(r, Math.min(200, deadline - clock.now()))));
			hold = await ask();
		}
		if (hold.code === 75) fail(`timed out after ${timeout}s waiting for the publish lock, held by ${holder()}; main untouched. Retry once it has landed or given up.`);
	}
	if (hold.code !== 0) fail(`couldn't take the publish lock ${lock} (lockf exit ${hold.code}); main untouched.`);
	// Emptied while still ours, so a finished merge is never named as holder; a SIGKILLed one's line stays until the next takes it.
	handle.cleanups.push(() => { try { writeFileSync(lock, ""); } catch {} hold.release(); });
	writeFileSync(lock, `merge ${branch} at ${sha} (pid ${pid}, since ${stamp(clock.now())})\n`);
	// Pin main again: a landing while this merge waited is fine if the candidate already contains it (its check then
	// runs against the main it publishes onto); otherwise this stops before any check.
	base = null;
	await current();
	const config = await git(root, "show", `${base}:.roundhouse.json`);
	if (config.code) fail("main has no .roundhouse.json; merge the branch that adds it by hand.");
	let policy;
	try { policy = JSON.parse(config.out); } catch { fail("can't parse main's .roundhouse.json."); }
	if (policy !== null && (typeof policy !== "object" || Array.isArray(policy))) fail("can't parse main's .roundhouse.json.");
	if (typeof policy?.check !== "string" || !policy.check) fail("main's .roundhouse.json has no check.");

	const check = verify(["verify", "--main", "--for", `merge ${branch}`], { cwd: wt });
	handle.cleanups.push(() => check.cleanup?.());
	step = { check };
	const rc = up(await check.exited);
	step = null;
	if (stopping) quit(130);
	if (rc !== 0) { stdout(`Stopping: the check failed or didn't run for ${sha} (exit ${rc}; roundhouse verify exits 75 when it gave up waiting, see above); main untouched.`); quit(1); }
	const changed = await snapshot();
	if (changed) { stdout(`Stopping: ${changed}`); stdout(`Stopping: ${branch} HEAD, branch or working state changed during the check; main untouched.`); quit(1); }

	await current("during the check");
	// Fast-forward main where it's checked out; if it isn't, move the ref alone (compare-and-swap). Never switches a
	// checkout's branch: the main checkout is the human's.
	// ponytail: a hook here that backgrounds a process holding git's stdout keeps runCommand waiting to its 60 s deadline.
	const mainWt = await checkoutOf("main");
	if (mainWt === null) fail("cannot list worktrees.");
	if (mainWt) {
		const st = await git(mainWt, "status", "--porcelain");
		if (st.code) fail(`cannot read git status of ${mainWt}.`);
		if (st.out) fail(`${mainWt} has main checked out with uncommitted changes; main untouched.`);
		const ff = await git(mainWt, "merge", "--ff-only", sha);
		echo(ff);
		if (ff.code) fail(`could not fast-forward main to ${sha}.`);
	} else {
		const moved = await git(root, "update-ref", "-m", `roundhouse merge ${branch}`, "refs/heads/main", sha, base);
		echo(moved);
		if (moved.code) fail(`could not fast-forward main to ${sha} (main moved concurrently); main untouched.`);
	}
	stdout(`Published ${branch} at ${sha} to main.`);

	const named = await git(root, "config", "branch.main.remote");
	const remote = named.code ? "origin" : named.out, rname = clean(remote);
	const rec = { sha, branch, at: stamp(clock.now()), remote: rname };
	if (policy.push === false) {
		save(sha, { ...rec, push: "disabled" });
		stdout('Not pushed: .roundhouse.json says "push": false.');
		prune();
		quit(0);
	}
	save(sha, { ...rec, push: "pending" });
	// Bounded and never interactive: the lock is held through this push, so a hung remote or a credential prompt would
	// stall every other merge. GIT_TERMINAL_PROMPT=0 makes git fail where it would ask for credentials; past the
	// timeout its process group is sent SIGTERM, then SIGKILL 2 s on. ponytail: ssh passphrase prompts on /dev/tty are
	// only bounded by the timeout.
	const p = push(["git", "-C", root, "push", "--quiet", remote, "main"], { cwd: start, env: { ...env, GIT_TERMINAL_PROMPT: "0" }, file: join(pubs, `${sha}.push.${pid}`) });
	step = { push: p };
	let timedOut = false, killer = null;
	const timer = after(() => { timedOut = true; p.kill("SIGTERM"); killer = after(() => p.kill("SIGKILL"), 2000); }, Number(pushTo) * 1000);
	const pushed = up(await p.exited);
	step = null;
	cancel(timer);
	if (killer) cancel(killer);
	if (timedOut) p.kill("SIGKILL"); // what the group still holds
	if (pushed.code === 0 && !timedOut) {
		const at = stamp(clock.now());
		save(sha, { ...rec, push: "pushed", pushedAt: at });
		// Earlier failed or interrupted pushes to this remote that this one carried are resolved now.
		for (const n of readdirSync(pubs).filter((n) => n.endsWith(".json")).sort()) {
			let old;
			try { old = JSON.parse(readFileSync(join(pubs, n), "utf8")); } catch { continue; }
			if (old?.remote !== rname || (old.push !== "failed" && old.push !== "pending")) continue;
			if (typeof old.sha !== "string" || !/^[0-9a-f]+$/.test(old.sha) || old.sha === sha) continue;
			if ((await git(root, "merge-base", "--is-ancestor", old.sha, sha)).code) continue;
			const { error, retry, ...kept } = old;
			save(old.sha, { ...kept, push: "pushed", pushedAt: at, resolvedBy: sha });
		}
		stdout(`PUSHED: ${sha}`);
	} else {
		const text = clean(pushed.out);
		if (text) stderr(text);
		// The diagnostic: git's last lines, without its "To <url>" and hint lines, so the remote's own message stays.
		let why = text.split("\n").filter((l) => l.trim() && !l.startsWith("To ") && !l.startsWith("hint:")).slice(-3).map((l) => `${l} `).join("").slice(0, 300).replace(/ *$/, "");
		if (timedOut) why = `stopped after ${pushTo}s (ROUNDHOUSE_PUSH_TIMEOUT)${why ? `: ${why}` : ""}`;
		const retry = `git push ${rname} main`;
		save(sha, { ...rec, push: "failed", error: why || "git push failed", retry });
		stdout(`UNPUSHED: ${sha} (main is published locally; the push to ${rname} failed: ${why || "git push failed"}). Retry: ${retry} (the next publication also pushes again).`);
	}
	prune();
	handle.end(0);
}
