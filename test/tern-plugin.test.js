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
// directory (the block finds repos by them), and the user's own rc files stay out. The block puts
// $HOME/.bun/bin first on PATH, so test/fake-kata.js there stands in for kata.
//
// TERN_SHOTS=<dir> keeps the shots there (else they go with the temp dir).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { pidAlive } from "../src/core.js";
import { cleanup, exited, fixture, startLoop, waitFor } from "./loop-fixture.js";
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
	// the repos here sit in the system's temp folder, which Add project leaves out (a test run's leftovers)
	TMPDIR: join(tmp, "tmpdir"),
	SHELL: "/bin/zsh",
};
const control = join(tmp, "ctl.sock");
let daemon, serve, fx; // fx: the loop repos the block test made, for the status-line test after it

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
// The first shown text node in the plugin blocks matching ok, and a click at its center.
const node = (ok) => {
	let found = null;
	const walk = (n, keep) => {
		if (found) return;
		if (Array.isArray(n)) n.forEach((c) => walk(c, keep));
		else if (n && typeof n === "object") {
			keep ||= /\bsf-main\b/.test(n.class ?? "");
			if (keep && ok(n)) found = n;
			else walk(n.children, keep);
		}
	};
	walk(ctl("tree").tree, false);
	return found;
};
const click = (n) => ctl("click", String(n.rect[0] + n.rect[2] / 2), String(n.rect[1] + n.rect[3] / 2));

beforeAll(async () => {
	mkdirSync(env.HOME);
	mkdirSync(env.TMPDIR);
	mkdirSync(join(env.HOME, ".bun/bin"), { recursive: true });
	mkdirSync(join(tmp, "ws/crates/plugins/fixtures"), { recursive: true });
	symlinkSync(resolve(import.meta.dir, "fake-kata.js"), join(env.HOME, ".bun/bin/kata"));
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

// Fake loop state in temp repos: each repo's .git/build-loop/ written as the loop writes it.
const gitEnv = { ...env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const repo = (name) => {
	const dir = join(tmp, "repos", name);
	mkdirSync(dir, { recursive: true });
	for (const args of [["init", "-q", "-b", "main"], ["commit", "--allow-empty", "-qm", "init"]]) expect(Bun.spawnSync(["git", ...args], { cwd: dir, env: gitEnv }).exitCode).toBe(0);
	const state = (f) => join(dir, ".git/build-loop", f);
	const put = (f, data) => { mkdirSync(join(state(f), ".."), { recursive: true }); writeFileSync(state(f), typeof data === "string" ? data : JSON.stringify(data)); };
	return { dir, state, put, sha: Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: dir }).stdout.toString().trim() };
};
const owner = (r, slots) => r.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, token: "t", slots });
const board = (r, b) => r.put("loop.lock/board.json", { draining: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: {}, ...b });
const running = (r, rec) => r.put(`runs/${rec.runId}.json`, { role: "generator", state: "running", start: Date.now() - 12 * 60_000, ...rec });
// A shell in a new tab (or what `open` opens), cd'd into dir; returns its pane id.
const shellIn = async (dir, open = ["plugins", "run", "new_tab"]) => {
	ctl(...open);
	await until("a new tab's shell", () => ctl("state").focused.prompt);
	ctl("type", JSON.stringify(`cd ${dir}`));
	ctl("key", "Enter");
	await until(`a pane in ${dir}`, () => ctl("state").focused.cwd === dir);
	return ctl("state").focused.id;
};

// Alpha runs 2 of 3 slots (one wanting approval), a blocked run, a session waiting on another and a
// failing main with its repair issue; beta runs none of 2, its free slots idle because nothing is ready;
// gamma has a torn run record and delta a runs/ that isn't a directory. Each has a pane in it. The open
// block then follows changes to that state.
test("the block shows a section per loop with its slots, sessions, waits and errors, and follows changes", async () => {
	const now = Date.now();
	const [alpha, beta, gamma, delta] = ["alpha", "beta", "gamma", "delta"].map(repo);
	fx = { alpha, beta, gamma };
	owner(alpha, 3);
	board(alpha, { idle: { slots: 1, reason: null }, waits: [{ id: "a4", with: "a1", why: "both touch the parser" }], alerts: { r2: "approval" } });
	running(alpha, { runId: "r1", id: "a1", title: "Parse the config", ompFile: alpha.state("runs/r1.omp.json") });
	alpha.put("runs/r1.omp.json", { id: "s1", file: join(alpha.dir, "s1.jsonl") });
	writeFileSync(join(alpha.dir, "s1.jsonl"), JSON.stringify({ type: "message", message: { role: "assistant", usage: { cost: { total: 2.25 } } } }) + "\n");
	running(alpha, { runId: "r2", id: "a2", role: "evaluator", title: "Check the parser", start: now - 3 * 60_000 });
	running(alpha, { runId: "r3", id: "a3", title: "Old claim", state: "blocked", reason: "claim intent left by a crashed loop" });
	alpha.put("checks.json", { results: { [alpha.sha]: { status: "fail", at: now } }, repair: { sha: alpha.sha, issue: "fix1" } });
	owner(beta, 2);
	board(beta, { idle: { slots: 2, reason: "nothing is ready" } });
	beta.put("checks.json", { results: { [beta.sha]: { status: "ok", at: now } } });
	gamma.put("runs/torn.json", "{");
	delta.put("runs", "not a directory");

	for (const r of [alpha, beta, gamma, delta]) await shellIn(r.dir);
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
	took.sessionStarts = await within5s("beta's new session", () => running(beta, { runId: "b1", id: "b1", title: "Fresh session", start: Date.now() }), () => shown().includes("Fresh session") && shown().includes("1/2 busy"));
	took.sessionFinishes = await within5s("beta's session to go", () => unlinkSync(beta.state("runs/b1.json")), () => !shown().includes("Fresh session") && shown().includes("0/2 busy"));
	took.mainCheckChanges = await within5s("alpha's main to pass", () => alpha.put("checks.json", { results: { [alpha.sha]: { status: "ok", at: Date.now() } } }), () => !shown().includes("main failing") && block().filter((t) => t === "main ✓ ok").length === 2);
	took.loopStops = await within5s("beta's section to go", () => unlinkSync(beta.state("loop.lock/owner.json")), () => !block().includes("beta"));
	took.loopStarts = await within5s("beta's section back", () => owner(beta, 2), () => block().includes("beta") && shown().includes("0/2 busy"));
	took.draining = await within5s("alpha draining", () => board(alpha, { draining: true, alerts: { r2: "approval" } }), () => block().includes("draining"));
	// the broken repos kept their errors while the others updated
	expect(shown()).toContain(`Unreadable state: ${gamma.state("runs/torn.json")}`);
	expect(shown()).toMatch(/ENOTDIR/);
	ctl("shot", "changed");
	// selecting the blocked run shows its reason and the steps to clear it
	click(node((n) => n.text === "claim intent left by a crashed loop"));
	await until("a3's steps", () => shown().includes("4) Release only a claim you have proven is this run's: kata label rm a3 generating"), 5_000);
	expect(shown()).toContain("Nothing is released or deleted for you.");
	expect(shown()).toContain(`5) rm '${alpha.state("runs/r3.json")}'`);
	ctl("shot", "blocked-steps");
	if (process.env.TERN_SHOTS) writeFileSync(join(shots, "took.json"), JSON.stringify(took, null, 2));
}, 120_000);

