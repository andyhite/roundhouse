// The omp harness (src/integrations/omp-harness.ts) needs nothing of the optional global Kata extension
// (omp/extensions/kata.ts): a managed session loads the managed extension alone, and nothing the harness or that
// extension imports, however deep, reaches the Kata one.
import { expect, test } from "bun:test";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
		const { argv } = harness.invocation({ role: "generator", id: "g1", runId: "r1", session: "g1-r1", target: "main", wt: dir }, { project: "roundhouse", sentBack: false });
		const loaded = argv.flatMap((a, i) => (argv[i - 1] === "-e" ? [relative(root, a)] : []));
		expect(loaded).toEqual(["omp/extensions/roundhouse.ts"]);
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

// An installed release (RELEASE.json at its root): its sessions run its own prompt, extension and CLI, whatever release
// another loop or the launcher's current names. A checkout's sessions keep the shared /roundhouse-next.
test("an installed release's sessions are pinned to it: their prompt, extension and the roundhouse and bun on their PATH", () => {
	const dir = mkdtempSync(join(tmpdir(), "roundhouse-omp-harness pinned ")), home = join(dir, "home"), rel = join(dir, "releases/9.0.1"), wt = join(dir, "wt");
	try {
		for (const d of ["omp/prompts", "omp/extensions", "bin"]) mkdirSync(join(rel, d), { recursive: true });
		mkdirSync(wt);
		writeFileSync(join(rel, "omp/prompts/roundhouse-next.md"), "9.0.1's procedure\n");
		writeFileSync(join(rel, "RELEASE.json"), JSON.stringify({ version: "9.0.1", platform: "darwin-arm64", bun: "1.4.5" }));
		const harness = makeOmpHarness({ config: { ask: { timeoutSeconds: 600 }, keepAwake: false }, env: { HOME: home, PATH: "/usr/bin" }, platform: "darwin", tool: rel, dir, subagentTier: null, run: async () => ({ code: 0, out: "", err: "" }), symlink: symlinkSync });
		harness.install(wt);
		const pinned = join(home, ".omp/agent/prompts/roundhouse/roundhouse-next@9.0.1.md");
		expect(readlinkSync(pinned)).toBe(join(rel, "omp/prompts/roundhouse-next.md"));
		expect(lstatSync(join(home, ".omp/agent/prompts/roundhouse-next.md")).isSymbolicLink()).toBe(true); // the shared one you type stays linked
		const rec = { role: "generator", id: "g1", runId: "r1", session: "g1-r1", target: "main", wt };
		const { argv, vars } = harness.invocation(rec, { project: "roundhouse", sentBack: false });
		expect(argv.at(-1)).toBe("/roundhouse-next@9.0.1 generator g1 roundhouse");
		expect(argv[argv.indexOf("-e") + 1]).toBe(join(rel, "omp/extensions/roundhouse.ts"));
		expect(vars.PATH).toBe(`${join(rel, "bin")}:${dirname(process.execPath)}:/usr/bin`);
		// A project's own command replaces the release's: it is what the session runs.
		mkdirSync(join(wt, ".omp/commands"), { recursive: true });
		writeFileSync(join(wt, ".omp/commands/roundhouse-next.md"), "the project's\n");
		expect(harness.invocation({ ...rec, runId: "r2" }, { project: "roundhouse", sentBack: false }).argv.at(-1)).toBe("/roundhouse-next generator g1 roundhouse");
	} finally { rmSync(dir, { recursive: true, force: true }); }
});
