// Main stays green (src/loop.js): after main changes the loop checks it at that SHA in its pristine .main-check, through
// roundhouse verify --fresh (src/verify.js), or with publish "pr" reads the CI status of the remote's main; a failing main
// files one repair issue (and admission narrows to it, checks.gate) until a later SHA passes. Local main follows the
// remote's for publish "pr" (syncMain). makeMainCheck(deps) is called once by the loop, which passes the state and
// effects it uses: config, env, platform (process.platform's names), root, common, tool, statusDir, mainCheck, records, checks (checks.json), the commands
// (run, must, as, kataDo, showIssue), the feed (say, alert, clock, clip and its colours), its timers (after, ms, round),
// tick and finishIfDone, and its state as getters: draining(), with add and linkShared (src/worktrees.js). It returns
// checkMain, syncMain, fetchMain and fastForward (src/pulls.js lands a merged pull request with
// them), checking() and checkingSha() (board.json's checking), and stop() (a drain or detach aborts a running check).
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { atomicWrite, CONFIG, MAIN_CHECK, pidAlive, readCi, verifyDir, verifyState } from "./core.js";

export function makeMainCheck({ config, env, platform, root, common, tool, statusDir, mainCheck, records, checks, run, must, as, kataDo, showIssue, say, alert, clock, clip, dim, green, yellow, red, after, ms, round, tick, finishIfDone, draining, add, linkShared }) {
	let checking = false, checkingSha = null, stopCheck = null, movedTo = null; // stopCheck: aborts the running main check; movedTo: main's tip that superseded it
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
	// null when .main-check is a detached, clean checkout of sha (ignored build folders don't count), else why not.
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
	// then detached at sha. Ignored build folders stay. Anything that isn't that worktree is left alone. A new one is
	// made as a session's worktree is (src/worktrees.js add), at sha.
	async function refreshMainCheck(sha) {
		const fresh = !existsSync(mainCheck);
		if (fresh) await add(mainCheck, sha);
		else {
			const git = (...a) => must(["git", ...a], { cwd: mainCheck });
			const [top, gc] = [await git("rev-parse", "--show-toplevel"), await git("rev-parse", "--path-format=absolute", "--git-common-dir")];
			if (realpathSync(top) !== realpathSync(mainCheck) || realpathSync(gc) !== realpathSync(common)) throw new Error(`${mainCheck} isn't this repository's worktree; left alone`);
			await git("reset", "--hard", "-q");
			await git("clean", "-fdq");
			await git("switch", "--detach", "-q", sha);
		}
		await linkShared(mainCheck, fresh); // the check reads shared inputs (fixtures, models' references) like any worktree's
		const drift = await mainCheckDrift(sha);
		if (drift) throw new Error(`${mainCheck} couldn't be made a clean checkout of ${sha.slice(0, 8)}: ${drift}`);
	}
	// A main check this loop didn't start can still be building in .main-check: roundhouse verify runs in a process group
	// of its own, so a loop killed outright (SIGKILL) leaves its check running, and resetting .main-check under it would
	// make it pass or fail spuriously. The live verifies for the main check at .main-check (verifyState: a holder whose
	// pid or guard lives, or a waiting ticket), their pids. Each one whose command line (ps; on Windows, PowerShell's
	// Win32_Process) shows a roundhouse verify is stopped once: SIGTERM on macOS and Linux, which verify passes on to its
	// check's process group, keeping its slot until that exits; on Windows, which has no signals, taskkill /T /F ends it
	// and its check's tree. A record whose pid is alive but no longer a roundhouse verify (reused) is stale: skipped. One
	// whose command can't be read is never stopped and not waited on: the feed says so, once per pid.
	const termed = new Set();
	const commandOf = async (pid) => {
		const r = await run(platform === "win32"
			? ["powershell", "-NoProfile", "-NonInteractive", "-Command", `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`]
			: ["ps", "-o", "command=", "-p", String(pid)]);
		return r.code || !r.out ? null : r.out;
	};
	async function earlierChecks() {
		const real = (dir) => { try { return realpathSync(dir); } catch { return dir; } };
		const v = verifyState(verifyDir(common, config.checks, env), config.checks), here = real(mainCheck), live = [];
		for (const r of [...v.holders, ...v.waiting]) {
			if (r.for !== MAIN_CHECK || !r.cwd || real(r.cwd) !== here) continue;
			if (pidAlive(r.pid)) {
				const command = await commandOf(r.pid);
				if (command === null) {
					if (pidAlive(r.pid)) once(`unread-${r.pid}`, `pid ${r.pid}, recorded as an earlier main check in ${mainCheck}, is alive but its command can't be read: left alone, and checking main doesn't wait for it`);
					continue; // else it ended meanwhile
				}
				if (!/\broundhouse"? verify\b/.test(command)) continue; // a quoted path on Windows: "C:\…\bin\roundhouse" verify
				if (!termed.has(r.pid)) {
					termed.add(r.pid);
					if (platform === "win32") void run(["taskkill", "/pid", String(r.pid), "/T", "/F"]);
					else try { process.kill(r.pid, "SIGTERM"); } catch {}
				}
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
		if (draining()) return; // a draining loop exits; the next one checks main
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
				// Always in the pristine .main-check, even if roundhouse merge just ran it: merge's worktree can hold files (untracked .env, a build of other sources) that a fresh clone of the main checkout lacks.
				// --fresh: verify shares passes by SHA across worktrees, and merge's would otherwise stand in for this one.
				await refreshMainCheck(sha);
				checkingSha = sha;
				say(dim(`${clock()}  checking main at ${sha.slice(0, 8)}…`));
				// through roundhouse verify: it waits its turn behind sessions' and merges' checks (bounded; a drain's abort kills the wait too).
				// Without BUN_FEATURE_FLAG_NO_ORPHANS (a loop run under `bun --no-orphans` has it): on Linux it gives verify's
				// children PR_SET_PDEATHSIG, so the abort's SIGKILL would kill its guard and the check's shell outright and leave
				// the check's own children running, where the guard TERMs the check's whole process group.
				const { ROUNDHOUSE_SESSION: _, BUN_FEATURE_FLAG_NO_ORPHANS: __, ...verifyEnv } = env;
				const r = await run([process.execPath, join(tool, "bin/roundhouse"), "verify", "--fresh", "--for", MAIN_CHECK], { cwd: mainCheck, env: verifyEnv, timeout: 0, signal: stopCheck.signal }); // a project build has no short deadline; mainCheck is at sha, so HEAD's check is this one
				// A drain stopped it: record nothing, so the next loop runs it again at this SHA at once.
				if (stopCheck.signal.aborted && (draining() || !movedTo)) return say(yellow(`${clock()}  checking main at ${sha.slice(0, 8)} stopped by the drain; the next loop runs it again`));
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
	const syncMain = () => (config.publish === "pr" && !draining() ? (syncing ??= syncMainNow().finally(() => { syncing = null; })) : Promise.resolve());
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
	return { checkMain, syncMain, fetchMain, fastForward, checking: () => checking, checkingSha: () => checkingSha, stop: () => stopCheck?.abort() };
}
