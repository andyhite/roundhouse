// What the loop decides about a project's tasks (src/loop/tasks.ts), run in-process: when each runs (every, at, a missed
// occurrence once at startup), its if, its headless rules (a changed worktree fails and is put back), its failures and
// timeout in the feed and to notify, config refusals, `roundhouse task run` with no loop, and worktree tasks (what a
// committing command's run publishes, refuses or keeps). Run on test/support/loop-harness.js (startLoop with the fixture's fake
// commands and a fake clock; no process starts): a task's commands (`sh -c <command>`) are answered here through
// fx.programs. A worktree task's publish is the real roundhouse merge on a realGit fixture (real git, a real check).
import { afterAll, describe, expect } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCommand } from "../../../src/runtime/command.ts";
import { userConfigFile } from "../../../src/config/load.ts";
import { cli, fixture, NOTIFY_LOG, startLoop, status } from "../../support/loop-harness.js";
import { cleanup, exited, concurrent as test, setKata, waitFor } from "../../support/loop-fixture.js";

afterAll(() => cleanup());

const ok = (out = "") => ({ code: 0, out, err: "", signal: null, timedOut: false });
const HOUR = 3_600_000, DAY = 24 * HOUR;
// A fixture with these tasks and no issue: each sh -c <command> goes to fx.calls ({ cmd, at, cwd, task, sha }) and is
// answered by fx.answers[cmd](opts), else ok("ran <cmd>"). realGit: real git (fixture's realGit), the rest is config.
async function world(tasks, { realGit = false, ...config } = {}) {
	const fx = await fixture({ tasks, notify: NOTIFY_LOG, ...config }, { realGit });
	setKata(fx, (s) => { delete s.issues.g1; });
	fx.calls = [];
	fx.answers = {};
	fx.programs.set("sh", (args, opts) => {
		if (args[0] !== "-c") return { code: 2, out: "", err: "", signal: null, timedOut: false };
		fx.calls.push({ cmd: args[1], at: fx.clock.now(), cwd: opts.cwd, task: opts.env.ROUNDHOUSE_TASK, sha: opts.env.ROUNDHOUSE_MAIN_SHA, opts });
		return fx.answers[args[1]]?.(opts) ?? ok(`ran ${args[1]}`);
	});
	fx.git = async (cwd, ...a) => (realGit ? (await runCommand(["git", ...a], { cwd, env: fx.env })).out : fx.model.git(a, cwd).out.trim());
	fx.main = () => fx.git(fx.repo, "rev-parse", "main");
	fx.wt = (name) => join(fx.repo, ".worktrees", `.task-${name}`);
	// a record as a loop leaves it: the last run started and ended at `at`
	fx.ran = (name, at) => {
		mkdirSync(join(fx.repo, ".git/roundhouse/tasks"), { recursive: true });
		writeFileSync(join(fx.repo, ".git/roundhouse/tasks", `${name}.json`), JSON.stringify({ seen: at - DAY, started: at, ended: at, ok: true, skipped: false, code: 0, reason: null, tail: "" }));
	};
	return fx;
}
const stopped = async (fx, loop) => { loop.stop(); expect(await exited(fx, loop, "the loop to exit")).toBe(0); };
const ran = (fx, cmd) => fx.calls.filter((c) => c.cmd === cmd);
const hook = (fx) => fx.lines("hook.log").filter((l) => l.includes("task "));

