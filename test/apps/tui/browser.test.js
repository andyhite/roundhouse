// apps/tui/browser.ts: what the Project browser draws, on the shared ballast project: Tree, List and Board grouping, sorting,
// search and the closed fold, the Graph's levels, outline and drawing, and the dependency pre-check.
import { describe, expect, test } from "bun:test";
import { browse0, canvas, graphLevel, lanes, lines, linkRefusal, outline, stacked } from "../../../apps/tui/browser.ts";
import { BOARD } from "../../../src/config/load.ts";
import { issueTree, issueView, shellIssuesOf } from "../../../src/tower/issues.ts";
import { NOW, ballastIssues } from "../../support/graph-fixture.js";

const { open, closed, queue } = ballastIssues();
const v = shellIssuesOf(issueView("/r/ballast", issueTree(open, closed, queue, NOW, 3), null, () => null, BOARD, NOW));
const b = (over = {}, opts = {}) => ({ ...browse0(), ...over, opts: { ...browse0().opts, ...opts } });
// one string per line: depth-indented keys, "#" group lines, "closed" folds, edges as their arrow
const show = (ls) => ls.map((l) => {
	const pad = "  ".repeat(l.kind === "group" ? 0 : l.depth);
	if (l.kind === "group") return `# ${l.label} ${l.count}`;
	if (l.kind === "closed") return `${pad}closed ${l.count} ${l.key}${l.shown ? " shown" : ""}`;
	if (l.kind === "edge") return `${pad}${l.direct ? "└──▶" : "└╌╌▶"} ${l.to}`;
	return `${pad}${l.key}${l.context ? " (context)" : ""}${l.folded ? " (folded)" : ""}`;
});
const keys = (ls) => ls.filter((l) => l.kind === "issue").map((l) => l.key);
const laneKeys = (x) => x.map((l) => [l.key, l.cards.map((i) => v.rows[i - 1].issue)]);

describe("Tree and List", () => {
	test("the Tree nests children under their epics, closed ones behind a fold, and puts parentless issues under No epic", () => {
		expect(show(lines(v, b()))).toEqual(["win", "  n601", "  lay", "    split", "    tab", "  recov", "  ratio", "  closed 2 more:>win",
			"rel", "  sign", "  impl", "  notes", "web", "  w1", "  w2", "  w3", "  w4", "  w5", "keys", "  kn1",
			"# No epic 4", "appr", "chk", "guide", "perf", "closed 1 more:>"]);
	});

	test("search keeps a match's ancestors as context and a matching parent's children, and shows closed issues", () => {
		expect(show(lines(v, b({ q: "SPLIT" })))).toEqual(["win (context)", "  lay (context)", "    split", "  ratio"]);
		expect(show(lines(v, b({ q: "preserve" })))).toEqual(["win (context)", "  lay (context)", "    split"]);
		expect(show(lines(v, b({ q: "session layout" })))).toEqual(["win (context)", "  lay", "    split", "    tab"]);
		expect(keys(lines(v, b({ q: "ballast#help" })))).toEqual(["help"]);
		expect(show(lines(v, b({ q: "question" })))).toEqual(["win (context)", "  n601", "keys (context)", "  kn1"]);
		expect(lines(v, b({ q: "no such issue" }))).toEqual([]);
	});

	test("folding a parent hides its children but keeps its line, marked folded", () => {
		const ls = lines(v, b({ folds: ["win", "lay"] }));
		expect(show(ls).slice(0, 3)).toEqual(["win (folded)", "rel", "  sign"]);
		expect(ls[0]).toMatchObject({ parent: true, folded: true, depth: 0 });
		expect(show(lines(v, b({ folds: ["lay"] }))).slice(0, 5)).toEqual(["win", "  n601", "  lay (folded)", "  recov", "  ratio"]);
	});

	test("closed: collapsed hides them behind a fold that `more` expands, show lists them, hide drops them", () => {
		const win = (c, more = []) => show(lines(v, b({ more }, { closed: c }))).slice(0, 10);
		expect(win("collapsed")).toContain("  closed 2 more:>win");
		expect(win("collapsed", [">win"])).toEqual(["win", "  n601", "  lay", "    split", "    tab", "  recov", "  ratio", "  save", "  disp", "  closed 2 more:>win shown"]);
		expect(keys(lines(v, b({}, { closed: "show" })))).toContain("save");
		expect(show(lines(v, b({}, { closed: "show" }))).some((s) => s.startsWith("closed"))).toBe(false);
		expect(keys(lines(v, b({}, { closed: "hide" })))).not.toContain("save");
		expect(keys(lines(v, b({}, { closed: "hide" })))).not.toContain("help");
		expect(keys(lines(v, b({ more: [">"] })))).toContain("help");
	});

	test("List groups the non-parent issues by status, priority, epic, activity, attention or not at all", () => {
		const list = (group, over = {}) => show(lines(v, b(over, { layout: "list", groups: { tree: "epic", list: group, board: "status" } })));
		expect(list("status")).toEqual(["# Backlog 5", "w5", "appr", "chk", "guide", "perf", "# To do 2", "ratio", "w3", "# In progress 3", "split", "tab", "impl",
			"# Blocked 8", "n601", "recov", "sign", "notes", "w1", "w2", "w4", "kn1", "# Closed 3", "closed 3 more:closed>"]);
		expect(list("priority").filter((s) => s.startsWith("#"))).toEqual(["# Urgent 1", "# Normal 19", "# Low 1"]);
		expect(list("epic").filter((s) => s.startsWith("#"))).toEqual(["# Window restoration 7", "# Release preparation 3", "# WEB-142 · Account recovery 5", "# Keyboard navigation 1", "# No epic 5"]);
		expect(list("attention").filter((s) => s.startsWith("#"))).toEqual(["# Needs you 2", "# No action needed 19"]);
		const none = list("none");
		expect(none.some((s) => s.startsWith("#"))).toBe(false);
		expect(none).toHaveLength(19); // 18 open issues and one closed fold
		expect(list("activity")).toContain("# Needs you 2");
	});

	test("List sorts by project order, priority, title and updated, open before closed", () => {
		const one = (sort) => keys(lines(v, b({ q: "" }, { layout: "list", sort, closed: "show", groups: { tree: "epic", list: "none", board: "status" } })));
		const project = one("project");
		expect(project.slice(0, 3)).toEqual(["n601", "split", "tab"]);
		expect(project.slice(-3)).toEqual(["save", "disp", "help"]);
		const byPriority = one("priority");
		expect(byPriority.slice(0, 2)).toEqual(["n601", "split"]); // P0 first, then project order
		expect(byPriority.at(-4)).toBe("ratio"); // P3 last among the open
		expect(one("title").slice(0, 3)).toEqual(["chk", "appr", "w4"]);
		expect(one("title").slice(-3)).toEqual(["help", "disp", "save"]);
		expect(one("updated")).toHaveLength(21);
	});
});

