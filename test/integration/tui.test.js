// The terminal views (`roundhouse dashboard`, `roundhouse project [PROJECT]`, apps/tui) driven as a person drives them:
// bin/roundhouse in a real PTY (test/support/pty.js) against a daemon in this process (src/daemon/server.ts serving
// src/views/service.ts) in a temp HOME, its registry, loops and repo reads fakes. What navigation and the Dashboard
// decide is in test/apps/tui/; here: what only the real process shows (the first key after the first frame, the
// terminal restored on every way out, refusals on the normal screen, no loop action sent by quitting, the Dashboard's
// states and widths, its actions reaching the daemon and showing in a second client, no desktop notifier).
// TUI_EVIDENCE=<dir> keeps the Dashboard's screens there.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REGISTRY_FILE, listProjects, setProject } from "../../src/projects/registry.ts";
import { registryMethods } from "../../src/projects/registry-methods.ts";
import { projectsDir } from "../../src/runtime/project-state.ts";
import { stateDir } from "../../src/runtime/platform.ts";
import { identify } from "../support/identity.js";
import { startDaemon } from "../../src/daemon/server.ts";
import { issueTree } from "../../src/tower/issues.ts";
import { makeViews } from "../../src/views/service.ts";
import { ballastRepo } from "../support/graph-fixture.js";
import { BAD_MODEL, world as dashWorld } from "../support/dashboard-fixture.js";
import { runCommand } from "../../src/runtime/command.ts";
import { TOOL, toolVersion } from "../../src/runtime/tool-root.ts";
import { KEY, pty } from "../support/pty.js";

const BIN = join(import.meta.dir, "../../bin/roundhouse");
const ids = { beta: "11111111-1111-4111-8111-111111111111", ballast: "22222222-2222-4222-8222-222222222222", twin1: "33333333-3333-4333-8333-333333333333", twin2: "44444444-4444-4444-8444-444444444444" };
const member = (id, name, path) => ({ id, name, slots: 2, host: "headless", added: "x", shown: name, path, status: "ok", why: null, intent: null });
const projects = [member(ids.beta, "beta", "/x/beta"), member(ids.ballast, "ballast", "/r/ballast"), member(ids.twin1, "twin", "/x/twin1"), member(ids.twin2, "twin", "/x/twin2")];
const plain = (dir, name) => ({ dir, name, listed: true, status: null, error: null, waiting: [] });

let cleanup = [];
afterEach(async () => { for (const f of cleanup.reverse()) await f(); cleanup = []; });

// A daemon in a temp HOME, as another instance after replace(); twin1's read fails (its view is stale).
async function world() {
	const home = mkdtempSync("/tmp/rh-tui-");
	cleanup.push(() => rmSync(home, { recursive: true, force: true }));
	const env = { HOME: home, XDG_STATE_HOME: home, XDG_CONFIG_HOME: home, PATH: process.env.PATH };
	const acts = [];
	const serve = async (instance) => {
		const views = makeViews({
			instance, env, poll: 3_600_000,
			list: async () => ({ revision: 1, projects }),
			loops: async () => ({ loops: projects.map((p) => ({ id: p.id, desired: { revision: 1, run: true, mode: "continuous", paused: false }, observed: { stale: false, act: "running", alive: true } })) }),
			read: async (path) => { if (path === "/x/twin1") throw new Error("kata list failed"); return path === "/r/ballast" ? ballastRepo(issueTree) : plain(path, path.split("/").pop()); },
			act: async (kind, ask) => { acts.push([kind, ask.id]); return {}; },
		});
		const d = await startDaemon({ env, release: "1.0.0", instance, methods: { ...views.methods, "projects.list": { access: "read", run: () => ({ revision: 1, projects }) } } });
		expect(d.code).toBe(0);
		await views.start();
		let up = true;
		const stop = async () => { if (up) { up = false; views.close(); await d.stop(); } };
		cleanup.push(stop);
		return stop;
	};
	let stop = await serve("aaaaaaaa-0000-4000-8000-000000000001");
	const open = async (args, size = {}) => {
		const t = await pty([process.execPath, BIN, ...args], { ...size, env });
		cleanup.push(() => t.close());
		return t;
	};
	// up: the same daemon instance again (a restart that loses nothing: no new generation); replace: another instance
	return { env, acts, open, down: () => stop(), up: async () => { stop = await serve("aaaaaaaa-0000-4000-8000-000000000001"); }, replace: async () => { await stop(); stop = await serve("bbbbbbbb-0000-4000-8000-000000000002"); } };
}
const restored = (t) => expect(t.modes()).toEqual({ buffer: "normal", mouse: "none", bracketedPaste: false, cursorHidden: false, cooked: true });
// The focused region's selected row, its first words without a fold glyph (a focused region's title is marked ▌ too, and isn't a row).
const chosen = (t) => t.screen().split("\n").find((l) => l.includes("▌") && !/▌(Tree|List|Board|Graph|Inspector|Projects|Needs you|Activity)/.test(l))?.split("▌")[1]?.replace(/^[\s▾▸◫]+/, "").slice(0, 28).trim() ?? "";
// A lone Esc, then the screen change it makes. A key sent while the Esc is unseen can arrive in the same read, and the
// terminal parser then reads ESC + key as Alt+key, which no view binds: the Esc is dropped and the key acts alone.
const esc = async (t, done) => { await t.send(KEY.esc); await t.waitFor(done); };
// In the open dialog, moves down to the choice labelled label (its row marked ▌), waiting for each move to draw.
async function choose(t, label) {
	await t.waitFor(label);
	for (let i = 0; i < 12; i++) {
		if (t.line(label).includes("▌")) return;
		const was = t.screen();
		await t.send(KEY.down);
		await t.waitFor((s) => s !== was, 5_000);
	}
	throw new Error(`no choice ${label}\n${t.screen()}`);
}

