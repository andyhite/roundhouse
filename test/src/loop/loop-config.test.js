// What the loop decides, run in-process: Config and models: the worker model's choice, user config, routing and `.roundhouse/config.json`, and what status --json says of them.
// Run on test/support/loop-harness.js (startLoop with the fixture's fake commands and a fake clock; no process starts); the shared
// helpers are test/support/loop-helpers.js's. What only a process shows is test/integration/cli.test.js's.
import { afterAll, describe, expect } from "bun:test";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { NO_SHELL, SHELL_NEXT } from "../../../src/runtime/platform.ts";
import { main as doctorMain } from "../../../src/projects/doctor.ts";
import { cli, fixture, gitIn, NOTIFY_LOG, startLoop, status } from "../../support/loop-harness.js";
import { arrives, JUDGE, probedOnce, until } from "../../support/loop-helpers.js";
import { checksFile, cleanup, exited, concurrent as test, onCleanup, refuseFileLinks, setKata, waitFor } from "../../support/loop-fixture.js";

afterAll(() => cleanup());

// ── the user config: ~/.config/roundhouse/config.json (or $XDG_CONFIG_HOME's) under every project's ────────
describe("user config", () => {
	const userConfig = (fx, config, dir = join(fx.env.HOME, ".config")) => {
		mkdirSync(join(dir, "roundhouse"), { recursive: true });
		writeFileSync(join(dir, "roundhouse/config.json"), JSON.stringify(config));
		return join(dir, "roundhouse/config.json");
	};
	const launchedModel = async (fx, loop) => {
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.argv")));
		const argv = fx.lines("omp-g1.argv");
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		return argv[argv.indexOf("--model") + 1];
	};

	test("a project without model or notify runs with the user's, and status --json says where each key came from", async () => {
		const fx = await fixture();
		userConfig(fx, { model: "user/model", notify: NOTIFY_LOG });
		expect(await launchedModel(fx, startLoop(fx, ["--slots", "1"]))).toBe("user/model");
		await waitFor(fx, "the user's notify hook", () => fx.lines("hook.log").includes("The loop stopped."));
		const { config } = await status(fx);
		expect(config.effective).toMatchObject({ check: "exit 0", model: "user/model", push: true });
		expect(config.sources).toMatchObject({ check: "project", model: "user", notify: "user", push: "default", route: "default" });
	}, 60_000);

	test("a project's own model wins, and XDG_CONFIG_HOME is where the user config lives when set: its model reaches a generator", async () => {
		const fx = await fixture({ model: "proj/model" });
		userConfig(fx, { model: "user/model" });
		expect(await launchedModel(fx, startLoop(fx, ["--slots", "1"]))).toBe("proj/model");
		const xdg = join(fx.dir, "xdg");
		userConfig(fx, { model: "xdg/model" }, xdg);
		writeFileSync(join(fx.repo, ".roundhouse/config.json"), JSON.stringify({ check: "exit 0" }));
		fx.env.XDG_CONFIG_HOME = xdg;
		rmSync(fx.f("omp-g1.argv"));
		setKata(fx, (s) => Object.assign(s.issues.g1, { owner: null, metadata: { ...s.issues.g1.metadata, "work.status": "ready" } })); // back to a generator's turn, not review's
		expect(await launchedModel(fx, startLoop(fx, ["--slots", "1"]))).toBe("xdg/model");
		expect(fx.jsonl().at(-1)).toMatchObject({ id: "g1", role: "generator", model: "xdg/model" });
	}, 60_000);

	test("ask.timeoutSeconds, holdWhenLocked, worktrees and clone set only in it reach a project that sets none: held while locked, then a plain checkout in its worktrees folder asking for its timeout", async () => {
		const fx = await fixture();
		userConfig(fx, { ask: { timeoutSeconds: 1800 }, holdWhenLocked: true, worktrees: "../wt", clone: false });
		writeFileSync(fx.f("screen-locked"), "");
		const loop = startLoop(fx);
		await until(fx, "the hold on the board", (s) => s.held === "screen locked");
		expect(existsSync(fx.f("omp-g1.started"))).toBe(false);
		rmSync(fx.f("screen-locked"));
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		expect(readFileSync(fx.f("omp-g1.env"), "utf8")).toStartWith(`${join(fx.dir, "wt/g1")} `);
		expect(fx.lines("tern.log").find((l) => l.startsWith("tern new "))).toContain(" ROUNDHOUSE_ASK_TIMEOUT=1800 omp ");
		expect(fx.lines("omp-worktree.log")).toEqual([]); // clone false: git worktree add, no omp worktree call
		const { config } = await status(fx);
		expect(config.sources).toMatchObject({ ask: "user", holdWhenLocked: "user", worktrees: "user", clone: "user", intake: "default" });
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a project-only key in it stops the loop at startup, naming the key and the file", async () => {
		const fx = await fixture();
		const file = userConfig(fx, { check: "make test" });
		const loop = startLoop(fx, ["--slots", "1"]);
		expect(await exited(fx, loop, "the loop to refuse")).not.toBe(0);
		expect(loop.err + loop.out).toContain(`${file}: check is project-only`);
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
	}, 30_000);

	test("a bad merged value stops the loop at startup, naming the file it came from", async () => {
		const fx = await fixture();
		const file = userConfig(fx, { notify: " " });
		const loop = startLoop(fx, ["--slots", "1"]);
		expect(await exited(fx, loop, "the loop to refuse")).not.toBe(0);
		expect(loop.err + loop.out).toContain(`${file}: notify must be a command or null`);
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
	}, 30_000);

	test("holdWhenLocked from the user config on Linux stops the loop at startup naming the user config file; nothing is claimed", async () => {
		const fx = await fixture();
		const file = userConfig(fx, { holdWhenLocked: true });
		const loop = startLoop(fx, undefined, { platform: "linux" });
		expect(await exited(fx, loop, "the loop to refuse")).toBe(1);
		expect(loop.err).toContain(`holdWhenLocked is true in ${file}, but screen-lock detection is unavailable`);
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
	}, 30_000);

	test("status --json says when a running loop's settings changed since it started (a restart applies them): a user or project change, not a key's order; null with no loop", async () => {
		const fx = await fixture({ model: "proj/model" });
		userConfig(fx, { notify: NOTIFY_LOG, budget: { issue: 5, run: 9 } });
		expect((await status(fx)).settingsChanged).toBe(null);
		const loop = startLoop(fx, ["--slots", "1"]);
		await until(fx, "the loop running", (s) => s.running === true);
		expect((await status(fx)).settingsChanged).toBe(false);
		userConfig(fx, { budget: { run: 9, issue: 5 }, notify: NOTIFY_LOG }); // the same settings, written in another order
		expect((await status(fx)).settingsChanged).toBe(false);
		userConfig(fx, { notify: NOTIFY_LOG, budget: { issue: 6, run: 9 } });
		expect((await status(fx)).settingsChanged).toBe(true);
		userConfig(fx, { notify: NOTIFY_LOG, budget: { issue: 5, run: 9 } });
		writeFileSync(join(fx.repo, ".roundhouse/config.json"), JSON.stringify({ check: "exit 0", model: "other/model" }));
		expect((await status(fx)).settingsChanged).toBe(true);
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect((await status(fx)).settingsChanged).toBe(null);
	}, 60_000);
});