// Zeta: a running session whose tab lives in another Tern session ("work"), and finished sessions in its
// log, one with an evidence folder and an omp session id. The block above is closed and a new one opened
// beside a shell in zeta: in tern serve, a session made after start-up stops blocks already open from
// polling, and its own panes have no working directory in the pane list.
test("rows act: ↵ and double-click show a running session's tab, e opens evidence, o copies omp --resume; the dock lists finished sessions; merges and needs-human toast once", async () => {
	const zeta = repo("zeta"), now = Date.now();
	owner(zeta, 1);
	board(zeta, {});
	const ended = (ago) => new Date(now - ago * 60_000).toISOString();
	const logged = (rec) => JSON.stringify({ role: "generator", start: ended(90), exit: 0, status: "open", labels: [], landed: false, notes: [], omp: null, ...rec }) + "\n";
	zeta.put("log.jsonl", [
		logged({ runId: "f0", id: "z8", title: "Older", end: ended(40), labels: ["needs-work"], handoff: { commit: "d".repeat(40), acceptance: { closed: 1, total: 2 } } }),
		logged({ runId: "f1", id: "z0", title: "Merged", role: "evaluator", end: ended(20), status: "closed", landed: true, handoff: { commit: "0123456789abcdef".repeat(2) + "01234567", acceptance: { closed: 2, total: 3 } }, omp: { session: "sess-z0", cost: 1.25 } }),
	].join(""));
	mkdirSync(join(zeta.dir, ".evidence/z0"), { recursive: true });
	writeFileSync(join(zeta.dir, ".evidence/z0/report.txt"), "ok\n");
	const pane = await shellIn(zeta.dir, ["session", "new", "work"]);
	running(zeta, { runId: "z1", id: "z1", title: "Zeta at work", tab: String(pane) });
	ctl("session", "switch", "Default");
	ctl("focus", "right");
	expect(ctl("state").focused.label).toStartWith("Build loops");
	ctl("close");
	await shellIn(zeta.dir, ["state"]);
	ctl("plugins", "run", "plugin.build-loop.loops");

	const block = () => texts(true), shown = () => block().join("\n");
	await until("zeta's session and the dock", () => shown().includes("Zeta at work") && block().includes("z0"), 10_000);
	const s = shown();
	for (const t of ["Recent sessions", "20m ago", "evaluator", "closed", "2/3", "01234567", "$1.25", "40m ago", "sent back", "1/2"]) expect(s).toContain(t);
	expect(s.indexOf("z0")).toBeLessThan(s.indexOf("z8")); // newest first
	ctl("shot", "dock");

	// Clicks go to a text's center in the block; toasts are read from the window's toast.
	const at = (text) => {
		let rect;
		const walk = (n, keep) => {
			if (Array.isArray(n)) n.forEach((c) => walk(c, keep));
			else if (n && typeof n === "object") {
				keep ||= /\bsf-main\b/.test(n.class ?? "");
				if (keep && n.text === text) rect ??= n.rect;
				walk(n.children, keep);
			}
		};
		walk(ctl("tree").tree, false);
		if (!rect) throw new Error(`no "${text}" in the block`);
		return [String(rect[0] + rect[2] / 2), String(rect[1] + rect[3] / 2)];
	};
	const toast = () => {
		const out = [];
		const walk = (n, keep) => {
			if (Array.isArray(n)) n.forEach((c) => walk(c, keep));
			else if (n && typeof n === "object") {
				keep ||= /\btoast\b/.test(n.class ?? "");
				if (keep && n.text) out.push(n.text);
				walk(n.children, keep);
			}
		};
		walk(ctl("tree").tree, false);
		return out.join(" | ");
	};
	const shows = (pane) => { const st = ctl("state"); return st.focused.id === pane && st.sessions.find((x) => x.current).name === "work"; };
	const backHome = async () => { ctl("session", "switch", "Default"); await until("the block again", () => block().includes("z0")); };

	ctl("click", ...at("Zeta at work"));
	ctl("key", "Enter");
	await until("↵ to show z1's tab in the work session", () => shows(pane), 5_000);
	await backHome();
	ctl("dblclick", ...at("Zeta at work"));
	await until("a double-click to show z1's tab in the work session", () => shows(pane), 5_000);
	await backHome();

	ctl("click", ...at("Zeta at work"));
	ctl("key", "e");
	await until("e on a row with no evidence to say so", () => toast().includes("z1 has no evidence folder"), 5_000);
	ctl("key", "o");
	await until("o on a row with no omp session to say so", () => toast().includes("z1's omp session isn't known"), 5_000);
	ctl("click", ...at("z0"));
	ctl("key", "o");
	await until("o to copy z0's resume command", () => toast() === "Copied omp --resume sess-z0", 5_000);
	ctl("key", "e");
	await until("e to open z0's evidence folder", () => texts().includes("report"), 5_000); // report.txt, its extension apart
	ctl("shot", "evidence");

	// Toasts other than the copy toast that show while waiting 8 s (four polls), polling the window.
	const noticesWithin8s = async () => {
		const seen = [];
		for (const end = Date.now() + 8_000; Date.now() < end; await Bun.sleep(150)) {
			const t = toast();
			if (t && !t.startsWith("Copied") && t !== seen.at(-1)) seen.push(t);
		}
		return seen;
	};
	// A toast replaces the one showing, so a copy toast in between makes a repeat of the same text show.
	const copyToast = async () => {
		ctl("click", ...at("z0"));
		ctl("key", "o");
		await until("the copy toast", () => toast().startsWith("Copied"), 5_000);
	};
	// Each event toasts once, naming the project and the issue; later polls don't repeat it.
	const toastsOnce = async (what, change, text) => {
		await copyToast();
		change();
		await until(what, () => toast() === text, 5_000);
		ctl("shot", what.replaceAll(" ", "-"));
		await copyToast();
		expect(await noticesWithin8s()).toEqual([]);
	};
	await toastsOnce("merge toast", () => zeta.put("log.jsonl", readFileSync(zeta.state("log.jsonl"), "utf8") + logged({ runId: "f2", id: "z1", title: "Zeta at work", role: "evaluator", end: new Date().toISOString(), status: "closed", landed: true, handoff: { commit: "e".repeat(40), acceptance: { closed: 1, total: 1 } } })),
		"zeta: z1 reached main | Zeta at work");
	await toastsOnce("needs-human toast", () => board(zeta, { waitingOnYou: [{ id: "z5", title: "Pick a name", why: "which product name?" }] }),
		"zeta: z5 needs you | which product name?");

	// Feed selects zeta and shows its feed newest first; a new entry shows within 5 s; an alert toasts once,
	// naming the project, and stays in the feed.
	const entry = (ago, level, issue, text) => JSON.stringify({ time: new Date(Date.now() - ago * 60_000).toISOString(), level, issue, text }) + "\n";
	zeta.put("feed.jsonl", entry(9, "info", "z1", "launched generator z1") + entry(4, "warn", null, "main isn't verified yet"));
	// zeta's card is the last section (by name), so its Feed button is the last one
	const lastFeed = () => {
		const feeds = [];
		const walk = (n, keep) => {
			if (Array.isArray(n)) n.forEach((c) => walk(c, keep));
			else if (n && typeof n === "object") {
				keep ||= /\bsf-main\b/.test(n.class ?? "");
				if (keep && n.text === "Feed") feeds.push(n);
				walk(n.children, keep);
			}
		};
		walk(ctl("tree").tree, false);
		return feeds.at(-1);
	};
	click(lastFeed());
	await until("zeta's feed", () => shown().includes("main isn't verified yet"), 5_000);
	expect(shown().indexOf("main isn't verified yet")).toBeLessThan(shown().indexOf("launched generator z1"));
	const fed = Date.now();
	zeta.put("feed.jsonl", readFileSync(zeta.state("feed.jsonl"), "utf8") + entry(0, "info", "z1", "z1 finalized"));
	await until("the new feed entry", () => shown().includes("z1 finalized"), 5_000);
	if (process.env.TERN_SHOTS) writeFileSync(join(shots, "feed-took.json"), JSON.stringify({ newEntry: Date.now() - fed }));
	ctl("shot", "feed");
	ctl("click", ...at("Hide feed")); // the open feed pushes the dock's rows, which copyToast clicks, off screen
	await until("zeta's feed to close", () => !shown().includes("z1 finalized"), 5_000);
	await toastsOnce("alert toast", () => zeta.put("feed.jsonl", readFileSync(zeta.state("feed.jsonl"), "utf8") + entry(0, "alert", "z1", "z1 (Zeta at work) hasn't changed for 20 min: it looks stuck.")),
		"zeta: z1 (Zeta at work) hasn't changed for 20 min: it looks stuck.");
	click(lastFeed());
	await until("the alert in zeta's feed", () => shown().includes("z1 (Zeta at work) hasn't changed for 20 min: it looks stuck."), 5_000);
	ctl("shot", "feed-alert");
	ctl("click", ...at("Hide feed"));
	await until("zeta's feed to close again", () => !shown().includes("z1 finalized"), 5_000);

	// Reopening the block repeats nothing.
	await copyToast();
	ctl("close");
	ctl("plugins", "run", "plugin.build-loop.loops");
	await until("the reopened block", () => block().includes("z0"), 10_000);
	expect(await noticesWithin8s()).toEqual([]);
}, 120_000);

