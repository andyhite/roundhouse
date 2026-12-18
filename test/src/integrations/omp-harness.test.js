// The omp harness (src/integrations/omp-harness.ts) needs nothing of the optional global Kata extension
// (omp/extensions/kata.ts): a managed session loads the managed extension alone, and nothing the harness or that
// extension imports, however deep, reaches the Kata one.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { makeOmpHarness } from "../../../src/integrations/omp-harness.ts";

const root = resolve(import.meta.dir, "../../..");
const KATA = "omp/extensions/kata.ts";

// Every repo file a module loads, following relative imports as Bun loads them.
function reached(entries) {
	const transpiler = new Bun.Transpiler({ loader: "ts" }), seen = new Set();
	const walk = (file) => {
		if (seen.has(file)) return;
		seen.add(file);
		for (const { path } of transpiler.scanImports(readFileSync(join(root, file), "utf8"))) if (path.startsWith(".")) walk(relative(root, resolve(root, dirname(file), path)));
	};
	for (const e of entries) walk(e);
	return seen;
}

test("neither the managed extension nor the omp harness reaches the global Kata extension", () => {
	const files = reached(["omp/extensions/roundhouse.ts", "src/integrations/omp-harness.ts", "src/integrations/omp-events.ts", "src/integrations/omp-rpc.ts"]);
	expect(files.has("omp/internal/guards.ts")).toBe(true); // the walk does follow the extension's own modules
	expect([...files].filter((f) => f === KATA || f.includes("extensions/kata"))).toEqual([]);
});

test("a session's invocation loads the managed extension alone", () => {
	const dir = mkdtempSync(join(tmpdir(), "roundhouse-omp-harness-"));
	try {
		const harness = makeOmpHarness({ config: { ask: { timeoutSeconds: 600 }, keepAwake: false }, env: { HOME: dir, PATH: "/usr/bin" }, platform: "darwin", tool: root, dir, subagentTier: null, run: async () => ({ code: 0, out: "", err: "" }), symlink: () => {} });
		const { argv } = harness.invocation({ role: "generator", id: "g1", runId: "r1", session: "g1-r1", target: "main" }, { project: "roundhouse", sentBack: false });
		const loaded = argv.flatMap((a, i) => (argv[i - 1] === "-e" ? [relative(root, a)] : []));
		expect(loaded).toEqual(["omp/extensions/roundhouse.ts"]);
	} finally { rmSync(dir, { recursive: true, force: true }); }
});
