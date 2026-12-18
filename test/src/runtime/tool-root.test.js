// runtime/tool-root.js: toolHash.
import { describe, expect } from "bun:test";
import * as fs from "node:fs";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { TOOL_DIRS, toolHash, toolVersion } from "../../../src/runtime/tool-root.ts";
import { concurrent as test, scratchDir } from "../../support/loop-fixture.js";

const tmp = () => scratchDir("roundhouse-core-");

describe("toolHash", () => {
	test("`toolHash` is unchanged by a `.DS_Store` or swap file or a plugin file, and changes when any nested module, workspace, extension or prompt changes", () => {
		const dir = tmp(), root = join(import.meta.dir, "../../..");
		for (const d of [...TOOL_DIRS, "tern"]) fs.cpSync(join(root, d), join(dir, d), { recursive: true });
		fs.cpSync(join(root, "plugin.toml"), join(dir, "plugin.toml"));
		const before = toolHash(dir);
		for (const f of ["src/.DS_Store", "bin/.DS_Store", "src/x.swp", "src/loop/.core.js.swp", "src/loop/core.js~"]) writeFileSync(join(dir, f), "junk");
		expect(toolHash(dir)).toBe(before);
		// the plugin isn't covered (Tern reloads it; the loop doesn't run it), and the header says so
		for (const f of ["plugin.toml", "tern/host/main.luau", "tern/host/watcher.luau", "tern/ui/dashboard/main.luau"]) fs.appendFileSync(join(dir, f), "\n-- edited\n");
		expect(toolHash(dir)).toBe(before);
		let last = before;
		for (const f of ["src/loop/core.js", "src/tower/tower-view.ts", "apps/cli/main.ts", "apps/cli/package.json", "omp/extensions/kata.ts", "omp/prompts/roundhouse-next.md"]) {
			fs.appendFileSync(join(dir, f), "\n// edited\n");
			expect([f, toolHash(dir)]).not.toEqual([f, last]);
			last = toolHash(dir);
		}
	});
});

describe("toolVersion", () => {
	test("`toolVersion` is package.json's version, whatever plugin.toml's says; null when package.json has none", () => {
		const dir = tmp();
		writeFileSync(join(dir, "plugin.toml"), `version = "7.7.7"\n`);
		expect(toolVersion(dir)).toBeNull();
		writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "roundhouse" }));
		expect(toolVersion(dir)).toBeNull();
		writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "1.2.3" }));
		expect(toolVersion(dir)).toBe("1.2.3");
	});
});