// epsilon's loop (a shell standing in for it, which logs each SIGUSR2) has two issues waiting on you. The
// block lists them; a reply typed into it goes out as yours and the issue leaves the list; a reply whose
// label removal fails shows the error, keeps the draft, and sending it again posts nothing twice.
test("the block lists what's waiting on you and sends your reply; a failed reply keeps it for a retry", async () => {
	const eps = repo("epsilon"), now = Date.now();
	const woke = join(eps.dir, "woke.log");
	const fakeLoop = Bun.spawn(["sh", "-c", `trap 'echo usr2 >> "$0"' USR2; while :; do sleep 0.1; done`, woke]);
	try {
		eps.put("loop.lock/owner.json", { pid: fakeLoop.pid, protocol: 2, token: "t", slots: 1 });
		const asked = (id, body, mins, created) => ({ short_id: id, title: `Name the ${id} thing`, status: "open", labels: ["needs-human"], created_at: created, metadata: {}, comments: [{ author: "evaluator", body, created_at: new Date(now - mins * 60_000).toISOString() }] });
		const kataFile = join(eps.dir, "fake-kata.json"), kataLog = join(eps.dir, "fake-kata.log");
		writeFileSync(kataFile, JSON.stringify({ issues: { h1: asked("h1", "Which name should the parser use?", 7, "2026-01-01T00:00:00Z"), h2: asked("h2", "Keep the old flag?", 3, "2026-01-02T00:00:00Z") } }));
		const kata = () => JSON.parse(readFileSync(kataFile, "utf8")).issues;
		const calls = (re) => (existsSync(kataLog) ? readFileSync(kataLog, "utf8").split("\n").filter((l) => re.test(l)).length : 0);
		await shellIn(eps.dir);
		ctl("plugins", "run", "plugin.build-loop.loops");
		const block = () => texts(true), shown = () => block().join("\n");
		await until("epsilon's waiting issues", () => block().includes("Which name should the parser use?"), 10_000);
		expect(ctl("state").focused.label).toContain("2 waiting on you");
		for (const t of ["Waiting on you", "2 waiting on you", "h1", "Name the h1 thing", "evaluator · 7m ago", "h2", "Keep the old flag?", "evaluator · 3m ago"]) expect(shown()).toContain(t);
		ctl("shot", "waiting");

		const row = (id) => node((n) => /\bsf-tbl-c\b/.test(n.class ?? "") && n.text === id);
		const draft = () => { const n = node((x) => /\bsf-ed-text\b/.test(x.class ?? "")); return n ? n.text ?? "" : null; };
		// selecting h1 opens its reply field; an empty reply sends nothing
		click(row("h1"));
		await until("h1's reply field", () => draft() === "");
		expect(shown()).toContain("Reply to h1");
		ctl("key", "Meta+Enter");
		await Bun.sleep(1_000);
		expect(calls(/^(comment|label)/)).toBe(0);
		ctl("type", '"Use the short name"');
		await until("the typed draft", () => draft() === "Use the short name");
		ctl("shot", "reply");
		click(node((n) => /\bsf-btn-label\b/.test(n.class ?? "") && n.text === "Send"));
		let start = Date.now();
		await until("h1 to leave the list", () => !block().includes("Name the h1 thing"), 5_000);
		const took = { replyLeavesList: Date.now() - start };
		expect(kata().h1.comments.at(-1)).toMatchObject({ author: "human", body: "Use the short name" });
		expect(kata().h1.labels).toEqual([]);
		expect(existsSync(eps.state("replied/h1"))).toBe(true); // the loop clears its counters from this
		await until("the loop woken", () => existsSync(woke) && readFileSync(woke, "utf8").includes("usr2"));
		// a poll since the reply turns the title to one; under load that can take well past the 2 s poll
		await until("the title to count one", () => ctl("state").focused.label.includes("1 waiting on you"));
		expect(block()).not.toContain("Name the h1 thing"); // and that poll left it gone

		// the label removal fails: the error shows and the draft stays; sending again posts nothing twice
		writeFileSync(join(eps.dir, "fail-label-rm"), "");
		click(row("h2"));
		await until("h2's reply field", () => draft() === "");
		ctl("type", '"Drop it"');
		await until("the typed draft", () => draft() === "Drop it");
		ctl("key", "Meta+Enter");
		await until("the failure", () => shown().includes("removing needs-human failed"), 10_000);
		expect(shown()).toContain("kata: label rm failed");
		expect(draft()).toBe("Drop it");
		expect(block()).toContain("Name the h2 thing");
		ctl("shot", "failed");
		unlinkSync(join(eps.dir, "fail-label-rm"));
		ctl("key", "Meta+Enter");
		start = Date.now();
		await until("h2 to leave the list", () => !block().includes("Name the h2 thing"), 5_000);
		took.retryLeavesList = Date.now() - start;
		expect(calls(/^comment h2 /)).toBe(1);
		expect(kata().h2.comments.filter((c) => c.author === "human").map((c) => c.body)).toEqual(["Drop it"]);
		expect(kata().h2.labels).toEqual([]);
		await until("the waiting count gone", () => !ctl("state").focused.label.includes("waiting on you"));
		ctl("shot", "answered");
		if (process.env.TERN_SHOTS) writeFileSync(join(shots, "reply-took.json"), JSON.stringify(took, null, 2));
	} finally {
		fakeLoop.kill();
	}
}, 120_000);

