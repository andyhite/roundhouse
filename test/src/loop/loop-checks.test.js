// What the loop decides, run in-process: Main checks and publishing: the loop's check of main, pull requests, published branches and what follows a landing.
// Run on test/support/loop-harness.js (startLoop with the fixture's fake commands and a fake clock; no process starts); the shared
// helpers are test/support/loop-helpers.js's. What only a process shows is test/integration/cli.test.js's.
import { afterAll, describe, expect } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { LANDING_SCHEMA } from "../../../src/loop/landings.ts";
import { verifyState } from "../../../src/publish/checks.ts";
import { kataCall } from "../../support/fake-loop-kata.js";
import { cli, fixture, gitIn, NOTIFY_LOG, startLoop, status } from "../../support/loop-harness.js";
import { feed, toasts, until } from "../../support/loop-helpers.js";
import { checksFile, cleanup, exited, concurrent as test, readRecord, setKata, waitFor } from "../../support/loop-fixture.js";
import { passRecords } from "../../support/verification-fixture.js";

afterAll(() => cleanup());
const harnessFixture = fixture; // the main check tests' fixture adds their checks' effects to it

describe("main check", () => {
	// The checks these tests commit, as the in-process verify runs them (fx.checks): each does what its command says.
	const effects = {
		"touch litter": ({ cwd }) => { writeFileSync(join(cwd, "litter"), ""); return 0; },
		"test ! -e bad": ({ cwd }) => (existsSync(join(cwd, "bad")) ? 1 : 0),
		"test -e node_modules": ({ cwd }) => (existsSync(join(cwd, "node_modules")) ? 0 : 1),
		"print 500 lines with a secret, then exit 1": () => ({ code: 1, out: Array.from({ length: 500 }, (_, i) => `line ${i + 1} DB_URL=secret\n`).join("") }),
		"echo the-failing-check-said-this; exit 1": () => ({ code: 1, out: "the-failing-check-said-this\n" }),
	};
	const fixture = async (config, opts) => { const fx = await harnessFixture(config, opts); for (const [k, f] of Object.entries(effects)) fx.checks.set(k, f); return fx; };
	const commit = async (fx, message) => { await gitIn(fx, "add", "-A"); await gitIn(fx, "commit", "-q", "-m", message); return await gitIn(fx, "rev-parse", "main"); };
	const verdict = async (fx, sha) => { await waitFor(fx, "the main verdict", () => checksFile(fx)?.results?.[sha]); return checksFile(fx); };

	test("a dirty .main-check is refreshed to the exact commit before the check, so it can't turn a failing main green", async () => {
		const fx = await fixture({ check: "test ! -e bad" });
		writeFileSync(join(fx.repo, "bad"), "");
		const sha = await commit(fx, "break main");
		const mc = join(fx.repo, ".worktrees/.main-check");
		await gitIn(fx, "worktree", "add", "--detach", mc, "main");
		rmSync(join(mc, "bad")); // a tracked change here would make the check pass on a failing main
		writeFileSync(join(mc, "stray"), ""); // an untracked file, cleaned too
		const loop = startLoop(fx);
		const state = await verdict(fx, sha);
		expect(state.results[sha].status).toBe("fail");
		expect(state.broken).toMatchObject({ sha, check: "test ! -e bad" });
		expect(loop.out).not.toContain("main passes the check");
		await waitFor(fx, "the repair issue", () => fx.count("kata.log", /^create .*test ! -e bad/) >= 1);
		expect(await gitIn(fx, "-C", mc, "rev-parse", "HEAD")).toBe(sha);
		expect(existsSync(join(mc, "stray"))).toBe(false);
	}, 60_000);

	test("main is judged by the check committed at that SHA, not the checkout's current config", async () => {
		const fx = await fixture({ check: "exit 1" });
		const sha = await gitIn(fx, "rev-parse", "main");
		writeFileSync(join(fx.repo, ".roundhouse/config.json"), JSON.stringify({ check: "exit 0" })); // uncommitted edit of the root config
		startLoop(fx);
		const state = await verdict(fx, sha);
		expect(state.results[sha].status).toBe("fail");
		expect(state.broken.check).toBe("exit 1");
	}, 60_000);

	test("a committed config with no valid check is unknown, never a pass", async () => {
		const fx = await fixture();
		writeFileSync(join(fx.repo, ".roundhouse/config.json"), JSON.stringify({ check: "" }));
		const sha = await commit(fx, "invalid committed policy");
		writeFileSync(join(fx.repo, ".roundhouse/config.json"), JSON.stringify({ check: "exit 0" })); // the checkout itself is valid
		const loop = startLoop(fx);
		const state = await verdict(fx, sha);
		expect(state.results[sha].status).toBe("unknown");
		expect(state.broken).toBeNull();
		expect(loop.out).not.toContain("main passes the check");
		expect(loop.out).toContain("has no check command");
	}, 60_000);

	test("the main check waits its turn at the verification lock, says so in status and the feed, and runs once it's free", async () => {
		const fx = await fixture();
		const line = (l) => appendFileSync(fx.f("order.log"), `${l}\n`);
		const check = "a check that logs main-check";
		fx.checks.set(check, () => { line("main-check"); return 0; });
		writeFileSync(join(fx.repo, ".roundhouse/config.json"), JSON.stringify({ check }));
		const sha = await commit(fx, "check that logs");
		let go;
		const gate = new Promise((r) => { go = r; });
		// it fails, so the main check can't reuse it as a pass at this SHA: it runs its own
		const holder = fx.verify(["--fresh", "--for", "merge feat"], { effect: async () => { line("enter-holder"); await gate; line("exit-holder"); return 1; } });
		await fx.settled("the holder to run", () => fx.lines("order.log").includes("enter-holder"));
		const loop = startLoop(fx);
		await waitFor(fx, "the main check to wait", async () => (await status(fx)).verify.waiting.some((w) => w.for === "main check"));
		const s = await status(fx);
		expect(s.checking).toBe(sha);
		expect(s.verify.holders[0]).toMatchObject({ for: "merge feat", pid: holder.pid });
		expect(fx.lines("order.log")).toEqual(["enter-holder"]); // the main check hasn't entered
		await waitFor(fx, "the wait in the feed", () => loop.out.includes(`main check: waiting for verification: 1st in line, held by merge feat (pid ${holder.pid})`));
		go();
		const state = await verdict(fx, sha);
		expect(state.results[sha].status).toBe("ok");
		expect(fx.lines("order.log")).toEqual(["enter-holder", "exit-holder", "main-check"]);
		expect(loop.out).toContain("main check: verification starts after waiting");
		expect((await status(fx)).verify).toMatchObject({ holders: [], waiting: [] });
	}, 60_000);

	test("a main check that gives up waiting for the verification lock records nothing failed and files no repair", async () => {
		const fx = await fixture({ check: "exit 1" });
		fx.env.ROUNDHOUSE_VERIFY_TIMEOUT = "1";
		const sha = await gitIn(fx, "rev-parse", "main");
		let go;
		const gate = new Promise((r) => { go = r; });
		fx.verify(["--fresh", "--for", "someone"], { effect: async () => { await gate; return 0; } });
		await fx.settled("the holder", () => existsSync(join(fx.state, "verify/holder.0.json")));
		const loop = startLoop(fx);
		const state = await verdict(fx, sha);
		expect(state.results[sha].status).toBe("unknown");
		expect(state.broken).toBeNull();
		expect(loop.out).toContain("didn't run: main check: gave up after 1s waiting for verification, held by someone");
		expect(fx.count("kata.log", /^create /)).toBe(0);
		go();
	}, 60_000);

	// A killed loop's verify, as its holder file names it: this test process's pid, alive, so only its command line says what it is.
	const leftover = (fx) => {
		const vdir = join(fx.state, "verify"), mc = join(fx.repo, ".worktrees/.main-check");
		mkdirSync(vdir, { recursive: true });
		writeFileSync(join(vdir, "holder.0.json"), JSON.stringify({ pid: process.pid, for: "main check", cwd: mc, slot: 0, since: Date.now() }));
		return { holder: join(vdir, "holder.0.json"), mc };
	};
	const ran = (out = "") => ({ code: 0, out, err: "", signal: null, timedOut: false });

	test("on Windows a killed loop's leftover main check is recognised by its command line (PowerShell) and stopped with taskkill /T /F before main is checked", async () => {
		const fx = await fixture({ check: "exit 0" });
		const sha = await gitIn(fx, "rev-parse", "main"), { holder } = leftover(fx), asked = [], killed = [];
		fx.programs.set("powershell", (args) => { asked.push(args.at(-1)); return ran(`"C:\\Program Files\\bun\\bun.exe" "C:\\Users\\a\\roundhouse\\bin\\roundhouse" verify --fresh --for "main check"`); });
		fx.programs.set("taskkill", (args) => { killed.push(args.join(" ")); rmSync(holder); return ran(); }); // it and its check are gone
		const loop = startLoop(fx, undefined, { platform: "win32" });
		expect((await verdict(fx, sha)).results[sha].status).toBe("ok");
		expect(asked[0]).toContain(`ProcessId=${process.pid}`);
		expect(killed).toEqual([`/pid ${process.pid} /T /F`]); // once
		expect(loop.out).toContain(`an earlier main check (roundhouse verify pid ${process.pid}) still runs`);
	}, 60_000);

	test("a leftover main check whose command can't be read is left alone, the feed says so once, and main is checked", async () => {
		const fx = await fixture({ check: "exit 0" });
		const sha = await gitIn(fx, "rev-parse", "main"), { mc } = leftover(fx);
		const real = fx.loopRun; // ps can't read the leftover check's pid (this process's)
		fx.loopRun = (cmd, opts) => (cmd[0] === "ps" ? fx.track(Promise.resolve({ code: 1, out: "", err: "", signal: null, timedOut: false })) : real(cmd, opts));
		const loop = startLoop(fx, undefined, { platform: "linux" });
		expect((await verdict(fx, sha)).results[sha].status).toBe("ok");
		const said = `pid ${process.pid}, recorded as an earlier main check in ${mc}, is alive but its command can't be read: left alone, and checking main doesn't wait for it`;
		expect(loop.out.split(said).length - 1).toBe(1);
		expect(loop.out).not.toContain("an earlier main check (roundhouse verify");
	}, 60_000);

	test("a .main-check deleted while still registered is added again and the check recorded, not unknown", async () => {
		const fx = await fixture();
		const loop = startLoop(fx);
		const first = await gitIn(fx, "rev-parse", "main");
		expect((await verdict(fx, first)).results[first].status).toBe("ok");
		const mc = join(fx.repo, ".worktrees/.main-check");
		rmSync(mc, { recursive: true, force: true }); // git still lists it
		expect(await gitIn(fx, "worktree", "list", "--porcelain")).toContain(mc);
		await gitIn(fx, "commit", "-q", "--allow-empty", "-m", "move main");
		const sha = await gitIn(fx, "rev-parse", "main");
		loop.p.kill("SIGUSR2"); // stands in for the 60 s tick
		const state = await verdict(fx, sha);
		expect(state.results[sha].status).toBe("ok");
		expect(loop.out).not.toContain("missing but already registered");
	}, 60_000);

	test("a launch whose worktree was deleted while still registered starts its session, counting no infrastructure failure", async () => {
		const fx = await fixture({ limits: { infra: 1 } }); // one counted failure would drain it
		writeFileSync(fx.f("hold-claim"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "kata claim to be pending", () => existsSync(fx.f("claim-started"))); // past the startup prune
		const wt = join(fx.repo, ".worktrees/g1");
		await gitIn(fx, "worktree", "add", "-q", "--detach", wt, "main");
		rmSync(wt, { recursive: true, force: true });
		rmSync(fx.f("hold-claim"));
		await waitFor(fx, "the agent to start", () => existsSync(fx.f("omp-g1.started")));
		expect(existsSync(wt)).toBe(true);
		const counters = join(fx.state, "counters.json");
		expect(existsSync(counters) ? JSON.parse(readFileSync(counters, "utf8")).infra : 0).toBe(0);
		expect(loop.out).not.toContain("missing but already registered");
		fx.release();
	}, 60_000);

	test("a check that leaves the tree dirty isn't recorded as ok", async () => {
		const fx = await fixture({ check: "touch litter" });
		const sha = await gitIn(fx, "rev-parse", "main");
		const loop = startLoop(fx);
		const state = await verdict(fx, sha);
		expect(state.results[sha].status).toBe("unknown");
		expect(loop.out).toContain("it has uncommitted or untracked files");
	}, 60_000);

	test("a deleted repair issue is replaced once, and admission narrows to the new one", async () => {
		const fx = await fixture({ check: "exit 1" });
		const sha = await gitIn(fx, "rev-parse", "main");
		mkdirSync(fx.state, { recursive: true });
		writeFileSync(join(fx.state, "checks.json"), JSON.stringify({ results: { [sha]: { status: "fail", at: 1 } }, broken: { sha, at: 1, check: "exit 1" }, repair: { sha, issue: "gone" } }));
		// kata create as kata answers it: a key it has seen returns that key's issue, deleted or not (the first repair
		// issue, gone, was filed under main-fail-<sha>); a new key files a new issue.
		const keys = new Map([[`main-fail-${sha}`, "gone"]]);
		fx.programs.set("kata", async (args, opts) => {
			const a = args[0] === "--as" ? args.slice(2) : args;
			if (a[0] !== "create") return kataCall(args, opts.env ?? fx.env).then((r) => ({ code: r.code, out: r.out.trim(), err: r.err, signal: null, timedOut: false }));
			const key = a[a.indexOf("--idempotency-key") + 1];
			if (!keys.has(key)) {
				const id = `fix${keys.size}`;
				keys.set(key, id);
				setKata(fx, (s) => { s.issues[id] = { short_id: id, title: a[1], status: "open", labels: ["harness"], owner: null, priority: 0, created_at: "2026-01-03T00:00:00Z", metadata: {} }; });
			}
			return { code: 0, out: JSON.stringify({ issue: { short_id: keys.get(key) } }), err: "", signal: null, timedOut: false };
		});
		const repairs = () => Object.values(JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues).filter((i) => i.labels.includes("harness"));
		const loop = startLoop(fx);
		await waitFor(fx, "the replacement repair issue", () => checksFile(fx)?.repair?.issue === "fix1");
		await waitFor(fx, "admission to narrow to it", () => loop.out.includes("fix1 is the only work admitted"));
		await fx.rounds("main", 2); // later checks of the same failing main find it and file nothing more
		expect(repairs().map((i) => i.short_id)).toEqual(["fix1"]);
		expect(fx.count("kata.log", /\bclaim g1\b/)).toBe(0);
	}, 60_000);

	test("a failing main check's output goes to a file under .git/roundhouse; the repair issue holds its path and a short tail", async () => {
		const fx = await fixture({ check: "print 500 lines with a secret, then exit 1" });
		const sha = await gitIn(fx, "rev-parse", "main");
		const loop = startLoop(fx);
		await waitFor(fx, "the repair issue", () => checksFile(fx)?.repair?.issue === "fix1");
		const log = join(fx.state, `main-fail-${sha}.log`);
		const full = readFileSync(log, "utf8");
		for (const n of [1, 250, 500]) expect(full).toContain(`line ${n} DB_URL=secret\n`);
		const body = fx.lines("kata.log").join("\n").match(/\bcreate .* --body ([\s\S]*?) --idempotency-key /)[1];
		expect(realpathSync(body.match(/Its full output is in (\S+)\.log\./)[1] + ".log")).toBe(realpathSync(log));
		const shown = body.split("\n").filter((l) => /^line \d+ /.test(l));
		expect(shown).toEqual(Array.from({ length: 20 }, (_, i) => `line ${481 + i} DB_URL=secret`));
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a repair issue whose filing failed is filed on a later round with the failing check's output", async () => {
		const fx = await fixture({ check: "echo the-failing-check-said-this; exit 1" });
		const sha = await gitIn(fx, "rev-parse", "main");
		const real = fx.loopRun;
		let creates = 0; // the first kata create fails, as a kata that's down would
		fx.loopRun = (cmd, opts) => (basename(cmd[0]) === "kata" && cmd[1] === "create" && !creates++ ? Promise.resolve({ code: 1, out: "", err: "kata is down", signal: null, timedOut: false }) : real(cmd, opts));
		const loop = startLoop(fx);
		await waitFor(fx, "the failed filing", () => loop.out.includes("kata is down"));
		expect(checksFile(fx)).toMatchObject({ results: { [sha]: { status: "fail" } }, repair: null });
		await waitFor(fx, "the repair issue, filed on a later round", () => checksFile(fx)?.repair?.issue === "fix1");
		expect(creates).toBe(2);
		const log = fx.lines("kata.log").join("\n"); // the create is the only kata call that carries the check's output
		expect(log).toContain("the-failing-check-said-this");
		expect(log).not.toContain("details were in the loop's output");
		expect(checksFile(fx).results[sha].status).toBe("fail"); // never taken for a pass
		await waitFor(fx, "admission to narrow to it", () => loop.out.includes("fix1 is the only work admitted"));
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a main-check error that repeats each round is said once, again when its text changes, and again after a round without it", async () => {
		const fx = await fixture({ check: "exit 1" });
		let err = "kata is down", up = false, n = 0;
		fx.programs.set("kata", async (args, opts) => {
			const a = args[0] === "--as" ? args.slice(2) : args;
			if (a[0] !== "create") return kataCall(args, opts.env ?? fx.env).then((r) => ({ code: r.code, out: r.out.trim(), err: r.err, signal: null, timedOut: false }));
			if (!up) return { code: 1, out: "", err, signal: null, timedOut: false };
			const id = `fix${++n}`;
			setKata(fx, (s) => { s.issues[id] = { short_id: id, title: a[1], status: "open", labels: ["harness"], owner: null, priority: 0, created_at: "2026-01-03T00:00:00Z", metadata: {} }; });
			return { code: 0, out: JSON.stringify({ issue: { short_id: id } }), err: "", signal: null, timedOut: false };
		});
		const said = () => feed(fx).filter((e) => e.text.includes("checking main:")).map((e) => e.text.replace(/^\S+\s+/, ""));
		const loop = startLoop(fx);
		await waitFor(fx, "the first error", () => said().length === 1);
		await fx.rounds("main", 10, fx.mark()); // the same failure on ten rounds in a row
		expect(said()).toHaveLength(1);
		err = "kata is down for good"; // its text changes
		await waitFor(fx, "the changed error", () => said().length === 2);
		await fx.rounds("main", 3, fx.mark());
		expect(said()).toHaveLength(2);
		up = true; // a round where the step succeeds...
		await waitFor(fx, "the repair issue", () => checksFile(fx)?.repair?.issue === "fix1");
		const gone = JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues.fix1;
		setKata(fx, (s) => { delete s.issues.fix1; }); // ...then it is filed again, and fails the same way as before
		up = false;
		await waitFor(fx, "the same error said again", () => said().length === 3);
		expect(said()[2]).toBe(said()[1]);
		setKata(fx, (s) => { s.issues.fix1 = gone; }); // its session can finish
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a repair issue is filed though an earlier one for another SHA, closed, has a title like it", async () => {
		const fx = await fixture({ check: "exit 1" });
		setKata(fx, (s) => { s.issues.old1 = { short_id: "old1", title: "Fix main: the check fails at dcd31880", status: "closed", labels: ["harness"], owner: null, priority: 0, created_at: "2026-01-01T00:00:00Z", metadata: {} }; });
		const loop = startLoop(fx);
		await waitFor(fx, "the repair issue", () => checksFile(fx)?.repair?.issue === "fix1");
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	// A closed repair issue on main's unchanged SHA: the check reruns there rather than admission staying
	// narrowed to an issue kata ready never lists.
	const closedRepair = async (check) => {
		const fx = await fixture({ check });
		const sha = await gitIn(fx, "rev-parse", "main");
		const kata = join(fx.dir, "fake/kata.json"), s = JSON.parse(readFileSync(kata, "utf8"));
		s.issues.fix0 = { short_id: "fix0", title: "Fix main", status: "closed", labels: ["harness"], owner: null, priority: 0, created_at: "2026-01-01T00:00:00Z", metadata: {} };
		writeFileSync(kata, JSON.stringify(s));
		mkdirSync(fx.state, { recursive: true });
		writeFileSync(join(fx.state, "checks.json"), JSON.stringify({ results: { [sha]: { status: "fail", at: 1 } }, broken: { sha, at: 1, check }, repair: { sha, issue: "fix0" } }));
		return { fx, sha, kata };
	};

	test("a closed repair issue on an unchanged main that now passes lets admission resume", async () => {
		const { fx, sha } = await closedRepair("exit 0");
		startLoop(fx);
		await waitFor(fx, "g1 to be claimed", () => fx.count("kata.log", /\bclaim g1\b/) > 0);
		const state = checksFile(fx);
		expect(state.results[sha].status).toBe("ok");
		expect(state.broken).toBeNull();
		expect(state.repair).toBeNull();
	}, 60_000);

	// 7tz6: a main check after a landing goes last, but while main is recorded failing its wait is idle slots, so it asks for the front.
	test("with main recorded failing, the loop's main check waits ahead of a session check that arrived before it", async () => {
		const { fx } = await closedRepair("exit 0");
		const vdir = join(fx.state, "verify"), line = () => verifyState(vdir, { alive: fx.alive }).waiting;
		let go;
		const gate = new Promise((r) => { go = r; });
		fx.verify(["--fresh", "--for", "holder"], { effect: async () => { await gate; return 0; } });
		await fx.settled("the holder", () => existsSync(join(vdir, "holder.0.json")));
		fx.verify(["--fresh", "--for", "session check"], { effect: () => 0 });
		await fx.settled("the session check to queue", () => line().length === 1);
		startLoop(fx);
		await waitFor(fx, "the main check to queue", () => line().some((w) => w.for === "main check"));
		expect(line().map((w) => [w.for, w.position])).toEqual([["main check", 1], ["session check", 2]]);
		go();
	}, 60_000);

	test("a closed repair issue on an unchanged main that still fails is reopened and admission narrows to it", async () => {
		const { fx, kata } = await closedRepair("exit 1");
		const loop = startLoop(fx);
		await waitFor(fx, "admission to narrow to the reopened issue", () => loop.out.includes("fix0 is reopened and the only work admitted"));
		expect(checksFile(fx).repair.issue).toBe("fix0");
		expect(JSON.parse(readFileSync(kata, "utf8")).issues.fix0.status).toBe("open");
		expect(fx.count("kata.log", /\bclaim g1\b/)).toBe(0);
	}, 60_000);

	test("a closed repair issue whose rerun ends unknown keeps the 5-minute backoff and alerts that admission is held", async () => {
		const { fx, sha } = await closedRepair("touch litter"); // passes but dirties the checkout: unknown (a killed check now exits 137 through roundhouse verify: a fail)
		const loop = startLoop(fx);
		const ran = () => loop.out.split(`checking main at ${sha.slice(0, 8)}…`).length - 1;
		const alerted = `the check couldn't be rerun at ${sha.slice(0, 8)} (it passed but it has uncommitted or untracked files); fix0 is closed`;
		await waitFor(fx, "the held-admission alert", () => loop.out.includes(alerted));
		const first = fx.clock.now();
		expect(checksFile(fx).results[sha].status).toBe("unknown");
		await fx.assertQuiet(4, "a rerun before the 5-minute backoff", () => ran() === 1);
		await waitFor(fx, "the rerun's alert after the backoff", () => loop.out.split(alerted).length - 1 === 2);
		expect(ran()).toBe(2);
		expect(fx.clock.now() - first).toBeGreaterThan(5 * 60_000);
		expect(fx.count("kata.log", /\bclaim g1\b/)).toBe(0);
	}, 60_000);

	// Main moves on while its check runs at X: X's check is killed and nothing is recorded for it.
	const supersededCheck = async () => {
		const fx = await fixture();
		const log = (l) => appendFileSync(fx.f("checks.log"), `${l}\n`);
		const xCheck = "log x, then run until stopped";
		fx.checks.set(xCheck, () => { log("x"); }); // never ends on its own
		writeFileSync(join(fx.repo, ".roundhouse/config.json"), JSON.stringify({ check: xCheck }));
		const x = await commit(fx, "a check that never ends");
		const loop = startLoop(fx);
		await waitFor(fx, "the check at X", () => fx.lines("checks.log").includes("x"));
		const yCheck = "log y";
		fx.checks.set(yCheck, () => { log("y"); return 0; });
		writeFileSync(join(fx.repo, ".roundhouse/config.json"), JSON.stringify({ check: yCheck }));
		const y = await commit(fx, "move main");
		loop.p.kill("SIGUSR2"); // stands in for the 60 s tick
		const state = await verdict(fx, y);
		expect(state.results[y].status).toBe("ok");
		expect(state.results[x]).toBeUndefined();
		await waitFor(fx, "X's check to be stopped", () => fx.r.order.includes("term-main check"));
		expect(loop.out).toContain(`checking main at ${x.slice(0, 8)} stopped because main is now ${y.slice(0, 8)}`);
		return { fx, loop, x, y };
	};

	test("a main check on a commit main has left is stopped, records nothing, and the check runs at the new tip", async () => {
		const { fx } = await supersededCheck();
		expect(fx.lines("checks.log")).toEqual(["x", "y"]);
	}, 60_000);

	// roundhouse merge's own check (verify --main in the session's worktree) records a pass that verify shares by SHA
	// across worktrees: the loop's main check must not take it.
	test("a pass roundhouse merge recorded doesn't stand in for the check: it runs again, in the pristine .main-check, and the output doesn't say merge ran it", async () => {
		const fx = await fixture();
		const log = fx.f("where.log");
		const check = "log the folder it runs in";
		fx.checks.set(check, ({ cwd }) => { appendFileSync(log, `${basename(cwd)}\n`); return 0; });
		writeFileSync(join(fx.repo, ".roundhouse/config.json"), JSON.stringify({ check }));
		const sha = await commit(fx, "a check that logs where it ran");
		expect((await cli(fx, ["verify", "--main", "--for", "merge feat"])).code).toBe(0);
		expect(fx.lines("where.log")).toEqual([basename(fx.repo)]);
		const loop = startLoop(fx);
		expect((await verdict(fx, sha)).results[sha].status).toBe("ok");
		expect(fx.lines("where.log")).toEqual([basename(fx.repo), ".main-check"]);
		expect(loop.out).toContain(`checking main at ${sha.slice(0, 8)}…`);
		expect(loop.out).not.toContain("roundhouse merge ran it");
	}, 60_000);

	test("a SHA that passes only with a session worktree's ignored state is recorded as failing on main, and a repair issue is filed", async () => {
		const fx = await fixture();
		const check = "test -e node_modules";
		writeFileSync(join(fx.repo, ".gitignore"), "node_modules\n");
		writeFileSync(join(fx.repo, ".roundhouse/config.json"), JSON.stringify({ check }));
		const sha = await commit(fx, "a check that needs ignored state");
		const wt = join(fx.repo, ".worktrees/feat"); // a session's worktree, inside the folder the main check's clone leaves out
		await gitIn(fx, "worktree", "add", "-q", "--detach", wt, "main");
		writeFileSync(join(wt, "node_modules"), ""); // its ignored file: git status is clean, the main checkout (the clone's source) lacks it
		expect(fx.runCheck({ command: check, cwd: wt })).toBe(0);
		expect(await gitIn(fx, "-C", wt, "status", "--porcelain", "--untracked-files=all")).toBe("");
		expect((await cli(fx, ["verify", "--main", "--for", "merge feat"], 15_000, wt)).code).toBe(0); // the pass merge records
		startLoop(fx);
		const state = await verdict(fx, sha);
		expect(state.results[sha].status).toBe("fail");
		expect(state.broken).toMatchObject({ sha, check });
		await waitFor(fx, "the repair issue", () => fx.count("kata.log", /^create .*test -e node_modules/) >= 1);
	}, 60_000);

	test("a check that fails at a commit main has since left files nothing and doesn't narrow admission", async () => {
		const fx = await fixture();
		const ySha = fx.f("y.sha");
		const check = "move main to y.sha, then exit 1";
		fx.checks.set(check, ({ cwd }) => { fx.model.git(["update-ref", "refs/heads/main", readFileSync(ySha, "utf8")], cwd); return 1; });
		writeFileSync(join(fx.repo, ".roundhouse/config.json"), JSON.stringify({ check }));
		const x = await commit(fx, "a check that moves main, then fails");
		writeFileSync(join(fx.repo, ".roundhouse/config.json"), JSON.stringify({ check: "exit 0" }));
		const y = await commit(fx, "the next commit");
		writeFileSync(ySha, y);
		await gitIn(fx, "reset", "-q", "--hard", x);
		const loop = startLoop(fx);
		const state = await verdict(fx, y);
		expect(state.results[y].status).toBe("ok");
		expect(state.results[x]).toBeUndefined();
		expect(state.broken).toBeNull();
		expect(state.repair).toBeNull();
		expect(loop.out).toContain(`the check at ${x.slice(0, 8)} ended fail, but main is now ${y.slice(0, 8)}: not recorded`);
		await waitFor(fx, "g1 to be claimed", () => fx.count("kata.log", /\bclaim g1\b/) > 0);
		expect(fx.count("kata.log", /^(create|reopen) /)).toBe(0);
	}, 60_000);

	// Main failed at X and repair issue fix0 was filed; main is now Y, which passes.
	const earlierRepair = async (fix0) => {
		const fx = await fixture();
		const x = await gitIn(fx, "rev-parse", "main");
		await gitIn(fx, "commit", "-q", "--allow-empty", "-m", "fix main");
		const y = await gitIn(fx, "rev-parse", "main");
		const kata = join(fx.dir, "fake/kata.json"), s = JSON.parse(readFileSync(kata, "utf8"));
		// blocked keeps admission from launching it before the check ends
		s.issues.fix0 = { short_id: "fix0", title: "Fix main", status: "open", labels: ["harness"], owner: null, priority: 0, created_at: "2026-01-01T00:00:00Z", metadata: { "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human" }, ...fix0 };
		writeFileSync(kata, JSON.stringify(s));
		mkdirSync(fx.state, { recursive: true });
		writeFileSync(join(fx.state, "checks.json"), JSON.stringify({ results: { [x]: { status: "fail", at: 1 } }, broken: { sha: x, at: 1, check: "exit 1" }, repair: { sha: x, issue: "fix0" } }));
		const loop = startLoop(fx);
		await verdict(fx, y);
		return { fx, loop, y, fix0: () => JSON.parse(readFileSync(kata, "utf8")).issues.fix0 };
	};

	test("an open repair issue for an earlier commit with no run on it is closed when main passes", async () => {
		const { fx, y, fix0 } = await earlierRepair({});
		await waitFor(fx, "fix0 to be closed", () => fix0().status === "closed");
		const close = fx.lines("kata.log").find((l) => /\bclose fix0 /.test(l));
		expect(close).toContain("--done");
		expect(close).toContain(`Main passes the check at ${y.slice(0, 12)}`);
		expect(close).toContain(`--commit ${y}`);
	}, 60_000);

	test("an open repair issue for an earlier commit with a session on it stays open and is told main passes", async () => {
		const { fx, y, fix0 } = await earlierRepair({ owner: "generator" });
		await waitFor(fx, "the comment on fix0", () => fix0().comments?.some((c) => c.body.includes(`Main now passes the check at ${y.slice(0, 12)}`)));
		expect(fix0().status).toBe("open");
		expect(fx.count("kata.log", /\bclose fix0\b/)).toBe(0);
	}, 60_000);
});


// ── publish "merge-request": local main follows the remote's, and CI is main's check ──────────────────
describe("publish pr: main", () => {
	const URL = "https://github.com/o/r.git";
	// limits.infra: the fake agent of a launched g1 ends at once (exit 99), which a default loop drains on after three
	const fixture = async (config = {}) => { const fx = await harnessFixture({ publish: "merge-request", limits: { infra: 1000 }, ...config }); fx.r.remote("origin", URL); return fx; };
	// kata's create answers fix1 (test/support/fake-loop-kata.js); blocked keeps admission from launching it
	const seedRepair = (fx) => setKata(fx, (s) => { s.issues.fix1 = { short_id: "fix1", title: "Fix main", status: "open", labels: ["harness"], owner: null, priority: 0, created_at: "2026-01-01T00:00:00Z", metadata: { "intake.done": "exempt", "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human" } }; });
	const mainOf = (fx) => gitIn(fx, "rev-parse", "main");
	const remoteAt = (fx, sha) => fx.r.remoteBranch("origin", "main", sha);
	// a commit GitHub's main has that local main lacks (a pull request merged on the remote, by anyone)
	const mergedOnRemote = (fx, parent, c) => {
		const sha = c.repeat(40);
		fx.r.commits.set(sha, { parent, message: "Merge pull request #9", files: fx.r.files(parent) });
		remoteAt(fx, sha);
		return sha;
	};
	// gh as GitHub answers the CI query: w.reply(sha) is what the commit's statusCheckRollup says; every call is logged
	const run = (nodes, state) => ({ nodes, state });
	const ciWorld = (fx) => {
		const w = { reply: () => run([], "SUCCESS") };
		fx.programs.set("gh", (args) => {
			appendFileSync(fx.f("gh.log"), `${args.join(" ")}\n`);
			const sha = args.find((a) => a.startsWith("expr="))?.slice(5), r = w.reply(sha);
			const out = { data: { repository: { object: { oid: sha, statusCheckRollup: r && { state: r.state, contexts: { nodes: r.nodes } } } } } };
			return { code: 0, out: JSON.stringify(out), err: "", signal: null, timedOut: false };
		});
		w.reads = (sha) => fx.lines("gh.log").filter((l) => l.startsWith("api graphql") && l.includes(` expr=${sha} `)).length;
		return w;
	};
	const red = () => run([
		{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://ci.example/1" },
		{ __typename: "StatusContext", context: "lint", state: "ERROR", targetUrl: "https://ci.example/2" },
		{ __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "SUCCESS" },
	], "FAILURE");
	const kataIssue = (fx, id) => JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues[id];
	const stopped = async (fx, loop) => { loop.stop(); fx.release(); expect(await exited(fx, loop, "the loop to exit")).toBe(0); };

	test("a commit merged on the remote is on local main within one round, and the worktree g1 gets starts from it", async () => {
		const fx = await fixture();
		ciWorld(fx);
		const was = await mainOf(fx);
		remoteAt(fx, was);
		const m = mergedOnRemote(fx, was, "e");
		const loop = startLoop(fx);
		await waitFor(fx, "main fast-forwarded", async () => (await mainOf(fx)) === m);
		await waitFor(fx, "g1's worktree", () => existsSync(join(fx.repo, ".worktrees/g1")));
		expect(await gitIn(fx, "-C", join(fx.repo, ".worktrees/g1"), "rev-parse", "HEAD")).toBe(m);
		expect(loop.out).toContain(`main fast-forwarded to origin's ${m.slice(0, 8)} (was ${was.slice(0, 8)})`);
		await stopped(fx, loop);
	}, 60_000);

	test("main with commits the remote lacks is left alone and said once, however many rounds pass", async () => {
		const fx = await fixture();
		ciWorld(fx);
		const behind = await mainOf(fx);
		remoteAt(fx, behind);
		await gitIn(fx, "commit", "-q", "--allow-empty", "-m", "local only");
		const ahead = await mainOf(fx);
		const loop = startLoop(fx);
		await waitFor(fx, "the notice", () => feed(fx).some((e) => e.level === "alert"));
		await fx.assertQuiet(4, "a second notice", () => feed(fx).filter((e) => e.level === "alert").length === 1);
		expect(feed(fx).find((e) => e.level === "alert").text).toContain(`main (${ahead.slice(0, 8)}) has commits origin's main (${behind.slice(0, 8)}) lacks`);
		expect(await mainOf(fx)).toBe(ahead);
		await stopped(fx, loop);
	}, 60_000);

	test("a red CI run on main files one repair issue with the failing checks and their links, and it closes when CI passes on the next commit", async () => {
		const fx = await fixture();
		const w = ciWorld(fx);
		seedRepair(fx);
		const x = await mainOf(fx);
		remoteAt(fx, x);
		w.reply = (sha) => (sha === x ? red() : run([{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }], "SUCCESS"));
		const loop = startLoop(fx);
		await waitFor(fx, "the repair issue", () => checksFile(fx)?.repair?.issue === "fix1");
		expect(checksFile(fx)).toMatchObject({ results: { [x]: { status: "fail" } }, broken: { sha: x, check: "CI on GitHub" } });
		const body = fx.lines("kata.log").join("\n").match(/\bcreate .* --body ([\s\S]*?) --idempotency-key /)[1];
		expect(body).toContain("Failing checks:\n- test: https://ci.example/1\n- lint: https://ci.example/2\n");
		expect(body).not.toContain("build");
		await fx.rounds("main", 3); // CI is read again while main is red, and files nothing more
		expect(w.reads(x)).toBeGreaterThan(1);
		expect(fx.count("kata.log", /^(create|comment|reopen) /)).toBe(1);
		expect(fx.count("kata.log", /\bclaim g1\b/)).toBe(0); // admission narrowed to the repair issue
		expect(loop.out).not.toContain("checking main at"); // the local check's line
		expect(existsSync(join(fx.repo, ".worktrees/.main-check"))).toBe(false); // no local check ran

		const y = mergedOnRemote(fx, x, "d"); // the fix merged on GitHub, and CI passes on it
		await waitFor(fx, "fix1 closed", () => kataIssue(fx, "fix1").status === "closed");
		expect(await mainOf(fx)).toBe(y);
		expect(checksFile(fx)).toMatchObject({ results: { [y]: { status: "ok" } }, broken: null, repair: null });
		expect(fx.lines("kata.log").find((l) => /\bclose fix1 /.test(l))).toContain(`--commit ${y}`);
		await waitFor(fx, "g1 to be claimed", () => fx.count("kata.log", /\bclaim g1\b/) > 0);
		expect(fx.count("kata.log", /^create /)).toBe(1);
		await stopped(fx, loop);
	}, 120_000);

	test("a red CI run that passes on a rerun of the same commit closes its repair issue", async () => {
		const fx = await fixture();
		const w = ciWorld(fx);
		seedRepair(fx);
		const x = await mainOf(fx);
		remoteAt(fx, x);
		w.reply = () => red();
		const loop = startLoop(fx);
		await waitFor(fx, "the repair issue", () => checksFile(fx)?.repair?.issue === "fix1");
		w.reply = () => run([{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }], "SUCCESS");
		await waitFor(fx, "fix1 closed", () => kataIssue(fx, "fix1").status === "closed");
		expect(checksFile(fx)).toMatchObject({ results: { [x]: { status: "ok" } }, broken: null });
		await stopped(fx, loop);
	}, 60_000);

	test("CI still running waits: nothing recorded or filed, no local check, and the pass is recorded once it's green", async () => {
		const fx = await fixture();
		const w = ciWorld(fx);
		const x = await mainOf(fx);
		remoteAt(fx, x);
		w.reply = () => run([{ __typename: "CheckRun", name: "test", status: "IN_PROGRESS", conclusion: "" }], "PENDING");
		const loop = startLoop(fx);
		await waitFor(fx, "CI read twice", () => w.reads(x) >= 2);
		expect(checksFile(fx)?.results?.[x]).toBeUndefined();
		expect(fx.count("kata.log", /^(create|reopen) /)).toBe(0);
		expect(existsSync(join(fx.repo, ".worktrees/.main-check"))).toBe(false);
		expect(loop.out).toContain(`CI on main at ${x.slice(0, 8)} is still running`);
		w.reply = () => run([{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }], "SUCCESS");
		await waitFor(fx, "the pass", () => checksFile(fx)?.results?.[x]?.status === "ok");
		expect(loop.out).toContain(`CI passes on main at ${x.slice(0, 8)}`);
		await stopped(fx, loop);
	}, 60_000);

	test("no CI status at all on main is unknown, not red: no repair issue, admission open, read again after 5 minutes", async () => {
		const fx = await fixture();
		const w = ciWorld(fx);
		const x = await mainOf(fx);
		remoteAt(fx, x);
		w.reply = () => null; // GitHub has the commit and no check run or status for it
		const loop = startLoop(fx);
		await waitFor(fx, "unknown recorded", () => checksFile(fx)?.results?.[x]?.status === "unknown");
		expect(checksFile(fx).broken).toBeNull();
		expect(loop.out).toContain(`GitHub reports no CI status for main at ${x.slice(0, 8)}`);
		await waitFor(fx, "g1 to be claimed", () => fx.count("kata.log", /\bclaim g1\b/) > 0);
		const reads = w.reads(x), from = fx.clock.now();
		w.reply = () => run([{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }], "SUCCESS");
		await waitFor(fx, "the pass after the backoff", () => checksFile(fx)?.results?.[x]?.status === "ok");
		expect(fx.clock.now() - from).toBeGreaterThan(4 * 60_000);
		expect(w.reads(x)).toBe(reads + 1);
		expect(fx.count("kata.log", /^(create|reopen) /)).toBe(0);
		await stopped(fx, loop);
	}, 60_000);
});


// ── published work: an issue whose branch main has, published by roundhouse merge, gets no evaluator ──
describe("published", () => {
	const published = async (fx, children) => {
		const sha = await gitIn(fx, "rev-parse", "main");
		await gitIn(fx, "branch", "roundhouse/g1", sha); // all of it in main, as after a publish (or a fast-forward to main)
		mkdirSync(join(fx.state, "published"), { recursive: true });
		writeFileSync(join(fx.state, `published/${sha}.json`), JSON.stringify({ sha, branch: "roundhouse/g1", at: "2026-01-02T00:00:00Z", remote: "origin", push: "disabled" }));
		setKata(fx, (s) => Object.assign(s.issues.g1, { labels: [], metadata: { "work.status": "review", "work.branch": "roundhouse/g1" }, children }));
		return sha;
	};

	test("with every acceptance entry closed it's closed with the published commit, no evaluator launched", async () => {
		const fx = await fixture();
		const sha = await published(fx, [{ short_id: "a1", status: "closed" }]);
		const loop = startLoop(fx);
		await waitFor(fx, "g1 closed and released", () => fx.issue().status === "closed" && fx.issue().owner === null);
		await waitFor(fx, "the reason in the loop's output", () => loop.out.includes(`roundhouse/g1 is in main, published at ${sha.slice(0, 8)} (2026-01-02T00:00:00Z): closed without another evaluator`));
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.lines("kata.log").find((l) => l.startsWith("close g1"))).toStartWith(`close g1 --done --commit ${sha} -m roundhouse: roundhouse/g1 is in main`);
		expect(fx.count("tern.log", /^tern new /)).toBe(0);
		expect(fx.issue()).toMatchObject({ status: "closed", owner: null }); // closed and released: what publishing decides
	}, 60_000);

	test("with an acceptance entry open it asks you, naming it, launches no evaluator, and keeps the review cause through the hold and your reply", async () => {
		const fx = await fixture();
		await published(fx, [{ short_id: "a1", status: "closed" }, { short_id: "a2", status: "open" }]);
		const loop = startLoop(fx);
		await waitFor(fx, "the escalation", () => fx.issue().metadata["work.status"] === "blocked" && fx.issue().owner === null);
		expect(fx.issue().comments.at(-1).body).toContain("roundhouse/g1 is in main, published at");
		expect(fx.issue().comments.at(-1).body).toContain("but acceptance a2 is still open. No evaluator is launched to re-verify a commit main already has.");
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.count("tern.log", /^tern new /)).toBe(0);
		expect(fx.issue()).toMatchObject({ status: "open", metadata: { "work.status": "blocked", "work.status_before": "rejected", "work.status_reason": "review", "work.attention": "needs-human" } });
		expect((await cli(fx, ["reply", "g1", "-m", "a2 still needs the second window."])).code).toBe(0);
		expect(fx.issue().metadata).toMatchObject({ "work.status": "rejected", "work.status_reason": "review", "work.attention": "ok" }); // the generator's next attempt is Revising
	}, 60_000);

	// g1's criteria a1 and a2, open, and the records a pass of sha by run eval-1 leaves (test/support/verification-fixture.js)
	const verified = (fx, sha) => setKata(fx, (s) => {
		s.issues.g1.uid = "uid-g1";
		for (const id of ["a1", "a2"]) s.issues[id] = { short_id: id, uid: `uid-${id}`, title: `Entry ${id}`, body: "", status: "open", labels: ["acceptance"], owner: null, parent: "g1", created_at: "2026-01-01T00:00:00Z", metadata: { "intake.done": "exempt" } };
		const rec = passRecords({ issue: s.issues.g1, children: [s.issues.a1, s.issues.a2] }, { candidate: sha });
		Object.assign(s.issues.g1.metadata, rec.issue);
		for (const [id, m] of Object.entries(rec.children)) Object.assign(s.issues[id].metadata, m);
	});

	test("a pass that still holds for the published commit recovers the closure: its criteria, then the issue, closed with the publication; a close that fails is finished on the next try, nothing published again", async () => {
		const fx = await fixture();
		const sha = await published(fx, undefined);
		verified(fx, sha);
		writeFileSync(fx.f("fail-close-a2"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "a1 closed and a2's close refused", () => fx.count("kata.log", /^close a2 /) >= 1 && JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues.a1.status === "closed");
		expect(JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues.g1.status).toBe("open");
		rmSync(fx.f("fail-close-a2"));
		await waitFor(fx, "g1 closed", () => fx.issue().status === "closed");
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.lines("kata.log").filter((l) => /^close a[12] /.test(l)).map((l) => l.split(" -m ")[0])).toEqual([`close a1 --done --commit ${sha}`, `close a2 --done --commit ${sha}`, `close a2 --done --commit ${sha}`]);
		expect(fx.lines("kata.log").find((l) => l.startsWith("close a1"))).toContain(`roundhouse: the evaluator's pass verified this at ${sha.slice(0, 12)}, and roundhouse/g1 is in main`);
		expect([JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues.a2.status, fx.count("tern.log", /^tern new /), existsSync(join(fx.state, "merge-queue"))]).toEqual(["closed", 0, false]);
	}, 60_000);

	test("a pass that no longer holds closes nothing: the issue is held, naming why", async () => {
		const fx = await fixture();
		const sha = await published(fx, undefined);
		verified(fx, sha);
		setKata(fx, (s) => { s.issues.a2.title = "Entry a2, reworded"; });
		const loop = startLoop(fx);
		await waitFor(fx, "the escalation", () => fx.issue().metadata["work.status"] === "blocked");
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.issue().comments.at(-1).body).toContain("but acceptance a1, a2 are still open; its verification doesn't vouch for it: criterion a2's round 1 can't support a pass: it reviewed an earlier version of the criterion.");
		expect(fx.count("kata.log", /^close /)).toBe(0);
	}, 60_000);
});


// ── pull requests: a publish "merge-request" project's submitted pull request, followed each round with gh ──
describe("pull requests", () => {
	const URL = "https://github.com/o/r/pull/7";
	const open = (over = {}) => ({ state: "OPEN", mergeable: "MERGEABLE", mergeStateStatus: "BLOCKED", reviewDecision: "", reviewRequests: [], statusCheckRollup: [{ __typename: "CheckRun", name: "test", status: "IN_PROGRESS", conclusion: "" }], mergeCommit: null, ...over });
	// g1's branch, one commit past main, that roundhouse merge submitted as pull request #7 (its record), g1 at work.status
	// `status`; `children` are acceptance entries under it. gh answers gh.view (a test changes it) and logs each call.
	const submitted = async (fx, status, { children = [], view = open(), autoMerge, epic } = {}) => {
		await gitIn(fx, "checkout", "-q", "-b", "roundhouse/g1");
		writeFileSync(join(fx.repo, "work.txt"), "work\n");
		await gitIn(fx, "commit", "-qam", "work");
		const sha = await gitIn(fx, "rev-parse", "HEAD");
		await gitIn(fx, "checkout", "-q", "main");
		fx.r.remote("origin", "https://github.com/o/r.git");
		mkdirSync(join(fx.state, "published"), { recursive: true });
		writeFileSync(join(fx.state, `published/${sha}.json`), JSON.stringify({ sha, branch: "roundhouse/g1", at: "2026-01-02T00:00:00Z", remote: "origin", push: "submitted", pr: { number: 7, url: URL, head: sha }, ...(autoMerge === undefined ? {} : { autoMerge }), ...(epic ? { epic } : {}) }));
		setKata(fx, (s) => {
			Object.assign(s.issues.g1, { labels: [], metadata: { "intake.done": "done", "work.branch": "roundhouse/g1", "work.status": status } });
			for (const id of children) s.issues[id] = { short_id: id, title: `Entry ${id}`, status: "open", labels: ["acceptance"], owner: null, parent: "g1", created_at: "2026-01-01T00:00:00Z", metadata: { "intake.done": "exempt" } };
		});
		const gh = { view };
		fx.programs.set("gh", (args) => { appendFileSync(fx.f("gh.log"), `${args.join(" ")}\n`); return gh.down ? { code: 1, out: "", err: "HTTP 502", signal: null, timedOut: false } : { code: 0, out: JSON.stringify(gh.view), err: "", signal: null, timedOut: false }; });
		return { sha, gh };
	};
	const record = (fx, sha) => JSON.parse(readFileSync(join(fx.state, `published/${sha}.json`), "utf8"));
	// GitHub merged it: a merge commit on the branch's head, which a fetch of origin's main brings
	const merged = (fx, sha, gh) => {
		const m = "f".repeat(40);
		fx.r.commits.set(m, { parent: sha, message: "Merge pull request #7", files: fx.r.files(sha) });
		fx.r.remoteBranch("origin", "main", m);
		gh.view = open({ state: "MERGED", mergeCommit: { oid: m } });
		return m;
	};
	const writes = (fx) => fx.lines("kata.log").filter((l) => /^(label|close|comment|meta|claim|reopen|unassign|edit|create) /.test(l));
	const countersOf = (fx) => { try { return JSON.parse(readFileSync(join(fx.state, "counters.json"), "utf8")); } catch { return {}; } };
	const statusMoves = (fx) => fx.lines("kata.log").filter((l) => l.startsWith("meta set g1 work.status "));

	test("a restarted loop follows a merging issue from kata and the records alone, and closes it once merged: main fast-forwarded, acceptance and issue closed with the pull request, worktree and branch removed", async () => {
		const fx = await fixture();
		const { sha, gh } = await submitted(fx, "approved", { children: ["a1"] });
		await gitIn(fx, "worktree", "add", "-q", "--detach", join(fx.repo, ".worktrees/g1"), "roundhouse/g1"); // the evaluator's, kept while open
		let loop = startLoop(fx);
		const s = await until(fx, "g1 shown following its pull request", (s) => s.merging?.[0]?.state === "checks running");
		expect(s.merging[0]).toMatchObject({ id: "g1", pr: { number: 7, url: URL } });
		expect(s.active).toEqual([]); // no slot
		loop.stop();
		expect(await exited(fx, loop, "the first loop to exit")).toBe(0);
		expect(fx.issue()).toMatchObject({ status: "open", metadata: { "work.status": "approved" } });

		const m = merged(fx, sha, gh);
		loop = startLoop(fx); // no run records: only kata's approved status and published/<sha>.json
		await waitFor(fx, "g1 closed", () => fx.issue().status === "closed");
		await waitFor(fx, "the landing in the feed", () => loop.out.includes("pull request #7 (https://github.com/o/r/pull/7) merged: main is at ffffffff and g1 is closed"));
		loop.stop();
		expect(await exited(fx, loop, "the second loop to exit")).toBe(0);
		expect(fx.lines("gh.log")[0]).toBe("pr view 7 --json state,mergeable,mergeStateStatus,reviewDecision,reviewRequests,statusCheckRollup,mergeCommit");
		expect(await gitIn(fx, "rev-parse", "main")).toBe(m);
		expect(fx.lines("kata.log").find((l) => l.startsWith("close a1"))).toStartWith(`close a1 --done --commit ${sha} --pr ${URL} -m roundhouse: the evaluator verified this at ${sha}`);
		expect(fx.lines("kata.log").find((l) => l.startsWith("close g1"))).toStartWith(`close g1 --done --commit ${sha} --pr ${URL} -m roundhouse: pull request #7 (${URL}) merged roundhouse/g1`);
		expect(fx.issue().metadata["work.status"]).toBe("approved"); // closed keeps approved
		expect(fx.issue().labels).toEqual([]);
		expect(existsSync(join(fx.repo, ".worktrees/g1"))).toBe(false);
		expect(fx.r.refs.has("roundhouse/g1")).toBe(false);
		expect(record(fx, sha)).toMatchObject({ push: "merged", merged: m });
		expect(fx.count("tern.log", /^tern new /)).toBe(0);
	}, 60_000);

	test("a pass gone stale while its pull request waits is flagged once; merged anyway, main takes it and the issue is held, nothing closed as verified", async () => {
		const fx = await fixture();
		const { sha, gh } = await submitted(fx, "approved", { children: ["a1"] });
		setKata(fx, (s) => {
			s.issues.g1.uid = "uid-g1";
			s.issues.a1.uid = "uid-a1";
			const rec = passRecords({ issue: s.issues.g1, children: [s.issues.a1] }, { candidate: sha });
			Object.assign(s.issues.g1.metadata, rec.issue);
			Object.assign(s.issues.a1.metadata, rec.children.a1);
			s.issues.a1.title = "Entry a1, reworded"; // a person changed the requirement after the pass
		});
		const loop = startLoop(fx);
		await waitFor(fx, "the stale flag", () => record(fx, sha).stale);
		expect(record(fx, sha).stale).toBe("criterion a1's round 1 can't support a pass: it reviewed an earlier version of the criterion");
		expect(fx.issue().comments.at(-1).body).toStartWith(`roundhouse: g1's approval of pull request #7 (${URL}) is stale:`);
		const m = merged(fx, sha, gh);
		await waitFor(fx, "g1 held", () => fx.issue().metadata["work.status"] === "blocked");
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(await gitIn(fx, "rev-parse", "main")).toBe(m);
		expect(record(fx, sha)).toMatchObject({ push: "merged", merged: m, outcome: "stale" });
		expect(fx.count("kata.log", /^close /)).toBe(0);
		expect(fx.count("kata.log", /^comment g1 .*is stale:/)).toBe(1);
		expect(fx.issue()).toMatchObject({ status: "open", metadata: { "work.attention": "needs-human" } });
		expect(fx.issue().comments.at(-1).body).toContain("but its approval was stale: criterion a1's round 1 can't support a pass");
	}, 60_000);

	test("a pull request merged while a plan task is open: the criteria close, the task stays open and the issue is held, never closed or merged again", async () => {
		const fx = await fixture();
		const { sha, gh } = await submitted(fx, "approved", { children: ["a1"] });
		setKata(fx, (s) => { // a person reopened the generator's step after the pass
			s.issues.t1 = { short_id: "t1", title: "Redeem atomically", status: "open", labels: ["task"], owner: null, parent: "g1", created_at: "2026-01-01T00:00:00Z", metadata: { "roundhouse.kind": "task", "roundhouse.role": "generator", "roundhouse.version": "1" } };
		});
		const m = merged(fx, sha, gh);
		let loop = startLoop(fx);
		await waitFor(fx, "g1 held", () => fx.issue().metadata["work.status"] === "blocked");
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(await gitIn(fx, "rev-parse", "main")).toBe(m);
		expect(record(fx, sha)).toMatchObject({ push: "merged", merged: m, outcome: "held" });
		expect(fx.lines("kata.log").filter((l) => l.startsWith("close ")).map((l) => l.split(" ")[1])).toEqual(["a1"]);
		expect(fx.issue()).toMatchObject({ status: "open", metadata: { "work.attention": "needs-human" } });
		expect(fx.issue().comments.at(-1).body).toContain(`merged roundhouse/g1 at ${sha} into main (${m.slice(0, 12)}), but t1 is still open, so g1 can't close. Nothing else is closed for it`);
		expect(fx.count("gh.log", /^pr merge/)).toBe(0);
	}, 60_000);

	test("a merged pull request whose branch moved on after it was submitted keeps the branch: git branch -d refuses what main lacks", async () => {
		const fx = await fixture();
		const { sha, gh } = await submitted(fx, "approved");
		await gitIn(fx, "checkout", "-q", "roundhouse/g1");
		writeFileSync(join(fx.repo, "later.txt"), "later\n");
		await gitIn(fx, "commit", "-qam", "pushed after the pull request was submitted");
		const later = await gitIn(fx, "rev-parse", "HEAD");
		await gitIn(fx, "checkout", "-q", "main");
		merged(fx, sha, gh);
		const loop = startLoop(fx);
		await waitFor(fx, "the landing in the feed", () => loop.out.includes("merged: main is at ffffffff and g1 is closed"));
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.issue().status).toBe("closed");
		expect(loop.out).not.toContain("deleted roundhouse/g1");
		expect(fx.r.refs.get("roundhouse/g1")).toBe(later);
	}, 60_000);

	test("a merged pull request's landing attaches what the handoffs cite of .evidence/ before it removes the worktree; a landing that cites none runs no attachment command", async () => {
		const kept = async (cited) => {
			const fx = await fixture();
			const { sha, gh } = await submitted(fx, "approved");
			const wt = join(fx.repo, ".worktrees/g1");
			await gitIn(fx, "worktree", "add", "-q", "--detach", wt, "roundhouse/g1");
			mkdirSync(join(wt, ".evidence/g1/narrow"), { recursive: true });
			for (const [p, text] of Object.entries({ "run.txt": "5 passed\n", "narrow/list.png": "png bytes", "uncited.txt": "mine" })) writeFileSync(join(wt, ".evidence/g1", p), text);
			setKata(fx, (s) => { s.issues.g1.metadata["work.handoff"] = JSON.stringify({ commit: sha, acceptance: [], evidence: cited, blocker: null }); });
			merged(fx, sha, gh);
			const loop = startLoop(fx);
			await waitFor(fx, "the landing in the feed", () => loop.out.includes("merged: main is at ffffffff and g1 is closed"));
			loop.stop();
			expect(await exited(fx, loop, "the loop to exit")).toBe(0);
			expect(existsSync(wt)).toBe(false);
			return fx;
		};
		const fx = await kept([".evidence/g1/run.txt", ".evidence/g1/narrow/list.png", "ran the tests"]);
		expect(fx.lines("kata.log").filter((l) => l.startsWith("docbank attachments add"))).toEqual([expect.stringMatching(/^docbank attachments add g1 \S+\/narrow-list\.png \S+\/run\.txt --reuse-existing --json$/)]);
		const made = Object.entries(fx.issue().metadata).filter(([k]) => k.startsWith("attachment.")).map(([k, v]) => ({ id: k.slice(11), ...v }));
		expect(made.map((a) => [a.name, a.size]).sort()).toEqual([["narrow-list.png", 9], ["run.txt", 9]]);
		expect(JSON.parse(fx.issue().metadata["evidence.attachments"]).sort()).toEqual(made.map((a) => a.id).sort());
		const none = await kept(["ran the tests"]);
		expect(none.lines("kata.log").filter((l) => l.includes("docbank"))).toEqual([]);
	}, 90_000);

	test("a pull request waiting for approval for hours holds no slot, files nothing and notifies once; approved and merged, it closes on the next round", async () => {
		const fx = await fixture({ notify: NOTIFY_LOG });
		const { sha, gh } = await submitted(fx, "approved", { view: open({ reviewDecision: "REVIEW_REQUIRED", reviewRequests: [{ __typename: "User", login: "alice" }], statusCheckRollup: [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }] }) });
		const loop = startLoop(fx);
		const s = await until(fx, "g1 waiting for review", (s) => s.merging?.[0]?.state === "waiting for review");
		expect(s.merging[0]).toMatchObject({ id: "g1", pr: { number: 7, url: URL }, approvers: ["alice"] });
		expect(s.active).toEqual([]);
		expect(s.idle).toMatchObject({ slots: 1 });
		expect(await toasts(fx)).toContain("info repo: Issue one waits for review");
		const before = writes(fx).length, reviewed = () => fx.lines("hook.log").filter((l) => l.includes("waits for review")).length;
		await fx.assertQuiet(120, "a kata write or a second review notice", () => writes(fx).length === before && reviewed() <= 1);
		expect(reviewed()).toBe(1);
		expect(fx.issue()).toMatchObject({ status: "open", metadata: { "work.status": "approved" } });
		expect(fx.count("tern.log", /^tern new /)).toBe(0);

		merged(fx, sha, gh); // approved, and auto-merge merged it
		const from = fx.clock.now();
		await waitFor(fx, "g1 closed", () => fx.issue().status === "closed");
		expect(fx.clock.now() - from).toBeLessThanOrEqual(60_000); // the next round
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 120_000);

	test("a team-reviewed request (autoMerge false) waits for approval, then for a person to merge it, holding no slot; the approval alone closes nothing, and the merge closes it once", async () => {
		const fx = await fixture({ notify: NOTIFY_LOG });
		const passed = [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }];
		const { sha, gh } = await submitted(fx, "approved", { autoMerge: false, view: open({ reviewDecision: "REVIEW_REQUIRED", reviewRequests: [{ __typename: "Team", slug: "web" }], statusCheckRollup: passed }) });
		const loop = startLoop(fx);
		expect((await until(fx, "g1 waiting for approval", (s) => s.merging?.[0]?.state === "waiting for review")).merging[0]).toMatchObject({ wait: "approval", approvers: ["team web"] });
		await waitFor(fx, "the approval notice", () => fx.lines("hook.log").some((l) => l.includes("g1 waits for review") && l.includes("can approve it, and then someone merges it")));

		gh.view = open({ reviewDecision: "APPROVED", mergeStateStatus: "CLEAN", statusCheckRollup: passed }); // approved; nobody merged it
		const s = await until(fx, "g1 waiting for a merge", (s) => s.merging?.[0]?.state === "waiting for someone to merge it");
		expect(s.merging[0]).toMatchObject({ wait: "merge" });
		expect(s.active).toEqual([]);
		await waitFor(fx, "the merge notice", () => fx.lines("hook.log").some((l) => l.includes("g1 waits for someone to merge it")));
		const before = writes(fx).length;
		await fx.assertQuiet(120, "a kata write or a second merge notice", () => writes(fx).length === before && fx.lines("hook.log").filter((l) => l.includes("merge it")).length === 1);
		expect(fx.issue()).toMatchObject({ status: "open", metadata: { "work.status": "approved" } });
		expect(record(fx, sha)).toMatchObject({ push: "submitted", notified: "merge" });
		expect(fx.count("tern.log", /^tern new /)).toBe(0);

		merged(fx, sha, gh); // a person merged it
		await waitFor(fx, "g1 closed", () => fx.issue().status === "closed");
		await fx.assertQuiet(60, "a second close", () => fx.lines("kata.log").filter((l) => l.startsWith("close g1")).length === 1);
		expect(record(fx, sha)).toMatchObject({ push: "merged" });
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 120_000);

	// A round that can't read the request claims no wait on a person (Unknown), raises nothing new, and its recovery
	// shows the wait again without repeating its toast or its notice: an approval wait, then a manual merge wait.
	test("a request the loop can't read reads Unknown, not its last wait, and recovering repeats no toast or notice, waiting for approval and for a merge", async () => {
		const fx = await fixture({ notify: NOTIFY_LOG });
		const passed = [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }];
		const { gh } = await submitted(fx, "approved", { autoMerge: false, view: open({ reviewDecision: "REVIEW_REQUIRED", statusCheckRollup: passed }) });
		const tower = async (seen) => JSON.parse((await cli(fx, ["tower", "--project", fx.repo, "--seen", JSON.stringify(seen)])).out);
		const activity = (v) => Object.values(v.shellIssues)[0].rows.find((r) => r.issue === "g1").activity?.label;
		const notices = () => fx.lines("hook.log").filter((l) => l.includes("g1 waits for")).length;
		const loop = startLoop(fx);
		await until(fx, "g1 waiting for approval", (s) => s.merging?.[0]?.state === "waiting for review");
		let v = await tower({});
		expect(activity(v)).toBe("Awaiting approval");
		for (const [wait, label, next] of [["approval", "Awaiting approval", open({ reviewDecision: "APPROVED", mergeStateStatus: "CLEAN", statusCheckRollup: passed })], ["merge", "Awaiting merge", null]]) {
			const told = notices();
			gh.down = true;
			await until(fx, `g1 not followed (${wait})`, (s) => s.merging?.[0]?.state?.startsWith("not followed"));
			v = await tower(v.seen);
			expect([activity(v), v.toast]).toEqual(["Unknown", null]);
			gh.down = false;
			await until(fx, `g1 followed again (${wait})`, (s) => s.merging?.[0]?.wait === wait && !s.merging[0].state.startsWith("not followed"));
			v = await tower(v.seen);
			expect([activity(v), v.toast, notices()]).toEqual([label, null, told]);
			if (!next) break;
			gh.view = next; // approved; nobody merged it
			await until(fx, "g1 waiting for a merge", (s) => s.merging?.[0]?.wait === "merge");
			v = await tower(v.seen);
			expect([activity(v), v.toast?.text]).toEqual(["Awaiting merge", "repo: Issue one waits for someone to merge it"]);
		}
		expect(fx.issue().metadata["work.status"]).toBe("approved"); // no hold
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 120_000);

	test("failed checks send it back for work with each check's name and link and count a failed round toward limits.rounds", async () => {
		const fx = await fixture({ limits: { rounds: 1 } });
		const { sha } = await submitted(fx, "approved", { view: open({ statusCheckRollup: [
			{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://ci.example/1" },
			{ __typename: "StatusContext", context: "lint", state: "ERROR", targetUrl: "https://ci.example/2" },
			{ __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "SUCCESS" },
		] }) });
		const loop = startLoop(fx);
		await waitFor(fx, "g1 back for work", () => (fx.issue().comments ?? []).some((c) => c.body.includes("its checks failed")));
		const back = fx.issue().comments.find((c) => c.body.includes("its checks failed")).body;
		expect(back).toContain("- test: https://ci.example/1\n- lint: https://ci.example/2\n");
		expect(back).not.toContain("build");
		expect(back).toContain("This counts as a failed round (limits.rounds).");
		expect(countersOf(fx).rounds.g1).toBe(1);
		// one round is limits.rounds here: the generator isn't launched again, you are asked
		await waitFor(fx, "the escalation", () => fx.issue().metadata["work.status"] === "blocked");
		expect(fx.issue().comments.at(-1).body).toContain("1 evaluation rounds sent g1 back for work");
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		// held for the round limit, and still carrying why it was sent back: a failed check, to fix once you answer
		expect(fx.issue().metadata).toMatchObject({ "work.status": "blocked", "work.status_before": "rejected", "work.attention": "needs-human", "work.status_reason": "retry_limit", "work.status_before_reason": "verification" });
		expect(record(fx, sha)).toMatchObject({ push: "returned", outcome: "failed" });
		expect(fx.count("tern.log", /^tern new /)).toBe(0);
	}, 60_000);

	test("a conflict sends it back to be rebased, not counted as a failed round", async () => {
		const fx = await fixture({ limits: { rounds: 1 } });
		const { sha } = await submitted(fx, "approved", { view: open({ mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" }) });
		const loop = startLoop(fx);
		await waitFor(fx, "g1 back for work", () => (fx.issue().comments ?? []).some((c) => c.body.includes("it conflicts with main")));
		expect(fx.issue().comments.at(-1).body).toContain(`can't merge: it conflicts with main. Rebase roundhouse/g1 onto main`);
		expect(fx.issue().comments.at(-1).body).toContain("This isn't a failed round.");
		// with limits.rounds 1 the generator still runs: the round wasn't counted
		await waitFor(fx, "a generator for g1", () => fx.count("tern.log", /^tern new /) === 1);
		expect(countersOf(fx).rounds?.g1).toBeUndefined();
		// the cause rides into the attempt that takes it again: the issue reads Rebasing, the run record and its log line say conflict
		expect(fx.issue().metadata).toMatchObject({ "work.status": "building", "work.status_before": "rejected", "work.status_reason": "conflict" });
		expect(fx.records().map((f) => JSON.parse(readFileSync(join(fx.state, "runs", f), "utf8"))).map((r) => [r.id, r.cause])).toEqual([["g1", "conflict"]]);
		expect(record(fx, sha)).toMatchObject({ push: "returned", outcome: "conflict" });
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.jsonl().at(-1)).toMatchObject({ id: "g1", role: "generator", cause: "conflict" });
	}, 60_000);

	test("closed without merging asks you a plain question", async () => {
		const fx = await fixture();
		const { sha } = await submitted(fx, "approved", { view: open({ state: "CLOSED" }) });
		const loop = startLoop(fx);
		await waitFor(fx, "the question", () => fx.issue().metadata["work.status"] === "blocked" && fx.issue().metadata["work.attention"] === "needs-human");
		expect(fx.issue().comments.at(-1).body).toBe(`roundhouse: pull request #7 (${URL}) was closed without merging, so roundhouse/g1 isn't on main: should it be reworked and submitted again, or should g1 be closed?`);
		expect(fx.issue().metadata["work.status_before"]).toBe("ready");
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(record(fx, sha)).toMatchObject({ push: "returned", outcome: "closed" });
		expect(fx.count("tern.log", /^tern new /)).toBe(0);
	}, 60_000);

	test("an epic's request that conflicts or fails its checks is held for you, never sent to a generator: nobody builds an epic", async () => {
		for (const view of [open({ mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" }), open({ statusCheckRollup: [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "FAILURE" }] })]) {
			const fx = await fixture({ limits: { rounds: 1 } });
			const { sha } = await submitted(fx, "approved", { view, epic: "g1" });
			const loop = startLoop(fx);
			await waitFor(fx, "the hold", () => fx.issue().metadata["work.status"] === "blocked" && fx.issue().metadata["work.attention"] === "needs-human");
			expect(fx.issue().comments.at(-1).body).toStartWith(`roundhouse: pull request #7 (${URL}) for epic g1 can't merge: `);
			expect(fx.issue().metadata["work.status_before"]).toBe("ready");
			loop.stop();
			expect(await exited(fx, loop, "the loop to exit")).toBe(0);
			expect([record(fx, sha).push, countersOf(fx).rounds?.g1, fx.count("tern.log", /^tern new /)]).toEqual(["returned", undefined, 0]);
		}
	}, 120_000);

	test("an issue for review whose branch head was submitted goes to approved with no evaluator, and --dry-run says why", async () => {
		const fx = await fixture();
		await submitted(fx, "review");
		const dry = JSON.parse((await cli(fx, ["--dry-run", "--json"], 30_000)).out);
		expect(dry.launch).toEqual([]);
		expect(dry.skipped).toEqual([{ id: "g1", title: "Issue one", why: `roundhouse/g1 was submitted as pull request #7 (${URL}): the loop moves it to approved and follows it, without another evaluator` }]);
		const loop = startLoop(fx);
		await waitFor(fx, "g1 approved", () => fx.issue().metadata["work.status"] === "approved");
		await until(fx, "g1 on the board", (s) => s.merging?.[0]?.state === "checks running");
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.count("tern.log", /^tern new /)).toBe(0);
		const again = JSON.parse((await cli(fx, ["--dry-run", "--json"], 30_000)).out);
		expect(again.skipped).toEqual([{ id: "g1", title: "Issue one", why: expect.stringContaining(`approved: pull request #7 (${URL})`) }]);
	}, 60_000);

	// adopted and followed in one round: the follow reads the issue as the adoption left it (approved), so it goes back
	// in that round
	test("an adopted pull request that conflicts goes back for work in the same round", async () => {
		const fx = await fixture();
		await submitted(fx, "review", { view: open({ mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" }) });
		const loop = startLoop(fx);
		await waitFor(fx, "g1 back for work", () => fx.issue().metadata["work.status"] === "rejected");
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(statusMoves(fx)).toEqual(["meta set g1 work.status approved --if-value review", "meta set g1 work.status rejected --if-value approved"]);
		expect(loop.out).not.toContain("tried again next round");
	}, 60_000);

	test("an adopted pull request closed unmerged asks you in the same round", async () => {
		const fx = await fixture();
		await submitted(fx, "review", { view: open({ state: "CLOSED" }) });
		const loop = startLoop(fx);
		await waitFor(fx, "the question", () => fx.issue().metadata["work.status"] === "blocked");
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(statusMoves(fx)).toEqual(["meta set g1 work.status approved --if-value review", "meta set g1 work.status blocked --if-value approved"]);
		expect(fx.issue().metadata).toMatchObject({ "work.status_before": "ready", "work.attention": "needs-human" });
		expect(loop.out).not.toContain("tried again next round");
	}, 60_000);

	test("publish local: an evaluator still in roundhouse merge (approved, its claim held) across two rounds isn't followed as a pull request", async () => {
		const fx = await fixture();
		setKata(fx, (s) => { s.issues.g1.metadata["work.status"] = "review"; });
		writeFileSync(fx.f("linger-g1"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "g1's evaluator", () => existsSync(fx.f("omp-g1.started")) && fx.issue().owner === "evaluator");
		setKata(fx, (s) => { s.issues.g1.metadata["work.status"] = "approved"; }); // its handoff's pass, before its merge
		await fx.rounds("merging", 2);
		expect(loop.out).not.toContain("no submitted pull request");
		expect((await status(fx)).merging).toEqual([]);
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);
});


// ── after a landing: the open issues tied to the landed issue are checked once against what it delivered ──
// g1 is up for review on roundhouse/g1, a branch main already has but no publish record names, so its evaluator runs
// (evaluate-g1: it closes g1) and finalize finds the branch in main: g1 lands at main's commit. The fake omp answers the
// landing's model request with landing.answer (see ompPrint in test/support/loop-harness.js).
describe("after a landing", () => {
	const dep = (id, over) => ({ short_id: id, title: `Issue ${id}`, status: "open", labels: [], owner: null, priority: 3, created_at: "2026-01-02T00:00:00Z", metadata: { "intake.done": "done" }, body: `The plan for ${id}.`, ...over });
	const landing = async (fx, issues, change = () => {}) => {
		const sha = await gitIn(fx, "rev-parse", "main");
		await gitIn(fx, "branch", "roundhouse/g1", sha);
		setKata(fx, (s) => {
			Object.assign(s.issues.g1, { labels: [], body: "Rename the check to bun test/check.js.", metadata: { ...s.issues.g1.metadata, "work.status": "review", "work.branch": "roundhouse/g1" } });
			for (const i of issues) s.issues[i.short_id] = i;
			change(s);
		});
		writeFileSync(fx.f("evaluate-g1"), "close");
		return sha;
	};
	// each with a why unless the test gives its own (or none: why undefined)
	const answer = (fx, dependents) => writeFileSync(fx.f("landing.answer"), JSON.stringify({ dependents: dependents.map((d) => ({ why: "Nothing it names changed.", ...d })) }));
	// a write the landing check makes to a tied issue or its entry (admission's own meta set … ready isn't one)
	const touched = (fx, ids = "d[1-3]|da") => fx.count("kata.log", new RegExp(`^(edit|comment) (${ids})\\b|^meta set (${ids}) work\\.(attention|status blocked)`));
	// What each landing request gave the model: its <data> part.
	const asked = (fx) => fx.lines("landing.prompts").map((l) => { const p = JSON.parse(l); return JSON.parse(p.slice(p.indexOf("<data>\n") + 7, p.indexOf("</data>"))); });
	const kataIssue = (fx, id) => JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues[id];
	const fed = (loop, sha) => loop.out.split("\n").filter((l) => l.includes(`g1 landed at ${sha.slice(0, 8)}`));
	// g1's evaluator is let finish once it runs, the loop paused first so nothing else is admitted meanwhile.
	const land = async (fx, loop) => {
		await waitFor(fx, "g1's evaluator", () => fx.lines("omp-g1.argv").at(-1)?.endsWith("/roundhouse-next evaluator g1"));
		loop.handle.pause();
		fx.release("g1");
	};

	test("only the open issues tied to it are checked, once: not again on a later tick or by a restarted loop", async () => {
		const fx = await fixture();
		const mine = (id, over) => dep(id, { owner: "human", ...over }); // owned: no loop launches them
		// g1's commit and a later one naming only g12: the model gets g1's, with its stat
		writeFileSync(join(fx.repo, "check.txt"), "bun test/check.js\n");
		await gitIn(fx, "add", "-A");
		await gitIn(fx, "commit", "-q", "-m", "roundhouse#g1: rename the check", "-m", "Everywhere it is named.");
		writeFileSync(join(fx.repo, "other.txt"), "g12\n");
		await gitIn(fx, "add", "-A");
		await gitIn(fx, "commit", "-q", "-m", "roundhouse#g12: something else");
		const sha = await landing(fx, [
			mine("b1"), mine("r1", { related: ["g1"] }), mine("p0"), mine("s1", { parent: "p0" }), mine("n1", { body: "Use the command roundhouse#g1 sets." }),
			mine("e1"), mine("a9", { parent: "e1", labels: ["acceptance"], body: "As g1 left it." }), // an entry naming g1 ties its issue
			mine("ga", { parent: "g1", labels: ["acceptance"], body: "g1 does it." }), // g1's own entry
			mine("u1", { body: "Unrelated, though g12 is named." }), mine("c1", { status: "closed" }),
		], (s) => Object.assign(s.issues.g1, { blocks: [{ short_id: "b1" }, { short_id: "c1" }], related: ["r1"], parent: "p0" }));
		const tied = ["b1", "e1", "n1", "r1", "s1"];
		answer(fx, tied.map((id) => ({ id, verdict: "holds" })));
		const loop = startLoop(fx);
		await land(fx, loop);
		await waitFor(fx, "the landing's feed line", () => fed(loop, sha).length === 1);
		expect(fx.issue().status).toBe("closed");
		expect(fed(loop, sha)[0]).toEndWith(`g1 landed at ${sha.slice(0, 8)}: checked ${tied.join(", ")} · updated none`);
		expect(asked(fx)).toHaveLength(1);
		expect(fx.lines("landing.schemas")).toEqual([JSON.stringify(LANDING_SCHEMA)]); // structured, the same schema whatever is tied
		expect(asked(fx)[0].landed).toMatchObject({ id: "g1", commit: sha, body: "Rename the check to bun test/check.js." });
		expect(asked(fx)[0].landed.commits).toMatch(/^[0-9a-f]{7} roundhouse#g1: rename the check\nEverywhere it is named\.\n\n\n check\.txt \| 1 \+\n 1 file changed, 1 insertion\(\+\)$/);
		expect(asked(fx)[0].dependents.map((d) => d.id)).toEqual(tied);
		expect(asked(fx)[0].dependents.find((d) => d.id === "e1").acceptance).toEqual([{ id: "a9", title: "Issue a9", body: "As g1 left it." }]);
		expect(fx.count("kata.log", /^(edit|comment) /)).toBe(0); // every plan holds: no edit, no comment
		loop.handle.tick();
		await fx.rounds("landings");
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		const again = startLoop(fx);
		await fx.rounds("landings");
		again.stop();
		expect(await exited(fx, again, "the restarted loop to exit")).toBe(0);
		expect(asked(fx)).toHaveLength(1);
		expect(fed(again, sha)).toEqual([]);
		expect(Object.values(JSON.parse(readFileSync(join(fx.state, "landings.json"), "utf8")).landings)).toEqual([expect.objectContaining({ id: "g1", sha, state: "checked", tied })]);
	}, 60_000);

	test("an issue its commit names only in the Refs trailer, not the subject, has that commit given to the model", async () => {
		const fx = await fixture();
		writeFileSync(join(fx.repo, "check.txt"), "bun test/check.js\n");
		await gitIn(fx, "add", "-A");
		await gitIn(fx, "commit", "-q", "-m", "feat(check): rename the check", "-m", "Refs: roundhouse#g1");
		writeFileSync(join(fx.repo, "other.txt"), "g12\n");
		await gitIn(fx, "add", "-A");
		await gitIn(fx, "commit", "-q", "-m", "fix: something else", "-m", "Refs: roundhouse#g12");
		const sha = await landing(fx, [dep("b1", { owner: "human" })], (s) => Object.assign(s.issues.g1, { blocks: [{ short_id: "b1" }] }));
		answer(fx, [{ id: "b1", verdict: "holds" }]);
		const loop = startLoop(fx);
		await land(fx, loop);
		await waitFor(fx, "the landing's feed line", () => fed(loop, sha).length === 1);
		expect(asked(fx)[0].landed.commits).toMatch(/^[0-9a-f]{7} feat\(check\): rename the check\nRefs: roundhouse#g1\n\n\n check\.txt \| 1 \+\n 1 file changed, 1 insertion\(\+\)$/);
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a landing whose context is 300,000 characters gets an answer: the prompt goes past the fake omp's 128 KiB argument limit on stdin", async () => {
		const fx = await fixture();
		const plan = "Every step of the plan. ".repeat(12_500); // 300,000 characters
		const sha = await landing(fx, [dep("b1", { owner: "human", body: plan })], (s) => Object.assign(s.issues.g1, { blocks: [{ short_id: "b1" }] }));
		answer(fx, [{ id: "b1", verdict: "holds" }]);
		const loop = startLoop(fx);
		await land(fx, loop);
		await waitFor(fx, "the landing's feed line", () => fed(loop, sha).length === 1);
		expect(fed(loop, sha)[0]).toEndWith(`g1 landed at ${sha.slice(0, 8)}: checked b1 · updated none`);
		expect(asked(fx)[0].dependents[0].body).toBe(plan);
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a tied issue whose plan changed has its body and acceptance entries edited and one comment saying what and why; one whose plan holds is left alone", async () => {
		const fx = await fixture();
		const sha = await landing(fx, [
			dep("d1", { body: "Run bun test before handing off." }), dep("da", { parent: "d1", labels: ["acceptance"], title: "bun test passes", body: "Run bun test." }),
			dep("d2"), dep("d3"),
		], (s) => Object.assign(s.issues.g1, { blocks: [{ short_id: "d1" }], related: ["d2", "d3"] }));
		answer(fx, [
			{ id: "d1", verdict: "update", why: "g1 made the check bun test/check.js.", body: "Run bun test/check.js before handing off.", acceptance: [{ id: "da", title: "bun test/check.js passes", body: "Run bun test/check.js." }] },
			{ id: "d2", verdict: "holds" },
			{ id: "d3", verdict: "update", why: "g1 changed the check.", body: "Also edit AGENTS.md to say so." }, // never applied: it names a guarded file d3 didn't
		]);
		const loop = startLoop(fx);
		await land(fx, loop);
		await waitFor(fx, "the landing's feed line", () => fed(loop, sha).length === 1);
		expect(fed(loop, sha)[0]).toEndWith(`g1 landed at ${sha.slice(0, 8)}: checked d1, d2, d3 · updated d1 · not applied: d3 refused (names AGENTS.md)`);
		expect(kataIssue(fx, "d1").body).toBe("Run bun test/check.js before handing off.");
		expect(kataIssue(fx, "da")).toMatchObject({ title: "bun test/check.js passes", body: "Run bun test/check.js." });
		expect(kataIssue(fx, "d1").comments).toEqual([expect.objectContaining({ author: "roundhouse",
			body: `roundhouse: g1 (Issue one) landed at ${sha.slice(0, 12)}. What it delivered changes this issue's plan: g1 made the check bun test/check.js. Its body and acceptance entry da were updated to match.` })]);
		for (const id of ["d2", "d3"]) expect(kataIssue(fx, id)).toMatchObject({ body: `The plan for ${id}.` });
		expect(fx.count("kata.log", /^(edit|comment) (d2|d3)\b/)).toBe(0);
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a tied issue's requirements reach the model as its active criteria only, and an update that writes a checklist into its body is not applied", async () => {
		const fx = await fixture();
		const sha = await landing(fx, [
			dep("d1"), dep("da", { parent: "d1", labels: ["acceptance"], title: "bun test passes", body: "Run bun test." }),
			dep("dr", { parent: "d1", labels: ["acceptance"], title: "Old rule", status: "closed", closed_reason: "superseded" }),
		], (s) => Object.assign(s.issues.g1, { blocks: [{ short_id: "d1" }] }));
		answer(fx, [{ id: "d1", verdict: "update", why: "g1 changed the check.", body: "The plan for d1.\n\n## Acceptance\n- [ ] bun test/check.js passes\n" }]);
		const loop = startLoop(fx);
		await land(fx, loop);
		await waitFor(fx, "the landing's feed line", () => fed(loop, sha).length === 1);
		expect(asked(fx)[0].dependents[0].acceptance.map((e) => e.id)).toEqual(["da"]);
		expect(fed(loop, sha)[0]).toEndWith(`g1 landed at ${sha.slice(0, 8)}: checked d1 · updated none · not applied: d1 refused (writes an ## Acceptance checklist into its body)`);
		expect(kataIssue(fx, "d1").body).toBe("The plan for d1.");
		expect(fx.count("kata.log", /^(edit|comment) d1\b/)).toBe(0);
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a tied issue a session is generating keeps its text: its session is told through its inbox and the issue gets the note", async () => {
		const fx = await fixture();
		const sha = await landing(fx, [dep("d1", { priority: 2 })], (s) => Object.assign(s.issues.g1, { related: ["d1"] }));
		writeFileSync(fx.f("linger-d1"), "");
		answer(fx, [{ id: "d1", verdict: "update", why: "g1 made the check bun test/check.js.", body: "Run bun test/check.js." }]);
		const loop = startLoop(fx, ["--slots", "2"]);
		await waitFor(fx, "d1's generator", () => existsSync(fx.f("omp-d1.started")));
		const { inboxFile } = fx.records().map((r) => readRecord(fx, r)).find((r) => r.id === "d1");
		await land(fx, loop);
		await waitFor(fx, "the landing's feed line", () => fed(loop, sha).length === 1);
		expect(fed(loop, sha)[0]).toEndWith(`g1 landed at ${sha.slice(0, 8)}: checked d1 · updated none · told the sessions on d1`);
		const note = `roundhouse: g1 (Issue one) landed at ${sha.slice(0, 12)}, and what it delivered changes this issue's plan: g1 made the check bun test/check.js.\n\nIts body would become:\n\nRun bun test/check.js.`;
		expect(readFileSync(inboxFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).text)).toEqual([note]);
		expect(kataIssue(fx, "d1")).toMatchObject({ body: "The plan for d1.", metadata: { "work.status": "building" } });
		expect(kataIssue(fx, "d1").comments).toEqual([expect.objectContaining({ author: "roundhouse", body: `${note}\n\nA session is working on this issue now, so its text isn't edited under it: this note went to that session's inbox.` })]);
		expect(fx.count("kata.log", /^edit d1\b/)).toBe(0);
		loop.stop();
		fx.release("d1");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a tied issue the landing already finished stays open and asks you, shows in roundhouse waiting, and a reply puts it back in the queue", async () => {
		const fx = await fixture();
		const sha = await landing(fx, [dep("d1")], (s) => Object.assign(s.issues.g1, { related: ["d1"] }));
		answer(fx, [{ id: "d1", verdict: "done", why: "g1 also renamed the check everywhere d1 asks for." }]);
		const loop = startLoop(fx);
		await land(fx, loop);
		await waitFor(fx, "the landing's feed line", () => fed(loop, sha).length === 1);
		expect(fed(loop, sha)[0]).toEndWith(`g1 landed at ${sha.slice(0, 8)}: checked d1 · updated none · asks you whether d1 is done`);
		expect(kataIssue(fx, "d1")).toMatchObject({ status: "open", body: "The plan for d1.", metadata: { "work.status": "blocked", "work.attention": "needs-human" } });
		expect(kataIssue(fx, "d1").comments.at(-1)).toMatchObject({ author: "roundhouse",
			body: `roundhouse: g1 (Issue one) landed at ${sha.slice(0, 12)}, and it looks to have delivered this issue's work already: g1 also renamed the check everywhere d1 asks for.\n\nIs this issue done? It stays open: close it if so, or reply with what is left to build.` });
		expect((await cli(fx, ["waiting"])).out).toContain("d1");
		expect((await cli(fx, ["reply", "d1", "-m", "Not done: the docs still say bun test."])).code).toBe(0);
		expect(kataIssue(fx, "d1").metadata).toMatchObject({ "work.status": "ready", "work.attention": "ok" });
		loop.handle.resume();
		await waitFor(fx, "d1's generator, back in the queue", () => existsSync(fx.f("omp-d1.started")));
		loop.stop();
		fx.release("d1");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("with the model down, the landed issue closes, admission goes on beside the check, and the feed names the landing and the error, once", async () => {
		const fx = await fixture();
		const sha = await landing(fx, [dep("d1", { owner: "human" }), dep("g2", { priority: 2 })], (s) => Object.assign(s.issues.g1, { related: ["d1"] }));
		writeFileSync(fx.f("landing-hold"), ""); // the model takes its time: no landing.answer, so it then fails
		const loop = startLoop(fx);
		await waitFor(fx, "g1's evaluator", () => fx.lines("omp-g1.argv").at(-1)?.endsWith("/roundhouse-next evaluator g1"));
		fx.release("g1");
		await waitFor(fx, "g2 launched while the landing's model request is unanswered", () => existsSync(fx.f("omp-g2.started")));
		expect(fx.lines("landing.prompts")).toHaveLength(1);
		expect(fx.issue().status).toBe("closed");
		rmSync(fx.f("landing-hold"));
		const error = `g1 landed at ${sha.slice(0, 8)}, but checking the issues tied to it failed: the model omp's default failed: fake model is down. It isn't tried again: read d1 against what landed yourself.`;
		await waitFor(fx, "the failure in the feed", () => fed(loop, sha).length === 1);
		expect(fed(loop, sha)[0]).toEndWith(error);
		loop.handle.tick();
		await fx.rounds("landings");
		expect(fx.lines("landing.prompts")).toHaveLength(1);
		expect(fed(loop, sha)).toHaveLength(1);
		loop.stop();
		fx.release("g2");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("with kata failing partway, the feed names the landing and the error, and it isn't tried again", async () => {
		const fx = await fixture();
		const sha = await landing(fx, [dep("d1")], (s) => Object.assign(s.issues.g1, { blocks: [{ short_id: "d1" }] }));
		answer(fx, [{ id: "d1", verdict: "update", why: "g1 changed the check.", body: "Run bun test/check.js." }]);
		writeFileSync(fx.f("fail-comment-d1"), "");
		const loop = startLoop(fx);
		await land(fx, loop);
		await waitFor(fx, "the failure in the feed", () => fed(loop, sha).length === 1);
		expect(fed(loop, sha)[0]).toEndWith(`g1 landed at ${sha.slice(0, 8)}, but checking the issues tied to it failed: kata comment d1: comment failed. It isn't tried again: read d1 against what landed yourself.`);
		expect(fx.issue().status).toBe("closed");
		loop.handle.tick();
		await fx.rounds("landings");
		expect(asked(fx)).toHaveLength(1);
		expect(fx.count("kata.log", /^comment d1\b/)).toBe(1);
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	// Each landing below ties d1 (an entry da), d2 and d3, none being worked on: whatever the answer would have done to them, an
	// answer out of shape or no answer writes nothing to any of them, and the feed names the landing and why.
	const tiedThree = (fx) => landing(fx, [dep("d1"), dep("da", { parent: "d1", labels: ["acceptance"], title: "bun test passes", body: "Run bun test." }), dep("d2"), dep("d3")],
		(s) => Object.assign(s.issues.g1, { blocks: [{ short_id: "d1" }], related: ["d2", "d3"] }));
	const mixed = [
		{ id: "d1", verdict: "update", why: "g1 changed the check.", body: "Run bun test/check.js.", acceptance: [{ id: "da", title: "bun test/check.js passes" }] },
		{ id: "d2", verdict: "done", why: "g1 did it all." },
	];
	for (const [name, setup, why] of [
		["a partial batch (d3 has no verdict)", (fx) => answer(fx, mixed), "the model's answer has no verdict for d3"],
		["an answer naming an issue that isn't tied", (fx) => answer(fx, [...mixed, { id: "d3", verdict: "holds" }, { id: "zz", verdict: "holds" }]), `the model's answer names "zz", which isn't a tied issue`],
		["an answer giving d2 twice", (fx) => answer(fx, [...mixed, { id: "d3", verdict: "holds" }, { id: "d2", verdict: "holds" }]), "the model's answer gives d2 more than once"],
		["an update with no why", (fx) => answer(fx, [mixed[0], mixed[1], { id: "d3", verdict: "update", why: " ", body: "New." }]), "the model's answer says update for d3 without why"],
		["an edit of another issue's entry", (fx) => answer(fx, [mixed[0], mixed[1], { id: "d3", verdict: "update", acceptance: [{ id: "da", body: "x" }] }]), "the model's answer edits da, which isn't an acceptance entry of d3"],
		["malformed output", (fx) => writeFileSync(fx.f("landing.answer"), "Sorry, I can't."), "the model's answer has no JSON"],
		["omp's schema failure (exit 4)", (fx) => { answer(fx, [...mixed, { id: "d3", verdict: "holds" }]); writeFileSync(fx.f("landing-breaks-schema"), ""); }, "the model omp's default failed: omp's answer broke the schema (exit 4)"],
		["a timeout", (fx) => { answer(fx, [...mixed, { id: "d3", verdict: "holds" }]); writeFileSync(fx.f("landing-timeout"), ""); }, "the model omp's default gave no answer within 10 minutes"],
	]) test(`${name}: no tied issue is written to and the feed says why`, async () => {
		const fx = await fixture();
		const sha = await tiedThree(fx);
		setup(fx);
		const loop = startLoop(fx);
		await land(fx, loop);
		await waitFor(fx, "the failure in the feed", () => fed(loop, sha).length === 1);
		expect(fed(loop, sha)[0]).toEndWith(`g1 landed at ${sha.slice(0, 8)}, but checking the issues tied to it failed: ${why}. It isn't tried again: read d1, d2, d3 against what landed yourself.`);
		expect(touched(fx)).toBe(0);
		for (const id of ["d1", "d2", "d3"]) expect(kataIssue(fx, id)).toMatchObject({ status: "open", body: `The plan for ${id}.` });
		expect(kataIssue(fx, "da")).toMatchObject({ title: "bun test passes", body: "Run bun test." });
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("mixed verdicts apply together; an omp without --output-schema is asked again plainly and its answer read as strictly", async () => {
		const fx = await fixture();
		const sha = await tiedThree(fx);
		writeFileSync(fx.f("omp-no-schema"), "");
		answer(fx, [...mixed, { id: "d3", verdict: "update", why: "Same text.", body: "The plan for d3." }]); // a no-op update holds
		const loop = startLoop(fx);
		await land(fx, loop);
		await waitFor(fx, "the landing's feed line", () => fed(loop, sha).length === 1);
		expect(fed(loop, sha)[0]).toEndWith(`g1 landed at ${sha.slice(0, 8)}: checked d1, d2, d3 · updated d1 · asks you whether d2 is done`);
		expect(fx.lines("landing.schemas")).toEqual([JSON.stringify(LANDING_SCHEMA), "null"]);
		expect(kataIssue(fx, "d1").body).toBe("Run bun test/check.js.");
		expect(kataIssue(fx, "da")).toMatchObject({ title: "bun test/check.js passes", body: "Run bun test." });
		expect(kataIssue(fx, "d2").metadata).toMatchObject({ "work.status": "blocked", "work.attention": "needs-human" });
		expect([touched(fx, "d1"), touched(fx, "da"), touched(fx, "d2") > 0, touched(fx, "d3")]).toEqual([2, 1, true, 0]); // what touched() counts in the failures above
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);
});
