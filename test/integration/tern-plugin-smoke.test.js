// What only a real Tern shows of the plugin, in the full check's one Tern (test/integration/tern-harness.js: one `tern daemon`, one
// `tern serve`): the installed copy loads as the one package, with its blocks (loops, project), its tool and its five UI
// entries (dashboard, indicator, overview, project, sidebar; no capabilities) and no problems; the block's pane mounts the
// native dashboard (tern/ui/dashboard) with no grants, fresh and again after the plugin reloads (which leaves one status
// bar indicator and no status-line segment), and draws each page at an ordinary, an intermediate and a narrow width with
// no button outside its region, then seven projects at the approved study's density with a failed start and an offline
// snapshot; closing the pane leaves no mount while the host keeps running; the same package's sidebar
// panel, status bar indicator and overview open or act on the block; and Open Project Beside splits Project panes beside a
// terminal, each its own through a reload. What a page shows and what a control runs are the Luau cases'
// (test/tern/**/*.cases.luau). Its tests run in order and share one window (tests 2 to 4 share the block and its project).
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { board, clickUntil, ctl, data, ends, Missing, mount, nodes, onEnd, owner, pausedCard, plugin, press, project, revivals, run, running, setNav, setProjects, shot, start, stop, test, until } from "./tern-harness.js";
import { BOARD } from "../../src/config/load.ts";
import { issueTree, issueView } from "../../src/tower/issues.ts";
import { planScenario } from "../support/plan-fixtures.js";

beforeAll(start);
afterEach(ends);
afterAll(stop);

// The window's sizes. The dashboard's narrow one is a narrow block; the sidebar's and the overview's are Tern's.
const WIDTHS = { ordinary: ["1280", "800"], narrow: ["860", "800"] };
const DASH = { ordinary: WIDTHS.ordinary, narrow: ["620", "800"] };
const DASH_MID = { ordinary: DASH.ordinary, mid: ["900", "800"], narrow: DASH.narrow }; // the dashboard's page test adds one between
const inside = (r, box) => r[0] >= box[0] - 0.5 && r[1] >= box[1] - 0.5 && r[0] + r[2] <= box[0] + box[2] + 0.5 && r[1] + r[3] <= box[1] + box[3] + 0.5;
// A failure (or a test's end) closes the focused block only when it is a Roundhouse one: never a terminal's pane.
const closeBlock = () => { try { if (ctl("state").focused.label.startsWith("Roundhouse")) ctl("close"); } catch {} };
const why = () => `; the dashboard: ${JSON.stringify(mount())?.slice(0, 3000)}`;
const text = (sel, i = 0) => nodes(sel)[i]?.text ?? "";
// where the dashboard is: the page's label (Add project, Settings, a project's settings), else "Dashboard" for the table
const where = () => (nodes(".rhb-table").length ? "Dashboard" : text(".rhb-page"));
const projectPane = () => ctl("tree", "[data-plugin='roundhouse'][data-ui='project']").nodes[0] ?? null;
// No button outside the dashboard's box at its sides (a page scrolls, so its height is its own): a head row too wide for
// its block once pushed Add project off its right edge, where no click reaches it. And no part of a project row or a
// session's line outside its own box: a title, breadcrumb or latest action that overran it would cover its neighbours.
// It measures once the dashboard is drawn: under load Tern can pause the entry on its Reload card between a page's wait and
// this look, and until presses Reload as for any wait; a dashboard that never draws again is still named.
const overflow = async (name, seen) => {
	try { await until(`the dashboard drawn for ${name}`, () => nodes(".rhd").length > 0, 10_000, { why }); } catch {}
	const b = nodes(".rhd")[0]?.rect;
	if (!b) return seen.push(`${name}: no dashboard drawn`);
	for (const n of nodes("button")) if (n.rect[0] < b[0] - 0.5 || n.rect[0] + n.rect[2] > b[0] + b[2] + 0.5) seen.push(`${name}: ${n.text} at ${n.rect} outside the dashboard ${b}`);
	for (const sel of [".rhb-task", ".rhb-project"]) {
		const parts = nodes(`${sel} *`);
		for (const box of nodes(sel)) for (const p of parts) {
			const overlaps = p.rect[1] < box.rect[1] + box.rect[3] && box.rect[1] < p.rect[1] + p.rect[3] && p.rect[0] < box.rect[0] + box.rect[2] && box.rect[0] < p.rect[0] + p.rect[2];
			if (overlaps && p.rect[0] + p.rect[2] > box.rect[0] + box.rect[2] + 0.5) seen.push(`${name}: "${p.text}" runs past its row's right edge`);
		}
	}
};
const settle = () => ctl("wait", "300");

// One project with a loop running a session, a feed and landings for the charts, finished sessions, and a structured
// question, a proposal and an issue tree waiting in its tracker (the fake kata's file).
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
const world = async (name) => {
	const a = await project(name);
	owner(a, 2);
	board(a, {});
	running(a, { runId: "a1", id: "kid", title: "Split the lexer out", model: "anthropic/claude-sonnet-5-5:high", tab: "999" });
	running(a, { runId: "a2", id: "deep", role: "evaluator", title: "Alpha at work on a title far too long for a narrow row to show whole", tab: "998", start: Date.now() - 4 * 60_000 });
	const finished = (id, role, title, start, end, over) => ({ runId: `${id}r`, id, role, title, model: "openai-codex/gpt-6-astra:high", start: ago(start), end: ago(end), exit: 0, status: "open", labels: [], landed: false, notes: [], omp: { cost: 0.5 },
		handoff: { reported: null, commit: "c".repeat(40), acceptance: { closed: 0, total: 0 } }, ...over });
	a.put("log.jsonl", [
		finished("a7", "evaluator", "Landed docs fix", 90, 75, { status: "closed", landed: true, omp: { cost: 1.25 }, publish: { push: "pushed" } }),
		finished("a9", "generator", "Crashed lexer rewrite", 30, 28, { exit: 1 }),
	].map((e) => JSON.stringify(e)).join("\n") + "\n");
	a.put("feed.jsonl", [...Array.from({ length: 60 }, (_, i) => ({ time: ago(62 - i), level: i % 9 ? "info" : "warn", issue: i % 2 ? "q1" : null, text: `step ${i} of the alpha loop` })),
		{ time: ago(1), level: "info", issue: "q1", text: "q1 landed at 0ec731b3: checked none (no open issue is tied to it) · updated none" }].map((e) => JSON.stringify(e)).join("\n") + "\n");
	for (const [n, min] of [[1, 2], [2, 26 * 60]]) a.put(`published/${String(n).padStart(40, "0")}.json`, { sha: String(n).padStart(40, "0"), branch: `roundhouse/a${n}`, at: ago(min), remote: "origin", push: "pushed" });
	const at = ago(4);
	const question = { decision: "Should the new command be called sync or pull?", options: [{ answer: "sync", consequence: "matches the other tools' verb" }, { answer: "pull", consequence: "matches git's verb" }],
		recommended: "sync", why: "the README already says sync", by: "generator", at };
	const waiting = (id, title, metadata, comments) => ({ short_id: id, title, status: "open", labels: [], created_at: at, metadata: { "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human", ...metadata }, comments });
	writeFileSync(join(a.dir, "fake-kata.json"), JSON.stringify({ issues: {
		q1: waiting("q1", "Name the command", { "work.question": question }, [{ author: "generator", body: "Decision: Should the new command be called **sync** or `pull`?", created_at: at }]),
		p1: waiting("p1", "Fix the check wording", {}, []),
		par: { short_id: "par", title: "Rework the parser and every caller of it across the tool", status: "open", labels: [], priority: 1, created_at: at, updated_at: at, metadata: { "work.status": "triage" }, child_counts: { open: 2, total: 2 } },
		mid: { short_id: "mid", title: "Tokens and spans", status: "open", labels: [], priority: 2, created_at: at, updated_at: at, child_counts: { open: 1, total: 1 }, parent: { short_id: "par", status: "open" }, metadata: { "work.status": "ready" } },
		deep: { short_id: "deep", title: "Alpha at work on a title far too long for a narrow row to show whole", status: "open", labels: [], priority: 2, created_at: at, updated_at: at, child_counts: { open: 0, total: 0 },
			parent: { short_id: "mid", status: "open" }, owner: "evaluator", metadata: { "work.status": "reviewing" } },
		kid: { short_id: "kid", title: "Split the lexer out", status: "open", labels: ["enhancement", "bug"], priority: 2, created_at: at, updated_at: at, child_counts: { open: 0, total: 0 }, parent: { short_id: "par", status: "open" },
			metadata: { "work.status": "ready" }, body: "Move the lexer into **its own module**, with its tests.", comments: [{ author: "generator", body: "Plan: move `lex()` and its helpers.", created_at: at }] },
	} }));
	a.put("proposals/p1.json", { id: "p1", files: ["AGENTS.md"], patch: "diff --git a/AGENTS.md b/AGENTS.md\n--- a/AGENTS.md\n+++ b/AGENTS.md\n@@ -1 +1 @@\n-`bun test` must pass.\n+`bun test` must pass before handoff.\n", commit: "0123456789abcdef", branch: "roundhouse/p1", by: "generator", at });
	return a;
};
let alpha; // tests 2 to 4's project

test("tern plugin install of the package loads roundhouse ready, with its blocks, its tool and its five UI entries, no capabilities and no problems", () => {
	// toMatchObject, not .code: a failure prints tern's stderr too (a lone exit 1 left roundhouse#mdd7 with no cause)
	expect(run(["tern", "plugin", "install", plugin])).toMatchObject({ code: 0 });
	// serve's own session runs the plugin below: a second host half here would supervise the same kv's loops too
	onEnd(() => run(["tern", "plugin", "remove", "roundhouse"]));
	expect(existsSync(join(run(["tern", "plugin", "dir"]).out.trim(), "roundhouse/bin/roundhouse"))).toBe(true);
	const r = run(["tern", "plugin", "list", "--json"]);
	expect(r).toMatchObject({ code: 0 });
	const list = JSON.parse(r.out);
	expect(list.problems).toEqual([]);
	expect(list.plugins.map((p) => p.id)).toEqual(["roundhouse"]);
	const [p] = list.plugins;
	expect(p.status).toBe("ready");
	expect(p.window).toBe(true);
	expect(p.blocks.map((b) => b.id)).toEqual(["loops", "project"]);
	expect(p.ui_entries.map((e) => [e.name, e.capabilities])).toEqual([["dashboard", []], ["indicator", []], ["overview", []], ["project", []], ["sidebar", []]]);
}, 30_000);

// A fresh open (no kept navigation, nothing saved): Roundhouse: Open overview opens the block in a tab of its own; its
// pane mounts the native dashboard, with no grants in the temp config, and draws the project table: alpha running two
// sessions (one three levels deep), alpha-2 (a similar name) stopped with ready issues, beta stopped and idle. At an
// ordinary, an ~830 px and a narrow width it draws the table, a session's details, alpha's Manage menu, its Stop dialog
// (Drain or Stop now), All loops' menu, alpha-2's Start dialog and its Project settings dialog, Add project and Roundhouse
// settings (the user config's keys only), and in the dark theme the table, Project settings and Roundhouse settings, a shot
// each, with no button outside the dashboard and no row's parts past its edge; every fault of every page is named once at
// the end. It stays open (tests 3 and 4 go on from it).
test("the block's pane mounts the native dashboard on a fresh open and draws each page and dialog at an ordinary, an intermediate and a narrow width, no button outside it", async () => {
	alpha = await world("alpha");
	const twin = await project("alpha-2");
	writeFileSync(join(twin.dir, "fake-kata.json"), JSON.stringify({ issues: Object.fromEntries(["t1", "t2", "t3"].map((id) => [id, { short_id: id, title: `Ready ${id}`, status: "open", labels: [],
		priority: 2, created_at: ago(9), updated_at: ago(9), child_counts: { open: 0, total: 0 }, metadata: { "work.status": "ready" } }])) }));
	const idle = await project("beta");
	setProjects(alpha.dir, twin.dir, idle.dir);
	expect(data("kv.json")?.dashboard).toBeUndefined();
	const tabsBefore = ctl("state").tabs.length;
	ctl("plugins", "fixtures");
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await until("the dashboard with the projects and the sessions", () => nodes(".rhb-project").length === 3 && nodes(".rhb-task").some((n) => n.text.includes("Alpha at work")), 30_000, { why });
	// opened in a tab of its own, as that tab's only pane: not split off the pane the command was run in
	const { tabs } = ctl("state");
	expect(tabs.length).toBe(tabsBefore + 1);
	expect(tabs.filter((t) => t.active).map((t) => t.panes)).toEqual([1]);
	expect(mount()).not.toBeNull();
	const dark = ctl("state").theme_dark;
	const seen = [];
	const dialog = () => nodes(".rhb-dialog");
	// a row of the open menu (Tern's own, drawn outside the block's mount), by its label
	const menuItem = (label) => ctl("tree", "[role='menuitem']").nodes.find((n) => n.text.trim().startsWith(label));
	// An act pressing a menu's item: a Reload closes Tern's menu with the entry it paused, so with no item drawn it opens
	// the menu again (opener: its button's selector, unless the menu already says it is open) and waits for the item.
	const fromMenu = (opener, what, label) => () => {
		const item = menuItem(label);
		if (item) return press(item, `the menu's ${label}`);
		if (!nodes(`${opener}[aria-expanded='true']`).length) press(nodes(opener)[0], what);
		throw new Missing(`no ${label} in ${what}`);
	};
	const escape = (what) => clickUntil(() => ctl("key", "Escape"), what, () => dialog().length === 0, 10_000, { why });
	const row = (name) => nodes(".rhb-group").find((g) => g.text.includes(`${name}~`) || g.text.startsWith(name));
	for (const [width, size] of Object.entries(DASH_MID)) {
		const wide = width === "ordinary"; // under 1110 px the global lists go under the table
		const at = (what) => `${width} ${what}`;
		ctl("resize", ...size);
		settle();
		await until(`the table at the ${width} width`, () => where() === "Dashboard" && nodes(".rhb-project").length === 3, 20_000, { why });
		settle();
		await overflow(at("table"), seen);
		const side = nodes(".rhb-side")[0]?.rect, loops = nodes(".rhb-loops")[0]?.rect;
		if (side && loops && (side[0] > loops[0] + loops[2] - 1) !== wide) seen.push(`${width}: the global lists ${wide ? "not beside" : "beside"} the table`);
		if (!nodes(".rhb-inbox").some((n) => n.text.includes("Name the command"))) seen.push(`${width}: no question in Needs you`);
		shot(`dashboard-${width}`);
		// a session's details: no loop control in it
		await clickUntil(() => press(nodes(".rhb-task").find((n) => n.text.includes("Alpha at work")), "the session"), `a session's details at the ${width} width`, () => nodes(".rhb-dialog .rhb-well").length === 1, 10_000, { why });
		settle();
		if (nodes(".rhb-dialog button").some((b) => /Pause|Stop|Restart|Manage/.test(b.text))) seen.push(`${width}: a loop control in a session's details`);
		await overflow(at("session"), seen);
		shot(`dashboard-${width}-session`);
		await escape("Escape closed the details");
		// alpha's Manage menu (Tern's own, anchored below it), then its Stop… (↓ ↓ ↵): Drain or Stop now
		await clickUntil(() => press(nodes(".rhb-manage")[0], "alpha's Manage"), `alpha's menu at the ${width} width`, () => nodes(".rhb-manage[aria-expanded='true']").length === 1, 10_000, { why });
		settle();
		shot(`dashboard-${width}-manage`);
		await clickUntil(fromMenu(".rhb-manage", "alpha's Manage", "Stop…"), `Stop's dialog at the ${width} width`, () => nodes(".rhb-dialog .rhb-choice").length === 2, 10_000, { why });
		settle();
		await overflow(at("stop"), seen);
		shot(`dashboard-${width}-drain`);
		await escape("Escape closed Stop");
		// All loops' menu
		await clickUntil("[data-ui='dashboard'] .rhb-menu-button", `All loops at the ${width} width`, () => nodes(".rhb-menu-button[aria-expanded='true']").length === 1, 10_000, { why });
		settle();
		shot(`dashboard-${width}-all-loops`);
		ctl("key", "Escape");
		await until("All loops closed", () => nodes(".rhb-menu-button[aria-expanded='true']").length === 0, 10_000, { why });
		// alpha-2's Start: its slots and what it would launch
		await clickUntil(() => press(nodes(".rhb-quick")[0], "alpha-2's Start"), `Start's dialog at the ${width} width`, () => nodes(".rhb-dialog .rhd-stepper").length === 1, 10_000, { why });
		await until("its preview", () => !text(".rhb-dialog").includes("Working out"), 30_000, { why });
		settle();
		await overflow(at("start"), seen);
		shot(`dashboard-${width}-start`);
		await escape("Escape closed Start");
		// alpha-2's Project settings (its menu's Project settings…): the dialog with its name, checkout and regular slots
		await clickUntil(fromMenu(".rhb-more", "alpha-2's menu", "Project settings…"), `alpha-2's Project settings at the ${width} width`,
			() => nodes(".rhb-dialog [aria-label='Checkout path']").length === 1, 10_000, { why });
		settle();
		if (!nodes(".rhb-dialog [aria-label='Display name']").length || !nodes(".rhb-dialog button").some((b) => (b.text ?? "").startsWith("More settings"))) seen.push(`${width}: Project settings lacks its name field or More settings`);
		await overflow(at("project settings"), seen);
		shot(`dashboard-${width}-project-settings`);
		await escape("Escape closed Project settings");
		// Add project and Settings: the head's buttons
		await clickUntil("[data-ui='dashboard'] .rhb-head-actions .rhd-button[data-variant='primary']", `Add project at the ${width} width`, () => nodes("[aria-label='Add project']").length > 0 && where().includes("Add project"), 10_000, { why });
		await until("its choices in", () => nodes(".sf-select-v").length === 1 && !nodes(".sf-select-v")[0].text.startsWith("Looking"), 30_000, { why });
		settle();
		await overflow(at("add project"), seen);
		shot(`dashboard-${width}-add`);
		await clickUntil("[data-ui='dashboard'] .rhb-icon-button", `Settings at the ${width} width`, () => nodes(".rhf-row").length > 3 && nodes(".rhf-section").length > 0, 30_000, { why });
		settle();
		// Roundhouse settings: the user config's keys only, no project page and no project-only key
		if (nodes("[aria-label='Settings for']").length || nodes(".rhf-row[aria-label='Check command']").length || nodes(".rhf-row[aria-label='Allowed servers']").length) seen.push(`${width}: Roundhouse settings shows a project's page or key`);
		await overflow(at("settings"), seen);
		shot(`dashboard-${width}-settings`);
		await clickUntil("[data-ui='dashboard'] .rhb-page-bar .rhd-button", "back to the table", () => where() === "Dashboard", 10_000, { why });
	}
	// the table again in the dark theme at each width (last: the preview stays on until the prefs close)
	if (dark) {
		ctl("prefs", "preview", String(dark));
		for (const [width, size] of Object.entries(DASH_MID)) {
			ctl("resize", ...size);
			ctl("wait", "400");
			await overflow(`${width} dark table`, seen);
			shot(`dashboard-${width}-dark`);
			await clickUntil(fromMenu(".rhb-more", "alpha-2's menu", "Project settings…"), `Project settings dark at the ${width} width`,
				() => nodes(".rhb-dialog [aria-label='Checkout path']").length === 1, 10_000, { why });
			settle();
			await overflow(`${width} dark project settings`, seen);
			shot(`dashboard-${width}-dark-project-settings`);
			await escape("Escape closed Project settings");
			await clickUntil("[data-ui='dashboard'] .rhb-icon-button", `Settings dark at the ${width} width`, () => nodes(".rhf-row").length > 3 && nodes(".rhf-section").length > 0, 30_000, { why });
			settle();
			await overflow(`${width} dark settings`, seen);
			shot(`dashboard-${width}-dark-settings`);
			await clickUntil("[data-ui='dashboard'] .rhb-page-bar .rhd-button", "back to the table", () => where() === "Dashboard", 10_000, { why });
		}
		ctl("prefs", "close");
		ctl("resize", ...DASH.ordinary);
		settle();
	}
	// alpha draining: its loop says so and its sessions stay listed
	board(alpha, { draining: true });
	await until("alpha draining", () => nodes(".rhb-loop").some((n) => n.text.includes("Draining")) && nodes(".rhb-task").length === 2, 30_000, { why });
	settle();
	shot("dashboard-draining");
	board(alpha, {});
	// no project listed: the empty state, and its Add project
	setProjects();
	await until("no projects yet", () => text(".rhb-empty").includes("No projects yet"), 30_000, { why });
	settle();
	await overflow("empty", seen);
	shot("dashboard-empty");
	await clickUntil("[data-ui='dashboard'] .rhb-empty .rhd-button", "Add project from the empty state", () => nodes("[aria-label='Add project']").length > 0, 10_000, { why });
	settle();
	shot("dashboard-empty-add");
	await clickUntil("[data-ui='dashboard'] .rhb-page-bar .rhd-button", "back", () => nodes(".rhb-empty").length === 1, 10_000, { why });
	setProjects(alpha.dir, twin.dir, idle.dir);
	await until("the table again", () => nodes(".rhb-project").length === 3, 30_000, { why });
	expect(seen).toEqual([]);
}, 300_000);