// The status line, for the focused pane: alpha's loop wherever its repo or a worktree of it is (one inside
// its folder and one beside it), beta's in beta; nothing in gamma (no loop) or a folder outside any repo.
// It follows the loop's state, with no block needed.
//
// The formatter answers from what the host last set; the window's 2 s timer redraws it when that changes.
// `tern serve` runs the window's timers only while something draws, so each check here retypes the cd
// until it holds (a finished command is a new input to the formatter): at most 5 s, the host's poll and
// the tower run included.
test("panes in a looped repo or its worktrees show that loop in the status line; others show nothing from the plugin", async () => {
	const { alpha, beta, gamma } = fx;
	for (const [name, path] of [["w1", join(alpha.dir, ".worktrees/w1")], ["w2", join(tmp, "alpha-w2")]])
		expect(Bun.spawnSync(["git", "worktree", "add", "-q", "-b", name, path], { cwd: alpha.dir, env: gitEnv }).exitCode).toBe(0);
	const outside = join(tmp, "outside");
	mkdirSync(outside);
	ctl("plugins", "run", "new_tab");
	await until("a new tab's shell", () => ctl("state").focused.prompt);
	if (!ctl("state").status_bar) ctl("plugins", "run", "status_bar");
	expect(ctl("state").status_bar).toBe(true);
	const line = () => {
		const out = [];
		const walk = (n, keep) => {
			if (Array.isArray(n)) n.forEach((c) => walk(c, keep));
			else if (n && typeof n === "object") {
				keep ||= /\bsl-plugins\b/.test(n.class ?? "");
				if (n.text && keep) out.push(n.text);
				walk(n.children, keep);
			}
		};
		walk(ctl("tree").tree, false);
		return out.join(" | ");
	};
	const shows = async (dir, want) => {
		const end = Date.now() + 5_000;
		do {
			ctl("type", JSON.stringify(`cd ${dir}`));
			ctl("key", "Enter");
			await Bun.sleep(400);
			if (ctl("state").focused.cwd === dir && line() === want) return;
		} while (Date.now() < end);
		throw new Error(`the status line in ${dir} reads "${line()}", not "${want}"`);
	};
	const alphaLine = "alpha 2/3 busy | main ✓ ok | 1 needs you";
	await shows(alpha.dir, alphaLine);
	await shows(outside, "");
	await shows(join(alpha.dir, ".worktrees/w1"), alphaLine);
	await shows(gamma.dir, "");
	await shows(join(tmp, "alpha-w2"), alphaLine);
	await shows(beta.dir, "beta 0/2 busy | main ✓ ok | none need you");
	ctl("shot", "status-line");
	running(beta, { runId: "b2", id: "b2", title: "Another", start: Date.now() });
	await shows(beta.dir, "beta 1/2 busy | main ✓ ok | none need you");
}, 60_000);

