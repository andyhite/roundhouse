// roundhouse supervise (src/projects/supervise.js) in-process on test/repo-world.js: its exit codes (0 an answer for every project, 2 a bad
// invocation), what it answers for each project and why (start, running, stopped, failed, retry), and that a loop that keeps exiting
// within seconds with no output is restarted four times on the doubling delay, then answered `failed` with the text status --json shows.
import { describe, expect } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { main, supervision } from "../src/projects/supervise.js";
import { answer, repoWorld } from "./repo-world.js";
import { concurrent as test } from "./loop-fixture.js";

test("the fifth fast silent exit in a row is failed and saved as the start error; a Start or a 60 s run begins the count again", async () => {
	const w = repoWorld({ prefix: "roundhouse-supervise-" });
	const dir = w.repo(join(w.base, "alpha")).dir;
	const NOW = 1_800_000_000_000;
	const ask = async (p) => {
		const r = await w.main(main, ["supervise", "--projects", JSON.stringify([{ dir, slots: 2, own: false, since: NOW - 5_000, ...p }])], { now: () => NOW });
		expect(r.code).toBe(0);
		return JSON.parse(r.out).projects[0];
	};
	const exit = (ms, more = {}) => ({ status: 1, ms, stderr: "", timedOut: false, ...more });

	// what the plugin does between rounds: the answer's quick and delay are what its next launch keeps
	let quick = 0, backoff = 0;
	const delays = [];
	for (let i = 0; i < 4; i++) {
		const a = await ask({ exit: exit(200), backoff, quick });
		expect(a).toMatchObject({ act: "start", quick: i + 1, args: expect.any(Array) });
		({ quick } = a);
		backoff = a.delay;
		delays.push(a.delay);
	}
	expect(delays).toEqual([1_000, 2_000, 4_000, 8_000]);
	const failed = await ask({ exit: exit(200, { status: 137 }), backoff, quick });
	expect(failed).toEqual({ dir, ...gaveUp("exited 137 after 0.2 s with no output, 5 times in a row") });
	expect(JSON.parse(await Bun.file(join(dir, ".git/roundhouse/start-error.json")).text())).toEqual({ at: NOW, error: failed.error });

	// a healthy run between them (or the Start that clears the plugin's count) starts it again, from a launch after the saved error
	const later = { since: NOW + 1_000 };
	expect(await ask({ ...later, exit: exit(60_000), backoff, quick })).toMatchObject({ act: "start", delay: 1_000 });
	expect((await ask({ ...later, exit: exit(60_000), backoff, quick })).quick).toBeUndefined();
	expect(await ask({ ...later, exit: exit(200), backoff: 0, quick: 0 })).toMatchObject({ act: "start", delay: 1_000, quick: 1 });
});

const NOW = 1_800_000_000_000;
const projects = (w, list, deps = {}) => w.main(main, ["supervise", "--projects", JSON.stringify(list)], { now: () => NOW, ...deps });
const answers = async (w, list, deps) => { const r = await projects(w, list, deps); expect([r.code, r.err]).toEqual([0, ""]); return JSON.parse(r.out); };
const ternCalls = (w) => w.calls.filter((c) => c.cmd[0] === "tern").length;
// bookkeeping()'s parts of an answer: what the plugin keeps with nothing kept before; a retry's (since `since`); a launch
// now; a stop for good, its error logged
const KEPT = { backoff: 0, quick: 0 };
const retried = (since = NOW) => ({ ...KEPT, retrying: since });
const launched = (backoff = 0, quick = 0) => ({ set: { since: NOW, pid: false }, keep: { backoff, quick }, launch: true });
const gaveUp = (error) => ({ act: "failed", error, set: { run: false }, keep: {}, warn: error });

