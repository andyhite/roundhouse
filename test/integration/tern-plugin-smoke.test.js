// What only a real Tern shows of the plugin, in the full check's one Tern (test/integration/tern-harness.js: one `tern daemon`, one
// `tern serve`): the installed copy loads as the one package, with its blocks (loops, project), its tool and its five UI
// entries (dashboard, indicator, overview, project, sidebar; no capabilities) and no problems; the block's pane mounts the
// native dashboard (tern/ui/dashboard) with no grants, fresh and again after the plugin reloads (which leaves one status
// bar indicator and no status-line segment), and draws each page at an ordinary, an intermediate and a narrow width with
// no button outside its region; closing the pane leaves no mount while the host keeps running; the same package's sidebar
// panel, status bar indicator and overview open or act on the block; and Open Project Beside splits Project panes beside a
// terminal, each its own through a reload. What a page shows and what a control runs are the Luau cases'
// (test/tern/**/*.cases.luau). Its tests run in order and share one window (tests 2 to 4 share the block and its project).
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { board, clickUntil, ctl, data, ends, mount, nodes, onEnd, owner, pausedCard, plugin, press, project, revivals, run, running, setNav, setProjects, shot, start, stop, test, until } from "./tern-harness.js";
import { BOARD } from "../../src/config/load.js";
import { issueTree, issueView } from "../../src/tower/issues.js";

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
// where the dashboard is: the rail's current entry, or the narrow jump menu's label
const where = () => (nodes(".rhd-entry[aria-current='page']")[0] ?? nodes(".rhd-jump")[0])?.text ?? "";
// No button outside the dashboard's box at its sides (a page scrolls, so its height is its own): a head row too wide for
// its block once pushed Add project off its right edge, where no click reaches it. And every row's line keeps its parts
// (badge, id, title) apart: with no rule of dashboard.css reaching them they ran together ("a1Alpha at work"), which no
// clipping check sees.
const overflow = (name, seen) => {
	const b = nodes(".rhd")[0]?.rect;
	if (!b) return seen.push(`${name}: no dashboard drawn`);
	for (const n of nodes("button")) if (n.rect[0] < b[0] - 0.5 || n.rect[0] + n.rect[2] > b[0] + b[2] + 0.5) seen.push(`${name}: ${n.text} at ${n.rect} outside the dashboard ${b}`);
	const parts = nodes(".rhs-line > *"); // the tree lists nodes flat: a line's parts are the ones inside its box
	for (const line of nodes(".rhs-line")) {
		const own = parts.filter((p) => inside(p.rect, line.rect));
		for (let i = 1; i < own.length; i++) {
			const [a, c] = [own[i - 1].rect, own[i].rect];
			if (c[1] < a[1] + a[3] && a[1] < c[1] + c[3] && c[0] - (a[0] + a[2]) < 3) seen.push(`${name}: "${own[i - 1].text}" and "${own[i].text}" run together in a row`);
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
	running(a, { runId: "a1", id: "a1", title: "Alpha at work on a title far too long for a narrow card to show whole", model: "anthropic/claude-sonnet-5-5:high", tab: "999" });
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
		par: { short_id: "par", title: "Rework the parser and every caller of it across the tool", status: "open", labels: [], priority: 1, created_at: at, updated_at: at, metadata: { "work.status": "triage" }, child_counts: { open: 1, total: 1 } },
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
// pane mounts the native dashboard, with no grants in the temp config, and draws the Overview. At an ordinary and a
// narrow width it draws Overview, Stop's strip, a project's Sessions (inspector open), Needs you (a question, then a
// proposal selected), Issues (a sheet open), Board, Feed, Add project and Settings, a shot each, with no button outside
// the dashboard; every fault of every page is named once at the end. It stays open (tests 3 and 4 go on from it).
test("the block's pane mounts the native dashboard on a fresh open and draws each page at an ordinary, an intermediate and a narrow width, no button outside it", async () => {
	alpha = await world("alpha");
	setProjects(alpha.dir);
	expect(data("kv.json")?.dashboard).toBeUndefined();
	const tabsBefore = ctl("state").tabs.length;
	ctl("plugins", "fixtures");
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await until("the dashboard with the project and its session", () => {
		const t = nodes(":is(.rhd-card-top, .rhs-go, .rhd-entry)").map((n) => n.text).join(" ");
		return t.includes("alpha") && t.includes("Alpha at work");
	}, 30_000, { why });
	// opened in a tab of its own, as that tab's only pane: not split off the pane the command was run in
	const { tabs } = ctl("state");
	expect(tabs.length).toBe(tabsBefore + 1);
	expect(tabs.filter((t) => t.active).map((t) => t.panes)).toEqual([1]);
	expect(mount()).not.toBeNull();
	const seen = [];
	for (const [width, size] of Object.entries(DASH_MID)) {
		const wide = width !== "narrow"; // 900 px still draws the rail and the side-by-side lists
		const at = (what) => `${width} ${what}`;
		ctl("resize", ...size);
		settle();
		await until(`the Overview at the ${width} width`, () => where().startsWith("Overview") && nodes(".rhd-card-top").length === 1, 20_000, { why });
		if ((nodes(".rhd-entry").length >= 3) !== wide) seen.push(`${width}: ${nodes(".rhd-entry").length} rail entries drawn`);
		if ((nodes(".rhd-jump").length === 1) === wide) seen.push(`${width}: the jump menu ${wide ? "drawn" : "missing"}`);
		settle();
		overflow(at("overview"), seen);
		if (!nodes(".rhs-line").some((n) => n.text.includes("Alpha at work"))) seen.push(`${width}: no session row on the Overview`);
		shot(`dashboard-${width}-overview`);
		// Stop asks in place; Cancel closes it, sending nothing
		await clickUntil("[data-ui='dashboard'] .rhd-card .rhd-button[data-variant='danger']", `Stop's strip at the ${width} width`, () => nodes(".rhd-confirm .rhd-button").length === 3, 10_000, { why });
		settle();
		overflow(at("stop"), seen);
		shot(`dashboard-${width}-stop`);
		await clickUntil("[data-ui='dashboard'] .rhd-confirm .rhd-button", "Cancel closed it", () => nodes(".rhd-confirm").length === 0, 10_000);
		expect(existsSync(join(alpha.dir, ".git/roundhouse/loop.lock/owner.json"))).toBe(true); // nothing stopped
		// the project's page, its Sessions tab, then a session's inspector (beside the cards, or in their place under Back)
		await clickUntil("[data-ui='dashboard'] .rhd-card-top", `the project's page at the ${width} width`, () => nodes(".rhd-tab").length === 5, 10_000, { why });
		// the inspector the first width left open is kept (selection and open sheet stay per project): narrow, it hides the cards, so Back first
		await clickUntil("[data-ui='dashboard'] .rhd-tab:nth-child(1)", `its Sessions at the ${width} width`, () => nodes(".rhx-card").some((n) => n.text.includes("Alpha at work")) || (nodes(".rhi-back").length && (ctl("click", "[data-ui='dashboard'] .rhi-back"), false)), 20_000, { why });
		settle();
		overflow(at("sessions"), seen);
		shot(`dashboard-${width}-sessions`);
		await clickUntil("[data-ui='dashboard'] .rhx-group .rhx-card:first-child", `a session's inspector at the ${width} width`, () => nodes(".rhi-sheet .rhx-facts").length > 0, 10_000, { why });
		settle();
		overflow(at("inspector"), seen);
		if ((nodes(".rhx-list").length === 1) !== wide) seen.push(`${width}: the cards ${wide ? "missing beside" : "drawn under"} the inspector`);
		shot(`dashboard-${width}-session`);
		// Needs you: the question's item with its reply field, then the proposal's (its diff), each beside the list or under Back
		await clickUntil("[data-ui='dashboard'] .rhd-tab:nth-child(2)", `its Needs you at the ${width} width`, () => text(".rhd-tab-body").includes("Name the command"), 10_000, { why });
		const row = (t) => nodes(".rhn-row").find((n) => n.text.includes(t));
		const item = async (t, inItem) => {
			await until(`${t} listed`, () => row(t) || (nodes(".rhn-item .rhi-back").length && (ctl("click", "[data-ui='dashboard'] .rhn-item .rhi-back"), false)), 10_000, { why });
			await clickUntil(() => press(row(t)), `${t}'s item at the ${width} width`, () => text(".rhn-item").includes(inItem), 10_000, { why });
		};
		await item("Name the command", "Should the new command");
		await until("its reply field", () => nodes(".rhn-item .rhi-input").length >= 1, 10_000, { why });
		settle();
		overflow(at("question"), seen);
		shot(`dashboard-${width}-needs-question`);
		await item("Fix the check wording", "AGENTS.md");
		settle();
		overflow(at("proposal"), seen);
		shot(`dashboard-${width}-needs-proposal`);
		// Issues, under Priority: the tree, then a sheet (beside the list, or in its place under Back)
		await clickUntil("[data-ui='dashboard'] .rhd-tab:nth-child(3)", `its Issues at the ${width} width`, () => nodes(".rhi-head").length === 1 || (nodes(".rhi-back").length && (ctl("click", "[data-ui='dashboard'] .rhi-back"), false)), 10_000, { why });
		await clickUntil("[data-ui='dashboard'] .rhi-seg-b:nth-child(2)", `the tree at the ${width} width`, () => nodes(".rhi-row").some((n) => n.text.includes("Rework the parser")), 20_000, { why });
		settle();
		overflow(at("issues"), seen);
		shot(`dashboard-${width}-issues`);
		await clickUntil(() => press(nodes(".rhi-row").find((n) => n.text.includes("Split the lexer out")) ?? nodes(".rhi-row")[0]), `the sheet at the ${width} width`, () => nodes(".rhi-comment").some((n) => n.text.includes("Plan: move")), 30_000, { why });
		settle();
		overflow(at("issue sheet"), seen);
		if ((nodes(".rhi-list").length === 1) !== wide) seen.push(`${width}: the list ${wide ? "missing beside" : "drawn under"} the sheet`);
		shot(`dashboard-${width}-issue`);
		// Board: its columns (narrow, an open sheet hides them: Back brings them), then Feed
		await clickUntil("[data-ui='dashboard'] .rhd-tab:nth-child(4)", `its Board at the ${width} width`, () => nodes(".rhb-col").length === 9 || (nodes(".rhi-back").length && (ctl("click", "[data-ui='dashboard'] .rhi-back"), false)), 10_000, { why });
		settle();
		overflow(at("board"), seen);
		shot(`dashboard-${width}-board`);
		await clickUntil("[data-ui='dashboard'] .rhd-tab:nth-child(5)", `its Feed at the ${width} width`, () => nodes(".rhfd-entry").length === 50 && nodes(".rhfd-canvas").length === 2, 20_000, { why });
		settle();
		overflow(at("feed"), seen);
		shot(`dashboard-${width}-feed`);
		// Add project and Settings, through their palette commands (the head's buttons are the Luau cases')
		ctl("plugins", "run", "plugin.roundhouse.add");
		await until(`Add project at the ${width} width`, () => where().startsWith("Add project") && nodes("[aria-label='Add project']").length > 0, 10_000, { why });
		await until("its choices in", () => nodes(".sf-select-v").length === 1 && !nodes(".sf-select-v")[0].text.startsWith("Looking"), 30_000, { why });
		settle();
		overflow(at("add project"), seen);
		shot(`dashboard-${width}-add`);
		ctl("plugins", "run", "plugin.roundhouse.settings");
		await until(`Settings at the ${width} width`, () => where().startsWith("Settings") && nodes(".rhf-row").length > 10, 30_000, { why });
		settle();
		overflow(at("settings"), seen);
		shot(`dashboard-${width}-settings`);
		ctl("plugins", "run", "plugin.roundhouse.loops");
	}
	expect(seen).toEqual([]);
}, 240_000);

// A plugin reload in the temp Tern (serve's session loads the fixtures again): the pane's mount ends and mounts again on
// the same entry and tab, with a draft typed in Needs you's reply field back in it.
test("after the plugin reloads the block's pane mounts the dashboard again on the same page, with a typed draft back", async () => {
	ctl("resize", ...DASH.ordinary);
	await until("the Overview", () => where().startsWith("Overview") && nodes(".rhd-card-top").length === 1, 20_000, { why });
	await clickUntil("[data-ui='dashboard'] .rhd-card-top", "the project's page", () => nodes(".rhd-tab").length === 5, 10_000, { why });
	await clickUntil("[data-ui='dashboard'] .rhd-tab:nth-child(2)", "Needs you", () => text(".rhd-tab-body").includes("Name the command"), 10_000, { why });
	await clickUntil(() => press(nodes(".rhn-row").find((n) => n.text.includes("Name the command"))), "the question's reply field", () => nodes(".rhn-item .rhi-input").length >= 1, 10_000, { why });
	ctl("click", "[data-ui='dashboard'] .rhn-item .rhi-input");
	ctl("type", "Sync-then-pull");
	settle();
	const tabs = ctl("state").tabs.length;
	ctl("plugins", "fixtures");
	await until("the pane's mount drawn again on Needs you", () => nodes(".rhd-tab").length === 5 && nodes(".rhd-tab[aria-selected='true']")[0]?.text.startsWith("Needs you"), 30_000, { why });
	await until("the draft back in its field", () => (nodes(".rhn-item .rhi-input")[0]?.value ?? nodes(".rhn-item .rhi-input")[0]?.text ?? "").includes("Sync-then-pull"), 20_000, { why: () => `; the field: ${JSON.stringify(nodes(".rhn-item .rhi-input")[0])}${why()}` });
	expect(ctl("state").tabs.length).toBe(tabs); // the same pane, no new one
	shot("dashboard-reloaded");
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
	expect(existsSync(join(alpha.dir, ".git/roundhouse/loop.lock/owner.json"))).toBe(true);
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
const verticalTabs = () => {
	if (ctl("state").tab_orientation !== "vertical") { // the sidebar's slot shows with vertical tabs
		ctl("plugins", "run", "toggle_tab_orientation");
		onEnd(() => ctl("plugins", "run", "toggle_tab_orientation"));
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
	await until("the sidebar mounted with the session and the question", () => {
		const t = sidebar()?.text ?? "";
		return t.includes("Sidebar at work") && t.includes("Name the sidebar");
	}, 20_000, { why: () => `; the sidebar: ${JSON.stringify(sidebar())}` });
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
	await until("the block opened on the question", () => where().startsWith("Needs you") && text(".rhn-item").includes("left or right?"), 30_000, { retry: true, why });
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
	await until("Stop opened the block's own strip", () => nodes(".rhd-confirm .rhd-button").length >= 2, 30_000, { retry: true, why });
	expect(pop("overview")).toBeNull();
	settle();
	shot("statusbar-stop");
	ctl("click", "[data-ui='dashboard'] .rhd-confirm .rhd-button"); // Cancel: nothing stops
	await until("the strip gone", () => nodes(".rhd-confirm").length === 0, 5_000);
	expect(existsSync(join(a.dir, ".git/roundhouse/loop.lock/owner.json"))).toBe(true); // the loop's still there
}, 120_000);

// The block taking the entry points (tern/host/dashboard.luau's window actions; test/tern/ui/dashboard/entry-points.cases.luau and
// test/tern/ui/dashboard/restore.cases.luau run them on the fake SDK) in a real Tern, through the packaged copies: at an ordinary and a
// narrow width, roundhouse's palette commands (Open overview, Stop all, Settings, Add project…, Find…, Go to project) and the
// sidebar's press on a running session open the block on their target; its keys help (the dock's ? and the key) and Stop
// all's strip draw whole (a shot each, `routes-*.png`, and the help again in the dark theme); a draft typed in Needs you
// comes back when the pane closes and the block opens again. (The right-click menus are Tern's own, drawn on the press the
// Luau cases make: `tern ctl`'s right-click reaches no contextmenu binding in serve.)
test("the block takes the entry points: roundhouse's palette and the sidebar open it on their target, its help draws, and a draft comes back", async () => {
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
		await until(`Open overview opened the block at the ${width} width`, () => mount() && where().startsWith("Overview") && nodes(".rhd-card-top").length === 1, 30_000, { why });
		command("stop-all");
		await until(`Stop all's strip at the ${width} width`, () => nodes(".rhd-confirm .rhd-button").length >= 2, 10_000, { why });
		settle();
		whole(".rhd-confirm .rhd-button", "Stop all");
		shot(`routes-${width}-stop-all`);
		await clickUntil("[data-ui='dashboard'] .rhd-confirm .rhd-button", "Cancel closed it", () => nodes(".rhd-confirm").length === 0, 10_000);
		expect(existsSync(join(a.dir, ".git/roundhouse/loop.lock/owner.json"))).toBe(true); // nothing stopped
		command("settings");
		await until(`Settings at the ${width} width`, () => where().startsWith("Settings"), 10_000, { why });
		command("add");
		await until(`Add project at the ${width} width`, () => where().startsWith("Add project") && nodes("[aria-label='Add project']").length > 0, 10_000, { why });
		// Find…: a project row opens its page
		command("loops");
		await until("the Overview again", () => where().startsWith("Overview") && nodes(".rhd-card-top").length === 1, 10_000, { why });
		command("find");
		ctl("type", "routealpha");
		ctl("wait", "300");
		ctl("key", "Enter");
		await until(`Find opened the project's page at the ${width} width`, () => text(".rhd-page-name") === "routealpha", 20_000, { why });
		command("loops");
		await until("the Overview", () => where().startsWith("Overview"), 10_000, { why });
		// the keys help: the dock's ?, then the key; Escape closes it, the block stays
		await clickUntil("[data-ui='dashboard'] .rhd-dock [aria-label='Keys']", `the keys help at the ${width} width`, () => nodes(".rhd-help .rhd-help-row").length > 3, 10_000, { why });
		settle();
		whole(".rhd-help :is(.rhd-help-row, .rhd-button)", "help");
		shot(`routes-${width}-help`);
		await clickUntil(() => ctl("key", "Escape"), "Escape closed the help", () => nodes(".rhd-help").length === 0 && mount(), 10_000, { why });
		await clickUntil(() => ctl("key", "?"), "the ? key drew the help", () => nodes(".rhd-help .rhd-help-row").length > 3, 10_000, { why });
		await clickUntil(() => ctl("key", "Escape"), "closed again", () => nodes(".rhd-help").length === 0, 10_000);
		closeBlock();
		await closed();
		// the sidebar's press on the running session: the block on its Sessions tab with it selected
		ctl("plugins", "run", "plugin.roundhouse.toggle");
		await until("the sidebar", () => ctl("tree", "[data-ui='sidebar'] .rhs-go").nodes.some((n) => n.text.includes("Route the entry points")), 20_000);
		await clickUntil(() => press(ctl("tree", "[data-ui='sidebar'] .rhs-go").nodes.find((n) => n.text.includes("Route the entry points")), "the sidebar's row"),
			`the session selected in the block at the ${width} width`, () => mount() && (width === "ordinary" ? nodes(".rhx-card[aria-selected='true']").some((n) => n.text.includes("Route the entry points"))
			: nodes(".rhi-back").length === 1 && text(".rhi-sheet").includes("Route the entry points")), 30_000, { why: () => `; the tab: ${text(".rhd-tab[aria-selected='true']")}${why()}` });
		settle();
		shot(`routes-${width}-session`);
		closeBlock();
		await closed();
		ctl("plugins", "run", "plugin.roundhouse.toggle");
	}
	// Go to project: the focused terminal pane's directory, a listed project's: its page opens
	ctl("resize", ...DASH.ordinary);
	settle();
	ctl("type", `"cd ${a.dir}"`);
	ctl("key", "Enter");
	await until("the terminal in the project", () => JSON.stringify(ctl("state")).includes(a.dir), 10_000);
	command("open-project");
	await until("Go to project opened its page", () => mount() && text(".rhd-page-name") === "routealpha", 20_000, { why });
	// a draft typed in Needs you, back when the pane closes and the block opens again; then the help in the dark theme
	await clickUntil("[data-ui='dashboard'] .rhd-tab:nth-child(2)", "Needs you", () => nodes(".rhn-row").some((n) => n.text.includes("Pick a route")), 20_000, { why });
	await clickUntil(() => press(nodes(".rhn-row").find((n) => n.text.includes("Pick a route")), "rq's row"), "rq's reply field", () => nodes(".rhn-item textarea").length === 1, 10_000, { why });
	const draft = () => nodes(".rhn-item textarea")[0]?.value ?? nodes(".rhn-item textarea")[0]?.text ?? "";
	await clickUntil(() => { press(nodes(".rhn-item textarea")[0], "rq's reply field"); ctl("type", "Left-then-right"); }, "the draft typed", () => draft().includes("Left-then-right"), 10_000, { why });
	settle();
	closeBlock();
	await closed();
	command("loops");
	// Open overview shows the Overview; the draft is kept with its item on the project's Needs you page
	await until("the Overview", () => where().startsWith("Overview") && nodes(".rhd-card-top").length === 1, 20_000, { why });
	await clickUntil("[data-ui='dashboard'] .rhd-card-top", "the project's page", () => nodes(".rhd-tab").length === 5, 10_000, { why });
	await clickUntil("[data-ui='dashboard'] .rhd-tab:nth-child(2)", "the draft back in its field", () => draft().includes("Left-then-right"), 30_000, { why: () => `; the field: ${JSON.stringify(nodes(".rhn-item textarea")[0])}${why()}` });
	const dark = ctl("state").theme_dark;
	command("loops");
	await until("the Overview", () => where().startsWith("Overview"), 10_000, { why });
	await clickUntil("[data-ui='dashboard'] .rhd-dock [aria-label='Keys']", "the keys help", () => nodes(".rhd-help .rhd-help-row").length > 3, 10_000, { why });
	if (dark) {
		ctl("prefs", "preview", String(dark));
		ctl("wait", "400");
		shot("routes-ordinary-help-dark");
		ctl("prefs", "close");
	}
	expect(seen).toEqual([]);
}, 300_000);

// Roundhouse: Open Project Beside (tern/window/main.luau; test/tern/window/project-beside.cases.luau and
// test/tern/ui/project/project.cases.luau run it and the Project block on the fake SDK) in a real Tern, through the packaged
// copy: from a terminal in a listed project whose loop is stopped, it splits a Project pane beside the terminal in the same
// tab (the terminal stays, focused), which draws the project's issue tree from its tracker, then the selected issue's sheet
// (its narrow layout: the sheet in the list's place, with Back), at an ordinary and a narrow window width and in the
// dark theme (a shot each, `project-*.png`), with no button outside the pane. A second Project pane on the same checkout
// keeps its own filter while the first keeps a typed draft, both back after the plugin reloads; Open overview still opens
// the dashboard in a tab of its own.
test("Open Project Beside splits Project panes beside a terminal on a stopped project's issues, each its own through a reload, and the dashboard still opens in a tab of its own", async () => {
	install();
	const a = await project("kiteproj");
	const at = new Date().toISOString();
	const issue = (id, title, extra = {}) => ({ short_id: id, title, status: "open", labels: [], priority: 2, created_at: at, updated_at: at, child_counts: { open: 0, total: 0 },
		metadata: { "work.status": "ready" }, comments: [], ...extra });
	writeFileSync(join(a.dir, "fake-kata.json"), JSON.stringify({ issues: {
		e1: issue("e1", "Restore windows after a crash", { priority: 1, child_counts: { open: 2, total: 2 } }),
		k1: issue("k1", "Reopen each window exactly once", { parent: { short_id: "e1", status: "open" }, body: "Reopen each project window exactly once." }),
		k2: issue("k2", "Keep the split positions of every pane across a restart, including the ones in background tabs", { parent: { short_id: "e1", status: "open" } }),
		k3: issue("k3", "Publish the Homebrew formula", { priority: 3, metadata: { "work.status": "triage" } }),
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
// Window restoration opened by a double-click, then Session layout inside it: wide the native drawing, a card clicked
// where the tower's layout places it; narrow the stacked list, opened by its Open), the Tree with an issue's sheet and its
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
	// where the tower lays out each level's cards (src/tower/graph.js, deterministic on the same issues): a wide click
	// lands on a card by its place in the drawing
	const g = issueView(a.dir, issueTree(list.filter((i) => i.status !== "closed"), list.filter((i) => i.status === "closed"), { ready: [], notReady: [] }, Date.now(), BOARD.doneDays),
		null, () => null, BOARD, Date.now());
	const levelOf = (id) => g.graph.levels.find((l) => (id ? g.rows[l.at - 1]?.issue === id : l.at === 0));
	const cardAt = (level, id) => {
		const d = under(".rhg-draw")[0], c = levelOf(level).cards.find((x) => x.at && g.rows[x.at - 1].issue === id);
		if (!d || !c) throw new Error(`no ${id} drawn at ${level || "the top"}`);
		return [String(d.rect[0] + 24 + c.x * 256 + 60), String(d.rect[1] + 24 + c.y * 148 + 20)];
	};
	const crumbs = () => under(".rhg-crumb").map((n) => n.text).join(" > ");
	const item = (title) => { const t = under(".rhg-item .rhg-title").find((n) => n.text === title); return t && under(".rhg-item").find((n) => inside(t.rect, n.rect)); };
	const openOf = (title) => { const it = item(title); return under(".rhg-item .rhg-link").find((n) => it && inside(n.rect, it.rect)); };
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
				settle();
				whole(name("graph-inspect"));
				shot(name("graph-inspect"));
				await clickUntil(() => ctl("dblclick", ...cardAt(null, "win")), `Window restoration opened at the ${width} width`, () => crumbs() === "ballast > Window restoration", 10_000, { why: pwhy });
				settle();
				whole(name("graph-epic"));
				shot(name("graph-epic"));
				await clickUntil(() => ctl("dblclick", ...cardAt("win", "lay")), `Session layout opened at the ${width} width`, () => crumbs().endsWith("Session layout"), 10_000, { why: pwhy });
			} else {
				await clickUntil(() => press(item("Window restoration"), "Window restoration's card"), `Window restoration inspected in the Graph at the ${width} width`,
					() => under(".rhp-sheet .rhq-title").some((n) => n.text.includes("Window restoration")), 10_000, { why: pwhy });
				settle();
				whole(name("graph-inspect"));
				shot(name("graph-inspect"));
				await clickUntil(() => press(under(".rhp-back")[0], "Back"), "Back to the Graph", () => under(".rhg-item").length > 0, 10_000, { why: pwhy });
				await clickUntil(() => press(openOf("Window restoration"), "Window restoration's Open"), `Window restoration opened at the ${width} width`, () => crumbs() === "ballast > Window restoration", 10_000, { why: pwhy });
				settle();
				whole(name("graph-epic"));
				shot(name("graph-epic"));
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
				() => under(".rhq-crit").length === 3 && under(".rhq-tab").some((n) => n.text.includes("History") && n.text.includes("6")), 30_000, { why: pwhy });
			settle();
			whole(name("inspector"));
			shot(name("inspector"));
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
			await clickUntil(() => press(tab("Issue")), `n601's Issue again at the ${width} width`, () => under(".rhq-crit").length === 3, 10_000, { why: pwhy });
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
	// Type again (Escape clears the field first) while it doesn't hold the query: under load a press and its keys can land
	// while the pane remounts after a Reload or before the field has focus, and then type nowhere with no Reload to redo them.
	let typed = 0;
	await until("no match", () => {
		if (under(".rhp-empty").some((n) => n.text.includes("No issues match"))) return true;
		const field = under(".rhp-search")[0];
		if (field && Date.now() - typed > 2000 && !(field.value ?? field.text ?? "").includes("nothing like this")) {
			press(field, "the search field");
			ctl("key", "Escape");
			ctl("type", '"nothing like this"');
			typed = Date.now();
		}
		return false;
	}, 10_000, { why: pwhy });
	expect(under(".rhp-empty .rhd-button").length).toBe(1); // Clear search
	shot("browser-no-match");
	await clickUntil(() => press(under(".rhp-empty .rhd-button")[0], "Clear search"), "the search cleared", () => under(".rhp-row").length > 5, 10_000, { why: pwhy });
	writeFileSync(join(a.dir, "fake-kata.json"), JSON.stringify({ issues: {} }));
	await until("no issues", () => under(".rhp-empty").some((n) => n.text.includes("No issues yet")), 60_000, { why: pwhy });
	expect(under(".rhp-empty .rhd-button").length).toBe(0);
	shot("browser-empty");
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
	a.put("proposals/wacz.json", { id: "wacz", files: ["AGENTS.md", ".roundhouse.json"], branch: "roundhouse/wacz", by: "generator", at: ago(18), commit: "0123456789abcdef",
		patch: "diff --git a/AGENTS.md b/AGENTS.md\n--- a/AGENTS.md\n+++ b/AGENTS.md\n@@ -1 +1 @@\n-Check the archive.\n+Verify the signature before uploading the archive.\n"
			+ "diff --git a/.roundhouse.json b/.roundhouse.json\n--- a/.roundhouse.json\n+++ b/.roundhouse.json\n@@ -1 +1 @@\n-\"check\": \"bun test\"\n+\"check\": \"bun test && bun run verify-signature\"\n" });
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
