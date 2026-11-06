// The Tern plugin in tern/, exercised in a Tern of its own: config dir, daemon socket, logs and blobs
// under a temp dir, and every inherited TERN_* variable dropped, so nothing reaches the user's Tern
// (its daemon would reload every plugin its sessions run on a link). Needs `tern` on PATH.
//
// - A `tern daemon` on the temp socket takes `tern plugin link`, and `tern plugin list` asks it.
// - `tern serve` (the headless window) always runs an ephemeral in-process session: it attaches to no
//   daemon and loads no linked plugin. It loads the same tern/ dir through the `plugins fixtures`
//   dev command instead, from a fixture root whose crates/plugins/fixtures/build-loop links to it.
//
// Its shells are zsh with HOME in the temp dir: Tern's zsh integration reports each pane's working
// directory (the block finds repos by them), and the user's own rc files stay out.
//
// TERN_SHOTS=<dir> keeps the shots there (else they go with the temp dir).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const plugin = resolve(import.meta.dir, "../tern");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "build-loop-tern-")));
const ws = join(tmp, "ws/crates/tern"); // the fixture root: `plugins fixtures` reads ../plugins/fixtures
const shots = process.env.TERN_SHOTS ? resolve(process.env.TERN_SHOTS) : join(tmp, "shots");
const env = {
	...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("TERN_"))),
	TERN_CONFIG_DIR: join(tmp, "config"),
	TERN_DAEMON_SOCKET: join(tmp, "daemon.sock"),
	TERN_BLOB_DIR: join(tmp, "blobs"),
	STENCIL_LOG_DIR: join(tmp, "logs"),
	STENCIL_FIXTURE_ROOT: ws,
	HOME: join(tmp, "home"),
	SHELL: "/bin/zsh",
};
const control = join(tmp, "ctl.sock");
let daemon, serve;

const run = (argv) => {
	const p = Bun.spawnSync(argv, { env, cwd: ws });
	return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
};
const ctl = (...args) => {
	const r = run(["tern", "ctl", "--control", control, ...args]);
	const reply = JSON.parse(r.out || "{}");
	if (!reply.ok) throw new Error(`tern ctl ${args.join(" ")}: ${r.out}${r.err}`);
	return reply;
};
const until = async (what, ok, ms = 30_000) => {
	for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(200)) if (ok()) return;
	throw new Error(`timed out waiting for ${what}`);
};
// Every text node the window shows; inBlock: only those in the shown plugin blocks' main regions.
const texts = (inBlock = false) => {
	const out = [];
	const walk = (n, keep) => {
		if (Array.isArray(n)) n.forEach((c) => walk(c, keep));
		else if (n && typeof n === "object") {
			keep ||= /\bsf-main\b/.test(n.class ?? "");
			if (n.text && keep) out.push(n.text);
			walk(n.children, keep);
		}
	};
	walk(ctl("tree").tree, !inBlock);
	return out;
};

beforeAll(async () => {
	mkdirSync(env.HOME);
	mkdirSync(join(tmp, "ws/crates/plugins/fixtures"), { recursive: true });
	mkdirSync(ws, { recursive: true });
	symlinkSync(plugin, join(tmp, "ws/crates/plugins/fixtures/build-loop"));
	daemon = Bun.spawn(["tern", "daemon", "--socket", env.TERN_DAEMON_SOCKET], { env, cwd: ws, stdout: "ignore", stderr: "ignore" });
	serve = Bun.spawn(["tern", "serve", "--control", control, "--out", shots], { env, cwd: ws, stdout: "ignore", stderr: "ignore" });
	await until("tern serve's control socket", () => run(["tern", "ctl", "--control", control, "state"]).code === 0);
	await until("the temp daemon's socket", () => run(["test", "-S", env.TERN_DAEMON_SOCKET]).code === 0);
});

afterAll(async () => {
	try { ctl("quit"); } catch {}
	for (const p of [serve, daemon]) if (p) { p.kill(); await p.exited; }
	rmSync(tmp, { recursive: true, force: true });
});