test("what the plugin applies, round after round: a crash waits its delay, then launches and sets since; a retry keeps the launch time; a clean stop clears run", async () => {
	const w = repoWorld({ prefix: "roundhouse-supervise-" });
	const dir = w.repo(join(w.base, "alpha")).dir;
	// one round at clock t, the plugin's ask carrying the last answer's keep, as host.luau sends it
	const round = async (t, p, keep = {}) => (await answers(w, [{ dir, slots: 2, session: "s", own: false, since: NOW - 5_000, ...p, ...keep }], { now: () => t, alive: () => false })).projects[0];
	const crash = { status: 137, ms: 5_000, stderr: "", timedOut: false };
	const args = ["run", "--session", "s", "--slots", "2"];

	// a crash: the first answer sets when it may launch and a round then; nothing is set on the entry yet
	const waits = await round(NOW, { exit: crash });
	expect(waits).toEqual({ dir, act: "start", delay: 1_000, quick: 1, args, keep: { backoff: 0, quick: 0, due: NOW + 1_000 }, wake: 1_000 });
	// asked again before it's due (a backstop round): it still waits, with no second wake
	expect(await round(NOW + 500, { exit: crash }, waits.keep)).toEqual({ dir, act: "start", delay: 1_000, quick: 1, args, keep: waits.keep });
	// a retry meanwhile (git timed out) keeps the launch time and counts how long it has retried
	let slowGit = true;
	w.override((cmd) => (slowGit && cmd[0] === "git" ? answer(1, "", "", { timedOut: true }) : undefined));
	const retry = await round(NOW + 600, { exit: crash }, waits.keep);
	expect(retry).toEqual({ dir, act: "retry", error: `git rev-parse in ${dir} failed: git exited 1`, keep: { ...waits.keep, retrying: NOW + 600 } });
	expect((await round(NOW + 700, { exit: crash }, retry.keep)).keep.retrying).toBe(NOW + 600);
	slowGit = false;
	// due: launch now, the entry's since set and its pid cleared; the delay waited is the backoff kept, the count too
	expect(await round(NOW + 1_000, { exit: crash }, retry.keep)).toEqual({ dir, act: "start", delay: 1_000, quick: 1, args,
		set: { since: NOW + 1_000, pid: false }, keep: { backoff: 1_000, quick: 1 }, launch: true });

	// a clean stop (exit 0): the entry stops being kept running, and nothing is kept for a next launch
	expect(await round(NOW, { exit: { ...crash, status: 0 } }, { backoff: 1_000, quick: 1 })).toEqual({ dir, act: "stopped", set: { run: false }, keep: {} });
});

test("a bad invocation exits 2 with the usage and prints no answer", async () => {
	const w = repoWorld({ prefix: "roundhouse-supervise-" });
	for (const argv of [["supervise"], ["supervise", "--projects"], ["supervise", "--projects", "{"], ["supervise", "--projects", "{}"], ["supervise", "--projects", "null"]]) {
		const r = await w.main(main, argv);
		expect([argv, r.code, r.err.trim(), r.out]).toEqual([argv, 2, "usage: roundhouse supervise --projects JSON", ""]);
	}
	expect(w.calls).toEqual([]);
});

test("no projects is an empty answer stamped with the clock; an entry with no dir is a retry that leaves the others answered", async () => {
	const w = repoWorld({ prefix: "roundhouse-supervise-" });
	expect(await answers(w, [])).toEqual({ now: NOW, projects: [] });
	const dir = w.repo(join(w.base, "alpha")).dir;
	const out = await answers(w, [{ slots: 2 }, null, { dir, slots: 2, session: "S", own: false, since: null }]);
	expect(out.projects).toEqual([
		{ dir: null, act: "retry", error: `a project entry without a dir: ${JSON.stringify({ slots: 2 })}`, keep: retried() },
		{ dir: null, act: "retry", error: "a project entry without a dir: null", keep: retried() },
		{ dir, act: "start", delay: 0, args: ["run", "--session", "S", "--slots", "2"], ...launched() },
	]);
});

