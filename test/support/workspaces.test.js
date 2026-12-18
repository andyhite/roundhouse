// support/workspaces.js: the workspaces, shipped folders and boundary-crossing imports test/typecheck.js refuses.
import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { coreImports, forbiddenImports, shippedDirs, workspaces } from "./workspaces.js";
import { scratchDir } from "./loop-fixture.js";

const tree = (files) => {
	const root = scratchDir("roundhouse-workspaces-");
	for (const [f, text] of Object.entries(files)) { mkdirSync(join(root, dirname(f)), { recursive: true }); writeFileSync(join(root, f), text); }
	return root;
};

describe("workspaces", () => {
	test("this repo's workspaces ship and none crosses a boundary", () => {
		const root = join(import.meta.dir, "../..");
		expect(workspaces(root)).toContainEqual({ dir: "apps/cli", name: "@roundhouse/cli" });
		expect(shippedDirs(root)).toEqual(expect.arrayContaining(["src", "omp", "apps/cli"]));
		expect(forbiddenImports(root)).toEqual([]);
		expect(coreImports(root)).toEqual([]);
	});

	test("an import landing in a workspace from the core or another workspace is refused, however it is written; one landing in the core or its own workspace is not", () => {
		const root = tree({
			"package.json": JSON.stringify({ workspaces: ["apps/*"] }),
			"apps/cli/package.json": JSON.stringify({ name: "@x/cli" }),
			"apps/web/package.json": JSON.stringify({ name: "@x/web" }),
			"apps/cli/main.ts": `import { a } from "../../src/a.ts";\nimport { m } from "./more.ts";\nexport const x = a + m;\n`,
			"apps/cli/more.ts": "export const m = 1;\n",
			"apps/web/page.ts": `import { x } from "../cli/main.ts";\nexport const p = x;\n`,
			"src/a.ts": "export const a = 1;\n",
			"src/static.ts": `import { x } from "../apps/cli/main.ts";\nexport const s = x;\n`,
			"src/dynamic.ts": `export const d = () => import("../apps/cli/more.ts");\n`,
			"omp/reexport.ts": `export { x } from "@x/cli/main.ts";\n`,
			// named like a workspace, but in the core: what counts is where an import lands
			"src/apps/cli/main.ts": `import { a } from "../../a.ts";\nexport const y = a;\n`,
		});
		expect(shippedDirs(root)).toEqual(["src", "omp", "apps/cli", "apps/web"]);
		expect(forbiddenImports(root)).toEqual([
			"apps/web/page.ts imports ../cli/main.ts",
			"omp/reexport.ts imports @x/cli/main.ts",
			"src/dynamic.ts imports ../apps/cli/more.ts",
			"src/static.ts imports ../apps/cli/main.ts",
		]);
	});

	test("the lifecycle core reaching a concrete host or harness is refused, however deep the import; the adapters themselves may import the core", () => {
		const root = tree({
			"src/loop/runs.ts": `import { h } from "./host.ts";\nimport { b } from "./budget.ts";\nexport const r = h + b;\n`,
			"src/loop/host.ts": "export const h = 1;\n",
			"src/loop/budget.ts": `import { u } from "../integrations/omp-usage.ts";\nexport const b = u;\n`,
			"src/integrations/omp-usage.ts": "export const u = 1;\n",
			"src/integrations/tern-host.ts": `import { h } from "../loop/host.ts";\nexport const t = h;\n`,
		});
		expect(coreImports(root, ["src/loop/runs.ts", "src/loop/host.ts"])).toEqual(["src/loop/budget.ts imports ../integrations/omp-usage.ts"]);
	});
});
