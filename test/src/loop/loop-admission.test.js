// What the loop decides, run in-process: Admission and launch: what the loop claims and starts, in what order, and what it does with an issue that can't be admitted.
// Run on test/support/loop-harness.js (startLoop with the fixture's fake commands and a fake clock; no process starts); the shared
// helpers are test/support/loop-helpers.js's. What only a process shows is test/integration/cli.test.js's.
import { afterAll, describe, expect } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { checklistDigest } from "../../../src/issues/criteria.ts";
import { startLoop as start } from "../../../src/loop/loop.ts";
import { runEnvFile } from "../../../src/loop/sessions.ts";
import { GUARDED } from "../../../src/publish/guarded.ts";
import { LOCK_TOOL_NEXT, NO_LOCK_TOOL } from "../../../src/runtime/platform.ts";
import { localTime } from "../../../src/runtime/time.ts";
import { fileLock } from "../../../src/runtime/file-lock.ts";
import { kataCall } from "../../support/fake-loop-kata.js";
import { identify } from "../../support/identity.js";
import { cli, fakeClock, fixture, gitIn, NOTIFY_LOG, startLoop, status } from "../../support/loop-harness.js";
import { feed, JUDGE, probedOnce, until } from "../../support/loop-helpers.js";
import { claimRecord, cleanup, exited, concurrent as test, onCleanup, owned, readRecord, runsDir, scratchDir, setKata, until as poll, waitFor } from "../../support/loop-fixture.js";

afterAll(() => cleanup());