describe("Board", () => {
	test("lanes by ticket status always show every column, parents are never cards, closed ones fold", () => {
		expect(laneKeys(lanes(v, b({}, { layout: "board" })))).toEqual([["backlog", ["w5", "appr", "chk", "guide", "perf"]], ["todo", ["ratio", "w3"]],
			["in-progress", ["split", "tab", "impl"]], ["blocked", ["n601", "recov", "sign", "notes", "w1", "w2", "w4", "kn1"]], ["closed", []]]);
		const all = lanes(v, b({ q: "no such issue" }, { layout: "board" }));
		expect(all.map((l) => [l.key, l.cards.length])).toEqual([["backlog", 0], ["todo", 0], ["in-progress", 0], ["blocked", 0], ["closed", 0]]);
		const shown = lanes(v, b({}, { layout: "board", closed: "show" }));
		expect(laneKeys(shown).at(-1)).toEqual(["closed", ["save", "disp", "help"]]);
	});

	test("lanes by priority and attention, and the narrow board stacks each lane's group line over its cards", () => {
		const by = (g) => lanes(v, b({}, { layout: "board", groups: { tree: "epic", list: "status", board: g } }));
		expect(by("priority").map((l) => l.label)).toEqual(["Urgent", "High", "Normal", "Low"]);
		expect(by("attention").map((l) => [l.label, l.cards.length])).toEqual([["Needs you", 2], ["No action needed", 16]]);
		const st = show(stacked(v, b({}, { layout: "board" })));
		expect(st.slice(0, 3)).toEqual(["# Backlog 5", "w5", "appr"]);
		expect(st.at(-1)).toBe("closed 3 more:closed>");
		expect(st).toContain("# Closed 3");
	});
});