describe("roundhouse dashboard and project in a terminal", () => {
	test("Dashboard → Project → Back keeps the selection; resize, the floor and the keys; q quits and stops nothing", async () => {
		const w = await world(), t = await w.open(["dashboard"], { cols: 120, rows: 32 });
		await t.waitFor("ballast");
		await t.send(KEY.down); // the first key, sent as soon as the first frame shows
		await t.waitFor(() => t.line("ballast").startsWith("│▌▾ ballast")); // ▾: its sessions are unfolded below it
		expect(t.line("beta")).toStartWith("│   beta");
		await t.send(KEY.tab);
		await t.waitFor(() => t.line("ballast").startsWith("│▏▾ ballast")); // selected, not focused: Needs you is
		expect(t.screen()).toContain("▌Needs you");
		await t.send(KEY.tab);
		await t.send(KEY.tab);
		await t.waitFor(() => t.line("ballast").startsWith("│▌▾ ballast"));
		await t.send(KEY.enter);
		await t.waitFor("Window restoration");
		expect(t.screen()).toContain("Project · ballast");
		await t.send(KEY.down);
		await t.waitFor(() => { const c = chosen(t); return c !== "" && c !== "Window restoration"; }); // a real moved row, not an empty or partial frame
		const picked = chosen(t);
		await t.send(KEY.tab); // into the inspector: the issue stays selected, unfocused
		await t.waitFor((s) => s.includes("▌Inspector") && t.line(picked).includes("▏")); // both at once, in one frame
		await esc(t, () => t.line(picked).includes("▌")); // inspector → list
		await esc(t, "Roundhouse · Dashboard"); // Project → Dashboard
		expect(t.line("ballast")).toStartWith("│▌▾ ballast");
		await t.resize(90, 30); // narrow: no Slots column, same selection
		await t.waitFor((s) => s.includes("90×30") && !s.includes("Slots"));
		expect(t.line("ballast")).toStartWith("│▌▾ ballast");
		await t.resize(70, 20);
		await t.waitFor("Roundhouse needs at least 80×24 (now 70×20).");
		await t.resize(120, 32);
		await t.waitFor("Slots");
		expect(t.line("ballast")).toStartWith("│▌▾ ballast");
		await t.send("?");
		await t.waitFor("quit: loops and sessions keep running");
		await t.send("?");
		await t.waitFor((s) => !s.includes("quit: loops and sessions keep running"));
		await t.send("q");
		expect(await t.exited).toBe(0);
		await t.settle();
		restored(t);
		expect(w.acts).toEqual([]);
	}, 30_000);

	test("project NAME opens it alone: a narrow inspector page, Esc back to the same issue, no Dashboard behind it; SIGTERM restores the terminal", async () => {
		const w = await world(), t = await w.open(["project", "ballast"], { cols: 90, rows: 30 });
		await t.waitFor("Project · ballast");
		expect(t.screen()).not.toContain("Inspector");
		await t.send(KEY.down);
		await t.send(KEY.down);
		await t.waitFor(() => chosen(t) === "Session layout 0/2"); // a parent's closed/total follows its title
		await t.send(KEY.enter);
		await t.waitFor("Inspector · Esc returns to the list");
		await esc(t, (s) => !s.includes("Inspector"));
		expect(chosen(t)).toBe("Session layout 0/2");
		await t.send(KEY.esc, 300); // nothing to go back to: no screen change to wait for, so the pause is the check
		expect(t.screen()).toContain("Project · ballast"); // launched directly: nothing to go back to
		t.kill("SIGTERM");
		expect(await t.exited).toBe(143);
		await t.settle();
		restored(t);
		expect(w.acts).toEqual([]);
	}, 30_000);

	test("project NAME exits on its own, q with 0 and Ctrl-C too, sending nothing: its loop keeps running and no Dashboard is touched", async () => {
		const w = await world();
		for (const key of ["q", "\x03"]) {
			const t = await w.open(["project", "ballast"], { cols: 100, rows: 30 });
			await t.waitFor("Project · ballast");
			await t.send(key);
			expect(await t.exited).toBe(0);
			await t.settle();
			restored(t);
		}
		expect(w.acts).toEqual([]);
		// its feed ending: the daemon replaced by one that no longer lists beta refuses its scope, and it exits with why
		const t = await w.open(["project", "beta"], { cols: 100, rows: 30 });
		await t.waitFor("Project · beta");
		const at = projects.findIndex((p) => p.id === ids.beta), [beta] = projects.splice(at, 1);
		cleanup.push(() => { projects.splice(at, 0, beta); });
		await w.replace();
		expect(await t.exited).toBe(1);
		await t.settle();
		restored(t);
		expect(t.screen().replace(/\s+/g, " ")).toContain(`roundhouse project: beta isn't being followed any more: ${ids.beta} isn't a registered project`);
		const d = await w.open(["dashboard"], { cols: 100, rows: 30 }); // a Dashboard opened since still shows its loop running, its sessions on
		await d.waitFor(() => /ballast\s+Running\s+3\/3/.test(d.line("ballast")));
		await d.send("q");
		expect(await d.exited).toBe(0);
	}, 30_000);

	test("banners say what may be stale: a project's failed read, the daemon down, then replaced; the views keep their rows meanwhile", async () => {
		const w = await world(), t = await w.open(["dashboard"], { cols: 100, rows: 30 });
		await t.waitFor("ballast");
		await t.waitFor(() => /twin .*stale/.test(t.line("twin"))); // the first twin's read failed: its row says so
		for (let i = 0; i < 5; i++) await t.send(KEY.down); // past ballast and its three sessions
		await t.send(KEY.enter);
		await t.waitFor("Stale: can't read twin: kata list failed");
		expect(t.screen()).toContain("Issues not read.");
		await esc(t, "Roundhouse · Dashboard");
		await w.down();
		await t.waitFor("Offline: ");
		expect(t.line("ballast")).toContain("ballast"); // the last state read stays on screen
		await w.replace();
		await t.waitFor((s) => s.includes("The daemon restarted; this view was read afresh.") && !s.includes("Offline: "));
		expect(chosen(t)).toBe("twin"); // the selection survived it
		await t.send(KEY.up);
		await t.waitFor((s) => !s.includes("The daemon restarted"));
		await t.send("q");
		expect(await t.exited).toBe(0);
		expect(w.acts).toEqual([]);
	}, 30_000);

	test("Reconnect: with the daemon killed the rows stay and nothing is sent; once one answers, r reconnects at once to the same rows and selection, no loop stopped", async () => {
		const w = await world(), t = await w.open(["dashboard"], { cols: 100, rows: 30 });
		await t.waitFor("ballast");
		await t.send(KEY.down);
		await t.waitFor(() => chosen(t).startsWith("ballast"));
		const shown = () => ["beta", "ballast", "twin"].map((n) => t.line(` ${n} `).replace(/[▌▏]/g, " "));
		const before = shown();
		await w.down();
		await t.waitFor("Offline: ");
		await t.waitFor("Offline: r reconnects now · ↑↓ move");
		expect([shown(), chosen(t)]).toEqual([before, "ballast"]); // the last state read stays, selected as it was
		await t.send("a");
		await choose(t, "Project settings…");
		await t.send(KEY.enter); // refused here, never sent: what it would read can't be checked
		await t.waitFor("Offline: nothing was sent.");
		await Bun.sleep(2_500); // long enough that the watch waits its longest between tries
		await w.up();
		await t.send("r");
		await t.waitFor((s) => !s.includes("Offline: "), 1_500); // at once, not after the watch's wait
		expect([shown(), chosen(t)]).toEqual([before, "ballast"]);
		expect(t.screen()).not.toContain("The daemon restarted"); // the same daemon: nothing read afresh as another's
		await t.send("r");
		await t.waitFor("The daemon answers: nothing to reconnect.");
		await t.send("q");
		expect(await t.exited).toBe(0);
		expect(w.acts).toEqual([]);
	}, 30_000);

	test("a missing or ambiguous project and a script's pipes are refused on the normal screen", async () => {
		const w = await world();
		for (const [args, said] of [[["project", "nobody"], "no project is named nobody"], [["project", "twin"], "2 projects are named twin"]]) {
			const t = await w.open(args, { cols: 100, rows: 24 });
			expect(await t.exited).toBe(1);
			await t.settle();
			expect(t.screen()).toContain(said);
			expect(t.raw()).not.toContain("\x1b[?1049h"); // never entered the alternate screen
			restored(t);
		}
		const piped = await runCommand([process.execPath, BIN, "dashboard"], { env: w.env, timeout: 15_000 });
		expect([piped.code, piped.err]).toEqual([2, expect.stringContaining("the terminal views need a terminal")]);
		const help = await runCommand([process.execPath, BIN, "project", "--help"], { env: w.env, timeout: 15_000 });
		expect([help.code, help.out]).toEqual([0, expect.stringContaining("usage: roundhouse dashboard | roundhouse project [PROJECT]")]);
	}, 30_000);
});

