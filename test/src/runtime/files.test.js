// runtime/files.js: atomicWrite, appendOnce and excludeFromGit.
import { describe, expect, spyOn } from "bun:test";
import * as fs from "node:fs";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendOnce, atomicWrite, excludeFromGit } from "../../../src/runtime/files.ts";
import { concurrent as test, scratchDir } from "../../support/loop-fixture.js";

const tmp = () => scratchDir("roundhouse-core-");

describe("files", () => {
	test("atomicWrite replaces whole and leaves no temp file", () => {
		const dir = tmp(), f = join(dir, "a.json");
		atomicWrite(f, "1");
		atomicWrite(f, "22");
		expect(readFileSync(f, "utf8")).toBe("22");
		expect(fs.readdirSync(dir)).toEqual(["a.json"]);
	});
	test("a write that fails partway (disk full) leaves the target unchanged and no temp file", () => {
		const dir = tmp(), f = join(dir, "a.json");
		atomicWrite(f, "old");
		const real = fs.writeFileSync;
		const full = spyOn(fs, "writeFileSync").mockImplementation((to) => {
			real(to, "ne");
			throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
		});
		try { expect(() => atomicWrite(f, "new")).toThrow(/ENOSPC/); } finally { full.mockRestore(); }
		expect(readFileSync(f, "utf8")).toBe("old");
		expect(fs.readdirSync(dir)).toEqual(["a.json"]);
	});
	test("atomicWrite fsyncs the data before the rename", () => {
		const f = join(tmp(), "a.json"), order = [];
		const sync = spyOn(fs, "fsyncSync").mockImplementation((fd) => { order.push(["fsync", fs.fstatSync(fd).size]); });
		const rename = spyOn(fs, "renameSync");
		try {
			rename.mockImplementation(() => { order.push(["rename"]); });
			atomicWrite(f, "data");
		} finally { sync.mockRestore(); rename.mockRestore(); }
		expect(order).toEqual([["fsync", 4], ["rename"]]);
	});
});

describe("jsonl", () => {
	test("a run is appended once", () => {
		const f = join(tmp(), "x", "log.jsonl");
		expect(appendOnce(f, { runId: "r1", a: 1 })).toBe(true);
		expect(appendOnce(f, { runId: "r1", a: 2 })).toBe(false);
		expect(appendOnce(f, { runId: "r2" })).toBe(true);
		expect(readFileSync(f, "utf8").trim().split("\n")).toHaveLength(2);
	});
	test("after a partial last line the record starts its own line; complete records stay parseable", () => {
		const f = join(tmp(), "log.jsonl");
		writeFileSync(f, `${JSON.stringify({ runId: "r1" })}\n{"runId":"r2","cut`);
		expect(appendOnce(f, { runId: "r2", whole: true })).toBe(true);
		const lines = readFileSync(f, "utf8").split("\n");
		expect(lines.at(-1)).toBe("");
		expect(JSON.parse(lines[0])).toEqual({ runId: "r1" });
		expect(JSON.parse(lines[2])).toEqual({ runId: "r2", whole: true });
		expect(appendOnce(f, { runId: "r2" })).toBe(false);
	});
});

describe("excludeFromGit", () => {
	test("each path is added once, rooted with /, to info/exclude, after any line without a newline", () => {
		const common = tmp(), file = join(common, "info", "exclude");
		excludeFromGit(common, []);
		expect(existsSync(file)).toBe(false);
		excludeFromGit(common, [".omp/extensions/kata.js", "a b"]);
		excludeFromGit(common, [".omp/extensions/kata.js"]);
		expect(readFileSync(file, "utf8")).toBe("/.omp/extensions/kata.js\n/a b\n");
		writeFileSync(file, "# mine\nx");
		excludeFromGit(common, ["x"]);
		expect(readFileSync(file, "utf8")).toBe("# mine\nx\n/x\n");
	});
});
