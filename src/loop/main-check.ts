// Main stays green (src/loop/loop.ts): after main changes the loop checks it at that SHA in its pristine .main-check, through
// roundhouse verify --fresh (src/publish/verify.ts), or with publish "merge-request" reads the CI status of the remote's main; a failing main
// files one repair issue (and admission narrows to it, checks.gate) until a later SHA passes. Local main follows the
// remote's for publish "merge-request" (syncMain). makeMainCheck(deps) is called once by the loop, which passes the state and
// effects it uses: config, env, platform (process.platform's names), root, common, tool, statusDir, mainCheck, records, checks (checks.json), the commands
// (run, must, as, kataDo, showIssue), the feed (say, alert, clock, clip and its colours), its timers (after, ms, round),
// tick and finishIfDone, and its state as getters: draining(), with pristine and drift (src/loop/worktrees.ts). It returns
// checkMain, syncMain, fetchMain and fastForward (src/publish/pulls.ts lands a merged pull request with
// them), checking() and checkingSha() (board.json's checking), and stop() (a drain or detach aborts a running check).
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { CONFIG, isObject } from "../config/load.ts";
import type { Config } from "../config/load.ts";
import { MAIN_CHECK, verifyDir, verifyState } from "../publish/checks.ts";
import { readCi } from "../publish/github.ts";
import type { CiState } from "../publish/github.ts";
import { atomicWrite, readJson } from "../runtime/files.ts";
import { commandOf as readCommand, pidAlive } from "../runtime/process.ts";
import type { RunRecord } from "./records.ts";
import { messageOf } from "./types.ts";
import type { KataDo, Must, Paint, Run, Say, ShowIssue } from "./types.ts";
import type { makeWorktrees } from "./worktrees.ts";

// results[sha] and the failing main the loop persists in checks.json (see makeChecks).
export type CheckStatus = "ok" | "fail" | "unknown";
export interface CheckResult { status: CheckStatus; at: number }
export interface BrokenMain { sha: string; at: number; check: string | null; detail: string | null }
export interface ChecksState { results: Record<string, CheckResult>; broken: BrokenMain | null; repair: { sha: string; issue: string } | null }
// admission's narrowing: null admits anything, { only } just the repair issue, { block } nothing (broken, no repair issue yet).
export type Gate = { only: string; block?: undefined } | { block: true; only?: undefined } | null;
export type Checks = ReturnType<typeof makeChecks>;

// A main check's outcome, as the check or the CI read gives it. pending records nothing.
interface MainOutcome { status: CheckStatus | "pending"; check?: string; detail?: string; why?: string }

export interface MainCheckDeps {
	config: Config;
	env: NodeJS.ProcessEnv;
	platform: NodeJS.Platform;
	root: string;
	common: string;
	tool: string;
	statusDir: string;
	mainCheck: string;
	records: { load(): { records: RunRecord[]; unreadable: string[] } };
	checks: Checks;
	run: Run;
	must: Must;
	as: (author?: string) => { env: NodeJS.ProcessEnv };
	kataDo: KataDo;
	showIssue: ShowIssue;
	say: Say;
	alert: (text: string, kind?: string) => void;
	clock: () => string;
	clip: (s: string, n: number, tail?: boolean) => string;
	dim: Paint;
	green: Paint;
	yellow: Paint;
	red: Paint;
	after: (fn: () => void, n: number) => void;
	ms: (n: number) => number;
	round: (name: string) => void;
	tick: () => Promise<void>;
	finishIfDone: () => void;
	draining: () => boolean;
	pristine: ReturnType<typeof makeWorktrees>["pristine"];
	drift: ReturnType<typeof makeWorktrees>["drift"];
}