// ── keepAwake: the loop's own inhibitor and each session's power.sleepPrevention ──────────────
describe("keepAwake", () => {
	// Starts a loop on fx, records the inhibitors it spawns (each { cmd, killed }), waits for g1's overlay, then drains it.
	const run = async (fx, platform = "darwin") => {
		const real = fx.loopSpawn, inhibitors = [];
		fx.loopSpawn = (cmd, opts) => {
			if (cmd[0] !== "caffeinate" && cmd[0] !== "systemd-inhibit") return real(cmd, opts);
			const it = { cmd, killed: false };
			inhibitors.push(it);
			return { exited: Promise.resolve(0), kill: () => { it.killed = true; } };
		};
		const loop = startLoop(fx, undefined, { platform });
		await waitFor(fx, "g1's session to launch", () => existsSync(fx.f("omp-g1.overlay")));
		const overlay = JSON.parse(readFileSync(fx.f("omp-g1.overlay"), "utf8"));
		const { config } = await status(fx);
		const live = inhibitors.map((i) => i.killed);
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		return { loop, inhibitors, live, overlay, config };
	};
	const pid = String(process.pid); // the in-process loop's

	for (const [set, level, flag] of [[{}, "idle", "-i"], [{ keepAwake: "idle" }, "idle", "-i"], [{ keepAwake: "display" }, "display", "-di"], [{ keepAwake: "system" }, "system", "-dims"], [{ keepAwake: true }, "system", "-dims"]])
		test(`${JSON.stringify(set)} on macOS: caffeinate ${flag} -w <the loop's pid>, ended with the loop; sessions get ${level}`, async () => {
			const { inhibitors, live, overlay, config } = await run(await fixture(set));
			expect(inhibitors.map((i) => i.cmd)).toEqual([["caffeinate", flag, "-w", pid]]);
			expect(live).toEqual([false]);
			expect(inhibitors[0].killed).toBe(true);
			expect(overlay.power).toEqual({ sleepPrevention: level });
			expect(config.effective.keepAwake).toBe(level);
		}, 60_000);

	for (const set of [{ keepAwake: "off" }, { keepAwake: false }])
		test(`${JSON.stringify(set)}: no inhibitor starts, nothing is said about one, and sessions get off`, async () => {
			const fx = await fixture(set);
			const { loop, inhibitors, overlay, config } = await run(fx);
			expect(inhibitors).toEqual([]);
			expect(loop.out).not.toContain("keep-awake");
			expect(overlay.power).toEqual({ sleepPrevention: "off" });
			expect(config.effective.keepAwake).toBe("off");
		}, 60_000);

	test("Linux with systemd-inhibit on PATH: it holds idle and sleep while a shell waits on the loop's pid, and ends with the loop; idle holds idle alone", async () => {
		const fx = await fixture({ keepAwake: "system" });
		writeFileSync(join(fx.dir, "bin/systemd-inhibit"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
		const { loop, inhibitors, live, overlay } = await run(fx, "linux");
		expect(inhibitors.map((i) => i.cmd)).toEqual([["systemd-inhibit", "--what=idle:sleep", "--who=roundhouse", "--why=a roundhouse loop is running", "--mode=block", "sh", "-c", `while kill -0 ${pid} 2>/dev/null; do sleep 1; done`]]);
		expect(live).toEqual([false]);
		expect(inhibitors[0].killed).toBe(true);
		expect(loop.out).not.toContain("keep-awake");
		expect(overlay.power).toEqual({ sleepPrevention: "system" });
		writeFileSync(join(fx.repo, ".roundhouse/config.json"), JSON.stringify({ check: "exit 0", keepAwake: "idle" }));
		rmSync(fx.f("omp-g1.overlay"));
		setKata(fx, (s) => Object.assign(s.issues.g1, { owner: null, metadata: { ...s.issues.g1.metadata, "work.status": "ready" } }));
		const idle = await run(fx, "linux");
		expect(idle.inhibitors[0].cmd.slice(0, 2)).toEqual(["systemd-inhibit", "--what=idle"]);
	}, 60_000);

	test('"sometimes" stops the loop at startup naming keepAwake and the file; nothing is claimed', async () => {
		const fx = await fixture({ keepAwake: "sometimes" });
		const loop = startLoop(fx);
		expect(await exited(fx, loop, "the loop to refuse")).toBe(1);
		expect(loop.err).toContain(`${join(fx.repo, ".roundhouse/config.json")}: keepAwake must be "off", "idle", "display" or "system" (false is "off", true "system"), got "sometimes"`);
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
	}, 30_000);

	test("set in the user config it reaches a project that doesn't set it; a project's own value wins", async () => {
		const fx = await fixture();
		mkdirSync(join(fx.env.HOME, ".config/roundhouse"), { recursive: true });
		writeFileSync(join(fx.env.HOME, ".config/roundhouse/config.json"), JSON.stringify({ keepAwake: "idle" }));
		const user = await run(fx);
		expect(user.inhibitors.map((i) => i.cmd)).toEqual([["caffeinate", "-i", "-w", pid]]);
		expect(user.overlay.power).toEqual({ sleepPrevention: "idle" });
		expect(user.config.sources.keepAwake).toBe("user");
		writeFileSync(join(fx.repo, ".roundhouse/config.json"), JSON.stringify({ check: "exit 0", keepAwake: "display" }));
		rmSync(fx.f("omp-g1.overlay"));
		setKata(fx, (s) => Object.assign(s.issues.g1, { owner: null, metadata: { ...s.issues.g1.metadata, "work.status": "ready" } }));
		const own = await run(fx);
		expect(own.inhibitors.map((i) => i.cmd)).toEqual([["caffeinate", "-di", "-w", pid]]);
		expect(own.overlay.power).toEqual({ sleepPrevention: "display" });
		expect(own.config.sources.keepAwake).toBe("project");
	}, 60_000);
});

// ── mcpServers: the only MCP servers a session loads (omp's mcp.allowedServers and --only-mcp) ──────────
describe("mcpServers", () => {
	// Starts a loop on fx, waits for g1's session, then drains it: g1's omp argv and overlay, and status in both forms.
	const launched = async (fx) => {
		const loop = startLoop(fx, ["--slots", "1"]);
		await waitFor(fx, "g1's session to launch", () => existsSync(fx.f("omp-g1.argv")));
		const argv = fx.lines("omp-g1.argv"), overlay = JSON.parse(readFileSync(fx.f("omp-g1.overlay"), "utf8"));
		const json = await status(fx), text = (await cli(fx, ["status"])).out;
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		return { argv, overlay, json, text };
	};

	test("set: the session's omp gets the names as --only-mcp and its overlay's mcp.allowedServers, and status says so in both forms", async () => {
		const { argv, overlay, json, text } = await launched(await fixture({ mcpServers: ["allowed", "other.one"] }));
		expect(argv.slice(argv.indexOf("--only-mcp"), argv.indexOf("--only-mcp") + 2)).toEqual(["--only-mcp", "allowed,other.one"]);
		expect(argv.indexOf("--only-mcp")).toBeLessThan(argv.length - 1); // an argument of omp's, not the prompt
		expect(overlay.mcp).toEqual({ allowedServers: ["allowed", "other.one"] });
		expect(json.config.effective.mcpServers).toEqual(["allowed", "other.one"]);
		expect(json.config.sources.mcpServers).toBe("project");
		expect(text).toContain("MCP servers: sessions load only allowed, other.one (this limits MCP discovery, not what a session's shell can reach)");
	}, 60_000);

	for (const set of [{}, { mcpServers: null }])
		test(`${JSON.stringify(set)}: nothing limits the session's MCP servers, as before`, async () => {
			const { argv, overlay, text } = await launched(await fixture(set));
			expect(argv).not.toContain("--only-mcp");
			expect(overlay.mcp).toBeUndefined();
			expect(text).toContain("MCP servers: sessions load every server omp discovers (mcpServers not set)");
		}, 60_000);

	for (const [value, why] of [
		[[], "mcpServers must name at least one MCP server: omp reads an empty list as every server"],
		["allowed", 'mcpServers must be a list of MCP server names, or null for every server omp discovers, got "allowed"'],
		[{ allowed: true }, "mcpServers must be a list of MCP server names"],
		[[""], 'mcpServers entry "" is not an MCP server name'],
		[["  "], 'mcpServers entry "  " is not an MCP server name'],
		[[" allowed"], 'mcpServers entry " allowed" is not an MCP server name'],
		[["allowed,other"], 'mcpServers entry "allowed,other" is not an MCP server name'],
		[["*"], 'mcpServers entry "*" is not an MCP server name'],
		[[1], "mcpServers entry 1 is not an MCP server name"],
		[[null], "mcpServers entry null is not an MCP server name"],
		[["allowed", "allowed"], 'mcpServers names "allowed" twice'],
		[["github", "GitHub"], 'mcpServers names "github" and "GitHub", which differ only in case: ambiguous'],
	])
		test(`${JSON.stringify(value)} stops the loop at startup naming the key and the file; nothing is claimed or launched`, async () => {
			const fx = await fixture({ mcpServers: value });
			const loop = startLoop(fx, ["--slots", "1"]);
			expect(await exited(fx, loop, "the loop to refuse")).toBe(1);
			expect(loop.err).toContain(`${join(fx.repo, ".roundhouse/config.json")}: ${why}`);
			expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
			expect(existsSync(fx.f("omp-g1.started"))).toBe(false);
		}, 30_000);

	test("in the user config it is refused as project-only", async () => {
		const fx = await fixture();
		mkdirSync(join(fx.env.HOME, ".config/roundhouse"), { recursive: true });
		writeFileSync(join(fx.env.HOME, ".config/roundhouse/config.json"), JSON.stringify({ mcpServers: ["allowed"] }));
		const loop = startLoop(fx, ["--slots", "1"]);
		expect(await exited(fx, loop, "the loop to refuse")).toBe(1);
		expect(loop.err).toContain("config.json: mcpServers is project-only");
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
	}, 30_000);

	for (const [what, file, text, why] of [
		["an omp older than 19.4.3", "omp-version", "omp/19.4.2\n", "mcpServers is set, but omp 19.4.2 is older than 19.4.3, the first that limits a session's MCP servers: sessions would load every one, so none is started."],
		["an omp whose version can't be read", "omp-version", "something else\n", 'mcpServers is set, but omp\'s version couldn\'t be read (omp --version said "something else")'],
		["an omp --version that fails", "omp-version-fails", "", "mcpServers is set, but omp's version couldn't be read: sessions would load every MCP server, so none is started."],
	])
		test(`set, with ${what}: the loop refuses to start rather than run sessions unlimited; nothing is claimed`, async () => {
			const fx = await fixture({ mcpServers: ["allowed"] });
			writeFileSync(fx.f(file), text);
			const loop = startLoop(fx, ["--slots", "1"]);
			expect(await exited(fx, loop, "the loop to refuse")).toBe(1);
			expect(loop.err).toContain(why);
			expect(loop.err).toContain("Nothing was claimed.");
			expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
			expect(existsSync(fx.f("omp-g1.started"))).toBe(false);
		}, 30_000);

	test("an old omp doesn't matter while it is not set: the loop starts and launches as before", async () => {
		const fx = await fixture();
		writeFileSync(fx.f("omp-version"), "omp/19.0.0\n");
		const { argv } = await launched(fx);
		expect(argv).not.toContain("--only-mcp");
	}, 60_000);
});


// ── routing: a SystemOne judge, through omp's gateway, picks each session's model ──────────
describe("routing", () => {
	const tiers = { light: "p/light", standard: "p/std", heavy: "p/heavy" };
	// A fake SystemOne provider behind the fake gateway (test/support/fake-gateway.js, in-process): answer(state) → { choice, p } or a
	// Response for the tier question; nouls(questions) → { id: p } or a Response for askModel's noul questions
	// (default: 503). Every request kept.
	const judgeServer = (fx, answer, nouls = () => new Response("{}", { status: 503 })) => {
		const seen = [];
		const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) { // see test/support/loop-fixture.js's serve
			const body = await req.json();
			seen.push({ path: new URL(req.url).pathname, model: body.model, state: body.state, questions: body.questions });
			if (!body.questions.tier) {
				const a = await nouls(body.questions);
				return a instanceof Response ? a : Response.json({ answers: Object.fromEntries(Object.entries(a).map(([k, p]) => [k, { type: "noul", noul: p }])) });
			}
			const a = await answer(body.state);
			return a instanceof Response ? a : Response.json({ answers: { tier: { type: "choice", choice: a.choice, confidence: a.p, probabilities: { [a.choice]: a.p } } } });
		} });
		fx.env.FAKE_SYSTEMONE = `http://127.0.0.1:${server.port}`;
		fx.stopServer = () => server.stop(true);
		onCleanup(fx.stopServer); // a test that times out never reaches its finally
		return seen;
	};
	const gatewayLog = (fx) => fx.lines("gateway.log");
	const requests = (fx, path) => gatewayLog(fx).filter((l) => l.startsWith("{")).map((l) => JSON.parse(l)).filter((r) => r.path === path);
	const byTitle = (s) => ({ choice: s.title === "Issue two" ? "heavy" : "light", p: s.title === "Issue two" ? 0.99 : 1 });
	const modelOf = (fx, id) => { const argv = fx.lines(`omp-${id}.argv`); return argv.includes("--model") ? argv[argv.indexOf("--model") + 1] : null; };
	// g1 waits for a generator, g2 for an evaluator: only generators clash, so both launch at once.
	const twoIssues = (fx) => setKata(fx, (s) => { s.issues.g2 = { ...s.issues.g1, short_id: "g2", title: "Issue two", metadata: { ...s.issues.g1.metadata, "work.status": "review" }, created_at: "2026-01-02T00:00:00Z" }; });

	test("each launch runs the tier the judge picks, every judgment a line to one omp gateway; log.jsonl records the tier; status and history text leave it out", async () => {
		const fx = await fixture({ model: { default: "cfg/fallback", judge: "typesafe/jev-1.14.0", judgeType: "systemone" }, route: { tiers } });
		twoIssues(fx);
		setKata(fx, (s) => { s.issues.g2.metadata = { "intake.done": "done", "work.status": "review", "work.branch": "g2-branch" }; });
		await gitIn(fx, "checkout", "-q", "-b", "g2-branch");
		writeFileSync(join(fx.repo, "feature.txt"), "x\n");
		await gitIn(fx, "add", "feature.txt");
		await gitIn(fx, "commit", "-qm", "feature");
		await gitIn(fx, "checkout", "-q", "main");
		const seen = judgeServer(fx, byTitle);
		const ran = [], run = fx.loopRun;
		fx.loopRun = (cmd, opts) => { ran.push([cmd, opts]); return run(cmd, opts); };
		try {
			const loop = startLoop(fx, ["--slots", "2"]);
			await waitFor(fx, "both sessions", () => existsSync(fx.f("omp-g1.argv")) && existsSync(fx.f("omp-g2.argv")));
			expect([modelOf(fx, "g1"), modelOf(fx, "g2")]).toEqual(["p/light", "p/heavy"]);
			// One child, started once; the startup judgment and both launches' are its lines, each with its own id,
			// and every request the provider saw came through it.
			expect(gatewayLog(fx).filter((l) => l.startsWith("start "))).toHaveLength(1);
			const judged = requests(fx, "/v1/systemone");
			expect(judged.map((r) => r.body.state.title).sort()).toEqual(["Issue one", "Issue two", "Rename a variable"].sort());
			expect(new Set(judged.map((r) => r.id)).size).toBe(3);
			expect(new Set(judged.map((r) => `${r.method} ${r.body.model}`))).toEqual(new Set(["POST typesafe/jev-1.14.0"]));
			expect(seen).toHaveLength(judged.length);
			expect(ran.filter(([c]) => c[0] === "omp" && c[1] !== "-p" && c[1] !== "worktree")).toEqual([]); // never `omp token`
			const g2 = seen.find((r) => r.state.title === "Issue two").state;
			expect(g2).toMatchObject({ role: "evaluator", status: "review", priority: 1, rounds: 0, diff: expect.stringContaining("feature.txt | 1 +") });
			probedOnce(fx, ["p/heavy", "p/light", "p/std"]);
			expect(fx.lines("probe.log")).not.toContain("cfg/fallback"); // both roles routed: their own model never runs
			expect(fx.lines("probe.log")).not.toContain(JUDGE); // the SystemOne judge answers the judge's questions
			// each selector probed through the gateway, a line each: no `omp -p` started for one
			expect(requests(fx, "/v1/chat/completions").map((r) => r.body.model).sort()).toEqual(["p/heavy", "p/light", "p/std"]);
			expect(ran.filter(([c, opts]) => c[0] === "omp" && opts?.input === "Reply with OK.")).toEqual([]);
			const st = (await cli(fx, ["status"])).out;
			expect(st).toMatch(/generator g1 .*model p\/light(?!  tier)/);
			expect(st).toMatch(/evaluator g2 .*model p\/heavy(?!  tier)/);
			expect(st).not.toContain("tier"); // the tier is for --json and log.jsonl, not the text
			expect(JSON.parse((await cli(fx, ["status", "--json"])).out).active.map((r) => [r.id, r.tier, r.tierP]).sort()).toEqual([["g1", "light", 1], ["g2", "heavy", 0.99]]);
			loop.stop();
			fx.release("g1"); fx.release("g2");
			expect(await exited(fx, loop, "the loop to exit")).toBe(0);
			expect(fx.jsonl().map((r) => [r.id, r.model, r.tier, r.tierP]).sort()).toEqual([["g1", "p/light", "light", 1], ["g2", "p/heavy", "heavy", 0.99]]);
			const history = (await cli(fx, ["history"])).out;
			expect(history).toMatch(/generator g1 .*model p\/light/);
			expect(history).toMatch(/evaluator g2 .*model p\/heavy/);
			expect(history).not.toContain("tier");
		} finally { fx.stopServer(); }
	}, 60_000);

	test("with judgeType systemone, a tier selector the gateway's model list lacks refuses the start naming it, its tier and its file, with no chat request for it; nothing claimed", async () => {
		const fx = await fixture({ model: { judge: "typesafe/jev-1.14.0", judgeType: "systemone" }, route: { tiers: { ...tiers, heavy: "p/hevy" } } });
		judgeServer(fx, byTitle);
		try {
			const loop = startLoop(fx);
			expect(await exited(fx, loop, "the loop to refuse")).not.toBe(0);
			expect(loop.err).toContain(`Model p/hevy (tier heavy, from ${join(fx.repo, ".roundhouse/config.json")}) is not in the gateway's model list`);
			expect(requests(fx, "/v1/chat/completions").map((r) => r.body.model)).not.toContain("p/hevy");
			expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
		} finally { fx.stopServer(); }
	}, 30_000);

	test("a listed selector with a thinking suffix counts as found: the start goes on to its chat probe", async () => {
		const fx = await fixture({ model: { judge: "typesafe/jev-1.14.0", judgeType: "systemone" }, route: { tiers: { ...tiers, heavy: "p/heavy:low" } } });
		judgeServer(fx, byTitle);
		try {
			const loop = startLoop(fx);
			await waitFor(fx, "the session", () => existsSync(fx.f("omp-g1.argv")));
			expect(requests(fx, "/v1/chat/completions").map((r) => r.body.model)).toContain("p/heavy:low");
			loop.stop();
			fx.release();
			expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		} finally { fx.stopServer(); }
	}, 60_000);

	test("--dry-run with judgeType systemone shows each tier as found, not found or not checked from the gateway's model list, and sends no chat request", async () => {
		const fx = await fixture({ model: { judge: "typesafe/jev-1.14.0", judgeType: "systemone" }, route: { tiers: { light: "p/light:low", standard: "p/std,p/light", heavy: "p/hevy" } } });
		judgeServer(fx, byTitle);
		try {
			const json = JSON.parse((await cli(fx, ["--dry-run", "--json"])).out);
			expect(json.tiers).toEqual([
				{ tier: "light", selector: "p/light:low", listed: "found" },
				{ tier: "standard", selector: "p/std,p/light", listed: "not checked" },
				{ tier: "heavy", selector: "p/hevy", listed: "not found" },
			]);
			const text = (await cli(fx, ["--dry-run"])).out;
			expect(text).toMatch(/light\s+p\/light:low\s+found/);
			expect(text).toMatch(/heavy\s+p\/hevy\s+not found/);
			expect(requests(fx, "/v1/chat/completions")).toEqual([]);
		} finally { fx.stopServer(); }
	}, 30_000);

	test("--dry-run with judgeType systemone shows every tier as not checked when the gateway can't start", async () => {
		const fx = await fixture({ model: { judge: "typesafe/jev-1.14.0", judgeType: "systemone" }, route: { tiers } });
		writeFileSync(fx.f("gateway-down"), "");
		const json = JSON.parse((await cli(fx, ["--dry-run", "--json"])).out);
		expect(json.tiers.map((t) => t.listed)).toEqual(["not checked", "not checked", "not checked"]);
	}, 30_000);

	test("model.judge goes to the gateway as the model unchanged: omp resolves any selector", async () => {
		const judge = "@judge,openrouter/typesafe/jev-1.14";
		const fx = await fixture({ model: { judge, judgeType: "systemone" }, route: { tiers } });
		const seen = judgeServer(fx, () => ({ choice: "standard", p: 0.7 }));
		try {
			const loop = startLoop(fx);
			await waitFor(fx, "the session", () => existsSync(fx.f("omp-g1.argv")));
			expect(modelOf(fx, "g1")).toBe("p/std");
			expect(new Set(seen.map((r) => `${r.path} ${r.model}`))).toEqual(new Set([`/v1/systemone ${judge}`]));
			loop.stop();
			fx.release();
			expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		} finally { fx.stopServer(); }
	}, 60_000);

	test("a gateway that dies is started again: judgments fall back meanwhile with one warning, then route through it again", async () => {
		const fx = await fixture({ model: { generator: "cfg/gen", evaluator: "cfg/eval", judge: "typesafe/j", judgeType: "systemone" }, route: { tiers } });
		writeFileSync(fx.f("judge.answer"), JSON.stringify({ overlap: 0 })); // generators side by side
		let issue;
		setKata(fx, (s) => { issue = structuredClone(s.issues.g1); });
		const add = (id, title, at) => setKata(fx, (s) => { s.issues[id] = { ...structuredClone(issue), short_id: id, title, created_at: at }; });
		judgeServer(fx, () => ({ choice: "light", p: 1 }));
		try {
			const loop = startLoop(fx, ["--slots", "3"]);
			await waitFor(fx, "g1", () => existsSync(fx.f("omp-g1.argv")));
			expect(modelOf(fx, "g1")).toBe("p/light");
			fx.release("g1"); // sessions end as they come: the gateway's backoff moves the fake clock past a held agent's patience
			writeFileSync(fx.f("gateway-down"), "");
			fx.gateways.at(-1).kill("SIGKILL");
			await waitFor(fx, "a failed restart", () => gatewayLog(fx).filter((l) => l.startsWith("start ")).length >= 2);
			add("g2", "Issue two", "2026-01-02T00:00:00Z");
			await waitFor(fx, "g2", () => existsSync(fx.f("omp-g2.argv")));
			expect(modelOf(fx, "g2")).toBe("p/std");
			fx.release("g2");
			await waitFor(fx, "the warning", () => loop.out.includes("The routing judge typesafe/j failed (omp auth-gateway exited"));
			rmSync(fx.f("gateway-down"));
			await waitFor(fx, "the gateway to start again", () => gatewayLog(fx).filter((l) => l.startsWith("ready ")).length === 2);
			add("g3", "Issue three", "2026-01-03T00:00:00Z");
			await waitFor(fx, "g3", () => existsSync(fx.f("omp-g3.argv")));
			expect(modelOf(fx, "g3")).toBe("p/light");
			expect(requests(fx, "/v1/systemone").map((r) => r.body.state.title)).toContain("Issue three");
			loop.stop();
			for (const id of ["g1", "g2", "g3"]) fx.release(id);
			expect(await exited(fx, loop, "the loop to exit")).toBe(0);
			expect(loop.out.split("The routing judge typesafe/j failed").length - 1).toBe(1);
		} finally { fx.stopServer(); }
	}, 60_000);

	test("rounds the evaluator sent the issue back raise the judged tier", async () => {
		const fx = await fixture({ model: { judge: "typesafe/j", judgeType: "systemone" }, route: { tiers } });
		mkdirSync(fx.state, { recursive: true });
		writeFileSync(join(fx.state, "counters.json"), JSON.stringify({ infra: 0, noProgress: {}, rounds: { g1: 1 }, counted: [], escalated: {} }));
		const seen = judgeServer(fx, () => ({ choice: "light", p: 1 }));
		try {
			const loop = startLoop(fx);
			await waitFor(fx, "the session", () => existsSync(fx.f("omp-g1.argv")));
			expect(modelOf(fx, "g1")).toBe("p/std");
			expect(seen.at(-1).state.rounds).toBe(1);
			loop.stop();
			fx.release();
			expect(await exited(fx, loop, "the loop to exit")).toBe(0);
			expect(fx.jsonl()[0]).toMatchObject({ model: "p/std", tier: "standard", tierP: 1 });
		} finally { fx.stopServer(); }
	}, 60_000);

	// Seed the counters, start the loop, and return the first launch's model (or null when g1 is held for you).
	const firstLaunch = async (fx, noProgress, escalated = {}) => {
		mkdirSync(fx.state, { recursive: true });
		writeFileSync(join(fx.state, "counters.json"), JSON.stringify({ infra: 0, noProgress, rounds: {}, counted: [], escalated }));
		const loop = startLoop(fx);
		await waitFor(fx, "the session", () => existsSync(fx.f("omp-g1.argv")));
		const model = modelOf(fx, "g1");
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		return model;
	};

	test("each no-progress session in a row raises the judged tier one step, up to heavy; a reply's clear starts from the judged tier again", async () => {
		for (const [noProgress, escalated, want] of [[1, {}, "p/std"], [2, {}, "p/heavy"], [3, { g1: true }, "p/light"]]) { // 3 + escalated: needs-human was taken off, so the count clears
			const fx = await fixture({ model: { judge: "typesafe/j", judgeType: "systemone" }, route: { tiers } });
			judgeServer(fx, () => ({ choice: "light", p: 1 }));
			try {
				expect(await firstLaunch(fx, { "generator g1": noProgress }, escalated)).toBe(want);
				expect(fx.jsonl()[0]).toMatchObject({ model: want, tier: { "p/light": "light", "p/std": "standard", "p/heavy": "heavy" }[want] });
			} finally { fx.stopServer(); }
		}
	}, 120_000);

	test("a pinned role stays on its tier after no-progress sessions", async () => {
		const fx = await fixture({ model: { judge: "typesafe/j", judgeType: "systemone" }, route: { tiers, roles: { generator: "light" } } });
		judgeServer(fx, () => ({ choice: "heavy", p: 1 }));
		try {
			expect(await firstLaunch(fx, { "generator g1": 2 })).toBe("p/light");
		} finally { fx.stopServer(); }
	}, 60_000);

	test("the third no-progress session is not launched: the issue is blocked for you", async () => {
		const fx = await fixture({ model: { judge: "typesafe/j", judgeType: "systemone" }, route: { tiers } });
		judgeServer(fx, () => ({ choice: "light", p: 1 }));
		mkdirSync(fx.state, { recursive: true });
		writeFileSync(join(fx.state, "counters.json"), JSON.stringify({ infra: 0, noProgress: { "generator g1": 3 }, rounds: {}, counted: [], escalated: {} }));
		try {
			const loop = startLoop(fx);
			await waitFor(fx, "the escalation", () => fx.issue().metadata["work.status"] === "blocked");
			expect(existsSync(fx.f("omp-g1.argv"))).toBe(false);
			loop.stop();
			expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		} finally { fx.stopServer(); }
	}, 60_000);

	test("the generator relaunched after a send-back runs a raised tier", async () => {
		const fx = await fixture({ model: { judge: "typesafe/j", judgeType: "systemone" }, route: { tiers } });
		writeFileSync(fx.f("evaluate-g1"), "back");
		const seen = judgeServer(fx, () => ({ choice: "light", p: 1 }));
		try {
			const loop = startLoop(fx);
			const next = async (role) => { await waitFor(fx, `a ${role} on g1`, () => fx.lines("omp-g1.argv").at(-1)?.endsWith(`/roundhouse-next ${role} g1`)); };
			await next("generator");
			expect(modelOf(fx, "g1")).toBe("p/light");
			fx.release("g1");
			await next("evaluator");
			fx.release("g1");
			await waitFor(fx, "the second generator", () => fx.jsonl().length === 2 && fx.lines("omp-g1.argv").at(-1)?.endsWith("/roundhouse-next generator g1"));
			expect(modelOf(fx, "g1")).toBe("p/std"); // the judge says light; the round raises it
			expect(seen.at(-1).state).toMatchObject({ role: "generator", rounds: 1 });
			loop.stop();
			fx.release("g1");
			expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		} finally { fx.stopServer(); }
	}, 60_000);

	test("a role flag skips routing for that role only", async () => {
		const fx = await fixture({ model: { judge: "typesafe/j", judgeType: "systemone" }, route: { tiers } });
		twoIssues(fx);
		const seen = judgeServer(fx, byTitle);
		try {
			const loop = startLoop(fx, ["--slots", "2", "--generator-model", "gen/X"]);
			await waitFor(fx, "both sessions", () => existsSync(fx.f("omp-g1.argv")) && existsSync(fx.f("omp-g2.argv")));
			expect([modelOf(fx, "g1"), modelOf(fx, "g2")]).toEqual(["gen/X", "p/heavy"]);
			expect(seen.filter((r) => r.state.title !== "Rename a variable").map((r) => r.state.role)).toEqual(["evaluator"]);
			expect((await cli(fx, ["status"])).out).toMatch(/generator g1 .*model gen\/X  \S/); // no tier
			loop.stop();
			fx.release("g1"); fx.release("g2");
			expect(await exited(fx, loop, "the loop to exit")).toBe(0);
			expect(fx.jsonl().find((r) => r.id === "g1")).not.toHaveProperty("tier");
		} finally { fx.stopServer(); }
	}, 60_000);

	test("a drain while a launch's issue is read for routing skips the judgment and says no error", async () => {
		const fx = await fixture({ model: { judge: "typesafe/j", judgeType: "systemone" }, route: { tiers } });
		const seen = judgeServer(fx, () => ({ choice: "light", p: 1 }));
		const real = fx.loopRun;
		let loop, shows = 0;
		// the first read of g1 is plan()'s, just before its judgment: the drain lands while it's in flight
		fx.loopRun = (cmd, opts) => { if (basename(cmd[0]) === "kata" && cmd[1] === "show" && cmd[2] === "g1" && !shows++) loop.stop(); return real(cmd, opts); };
		try {
			loop = startLoop(fx);
			expect(await exited(fx, loop, "the loop to drain and exit")).toBe(0);
			expect(shows).toBeGreaterThan(0);
			expect(seen.filter((r) => r.questions?.tier && r.state.title !== "Rename a variable")).toEqual([]); // only startup's judgment
			expect(loop.out).not.toContain("can't start");
			expect(fx.count("kata.log", /\bclaim g1\b/)).toBe(0);
		} finally { fx.stopServer(); }
	}, 60_000);

	test("judgments failing mid-run launch on the standard tier and warn once", async () => {
		const fx = await fixture({ model: { generator: "cfg/gen", evaluator: "cfg/eval", judge: "typesafe/j", judgeType: "systemone" }, route: { tiers } });
		twoIssues(fx);
		judgeServer(fx, (s) => (s.title === "Rename a variable" ? { choice: "light", p: 1 } : new Response("{}", { status: 503 })));
		try {
			const loop = startLoop(fx, ["--slots", "2"]);
			await waitFor(fx, "both sessions", () => existsSync(fx.f("omp-g1.argv")) && existsSync(fx.f("omp-g2.argv")));
			expect([modelOf(fx, "g1"), modelOf(fx, "g2")]).toEqual(["p/std", "p/std"]);
			await waitFor(fx, "the warning", () => loop.out.includes("The routing judge typesafe/j failed (HTTP 503)"));
			loop.stop();
			fx.release("g1"); fx.release("g2");
			expect(await exited(fx, loop, "the loop to exit")).toBe(0);
			expect(loop.out.split("The routing judge typesafe/j failed").length - 1).toBe(1);
			expect(fx.jsonl().map((r) => r.tier)).toEqual(["standard", "standard"]);
		} finally { fx.stopServer(); }
	}, 60_000);

	// g2 is a second generator, so it is checked for a clash with g1; h1 is a generator's question, which comes to wait on
	// you once the loop runs (the returned function: the first list only learns what already waits).
	const clashAndQuestion = (fx) => {
		let h1;
		setKata(fx, (s) => {
			s.issues.g2 = { ...s.issues.g1, short_id: "g2", title: "Issue two", created_at: "2026-01-02T00:00:00Z" };
			h1 = { ...s.issues.g1, short_id: "h1", title: "Question", metadata: { ...s.issues.g1.metadata, "work.status": "blocked", "work.status_before": "ready", "work.status_by": "generator", "work.attention": "needs-human" }, created_at: "2026-01-03T00:00:00Z",
				comments: [{ author: "generator", body: "Should the cache use lru-cache or a Map?", created_at: "2026-01-03T00:00:00Z" }] };
		});
		return () => arrives(fx, (s) => { s.issues.h1 = h1; });
	};
	const nouls = (seen) => seen.filter((r) => !r.questions.tier);
	test("with judgeType systemone, the clash check and question triage each ask one SystemOne request of noul questions, acted on by the thresholds; no omp -p judge runs", async () => {
		const fx = await fixture({ model: { judge: "typesafe/j", judgeType: "systemone" }, route: { tiers } });
		const question = clashAndQuestion(fx);
		const seen = judgeServer(fx, () => ({ choice: "light", p: 1 }), (q) => (q.overlap ? { overlap: 0.9 } : { technical: 0.95, product: 0.1, money: 0, physical: 0, contract: 0, review: 0.2 }));
		try {
			const loop = startLoop(fx, ["--slots", "3"]);
			await question();
			await waitFor(fx, "the question sent back", () => loop.out.includes("question sent back to the agent"));
			const s = await until(fx, "g2's wait", (s) => s.waits?.length);
			expect(s.waits).toContainEqual({ id: "g2", title: "Issue two", with: "g1", withTitle: "Issue one", why: "the model expects overlap (0.90)" }); // h1, sent back, may wait for g1 too
			const asked = nouls(seen);
			const clashReq = asked.find((r) => r.questions.overlap), triageReq = asked.find((r) => r.questions.technical);
			expect(Object.keys(clashReq.questions)).toEqual(["overlap"]);
			expect(clashReq.questions.overlap).toEqual({ type: "noul", instructions: expect.stringContaining("Two coding agents would build") });
			expect(Object.keys(clashReq.state).sort()).toEqual(["work A (in progress)", "work B"]);
			expect(Object.keys(triageReq.questions).sort()).toEqual(["contract", "money", "physical", "product", "review", "technical"]);
			expect(Object.values(triageReq.questions).every((q) => q.type === "noul" && typeof q.instructions === "string")).toBe(true);
			expect(triageReq.state).toEqual({ "question from a coding agent": "Should the cache use lru-cache or a Map?" });
			expect(new Set(asked.map((r) => `${r.path} ${r.model}`))).toEqual(new Set(["/v1/systemone typesafe/j"]));
			expect(fx.lines("judge.models")).toEqual([]);
			expect(fx.lines("probe.log")).not.toContain(JUDGE);
			loop.stop();
			fx.release("g1");
			expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		} finally { fx.stopServer(); }
	}, 60_000);

	test("a SystemOne judge answers the clash and question checks with no route at all: the gateway starts, no omp -p judge runs", async () => {
		const fx = await fixture({ model: { judge: "typesafe/j", judgeType: "systemone" } });
		const question = clashAndQuestion(fx);
		const seen = judgeServer(fx, () => ({ choice: "light", p: 1 }), (q) => (q.overlap ? { overlap: 0.9 } : { technical: 0.95, product: 0.1, money: 0, physical: 0, contract: 0, review: 0.2 }));
		try {
			const loop = startLoop(fx, ["--slots", "3"]);
			await question();
			await waitFor(fx, "the question sent back", () => loop.out.includes("question sent back to the agent"));
			const s = await until(fx, "g2's wait", (s) => s.waits?.length);
			expect(s.waits).toContainEqual({ id: "g2", title: "Issue two", with: "g1", withTitle: "Issue one", why: "the model expects overlap (0.90)" });
			expect(nouls(seen).length).toBeGreaterThan(0);
			expect(new Set(seen.map((r) => `${r.path} ${r.model}`))).toEqual(new Set(["/v1/systemone typesafe/j"]));
			expect(fx.lines("judge.models")).toEqual([]);
			loop.stop();
			fx.release("g1");
			expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		} finally { fx.stopServer(); }
	}, 60_000);

	test("below the thresholds the SystemOne judge's answers change nothing: no clash, the question stays yours", async () => {
		const fx = await fixture({ model: { judge: "typesafe/j", judgeType: "systemone" }, route: { tiers } });
		const question = clashAndQuestion(fx);
		const seen = judgeServer(fx, () => ({ choice: "light", p: 1 }), (q) => (q.overlap ? { overlap: 0.1 } : { technical: 0.95, product: 0.6, money: 0, physical: 0, contract: 0, review: 0 }));
		try {
			const loop = startLoop(fx, ["--slots", "3"]);
			await question();
			await waitFor(fx, "both generators and the triage", () => existsSync(fx.f("omp-g1.argv")) && existsSync(fx.f("omp-g2.argv")) && nouls(seen).some((r) => r.questions.technical));
			expect((await status(fx)).waits).toEqual([]);
			expect(loop.out).not.toContain("question sent back to the agent");
			expect(JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues.h1.metadata).toMatchObject({ "work.status": "blocked", "work.attention": "needs-human" });
			loop.stop();
			fx.release("g1"); fx.release("g2");
			expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		} finally { fx.stopServer(); }
	}, 60_000);

	for (const [name, answer, why] of [
		["an HTTP error", () => new Response("{}", { status: 503 }), "HTTP 503"],
		["an answer missing a question", () => ({}), "answered out of shape"],
		["an answer out of 0..1", () => ({ overlap: 1.5, technical: 2, product: 0, money: 0, physical: 0, contract: 0, review: 0 }), "answered out of shape"],
	]) test(`${name} from the SystemOne judge falls back to plain rules and warns once`, async () => {
		const fx = await fixture({ model: { judge: "typesafe/j", judgeType: "systemone" }, route: { tiers } });
		const question = clashAndQuestion(fx);
		const seen = judgeServer(fx, () => ({ choice: "light", p: 1 }), answer);
		try {
			const loop = startLoop(fx, ["--slots", "3"]);
			await question();
			const s = await until(fx, "g2's wait", (s) => s.waits?.length);
			expect(s.waits).toEqual([{ id: "g2", title: "Issue two", with: "g1", withTitle: "Issue one", why: "no changed files to compare and the model didn't answer" }]);
			await waitFor(fx, "the triage", () => nouls(seen).some((r) => r.questions.technical));
			await waitFor(fx, "the warning", () => loop.out.includes(`The judge model typesafe/j failed (${why}`));
			expect(loop.out).not.toContain("question sent back to the agent");
			expect(fx.lines("judge.models")).toEqual([]);
			loop.stop();
			fx.release("g1");
			expect(await exited(fx, loop, "the loop to exit")).toBe(0);
			expect(nouls(seen).length).toBeGreaterThan(1);
			expect(loop.out.split("The judge model typesafe/j failed").length - 1).toBe(1);
		} finally { fx.stopServer(); }
	}, 60_000);

	// [what breaks, setup, what the error names]
	const refused = {
		"a gateway that won't start": [(fx) => writeFileSync(fx.f("gateway-down"), ""), "SystemOne judge typesafe/j failed its startup judgment: omp auth-gateway exited 1: fake gateway is down"],
		"an omp without judge models": [(fx) => writeFileSync(fx.f("gateway-no-judges"), ""), "SystemOne judge typesafe/j failed its startup judgment: omp 0.0.0-fake serves no judge models: routing needs omp 18.18.8 or newer"],
		"a refused key": [(fx) => judgeServer(fx, () => Response.json({ error: { message: "invalid API key" } }, { status: 401 })), "SystemOne judge typesafe/j failed its startup judgment: HTTP 401: invalid API key"],
		"an unreachable judge": [(fx) => { const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() }), port = s.port; s.stop(true); fx.env.FAKE_SYSTEMONE = `http://127.0.0.1:${port}`; }, "SystemOne judge typesafe/j failed its startup judgment: HTTP 502"],
		"a bad tier selector": [(fx) => judgeServer(fx, () => ({ choice: "light", p: 1 })), "Model bad/typo (tier heavy, from "],
	};
	for (const [name, [setup, why]] of Object.entries(refused)) {
		test(`${name} stops the loop at startup before it claims anything`, async () => {
			const fx = await fixture({ model: { judge: "typesafe/j", judgeType: "systemone" }, route: { tiers: { ...tiers, heavy: "bad/typo" } } });
			if (name !== "a bad tier selector") writeFileSync(join(fx.repo, ".roundhouse/config.json"), JSON.stringify({ check: "exit 0", model: { judge: "typesafe/j", judgeType: "systemone" }, route: { tiers } }));
			setup(fx);
			try {
				const loop = startLoop(fx);
				expect(await exited(fx, loop, "the loop to refuse")).toBe(1);
				expect(loop.err).toContain(why);
				expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
				expect(fx.count("tern.log", /^tern /)).toBe(0);
				expect((await status(fx)).startError.error).toContain(why);
			} finally { fx.stopServer?.(); }
		}, 30_000);
	}

	test("a bad route shape stops the loop at startup, naming it", async () => {
		const fx = await fixture({ model: { judge: "typesafe/j", judgeType: "systemone" }, route: { tiers: { ...tiers, heavy: " " } } });
		const loop = startLoop(fx);
		expect(await exited(fx, loop, "the loop to refuse")).not.toBe(0);
		expect(loop.err + loop.out).toContain("route.tiers must have exactly light, standard and heavy");
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
	}, 30_000);

	test("route.roles pins the evaluator to heavy: no judgment, no send-back raise; generators still judged", async () => {
		const fx = await fixture({ model: { judge: "typesafe/j", judgeType: "systemone" }, route: { tiers, roles: { evaluator: "heavy" } } });
		twoIssues(fx);
		mkdirSync(fx.state, { recursive: true });
		writeFileSync(join(fx.state, "counters.json"), JSON.stringify({ infra: 0, noProgress: {}, rounds: { g2: 1 }, counted: [], escalated: {} }));
		const seen = judgeServer(fx, byTitle);
		try {
			const loop = startLoop(fx, ["--slots", "2"]);
			await waitFor(fx, "both sessions", () => existsSync(fx.f("omp-g1.argv")) && existsSync(fx.f("omp-g2.argv")));
			expect([modelOf(fx, "g1"), modelOf(fx, "g2")]).toEqual(["p/light", "p/heavy"]);
			expect(seen.filter((r) => r.state.title !== "Rename a variable").map((r) => r.state.role)).toEqual(["generator"]);
			expect((await cli(fx, ["status"])).out).toMatch(/evaluator g2 .*model p\/heavy  omp/); // pinned: no tier in the text
			loop.stop();
			fx.release("g1"); fx.release("g2");
			expect(await exited(fx, loop, "the loop to exit")).toBe(0);
			expect(fx.jsonl().find((r) => r.id === "g2")).toMatchObject({ model: "p/heavy", tier: "heavy" });
		} finally { fx.stopServer(); }
	}, 60_000);

	test("route.roles \"light\" with no judge: the loop starts with no judge probe, both roles on light, sent-back rounds not raised", async () => {
		const fx = await fixture({ route: { tiers, roles: "light" } });
		twoIssues(fx);
		mkdirSync(fx.state, { recursive: true });
		writeFileSync(join(fx.state, "counters.json"), JSON.stringify({ infra: 0, noProgress: {}, rounds: { g1: 2, g2: 1 }, counted: [], escalated: {} }));
		const seen = judgeServer(fx, byTitle);
		try {
			const loop = startLoop(fx, ["--slots", "2"]);
			await waitFor(fx, "both sessions", () => existsSync(fx.f("omp-g1.argv")) && existsSync(fx.f("omp-g2.argv")));
			expect([modelOf(fx, "g1"), modelOf(fx, "g2")]).toEqual(["p/light", "p/light"]);
			expect(seen).toEqual([]);
			probedOnce(fx, ["p/heavy", "p/light", "p/std", JUDGE]);
			loop.stop();
			fx.release("g1"); fx.release("g2");
			expect(await exited(fx, loop, "the loop to exit")).toBe(0);
			expect(fx.jsonl().map((r) => [r.id, r.model, r.tier]).sort()).toEqual([["g1", "p/light", "light"], ["g2", "p/light", "light"]]);
		} finally { fx.stopServer(); }
	}, 60_000);

	for (const [roles, why] of [["medium", 'route.roles "medium" must be auto, light, standard, heavy'], [{ planner: "heavy" }, "route.roles has unknown key planner"]]) {
		test(`route.roles ${JSON.stringify(roles)} stops the loop at startup, naming it`, async () => {
			const fx = await fixture({ model: { judge: "typesafe/j", judgeType: "systemone" }, route: { tiers, roles } });
			const loop = startLoop(fx);
			expect(await exited(fx, loop, "the loop to refuse")).not.toBe(0);
			expect(loop.err + loop.out).toContain(why);
			expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
		}, 30_000);
	}

	const launchLines = (fx) => fx.lines("tern.log").filter((l) => l.startsWith("tern new "));
	test("route.subagents puts that tier's selector on every launch line; without it the line has no such variable", async () => {
		for (const [route, has] of [[{ tiers, roles: "light", subagents: "heavy" }, true], [{ tiers, roles: "light" }, false]]) {
			const fx = await fixture({ model: { judge: "typesafe/j", judgeType: "systemone" }, route });
			twoIssues(fx);
			judgeServer(fx, byTitle);
			try {
				const loop = startLoop(fx, ["--slots", "2"]);
				await waitFor(fx, "both sessions", () => existsSync(fx.f("omp-g1.argv")) && existsSync(fx.f("omp-g2.argv")));
				const lines = launchLines(fx);
				expect(lines).toHaveLength(2);
				for (const line of lines) {
					expect(line).toContain(" ROUNDHOUSE_ASK_TIMEOUT=600 ");
					if (has) expect(line).toContain(" ROUNDHOUSE_SUBAGENT_MODEL=p/heavy omp --model p/light ");
					else expect(line).not.toContain("ROUNDHOUSE_SUBAGENT_MODEL");
				}
				loop.stop();
				fx.release("g1"); fx.release("g2");
				expect(await exited(fx, loop, "the loop to exit")).toBe(0);
			} finally { fx.stopServer(); }
		}
	}, 60_000);

	test("a pinned tier keeps the session's model and route.subagents its subagents' beside a role's preset", async () => {
		const fx = await fixture({ model: { judge: "typesafe/j", judgeType: "systemone", generatorPreset: "fast", evaluatorPreset: "fast" }, route: { tiers, roles: "light", subagents: "heavy" } });
		writeFileSync(fx.f("omp-config.json"), JSON.stringify({ modelRoles: { value: { default: "base/opus" } }, modelPresets: { value: { fast: { modelRoles: { default: "fast/sonnet" } } } }, modelPreset: {} }));
		twoIssues(fx);
		judgeServer(fx, byTitle);
		try {
			const loop = startLoop(fx, ["--slots", "2"]);
			await waitFor(fx, "both sessions", () => existsSync(fx.f("omp-g1.argv")) && existsSync(fx.f("omp-g2.argv")));
			for (const line of launchLines(fx)) expect(line).toContain(" ROUNDHOUSE_SUBAGENT_MODEL=p/heavy omp --preset fast --model p/light ");
			expect((await status(fx)).active.map((r) => [r.preset, r.model, r.resolved])).toEqual([["fast", "p/light", "p/light"], ["fast", "p/light", "p/light"]]);
			loop.stop();
			fx.release("g1"); fx.release("g2");
			expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		} finally { fx.stopServer(); }
	}, 60_000);

	test("route.subagents that is no tier stops the loop at startup naming the key and file", async () => {
		const fx = await fixture({ model: { judge: "typesafe/j", judgeType: "systemone" }, route: { tiers, subagents: "medium" } });
		const loop = startLoop(fx);
		expect(await exited(fx, loop, "the loop to refuse")).not.toBe(0);
		expect(loop.err + loop.out).toContain('route.subagents "medium" must be light, standard, heavy');
		expect(loop.err + loop.out).toContain(".roundhouse/config.json");
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
	}, 30_000);
});

