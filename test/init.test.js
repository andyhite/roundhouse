import { expect } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { concurrent as test, onCleanup } from "./loop-fixture.js";

// Runs roundhouse init in a scratch git repo against a fake `kata`. Nothing touches the real tracker.
const toolBin = join(import.meta.dir, "../bin/roundhouse");

async function fixture() {
	const root = mkdtempSync(join(tmpdir(), "init-")), repo = join(root, "Repo"), bin = join(root, "bin"), home = join(root, "home"), procs = [];
	onCleanup(async () => {
		for (const p of procs) try { process.kill(-p.pid, "SIGKILL"); } catch {}
		await Promise.all(procs.map((p) => p.exited));
		rmSync(root, { recursive: true, force: true });
	});
	for (const d of [repo, bin, home]) mkdirSync(d);
	const env = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
	const run = async (cmd) => {
		const p = Bun.spawn(cmd, { cwd: repo, env, stdin: "ignore", stdout: "pipe", stderr: "pipe", detached: true });
		procs.push(p);
		const [code, out, err] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]);
		return { code, out: out + err };
	};
	writeFileSync(join(bin, "kata"), `#!/bin/sh\necho "$*" >> "${root}/kata.log"\n[ "$1" = init ] && printf 'version = 1\\n\\n[project]\\nname = "%s"\\n' "$3" > .kata.toml\nif [ "$1" = projects ]; then printf '{"kata_api_version":1,"project":{"uid":"UID1","name":"%s","metadata":%s},"aliases":[]}\\n' "$3" "$(cat "${root}/metadata" 2>/dev/null || echo '{}')"; fi\nexit 0\n`);
	chmodSync(join(bin, "kata"), 0o755);
	await run(["git", "init", "-q", "-b", "main"]);
	const init = (...a) => run([toolBin, "init", ...a]);
	const lanes = join(home, "Library/Application Support/tern-kata/lanes.toml");
	const seed = (text) => { mkdirSync(join(lanes, ".."), { recursive: true }); writeFileSync(lanes, text); };
	return { repo, run, init, lanes, seed, env, bin, metadata: (json) => writeFileSync(join(root, "metadata"), json), userNext: join(home, ".omp/agent/prompts/roundhouse-next.md"), userKata: join(home, ".omp/agent/extensions/kata.js"), projectKata: join(repo, ".omp/extensions/kata.js"), kataLog: () => (existsSync(join(root, "kata.log")) ? readFileSync(join(root, "kata.log"), "utf8") : ""), kataInits: () => (existsSync(join(root, "kata.log")) ? readFileSync(join(root, "kata.log"), "utf8") : "").split("\n").filter((l) => l.startsWith("init ")) };
}

test("without a check it changes nothing and asks for one", async () => {
	const f = (await fixture());
	const r = (await f.init());
	expect(r.code).toBe(2);
	expect(r.out).toContain("--check");
	expect(f.kataLog()).toBe("");
	expect(existsSync(join(f.repo, ".roundhouse.json"))).toBe(false);
});

for (const name of ["lockf", "uuidgen"])
	test(`on a PATH without ${name} it lists installing it as a next step`, async () => {
		const f = (await fixture());
		const sys = join(f.bin, "../sys");
		mkdirSync(sys);
		for (const t of ["bun", "git", "jq", "tern", "omp", "lockf", "uuidgen"].filter((t) => t !== name)) symlinkSync(Bun.which(t) ?? process.execPath, join(sys, t)); // tern/omp only need to exist
		f.env.PATH = `${f.bin}:${sys}`;
		const r = (await f.init("--check", "true"));
		expect(r.code).toBe(0);
		const next = r.out.slice(r.out.indexOf("Next:"));
		expect(next).toContain(`Install ${name}, or put it on PATH.`);
		expect(next).not.toContain("Install git");
	});

test("a blank --check exits 1 naming the check and writes nothing, and a rerun with a real check works", async () => {
	const f = (await fixture());
	for (const blank of [" ", ""]) {
		const r = (await f.init("--check", blank));
		expect(r.code).toBe(1);
		expect(r.out).toContain("--check must be a command, not blank. Nothing changed.");
	}
	expect(readdirSync(f.repo)).toEqual([".git"]);
	expect(f.kataLog()).toBe("");
	expect((await f.init("--check", "true")).code).toBe(0);
	expect(JSON.parse(readFileSync(join(f.repo, ".roundhouse.json"), "utf8")).check).toBe("true");
});