// A plugin reload in the temp Tern (serve's session loads the fixtures again): the pane's mount ends and mounts again on
// the same page, with a name typed in Add project back in its field.
test("after the plugin reloads the block's pane mounts the dashboard again on the same page, with a typed draft back", async () => {
	ctl("resize", ...DASH.ordinary);
	await until("the table", () => where() === "Dashboard", 20_000, { why });
	await clickUntil("[data-ui='dashboard'] .rhb-head-actions .rhd-button[data-variant='primary']", "Add project", () => nodes("[aria-label='Name (optional)']").length === 1, 10_000, { why });
	ctl("click", "[data-ui='dashboard'] [aria-label='Name (optional)']");
	ctl("type", "Sync-then-pull");
	settle();
	const tabs = ctl("state").tabs.length;
	ctl("plugins", "fixtures");
	const field = () => nodes("[aria-label='Name (optional)']")[0];
	await until("the pane's mount drawn again on Add project", () => where().includes("Add project") && field(), 30_000, { why });
	await until("the draft back in its field", () => (field()?.value ?? field()?.text ?? "").includes("Sync-then-pull"), 20_000, { why: () => `; the field: ${JSON.stringify(field())}${why()}` });
	expect(ctl("state").tabs.length).toBe(tabs); // the same pane, no new one
	shot("dashboard-reloaded");
	await clickUntil("[data-ui='dashboard'] .rhb-page-bar .rhd-button", "back to the table", () => where() === "Dashboard", 10_000, { why });
	// one indicator in the status bar (the status line's segment is the next test's)
	expect(ctl("tree", "[data-plugin='roundhouse'][data-ui='indicator']").nodes.length).toBe(1);
}, 90_000);

// Closing the pane leaves no mount, and the host (which the pane doesn't own) keeps running: kv's `summary` is set again.
test("closing the block's pane leaves no mount and the host keeps running", async () => {
	onEnd(() => setProjects());
	const wrote = () => data("kv.json")?.summary?.at ?? 0;
	const before = wrote();
	closeBlock();
	await until("no mount left", () => mount() === null, 10_000);
	await until("the summary set again", () => wrote() > before, 20_000);
	expect(existsSync(alpha.state("loop.lock/owner.json"))).toBe(true);
	// The status line's segment for a pane inside the running loop's repo is off while this window's indicator is mounted
	// (the loops would show twice), on after Toggle status bar indicator, and off again with the indicator back.
	ctl("widgets", "classic");
	ctl("type", `"cd ${alpha.dir}"`);
	ctl("key", "Enter");
	await until("the terminal in the project", () => JSON.stringify(ctl("state")).includes(alpha.dir), 10_000);
	const segs = () => ctl("tree", ".wg-status-text").nodes.map((n) => n.text);
	const ind = () => ctl("tree", "[data-plugin='roundhouse'][data-ui='indicator']").nodes.length;
	const why2 = () => `; segments: ${JSON.stringify(segs())}, indicators: ${ind()}`;
	onEnd(() => { if (ind() === 0) ctl("plugins", "run", "plugin.roundhouse.toggle-indicator"); });
	await until("one indicator mounted", () => ind() === 1, 10_000, { why: why2 });
	const base = segs().length;
	ctl("plugins", "run", "plugin.roundhouse.toggle-indicator");
	await until("the segment on with the indicator off", () => ind() === 0 && segs().length > base, 20_000, { why: why2 });
	ctl("plugins", "run", "plugin.roundhouse.toggle-indicator");
	await until("the segment off and the indicator back", () => ind() === 1 && segs().length === base, 20_000, { why: why2 });
}, 60_000);

// The approved study's seven projects (docs/redesign/references/dashboard.png and start-failed.png; main.fixtures.js's desk on
// the fake SDK): roundhouse running 4 slots with two of its three sessions reviewing at one stage, ballast running 3 with a
// three-level hierarchy and a title too long for its line, vig running 2 with one session, brainforge running 2 and idle,
// audit-toolkit paused with 7 ready, atlas stopped with 8 ready, culora stopped after a failed start. Each running session
// reports the tool it runs (its latest action); a question and a proposal wait on you. Returns the dirs, in table order.
const desk = async () => {
	const iss = (id, title, work, over = {}) => ({ short_id: id, title, status: "open", labels: [], priority: 2, created_at: ago(60), updated_at: ago(60), child_counts: { open: 0, total: 0 }, metadata: { "work.status": work }, ...over });
	const under = (id, open) => ({ parent: { short_id: id, status: "open" }, ...(open ? { child_counts: { open, total: open } } : {}) });
	const ready = (n) => Array.from({ length: n }, (_, i) => iss(`t${i + 1}`, `Ready issue ${i + 1}`, "ready"));
	const issues = (r, list) => writeFileSync(join(r.dir, "fake-kata.json"), JSON.stringify({ issues: Object.fromEntries(list.map((i) => [i.short_id, i])) }));
	let tab = 900;
	const busy = (r, runId, id, role, title, min, tool) => {
		r.put(`state-${runId}.json`, { state: "running", since: ago(min), activity: ago(0), tool: { name: tool, since: ago(0) } });
		running(r, { runId, id, role, title, tab: String(tab++), start: Date.now() - min * 60_000, stateFile: r.state(`state-${runId}.json`) });
	};
	const up = async (name, slots, b = {}) => { const r = await project(name); owner(r, slots); board(r, b); return r; };
	const rh = await up("roundhouse", 4);
	issues(rh, [iss("r1", "Repair failing main check", "building", { owner: "generator" }), iss("pb", "Project block", "ready", { child_counts: { open: 1, total: 2 } }),
		iss("r2", "Keep the issue inspector open on refresh", "reviewing", { owner: "evaluator", ...under("pb") }), iss("wr", "Worker recovery", "ready", { child_counts: { open: 1, total: 1 } }),
		iss("r3", "Restore detached workers", "reviewing", { owner: "evaluator", ...under("wr") }), ...ready(6)]);
	busy(rh, "x1", "r1", "generator", "Repair failing main check", 8, "bash");
	busy(rh, "x2", "r2", "evaluator", "Keep the issue inspector open on refresh", 4, "read");
	busy(rh, "x3", "r3", "evaluator", "Restore detached workers", 2, "verify");
	rh.put("feed.jsonl", `${JSON.stringify({ time: ago(2), level: "info", issue: "r0", text: "r0 landed at 0ec731b3 · Index local documents" })}\n`);
	const ba = await up("ballast", 3);
	const at = ago(7);
	issues(ba, [iss("win", "Window restoration", "ready", { child_counts: { open: 1, total: 1 } }), iss("lay", "Session layout", "ready", under("win", 2)),
		iss("b1", "Preserve split positions", "reviewing", { owner: "evaluator", ...under("lay") }),
		iss("b2", "Restore the selected tab and every split's scroll position after a crash on a second display", "building", { owner: "generator", ...under("lay") }),
		iss("rel", "Release preparation", "ready", { child_counts: { open: 1, total: 1 } }), iss("b3", "Publish Homebrew formula", "building", { owner: "generator", ...under("rel") }), ...ready(4),
		{ short_id: "bq", title: "Which shortcut should open project search?", status: "open", labels: [], created_at: at, comments: [{ author: "generator", body: "Decision: ⌘K or ⌘P?", created_at: at }],
			metadata: { "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human", "work.question": { decision: "Which shortcut should open project search?",
				options: [{ answer: "⌘K", consequence: "matches Tern" }, { answer: "⌘P", consequence: "matches editors" }], recommended: "⌘K", why: "Tern's palette is ⌘K", by: "generator", at } } }]);
	busy(ba, "y1", "b1", "evaluator", "Preserve split positions", 4, "read");
	busy(ba, "y2", "b2", "generator", "Restore the selected tab and every split's scroll position after a crash on a second display", 9, "mcp__runpod_list_endpoint_workers");
	busy(ba, "y3", "b3", "generator", "Publish Homebrew formula", 6, "edit");
	const vig = await up("vig", 2);
	issues(vig, [iss("v1", "Refresh the project index", "building", { owner: "generator" })]);
	busy(vig, "z1", "v1", "generator", "Refresh the project index", 3, "bash");
	const bf = await up("brainforge", 2);
	issues(bf, [{ short_id: "f1", title: "Review the new verification instructions", status: "open", labels: [], created_at: at, comments: [],
		metadata: { "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human" } }]);
	bf.put("proposals/f1.json", { id: "f1", files: ["AGENTS.md"], patch: "diff --git a/AGENTS.md b/AGENTS.md\n--- a/AGENTS.md\n+++ b/AGENTS.md\n@@ -1 +1 @@\n-old\n+new\n", commit: "0123456789abcdef", branch: "roundhouse/f1", by: "generator", at });
	const au = await up("audit-toolkit", 2, { paused: true });
	issues(au, ready(7));
	const atlas = await project("atlas");
	issues(atlas, ready(8));
	const cu = await project("culora");
	cu.put("start-error.json", { at: Date.now() - 60_000, error: "The checkout moved: choose the current folder before retrying" });
	return [rh, ba, vig, bf, au, atlas, cu].map((r) => r.dir);
};

// The dashboard at the study's density in a real Tern: the seven projects, every in-flight session's line (two at one
// stage add no column), vig folded by hand, culora's failed start with Retry, audit-toolkit's Resume; at an ordinary, an
// intermediate and a narrow width, light and dark, a shot each (`desk-*.png`), no row's parts past its edge, and each
// session's latest action readable (wider than a few letters, never squeezed to "R…" by a long breadcrumb). Then the
// watcher down: roundhouse tower fails in the package (its outage too) and the running one is killed, so the block keeps
// the last answer as a stale snapshot: the Offline banner with Reconnect (`desk-offline-*.png`), and Reconnect, once tower
// works again, back to live.
test("the dashboard draws seven projects at the study's density, a failed start and a folded row, then an offline snapshot and Reconnect", async () => {
	// light, then dark: a theme previewed and its prefs page closed stays the window's (an earlier test leaves dark on),
	// and a name's look follows the window's appearance, so light goes through Tern's own "light" first; the test puts
	// back the one it found
	const look = (theme) => {
		if (theme === "light") ctl("prefs", "preview", "light");
		ctl("prefs", "preview", String(ctl("state")[`theme_${theme}`]));
		ctl("prefs", "close");
	};
	const before = ctl("state").theme;
	onEnd(() => { closeBlock(); setProjects(); look(before); ctl("resize", ...DASH.ordinary); });
	look("light");
	setProjects(...await desk());
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await until("the seven projects and their sessions", () => where() === "Dashboard" && nodes(".rhb-project").length === 7 && nodes(".rhb-task").length === 7, 30_000, { why });
	const seen = [];
	const group = (name) => nodes(".rhb-group").find((g) => g.text.startsWith(name));
	await clickUntil(() => press(nodes(".rhb-identity").find((n) => n.text.startsWith("vig")), "vig's row"), "vig folded", () => nodes(".rhb-task").length === 6, 10_000, { why });
	if (!/Failed/.test(group("culora")?.text ?? "") || !nodes(".rhb-quick").some((n) => n.text === "Retry")) seen.push("culora: no failed start with Retry");
	if (!nodes(".rhb-quick").some((n) => n.text === "Resume")) seen.push("audit-toolkit: no Resume");
	const latest = (name) => {
		for (const n of nodes(".rhb-latest")) if (n.rect[2] < Math.min(n.text.length, 10) * 5.5) seen.push(`${name}: the latest action "${n.text}" squeezed to ${n.rect[2]} px`);
	};
	const each = async (theme) => {
		for (const [width, size] of Object.entries(DASH_MID)) {
			ctl("resize", ...size);
			ctl("wait", "400");
			const name = `${width}${theme}`;
			if (nodes(".rhb-project").length !== 7) seen.push(`${name}: ${nodes(".rhb-project").length} projects`);
			await overflow(name, seen);
			latest(name);
			shot(`desk-${name}`);
		}
	};
	await each("");
	look("dark");
	await each("-dark");
	// the watcher down: tower fails (the outage it asks for too), so the kept answer is drawn stale
	const towerJs = join(plugin, "src/tower/tower.ts"), original = readFileSync(towerJs, "utf8");
	onEnd(() => writeFileSync(towerJs, original));
	writeFileSync(towerJs, `throw new Error("the smoke test took roundhouse tower down");\n${original}`);
	run(["pkill", "-f", `${dirname(plugin).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/.*bin/roundhouse tower --watch`]);
	const banner = () => nodes(".rhb-callout").find((n) => n.text.startsWith("Offline"));
	await until("the Offline banner", () => banner() && nodes(".rhb-project").length === 7, 30_000, { why });
	for (const theme of ["dark", "light"]) {
		look(theme);
		for (const [width, size] of Object.entries(DASH)) {
			ctl("resize", ...size);
			ctl("wait", "400");
			await overflow(`offline ${width} ${theme}`, seen);
			shot(`desk-offline-${width}-${theme}`);
		}
	}
	writeFileSync(towerJs, original);
	await clickUntil(() => press(nodes(".rhb-callout button")[0], "Reconnect"), "live again", () => !banner() && nodes(".rhb-project").length === 7, 30_000, { why });
	expect(seen).toEqual([]);
}, 180_000);

// A named UI entry (`[ui.<name>]`) in a real Tern, on the test package test/tern/ui-probe (test/tern/ui-probe.cases.luau
// runs it on the fake SDK): it installs with no problems, its entry's styles scoped to its mounts, and in serve its
// window entry mounts the entry, a click on its button updates it in place, Hide unmounts it and Escape dismisses it.
test("a named UI entry installs, mounts, updates on its event, unmounts and dismisses in a real Tern", async () => {
	expect(run(["tern", "plugin", "install", join(plugin, "test/tern/ui-probe")])).toMatchObject({ code: 0 });
	onEnd(() => run(["tern", "plugin", "remove", "ui-probe"]));
	const list = JSON.parse(run(["tern", "plugin", "list", "--json"]).out);
	expect(list.problems).toEqual([]);
	const p = list.plugins.find((x) => x.id === "ui-probe");
	expect([p.status, p.window, p.blocks]).toEqual(["ready", true, []]);
	expect(p.ui_entries.map((e) => [e.name, e.capabilities])).toEqual([["probe", []]]);
	expect(p.ui_entries[0].styles).toContain('@scope (.plugin-mount[data-plugin="ui-probe"][data-ui="probe"])');
	ctl("plugins", "fixtures");
	onEnd(() => ctl("plugins", "run", "plugin.ui-probe.hide"));
	const probe = () => ctl("tree", "[data-plugin='ui-probe'][data-ui='probe']").nodes[0]?.text ?? null;
	const command = (id) => ctl("plugins", "run", `plugin.ui-probe.${id}`);
	command("show");
	await until("the probe mounted at count 0", () => probe() === "count 0Bump", 10_000);
	ctl("click", "[data-ui='probe'] button");
	await until("Bump updated its count", () => probe() === "count 1Bump", 10_000);
	shot("ui-probe");
	command("hide");
	await until("Hide unmounted it", () => probe() === null, 10_000);
	command("show");
	await until("Show mounted it again at the kept count", () => probe() === "count 1Bump", 10_000);
	ctl("key", "Escape");
	await until("Escape dismissed it", () => probe() === null, 10_000);
	command("show");
	await until("closed started the count again", () => probe() === "count 0Bump", 10_000);
}, 60_000);

// One project with a loop running a session and a question waiting on you, for the sidebar's and the status bar's tests.
const small = async (name, id, title, issue, issueTitle) => {
	const a = await project(name);
	owner(a, 2);
	board(a, {});
	running(a, { runId: id, id, title, tab: "999" });
	const at = new Date().toISOString();
	writeFileSync(join(a.dir, "fake-kata.json"), JSON.stringify({ issues: { [issue]: { short_id: issue, title: issueTitle, status: "open", labels: [], created_at: at,
		metadata: { "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human" }, comments: [{ author: "generator", body: "Decision: left or right?", created_at: at }] } } }));
	setProjects(a.dir);
	onEnd(() => { closeBlock(); setProjects(); ctl("resize", ...WIDTHS.ordinary); });
	return a;
};
// The sidebar's slot shows only with vertical tabs. Under the check's load the toggle can come undone (the sidebar then
// never draws, nothing fails and toggling the sidebar again doesn't bring it back), so a wait on the sidebar calls this
// again; the test's end puts back the horizontal tabs it started from.
let tabsRestored = true;
const verticalTabs = () => {
	if (ctl("state").tab_orientation === "vertical") return;
	ctl("plugins", "run", "toggle_tab_orientation");
	if (tabsRestored) {
		tabsRestored = false;
		onEnd(() => { tabsRestored = true; if (ctl("state").tab_orientation === "vertical") ctl("plugins", "run", "toggle_tab_orientation"); });
	}
};
const install = () => {
	expect(run(["tern", "plugin", "install", plugin])).toMatchObject({ code: 0 });
	onEnd(() => run(["tern", "plugin", "remove", "roundhouse"]));
	const list = JSON.parse(run(["tern", "plugin", "list", "--json"]).out);
	expect(list.problems).toEqual([]);
	return list.plugins.find((x) => x.id === "roundhouse");
};

// The sidebar (the `sidebar` entry of the one package; test/tern/ui/sidebar/sidebar.cases.luau runs it on the fake SDK) in a real
// Tern, beside the host half that sets the summary it draws, with side tabs: Toggle sidebar mounts it with the running
// session and the question waiting on you, a new tab leaves it there, its rows sit whole inside it (a title too long for
// it cut) at an ordinary and a narrow window width (a shot each), a click on the question opens the block on Needs you
// with the question selected, and Toggle sidebar unmounts it.
test("the sidebar mounts in Tern's sidebar with roundhouse's summary, stays across a tab change, draws whole at an ordinary and a narrow width and opens the block on an item", async () => {
	const p = install();
	expect([p.status, p.window]).toEqual(["ready", true]);
	await small("sidealpha", "s1", "Sidebar at work on a title far too long for the sidebar to show whole", "sq", "Name the sidebar");
	ctl("plugins", "fixtures");
	verticalTabs();
	const sidebar = () => ctl("tree", "[data-plugin='roundhouse'][data-ui='sidebar']").nodes[0] ?? null;
	const command = (id) => ctl("plugins", "run", `plugin.roundhouse.${id}`);
	command("toggle");
	onEnd(() => { if (sidebar()) command("toggle"); });
	// A busy machine can make the sidebar's mount or first update overrun its 50 ms: Tern then fails the mount and drops
	// it (no Reload card), and the window leaves it off until the next toggle, by design. A person toggles it off and on
	// again, so the wait does, after 3 s without it, after putting the side tabs back if they went; a sidebar that really
	// can't mount fails every time and still times out.
	let shown = Date.now(), retoggled = 0;
	let drew = null; // the last sidebar drawn: the one at the deadline can be the gap a Reload leaves
	await until("the sidebar mounted with the session and the question", () => {
		const s = sidebar();
		if (s) { shown = Date.now(); drew = s.text; }
		else if (Date.now() - shown > 3_000) { verticalTabs(); command("toggle"); command("toggle"); retoggled++; shown = Date.now(); }
		const t = s?.text ?? "";
		return t.includes("Sidebar at work") && t.includes("Name the sidebar");
	}, 20_000, { why: () => `; the sidebar: ${JSON.stringify(sidebar())}; the last one drawn: ${JSON.stringify(drew)}; toggled off and on again ${retoggled} times; tabs ${ctl("state").tab_orientation}` });
	const tabs = ctl("state").tabs.length;
	ctl("plugins", "run", "new_tab");
	await until("a new tab", () => ctl("state").tabs.length === tabs + 1, 5_000);
	expect(sidebar().text).toContain("Sidebar at work");
	const seen = [];
	for (const [width, size] of Object.entries(WIDTHS)) {
		ctl("resize", ...size);
		settle();
		const box = sidebar(), rows = ctl("tree", "[data-ui='sidebar'] .rhs-go").nodes;
		if (rows.length < 2) seen.push(`${width}: ${rows.length} rows`);
		for (const b of [...rows, ...ctl("tree", "[data-ui='sidebar'] .rhs-line > *").nodes]) if (!inside(b.rect, box.rect)) seen.push(`${width}: ${b.text} at ${b.rect} outside the sidebar ${box.rect}`);
		// line 1 is the status icon and the title, which takes the rest of the width: readable, not squeezed out by a badge and id
		const titles = ctl("tree", "[data-ui='sidebar'] .rhs-line > .rhs-label").nodes, icons = ctl("tree", "[data-ui='sidebar'] .rhs-line > .rhs-ico").nodes;
		if (titles.length !== rows.length || icons.length !== rows.length) seen.push(`${width}: ${titles.length} titles and ${icons.length} icons for ${rows.length} rows`);
		for (const t of titles) if (t.rect[2] < 100) seen.push(`${width}: the title ${t.text} is only ${t.rect[2]} px wide`);
		for (const i of icons) if (i.rect[2] < 6) seen.push(`${width}: an icon ${i.rect[2]} px wide`);
		shot(`sidebar-${width}`);
	}
	expect(seen).toEqual([]);
	ctl("click", "[data-ui='sidebar'] .rhs-section:first-child .rhs-go");
	// a request opens in a Project block, on Needs you with it selected (the Dashboard isn't where requests are answered)
	await until("a Project block opened on the question", () => (projectPane()?.text ?? "").includes("left or right?"), 30_000, { retry: true, why: () => `; the Project pane: ${JSON.stringify(projectPane())?.slice(0, 2000)}; state: ${JSON.stringify(ctl("state")).slice(0, 4000)}` });
	onEnd(() => { try { if (ctl("state").focused.label.startsWith("Roundhouse")) ctl("close"); } catch {} });
	command("toggle");
	await until("Toggle sidebar unmounted it", () => sidebar() === null, 10_000);
}, 90_000);

