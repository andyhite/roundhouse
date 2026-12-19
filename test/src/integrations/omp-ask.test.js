// A live question's form as inert text (src/integrations/omp-ask.ts): what a person sees of an ask, never its markup,
// scripts or anything but that one tool call.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askForm, askInTranscript, askLines } from "../../../src/integrations/omp-ask.ts";

const lines = (html) => askLines(askForm({ html }).parts).map((l) => `${l.head ? "# " : ""}${l.text}`);

test("a form's words, choices, fields and cards, in order; scripts, styles and markup never show", () => {
	const html = `<form><p>How should Ballast resume &amp; publish?</p><script>alert("x")</script><style>p{}</style>
		<fieldset><legend>Choose the next step</legend>
		<label><input type="radio" name="m" value="a" checked> Upgrade <code>roundhouse</code> first</label>
		<label><input type="radio" name="m" value="b"> Defer &lt;b&gt;</label></fieldset>
		<label>Notes <textarea name="n">draft</textarea></label>
		<label>Pick <select name="s"><option>One</option><option selected>Two</option></select></label>
		<booldeck yes="Fix" no="Ignore"><card name="c"><img src="x.png" alt="Badge"><p>Badge lags</p></card></booldeck>
		<label><input type="checkbox" name="k" value="v1"> Alpha</label><label><input type="checkbox" name="k" value="v2"> Beta \x1b[31mred</label>
		<input type="text" name="ttl" placeholder="Days"><pre class="mermaid">flowchart LR
  a --> b</pre><svg><text>hidden</text></svg></form>`;
	expect(lines(html)).toEqual([
		"How should Ballast resume & publish?",
		"# Choose the next step",
		"Choose one of:", "○ Upgrade roundhouse first (preselected)", "○ Defer <b>",
		"✎ Notes (answer in your own words)",
		"Pick", "Choose one of:", "○ One", "○ Two (preselected)",
		"? [picture: Badge] Badge lags (Fix or Ignore)",
		"Choose any of:", "□ Alpha", "□ Beta red",
		"✎ Days (answer in your own words)",
		"[diagram] [drawing]",
	]);
});

test("a long option is kept whole up to its cap; credentials are redacted", () => {
	const long = "word ".repeat(300).trim();
	const [, , opt] = lines(`<p>Q</p><label><input type="radio" name="a"> ${long}</label><label><input type="radio" name="a"> token=abc123secret</label>`);
	expect(opt).toBe(`○ ${long}`);
	expect(lines(`<label><input type="radio" name="a"> token=abc123secret</label>`)).toEqual(["Choose one of:", "○ token=[redacted]"]);
	const huge = lines(`<label><input type="radio" name="a"> ${"x".repeat(5000)}</label>`)[1];
	expect(huge.length).toBe(2002);
	expect(huge.endsWith("…")).toBe(true);
});

test("an older omp's question and options are read; any other shape is unsupported, never guessed", () => {
	expect(askLines(askForm({ question: "Ship it?", options: ["Yes", { label: "No" }] }).parts).map((l) => l.text)).toEqual(["Ship it?", "Choose one of:", "○ Yes", "○ No"]);
	expect(askForm({ prompt: "x" })).toEqual({ parts: null, why: "its ask is in a form roundhouse can't read" });
	expect(askForm({ html: "<form><script>x</script></form>" })).toEqual({ parts: null, why: "its form has no text roundhouse can show (only markup it doesn't read)" });
});

test("only the ask tool call with that id is read from a transcript", () => {
	const dir = mkdtempSync(join(tmpdir(), "roundhouse-ask-")), file = join(dir, "t.jsonl");
	try {
		const msg = (content) => JSON.stringify({ type: "message", message: { role: "assistant", content } });
		writeFileSync(file, [
			msg([{ type: "toolCall", id: "c1", name: "bash", arguments: { html: "<p>not a question</p>" } }]),
			msg([{ type: "toolCall", id: "c2|fc_1", name: "ask", arguments: { i: "x", html: "<p>Which one?</p>" } }]),
			"torn {",
		].join("\n"));
		expect(askInTranscript(file, "c2|fc_1")).toEqual({ parts: [{ kind: "text", text: "Which one?", head: false }] });
		expect(askInTranscript(file, "c1")).toBeNull();
		expect(askInTranscript(join(dir, "missing.jsonl"), "c2|fc_1")).toBeNull();
	} finally { rmSync(dir, { recursive: true, force: true }); }
});
