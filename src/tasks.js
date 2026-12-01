// A project's tasks (docs/tasks.md): .roundhouse.json's tasks, each a command a running loop runs on a schedule (every N
// seconds, or at HH:MM local time once a day), beside admission and in no session slot, or an issue it files for an agent.
// set) and the command run with sh -c in the task's own pristine worktree detached at main's sha (<worktrees>/.task-<name>,
// made and reset as .main-check is: src/worktrees.js pristine), never the main checkout, with ROUNDHOUSE_TASK and
// ROUNDHOUSE_MAIN_SHA set. `if` exiting non-zero skips the run (not a failure). The command past its timeout is TERMed,
// then KILLed 10 s on, as its process group (runCommand's grace). A command that exits 0 but changed the worktree (files,
// or HEAD moved) fails, and the worktree is put back: only checked work reaches main. Refs it made are its own.
// One run at a time per task, loop or `roundhouse task run`: each takes tasks/<name>.lock (verify's fileLock) first.
// Each task's record is tasks/<name>.json in .git/roundhouse: { seen (when a loop first saw it), started, ended, ok,
// skipped, code, reason, tail }. A task is due at the first occurrence after its last run's start that isn't inside that
// run (an occurrence while it ran is skipped); never run, at the first after `seen`. So a loop started after missed
// occurrences runs it once, however many it missed. An issue task (action `issue`) files that issue as roundhouse with metadata task.name instead of running
// a command, after its `if` (when set) passes, and files no other while an open issue with that task.name exists (the
// occurrence is skipped, naming it): the loop's intake then admits it like any issue. Its record gets the issue's id.
// makeTasks is the loop's part (src/loop.js); main is `roundhouse task run <name> [--force]`; taskRows is status's.
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { runCommand } from "./command.js";
import { ago, atomicWrite, commands, readConfig, readJson } from "./core.js";
import { fileLock } from "./verify.js";
import { makeWorktrees } from "./worktrees.js";

export const usage = "usage: roundhouse task run <name> [--force]";
const GRACE = 10_000;
const dirOf = (statusDir) => join(statusDir, "tasks");
export const taskRecord = (statusDir, name) => { try { return readJson(join(dirOf(statusDir), `${name}.json`), null); } catch { return null; } };
function save(statusDir, name, rec) {
	mkdirSync(dirOf(statusDir), { recursive: true, mode: 0o700 });
	atomicWrite(join(dirOf(statusDir), `${name}.json`), JSON.stringify(rec));
}

// The occurrence after t: t + every, or the next HH:MM (local) after t.
function after(task, t) {
	if (task.every) return t + task.every * 1000;
	const [h, m] = task.at.split(":").map(Number), d = new Date(t);
	d.setHours(h, m, 0, 0);
	if (d.getTime() <= t) d.setDate(d.getDate() + 1);
	return d.getTime();
}
// When the task is next due (ms): see the header. rec null (never seen): from now.
export function nextDue(task, rec, now) {
	if (rec?.started == null) return after(task, rec?.seen ?? now);
	let due = after(task, rec.started);
	while (rec.ended != null && due <= rec.ended) due = after(task, due);
	return due;
}

// What changed in the worktree, as the failure says it: its files, then the commits HEAD moved by.
async function changes(wt, sha, run) {
	const git = (...a) => run(["git", ...a], { cwd: wt });
	const files = (await git("status", "--porcelain")).out.split("\n").filter(Boolean)
		.map((l) => `${l.slice(3)} (${l.startsWith("??") ? "new" : l.slice(0, 2).includes("D") ? "deleted" : "changed"})`);
	const head = (await git("rev-parse", "HEAD")).out;
	const commits = head === sha ? [] : (await git("log", "--format=%h %s", `${sha}..${head}`)).out.split("\n").filter(Boolean);
	if (head !== sha && !commits.length) commits.push(`HEAD moved to ${head.slice(0, 8) || "an unreadable commit"}`);
	return [...(files.length ? [`files ${files.join(", ")}`] : []), ...(commits.length ? [`commits ${commits.join("; ")}`] : [])].join("; ");
}

