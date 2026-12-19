// The terminal views (`roundhouse dashboard`, `roundhouse project [PROJECT]`, apps/tui) driven as a person drives them:
// bin/roundhouse in a real PTY (test/support/pty.js) against a daemon in this process (src/daemon/server.ts serving
// src/views/service.ts) in a temp HOME, its registry, loops and repo reads fakes. What navigation decides is in
// test/apps/tui/state.test.js; here: what only the real process shows (the first key after the first frame, the
// terminal restored on every way out, refusals on the normal screen, no loop action sent by quitting).
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { startDaemon } from "../../src/daemon/server.ts";
import { issueTree } from "../../src/tower/issues.ts";
import { makeViews } from "../../src/views/service.ts";
import { ballastRepo } from "../support/graph-fixture.js";
import { runCommand } from "../../src/runtime/command.ts";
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
	return { env, acts, open, down: () => stop(), replace: async () => { await stop(); stop = await serve("bbbbbbbb-0000-4000-8000-000000000002"); } };
}
const restored = (t) => expect(t.modes()).toEqual({ buffer: "normal", mouse: "none", bracketedPaste: false, cursorHidden: false, cooked: true });
// The focused region's selected row, its first words without the Tree's fold glyph (a focused region's title is marked ▌ too, and isn't a row).
const chosen = (t) => t.screen().split("\n").find((l) => l.includes("▌") && !/▌(Tree|List|Board|Graph|Inspector|Projects|Needs you)/.test(l))?.split("▌")[1]?.replace(/^[\s▾▸◫]+/, "").slice(0, 28).trim() ?? "";

describe("roundhouse dashboard and project in a terminal", () => {
	test("Dashboard → Project → Back keeps the selection; resize, the floor and the keys; q quits and stops nothing", async () => {
		const w = await world(), t = await w.open(["dashboard"], { cols: 120, rows: 32 });
		await t.waitFor("ballast");
		await t.send(KEY.down); // the first key, sent as soon as the first frame shows
		await t.waitFor(() => t.line("ballast").startsWith("│▌ballast"));
		expect(t.line("beta")).toStartWith("│ beta");
		await t.send(KEY.tab);
		await t.waitFor(() => t.line("ballast").startsWith("│▏ballast")); // selected, not focused: Needs you is
		expect(t.screen()).toContain("▌Needs you");
		await t.send(KEY.tab);
		await t.waitFor(() => t.line("ballast").startsWith("│▌ballast"));
		await t.send(KEY.enter);
		await t.waitFor("Window restoration");
		expect(t.screen()).toContain("Project · ballast");
		await t.send(KEY.down);
		await t.waitFor(() => chosen(t) !== "Window restoration");
		const picked = chosen(t);
		await t.send(KEY.tab); // into the inspector: the issue stays selected, unfocused
		await t.waitFor("▌Inspector");
		expect(t.line(picked)).toContain("▏");
		await t.send(KEY.esc); // inspector → list
		await t.waitFor(() => t.line(picked).includes("▌"));
		await t.send(KEY.esc); // Project → Dashboard
		await t.waitFor("Roundhouse · Dashboard");
		expect(t.line("ballast")).toStartWith("│▌ballast");
		await t.resize(90, 30); // narrow: no Slots column, same selection
		await t.waitFor((s) => s.includes("90×30") && !s.includes("Slots"));
		expect(t.line("ballast")).toStartWith("│▌ballast");
		await t.resize(70, 20);
		await t.waitFor("Roundhouse needs at least 80×24 (now 70×20).");
		await t.resize(120, 32);
		await t.waitFor("Slots");
		expect(t.line("ballast")).toStartWith("│▌ballast");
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
		await t.send(KEY.esc);
		await t.waitFor((s) => !s.includes("Inspector"));
		expect(chosen(t)).toBe("Session layout 0/2");
		await t.send(KEY.esc, 300);
		expect(t.screen()).toContain("Project · ballast"); // launched directly: nothing to go back to
		t.kill("SIGTERM");
		expect(await t.exited).toBe(143);
		await t.settle();
		restored(t);
		expect(w.acts).toEqual([]);
	}, 30_000);

	test("banners say what may be stale: a project's failed read, the daemon down, then replaced; the views keep their rows meanwhile", async () => {
		const w = await world(), t = await w.open(["dashboard"], { cols: 100, rows: 30 });
		await t.waitFor("ballast");
		await t.waitFor(() => /twin .*stale/.test(t.line("twin"))); // the first twin's read failed: its row says so
		await t.send(KEY.down);
		await t.send(KEY.down);
		await t.send(KEY.enter);
		await t.waitFor("Stale: can't read twin: kata list failed");
		expect(t.screen()).toContain("Issues not read.");
		await t.send(KEY.esc, 200);
		await t.waitFor("Roundhouse · Dashboard");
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