// Real loops (test/loop-fixture.js: the real bin/build-loop with fake kata, tern and omp) in "aardvark" and
// "aardvark2", named to sort first so their sections' buttons are the first the block shows, each with a
// shell in it. The block's controls drive them as `build-loop --pause/--resume/--stop [--now]` would.
test("Pause and Resume hold and free a loop's admission; Stop and Stop now ask first, then drain or exit it", async () => {
	const block = () => texts(true);
	const button = (label) => node((n) => /\bsf-btn-label\b/.test(n.class ?? "") && n.text === label);
	const row = (id) => node((n) => /\bsf-tbl-c\b/.test(n.class ?? "") && n.text === id);
	// what one section shows: from its heading to the next card's (this file's repos and the dock)
	const heads = ["aardvark", "aardvark2", "alpha", "beta", "gamma", "delta", "epsilon", "zeta", "Recent sessions"];
	const section = (name) => {
		const b = block(), at = b.indexOf(name);
		if (at < 0) return [];
		const end = b.findIndex((t, i) => i > at && heads.includes(t));
		return b.slice(at, end < 0 ? b.length : end);
	};
	const took = {};
	const lf = fixture({}, { name: "aardvark" }), lf2 = fixture({}, { name: "aardvark2" });
	const launches = (fx) => fx.lines("tern.log").filter((l) => /^tern run /.test(l)).map((l) => /build-loop-next (\w+ \w+)/.exec(l)[1]);
	const kata = (fx, change) => { const s = JSON.parse(readFileSync(fx.f("kata.json"), "utf8")); change(s); writeFileSync(fx.f("kata.json"), JSON.stringify(s)); };
	try {
		const loop = startLoop(lf, ["--slots", "2"]);
		await waitFor(lf, "g1 to start", () => existsSync(lf.f("omp-g1.started")));
		await shellIn(lf.repo);
		ctl("plugins", "run", "plugin.build-loop.loops");
		const A = () => section("aardvark"), B = () => section("aardvark2");
		await until("aardvark's controls", () => A().includes("Pause") && A().includes("Stop now"), 10_000);
		ctl("shot", "controls");

		// Pause: the section says paused and the loop launches nothing: not g1's evaluator, not the ready g2
		click(button("Pause"));
		await until("aardvark paused", () => A().includes("paused") && A().includes("Resume"), 5_000);
		expect(existsSync(join(lf.repo, ".git/build-loop/paused"))).toBe(true);
		kata(lf, (s) => { s.issues.g2 = { short_id: "g2", title: "Issue two", status: "open", labels: [], owner: null, priority: 1, created_at: "2026-01-02T00:00:00Z", metadata: {} }; });
		lf.release();
		await waitFor(lf, "g1 to be finalized", () => lf.jsonl().length === 1);
		unlinkSync(lf.f("release-g1")); // g1's evaluator, once launched, waits
		await Bun.sleep(3_000);
		expect(launches(lf)).toEqual(["generator g1"]);
		expect(A()).toContain("paused");
		ctl("shot", "paused");

		// Resume: the loop launches again and the section stops saying paused
		let start = Date.now();
		click(button("Resume"));
		await until("aardvark resumed", () => !A().includes("paused") && A().includes("Pause") && launches(lf).length === 3, 10_000);
		took.resumeLaunches = Date.now() - start;
		expect(launches(lf).slice(1).sort()).toEqual(["evaluator g1", "generator g2"]);
		await until("both sessions shown", () => A().includes("2/2 busy"), 5_000);

		// Stop asks first, naming the sessions that finish first; Cancel changes nothing
		click(button("Stop"));
		const asks = () => block().find((t) => t.startsWith("Stop aardvark's loop?"));
		await until("Stop's question", () => asks(), 5_000);
		for (const t of ["g1 (evaluator)", "g2 (generator)", "finish first", "then exits"]) expect(asks()).toContain(t);
		ctl("shot", "stop-asks");
		click(button("Cancel"));
		await until("the question gone", () => !asks(), 5_000);
		await Bun.sleep(2_500);
		expect(A()).not.toContain("draining");
		expect(loop.p.exitCode).toBeNull();
		expect(existsSync(lf.f("omp-g2.started"))).toBe(true);

		// s on a selected row asks the same; ↵ confirms: the section says draining until the loop exits,
		// then shows the project as stopped
		click(row("g2"));
		ctl("type", '"s"');
		await until("Stop's question again", () => asks(), 5_000);
		ctl("key", "Enter");
		await until("aardvark draining", () => A().includes("draining"), 5_000);
		ctl("shot", "draining");
		await Bun.sleep(2_500);
		expect(loop.p.exitCode).toBeNull(); // its sessions finish first
		expect(A()).toContain("draining");
		lf.release("g1");
		lf.release("g2");
		expect(await exited(lf, loop, "the drained loop to exit")).toBe(0);
		await until("aardvark shown as stopped", () => !A().includes("draining") && A().includes("loop stopped"), 5_000);
		expect(A()).not.toContain("Stop now");
		ctl("shot", "stopped");

		// Stop now asks, saying the sessions keep running without a loop; then the loop exits within 5 s
		// and its session shows as running with no loop until a loop starts again
		const loop2 = startLoop(lf2);
		await waitFor(lf2, "aardvark2's g1 to start", () => existsSync(lf2.f("omp-g1.started")));
		await shellIn(lf2.repo);
		ctl("plugins", "run", "plugin.build-loop.loops");
		await until("aardvark2's controls", () => B().includes("Stop now"), 10_000);
		click(button("Stop now"));
		const asksNow = () => block().find((t) => t.startsWith("Stop aardvark2's loop now?"));
		await until("Stop now's question", () => asksNow(), 5_000);
		for (const t of ["g1 (generator)", "keeps running without a loop until a loop is started again"]) expect(asksNow()).toContain(t);
		ctl("shot", "stop-now-asks");
		ctl("key", "Escape");
		await until("the question gone", () => !asksNow(), 5_000);
		click(row("g1"));
		ctl("type", '"S"');
		await until("Stop now's question again", () => asksNow(), 5_000);
		start = Date.now();
		click(button("Yes, stop now"));
		expect(await exited(lf2, loop2, "the loop to exit now", 5_000)).toBe(0);
		took.stopNowExits = Date.now() - start;
		await until("aardvark2's session running without a loop", () => B().includes("1 running without a loop") && B().includes("loop stopped") && B().includes("running"), 5_000);
		expect(pidAlive(Number(readFileSync(lf2.f("omp-g1.started"), "utf8").split(" ")[0]))).toBe(true);
		ctl("shot", "stopped-now");
		const loop3 = startLoop(lf2);
		await until("a new loop adopting it", () => !B().includes("1 running without a loop") && B().includes("1/1 busy") && B().includes("Pause"), 10_000);
		loop3.send("q\n");
		lf2.release();
		expect(await exited(lf2, loop3, "the new loop to exit")).toBe(0);
		if (process.env.TERN_SHOTS) writeFileSync(join(shots, "controls-took.json"), JSON.stringify(took, null, 2));
	} finally {
		cleanup();
	}
}, 180_000);
// The projects the block lists (its tern.kv). Buttons are found by label, in the card headed by a
// project's name when one is given; the open blocks pile up, and any of them acts on the same list.
const has = (n, ok) => (Array.isArray(n) ? n.some((c) => has(c, ok)) : Boolean(n && typeof n === "object" && (ok(n) || has(n.children, ok))));
const isButton = (label) => (n) => /\bsf-btn-label\b/.test(n.class ?? "") && n.text === label;
const cardOf = (name) => node((n) => /\bsf-card\b/.test(n.class ?? "") && has(n.children, (h) => /\bsf-card-head\b/.test(h.class ?? "") && has(h, (t) => t.text === name)));
const button = (label, card = null) => {
	let found = null;
	has(card === null ? node(isButton(label)) : cardOf(card), (n) => isButton(label)(n) && (found = n));
	return found;
};
// Every text in the card headed `name`, joined.
const cardText = (name) => {
	const out = [];
	has(cardOf(name), (n) => { if (n.text) out.push(n.text); return false; });
	return out.join("\n");
};
const press = (label, card = null) => click(button(label, card));
const block = () => texts(true), shown = () => block().join("\n");
// The picker's rows: each one's label and detail.
const picker = () => {
	const out = [];
	has(ctl("tree").tree, (n) => { if (/\bck-(label|sub)\b/.test(n.class ?? "") && n.text) out.push(n.text); return false; });
	return out;
};
// Add project, then the picker's row matching `typed` (Enter takes the first match). A block just opened
// draws before its first poll, whose cards then push Add project down: the click waits for it to stay put
// a poll long, or it lands where the button was.
const pick = async (typed) => {
	let at = null, since = 0;
	await until("Add project in place", () => {
		const r = JSON.stringify(button("Add project")?.rect);
		if (r !== at) [at, since] = [r, Date.now()];
		return r !== undefined && Date.now() - since >= 2_200;
	}, 10_000);
	press("Add project");
	await until("the picker", () => texts().includes("Other folder…"), 10_000);
	ctl("type", JSON.stringify(typed));
	ctl("key", "Enter");
};
const addTyped = async (dir) => {
	await pick("Other folder");
	await until("the path prompt", () => JSON.stringify(ctl("tree")).includes("Full path of the project's checkout"), 5_000);
	ctl("type", JSON.stringify(dir));
	ctl("key", "Enter");
};
const listed = (name) => button("Remove", name) !== null;
const restartTern = async () => {
	ctl("quit");
	await serve.exited;
	serve = Bun.spawn(["tern", "serve", "--control", control, "--out", shots], { env, cwd: ws, stdout: "ignore", stderr: "ignore" });
	await until("tern serve again", () => run(["tern", "ctl", "--control", control, "state"]).code === 0);
	ctl("plugins", "fixtures");
};