test("a git that can't say where the state is: a missing folder or a non-repository is failed, any other failure retried until it has lasted a minute, a timeout always", async () => {
	const w = repoWorld({ prefix: "roundhouse-supervise-" });
	const gone = join(w.base, "gone"), plain = w.repo(join(w.base, "plain")).dir, shaky = w.repo(join(w.base, "shaky")).dir, slow = w.repo(join(w.base, "slow")).dir;
	const fail = { [plain]: answer(128, "", "fatal: not a git repository (or any of the parent directories): .git"), [gone]: answer(128, "", "fatal: cannot change directory"),
		[shaky]: answer(128, "", "fatal: detected dubious ownership in repository"), [slow]: answer(1, "", "", { timedOut: true }) };
	w.override((cmd, opts) => (cmd[0] === "git" ? fail[opts.cwd] : undefined));
	const ask = async (dir, p = {}) => (await answers(w, [{ dir, slots: 2, own: false, since: null, ...p }])).projects[0];
	expect(await ask(gone)).toEqual({ dir: gone, ...gaveUp(`${gone} isn't a git checkout: fatal: cannot change directory`) });
	expect(await ask(plain)).toMatchObject({ act: "failed", error: expect.stringContaining("isn't a git checkout: fatal: not a git repository") });
	// dubious ownership never goes away by asking again, but a busy index does: it has to last RETRY_MS
	const error = `git rev-parse in ${shaky} failed: fatal: detected dubious ownership in repository`;
	expect(await ask(shaky)).toEqual({ dir: shaky, act: "retry", error, keep: retried() });
	expect(await ask(shaky, { retrying: NOW - 59_999 })).toEqual({ dir: shaky, act: "retry", error, keep: retried(NOW - 59_999) });
	expect(await ask(shaky, { retrying: NOW - 60_000 })).toEqual({ dir: shaky, ...gaveUp(error) });
	expect(await ask(slow, { retrying: NOW - 3_600_000 })).toEqual({ dir: slow, act: "retry", error: `git rev-parse in ${slow} failed: git exited 1`, keep: retried(NOW - 3_600_000) });
});

test("a start runs in the entry's session; else in the Tern session holding a pane in the repo, else one named after the project (its name, else its folder's); Tern is asked once and only for a start", async () => {
	const w = repoWorld({ prefix: "roundhouse-supervise-" });
	const a = w.repo(join(w.base, "alpha")).dir, b = w.repo(join(w.base, "beta")).dir, c = w.repo(join(w.base, "gamma")).dir, d = w.repo(join(w.base, "delta")).dir;
	const block = (cwd) => ({ tabs: [{ blocks: [{ cwd }] }] });
	w.tern = { sessions: [{ name: "elsewhere", ...block(`${a}-other`) }, { name: "S1", ...block(`${a}/src`) }, { name: "S2", ...block(`/private${b}`) }] };
	const entry = (dir, p = {}) => ({ dir, own: false, since: null, ...p });
	const out = await answers(w, [entry(a), entry(b), entry(c), entry(d, { session: "kept", slots: 3 }), entry(c, { name: "Gamma Ray" }), entry(c, { name: " " }), entry(a, { name: "Alpha" })]);
	expect(out.projects.map((p) => p.args)).toEqual([
		["run", "--session", "S1", "--slots", "2"], // a pane under it (a sibling folder that shares its name's start doesn't count)
		["run", "--session", "S2", "--slots", "2"], // as macOS's /private path
		["run", "--session", "gamma", "--slots", "2"], // no pane: named after it
		["run", "--session", "kept", "--slots", "3"],
		["run", "--session", "Gamma Ray", "--slots", "2"], // no pane: named after its name in the block
		["run", "--session", "gamma", "--slots", "2"], // a blank name is the folder's
		["run", "--session", "S1", "--slots", "2"], // a pane's session wins over the name
	]);
	expect(ternCalls(w)).toBe(1);
	// nothing to start: Tern isn't asked
	w.calls.length = 0;
	await answers(w, [entry(d, { session: "kept" }), entry(a, { since: NOW - 5_000, own: true })]);
	expect(ternCalls(w)).toBe(0);
});