// The five projects of test/support/dashboard-fixture.js (or none) behind a daemon in this process, their checkouts real
// (empty) folders; the registry's writes are fakes that change its list (projects.move) and refresh every client. hold(name)
// keeps a start's preview in that checkout waiting (its dry run's first git call, through a git on the clients' PATH)
// until release(name).
async function fleet({ empty = false, crowd = 0 } = {}) {
	const home = mkdtempSync("/tmp/rh-tui-dash-");
	cleanup.push(() => rmSync(home, { recursive: true, force: true }));
	const fx = dashWorld(join(home, "co"), { empty, crowd });
	for (const m of fx.state.members) mkdirSync(m.path, { recursive: true });
	mkdirSync(join(home, "bin"));
	writeFileSync(join(home, "bin/git"), `#!/bin/sh\nwhile [ -e "${home}/hold-$(basename "$(pwd)")" ]; do sleep 0.05; done\nexec ${Bun.which("git")} "$@"\n`, { mode: 0o755 });
	const env = { HOME: home, XDG_STATE_HOME: home, XDG_CONFIG_HOME: home, PATH: `${join(home, "bin")}:${process.env.PATH}` };
	const views = makeViews({ instance: "aaaaaaaa-0000-4000-8000-000000000001", env, poll: 3_600_000, list: fx.list, loops: fx.loops, read: fx.read, act: fx.supervise });
	const registry = views.afterWrites({
		"projects.list": { access: "read", run: () => fx.list() },
		"projects.move": { access: "write", run: (p) => { fx.move(p.id, p.to); return { order: fx.state.members.map((m) => m.id) }; } },
	});
	const d = await startDaemon({ env, release: toolVersion(TOOL), instance: "aaaaaaaa-0000-4000-8000-000000000001", methods: { ...views.methods, ...registry } }); // this release: writers must match it
	expect(d.code).toBe(0);
	await views.start();
	cleanup.push(async () => { views.close(); await d.stop(); });
	const open = async (size) => { const t = await pty([process.execPath, BIN, "dashboard"], { ...size, env }); cleanup.push(() => t.close()); return t; };
	return { fx, views, open, hold: (name) => writeFileSync(join(home, `hold-${name}`), ""), release: (name) => rmSync(join(home, `hold-${name}`)) };
}
const shot = (t, name) => { const dir = process.env.TUI_EVIDENCE; if (dir) { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, `${name}.txt`), `${t.screen()}\n`); } };
// Selects the table's row of name (a project row's name follows its fold mark), waiting for each move to draw: a loaded
// machine draws later than a fixed pause, and a stale screen would walk past the row.
async function pick(t, name) {
	await t.send("\x1b[H"); // Home
	await t.settle(300);
	for (let i = 0; i < 12; i++) {
		const was = chosen(t);
		if (was.startsWith(name)) return;
		await t.send(KEY.down);
		await t.waitFor(() => chosen(t) !== was, 5_000).catch(() => { throw new Error(`no row ${name}\n${t.screen()}`); });
	}
	throw new Error(`no row ${name}\n${t.screen()}`);
}
const above = (t, a, b) => { const s = t.screen().split("\n"); return s.findIndex((l) => l.includes(a)) < s.findIndex((l) => l.includes(b)); };
// A desktop notification a terminal would raise (OSC 9, 777, or 99 with a payload), which the views never write;
// OpenTUI's startup asks whether the terminal has OSC 99 (`p=?`), which notifies nothing.
const notifies = (t) => /\x1b\](9|777);|\x1b\]99;(?![^\x07\x1b]*p=\?)/.test(t.raw());