describe("tasks", () => {
	test("a task with every 3600 first runs an hour after the loop first sees it, then once an hour, headless at main", async () => {
		const fx = await world({ hourly: { every: 3600, command: "report" } });
		const start = fx.clock.now();
		const loop = startLoop(fx);
		await waitFor(fx, "two runs", () => ran(fx, "report").length === 2, 120_000);
		const [a, b] = ran(fx, "report");
		expect(a.at - start).toBe(HOUR);
		expect(b.at - a.at).toBe(HOUR);
		expect(a).toMatchObject({ cwd: fx.wt("hourly"), task: "hourly", sha: await fx.main() });
		expect(fx.model.git(["rev-parse", "HEAD"], fx.wt("hourly")).out.trim()).toBe(await fx.main());
		expect(loop.out).toContain("task hourly: started");
		expect(loop.out).toContain("✓ task hourly passed");
		expect(hook(fx)).toEqual([]);
		await stopped(fx, loop);
	}, 180_000);

	test("a task with at runs once when the clock passes that time, and next at that time the day after", async () => {
		const t = new Date(Math.ceil((Date.now() + 10 * 60_000) / 60_000) * 60_000), at = t.toTimeString().slice(0, 5);
		const fx = await world({ daily: { at, command: "nightly" } });
		const loop = startLoop(fx);
		await waitFor(fx, "the run", () => ran(fx, "nightly").length === 1, 60_000);
		expect(ran(fx, "nightly")[0].at).toBe(t.getTime());
		await fx.assertQuiet(30, "a second run that day", () => ran(fx, "nightly").length === 1);
		const tomorrow = new Date(t);
		tomorrow.setDate(tomorrow.getDate() + 1);
		expect((await status(fx)).tasks).toMatchObject([{ name: "daily", at, every: null, next: tomorrow.getTime(), last: { ok: true, started: t.getTime() } }]);
		await stopped(fx, loop);
	}, 120_000);

	test("a loop started with a last run two days old runs the task once at startup, not once per missed hour", async () => {
		const fx = await world({ hourly: { every: 3600, command: "report" } });
		fx.ran("hourly", fx.clock.now() - 2 * DAY);
		const start = fx.clock.now();
		const loop = startLoop(fx);
		await waitFor(fx, "the catch-up run", () => ran(fx, "report").length === 1);
		expect(ran(fx, "report")[0].at - start).toBeLessThan(60_000);
		await fx.assertQuiet(20, "a second catch-up run", () => ran(fx, "report").length === 1);
		await stopped(fx, loop);
	}, 60_000);

	test("a daily task whose record can't be saved runs once, not again until its next time", async () => {
		const fx = await world({ daily: { at: new Date(Date.now() + 12 * HOUR).toTimeString().slice(0, 5), command: "nightly" } }); // its next time half a day off
		fx.ran("daily", fx.clock.now() - 2 * DAY);
		const dir = join(fx.repo, ".git/roundhouse/tasks");
		fx.answers.nightly = () => { chmodSync(dir, 0o555); return ok("ran nightly"); }; // a full disk from here on: the run's record isn't saved
		const loop = startLoop(fx);
		try {
			await waitFor(fx, "the catch-up run", () => ran(fx, "nightly").length === 1);
			await fx.assertQuiet(30, "a second run", () => ran(fx, "nightly").length === 1);
		} finally { chmodSync(dir, 0o755); }
		await stopped(fx, loop);
	}, 60_000);

	test("an if exiting 1 skips the run: the feed says so, no notify, recorded as skipped", async () => {
		const fx = await world({ guarded: { every: 3600, if: "worth-it", command: "report" } });
		fx.answers["worth-it"] = () => ({ code: 1, out: "", err: "", signal: null, timedOut: false });
		fx.ran("guarded", fx.clock.now() - 2 * DAY);
		const loop = startLoop(fx);
		await waitFor(fx, "the skip", () => loop.out.includes("task guarded: skipped (its if exited 1)"));
		expect(ran(fx, "report")).toEqual([]);
		expect(ran(fx, "worth-it")[0]).toMatchObject({ cwd: fx.wt("guarded"), task: "guarded" });
		expect(hook(fx)).toEqual([]);
		expect((await status(fx)).tasks[0].last).toMatchObject({ ok: true, skipped: true, code: 1, reason: "its if exited 1" });
		await stopped(fx, loop);
	}, 60_000);

	for (const [what, change, said] of [
		["writes a file", (cwd) => writeFileSync(join(cwd, "made.txt"), "x"), /changed files made\.txt \(new\)/],
		["commits", (cwd, fx) => { writeFileSync(join(cwd, "made.txt"), "x"); fx.model.git(["commit", "-q", "-a", "-m", "a task's commit"], cwd); }, /changed commits [0-9a-f]{7} a task's commit/],
	]) test(`a headless command that ${what} fails naming the task and the change, to notify too; its worktree is put back at main`, async () => {
		const fx = await world({ tidy: { every: 3600, command: "tidy-up" } });
		fx.ran("tidy", fx.clock.now() - 2 * DAY);
		const sha = await fx.main();
		fx.answers["tidy-up"] = (opts) => { change(opts.cwd, fx); return ok(); };
		const loop = startLoop(fx);
		await waitFor(fx, "the failure", () => loop.out.includes("task tidy failed:"));
		const line = loop.out.split("\n").find((l) => l.includes("task tidy failed:"));
		expect(line).toMatch(said);
		expect(line).toContain('A task that commits needs "worktree": true');
		expect(hook(fx)).toEqual([line]);
		expect(await fx.main()).toBe(sha);
		expect(fx.model.git(["rev-parse", "HEAD"], fx.wt("tidy")).out.trim()).toBe(sha);
		expect(fx.model.git(["status", "--porcelain"], fx.wt("tidy")).out).toBe("");
		expect((await status(fx)).tasks[0].last).toMatchObject({ ok: false, code: 0 });
		await stopped(fx, loop);
	}, 60_000);

	test("a command that exits 3, and one that outlives its timeout, are recorded as failed, in the feed and to notify", async () => {
		const fx = await world({ broken: { every: 3600, command: "exit-three" }, slow: { every: 3600, command: "forever", timeout: 60 } });
		fx.ran("broken", fx.clock.now() - 2 * DAY);
		fx.ran("slow", fx.clock.now() - 2 * DAY);
		fx.answers["exit-three"] = () => ({ code: 3, out: "", err: "it broke", signal: null, timedOut: false });
		// runs until its abort, the clock moving meanwhile: the TERM, then KILL grace is runCommand's (test/src/runtime/command.test.js)
		fx.answers.forever = (opts) => new Promise((resolve) => {
			const spin = () => { if (opts.signal.aborted) resolve({ code: 143, out: "", err: "", signal: "SIGTERM", timedOut: false }); else { fx.clock.next(); setImmediate(spin); } };
			spin();
		});
		const loop = startLoop(fx);
		await waitFor(fx, "both failures", () => loop.out.includes("task broken failed:") && loop.out.includes("task slow failed:"));
		expect(loop.out).toContain("task broken failed: it exited 3");
		expect(loop.out).toContain("task slow failed: it outlived its timeout (60 s) and was terminated");
		expect(hook(fx).sort()).toEqual(["task broken failed: it exited 3", "task slow failed: it outlived its timeout (60 s) and was terminated"]);
		expect(ran(fx, "forever")[0].opts).toMatchObject({ timeout: 0, grace: 10_000 });
		const rows = Object.fromEntries((await status(fx)).tasks.map((t) => [t.name, t.last]));
		expect(rows.broken).toMatchObject({ ok: false, code: 3, reason: "it exited 3", tail: "it broke" });
		expect(rows.slow).toMatchObject({ ok: false, code: 143 });
		expect(rows.slow.ended - rows.slow.started).toBe(60_000);
		await stopped(fx, loop);
	}, 60_000);

	const BAD = [
		["an unknown key", { t: { every: 3600, command: "x", retries: "y" } }, "tasks.t has unknown key retries"],
		["both triggers", { t: { every: 3600, at: "03:00", command: "x" } }, "tasks.t needs exactly one trigger, every or at"],
		["neither trigger", { t: { command: "x" } }, "tasks.t needs exactly one trigger, every or at"],
		["no action", { t: { every: 3600 } }, "tasks.t needs exactly one action: command"],
		["a blank command", { t: { every: 3600, command: " " } }, "tasks.t.command must be a command"],
		["a bad name", { Tag_Release: { every: 3600, command: "x" } }, "tasks.Tag_Release: a task's name must be lowercase letters, digits and -"],
		["a bad at", { t: { at: "25:00", command: "x" } }, 'tasks.t.at "25:00" must be "HH:MM"'],
		["a short every", { t: { every: 59, command: "x" } }, "tasks.t.every 59 must be a whole number of seconds, 60 or more"],
		["an issue without a title", { t: { every: 3600, issue: { body: "b" } } }, "tasks.t.issue.title must be the issue's title"],
		["an issue with an unknown key", { t: { every: 3600, issue: { title: "x", assignee: "me" } } }, "tasks.t.issue has unknown key assignee"],
		["an issue beside a command", { t: { every: 3600, command: "x", issue: { title: "x" } } }, "tasks.t has both command and issue"],
		["an issue beside a timeout", { t: { every: 3600, timeout: 60, issue: { title: "x" } } }, "tasks.t.timeout can't be set beside issue"],
		["an issue beside a worktree", { t: { every: 3600, worktree: true, issue: { title: "x" } } }, "tasks.t.worktree can't be set beside issue"],
		["an issue with a bad priority", { t: { every: 3600, issue: { title: "x", priority: 5 } } }, "tasks.t.issue.priority 5 must be a whole number from 0 to 4"],
		["an issue with bad labels", { t: { every: 3600, issue: { title: "x", labels: ["ok", " "] } } }, "tasks.t.issue.labels must be a list of labels"],
	];
	test("each invalid shape stops the loop at startup and is refused by roundhouse config set, naming the key and the file", async () => {
		for (const [what, tasks, said] of BAD) {
			const fx = await world(tasks);
			const loop = startLoop(fx);
			expect(await exited(fx, loop, `the loop to refuse ${what}`)).toBe(1);
			expect(loop.err).toContain(said);
			expect(loop.err).toContain(join(fx.repo, ".roundhouse.json"));
			writeFileSync(join(fx.repo, ".roundhouse.json"), JSON.stringify({ check: "exit 0" }));
			fx.model.git(["commit", "-q", "-a", "-m", "no tasks"], fx.repo);
			const r = await cli(fx, ["config", "set", "--project", "tasks", JSON.stringify(tasks)]);
			expect(r.code, what).toBe(1);
			expect(r.err).toContain(said);
			expect(r.err).toContain(".roundhouse.json");
			expect(fx.model.git(["show", "main:.roundhouse.json"], fx.repo).out).not.toContain("tasks");
		}
	}, 120_000);

	test("tasks in the user config stop the loop and are refused by config set --user", async () => {
		const fx = await world(undefined);
		const r = await cli(fx, ["config", "set", "--user", "tasks", JSON.stringify({ t: { every: 3600, command: "x" } })]);
		expect(r.code).toBe(1);
		expect(r.err).toContain("tasks is project-only");
		mkdirSync(join(userConfigFile(fx.env), ".."), { recursive: true });
		writeFileSync(userConfigFile(fx.env), JSON.stringify({ tasks: { t: { every: 3600, command: "x" } } }));
		const loop = startLoop(fx);
		expect(await exited(fx, loop, "the loop to refuse")).toBe(1);
		expect(loop.err).toContain(`${userConfigFile(fx.env)}: tasks is project-only`);
	}, 60_000);

	test("roundhouse task run with no loop runs the command headless, prints it, records it, and status shows it", async () => {
		const fx = await world({ "tag-release": { every: 86400, if: "worth-it", command: "tag" } });
		fx.answers["worth-it"] = () => ({ code: 1, out: "", err: "", signal: null, timedOut: false });
		expect(await cli(fx, ["task", "run", "nope"])).toMatchObject({ code: 2 });
		const skipped = await cli(fx, ["task", "run", "tag-release"]);
		expect(skipped).toMatchObject({ code: 0, out: "task tag-release: skipped (its if exited 1)\n" });
		const r = await cli(fx, ["task", "run", "tag-release", "--force"]);
		expect(r).toMatchObject({ code: 0, out: "ran tag\ntask tag-release passed\n" });
		expect(ran(fx, "tag")[0]).toMatchObject({ cwd: fx.wt("tag-release"), task: "tag-release", sha: await fx.main() });
		const row = (await status(fx)).tasks[0];
		expect(row).toMatchObject({ name: "tag-release", every: 86400, last: { ok: true, skipped: false, code: 0, tail: "ran tag" } });
		expect(row.next).toBe(row.last.started + DAY);
		expect((await cli(fx, ["status"])).out).toMatch(/^Tasks: tag-release \(every 86400 s\)  passed (\d+s ago|just now); next /m);
		// while it runs its record names the run (the settings' Run now is disabled meanwhile); its end drops that
		let during = null;
		fx.answers.tag = () => { during = JSON.parse(readFileSync(join(fx.repo, ".git/roundhouse/tasks/tag-release.json"), "utf8")); return { code: 3, out: "", err: "", signal: null, timedOut: false }; };
		expect(await cli(fx, ["task", "run", "tag-release", "--force"])).toMatchObject({ code: 1, err: "task tag-release failed: it exited 3\n" });
		expect(during).toMatchObject({ running: { pid: process.pid }, ok: true });
		expect(JSON.parse(readFileSync(join(fx.repo, ".git/roundhouse/tasks/tag-release.json"), "utf8"))).toMatchObject({ ok: false, code: 3 });
		expect(JSON.parse(readFileSync(join(fx.repo, ".git/roundhouse/tasks/tag-release.json"), "utf8")).running).toBeUndefined();
	}, 60_000);

	// A task that files an issue: its issues (task.name meta) and the generator the loop launches on them.
	const issues = (fx) => JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues;
	const RELEASE = { every: 3600, issue: { title: "Cut a release", body: "Tag main and write the notes.", priority: 1, labels: ["release", "docs"] } };
	const filed = (fx) => Object.values(issues(fx)).filter((i) => i.metadata?.["task.name"] === "cut-release");

	test("a due issue task files one issue as roundhouse with its title, body, priority and labels, and the loop launches a generator on it", async () => {
		const fx = await world({ "cut-release": RELEASE });
		writeFileSync(fx.f("judge.answer"), JSON.stringify({ overlap: 0 }));
		fx.ran("cut-release", fx.clock.now() - 2 * DAY);
		const loop = startLoop(fx);
		await waitFor(fx, "its generator", () => existsSync(fx.f("omp-s1.argv")));
		expect(filed(fx)).toMatchObject([{ short_id: "s1", title: "Cut a release", body: "Tag main and write the notes.", priority: 1, labels: ["release", "docs"], author: "roundhouse", metadata: { "task.name": "cut-release" } }]);
		expect(loop.out).toContain("✓ task cut-release passed: filed s1");
		expect((await status(fx)).tasks[0].last).toMatchObject({ ok: true, skipped: false, issue: "s1" });
		fx.release("s1");
		await stopped(fx, loop);
	}, 60_000);

	test("while its issue is open the next occurrence files nothing and the feed names it; once it is closed the next occurrence files a new one", async () => {
		const fx = await world({ "cut-release": RELEASE });
		writeFileSync(fx.f("judge.answer"), JSON.stringify({ overlap: 0 }));
		// an earlier occurrence's issue, held so no generator takes it
		setKata(fx, (s) => { s.issues.t1 = { short_id: "t1", title: "Cut a release", status: "open", labels: [], owner: null, priority: 1, created_at: "2026-01-02T00:00:00Z", metadata: { "task.name": "cut-release", "intake.done": "done", "work.status": "blocked", "work.attention": "needs-human" } }; });
		fx.ran("cut-release", fx.clock.now() - 2 * DAY);
		const loop = startLoop(fx);
		await waitFor(fx, "the skip", () => loop.out.includes("task cut-release: skipped (t1 is still open)"));
		await waitFor(fx, "the next occurrence, skipped too", () => loop.out.split("is still open").length > 2, 180_000);
		expect(filed(fx).map((i) => i.short_id)).toEqual(["t1"]);
		expect(hook(fx)).toEqual([]);
		expect((await status(fx)).tasks[0].last).toMatchObject({ ok: true, skipped: true, reason: "t1 is still open" });
		setKata(fx, (s) => { s.issues.t1.status = "closed"; });
		await waitFor(fx, "a new issue and its generator", () => existsSync(fx.f("omp-s2.argv")), 180_000);
		expect(filed(fx).map((i) => i.short_id)).toEqual(["t1", "s2"]);
		fx.release("s2");
		await stopped(fx, loop);
	}, 300_000);

	test("an if exiting 1 files nothing; once it passes, one issue is filed", async () => {
		const fx = await world({ "cut-release": { ...RELEASE, if: "commits-since-tag" } });
		writeFileSync(fx.f("judge.answer"), JSON.stringify({ overlap: 0 }));
		fx.answers["commits-since-tag"] = () => ({ code: 1, out: "", err: "", signal: null, timedOut: false });
		fx.ran("cut-release", fx.clock.now() - 2 * DAY);
		const loop = startLoop(fx);
		await waitFor(fx, "the skip", () => loop.out.includes("task cut-release: skipped (its if exited 1)"));
		expect(filed(fx)).toEqual([]);
		expect(fx.count("kata.log", /^create\b/)).toBe(0);
		expect(ran(fx, "commits-since-tag")[0]).toMatchObject({ cwd: fx.wt("cut-release"), task: "cut-release" });
		fx.answers["commits-since-tag"] = () => ok();
		await waitFor(fx, "the issue, once the if passes", () => filed(fx).length === 1, 180_000);
		fx.release("s1");
		await stopped(fx, loop);
	}, 300_000);

	test("roundhouse task run files the issue and prints its id; a second run skips naming it; a failed kata create is a failed run", async () => {
		const fx = await world({ "cut-release": RELEASE });
		expect(await cli(fx, ["task", "run", "cut-release"])).toMatchObject({ code: 0, out: "filed s1\ntask cut-release passed\n" });
		expect(filed(fx)).toMatchObject([{ short_id: "s1", author: "roundhouse" }]);
		expect(await cli(fx, ["task", "run", "cut-release"])).toMatchObject({ code: 0, out: "task cut-release: skipped (s1 is still open)\n" });
		expect(filed(fx).length).toBe(1);
		setKata(fx, (s) => { s.issues.s1.status = "closed"; });
		const real = fx.loopRun;
		fx.loopRun = (cmd, opts) => (cmd[0].endsWith("kata") && cmd.includes("create") ? Promise.resolve({ code: 1, out: "", err: "kata is down", signal: null, timedOut: false }) : real(cmd, opts));
		const failed = await cli(fx, ["task", "run", "cut-release"]);
		expect(failed).toMatchObject({ code: 1 });
		expect(failed.err).toContain("task cut-release failed:");
		expect(failed.err).toContain("kata is down");
		expect((await status(fx)).tasks[0].last).toMatchObject({ ok: false });
	}, 60_000);

	// A failed command run's issue (task.failure meta): filed once, commented on while open, a new one once it is closed.
	const failures = (fx) => Object.values(issues(fx)).filter((i) => i.metadata?.["task.failure"] === "broken");
	const comments = (fx, id) => (issues(fx)[id].comments ?? []).map((c) => c.body);
	const exitThree = (fx, err = "it broke") => { fx.answers["exit-three"] = () => ({ code: 3, out: "", err, signal: null, timedOut: false }); };
	const FAILING = { broken: { every: 3600, command: "exit-three" } };

	test("a command exiting 3 files one issue for an agent to find the cause, and the loop launches a generator on it", async () => {
		const fx = await world(FAILING);
		writeFileSync(fx.f("judge.answer"), JSON.stringify({ overlap: 0 }));
		exitThree(fx, Array.from({ length: 150 }, (_, n) => `line ${n + 1}`).join("\n"));
		fx.ran("broken", fx.clock.now() - 2 * DAY);
		const sha = await fx.main();
		const loop = startLoop(fx);
		await waitFor(fx, "its generator", () => existsSync(fx.f("omp-s1.argv")));
		expect(failures(fx)).toMatchObject([{ short_id: "s1", title: "Task broken failed: it exited 3", labels: ["bug"], author: "roundhouse", metadata: { "task.failure": "broken" } }]);
		const body = failures(fx)[0].body;
		expect(body).toContain("Find the cause");
		expect(body).toContain("hand this issue to a person");
		expect(body).toContain('"command": "exit-three"'); // the task's config
		expect(body).toContain('"every": 3600');
		expect(body).toMatch(/Ran headless, in `[^`]*\.task-broken`/);
		expect(body).toContain(`main: \`${sha}\``);
		expect(body).toMatch(/Started: \d{4}-\d\d-\d\dT[\d:.]+Z, took \d+ s/);
		expect(body).toContain("Exit code: 3");
		expect(body).toContain("Reason: it exited 3");
		expect(body).toContain("line 150");
		expect(body).toContain("line 51");
		expect(body).not.toContain("line 50\n");
		expect((await status(fx)).tasks[0].last).toMatchObject({ ok: false, failing: true });
		fx.release("s1");
		await stopped(fx, loop);
	}, 60_000);

	test("a further failure while it is open comments with that run's exit and output and files nothing; a pass after that comments once that it passed again", async () => {
		const fx = await world(FAILING);
		exitThree(fx, "first");
		expect(await cli(fx, ["task", "run", "broken"])).toMatchObject({ code: 1 });
		expect(failures(fx).map((i) => i.short_id)).toEqual(["s1"]);
		expect(comments(fx, "s1")).toEqual([]);
		exitThree(fx, "second");
		expect(await cli(fx, ["task", "run", "broken"])).toMatchObject({ code: 1 });
		expect(failures(fx).map((i) => i.short_id)).toEqual(["s1"]);
		expect(comments(fx, "s1")).toHaveLength(1);
		expect(comments(fx, "s1")[0]).toMatch(/exit 3/);
		expect(comments(fx, "s1")[0]).toContain("second");
		fx.answers["exit-three"] = () => ok("fine");
		expect(await cli(fx, ["task", "run", "broken"])).toMatchObject({ code: 0 });
		expect(comments(fx, "s1")).toHaveLength(2);
		expect(comments(fx, "s1")[1]).toMatch(/^Task broken passed again at \d{4}-\d\d-\d\dT/);
		expect(await cli(fx, ["task", "run", "broken"])).toMatchObject({ code: 0 });
		expect(comments(fx, "s1")).toHaveLength(2); // once
		expect(issues(fx).s1.status).toBe("open"); // the loop never closes it
	}, 60_000);

	test("after its issue is closed, the next failure files a new one and a pass comments on no closed one", async () => {
		const fx = await world(FAILING);
		exitThree(fx);
		await cli(fx, ["task", "run", "broken"]);
		setKata(fx, (s) => { s.issues.s1.status = "closed"; });
		await cli(fx, ["task", "run", "broken"]);
		expect(failures(fx).map((i) => [i.short_id, i.status])).toEqual([["s1", "closed"], ["s2", "open"]]);
		expect(comments(fx, "s1")).toEqual([]);
		setKata(fx, (s) => { s.issues.s2.status = "closed"; });
		fx.answers["exit-three"] = () => ok();
		await cli(fx, ["task", "run", "broken"]);
		expect(comments(fx, "s2")).toEqual([]);
	}, 60_000);

	test("a skipped run and a failed issue task file no failure issue", async () => {
		const fx = await world({ broken: { every: 3600, if: "gate", command: "exit-three" }, "cut-release": RELEASE });
		fx.answers.gate = () => ({ code: 1, out: "", err: "", signal: null, timedOut: false });
		expect(await cli(fx, ["task", "run", "broken"])).toMatchObject({ code: 0 });
		const real = fx.loopRun;
		fx.loopRun = (cmd, opts) => (cmd[0].endsWith("kata") && cmd.includes("create") ? Promise.resolve({ code: 1, out: "", err: "kata is down", signal: null, timedOut: false }) : real(cmd, opts));
		expect(await cli(fx, ["task", "run", "cut-release"])).toMatchObject({ code: 1 });
		fx.loopRun = real;
		expect(Object.keys(issues(fx))).toEqual([]);
		expect(fx.count("kata.log", /^create\b/)).toBe(0); // the failed issue task's own create never got through, and no failure issue was tried
	}, 60_000);
});