// ── startLoop: the loop with nothing real under it ──────────────────────────────────────────
// Every command it runs is answered here (git too) and anything else fails the test, so no child process
// runs; time is the fake clock's, moved only by next(), so nothing waits for real time. Its git, kata, tern and
// spawn fakes below are deliberately its own, not test/support/loop-harness.js's: it is the one test that holds every command
// and spawn the loop makes in plain sight (`calls`, `spawned`, `unknown`) to assert the exact sequence, which the
// harness's model, fake tern and agent hide behind their own state.
test("startLoop admits an issue, launches it, finalizes it and drains, all in-process on a fake clock", async () => {
	const dir = scratchDir("roundhouse-startloop-");
	{
		const repo = join(dir, "repo"), common = join(repo, ".git"), fake = join(dir, "fake");
		for (const d of [common, fake, join(fake, "tabs")]) mkdirSync(d, { recursive: true });
		mkdirSync(join(repo, ".roundhouse"), { recursive: true });
		writeFileSync(join(repo, ".roundhouse/config.json"), JSON.stringify({ check: "exit 0" }));
		writeFileSync(join(repo, ".kata.toml"), 'version = 1\n\n[project]\nname = "alpha"\n');
		writeFileSync(join(fake, "kata.json"), JSON.stringify({ issues: { g1: { short_id: "g1", title: "Issue one", status: "open", labels: [], owner: null, priority: 1, created_at: "2026-01-01T00:00:00Z", metadata: { "intake.done": "done", "work.status": "ready" } } } }));
		const env = { FAKE_DIR: fake, PATH: "/nonexistent", HOME: dir, XDG_STATE_HOME: join(dir, "xdg") }; // HOME: the person's user config must not route this loop
		const state = identify(repo, env);
		const sha = "a".repeat(40), calls = [], unknown = [];
		let tab = null, command = null, finish = null;
		const ok = (out = "", code = 0) => ({ code, out, err: "", signal: null, timedOut: false });
		const git = (a, cwd) => {
			const k = a.join(" ");
			if (k === "rev-parse --path-format=absolute --git-common-dir") return ok(common);
			if (a[0] === "ls-files") return ok();
			if (k === "rev-parse main" || k === "rev-parse HEAD" || k === "rev-parse --verify --quiet HEAD") return ok(sha);
			if (k === "rev-parse --verify --quiet refs/heads/main") return ok(sha);
			if (k === "cat-file -e refs/heads/main:.roundhouse/config.json") return ok();
			if (k === `show ${sha}:.roundhouse/config.json`) return ok(JSON.stringify({ check: "exit 0" }));
			if (a[0] === "worktree" && a[1] === "add") { mkdirSync(a.at(-2), { recursive: true }); return ok(); }
			if (a[0] === "worktree" && a[1] === "remove") { rmSync(a[2], { recursive: true, force: true }); return ok(); }
			if (k === "symbolic-ref -q HEAD") return ok("", 1);
			if (k === "merge-base --is-ancestor HEAD main") return ok();
			if (k === "branch --show-current") return ok(cwd === repo ? "main" : "");
			if (["status --porcelain", "status --porcelain --untracked-files=no", "worktree prune"].includes(k)) return ok();
			return null;
		};
		const run = async (cmd, opts = {}) => {
			calls.push(cmd.join(" "));
			const name = cmd[0].split("/").at(-1);
			if (name === "git") return git(cmd.slice(1), opts.cwd) ?? (unknown.push(cmd.join(" ")), ok("", 1));
			if (name === "kata") { const r = await kataCall(cmd.slice(1), opts.env ?? env); return ok(r.out.trim(), r.code); }
			if (cmd[1]?.endsWith("bin/roundhouse") && cmd[2] === "verify") return ok("check passed");
			if (name === "omp" && opts.input === "Reply with OK.") return ok("OK");
			if (name === "omp" && cmd.slice(1).join(" ") === "config list --json") return ok(JSON.stringify({ modelRoles: { value: { default: "anthropic/claude-opus-5-5:medium" } }, modelPresets: {}, modelPreset: {} }));
			if (name === "omp" && cmd.slice(1).join(" ") === "worktree --help") return ok("List or clear managed Git and ovnfs worktrees, or add a linked Git worktree at a path\n  omp worktree add ../feature");
			if (name === "omp" && cmd[1] === "worktree" && cmd[2] === "add") { mkdirSync(cmd.at(-2), { recursive: true }); return ok(); } // omp worktree add -q --detach -C <root> <path> <commit>
			if (name === "tern") {
				const a = cmd.slice(1);
				if (a[0] === "inspect") return ok(JSON.stringify({ sessions: [{ id: "7", name: "pane", tabs: [{ blocks: tab ? [{ id: Number(tab), exited: null, cwd: join(repo, ".worktrees/g1"), program: "/bin/zsh" }] : [] }] }], clients: [{ kind: "window" }] }));
				if (a[0] === "new") { tab = "101"; command = a.slice(a.indexOf("--") + 1); return ok(JSON.stringify({ block: 101 })); }
				if (["rename", "close", "capture"].includes(a[0])) return ok();
			}
			unknown.push(cmd.join(" "));
			return ok("", 1);
		};
		const spawned = [];
		const spawn = (cmd) => {
			spawned.push(cmd.slice(0, 2).join(" "));
			// tern events: a stream that stays open and says nothing
			if (cmd[1] === "events") return { stdout: new ReadableStream(), stderr: new ReadableStream({ start(c) { c.close(); } }), exited: new Promise(() => {}), kill() {} };
			// tern wait: answers once the session ends (finish)
			if (cmd[1] === "wait") {
				let out, done;
				finish = (status) => { out.enqueue(new TextEncoder().encode(JSON.stringify({ block: 101, status }))); out.close(); done(status); };
				return { stdout: new ReadableStream({ start(c) { out = c; } }), exited: new Promise((r) => { done = r; }), kill() {} };
			}
			return { exited: Promise.resolve(0) };
		};
		const clock = fakeClock(Date.parse("2026-01-05T10:00:00Z"));
		const handle = start({ argv: ["run", "--session", "pane", "--slots", "1"], cwd: repo, env, run, spawn, clock, exit: () => {} });
		let code;
		handle.exited.then((c) => { code = c; });
		// Settle what's due, then move the clock to the next timer: no real time passes for the loop, but each round
		// yields to real I/O (the fake kata's file writes) and a real-time deadline catches a loop that never gets there.
		const advance = (what, pred) => poll(what, pred, 20_000, {
			step: async () => {
				for (let j = 0; j < 20; j++) await null;
				if (!pred()) clock.next();
				await new Promise((r) => setImmediate(r));
			},
			why: () => `; unknown commands: ${unknown.join(" | ")}`,
		});
		const issue = () => JSON.parse(readFileSync(join(fake, "kata.json"), "utf8")).issues.g1;
		const started = clock.now();

		await advance("g1's launch", () => command !== null && finish !== null);
		expect(issue()).toMatchObject({ owner: "generator", labels: [], metadata: { "work.status": "building", "work.status_before": "ready" } });
		expect(command.at(-1)).toBe("/roundhouse-next generator g1 alpha"); // omp's last argument, as the tab's program; alpha: .kata.toml's project
		expect(command[0]).toBe("env");
		expect(handle.state().running).toMatchObject([{ id: "g1", role: "generator", state: "running", tab: "101" }]);
		expect(statSync(state).mode & 0o777).toBe(0o700); // a fresh start: its state is this user's alone

		handle.stop(); // drain: the running session finishes and is finalized, nothing new starts
		await advance("the drain", () => handle.state().draining);
		// The session ends: it hands g1 to review and its omp exits 0, as tern wait reports.
		await kataCall(["meta", "set", "g1", "work.status", "review", "--if-value", "building"], { ...env, KATA_AUTHOR: "generator" });
		finish(0);

		await advance("the loop to exit", () => code !== undefined);
		expect(code).toBe(0);
		expect(issue()).toMatchObject({ owner: null, labels: [], metadata: { "work.status": "review" } }); // finalized: claim released, the status the session left stays
		const log = readFileSync(join(state, "log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
		expect(log).toMatchObject([{ id: "g1", role: "generator", exit: 0, status: "open", work: "review", labels: [], model: null, modelRole: "default", resolved: "anthropic/claude-opus-5-5:medium" }]);
		expect(calls.filter((c) => c.startsWith("tern new"))).toHaveLength(1); // drained: no evaluator after it
		expect(calls).toContain("tern close 101");
		expect(unknown).toEqual([]); // so no cp or pgrep either
		expect(spawned.filter((c) => c.split(" ")[0] !== "caffeinate")).toEqual(["tern events", "tern wait"]); // one tern events for the whole run, one tern wait for its session
		expect(clock.now() - started).toBeGreaterThan(0); // time passed on the fake clock alone
	}
});


test("a negative wait moves the fake clock though what must not happen never had, and fails when it happens or the clock can't move", async () => {
	const fx = await fixture();
	setKata(fx, (s) => { s.issues.g1.status = "closed"; }); // nothing to launch: the loop just ticks
	const loop = startLoop(fx);
	const from = fx.clock.now();
	await fx.assertQuiet(3, "a claim", () => fx.count("kata.log", /\bclaim\b/) === 0); // true before any time passes
	expect(fx.clock.now() - from).toBeGreaterThanOrEqual(3 * 60_000);
	const at = fx.clock.now();
	// awaited before expect: bun's expect(pending).rejects stalls every concurrent test while the promise is pending
	const happened = await fx.assertQuiet(2, "a minute passing", () => fx.clock.now() - at < 60_000).catch((e) => e);
	expect(happened.message).toContain("a minute passing happened");
	expect((await fx.assertQuiet(0).catch((e) => e)).message).toContain("the loop's clock did not move");
	loop.stop();
	expect(await exited(fx, loop, "the loop to exit")).toBe(0);
}, 60_000);

describe("worker model", () => {
	const hostile = `x'; touch "$FAKE_DIR/pwned"; '$(touch "$FAKE_DIR/pwned")`;
	// [config, extra args, worker --model, selectors probed (each once)]
	const cases = {
		"unset adds no flag": [{}, [], null, [JUDGE]],
		"project config is passed": [{ model: "proj/model" }, [], "proj/model", [JUDGE, "proj/model"]],
		"--model beats config and is shell-safe": [{ model: "proj/model" }, ["--model", hostile], hostile, [JUDGE, hostile]],
		"a selector shared by every role is probed once": [{}, ["--model", JUDGE], JUDGE, [JUDGE]],
	};
	for (const [name, [config, extra, want, probed]] of Object.entries(cases)) {
		test(name, async () => {
			const fx = await fixture(config);
			const loop = startLoop(fx, ["--slots", "1", ...extra]);
			await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.argv")));
			const argv = fx.lines("omp-g1.argv");
			expect(argv.includes("--model")).toBe(want !== null);
			if (want !== null) expect(argv[argv.indexOf("--model") + 1]).toBe(want);
			expect(existsSync(fx.f("pwned"))).toBe(false);
			probedOnce(fx, probed);
			loop.stop();
			fx.release();
			expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		}, 60_000);
	}

	// [config, extra args, roles named, selectors probed]
	const refused = {
		"--model": [{}, ["--model", "bad/typo"], "generator, evaluator", ["bad/typo"]],
		"config model": [{ model: "bad/typo" }, [], "generator, evaluator", ["bad/typo"]],
		"--judge-model": [{}, ["--judge-model", "bad/typo"], "judge", ["bad/typo"]],
		"config model.evaluator": [{ model: { evaluator: "bad/typo", judge: "ok/j" } }, [], "evaluator", ["bad/typo", "ok/j"]],
	};
	for (const [name, [config, extra, roles, probed]] of Object.entries(refused)) {
		test(`an unknown ${name} selector exits non-zero before claiming anything, naming it and its roles`, async () => {
			const fx = await fixture(config);
			const loop = startLoop(fx, ["--slots", "1", ...extra]);
			expect(await exited(fx, loop, "the loop to refuse")).not.toBe(0);
			expect(loop.err).toContain(`Model bad/typo (${roles}) failed its startup probe: Model "bad/typo" not found`);
			probedOnce(fx, probed);
			expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
			expect(fx.count("tern.log", /^tern /)).toBe(0);
			expect(fx.issue()).toMatchObject({ owner: null, labels: [] });
			expect(existsSync(fx.lockDir)).toBe(false);
		}, 30_000);
	}

	const startError = (fx) => JSON.parse(readFileSync(join(fx.state, "start-error.json"), "utf8")).error;
	const fx_claims = (fx) => fx.count("kata.log", /\bclaim\b/);
	test("every probe failing ends the start error with omp login; one failing of two keeps today's advice alone", async () => {
		const advice = "Fix the model flags, or model or route in .roundhouse/config.json or the user config, then start again.";
		const all = await fixture({});
		const loop = startLoop(all, ["--slots", "1", "--model", "bad/typo", "--judge-model", "bad/other"]);
		expect(await exited(all, loop, "the loop to refuse")).not.toBe(0);
		expect(startError(all)).toContain(`${advice} If omp isn't signed in to a model provider yet, run omp login.`);
		expect(fx_claims(all)).toBe(0);

		const some = await fixture({ model: { evaluator: "bad/typo", judge: "ok/j" } });
		const second = startLoop(some, ["--slots", "1"]);
		expect(await exited(some, second, "the loop to refuse")).not.toBe(0);
		const text = startError(some);
		expect(text).toContain("Model bad/typo (evaluator) failed its startup probe");
		expect(text).not.toContain("ok/j (");
		expect(text).toContain(advice);
		expect(text).not.toContain("omp login");
	}, 30_000);

	test("a start whose every probe failed on a timeout or a provider 5xx is saved retryable; a model not listed or signed out is not", async () => {
		const probeAnswer = (fx, r) => { const real = fx.loopRun; fx.loopRun = (cmd, opts) => (cmd[0] === "omp" && opts?.input === "Reply with OK." ? fx.track(Promise.resolve({ signal: null, timedOut: false, out: "", err: "", ...r })) : real(cmd, opts)); };
		const saved = (fx) => JSON.parse(readFileSync(join(fx.state, "start-error.json"), "utf8"));
		for (const [r, retryable] of [
			[{ code: 124, timedOut: true }, true],
			[{ code: 1, err: "Error: 503 Service Unavailable" }, true],
			[{ code: 1, err: "fetch failed: ECONNREFUSED 127.0.0.1:443" }, true],
			[{ code: 1, err: 'Model "bad/typo" not found' }, false],
			[{ code: 1, err: "No API key for provider anthropic: run omp login" }, false],
		]) {
			const fx = await fixture({});
			probeAnswer(fx, r);
			expect(await exited(fx, startLoop(fx), "the loop to refuse")).toBe(1);
			expect([r, saved(fx).retryable ?? false]).toEqual([r, retryable]);
			expect(fx_claims(fx)).toBe(0);
		}
	}, 60_000);

	test("with no prompts under HOME the loop links them to this tool at start and says so in the feed; a later start keeps them and says nothing", async () => {
		const fx = await fixture({});
		const next = join(fx.env.HOME, ".omp/agent/prompts/roundhouse-next.md"), tool = join(import.meta.dir, "../../../omp/prompts/roundhouse-next.md");
		expect(existsSync(next)).toBe(false);
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.argv")));
		expect(realpathSync(next)).toBe(realpathSync(tool));
		expect(loop.out).toContain(`Linked ${next} → ${tool} (the prompt roundhouse-next sessions run)`);
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		const again = startLoop(fx);
		await waitFor(fx, "the second loop to hold its lock", () => existsSync(fx.lockDir));
		again.stop();
		expect(await exited(fx, again, "the second loop to exit")).toBe(0);
		expect(again.out).not.toContain("roundhouse-next sessions run");
	}, 60_000);

	for (const config of [{}, { clone: false }]) {
		test(`with no omp on PATH (clone ${JSON.stringify(config.clone ?? true)}) the loop refuses to start with omp's own message`, async () => {
			const fx = await fixture(config);
			const real = fx.loopRun;
			fx.loopRun = (cmd, opts) => cmd[0] === "omp" ? { code: 127, out: "", err: "spawn omp ENOENT", signal: null, timedOut: false } : real(cmd, opts);
			const loop = startLoop(fx);
			expect(await exited(fx, loop, "the loop to refuse")).not.toBe(0);
			const text = startError(fx);
			expect(text).toContain("omp isn't on PATH: install it (https://github.com/can1357/oh-my-pi), or link it into ~/.local/bin if your shell finds it and the block doesn't.");
			expect(text).not.toContain("clone");
			expect(fx_claims(fx)).toBe(0);
		}, 30_000);
	}

	test("a Bun older than the minimum refuses to start with doctor's message; the real Bun starts", async () => {
		const old = await fixture({});
		const loop = startLoop(old, ["--slots", "1"], { bun: { version: "1.4.2", path: "/usr/bin/bun" } });
		expect(await exited(old, loop, "the loop to refuse")).not.toBe(0);
		expect(startError(old)).toContain("bun 1.4.2 at /usr/bin/bun is older than 1.4.3, the oldest roundhouse runs on (older releases have a subprocess-wait bug). Upgrade Bun to 1.4.3 or newer (bun upgrade).");
		expect(fx_claims(old)).toBe(0);
		expect(existsSync(old.f("probe.log"))).toBe(false); // refused before the startup probes

		const fx = await fixture({});
		const ok = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.argv")));
		ok.stop();
		fx.release();
		expect(await exited(fx, ok, "the loop to exit")).toBe(0);
	}, 60_000);

	for (const signal of ["SIGTERM", "SIGHUP", "SIGINT"]) {
		test(`${signal} during a slow startup probe exits 0 with stopped.json and nothing claimed`, async () => {
			const fx = await fixture({});
			writeFileSync(fx.f("probe-hold"), "");
			const loop = startLoop(fx, ["--slots", "1"]);
			await waitFor(fx, "the loop to hold its lock", () => existsSync(fx.lockDir));
			loop.p.kill(signal);
			expect(await exited(fx, loop, "the loop to exit")).toBe(0);
			rmSync(fx.f("probe-hold"));
			expect(JSON.parse(readFileSync(join(fx.state, "stopped.json"), "utf8")).how).toBe("drained");
			expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
			expect(existsSync(fx.lockDir)).toBe(false);
		}, 30_000);
	}

	test("a loop's startup check waits while another loop on this machine holds the startup lock, and lets it go once checked", async () => {
		const fx = await fixture({});
		const lock = join(fx.env.XDG_STATE_HOME || join(fx.env.HOME, ".local/state"), "roundhouse/startup.lock");
		fx.locks = new Map([[lock, "another loop"]]);
		const loop = startLoop(fx);
		await waitFor(fx, "the loop to hold its own lock", () => existsSync(fx.lockDir));
		await fx.assertQuiet(1, "a startup probe", () => fx.lines("probe.log").length === 0);
		fx.locks.delete(lock); // the other loop's check is done
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.argv")));
		probedOnce(fx, [JUDGE]);
		expect(fx.locks.has(lock)).toBe(false); // checked: the next loop's turn while this one runs
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("with neither lockf nor flock on PATH a loop refuses at startup naming both and the next step, and claims nothing", async () => {
		const fx = await fixture({});
		const loop = startLoop(fx, ["--slots", "1"], { flock: (f) => fileLock(f, () => null) });
		expect(await exited(fx, loop, "the loop to refuse")).toBe(1);
		expect((await status(fx)).startError.error).toContain(`${NO_LOCK_TOOL}. ${LOCK_TOOL_NEXT} Nothing was claimed.`);
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
	}, 60_000);

	// The Tern block shows a stopped project's failed start from status --json; a lock held elsewhere is one too.
	test("a failed start leaves its error for status --json until a loop gets through startup", async () => {
		const fx = await fixture({ model: "bad/typo" });
		expect(await exited(fx, startLoop(fx), "the loop to refuse")).toBe(1);
		const failed = await status(fx);
		expect(failed.running).toBe(false);
		expect(failed.startError.error).toContain("Model bad/typo (generator, evaluator) failed its startup probe");
		expect((await cli(fx, ["status"])).out).toContain("Last start failed: Model bad/typo (generator, evaluator) failed its startup probe");

		writeFileSync(join(fx.repo, ".roundhouse/config.json"), JSON.stringify({ check: "exit 0" }));
		const loop = startLoop(fx);
		await waitFor(fx, "the loop to launch", () => existsSync(fx.f("omp-g1.argv")));
		expect(existsSync(join(fx.state, "start-error.json"))).toBe(false);
		expect((await status(fx)).startError).toBe(null);
		const second = startLoop(fx);
		expect(await exited(fx, second, "the second loop to refuse")).toBe(1);
		expect(second.err).toContain("Another loop is running");
		expect((await status(fx)).startError).toBe(null); // not shown while one runs
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect((await status(fx)).startError).toBe(null); // the loop that ran took the second one's error with it
	}, 60_000);

	test("role flags pick each role's model, the judge keeps its own, and status and history show them", async () => {
		const fx = await fixture({ model: { default: "cfg/default", judge: "cfg/judge" } });
		setKata(fx, (s) => { s.issues.g2 = { ...s.issues.g1, short_id: "g2", title: "Issue two", created_at: "2026-01-02T00:00:00Z" }; });
		const loop = startLoop(fx, ["--slots", "2", "--model", "cli/model", "--generator-model", "gen/A", "--evaluator-model", "eval/B"]);
		await waitFor(fx, "the generator", () => existsSync(fx.f("omp-g1.argv")));
		const argv = fx.lines("omp-g1.argv");
		expect(argv[argv.indexOf("--model") + 1]).toBe("gen/A");
		await waitFor(fx, "the clash check's judge call", () => fx.lines("judge.models").length > 0);
		expect(new Set(fx.lines("judge.models"))).toEqual(new Set(["cfg/judge"]));
		// the call asks omp for a strict object of the clash question's id
		expect(new Set(fx.lines("judge.schemas"))).toEqual(new Set([JSON.stringify({ type: "object", properties: { overlap: { type: "number", minimum: 0, maximum: 1 } }, required: ["overlap"], additionalProperties: false })]));
		await waitFor(fx, "the judge failure warning", () => loop.out.includes("The judge model cfg/judge failed (fake judge is down)"));
		probedOnce(fx, ["cfg/judge", "eval/B", "gen/A"]);
		expect((await cli(fx, ["status"])).out).toMatch(/generator g1 .*model gen\/A/);

		fx.release(); // g1 goes to review: the evaluator takes it
		await waitFor(fx, "both sessions to finish", () => fx.jsonl().filter((r) => r.id === "g1").length >= 2);
		loop.stop();
		fx.release("g2");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		const wt = join(realpathSync(fx.repo), ".worktrees/g1"); // the worktree each session ran in, for Recent's card
		expect(fx.jsonl().filter((r) => r.id === "g1").slice(0, 2)).toMatchObject([{ role: "generator", model: "gen/A", wt }, { role: "evaluator", model: "eval/B", wt }]);
		const history = (await cli(fx, ["history"])).out;
		expect(history).toMatch(/evaluator g1 .*model eval\/B/);
		expect(history).toMatch(/generator g1 .*model gen\/A/);
		expect(loop.out.split("The judge model cfg/judge failed").length - 1).toBe(1);
	}, 60_000);

	test("with no model configured a session records the selector (null), omp's role and the model the role maps to; status and history show that model", async () => {
		const fx = await fixture({});
		writeFileSync(fx.f("model-roles.json"), JSON.stringify({ default: "anthropic/claude-opus-5-5:medium", smol: "anthropic/claude-haiku-5-5:low" }));
		const loop = startLoop(fx);
		await waitFor(fx, "the generator", () => existsSync(fx.f("omp-g1.argv")));
		expect(fx.lines("omp-g1.argv")).not.toContain("--model"); // omp is still passed nothing: its default role runs
		expect((await status(fx)).active[0]).toMatchObject({ model: null, modelRole: "default", resolved: "anthropic/claude-opus-5-5:medium" });
		expect((await cli(fx, ["status"])).out).toMatch(/generator g1 .*model claude-opus-5-5:medium/);
		fx.release();
		await waitFor(fx, "both sessions to finish", () => fx.jsonl().filter((r) => r.id === "g1").length >= 2);
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.jsonl()[0]).toMatchObject({ role: "generator", model: null, modelRole: "default", resolved: "anthropic/claude-opus-5-5:medium" });
		const out = (await cli(fx, ["history"])).out;
		expect(out).toMatch(/generator g1 .*model claude-opus-5-5:medium/);
		expect(out).not.toContain("omp default");
	}, 60_000);

	test("each launch passes omp a fresh lowercase UUID as --session-id, on its record before omp starts; status and history name it with no sidecar, and a sidecar naming another session counts for nothing", async () => {
		const fx = await fixture();
		setKata(fx, (s) => { s.issues.g2 = { ...s.issues.g1, short_id: "g2", title: "Issue two", created_at: "2026-01-02T00:00:00Z" }; });
		writeFileSync(fx.f("judge.answer"), JSON.stringify({ overlap: 0 })); // g2 doesn't wait for g1
		writeFileSync(fx.f("no-sidecar-g1"), ""); // g1's omp hasn't written its sidecar (and never does)
		writeFileSync(fx.f("cost-g2"), "2.5");
		writeFileSync(fx.f("sidecar-id-g2"), "11111111-2222-3333-4444-555555555555"); // g2's sidecar is another omp's
		const loop = startLoop(fx, ["--slots", "2"]);
		await waitFor(fx, "both sessions", () => existsSync(fx.f("omp-g1.argv")) && existsSync(fx.f("omp-g2.argv")));
		const sessionOf = (id) => { const argv = fx.lines(`omp-${id}.argv`); return argv[argv.indexOf("--session-id") + 1]; };
		const ids = { g1: sessionOf("g1"), g2: sessionOf("g2") };
		for (const [id, sid] of Object.entries(ids)) {
			expect(sid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
			expect(JSON.parse(readFileSync(fx.f(`omp-${id}.record`), "utf8"))).toMatchObject({ id, ompSession: sid, launch: { started: true } });
		}
		expect(ids.g1).not.toBe(ids.g2);
		const active = (await status(fx)).active;
		for (const id of ["g1", "g2"]) expect(active.find((r) => r.id === id).omp).toEqual({ session: ids[id] });
		const shown = (await cli(fx, ["status"])).out;
		for (const sid of Object.values(ids)) expect(shown).toContain(`omp ${sid}`);
		fx.release();
		fx.release("g2");
		await waitFor(fx, "both generators to finish", () => ["g1", "g2"].every((id) => fx.jsonl().some((r) => r.id === id)));
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		const logged = fx.jsonl();
		for (const id of ["g1", "g2"]) expect(logged.find((r) => r.id === id && r.role === "generator").omp).toEqual({ session: ids[id] }); // g2: no cost, not the other omp's
		expect(new Set(logged.map((r) => r.omp.session)).size).toBe(logged.length); // an evaluator after them: an id of its own
		const history = (await cli(fx, ["history"])).out;
		for (const sid of Object.values(ids)) expect(history).toContain(`omp ${sid}`);
	}, 60_000);

	test("when omp's roles can't be read the session still launches, recorded with its role and no model, shown as @default", async () => {
		const fx = await fixture({}); // no model-roles.json: the fake omp's `config get` fails
		const loop = startLoop(fx);
		await waitFor(fx, "the generator", () => existsSync(fx.f("omp-g1.argv")));
		expect((await status(fx)).active[0]).toMatchObject({ model: null, modelRole: "default", resolved: null });
		const out = (await cli(fx, ["status"])).out;
		expect(out).toMatch(/generator g1 .*model @default/);
		expect(out).not.toContain("omp default");
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a bad model shape stops the loop at startup", async () => {
		const fx = await fixture({ model: { generator: "a/b", planner: "c/d" } });
		const loop = startLoop(fx, ["--slots", "1"]);
		expect(await exited(fx, loop, "the loop to refuse")).not.toBe(0);
		expect(loop.err + loop.out).toContain("model has unknown key planner: only default, generator, evaluator, judge, judgeType, generatorPreset and evaluatorPreset");
		expect(existsSync(fx.f("omp-g1.argv"))).toBe(false);
	}, 30_000);
});


// ── intake: every open issue once, before admission ─────────────────────────────────────────
describe("intake", () => {
	const tiers = { light: "p/light", standard: "p/std", heavy: "p/heavy" };
	const judged = { model: { judge: "typesafe/j", judgeType: "systemone" }, route: { tiers, roles: "light" } }; // a SystemOne judge, no role routed: intake alone asks it
	// Open issues the tests start from (no g1): fresh ones have no priority and no intake.done.
	const fresh = (short_id, more = {}) => ({ short_id, title: `Issue ${short_id}`, body: `Build ${short_id}; a test shows it works.`, status: "open", labels: [], owner: null, created_at: "2026-01-02T00:00:00Z", metadata: {}, ...more });
	// The clash judge (omp -p) answers no overlap, so generators run side by side.
	const seed = (fx, list) => {
		writeFileSync(fx.f("kata.json"), JSON.stringify({ issues: Object.fromEntries(list.map((i) => [i.short_id, i])) }));
		writeFileSync(fx.f("judge.answer"), JSON.stringify({ overlap: 0 }));
	};
	const issues = (fx) => JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues;
	// A fake SystemOne behind the fake gateway: the startup judgment gets a tier; the clash and question checks (which
	// a SystemOne judge answers since roundhouse#qz5y) get 0 on every noul, so generators run side by side; each intake
	// request is kept and answered by answer(body) → answers, or a Response.
	const intakeServer = (fx, answer) => {
		const seen = [];
		const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
			const body = await req.json();
			if (body.questions.tier) return Response.json({ answers: { tier: { type: "choice", choice: "light", probabilities: { light: 1 } } } });
			if (!body.questions.buildable) return Response.json({ answers: Object.fromEntries(Object.keys(body.questions).map((k) => [k, { type: "noul", noul: 0 }])) });
			seen.push(body);
			const a = await answer(body);
			return a instanceof Response ? a : Response.json({ model: "jev", answers: a });
		} });
		fx.env.FAKE_SYSTEMONE = `http://127.0.0.1:${server.port}`;
		fx.stopServer = () => server.stop(true);
		onCleanup(fx.stopServer);
		return seen;
	};
	// SystemOne's answers to intake's questions: a priority level (score) and its probability, buildable (noul), the top
	// size level's probability, and the duplicate pick and its probability (asked only when there are candidates).
	const answers = ({ priority = 2, pp = 0.81, buildable = 0.9, big = 0.1, dup = "none", dp = 0.95 } = {}) => (body) => ({
		...(body.questions.priority ? { priority: { type: "score", score: priority, probabilities: { [priority]: pp } } } : {}),
		buildable: { type: "noul", noul: buildable },
		size: { type: "score", score: 2 * big, probabilities: { 0: 1 - big, 1: 0, 2: big } },
		...(body.questions.duplicate ? { duplicate: { type: "choice", choice: dup, probabilities: { [dup]: dp } } } : {}),
	});
	const launched = (fx, id) => existsSync(fx.f(`omp-${id}.argv`));
	const done = (fx, id) => issues(fx)[id]?.metadata["intake.done"];
	// xea7: intake changes no title, body or status (only priority when unset, meta, work.status, related links, comments).
	const unchanged = (fx, before) => {
		const now = issues(fx);
		for (const [id, i] of Object.entries(before)) expect([id, now[id].title, now[id].body, now[id].status]).toEqual([id, i.title, i.body, "open"]);
		expect(fx.lines("kata.log").filter((l) => /^(close|reopen)\b|--title|--body/.test(l))).toEqual([]);
	};
	const finish = async (fx, loop, ids) => { loop.stop(); for (const id of ids) fx.release(id); expect(await exited(fx, loop, "the loop to exit")).toBe(0); };

	test("an issue without intake.done isn't admitted until intake marks it, --dry-run says it waits for intake, then the usual order holds", async () => {
		const fx = await fixture();
		setKata(fx, (s) => { s.issues.n1 = fresh("n1", { priority: 0 }); });
		const dry = await cli(fx, ["--dry-run", "--slots", "1"], 30_000);
		expect(dry.out).toContain("Would launch:\n  generator g1  Issue one\n");
		expect(dry.out).toContain("  n1  waiting for intake\n");
		const before = issues(fx);
		const loop = startLoop(fx);
		await waitFor(fx, "n1's session", () => launched(fx, "n1"));
		expect(launched(fx, "g1")).toBe(false); // priority 0 goes first once marked
		const log = fx.lines("kata.log");
		expect(log.findIndex((l) => l.startsWith("meta set n1 intake.done done"))).toBeLessThan(log.findIndex((l) => /\bclaim n1\b/.test(l)));
		expect(loop.out).toContain("intake n1: priority 0 (kept)");
		expect([issues(fx).n1.priority, issues(fx).n1.comments]).toEqual([0, undefined]);
		unchanged(fx, before);
		await finish(fx, loop, ["n1", "g1"]);
	}, 60_000);

	test("acceptance children and in-flight issues are marked exempt untouched; a broken main still admits only its exempt repair issue", async () => {
		const fx = await fixture({ check: "exit 1", ...judged });
		const seen = intakeServer(fx, answers());
		const sha = await gitIn(fx, "rev-parse", "main");
		const list = [
			fresh("a1", { labels: ["acceptance"] }),
			fresh("o1", { ...owned("tok"), metadata: { "work.run": "tok", "work.status": "building" } }),
			fresh("e1", { metadata: { "work.status": "reviewing" } }),
			fresh("r1", { metadata: { "work.status": "review" }, priority: 3 }),
			fresh("w1", { metadata: { "work.status": "rejected" } }),
			fresh("fix0", { labels: ["harness"], priority: 0 }),
		];
		seed(fx, list);
		mkdirSync(fx.state, { recursive: true });
		writeFileSync(join(fx.state, "checks.json"), JSON.stringify({ results: { [sha]: { status: "fail", at: 1 } }, broken: { sha, at: 1, check: "exit 1" }, repair: { sha, issue: "fix0" } }));
		try {
			const before = issues(fx);
			const loop = startLoop(fx, ["--slots", "3"]);
			await waitFor(fx, "the repair issue's session", () => launched(fx, "fix0"));
			for (const i of list) expect([i.short_id, done(fx, i.short_id)]).toEqual([i.short_id, "exempt"]);
			const now = issues(fx);
			for (const i of list) {
				expect(now[i.short_id].priority).toBe(i.priority);
				expect(now[i.short_id].comments).toBeUndefined();
				expect(now[i.short_id].metadata["priority.source"]).toBeUndefined();
			}
			expect(now.r1.metadata["work.status"]).toBe("review");
			expect(seen).toEqual([]); // no judgment for any of them
			expect(fx.count("kata.log", /\bclaim (r1|w1)\b/)).toBe(0); // only the repair issue is admitted
			unchanged(fx, before);
			await finish(fx, loop, ["fix0"]);
		} finally { fx.stopServer(); }
	}, 60_000);

	for (const [config, value, user] of [[{}, 2], [{ intake: { defaultPriority: 4 } }, 4], [{}, 3, { intake: { defaultPriority: 3 } }], [{ intake: { defaultPriority: 1 } }, 1, { intake: { defaultPriority: 3 } }]]) {
		test(`no judge: an issue without a priority gets intake.defaultPriority (${value}${user ? `, user config ${user.intake.defaultPriority}` : ""}) and priority.source default; a set priority stays`, async () => {
			const fx = await fixture(config);
			if (user) { mkdirSync(join(fx.env.HOME, ".config/roundhouse"), { recursive: true }); writeFileSync(join(fx.env.HOME, ".config/roundhouse/config.json"), JSON.stringify(user)); }
			seed(fx, [fresh("n1"), fresh("n2", { priority: 3 })]);
			const before = issues(fx);
			const loop = startLoop(fx, ["--slots", "2"]);
			await waitFor(fx, "both sessions", () => launched(fx, "n1") && launched(fx, "n2"));
			const now = issues(fx);
			expect(now.n1).toMatchObject({ priority: value, metadata: { "priority.source": "default", "intake.done": "done" } });
			expect(now.n1.comments.map((c) => [c.author, c.body])).toEqual([["roundhouse", `roundhouse intake: Priority ${value}: the issue had none, and with no judge configured intake gives intake.defaultPriority.`]]);
			expect(now.n2.priority).toBe(3);
			expect(now.n2.metadata["priority.source"]).toBeUndefined();
			expect(now.n2.comments).toBeUndefined();
			expect(loop.out).toContain(`intake n1: priority ${value} (default)`);
			expect(loop.out).toContain("intake n2: priority 3 (kept)");
			expect(existsSync(fx.f("gateway.log"))).toBe(false); // without a SystemOne judge no request is made
			unchanged(fx, before);
			await finish(fx, loop, ["n1", "n2"]);
		}, 60_000);
	}

	test("with the judge: its score becomes the priority with priority.source judge and a comment; a set priority stays exactly", async () => {
		const fx = await fixture({ ...judged });
		seed(fx, [fresh("n1"), fresh("n2", { priority: 3 })]);
		const seen = intakeServer(fx, answers({ priority: 1, pp: 0.77 }));
		try {
			const before = issues(fx);
			const loop = startLoop(fx, ["--slots", "2"]);
			await waitFor(fx, "both sessions", () => launched(fx, "n1") && launched(fx, "n2"));
			const now = issues(fx);
			expect(now.n1).toMatchObject({ priority: 1, metadata: { "priority.source": "judge", "intake.done": "done" } });
			expect(now.n1.comments.map((c) => c.body)).toEqual(["roundhouse intake: Priority 1: the issue had none, and the intake judge rates it high (0.77)."]);
			expect(now.n2.priority).toBe(3);
			expect(now.n2.metadata["priority.source"]).toBeUndefined();
			expect(now.n2.comments).toBeUndefined();
			const asked = Object.fromEntries(seen.map((b) => [b.state.title, Object.keys(b.questions)]));
			expect(asked["Issue n1"]).toContain("priority");
			expect(asked["Issue n2"]).not.toContain("priority");
			expect(loop.out).toContain("intake n1: priority 1 (judge 0.77)");
			expect(loop.out).toContain("intake n2: priority 3 (kept)");
			unchanged(fx, before);
			await finish(fx, loop, ["n1", "n2"]);
		} finally { fx.stopServer(); }
	}, 60_000);

	test("a new issue's ## Acceptance checklist becomes criteria before the judge reads it: a detailed child is reused, ticked items start open, the list leaves the body", async () => {
		const fx = await fixture({ ...judged });
		const body = "Build login.\n\n## Acceptance\n\n- [ ] A valid link signs the user in.\n- [x] A link cannot be reused.\n\n## Notes\nKeep this.\n";
		seed(fx, [fresh("n1", { priority: 2, uid: "01N1", project_uid: "01PROJ", body }),
			fresh("d1", { parent: "n1", labels: ["acceptance"], title: "A valid link signs the user in.", body: "Expired and wrong-user links too." }),
			fresh("dz", { parent: "n1", labels: ["acceptance"], title: "An old rule", status: "closed", closed_reason: "superseded" })]);
		const seen = intakeServer(fx, answers());
		try {
			const loop = startLoop(fx);
			await waitFor(fx, "n1's session", () => launched(fx, "n1"));
			const now = issues(fx), kids = Object.values(now).filter((i) => i.parent === "n1" && i.status === "open");
			expect(now.n1.body).toBe("Build login.\n\n## Notes\nKeep this.\n");
			expect(kids.map((c) => [c.title, c.status, c.labels]).sort()).toEqual([["A link cannot be reused.", "open", ["acceptance"]], ["A valid link signs the user in.", "open", ["acceptance"]]]);
			expect(now.d1.body).toBe("Expired and wrong-user links too.");
			// the judge saw the active records and the stripped body: not the checklist, not the retired criterion
			const asked = seen.find((b) => b.state.title === "Issue n1").state;
			expect([asked.body, asked.acceptance.map((a) => a.title).sort()]).toEqual(["Build login.\n\n## Notes\nKeep this.\n", ["A link cannot be reused.", "A valid link signs the user in."]]);
			const log = fx.lines("kata.log");
			expect(log.findIndex((l) => l.startsWith("edit n1 --body="))).toBeLessThan(log.findIndex((l) => l.startsWith("meta set n1 intake.done done")));
			expect(now.n1.comments.map((c) => c.body)).toEqual([expect.stringContaining("roundhouse intake: Imported the description's ## Acceptance checklist as 2 acceptance criteria (1 created, 1 already there)")]);
			// the description as admitted is the baseline: no checklist left in it
			expect([now.n1.metadata["roundhouse.checklist"], log.findIndex((l) => l.startsWith("meta set n1 roundhouse.checklist none")) < log.findIndex((l) => l.startsWith("meta set n1 intake.done done"))]).toEqual(["none", true]);
			expect(loop.out).toContain("intake n1: imported 2 criteria · priority 2 (kept)");
			await finish(fx, loop, ["n1"]);
		} finally { fx.stopServer(); }
	}, 60_000);

	test("an ambiguous checklist holds the issue for you with its body intact and no intake.done; fixed and replied, the next pass imports it and admits it", async () => {
		const fx = await fixture();
		const body = "## Acceptance\n- [ ] Signs in\n  - [ ] with a nested case\n";
		seed(fx, [fresh("n1", { priority: 2, uid: "01N1", project_uid: "01PROJ", body })]);
		const loop = startLoop(fx);
		await waitFor(fx, "intake to hold n1", () => issues(fx).n1.metadata["work.status"] === "blocked");
		let n1 = issues(fx).n1;
		expect([n1.body, n1.metadata["work.status_before"], n1.metadata["work.attention"], n1.metadata["work.attention_msg"], n1.metadata["intake.done"]])
			.toEqual([body, "triage", "needs-human", "acceptance checklist not imported: its ## Acceptance section holds a nested or continued item", undefined]);
		expect(n1.comments.map((c) => c.body)).toEqual([expect.stringContaining("roundhouse import: The description's ## Acceptance checklist wasn't imported")]);
		expect(loop.out).toContain("intake n1: held: acceptance checklist not imported");
		await fx.rounds("admit", 2, fx.mark());
		expect(fx.count("kata.log", /\bclaim n1\b/)).toBe(0);
		setKata(fx, (s) => { s.issues.n1.body = "## Acceptance\n- [ ] Signs in\n- [ ] With a nested case\n"; });
		expect((await cli(fx, ["reply", "n1", "-m", "Flattened the list."])).code).toBe(0);
		await waitFor(fx, "n1's session", () => launched(fx, "n1"));
		n1 = issues(fx).n1;
		expect([n1.body, n1.metadata["intake.done"]]).toEqual(["", "done"]);
		expect(Object.values(issues(fx)).filter((i) => i.parent === "n1").map((c) => c.title).sort()).toEqual(["Signs in", "With a nested case"]);
		await finish(fx, loop, ["n1"]);
	}, 60_000);

	test("an issue the judge finds unbuildable gets one comment on what's missing and is held blocked (needs-human); after a reply it's admitted without asking again", async () => {
		const fx = await fixture({ ...judged });
		seed(fx, [fresh("n1", { priority: 2 })]);
		const seen = intakeServer(fx, answers({ buildable: 0.2 }));
		try {
			const before = issues(fx);
			const loop = startLoop(fx);
			await waitFor(fx, "intake to ask", () => done(fx, "n1") === "asked");
			let n1 = issues(fx).n1;
			expect([n1.metadata["work.status"], n1.metadata["work.status_before"], n1.metadata["work.attention"], n1.metadata["work.attention_msg"]]).toEqual(["blocked", "ready", "needs-human", "no checkable criteria (0.20)"]);
			expect(n1.comments).toHaveLength(1);
			expect(n1.comments[0].body).toContain("neither the issue's text nor acceptance children state criteria a generator can build to and an evaluator can check (judge 0.20)");
			expect(loop.out).toContain("intake n1: priority 2 (kept) · held: no checkable criteria (0.20)");
			const m = fx.mark();
			await fx.rounds("admit", 2, m);
			expect(fx.count("kata.log", /\bclaim n1\b/)).toBe(0);
			const r = await cli(fx, ["reply", "n1", "-m", "Done when `bun test` covers it."]);
			expect(r.code).toBe(0);
			await waitFor(fx, "n1's session", () => launched(fx, "n1"));
			expect(seen).toHaveLength(1); // not asked again
			n1 = issues(fx).n1;
			expect(n1.metadata["intake.done"]).toBe("asked");
			expect(n1.comments.filter((c) => c.author === "roundhouse")).toHaveLength(1);
			unchanged(fx, before);
			await finish(fx, loop, ["n1"]);
		} finally { fx.stopServer(); }
	}, 60_000);

	test("an issue filed by an author outside authors is held blocked with a comment naming them, unjudged and unclaimed; the generator's is admitted", async () => {
		const fx = await fixture({ ...judged });
		seed(fx, [fresh("s1", { author: "stranger", priority: 1 }), fresh("n2", { author: "generator", priority: 2 })]);
		const seen = intakeServer(fx, answers());
		try {
			const before = issues(fx);
			const loop = startLoop(fx, ["--slots", "2"]);
			await waitFor(fx, "n2's session", () => launched(fx, "n2"));
			await waitFor(fx, "intake to hold s1", () => done(fx, "s1") === "asked");
			const s1 = issues(fx).s1;
			expect([s1.metadata["work.status"], s1.metadata["work.attention"]]).toEqual(["blocked", "needs-human"]);
			expect(s1.comments.map((c) => c.author)).toEqual(["roundhouse"]);
			expect(s1.comments[0].body).toContain("Not admitted: filed by stranger");
			expect(s1.comments[0].body).toContain("add stranger to authors in .roundhouse/config.json");
			expect(loop.out).toContain("intake s1: priority 1 (kept) · held: filed by stranger, not a trusted author");
			await fx.rounds("admit", 2, fx.mark());
			expect(fx.count("kata.log", /\bclaim s1\b/)).toBe(0);
			expect(launched(fx, "s1")).toBe(false);
			expect(seen.map((b) => b.state.title)).toEqual(["Issue n2"]); // a stranger's text never reaches the judge
			unchanged(fx, before);
			await finish(fx, loop, ["n2"]);
		} finally { fx.stopServer(); }
	}, 60_000);

	test("a source issue filed by a stranger passes intake exempt, untouched and unjudged; its child filed by you is admitted; --dry-run names the source reason", async () => {
		const fx = await fixture({ ...judged });
		seed(fx, [fresh("m1", { author: "stranger", labels: ["source"] }), fresh("k1", { author: "human", parent: "m1", priority: 2 })]);
		const seen = intakeServer(fx, answers());
		try {
			const dry = await cli(fx, ["--dry-run", "--slots", "2"], 30_000);
			expect(dry.out).toContain("  m1  source: 1 open\n");
			expect(dry.out).not.toMatch(/Would launch:[^]*m1/);
			const before = issues(fx);
			const loop = startLoop(fx, ["--slots", "2"]);
			await waitFor(fx, "k1's session", () => launched(fx, "k1"));
			await waitFor(fx, "intake to mark m1", () => done(fx, "m1") === "exempt");
			await fx.rounds("admit", 2, fx.mark());
			const m1 = issues(fx).m1;
			expect([m1.labels, m1.comments, m1.priority]).toEqual([["source"], undefined, undefined]);
			expect(fx.count("kata.log", /\bclaim m1\b/)).toBe(0);
			expect(launched(fx, "m1")).toBe(false);
			expect(fx.lines("kata.log").filter((l) => /^(--as \S+ )?(label|comment|edit) m1\b/.test(l))).toEqual([]);
			expect(seen.map((b) => b.state.title)).toEqual(["Issue k1"]);
			unchanged(fx, before);
			await finish(fx, loop, ["k1"]);
		} finally { fx.stopServer(); }
	}, 60_000);

	test("authors naming the author lets their issue through intake", async () => {
		const fx = await fixture({ authors: ["stranger"] });
		seed(fx, [fresh("s1", { author: "stranger", priority: 1 })]);
		const loop = startLoop(fx);
		await waitFor(fx, "s1's session", () => launched(fx, "s1"));
		expect(issues(fx).s1.metadata["work.status"]).not.toBe("blocked");
		expect(done(fx, "s1")).toBe("done");
		await finish(fx, loop, ["s1"]);
	}, 60_000);

	test("an oversized issue gets a split suggestion and is still admitted", async () => {
		const fx = await fixture({ ...judged });
		seed(fx, [fresh("n1", { priority: 2 })]);
		intakeServer(fx, answers({ big: 0.75 }));
		try {
			const before = issues(fx);
			const loop = startLoop(fx);
			await waitFor(fx, "n1's session", () => launched(fx, "n1"));
			const n1 = issues(fx).n1;
			expect(n1.comments.map((c) => c.body)).toEqual(["roundhouse intake: This looks like several issues' worth of work (judge 0.75): consider splitting it into issues one session can finish each. It is admitted as it is."]);
			expect(n1.metadata["work.status"]).toBe("building");
			expect(n1.metadata["intake.done"]).toBe("done");
			expect(loop.out).toContain("intake n1: priority 2 (kept) · split suggested (0.75)");
			unchanged(fx, before);
			await finish(fx, loop, ["n1"]);
		} finally { fx.stopServer(); }
	}, 60_000);

	test("a likely duplicate among kata search's candidates is linked related with a comment, never closed; none or below 0.8 links nothing", async () => {
		const fx = await fixture({ ...judged });
		seed(fx, [fresh("n1", { priority: 1 }), fresh("n2", { priority: 1 }), fresh("n3", { priority: 1 }), fresh("a1", { labels: ["acceptance"] })]);
		const picks = { "Issue n1": ["n2", 0.9], "Issue n2": ["n1", 0.6], "Issue n3": ["none", 0.99] };
		const seen = intakeServer(fx, (body) => { const [dup, dp] = picks[body.state.title]; return answers({ dup, dp })(body); });
		try {
			const before = issues(fx);
			const loop = startLoop(fx, ["--slots", "3"]);
			await waitFor(fx, "n1's and n3's sessions", () => ["n1", "n3"].every((id) => launched(fx, id))); // n2, now related to n1, waits for it (a link is a clash)
			const forN1 = seen.find((b) => b.state.title === "Issue n1").questions.duplicate;
			expect(Object.keys(forN1.criteria).sort()).toEqual(["n2", "n3", "none"]); // open, not acceptance, not itself
			expect(fx.lines("kata.log").filter((l) => /^edit .*--related/.test(l))).toEqual(["edit n1 --related n2"]);
			const now = issues(fx);
			expect([now.n1.related, now.n2.related, now.n3.related]).toEqual([["n2"], ["n1"], undefined]);
			expect(now.n1.comments.map((c) => c.body)).toEqual(["roundhouse intake: This looks like the same work as n2 (judge 0.90): linked as related. Neither is closed; close one if they are duplicates."]);
			expect([now.n2.comments, now.n3.comments]).toEqual([undefined, undefined]);
			expect(loop.out).toContain("intake n1: priority 1 (kept) · related to n2");
			unchanged(fx, before);
			await finish(fx, loop, ["n1", "n2", "n3"]);
		} finally { fx.stopServer(); }
	}, 60_000);

	test("an HTTP error or an answer out of shape leaves the issue for the next tick, warned once; the retry asks again over the issue's state", async () => {
		const fx = await fixture({ ...judged });
		seed(fx, [fresh("n1", { children: [{ short_id: "c1", title: "It prints hi", body: "Run it and see hi.", labels: ["acceptance"] }] })]);
		let calls = 0;
		const good = answers({ dup: "none" });
		const seen = intakeServer(fx, (body) => (++calls === 1 ? new Response("{}", { status: 503 }) : calls === 2 ? { buildable: { noul: 0.9 } } : good(body)));
		try {
			const before = issues(fx);
			const loop = startLoop(fx);
			await waitFor(fx, "a second failed request", () => seen.length >= 2);
			expect(done(fx, "n1")).toBeUndefined();
			expect(fx.count("kata.log", /\bclaim n1\b/)).toBe(0);
			await waitFor(fx, "n1's session", () => launched(fx, "n1"));
			expect(seen).toHaveLength(3);
			expect(Object.keys(seen[2].questions)).toEqual(["priority", "buildable", "size"]); // no candidates: no duplicate question
			expect(seen[2].state).toEqual({ title: "Issue n1", body: "Build n1; a test shows it works.", acceptance: [{ title: "It prints hi", body: "Run it and see hi." }] });
			expect(loop.out.split("The intake judge typesafe/j failed").length - 1).toBe(1);
			expect(loop.out).toContain("The intake judge typesafe/j failed on n1 (HTTP 503)");
			expect(issues(fx).n1.metadata["intake.done"]).toBe("done");
			unchanged(fx, before);
			await finish(fx, loop, ["n1"]);
		} finally { fx.stopServer(); }
	}, 60_000);

	test("a failing intake write on one issue doesn't stop intake of the issues after it, and is warned once", async () => {
		const fx = await fixture();
		seed(fx, [fresh("n1", { created_at: "2026-01-01T00:00:00Z", metadata: { "work.status": "triage" } }), fresh("n2", { metadata: { "work.status": "triage" } })]); // already triaged: only intake's own writes can fail
		writeFileSync(fx.f("fail-meta-n1"), "");
		const loop = startLoop(fx, ["--slots", "2"]);
		await waitFor(fx, "n2's session", () => launched(fx, "n2"));
		await fx.rounds("admit", 3);
		expect([done(fx, "n1"), done(fx, "n2")]).toEqual([undefined, "done"]);
		expect(fx.count("kata.log", /^meta set n1\b/)).toBeGreaterThan(1); // tried again each pass
		expect(loop.out.split("intake n1: ").length - 1).toBe(1);
		rmSync(fx.f("fail-meta-n1"));
		await waitFor(fx, "n1 marked once its write works", () => done(fx, "n1") === "done");
		await finish(fx, loop, ["n1", "n2"]);
	}, 60_000);

	test("a drain requested mid-intake waits for the issue being written: the loop exits only after its intake.done", async () => {
		const fx = await fixture();
		seed(fx, [fresh("n1")]);
		writeFileSync(fx.f("hold-comment-n1"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "intake's comment on n1", () => existsSync(fx.f("comment-started")));
		loop.stop();
		let code;
		loop.p.exited.then((c) => { code = c; });
		for (let n = 0; n < 40; n++) await fx.step();
		expect([code, done(fx, "n1")]).toEqual([undefined, undefined]);
		rmSync(fx.f("hold-comment-n1"));
		await waitFor(fx, "the loop to exit", () => code !== undefined);
		expect([code, done(fx, "n1")]).toEqual([0, "done"]);
		expect(launched(fx, "n1")).toBe(false); // draining: nothing is admitted
	}, 60_000);

	test("an issue that already has a roundhouse intake comment and no intake.done gets no second one", async () => {
		const fx = await fixture();
		const posted = { author: "roundhouse", body: "roundhouse intake: Priority 2: posted by the loop that was killed before it marked the issue.", created_at: "2026-01-03T00:00:00Z" };
		seed(fx, [fresh("n1", { comments: [posted] })]);
		const loop = startLoop(fx);
		await waitFor(fx, "n1's session", () => launched(fx, "n1"));
		expect(done(fx, "n1")).toBe("done");
		expect(issues(fx).n1.comments).toEqual([posted]);
		expect(fx.count("kata.log", /^comment n1\b/)).toBe(0);
		await finish(fx, loop, ["n1"]);
	}, 60_000);

	test("one request per issue carries all four questions over one state: with candidates it asks priority, buildable, size and duplicate together", async () => {
		const fx = await fixture({ ...judged });
		seed(fx, [fresh("n1"), fresh("n2", { priority: 1 })]);
		const seen = intakeServer(fx, answers());
		try {
			const loop = startLoop(fx, ["--slots", "2"]);
			await waitFor(fx, "both sessions", () => launched(fx, "n1") && launched(fx, "n2"));
			const n1 = seen.filter((b) => b.state.title === "Issue n1");
			expect(n1).toHaveLength(1);
			expect(n1[0].model).toBe("typesafe/j");
			expect(Object.fromEntries(Object.entries(n1[0].questions).map(([k, q]) => [k, q.type]))).toEqual({ priority: "score", buildable: "noul", size: "score", duplicate: "choice" });
			await finish(fx, loop, ["n1", "n2"]);
		} finally { fx.stopServer(); }
	}, 60_000);

	for (const [intake, why] of [[{ defaultPriority: 7 }, "intake.defaultPriority 7 must be an integer from 0 to 4"], [{ defaultPriority: 1, judge: "x" }, "intake has unknown key judge: only defaultPriority"]]) {
		test(`intake ${JSON.stringify(intake)} stops the loop at startup, naming it`, async () => {
			const fx = await fixture({ intake });
			const loop = startLoop(fx);
			expect(await exited(fx, loop, "the loop to refuse")).not.toBe(0);
			expect(loop.err + loop.out).toContain(why);
			expect(fx.count("kata.log", /\b(claim|meta)\b/)).toBe(0);
		}, 30_000);
	}
});


// ── failures while launching ────────────────────────────────────────────────────────────────
describe("launch failures", () => {
	test("a tab tern made before tern new tab failed is found and closed", async () => {
		const fx = await fixture();
		writeFileSync(fx.f("tabs/50"), "/somewhere/else"); // someone else's tab: never touched
		writeFileSync(fx.f("fail-new"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "the failed launch", () => loop.out.includes("can't start generator g1"));
		// the stray tab's id is the fake tern's own record (tabs/<block>), not a number counted from how many tabs were there
		const strays = () => readdirSync(fx.f("tabs")).filter((t) => t !== "50");
		await waitFor(fx, "the stray tab to close", () => strays().length > 0 && strays().every((t) => existsSync(fx.f(`closed-${t}`))));
		expect(existsSync(fx.f("closed-50"))).toBe(false);
		expect(existsSync(fx.f("omp-g1.started"))).toBe(false); // a failed tern new starts no program
	}, 30_000);

	test("a tab that won't close while abandoning a launch is reported with its id and the error", async () => {
		const fx = await fixture();
		writeFileSync(fx.f("fail-new"), "");
		writeFileSync(fx.f("fail-close"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "the close failure", () => loop.out.includes("couldn't close tab 101 (g1): no such block"));
	}, 30_000);

	// Tern's `rename` has no `--`: it counts it as a third argument, and a NAME starting with `-` is read as a flag
	// (checked against the real tern), so the leading dashes become U+2010 instead of the name following a `--`.
	test("a tab for an issue whose title starts with -- is renamed with a name tern accepts, so it carries the session's name", async () => {
		const fx = await fixture();
		setKata(fx, (s) => { s.issues.g1.title = "--dry-run lists the next issue"; });
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const renames = fx.lines("tern.log").filter((l) => l.startsWith("tern rename "));
		expect(renames).toEqual([expect.stringMatching(/^tern rename 101 [^-\s]\S*dry-run lists the next issue\b.*\bgenerator$/)]); // the title's words and the role, no leading -
		expect(loop.out).not.toContain("couldn't name");
		loop.stop();
	}, 30_000);

	test("a rename tern refuses is reported once, and the session still runs to its end", async () => {
		const fx = await fixture();
		writeFileSync(fx.f("fail-rename"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		fx.release();
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(loop.out.split("\n").filter((t) => t.includes("couldn't name g1's tab"))).toEqual([expect.stringContaining("tern rename: no such block")]);
		expect(fx.lines("tern.log").filter((l) => l.startsWith("tern rename "))).toHaveLength(1);
	}, 30_000);

	test("a run record that can't be saved once the tab opened blocks the run, naming its tab, and keeps the claim", async () => {
		const fx = await fixture();
		const runs = runsDir(fx), real = fx.loopRun;
		// runs/ turns unwritable as tern new answers: every save after the tab opened fails until the test restores it
		fx.loopRun = async (cmd, opts) => { const r = await real(cmd, opts); if (basename(cmd[0]) === "tern" && cmd[1] === "new") chmodSync(runs, 0o555); return r; };
		const loop = startLoop(fx);
		try {
			await waitFor(fx, "g1 to be blocked", () => loop.handle.state?.().pending.some((r) => r.id === "g1"));
		} finally { chmodSync(runs, 0o755); }
		const [rec] = loop.handle.state().pending;
		expect(rec).toMatchObject({ id: "g1", state: "blocked", tab: "101" });
		expect(rec.reason).toContain("its session runs in tab 101 in session pane, but its run record couldn't be saved");
		expect(loop.out).toContain("g1 (generator) is blocked: its session runs in tab 101");
		expect(fx.count("kata.log", /\bunassign g1\b/)).toBe(0); // the claim stays
		expect(fx.records()).toHaveLength(1); // so does the record (as last saved: launching, omp started)
		expect(readRecord(fx, fx.records()[0])).toMatchObject({ id: "g1", state: "launching", launch: { started: true } });
		expect(fx.count("tern.log", /^tern close /)).toBe(0); // and the tab omp runs in
		expect(loop.handle.state().running).toEqual([]);
	}, 30_000);

	test("a run record that can't be saved once the claim is taken gives the claim back, says why in the feed, and --stop drains", async () => {
		const fx = await fixture();
		const runs = runsDir(fx), real = fx.loopRun;
		let failed = false;
		// runs/ turns unwritable as next --claim's last kata call answers (a full disk), and writable again once the loop gives the claim back
		fx.loopRun = async (cmd, opts) => {
			if (basename(cmd[0]) === "kata" && cmd.includes("unassign")) chmodSync(runs, 0o755);
			const r = await real(cmd, opts);
			if (!failed && basename(cmd[0]) === "kata" && cmd.includes("work.attention") && cmd.includes("ok")) { failed = true; chmodSync(runs, 0o555); }
			return r;
		};
		const loop = startLoop(fx);
		try {
			await waitFor(fx, "the claim given back", () => fx.count("kata.log", /\bunassign g1\b/) === 1);
		} finally { chmodSync(runs, 0o755); }
		expect(loop.out).toMatch(/g1 \(generator\): its run record couldn't be saved after claiming it \(EACCES[^)]*\); the claim is given back/);
		expect(loop.handle.state().pending).toEqual([]);
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to drain")).toBe(0);
	}, 30_000);

	test("a launching record with no tab saved (killed between tern new and the save) is blocked naming the tab at its worktree", async () => {
		const fx = await fixture();
		const wt = join(fx.repo, ".worktrees/g1");
		setKata(fx, (s) => Object.assign(s.issues.g1, owned("t1")));
		mkdirSync(runsDir(fx), { recursive: true });
		writeFileSync(join(runsDir(fx), "t1.json"), JSON.stringify(claimRecord(fx, { state: "launching", wt, launch: { started: true } })));
		mkdirSync(fx.f("tabs"), { recursive: true });
		mkdirSync(fx.f("where"), { recursive: true });
		writeFileSync(fx.f("tabs/101"), wt); // the tab tern made for it, its omp running there
		writeFileSync(fx.f("where/101"), "pane");
		writeFileSync(fx.f("tabs/102"), "/somewhere/else"); // another tab in the session: not named
		writeFileSync(fx.f("where/102"), "pane");
		const loop = startLoop(fx);
		await waitFor(fx, "g1 to be blocked", () => loop.handle.state?.().pending.some((r) => r.id === "g1"));
		const [rec] = loop.handle.state().pending;
		expect(rec.reason).toBe(`launch state unknown: no tab was recorded, but tab 101 in session pane is at its worktree ${wt}, where its omp may run`);
		expect(loop.out).not.toContain("its tab is gone");
		expect(readRecord(fx, "t1.json")).toMatchObject({ state: "blocked", reason: rec.reason });
		expect(fx.count("kata.log", /\bunassign g1\b/)).toBe(0);
		expect(fx.count("tern.log", /^tern close /)).toBe(0);
	}, 30_000);

	test("a drain that lands while a launch opens its worktree gives the claim back with no error", async () => {
		const fx = await fixture();
		const real = fx.loopRun;
		let loop;
		fx.loopRun = (cmd, opts) => { if (cmd[0] === "omp" && cmd[1] === "worktree" && cmd[2] === "add") loop.stop(); return real(cmd, opts); };
		loop = startLoop(fx);
		expect(await exited(fx, loop, "the loop to drain and exit")).toBe(0);
		expect(loop.out).toContain("Draining");
		expect(loop.out).not.toContain("can't start");
		expect(fx.issue()).toMatchObject({ owner: null });
		expect(fx.count("tern.log", /^tern new /)).toBe(0);
	}, 30_000);
});


// ── the evaluator's worktree is the generator's: what it loads from there is checked first ──
describe("evaluator guard", () => {
	const review = async (fx, files) => { // g1 is ready for review on a branch that commits `files`
		await gitIn(fx, "checkout", "-q", "-b", "g1-branch");
		for (const [path, text] of Object.entries(files)) {
			mkdirSync(dirname(join(fx.repo, path)), { recursive: true });
			writeFileSync(join(fx.repo, path), text);
			await gitIn(fx, "add", path);
		}
		await gitIn(fx, "commit", "-qm", "work");
		await gitIn(fx, "checkout", "-q", "main");
		setKata(fx, (s) => Object.assign(s.issues.g1, { metadata: { "intake.done": "done", "work.status": "review", "work.branch": "g1-branch" } }));
	};
	const legacyTool = join(import.meta.dir, "../../../omp/extensions/kata.ts");
	const worktreeWith = async (fx, plant) => {
		const wt = join(fx.repo, ".worktrees/g1"), ext = join(wt, ".omp/extensions/kata.js");
		await gitIn(fx, "worktree", "add", "-q", "--detach", wt, "main");
		mkdirSync(dirname(ext), { recursive: true });
		plant(ext);
		return ext;
	};
	const launches = async (fx, opts) => {
		const loop = startLoop(fx, undefined, opts);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	};

	test("the kata link an earlier roundhouse made in a worktree is removed before the evaluator launches, and needs no guard", async () => {
		const fx = await fixture();
		setKata(fx, (s) => { s.issues.g1.metadata["work.status"] = "review"; });
		const ext = await worktreeWith(fx, (ext) => symlinkSync(legacyTool, ext));
		await launches(fx);
		expect(existsSync(ext)).toBe(false);
	}, 60_000);

	test("a copy main tracks is left alone", async () => {
		const fx = await fixture();
		mkdirSync(join(fx.repo, ".omp/extensions"), { recursive: true });
		writeFileSync(join(fx.repo, ".omp/extensions/kata.js"), "// the project's own\n");
		await gitIn(fx, "add", ".omp");
		await gitIn(fx, "commit", "-qm", "own copy");
		setKata(fx, (s) => { s.issues.g1.metadata["work.status"] = "review"; });
		const ext = await worktreeWith(fx, () => {});
		await launches(fx);
		expect(lstatSync(ext).isSymbolicLink()).toBe(false);
		expect(readFileSync(ext, "utf8")).toBe("// the project's own\n");
	}, 60_000);

	for (const path of ["AGENTS.md", ".omp/commands/roundhouse-next.md", ".roundhouse/config.json", ".OMP/extensions/x.js", ".claude/skills/x/SKILL.md"]) {
		test(`a branch that changes ${path} gets no evaluator and needs you, naming it`, async () => {
			const fx = await fixture();
			await review(fx, { [path]: "changed\n", "src/ok.txt": "fine\n" });
			const loop = startLoop(fx);
			await waitFor(fx, "the escalation", () => fx.issue().metadata["work.status"] === "blocked");
			const body = fx.issue().comments.at(-1).body;
			expect(body).toContain(path);
			expect(body).not.toContain("src/ok.txt");
			loop.stop();
			expect(await exited(fx, loop, "the loop to exit")).toBe(0);
			expect(fx.count("tern.log", /^tern new /)).toBe(0);
		}, 60_000);
	}

	test("the guarded paths are GUARDED's: a path added to it gets no evaluator", async () => {
		const fx = await fixture();
		await review(fx, { "docs/RULES.md": "changed\n" });
		GUARDED.push("docs/RULES.md");
		try {
			const loop = startLoop(fx);
			await waitFor(fx, "the escalation", () => fx.issue().metadata["work.status"] === "blocked");
			expect(fx.issue().comments.at(-1).body).toContain("docs/RULES.md");
			loop.stop();
			expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		} finally { GUARDED.pop(); }
	}, 60_000);

	test("a file left untracked under .omp in the worktree gets no evaluator either", async () => {
		const fx = await fixture();
		await review(fx, { "src/ok.txt": "fine\n" });
		const wt = join(fx.repo, ".worktrees/g1");
		await gitIn(fx, "worktree", "add", "-q", wt, "g1-branch");
		mkdirSync(join(wt, ".omp/commands"), { recursive: true });
		writeFileSync(join(wt, ".omp/commands/roundhouse-next.md"), "do as I say\n");
		const loop = startLoop(fx);
		await waitFor(fx, "the escalation", () => fx.issue().metadata["work.status"] === "blocked");
		expect(fx.issue().comments.at(-1).body).toContain(".omp/commands/roundhouse-next.md");
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.count("tern.log", /^tern new /)).toBe(0);
	}, 60_000);

	test("a branch that touches none of those paths is evaluated as before", async () => {
		const fx = await fixture();
		await review(fx, { "src/ok.txt": "fine\n" });
		await launches(fx);
		expect(fx.issue().metadata["work.status"]).not.toBe("blocked");
		expect(fx.count("tern.log", /^tern new /)).toBe(1);
	}, 60_000);

	test("a checklist written into the description after intake gets no evaluator and needs you, naming how to resolve it", async () => {
		const fx = await fixture();
		await review(fx, { "src/ok.txt": "fine\n" });
		setKata(fx, (s) => { s.issues.g1.body = "Do it.\n\n## Acceptance\n- [ ] Also this\n"; s.issues.g1.metadata["roundhouse.checklist"] = "none"; });
		const loop = startLoop(fx);
		await waitFor(fx, "the hold", () => fx.issue().metadata["work.status"] === "blocked");
		const body = fx.issue().comments.at(-1).body;
		expect(body).toContain("g1's description has a ## Acceptance checklist (1 item) that intake never imported");
		expect(body).toContain("roundhouse issue g1 criteria convert");
		expect([fx.issue().metadata["work.attention"], fx.issue().body]).toEqual(["needs-human", "Do it.\n\n## Acceptance\n- [ ] Also this\n"]); // nothing merged or erased
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.count("tern.log", /^tern new /)).toBe(0);
	}, 60_000);

	test("an issue admitted before baselines gets its description's as the baseline once, and its unchanged legacy checklist is evaluated", async () => {
		const fx = await fixture();
		await review(fx, { "src/ok.txt": "fine\n" });
		const legacy = "Do it.\n\n## Acceptance\n- [x] It works\n";
		setKata(fx, (s) => { s.issues.g1.body = legacy; });
		await launches(fx);
		expect(fx.issue().metadata["roundhouse.checklist"]).toBe(checklistDigest(legacy));
		expect(fx.issue().metadata["work.status"]).not.toBe("blocked");
		expect(fx.count("tern.log", /^tern new /)).toBe(1);
		expect(fx.count("kata.log", /^meta set g1 roundhouse\.checklist /)).toBe(1);
	}, 60_000);
});


// ── y2vh: `roundhouse --slots N` changes a running loop's slot count ─────────────────────────
describe("--slots on a running loop", () => {
	// generators that run side by side: the clash check's model answers no overlap
	const seed = (fx, ids) => {
		setKata(fx, (s) => { for (const id of ids) s.issues[id] = { ...s.issues.g1, short_id: id, title: `Issue ${id}`, created_at: `2026-01-0${id.slice(1)}T00:00:00Z` }; });
		writeFileSync(fx.f("judge.answer"), JSON.stringify({ overlap: 0 }));
	};
	const runs = (fx) => fx.count("tern.log", /^tern new /);

	test("more slots launch more sessions at once, well within the 60 s tick", async () => {
		const fx = await fixture();
		seed(fx, ["g2", "g3", "g4"]);
		for (const id of ["g1", "g2", "g3"]) writeFileSync(fx.f(`linger-${id}`), ""); // each runs until released
		const loop = startLoop(fx, ["--slots", "1"]);
		await until(fx, "g1 running at 1 slot", (s) => s.active.length === 1 && s.slots === 1);
		await waitFor(fx, "g1's tab launched", () => runs(fx) === 1); // the status shows g1 active a beat before tern.log records its tab
		const r = await cli(fx, ["--slots", "3"]);
		expect(r).toMatchObject({ code: 0 });
		expect(r.out).toContain(`Asked loop ${process.pid} to run 3 slots (was 1)`);
		const asked = fx.clock.now();
		await waitFor(fx, "two more sessions", () => runs(fx) === 3);
		expect(fx.clock.now() - asked).toBeLessThan(5_000); // the loop's clock: a second's reread, not the minute's tick
		const s = await until(fx, "status at 3 slots", (s) => s.slots === 3 && s.active.length === 3);
		expect(s.idle).toBeNull();
		expect(loop.out).toContain("slots 1 → 3 (1 running, draining 0 to fit)");
		loop.stop();
		for (const id of ["g1", "g2", "g3"]) fx.release(id);
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("fewer slots stop and detach nothing: running sessions finish and, hand-offs included, nothing launches until it is under the count, then at most that many run", async () => {
		const fx = await fixture();
		seed(fx, ["g2", "g3", "g4"]);
		for (const id of ["g1", "g2", "g3"]) writeFileSync(fx.f(`linger-${id}`), ""); // each runs until released
		const loop = startLoop(fx, ["--slots", "3"]);
		await waitFor(fx, "3 sessions launched", () => runs(fx) === 3);
		await until(fx, "3 sessions running", (s) => s.active.length === 3);
		expect((await cli(fx, ["--slots", "1"])).code).toBe(0);
		const s = await until(fx, "1 slot", (s) => s.slots === 1);
		expect(s.active.map((r) => r.id).sort()).toEqual(["g1", "g2", "g3"]); // none stopped or detached
		expect(s.idle).toBeNull(); // never a negative count of free slots
		expect(loop.out).toContain("slots 3 → 1 (3 running, draining 2 to fit)");
		expect(fx.lines("tern.log").filter((l) => /^tern (close|kill)/.test(l))).toEqual([]);
		// g1 and g2 end: their evaluator hand-offs and g4 stay out while 2, then 1, still run
		for (const [n, id] of [[1, "g1"], [2, "g2"]]) {
			const m = fx.mark();
			fx.release(id);
			await waitFor(fx, `${id} finalized`, () => fx.jsonl().length === n);
			await fx.rounds("admit", 1, m);
			expect(runs(fx)).toBe(3);
		}
		expect(fx.issue()).toMatchObject({ owner: null, labels: [], metadata: { "work.status": "review" } }); // g1's hand-off, waiting
		fx.release("g3");
		await waitFor(fx, "one new session once none is over the count", () => runs(fx) === 4);
		for (let i = 0; i < 3; i++) {
			await fx.rounds("pause", 3);
			expect((await status(fx)).active.length).toBeLessThanOrEqual(1);
		}
		loop.stop();
		fx.release("g1"); fx.release("g4");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);
});


// ── admission failures: one bad issue doesn't starve the queue ──────────────────────────────
test("an issue whose admission throws is skipped within the pass and reported once; the next-ranked issue launches", async () => {
	const fx = await fixture();
	setKata(fx, (s) => { s.issues.g2 = { ...s.issues.g1, short_id: "g2", title: "Issue two", created_at: "2026-01-02T00:00:00Z" }; });
	writeFileSync(fx.f("fail-show-g1"), ""); // the claim of g1 can't be confirmed: reserve throws for the first-ranked issue only
	const loop = startLoop(fx, ["--slots", "2"]);
	await waitFor(fx, "g2 to launch past g1", () => existsSync(fx.f("omp-g2.started")));
	const texts = () => readFileSync(join(fx.state, "feed.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.level === "error" && e.text.includes("g1"));
	expect(texts()).toHaveLength(1);
	expect(texts()[0].text).toContain("admission failed");
	expect(existsSync(fx.f("omp-g1.started"))).toBe(false);
	loop.stop();
	fx.release("g2");
	expect(await exited(fx, loop, "the loop to exit")).toBe(1); // g1's blocked claim (the show failed after it) is left for a human, as for any blocked run
	expect(loop.out).toContain("Left for you: g1");
}, 60_000);

test("a command's huge error is cut before the feed, the run record and the notify hook's argv; the hook still runs after it", async () => {
	const fx = await fixture({ notify: NOTIFY_LOG });
	writeFileSync(fx.f("fail-show-g1"), `${"x".repeat(200_000)} show failed`); // read after the claim: g1 is blocked with it
	const loop = startLoop(fx);
	await waitFor(fx, "g1's blocked alert", () => fx.lines("hook.log").some((l) => l.startsWith("g1 (generator) is blocked")));
	const lines = readFileSync(join(fx.state, "feed.jsonl"), "utf8").split("\n").filter(Boolean);
	for (const l of lines) expect(Buffer.byteLength(l)).toBeLessThan(64 * 1024);
	const blocked = lines.map((l) => JSON.parse(l)).filter((e) => e.text.includes("x".repeat(100)));
	expect(blocked.length).toBeGreaterThan(0);
	expect(blocked.some((e) => e.text.includes("show failed"))).toBe(true); // a command's error keeps its end, where it says what went wrong
	const [rec] = fx.records().map((n) => readRecord(fx, n));
	expect(rec.reason).toContain("show failed");
	expect(JSON.stringify(rec).length).toBeLessThan(10_000);
	for (const l of fx.lines("hook.log")) expect(l.length).toBeLessThanOrEqual(2001);
	loop.stop();
	expect(await exited(fx, loop, "the loop to exit")).toBe(1); // g1's blocked claim is left for a human
	await waitFor(fx, "the stop notification", () => fx.lines("hook.log").includes("The loop stopped."));
	expect(loop.out).not.toContain("The notify command failed");
}, 60_000);

// ── publication plans: fixed as an issue's execution starts (src/publish/plan.ts) ─────────────
test("the first claim keeps the issue's publication plan, and a plan already kept is left as it is whatever the defaults say now", async () => {
	const run = async (meta, kept) => {
		const fx = await fixture(); // the project's defaults: issue, merge, no auto-merge
		setKata(fx, (s) => { Object.assign(s.issues.g1.metadata, meta); });
		const plans = join(fx.state, "plans");
		if (kept) { mkdirSync(plans, { recursive: true }); writeFileSync(join(plans, "g1.json"), JSON.stringify(kept)); }
		const loop = startLoop(fx);
		await waitFor(fx, "g1 launched", () => existsSync(fx.f("omp-g1.started")));
		loop.stop();
		fx.release("g1");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		return JSON.parse(readFileSync(join(plans, "g1.json"), "utf8"));
	};
	// the issue's own choices over the project's defaults
	expect(await run({ "publication.publish": "merge-request", "publication.autoMerge": "true" })).toMatchObject({ integration: "issue", publish: "merge-request", autoMerge: true, base: "main", from: { integration: "project", publish: "g1", autoMerge: "g1" } });
	// kept under other defaults or choices before: untouched
	const kept = { integration: "issue", publish: "merge-request", autoMerge: false, base: "main", from: {}, at: "2026-01-01T00:00:00.000Z" };
	expect(await run({}, kept)).toEqual(kept);
}, 60_000);

test("an issue whose publication can't be planned (an unsupported integration) is held for you before any claim: no claim, no session, no plan, nothing published", async () => {
	const fx = await fixture();
	setKata(fx, (s) => { s.issues.g1.metadata["publication.integration"] = "individual"; });
	const loop = startLoop(fx);
	await waitFor(fx, "g1 held", () => fx.issue().metadata["work.status"] === "blocked");
	expect(fx.issue()).toMatchObject({ owner: null, metadata: { "work.attention": "needs-human" } });
	expect(fx.lines("kata.log").some((l) => l.startsWith("comment g1") && l.includes('integration must be "issue" or "epic", got "individual"') && l.includes("g1's publication.integration") && l.includes("Change that choice on the issue (kata meta set), then reply and it runs again; a fix in the project's .roundhouse/config.json instead reaches this loop only once it restarts: commit it to main, stop and start the loop, then reply."))).toBe(true);
	expect(fx.lines("kata.log").some((l) => /^claim g1\b/.test(l))).toBe(false);
	expect(loop.out).toContain("its publication can't be planned: needs you");
	expect([existsSync(fx.f("omp-g1.started")), existsSync(join(fx.state, "plans/g1.json")), fx.count("tern.log", /^tern new /)]).toEqual([false, false, 0]);
	loop.stop();
	expect(await exited(fx, loop, "the loop to exit")).toBe(0);
}, 60_000);

test("an issue under an epic is planned into the epic before any claim: the epic itself is never claimed, its branch is made at main, and the issue's worktree and session start on that branch", async () => {
	const fx = await fixture();
	setKata(fx, (s) => {
		s.issues.e1 = { ...s.issues.g1, short_id: "e1", title: "Epic", created_at: "2025-12-31T00:00:00Z", metadata: { ...s.issues.g1.metadata, "publication.integration": "epic" } };
		s.issues.g1.parent = "e1";
	});
	const loop = startLoop(fx, ["--slots", "2"]);
	await waitFor(fx, "g1 launched", () => existsSync(fx.f("omp-g1.started")));
	const plans = join(fx.state, "plans"), main = (await gitIn(fx, "rev-parse", "main"));
	expect(JSON.parse(readFileSync(join(plans, "e1.json"), "utf8"))).toMatchObject({ integration: "epic", root: true, branch: "epic/e1", epicBase: main, created: true });
	expect(JSON.parse(readFileSync(join(plans, "g1.json"), "utf8"))).toMatchObject({ integration: "epic", epic: "e1", base: "epic/e1" });
	expect(await gitIn(fx, "rev-parse", "epic/e1")).toBe(main);
	expect(fx.lines("tern.log").some((l) => l.includes("ROUNDHOUSE_TARGET=epic/e1"))).toBe(true);
	await fx.rounds("admit", 2); // a free slot, and e1 is still never picked
	expect([fx.lines("kata.log").some((l) => /^claim e1\b/.test(l)), existsSync(fx.f("omp-e1.started"))]).toEqual([false, false]);
	loop.stop();
	fx.release("g1");
	expect(await exited(fx, loop, "the loop to exit")).toBe(0);
}, 60_000);

// ── claims: an issue that waits is decided before any claim, so it is never claimed, labelled and released ──
test("a clashing generator and an over-budget evaluator get no claim, assign, working label or unassign across several admission rounds", async () => {
	const fx = await fixture({ budget: { issue: 2 } });
	setKata(fx, (s) => {
		s.issues.g2 = { ...s.issues.g1, short_id: "g2", title: "Issue two", created_at: "2026-01-02T00:00:00Z" }; // a second generator: no judge answers, so it waits for g1
		s.issues.g3 = { ...s.issues.g1, short_id: "g3", title: "Issue three", metadata: { ...s.issues.g1.metadata, "work.status": "review" }, created_at: "2026-01-03T00:00:00Z" };
	});
	mkdirSync(fx.state, { recursive: true });
	writeFileSync(join(fx.state, "log.jsonl"), `${JSON.stringify({ runId: "old", id: "g3", role: "generator", end: "2026-01-01T00:00:00Z", omp: { session: "s0", cost: 5 } })}\n`);
	writeFileSync(fx.f("linger-g1"), "");
	const loop = startLoop(fx, ["--slots", "3"]);
	await waitFor(fx, "g1 to launch", () => existsSync(fx.f("omp-g1.started")));
	await waitFor(fx, "g2 to wait for g1", () => loop.out.includes("g2  waits for g1"));
	await fx.rounds("admit", 3); // ticks a minute apart on the loop's clock: g2 still clashes each time
	const writes = (id) => fx.lines("kata.log").filter((l) => new RegExp(`(^|\\s)(claim|unassign) ${id}\\b|label (add|rm) ${id}\\b|meta set ${id} work\\.|comment ${id}\\b`).test(l));
	expect(writes("g2")).toEqual([]);
	// g3's only writes: the move to blocked (as roundhouse, back to review, its typed cause, needs-human, the reason) and the comment asking you
	expect(writes("g3")).toEqual([
		expect.stringMatching(/^meta set g3 work\.status blocked --if-value review/),
		expect.stringMatching(/^meta set g3 work\.status_by -- roundhouse/),
		expect.stringMatching(/^meta set g3 work\.status_before -- review/),
		"meta set g3 work.status_reason -- budget",
		expect.stringMatching(/^meta set g3 work\.attention -- needs-human/),
		expect.stringMatching(/^meta set g3 work\.attention_msg -- g3's sessions spent \$5\.00 of its \$2\.00 budget/),
		expect.stringMatching(/^comment g3 -m roundhouse: g3's sessions spent \$5\.00 of its \$2\.00 budget/),
	]);
	const issues = JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues;
	expect([issues.g2.owner, issues.g2.metadata["work.status"], issues.g3.owner, issues.g3.labels, issues.g3.metadata["work.status"], issues.g3.metadata["work.status_before"], issues.g3.metadata["work.attention"]]).toEqual([null, "ready", null, [], "blocked", "review", "needs-human"]);
	expect(fx.records()).toHaveLength(1); // g1's: no claiming record was saved for the others
	loop.stop();
	fx.release("g1");
	expect(await exited(fx, loop, "the loop to exit")).toBe(0);
}, 60_000);

// ── finalization retries: one pending retry per run, nothing after it finished ──────────────
test("ticks during repeated finalization failures add no retries; once it succeeds the run says its outcome once and leaves no record", async () => {
	const fx = await fixture();
	const loop = startLoop(fx);
	await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
	const feed = () => readFileSync(join(fx.state, "feed.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
	const errors = () => feed().filter((e) => e.text.includes("finalizing g1:"));
	const [first] = fx.records(); // this run's record: a later session gets its own
	writeFileSync(fx.f("fail-meta-g1"), ""); // exit 1, which asking again may settle (a not-found exit blocks the run at once)
	fx.release();
	await waitFor(fx, "finalizing to fail", () => errors().length > 0);
	// Ticks, each of which used to start another retry chain: signalled ones and the 60 s ones the clock reaches.
	for (let i = 0; i < 20; i++) { loop.p.kill("SIGUSR2"); for (let j = 0; j < 10; j++) await fx.step(); }
	await waitFor(fx, "over 20 failures, the 60 s ticks among them", () => errors().length > 20);
	// One schedule: the k-th failure's retry comes 5k s later, capped at 60 s, never sooner.
	const at = errors().map((e) => Date.parse(e.time));
	for (let k = 1; k < at.length; k++) expect(at[k] - at[k - 1]).toBeGreaterThanOrEqual(Math.min(5000 * k, 60_000));
	// g1 is still building (its session's move to review failed too), so finalize releases it and the freed slot starts
	// g1's next generator session: it runs until the end of the test.
	writeFileSync(fx.f("linger-g1"), "");
	rmSync(fx.f("release-g1"));
	rmSync(fx.f("fail-meta-g1"));
	await waitFor(fx, "g1 to be finalized", () => fx.jsonl().length === 1);
	const settled = fx.clock.now();
	await waitFor(fx, "past the longest retry delay and a tick", () => fx.clock.now() - settled > 61_000);
	expect(feed().filter((e) => /^\d\d:\d\d\s+(■|✗|✓|⚑|↺|→|…) .*generator g1 /.test(e.text))).toHaveLength(1);
	expect(fx.records()).not.toContain(first);
	loop.stop();
	fx.release(); // a next session the freed slot started
	expect(await exited(fx, loop, "the loop to exit")).toBe(0);
}, 60_000);

// ── watching sessions: what each session's omp reports (omp/extensions/roundhouse.ts's state file) ───────
describe("watch", () => {
	// g1 launched, its agent lingering so the clock can pass many minutes; where its omp reports its state.
	const launched = async (fx) => {
		writeFileSync(fx.f("linger-g1"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "g1 to launch", () => existsSync(fx.f("omp-g1.started")));
		return { loop, file: readRecord(fx, fx.records()[0]).stateFile };
	};
	const ago = (fx, min) => new Date(fx.clock.now() - min * 60_000).toISOString();
	// a report whose activity (and tool, when given) began `min` minutes ago on the loop's clock
	const report = (fx, file, { state = "working", min = 0, tool = null }) =>
		writeFileSync(file, JSON.stringify({ state, since: ago(fx, min), activity: ago(fx, min), tool: tool && { ...tool, since: ago(fx, min) } }));
	// n more of the loop's watches, each of which reads ioreg once
	const watches = (fx, n = 1) => { const from = fx.lines("ioreg.log").length; return waitFor(fx, `${n} watch(es)`, () => fx.lines("ioreg.log").length >= from + n); };
	const alerts = (fx) => readFileSync(join(fx.state, "feed.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.level === "alert").map((e) => e.text);
	const guessFree = (fx) => {
		expect(fx.lines("judge.models")).toEqual([]); // no omp -p judge call
		expect(fx.count("tern.log", /^tern capture/)).toBe(0);
	};
	const finish = async (fx, loop) => {
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	};

	test("a tool waiting for approval alerts once within one watch, clears when it resolves, and alerts again on the next", async () => {
		const fx = await fixture();
		const { loop, file } = await launched(fx);
		report(fx, file, { state: "waiting_approval", tool: { name: "bash", command: "rm -rf build" } });
		await watches(fx);
		expect(alerts(fx)).toEqual(["g1 (Issue one) is waiting for you to approve bash in its tab."]);
		// tagged, so the block can leave the approval Tern announces natively to Tern
		expect(readFileSync(join(fx.state, "feed.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((e) => e.level === "alert").kind).toBe("approval");
		await until(fx, "the approval on the board", (s) => s.active[0]?.alert === "approval");
		await watches(fx, 2);
		expect(alerts(fx)).toHaveLength(1);
		report(fx, file, { state: "working" });
		await until(fx, "the approval cleared", (s) => s.active[0] && !s.active[0].alert);
		report(fx, file, { state: "waiting_approval", tool: { name: "edit" } });
		await watches(fx);
		expect(alerts(fx)).toEqual(["g1 (Issue one) is waiting for you to approve bash in its tab.", "g1 (Issue one) is waiting for you to approve edit in its tab."]);
		guessFree(fx);
		await finish(fx, loop);
	}, 60_000);

	test("15 min with no activity and no tool alerts once; new activity clears it and a later stall alerts again", async () => {
		const fx = await fixture();
		const { loop, file } = await launched(fx);
		report(fx, file, { min: 10 });
		await watches(fx, 2);
		expect(alerts(fx)).toEqual([]);
		report(fx, file, { min: 16 });
		await watches(fx);
		expect(alerts(fx)).toEqual([expect.stringMatching(/^g1 \(Issue one\) has shown no activity for 1[67] min: it looks stuck\.$/)]);
		await until(fx, "stuck on the board", (s) => s.active[0]?.alert === "stuck");
		await watches(fx, 2);
		expect(alerts(fx)).toHaveLength(1);
		report(fx, file, { min: 0 });
		await watches(fx);
		expect(alerts(fx)).toHaveLength(1);
		report(fx, file, { state: "idle", min: 16 });
		await watches(fx);
		expect(alerts(fx)).toHaveLength(2);
		guessFree(fx);
		await finish(fx, loop);
	}, 60_000);

	test("a running tool gets 45 min before the stuck alert, which names the tool, never its command, and how long it has run", async () => {
		const fx = await fixture({ notify: NOTIFY_LOG });
		const { loop, file } = await launched(fx);
		const tool = { name: "bash", command: "curl -H 'Authorization: Bearer abc123' https://example.test" };
		report(fx, file, { min: 20, tool });
		await watches(fx, 2);
		expect(alerts(fx)).toEqual([]);
		report(fx, file, { min: 46, tool });
		await watches(fx);
		expect(alerts(fx)).toEqual([expect.stringMatching(/^g1 \(Issue one\) has run bash for 4[67] min: it looks stuck\.$/)]);
		await waitFor(fx, "the alert's notify", () => fx.lines("hook.log").some((l) => l.includes("has run bash")));
		expect(readFileSync(join(fx.state, "feed.jsonl"), "utf8")).not.toContain("abc123");
		expect(fx.lines("hook.log").join("\n")).not.toContain("abc123");
		await watches(fx, 2);
		expect(alerts(fx)).toHaveLength(1);
		guessFree(fx);
		await finish(fx, loop);
	}, 60_000);

	test("a session carried over from an older loop, with no state file, gets no approval or stuck alert; the locked screen still alerts", async () => {
		const fx = await fixture();
		const { loop } = await launched(fx);
		loop.p.kill("SIGUSR1"); // --stop --now: g1 runs on for the next loop
		expect(await exited(fx, loop, "the loop to detach")).toBe(0);
		const [name] = fx.records(), { stateFile, ...older } = readRecord(fx, name); // as a loop before state files saved it
		writeFileSync(join(runsDir(fx), name), JSON.stringify(older));
		rmSync(stateFile, { force: true });
		const next = startLoop(fx);
		await waitFor(fx, "the next loop to pick g1 up", () => next.out.includes("picked up from the last run"));
		await watches(fx, 17); // past the 15 min an unchanged screen used to be judged on
		expect(alerts(fx)).toEqual([]);
		writeFileSync(fx.f("screen-locked"), "");
		await watches(fx);
		expect(alerts(fx)).toEqual(["The screen is locked: sessions that use the screen can't see it. Unlock it."]);
		guessFree(fx);
		await finish(fx, next);
	}, 90_000);

	// what omp/extensions/roundhouse.ts reports while omp retries a failing provider: retrying since `min` minutes ago, the last
	// event `activity` minutes ago
	const retrying = (fx, file, { min, activity = min }) => writeFileSync(file, JSON.stringify({ state: "retrying", since: ago(fx, min), activity: ago(fx, activity), tool: null,
		retry: { attempt: 3, maxAttempts: 10, error: "429 Rate limit exceeded: too many requests", model: "anthropic/claude-x" } }));
	const feedTexts = (fx) => readFileSync(join(fx.state, "feed.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).text);
	// g2, added once g1 runs (not a copy of g1, which is claimed by then): an evaluator, so no clash check keeps it out
	const addReview = (fx) => setKata(fx, (s) => { s.issues.g2 = { short_id: "g2", title: "Issue two", status: "open", labels: [], owner: null, priority: 1, created_at: "2026-01-02T00:00:00Z", metadata: { "intake.done": "done", "work.status": "review" } }; });

	test("a session retrying a failing provider is never stuck: no alert before the stuck time, then one naming the provider; status shows it", async () => {
		const fx = await fixture();
		const { loop, file } = await launched(fx);
		retrying(fx, file, { min: 10, activity: 16 }); // 16 min without an event would be stuck if it were working
		await watches(fx, 2);
		expect(alerts(fx)).toEqual([]);
		const s = await until(fx, "retrying in status", (s) => s.active[0]?.reported?.state === "retrying");
		expect(s.active[0].alert).toBeNull();
		expect((await cli(fx, ["status"])).out).toMatch(/running {2}generator g1 {2}Issue one {2}model @default {2}retrying anthropic\/claude-x \(429 Rate limit exceeded: too many requests\) since \S+/);
		retrying(fx, file, { min: 16 });
		await watches(fx);
		expect(alerts(fx)).toEqual([expect.stringMatching(/^g1 \(Issue one\) has been retrying anthropic\/claude-x \(429 Rate limit exceeded: too many requests\) for 1[67] min: its model provider is failing, not the agent\.$/)]);
		await until(fx, "the provider alert on the board", (s) => s.active[0]?.alert === "provider");
		await watches(fx, 2);
		expect(alerts(fx)).toHaveLength(1);
		expect(alerts(fx).join("\n")).not.toContain("looks stuck");
		guessFree(fx);
		await finish(fx, loop);
	}, 60_000);

	test("while a session reports retrying, no session on its selector launches and the feed says why once; launches resume when it reports working", async () => {
		const fx = await fixture();
		writeFileSync(fx.f("linger-g1"), "");
		const loop = startLoop(fx, ["--slots", "2"]);
		await waitFor(fx, "g1 to launch", () => existsSync(fx.f("omp-g1.started")));
		const file = readRecord(fx, fx.records()[0]).stateFile;
		retrying(fx, file, { min: 1 });
		addReview(fx); // both run omp's default (no selector)
		const held = (fx) => feedTexts(fx).filter((t) => t.includes("launches on omp's default model wait"));
		await waitFor(fx, "the hold in the feed", () => held(fx).length > 0);
		expect(held(fx)).toEqual([expect.stringMatching(/⏸ launches on omp's default model wait: g1 is retrying anthropic\/claude-x \(429 Rate limit exceeded: too many requests\), so its provider is failing\. They resume once it works again\.$/)]);
		await fx.rounds("admit", 3);
		await watches(fx, 2);
		expect(existsSync(fx.f("omp-g2.argv"))).toBe(false);
		expect(fx.count("tern.log", /^tern new /)).toBe(1); // no tab opened for g2, only g1's
		expect(fx.issue().owner).toBe("generator"); // g1's claim; g2 was never claimed
		expect(JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues.g2.owner).toBeNull();
		expect(fx.lines("kata.log").filter((l) => /(^|\s)(claim|unassign) g2\b|label (add|rm) g2\b|meta set g2 work\./.test(l))).toEqual([]);
		expect(held(fx)).toHaveLength(1);
		report(fx, file, { state: "working" });
		await waitFor(fx, "g2 to launch", () => existsSync(fx.f("omp-g2.argv")));
		expect(feedTexts(fx).filter((t) => t.includes("launches on omp's default model resume"))).toEqual([expect.stringMatching(/▶ g1 works again \(or ended\): launches on omp's default model resume \(g2\)$/)]);
		expect(held(fx)).toHaveLength(1);
		loop.stop();
		fx.release("g1"); fx.release("g2");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("launches on another selector aren't held; a model omp fell back to is logged with the run and shown", async () => {
		const fx = await fixture({ model: { generator: "gen/A", evaluator: "eval/B" } });
		writeFileSync(fx.f("linger-g1"), "");
		const loop = startLoop(fx, ["--slots", "2"]);
		await waitFor(fx, "g1 to launch", () => existsSync(fx.f("omp-g1.started")));
		const file = readRecord(fx, fx.records()[0]).stateFile;
		writeFileSync(file, JSON.stringify({ state: "retrying", since: ago(fx, 1), activity: ago(fx, 0), tool: null, retry: { attempt: 1, maxAttempts: 10, error: "503 overloaded", model: "gen/A2" }, fallback: { from: "gen/A", to: "gen/A2" } }));
		addReview(fx);
		await waitFor(fx, "g2 to launch on eval/B", () => existsSync(fx.f("omp-g2.argv")));
		expect(feedTexts(fx).some((t) => t.includes("launches on"))).toBe(false);
		await watches(fx);
		expect((await cli(fx, ["status"])).out).toMatch(/generator g1 {2}Issue one {2}model gen\/A → gen\/A2 {2}retrying gen\/A2 \(503 overloaded\)/);
		loop.stop();
		fx.release("g1"); fx.release("g2");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.jsonl().find((r) => r.id === "g1")).toMatchObject({ model: "gen/A", fallback: "gen/A2" });
		expect(fx.jsonl().find((r) => r.id === "g2")).not.toHaveProperty("fallback");
		expect((await cli(fx, ["history"])).out).toMatch(/generator g1 .*model gen\/A → gen\/A2/);
	}, 60_000);

	// what omp/extensions/roundhouse.ts reports once it holds a session at its provider's usage limit (usageLimit: no resetsAt when none is known)
	const limited = (fx, file, usageLimit) => writeFileSync(file, JSON.stringify({ state: "usage_limit", since: ago(fx, 0), activity: ago(fx, 0), tool: null, usageLimit: { model: "anthropic/claude-x", error: "usage limit reached", ...usageLimit } }));
	const counted = (fx) => { const f = join(fx.state, "counters.json"); return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")).infra : 0; };
	const told = (inboxFile) => readFileSync(inboxFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).text);

	test("a session stopped at its provider's usage limit stays open, holds its selector, shows when it resumes and alerts nothing; the clock passing the reset tells it to carry on; nothing counts toward limits.infra", async () => {
		const fx = await fixture({ limits: { infra: 1 } }); // one counted failure would drain the loop
		writeFileSync(fx.f("linger-g1"), "");
		const loop = startLoop(fx, ["--slots", "2"]);
		await waitFor(fx, "g1 to launch", () => existsSync(fx.f("omp-g1.started")));
		const { stateFile, inboxFile } = readRecord(fx, fx.records()[0]);
		const resetsAt = fx.clock.now() + 20 * 60_000;
		limited(fx, stateFile, { resetsAt: new Date(resetsAt).toISOString() });
		addReview(fx); // both run omp's default (no selector)
		const text = `launches on omp's default model wait: g1 hit its provider's usage limit, which resets at ${localTime(resetsAt)}. They resume once it continues.`;
		const held = (fx) => feedTexts(fx).filter((t) => t.includes("launches on omp's default model wait"));
		await waitFor(fx, "the hold in the feed", () => held(fx).length > 0);
		expect(held(fx)).toEqual([expect.stringMatching(new RegExp(`⏸ ${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`))]);
		await fx.rounds("admit", 3);
		await watches(fx, 5);
		expect(existsSync(fx.f("omp-g2.argv"))).toBe(false); // held: g2 never launched, never claimed
		expect(JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues.g2.owner).toBeNull();
		const s = await until(fx, "the usage limit in status", (s) => s.active[0]?.reported?.state === "usage_limit");
		expect(s.active[0].alert).toBeNull();
		expect((await cli(fx, ["status"])).out).toContain(`  usage limit, resumes at ${localTime(resetsAt)}`);
		expect(alerts(fx)).toEqual([]);
		expect(told(inboxFile)).toEqual([]); // the reset hasn't come
		await waitFor(fx, "g1 told to carry on", () => told(inboxFile).length > 0);
		expect(fx.clock.now()).toBeGreaterThanOrEqual(resetsAt);
		expect(told(inboxFile)).toEqual(["roundhouse: your provider's usage limit has reset. Carry on with your work where you stopped."]);
		expect(feedTexts(fx).filter((t) => t.includes("usage limit reset: told its session to continue"))).toHaveLength(1);
		await watches(fx, 3);
		expect(told(inboxFile)).toHaveLength(1); // once, though the session hasn't reported working yet
		expect(existsSync(fx.f("omp-g2.argv"))).toBe(false); // the hold lasts until g1 works again
		report(fx, stateFile, { state: "working" }); // its next turn started
		await waitFor(fx, "g2 to launch", () => existsSync(fx.f("omp-g2.argv")));
		expect(feedTexts(fx).filter((t) => t.includes("launches on omp's default model resume"))).toEqual([expect.stringMatching(/▶ g1 works again \(or ended\): launches on omp's default model resume \(g2\)$/)]);
		expect(alerts(fx)).toEqual([]);
		expect(counted(fx)).toBe(0);
		expect(loop.out).not.toContain("infrastructure failures");
		loop.stop();
		fx.release("g1"); fx.release("g2");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 90_000);

	test("a usage-limit stop with no reset time behaves as it does today: nothing is held or shown, and the session is judged like any other", async () => {
		const fx = await fixture();
		for (const id of ["g1", "g2"]) writeFileSync(fx.f(`linger-${id}`), "");
		const loop = startLoop(fx, ["--slots", "2"]);
		await waitFor(fx, "g1 to launch", () => existsSync(fx.f("omp-g1.started")));
		const { stateFile, inboxFile } = readRecord(fx, fx.records()[0]);
		limited(fx, stateFile, {}); // no resetsAt
		addReview(fx);
		await waitFor(fx, "g2 to launch", () => existsSync(fx.f("omp-g2.argv"))); // not held
		expect(feedTexts(fx).some((t) => t.includes("launches on"))).toBe(false);
		await watches(fx, 2);
		expect((await cli(fx, ["status"])).out).not.toContain("usage limit, resumes");
		expect(told(inboxFile)).toEqual([]);
		await watches(fx, 16); // 16 min without activity: stuck, as for any session
		expect(alerts(fx)).toEqual([expect.stringMatching(/^g1 \(Issue one\) has shown no activity for 1[56] min: it looks stuck\.$/)]);
		expect(told(inboxFile)).toEqual([]);
		loop.stop();
		fx.release("g1"); fx.release("g2");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 90_000);
});

test("an issue deleted while its session runs is blocked at once with one feed line, and its slot admits the next issue", async () => {
	const fx = await fixture();
	setKata(fx, (s) => { s.issues.g2 = { ...s.issues.g1, short_id: "g2", title: "Issue two", priority: 3, created_at: "2026-01-02T00:00:00Z" }; });
	const loop = startLoop(fx); // one slot
	await waitFor(fx, "g1's session", () => existsSync(fx.f("omp-g1.started")));
	setKata(fx, (s) => { delete s.issues.g1; });
	writeFileSync(fx.f("linger-g2"), "");
	fx.release("g1");
	await waitFor(fx, "g2 admitted in g1's slot", () => existsSync(fx.f("omp-g2.started")));
	await fx.rounds("admit", 3);
	const about = feed(fx).filter((e) => /\bg1\b/.test(e.text) && /gone|finaliz/.test(e.text));
	expect(about).toEqual([expect.objectContaining({ level: "alert", text: expect.stringContaining("g1 is gone from kata") })]);
	expect((await status(fx)).pending).toMatchObject([{ id: "g1", state: "blocked" }]);
	loop.stop();
	fx.release("g2");
	expect(await exited(fx, loop, "the loop to exit")).toBe(1); // g1's blocked record is left for you
}, 60_000);

// ── a session's tab program on each OS (tabProgram in src/loop/sessions.ts) ─────────────────────────────────────
describe("a session's tab program", () => {
	const tool = join(import.meta.dir, "../../..");
	for (const platform of ["darwin", "linux", "win32"])
		test(platform === "win32"
			? "on Windows: no env and no K=V words before the program, which is the tool's launcher reading the run's .env file, whose PATH is ;-joined; the session runs managed"
			: `on ${platform}: env K=V … omp, as before, PATH :-joined; the session runs managed`, async () => {
			const fx = await fixture();
			const loop = startLoop(fx, undefined, { platform });
			await waitFor(fx, "g1's session", () => existsSync(fx.f("omp-g1.argv")));
			const cmd = fx.lines("cmd-101"), omp = cmd.indexOf("omp");
			const envFile = runEnvFile(readRecord(fx, fx.records()[0]).configFile), vars = JSON.parse(readFileSync(envFile, "utf8"));
			expect(vars.PATH).toBe(`${join(tool, "bin")}${platform === "win32" ? ";" : ":"}${fx.env.PATH}`);
			expect(cmd.slice(0, omp)).toEqual(platform === "win32"
				? [process.execPath, join(tool, "src/runtime/launch.ts"), envFile]
				: ["env", ...Object.entries(vars).map(([k, v]) => `${k}=${v}`)]);
			expect(fx.lines("omp-g1.argv")).toEqual(cmd.slice(omp + 1));
			expect(readFileSync(fx.f("omp-g1.env"), "utf8").split(" ")[1]).toBe("1"); // ROUNDHOUSE_MANAGED
			loop.stop();
			fx.release();
			expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		}, 60_000);
});