test("tern plugin link loads build-loop ready, with its block and no problems", () => {
	const link = run(["tern", "plugin", "link", plugin]);
	expect(link.code).toBe(0);
	const r = run(["tern", "plugin", "list", "--json"]);
	expect(r.code).toBe(0);
	const list = JSON.parse(r.out);
	expect(list.problems).toEqual([]);
	expect(list.plugins.map((p) => p.id)).toEqual(["build-loop"]);
	const [p] = list.plugins;
	expect(p.status).toBe("ready");
	expect(p.window).toBe(true);
	expect(p.blocks.map((b) => b.id)).toEqual(["loops"]);
	expect(run(["tern", "plugin", "list"]).out).toContain("build-loop 0.1.0 Build loops — 1 blocks, 0 lenses, window  ready");
}, 30_000);

test("the Build loops command opens the block, which says no loop is running and how to start one", () => {
	ctl("plugins", "fixtures");
	ctl("plugins", "run", "plugin.build-loop.loops");
	// Waits until the focused pane (the block just opened) shows the text.
	ctl("plugins", "expect", '"No build loop is running"');
	expect(ctl("state").focused.label).toBe("Build loops");
	const shown = texts();
	expect(shown).toContain("build-loop"); // the code span, inside "Start one with … in a Tern pane …"
	expect(shown.some((t) => t.startsWith("Start one with") && t.includes("in a Tern pane in the project's main checkout."))).toBe(true);
	expect(ctl("shot", "loops").png).toBe(join(shots, "serve/loops.png"));
}, 60_000);

