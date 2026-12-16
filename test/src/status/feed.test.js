// status/feed.js: appendFeed and readFeed.
import { describe, expect } from "bun:test";
import * as fs from "node:fs";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendFeed, readFeed } from "../../../src/status/feed.js";
import { concurrent as test, scratchDir } from "../../support/loop-fixture.js";

const tmp = () => scratchDir("roundhouse-core-");

describe("readFeed", () => {
	const entry = (text) => JSON.stringify({ time: 0, level: "info", issue: null, text });
	test("newest first, at most n; torn, textless and non-object lines are skipped; no file is none", () => {
		const f = join(tmp(), "feed.jsonl");
		expect(readFeed(f)).toEqual([]);
		writeFileSync(f, [entry("1"), entry("2"), "{torn", JSON.stringify({ level: "info" }), JSON.stringify({ text: 5 }), "null", '"s"', entry("3"), '{"text":"cut'].join("\n"));
		expect(readFeed(f).map((e) => e.text)).toEqual(["3", "2", "1"]);
		expect(readFeed(f, 2).map((e) => e.text)).toEqual(["3", "2"]);
		writeFileSync(f, Array.from({ length: 30 }, (_, i) => entry(String(i))).join("\n"));
		expect(readFeed(f).map((e) => e.text)).toEqual(Array.from({ length: 20 }, (_, i) => String(29 - i)));
	});
	test("only the last 64 KiB are read, and a window starting mid-line skips that line even where its tail parses", () => {
		const f = join(tmp(), "feed.jsonl"), tail = JSON.stringify({ text: "partial" });
		const lines = [];
		let len = 0;
		for (let i = 0; len < 60_000; i++) { const l = entry(`e${i}`); lines.push(l); len += l.length + 1; }
		const room = 65_536 - (tail.length + 1) - len; // the window's bytes after the partial line and the e lines
		lines.push(JSON.stringify({ text: "last", pad: "p".repeat(room - JSON.stringify({ text: "last", pad: "" }).length - 1) }));
		writeFileSync(f, `${entry("before the window")}\nx${tail}\n${lines.join("\n")}\n`); // the window starts at x's {
		expect(fs.statSync(f).size - 65_536).toBe(entry("before the window").length + 2);
		const read = readFeed(f, 10_000).map((e) => e.text);
		expect(read).toHaveLength(lines.length);
		expect([read[0], read.at(-1)]).toEqual(["last", "e0"]);
		expect(read).not.toContain("partial");
		expect(read).not.toContain("before the window");
	});
	test("an entry appended after a torn last line is read, and the torn line isn't", () => {
		const f = join(tmp(), "feed.jsonl");
		writeFileSync(f, `${entry("1")}\n{"time":0,"level":"info","text":"cut sh`); // a writer killed mid-append
		appendFeed(f, { time: 0, level: "info", issue: null, text: "2" });
		expect(readFeed(f).map((e) => e.text)).toEqual(["2", "1"]);
		appendFeed(f, { time: 0, level: "info", issue: null, text: "3" });
		expect(readFeed(f).map((e) => e.text)).toEqual(["3", "2", "1"]);
	});
	test("an append past the cap cuts the file to its newest whole lines, the new entry last", () => {
		const f = join(tmp(), "feed.jsonl"), cap = 4096;
		writeFileSync(f, Array.from({ length: 100 }, (_, i) => entry(`old ${i}`)).join("\n") + "\n");
		expect(fs.statSync(f).size).toBeGreaterThan(cap);
		appendFeed(f, { time: 0, level: "info", issue: null, text: "new" }, cap);
		const lines = readFileSync(f, "utf8").split("\n");
		expect(fs.statSync(f).size).toBeLessThanOrEqual(cap);
		expect(lines.at(-1)).toBe("");
		expect(lines.slice(0, -1).map((l) => JSON.parse(l).text)).toEqual([...Array.from({ length: lines.length - 2 }, (_, i) => `old ${100 - (lines.length - 2) + i}`), "new"]);
		for (let i = 0; i < 200; i++) appendFeed(f, { time: 0, level: "info", issue: null, text: `more ${i}` }, cap);
		expect(fs.statSync(f).size).toBeLessThanOrEqual(cap);
		expect(readFeed(f, 1)[0].text).toBe("more 199");
	});
});
