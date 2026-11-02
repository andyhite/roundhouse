import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Runs build-loop init in a scratch git repo against a fake `kata`. Nothing touches the real tracker.
const toolBin = join(import.meta.dir, "../bin/build-loop");
const roots = [];
afterEach(() => { while (roots.length) rmSync(roots.pop(), { recursive: true, force: true }); });

function fixture() {
	const root = mkdtempSync(join(tmpdir(), "init-")), repo = join(root, "Repo"), bin = join(root, "bin"), home = join(root, "home");
	roots.push(root);
	for (const d of [repo, bin, home]) mkdirSync(d);
	writeFileSync(join(bin, "kata"), `#!/bin/sh\necho "$*" >> "${root}/kata.log"\n[ "$1" = init ] && printf 'version = 1\\n\\n[project]\\nname = "%s"\\n' "$3" > .kata.toml\nexit 0\n`);
	chmodSync(join(bin, "kata"), 0o755);
	Bun.spawnSync(["git", "init", "-q", "-b", "main"], { cwd: repo });
	const init = (...a) => {
		const p = Bun.spawnSync([toolBin, "init", ...a], { cwd: repo, env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` } });
		return { code: p.exitCode, out: p.stdout.toString() + p.stderr.toString() };
	};
	return { repo, init, userNext: join(home, ".omp/agent/prompts/build-loop-next.md"), kataLog: () => (existsSync(join(root, "kata.log")) ? readFileSync(join(root, "kata.log"), "utf8") : "") };
}

test("without a check it changes nothing and asks for one", () => {
	const f = fixture();
	const r = f.init();
	expect(r.code).toBe(2);
	expect(r.out).toContain("--check");
	expect(f.kataLog()).toBe("");
	expect(existsSync(join(f.repo, ".build-loop.json"))).toBe(false);
});

test("binds kata, writes the loop's files and links /build-loop-next once; a second run keeps them", () => {
	const f = fixture();
	expect(f.init("--check", "make test", "--worktrees", "../repo-loop").code).toBe(0);
	expect(f.kataLog()).toBe("init --project repo\n");
	expect(JSON.parse(readFileSync(join(f.repo, ".build-loop.json"), "utf8"))).toEqual({ check: "make test", worktrees: "../repo-loop", shared: [".evidence"] });
	expect(existsSync(join(f.repo, ".omp/extensions/kata.js"))).toBe(true);
	expect(existsSync(join(f.repo, ".omp/commands/build-loop-next.md"))).toBe(false);
	expect(readlinkSync(f.userNext)).toBe(join(import.meta.dir, "../prompts/build-loop-next.md"));

	writeFileSync(join(f.repo, ".omp/extensions/kata.js"), "mine");
	const again = f.init("--check", "other");
	expect(again.code).toBe(0);
	expect(again.out).toContain("kept .build-loop.json");
	expect(f.kataLog()).toBe("init --project repo\n");
	expect(JSON.parse(readFileSync(join(f.repo, ".build-loop.json"), "utf8")).check).toBe("make test");
	expect(readFileSync(join(f.repo, ".omp/extensions/kata.js"), "utf8")).toBe("mine");
});

test("a project's own /build-loop-next is left to override the shared one", () => {
	const f = fixture();
	mkdirSync(join(f.repo, ".omp/commands"), { recursive: true });
	writeFileSync(join(f.repo, ".omp/commands/build-loop-next.md"), "project prompt");
	expect(f.init("--check", "make test").code).toBe(0);
	expect(existsSync(f.userNext)).toBe(false);
});
