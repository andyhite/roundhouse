// The Tern plugin (the repo root is its package), exercised in a Tern of its own: config dir, daemon socket,
// logs and blobs under a temp dir, and every inherited TERN_* variable dropped, so nothing reaches the user's
// Tern (its daemon would reload every plugin its sessions run on a link). Needs `tern` on PATH.
//
// Everything runs a copy of the package (the repo's files, no checkout around it), as `tern plugin install`
// leaves one on another machine: the plugin must find its tool inside it.
// - A `tern daemon` on the temp socket takes `tern plugin install`, and `tern plugin list` asks it.
// - `tern serve` (the headless window) always runs an ephemeral in-process session: it attaches to no
//   daemon and loads no installed plugin. It loads the same copy through the `plugins fixtures`
//   dev command instead, from a fixture root whose crates/plugins/fixtures/roundhouse links to it.
//
// Its shells are zsh with HOME in the temp dir, so the user's own rc files stay out. The block finds
// loops only in the projects it lists (setProjects below); $HOME/.bun/bin goes first on its PATH, so
// test/fake-kata.js there stands in for kata.
//
// TERN_SHOTS=<dir> keeps the shots there (else they go with the temp dir).
import { afterAll, beforeAll, expect, test as bunTest } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { homePath, pidAlive } from "../src/core.js";
import { backstop, cleanup, exited, fixture, patient, slack, startLoop, waitFor } from "./loop-fixture.js";
import { basename, dirname, join, resolve } from "node:path";

// Under /var/tmp, not tmpdir(): bun lists every folder above its script and working directory as it starts, and
// macOS's per-user tmpdir() holds 200,000 entries (roundhouse#jsrc), which every poll's `roundhouse tower` (run
// in the package here) paid for. Not /tmp either: Add project leaves out repos there. A run killed before its
// afterAll leaves its folder behind: the next run removes those whose process is gone.
const base = `/var/tmp/roundhouse-tern-${process.getuid()}`;
mkdirSync(base, { recursive: true });
for (const n of readdirSync(base)) if (!pidAlive(Number(n.split("-")[0]))) rmSync(join(base, n), { recursive: true, force: true });
const tmp = realpathSync(mkdtempSync(join(base, `${process.pid}-`)));
const plugin = join(tmp, "package");
const ws = join(tmp, "ws/crates/tern"); // the fixture root: `plugins fixtures` reads ../plugins/fixtures
const shots = process.env.TERN_SHOTS ? resolve(process.env.TERN_SHOTS) : join(tmp, "shots");
const env = {
	...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(TERN_|ROUNDHOUSE_|KATA_|XDG_)/.test(k))),
	TERN_CONFIG_DIR: join(tmp, "config"),
	TERN_DAEMON_SOCKET: join(tmp, "daemon.sock"),
	TERN_BLOB_DIR: join(tmp, "blobs"),
	STENCIL_LOG_DIR: join(tmp, "logs"),
	STENCIL_FIXTURE_ROOT: ws,
	HOME: join(tmp, "home"),
	// the repos here sit in the system's temp folder, which Add project leaves out (a test run's leftovers)
	TMPDIR: join(tmp, "tmpdir"),
	SHELL: "/bin/zsh",
	// machine-scope verification slots (checks.scope "machine") live under it: never the user's
	XDG_STATE_HOME: join(tmp, "state"),
	XDG_CONFIG_HOME: join(tmp, "xdg-config"),
	// the host half's polls every 0.2 s, not 2 s (10 s idle: 1 s), its supervise rounds every 0.2 s (host.luau)
	ROUNDHOUSE_TIME_SCALE: "0.1",
};
const control = join(tmp, "ctl.sock");
let daemon, serve;
// Tern's daemon and serve, under a bun --no-orphans parent that passes on SIGTERM/SIGINT: if this test run is
// killed they exit with it, shells and all, rather than run on in a temp dir that gets removed.
const ternProc = (args, extraEnv = {}) => Bun.spawn([process.execPath, "--no-orphans", "-e",
	"const p = Bun.spawn(process.argv.slice(1), { stdio: ['ignore', 'ignore', 'ignore'] }); for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => p.kill(s)); process.exit((await p.exited) ?? 1)",
	...args], { env: { ...env, ...extraEnv }, cwd: ws, stdout: "ignore", stderr: "ignore" });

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
// serve keeps app time, and the plugin's halves in it run their timers on it (the host's polls and supervise
// rounds, the window's): it passes only while something draws or a command lets it pass (`wait MS`, at once), and
// runs ahead while a command settles. A real Tern's daemon runs them on real time, the time this test's bounds are
// in, so while serve runs keepTime lets app time pass to keep up with the test's clock; ahead, it counts from there.
let clock = null, timeKeeper = null; // clock { serve, real, app }: a point where app time had kept up with real time
const keepTime = () => {
	try {
		const app = ctl("stats").now, real = performance.now();
		const behind = clock?.serve === serve ? clock.app + (real - clock.real) - app : -1; // a new serve starts its own clock
		if (behind < 0) clock = { serve, real, app };
		else if (behind > 20) ctl("wait", String(Math.round(behind)));
	} catch {
		clock = null; // serve is restarting
	}
};
// The window's primary buttons (inset ones in editors and inputs included): the design guide allows one.
const primaries = () => ctl("tree", ".sf-button[data-variant='primary']").nodes.map((n) => n.text);
// Every shot first checks that it shows at most one primary button.
const shot = (name) => {
	const p = primaries();
	if (p.length > 1) throw new Error(`shot ${name} shows ${p.length} primary buttons: ${p.join(", ")}`);
	return ctl("shot", name);
};
// Send buttons in the blocks, and those drawn inside an editor.
const sends = () => ({
	all: texts(MAIN).filter((t) => t === "Send").length,
	inEditor: ctl("tree", ".sf-editor .sf-button").nodes.filter((n) => /\bSend\b/.test(n.text ?? "")).length,
});
// Polls ok every 50 ms for ms (each look is a `tern ctl` or a file read: cheap). until is a harness deadline
// (patient, test/loop-fixture.js); a test's own timeout is a backstop.
const poll = async (what, ok, ms) => {
	for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(50)) if (ok()) return;
	throw new Error(`timed out waiting for ${what}`);
};
const until = (what, ok, ms = 30_000) => poll(what, ok, patient(ms));
// A test closes its block and empties the project list at its end. One that fails first would leave them to the next,
// whose block then opens beside it at half the width, and whose clicks can land in the leftover block: so a failure
// closes the focused block (the failing test's, while it ran) if it is a Roundhouse one, and empties the list.
const test = (name, fn, ms = 30_000) => bunTest(name, async () => {
	try {
		return await fn();
	} catch (e) {
		try {
			if (ctl("state").focused.label.startsWith("Roundhouse")) ctl("close");
			setProjects();
		} catch {} // the failure is what's reported
		throw e;
	}
}, backstop(ms));
// What shows something didn't happen, without a fixed sleep: n of the host half's polls finished after now. Each
// `roundhouse tower` rewrites tower.json in the plugin's data dir (a rename: a new inode or mtime each time).
const polls = async (n = 1) => {
	const file = join(tmp, "config/plugin-data/roundhouse/tower.json");
	const stamp = () => { try { const s = statSync(file); return `${s.ino}:${s.mtimeMs}`; } catch { return null; } };
	let last = stamp(), seen = 0;
	await poll(`${n} poll(s) of the host half`, () => { const s = stamp(); if (s !== last) [last, seen] = [s, seen + 1]; return seen >= n; }, patient(5_000 * n));
};
const MAIN = /\bsf-(main|dock)\b/;
// The window's nodes in pre-order; under: only those in a subtree whose root's class matches it (null: all).
const nodes = (under = null) => {
	const out = [];
	const walk = (n, keep) => {
		if (Array.isArray(n)) n.forEach((c) => walk(c, keep));
		else if (n && typeof n === "object") {
			keep ||= !under || under.test(n.class ?? "");
			if (keep) out.push(n);
			walk(n.children, keep);
		}
	};
	walk(ctl("tree").tree, false);
	return out;
};
// Every text node the window shows; under: only those in matching subtrees, e.g. the plugin blocks' main regions and bars.
const texts = (under = null) => nodes(under).map((n) => n.text).filter(Boolean);
// A node's text with its descendants' (a badge's label sits below it).
const textOf = (n) => [n.text ?? "", ...(n.children ?? []).map(textOf)].join("").trim();
// The project tags (badges) in the block's tables, in order.
const projectTags = (names) => nodes(MAIN).filter((n) => /\bsf-badge\b/.test(n.class ?? "") && names.includes(textOf(n))).map(textOf);
// In the focused block: the project headings (rules) over Sessions', Needs you's and Recent's tables, in order, and
// every table head's column names.
const groupHeads = () => region(MAIN, true).filter((n) => classed(n, "sf-rule")).map(textOf);
const heads = () => region(MAIN, true).filter((n) => classed(n, "sf-tbl-h")).map(textOf);
// The first node in the plugin blocks matching ok.
const node = (ok) => nodes(MAIN).find(ok) ?? null;
const click = (n, how = "click") => ctl(how, String(n.rect[0] + n.rect[2] / 2), String(n.rect[1] + n.rect[3] / 2));
// The focused pane's text nodes (every node, with all) in the regions whose class matches re (sf-dock: its bar).
const region = (re, all = false) => {
	const out = [];
	const walk = (n, on, keep) => {
		if (Array.isArray(n)) return n.forEach((c) => walk(c, on, keep));
		if (!n || typeof n !== "object") return;
		on ||= /\btn-pane\b/.test(n.class ?? "") && /\bon\b/.test(n.class);
		keep ||= on && re.test(n.class ?? "");
		if (keep && (all || n.text)) out.push(n);
		walk(n.children, on, keep);
	};
	walk(ctl("tree").tree, false, false);
	return out;
};
const bar = () => region(/\bsf-dock\b/).map((n) => n.text);
const buttonLabels = () => region(/\bsf-(main|dock)\b/).filter((n) => /\bsf-btn-label\b/.test(n.class)).map((n) => n.text);
// The block's tabs (Sessions, Needs you, Queue, Projects, Recent, Feed): the active one's label, and showView clicks one until
// it is active. The tabs show once a project is listed. Several blocks can show at once: the focused
// pane's tabs, else the first block's.
const isTab = (n) => /\bsf-tab\b/.test(n.class ?? "");
const tabs = () => {
	const own = [];
	const walk = (n, on) => {
		if (Array.isArray(n)) return n.forEach((c) => walk(c, on));
		if (!n || typeof n !== "object") return;
		on ||= /\btn-pane\b/.test(n.class ?? "") && /\bon\b/.test(n.class);
		if (on && isTab(n)) own.push(n);
		walk(n.children, on);
	};
	walk(ctl("tree").tree, false);
	return own.length ? own : nodes(MAIN).filter(isTab).slice(0, 6);
};
const tabOf = (label) => tabs().find((n) => n.text?.trim() === label) ?? null;
const activeView = () => tabs().find((n) => /\bon\b/.test(n.class))?.text?.trim() ?? null;
// A click is hit-tested against what the window last drew, which on a loaded machine can still be an overlay the host
// half has already closed (Add project's ↵) or tabs a poll's redraw is about to move: such a click is lost, so it's
// repeated, on the tab where it is now, until the view shows.
const showView = async (label) => {
	await until(`the ${label} tab`, () => tabOf(label), 10_000);
	let clicked = 0;
	await until(`the ${label} view`, () => {
		if (activeView() === label) return true;
		const tab = tabOf(label);
		if (tab && Date.now() - clicked > 1_000) {
			click(tab);
			clicked = Date.now();
		}
		return false;
	}, 5_000);
};
// The Project filter's select (Sessions, Needs you, Recent and Feed): the choice it shows, and chooseProject opens it and
// takes one by its label.
const filterValue = () => node((n) => /\bsf-select-v\b/.test(n.class ?? ""))?.text ?? null;
const chooseProject = async (name) => {
	click(node((n) => /\bsf-select-btn\b/.test(n.class ?? "")));
	const option = (n) => /\bsf-select-opt\b/.test(n.class ?? "") && has(n, (c) => c.text === name);
	await until(`the Project menu with ${name}`, () => node(option), 5_000);
	click(node(option));
	await until(`${name} chosen`, () => filterValue() === name, 5_000);
};
// Cards in the block that hold a table: none should but for an issue's Attempts (a view's table sits beside its card, never in one).
const cardsWithTables = () => nodes(MAIN).filter((n) => /\bsf-card\b/.test(n.class ?? "") && has(n.children, (c) => /\bsf-table\b/.test(c.class ?? ""))).length;
const classed = (n, c) => (n.class ?? "").split(/\s+/).includes(c);
const within = (root, c) => { const out = []; has(root, (n) => { if (classed(n, c)) out.push(n); return false; }); return out; };
// Every kv in a card draws two columns: its keys all start at one x, its values all at one x right of them.
const expectKvColumns = (card) => {
	const kvs = within(card, "sf-kv");
	expect(kvs.length).toBeGreaterThan(0);
	for (const kv of kvs) {
		const xs = (c) => [...new Set(within(kv, c).map((n) => Math.round(n.rect[0])))];
		const [keys, values] = [xs("sf-kv-k"), xs("sf-kv-v")];
		expect({ keys: keys.length, values: values.length, right: values[0] > keys[0] }).toEqual({ keys: 1, values: 1, right: true });
	}
	return kvs.length;
};
// A card's table (the Attempts table) as its header and rows' cell x positions: every row's equal to the header's.
const expectTableColumns = (card, cols) => {
	const tbl = within(card, "sf-tbl").filter((n) => !classed(n, "sf-tbl-probe"))[0];
	expect(tbl).toBeDefined();
	const head = within(tbl, "sf-tbl-h").map((n) => n.text?.trim() || within(n, "sf-tbl-t")[0]?.text?.trim() || "");
	const x = (row, c) => within(row, c).map((n) => Math.round(n.rect[0]));
	const headX = x(within(tbl, "sf-tbl-row").find((r) => classed(r, "head")), "sf-tbl-h");
	const rows = within(tbl, "sf-tbl-row").filter((r) => !classed(r, "head"));
	expect(head).toEqual(cols);
	for (const r of rows) expect(x(r, "sf-tbl-c")).toEqual(headX);
	return rows.length;
};
// How many cards and tables the focused block shows in the regions matching re (each counted once, by its own class).
const cardsIn = (re) => region(re, true).filter((n) => (n.class ?? "").split(/\s+/).includes("sf-card")).length;
const tablesIn = (re) => region(re, true).filter((n) => (n.class ?? "").split(/\s+/).includes("sf-table")).length;
// The card holding a text: the selected row's detail card, for one in it.
const cardWith = (text) => node((n) => /\bsf-card\b/.test(n.class ?? "") && has(n.children, (c) => c.text === text));
// The table cell naming id: the id alone, or an issue cell (Needs you, Feed) whose muted id follows its title.
const cellOf = (id) => node((n) => /\bsf-tbl-c\b/.test(n.class ?? "") && (n.text?.trim() === id || has(n.children ?? [], (c) => c.text?.trim() === id)));

beforeAll(async () => {
	mkdirSync(env.HOME);
	mkdirSync(env.TMPDIR);
	mkdirSync(join(env.HOME, ".bun/bin"), { recursive: true });
	mkdirSync(join(tmp, "ws/crates/plugins/fixtures"), { recursive: true });
	cpSync(resolve(import.meta.dir, "fake-kata.js"), join(env.HOME, ".bun/bin/kata"));
	mkdirSync(ws, { recursive: true });
	const repo = resolve(import.meta.dir, "..");
	const files = Bun.spawnSync(["git", "ls-files", "-co", "--exclude-standard", "-z"], { cwd: repo }).stdout.toString().split("\0");
	for (const f of files.filter((f) => f && existsSync(join(repo, f)))) {
		cpSync(join(repo, f), join(plugin, f), { verbatimSymlinks: true });
		chmodSync(join(plugin, f), statSync(join(repo, f)).mode); // libexec/ is run directly
	}
	symlinkSync(plugin, join(tmp, "ws/crates/plugins/fixtures/roundhouse"));
	daemon = ternProc(["tern", "daemon", "--socket", env.TERN_DAEMON_SOCKET]);
	serve = ternProc(["tern", "serve", "--control", control, "--out", shots]);
	await until("tern serve's control socket", () => run(["tern", "ctl", "--control", control, "state"]).code === 0);
	await until("the temp daemon's socket", () => run(["test", "-S", env.TERN_DAEMON_SOCKET]).code === 0);
	timeKeeper = setInterval(keepTime, 100);
});

afterAll(async () => {
	clearInterval(timeKeeper);
	try { ctl("quit"); } catch {}
	for (const p of [serve, daemon]) if (p) { p.kill(); await p.exited; }
	rmSync(tmp, { recursive: true, force: true });
});

test("tern plugin install of the package loads roundhouse ready, with its block, its tool and no problems", () => {
	expect(run(["tern", "plugin", "install", plugin]).code).toBe(0);
	expect(existsSync(join(run(["tern", "plugin", "dir"]).out.trim(), "roundhouse/bin/roundhouse"))).toBe(true);
	const r = run(["tern", "plugin", "list", "--json"]);
	expect(r.code).toBe(0);
	const list = JSON.parse(r.out);
	expect(list.problems).toEqual([]);
	expect(list.plugins.map((p) => p.id)).toEqual(["roundhouse"]);
	const [p] = list.plugins;
	expect(p.status).toBe("ready");
	expect(p.window).toBe(true);
	expect(p.blocks.map((b) => b.id)).toEqual(["loops"]);
	expect(run(["tern", "plugin", "list"]).out).toContain("roundhouse 0.1.0 Roundhouse — 1 blocks, 0 lenses, window  ready");
	// serve's own session runs the plugin below: a second host half here would supervise the same kv's loops too
	expect(run(["tern", "plugin", "remove", "roundhouse"]).code).toBe(0);
}, 30_000);

// tower.json, which every `roundhouse tower` reads as it starts, is a FIFO here: the first poll waits on it until
// the test writes it, so the block is seen before any answer.
test("the Roundhouse command opens the block on a skeleton until the first poll answers, never No projects yet; then an empty state says no project is listed and its Add project opens the picker, with Add project in its head row too, no stats strip and an empty bar", async () => {
	const towerFile = join(tmp, "config/plugin-data/roundhouse/tower.json");
	mkdirSync(dirname(towerFile), { recursive: true });
	rmSync(towerFile, { force: true });
	expect(Bun.spawnSync(["mkfifo", towerFile]).exitCode).toBe(0);
	ctl("plugins", "fixtures");
	ctl("plugins", "run", "plugin.roundhouse.loops");
	const skeleton = () => ctl("tree", ".sf-skeleton").nodes.length > 0;
	await until("the loading skeleton", () => { expect(shown()).not.toContain("No projects yet"); return skeleton(); }, 10_000);
	expect(ctl("state").focused.label).toBe("Roundhouse");
	// each look draws frames first (`wait` runs app time forward): the skeleton stays through them, the poll's FIFO unanswered
	for (let i = 0; i < 5; i++) {
		const t0 = ctl("stats").now;
		ctl("wait", "100");
		expect(ctl("stats").now).toBeGreaterThan(t0);
		expect([skeleton(), shown().includes("No projects yet")]).toEqual([true, false]);
	}
	shot("loading");
	// the poll's answer: nothing kept, no project listed
	const answer = Bun.spawn(["sh", "-c", 'printf "{}" > "$0"', towerFile]);
	await until("the empty state", () => shown().includes("No projects yet"), 10_000);
	await answer.exited;
	expect(skeleton()).toBe(false);
	// the head row's meta comes with the first poll
	await until("the head row's meta", () => region(/\bsf-main\b/).some((n) => n.text.trim() === "0 projects · 0 loops running"), 10_000);
	const all = texts();
	expect(all).toContain("Add project lists this machine's kata checkouts. Start then runs a project's loop here, with no terminal pane.");
	// Add project in the head row and as the empty state's one action; with no project listed there are no
	// stats tiles, and the bar has no key hints: there's nothing to select or act on
	expect(all).not.toContain("Busy");
	expect(bar()).toEqual([]);
	expect(buttonLabels()).toEqual(["Add project", "Add project"]);
	expect(shot("loops").png).toBe(join(shots, "serve/loops.png"));
	const emptyState = node((n) => /\bsf-empty\b/.test(n.class ?? ""));
	let add = null;
	has(emptyState, (n) => isButton("Add project")(n) && (add = n));
	click(add);
	await until("the Add project picker", () => picker().includes("Other folder…"), 10_000);
	shot("empty-add-project");
	ctl("key", "Escape");
	await until("the picker closed", () => overlay().length === 0, 5_000);
}, 60_000);

// Fake loop state in temp repos: each repo's .git/roundhouse/ written as the loop writes it.
const gitEnv = { ...env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
// parent: the folder it's made in (repos/, or HOME to see its paths with ~); an object, as map's index isn't one.
// A name made twice starts over: the old dir's runs, board, feed and log files are gone.
const repo = (name, { parent = join(tmp, "repos") } = {}) => {
	const dir = join(parent, name);
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
	for (const args of [["init", "-q", "-b", "main"], ["commit", "--allow-empty", "-qm", "init"]]) expect(Bun.spawnSync(["git", ...args], { cwd: dir, env: gitEnv }).exitCode).toBe(0);
	const state = (f) => join(dir, ".git/roundhouse", f);
	const put = (f, data) => { mkdirSync(join(state(f), ".."), { recursive: true }); writeFileSync(state(f), typeof data === "string" ? data : JSON.stringify(data)); };
	return { dir, state, put, sha: Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: dir }).stdout.toString().trim() };
};
test("repo() made twice under one name leaves no run, board, feed or log file of the first", () => {
	const first = repo("twice");
	first.put("runs/r1.json", {});
	first.put("loop.lock/board.json", {});
	first.put("feed.jsonl", "x\n");
	first.put("log.jsonl", "x\n");
	const second = repo("twice");
	expect(existsSync(second.state("runs"))).toBe(false);
	for (const f of ["loop.lock/board.json", "feed.jsonl", "log.jsonl"]) expect(existsSync(second.state(f))).toBe(false);
});
// The plugin's kv.json, which both halves reread when it changes: `more`'s keys replace theirs.
const setKv = (more) => {
	const file = join(tmp, "config/plugin-data/roundhouse/kv.json");
	mkdirSync(join(file, ".."), { recursive: true });
	let kv = {};
	try { kv = JSON.parse(readFileSync(file, "utf8")); } catch {}
	writeFileSync(file, JSON.stringify({ ...kv, ...more }));
};
// The projects the block lists, as `Add project` would write them. Each test sets the ones it needs.
const setProjects = (...dirs) => setKv({ projects: dirs.map((path) => ({ path })) });
const owner = (r, slots) => r.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, token: "t", slots });
const board = (r, b) => r.put("loop.lock/board.json", { draining: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: {}, ...b });
const running = (r, rec) => r.put(`runs/${rec.runId}.json`, { role: "generator", state: "running", start: Date.now() - 12 * 60_000, ...rec });
// A shell in a new tab (or what `open` opens), cd'd into dir; returns its pane id.
const shellIn = async (dir, open = ["plugins", "run", "new_tab"]) => {
	ctl(...open);
	await until("a new tab's shell", () => ctl("state").focused.prompt);
	ctl("type", JSON.stringify(`cd ${dir}`));
	ctl("key", "Enter");
	// Tern's state names a folder under HOME with ~
	await until(`a pane in ${dir}`, () => [dir, homePath(dir, env.HOME)].includes(ctl("state").focused.cwd)).catch((e) => { throw new Error(`${e.message}; it reports ${ctl("state").focused.cwd}`); });
	return ctl("state").focused.id;
};