test("outside a git repository it exits 1 and writes nothing", async () => {
	const f = (await fixture());
	rmSync(join(f.repo, ".git"), { recursive: true });
	f.env.GIT_CEILING_DIRECTORIES = join(f.repo, "..");
	const r = (await f.init("--check", "true"));
	expect(r.code).toBe(1);
	expect(r.out).toBe("Run roundhouse init inside a git repository. Nothing changed.\n");
	expect(readdirSync(f.repo)).toEqual([]);
	expect(f.kataLog()).toBe("");
});

test("without kata on PATH it exits 1 and writes nothing", async () => {
	const f = (await fixture());
	const sys = join(f.bin, "../sys");
	mkdirSync(sys);
	for (const t of ["bun", "git", "jq", "tern", "omp", "lockf", "uuidgen"]) symlinkSync(Bun.which(t) ?? process.execPath, join(sys, t));
	f.env.PATH = sys;
	const r = (await f.init("--check", "true"));
	expect(r.code).toBe(1);
	expect(r.out).toBe("kata isn't on PATH: install it first. Nothing changed.\n");
	expect(readdirSync(f.repo)).toEqual([".git"]);
});

test("an unreadable .kata.toml exits 1 saying what was left: nothing before the config is written, the config after", async () => {
	const f = (await fixture());
	writeFileSync(join(f.repo, ".kata.toml"), "[project\n");
	const early = (await f.init("--check", "true", "--project", "repo"));
	expect(early.code).toBe(1);
	expect(early.out).toContain("can't read .kata.toml: ");
	expect(early.out).toEndWith(" Nothing changed.\n");
	expect(readdirSync(f.repo).sort()).toEqual([".git", ".kata.toml"]);

	const late = (await f.init("--check", "true"));
	expect(late.code).toBe(1);
	expect(late.out).toContain("can't read .kata.toml: ");
	expect(late.out).toEndWith(" Left on disk: .roundhouse.json, .evidence/.\n");
	expect(readdirSync(f.repo).sort()).toEqual([".evidence", ".git", ".kata.toml", ".roundhouse.json"]);
	expect(f.kataLog()).toBe("");
	// what it left doesn't block the rerun once .kata.toml is fixed
	writeFileSync(join(f.repo, ".kata.toml"), `[project]\nname = "repo"\n`);
	const again = (await f.init("--check", "true"));
	expect(again.code).toBe(0);
	expect(again.out).toContain("kept .roundhouse.json");
});

test("an invalid check in the kept config exits 1 after kata init, saying it left .kata.toml", async () => {
	const f = (await fixture());
	writeFileSync(join(f.repo, ".roundhouse.json"), JSON.stringify({ check: "" }));
	const r = (await f.init());
	expect(r.code).toBe(1);
	expect(r.out).toContain("check must be a command");
	expect(r.out).toEndWith(" Left on disk: .kata.toml (kata init).\n");
	expect(readdirSync(f.repo).sort()).toEqual([".git", ".kata.toml", ".roundhouse.json"]);
	expect(readFileSync(join(f.repo, ".roundhouse.json"), "utf8")).toBe(JSON.stringify({ check: "" }));
	writeFileSync(join(f.repo, ".roundhouse.json"), JSON.stringify({ check: "true" }));
	expect((await f.init()).code).toBe(0);
	expect(f.kataInits()).toEqual(["init --project repo"]);
});

test("binds kata, writes the config and links kata.js into the project and /roundhouse-next once; a second run keeps them", async () => {
	const f = (await fixture());
	expect((await f.init("--check", "make test", "--worktrees", "../repo-loop")).code).toBe(0);
	expect(f.kataInits()).toEqual(["init --project repo"]);
	expect(JSON.parse(readFileSync(join(f.repo, ".roundhouse.json"), "utf8"))).toEqual({ check: "make test", worktrees: "../repo-loop", shared: [".evidence"] });
	expect(statSync(join(f.repo, ".evidence")).isDirectory()).toBe(true);
	expect(readlinkSync(f.projectKata)).toBe(join(import.meta.dir, "../omp/kata.js"));
	expect(existsSync(f.userKata)).toBe(false);
	expect(readFileSync(join(f.repo, ".git/info/exclude"), "utf8")).toContain("\n/.omp/extensions/kata.js\n");
	expect((await f.run(["git", "status", "--porcelain", "--untracked-files=all"])).out).not.toContain(".omp");
	expect(readlinkSync(f.userNext)).toBe(join(import.meta.dir, "../prompts/roundhouse-next.md"));

	const again = (await f.init("--check", "make test", "--project", "repo", "--worktrees", "../repo-loop"));
	expect(again.code).toBe(0);
	expect(again.out).toContain("kept .roundhouse.json");
	expect(f.kataInits()).toEqual(["init --project repo"]);
	expect(JSON.parse(readFileSync(join(f.repo, ".roundhouse.json"), "utf8")).check).toBe("make test");
	expect(readFileSync(join(f.repo, ".git/info/exclude"), "utf8").split("\n").filter((l) => l === "/.omp/extensions/kata.js")).toHaveLength(1);
});

