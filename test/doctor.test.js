// roundhouse doctor against fixture repos: a healthy setup, every kind of broken prerequisite at once, and
// a byte-for-byte snapshot of the temp tree (repo, .git, HOME, fake command state) around each run.
import { expect } from "bun:test";
import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { MIN_BUN, clearSteps, makeChecks, stepLines, toolFindings } from "../src/core.js";
import { cli, concurrent, fixture } from "./loop-fixture.js";

// A healthy project: committed config with models, a check and a lock that each leave a trace if run,
// kata bound, init's links, a local-path remote, a running loop with one run, main checked.
async function healthy() {
	const fx = await fixture({ check: `touch "$FAKE_DIR/check-ran"`, lock: "lock.sh", model: { generator: "g/model", judge: "j/model" } });
	const git = (...a) => Bun.spawnSync(["git", ...a], { cwd: fx.repo, env: fx.env }).stdout.toString().trim();
	writeFileSync(join(fx.repo, "lock.sh"), `#!/bin/sh\necho "$@" >> "$FAKE_DIR/lock.log"\n`);
	chmodSync(join(fx.repo, "lock.sh"), 0o755);
	writeFileSync(join(fx.repo, ".kata.toml"), `[project]\nname = "proj"\n`);
	git("add", "-A"); git("commit", "-q", "-m", "lock and kata");
	git("remote", "add", "origin", join(fx.dir, "nowhere.git")); // never contacted
	const sha = git("rev-parse", "main");
	// the main checkout's own working copy must stay clean, or doctor (rightly) reports it as blocking every merge
	mkdirSync(join(fx.repo, ".git/info"), { recursive: true });
	appendFileSync(join(fx.repo, ".git/info/exclude"), ".omp/\n");
	mkdirSync(join(fx.repo, ".omp/extensions"), { recursive: true });
	symlinkSync(join(fx.tool, "omp/kata.js"), join(fx.repo, ".omp/extensions/kata.js"));
	mkdirSync(join(fx.env.HOME, ".omp/agent/prompts"), { recursive: true });
	symlinkSync(join(fx.tool, "prompts/roundhouse-next.md"), join(fx.env.HOME, ".omp/agent/prompts/roundhouse-next.md"));
	const state = join(fx.repo, ".git/roundhouse");
	mkdirSync(join(state, "loop.lock"), { recursive: true });
	mkdirSync(join(state, "runs"), { recursive: true });
	// a live pid of its own: fixture cleanup SIGKILLs owner.json's pid
	const loop = Bun.spawn(["sleep", "60"]);
	fx.procs.push(loop);
	writeFileSync(join(state, "loop.lock/owner.json"), JSON.stringify({ pid: loop.pid, protocol: 2, token: "t", slots: 2, session: "pane" }));
	writeFileSync(join(state, "runs/r1.json"), JSON.stringify({ runId: "r1", id: "g1", role: "generator", state: "running", model: "g/model", start: 1 }));
	makeChecks(join(state, "checks.json")).record(sha, "ok"); // the loop's own vocabulary
	// Only fakes and git/jq on PATH, so a removed fake can't be found further down the user's PATH.
	const sys = join(fx.dir, "sys");
	mkdirSync(sys);
	for (const name of ["git", "jq", "lockf", "uuidgen"]) symlinkSync(Bun.which(name), join(sys, name));
	fx.env.PATH = `${join(fx.dir, "bin")}:${sys}`;
	fx.env.BUN_RUNTIME_TRANSPILER_CACHE_PATH = "0"; // bun's own cache under HOME isn't doctor's write, but would hide one
	writeFileSync(fx.f("model-roles.json"), JSON.stringify({ default: "anthropic/claude-opus-5-5:medium", smol: "anthropic/claude-haiku-5-5:low" })); // what the fake omp's `config get modelRoles` answers
	return { fx, sha, state };
}

