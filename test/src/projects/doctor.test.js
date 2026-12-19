// roundhouse doctor's main() in-process on a repo world (test/support/repo-world.js): a healthy setup, every kind of broken
// prerequisite at once, and a byte-for-byte snapshot of the temp tree (repo, .git, HOME) around each run.
import { expect } from "bun:test";
import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { loadConfig, userConfigFile } from "../../../src/config/load.ts";
import { makeChecks } from "../../../src/loop/main-check.ts";
import { clearSteps, stepLines } from "../../../src/loop/records.ts";
import { LOCK_TOOL_NEXT, MIN_BUN, MIN_TERN, NO_LOCK_TOOL, NO_POWERSHELL, NO_SHELL, POWERSHELL_NEXT, SHELL_NEXT, WINDOWS_LOCK, toolFindings } from "../../../src/runtime/platform.ts";
import { main } from "../../../src/projects/doctor.ts";
import { CLEANUP_HINT, CLEANUP_REMOTE_HINT } from "../../../src/projects/leftovers.ts";
import { TOOL_DIR, answer, repoWorld } from "../../support/repo-world.js";
import { git } from "../../support/git.js";
import { identify } from "../../support/identity.js";
import { concurrent, scratchDir } from "../../support/loop-fixture.js";

const CHECK = `touch "$FAKE_DIR/check-ran"`;
// A healthy project: committed config with models, a lock file, kata bound, init's links, a remote, a running loop
// (this process) with one run, main checked.
function healthy() {
	const w = repoWorld({ prefix: "roundhouse-doctor-" });
	const r = w.repo(join(w.base, "repo"), { commit: false });
	const state = identify(r.dir, w.env); // .roundhouse/.gitignore, state.json and the state dir; committed with the first commit below
	writeFileSync(join(r.dir, ".roundhouse/config.json"), JSON.stringify({ check: CHECK, lock: "./lock.sh", model: { generator: "g/model", judge: "j/model" } }));
	writeFileSync(join(r.dir, "lock.sh"), `#!/bin/sh\n`);
	chmodSync(join(r.dir, "lock.sh"), 0o755);
	writeFileSync(join(r.dir, ".kata.toml"), `[project]\nname = "proj"\n`);
	// the main checkout's own working copy must stay clean, or doctor (rightly) reports it as blocking every merge
	mkdirSync(join(r.common, "info"), { recursive: true });
	appendFileSync(join(r.common, "info/exclude"), ".omp/\n.worktrees/\n"); // as the loop leaves it
	const sha = r.commit();
	r.remote("origin", join(w.base, "nowhere.git")); // never contacted
	mkdirSync(join(w.home, ".omp/agent/prompts"), { recursive: true });
	for (const name of readdirSync(join(TOOL_DIR, "omp/prompts"))) symlinkSync(join(TOOL_DIR, "omp/prompts", name), join(w.home, ".omp/agent/prompts", name));
	mkdirSync(join(state, "loop.lock"), { recursive: true });
	mkdirSync(join(state, "runs"), { recursive: true });
	writeFileSync(join(state, "loop.lock/owner.json"), JSON.stringify({ pid: process.pid, protocol: 2, token: "t", slots: 2, session: "pane" }));
	writeFileSync(join(state, "runs/r1.json"), JSON.stringify({ runId: "r1", id: "g1", role: "generator", state: "running", model: "g/model", start: 1 }));
	makeChecks(join(state, "checks.json")).record(sha, "ok"); // the loop's own vocabulary
	w.modelRoles = { default: "anthropic/claude-opus-5-5:medium", smol: "anthropic/claude-haiku-5-5:low" }; // what omp's `config get modelRoles` answers
	// a worktree on branch side, for the tests that run doctor from one
	w.side = () => r.worktree(join(w.base, "wt"), "side").dir;
	return { w, r, sha, state };
}

// Every file's content, mode and link target; directories by existence.
function snapshot(root) {
	const out = {};
	const walk = (dir) => {
		for (const name of readdirSync(dir)) {
			const p = join(dir, name);
			const st = lstatSync(p);
			if (st.isSymbolicLink()) out[p] = `link ${readlinkSync(p)}`;
			else if (st.isDirectory()) { out[p] = "dir"; walk(p); }
			else out[p] = `${st.mode} ${createHash("sha1").update(readFileSync(p)).digest("hex")}`;
		}
	};
	walk(root);
	return out;
}

// What doctor may run: git, `tern --version` (the Tern floor), the read-only `kata projects show` and `kata list --status closed`, `kata list --status all --limit 1` and the
// attachment-less probe `kata docbank attachments link <issue> <a path that isn't there>` (whether kata has a Docbank), omp's
// `config list --json` and `worktree --help`, and, for a publish "pr" project, gh's reads (auth status, repo view, GETs).
const allowed = ({ cmd }) => cmd[0] === "git" || (cmd[0] === "kata" && (cmd.slice(1, 3).join(" ") === "projects show" || ["list --status closed --limit 0 --json", "list --status all --limit 1 --json"].includes(cmd.slice(1).join(" ")) || (cmd.slice(1, 4).join(" ") === "docbank attachments link" && cmd[5].endsWith("no-such-file")))) || ["omp config list --json", "omp worktree --help", "tern --version"].includes(cmd.join(" "))
	|| (cmd[0] === "gh" && (["auth status", "repo view"].includes(cmd.slice(1, 3).join(" ")) || (cmd[1] === "api" && (cmd.length === 3 || cmd[2] === "graphql"))));

// Runs doctor (human, then --json) and proves it changed nothing and called nothing outside that list. deps: main's
// other inputs (platform) and env additions.
async function doctor(w, cwd, deps = {}) {
	const before = snapshot(w.base), calls = w.calls.length;
	const human = await w.main(main, ["doctor"], { cwd, ...deps }), json = await w.main(main, ["doctor", "--json"], { cwd, ...deps });
	expect(snapshot(w.base)).toEqual(before);
	expect(w.calls.slice(calls).every(allowed)).toBe(true);
	expect(human.code).toBe(json.code);
	const report = JSON.parse(json.out);
	// the human form lists the same findings: one line each, with its next step under it
	for (const f of report.findings) expect(human.out).toContain(`${f.area}: ${f.text}`);
	return { code: json.code, report, human: human.out, find: (area, re) => report.findings.filter((f) => f.area === area && re.test(f.text)) };
}