// The status bar indicator and its overview (the `indicator` entry in statusbar.widget and `overview` in
// statusbar.popover; test/tern/ui/sidebar/sidebar.cases.luau runs them on the fake SDK) in a real Tern: the indicator shows the
// running loop's busy/slots and the question waiting on you, a click opens the overview with its rows and each project's
// Pause and Stop whole inside the window at an ordinary and a narrow width (a shot each), Escape and a click outside
// dismiss it, and Stop in it opens the block on its own Stop strip (nothing stops).
test("the status bar indicator shows the loops, opens an overview that draws whole at an ordinary and a narrow width, dismisses on Escape and outside, and opens the block's Stop strip", async () => {
	install();
	const a = await small("baralpha", "b1", "Bar at work on a title far too long for the overview to show whole", "bq", "Name the bar");
	ctl("plugins", "fixtures");
	const pop = (ui) => ctl("tree", `[data-plugin='roundhouse'][data-ui='${ui}']`).nodes[0] ?? null;
	await until("the indicator shows the running loop and the question", () => pop("indicator")?.text === "1/21", 20_000, { why: () => `; the indicator: ${JSON.stringify(pop("indicator"))}` });
	expect(pop("overview")).toBeNull(); // merely having the indicator opens nothing
	const seen = [];
	for (const [width, size] of Object.entries(WIDTHS)) {
		ctl("resize", ...size);
		settle();
		ctl("click", "[data-ui='indicator'] .rhs-ind");
		await until(`the overview opened at the ${width} width`, () => (pop("overview")?.text ?? "").includes("Name the bar"), 10_000, { why: () => `; the overview: ${JSON.stringify(pop("overview"))}` });
		const box = pop("overview"), view = [0, 0, Number(size[0]), Number(size[1])];
		if (!inside(box.rect, view)) seen.push(`${width}: the overview at ${box.rect} outside the window ${view}`);
		const rows = ctl("tree", "[data-ui='overview'] .rhs-go").nodes, buttons = ctl("tree", "[data-ui='overview'] .rhs-ctl").nodes;
		if (rows.length < 3) seen.push(`${width}: ${rows.length} rows`);
		if (buttons.map((b) => b.text).join() !== "Pause,Stop") seen.push(`${width}: controls ${buttons.map((b) => b.text)}`);
		for (const b of [...rows, ...buttons, ...ctl("tree", "[data-ui='overview'] .rhs-line > *").nodes]) if (!inside(b.rect, box.rect)) seen.push(`${width}: ${b.text} at ${b.rect} outside the overview ${box.rect}`);
		shot(`statusbar-${width}`);
		ctl("a11y", "focus", ".rhs-go"); // Tern dismisses a popover on Escape while focus is in it (a mount doesn't take it)
		ctl("key", "Escape");
		await until(`Escape dismissed the overview at the ${width} width`, () => pop("overview") === null, 10_000);
		await until("focus went back to the terminal", () => String(ctl("state").focused_element).startsWith("textarea"), 5_000);
	}
	expect(seen).toEqual([]);
	ctl("resize", ...WIDTHS.ordinary);
	settle();
	ctl("click", "[data-ui='indicator'] .rhs-ind");
	await until("the overview opened again", () => pop("overview") !== null, 10_000);
	ctl("click", "900", "300");
	await until("a click outside dismissed it", () => pop("overview") === null, 10_000);
	ctl("click", "[data-ui='indicator'] .rhs-ind");
	await until("the overview opened once more", () => pop("overview") !== null, 10_000);
	ctl("click", "[data-ui='overview'] .rhs-section:last-child .rhs-ctl:last-child");
	await until("Stop opened the block's own dialog", () => nodes(".rhb-dialog .rhb-choice").length >= 1, 30_000, { retry: true, why });
	expect(pop("overview")).toBeNull();
	settle();
	shot("statusbar-stop");
	ctl("click", "[data-ui='dashboard'] .rhb-dialog .rhb-actions .rhd-button"); // Cancel: nothing stops
	await until("the dialog gone", () => nodes(".rhb-dialog").length === 0, 5_000);
	expect(existsSync(a.state("loop.lock/owner.json"))).toBe(true); // the loop's still there
}, 120_000);

// The block taking the entry points (tern/host/dashboard.luau's window actions; test/tern/ui/dashboard/entry-points.cases.luau and
// test/tern/ui/dashboard/restore.cases.luau run them on the fake SDK) in a real Tern, through the packaged copies: at an ordinary and a
// narrow width, roundhouse's palette commands (Open overview, Stop all, Settings, Add project…, Find…, Go to project) and the
// sidebar's press on a running session open the block on their target; Stop all's dialog draws whole (a shot each,
// `routes-*.png`); a name typed in Add project comes back when the pane closes and the block opens again; then the table
// in the dark theme.
test("the block takes the entry points: roundhouse's palette and the sidebar open it on their target, its dialogs draw whole, and a draft comes back", async () => {
	install();
	const a = await small("routealpha", "r1", "Route the entry points", "rq", "Pick a route");
	ctl("plugins", "fixtures");
	verticalTabs();
	const command = (id) => ctl("plugins", "run", `plugin.roundhouse.${id}`);
	const closed = () => until("the block closed", () => mount() === null, 10_000);
	const seen = [];
	for (const [width, size] of Object.entries(DASH)) {
		ctl("resize", ...size);
		settle();
		const whole = (sel, what) => {
			const b = nodes(".rhd")[0].rect;
			for (const n of nodes(sel)) if (!inside(n.rect, b)) seen.push(`${width} ${what}: ${n.text} at ${n.rect} outside the dashboard ${b}`);
		};
		command("loops");
		await until(`Open overview opened the block at the ${width} width`, () => mount() && where() === "Dashboard" && nodes(".rhb-project").length === 1, 30_000, { why });
		command("stop-all");
		await until(`Stop all's dialog at the ${width} width`, () => nodes(".rhb-dialog .rhb-choice").length === 2, 10_000, { why });
		settle();
		whole(".rhb-dialog .rhd-button, .rhb-dialog .rhb-choice", "Stop all");
		shot(`routes-${width}-stop-all`);
		await clickUntil("[data-ui='dashboard'] .rhb-dialog .rhb-actions .rhd-button", "Cancel closed it", () => nodes(".rhb-dialog").length === 0, 10_000);
		expect(existsSync(a.state("loop.lock/owner.json"))).toBe(true); // nothing stopped
		command("settings");
		await until(`Settings at the ${width} width`, () => where().includes("Roundhouse settings"), 10_000, { why });
		command("add");
		await until(`Add project at the ${width} width`, () => where().includes("Add project") && nodes("[aria-label='Add project']").length > 0, 10_000, { why });
		// Find…: a project row shows it on the table
		command("find");
		ctl("type", "routealpha");
		ctl("wait", "300");
		ctl("key", "Enter");
		await until(`Find showed the project's row at the ${width} width`, () => where() === "Dashboard" && nodes(".rhb-project").some((n) => n.text.includes("routealpha")), 20_000, { why });
		closeBlock();
		await closed();
		// the sidebar's press on the running session: the block with its details open
		ctl("plugins", "run", "plugin.roundhouse.toggle");
		await until("the sidebar", () => { verticalTabs(); return ctl("tree", "[data-ui='sidebar'] .rhs-go").nodes.some((n) => n.text.includes("Route the entry points")); }, 20_000);
		await clickUntil(() => press(ctl("tree", "[data-ui='sidebar'] .rhs-go").nodes.find((n) => n.text.includes("Route the entry points")), "the sidebar's row"),
			`the session's details at the ${width} width`, () => mount() && text(".rhb-dialog").includes("Route the entry points"), 30_000, { why });
		settle();
		whole(".rhb-dialog .rhd-button", "session");
		shot(`routes-${width}-session`);
		closeBlock();
		await closed();
		ctl("plugins", "run", "plugin.roundhouse.toggle");
	}
	// Go to project: the focused terminal pane's directory, a listed project's: its row on the table
	ctl("resize", ...DASH.ordinary);
	settle();
	ctl("type", `"cd ${a.dir}"`);
	ctl("key", "Enter");
	await until("the terminal in the project", () => JSON.stringify(ctl("state")).includes(a.dir), 10_000);
	command("open-project");
	await until("Go to project showed its row", () => mount() && nodes(".rhb-project").some((n) => n.text.includes("routealpha")), 20_000, { why });
	// a name typed in Add project, back when the pane closes and the block opens again; then the table in the dark theme
	command("add");
	await until("Add project", () => nodes("[aria-label='Name (optional)']").length === 1, 10_000, { why });
	const field = () => nodes("[aria-label='Name (optional)']")[0];
	// Type again while the field doesn't hold the name: an earlier test's draft can keep it, and a press and its keys can
	// land before the field has focus, and then type nowhere.
	let typed = 0;
	await until("the name typed", () => {
		if ((field()?.value ?? field()?.text ?? "").includes("Left-then-right")) return true;
		if (field() && Date.now() - typed > 2000) {
			press(field(), "the name field");
			ctl("type", "Left-then-right");
			typed = Date.now();
		}
		return false;
	}, 10_000, { why: () => `; the field: ${JSON.stringify(field())}${why()}` });
	settle();
	closeBlock();
	await closed();
	command("loops");
	await clickUntil("[data-ui='dashboard'] .rhb-head-actions .rhd-button[data-variant='primary']", "Add project again", () => nodes("[aria-label='Name (optional)']").length === 1, 10_000, { why });
	await until("the draft back in its field", () => (field()?.value ?? field()?.text ?? "").includes("Left-then-right"), 30_000, { why: () => `; the field: ${JSON.stringify(field())}${why()}` });
	await clickUntil("[data-ui='dashboard'] .rhb-page-bar .rhd-button", "back to the table", () => where() === "Dashboard", 10_000, { why });
	const dark = ctl("state").theme_dark;
	if (dark) {
		ctl("prefs", "preview", String(dark));
		ctl("wait", "400");
		shot("routes-ordinary-dark");
		ctl("prefs", "close");
	}
	expect(seen).toEqual([]);
}, 300_000);

// Roundhouse: Open Project Beside (tern/window/main.luau; test/tern/window/project-beside.cases.luau and
// test/tern/ui/project/project.cases.luau run it and the Project block on the fake SDK) in a real Tern, through the packaged
// copy: from a terminal in a listed project whose loop is stopped, it splits a Project pane beside the terminal in the same
// tab (the terminal stays, focused), which draws the project's issue tree from its tracker, then the selected issue's sheet
// (its narrow layout: the sheet in the list's place, with Back), at an ordinary and a narrow window width and in the
// dark theme (a shot each, `project-*.png`), with no button outside the pane. At each width an issue with a plan (the docs'
// example mid-revision) opens its failed Criterion and its delegated Task in place (`project-*-plan.png`), with each kind's
// count, and Back finds no Criterion or Task among the list's rows or counted as a child. A second Project pane on the same checkout
// keeps its own filter while the first keeps a typed draft, both back after the plugin reloads; Open overview still opens
// the dashboard in a tab of its own.
test("Open Project Beside splits Project panes beside a terminal on a stopped project's issues, each its own through a reload, and the dashboard still opens in a tab of its own", async () => {
	install();
	const a = await project("kiteproj");
	const { w: plan } = await planScenario({ upTo: "delegated" });
	const at = new Date().toISOString();
	const issue = (id, title, extra = {}) => ({ short_id: id, title, status: "open", labels: [], priority: 2, created_at: at, updated_at: at, child_counts: { open: 0, total: 0 },
		metadata: { "work.status": "ready" }, comments: [], ...extra });
	writeFileSync(join(a.dir, "fake-kata.json"), JSON.stringify({ issues: {
		e1: issue("e1", "Restore windows after a crash", { priority: 1, child_counts: { open: 2, total: 2 } }),
		k1: issue("k1", "Reopen each window exactly once", { parent: { short_id: "e1", status: "open" }, body: "Reopen each project window exactly once." }),
		k2: issue("k2", "Keep the split positions of every pane across a restart, including the ones in background tabs", { parent: { short_id: "e1", status: "open" } }),
		k3: issue("k3", "Publish the Homebrew formula", { priority: 3, metadata: { "work.status": "triage" } }),
		// the docs' example mid-revision: c2 failed in round 1, Atomic redemption delegated (test/support/plan-fixtures.js)
		...Object.fromEntries(Object.values(plan.issues).map((i) => [i.short_id, issue(i.short_id, i.title, { ...i, priority: 2, parent: i.parent ? { short_id: i.parent, status: "open" } : undefined,
			metadata: i.short_id === "a1" ? { ...i.metadata, "work.status": "ready" } : i.metadata, child_counts: i.short_id === "a1" ? { open: 3, total: 7 } : { open: 0, total: 0 } })])),
	} }));
	setProjects(a.dir);
	ctl("plugins", "fixtures");
	const PSEL = "[data-plugin='roundhouse'][data-ui='project']";
	// the Project mounts, left to right, and what's under each that has a size
	const panes = () => ctl("tree", PSEL).nodes.filter((n) => n.rect[2] > 0).sort((x, y) => x.rect[0] - y.rect[0]);
	const under = (sel) => ctl("tree", `${PSEL} ${sel}`).nodes.filter((n) => n.rect[2] > 0 && n.rect[3] > 0);
	const inPane = (pane, sel) => under(sel).filter((n) => n.rect[0] >= pane.rect[0] - 0.5 && n.rect[0] < pane.rect[0] + pane.rect[2]);
	const pwhy = () => `; the Project panes: ${JSON.stringify(ctl("tree", PSEL).nodes).slice(0, 3000)}; the window: ${JSON.stringify(ctl("state")).slice(0, 2000)}`;
	// Closes every Project pane (a failure leaves none for the next test either). serve's `close` of a split pane times out
	// though the pane goes (its app clock stands still while ctl waits), so the panes' own count says when it's done.
	const onlyProjects = () => {
		for (let i = 0; i < 3 && panes().length; i++) {
			press(panes()[0]);
			try { ctl("close"); } catch {}
		}
	};
	onEnd(() => { onlyProjects(); setProjects(); ctl("resize", ...WIDTHS.ordinary); });
	const seen = [];
	const whole = (what) => {
		for (const p of panes()) for (const n of inPane(p, "button")) if (!inside(n.rect, p.rect)) seen.push(`${what}: ${n.text} at ${n.rect} outside its pane ${p.rect}`);
	};
	ctl("resize", ...WIDTHS.ordinary);
	settle();
	ctl("type", `"cd ${a.dir}"`);
	ctl("key", "Enter");
	// the terminal itself in the project, focused: the pane the command reads, and the one that must keep focus
	await until("the focused terminal in the project", () => ctl("state").focused?.cwd === a.dir, 10_000);
	// the command matches the directory to kv `tower`'s places, which the host writes once its watcher answers
	await until("the project in kv tower's places", () => (data("kv.json")?.tower?.places ?? []).some((p) => p.dir === a.dir), 30_000);
	const before = ctl("state");
	const terminal = before.focused;
	const panesIn = (s) => s.tabs.find((t) => t.active).panes;
	const tree = () => under(".rhp-row").some((n) => n.text.includes("Reopen each window"));
	ctl("plugins", "run", "plugin.roundhouse.project-beside");
	// The split and the Project's first mount leave the terminal focused (the conversation stays there). Checked by pane,
	// before the wait below can press a paused mount's Reload: that click focuses the Project pane, as anyone's would.
	await until("the Project pane mounted, or paused for a Reload", () => tree() || pausedCard(), 30_000, { revive: false, why: pwhy });
	expect(ctl("state").focused.id).toBe(terminal.id);
	const reloads = revivals();
	await until("a Project pane with the project's tree", tree, 30_000, { why: pwhy });
	const after = ctl("state");
	expect(after.tabs.length).toBe(before.tabs.length); // beside the terminal, not a tab of its own
	expect(panesIn(after)).toBe(panesIn(before) + 1);
	if (revivals() === reloads) expect(after.focused.id).toBe(terminal.id); // the terminal kept focus through the mount
	expect(under(".rhp-name")[0].text).toBe("kiteproj");
	expect(under(".rhp-loop")[0].text).toContain("Stopped");
	for (const [width, size] of Object.entries(WIDTHS)) {
		ctl("resize", ...size);
		settle();
		// a sheet the wider pane left open takes the narrow list's place: Back first
		if (under(".rhp-back").length) await clickUntil(() => press(under(".rhp-back")[0]), "Back to the list", () => under(".rhp-row").length >= 4, 10_000, { why: pwhy });
		whole(`${width} list`);
		shot(`project-${width}-list`);
		// the press opens the sheet; its detail is read after it: a second press while it reads would land in the sheet. The
		// description is looked for in its own node: a node's text in the tree is cut, and the sheet leads with the queue's note
		await clickUntil(() => press(under(".rhp-row").find((n) => n.text.includes("Reopen each window"))), `k1's sheet at the ${width} width`,
			() => under(".rhp-sheet").length > 0, 30_000, { why: pwhy });
		await until(`k1's detail at the ${width} width`, () => under(".rhp-sheet .rhq-text").some((n) => n.text.includes("Reopen each project window exactly once.")), 30_000, { why: pwhy });
		settle();
		whole(`${width} sheet`);
		// narrow, the sheet takes the list's place under Back; wide, it sits beside the list
		const narrow = panes()[0].rect[2] < 600;
		if (under(".rhp-back").length !== (narrow ? 1 : 0)) seen.push(`${width}: Back ${narrow ? "missing over the sheet in a narrow pane" : "shown beside the list"}`);
		shot(`project-${width}-sheet`);
		if (narrow) await clickUntil(() => press(under(".rhp-back")[0]), "Back to the list", () => under(".rhp-row").length >= 4, 10_000, { why: pwhy });
		// a1's checklists: its failed Criterion and its delegated Task open in place, then Back to the list, where neither
		// they nor any other Criterion or Task is a row and a1 counts no child
		await clickUntil(() => press(under(".rhp-row").find((n) => n.text.includes("Support passwordless login"))), `a1's inspector at the ${width} width`,
			() => under(".rhq-attempt-head").some((n) => n.text.includes("A previously redeemed link")), 30_000, { why: pwhy });
		const heads = () => under(".rhq-h").map((n) => n.text.replace(/\s+/g, ""));
		for (const want of ["Criteria1/2", "Generatortasks3/4", "Evaluatortasks1/1"]) if (!heads().includes(want)) seen.push(`${width}: no "${want}" heading in ${JSON.stringify(heads())}`);
		if (heads().some((h) => h.startsWith("Children"))) seen.push(`${width}: a1 lists its Criteria or Tasks as children`);
		// a row's head by title, scrolled into the pane first: the pointer over the inspector, the wheel turned until it shows
		const opened = (title) => {
			for (let i = 0; i < 10; i++) {
				const n = under(".rhq-attempt-head").find((x) => x.text.includes(title)), p = panes()[0]?.rect, q = under(".rhq")[0]?.rect;
				if (!n || !p || !q || n.rect[1] + n.rect[3] <= p[1] + p[3]) return n;
				ctl("move", String(q[0] + q[2] / 2), String(p[1] + p[3] / 2));
				ctl("wheel", "0", "150");
				settle();
			}
			return null;
		};
		// the inspector scrolls, so a long one only keeps every button within its pane's sides
		const sides = (what) => {
			for (const p of panes()) for (const n of inPane(p, "button")) if (n.rect[0] + n.rect[2] > p.rect[0] + p.rect[2] + 0.5) seen.push(`${what}: ${n.text} at ${n.rect} past its pane's side ${p.rect}`);
		};
		await clickUntil(() => press(opened("A previously redeemed link")), "c2's findings", () => under(".rhq-attempt-body").some((n) => n.text.includes("two sessions redeemed one link")), 10_000, { why: pwhy });
		settle();
		sides(`${width} criterion`);
		shot(`project-${width}-criterion`);
		await clickUntil(() => press(opened("Atomic redemption")), "the delegated Task", () => under(".rhq-attempt-body").some((n) => n.text.includes("delegate-2")), 10_000, { why: pwhy });
		settle();
		sides(`${width} task`);
		shot(`project-${width}-task`);
		// folded again (the pane remembers an opened row), then back to the list
		await clickUntil(() => press(opened("Atomic redemption")), "the Task folded", () => !under(".rhq-attempt-body").some((n) => n.text.includes("delegate-2")), 10_000, { why: pwhy });
		await clickUntil(() => press(opened("A previously redeemed link")), "c2 folded", () => !under(".rhq-attempt-body").some((n) => n.text.includes("two sessions")), 10_000, { why: pwhy });
		// Escape from the folded row (its focus) returns to the list at either width, as Back does
		await clickUntil(() => ctl("key", "Escape"), "Escape to the list from a1", () => under(".rhq").length === 0 && under(".rhp-row").length >= 4, 10_000, { why: pwhy });
		const rows = under(".rhp-row");
		for (const step of ["A valid link signs", "A previously redeemed link", "Store tokens", "Atomic redemption", "Reproduce reuse"]) if (rows.some((n) => n.text.includes(step))) seen.push(`${width}: "${step}" listed as a row`);
		if (rows.filter((n) => n.text.includes("Support passwordless login")).length !== 1) seen.push(`${width}: a1 isn't one row`);
		if (under(".rhp-row .rhp-pill").some((n) => rows.find((r) => r.text.includes("Support passwordless login") && inside(n.rect, r.rect)))) seen.push(`${width}: a1 counts its Criteria or Tasks as children`);
	}
	// the dark theme, the list at both widths
	const dark = ctl("state").theme_dark;
	if (dark) {
		ctl("prefs", "preview", String(dark));
		for (const [width, size] of Object.entries(WIDTHS)) {
			ctl("resize", ...size);
			ctl("wait", "400");
			shot(`project-${width}-list-dark`);
		}
		ctl("prefs", "close");
		ctl("wait", "400");
	}
	ctl("resize", ...WIDTHS.ordinary);
	settle();
	// a second Project pane on the same checkout, split off the terminal again (a click gives it focus back): the first
	// (now right) keeps a draft under k1, the second a filter
	ctl("click", "100", "300");
	ctl("plugins", "run", "plugin.roundhouse.project-beside");
	await until("two Project panes", () => panes().length === 2 && panes().every((p) => inPane(p, ".rhp-row").length >= 4), 30_000, { why: pwhy });
	const [B, A] = panes();
	await clickUntil(() => press(inPane(A, ".rhp-row").find((n) => n.text.includes("Reopen each window"))), "k1's inspector in the first pane",
		() => inPane(panes()[1], ".rhq-tab").length === 3, 30_000, { why: pwhy });
	await clickUntil(() => press(inPane(panes()[1], ".rhq-tab").find((n) => n.text.includes("Comments"))), "its Comments in the first pane",
		() => inPane(panes()[1], ".rhq-compose textarea").length === 1, 30_000, { why: pwhy });
	press(inPane(panes()[1], ".rhq-compose textarea")[0]);
	ctl("type", '"Draft in A"');
	press(inPane(B, ".rhp-search")[0]);
	ctl("type", "split");
	settle();
	await until("the second pane filtered, the first holding the draft", () => inPane(panes()[0], ".rhp-row").length === 2
		&& (inPane(panes()[1], ".rhq-compose textarea")[0]?.value ?? inPane(panes()[1], ".rhq-compose textarea")[0]?.text ?? "").includes("Draft in A"), 10_000, { why: pwhy });
	shot("project-two");
	ctl("plugins", "fixtures"); // the plugin reloads: each pane mounts again from its own save
	const value = (n) => n?.value ?? n?.text ?? "";
	await until("both panes back, each with its own state", () => {
		const [b, f] = panes();
		return b && f && value(inPane(b, ".rhp-search")[0]) === "split" && inPane(b, ".rhp-row").length === 2
			&& value(inPane(f, ".rhq-compose textarea")[0]).includes("Draft in A") && value(inPane(f, ".rhp-search")[0]) === "";
	}, 30_000, { why: pwhy });
	shot("project-two-reloaded");
	// the dashboard still opens in a tab of its own
	const tabs = ctl("state").tabs.length;
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await until("the dashboard", () => mount() !== null, 30_000);
	expect(ctl("state").tabs.length).toBe(tabs + 1);
	expect(panesIn(ctl("state"))).toBe(1);
	closeBlock();
	await until("the dashboard closed", () => mount() === null, 10_000);
	// closing the Project panes leaves no mount
	onlyProjects();
	await until("no Project mount left", () => ctl("tree", PSEL).nodes.length === 0, 10_000, { why: pwhy });
	expect(seen).toEqual([]);
}, 300_000);