// One run of task name, by the rules above. Returns { outcome: "pass" | "skip" | "fail" | "busy", reason, output, rec }
// (busy: another run of it holds its lock; nothing ran or was recorded). started() is called once it holds the lock.
// deps: statusDir, wtDir, env, sh, run, must, kata(args) (one kata call as roundhouse, its stdout), pristine (src/worktrees.js),
// flock, clock { now, setTimeout, clearTimeout }, signal (aborts what runs: the loop's detach).
export async function runTask(name, task, { force = false, statusDir, wtDir, env, sh = "sh", run, must, kata, pristine, flock, clock, signal, started = () => {} }) {
	mkdirSync(dirOf(statusDir), { recursive: true, mode: 0o700 });
	const lock = await flock(join(dirOf(statusDir), `${name}.lock`));
	if (lock.code === 75) return { outcome: "busy" };
	const start = clock.now(), output = [], seen = taskRecord(statusDir, name)?.seen;
	let outcome = "fail", reason = null, code = null, issue = null;
	started();
	const attempt = async () => {
		if (lock.code !== 0) throw new Error(`couldn't take its lock: ${lock.error ?? `exit ${lock.code}`}`);
		const sha = await must(["git", "rev-parse", "main"]);
		const wt = join(wtDir, `.task-${name}`);
		await pristine(wt, sha);
		const tenv = { ...env, ROUNDHOUSE_TASK: name, ROUNDHOUSE_MAIN_SHA: sha };
		const exec = async (cmd) => {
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
			const open = JSON.parse(await kata(["list", "--status", "open", "--meta", `task.name=${name}`, "--limit", "0", "--json"]));
			const held = (open.issues ?? open)[0];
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
			const made = JSON.parse(await kata(["create", ...(i.body ? [`--body=${i.body}`] : []), ...(i.labels ?? []).flatMap((l) => ["--label", l]),
				"--priority", String(i.priority ?? "none"), "--meta", `task.name=${name}`, "--force-new", "--json", "--", i.title]));
			issue = made.issue.short_id;
			output.push(`filed ${issue}`);
			code = 0;
			outcome = "pass";
			return;
		}
		const r = await exec(task.command);
		code = r.code;
		if (r.timedOut) reason = `it outlived its timeout (${task.timeout} s) and was terminated`;
		else if (signal?.aborted) reason = "the loop stopped it";
		else if (r.code) reason = `it exited ${r.code}`;
		else {
			const what = await changes(wt, sha, run);
			if (!what) outcome = "pass";
			else {
				reason = `a headless task may not change its worktree, but it changed ${what}; it was put back and nothing reached main. A task that commits needs "worktree": true`;
				await pristine(wt, sha);
			}
		}
	};
	try { await attempt(); } catch (e) { reason = e.message; } finally { lock.release?.(); }
	const tail = output.join("\n").split("\n").slice(-20).join("\n").slice(-2000);
	const rec = { ...(seen != null && { seen }), started: start, ended: clock.now(), ok: outcome !== "fail", skipped: outcome === "skip", code, reason, tail, ...(issue && { issue }) };
	try { save(statusDir, name, rec); } catch (e) { reason = `${reason ? `${reason}; ` : ""}its record couldn't be saved: ${e.message}`; }
	return { outcome, reason, output: output.join("\n"), rec };
}

// The loop's part: called once with the tasks configured. pass() starts every task due now and sets a timer for the next
// due one; it starts none while draining (and sets no timer). running() says whether a run is in flight (a drain waits for
// it); stop() aborts them (a detach). A task whose lock a hand-run holds is asked again a minute later.
//   tasks: config.tasks; statusDir, wtDir, env, sh, run, must, kata, pristine, flock: as runTask's; time: the loop's clock;
//   cleanups: the loop's exit cleanups; say, alert, clock, dim, green: the feed; draining(), gone(); finishIfDone().
export function makeTasks({ tasks, statusDir, wtDir, env, sh, run, must, kata, pristine, flock, time, cleanups, say, alert, clock, dim, green, draining, gone, finishIfDone }) {
	const names = Object.keys(tasks), busy = new Map(), retry = new Map(); // name -> its AbortController; name -> when to ask again
	for (const n of names) if (!taskRecord(statusDir, n)) save(statusDir, n, { seen: time.now() }); // first due one every (or at) from now
	let timer = null;
	cleanups.push(() => { if (timer) time.clearTimeout(timer); });
	const due = (n) => Math.max(nextDue(tasks[n], taskRecord(statusDir, n), time.now()), retry.get(n) ?? 0);
	function pass() {
		if (gone() || draining()) return;
		for (const n of names) if (!busy.has(n) && due(n) <= time.now()) void one(n);
		if (timer) time.clearTimeout(timer);
		const idle = names.filter((n) => !busy.has(n));
		if (!idle.length) return void (timer = null);
		timer = time.setTimeout(() => { timer = null; pass(); }, Math.min(Math.max(0, Math.min(...idle.map(due)) - time.now()), 2 ** 31 - 1));
	}
	async function one(name) {
		const stop = new AbortController();
		busy.set(name, stop);
		try {
			const r = await runTask(name, tasks[name], { statusDir, wtDir, env, sh, run, must, kata, pristine, flock, clock: time, signal: stop.signal, started: () => say(dim(`${clock()}  task ${name}: started`)) });
			if (gone()) return;
			if (r.outcome === "busy") retry.set(name, time.now() + 60_000);
			else retry.delete(name);
			if (r.outcome === "skip") say(`${clock()}  task ${name}: skipped (${r.reason})`);
			else if (r.outcome === "pass") say(`${clock()}  ${green("✓")} task ${name} passed${r.rec.issue ? `: filed ${r.rec.issue}` : ""}`);
			else if (r.outcome === "fail") alert(`task ${name} failed: ${r.reason}`);
		} finally {
			busy.delete(name);
			if (!gone()) { pass(); finishIfDone(); }
		}
	}
	return { pass, running: () => busy.size > 0, stop: () => { for (const c of busy.values()) c.abort(); } };
}