// Alpha runs 2 of 3 slots (one wanting approval), a blocked run, a session waiting on another and a
// failing main with its repair issue, and queues three issues (the waiting one held back) with one not ready;
// beta runs none of 2, its free slots idle because nothing is ready;
// gamma has a torn run record and delta a runs/ that isn't a directory. All are listed projects. The open
// block then follows changes to that state.
test("the block shows a section per loop with its slots, sessions, waits and errors, and follows changes", async () => {
	const now = Date.now();
	const [alpha, beta, gamma, delta] = ["alpha", "beta", "gamma", "delta"].map(repo);
	alpha.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, token: "t", slots: 3, run: now - 60 * 60_000 }); // its run: the budget line
	const held = "held back: Update the docs waits for Parse the config (both touch the parser)"; // alpha's a4 is held back, so it has no row: its free slot says why
	const holds = [{ id: "a4", title: "Update the docs", with: "a1", withTitle: "Parse the config", why: "both touch the parser" }];
	board(alpha, { idle: { slots: 1, reason: null }, waits: holds, alerts: { r2: "approval" }, queue: {
		ready: [
			{ role: "generator", id: "a4", title: "Update the docs", priority: 1, held: { with: "a1", why: "both touch the parser" } },
			{ role: "evaluator", id: "a5", title: "Review the cache", priority: 2, held: null },
			{ role: "generator", id: "a6", title: "Docs pass", priority: 3, held: null },
		],
		notReady: [{ id: "a7", title: "Lexer rewrite", priority: 1, why: "blocked by a4" }],
	} });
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

	setProjects(alpha.dir, beta.dir, gamma.dir, delta.dir);
	for (const r of [alpha, beta, gamma, delta]) await shellIn(r.dir);
	ctl("resize", "5200", "900"); // the block opens beside, at half the width, its table in the split's first pane: room for every column, the model's too
	ctl("plugins", "run", "plugin.roundhouse.loops");
	const block = () => texts(MAIN), shown = () => block().join("\n");
	// the block opens on Sessions: a table per project under a rule naming it, no Project column, and no card
	// beside it (none selected yet), and the tabs counting each view
	await until("the sessions", () => activeView() === "Sessions" && ["alpha", "beta"].every((n) => block().includes(n)), 10_000);
	expect(ctl("state").focused.label).toBe("Roundhouse · 2/5 busy · 2 need you"); // a2's approval and a3's blocked run, Needs you's two rows
	let s = shown();
	for (const t of [
		"Title",
		"wants approval", "evaluator", "a2", "Check the parser", "3m",
		"running", "generator", "a1", "Parse the config", "12m", "$2.25",
		"1 idle", held, "2 idle", "nothing is ready",
		"blocked", "a3", "claim intent left by a crashed loop",
	]) expect(s).toContain(t);
	expect([cardsIn(/\bsf-main\b/), tablesIn(/\bsf-main\b/)]).toEqual([0, 2]);
	const tabs = nodes(MAIN).filter((n) => /\bsf-tab\b/.test(n.class ?? "")).map((n) => `${n.text.trim()} ${n.children.map((c) => c.text).join("")}`);
	expect(tabs).toEqual(["Sessions 3", "Needs you 2", "Queue 3", "Projects 4", "Recent 0", "Feed 0"]); // gamma's and delta's unknown rows aren't counted
	// sessions that need you come first, alpha's rows then beta's, each project's under its own heading
	expect(block().filter((t) => t === "nothing is ready")).toHaveLength(1); // beta's two free slots: one row
	expect(s.indexOf("wants approval")).toBeLessThan(s.indexOf("Parse the config"));
	expect([groupHeads(), projectTags(["alpha", "beta"]), heads().includes("Project")]).toEqual([["alpha", "beta"], [], false]);
	// only the active view is drawn: no project card and none of their errors; no card holds a table
	for (const t of ["Unreadable state:", "main failing · repair fix1", "Pause"]) expect(s).not.toContain(t);
	expect(cardsWithTables()).toBe(0);
	// the head row's meta and the stats strip, from the same state
	const trimmed = block().map((t) => t.trim());
	expect(trimmed).toContain("4 projects · 2 loops running");
	const strip = trimmed.slice(trimmed.indexOf("Busy"), trimmed.indexOf("Main") + 3);
	expect(strip).toEqual(["Busy", "2/5", "2 loops running", "Needs you", "1", "0 issues · 1 session", "Blocked", "1", "1 blocked run", "Main", "1 failing", "alpha"]);
	shot("sessions");
	// the dots carry meaning: approval wants you (warning), idle slots are a muted placeholder, disabled with
	// their reason as the row's tooltip; title and reason cells carry their whole text as title
	const rowNode = (text) => nodes(MAIN).find((n) => n.role === "row" && has(n.children, (c) => c.text === text)) ?? null;
	const cellNode = (text) => nodes(MAIN).find((n) => n.role === "cell" && has(n.children, (c) => c.text === text)) ?? null;
	expect(rowNode(held)).toMatchObject({ class: expect.stringMatching(/\bdis\b/), title: `A free slot: ${held}` });
	expect(block()).not.toContain("waiting"); // the held issue is no row of its own
	expect(block()).not.toContain("a4");
	expect(rowNode("nothing is ready")).toMatchObject({ class: expect.stringMatching(/\bdis\b/), title: "2 free slots: nothing is ready" });
	expect(rowNode("Parse the config").class).not.toMatch(/\bdis\b/);
	for (const t of ["Parse the config", "Check the parser", "claim intent left by a crashed loop", held]) expect(cellNode(t).title).toBe(t);

	// Needs you: a2's alert and a3's blocked run, then gamma (a torn record) and delta (no status) as unknown, never all clear
	await showView("Needs you");
	s = shown();
	for (const t of ["alert", "a2", "wants approval for a tool in its tab", "blocked", "a3", "unknown", "gamma", "delta"]) expect(s).toContain(t);
	expect(cardsIn(/\bsf-main\b/)).toBe(0);
	expect(groupHeads()).toEqual(["alpha", "delta", "gamma"]); // in the Projects table's order
	for (const p of ["gamma", "delta"]) expect(nodes(MAIN).find((n) => n.role === "row" && n.title?.startsWith(`${p} can't be read`)).class).toMatch(/\bdis\b/); // nothing to act on: its reason is its tooltip
	shot("needs-you-unknown");
	// Queue: alpha's picks in its loop's order, a4 held back in its place with what it waits for, a5 next, a6 queued;
	// then, under a Not ready rule, a7 and why, muted. Nothing in it is selectable, so no card opens.
	await showView("Queue");
	await until("the queue", () => block().includes("Not ready") && block().includes("Docs pass"), 5_000);
	const tbls = nodes(MAIN).filter((n) => classed(n, "sf-tbl") && !classed(n, "sf-tbl-probe"));
	const rowsOf = (tbl) => within(tbl, "sf-tbl-row").filter((r) => !classed(r, "head")).map((r) => textsIn(r).map((t) => t.trim()).filter(Boolean).join(" "));
	expect(tbls.map(rowsOf)).toEqual([
		[
			"1 alpha Update the docs a4 generator P1 held back: waits for Parse the config (both touch the parser)",
			"2 alpha Review the cache a5 evaluator P2 next",
			"3 alpha Docs pass a6 generator P3 queued",
		],
		["alpha Lexer rewrite a7 P1 blocked by a4"],
	]);
	ctl("key", "Down");
	await polls(1); // a poll redrew after the key
	expect(cardsIn(/\bsf-main\b/)).toBe(0);
	shot("queue");
	// Projects: one table of the four projects and no card (none selected yet): no project cards, and no
	// sessions table
	await showView("Projects");
	await until("the projects table", () => projectRow("delta") !== null, 5_000);
	s = shown();
	for (const t of ["Project", "State", "Busy", "Main", "Needs you"]) expect(s).toContain(t);
	expect(s).toContain("No project selected"); // none selected yet: the inspector's empty state
	expect(s).not.toContain("Parse the config");
	expect([cardsIn(/\bsf-main\b/), tablesIn(/\bsf-main\b/)]).toEqual([0, 1]);
	const rowTexts = (name) => textsIn(projectRow(name)).map((t) => t.trim()).filter(Boolean);
	expect(rowTexts("alpha")).toEqual(["alpha", "running", "2/3", "failing", "2"]); // its Needs you rows: a2's approval, a3's blocked run
	expect(rowTexts("beta")).toEqual(["beta", "running", "0/2", "ok"]);
	expect(rowTexts("gamma")).toEqual(["gamma", "not set up (par…", "not verified"]); // cut at State's width, whole on hover
	expect(rowTexts("delta")).toEqual(["delta", "error"]);
	shot("projects-table");
	for (const b of ["Feed", "Hide feed"]) expect(buttonLabels()).not.toContain(b); // the feed is its own view
	// selecting a row shows its card: errors with the message first, Node's code and syscall gone, and no
	// absolute path but the project's own (the card's meta); each path in an error one mono, muted span
	for (const [r, t, p] of [[gamma, "Unreadable state:", ".git/roundhouse/runs/torn.json"], [delta, "not a directory", ".git/roundhouse/runs"]]) {
		const name = basename(r.dir);
		const c = cardText(name);
		expect(c).toContain(t);
		expect(c).toContain(p);
		for (const x of ["ENOTDIR", "scandir"]) expect(c).not.toContain(x);
		expect(c.split("\n").filter((x) => x.includes("/repos/"))).toEqual([`${dirname(r.dir)}/`]); // the meta's path span: its folder, then its name
		expect(node((n) => n.text === p).class).toMatch(/^(?=.*\bsf-t-mono\b)(?=.*\bsf-t-muted\b)/);
		expect([cardsIn(/\bsf-main\b/), tablesIn(/\bsf-main\b/)]).toEqual([1, 1]);
	}
	// alpha's card: its slots, main and run budget, Pause and Stop in its action row; its facts in two columns
	const a = cardText("alpha").replace(/\s+/g, " "); // a kv value wraps over several text nodes
	for (const t of ["2/3 busy", "main failing · repair fix1", "Pause", "Stop", "Infra failures", "Done this run"]) expect(a).toContain(t);
	expectKvColumns(cardOf("alpha"));
	expect(cardsWithTables()).toBe(0);
	shot("sections");

	// Carly: the context line under Plugins and the loops export, from the same state
	ctl("carly", "open");
	ctl("carly", "context");
	ctl("carly", "last", JSON.stringify("- Roundhouse: 2 loops running; 1 needs you: alpha a2; exports: loops"));
	ctl("shot", "carly-context");
	ctl("carly", "lua", JSON.stringify(`local out = {}
for _, l in await(plugins.roundhouse.loops()) do
	local n = {}
	for _, x in l.needsYou do table.insert(n, x.kind .. " " .. x.issue .. " " .. x.why) end
	table.insert(out, l.project .. " " .. l.state .. " " .. l.busy .. "/" .. tostring(l.slots) .. " [" .. table.concat(n, ", ") .. "]")
end
return table.concat(out, "; ")`));
	ctl("carly", "last", JSON.stringify("alpha running 2/3 [session a2 wants approval]; beta running 0/2 []; delta error 0/nil []; gamma not set up 0/nil []"));
	ctl("shot", "carly-loops");
	ctl("carly", "close");
	// Tab, ⇧Tab, [ and ] switch views too, each drawing only its own
	ctl("key", "Tab");
	await until("Tab to Recent", () => activeView() === "Recent" && !block().includes("2/3 busy") && !block().includes("Parse the config"), 5_000);
	ctl("key", "Shift+Tab");
	await until("⇧Tab back to Projects", () => activeView() === "Projects" && block().includes("2/3 busy"), 5_000);
	ctl("type", '"["');
	await until("[ to Queue", () => activeView() === "Queue" && block().includes("Docs pass") && !block().includes("2/3 busy"), 5_000);
	ctl("type", '"["');
	await until("[ to Needs you", () => activeView() === "Needs you" && block().includes("wants approval for a tool in its tab") && !block().includes("Docs pass"), 5_000);
	ctl("type", '"["');
	await until("[ to Sessions", () => activeView() === "Sessions" && block().includes("Parse the config") && !block().includes("2/3 busy"), 5_000);
	ctl("type", '"]"');
	await until("] to Needs you", () => activeView() === "Needs you", 5_000);
	ctl("type", '"]"');
	await until("] to Queue", () => activeView() === "Queue", 5_000);
	ctl("type", '"]"');
	await until("] to Projects", () => activeView() === "Projects", 5_000);
	ctl("key", "Tab");
	ctl("key", "Tab");
	await until("Tab to Feed", () => activeView() === "Feed" && block().includes("No loop events yet"), 5_000);
	ctl("key", "Tab");
	await until("Tab wraps to Sessions", () => activeView() === "Sessions", 5_000);
	await showView("Projects");

	// each change shows within 5 s, in the block already open: none is one Tern reports, so the bound is the
	// backstop poll (10 s, 1 s at this scale), then `roundhouse tower` and the redraw, a contract, not a harness
	// deadline. It stretches only by the CPU share (slack()) when other work oversubscribes the machine.
	const within5s = async (what, change, ok) => {
		change();
		const start = Date.now();
		await poll(what, ok, 5_000 * slack());
		return Date.now() - start;
	};
	const took = { slack: slack() };
	const count = (label) => tabOf(label)?.children?.map((c) => c.text).join("");
	const flat = () => block().join(" ").replace(/\s+/g, " "); // a kv value wraps over several text nodes
	took.sessionStarts = await within5s("beta's new session", () => running(beta, { runId: "b1", id: "b1", title: "Fresh session", start: Date.now() }), () => rowTexts("beta").includes("1/2") && count("Sessions") === "4");
	took.sessionFinishes = await within5s("beta's session to go", () => unlinkSync(beta.state("runs/b1.json")), () => rowTexts("beta").includes("0/2") && count("Sessions") === "3");
	took.mainCheckChanges = await within5s("alpha's main to pass", () => alpha.put("checks.json", { results: { [alpha.sha]: { status: "ok", at: Date.now() } } }), () => !flat().includes("main failing") && flat().includes("main ✓ ok") && rowTexts("alpha")[3] === "ok");
	took.loopStops = await within5s("beta's loop to stop", () => unlinkSync(beta.state("loop.lock/owner.json")), () => rowTexts("beta").length > 1 && !rowTexts("beta").includes("running") && !rowTexts("beta").includes("0/2"));
	took.loopStarts = await within5s("beta's loop back", () => owner(beta, 2), () => rowTexts("beta").includes("0/2"));
	took.draining = await within5s("alpha draining", () => board(alpha, { draining: true, alerts: { r2: "approval" } }), () => rowTexts("alpha")[1] === "draining");
	// the broken repos kept their errors while the others updated
	expect(cardText("gamma")).toContain(".git/roundhouse/runs/torn.json");
	expect(cardText("delta")).toContain("not a directory");
	shot("changed");
	// selecting the blocked run shows, in its card beside the table, its reason and the steps to clear it
	await showView("Sessions");
	click(cellNode("claim intent left by a crashed loop"));
	const steps = ["roundhouse --stop --now", "ps", "kata show a3", "kata label rm a3 generating", "kata --as generator unassign a3 --expect-owner generator", `rm '${alpha.state("runs/r3.json")}'`];
	await until("a3's steps", () => block().includes("kata label rm a3 generating"), 5_000);
	const card = cardWith("kata label rm a3 generating"), table = node((n) => /\bsf-table\b/.test(n.class ?? ""));
	expect(card).not.toBeNull();
	expect(card.rect[0]).toBeGreaterThanOrEqual(table.rect[0] + table.rect[2]); // beside the table, not under its row
	expect(has(card, (n) => n.text === "a3")).toBe(true);
	// its reason, then the lead, then the steps numbered 1 to 5, each command in code style
	const b = block(), lead = b.findIndex((x) => x.includes("Nothing is released or deleted for you.")), at = (t) => b.findLastIndex((x, i) => i < lead && x.includes(t));
	expect(at("blocked: claim intent left by a crashed loop")).toBeGreaterThan(-1);
	const nums = ["1.", "2.", "3.", "4.", "5."].map((n) => b.indexOf(n, lead));
	expect(nums.every((n, i) => n > lead && (i === 0 || n > nums[i - 1]))).toBe(true);
	for (const c of steps) expect(node((n) => n.text === c).class).toMatch(/\bcode\b/);
	// the card's facts (its issue's budget among them, no limit row: none is configured) and its Evidence button
	for (const t of ["State", "Project", "Started", "Cost", "Worktree", "unknown", "Issue spend", "$0.00 completed, unknown (1 cost unknown) active", "Evidence"]) expect(has(card, (n) => n.text?.trim() === t)).toBe(true);
	expect(has(card, (n) => /Issue limit|limit configured/.test(n.text ?? ""))).toBe(false);
	expect(expectKvColumns(card)).toBeGreaterThan(1); // its facts, its clear steps, its history
	shot("blocked-steps");
	// ↑/↓ step over the placeholders (alpha's idle slot, put back below r1, and beta's idle slots):
	// r3 → r1 → r2, then back down to r3 and no further; a click on a placeholder selects nothing
	board(alpha, { draining: true, idle: { slots: 1, reason: null }, waits: holds, alerts: { r2: "approval" } });
	await until("alpha's placeholders back", () => rowNode(held) !== null, 10_000);
	const selected = () => nodes(MAIN).filter((n) => n.role === "row" && n["aria-selected"] === "true").map((n) => n.children.find((c) => c.title)?.title ?? "?");
	const moves = [];
	for (const k of ["ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown", "ArrowDown"]) {
		const before = selected().join();
		ctl("key", k);
		await until(`${k} to move or settle`, () => selected().join() !== before || moves.length === 4, 5_000);
		if (moves.length === 4) await polls(1); // the last ↓ has nowhere to go: a poll's redraw after it shows it didn't move
		moves.push(selected().join());
	}
	expect(moves).toEqual(["Parse the config", "Check the parser", "Parse the config", "claim intent left by a crashed loop", "claim intent left by a crashed loop"]);
	const placeholders = nodes(MAIN).filter((n) => n.role === "row" && /\bdis\b/.test(n.class ?? ""));
	expect(placeholders.length).toBeGreaterThanOrEqual(2);
	for (const p of placeholders) {
		click(p);
		ctl("wait", "500"); // frames drawn after the click
		expect(selected()).toEqual(["claim intent left by a crashed loop"]);
	}
	shot("placeholders-unselectable");
	// a title too long for its column is cut, and hovering it shows the whole title (on alpha, whose rows sit
	// above the selected run's steps, so the cell is on screen); the window narrower meanwhile, so the table's
	// pane hasn't room for it
	const long = "Make the parser accept every config file the old loader took, including the ones with comments after values and tabs before keys";
	ctl("resize", "3600", "900");
	running(alpha, { runId: "r9", id: "a9", title: long, start: Date.now() });
	await until("alpha's long title", () => cellNode(long) !== null, 10_000);
	const cell = cellNode(long), span = cell.children.find((c) => c.text === long);
	expect(cell.title).toBe(long);
	expect(span.rect[2]).toBeLessThan(long.length * 5); // cut: far narrower than its text at any sans width
	ctl("move", String(cell.rect[0] + cell.rect[2] / 2), String(cell.rect[1] + cell.rect[3] / 2));
	// the tooltip shows after a hover delay, and serve's clock runs only while something draws: let app time pass
	await until("the hover tooltip with the whole title", () => (ctl("wait", "300"), nodes().some((n) => n.role === "tooltip" && has(n.children, (c) => c.text === long))), 5_000);
	shot("long-title-hover");
	ctl("resize", "5200", "900");
	unlinkSync(alpha.state("runs/r9.json"));
	// each active row: its issue's last recorded event since it started, with its age; none is no recorded activity
	// (from here a wider block: in the table's pane, the columns' fixed widths leave Activity out at 5200)
	ctl("resize", "7100", "900");
	alpha.put("feed.jsonl", JSON.stringify({ time: new Date(Date.now() - 4 * 60_000).toISOString(), level: "info", issue: "a1", text: "14:06  a1: handoff written" }) + "\n");
	await until("a1's last event", () => shown().includes("a1: handoff written") && shown().includes("no recorded activity"), 5_000);
	expect(block().map((t) => t.trim())).toEqual(expect.arrayContaining(["4m ago ·", "Activity"]));
	expect(shown()).toContain("not fully read"); // gamma/delta are unavailable, not a fresh block
	shot("activity");
	// Feed: alpha's and beta's entries in one table, newest first, each naming its project; choosing beta in
	// the toolbar's Project select leaves only beta's. No project card holds a feed, nor a Feed button.
	// Colors: each level a badge in its tone, warn and error text tinted that tone, times muted, and each
	// project a badge in a tone of its own, the same on all its rows.
	const feedLine = (min, level, text) => JSON.stringify({ time: new Date(Date.now() - min * 60_000).toISOString(), level, issue: null, text }) + "\n";
	beta.put("feed.jsonl", feedLine(2, "error", "beta's main check failed") + feedLine(1, "warn", "beta's feed entry"));
	alpha.put("feed.jsonl", readFileSync(alpha.state("feed.jsonl"), "utf8") + feedLine(3, "ok", "a0 reached main"));
	await showView("Feed");
	await until("both projects' entries", () => shown().includes("beta's feed entry") && shown().includes("14:06 a1: handoff written") && shown().includes("a0 reached main"), 5_000);
	expect(shown().indexOf("beta's feed entry")).toBeLessThan(shown().indexOf("14:06 a1: handoff written"));
	const inTable = (sel) => ctl("tree", `.sf-table ${sel}`).nodes.map(textOf);
	const feedProjects = () => projectTags(["alpha", "beta"]);
	expect(feedProjects()).toEqual(["beta", "beta", "alpha", "alpha"]);
	const tones = ["accent", "info", "success", "warning", "error", "pending", "user", "muted", "neutral"];
	const badgeTones = () => tones.flatMap((t) => inTable(`.sf-badge[data-tone='${t}']`).map((text) => `${text} ${t}`)).sort();
	const tagTone = (p) => [...new Set(badgeTones().filter((b) => b.startsWith(`${p} `)))];
	expect(badgeTones()).toEqual(expect.arrayContaining(["error error", "info info", "ok success", "warn warning"]));
	expect([tagTone("alpha").length, tagTone("beta").length]).toEqual([1, 1]); // one tone per project, on both its rows
	expect(tagTone("alpha")[0].split(" ")[1]).not.toBe(tagTone("beta")[0].split(" ")[1]);
	expect([inTable(".sf-t-warning"), inTable(".sf-t-error")]).toEqual([["beta's feed entry"], ["beta's main check failed"]]);
	expect(inTable(".sf-t-muted").filter((t) => /^\d+m ago$/.test(t))).toEqual(["1m ago", "2m ago", "3m ago", "4m ago"]);
	expect(block().map((t) => t.trim())).toEqual(expect.arrayContaining(["4 entries, newest first"]));
	expect(filterValue()).toBe("All");
	expect(cardsWithTables()).toBe(0);
	shot("feed-all");
	await chooseProject("beta");
	await until("only beta's entries", () => shown().includes("beta's feed entry") && !shown().includes("a1: handoff written") && block().some((t) => t.trim() === "2 entries, newest first"), 5_000);
	expect(feedProjects()).toEqual(["beta", "beta"]);
	shot("feed-filtered");
	await chooseProject("All");
	await until("all entries again", () => shown().includes("a1: handoff written"), 5_000);
	await showView("Projects");
	expect(shown()).not.toContain("beta's feed entry");
	expect(cardsWithTables()).toBe(0);
	for (const b of ["Feed", "Hide feed"]) expect(buttonLabels()).not.toContain(b);
	await showView("Sessions");
	// a session's own reported state (omp/one-shot.js's state file) replaces its feed event: what it does now
	const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
	alpha.put("runs/r1.state.json", { state: "working", since: ago(9), activity: ago(4), tool: { name: "bash", command: "bun test", since: ago(4) } });
	running(alpha, { runId: "r1", id: "a1", title: "Parse the config", ompFile: alpha.state("runs/r1.omp.json"), stateFile: alpha.state("runs/r1.state.json") });
	await until("a1's reported state", () => shown().includes("running bun test · 4 min") && !shown().includes("a1: handoff written"), 5_000);
	shot("reported-state");
	// alpha's status read fails: its last rows stay, stale, with the error; the next read that succeeds clears it
	renameSync(alpha.state("runs"), alpha.state("runs.kept"));
	alpha.put("runs", "not a directory");
	await until("alpha stale", () => shown().includes("running (stale)") && /stale · alpha updated \d+s ago/.test(shown()), 5_000);
	expect(shown()).toContain("Parse the config");
	await showView("Projects");
	expect(cardText("alpha")).toContain("not a directory"); // its card keeps the error, its row its last state, stale
	expect(rowTexts("alpha")[1]).toBe("draining (stale)");
	shot("stale");
	rmSync(alpha.state("runs"));
	renameSync(alpha.state("runs.kept"), alpha.state("runs"));
	await until("alpha fresh again", () => !shown().includes("stale · alpha") && !cardText("alpha").includes("not a directory") && rowTexts("alpha")[1] === "draining", 5_000);
	// a running loop's card carries its run budget: running costs omp hasn't reported stay unknown, never $0; no run limit is configured, so none shows
	expect(cardText("alpha").replace(/\s+/g, " ")).toMatch(/Run budget \$0\.00 completed, .*unknown.* active/);
	expect(cardText("alpha")).not.toMatch(/run limit|limit configured/);
	await showView("Sessions");
	await until("its rows fresh", () => !shown().includes("(stale)"), 5_000);
	shot("fresh-again");
	if (process.env.TERN_SHOTS) writeFileSync(join(shots, "took.json"), JSON.stringify(took, null, 2));
}, 120_000);

