// Child-process tests of roundhouse's shutdown glue: the real bin, loop, core, one-shot and
// next-issue run in a scratch git repo against fake kata, tern, omp and macOS commands.
// The fake agent is a finite shell that runs the loop's own typed command, so the real status
// file is written when it exits. Nothing here touches the live loop, kata, tern or defaults.
import { afterAll, describe, expect } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCommand } from "../src/command.js";
import { lockOwner, ownerAlive, pidAlive, stepLines } from "../src/core.js";
import { cleanup, cli, concurrent as test, exited, fixture, patient, startLoop, waitFor, within } from "./loop-fixture.js";

const bun = process.execPath;

afterAll(() => cleanup()); // what a timed-out test left behind

// ── drain: the loop outlives the running agent, then finalizes it and exits ─────────────────
describe("graceful shutdown", () => {
	const triggers = {
		SIGTERM: (fx, loop) => loop.p.kill("SIGTERM"),
		"--stop": async (fx, loop) => {
			const pid = fx.loopPid(); // the loop under the bin/roundhouse wrapper
			const r = await cli(fx, ["--stop"]);
			expect(r).toMatchObject({ code: 0 });
			expect(r.out).toContain(`Asked loop ${pid} to drain`);
		},
	};
	for (const [name, trigger] of Object.entries(triggers)) {
		test(`${name} waits for the running agent and starts no evaluator`, async () => {
			const fx = fixture();
			const loop = startLoop(fx);
			await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
			expect(fx.issue()).toMatchObject({ owner: "generator" });

			await trigger(fx, loop);
			await waitFor(fx, "the drain notice", () => loop.out.includes("Draining"));
			await fx.rounds("status", 3); // the loop's status polls go on: still waiting for the agent
			expect(loop.p.exitCode).toBeNull();
			expect(existsSync(fx.lockDir)).toBe(true);
			expect(fx.jsonl()).toHaveLength(0);

			fx.release(); // the agent ends: it marks g1 needs-review, which an undrained loop would hand to an evaluator
			expect(await exited(fx, loop, "the loop to exit after the agent ended")).toBe(0);

			expect(fx.jsonl()).toMatchObject([{ id: "g1", role: "generator", exit: 0, labels: ["needs-review"] }]);
			expect(fx.count("kata.log", /\bclaim\b/)).toBe(1);
			expect(fx.count("kata.log", /\bunassign g1 --expect-owner generator/)).toBe(1);
			expect(fx.count("tern.log", /^tern run /)).toBe(1);
			expect(existsSync(fx.f("omp-g1.started")) && !readdirSync(fx.f(".")).some((n) => /^omp-.*\.started$/.test(n) && n !== "omp-g1.started")).toBe(true);
			expect(fx.issue()).toMatchObject({ owner: null, labels: ["needs-review"] });
			expect(fx.records()).toEqual([]);
			expect(existsSync(fx.lockDir)).toBe(false);
		}, 60_000);
	}

	test("a stop that arrives during next-issue --claim releases the claim before the loop exits", async () => {
		const fx = fixture();
		writeFileSync(fx.f("hold-claim"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "kata claim to be pending", () => existsSync(fx.f("claim-started")));

		loop.p.kill("SIGTERM");
		await waitFor(fx, "the drain notice", () => loop.out.includes("Draining"));
		await fx.rounds("pause", 3);
		expect(loop.p.exitCode).toBeNull(); // the claim is still in flight: the loop must wait for it

		rmSync(fx.f("hold-claim")); // the claim lands
		expect(await exited(fx, loop, "the loop to exit after releasing the claim")).toBe(0);

		expect(fx.issue()).toMatchObject({ owner: null, labels: [] }); // no owner, no generating lane
		expect(fx.count("kata.log", /\bunassign g1 --expect-owner generator/)).toBe(1);
		expect(fx.count("tern.log", /^tern (new|run) /)).toBe(0);
		expect(fx.records()).toEqual([]);
		expect(fx.jsonl()).toEqual([]);
	}, 60_000);

	test("after a SIGTERM drain, a single Ctrl-C detaches and leaves the session running", async () => {
		const fx = fixture();
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		loop.p.kill("SIGTERM");
		await waitFor(fx, "the drain notice", () => loop.out.includes("Draining"));
		process.kill(fx.loopPid(), "SIGINT");
		expect(await exited(fx, loop, "the loop to detach")).toBe(0);
		expect(loop.out).toContain("Detaching: 1 session left running");
		const agent = Number(readFileSync(fx.f("omp-g1.started"), "utf8").split(" ")[0]);
		expect(pidAlive(agent)).toBe(true);
		expect(fx.records()).toHaveLength(1);
	}, 60_000);

	test("a drain stops a hung main check and exits without it; the next loop runs that check again", async () => {
		const fx = fixture({ check: `sleep 600 & echo $! > "$FAKE_DIR/check.pid"; wait` });
		const sha = await gitIn(fx, "rev-parse", "main");
		const loop = startLoop(fx);
		await waitFor(fx, "the main check to start", () => existsSync(fx.f("check.pid")));
		const check = Number(readFileSync(fx.f("check.pid"), "utf8"));
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		loop.stop();
		await waitFor(fx, "the drain notice", () => loop.out.includes("Draining"));
		fx.release();
		expect(await exited(fx, loop, "the loop to exit with the check still hung")).toBe(0);
		expect(loop.out).toContain("stopped by the drain");
		expect(pidAlive(check)).toBe(false);
		expect(checksFile(fx)?.results?.[sha]).toBeUndefined(); // never ok, and nothing to delay the rerun

		rmSync(fx.f("check.pid"));
		startLoop(fx);
		await waitFor(fx, "the next loop to run the check again", () => existsSync(fx.f("check.pid")));
	}, 60_000);

	test("--stop --now stops a running main check and leaves the session running", async () => {
		const fx = fixture({ check: `sleep 600 & echo $! > "$FAKE_DIR/check.pid"; wait` });
		const loop = startLoop(fx);
		await waitFor(fx, "the main check to start", () => existsSync(fx.f("check.pid")));
		const check = Number(readFileSync(fx.f("check.pid"), "utf8"));
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const agent = Number(readFileSync(fx.f("omp-g1.started"), "utf8").split(" ")[0]);
		expect((await cli(fx, ["--stop", "--now"])).code).toBe(0);
		expect(await exited(fx, loop, "the loop to detach", 10_000)).toBe(0);
		await waitFor(fx, "the check to be gone", () => !pidAlive(check));
		expect(pidAlive(agent)).toBe(true);
	}, 60_000);
});

describe("worker model", () => {
	const hostile = `x'; touch "$FAKE_DIR/pwned"; '$(touch "$FAKE_DIR/pwned")`;
	// [config, extra args, worker --model, selectors probed (each once)]
	const cases = {
		"unset adds no flag": [{}, [], null, ["pi/smol"]],
		"project config is passed": [{ model: "proj/model" }, [], "proj/model", ["pi/smol", "proj/model"]],
		"--model beats config and is shell-safe": [{ model: "proj/model" }, ["--model", hostile], hostile, ["pi/smol", hostile]],
		"a selector shared by every role is probed once": [{}, ["--model", "pi/smol"], "pi/smol", ["pi/smol"]],
	};
	for (const [name, [config, extra, want, probed]] of Object.entries(cases)) {
		test(name, async () => {
			const fx = fixture(config);
			const loop = startLoop(fx, ["--slots", "1", ...extra]);
			await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.argv")));
			const argv = fx.lines("omp-g1.argv");
			expect(argv.includes("--model")).toBe(want !== null);
			if (want !== null) expect(argv[argv.indexOf("--model") + 1]).toBe(want);
			expect(existsSync(fx.f("pwned"))).toBe(false);
			expect(fx.lines("probe.log").sort()).toEqual(probed.sort());
			loop.stop();
			fx.release();
			expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		}, 60_000);
	}

	// [config, extra args, roles named, selectors probed]
	const refused = {
		"--model": [{}, ["--model", "bad/typo"], "generator, evaluator", ["bad/typo", "pi/smol"]],
		"config model": [{ model: "bad/typo" }, [], "generator, evaluator", ["bad/typo", "pi/smol"]],
		"--judge-model": [{}, ["--judge-model", "bad/typo"], "judge", ["bad/typo"]],
		"config model.evaluator": [{ model: { evaluator: "bad/typo", judge: "ok/j" } }, [], "evaluator", ["bad/typo", "ok/j"]],
	};
	for (const [name, [config, extra, roles, probed]] of Object.entries(refused)) {
		test(`an unknown ${name} selector exits non-zero before claiming anything, naming it and its roles`, async () => {
			const fx = fixture(config);
			const loop = startLoop(fx, ["--slots", "1", ...extra]);
			expect(await exited(fx, loop, "the loop to refuse")).not.toBe(0);
			expect(loop.err).toContain(`Model bad/typo (${roles}) failed its startup probe: Model "bad/typo" not found`);
			expect(fx.lines("probe.log").sort()).toEqual(probed);
			expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
			expect(fx.count("tern.log", /^tern /)).toBe(0);
			expect(fx.issue()).toMatchObject({ owner: null, labels: [] });
			expect(existsSync(fx.lockDir)).toBe(false);
		}, 30_000);
	}

	// The Tern block shows a stopped project's failed start from status --json; a lock held elsewhere is one too.
	test("a failed start leaves its error for status --json until a loop gets through startup", async () => {
		const fx = fixture({ model: "bad/typo" });
		expect(await exited(fx, startLoop(fx), "the loop to refuse")).toBe(1);
		const failed = await status(fx);
		expect(failed.running).toBe(false);
		expect(failed.startError.error).toContain("Model bad/typo (generator, evaluator) failed its startup probe");
		expect((await cli(fx, ["status"])).out).toContain("Last start failed: Model bad/typo (generator, evaluator) failed its startup probe");

		writeFileSync(join(fx.repo, ".roundhouse.json"), JSON.stringify({ check: "exit 0" }));
		const loop = startLoop(fx);
		await waitFor(fx, "the loop to launch", () => existsSync(fx.f("omp-g1.argv")));
		expect(existsSync(join(fx.repo, ".git/roundhouse/start-error.json"))).toBe(false);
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
		const fx = fixture({ model: { default: "cfg/default", judge: "cfg/judge" } });
		setKata(fx, (s) => { s.issues.g2 = { ...s.issues.g1, short_id: "g2", title: "Issue two", created_at: "2026-01-02T00:00:00Z" }; });
		const loop = startLoop(fx, ["--slots", "2", "--model", "cli/model", "--generator-model", "gen/A", "--evaluator-model", "eval/B"]);
		await waitFor(fx, "the generator", () => existsSync(fx.f("omp-g1.argv")));
		const argv = fx.lines("omp-g1.argv");
		expect(argv[argv.indexOf("--model") + 1]).toBe("gen/A");
		await waitFor(fx, "the clash check's judge call", () => fx.lines("judge.models").length > 0);
		expect(new Set(fx.lines("judge.models"))).toEqual(new Set(["cfg/judge"]));
		await waitFor(fx, "the judge failure warning", () => loop.out.includes("The judge model cfg/judge failed (fake judge is down)"));
		expect(fx.lines("probe.log").sort()).toEqual(["cfg/judge", "eval/B", "gen/A"]);
		expect((await cli(fx, ["status"])).out).toMatch(/generator g1 .*model gen\/A/);

		fx.release(); // g1 goes to review: the evaluator takes it
		await waitFor(fx, "both sessions to finish", () => fx.jsonl().filter((r) => r.id === "g1").length >= 2);
		loop.stop();
		fx.release("g2");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.jsonl().filter((r) => r.id === "g1").slice(0, 2)).toMatchObject([{ role: "generator", model: "gen/A" }, { role: "evaluator", model: "eval/B" }]);
		const history = (await cli(fx, ["history"])).out;
		expect(history).toMatch(/evaluator g1 .*model eval\/B/);
		expect(history).toMatch(/generator g1 .*model gen\/A/);
		expect(loop.out.split("The judge model cfg/judge failed").length - 1).toBe(1);
	}, 60_000);

	test("a bad model shape stops the loop at startup", async () => {
		const fx = fixture({ model: { generator: "a/b", planner: "c/d" } });
		const loop = startLoop(fx, ["--slots", "1"]);
		expect(await exited(fx, loop, "the loop to refuse")).not.toBe(0);
		expect(loop.err + loop.out).toContain("model must be");
		expect(existsSync(fx.f("omp-g1.argv"))).toBe(false);
	}, 30_000);
});

