// roundhouse supervise --projects JSON: what the Tern plugin (host.luau) does about each project it keeps
// running, by supervision() in src/projects/supervise.js, which says why, and bookkeeping(), which says how. JSON: [{ dir (the main
// checkout), slots, session, name, own, exit, since, restart, and what the plugin keeps from the last answer's keep: backoff,
// quick, due, retrying }] (see supervision(); session: the one a Restart keeps, else none; name: the project's name in the block, else none). Reads each repo's loop lock, stopped.json and
// start-error.json; a failure it finds on stderr is saved as start-error.json, so `status --json` (and the
// block) show it like the loop's own. Prints { now (epoch ms), projects: [{ dir, act, delay?, error?, args?, keep, set?,
// wake?, launch?, warn? }] }: keep, set, wake, launch and warn are bookkeeping()'s, what the plugin applies; args are what
// follows bin/roundhouse for a start: run --session <the entry's session, else the Tern session holding a pane in the repo, else one named after the project (its name, else its folder's)> --slots N.
// act "retry": git couldn't say where the repo's state is (timed out, or failed other than "not a git
// repository"), so nothing is known; the plugin changes nothing and asks again next round. Also retry, with its
// error: an entry without a dir, a project whose state couldn't be read or written (the others are still answered),
// and a start while Tern's sessions couldn't be read (a start then would pick the wrong session). A missing folder,
// one git says isn't a checkout, or a git failure other than a timeout that has lasted RETRY_MS (dubious
// ownership, no permission, a broken .git: none of them go away by asking again) is "failed".
// main(deps) (argv as after `roundhouse`) returns the exit code, printing through stdout/stderr; its commands run with env
// through run, its clock is now(), a loop's liveness alive(pid) and platform the OS (process.platform's names), so tests run it in-process.
import { existsSync, mkdirSync } from "node:fs";
import { join, posix, win32 } from "node:path";
import { runCommand } from "../runtime/command.js";
import { atomicWrite, readJson } from "../runtime/files.js";
import { lockOwner, ownerAlive } from "../runtime/owner-lock.js";
import { pathWithin } from "../runtime/platform.js";
import { pidAlive } from "../runtime/process.js";

const RETRY_MS = 60_000; // long enough for a busy index or a moving .git; a timeout alone retries forever (a live loop's git under load)
const safe = (f) => { try { return readJson(f); } catch { return null; } };
// A pane's cwd in dir: as given, or under /private, the path a macOS pane may report for /var or /tmp.
const inside = (cwd, dir, platform) => pathWithin(cwd, dir, platform) || (platform !== "win32" && pathWithin(cwd, `/private${dir}`, platform));