test("on Windows a pane is in the repo whichever separator and drive-letter case either side uses; a sibling folder sharing its name's start isn't", async () => {
	const w = repoWorld({ prefix: "roundhouse-supervise-" });
	const common = join(w.repo(join(w.base, "alpha")).dir, ".git"), dir = "C:\\Users\\me\\Code\\x";
	w.override((cmd, opts) => (cmd[0] === "git" && opts.cwd === dir ? answer(0, common) : undefined));
	const block = (cwd) => ({ tabs: [{ blocks: [{ cwd }] }] });
	const ask = async (sessions) => { w.tern = { sessions }; return (await answers(w, [{ dir, own: false, since: null }], { platform: "win32" })).projects[0].args; };
	expect(await ask([{ name: "other", ...block("C:\\Users\\me\\Code\\x-other") }, { name: "S1", ...block("c:/Users/me/Code/x/sub") }])).toEqual(["run", "--session", "S1", "--slots", "2"]);
	expect(await ask([{ name: "S2", ...block("c:\\users\\me\\code\\X") }])).toEqual(["run", "--session", "S2", "--slots", "2"]);
	expect(await ask([{ name: "other", ...block("C:\\Users\\me\\Code\\x-other") }])).toEqual(["run", "--session", "x", "--slots", "2"]);
});

test("a start with Tern's sessions unreadable is a retry, not a start in the wrong session; one with a session named needs no Tern", async () => {
	const w = repoWorld({ prefix: "roundhouse-supervise-" });
	const a = w.repo(join(w.base, "alpha")).dir, b = w.repo(join(w.base, "beta")).dir;
	const entry = (dir, p = {}) => ({ dir, own: false, since: null, ...p });
	const unreadable = { act: "retry", error: "couldn't read Tern's sessions (tern inspect failed or timed out)", keep: retried() };
	w.tern = null; // tern inspect fails
	expect((await answers(w, [entry(a), entry(b, { session: "kept" })])).projects).toEqual([
		{ dir: a, ...unreadable }, { dir: b, act: "start", delay: 0, args: ["run", "--session", "kept", "--slots", "2"], ...launched() },
	]);
	w.tern = { sessions: "none" }; // an answer out of shape
	expect((await answers(w, [entry(a)])).projects).toEqual([{ dir: a, ...unreadable }]);
});

test("a loop holding the lock is running (or restarting, when it's the one a Restart detached); one that stopped since the launch is stopped, never started again", async () => {
	const w = repoWorld({ prefix: "roundhouse-supervise-" });
	const r = w.repo(join(w.base, "alpha")), state = join(r.common, "roundhouse");
	const ask = async (p = {}, deps = {}) => (await answers(w, [{ dir: r.dir, slots: 2, own: false, since: NOW - 5_000, ...p }], { alive: (pid) => pid === 4242, ...deps })).projects[0];
	expect(await ask()).toMatchObject({ act: "start", delay: 1_000 }); // nothing runs, none stopped: it died; start it again
	w.calls.length = 0; // that start asked Tern for its session
	mkdirSync(join(state, "loop.lock"), { recursive: true });
	writeFileSync(join(state, "loop.lock/owner.json"), JSON.stringify({ pid: 4242, protocol: 2, token: "t" }));
	expect(await ask()).toEqual({ dir: r.dir, act: "running", keep: KEPT });
	expect(await ask({ restart: 4242 })).toEqual({ dir: r.dir, act: "restarting", keep: KEPT });
	expect(await ask({ restart: 4243 })).toEqual({ dir: r.dir, act: "running", keep: KEPT, set: { restart: false } }); // another loop holds the lock: the restart is done
	expect(ternCalls(w)).toBe(0); // no start asked, so no Tern
	// the lock's pid is gone: the loop isn't running
	writeFileSync(join(state, "stopped.json"), JSON.stringify({ at: NOW - 1_000, how: "drained" }));
	expect(await ask({}, { alive: () => false })).toEqual({ dir: r.dir, act: "stopped", set: { run: false }, keep: {} });
	expect(await ask({ since: NOW }, { alive: () => false })).toMatchObject({ act: "start" }); // a stop from before this launch counts for nothing
});

