// A project's tasks (docs/tasks.md): .roundhouse/config.json's tasks, each a command a running loop runs on a schedule (every N
// seconds, or at HH:MM local time once a day), beside admission and in no session slot, or an issue it files for an agent.
// A command run is headless by default: `if` (when set) and the command run with sh -c in the task's own pristine
// worktree detached at main's sha (<worktrees>/.task-<name>, made and reset as .main-check is: src/loop/worktrees.ts pristine),
// never the main checkout, with ROUNDHOUSE_TASK and ROUNDHOUSE_MAIN_SHA set. `if` exiting non-zero skips the run (not a
// failure). The command past its timeout is TERMed, then KILLed 10 s on, as its process group (runCommand's grace). A
// headless command that exits 0 but changed the worktree (files, or HEAD moved) fails, and the worktree is put back: only
// checked work reaches main. Refs it made are its own.
// "worktree": true: the same folder is made fresh each run (as a session's: clone, shared) on branch
// roundhouse/task-<name> from main, and the command may commit there. Exit 0 with nothing new passes (worktree and branch
// removed); uncommitted or untracked files fail; commits that change a guarded path (GUARDED in src/publish/guarded.ts) are refused; any other
// commits are published by `roundhouse merge <branch> --verified <head>` (src/publish/merge.ts: main's check under the publish
// lock, then fast-forward and push; publish "merge-request": a pull request titled "Task <name>", ROUNDHOUSE_TASK telling merge).
// A landing is appended to log.jsonl (role task, id task:<name>). A failed run keeps its worktree and branch until the
// task's next run starts, which removes them.
// One run at a time per task, loop or `roundhouse task run`: each takes tasks/<name>.lock (fileLock (src/runtime/file-lock.ts)) first.
// Each task's record is tasks/<name>.json in the state dir: { seen (when a loop first saw it), started, ended, ok,
// skipped, code, reason, tail }, and while a run holds its lock running: { pid, since }. A task is due at the first
// occurrence after its last run's start that isn't inside that
// run (an occurrence while it ran is skipped); never run, at the first after `seen`. So a loop started after missed
// occurrences runs it once, however many it missed. An issue task (action `issue`) files that issue as roundhouse with metadata task.name instead of running
// a command, after its `if` (when set) passes, and files no other while an open issue with that task.name exists (the
// occurrence is skipped, naming it): the loop's intake then admits it like any issue. Its record gets the issue's id.
// A failed command run (not a skip, not an issue task's, not one the loop's detach cut off) files one issue as roundhouse
// (title "Task <name> failed: <reason>", label bug, metadata task.failure <name>; its body is what a session needs to find
// the cause), loop or `roundhouse task run` alike; while an open issue with that task.failure exists a further failure
// comments on it instead, and the next pass comments once that it passed again (the record's `failing` says one is owed).
// The loop never closes it. A closed one is gone: the next failure files a new one.
// makeTasks is the loop's part (src/loop/loop.ts); main is `roundhouse task run <name> [--force]`; taskRows is status's.
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { isUuid, notProject, requireState } from "../runtime/project-state.ts";
import { TOOL } from "../runtime/tool-root.ts";
import { runCommand, commands } from "../runtime/command.ts";
import { CONFIG, isObject, readConfig } from "../config/load.ts";
import type { Config, TaskConfig } from "../config/load.ts";
import { issuesOf } from "../issues/status.ts";
import { guardedSpecs } from "../publish/guarded.ts";
import { appendOnce, atomicWrite, readJson } from "../runtime/files.ts";
import { ago } from "../runtime/time.ts";
import { fileLock } from "../runtime/file-lock.ts";
import type { FileLockResult } from "../runtime/file-lock.ts";
import { makeWorktrees } from "./worktrees.ts";
import type { Worktrees } from "./worktrees.ts";
import { messageOf } from "./types.ts";
import type { Must, Paint, Run, Say, Timer, Timers } from "./types.ts";
import type { LogRecord } from "./records.ts";

