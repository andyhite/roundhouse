import { expect } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LOCK_TOOL_NEXT, NO_LOCK_TOOL, lanesFile } from "../src/core.js";
import { main as doctorMain } from "../src/doctor.js";
import { main as initMain } from "../src/init.js";
import { writeCopy } from "../src/links.js";
import { answer, repoWorld } from "./repo-world.js";
import { backstop, concurrent as test, isolatedEnv, patient, refuseFileLinks, scratchDir } from "./loop-fixture.js";
import { runCommand } from "../src/command.js";

// Runs roundhouse init in-process on a repoWorld: git comes from the world's model, kata is answered here (project
// uid UID1, metadata from a test) and every kata call is logged. Nothing touches the real tracker. platform: the OS init
// is told it runs on (macOS unless a test says; on Windows the world's PATH has powershell, the lock's tool there),
// env: additions to the world's, name: the checkout's folder. f.kata({ [project]: aliases | null }): what `kata projects
// show` says of those names: the checkouts (a path, local://) or remotes (git) that use it, or null for kata's not_found;
// other names exist, used by nobody.
function fixture({ commit = false, platform = "darwin", env = {}, symlink, name = "Repo" } = {}) {
	const w = repoWorld({ prefix: "init-" });
	if (platform === "win32") w.onPath("powershell");
	const r = w.repo(join(w.base, name), { commit }), repo = r.dir, home = w.home, log = [];
	let metadata = "{}", projects = {};
	w.override((cmd) => {
		if (cmd[0] !== "kata") return undefined;
		log.push(cmd.slice(1).join(" "));
		if (cmd[1] === "projects") {
			const known = projects[cmd[3]];
			if (known === null) return answer(4, "", JSON.stringify({ error: { kind: "not_found", message: `project selector "${cmd[3]}" did not match any project`, exit_code: 4 } }));
			const aliases = (known ?? []).map((a) => (a.startsWith("/") ? { alias_identity: `local://${a}`, alias_kind: "local" } : { alias_identity: a, alias_kind: "git" }));
			return answer(0, JSON.stringify({ kata_api_version: 1, project: { uid: "UID1", name: cmd[3], metadata: JSON.parse(metadata) }, aliases }));
		}
		return undefined; // init: the world's fake kata writes .kata.toml
	});
	const init = async (...a) => { const o = await w.main(initMain, ["init", ...a], { cwd: repo, platform, env, ...(symlink && { symlink }) }); return { code: o.code, out: o.out + o.err }; };
	// tern-kata's lanes file as src/init.js finds it on that platform, under the world's HOME: the test reads no host file, so it runs anywhere.
	const lanes = { darwin: join(home, "Library/Application Support/tern-kata/lanes.toml"), linux: join(home, ".config/tern-kata/lanes.toml") }[platform];
	const seed = (text) => { mkdirSync(join(lanes, ".."), { recursive: true }); writeFileSync(lanes, text); };
	return { w, r, repo, init, lanes, seed, bin: w.bin, kata: (p) => { projects = p; }, metadata: (json) => { metadata = json; }, userNext: join(home, ".omp/agent/prompts/roundhouse-next.md"), userKata: join(home, ".omp/agent/extensions/kata.js"), projectKata: join(repo, ".omp/extensions/kata.js"), kataLog: () => log.join("\n"), kataInits: () => log.filter((l) => l.startsWith("init ")) };
}

test("without a check it changes nothing and asks for one", async () => {
	const f = (await fixture());
	const r = (await f.init());
	expect(r.code).toBe(2);
	expect(r.out).toContain("--check");
	expect(f.kataLog()).toBe("");
	expect(existsSync(join(f.repo, ".roundhouse.json"))).toBe(false);
});