// Zeta: a running session whose tab lives in another Tern session ("work"), and finished sessions in its
// log, one with an evidence folder and an omp session id. The block above is closed and a new one opened
// beside a shell in zeta: in tern serve, a session made after start-up stops blocks already open from
// polling.
test("rows act: selecting a session shows its card beside the table with its action row (Show tab, Evidence, Open issue), its facts and a live timer; ↵, double-click and Show tab show its tab, e opens evidence, o does nothing, i opens the issue in kata's web UI; Recent lists finished sessions beside their card; Needs you and Feed name issues by title; merges, needs-human and alerts toast once, with the issue's title", async () => {
	const zeta = repo("zeta", { parent: env.HOME }), now = Date.now(); // under HOME: the block shows its paths with ~
	ctl("resize", "7100", "900"); // room for the tables' fixed-width columns, the model's too, in their pane beside the inspector's
	owner(zeta, 1);
	board(zeta, {});
	const ended = (ago) => new Date(now - ago * 60_000).toISOString();
	const logged = (rec) => JSON.stringify({ role: "generator", start: ended(90), exit: 0, status: "open", labels: [], landed: false, notes: [], omp: null, ...rec }) + "\n";
	const z0wt = join(env.HOME, "worktrees/z0-run"); // under HOME, so its card shows it with ~
	mkdirSync(z0wt, { recursive: true });
	zeta.put("log.jsonl", [
		logged({ runId: "f0", id: "z8", title: "Older", end: ended(40), labels: ["needs-work"], handoff: { commit: "d".repeat(40), acceptance: { closed: 1, total: 2 } } }), // before models (and worktrees) were logged: no model cell, worktree not recorded
		// z0's first attempt: its handoff names its evidence, the criteria it claims and its cost
		logged({ runId: "fz", id: "z0", title: "Merged", start: ended(120), end: ended(100), labels: ["needs-review"], handoff: { reported: { commit: "f".repeat(40), acceptance: ["z0a", "z0b"], evidence: [".evidence/z0/report.txt"], blocker: null }, acceptance: { changed: [], closed: 0, total: 3 } }, omp: { session: "sess-fz", cost: 0.5 } }),
		logged({ runId: "f1", id: "z0", title: "Merged", role: "evaluator", end: ended(20), status: "closed", landed: true, wt: z0wt, handoff: { commit: "0123456789abcdef".repeat(2) + "01234567", acceptance: { changed: [{ id: "z0a", from: "open", to: "closed" }, { id: "z0b", from: "open", to: "closed" }], closed: 2, total: 3 } }, omp: { session: "sess-z0", cost: 1.25 }, model: "anthropic/claude-opus-5-5:high", tier: "heavy", tierP: 0.99 }),
	].join(""));
	const z0 = "0123456789abcdef".repeat(2) + "01234567", pubAt = "2026-01-01T00:00:00Z";
	zeta.put(`published/${z0}.json`, { sha: z0, branch: "roundhouse/z0", at: pubAt, remote: "origin", push: "pushed" });
	mkdirSync(join(zeta.dir, ".evidence/z0"), { recursive: true });
	writeFileSync(join(zeta.dir, ".evidence/z0/report.txt"), "ok\n");
	// zeta's kata (test/fake-kata.js): nothing waits on you yet; its log records the `kata ui` Open issue runs
	const kataFile = join(zeta.dir, "fake-kata.json"), kataLog = join(zeta.dir, "fake-kata.log");
	writeFileSync(kataFile, JSON.stringify({ issues: {} }));
	const opened = () => (existsSync(kataLog) ? readFileSync(kataLog, "utf8").split("\n").filter((l) => l.startsWith("ui ")) : []);
	setProjects(zeta.dir);
	const pane = await shellIn(zeta.dir, ["session", "new", "work"]);
	running(zeta, { runId: "z1", id: "z1", title: "Zeta at work", tab: String(pane), wt: join(zeta.dir, ".worktrees/z1"), model: "anthropic/claude-sonnet-5-5:low", tier: "light", tierP: 1 });
	ctl("session", "switch", "Default");
	ctl("focus", "right");
	expect(ctl("state").focused.label).toStartWith("Roundhouse");
	ctl("close");
	await shellIn(zeta.dir, ["state"]);
	ctl("plugins", "run", "plugin.roundhouse.loops");

	const block = () => texts(MAIN), shown = () => block().join("\n");
	await until("zeta's session", () => activeView() === "Sessions" && shown().includes("Zeta at work"), 10_000);
	for (const t of ["Model", "claude-sonnet-5-5:low"]) expect(shown()).toContain(t); // the Sessions table's model column
	expect(shown()).not.toContain("· light"); // the routing tier stays out of it
	// the bar: only the keys that act on the selection; zeta's loop runs, so its keys show.
	// Keycaps draw their key in capitals: s as S, and S as ⇧S.
	const hints = () => bar().join(" ").replace(/\s+/g, " ").trim();
	const loopKeys = "P pause / resume S stop ⇧S stop now ⇥ views";
	expect(hints()).toBe(`↑↓ select ${loopKeys}`);
	shot("bar-nothing-selected");

	// Clicks go to a text's center in the block; toasts are read from the window's toast.
	const at = (text) => {
		const n = nodes(MAIN).find((n) => n.text === text);
		if (!n) throw new Error(`no "${text}" in the block`);
		return n;
	};
	const toast = () => texts(/\btoast\b/).join(" | ");
	const shows = (pane) => { const st = ctl("state"); return st.focused.id === pane && st.sessions.find((x) => x.current).name === "work"; };
	const backHome = async () => { ctl("session", "switch", "Default"); await until("the block again", () => block().includes("Zeta at work")); };

	// selecting the running session shows its card beside the table: its Show tab and Evidence buttons under the head
	// with their keys, then its facts and its agent with a timer that counts on between polls
	click(at("Zeta at work"));
	await until("z1's card", () => cardWith("Show tab") && has(cardWith("Show tab"), (n) => n.text === "Worktree"), 5_000);
	const card = () => cardWith("Show tab");
	const table = node((n) => /\bsf-table\b/.test(n.class ?? ""));
	expect(card().rect[0]).toBeGreaterThanOrEqual(table.rect[0] + table.rect[2]);
	const inCard = [];
	has(card(), (n) => { if (n.text) inCard.push(n.text.trim()); return false; });
	for (const t of ["z1", "Zeta at work", "zeta · generator", "State", "running", "Project", "zeta", "Started", "12m ago", "Cost", "unknown", "Worktree", "Issue spend", "Show tab", "Evidence", "Open issue"]) expect(inCard).toContain(t);
	// its issue's history, after the buttons: no log yet, so its one attempt is the one running and the rest is unknown
	for (const t of ["Handoff", "Attempts", "generator", "Total", "Acceptance", "Criteria", "Evidence links", "Links"]) expect(inCard).toContain(t);
	expect(expectTableColumns(card(), ["#", "Role", "Started", "Ran", "Outcome", "Cost"])).toBe(2); // the running attempt, then Total
	expectKvColumns(card());
	// a path span: its folder, then its name (the name node may follow later facts in the tree); under HOME, with ~
	expect(inCard).toContain("~/zeta/.worktrees/");
	expect(inCard.some((t) => t.includes(env.HOME))).toBe(false);
	// its issue's budget: an unreported running cost is unknown, never $0; no limit is configured, so none shows
	expect(inCard).toContain("$0.00 completed, unknown (1 cost unknown) active");
	expect(inCard.some((t) => /Issue limit|limit configured/.test(t))).toBe(false);
	const timer = () => { let t = null; has(card(), (n) => Boolean(/\bsf-agent\b/.test(n.class ?? "") && has(n, (c) => /\btime\b/.test(c.class ?? "") && (t = c.text)))); return t; };
	const seconds = (t) => t.split(/\s+/).reduce((sum, p) => sum + Number(p.slice(0, -1)) * { h: 3600, m: 60, s: 1 }[p.at(-1)], 0);
	await until("the agent's timer", () => timer(), 5_000);
	const first = seconds(timer());
	expect(first).toBeGreaterThanOrEqual(12 * 60);
	await until("the timer counting on", () => seconds(timer()) >= first + 2, 5_000);
	shot("running-session-card");
	// its agent waiting for input (kv agents and asked, as the window writes them): what it asked and the
	// answer field show in its card beside the table, not under its row; once it works again they go
	const asking = () => node((n) => /\bsf-card\b/.test(n.class ?? "") && has(n.children, (c) => c.text?.includes("Which colour should it be?")));
	setKv({ agents: { [pane]: "waiting_input" }, asked: { [pane]: "Which colour should it be?" } });
	await until("z1's answer field in its card", () => asking() && has(asking(), (n) => /\bsf-editor\b/.test(n.class ?? "")), 10_000);
	expect(asking().rect[0]).toBeGreaterThanOrEqual(table.rect[0] + table.rect[2]);
	expect(has(asking(), (n) => n.text === "Show tab")).toBe(true);
	await until("the field's keys", () => hints() === "⌘↵ send esc closes", 5_000);
	shot("answer-field");
	setKv({ agents: {}, asked: {} });
	await until("the field gone", () => !asking() && cardWith("Show tab"), 10_000);
	click(at("Zeta at work"));
	// ↵, Show tab and a double-click show its tab
	ctl("key", "Enter");
	await until("↵ to show z1's tab in the work session", () => shows(pane), 5_000);
	await backHome();
	click(at("Show tab"));
	await until("Show tab to show z1's tab in the work session", () => shows(pane), 5_000);
	await backHome();
	click(at("Zeta at work"), "dblclick");
	await until("a double-click to show z1's tab in the work session", () => shows(pane), 5_000);
	await backHome();

	click(at("Zeta at work"));
	await until("a running session's keys", () => hints() === `↵ show its tab E evidence I open issue ${loopKeys}`, 5_000);
	shot("bar-running-session");
	ctl("key", "e");
	await until("e on a row with no evidence to say so, its folder with ~", () => toast().includes("z1 has no evidence folder") && toast().includes("~/zeta/.evidence/z1"), 5_000);
	click(at("Evidence"));
	await until("Evidence, as e, to say so", () => toast().includes("z1 has no evidence folder"), 5_000);
	// i opens the selected issue in kata's web UI: `kata ui z1` in zeta's checkout
	ctl("key", "i");
	await until("i to open z1 in kata's web UI", () => toast() === "Opened z1 in kata's web UI", 5_000);
	expect(opened()).toEqual(["ui z1"]);
	shot("open-issue");

	// Recent: the finished sessions at full width, newest first, beside the selected one's card
	await showView("Recent");
	await until("the finished sessions", () => block().includes("z0") && !shown().includes("Zeta at work"), 5_000);
	const s = shown();
	for (const t of ["20m ago", "evaluator", "closed", "2/3", "01234567 pushed", "$1.25", "40m ago", "sent back", "1/2", "Model", "claude-opus-5-5:high", "Title", "Merged", "Older"]) expect(s).toContain(t);
	expect(s).not.toContain("· heavy");
	expect(shown()).toContain("No session selected"); // none selected yet: the inspector's empty state
	expect(block().filter((t) => t.includes("omp default") || t.includes("anthropic/"))).toEqual([]); // z8 predates models: an empty cell
	expect(s.indexOf("z0")).toBeLessThan(s.indexOf("z8")); // newest first
	expect(cardsWithTables()).toBe(0);
	shot("dock");
	// The focused block's laid-out text nodes: each table also draws a hidden probe (sf-tbl-probe) of every column at
	// its intrinsic width, which these leave out.
	const laid = () => {
		const out = [];
		const walk = (n, on, keep) => {
			if (Array.isArray(n)) return n.forEach((c) => walk(c, on, keep));
			if (!n || typeof n !== "object" || /\bsf-tbl-probe\b/.test(n.class ?? "")) return;
			on ||= /\btn-pane\b/.test(n.class ?? "") && /\bon\b/.test(n.class);
			keep ||= on && MAIN.test(n.class ?? "");
			if (keep && n.text) out.push(n);
			walk(n.children, on, keep);
		};
		walk(ctl("tree").tree, false, false);
		return out;
	};
	const mine = () => laid().map((n) => n.text.trim());
	// Title takes the spare width; Issue a fixed five characters whatever its ids (core.js DOCK_W)
	const head = (t) => laid().filter((n) => n.text.trim() === t && /\bsf-tbl-h\b/.test(n.class)).at(-1).rect;
	const [issue, title] = ["Issue", "Title"].map(head);
	expect(issue[2]).toBeLessThan(140);
	expect(title[2]).toBeGreaterThan(issue[2] * 2);
	// a narrow block hides Criteria and Commit before Title
	ctl("resize", "2400", "900"); // the block is the window's right half, its table in the split's first pane
	await until("Criteria and Commit hidden", () => !mine().includes("Criteria") && !mine().includes("Commit"), 5_000);
	expect(mine()).toContain("Title");
	expect(mine()).toContain("Merged");
	shot("dock-narrow");
	ctl("resize", "7100", "900");
	await until("Commit back", () => mine().includes("Commit"), 5_000);
	click(at("z0"));
	await until("a Recent row's keys: no ↵", () => hints() === `E evidence I open issue ${loopKeys}`, 5_000);
	await until("z0's card", () => cardWith("Outcome"), 5_000);
	const recentCard = [];
	has(cardWith("Outcome"), (n) => { if (n.text) recentCard.push(n.text.trim()); return false; });
	for (const t of ["z0", "Merged", "zeta · evaluator", "closed", "Ended", "Criteria", "2/3", "Commit", "01234567", "$1.25", "Evidence"]) expect(recentCard).toContain(t);
	// z0's history: both attempts oldest first in a table, their total, its criteria, and the first attempt's handoff and evidence
	for (const t of ["Attempts", "generator", "evaluator", "to review", "$0.50", "Total", "$1.75", "Acceptance", "z0a", "z0b", "passed", "1 more", "Handoff", "ffffffff", "Claims", "z0a z0b", "Evidence links"]) expect(recentCard).toContain(t);
	for (const t of ["report.txt", ".evidence/z0/"]) expect(recentCard).toContain(t); // a path span: its name and its folder
	const order = (a, b) => recentCard.indexOf(a) < recentCard.indexOf(b);
	expect(order("Evidence", "Attempts") && order("Attempts", "to review") && order("$0.50", "$1.75")).toBe(true);
	expect(expectTableColumns(cardWith("Outcome"), ["#", "Role", "Started", "Ran", "Outcome", "Cost"])).toBe(3); // two attempts, then Total
	expectKvColumns(cardWith("Outcome"));
	// its Worktree: the path it ran in (a path span: folder, then name), marked removed once the directory is gone
	for (const t of ["Worktree", "~/worktrees/", "z0-run"]) expect(recentCard).toContain(t);
	expect(recentCard).not.toContain("removed");
	const cardTexts = (card) => { const out = []; if (card) has(card, (n) => { if (n.text) out.push(n.text.trim()); return false; }); return out; };
	rmSync(z0wt, { recursive: true });
	await until("z0's worktree marked removed", () => { const t = cardTexts(cardWith("Outcome")); return t.includes("z0-run") && t.includes("removed"); }, 5_000);
	shot("recent-worktree-removed");
	// a record logged before the loop logged worktrees says so, never "unknown"
	click(at("z8"));
	await until("z8's card: worktree not recorded", () => cardTexts(cardWith("Outcome")).includes("not recorded"), 5_000);
	shot("recent-worktree-not-recorded");
	click(at("z0"));
	await until("z0's card again", () => cardTexts(cardWith("Outcome")).includes("Merged"), 5_000);
	shot("issue-history");
	expect(recentCard).not.toContain("Show tab");
	shot("bar-recent-session");
	ctl("key", "o"); // Copy resume is gone: o does nothing
	await polls(1);
	expect(toast()).not.toContain("resume");
	ctl("key", "e");
	await until("e to open z0's evidence folder", () => texts().includes("report"), 5_000); // report.txt, its extension apart
	shot("evidence");
	// Open issue in a Recent row's card opens that row's issue
	await showView("Recent");
	click(at("z0"));
	await until("z0's card again", () => cardWith("Open issue") && cardTexts(cardWith("Outcome")).includes("Merged"), 5_000);
	click(at("Open issue"));
	await until("Open issue to open z0", () => opened().length === 2, 5_000);
	expect(opened()).toEqual(["ui z1", "ui z0"]);
	await until("its toast", () => toast() === "Opened z0 in kata's web UI", 5_000);

	// Toasts other than the evidence toast that show while two polls of the host half finish, sampling the window.
	const noticesWithinTwoPolls = async () => {
		const seen = [], sample = () => { const t = toast(); if (t && !t.includes("has no evidence folder") && t !== seen.at(-1)) seen.push(t); };
		let done = false;
		const two = polls(2).finally(() => { done = true; });
		while (!done) { sample(); await Bun.sleep(150); }
		await two;
		sample();
		return seen;
	};
	// A toast replaces the one showing, so one in between (e on z8, which has no evidence folder) makes a repeat of the same text show.
	const evidenceToast = async () => {
		await showView("Recent");
		click(at("z8"));
		ctl("key", "e");
		await until("the evidence toast", () => toast().includes("z8 has no evidence folder"), 5_000);
	};
	// Each event toasts once, naming the project and the issue; later polls don't repeat it.
	const toastsOnce = async (what, change, text) => {
		await evidenceToast();
		change();
		await until(what, () => toast() === text, 5_000);
		shot(what.replaceAll(" ", "-"));
		await evidenceToast();
		expect(await noticesWithinTwoPolls()).toEqual([]);
	};
	await toastsOnce("merge toast", () => {
		zeta.put(`published/${"e".repeat(40)}.json`, { sha: "e".repeat(40), branch: "roundhouse/z1", at: pubAt, remote: "origin", push: "disabled" });
		zeta.put("log.jsonl", readFileSync(zeta.state("log.jsonl"), "utf8") + logged({ runId: "f2", id: "z1", title: "Zeta at work", role: "evaluator", end: new Date().toISOString(), status: "closed", landed: true, handoff: { commit: "e".repeat(40), acceptance: { closed: 1, total: 1 } } }));
	}, "zeta: z1 reached main, push disabled | Zeta at work");
	await until("z1's push outcome in the dock", () => shown().includes("eeeeeeee push disabled"), 5_000);
	// A publication whose push failed toasts once with its retry, and its section counts it until a push carries it.
	await toastsOnce("push failed toast", () => zeta.put(`published/${"f".repeat(40)}.json`, { sha: "f".repeat(40), branch: "roundhouse/z2", at: pubAt, remote: "origin", push: "failed", error: "remote: denied", retry: "git push origin main" }),
		"zeta: ffffffff is on main but its push to origin failed | Retry: git push origin main");
	await showView("Projects");
	await until("zeta's card counts it", () => /Unpushed\n1\b/.test(cardText("zeta")), 5_000);
	expect(cardText("zeta")).toContain("~/"); // its path in the card's head, with ~ (a path span: folder, then name)
	expect(cardText("zeta")).not.toContain(env.HOME);
	expectKvColumns(cardOf("zeta"));
	shot("unpushed");
	// an issue waiting on you: the toast names it by its title, its id and why below; Needs you's row names it by title, its id after
	await toastsOnce("needs-human toast", () => {
		writeFileSync(kataFile, JSON.stringify({ issues: { z5: { short_id: "z5", title: "Pick a name", status: "open", labels: ["needs-human"], created_at: "2026-01-01T00:00:00Z", metadata: {}, comments: [{ author: "evaluator", body: "Which product name?", created_at: new Date().toISOString() }] } } }));
		board(zeta, { waitingOnYou: [{ id: "z5", title: "Pick a name", why: "which product name?" }] });
	}, "zeta: Pick a name needs you | z5 · which product name?");
	await showView("Needs you");
	await until("z5 by its title in Needs you", () => block().includes("Pick a name") && block().some((t) => t.trim() === "z5"), 5_000);
	shot("needs-you-titles");

	// The Feed view shows zeta's feed newest first; a new entry shows within 5 s; an alert toasts once,
	// naming the project, and stays in the feed.
	const entry = (ago, level, issue, text) => JSON.stringify({ time: new Date(Date.now() - ago * 60_000).toISOString(), level, issue, text }) + "\n";
	zeta.put("feed.jsonl", entry(9, "info", "z1", "launched generator z1") + entry(4, "warn", null, "main isn't verified yet"));
	await showView("Feed");
	await until("zeta's feed", () => shown().includes("main isn't verified yet"), 5_000);
	expect(shown().indexOf("main isn't verified yet")).toBeLessThan(shown().lastIndexOf("launched generator z1"));
	const fed = Date.now();
	zeta.put("feed.jsonl", readFileSync(zeta.state("feed.jsonl"), "utf8") + entry(0, "info", "z1", "z1 finalized"));
	await poll("the new feed entry", () => shown().includes("z1 finalized"), 5_000 * slack()); // the 5 s contract, as within5s
	if (process.env.TERN_SHOTS) writeFileSync(join(shots, "feed-took.json"), JSON.stringify({ newEntry: Date.now() - fed }));
	// each z1 entry's Issue cell is its title with the id after it, never the id alone
	const titled = () => [block().filter((t) => t === "Zeta at work").length, block().filter((t) => t.trim() === "z1").length];
	expect(titled()).toEqual([2, 2]);
	shot("feed");
	// a loop alert whose text doesn't name the issue's title: the toast says it below
	await toastsOnce("alert toast", () => zeta.put("feed.jsonl", readFileSync(zeta.state("feed.jsonl"), "utf8") + entry(0, "alert", "z1", "z1 (generator) is blocked: its tab is gone")),
		"zeta: z1 (generator) is blocked: its tab is gone | Zeta at work");
	await showView("Feed");
	await until("the alert in zeta's feed", () => shown().includes("z1 (generator) is blocked: its tab is gone"), 5_000);
	expect(titled()).toEqual([3, 3]);
	shot("feed-alert");

	// Reopening the block repeats nothing.
	await evidenceToast();
	ctl("close");
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await until("the reopened block", () => block().includes("Zeta at work"), 10_000);
	expect(await noticesWithinTwoPolls()).toEqual([]);
}, 120_000);

// pager's log holds 60 finished sessions: Recent shows 20 at a time, newest first, and its range pager (its
// arrows, or ←/→) moves through all of them.
test("with 60 finished sessions Recent shows 20 and its pager moves through all of them", async () => {
	const pager = repo("pager"), now = Date.now();
	pager.put("log.jsonl", Array.from({ length: 60 }, (_, i) => JSON.stringify({ runId: `o${i}`, id: `o${i}`, role: "generator", title: `Omega ${i}`, start: now - (62 - i) * 60_000, end: new Date(now - (60 - i) * 60_000).toISOString(), exit: 0, status: "open", labels: [], omp: null }) + "\n").join(""));
	setProjects(pager.dir);
	await shellIn(pager.dir);
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await showView("Recent");
	const issues = () => nodes(MAIN).filter((n) => /\bsf-tbl-c\b/.test(n.class ?? "") && /^o\d+$/.test(n.text)).map((n) => n.text).join(" ");
	const page = (from) => Array.from({ length: 20 }, (_, i) => `o${59 - from - i}`).join(" ");
	const range = () => { const out = []; has(node((n) => /\bsf-pager-range\b/.test(n.class ?? "")), (n) => { if (n.text) out.push(n.text); return false; }); return out.join(" ").replace(/\s+/g, " "); };
	const step = (dir) => click(node((n) => /\bsf-pager-step\b/.test(n.class ?? "") && new RegExp(`\\b${dir}\\b`).test(n.class)));
	await until("Recent's first page", () => issues() === page(0), 10_000);
	expect(tabOf("Recent").children.map((c) => c.text).join("")).toBe("60");
	expect(range()).toMatch(/^1\D+20\D+60\b/);
	expect(bar().join(" ")).toContain("pages");
	shot("recent-page-1");
	step("next");
	await until("the second page", () => issues() === page(20) && /^21\D+40\D+60\b/.test(range()), 5_000);
	ctl("key", "ArrowRight");
	await until("the third page, by →", () => issues() === page(40) && /^41\D+60\D+60\b/.test(range()), 5_000);
	shot("recent-page-3");
	ctl("key", "ArrowRight"); // the last page: it stays
	await polls(1);
	expect(issues()).toBe(page(40));
	step("prev");
	await until("back to the second page", () => issues() === page(20), 5_000);
	ctl("key", "ArrowLeft");
	await until("back to the first page, by ←", () => issues() === page(0) && /^1\D+20\D+60\b/.test(range()), 5_000);
	// roundhouse#jvww: a row selected on page 1 isn't on page 2: → drops it with its card, and ↓ then takes page 2's first row
	click(cellOf("o57"));
	await until("o57's card", () => cardWith("o57") !== null, 5_000);
	ctl("key", "ArrowRight");
	await until("page 2 with nothing selected", () => issues() === page(20) && cardWith("o57") === null && shown().includes("No session selected"), 5_000);
	ctl("key", "ArrowDown");
	await until("page 2's first row selected", () => cardWith("o39") !== null, 5_000);
}, 60_000);

// Eta runs two sessions, e1 and e2, each in a tab of the Tern session "agents" where a fake omp (a shell
// command named omp, typed into the tab's shell: serve lists only a typed omp as an agent, where Tern lists the
// loop's, its tab's program) waits for input: paused progress (OSC 9;4;4) is waiting_input
// to Tern. It logs each line it's given, and INT for the Ctrl-C that closes an open question.
test("palette: Answer waiting agent and Next waiting agent show only while a loop session's agent waits; Answer reaches it, Next cycles through their tabs, Add project opens the block's picker; the two keys run their commands", async () => {
	const eta = repo("eta");
	owner(eta, 2);
	board(eta, {});
	setProjects(eta.dir);
	const bin = join(tmp, "agent-bin");
	mkdirSync(bin, { recursive: true });
	writeFileSync(join(bin, "omp"), `#!/bin/sh\ntrap 'echo INT >> agent.log' INT\nprintf '\\033]9;4;4;0\\007'\nwhile :; do IFS= read -r line && echo "$line" >> agent.log; done\n`, { mode: 0o755 });
	const [a, b] = ["e1", "e2"].map((id) => { const d = join(eta.dir, id); mkdirSync(d); return d; });
	const paneA = await shellIn(a, ["session", "new", "agents"]);
	const paneB = await shellIn(b);
	running(eta, { runId: "r1", id: "e1", title: "Eta one", tab: String(paneA) });
	running(eta, { runId: "r2", id: "e2", role: "evaluator", title: "Eta two", tab: String(paneB) });
	ctl("session", "switch", "Default");
	// a session made after start-up stops open blocks from polling (see zeta's test): the key opens a new one
	ctl("key", "Control+Alt+Shift+r");
	await until("the block's eta sessions", () => block().includes("Eta one") && block().includes("Eta two"), 10_000); // Title hides last
	expect(ctl("state").focused.label).toStartWith("Roundhouse");
	const home = ctl("state").focused.id;

	// The palette's rows for "Roundhouse": the match is drawn apart from the rest of a row's label, so a row
	// is all the text under its label. None for a waiting agent while none waits.
	const toast = () => texts(/\btoast\b/).join(" | ");
	const paletteRows = () => {
		ctl("plugins", "run", "palette");
		ctl("type", '"Roundhouse"');
		const rows = nodes(/\btn-pal\b/).filter((n) => /\bck-label\b/.test(n.class ?? "")).map((n) => {
			const t = [];
			has(n, (c) => { if (c.text) t.push(c.text); return false; });
			return t.join(" ");
		});
		ctl("key", "Escape");
		return rows;
	};
	const listed = (rows, title) => rows.some((r) => r.includes(title));
	let rows = paletteRows();
	expect(listed(rows, "Add project…")).toBe(true);
	expect(listed(rows, "Answer waiting agent…")).toBe(false);
	expect(listed(rows, "Next waiting agent")).toBe(false);

	for (const [dir, pane] of [[a, paneA], [b, paneB]]) {
		ctl("session", "switch", "agents");
		ctl("plugins", "run", `goto_tab:${pane === paneA ? 1 : 2}`);
		await until(`the shell in ${dir}`, () => ctl("state").focused.id === pane, 5_000);
		ctl("type", JSON.stringify(`PATH=${bin}:$PATH; omp`));
		ctl("key", "Enter");
		await until(`omp running in ${dir}`, () => /omp/.test(JSON.stringify(ctl("state").focused.running ?? "")), 10_000);
	}
	ctl("session", "switch", "Default");
	await until("both agents waiting, as the palette shows", () => {
		rows = paletteRows();
		return listed(rows, "Answer waiting agent…") && listed(rows, "Next waiting agent");
	}, 20_000);
	ctl("plugins", "run", "palette");
	ctl("type", '"Roundhouse"');
	ctl("shot", "palette-waiting");
	ctl("key", "Escape");

	// Next waiting agent's key: the focused block's pane is newer than both, so e1's tab, then e2's, then e1's again.
	const shows = (pane) => { const st = ctl("state"); return st.focused.id === pane && st.sessions.find((x) => x.current).name === "agents"; };
	for (const [pane, what] of [[paneA, "e1's tab"], [paneB, "e2's tab"], [paneA, "e1's tab again"]]) {
		ctl("key", "Control+Alt+Shift+n");
		await until(`Next to show ${what}`, () => shows(pane), 5_000);
	}
	ctl("shot", "next-waiting");

	// Answer waiting agent: a pick of both, by issue and role under the project; e2's gets the answer.
	ctl("session", "switch", "Default");
	await until("the block again", () => ctl("state").focused.id === home, 5_000);
	ctl("plugins", "run", "plugin.roundhouse.answer");
	await until("the pick", () => texts().includes("e1 (generator)") && texts().includes("e2 (evaluator)"), 5_000);
	ctl("shot", "answer-pick");
	ctl("type", '"e2"');
	ctl("key", "Enter");
	await until("the answer prompt", () => JSON.stringify(ctl("tree")).includes("Answer e2's agent"), 5_000);
	ctl("type", '"Keep the old flag"');
	ctl("key", "Enter");
	await until("the answer toast", () => toast().includes("Answered e2's agent"), 5_000);
	const log = (dir) => (existsSync(join(dir, "agent.log")) ? readFileSync(join(dir, "agent.log"), "utf8") : "");
	await until("e2's agent to get it", () => log(b).includes("Keep the old flag") && log(b).includes("INT"), 5_000);
	expect(log(a)).toBe("");

	// The block's answer field: e1's answer goes once; then the block's main.ask, which a roundhouse://answer link
	// makes the window deliver, is gone, so the same link opened again (stale, or one in drawn text) delivers nothing.
	await showView("Sessions");
	const draft = () => { const n = node((x) => /\bsf-ed-text\b/.test(x.class ?? "")); return n ? n.text ?? "" : null; };
	let clicked = 0; // a click a redraw loses is repeated, as showView's
	await until("e1's answer field", () => {
		if (draft() === "") return true;
		const cell = cellOf("e1");
		if (cell && Date.now() - clicked > 1_000) { click(cell); clicked = Date.now(); }
		return false;
	}, 10_000);
	ctl("type", '"Use the block"');
	await until("the typed answer", () => draft() === "Use the block", 5_000);
	ctl("key", "Meta+Enter");
	await until("e1's agent to get it", () => log(a).includes("Use the block"), 20_000);
	await until("the draft gone", () => draft() !== "Use the block", 10_000);
	// main.ask as the window reads it (cx.session:surface, here through Carly's window Lua)
	ctl("carly", "open");
	ctl("carly", "lua", JSON.stringify(`local t = cx.session:surface(${home}, { root = "main.ask", max_chars = 64000 })
local s = if type(t) == "table" then tern.json.encode(t) else tostring(t)
return if string.find(s, "Use the block", 1, true) then "ask still there" else "no ask"`));
	ctl("carly", "last", JSON.stringify("no ask"));
	ctl("carly", "close");
	expect(log(a).split("\n").filter((l) => l === "Use the block")).toHaveLength(1);

	// Add project: the block opens with its picker.
	ctl("plugins", "run", "plugin.roundhouse.add");
	await until("the Add project picker", () => texts().includes("Other folder…"), 10_000);
	expect(ctl("state").focused.label).toStartWith("Roundhouse");
	ctl("shot", "add-project");
	ctl("key", "Escape");
	ctl("close");
	// no agent waits after this: later tests' toasts stay theirs
	for (const f of ["r1", "r2"]) unlinkSync(eta.state(`runs/${f}.json`));
	Bun.spawnSync(["pkill", "-f", join(bin, "omp")]);
}, 120_000);

