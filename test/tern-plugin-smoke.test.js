// What only a real Tern shows of the plugin, in the full check's one Tern (test/tern-harness.js: one `tern daemon`, one
// `tern serve`): the installed copy loads and finds its tool, and the block draws each of its views, shot at an
// ordinary and a narrow width, with no head-row or confirm-strip control clipped (wny7: a head row too wide for its
// block pushed Add project off its right edge, where no click reaches it). What a view shows and what a control runs
// are the Luau cases' (test/luau/cases-*.luau). Its tests run in order and share one window.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { activeView, board, classed, ctl, ends, onEnd, owner, plugin, project, run, running, setProjects, shot, shown, showView, start, stop, test, until, within } from "./tern-harness.js";

beforeAll(start);
afterEach(ends);
afterAll(stop);

test("tern plugin install of the package loads roundhouse ready, with its block, its tool and no problems", () => {
	expect(run(["tern", "plugin", "install", plugin]).code).toBe(0);
	// serve's own session runs the plugin below: a second host half here would supervise the same kv's loops too
	onEnd(() => run(["tern", "plugin", "remove", "roundhouse"]));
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
}, 30_000);

// The focused block's regions: its main region (the head row is its first child) and its dock (the bar, and an open
// confirm strip above it).
const regions = () => {
	const pane = within(ctl("tree").tree, "tn-pane").find((n) => classed(n, "on"));
	const main = within(pane, "sf-main")[0], dock = within(pane, "sf-dock")[0];
	if (!main?.children?.length || !dock) throw new Error("the focused pane shows no Roundhouse block");
	return { main, head: main.children[0], dock };
};
const inside = (r, box) => r[0] >= box[0] - 0.5 && r[1] >= box[1] - 0.5 && r[0] + r[2] <= box[0] + box[2] + 0.5 && r[1] + r[3] <= box[1] + box[3] + 0.5;
// The head-row and dock controls clipped: each button not wholly inside its region's box (the main region, or the
// dock), or whose label isn't wholly inside the button, named with its rect and the box it overflows.
const clipped = () => {
	const { main, head, dock } = regions(), out = [];
	for (const [where, root, box] of [["head row", head, main.rect], ["dock", dock, dock.rect]]) {
		for (const b of within(root, "sf-button")) {
			const label = within(b, "sf-btn-label")[0];
			const name = label?.text ?? b.title ?? "?";
			if (!inside(b.rect, box)) out.push(`${where} ${name} at ${b.rect} outside ${box}`);
			else if (label && !inside(label.rect, b.rect)) out.push(`${where} ${name}'s label at ${label.rect} outside its button at ${b.rect}`);
		}
		// Project mode's trail: each crumb inside the box (its labels are asserted whole where it is drawn)
		for (const c of within(root, "bc-crumb")) {
			if (!inside(c.rect, box)) out.push(`${where} crumb ${within(c, "bc-lbl")[0]?.text ?? "?"} at ${c.rect} outside ${box}`);
		}
	}
	return out;
};
// The labels of the buttons in the head row, or in the dock.
const buttons = (where) => within(regions()[where], "sf-btn-label").map((n) => n.text);
// The window's sizes: the block has its tab to itself, so it takes the window's whole width.
const WIDTHS = { ordinary: ["1280", "800"], narrow: ["860", "800"] };

// One project with a loop running a session, so the head row holds Start all, Stop all, Restart all and Add project in
// the Overview and the project's own buttons in Project mode. Each view, at each width: its tab active, a shot, and
// what its head row shows clipped; then Stop's confirm strip in the dock, the same. Every clipped control, at every width
// and view, is named once at the end, so a control clipped only in a narrow block fails it as one clipped at both.
test("the block draws each view at an ordinary and a narrow width with no head-row or confirm-strip control clipped", async () => {
	const a = await project("alpha");
	owner(a, 2);
	board(a, {});
	running(a, { runId: "a1", id: "a1", title: "Alpha at work" });
	setProjects(a.dir);
	onEnd(() => { try { ctl("close"); } catch {} setProjects(); ctl("resize", ...WIDTHS.ordinary); });
	const tabsBefore = ctl("state").tabs.length;
	ctl("plugins", "fixtures");
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await until("alpha listed", () => shown().includes("alpha"), 20000);
	// opened in a new tab of its own, as that tab's only pane: not split off the pane the command was run in
	const { tabs } = ctl("state");
	expect(tabs.length).toBe(tabsBefore + 1);
	expect(tabs.filter((t) => t.active).map((t) => t.panes)).toEqual([1]);
	expect(tabs.findIndex((t) => t.active)).toBe(tabs.length - 1);
	const seen = [];
	for (const [width, size] of Object.entries(WIDTHS)) {
		ctl("resize", ...size);
		for (const [view, project] of [["Projects"], ["Needs you"], ["Sessions", "alpha"], ["Needs you", "alpha"], ["Queue", "alpha"], ["Recent", "alpha"], ["Feed", "alpha"]]) {
			await showView(view, project);
			expect(activeView()).toBe(view);
			// a layout that holds across two reads 300 ms apart: the view drawn after the resize or a poll
			let last = null;
			await until(`${view} drawn at the ${width} width`, () => {
				const now = JSON.stringify([buttons("head"), clipped()]);
				const same = now === last;
				last = now;
				ctl("wait", "300");
				return same;
			}, 10_000);
			if (project) expect(within(regions().head, "bc-lbl").map((n) => n.text)).toEqual(["Roundhouse", project]);
			else expect(buttons("head")).toContain("Add project");
			const name = `${width}-${project ? "project-" : ""}${view.replace(" ", "-").toLowerCase()}`;
			shot(name);
			seen.push(...clipped().map((c) => `${name}: ${c}`));
			// Recent and Feed's filter field (`/`), shot open: its whole box inside the block, Esc closing it
			if (view === "Recent" || view === "Feed") {
				ctl("type", '"/"');
				await until(`${view}'s filter field at the ${width} width`, () => within(regions().main, "sf-input").length > 0, 5_000);
				ctl("wait", "300");
				shot(`${name}-filter`);
				const main = regions().main;
				for (const f of within(main, "sf-input")) if (!inside(f.rect, main.rect)) seen.push(`${name}-filter: the field at ${f.rect} outside ${main.rect}`);
				ctl("key", "Escape");
				await until(`${view}'s filter field closed`, () => within(regions().main, "sf-input").length === 0, 5_000);
			}
		}
		// Stop's confirm strip in the dock, from the Overview's Projects table (its first row selected)
		await showView("Projects");
		ctl("type", '"s"');
		await until("Stop's strip in the dock", () => buttons("dock").includes("Let them finish"), 5_000);
		shot(`${width}-stop-strip`);
		seen.push(...clipped().map((c) => `${width}-stop-strip: ${c}`));
		ctl("key", "Escape");
		await until("the strip gone", () => !buttons("dock").includes("Let them finish"), 5_000);
	}
	expect(seen).toEqual([]);
}, 120_000);
