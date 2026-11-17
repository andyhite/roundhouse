// Child-process tests of roundhouse's shutdown glue: the real bin, loop, core and one-shot
// run in a scratch git repo against fake kata, tern, omp and caffeinate.
// The fake agent is a finite shell that runs the loop's own typed command, so the real status
// file is written when it exits. Nothing here touches the live loop, kata, tern or defaults.
// These are what only a process shows: signals, drains, --stop --now, a change to the tool's own files under
// a running loop, supervise, a loop killed mid-claim, lock takeover, relaunched tabs across restarts. What the
// loop decides is tested in-process in test/loop.test.js.
import { afterAll, describe, expect } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pidAlive, stepLines } from "../src/core.js";
import { checksFile, claimRecord, cleanup, cli, concurrent as test, exited, fixture, gitIn, owned, patient, readRecord, runsDir, scratchDir, setKata, startLoop, status, waitFor } from "./loop-fixture.js";
import { runCommand } from "../src/command.js";

const bun = process.execPath;

afterAll(() => cleanup()); // what a timed-out test left behind

const until = async (fx, what, pred) => { const end = Date.now() + patient(20_000); let s; while (!pred(s = await status(fx))) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(s)}${fx.dump()}`); await Bun.sleep(100); } return s; };
const feed = (fx) => { const f = join(fx.repo, ".git/roundhouse/feed.jsonl"); return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []; };
const infraAlert = (fx) => feed(fx).some((e) => e.level === "alert" && e.text.includes("repeated infrastructure failures"));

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
			const fx = await fixture();
			const loop = startLoop(fx);
			await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
			expect(fx.issue()).toMatchObject({ owner: "generator" });

			await trigger(fx, loop);
			await waitFor(fx, "the drain notice", () => loop.out.includes("Draining"));
			await fx.rounds("pause", 3); // the loop's own rounds go on: still waiting for the agent
			expect(loop.p.exitCode).toBeNull();
			expect(existsSync(fx.lockDir)).toBe(true);
			expect(fx.jsonl()).toHaveLength(0);

			fx.release(); // the agent ends: it marks g1 needs-review, which an undrained loop would hand to an evaluator
			expect(await exited(fx, loop, "the loop to exit after the agent ended")).toBe(0);

			expect(fx.jsonl()).toMatchObject([{ id: "g1", role: "generator", exit: 0, labels: ["needs-review"] }]);
			expect(fx.count("kata.log", /\bclaim\b/)).toBe(1);
			expect(fx.count("kata.log", /\bunassign g1 --expect-owner generator/)).toBe(1);
			expect(fx.count("tern.log", /^tern new /)).toBe(1);
			expect(existsSync(fx.f("omp-g1.started")) && !readdirSync(fx.f(".")).some((n) => /^omp-.*\.started$/.test(n) && n !== "omp-g1.started")).toBe(true);
			expect(fx.issue()).toMatchObject({ owner: null, labels: ["needs-review"] });
			expect(fx.records()).toEqual([]);
			expect(existsSync(fx.lockDir)).toBe(false);
		}, 60_000);
	}

	test("a loop takes over a lock whose owner pid is dead, and refuses one whose owner is alive", async () => {
		const fx = await fixture();
		const dead = Bun.spawn(["true"]);
		await dead.exited;
		mkdirSync(fx.lockDir, { recursive: true });
		writeFileSync(join(fx.lockDir, "owner.json"), JSON.stringify({ protocol: 2, pid: dead.pid, token: "old" }));
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const owner = JSON.parse(readFileSync(join(fx.lockDir, "owner.json"), "utf8"));
		expect(owner.pid).toBe(fx.loopPid());
		expect(owner.pid).not.toBe(dead.pid);
		expect(owner.token).not.toBe("old");
		fx.kill9(loop);

		const live = await fixture();
		const holder = Bun.spawn(["sleep", "60"]); // cleanup kills it with the fixture's processes
		live.procs.push(holder);
		mkdirSync(live.lockDir, { recursive: true });
		writeFileSync(join(live.lockDir, "owner.json"), JSON.stringify({ protocol: 2, pid: holder.pid, token: "theirs" }));
		const refused = startLoop(live);
		expect(await exited(live, refused, "the loop to refuse")).toBe(1);
		expect(refused.err + refused.out).toContain(`Another loop is running (pid ${holder.pid})`);
		expect(live.count("kata.log", /\bclaim\b/)).toBe(0);
		expect(JSON.parse(readFileSync(join(live.lockDir, "owner.json"), "utf8")).pid).toBe(holder.pid);
	}, 60_000);

	test("a stop that arrives during next --claim releases the claim before the loop exits", async () => {
		const fx = await fixture();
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
		const fx = await fixture();
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		loop.p.kill("SIGTERM");
		await waitFor(fx, "the drain notice", () => loop.out.includes("Draining"));
		// An interrupt while a claim is being recorded is refused ("press Ctrl-C again in a moment"), and under load the
		// agent's start can come first: press again until the loop detaches.
		const ctrlC = () => { try { process.kill(fx.loopPid(), "SIGINT"); } catch {} };
		ctrlC();
		const again = setInterval(ctrlC, 200);
		try { expect(await exited(fx, loop, "the loop to detach")).toBe(0); } finally { clearInterval(again); }
		expect(loop.out).toContain("Detaching: 1 session left running");
		const agent = Number(readFileSync(fx.f("omp-g1.started"), "utf8").split(" ")[0]);
		expect(pidAlive(agent)).toBe(true);
		expect(fx.records()).toHaveLength(1);
	}, 60_000);

	test("a drain stops a hung main check and exits without it; the next loop runs that check again", async () => {
		const fx = await fixture({ check: `sleep 600 & echo $! > "$FAKE_DIR/check.pid"; wait` });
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
		const fx = await fixture({ check: `sleep 600 & echo $! > "$FAKE_DIR/check.pid"; wait` });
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

	test("a loop killed outright mid main check leaves the check running; the next loop stops it before it resets .main-check", async () => {
		// The first run (the killed loop's) marks .main-check with an untracked file and sleeps; on SIGTERM it says whether
		// that file is still there, which a reset (git clean) of .main-check under it would have removed. The next run passes.
		const fx = await fixture({ check: `if [ -e "$FAKE_DIR/old-started" ]; then touch "$FAKE_DIR/new-started"; exit 0; fi; touch "$FAKE_DIR/old-started" built-here; trap 'if [ -e built-here ]; then echo intact; else echo reset; fi > "$FAKE_DIR/old-ended"; exit 143' TERM; sleep 600 & echo $! > "$FAKE_DIR/check.pid"; wait` });
		setKata(fx, (s) => { s.issues.g1.labels = ["needs-human"]; }); // nothing to launch: the first loop only checks main
		// Not fx.loop(): its bun --no-orphans would pass the flag down to the loop's verify, which then dies with the loop,
		// as a loop the plugin starts doesn't. What this loop leaves running is killed by the fixture's path below.
		const first = Bun.spawn([bun, join(fx.tool, "bin/roundhouse"), "run", "--session", "pane", "--slots", "1"], { cwd: fx.repo, env: fx.env, stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: true });
		fx.procs.push(first);
		try {
			await waitFor(fx, "the first loop's main check to start", () => existsSync(fx.f("check.pid")));
			const check = Number(readFileSync(fx.f("check.pid"), "utf8"));
			process.kill(fx.loopPid(), "SIGKILL");
			first.kill("SIGKILL");
			await first.exited;
			await Bun.sleep(300);
			expect(pidAlive(check)).toBe(true); // its check outlives it
			const loop = startLoop(fx);
			await waitFor(fx, "the next loop's own main check", () => existsSync(fx.f("new-started")));
			expect(readFileSync(fx.f("old-ended"), "utf8").trim()).toBe("intact"); // ended before any reset of .main-check
			expect(pidAlive(check)).toBe(false);
			expect(loop.out).toMatch(/an earlier main check \(roundhouse verify pid \d+\) still runs in \S+\.main-check: asked it to stop/);
			await waitFor(fx, "the pass recorded", async () => checksFile(fx)?.results?.[await gitIn(fx, "rev-parse", "main")]?.status === "ok");
		} finally { await runCommand(["pkill", "-9", "-f", fx.dir]); }
	}, 60_000);
});


// ── headless: roundhouse run, as a supervisor starts it ─────────────────────────────────────
describe("roundhouse run (no terminal)", () => {
	// Piped stdout and stderr, no stdin and no TERN_PANE: what a supervisor gives it.
	const headless = (fx, args = []) => { const l = fx.spawn(["run", "--session", "T", ...args]); fx.loops.push(l); return l; };
	const sessionOf = (fx) => (existsSync(fx.f("where")) ? readdirSync(fx.f("where")).map((b) => readFileSync(fx.f(`where/${b}`), "utf8")) : []);

	test("takes the lock, launches the ready issues in Tern session T (made by the first launch) and feeds feed.jsonl, never stdout", async () => {
		const fx = await fixture();
		writeFileSync(fx.f("no-window"), ""); // no Tern window: tern still opens tabs, so it launches as usual
		setKata(fx, (s) => { s.issues.e1 = { ...s.issues.g1, short_id: "e1", title: "Issue e", labels: ["needs-review"] }; });
		const loop = headless(fx, ["--slots", "2"]);
		await waitFor(fx, "both agents to start", () => existsSync(fx.f("omp-g1.started")) && existsSync(fx.f("omp-e1.started")));
		expect(await status(fx)).toMatchObject({ running: true, slots: 2, session: "T", waitingForWindow: false });
		expect(fx.lines("tern.log").filter((l) => /^tern new /.test(l))).toEqual([expect.stringMatching(/^tern new session T --cwd .*\/e1 --keep-open --json -- env .* \/roundhouse-next evaluator e1$/), expect.stringMatching(/^tern new tab T --cwd .*\/g1 --keep-open --json -- env .* \/roundhouse-next generator g1$/)]);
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
		const fx = await fixture({}, { name: "alpha" });
		const shim = join(fx.dir, "shim"), real = Bun.which("git");
		mkdirSync(shim);
		writeFileSync(join(shim, "git"), `#!/bin/sh\n[ "$1 $2" = "rev-parse --verify" ] && { echo "fatal: main is unreadable" >&2; exit 128; }\nexec ${real} "$@"\n`);
		chmodSync(join(shim, "git"), 0o755);
		const tower = async (broken, outage = null) => {
			const env = { ...fx.env, TERN_PLUGIN_DATA: join(fx.dir, "plugin-data"), PATH: broken ? `${shim}:${fx.env.PATH}` : fx.env.PATH };
			const p = await runCommand([bun, join(fx.tool, "bin/roundhouse"), "tower", ...(outage ? ["--outage", outage] : ["--project", fx.repo])], { cwd: fx.repo, env });
			expect(p.code).toBe(0);
			return JSON.parse(p.out);
		};
		const cell = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((s) => s.t).join("") : c.text ?? c.badge.text);
		const row = (v) => v.sections[0].rows.find((r) => r.id.startsWith("run ")).cells.map(cell);
		const worktree = join(fx.dir, "status-worktree");
		expect((await runCommand(["git", "worktree", "add", "-q", "-b", "status-worktree", worktree], { cwd: fx.repo, env: fx.env })).code).toBe(0);
		const loop = headless(fx);
		await waitFor(fx, "g1's launch in the feed", () => feed(fx).some((e) => e.issue === "g1" && e.text.includes("▶")));

		let v = await tower(false);
		expect(row(v)[0]).toBe("running");
		expect(row(v)[5]).toMatch(/^\d+s ago · ▶ generator g1 Issue one$/);
		expect([v.head.updated, v.head.stale, v.sections[0].errors]).toEqual(["updated just now", false, []]);
		expect(v.status[0].segments[0].text).toBe("alpha 1/8 busy"); // headless: 8 slots
		expect(v.status[0].dirs).toContain(worktree);

		v = await tower(true);
		const [alpha] = v.sections;
		expect(alpha.errors.flat().map((s) => s.t ?? s).join("")).toContain("main is unreadable");
		expect(row(v)[0]).toBe("running (stale)");
		expect(alpha.rows.find((r) => r.id.startsWith("run ")).cells[0].dot).toBe("muted");
		expect(row(v)[5]).toMatch(/ago · ▶ generator g1 Issue one$/);
		expect(v.head).toMatchObject({ stale: true, updated: expect.stringMatching(/^stale · alpha updated \d+s ago$/) });
		expect(v.status[0].segments[1]).toEqual({ text: expect.stringMatching(/^stale · updated \d+s ago$/), tone: "warning" });
		expect(v.status[0].dirs).toContain(worktree); // cached coverage survives the failed read
		const snapshotFile = join(fx.dir, "plugin-data/tower.json");
		const snapshot = JSON.parse(readFileSync(snapshotFile, "utf8"));
		snapshot.repos[fx.repo].at = Date.now() - 4 * 60_000;
		writeFileSync(snapshotFile, JSON.stringify(snapshot));
		v = await tower(false, "tower failed");
		expect(v.head).toMatchObject({ error: "tower failed", stale: true, updated: "stale · alpha updated 4m ago" });
		expect(row(v)[0]).toBe("running (stale)");
		expect(v.sections[0].errors.flat().map((s) => s.t ?? s).join("")).toContain("tower failed");
		expect(v.status[0].dirs).toContain(worktree);
		expect(v.status[0].segments[1]).toEqual({ text: "stale · updated 4m ago", tone: "warning" });

		// a null entry and one without cwds are dropped; the good one still shows
		snapshot.repos["/null"] = null;
		snapshot.repos["/nocwds"] = { dir: "/nocwds", name: "nocwds", common: "/nocwds/.git", status: snapshot.repos[fx.repo].status };
		writeFileSync(snapshotFile, JSON.stringify(snapshot));
		v = await tower(false, "tower failed");
		expect(v.sections).toHaveLength(1);
		expect(row(v)[0]).toBe("running (stale)");
		// an old-format or unrelated snapshot is an empty, valid view
		for (const old of [{ repos: { "/y": null } }, [], null, "x"]) {
			writeFileSync(snapshotFile, JSON.stringify(old));
			v = await tower(false, "tower failed");
			expect([v.sections, v.head.error]).toEqual([[], "tower failed"]);
		}

		v = await tower(false);
		expect(row(v)[0]).toBe("running");
		expect([v.head.updated, v.head.stale, v.sections[0].errors, [v.sections[0].row.cells[2]].flat().map((s) => s.t ?? s).join("").trim()]).toEqual(["updated just now", false, [], "1/8"]);
		expect(v.status[0].segments[1].tone).not.toBe("warning");
		fx.release("g1");
		expect((await cli(fx, ["--stop"])).code).toBe(0);
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	// 85a5: tower.json is written whole and merged, never narrowed; any spelling of a project is one section in an outage.
	test("tower.json survives concurrent towers, keeps repos a run didn't read, and an outage maps symlink, slash and worktree spellings to one section", async () => {
		const fx = await fixture({}, { name: "alpha" });
		const dataDir = join(fx.dir, "plugin-data"), snapshotFile = join(dataDir, "tower.json");
		const beta = join(fx.dir, "beta");
		mkdirSync(beta);
		for (const args of [["init", "-q", "-b", "main"], ["commit", "--allow-empty", "-qm", "init"]]) expect((await runCommand(["git", ...args], { cwd: beta, env: fx.env })).code).toBe(0);
		for (const r of [fx.repo, beta]) mkdirSync(join(r, ".git/roundhouse"), { recursive: true }); // state present: a read, not "never run"
		const tower = async (...args) => {
			const p = await runCommand([bun, join(fx.tool, "bin/roundhouse"), "tower", ...args], { cwd: fx.repo, env: { ...fx.env, TERN_PLUGIN_DATA: dataDir } });
			expect(p.code).toBe(0);
			return JSON.parse(p.out);
		};
		const snapshot = () => JSON.parse(readFileSync(snapshotFile, "utf8")).repos;
		const project = (dir) => ["--project", dir];

		// a run with fewer or no projects keeps the others' clean reads
		await tower(...project(fx.repo), ...project(beta));
		expect(Object.keys(snapshot()).sort()).toEqual([fx.repo, beta].sort());
		await tower(...project(fx.repo));
		expect(Object.keys(snapshot()).sort()).toEqual([fx.repo, beta].sort());
		await tower();
		expect(Object.keys(snapshot()).sort()).toEqual([fx.repo, beta].sort());

		// an entry newer than this run's read stays
		const repos = snapshot(), future = Date.now() + 3_600_000;
		repos[fx.repo].at = future;
		writeFileSync(snapshotFile, JSON.stringify({ repos }));
		await tower(...project(fx.repo));
		expect(snapshot()[fx.repo].at).toBe(future);

		// concurrent towers over a large snapshot: always whole JSON, no temp file left behind
		for (let i = 0; i < 300; i++) repos[`/gone/${i}`] = { ...repos[beta], dir: `/gone/${i}`, at: 1, status: { ...repos[beta].status, pad: "x".repeat(2_000) } };
		writeFileSync(snapshotFile, JSON.stringify({ repos }));
		await Promise.all(Array.from({ length: 8 }, (_, i) => tower(...project(i % 2 ? fx.repo : beta))));
		expect(Object.keys(snapshot())).toHaveLength(302);
		expect(readdirSync(dataDir)).toEqual(["tower.json"]);

		// --forget drops one project's entry (the host's Remove) and nothing else
		expect((await runCommand([bun, join(fx.tool, "bin/roundhouse"), "tower", "--forget", `${beta}/`], { cwd: fx.repo, env: { ...fx.env, TERN_PLUGIN_DATA: dataDir } })).code).toBe(0);
		expect([beta in snapshot(), fx.repo in snapshot(), Object.keys(snapshot()).length]).toEqual([false, true, 301]);

		// outage: the link, the trailing slash and a linked worktree of the project are the one section, with one error
		const link = join(fx.dir, "alpha-link"), worktree = join(fx.dir, "alpha-wt");
		symlinkSync(fx.repo, link);
		expect((await runCommand(["git", "worktree", "add", "-q", "-b", "alpha-wt", worktree], { cwd: fx.repo, env: fx.env })).code).toBe(0);
		const outage = (...dirs) => tower("--outage", "tower failed", ...dirs.flatMap(project));
		for (const dirs of [[link], [`${fx.repo}/`], [worktree], [fx.repo, link, `${fx.repo}/`, worktree]]) {
			const v = await outage(...dirs);
			expect(v.sections.map((s) => s.name)).toEqual(["alpha"]);
			expect(v.sections[0].errors).toHaveLength(1);
		}
		// never read: still one row per project, whichever spelling
		const fresh = join(fx.dir, "fresh");
		mkdirSync(fresh);
		expect((await runCommand(["git", "init", "-q", "-b", "main"], { cwd: fresh, env: fx.env })).code).toBe(0);
		expect((await outage(fresh, `${fresh}/`)).sections.map((s) => s.name)).toEqual(["fresh"]);
	}, 60_000);

	test("an alert goes to the feed (the block's toast) and the notify hook", async () => {
		const fx = await fixture({ check: "exit 1", notify: `printf '%s\\n' "$1" >> "$FAKE_DIR/hook.log"` });
		setKata(fx, (s) => { delete s.issues.g1; });
		const loop = headless(fx);
		await waitFor(fx, "the alert in the feed", () => feed(fx).some((e) => e.level === "alert" && e.text.startsWith("main fails the check")));
		await waitFor(fx, "the hook", () => fx.lines("hook.log").some((l) => l.startsWith("main fails the check")));
		expect((await cli(fx, ["--stop"])).code).toBe(0);
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(loop.out).toBe("");
	}, 30_000);

	test("setKata keeps kata.json whole and loses no write of a concurrent kata call", async () => {
		const fx = await fixture();
		const script = `const { kataCall } = await import(${JSON.stringify(join(import.meta.dir, "fake-loop-kata.js"))}); for (let i = 0; i < 200; i++) await kataCall(["label", "add", "g1", "l" + i], process.env);`;
		const child = Bun.spawn([process.execPath, "-e", script], { env: fx.env, stdout: "pipe", stderr: "pipe" });
		for (let i = 0; i < 200; i++) setKata(fx, (s) => { s.issues.g1.metadata[`m${i}`] = i; });
		expect(await child.exited).toBe(0);
		const g1 = fx.issue();
		expect(g1.labels.length).toBe(200);
		expect(Object.keys(g1.metadata).length).toBe(201); // intake.done and m0..m199
	}, 30_000);

	test("a run it blocks feeds the alert and the steps to clear it, and status --json carries the steps", async () => {
		const fx = await fixture();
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
		const fx = await fixture({ limits: { infra: 1 } }); // one counted failure would drain it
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

// ── control from another terminal: --stop [--now], --pause, --resume, --slots N ─────────────
describe("--stop, --pause, --resume and --slots", () => {
	const runs = (fx) => fx.lines("tern.log").filter((l) => /^tern new /.test(l));
	const pauseFile = (fx) => join(fx.repo, ".git/roundhouse/paused");

	test("say so when no loop runs; --now goes only with --stop", async () => {
		const fx = await fixture();
		for (const args of [["--stop"], ["--stop", "--now"], ["--pause"], ["--resume"]]) {
			const r = await cli(fx, args);
			expect(r.code).toBe(1);
			expect(r.err).toContain("No loop is running");
		}
		expect((await cli(fx, ["--now"])).code).toBe(2);
		// --slots N: a whole number, 1 or more, for a running loop
		const two = await cli(fx, ["--slots", "2"]);
		expect(two).toMatchObject({ code: 1, out: "" });
		expect(two.err.trim()).toBe("No loop is running.");
		for (const v of ["0", "x"]) {
			const r = await cli(fx, ["--slots", v]);
			expect(r.code).toBe(2);
			expect(r.err).toContain(`--slots takes a whole number, 1 or more, not "${v}".`);
		}
		expect((await cli(fx, ["--slots", "2", "--pause"])).code).toBe(2);
		expect(existsSync(join(fx.repo, ".git/roundhouse/slots"))).toBe(false);
	}, 30_000);

	test("a paused loop finalizes its running generator but launches neither its evaluator nor another ready issue until --resume", async () => {
		const fx = await fixture();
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

	test("a loop started after the paused one stops starts unpaused", async () => {
		const fx = await fixture();
		setKata(fx, (s) => { s.issues.g1.labels = ["needs-human"]; }); // nothing ready yet
		const loop = startLoop(fx);
		await until(fx, "the loop to run", (s) => s.running && s.paused === false);
		expect((await cli(fx, ["--pause"])).code).toBe(0);
		await until(fx, "paused", (s) => s.paused);
		setKata(fx, (s) => { s.issues.g1.labels = []; }); // ready: a loop that isn't paused launches it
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

	test("a loop started later uses its own --slots and drops the count --slots set for the one before", async () => {
		const fx = await fixture();
		setKata(fx, (s) => { s.issues.g1.labels = ["needs-human"]; }); // nothing to launch
		const slotsFile = join(fx.repo, ".git/roundhouse/slots");
		const loop = startLoop(fx, ["--slots", "1"]);
		await until(fx, "the loop at 1 slot", (s) => s.running && s.slots === 1);
		const pid = fx.loopPid();
		const r = await cli(fx, ["--slots", "3"]);
		expect(r.code).toBe(0);
		expect(r.out).toContain(`Asked loop ${pid} to run 3 slots (was 1)`);
		await until(fx, "3 slots", (s) => s.slots === 3);
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(existsSync(slotsFile)).toBe(true); // what a later loop must not obey

		const next = startLoop(fx, ["--slots", "2"]);
		expect((await until(fx, "the next loop", (s) => s.running && s.slots !== null)).slots).toBe(2);
		expect(existsSync(slotsFile)).toBe(false);
		next.stop();
		expect(await exited(fx, next, "the next loop to exit")).toBe(0);
	}, 90_000);

	test("--stop --now exits at once, leaving the running session for the next loop", async () => {
		const fx = await fixture();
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
		const fx = await fixture();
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
		const fx = await fixture({}, { name: "proj" });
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
		const fx = await fixture();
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
		const fx = await fixture();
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
		const fx = await fixture();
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

	test("one malformed or unwritable project gets retry with its error while a healthy one is answered; an unreadable Tern makes a start retry", async () => {
		const fx = await fixture({}, { name: "proj" });
		const other = join(fx.dir, "other");
		expect((await runCommand(["git", "init", "-q", other])).code).toBe(0);
		mkdirSync(join(other, ".git/roundhouse"));
		chmodSync(join(other, ".git/roundhouse"), 0o555); // its start-error.json can't be saved
		const good = { dir: fx.repo, slots: 2, own: false, exit: null, since: null, backoff: 0 };
		const crashed = { ...good, dir: other, since: 1, exit: { status: 127, ms: 40, stderr: "env: bun: No such file or directory\n", timedOut: false } };
		const r = await cli(fx, ["supervise", "--projects", JSON.stringify([{ slots: 2 }, crashed, good])]);
		chmodSync(join(other, ".git/roundhouse"), 0o755);
		expect(r.code).toBe(0);
		const [none, bad, ok] = JSON.parse(r.out).projects;
		expect(none).toMatchObject({ dir: null, act: "retry", error: expect.stringContaining("without a dir") });
		expect(bad).toMatchObject({ dir: other, act: "retry", error: expect.stringContaining("EACCES") });
		expect(ok).toMatchObject({ dir: fx.repo, act: "start", args: ["run", "--session", "proj", "--slots", "2"] });

		writeFileSync(join(fx.dir, "bin/tern"), `#!/bin/sh\necho "tern: daemon not answering" >&2\nexit 1\n`); // only supervise calls tern here
		const t = await cli(fx, ["supervise", "--projects", JSON.stringify([good])]);
		expect(JSON.parse(t.out).projects).toMatchObject([{ dir: fx.repo, act: "retry", error: expect.stringContaining("couldn't read Tern's sessions") }]);
	}, 60_000);
});

// ── reply from a terminal: nothing posted twice, and a posted reply is never reported as lost ─
describe("reply", () => {
	const waiting = (fx) => setKata(fx, (s) => { s.issues.g1.labels = ["needs-human"]; s.issues.g1.comments = [{ author: "generator", body: "which one?", created_at: "2026-01-02T00:00:00Z" }]; });

	test("run outside a repo it posts nothing and says so", async () => {
		const fx = await fixture();
		waiting(fx);
		const away = scratchDir("rh-away-");
		const r = await cli(fx, ["reply", "g1", "-m", "hi"], undefined, away);
		expect(r.code).toBe(1);
		expect(r.err).toContain("not a git repository");
		expect(r.err).toContain("Nothing posted");
		expect(fx.count("kata.log", /^comment g1\b/)).toBe(0);
		expect(fx.issue().labels).toContain("needs-human");
	}, 30_000);

	test("with an unwritable replied/ it says the reply was posted, and the same command again posts nothing more", async () => {
		const fx = await fixture();
		waiting(fx);
		const state = join(fx.repo, ".git/roundhouse");
		mkdirSync(state, { recursive: true });
		chmodSync(state, 0o555);
		let r = await cli(fx, ["reply", "g1", "-m", "hi"]);
		chmodSync(state, 0o755);
		expect(r.code).toBe(1);
		expect(r.err).toContain("Posted your reply on g1, but removing needs-human failed:");
		expect(r.err).toContain("EACCES");
		r = await cli(fx, ["reply", "g1", "-m", "hi"]);
		expect(r.code).toBe(0);
		expect(r.out).toContain("Your reply on g1 was already the newest comment, so nothing was posted again; removed needs-human.");
		expect(fx.count("kata.log", /^comment g1 -m/)).toBe(1);
	}, 30_000);
});

// ── restart ─────────────────────────────────────────────────────────────────────────────────
describe("restart", () => {
	test("a run that finished while no loop ran is finalized once", async () => {
		const fx = await fixture();
		const first = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		expect((await cli(fx, ["--stop", "--now"])).code).toBe(0); // detach: leaves the agent running
		expect(await exited(fx, first, "the first loop to detach", 15_000)).toBe(0);
		expect(fx.records()).toHaveLength(1);
		const rec = JSON.parse(readFileSync(join(fx.repo, ".git/roundhouse/runs", fx.records()[0]), "utf8"));
		expect(rec.state).toBe("running");
		expect(fx.jsonl()).toEqual([]);

		fx.release();
		await waitFor(fx, "the agent to exit", () => existsSync(fx.f(`exited-${rec.tab}`)), 15_000); // its tab, kept open, holds its status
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
		expect(fx.count("tern.log", /^tern new /)).toBe(1);
		expect(fx.issue()).toMatchObject({ owner: null, labels: ["needs-review"] });
		expect(fx.records()).toEqual([]);
	}, 90_000);
});

// ── updates: a loop runs the code it started with until it is stopped ─────────────────────
describe("updates", () => {
	test("a change to the tool's own files neither stops nor restarts the loop; the tower says an update waits until Stop and Start runs it", async () => {
		const fx = await fixture({}, { ownTool: true });
		// the Update fact roundhouse tower (run from the changed tool, as the plugin's install runs it) gives the project's card
		const update = async () => {
			const p = await runCommand([bun, join(fx.tool, "bin/roundhouse"), "tower", "--project", fx.repo], { cwd: fx.repo, env: fx.env });
			expect(p.code).toBe(0);
			return JSON.parse(p.out).sections[0].facts.find(([k]) => k === "Update")?.[1][0].t ?? null;
		};
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const pid = fx.loopPid();
		expect(await update()).toBeNull();

		const f = join(fx.tool, "src/loop.js");
		writeFileSync(f, `${readFileSync(f, "utf8")}\nconsole.log("new code running");\n`);
		for (const d of ["bin", "omp", "prompts"]) writeFileSync(join(fx.tool, d, "changed.txt"), "");
		expect(await update()).toBe("installed; Stop, then Start, runs it");
		setKata(fx, (s) => { s.issues.g2 = { short_id: "g2", title: "Issue g2", status: "open", labels: [], owner: null, priority: 1, created_at: "2026-01-02T00:00:00Z", metadata: {} }; });
		fx.release(); // g1's generator ends: this loop finalizes it and admits g2 (and g1's evaluator)
		await waitFor(fx, "g1 to be finalized", () => fx.jsonl().some((r) => r.id === "g1" && r.role === "generator"));
		await waitFor(fx, "g2 to launch", () => existsSync(fx.f("omp-g2.started")));
		expect([fx.loopPid(), loop.p.exitCode]).toEqual([pid, null]);
		expect(loop.out).not.toContain("new code running");
		expect(await update()).toBe("installed; Stop, then Start, runs it");
		loop.stop();
		fx.release("g2");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);

		const next = startLoop(fx);
		await until(fx, "the next loop", (s) => s.running);
		expect(next.out).toContain("new code running");
		expect(await update()).toBeNull();
		next.stop();
		expect(await exited(fx, next, "the next loop to exit")).toBe(0);
	}, 90_000);
});

test("a run's id is the claim's work.run token", async () => {
	const fx = await fixture();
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


// ── claims, recovery and main checks ───────────────────────────────────────────────────────

describe("claiming", () => {
	test("the token is on disk before kata claims; a loop killed mid-claim leaves a blocked record that names how to clear it, never an orphan", async () => {
		const fx = await fixture();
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
		rmSync(fx.f("hold-claim"));
		// A real kata claim outlives its loop and may still land; the fixture's fake kata dies with its parent
		// (--no-orphans), so land it as it would: owned, and unstamped, since the loop isn't there to stamp it.
		setKata(fx, (s) => { s.issues.g1.owner = "generator"; });

		const second = startLoop(fx);
		await waitFor(fx, "the restart to report the interrupted claim", () => second.out.includes("is blocked"));
		expect(readRecord(fx, name)).toMatchObject({ state: "blocked" });
		expect(fx.issue().owner).toBe("generator"); // not stolen, not released
		expect(fx.count("kata.log", /\bunassign\b/)).toBe(0);
		expect(fx.count("tern.log", /^tern (new|run) /)).toBe(0);
	}, 60_000);

	test("a claim lost to someone else drops the intent and leaves their ownership alone", async () => {
		const fx = await fixture();
		writeFileSync(fx.f("hold-claim"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "kata claim to be pending", () => existsSync(fx.f("claim-started")));
		expect(fx.records()).toHaveLength(1);
		setKata(fx, (s) => Object.assign(s.issues.g1, owned("theirs", [])));
		rmSync(fx.f("hold-claim"));
		await waitFor(fx, "the record to be dropped", () => fx.records().length === 0);
		const m = fx.mark();
		process.kill(fx.loopPid(), "SIGUSR2"); // stands in for the 60 s tick
		await fx.rounds("admit", 1, m); // a whole admission after the drop: the one that made the claim is over
		expect(fx.issue()).toMatchObject({ owner: "generator", metadata: { "work.run": "theirs" } });
		expect(fx.count("kata.log", /\bunassign\b/)).toBe(0);
		expect(fx.count("tern.log", /^tern (new|run) /)).toBe(0);
		expect(loop.p.exitCode).toBeNull();
	}, 60_000);

	test("a restart blocks an unfinished claiming intent whatever the issue says", async () => {
		for (const state of [{ owner: null, labels: [], metadata: {} }, { owner: "generator", labels: [], metadata: {} }, owned("newer", [])]) {
			const fx = await fixture();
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
		const fx = await fixture();
		setKata(fx, (s) => Object.assign(s.issues.g1, owned("t1")));
		mkdirSync(runsDir(fx), { recursive: true });
		writeFileSync(join(runsDir(fx), "t1.json"), JSON.stringify(claimRecord(fx, { state: "launching", launch: { started: true } })));
		const loop = startLoop(fx);
		await waitFor(fx, "the block alert", () => loop.out.includes("is blocked"));
		expect(readRecord(fx, "t1.json")).toMatchObject({ state: "blocked" });
		expect(fx.issue()).toMatchObject({ owner: "generator", labels: ["generating"], metadata: { "work.run": "t1" } });
		expect(fx.count("kata.log", /\b(unassign|label rm)\b/)).toBe(0);
	}, 30_000);
});

describe("startup recovery", () => {
	test("no admission while earlier records are still being registered, even when one finishes finalizing first", async () => {
		const fx = await fixture();
		setKata(fx, (s) => {
			Object.assign(s.issues.g1, owned("tok1"));
			s.issues.g2 = { ...s.issues.g1, short_id: "g2", title: "Issue two", ...owned("tok2") };
			s.issues.g3 = { ...s.issues.g1, short_id: "g3", title: "Issue three", ...owned("tok3") };
		});
		mkdirSync(runsDir(fx), { recursive: true });
		for (const n of ["x1", "x2", "x3"]) writeFileSync(join(runsDir(fx), `${n}.json`), "{}");
		const [finName, laterName, heldName] = readdirSync(runsDir(fx)); // the order the loop will meet them in
		const [fin, later, held] = [finName, laterName, heldName].map((n) => n.replace(".json", ""));
		const finalizing = (runId, id, title, token) => claimRecord(fx, { runId, id, title, token, session: `${id}-${token}`, state: "finalizing", exit: 0, tab: "55", wt: fx.repo, launch: { started: true } });
		writeFileSync(join(runsDir(fx), finName), JSON.stringify(finalizing(fin, "g1", "Issue one", "tok1")));
		writeFileSync(join(runsDir(fx), laterName), JSON.stringify(finalizing(later, "g3", "Issue three", "tok3")));
		writeFileSync(join(runsDir(fx), heldName), JSON.stringify(claimRecord(fx, { runId: held, id: "g2", title: "Issue two", token: "tok2", session: "g2-tok2", state: "claimed", wt: join(fx.repo, ".worktrees/g2") })));
		writeFileSync(fx.f("hold-show-g2"), ""); // registering the claimed record stays stuck until released
		writeFileSync(fx.f("hold-show-g3"), ""); // and so does the second finalizing record, until the first is in
		const loop = startLoop(fx, ["--slots", "2"]);
		await waitFor(fx, "the finalizing record to finish", () => fx.jsonl().some((r) => r.runId === fin));
		// The first record's admission ran as it finished, before the test could see it: the second record finishing
		// brings a whole admission after this mark, still during recovery.
		const m = fx.mark();
		rmSync(fx.f("hold-show-g3"));
		await waitFor(fx, "the second finalizing record to finish", () => fx.jsonl().some((r) => r.runId === later));
		await fx.rounds("admit", 1, m); // a whole admission after the finalized record, refused while recovery runs
		expect(fx.count("kata.log", /^ready\b/)).toBe(0); // nothing was picked
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
		expect(fx.count("tern.log", /^tern (new|run) /)).toBe(0);
		rmSync(fx.f("hold-show-g2"));
		await waitFor(fx, "the held record to be released", () => fx.count("kata.log", /\bunassign g2 --expect-owner generator/) >= 1);
		expect(loop.p.exitCode).toBeNull();
	}, 60_000);
});

// ── a lost lock: removed by hand or taken over, the loop drains and leaves the lock dir alone ───
describe("a lost lock", () => {
	const cases = {
		// what another loop's acquireLock leaves: a fresh dir and its owner.json, naming a live process (not this test's:
		// cleanup SIGKILLs the pid a fixture's owner.json names)
		"taken over by another loop": (fx) => {
			const other = Bun.spawn(["sleep", "60"]);
			fx.procs.push(other);
			rmSync(fx.lockDir, { recursive: true, force: true });
			mkdirSync(fx.lockDir);
			writeFileSync(join(fx.lockDir, "owner.json"), JSON.stringify({ pid: other.pid, protocol: 2, token: "another-loop", at: Date.now() }));
		},
		removed: (fx) => rmSync(fx.lockDir, { recursive: true, force: true }),
	};
	for (const [name, lose] of Object.entries(cases)) {
		test(`${name}: the running loop alerts and drains within seconds, finalizes its session and writes nothing into the lock dir`, async () => {
			const fx = await fixture();
			writeFileSync(fx.f("linger-g1"), "");
			const loop = startLoop(fx);
			await waitFor(fx, "g1 to launch and the board to be saved", () => existsSync(fx.f("omp-g1.started")) && existsSync(join(fx.lockDir, "board.json")));
			const before = name === "removed" ? null : readFileSync(join(fx.lockDir, "owner.json"), "utf8");
			lose(fx);
			const lost = Date.now();
			const owner = name === "removed" ? null : readFileSync(join(fx.lockDir, "owner.json"), "utf8");
			await waitFor(fx, "the lost-lock alert", () => feed(fx).some((e) => e.level === "alert" && e.text.startsWith("The loop lost its lock")));
			expect(Date.now() - lost).toBeLessThan(5_000);
			expect(feed(fx).some((e) => e.text.includes("Lost the lock") && e.text.includes("Draining"))).toBe(true);
			fx.release("g1"); // its session ends: the drain finalizes it (feed lines that each used to rewrite board.json) and exits
			expect(await exited(fx, loop, "the loop to drain and exit")).toBe(0);
			expect(fx.jsonl().map((r) => r.id)).toEqual(["g1"]);
			expect(fx.count("tern.log", /^tern new /)).toBe(1); // no evaluator for g1's hand-off
			if (name === "removed") expect(existsSync(fx.lockDir)).toBe(false);
			else {
				expect(readdirSync(fx.lockDir)).toEqual(["owner.json"]); // no board.json in the other loop's lock
				expect(readFileSync(join(fx.lockDir, "owner.json"), "utf8")).toBe(owner);
				expect(owner).not.toBe(before);
			}
		}, 60_000);
	}
});


// ── bare roundhouse: loops are the Tern plugin's to start ───────────────────────────────────
test("bare roundhouse and its pane-era flags start no loop: they point at the Roundhouse block and the headless command, and exit 2", async () => {
	const fx = await fixture();
	for (const args of [[], ["--model", "a/b"]]) { // bare --slots N is a control of the running loop now (y2vh)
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


// ── a session across restarts: of the loop, and of Tern ─────────────────────────────────────
// A restarted loop has no `tern wait` of the last one's: it adopts the session's tab and asks again. A Tern restart
// runs a live tab's command again, env and all, in the same block (the fake tern's relaunch): the session goes on
// there, managed, and the run's status is what that omp exits with.
describe("a session across restarts", () => {
	const envOf = (fx) => readFileSync(fx.f("omp-g1.env"), "utf8").trim().split(" "); // cwd, ROUNDHOUSE_MANAGED, ROUNDHOUSE_SESSION, roundhouse on PATH
	const relaunch = async (fx) => expect((await runCommand(["tern", "relaunch", "101"], { env: fx.env })).code).toBe(0);
	// The loop's nth `tern wait` on g1's tab, logged once that wait has found the tab's program (the fake tern's
	// generation): a kill or relaunch before the first would leave that loop no wait on the old omp at all.
	const waited = (fx, n, what) => waitFor(fx, what, () => fx.count("tern.log", /^tern wait 101 /) === n);
	// The first loop launches g1 and is killed (SIGKILL: nothing of it is cleaned up) while it waits on g1's omp.
	async function killedMidSession(fx) {
		const first = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		const env = envOf(fx);
		await waited(fx, 1, "the first loop to wait on the tab");
		fx.kill9(first);
		await exited(fx, first, "the first loop to die", 10_000);
		return env;
	}
	const pickedUp = (fx, loop) => waitFor(fx, "the next loop to pick g1 up", () => loop.out.includes("picked up from the last run"));
	// g1's run, finalized once with that status: launched once, its claim released, no record left.
	function finalizedWith(fx, exit) {
		expect(fx.jsonl()).toMatchObject([{ id: "g1", exit }]);
		expect(fx.count("tern.log", /^tern new /)).toBe(1);
		expect(fx.count("kata.log", /\bunassign g1 --expect-owner generator/)).toBe(1);
		expect(fx.records()).toEqual([]);
		// exit 0 closes its tab; a failed session's stays to read
		expect(fx.count("tern.log", /^tern close 101$/)).toBe(exit ? 0 : 1);
	}

	test("a loop killed while a session runs and started again adopts its tab and finalizes the run with its omp's status", async () => {
		const fx = await fixture();
		await killedMidSession(fx);
		const loop = startLoop(fx);
		await pickedUp(fx, loop);
		loop.stop(); // drain: no evaluator after it
		fx.release();
		expect(await exited(fx, loop, "the loop to finalize g1 and exit")).toBe(0);
		finalizedWith(fx, 0);
		expect(fx.jsonl()[0].labels).toEqual(["needs-review"]);
		expect(fx.count("tern.log", /^tern wait 101 --until exit --json$/)).toBe(2); // one per loop
	}, 60_000);

	test("a tab Tern relaunched while no loop ran: the session goes on in it, managed, and the next loop finalizes it with that run's status", async () => {
		const fx = await fixture({ limits: { infra: 1 } }); // the failed session drains the loop
		const first = await killedMidSession(fx);
		rmSync(fx.f("omp-g1.env"));
		await relaunch(fx);
		await waitFor(fx, "the relaunched agent to start", () => existsSync(fx.f("omp-g1.env")));
		expect(envOf(fx)).toEqual(first); // the same worktree, managed, the same session, this tool's roundhouse first on PATH
		const loop = startLoop(fx);
		await pickedUp(fx, loop);
		writeFileSync(fx.f("exit-g1"), "5");
		expect(await exited(fx, loop, "the loop to finalize g1 and drain")).toBe(0);
		finalizedWith(fx, 5);
	}, 60_000);

	test("a tab Tern relaunches under a running loop: the wait that ended with the old omp is asked again, and the run ends with the new omp's status", async () => {
		const fx = await fixture({ limits: { infra: 1 } });
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		const first = envOf(fx);
		await waited(fx, 1, "the loop to wait on the old omp");
		rmSync(fx.f("omp-g1.env"));
		await relaunch(fx); // its old omp is killed: no status from it reaches the run
		await waitFor(fx, "the relaunched agent to start", () => existsSync(fx.f("omp-g1.env")));
		expect(envOf(fx)).toEqual(first);
		await waited(fx, 2, "the loop to wait on the relaunched tab");
		expect(fx.jsonl()).toEqual([]);
		writeFileSync(fx.f("exit-g1"), "5");
		expect(await exited(fx, loop, "the loop to finalize g1 and drain")).toBe(0);
		finalizedWith(fx, 5);
	}, 60_000);

	test("a closed tab ends its run as -1 and counts as an infrastructure failure", async () => {
		const fx = await fixture({ limits: { infra: 1 } }); // one counted failure drains it
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		writeFileSync(fx.f("closed-101"), ""); // you closed it in Tern
		expect(await exited(fx, loop, "the loop to drain and exit")).toBe(0);
		expect(fx.jsonl()).toMatchObject([{ id: "g1", exit: -1 }]);
		expect(loop.out).toContain("1 infrastructure failures in a row");
		expect(infraAlert(fx)).toBe(true);
	}, 60_000);
});

// fixture() proves its init commit with rev-parse HEAD, so a git that returns exit 0 and no output (roundhouse#3rn5) fails loudly in setup.
test("fixture names the step when git leaves it without a HEAD", async () => {
	const shim = scratchDir("no-head-"), real = Bun.which("git");
	writeFileSync(join(shim, "git"), `#!/bin/sh\ncase "$*" in *commit*|*rev-parse*) exit 0;; esac\nexec ${real} "$@"\n`);
	chmodSync(join(shim, "git"), 0o755);
	const path = process.env.PATH;
	process.env.PATH = `${shim}:${path}`;
	let made; // fixture() reads PATH before its first await: restoring it at once keeps concurrent tests off the shim
	try { made = fixture(); } finally { process.env.PATH = path; }
	await expect(made).rejects.toThrow("fixture: initial commit left the repo without a HEAD");
});
