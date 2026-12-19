// The Tern the plugin smoke test (test/integration/tern-plugin-smoke.test.js) drives, and its helpers: the full check's one Tern.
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
//   test package test/tern/ui-probe, the smallest named UI entry).
//
// Its shells are zsh with HOME in the temp dir, so the user's own rc files stay out. The block finds
// loops only in the projects it lists (setProjects below); $HOME/.bun/bin goes first on its PATH, so
// test/support/fake-loop-kata.js there stands in for kata.
//
// TERN_SHOTS=<dir> keeps the shots there (else they go with the temp dir); the layout dump serve writes beside each is
// removed, since nothing reads it and it runs to megabytes a shot.
import { test as bunTest } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { pidAlive } from "../../src/runtime/process.ts";
import { git } from "../support/git.js";
import { identify, ignoreFile } from "../support/identity.js";
import { backstop, exitOf, patient, until as fixtureUntil } from "../support/loop-fixture.js";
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
	// the host half's watcher backstop every 1 s, not 10 s, its restarts after 0.1 s, its supervise rounds every 1 s (tern/host/main.luau)
	ROUNDHOUSE_TIME_SCALE: "0.1",
	// roundhouse tower's per-read deadlines (3 s for `status --json`) ×10: the check's workers run beside this Tern, and
	// a healthy read that runs late would show the repo stale (as tower.test.js does)
	ROUNDHOUSE_DEADLINE_SCALE: "10",
	// no ROUNDHOUSE_PREVIEW and no capability grants: the block's pane mounts the native dashboard with none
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
const serveLog = () => { try { return readFileSync(join(env.STENCIL_LOG_DIR, "tern-serve.log"), "utf8").split("\n"); } catch { return []; } };
const failures = () => {
	const lines = serveLog().filter((l) => /\b(WARN|ERROR)\b/.test(l) && /plugin[^\n]*fail|fail[^\n]*plugin/i.test(l)).slice(-5);
	return lines.length ? `\nTern's serve logged:\n${lines.join("\n")}` : "";
};
// The last few lines serve logged that hold text (a plugin's own tern.log lines, say), for a wait's why.
const servedLines = (text) => JSON.stringify(serveLog().filter((l) => l.includes(text)).slice(-5));
// Tern pauses a UI entry whose mount, update or event overran its 50 ms budget (a busy machine does that, and the check
// runs its groups side by side) and draws a card with a Reload button in its place: "UI event exceeded 50ms", or, when
// its load overran, "error converting Lua nil to table". A person presses Reload, so a wait does: it presses it before
// each poll rather than time out on a card the next mount would replace. A fault that is really there trips it again and
// the wait times out as before, naming each card it reloaded: serve logs an update's overrun, but not an event's. A
// wait whose deadline passes within patient(RELOAD_GRACE_MS) of a Reload (the entry still mounting again on what it was
// just handed: the sidebar's summary, say) gets one more such stretch, so it reads the remount rather than the gap before
// it (roundhouse#y63v); only one, so an entry that keeps tripping still fails.
// Reload is a click in the paused entry's pane, so it focuses that pane, as a person's press would (roundhouse#xp8w): a
// test asserting where focus is reads revivals() around its wait, or waits with `revive: false` (pausedCard() then says
// when Tern paused the entry).
let revived = 0; // Reloads pressed so far
let revivedAt = 0; // when the last one was pressed
const paused = []; // what each Reload's card said, and when
const pausedCard = () => ctl("tree", ".plugin-ui p").nodes.find((n) => /^UI \w+ exceeded \d+ ?ms$|^error converting Lua nil/.test(n.text));
const revivals = () => revived;
const revive = () => {
	const hit = pausedCard();
	if (hit) {
		ctl("click", "button.btn.sm:not(.quiet)");
		revived++;
		revivedAt = Date.now();
		paused.push(`${new Date().toISOString()} ${hit.text}`);
	}
};
const RELOAD_GRACE_MS = 10_000;
const until = async (what, ok, ms = 30_000, { revive: reload = true, ...o } = {}) => {
	try {
		const poll = () => { if (reload) revive(); return ok(); };
		const opts = { every: 50, ...o };
		try {
			return await fixtureUntil(what, poll, ms, opts);
		} catch (e) {
			if (!reload || !e.message.startsWith("timed out") || Date.now() - revivedAt > patient(RELOAD_GRACE_MS)) throw e;
			return await fixtureUntil(what, poll, RELOAD_GRACE_MS, opts);
		}
	} catch (e) {
		if (e.message.startsWith("timed out")) e.message += `${failures()}${paused.length ? `\nReloads pressed on a paused entry:\n${paused.slice(-5).join("\n")}` : ""}`;
		throw e;
	}
};
// A press on n, a node of `tern ctl tree` (at its centre). With no n (the entry hasn't drawn it, or sits paused on its
// Reload card) it throws Missing, naming what it pressed for, rather than click nowhere.
class Missing extends Error {}
const press = (n, what = "its target") => {
	if (!n?.rect) throw new Missing(`no ${what} to press`);
	ctl("click", String(n.rect[0] + n.rect[2] / 2), String(n.rect[1] + n.rect[3] / 2));
};
// Acts (act: a selector to click, or a function that acts, maybe async: a few presses, keys and waits), then
// until(what, ok). An act whose target isn't there (Missing) acts again at the next poll, once the entry draws it. A
// paused entry loses the event that overran, and Reload mounts it again as it was before it: so after a Reload, unless
// ok already holds, the act runs again from its start, as a person would redo it. Anything else an act throws fails
// the wait at once. again: ms after an act with ok still false, act again (only for an act that is safe to repeat, as a
// click selecting a card is): under load a click can land on what a redraw just moved under it, and nothing redoes it.
const clickUntil = async (act, what, ok, ms, { again, ...o } = {}) => {
	const run = typeof act === "function" ? act : () => {
		if (!ctl("tree", act).nodes.some((n) => n.rect[2] > 0 && n.rect[3] > 0)) throw new Missing(`no ${act} to press`);
		ctl("click", act);
	};
	let seen = revived, owed = true, acted = false, missing = "", at = 0;
	return until(what, async () => {
		if (revived !== seen) [seen, owed] = [revived, !(acted && (await ok()))];
		else if (again && acted && Date.now() - at > patient(again) && !(await ok())) owed = true;
		if (owed) {
			try {
				await run();
			} catch (e) {
				if (!(e instanceof Missing)) throw e;
				missing = e.message;
				return false;
			}
			[owed, acted, missing, at] = [false, true, "", Date.now()];
		}
		return ok();
	}, ms, { ...o, why: () => `${missing ? `; the last try found ${missing}` : ""}${o.why?.() ?? ""}` });
};
// Types text into the field field() returns (a node of `tern ctl tree`) until it holds exactly text. A press's keys can
// land before the field has focus and type nowhere, and Reload on a paused entry brings a draft back only as far as it
// had drawn ("Sync-then-p"): so each try first waits for the field's focus (pressing it until it has it), then selects
// all and types the whole text, which replaces what is there rather than add to it. Typing a draft is idempotent; a
// field still short of text once its keys have had time to draw is typed again.
const typeInto = (field, text, what, ms = 10_000, o = {}) => {
	let at = 0;
	return until(what, () => {
		const n = field();
		if ((n?.value ?? n?.text) === text) return true;
		if (!n || Date.now() - at < patient(1000)) return false;
		if (!n.focused) press(n, what);
		else {
			ctl("key", "Meta+a");
			ctl("type", `"${text}"`);
			at = Date.now();
		}
		return false;
	}, ms, { ...o, why: () => `; the field: ${JSON.stringify(field())}${o.why?.() ?? ""}` });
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

// Whether n (a node, or an array of them) or any node under it satisfies ok.
const has = (n, ok) => (Array.isArray(n) ? n.some((c) => has(c, ok)) : Boolean(n && typeof n === "object" && (ok(n) || has(n.children, ok))));
const classed = (n, c) => (n.class ?? "").split(/\s+/).includes(c);
// The nodes under root (root too) with class c, in pre-order.
const within = (root, c) => { const out = []; has(root, (n) => { if (classed(n, c)) out.push(n); return false; }); return out; };
// The block's UI mount in a pane: the native dashboard (tern/ui/dashboard/main.luau) of package roundhouse. `nodes(sel)` lists
// what matches sel under it that has a size (Tern's tree keeps a hidden node, at zero size).
const SEL = "[data-plugin='roundhouse'][data-ui='dashboard']";
const mount = () => ctl("tree", SEL).nodes[0] ?? null;
const nodes = (sel) => ctl("tree", `${SEL} ${sel}`).nodes.filter((n) => n.rect[2] > 0 && n.rect[3] > 0);
// The window's focused nodes (`tern ctl tree` marks one `focused`), anywhere in it: where a key press goes.
const focused = () => { const out = []; has(ctl("tree").nodes, (n) => { if (n.focused) out.push(n); return false; }); return out; };

// The test file's beforeAll: its Tern's daemon and serve, on a copy of the package.
const start = async () => {
	mkdirSync(env.HOME);
	mkdirSync(env.TMPDIR);
	mkdirSync(join(env.HOME, ".bun/bin"), { recursive: true });
	mkdirSync(join(tmp, "ws/crates/plugins/fixtures"), { recursive: true });
	symlinkSync(resolve(import.meta.dir, "../support/fake-loop-kata.js"), join(env.HOME, ".bun/bin/kata"));
	mkdirSync(ws, { recursive: true });
	const repo = resolve(import.meta.dir, "../..");
	// Under the full check's load bun can lose a child's output and still report exit 0 (src/runtime/command.ts): an
	// empty list copied nothing, and every test then failed on a missing package. So the list must hold plugin.toml.
	let files = [];
	for (let i = 0; i < 3 && !files.includes("plugin.toml"); i++) files = (await git(repo, "ls-files", "-co", "--exclude-standard", "-z")).split("\0");
	if (!files.includes("plugin.toml")) throw new Error(`git ls-files in ${repo} listed no plugin.toml, 3 times: ${files.length} entries`);
	for (const f of files.filter((f) => f && existsSync(join(repo, f)))) {
		cpSync(join(repo, f), join(plugin, f), { verbatimSymlinks: true });
		chmodSync(join(plugin, f), statSync(join(repo, f)).mode); // bin/roundhouse is run directly
	}
	symlinkSync(plugin, join(tmp, "ws/crates/plugins/fixtures/roundhouse"));
	// the test package with a named UI entry (test/tern/ui-probe)
	symlinkSync(join(plugin, "test/tern/ui-probe"), join(tmp, "ws/crates/plugins/fixtures/ui-probe"));
	daemon = ternProc(["tern", "daemon", "--socket", env.TERN_DAEMON_SOCKET]);
	serve = ternProc(["tern", "serve", "--control", control, "--out", shots]);
	// plain waits: there is no serve to press Reload in yet
	await fixtureUntil("tern serve's control socket", () => run(["tern", "ctl", "--control", control, "state"]).code === 0, 30_000, { every: 50 });
	await fixtureUntil("the temp daemon's socket", () => run(["test", "-S", env.TERN_DAEMON_SOCKET]).code === 0, 30_000, { every: 50 });
	timeKeeper = setInterval(keepTime, 100);
};

const stop = async () => {
	clearInterval(timeKeeper);
	try { ctl("quit"); } catch {}
	for (const p of [serve, daemon]) if (p) { p.kill(); await exitOf(p); }
	rmSync(tmp, { recursive: true, force: true });
};

// Fake loop state in temp repos: each repo's state dir (its XDG identity) written as the loop writes it.
const repo = async (name) => {
	const dir = join(tmp, "repos", name);
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
	await git(dir, "init", "-q", "-b", "main");
	ignoreFile(dir);
	await git(dir, "add", ".roundhouse/.gitignore");
	await git(dir, "commit", "-qm", "init");
	const stateDir = identify(dir, env);
	const state = (f) => join(stateDir, f);
	const put = (f, data) => { mkdirSync(join(state(f), ".."), { recursive: true }); writeFileSync(state(f), typeof data === "string" ? data : JSON.stringify(data)); };
	return { dir, state, put };
};
// A set-up project: .roundhouse/config.json committed, its fake issues (none) beside it.
const project = async (name) => {
	const r = await repo(name);
	mkdirSync(join(r.dir, ".roundhouse"), { recursive: true });
	writeFileSync(join(r.dir, ".roundhouse/config.json"), JSON.stringify({ check: "true" }));
	writeFileSync(join(r.dir, ".git/info/exclude"), "fake-kata.*\n");
	writeFileSync(join(r.dir, "fake-kata.json"), JSON.stringify({ issues: {} }));
	await git(r.dir, "add", ".roundhouse/config.json");
	await git(r.dir, "commit", "-qm", "set up");
	return r;
};
// The plugin's data folder (its kv.json, where the host's `summary` is): a file read as JSON, or null while it isn't there.
const dataFile = (name) => join(tmp, "config/plugin-data/roundhouse", name);
const data = (name) => { try { return JSON.parse(readFileSync(dataFile(name), "utf8")); } catch { return null; } };
// Merges keys into kv.json (both halves reread it when it changes).
const setKv = (keys) => {
	mkdirSync(join(dataFile("kv.json"), ".."), { recursive: true });
	writeFileSync(dataFile("kv.json"), JSON.stringify({ ...data("kv.json"), ...keys }));
};
// The projects the block lists, as `Add project` would write them, in the plugin's kv.json.
const setProjects = (...dirs) => setKv({ projects: dirs.map((path) => ({ path })) });
// The block's kept navigation (the roundhouse package's kv `dashboard`, as a move in a block keeps it): the next block
// opens on entry.
const setNav = (entry, tab = "sessions") => setKv({ dashboard: { entry, tab, rail: 2400 } });
const owner = (r, slots) => r.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, token: "t", slots });
const board = (r, b) => r.put("loop.lock/board.json", { draining: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: {}, ...b });
const running = (r, rec) => r.put(`runs/${rec.runId}.json`, { role: "generator", state: "running", start: Date.now() - 12 * 60_000, ...rec });

export {
	board, classed, clickUntil, ctl, data, ends, focused, Missing, mount, nodes, onEnd, owner, pausedCard, plugin, press, project, repo, revivals, run, running, servedLines, setNav, setProjects, shot, start, stop, test, typeInto, until, within,
};