// status's rows: each configured task with its trigger, last run (its record, null if it never ran) and when it is next due.
export function taskRows(tasks, statusDir, now) {
	return Object.entries(tasks ?? {}).map(([name, t]) => {
		const rec = taskRecord(statusDir, name);
		return { name, every: t.every ?? null, at: t.at ?? null, last: rec?.started == null ? null : rec, next: nextDue(t, rec, now) };
	});
}
// One row as status's Tasks line.
export function taskLine(row, now) {
	const when = (t) => { const d = new Date(t), hm = d.toTimeString().slice(0, 5); return new Date(now).toDateString() === d.toDateString() ? hm : `${d.toISOString().slice(0, 10)} ${hm}`; };
	const l = row.last, since = l && (ago(now, l.ended, { secs: true }) || "just now");
	const last = !l ? "never run" : l.skipped ? `skipped ${since} (${l.reason})` : l.ok ? `passed ${since}` : `failed ${since}: ${l.reason}`;
	return `Tasks: ${row.name} (${row.every ? `every ${row.every} s` : `at ${row.at}`})  ${last}; next ${row.next <= now ? "now" : when(row.next)}`;
}

// roundhouse task run <name> [--force]: argv as after `roundhouse`; flock and clock as runTask's.
export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, stdout = console.log, stderr = console.error, flock = fileLock, clock = { now: Date.now, setTimeout, clearTimeout } }) {
	const [, verb, name, ...rest] = argv;
	if (verb !== "run" || !name || name.startsWith("-") || rest.some((a) => a !== "--force")) { stderr(usage); return 2; }
	let root, common, config;
	try {
		const r = await run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, env });
		if (r.code) throw new Error("not in a git repository: run it inside the project's repository");
		common = r.out.trim();
		root = dirname(common);
		({ config } = readConfig(root, env));
	} catch (e) { stderr(`roundhouse task: ${e.message}`); return 1; }
	const task = config.tasks?.[name];
	if (!task) { stderr(`roundhouse task: no task ${JSON.stringify(name)} in ${join(root, ".roundhouse.json")}${config.tasks ? `: it has ${Object.keys(config.tasks).join(", ")}` : ""}.`); return 2; }
	const bound = (cmd, opts = {}) => run(cmd, { cwd: root, env, ...opts });
	const { must } = commands(bound);
	const author = { ...env, KATA_AUTHOR: "roundhouse" };
	delete author.KATA_TEAMMATE;
	const kata = (a) => must(["kata", ...a], { env: author });
	const wtDir = resolve(root, config.worktrees);
	const { pristine } = makeWorktrees({ config, root, common, wtDir, tool: resolve(import.meta.dir, ".."), run: bound, must, syncMain: async () => {}, warn: stderr, env });
	const r = await runTask(name, task, { force: argv.includes("--force"), statusDir: join(common, "roundhouse"), wtDir, env, run: bound, must, kata, pristine, flock, clock });
	if (r.outcome === "busy") { stderr(`roundhouse task: ${name} is running now (the loop's run, or another roundhouse task run); nothing ran.`); return 1; }
	if (r.output) stdout(r.output);
	if (r.outcome === "fail") { stderr(`task ${name} failed: ${r.reason}`); return 1; }
	stdout(r.outcome === "skip" ? `task ${name}: skipped (${r.reason})` : `task ${name} passed`);
	return 0;
}