// The Project block's issue browser (tern/ui/project/browser.luau and view.luau; test/tern/ui/project/project.cases.luau
// runs what it decides on the fake SDK) in a real Tern, on a project like the design's (docs/redesign/references): three
// epics, one with a nested parent, an issue that needs you, urgent ones, a 300-character title, closed issues (Done and
// Won't fix), a running loop. In a Project pane beside a terminal, at a wide and a narrow window (about 900 and 430 px of
// pane), light then dark, it draws a shot each of: the Tree, the View dialog, List grouped by ticket status, the Tree with
// two-line titles and priority bars, the Board, the Board with a card's sheet, the Graph (its top level, a card inspected,
// Link from it and Add dependency (wide the card's Link, narrow the inspector's), Window restoration opened, its dashed
// edge's pairs and a solid edge's confirmation (narrow from a Blocks / Blocked by line), the solid one removed and added
// again for real once (light, wide: the fake kata's link edited and the graph following), then Session layout inside it:
// wide the native drawing, a card or an edge clicked where the tower's layout places it; narrow the stacked list, opened
// by its Open), the Tree with an issue's sheet and its
// Discuss dialog with no conversation to send to (`browser-<theme>-<width>-<state>.png`), with no button outside the pane
// at its sides; then Open Dojo from the terminal (a new tab: omp beside a Project pane, `browser-dojo-new`) and that
// pane's Discuss naming it (`browser-discuss-agent`), nothing sent; then a search that finds nothing (with Clear search)
// and, its issues gone, a project with none (without), a shot each.
test("the Project browser draws its Tree, View dialog, List, two-line rows with bars, its Board with and without a sheet, and its Graph, wide and narrow, light and dark, no button outside its pane", async () => {
	install();
	const a = await project("ballast");
	owner(a, 3);
	for (const [n, id, role] of [[1, "y7hp", "evaluator"], [2, "qjvn", "generator"], [3, "hb", "generator"]]) running(a, { runId: `r${n}`, id, role, title: id, tab: `99${n}` });
	const at = new Date().toISOString();
	const ref = (id) => ({ short_id: id, project: "ballast", qualified_id: `ballast#${id}`, status: "open" });
	const issue = (id, title, work, extra = {}) => ({ short_id: id, project: "ballast", qualified_id: `ballast#${id}`, title, status: "open", labels: [], priority: 2, created_at: at, updated_at: at,
		child_counts: { open: 0, total: 0 }, metadata: work ? { "work.status": work } : {}, comments: [], body: `About ${title}.`, ...extra });
	const kid = (p, id, title, work, extra = {}) => issue(id, title, work, { parent: ref(p), ...extra });
	const shut = (p, id, title, reason) => kid(p, id, title, null, { status: "closed", closed_at: at, closed_reason: reason, metadata: {} });
	const long = "Retain split ratios across display changes, ".repeat(7).slice(0, 300);
	// n601's six sessions as the loop logs them (newest last): an implementation, then reviews that sent it back and revisions
	const ago = (m) => new Date(Date.now() - m * 60_000).toISOString();
	const logged = (runId, role, from, mins, work, cost, extra = {}) => ({ runId, id: "n601", role, start: ago(from), end: ago(from - mins), exit: 0, status: "open", work,
		model: role === "evaluator" ? "anthropic/claude-opus:high" : "openai/gpt-6:medium", modelRole: null, wt: join(a.dir, ".worktrees/n601"), ...(cost === null ? {} : { omp: { cost } }), ...extra });
	a.put("log.jsonl", [
		logged("r1", "generator", 180, 12, "review", 2.14, { handoff: { message: "Restores each window once", acceptance: { changed: [{ id: "ac1", from: "open", to: "closed" }, { id: "ac3", from: "open", to: "closed" }] } } }),
		logged("r2", "evaluator", 160, 3, "rejected", 0.55, { handoff: { message: "A second window opens on a cold launch" } }),
		logged("r3", "generator", 150, 6, "review", 1.2, { cause: "review" }),
		logged("r4", "evaluator", 140, 4, "rejected", 0.81, { handoff: { message: "Still two windows after a forced quit" } }),
		logged("r5", "generator", 130, 9, "review", null, { cause: "review" }),
		logged("r6", "evaluator", 115, 3, "rejected", 0.62, { handoff: { message: "The regression test restores one window, but a second one still opens when the default launch handler runs." } }),
	].map((r) => JSON.stringify(r)).join("\n"));
	const list = [
		issue("w142", "WEB-142 · Account recovery", null, { priority: 1, child_counts: { open: 5, total: 5 }, metadata: {} }),
		kid("w142", "a7ks", "Create single-use recovery tokens", "ready"),
		kid("w142", "b2", "Build the recovery form", "ready"),
		kid("w142", "c3", "Connect the form to the recovery API", "ready", { blocked_by: [ref("a7ks"), ref("b2")] }),
		kid("w142", "d4", "Send recovery email", "ready", { blocked_by: [ref("a7ks"), ref("b2")] }),
		kid("w142", "e5", "Test the complete recovery flow", "ready", { blocked_by: [ref("c3"), ref("d4")] }),
		issue("win", "Window restoration", null, { priority: 1, child_counts: { open: 5, total: 7 }, metadata: {} }),
		// links across the epics for the Graph: n601 after a done issue, vs (Release preparation's) after p08c, Release
		// preparation itself after Check launch performance
		kid("win", "n601", "Restore windows after a crash without reopening the last active window twice", null, { priority: 0, blocked_by: [{ ...ref("d1"), status: "closed" }],
			body: "Reopen each project window exactly once. Restore its document, the selected tab and the position of each split.",
			metadata: { "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human", "work.status_reason": "retry_limit", "work.branch": "n601" },
			comments: [
				{ uid: "01C1", handle: "c:aaaa01", author: "Reviewer", created_at: ago(30), body: "The last active window appears twice on a cold launch. The restore path and the default window path both run." },
				{ uid: "01C2", handle: "c:aaaa02", author: "Implementer", created_at: ago(20), body: "I can isolate the two launch paths with a regression test." },
			] }),
		// n601's acceptance criteria: two passed, one an evaluator has since found wanting
		kid("n601", "ac1", "Restore all windows after a forced quit.", null, { labels: ["acceptance"], status: "closed", closed_reason: "done", created_at: ago(200), metadata: {} }),
		kid("n601", "ac2", "Open the last active window exactly once.", null, { labels: ["acceptance"], created_at: ago(200), metadata: {} }),
		kid("n601", "ac3", "Preserve the selected document.", null, { labels: ["acceptance"], status: "closed", closed_reason: "done", created_at: ago(200), metadata: {} }),
		kid("win", "lay", "Session layout", null, { priority: 0, child_counts: { open: 2, total: 2 }, metadata: {} }),
		kid("lay", "y7hp", "Preserve split positions", "reviewing", { owner: "evaluator", blocked_by: [{ ...ref("d1"), status: "closed" }] }),
		kid("lay", "qjvn", "Restore the selected tab", null, { owner: "generator", metadata: { "work.status": "building", "work.status_before": "rejected", "work.status_reason": "verification" } }),
		kid("win", "p08c", "Recover unsaved documents when a display disconnects during restoration", "ready", { blocked_by: [ref("n601"), ref("y7hp"), ref("qjvn")] }),
		kid("win", "r9", long, "ready", { priority: 3 }),
		shut("win", "d1", "Reopen each window exactly once", "done"),
		shut("win", "d2", "Restore windows from the previous version", "wontfix"),
		issue("rel", "Release preparation", null, { priority: 0, child_counts: { open: 3, total: 3 }, metadata: {}, blocked_by: [ref("k10")] }),
		kid("rel", "hb", "Publish Homebrew formula", "building", { owner: "generator" }),
		kid("rel", "vs", "Verify release signatures", "ready", { priority: 0, blocked_by: [ref("p08c")] }),
		kid("rel", "rn", "Update release notes", null, { metadata: { "work.status": "rejected", "work.status_reason": "review" } }),
		issue("k9", "Refresh the troubleshooting guide", "triage", { priority: 3 }),
		issue("k10", "Check launch performance", "triage"),
	];
	writeFileSync(join(a.dir, "fake-kata.json"), JSON.stringify({ issues: Object.fromEntries(list.map((i) => [i.short_id, i])) }));
	// where the tower lays out each level's cards (src/tower/graph.ts, deterministic on the same issues): a wide click
	// lands on a card by its place in the drawing; cut: as it lays them out while the Graph's round trip has n601 > p08c
	// removed
	const layoutOf = (issues) => issueView(a.dir, issueTree(issues.filter((i) => i.status !== "closed"), issues.filter((i) => i.status === "closed"), { ready: [], notReady: [] }, Date.now(), BOARD.doneDays),
		null, () => null, BOARD, Date.now());
	const full = layoutOf(list), cut = layoutOf(list.map((i) => (i.short_id === "p08c" ? { ...i, blocked_by: i.blocked_by.filter((b) => b.short_id !== "n601") } : i)));
	let g = full;
	const levelOf = (id) => g.graph.levels.find((l) => (id ? g.rows[l.at - 1]?.issue === id : l.at === 0));
	// the drawing momentarily absent (a redraw) is Missing, which clickUntil retries; a card the layout lacks is a failure
	const drawn = () => { const d = under(".rhg-draw")[0]; if (!d) throw new Missing("no graph drawing"); return d; };
	const cardAt = (level, id) => {
		const d = drawn(), c = levelOf(level).cards.find((x) => x.at && g.rows[x.at - 1].issue === id);
		if (!c) throw new Error(`no ${id} drawn at ${level || "the top"}`);
		return [String(d.rect[0] + 24 + c.x * 256 + 60), String(d.rect[1] + 24 + c.y * 148 + 20)];
	};
	const crumbs = () => under(".rhg-crumb").map((n) => n.text).join(" > ");
	const item = (title) => { const t = under(".rhg-item .rhg-title").find((n) => n.text === title); return t && under(".rhg-item").find((n) => inside(t.rect, n.rect)); };
	const openOf = (title) => { const it = item(title); return under(".rhg-item .rhg-link").find((n) => it && inside(n.rect, it.rect)); };
	// the Graph's dependency editing: the selected card's Link and an edge's middle (graph.luau's places: a card's foot,
	// and the curve's middle, where its hit squares sit), the link dialog and its buttons
	const linkAt = (level, id) => {
		const d = drawn(), c = levelOf(level).cards.find((x) => x.at && g.rows[x.at - 1].issue === id);
		if (!c) throw new Error(`no ${id} drawn at ${level || "the top"}`);
		return [String(d.rect[0] + 24 + c.x * 256 + 200), String(d.rect[1] + 24 + c.y * 148 + 60)];
	};
	const edgeAt = (level, from, to) => {
		const d = drawn(), l = levelOf(level), id = (k) => (typeof k === "number" ? g.rows[k - 1].issue : k);
		const card = (k) => l.cards.find((x) => id(x.at ?? x.ref) === k);
		const a = card(from), b = card(to), e = l.edges.find((x) => id(x.from) === from && id(x.to) === to);
		if (!a || !b || !e) throw new Error(`no edge ${from} > ${to} drawn at ${level || "the top"}`);
		const ends = (list) => list.map((k) => card(id(k))).sort((p, q) => p.x - q.x || p.y - q.y);
		const off = (list, other) => (list.length < 2 ? 0 : -Math.min(116, 28 * (list.length - 1)) / 2 + Math.min(116, 28 * (list.length - 1)) * list.indexOf(other) / (list.length - 1));
		const both = e.direct && e.indirect ? -4 : 0; // the solid one of a pair of arrows
		const x0 = 24 + a.x * 256 + 116 + off(ends(l.edges.filter((x) => x.from === e.from).map((x) => x.to)), b) + both, y0 = 24 + a.y * 148 + 100;
		const x3 = 24 + b.x * 256 + 116 + off(ends(l.edges.filter((x) => x.to === e.to).map((x) => x.from)), a) + both, y3 = 24 + b.y * 148 - 3;
		return [String(d.rect[0] + (x0 + x3) / 2), String(d.rect[1] + (y0 + y3) / 2)];
	};
	const linkDialog = () => under(".rhg-dialog");
	const linkButton = (label) => under(".rhg-dialog .rhp-actions .rhd-button").find((n) => n.text === label);
	const rel = (title, text) => {
		const it = item(title), t = under(".rhg-rel > span").find((n) => it && inside(n.rect, it.rect) && (n.text ?? "").startsWith(text));
		return t && under(".rhg-rel").find((n) => inside(t.rect, n.rect));
	};
	const kataNow = () => JSON.parse(readFileSync(join(a.dir, "fake-kata.json"), "utf8")).issues;
	setProjects(a.dir);
	ctl("plugins", "fixtures");
	const PSEL = "[data-plugin='roundhouse'][data-ui='project']";
	const panes = () => ctl("tree", PSEL).nodes.filter((n) => n.rect[2] > 0);
	const under = (sel) => ctl("tree", `${PSEL} ${sel}`).nodes.filter((n) => n.rect[2] > 0 && n.rect[3] > 0);
	const pwhy = () => `; the Project pane: ${JSON.stringify(ctl("tree", PSEL).nodes).slice(0, 3000)}`;
	onEnd(() => { for (let i = 0; i < 3 && panes().length; i++) { press(panes()[0]); try { ctl("close"); } catch {} } setProjects(); ctl("resize", ...WIDTHS.ordinary); });
	const seen = [];
	const whole = (what) => {
		const p = panes()[0];
		// its lists scroll, so a button below the fold is fine: none may stick out at the sides, but the Board's lanes
		// scroll sideways too, so a lane's own button past the lanes' edge is clipped by them, not outside
		const lanes = under(".rhp-browser[data-layout='board'] .rhp-main")[0];
		const clipped = new Set(lanes ? under(".rhp-lane button").filter((n) => !inside(n.rect, lanes.rect)).map((n) => `${n.text} ${n.rect}`) : []);
		for (const n of under("button")) if (!clipped.has(`${n.text} ${n.rect}`) && (n.rect[0] < p.rect[0] - 0.5 || n.rect[0] + n.rect[2] > p.rect[0] + p.rect[2] + 0.5)) seen.push(`${what}: ${n.text} at ${n.rect} outside its pane ${p.rect}`);
	};
	ctl("resize", ...WIDTHS.ordinary);
	settle();
	ctl("type", `"cd ${a.dir}"`);
	ctl("key", "Enter");
	await until("the terminal in the project", () => JSON.stringify(ctl("state")).includes(a.dir), 10_000);
	await until("the project in kv tower's places", () => (data("kv.json")?.tower?.places ?? []).some((p) => p.dir === a.dir), 30_000);
	ctl("plugins", "run", "plugin.roundhouse.project-beside");
	await until("the browser's tree", () => under(".rhp-row").some((n) => n.text.includes("Preserve split positions")), 30_000, { why: pwhy });
	// the View dialog: open it, choose in it (a tile, a segmented choice, a select stepped by keys), Apply. A Reload has the
	// whole of it redone (clickUntil), and a key's step redone on the dialog's draft would step twice: so a redo cancels the
	// open dialog and starts again from the view applied.
	const dialog = () => under(".rhp-dialog");
	const openView = async () => clickUntil(() => press(under(".rhp-view-b")[0], "the View button"), "the View dialog", () => dialog().length === 1, 10_000, { why: pwhy });
	const tile = (layout) => press(under(`.rhp-tile[data-layout='${layout}']`)[0], `the ${layout} tile`);
	const seg = (label) => press(under(".rhp-seg-b").find((n) => n.text === label), label);
	const step = (label, key) => { press(under(`.rhp-select[aria-label='${label}']`)[0], `the ${label} select`); settle(); ctl("key", key); ctl("key", "Enter"); settle(); };
	const apply = async (what, choose, ok) => {
		let redo = false;
		return clickUntil(async () => {
			if (redo && dialog().length) await clickUntil(() => press(under(".rhp-actions .rhd-button")[0], "the View dialog's Cancel"), "the View dialog cancelled", () => dialog().length === 0, 10_000, { why: pwhy });
			redo = true;
			if (!dialog().length) await openView();
			choose();
			settle();
			press(under(".rhp-actions .rhd-button")[1], "the View dialog's Apply");
		}, what, () => dialog().length === 0 && ok(), 10_000, { why: pwhy });
	};
	const closeSheet = async () => {
		if (!under(".rhp-sheet").length) return;
		// its title: no control of its own takes the Escape
		await clickUntil(() => { press(under(".rhq-title")[0] ?? under(".rhp-sheet")[0], "the sheet"); ctl("key", "Escape"); }, "the sheet closed", () => under(".rhp-sheet").length === 0, 10_000, { why: pwhy });
	};
	const SIZES = { wide: ["2600", "900"], narrow: ["1200", "800"] }; // about 930 and 430 px of Project pane
	// each theme previewed by its appearance's look: an earlier test's dark preview outlasts `prefs close`, and a preview
	// of theme_light then draws that theme's dark look, so "light" names the light look itself
	for (const theme of ["light", "dark"]) {
		ctl("prefs", "preview", theme === "light" ? "light" : String(ctl("state").theme_dark ?? "dark"));
		ctl("wait", "400");
		if (ctl("state").theme !== theme) seen.push(`the ${theme} theme didn't take: ${ctl("state").theme}`);
		for (const [width, size] of Object.entries(SIZES)) {
			const name = (s) => `browser-${theme}-${width}-${s}`;
			ctl("resize", ...size);
			settle();
			await closeSheet();
			whole(name("tree"));
			shot(name("tree"));
			// the pane's Project settings (its head's cog): the categories at the left when wide, a select when narrow;
			// Back returns to the tree
			await clickUntil(() => press(under(".rhp-head [aria-label='Project settings']")[0], "the cog"), `Project settings at the ${width} width`,
				() => under(".rhf-row").length > 5, 30_000, { why: pwhy });
			settle();
			whole(name("settings"));
			if ((under(".rhf-cats").length > 0) !== (width === "wide")) seen.push(`${name("settings")}: the category rail ${width === "wide" ? "missing" : "shown"} at this width`);
			if (under(".rhf-row[aria-label='Name']").length) seen.push(`${name("settings")}: a Name row (display name is the Dashboard's)`);
			shot(name("settings"));
			await clickUntil(() => press(under(".rhp-settings .rhd-button").find((n) => n.text === "Back"), "Back"), `back to the tree at the ${width} width`, () => under(".rhp-row").length > 5, 10_000, { why: pwhy });
			// Back closed the settings view for good and left focus in the browser, on the cog that opened it (the head's one
			// icon button)
			await until(`Project settings closed, focus on the cog at the ${width} width`, () => under(".rhp-settings").length === 0 && under(".rhp-tools").length === 1
				&& ctl("state").focused_element === "button.rhd-button.rhb-icon-button", 10_000, { why: () => `; focused: ${ctl("state").focused_element}${pwhy()}` });
			// the View dialog over the tree, then List (its own grouping: ticket status)
			await openView();
			whole(name("view"));
			// the dialog stays inside its pane, whatever the pane's width
			for (const d of dialog()) if (!inside(d.rect, panes()[0].rect)) seen.push(`${name("view")}: the dialog at ${d.rect} leaves its pane ${panes()[0].rect}`);
			shot(name("view"));
			await apply(`List at the ${width} width`, () => tile("list"), () => under(".rhp-group").some((n) => n.text.includes("In progress")));
			whole(name("list"));
			shot(name("list"));
			// the Tree with two-line titles and priority bars
			await apply(`two lines at the ${width} width`, () => { tile("tree"); seg("Two lines"); step("Priority", "Down"); }, () => under(".rhp-bars").length > 0);
			whole(name("two-lines"));
			shot(name("two-lines"));
			await apply(`the Board at the ${width} width`, () => { seg("One line"); step("Priority", "Up"); tile("board"); },
				() => under(".rhp-lane").length === 5 && under(".rhp-flag").length > 0);
			whole(name("board"));
			// wide, each card a live session holds says how long it has run (the harness's runs started 12 minutes ago)
			const times = under(".rhp-card .rhp-info").filter((n) => /^\d+m$/.test(n.text ?? "")).length;
			if (width === "wide" && times !== 3) seen.push(`${name("board")}: ${times} of the 3 active cards show their session's time`);
			shot(name("board"));
			// the card that needs you where it shows (wide), else the first card in view (narrow: the lanes stack)
			const card = () => under(".rhp-card").filter((n) => inside(n.rect, panes()[0].rect)).sort((x, y) => y.text.includes("Restore windows after a crash") - x.text.includes("Restore windows after a crash"))[0];
			await clickUntil(() => press(card()), `a card's sheet at the ${width} width`,
				() => under(".rhp-sheet").length === 1, 10_000, { why: pwhy });
			settle();
			// wide, the selected card stays whole in view beside the sheet: the lanes scroll to it as they narrow
			const picked = under(".rhp-card[aria-selected='true']")[0], lanes = under(".rhp-main")[0];
			if (width === "wide" && !(picked && lanes && inside(picked.rect, lanes.rect))) seen.push(`${name("board-inspect")}: the selected card at ${picked?.rect} isn't whole in its lanes ${lanes?.rect}`);
			whole(name("board-inspect"));
			// narrow, the sheet takes the lanes' place under Back, as the Tree's does
			if (width === "narrow" && (under(".rhp-lane").length || under(".rhp-tools").length || !under(".rhp-back").length)) seen.push(`${name("board-inspect")}: lanes or toolbar beside a narrow sheet, or no Back`);
			shot(name("board-inspect"));
			await closeSheet();
			// the Graph: its top level, a card inspected, then Window restoration and Session layout opened
			await apply(`the Graph at the ${width} width`, () => tile("graph"), () => under(width === "wide" ? ".rhg-draw" : ".rhg-item").length > 0 && crumbs() === "ballast");
			settle();
			whole(name("graph"));
			shot(name("graph"));
			if (width === "wide") {
				await clickUntil(() => ctl("click", ...cardAt(null, "win")), `Window restoration inspected in the Graph at the ${width} width`,
					() => under(".rhp-sheet .rhq-title").some((n) => n.text.includes("Window restoration")), 10_000, { why: pwhy });
				whole(name("graph-inspect"));
				shot(name("graph-inspect"));
				// Link on the selected card, then the other card: Add dependency, then Cancel twice (nothing written)
				await clickUntil(() => ctl("click", ...linkAt(null, "win")), `Link from Window restoration at the ${width} width`, () => under(".rhg-prompt").length === 1, 10_000, { why: pwhy });
				settle();
				whole(name("graph-link-prompt"));
				shot(name("graph-link-prompt"));
				await clickUntil(() => ctl("click", ...cardAt(null, "k9")), `Add dependency at the ${width} width`, () => linkDialog().length === 1, 10_000, { why: pwhy });
				settle();
				whole(name("graph-link"));
				shot(name("graph-link"));
				await clickUntil(() => press(linkButton("Cancel"), "Add dependency's Cancel"), "Add dependency cancelled", () => linkDialog().length === 0, 10_000, { why: pwhy });
				await clickUntil(() => press(under(".rhg-prompt .rhd-button")[0], "the prompt's Cancel"), "linking cancelled", () => under(".rhg-prompt").length === 0, 10_000, { why: pwhy });
				await clickUntil(() => ctl("dblclick", ...cardAt(null, "win")), `Window restoration opened at the ${width} width`, () => crumbs() === "ballast > Window restoration", 10_000, { why: pwhy });
				settle();
				whole(name("graph-epic"));
				shot(name("graph-epic"));
				// an edge clicked: a dashed one of two pairs (one choice each), then a solid one (one confirmation)
				await clickUntil(() => ctl("click", ...edgeAt("win", "lay", "p08c")), `Session layout's dashed edge at the ${width} width`, () => linkDialog().length === 1, 10_000, { why: pwhy });
				settle();
				whole(name("graph-remove"));
				shot(name("graph-remove"));
				await clickUntil(() => press(linkButton("Cancel"), "Remove's Cancel"), "Remove cancelled", () => linkDialog().length === 0, 10_000, { why: pwhy });
				await clickUntil(() => ctl("click", ...edgeAt("win", "n601", "p08c")), `n601's solid edge at the ${width} width`, () => linkDialog().length === 1, 10_000, { why: pwhy });
				settle();
				whole(name("graph-direct"));
				shot(name("graph-direct"));
				if (theme === "light") {
					// confirmed for real, once: kata edits that one link and the graph follows it (n601 and p08c clicked where the
					// tower lays them out without that link, then with it again); then it's linked again from n601
					await clickUntil(() => press(linkButton("Remove dependency"), "Remove dependency"), "n601 > p08c removed",
						() => !kataNow().p08c.blocked_by.some((b) => b.short_id === "n601") && linkDialog().length === 0, 30_000, { why: pwhy });
					g = cut;
					await clickUntil(() => ctl("click", ...cardAt("win", "n601")), "n601 selected where it sits now", () => under(".rhp-sheet .rhq-title").some((n) => n.text.includes("Restore windows after a crash")), 30_000, { why: pwhy });
					settle();
					shot(name("graph-removed"));
					await clickUntil(() => press(under(".rhq-link-b")[0], "the inspector's Link"), "Link from n601", () => under(".rhg-prompt").length === 1, 10_000, { why: pwhy });
					await clickUntil(() => ctl("click", ...cardAt("win", "p08c")), "Add dependency n601 > p08c", () => linkDialog().length === 1, 10_000, { why: pwhy });
					await clickUntil(() => press(linkButton("Add dependency"), "Add dependency"), "n601 > p08c added again",
						() => kataNow().p08c.blocked_by.some((b) => b.short_id === "n601") && linkDialog().length === 0 && under(".rhg-prompt").length === 0, 30_000, { why: pwhy });
					g = full;
					await closeSheet();
				} else {
					await clickUntil(() => press(linkButton("Cancel"), "Remove's Cancel"), "Remove cancelled", () => linkDialog().length === 0, 10_000, { why: pwhy });
				}
				await clickUntil(() => ctl("dblclick", ...cardAt("win", "lay")), `Session layout opened at the ${width} width`, () => crumbs().endsWith("Session layout"), 10_000, { why: pwhy });
			} else {
				await clickUntil(() => press(item("Window restoration"), "Window restoration's card"), `Window restoration inspected in the Graph at the ${width} width`,
					() => under(".rhp-sheet .rhq-title").some((n) => n.text.includes("Window restoration")), 10_000, { why: pwhy });
				settle();
				whole(name("graph-inspect"));
				shot(name("graph-inspect"));
				// narrow, Link is the inspector's: the list comes back with the prompt; another card chosen: Add dependency
				await clickUntil(() => press(under(".rhq-link-b")[0], "the inspector's Link"), `Link from the inspector at the ${width} width`, () => under(".rhg-prompt").length === 1 && under(".rhg-item").length > 0, 10_000, { why: pwhy });
				settle();
				whole(name("graph-link-prompt"));
				shot(name("graph-link-prompt"));
				await clickUntil(() => press(item("Refresh the troubleshooting guide"), "the guide's card"), `Add dependency at the ${width} width`, () => linkDialog().length === 1, 10_000, { why: pwhy });
				settle();
				whole(name("graph-link"));
				for (const d of linkDialog()) if (!inside(d.rect, panes()[0].rect)) seen.push(`${name("graph-link")}: the dialog at ${d.rect} leaves its pane ${panes()[0].rect}`);
				shot(name("graph-link"));
				await clickUntil(() => press(linkButton("Cancel"), "Add dependency's Cancel"), "Add dependency cancelled", () => linkDialog().length === 0, 10_000, { why: pwhy });
				await clickUntil(() => press(under(".rhg-prompt .rhd-button")[0], "the prompt's Cancel"), "linking cancelled", () => under(".rhg-prompt").length === 0, 10_000, { why: pwhy });
				await clickUntil(() => press(openOf("Window restoration"), "Window restoration's Open"), `Window restoration opened at the ${width} width`, () => crumbs() === "ballast > Window restoration", 10_000, { why: pwhy });
				settle();
				whole(name("graph-epic"));
				shot(name("graph-epic"));
				// a relation pressed: its edge's removal, the pairs stacked (Session layout's dashed one, in view)
				await clickUntil(() => press(rel("Session layout", "Blocks Recover unsaved"), "Session layout's Blocks Recover unsaved documents"),
					`Session layout's dashed edge at the ${width} width`, () => linkDialog().length === 1, 10_000, { why: pwhy });
				settle();
				whole(name("graph-remove"));
				for (const d of linkDialog()) if (!inside(d.rect, panes()[0].rect)) seen.push(`${name("graph-remove")}: the dialog at ${d.rect} leaves its pane ${panes()[0].rect}`);
				shot(name("graph-remove"));
				await clickUntil(() => press(linkButton("Cancel"), "Remove's Cancel"), "Remove cancelled", () => linkDialog().length === 0, 10_000, { why: pwhy });
				await clickUntil(() => press(rel("Restore windows after a crash without reopening the last active window twice", "Blocks Recover unsaved"), "n601's Blocks"),
					`n601's solid edge at the ${width} width`, () => linkDialog().length === 1, 10_000, { why: pwhy });
				settle();
				whole(name("graph-direct"));
				shot(name("graph-direct"));
				await clickUntil(() => press(linkButton("Cancel"), "Remove's Cancel"), "Remove cancelled", () => linkDialog().length === 0, 10_000, { why: pwhy });
				await clickUntil(() => press(openOf("Session layout"), "Session layout's Open"), `Session layout opened at the ${width} width`, () => crumbs().endsWith("Session layout"), 10_000, { why: pwhy });
			}
			settle();
			if (!under(width === "wide" ? ".rhg-draw" : ".rhg-item").length) seen.push(`${name("graph-nested")}: Session layout's level not drawn`);
			whole(name("graph-nested"));
			shot(name("graph-nested"));
			await clickUntil(() => press(under(".rhg-crumb")[0], "the breadcrumb's top"), "the Graph's top again", () => crumbs() === "ballast", 10_000, { why: pwhy });
			await closeSheet();
			await apply(`the tree again at the ${width} width`, () => tile("tree"), () => under(".rhp-section").length > 0);
			await clickUntil(() => press(under(".rhp-row").find((n) => n.text.includes("WEB-142"))), `an epic's sheet at the ${width} width`,
				() => under(".rhp-sheet").length === 1, 10_000, { why: pwhy });
			settle();
			whole(name("tree-inspect"));
			shot(name("tree-inspect"));
			// the issue that needs you, inspected from the Tree: Issue, Comments (Reply chosen), History; then Issue again
			await closeSheet();
			const tab = (label) => under(".rhq-tab").find((n) => n.text.startsWith(label));
			await clickUntil(() => press(under(".rhp-row").find((n) => n.text.includes("Restore windows after a crash"))), `n601's inspector at the ${width} width`,
				() => under("[aria-label='Criteria'] .rhq-attempt-head").length === 3 && under(".rhq-tab").some((n) => n.text.includes("History") && n.text.includes("6")), 30_000, { why: pwhy });
			settle();
			whole(name("inspector"));
			shot(name("inspector"));
			if (!under(".rhq-decide-acts .rhq-link").some((n) => n.text === "Unblock with agent")) seen.push(`${name("inspector")}: no Unblock with agent beside the answer`);
			// Discuss over the pane: serve's session has no omp in the project, so the dialog offers Open Dojo and Copy reference
			const discuss = () => under(".rhq-dialog[aria-label='Discuss in Dojo']");
			await clickUntil(() => press(under(".rhq-discuss")[0], "Discuss"), `n601's Discuss at the ${width} width`, () => discuss().length === 1, 10_000, { why: pwhy });
			settle();
			whole(name("discuss"));
			for (const d of discuss()) if (!inside(d.rect, panes()[0].rect)) seen.push(`${name("discuss")}: the dialog at ${d.rect} leaves its pane ${panes()[0].rect}`);
			shot(name("discuss"));
			await clickUntil(() => press(under(".rhp-actions .rhd-button").find((n) => n.text === "Cancel"), "Discuss's Cancel"), `Discuss cancelled at the ${width} width`,
				() => discuss().length === 0, 10_000, { why: pwhy });
			await clickUntil(() => press(tab("Comments")), `n601's comments at the ${width} width`, () => under(".rhq-comment").length === 2, 10_000, { why: pwhy });
			await clickUntil(() => press(under(".rhq-comment .rhq-link")[0]), `a reply to the first comment at the ${width} width`, () => under(".rhq-replying").length === 1, 10_000, { why: pwhy });
			settle();
			whole(name("comments"));
			shot(name("comments"));
			// Cancel: the next width starts with no target
			await clickUntil(() => press(under(".rhq-replying .rhq-link")[0], "the reply's Cancel"), `the reply cancelled at the ${width} width`, () => under(".rhq-replying").length === 0, 10_000, { why: pwhy });
			await clickUntil(() => press(tab("History")), `n601's history at the ${width} width`, () => under(".rhq-attempt").length === 6, 10_000, { why: pwhy });
			settle();
			if (!under(".rhq-sum").some((n) => n.text.includes("+ 1 unknown"))) seen.push(`${name("history")}: the unknown cost isn't said apart`);
			whole(name("history"));
			shot(name("history"));
			await clickUntil(() => press(tab("Issue")), `n601's Issue again at the ${width} width`, () => under("[aria-label='Criteria'] .rhq-attempt-head").length === 3, 10_000, { why: pwhy });
		}
		ctl("prefs", "close");
		ctl("wait", "400");
	}
	// Open Dojo from the terminal in the project: no conversation of its own yet, so one new tab, omp as Tern starts it (in
	// this Tern's temp HOME, with no account, and never sent anything) beside the project's Project pane; then that pane's
	// Discuss names it as the destination
	ctl("resize", ...SIZES.wide);
	settle();
	await closeSheet();
	ctl("click", "100", "300");
	const tabs = ctl("state").tabs.length;
	ctl("plugins", "run", "plugin.roundhouse.dojo");
	await until("the Dojo tab with its Project pane", () => ctl("state").tabs.length === tabs + 1 && under(".rhp-row").some((n) => n.text.includes("Preserve split positions")), 30_000, { why: pwhy });
	expect(ctl("state").tabs.find((t) => t.active).panes).toBe(2);
	whole("dojo-new");
	shot("browser-dojo-new");
	await until("the Dojo's omp listed as the project's conversation", () => (data("kv.json")?.tower?.dojo?.[a.dir] ?? []).length === 1, 30_000, { why: pwhy });
	// Open Dojo again: its conversation is listed now, its tab already holds a Project pane on this very project (the host's
	// kv `views` names it), so nothing is added and nothing is sent
	ctl("plugins", "run", "plugin.roundhouse.dojo");
	ctl("wait", "1500");
	expect(ctl("state").tabs.length).toBe(tabs + 1);
	expect(ctl("state").tabs.find((t) => t.active).panes).toBe(2);
	await clickUntil(() => press(under(".rhp-row").find((n) => n.text.includes("Restore windows after a crash"))), "n601's inspector in the Dojo",
		() => under(".rhq-discuss").length === 1, 30_000, { why: pwhy });
	// the dialog naming it, light and dark, wide and narrow (`browser-discuss-agent-<theme>-<width>`), then Cancel: nothing sent
	for (const theme of ["light", "dark"]) {
		ctl("prefs", "preview", theme === "light" ? "light" : String(ctl("state").theme_dark ?? "dark"));
		ctl("wait", "400");
		for (const [width, size] of Object.entries(SIZES)) {
			ctl("resize", ...size);
			settle();
			await clickUntil(() => press(under(".rhq-discuss")[0], "Discuss"), `Discuss with the Dojo's omp, ${theme} ${width}`,
				() => under(".rhq-dialog .rhq-quiet").some((n) => (n.text ?? "").startsWith("To omp in")), 10_000, { why: pwhy });
			settle();
			whole(`discuss-agent-${theme}-${width}`);
			for (const d of under(".rhq-dialog")) if (!inside(d.rect, panes()[0].rect)) seen.push(`discuss-agent-${theme}-${width}: the dialog at ${d.rect} leaves its pane ${panes()[0].rect}`);
			shot(`browser-discuss-agent-${theme}-${width}`);
			await clickUntil(() => press(under(".rhp-actions .rhd-button").find((n) => n.text === "Cancel"), "Discuss's Cancel"), "Discuss cancelled", () => under(".rhq-dialog").length === 0, 10_000, { why: pwhy });
		}
		ctl("prefs", "close");
		ctl("wait", "400");
	}
	// The dashboard opened alongside the Dojo (a tab of its own), then a plugin reload with both mounted: each mounts again,
	// the dashboard on its table, and, once the dashboard's tab is closed, the Dojo's Project pane on n601's inspector as it was
	ctl("resize", ...SIZES.wide);
	settle();
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await until("the dashboard alongside the Dojo", () => mount() !== null && where() === "Dashboard", 30_000, { why });
	expect(ctl("state").tabs.length).toBe(tabs + 2);
	ctl("plugins", "fixtures");
	await until("the dashboard's table again after the reload", () => where() === "Dashboard" && nodes(".rhb-project").length > 0, 30_000, { why });
	expect(ctl("state").tabs.length).toBe(tabs + 2);
	shot("dojo-dashboard-reloaded");
	closeBlock();
	await until("the dashboard closed", () => mount() === null && ctl("state").tabs.length === tabs + 1, 10_000, { why });
	await until("the Dojo's Project pane again on n601", () => ctl("state").tabs.find((t) => t.active).panes === 2
		&& under(".rhp-sheet .rhq-title").some((n) => n.text.includes("Restore windows after a crash")), 30_000, { why: pwhy });
	shot("browser-dojo-reloaded");
	ctl("resize", ...SIZES.wide);
	settle();
	await closeSheet();
	// the Dojo tab closed, its Project pane then its omp, back to the first tab's Project pane for what follows
	press(panes()[0]);
	try { ctl("close"); } catch {}
	await until("the Dojo's Project pane closed", () => panes().length === 0, 30_000, { why: pwhy });
	ctl("click", "100", "300");
	try { ctl("close"); } catch {}
	await until("the Dojo tab closed", () => ctl("state").tabs.length === tabs, 30_000, { why: () => JSON.stringify(ctl("state")).slice(0, 3000) });
	await until("the first Project pane again", () => under(".rhp-row").length > 5, 30_000, { why: pwhy });
	// a search that finds nothing, then a project with no issues at all: two different states
	ctl("resize", ...SIZES.narrow);
	settle();
	await closeSheet();
	// the search below needs the browser itself: no Project settings view left over from above, its toolbar drawn
	await until("the browser's toolbar, no Project settings", () => under(".rhp-settings").length === 0 && under(".rhp-tools").length === 1, 10_000, { why: pwhy });
	// Type again every 2 s until the list says no match, whatever the field shows: under load the field's keys can land
	// while the pane remounts after a Reload, or the field keeps the typed text while the entry, paused on the input event
	// that overran, never saw it (main at 58e9039), and then nothing redoes it. Escape doesn't always clear the field, so a
	// retype can follow the text already there: the query typed whole, once or more, still matches nothing. The wait
	// returns only on one tree read that shows the message for whole queries and its one Clear search button: the message
	// shows as soon as a partial query matches nothing, while keys still arrive, and a second read can land on another
	// frame (wv9e at 8724c79).
	// The field takes focus by an assistive-technology focus action, not a click: under load a click aimed at the field
	// (at a point from an earlier tree read, or at its selector's match) can land after the list has moved under it (a
	// stale banner going away lifts the list), on the first row, which opens Release preparation's sheet, and the narrow
	// sheet takes the toolbar's place (kgy9). Keys go only to the field once it has focus: typed into a row they act there
	// (i opens the issue, e its evidence).
	const query = "nothing like this", sel = `${PSEL} .rhp-empty`, noMatch = new RegExp(`No issues match “(${query})+”`);
	let typed = 0, clears = -1;
	const tries = []; // each focus of the field: where focus went, and the banners after it
	const banners = () => under(".rhd-banner").map((n) => n.text.slice(0, 40)).join(" | ") || "none";
	await until("no match", () => {
		const nodes = ctl("tree", `${sel}, ${sel} .rhd-button`).nodes.filter((n) => n.rect[2] > 0 && n.rect[3] > 0);
		clears = nodes.filter((n) => n.class.split(" ").includes("rhd-button")).length;
		if (nodes.some((n) => n.class.split(" ").includes("rhp-empty") && noMatch.test(n.text)) && clears === 1) return true;
		// nothing here opens a sheet, and a narrow one hides the toolbar: one open fails now, naming it, rather than wait
		const sheet = under(".rhp-sheet .rhq-title")[0];
		if (sheet) throw new Error(`the sheet of ${sheet.text} opened over the search at the narrow width; the tries: ${tries.join(" // ") || "none"}${pwhy()}`);
		if (under(".rhp-tools").length && Date.now() - typed > 2000) {
			ctl("a11y", "focus", `"${PSEL} .rhp-search"`); // quoted: ctl splits its words on spaces
			typed = Date.now();
			const focused = String(ctl("state").focused_element);
			tries.push(`focus ${focused}, banners ${banners()}`);
			if (focused.startsWith("input") && focused.includes("rhp-search")) {
				ctl("key", "Escape");
				ctl("type", `"${query}"`);
			}
		}
		return false;
	}, 10_000, { why: () => `; the tries: ${tries.join(" // ") || "none"}; banners: ${banners()}; Clear search buttons: ${clears}; the toolbar: ${JSON.stringify(ctl("tree", `${PSEL} .rhp-tools, ${PSEL} .rhp-tools *`).nodes)}${pwhy()}` });
	expect(clears).toBe(1); // Clear search, in the same read as the whole query's message
	shot("browser-no-match");
	await clickUntil(() => press(under(".rhp-empty .rhd-button")[0], "Clear search"), "the search cleared", () => under(".rhp-row").length > 5, 10_000, { why: pwhy });
	writeFileSync(join(a.dir, "fake-kata.json"), JSON.stringify({ issues: {} }));
	await until("no issues", () => under(".rhp-empty").some((n) => n.text.includes("No issues yet")), 60_000, { why: pwhy });
	expect(under(".rhp-empty .rhd-button").length).toBe(0);
	shot("browser-empty");
	expect(seen).toEqual([]);
}, 300_000);