// Fake loop state in temp repos, each with a pane in it: alpha runs 2 of 3 slots (one wanting approval),
// a blocked run, a session waiting on another and a failing main with its repair issue; beta runs none
// of 2, its free slots idle because nothing is ready; gamma has a torn run record and delta a runs/ that
// isn't a directory. The open block then follows changes to that state.
test("the block shows a section per loop with its slots, sessions, waits and errors, and follows changes", async () => {
	const gitEnv = { ...env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
	const now = Date.now();
	const repo = (name) => {
		const dir = join(tmp, "repos", name);
		mkdirSync(dir, { recursive: true });
		for (const args of [["init", "-q", "-b", "main"], ["commit", "--allow-empty", "-qm", "init"]]) expect(Bun.spawnSync(["git", ...args], { cwd: dir, env: gitEnv }).exitCode).toBe(0);
		const state = (f) => join(dir, ".git/build-loop", f);
		const put = (f, data) => { mkdirSync(join(state(f), ".."), { recursive: true }); writeFileSync(state(f), typeof data === "string" ? data : JSON.stringify(data)); };
		return { dir, state, put, sha: Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: dir }).stdout.toString().trim() };
	};
	const [alpha, beta, gamma, delta] = ["alpha", "beta", "gamma", "delta"].map(repo);
	const owner = (r, slots) => r.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, token: "t", slots });
	const board = (r, b) => r.put("loop.lock/board.json", { draining: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: {}, ...b });
	const run = (r, rec) => r.put(`runs/${rec.runId}.json`, { role: "generator", state: "running", start: now - 12 * 60_000, ...rec });
	owner(alpha, 3);
	board(alpha, { idle: { slots: 1, reason: null }, waits: [{ id: "a4", with: "a1", why: "both touch the parser" }], alerts: { r2: "approval" } });
	run(alpha, { runId: "r1", id: "a1", title: "Parse the config", ompFile: alpha.state("runs/r1.omp.json") });
	alpha.put("runs/r1.omp.json", { id: "s1", file: join(alpha.dir, "s1.jsonl") });
	writeFileSync(join(alpha.dir, "s1.jsonl"), JSON.stringify({ type: "message", message: { role: "assistant", usage: { cost: { total: 2.25 } } } }) + "\n");
	run(alpha, { runId: "r2", id: "a2", role: "evaluator", title: "Check the parser", start: now - 3 * 60_000 });
	run(alpha, { runId: "r3", id: "a3", title: "Old claim", state: "blocked", reason: "claim intent left by a crashed loop" });
	alpha.put("checks.json", { results: { [alpha.sha]: { status: "fail", at: now } }, repair: { sha: alpha.sha, issue: "fix1" } });
	owner(beta, 2);
	board(beta, { idle: { slots: 2, reason: "nothing is ready" } });
	beta.put("checks.json", { results: { [beta.sha]: { status: "ok", at: now } } });
	gamma.put("runs/torn.json", "{");
	delta.put("runs", "not a directory");

	// a tab per repo, its shell cd'd there
	for (const r of [alpha, beta, gamma, delta]) {
		ctl("plugins", "run", "new_tab");
		await until("a new tab's shell", () => ctl("state").focused.prompt);
		ctl("type", JSON.stringify(`cd ${r.dir}`));
		ctl("key", "Enter");
		await until(`a pane in ${r.dir}`, () => ctl("state").focused.cwd === r.dir);
	}
	ctl("resize", "1800", "900"); // the block opens beside, at half the width: room for every column
	ctl("plugins", "run", "plugin.build-loop.loops");
	const block = () => texts(true), shown = () => block().join("\n");
	await until("the four sections", () => ["alpha", "beta", "gamma", "delta"].every((n) => block().includes(n)), 10_000);
	expect(ctl("state").focused.label).toBe("Build loops · 2/5 busy · 1 needs you");
	const s = shown();
	for (const t of [
		"2/3 busy", "main failing · repair fix1", "0/2 busy", "main ✓ ok",
		"wants approval", "evaluator", "a2", "Check the parser", "3m",
		"running", "generator", "a1", "Parse the config", "12m", "$2.25",
		"free", "nothing is ready", "waiting", "a4", "waits for a1: both touch the parser",
		"blocked", "a3", "claim intent left by a crashed loop",
		`Unreadable state: ${gamma.state("runs/torn.json")}`,
	]) expect(s).toContain(t);
	expect(s).toMatch(/ENOTDIR/); // delta's status --json error
	// sessions that need you come first
	expect(s.indexOf("wants approval")).toBeLessThan(s.indexOf("Parse the config"));
	ctl("shot", "sections");

	// each change shows within 5 s, in the block already open
	const within5s = async (what, change, ok) => {
		change();
		const start = Date.now();
		await until(what, ok, 5_000);
		return Date.now() - start;
	};
	const took = {};
	took.sessionStarts = await within5s("beta's new session", () => run(beta, { runId: "b1", id: "b1", title: "Fresh session", start: Date.now() }), () => shown().includes("Fresh session") && shown().includes("1/2 busy"));
	took.sessionFinishes = await within5s("beta's session to go", () => unlinkSync(beta.state("runs/b1.json")), () => !shown().includes("Fresh session") && shown().includes("0/2 busy"));
	took.mainCheckChanges = await within5s("alpha's main to pass", () => alpha.put("checks.json", { results: { [alpha.sha]: { status: "ok", at: Date.now() } } }), () => !shown().includes("main failing") && block().filter((t) => t === "main ✓ ok").length === 2);
	took.loopStops = await within5s("beta's section to go", () => unlinkSync(beta.state("loop.lock/owner.json")), () => !block().includes("beta"));
	took.loopStarts = await within5s("beta's section back", () => owner(beta, 2), () => block().includes("beta") && shown().includes("0/2 busy"));
	took.draining = await within5s("alpha draining", () => board(alpha, { draining: true, alerts: { r2: "approval" } }), () => block().includes("draining"));
	// the broken repos kept their errors while the others updated
	expect(shown()).toContain(`Unreadable state: ${gamma.state("runs/torn.json")}`);
	expect(shown()).toMatch(/ENOTDIR/);
	ctl("shot", "changed");
	if (process.env.TERN_SHOTS) writeFileSync(join(shots, "took.json"), JSON.stringify(took, null, 2));
}, 120_000);