describe("the Dashboard operates every project", () => {
	test("wide then narrow: running, paused, stopped, failed and stale projects, sessions, Run workers, partial costs, rails, footer, fold and sort", async () => {
		const w = await fleet(), t = await w.open({ cols: 130, rows: 36 });
		await t.waitFor((s) => s.includes("echo") && s.includes("$1.75+"));
		expect(t.line("▾ alpha")).toMatch(/▾ alpha .*Running .*2\/3 \+1 run .*1 .*\$1\.75\+/); // one session's cost unknown: "+"
		expect(t.line("bravo")).toMatch(/bravo .*Paused/);
		expect(t.line("charlie")).toMatch(/charlie .*Stopped .*—\/3/);
		expect(t.line("delta")).toMatch(/delta .*Failed/);
		expect(t.screen()).toContain(`Failed to start: ${BAD_MODEL}`);
		expect(t.line("echo ")).toMatch(/echo .*stale/);
		expect(t.line("a3 ")).toContain("Run worker: no regular slot");
		expect(t.line("a1 ")).toContain("regular slot");
		expect(t.screen()).toContain("alpha · Question: a4 Pick a sync"); // Needs you
		expect(t.screen()).toMatch(/Activity +3/);
		expect(t.line("Claimed")).toContain("alpha · Claimed");
		expect(t.screen()).toContain("5 projects · 2 running · 2/6 busy +1 run · today $1.75+ · 1 needs you");
		shot(t, "wide");
		await t.send(" "); // fold alpha
		await t.waitFor((s) => s.includes("▸ alpha") && !s.includes("a3 Run worker"));
		await t.send("s");
		await t.send("S");
		await t.waitFor("sorted by name, descending");
		expect(above(t, "echo ", "▸ alpha")).toBe(true);
		expect(chosen(t)).toStartWith("alpha"); // the selection followed its row (its fold glyph, ▸, checked above)
		await t.resize(90, 28);
		await t.waitFor((s) => s.includes("90×28") && !s.includes("Slots"));
		expect(t.line("▸ alpha")).toMatch(/alpha .*Running .*\$1\.75\+/);
		expect(t.screen()).toContain("Needs you");
		expect(t.screen()).toContain("Activity");
		shot(t, "narrow");
		await t.send("q");
		expect(await t.exited).toBe(0);
		expect([w.fx.state.acts, notifies(t)]).toEqual([[], false]);
	}, 30_000);

	test("empty: no projects, how to add one, and the footer's zeros", async () => {
		const w = await fleet({ empty: true }), t = await w.open({ cols: 80, rows: 24 });
		await t.waitFor("No projects registered. Add one: press n");
		await t.waitFor("0 projects · 0 running · 0/0 busy · today — · 0 need you"); // the footer can draw after the list
		shot(t, "empty");
		await t.send("n");
		await t.waitFor("Add project");
		await esc(t, (s) => !s.includes("Add project"));
		await t.send("q");
		expect(await t.exited).toBe(0);
	}, 30_000);

	// The shared fixture's five states in the second presentation: each project's Project view, opened from its
	// Dashboard row, says what that row says (its loop's word, a start failure with why, a stale read), wide and narrow.
	test("the fixture's every state in both views: each Project says what its Dashboard row says, wide and narrow", async () => {
		const w = await fleet(), t = await w.open({ cols: 130, rows: 36 });
		await t.waitFor((s) => s.includes("echo") && s.includes("$1.75+"));
		const head = (name) => t.screen().split("\n").find((l) => l.includes(`${name} · `) && !l.includes("Roundhouse ·")) ?? "";
		const states = { alpha: "Running", bravo: "Paused", charlie: "Stopped", delta: "Failed", echo: "Stopped" };
		for (const [cols, rows] of [[130, 36], [90, 28]]) {
			await t.resize(cols, rows);
			await t.waitFor(`${cols}×${rows}`);
			for (const [name, word] of Object.entries(states)) {
				await pick(t, name);
				expect(t.screen().split("\n").find((l) => new RegExp(`▌[▾▸ ]*${name} `).test(l))).toContain(word); // the Dashboard's row
				await t.send(KEY.enter);
				await t.waitFor((s) => s.includes(`Project · ${name}`) && head(name) !== "");
				expect(head(name)).toContain(`${name} · ${word} · `);
				const s = t.screen();
				expect(s.includes(`Failed to start: ${BAD_MODEL}`)).toBe(name === "delta");
				expect(s.includes("Stale: can't read echo: kata list failed")).toBe(name === "echo");
				if (name === "alpha") expect(s).toContain("2 of 3 regular slots busy · 1 manual"); // the Run worker, apart from the regular slots
				shot(t, `both-${name}-${cols}`);
				await esc(t, "Roundhouse · Dashboard");
				expect(chosen(t)).toStartWith(name); // Back to the same row
			}
		}
		await t.send("q");
		expect(await t.exited).toBe(0);
		expect(w.fx.state.acts).toEqual([]);
	}, 60_000);

	test("below 80×24 a q aimed at the hidden Add dialog neither quits nor edits the draft; Ctrl-C still quits", async () => {
		const w = await fleet({ empty: true }), t = await w.open({ cols: 80, rows: 24 });
		await t.waitFor("No projects registered. Add one: press n");
		await t.send("n");
		await t.waitFor("Add project");
		await t.send("/tmp/a");
		await t.waitFor("/tmp/a");
		await t.resize(70, 20);
		await t.waitFor("needs at least 80×24 (now 70×20)");
		await t.send("q");
		await t.send("zz");
		await t.send(KEY.enter, 300);
		expect(t.screen()).toContain("needs at least 80×24");
		await t.resize(80, 24);
		await t.waitFor("/tmp/a"); // the draft is back, unchanged: the q and zz went nowhere
		expect(t.screen()).not.toContain("/tmp/aq");
		expect(t.screen()).not.toContain("/tmp/azz");
		await t.resize(70, 20);
		await t.waitFor("needs at least 80×24 (now 70×20)");
		await t.send(KEY.ctrlC);
		expect(await t.exited).toBe(0);
		expect(w.fx.state.acts).toEqual([]);
	}, 30_000);

	test("an action in one client shows in another: pause, retry a failed start through its preview, reorder", async () => {
		const w = await fleet(), a = await w.open({ cols: 130, rows: 36 }), b = await w.open({ cols: 100, rows: 30 });
		await a.waitFor("echo");
		await b.waitFor("echo");
		await pick(a, "alpha");
		await a.send("a");
		await a.waitFor("Remove… — its loop runs or is kept running: stop it first"); // availability is the view's, with why
		await a.send(KEY.down);
		await a.send(KEY.enter); // Pause
		await b.waitFor(() => /alpha .*Paused/.test(b.line("alpha")));
		await a.waitFor("alpha: paused.");
		await pick(a, "delta");
		await a.send("a");
		await a.waitFor("Retry…");
		await a.send(KEY.enter); // Retry…: the preview first
		// One frame must hold the whole preview: the title can reach the screen a write before its lines (cf. kyqg), so wait on all of it.
		const previewed = (s) => ["Retry delta?", "Host: headless · slots: 3", "No preview:", `The last start failed: ${BAD_MODEL}`].every((x) => s.includes(x));
		await a.waitFor(previewed, 20_000);
		expect(a.screen()).toContain("Host: headless · slots: 3");
		expect(a.screen()).toContain("No preview:"); // its checkout is an empty folder: the dry run says why
		expect(a.screen()).toContain(`The last start failed: ${BAD_MODEL}`);
		shot(a, "retry-preview");
		await a.send(KEY.enter); // Retry
		await b.waitFor(() => /delta .*Running/.test(b.line("delta")) && !b.screen().includes("Failed to start"));
		await pick(a, "charlie");
		await a.send("[");
		await b.waitFor(() => above(b, "charlie", "bravo"));
		await a.waitFor("Moved charlie to place 2.");
		await a.send("[");
		await a.send("[");
		await a.waitFor("Can't move it: it is first");
		expect(w.fx.state.acts).toEqual([["pause", "alpha"], ["start", "delta"]]);
		expect(w.fx.state.members.map((m) => m.name)).toEqual(["charlie", "alpha", "bravo", "delta", "echo"]);
		for (const t of [a, b]) { await t.send("q"); expect(await t.exited).toBe(0); expect(notifies(t)).toBe(false); }
	}, 45_000);

	test("All loops acts on exactly the previewed set: a project that changed since is refused stale and reported, none swapped in", async () => {
		const w = await fleet(), t = await w.open({ cols: 130, rows: 36 });
		await t.waitFor("echo");
		await t.send("A");
		await t.waitFor("Start all (3)");
		await t.send(KEY.enter);
		await t.waitFor("Start all: exactly these 3?");
		shot(t, "bulk-preview");
		w.fx.act("start", w.fx.state.members.find((m) => m.name === "delta").id); // delta is started elsewhere meanwhile
		await t.send(KEY.enter);
		await t.waitFor("Start all: results");
		expect(t.screen()).toContain("charlie (cccccccc): started");
		expect(t.screen().replace(/[\s│]/g, "")).toContain("delta(dddddddd):notstarted:theviewofdeltathisstartwastakenfromisn'tcurrent"); // wrapped in the sheet
		expect(t.screen()).toContain("echo (eeeeeeee): started");
		shot(t, "bulk-results");
		expect(w.fx.state.acts).toEqual([["start", "charlie"], ["start", "echo"]]);
		await t.send(KEY.enter); // Close
		await t.send("q");
		expect(await t.exited).toBe(0);
	}, 30_000);

	test("All loops at 80×24 with 30 projects: every target and the results scroll into view, Confirm and Cancel stay through resizes; Esc acts on none, a refusal near the end is named", async () => {
		const w = await fleet({ crowd: 30 }), t = await w.open({ cols: 80, rows: 24 });
		const KEYS = { pgdn: "\x1b[6~", home: "\x1b[H", end: "\x1b[F" };
		const controls = () => expect([t.line("Start all (30)") !== "", t.line("Cancel") !== "", /\d+–\d+ of 31 · PgUp PgDn Home End scroll/.test(t.screen())]).toEqual([true, true, true]);
		const preview = async () => {
			await t.waitFor("30 projects");
			await t.send("A");
			await t.waitFor("Start all (30)");
			await t.send(KEY.enter);
			await t.waitFor("Start all: exactly these 30?");
		};
		await preview();
		controls();
		expect(t.screen()).toContain("crowd 00 (00000000) · on host tern, 1 slot");
		expect(t.screen()).toContain("twin (00000003) · /tmp/"); // a shared name: told apart by id and checkout
		shot(t, "crowd-preview-top");
		const seen = new Set();
		for (let i = 0; i < 3; i++) { for (const l of t.screen().split("\n")) seen.add(l.match(/(crowd \d\d|twin) \(\d{8}\)/)?.[0]); await t.send(KEYS.pgdn); }
		await t.waitFor("crowd 29 (00000029) · on host headless, 2 slots");
		for (const l of t.screen().split("\n")) seen.add(l.match(/(crowd \d\d|twin) \(\d{8}\)/)?.[0]);
		expect(seen.size - 1).toBe(29); // every target but the long-named one (its name wraps) read by paging; undefined counted once
		controls();
		shot(t, "crowd-preview-end");
		await t.resize(130, 36);
		await t.waitFor((s) => s.includes("130×36") && s.includes("crowd 29 (00000029)"));
		expect([t.line("Start all (30)") !== "", t.line("Cancel") !== ""]).toEqual([true, true]);
		await t.resize(80, 24);
		await t.waitFor((s) => s.includes("80×24") && s.includes("crowd 29 (00000029)"));
		controls();
		await t.send(KEYS.home);
		await t.waitFor("crowd 00 (00000000)");
		await esc(t, (s) => !s.includes("exactly these 30"));
		expect(w.fx.state.acts).toEqual([]); // cancelled: nothing acted on
		await preview();
		w.fx.act("start", w.fx.state.members[28].id); // crowd 28, near the end, is started elsewhere meanwhile
		await t.send(KEY.enter);
		// The results arrive over several writes: wait for the whole frame, not its first line.
		await t.waitFor((s) => s.includes("Start all: results, 29 of 30 started") && s.includes("Not started (1): crowd 28 (00000028)") && t.line("Close") !== "", 20_000);
		await t.send(KEYS.end);
		await t.waitFor((s) => /crowd 28 \(00000028\): not started: the view of crowd 28/.test(s) && t.line("Close") !== "");
		shot(t, "crowd-results-end");
		expect(w.fx.state.acts.length).toBe(29);
		expect(w.fx.state.acts.some(([, k]) => k === "c28")).toBe(false);
		await t.send(KEY.enter); // Close
		await t.send("q");
		expect(await t.exited).toBe(0);
	}, 45_000);

	test("Set up stays bound to its project: a checkout replaced while the form is open is refused untouched, the check kept; set up where it is now", async () => {
		const home = mkdtempSync("/tmp/rh-tui-setup-"), bin = join(home, "bin"), ID = "ffffffff-6666-4666-8666-666666666666";
		cleanup.push(() => rmSync(home, { recursive: true, force: true }));
		mkdirSync(bin);
		const kata = join(import.meta.dir, "../support/fake-loop-kata.js");
		writeFileSync(join(bin, "kata"), `#!${process.execPath}\nconst { fakeKata } = await import(${JSON.stringify(kata)});\nconst r = fakeKata(process.argv.slice(2), { cwd: process.cwd(), home: process.env.HOME });\nif (r.out) console.log(r.out);\nif (r.err) console.error(r.err);\nprocess.exitCode = r.code;\n`);
		chmodSync(join(bin, "kata"), 0o755);
		const env = { HOME: home, XDG_STATE_HOME: home, XDG_CONFIG_HOME: home, PATH: `${bin}:${process.env.PATH}` };
		const git = (dir, ...a) => runCommand(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir });
		const repo = async (dir) => { mkdirSync(dir); writeFileSync(join(dir, "README.md"), "x\n"); await git(dir, "init", "-q", "-b", "main"); await git(dir, "add", "."); await git(dir, "commit", "-qm", "init"); };
		const a = join(home, "foxtrot"), moved = join(home, "foxtrot-moved");
		await repo(a);
		identify(a, env, ID); // registered, its identity in place, no .roundhouse/config.json yet
		writeFileSync(join(stateDir(env), REGISTRY_FILE), JSON.stringify({ version: 1, revision: 1, projects: [{ id: ID, name: "foxtrot", slots: 2, host: "headless", added: "x" }], intents: {}, imports: [] }));
		const listed = { id: ID, name: "foxtrot", slots: 2, host: "headless", added: "x", shown: "foxtrot", path: a, status: "ok", why: null, intent: null };
		const views = makeViews({
			instance: "aaaaaaaa-0000-4000-8000-000000000001", env, poll: 3_600_000,
			list: async () => ({ revision: 1, projects: [listed] }),
			loops: async () => ({ loops: [{ id: ID, desired: { revision: 1, run: false, mode: "continuous", paused: false, stop: null, error: null }, observed: { stale: false, act: null, alive: false, owner: null } }] }),
			read: async (path) => ({ dir: path, name: "foxtrot", listed: true, status: null, error: null, waiting: [], setup: existsSync(join(path, ".roundhouse/config.json")) ? null : { check: "true", project: "foxtrot", bound: false } }),
			act: async () => ({}),
		});
		const d = await startDaemon({ env, release: toolVersion(TOOL), instance: "aaaaaaaa-0000-4000-8000-000000000001", methods: { ...views.methods, "projects.list": { access: "read", run: () => ({ revision: 1, projects: [listed] }) } } });
		expect(d.code).toBe(0);
		await views.start();
		cleanup.push(async () => { views.close(); await d.stop(); });
		const t = await pty([process.execPath, BIN, "dashboard"], { cols: 130, rows: 36, env });
		cleanup.push(() => t.close());
		const setUp = async () => {
			await pick(t, "foxtrot");
			await t.send("a");
			await t.waitFor("Set up…");
			for (let i = 0; i < 4; i++) await t.send(KEY.down);
			await t.send(KEY.enter);
			await t.waitFor("Set up foxtrot");
		};
		await setUp();
		const flat = () => t.screen().replace(/[\s│]/g, ""); // the dialog wraps a long path anywhere
		expect(flat()).toContain(`in${a}withthischeck`);
		await t.send(" && echo ok"); // the check typed: "true && echo ok"
		// meanwhile foxtrot's checkout moves away and another checkout, B, takes its folder
		renameSync(a, moved);
		await repo(a);
		const b = () => [readdirSync(a).sort(), existsSync(join(a, ".kata.toml"))];
		const before = b();
		await t.send(KEY.enter);
		// the refusal's text can draw after its first words: wait for all of it
		await t.waitFor(() => flat().includes(`${a}nolongerholdsthisproject'sidentity`) && flat().includes("pressEntertotryagain"), 20_000);
		expect(t.screen()).toContain("> true && echo ok"); // the form and the typed check stay
		shot(t, "setup-refused");
		expect(before).toEqual([[".git", "README.md"], false]);
		expect(b()).toEqual(before); // nothing written in B
		// the project is pointed at where its checkout is now; Set up there works
		writeFileSync(join(stateDir(env), "projects", ID, "project.json"), JSON.stringify({ id: ID, checkout: realpathSync(moved) })); // as a relocation records it
		listed.path = moved;
		await views.refresh(ID);
		await esc(t, () => !flat().includes("pressEntertotryagain"));
		await setUp();
		await t.waitFor(() => flat().includes(`in${moved}withthischeck`));
		await t.send(KEY.enter);
		await t.waitFor("foxtrot is set up.", 20_000);
		expect(existsSync(join(moved, ".roundhouse/config.json"))).toBe(true);
		expect(b()).toEqual(before);
		await t.send("q");
		expect(await t.exited).toBe(0);
	}, 45_000);

	test("a start's preview that answers late is dropped when its project changed, and never put over a newer dialog or page", async () => {
		const w = await fleet(), t = await w.open({ cols: 130, rows: 36 });
		await t.waitFor("echo");
		const retry = async () => { await pick(t, "delta"); await t.send("a"); await t.waitFor("Retry…"); await t.send(KEY.enter); await t.waitFor("Working…"); };
		// delta's slots go 3 → 10 while its preview runs: what came back was made for 3, so no Retry is offered on it
		w.hold("delta");
		await retry();
		w.fx.state.members.find((m) => m.name === "delta").slots = 10;
		await w.views.refreshAll();
		await t.waitFor(() => /delta .*—\/10/.test(t.line("delta")));
		w.release("delta");
		await t.waitFor("delta changed while its preview ran, so it was dropped: choose Start… again for a fresh one.", 20_000);
		expect(t.screen()).not.toContain("Retry delta?");
		// superseded: charlie's Start… is opened and previewed while delta's still runs; delta's late answer leaves it, and Enter starts charlie
		w.hold("delta");
		await retry();
		await pick(t, "charlie");
		await t.send("a");
		await t.waitFor("Start…");
		await t.send(KEY.enter);
		await t.waitFor("Start charlie?", 20_000);
		w.release("delta");
		await t.waitFor("A start's preview came back after you moved on, so it was dropped: choose Start… again.", 20_000);
		expect(t.screen()).toContain("Start charlie?");
		expect(t.screen()).not.toContain("Retry delta?");
		await t.send(KEY.enter);
		await t.waitFor(() => /charlie .*Running/.test(t.line("charlie")));
		// a page opened meanwhile: the late preview opens nothing over the Project, nor on the Dashboard once back
		w.hold("delta");
		await retry();
		await t.send(KEY.enter);
		await t.waitFor("Project · delta");
		w.release("delta");
		await t.waitFor("A start's preview came back after you moved on", 20_000);
		await esc(t, "Roundhouse · Dashboard");
		expect(t.screen()).not.toContain("Retry delta?");
		expect(w.fx.state.acts).toEqual([["start", "charlie"]]);
		await t.send("q");
		expect(await t.exited).toBe(0);
	}, 60_000);

	// Two real checkouts with identities in a real registry, served by the daemon's own projects.* methods beside fake
	// loops and reads: golf runs (a loop.lock this process holds, as its loop would), its code older than what is
	// installed, and has a source; hotel is stopped and has none. Project settings and Sync now run the real
	// `roundhouse projects set` and `roundhouse sync`.
	test("Project settings, Sync now and Update on a real registry: a rename every client shows, no checkout moved; slots reach the running loop; a path without the identity and a stale revision refused in place, the edits kept", async () => {
		const home = realpathSync(mkdtempSync("/tmp/rh-tui-reg-")), bin = join(home, "bin"), I = "aaaaaaaa-0000-4000-8000-000000000001";
		cleanup.push(() => rmSync(home, { recursive: true, force: true }));
		mkdirSync(bin);
		const kata = join(import.meta.dir, "../support/fake-loop-kata.js");
		writeFileSync(join(bin, "kata"), `#!${process.execPath}\nconst { fakeKata } = await import(${JSON.stringify(kata)});\nconst r = fakeKata(process.argv.slice(2), { cwd: process.cwd(), home: process.env.HOME });\nif (r.out) console.log(r.out);\nif (r.err) console.error(r.err);\nprocess.exitCode = r.code;\n`);
		chmodSync(join(bin, "kata"), 0o755);
		const env = { HOME: home, XDG_STATE_HOME: home, XDG_CONFIG_HOME: home, PATH: `${bin}:${process.env.PATH}` }, deps = { env, run: runCommand };
		const G = "77777777-7777-4777-8777-777777777777", H = "88888888-8888-4888-8888-888888888888";
		const golf = join(home, "golf"), hotel = join(home, "hotel"), copy = `${hotel}-copy`;
		const git = (dir, ...a) => runCommand(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir });
		const repo = async (dir, id, config) => {
			mkdirSync(join(dir, ".roundhouse"), { recursive: true });
			writeFileSync(join(dir, ".roundhouse/config.json"), JSON.stringify(config));
			if (id) identify(dir, env, id);
			for (const a of [["init", "-q", "-b", "main"], ["add", "."], ["commit", "-qm", "init"]]) await git(dir, ...a);
		};
		await repo(golf, G, { check: "true", source: { command: "echo '[]'" } });
		await repo(hotel, H, { check: "true" });
		await repo(copy, null, { check: "true" }); // a copy of hotel's files with no identity
		writeFileSync(join(stateDir(env), REGISTRY_FILE), JSON.stringify({ version: 1, revision: 1, projects: [G, H].map((id) => ({ id, name: null, slots: 2, host: "headless", added: "x" })), intents: {}, imports: [] }));
		mkdirSync(join(projectsDir(env), G, "loop.lock"));
		writeFileSync(join(projectsDir(env), G, "loop.lock/owner.json"), JSON.stringify({ pid: process.pid, protocol: 2, token: "t", run: 4242 }));
		const acts = [], loop = (run) => ({ desired: { revision: 1, run, mode: "continuous", paused: false, stop: null, error: null }, observed: { stale: false, act: run ? "running" : null, alive: run, owner: run ? "o1" : null } });
		const views = makeViews({
			instance: I, env, poll: 3_600_000, list: () => listProjects(deps),
			loops: async () => ({ loops: [{ id: G, ...loop(true) }, { id: H, ...loop(false) }] }),
			read: async (path) => (path === golf
				? { dir: path, name: "golf", listed: true, update: true, error: null, waiting: [], status: { running: true, paused: false, slots: 2, pid: 4242, session: "golf", main: { status: "ok" }, pending: [], recent: [], active: [], source: { at: Date.now() - 2 * 60_000, ok: true } } }
				: { dir: path, name: "hotel", listed: true, status: null, error: null, waiting: [] }),
			act: async (kind, ask) => { acts.push([kind, ask.id]); return {}; },
		});
		const d = await startDaemon({ env, release: toolVersion(TOOL), instance: I, methods: { ...views.methods, ...views.afterWrites(registryMethods(deps)) } });
		expect(d.code).toBe(0);
		await views.start();
		cleanup.push(async () => { views.close(); await d.stop(); });
		const open = async (cols, rows) => { const t = await pty([process.execPath, BIN, "dashboard"], { cols, rows, env }); cleanup.push(() => t.close()); return t; };
		const a = await open(130, 36), b = await open(100, 30), flat = (t) => t.screen().replace(/[\s│]/g, "");
		await a.waitFor("hotel");
		await b.waitFor("hotel");
		const settings = async (name) => { await pick(a, name); await a.send("a"); await choose(a, "Project settings…"); await a.send(KEY.enter); await a.waitFor(`${name} · Project settings`); };
		// One screen holding text and, for each [row, text], a line with both: a form is checked whole, never mid-redraw.
		const form = (text, rows) => a.waitFor((s) => s.includes(text) && rows.every(([row, x]) => s.split("\n").some((l) => l.includes(row) && l.includes(x))), 20_000);
		// Update: the install is done; golf's loop still runs the old code, and only it is offered a restart for it
		await a.waitFor("Update installed, nothing left to install · 1 loop still runs the old code (golf)");
		expect(a.line("golf")).toMatch(/golf .*Update/);
		await a.send("A");
		await choose(a, "Restart outdated (1)");
		await a.send(KEY.enter);
		await a.waitFor("Restart outdated: exactly these 1?");
		expect(a.screen()).toContain("golf (77777777) · on host headless, 2 slots");
		shot(a, "restart-outdated");
		await esc(a, (s) => !s.includes("Restart outdated: exactly"));
		// Sync now: not offered without a source; with one, it runs sync in the checkout and says what it did
		await pick(a, "hotel");
		await a.send("a");
		await a.waitFor("Project settings…");
		expect(a.screen()).not.toContain("Sync now");
		await esc(a, (s) => !s.includes("Project settings…"));
		await pick(a, "golf");
		await a.send("a");
		await choose(a, "Sync now · Synced 2m ago");
		await a.send(KEY.enter);
		await a.waitFor("golf synced: 0 created, 0 updated, 0 closed, 0 reopened, 0 held, 0 unchanged.", 20_000);
		// a rename: every client shows it; the checkout stays where it is
		await settings("golf");
		await a.send("Golf Course");
		shot(a, "settings");
		await a.send(KEY.enter);
		await a.waitFor("golf (77777777) is shown as Golf Course.", 20_000);
		await b.waitFor("Golf Course");
		expect((await listProjects(deps)).projects.map((p) => [p.shown, p.path])).toEqual([["Golf Course", golf], ["hotel", hotel]]);
		// slots saved reach the running loop now
		await settings("Golf Course");
		for (const k of [KEY.down, KEY.down, "\x1b[C", "\x1b[C"]) await a.send(k);
		await a.waitFor("‹ 4 ›");
		await a.send(KEY.enter);
		await a.waitFor(`Saved 4 slots; loop ${process.pid} runs that many from now on.`, 20_000);
		expect(JSON.parse(readFileSync(join(projectsDir(env), G, "slots"), "utf8"))).toEqual({ run: 4242, slots: 4 });
		// a path whose checkout doesn't hold hotel's identity: refused in place, the path typed kept, nothing changed
		await settings("hotel");
		await a.send(KEY.down);
		await a.send("-copy");
		await a.send(KEY.enter);
		await a.waitFor("Not saved: ", 20_000);
		expect(flat(a)).toContain(`>${copy}`.replace(/\s/g, ""));
		shot(a, "settings-refused");
		expect((await listProjects(deps)).projects[1].path).toBe(hotel);
		await esc(a, (s) => !s.includes("hotel · Project settings"));
		// another client changes hotel while its form is open: the save is refused stale, the edit kept over the change, then saved
		await settings("hotel");
		await a.send("Hotel");
		await form("hotel · Project settings", [["Display name", "> Hotel▏"]]); // the edit is in the form before the save
		await setProject(deps, { id: H, host: "tern" });
		await a.send(KEY.enter);
		await form("Not saved: the registry is at revision 4, not 3", [["Display name", "> Hotel"], ["Host ", "‹ tern ›"]]);
		await a.send(KEY.enter);
		await a.waitFor("hotel (88888888) is shown as Hotel.", 20_000);
		await b.waitFor("Hotel");
		expect((await listProjects(deps)).projects[1]).toMatchObject({ shown: "Hotel", host: "tern", path: hotel });
		// hotel's checkout moved: a refused name with the new path relocates nothing; a concurrent edit makes the combined save
		// stale, the edits kept and nothing moved; tried again, the path and the name save together
		const moved = `${hotel}-moved`;
		renameSync(hotel, moved);
		await settings("Hotel");
		await a.send("x".repeat(60)); // 65 characters: over the limit
		await a.send(KEY.down);
		await a.send("-moved");
		await a.send(KEY.enter);
		await a.waitFor("Not saved: --display-name takes a name of 1 to 64 characters", 20_000);
		expect((await listProjects(deps)).projects[1]).toMatchObject({ path: hotel, status: "missing" });
		await esc(a, (s) => !s.includes("Hotel · Project settings"));
		await settings("Hotel");
		await a.send(" Inn");
		await a.send(KEY.down);
		await a.send("-moved");
		await form("Hotel · Project settings", [["Display name", "> Hotel Inn"], ["Checkout", `> ${moved}▏`]]);
		await setProject(deps, { id: H, slots: 3 });
		await a.send(KEY.enter);
		await form("Not saved: the registry is at revision 6, not 5", [["Display name", "> Hotel Inn"], ["Checkout", `> ${moved}`], ["Regular slots", "‹ 3 ›"]]);
		expect((await listProjects(deps)).projects[1]).toMatchObject({ path: hotel, status: "missing", slots: 3 });
		await a.send(KEY.enter);
		await a.waitFor(`Hotel (88888888) is now at ${moved}; nothing was moved.`, 20_000);
		await b.waitFor("Hotel Inn");
		expect((await listProjects(deps)).projects[1]).toMatchObject({ shown: "Hotel Inn", path: moved, status: "ok", slots: 3, host: "tern" });
		for (const t of [a, b]) { await t.send("q"); expect(await t.exited).toBe(0); }
		expect(acts).toEqual([]); // nothing started, stopped or restarted
	}, 90_000);
});