// epsilon's loop (a shell standing in for it, which logs each SIGUSR2) has two issues waiting on you. Needs you
// lists them; a reply typed into the selected one's card goes out as yours and the issue leaves the list; a reply whose
// label removal fails shows the error, keeps the draft, and sending it again posts nothing twice. No project card has
// a Waiting on you table of its own.
test("Needs you lists what's waiting on you and sends your reply from its card; a failed reply keeps it for a retry", async () => {
	const eps = repo("epsilon"), now = Date.now();
	const woke = join(eps.dir, "woke.log");
	const fakeLoop = Bun.spawn(["sh", "-c", `trap 'echo usr2 >> "$0"' USR2; while [ -d "\${0%/*}" ]; do sleep 0.1; done`, woke]); // ends with its repo
	try {
		eps.put("loop.lock/owner.json", { pid: fakeLoop.pid, protocol: 2, token: "t", slots: 1 });
		const asked = (id, body, mins, created) => ({ short_id: id, title: `Name the ${id} thing`, status: "open", labels: ["needs-human"], created_at: created, metadata: {}, comments: [{ author: "evaluator", body, created_at: new Date(now - mins * 60_000).toISOString() }] });
		const kataFile = join(eps.dir, "fake-kata.json"), kataLog = join(eps.dir, "fake-kata.log");
		writeFileSync(kataFile, JSON.stringify({ issues: { h1: asked("h1", "Which name should the parser use?", 7, "2026-01-01T00:00:00Z"), h2: asked("h2", "Keep the old flag?", 3, "2026-01-02T00:00:00Z") } }));
		const kata = () => JSON.parse(readFileSync(kataFile, "utf8")).issues;
		const calls = (re) => (existsSync(kataLog) ? readFileSync(kataLog, "utf8").split("\n").filter((l) => re.test(l)).length : 0);
		setProjects(eps.dir);
		await shellIn(eps.dir);
		ctl("plugins", "run", "plugin.roundhouse.loops");
		const block = () => texts(MAIN), shown = () => block().join("\n");
		await showView("Projects"); // the project's card holds no Waiting on you table; its row counts them
		await until("epsilon's card", () => cardOf("epsilon") !== null && textsIn(projectRow("epsilon")).includes("2"), 10_000);
		expect(shown()).not.toContain("Waiting on you");
		expect(shown()).not.toContain("Which name should the parser use?");
		await showView("Needs you");
		await until("epsilon's waiting issues", () => block().includes("Which name should the parser use?"), 10_000);
		expect(ctl("state").focused.label).toContain("2 need you");
		for (const t of ["question", "epsilon", "h1", "Which name should the parser use?", "7m", "h2", "Keep the old flag?", "3m"]) expect(shown()).toContain(t);
		shot("waiting");

		const row = cellOf;
		const draft = () => { const n = node((x) => /\bsf-ed-text\b/.test(x.class ?? "")); return n ? n.text ?? "" : null; };
		// selecting h1 shows its card with its question and reply field, focused (its caret live); an empty reply sends nothing
		click(row("h1"));
		await until("h1's reply field", () => draft() === "");
		for (const t of ["Name the h1 thing", "epsilon · waiting on you", "evaluator · 7m ago"]) expect(shown()).toContain(t);
		expectKvColumns(cardWith("Asked"));
		const one = (sel) => ctl("tree", sel).nodes[0];
		await until("the field focused", () => /\bfocused\b/.test(one(".sf-editor").class), 5_000);
		expect(shown()).toContain("Reply to h1");
		// with the field open, the bar names its keys only, and the field no longer says Esc closes itself
		await until("the field's keys", () => bar().join(" ").replace(/\s+/g, " ").trim() === "⌘↵ send esc closes", 5_000); // the Esc keycap draws as esc
		expect(region(/\bsf-main\b/).map((n) => n.text.trim())).not.toContain("Esc closes");
		shot("bar-reply-field");
		ctl("key", "Meta+Enter");
		await polls(1); // a poll since: an empty reply sent nothing
		expect(calls(/^(comment|label)/)).toBe(0);
		// The block's native editing: a double-click selects a word and typing replaces only it; a click
		// places the caret, typing inserts there and Backspace deletes the character before it.
		const caretX = () => one(".sf-caret").rect[0];
		const typed = async (text, want) => { ctl("type", JSON.stringify(text)); await until(`the draft "${want}"`, () => draft() === want, 5_000).catch((e) => { throw new Error(`${e.message}; it reads "${draft()}"`); }); };
		await typed("Use the lnog", "Use the lnog");
		const wordEnd = caretX();
		await typed(" name", "Use the lnog name");
		const y = String(one(".sf-ed-text").rect[1] + 8);
		ctl("dblclick", String(wordEnd - 4), y);
		await until("lnog selected", () => one(".sf-ed-sel")?.text === "lnog", 5_000);
		await typed("short", "Use the short name");
		const shortEnd = caretX();
		const text = one(".sf-ed-text").rect;
		ctl("click", String(text[0] + text[2] - 4), y); // right of the line: the caret goes to its end
		await until("the caret at the end", () => caretX() > shortEnd + 10, 5_000);
		ctl("click", String(shortEnd - 1), y); // inside short's last letter, nearer its end
		await until("the caret after short", () => Math.abs(caretX() - shortEnd) < 1, 5_000);
		await typed("estX", "Use the shortestX name");
		ctl("key", "Backspace");
		await until("X deleted", () => draft() === "Use the shortest name", 5_000);
		shot("reply");
		// Send sits inside the reply editor, the one primary on screen, with no Send row of its own
		expect(sends()).toEqual({ all: 1, inEditor: 1 });
		expect(primaries()).toEqual([expect.stringContaining("Send")]);
		click(node((n) => /\bsf-btn-label\b/.test(n.class ?? "") && n.text === "Send"));
		let start = Date.now();
		await until("h1 to leave the list", () => !row("h1"), 5_000);
		const took = { replyLeavesList: Date.now() - start };
		expect(kata().h1.comments.at(-1)).toMatchObject({ author: "human", body: "Use the shortest name" });
		expect(kata().h1.labels).toEqual([]);
		expect(existsSync(eps.state("replied/h1"))).toBe(true); // the loop clears its counters from this
		await until("the loop woken", () => existsSync(woke) && readFileSync(woke, "utf8").includes("usr2"));
		// a poll since the reply (one starts as it's sent) turns the title to one; under load that can take a while
		await until("the title to count one", () => ctl("state").focused.label.includes("1 needs you"));
		await until("h1's card gone with it", () => !block().includes("Name the h1 thing"), 10_000); // and that poll left it gone

		// the label removal fails: the error shows and the draft stays; sending again posts nothing twice
		writeFileSync(join(eps.dir, "fail-label-rm"), "");
		click(row("h2"));
		await until("h2's reply field", () => draft() === "");
		expect(one(".sf-editor").class).toMatch(/\bfocused\b/);
		ctl("type", '"Drop it"');
		await until("the typed draft", () => draft() === "Drop it");
		ctl("key", "Meta+Enter");
		await until("the failure", () => shown().includes("removing needs-human failed"), 10_000);
		expect(shown()).toContain("kata: label rm failed");
		expect(draft()).toBe("Drop it");
		expect(block()).toContain("Name the h2 thing");
		shot("failed");
		unlinkSync(join(eps.dir, "fail-label-rm"));
		ctl("key", "Meta+Enter");
		start = Date.now();
		await until("h2 to leave the list", () => !row("h2"), 5_000);
		took.retryLeavesList = Date.now() - start;
		expect(calls(/^comment h2 /)).toBe(1);
		expect(kata().h2.comments.filter((c) => c.author === "human").map((c) => c.body)).toEqual(["Drop it"]);
		expect(kata().h2.labels).toEqual([]);
		await until("the waiting count gone", () => !/needs? you/.test(ctl("state").focused.label));
		shot("answered");
		if (process.env.TERN_SHOTS) writeFileSync(join(shots, "reply-took.json"), JSON.stringify(took, null, 2));

		// a session whose agent waits for input (the window's kv `agents` and `asked`, faked here): selecting
		// it in Sessions opens its answer field in its card, with Send inside that editor too
		running(eps, { runId: "ra", id: "a9", title: "Ask the agent", tab: "9999" });
		// a markdown link in what an agent or a comment says is drawn as written: text, never a link the block opens
		const mdA9 = "Which parser name should I use? See [x](roundhouse://answer/1).", mdH3 = "Ship it as is? See [x](roundhouse://answer/1).";
		setKv({ agents: { 9999: "waiting_input" }, asked: { 9999: mdA9 } });
		await showView("Sessions");
		await until("a9's row", () => block().includes("Ask the agent"), 10_000);
		click(row("a9"));
		await until("a9's answer field", () => shown().includes("Which parser name should I use?") && draft() === "", 5_000);
		expect(cardWith(mdA9)).not.toBeNull();
		expect(sends()).toEqual({ all: 1, inEditor: 1 });
		expect(primaries()).toEqual([expect.stringContaining("Send")]);
		expect(texts(MAIN)).toContain("Show tab"); // the card's, beside the field
		shot("answer-field-send");

		// Needs you across three projects: epsilon's new question and its agent asking, eta's blocked run, theta's
		// session the loop's watch says looks stuck; each card acts on its kind
		const eta = repo("eta"), theta = repo("theta");
		owner(eta, 1); board(eta, {});
		eta.put("runs/rb.json", { runId: "rb", id: "e1", role: "generator", title: "Claimed twice", state: "blocked", reason: "claim intent left by a crashed loop", start: now - 9 * 60_000 });
		owner(theta, 1); board(theta, { alerts: { rt: "stuck" } });
		running(theta, { runId: "rt", id: "t7", title: "Quiet one" });
		const k = JSON.parse(readFileSync(kataFile, "utf8"));
		k.issues.h3 = asked("h3", mdH3, 2, "2026-01-03T00:00:00Z");
		writeFileSync(kataFile, JSON.stringify(k));
		setProjects(eps.dir, eta.dir, theta.dir);
		await showView("Needs you");
		const kinds = () => ["question", "agent asks", "alert", "blocked"].filter((x) => block().includes(x));
		await until("all four kinds", () => kinds().length === 4 && block().includes("e1") && block().includes("t7"), 10_000);
		for (const t of ["Ship it as is?", "Which parser name should I use?", "looks stuck: no activity from its agent for a while", "claim intent left by a crashed loop", "eta", "theta"]) expect(shown()).toContain(t);
		shot("needs-you");
		click(row("e1"));
		await until("e1's clear steps", () => shown().includes("Release only a claim you have proven"), 5_000);
		shot("needs-you-blocked");
		click(row("t7"));
		await until("t7's alert in its card", () => block().filter((t) => t.trim() === "looks stuck: no activity from its agent for a while").length >= 2 && shown().includes("Quiet one"), 5_000);
		shot("needs-you-alert");
		click(row("a9"));
		await until("a9's answer field in Needs you", () => draft() === "" && shown().includes("its agent asks"), 5_000);
		click(row("h3"));
		await until("h3's question in its card, as written", () => cardWith(mdH3) !== null, 5_000);
		// resolved: the blocked run cleared and the alert gone leave the list at the next poll
		rmSync(eta.state("runs/rb.json"));
		board(theta, {});
		await until("e1 and t7 to leave", () => !row("e1") && !row("t7"), 10_000);
		expect(kinds()).toEqual(["question", "agent asks"]);
		shot("needs-you-resolved");
		// Carly's loops export: a 5000-character question and why reach it cut to 200 characters
		const k4 = JSON.parse(readFileSync(kataFile, "utf8"));
		k4.issues.h4 = { ...asked("h4", "q".repeat(5000), 1, "2026-01-04T00:00:00Z"), metadata: { "work.attention_msg": "w".repeat(5000) } };
		writeFileSync(kataFile, JSON.stringify(k4));
		await until("h4 listed", () => row("h4"), 10_000);
		ctl("carly", "open");
		ctl("carly", "lua", JSON.stringify(`for _, l in await(plugins.roundhouse.loops()) do
	for _, x in l.needsYou do
		if x.issue == "h4" then return utf8.len(x.question) .. " " .. utf8.len(x.why) .. " " .. string.sub(x.question, 1, 3) end
	end
end
return "no h4"`));
		ctl("carly", "last", JSON.stringify("200 200 qqq"));
		ctl("carly", "close");
	} finally {
		setKv({ agents: {}, asked: {} });
		fakeLoop.kill();
	}
}, 120_000);