// The inspector's Publication (tern/ui/project/publication.luau; test/tern/ui/project/publication.cases.luau runs what it
// decides on the fake SDK) in a real Tern, on the design's WEB-142 (docs/redesign/references/publication.png, run-issue.png):
// an epic root choosing epic integration, one merge request, team review and its feature branch; a child inheriting it;
// a lone issue on the project's defaults; one whose plan the loop already kept. The epic's other children say what the
// Issues list says of each (inspector.cases.luau's mixed children on the fake SDK): a revision and a check its running
// sessions do, a failed check, a blocked dependency, a question, and closed ones by each reason. In a Project pane beside
// a terminal, wide and narrow (about 930 and 430 px of pane), light then dark, a shot each (`pub-<theme>-<width>-<state>.png`)
// of: the epic's summary, its editor, the child's summary; then the fixed plan and the defaults, and one real Save (auto-merge
// turned on: the fake kata's metadata written, the summary following), with no button outside the pane at its sides and
// the editor inside it.
test("the inspector's Publication draws the epic's, a child's, the defaults' and a fixed plan, and its editor, wide and narrow, light and dark, and saves for real", async () => {
	install();
	const a = await project("ballast");
	const at = new Date().toISOString();
	const ref = (id) => ({ short_id: id, project: "ballast", qualified_id: `ballast#${id}`, status: "open" });
	const issue = (id, title, extra = {}) => ({ short_id: id, project: "ballast", qualified_id: `ballast#${id}`, title, status: "open", labels: [], priority: 2, created_at: at, updated_at: at,
		revision: 1, child_counts: { open: 0, total: 0 }, metadata: { "work.status": "ready" }, comments: [], body: `About ${title}.`, ...extra });
	const EPIC = { "publication.integration": "epic", "publication.publish": "merge-request", "publication.autoMerge": "false", "publication.branch": "feature/WEB-142-account-recovery" };
	const list = [
		issue("w142", "WEB-142 · Account recovery", { priority: 1, child_counts: { open: 8, total: 13 }, metadata: EPIC, body: "Let a person recover an account with a single-use email link. Submit the complete flow for team review." }),
		issue("a7ks", "Create single-use recovery tokens", { parent: ref("w142") }),
		issue("b2", "Build the recovery form", { parent: ref("w142") }),
		issue("c3", "Connect the form to the recovery API", { parent: ref("w142") }),
		issue("e1", "Tighten the token expiry", { parent: ref("w142"), owner: "generator", metadata: { "work.status": "building", "work.status_before": "rejected", "work.status_reason": "review" } }),
		issue("e2", "Repair the recovery link test", { parent: ref("w142"), metadata: { "work.status": "rejected", "work.status_reason": "verification" } }),
		issue("e3", "Translate the recovery emails", { parent: ref("w142"), blocked_by: [ref("e2")] }),
		issue("e4", "Choose how long a link lives", { parent: ref("w142"), metadata: { "work.status": "blocked", "work.status_before": "ready", "work.status_reason": "question", "work.attention": "needs-human" } }),
		issue("e5", "Sign the recovery links", { parent: ref("w142"), owner: "generator", metadata: { "work.status": "building", "work.status_before": "ready" } }),
		...[["f1", "Store tokens hashed", "done"], ["f2", "Recover by SMS", "wontfix"], ["f3", "Hash the tokens", "duplicate"], ["f4", "Old reset page", "superseded"], ["f5", "Tidy the reset copy", null]]
			.map(([id, title, closed_reason]) => issue(id, title, { parent: ref("w142"), status: "closed", closed_at: at, closed_reason, metadata: { "work.status": "approved" } })),
		issue("k9", "Refresh the troubleshooting guide"),
		issue("k10", "Check launch performance"),
	];
	// the loop runs e1's and e5's sessions, e5's holding the check
	owner(a, 3);
	for (const [runId, id] of [["s1", "e1"], ["s5", "e5"]]) running(a, { runId, id, title: id, tab: `98${runId.at(-1)}`, session: `rh-${id}`, start: Date.now() - 4 * 60_000 });
	a.put("verify/holder.0.json", { pid: process.pid, for: "e5", issue: "e5", session: "rh-e5", since: Date.now() - 60_000, cwd: a.dir });
	const KIDS = ["Ready", "Ready", "Ready", "Revising", "Awaiting fix", "Blocked by 1", "Question", "Verifying", "Done", "Won't fix", "Duplicate", "Superseded", "Closed"];
	writeFileSync(join(a.dir, "fake-kata.json"), JSON.stringify({ issues: Object.fromEntries(list.map((i) => [i.short_id, i])) }));
	a.put("plans/k9.json", { integration: "issue", publish: "merge", autoMerge: false, base: "main", at, from: { integration: "project", publish: "project", autoMerge: "project" } });
	setProjects(a.dir);
	ctl("plugins", "fixtures");
	const PSEL = "[data-plugin='roundhouse'][data-ui='project']";
	const panes = () => ctl("tree", PSEL).nodes.filter((n) => n.rect[2] > 0);
	const under = (sel) => ctl("tree", `${PSEL} ${sel}`).nodes.filter((n) => n.rect[2] > 0 && n.rect[3] > 0);
	const pwhy = () => `; the Project pane: ${JSON.stringify(ctl("tree", PSEL).nodes).slice(0, 3000)}`;
	onEnd(() => { for (let i = 0; i < 3 && panes().length; i++) { press(panes()[0]); try { ctl("close"); } catch {} } setProjects(); ctl("resize", ...WIDTHS.ordinary); });
	const seen = [];
	const whole = (what) => {
		const p = panes()[0];
		for (const n of under("button")) if (n.rect[0] < p.rect[0] - 0.5 || n.rect[0] + n.rect[2] > p.rect[0] + p.rect[2] + 0.5) seen.push(`${what}: ${n.text} at ${n.rect} outside its pane ${p.rect}`);
		for (const d of under(".rhq-pub-dialog")) if (!inside(d.rect, p.rect)) seen.push(`${what}: the editor at ${d.rect} leaves its pane ${p.rect}`);
	};
	const pub = () => under(".rhq-pub").map((n) => n.text ?? "").join(" ");
	const closeSheet = async () => {
		if (!under(".rhp-sheet").length) return;
		await clickUntil(() => { press(under(".rhq-title")[0] ?? under(".rhp-sheet")[0], "the sheet"); ctl("key", "Escape"); }, "the sheet closed", () => under(".rhp-sheet").length === 0, 10_000, { why: pwhy });
	};
	const inspect = async (title, shows) => {
		await closeSheet();
		await clickUntil(() => press(under(".rhp-row").find((n) => n.text.includes(title)), title), `${title} inspected`, () => under(".rhq-pub-title").length === 1 && pub().includes(shows), 30_000, { why: pwhy });
		settle();
	};
	const editor = () => under(".rhq-pub-dialog");
	ctl("resize", ...WIDTHS.ordinary);
	settle();
	ctl("type", `"cd ${a.dir}"`);
	ctl("key", "Enter");
	await until("the terminal in the project", () => JSON.stringify(ctl("state")).includes(a.dir), 10_000);
	await until("the project in kv tower's places", () => (data("kv.json")?.tower?.places ?? []).some((p) => p.dir === a.dir), 30_000);
	ctl("plugins", "run", "plugin.roundhouse.project-beside");
	await until("the browser's tree", () => under(".rhp-row").some((n) => n.text.includes("WEB-142")), 30_000, { why: pwhy });
	// about 930 and 430 px of Project pane, tall enough for the epic's thirteen children above its Publication
	const SIZES = { wide: ["2600", "1200"], narrow: ["1200", "1200"] };
	for (const theme of ["light", "dark"]) {
		ctl("prefs", "preview", theme === "light" ? "light" : String(ctl("state").theme_dark ?? "dark"));
		ctl("wait", "400");
		if (ctl("state").theme !== theme) seen.push(`the ${theme} theme didn't take: ${ctl("state").theme}`);
		for (const [width, size] of Object.entries(SIZES)) {
			const name = (s) => `pub-${theme}-${width}-${s}`;
			ctl("resize", ...size);
			settle();
			await inspect("WEB-142", "One merge request for the epic · Team review");
			if (!pub().includes("feature/WEB-142-account-recovery → main")) seen.push(`${name("epic")}: no branch path in ${pub()}`);
			if (/Override/.test(pub())) seen.push(`${name("epic")}: an Override badge`);
			const kids = () => under(".rhq-rel-status").map((n) => n.text);
			await until(`${name("epic")}'s children as the list says them`, () => JSON.stringify(kids()) === JSON.stringify(KIDS), 30_000, { why: () => `; children: ${JSON.stringify(kids())}` });
			if (!under(".rhq-h .rhs-count").some((n) => n.text === "5/13")) seen.push(`${name("epic")}: no Children 5/13 in ${under(".rhq-h .rhs-count").map((n) => n.text)}`);
			whole(name("epic"));
			shot(name("epic"));
			await clickUntil(() => press(under(".rhq-pub-edit")[0], "Edit"), `the editor at the ${width} width`, () => editor().length === 1, 10_000, { why: pwhy });
			settle();
			const fields = under(".rhq-pub-dialog .rhp-field-name").map((n) => n.text).join(", ");
			if (fields !== "Integration, Publish, Auto-merge, Epic branch") seen.push(`${name("editor")}: fields ${fields}`);
			whole(name("editor"));
			shot(name("editor"));
			await clickUntil(() => press(under(".rhq-pub-dialog .rhp-actions .rhd-button").find((n) => n.text === "Cancel"), "Cancel"), "the editor cancelled", () => editor().length === 0, 10_000, { why: pwhy });
			await inspect("Build the recovery form", "Inherited from WEB-142 · Account recovery");
			if (!pub().includes("This issue won't publish the epic.")) seen.push(`${name("child")}: ${pub()}`);
			whole(name("child"));
			shot(name("child"));
		}
		ctl("prefs", "close");
		ctl("wait", "400");
	}
	ctl("resize", ...SIZES.wide);
	settle();
	await inspect("Refresh the troubleshooting guide", "Fixed at start");
	if (under(".rhq-pub-edit").length) seen.push("pub-fixed: Edit on a kept plan");
	shot("pub-fixed");
	await inspect("Check launch performance", "Project defaults");
	shot("pub-defaults");
	// one real Save: auto-merge on for WEB-142 (the select stepped by keys), the fake kata's metadata written, the summary following
	await inspect("WEB-142", "Team review");
	await clickUntil(() => press(under(".rhq-pub-edit")[0], "Edit"), "the editor", () => editor().length === 1, 10_000, { why: pwhy });
	settle();
	press(under(".rhq-pub-dialog .rhp-select[aria-label='Auto-merge']")[0], "the Auto-merge select");
	settle();
	ctl("key", "Down");
	ctl("key", "Enter");
	settle();
	await until("Auto-merge chosen", () => under(".rhq-pub-dialog .rhp-select[aria-label='Auto-merge']").some((n) => n.text === "On"), 10_000, { why: pwhy });
	shot("pub-editing");
	await clickUntil(() => press(under(".rhq-pub-dialog .rhp-actions .rhd-button").find((n) => n.text === "Save"), "Save"), "saved", () => editor().length === 0, 30_000, { why: pwhy });
	await until("the summary following the save", () => pub().includes("One merge request for the epic · Auto-merge"), 30_000, { why: pwhy });
	expect(JSON.parse(readFileSync(join(a.dir, "fake-kata.json"), "utf8")).issues.w142.metadata["publication.autoMerge"]).toBe("true");
	shot("pub-saved");
	expect(seen).toEqual([]);
}, 300_000);