// ── status --json: the running loop's board, saved for readers ─────────────────────────────
const status = async (fx) => JSON.parse((await cli(fx, ["status", "--json"])).out);
const until = async (fx, what, pred) => { const end = Date.now() + patient(20_000); let s; while (!pred(s = await status(fx))) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(s)}${fx.dump()}`); await Bun.sleep(100); } return s; };
describe("status --json", () => {
	const board = ["slots", "session", "draining", "paused", "idle", "waitingForWindow", "waits", "checking", "waitingOnYou", "lock", "infra", "done"];

	test("reports slots, session, waits, a main check, issues waiting on you, the lock holder and draining while running; null once stopped", async () => {
		const check = `while [ -e "$FAKE_DIR/hold-check" ]; do sleep 0.1; done`;
		const fx = fixture({ check });
		writeFileSync(fx.f("lock"), `#!/bin/sh\n[ "$1" = holder ] && cat "$FAKE_DIR/holder" 2>/dev/null\nexit 0\n`);
		chmodSync(fx.f("lock"), 0o755);
		writeFileSync(join(fx.repo, ".roundhouse.json"), JSON.stringify({ check, lock: fx.f("lock") }));
		await gitIn(fx, "commit", "-qam", "lock");
		writeFileSync(fx.f("holder"), "g1-run");
		writeFileSync(fx.f("hold-check"), "");
		setKata(fx, (s) => {
			s.issues.g2 = { ...s.issues.g1, short_id: "g2", title: "Issue two", created_at: "2026-01-02T00:00:00Z" };
			s.issues.h1 = { ...s.issues.g1, short_id: "h1", title: "Question", labels: ["needs-human"], metadata: { "work.attention_msg": "pick a name" } };
		});
		const sha = await gitIn(fx, "rev-parse", "main");
		const loop = startLoop(fx, ["--slots", "3"]);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const s = await until(fx, "the board", (s) => s.waits?.length && s.idle?.slots === 2 && s.checking && s.waitingOnYou?.length); // once g2's claim is given back
		expect(s).toMatchObject({
			running: true, slots: 3, session: "pane", draining: false, paused: false, checking: sha, lock: { holder: "g1-run" }, infra: 0, done: 0,
			idle: { slots: 2, reason: null }, // g2 waits for g1, so two slots are free with something still to admit
			waits: [{ id: "g2", with: "g1", why: "no changed files to compare and the model didn't answer" }],
			waitingOnYou: [{ id: "h1", title: "Question", why: "pick a name" }],
		});
		expect(s.active.find((a) => a.id === "g1")).toMatchObject({ alert: null }); // g2's record may still be on disk while its claim is given back

		loop.stop();
		const d = await until(fx, "draining", (s) => s.draining);
		expect(d).toMatchObject({ draining: true, idle: null });
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		const after = await status(fx);
		expect(after.running).toBe(false);
		for (const k of board) expect(after[k]).toBeNull();
	}, 60_000);

	test("says free slots are idle because nothing is ready", async () => {
		const fx = fixture();
		setKata(fx, (s) => { s.issues.g1.labels = ["needs-human"]; });
		const loop = startLoop(fx, ["--slots", "2"]);
		const s = await until(fx, "nothing ready", (s) => s.idle?.reason && !s.checking && s.waitingOnYou?.length); // the startup main check and the waiting list settle on their own schedule
		expect(s).toMatchObject({ running: true, slots: 2, session: "pane", idle: { slots: 2, reason: "nothing is ready" }, waits: [], checking: null, waitingOnYou: [{ id: "g1" }], lock: null });
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 30_000);
});