test("a retryable start error (a probe's timeout, connection error or 5xx) is started again after the backoff; a config error is failed", async () => {
	const w = repoWorld({ prefix: "roundhouse-supervise-" });
	const r = w.repo(join(w.base, "alpha")), state = join(r.common, "roundhouse");
	mkdirSync(state, { recursive: true });
	// the loop said why on stderr and exited 1 within seconds, as a failed start does
	const exit = (error) => ({ status: 1, ms: 3_000, stderr: error, timedOut: false });
	const ask = async (error, retryable, backoff) => {
		writeFileSync(join(state, "start-error.json"), JSON.stringify({ at: NOW - 1_000, error, ...(retryable && { retryable }) }));
		return (await answers(w, [{ dir: r.dir, slots: 2, session: "s", own: false, since: NOW - 5_000, exit: exit(error), backoff }], { alive: () => false })).projects[0];
	};
	const probe = "Model a/b (generator) failed its startup probe: no answer within 60 s";
	expect(await ask(probe, true, 0)).toEqual({ dir: r.dir, act: "start", delay: 1_000, args: ["run", "--session", "s", "--slots", "2"], keep: { ...KEPT, due: NOW + 1_000 }, wake: 1_000 });
	expect(await ask(probe, true, 2_000)).toMatchObject({ act: "start", delay: 4_000 });
	expect(await ask(probe, true, 60_000)).toMatchObject({ act: "start", delay: 60_000 });
	const config = ".roundhouse.json: check must be a command";
	expect(await ask(config, false, 2_000)).toEqual({ dir: r.dir, ...gaveUp(config) });
});