export async function main({ argv, env = process.env, run = runCommand, now: clock = Date.now, alive = pidAlive, stdout = console.log, stderr = console.error, platform = process.platform }) {
	let projects;
	try {
		const at = argv.indexOf("--projects");
		projects = JSON.parse(argv[at + 1]);
		if (at < 0 || !Array.isArray(projects)) throw new Error();
	} catch { stderr("usage: roundhouse supervise --projects JSON"); return 2; }

	const now = clock();
	let tern = null; // tern inspect's sessions, read once and only for a start; null when Tern couldn't be read
	const sessions = async () => (tern ??= run(["tern", "inspect", "--json"], { env, timeout: 5_000 }).then((r) => {
		try { const s = JSON.parse(r.out).sessions; if (!r.code && Array.isArray(s)) return s; } catch {}
		return null;
	}));

	const decide = async (p) => {
		if (typeof p?.dir !== "string") throw new Error(`a project entry without a dir: ${JSON.stringify(p)}`);
		const r = await run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: p.dir, env: { ...env, LC_ALL: "C" }, timeout: 5_000 });
		if (r.code) {
			const why = r.err || `git exited ${r.code}`;
			const gone = !existsSync(p.dir) || (r.code === 128 && /not a git repository/.test(r.err));
			if (gone) return { dir: p.dir, act: "failed", error: `${p.dir} isn't a git checkout: ${why}` };
			const error = `git rev-parse in ${p.dir} failed: ${why}`;
			return !r.timedOut && now - (p.retrying ?? now) >= RETRY_MS ? { dir: p.dir, act: "failed", error } : { dir: p.dir, act: "retry", error };
		}
		const state = join(r.out, "roundhouse");
		const owner = lockOwner(join(state, "loop.lock"));
		const d = supervision(p, { alive: ownerAlive(owner, alive), pid: owner?.pid ?? null, stopped: safe(join(state, "stopped.json")), startError: safe(join(state, "start-error.json")) });
		if (d.save) { mkdirSync(state, { recursive: true, mode: 0o700 }); atomicWrite(join(state, "start-error.json"), JSON.stringify({ at: now, error: d.error })); }
		const { save, ...answer } = d;
		if (d.act !== "start") return { dir: p.dir, ...answer };
		if (typeof p.session === "string" && p.session) return { dir: p.dir, ...answer, args: ["run", "--session", p.session, "--slots", String(p.slots ?? 2)] };
		const list = await sessions();
		if (!list) return { dir: p.dir, act: "retry", error: "couldn't read Tern's sessions (tern inspect failed or timed out)" };
		const held = list.find((s) => s.tabs?.some((t) => t.blocks?.some((b) => inside(b.cwd, p.dir, platform))));
		const named = typeof p.name === "string" && p.name.trim() ? p.name.trim() : (platform === "win32" ? win32 : posix).basename(p.dir);
		return { dir: p.dir, ...answer, args: ["run", "--session", held?.name ?? named, "--slots", String(p.slots ?? 2)] };
	};
	const out = await Promise.all(projects.map((p) => decide(p).catch((e) => ({ dir: p?.dir ?? null, act: "retry", error: e.message })).then((d) => bookkeeping(p, d, now))));
	stdout(JSON.stringify({ now, projects: out }));
	return 0;
}

// What the Tern plugin does about a project it keeps running (`roundhouse supervise`, src/projects/supervise.js).
// p: what the plugin knows: own (the loop process it started still runs), exit ({ status, ms, stderr,
// timedOut } of that process's end, or null: none ended since it last started one, or it can't know, after a
// reload), since (epoch ms of its last launch, null when it hasn't launched one since Start) and backoff (the
// delay its last restart waited), quick (how many exits in a row, up to that launch, were faster than startupMs and said
// nothing; 0 after a healthy run or a Start), restart (the pid of the loop the block's Restart detached, until it's gone). repo:
// what the project's state says: alive (a loop holds its lock: the plugin's or one started by hand) and pid (that
// loop's), stopped ({ at } the loop wrote when it drained or detached) and startError ({ at, error, retryable? }, start-error.json).
// Returns { act } and, by act:
// - running: a loop runs; adopt it, never start another. starting: the plugin's process hasn't taken the lock yet.
// - restarting: the loop a Restart detached still holds the lock (a detach first lets a claim in flight finish); wait.
//   Once it's gone, the plugin's Restart has cleared since, so it's started at once, its stopped.json no stop.
// - stopped: it drained, detached or exited 0 (asked to stop): drop it from the projects to keep running.
// - failed: it failed at startup (start-error.json since the launch, or a nonzero exit in its first seconds
//   that said why on stderr, or the quickExits-th in a row that said nothing: `save`, for start-error.json); stopped
//   too, `error` shown, not retried. A start error marked retryable (a probe's timeout, connection error or provider
//   5xx: it may pass on its own, as a network not up yet after a reboot does) is a start, with the crash backoff.
// - start: launch after `delay` ms: at once when nothing was launched yet, else a crash or kill, backing off
//   1 s doubling to 60 s, from 1 s again after a run of 60 s. `quick` (when above 0) is the plugin's count to keep.
const SUPERVISE = { startupMs: 10_000, healthyMs: 60_000, minDelay: 1_000, maxDelay: 60_000, quickExits: 5 };