// Every file's content, mode and link target; directories by existence (the fake kata's own lock dir comes and goes).
function snapshot(root, skip) {
	const out = {};
	const walk = (dir) => {
		for (const name of readdirSync(dir)) {
			const p = join(dir, name);
			if (p === skip) continue;
			const st = lstatSync(p);
			if (st.isSymbolicLink()) out[p] = `link ${readlinkSync(p)}`;
			else if (st.isDirectory()) { out[p] = "dir"; walk(p); }
			else out[p] = `${st.mode} ${createHash("sha1").update(readFileSync(p)).digest("hex")}`;
		}
	};
	walk(root);
	return out;
}

// Runs doctor (human, then --json) and proves it changed nothing and called nothing but `kata projects show`.
async function doctor(fx, cwd) {
	const log = fx.f("kata.log"), before = snapshot(fx.dir, log), calls = fx.lines("kata.log").length;
	const human = await cli(fx, ["doctor"], undefined, cwd), json = await cli(fx, ["doctor", "--json"], undefined, cwd);
	expect(snapshot(fx.dir, log)).toEqual(before);
	expect(fx.lines("kata.log").slice(calls).every((l) => l.startsWith("projects show "))).toBe(true);
	for (const trace of ["check-ran", "lock.log", "tern.log", "probe.log", "judge.models"]) expect(fx.lines(trace)).toEqual([]);
	expect(human.code).toBe(json.code);
	const report = JSON.parse(json.out);
	// the human form lists the same findings: one line each, with its next step under it
	for (const f of report.findings) expect(human.out).toContain(`${f.area}: ${f.text}`);
	return { code: json.code, report, human: human.out, find: (area, re) => report.findings.filter((f) => f.area === area && re.test(f.text)) };
}

