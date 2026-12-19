// A live omp question's own words: the `ask` tool call a session's omp has open, read from its transcript by its tool
// call id (the ask id its state file names), and its form turned into inert text. Only that one call is read: no other
// tool's data and no other transcript line leave here. The form is HTML the agent wrote (omp's ask takes `html`; an
// older omp's took `question` and `options`): nothing of it is rendered or kept as markup. Its paragraphs, legends and
// headings become text, each radio or checkbox group (by name) or select a choice with its options' labels (checked:
// what the agent preselected, its recommendation), a text field or textarea a field to answer in words, a booldeck card
// a yes/no question and a picture its alt text. Every string is redacted (src/runtime/redact.ts: terminal escapes and
// credentials) and capped. A form none of that reads anything from is unsupported, with why, never a guess.
import { readFileSync } from "node:fs";
import { isRecord } from "../runtime/files.ts";
import { redact } from "../runtime/redact.ts";

export interface AskOption { label: string; checked: boolean }
export type AskPart =
	| { kind: "text"; text: string; head: boolean }
	| { kind: "choice"; name: string; multiple: boolean; options: AskOption[] }
	| { kind: "field"; label: string }
	| { kind: "card"; text: string; yes: string; no: string };
export type AskForm = { parts: AskPart[] } | { parts: null; why: string };