// tasks/<name>.json: what a task's last run left (see the header). Every field is optional: readers check what they use.
export interface TaskRecord {
	seen?: number; started?: number; ended?: number; ok?: boolean; skipped?: boolean; code?: number | null; reason?: string | null; tail?: string;
	issue?: string; failing?: boolean; running?: { pid: number; since: number };
}
// A finished run: "busy" is a run that never started (another holds the task's lock).
export interface TaskRun { outcome: "pass" | "skip" | "fail"; reason: string | null; output: string; rec: TaskRecord; landed: string | null; submitted: string | null }
export type TaskResult = { outcome: "busy" } | TaskRun;
export interface RunTaskDeps {
	force?: boolean; statusDir: string; wtDir: string; env: NodeJS.ProcessEnv; sh?: string;
	run: Run; must: Must; kata: (args: string[]) => Promise<string>;
	pristine: Worktrees["pristine"]; add: Worktrees["add"]; linkShared: Worktrees["linkShared"];
	tool: string; flock: (file: string) => Promise<FileLockResult>; clock: Timers; signal?: AbortSignal; started?: () => void;
}
// status's row of a task.
export interface TaskRow { name: string; every: number | null; at: string | null; last: TaskRecord | null; next: number }

export const usage = "usage: roundhouse task run <name> [--force] [--checkout <uuid>]";
const GRACE = 10_000;
export const taskBranch = (name: string): string => `roundhouse/task-${name}`;
const dirOf = (statusDir: string) => join(statusDir, "tasks");
// A record is read back from disk; every field is optional, so any JSON object is one.
export const taskRecord = (statusDir: string, name: string): TaskRecord | null => { try { const r = readJson(join(dirOf(statusDir), `${name}.json`), null); return isObject(r) ? r : null; } catch { return null; } };
function save(statusDir: string, name: string, rec: TaskRecord) {
	mkdirSync(dirOf(statusDir), { recursive: true, mode: 0o700 });
	atomicWrite(join(dirOf(statusDir), `${name}.json`), JSON.stringify(rec));
}

// The occurrence after t: t + every, or the next HH:MM (local) after t.
function after(task: Pick<TaskConfig, "every" | "at">, t: number): number {
	if (task.every) return t + task.every * 1000;
	const [h = 0, m = 0] = (task.at ?? "").split(":").map(Number), d = new Date(t);
	d.setHours(h, m, 0, 0);
	if (d.getTime() <= t) d.setDate(d.getDate() + 1);
	return d.getTime();
}
// When the task is next due (ms): see the header. rec null (never seen): from now.
export function nextDue(task: Pick<TaskConfig, "every" | "at">, rec: TaskRecord | null, now: number): number {
	if (rec?.started == null) return after(task, rec?.seen ?? now);
	let due = after(task, rec.started);
	while (rec.ended != null && due <= rec.ended) due = after(task, due);
	return due;
}

// A worktree's uncommitted and untracked files, as a failure says them (untrimmed: each line's status column matters).
const filesOf = async (wt: string, run: Run) => (await run(["git", "status", "--porcelain"], { cwd: wt, trim: false })).out.split("\n").filter(Boolean)
	.map((l) => `${l.slice(3)} (${l.startsWith("??") ? "new" : l.slice(0, 2).includes("D") ? "deleted" : "changed"})`);
// What changed in the worktree, as the failure says it: its files, then the commits HEAD moved by.
async function changes(wt: string, sha: string, run: Run): Promise<string> {
	const git = (...a: string[]) => run(["git", ...a], { cwd: wt });
	const files = await filesOf(wt, run);
	const head = (await git("rev-parse", "HEAD")).out;
	const commits = head === sha ? [] : (await git("log", "--format=%h %s", `${sha}..${head}`)).out.split("\n").filter(Boolean);
	if (head !== sha && !commits.length) commits.push(`HEAD moved to ${head.slice(0, 8) || "an unreadable commit"}`);
	return [...(files.length ? [`files ${files.join(", ")}`] : []), ...(commits.length ? [`commits ${commits.join("; ")}`] : [])].join("; ");
}
// A worktree run's leftovers gone: its folder (a worktree of this repository) and its branch.
async function clear(wt: string, branch: string, run: Run, must: Must) {
	if (existsSync(wt)) await must(["git", "worktree", "remove", "--force", wt]);
	if (!(await run(["git", "rev-parse", "--verify", "-q", `refs/heads/${branch}`])).code) await must(["git", "branch", "-D", branch]);
}