test("a rerun with flags that differ from the kept files fails naming each and changes nothing", async () => {
	const f = (await fixture());
	expect((await f.init("--check", "make test")).code).toBe(0);
	const before = readFileSync(join(f.repo, ".roundhouse.json"), "utf8"), log = f.kataLog();
	const r = (await f.init("--check", "other", "--project", "elsewhere", "--worktrees", "../wt"));
	expect(r.code).toBe(1);
	for (const flag of ["--check", "--project", "--worktrees"]) expect(r.out).toContain(flag);
	expect(readFileSync(join(f.repo, ".roundhouse.json"), "utf8")).toBe(before);
	expect(f.kataLog()).toBe(log);
	expect((await f.init("--worktrees", ".worktrees")).code).toBe(0); // the default counts as matching
});

test("a flag given as another flag's value exits 2 with usage", async () => {
	const f = (await fixture());
	const r = (await f.init("--check", "--project", "x"));
	expect(r.code).toBe(2);
	expect(r.out).toContain("usage: roundhouse init");
	expect(f.kataLog()).toBe("");
});

test("a link left pointing nowhere is relinked; a project's own kata.js is kept and flagged", async () => {
	const f = (await fixture());
	mkdirSync(join(f.userNext, ".."), { recursive: true });
	symlinkSync("/nonexistent/roundhouse-next.md", f.userNext);
	mkdirSync(join(f.projectKata, ".."), { recursive: true });
	writeFileSync(f.projectKata, "old copy");
	const r = (await f.init("--check", "make test"));
	expect(r.code).toBe(0);
	expect(readlinkSync(f.userNext)).toBe(join(import.meta.dir, "../prompts/roundhouse-next.md"));
	expect(readFileSync(f.projectKata, "utf8")).toBe("old copy");
	expect(r.out).toContain("Replace .omp/extensions/kata.js");
});

test("a project's own /roundhouse-next is left to override the shared one", async () => {
	const f = (await fixture());
	mkdirSync(join(f.repo, ".omp/commands"), { recursive: true });
	writeFileSync(join(f.repo, ".omp/commands/roundhouse-next.md"), "project prompt");
	expect((await f.init("--check", "make test")).code).toBe(0);
	expect(existsSync(f.userNext)).toBe(false);
});

const lanesOf = (f) => Bun.TOML.parse(readFileSync(f.lanes, "utf8"));
const ordered = ["needs-human", "generating", "evaluating", "needs-review", "needs-work"];

test("seeds the board lanes under the project's real uid, and a rerun leaves the file alone", async () => {
	const f = (await fixture());
	expect((await f.init("--check", "make test")).code).toBe(0);
	expect(lanesOf(f)).toEqual({ UID1: { name: "repo", labels: ordered } });
	const bytes = readFileSync(f.lanes, "utf8");
	expect((await f.init()).code).toBe(0);
	expect(readFileSync(f.lanes, "utf8")).toBe(bytes);
});

test("an existing local mapping, other projects and Done settings survive byte for byte", async () => {
	const f = (await fixture());
	const mine = '# mine\n["OTHER"]\nname = "x"\nlabels = ["a"]\n\n["UID1"]\nname = "custom"\nlabels = ["b", "c"]\ndone_days = 3\n';
	f.seed(mine);
	expect((await f.init("--check", "make test")).code).toBe(0);
	expect(readFileSync(f.lanes, "utf8")).toBe(mine);
	const g = (await fixture());
	const other = '# mine\n["OTHER"]\nname = "x"\nlabels = ["a"]\ndone_cards = 5';
	g.seed(other);
	expect((await g.init("--check", "make test")).code).toBe(0);
	expect(readFileSync(g.lanes, "utf8").startsWith(other)).toBe(true);
	expect(lanesOf(g)).toEqual({ OTHER: { name: "x", labels: ["a"], done_cards: 5 }, UID1: { name: "repo", labels: ordered } });
});

test("shared project lanes are not shadowed by a machine entry", async () => {
	const f = (await fixture());
	f.metadata('{"tern.lanes":{"labels":["a"]}}');
	expect((await f.init("--check", "make test")).code).toBe(0);
	expect(existsSync(f.lanes)).toBe(false);
});

test("a malformed lanes file is reported and left untouched", async () => {
	const f = (await fixture());
	f.seed("[broken");
	const r = (await f.init("--check", "make test"));
	expect(r.code).toBe(1);
	expect(readFileSync(f.lanes, "utf8")).toBe("[broken");
});