// tau's loop has issues t1 and t2 waiting on you, upsilon's nothing. Across a plugin reload the block keeps
// t1's half-typed reply, its selection and the Feed view's filter (tau), but not t2's reply sent before it.
// Saved state naming a row and a project that are gone by the next reload opens the block with nothing
// selected, the Feed filter on All and no error, even once they're back.
test("the block keeps drafts, the selection and the Project filter across a plugin reload; a sent reply or a row that's gone isn't restored", async () => {
	const tau = repo("tau"), ups = repo("upsilon"), now = Date.now();
	const fakeLoop = Bun.spawn(["sh", "-c", `trap : USR2; while [ -d "$0" ]; do sleep 0.1; done`, tau.dir]); // a reply wakes it with SIGUSR2; it ends with its repo
	try {
		tau.put("loop.lock/owner.json", { pid: fakeLoop.pid, protocol: 2, token: "t", slots: 1 });
		tau.put("feed.jsonl", `${JSON.stringify({ time: new Date(now - 60_000).toISOString(), level: "info", text: "tau's feed entry" })}\n`);
		ups.put("feed.jsonl", `${JSON.stringify({ time: new Date(now - 30_000).toISOString(), level: "info", text: "upsilon's feed entry" })}\n`);
		const feedShows = (filter) => filterValue() === filter && shown().includes("tau's feed entry") === (filter !== "upsilon") && shown().includes("upsilon's feed entry") === (filter !== "tau");
		const asked = (id, body) => ({ short_id: id, title: `Name the ${id} thing`, status: "open", labels: ["needs-human"], created_at: "2026-01-01T00:00:00Z", metadata: {}, comments: [{ author: "evaluator", body, created_at: new Date(now - 60_000).toISOString() }] });
		const kataFile = join(tau.dir, "fake-kata.json");
		writeFileSync(kataFile, JSON.stringify({ issues: { t1: asked("t1", "Which colour?"), t2: asked("t2", "Which size?") } }));
		const relabel = (id, labels) => { const k = JSON.parse(readFileSync(kataFile, "utf8")); k.issues[id].labels = labels; writeFileSync(kataFile, JSON.stringify(k)); };
		setProjects(tau.dir, ups.dir);
		await shellIn(tau.dir);
		ctl("plugins", "run", "plugin.roundhouse.loops");
		const row = cellOf;
		const draft = () => { const n = node((x) => /\bsf-ed-text\b/.test(x.class ?? "")); return n ? n.text ?? "" : null; };
		// a plugin reload, as an edit to the package makes one: every block restarts from what it saved
		const reload = async () => {
			const before = ctl("state").focused.id;
			ctl("plugins", "fixtures");
			await until("the reloaded block", () => ctl("state").focused.id === before && button("Add project"), 10_000);
		};
		await showView("Needs you");
		await until("tau's waiting issues", () => row("t1") && row("t2"), 10_000);

		click(row("t2"));
		await until("t2's reply field", () => draft() === "");
		ctl("type", '"Large"');
		await until("t2's draft", () => draft() === "Large");
		ctl("key", "Meta+Enter");
		await until("t2 to leave the list", () => !row("t2"), 10_000);
		click(row("t1"));
		await until("t1's reply field", () => draft() === "");
		ctl("type", '"Blue, I think, but"');
		await until("t1's draft", () => draft() === "Blue, I think, but");
		// the caret placed at the draft's start, not its end, where a restored draft without its cursor puts it
		const ed = ctl("tree", ".sf-ed-text").nodes[0].rect;
		ctl("click", String(ed[0] + 1), String(ed[1] + 8));
		await until("the caret at the start", () => Math.abs(ctl("tree", ".sf-caret").nodes[0].rect[0] - ed[0]) < 2, 5_000);
		await showView("Feed");
		await chooseProject("tau");
		await until("tau's feed alone", () => feedShows("tau"), 5_000);
		await showView("Needs you"); // t1 still selected there, its draft and caret as left
		await until("t1's draft again", () => draft() === "Blue, I think, but", 5_000);
		shot("before-reload");

		await reload();
		await until("t1's draft back", () => draft() === "Blue, I think, but", 10_000);
		ctl("type", '"Oh, "');
		await until("typing at the restored caret", () => draft() === "Oh, Blue, I think, but", 5_000).catch((e) => { throw new Error(`${e.message}; it reads "${draft()}"`); });
		expect(activeView()).toBe("Needs you"); // the view it was on
		expect(bar().join(" ")).toContain("send"); // t1 selected: the bar names its field's keys
		shot("after-reload");
		await showView("Feed");
		await until("the Feed filter kept: tau", () => feedShows("tau"), 5_000);
		await showView("Needs you");
		// t2 asks again: its field opens empty, the reply sent before the reload isn't a draft
		relabel("t2", ["needs-human"]);
		await until("t2 back", () => row("t2"), 10_000);
		click(row("t2"));
		await until("t2's reply field", () => draft() !== null && shown().includes("Reply to t2"));
		expect(draft()).toBe("");
		shot("sent-not-restored");

		// select t1 and open tau's feed again, then t1 and tau are gone by the next reload
		click(row("t1"));
		await until("t1's draft", () => draft() === "Oh, Blue, I think, but");
		relabel("t1", []);
		setProjects(ups.dir);
		await reload();
		await until("t1 gone", () => !row("t1"), 10_000);
		expect(draft()).toBeNull();
		expect(shown()).not.toContain("Can't read the loops");
		await showView("Projects");
		await until("tau's card gone", () => cardOf("tau") === null && cardOf("upsilon") !== null, 10_000);
		shot("stale-dropped");
		// back again, nothing is selected and the Feed filter is All
		relabel("t1", ["needs-human"]);
		setProjects(tau.dir, ups.dir);
		await showView("Needs you");
		await until("t1 back", () => row("t1"), 10_000);
		await polls(2); // a poll past the one that showed it
		expect(draft()).toBeNull();
		await showView("Feed");
		await until("the Feed filter on All", () => feedShows("All"), 5_000);
		shot("stale-back");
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
	const [alpha, beta, gamma] = ["alpha", "beta", "gamma"].map(repo);
	const now = Date.now();
	alpha.put("checks.json", { results: { [alpha.sha]: { status: "ok", at: now } } });
	owner(alpha, 3);
	board(alpha, { alerts: { r2: "approval" } });
	running(alpha, { runId: "r1", id: "a1", title: "Parse the config" });
	running(alpha, { runId: "r2", id: "a2", role: "evaluator", title: "Check the parser", start: now - 3 * 60_000 });
	owner(beta, 2);
	board(beta, { idle: { slots: 2, reason: "nothing is ready" } });
	beta.put("checks.json", { results: { [beta.sha]: { status: "ok", at: now } } });
	gamma.put("runs/torn.json", "{");
	ctl("plugins", "fixtures"); // loads the plugin when this test runs alone (-t), reloads it after the others
	setProjects(alpha.dir, beta.dir);
	for (const [name, path] of [["w1", join(alpha.dir, ".worktrees/w1")], ["w2", join(tmp, "alpha-w2")]])
		expect(Bun.spawnSync(["git", "worktree", "add", "-q", "-b", name, path], { cwd: alpha.dir, env: gitEnv }).exitCode).toBe(0);
	const outside = join(tmp, "outside");
	mkdirSync(outside);
	ctl("plugins", "run", "new_tab");
	await until("a new tab's shell", () => ctl("state").focused.prompt);
	if (!ctl("state").widgets?.shown) ctl("widgets", "classic");
	expect(ctl("state").widgets.shown).toBe(true);
	const line = () => texts(/\bwg-status-text\b/).join(" | ");
	const shows = async (dir, want) => {
		const end = Date.now() + patient(5_000);
		do {
			ctl("type", JSON.stringify(`cd ${dir}`));
			ctl("key", "Enter");
			await Bun.sleep(200);
			if (ctl("state").focused.cwd === dir && (want instanceof RegExp ? want.test(line()) : line() === want)) return;
		} while (Date.now() < end);
		throw new Error(`the status line in ${dir} reads "${line()}", not "${want}"`);
	};
	const alphaLine = "alpha 2/3 busy | main ✓ ok | 1 needs you | updated just now";
	await shows(alpha.dir, alphaLine);
	await shows(outside, "");
	await shows(join(alpha.dir, ".worktrees/w1"), alphaLine);
	await shows(gamma.dir, "");
	await shows(join(tmp, "alpha-w2"), alphaLine);
	await shows(beta.dir, "beta 0/2 busy | main ✓ ok | none need you | updated just now");
	shot("status-line");
	running(beta, { runId: "b2", id: "b2", title: "Another", start: Date.now() });
	await shows(beta.dir, "beta 1/2 busy | main ✓ ok | none need you | updated just now");
	// alpha's status read fails: its line says so, with the last read's age, until a read succeeds
	renameSync(alpha.state("runs"), alpha.state("runs.kept"));
	alpha.put("runs", "not a directory");
	await shows(alpha.dir, /^alpha 2\/3 busy \| stale · updated \d+s ago$/);
	shot("status-line-stale");
	rmSync(alpha.state("runs"));
	renameSync(alpha.state("runs.kept"), alpha.state("runs"));
	await shows(alpha.dir, alphaLine);
}, 60_000);

// Eta's sessions run a stand-in omp each: three in a tab's shell (typed: serve can't make a tab whose program is omp, as the loop's are) and
// one in an agent block, which is what reports an exit; a fifth runs in a tab no loop session names. kv
// `agents` follows each, and the plugin toasts none of them: Tern itself banners an agent that waits for input
// or fails (and lists it in its Needs you inbox), so a plugin toast would be the same news twice (roundhouse#sgwa).
test("Tern banners a loop session's agent waiting or failing and the plugin toasts no agent event; kv agents follows each", async () => {
	const eta = repo("eta");
	owner(eta, 4);
	board(eta, {});
	setProjects(eta.dir);
	ctl("plugins", "fixtures"); // loads the plugin when this test runs alone (-t), reloads it after the others
	const bin = join(tmp, "eta-bin");
	mkdirSync(bin, { recursive: true });
	// omp <name> works, as omp shows it in Tern (OSC 9;4 progress), then takes commands on the FIFO
	// $bin/<name>: d ends its turn (progress cleared), f ends it failed (progress error), x exits. It says it
	// works every 0.3 s until the first command: Tern can miss a report sent as the command starts.
	writeFileSync(join(bin, "omp"), `#!/bin/sh\n(while :; do printf '\\033]9;4;3\\007'; sleep 0.3; done) & t=$!\ntrap 'kill $t 2>/dev/null' EXIT\n` +
	`while read c < "${bin}/$1"; do kill $t 2>/dev/null && wait $t 2>/dev/null; case $c in\n` +
		`d) printf '\\033]9;4;0\\007';;\nf) printf '\\033]9;4;2\\007';;\nw) printf '\\033]9;4;4\\007';;\n*) exit 0;;\nesac; done\n`, { mode: 0o755 });
	const send = (name, c) => expect(Bun.spawnSync(["sh", "-c", `echo ${c} > "${join(bin, name)}"`]).exitCode).toBe(0);
	const fifo = (name) => expect(Bun.spawnSync(["mkfifo", join(bin, name)]).exitCode).toBe(0);
	const kv = () => JSON.parse(readFileSync(join(tmp, "config/plugin-data/roundhouse/kv.json"), "utf8"));
	const agent = (pane) => (kv().agents ?? {})[pane];
	// serve's window ticks only while something draws: each look draws a frame first, so a missed event
	// still reaches kv `agents` at the window's next tick.
	const drawn = (ok) => () => { ctl("wait", "100"); return ok(); };
	const settles = async (what, pane, state) => {
		try { await until(what, drawn(() => agent(pane) === state), 10_000); }
		catch (err) { throw new Error(`${err.message}: pane ${pane} reads ${agent(pane)}; kv agents ${JSON.stringify(kv().agents)}; focused ${JSON.stringify(ctl("state").focused)}`); }
	};
	const agentIn = async (name) => {
		fifo(name);
		const pane = await shellIn(eta.dir);
		ctl("type", JSON.stringify(`export PATH=${bin}:$PATH`));
		ctl("key", "Enter");
		await Bun.sleep(300);
		ctl("type", JSON.stringify(`exec omp ${name}`));
		ctl("key", "Enter");
		await settles(`omp ${name} working`, pane, "working");
		return pane;
	};
	const g = await agentIn("g"), d = await agentIn("d"), out = await agentIn("o"), c = await agentIn("c");
	// Some commands take effect but answer only on a frame serve doesn't draw while idle: they time out.
	const unanswered = (...args) => { try { ctl(...args); } catch (err) { if (!/timed out/.test(err.message)) throw err; } };
	// The agent block runs omp x beside c's shell.
	fifo("x");
	unanswered("agent-command", JSON.stringify(`${join(bin, "omp")} x`));
	ctl("plugins", "run", "new_agent_block");
	await until("the agent block", () => ctl("state").focused.id !== c, 10_000);
	const x = ctl("state").focused.id;
	await settles("the block's omp x working", x, "working");
	running(eta, { runId: "e1", id: "e1", title: "Eta builds", tab: String(g) });
	running(eta, { runId: "e2", id: "e2", role: "evaluator", title: "Eta checks", tab: String(d) });
	running(eta, { runId: "e3", id: "e3", title: "Eta closes", tab: String(c) });
	running(eta, { runId: "e4", id: "e4", title: "Eta exits", tab: String(x) });
	await until("eta's sessions in kv tower", () => [g, d, c, x].every((p) => kv().tower?.sessions?.[p]), 30_000);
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
	// The toasts that show within 4.5 s: well past the window's next look at its agents (250 ms).
	const shownWithin = async () => {
		const seen = [];
		for (const end = Date.now() + 4_500; Date.now() < end; await Bun.sleep(150)) {
			const t = toast();
			if (t && t !== seen.at(-1)) seen.push(t);
		}
		return seen;
	};

	send("x", "x"); // exited
	await settles("the block's agent gone", x, undefined);
	expect(await shownWithin()).toEqual([]);
	ctl("plugins", "run", "close_pane"); // the exited block
	await until("the block closed", () => ctl("state").focused.id === c, 10_000);
	unanswered("confirm-close", "never"); // no "Close block?" over the shots below
	unanswered("tab", "close"); // closed: c's tab, with omp running in its shell
	await settles("c's agent gone", c, undefined);
	unanswered("key", "Escape"); // the "Close block?" serve still draws for c's closed tab
	expect(await shownWithin()).toEqual([]);
	send("d", "d"); // the turn ends
	await settles("d's turn over", d, "idle");
	expect(await shownWithin()).toEqual([]);
	send("o", "f"); // failed, outside any loop session
	await settles("the outside agent's turn over", out, "idle");
	expect(await shownWithin()).toEqual([]);

	// Tern's own banners (its notification engine, not a plugin toast): their texts, the tab's title then the state
	const banners = () => {
		const out = [];
		const walk = (n, keep) => {
			if (Array.isArray(n)) n.forEach((c) => walk(c, keep));
			else if (n && typeof n === "object") {
				keep ||= /\btn-bn\b/.test(n.class ?? "");
				if (keep && n.text) out.push(n.text);
				walk(n.children, keep);
			}
		};
		walk(ctl("tree").tree, false);
		return out.join(" | ");
	};
	// A loop session's agent waiting for input, then one failing: Tern banners each, the plugin toasts neither.
	send("d", "w");
	await settles("d waiting", d, "waiting_input");
	await until("Tern's banner for d waiting", drawn(() => banners().includes("exec omp d | Waiting for you")), 10_000);
	ctl("shot", "agent-waiting");
	expect(await shownWithin()).toEqual([]);
	send("g", "f");
	await settles("g's turn over", g, "idle");
	await until("Tern's banner for g failing", drawn(() => banners().includes("exec omp g | Failed")), 10_000);
	ctl("shot", "agent-failed");
	expect(await shownWithin()).toEqual([]);
	for (const name of ["g", "d", "o"]) send(name, "x"); // each omp was exec'd: its exit ends its tab's shell
}, 180_000);

// Tab titles: a loop session's tab (named as the loop names it, and listed by tabs' run records) whose agent
// waits for input reads "<name> · needs you", and goes back when the agent works again. A session's tab the
// user renamed, and a tab that is no session's, keep their titles while their agents wait. The agents are a
// fake omp typed at each tab's prompt: Tern reads its state from OSC 9;4 progress (paused: waiting_input),
// which it prints from the file named by its argument whenever that changes.
test("a loop session's tab title says when its agent needs you; renamed and other tabs keep theirs", async () => {
	const tabs = repo("tabs"), bin = join(tmp, "agent-bin");
	owner(tabs, 3);
	board(tabs, {});
	setProjects(tabs.dir);
	ctl("plugins", "fixtures"); // loads the plugin when this test runs alone (-t), reloads it after the others
	mkdirSync(bin, { recursive: true });
	writeFileSync(join(bin, "omp"), `#!/bin/sh\nlast=\nwhile :; do s=$(cat "$1" 2>/dev/null); [ "$s" = exit ] && printf '\\033]9;4;0;0\\007' && exit 0; [ -n "$s" ] && [ "$s" != "$last" ] && printf '\\033]9;4;%s;50\\007' "$s" && last=$s; sleep 0.1; done\n`, { mode: 0o755 });
	const agents = [];
	const agentIn = async (name, state) => {
		const pane = await shellIn(tabs.dir);
		if (name) ctl("rename", JSON.stringify(name));
		const file = join(bin, `state-${pane}`);
		writeFileSync(file, state);
		ctl("type", JSON.stringify(`PATH=${bin}:$PATH; omp ${file}`));
		ctl("key", "Enter");
		agents.push(file);
		return { pane, set: (s) => writeFileSync(file, s) };
	};
	const ours = await agentIn("Name the thing · generator", "1");
	running(tabs, { runId: "k1", id: "k1", title: "Name the thing", tab: String(ours.pane) });
	const renamed = await agentIn("my tab", "4");
	running(tabs, { runId: "k2", id: "k2", title: "Renamed", tab: String(renamed.pane) });
	await agentIn(null, "4"); // a tab that is no session's
	// the titles the tab strip draws (ctl state's tabs give Tern's own, before any formatter)
	const titles = () => {
		const out = [];
		const walk = (n, keep) => {
			if (Array.isArray(n)) n.forEach((c) => walk(c, keep));
			else if (n && typeof n === "object") {
				keep ||= /\btb-tabs\b/.test(n.class ?? "");
				if (keep && /\bnm\b/.test(n.class ?? "") && n.text) out.push(n.text);
				walk(n.children, keep);
			}
		};
		walk(ctl("tree").tree, false);
		return out;
	};
	// serve's window runs its timers only while it draws: wait advances its clock. A harness deadline (patient), as
	// until's: the title follows a `roundhouse tower` poll, which a loaded machine slows far past its quiet 2-3 s.
	const titled = async (what, ok) => {
		const end = Date.now() + patient(30_000);
		do {
			if (ok(titles())) return;
			ctl("wait", "500");
			await Bun.sleep(300);
		} while (Date.now() < end);
		throw new Error(`${what}: the tabs read ${JSON.stringify(titles())}`);
	};
	// the last three tabs are this test's; the others (the Roundhouse block's among them) have titles of their own
	const ours3 = () => titles().slice(-3);
	await titled("the three tabs' titles", () => { const [a, b, c] = ours3(); return a === "Name the thing · generator" && b === "my tab" && c.includes("omp "); });
	const [, mine, others] = ours3();
	ours.set("4");
	await titled("ours needing you", () => ours3()[0] === "Name the thing · generator · needs you");
	expect(ours3()).toEqual(["Name the thing · generator · needs you", mine, others]);
	ctl("shot", "tab-needs-you");
	ours.set("1");
	await titled("ours back", () => ours3()[0] === "Name the thing · generator");
	expect(ours3()).toEqual(["Name the thing · generator", mine, others]);
	ctl("shot", "tab-back");
	// the three tabs are the last ones: end each agent, then close its tab
	for (const f of agents) writeFileSync(f, "exit");
	for (let i = 0; i < 3; i++) {
		ctl("tab", String(ctl("state").tabs.length));
		ctl("ready");
		ctl("close");
	}
}, 120_000);

// Real loops (test/loop-fixture.js: the real bin/roundhouse with fake kata, tern and omp) in "aardvark" and
// "aardvark2", each with a shell in it. The block's controls, in the selected project's card's action row, drive them
// as `roundhouse --pause/--resume/--stop [--now]` would.
test("Pause and Resume hold and free a loop's admission; Stop asks in a confirm strip in the dock, then drains or exits it; a session row's right-click menu offers what can run there and does what s and p do", async () => {
	const block = () => texts(MAIN);
	const button = (label) => node((n) => /\bsf-btn-label\b/.test(n.class ?? "") && n.text === label);
	const row = cellOf;
	// what one project shows in the Projects view: its row and its card, selected
	const section = (name) => cardText(name).split("\n");
	const took = {};
	const lf = await fixture({}, { name: "aardvark" }), lf2 = await fixture({}, { name: "aardvark2" });
	const launches = (fx) => fx.lines("tern.log").filter((l) => /^tern new /.test(l)).map((l) => /roundhouse-next (\w+ \w+)/.exec(l)[1]);
	const kata = (fx, change) => { const s = JSON.parse(readFileSync(fx.f("kata.json"), "utf8")); change(s); writeFileSync(fx.f("kata.json"), JSON.stringify(s)); };
	try {
		const loop = startLoop(lf, ["--slots", "2"]);
		await waitFor(lf, "g1 to start", () => existsSync(lf.f("omp-g1.started")));
		setProjects(lf.repo, lf2.repo);
		await shellIn(lf.repo);
		ctl("plugins", "run", "plugin.roundhouse.loops");
		const A = () => section("aardvark"), B = () => section("aardvark2");
		await showView("Projects");
		await until("aardvark's controls", () => A().includes("Pause") && A().includes("Stop"), 10_000);
		expect(A()).not.toContain("Stop now");
		// its buttons are in its card's action row, the card's only one
		expect(cardsIn(MAIN)).toBe(1);
		shot("controls");

		// Pause: the section says paused and the loop launches nothing: not g1's evaluator, not the ready g2
		click(button("Pause"));
		await until("aardvark paused", () => A().includes("paused") && A().includes("Resume"), 5_000);
		expect(existsSync(join(lf.repo, ".git/roundhouse/paused"))).toBe(true);
		kata(lf, (s) => { s.issues.g2 = { short_id: "g2", title: "Issue two", status: "open", labels: [], owner: null, priority: 1, created_at: "2026-01-02T00:00:00Z", metadata: {} }; });
		const m = lf.mark();
		lf.release();
		await waitFor(lf, "g1 to be finalized", () => lf.jsonl().length === 1);
		unlinkSync(lf.f("release-g1")); // g1's evaluator, once launched, waits
		await lf.rounds("admit", 1, m); // the admission g1's end runs, paused
		await polls(1);
		expect(launches(lf)).toEqual(["generator g1"]);
		expect(A()).toContain("paused");
		shot("paused");

		// Resume: the loop launches again and the section stops saying paused
		let start = Date.now();
		click(button("Resume"));
		await until("aardvark resumed", () => !A().includes("paused") && A().includes("Pause") && launches(lf).length === 3, 10_000);
		took.resumeLaunches = Date.now() - start;
		expect(launches(lf).slice(1).sort()).toEqual(["evaluator g1", "generator g2"]);
		await until("both sessions shown", () => A().includes("2/2 busy"), 5_000);

		// Stop opens one strip in the dock (not the card): its question, what each choice does to the running
		// sessions, Cancel, Let them finish (on ↵) and Stop now; Cancel changes nothing
		const asks = (name) => bar().includes(`Stop ${name}'s loop?`);
		const strip = () => bar().join(" ");
		const enterOn = () => { const b = bar(), at = b.indexOf("⏎"); return at > 0 ? b[at - 1] : null; }; // the ⏎ keycap follows its button's label
		click(button("Stop"));
		await until("Stop's strip", () => asks("aardvark"), 5_000);
		expect(enterOn()).toBe("Let them finish");
		for (const t of ["g1 (evaluator)", "g2 (generator)", "finish first, then exits", "keep running without a loop", "Cancel", "Let them finish", "Stop now"]) expect(strip()).toContain(t);
		expect(A().join(" ")).not.toContain("loop?");
		shot("stop-asks");
		click(button("Cancel"));
		await until("the strip gone", () => !asks("aardvark"), 5_000);
		await polls(2);
		expect(A()).not.toContain("draining");
		expect(loop.p.exitCode).toBeNull();
		expect(existsSync(lf.f("omp-g2.started"))).toBe(true);

		// A right-click on a session row (not selected) offers the actions its keys can run there, then Copy row;
		// a choice selects the row and does what its key does. g2 has no evidence folder: Open evidence is left out.
		await showView("Sessions");
		const items = () => nodes().filter((n) => n.role === "menuitem").map((n) => n.text);
		// by its title: the one column a selected row's card leaves room for
		const titled = (title) => node((n) => /\bsf-tbl-t\b/.test(n.class ?? "") && n.text === title);
		const rightClick = async (title) => {
			await until(`${title}'s row`, () => titled(title), 5_000);
			const n = titled(title);
			ctl("click", String(n.rect[0] + n.rect[2] / 2), String(n.rect[1] + n.rect[3] / 2), "right");
			await until(`${title}'s menu`, () => items().includes("Copy row"), 5_000);
			return items();
		};
		const choose = async (label) => {
			click(nodes().find((n) => n.role === "menuitem" && n.text === label));
			await until("the menu closed", () => items().length === 0, 5_000);
		};
		expect(await rightClick("Issue two")).toEqual(["Show tab", "Open issue", "Pause loop", "Stop loop", "Copy row"]);
		shot("row-menu");
		await choose("Stop loop"); // as s: Stop's strip with Let them finish on ↵
		await until("Stop's strip from the menu", () => asks("aardvark"), 5_000);
		expect(enterOn()).toBe("Let them finish");
		ctl("key", "Escape");
		await until("the strip gone", () => !asks("aardvark"), 5_000);
		await rightClick("Issue two");
		await choose("Pause loop"); // as p
		await until("paused from the menu", () => existsSync(join(lf.repo, ".git/roundhouse/paused")), 5_000);
		await polls(2); // one started after the pause: the menu is drawn from what the last poll saw
		expect(await rightClick("Issue two")).toContain("Resume loop");
		await choose("Resume loop");
		await until("resumed from the menu", () => !existsSync(join(lf.repo, ".git/roundhouse/paused")), 5_000);
		await showView("Projects");
		await until("aardvark running again", () => !A().includes("paused") && A().includes("Pause"), 5_000);

		// s on a selected session row opens it with Let them finish on ↵: the section says draining until the
		// loop exits, then shows the project as stopped
		await showView("Sessions");
		click(titled("Issue two")); // selected already (the menu's choices select it): its card leaves only the title
		ctl("type", '"s"');
		await until("Stop's strip again", () => asks("aardvark"), 5_000);
		expect(enterOn()).toBe("Let them finish");
		shot("stop-asks-s");
		ctl("key", "Enter");
		await showView("Projects");
		await until("aardvark draining", () => A().includes("draining"), 5_000);
		expect(asks("aardvark")).toBe(false);
		shot("draining");

		// while it drains, Stop's strip offers only Stop now; s opens nothing, ⇧S does; Esc cancels
		click(button("Stop"));
		await until("the draining strip", () => asks("aardvark"), 5_000);
		expect(enterOn()).toBe("Stop now");
		expect(strip()).not.toContain("Let them finish");
		shot("draining-asks");
		ctl("key", "Escape");
		await until("the strip gone", () => !asks("aardvark"), 5_000);
		await showView("Sessions");
		click(titled("Issue two"));
		ctl("type", '"s"');
		await polls(1);
		expect(asks("aardvark")).toBe(false);
		ctl("type", '"S"');
		await until("⇧S's draining strip", () => asks("aardvark"), 5_000);
		expect(strip()).not.toContain("Let them finish");
		ctl("key", "Escape");
		await until("the strip gone", () => !asks("aardvark"), 5_000);
		await showView("Projects");
		await lf.rounds("pause", 3); // the loop's own rounds go on: still draining
		expect(loop.p.exitCode).toBeNull(); // its sessions finish first
		expect(A()).toContain("draining");
		lf.release("g1");
		lf.release("g2");
		expect(await exited(lf, loop, "the drained loop to exit")).toBe(0);
		await until("aardvark shown as stopped", () => !A().includes("draining") && A().includes("stopped"), 5_000);
		expect(A()).not.toContain("Stop");
		shot("stopped");

		// ⇧S opens the strip with Stop now on ↵, saying the sessions keep running without a loop; Esc
		// cancels; Stop now's button exits the loop within 5 s and its session shows as running with no loop
		// until a loop starts again
		const loop2 = startLoop(lf2);
		await waitFor(lf2, "aardvark2's g1 to start", () => existsSync(lf2.f("omp-g1.started")));
		await shellIn(lf2.repo);
		ctl("plugins", "run", "plugin.roundhouse.loops");
		await showView("Projects");
		await until("aardvark2's controls", () => B().includes("Stop"), 10_000);
		await showView("Sessions");
		click(row("g1"));
		ctl("type", '"S"');
		await until("⇧S's strip", () => asks("aardvark2"), 5_000);
		expect(enterOn()).toBe("Stop now");
		for (const t of ["g1 (generator)", "keeps running without a loop until a loop is started again", "Let them finish"]) expect(strip()).toContain(t);
		shot("stop-now-asks");
		ctl("key", "Escape");
		await until("the strip gone", () => !asks("aardvark2"), 5_000);
		ctl("type", '"S"');
		await until("⇧S's strip again", () => asks("aardvark2"), 5_000);
		start = Date.now();
		click(button("Stop now"));
		expect(await exited(lf2, loop2, "the loop to exit now", 5_000)).toBe(0);
		took.stopNowExits = Date.now() - start;
		expect(took.stopNowExits).toBeLessThan(5_000 * slack()); // the 5 s contract, as within5s
		await showView("Projects");
		await until("aardvark2's session running without a loop", () => B().includes("Without a loop") && B().includes("stopped"), 5_000);
		await showView("Sessions");
		await until("its session still running", () => row("g1") && block().includes("running"), 5_000);
		await showView("Projects");
		expect(pidAlive(Number(readFileSync(lf2.f("omp-g1.started"), "utf8").split(" ")[0]))).toBe(true);
		shot("stopped-now");
		const loop3 = startLoop(lf2);
		await until("a new loop adopting it", () => !B().includes("Without a loop") && B().includes("1/1 busy") && B().includes("Pause"), 10_000);
		loop3.stop();
		lf2.release();
		expect(await exited(lf2, loop3, "the new loop to exit")).toBe(0);
		if (process.env.TERN_SHOTS) writeFileSync(join(shots, "controls-took.json"), JSON.stringify(took, null, 2));
	} finally {
		await cleanup();
	}
}, 180_000);
// The projects the block lists (its tern.kv). Buttons are found by label, in the focused block's card headed by a
// project's name when one is given; the open blocks pile up, and any of them acts on the same list.
const has = (n, ok) => (Array.isArray(n) ? n.some((c) => has(c, ok)) : Boolean(n && typeof n === "object" && (ok(n) || has(n.children, ok))));
// The texts under root that show: inside root's box and the box of every scroll view or split pane they sit in
// (a scrolled table's rows above or below its view don't, though they're still inside the block's).
const shownIn = (root) => {
	const out = [];
	const walk = (n, [top, end]) => {
		if (Array.isArray(n)) return n.forEach((c) => walk(c, [top, end]));
		if (!n || typeof n !== "object") return;
		const clip = /\bsf-(scroll-view|split-pane)\b/.test(n.class ?? "") ? [Math.max(top, n.rect[1]), Math.min(end, n.rect[1] + n.rect[3])] : [top, end];
		if (n.text && n.rect[1] >= clip[0] - 1 && n.rect[1] + n.rect[3] <= clip[1] + 1) out.push(n.text);
		walk(n.children, clip);
	};
	walk(root, [root.rect[1], root.rect[1] + root.rect[3]]);
	return out;
};
const isButton = (label) => (n) => /\bsf-btn-label\b/.test(n.class ?? "") && n.text === label;
const focusedNodes = () => region(MAIN, true);
const headed = (name) => focusedNodes().find((n) => /\bsf-card\b/.test(n.class ?? "") && has(n.children, (h) => /\bsf-card-head\b/.test(h.class ?? "") && has(h, (t) => t.text === name))) ?? null;
// The focused block's Projects table row whose Project cell is name.
const projectRow = (name) => (activeView() === "Projects" ? focusedNodes().find((n) => n.role === "row" && has(n.children, (c) => c.role === "cell" && has(c, (t) => t.text === name))) ?? null : null);
// Clicks name's row in the focused block's Projects table, selecting it; false, so a wait's predicate can retry.
const pickProject = (name) => {
	const r = projectRow(name);
	if (r) click(r);
	return false;
};
// The card headed name: a confirm strip, or a project's card in the Projects view, whose row a click selects
// first when another project's card shows.
const cardOf = (name) => {
	let card = headed(name);
	const row = card ? null : projectRow(name);
	if (!row) return card;
	click(row);
	for (let i = 0; i < 40 && !(card = headed(name)); i++) ctl("wait", "50");
	return card;
};
const button = (label, card = null) => {
	let found = null;
	has(card === null ? node(isButton(label)) : cardOf(card), (n) => isButton(label)(n) && (found = n));
	return found;
};
const textsIn = (n) => {
	const out = [];
	has(n, (c) => { if (c.text) out.push(c.text); return false; });
	return out;
};
// Every text a project shows in the Projects view, joined: its row's, then its card's (the card headed `name`).
const cardText = (name) => {
	const card = cardOf(name);
	return [...textsIn(projectRow(name)), ...textsIn(card)].join("\n");
};
const press = (label, card = null) => click(button(label, card));
const block = () => texts(MAIN), shown = () => block().join("\n");
// The focused block's open overlay (Add project, Set up): its text nodes, in its layer.
const overlay = () => region(/\bsf-overlay\b/);
// The Add project overlay's rows: each one's label and detail.
const picker = () => overlay().filter((n) => /\bsf-item-(label|detail)\b/.test(n.class ?? "")).map((n) => n.text);
// Presses Add project. A block just opened draws before its first poll, which can then move Add project
// (other blocks' layout around it, the head row's meta): the click waits for it to stay put across a poll, or it
// lands where the button was. A toast (Added …) shows over the bar at the window's bottom, and serve's clock runs
// only while something draws: the click lets app time pass until it goes.
const pressAdd = async () => {
	const end = Date.now() + patient(20_000);
	for (;;) {
		await until("Add project, uncovered", () => {
			const toast = has(ctl("tree").tree, (n) => /\btoast\b/.test(n.class ?? ""));
			if (toast) ctl("wait", "500");
			return button("Add project") && !toast;
		}, 20_000);
		const at = JSON.stringify(button("Add project").rect);
		await polls(1);
		if (JSON.stringify(button("Add project")?.rect) === at) break;
		if (Date.now() > end) throw new Error("timed out waiting for Add project to stay put");
	}
	press("Add project");
	await until("the Add project overlay", () => picker().includes("Other folder…"), 10_000);
};
// Add project, Other folder… (a click on its row), then the typed path and ↵; then the Projects view, where its
// card shows once a poll lists it.
const addTyped = async (dir) => {
	await pressAdd();
	click(overlay().find((n) => n.text === "Other folder…"));
	await until("the path field", () => overlay().some((n) => n.text === "Full path of the project's checkout"), 5_000);
	ctl("type", JSON.stringify(dir));
	ctl("key", "Enter");
	await showView("Projects");
};
const listed = (name) => button("Remove", name) !== null;
// more: variables serve (and so the plugin's host half in it) gets in place of this test's.
const restartTern = async (more = {}) => {
	ctl("quit");
	await serve.exited;
	serve = ternProc([Bun.which("tern"), "serve", "--control", control, "--out", shots], more);
	await until("tern serve again", () => run(["tern", "ctl", "--control", control, "state"]).code === 0);
	ctl("plugins", "fixtures");
	ctl("resize", "3900", "900"); // room for the tables' fixed-width columns in their pane beside the inspector's
};

// omega and sigma are kata projects with checkouts here; omega's aliases also name its worktree and a temp
// folder that's gone. rho is no kata project's: its path is typed.
test("Add project offers this machine's kata checkouts and takes a typed path; added projects show stopped and stay listed after Tern restarts", async () => {
	setProjects();
	const [omega, sigma, rho] = ["omega", "sigma", "rho"].map(repo);
	for (const r of [omega, sigma, rho]) writeFileSync(join(r.dir, ".roundhouse.json"), "{}\n");
	expect(Bun.spawnSync(["git", "worktree", "add", "-q", join(omega.dir, ".worktrees/w"), "-b", "w"], { cwd: omega.dir, env: gitEnv }).exitCode).toBe(0);
	writeFileSync(join(env.HOME, "fake-kata-projects.json"), JSON.stringify({
		omega: [omega.dir, join(omega.dir, ".worktrees/w"), join(env.TMPDIR, "bl-smoke-gone/repo")],
		sigma: [sigma.dir],
	}));
	await restartTern(); // a fresh window: the blocks the tests above opened would hide this one's buttons
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await until("the Add project button", () => button("Add project"), 10_000);
	press("Add project");
	await until("the Add project overlay", () => picker().includes("Other folder…"), 10_000);
	const offered = picker().join("\n");
	for (const t of ["omega", `omega · ${omega.dir}`, "sigma", `sigma · ${sigma.dir}`, "Other folder…"]) expect(offered).toContain(t);
	expect(overlay().map((n) => n.text)).toContain("kata projects"); // its group's heading
	expect(offered).not.toContain(".worktrees/w");
	expect(offered).not.toContain("bl-smoke-gone");
	expect(offered).not.toContain("rho");
	expect(texts().some((t) => /^Add project…$/.test(t))).toBe(false); // no window picker: it's the block's
	shot("add-picker");
	// typing filters the rows (Other folder… always stays); ↵ adds the first
	ctl("type", '"SIG"');
	await until("the rows filtered", () => !picker().includes("omega"), 5_000);
	expect(picker().join("\n")).toContain(`sigma · ${sigma.dir}`);
	expect(picker()).toContain("Other folder…");
	shot("add-filtered");
	ctl("key", "Enter");
	await showView("Projects");
	await until("sigma listed", () => listed("sigma"), 10_000);
	expect(overlay()).toEqual([]); // choosing closes it
	await addTyped(rho.dir);
	await until("rho listed", () => listed("rho"), 10_000);
	expect(cardText("rho").split("\n")).toContain("stopped");
	shot("added");
	// omega's checkout is offered until it's listed; listed ones aren't offered again
	await pressAdd(); // past the Added rho toast
	expect(picker()).toContain("omega");
	expect(picker()).not.toContain("sigma");
	// ↓ moves to Other folder…, ↵ takes it: the path field; Esc closes the overlay, adding nothing
	ctl("key", "Down");
	ctl("key", "Enter");
	await until("the path field", () => overlay().some((n) => n.text === "Full path of the project's checkout"), 5_000);
	shot("add-path");
	ctl("key", "Escape");
	await until("the overlay closed", () => overlay().length === 0, 5_000);

	await restartTern();
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await showView("Projects");
	await until("sigma and rho after the restart", () => listed("sigma") && listed("rho"), 10_000);
	expect(listed("omega")).toBe(false);
	shot("after-restart");
}, 120_000);

// omicron's evaluator o1 runs `roundhouse merge`, whose check waits for the verification lock that a check by hand
// holds; a third check waits too. Real `roundhouse verify` processes make the state; the block shows the waits and
// who holds the lock, and drops each wait when its check starts or is cancelled.
test("a check waiting for the verification lock shows in the block with its holder, and the wait clears when its check starts or is cancelled", async () => {
	const om = repo("omicron");
	// verify runs only the committed check: this one runs the command each test process passes in VERIFY_BODY
	writeFileSync(join(om.dir, ".roundhouse.json"), JSON.stringify({ check: 'eval "$VERIFY_BODY"' }));
	for (const args of [["add", ".roundhouse.json"], ["commit", "-qm", "check"]]) expect(Bun.spawnSync(["git", ...args], { cwd: om.dir, env: gitEnv }).exitCode).toBe(0);
	owner(om, 2);
	board(om, {});
	running(om, { runId: "o1", id: "o1", role: "evaluator", title: "Publish omicron", session: "o1-run" });
	const { ROUNDHOUSE_SESSION: _, ...vEnv } = { ...gitEnv };
	const rh = join(plugin, "bin/roundhouse"), procs = [];
	const verify = (args, cmd, extra = {}) => {
		const p = Bun.spawn([rh, "verify", "--fresh", ...args], { cwd: om.dir, env: { ...vEnv, VERIFY_BODY: cmd, ...extra }, stdout: "ignore", stderr: "ignore" });
		procs.push(p);
		return p;
	};
	const go = join(om.dir, ".git/go");
	try {
		const holder = verify(["--for", "check by hand"], `until [ -e ${go} ]; do sleep 0.05; done`);
		await until("the holder", () => existsSync(om.state("verify/holder.0.json")));
		const merge = verify(["--for", "merge roundhouse/o1"], "sleep 30", { ROUNDHOUSE_SESSION: "o1-run" });
		const ticketed = (n) => readdirSync(om.state("verify")).filter((f) => f.startsWith("wait-")).length === n;
		await until("the merge's wait", () => ticketed(1)); // it asked first: 1st in line
		const other = verify(["--for", "o2"], "true");
		await until("both waits", () => ticketed(2));
		// Backdate the real live records to exercise visible durations without holding the suite for minutes.
		const ticket = (p) => readdirSync(om.state("verify")).find((f) => f.startsWith("wait-") && f.endsWith(`-${p.pid}.json`));
		for (const [file, minutes] of [["holder.0.json", 4], [ticket(merge), 12], [ticket(other), 18]]) {
			const path = om.state(`verify/${file}`), record = JSON.parse(readFileSync(path, "utf8"));
			writeFileSync(path, JSON.stringify({ ...record, since: Date.now() - minutes * 60_000 }));
		}
		setProjects(om.dir);
		ctl("resize", "9600", "900"); // earlier tests' block and shell share the window: room for the heading and every column beside the inspector
		ctl("plugins", "run", "plugin.roundhouse.loops");
		const block = () => region(/\bsf-(main|dock)\b/).map((n) => n.text), shown = () => block().join("\n"); // this block only: earlier tests' stay open beside it
		const held = "held by check by hand (4 min)";
		// The project card's Check fact (in Projects) keeps the durations when a narrow block hides the title cells,
		// which give each wait's place in line (in the Sessions table).
		const pick = () => pickProject(basename(om.dir));
		const waits = () => block().filter((t) => t === "waiting for verification").length;
		const placed = () => shown().includes(`waits for the check, 1st in line · 12 min · ${held}`) && shown().includes(`o2 · waits for the check, 2nd in line · 18 min · ${held}`);
		await showView("Sessions");
		await until("the waits, places and holder durations", () => waits() === 2 && shown().includes("runs the check · 4 min") && placed(), 10_000).catch((e) => { throw new Error(`${e.message}\n${shown()}`); });
		expect(block()).toContain("o1");
		shot("verification-waits");
		await showView("Projects");
		const flat = () => block().join(" ").replace(/\s+/g, " "); // a kv value wraps over several text nodes
		await until("the card's durations", () => flat().includes("check by hand 4 min · 2 waiting, longest 18 min") || pick(), 10_000).catch((e) => { throw new Error(`${e.message}\n${shown()}`); });
		shot("verification-heading");
		other.kill("SIGTERM"); // cancelled: its row goes
		await other.exited;
		await until("the cancelled wait to go from the card", () => flat().includes("check by hand 4 min · 1 waiting, longest 12 min"), 10_000);
		await showView("Sessions");
		await until("the cancelled wait's row to go", () => waits() === 1, 10_000);
		writeFileSync(go, ""); // the holder finishes: the merge's session row now says checking
		await holder.exited;
		await until("the merge's check to start", () => !shown().includes("waiting for verification") && block().includes("checking") && shown().includes("runs the check · 0 min") && block().includes("o1"), 10_000);
		expect(JSON.parse(readFileSync(om.state("verify/holder.0.json"), "utf8"))).toMatchObject({ pid: merge.pid, session: "o1-run" });
		shot("verification-started");
	} finally {
		for (const p of procs) p.kill("SIGTERM"); // a holder passes it to its check
		await Promise.all(procs.map((p) => p.exited));
		if (ctl("state").focused.label.startsWith("Roundhouse")) ctl("close"); // later tests measure their own block's layout, so leave no extra block beside it
		setProjects();
		ctl("resize", "2900", "900");
	}
}, 60_000);

// chi and psi share two machine-scope slots: psi's check and a check by hand in chi hold them, so chi's session c1
// waits. Real `roundhouse verify` processes make the state; chi's block names each holder, psi's by its repo.
test("in machine scope a waiting check names every held slot in the block, another repo's by its repo", async () => {
	const config = JSON.stringify({ check: 'eval "$VERIFY_BODY"', checks: { concurrent: 2, scope: "machine" } });
	const [chi, psi] = ["chi", "psi"].map((name) => {
		const r = repo(name);
		writeFileSync(join(r.dir, ".roundhouse.json"), config);
		for (const args of [["add", ".roundhouse.json"], ["commit", "-qm", "check"]]) expect(Bun.spawnSync(["git", ...args], { cwd: r.dir, env: gitEnv }).exitCode).toBe(0);
		return r;
	});
	const session = "c1-0f0e0d0c-1111-2222-3333-444455556666"; // <issue>-<run uuid>: verify names the check c1
	owner(chi, 1);
	board(chi, {});
	running(chi, { runId: "c1", id: "c1", title: "Build chi", session });
	const { ROUNDHOUSE_SESSION: _, ...vEnv } = { ...gitEnv };
	const rh = join(plugin, "bin/roundhouse"), procs = [], go = join(tmp, "go-machine"), slots = join(env.XDG_STATE_HOME, "roundhouse/verify");
	const verify = (r, args, extra = {}) => {
		const p = Bun.spawn([rh, "verify", "--fresh", ...args], { cwd: r.dir, env: { ...vEnv, VERIFY_BODY: `until [ -e ${go} ]; do sleep 0.05; done`, ...extra }, stdout: "ignore", stderr: "ignore" });
		procs.push(p);
		return p;
	};
	try {
		verify(psi, ["--for", "t7"]);
		await until("psi's check in slot 0", () => existsSync(join(slots, "holder.0.json")));
		verify(chi, ["--for", "check by hand"]);
		await until("chi's check by hand in slot 1", () => existsSync(join(slots, "holder.1.json")));
		verify(chi, [], { ROUNDHOUSE_SESSION: session });
		await until("c1's wait", () => readdirSync(slots).some((f) => f.startsWith("wait-")));
		setProjects(chi.dir);
		ctl("resize", "9600", "900"); // room for the heading and every column beside the inspector
		ctl("plugins", "run", "plugin.roundhouse.loops");
		const block = () => region(/\bsf-(main|dock)\b/).map((n) => n.text), shown = () => block().join("\n");
		await showView("Sessions");
		await until("the wait naming both holders", () => shown().includes("waits for the check, 1st in line · 0 min · 2 of 2 slots held: psi t7 (0 min), check by hand (0 min)")
			&& shown().includes("psi t7 · runs the check · 0 min"), 10_000).catch((e) => { throw new Error(`${e.message}\n${shown()}`); });
		shot("verification-machine-scope");
		await showView("Projects");
		await until("the card naming both holders", () => block().join(" ").replace(/\s+/g, " ").includes("psi t7 0 min, check by hand 0 min · 1 waiting, longest 0 min") || pickProject(basename(chi.dir)), 10_000).catch((e) => { throw new Error(`${e.message}\n${shown()}`); });
		shot("verification-machine-scope-heading");
	} finally {
		writeFileSync(go, "");
		for (const p of procs) p.kill("SIGTERM");
		await Promise.all(procs.map((p) => p.exited));
		if (ctl("state").focused.label.startsWith("Roundhouse")) ctl("close");
		setProjects();
		ctl("resize", "2900", "900");
	}
}, 60_000);

// Twenty-four listed projects, more rows than the block's height holds: the table scrolls on its own between the
// tabs and the bar, and the head row, stats strip, tabs and bar (the key hints at the block's bottom) stay put.
// Add project heads the page, at the head row's right, with the stats strip under the row and above the table,
// in no card. The first runs a loop, so the bar has keys to name.
test("the head row shows the title, its meta and Add project at its right, the stats strip under it in no card; the head, stats, key hints and an open confirm strip stay put while the table scrolls; Add project opens the picker", async () => {
	ctl("plugins", "fixtures"); // loads the plugin when this test runs alone (-t)
	const many = Array.from({ length: 24 }, (_, i) => repo(`many${String(i).padStart(2, "0")}`));
	owner(many[0], 1);
	board(many[0], {});
	running(many[0], { runId: "m1", id: "m1", title: "Many at work" });
	setProjects(...many.map((r) => r.dir));
	ctl("resize", "2900", "700");
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await showView("Projects");
	// The focused block (other tests' blocks stay open beside it): its regions' boxes, the texts that show
	// inside its main region's box and its bar's, the head row's title and Add project, a stats tile's label.
	const find = (root, ok) => { let f = null; has(root, (n) => Boolean(!f && ok(n) && (f = n))); return f; };
	const cls = (c) => (n) => new RegExp(`\\b${c}\\b`).test(n.class ?? "");
	const view = () => {
		const pane = find(ctl("tree").tree, (n) => cls("tn-pane")(n) && cls("on")(n));
		const main = find(pane, cls("sf-main")), dock = find(pane, cls("sf-dock"));
		if (!main || !dock) return null;
		const at = (text) => find(main, (n) => n.text?.trim() === text)?.rect;
		return { main: main.rect, dock: dock.rect, cards: shownIn(main), bar: shownIn(dock).join(" ").replace(/\s+/g, " ").trim(),
			add: find(main, isButton("Add project"))?.rect, inBar: Boolean(find(dock, isButton("Add project"))), title: at("Roundhouse"), busy: at("Busy"), first: at("many00"),
			inCard: has(main, (n) => cls("sf-card")(n) && has(n.children, (t) => t.text === "Busy")) };
	};
	const bottom = (r) => r[1] + r[3], middle = (r) => r[1] + r[3] / 2;
	const hints = "↑↓ select P pause / resume S stop ⇧S stop now ⇥ views"; // keycaps draw in capitals
	await until("the cards and the bar's keys", () => view()?.cards.includes("many00") && view().bar === hints, 10_000);
	const v = view();
	expect(v.cards).not.toContain("many23"); // below the fold
	expect(v.dock[1]).toBeGreaterThanOrEqual(bottom(v.main) - 1); // the bar sits under the cards
	// the head row: the title, its meta, and Add project at its right on the same line; Add project isn't in the bar
	expect(v.cards.map((t) => t.trim())).toContain("24 projects · 1 loop running");
	expect(v.add[0]).toBeGreaterThan(v.title[0] + v.title[2]);
	expect(Math.abs(middle(v.add) - middle(v.title))).toBeLessThan(v.add[3]);
	expect(v.inBar).toBe(false);
	// the stats strip: under the head row, above the first card, in none
	for (const t of ["Busy", "1/1", "1 loop running", "Needs you", "Blocked", "Main", "all ok"]) expect(v.cards).toContain(t);
	expect(v.busy[1]).toBeGreaterThanOrEqual(bottom(v.add));
	expect(bottom(v.busy)).toBeLessThanOrEqual(v.first[1]);
	expect(v.inCard).toBe(false);
	shot("head-stats");
	ctl("move", String(v.main[0] + v.main[2] / 2), String(v.main[1] + v.main[3] / 2));
	await until("the last row scrolled into view", () => { ctl("wheel", "0", "400"); return view().cards.includes("many23"); }, 10_000);
	const after = view();
	expect(after.cards).not.toContain("many00"); // the table's first rows scrolled out
	for (const t of ["Blocked", "Roundhouse"]) expect(after.cards).toContain(t);
	expect([after.title, after.busy, after.dock, after.bar]).toEqual([v.title, v.busy, v.dock, hints]); // the head, stats and bar didn't move
	shot("bar-scrolled");
	// s opens many00's Stop strip in the dock while the table is scrolled down; scrolling back leaves
	// the strip where it is, above the key legend; Esc closes it
	ctl("type", '"s"');
	await until("the strip in the dock", () => view().bar.startsWith("Stop many00's loop?"), 5_000);
	const asking = view();
	expect(asking.cards).not.toContain("many00");
	expect(asking.bar).toContain("Let them finish");
	expect(asking.bar.endsWith(hints)).toBe(true); // the key legend under it
	shot("strip-scrolled");
	await until("the first rows back in view", () => { ctl("wheel", "0", "-400"); return view().cards.includes("many00"); }, 10_000)
		.catch((e) => { throw new Error(`${e.message}; the block shows ${JSON.stringify({ ...view(), asking, before: v, panes: ctl("state").panes.length })}`); });
	expect([view().dock, view().bar]).toEqual([asking.dock, asking.bar]);
	shot("strip-top");
	ctl("key", "Escape");
	await until("the strip gone", () => view().bar === hints, 5_000);
	click({ rect: view().add });
	await until("the picker", () => texts().includes("Other folder…"), 10_000);
	shot("head-add-picker");
	ctl("key", "Escape");
	await until("the picker gone", () => !texts().includes("Other folder…"), 5_000);
	// the Project select with many projects: picking many01 leaves only its entries
	const entry = (text) => JSON.stringify({ time: new Date().toISOString(), level: "info", text }) + "\n";
	many[0].put("feed.jsonl", entry("many00's entry"));
	many[1].put("feed.jsonl", entry("many01's entry"));
	await showView("Feed");
	await until("both entries under All", () => ["many00's entry", "many01's entry"].every((t) => texts(MAIN).includes(t)), 10_000);
	expect(filterValue()).toBe("All");
	await chooseProject("many01");
	await until("only many01's entries", () => texts(MAIN).includes("many01's entry") && !texts(MAIN).includes("many00's entry"), 5_000);
	shot("feed-select");
	ctl("close");
	setProjects();
	ctl("resize", "3600", "900");
}, 60_000);

// One project with thirty sessions, more rows than the block's height holds, the first wanting approval so Needs
// you lists it, and twelve finished attempts at the first one's issue in its log: Recent lists them and the
// first session's card lists each, taller than the block. Each view with an inspector (Sessions, Needs you,
// Projects, Recent) is a split, the table's pane beside the inspector's, both from under the tabs to the bar:
// nothing selected shows an empty state in the inspector's middle; selecting a row shows its card there, the
// panes where they were, the card's content as far from its pane's top edge as from its left. The table (under
// its toolbar) and the card each scroll on their own; the head row, stats, tabs, toolbar and bar never move, and
// the block doesn't scroll.
test("the inspector: a pane beside the table's, full height, holding an empty state while nothing is selected and the row's card with even padding once one is; only the table and the inspector scroll", async () => {
	const ins = repo("inspect"), now = Date.now();
	const two = (i) => String(i).padStart(2, "0");
	owner(ins, 30);
	board(ins, { alerts: { s00: "approval" } });
	// distinct starts, so the table lists them in order (equal ones fall back to the directory's order)
	for (let i = 0; i < 30; i++) running(ins, { runId: `s${two(i)}`, id: `i${two(i)}`, title: `Inspect ${two(i)}`, start: now - (12 * 60 + 30 - i) * 1000 });
	ins.put("log.jsonl", Array.from({ length: 12 }, (_, i) => JSON.stringify({
		runId: `f${two(i)}`, id: "i00", title: "Inspect 00", role: i % 2 ? "evaluator" : "generator", start: now - (130 - 10 * i) * 60_000,
		end: new Date(now - (125 - 10 * i) * 60_000).toISOString(), exit: 0, status: "open", labels: ["needs-work"], landed: false, notes: [],
		handoff: { reported: { commit: "e".repeat(40), acceptance: ["c1", "c2"], evidence: [`.evidence/i00/run${i}.txt`], blocker: null }, acceptance: { changed: [], closed: 0, total: 2 } },
		omp: { session: `sess-${i}`, cost: 0.25 },
	}) + "\n").join(""));
	setProjects(ins.dir);
	ctl("resize", "5800", "800"); // room for the tables' fixed-width columns in their pane beside the inspector's: earlier tests' blocks stay open beside this one
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await until("the sessions", () => activeView() === "Sessions" && block().includes("Inspect 00"), 10_000);
	// the focused block's boxes: its main region and bar, the view's table (its scroll; the split's pane once a card
	// shows) and inspector (the split's other pane), the card's head (its title) and its action row (the buttons
	// sharing the first button's line), and where a text shows
	const box = () => {
		const all = focusedNodes(), cls = (c) => (n) => new RegExp(`\\b${c}\\b`).test(n.class ?? "");
		const main = all.find(cls("sf-main")), dock = all.find(cls("sf-dock")), card = all.find(cls("sf-card"));
		const scrolls = all.filter(cls("sf-scroll")), panes = all.filter(cls("sf-split-pane"));
		const holds = (c) => (n) => has(n, cls(c));
		const head = card && card.children.find(cls("sf-card-head"));
		const inHead = head ? [...head.children].filter((n) => (cls("sf-head")(n) || cls("sf-card-end")(n)) && !cls("sf-hidden")(n) && n.rect[3] > 0) : [];
		const tabsBottom = Math.max(...all.filter(isTab).map((n) => n.rect[1] + n.rect[3]));
		const node_ = (n, c) => { let found = n; has(n, (x) => cls(c)(x) && (found = x)); return found; }; // the descendant with class c (the label, apart from its keycap)
		const buttons = [];
		if (card) has(card, (n) => { if (cls("sf-button")(n)) buttons.push(n); return false; });
		const first = buttons[0];
		const actions = first && head ? { gap: first.rect[1] - (head.rect[1] + head.rect[3]), left: first.rect[0] - card.rect[0], height: first.rect[3],
			row: buttons.filter((n) => n.rect[1] === first.rect[1]).map((n) => textOf(node_(n, "sf-btn-label"))) } : null;
		return {
			main: main.rect, dock: dock.rect, tabsBottom, card: card?.rect ?? null, actions,
			list: (panes.find(holds("sf-table")) ?? scrolls.find(holds("sf-table")))?.rect, side: panes.find((n) => !holds("sf-table")(n) || holds("sf-card")(n))?.rect ?? null,
			content: inHead.length ? [Math.min(...inHead.map((n) => n.rect[0])), Math.min(...inHead.map((n) => n.rect[1]))] : null,
			shown: shownIn(main), at: (t) => all.find((n) => n.text === t)?.rect ?? null,
		};
	};
	const pick = (t) => click(focusedNodes().find((n) => n.text === t));
	const variants = [["Sessions", "Inspect 01", "sessions", "No session selected"], ["Needs you", "i00", "needs-you", "Nothing selected"], ["Projects", "inspect", "projects", "No project selected"], ["Recent", "Inspect 00", "recent", "No session selected"]];
	const bottoms = [], rows = {};
	let variantsShown = null;
	for (const [view, row, name, nothing] of variants) {
		await showView(view);
		await until(`${view}'s rows`, () => box().shown.includes(row), 10_000);
		// nothing selected: no card, but the inspector's pane all the same, an empty state in its middle saying so
		let b = box();
		const none = b, mid = (r, i) => r[i] + r[i + 2] / 2, title = b.at(nothing);
		expect(b.card).toBe(null);
		expect(b.shown).toContain("Select a row to see its details here.");
		for (const i of [0, 1]) expect(Math.abs(mid(title, i) - mid(b.side, i))).toBeLessThan(b.side[i + 2] / 4);
		ctl("wait", "300"); // the empty state fades in
		shot(`inspector-none-${name}`);
		// a row selected: the view is a split, the table's pane beside the inspector's, both from under the tabs
		// to the bar whatever the card's content (a card longer than its pane scrolls inside it); the card's head
		// content as far below the pane's top edge as right of its left one
		pick(row);
		await until(`${view}'s card`, () => box().card !== null, 5_000);
		await polls(1); // a poll can redraw the card's content; its box stays
		b = box();
		expect([b.list, b.side]).toEqual([none.list, none.side]); // the panes are where they were: only the inspector's content changed
		for (const t of [nothing, "Select a row to see its details here."]) expect(b.shown).not.toContain(t);
		const end = (r) => r[1] + r[3];
		expect(b.list[0] + b.list[2]).toBeLessThanOrEqual(b.side[0]);
		expect(b.side[0] + b.side[2]).toBeLessThanOrEqual(b.main[0] + b.main[2]);
		expect([b.list[1], end(b.list)]).toEqual([b.side[1], end(b.side)]);
		expect(b.card[0]).toBeGreaterThanOrEqual(b.side[0]);
		expect(b.card[1]).toBeGreaterThanOrEqual(b.side[1]);
		expect(b.side[1]).toBeGreaterThanOrEqual(b.tabsBottom);
		expect(b.side[1] - b.tabsBottom).toBeLessThan(24);
		expect(b.dock[1]).toBeGreaterThanOrEqual(end(b.side));
		expect(b.dock[1] - end(b.side)).toBeLessThan(24);
		expect(Math.abs((b.content[1] - b.side[1]) - (b.content[0] - b.side[0]))).toBeLessThanOrEqual(1);
		bottoms.push(end(b.side));
		rows[name] = b.actions;
		if (name === "projects") variantsShown = Object.fromEntries(["primary", "danger"].map((v) => [v, ctl("tree", `.sf-button[data-variant='${v}']`).nodes.map((n) => n.text)]));
		shot(`inspector-${name}`);
	}
	expect(new Set(bottoms).size).toBe(1); // every variant reaches the same bar, long or short
	// one action row in every variant: directly under the head, at the same offsets and button height; its
	// buttons in the same order, the danger ones (Stop, Remove) last and alike
	expect(rows.sessions.row).toEqual(["Evidence", "Open issue"]);
	expect(rows["needs-you"].row).toEqual(["Evidence", "Open issue"]);
	expect(rows.recent.row).toEqual(["Evidence", "Open issue"]);
	// inspect has no .roundhouse.json: Set up is the primary and comes first, then Pause, then the danger pair
	expect(rows.projects.row).toEqual(["Set up", "Pause", "Stop", "Remove"]);
	expect(variantsShown.primary).toEqual([expect.stringContaining("Set up")]);
	expect(variantsShown.danger).toEqual([expect.stringContaining("Stop"), expect.stringContaining("Remove")]);
	for (const r of Object.values(rows)) for (const k of ["gap", "left", "height"]) expect(Math.abs(r[k] - rows.sessions[k])).toBeLessThanOrEqual(1);

	// Sessions with the first session selected: its card (twelve attempts) is taller than the view, and so is the
	// table (thirty rows). The wheel over the table moves only its rows; over the card, only the card; over the
	// head row, nothing.
	await showView("Sessions");
	pick("Inspect 00");
	const selectedRow = () => focusedNodes().find((n) => n.role === "row" && n["aria-selected"] === "true");
	await until("i00's row selected", () => selectedRow() && has(selectedRow(), (n) => n.text === "Inspect 00") && box().card !== null, 5_000);
	await Bun.sleep(300); // its card drawn
	const still = (b) => [b.at("Roundhouse"), b.at("Busy"), b.tabsBottom, b.dock, b.main, b.at("Project"), b.list, b.side]; // Project: the filter over the table
	const before = box();
	const head = (b) => b.content[1];
	expect(before.shown).not.toContain("Inspect 29");
	ctl("move", String(before.list[0] + before.list[2] / 2), String(before.list[1] + before.list[3] / 2));
	await until("the table's last rows", () => { ctl("wheel", "0", "400"); return box().shown.includes("Inspect 29"); }, 10_000);
	const listed = box();
	expect(listed.shown).not.toContain("Inspect 01");
	expect(head(listed)).toBe(head(before)); // the card stayed
	expect(still(listed)).toEqual(still(before));
	shot("inspector-table-scrolled");
	ctl("move", String(before.side[0] + before.side[2] / 2), String(before.side[1] + before.side[3] / 2));
	await until("the card scrolled", () => { ctl("wheel", "0", "400"); return head(box()) < before.side[1]; }, 10_000);
	const carded = box();
	expect(carded.at("Inspect 29")).toEqual(listed.at("Inspect 29")); // the table stayed
	expect(still(carded)).toEqual(still(before));
	shot("inspector-card-scrolled");
	// a sideways wheel over the card moves nothing: the inspector never scrolls sideways
	for (let i = 0; i < 3; i++) ctl("wheel", "400", "0");
	ctl("wait", "300"); // frames drawn after the wheel
	expect([box().content[0], box().card[0]]).toEqual([carded.content[0], carded.card[0]]);
	const top = before.at("Roundhouse");
	ctl("move", String(top[0] + top[2] / 2), String(top[1] + top[3] / 2));
	ctl("wheel", "0", "400");
	ctl("wait", "300");
	const atHead = box();
	expect([still(atHead), head(atHead), atHead.at("Inspect 29")]).toEqual([still(before), head(carded), carded.at("Inspect 29")]);
	// the inspector keeps its size whatever the block's: a wider block widens only the table
	for (const w of ["7000", "4600"]) {
		ctl("resize", w, "800");
		await until(`the block at ${w}`, () => box().main[2] !== before.main[2], 5_000);
		const b = box();
		expect(b.side[2]).toBe(before.side[2]);
		expect(b.list[2]).not.toBe(before.list[2]);
	}
	// a narrow block stacks it under the table, the table as wide, at one height whatever the block's
	const stacked = [];
	for (const h of ["800", "1000"]) {
		ctl("resize", "1500", h);
		await until(`stacked at ${h}`, () => { const b = box(); return b.side && b.side[1] > b.list[1]; }, 5_000);
		await Bun.sleep(300);
		const b = box();
		expect([b.side[0], b.side[2]]).toEqual([b.list[0], b.list[2]]);
		expect(b.side[1]).toBeGreaterThanOrEqual(b.list[1] + b.list[3]);
		stacked.push(b.side[3]);
	}
	expect(stacked[0]).toBe(stacked[1]);
	shot("inspector-stacked");
	ctl("close");
	setProjects();
	ctl("resize", "3600", "900");
}, 90_000);

// roundhouse#a9s9: Tern hides a table's lowest-priority columns until its estimates of their widths fit, and reads
// those from the cells' text. One loop with a running session, a blocked run, a finished one and a feed entry, every
// text of a poll as long as that poll says: at one width each table keeps its columns, and their widths, poll after
// poll; only the block's width and the inspector change which show.
test("columns stay put while the data changes: each table keeps its columns at one width as texts grow and shrink; narrowing hides them in priority order, widening brings them back, the inspector too; a cut cell shows its whole text on hover", async () => {
	const col = repo("columns"), now = Date.now();
	owner(col, 3);
	board(col, {});
	// one poll's data: each text starts with tag and is n characters long; returns the model and event texts
	const write = (tag, n) => {
		const t = (what) => `${tag} ${what} ${"lorem ipsum dolor sit amet ".repeat(8)}`.slice(0, Math.max(n, tag.length + what.length + 1)).trim();
		const model = t("model").replaceAll(" ", "-");
		running(col, { runId: "c1", id: "c1", title: t("title"), model: `anthropic/${model}`, start: now - 5 * 60_000 });
		running(col, { runId: "c2", id: "c2", title: t("blocked"), state: "blocked", reason: t("reason"), start: now - 60_000 });
		col.put("feed.jsonl", JSON.stringify({ time: new Date(now - 60_000).toISOString(), level: "info", issue: "c1", text: t("event") }) + "\n");
		col.put("log.jsonl", JSON.stringify({ runId: "d1", id: "d1", title: t("done"), role: "generator", model: `anthropic/${model}`, start: now - 40 * 60_000, end: new Date(now - 30 * 60_000).toISOString(), exit: 0, status: "open", labels: ["needs-review"], landed: false, notes: [], omp: null }) + "\n");
		return { model, event: t("event") };
	};
	// the focused block's table: [head, width] of each column it shows (a table's hidden probe left out)
	const columns = () => {
		const tbl = focusedNodes().find((n) => classed(n, "sf-tbl") && !classed(n, "sf-tbl-probe"));
		return tbl ? within(tbl, "sf-tbl-h").filter((n) => n.rect[2] > 0).map((n) => [n.text?.trim() || within(n, "sf-tbl-t")[0]?.text?.trim() || "", Math.round(n.rect[2])]) : [];
	};
	const heads = () => columns().map(([h]) => h);
	// a read that holds across two reads 300 ms apart: the view drawn after a poll or a resize
	const settled = async (what, read) => {
		const end = Date.now() + patient(10_000);
		for (let last = JSON.stringify(read()); ;) {
			await Bun.sleep(300);
			const next = JSON.stringify(read());
			if (next === last && next !== "[]") return JSON.parse(next);
			if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
			last = next;
		}
	};
	const shows = (tag) => shown().split("\n").some((t) => t.trim().startsWith(`${tag} `));
	const VIEWS = ["Sessions", "Needs you", "Recent", "Feed"];
	// Needs you's and Feed's Issue grow beside Reason or Text (roundhouse#rgz5): Tern splits the spare width between the
	// two by their text, a pixel or two either way from poll to poll; which columns show and every other width stay put
	const SHARED = { "Needs you": ["Issue", "Reason"], Feed: ["Issue", "Text"] };
	const unsplit = (view, cols) => cols.map(([h, w]) => [h, SHARED[view]?.includes(h) ? "grow" : w]);
	// each view's columns once a poll has read what wrote tag (Sessions' Title, which hides last, shows it; in the other
	// views the column holding it may be hidden)
	const read = async (tag) => {
		await showView("Sessions");
		await until(`Sessions with ${tag}`, () => shows(tag), 10_000);
		await polls(1);
		const out = {};
		for (const view of VIEWS) {
			await showView(view);
			out[view] = unsplit(view, await settled(`${view}'s columns`, columns));
		}
		return out;
	};
	write("p0", 5);
	setProjects(col.dir);
	ctl("resize", "2900", "900");
	// fixtures loads the plugin when this test runs alone (-t) and reloads it after the others; one run, then a patient
	// wait: a run retried while a slow machine is still opening the first block leaves two (the next tests see both)
	ctl("plugins", "fixtures");
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await until("the block", () => ctl("state").focused.label.startsWith("Roundhouse"), 10_000);
	// s1b2: texts of 5, 90, 5 and 40 characters, the same columns at the same widths every poll
	const first = await read("p0");
	expect(first.Sessions.length).toBeLessThan(8); // a width that hides some: one where they could flap
	shot("columns-short");
	let texts40;
	for (const [tag, n] of [["p1", 90], ["p2", 5], ["p3", 40]]) {
		texts40 = write(tag, n);
		expect(await read(tag)).toEqual(first);
		if (tag === "p1") shot("columns-long");
	}

	// yed9: narrowing hides Sessions' columns in priority order (host.luau's COLS: the lowest first, the later of a
	// tie first), widening brings them back as they went
	await showView("Sessions");
	const order = ["Role", "Activity", "Model", "Cost", "Time", "Issue", "State", "Title"];
	const all = ["State", "Role", "Model", "Issue", "Title", "Activity", "Time", "Cost"];
	const mainWidth = () => focusedNodes().find((n) => classed(n, "sf-main"))?.rect[2];
	const at = async (w) => {
		const was = mainWidth();
		ctl("resize", String(w), "900");
		await until(`the block at ${w}`, () => mainWidth() !== was, 5_000);
		const seen = await settled(`Sessions at ${w}`, heads);
		const hidden = all.filter((h) => !seen.includes(h));
		expect([w, hidden.sort()]).toEqual([w, order.slice(0, hidden.length).sort()]);
		return seen;
	};
	// (earlier tests' blocks may share the window: 9700 leaves this one's table, in its pane beside the inspector's,
	// room for every column)
	const down = [];
	for (const w of [9700, 5800, 3900, 2900, 2300]) {
		down.push(await at(w));
		if (w !== 9700) continue;
		expect(down[0]).toEqual(all);
		// every column shows: the 40-character Activity and Model are cut at their columns' widths, … at the cut,
		// their whole text on hover
		for (const whole of [texts40.model, texts40.event]) {
			const cut = nodes(MAIN).find((n) => n.role === "cell" && n.title?.endsWith(whole));
			expect([whole, textsIn(cut).some((t) => t.trim().endsWith("…"))]).toEqual([whole, true]);
		}
		shot("columns-wide");
	}
	expect(new Set(down.map((s) => s.length)).size).toBeGreaterThan(2); // the widths did hide columns
	shot("columns-narrow");
	const up = [];
	for (const w of [2900, 3900, 5800, 9700]) up.push(await at(w));
	expect(up).toEqual(down.slice(0, -1).reverse());

	// yed9: the inspector's pane is there whether a row is selected or not, so selecting one changes no column and
	// clearing it none; while its card shows, polls with longer and shorter texts leave them as they are
	await at(3900);
	const open = await settled("Sessions at 3900", columns);
	click(focusedNodes().find((n) => n.text?.trim().startsWith("p3 title")));
	await until("c1's card", () => focusedNodes().some((n) => classed(n, "sf-card")), 5_000);
	const inspected = await settled("Sessions beside the card", columns);
	expect(inspected).toEqual(open);
	expect(all.filter((h) => !inspected.map(([x]) => x).includes(h)).sort()).toEqual(order.slice(0, all.length - inspected.length).sort());
	for (const [tag, n] of [["p4", 90], ["p5", 5]]) {
		write(tag, n);
		await until(`Sessions with ${tag}`, () => shows(tag), 10_000);
		expect(await settled("Sessions beside the inspector", columns)).toEqual(inspected);
	}
	shot("columns-inspector");
	// c1 ends: its row goes and its card with it; the table keeps its columns, though its rows changed
	rmSync(col.state("runs/c1.json"));
	await until("no card", () => !focusedNodes().some((n) => classed(n, "sf-card")), 5_000);
	expect(await settled("Sessions without the inspector", columns)).toEqual(open);
	ctl("close");
	setProjects();
	ctl("resize", "2200", "900");
}, 120_000);

// Two projects with a running session, a finished one and a feed entry each, each session alerting (approval in the
// first, stuck in the second): Sessions, Needs you, Queue, Recent and Feed each carry the one Project select; its choice leaves only that
// project's rows and counts in each of them, holds when the view changes, and Projects has no select.
test("the Project filter: one select in Sessions, Needs you, Queue, Recent and Feed leaves only the chosen project's rows and counts, the same choice in all five; Projects has none", async () => {
	const pa = repo("pfa"), pb = repo("pfb"), now = Date.now();
	const done = (id) => JSON.stringify({ runId: `${id}d`, id, title: `${id} finished`, role: "generator", start: now - 40 * 60_000, end: new Date(now - 30 * 60_000).toISOString(), exit: 0, status: "open", labels: ["needs-review"], landed: false, notes: [], omp: null }) + "\n";
	for (const [r, id] of [[pa, "pa"], [pb, "pb"]]) {
		owner(r, 1);
		running(r, { runId: `${id}1`, id: `${id}1`, title: `${id} session` });
		r.put("log.jsonl", done(`${id}2`));
		r.put("feed.jsonl", JSON.stringify({ time: new Date(now - 60_000).toISOString(), level: "info", issue: `${id}1`, text: `${id} feed entry` }) + "\n");
	}
	const queued = (id) => ({ ready: [{ role: "generator", id: `${id}3`, title: `${id} queued work`, priority: 2, held: null }], notReady: [{ id: `${id}4`, title: `${id} later work`, priority: 3, why: "waits for intake" }] });
	board(pa, { alerts: { pa1: "approval" }, queue: queued("pa") });
	board(pb, { alerts: { pb1: "stuck" }, queue: queued("pb") });
	setProjects(pa.dir, pb.dir);
	ctl("resize", "5800", "800"); // room for the tables' fixed-width columns in their pane beside the inspector's: earlier tests' blocks stay open beside this one
	ctl("plugins", "run", "plugin.roundhouse.loops");
	const block = () => texts(MAIN), shown = () => block().join("\n");
	const tags = () => projectTags(["pfa", "pfb"]);
	const count = (view) => `${tabOf(view).text.trim()} ${tabOf(view).children.map((c) => c.text).join("")}`;
	await until("both sessions", () => activeView() === "Sessions" && shown().includes("pa session") && shown().includes("pb session"), 10_000);
	expect([filterValue(), groupHeads(), count("Sessions")]).toEqual(["All", ["pfa", "pfb"], "Sessions 2"]);
	shot("filter-sessions-all");

	// pfb: only its session; the other three views keep the choice
	await chooseProject("pfb");
	await until("only pfb's session", () => shown().includes("pb session") && !shown().includes("pa session"), 5_000);
	expect([groupHeads(), count("Sessions")]).toEqual([["pfb"], "Sessions 1"]);
	shot("filter-sessions-pfb");
	await showView("Needs you");
	await until("only pfb's alert", () => shown().includes("looks stuck: no activity from its agent for a while"), 5_000);
	expect([filterValue(), groupHeads(), shown().includes("wants approval"), count("Needs you")]).toEqual(["pfb", ["pfb"], false, "Needs you 1"]);
	shot("filter-needs-pfb");
	await showView("Queue");
	await until("only pfb's queue", () => shown().includes("pb queued work") && shown().includes("pb later work"), 5_000);
	expect([filterValue(), tags(), shown().includes("pa queued work") || shown().includes("pa later work"), count("Queue")]).toEqual(["pfb", ["pfb", "pfb"], false, "Queue 1"]);
	shot("filter-queue-pfb");
	await showView("Recent");
	await until("only pfb's finished session", () => shown().includes("pb2 finished") && !shown().includes("pa2 finished"), 5_000);
	expect([filterValue(), groupHeads(), count("Recent")]).toEqual(["pfb", ["pfb"], "Recent 1"]);
	shot("filter-recent-pfb");
	await showView("Feed");
	await until("only pfb's entry", () => shown().includes("pb feed entry") && !shown().includes("pa feed entry"), 5_000);
	expect([filterValue(), tags(), count("Feed"), block().some((t) => t.trim() === "1 entry, newest first")]).toEqual(["pfb", ["pfb"], "Feed 1", true]);
	shot("filter-feed-pfb");

	// Projects has no filter and lists both, its count the projects'
	await showView("Projects");
	expect([filterValue(), count("Projects")]).toEqual([null, "Projects 2"]);
	expect(node((n) => /\bsf-select\b/.test(n.class ?? ""))).toBe(null);
	shot("filter-projects");

	// back to All in the Feed, and the other views follow
	await showView("Feed");
	await chooseProject("All");
	await until("both entries", () => shown().includes("pa feed entry") && shown().includes("pb feed entry"), 5_000);
	for (const [view, texts2] of [["Sessions", ["pa session", "pb session"]], ["Needs you", ["wants approval for a tool in its tab", "looks stuck: no activity from its agent for a while"]], ["Queue", ["pa queued work", "pb queued work"]], ["Recent", ["pa2 finished", "pb2 finished"]]]) {
		await showView(view);
		await until(`${view} under All`, () => texts2.every((t) => shown().includes(t)), 5_000);
		expect(filterValue()).toBe("All");
	}
	ctl("close");
	setProjects();
	ctl("resize", "3600", "900");
}, 90_000);

// roundhouse#epm6: pfa runs a loop, pfb has none (a finished session and a blocked run). With a row of pfb selected,
// p, s and ⇧S leave pfa's loop alone; with one of pfa's, they act on pfa's.
test("p, s and ⇧S act only on the selected row's own project's loop: a stopped project's Recent or Needs you row never reaches another project's running loop", async () => {
	const pa = repo("pga"), pb = repo("pgb"), now = Date.now();
	pa.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, token: "t", slots: 1, run: now - 60_000 }); // a run id, which --pause needs
	running(pa, { runId: "pga1", id: "pga1", title: "pga session" });
	pb.put("log.jsonl", JSON.stringify({ runId: "pgb2d", id: "pgb2", title: "pgb2 finished", role: "generator", start: now - 40 * 60_000, end: new Date(now - 30 * 60_000).toISOString(), exit: 0, status: "open", labels: ["needs-review"], landed: false, notes: [], omp: null }) + "\n");
	running(pb, { runId: "pgb1", id: "pgb1", title: "pgb session", state: "blocked", reason: "claim intent left by a crashed loop" });
	setProjects(pa.dir, pb.dir);
	ctl("plugins", "fixtures"); // loads the plugin when this test runs alone (-t)
	ctl("resize", "5800", "800");
	ctl("plugins", "run", "plugin.roundhouse.loops");
	const block = () => texts(MAIN), shown = () => block().join("\n");
	const at = (text) => { const n = nodes(MAIN).find((n) => n.text === text); if (!n) throw new Error(`no "${text}" in the block`); return n; };
	const asks = (name) => bar().includes(`Stop ${name}'s loop?`);
	await until("both projects' rows", () => activeView() === "Sessions" && shown().includes("pga session"), 10_000);

	// positive control: a pga row's s opens pga's Stop strip
	click(at("pga session"));
	ctl("type", '"s"');
	await until("pga's Stop strip", () => asks("pga"), 5_000);
	ctl("key", "Escape");
	await until("the strip gone", () => !asks("pga"), 5_000);

	// pgb's Recent row, then its Needs you row: no pause, no strip for pga's loop
	for (const [view, row] of [["Recent", "pgb2 finished"], ["Needs you", "claim intent left by a crashed loop"]]) {
		await showView(view);
		await until(`${view}'s pgb row`, () => shown().includes(row), 5_000);
		click(at(row));
		await polls(1);
		for (const k of ["p", "s", "S"]) {
			ctl("type", JSON.stringify(k));
			await polls(1);
			expect([view, k, asks("pga"), existsSync(pa.state("paused"))]).toEqual([view, k, false, false]);
		}
	}

	// pga's own row: p pauses its loop
	await showView("Sessions");
	click(at("pga session"));
	ctl("type", '"p"');
	await until("pga paused", () => existsSync(pa.state("paused")), 5_000);
	ctl("close");
	setProjects();
	ctl("resize", "3600", "900");
}, 90_000);

