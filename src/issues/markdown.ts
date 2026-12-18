// An issue's description as Markdown, for the Project inspector (tern/ui/project/inspector.luau draws what this returns:
// `roundhouse issue --json`'s bodyMd). Presentation only: the issue's text is untouched, and nothing returned edits kata, records
// anything or acts. The text is untrusted, so:
// - it is only ever a node's `x` (drawn as text, never as markup), and the tags and attributes are the fixed ones below;
// - links are inert: no href, no handler. A link to http(s) or mailto shows its target after the label so it can be read and
//   copied; any other target (javascript:, data:, file:, a relative path) shows the label alone, as plain text;
// - an image is never loaded: its alt text is drawn in brackets.
// Supported: ATX headings, paragraphs (their line breaks kept, as the plain text showed them), bullet and numbered lists (nested;
// `- [ ]`/`- [x]` boxes that only show the text's state), block quotes, rules, fenced and indented code (literal), `|` table
// lines (literal, as code), `code`, **strong**, *emphasis*, ~~strike~~, links and backslash escapes. Anything else (setext
// headings, reference links, raw HTML) stays as the text it is. A parse spends at most BUDGET delimiter and bracket scans and
// reads at most MAX_SOURCE characters, so text built to make it slow reads as plain text.

// One element as the inspector draws it: its tag, the props it gives the element (class, text, role, aria-*, data-*, title, tabindex,
// icon: a fixed set, the text only ever `text`) and its children.
export interface MdNode { t: "div" | "span" | "pre"; a: Record<string, string>; k: MdNode[] }
interface Raw { t: MdNode["t"]; c?: string; x?: string; a?: Record<string, string>; k?: Raw[] }

export const MAX_SOURCE = 16 * 1024; // what the host keeps of a description (tern/host/dashboard.luau's DETAIL_BODY)
const MAX_DEPTH = 4; // nesting of lists and quotes; deeper reads as text
const MAX_INLINE_DEPTH = 5;
const BUDGET = 20_000;
const MAX_NODES = 2000;

interface State { left: number }

const blank = (l: string) => /^\s*$/.test(l);
const indentOf = (l: string) => /^ */.exec(l)![0].length;
const alnum = (ch: string) => /^[\p{L}\p{N}]$/u.test(ch);
const space = (ch: string) => /^\s$/.test(ch);
const safe = (url: string) => /^(https?:\/\/\S+|mailto:\S+)$/i.test(url);
const text = (x: string): Raw => ({ t: "span", x });
const el = (t: Raw["t"], c: string | undefined, a: Record<string, string> | undefined, k: Raw[]): Raw => {
	// one plain text child is the node's own text: no element for it
	const lone = k.length === 1 && k[0].t === "span" && k[0].c === undefined && k[0].a === undefined && k[0].k === undefined ? k[0].x : undefined;
	return { t, ...(c === undefined ? {} : { c }), ...(a ? { a } : {}), ...(lone === undefined ? { k } : { x: lone }) };
};

// `[label](url "title")` at s[i] === "[": label, url, the index after it; null when s from i isn't one
function parseLink(s: string, i: number, st: State): [string, string, number] | null {
	const n = s.length;
	let depth = 1, j = i + 1;
	while (j < n) {
		if (--st.left < 0) return null;
		const c = s[j];
		if (c === "\\") j++;
		else if (c === "[") depth++;
		else if (c === "]" && --depth === 0) break;
		j++;
	}
	if (depth !== 0 || s.charAt(j + 1) !== "(") return null;
	const label = s.slice(i + 1, j);
	let k = j + 2;
	while (s.charAt(k) === " ") k++;
	let url: string;
	if (s.charAt(k) === "<") {
		const e = s.indexOf(">", k + 1);
		if (e < 0) return null;
		url = s.slice(k + 1, e);
		k = e + 1;
	} else {
		let d = 0, e = k;
		while (e < n) {
			const c = s[e];
			if (c === "\\") e++;
			else if (c === "(") d++;
			else if (c === ")") {
				if (d === 0) break;
				d--;
			} else if (space(c)) break;
			e++;
		}
		url = s.slice(k, e);
		k = e;
	}
	const titled = /\s+(?:"[^"]*"|'[^']*')/y;
	titled.lastIndex = k;
	const title = titled.exec(s);
	if (title) k += title[0].length;
	while (s.charAt(k) === " ") k++;
	return s.charAt(k) === ")" ? [label, url, k + 1] : null;
}

