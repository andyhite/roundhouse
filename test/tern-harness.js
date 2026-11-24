// The Tern the plugin tests (test/tern-plugin*.test.js) drive, and their helpers. Each of those files runs in a bun
// test process of its own (test/check.js) and so has a Tern of its own: importing this makes the file's temp dir,
// and its beforeAll(start)/afterAll(stop) start and stop that Tern.
//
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
import { expect, test as bunTest } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homePath, pidAlive } from "../src/core.js";
import { backstop, until as fixtureUntil } from "./loop-fixture.js";
import { join, resolve } from "node:path";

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
	// omp's session directory: the transcripts the tests write beside their repos are the only costs `status` reads
	PI_CODING_AGENT_SESSION_DIR: tmp,
	// the host half's watcher backstop every 1 s, not 10 s, its restarts after 0.1 s, its supervise rounds every 1 s (host.luau)
	ROUNDHOUSE_TIME_SCALE: "0.1",
	// roundhouse tower's per-read deadlines (3 s for `status --json`) ×10: the full check runs a dozen Terns at once and a
	// healthy read that runs late would show the repo stale (as tower.test.js does)
	ROUNDHOUSE_DEADLINE_SCALE: "10",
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
// Looks at ok every 50 ms (each look is a `tern ctl` or a file read: cheap) unless o says otherwise, on
// test/loop-fixture.js's until. until's deadline is the harness's (patient); poll's is the ms a contract gives, as the
// caller scales it (slack). A test's own timeout is a backstop.
const poll = (what, ok, ms) => fixtureUntil(what, ok, ms, { every: 50, scale: (t) => t });
const until = (what, ok, ms = 30_000, o = {}) => fixtureUntil(what, ok, ms, { every: 50, ...o });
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
test.skip = bunTest.skip;
// What else a test leaves for the ones after it (a plugin installed, a fake omp running, a file in HOME): it registers
// how to undo each with onEnd as it makes it, and ends (each test file's afterEach) runs those after the test, passed,
// failed or timed out, last first, so one failing test doesn't fail the tests after it.
const cleanups = [];
const onEnd = (fn) => cleanups.push(fn);
const ends = async () => {
	for (const fn of cleanups.splice(0).reverse()) {
		try { await fn(); } catch (e) { console.error(`cleanup: ${e.message}`); }
	}
};
// Holds serve's app clock still (keepTime off) until the test ends: app time passes only by the test's own waits.
const holdTime = () => {
	clearInterval(timeKeeper);
	onEnd(() => { timeKeeper = setInterval(keepTime, 100); });
};
// What shows something didn't happen, without a fixed sleep: n of the host half's answers came after now. Each answer of
// its `roundhouse tower --watch` rewrites tower.json in the plugin's data dir (a rename: a new inode or mtime each time);
// one comes at least every backstop period (1 s here).
const polls = async (n = 1) => {
	const file = join(tmp, "config/plugin-data/roundhouse/tower.json");
	const stamp = () => { try { const s = statSync(file); return `${s.ino}:${s.mtimeMs}`; } catch { return null; } };
	let last = stamp(), seen = 0;
	await until(`${n} poll(s) of the host half`, () => { const s = stamp(); if (s !== last) [last, seen] = [s, seen + 1]; return seen >= n; }, 5_000 * n);
};
// The pids of this Tern's `roundhouse tower --watch` (the host half's watcher; its argv names this test's package).
const watcherPids = () => Bun.spawnSync(["pgrep", "-f", `bun [^ ]*${tmp.replace(/^\/private/, "")}/[^ ]*bin/roundhouse tower --watch`]).stdout.toString().split("\n").filter(Boolean).map(Number);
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
// The block's tabs (the Overview's Projects and Needs you; a project's Project mode's Sessions, Needs you, Queue, Recent and
// Feed): the active one's label, and showView clicks one until it is active. The tabs show once a project is listed.
// Several blocks can show at once: the focused pane's tabs, else the first block's.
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
// A view only Project mode has (Sessions, Queue, Recent, Feed) opens a project's mode first: project's, or with none
// named the first project the Overview lists, unless the block shows a Project mode already; Projects goes back to the
// Overview. Needs you is in both.
const PROJECT_VIEWS = ["Sessions", "Queue", "Recent", "Feed"];
const showView = async (label, project = null) => {
	if (project) await openProject(project);
	else if (label === "Projects") await allProjects();
	else if (PROJECT_VIEWS.includes(label) && !button("All projects")) await openProject(await firstProject());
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
// The Overview's first project (its Projects table's first row's name).
const firstProject = async () => {
	await allProjects();
	await showView("Projects");
	let name = null;
	await until("a project's row", () => {
		const row = focusedNodes().find((n) => n.role === "row" && (n.children ?? []).some((c) => c.role === "cell"));
		name = row ? textOf(row.children.find((c) => c.role === "cell")) : null;
		return name;
	}, 10_000);
	return name;
};
// The project whose Project mode the focused block shows (the head's text after "›"), else null in the Overview.
const modeProject = () => {
	const shown = region(MAIN, true).map((n) => n.text?.trim()).filter(Boolean);
	const at = shown.indexOf("›");
	return at >= 0 && button("All projects") ? shown[at + 1] ?? null : null;
};
// Back to the Overview from Project mode (its All projects), until its Projects tab shows.
const allProjects = async () => {
	if (!button("All projects")) return;
	let clicked = 0;
	await until("the Overview", () => {
		if (tabOf("Projects")) return true;
		const back = button("All projects");
		if (back && Date.now() - clicked > 1_000) {
			click(back);
			clicked = Date.now();
		}
		return false;
	}, 5_000);
};
// Opens name's Project mode: from the Overview, a double-click on its row; until its Sessions tab and its name in the head show.
const openProject = async (name) => {
	if (modeProject() === name) return;
	await allProjects();
	await until("the Projects tab", () => tabOf("Projects"), 10_000);
	if (activeView() !== "Projects") click(tabOf("Projects"));
	let clicked = 0;
	await until(`${name}'s Project mode`, () => {
		if (tabOf("Sessions") && modeProject() === name) return true;
		const row = projectRow(name);
		if (row && Date.now() - clicked > 1_000) {
			click(row, "dblclick");
			clicked = Date.now();
		}
		return false;
	}, 10_000);
};
// Shows the block has taken the inputs sent before it, ahead of a check that one of them did nothing (a poll since
// shows only that the host half polled, not that the window handled them): Tab to the next view and ⇧Tab back, each
// drawn, as keys reach the block in order. byClick: the next tab clicked and then the first, for a click.
const takenSoFar = async (byClick = false) => {
	const from = activeView();
	if (byClick) {
		await showView(from === "Needs you" ? (tabOf("Projects") ? "Projects" : "Sessions") : "Needs you");
		await showView(from);
		return;
	}
	ctl("key", "Tab");
	await until("Tab to the next view", () => activeView() !== from, 5_000);
	ctl("key", "Shift+Tab");
	await until(`⇧Tab back to ${from}`, () => activeView() === from, 5_000);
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

// A test file's beforeAll: its Tern's daemon and serve, on a copy of the package.
const start = async () => {
	mkdirSync(env.HOME);
	mkdirSync(env.TMPDIR);
	mkdirSync(join(env.HOME, ".bun/bin"), { recursive: true });
	mkdirSync(join(tmp, "ws/crates/plugins/fixtures"), { recursive: true });
	symlinkSync(resolve(import.meta.dir, "fake-kata.js"), join(env.HOME, ".bun/bin/kata")); // a link: it imports test/fake-loop-kata.js beside it
	mkdirSync(ws, { recursive: true });
	const repo = resolve(import.meta.dir, "..");
	const files = Bun.spawnSync(["git", "ls-files", "-co", "--exclude-standard", "-z"], { cwd: repo }).stdout.toString().split("\0");
	for (const f of files.filter((f) => f && existsSync(join(repo, f)))) {
		cpSync(join(repo, f), join(plugin, f), { verbatimSymlinks: true });
		chmodSync(join(plugin, f), statSync(join(repo, f)).mode); // bin/roundhouse is run directly
	}
	symlinkSync(plugin, join(tmp, "ws/crates/plugins/fixtures/roundhouse"));
	daemon = ternProc(["tern", "daemon", "--socket", env.TERN_DAEMON_SOCKET]);
	serve = ternProc(["tern", "serve", "--control", control, "--out", shots]);
	await until("tern serve's control socket", () => run(["tern", "ctl", "--control", control, "state"]).code === 0);
	await until("the temp daemon's socket", () => run(["test", "-S", env.TERN_DAEMON_SOCKET]).code === 0);
	timeKeeper = setInterval(keepTime, 100);
};

const stop = async () => {
	clearInterval(timeKeeper);
	try { ctl("quit"); } catch {}
	for (const p of [serve, daemon]) if (p) { p.kill(); await p.exited; }
	rmSync(tmp, { recursive: true, force: true });
};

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

// Whether n (a node, or an array of them) or any node under it satisfies ok.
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
// The first button labelled label in the focused block, or in the card headed by card's name when one is given (the open
// blocks pile up, and any of them acts on the same list); null when there is none.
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
	await until("Add project to stay put", async () => {
		await until("Add project, uncovered", () => {
			const toast = has(ctl("tree").tree, (n) => /\btoast\b/.test(n.class ?? ""));
			if (toast) ctl("wait", "500");
			return button("Add project") && !toast;
		}, 20_000);
		const at = JSON.stringify(button("Add project").rect);
		await polls(1);
		return JSON.stringify(button("Add project")?.rect) === at;
	}, 20_000, { every: 0 });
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

// A set-up project: .roundhouse.json committed (with `extra`), its fake issues beside it.
const project = (name, extra = {}, issues = {}) => {
	const r = repo(name);
	writeFileSync(join(r.dir, ".roundhouse.json"), JSON.stringify({ check: "true", ...extra }));
	writeFileSync(join(r.dir, ".git/info/exclude"), "fake-kata.*\n");
	writeFileSync(join(r.dir, "fake-kata.json"), JSON.stringify({ issues }));
	for (const args of [["add", ".roundhouse.json"], ["commit", "-qm", "set up"]]) expect(Bun.spawnSync(["git", ...args], { cwd: r.dir, env: gitEnv }).exitCode).toBe(0);
	return r;
};

// Closes every Roundhouse block in the session's tabs, whatever earlier tests left open (a failing one leaves its
// block). One in the background that has something waiting on you puts Tern's banner over the window's top right,
// where a click meant for the focused block's toolbar lands on the banner and goes to that block's tab instead.
const closeBlocks = () => {
	for (let tab = ctl("state").tabs.length; tab > 0; tab--) {
		ctl("tab", String(tab));
		// each pane once; a close starts the count again over the panes left
		for (let left = ctl("state").panes.length; left > 0; left--) {
			if (!ctl("state").focused.label.startsWith("Roundhouse")) ctl("focus", "next");
			else left = (ctl("close"), ctl("state").panes.length + 1);
		}
	}
};
// In tern serve, a session made after start-up stops the blocks already open from polling (see zeta's test):
// a new block, opened beside the focused shell, takes over. It's the only one: every other is closed first.
const reopenBlock = async () => {
	closeBlocks();
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await until("the reopened block", () => button("Add project"), 10_000);
};

// The temp daemon stops once idle with no session (a file's tests before may have used serve's only): start it
// again if so.
const daemonUp = async () => {
	if (existsSync(env.TERN_DAEMON_SOCKET)) return;
	await daemon.exited;
	daemon = ternProc(["tern", "daemon", "--socket", env.TERN_DAEMON_SOCKET]);
	await until("the temp daemon's socket", () => existsSync(env.TERN_DAEMON_SOCKET));
};

export {
	MAIN, activeView, addTyped, allProjects, bar, block, board, button, buttonLabels, cardOf, cardText, cardWith, cardsIn, cardsWithTables, cellOf,
	classed, click, closeBlocks, ctl, daemonUp, ends, env, expectKvColumns, expectTableColumns, focusedNodes, gitEnv,
	groupHeads, has, headed, heads, holdTime, isButton, isTab, listed, modeProject, node, nodes, onEnd, openProject, overlay, owner, pickProject, picker, plugin, poll,
	polls, press, pressAdd, primaries, project, projectRow, projectTags, region, reopenBlock, repo, restartTern, run, running, sends, setKv,
	setProjects, shellIn, shot, shots, shown, shownIn, showView, start, stop, tabOf, takenSoFar, tablesIn, test, textOf, texts, textsIn, tmp,
	until, watcherPids, within,
};