describe("worktree tasks", () => {
	// On real git: the task's branch goes through the real roundhouse merge, whose check (main's) logs the HEAD it ran at.
	const CHECK = `git rev-parse HEAD >> "$FAKE_DIR/checks.log"`;
	const real = async (task = {}, check = CHECK) => {
		const fx = await world({ bump: { every: 86400, worktree: true, command: "bump", ...task } }, { realGit: true, push: false, check });
		writeFileSync(join(fx.repo, "VERSION"), "1.0.0\n");
		await fx.git(fx.repo, "add", "VERSION");
		await fx.git(fx.repo, "commit", "-qm", "version");
		return fx;
	};
	const checked = (fx) => (existsSync(fx.f("checks.log")) ? fx.lines("checks.log") : []);
	const branch = (fx) => fx.git(fx.repo, "branch", "--list", "roundhouse/task-bump");
	// the command: writes VERSION in its worktree, then commits it (or what commit() says)
	const bumps = (fx, commit = (cwd) => fx.git(cwd, "commit", "-qam", "chore(release): 1.1.0")) => async (opts) => {
		writeFileSync(join(opts.cwd, "VERSION"), "1.1.0\n");
		await commit(opts.cwd);
		return ok();
	};

	test("a command that edits a tracked file and commits lands on main after the check ran once on it; its worktree and branch are gone; history names the task", async () => {
		const fx = await real();
		fx.answers.bump = bumps(fx);
		const r = await cli(fx, ["task", "run", "bump"], 60_000);
		const sha = await fx.main();
		expect(r.err).toBe("");
		expect(r).toMatchObject({ code: 0, out: expect.stringContaining(`task bump passed: landed ${sha.slice(0, 8)} on main\n`) });
		expect(await fx.git(fx.repo, "show", "main:VERSION")).toBe("1.1.0");
		expect(ran(fx, "bump")[0]).toMatchObject({ cwd: fx.wt("bump"), task: "bump" });
		expect(checked(fx)).toEqual([sha]);
		expect(existsSync(fx.wt("bump"))).toBe(false);
		expect(await branch(fx)).toBe("");
		expect((await cli(fx, ["history"])).out).toContain("task task:bump  closed  on main, push disabled");
	}, 90_000);

	test("with a failing check main stays where it was and the run fails naming the check; the next run starts from main and removes the kept branch", async () => {
		const check = `${CHECK}; exit 1`;
		const fx = await real({}, check);
		const before = await fx.main();
		fx.answers.bump = bumps(fx);
		const r = await cli(fx, ["task", "run", "bump"], 60_000);
		expect(r.code).toBe(1);
		expect(r.err).toContain(`task bump failed: the check (${check}) failed on `);
		expect(r.err).toContain("roundhouse/task-bump and its worktree");
		expect(await fx.main()).toBe(before);
		expect(checked(fx)).toHaveLength(1);
		expect(await branch(fx)).toContain("roundhouse/task-bump");
		expect(existsSync(fx.wt("bump"))).toBe(true);
		expect((await status(fx)).tasks[0].last).toMatchObject({ ok: false, code: 0 });
		delete fx.answers.bump;
		expect(await cli(fx, ["task", "run", "bump"], 60_000)).toMatchObject({ code: 0, out: "ran bump\ntask bump passed\n" });
		expect(ran(fx, "bump")[1].opts.env.ROUNDHOUSE_MAIN_SHA).toBe(before);
		expect(await branch(fx)).toBe("");
		expect(existsSync(fx.wt("bump"))).toBe(false);
	}, 90_000);

	test("a command that leaves an uncommitted edit fails naming the task and the file, and publishes nothing", async () => {
		const fx = await real();
		const before = await fx.main();
		fx.answers.bump = bumps(fx, () => {});
		const r = await cli(fx, ["task", "run", "bump"], 60_000);
		expect(r.code).toBe(1);
		expect(r.err).toContain("task bump failed: task bump left VERSION (changed) uncommitted: a task must commit what it means to keep. Nothing was published");
		expect(await fx.main()).toBe(before);
		expect(checked(fx)).toEqual([]);
	}, 90_000);

	test("a command that changes nothing passes and runs no check", async () => {
		const fx = await real();
		const before = await fx.main();
		expect(await cli(fx, ["task", "run", "bump"], 60_000)).toMatchObject({ code: 0, out: "ran bump\ntask bump passed\n" });
		expect(await fx.main()).toBe(before);
		expect(checked(fx)).toEqual([]);
		expect(existsSync(fx.wt("bump"))).toBe(false);
		expect(await branch(fx)).toBe("");
	}, 90_000);

	test("a command that commits a change to .roundhouse.json is refused and publishes nothing", async () => {
		const fx = await real();
		const before = await fx.main();
		fx.answers.bump = async (opts) => {
			writeFileSync(join(opts.cwd, ".roundhouse.json"), JSON.stringify({ check: "true" }));
			await fx.git(opts.cwd, "commit", "-qam", "weaker check");
			return ok();
		};
		const r = await cli(fx, ["task", "run", "bump"], 60_000);
		expect(r.code).toBe(1);
		expect(r.err).toContain("task bump failed: its commits change .roundhouse.json, which a task's branch may not");
		expect(await fx.main()).toBe(before);
		expect(checked(fx)).toEqual([]);
	}, 90_000);

	test("without worktree true the same committing command fails as a headless one does", async () => {
		const fx = await real({ worktree: false });
		const before = await fx.main();
		fx.answers.bump = bumps(fx);
		const r = await cli(fx, ["task", "run", "bump"], 60_000);
		expect(r.code).toBe(1);
		expect(r.err).toMatch(/task bump failed: a headless task may not change its worktree, but it changed commits [0-9a-f]{7} chore\(release\): 1\.1\.0/);
		expect(await fx.main()).toBe(before);
		expect(checked(fx)).toEqual([]);
	}, 90_000);

	test("in the loop a landing is in the feed, log.jsonl and history as the task's, and main is checked at it", async () => {
		const fx = await world({ bump: { every: 3600, worktree: true, command: "bump" } });
		fx.ran("bump", fx.clock.now() - 2 * DAY);
		fx.answers.bump = (opts) => { writeFileSync(join(opts.cwd, "VERSION"), "2\n"); fx.model.git(["commit", "-q", "-a", "-m", "bump"], opts.cwd); return ok(); };
		const merges = []; // roundhouse merge, answered as a local publish with push false
		fx.programs.set(process.execPath, (args, opts) => {
			merges.push({ args, task: opts.env.ROUNDHOUSE_TASK });
			fx.model.git(["update-ref", "refs/heads/main", args[4]], fx.repo);
			return ok(`Published ${args[2]} at ${args[4]} to main.\nNot pushed: .roundhouse.json says "push": false.`);
		});
		const loop = startLoop(fx);
		await waitFor(fx, "the landing", () => loop.out.includes("task bump passed: landed"));
		const sha = await fx.main();
		expect(merges).toEqual([{ args: [expect.stringMatching(/bin[/\\]roundhouse$/), "merge", "roundhouse/task-bump", "--verified", sha], task: "bump" }]);
		expect(loop.out).toContain(`✓ task bump passed: landed ${sha.slice(0, 8)} on main`);
		await waitFor(fx, "main checked at the landing", () => loop.out.includes(`main passes the check at ${sha.slice(0, 8)}`));
		const log = readFileSync(join(fx.repo, ".git/roundhouse/log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
		expect(log).toMatchObject([{ role: "task", id: "task:bump", title: "Task bump", landed: true, handoff: { commit: sha } }]);
		expect((await cli(fx, ["history"])).out).toContain("task task:bump  closed");
		expect(existsSync(fx.wt("bump"))).toBe(false);
		await stopped(fx, loop);
	}, 60_000);
});