export function makeMainCheck({ config, env, platform, root, common, tool, statusDir, mainCheck, records, checks, run, must, as, kataDo, showIssue, say, alert, clock, clip, dim, green, yellow, red, after, ms, round, tick, finishIfDone, draining, pristine, drift: driftOf }: MainCheckDeps) {
	let checking = false, checkingSha: string | null = null, stopCheck: AbortController | null = null, movedTo: string | null = null; // stopCheck: aborts the running main check; movedTo: main's tip that superseded it
	// ── main stays green ────────────────────────────────────────────────────────────────────────
	// Checked by SHA, saved in checks.json. Failing: a harness issue, and admission narrows to it.
	async function ensureRepair(detail?: string): Promise<string | undefined> {
		const b = checks.state.broken;
		if (!b) return undefined;
		// A deleted repair issue (kata show: issue_not_found) is replaced even for the same SHA: admission
		// narrowed to an issue that no longer exists admits nothing. Any other read failure is left to retry.
		// A closed one on the same SHA (a flaky check the repair session couldn't reproduce, or a hand close)
		// first has the check rerun there: a pass clears broken; a fresh failure (detail given) reopens it.
		// A rerun that ended unknown keeps its result, so needs()'s backoff spaces the next one. Returns the
		// closed issue's id then: admission stays narrowed to it until a rerun decides.
		const prev = checks.state.repair?.issue;
		let status: string | undefined = prev ? await showIssue(prev).then((s) => s.issue.status, (e: unknown) => { if (/issue_not_found/.test(messageOf(e))) return "deleted"; throw e; }) : undefined;
		const same = checks.state.repair?.sha === b.sha;
		if (same && prev && status === "closed") {
			if (detail === undefined) {
				if (checks.state.results[b.sha]?.status !== "unknown") checks.forget(b.sha);
				return prev;
			}
			await kataDo(["reopen", prev], "roundhouse");
			alert(`main still fails the check at ${b.sha.slice(0, 8)}: ${prev} is reopened and the only work admitted.`);
			status = "open";
		} else if (same && status !== "deleted") return undefined;
		const text = detail ?? b.detail; // a round with no fresh failure files with the output checks.json kept
		const body = `The check (\`${b.check ?? `committed in ${CONFIG} at that commit`}\`) fails on main at ${b.sha.slice(0, 12)}:\n\n${text ?? "(details were in the loop's output; run the check on that commit)"}\n\nFix it on a branch and merge it as usual.`;
		if (status === "open" && prev) {
			await kataDo(["comment", prev, "-m", body], "roundhouse");
			checks.setRepair(b.sha, prev);
			return undefined;
		}
		// --force-new: kata refuses a title like a closed earlier repair issue's ("Fix main: the check fails at <other sha>");
		// the idempotency key is what keeps one issue per failing SHA.
		const key = `main-fail-${b.sha}${status === "deleted" ? `-after-${prev}` : ""}`; // the old key may still name the deleted issue
		const created: unknown = JSON.parse(await must(["kata", "create", `Fix main: the check fails at ${b.sha.slice(0, 8)}`, "--label", "harness", "--priority", "0", "--body", body, "--idempotency-key", key, "--force-new", "--json"], as("roundhouse")));
		const id = isObject(created) && isObject(created.issue) ? created.issue.short_id : undefined;
		if (typeof id !== "string") throw new Error("kata create printed no issue id");
		checks.setRepair(b.sha, id);
		alert(`main fails the check at ${b.sha.slice(0, 8)}: ${id} is the only work admitted.`);
		return undefined;
	}
	// A failing main check's whole output goes to .git/roundhouse/main-fail-<sha>.log; the repair issue gets that
	// path and a short tail. Check output is untrusted text (it can print env values, or text written to steer an
	// agent), and kata is shared with everyone the daemon serves: a tail is enough to start from.
	function mainFailDetail(sha: string, output: string) {
		const tail = output.split("\n").filter((l) => !/^ok\s/.test(l)).join("\n").trim().split("\n").slice(-20).map((l) => l.slice(0, 300)).join("\n");
		const log = join(statusDir, `main-fail-${sha}.log`);
		let where = `Its full output is in ${log}.`;
		try { atomicWrite(log, output); } catch (e) { where = `Its full output couldn't be saved (${messageOf(e)}): run the check on that commit.`; }
		return `${where} Its last lines:\n\n\`\`\`\n${tail}\n\`\`\``;
	}
	// The check main is judged by is the one committed at that SHA, never the startup checkout's config.
	async function committedCheck(sha: string) {
		const r = await run(["git", "show", `${sha}:${CONFIG}`]);
		if (r.code) throw new Error(`${CONFIG} can't be read at ${sha.slice(0, 8)}: ${r.err || r.code}`);
		let check: unknown;
		try { const parsed: unknown = JSON.parse(r.out); check = isObject(parsed) ? parsed.check : undefined; } catch { throw new Error(`${CONFIG} at ${sha.slice(0, 8)} isn't valid JSON`); }
		if (typeof check !== "string" || !check.trim()) throw new Error(`${CONFIG} at ${sha.slice(0, 8)} has no check command`);
		return check;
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
	const commandOf = (pid: number) => readCommand(pid, run, platform);
	async function earlierChecks() {
		const real = (dir: string) => { try { return realpathSync(dir); } catch { return dir; } };
		const v = verifyState(verifyDir(common, config.checks, env), config.checks), here = real(mainCheck), live: number[] = [];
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
	async function settleRepair(repair: { sha: string; issue: string }, sha: string) {
		const shown = await showIssue(repair.issue);
		if (shown.issue.status !== "open") return;
		const { records: saved, unreadable } = records.load();
		const worked = unreadable.length > 0 || shown.issue.owner || saved.some((r) => r.id === repair.issue);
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
		if (checking) return void stopIfMainMoved().catch((e: unknown) => say(red(`${clock()}  checking whether main moved: ${messageOf(e)}`)));
		if (draining()) return; // a draining loop exits; the next one checks main
		checking = true;
		stopCheck = new AbortController();
		movedTo = null;
		let again = false; // main moved on: check its new tip at once
		// The errors this round says, by once key: a key a round ends without is forgotten, so the same error after
		// a round that went through is said again, while one that repeats each round is said once (feed.jsonl is cut at 1 MiB).
		const erred = new Set();
		const sayErr = (key: string, text: string) => { erred.add(key); once(key, text, (t: string) => say(red(`${clock()}  ${t}`))); };
		try {
			const closedRepair = await ensureRepair();
			const ci = config.publish === "merge-request"; // CI is the check: the remote main head's status is read, and nothing runs here
			let sha: string;
			try { sha = ci ? await remoteMain() : await must(["git", "rev-parse", "main"]); } catch (e) { if (!ci) throw e; return void once("ci", messageOf(e), (t) => say(red(`${clock()}  checking main: ${t}`))); }
			// a failed CI is read again each round, so a rerun that passes closes the repair issue
			if (!checks.needs(sha) && !(ci && checks.state.results[sha]?.status === "fail")) return;
			const earlier = ci ? [] : await earlierChecks();
			if (earlier.length) { // nothing recorded: this SHA is checked once they're gone, polled every 2 s
				if (toldEarlier !== String(earlier)) say(yellow(`${clock()}  an earlier main check (roundhouse verify pid ${earlier.join(", ")}) still runs in ${mainCheck}: asked it to stop; checking main at ${sha.slice(0, 8)} waits until it has ended`));
				toldEarlier = String(earlier);
				if (!checkSoon) { checkSoon = true; after(() => { checkSoon = false; void checkMain(); }, ms(2000)); }
				return;
			}
			let status: CheckStatus = "unknown", detail: string | undefined, check: string | null = null, why = "it couldn't run";
			if (ci) {
				const r = await readMainCI(sha);
				if (r.status === "pending") return; // nothing recorded: read again next round
				if (r.status !== "ok" && checks.state.results[sha]?.status === "fail") return; // its repair issue is filed; only a pass changes that
				status = r.status;
				check = r.check ?? null;
				detail = r.detail;
				why = r.why ?? why;
			} else try {
				check = await committedCheck(sha); // missing or invalid is never a pass
				// Always in the pristine .main-check, even if roundhouse merge just ran it: merge's worktree can hold files (untracked .env, a build of other sources) that a fresh clone of the main checkout lacks.
				// --fresh: verify shares passes by SHA across worktrees, and merge's would otherwise stand in for this one.
				await pristine(mainCheck, sha);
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
				if (stopCheck.signal.aborted) return void (again = true, say(yellow(`${clock()}  checking main at ${sha.slice(0, 8)} stopped because main is now ${(movedTo ?? "").slice(0, 8)}`)));
				if (!r.code) {
					const drift = await driftOf(mainCheck, sha);
					if (drift) { why = `it passed but ${drift}`; say(yellow(`${clock()}  the check passed at ${sha.slice(0, 8)} but ${drift}: not recorded as ok; it runs again`)); }
					else { status = "ok"; say(`${clock()}  ${green("✓")} main passes the check at ${sha.slice(0, 8)}`); }
				} else if (r.signal) { why = `it was interrupted (${r.signal})`; say(yellow(`${clock()}  checking main at ${sha.slice(0, 8)} was interrupted (${r.signal}); it runs again`)); }
				else if (/^roundhouse verify: .*nothing ran\b/.test(r.err.split("\n").at(-1) ?? "")) { why = (r.err.split("\n").at(-1) ?? "").replace(/^roundhouse verify: /, ""); say(yellow(`${clock()}  checking main at ${sha.slice(0, 8)} didn't run: ${why} It runs again.`)); }
				else { status = "fail"; detail = mainFailDetail(sha, [r.out, r.err].join("\n")); }
			} catch (e) {
				why = messageOf(e);
				sayErr("main-run", `checking main: ${why}`);
			}
			// A result for a SHA main has left says nothing about main: nothing is recorded, filed or narrowed.
			const tip = ci ? await remoteMain() : await must(["git", "rev-parse", "main"]);
			if (tip !== sha) return void (again = true, say(yellow(`${clock()}  the check at ${sha.slice(0, 8)} ended ${status}, but main is now ${tip.slice(0, 8)}: not recorded; checking ${tip.slice(0, 8)}`)));
			const wasBroken = !!checks.state.broken, repair = checks.state.repair;
			checks.record(sha, status, check, detail);
			if (status === "fail") await ensureRepair(detail);
			else if (status === "unknown" && closedRepair) alert(`the check couldn't be rerun at ${sha.slice(0, 8)} (${why}); ${closedRepair} is closed, so no work is admitted until it reruns in 5 minutes.`);
			else {
				if (status === "ok" && repair?.issue && (repair.sha !== sha || ci)) await settleRepair(repair, sha).catch((e: unknown) => sayErr("main-settle", `settling repair issue ${repair.issue}: ${messageOf(e)}`)); // CI can pass on a rerun of the commit it failed on
				if (wasBroken && !checks.state.broken) void tick(); // admission opens now, not at the next minute's tick
			}
		} catch (e) {
			sayErr("main-round", `checking main: ${messageOf(e)}`);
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
	async function fastForward(tip: string) {
		if ((await run(["git", "merge-base", "--is-ancestor", tip, "main"])).code === 0) return; // main has it
		const at = (await must(["git", "worktree", "list", "--porcelain"])).split("\n\n").find((b) => b.split("\n").includes("branch refs/heads/main"))?.match(/^worktree (.+)$/m)?.[1];
		if (at) {
			if (await must(["git", "status", "--porcelain", "--untracked-files=no"], { cwd: at })) throw new Error(`${at} has main checked out with uncommitted changes, so main can't be fast-forwarded to ${tip.slice(0, 8)}`);
			await must(["git", "merge", "--ff-only", "--quiet", tip], { cwd: at });
		} else await must(["git", "update-ref", "-m", "roundhouse: pull request merged", "refs/heads/main", tip, await must(["git", "rev-parse", "--verify", "refs/heads/main"])]);
	}

	// ── local main follows the remote's (publish "merge-request") ──────────────────────────────────────────
	// With "merge-request" GitHub merges, so main moves on the remote and local main goes stale. Each round (tick) and before a
	// worktree is made, the remote's main is fetched and local main fast-forwarded to it (fastForward, as landing a
	// merged pull request does). Local main with commits the remote lacks is never forced: a notice, once per pair.
	const toldOnce = new Map<string, string>(); // key -> the text last said under it: what repeats each round is said once
	const once = (key: string, text: string, tell: (t: string) => void = (t) => say(yellow(`${clock()}  ${t}`))) => { if (toldOnce.get(key) === text) return; toldOnce.set(key, text); tell(text); };
	const mainRemote = async () => (await run(["git", "config", "branch.main.remote"])).out || "origin";
	async function fetchMain() {
		const remote = await mainRemote();
		await must(["git", "fetch", "--quiet", remote, "main"], { env: { ...env, GIT_TERMINAL_PROMPT: "0" }, timeout: 60_000 });
		return { remote, tip: await must(["git", "rev-parse", "--verify", `refs/remotes/${remote}/main`]) };
	}
	// the remote main head as last fetched: what a "merge-request" project's main check reads CI for
	const remoteMain = async () => must(["git", "rev-parse", "--verify", `refs/remotes/${await mainRemote()}/main`]);
	let syncing: Promise<void> | null = null;
	const syncMain = () => (config.publish === "merge-request" && !draining() ? (syncing ??= syncMainNow().finally(() => { syncing = null; })) : Promise.resolve());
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
		} catch (e) { once("sync", `syncing main with its remote: ${messageOf(e)}`, (t) => say(red(`${clock()}  ${t}`))); }
	}
	// The CI status of main's head sha, as a main check's outcome: { status: ok | fail | pending | unknown, check, detail?, why? }.
	// pending records nothing; none (no status at all) and a failed read are unknown, never fail.
	async function readMainCI(sha: string): Promise<MainOutcome> {
		const short = sha.slice(0, 8), check = "CI on GitHub";
		let r: CiState;
		try { r = await readCi({ run, cwd: root, env }, sha); } catch (e) { once("ci", messageOf(e), (t) => say(red(`${clock()}  checking main: ${t}`))); return { status: "unknown", check, why: messageOf(e) }; }
		toldOnce.delete("ci");
		if (r.kind === "ok") return say(`${clock()}  ${green("✓")} CI passes on main at ${short}`), { status: "ok", check };
		if (r.kind === "pending") return once("pending", `CI on main at ${short} is still running`, (t: string) => say(dim(`${clock()}  ${t}`))), { status: "pending" };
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

// results[sha] = { status: ok | fail | unknown, at }. A failing main restricts admission to its
// repair issue until a later SHA passes. unknown (interrupted, couldn't run) is never ok. broken keeps the
// failing check's output (detail), so a repair issue whose filing failed is filed with it later.
export function makeChecks(file: string, now: () => number = Date.now) {
	const raw = readJson(file, null); // only a missing file starts empty; corrupt JSON throws
	const kept = isObject(raw) ? raw : {};
	const results: Record<string, CheckResult> = {};
	if (isObject(kept.results)) for (const [sha, r] of Object.entries(kept.results)) if (isObject(r) && (r.status === "ok" || r.status === "fail" || r.status === "unknown") && typeof r.at === "number") results[sha] = { ...r, status: r.status, at: r.at };
	const b = kept.broken, rep = kept.repair;
	const s: ChecksState = {
		...kept,
		results,
		broken: isObject(b) && typeof b.sha === "string" && typeof b.at === "number" ? { ...b, sha: b.sha, at: b.at, check: typeof b.check === "string" ? b.check : null, detail: typeof b.detail === "string" ? b.detail : null } : null,
		repair: isObject(rep) && typeof rep.sha === "string" && typeof rep.issue === "string" ? { ...rep, sha: rep.sha, issue: rep.issue } : null,
	};
	const save = () => atomicWrite(file, JSON.stringify(s));
	return {
		state: s,
		needs(sha: string) {
			const r = s.results[sha];
			return !r || (r.status === "unknown" && now() - r.at > 5 * 60_000);
		},
		record(sha: string, status: CheckStatus, check: string | null = null, detail: string | null = null) {
			delete s.results[sha]; // re-recording moves the SHA to newest: eviction drops the oldest
			s.results[sha] = { status, at: now() };
			for (const k of Object.keys(s.results).slice(0, -50)) delete s.results[k];
			if (status === "ok") { s.broken = null; s.repair = null; } else if (status === "fail") s.broken = { sha, at: now(), check, detail };
			save();
		},
		setRepair(sha: string, issue: string) { s.repair = { sha, issue }; save(); },
		forget(sha: string) { delete s.results[sha]; save(); }, // needs(sha) again: the check reruns there
		// null: admit anything; {only}: just the repair issue; {block}: broken and no repair issue yet.
		gate(): Gate { return !s.broken ? null : s.repair?.issue ? { only: s.repair.issue } : { block: true }; },
	};
}