const TEXT = 4000, LABEL = 2000, PARTS = 200;
const clean = (s: string, max: number) => { const t = redact(s.replace(/\s+/g, " ").trim()); return t.length > max ? `${t.slice(0, max - 1)}…` : t; };
const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
	if (e[0] !== "#") return ENTITY[e.toLowerCase()] ?? m;
	const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
	return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
});
const attrsOf = (s: string) => {
	const out = new Map<string, string>();
	for (const m of s.matchAll(/([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) out.set(m[1].toLowerCase(), decode(m[2] ?? m[3] ?? m[4] ?? ""));
	return out;
};
const table = (names: string): Record<string, true> => Object.fromEntries(names.split(" ").map((n) => [n, true]));
// Elements whose contents are never text: code that would run, styling, drawings.
const OPAQUE = table("script style template svg math iframe object noscript head title");
// Elements that end a run of text.
const BLOCK = table("p div br hr legend fieldset form section li ul ol tr table pre blockquote h1 h2 h3 h4 h5 h6 dt dd summary details");
const HEAD = table("legend h1 h2 h3 h4 h5 h6 summary");
const FIELD = table("text number date email url tel search time datetime-local month week password");

// The parts an ask's HTML form shows a person, in order.
export function formParts(html: string): AskPart[] {
	const parts: AskPart[] = [], choices = new Map<string, Extract<AskPart, { kind: "choice" }>>();
	let buf = "", head = false, opaque: string | null = null;
	let label: { text: string; input: Map<string, string> | null; field: string | null } | null = null;
	let select: { name: string; multiple: boolean; options: AskOption[]; option: { text: string; checked: boolean } | null } | null = null;
	let card: { text: string } | null = null, deck = { yes: "Yes", no: "No" };
	const flush = () => {
		const t = clean(buf, TEXT);
		buf = "";
		if (t) parts.push({ kind: "text", text: t, head });
		head = false;
	};
	const option = (name: string, type: string, text: string, checked: boolean) => {
		const key = `${type}\t${name}`;
		let c = choices.get(key);
		if (!c) { c = { kind: "choice", name, multiple: type === "checkbox", options: [] }; choices.set(key, c); parts.push(c); }
		c.options.push({ label: clean(text, LABEL), checked });
	};
	for (const m of html.replace(/<!--[\s\S]*?(?:-->|$)/g, "").matchAll(/<(\/?)([a-zA-Z][\w-]*)([^>]*)>|([^<]+|<)/g)) {
		const [, close, rawName, rawAttrs, chars] = m;
		if (chars !== undefined) {
			if (opaque) continue;
			const t = decode(chars);
			if (select?.option) select.option.text += t;
			else if (card) card.text += t;
			else if (label) label.text += t;
			else buf += t;
			continue;
		}
		const name = rawName.toLowerCase();
		if (opaque) { if (close && name === opaque) opaque = null; continue; }
		if (OPAQUE[name]) { if (!close && !/\/\s*$/.test(rawAttrs)) opaque = name; if (name === "svg") buf += " [drawing] "; continue; }
		const a = close ? new Map<string, string>() : attrsOf(rawAttrs);
		if (BLOCK[name] && !label && !card) { flush(); if (!close && HEAD[name]) head = true; if (!close && name === "pre" && /\bmermaid\b/.test(a.get("class") ?? "")) { buf += "[diagram]"; opaque = "pre"; } continue; }
		if (name === "img") { const alt = a.get("alt")?.trim(); const t = ` [picture${alt ? `: ${alt}` : ""}] `; if (card) card.text += t; else if (label) label.text += t; else buf += t; continue; }
		if (name === "booldeck") { if (!close) { flush(); deck = { yes: clean(a.get("yes") ?? "", LABEL) || "Yes", no: clean(a.get("no") ?? "", LABEL) || "No" }; } continue; }
		if (name === "card") {
			if (!close) { flush(); card = { text: "" }; }
			else if (card) { const t = clean(card.text, TEXT); if (t) parts.push({ kind: "card", text: t, ...deck }); card = null; }
			continue;
		}
		if (name === "label") {
			if (!close) { flush(); label = { text: "", input: null, field: null }; continue; }
			if (!label) continue;
			const l = label, t = l.text.trim() || l.input?.get("value") || l.input?.get("name") || "";
			label = null;
			if (l.input) option(l.input.get("name") ?? "", l.input.get("type") ?? "", t, l.input.has("checked"));
			else if (l.field !== null) parts.push({ kind: "field", label: clean(t || l.field, LABEL) });
			else buf += ` ${t} `;
			continue;
		}
		if (name === "input" && !close) {
			const type = (a.get("type") ?? "").toLowerCase();
			if (type === "radio" || type === "checkbox") { if (label && !label.input) label.input = a; else option(a.get("name") ?? "", type, a.get("value") ?? a.get("name") ?? "", a.has("checked")); }
			else if (FIELD[type || "text"]) { const what = a.get("placeholder") || a.get("name") || "an answer"; if (label) label.field ??= what; else { flush(); parts.push({ kind: "field", label: clean(what, LABEL) }); } }
			continue;
		}
		if (name === "textarea") {
			if (!close) { const what = a.get("placeholder") || a.get("name") || "an answer"; if (label) label.field ??= what; else { flush(); parts.push({ kind: "field", label: clean(what, LABEL) }); } opaque = "textarea"; }
			continue;
		}
		if (name === "select") {
			if (!close) { if (!label) flush(); select = { name: a.get("name") ?? "", multiple: a.has("multiple"), options: [], option: null }; continue; }
			if (!select) continue;
			const s = select;
			select = null;
			if (label) { buf += ` ${label.text} `; label.text = ""; }
			flush();
			const c: AskPart = { kind: "choice", name: s.name, multiple: s.multiple, options: s.options };
			if (c.options.length) parts.push(c);
			continue;
		}
		if (name === "option" && select) {
			const o = select.option;
			if (o) select.options.push({ label: clean(o.text, LABEL), checked: o.checked });
			select.option = close ? null : { text: "", checked: a.has("selected") };
			continue;
		}
	}
	flush();
	const kept = parts.filter((p) => p.kind !== "choice" || p.options.length);
	return kept.length > PARTS ? [...kept.slice(0, PARTS), { kind: "text", text: `… ${kept.length - PARTS} more parts are in its transcript.`, head: false }] : kept;
}

// What an ask tool call's arguments show, or why they show nothing.
export function askForm(args: unknown): AskForm {
	if (!isRecord(args)) return { parts: null, why: "its ask carries no form" };
	if (typeof args.html === "string") {
		const parts = formParts(args.html);
		return parts.length ? { parts } : { parts: null, why: "its form has no text roundhouse can show (only markup it doesn't read)" };
	}
	if (typeof args.question === "string") {
		const options = (Array.isArray(args.options) ? args.options : []).flatMap((o): AskOption[] => {
			const t = typeof o === "string" ? o : isRecord(o) && typeof o.label === "string" ? o.label : null;
			return t ? [{ label: clean(t, LABEL), checked: false }] : [];
		});
		const parts: AskPart[] = [{ kind: "text", text: clean(args.question, TEXT), head: false }];
		if (options.length) parts.push({ kind: "choice", name: "", multiple: args.multi === true, options });
		return { parts };
	}
	return { parts: null, why: "its ask is in a form roundhouse can't read" };
}

// The ask tool call `ask` in transcript file (the newest with that id), its form read; null when the file holds none.
export function askInTranscript(file: string, ask: string): AskForm | null {
	let text: string;
	try { text = readFileSync(file, "utf8"); } catch { return null; }
	const needle = JSON.stringify(ask);
	let found: AskForm | null = null;
	for (const line of text.split("\n")) {
		if (!line.includes(needle)) continue;
		let e: unknown;
		try { e = JSON.parse(line); } catch { continue; }
		const m = isRecord(e) && e.type === "message" && isRecord(e.message) ? e.message : null;
		if (m?.role !== "assistant" || !Array.isArray(m.content)) continue;
		for (const c of m.content) if (isRecord(c) && c.type === "toolCall" && c.id === ask && c.name === "ask") found = askForm(c.arguments);
	}
	return found;
}

// A form's parts as lines a terminal shows, for the CLI and the terminal views alike: head marks a legend or heading.
export function askLines(parts: AskPart[]): { text: string; head: boolean }[] {
	return parts.flatMap((p) => p.kind === "text" ? [{ text: p.text, head: p.head }]
		: p.kind === "field" ? [{ text: `✎ ${p.label} (answer in your own words)`, head: false }]
		: p.kind === "card" ? [{ text: `? ${p.text} (${p.yes} or ${p.no})`, head: false }]
		: [{ text: p.multiple ? "Choose any of:" : "Choose one of:", head: false },
			...p.options.map((o) => ({ text: `${p.multiple ? "□" : "○"} ${o.label}${o.checked ? " (preselected)" : ""}`, head: false }))]);
}