concurrent("doctor reports a healthy project's setup and runtime policy in both forms, read-only", async () => {
	const { w, sha } = healthy();
	const { code, report, human, find } = await doctor(w);
	expect(code).toBe(0);
	expect(report).toMatchObject({ ok: true, failed: 0 });
	expect(human).toStartWith("Nothing to fix.");
	expect(find("tools", /^kata at /)[0]).toMatchObject({ status: "ok", data: { path: join(w.bin, "kata") } });
	expect(find("kata", /proj/)[0]).toMatchObject({ status: "ok", data: { project: "proj", uid: "uid-proj" } });
	expect(find("links", /roundhouse-next\.md/)[0]).toMatchObject({ status: "ok", data: { thisTool: true } });
	expect(report.findings.filter((f) => f.area === "models" && f.data).map((f) => f.data)).toEqual([
		{ role: "generator", selector: "g/model", modelRole: null, resolved: "g/model", source: ".roundhouse/config.json model.generator" },
		{ role: "evaluator", selector: null, modelRole: "default", resolved: "anthropic/claude-opus-5-5:medium", source: "omp's default role" },
		{ role: "judge", selector: "j/model", modelRole: null, resolved: "j/model", judgeType: "llm", source: ".roundhouse/config.json model.judge", typeSource: "default" },
	]);
	expect(find("models", /^evaluator: @default → anthropic\/claude-opus-5-5:medium/)[0].status).toBe("ok"); // the role omp maps it to, not "omp default"
	expect(find("config", /committed check/)[0].data.committedCheck).toBe(CHECK);
	expect(find("repo", /has main checked out/)).toEqual([]);
	expect(find("publish", /^main pushes to origin/)[0].status).toBe("ok");
	expect(find("publish", /push access isn't tested/)[0].status).toBe("unknown");
	expect(find("lock", /holder isn't asked/)[0].status).toBe("ok");
	expect(find("loop", /^running/)[0].data).toMatchObject({ running: true, session: "pane" });
	expect(find("runs", /g1/)[0]).toMatchObject({ status: "ok", data: { model: "g/model", state: "running" } });
	expect(find("main check", /passes/)[0].data.sha).toBe(sha);
	expect(find("tool", /installed copy isn't checked/)[0].status).toBe("unknown");
});

concurrent("doctor's identity line names the id and the state dir, and each problem its next step; it creates, moves and repairs nothing", async () => {
	const { w, r, state } = healthy();
	const id = JSON.parse(readFileSync(join(r.dir, ".roundhouse/state.json"), "utf8")).id;
	expect((await doctor(w)).find("identity", /./)).toEqual([expect.objectContaining({ status: "ok", text: `identity ${id}, state in ${state}`, data: { id, dir: state, moved: null } })]);
	// state.json lost (git clean -fdx): the record still names this checkout
	rmSync(join(r.dir, ".roundhouse/state.json"));
	const lost = (await doctor(w)).find("identity", /./)[0];
	expect(lost).toMatchObject({ status: "fail", data: { kind: "missing", candidates: [id] } });
	expect(lost.next).toContain(`roundhouse init --reconnect ${id}`);
	// a copy: another checkout (the original) still holds the id
	writeFileSync(join(r.dir, ".roundhouse/state.json"), JSON.stringify({ id }));
	const other = join(w.base, "other");
	mkdirSync(join(other, ".roundhouse"), { recursive: true });
	writeFileSync(join(other, ".roundhouse/state.json"), JSON.stringify({ id }));
	writeFileSync(join(state, "project.json"), JSON.stringify({ id, checkout: other }));
	expect((await doctor(w)).find("identity", /./)[0]).toMatchObject({ status: "fail", data: { kind: "conflict", id } });
});

concurrent("doctor on a repo never set up notes the missing identity with roundhouse init, and leaves the repo and the state home as they were", async () => {
	const w = repoWorld({ prefix: "roundhouse-doctor-fresh-" });
	const r = w.repo(join(w.base, "repo"));
	const { report } = await doctor(w, r.dir); // doctor() compares the whole tree around each run: no .roundhouse, no state dir made
	const f = report.findings.find((x) => x.area === "identity");
	expect(f).toMatchObject({ status: "note", data: { kind: "absent" } });
	expect(f.next).toContain("roundhouse init");
	expect(readdirSync(r.dir)).not.toContain(".roundhouse");
});

concurrent("doctor on a repo still in the old layout says to run roundhouse upgrade (identity and config), and touches nothing", async () => {
	const w = repoWorld({ prefix: "roundhouse-doctor-legacy-" });
	const r = w.repo(join(w.base, "repo"), { commit: false });
	writeFileSync(join(r.dir, ".roundhouse.json"), JSON.stringify({ check: CHECK }));
	mkdirSync(join(r.common, "roundhouse/runs"), { recursive: true });
	writeFileSync(join(r.common, "roundhouse/log.jsonl"), "{}\n");
	r.commit();
	const { report, code } = await doctor(w, r.dir);
	expect(code).toBe(1);
	const id = report.findings.find((x) => x.area === "identity");
	expect(id).toMatchObject({ status: "fail", data: { kind: "legacy" } });
	expect(id.next).toContain("roundhouse upgrade");
	expect(report.findings.find((x) => x.area === "config" && x.status === "fail").text).toContain("roundhouse upgrade");
	expect(report.findings.filter((x) => ["loop", "runs", "state"].includes(x.area))).toEqual([]); // nothing is read from a store that isn't the project's
});

concurrent("doctor's source line: a note when none is configured; configured, the command with the last sync's result, a failing one a fail; it never runs the command", async () => {
	const { w, r, state } = healthy();
	const line = async () => { const { report } = await doctor(w); return report.findings.filter((f) => f.area === "source").map(({ status, text, next }) => ({ status, text, next })); };
	expect(await line()).toEqual([{ status: "note", text: "not configured: no tracker decides which tickets are yours (docs/sources.md)", next: null }]);
	const command = `touch "$FAKE_DIR/source-ran"; echo []`;
	writeFileSync(join(r.dir, ".roundhouse/config.json"), JSON.stringify({ check: CHECK, lock: "./lock.sh", source: { command } }));
	expect(await line()).toEqual([{ status: "ok", text: `configured (${command}, every 300 s); last sync: not synced yet`, next: null }]);
	writeFileSync(join(state, "source.json"), JSON.stringify({ at: Date.now() - 120_000, ok: true, error: null, mirrors: 3, since: null }));
	expect(await line()).toEqual([{ status: "ok", text: `configured (${command}, every 300 s); last sync: synced 2m ago, 3 tickets`, next: null }]);
	const since = new Date(2026, 0, 2, 14, 2).getTime();
	writeFileSync(join(state, "source.json"), JSON.stringify({ at: since + 60_000, ok: false, error: "the source command exited 1: 401", mirrors: null, since }));
	expect(await line()).toEqual([{ status: "fail", text: `configured (${command}, every 300 s); last sync: failing since 14:02: the source command exited 1: 401`, next: `Run the command in ${r.dir} to see its error, fix it or source.command in .roundhouse/config.json, then roundhouse sync.` }]);
	expect(w.calls.some((c) => c.cmd[0] === "sh")).toBe(false);
});

concurrent("doctor's mcp line: a note when nothing limits sessions' MCP servers; set, the names and that it limits discovery, not the shell; a bad value is a config fail", async () => {
	const { w, r } = healthy();
	const line = async () => { const { report } = await doctor(w); return report.findings.filter((f) => f.area === "mcp").map(({ status, text, data }) => ({ status, text, data })); };
	expect(await line()).toEqual([{ status: "note", text: "not limited: sessions load every MCP server omp discovers (mcpServers in docs/configuration.md limits them)", data: { servers: null } }]);
	writeFileSync(join(r.dir, ".roundhouse/config.json"), JSON.stringify({ check: CHECK, lock: "./lock.sh", mcpServers: ["allowed", "other"] }));
	expect(await line()).toEqual([{ status: "ok", text: "sessions and their subagents load only MCP servers allowed, other (needs omp 19.4.3 or newer; the loop's start refuses an older one). This limits MCP discovery, not what a session's shell can reach.", data: { servers: ["allowed", "other"] } }]);
	writeFileSync(join(r.dir, ".roundhouse/config.json"), JSON.stringify({ check: CHECK, lock: "./lock.sh", mcpServers: [] }));
	const { find } = await doctor(w);
	expect(find("config", /mcpServers must name at least one MCP server/)[0].status).toBe("fail");
	expect(await line()).toEqual([]);
});

concurrent("doctor never shows a password or token from the push remote, in URL or scp form", async () => {
	const { w, r } = healthy();
	for (const [url, shown] of [["https://user:s3cret@host/x.git", "https://host/x.git"], ["user:s3cret@host:x.git", "host:x.git"]]) {
		r.remote("origin", url);
		const { report, human, find } = await doctor(w);
		expect(find("publish", /^main pushes to origin/)[0]).toMatchObject({ text: `main pushes to origin (${shown})`, data: { remote: "origin", url: shown } });
		expect(human).not.toContain("s3cret");
		expect(JSON.stringify(report)).not.toContain("s3cret");
	}
});

concurrent('doctor reports a publish "merge-request" project\'s GitHub setup, each problem with what to change; auto-merge only matters with autoMerge true', async () => {
	const { w, r } = healthy();
	writeFileSync(join(r.dir, ".roundhouse/config.json"), JSON.stringify({ check: CHECK, publish: "merge-request", autoMerge: true }));
	const pr = async () => (await doctor(w)).report.findings.filter((f) => f.area === "publish" && !/^main pushes to|^push access/.test(f.text)).map(({ status, text, next }) => ({ status, text, next }));
	expect(await pr()).toEqual([{ status: "fail", text: 'gh isn\'t on PATH: publish "merge-request" opens pull requests with the GitHub CLI.', next: 'Install it (brew install gh), or set "publish": "merge".' }]);
	const gh = w.github({ signedIn: false });
	expect(await pr()).toEqual([{ status: "fail", text: "gh isn't signed in to GitHub: roundhouse merge can't open pull requests.", next: "Run gh auth login." }]);
	Object.assign(gh, { signedIn: true, mergeCommitAllowed: false, autoMergeAllowed: false, rules: [{ type: "pull_request", parameters: { required_approving_review_count: 1 } }], protection: { required_approving_review_count: 2 } });
	const settings = "Settings → General → Pull Requests of o/r";
	expect(await pr()).toEqual([
		{ status: "fail", text: 'o/r doesn\'t allow merge commits, the only method publish "merge-request" uses (rebase and squash give main new SHAs): pull requests can\'t land as verified.', next: `Turn on "Allow merge commits" in ${settings}.` },
		{ status: "fail", text: 'o/r has auto-merge disabled: roundhouse merge can\'t leave a pull request to merge once its checks pass ("autoMerge": true).', next: `Turn on "Allow auto-merge" in ${settings}, or set "autoMerge": false (a person merges each request).` },
		{ status: "ok", text: "main requires 2 approving reviews: each pull request waits for a person to approve it before it can merge (roundhouse never approves).", next: null },
	]);
	Object.assign(gh, { mergeCommitAllowed: true, autoMergeAllowed: true, rules: [], protection: null });
	expect(await pr()).toEqual([
		{ status: "ok", text: "o/r allows merge commits, the method roundhouse merge's pull requests use.", next: null },
		{ status: "ok", text: "o/r allows auto-merge.", next: null },
		{ status: "ok", text: "main requires no approving review: auto-merge merges a pull request once its required checks pass.", next: null },
	]);
	// autoMerge false (the default): the repo's auto-merge setting isn't asked about
	writeFileSync(join(r.dir, ".roundhouse/config.json"), JSON.stringify({ check: CHECK, publish: "merge-request" }));
	gh.autoMergeAllowed = false;
	expect(await pr()).toEqual([
		{ status: "ok", text: "o/r allows merge commits, the method roundhouse merge's pull requests use.", next: null },
		{ status: "ok", text: "main requires no approving review: a pull request waits only for a person to merge it.", next: null },
	]);
	gh.protection = "forbidden";
	expect((await pr()).filter((f) => f.status === "unknown")).toEqual([{ status: "unknown", text: "couldn't read main's branch protection on o/r: whether pull requests wait for a person's approval isn't known.", next: null }]);
});

concurrent("doctor says whether kata has a Docbank, by asking to link a path that isn't there to the project's first issue: attached nothing, a note when it is missing, never a failure", async () => {
	const { w } = healthy();
	const found = (report) => report.findings.filter((f) => f.area === "docbank").map(({ status, text, data }) => ({ status, text, data }));
	expect(found((await doctor(w)).report)).toEqual([{ status: "unknown", text: "whether kata has a Docbank can't be told: the project has no issue to ask about.", data: null }]); // no issue yet
	w.override((cmd) => (cmd[0] === "kata" && cmd[1] === "list" && cmd.includes("all") ? answer(0, JSON.stringify({ issues: [{ short_id: "ab12" }] })) : undefined));
	let r = await doctor(w);
	expect(r.code).toBe(0);
	expect(found(r.report)).toEqual([{ status: "note", text: "kata has no Docbank: a landed issue's .evidence/ goes with its worktree, and the loop says so once per run", data: { configured: false } }]);
	writeFileSync(join(w.home, "fake-kata-docbank"), ""); // the daemon now has one
	r = await doctor(w);
	expect(found(r.report)).toEqual([{ status: "ok", text: "kata has a Docbank: the files an issue's handoffs cite of its .evidence/ are kept as the issue's attachments once it lands", data: { configured: true } }]);
	expect(w.calls.filter((c) => c.cmd[0] === "kata" && c.cmd[1] === "docbank").every((c) => c.cmd.slice(2, 5).join(" ") === "attachments link ab12" && c.cmd[5] === "/roundhouse-doctor/probe-no-such-file")).toBe(true);
	w.override((cmd) => (cmd[0] === "kata" && cmd[1] === "docbank" ? answer(1, "", '{"error":{"kind":"internal","code":"docbank_key_unavailable","message":"no key"}}') : undefined));
	expect(found((await doctor(w)).report)[0]).toMatchObject({ status: "unknown", text: expect.stringContaining("can't be told: {\"error\"") });
});

concurrent('doctor reports the CI status of main for a publish "merge-request" project: no status at all is unknown, not a failure', async () => {
	const { w, r } = healthy();
	writeFileSync(join(r.dir, ".roundhouse/config.json"), JSON.stringify({ check: CHECK, publish: "merge-request" }));
	const gh = w.github();
	const ci = async () => (await doctor(w)).report.findings.filter((f) => f.area === "main CI").map(({ status, text, next }) => ({ status, text, next }));
	const { oid } = gh.ci, at = oid.slice(0, 12);
	expect(await ci()).toEqual([{ status: "ok", text: `CI passes on main (${at})`, next: null }]);
	gh.ci = { oid, statusCheckRollup: null }; // GitHub has the commit and no check run or status for it
	const none = await ci();
	expect(none).toHaveLength(1);
	expect(none[0]).toMatchObject({ status: "unknown", text: expect.stringMatching(/main \(c{12}\) has no CI status on GitHub.*treats main as unchecked, not as failing/), next: expect.stringMatching(/on: push/) });
	gh.ci = { oid, statusCheckRollup: { state: "FAILURE", contexts: { nodes: [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "FAILURE" }, { __typename: "StatusContext", context: "lint", state: "SUCCESS" }] } } };
	expect(await ci()).toEqual([{ status: "fail", text: `CI fails on main (${at}): test.`, next: "Fix main on a branch and merge it; a running loop files a repair issue." }]);
	gh.ci = { oid, statusCheckRollup: { state: "PENDING", contexts: { nodes: [{ __typename: "CheckRun", name: "test", status: "IN_PROGRESS", conclusion: "" }] } } };
	expect((await ci())[0]).toMatchObject({ status: "ok", text: `CI is still running on main (${at})` });
});

concurrent("doctor from the main checkout fails on a dirty main and names the changed tracked files, not untracked ones", async () => {
	const { w, r } = healthy();
	writeFileSync(join(r.dir, ".roundhouse/config.json"), JSON.stringify({ check: "exit 1", lock: "./lock.sh", model: { generator: "g/model", judge: "j/model" } }));
	writeFileSync(join(r.dir, "stray.txt"), "x");
	const { code, find } = await doctor(w);
	expect(code).toBe(1);
	const [dirty] = find("repo", /has main checked out/);
	expect(dirty).toMatchObject({ status: "fail", data: { mainCheckout: r.dir, files: [".roundhouse/config.json"] } });
	expect(dirty.text).toContain(".roundhouse/config.json");
	expect(dirty.text).not.toContain("stray.txt");
	expect(dirty.next).toContain(r.dir);
	expect(find("config", /differs/)[0].data).toEqual({ checkout: r.dir, workingCheck: "exit 1", committedCheck: CHECK });
});

concurrent("doctor from a worktree reports the main checkout's uncommitted changes, and nothing once only untracked files are left", async () => {
	const { w, r } = healthy();
	const wt = w.side();
	writeFileSync(join(r.dir, "stray.txt"), "x");
	writeFileSync(join(r.dir, "lock.sh"), "#!/bin/sh\n# edited\n");
	const dirty = await doctor(w, wt);
	expect(dirty.code).toBe(1);
	expect(dirty.find("repo", /has main checked out/)[0]).toMatchObject({ status: "fail", data: { mainCheckout: r.dir, files: ["lock.sh"] } });
	expect(dirty.find("repo", /has main checked out/)[0].text).toContain("lock.sh");
	writeFileSync(join(r.dir, "lock.sh"), "#!/bin/sh\n");
	const clean = await doctor(w, wt);
	expect(clean.code).toBe(0);
	expect(clean.find("repo", /has main checked out/)).toEqual([]);
});

concurrent("doctor shows a role selector's resolved model, or the role name when omp's roles can't be read", async () => {
	const { w, r } = healthy();
	writeFileSync(join(r.dir, ".roundhouse/config.json"), JSON.stringify({ check: "exit 1", lock: "./lock.sh", model: { generator: "@smol" } }));
	const resolved = await doctor(w);
	expect(resolved.find("models", /^generator: @smol/)[0]).toMatchObject({ text: "generator: @smol → anthropic/claude-haiku-5-5:low (model.generator in .roundhouse/config.json)", data: { modelRole: "smol", resolved: "anthropic/claude-haiku-5-5:low" } });
	expect(resolved.find("models", /^judge: @smol/)[0].data).toMatchObject({ modelRole: "smol", resolved: "anthropic/claude-haiku-5-5:low", source: "roundhouse's default" });
	w.modelRoles = null;
	const unresolved = await doctor(w);
	expect(unresolved.find("models", /^generator:/)[0]).toMatchObject({ status: "ok", text: "generator: @smol (@smol), which model that is can't be read from omp's modelRoles (model.generator in .roundhouse/config.json)", data: { selector: "@smol", modelRole: "smol", resolved: null } });
	expect(unresolved.find("models", /^evaluator:/)[0].text).toStartWith("evaluator: @default, which model that is can't be read");
	expect(unresolved.report.findings.filter((f) => f.area === "models").some((f) => f.text.includes("omp default") || f.text.includes("omp's default,"))).toBe(false);
});

concurrent("doctor lists a route's judge, tiers and roles, each sourced to the file that sets it, and not @smol", async () => {
	const { w, r } = healthy(); // project: model.generator and model.judge; user config: the route, roles pinned in the project
	const userFile = join(w.home, ".config/roundhouse/config.json");
	mkdirSync(dirname(userFile), { recursive: true });
	writeFileSync(userFile, JSON.stringify({ model: { judge: "typesafe/jev", judgeType: "systemone" }, route: { tiers: { light: "t/l", standard: "t/s", heavy: "t/h" } } }));
	writeFileSync(join(r.dir, ".roundhouse/config.json"), JSON.stringify({ check: "exit 1", lock: "./lock.sh", model: { generator: "g/model" }, route: { roles: { evaluator: "heavy" } } }));
	const { human, report } = await doctor(w);
	const data = report.findings.filter((f) => f.area === "models" && f.data).map((f) => f.data);
	expect(data).toEqual([
		{ role: "generator", routing: "auto", selector: null, fallback: "t/s", source: "default", routed: true },
		{ role: "evaluator", routing: "heavy", selector: "t/h", fallback: null, source: ".roundhouse/config.json route.roles.evaluator", routed: true },
		{ role: "judge", selector: "typesafe/jev", modelRole: null, resolved: "typesafe/jev", judgeType: "systemone", source: `${userFile} model.judge`, typeSource: `${userFile} model.judgeType` },
		{ tier: "light", selector: "t/l", source: `${userFile} route.tiers.light`, routed: true },
		{ tier: "standard", selector: "t/s", source: `${userFile} route.tiers.standard`, routed: true },
		{ tier: "heavy", selector: "t/h", source: `${userFile} route.tiers.heavy`, routed: true },
	]);
	expect(human).not.toContain("@smol (");
	expect(human).toContain(`judge: typesafe/jev, SystemOne through omp's gateway; it answers the tier, clash, question and intake checks (model.judge in ${userFile}; judge type systemone, model.judgeType in ${userFile})`);
});

concurrent("doctor reads a user config that sets worktrees, clone, checks, ask, intake and holdWhenLocked: the config is valid, its worktrees the user's", async () => {
	const { w } = healthy();
	const userFile = join(w.home, ".config/roundhouse/config.json");
	mkdirSync(dirname(userFile), { recursive: true });
	writeFileSync(userFile, JSON.stringify({ worktrees: "../all-loops", clone: false, checks: { concurrent: 2 }, ask: { timeoutSeconds: 60 }, intake: { defaultPriority: 1 }, holdWhenLocked: true }));
	const { report } = await doctor(w);
	expect(report.findings.find((f) => f.area === "config")).toMatchObject({ status: "ok", data: { worktrees: "../all-loops" } });
});

concurrent("doctor fails holdWhenLocked without screen-lock detection in the loop's words, naming the file that sets it; on with detection it's fine", async () => {
	const { w, r } = healthy();
	const project = join(r.dir, ".roundhouse/config.json"), effect = "holdWhenLocked can't be on and a locked screen isn't alerted";
	writeFileSync(project, JSON.stringify({ check: CHECK, lock: "./lock.sh", holdWhenLocked: true }));
	r.commit(); // or doctor fails the uncommitted change too
	const off = await doctor(w, undefined, { platform: "linux" });
	expect(off.code).toBe(1);
	expect(off.human).not.toContain("Nothing to fix.");
	expect(off.report.findings.filter((f) => f.status === "fail")).toEqual([{ area: "platform", status: "fail", text: `holdWhenLocked is true in ${project}, but screen-lock detection is off: loginctl isn't on PATH; ${effect}.`, next: `Set holdWhenLocked to false in ${project}.`, data: { holdWhenLocked: true, file: project } }]);
	// set in the user config: that file is named
	writeFileSync(project, JSON.stringify({ check: CHECK, lock: "./lock.sh" }));
	r.commit();
	const userFile = join(w.home, ".config/roundhouse/config.json");
	mkdirSync(dirname(userFile), { recursive: true });
	writeFileSync(userFile, JSON.stringify({ holdWhenLocked: true }));
	w.onPath("loginctl");
	const unavailable = await doctor(w, undefined, { platform: "linux" });
	expect(unavailable.code).toBe(1);
	expect(unavailable.find("platform", /^holdWhenLocked/)).toEqual([expect.objectContaining({ status: "fail", text: `holdWhenLocked is true in ${userFile}, but screen-lock detection is unavailable: this loop has no login session (XDG_SESSION_ID isn't set: a headless machine or a service); ${effect}.`, next: `Set holdWhenLocked to false in ${userFile}.` })]);
	const on = await doctor(w, undefined, { platform: "linux", env: { XDG_SESSION_ID: "2" } });
	expect(on.find("platform", /^holdWhenLocked/)).toEqual([]);
	expect(on.code).toBe(0);
});

concurrent("doctor looks a lock with no path separator up on PATH: ok when it's there, a fail naming PATH when it isn't", async () => {
	const { w, r } = healthy();
	writeFileSync(join(r.dir, ".roundhouse/config.json"), JSON.stringify({ check: CHECK, lock: "simlock" }));
	r.commit();
	const missing = await doctor(w);
	expect(missing.code).toBe(1);
	expect(missing.report.findings.filter((f) => f.status === "fail")).toEqual([{ area: "lock", status: "fail", text: ".roundhouse/config.json names lock simlock, which isn't on PATH (a lock with no / is looked up there).", next: "Put simlock on PATH, name the file by its path (./simlock), or remove lock from .roundhouse/config.json.", data: { lock: "simlock", path: null } }]);
	const at = w.onPath("simlock");
	const found = await doctor(w);
	expect(found.code).toBe(0);
	expect(found.find("lock", /./)).toEqual([expect.objectContaining({ status: "ok", text: `lock simlock is on PATH at ${at}; its holder isn't asked (that runs project code).`, data: { path: at } })]);
});

concurrent("doctor isolates each broken prerequisite with its own next step, read-only", async () => {
	const { w, r, sha, state } = healthy();
	rmSync(join(w.bin, "omp"));
	rmSync(join(w.home, ".omp/agent/prompts/roundhouse-next.md"));
	symlinkSync(join(w.base, "moved/roundhouse-next.md"), join(w.home, ".omp/agent/prompts/roundhouse-next.md"));
	writeFileSync(join(r.dir, ".roundhouse/config.json"), JSON.stringify({ check: 5 }));
	writeFileSync(join(state, "runs/bad.json"), "{");
	const blocked = { runId: "r2", id: "g2", role: "generator", state: "blocked", session: "g2-r2", tab: 9, statusFile: "/tmp/s", token: "tok", wt: "/tmp/wt", reason: "claim intent left by a crashed loop" };
	writeFileSync(join(state, "runs/r2.json"), JSON.stringify(blocked));
	writeFileSync(join(state, "counters.json"), "not json");
	rmSync(join(state, "loop.lock"), { recursive: true });
	writeFileSync(join(state, "start-error.json"), JSON.stringify({ at: 1, error: "Model x failed its startup probe" }));
	makeChecks(join(state, "checks.json")).record(sha, "unknown"); // an interrupted check

	const { code, report, human, find } = await doctor(w);
	expect(code).toBe(1);
	const fails = report.findings.filter((f) => f.status === "fail");
	expect(report).toMatchObject({ ok: false, failed: fails.length });
	expect(fails.every((f) => f.next)).toBe(true);
	expect(report.findings.slice(0, fails.length)).toEqual(fails); // failures lead
	expect(human).toStartWith(`${fails.length} problems to fix:\n✗ `);
	expect(find("tools", /^omp isn't on PATH/)[0]).toMatchObject({ status: "fail", next: "Install omp, or put it on PATH." });
	expect(find("links", /roundhouse-next\.md points to .*moved\/roundhouse-next\.md, which doesn't exist/)[0].next).toContain("roundhouse init");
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

concurrent("doctor fails on a PATH with neither lockf nor flock, naming both, once, under platform, and names flock when it's the one there", async () => {
	const { w } = healthy();
	rmSync(join(w.bin, "lockf"));
	const none = await doctor(w);
	expect(none.code).toBe(1);
	expect(none.find("platform", /lockf|flock/)).toEqual([expect.objectContaining({ status: "fail", text: `${NO_LOCK_TOOL}.`, next: LOCK_TOOL_NEXT, data: { feature: "locks", state: "off", tool: "lockf or flock", path: null, why: NO_LOCK_TOOL } })]);
	expect(none.find("tools", /lockf|flock/)).toEqual([]);
	const at = w.onPath("flock");
	const linux = await doctor(w);
	expect(linux.find("platform", /lockf|flock/)).toEqual([expect.objectContaining({ status: "ok", text: `locks on: flock at ${at}`, data: { feature: "locks", state: "on", tool: "flock", path: at, why: null } })]);
});

concurrent("doctor's platform area on macOS: locks, keep-awake (its level and inhibitor) and screen-lock detection on; a missing tool is a note naming it", async () => {
	const { w } = healthy();
	const caffeinate = w.onPath("caffeinate"), ioreg = w.onPath("ioreg");
	const mac = await doctor(w, undefined, { platform: "darwin" });
	expect(mac.code).toBe(0);
	expect(mac.report.findings.filter((f) => f.area === "platform").map((f) => [f.status, f.text])).toEqual([
		["ok", `locks on: lockf at ${join(w.bin, "lockf")}`],
		["ok", `keep-awake "idle" on: caffeinate -i -w <loop pid> (caffeinate at ${caffeinate})`],
		["ok", `screen-lock detection on: ioreg at ${ioreg}`],
	]);
	expect(mac.find("platform", /^keep-awake/)[0].data).toMatchObject({ level: "idle", inhibitor: "caffeinate -i -w <loop pid>" });
	expect(mac.human).toContain(`✓ platform: keep-awake "idle" on: caffeinate -i -w <loop pid> (caffeinate at ${caffeinate})`);
	rmSync(caffeinate);
	const off = await doctor(w, undefined, { platform: "darwin" });
	expect(off.code).toBe(0);
	expect(off.find("platform", /^keep-awake/)).toEqual([expect.objectContaining({ status: "note", text: 'keep-awake "idle" off: caffeinate isn\'t on PATH; the machine may sleep while sessions run.', next: null, data: expect.objectContaining({ state: "off", tool: "caffeinate", path: null, level: "idle", inhibitor: null }) })]);
	expect(off.human).toContain('· platform: keep-awake "idle" off: caffeinate isn\'t on PATH');
});

concurrent("doctor's keep-awake finding follows the config's keepAwake: system names caffeinate -dims; off is fine with no inhibitor", async () => {
	const { w, r } = healthy();
	const caffeinate = w.onPath("caffeinate");
	const file = join(r.dir, ".roundhouse/config.json"), base = JSON.parse(readFileSync(file, "utf8"));
	writeFileSync(file, JSON.stringify({ ...base, keepAwake: "system" }));
	expect((await doctor(w, undefined, { platform: "darwin" })).find("platform", /^keep-awake/)[0]).toMatchObject({ status: "ok", text: `keep-awake "system" on: caffeinate -dims -w <loop pid> (caffeinate at ${caffeinate})` });
	writeFileSync(file, JSON.stringify({ ...base, keepAwake: "off" }));
	expect((await doctor(w, undefined, { platform: "darwin" })).find("platform", /^keep-awake/)[0]).toMatchObject({ status: "ok", text: 'keep-awake: keepAwake is "off": the loop starts no inhibitor and sessions keep nothing awake.', data: { level: "off", inhibitor: null } });
});

concurrent("doctor's tool finding: on Windows the PATH's roundhouse.cmd in this copy's bin, in another case or separator, is this copy; elsewhere a different spelling is a different copy", async () => {
	const { w } = healthy();
	// the tool's bin\roundhouse.cmd is what PATH's roundhouse reaches (a link here: which finds no .cmd off Windows)
	const tool = join(w.base, "Tool");
	mkdirSync(join(tool, "bin"), { recursive: true });
	writeFileSync(join(tool, "bin/roundhouse.cmd"), "@echo off\r\n");
	chmodSync(join(tool, "bin/roundhouse.cmd"), 0o755);
	symlinkSync(join(tool, "bin/roundhouse.cmd"), join(w.bin, "roundhouse"));
	const spelled = tool.toLowerCase().replaceAll("/", "\\");
	const copy = async (platform) => (await doctor(w, undefined, { platform, tool: spelled })).find("tool", /^roundhouse on PATH/)[0].text;
	expect(await copy("win32")).toBe(`roundhouse on PATH: ${join(w.bin, "roundhouse")}`);
	expect(await copy("darwin")).toContain("(a different copy from this one)");
});

concurrent("doctor on Linux: locks on with flock; keep-awake through systemd-inhibit, a note while it's missing; screen-lock detection off without loginctl, unavailable without a login session, on with both; the exit is 0", async () => {
	const { w } = healthy();
	rmSync(join(w.bin, "lockf"));
	const flock = w.onPath("flock");
	w.onPath("caffeinate"); // on PATH or not, nothing uses it (or ioreg) there
	w.onPath("ioreg");
	const { code, report, find, human } = await doctor(w, undefined, { platform: "linux" });
	expect(code).toBe(0);
	expect(report).toMatchObject({ ok: true, failed: 0 });
	expect(find("platform", /^locks/)[0]).toMatchObject({ status: "ok", text: `locks on: flock at ${flock}` });
	expect(find("platform", /^keep-awake/)).toEqual([expect.objectContaining({ status: "note", text: 'keep-awake "idle" off: systemd-inhibit isn\'t on PATH; the machine may sleep while sessions run.', data: expect.objectContaining({ state: "off", tool: "systemd-inhibit", path: null }) })]);
	expect(find("platform", /^screen-lock/)).toEqual([expect.objectContaining({ status: "note", text: "screen-lock detection off: loginctl isn't on PATH; holdWhenLocked can't be on and a locked screen isn't alerted.", data: expect.objectContaining({ state: "off", tool: "loginctl" }) })]);
	const loginctl = w.onPath("loginctl");
	expect((await doctor(w, undefined, { platform: "linux" })).find("platform", /^screen-lock/)).toEqual([expect.objectContaining({ status: "note", data: expect.objectContaining({ state: "unavailable", why: expect.stringContaining("no login session") }) })]);
	expect((await doctor(w, undefined, { platform: "linux", env: { XDG_SESSION_ID: "2" } })).find("platform", /^screen-lock/)).toEqual([expect.objectContaining({ status: "ok", text: `screen-lock detection on: loginctl at ${loginctl}`, data: expect.objectContaining({ state: "on", tool: "loginctl" }) })]);
	expect(human).toStartWith("Nothing to fix.");
	const inhibit = w.onPath("systemd-inhibit");
	expect((await doctor(w, undefined, { platform: "linux" })).find("platform", /^keep-awake/)[0]).toMatchObject({ status: "ok", text: `keep-awake "idle" on: systemd-inhibit --what=idle --who=roundhouse --why=a roundhouse loop is running --mode=block sh -c while kill -0 <loop pid> 2>/dev/null; do sleep 1; done (systemd-inhibit at ${inhibit})` });
});

concurrent("doctor on Windows: keep-awake and screen-lock detection are unavailable; --json has no entry mentioning lanes, with or without APPDATA", async () => {
	const { w } = healthy();
	for (const env of [{ APPDATA: "C:\\Users\\a\\AppData\\Roaming" }, {}]) {
		const win = await doctor(w, undefined, { platform: "win32", env });
		for (const f of [/^keep-awake/, /^screen-lock/]) expect(win.find("platform", f)[0]).toMatchObject({ status: "note", data: { state: "unavailable", why: expect.stringContaining("nothing implements it on Windows") } });
		expect(JSON.stringify(win.report)).not.toMatch(/lanes/i);
	}
});

concurrent("doctor on Windows: locks are on through powershell, which Windows ships, naming the mechanism, with neither lockf nor flock; without powershell on PATH they fail naming it", async () => {
	const { w } = healthy();
	rmSync(join(w.bin, "lockf"));
	const none = await doctor(w, undefined, { platform: "win32" });
	expect(none.find("platform", /^locks|powershell/)).toEqual([expect.objectContaining({ status: "fail", text: `${NO_POWERSHELL}.`, next: POWERSHELL_NEXT, data: { feature: "locks", state: "off", tool: WINDOWS_LOCK, path: null, why: NO_POWERSHELL } })]);
	const ps = w.onPath("powershell");
	const win = await doctor(w, undefined, { platform: "win32" });
	expect(win.find("platform", /^locks/)).toEqual([expect.objectContaining({ status: "ok", text: `locks on: a byte-range lock (LockFileEx) held by powershell at ${ps}`, next: null, data: { feature: "locks", state: "on", tool: WINDOWS_LOCK, path: ps, why: null } })]);
});

concurrent("doctor on Windows doesn't call a lock without execute bits not executable: Windows has none", async () => {
	const { w, r } = healthy();
	chmodSync(join(r.dir, "lock.sh"), 0o644);
	const win = await doctor(w, undefined, { platform: "win32" });
	expect(win.find("lock", /./)).toEqual([expect.objectContaining({ status: "ok", text: expect.stringContaining("holder isn't asked") })]);
	expect((await doctor(w, undefined, { platform: "linux" })).find("lock", /isn't executable/)).toHaveLength(1); // elsewhere it still is
});

concurrent("doctor on Windows: sh is required; with none on PATH nor in Git for Windows' folder the platform finding fails naming Git for Windows; with sh only in the folder of PATH's git it's ok, naming where", async () => {
	const { w } = healthy(); // PATH: the world's bin, which has no sh
	const none = await doctor(w, undefined, { platform: "win32" });
	expect(none.code).toBe(1);
	expect(none.find("platform", /^sh isn't/)).toEqual([expect.objectContaining({ status: "fail", text: `${NO_SHELL}.`, next: SHELL_NEXT, data: { feature: "shell", state: "off", tool: "sh", path: null, why: NO_SHELL } })]);
	expect(SHELL_NEXT).toContain("Git for Windows");
	// Git for Windows' layout: git at <Git>\cmd, its sh at <Git>\usr\bin, which isn't on PATH
	const git = join(w.base, "Program Files", "Git"), sh = join(git, "usr", "bin", "sh.exe");
	for (const d of [join(git, "cmd"), dirname(sh)]) mkdirSync(d, { recursive: true });
	const exe = join(git, "cmd", process.platform === "win32" ? "git.exe" : "git");
	writeFileSync(exe, "");
	chmodSync(exe, 0o755);
	writeFileSync(sh, "");
	const found = await doctor(w, undefined, { platform: "win32", env: { PATH: `${join(git, "cmd")}${delimiter}${w.bin}` } });
	expect(found.find("platform", /^shell/)).toEqual([expect.objectContaining({ status: "ok", text: `shell on: Git for Windows' sh at ${sh}`, next: null, data: { feature: "shell", state: "on", tool: "Git for Windows' sh", path: sh, why: null } })]);
});

concurrent("a Bun older than the README's minimum is a failing tools finding naming it", () => {
	const [old] = toolFindings({ version: "1.3.14", path: "/x/bun" }, () => "/bin/x");
	expect(old).toMatchObject({ area: "tools", status: "fail", data: { name: "bun", version: "1.3.14" } });
	expect(old.text).toContain(MIN_BUN);
	expect(old.next).toContain(MIN_BUN);
	for (const version of [MIN_BUN, "1.10.0"]) expect(toolFindings({ version, path: "/x/bun" }, () => "/bin/x")[0].status).toBe("ok");
});

concurrent("a Tern older than the floor is a note with its update step, not a failure; one with no version is unknown, not ok", async () => {
	const { w } = healthy();
	const tern = join(w.bin, "tern");
	expect((await doctor(w)).find("tools", /^tern /)).toEqual([{ area: "tools", status: "ok", text: `tern ${MIN_TERN} at ${tern}`, next: null, data: { name: "tern", path: tern, version: MIN_TERN } }]);
	w.ternVersion = "0.9.54";
	const old = await doctor(w);
	expect(old.code).toBe(0);
	expect(old.report).toMatchObject({ ok: true, failed: 0 });
	expect(old.find("tools", /^tern /)).toEqual([{ area: "tools", status: "note", text: `tern 0.9.54 at ${tern} is older than ${MIN_TERN}, the oldest the Tern host and the Roundhouse block run on: the block's pages draw wrong or don't load.`, next: `Update Tern to ${MIN_TERN} or newer, then reopen the Roundhouse block.`, data: { name: "tern", path: tern, version: "0.9.54" } }]);
	w.ternVersion = "0.10.0";
	expect((await doctor(w)).find("tools", /^tern /)[0].status).toBe("ok");
	w.ternVersion = null;
	const unknown = await doctor(w);
	expect(unknown.code).toBe(0);
	expect(unknown.find("tools", /^tern at /)).toEqual([expect.objectContaining({ status: "unknown", text: `tern at ${tern} didn't say its version (tern --version: tern: unknown flag); the Tern host and the Roundhouse block need Tern ${MIN_TERN} or newer.` })]);
});

concurrent("without Tern on PATH tern is a note, not a failure: doctor never runs tern and leaves out the plugin's copy", async () => {
	const { w } = healthy();
	rmSync(join(w.bin, "tern"));
	const calls = w.calls.length;
	const r = await doctor(w);
	expect(r.code).toBe(0);
	expect(w.calls.slice(calls).some(({ cmd }) => cmd[0] === "tern")).toBe(false);
	expect(r.find("tools", /^tern /)).toEqual([{ area: "tools", status: "note", text: `tern isn't on PATH: optional. Loops run on the headless host without it (roundhouse start, run); the Tern host and the Roundhouse block need Tern ${MIN_TERN} or newer.`, next: null, data: { name: "tern", path: null, version: null } }]);
	expect(r.find("tool", /installed copy isn't checked/)).toEqual([]);
});

// Each case breaks one prerequisite on a fresh healthy() project, committed (a dirty main is its own finding). Doctor then
// reports exactly one fail finding, in `area` and matching `text`, with a next step; every other finding is what it was
// (compared without the sha, which the commit changes), apart from the areas the break legitimately rewrites.
const noSha = (f) => ({ area: f.area, status: f.status, text: f.text.replace(/\b[0-9a-f]{12,40}\b/g, "<sha>"), next: f.next });
const broken = {
	"a missing .kata.toml": { area: "kata", text: /\.kata\.toml is missing/, rewrites: ["kata", "docbank"], next: /roundhouse init/, commit: true, break: ({ r }) => rmSync(join(r.dir, ".kata.toml")) }, // docbank: nothing to ask kata about
	"a nameless .kata.toml": { area: "kata", text: /names no \[project\] name/, rewrites: ["kata"], next: /\[project\] name/, commit: true, break: ({ r }) => writeFileSync(join(r.dir, ".kata.toml"), `[project]\n`) },
	"a remote that isn't configured": { area: "publish", text: /origin, which isn't a configured remote/, rewrites: ["publish"], next: /git remote add origin/, break: ({ r }) => r.config.delete("remote.origin.url") },
	"a lock script that isn't executable": { area: "lock", text: /lock .*lock\.sh isn't executable/, rewrites: ["lock"], next: /^chmod \+x /, commit: true, break: ({ r }) => chmodSync(join(r.dir, "lock.sh"), 0o644) },
	"no main branch": { area: "repo", text: /no main branch/, rewrites: ["repo", "config", "main check", "leftovers"], next: /^Rename the trunk: git branch -m other main, then make main the default branch on the remote\.$/, break: ({ r, sha }) => { r.refs.delete("main"); r.refs.set("other", sha); r.checkout().branch = "other"; } }, // git branch -m main other
};

// The closed issues kata lists: [id, work.branch?]. Doctor's one question to kata about them.
const closedIssues = (w, ...issues) => w.override((cmd) => cmd[0] === "kata" && cmd[1] === "list"
	? answer(0, JSON.stringify({ issues: issues.map(([short_id, branch]) => ({ short_id, status: "closed", metadata: branch ? { "work.branch": branch } : {} })) })) : undefined);
const leftovers = (report, kind) => report.findings.filter((f) => f.area === "leftovers" && f.data?.kind === kind);

concurrent("doctor lists the worktrees of closed issues as safe or not to remove, and folders git doesn't know; an open issue's worktree isn't listed", async () => {
	const { w, r } = healthy();
	closedIssues(w, ["aaaa"], ["bbbb"], ["dddd"]);
	const at = (id) => join(r.dir, ".worktrees", id);
	r.worktree(at("aaaa"), null); // detached at main: all of it in main
	r.worktree(at("bbbb"), "roundhouse/bbbb");
	r.commit(at("bbbb")); // a commit main lacks
	r.worktree(at("cccc"), "roundhouse/cccc"); // its issue isn't closed
	mkdirSync(at("dddd")); // a closed issue's folder git has no worktree for
	r.stashes.push("roundhouse: generator aaaa left these on roundhouse/aaaa [run-1]", "roundhouse: generator cccc left these on roundhouse/cccc [run-2]");
	const { code, report, human } = await doctor(w);
	expect(code).toBe(0); // leftovers are unknown, never a fail
	expect(human).toStartWith("Nothing to fix.");
	const wts = leftovers(report, "worktree");
	expect(wts.map((f) => [f.data.issue, f.status, f.data.safe])).toEqual([["aaaa", "unknown", true], ["bbbb", "unknown", false]]);
	expect(wts[0]).toMatchObject({ text: expect.stringContaining("safe to remove"), next: `git worktree remove ${at("aaaa")}\n${CLEANUP_HINT}` });
	expect(wts[1].text).toContain("has commits main lacks");
	expect(wts[1].next).toContain(`git -C ${at("bbbb")} log --oneline main..HEAD`);
	expect(leftovers(report, "folder")).toEqual([expect.objectContaining({ status: "unknown", data: { kind: "folder", path: at("dddd"), issue: "dddd" }, next: expect.stringContaining(`rm -r ${at("dddd")}`) })]);
	expect(leftovers(report, "stash").map((f) => f.data)).toEqual([{ kind: "stash", issue: "aaaa", ref: "stash@{0}" }]); // cccc is open
	expect(human).toContain(`leftovers: ${at("aaaa")} is the worktree of closed issue aaaa: safe to remove`);
	expect(human).not.toContain(at("cccc"));
});

concurrent("doctor lists local and remote roundhouse branches of closed issues, safe to delete or holding commits main lacks, and no open issue's", async () => {
	const { w, r, sha } = healthy();
	closedIssues(w, ["eeee"], ["ffff"], ["hhhh", "tower-slot-rows"]);
	const lacking = "f".repeat(40);
	r.commits.set(lacking, { parent: sha, files: new Map() });
	for (const [name, at] of [["roundhouse/eeee", sha], ["roundhouse/ffff", lacking], ["roundhouse/gggg", lacking], ["tower-slot-rows", sha], ["unrelated", sha]]) r.refs.set(name, at);
	for (const [name, at] of [["roundhouse/eeee", sha], ["roundhouse/ffff", lacking], ["roundhouse/gggg", lacking]]) r.remoteBranch("origin", name, at); // remote-tracking refs: doctor never fetches
	const { code, report, human } = await doctor(w);
	expect(code).toBe(0);
	const branches = leftovers(report, "branch").map((f) => [f.data.remote, f.data.name, f.data.issue, f.data.safe, f.status]);
	expect(branches).toEqual([
		[null, "roundhouse/eeee", "eeee", true, "unknown"], [null, "roundhouse/ffff", "ffff", false, "unknown"], [null, "tower-slot-rows", "hhhh", true, "unknown"],
		["origin", "roundhouse/eeee", "eeee", true, "unknown"], ["origin", "roundhouse/ffff", "ffff", false, "unknown"],
	]);
	const [safe, unsafe, , remoteSafe, remoteUnsafe] = leftovers(report, "branch");
	expect(safe.next).toBe(`git branch -d roundhouse/eeee\n${CLEANUP_HINT}`);
	expect(unsafe).toMatchObject({ text: expect.stringContaining("has commits main lacks"), next: "See them: git log --oneline main..roundhouse/ffff" });
	expect(remoteSafe.next).toBe(`git push origin --delete roundhouse/eeee\n${CLEANUP_REMOTE_HINT}`);
	expect(remoteUnsafe.next).toBe("See them: git log --oneline main..origin/roundhouse/ffff");
	expect(human).not.toContain("gggg"); // its issue is open
});

concurrent("doctor says plainly when nothing of a closed issue is left behind, and that it couldn't tell when kata can't list closed issues", async () => {
	const { w } = healthy();
	closedIssues(w, ["aaaa"]);
	expect((await doctor(w)).find("leftovers", /./)).toEqual([expect.objectContaining({ status: "ok", text: "no worktree, branch or stash of a closed issue is left behind" })]);
	const down = healthy().w; // a world whose kata can't list
	down.override((cmd) => cmd[0] === "kata" && cmd[1] === "list" ? answer(1, "", "kata: no daemon") : undefined);
	const failed = await doctor(down);
	expect(failed.code).toBe(0);
	expect(failed.find("leftovers", /./)).toEqual([expect.objectContaining({ status: "unknown", text: expect.stringContaining("kata: no daemon") })]);
});

// The same against real git, a bare remote and a kata on PATH that lists closed issues: what the fake git of the tests
// above answers is only as good as git's own output.
concurrent("doctor's leftovers on real git: worktrees, folders, local and remote branches of a local bare remote, a stash; nothing changes", async () => {
	const dir = scratchDir("roundhouse-doctor-real-"), repo = join(dir, "repo"), bin = join(dir, "bin"), home = join(dir, "home");
	for (const d of [repo, bin, home]) mkdirSync(d);
	const env = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
	await git(repo, "init", "-q", "-b", "main");
	mkdirSync(join(repo, ".roundhouse"));
	writeFileSync(join(repo, ".roundhouse/config.json"), JSON.stringify({ check: "true" }));
	writeFileSync(join(repo, ".kata.toml"), `[project]\nname = "proj"\n`);
	writeFileSync(join(repo, "f.txt"), "one\n");
	await git(repo, "add", "."); await git(repo, "commit", "-q", "-m", "one");
	appendFileSync(join(repo, ".git/info/exclude"), ".worktrees/\n");
	await git(dir, "init", "-q", "--bare", "remote.git");
	await git(repo, "remote", "add", "origin", join(dir, "remote.git"));
	await git(repo, "push", "-q", "origin", "main");
	for (const [id, extra] of [["eeee", false], ["ffff", true], ["gggg", true]]) { // merged, holding a commit main lacks, and open
		await git(repo, "branch", `roundhouse/${id}`);
		if (extra) { await git(repo, "checkout", "-q", `roundhouse/${id}`); writeFileSync(join(repo, `${id}.txt`), "x\n"); await git(repo, "add", "."); await git(repo, "commit", "-q", "-m", id); await git(repo, "checkout", "-q", "main"); }
		await git(repo, "push", "-q", "origin", `roundhouse/${id}`);
	}
	await git(repo, "worktree", "add", "-q", "--detach", join(repo, ".worktrees/eeee"), "main");
	await git(repo, "worktree", "add", "-q", "--detach", join(repo, ".worktrees/ffff"), "roundhouse/ffff");
	mkdirSync(join(repo, ".worktrees/zzzz"));
	writeFileSync(join(repo, "f.txt"), "two\n");
	await git(repo, "stash", "push", "-q", "-m", "roundhouse: generator eeee left these on roundhouse/eeee [run-1]");
	writeFileSync(join(bin, "closed.json"), JSON.stringify({ issues: ["eeee", "ffff", "zzzz"].map((short_id) => ({ short_id, status: "closed", metadata: {} })) }));
	writeFileSync(join(bin, "kata"), `#!/bin/sh\ncase "$1" in list) cat "${join(bin, "closed.json")}" ;; projects) echo '{"project":{"uid":"u"}}' ;; *) exit 2 ;; esac\n`);
	chmodSync(join(bin, "kata"), 0o755);
	const state = async () => [await git(repo, "for-each-ref"), await git(repo, "worktree", "list", "--porcelain"), await git(repo, "stash", "list"), await git(repo, "status", "--porcelain")].join("\n");
	const before = await state();

	const out = [];
	await main({ argv: ["doctor", "--json"], cwd: repo, env, stdout: (t) => out.push(t), stderr: () => {} });
	const report = JSON.parse(out.join("\n"));
	expect(await state()).toBe(before);
	const found = report.findings.filter((f) => f.area === "leftovers");
	expect(found.every((f) => f.status === "unknown")).toBe(true);
	const top = await git(repo, "rev-parse", "--show-toplevel"), real = (p) => join(top, p);
	expect(found.filter((f) => f.data.kind === "worktree").map((f) => [f.data.issue, f.data.safe])).toEqual([["eeee", true], ["ffff", false]]);
	expect(found.filter((f) => f.data.kind === "folder").map((f) => f.data.path)).toEqual([real(".worktrees/zzzz")]);
	expect(found.filter((f) => f.data.kind === "branch").map((f) => [f.data.remote, f.data.name, f.data.safe]).sort()).toEqual([
		["origin", "roundhouse/eeee", true], ["origin", "roundhouse/ffff", false], [null, "roundhouse/eeee", true], [null, "roundhouse/ffff", false],
	].sort());
	expect(found.filter((f) => f.data.kind === "stash").map((f) => f.data.issue)).toEqual(["eeee"]);
	expect(report.findings.filter((f) => f.status === "fail").map((f) => f.area)).not.toContain("leftovers"); // never a fail, whatever else this bare setup lacks
});
for (const [name, c] of Object.entries(broken)) {
	concurrent(`doctor reports exactly one fail finding with a next step for ${name}, and the rest as before`, async () => {
		const h = healthy();
		const { w, r, state } = h;
		const before = (await doctor(w)).report.findings;
		expect(before.filter((f) => f.status === "fail")).toEqual([]);
		c.break(h);
		if (c.commit) makeChecks(join(state, "checks.json")).record(r.commit(), "ok");
		const { code, report, find } = await doctor(w);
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

concurrent("doctor on a trunk named master says to rename it, never to create main beside it; detached it says <trunk>", async () => {
	const { w, r, sha } = healthy();
	r.refs.delete("main"); r.refs.set("master", sha); r.checkout().branch = "master";
	const { human, report, find } = await doctor(w);
	const [f] = find("repo", /no main branch/);
	expect(f).toMatchObject({ status: "fail", next: "Rename the trunk: git branch -m master main, then make main the default branch on the remote." });
	expect(human).not.toContain("git branch main");
	r.detach();
	expect((await doctor(w)).find("repo", /no main branch/)[0].next).toBe("Rename the trunk: git branch -m <trunk> main, then make main the default branch on the remote.");
	expect(report.findings.filter((x) => x.status === "fail")).toHaveLength(1);
});

concurrent("doctor in a repo with no commits says so with one step, and never claims to be on main", async () => {
	const w = repoWorld({ prefix: "roundhouse-doctor-" });
	const r = w.repo(join(w.base, "repo"), { commit: false });
	const { report, human, find } = await doctor(w, r.dir);
	expect(find("repo", /no commits yet/).filter((f) => f.status === "fail")).toEqual([expect.objectContaining({ text: "this repo has no commits yet: the loop builds from main.", next: "Make a first commit on main." })]);
	expect(find("repo", /on main/)).toEqual([]);
	expect(human.split("\n").filter((l) => !l.startsWith("    next:") && /\bon main\b/.test(l))).toEqual([]);
	expect(report.findings.filter((f) => f.area === "repo" && f.status === "fail")).toHaveLength(1);
});

concurrent("doctor fails outside a git repository, and only there", async () => {
	const { w } = healthy();
	const bare = join(w.base, "not-a-repo");
	mkdirSync(bare);
	const { code, report } = await doctor(w, bare);
	const fails = report.findings.filter((f) => f.status === "fail");
	expect(code).toBe(1);
	expect(fails).toHaveLength(1);
	expect(fails[0]).toMatchObject({ area: "repo", text: expect.stringMatching(/^not inside a git repository/) });
	expect(fails[0].next).toContain("cd into the project's checkout");
});

concurrent("doctor fails when kata projects show fails, and only that", async () => {
	const { w } = healthy();
	w.override((cmd) => cmd[0] === "kata" && cmd[1] === "projects" ? answer(1, "", "projects show failed") : undefined);
	const { code, report } = await doctor(w);
	const fails = report.findings.filter((f) => f.status === "fail");
	expect(code).toBe(1);
	expect(fails).toHaveLength(1);
	expect(fails[0]).toMatchObject({ area: "kata", text: expect.stringMatching(/^kata projects show proj failed: projects show failed/), data: { project: "proj" } });
	expect(fails[0].next).toContain("kata projects list");
});

concurrent("doctor names a kata project .kata.toml binds that this machine's kata lacks, with how to create it, and no raw JSON", async () => {
	const { w } = healthy();
	const notFound = JSON.stringify({ error: { kind: "not_found", message: 'project selector "proj" did not match any project', exit_code: 4 } });
	w.override((cmd) => cmd.join(" ") === "kata projects show proj --json" ? answer(4, "", notFound) : undefined);
	const { code, report, human } = await doctor(w);
	const fails = report.findings.filter((f) => f.status === "fail");
	expect(code).toBe(1);
	expect(fails).toEqual([expect.objectContaining({ area: "kata", text: ".kata.toml names the kata project proj, which this machine's kata doesn't have.", next: "Create it: kata projects create proj, then Set up again.", data: { project: "proj" } })]);
	expect(human).toContain("Create it: kata projects create proj, then Set up again.");
	expect(human).not.toContain("not_found");
	expect(human).not.toContain('"kind"');
});

concurrent("doctor reports an unparseable config once and still shows a worktree's own check; a plain prompt file in HOME isn't git rm'd", async () => {
	const { w, r, sha } = healthy();
	const wt = w.side();
	writeFileSync(join(wt, ".roundhouse/config.json"), JSON.stringify({ check: "other" }));
	writeFileSync(join(r.dir, ".roundhouse/config.json"), `{"check":`);
	const prompt = join(w.home, ".omp/agent/prompts/roundhouse-next.md");
	rmSync(prompt);
	writeFileSync(prompt, "my own prompt");

	const { code, find } = await doctor(w, wt);
	expect(code).toBe(1);
	const config = find("config", /./);
	expect(config.filter((f) => f.status !== "ok")).toEqual([expect.objectContaining({ status: "fail", text: expect.stringContaining(join(r.dir, ".roundhouse/config.json")) })]);
	expect(find("config", /differs/)[0].data).toEqual({ checkout: wt, workingCheck: "other", committedCheck: CHECK });
	const plain = find("links", /roundhouse-next\.md is a file/)[0];
	expect(plain.status).toBe("fail");
	expect(plain.next).not.toContain("git rm");
	expect(find("main check", /passes/)[0].data.sha).toBe(sha);
});

concurrent("doctor fails a config that still has caches or busy with the loop's own message, naming the key, the file and clone", async () => {
	for (const key of ["caches", "busy"]) {
		const { w, r } = healthy();
		writeFileSync(join(r.dir, ".roundhouse/config.json"), JSON.stringify({ check: CHECK, [key]: key === "caches" ? ["node_modules"] : "xcodebuild" }));
		let said = null;
		try { loadConfig(r.dir, w.env); } catch (e) { said = e.message; } // what the loop's startup fails with
		expect(said).toContain(join(r.dir, ".roundhouse/config.json"));
		expect(said).toContain(`${key} is no longer a setting`);
		expect(said).toContain('"clone"');
		const { code, find } = await doctor(w);
		expect(code).toBe(1);
		expect(find("config", /./).filter((f) => f.status === "fail")).toEqual([expect.objectContaining({ text: said })]);
	}
});

concurrent("doctor names the file the loop's config message names, once, and its next step names that file", async () => {
	const { w, r } = healthy();
	const user = userConfigFile(w.env), project = join(r.dir, ".roundhouse/config.json");
	mkdirSync(dirname(user), { recursive: true });
	writeFileSync(user, JSON.stringify({ budjet: {} }));
	const count = (s, x) => s.split(x).length - 1;
	let { code, human, find } = await doctor(w);
	expect(code).toBe(1);
	let [fail] = find("config", /./).filter((f) => f.status === "fail");
	expect(fail.text).toStartWith(`${user}: budjet is not a setting`);
	expect(fail.text).not.toContain(project);
	expect(count(fail.text, user)).toBe(1);
	expect(fail.next).toStartWith(`Fix ${user} (`);
	expect(count(human, project)).toBe(0); // the config finding's only file is the user's
	rmSync(user);
	rmSync(project); // no project file: the loop's message, once, and init as the step
	({ code, find } = await doctor(w));
	expect(code).toBe(1);
	[fail] = find("config", /./).filter((f) => f.status === "fail");
	expect(fail).toMatchObject({ text: `.roundhouse/config.json is missing in ${r.dir}: run roundhouse init`, next: "Run roundhouse init --check '<command>' there." });
});

concurrent("doctor reports the tool's commit only for its own checkout, never that of a repo its folder sits in", async () => {
	const { w } = healthy();
	const dots = w.repo(join(w.base, "dotfiles"));
	const copy = join(dots.dir, "plugins/roundhouse");
	mkdirSync(copy, { recursive: true });
	writeFileSync(join(copy, "package.json"), JSON.stringify({ version: "9.9.9" }));
	const { report } = await doctor(w, undefined, { tool: copy });
	expect(report.findings.find((f) => f.area === "tool" && f.data?.path === copy)).toMatchObject({ text: `roundhouse 9.9.9 at ${copy}`, data: { version: "9.9.9", sha: null } });
});

concurrent("doctor fails when the installed omp has no worktree add, naming it; clone false doesn't need it", async () => {
	const { w, r } = healthy();
	w.ompWorktree = false;
	const { code, find } = await doctor(w);
	expect(code).toBe(1);
	expect(find("tools", /omp worktree add/)[0]).toMatchObject({ status: "fail", text: expect.stringContaining("The installed omp has no `omp worktree add`") });
	writeFileSync(join(r.dir, ".roundhouse/config.json"), JSON.stringify({ check: CHECK, lock: "./lock.sh", model: { generator: "g/model", judge: "j/model" }, clone: false }));
	r.commit();
	const plain = await doctor(w);
	expect(plain.find("tools", /worktree/)).toEqual([]);
	expect(plain.report.findings.filter((f) => f.status === "fail")).toEqual([]);
});

concurrent("doctor fails a prompt link whose target's content differs from the tool's, naming link and target; a byte-identical copy is ok", async () => {
	const { w } = healthy();
	const prompts = join(w.home, ".omp/agent/prompts");
	const old = join(w.base, "old-checkout/prompts");
	mkdirSync(old, { recursive: true });
	const next = join(prompts, "roundhouse-next.md");
	writeFileSync(join(old, "roundhouse-next.md"), "an old prompt");
	rmSync(next);
	symlinkSync(join(old, "roundhouse-next.md"), next);
	const stale = await doctor(w);
	expect(stale.code).toBe(1);
	const bad = stale.find("links", /roundhouse-next\.md/)[0];
	expect(bad).toMatchObject({ status: "fail", data: { thisTool: false } });
	expect(bad.text).toContain(next);
	expect(bad.text).toContain(join(old, "roundhouse-next.md"));
	expect(bad.next).toContain("Run roundhouse init");

	rmSync(next);
	writeFileSync(join(old, "roundhouse-next.md"), readFileSync(join(TOOL_DIR, "omp/prompts/roundhouse-next.md")));
	symlinkSync(join(old, "roundhouse-next.md"), next);
	const copy = await doctor(w);
	expect(copy.find("links", /roundhouse-next\.md/)[0].status).toBe("ok");
});

concurrent("doctor --help documents it; a bad flag exits 2", async () => {
	const w = repoWorld({ prefix: "roundhouse-doctor-" });
	const help = await w.main(main, ["doctor", "--help"]);
	expect(help.code).toBe(0);
	expect(help.out).toContain("usage: roundhouse doctor [--json]");
	const bad = await w.main(main, ["doctor", "--fix"]);
	expect(bad.code).toBe(2);
	expect(bad.err).toContain("usage: roundhouse doctor");
});