// ── model presets: omp's saved presets (modelPresets) a role's sessions start on ─────────────────
describe("model presets", () => {
	const PRESETS = { fast: { modelRoles: { default: "fast/sonnet:low", slow: null } }, deep: { modelRoles: { default: "deep/opus:max" } } };
	// What the fake omp answers to `omp config list --json` (test/support/loop-harness.js): roles, presets, a default preset; old: an
	// omp before 19.6.1, which has no modelPreset setting.
	const ompConfig = (fx, { presets = PRESETS, preset = null, old = false } = {}) => writeFileSync(fx.f("omp-config.json"), JSON.stringify({
		modelRoles: { value: { default: "base/opus:medium", smol: "base/haiku:low" } }, modelPresets: { value: presets }, ...(!old && { modelPreset: preset ? { value: preset } : {} }),
	}));
	const argvOf = (fx, id) => fx.lines(`omp-${id}.argv`);
	const after = (argv, flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : null);

	test("a role's preset goes to omp as --preset beside the model the usual order picks; the record keeps the preset and the model it mapped, and a later preset edit rewrites no history", async () => {
		const fx = await fixture({ model: { generatorPreset: "fast", evaluatorPreset: "deep" } });
		ompConfig(fx);
		const loop = startLoop(fx, ["--slots", "1", "--evaluator-model", "eval/B"]);
		await waitFor(fx, "the generator", () => existsSync(fx.f("omp-g1.argv")));
		expect([after(argvOf(fx, "g1"), "--preset"), after(argvOf(fx, "g1"), "--model")]).toEqual(["fast", null]);
		expect((await status(fx)).active[0]).toMatchObject({ role: "generator", preset: "fast", model: null, modelRole: "default", resolved: "fast/sonnet:low" });
		expect((await cli(fx, ["status"])).out).toMatch(/generator g1 .*model sonnet:low \(preset fast\)/);
		// the generator's omp default under its preset is probed as the model it maps to; the evaluator's flag is itself
		expect(new Set(fx.lines("probe.log"))).toEqual(new Set([JUDGE, "fast/sonnet:low", "eval/B"]));
		fx.release();
		await waitFor(fx, "the evaluator", () => existsSync(fx.f("omp-g1.argv")) && after(argvOf(fx, "g1"), "--preset") === "deep");
		expect(after(argvOf(fx, "g1"), "--model")).toBe("eval/B"); // the flag wins the session's model, the preset maps its other roles
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		ompConfig(fx, { presets: { fast: { modelRoles: { default: "edited/x" } }, deep: {} } }); // edited after the run
		expect(fx.jsonl().filter((r) => r.id === "g1").map((r) => [r.role, r.preset, r.model, r.resolved])).toEqual([["generator", "fast", null, "fast/sonnet:low"], ["evaluator", "deep", "eval/B", "eval/B"]]);
		const history = (await cli(fx, ["history"])).out;
		expect(history).toMatch(/generator g1 .*model sonnet:low \(preset fast\)/);
		expect(history).toMatch(/evaluator g1 .*model eval\/B \(preset deep\)/);
	}, 60_000);

	test("with no preset configured omp gets no --preset, and the model recorded is the one omp's default preset maps; a restarted loop with a preset launches on it", async () => {
		const fx = await fixture({});
		ompConfig(fx, { preset: "deep" });
		let loop = startLoop(fx, ["--slots", "1"]);
		await waitFor(fx, "the generator", () => existsSync(fx.f("omp-g1.argv")));
		expect(argvOf(fx, "g1")).not.toContain("--preset");
		expect((await status(fx)).active[0]).toMatchObject({ preset: null, model: null, modelRole: "default", resolved: "deep/opus:max" });
		expect(fx.lines("probe.log")).toEqual([JUDGE]); // omp's own default needs no probe, preset or not
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		// the next start reads the config again: the evaluator launches on the preset now set
		writeFileSync(join(fx.repo, ".roundhouse/config.json"), JSON.stringify({ check: "exit 0", model: { evaluatorPreset: "fast" } }));
		loop = startLoop(fx, ["--slots", "1"]);
		await waitFor(fx, "the evaluator", () => fx.lines("omp-g1.argv").includes("--preset"));
		await waitFor(fx, "the evaluator's log record", () => fx.jsonl().some((r) => r.id === "g1" && r.role === "evaluator"));
		expect(fx.jsonl().find((r) => r.id === "g1" && r.role === "evaluator")).toMatchObject({ preset: "fast", resolved: "fast/sonnet:low" });
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.jsonl().map((r) => [r.role, r.preset ?? null, r.resolved])).toEqual([["generator", null, "deep/opus:max"], ["evaluator", "fast", "fast/sonnet:low"]]);
	}, 60_000);

	// [omp's config, the refusal]
	const refusals = {
		"a preset omp doesn't have": [{}, "Model preset nope (generator, from REPO/.roundhouse/config.json) is not one of omp's presets (deep, fast)."],
		"an omp before 19.6.1": [{ old: true }, "The installed omp has no modelPreset setting: model presets need omp 19.6.1 or newer (generator preset nope, from REPO/.roundhouse/config.json)."],
		"omp's config unreadable": [null, "omp's model presets can't be read (omp config list --json failed)"],
	};
	for (const [name, [omp, why]] of Object.entries(refusals)) {
		test(`${name}: the loop refuses to start before claiming or probing anything, and --dry-run and doctor say so`, async () => {
			const fx = await fixture({ model: { generatorPreset: "nope" } });
			if (omp) ompConfig(fx, omp);
			const want = why.replace("REPO", fx.repo);
			const loop = startLoop(fx, ["--slots", "1"]);
			expect(await exited(fx, loop, "the loop to refuse")).not.toBe(0);
			expect(loop.err).toContain(want);
			expect(loop.err).toContain("Nothing was claimed.");
			expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
			expect(existsSync(fx.f("probe.log"))).toBe(false);
			const dry = await cli(fx, ["--dry-run", "--json"]);
			expect(dry.code).toBe(1);
			expect(JSON.parse(dry.out).error).toContain(`The loop would refuse to start: ${why.replace(/REPO\/\.roundhouse\/config\.json/, "the config")}`);
			let report = "";
			await doctorMain({ argv: ["doctor", "--json"], cwd: fx.repo, env: fx.env, run: fx.loopRun, stdout: (t) => { report += t; }, stderr: () => {} });
			expect(JSON.parse(report).findings.find((f) => f.area === "models" && f.status === "fail")?.text).toContain(why.replace("REPO/.roundhouse/config.json", ".roundhouse/config.json").split(" (generator preset")[0]);
		}, 30_000);
	}

	test("--dry-run names each launch's preset, and doctor resolves each role's model under its preset, read-only", async () => {
		const fx = await fixture({ model: { generatorPreset: "fast" } });
		ompConfig(fx, { preset: "deep" });
		expect((await cli(fx, ["--dry-run"])).out).toMatch(/generator +g1 .*\(preset fast\)/);
		expect(JSON.parse((await cli(fx, ["--dry-run", "--json"])).out).launch).toEqual([{ role: "generator", id: "g1", title: "Issue one", preset: "fast" }]);
		expect(existsSync(fx.f("probe.log"))).toBe(false); // no model call
		let report = "";
		await doctorMain({ argv: ["doctor", "--json"], cwd: fx.repo, env: fx.env, run: fx.loopRun, stdout: (t) => { report += t; }, stderr: () => {} });
		const models = JSON.parse(report).findings.filter((f) => f.area === "models" && f.data?.role);
		expect(models.map((f) => f.text)).toEqual([
			"generator: @default → fast/sonnet:low on preset fast (model.generatorPreset in .roundhouse/config.json)",
			"evaluator: @default → deep/opus:max on omp's default preset deep",
			"judge: @smol → base/haiku:low, asked through omp -p (roundhouse's default; judge type llm, default)",
		]);
		expect(models[0].data).toMatchObject({ preset: "fast", resolved: "fast/sonnet:low" });
	}, 30_000);
});