test("on a PATH with neither lockf nor flock it refuses naming both and the next step, and changes nothing", async () => {
	const f = (await fixture());
	unlinkSync(join(f.bin, "lockf"));
	const r = (await f.init("--check", "true"));
	expect(r.code).toBe(1);
	expect(r.out).toContain(`${NO_LOCK_TOOL}. ${LOCK_TOOL_NEXT} Nothing changed.`);
	expect(f.kataLog()).toBe("");
	expect(existsSync(join(f.repo, ".roundhouse.json"))).toBe(false);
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

test("with PI_CODING_AGENT_DIR set init links the prompts there, nothing under HOME/.omp, and doctor checks and names that folder", async () => {
	const agent = join(scratchDir("agent-"), "x/agent");
	const f = (await fixture({ env: { PI_CODING_AGENT_DIR: agent } }));
	const r = (await f.init("--check", "true"));
	expect(r.code).toBe(0);
	const next = join(agent, "prompts/roundhouse-next.md");
	expect(existsSync(next)).toBe(true);
	expect(r.out).toContain(next);
	expect(existsSync(join(f.w.home, ".omp/agent"))).toBe(false);
	const d = await f.w.main(doctorMain, ["doctor", "--json"], { cwd: f.repo, env: { PI_CODING_AGENT_DIR: agent } });
	const links = JSON.parse(d.out).findings.filter((x) => x.area === "links");
	expect(links.some((x) => x.status === "ok" && x.text.includes(next))).toBe(true);
	expect(links.some((x) => x.status === "fail")).toBe(false);
});

test("outside a git repository it exits 1 and writes nothing", async () => {
	const f = (await fixture());
	const outside = join(f.w.base, "Outside");
	mkdirSync(outside);
	const o = await f.w.main(initMain, ["init", "--check", "true"], { cwd: outside }), r = { code: o.code, out: o.out + o.err };
	expect(r.code).toBe(1);
	expect(r.out).toBe("Run roundhouse init inside a git repository. Nothing changed.\n");
	expect(readdirSync(outside)).toEqual([]);
	expect(f.kataLog()).toBe("");
});

test("on a master trunk it prints the rename warning, still writes its files and exits 0; in a repo with no commits it says so", async () => {
	const f = await fixture({ commit: true });
	f.r.refs.set("master", f.r.refs.get("main")); f.r.refs.delete("main"); f.r.checkout().branch = "master";
	const o = await f.init("--check", "true");
	expect(o.code).toBe(0);
	expect(o.out).toContain("there's no main branch: the loop publishes to main. Rename the trunk: git branch -m master main, then make main the default branch on the remote.");
	expect(o.out).not.toContain("git branch main");
	expect(existsSync(join(f.repo, ".roundhouse.json"))).toBe(true);
	const empty = await fixture();
	const e = await empty.init("--check", "true");
	expect(e.code).toBe(0);
	expect(e.out).toContain("this repo has no commits yet: the loop builds from main. Make a first commit on main.");
});

test("without kata on PATH it exits 1 and writes nothing", async () => {
	const f = (await fixture());
	unlinkSync(join(f.bin, "kata"));
	const r = (await f.init("--check", "true"));
	expect(r.code).toBe(1);
	expect(r.out).toBe("kata isn't on PATH: install it first. Nothing changed.\n");
	expect(readdirSync(f.repo)).toEqual([".git"]);
});

test("an unreadable .kata.toml exits 1 before anything is written, with or without --project, and a fixed one reruns", async () => {
	const f = (await fixture());
	writeFileSync(join(f.repo, ".kata.toml"), "[project\n");
	for (const args of [["--check", "true", "--project", "repo"], ["--check", "true"]]) {
		const r = (await f.init(...args));
		expect(r.code).toBe(1);
		expect(r.out).toContain("can't read .kata.toml: ");
		expect(r.out).toEndWith(" Nothing changed.\n");
		expect(readdirSync(f.repo).sort()).toEqual([".git", ".kata.toml"]);
	}
	expect(f.kataLog()).toBe("");
	writeFileSync(join(f.repo, ".kata.toml"), `[project]\nname = "repo"\n`);
	const again = (await f.init("--check", "true"));
	expect(again.code).toBe(0);
	expect(again.out).toContain("wrote .roundhouse.json");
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
	const f = (await fixture({ commit: true }));
	expect((await f.init("--check", "make test", "--worktrees", "../repo-loop")).code).toBe(0);
	expect(f.kataInits()).toEqual(["init --project repo"]);
	expect(JSON.parse(readFileSync(join(f.repo, ".roundhouse.json"), "utf8"))).toEqual({ check: "make test", worktrees: "../repo-loop", budget: { issue: 10, run: 50 }, push: false });
	expect(readlinkSync(f.projectKata)).toBe(join(import.meta.dir, "../omp/kata.js"));
	expect(existsSync(f.userKata)).toBe(false);
	expect(`\n${readFileSync(join(f.repo, ".git/info/exclude"), "utf8")}`).toContain("\n/.omp/extensions/kata.js\n"); // the world has no git template header
	expect(f.r.status().join("\n")).not.toContain(".omp");
	for (const name of readdirSync(join(import.meta.dir, "../prompts"))) expect(readlinkSync(join(f.userNext, "..", name))).toBe(join(import.meta.dir, "../prompts", name));

	const again = (await f.init("--check", "make test", "--project", "repo", "--worktrees", "../repo-loop"));
	expect(again.code).toBe(0);
	expect(again.out).toContain("kept .roundhouse.json");
	expect(f.kataInits()).toEqual(["init --project repo"]);
	expect(JSON.parse(readFileSync(join(f.repo, ".roundhouse.json"), "utf8")).check).toBe("make test");
	expect(readFileSync(join(f.repo, ".git/info/exclude"), "utf8").split("\n").filter((l) => l === "/.omp/extensions/kata.js")).toHaveLength(1);
});

test("a new .roundhouse.json starts with a $10/$50 budget, and push off only in a repo with no remote, each said; a kept one is left byte for byte", async () => {
	const budget = "✓ budget: $10 per issue, $50 per run (change it in .roundhouse.json or the block's settings)\n", push = "✓ push: off (this repo has no remote)\n";
	const bare = await fixture({ commit: true });
	const r = await bare.init("--check", "true");
	expect(r.code).toBe(0);
	expect(JSON.parse(readFileSync(join(bare.repo, ".roundhouse.json"), "utf8"))).toEqual({ check: "true", budget: { issue: 10, run: 50 }, push: false });
	expect(r.out).toContain(budget);
	expect(r.out).toContain(push);

	const origin = await fixture({ commit: true });
	origin.r.config.set("remote.origin.url", "git@github.com:o/r.git");
	const o = await origin.init("--check", "true");
	expect(JSON.parse(readFileSync(join(origin.repo, ".roundhouse.json"), "utf8"))).toEqual({ check: "true", budget: { issue: 10, run: 50 } });
	expect(o.out).toContain(budget);
	expect(o.out).not.toContain("push:");

	const kept = await fixture({ commit: true });
	const mine = '{ "check": "true",\n  "push": true }';
	writeFileSync(join(kept.repo, ".roundhouse.json"), mine);
	const k = await kept.init();
	expect(k.code).toBe(0);
	expect(readFileSync(join(kept.repo, ".roundhouse.json"), "utf8")).toBe(mine);
	expect(k.out).not.toContain("budget:");
});

test("a --worktrees that only repeats the user config's worktrees isn't written, and a rerun with it is no conflict", async () => {
	const f = (await fixture({ commit: true }));
	mkdirSync(join(f.w.home, ".config/roundhouse"), { recursive: true });
	writeFileSync(join(f.w.home, ".config/roundhouse/config.json"), JSON.stringify({ worktrees: "../all-loops", clone: false, checks: { concurrent: 2 } }));
	expect((await f.init("--check", "make test", "--worktrees", "../all-loops")).code).toBe(0);
	expect(JSON.parse(readFileSync(join(f.repo, ".roundhouse.json"), "utf8"))).toEqual({ check: "make test", budget: { issue: 10, run: 50 }, push: false });
	expect((await f.init("--worktrees", "../all-loops")).code).toBe(0);
	const other = (await f.init("--worktrees", "../mine"));
	expect(other.code).toBe(1);
	expect(other.out).toContain('--worktrees (.roundhouse.json has "../all-loops")');
});

test('a publish "pr" project: init lists each GitHub setup problem as a step and notes required approvals', async () => {
	const f = (await fixture({ commit: true }));
	writeFileSync(join(f.repo, ".roundhouse.json"), JSON.stringify({ check: "make test", publish: "pr" }));
	f.w.github({ mergeCommitAllowed: false, rules: [{ type: "pull_request", parameters: { required_approving_review_count: 1 } }] });
	const r = (await f.init());
	expect(r.code).toBe(0);
	const [done, next] = r.out.split("Next:");
	expect(done).toContain("✓ o/r allows auto-merge.\n");
	expect(done).toContain("✓ main requires 1 approving review: each pull request waits for a person to approve it before auto-merge merges it (roundhouse never approves).\n");
	expect(next).toContain('. o/r doesn\'t allow merge commits, the only method publish "pr" uses (rebase and squash give main new SHAs): auto-merge can\'t be turned on. Turn on "Allow merge commits" in Settings → General → Pull Requests of o/r.\n');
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

test("a link to other content is relinked saying what it was; a link to a byte-identical copy and a plain file are kept", async () => {
	const f = (await fixture());
	const src = join(import.meta.dir, "../prompts/roundhouse-next.md");
	const old = join(f.repo, "..", "old-checkout.md");
	mkdirSync(join(f.userNext, ".."), { recursive: true });
	writeFileSync(old, "an old prompt");
	symlinkSync(old, f.userNext);
	const r = (await f.init("--check", "make test"));
	expect(r.code).toBe(0);
	expect(r.out).toContain(`relinked ${f.userNext} → ${src} (was ${old})`);
	expect(readlinkSync(f.userNext)).toBe(src);

	unlinkSync(f.userNext);
	writeFileSync(old, readFileSync(src));
	symlinkSync(old, f.userNext);
	expect((await f.init()).out).toContain(`kept ${f.userNext}`);
	expect(readlinkSync(f.userNext)).toBe(old);

	unlinkSync(f.userNext);
	writeFileSync(f.userNext, "my own prompt");
	expect((await f.init()).out).toContain(`kept ${f.userNext}`);
	expect(readFileSync(f.userNext, "utf8")).toBe("my own prompt");
});

test("a project's own /roundhouse-next is left to override the shared one", async () => {
	const f = (await fixture());
	mkdirSync(join(f.repo, ".omp/commands"), { recursive: true });
	writeFileSync(join(f.repo, ".omp/commands/roundhouse-next.md"), "project prompt");
	expect((await f.init("--check", "make test")).code).toBe(0);
	expect(existsSync(f.userNext)).toBe(false);
});

test("on Windows with symlinks refused: init copies kata.js and every prompt with the tool's bytes; doctor fails a copy of an older prompt, naming it, until init refreshes it; a prompt of the user's own is kept and doctor says so", async () => {
	const symlink = refuseFileLinks();
	const f = await fixture({ platform: "win32", symlink });
	f.metadata('{"tern.lanes":"[]"}'); // no lanes file to place: APPDATA is the next issue's
	const prompts = join(import.meta.dir, "../prompts"), names = readdirSync(prompts).filter((n) => n.endsWith(".md"));
	const doctor = async () => JSON.parse((await f.w.main(doctorMain, ["doctor", "--json"], { cwd: f.repo, platform: "win32" })).out).findings.filter((x) => x.area === "links");
	const r = await f.init("--check", "make test");
	expect(r.code).toBe(0);
	expect(r.out).not.toContain("Replace .omp/extensions/kata.js");
	expect(lstatSync(f.projectKata).isSymbolicLink()).toBe(false);
	expect(readFileSync(f.projectKata)).toEqual(readFileSync(join(import.meta.dir, "../omp/kata.js")));
	for (const name of names) {
		expect(lstatSync(join(f.userNext, "..", name)).isSymbolicLink()).toBe(false);
		expect(readFileSync(join(f.userNext, "..", name))).toEqual(readFileSync(join(prompts, name)));
	}
	expect(symlink.calls.every(([, , type]) => type === "file")).toBe(true);
	expect((await doctor()).map((x) => x.status)).toEqual(Array(names.length + 1).fill("ok"));

	// What an init of an older tool copied: the tool's prompt has changed since.
	const old = join(f.w.base, "old-roundhouse-next.md");
	writeFileSync(old, "an older prompt\n");
	unlinkSync(f.userNext);
	writeCopy(old, f.userNext, f.w.env, null);
	const stale = (await doctor()).find((x) => x.data?.path === f.userNext);
	expect(stale.status).toBe("fail");
	expect(stale.text).toContain(f.userNext);
	expect(stale.next).toContain("Run roundhouse init");
	const again = await f.init();
	expect(again.out).toContain(`refreshed ${f.userNext}`);
	expect(readFileSync(f.userNext)).toEqual(readFileSync(join(prompts, "roundhouse-next.md")));
	expect((await doctor()).find((x) => x.data?.path === f.userNext).status).toBe("ok");

	// A file of the user's own: never the tool's, so never overwritten.
	writeFileSync(f.userNext, "my own prompt\n");
	expect((await f.init()).out).toContain(`kept ${f.userNext}`);
	expect(readFileSync(f.userNext, "utf8")).toBe("my own prompt\n");
	const own = (await doctor()).find((x) => x.data?.path === f.userNext);
	expect(own.status).toBe("fail");
	expect(own.text).toBe(`${f.userNext} is a file, not roundhouse's link: it doesn't follow tool updates.`);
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

test("on Linux the lanes go to ~/.config/tern-kata/lanes.toml without an absolute XDG_CONFIG_HOME, and under it with one", async () => {
	for (const xdg of [undefined, "relative/config"]) {
		const f = await fixture({ platform: "linux", env: { XDG_CONFIG_HOME: xdg } });
		const r = await f.init("--check", "make test");
		expect(r.code).toBe(0);
		expect(r.out).toContain(`added board lanes for repo to ${f.lanes}`);
		expect(lanesOf(f)).toEqual({ UID1: { name: "repo", labels: ordered } });
		expect(existsSync(join(f.w.home, "Library"))).toBe(false);
	}
	const xdg = scratchDir("init-xdg-");
	const f = await fixture({ platform: "linux", env: { XDG_CONFIG_HOME: xdg } });
	expect((await f.init("--check", "make test")).code).toBe(0);
	expect(Bun.TOML.parse(readFileSync(join(xdg, "tern-kata/lanes.toml"), "utf8"))).toEqual({ UID1: { name: "repo", labels: ordered } });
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

test("a kata project of the folder's name another checkout uses is refused with nothing written; --project picks another; a bound checkout reruns", async () => {
	const f = fixture({ name: "api" });
	f.kata({ api: ["/elsewhere/api", "github.com/o/api"] });
	const r = await f.init("--check", "true");
	expect(r.code).toBe(1);
	expect(r.out).toBe("kata already has a project named api, used by /elsewhere/api, github.com/o/api. Sharing a name shares one issue queue. Run again with --project <another name>. Nothing changed.\n");
	expect(readdirSync(f.repo)).toEqual([".git"]);
	expect(f.kataInits()).toEqual([]);

	expect((await f.init("--check", "true", "--project", "api-two")).code).toBe(0);
	expect(Bun.TOML.parse(readFileSync(join(f.repo, ".kata.toml"), "utf8")).project.name).toBe("api-two");
	expect(f.kataInits()).toEqual(["init --project api-two"]);

	// bound to api by its .kata.toml (a teammate's clone): kept, though kata lists other checkouts of it
	const g = fixture({ name: "api" });
	g.kata({ api: ["/elsewhere/api"] });
	writeFileSync(join(g.repo, ".kata.toml"), '[project]\nname = "api"\n');
	expect((await g.init("--check", "true")).code).toBe(0);
	expect((await g.init()).code).toBe(0);
	expect(g.kataInits()).toEqual([]);
});

test("a kata project of the folder's name is bound when nobody uses it, or one of its checkouts or remotes is this repo", async () => {
	for (const uses of [[], (f) => [f.repo], () => ["/elsewhere/api", "github.com/o/api"]]) {
		const f = fixture({ name: "api" });
		f.r.remote("origin", "git@github.com:o/api.git");
		f.kata({ api: typeof uses === "function" ? uses(f) : uses });
		expect((await f.init("--check", "true")).code).toBe(0);
		expect(f.kataInits()).toEqual(["init --project api"]);
	}
});

test("a .kata.toml naming a project kata lacks is refused before anything is written, with how to create it", async () => {
	const f = fixture();
	f.kata({ gone: null });
	writeFileSync(join(f.repo, ".kata.toml"), '[project]\nname = "gone"\n');
	const r = await f.init("--check", "true");
	expect(r.code).toBe(1);
	expect(r.out).toBe(".kata.toml names the kata project gone, which this machine's kata doesn't have. Create it: kata projects create gone, then Set up again. Nothing changed.\n");
	expect(existsSync(join(f.repo, ".roundhouse.json"))).toBe(false);
});

// Real processes: the race is between inits in separate processes, and the lock is the kernel's. Each repo is its own
// kata project (the fake kata's uid-<name>), all with one HOME and so one lanes.toml and one set of prompt links.
test("concurrent inits of different projects in separate processes each keep their board lanes", async () => {
	const root = scratchDir("init-race-"), home = join(root, "home"), bin = join(root, "bin");
	for (const d of [home, bin]) mkdirSync(d);
	symlinkSync(join(import.meta.dir, "fake-loop-kata.js"), join(bin, "kata"));
	const env = isolatedEnv({ HOME: home, PATH: `${bin}:${process.env.PATH}` });
	const names = ["p0", "p1", "p2", "p3", "p4", "p5"];
	const rs = await Promise.all(names.map(async (name) => {
		const dir = join(root, name);
		mkdirSync(dir);
		expect((await runCommand(["git", "init", "-q", "-b", "main"], { cwd: dir, env })).code).toBe(0);
		return runCommand([join(import.meta.dir, "../bin/roundhouse"), "init", "--check", "true"], { cwd: dir, env, timeout: patient(20_000) });
	}));
	for (const r of rs) expect(r).toMatchObject({ code: 0, err: "" });
	expect(Object.keys(Bun.TOML.parse(readFileSync(lanesFile(process.platform, env), "utf8"))).sort()).toEqual(names.map((n) => `uid-${n}`)); // real processes: this OS's lanes file
}, backstop(30_000));
