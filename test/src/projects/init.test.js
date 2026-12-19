import { expect } from "bun:test";
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { LOCK_TOOL_NEXT, MIN_TERN, NO_LOCK_TOOL } from "../../../src/runtime/platform.ts";
import { main as doctorMain } from "../../../src/projects/doctor.ts";
import { main as initMain } from "../../../src/projects/init.ts";
import { writeCopy } from "../../../src/integrations/links.ts";
import { projectsDir } from "../../../src/runtime/project-state.ts";
import { answer, repoWorld } from "../../support/repo-world.js";
import { concurrent as test, refuseFileLinks, scratchDir } from "../../support/loop-fixture.js";

// Runs roundhouse init in-process on a repoWorld: git comes from the world's model, kata is answered here (project
// uid UID1) and every kata call is logged. Nothing touches the real tracker. platform: the OS init
// is told it runs on (macOS unless a test says; on Windows the world's PATH has powershell, the lock's tool there),
// env: additions to the world's, name: the checkout's folder. f.kata({ [project]: aliases | null }): what `kata projects
// show` says of those names: the checkouts (a path, local://) or remotes (git) that use it, or null for kata's not_found;
// other names exist, used by nobody.
function fixture({ commit = false, platform = "darwin", env = {}, symlink, name = "Repo" } = {}) {
	const w = repoWorld({ prefix: "init-" });
	if (platform === "win32") w.onPath("powershell");
	const r = w.repo(join(w.base, name), { commit }), repo = r.dir, home = w.home, log = [];
	let projects = {};
	w.override((cmd) => {
		if (cmd[0] !== "kata") return undefined;
		log.push(cmd.slice(1).join(" "));
		if (cmd[1] === "projects") {
			const known = projects[cmd[3]];
			if (known === null) return answer(4, "", JSON.stringify({ error: { kind: "not_found", message: `project selector "${cmd[3]}" did not match any project`, exit_code: 4 } }));
			const aliases = (known ?? []).map((a) => (a.startsWith("/") ? { alias_identity: `local://${a}`, alias_kind: "local" } : { alias_identity: a, alias_kind: "git" }));
			return answer(0, JSON.stringify({ kata_api_version: 1, project: { uid: "UID1", name: cmd[3], metadata: {} }, aliases }));
		}
		return undefined; // init: the world's fake kata writes .kata.toml
	});
	const init = async (...a) => { const o = await w.main(initMain, ["init", ...a], { cwd: repo, platform, env, ...(symlink && { symlink }) }); return { code: o.code, out: o.out + o.err }; };
	// tern-kata's lanes file as src/projects/init.ts finds it on that platform, under the world's HOME: the test reads no host file, so it runs anywhere.
	const lanes = { darwin: join(home, "Library/Application Support/tern-kata/lanes.toml"), linux: join(home, ".config/tern-kata/lanes.toml") }[platform];
	const seed = (text) => { mkdirSync(join(lanes, ".."), { recursive: true }); writeFileSync(lanes, text); };
	return { w, r, repo, init, lanes, seed, bin: w.bin, kata: (p) => { projects = p; }, userNext: join(home, ".omp/agent/prompts/roundhouse-next.md"), userKata: join(home, ".omp/agent/extensions/kata.js"), projectKata: join(repo, ".omp/extensions/kata.js"), kataLog: () => log.join("\n"), kataInits: () => log.filter((l) => l.startsWith("init ")) };
}

test("without a check it changes nothing and asks for one", async () => {
	const f = (await fixture());
	const r = (await f.init());
	expect(r.code).toBe(2);
	expect(r.out).toContain("--check");
	expect(f.kataLog()).toBe("");
	expect(existsSync(join(f.repo, ".roundhouse/config.json"))).toBe(false);
});