// One run of task name, by the rules above. Returns { outcome: "pass" | "skip" | "fail" | "busy", reason, output, rec,
// landed (the sha a worktree run put on main), submitted (its pull request, publish "merge-request") } (busy: another run of it holds
// its lock; nothing ran or was recorded). started() is called once it holds the lock.
// deps: statusDir, wtDir, env, sh, run, must, kata(args) (one kata call as roundhouse, its stdout), pristine, add and
// linkShared (src/loop/worktrees.ts), tool (this checkout of roundhouse, whose merge publishes), flock, clock { now, setTimeout,
// clearTimeout }, signal (aborts what runs: the loop's detach).
export async function runTask(name: string, task: TaskConfig, { force = false, statusDir, wtDir, env, sh = "sh", run, must, kata, pristine, add, linkShared, tool, flock, clock, signal, started = () => {} }: RunTaskDeps): Promise<TaskResult> {
	mkdirSync(dirOf(statusDir), { recursive: true, mode: 0o700 });
	const lock = await flock(join(dirOf(statusDir), `${name}.lock`));
	if (lock.code === 75) return { outcome: "busy" };
	const start = clock.now(), output: string[] = [], prior = taskRecord(statusDir, name), seen = prior?.seen;
	// The assertion only widens: the closures below assign outcome, which TS's flow analysis doesn't follow, so it would
	// otherwise treat it as still "fail" at the end.
	let outcome = "fail" as TaskRun["outcome"];
	let reason: string | null = null, brief: string | null = null, code: number | null = null, issue: string | null = null, landed: string | null = null, submitted: string | null = null, mainSha: string | null = null;
	// while it runs, its record says by whom (the settings' Run now is disabled meanwhile); the record at its end drops it
	try { save(statusDir, name, { ...prior, running: { pid: process.pid, since: start } }); } catch {}
	started();
	const attempt = async () => {
		if (lock.code !== 0) throw new Error(`couldn't take its lock: ${("error" in lock ? lock.error : undefined) ?? `exit ${lock.code}`}`);
		const sha = mainSha = await must(["git", "rev-parse", "main"]);
		const wt = join(wtDir, `.task-${name}`), branch = taskBranch(name);
		if (task.worktree) {
			await clear(wt, branch, run, must); // the last run's, kept if it failed
			await add(wt, sha);
			await linkShared(wt, true);
			await must(["git", "switch", "-q", "-c", branch], { cwd: wt });
		} else await pristine(wt, sha);
		const tenv = { ...env, ROUNDHOUSE_TASK: name, ROUNDHOUSE_MAIN_SHA: sha };
		const exec = async (cmd: string) => {
			const stop = new AbortController(), cut = () => stop.abort();
			let timedOut = false;
			const timer = clock.setTimeout(() => { timedOut = true; stop.abort(); }, Math.min(task.timeout * 1000, 2 ** 31 - 1));
			signal?.addEventListener("abort", cut, { once: true });
			try {
				const r = await run([sh, "-c", cmd], { cwd: wt, env: tenv, timeout: 0, signal: stop.signal, grace: GRACE });
				output.push(...[r.out, r.err].filter(Boolean));
				return { ...r, timedOut };
			} finally { clock.clearTimeout(timer); signal?.removeEventListener("abort", cut); }
		};
		if (task.issue) {
			const open = issuesOf(JSON.parse(await kata(["list", "--status", "open", "--meta", `task.name=${name}`, "--limit", "0", "--json"])));
			const held = open[0];
			if (held) { outcome = "skip"; reason = `${held.short_id} is still open`; return; }
		}
		if (task.if && !force) {
			const r = await exec(task.if);
			if (r.code || r.timedOut) {
				code = r.code;
				outcome = "skip";
				reason = r.timedOut ? `its if timed out after ${task.timeout} s` : `its if exited ${r.code}`;
				return;
			}
		}
		if (task.issue) {
			const i = task.issue;
			// --force-new: kata refuses a title like a closed earlier issue's, and a recurring task re-files its own; no priority is
			// "none", which intake sets as it does for any issue
			const made: unknown = JSON.parse(await kata(["create", ...(i.body ? [`--body=${i.body}`] : []), ...(i.labels ?? []).flatMap((l) => ["--label", l]),
				"--priority", String(i.priority ?? "none"), "--meta", `task.name=${name}`, "--force-new", "--json", "--", i.title]));
			const filed = isObject(made) && isObject(made.issue) ? made.issue.short_id : undefined;
			if (typeof filed !== "string") throw new Error("kata create printed no issue");
			issue = filed;
			output.push(`filed ${issue}`);
			code = 0;
			outcome = "pass";
			return;
		}
		const r = await exec(task.command ?? "");
		code = r.code;
		if (r.timedOut) { reason = `it outlived its timeout (${task.timeout} s) and was terminated`; brief = "it timed out"; }
		else if (signal?.aborted) reason = "the loop stopped it";
		else if (r.code) { reason = `it exited ${r.code}`; brief = `it exited ${r.code}`; }
		else if (task.worktree) await publish(wt, sha, branch);
		else {
			const what = await changes(wt, sha, run);
			if (!what) outcome = "pass";
			else {
				reason = `a headless task may not change its worktree, but it changed ${what}; it was put back and nothing reached main. A task that commits needs "worktree": true`;
				brief = "it changed its worktree";
				await pristine(wt, sha);
			}
		}
	};
	// A worktree run's command exited 0: what it left decides (see the header). A failure keeps the worktree and branch.
	const publish = async (wt: string, sha: string, branch: string) => {
		const kept = `Nothing was published; ${branch} and its worktree ${wt} are kept until the task's next run`;
		const files = await filesOf(wt, run);
		if (files.length) { brief = "it left uncommitted changes"; return void (reason = `task ${name} left ${files.join(", ")} uncommitted: a task must commit what it means to keep. ${kept}`); }
		const head = await must(["git", "rev-parse", "HEAD"], { cwd: wt });
		if (head === sha) { await clear(wt, branch, run, must); return void (outcome = "pass"); }
		const guarded = (await must(["git", "diff", "--name-only", `${sha}...${head}`, "--", ...guardedSpecs()], { cwd: wt })).split("\n").filter(Boolean);
		if (guarded.length) { brief = "its commits change guarded files"; return void (reason = `its commits change ${guarded.join(", ")}, which a task's branch may not, as a session's may not: a human changes those on main. ${kept}`); }
		// The real command, as an evaluator's: its check, lock, train and push are merge's own. No session runs it.
		const { ROUNDHOUSE_SESSION: _, BUN_FEATURE_FLAG_NO_ORPHANS: __, ...menv } = env;
		const m = await run([process.execPath, join(tool, "bin/roundhouse"), "merge", branch, "--verified", head], { cwd: wt, env: { ...menv, ROUNDHOUSE_TASK: name }, timeout: 0, signal });
		output.push(...[m.out, m.err].filter(Boolean));
		if (signal?.aborted) return void (reason = `the loop stopped it while roundhouse merge published ${branch}`);
		if (m.code) {
			const said = `${m.out}\n${m.err}`.split("\n").filter((l) => l.startsWith("Stopping: ")).map((l) => l.slice(10)).join(" ") || `roundhouse merge exited ${m.code}.`;
			let check: unknown = null;
			if (/the check failed/.test(said)) try { const cfg: unknown = JSON.parse((await run(["git", "show", `main:${CONFIG}`])).out); check = isObject(cfg) ? cfg.check : null; } catch {}
			brief = check ? "its check failed" : "its branch wasn't published";
			return void (reason = `${check ? `the check (${check}) failed on ${head.slice(0, 8)}` : `roundhouse merge didn't publish ${branch}`}: ${said} ${kept}`);
		}
		landed = /^Published \S+ at ([0-9a-f]+) to main/m.exec(m.out)?.[1] ?? null;
		submitted = /^SUBMITTED: [0-9a-f]+ as (pull request #\d+ \(\S+\))/m.exec(m.out)?.[1] ?? null;
		await clear(wt, branch, run, must);
		outcome = "pass";
	};
	try { await attempt(); } catch (e) { const msg = messageOf(e); outcome = "fail"; reason = msg; brief = (msg.split("\n")[0] ?? "").slice(0, 60); }
	const end = clock.now();
	let failing = prior?.failing ?? false; // owed a "passed again" comment: kept through a skip, and where the issue couldn't be reached
	// The failure issue (see the header), made inside the lock so a loop's run and a hand run never both file one.
	const open = async () => {
		const l = JSON.parse(await kata(["list", "--status", "open", "--meta", `task.failure=${name}`, "--limit", "0", "--json"]));
		return issuesOf(l)[0]?.short_id;
	};
	const fenced = (text: string) => { const f = "`".repeat(Math.max(3, ...(text.match(/`+/g) ?? []).map((s) => s.length + 1))); return `${f}\n${text}\n${f}`; };
	const reportFailure = async () => {
		const lines = output.join("\n").split("\n").slice(-100).join("\n").slice(-20_000);
		const took = `${Math.round((end - start) / 1000)} s`, when = new Date(start).toISOString();
		const held = await open();
		if (held) await kata(["comment", held, "-m", `Failed again: ${reason}\n\nStarted ${when}, took ${took}; exit ${code ?? "none"}.\n\nOutput, last 100 lines:\n\n${fenced(lines)}`]);
		else {
			const wt = join(wtDir, `.task-${name}`);
			const where = task.worktree ? `in a worktree on branch \`${taskBranch(name)}\`, kept at \`${wt}\` until the task's next run` : `headless, in \`${wt}\`, a checkout of main (nothing it changes is kept)`;
			await kata(["create", `--body=Task \`${name}\` failed: ${reason}\n\nFind the cause. When it is in the repo (a script that broke, a check the task's commit fails), fix it. When it isn't (a credential, a remote, the task's own \`command\`, which lives in the guarded \`.roundhouse/config.json\`), hand this issue to a person with what you found and the exact change or action you propose.\n\n## The run\n\n- Task config (\`.roundhouse/config.json\`, a missing timeout filled in with its default):\n\n${fenced(JSON.stringify({ [name]: task }, null, 2))}\n\n- Ran ${where}.\n- main: \`${mainSha ?? "unknown"}\`\n- Started: ${when}, took ${took}.\n- ${code == null ? "Exit: none (it never ran to an exit)" : `Exit code: ${code}`}\n- Reason: ${reason}\n\n## Output, last 100 lines\n\n${fenced(lines || "(none)")}`,
				"--label", "bug", "--priority", "none", "--meta", `task.failure=${name}`, "--force-new", "--json", "--", `Task ${name} failed: ${brief ?? (reason ?? "").split("\n")[0]?.slice(0, 60)}`]);
		}
		return true;
	};
	const reportPass = async () => {
		const held = await open();
		if (held) await kata(["comment", held, "-m", `Task ${name} passed again at ${new Date(end).toISOString()}.`]);
		return false;
	};
	try {
		if (!task.issue && outcome === "fail" && !signal?.aborted) failing = await reportFailure();
		else if (!task.issue && outcome === "pass" && failing) failing = await reportPass();
	} catch (e) { output.push(`couldn't file or update the task's failure issue: ${messageOf(e)}`); } finally { if ("release" in lock) lock.release(); }
	const tail = output.join("\n").split("\n").slice(-20).join("\n").slice(-2000);
	const rec: TaskRecord = { ...(seen != null ? { seen } : {}), started: start, ended: end, ok: outcome !== "fail", skipped: outcome === "skip", code, reason, tail, ...(issue ? { issue } : {}), ...(failing ? { failing: true } : {}) };
	try { save(statusDir, name, rec); } catch (e) { reason = `${reason ? `${reason}; ` : ""}its record couldn't be saved: ${messageOf(e)}`; }
	if (landed) try {
		const entry: LogRecord = { runId: `task-${name}-${start}`, start: new Date(start).toISOString(), end: new Date(end).toISOString(), role: "task", id: `task:${name}`,
			title: `Task ${name}`, exit: 0, status: "closed", work: null, landed: true, handoff: { commit: landed }, notes: [`${taskBranch(name)} is in main`] };
		appendOnce(join(statusDir, "log.jsonl"), entry);
	} catch (e) { output.push(`its landing couldn't be logged: ${messageOf(e)}`); }
	return { outcome, reason, output: output.join("\n"), rec, landed, submitted };
}

// The loop's part: called once with the tasks configured. pass() starts every task due now and sets a timer for the next
// due one; it starts none while draining (and sets no timer). running() says whether a run is in flight (a drain waits for
// it); stop() aborts them (a detach). A task whose lock a hand-run holds is asked again a minute later.
//   tasks: config.tasks; statusDir, wtDir, env, sh, run, must, kata, pristine, add, linkShared, tool, flock: as runTask's;
//   time: the loop's clock; cleanups: the loop's exit cleanups; say, alert, clock, dim, green: the feed; landed(): a task
//   put commits on main (the loop checks main); draining(), gone(); finishIfDone().
export interface TasksDeps extends Omit<RunTaskDeps, "force" | "clock" | "signal" | "started"> {
	tasks: Record<string, TaskConfig>; time: Timers; cleanups: (() => void)[];
	say: Say; alert: (text: string) => void; clock: () => string; dim: Paint; green: Paint;
	landed?: () => void; draining: () => boolean; gone: () => boolean; finishIfDone: () => void;
}
export interface Tasks { pass(): void; running(): boolean; stop(): void }
export function makeTasks({ tasks, statusDir, wtDir, env, sh, run, must, kata, pristine, add, linkShared, tool, flock, time, cleanups, say, alert, clock, dim, green, landed = () => {}, draining, gone, finishIfDone }: TasksDeps): Tasks {
	const names = Object.keys(tasks), busy = new Map<string, AbortController>(), retry = new Map<string, number>(); // name -> its AbortController; name -> when to ask again
	const last = new Map<string, TaskRecord>(); // name -> its last run's record in this loop: due from it when the saved one is older (a save that failed)
	for (const n of names) if (!taskRecord(statusDir, n)) save(statusDir, n, { seen: time.now() }); // first due one every (or at) from now
	let timer: Timer | null = null;
	cleanups.push(() => { if (timer) time.clearTimeout(timer); });
	const due = (n: string) => {
		const saved = taskRecord(statusDir, n), mine = last.get(n);
		return Math.max(nextDue(tasks[n] as TaskConfig, mine && !((saved?.started ?? NaN) >= (mine.started ?? NaN)) ? mine : saved, time.now()), retry.get(n) ?? 0);
	};
	function pass() {
		if (gone() || draining()) return;
		for (const n of names) if (!busy.has(n) && due(n) <= time.now()) void one(n);
		if (timer) time.clearTimeout(timer);
		const idle = names.filter((n) => !busy.has(n));
		if (!idle.length) return void (timer = null);
		timer = time.setTimeout(() => { timer = null; pass(); }, Math.min(Math.max(0, Math.min(...idle.map(due)) - time.now()), 2 ** 31 - 1));
	}
	async function one(name: string) {
		const stop = new AbortController();
		busy.set(name, stop);
		try {
			const r = await runTask(name, tasks[name] as TaskConfig, { statusDir, wtDir, env, sh, run, must, kata, pristine, add, linkShared, tool, flock, clock: time, signal: stop.signal, started: () => say(dim(`${clock()}  task ${name}: started`)) });
			if (r.outcome === "busy") { if (gone()) return; retry.set(name, time.now() + 60_000); return; }
			last.set(name, r.rec);
			if (gone()) return;
			retry.delete(name);
			if (r.outcome === "skip") say(`${clock()}  task ${name}: skipped (${r.reason})`);
			else if (r.outcome === "pass") say(`${clock()}  ${green("✓")} ${passed(name, r)}${r.rec.issue ? `: filed ${r.rec.issue}` : ""}`);
			else alert(`task ${name} failed: ${r.reason}`);
			if (r.landed) landed();
		} finally {
			busy.delete(name);
			if (!gone()) { pass(); finishIfDone(); }
		}
	}
	return { pass, running: () => busy.size > 0, stop: () => { for (const c of busy.values()) c.abort(); } };
}
// A pass as the feed and `roundhouse task run` say it: with what a worktree run published.
const passed = (name: string, r: TaskRun) => `task ${name} passed${r.landed ? `: landed ${r.landed.slice(0, 8)} on main` : r.submitted ? `: submitted ${r.submitted}` : ""}`;

// status's rows: each configured task with its trigger, last run (its record, null if it never ran) and when it is next due.
export function taskRows(tasks: Record<string, TaskConfig> | null | undefined, statusDir: string, now: number): TaskRow[] {
	return Object.entries(tasks ?? {}).map(([name, t]) => {
		const rec = taskRecord(statusDir, name);
		return { name, every: t.every ?? null, at: t.at ?? null, last: rec?.started == null ? null : rec, next: nextDue(t, rec, now) };
	});
}
// One row as status's Tasks line.
export function taskLine(row: TaskRow, now: number): string {
	return `Tasks: ${row.name} (${row.every ? `every ${row.every} s` : `at ${row.at}`})  ${taskWhen(row, now)}`;
}
// Its last run and when it is next due, as that line says them (the settings' task head too).
export function taskWhen(row: Pick<TaskRow, "last" | "next">, now: number): string {
	const when = (t: number) => { const d = new Date(t), hm = d.toTimeString().slice(0, 5); return new Date(now).toDateString() === d.toDateString() ? hm : `${d.toISOString().slice(0, 10)} ${hm}`; };
	const l = row.last, since = l && (ago(now, l.ended ?? NaN, { secs: true }) || "just now");
	const last = !l ? "never run" : l.skipped ? `skipped ${since} (${l.reason})` : l.ok ? `passed ${since}` : `failed ${since}: ${l.reason}`;
	return `${last}; next ${row.next <= now ? "now" : when(row.next)}`;
}

// roundhouse task run <name> [--force] [--checkout <uuid>]: argv as after `roundhouse`; flock and clock as runTask's.
// --checkout (the terminal Settings page's Run now): refused, nothing run, unless cwd's checkout holds that project now.
export interface TaskMainDeps { argv: string[]; cwd?: string; env?: NodeJS.ProcessEnv; run?: Run; stdout?: (text: string) => void; stderr?: (text: string) => void; flock?: RunTaskDeps["flock"]; clock?: Timers }
export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, stdout = console.log, stderr = console.error, flock = fileLock, clock = { now: Date.now, setTimeout, clearTimeout } }: TaskMainDeps): Promise<number> {
	const [, verb, name, ...rest] = argv;
	const ci = rest.indexOf("--checkout"), want = ci >= 0 ? rest[ci + 1] : null;
	if (verb !== "run" || !name || name.startsWith("-") || (ci >= 0 && !isUuid(want)) || rest.some((a, i) => a !== "--force" && !(ci >= 0 && (i === ci || i === ci + 1)))) { stderr(usage); return 2; }
	if (want) { const why = await notProject(run, cwd, env, want); if (why) { stderr(`roundhouse task: ${why} Nothing ran.`); return 1; } }
	let root: string, common: string, statusDir: string, config: Config;
	try {
		({ root, common, dir: statusDir } = await requireState(run, cwd, { env }));
		({ config } = readConfig(root, env));
	} catch (e) { stderr(`roundhouse task: ${messageOf(e)}`); return 1; }
	const task = config.tasks?.[name];
	if (!task) { stderr(`roundhouse task: no task ${JSON.stringify(name)} in ${join(root, ".roundhouse/config.json")}${config.tasks ? `: it has ${Object.keys(config.tasks).join(", ")}` : ""}.`); return 2; }
	const bound: Run = (cmd, opts = {}) => run(cmd, { cwd: root, env, ...opts });
	const { must } = commands(bound);
	const author: NodeJS.ProcessEnv = { ...env, KATA_AUTHOR: "roundhouse" };
	delete author.KATA_TEAMMATE;
	const kata = (a: string[]) => must(["kata", ...a], { env: author });
	const wtDir = resolve(root, config.worktrees);
	const tool = TOOL;
	const { pristine, add, linkShared } = makeWorktrees({ config, root, common, statusDir, wtDir, tool, run: bound, must, syncMain: async () => {}, warn: stderr, env });
	const r = await runTask(name, task, { force: argv.includes("--force"), statusDir, wtDir, env, run: bound, must, kata, pristine, add, linkShared, tool, flock, clock });
	if (r.outcome === "busy") { stderr(`roundhouse task: ${name} is running now (the loop's run, or another roundhouse task run); nothing ran.`); return 1; }
	if (r.output) stdout(r.output);
	if (r.outcome === "fail") { stderr(`task ${name} failed: ${r.reason}`); return 1; }
	stdout(r.outcome === "skip" ? `task ${name}: skipped (${r.reason})` : passed(name, r));
	return 0;
}