// ── headless: roundhouse run, as a supervisor starts it ─────────────────────────────────────
describe("roundhouse run (no terminal)", () => {
	// Piped stdout and stderr, no stdin and no TERN_PANE: what a supervisor gives it.
	const headless = (fx, args = []) => { const l = fx.spawn(["run", "--session", "T", ...args]); fx.loops.push(l); return l; };
	const feed = (fx) => { const f = join(fx.repo, ".git/roundhouse/feed.jsonl"); return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []; };
	const sessionOf = (fx) => (existsSync(fx.f("where")) ? readdirSync(fx.f("where")).map((b) => readFileSync(fx.f(`where/${b}`), "utf8")) : []);

	test("takes the lock, launches the ready issues in Tern session T (made by the first launch) and feeds feed.jsonl, never stdout", async () => {
		const fx = fixture();
		writeFileSync(fx.f("no-window"), ""); // no Tern window: tern still opens tabs, so it launches as usual
		setKata(fx, (s) => { s.issues.e1 = { ...s.issues.g1, short_id: "e1", title: "Issue e", labels: ["needs-review"] }; });
		const loop = headless(fx, ["--slots", "2"]);
		await waitFor(fx, "both agents to start", () => existsSync(fx.f("omp-g1.started")) && existsSync(fx.f("omp-e1.started")));
		expect(await status(fx)).toMatchObject({ running: true, slots: 2, session: "T", waitingForWindow: false });
		expect(fx.lines("tern.log").filter((l) => /^tern new /.test(l))).toEqual([expect.stringMatching(/^tern new session T --cwd .*\/e1 --json$/), expect.stringMatching(/^tern new tab T --cwd .*\/g1 --json$/)]);
		expect(sessionOf(fx)).toEqual(["T", "T"]); // no other session got a tab
		await waitFor(fx, "both launches in the feed", () => ["g1", "e1"].every((id) => feed(fx).some((e) => e.issue === id && e.text.includes("▶"))));
		fx.release("g1");
		fx.release("e1");
		await waitFor(fx, "both outcomes in the feed", () => ["g1", "e1"].every((id) => feed(fx).some((e) => e.issue === id && e.text.includes("→ review"))));
		expect((await cli(fx, ["--stop"])).code).toBe(0);
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		const entries = feed(fx);
		for (const e of entries) expect(Object.keys(e)).toEqual(["time", "level", "issue", "text"]);
		expect(entries.some((e) => e.text.includes("Draining") && e.level === "warn")).toBe(true);
		expect(entries.some((e) => /\x1b\[/.test(e.text))).toBe(false);
		expect(loop.out).toBe("");
		expect(loop.err).toBe("");
	}, 60_000);

	// What the Tern block draws for that loop (roundhouse tower, as the plugin runs it with its data dir).
	// A `git` that can't read main, on status's PATH alone, makes its status read fail; the loop's git is the real one.
	test("the block's row shows its session's last recorded event; a failed status read keeps the last rows, stale, until a read succeeds", async () => {
		const fx = fixture({}, { name: "alpha" });
		const shim = join(fx.dir, "shim"), real = Bun.which("git");
		mkdirSync(shim);
		writeFileSync(join(shim, "git"), `#!/bin/sh\n[ "$1 $2" = "rev-parse --verify" ] && { echo "fatal: main is unreadable" >&2; exit 128; }\nexec ${real} "$@"\n`);
		chmodSync(join(shim, "git"), 0o755);
		const tower = (broken, outage = null) => {
			const env = { ...fx.env, TERN_PLUGIN_DATA: join(fx.dir, "plugin-data"), PATH: broken ? `${shim}:${fx.env.PATH}` : fx.env.PATH };
			const p = Bun.spawnSync([bun, join(fx.tool, "bin/roundhouse"), "tower", ...(outage ? ["--outage", outage] : ["--project", fx.repo])], { cwd: fx.repo, env });
			expect(p.exitCode).toBe(0);
			return JSON.parse(p.stdout.toString());
		};
		const cell = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((s) => s.t).join("") : c.text ?? c.badge.text);
		const row = (v) => v.sections[0].rows.find((r) => r.id.startsWith("run ")).cells.map(cell);
		const worktree = join(fx.dir, "status-worktree");
		expect(Bun.spawnSync(["git", "worktree", "add", "-q", "-b", "status-worktree", worktree], { cwd: fx.repo, env: fx.env }).exitCode).toBe(0);
		const loop = headless(fx);
		await waitFor(fx, "g1's launch in the feed", () => feed(fx).some((e) => e.issue === "g1" && e.text.includes("▶")));

		let v = tower(false);
		expect(row(v)[0]).toBe("running");
		expect(row(v)[4]).toMatch(/^\d+s ago · ▶ generator g1 Issue one$/);
		expect([v.head.updated, v.head.stale, v.sections[0].errors]).toEqual(["updated just now", false, []]);
		expect(v.status[0].segments[0].text).toBe("alpha 1/8 busy"); // headless: 8 slots
		expect(v.status[0].dirs).toContain(worktree);

		v = tower(true);
		const [alpha] = v.sections;
		expect(alpha.errors.flat().map((s) => s.t ?? s).join("")).toContain("main is unreadable");
		expect(row(v)[0]).toBe("running (stale)");
		expect(alpha.rows.find((r) => r.id.startsWith("run ")).cells[0].dot).toBe("muted");
		expect(row(v)[4]).toMatch(/ago · ▶ generator g1 Issue one$/);
		expect(v.head).toMatchObject({ stale: true, updated: expect.stringMatching(/^stale · alpha updated \d+s ago$/) });
		expect(v.status[0].segments[1]).toEqual({ text: expect.stringMatching(/^stale · updated \d+s ago$/), tone: "warning" });
		expect(v.status[0].dirs).toContain(worktree); // cached coverage survives the failed read
		const snapshotFile = join(fx.dir, "plugin-data/tower.json");
		const snapshot = JSON.parse(readFileSync(snapshotFile, "utf8"));
		snapshot.repos[fx.repo].at = Date.now() - 4 * 60_000;
		writeFileSync(snapshotFile, JSON.stringify(snapshot));
		v = tower(false, "tower failed");
		expect(v.head).toMatchObject({ error: "tower failed", stale: true, updated: "stale · alpha updated 4m ago" });
		expect(row(v)[0]).toBe("running (stale)");
		expect(v.sections[0].errors.flat().map((s) => s.t ?? s).join("")).toContain("tower failed");
		expect(v.status[0].dirs).toContain(worktree);
		expect(v.status[0].segments[1]).toEqual({ text: "stale · updated 4m ago", tone: "warning" });

		v = tower(false);
		expect(row(v)[0]).toBe("running");
		expect([v.head.updated, v.head.stale, v.sections[0].errors, v.sections[0].meta[0]]).toEqual(["updated just now", false, [], "1/8 busy"]);
		expect(v.status[0].segments[1].tone).not.toBe("warning");
		fx.release("g1");
		expect((await cli(fx, ["--stop"])).code).toBe(0);
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("an alert goes to the feed, the macOS notification and the notify hook", async () => {
		const fx = fixture({ check: "exit 1", notify: `printf '%s\\n' "$1" >> "$FAKE_DIR/hook.log"` });
		setKata(fx, (s) => { delete s.issues.g1; });
		const loop = headless(fx);
		await waitFor(fx, "the alert in the feed", () => feed(fx).some((e) => e.level === "alert" && e.text.startsWith("main fails the check")));
		await waitFor(fx, "the hook", () => fx.lines("hook.log").some((l) => l.startsWith("main fails the check")));
		expect(fx.lines("osascript.log").some((l) => l.includes("main fails the check"))).toBe(true);
		expect((await cli(fx, ["--stop"])).code).toBe(0);
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(loop.out).toBe("");
	}, 30_000);

	test("a run it blocks feeds the alert and the steps to clear it, and status --json carries the steps", async () => {
		const fx = fixture();
		mkdirSync(runsDir(fx), { recursive: true });
		writeFileSync(join(runsDir(fx), "t1.json"), JSON.stringify(claimRecord(fx)));
		const loop = headless(fx);
		await waitFor(fx, "the alert and the steps in the feed", () => feed(fx).some((e) => e.level === "alert" && e.text.startsWith("g1 (generator) is blocked")) && feed(fx).some((e) => e.text.includes("4) Release only a claim")));
		const s = await status(fx);
		expect(s.pending.map((r) => [r.id, r.state])).toEqual([["g1", "blocked"]]);
		const steps = feed(fx).find((e) => e.text.includes("4) Release only a claim")).text;
		expect(steps.split("\n").map((l) => l.trim())).toEqual(stepLines(s.pending[0].clear));
		expect((await cli(fx, ["--stop"])).code).toBe(0);
		expect(await exited(fx, loop, "the loop to exit")).toBe(1); // a run left blocked for you
	}, 30_000);

	test("when Tern can't open a tab with no window open it waits, counting no infrastructure failure, and launches once a window opens", async () => {
		const fx = fixture({ limits: { infra: 1 } }); // one counted failure would drain it
		writeFileSync(fx.f("no-window"), "");
		writeFileSync(fx.f("refuse-new"), "");
		const loop = headless(fx, ["--slots", "1"]);
		const s = await until(fx, "waiting for a window", (s) => s.waitingForWindow && s.idle?.slots === 1); // once the claim is given back
		expect(s).toMatchObject({ running: true, draining: false, idle: { slots: 1, reason: "waiting for a Tern window" } });
		await waitFor(fx, "the claim given back", () => fx.issue().owner === null && !fx.issue().labels.includes("generating"));
		expect(feed(fx).some((e) => e.text.includes("Waiting for a Tern window"))).toBe(true);
		await fx.rounds("window", 3); // a few window checks: still nothing launched or claimed again
		expect(existsSync(fx.f("omp-g1.started"))).toBe(false);
		expect(fx.count("tern.log", /^tern new /)).toBe(1);
		const counters = join(fx.repo, ".git/roundhouse/counters.json");
		expect(existsSync(counters) ? JSON.parse(readFileSync(counters, "utf8")).infra : 0).toBe(0);
		rmSync(fx.f("refuse-new"));
		rmSync(fx.f("no-window"));
		await waitFor(fx, "the agent to start once a window opens", () => existsSync(fx.f("omp-g1.started")));
		expect((await status(fx)).waitingForWindow).toBe(false);
		expect(sessionOf(fx)).toEqual(["T"]);
		fx.release();
		expect((await cli(fx, ["--stop"])).code).toBe(0);
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(loop.out).toBe("");
	}, 60_000);
});

// ── control from another terminal: --stop [--now], --pause, --resume ────────────────────────
describe("--stop, --pause and --resume", () => {
	const runs = (fx) => fx.lines("tern.log").filter((l) => /^tern run /.test(l));
	const pauseFile = (fx) => join(fx.repo, ".git/roundhouse/paused");

	test("say so when no loop runs; --now goes only with --stop", async () => {
		const fx = fixture();
		for (const args of [["--stop"], ["--stop", "--now"], ["--pause"], ["--resume"]]) {
			const r = await cli(fx, args);
			expect(r.code).toBe(1);
			expect(r.err).toContain("No loop is running");
		}
		expect((await cli(fx, ["--now"])).code).toBe(2);
	}, 30_000);

	test("a paused loop finalizes its running generator but launches neither its evaluator nor another ready issue until --resume", async () => {
		const fx = fixture();
		const loop = startLoop(fx, ["--slots", "2"]);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const pid = fx.loopPid();
		const r = await cli(fx, ["--pause"]);
		expect(r.code).toBe(0);
		expect(r.out).toContain(`Paused loop ${pid}`);
		await waitFor(fx, "the pause notice", () => loop.out.includes("⏸ Paused"));
		setKata(fx, (s) => { s.issues.g2 = { short_id: "g2", title: "Issue two", status: "open", labels: [], owner: null, priority: 1, created_at: "2026-01-02T00:00:00Z", metadata: {} }; }); // ready, with a slot free
		const m = fx.mark();
		fx.release(); // g1 ends: it marks itself needs-review, which an unpaused loop hands to an evaluator
		await waitFor(fx, "g1 to be finalized", () => fx.jsonl().length === 1);
		await fx.rounds("admit", 1, m); // the admission its end runs, paused
		expect(runs(fx)).toHaveLength(1);
		expect(fx.issue()).toMatchObject({ owner: null, labels: ["needs-review"] });
		expect(await status(fx)).toMatchObject({ running: true, paused: true, idle: { slots: 2, reason: "paused" } });

		const resumed = await cli(fx, ["--resume"]);
		expect(resumed.code).toBe(0);
		expect(resumed.out.trim()).toBe(`Resumed loop ${pid}.`);
		const launched = () => runs(fx).slice(1).map((l) => /roundhouse-next (\w+ \w+)/.exec(l)[1]);
		await waitFor(fx, "both to launch", () => launched().includes("evaluator g1") && launched().includes("generator g2")); // the fake evaluator may run again: it leaves g1 in review
		expect(loop.out).toContain("▶ Resumed");
		expect((await status(fx)).paused).toBe(false);
		loop.stop();
		fx.release("g2");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a pause survives a self-restart and a loop started after the paused one stops starts unpaused", async () => {
		const fx = fixture({}, { ownTool: true });
		setKata(fx, (s) => { s.issues.g1.labels = ["needs-human"]; }); // nothing ready yet
		const loop = startLoop(fx);
		await until(fx, "the loop to run", (s) => s.running && s.paused === false);
		expect((await cli(fx, ["--pause"])).code).toBe(0);
		await until(fx, "paused", (s) => s.paused);
		setKata(fx, (s) => { s.issues.g1.labels = []; }); // ready: a loop that isn't paused launches it
		const pid = fx.loopPid();
		const f = join(fx.tool, "src/loop.js"), m = fx.mark();
		writeFileSync(f, `${readFileSync(f, "utf8")}\n`);
		await waitFor(fx, "the loop to restart", () => loop.out.includes("↻ restarting") && fx.loopPid() && fx.loopPid() !== pid);
		await waitFor(fx, "the restarted loop to say it's paused", () => loop.out.split("⏸ Paused").length === 3);
		const s = await until(fx, "the restarted loop's board", (s) => s.running && s.pid !== pid && s.paused !== null);
		expect(s).toMatchObject({ paused: true });
		await fx.rounds("admit", 1, m); // the restarted loop's first admission, paused
		expect(runs(fx)).toHaveLength(0);
		loop.stop();
		expect(await exited(fx, loop, "the paused loop to exit")).toBe(0);
		expect(existsSync(pauseFile(fx))).toBe(true); // what a later loop must not obey

		const next = startLoop(fx);
		await waitFor(fx, "the next loop to launch g1", () => existsSync(fx.f("omp-g1.started")));
		expect((await status(fx)).paused).toBe(false);
		expect(existsSync(pauseFile(fx))).toBe(false);
		next.stop();
		fx.release();
		expect(await exited(fx, next, "the next loop to exit")).toBe(0);
	}, 90_000);

	test("--stop --now exits at once, leaving the running session for the next loop", async () => {
		const fx = fixture();
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const pid = fx.loopPid();
		const r = await cli(fx, ["--stop", "--now"]);
		expect(r.code).toBe(0);
		expect(r.out).toContain(`Asked loop ${pid} to exit now`);
		expect(await exited(fx, loop, "the loop to exit now", 10_000)).toBe(0);
		expect(loop.out).toContain("Detaching: 1 session left running");
		expect(pidAlive(Number(readFileSync(fx.f("omp-g1.started"), "utf8").split(" ")[0]))).toBe(true);
		expect(fx.records().map((n) => readRecord(fx, n))).toMatchObject([{ id: "g1", state: "running" }]);
		expect(existsSync(fx.lockDir)).toBe(false);

		const next = startLoop(fx);
		await waitFor(fx, "the next loop to pick the session up", () => next.out.includes("picked up from the last run"));
		next.stop(); // a SIGTERM the loop may not have handled yet: wait for it, or g1's evaluator could launch
		await waitFor(fx, "the next loop to drain", () => next.out.includes("Draining"));
		fx.release();
		expect(await exited(fx, next, "the next loop to finalize and exit")).toBe(0);
		expect(fx.jsonl()).toMatchObject([{ id: "g1", exit: 0 }]);
		expect(runs(fx)).toHaveLength(1);
	}, 60_000);

	test("--stop --now during a claim waits for the claim to be recorded, then exits", async () => {
		const fx = fixture();
		writeFileSync(fx.f("hold-claim"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "kata claim to be pending", () => existsSync(fx.f("claim-started")));
		expect((await cli(fx, ["--stop", "--now"])).code).toBe(0);
		await waitFor(fx, "the deferred exit notice", () => loop.out.includes("Asked to exit now"));
		await fx.rounds("pause", 3);
		expect(loop.p.exitCode).toBeNull(); // the claim is still in flight
		rmSync(fx.f("hold-claim")); // the claim lands
		expect(await exited(fx, loop, "the loop to exit after the claim")).toBe(0);
		expect(loop.out).not.toContain("is blocked");
		expect(fx.issue()).toMatchObject({ owner: "generator" });
		expect(fx.records().map((n) => readRecord(fx, n))).toMatchObject([{ id: "g1", state: "running" }]);
	}, 60_000);
});

// ── supervise: what the Tern plugin does about a project it keeps running ───────────────────
describe("supervise", () => {
	const ask = async (fx, p = {}) => {
		const r = await cli(fx, ["supervise", "--projects", JSON.stringify([{ dir: fx.repo, slots: 2, own: false, exit: null, since: null, backoff: 0, ...p }])]);
		expect(r.code).toBe(0);
		const a = JSON.parse(r.out);
		return { now: a.now, ...a.projects[0] };
	};
	// what the plugin gives it: no stdin, no TERN_PANE
	const headless = (fx, args) => { const l = fx.spawn(args); fx.loops.push(l); return l; };
	const ended = async (fx, loop, what) => { const code = await exited(fx, loop, what); return { status: code, stderr: loop.err, timedOut: false }; };

	test("Start runs it headless in the Tern session holding a pane in the repo, else one named after it; a running loop is adopted, never started twice; a detach is a stop", async () => {
		const fx = fixture({}, { name: "proj" });
		expect(await ask(fx)).toMatchObject({ act: "start", delay: 0, args: ["run", "--session", "proj", "--slots", "2"] });
		writeFileSync(fx.f("tabs/150"), join(fx.repo, "sub")); // a pane in the repo, in fake tern's session "pane"
		const a = await ask(fx);
		expect(a.args).toEqual(["run", "--session", "pane", "--slots", "2"]);
		rmSync(fx.f("tabs/150"));
		const loop = headless(fx, a.args);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		expect(await ask(fx, { since: a.now, own: true })).toMatchObject({ act: "running" });
		expect(await ask(fx, { since: null })).toMatchObject({ act: "running" }); // after a reload, or started by hand
		await cli(fx, ["--stop", "--now"]);
		const exit = await ended(fx, loop, "the loop to detach");
		expect(exit.status).toBe(0);
		expect(await ask(fx, { since: a.now, exit: { ...exit, ms: 5_000 } })).toMatchObject({ act: "stopped" });
		expect(await ask(fx, { since: a.now })).toMatchObject({ act: "stopped" }); // what a reload sees: stopped.json
		expect(JSON.parse(readFileSync(join(fx.repo, ".git/roundhouse/stopped.json"), "utf8"))).toMatchObject({ how: "detached" });
	}, 60_000);

	test("a killed loop is started again, backing off; one that fails at startup, or exits at once saying why, is stopped with its error shown", async () => {
		const fx = fixture();
		const since = (await ask(fx)).now;
		const loop = headless(fx, ["run", "--session", "T"]);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		process.kill(fx.loopPid(), "SIGKILL");
		const killed = await ended(fx, loop, "the wrapper to exit");
		expect(killed.stderr).toBe(""); // nothing said: a kill, not a failed start
		expect(await ask(fx, { since, exit: { ...killed, ms: 3_000 }, backoff: 4_000 })).toMatchObject({ act: "start", delay: 8_000 });
		expect(await ask(fx, { since, exit: { ...killed, ms: 90_000 }, backoff: 4_000 })).toMatchObject({ act: "start", delay: 1_000 });

		writeFileSync(join(fx.repo, ".roundhouse.json"), JSON.stringify({ check: "exit 0", model: "bad/x" }));
		const again = (await ask(fx, { since })).now;
		const bad = await ended(fx, headless(fx, ["run", "--session", "T"]), "the model probe to fail");
		expect(bad.status).toBe(1);
		const failed = await ask(fx, { since: again, exit: { ...bad, ms: 2_000 } });
		expect(failed).toMatchObject({ act: "failed" });
		expect(failed.error).toContain("Model bad/x (generator, evaluator) failed its startup probe");

		const late = (await ask(fx)).now;
		expect(await ask(fx, { since: late, exit: { status: 127, ms: 40, stderr: "env: bun: No such file or directory\n", timedOut: false } }))
			.toMatchObject({ act: "failed", error: "env: bun: No such file or directory" });
		expect((await status(fx)).startError).toMatchObject({ error: "env: bun: No such file or directory" }); // the block shows it
	}, 60_000);

	test("a git that times out or fails transiently is retried, not a failure; a missing folder or one that isn't a checkout still fails", async () => {
		const fx = fixture();
		const owner = Bun.spawn(["sleep", "60"]); // a live loop's pid; cleanup kills the lock's owner
		fx.procs.push(owner);
		mkdirSync(fx.lockDir, { recursive: true });
		writeFileSync(join(fx.lockDir, "owner.json"), JSON.stringify({ protocol: 2, pid: owner.pid }));
		expect(await ask(fx, { since: 1 })).toMatchObject({ act: "running" });
		const real = Bun.which("git");
		writeFileSync(join(fx.dir, "bin/git"), `#!/bin/sh\ncase "$*" in *--git-common-dir*) [ -e "$FAKE_DIR/git-hang" ] && exec sleep 30; [ -e "$FAKE_DIR/git-fail" ] && { echo "fatal: unable to read index: Resource busy" >&2; exit 128; } ;; esac\nexec ${real} "$@"\n`);
		chmodSync(join(fx.dir, "bin/git"), 0o755);
		writeFileSync(fx.f("git-hang"), "");
		const hung = await ask(fx, { since: 1 });
		expect(hung).toMatchObject({ act: "retry" });
		expect(hung.error).toContain("timed out");
		rmSync(fx.f("git-hang"));
		writeFileSync(fx.f("git-fail"), "");
		expect(await ask(fx, { since: 1 })).toMatchObject({ act: "retry", error: expect.stringContaining("Resource busy") });
		rmSync(fx.f("git-fail"));
		expect(await ask(fx, { since: 1 })).toMatchObject({ act: "running" });

		const missing = join(fx.dir, "nope"), plain = join(fx.dir, "plain");
		mkdirSync(plain);
		expect(await ask(fx, { dir: missing })).toMatchObject({ act: "failed", error: expect.stringContaining(`${missing} isn't a git checkout`) });
		expect(await ask(fx, { dir: plain })).toMatchObject({ act: "failed", error: expect.stringContaining(`${plain} isn't a git checkout: fatal: not a git repository`) });
	}, 60_000);

	test("a git that keeps failing other than by timing out is reported failed with its error once it has lasted a minute", async () => {
		const fx = fixture();
		const real = Bun.which("git");
		writeFileSync(join(fx.dir, "bin/git"), `#!/bin/sh\ncase "$*" in *--git-common-dir*) [ -e "$FAKE_DIR/git-hang" ] && exec sleep 30; echo "fatal: detected dubious ownership in repository at '$PWD'" >&2; exit 128 ;; esac\nexec ${real} "$@"\n`);
		chmodSync(join(fx.dir, "bin/git"), 0o755);
		const first = await ask(fx, { since: 1 });
		expect(first).toMatchObject({ act: "retry", error: expect.stringContaining("detected dubious ownership") });
		expect(await ask(fx, { since: 1, retrying: first.now - 30_000 })).toMatchObject({ act: "retry" });
		expect(await ask(fx, { since: 1, retrying: first.now - 61_000 })).toMatchObject({ act: "failed", error: expect.stringContaining("fatal: detected dubious ownership") });
		writeFileSync(fx.f("git-hang"), "");
		expect(await ask(fx, { since: 1, retrying: first.now - 600_000 })).toMatchObject({ act: "retry", error: expect.stringContaining("timed out") }); // a timeout never ends a live loop's run
	}, 60_000);
});

// ── restart ─────────────────────────────────────────────────────────────────────────────────
describe("restart", () => {
	test("a run that finished while no loop ran is finalized once", async () => {
		const fx = fixture();
		const first = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		expect((await cli(fx, ["--stop", "--now"])).code).toBe(0); // detach: leaves the agent running
		expect(await exited(fx, first, "the first loop to detach", 15_000)).toBe(0);
		expect(fx.records()).toHaveLength(1);
		const rec = JSON.parse(readFileSync(join(fx.repo, ".git/roundhouse/runs", fx.records()[0]), "utf8"));
		expect(rec.state).toBe("running");
		expect(fx.jsonl()).toEqual([]);

		fx.release();
		await waitFor(fx, "the agent's status file", () => existsSync(rec.statusFile), 15_000);
		// Hold finalization until the new loop is draining, so its next evaluator cannot race the stop.
		writeFileSync(fx.f("hold-show-g1"), "");

		const second = startLoop(fx);
		await waitFor(fx, "the second loop to pick the run up", () => second.out.includes("picked up from the last run"));
		second.stop();
		await waitFor(fx, "the recovered loop to drain", () => second.out.includes("Draining"));
		rmSync(fx.f("hold-show-g1"));
		expect(await exited(fx, second, "the second loop to finalize and exit")).toBe(0);

		expect(fx.jsonl()).toMatchObject([{ id: "g1", runId: rec.runId, exit: 0, omp: { session: "s-g1" } }]); // the omp sidecar sat in runs/ across the restart
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(1);
		expect(fx.count("kata.log", /\bunassign g1 --expect-owner generator/)).toBe(1);
		expect(fx.count("tern.log", /^tern run /)).toBe(1);
		expect(fx.issue()).toMatchObject({ owner: null, labels: ["needs-review"] });
		expect(fx.records()).toEqual([]);
		expect(existsSync(rec.statusFile)).toBe(false);
	}, 90_000);
});

// ── self-restart: bin/roundhouse restarts the loop when its own source changes ──────────────
describe("self-restart", () => {
	const change = (fx, code = "") => { const f = join(fx.tool, "src/loop.js"); writeFileSync(f, `${readFileSync(f, "utf8")}\n${code}\n`); };
	const noticed = (fx, loop) => waitFor(fx, "the change to be noticed", () => loop.out.includes("own files changed"));
	const restarted = (fx, loop, pid) => waitFor(fx, "the loop to restart", () => loop.out.includes("↻ restarting") && fx.loopPid() && fx.loopPid() !== pid);
	const runs = (fx) => fx.lines("tern.log").filter((l) => /^tern run /.test(l));
	const issue = (id) => ({ short_id: id, title: `Issue ${id}`, status: "open", labels: [], owner: null, priority: 1, created_at: "2026-01-02T00:00:00Z", metadata: {} });

	test("a source change restarts onto the new code; running sessions, --slots and --model carry over", async () => {
		const fx = fixture({ model: "proj/model" }, { ownTool: true });
		const loop = startLoop(fx, ["--slots", "1", "--model", "cli/model"]);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const pid = fx.loopPid();
		setKata(fx, (s) => { s.issues.g2 = issue("g2"); });
		// the lock never looks free between the two loops: its wrapper holds it, so no other loop could start
		const seen = [lockOwner(fx.lockDir)], m = fx.mark();
		const watch = setInterval(() => seen.push(lockOwner(fx.lockDir)), 1);
		try {
			change(fx, `console.log("new code running");`);
			await restarted(fx, loop, pid);
			seen.push(lockOwner(fx.lockDir));
		} finally { clearInterval(watch); }
		expect(seen.filter((o) => !ownerAlive(o))).toEqual([]);
		expect(new Set(seen.map((o) => o.wrapper))).toEqual(new Set([loop.p.pid]));
		expect(new Set(seen.map((o) => o.pid)).size).toBe(2);
		await waitFor(fx, "the new loop to pick the session up", () => loop.out.includes("picked up from the last run") && loop.out.includes("new code running"));
		expect(loop.p.exitCode).toBeNull();
		expect(loop.out).not.toContain("is blocked");
		expect(fx.records().map((n) => readRecord(fx, n))).toMatchObject([{ id: "g1", state: "running" }]);
		await fx.rounds("admit", 1, m); // the new loop's first admission
		expect(runs(fx)).toHaveLength(1); // --slots 1 kept: g2 waits for g1's slot
		fx.release();
		await waitFor(fx, "the next session", () => runs(fx).length >= 2); // more may follow at once: g1's evaluator needs no release
		expect(runs(fx)[1]).toContain("--model 'cli/model'");
		loop.stop();
		fx.release("g2");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.jsonl().filter((r) => r.id === "g1" && r.role === "generator")).toHaveLength(1);
	}, 90_000);

	test("no restart while a claim is in flight", async () => {
		const fx = fixture({}, { ownTool: true });
		writeFileSync(fx.f("hold-claim"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "kata claim to be pending", () => existsSync(fx.f("claim-started")));
		const pid = fx.loopPid();
		change(fx);
		await noticed(fx, loop);
		await fx.rounds("restart", 2); // restart checks that found the claim in flight
		expect(fx.loopPid()).toBe(pid);
		rmSync(fx.f("hold-claim"));
		await restarted(fx, loop, pid);
		await waitFor(fx, "the session to be picked up", () => loop.out.includes("picked up from the last run"));
		expect(runs(fx)).toHaveLength(1);
		expect(loop.out).not.toContain("is blocked");
		expect(fx.records().map((n) => readRecord(fx, n))).toMatchObject([{ id: "g1", state: "running" }]);
	}, 60_000);

	test("no restart while a session is finalizing", async () => {
		const fx = fixture({}, { ownTool: true });
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const pid = fx.loopPid();
		writeFileSync(fx.f("hold-show-g1"), ""); // finalizing reads the issue: it stays stuck until released
		fx.release();
		await waitFor(fx, "finalizing to start", () => fx.records().some((n) => readRecord(fx, n).state === "finalizing"));
		change(fx);
		await noticed(fx, loop);
		await fx.rounds("restart", 2);
		expect(fx.loopPid()).toBe(pid);
		rmSync(fx.f("hold-show-g1"));
		await restarted(fx, loop, pid);
		expect(fx.jsonl().filter((r) => r.id === "g1" && r.role === "generator")).toHaveLength(1);
		expect(fx.count("kata.log", /\bunassign g1 --expect-owner generator/)).toBe(1);
	}, 60_000);

	// What a loop a pane started before the cutover meets: its old bin/roundhouse restarts src/loop.js with the
	// pane's arguments (no run --session). It must leave everything as it is, so Start picks the sessions up.
	test("a loop restarted with pane arguments exits 0 saying to Start it from the block; the next loop picks its session up once", async () => {
		const fx = fixture();
		const first = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		expect(await cli(fx, ["--stop", "--now"])).toMatchObject({ code: 0 }); // on failure, shows what --stop said
		expect(await exited(fx, first, "the first loop to detach")).toBe(0);
		const before = fx.records().map((n) => readRecord(fx, n));
		const old = Bun.spawn([bun, join(fx.tool, "src/loop.js"), "--slots", "1"], { cwd: fx.repo, env: { ...fx.env, TERN_PANE: "1", ROUNDHOUSE_WRAPPER: String(process.pid) }, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
		expect(await within(old.exited, 15_000, "the pane loop's restart")).toBe(0);
		const err = await new Response(old.stderr).text();
		expect(err).toContain("This loop ran in a Tern pane");
		expect(err).toContain("Roundhouse block (Add project) and Start it");
		expect(await new Response(old.stdout).text()).toBe("");
		expect((await status(fx)).startError.error).toContain("This loop ran in a Tern pane"); // the block shows it on the stopped project
		expect(fx.records().map((n) => readRecord(fx, n))).toEqual(before);
		expect(existsSync(fx.lockDir)).toBe(false);
		expect(pidAlive(Number(readFileSync(fx.f("omp-g1.started"), "utf8").split(" ")[0]))).toBe(true);

		const next = startLoop(fx);
		await waitFor(fx, "the next loop to pick the session up", () => next.out.includes("picked up from the last run"));
		expect((await status(fx)).startError).toBeNull();
		next.stop(); // drain first: g1's needs-review would launch an evaluator before a slow test saw g1 logged.
		await waitFor(fx, "the next loop to drain", () => next.out.includes("Draining")); // stop() only sends SIGTERM
		fx.release();
		expect(await exited(fx, next, "the next loop to finalize g1 and exit")).toBe(0);
		expect(fx.count("tern.log", /^tern run /)).toBe(1); // never launched twice
		expect(fx.jsonl()).toMatchObject([{ id: "g1", exit: 0 }]);
	}, 60_000);

	test("a running main check finishes and is recorded before the restart", async () => {
		const fx = fixture({ check: `touch "$FAKE_DIR/check-started"; while [ -e "$FAKE_DIR/hold-check" ]; do sleep 0.1; done` }, { ownTool: true });
		writeFileSync(fx.f("hold-check"), "");
		const sha = await gitIn(fx, "rev-parse", "main");
		const loop = startLoop(fx);
		await waitFor(fx, "the main check to start", () => existsSync(fx.f("check-started")));
		const pid = fx.loopPid();
		change(fx);
		await noticed(fx, loop);
		await fx.rounds("restart", 2);
		expect(fx.loopPid()).toBe(pid);
		expect(checksFile(fx)?.results?.[sha]).toBeUndefined();
		rmSync(fx.f("hold-check"));
		await restarted(fx, loop, pid);
		expect(checksFile(fx).results[sha].status).toBe("ok");
		expect(loop.out.indexOf("main passes the check")).toBeLessThan(loop.out.indexOf("↻ restarting"));
	}, 60_000);

	test("a restarted loop that fails at startup isn't restarted again; sessions are left alone", async () => {
		const fx = fixture({}, { ownTool: true });
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const [rec] = fx.records();
		change(fx, "this is not javascript (");
		expect(await exited(fx, loop, "the wrapper to give up", 30_000)).not.toBe(0);
		expect(loop.err).toContain("failed at startup");
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(1);
		expect(readRecord(fx, rec)).toMatchObject({ id: "g1", state: "running" });
		expect(fx.issue()).toMatchObject({ owner: "generator", labels: ["generating"] });
		expect(() => process.kill(Number(readFileSync(fx.f("omp-g1.started"), "utf8").split(" ")[0]), 0)).not.toThrow(); // the agent still runs
	}, 60_000);

	test("a draining loop exits as before even though its source changed", async () => {
		const fx = fixture({}, { ownTool: true });
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		loop.stop();
		await waitFor(fx, "the drain notice", () => loop.out.includes("Draining"));
		change(fx);
		await fx.rounds("restart", 2);
		expect(loop.p.exitCode).toBeNull();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(loop.out).not.toContain("own files changed");
		expect(fx.jsonl()).toMatchObject([{ id: "g1", exit: 0 }]);
	}, 60_000);
});

test("a run's id is the claim's work.run token", async () => {
	const fx = fixture();
	const loop = startLoop(fx);
	await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
	const token = fx.issue().metadata["work.run"];
	expect(token).toMatch(/^[0-9A-Fa-f-]{36}$/);
	expect(fx.records()).toEqual([`${token}.json`]);
	loop.stop();
	fx.release();
	expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	expect(fx.jsonl()).toMatchObject([{ runId: token }]);
}, 60_000);

// ── config ──────────────────────────────────────────────────────────────────────────────────
describe("config", () => {
	test("sessions start in the configured worktrees folder with the session's identity", async () => {
		const fx = fixture({ worktrees: "../wt", shared: [".evidence"] });
		mkdirSync(join(fx.repo, ".evidence")); // as init leaves it
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		const token = fx.issue().metadata["work.run"];
		expect(readFileSync(fx.f("omp-g1.env"), "utf8").trim()).toBe(`${join(fx.dir, "wt/g1")} 1 g1-${token} ${join(import.meta.dir, "../bin/roundhouse")}`); // the loop's own tool, not one on PATH
		expect(existsSync(join(fx.dir, "wt/g1/.evidence"))).toBe(true); // shared from the main checkout
		expect(readlinkSync(join(fx.dir, "wt/g1/.omp/extensions/kata.js"))).toBe(join(import.meta.dir, "../omp/kata.js"));
		expect(readFileSync(join(fx.repo, ".git/info/exclude"), "utf8").split("\n")).toEqual([".check/", "/.evidence", "/.omp/extensions/kata.js", ""]); // ../wt is outside the repo
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a dangling shared link in an existing worktree is relinked on launch", async () => {
		const fx = fixture({ shared: [".evidence"] });
		mkdirSync(join(fx.repo, ".evidence"));
		const wt = join(fx.repo, ".worktrees/g1");
		await gitIn(fx, "worktree", "add", "-q", "--detach", wt, "main");
		symlinkSync(join(fx.dir, "gone"), join(wt, ".evidence")); // its target was removed
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		expect(readlinkSync(join(wt, ".evidence"))).toBe(join(fx.repo, ".evidence"));
		expect(existsSync(join(wt, ".evidence"))).toBe(true);
		expect(loop.out + loop.err).not.toContain("EEXIST");
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	for (const [name, shared, link, setup] of [
		["a nested shared path under an untracked folder links into a new worktree", ["bench/repos"], "bench/repos",
			(fx) => mkdirSync(join(fx.repo, "bench/repos"), { recursive: true })],
		["a glob shared path whose matches sit in untracked folders links into a new worktree", ["spikes/*/.work"], "spikes/a/.work",
			(fx) => mkdirSync(join(fx.repo, "spikes/a/.work"), { recursive: true })], // only in the main checkout
	]) {
		test(name, async () => {
			const fx = fixture({ shared });
			setup(fx);
			const loop = startLoop(fx);
			await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
			expect(readlinkSync(join(fx.repo, ".worktrees/g1", link))).toBe(join(fx.repo, link));
			expect(existsSync(join(fx.repo, ".worktrees/g1", link))).toBe(true);
			loop.stop();
			fx.release();
			expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		}, 60_000);
	}

	test("an existing shared file starts the loop and is linked into a new worktree", async () => {
		const fx = fixture({ shared: [".env"] });
		writeFileSync(join(fx.repo, ".env"), "KEY=1\n");
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		const link = join(fx.repo, ".worktrees/g1/.env");
		expect(readlinkSync(link)).toBe(join(fx.repo, ".env"));
		expect(readFileSync(link, "utf8")).toBe("KEY=1\n");
		expect(existsSync(join(fx.repo, ".git/roundhouse/start-error.json"))).toBe(false);
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a missing shared path isn't made a folder: a file created later is what worktrees link to", async () => {
		const fx = fixture({ shared: [".env"] });
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		expect(existsSync(join(fx.repo, ".env"))).toBe(false);
		writeFileSync(join(fx.repo, ".env"), "KEY=1\n"); // the dangling link now reaches the file
		expect(readFileSync(join(fx.repo, ".worktrees/g1/.env"), "utf8")).toBe("KEY=1\n");
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a missing .evidence (as after a fresh clone) is created, so a worktree can mkdir -p into it", async () => {
		const fx = fixture({ shared: [".evidence"] });
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		const wt = readFileSync(fx.f("omp-g1.env"), "utf8").split(" ")[0];
		const r = Bun.spawnSync(["sh", "-c", "mkdir -p .evidence/x && touch .evidence/x/f"], { cwd: wt, stderr: "pipe" });
		expect(r.stderr.toString()).toBe("");
		expect(r.exitCode).toBe(0);
		expect(existsSync(join(fx.repo, ".evidence/x/f"))).toBe(true);
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a cache copy that fails leaves no partial cache in the new worktree", async () => {
		const fx = fixture({ caches: [".build"], busy: "xcodebuild" }); // fake pgrep: nothing busy, so the main checkout is a source
		mkdirSync(join(fx.repo, ".build"));
		writeFileSync(join(fx.repo, ".build/object"), "");
		const cp = join(fx.dir, "bin/cp"); // copies part of the cache, then fails
		writeFileSync(cp, `#!/bin/sh\necho "$*" >> "$FAKE_DIR/cp.log"\nfor last; do :; done\nmkdir -p "$last" && : > "$last/partial"\nexit 1\n`);
		chmodSync(cp, 0o755);
		const wt = join(fx.repo, ".worktrees/g1");
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		expect(fx.lines("cp.log").some((l) => l.endsWith(` ${join(wt, ".build")}`))).toBe(true); // seeded from the main checkout or .main-check
		expect(existsSync(join(wt, ".build"))).toBe(false);
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a missing config refuses to start and points at init", async () => {
		const fx = fixture();
		rmSync(join(fx.repo, ".roundhouse.json"));
		const loop = startLoop(fx);
		expect(await exited(fx, loop, "the loop to refuse")).toBe(1);
		expect(loop.err).toContain("run roundhouse init");
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
	}, 30_000);
});

// ── claims, recovery and main checks ───────────────────────────────────────────────────────
const runsDir = (fx) => join(fx.repo, ".git/roundhouse/runs");
const setKata = (fx, change) => { const s = JSON.parse(readFileSync(fx.f("kata.json"), "utf8")); change(s); writeFileSync(fx.f("kata.json"), JSON.stringify(s)); };
const readRecord = (fx, name) => JSON.parse(readFileSync(join(runsDir(fx), name), "utf8"));
// Async: Bun.spawnSync can return exit 0 with no output under load, an empty sha (roundhouse#3rn5).
const gitIn = async (fx, ...args) => { const r = await runCommand(["git", ...args], { cwd: fx.repo, env: fx.env }); if (r.code) throw new Error(`git ${args}: ${r.err}`); return r.out; };
const checksFile = (fx) => { try { return JSON.parse(readFileSync(join(fx.repo, ".git/roundhouse/checks.json"), "utf8")); } catch { return null; } };
const owned = (token, labels = ["generating"]) => ({ owner: "generator", labels, metadata: { "work.run": token } });
const claimRecord = (fx, over) => ({ runId: "t1", id: "g1", title: "Issue one", role: "generator", token: "t1", session: "g1-t1", state: "claiming", start: Date.now(), wt: join(fx.repo, ".worktrees/g1"), tab: null, statusFile: join(runsDir(fx), "t1.status"), done: {}, notes: [], launch: {}, ...over });

describe("claiming", () => {
	test("the token is on disk before kata claims; a loop killed mid-claim leaves a blocked record that names how to clear it, never an orphan", async () => {
		const fx = fixture();
		writeFileSync(fx.f("hold-claim"), "");
		const first = startLoop(fx);
		await waitFor(fx, "kata claim to be pending", () => existsSync(fx.f("claim-started")));
		expect(fx.records()).toHaveLength(1);
		const name = fx.records()[0], rec = readRecord(fx, name);
		expect(rec).toMatchObject({ state: "claiming", id: "g1", role: "generator" });
		expect(rec.token).toBe(rec.runId);
		expect(name).toBe(`${rec.token}.json`);
		expect(fx.issue().owner).toBeNull();
		fx.kill9(first);
		rmSync(fx.f("hold-claim")); // next-issue outlives its loop and finishes the claim
		await waitFor(fx, "the orphaned claim to finish", () => fx.issue().metadata["work.attention"] === "ok");
		expect(fx.issue()).toMatchObject({ owner: "generator", metadata: { "work.run": rec.token } });

		const second = startLoop(fx);
		await waitFor(fx, "the restart to report the interrupted claim", () => second.out.includes("is blocked"));
		expect(readRecord(fx, name)).toMatchObject({ state: "blocked" });
		expect(fx.issue().owner).toBe("generator"); // not stolen, not released
		expect(fx.count("kata.log", /\bunassign\b/)).toBe(0);
		expect(fx.count("tern.log", /^tern (new|run) /)).toBe(0);
	}, 60_000);

	test("a claim lost to someone else drops the intent and leaves their ownership alone", async () => {
		const fx = fixture();
		writeFileSync(fx.f("hold-claim"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "kata claim to be pending", () => existsSync(fx.f("claim-started")));
		expect(fx.records()).toHaveLength(1);
		setKata(fx, (s) => Object.assign(s.issues.g1, owned("theirs", [])));
		rmSync(fx.f("hold-claim"));
		await waitFor(fx, "the record to be dropped", () => fx.records().length === 0);
		await fx.rounds("admit", 1, 0); // the admission that made the claim is over
		expect(fx.issue()).toMatchObject({ owner: "generator", metadata: { "work.run": "theirs" } });
		expect(fx.count("kata.log", /\bunassign\b/)).toBe(0);
		expect(fx.count("tern.log", /^tern (new|run) /)).toBe(0);
		expect(loop.p.exitCode).toBeNull();
	}, 60_000);

	test("a restart blocks an unfinished claiming intent whatever the issue says", async () => {
		for (const state of [{ owner: null, labels: [], metadata: {} }, { owner: "generator", labels: [], metadata: {} }, owned("newer", [])]) {
			const fx = fixture();
			setKata(fx, (s) => Object.assign(s.issues.g1, state));
			mkdirSync(runsDir(fx), { recursive: true });
			writeFileSync(join(runsDir(fx), "t1.json"), JSON.stringify(claimRecord(fx)));
			const loop = startLoop(fx);
			await waitFor(fx, "the claiming intent to be reported", () => loop.out.includes("is blocked"));
			expect(readRecord(fx, "t1.json")).toMatchObject({ state: "blocked" });
			expect(fx.count("kata.log", /\bunassign\b/)).toBe(0);
			expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
			fx.kill9(loop);
		}
	}, 90_000);

	test("a launching record whose tab is gone is blocked, visible in the record, and leaves the claim untouched", async () => {
		const fx = fixture();
		setKata(fx, (s) => Object.assign(s.issues.g1, owned("t1")));
		mkdirSync(runsDir(fx), { recursive: true });
		writeFileSync(join(runsDir(fx), "t1.json"), JSON.stringify(claimRecord(fx, { state: "launching", launch: { typing: true } })));
		const loop = startLoop(fx);
		await waitFor(fx, "the block alert", () => loop.out.includes("is blocked"));
		expect(readRecord(fx, "t1.json")).toMatchObject({ state: "blocked" });
		expect(fx.issue()).toMatchObject({ owner: "generator", labels: ["generating"], metadata: { "work.run": "t1" } });
		expect(fx.count("kata.log", /\b(unassign|label rm)\b/)).toBe(0);
	}, 30_000);
});

describe("startup recovery", () => {
	test("no admission while earlier records are still being registered, even when one finishes finalizing first", async () => {
		const fx = fixture();
		setKata(fx, (s) => {
			Object.assign(s.issues.g1, owned("tok1"));
			s.issues.g2 = { ...s.issues.g1, short_id: "g2", title: "Issue two", ...owned("tok2") };
		});
		mkdirSync(runsDir(fx), { recursive: true });
		for (const n of ["x1", "x2"]) writeFileSync(join(runsDir(fx), `${n}.json`), "{}");
		const [firstName, secondName] = readdirSync(runsDir(fx)); // the order the loop will meet them in
		const fin = firstName.replace(".json", ""), held = secondName.replace(".json", "");
		writeFileSync(join(runsDir(fx), firstName), JSON.stringify(claimRecord(fx, { runId: fin, token: "tok1", session: "g1-tok1", state: "finalizing", exit: 0, tab: "55", wt: fx.repo, statusFile: join(runsDir(fx), `${fin}.status`), launch: { typing: true } })));
		writeFileSync(join(runsDir(fx), secondName), JSON.stringify(claimRecord(fx, { runId: held, id: "g2", title: "Issue two", token: "tok2", session: "g2-tok2", state: "claimed", statusFile: join(runsDir(fx), `${held}.status`), wt: join(fx.repo, ".worktrees/g2") })));
		writeFileSync(fx.f("hold-show-g2"), ""); // registering the second record stays stuck until released
		const loop = startLoop(fx, ["--slots", "2"]);
		await waitFor(fx, "the finalizing record to finish", () => fx.jsonl().some((r) => r.runId === fin));
		await fx.rounds("admit", 1, 0); // the finalized record's admission, refused while recovery runs
		expect(fx.count("kata.log", /^ready\b/)).toBe(0); // nothing was picked
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
		expect(fx.count("tern.log", /^tern (new|run) /)).toBe(0);
		rmSync(fx.f("hold-show-g2"));
		await waitFor(fx, "the held record to be released", () => fx.count("kata.log", /\bunassign g2 --expect-owner generator/) >= 1);
		expect(loop.p.exitCode).toBeNull();
	}, 60_000);
});

describe("main check", () => {
	const commit = async (fx, message) => { await gitIn(fx, "add", "-A"); await gitIn(fx, "commit", "-q", "-m", message); return await gitIn(fx, "rev-parse", "main"); };
	const verdict = async (fx, sha) => { await waitFor(fx, "the main verdict", () => checksFile(fx)?.results?.[sha]); return checksFile(fx); };

	test("a dirty .main-check is refreshed to the exact commit before the check, so it can't turn a failing main green", async () => {
		const fx = fixture({ check: "test ! -e bad" });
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
		const fx = fixture({ check: "exit 1" });
		const sha = await gitIn(fx, "rev-parse", "main");
		writeFileSync(join(fx.repo, ".roundhouse.json"), JSON.stringify({ check: "exit 0" })); // uncommitted edit of the root config
		startLoop(fx);
		const state = await verdict(fx, sha);
		expect(state.results[sha].status).toBe("fail");
		expect(state.broken.check).toBe("exit 1");
	}, 60_000);

	test("a committed config with no valid check is unknown, never a pass", async () => {
		const fx = fixture();
		writeFileSync(join(fx.repo, ".roundhouse.json"), JSON.stringify({ check: "" }));
		const sha = await commit(fx, "invalid committed policy");
		writeFileSync(join(fx.repo, ".roundhouse.json"), JSON.stringify({ check: "exit 0" })); // the checkout itself is valid
		const loop = startLoop(fx);
		const state = await verdict(fx, sha);
		expect(state.results[sha].status).toBe("unknown");
		expect(state.broken).toBeNull();
		expect(loop.out).not.toContain("main passes the check");
		expect(loop.out).toContain("has no check command");
	}, 60_000);

	test("the main check waits its turn at the verification lock, says so in status and the feed, and runs once it's free", async () => {
		const fx = fixture();
		const log = fx.f("order.log");
		// the committed check runs $VERIFY_BODY when set: the holder's own command, through the only check verify runs
		writeFileSync(join(fx.repo, ".roundhouse.json"), JSON.stringify({ check: `if [ -n "$VERIFY_BODY" ]; then eval "$VERIFY_BODY"; else echo main-check >> ${log}; fi` }));
		const sha = await commit(fx, "check that logs");
		const go = fx.f("go");
		// it fails, so the main check can't reuse it as a pass at this SHA: it runs its own
		const holder = fx.spawn(["verify", "--fresh", "--for", "merge feat"], "ignore", { VERIFY_BODY: `echo enter-holder >> ${log}; until [ -e ${go} ]; do sleep 0.05; done; echo exit-holder >> ${log}; exit 1` });
		await waitFor(fx, "the holder to run", () => fx.lines("order.log").includes("enter-holder"));
		const loop = startLoop(fx);
		const status = () => JSON.parse(Bun.spawnSync([join(fx.tool, "bin/roundhouse"), "status", "--json"], { cwd: fx.repo, env: fx.env }).stdout.toString());
		await waitFor(fx, "the main check to wait", () => status().verify.waiting.some((w) => w.for === "main check"));
		const s = status();
		expect(s.checking).toBe(sha);
		expect(s.verify.holder).toMatchObject({ for: "merge feat", pid: holder.p.pid });
		expect(fx.lines("order.log")).toEqual(["enter-holder"]); // the main check hasn't entered
		await waitFor(fx, "the wait in the feed", () => loop.out.includes(`main check: waiting for verification: 1st in line, held by merge feat (pid ${holder.p.pid})`));
		writeFileSync(go, "");
		const state = await verdict(fx, sha);
		expect(state.results[sha].status).toBe("ok");
		expect(fx.lines("order.log")).toEqual(["enter-holder", "exit-holder", "main-check"]);
		expect(loop.out).toContain("main check: verification starts after waiting");
		expect(status().verify).toEqual({ holder: null, waiting: [] });
	}, 60_000);

	test("a main check that gives up waiting for the verification lock records nothing failed and files no repair", async () => {
		const fx = fixture({ check: 'if [ -n "$VERIFY_BODY" ]; then eval "$VERIFY_BODY"; else exit 1; fi' });
		fx.env.ROUNDHOUSE_VERIFY_TIMEOUT = "1";
		const sha = await gitIn(fx, "rev-parse", "main");
		const go = fx.f("go");
		fx.spawn(["verify", "--fresh", "--for", "someone"], "ignore", { VERIFY_BODY: `until [ -e ${go} ]; do sleep 0.05; done` });
		await waitFor(fx, "the holder", () => existsSync(join(fx.repo, ".git/roundhouse/verify/holder.json")));
		const loop = startLoop(fx);
		const state = await verdict(fx, sha);
		expect(state.results[sha].status).toBe("unknown");
		expect(state.broken).toBeNull();
		expect(loop.out).toContain("didn't run: main check: gave up after 1s waiting for verification, held by someone");
		expect(fx.count("kata.log", /^create /)).toBe(0);
		writeFileSync(go, "");
	}, 60_000);

	test("a .main-check deleted while still registered is added again and the check recorded, not unknown", async () => {
		const fx = fixture();
		const loop = startLoop(fx);
		expect((await verdict(fx, await gitIn(fx, "rev-parse", "main"))).results).toBeTruthy();
		const mc = join(fx.repo, ".worktrees/.main-check");
		rmSync(mc, { recursive: true, force: true }); // git still lists it
		expect(await gitIn(fx, "worktree", "list", "--porcelain")).toContain(mc);
		await gitIn(fx, "commit", "-q", "--allow-empty", "-m", "move main");
		const sha = await gitIn(fx, "rev-parse", "main");
		process.kill(fx.loopPid(), "SIGUSR2"); // stands in for the 60 s tick
		const state = await verdict(fx, sha);
		expect(state.results[sha].status).toBe("ok");
		expect(loop.out).not.toContain("missing but already registered");
	}, 60_000);

	test("a launch whose worktree was deleted while still registered starts its session, counting no infrastructure failure", async () => {
		const fx = fixture({ limits: { infra: 1 } }); // one counted failure would drain it
		writeFileSync(fx.f("hold-claim"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "kata claim to be pending", () => existsSync(fx.f("claim-started"))); // past the startup prune
		const wt = join(fx.repo, ".worktrees/g1");
		await gitIn(fx, "worktree", "add", "-q", "--detach", wt, "main");
		rmSync(wt, { recursive: true, force: true });
		rmSync(fx.f("hold-claim"));
		await waitFor(fx, "the agent to start", () => existsSync(fx.f("omp-g1.started")));
		expect(existsSync(wt)).toBe(true);
		const counters = join(fx.repo, ".git/roundhouse/counters.json");
		expect(existsSync(counters) ? JSON.parse(readFileSync(counters, "utf8")).infra : 0).toBe(0);
		expect(loop.out).not.toContain("missing but already registered");
		fx.release();
	}, 60_000);

	test("a check that leaves the tree dirty isn't recorded as ok", async () => {
		const fx = fixture({ check: "touch litter" });
		const sha = await gitIn(fx, "rev-parse", "main");
		const loop = startLoop(fx);
		const state = await verdict(fx, sha);
		expect(state.results[sha].status).toBe("unknown");
		expect(loop.out).toContain("it has uncommitted or untracked files");
	}, 60_000);

	test("a deleted repair issue is replaced and admission narrows to the new one", async () => {
		const fx = fixture({ check: "exit 1" });
		const sha = await gitIn(fx, "rev-parse", "main");
		mkdirSync(join(fx.repo, ".git/roundhouse"), { recursive: true });
		writeFileSync(join(fx.repo, ".git/roundhouse/checks.json"), JSON.stringify({ results: { [sha]: { status: "fail", at: 1 } }, broken: { sha, at: 1, check: "exit 1" }, repair: { sha, issue: "gone" } }));
		const loop = startLoop(fx);
		await waitFor(fx, "the replacement repair issue", () => checksFile(fx)?.repair?.issue === "fix1");
		expect(fx.lines("kata.log").join("\n")).toContain(`--idempotency-key main-fail-${sha}-after-gone`); // the body spans lines
		await waitFor(fx, "admission to narrow to it", () => loop.out.includes("fix1 is the only work admitted"));
		expect(fx.count("kata.log", /\bclaim g1\b/)).toBe(0);
	}, 60_000);

	// A closed repair issue on main's unchanged SHA: the check reruns there rather than admission staying
	// narrowed to an issue kata ready never lists.
	const closedRepair = async (check) => {
		const fx = fixture({ check });
		const sha = await gitIn(fx, "rev-parse", "main");
		const kata = join(fx.dir, "fake/kata.json"), s = JSON.parse(readFileSync(kata, "utf8"));
		s.issues.fix0 = { short_id: "fix0", title: "Fix main", status: "closed", labels: ["harness"], owner: null, priority: 0, created_at: "2026-01-01T00:00:00Z", metadata: {} };
		writeFileSync(kata, JSON.stringify(s));
		mkdirSync(join(fx.repo, ".git/roundhouse"), { recursive: true });
		writeFileSync(join(fx.repo, ".git/roundhouse/checks.json"), JSON.stringify({ results: { [sha]: { status: "fail", at: 1 } }, broken: { sha, at: 1, check }, repair: { sha, issue: "fix0" } }));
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

	test("a closed repair issue on an unchanged main that still fails is reopened and admission narrows to it", async () => {
		const { fx, kata } = await closedRepair("exit 1");
		const loop = startLoop(fx);
		await waitFor(fx, "admission to narrow to the reopened issue", () => loop.out.includes("fix0 is reopened and the only work admitted"));
		expect(checksFile(fx).repair.issue).toBe("fix0");
		expect(JSON.parse(readFileSync(kata, "utf8")).issues.fix0.status).toBe("open");
		expect(fx.count("kata.log", /\bclaim g1\b/)).toBe(0);
	}, 60_000);

	// Main moves on while its check runs at X: X's check is killed and nothing is recorded for it.
	const supersededCheck = async (verified) => {
		const fx = fixture();
		const log = fx.f("checks.log"), pid = fx.f("x.pid");
		writeFileSync(join(fx.repo, ".roundhouse.json"), JSON.stringify({ check: `echo x >> ${log}; echo $$ > ${pid}; while :; do sleep 0.05; done` }));
		const x = await commit(fx, "a check that never ends");
		const loop = startLoop(fx);
		await waitFor(fx, "the check at X", () => existsSync(pid) && readFileSync(pid, "utf8").trim());
		const xpid = Number(readFileSync(pid, "utf8"));
		const yCheck = `echo y >> ${log}`;
		writeFileSync(join(fx.repo, ".roundhouse.json"), JSON.stringify({ check: yCheck }));
		const y = await commit(fx, "move main");
		if (verified) writeFileSync(join(fx.repo, ".git/roundhouse/verified.json"), JSON.stringify({ sha: y, check: yCheck }));
		process.kill(fx.loopPid(), "SIGUSR2"); // stands in for the 60 s tick
		const state = await verdict(fx, y);
		expect(state.results[y].status).toBe("ok");
		expect(state.results[x]).toBeUndefined();
		await waitFor(fx, "X's check process to be gone", () => { try { process.kill(xpid, 0); return false; } catch { return true; } });
		expect(loop.out).toContain(`checking main at ${x.slice(0, 8)} stopped because main is now ${y.slice(0, 8)}`);
		return { fx, loop, x, y };
	};

	test("a main check on a commit main has left is stopped, records nothing, and the check runs at the new tip", async () => {
		const { fx } = await supersededCheck(false);
		expect(fx.lines("checks.log")).toEqual(["x", "y"]);
	}, 60_000);

	test("main moving to a commit roundhouse merge verified stops the check and runs no other", async () => {
		const { fx, loop, y } = await supersededCheck(true);
		expect(loop.out).toContain(`main passes the check at ${y.slice(0, 8)} (roundhouse merge ran it)`);
		const m = fx.mark();
		process.kill(fx.loopPid(), "SIGUSR2"); // another tick: its main round finds y recorded and runs nothing
		await fx.rounds("main", 1, m);
		expect(fx.lines("checks.log")).toEqual(["x"]);
	}, 60_000);

	test("a check that fails at a commit main has since left files nothing and doesn't narrow admission", async () => {
		const fx = fixture();
		const ySha = fx.f("y.sha");
		writeFileSync(join(fx.repo, ".roundhouse.json"), JSON.stringify({ check: `git update-ref refs/heads/main "$(cat ${ySha})"; exit 1` }));
		const x = await commit(fx, "a check that moves main, then fails");
		writeFileSync(join(fx.repo, ".roundhouse.json"), JSON.stringify({ check: "exit 0" }));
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
		const fx = fixture();
		const x = await gitIn(fx, "rev-parse", "main");
		await gitIn(fx, "commit", "-q", "--allow-empty", "-m", "fix main");
		const y = await gitIn(fx, "rev-parse", "main");
		const kata = join(fx.dir, "fake/kata.json"), s = JSON.parse(readFileSync(kata, "utf8"));
		// needs-human keeps admission from launching it before the check ends
		s.issues.fix0 = { short_id: "fix0", title: "Fix main", status: "open", labels: ["harness", "needs-human"], owner: null, priority: 0, created_at: "2026-01-01T00:00:00Z", metadata: {}, ...fix0 };
		writeFileSync(kata, JSON.stringify(s));
		mkdirSync(join(fx.repo, ".git/roundhouse"), { recursive: true });
		writeFileSync(join(fx.repo, ".git/roundhouse/checks.json"), JSON.stringify({ results: { [x]: { status: "fail", at: 1 } }, broken: { sha: x, at: 1, check: "exit 1" }, repair: { sha: x, issue: "fix0" } }));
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

// ── failures while launching ────────────────────────────────────────────────────────────────
describe("launch failures", () => {
	test("a tab tern made before tern new tab failed is found and closed", async () => {
		const fx = fixture();
		writeFileSync(fx.f("tabs/50"), "/somewhere/else"); // someone else's tab: never touched
		writeFileSync(fx.f("fail-new"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "the failed launch", () => loop.out.includes("can't start generator g1"));
		await waitFor(fx, "the stray tab to close", () => existsSync(fx.f("closed-102")));
		expect(existsSync(fx.f("closed-50"))).toBe(false);
		expect(fx.count("tern.log", /^tern run /)).toBe(0);
	}, 30_000);

	test("a tab that won't close while abandoning a launch is reported with its id and the error", async () => {
		const fx = fixture();
		writeFileSync(fx.f("fail-new"), "");
		writeFileSync(fx.f("fail-close"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "the close failure", () => loop.out.includes("couldn't close tab 101 (g1): no such block"));
	}, 30_000);
});

// ── bare roundhouse: loops are the Tern plugin's to start ───────────────────────────────────
test("bare roundhouse and roundhouse --slots N start no loop: they point at the Roundhouse block and the headless command, and exit 2", async () => {
	const fx = fixture();
	for (const args of [[], ["--slots", "2"], ["--model", "a/b"]]) {
		const r = await cli(fx, args);
		expect(r.code).toBe(2);
		expect(r.out).toBe("");
		expect(r.err).toContain("Loops are started from the Roundhouse block in Tern");
		expect(r.err).toContain("roundhouse run --session <name>");
	}
	expect(fx.count("tern.log", /./)).toBe(0);
	expect(fx.count("kata.log", /./)).toBe(0);
	expect(existsSync(join(fx.repo, ".git/roundhouse"))).toBe(false);
}, 30_000);

// ── waiting and reply: what the block's reply runs, from any terminal ───────────────────────
describe("waiting and reply from another terminal", () => {
	const asked = (id, comments, more = {}) => ({ short_id: id, title: `Issue ${id}`, status: "open", labels: ["needs-human"], owner: null, priority: 1, created_at: "2026-01-02T00:00:00Z", metadata: {}, comments, ...more });
	const c = (author, body, at) => ({ author, body, created_at: `2026-01-0${at}T00:00:00Z` });

	test("waiting lists every issue waiting on you, oldest first, with its question: the newest comment that isn't yours", async () => {
		const fx = fixture();
		setKata(fx, (s) => {
			s.issues.h2 = asked("h2", [c("roundhouse", "roundhouse: 3 generator sessions in a row left h2 where it was. Read their comments, then reply.", 4)], { created_at: "2026-01-03T00:00:00Z" });
			s.issues.h1 = asked("h1", [c("generator", "old question", 2), c("evaluator", "which one?", 3), c("human", "a note of mine", 4)], { metadata: { "work.attention_msg": "pick a name" } });
		});
		const r = await cli(fx, ["waiting"]);
		expect(r.code).toBe(0);
		expect(JSON.parse(r.out)).toEqual([
			{ id: "h1", title: "Issue h1", why: "pick a name", question: { author: "evaluator", at: "2026-01-03T00:00:00Z", body: "which one?" } },
			{ id: "h2", title: "Issue h2", why: null, question: { author: "roundhouse", at: "2026-01-04T00:00:00Z", body: "roundhouse: 3 generator sessions in a row left h2 where it was. Read their comments, then reply." } },
		]);
	});

	// The judge finds every question technical and none of the human's kinds, so only who labelled decides.
	const technical = (fx) => writeFileSync(fx.f("judge.answer"), JSON.stringify({ technical: 0.95, product: 0, money: 0, physical: 0, contract: 0, review: 0 }));
	test("a needs-human the human added is their hold: the waiting check leaves it, posts nothing, and sends nothing back", async () => {
		const fx = fixture();
		technical(fx);
		setKata(fx, (s) => { delete s.issues.g1; s.issues.h1 = asked("h1", [c("generator", "Implemented the cache with lru-cache; tests pass.", 2)], { labelBy: { "needs-human": "human" } }); });
		const loop = startLoop(fx);
		await waitFor(fx, "h1 listed as waiting on you", () => loop.out.includes("h1  Issue h1"));
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		const h1 = JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues.h1;
		expect(h1.labels).toEqual(["needs-human"]);
		expect(h1.comments.map((x) => x.author)).toEqual(["generator"]);
		expect(fx.count("kata.log", /^(--as \S+ )?(comment|label) h1/)).toBe(0);
		expect(loop.out).not.toContain("question sent back to the agent");
	}, 60_000);

	test("an agent's technical needs-human question goes back to the agent with roundhouse's comment", async () => {
		const fx = fixture();
		technical(fx);
		setKata(fx, (s) => { delete s.issues.g1; s.issues.h1 = asked("h1", [c("evaluator", "a review note", 2), c("generator", "Should the cache use lru-cache or a Map?", 3)], { labelBy: { "needs-human": "generator" } }); });
		const loop = startLoop(fx);
		await waitFor(fx, "the question sent back", () => loop.out.includes("question sent back to the agent"));
		expect(loop.out).toMatch(/h1 {2}.*question sent back to the agent/);
		const h1 = JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues.h1;
		expect(h1.labels).not.toContain("needs-human");
		expect(h1.comments.at(-1)).toMatchObject({ author: "roundhouse", body: expect.stringContaining("Decide it, say what you decided and why, and carry on.") });
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a reply to an issue the running loop stopped at the no-progress limit is posted as yours, and the loop launches it again", async () => {
		const fx = fixture({ limits: { noProgress: 1 } });
		writeFileSync(fx.f("exit-g1"), "0");
		const loop = startLoop(fx);
		await waitFor(fx, "the escalation", () => fx.issue().labels.includes("needs-human"));
		rmSync(fx.f("exit-g1")); // the next session waits for release
		const r = await cli(fx, ["reply", "g1", "-m", "carry on"]);
		expect(r.code).toBe(0);
		expect(r.out).toContain("Posted your reply on g1; removed needs-human. It's back in the queue: the running loop picks it up now.");
		expect(fx.issue().comments.at(-1)).toMatchObject({ author: "human", body: "carry on" });
		expect(fx.issue().labels).not.toContain("needs-human");
		await waitFor(fx, "the issue launched again", () => fx.count("tern.log", /^tern run /) === 2, 15_000); // well inside the loop's 60 s tick: the reply woke it
		expect(JSON.parse(readFileSync(join(fx.repo, ".git/roundhouse/counters.json"), "utf8")).noProgress).toEqual({});
		fx.release();
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a retried reply whose needs-human removal failed posts nothing, says so, and the next loop launches the issue", async () => {
		const fx = fixture();
		setKata(fx, (s) => { delete s.issues.g1; s.issues.h1 = asked("h1", [c("generator", "which one?", 2)]); });
		mkdirSync(join(fx.repo, ".git/roundhouse"), { recursive: true });
		writeFileSync(join(fx.repo, ".git/roundhouse/counters.json"), JSON.stringify({ infra: 0, noProgress: { "generator h1": 3 }, rounds: {}, counted: [] }));
		writeFileSync(fx.f("fail-label-rm"), "");
		let r = await cli(fx, ["reply", "h1", "-m", "an answer"]);
		expect(r.code).toBe(1);
		expect(r.err).toContain("Posted your reply on h1, but removing needs-human failed: kata label rm: label rm failed");
		rmSync(fx.f("fail-label-rm"));
		r = await cli(fx, ["reply", "h1", "-m", "an answer"]);
		expect(r.code).toBe(0);
		expect(r.out).toContain("Your reply on h1 was already the newest comment, so nothing was posted again; removed needs-human. It's back in the queue: the next loop picks it up.");
		expect(fx.count("kata.log", /^comment h1 -m/)).toBe(1);
		expect(fx.count("kata.log", /^label rm h1 needs-human/)).toBe(2);
		const h1 = JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues.h1;
		expect(h1.labels).toEqual([]);
		expect(h1.comments.map((x) => x.body)).toEqual(["which one?", "an answer"]);
		const loop = startLoop(fx); // no loop ran: the next one clears h1's counters before admitting it
		await waitFor(fx, "h1 launched", () => existsSync(fx.f("omp-h1.started")));
		expect(fx.count("kata.log", /^label add h1 needs-human/)).toBe(0);
		fx.release("h1");
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("reply refuses an issue that isn't waiting on you, and an empty reply", async () => {
		const fx = fixture();
		setKata(fx, (s) => { s.issues.h1 = asked("h1", [c("generator", "which one?", 2)]); });
		let r = await cli(fx, ["reply", "g1", "-m", "hi"]);
		expect([r.code, r.err.trim()]).toEqual([1, "g1 isn't waiting on you (no needs-human label): nothing posted."]);
		r = await cli(fx, ["reply", "h1", "-m", "  "]);
		expect([r.code, r.err.trim()]).toEqual([2, "Empty reply: nothing posted."]);
		expect(fx.count("kata.log", /^(comment|label)/)).toBe(0);
	});
});

// ── budget: spend comes from the omp costs the log recorded ─────────────────────────────────
describe("budget", () => {
	const logged = (fx, entries) => { mkdirSync(join(fx.repo, ".git/roundhouse"), { recursive: true }); writeFileSync(join(fx.repo, ".git/roundhouse/log.jsonl"), entries.map((e) => JSON.stringify(e)).join("\n") + "\n"); };

	test("an issue whose logged sessions reach budget.issue isn't launched again and asks you, stating its spend", async () => {
		const fx = fixture({ budget: { issue: 2 } });
		logged(fx, [{ runId: "old", id: "g1", role: "generator", end: "2026-01-01T00:00:00Z", omp: { session: "s0", cost: 0.75 } }]);
		writeFileSync(fx.f("cost-g1"), "1.5");
		const loop = startLoop(fx);
		await waitFor(fx, "the generator", () => existsSync(fx.f("omp-g1.started"))); // $0.75 of $2: it runs
		fx.release(); // $2.25 logged, and g1 goes to review
		await waitFor(fx, "the escalation", () => fx.issue().labels.includes("needs-human"));
		expect(fx.lines("kata.log").find((l) => /^label add g1 needs-human/.test(l))).toContain("g1's sessions spent $2.25 of its $2.00 budget (budget.issue), so it isn't launched again");
		await waitFor(fx, "the spend in the loop's output", () => loop.out.includes("g1's sessions spent $2.25 of its $2.00 budget")); // printed after the label lands
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.count("tern.log", /^tern run /)).toBe(1); // no evaluator
		expect(fx.issue()).toMatchObject({ owner: null, labels: ["needs-review", "needs-human"] });
	}, 60_000);

	test("when the run's logged cost reaches budget.run the loop drains and notifies; earlier runs don't count", async () => {
		const fx = fixture({ budget: { run: 1 } });
		logged(fx, [{ runId: "old", id: "g0", role: "generator", end: "2026-01-01T00:00:00Z", omp: { session: "s0", cost: 50 } }]);
		writeFileSync(fx.f("cost-g1"), "1.25");
		const loop = startLoop(fx);
		await waitFor(fx, "the generator", () => existsSync(fx.f("omp-g1.started")));
		fx.release(); // g1 goes to review, which an undrained loop would hand to an evaluator
		expect(await exited(fx, loop, "the loop to drain and exit")).toBe(0);
		expect(loop.out).toContain("This run's sessions spent $1.25 of its $1.00 budget (budget.run). Draining");
		expect(fx.lines("osascript.log").some((l) => l.includes("draining: this run spent $1.25 of its $1.00 budget"))).toBe(true);
		expect(fx.count("tern.log", /^tern run /)).toBe(1);
		expect(fx.issue()).toMatchObject({ owner: null, labels: ["needs-review"] });
	}, 60_000);

	test("without budget, logged costs change nothing: the evaluator follows", async () => {
		const fx = fixture();
		logged(fx, [{ runId: "old", id: "g1", role: "generator", end: "2026-01-01T00:00:00Z", omp: { session: "s0", cost: 500 } }]);
		writeFileSync(fx.f("cost-g1"), "100");
		const loop = startLoop(fx);
		fx.release();
		await waitFor(fx, "both sessions", () => fx.jsonl().filter((r) => r.id === "g1").length >= 3);
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.jsonl().slice(1, 3)).toMatchObject([{ role: "generator", omp: { cost: 100 } }, { role: "evaluator", omp: { cost: 100 } }]);
		expect(fx.count("kata.log", /^label add g1 needs-human/)).toBe(0);
	}, 60_000);
});

// ── published work: an issue whose branch main has, published by roundhouse merge, gets no evaluator ──
describe("published", () => {
	const published = async (fx, children) => {
		const sha = await gitIn(fx, "rev-parse", "main");
		await gitIn(fx, "branch", "roundhouse/g1", sha); // all of it in main, as after a publish (or a fast-forward to main)
		mkdirSync(join(fx.repo, ".git/roundhouse/published"), { recursive: true });
		writeFileSync(join(fx.repo, `.git/roundhouse/published/${sha}.json`), JSON.stringify({ sha, branch: "roundhouse/g1", at: "2026-01-02T00:00:00Z", remote: "origin", push: "disabled" }));
		setKata(fx, (s) => Object.assign(s.issues.g1, { labels: ["needs-review"], metadata: { "work.branch": "roundhouse/g1" }, children }));
		return sha;
	};

	test("with every acceptance entry closed it's closed with the published commit, no evaluator launched", async () => {
		const fx = fixture();
		const sha = await published(fx, [{ short_id: "a1", status: "closed" }]);
		const loop = startLoop(fx);
		await waitFor(fx, "g1 closed and released", () => fx.issue().status === "closed" && fx.issue().owner === null);
		await waitFor(fx, "the reason in the loop's output", () => loop.out.includes(`roundhouse/g1 is in main, published at ${sha.slice(0, 8)} (2026-01-02T00:00:00Z): closed without another evaluator`));
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.lines("kata.log").find((l) => l.startsWith("close g1"))).toStartWith(`close g1 --done --commit ${sha} -m roundhouse: roundhouse/g1 is in main`);
		expect(fx.count("tern.log", /^tern run /)).toBe(0);
		expect(fx.issue().labels).toEqual(["needs-review"]);
	}, 60_000);

	test("with an acceptance entry open it asks you, naming it, and launches no evaluator", async () => {
		const fx = fixture();
		await published(fx, [{ short_id: "a1", status: "closed" }, { short_id: "a2", status: "open" }]);
		const loop = startLoop(fx);
		await waitFor(fx, "the escalation", () => fx.issue().labels.includes("needs-human") && fx.issue().owner === null);
		expect(fx.issue().comments.at(-1).body).toContain("roundhouse/g1 is in main, published at");
		expect(fx.issue().comments.at(-1).body).toContain("but acceptance a2 is still open. No evaluator is launched to re-verify a commit main already has.");
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.count("tern.log", /^tern run /)).toBe(0);
		expect(fx.issue()).toMatchObject({ status: "open", labels: ["needs-review", "needs-human"] });
	}, 60_000);
});

// ── limits: the retry thresholds come from .roundhouse.json ─────────────────────────────────
describe("limits", () => {
	test("limits.noProgress 1: one session that leaves the issue where it was asks you", async () => {
		const fx = fixture({ limits: { noProgress: 1 } });
		writeFileSync(fx.f("exit-g1"), "0");
		const loop = startLoop(fx);
		await waitFor(fx, "the escalation", () => fx.issue().labels.includes("needs-human"));
		expect(fx.lines("kata.log").find((l) => /^label add g1 needs-human/.test(l))).toContain("1 generator sessions in a row left g1 where it was");
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.count("tern.log", /^tern run /)).toBe(1);
	}, 60_000);

	test("needs-human taken off with kata label rm, not roundhouse reply, relaunches the issue in a running loop", async () => {
		const fx = fixture({ limits: { noProgress: 1 } });
		writeFileSync(fx.f("exit-g1"), "0");
		const loop = startLoop(fx);
		await waitFor(fx, "the escalation", () => fx.issue().labels.includes("needs-human"));
		rmSync(fx.f("exit-g1")); // the next session waits for release
		expect(Bun.spawnSync(["kata", "label", "rm", "g1", "needs-human"], { env: fx.env }).exitCode).toBe(0);
		process.kill(fx.loopPid(), "SIGUSR2"); // stands in for the 60 s tick, which would find it the same way
		await waitFor(fx, "the issue launched again", () => fx.count("tern.log", /^tern run /) === 2, 15_000);
		expect(fx.count("kata.log", /^label add g1 needs-human/)).toBe(1);
		expect(JSON.parse(readFileSync(join(fx.repo, ".git/roundhouse/counters.json"), "utf8"))).toMatchObject({ noProgress: {}, escalated: {} });
		fx.release();
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("needs-human taken off with kata label rm while no loop runs: the next loop launches the issue", async () => {
		const fx = fixture({ limits: { noProgress: 1 } });
		writeFileSync(fx.f("exit-g1"), "0");
		let loop = startLoop(fx);
		await waitFor(fx, "the escalation", () => fx.issue().labels.includes("needs-human"));
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		rmSync(fx.f("exit-g1"));
		expect(Bun.spawnSync(["kata", "label", "rm", "g1", "needs-human"], { env: fx.env }).exitCode).toBe(0);
		loop = startLoop(fx);
		await waitFor(fx, "the issue launched again", () => fx.count("tern.log", /^tern run /) === 2, 15_000);
		expect(fx.count("kata.log", /^label add g1 needs-human/)).toBe(1);
		fx.release();
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("limits.infra 1: one crashed session drains the loop and notifies", async () => {
		const fx = fixture({ limits: { infra: 1 } });
		writeFileSync(fx.f("exit-g1"), "7");
		const loop = startLoop(fx);
		expect(await exited(fx, loop, "the loop to drain and exit")).toBe(0);
		expect(loop.out).toContain("1 infrastructure failures in a row");
		expect(fx.lines("osascript.log").some((l) => l.includes("repeated infrastructure failures"))).toBe(true);
		expect(fx.count("tern.log", /^tern run /)).toBe(1);
	}, 60_000);

	test("an invalid limits value stops the loop and --dry-run at startup, naming it", async () => {
		const fx = fixture({ limits: { rounds: 0 } });
		const loop = startLoop(fx, ["--slots", "1"]);
		expect(await exited(fx, loop, "the loop to refuse")).not.toBe(0);
		expect(loop.out + loop.err).toContain("limits must be an object with only noProgress, rounds and infra, each a positive integer");
		expect(existsSync(fx.f("omp-g1.argv"))).toBe(false);
		const { code, out, err } = await cli(fx, ["--dry-run"], 30_000);
		expect(code).not.toBe(0);
		expect(out + err).toContain("limits must be");
	}, 60_000);
});

// ── notify: the optional hook beside the macOS notification ─────────────────────────────────
describe("notify hook", () => {
	const title = `say "hi" $(touch "$FAKE_DIR/pwned") \`touch "$FAKE_DIR/pwned2"\`; touch "$FAKE_DIR/pwned3" 'x'`;
	const waitingOnYou = (fx) => setKata(fx, (s) => { delete s.issues.g1; s.issues.h1 = { short_id: "h1", title, status: "open", labels: ["needs-human"], owner: null, priority: 1, created_at: "2026-01-02T00:00:00Z", metadata: {} }; });

	test("runs for every notification with the message as one argument, never as shell text", async () => {
		const fx = fixture({ notify: `printf '%s\\n' "$1" >> "$FAKE_DIR/hook.log"` });
		waitingOnYou(fx);
		const loop = startLoop(fx);
		await waitFor(fx, "the waiting notification", () => fx.lines("hook.log").length >= 2);
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		await waitFor(fx, "the stop notification", () => fx.lines("hook.log").includes("The loop stopped."));
		const hook = fx.lines("hook.log");
		expect(hook).toContain(`h1 needs you: ${title}`);
		expect(hook).toContain("Nothing is ready: waiting on you.");
		expect(fx.lines("osascript.log").length).toBe(hook.length); // alongside, not instead
		expect(["pwned", "pwned2", "pwned3"].filter((f) => existsSync(fx.f(f)))).toEqual([]);
	}, 30_000);

	test("a failing hook is reported once and the loop carries on", async () => {
		const fx = fixture({ notify: `echo x >> "$FAKE_DIR/hook.log"; exit 3` });
		waitingOnYou(fx);
		const loop = startLoop(fx);
		await waitFor(fx, "two hook runs", () => fx.lines("hook.log").length >= 2);
		await fx.rounds("pause", 3);
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(loop.out.split("The notify command failed (exit 3)").length - 1).toBe(1);
	}, 30_000);
});

describe("dry run", () => {
	const issue = (short_id, more = {}) => ({ short_id, title: `Issue ${short_id}`, status: "open", labels: [], owner: null, priority: 2, created_at: "2026-01-01T00:00:00Z", metadata: {}, ...more });
	const seed = (fx, list) => writeFileSync(fx.f("kata.json"), JSON.stringify({ issues: Object.fromEntries(list.map((i) => [i.short_id, i])) }));
	// Every file under .git/roundhouse with its bytes (null when the folder doesn't exist).
	const stateOf = (fx) => {
		const d = join(fx.repo, ".git/roundhouse");
		return existsSync(d) ? readdirSync(d, { recursive: true }).sort().map((f) => [f, existsSync(join(d, f)) && !statSync(join(d, f)).isDirectory() ? readFileSync(join(d, f), "utf8") : "dir"]) : null;
	};
	const dryRun = (fx, args) => cli(fx, ["--dry-run", ...args], 30_000);
	const readOnly = (fx) => {
		expect(fx.lines("kata.log").every((l) => /^(ready|list)\b/.test(l))).toBe(true); // no claim, label, meta or comment
		expect(fx.lines("tern.log")).toEqual([]);
		expect(existsSync(fx.f("judge.models")) || existsSync(fx.f("probe.log"))).toBe(false);
	};

	test("lists what would launch and why each other open issue is skipped, creating no state", async () => {
		const fx = fixture();
		seed(fx, [
			issue("g1", { priority: 1, blocks: [{ short_id: "b1" }] }),
			issue("r1", { labels: ["needs-review"] }),
			issue("g2", { priority: 3 }),
			issue("o1", { owner: "generator", labels: ["generating"] }),
			issue("w1", { labels: ["evaluating"] }),
			issue("h1", { labels: ["needs-human"] }),
			issue("a1", { labels: ["acceptance"] }),
			issue("b1"),
		]);
		const r = await dryRun(fx, ["--slots", "2"]);
		expect(r).toMatchObject({ code: 0, err: "" });
		expect(r.out).toContain("Dry run: 2 slots, 0 in use; main not failing. Nothing was claimed or changed.");
		expect(r.out).toContain("Would launch:\n  generator g1  Issue g1\n  evaluator r1  Issue r1\n");
		for (const line of [
			"g2  no free slot (2 slots, 0 in use)",
			"o1  owned by generator (generating)",
			"w1  labelled evaluating with no owner",
			"h1  needs-human: waiting on you",
			"a1  acceptance criterion: its parent's evaluator checks it",
			"b1  not ready: blocked by g1",
		]) expect(r.out).toContain(`  ${line}\n`);
		readOnly(fx);
		expect(stateOf(fx)).toBeNull(); // .git/roundhouse isn't created
	}, 60_000);

	test("counts saved sessions' slots and shows the main-check gate and retry limits, changing nothing", async () => {
		const fx = fixture();
		seed(fx, [issue("g1", { priority: 1 }), issue("n1", { priority: 1 }), issue("fix1"), issue("o1", { owner: "generator", labels: ["generating"] })]);
		const dir = join(fx.repo, ".git/roundhouse");
		mkdirSync(join(dir, "runs"), { recursive: true });
		writeFileSync(join(dir, "runs/x.json"), JSON.stringify({ runId: "x", id: "o1", role: "generator", state: "running" }));
		writeFileSync(join(dir, "counters.json"), JSON.stringify({ infra: 0, noProgress: { "generator n1": 3 }, rounds: {}, counted: [], escalated: {} }));
		const before = stateOf(fx);

		let r = await dryRun(fx, ["--slots", "3"]);
		expect(r).toMatchObject({ code: 0, err: "" });
		expect(r.out).toContain("Dry run: 3 slots, 1 in use (generator o1)");
		expect(r.out).toContain("Would launch:\n  generator g1  Issue g1\n  generator fix1  Issue fix1\n");
		expect(r.out).toContain("  n1  3 generator sessions in a row left n1 where it was\n");
		expect(stateOf(fx)).toEqual(before);

		writeFileSync(join(dir, "checks.json"), JSON.stringify({ results: {}, broken: { sha: "a".repeat(40), at: 1 }, repair: { sha: "a".repeat(40), issue: "fix1" } }));
		const broken = stateOf(fx);
		r = await dryRun(fx, ["--slots", "3"]);
		expect(r.out).toContain("main fails the check at aaaaaaaa");
		expect(r.out).toContain("Would launch:\n  generator fix1  Issue fix1\n");
		expect(r.out).toContain("  g1  main fails the check: only its repair issue fix1 is admitted\n");

		readOnly(fx);
		expect(stateOf(fx)).toEqual(broken);
	}, 60_000);

	test("--json gives the same as one object, and an error as { error }", async () => {
		const fx = fixture();
		seed(fx, [issue("g1", { priority: 1 }), issue("r1", { labels: ["needs-review"] }), issue("g2", { priority: 3 }), issue("h1", { labels: ["needs-human"] })]);
		let r = await dryRun(fx, ["--slots", "2", "--json"]);
		expect(r).toMatchObject({ code: 0, err: "" });
		expect(JSON.parse(r.out)).toEqual({
			slots: 2, inUse: [], main: { broken: null }, paused: false,
			launch: [{ role: "generator", id: "g1", title: "Issue g1" }, { role: "evaluator", id: "r1", title: "Issue r1" }],
			skipped: [{ id: "g2", title: "Issue g2", why: "no free slot (2 slots, 0 in use)" }, { id: "h1", title: "Issue h1", why: "needs-human: waiting on you" }],
			notChecked: "whether a generator would wait for a running one (clash detection needs the judge model)",
		});
		r = await dryRun(fx, ["--slots", "3", "--json"]);
		expect(JSON.parse(r.out).launch.map((l) => l.id)).toEqual(["g1", "r1", "g2"]);
		readOnly(fx);
		writeFileSync(join(fx.repo, ".roundhouse.json"), "{ not json");
		r = await dryRun(fx, ["--json"]);
		expect(r.code).toBe(1);
		expect(JSON.parse(r.out).error).toBeTruthy();
	}, 60_000);

	test("a reply made while no loop runs counts as cleared, in memory only", async () => {
		const fx = fixture({ limits: { noProgress: 1 } });
		writeFileSync(fx.f("exit-g1"), "0");
		const loop = startLoop(fx);
		await waitFor(fx, "the escalation", () => fx.issue().labels.includes("needs-human"));
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect((await cli(fx, ["reply", "g1", "-m", "ok"])).code).toBe(0);
		const dir = join(fx.repo, ".git/roundhouse"), before = stateOf(fx);
		expect(before.map(([f]) => f)).toContain("replied/g1");
		expect(JSON.parse(readFileSync(join(dir, "counters.json"), "utf8")).noProgress).toEqual({ "generator g1": 1 });
		const r = await dryRun(fx, ["--json"]);
		expect(r).toMatchObject({ code: 0, err: "" });
		expect(JSON.parse(r.out).launch).toEqual([{ role: "generator", id: "g1", title: expect.any(String) }]);
		expect(stateOf(fx)).toEqual(before); // replied/g1 and counters.json byte for byte
	}, 60_000);

	test("a running loop that --pause paused launches nothing, and says so; after --resume the issue is listed", async () => {
		const fx = fixture();
		const loop = startLoop(fx, ["--slots", "1"]); // g1 fills its one slot, so the resumed loop doesn't take g2 itself
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const ctl = async (arg) => expect((await cli(fx, [arg])).code).toBe(0);
		await ctl("--pause");
		await until(fx, "paused", (s) => s.paused);
		setKata(fx, (s) => { s.issues.g2 = issue("g2", { priority: 1 }); });
		let r = await dryRun(fx, ["--slots", "2", "--json"]);
		let out = JSON.parse(r.out);
		expect(out).toMatchObject({ paused: true, launch: [], inUse: [{ role: "generator", id: "g1" }] });
		expect(out.skipped).toContainEqual({ id: "g2", title: "Issue g2", why: "the running loop is paused (roundhouse --resume resumes it)" });
		r = await dryRun(fx, ["--slots", "2"]);
		expect(r.out).toContain("The running loop is paused (roundhouse --resume resumes it): it launches nothing.\nWould launch nothing.\n");

		await ctl("--resume");
		await until(fx, "resumed", (s) => s.paused === false);
		out = JSON.parse((await dryRun(fx, ["--slots", "2", "--json"])).out);
		expect(out).toMatchObject({ paused: false, launch: [{ role: "generator", id: "g2", title: "Issue g2" }] });
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);
});

// ── a tab Tern relaunched without the loop's command (as after a restart): no status file or env comes ──
describe("a relaunched tab", () => {
	const relaunch = (fx) => writeFileSync(fx.f("relaunched-101"), "/sessions/g1.jsonl");
	const envOf = (fx) => readFileSync(fx.f("omp-g1.env"), "utf8").trim().split(" "); // cwd, ROUNDHOUSE_MANAGED, ROUNDHOUSE_SESSION, roundhouse on PATH
	// The restored agent is stopped (its tab closed), the run logged as interrupted with no human steps, and the
	// issue launched again in a new tab with the loop's env, in the same worktree; that session then finishes normally.
	async function stoppedAndRelaunched(fx, loop, first) {
		await waitFor(fx, "the relaunched tab to be closed and the run logged", () => existsSync(fx.f("closed-101")) && fx.jsonl().length === 1);
		expect(fx.jsonl()).toMatchObject([{ id: "g1", interrupted: true, notes: [expect.stringContaining("the loop stopped that agent and closed the tab")] }]);
		expect(loop.out).toContain("g1: Tern relaunched its tab 101 without the loop's command or env (it runs omp --restore /sessions/g1.jsonl): stopping that agent and closing the tab, then launching g1 again");
		expect(loop.out).toContain("↻ interrupted");
		await waitFor(fx, "g1 to launch again in a new tab", () => fx.count("tern.log", /^tern run 102 /) === 1 && existsSync(fx.f("omp-g1.env")) && envOf(fx)[2] !== first[2]);
		const [cwd, managed, session] = envOf(fx);
		expect([cwd, managed]).toEqual([first[0], "1"]);
		expect(session).toMatch(/^g1-/);
		expect(fx.lines("tern.log").find((l) => l.startsWith("tern run 102 "))).toContain("KATA_AUTHOR='generator' ROUNDHOUSE_MANAGED=1");
		expect(loop.out).not.toContain("is blocked");
		loop.stop(); // drain first: an undrained loop hands the needs-review issue straight to an evaluator
		fx.release();
		expect(await exited(fx, loop, "the loop to exit after the relaunched session ended")).toBe(0);
		expect(fx.jsonl()).toHaveLength(2);
		expect(fx.jsonl()[1]).toMatchObject({ id: "g1", exit: 0, labels: ["needs-review"] });
		expect(fx.records()).toEqual([]);
		expect(fx.issue()).toMatchObject({ owner: null });
	}

	test("its agent is stopped, the run ends interrupted and the issue launches again managed", async () => {
		const fx = fixture();
		writeFileSync(fx.f("vanish-g1"), ""); // the typed command line is gone: its status is never written
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		const first = envOf(fx);
		rmSync(fx.f("vanish-g1"));
		rmSync(fx.f("omp-g1.env"));
		relaunch(fx);
		await stoppedAndRelaunched(fx, loop, first);
	}, 60_000);

	test("a restarted loop adopts a run an older loop blocked for it, stops its agent and relaunches the issue", async () => {
		const fx = fixture();
		writeFileSync(fx.f("vanish-g1"), "");
		const old = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		const first = envOf(fx);
		expect((await cli(fx, ["--stop", "--now"])).code).toBe(0);
		expect(await exited(fx, old, "the first loop to detach", 10_000)).toBe(0);
		// as an older loop left it: blocked for the relaunch, from before records noted the tab's shell
		const [name] = fx.records();
		const rec = readRecord(fx, name);
		delete rec.shell;
		Object.assign(rec, { state: "blocked", reason: "Tern relaunched its tab 101 without the loop's command", relaunched: { runs: "omp --restore /sessions/g1.jsonl", handoff: null } });
		writeFileSync(join(runsDir(fx), name), JSON.stringify(rec));
		rmSync(fx.f("vanish-g1"));
		rmSync(fx.f("omp-g1.env"));
		relaunch(fx);
		const loop = startLoop(fx);
		await stoppedAndRelaunched(fx, loop, first);
	}, 90_000);
});
