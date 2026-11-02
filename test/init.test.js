import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
	return { repo, init, userNext: join(home, ".omp/agent/prompts/build-loop-next.md"), userKata: join(home, ".omp/agent/extensions/kata.js"), kataLog: () => (existsSync(join(root, "kata.log")) ? readFileSync(join(root, "kata.log"), "utf8") : "") };
}

test("without a check it changes nothing and asks for one", () => {
	const f = fixture();
	const r = f.init();
	expect(r.code).toBe(2);
	expect(r.out).toContain("--check");
	expect(f.kataLog()).toBe("");
	expect(existsSync(join(f.repo, ".build-loop.json"))).toBe(false);
});

test("binds kata, writes the config and links kata.js and /build-loop-next once; a second run keeps them", () => {
	const f = fixture();
	expect(f.init("--check", "make test", "--worktrees", "../repo-loop").code).toBe(0);
	expect(f.kataLog()).toBe("init --project repo\n");
	expect(JSON.parse(readFileSync(join(f.repo, ".build-loop.json"), "utf8"))).toEqual({ check: "make test", worktrees: "../repo-loop", shared: [".evidence"] });
	expect(existsSync(join(f.repo, ".omp"))).toBe(false);
	expect(readlinkSync(f.userKata)).toBe(join(import.meta.dir, "../omp/kata.js"));
	expect(readlinkSync(f.userNext)).toBe(join(import.meta.dir, "../prompts/build-loop-next.md"));

	rmSync(f.userKata);
	writeFileSync(f.userKata, "mine");
	const again = f.init("--check", "other");
	expect(again.code).toBe(0);
	expect(again.out).toContain("kept .build-loop.json");
	expect(f.kataLog()).toBe("init --project repo\n");
	expect(JSON.parse(readFileSync(join(f.repo, ".build-loop.json"), "utf8")).check).toBe("make test");
	expect(readFileSync(f.userKata, "utf8")).toBe("mine");
});

test("a link left pointing nowhere is relinked; a project copy of kata.js is flagged", () => {
	const f = fixture();
	mkdirSync(join(f.userNext, ".."), { recursive: true });
	symlinkSync("/nonexistent/build-loop-next.md", f.userNext);
	mkdirSync(join(f.repo, ".omp/extensions"), { recursive: true });
	writeFileSync(join(f.repo, ".omp/extensions/kata.js"), "old copy");
	const r = f.init("--check", "make test");
	expect(r.code).toBe(0);
	expect(readlinkSync(f.userNext)).toBe(join(import.meta.dir, "../prompts/build-loop-next.md"));
	expect(r.out).toContain("Delete .omp/extensions/kata.js");
});

test("a project's own /build-loop-next is left to override the shared one", () => {
	const f = fixture();
	mkdirSync(join(f.repo, ".omp/commands"), { recursive: true });
	writeFileSync(join(f.repo, ".omp/commands/build-loop-next.md"), "project prompt");
	expect(f.init("--check", "make test").code).toBe(0);
	expect(existsSync(f.userNext)).toBe(false);
});
