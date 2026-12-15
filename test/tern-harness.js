// The Tern the plugin smoke test (test/tern-plugin-smoke.test.js) drives, and its helpers: the full check's one Tern.
// The file runs in a bun test process of its own (test/check.js); importing this makes its temp dir, and its
// beforeAll(start)/afterAll(stop) start and stop one `tern daemon` and one `tern serve` for all its tests.
//
// The Tern plugin (the repo root is its package), exercised in a Tern of its own: config dir, daemon socket,
// logs and blobs under a temp dir, HOME, TMPDIR and XDG dirs there too, and every inherited TERN_* variable dropped,
// so nothing reaches the user's Tern (its daemon would reload every plugin its sessions run on a link). Needs `tern`
// on PATH.
//
// Everything runs a copy of the package (the repo's files, no checkout around it), as `tern plugin install`
// leaves one on another machine: the plugin must find its tool inside it.
// - The `tern daemon` on the temp socket takes `tern plugin install`, and `tern plugin list` asks it.
// - `tern serve` (the headless window) always runs an ephemeral in-process session: it attaches to no
//   daemon and loads no installed plugin. It loads the same copy through the `plugins fixtures`
//   dev command instead, from a fixture root whose crates/plugins/fixtures/roundhouse links to it (ui-probe to its
//   test package test/luau/ui-probe, the smallest named UI entry, and roundhouse-sidebar to its sidebar/ package).
//
// Its shells are zsh with HOME in the temp dir, so the user's own rc files stay out. The block finds
// loops only in the projects it lists (setProjects below); $HOME/.bun/bin goes first on its PATH, so
// test/fake-loop-kata.js there stands in for kata.
//
// TERN_SHOTS=<dir> keeps the shots there (else they go with the temp dir); the layout dump serve writes beside each is
// removed, since nothing reads it and it runs to megabytes a shot.
import { test as bunTest } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { pidAlive } from "../src/core.js";
import { git } from "./git.js";
import { backstop, exitOf, patient, until as fixtureUntil } from "./loop-fixture.js";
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
	// roundhouse tower's per-read deadlines (3 s for `status --json`) ×10: the check's workers run beside this Tern, and
	// a healthy read that runs late would show the repo stale (as tower.test.js does)
	ROUNDHOUSE_DEADLINE_SCALE: "10",
	// the sidebar package's dashboard preview (sidebar/window.luau offers it only with this): exercised here alone
	ROUNDHOUSE_PREVIEW: "1",
};
const control = join(tmp, "ctl.sock");
let daemon, serve;
// Tern's daemon and serve, under a bun --no-orphans parent that passes on SIGTERM/SIGINT: if this test run is
// killed they exit with it, shells and all, rather than run on in a temp dir that gets removed. The parent reads its
// child's exit off its status too, as exitOf does: bun can lose a child's exit under load.
const ternProc = (args) => Bun.spawn([process.execPath, "--no-orphans", "-e",
	"const p = Bun.spawn(process.argv.slice(1), { stdio: ['ignore', 'ignore', 'ignore'] }); for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => p.kill(s)); process.exit(await new Promise((r) => { p.exited.then((c) => r(c ?? 1)); setInterval(() => { if (p.exitCode != null || p.signalCode != null) r(p.exitCode ?? 1); }, 250); }))",
	...args], { env, cwd: ws, stdout: "ignore", stderr: "ignore" });