// roundhouse#jvww: vga's session row is selected when its record goes; vgb runs a loop too, so p with nothing selected
// acts on neither loop. The row's card goes with it, p pauses nothing, and the row coming back isn't selected again.
test("a selected row a poll no longer lists is dropped from the selection, its card with it", async () => {
	const va = repo("vga"), vb = repo("vgb"), now = Date.now();
	for (const r of [va, vb]) {
		r.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, token: "t", slots: 1, run: now - 60_000 }); // a run id, which --pause needs
		board(r, {});
	}
	const record = { runId: "vga1", id: "vga1", title: "vga session" };
	running(va, record);
	setProjects(va.dir, vb.dir);
	ctl("plugins", "fixtures"); // loads the plugin when this test runs alone (-t)
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await until("vga's session row", () => activeView() === "Sessions" && shown().includes("vga session"), 10_000);
	click(nodes(MAIN).find((n) => n.text === "vga session"));
	await until("its card", () => cardWith("vga1") !== null, 5_000);
	rmSync(va.state("runs/vga1.json"));
	await until("the row gone, its card with it", () => !shown().includes("vga session") && cardWith("vga1") === null && shown().includes("No session selected"), 10_000);
	ctl("type", '"p"');
	await polls(2);
	expect([existsSync(va.state("paused")), existsSync(vb.state("paused"))]).toEqual([false, false]);
	running(va, record); // the same row again: nothing selects it
	await until("the row back", () => shown().includes("vga session"), 10_000);
	await polls(1);
	expect([cardWith("vga1"), shown().includes("No session selected")]).toEqual([null, true]);
	ctl("close");
	setProjects();
}, 60_000);

