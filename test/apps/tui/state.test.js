// apps/tui/state.ts and apps/tui/text.ts: what the terminal views decide without a terminal. Navigation (pages, focus,
// selection by key, Back), the width classes and floor, and fitting text by display width.
import { describe, expect, test } from "bun:test";
import { dashboard, draftOf, fits, focus, press, project, reconcile, selected, settled, start, top, widthOf } from "../../../apps/tui/state.ts";
import { fit, right } from "../../../apps/tui/text.ts";

const rows = { projects: ["a", "b", "c"], needs: ["b\tq1"], issues: ["i1", "i2", "i3"], detail: [] };
const ctx = (width = "wide", keys = rows) => ({ width, keys: (r) => keys[r], open: (r, k) => (r === "projects" ? { id: k, issue: null } : { id: k.split("\t")[0], issue: "i3" }) });
const keys = (nav, names, c = ctx()) => names.reduce((n, name) => press(n, typeof name === "string" ? { name } : name, c).nav, nav);

describe("terminal view navigation", () => {
	test("Back from a Project returns to the Dashboard as it was left: the selected row and the focused region", () => {
		let nav = keys(start(dashboard()), ["down", "tab", "tab", "tab"]);
		expect([selected(top(nav), "projects", rows.projects), focus(top(nav), "wide")]).toEqual([1, "projects"]);
		nav = keys(nav, ["return"]);
		expect(top(nav)).toMatchObject({ kind: "project", id: "b" });
		nav = keys(nav, ["down", "down", "tab"]);
		expect([selected(top(nav), "issues", rows.issues), focus(top(nav), "wide")]).toEqual([2, "detail"]);
		nav = keys(nav, ["escape"]); // the inspector hands focus back to its list first
		expect([top(nav).kind, focus(top(nav), "wide")]).toEqual(["project", "issues"]);
		nav = keys(nav, ["escape"]);
		expect([top(nav).kind, selected(top(nav), "projects", rows.projects), nav.pages.length]).toEqual(["dashboard", 1, 1]);
	});

	test("a need opens its project with its issue selected", () => {
		const nav = keys(start(dashboard()), ["tab", "return"]);
		expect([top(nav).id, selected(top(nav), "issues", rows.issues)]).toEqual(["b", 2]);
	});

	test("a Project launched directly has nothing to go back to; narrow, Enter opens the inspector as a page and Esc returns to the same issue", () => {
		let nav = keys(start(project("p")), ["down", "return"], ctx("narrow"));
		expect([top(nav).inspector, focus(top(nav), "narrow")]).toEqual([true, "detail"]);
		expect(press(nav, { name: "down" }, ctx("narrow")).scroll).toEqual({ lines: 1 }); // the inspector scrolls; the selection stays
		nav = keys(nav, ["escape"], ctx("narrow"));
		expect([top(nav).inspector, selected(top(nav), "issues", rows.issues)]).toEqual([false, 1]);
		nav = keys(nav, ["escape", "backspace"], ctx("narrow"));
		expect([nav.pages.length, top(nav).kind]).toEqual([1, "project"]);
	});

	test("in the inspector, ↑↓ move its items until an end and then scroll; paging and Home/End only scroll", () => {
		const c = ctx("narrow", { ...rows, detail: ["a", "b"] });
		let nav = keys(start(project("p")), ["down", "return"], c);
		expect(press(nav, { name: "up" }, c).scroll).toEqual({ lines: -1 }); // on the first item
		const out = press(nav, { name: "down" }, c);
		expect([out.scroll, selected(top(out.nav), "detail", ["a", "b"])]).toEqual([undefined, 1]);
		nav = out.nav;
		expect(press(nav, { name: "down" }, c).scroll).toEqual({ lines: 1 }); // past the last
		for (const [name, scroll] of [["pagedown", { pages: 1 }], ["pageup", { pages: -1 }], ["end", "end"], ["home", "start"]]) {
			const o = press(nav, { name }, c);
			expect([o.scroll, selected(top(o.nav), "detail", ["a", "b"])]).toEqual([scroll, 1]);
		}
	});

	test("a selection follows its row when the list changes, and falls to its neighbour when the row goes", () => {
		const nav = keys(start(dashboard()), ["down"]);
		expect(selected(top(nav), "projects", ["c", "b", "a"])).toBe(1);
		expect(selected(top(nav), "projects", ["a", "c"])).toBe(1);
		expect(selected(top(nav), "projects", ["a"])).toBe(0);
		expect(selected(top(nav), "projects", [])).toBe(-1);
		expect(keys(nav, ["end", "pageup"]).pages[0].sel.projects).toEqual({ key: "a", at: 0 });
	});

	test("Tab cycles the regions a width shows; a resize keeps focus and selection", () => {
		let nav = keys(start(project("p")), ["down", { name: "tab", shift: true }]);
		expect(focus(top(nav), "mid")).toBe("detail");
		expect(focus(top(nav), "narrow")).toBe("issues"); // narrow shows the list alone until Enter
		nav = keys(nav, ["tab"]);
		expect([focus(top(nav), "wide"), selected(top(nav), "issues", rows.issues)]).toEqual(["issues", 1]);
	});

	test("the key help takes every key but its own until closed; q and Ctrl-C quit from anywhere", () => {
		let nav = keys(start(dashboard()), [{ name: "/", sequence: "?" }, "down", "return"]);
		expect([nav.help, nav.pages.length, selected(top(nav), "projects", rows.projects)]).toEqual([true, 1, 0]);
		nav = keys(nav, ["escape"]);
		expect(nav.help).toBe(false);
		expect(press(nav, { name: "q" }, ctx()).quit).toBe(true);
		expect(press(nav, { name: "c", ctrl: true }, ctx()).quit).toBe(true);
	});

	test("width classes and the 80×24 floor", () => {
		expect([widthOf(79), widthOf(99), widthOf(100), widthOf(119), widthOf(120)]).toEqual(["narrow", "narrow", "mid", "mid", "wide"]);
		expect([fits(80, 24), fits(79, 24), fits(80, 23)]).toEqual([true, false, false]);
	});
});