function inline(s: string, depth: number, st: State): Raw[] {
	if (depth >= MAX_INLINE_DEPTH) return [text(s)];
	const out: Raw[] = [];
	let buf = "";
	const flush = () => {
		if (buf) out.push(text(buf));
		buf = "";
	};
	const special = /[\\`!\[<*_~]/g;
	let i = 0;
	while (i < s.length) {
		special.lastIndex = i;
		const m = special.exec(s);
		if (!m) {
			buf += s.slice(i);
			break;
		}
		buf += s.slice(i, m.index);
		i = m.index;
		const c = s[i];
		if (c === "\\") {
			const nx = s.charAt(i + 1);
			if (/^[!-/:-@[-`{-~]$/.test(nx)) {
				buf += nx;
				i += 2;
			} else {
				buf += c;
				i++;
			}
		} else if (c === "`") {
			let len = 1;
			while (s[i + len] === "`") len++;
			let close = -1;
			const ticks = /`+/g;
			ticks.lastIndex = i + len;
			for (let run = ticks.exec(s); run && --st.left > 0; run = ticks.exec(s)) {
				if (run[0].length === len) {
					close = run.index;
					break;
				}
			}
			if (close >= 0) {
				let code = s.slice(i + len, close).replace(/\n/g, " ");
				if (code.length > 2 && code.startsWith(" ") && code.endsWith(" ") && /[^ ]/.test(code)) code = code.slice(1, -1);
				flush();
				out.push({ t: "span", c: "rhq-md-ic", x: code });
				i = close + len;
			} else {
				buf += "`".repeat(len);
				i += len;
			}
		} else if (c === "[" || (c === "!" && s.charAt(i + 1) === "[")) {
			const img = c === "!";
			const link = parseLink(s, img ? i + 1 : i, st);
			if (link) {
				const [label, url, after] = link;
				flush();
				if (img) out.push({ t: "span", c: "rhq-md-note", x: label ? `[image: ${label}]` : "[image]" });
				else out.push(linkNode(label, url, depth, st));
				i = after;
			} else {
				buf += c;
				i++;
			}
		} else if (c === "<") {
			const autolink = /<([A-Za-z][A-Za-z0-9+.-]*:[^\s<>]*)>/y;
			autolink.lastIndex = i;
			const auto = autolink.exec(s);
			if (auto) {
				flush();
				out.push(linkNode(auto[1], auto[1], depth, st));
				i += auto[0].length;
			} else {
				buf += c;
				i++;
			}
		} else if (c === "!") {
			buf += c;
			i++;
		} else {
			// * _ ~: a run opens emphasis (** and ~~ strong and strike, one * or _ emphasis) when a matching run closes it
			let run = 1;
			while (s[i + run] === c) run++;
			const want = c === "~" ? (run >= 2 ? 2 : 0) : Math.min(run, 2);
			const after = s.charAt(i + want);
			const opens = want > 0 && after !== "" && !space(after) && !(c === "_" && i > 0 && alnum(s[i - 1]));
			let close = -1;
			if (opens) {
				const d = c.repeat(want);
				let j = i + want;
				while (st.left > 0) {
					st.left--;
					const a = s.indexOf(d, j);
					if (a < 0) break;
					let b = a;
					while (s[b + 1] === c) b++;
					const r = b - a + 1;
					if (r === want || (want === 2 && r > 2)) {
						const at = b - want + 1; // of a longer run, the last `want`: the rest belongs to the text
						if (at > i + want && !space(s[at - 1]) && !(c === "_" && alnum(s.charAt(b + 1)))) {
							close = at;
							break;
						}
					}
					j = b + 1;
				}
			}
			if (close >= 0) {
				flush();
				out.push({ t: "span", c: c === "~" ? "rhq-md-del" : want === 2 ? "rhq-md-strong" : "rhq-md-em", k: inline(s.slice(i + want, close), depth + 1, st) });
				i = close + want;
			} else {
				buf += c.repeat(run);
				i += run;
			}
		}
	}
	flush();
	return out;
}

