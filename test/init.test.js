import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Runs roundhouse init in a scratch git repo against a fake `kata`. Nothing touches the real tracker.
const toolBin = join(import.meta.dir, "../bin/roundhouse");
const roots = [];
afterEach(() => { while (roots.length) rmSync(roots.pop(), { recursive: true, force: true }); });

function fixture() {
	const root = mkdtempSync(join(tmpdir(), "init-")), repo = join(root, "Repo"), bin = join(root, "bin"), home = join(root, "home");
	roots.push(root);
	for (const d of [repo, bin, home]) mkdirSync(d);
	writeFileSync(join(bin, "kata"), `#!/bin/sh\necho "$*" >> "${root}/kata.log"\n[ "$1" = init ] && printf 'version = 1\\n\\n[project]\\nname = "%s"\\n' "$3" > .kata.toml\nif [ "$1" = projects ]; then printf '{"kata_api_version":1,"project":{"uid":"UID1","name":"%s","metadata":%s},"aliases":[]}\\n' "$3" "$(cat "${root}/metadata" 2>/dev/null || echo '{}')"; fi\nexit 0\n`);
	chmodSync(join(bin, "kata"), 0o755);
	Bun.spawnSync(["git", "init", "-q", "-b", "main"], { cwd: repo });
	const init = (...a) => {
		const p = Bun.spawnSync([toolBin, "init", ...a], { cwd: repo, env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` } });
		return { code: p.exitCode, out: p.stdout.toString() + p.stderr.toString() };
	};
	const lanes = join(home, "Library/Application Support/tern-kata/lanes.toml");
	const seed = (text) => { mkdirSync(join(lanes, ".."), { recursive: true }); writeFileSync(lanes, text); };
	return { repo, init, lanes, seed, metadata: (json) => writeFileSync(join(root, "metadata"), json), userNext: join(home, ".omp/agent/prompts/roundhouse-next.md"), userKata: join(home, ".omp/agent/extensions/kata.js"), projectKata: join(repo, ".omp/extensions/kata.js"), kataLog: () => (existsSync(join(root, "kata.log")) ? readFileSync(join(root, "kata.log"), "utf8") : ""), kataInits: () => (existsSync(join(root, "kata.log")) ? readFileSync(join(root, "kata.log"), "utf8") : "").split("\n").filter((l) => l.startsWith("init ")) };
}

test("without a check it changes nothing and asks for one", () => {
	const f = fixture();
	const r = f.init();
	expect(r.code).toBe(2);
	expect(r.out).toContain("--check");
	expect(f.kataLog()).toBe("");
	expect(existsSync(join(f.repo, ".roundhouse.json"))).toBe(false);
});

test("binds kata, writes the config and links kata.js into the project and /roundhouse-next once; a second run keeps them", () => {
	const f = fixture();
	expect(f.init("--check", "make test", "--worktrees", "../repo-loop").code).toBe(0);
	expect(f.kataInits()).toEqual(["init --project repo"]);
	expect(JSON.parse(readFileSync(join(f.repo, ".roundhouse.json"), "utf8"))).toEqual({ check: "make test", worktrees: "../repo-loop", shared: [".evidence"] });
	expect(statSync(join(f.repo, ".evidence")).isDirectory()).toBe(true); // the loop leaves a missing shared path alone
	expect(readlinkSync(f.projectKata)).toBe(join(import.meta.dir, "../omp/kata.js"));
	expect(existsSync(f.userKata)).toBe(false);
	expect(readFileSync(join(f.repo, ".git/info/exclude"), "utf8")).toContain("\n/.omp/extensions/kata.js\n");
	expect(Bun.spawnSync(["git", "status", "--porcelain", "--untracked-files=all"], { cwd: f.repo }).stdout.toString()).not.toContain(".omp");
	expect(readlinkSync(f.userNext)).toBe(join(import.meta.dir, "../prompts/roundhouse-next.md"));

	const again = f.init("--check", "make test", "--project", "repo", "--worktrees", "../repo-loop");
	expect(again.code).toBe(0);
	expect(again.out).toContain("kept .roundhouse.json");
	expect(f.kataInits()).toEqual(["init --project repo"]);
	expect(JSON.parse(readFileSync(join(f.repo, ".roundhouse.json"), "utf8")).check).toBe("make test");
	expect(readFileSync(join(f.repo, ".git/info/exclude"), "utf8").split("\n").filter((l) => l === "/.omp/extensions/kata.js")).toHaveLength(1);
});

test("a rerun with flags that differ from the kept files fails naming each and changes nothing", () => {
	const f = fixture();
	expect(f.init("--check", "make test").code).toBe(0);
	const before = readFileSync(join(f.repo, ".roundhouse.json"), "utf8"), log = f.kataLog();
	const r = f.init("--check", "other", "--project", "elsewhere", "--worktrees", "../wt");
	expect(r.code).toBe(1);
	for (const flag of ["--check", "--project", "--worktrees"]) expect(r.out).toContain(flag);
	expect(readFileSync(join(f.repo, ".roundhouse.json"), "utf8")).toBe(before);
	expect(f.kataLog()).toBe(log);
	expect(f.init("--worktrees", ".worktrees").code).toBe(0); // the default counts as matching
});

test("a flag given as another flag's value exits 2 with usage", () => {
	const f = fixture();
	const r = f.init("--check", "--project", "x");
	expect(r.code).toBe(2);
	expect(r.out).toContain("usage: roundhouse init");
	expect(f.kataLog()).toBe("");
});

test("a link left pointing nowhere is relinked; a project's own kata.js is kept and flagged", () => {
	const f = fixture();
	mkdirSync(join(f.userNext, ".."), { recursive: true });
	symlinkSync("/nonexistent/roundhouse-next.md", f.userNext);
	mkdirSync(join(f.projectKata, ".."), { recursive: true });
	writeFileSync(f.projectKata, "old copy");
	const r = f.init("--check", "make test");
	expect(r.code).toBe(0);
	expect(readlinkSync(f.userNext)).toBe(join(import.meta.dir, "../prompts/roundhouse-next.md"));
	expect(readFileSync(f.projectKata, "utf8")).toBe("old copy");
	expect(r.out).toContain("Replace .omp/extensions/kata.js");
});

test("a project's own /roundhouse-next is left to override the shared one", () => {
	const f = fixture();
	mkdirSync(join(f.repo, ".omp/commands"), { recursive: true });
	writeFileSync(join(f.repo, ".omp/commands/roundhouse-next.md"), "project prompt");
	expect(f.init("--check", "make test").code).toBe(0);
	expect(existsSync(f.userNext)).toBe(false);
});

const lanesOf = (f) => Bun.TOML.parse(readFileSync(f.lanes, "utf8"));
const ordered = ["needs-human", "generating", "evaluating", "needs-review", "needs-work"];

test("seeds the board lanes under the project's real uid, and a rerun leaves the file alone", () => {
	const f = fixture();
	expect(f.init("--check", "make test").code).toBe(0);
	expect(lanesOf(f)).toEqual({ UID1: { name: "repo", labels: ordered } });
	const bytes = readFileSync(f.lanes, "utf8");
	expect(f.init().code).toBe(0);
	expect(readFileSync(f.lanes, "utf8")).toBe(bytes);
});

test("an existing local mapping, other projects and Done settings survive byte for byte", () => {
	const f = fixture();
	const mine = '# mine\n["OTHER"]\nname = "x"\nlabels = ["a"]\n\n["UID1"]\nname = "custom"\nlabels = ["b", "c"]\ndone_days = 3\n';
	f.seed(mine);
	expect(f.init("--check", "make test").code).toBe(0);
	expect(readFileSync(f.lanes, "utf8")).toBe(mine);
	const g = fixture();
	const other = '# mine\n["OTHER"]\nname = "x"\nlabels = ["a"]\ndone_cards = 5';
	g.seed(other);
	expect(g.init("--check", "make test").code).toBe(0);
	expect(readFileSync(g.lanes, "utf8").startsWith(other)).toBe(true);
	expect(lanesOf(g)).toEqual({ OTHER: { name: "x", labels: ["a"], done_cards: 5 }, UID1: { name: "repo", labels: ordered } });
});

test("shared project lanes are not shadowed by a machine entry", () => {
	const f = fixture();
	f.metadata('{"tern.lanes":{"labels":["a"]}}');
	expect(f.init("--check", "make test").code).toBe(0);
	expect(existsSync(f.lanes)).toBe(false);
});

test("a malformed lanes file is reported and left untouched", () => {
	const f = fixture();
	f.seed("[broken");
	const r = f.init("--check", "make test");
	expect(r.code).toBe(1);
	expect(readFileSync(f.lanes, "utf8")).toBe("[broken");
});