// The inspector's Runs (tern/ui/project/run.luau; test/tern/ui/project/run.cases.luau runs what it decides on the fake SDK)
// and the dashboard's manual workers in a real Tern, on the design's WEB-142 (docs/redesign/references/run-*.png, running.png,
// mixed.png): a loop running three regular sessions, an epic of five with an outside blocker, a lone ready issue. In a
// Project pane beside a terminal, wide and narrow (about 930 and 430 px of pane), light then dark, a shot each
// (`run-<theme>-<width>-<state>.png`) of: Run epic's dialog at two workers (its Publication Edit coming back with them),
// Run issue's; then, the Run saved as the loop's own files say it (scopes/, two of its sessions running), the issue
// running, its Manual Run dialog and Stop's confirmation. Then, wide and light: paused, awaiting approval, awaiting merge
// and its History once ended; and the dashboard's row of the project with three regular slots busy beside two blue
// workers, then its loop running the Run alone (stopped, two blue marks). Nothing is started: a start's command is the
// Luau cases'. No button outside the pane at its sides, every dialog inside it.
test("the inspector's Runs draw their dialogs, a running epic Run, its controls and Stop, its waits and History, and the dashboard's manual workers, wide and narrow, light and dark", async () => {
	install();
	const a = await project("ballast");
	const at = new Date().toISOString();
	const ref = (id) => ({ short_id: id, project: "ballast", qualified_id: `ballast#${id}`, status: "open" });
	const issue = (id, title, extra = {}) => ({ short_id: id, project: "ballast", qualified_id: `ballast#${id}`, title, status: "open", labels: [], priority: 2, created_at: at, updated_at: at,
		child_counts: { open: 0, total: 0 }, metadata: { "work.status": "ready" }, comments: [], body: `About ${title}.`, ...extra });
	const EPIC = { "publication.integration": "epic", "publication.publish": "merge-request", "publication.autoMerge": "false", "publication.branch": "feature/WEB-142-account-recovery" };
	const under = (extra) => ({ parent: ref("w142"), ...extra });
	const list = [
		issue("w142", "WEB-142 · Account recovery", { priority: 1, child_counts: { open: 5, total: 5 }, metadata: EPIC, body: "Let users recover their account with a single-use email link. Submit the complete flow for team review." }),
		issue("a7ks", "Create single-use recovery tokens", under()),
		issue("b2", "Build the recovery form", under()),
		issue("c3", "Connect the form to the recovery API", under({ blocked_by: [ref("a7ks"), ref("b2")] })),
		issue("d4", "Send recovery email", under({ blocked_by: [ref("mail")] })),
		issue("e5", "Test the complete recovery flow", under({ blocked_by: [ref("c3"), ref("d4")] })),
		issue("mail", "Approve the recovery email template", { metadata: { "work.status": "triage" } }),
		issue("k10", "Check launch performance"),
		...["Publish Homebrew formula", "Verify release signatures", "Update release notes"].map((t, n) => issue(`x${n + 1}`, t, { owner: "generator", metadata: { "work.status": "building" } })),
	];
	writeFileSync(join(a.dir, "fake-kata.json"), JSON.stringify({ issues: Object.fromEntries(list.map((i) => [i.short_id, i])) }));
	// run: the loop's start in ms, a number as a real loop's owner.json keeps it (the Run controls' --owner, in decimal)
	const loop = (continuous) => a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, token: "t", slots: 3, run: Date.now() - 60 * 60_000, continuous });
	loop(true);
	board(a, {});
	for (const n of [1, 2, 3]) running(a, { runId: `g${n}`, id: `x${n}`, title: list.find((i) => i.short_id === `x${n}`).title, tab: `98${n}`, start: Date.now() - (n + 2) * 60_000 });
	setProjects(a.dir);
	ctl("plugins", "fixtures");
	const PSEL = "[data-plugin='roundhouse'][data-ui='project']";
	const panes = () => ctl("tree", PSEL).nodes.filter((n) => n.rect[2] > 0);
	const inPane = (sel) => ctl("tree", `${PSEL} ${sel}`).nodes.filter((n) => n.rect[2] > 0 && n.rect[3] > 0);
	const pwhy = () => `; the Project pane: ${JSON.stringify(ctl("tree", PSEL).nodes).slice(0, 3000)}`;
	onEnd(() => { closeBlock(); for (let i = 0; i < 3 && panes().length; i++) { press(panes()[0]); try { ctl("close"); } catch {} } setProjects(); ctl("resize", ...WIDTHS.ordinary); });
	const seen = [];
	const whole = (what) => {
		const p = panes()[0];
		for (const n of inPane("button")) if (n.rect[0] < p.rect[0] - 0.5 || n.rect[0] + n.rect[2] > p.rect[0] + p.rect[2] + 0.5) seen.push(`${what}: ${n.text} at ${n.rect} outside its pane ${p.rect}`);
		for (const d of inPane(".rhq-dialog")) if (!inside(d.rect, p.rect)) seen.push(`${what}: a dialog at ${d.rect} leaves its pane ${p.rect}`);
	};
	const navRun = () => inPane(".rhq-nav .rhd-button").find((n) => /^Run/.test(n.text ?? ""));
	const dialog = (label) => inPane(`.rhq-dialog[aria-label='${label}']`);
	const button = (sel, text) => inPane(sel).find((n) => n.text === text);
	const closeSheet = async () => {
		if (!inPane(".rhp-sheet").length) return;
		await clickUntil(() => { press(inPane(".rhq-title")[0] ?? inPane(".rhp-sheet")[0], "the sheet"); ctl("key", "Escape"); }, "the sheet closed", () => inPane(".rhp-sheet").length === 0, 10_000, { why: pwhy });
	};
	const inspect = async (title, ready) => {
		await closeSheet();
		await clickUntil(() => press(inPane(".rhp-row").find((n) => n.text.includes(title)), title), `${title} inspected`, () => inPane(".rhq-title").some((n) => n.text === title) && ready(), 30_000, { why: pwhy });
		settle();
	};
	const open = async (label) => {
		await clickUntil(() => press(navRun(), "Run"), `the ${label} dialog`, () => dialog(label).length === 1, 10_000, { why: pwhy });
		settle();
	};
	const cancel = async (label) => {
		await clickUntil(() => press(button(`.rhq-dialog[aria-label='${label}'] .rhp-actions .rhd-button`, "Cancel"), "Cancel"), `${label} cancelled`, () => dialog(label).length === 0, 10_000, { why: pwhy });
	};
	ctl("resize", ...WIDTHS.ordinary);
	settle();
	ctl("type", `"cd ${a.dir}"`);
	ctl("key", "Enter");
	await until("the terminal in the project", () => JSON.stringify(ctl("state")).includes(a.dir), 10_000);
	await until("the project in kv tower's places", () => (data("kv.json")?.tower?.places ?? []).some((p) => p.dir === a.dir), 30_000);
	ctl("plugins", "run", "plugin.roundhouse.project-beside");
	await until("the browser's tree", () => inPane(".rhp-row").some((n) => n.text.includes("WEB-142")), 30_000, { why: pwhy });
	const SIZES = { wide: ["2600", "900"], narrow: ["1200", "800"] }; // about 930 and 430 px of Project pane
	const each = async (states) => {
		for (const theme of ["light", "dark"]) {
			ctl("prefs", "preview", theme === "light" ? "light" : String(ctl("state").theme_dark ?? "dark"));
			ctl("wait", "400");
			if (ctl("state").theme !== theme) seen.push(`the ${theme} theme didn't take: ${ctl("state").theme}`);
			for (const [width, size] of Object.entries(SIZES)) {
				ctl("resize", ...size);
				settle();
				await states((s) => `run-${theme}-${width}-${s}`);
			}
			ctl("prefs", "close");
			ctl("wait", "400");
		}
	};
	// what may start a Run: the epic's dialog at two workers, Edit publication and back, then a lone issue's
	await each(async (name) => {
		await inspect("WEB-142 · Account recovery", () => navRun()?.text === "Run epic…");
		await open("Run epic");
		const counts = inPane(".rhq-dialog .rhq-quiet").map((n) => n.text).join(" | ");
		if (!counts.includes("5 open · 2 ready now · 3 waiting or in flight")) seen.push(`${name("epic")}: counts ${counts}`);
		if (!inPane(".rhq-run-out").some((n) => n.text.includes("Approve the recovery email template"))) seen.push(`${name("epic")}: no outside blocker`);
		await clickUntil(() => press(inPane(".rhq-step .rhd-button[aria-label='More workers']")[0], "More workers"), "two workers", () => inPane(".rhq-step-n").some((n) => n.text === "2"), 10_000, { why: pwhy });
		whole(name("epic"));
		shot(name("epic"));
		await clickUntil(() => press(inPane(".rhq-dialog .rhq-pub-edit")[0], "Edit"), "the publication editor", () => inPane(".rhq-pub-dialog").length === 1, 10_000, { why: pwhy });
		// light, wide and narrow: the plugin reloads under the open editor (as Reload on a paused entry does), the pane mounts
		// again from what it kept, and the editor's Cancel still returns to the Run dialog with its workers, starting nothing
		if (name("").includes("light")) {
			ctl("plugins", "fixtures");
			settle();
			await until("the editor back after the reload", () => inPane(".rhq-pub-dialog").length === 1 && dialog("Run epic").length === 0, 30_000, { why: pwhy });
		}
		await clickUntil(() => press(button(".rhq-pub-dialog .rhp-actions .rhd-button", "Cancel"), "Cancel"), "back to Run epic", () => dialog("Run epic").length === 1, 10_000, { why: pwhy });
		if (!inPane(".rhq-step-n").some((n) => n.text === "2")) seen.push(`${name("epic")}: Edit lost the workers`);
		await cancel("Run epic");
		await inspect("Check launch performance", () => navRun()?.text === "Run issue…");
		await open("Run issue");
		if (inPane(".rhq-step").length) seen.push(`${name("issue")}: a worker stepper on one issue`);
		whole(name("issue"));
		shot(name("issue"));
		await cancel("Run issue");
	});
	// the Run as the loop saves it, two of its sessions running, and the epic's plan the start froze (roundhouse run's freezePlan)
	const RUN = { id: "run1", kind: "epic", issue: "w142", models: { generator: null, evaluator: null }, workers: 2, at,
		plan: { integration: "epic", publish: "merge-request", autoMerge: false, root: true, branch: "feature/WEB-142-account-recovery", base: "main", at } };
	a.put("scopes/w142.json", RUN);
	a.put("plans/w142.json", { ...RUN.plan, epic: "w142", from: { integration: "w142", publish: "w142", autoMerge: "w142" } });
	for (const m of ["a7ks", "b2", "c3", "d4", "e5"]) a.put(`scopes/${m}.json`, { id: "run1", kind: "member", issue: m, of: "w142" });
	// two of its issues claimed and worked on, as the loop leaves them in kata and in its run records
	const manual = () => {
		const k = JSON.parse(readFileSync(join(a.dir, "fake-kata.json"), "utf8"));
		for (const [n, id] of [[1, "a7ks"], [2, "b2"]]) {
			Object.assign(k.issues[id], { owner: "generator", metadata: { ...k.issues[id].metadata, "work.status": "building" } });
			running(a, { runId: `m${n}`, id, title: list.find((i) => i.short_id === id).title, tab: `97${n}`, scope: "run1", start: Date.now() - n * 60_000 });
		}
		writeFileSync(join(a.dir, "fake-kata.json"), JSON.stringify(k));
	};
	manual();
	const runLine = () => inPane(".rhq-run").map((n) => n.text ?? "").join(" ");
	await each(async (name) => {
		// Publication (below the fold at these heights: read whether on screen or not) is the plan the Run froze, read again
		// once the Run showed
		await inspect("WEB-142 · Account recovery", () => runLine().includes("Manual Run · Running · 2/2 workers busy") && ctl("tree", `${PSEL} .rhq-pub`).nodes.map((n) => n.text ?? "").join(" ").includes("Fixed at start"));
		// the issue's own line: in progress, the Run's state once (on the Run line), never "Backlog · Running" beside it
		const status = inPane(".rhq-line span").map((n) => n.text ?? "");
		if (!status.includes("In progress") || inPane(".rhq-line .rhq-now").length) seen.push(`${name("running")}: the status line reads ${status.join(" · ")}`);
		whole(name("running"));
		shot(name("running"));
		await open("Manual Run");
		whole(name("controls"));
		shot(name("controls"));
		await clickUntil(() => press(inPane(".rhq-run-stop")[0], "Stop Run…"), "Stop's confirmation", () => dialog("Stop this Run?").length === 1, 10_000, { why: pwhy });
		// the tree keeps a node's first 240 or so characters: the drain and the hold come first
		const stop = inPane(".rhq-dialog .rhq-text").map((n) => n.text ?? "").join(" ");
		if (!stop.includes("running sessions finish and are kept") || !stop.includes("stays unpublished")) seen.push(`${name("stop")}: the stop copy says ${stop}`);
		whole(name("stop"));
		shot(name("stop"));
		await cancel("Stop this Run?");
	});
	// wide and light: paused, then the merge request's waits apart, then History once it ended
	ctl("prefs", "preview", "light");
	ctl("prefs", "close");
	ctl("resize", ...SIZES.wide);
	settle();
	a.put("scopes/run1.control.1", { revision: 1, paused: true, workers: 2, stopping: false, at });
	await until("paused", () => runLine().includes("Manual Run · Paused"), 30_000, { why: pwhy });
	shot("run-paused");
	rmSync(a.state("scopes/run1.control.1"));
	for (const n of [1, 2]) rmSync(a.state(`runs/m${n}.json`));
	const pr = (wait) => board(a, { merging: [{ id: "w142", title: "WEB-142 · Account recovery", pr: { number: 84, url: "https://example.test/pr/84" }, state: "open", wait, approvers: [], since: Date.now() }] });
	pr("approval");
	await until("awaiting approval", () => runLine().includes("Awaiting approval") && runLine().includes("Merge request !84 · main"), 30_000, { why: pwhy });
	shot("run-approval");
	pr("merge");
	await until("awaiting merge", () => runLine().includes("Awaiting merge"), 30_000, { why: pwhy });
	shot("run-merge");
	board(a, {});
	a.put("scopes/ended/run1.json", { ...RUN, ended: new Date().toISOString(), outcome: { status: "closed", reason: "done" }, spend: { usd: 4.2, unknown: 0, sessions: 6 }, publication: { state: "published", target: "feature/WEB-142-account-recovery into main" } });
	for (const id of ["w142", "a7ks", "b2", "c3", "d4", "e5"]) rmSync(a.state(`scopes/${id}.json`));
	await until("the Run ended", () => !runLine(), 30_000, { why: pwhy });
	await clickUntil(() => press(inPane(".rhq-tab").find((n) => (n.text ?? "").startsWith("History")), "History"), "its History", () => inPane(".rhq-run-hist").some((n) => n.text.startsWith("Manual Run · Merged · 2 workers")), 10_000, { why: pwhy });
	shot("run-history");
	// the dashboard: three regular slots busy beside the Run's two workers, then the loop running the Run alone
	a.put("scopes/w142.json", RUN);
	manual();
	ctl("plugins", "run", "plugin.roundhouse.loops");
	const marks = () => ["", "[data-busy]", "[data-extra]"].map((a) => nodes(`.rhb-marks > i${a}`).length).join("/"); // all/busy/blue
	await until("3/3 and two blue", () => marks() === "5/3/2" && nodes(".rhb-task[data-origin='extra']").length === 2, 30_000, { why });
	await overflow("run-dashboard-mixed", seen);
	shot("run-dashboard-mixed");
	// a regular row keeps the theme's accent where it differs from the extras' blue (light-github), and takes its busy
	// marks' green where the accent is near that blue (Tern's default light and dark themes): it never reads as an extra
	const colors = () => {
		const c = (sel, prop) => ctl("dump", sel).elements[0]?.[prop];
		return { regular: c(".rhb-task:not([data-origin]) .rhb-phase", "color"), extra: c(".rhb-task[data-origin='extra'] .rhb-phase", "color"),
			green: c(".rhb-marks > i[data-busy]", "backgroundColor") };
	};
	for (const theme of ["light", "dark", "light-github"]) {
		ctl("prefs", "preview", theme === "dark" ? String(ctl("state").theme_dark ?? "dark") : theme);
		ctl("prefs", "close");
		settle();
		const { regular, extra, green } = colors();
		if (!regular || regular === extra) seen.push(`${theme}: a regular row's phase is ${regular}, an extra's ${extra}`);
		if ((regular === green) !== (theme !== "light-github")) seen.push(`${theme}: a regular row's phase is ${regular}, the busy marks ${green}`);
		if (theme !== "light") shot(`run-dashboard-mixed-${theme}`);
	}
	ctl("prefs", "preview", "light");
	ctl("prefs", "close");
	settle();
	loop(false);
	for (const n of [1, 2, 3]) rmSync(a.state(`runs/g${n}.json`));
	await until("stopped, two blue", () => marks() === "2/0/2" && nodes(".rhb-quick").some((n) => n.text === "Start"), 30_000, { why });
	shot("run-dashboard-stopped");
	expect(seen).toEqual([]);
}, 300_000);