// ── status --json: the running loop's board, saved for readers ─────────────────────────────
describe("status --json", () => {
	const board = ["slots", "session", "draining", "paused", "idle", "waitingForWindow", "held", "waits", "queue", "checking", "waitingOnYou", "lock", "infra", "done"];

	test("reports slots, session, waits, a main check, issues waiting on you, the lock holder and draining while running; null once stopped", async () => {
		const check = "a check that runs while hold-check exists";
		const fx = await fixture({ check });
		fx.checks.set(check, async () => { while (existsSync(fx.f("hold-check"))) await fx.clock.sleep(100); return 0; });
		const lock = fx.f("lock");
		fx.programs.set(lock, ([verb]) => ({ code: 0, out: verb === "holder" && existsSync(fx.f("holder")) ? readFileSync(fx.f("holder"), "utf8") : "", err: "", signal: null, timedOut: false }));
		writeFileSync(join(fx.repo, ".roundhouse/config.json"), JSON.stringify({ check, lock }));
		await gitIn(fx, "commit", "-qam", "lock");
		writeFileSync(fx.f("holder"), "g1-run");
		writeFileSync(fx.f("hold-check"), "");
		setKata(fx, (s) => {
			s.issues.g2 = { ...s.issues.g1, short_id: "g2", title: "Issue two", created_at: "2026-01-02T00:00:00Z" };
			s.issues.h1 = { ...s.issues.g1, short_id: "h1", title: "Question", metadata: { "intake.done": "done", "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human", "work.attention_msg": "pick a name" } };
		});
		const sha = await gitIn(fx, "rev-parse", "main");
		const loop = startLoop(fx, ["--slots", "3"]);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const s = await until(fx, "the board", (s) => s.waits?.length && s.queue?.ready[0]?.held && s.idle?.slots === 2 && s.checking && s.waitingOnYou?.length); // once g2's claim is given back
		expect(s).toMatchObject({
			running: true, slots: 3, session: "pane", draining: false, paused: false, checking: sha, lock: { holder: "g1-run" }, infra: 0, done: 0,
			idle: { slots: 2, reason: null }, // g2 waits for g1, so two slots are free with something still to admit
			waits: [{ id: "g2", title: "Issue two", with: "g1", withTitle: "Issue one", why: "no changed files to compare and the model didn't answer" }],
			// what the loop picks next, in order: g2, held back in its place (g1 is running, h1 waits on you)
			queue: { ready: [{ role: "generator", id: "g2", title: "Issue two", held: { with: "g1", why: "no changed files to compare and the model didn't answer" } }], notReady: [] },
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
	}, 150_000); // the backstop (x4) must outlast the sum of its patient waits (x3 each: 20 + 20 + 20 + 25 s, 255 s quiet), which the default 60 s x4 didn't

	test("the queue is read again only once kata shows a change: an added issue moves it, unchanged rounds cost no kata calls", async () => {
		const fx = await fixture();
		setKata(fx, (s) => { s.issues.g2 = { ...s.issues.g1, short_id: "g2", title: "Issue two", created_at: "2026-01-02T00:00:00Z" }; });
		writeFileSync(fx.f("linger-g1"), ""); // g1 runs until released: kata changes only when the test changes it
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		await until(fx, "g2 queued", (s) => s.queue?.ready[0]?.id === "g2");
		const reads = () => fx.lines("kata.log").filter((l) => l === "list --limit 0 --json").length; // roundhouse next --queue's second call
		await fx.rounds("admit", 1); // the round the claim's list predates reads once more
		const settled = reads();
		await fx.rounds("admit", 3);
		expect(reads()).toBe(settled);
		setKata(fx, (s) => { s.issues.g3 = { short_id: "g3", title: "Issue three", status: "open", labels: [], owner: null, priority: 0, created_at: "2026-01-03T00:00:00Z", metadata: { "intake.done": "done" } }; });
		const s = await until(fx, "g3 first", (s) => s.queue?.ready[0]?.id === "g3");
		expect(s.queue.ready.map((i) => i.id)).toEqual(["g3", "g2"]);
		expect(reads()).toBe(settled + 1);
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("says free slots are idle because nothing is ready", async () => {
		const fx = await fixture();
		setKata(fx, (s) => { Object.assign(s.issues.g1.metadata, { "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human" }); });
		const loop = startLoop(fx, ["--slots", "2"]);
		const s = await until(fx, "nothing ready", (s) => s.idle?.reason && !s.checking && s.waitingOnYou?.length); // the startup main check and the waiting list settle on their own schedule
		expect(s).toMatchObject({ running: true, slots: 2, session: "pane", idle: { slots: 2, reason: "nothing is ready" }, waits: [], checking: null, waitingOnYou: [{ id: "g1" }], lock: null });
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 30_000);

	test("holdWhenLocked: a locked screen launches nothing and says so; unlocking lets the next admission launch", async () => {
		const fx = await fixture({ holdWhenLocked: true });
		writeFileSync(fx.f("screen-locked"), "");
		const loop = startLoop(fx);
		const s = await until(fx, "the hold on the board", (s) => s.held === "screen locked");
		expect(s.idle).toMatchObject({ slots: 1, reason: "screen locked" });
		await fx.rounds("admit", 2);
		expect(existsSync(fx.f("omp-g1.started"))).toBe(false);
		expect(fx.count("kata.log", /^claim\b/)).toBe(0); // held before the claim, so the issue is untouched
		expect((await status(fx)).running).toBe(true);
		rmSync(fx.f("screen-locked"));
		await waitFor(fx, "g1 to launch once unlocked", () => existsSync(fx.f("omp-g1.started")));
		expect((await status(fx)).held).toBeNull();
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("without holdWhenLocked a locked screen doesn't stop launches", async () => {
		const fx = await fixture();
		writeFileSync(fx.f("screen-locked"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "g1 to launch", () => existsSync(fx.f("omp-g1.started")));
		expect((await status(fx)).held).toBeNull();
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("holdWhenLocked on Windows, where nothing detects a locked screen, stops the loop at startup naming the key and the file; nothing is claimed", async () => {
		const fx = await fixture({ holdWhenLocked: true });
		const loop = startLoop(fx, undefined, { platform: "win32" });
		expect(await exited(fx, loop, "the loop to refuse")).toBe(1);
		expect(loop.err).toContain(`holdWhenLocked is true in ${join(fx.repo, ".roundhouse/config.json")}, but screen-lock detection is unavailable: nothing implements it on Windows`);
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
		expect(fx.lines("ioreg.log")).toEqual([]);
	}, 30_000);

	test("on Windows with no sh on PATH nor in Git for Windows' folder the loop refuses to start, naming Git for Windows; nothing is claimed", async () => {
		const fx = await fixture();
		fx.env.PATH = join(fx.dir, "bin"); // the fakes only: no sh, and no git whose folder has one
		const loop = startLoop(fx, undefined, { platform: "win32" });
		expect(await exited(fx, loop, "the loop to refuse")).toBe(1);
		expect(loop.err).toContain(`${NO_SHELL}. ${SHELL_NEXT} Then start again. Nothing was claimed.`);
		expect(loop.err).toContain("Git for Windows");
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
	}, 30_000);

	test("holdWhenLocked on Linux with no login session (no XDG_SESSION_ID: a headless machine) stops the loop at startup naming the key; nothing is claimed", async () => {
		const fx = await fixture({ holdWhenLocked: true });
		const loop = startLoop(fx, undefined, { platform: "linux" });
		expect(await exited(fx, loop, "the loop to refuse")).toBe(1);
		expect(loop.err).toContain(`holdWhenLocked is true in ${join(fx.repo, ".roundhouse/config.json")}, but screen-lock detection is unavailable: this loop has no login session`);
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
	}, 30_000);

	test("Linux without loginctl: holdWhenLocked true refuses to start naming the key; false runs and alerts nothing", async () => {
		const fx = await fixture({ holdWhenLocked: true });
		rmSync(join(fx.dir, "bin/loginctl"));
		fx.env.PATH = join(fx.dir, "bin"); // no loginctl of this machine's either
		fx.env.XDG_SESSION_ID = "1";
		const refused = startLoop(fx, undefined, { platform: "linux" });
		expect(await exited(fx, refused, "the loop to refuse")).toBe(1);
		expect(refused.err).toContain(`holdWhenLocked is true in ${join(fx.repo, ".roundhouse/config.json")}, but screen-lock detection is off: loginctl isn't on PATH`);
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
		writeFileSync(join(fx.repo, ".roundhouse/config.json"), JSON.stringify({ check: "exit 0", holdWhenLocked: false }));
		writeFileSync(fx.f("linger-g1"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "g1 to launch", () => existsSync(fx.f("omp-g1.started")));
		expect(fx.lines("ioreg.log")).toEqual([]); // nothing reads a lock state without a probe
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("Linux with loginctl answering LockedHint=yes: held, status says so and nothing launches; LockedHint=no and the next admission launches", async () => {
		const fx = await fixture({ holdWhenLocked: true });
		fx.env.XDG_SESSION_ID = "1";
		writeFileSync(fx.f("screen-locked"), "");
		const loop = startLoop(fx, undefined, { platform: "linux" });
		const s = await until(fx, "the hold on the board", (s) => s.held === "screen locked");
		expect(s.idle).toMatchObject({ slots: 1, reason: "screen locked" });
		expect((await cli(fx, ["status"])).out).toContain("Held: screen locked");
		await fx.rounds("admit", 2);
		expect(existsSync(fx.f("omp-g1.started"))).toBe(false);
		expect(fx.count("kata.log", /^claim\b/)).toBe(0);
		rmSync(fx.f("screen-locked"));
		await waitFor(fx, "g1 to launch once unlocked", () => existsSync(fx.f("omp-g1.started")));
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a probe that exits 1 reads as unknown, never unlocked: macOS holdWhenLocked launches as if unlocked, no alert, one feed line when it fails and one when it reads again, then holds a locked screen", async () => {
		const fx = await fixture({ holdWhenLocked: true });
		writeFileSync(fx.f("screen-locked"), "");
		writeFileSync(fx.f("lock-probe-fails"), "");
		writeFileSync(fx.f("linger-g1"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "g1 to launch", () => existsSync(fx.f("omp-g1.started")));
		const probes = () => fx.lines("ioreg.log").length, from = probes();
		await waitFor(fx, "three more probes", () => probes() >= from + 3); // admissions and the minute's watches read it
		const feed = () => readFileSync(join(fx.state, "feed.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
		const said = (re) => feed().filter((e) => re.test(e.text));
		expect(said(/Can't read the screen's lock state \(ioreg exited 1\)/)).toHaveLength(1);
		expect(feed().filter((e) => e.level === "alert")).toEqual([]);
		expect((await status(fx)).held).toBeNull();
		rmSync(fx.f("lock-probe-fails"));
		await until(fx, "the hold on the board", (s) => s.held === "screen locked");
		expect(said(/lock state can be read again/)).toHaveLength(1);
		expect(said(/Can't read the screen's lock state/)).toHaveLength(1);
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);
});


// ── config ──────────────────────────────────────────────────────────────────────────────────
describe("config", () => {
	test("sessions start in the configured worktrees folder with the session's identity", async () => {
		const fx = await fixture({ worktrees: "../wt" });
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		const token = fx.issue().metadata["work.run"];
		expect(readFileSync(fx.f("omp-g1.env"), "utf8").trim()).toBe(`${join(fx.dir, "wt/g1")} 1 g1-${token} ${join(import.meta.dir, "../../../bin/roundhouse")}`); // the loop's own tool, not one on PATH
		const wt = join(fx.dir, "wt/g1"); // ../wt is outside the repo: only what the loop put in the worktree needs ignoring
		expect((await gitIn(fx, "-C", wt, "check-ignore", ".evidence")).split("\n")).toEqual([".evidence"]);
		expect(existsSync(join(wt, ".omp/extensions/kata.js"))).toBe(false);
		expect(await gitIn(fx, "-C", wt, "status", "--porcelain")).toBe(""); // the session starts on a clean tree
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a worktrees folder inside the repo is git-ignored: the session's worktree leaves main's status clean", async () => {
		const fx = await fixture();
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		expect(await gitIn(fx, "check-ignore", ".worktrees/g1")).toBe(".worktrees/g1");
		expect(await gitIn(fx, "status", "--porcelain")).not.toContain(".worktrees");
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a dangling shared link in an existing worktree is relinked on launch", async () => {
		const fx = await fixture({ shared: ["data"] });
		mkdirSync(join(fx.repo, "data"));
		const wt = join(fx.repo, ".worktrees/g1");
		await gitIn(fx, "worktree", "add", "-q", "--detach", wt, "main");
		symlinkSync(join(fx.dir, "gone"), join(wt, "data")); // its target was removed
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		expect(readlinkSync(join(wt, "data"))).toBe(join(fx.repo, "data"));
		expect(existsSync(join(wt, "data"))).toBe(true);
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
			const fx = await fixture({ shared });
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

	test("a glob shared path's match created after the loop started is linked into the next new worktree", async () => {
		const fx = await fixture({ shared: ["spikes/*/.work"] });
		const g1 = fx.issue();
		setKata(fx, (s) => { delete s.issues.g1; }); // nothing to launch until the match exists
		const loop = startLoop(fx);
		await fx.rounds("admit", 2);
		mkdirSync(join(fx.repo, "spikes/a/.work"), { recursive: true });
		setKata(fx, (s) => { s.issues.g1 = g1; });
		loop.p.kill("SIGUSR2");
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		expect(readlinkSync(join(fx.repo, ".worktrees/g1/spikes/a/.work"))).toBe(join(fx.repo, "spikes/a/.work"));
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("an existing shared file starts the loop and is linked into a new worktree", async () => {
		const fx = await fixture({ shared: [".env"] });
		writeFileSync(join(fx.repo, ".env"), "KEY=1\n");
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		const link = join(fx.repo, ".worktrees/g1/.env");
		expect(readlinkSync(link)).toBe(join(fx.repo, ".env"));
		expect(readFileSync(link, "utf8")).toBe("KEY=1\n");
		expect(existsSync(join(fx.state, "start-error.json"))).toBe(false);
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a missing shared path isn't made a folder: a file created later is what worktrees link to", async () => {
		const fx = await fixture({ shared: [".env"] });
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		expect(existsSync(join(fx.repo, ".env"))).toBe(false);
		writeFileSync(join(fx.repo, ".env"), "KEY=1\n"); // the dangling link now reaches the file
		expect(readFileSync(join(fx.repo, ".worktrees/g1/.env"), "utf8")).toBe("KEY=1\n");
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a session's .evidence is its worktree's own, out of git, and goes when the loop removes the worktree", async () => {
		const fx = await fixture();
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		const wt = readFileSync(fx.f("omp-g1.env"), "utf8").split(" ")[0];
		expect(lstatSync(join(wt, ".evidence"), { throwIfNoEntry: false })).toBeUndefined(); // no link to the main checkout's
		mkdirSync(join(wt, ".evidence/g1"), { recursive: true }); // as a session's mkdir -p
		writeFileSync(join(wt, ".evidence/g1/run.txt"), "");
		expect(await gitIn(fx, "-C", wt, "status", "--porcelain")).toBe("");
		expect(existsSync(join(fx.repo, ".evidence"))).toBe(false);
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		await gitIn(fx, "worktree", "remove", wt); // as finalize removes a landed issue's worktree: no --force
		expect(existsSync(wt)).toBe(false);
	}, 60_000);

	// The main checkout's ignored files: what omp's clone carries into a new worktree.
	const ignored = (fx, files) => {
		appendFileSync(join(fx.repo, ".git/info/exclude"), `${Object.keys(files).map((p) => p.split("/")[0]).join("\n")}\n`);
		for (const [p, text] of Object.entries(files)) { mkdirSync(join(fx.repo, p, ".."), { recursive: true }); writeFileSync(join(fx.repo, p), text); }
	};
	test("a new worktree is omp's clone of the main checkout: ignored files carried, detached at main, none of its .evidence; the main check's folder too", async () => {
		const fx = await fixture();
		ignored(fx, { "node_modules/x": "x", ".evidence/old/run.txt": "main's" });
		for (const p of ["cp", "pgrep"]) fx.programs.set(p, (args) => { appendFileSync(fx.f("spawned.log"), `${p} ${args.join(" ")}\n`); return { code: 0, out: "", err: "", signal: null, timedOut: false }; });
		const sha = await gitIn(fx, "rev-parse", "main");
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		const wt = join(fx.repo, ".worktrees/g1");
		expect(fx.lines("omp-worktree.log")).toContain(`add -q --detach -C ${fx.repo} ${wt} main`);
		expect(readFileSync(join(wt, "node_modules/x"), "utf8")).toBe("x");
		expect(existsSync(join(wt, ".evidence"))).toBe(false);
		expect(existsSync(join(wt, ".worktrees"))).toBe(false); // no copy of the worktrees folder
		expect(await gitIn(fx, "worktree", "list", "--porcelain")).toContain(`worktree ${wt}\nHEAD ${sha}\ndetached`);
		expect(await gitIn(fx, "-C", wt, "status", "--porcelain")).toBe("");
		await waitFor(fx, "the main verdict", () => checksFile(fx)?.results?.[sha]);
		const mc = join(fx.repo, ".worktrees/.main-check");
		expect(fx.lines("omp-worktree.log")).toContain(`add -q --detach -C ${fx.repo} ${mc} ${sha}`);
		expect(readFileSync(join(mc, "node_modules/x"), "utf8")).toBe("x");
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.lines("spawned.log")).toEqual([]); // the loop spawned no cp or pgrep
		expect(loop.out).not.toContain("plain checkout");
	}, 60_000);

	test('"clone": false makes plain checkouts: no ignored files carried, and no omp worktree call', async () => {
		const fx = await fixture({ clone: false });
		ignored(fx, { "node_modules/x": "x" });
		const sha = await gitIn(fx, "rev-parse", "main");
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		expect(existsSync(join(fx.repo, ".worktrees/g1/node_modules"))).toBe(false);
		await waitFor(fx, "the main verdict", () => checksFile(fx)?.results?.[sha]);
		expect(existsSync(join(fx.repo, ".worktrees/.main-check/node_modules"))).toBe(false);
		expect(fx.lines("omp-worktree.log")).toEqual([]);
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test('"clone": false: a git worktree add that takes 120 s still makes the worktree and launches the session, for a session and for the main check', async () => {
		const fx = await fixture({ clone: false });
		const sha = await gitIn(fx, "rev-parse", "main");
		const adds = [], inner = fx.loopRun;
		// git worktree add outside the loop's in-flight tracking, as a long command: the clock may move under it (as under verify).
		// It takes 120 s of fake time and is killed at its deadline, as runCommand's (60 s unless timeout: 0) would.
		fx.loopRun = (cmd, opts = {}) => {
			if (cmd[0] !== "git" || cmd[1] !== "worktree" || cmd[2] !== "add") return inner(cmd, opts);
			const limit = opts.timeout === 0 ? Infinity : opts.timeout ?? 60_000;
			adds.push(limit);
			fx.activity++;
			return new Promise((resolve) => fx.clock.setTimeout(async () => {
				fx.activity++;
				resolve(limit < 120_000
					? { code: null, out: "", err: `git worktree add timed out after ${limit}ms; its outcome may be unknown.`, signal: "SIGTERM", timedOut: true }
					: await inner(cmd, opts));
			}, Math.min(limit, 120_000)));
		};
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		await waitFor(fx, "the main verdict", () => checksFile(fx)?.results?.[sha]);
		expect(adds.length).toBeGreaterThanOrEqual(2); // the session's worktree and .main-check
		expect(adds.every((limit) => limit === Infinity)).toBe(true);
		expect(existsSync(join(fx.repo, ".worktrees/g1"))).toBe(true);
		expect(existsSync(join(fx.repo, ".worktrees/.main-check"))).toBe(true);
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a shared path the clone carried as a regular file or folder is a link to the main checkout's once the session launches", async () => {
		const fx = await fixture({ shared: ["models/weights.bin", "fixtures"] });
		ignored(fx, { "models/weights.bin": "w", "fixtures/a.json": "{}" });
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		const wt = join(fx.repo, ".worktrees/g1");
		expect(fx.lines("omp-worktree.log").some((l) => l.startsWith("add "))).toBe(true);
		expect(readlinkSync(join(wt, "models/weights.bin"))).toBe(join(fx.repo, "models/weights.bin"));
		expect(readlinkSync(join(wt, "fixtures"))).toBe(join(fx.repo, "fixtures"));
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("on Windows with symlinks refused: a shared folder is a junction, a shared file in a new worktree is a copy with the main checkout's content, refreshed from it at the next launch, and doctor notes it", async () => {
		const fx = await fixture({ shared: ["fixtures", ".env"] });
		mkdirSync(join(fx.repo, "fixtures"));
		writeFileSync(join(fx.repo, "fixtures/a.json"), "{}");
		writeFileSync(join(fx.repo, ".env"), "KEY=1\n");
		const symlink = refuseFileLinks();
		const run = async () => {
			const loop = startLoop(fx, undefined, { platform: "win32", symlink });
			await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
			loop.stop();
			fx.release();
			expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		};
		await run();
		const wt = join(fx.repo, ".worktrees/g1");
		expect(symlink.calls).toContainEqual([join(fx.repo, "fixtures"), join(wt, "fixtures"), "junction"]);
		expect(readFileSync(join(wt, "fixtures/a.json"), "utf8")).toBe("{}");
		expect(lstatSync(join(wt, ".env")).isSymbolicLink()).toBe(false);
		expect(readFileSync(join(wt, ".env"), "utf8")).toBe("KEY=1\n");
		let report = "";
		await doctorMain({ argv: ["doctor", "--json"], cwd: fx.repo, env: fx.env, run: fx.loopRun, platform: "win32", stdout: (t) => { report += t; }, stderr: () => {} });
		expect(JSON.parse(report).findings.find((f) => f.area === "links" && f.status === "note")?.text).toStartWith("a shared file is a copy in worktrees (this system refuses symlinks): .env. Edits to one in a worktree don't reach the main checkout");

		writeFileSync(join(fx.repo, ".env"), "KEY=2\n"); // the main checkout's changes reach the worktree at its next launch
		rmSync(fx.f("omp-g1.env"));
		await run();
		expect(readFileSync(join(wt, ".env"), "utf8")).toBe("KEY=2\n");
	}, 60_000);

	test("omp falling back to a plain checkout is said once for that worktree, and the session launches", async () => {
		const fx = await fixture();
		writeFileSync(fx.f("clone-fallback"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		const wt = join(fx.repo, ".worktrees/g1");
		expect(loop.out.split("\n").filter((l) => l.includes(`omp made a plain checkout in ${wt}`))).toEqual([
			expect.stringContaining("g1: omp made a plain checkout in"),
		]);
		expect(loop.out).toContain("clonefile: Operation not supported");
		loop.stop();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("an omp without worktree add stops the loop at startup, naming it; nothing is claimed", async () => {
		const fx = await fixture();
		writeFileSync(fx.f("omp-no-worktree"), "");
		const loop = startLoop(fx);
		expect(await exited(fx, loop, "the loop to refuse")).toBe(1);
		expect(loop.err).toContain("The installed omp has no `omp worktree add`");
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
	}, 30_000);

	for (const [key, value] of [["caches", ["node_modules"]], ["busy", "xcodebuild"]]) {
		test(`a config with ${key} stops the loop at startup, naming ${key}, the file and clone`, async () => {
			const fx = await fixture({ [key]: value });
			const loop = startLoop(fx);
			expect(await exited(fx, loop, "the loop to refuse")).toBe(1);
			expect(loop.err).toContain(`${join(fx.repo, ".roundhouse/config.json")}: ${key} is no longer a setting`);
			expect(loop.err).toContain('"clone" replaces it');
			expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
		}, 30_000);
	}

	// source (roundhouse sync's tracker command) is project-only and checked at startup like every other key.
	for (const [name, source, why] of [
		["every: 30", { command: "list-tickets", every: 30 }, "source.every 30 must be a whole number of seconds, 60 or more"],
		["a blank command", { command: " " }, "source.command must be a command (sh -c)"],
		["an unknown key under source", { command: "list-tickets", filter: "mine" }, "source has unknown key filter: only command and every"],
	]) {
		test(`source with ${name} stops the loop at startup, naming the key and the file; nothing is claimed`, async () => {
			const fx = await fixture({ source });
			const loop = startLoop(fx);
			expect(await exited(fx, loop, "the loop to refuse")).toBe(1);
			expect(loop.err).toContain(`${join(fx.repo, ".roundhouse/config.json")}: ${why}`);
			expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
		}, 30_000);
	}
	test("source in the user config stops the loop at startup, naming the key and the file; nothing is claimed", async () => {
		const fx = await fixture();
		const file = join(fx.env.HOME, ".config/roundhouse/config.json");
		mkdirSync(join(fx.env.HOME, ".config/roundhouse"), { recursive: true });
		writeFileSync(file, JSON.stringify({ source: { command: "list-tickets" } }));
		const loop = startLoop(fx);
		expect(await exited(fx, loop, "the loop to refuse")).toBe(1);
		expect(loop.err).toContain(`${file}: source is project-only`);
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
	}, 30_000);

	test("a missing config refuses to start and points at init", async () => {
		const fx = await fixture();
		rmSync(join(fx.repo, ".roundhouse/config.json"));
		const loop = startLoop(fx);
		expect(await exited(fx, loop, "the loop to refuse")).toBe(1);
		expect(loop.err).toContain("run roundhouse init");
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
	}, 30_000);

	// The state dir is the loop's whole record (docs/files.md): with no identity there is nowhere to write a feed, a lock or
	// start-error.json, so the refusal is stderr and the exit code alone.
	test("a repo with no identity refuses to start naming roundhouse init, claims nothing and creates no state dir", async () => {
		const fx = await fixture();
		rmSync(join(fx.repo, ".roundhouse/state.json"));
		rmSync(fx.state, { recursive: true });
		const home = dirname(fx.state);
		const loop = startLoop(fx);
		expect(await exited(fx, loop, "the loop to refuse")).toBe(1);
		expect(loop.err).toContain("no roundhouse identity");
		expect(loop.err).toContain("roundhouse init");
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
		expect(existsSync(fx.state)).toBe(false);
		expect(readdirSync(home)).toEqual([]); // the projects dir holds no other entry either
	}, 30_000);

	test("state still in .git/roundhouse refuses to start, naming roundhouse upgrade, and moves nothing", async () => {
		const fx = await fixture();
		const legacy = join(fx.repo, ".git/roundhouse");
		mkdirSync(join(legacy, "runs"), { recursive: true });
		writeFileSync(join(legacy, "counters.json"), "{}");
		const before = readdirSync(fx.state).sort();
		const loop = startLoop(fx);
		expect(await exited(fx, loop, "the loop to refuse")).toBe(1);
		expect(loop.err).toContain("roundhouse upgrade");
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
		expect(readdirSync(fx.state).sort()).toEqual(before);
		expect(readdirSync(legacy).sort()).toEqual(["counters.json", "runs"]);
	}, 30_000);

	// The loop builds from main and lands on it: roundhouse verify and merge read the config committed there.
	describe("the trunk", () => {
		const NOT_COMMITTED = ".roundhouse/config.json isn't committed on main: commit the setup files (.roundhouse/config.json, .roundhouse/.gitignore, .kata.toml, .gitignore) and merge them to main, then Start.";
		const NO_MAIN = "there's no main branch: the loop builds from main and lands on it. Rename the trunk to main (git branch -m <current> main).";
		// Main as it is after `roundhouse init` with nothing committed: its tree has no config, the working copy does.
		const uncommitted = async () => {
			const fx = await fixture();
			const config = readFileSync(join(fx.repo, ".roundhouse/config.json"), "utf8");
			rmSync(join(fx.repo, ".roundhouse/config.json"));
			fx.r.commit(fx.repo, "before init");
			writeFileSync(join(fx.repo, ".roundhouse/config.json"), config);
			return fx;
		};
		const startError = (fx) => JSON.parse(readFileSync(join(fx.state, "start-error.json"), "utf8")).error;

		test("a config not committed on main refuses the start, claiming nothing, and saves the message for the block; committing it lets the next start launch", async () => {
			const fx = await uncommitted();
			const loop = startLoop(fx);
			expect(await exited(fx, loop, "the loop to refuse")).toBe(1);
			expect(loop.err).toContain(NOT_COMMITTED);
			expect(startError(fx)).toBe(NOT_COMMITTED);
			expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
			expect(existsSync(fx.f("omp-g1.env"))).toBe(false);

			fx.r.commit(fx.repo, "setup");
			const next = startLoop(fx);
			await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
			next.stop();
			fx.release();
			expect(await exited(fx, next, "the loop to exit")).toBe(0);
		}, 60_000);

		test("a config committed on main that differs from the working copy starts as before", async () => {
			const fx = await fixture();
			writeFileSync(join(fx.repo, ".roundhouse/config.json"), JSON.stringify({ check: "true" }));
			const loop = startLoop(fx);
			await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
			loop.stop();
			fx.release();
			expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		}, 60_000);

		test("a repository whose trunk is master refuses to start, naming main and the rename", async () => {
			const fx = await fixture();
			fx.r.refs.set("master", fx.r.refs.get("main"));
			fx.r.refs.delete("main");
			fx.r.checkouts[0].branch = "master";
			const loop = startLoop(fx);
			expect(await exited(fx, loop, "the loop to refuse")).toBe(1);
			expect(loop.err).toContain(NO_MAIN);
			expect(startError(fx)).toBe(NO_MAIN);
			expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
		}, 30_000);

		test("--dry-run says the same refusal and lists no launch, as text and as the block's --json", async () => {
			const fx = await uncommitted();
			const text = await cli(fx, ["--dry-run"]);
			expect(text.code).toBe(1);
			expect(text.err).toContain(NOT_COMMITTED);
			expect(text.out).not.toContain("Would launch");
			const json = await cli(fx, ["--dry-run", "--json"]);
			expect(json.code).toBe(1);
			expect(JSON.parse(json.out)).toEqual({ error: NOT_COMMITTED });
		}, 30_000);
	});
});


// ── the status migration: lane labels become work.status when a loop starts ─────────────────
describe("status migration", () => {
	const issue = (id, labels, metadata = { "intake.done": "done" }, status = "open") => ({ short_id: id, title: `Issue ${id}`, status, labels, owner: null, priority: 1, created_at: "2026-01-02T00:00:00Z", metadata, comments: [] });
	const writes = (fx) => fx.lines("kata.log").filter((l) => /^(--as \S+ )?(meta (set|unset)|label|comment|claim|close)\b/.test(l));

	test("a loop started on lane-labelled issues gives each its mapped status and removes the labels; closed issues are left alone and a second start writes nothing", async () => {
		const fx = await fixture({ holdWhenLocked: true }); // held before any claim: only the migration writes
		writeFileSync(fx.f("screen-locked"), "");
		const cases = {
			e: [["evaluating"], "reviewing", undefined, undefined],
			g: [["generating"], "building", "ready", undefined],
			gw: [["generating", "needs-work"], "building", "rejected", undefined],
			m: [["merging"], "approved", undefined, undefined],
			r: [["needs-review"], "review", undefined, undefined],
			w: [["needs-work"], "rejected", undefined, undefined],
			n: [[], "ready", undefined, undefined],
			hr: [["needs-human", "needs-review"], "blocked", "review", "needs-human"],
			h: [["needs-human"], "blocked", "ready", "needs-human"],
		};
		setKata(fx, (s) => {
			s.issues = {};
			for (const [id, [labels]] of Object.entries(cases)) s.issues[id] = issue(id, labels);
			s.issues.c = issue("c", ["needs-review", "generating"], { "intake.done": "done" }, "closed");
		});
		const loop = startLoop(fx);
		const issues = () => JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues;
		await waitFor(fx, "the migration", () => Object.keys(cases).every((id) => issues()[id].metadata["work.status"] && issues()[id].labels.length === 0));
		for (const [id, [, status, before, attention]] of Object.entries(cases)) {
			const m = issues()[id].metadata;
			expect([id, m["work.status"], m["work.status_before"], m["work.attention"]]).toEqual([id, status, before, attention]);
			expect(issues()[id].labels).toEqual([]);
		}
		expect(issues().c).toMatchObject({ labels: ["needs-review", "generating"], metadata: { "intake.done": "done" } });
		loop.stop();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		const first = writes(fx).length;
		const again = startLoop(fx);
		await until(fx, "the second loop held", (s) => s.held === "screen locked");
		await fx.rounds("admit", 2);
		again.stop();
		expect(await exited(fx, again, "the loop to exit")).toBe(0);
		expect(writes(fx).slice(first)).toEqual([]);
	}, 60_000);

	test("a migration whose second write fails stops that start; the next start completes it", async () => {
		const fx = await fixture({ holdWhenLocked: true });
		writeFileSync(fx.f("screen-locked"), "");
		setKata(fx, (s) => { s.issues = { h: issue("h", ["needs-human", "needs-review"]) }; });
		const issues = () => JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues;
		writeFileSync(fx.f("fail-meta-h-work.status_by"), "");
		const first = startLoop(fx);
		expect(await exited(fx, first, "the loop to stop on the failed write")).not.toBe(0);
		expect(issues().h).toMatchObject({ labels: ["needs-human", "needs-review"], metadata: { "work.status": "blocked" } });
		rmSync(fx.f("fail-meta-h-work.status_by"));
		const again = startLoop(fx);
		await waitFor(fx, "the migration to finish", () => issues().h.labels.length === 0);
		expect(issues().h.metadata).toMatchObject({ "work.status": "blocked", "work.status_by": "roundhouse", "work.status_before": "review", "work.attention": "needs-human" });
		again.stop();
		expect(await exited(fx, again, "the loop to exit")).toBe(0);
	}, 60_000);
});
