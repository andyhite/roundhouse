// publish/guarded.js: the guarded files and paths.
import { describe, expect } from "bun:test";
import { GUARDED, guardedFiles, guardedPath } from "../../../src/publish/guarded.ts";
import { concurrent as test } from "../../support/loop-fixture.js";

describe("guardedFiles", () => {
	test("the guarded paths are everything omp loads from the worktree root and the whole .roundhouse folder", () => expect(GUARDED).toEqual([".omp", "AGENTS.md", ".roundhouse", "CLAUDE.md", ".claude", ".agents", ".agent", ".codex", "mcp.json", ".mcp.json", "opencode.json"]));
	test("collects committed changes and every status kind, leaves out the kata link, whatever the leading space", () => {
		const status = [" M AGENTS.md", "?? .omp/commands/y.md", "!! .omp/extensions/z.js", "!! .omp/extensions/kata.js"].join("\n");
		expect(guardedFiles(".roundhouse/config.json\nAGENTS.md\n", status.trim())).toEqual([".omp/commands/y.md", ".omp/extensions/z.js", ".roundhouse/config.json", "AGENTS.md"]);
		expect(guardedFiles("", "!! .omp/extensions/kata.js\n")).toEqual([]);
	});
	test("a changed .roundhouse/config.json or any added file under .roundhouse is refused; the ignored identity .roundhouse/state.json is not, but a committed one is", () => {
		expect(guardedFiles(".roundhouse/config.json\n", "")).toEqual([".roundhouse/config.json"]);
		expect(guardedFiles("", "?? .roundhouse/anything\n!! .roundhouse/state.json")).toEqual([".roundhouse/anything"]);
		expect(guardedFiles("", "!! .roundhouse/state.json")).toEqual([]);
		expect(guardedFiles(".roundhouse/state.json\n", "")).toEqual([".roundhouse/state.json"]);
		expect(guardedPath(".roundhouse/anything", "linux")).toBe(true);
	});
	test("a guarded path: any case on every platform, never one with a .. segment; on Windows either separator, elsewhere a backslash is part of a root file's name", () => {
		for (const p of ["AGENTS.md", ".roundhouse/config.json", ".omp/x.md", ".omp\\commands\\y.md", "agents.MD", ".OMP\\x.md", "Claude.md", ".CLAUDE\\skills\\x\\SKILL.md"]) expect([p, guardedPath(p, "win32")]).toEqual([p, true]);
		for (const p of ["src\\x.js", "src/x.js", ".omp\\..\\src\\x.js", ".omp/../src/x.js", "docs\\AGENTS.md", "C:\\Users\\me\\Code\\x\\AGENTS.md", "c:/Users/me/Code/x/sub/.omp/x"]) expect([p, guardedPath(p, "win32")]).toEqual([p, false]);
		for (const platform of ["linux", "darwin"]) {
			for (const p of ["AGENTS.md", ".omp/x.md", "agents.md", ".OMP/extensions/x.js", "CLAUDE.md", ".claude/skills/x/SKILL.md", ".agents/AGENTS.md", ".agent/AGENTS.md", ".codex/config.toml", "mcp.json", ".MCP.json", "opencode.json"]) expect([p, guardedPath(p, platform)]).toEqual([p, true]);
			for (const p of [".omp\\x.md", ".omp/../src/x.js", "src/x.js", "docs/CLAUDE.md", ".agentsx/y"]) expect([p, guardedPath(p, platform)]).toEqual([p, false]);
		}
	});
});
