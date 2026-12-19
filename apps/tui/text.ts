// Text the terminal views draw in a cell budget. OpenTUI's own truncation cuts in the middle with "...", so a single-line
// field is fitted here: its line breaks and other control characters become spaces (a field never wraps), and it is cut
// at the end, by grapheme cluster and display width (Bun.stringWidth: CJK and emoji take two cells), with "…".
const segmenter = new Intl.Segmenter();

export const oneLine = (s: string) => s.replace(/[\u0000-\u001f\u007f]+/g, " ");
// Free text (a description, a comment, a draft) keeps its line breaks; every other control character (an escape
// sequence in an issue's text could drive the terminal) goes, and a tab is spaces.
export const freeText = (s: string) => s.replace(/\r\n?/g, "\n").replace(/\t/g, "  ").replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, "");

// s on one line, at most width cells wide, padded with spaces to width when pad is set.
export function fit(s: string, width: number, pad = false): string {
	const line = oneLine(s);
	if (width <= 0) return "";
	let out = line;
	if (Bun.stringWidth(line) > width) {
		out = "";
		let used = 0;
		for (const { segment } of segmenter.segment(line)) {
			const w = Bun.stringWidth(segment);
			if (used + w > width - 1) break;
			out += segment;
			used += w;
		}
		out += "…";
	}
	return pad ? out + " ".repeat(Math.max(0, width - Bun.stringWidth(out))) : out;
}

// s word-wrapped into lines at most width cells wide (a word longer than a line is cut across lines), at least one line.
export function wrap(s: string, width: number): string[] {
	const out: string[] = [];
	let cur = "", used = 0;
	for (const word of oneLine(s).split(" ")) {
		const w = Bun.stringWidth(word);
		if (used && used + 1 + w <= width) { cur += ` ${word}`; used += 1 + w; continue; }
		if (used) out.push(cur);
		cur = ""; used = 0;
		for (const { segment } of segmenter.segment(word)) {
			const g = Bun.stringWidth(segment);
			if (used + g > width && used) { out.push(cur); cur = ""; used = 0; }
			cur += segment; used += g;
		}
	}
	out.push(cur);
	return out;
}

// s right-aligned in width cells.
export const right = (s: string, width: number) => {
	const t = fit(s, width);
	return " ".repeat(Math.max(0, width - Bun.stringWidth(t))) + t;
};