// omega and sigma are kata projects with checkouts here; omega's aliases also name its worktree and a temp
// folder that's gone. rho is no kata project's: its path is typed.
test("Add project offers this machine's kata checkouts and takes a typed path; added projects show stopped and stay listed after Tern restarts", async () => {
	const [omega, sigma, rho] = ["omega", "sigma", "rho"].map(repo);
	for (const r of [omega, sigma, rho]) writeFileSync(join(r.dir, ".build-loop.json"), "{}\n");
	expect(Bun.spawnSync(["git", "worktree", "add", "-q", join(omega.dir, ".worktrees/w"), "-b", "w"], { cwd: omega.dir, env: gitEnv }).exitCode).toBe(0);
	writeFileSync(join(env.HOME, "fake-kata-projects.json"), JSON.stringify({
		omega: [omega.dir, join(omega.dir, ".worktrees/w"), join(env.TMPDIR, "bl-smoke-gone/repo")],
		sigma: [sigma.dir],
	}));
	await restartTern(); // a fresh window: the blocks the tests above opened would hide this one's buttons
	ctl("plugins", "run", "plugin.build-loop.loops");
	await until("the Add project button", () => button("Add project"), 10_000);
	press("Add project");
	await until("the picker", () => texts().includes("Other folder…"), 10_000);
	const offered = picker().join("\n");
	for (const t of ["omega", `omega · ${omega.dir}`, "sigma", `sigma · ${sigma.dir}`, "Other folder…"]) expect(offered).toContain(t);
	expect(texts()).toContain("kata projects");
	expect(offered).not.toContain(".worktrees/w");
	expect(offered).not.toContain("bl-smoke-gone");
	expect(offered).not.toContain("rho");
	ctl("shot", "add-picker");
	ctl("type", '"sigma"');
	ctl("key", "Enter");
	await until("sigma listed", () => listed("sigma"), 10_000);
	await addTyped(rho.dir);
	await until("rho listed", () => listed("rho"), 10_000);
	expect(shown()).toContain("loop stopped");
	ctl("shot", "added");
	// omega's checkout is offered until it's listed; listed ones aren't offered again
	press("Add project");
	await until("the picker", () => texts().includes("Other folder…"), 10_000);
	expect(picker()).toContain("omega");
	expect(picker()).not.toContain("sigma");
	ctl("key", "Escape");

	await restartTern();
	ctl("plugins", "run", "plugin.build-loop.loops");
	await until("sigma and rho after the restart", () => listed("sigma") && listed("rho"), 10_000);
	expect(listed("omega")).toBe(false);
	ctl("shot", "after-restart");
}, 120_000);

// kappa's loop was started by hand (owner.json names this test's pid) in a repo the block doesn't list.
test("a loop found running in an unlisted project offers Add; once added it stays listed after its loop stops", async () => {
	const kappa = repo("kappa");
	writeFileSync(join(kappa.dir, ".build-loop.json"), "{}\n");
	owner(kappa, 2);
	board(kappa, {});
	await shellIn(kappa.dir);
	ctl("plugins", "run", "plugin.build-loop.loops");
	await until("kappa's section with Add", () => button("Add", "kappa"), 10_000);
	expect(listed("kappa")).toBe(false);
	ctl("shot", "found-running");
	press("Add", "kappa");
	await until("kappa listed", () => listed("kappa") && !button("Add", "kappa"), 10_000);
	unlinkSync(kappa.state("loop.lock/owner.json"));
	await until("kappa stopped, still listed", () => listed("kappa") && cardText("kappa").includes("loop stopped") && !cardText("kappa").includes("busy"), 10_000);
	ctl("shot", "added-then-stopped");
	owner(kappa, 2); // running again, for Remove below
}, 120_000);

