// markdownTree (src/issues/markdown.ts): the Project inspector's description as elements. Each case gives a description and checks
// the elements the inspector would draw: that every construct reads as it should, that code is literal, and that untrusted text
// is only ever a node's text and no link or image can load or act.
import { expect, test } from "bun:test";
import { markdownTree } from "../../../src/issues/markdown.ts";

// every node under these, in document order
const walk = (nodes) => nodes.flatMap((n) => [n, ...walk(n.k ?? [])]);
const flat = (n) => (n.x ?? "") + (n.k ?? []).map(flat).join("");
const classes = (nodes, c) => walk(nodes).filter((n) => n.c?.split(" ").includes(c));

test("headings, paragraphs, lists, boxes, emphasis, links, quotes and code are drawn; code is literal", () => {
	const code = "  local x = 1\n**not bold** [x](javascript:alert(1))\n\tkept";
	const tree = markdownTree("# Plan\n\nReopen **each** window *once*; see `restore()` and [the doc](https://example.com/doc).\nSecond line.\n\n"
		+ "1. First\n2. Second\n   - nested point\n- [x] done step\n- [ ] open step\n\n> quoted **note**\n\n```lua\n" + code + "\n```\n\n---\n");
	const [h, p, ol, ul, quote, pre, hr] = tree;
	expect(h).toMatchObject({ t: "div", c: "rhq-md-h", a: { role: "heading", "data-level": "1", "aria-level": "1" }, x: "Plan" });
	expect(flat(classes([p], "rhq-md-strong")[0])).toBe("each");
	expect(flat(classes([p], "rhq-md-em")[0])).toBe("once");
	expect(classes([p], "rhq-md-ic")[0].x).toBe("restore()");
	expect(classes([p], "rhq-md-link").map((n) => [n.a.title, n.k.map((c) => c.x)])).toEqual([["https://example.com/doc", ["the doc", " (https://example.com/doc)"]]]);
	expect(flat(p)).toContain("Second line.");
	const items = (list) => list.k.map((it) => [it.k[0].x, flat(it.k[1])]);
	expect(items(ol)).toEqual([["1.", "First"], ["2.", "Second•nested point"]]);
	expect(items(ol.k[1].k[1].k[1])).toEqual([["•", "nested point"]]);
	expect(ul.k.map((it) => [it.k[0].a["aria-checked"], it.k[0].a.icon, flat(it.k[1])])).toEqual([["true", "check", "done step"], ["false", undefined, "open step"]]);
	expect(flat(quote)).toBe("quoted note");
	expect(pre).toEqual({ t: "pre", c: "rhq-md-code", a: { tabindex: "0", "aria-label": "lua code", "data-lang": "lua" }, x: "  local x = 1\n**not bold** [x](javascript:alert(1))\n    kept" });
	expect(hr.a.role).toBe("separator");
});

test("a list's numbers count from its first, a box shows only the text's own state", () => {
	const [list] = markdownTree("3. c\n4. d\n\n5. e");
	expect(list.k.map((it) => it.k[0].x)).toEqual(["3.", "4.", "5."]);
	const [boxes] = markdownTree("- [X] upper\n- [ ]\n- [x]no space");
	expect(boxes.k.map((it) => [it.k[0].a["aria-checked"], flat(it.k[1])])).toEqual([["true", "upper"], ["false", ""], [undefined, "[x]no space"]]);
});

test("text with * _ ~ that isn't emphasis stays as written", () => {
	for (const s of ["2 * 3 * 4", "snake_case_name and __init__ps", "a ~ b", "**unclosed", "a*b", "~~ x ~~"]) expect(markdownTree(s)).toEqual([{ t: "div", c: "rhq-text rhq-md-p", x: s }]);
	expect(flat(classes(markdownTree("*a **b** c*"), "rhq-md-em")[0])).toBe("a b c");
	expect(flat(classes(markdownTree("***both***"), "rhq-md-strong")[0])).toBe("both");
	expect(flat(classes(markdownTree("~~gone~~"), "rhq-md-del")[0])).toBe("gone");
	expect(markdownTree("\\*not\\* \\# \\q")[0].x).toBe("*not* # \\q");
});