concurrent("doctor reports a healthy project's setup and runtime policy in both forms, read-only", async () => {
	const { fx, sha } = await healthy();
	const { code, report, human, find } = await doctor(fx);
	expect(code).toBe(0);
	expect(report).toMatchObject({ ok: true, failed: 0 });
	expect(human).toStartWith("Nothing to fix.");
	expect(find("tools", /^kata at /)[0]).toMatchObject({ status: "ok", data: { path: join(fx.dir, "bin/kata") } });
	expect(find("kata", /proj/)[0]).toMatchObject({ status: "ok", data: { project: "proj", uid: "uid-proj" } });
	expect(find("links", /kata\.js/)[0]).toMatchObject({ status: "ok", data: { thisTool: true } });
	expect(find("links", /roundhouse-next\.md/)[0]).toMatchObject({ status: "ok", data: { thisTool: true } });
	expect(report.findings.filter((f) => f.area === "models" && f.data).map((f) => f.data)).toEqual([
		{ role: "generator", selector: "g/model", modelRole: null, resolved: "g/model", source: ".roundhouse.json model.generator" },
		{ role: "evaluator", selector: null, modelRole: "default", resolved: "anthropic/claude-opus-5-5:medium", source: "omp's default role" },
		{ role: "judge", selector: "j/model", modelRole: null, resolved: "j/model", source: ".roundhouse.json model.judge" },
	]);
	expect(find("models", /^evaluator: @default → anthropic\/claude-opus-5-5:medium/)[0].status).toBe("ok"); // the role omp maps it to, not "omp default"
	expect(find("config", /committed check/)[0].data.committedCheck).toBe(`touch "$FAKE_DIR/check-ran"`);
	expect(find("repo", /has main checked out/)).toEqual([]);
	expect(find("publish", /^main pushes to origin/)[0].status).toBe("ok");
	expect(find("publish", /push access isn't tested/)[0].status).toBe("unknown");
	expect(find("lock", /holder isn't asked/)[0].status).toBe("ok");
	expect(find("loop", /^running/)[0].data).toMatchObject({ running: true, session: "pane" });
	expect(find("runs", /g1/)[0]).toMatchObject({ status: "ok", data: { model: "g/model", state: "running" } });
	expect(find("main check", /passes/)[0].data.sha).toBe(sha);
	expect(find("tool", /installed copy isn't checked/)[0].status).toBe("unknown");
});

concurrent("doctor never shows a password or token from the push remote, in URL or scp form", async () => {
	const { fx } = await healthy();
	for (const [url, shown] of [["https://user:s3cret@host/x.git", "https://host/x.git"], ["user:s3cret@host:x.git", "host:x.git"]]) {
		Bun.spawnSync(["git", "remote", "set-url", "origin", url], { cwd: fx.repo, env: fx.env });
		const { report, human, find } = await doctor(fx);
		expect(find("publish", /^main pushes to origin/)[0]).toMatchObject({ text: `main pushes to origin (${shown})`, data: { remote: "origin", url: shown } });
		expect(human).not.toContain("s3cret");
		expect(JSON.stringify(report)).not.toContain("s3cret");
	}
});

concurrent("doctor from the main checkout fails on a dirty main and names the files", async () => {
	const { fx } = await healthy();
	writeFileSync(join(fx.repo, ".roundhouse.json"), JSON.stringify({ check: "exit 1", lock: "lock.sh", model: { generator: "g/model", judge: "j/model" } }));
	writeFileSync(join(fx.repo, "stray.txt"), "x");
	const { code, find } = await doctor(fx);
	expect(code).toBe(1);
	const [dirty] = find("repo", /has main checked out/);
	expect(dirty).toMatchObject({ status: "fail", data: { mainCheckout: fx.repo, files: [".roundhouse.json", "stray.txt"] } });
	expect(dirty.text).toContain(".roundhouse.json");
	expect(dirty.text).toContain("stray.txt");
	expect(dirty.next).toContain(fx.repo);
	expect(find("config", /differs/)[0].data).toEqual({ checkout: fx.repo, workingCheck: "exit 1", committedCheck: `touch "$FAKE_DIR/check-ran"` });
});

concurrent("doctor from a worktree reports the main checkout's uncommitted changes, and nothing once it is clean", async () => {
	const { fx } = await healthy();
	const wt = join(fx.dir, "wt");
	Bun.spawnSync(["git", "worktree", "add", "-q", "-b", "side", wt, "main"], { cwd: fx.repo, env: fx.env });
	writeFileSync(join(fx.repo, "stray.txt"), "x");
	const dirty = await doctor(fx, wt);
	expect(dirty.code).toBe(1);
	expect(dirty.find("repo", /has main checked out/)[0]).toMatchObject({ status: "fail", data: { mainCheckout: fx.repo, files: ["stray.txt"] } });
	expect(dirty.find("repo", /has main checked out/)[0].text).toContain("stray.txt");
	rmSync(join(fx.repo, "stray.txt"));
	const clean = await doctor(fx, wt);
	expect(clean.code).toBe(0);
	expect(clean.find("repo", /has main checked out/)).toEqual([]);
});

concurrent("doctor shows a role selector's resolved model, or the role name when omp's roles can't be read", async () => {
	const { fx } = await healthy();
	writeFileSync(join(fx.repo, ".roundhouse.json"), JSON.stringify({ check: "exit 1", lock: "lock.sh", model: { generator: "pi/smol" } }));
	const resolved = await doctor(fx);
	expect(resolved.find("models", /^generator: pi\/smol/)[0]).toMatchObject({ text: "generator: pi/smol → anthropic/claude-haiku-5-5:low (model.generator in .roundhouse.json)", data: { modelRole: "smol", resolved: "anthropic/claude-haiku-5-5:low" } });
	expect(resolved.find("models", /^judge: pi\/smol/)[0].data).toMatchObject({ modelRole: "smol", resolved: "anthropic/claude-haiku-5-5:low", source: "roundhouse's default" });
	rmSync(fx.f("model-roles.json"));
	const unresolved = await doctor(fx);
	expect(unresolved.find("models", /^generator:/)[0]).toMatchObject({ status: "ok", text: "generator: @smol (pi/smol), which model that is can't be read from omp's modelRoles (model.generator in .roundhouse.json)", data: { selector: "pi/smol", modelRole: "smol", resolved: null } });
	expect(unresolved.find("models", /^evaluator:/)[0].text).toStartWith("evaluator: @default, which model that is can't be read");
	expect(unresolved.report.findings.filter((f) => f.area === "models").some((f) => f.text.includes("omp default") || f.text.includes("omp's default,"))).toBe(false);
});

concurrent("doctor lists a route's judge, tiers and roles, each sourced to the file that sets it, and not pi/smol", async () => {
	const { fx } = await healthy(); // project: model.generator and model.judge; user config: the route, roles pinned in the project
	const userFile = join(fx.env.HOME, ".config/roundhouse/config.json");
	mkdirSync(dirname(userFile), { recursive: true });
	writeFileSync(userFile, JSON.stringify({ route: { judge: "typesafe/jev", tiers: { light: "t/l", standard: "t/s", heavy: "t/h" } } }));
	writeFileSync(join(fx.repo, ".roundhouse.json"), JSON.stringify({ check: "exit 1", lock: "lock.sh", model: { generator: "g/model" }, route: { roles: { evaluator: "heavy" } } }));
	const { human, report } = await doctor(fx);
	const data = report.findings.filter((f) => f.area === "models" && f.data).map((f) => f.data);
	expect(data).toEqual([
		{ role: "generator", routing: "auto", selector: null, fallback: "g/model", source: "default", routed: true },
		{ role: "evaluator", routing: "heavy", selector: "t/h", fallback: null, source: ".roundhouse.json route.roles.evaluator", routed: true },
		{ role: "judge", selector: "typesafe/jev", source: `${userFile} route.judge`, routed: true },
		{ tier: "light", selector: "t/l", source: `${userFile} route.tiers.light`, routed: true },
		{ tier: "standard", selector: "t/s", source: `${userFile} route.tiers.standard`, routed: true },
		{ tier: "heavy", selector: "t/h", source: `${userFile} route.tiers.heavy`, routed: true },
	]);
	expect(human).not.toContain("pi/smol (");
	expect(human).toContain(`judge: typesafe/jev (route.judge in ${userFile})`);
});

concurrent("doctor isolates each broken prerequisite with its own next step, read-only", async () => {
	const { fx, sha, state } = await healthy();
	rmSync(join(fx.dir, "bin/tern"));
	rmSync(join(fx.repo, ".omp/extensions/kata.js"));
	symlinkSync(join(fx.dir, "moved/kata.js"), join(fx.repo, ".omp/extensions/kata.js"));
	writeFileSync(join(fx.repo, ".roundhouse.json"), JSON.stringify({ check: 5 }));
	writeFileSync(join(state, "runs/bad.json"), "{");
	const blocked = { runId: "r2", id: "g2", role: "generator", state: "blocked", session: "g2-r2", tab: 9, statusFile: "/tmp/s", token: "tok", wt: "/tmp/wt", reason: "claim intent left by a crashed loop" };
	writeFileSync(join(state, "runs/r2.json"), JSON.stringify(blocked));
	writeFileSync(join(state, "counters.json"), "not json");
	rmSync(join(state, "loop.lock"), { recursive: true });
	writeFileSync(join(state, "start-error.json"), JSON.stringify({ at: 1, error: "Model x failed its startup probe" }));
	makeChecks(join(state, "checks.json")).record(sha, "unknown"); // an interrupted check

	const { code, report, human, find } = await doctor(fx);
	expect(code).toBe(1);
	const fails = report.findings.filter((f) => f.status === "fail");
	expect(report).toMatchObject({ ok: false, failed: fails.length });
	expect(fails.every((f) => f.next)).toBe(true);
	expect(report.findings.slice(0, fails.length)).toEqual(fails); // failures lead
	expect(human).toStartWith(`${fails.length} problems to fix:\n✗ `);
	expect(find("tools", /^tern isn't on PATH/)[0]).toMatchObject({ status: "fail", next: "Install tern, or put it on PATH." });
	expect(find("links", /kata\.js points to .*moved\/kata\.js, which doesn't exist/)[0].next).toContain("roundhouse init");
	expect(find("config", /check must be a command/)[0].status).toBe("fail");
	expect(find("runs", /bad\.json/)[0]).toMatchObject({ status: "fail", next: "Left untouched: check it, then fix or delete it and start again." });
	// the blocked run's steps are the loop's own (clearSteps), not new ones
	expect(find("runs", /g2 \(run r2\) is blocked/)[0].next).toBe(stepLines(clearSteps(blocked, join(state, "runs/r2.json"))).join("\n"));
	expect(find("state", /counters\.json is unreadable/)[0].status).toBe("fail");
	expect(find("loop", /last start failed: Model x/)[0].status).toBe("fail");
	// unrelated findings survive: kata, publish and the rest still report
	expect(find("models", /can't be resolved/)[0].status).toBe("unknown");
	expect(find("kata", /bound to kata project proj/)[0].status).toBe("ok");
	expect(find("publish", /^main pushes to origin/)[0].status).toBe("ok");
	expect(find("config", /main's committed check/)[0].status).toBe("ok");
	expect(find("runs", /g1/)[0].status).toBe("ok");
	expect(find("main check", /inconclusive/)[0]).toMatchObject({ status: "unknown", data: { sha, status: "unknown" } });
});

for (const name of ["lockf", "uuidgen"])
	concurrent(`doctor fails on a PATH without ${name}, naming it`, async () => {
		const { fx } = await healthy();
		rmSync(join(fx.dir, "sys", name));
		const { code, find } = await doctor(fx);
		expect(code).toBe(1);
		expect(find("tools", new RegExp(`^${name} isn't on PATH`))[0]).toMatchObject({ status: "fail", next: `Install ${name}, or put it on PATH.`, data: { name, path: null } });
	});

concurrent("a Bun older than the README's minimum is a failing tools finding naming it", () => {
	const [old] = toolFindings({ version: "1.3.14", path: "/x/bun" }, () => "/bin/x");
	expect(old).toMatchObject({ area: "tools", status: "fail", data: { name: "bun", version: "1.3.14" } });
	expect(old.text).toContain(MIN_BUN);
	expect(old.next).toContain(MIN_BUN);
	for (const version of [MIN_BUN, "1.10.0"]) expect(toolFindings({ version, path: "/x/bun" }, () => "/bin/x")[0].status).toBe("ok");
});

// Each case breaks one prerequisite on a fresh healthy() project, committed (a dirty main is its own finding). Doctor then
// reports exactly one fail finding, in `area` and matching `text`, with a next step; every other finding is what it was
// (compared without the sha, which the commit changes), apart from the areas the break legitimately rewrites.
const noSha = (f) => ({ area: f.area, status: f.status, text: f.text.replace(/\b[0-9a-f]{12,40}\b/g, "<sha>"), next: f.next });
const broken = {
	"a missing .kata.toml": { area: "kata", text: /\.kata\.toml is missing/, rewrites: ["kata"], next: /roundhouse init/, commit: true, break: (fx) => rmSync(join(fx.repo, ".kata.toml")) },
	"a nameless .kata.toml": { area: "kata", text: /names no \[project\] name/, rewrites: ["kata"], next: /\[project\] name/, commit: true, break: (fx) => writeFileSync(join(fx.repo, ".kata.toml"), `[project]\n`) },
	"a remote that isn't configured": { area: "publish", text: /origin, which isn't a configured remote/, rewrites: ["publish"], next: /git remote add origin/, break: (fx, git) => git("remote", "remove", "origin") },
	"a lock script that isn't executable": { area: "lock", text: /lock .*lock\.sh isn't executable/, rewrites: ["lock"], next: /^chmod \+x /, commit: true, break: (fx) => chmodSync(join(fx.repo, "lock.sh"), 0o644) },
	"no main branch": { area: "repo", text: /no main branch/, rewrites: ["repo", "config", "main check"], next: /git branch main/, break: (fx, git) => git("branch", "-m", "main", "other") },
};
for (const [name, c] of Object.entries(broken)) {
	concurrent(`doctor reports exactly one fail finding with a next step for ${name}, and the rest as before`, async () => {
		const { fx, state } = await healthy();
		const git = (...a) => Bun.spawnSync(["git", ...a], { cwd: fx.repo, env: fx.env }).stdout.toString().trim();
		const before = (await doctor(fx)).report.findings;
		expect(before.filter((f) => f.status === "fail")).toEqual([]);
		c.break(fx, git);
		if (c.commit) {
			git("add", "-A"); git("commit", "-q", "--amend", "-m", "lock and kata");
			makeChecks(join(state, "checks.json")).record(git("rev-parse", "main"), "ok");
		}
		const { code, report, find } = await doctor(fx);
		const fails = report.findings.filter((f) => f.status === "fail");
		expect(code).toBe(1);
		expect(fails).toHaveLength(1);
		expect(fails[0].area).toBe(c.area);
		expect(fails[0].text).toMatch(c.text);
		expect(fails[0].next).toMatch(c.next);
		const keep = (f) => !c.rewrites.includes(f.area);
		expect(report.findings.filter(keep).map(noSha)).toEqual(before.filter(keep).map(noSha));
		expect(find(c.area, c.text)).toHaveLength(1);
	});
}

concurrent("doctor fails outside a git repository, and only there", async () => {
	const { fx } = await healthy();
	const bare = join(fx.dir, "not-a-repo");
	mkdirSync(bare);
	const { code, report } = await doctor(fx, bare);
	const fails = report.findings.filter((f) => f.status === "fail");
	expect(code).toBe(1);
	expect(fails).toHaveLength(1);
	expect(fails[0]).toMatchObject({ area: "repo", text: expect.stringMatching(/^not inside a git repository/) });
	expect(fails[0].next).toContain("cd into the project's checkout");
});

concurrent("doctor fails when kata projects show fails, and only that", async () => {
	const { fx } = await healthy();
	writeFileSync(fx.f("fail-projects"), "");
	const { code, report } = await doctor(fx);
	const fails = report.findings.filter((f) => f.status === "fail");
	expect(code).toBe(1);
	expect(fails).toHaveLength(1);
	expect(fails[0]).toMatchObject({ area: "kata", text: expect.stringMatching(/^kata projects show proj failed: projects show failed/), data: { project: "proj" } });
	expect(fails[0].next).toContain("kata projects list");
});

concurrent("doctor reports an unparseable config once and still shows a worktree's own check; a plain prompt file in HOME isn't git rm'd", async () => {
	const { fx, sha } = await healthy();
	const wt = join(fx.dir, "wt");
	Bun.spawnSync(["git", "worktree", "add", "-q", "-b", "side", wt, "main"], { cwd: fx.repo, env: fx.env });
	writeFileSync(join(wt, ".roundhouse.json"), JSON.stringify({ check: "other" }));
	writeFileSync(join(fx.repo, ".roundhouse.json"), `{"check":`);
	const prompt = join(fx.env.HOME, ".omp/agent/prompts/roundhouse-next.md");
	rmSync(prompt);
	writeFileSync(prompt, "my own prompt");

	const { code, find } = await doctor(fx, wt);
	expect(code).toBe(1);
	const config = find("config", /./);
	expect(config.filter((f) => f.status !== "ok")).toEqual([expect.objectContaining({ status: "fail", text: expect.stringContaining(join(fx.repo, ".roundhouse.json")) })]);
	expect(find("config", /differs/)[0].data).toEqual({ checkout: wt, workingCheck: "other", committedCheck: `touch "$FAKE_DIR/check-ran"` });
	const plain = find("links", /roundhouse-next\.md is a file/)[0];
	expect(plain.status).toBe("fail");
	expect(plain.next).not.toContain("git rm");
	expect(find("main check", /passes/)[0].data.sha).toBe(sha);
});

concurrent("doctor --help documents it; a bad flag exits 2", async () => {
	const fx = await fixture();
	const help = await cli(fx, ["doctor", "--help"]);
	expect(help.code).toBe(0);
	expect(help.out).toContain("usage: roundhouse doctor [--json]");
	const bad = await cli(fx, ["doctor", "--fix"]);
	expect(bad.code).toBe(2);
	expect(bad.err).toContain("usage: roundhouse doctor");
});
