// apps/tui/state.ts and apps/tui/text.ts: what the terminal views decide without a terminal. Navigation (pages, focus,
// selection by key, Back), the width classes and floor, and fitting text by display width.
import { describe, expect, test } from "bun:test";
import { dashboard, fits, focus, press, project, selected, start, top, widthOf } from "../../../apps/tui/state.ts";
import { fit, right } from "../../../apps/tui/text.ts";

const rows = { projects: ["a", "b", "c"], needs: ["b\tq1"], issues: ["i1", "i2", "i3"], detail: [] };
const ctx = (width = "wide", keys = rows) => ({ width, keys: (r) => keys[r], open: (r, k) => (r === "projects" ? { id: k, issue: null } : { id: k.split("\t")[0], issue: "i3" }) });
const keys = (nav, names, c = ctx()) => names.reduce((n, name) => press(n, typeof name === "string" ? { name } : name, c).nav, nav);

describe("terminal view navigation", () => {
	test("Back from a Project returns to the Dashboard as it was left: the selected row and the focused region", () => {
		let nav = keys(start(dashboard()), ["down", "tab", "tab"]);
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
		expect(press(nav, { name: "down" }, ctx("narrow")).scroll).toBe(1); // the inspector scrolls; the selection stays
		nav = keys(nav, ["escape"], ctx("narrow"));
		expect([top(nav).inspector, selected(top(nav), "issues", rows.issues)]).toEqual([false, 1]);
		nav = keys(nav, ["escape", "backspace"], ctx("narrow"));
		expect([nav.pages.length, top(nav).kind]).toEqual([1, "project"]);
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