// Through Bun.spawnSync (ctl's callers are synchronous), with a deadline so a stuck command fails the test rather than
// hold it. Under load spawnSync can return exit 0 with no output (roundhouse#3rn5): ctl's answer is never empty, so an
// empty one is tried once more.
const run = (argv) => {
	const p = Bun.spawnSync(argv, { env, cwd: ws, timeout: Math.round(patient(20_000)) });
	return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() + (p.exitedDueToTimeout ? `\n${argv.join(" ")}: timed out` : "") };
};
// Synchronous assertions share a tree read. Every command, wait or yield starts a fresh snapshot.
const trees = new Map();
const ctl = (...args) => {
	const tree = args[0] === "tree";
	if (!tree) trees.clear();
	else if (trees.has(args[1])) return trees.get(args[1]);
	const argv = ["tern", "ctl", "--control", control, ...args];
	let r = run(argv);
	if (r.code === 0 && !r.out) r = run(argv);
	const reply = JSON.parse(r.out || "{}");
	if (!reply.ok) throw new Error(`tern ctl ${args.join(" ")}: ${r.out}${r.err}`);
	if (tree) {
		if (!trees.size) queueMicrotask(() => trees.clear());
		trees.set(args[1], reply);
	}
	return reply;
};
// serve keeps app time, and the plugin's halves in it run their timers on it (the host's polls and supervise
// rounds, the window's): it passes only while something draws or a command lets it pass (`wait MS`, at once), and
// runs ahead while a command settles. A real Tern's daemon runs them on real time, the time this test's bounds are
// in, so while serve runs keepTime lets app time pass to keep up with the test's clock; ahead, it counts from there.
let clock = null, timeKeeper = null; // clock { real, app }: a point where app time had kept up with real time
const keepTime = () => {
	try {
		const app = ctl("stats").now, real = performance.now();
		const behind = clock ? clock.app + (real - clock.real) - app : -1;
		if (behind < 0) clock = { real, app };
		else if (behind > 20) ctl("wait", String(Math.round(behind)));
	} catch {}
};
// Every shot first checks that it shows at most one primary button (inset ones in editors and inputs included): the
// design guide allows one.
const shot = (name) => {
	const p = ctl("tree", ".sf-button[data-variant='primary']").nodes.map((n) => n.text);
	if (p.length > 1) throw new Error(`shot ${name} shows ${p.length} primary buttons: ${p.join(", ")}`);
	const r = ctl("shot", name);
	rmSync(join(shots, "serve", `${name}.layout.json`), { force: true });
	return r;
};
// A wait that times out also names the last few failures serve logged of a plugin (a hook or UI entry that raised, a
// mount refused): a failed mount shows only its error's text, with nothing of where it was raised.
const failures = () => {
	let log = "";
	try { log = readFileSync(join(env.STENCIL_LOG_DIR, "tern-serve.log"), "utf8"); } catch { return ""; }
	const lines = log.split("\n").filter((l) => /\b(WARN|ERROR)\b/.test(l) && /plugin[^\n]*fail|fail[^\n]*plugin/i.test(l)).slice(-5);
	return lines.length ? `\nTern's serve logged:\n${lines.join("\n")}` : "";
};
const until = async (what, ok, ms = 30_000, o = {}) => {
	try {
		return await fixtureUntil(what, ok, ms, { every: 50, ...o });
	} catch (e) {
		if (e.message.startsWith("timed out")) e.message += failures();
		throw e;
	}
};
// A test closes its block and empties the project list at its end. One that fails first would leave them to the next,
// whose block then opens beside it at half the width: so a failure closes the focused block (the failing test's, while
// it ran) if it is a Roundhouse one, and empties the list.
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
// What else a test leaves for the ones after it (a plugin installed, a window size): it registers how to undo each
// with onEnd as it makes it, and ends (the test file's afterEach) runs those after the test, passed, failed or timed
// out, last first, so one failing test doesn't fail the tests after it.
const cleanups = [];
const onEnd = (fn) => cleanups.push(fn);
const ends = async () => {
	for (const fn of cleanups.splice(0).reverse()) {
		try { await fn(); } catch (e) { console.error(`cleanup: ${e.message}`); }
	}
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
// Whether n (a node, or an array of them) or any node under it satisfies ok.
const has = (n, ok) => (Array.isArray(n) ? n.some((c) => has(c, ok)) : Boolean(n && typeof n === "object" && (ok(n) || has(n.children, ok))));
const classed = (n, c) => (n.class ?? "").split(/\s+/).includes(c);
// The nodes under root (root too) with class c, in pre-order.
const within = (root, c) => { const out = []; has(root, (n) => { if (classed(n, c)) out.push(n); return false; }); return out; };
const click = (n, how = "click") => ctl(how, String(n.rect[0] + n.rect[2] / 2), String(n.rect[1] + n.rect[3] / 2));
// The focused pane's nodes in the plugin block's main region and bar.
const focusedNodes = () => {
	const out = [];
	const walk = (n, on, keep) => {
		if (Array.isArray(n)) return n.forEach((c) => walk(c, on, keep));
		if (!n || typeof n !== "object") return;
		on ||= /\btn-pane\b/.test(n.class ?? "") && /\bon\b/.test(n.class);
		keep ||= on && MAIN.test(n.class ?? "");
		if (keep) out.push(n);
		walk(n.children, on, keep);
	};
	walk(ctl("tree").tree, false, false);
	return out;
};
// Every text the plugin blocks show, joined.
const shown = () => nodes(MAIN).map((n) => n.text).filter(Boolean).join("\n");
// The first button labelled label in a plugin block (its label node), or null.
const button = (label) => nodes(MAIN).find((n) => /\bsf-btn-label\b/.test(n.class ?? "") && n.text === label) ?? null;
// A project page's tabs (Sessions, Needs you, Issues and Feed; the Overview has none), not a segmented strip's
// (the inbox's filter): the active one's name, and showView clicks one until it is active. A tab's label is its name and
// count ("Sessions 1"); since Tern 0.9.55 it is the tab's kit-tab-label child's text.
const tabs = () => focusedNodes().filter((n) => classed(n, "sf-tabs") && !classed(n, "seg")).flatMap((t) => within(t, "sf-tab"));
const tabName = (n) => (within(n, "kit-tab-label")[0]?.text ?? n.text)?.trim().replace(/ \d+$/, "") ?? null;
const tabOf = (label) => tabs().find((n) => tabName(n) === label) ?? null;
const activeView = () => { const on = tabs().find((n) => /\bon\b/.test(n.class)); return on ? tabName(on) : null; };
// The way between pages: the rail's entries (Overview, Needs you, each project) in a wide block, the dropdown at its
// top in a narrow one. railItems: the rail's entries' item nodes: the items in the frame's first pane while it has two
// (the rail beside the page), none while the page is its only pane (the dropdown stands in for the rail).
const labelOf = (item) => within(item, "sf-item-label")[0] ?? null;
const railItems = () => {
	const frame = focusedNodes().find((n) => classed(n, "sf-split"));
	const box = frame?.children?.find((c) => classed(c, "sf-split-box"));
	const panes = box?.children?.filter((c) => classed(c, "sf-split-pane")) ?? [];
	return panes.length > 1 ? within(panes[0], "sf-item") : [];
};
// The narrow block's dropdown: a select above the frame (a select in the page, as Issues' status, isn't it).
const jump = () => {
	const all = focusedNodes(), frame = all.findIndex((n) => classed(n, "sf-split")), at = all.findIndex((n) => classed(n, "sf-select"));
	return at >= 0 && (frame < 0 || at < frame) ? all[at] : null;
};
// The entry whose page shows: the rail's selected one, else the dropdown's value.
const place = () => {
	const sel = railItems().find((n) => classed(n, "sel"));
	if (sel) return labelOf(sel)?.text?.trim() ?? null;
	const j = jump();
	return j ? within(j, "sf-select-v")[0]?.text?.trim() ?? null : null;
};
// A click is hit-tested against what the window last drew, which on a loaded machine can still be a list a poll's
// redraw is about to move: such a click is lost, so goTo repeats it, where its target is now, until the page shows. With
// the dropdown it opens the menu, then picks the entry's option.
const goTo = async (label) => {
	let clicked = 0, pickedOption = false;
	await until(`the ${label} page`, () => {
		if (place() === label) return true;
		const item = railItems().find((n) => labelOf(n)?.text?.trim() === label);
		const j = item ? null : jump();
		const option = j && within(j, "sf-select-opt").find((o) => within(o, "sf-select-text")[0]?.text?.trim() === label);
		const target = item ? labelOf(item) : option ?? (j && within(j, "sf-select-btn")[0]);
		// Opening the dropdown and picking its option are distinct clicks. Throttle only retries.
		if (target && (Boolean(option) !== pickedOption || Date.now() - clicked >= 1_000)) {
			pickedOption = Boolean(option);
			click(target);
			clicked = Date.now();
		}
		return false;
	}, 10_000);
};
// Shows label's view: a project's page and its tab when one is named, else the Overview's page (Projects: the
// Overview entry) or Needs you.
const showView = async (label, project = null) => {
	if (!project) return goTo(label === "Projects" ? "Overview" : label);
	await goTo(project);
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

// The test file's beforeAll: its Tern's daemon and serve, on a copy of the package.
const start = async () => {
	mkdirSync(env.HOME);
	mkdirSync(env.TMPDIR);
	mkdirSync(join(env.HOME, ".bun/bin"), { recursive: true });
	mkdirSync(join(tmp, "ws/crates/plugins/fixtures"), { recursive: true });
	symlinkSync(resolve(import.meta.dir, "fake-loop-kata.js"), join(env.HOME, ".bun/bin/kata"));
	mkdirSync(ws, { recursive: true });
	const repo = resolve(import.meta.dir, "..");
	const files = (await git(repo, "ls-files", "-co", "--exclude-standard", "-z")).split("\0");
	for (const f of files.filter((f) => f && existsSync(join(repo, f)))) {
		cpSync(join(repo, f), join(plugin, f), { verbatimSymlinks: true });
		chmodSync(join(plugin, f), statSync(join(repo, f)).mode); // bin/roundhouse is run directly
	}
	symlinkSync(plugin, join(tmp, "ws/crates/plugins/fixtures/roundhouse"));
	// the test package with a named UI entry (test/luau/ui-probe), and the repo's second package, the sidebar, from the same copy
	symlinkSync(join(plugin, "test/luau/ui-probe"), join(tmp, "ws/crates/plugins/fixtures/ui-probe"));
	symlinkSync(join(plugin, "sidebar"), join(tmp, "ws/crates/plugins/fixtures/roundhouse-sidebar"));
	daemon = ternProc(["tern", "daemon", "--socket", env.TERN_DAEMON_SOCKET]);
	serve = ternProc(["tern", "serve", "--control", control, "--out", shots]);
	await until("tern serve's control socket", () => run(["tern", "ctl", "--control", control, "state"]).code === 0);
	await until("the temp daemon's socket", () => run(["test", "-S", env.TERN_DAEMON_SOCKET]).code === 0);
	timeKeeper = setInterval(keepTime, 100);
};

const stop = async () => {
	clearInterval(timeKeeper);
	try { ctl("quit"); } catch {}
	for (const p of [serve, daemon]) if (p) { p.kill(); await exitOf(p); }
	rmSync(tmp, { recursive: true, force: true });
};

// Fake loop state in temp repos: each repo's .git/roundhouse/ written as the loop writes it.
const repo = async (name) => {
	const dir = join(tmp, "repos", name);
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
	await git(dir, "init", "-q", "-b", "main");
	await git(dir, "commit", "--allow-empty", "-qm", "init");
	const state = (f) => join(dir, ".git/roundhouse", f);
	const put = (f, data) => { mkdirSync(join(state(f), ".."), { recursive: true }); writeFileSync(state(f), typeof data === "string" ? data : JSON.stringify(data)); };
	return { dir, state, put };
};
// A set-up project: .roundhouse.json committed, its fake issues (none) beside it.
const project = async (name) => {
	const r = await repo(name);
	writeFileSync(join(r.dir, ".roundhouse.json"), JSON.stringify({ check: "true" }));
	writeFileSync(join(r.dir, ".git/info/exclude"), "fake-kata.*\n");
	writeFileSync(join(r.dir, "fake-kata.json"), JSON.stringify({ issues: {} }));
	await git(r.dir, "add", ".roundhouse.json");
	await git(r.dir, "commit", "-qm", "set up");
	return r;
};
// The projects the block lists, as `Add project` would write them, in the plugin's kv.json (both halves reread it when
// it changes).
const setProjects = (...dirs) => {
	const file = join(tmp, "config/plugin-data/roundhouse/kv.json");
	mkdirSync(join(file, ".."), { recursive: true });
	let kv = {};
	try { kv = JSON.parse(readFileSync(file, "utf8")); } catch {}
	writeFileSync(file, JSON.stringify({ ...kv, projects: dirs.map((path) => ({ path })) }));
};
// The dashboard preview's kept navigation (the roundhouse-sidebar package's kv `dashboard`, as a move in it keeps it):
// the next mount opens on entry.
const setNav = (entry) => {
	const file = join(tmp, "config/plugin-data/roundhouse-sidebar/kv.json");
	mkdirSync(join(file, ".."), { recursive: true });
	let kv = {};
	try { kv = JSON.parse(readFileSync(file, "utf8")); } catch {}
	writeFileSync(file, JSON.stringify({ ...kv, dashboard: { entry, tab: "sessions", rail: 2400 } }));
};
const owner = (r, slots) => r.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, token: "t", slots });
const board = (r, b) => r.put("loop.lock/board.json", { draining: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: {}, ...b });
const running = (r, rec) => r.put(`runs/${rec.runId}.json`, { role: "generator", state: "running", start: Date.now() - 12 * 60_000, ...rec });

export {
	activeView, board, classed, ctl, ends, jump, onEnd, owner, place, plugin, project, railItems, repo, run, running, setNav, setProjects, shot, shown,
	showView, start, stop, test, until, within,
};
