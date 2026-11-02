import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Runs build-loop init in a scratch git repo against a fake `kata`. Nothing touches the real tracker.
const toolBin = join(import.meta.dir, "../bin/build-loop");
const roots = [];
afterEach(() => { while (roots.length) rmSync(roots.pop(), { recursive: true, force: true }); });

function fixture() {
	const root = mkdtempSync(join(tmpdir(), "init-")), repo = join(root, "Repo"), bin = join(root, "bin");
	roots.push(root);
	for (const d of [repo, bin]) mkdirSync(d);
	writeFileSync(join(bin, "kata"), `#!/bin/sh\necho "$*" >> "${root}/kata.log"\n[ "$1" = init ] && printf 'version = 1\\n\\n[project]\\nname = "%s"\\n' "$3" > .kata.toml\nexit 0\n`);
	chmodSync(join(bin, "kata"), 0o755);
	Bun.spawnSync(["git", "init", "-q", "-b", "main"], { cwd: repo });
	const init = (...a) => {
		const p = Bun.spawnSync([toolBin, "init", ...a], { cwd: repo, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
		return { code: p.exitCode, out: p.stdout.toString() + p.stderr.toString() };
	};
	return { repo, init, kataLog: () => (existsSync(join(root, "kata.log")) ? readFileSync(join(root, "kata.log"), "utf8") : "") };
}

test("without a check it changes nothing and asks for one", () => {
	const f = fixture();
	const r = f.init();
	expect(r.code).toBe(2);
	expect(r.out).toContain("--check");
	expect(f.kataLog()).toBe("");
	expect(existsSync(join(f.repo, ".build-loop.json"))).toBe(false);
});

test("binds kata and writes the loop's files once; a second run keeps them", () => {
	const f = fixture();
	expect(f.init("--check", "make test", "--worktrees", "../repo-loop").code).toBe(0);
	expect(f.kataLog()).toBe("init --project repo\n");
	expect(JSON.parse(readFileSync(join(f.repo, ".build-loop.json"), "utf8"))).toEqual({ check: "make test", worktrees: "../repo-loop", shared: [".evidence"] });
	for (const p of [".omp/commands/next.md", ".omp/extensions/kata.js"]) expect(existsSync(join(f.repo, p))).toBe(true);

	writeFileSync(join(f.repo, ".omp/commands/next.md"), "mine");
	const again = f.init("--check", "other");
	expect(again.code).toBe(0);
	expect(again.out).toContain("kept .build-loop.json");
	expect(f.kataLog()).toBe("init --project repo\n");
	expect(JSON.parse(readFileSync(join(f.repo, ".build-loop.json"), "utf8")).check).toBe("make test");
	expect(readFileSync(join(f.repo, ".omp/commands/next.md"), "utf8")).toBe("mine");
});