// The Project block's Queue and Needs you and the inspector's decisions (tern/ui/project/queue.luau, requests.luau,
// decide.luau; test/tern/ui/project/decisions.cases.luau runs what they decide on the fake SDK) in a real Tern, on a project
// like the design's: a running loop with two sessions, a pick a clash holds back, kata blockers, and three requests that
// wait on you (a retry limit, restricted edits to two guarded files, a timed-out question). In a Project pane beside a
// terminal, wide and narrow, light then dark, it draws a shot each (`decide-<theme>-<width>-<state>.png`) of: the Queue, a
// held-back issue inspected, Needs you with the blocked run inspected, the proposal, Approve's and Reject's dialogs, the
// question's dialog and Reply and unblock's, with no button outside the pane at its sides and every dialog inside it;
// then, the requests decided in the tracker, Nothing needs you.
test("the Project's Queue and Needs you draw their lists, a held-back issue and each decision's dialog, wide and narrow, light and dark, no button outside the pane", async () => {
	install();
	const a = await project("ballast");
	owner(a, 3);
	for (const [n, id, role, min] of [[1, "y7hp", "evaluator", 4], [2, "qjvn", "generator", 9]]) running(a, { runId: `r${n}`, id, role, title: id, tab: `99${n}`, start: Date.now() - min * 60_000 });
	board(a, { waits: [{ id: "r9", title: "Retain split ratios across display changes", with: "y7hp", withTitle: "Preserve split positions", why: "both change src/layout.js" }] });
	const now = Date.now(), ago = (m) => new Date(now - m * 60_000).toISOString();
	const ref = (id) => ({ short_id: id, project: "ballast", qualified_id: `ballast#${id}`, status: "open" });
	const issue = (id, title, work, extra = {}) => ({ short_id: id, project: "ballast", qualified_id: `ballast#${id}`, title, status: "open", labels: [], priority: 2, created_at: ago(600), updated_at: ago(60),
		child_counts: { open: 0, total: 0 }, metadata: { "intake.done": "done", ...(work ? { "work.status": work } : {}) }, comments: [], body: `About ${title}.`, ...extra });
	const kid = (p, id, title, work, extra = {}) => issue(id, title, work, { parent: ref(p), ...extra });
	const held = (reason, more = {}) => ({ metadata: { "intake.done": "done", "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human", "work.status_reason": reason, ...more } });
	const question = { decision: "Which shortcut should open project search?", options: [{ answer: "Use ⇧⌘F", consequence: "Keeps the system search shortcut free." },
		{ answer: "Use ⌘K", consequence: "Moves the command menu to a different shortcut." }], recommended: "Use ⇧⌘F", why: "Fewer clashes with the system.", by: "generator", at: ago(7) };
	const list = [
		issue("w142", "WEB-142 · Account recovery", null, { priority: 1, child_counts: { open: 2, total: 2 }, metadata: {} }),
		kid("w142", "a7ks", "Create single-use recovery tokens", "ready"),
		kid("w142", "b2", "Build the recovery form", "ready", { blocked: true, blocked_by: [ref("a7ks")] }),
		kid("w142", "c3", "Connect the form to the recovery API", "ready", { blocked: true, blocked_by: [ref("a7ks"), ref("b2")] }),
		issue("win", "Window restoration", null, { priority: 1, child_counts: { open: 4, total: 4 }, metadata: {} }),
		kid("win", "n601", "Restore windows after a crash without reopening the last active window twice", null, { priority: 0, ...held("retry_limit", { "work.attention_msg": "Three reviews flagged the same duplicate window." }),
			body: "Reopen each project window exactly once. Restore its document, the selected tab and the position of each split.",
			comments: [{ uid: "01C1", handle: "c:aaaa01", author: "evaluator", created_at: ago(50), body: "The last active window appears twice on a cold launch." },
				{ uid: "01C2", handle: "c:aaaa02", author: "roundhouse", created_at: ago(42), body: "roundhouse: 3 reviews sent it back, so it isn't launched again." }] }),
		kid("win", "y7hp", "Preserve split positions", "reviewing", { owner: "evaluator" }),
		kid("win", "qjvn", "Restore the selected tab", null, { owner: "generator", metadata: { "intake.done": "done", "work.status": "building", "work.status_before": "rejected", "work.status_reason": "verification" } }),
		kid("win", "r9", "Retain split ratios across display changes", "ready", { priority: 3 }),
		issue("rel", "Release preparation", null, { priority: 0, child_counts: { open: 3, total: 3 }, metadata: {} }),
		kid("rel", "vs", "Verify release signatures", "ready", { priority: 0 }),
		kid("rel", "rn", "Update release notes", null, { metadata: { "intake.done": "done", "work.status": "rejected", "work.status_reason": "review" } }),
		kid("rel", "wacz", "Document the release checks for signed builds", null, held("approval")),
		issue("v91s", "Choose a shortcut for search", null, { ...held("question", { "work.question": question }),
			comments: [{ uid: "01C3", handle: "c:aaaa03", author: "generator", created_at: ago(7), body: "Decision: Which shortcut should open project search?" }] }),
		issue("k9", "Refresh the troubleshooting guide", null, { metadata: {} }),
	];
	const kata = (issues) => writeFileSync(join(a.dir, "fake-kata.json"), JSON.stringify({ issues: Object.fromEntries(issues.map((i) => [i.short_id, i])) }));
	kata(list);
	a.put("proposals/wacz.json", { id: "wacz", files: ["AGENTS.md", ".roundhouse/config.json"], branch: "roundhouse/wacz", by: "generator", at: ago(18), commit: "0123456789abcdef",
		patch: "diff --git a/AGENTS.md b/AGENTS.md\n--- a/AGENTS.md\n+++ b/AGENTS.md\n@@ -1 +1 @@\n-Check the archive.\n+Verify the signature before uploading the archive.\n"
			+ "diff --git a/.roundhouse/config.json b/.roundhouse/config.json\n--- a/.roundhouse/config.json\n+++ b/.roundhouse/config.json\n@@ -1 +1 @@\n-\"check\": \"bun test\"\n+\"check\": \"bun test && bun run verify-signature\"\n" });
	setProjects(a.dir);
	ctl("plugins", "fixtures");
	const PSEL = "[data-plugin='roundhouse'][data-ui='project']";
	const panes = () => ctl("tree", PSEL).nodes.filter((n) => n.rect[2] > 0);
	const under = (sel) => ctl("tree", `${PSEL} ${sel}`).nodes.filter((n) => n.rect[2] > 0 && n.rect[3] > 0);
	const pwhy = () => `; the Project pane: ${JSON.stringify(ctl("tree", PSEL).nodes).slice(0, 3000)}`;
	onEnd(() => { for (let i = 0; i < 3 && panes().length; i++) { press(panes()[0]); try { ctl("close"); } catch {} } setProjects(); ctl("resize", ...WIDTHS.ordinary); });
	const seen = [];
	const whole = (what) => {
		const p = panes()[0];
		for (const n of under("button")) if (n.rect[0] < p.rect[0] - 0.5 || n.rect[0] + n.rect[2] > p.rect[0] + p.rect[2] + 0.5) seen.push(`${what}: ${n.text} at ${n.rect} outside its pane ${p.rect}`);
		for (const d of under(".rhp-dialog")) if (!inside(d.rect, p.rect)) seen.push(`${what}: the dialog at ${d.rect} leaves its pane ${p.rect}`);
	};
	ctl("resize", ...WIDTHS.ordinary);
	settle();
	ctl("type", `"cd ${a.dir}"`);
	ctl("key", "Enter");
	await until("the terminal in the project", () => JSON.stringify(ctl("state")).includes(a.dir), 10_000);
	await until("the project in kv tower's places", () => (data("kv.json")?.tower?.places ?? []).some((p) => p.dir === a.dir), 30_000);
	ctl("plugins", "run", "plugin.roundhouse.project-beside");
	await until("the Project pane with its three destinations", () => under(".rhp-tab").length === 3 && under(".rhp-tab").some((n) => /Needs you\s*3/.test(n.text)), 60_000, { why: pwhy });
	const tabOf = (label) => under(".rhp-tab").find((n) => n.text.startsWith(label));
	const back = async () => { if (under(".rhp-coll .rhp-back").length) await clickUntil(() => press(under(".rhp-coll .rhp-back")[0]), "back to the list", () => !under(".rhp-coll .rhp-back").length, 10_000, { why: pwhy }); };
	const rowWith = (sel, t) => under(sel).find((n) => n.text.includes(t));
	const dialog = async (button, what, check) => {
		await clickUntil(() => press(under(".rhq-decide .rhd-button").find((n) => n.text.startsWith(button))), what, () => under(".rhq-dialog").length === 1 && check(), 10_000, { why: pwhy });
		settle();
	};
	const cancel = async () => clickUntil(() => press(under(".rhq-dialog .rhd-button").find((n) => n.text === "Cancel")), "the dialog cancelled", () => under(".rhq-dialog").length === 0, 10_000, { why: pwhy });
	const SIZES = { wide: ["2600", "900"], narrow: ["1200", "800"] }; // about 930 and 430 px of Project pane
	for (const theme of ["light", "dark"]) {
		ctl("prefs", "preview", theme === "light" ? "light" : String(ctl("state").theme_dark ?? "dark"));
		ctl("wait", "400");
		if (ctl("state").theme !== theme) seen.push(`the ${theme} theme didn't take: ${ctl("state").theme}`);
		for (const [width, size] of Object.entries(SIZES)) {
			const name = (s) => `decide-${theme}-${width}-${s}`;
			ctl("resize", ...size);
			settle();
			// the Queue: Up next, In flight, Held back
			// a destination keeps its inspector open from the wide pass: narrow, Back first
			await clickUntil(() => press(tabOf("Queue")), `the Queue at the ${width} width`, () => under(".rhq-qrow").length >= 5 || under(".rhp-coll .rhp-back").length > 0, 30_000, { why: pwhy });
			await back();
			settle();
			if (!rowWith(".rhq-qrow", "Verify release signatures")?.text.includes("Implement")) seen.push(`${name("queue")}: the first pick shows no role`);
			whole(name("queue"));
			shot(name("queue"));
			// the held-back pick: why, and what it shares files with
			await clickUntil(() => press(rowWith(".rhq-qrow", "Retain split ratios")), `the held-back issue at the ${width} width`,
				() => under(".rhq-note").some((n) => n.text.includes("Held back")) && under(".rhq-section").some((n) => n.text.includes("Shares files with")), 30_000, { why: pwhy });
			settle();
			whole(name("held"));
			shot(name("held"));
			await back();
			// Needs you: the retry limit inspected
			await clickUntil(() => press(tabOf("Needs you")), `Needs you at the ${width} width`, () => under(".rhq-need").length === 3 || under(".rhp-coll .rhp-back").length > 0, 30_000, { why: pwhy });
			await back();
			await clickUntil(() => press(rowWith(".rhq-need", "Retry limit reached")), `the blocked run at the ${width} width`,
				() => under(".rhq-decide").some((n) => n.text.includes("Reply and unblock")), 30_000, { why: pwhy });
			settle();
			whole(name("needs"));
			shot(name("needs"));
			await dialog("Reply and unblock", `Reply and unblock at the ${width} width`, () => under(".rhq-dialog textarea").length === 1);
			whole(name("unblock"));
			shot(name("unblock"));
			await cancel();
			await back();
			// the proposal, then Approve's and Reject's dialogs
			await clickUntil(() => press(rowWith(".rhq-need", "restricted files")), `the proposal at the ${width} width`, () => under(".rhq-file").length === 2, 30_000, { why: pwhy });
			settle();
			whole(name("proposal"));
			shot(name("proposal"));
			await dialog("Approve", `Approve at the ${width} width`, () => under(".rhq-dialog").some((n) => n.text.includes("Approve both edits?")));
			whole(name("confirm"));
			shot(name("confirm"));
			await cancel();
			await dialog("Reject", `Reject at the ${width} width`, () => under(".rhq-dialog textarea").length === 1);
			whole(name("reject"));
			shot(name("reject"));
			await cancel();
			await back();
			// the timed-out question's dialog
			await clickUntil(() => press(rowWith(".rhq-need", "Which shortcut")), `the question at the ${width} width`, () => under(".rhq-decide").some((n) => n.text.includes("Answer")), 30_000, { why: pwhy });
			await dialog("Answer", `the question's dialog at the ${width} width`, () => under(".rhq-option").length === 3);
			whole(name("question"));
			shot(name("question"));
			await cancel();
			await back();
			await clickUntil(() => press(tabOf("Issues")), "Issues again", () => under(".rhp-row").length > 3, 10_000, { why: pwhy });
		}
		ctl("prefs", "close");
		ctl("wait", "400");
	}
	// every request decided in the tracker: Nothing needs you, apart from a filter's empty list (light, wide)
	ctl("prefs", "preview", "light");
	ctl("wait", "400");
	ctl("resize", ...SIZES.wide);
	settle();
	onEnd(() => ctl("prefs", "close"));
	kata(list.map((i) => (i.metadata?.["work.attention"] ? { ...i, metadata: { ...i.metadata, "work.status": "ready", "work.attention": "ok" } } : i)));
	rmSync(a.state("proposals/wacz.json"));
	await clickUntil(() => press(tabOf("Needs you")), "Needs you", () => under(".rhp-done").length === 1 || under(".rhq-need").length > 0, 10_000, { why: pwhy });
	await until("Nothing needs you", () => under(".rhp-done").some((n) => n.text.includes("Nothing needs you")), 60_000, { why: pwhy });
	settle();
	whole("decide-needs-empty");
	shot("decide-light-wide-needs-empty");
	expect(seen).toEqual([]);
}, 300_000);