// A link is only ever drawn, never followed: a safe target is shown after its label, any other is dropped.
function linkNode(label: string, url: string, depth: number, st: State): Raw {
	const k = inline(label, depth + 1, st);
	if (!safe(url)) return { t: "span", k };
	if (label !== url) k.push({ t: "span", c: "rhq-md-note", x: ` (${url})` });
	return { t: "span", c: "rhq-md-link", a: { title: url }, k };
}

const heading = (l: string): [number, string] | null => {
	const m = /^ {0,3}(#{1,6})[ ]+(.*?)\s*$/.exec(l);
	if (!m) return null;
	const t = m[2].replace(/\s+#+$/, "").replace(/^#+$/, "");
	return t === "" ? null : [m[1].length, t];
};
// an opening fence: its character, length, info string and indent
const fence = (l: string): [string, number, string, number] | null => {
	const m = /^( {0,3})(`{3,})\s*([^`]*)$/.exec(l) ?? /^( {0,3})(~{3,})\s*(.*)$/.exec(l);
	return m ? [m[2][0], m[2].length, m[3], m[1].length] : null;
};
const isRule = (l: string) => indentOf(l) < 4 && /^(?:-{3,}|\*{3,}|_{3,})$/.test(l.replace(/\s/g, ""));
const isQuote = (l: string) => /^ {0,3}>/.test(l);
const isTable = (l: string) => /^\s*\|/.test(l);
// a list item's marker line: indent, whether numbered, its number, the content's column and its first text
function itemStart(l: string): { ind: number; ordered: boolean; num: number; content: number; rest: string } | null {
	const m = /^( *)([-+*])( +)(.*)$/.exec(l);
	if (m) return { ind: m[1].length, ordered: false, num: 0, content: m[1].length + 1 + Math.min(m[3].length, 4), rest: m[4] };
	const o = /^( *)(\d{1,9})([.)])( +)(.*)$/.exec(l);
	return o ? { ind: o[1].length, ordered: true, num: Number(o[2]), content: o[1].length + o[2].length + 1 + Math.min(o[4].length, 4), rest: o[5] } : null;
}
function startsBlock(l: string): boolean {
	if (fence(l) || heading(l) || isRule(l) || isQuote(l) || isTable(l)) return true;
	const it = itemStart(l);
	return it !== null && indentOf(l) < 4 && (!it.ordered || it.num === 1);
}

const para = (ls: string[], st: State) => el("div", "rhq-text rhq-md-p", undefined, inline(ls.join("\n"), 0, st));
const code = (body: string, aria: string, lang?: string, extra = ""): Raw =>
	({ t: "pre", c: `rhq-md-code${extra}`, a: { tabindex: "0", "aria-label": aria, ...(lang ? { "data-lang": lang } : {}) }, x: body });