describe("fitting text to cells", () => {
	test("cuts at the end with … by display width, never mid-cluster; a line break is a space", () => {
		expect(fit("Restore windows after a crash", 12)).toBe("Restore win…");
		expect(fit("再起動のテスト", 7)).toBe("再起動…");
		expect(Bun.stringWidth(fit("再起動のテスト", 7))).toBe(7);
		expect(fit("a👩‍💻b👩‍💻c", 5)).toBe("a👩‍💻b…");
		expect(fit("first\nsecond", 20)).toBe("first second");
		expect(fit("short", 8, true)).toBe("short   ");
		expect(right("7", 3)).toBe("  7");
	});
});

// A Project page's keys on fake rows: i1 (a parent of i2), i2, i3; its detail has labels and a publication editor.
const pctx = (over = {}, width = "wide", issueKeys = ["i1", "i2", "i3"], detailKeys = ["criterion:a", "c:7"]) => {
	let nav; // set by the caller through press's own nav: issue() reads the selection the key sees
	const c = {
		width,
		keys: (r) => (r === "issues" ? issueKeys : r === "detail" ? detailKeys : []),
		open: () => null,
		project: {
			issue: () => null, exists: (i) => issueKeys.includes(i), board: null, isParent: (i) => i === "i1", parent: (i) => (i === "i2" ? "i1" : null), folded: () => false,
			labels: () => ({ on: ["bug"], all: ["bug", "docs"] }),
			pub: (_i, draft = {}) => ({ rev: "r1", fields: [{ key: "publish", label: "Publish", choices: [{ id: "inherit", label: "Inherit" }, { id: "merge", label: "merge" }, { id: "merge-request", label: "merge-request" }], value: draft.publish ?? "inherit" }] }),
			refusal: (b, d) => (b === "i3" && d === "i1" ? "That would make a cycle: i1 already comes before i3." : null),
			pairs: () => [["i1", "i3"]], comment: (k) => k.startsWith("c:"), toggles: (k) => k.startsWith("criterion:"),
			...over,
		},
	};
	return { c, at: (n) => { nav = n; c.project.issue = () => issueKeys[selected(top(nav), "issues", issueKeys)] ?? null; return c; } };
};
const go = (nav, names, p) => names.reduce((n, name) => press(n, typeof name === "string" ? (name.length === 1 ? { name, sequence: name } : { name }) : name, p.at(n)).nav, nav);
const typeIn = (nav, s, p) => go(nav, [...s].map((ch) => ({ name: ch, sequence: ch })), p);