describe("supervision", () => {
	const repo = (more = {}) => ({ alive: false, stopped: null, startError: null, ...more });
	const ran = (ms, more = {}) => ({ status: 1, ms, stderr: "", timedOut: false, ...more });
	test("a running loop is adopted, the plugin's own or not, whatever ended; one still starting is waited for", () => {
		expect(supervision({ own: false, since: null }, repo({ alive: true }))).toEqual({ act: "running" });
		expect(supervision({ own: false, since: 5, exit: ran(1_000, { stderr: "Another loop is running" }) }, repo({ alive: true, startError: { at: 6, error: "x" } }))).toEqual({ act: "running" });
		expect(supervision({ own: true, since: 5 }, repo())).toEqual({ act: "starting" });
	});
	test("Start launches at once; a drain, a detach or exit 0 since the launch is a stop", () => {
		expect(supervision({ own: false, since: null }, repo({ stopped: { at: 9 } }))).toEqual({ act: "start", delay: 0 });
		expect(supervision({ own: false, since: 5, exit: ran(90_000) }, repo({ stopped: { at: 6 } }))).toEqual({ act: "stopped" });
		expect(supervision({ own: false, since: 5, exit: null }, repo({ stopped: { at: 6 } }))).toEqual({ act: "stopped" }); // after a reload
		expect(supervision({ own: false, since: 5, exit: ran(90_000, { status: 0 }) }, repo())).toEqual({ act: "stopped" });
	});
	test("a Restart waits while the loop it detached holds the lock, then starts at once: the detach's stopped.json and exit 0 are no stop", () => {
		const restart = { own: false, since: null, restart: 41 };
		expect(supervision(restart, repo({ alive: true, pid: 41 }))).toEqual({ act: "restarting" });
		expect(supervision({ ...restart, own: true }, repo({ alive: true, pid: 41 }))).toEqual({ act: "restarting" }); // the plugin's own loop, detaching
		expect(supervision(restart, repo({ alive: true, pid: 42 }))).toEqual({ act: "running" }); // another loop took the lock: adopted
		expect(supervision({ ...restart, own: true }, repo())).toEqual({ act: "starting" }); // gone, its exit not reported yet
		expect(supervision({ ...restart, exit: ran(90_000, { status: 0 }) }, repo({ stopped: { at: 9 } }))).toEqual({ act: "start", delay: 0 });
	});
	test("a failed start since the launch, or a quick exit that said why, stops it with the error; an older one doesn't", () => {
		expect(supervision({ own: false, since: 5, exit: ran(300_000) }, repo({ startError: { at: 6, error: "Model bad/x failed its startup probe" } }))).toEqual({ act: "failed", error: "Model bad/x failed its startup probe" });
		expect(supervision({ own: false, since: 5, exit: ran(200, { status: 127, stderr: "env: bun: No such file or directory\n" }) }, repo({ startError: { at: 4, error: "old" } })))
			.toEqual({ act: "failed", error: "env: bun: No such file or directory", save: true });
		expect(supervision({ own: false, since: 5, exit: ran(200) }, repo({ startError: { at: 4, error: "old" } }))).toEqual({ act: "start", delay: 1_000, quick: 1 }); // killed, saying nothing
		expect(supervision({ own: false, since: 5, exit: ran(30_000, { stderr: "boom" }) }, repo()).act).toBe("start"); // past its first seconds: a crash
	});
	test("a crash or kill starts it again, backing off 1 s doubling to 60 s, from 1 s after a healthy minute", () => {
		const delay = (exit, backoff) => supervision({ own: false, since: 5, exit, backoff }, repo()).delay;
		expect(delay(null, 8_000)).toBe(1_000); // it died while the plugin reloaded: nothing says it's failing fast
		expect(delay(ran(70_000), 32_000)).toBe(1_000);
		expect(delay(ran(20_000), 0)).toBe(1_000);
		expect(delay(ran(20_000), 1_000)).toBe(2_000);
		expect(delay(ran(20_000), 32_000)).toBe(60_000);
		expect(delay(ran(20_000), 60_000)).toBe(60_000);
		expect(delay(ran(5_000, { timedOut: true, stderr: "x" }), 60_000)).toBe(1_000); // its week ran out
	});
	test("four fast silent exits in a row start again, doubling the delay and counting; the fifth fails with its text, saved as the start error", () => {
		const step = (quick, backoff, exit = ran(200)) => supervision({ own: false, since: 5, exit, backoff, quick }, repo());
		expect(step(0, 0)).toEqual({ act: "start", delay: 1_000, quick: 1 });
		expect(step(1, 1_000)).toEqual({ act: "start", delay: 2_000, quick: 2 });
		expect(step(2, 2_000)).toEqual({ act: "start", delay: 4_000, quick: 3 });
		expect(step(3, 4_000)).toEqual({ act: "start", delay: 8_000, quick: 4 });
		expect(step(4, 8_000, ran(300, { status: 137 }))).toEqual({ act: "failed", error: "exited 137 after 0.3 s with no output, 5 times in a row", save: true });
		expect(step(4, 8_000, ran(3_000)).error).toBe("exited 1 after 3 s with no output, 5 times in a row");
	});
	test("a run of 60 s or more, a timed-out week, or no exit (a reload) starts the count again; a fast exit that said why still fails at once", () => {
		expect(supervision({ own: false, since: 5, exit: ran(60_000), backoff: 8_000, quick: 4 }, repo())).toEqual({ act: "start", delay: 1_000 });
		expect(supervision({ own: false, since: 5, exit: ran(30_000), backoff: 8_000, quick: 4 }, repo())).toEqual({ act: "start", delay: 16_000 }); // past its first seconds: not fast
		expect(supervision({ own: false, since: 5, exit: ran(200, { timedOut: true }), backoff: 8_000, quick: 4 }, repo())).toEqual({ act: "start", delay: 1_000 });
		expect(supervision({ own: false, since: 5, exit: null, backoff: 8_000, quick: 4 }, repo())).toEqual({ act: "start", delay: 1_000 });
		expect(supervision({ own: false, since: 5, exit: ran(200, { stderr: "boom\n" }), quick: 0 }, repo())).toEqual({ act: "failed", error: "boom", save: true });
	});
});
