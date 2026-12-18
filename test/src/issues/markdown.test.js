// markdownTree (src/issues/markdown.ts): the Project inspector's description as elements ({ t, a (the props: class, text, role, …), k }).
// Each case gives a description and checks the elements the inspector would draw: that every construct reads as it should, that code is
// literal, and that untrusted text is only ever a node's `text` and no link or image can load or act.
import { expect, test } from "bun:test";
import { markdownTree } from "../../../src/issues/markdown.ts";

// every node under these, in document order
const walk = (nodes) => nodes.flatMap((n) => [n, ...walk(n.k)]);
const flat = (n) => (n.a.text ?? "") + n.k.map(flat).join("");
const classes = (nodes, c) => walk(nodes).filter((n) => n.a.class?.split(" ").includes(c));
const para = (text) => ({ t: "div", a: { class: "rhq-text rhq-md-p", text }, k: [] });
const pre = (text, aria, extra = {}, cls = "rhq-md-code") => ({ t: "pre", a: { class: cls, tabindex: "0", "aria-label": aria, ...extra, text }, k: [] });

test("headings, paragraphs, lists, boxes, emphasis, links, quotes and code are drawn; code is literal", () => {
	const code = "  local x = 1\n**not bold** [x](javascript:alert(1))\n\tkept";
	const tree = markdownTree("# Plan\n\nReopen **each** window *once*; see `restore()` and [the doc](https://example.com/doc).\nSecond line.\n\n"
		+ "1. First\n2. Second\n   - nested point\n- [x] done step\n- [ ] open step\n\n> quoted **note**\n\n```lua\n" + code + "\n```\n\n---\n");
	const [h, p, ol, ul, quote, fenced, hr] = tree;
	expect(h).toEqual({ t: "div", a: { class: "rhq-md-h", role: "heading", "data-level": "1", "aria-level": "1", text: "Plan" }, k: [] });
	expect(flat(classes([p], "rhq-md-strong")[0])).toBe("each");
	expect(flat(classes([p], "rhq-md-em")[0])).toBe("once");
	expect(classes([p], "rhq-md-ic")[0].a.text).toBe("restore()");
	expect(classes([p], "rhq-md-link").map((n) => [n.a.title, n.k.map((c) => c.a.text)])).toEqual([["https://example.com/doc", ["the doc", " (https://example.com/doc)"]]]);
	expect(flat(p)).toContain("Second line.");
	const items = (list) => list.k.map((it) => [it.k[0].a.text, flat(it.k[1])]);
	expect(items(ol)).toEqual([["1.", "First"], ["2.", "Second•nested point"]]);
	expect(items(ol.k[1].k[1].k[1])).toEqual([["•", "nested point"]]);
	expect(ul.k.map((it) => [it.k[0].a["aria-checked"], it.k[0].a.icon, flat(it.k[1])])).toEqual([["true", "check", "done step"], ["false", undefined, "open step"]]);
	expect(flat(quote)).toBe("quoted note");
	expect(fenced).toEqual(pre("  local x = 1\n**not bold** [x](javascript:alert(1))\n    kept", "lua code", { "data-lang": "lua" }));
	expect(hr.a.role).toBe("separator");
});

test("a list's numbers count from its first, a box shows only the text's own state", () => {
	const [list] = markdownTree("3. c\n4. d\n\n5. e");
	expect(list.k.map((it) => it.k[0].a.text)).toEqual(["3.", "4.", "5."]);
	const [boxes] = markdownTree("- [X] upper\n- [ ]\n- [x]no space");
	expect(boxes.k.map((it) => [it.k[0].a["aria-checked"], flat(it.k[1])])).toEqual([["true", "upper"], ["false", ""], [undefined, "[x]no space"]]);
});

test("text with * _ ~ that isn't emphasis stays as written", () => {
	for (const s of ["2 * 3 * 4", "snake_case_name and __init__ps", "a ~ b", "**unclosed", "a*b", "~~ x ~~"]) expect(markdownTree(s)).toEqual([para(s)]);
	expect(flat(classes(markdownTree("*a **b** c*"), "rhq-md-em")[0])).toBe("a b c");
	expect(flat(classes(markdownTree("***both***"), "rhq-md-strong")[0])).toBe("both");
	expect(flat(classes(markdownTree("~~gone~~"), "rhq-md-del")[0])).toBe("gone");
	expect(markdownTree("\\*not\\* \\# \\q")[0].a.text).toBe("*not* # \\q");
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
	// only fixed tags, no handler, and props from a short list
	const props = ["class", "text", "role", "aria-level", "aria-label", "aria-checked", "aria-readonly", "aria-hidden", "data-level", "data-lang", "data-tone", "title", "tabindex", "icon"];
	for (const n of walk(tree)) {
		expect(["div", "span", "pre"]).toContain(n.t);
		expect(Object.keys(n).sort()).toEqual(["a", "k", "t"]);
		for (const k of Object.keys(n.a)) expect(props).toContain(k);
	}
});

test("plain text, a long line, unsupported syntax and an unclosed fence stay usable and as written", () => {
	const long = "verylongwordwithoutbreaks".repeat(40);
	const tree = markdownTree("Just words,\nover two lines.\n\n" + long + "\n\nTitle\n=====\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n**unclosed and [broken](link and `tick\n\n```sh\nnever closed\n  still code");
	expect(tree.map((n) => [n.t, n.a.text])).toEqual([
		["div", "Just words,\nover two lines."], ["div", long], ["div", "Title\n====="], ["pre", "| a | b |\n|---|---|\n| 1 | 2 |"],
		["div", "**unclosed and [broken](link and `tick"], ["pre", "never closed\n  still code"],
	]);
	expect(tree[3].a["aria-label"]).toBe("Table");
	expect(markdownTree("")).toEqual([]);
	expect(markdownTree(" \n\t\n  ")).toEqual([]);
	expect(markdownTree("    indented\n\n    code\nafter")).toEqual([pre("indented\n\ncode", "Code"), para("after")]);
	expect(markdownTree("a\r\nb\r\n")[0].a.text).toBe("a\nb");
	expect(markdownTree("####### seven")[0].a.text).toBe("####### seven");
});

test("a fence closes on a fence at least as long, with its indent removed, and holds markup untouched", () => {
	const [fenced, after] = markdownTree("  ````md\n  ```\n  # not a heading\n    deeper\n  ````\nafter");
	expect(fenced.a.text).toBe("```\n# not a heading\n  deeper");
	expect(fenced.a["data-lang"]).toBe("md");
	expect(after.a.text).toBe("after");
	expect(markdownTree("~~~\n```\n~~~")[0].a.text).toBe("```");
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
	expect(markdownTree(src)).toEqual([para(src)]);
	expect(markdownTree("- a\n".repeat(100))[0].k).toHaveLength(100);
});