function parse(ls: string[], depth: number, st: State): Raw[] {
	const out: Raw[] = [];
	const nested = (inner: string[]) => (depth < MAX_DEPTH ? parse(inner, depth + 1, st) : [para(inner, st)]);
	let i = 0;
	while (i < ls.length) {
		const l = ls[i];
		const fenced = fence(l), head = heading(l);
		if (blank(l)) {
			i++;
		} else if (fenced) {
			const [ch, len, info, ind] = fenced;
			const body: string[] = [];
			const closing = new RegExp(`^ {0,3}${ch === "`" ? "`" : "~"}{${len},}\\s*$`);
			for (i++; i < ls.length && !closing.test(ls[i]); i++) body.push(ls[i].slice(Math.min(indentOf(ls[i]), ind)));
			i++; // the closing fence; an unclosed one ran to the end
			const lang = /^\S+/.exec(info)?.[0];
			out.push(code(body.join("\n"), lang ? `${lang} code` : "Code", lang));
		} else if (head) {
			out.push(el("div", "rhq-md-h", { role: "heading", "aria-level": `${head[0]}`, "data-level": `${head[0]}` }, inline(head[1], 0, st)));
			i++;
		} else if (isRule(l)) {
			out.push({ t: "div", c: "rhq-md-hr", a: { role: "separator" } });
			i++;
		} else if (isQuote(l)) {
			const inner: string[] = [];
			for (; i < ls.length && isQuote(ls[i]); i++) inner.push(ls[i].replace(/^ {0,3}> ?/, ""));
			out.push({ t: "div", c: "rhq-md-quote", k: nested(inner) });
		} else if (itemStart(l)) {
			const first = itemStart(l)!;
			const items: Raw[] = [];
			let n = first.num;
			while (i < ls.length) {
				const it = itemStart(ls[i]);
				if (!it || it.ordered !== first.ordered || it.ind > first.ind + 1) break;
				const inner = [it.rest];
				i++;
				while (i < ls.length) {
					const ln = ls[i];
					if (blank(ln)) {
						let j = i;
						while (j < ls.length && blank(ls[j])) j++;
						if (j >= ls.length || indentOf(ls[j]) <= it.ind) break;
						while (i < j) {
							inner.push("");
							i++;
						}
					} else if (indentOf(ln) > it.ind || !(itemStart(ln) || startsBlock(ln) || blank(ls[i - 1]))) {
						// indented under the marker, or a lazy continuation of the item's paragraph
						inner.push(ln.slice(Math.min(indentOf(ln), it.content)));
						i++;
					} else break;
				}
				const box = /^\[([ xX])\](?:\s+(.*))?$/.exec(inner[0]);
				if (box) inner[0] = box[2] ?? "";
				const checked = box ? box[1] !== " " : false;
				const mark: Raw = box
					? { t: "span", c: checked ? "rhp-sym rhq-md-box" : "rhp-sym rhp-ring rhq-md-box", a: { ...(checked ? { icon: "check", "data-tone": "success" } : {}), role: "checkbox",
						"aria-checked": `${checked}`, "aria-readonly": "true", "aria-label": checked ? "Checked" : "Not checked" } }
					: { t: "span", c: "rhq-md-mark", a: { "aria-hidden": "true" }, x: first.ordered ? `${n}.` : "•" };
				n++;
				items.push({ t: "div", c: "rhq-md-item", a: { role: "listitem" }, k: [mark, { t: "div", c: "rhq-md-body", k: nested(inner) }] });
				while (i < ls.length && blank(ls[i])) i++;
			}
			out.push({ t: "div", c: "rhq-md-list", a: { role: "list" }, k: items });
		} else if (isTable(l)) {
			const rows: string[] = [];
			for (; i < ls.length && isTable(ls[i]); i++) rows.push(ls[i].trimStart());
			out.push(code(rows.join("\n"), "Table", undefined, " rhq-md-table"));
		} else if (indentOf(l) >= 4) {
			const body: string[] = [];
			for (; i < ls.length; i++) {
				if (indentOf(ls[i]) >= 4) body.push(ls[i].slice(4));
				else if (blank(ls[i]) && i + 1 < ls.length && indentOf(ls[i + 1]) >= 4) body.push("");
				else break;
			}
			out.push(code(body.join("\n"), "Code"));
		} else {
			const lines = [];
			do lines.push(ls[i++].trimStart()); while (i < ls.length && !blank(ls[i]) && !startsBlock(ls[i]));
			out.push(para(lines, st));
		}
	}
	return out;
}

const size = (ns: Raw[]): number => ns.reduce((n, x) => n + 1 + size(x.k ?? []), 0);
// the wire form: the props the inspector hands kit.el whole (class and text among them)
const wire = ({ t, c, x, a, k }: Raw): MdNode => ({ t, a: { ...(c === undefined ? {} : { class: c }), ...(x === undefined ? {} : { text: x }), ...a }, k: (k ?? []).map(wire) });

// The description as elements for the inspector to draw; [] for none. Leading tabs count four spaces, tabs elsewhere stay. A
// description that makes more than MAX_NODES elements is drawn as the plain text it is, so the read stays small.
export function markdownTree(src: string): MdNode[] {
	const read = src.slice(0, MAX_SOURCE);
	const tree = parse(read.split("\n").map((l) => l.replace(/\r$/, "").replace(/^[ \t]+/, (lead) => lead.replace(/\t/g, "    "))), 0, { left: BUDGET });
	return (size(tree) > MAX_NODES ? [{ t: "div", c: "rhq-text rhq-md-p", x: read } as Raw] : tree).map(wire);
}