// lambda has scripts/check and mu doesn't; neither has .build-loop.json. mu's init fails (kata refuses).
test("Set up asks for the check, runs build-loop init with it, lists what init wrote and says to commit it; a failing init shows its error", async () => {
	const lambda = repo("lambda"), mu = repo("mu");
	mkdirSync(join(lambda.dir, "scripts"));
	writeFileSync(join(lambda.dir, "scripts/check"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
	await addTyped(lambda.dir);
	await until("lambda listed", () => listed("lambda"), 10_000);
	await addTyped(mu.dir);
	await until("mu listed, not set up", () => listed("mu") && button("Set up", "mu") && button("Set up", "lambda"), 10_000);
	expect(cardText("mu")).toContain("not set up");
	ctl("shot", "not-set-up");

	press("Set up", "lambda");
	await until("the check prompt", () => JSON.stringify(ctl("tree")).includes("Check command for lambda"), 5_000);
	ctl("shot", "check-prompt");
	ctl("key", "Enter"); // the suggestion, scripts/check, as it stands
	await until("what init wrote", () => cardText("lambda").includes("build-loop init wrote:"), 30_000);
	for (const t of [".build-loop.json", ".kata.toml", "Commit them on a branch and merge it to main ", "(README › Set up a project)"]) expect(cardText("lambda")).toContain(t);
	expect(JSON.parse(readFileSync(join(lambda.dir, ".build-loop.json"), "utf8")).check).toBe("scripts/check");
	expect(Bun.spawnSync(["git", "log", "--oneline"], { cwd: lambda.dir }).stdout.toString().trim().split("\n")).toHaveLength(1); // nothing committed
	await until("lambda set up", () => !button("Set up", "lambda"), 5_000);
	ctl("shot", "set-up");

	writeFileSync(join(env.HOME, "fail-kata-init"), "");
	press("Set up", "mu");
	await until("the check prompt", () => JSON.stringify(ctl("tree")).includes("Check command for mu"), 5_000);
	ctl("type", '"make check"');
	ctl("key", "Enter");
	await until("init's error", () => cardText("mu").includes("kata init failed: kata: init refused: no daemon"), 30_000);
	expect(cardText("mu")).toContain("build-loop init failed");
	expect(existsSync(join(mu.dir, ".build-loop.json"))).toBe(false);
	expect(button("Set up", "mu")).not.toBe(null);
	ctl("shot", "set-up-failed");
	unlinkSync(join(env.HOME, "fail-kata-init"));
}, 120_000);

// sigma (stopped) and kappa (its loop running) are listed from the tests above.
test("Remove forgets the project and leaves its checkout, kata project and running loop alone", async () => {
	const sigma = join(tmp, "repos/sigma"), kappa = join(tmp, "repos/kappa");
	const status = (dir) => Bun.spawnSync(["git", "status", "--porcelain", "--untracked-files=all"], { cwd: dir }).stdout.toString();
	const kataProjects = readFileSync(join(env.HOME, "fake-kata-projects.json"), "utf8");
	const before = { sigma: status(sigma), kappa: status(kappa), owner: readFileSync(join(kappa, ".git/build-loop/loop.lock/owner.json"), "utf8") };
	await until("both listed", () => listed("sigma") && listed("kappa"), 10_000);
	press("Remove", "sigma");
	await until("sigma gone", () => !block().includes("sigma"), 10_000);
	press("Remove", "kappa");
	await until("kappa found running again, with Add", () => button("Add", "kappa") && !listed("kappa"), 10_000);
	expect(cardText("kappa")).toContain("0/2 busy");
	ctl("shot", "removed");
	expect({ sigma: status(sigma), kappa: status(kappa), owner: readFileSync(join(kappa, ".git/build-loop/loop.lock/owner.json"), "utf8") }).toEqual(before);
	expect(readFileSync(join(env.HOME, "fake-kata-projects.json"), "utf8")).toBe(kataProjects);
	await Bun.sleep(2_500); // a poll later, sigma is still gone
	expect(block()).not.toContain("sigma");
}, 120_000);

// Start runs the real bin/build-loop in the tab it opens, from its shell. tern serve's shells start with the
// login environment (the real HOME) and, with no daemon behind them, no TERN_PANE. So a second fixture
// plugin's spawn hook gives each new shell this test's HOME and a TERN_PANE of its own, and $HOME/.zshrc puts
// loopbin first on PATH: a fake `tern` that answers `inspect` with one session holding that pane (all the
// loop asks Tern while nothing launches), fake omp (its model probe fails bad/* selectors), osascript and
// caffeinate, and the fake kata. Each project's issues are fake-kata.json in its checkout.
const loopShells = () => {
	const bin = join(env.HOME, "loopbin"), hook = join(tmp, "ws/crates/plugins/fixtures/loop-shell");
	if (existsSync(bin)) return;
	mkdirSync(bin);
	const put = (name, text) => writeFileSync(join(bin, name), text, { mode: 0o755 });
	put("tern", `#!/bin/sh\n[ "$1" = inspect ] && printf '{"sessions":[{"id":1,"tabs":[{"blocks":[{"id":%s,"exited":null}]}]}]}\\n' "$TERN_PANE"\nexit 0\n`);
	put("omp", `#!/bin/sh\nprev=; for a; do [ "$prev" = --model ] && model=$a; prev=$a; done\ncase $model in bad/*) printf 'Model "%s" not found\\n' "$model" >&2; exit 1;; esac\necho OK\n`);
	for (const name of ["osascript", "caffeinate"]) put(name, "#!/bin/sh\nexit 0\n");
	symlinkSync(resolve(import.meta.dir, "fake-kata.js"), join(bin, "kata"));
	// bun runs bin/build-loop, jq next-issue: where they are here, as the user's own rc files would say
	const tools = [process.execPath, Bun.which("jq")].map((p) => resolve(p, "..")).join(":");
	writeFileSync(join(env.HOME, ".zshrc"), `export PATH="$HOME/loopbin:${tools}:$PATH"\n`);
	mkdirSync(hook);
	writeFileSync(join(hook, "plugin.toml"), `schema = 1\nid = "loop-shell"\nname = "Loop shells"\nversion = "0.1.0"\ndescription = "build-loop's plugin test: shells for the loops Start runs"\nhost = "host.luau"\n`);
	writeFileSync(join(hook, "host.luau"), `local n = 0\ntern.on("spawn", function(spec)\n\tn += 1\n\tspec.env.HOME = ${JSON.stringify(env.HOME)}\n\tspec.env.TERN_PANE = tostring(9000 + n)\n\treturn spec\nend)\n`);
	ctl("plugins", "fixtures");
};
// A set-up project: .build-loop.json committed (with `extra`), its fake issues beside it.
const project = (name, extra = {}, issues = {}) => {
	const r = repo(name);
	writeFileSync(join(r.dir, ".build-loop.json"), JSON.stringify({ check: "true", ...extra }));
	writeFileSync(join(r.dir, ".git/info/exclude"), "fake-kata.*\n");
	writeFileSync(join(r.dir, "fake-kata.json"), JSON.stringify({ issues }));
	for (const args of [["add", ".build-loop.json"], ["commit", "-qm", "set up"]]) expect(Bun.spawnSync(["git", ...args], { cwd: r.dir, env: gitEnv }).exitCode).toBe(0);
	return r;
};
const stopLoop = (dir) => Bun.spawnSync(["bun", resolve(import.meta.dir, "../bin/build-loop"), "--stop"], { cwd: dir, env: gitEnv });
const slotsShown = (name) => (cardText(name).match(/With (\d+) slots/) ?? [])[1];
// The panel's own count (the text between − and +), and whether the preview shows that count, settled.
const counter = (name) => Number((cardText(name).match(/\n−\n(\d+)\n\+\n/) ?? [])[1]);
const settled = (name, n) => counter(name) === n && slotsShown(name) === String(n) && !/Updating…|Working out/.test(cardText(name));
// Opens Start's panel on `name` (unless open) and sets its slot count with − and +, waiting for each preview.
const startPanel = async (name, slots) => {
	const seen = async (what, ok) => {
		try { await until(what, ok, 30_000); } catch (e) { throw new Error(`${e.message}; ${name}'s card:\n${cardText(name)}`); }
	};
	if (!button("Start loop", name)) {
		press("Start", name);
		await seen(`${name}'s preview`, () => counter(name) > 0 && settled(name, counter(name)));
	}
	while (counter(name) !== slots) {
		const at = counter(name), next = at > slots ? at - 1 : at + 1;
		press(at > slots ? "−" : "+", name);
		await seen(`${name}'s preview for ${next} slots`, () => settled(name, next));
	}
};
const sessions = () => ctl("state").sessions.map((s) => `${s.name}:${s.tabs}${s.current ? "*" : ""}`);
// In tern serve, a session made after start-up stops the blocks already open from polling (see zeta's test):
// a new block, opened beside the focused shell, takes over.
const reopenBlock = async () => {
	if (ctl("state").focused.label.startsWith("Build loops")) ctl("close");
	ctl("plugins", "run", "plugin.build-loop.loops");
	await until("the reopened block", () => button("Add project"), 10_000);
};

// xi has three ready issues, one needing you and one blocked: the preview names what each slot count launches.
test("Start's panel shows what the loop would launch with the chosen slots and why the rest is skipped, and follows the slot count", async () => {
	loopShells();
	const issue = (id, more = {}) => ({ short_id: id, title: `Xi ${id}`, status: "open", labels: [], owner: null, priority: 1, created_at: `2026-01-0${id.slice(1)}T00:00:00Z`, metadata: {}, comments: [], ...more });
	const xi = project("xi", {}, { x1: issue("x1"), x2: issue("x2"), x3: issue("x3"), x4: issue("x4", { labels: ["needs-human"] }), x5: issue("x5", { blocked: true }) });
	await restartTern();
	ctl("plugins", "run", "plugin.build-loop.loops");
	await until("the block", () => button("Add project"), 10_000);
	await addTyped(xi.dir);
	await until("xi listed with Start", () => button("Start", "xi"), 10_000);
	press("Start", "xi");
	await until("xi's preview at the default 8 slots", () => cardText("xi").includes("With 8 slots it would launch now:"), 15_000);
	let t = cardText("xi");
	for (const s of ["x1", "Xi x1", "x2", "x3", "Skipped:", "x4", "needs-human: waiting on you", "x5", "Not checked: whether a generator would wait"]) expect(t).toContain(s);
	ctl("shot", "start-preview-8");
	await startPanel("xi", 2);
	t = cardText("xi");
	expect(t).toContain("With 2 slots it would launch now:");
	expect(t).toContain("no free slot (2 slots, 0 in use)"); // x3
	expect(t.indexOf("x3")).toBeGreaterThan(t.indexOf("Skipped:"));
	ctl("shot", "start-preview-2");
	await startPanel("xi", 3);
	expect(cardText("xi")).not.toContain("no free slot");
	expect(existsSync(xi.state("loop.lock"))).toBe(false); // a preview starts nothing
	press("Cancel", "xi");
	await until("the panel closed", () => !cardText("xi").includes("With 3 slots"), 5_000);
}, 120_000);

// nu has a shell in the Tern session "nu-work": Start puts the loop's tab there, with focus staying in the
// block. omicron has no pane anywhere: Start makes a session named omicron for it.
test("Start runs the project's loop with the chosen slots in a tab of the session holding a pane in its repo, else a new session named after it, keeping focus", async () => {
	loopShells();
	const nu = project("nu"), omicron = project("omicron");
	await restartTern();
	await shellIn(nu.dir, ["session", "new", "nu-work"]);
	ctl("session", "switch", "Default");
	ctl("plugins", "run", "plugin.build-loop.loops");
	await until("the block", () => button("Add project"), 10_000);
	await addTyped(nu.dir);
	await addTyped(omicron.dir);
	await until("nu and omicron listed with Start", () => button("Start", "nu") && button("Start", "omicron"), 10_000);
	try {
		await startPanel("nu", 2);
		const before = { focused: ctl("state").focused.id, sessions: sessions() };
		expect(before.sessions).toEqual(["Default:1*", "nu-work:1"]);
		press("Start loop", "nu");
		const clicked = Date.now();
		await until("nu running at 0/2 busy", () => cardText("nu").includes("0/2 busy"), 5_000);
		if (process.env.TERN_SHOTS) writeFileSync(join(shots, "start-took.json"), JSON.stringify({ nuRunningMsAfterStartLoop: Date.now() - clicked }, null, 2));
		expect({ focused: ctl("state").focused.id, sessions: sessions() }).toEqual({ focused: before.focused, sessions: ["Default:1*", "nu-work:2"] });
		expect(button("Show loop", "nu")).not.toBe(null);
		const owner = JSON.parse(readFileSync(nu.state("loop.lock/owner.json"), "utf8"));
		expect(owner.slots).toBe(2);
		expect(Bun.spawnSync(["lsof", "-a", "-p", String(owner.pid), "-d", "cwd", "-Fn"]).stdout.toString()).toContain(`n${nu.dir}\n`);
		ctl("shot", "started");

		await startPanel("omicron", 1);
		press("Start loop", "omicron");
		await until("the omicron session", () => sessions().includes("omicron:1"), 5_000);
		expect({ focused: ctl("state").focused.id, sessions: sessions() }).toEqual({ focused: before.focused, sessions: ["Default:1*", "nu-work:2", "omicron:1"] });
		await reopenBlock();
		await until("omicron running at 0/1 busy", () => cardText("omicron").includes("0/1 busy"), 10_000);
		// omicron's new session left the asking block unable to take the `started` answer: that's no error
		const logs = join(tmp, "logs");
		const logged = readdirSync(logs, { recursive: true }).map((f) => join(logs, f)).filter((f) => statSync(f).isFile()).map((f) => readFileSync(f, "utf8")).join("\n");
		expect(logged).not.toContain("no program runs in that pane");
		// the tab's shell ran the plugin's own bin/build-loop with the slots chosen, and the next Start offers them
		ctl("session", "switch", "omicron");
		await until("omicron's tab shows the loop", () => texts().some((x) => x.includes("bin/build-loop' --slots 1")), 5_000);
		ctl("shot", "omicron-tab");
		ctl("session", "switch", "Default");
	} finally {
		for (const r of [nu, omicron]) stopLoop(r.dir);
	}
	await until("both loops stopped", () => cardText("nu").includes("loop stopped") && cardText("omicron").includes("loop stopped"), 15_000);
	press("Start", "nu"); // offers the slots nu last started with
	await until("nu's panel at 2 slots", () => slotsShown("nu") === "2", 15_000);
	press("Cancel", "nu");
}, 120_000);

// pi's .build-loop.json names a model the probe refuses.
test("a loop that exits at startup shows its error on the stopped project and keeps its tab open to read", async () => {
	loopShells();
	const pi = project("pi", { model: "bad/nope" });
	await reopenBlock();
	await addTyped(pi.dir);
	await until("pi listed with Start", () => button("Start", "pi"), 10_000);
	await startPanel("pi", 3);
	const before = ctl("state").focused.id;
	press("Start loop", "pi");
	await until("the pi session", () => sessions().includes("pi:1"), 5_000);
	expect(ctl("state").focused.id).toBe(before);
	await reopenBlock();
	await until("pi's startup error", () => cardText("pi").includes("The loop exited at startup: Model bad/nope (generator, evaluator) failed its startup probe"), 15_000);
	expect(cardText("pi")).toContain("loop stopped");
	expect(button("Start", "pi")).not.toBe(null);
	expect(ctl("state").sessions.find((s) => s.current).name).toBe("Default");
	ctl("shot", "start-failed");
	ctl("session", "switch", "pi");
	// its shell is still there, its last command the plugin's bin/build-loop, which exited 1 (the shot shows the error)
	await until("the loop's tab, still open after the loop exited", () => /bin\/build-loop' --slots 3$/.test(ctl("state").focused.last?.line ?? ""), 5_000);
	expect(ctl("state").focused).toMatchObject({ exited: null, last: { status: 1 } });
	ctl("shot", "start-failed-tab");
	ctl("session", "switch", "Default");
}, 120_000);

// tau's loop (owner.json, as the loop writes it; tau isn't listed) runs in a pane of the session "tau-loop".
test("Show loop shows and focuses a running loop's own pane, switching sessions", async () => {
	const tau = repo("tau");
	const pane = await shellIn(tau.dir, ["session", "new", "tau-loop"]);
	await shellIn(tau.dir, ["plugins", "run", "new_tab"]); // the loop's pane isn't the one focused there
	ctl("session", "switch", "Default");
	tau.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, token: "t", slots: 4, pane });
	await reopenBlock();
	await until("tau's Show loop", () => button("Show loop", "tau"), 10_000);
	press("Show loop", "tau");
	await until("tau's loop pane shown and focused", () => { const st = ctl("state"); return st.focused.id === pane && st.sessions.find((s) => s.current).name === "tau-loop"; }, 5_000);
	ctl("shot", "show-loop");
	ctl("session", "switch", "Default");
	unlinkSync(tau.state("loop.lock/owner.json"));
}, 60_000);