describe("Project page: browser, inspector and edits", () => {
	test("a comment draft is kept per issue across selection changes, a closed dialog and a refusal, and goes once posted", () => {
		const p = pctx();
		let nav = go(start(project("P")), ["c"], p); // on i1
		nav = typeIn(nav, "first line", p);
		nav = go(nav, ["return"], p); // a line break in free text
		nav = typeIn(nav, "second", p);
		nav = go(nav, ["escape", "down", "c"], p); // i2 gets its own empty draft
		expect(draftOf(nav, "P", "i2").text).toBe("");
		nav = typeIn(nav, "other", p);
		nav = go(nav, ["escape", "up", "c"], p);
		expect(draftOf(nav, "P", "i1").text).toBe("first line\nsecond");
		nav = go(nav, ["tab"], p);
		const out = press(nav, { name: "return" }, p.at(nav));
		expect(out.effect).toEqual({ kind: "comment", project: "P", issue: "i1", text: "first line\nsecond", reply: null });
		nav = settled(out.nav, out.effect, { ok: false, error: "kata comment: offline" });
		expect([top(nav).dialog.error, top(nav).dialog.busy, draftOf(nav, "P", "i1").text]).toEqual(["kata comment: offline", false, "first line\nsecond"]);
		const again = press(nav, { name: "return" }, p.at(nav));
		nav = settled(again.nav, again.effect, { ok: true, message: "Posted your comment on i1." });
		expect([top(nav).dialog, top(nav).notice, draftOf(nav, "P", "i1").text, draftOf(nav, "P", "i2").text]).toEqual([null, "Posted your comment on i1.", "", "other"]);
	});

	test("Reply targets the selected comment; a paste into the search field joins its lines, into a comment keeps them", () => {
		const p = pctx();
		let nav = go(start(project("P")), ["tab", "down", "r"], p); // inspector, the comment item c:7
		expect(draftOf(nav, "P", "i1").reply).toBe("c:7");
		nav = go(nav, [{ name: "paste", sequence: "a\r\nb" }], p);
		expect(draftOf(nav, "P", "i1").text).toBe("a\nb");
		nav = go(nav, ["escape", "/", { name: "paste", sequence: "split\nratio" }], p);
		expect([top(nav).browse.q, top(nav).find]).toEqual(["split ratio", true]);
		nav = go(nav, ["escape"], p); // Esc clears the search
		expect([top(nav).browse.q, top(nav).find]).toEqual(["", false]);
	});

	test("View options edit a draft: Esc drops it, Enter applies; Tree folds with ← and → and ← climbs to the parent", () => {
		const p = pctx();
		let nav = go(start(project("P")), ["v", "right", "escape"], p);
		expect(top(nav).browse.opts.layout).toBe("tree");
		nav = go(nav, ["v", "right", "down", "right", "return"], p); // List, grouped by the next choice
		expect(top(nav).browse.opts).toMatchObject({ layout: "list", groups: { list: "priority" } });
		nav = go(nav, ["v", "left", "return"], p); // back to Tree
		nav = go(nav, ["left"], p);
		expect(top(nav).browse.folds).toEqual(["i1"]);
		const fold = pctx({ folded: (i) => i === "i1" });
		nav = go(nav, ["right"], fold);
		expect(top(nav).browse.folds).toEqual([]);
		nav = go(nav, ["down", "left"], p); // on i2: ← climbs to i1
		expect(selected(top(nav), "issues", ["i1", "i2", "i3"])).toBe(0);
	});

	test("Graph: Link refuses a cycle before sending, reverses with Tab, then adds; d removes the one pair; Esc climbs a level", () => {
		const p = pctx();
		let nav = go(start(project("P")), ["v", "right", "right", "right", "return"], p);
		expect(top(nav).browse.opts.layout).toBe("graph");
		nav = go(nav, ["end", "L", "home", "return"], p); // i3 then i1: "i3 blocks i1"
		expect(top(nav).dialog).toMatchObject({ kind: "link", blocker: "i3", dependent: "i1" });
		let out = press(nav, { name: "return" }, p.at(nav));
		expect([out.effect, top(out.nav).dialog.error]).toEqual([undefined, "That would make a cycle: i1 already comes before i3."]);
		nav = go(out.nav, ["tab"], p);
		out = press(nav, { name: "return" }, p.at(nav));
		expect(out.effect).toEqual({ kind: "link", project: "P", op: "add", blocker: "i1", dependent: "i3" });
		nav = settled(out.nav, out.effect, { ok: false, error: "That would make a cycle: i3 already comes before i1. Nothing changed." }); // kata's own recheck
		expect(top(nav).dialog.error).toContain("cycle");
		nav = go(nav, ["escape", "d"], p);
		out = press(nav, { name: "return" }, p.at(nav));
		expect(out.effect).toEqual({ kind: "link", project: "P", op: "rm", blocker: "i1", dependent: "i3" });
		nav = go(start(project("P")), ["v", "left", "return", "o"], p); // Graph is one step left of Tree; on i1 (a parent): into it
		expect(top(nav).browse.gpath).toEqual(["i1"]);
		nav = go(nav, ["escape"], p);
		expect([top(nav).browse.gpath, top(nav).sel.issues.key]).toEqual([[], "i1"]);
	});

	test("the publication editor sends its draft against the shown rev; a stale rev's refusal keeps the draft", () => {
		const p = pctx();
		let nav = go(start(project("P")), ["p", "right", "right"], p);
		expect(top(nav).dialog.draft).toEqual({ publish: "merge-request" });
		let out = press(nav, { name: "return" }, p.at(nav));
		expect(out.effect).toEqual({ kind: "pub", project: "P", issue: "i1", rev: "r1", draft: { publish: "merge-request" } });
		nav = settled(out.nav, out.effect, { ok: false, error: "i1's publication changed since it was shown: nothing changed. Look at it again and save once more." });
		expect([top(nav).dialog.kind, top(nav).dialog.draft, top(nav).dialog.error]).toEqual(["pub", { publish: "merge-request" }, expect.stringContaining("changed since it was shown")]);
	});

	test("a disappearing selection: the dialog bound to it closes with a notice and keeps the draft; the selection falls to its neighbour", () => {
		const p = pctx();
		let nav = go(start(project("P")), ["down", "c"], p);
		nav = typeIn(nav, "half", p);
		nav = reconcile(nav, (_pid, i) => i !== "i2");
		expect([top(nav).dialog, top(nav).notice, draftOf(nav, "P", "i2").text]).toEqual([null, "i2 is no longer in the list: its dialog closed; your draft is kept.", "half"]);
		expect(selected(top(nav), "issues", ["i1", "i3"])).toBe(1);
		expect(reconcile(nav, () => true)).toBe(nav); // nothing gone, nothing changed
	});

	test("Board and Graph open the inspector as a page at any width; q types into a field instead of quitting", () => {
		const p = pctx();
		let nav = go(start(project("P")), ["v", "right", "right", "return", "return"], p); // Board, then Enter
		expect([top(nav).inspector, focus(top(nav), "wide")]).toEqual([true, "detail"]);
		nav = go(nav, ["escape", "/"], p);
		const out = press(nav, { name: "q", sequence: "q" }, p.at(nav));
		expect([out.quit, top(out.nav).browse.q]).toEqual([undefined, "q"]);
	});
});