// roundhouse#yp2p: gra and grb each run two sessions (the first alerting) and finished two, grb's ending between gra's;
// grc runs nothing. Sessions, Needs you and Recent draw each project's rows as a table of its own under a rule naming
// it, with no Project column; the rules select nothing, ↑/↓ moves across the tables, and the Project filter leaves
// the chosen project's one group, or none.
test("Sessions, Needs you and Recent group rows under each project's heading; a heading selects nothing, ↑/↓ moves across groups, and the Project filter shows one group or none", async () => {
	const [ga, gb, gc] = ["gra", "grb", "grc"].map((n) => repo(n)), now = Date.now();
	const done = (id, ago) => JSON.stringify({ runId: `${id}d`, id, title: `${id} finished`, role: "generator", start: now - (ago + 10) * 60_000, end: new Date(now - ago * 60_000).toISOString(), exit: 0, status: "open", labels: ["needs-review"], landed: false, notes: [], omp: null }) + "\n";
	for (const [r, p, ends] of [[ga, "ga", [30, 50]], [gb, "gb", [20, 40]]]) {
		owner(r, 2);
		for (const n of [1, 2]) running(r, { runId: `${p}${n}`, id: `${p}${n}`, title: `${p}${n} work` });
		board(r, { alerts: { [`${p}1`]: "stuck" } });
		r.put("log.jsonl", done(`${p}3`, ends[0]) + done(`${p}4`, ends[1]));
	}
	setProjects(ga.dir, gb.dir, gc.dir);
	ctl("resize", "5800", "800");
	ctl("plugins", "run", "plugin.roundhouse.loops");
	// all in this, the focused, block: earlier tests' blocks may stay open beside it, listing the same projects
	const shown = () => region(MAIN).map((n) => n.text).join("\n");
	const selected = () => focusedNodes().filter((n) => n.role === "row" && n["aria-selected"] === "true").map((n) => n.children.find((c) => c.title)?.title ?? "?");
	const ungrouped = () => [focusedNodes().filter((n) => classed(n, "sf-badge") && ["gra", "grb", "grc"].includes(textOf(n))).length, heads().includes("Project")];
	await until("both projects' sessions", () => activeView() === "Sessions" && ["ga1 work", "gb2 work"].every((t) => shown().includes(t)), 10_000);
	expect([groupHeads(), tablesIn(/\bsf-main\b/), ungrouped()]).toEqual([["gra", "grb"], 2, [0, false]]);
	expect(shown().indexOf("ga2 work")).toBeLessThan(shown().indexOf("gb1 work"));
	shot("grouped-sessions");

	// a click on a heading selects nothing: the inspector still says so
	click(focusedNodes().find((n) => classed(n, "sf-rule") && textOf(n) === "grb"));
	await polls(1);
	expect([selected(), shown().includes("No session selected")]).toEqual([[], true]);
	// ↓ from nothing: gra's rows, then on into grb's table; ↑ back across
	const moves = [];
	for (const k of ["ArrowDown", "ArrowDown", "ArrowDown", "ArrowDown", "ArrowUp", "ArrowUp"]) {
		const before = selected().join();
		ctl("key", k);
		await until(`${k} to move`, () => selected().join() !== before, 5_000);
		moves.push(selected().join());
	}
	expect(moves).toEqual(["ga1 work", "ga2 work", "gb1 work", "gb2 work", "gb1 work", "ga2 work"]);
	shot("grouped-arrows");

	await showView("Needs you");
	await until("both alerts", () => shown().includes("ga1 work") && shown().includes("gb1 work"), 5_000);
	expect([groupHeads(), ungrouped()]).toEqual([["gra", "grb"], [0, false]]);
	shot("grouped-needs");
	// Recent: gra's two then grb's, each newest first, though grb's ended between gra's
	await showView("Recent");
	await until("the finished sessions", () => ["ga3", "ga4", "gb3", "gb4"].every((t) => shown().includes(`${t} finished`)), 5_000);
	expect([groupHeads(), ungrouped()]).toEqual([["gra", "grb"], [0, false]]);
	const at = ["ga3", "ga4", "gb3", "gb4"].map((t) => shown().indexOf(`${t} finished`));
	expect(at).toEqual(at.toSorted((x, y) => x - y));
	shot("grouped-recent");

	// the filter on grb: its one group in each view; on grc, which has no rows: none, the empty line instead
	await chooseProject("grb");
	for (const [view, t] of [["Recent", "gb3 finished"], ["Needs you", "gb1 work"], ["Sessions", "gb2 work"]]) {
		await showView(view);
		await until(`only grb in ${view}`, () => shown().includes(t) && !/\bga\d/.test(shown()), 5_000);
		expect([view, groupHeads()]).toEqual([view, ["grb"]]);
	}
	shot("grouped-filter-one");
	await chooseProject("grc");
	await until("grc's empty Sessions", () => shown().includes("Nothing is running"), 5_000);
	expect(groupHeads()).toEqual([]);
	shot("grouped-filter-none");
	await chooseProject("All");
	ctl("close");
	setProjects();
	ctl("resize", "3600", "900");
}, 90_000);

// lambda has scripts/check and mu doesn't; neither has .roundhouse.json. mu's init fails (kata refuses).
test("Set up asks for the check, runs roundhouse init with it, lists what init wrote and says to commit it; a failing init shows its error", async () => {
	const lambda = repo("lambda"), mu = repo("mu");
	mkdirSync(join(lambda.dir, "scripts"));
	writeFileSync(join(lambda.dir, "scripts/check"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
	await addTyped(lambda.dir);
	await until("lambda listed", () => listed("lambda"), 10_000);
	await addTyped(mu.dir);
	await until("mu listed, not set up", () => listed("mu") && button("Set up", "mu") && button("Set up", "lambda"), 10_000);
	expect(cardText("mu")).toContain("not set up");
	shot("not-set-up");

	// Esc closes the overlay and runs nothing
	press("Set up", "lambda");
	await until("the check overlay", () => overlay().some((n) => n.text.startsWith("Check command for lambda")), 5_000);
	ctl("key", "Escape");
	await until("the overlay closed", () => overlay().length === 0, 5_000);
	expect(existsSync(join(lambda.dir, ".roundhouse.json"))).toBe(false);

	press("Set up", "lambda");
	await until("the check overlay", () => overlay().some((n) => n.text.startsWith("Check command for lambda")), 5_000);
	const asked = overlay().map((n) => n.text);
	for (const t of ["Set up lambda", "scripts/check", "Cancel", "Set up"]) expect(asked).toContain(t); // the suggestion filled in
	ctl("wait", "400"); // the overlay's pop-in, so the shot shows it
	shot("check-prompt");
	ctl("key", "Enter"); // the suggestion, scripts/check, as it stands
	await until("the overlay closed", () => overlay().length === 0, 5_000);
	await until("what init wrote", () => cardText("lambda").includes("roundhouse init wrote:"), 30_000);
	for (const t of [".roundhouse.json", ".kata.toml", "Commit them on a branch and merge it to main ", "(README › Set up a project)"]) expect(cardText("lambda")).toContain(t);
	expect(JSON.parse(readFileSync(join(lambda.dir, ".roundhouse.json"), "utf8")).check).toBe("scripts/check");
	expect(Bun.spawnSync(["git", "log", "--oneline"], { cwd: lambda.dir }).stdout.toString().trim().split("\n")).toHaveLength(1); // nothing committed
	await until("lambda set up", () => !button("Set up", "lambda"), 5_000);
	shot("set-up");

	writeFileSync(join(env.HOME, "fail-kata-init"), "");
	press("Set up", "mu");
	await until("the check overlay", () => overlay().some((n) => n.text.startsWith("Check command for mu")), 5_000);
	ctl("type", '"make check"');
	await until("the typed check", () => overlay().some((n) => n.text === "make check"), 5_000);
	ctl("wait", "400");
	shot("check-typed");
	click(overlay().find((n) => n.text === "Set up" && /\bsf-btn-label\b/.test(n.class ?? "")));
	await until("init's error", () => cardText("mu").includes("kata init failed: kata: init refused: no daemon"), 30_000);
	expect(cardText("mu")).toContain("roundhouse init failed");
	expect(existsSync(join(mu.dir, ".roundhouse.json"))).toBe(false);
	expect(button("Set up", "mu")).not.toBe(null);
	shot("set-up-failed");
	unlinkSync(join(env.HOME, "fail-kata-init"));
}, 120_000);

test("Remove forgets the project and leaves its checkout, kata project and running loop alone", async () => {
	const kappa = repo("kappa"), sigma = repo("sigma");
	ctl("plugins", "fixtures"); // loads the plugin when this test runs alone (-t), reloads it after the others
	for (const r of [kappa, sigma]) writeFileSync(join(r.dir, ".roundhouse.json"), "{}\n");
	owner(kappa, 2);
	board(kappa, {});
	setProjects(sigma.dir, kappa.dir);
	const status = (dir) => Bun.spawnSync(["git", "status", "--porcelain", "--untracked-files=all"], { cwd: dir }).stdout.toString();
	const projectsFile = join(env.HOME, "fake-kata-projects.json"), earlier = existsSync(projectsFile) ? readFileSync(projectsFile, "utf8") : null;
	writeFileSync(projectsFile, JSON.stringify({ sigma: [sigma.dir], kappa: [kappa.dir] })); // the kata projects Remove must leave alone
	const kataProjects = readFileSync(projectsFile, "utf8");
	const before = { sigma: status(sigma.dir), kappa: status(kappa.dir), owner: readFileSync(join(kappa.dir, ".git/roundhouse/loop.lock/owner.json"), "utf8") };
	await reopenBlock();
	await showView("Projects");
	await until("both listed", () => listed("sigma") && listed("kappa"), 10_000);
	press("Remove", "sigma");
	await until("sigma gone", () => !block().includes("sigma"), 10_000);
	press("Remove", "kappa");
	await until("kappa gone", () => !block().includes("kappa"), 10_000);
	shot("removed");
	expect({ sigma: status(sigma.dir), kappa: status(kappa.dir), owner: readFileSync(join(kappa.dir, ".git/roundhouse/loop.lock/owner.json"), "utf8") }).toEqual(before);
	expect(readFileSync(projectsFile, "utf8")).toBe(kataProjects);
	if (earlier === null) rmSync(projectsFile); else writeFileSync(projectsFile, earlier); // as the next test expects it
	await polls(2); // a poll later, sigma is still gone
	expect(block()).not.toContain("sigma");
}, 120_000);

// roundhouse#jvww: hm's (fake) loop is asked to stop and exits by itself before an answer; later its project is removed
// while the strip asks again. Neither leaves the strip's state behind: ↵ presses the card's primary button (Start).
test("Stop's strip closes when its loop stops by itself or its project is removed, and ↵ then presses the project's primary button", async () => {
	const hm = project("hm");
	board(hm, {});
	const loop = () => {
		const p = Bun.spawn(["sh", "-c", `while [ -d "$0" ]; do sleep 0.1; done`, hm.dir]); // ends with its repo
		hm.put("loop.lock/owner.json", { pid: p.pid, protocol: 2, token: "t", slots: 1 });
		return p;
	};
	const asks = () => bar().includes("Stop hm's loop?");
	let fake = loop();
	try {
		setProjects(hm.dir);
		ctl("plugins", "fixtures"); // loads the plugin when this test runs alone (-t)
		await reopenBlock();
		await showView("Projects");
		await until("hm running, with Stop", () => button("Stop", "hm"), 10_000);
		press("Stop", "hm");
		await until("Stop's strip", asks, 5_000);
		fake.kill();
		await until("hm stopped, with Start, and the strip gone", () => button("Start", "hm") && !asks(), 10_000);
		ctl("key", "Enter"); // Start, the card's primary: its panel opens
		await until("Start's panel", () => button("Start loop", "hm"), 10_000);
		shot("strip-gone-enter-starts");
		press("Cancel", "hm");
		await until("the panel closed", () => !button("Start loop", "hm"), 5_000);
		fake = loop();
		await until("hm running again", () => button("Stop", "hm"), 10_000);
		press("Stop", "hm");
		await until("Stop's strip again", asks, 5_000);
		press("Remove", "hm");
		await until("hm gone, the strip with it", () => cardOf("hm") === null && !asks(), 10_000);
		setProjects(hm.dir); // listed again, its loop still running: no strip comes back
		await until("hm listed again", () => button("Stop", "hm"), 10_000);
		await polls(2);
		expect(asks()).toBe(false);
	} finally {
		fake.kill();
	}
}, 90_000);

// roundhouse#jvww: the Add project overlay's path field edits at its caret, which ←/→ move a character at a time (an
// astral one, two UTF-16 units, at once); Backspace deletes the character before it.
test("the Add project overlay's field moves its caret with ←/→ and edits mid-text, multibyte text included", async () => {
	ctl("plugins", "fixtures"); // loads the plugin when this test runs alone (-t)
	await reopenBlock();
	await pressAdd();
	click(overlay().find((n) => n.text === "Other folder…"));
	await until("the path field", () => overlay().some((n) => n.text === "Full path of the project's checkout"), 5_000);
	const field = () => ctl("tree", ".sf-overlay .sf-input").nodes[0]?.text ?? "";
	const reads = (want) => until(`the field reading "${want}"`, () => field().includes(want), 5_000).catch((e) => { throw new Error(`${e.message}; it reads "${field()}"`); });
	ctl("type", '"/srv/ab"');
	await reads("/srv/ab");
	ctl("key", "ArrowLeft");
	ctl("key", "ArrowLeft");
	ctl("type", '"X"');
	await reads("/srv/Xab");
	ctl("type", '"é"');
	await reads("/srv/Xéab");
	ctl("key", "Backspace");
	await reads("/srv/Xab");
	ctl("type", JSON.stringify("😀"));
	await reads("/srv/X😀ab");
	ctl("key", "ArrowLeft");
	ctl("type", '"Y"');
	await reads("/srv/XY😀ab");
	ctl("key", "ArrowRight");
	ctl("key", "Backspace");
	await reads("/srv/XYab");
	ctl("key", "Home");
	ctl("type", '"~"');
	await reads("~/srv/XYab");
	ctl("key", "End");
	ctl("type", '"/"');
	await reads("~/srv/XYab/");
	shot("add-field-caret");
	ctl("key", "Escape");
	await until("the overlay closed", () => overlay().length === 0, 5_000);
}, 60_000);

// Start runs the real bin/roundhouse headless under the plugin's host half (here serve's), with no tab or
// pane of its own. $HOME/.local/bin, which the plugin puts on its processes' PATH ahead of Tern's own, holds
// fake omp (its model probe fails bad/* selectors) and caffeinate; bun is found where mise keeps it
// ($HOME/.local/share/mise/installs/bun/<version>/bin) and kata is the fake one in $HOME/.bun/bin. Each
// project's issues are fake-kata.json in its checkout. The plugin reads these folders as it loads: restart
// Tern after this.
const loopTools = () => {
	const bin = join(env.HOME, ".local/bin"), mise = join(env.HOME, ".local/share/mise/installs/bun/1.0.0/bin");
	if (existsSync(bin)) return;
	mkdirSync(bin, { recursive: true });
	const put = (name, text) => writeFileSync(join(bin, name), text, { mode: 0o755 });
	put("omp", `#!/bin/sh\nprev=; for a; do [ "$prev" = --model ] && model=$a; prev=$a; done\ncase $model in bad/*) printf 'Model "%s" not found\\n' "$model" >&2; exit 1;; esac\necho OK\n`);
	put("caffeinate", "#!/bin/sh\nexit 0\n");
	mkdirSync(mise, { recursive: true });
	symlinkSync(process.execPath, join(mise, "bun"));
};
// A set-up project: .roundhouse.json committed (with `extra`), its fake issues beside it.
const project = (name, extra = {}, issues = {}) => {
	const r = repo(name);
	writeFileSync(join(r.dir, ".roundhouse.json"), JSON.stringify({ check: "true", ...extra }));
	writeFileSync(join(r.dir, ".git/info/exclude"), "fake-kata.*\n");
	writeFileSync(join(r.dir, "fake-kata.json"), JSON.stringify({ issues }));
	for (const args of [["add", ".roundhouse.json"], ["commit", "-qm", "set up"]]) expect(Bun.spawnSync(["git", ...args], { cwd: r.dir, env: gitEnv }).exitCode).toBe(0);
	return r;
};
const stopLoop = (dir) => Bun.spawnSync([process.execPath, resolve(import.meta.dir, "../bin/roundhouse"), "--stop", "--now"], { cwd: dir, env: gitEnv });
const statusOf = (dir) => JSON.parse(Bun.spawnSync([process.execPath, resolve(import.meta.dir, "../bin/roundhouse"), "status", "--json"], { cwd: dir, env: gitEnv }).stdout.toString());
const ownerOf = (r) => { try { return JSON.parse(readFileSync(r.state("loop.lock/owner.json"), "utf8")); } catch { return null; } };
// Whether the host half keeps dir's loop running (its kv entry's run, set by Start, cleared by a stop): supervise
// starts only those.
const keptRunning = (dir) => {
	try { return JSON.parse(readFileSync(join(tmp, "config/plugin-data/roundhouse/kv.json"), "utf8")).projects.some((p) => p.path === dir && p.run === true); } catch { return false; }
};
const slotsShown = (name) => (cardText(name).match(/With (\d+) slots/) ?? [])[1];
// The panel's slot field (the input keyed "slots <dir>"), its count, and a click on its stepper's inc or dec.
const slotsField = (name) => `.sf-input[data-id$="slots ${join(tmp, "repos", name)}"]`;
const counter = (name) => Number(ctl("tree", slotsField(name)).nodes[0]?.text?.match(/\d+/)?.[0]);
const step = (name, act) => click(ctl("tree", `${slotsField(name)} .sf-in-stepb[data-act="${act}"]`).nodes[0]);
// Whether the panel and its preview show count n, settled.
const settled = (name, n) => counter(name) === n && slotsShown(name) === String(n) && !/Updating…|Working out/.test(cardText(name));
// Opens Start's panel on `name` (unless open) and sets its slot count with the stepper, waiting for each preview.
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
		step(name, at > slots ? "dec" : "inc");
		await seen(`${name}'s preview for ${next} slots`, () => settled(name, next));
	}
};
const sessions = () => ctl("state").sessions.map((s) => `${s.name}:${s.tabs}${s.current ? "*" : ""}`);
// In tern serve, a session made after start-up stops the blocks already open from polling (see zeta's test):
// a new block, opened beside the focused shell, takes over. It's the only one: every Roundhouse block in the
// session's tabs is closed first, whatever earlier tests left open (a failing one leaves its block).
const reopenBlock = async () => {
	for (let tab = ctl("state").tabs.length; tab > 0; tab--) {
		ctl("tab", String(tab));
		// each pane once; a close starts the count again over the panes left
		for (let left = ctl("state").panes.length; left > 0; left--) {
			if (!ctl("state").focused.label.startsWith("Roundhouse")) ctl("focus", "next");
			else left = (ctl("close"), ctl("state").panes.length + 1);
		}
	}
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await until("the reopened block", () => button("Add project"), 10_000);
};

// xi has three ready issues, one needing you and one blocked: the preview names what each slot count launches.
test("Start's panel shows what the loop would launch with the chosen slots and why the rest is skipped, and follows the slot count", async () => {
	loopTools();
	const issue = (id, more = {}) => ({ short_id: id, title: `Xi ${id}`, status: "open", labels: [], owner: null, priority: 1, created_at: `2026-01-0${id.slice(1)}T00:00:00Z`, metadata: { "intake.done": "done" }, comments: [], ...more });
	const xi = project("xi", {}, { x1: issue("x1"), x2: issue("x2"), x3: issue("x3"), x4: issue("x4", { labels: ["needs-human"] }), x5: issue("x5", { blocked: true }) });
	await restartTern();
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await until("the block", () => button("Add project"), 10_000);
	await addTyped(xi.dir);
	await until("xi listed with Start", () => button("Start", "xi"), 10_000);
	// a stopped project is one row; selected, its card's Start is the screen's only primary button
	expect(region(/\bsf-main\b/, true).filter((n) => n.role === "row" && has(n.children, (c) => c.role === "cell" && has(c, (t) => t.text === "xi"))).length).toBe(1);
	expect(textsIn(projectRow("xi")).map((t) => t.trim()).filter(Boolean)).toEqual(["xi", "stopped"]);
	expect(primaries()).toEqual(["Start"]);
	shot("stopped-selected");
	press("Start", "xi");
	await until("xi's preview at the default 8 slots", () => cardText("xi").includes("With 8 slots it would launch now:"), 15_000);
	let t = cardText("xi");
	for (const s of ["x1", "Xi x1", "x2", "x3", "Skipped:", "x4", "needs-human: waiting on you", "x5"]) expect(t).toContain(s);
	expect(t).not.toContain("Not checked");
	expect(primaries()).toEqual([expect.stringContaining("Start loop")]);
	shot("start-preview-8");
	await startPanel("xi", 2);
	t = cardText("xi");
	expect(t).toContain("With 2 slots it would launch now:");
	expect(t).toContain("no free slot (2 slots, 0 in use)"); // x3
	expect(t.indexOf("x3")).toBeGreaterThan(t.indexOf("Skipped:"));
	shot("start-preview-2");
	await startPanel("xi", 3);
	expect(cardText("xi")).not.toContain("no free slot");
	expect(existsSync(xi.state("loop.lock"))).toBe(false); // a preview starts nothing
	// the stepper never goes below one slot
	await startPanel("xi", 1);
	step("xi", "dec");
	await polls(1); // the stepper's click answered by a poll's redraw
	expect(settled("xi", 1)).toBe(true);
	shot("start-preview-1");
	press("Cancel", "xi");
	await until("the panel closed", () => !/With \d+ slots/.test(cardText("xi")), 5_000);
}, 120_000);