test("untrusted markup and unsafe links are text: no target, no source, nothing to load or press", () => {
	const tree = markdownTree("[click](javascript:alert(1)) and [rel](docs/a.md) and ![pic](https://evil.example/x.png) <script>alert(1)</script> <https://example.com/a>\n\n"
		+ "[data](data:text/html;base64,AAAA) [file](file:///etc/passwd) [ref][1] [mail](mailto:a@b.co)\n\n[1]: roundhouse://answer/1");
	const text = tree.map(flat).join("\n");
	expect(text).toContain("click and rel and [image: pic] <script>alert(1)</script> https://example.com/a");
	expect(text).toContain("data file [ref][1] mail (mailto:a@b.co)");
	expect(text).toContain("[1]: roundhouse://answer/1");
	for (const bad of ["javascript", "evil.example", "etc/passwd", "text/html"]) expect(text).not.toContain(bad);
	expect(classes(tree, "rhq-md-link").map((n) => n.a.title)).toEqual(["https://example.com/a", "mailto:a@b.co"]);
	// only fixed tags, no handler, and attributes from a short list
	for (const n of walk(tree)) {
		expect(["div", "span", "pre"]).toContain(n.t);
		expect(Object.keys(n).filter((k) => !["t", "c", "x", "a", "k"].includes(k))).toEqual([]);
		for (const k of Object.keys(n.a ?? {})) expect(["role", "aria-level", "aria-label", "aria-checked", "aria-readonly", "aria-hidden", "data-level", "data-lang", "data-tone", "title", "tabindex", "icon"]).toContain(k);
	}
});

test("plain text, a long line, unsupported syntax and an unclosed fence stay usable and as written", () => {
	const long = "verylongwordwithoutbreaks".repeat(40);
	const tree = markdownTree("Just words,\nover two lines.\n\n" + long + "\n\nTitle\n=====\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n**unclosed and [broken](link and `tick\n\n```sh\nnever closed\n  still code");
	expect(tree.map((n) => [n.t, n.x])).toEqual([
		["div", "Just words,\nover two lines."], ["div", long], ["div", "Title\n====="], ["pre", "| a | b |\n|---|---|\n| 1 | 2 |"],
		["div", "**unclosed and [broken](link and `tick"], ["pre", "never closed\n  still code"],
	]);
	expect(tree[3].a["aria-label"]).toBe("Table");
	expect(markdownTree("")).toEqual([]);
	expect(markdownTree(" \n\t\n  ")).toEqual([]);
	expect(markdownTree("    indented\n\n    code\nafter")).toEqual([
		{ t: "pre", c: "rhq-md-code", a: { tabindex: "0", "aria-label": "Code" }, x: "indented\n\ncode" }, { t: "div", c: "rhq-text rhq-md-p", x: "after" }]);
	expect(markdownTree("a\r\nb\r\n")[0].x).toBe("a\nb");
	expect(markdownTree("####### seven")[0].x).toBe("####### seven");
});

test("a fence closes on a fence at least as long, with its indent removed, and holds markup untouched", () => {
	const [pre, after] = markdownTree("  ````md\n  ```\n  # not a heading\n    deeper\n  ````\nafter");
	expect(pre.x).toBe("```\n# not a heading\n  deeper");
	expect(pre.a["data-lang"]).toBe("md");
	expect(after.x).toBe("after");
	expect(markdownTree("~~~\n```\n~~~")[0].x).toBe("```");
});

test("text built to be quadratic, and nesting past the limit, still return the whole text promptly", () => {
	const evil = "*a [b ".repeat(2000);
	const start = performance.now();
	const tree = markdownTree(evil + "\n\n" + "> ".repeat(40) + "deep quote\n\n" + "- ".repeat(40) + "deep list\n\n" + "`".repeat(5000) + "\n\n" + "`x ".repeat(3000));
	expect(performance.now() - start).toBeLessThan(2000);
	const text = tree.map(flat).join("\n");
	for (const piece of [evil.slice(0, 60), "deep quote", "deep list"]) expect(text).toContain(piece);
});

test("only the first 16 KiB of a description is read", () => {
	const tree = markdownTree("a".repeat(16 * 1024) + "\n\nlast");
	expect(tree.map(flat).join("")).not.toContain("last");
});

test("a description that makes too many elements is drawn as its plain text", () => {
	const src = "- a\n".repeat(3000);
	expect(markdownTree(src)).toEqual([{ t: "div", c: "rhq-text rhq-md-p", x: src }]);
	expect(markdownTree("- a\n".repeat(100))[0].k).toHaveLength(100);
});