test("on a PATH with neither lockf nor flock it refuses naming both and the next step, and changes nothing", async () => {
	const f = (await fixture());
	unlinkSync(join(f.bin, "lockf"));
	const r = (await f.init("--check", "true"));
	expect(r.code).toBe(1);
	expect(r.out).toContain(`${NO_LOCK_TOOL}. ${LOCK_TOOL_NEXT} Nothing changed.`);
	expect(f.kataLog()).toBe("");
	expect(existsSync(join(f.repo, ".roundhouse/config.json"))).toBe(false);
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
	expect(JSON.parse(readFileSync(join(f.repo, ".roundhouse/config.json"), "utf8")).check).toBe("true");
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
	expect(existsSync(join(f.repo, ".roundhouse/config.json"))).toBe(true);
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

test("a Tern older than the floor is a warning with its update step; init still writes its files", async () => {
	const f = await fixture({ commit: true });
	f.w.ternVersion = "0.9.40";
	const o = await f.init("--check", "true");
	expect(o.code).toBe(0);
	expect(o.out).toContain(`Update Tern to ${MIN_TERN} or newer, then reopen the Roundhouse block.`);
	expect(existsSync(join(f.repo, ".roundhouse/config.json"))).toBe(true);
});

test("without Tern on PATH init sets the project up with no warning and never asks for tern; its next step is the CLI's start", async () => {
	const f = await fixture({ commit: true });
	unlinkSync(join(f.bin, "tern"));
	const calls = f.w.calls.length;
	const o = await f.init("--check", "true");
	expect(o.code).toBe(0);
	expect(f.w.calls.slice(calls).some(({ cmd }) => cmd[0] === "tern")).toBe(false);
	expect(o.out).not.toContain("tern isn't on PATH");
	expect(o.out).toContain(`4. Start the loop: roundhouse projects add ${f.repo}, then roundhouse start`);
	expect(existsSync(join(f.repo, ".roundhouse/config.json"))).toBe(true);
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
	expect(again.out).toContain("wrote .roundhouse/config.json");
});

test("an invalid check in the kept config exits 1 after kata init, saying it left .kata.toml", async () => {
	const f = (await fixture());
	mkdirSync(join(f.repo, ".roundhouse"), { recursive: true });
	writeFileSync(join(f.repo, ".roundhouse/config.json"), JSON.stringify({ check: "" }));
	const r = (await f.init());
	expect(r.code).toBe(1);
	expect(r.out).toContain("check must be a command");
	expect(r.out).toEndWith(" Left on disk: .kata.toml (kata init).\n");
	expect(readdirSync(f.repo).sort()).toEqual([".git", ".kata.toml", ".roundhouse"]);
	expect(readFileSync(join(f.repo, ".roundhouse/config.json"), "utf8")).toBe(JSON.stringify({ check: "" }));
	mkdirSync(join(f.repo, ".roundhouse"), { recursive: true });
	writeFileSync(join(f.repo, ".roundhouse/config.json"), JSON.stringify({ check: "true" }));
	expect((await f.init()).code).toBe(0);
	expect(f.kataInits()).toEqual(["init --project repo"]);
});

test("binds kata, writes the config and links /roundhouse-next once; a second run keeps them, and no kata extension is linked", async () => {
	const f = (await fixture({ commit: true }));
	expect((await f.init("--check", "make test", "--worktrees", "../repo-loop")).code).toBe(0);
	expect(f.kataInits()).toEqual(["init --project repo"]);
	expect(JSON.parse(readFileSync(join(f.repo, ".roundhouse/config.json"), "utf8"))).toEqual({ check: "make test", worktrees: "../repo-loop", budget: { issue: 10, run: 50 }, push: false });
	expect(existsSync(f.projectKata)).toBe(false);
	expect(existsSync(f.userKata)).toBe(false);
	expect(f.r.status().join("\n")).not.toContain(".omp");
	for (const name of readdirSync(join(import.meta.dir, "../../../omp/prompts"))) expect(readlinkSync(join(f.userNext, "..", name))).toBe(join(import.meta.dir, "../../../omp/prompts", name));

	const again = (await f.init("--check", "make test", "--project", "repo", "--worktrees", "../repo-loop"));
	expect(again.code).toBe(0);
	expect(again.out).toContain("kept .roundhouse/config.json");
	expect(f.kataInits()).toEqual(["init --project repo"]);
	expect(JSON.parse(readFileSync(join(f.repo, ".roundhouse/config.json"), "utf8")).check).toBe("make test");
});

test("a new .roundhouse/config.json starts with a $10/$50 budget, and push off only in a repo with no remote, each said; a kept one is left byte for byte", async () => {
	const budget = "✓ budget: $10 per issue, $50 per run (change it in .roundhouse/config.json or the block's settings)\n", push = "✓ push: off (this repo has no remote)\n";
	const bare = await fixture({ commit: true });
	const r = await bare.init("--check", "true");
	expect(r.code).toBe(0);
	expect(JSON.parse(readFileSync(join(bare.repo, ".roundhouse/config.json"), "utf8"))).toEqual({ check: "true", budget: { issue: 10, run: 50 }, push: false });
	expect(r.out).toContain(budget);
	expect(r.out).toContain(push);

	const origin = await fixture({ commit: true });
	origin.r.config.set("remote.origin.url", "git@github.com:o/r.git");
	const o = await origin.init("--check", "true");
	expect(JSON.parse(readFileSync(join(origin.repo, ".roundhouse/config.json"), "utf8"))).toEqual({ check: "true", budget: { issue: 10, run: 50 } });
	expect(o.out).toContain(budget);
	expect(o.out).not.toContain("push:");

	const kept = await fixture({ commit: true });
	const mine = '{ "check": "true",\n  "push": true }';
	mkdirSync(join(kept.repo, ".roundhouse"), { recursive: true });
	writeFileSync(join(kept.repo, ".roundhouse/config.json"), mine);
	const k = await kept.init();
	expect(k.code).toBe(0);
	expect(readFileSync(join(kept.repo, ".roundhouse/config.json"), "utf8")).toBe(mine);
	expect(k.out).not.toContain("budget:");
});

test("an invalid .roundhouse/config.json is refused naming the file and the parse error, exit 1, nothing changed, no stack", async () => {
	const f = await fixture({ commit: true });
	mkdirSync(join(f.repo, ".roundhouse"), { recursive: true });
	writeFileSync(join(f.repo, ".roundhouse/config.json"), "{ \"check\": ");
	const r = await f.init();
	expect(r.code).toBe(1);
	expect(r.out).toMatch(new RegExp(`^${join(f.repo, ".roundhouse/config.json").replace(/[.\\/]/g, "\\$&")} isn't valid JSON: [^\\n]+\\. Nothing changed\\.\\n$`));
	expect(f.kataLog()).toBe("");
	expect(readFileSync(join(f.repo, ".roundhouse/config.json"), "utf8")).toBe("{ \"check\": ");
});

test("a user config with a budget key keeps budget out of a new .roundhouse/config.json and says the user config's applies", async () => {
	const f = await fixture({ commit: true });
	mkdirSync(join(f.w.home, ".config/roundhouse"), { recursive: true });
	writeFileSync(join(f.w.home, ".config/roundhouse/config.json"), JSON.stringify({ budget: { issue: 3 } }));
	const r = await f.init("--check", "true");
	expect(r.code).toBe(0);
	expect(JSON.parse(readFileSync(join(f.repo, ".roundhouse/config.json"), "utf8"))).toEqual({ check: "true", push: false });
	expect(r.out).toContain("✓ budget: from your user config\n");
	expect(r.out).not.toContain("$10 per issue");
});

test("a lock with no path separator is looked up on PATH: no warning when it's there, one naming PATH when it isn't", async () => {
	const f = await fixture({ commit: true });
	mkdirSync(join(f.repo, ".roundhouse"), { recursive: true });
	writeFileSync(join(f.repo, ".roundhouse/config.json"), JSON.stringify({ check: "true", lock: "simlock" }));
	const missing = await f.init();
	expect(missing.code).toBe(0);
	expect(missing.out).toContain(". .roundhouse/config.json names lock simlock, which isn't on PATH (a lock with no / is looked up there).\n");
	f.w.onPath("simlock");
	const found = await f.init();
	expect(found.code).toBe(0);
	expect(found.out).not.toContain("simlock");
});

test("a --worktrees that only repeats the user config's worktrees isn't written, and a rerun with it is no conflict", async () => {
	const f = (await fixture({ commit: true }));
	mkdirSync(join(f.w.home, ".config/roundhouse"), { recursive: true });
	writeFileSync(join(f.w.home, ".config/roundhouse/config.json"), JSON.stringify({ worktrees: "../all-loops", clone: false, checks: { concurrent: 2 } }));
	expect((await f.init("--check", "make test", "--worktrees", "../all-loops")).code).toBe(0);
	expect(JSON.parse(readFileSync(join(f.repo, ".roundhouse/config.json"), "utf8"))).toEqual({ check: "make test", budget: { issue: 10, run: 50 }, push: false });
	expect((await f.init("--worktrees", "../all-loops")).code).toBe(0);
	const other = (await f.init("--worktrees", "../mine"));
	expect(other.code).toBe(1);
	expect(other.out).toContain('--worktrees (.roundhouse/config.json has "../all-loops")');
});

test('a publish "merge-request" project: init lists each GitHub setup problem as a step and notes required approvals', async () => {
	const f = (await fixture({ commit: true }));
	mkdirSync(join(f.repo, ".roundhouse"), { recursive: true });
	writeFileSync(join(f.repo, ".roundhouse/config.json"), JSON.stringify({ check: "make test", publish: "merge-request", autoMerge: true }));
	f.w.github({ mergeCommitAllowed: false, rules: [{ type: "pull_request", parameters: { required_approving_review_count: 1 } }] });
	const r = (await f.init());
	expect(r.code).toBe(0);
	const [done, next] = r.out.split("Next:");
	expect(done).toContain("✓ o/r allows auto-merge.\n");
	expect(done).toContain("✓ main requires 1 approving review: each pull request waits for a person to approve it before it can merge (roundhouse never approves).\n");
	expect(next).toContain('. o/r doesn\'t allow merge commits, the only method publish "merge-request" uses (rebase and squash give main new SHAs): pull requests can\'t land as verified. Turn on "Allow merge commits" in Settings → General → Pull Requests of o/r.\n');
});

test("a rerun with flags that differ from the kept files fails naming each and changes nothing", async () => {
	const f = (await fixture());
	expect((await f.init("--check", "make test")).code).toBe(0);
	const before = readFileSync(join(f.repo, ".roundhouse/config.json"), "utf8"), log = f.kataLog();
	const r = (await f.init("--check", "other", "--project", "elsewhere", "--worktrees", "../wt"));
	expect(r.code).toBe(1);
	for (const flag of ["--check", "--project", "--worktrees"]) expect(r.out).toContain(flag);
	expect(readFileSync(join(f.repo, ".roundhouse/config.json"), "utf8")).toBe(before);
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

test("a link left pointing nowhere is relinked", async () => {
	const f = (await fixture());
	mkdirSync(join(f.userNext, ".."), { recursive: true });
	symlinkSync("/nonexistent/roundhouse-next.md", f.userNext);
	const r = (await f.init("--check", "make test"));
	expect(r.code).toBe(0);
	expect(readlinkSync(f.userNext)).toBe(join(import.meta.dir, "../../../omp/prompts/roundhouse-next.md"));
});

test("the kata extension link an earlier roundhouse made is removed, naming it; a file there of the project's own, or a link elsewhere, is kept and not flagged", async () => {
	const f = (await fixture());
	mkdirSync(join(f.projectKata, ".."), { recursive: true });
	symlinkSync(join(import.meta.dir, "../../../omp/extensions/kata.ts"), f.projectKata);
	const r = await f.init("--check", "make test");
	expect(r.out).toContain("removed the kata extension link an earlier roundhouse made");
	expect(existsSync(f.projectKata)).toBe(false);
	for (const own of [() => writeFileSync(f.projectKata, "the project's own"), () => symlinkSync("/etc/hosts", f.projectKata)]) {
		own();
		const again = await f.init();
		expect(again.code).toBe(0);
		expect(again.out).not.toContain("kata extension");
		expect(existsSync(f.projectKata)).toBe(true);
		unlinkSync(f.projectKata);
	}
});

test("a link to other content is relinked saying what it was; a link to a byte-identical copy and a plain file are kept", async () => {
	const f = (await fixture());
	const src = join(import.meta.dir, "../../../omp/prompts/roundhouse-next.md");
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

test("on Windows with symlinks refused: init copies every prompt with the tool's bytes; doctor fails a copy of an older prompt, naming it, until init refreshes it; a prompt of the user's own is kept and doctor says so", async () => {
	const symlink = refuseFileLinks();
	const f = await fixture({ platform: "win32", symlink });
	const prompts = join(import.meta.dir, "../../../omp/prompts"), names = readdirSync(prompts).filter((n) => n.endsWith(".md"));
	const doctor = async () => JSON.parse((await f.w.main(doctorMain, ["doctor", "--json"], { cwd: f.repo, platform: "win32" })).out).findings.filter((x) => x.area === "links");
	const r = await f.init("--check", "make test");
	expect(r.code).toBe(0);
	for (const name of names) {
		expect(lstatSync(join(f.userNext, "..", name)).isSymbolicLink()).toBe(false);
		expect(readFileSync(join(f.userNext, "..", name))).toEqual(readFileSync(join(prompts, name)));
	}
	expect(symlink.calls.every(([, , type]) => type === "file")).toBe(true);
	expect((await doctor()).map((x) => x.status)).toEqual(Array(names.length).fill("ok"));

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

// init writes nothing for tern-kata (a board lanes file nothing in roundhouse reads): no folder of that name under HOME
// on either path rule, an existing lanes.toml's bytes untouched, and no failure connected to it.
const ternKata = (dir) => readdirSync(dir, { recursive: true }).filter((p) => basename(p) === "tern-kata");

test("init creates no tern-kata folder under HOME on the macOS and Linux path rules, an absolute XDG_CONFIG_HOME included", async () => {
	const xdg = scratchDir("init-xdg-");
	for (const [platform, env] of [["darwin", {}], ["linux", {}], ["linux", { XDG_CONFIG_HOME: "relative/config" }], ["linux", { XDG_CONFIG_HOME: xdg }]]) {
		const f = fixture({ platform, env });
		const r = await f.init("--check", "make test");
		expect(r.code).toBe(0);
		expect(r.out).not.toMatch(/lanes|tern-kata/i);
		expect(ternKata(f.w.home)).toEqual([]);
		expect(existsSync(f.lanes)).toBe(false);
	}
	expect(ternKata(xdg)).toEqual([]);
});

test("an existing lanes.toml, a malformed one included, keeps its bytes through init and a rerun", async () => {
	for (const platform of ["darwin", "linux"]) {
		for (const mine of ['# mine\n["OTHER"]\nname = "x"\nlabels = ["a"]\n\n["UID1"]\nname = "custom"\nlabels = ["b", "c"]\ndone_days = 3\n', "[broken"]) {
			const f = fixture({ platform });
			f.seed(mine);
			expect((await f.init("--check", "make test")).code).toBe(0);
			expect((await f.init()).code).toBe(0);
			expect(readFileSync(f.lanes, "utf8")).toBe(mine);
			expect(existsSync(`${f.lanes}.lock`)).toBe(false);
		}
	}
});

test("on Windows with APPDATA unset init succeeds and says nothing of board lanes", async () => {
	const f = fixture({ platform: "win32", symlink: refuseFileLinks() });
	const r = await f.init("--check", "make test");
	expect(r.code).toBe(0);
	expect(r.out).not.toMatch(/lanes|tern-kata|APPDATA/i);
	expect(ternKata(f.w.home)).toEqual([]);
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
	expect(existsSync(join(f.repo, ".roundhouse/config.json"))).toBe(false);
});

const idOf = (repo) => JSON.parse(readFileSync(join(repo, ".roundhouse/state.json"), "utf8")).id;
const recordOf = (f, id) => JSON.parse(readFileSync(join(projectsDir(f.w.env), id, "project.json"), "utf8"));

test("a fresh init writes config.json, .roundhouse/.gitignore (/state.json), the identity and its record; a rerun keeps the id and the settings; the root .gitignore is untouched", async () => {
	const f = fixture({ commit: true });
	writeFileSync(join(f.repo, ".gitignore"), "node_modules/\n");
	const r = await f.init("--check", "true");
	expect(r.code).toBe(0);
	expect(readFileSync(join(f.repo, ".roundhouse/.gitignore"), "utf8")).toBe("/state.json\n");
	const id = idOf(f.repo), config = readFileSync(join(f.repo, ".roundhouse/config.json"), "utf8");
	expect(JSON.parse(config).check).toBe("true");
	expect(recordOf(f, id)).toMatchObject({ id, checkout: realpathSync(f.repo) });
	expect(readFileSync(join(f.repo, ".gitignore"), "utf8")).toBe("node_modules/\n");
	expect(r.out).toContain("Commit .kata.toml, .gitignore, .roundhouse/config.json and .roundhouse/.gitignore (never .roundhouse/state.json)");
	const again = await f.init();
	expect(again.code).toBe(0);
	expect(idOf(f.repo)).toBe(id);
	expect(readFileSync(join(f.repo, ".roundhouse/config.json"), "utf8")).toBe(config);
	expect(readdirSync(projectsDir(f.w.env))).toEqual([id]);
});

test("init --reconnect restores a lost state.json's state dir; plain init names the id to reconnect", async () => {
	const f = fixture({ commit: true });
	await f.init("--check", "true");
	const id = idOf(f.repo);
	rmSync(join(f.repo, ".roundhouse/state.json")); // git clean -fdx
	const lost = await f.init();
	expect(lost.code).toBe(1);
	expect(lost.out).toContain(`roundhouse init --reconnect ${id}`);
	expect(existsSync(join(f.repo, ".roundhouse/state.json"))).toBe(false);
	const back = await f.init("--reconnect", id);
	expect(back.code).toBe(0);
	expect(idOf(f.repo)).toBe(id);
	expect(readdirSync(projectsDir(f.w.env))).toEqual([id]);
	expect((await f.init("--reconnect", "not-a-uuid")).code).toBe(1);
});

test("init on a copy refuses; --new gives the copy its own identity and leaves the original's state alone", async () => {
	const f = fixture({ commit: true });
	await f.init("--check", "true");
	const id = idOf(f.repo), record = readFileSync(join(projectsDir(f.w.env), id, "project.json"), "utf8");
	const copy = f.w.repo(join(f.w.base, "Copy"), { commit: false }).dir;
	cpSync(join(f.repo, ".roundhouse"), join(copy, ".roundhouse"), { recursive: true });
	cpSync(join(f.repo, ".kata.toml"), join(copy, ".kata.toml"));
	const run = (...a) => f.w.main(initMain, ["init", ...a], { cwd: copy });
	const refused = await run();
	expect(refused.code).toBe(1);
	expect(refused.err).toContain("--new");
	expect(idOf(copy)).toBe(id);
	const fresh = await run("--new");
	expect(fresh.code).toBe(0);
	expect(idOf(copy)).not.toBe(id);
	expect(idOf(f.repo)).toBe(id);
	expect(readFileSync(join(projectsDir(f.w.env), id, "project.json"), "utf8")).toBe(record);
	expect(recordOf(f, idOf(copy)).checkout).toBe(realpathSync(copy));
});

test("a repo still in the old layout is refused with the roundhouse upgrade step and nothing written", async () => {
	const f = fixture({ commit: true });
	writeFileSync(join(f.repo, ".roundhouse.json"), JSON.stringify({ check: "true" }));
	const r = await f.init();
	expect(r.code).toBe(1);
	expect(r.out).toContain("roundhouse upgrade");
	expect(existsSync(join(f.repo, ".roundhouse"))).toBe(false);
	expect(f.kataLog()).toBe("");
	rmSync(join(f.repo, ".roundhouse.json"));
	mkdirSync(join(f.r.common, "roundhouse"));
	const state = await f.init("--check", "true");
	expect(state.code).toBe(1);
	expect(state.out).toContain("roundhouse upgrade");
	expect(existsSync(join(f.repo, ".roundhouse"))).toBe(false);
});