// 1p2x: slotted's loop (a shell standing in for it) runs o1 at 2 slots with o2..o5 ready and h1 waiting on you. The
// test plays the loop's part where the block's commands ask it to act: it takes the slot count --slots writes, and the
// pause --pause writes, into its lock and board.
test("a running loop's card has a Slots field that Apply sends once, and a read-only preview at the loop's own slots, refreshed after a slot change, Pause and Resume; a refresh keeps the selection and a half-typed reply", async () => {
	loopTools();
	const om = (id, more = {}) => ({ short_id: id, title: `Slotted ${id}`, status: "open", labels: [], owner: null, priority: 1, created_at: `2026-01-0${id.slice(1)}T00:00:00Z`, metadata: { "intake.done": "done" }, comments: [], ...more });
	const slotted = project("slotted", {}, {
		o1: om("o1", { owner: "generator", labels: ["generating"], metadata: { "intake.done": "done", "work.run": "r1" } }),
		o2: om("o2"), o3: om("o3"), o4: om("o4"), o5: om("o5"),
		h1: om("h1", { labels: ["needs-human"], comments: [{ author: "evaluator", body: "Which name?", created_at: new Date().toISOString() }] }),
	});
	const fakeLoop = Bun.spawn(["sh", "-c", `while [ -d "$0" ]; do sleep 0.1; done`, slotted.dir]); // ends with its repo
	const lock = (slots) => slotted.put("loop.lock/owner.json", { pid: fakeLoop.pid, protocol: 2, token: "t", slots, run: 1 });
	const kataLog = join(slotted.dir, "fake-kata.log"), writes = () => (existsSync(kataLog) ? readFileSync(kataLog, "utf8").split("\n").filter((l) => /^(claim|assign|unassign|label|meta|comment|edit|close|create)\b/.test(l)) : []);
	const kvFile = join(tmp, "config/plugin-data/roundhouse/kv.json");
	const listedBefore = (() => { try { return JSON.parse(readFileSync(kvFile, "utf8")).projects ?? []; } catch { return []; } })();
	try {
		lock(2);
		board(slotted, { paused: false });
		running(slotted, { runId: "r1", id: "o1", title: "Slotted o1" });
		await restartTern();
		setProjects(slotted.dir);
		ctl("plugins", "run", "plugin.roundhouse.loops");
		await showView("Projects");
		const preview = (n, inUse = 1) => `With ${n} slots, ${inUse} in use it would launch`;
		await until("slotted's preview at 2 slots", () => cardText("slotted").includes(`${preview(2)} now:`) && !/Updating…|Working out/.test(cardText("slotted")), 30_000).catch((e) => { throw new Error(`${e.message}; slotted's card:\n${cardText("slotted")}\n--- shown:\n${shown()}`); });
		let t = cardText("slotted");
		expect(t.split("no free slot (2 slots, 1 in use)").length - 1).toBe(3); // o3, o4, o5
		expect(t.indexOf("o2")).toBeLessThan(t.indexOf("Skipped:"));
		expect(t).not.toContain("Not checked");
		expect(t).toContain("owned by generator (generating)"); // o1, the running one
		shot("live-preview");

		// the Slots stepper only changes the field: stepping 2 → 5 sends no --slots. Apply sends one `roundhouse --slots 5`, and
		// is disabled while the field matches the loop's count. Revert and Esc put the field back. Once the loop runs 5, the
		// preview follows and the entry keeps it.
		const field = `.sf-input[data-id$="live-slots ${slotted.dir}"]`;
		const slotsOf = () => Number(ctl("tree", field).nodes[0]?.text?.match(/\d+/)?.[0]);
		const stepLive = (act) => click(ctl("tree", `${field} .sf-in-stepb[data-act="${act}"]`).nodes[0]);
		const applyDisabled = () => { let b = null; has(cardOf("slotted"), (n) => n.tag === "button" && has(n, isButton("Apply")) && (b = n)); return /\bdisabled\b/.test(b?.class ?? ""); };
		const sent = () => existsSync(slotted.state("slots"));
		expect(slotsOf()).toBe(2);
		expect(applyDisabled()).toBe(true);
		expect(button("Revert", "slotted")).toBe(null);
		stepLive("inc");
		await until("the field at 3", () => slotsOf() === 3, 5_000);
		expect(applyDisabled()).toBe(false);
		expect(button("Revert", "slotted")).not.toBe(null);
		stepLive("dec");
		await until("the field back at 2", () => slotsOf() === 2 && applyDisabled() && button("Revert", "slotted") === null, 5_000);
		stepLive("inc"); stepLive("inc"); stepLive("inc");
		await until("the field at 5", () => slotsOf() === 5, 5_000);
		shot("live-slots-draft-5");
		await polls(2);
		expect(sent()).toBe(false);
		expect(cardText("slotted")).toContain(`${preview(2)} now:`); // the preview is still the loop's own
		click(button("Revert", "slotted"));
		await until("Revert", () => slotsOf() === 2 && applyDisabled(), 5_000);
		stepLive("inc");
		await until("the field at 3 again", () => slotsOf() === 3, 5_000);
		ctl("key", "Escape");
		await until("Esc", () => slotsOf() === 2 && applyDisabled(), 5_000);
		stepLive("inc"); stepLive("inc"); stepLive("inc");
		await until("the field at 5 again", () => slotsOf() === 5, 5_000);
		press("Apply", "slotted");
		await until("roundhouse --slots 5", () => { try { return JSON.parse(readFileSync(slotted.state("slots"), "utf8")).slots === 5; } catch { return false; } }, 10_000);
		unlinkSync(slotted.state("slots"));
		await polls(2);
		expect(sent()).toBe(false); // one send
		lock(5);
		await until("the preview at 5 slots", () => cardText("slotted").includes(`${preview(5)} now:`) && !/Updating…/.test(cardText("slotted")), 15_000);
		expect(slotsOf()).toBe(5);
		expect(applyDisabled()).toBe(true);
		await until("the entry keeps 5 slots", () => JSON.parse(readFileSync(join(tmp, "config/plugin-data/roundhouse/kv.json"), "utf8")).projects.find((p) => p.path === slotted.dir)?.slots === 5, 5_000);
		shot("live-slots-5");
		lock(3);
		await until("the preview at 3 slots", () => cardText("slotted").includes(`${preview(3)} now:`) && slotsOf() === 3, 15_000);
		expect(cardText("slotted").split("no free slot (3 slots, 1 in use)").length - 1).toBe(2); // o4 and o5 wait

		// Pause: nothing would launch; Resume: the launches are back
		press("Pause", "slotted");
		await until("roundhouse --pause", () => existsSync(slotted.state("paused")), 10_000);
		board(slotted, { paused: true });
		await until("the paused preview", () => cardText("slotted").includes("The loop is paused: it launches nothing until it's resumed.") && cardText("slotted").includes(`${preview(3)} nothing now.`), 15_000);
		shot("live-paused");
		press("Resume", "slotted");
		await until("roundhouse --resume", () => !existsSync(slotted.state("paused")), 10_000);
		board(slotted, { paused: false });
		await until("the resumed preview", () => cardText("slotted").includes(`${preview(3)} now:`) && !cardText("slotted").includes("The loop is paused"), 15_000);

		// a refresh while slotted's row is selected keeps it selected
		const selected = () => focusedNodes().some((n) => n.role === "row" && n["aria-selected"] === "true" && has(n.children, (c) => c.role === "cell" && has(c, (x) => x.text === "slotted")));
		await until("slotted's row selected", () => selected() || pickProject("slotted"), 5_000);
		lock(2);
		await until("the preview back at 2 slots", () => headed("slotted") && textsIn(headed("slotted")).join("\n").includes(`${preview(2)} now:`), 15_000);
		expect(selected()).toBe(true);

		// a refresh while a reply is half typed in Needs you keeps the selected row and the draft
		await showView("Needs you");
		const draft = () => { const n = node((x) => /\bsf-ed-text\b/.test(x.class ?? "")); return n ? n.text ?? "" : null; };
		await until("h1's row", () => cellOf("h1"), 10_000);
		click(cellOf("h1"));
		await until("h1's reply field", () => draft() === "", 10_000);
		ctl("type", JSON.stringify("Half a rep"));
		await until("the typed draft", () => draft() === "Half a rep", 5_000);
		lock(4);
		await polls(3); // the preview reruns behind this view
		expect(draft()).toBe("Half a rep");
		expect(shown()).toContain("Slotted h1"); // h1 still selected: its card shows
		shot("live-refresh-keeps-reply");
		await showView("Projects");
		await until("slotted's preview at 4 slots", () => cardText("slotted").includes(`${preview(4)} now:`), 5_000);
		await showView("Needs you");
		await until("h1's draft kept", () => draft() === "Half a rep", 5_000);
		expect(writes()).toEqual([]); // no preview claimed, labelled or wrote anything in kata
		expect(existsSync(slotted.state("runs/r1.json")) && readdirSync(slotted.state("runs"))).toEqual(["r1.json"]);
	} finally {
		fakeLoop.kill();
		setKv({ projects: listedBefore }); // the tests after list their own projects beside the earlier ones, not slotted
	}
}, 180_000);

// nu has a shell in the Tern session "nu-work" of the temp daemon, which the loop's `tern` talks to: its
// sessions open there. serve (whose host half runs the loop) gets a PATH with neither bun nor kata.
test("Start runs the loop under the plugin with no pane, even when Tern's PATH lacks bun; a killed loop is started again; Stop now stops it for good", async () => {
	loopTools();
	const nu = project("nu");
	await restartTern({ PATH: `${dirname(Bun.which("tern"))}:/usr/bin:/bin` });
	expect(Bun.spawnSync(["sh", "-c", "command -v bun || command -v kata"], { env: { PATH: `${dirname(Bun.which("tern"))}:/usr/bin:/bin` } }).exitCode).not.toBe(0);
	// the temp daemon stops once idle with no session (the tests before used serve's): start it again if so
	if (!existsSync(env.TERN_DAEMON_SOCKET)) {
		await daemon.exited;
		daemon = ternProc(["tern", "daemon", "--socket", env.TERN_DAEMON_SOCKET]);
		await until("the temp daemon's socket", () => existsSync(env.TERN_DAEMON_SOCKET));
	}
	expect(run(["tern", "new", "session", "nu-work", "--cwd", nu.dir, "--json"])).toMatchObject({ code: 0 });
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await until("the block", () => button("Add project"), 10_000);
	await addTyped(nu.dir);
	await until("nu listed with Start", () => button("Start", "nu"), 10_000);
	try {
		await startPanel("nu", 2);
		const before = { focused: ctl("state").focused.id, sessions: sessions() };
		press("Start loop", "nu");
		const clicked = Date.now();
		await until("status --json: nu's loop running", () => statusOf(nu.dir).running === true, 5_000);
		const took = Date.now() - clicked;
		if (process.env.TERN_SHOTS) writeFileSync(join(shots, "start-took.json"), JSON.stringify({ nuRunningMsAfterStartLoop: took }, null, 2));
		const owner = ownerOf(nu);
		expect(owner).toMatchObject({ slots: 2, session: "nu-work" }); // headless, its sessions in nu-work
		expect(Bun.spawnSync(["lsof", "-a", "-p", String(owner.pid), "-d", "cwd", "-Fn"]).stdout.toString()).toContain(`n${nu.dir}\n`);
		// bin/roundhouse (the loop's parent) runs under the Tern that runs the plugin, not a shell in a pane
		const ppid = (pid) => Bun.spawnSync(["ps", "-o", "ppid=", "-p", String(pid)]).stdout.toString().trim();
		expect(Bun.spawnSync(["ps", "-o", "comm=", "-p", ppid(ppid(owner.pid))]).stdout.toString()).toMatch(/tern\s*$/);
		expect({ focused: ctl("state").focused.id, sessions: sessions() }).toEqual(before); // no tab or pane of its own
		await until("nu running at 0/2 busy", () => cardText("nu").includes("0/2 busy"), 10_000);
		shot("started");

		process.kill(owner.pid, "SIGKILL");
		await until("nu's loop started again", () => { const o = ownerOf(nu); return o && o.pid !== owner.pid && pidAlive(o.pid); }, 15_000);
		await until("nu running again", () => cardText("nu").includes("0/2 busy"), 10_000);

		press("Stop", "nu");
		await until("Stop's strip", () => button("Stop now", "Stop nu's loop?"), 5_000);
		press("Stop now", "Stop nu's loop?");
		await until("nu stopped, with Start", () => cardText("nu").split("\n").includes("stopped") && button("Start", "nu"), 15_000);
		await until("nu no longer kept running", () => !keptRunning(nu.dir), 5_000); // what supervise acts on
		await polls(2);
		expect(statusOf(nu.dir).running).toBe(false);
		shot("stopped-for-good");
	} finally {
		stopLoop(nu.dir);
	}
	press("Start", "nu"); // offers the slots nu last started with
	await until("nu's panel at 2 slots", () => slotsShown("nu") === "2", 15_000);
	press("Cancel", "nu");
	await until("nu's panel closed", () => !/With \d+ slots/.test(cardText("nu")), 5_000);
	// nu's loop was stopped from the block: Remove drops its card, listed or not, and later polls don't bring it back
	press("Remove", "nu");
	await until("nu's card gone", () => cardOf("nu") === null, 10_000);
	await polls(2);
	expect(cardOf("nu")).toBe(null);
}, 120_000);

// pi's .roundhouse.json names a model the probe refuses.
test("a loop that exits at startup shows its error on the stopped project and isn't started again", async () => {
	loopTools();
	const pi = project("pi", { model: "bad/nope" });
	await reopenBlock();
	await addTyped(pi.dir);
	await until("pi listed with Start", () => button("Start", "pi"), 10_000);
	await startPanel("pi", 3);
	press("Start loop", "pi");
	await until("pi's startup error", () => cardText("pi").includes("The loop exited at startup: Model bad/nope (generator, evaluator) failed its startup probe"), 15_000);
	expect(cardText("pi").split("\n")).toContain("stopped");
	expect(button("Start", "pi")).not.toBe(null);
	const at = JSON.parse(readFileSync(pi.state("start-error.json"), "utf8")).at;
	await until("pi no longer kept running", () => !keptRunning(pi.dir), 5_000);
	await polls(2);
	expect(JSON.parse(readFileSync(pi.state("start-error.json"), "utf8")).at).toBe(at);
	expect(cardText("pi").split("\n")).toContain("stopped");
	shot("start-failed");
}, 120_000);

// roundhouse#jvww: cs's loop process is launched but held before it takes its lock (a bun first on the host's PATH that
// waits for a file before `run --session`): its card says starting and offers no Cancel start, since the block can't
// cancel a launched loop, only Stop it once it's up.
test("Cancel start isn't offered once the block has launched the loop's process", async () => {
	loopTools();
	const cs = project("cs");
	const wrapper = join(env.HOME, ".bun/bin/bun"), held = join(tmp, "run-held"), go = join(tmp, "run-go");
	writeFileSync(wrapper, `#!/bin/sh\ncase " $* " in *" run --session "*) touch "${held}"; while [ ! -e "${go}" ]; do sleep 0.05; done;; esac\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 });
	try {
		setProjects(cs.dir);
		ctl("plugins", "fixtures"); // its PATH now has the folders loopTools made
		await reopenBlock();
		await showView("Projects");
		await until("cs with Start", () => button("Start", "cs"), 10_000);
		await startPanel("cs", 1);
		press("Start loop", "cs");
		await until("the loop's process launched and held", () => existsSync(held), 10_000);
		await polls(2);
		expect(cardText("cs").split("\n")).toContain("starting");
		expect(button("Cancel start", "cs")).toBe(null);
		shot("launched-no-cancel-start");
		writeFileSync(go, "");
		await until("cs running, with Stop", () => statusOf(cs.dir).running === true && button("Stop", "cs"), 15_000);
		expect(button("Cancel start", "cs")).toBe(null);
	} finally {
		writeFileSync(go, "");
		rmSync(wrapper, { force: true });
		stopLoop(cs.dir);
	}
	await until("cs no longer kept running", () => !keptRunning(cs.dir), 10_000);
}, 120_000);

// kappa runs a loop the plugin didn't start (none is marked to run) and, after a fresh Tern, no block is
// open: the host polls every backstop period (10 s, scaled to 5 s here), which the kv `tower` it sets shows (kappa's busy count follows its runs).
// Opening the block polls at once. Then a listed path too long for an argument list (E2BIG) makes the
// poll's process fail to start: the block shows why, and the polls go on once the path is gone.
test("with nothing open or kept running the host polls every 10 s; opening the block shows fresh data within 2 s; a poll that can't start shows its error and polling goes on", async () => {
	const kappa = repo("kappa");
	owner(kappa, 2);
	board(kappa, {});
	setProjects(kappa.dir);
	const idle = 5_000; // the backstop at this scale; polls come every 1 s for 5 s after a block opens
	await restartTern({ ROUNDHOUSE_TIME_SCALE: "0.5" });
	await shellIn(kappa.dir);
	const kv = join(tmp, "config/plugin-data/roundhouse/kv.json");
	const busy = () => {
		try { return JSON.parse(readFileSync(kv, "utf8")).tower?.status?.find((s) => s.dirs.includes(kappa.dir))?.segments[0].text ?? null; } catch { return null; }
	};
	await until("kappa in the tower", () => busy() === "kappa 0/2 busy", 15_000);
	// each change lands a whole idle period after the poll that showed the last one: the first right after a poll,
	// not after the setup above, whose commands let app time run ahead of the test's
	await polls(1);
	const gaps = [];
	for (const [n, change] of [[1, () => running(kappa, { runId: "k1", id: "k1", title: "Kappa one" })], [0, () => unlinkSync(kappa.state("runs/k1.json"))]]) {
		change();
		const at = Date.now();
		await until(`kappa ${n}/2 busy`, () => busy() === `kappa ${n}/2 busy`, 15_000);
		gaps.push(Date.now() - at);
	}
	for (const g of gaps) {
		expect(g).toBeGreaterThan(idle * 0.8);
		expect(g).toBeLessThan(idle + 5_000 * slack()); // the idle period, then the tower's own run (slower on a loaded machine); a busy poll (1 s) would show well before
	}

	running(kappa, { runId: "k2", id: "k2", title: "Kappa two" });
	const opened = Date.now();
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await poll("the open block's fresh kappa", () => block().includes("1/2") && shown().includes("Kappa two"), 2_000 * slack()); // the 2 s contract: the Busy tile and its session
	const fresh = Date.now() - opened;
	shot("poll-fresh");

	setProjects(kappa.dir, join(tmp, "x".repeat(2 * 1024 * 1024))); // over macOS's 1 MiB ARG_MAX
	await until("the poll's start error", () => /roundhouse tower couldn't start: .*Argument list too long/.test(shown()), 10_000);
	expect(shown()).toContain("Kappa two"); // retain the successful snapshot, visibly not live
	expect(shown()).toContain("running (stale)");
	expect(shown()).toMatch(/stale.*updated \d+s ago/);
	const failedStatus = JSON.parse(readFileSync(kv, "utf8")).tower.status.find((s) => s.dirs.includes(kappa.dir));
	expect(failedStatus.segments.some((s) => /stale.*updated \d+s ago/.test(s.text))).toBe(true);
	shot("poll-cant-start");
	setProjects(kappa.dir);
	unlinkSync(kappa.state("runs/k2.json"));
	await until("polling back, with fresh data", () => !shown().includes("couldn't start") && block().includes("0/2") && !shown().includes("Kappa two"), 10_000);
	expect(shown()).not.toContain("(stale)");
	expect(JSON.parse(readFileSync(kv, "utf8")).tower.status.find((s) => s.dirs.includes(kappa.dir)).segments.some((s) => /stale|unavailable/.test(s.text))).toBe(false);
	shot("poll-recovered");
	if (process.env.TERN_SHOTS) writeFileSync(join(shots, "poll.json"), JSON.stringify({ idleGapsMs: gaps, openToFreshMs: fresh }, null, 2));
}, 120_000);

// xi1's session runs a stand-in omp, exec'd in its tab's shell (so its exit ends the pane), which Tern lists as an
// agent from the progress it prints every 0.1 s (the state file's "1": working; Tern can miss a report sent as the
// command starts). At this scale the polls come a minute apart even while hot (the window's agent backstop five):
// the row changes only on what Tern reports. The agent waiting for input (the window's agent_state, then its
// `agents` action to the block) shows as needs you, and the pane's exit (the host's pane_exited: Tern reports no
// agent_finished for an agent typed into a shell) turns the row from working to running, each within 1 s: the
// contract, stretched by slack() alone.
test("a session whose pane exits updates its row within a second, without waiting for the poll", async () => {
	const ex = repo("exits"), bin = join(tmp, "exit-bin"), file = join(bin, "state");
	owner(ex, 2);
	board(ex, {});
	setProjects(ex.dir);
	await restartTern({ ROUNDHOUSE_TIME_SCALE: "30" });
	mkdirSync(bin, { recursive: true });
	writeFileSync(join(bin, "omp"), `#!/bin/sh\nwhile :; do s=$(cat "$1" 2>/dev/null); [ "$s" = exit ] && printf '\\033]9;4;0;0\\007' && exit 0; printf '\\033]9;4;%s;50\\007' "$s"; sleep 0.1; done\n`, { mode: 0o755 });
	writeFileSync(file, "1");
	const pane = await shellIn(ex.dir);
	ctl("type", JSON.stringify(`PATH=${bin}:$PATH; exec omp ${file}`));
	ctl("key", "Enter");
	running(ex, { runId: "x1", id: "xi1", title: "Exits soon", tab: String(pane) });
	const kv = () => JSON.parse(readFileSync(join(tmp, "config/plugin-data/roundhouse/kv.json"), "utf8"));
	await until("xi1's agent working in kv", () => (ctl("wait", "100"), kv().agents?.[pane] === "working"), 10_000);
	ctl("plugins", "run", "plugin.roundhouse.loops"); // polls at once, with the agent working
	const rowOf = () => focusedNodes().find((n) => n.role === "row" && has(n.children, (c) => c.text === "Exits soon")) ?? null;
	const rowState = () => { const r = rowOf(); return r ? textsIn(r).map((t) => t.trim()).find((t) => t === "working" || t === "running") ?? null : null; };
	await until("xi1's row working", () => rowState() === "working", 10_000);
	shot("exit-before");
	// the agent waiting for input: the window's agent_state, and its `agents` action to the block
	writeFileSync(file, "4");
	await poll("xi1's row needing you", () => (ctl("wait", "20"), textsIn(rowOf()).some((t) => t.trim() === "needs you")), 1_000 * slack());
	writeFileSync(file, "1");
	await poll("xi1's row working again", () => (ctl("wait", "20"), rowState() === "working"), 1_000 * slack());
	writeFileSync(file, "exit");
	const at = Date.now();
	await poll("xi1's row running", () => (ctl("wait", "20"), rowState() === "running"), 1_000 * slack());
	const took = Date.now() - at;
	shot("exit-after");
	if (process.env.TERN_SHOTS) writeFileSync(join(shots, "exit-took.json"), JSON.stringify({ paneExitToRowMs: took, pollMs: 60_000 }, null, 2));
}, 120_000);

// One project, its loop kept running (adopted: its lock's owner is this test process), and an open block, with no
// change. A bun ahead of the real one on the host's PATH logs each `roundhouse tower` and `roundhouse supervise` it
// starts. Once the block's opening has cooled (2 s polls for 10 s), a minute (scaled) starts at most a quarter of
// what the 2 s timers this replaced started: one tower and one supervise every 2 s.
test("an idle block starts at most a quarter of the tower and supervise processes the 2 s timers did", async () => {
	const quiet = repo("quiet"), scale = 0.25;
	owner(quiet, 2);
	board(quiet, {});
	setKv({ projects: [{ path: quiet.dir, run: true }] });
	const shim = join(env.HOME, ".bun/bin/bun"), log = join(tmp, "bun-starts.log");
	writeFileSync(shim, `#!/bin/sh\necho "$2" >> '${log}'\nexec '${process.execPath}' "$@"\n`, { mode: 0o755 });
	try {
		await restartTern({ ROUNDHOUSE_TIME_SCALE: String(scale) });
		await shellIn(quiet.dir);
		ctl("type", JSON.stringify("while :; do date; sleep 1; done")); // serve's clock runs only while something draws
		ctl("key", "Enter");
		ctl("plugins", "run", "plugin.roundhouse.loops");
		await until("quiet's session count", () => block().includes("0/2"), 10_000);
		await Bun.sleep(10_000 * scale + 1_000);
		const starts = () => { try { return readFileSync(log, "utf8").split("\n"); } catch { return []; } };
		const from = starts().length, minute = 60_000 * scale;
		await Bun.sleep(minute);
		const seen = starts().slice(from - 1);
		const counts = { tower: seen.filter((l) => l === "tower").length, supervise: seen.filter((l) => l === "supervise").length };
		const before = { tower: minute / (2_000 * scale), supervise: minute / (2_000 * scale) };
		if (process.env.TERN_SHOTS) writeFileSync(join(shots, "idle-starts.json"), JSON.stringify({ scale, windowMs: minute, counts, timers2s: before }, null, 2));
		expect(counts.supervise).toBeGreaterThan(0); // the loop is kept running: supervise rounds go on
		expect(counts.tower + counts.supervise).toBeLessThanOrEqual((before.tower + before.supervise) / 4);
	} finally {
		rmSync(shim, { force: true });
		setProjects();
	}
}, 120_000);

// No earlier data: tower.json is a directory, so nothing is kept to draw stale (nor saved), and the only listed path
// is too long for an argument list, so every poll fails to start. Polls come every 60 s at this scale: the one `r`
// starts is the only one within them.
test("a failing tower with no earlier data shows its error in code with Retry, and r polls again at once", async () => {
	const towerFile = join(tmp, "config/plugin-data/roundhouse/tower.json");
	setProjects(join(tmp, "x".repeat(2 * 1024 * 1024)));
	await until("tower.json a directory", () => { rmSync(towerFile, { recursive: true, force: true }); try { mkdirSync(towerFile); return true; } catch { return false; } }, 5_000);
	try {
		await restartTern({ ROUNDHOUSE_TIME_SCALE: "30" });
		ctl("plugins", "run", "plugin.roundhouse.loops");
		await until("the error card", () => cardOf("Can't read the loops") !== null, 10_000);
		const card = cardOf("Can't read the loops");
		expect(ctl("tree", ".sf-card[data-tone='error'] .sf-head").nodes.map((n) => n.text)).toContain("Can't read the loops");
		// the tool's error in a code block in the card
		const code = [];
		has(card, (n) => { if ((n.class ?? "").split(/\s+/).includes("sf-code")) code.push(n); return false; });
		expect(code.length).toBe(1);
		expect(cardText("Can't read the loops")).toMatch(/roundhouse tower couldn't start: .*Argument list too long/);
		expect(button("Retry", "Can't read the loops")).not.toBe(null);
		expect(shown()).not.toContain("No projects yet");
		expect(ctl("tree", ".sf-skeleton").nodes.length).toBe(0);
		shot("tower-error");
		// fixed, then `r`: the next poll is at once, not a minute later
		setProjects();
		const pressed = Date.now();
		ctl("key", "r");
		await poll("the poll r started", () => shown().includes("No projects yet"), 10_000 * slack());
		const took = Date.now() - pressed;
		expect(cardOf("Can't read the loops")).toBe(null);
		shot("tower-retried");
		if (process.env.TERN_SHOTS) writeFileSync(join(shots, "retry.json"), JSON.stringify({ retryToFreshMs: took, pollMs: 60_000 }, null, 2));
	} finally {
		rmSync(towerFile, { recursive: true, force: true });
	}
}, 120_000);

// A bun ahead of the real one on the host's PATH logs each `roundhouse tower` poll (not the --outage one) and, while
// the answer file exists, prints its text instead of running the tower. kappaStatus is what a poll writes to kv.
const towerShim = (name) => {
	const shim = join(env.HOME, ".bun/bin/bun"), answer = join(tmp, `${name}-answer`), log = join(tmp, `${name}-starts.log`);
	writeFileSync(shim, `#!/bin/sh\nif [ "$2" = tower ]; then case " $* " in *" --outage "*) ;; *) echo tower >> '${log}'; if [ -f '${answer}' ]; then cat '${answer}'; exit 0; fi;; esac; fi\nexec '${process.execPath}' "$@"\n`, { mode: 0o755 });
	return {
		answer: (text) => writeFileSync(answer, text),
		clear: () => rmSync(answer, { force: true }),
		starts: () => { try { return readFileSync(log, "utf8").split("\n").filter(Boolean).length; } catch { return 0; } },
		remove: () => rmSync(shim, { force: true }),
	};
};
const kappaStatus = (kappa) => { try { return JSON.parse(readFileSync(join(tmp, "config/plugin-data/roundhouse/kv.json"), "utf8")).tower?.status?.find((s) => s.dirs.includes(kappa.dir))?.segments.map((s) => s.text) ?? []; } catch { return []; } };

test("a tower answer of null or JSON without sections is a failed poll: the status goes stale and the next poll still runs", async () => {
	const kappa = repo("kappa", { parent: join(tmp, "bad") });
	owner(kappa, 2);
	board(kappa, {});
	setProjects(kappa.dir);
	const tower = towerShim("bad");
	try {
		await restartTern({ ROUNDHOUSE_TIME_SCALE: "0.5" });
		await shellIn(kappa.dir);
		await until("kappa in the tower", () => kappaStatus(kappa).includes("kappa 0/2 busy"), 15_000);
		for (const bad of ["null", "{}"]) {
			tower.answer(bad);
			const from = tower.starts();
			await until(`two polls after ${bad}`, () => tower.starts() >= from + 2, 30_000);
			expect(kappaStatus(kappa).some((t) => /stale|unavailable/.test(t))).toBe(true);
		}
		tower.clear();
		running(kappa, { runId: "b1", id: "b1", title: "Bad one" });
		await until("fresh data after the bad answers", () => kappaStatus(kappa).includes("kappa 1/2 busy") && !kappaStatus(kappa).some((t) => /stale|unavailable/.test(t)), 30_000);
	} finally {
		tower.remove();
		setProjects();
	}
}, 120_000);

// The kv directory is read-only while a poll's answer changes, so writing the tower raises in the host's callback;
// polls go on (counted at the bun shim), and once it's writable again the next answer lands.
test("a kv write that raises while publishing a poll doesn't stop later polls", async () => {
	const kappa = repo("kappa", { parent: join(tmp, "kv") });
	owner(kappa, 2);
	board(kappa, {});
	setProjects(kappa.dir);
	const dir = join(tmp, "config/plugin-data/roundhouse");
	const tower = towerShim("kv");
	try {
		await restartTern({ ROUNDHOUSE_TIME_SCALE: "0.5" });
		await shellIn(kappa.dir);
		await until("kappa in the tower", () => kappaStatus(kappa).includes("kappa 0/2 busy"), 15_000);
		chmodSync(dir, 0o555);
		running(kappa, { runId: "v1", id: "v1", title: "Kv one" });
		const from = tower.starts();
		await until("two polls with kv unwritable", () => tower.starts() >= from + 2, 30_000);
		expect(kappaStatus(kappa)).not.toContain("kappa 1/2 busy");
		chmodSync(dir, 0o755);
		await until("the poll after the raise", () => kappaStatus(kappa).includes("kappa 1/2 busy"), 30_000);
	} finally {
		chmodSync(dir, 0o755);
		tower.remove();
		setProjects();
	}
}, 120_000);