describe("Graph", () => {
	const ids = (l) => l.cards.map((c) => c.key);
	test("the top level lists the epics and loose issues with the outside issue a link crosses to", () => {
		const top = graphLevel(v, []);
		expect(top).toMatchObject({ at: 0, path: [] });
		expect(ids(top)).toEqual(["win", "keys", "appr", "docs#d12", "rel", "web", "chk", "guide", "perf", "help"]);
		expect(top.cards.find((c) => c.key === "docs#d12")).toMatchObject({ ext: true, ref: "docs#d12" });
		expect(top.cards.find((c) => c.key === "win")).toMatchObject({ parent: true, ext: false, label: "Window restoration" });
	});

	test("drilling into win and then lay shows that parent's children, and a vanished path falls back", () => {
		expect(ids(graphLevel(v, ["win"]))).toEqual(["save", "disp", "n601", "lay", "ratio", "recov", "sign"]);
		expect(graphLevel(v, ["win"]).cards.find((c) => c.key === "sign")).toMatchObject({ ext: true }); // another epic's, outside win
		const lay = graphLevel(v, ["win", "lay"]);
		expect(lay.path.map((p) => p.id)).toEqual(["win", "lay"]);
		expect(ids(lay)).toEqual(["save", "disp", "split", "tab", "recov"]);
		expect(graphLevel(v, ["gone"]).at).toBe(0);
		expect(graphLevel(v, ["win", "gone"]).path.map((p) => p.id)).toEqual(["win"]);
		expect(graphLevel(v, ["lay"]).path).toEqual([]); // lay is not a child of the top level
		expect(graphLevel({ ...v, graph: { levels: [], links: [] } }, ["win"])).toEqual({ at: 0, path: [], cards: [], edges: [] });
	});

	test("the outline puts each edge under its prerequisite, solid when direct and dashed through a child", () => {
		const top = outline(v, b());
		expect(show(top).slice(0, 4)).toEqual(["win", "  └╌╌▶ Release preparation", "keys", "  └──▶ Release preparation"]);
		const edge = top.find((l) => l.kind === "edge" && l.key === "edge:keys>rel");
		expect(edge).toMatchObject({ direct: true, indirect: true, depth: 1, pairs: [["keys", "rel"], ["kn1", "notes"]] });
		const external = top.find((l) => l.kind === "issue" && l.key === "docs#d12");
		expect(external).toMatchObject({ at: 0, context: true });
		const inWin = outline(v, b({ gpath: ["win"] }));
		expect(inWin.find((l) => l.kind === "edge" && l.key === "edge:save>n601")).toMatchObject({ direct: true, indirect: false });
		expect(inWin.find((l) => l.kind === "edge" && l.key === "edge:save>lay")).toMatchObject({ direct: false, indirect: true, pairs: [["save", "split"]] });
	});

	test("the drawing fits 140 columns, ends every card with …, marks the selection, and refuses a narrow width", () => {
		const top = graphLevel(v, []);
		const wide = canvas(top, 140, "win", true);
		expect(wide.ok).toBe(true);
		expect(wide.lines.every((l) => Bun.stringWidth(l) <= 140)).toBe(true);
		expect(wide.lines[1]).toStartWith("▌│ ◫ Window restoration");
		expect(wide.lines.join("\n")).toContain("Approve the recovery email …");
		expect(wide.lines.join("\n")).toContain("↗ docs#d12");
		expect(canvas(top, 140, "win", false).lines[1]?.startsWith("▏")).toBe(true);
		expect(canvas(top, 40, null, false)).toEqual({ lines: [], ok: false });
		const lay = canvas(graphLevel(v, ["win", "lay"]), 100, null, false);
		expect(lay.ok).toBe(true);
		expect(lay.lines.join("\n")).toMatch(/▼/);
		expect(canvas(graphLevel(v, ["win"]), 30, null, false).ok).toBe(false);
		expect(canvas({ at: 0, path: [], cards: [], edges: [] }, 20, null, false)).toEqual({ lines: [], ok: true });
	});
});

describe("linkRefusal", () => {
	const why = (blocker, dependent) => linkRefusal(v, blocker, dependent);
	test("refuses the same issue, a parent and its child either way, a closed end, a duplicate and a cycle", () => {
		expect(why("n601", "n601")).toBe("An issue can't block itself.");
		expect(why("win", "lay")).toBe("A parent and its own child can't be linked: it already contains it.");
		expect(why("split", "win")).toBe("A parent and its own child can't be linked: it already contains it.");
		expect(why("save", "w1")).toBe("save is closed: its dependencies don't change.");
		expect(why("w1", "help")).toBe("help is closed: its dependencies don't change.");
		expect(why("w3", "w4")).toBe("w3 already blocks w4.");
		expect(why("recov", "n601")).toBe("That would make a cycle: n601 already comes before recov.");
		expect(why("sign", "n601")).toBe("That would make a cycle: n601 already comes before sign."); // through recov
		expect(why("x", "w1")).toBe("x isn't an issue of this project.");
		expect(why("w1", "x")).toBe("x isn't an issue of this project.");
	});

	test("allows a valid pair", () => {
		expect(why("w5", "w3")).toBeNull();
		expect(why("perf", "chk")).toBeNull();
	});
});