// The capacity boost (tern/ui/project/queue.luau's offer, tern/ui/shared/boost.luau's sheet, tern/ui/dashboard/main.luau's
// "+N more?" chip; test/tern/ui/project/boost.cases.luau and test/tern/ui/dashboard/boost.cases.luau run what they decide on
// the fake SDK) in a real Tern, on a project like the design's (docs/redesign/references/capacity.png, queue-batch.png,
// dashboard-boost.png, mixed.png): a running loop with its three regular slots busy, four ready issues, and the loop's offer
// (board.json boost) of two more slots. In a Project pane beside a terminal, wide and narrow, light then dark, a shot each
// (`boost-<theme>-<width>-<state>.png`) of: the Queue's offer, its sheet; then, a batch running (two temporary slots, no
// offer), the Queue's note. In the Dashboard, at an ordinary and a narrow width, light then dark, the amber chip beside the
// three busy and the two blue marks, and its sheet (`boost-dash-<theme>-<width>-<state>.png`). Nothing is added: what Add
// runs is the Luau cases'. No button outside the pane at its sides, every sheet inside it.
test("the capacity boost draws the Queue's offer and its sheet, a batch's note, and the dashboard's chip and sheet, wide and narrow, light and dark, no button outside the pane", async () => {
	install();
	const a = await project("ballast");
	const now = Date.now(), ago = (m) => new Date(now - m * 60_000).toISOString();
	const ref = (id) => ({ short_id: id, project: "ballast", qualified_id: `ballast#${id}`, status: "open" });
	const issue = (id, title, work, extra = {}) => ({ short_id: id, project: "ballast", qualified_id: `ballast#${id}`, title, status: "open", labels: [], priority: 2, created_at: ago(600), updated_at: ago(60),
		child_counts: { open: 0, total: 0 }, metadata: { "intake.done": "done", ...(work ? { "work.status": work } : {}) }, comments: [], body: `About ${title}.`, ...extra });
	const kid = (p, id, title, work, extra = {}) => issue(id, title, work, { parent: ref(p), ...extra });
	const busy = (extra = {}) => ({ owner: "generator", metadata: { "intake.done": "done", "work.status": "building" }, ...extra });
	const list = (batch) => [
		issue("w142", "WEB-142 · Account recovery", null, { priority: 1, child_counts: { open: 3, total: 3 }, metadata: {} }),
		kid("w142", "a7ks", "Create single-use recovery tokens", "ready", batch ? busy() : {}),
		kid("w142", "b2", "Build the recovery form", "ready", { blocked: true, blocked_by: [ref("a7ks")] }),
		kid("w142", "c3", "Connect the form to the recovery API", "ready", { blocked: true, blocked_by: [ref("a7ks"), ref("b2")] }),
		issue("win", "Window restoration", null, { priority: 1, child_counts: { open: 3, total: 3 }, metadata: {} }),
		kid("win", "y7hp", "Preserve split positions", "reviewing", { owner: "evaluator" }),
		kid("win", "qjvn", "Restore the selected tab", null, busy()),
		kid("win", "r9", "Retain split ratios across display changes", "ready", { priority: 3 }),
		issue("rel", "Release preparation", null, { priority: 0, child_counts: { open: 2, total: 2 }, metadata: {} }),
		kid("rel", "vs", "Verify release signatures", "ready", batch ? busy() : { priority: 0 }),
		kid("rel", "hb", "Publish Homebrew formula", null, busy()),
		issue("k9", "Refresh the troubleshooting guide", null, { metadata: { "intake.done": "done", "work.status": "ready" } }),
	];
	const kata = (issues) => writeFileSync(join(a.dir, "fake-kata.json"), JSON.stringify({ issues: Object.fromEntries(issues.map((i) => [i.short_id, i])) }));
	kata(list(false));
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, token: "t", slots: 3, run: 41, continuous: true });
	for (const [n, id, role, min] of [[1, "y7hp", "evaluator", 4], [2, "qjvn", "generator", 9], [3, "hb", "generator", 6]]) running(a, { runId: `r${n}`, id, role, title: id, tab: `99${n}`, start: Date.now() - min * 60_000 });
	const OFFER = { slots: 3, busy: 3, starts: [{ role: "generator", id: "vs", title: "Verify release signatures" }, { role: "generator", id: "a7ks", title: "Create single-use recovery tokens" }],
		waits: [{ id: "r9", title: "Retain split ratios across display changes", why: "both change src/layout.js", with: "vs" }], plan: "00000000000000a7" };
	board(a, { boost: OFFER });
	setProjects(a.dir);
	ctl("plugins", "fixtures");
	const PSEL = "[data-plugin='roundhouse'][data-ui='project']";
	const panes = () => ctl("tree", PSEL).nodes.filter((n) => n.rect[2] > 0);
	const under = (sel) => ctl("tree", `${PSEL} ${sel}`).nodes.filter((n) => n.rect[2] > 0 && n.rect[3] > 0);
	const pwhy = () => `; the Project pane: ${JSON.stringify(ctl("tree", PSEL).nodes).slice(0, 3000)}`;
	onEnd(() => { closeBlock(); for (let i = 0; i < 3 && panes().length; i++) { press(panes()[0]); try { ctl("close"); } catch {} } setProjects(); ctl("prefs", "close"); ctl("resize", ...WIDTHS.ordinary); });
	const seen = [];
	const whole = (what) => {
		const p = panes()[0];
		for (const n of under("button")) if (n.rect[0] < p.rect[0] - 0.5 || n.rect[0] + n.rect[2] > p.rect[0] + p.rect[2] + 0.5) seen.push(`${what}: ${n.text} at ${n.rect} outside its pane ${p.rect}`);
		for (const d of under(".rhx-sheet")) if (!inside(d.rect, p.rect)) seen.push(`${what}: the sheet at ${d.rect} leaves its pane ${p.rect}`);
	};
	ctl("resize", ...WIDTHS.ordinary);
	settle();
	ctl("type", `"cd ${a.dir}"`);
	ctl("key", "Enter");
	await until("the terminal in the project", () => JSON.stringify(ctl("state")).includes(a.dir), 10_000);
	await until("the project in kv tower's places", () => (data("kv.json")?.tower?.places ?? []).some((p) => p.dir === a.dir), 30_000);
	ctl("plugins", "run", "plugin.roundhouse.project-beside");
	await until("the Project pane with its three destinations", () => under(".rhp-tab").length === 3, 60_000, { why: pwhy });
	const tabOf = (label) => under(".rhp-tab").find((n) => n.text.startsWith(label));
	const back = async () => { if (under(".rhp-coll .rhp-back").length) await clickUntil(() => press(under(".rhp-coll .rhp-back")[0]), "back to the list", () => !under(".rhp-coll .rhp-back").length, 10_000, { why: pwhy }); };
	const SIZES = { wide: ["2600", "900"], narrow: ["1200", "800"] }; // about 930 and 430 px of Project pane
	const each = async (states) => {
		for (const theme of ["light", "dark"]) {
			ctl("prefs", "preview", theme === "light" ? "light" : String(ctl("state").theme_dark ?? "dark"));
			ctl("wait", "400");
			if (ctl("state").theme !== theme) seen.push(`the ${theme} theme didn't take: ${ctl("state").theme}`);
			for (const [width, size] of Object.entries(SIZES)) {
				ctl("resize", ...size);
				settle();
				await states((s) => `boost-${theme}-${width}-${s}`);
			}
			ctl("prefs", "close");
			ctl("wait", "400");
		}
	};
	const lead = () => under(".rhq-boost-lead").map((n) => n.text).join("|");
	const sheet = (title) => under(`.rhx-sheet[aria-label='${title}']`);
	// the offer, then its sheet: the plan with each role, what waits, This batch chosen
	await each(async (name) => {
		await clickUntil(() => press(tabOf("Queue")), "the Queue", () => lead().includes("2 more issues can start now") || under(".rhp-coll .rhp-back").length > 0, 30_000, { why: pwhy });
		await back();
		await until("the offer", () => lead() === "2 more issues can start now", 30_000, { why: pwhy });
		if (!under(".rhq-boost .rhq-quiet").some((n) => n.text === "All 3 slots are busy.")) seen.push(`${name("queue")}: no reason under the offer`);
		whole(name("queue"));
		shot(name("queue"));
		await clickUntil(() => press(under(".rhq-boost .rhd-button")[0], "Add 2 slots…"), "the sheet", () => sheet("Add 2 slots?").length === 1, 10_000, { why: pwhy });
		settle();
		const rows = under(".rhx-row").map((n) => n.text).join("|");
		if (!rows.includes("Verify release signatures") || !rows.includes("Implement")) seen.push(`${name("sheet")}: the plan shows ${rows}`);
		if (!under(".rhx-sheet p.rhx-quiet").some((n) => n.text.includes("would wait"))) seen.push(`${name("sheet")}: no wait`);
		if (under(".rhx-mode[aria-checked='true']").map((n) => n.text).join("").indexOf("This batch") !== 0) seen.push(`${name("sheet")}: This batch isn't chosen`);
		whole(name("sheet"));
		shot(name("sheet"));
		await clickUntil(() => press(under(".rhx-sheet .rhx-actions .rhd-button").find((n) => n.text === "Cancel"), "Cancel"), "the sheet cancelled", () => sheet("Add 2 slots?").length === 0, 10_000, { why: pwhy });
	});
	// a batch running: two temporary slots, no offer, only the note
	const lane = (id, issueId) => ({ id, kind: "issue", issue: issueId, batch: true, models: { generator: null, evaluator: null }, plan: { integration: "issue", publish: "merge", base: "main", at: ago(5) }, at: ago(5) });
	a.put("scopes/vs.json", lane("b1", "vs")); // a Run's file is named for its issue
	a.put("scopes/a7ks.json", lane("b2", "a7ks"));
	for (const [n, id, scope] of [[1, "vs", "b1"], [2, "a7ks", "b2"]]) running(a, { runId: `w${n}`, id, title: id, tab: `97${n}`, scope, start: Date.now() - n * 60_000 });
	kata(list(true));
	board(a, {});
	await until("the batch's note", () => lead() === "2 slots for this batch", 60_000, { why: pwhy });
	await each(async (name) => {
		await clickUntil(() => press(tabOf("Queue")), "the Queue", () => lead() === "2 slots for this batch" || under(".rhp-coll .rhp-back").length > 0, 30_000, { why: pwhy });
		await back();
		if (!under(".rhq-boost .rhq-quiet").some((n) => n.text === "Back to 3 when these issues finish or block.")) seen.push(`${name("batch")}: no word on where capacity returns`);
		if (under(".rhq-boost .rhd-button").length) seen.push(`${name("batch")}: a button with nothing behind it`);
		whole(name("batch"));
		shot(name("batch"));
	});
	// the dashboard: the offer beside the three busy marks and the batch's two blue ones
	board(a, { boost: OFFER });
	ctl("plugins", "run", "plugin.roundhouse.loops");
	const marks = () => ["", "[data-busy]", "[data-extra]"].map((s) => nodes(`.rhb-marks > i${s}`).length).join("/"); // all/busy/blue
	await until("3 busy and two blue marks, the chip", () => marks() === "5/3/2" && nodes(".rhb-boost").some((n) => n.text === "+2 more?"), 60_000, { why });
	for (const theme of ["light", "dark"]) {
		ctl("prefs", "preview", theme === "light" ? "light" : String(ctl("state").theme_dark ?? "dark"));
		ctl("wait", "400");
		for (const [width, size] of Object.entries(DASH)) {
			const name = (s) => `boost-dash-${theme}-${width}-${s}`;
			ctl("resize", ...size);
			settle();
			await until("the chip", () => nodes(".rhb-boost").length === 1, 30_000, { why });
			await overflow(name("chip"), seen);
			shot(name("chip"));
			await clickUntil(() => press(nodes(".rhb-boost")[0], "+2 more?"), "the sheet", () => nodes(".rhx-sheet[aria-label='Add 2 slots to ballast?']").length === 1, 10_000, { why });
			settle();
			if (nodes(".rhx-mode[aria-checked='true']").map((n) => n.text).join("").indexOf("This batch") !== 0) seen.push(`${name("sheet")}: This batch isn't chosen`);
			const dlg = nodes(".rhx-sheet")[0].rect, root = nodes(".rhd")[0].rect;
			if (!inside(dlg, root)) seen.push(`${name("sheet")}: the sheet at ${dlg} leaves the dashboard ${root}`);
			shot(name("sheet"));
			await clickUntil(() => press(nodes(".rhx-sheet .rhx-actions .rhd-button").find((n) => n.text === "Cancel"), "Cancel"), "the sheet cancelled", () => nodes(".rhx-sheet").length === 0, 10_000, { why });
		}
		ctl("prefs", "close");
		ctl("wait", "400");
	}
	expect(seen).toEqual([]);
}, 300_000);