export function supervision(p, repo) {
	if (repo.alive) return p.restart != null && repo.pid === p.restart ? { act: "restarting" } : { act: "running" };
	if (p.own) return { act: "starting" };
	if (p.since == null) return { act: "start", delay: 0 };
	const since = (f) => typeof f?.at === "number" && f.at >= p.since;
	if (since(repo.stopped) || p.exit?.status === 0) return { act: "stopped" };
	const backoff = () => Math.min(SUPERVISE.maxDelay, Math.max(SUPERVISE.minDelay, (p.backoff ?? 0) * 2));
	if (since(repo.startError)) return repo.startError.retryable === true ? { act: "start", delay: backoff() } : { act: "failed", error: repo.startError.error };
	const said = (p.exit?.stderr ?? "").trim().split("\n").slice(-8).join("\n");
	const fast = p.exit && !p.exit.timedOut && p.exit.ms < SUPERVISE.startupMs;
	if (fast && said) return { act: "failed", error: said, save: true };
	const quick = fast ? (p.quick ?? 0) + 1 : 0;
	if (quick >= SUPERVISE.quickExits) return { act: "failed", error: `exited ${p.exit.status} after ${+(p.exit.ms / 1000).toFixed(1)} s with no output, ${quick} times in a row`, save: true };
	const healthy = !p.exit || p.exit.timedOut || p.exit.ms >= SUPERVISE.healthyMs;
	return { act: "start", delay: healthy ? SUPERVISE.minDelay : backoff(), ...(quick ? { quick } : {}) };
}

// What the plugin does with supervision's answer d (or a retry supervise gives itself) about p, which it asked with what it
// keeps for the project (backoff, quick, due and retrying, on supervise's clock), at now. Returns d with:
// - keep: all the plugin keeps for the project from now on, sent back in its next ask (an empty one forgets it all): due is
//   when a start may launch (its first answer sets it), retrying the `now` of the first of an unbroken run of retries.
// - set: the fields to set on the project's kv entry (false clears one), when any: run false for stopped and failed, since
//   (with pid cleared) for a launch or the first round that finds a loop running before any launch, restart false once the
//   loop a Restart detached is gone. A set the plugin can't write voids the rest of the answer: it asks again next round.
// - wake: ms until a start falls due, with the first answer that sets its due, so a round comes then and not a backstop later.
// - launch: true when the plugin launches d.args now (its due has come); warn: a line for its log (failed's, stopped's error).
export function bookkeeping(p, d, now) {
	const was = { backoff: p?.backoff ?? 0, quick: p?.quick ?? 0, due: p?.due ?? null, retrying: null };
	const set = {}, out = { ...d };
	if (p?.restart != null && d.act !== "restarting" && d.act !== "retry") set.restart = false;
	let keep = was;
	if (d.act === "retry") keep = { ...was, retrying: p?.retrying ?? now }; // git couldn't answer: everything stays as it was
	else if (d.act === "stopped" || d.act === "failed") {
		set.run = false;
		keep = {};
		if (d.error) out.warn = d.error;
	} else if (d.act === "start") {
		const due = was.due ?? now + d.delay;
		if (was.due === null && d.delay > 0) out.wake = d.delay;
		if (now >= due) {
			Object.assign(set, { since: now, pid: false });
			keep = { backoff: d.delay, quick: d.quick ?? 0, due: null, retrying: null };
			out.launch = true;
		} else keep = { ...was, due };
	} else if (d.act !== "restarting") { // running, starting: a start no longer waits (restarting: the detached loop still runs)
		keep = { ...was, due: null };
		if (d.act === "running" && p?.since == null) set.since = now; // adopted before any launch: a stop from now on is a stop
	}
	out.keep = Object.fromEntries(Object.entries(keep).filter(([, v]) => v !== null));
	if (Object.keys(set).length) out.set = set;
	return out;
}
