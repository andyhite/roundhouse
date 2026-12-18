import { afterAll, describe, expect, test } from "bun:test";
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import roundhouse from "../../../omp/extensions/roundhouse.ts";
import { parseHandoff } from "../../../src/issues/handoff.ts";
import { GUARDED } from "../../../src/publish/guarded.ts";
import { git } from "../../support/git.js";
import { exitOf, isolatedEnv } from "../../support/loop-fixture.js";
import { identify } from "../../support/identity.js";
import { passRecords } from "../../support/verification-fixture.js";

// The handoff tool (omp/extensions/roundhouse.ts) end to end: the real extension, a real git repo, a fake `kata` on PATH that
// serves `show` from show.json, records every other call, and applies work.status writes to show.json as kata would.
// With failAt n, the nth write fails once (unrecorded), as a kata that went away mid-handoff.
const RUN = "8a1f2c3d-0000-4000-8000-000000000000";
const scratch = [];
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }); });

// change: files committed on the branch after main's tip; loose: untracked files; ignored: files git ignores (info/exclude).
// handoff: the work.handoff kata shows (store replaces it). id: the session's issue; message: the
// branch commit's message (main binds kata project alpha in .kata.toml).
async function fixture({ role, status = role === "generator" ? "building" : "reviewing", closed = false, children = ["c1"], branch = "feat", failAt = 0, change = {}, loose = {}, ignored = {}, handoff, config = "main\n", id = "h1", message = `feat: two\n\nRefs: alpha#${id}` }) {
	const dir = mkdtempSync("/tmp/roundhouse-handoff-");
	scratch.push(dir);
	const repo = join(dir, "repo");
	mkdirSync(join(repo, `.evidence/${id}`), { recursive: true });
	writeFileSync(join(repo, `.evidence/${id}/run.txt`), "ok");
	mkdirSync(join(dir, "bin"));
	const store = (h) => writeFileSync(join(dir, "show.json"), JSON.stringify({
		issue: { uid: `uid-${id}`, short_id: id, owner: role, status: closed ? "closed" : "open", labels: [], metadata: { "work.run": RUN, "intake.done": "done", ...(status && { "work.status": status }), ...(branch && { "work.branch": branch }), ...(h && { "work.handoff": h }) } },
		labels: [],
		children: children.map((short_id) => ({ short_id, status: "open", labels: ["acceptance"] })),
		comments: [],
	}));
	store(handoff);
	if (failAt) writeFileSync(join(dir, "fail-at"), String(failAt));
	// a `fail-show` file makes the next `show` fail once, as a kata that couldn't be read
	writeFileSync(join(dir, "bin/kata"), `#!/bin/sh
d="${dir}"
if [ "$1" = show ]; then
	if [ -e "$d/fail-show" ]; then rm "$d/fail-show"; echo down >&2; exit 1; fi
	exec cat "$d/show.json"
fi
n=$(($(cat "$d/kata.log" 2>/dev/null | wc -l) + 1))
if [ -e "$d/fail-at" ] && [ "$n" = "$(cat "$d/fail-at")" ]; then rm "$d/fail-at"; echo "kata: daemon unavailable" >&2; exit 1; fi
printf '%s\\n' "$*" >> "$d/kata.log"
if [ "$1 $2" != "meta set" ]; then exit 0; fi
# a meta set as kata applies it, made by the bun running this test: nothing on the host's PATH (no jq)
exec ${JSON.stringify(process.execPath)} -e 'const fs = require("fs"); const a = process.argv, k = a.findIndex((x) => x.endsWith("/show.json")); const [f, , , , key, ...rest] = a.slice(k); const s = JSON.parse(fs.readFileSync(f, "utf8")); const m = s.issue.metadata; const i = rest.indexOf("--if-value"); if (i >= 0 && m[key] !== rest[i + 1]) { console.error("conflict"); process.exit(5); } if (key === "work.status" || key === "work.status_before") m[key] = rest.filter((x) => x !== "--")[0]; fs.writeFileSync(f, JSON.stringify(s));' "$d/show.json" "$@"
`);
	chmodSync(join(dir, "bin/kata"), 0o755);
	await git(repo, "init", "-q", "-b", "feat");
	writeFileSync(join(repo, "AGENTS.md"), "main\n");
	mkdirSync(join(repo, ".roundhouse"), { recursive: true });
	writeFileSync(join(repo, ".roundhouse/config.json"), config);
	writeFileSync(join(repo, ".kata.toml"), 'version = 1\n\n[project]\nname = "alpha"\n');
	const stateHome = join(dir, "state");
	const state = identify(repo, { XDG_STATE_HOME: stateHome }); // writes .roundhouse/.gitignore, so state.json is never staged
	await git(repo, "add", "AGENTS.md", ".roundhouse/config.json", ".roundhouse/.gitignore", ".kata.toml");
	await git(repo, "commit", "-q", "-m", "one");
	const head = await git(repo, "rev-parse", "HEAD");
	await git(repo, "branch", "main", head);
	const put = (files) => { for (const [f, text] of Object.entries(files)) { mkdirSync(dirname(join(repo, f)), { recursive: true }); writeFileSync(join(repo, f), text); } };
	put(change);
	if (Object.keys(change).length) await git(repo, "add", "--", ...Object.keys(change));
	await git(repo, "commit", "-q", "--allow-empty", "-m", message);
	appendFileSync(join(repo, ".git/info/exclude"), [".evidence", ...Object.keys(ignored)].map((p) => `${p}\n`).join(""));
	put({ ...loose, ...ignored });
	const tip = await git(repo, "rev-parse", "HEAD");

	// the extension reads its role and issue when it loads; none of a real session's files (ROUNDHOUSE_STATE, _INBOX, …)
	const saved = { ...process.env };
	for (const k of Object.keys(process.env)) if (/^(ROUNDHOUSE_|KATA_)/.test(k)) delete process.env[k];
	Object.assign(process.env, { ROUNDHOUSE_MANAGED: "1", KATA_AUTHOR: role, ROUNDHOUSE_SESSION: `${id}-${RUN}` });
	const tools = [];
	const chain = new Proxy(() => chain, { get: (_t, k) => (k === "then" ? undefined : chain) }); // a schema builder: any chain
	const exec = async (cmd, args, { cwd }) => {
		const p = Bun.spawn([cmd, ...args], { cwd, env: isolatedEnv({ PATH: `${join(dir, "bin")}:${process.env.PATH}` }), stdout: "pipe", stderr: "pipe" });
		const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), exitOf(p)]);
		return { code, stdout, stderr };
	};
	const handlers = {};
	roundhouse({ zod: chain, on: (name, fn) => (handlers[name] ??= []).push(fn), exec, registerTool: (t) => tools.push(t) });
	for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
	Object.assign(process.env, saved, { XDG_STATE_HOME: stateHome }); // the extension finds the project state dir through it

	const calls = () => { try { return readFileSync(join(dir, "kata.log"), "utf8").trim().split("\n"); } catch { return []; } };
	const statusNow = () => JSON.parse(readFileSync(join(dir, "show.json"), "utf8")).issue.metadata["work.status"];
	const run = (input, ctx = {}) => tools.find((t) => t.name === "handoff").execute("call", { acceptance: ["c1"], evidence: ["bun test"], blocker: null, message: "done", ...input }, undefined, undefined, { cwd: repo, ...ctx });
	// the guard's own handler: it registers first (ROUNDHOUSE_OMP's session_start writer reads the env when it fires)
	const fire = (name) => handlers[name][0]({}, { cwd: repo });
	const failShow = () => writeFileSync(join(dir, "fail-show"), "");
	const bash = (command, cwd = repo) => handlers.tool_call[0]({ toolName: "bash", input: { command } }, { cwd });
	// what show.json holds now, and a change to its issue's metadata (as another writer's)
	const shown = () => JSON.parse(readFileSync(join(dir, "show.json"), "utf8"));
	const setMeta = (m) => { const s = shown(); Object.assign(s.issue.metadata, m); writeFileSync(join(dir, "show.json"), JSON.stringify(s)); };
	return { run, calls, statusNow, head, tip, repo, state, fire, failShow, store, bash, shown, setMeta, git: (...args) => git(repo, ...args) };
}

describe("the handoff tool", () => {
	test("a generator's valid call writes the handoff, attention and the status move, in that order", async () => {
		const fx = await fixture({ role: "generator" });
		await fx.run({ commit: fx.tip, evidence: ["bun test", ".evidence/h1/run.txt"] });
		const [handoff, ...rest] = fx.calls();
		expect(parseHandoff(JSON.parse(handoff.match(/work\.handoff (.*) --json-value$/)[1]))).toEqual({ commit: fx.tip, acceptance: ["c1"], evidence: ["bun test", ".evidence/h1/run.txt"], blocker: null });
		expect(rest).toEqual(["meta set h1 work.attention ok", "meta set h1 work.attention_msg -- done", "meta set h1 work.status review --if-value building", "meta set h1 work.status_by -- generator"]);
		expect(fx.statusNow()).toBe("review");
	});

	test("it refuses a commit that isn't the branch head, a missing evidence path or a foreign acceptance id, and writes nothing", async () => {
		const fx = await fixture({ role: "generator" });
		await expect(fx.run({ commit: fx.head })).rejects.toThrow(/not the head of work\.branch feat/);
		await expect(fx.run({ commit: "f".repeat(40) })).rejects.toThrow(/not a commit/);
		await expect(fx.run({ commit: fx.tip, evidence: [".evidence/h1/gone.png"] })).rejects.toThrow(/gone\.png does not exist/);
		await expect(fx.run({ commit: fx.tip, acceptance: ["zzzz"] })).rejects.toThrow(/zzzz is not a child of h1/);
		expect(fx.calls()).toEqual([]);
	});

	test("it refuses claimed acceptance without evidence and a blank message, and writes nothing", async () => {
		const fx = await fixture({ role: "generator" });
		await expect(fx.run({ commit: fx.tip, evidence: [] })).rejects.toThrow(/evidence is empty/);
		await expect(fx.run({ commit: fx.tip, message: " " })).rejects.toThrow(/message is empty/);
		expect(fx.calls()).toEqual([]);
	});

	test("a failing evaluator sends the issue back to rejected, its cause review unless it names one; a blocker marks it stuck", async () => {
		const fx = await fixture({ role: "evaluator" });
		await expect(fx.run({ commit: fx.tip })).rejects.toThrow(/verdict must be pass or fail/);
		expect(fx.calls()).toEqual([]);
		await fx.run({ commit: fx.tip, verdict: "fail", blocker: "criterion c1 fails" });
		expect(fx.calls().slice(1)).toEqual(["meta set h1 work.attention stuck", "meta set h1 work.attention_msg -- done", "meta set h1 work.status rejected --if-value reviewing", "meta set h1 work.status_by -- evaluator", "meta set h1 work.status_reason -- review"]);
		expect(fx.statusNow()).toBe("rejected");
	});

	test("an evaluator's pass on an issue with verification records is refused, writing nothing, unless they cover this candidate; then the manifest is written first", async () => {
		const fx = await fixture({ role: "evaluator", children: [] });
		// the findings an evaluator recorded (no manifest yet): a pass of the earlier commit
		const findings = (candidate) => ({ "roundhouse.findings": passRecords(fx.shown(), { candidate, attempt: RUN }).issue["roundhouse.findings"] });
		fx.setMeta(findings(fx.head));
		await expect(fx.run({ commit: fx.tip, acceptance: [], verdict: "pass" })).rejects.toThrow(/issue h1's round 1 can't support a pass: it reviewed [0-9a-f]{12}, not the candidate/);
		expect(fx.calls()).toEqual([]);
		fx.setMeta(findings(fx.tip));
		await fx.run({ commit: fx.tip, acceptance: [], verdict: "pass" });
		expect(fx.calls()[0]).toStartWith(`meta set h1 work.verification {"version":1,"issue":"uid-h1","issueId":"h1","candidate":"${fx.tip}"`);
		expect(fx.statusNow()).toBe("approved");
	});

	// r83s: sessions pass the word for "no blocker"; it must not make finished work stuck
	test("a blocker that is empty or a word for nothing is stored as null and attention stays ok", async () => {
		const fx = await fixture({ role: "generator" });
		for (const blocker of ["null", "None", " ", "n/a", ""]) {
			await fx.run({ commit: fx.tip, blocker });
		}
		const log = fx.calls();
		const handoffs = log.filter((l) => l.includes("work.handoff"));
		expect(handoffs).toHaveLength(5);
		for (const h of handoffs) expect(JSON.parse(h.match(/work\.handoff (.*) --json-value$/)[1]).blocker).toBeNull();
		expect(log.filter((l) => l.includes("work.attention ")).every((l) => l === "meta set h1 work.attention ok")).toBe(true);
	});

	test("a real blocker is kept and makes attention stuck; stuck without a blocker is refused, nothing written", async () => {
		const fx = await fixture({ role: "generator" });
		await expect(fx.run({ commit: fx.tip, attention: "stuck", blocker: null })).rejects.toThrow(/stuck needs a `blocker`/);
		await expect(fx.run({ commit: fx.tip, attention: "stuck", blocker: "none" })).rejects.toThrow(/stuck needs a `blocker`/);
		expect(fx.calls()).toEqual([]);
		await fx.run({ commit: fx.tip, blocker: "main's check fails on an unrelated test" });
		const log = fx.calls();
		expect(JSON.parse(log[0].match(/work\.handoff (.*) --json-value$/)[1]).blocker).toBe("main's check fails on an unrelated test");
		expect(log).toContain("meta set h1 work.attention stuck");
	});

	// wqh7: the one shape of a question left for a person
	const question = { decision: "Call the command sync or pull?", options: [{ answer: "sync", consequence: "matches the docs" }, { answer: "pull", consequence: "matches git" }], recommended: "sync", why: "the README says sync" };
	test("a question is stored as work.question, posted as a comment and blocks the issue, returning to review; attention needs-human", async () => {
		const fx = await fixture({ role: "generator" });
		await fx.run({ commit: fx.tip, question });
		const log = fx.calls().join("\n");
		expect(log).toContain("meta set h1 work.attention needs-human");
		const stored = JSON.parse(log.match(/meta set h1 work\.question (.*) --json-value/)[1]);
		expect(stored).toMatchObject({ ...question, context: null, by: "generator" });
		expect(Date.parse(stored.at)).toBeGreaterThan(0);
		expect(log).toContain("comment h1 -m Decision: Call the command sync or pull?\n\n1. sync: matches the docs\n2. pull: matches git\n\nRecommended: sync. the README says sync");
		expect(log.split("\n").slice(-4)).toEqual(["meta set h1 work.status blocked --if-value building", "meta set h1 work.status_by -- generator", "meta set h1 work.status_before -- review", "meta set h1 work.status_reason -- question"]);
		expect(fx.statusNow()).toBe("blocked");
	});

	test("an evaluator's question blocks the issue, returning to where its verdict sends it", async () => {
		const fx = await fixture({ role: "evaluator" });
		await fx.run({ commit: fx.tip, verdict: "pass", question });
		expect(fx.calls().slice(-4)).toEqual(["meta set h1 work.status blocked --if-value reviewing", "meta set h1 work.status_by -- evaluator", "meta set h1 work.status_before -- approved", "meta set h1 work.status_reason -- question"]);
		const fail = await fixture({ role: "evaluator" });
		await fail.run({ commit: fail.tip, verdict: "fail", cause: "verification", question });
		expect(fail.calls().slice(-3)).toEqual(["meta set h1 work.status_before -- rejected", "meta set h1 work.status_reason -- question", "meta set h1 work.status_before_reason -- verification"]);
	});

	test("an issue already blocked while the session ran: only where it returns to changes, no move", async () => {
		const fx = await fixture({ role: "generator", status: "blocked" });
		await fx.run({ commit: fx.tip });
		expect(fx.calls().slice(3)).toEqual(["meta set h1 work.status_before -- review"]);
		expect(fx.statusNow()).toBe("blocked");
	});

	test("needs-human without a question, a question out of shape, or a question with another attention is refused, and nothing is written", async () => {
		const fx = await fixture({ role: "evaluator" });
		await expect(fx.run({ commit: fx.tip, verdict: "fail", attention: "needs-human" })).rejects.toThrow(/needs-human needs a `question`/);
		await expect(fx.run({ commit: fx.tip, verdict: "fail", question: { ...question, options: question.options.slice(0, 1) } })).rejects.toThrow(/2 to 4 options/);
		await expect(fx.run({ commit: fx.tip, verdict: "fail", question: { ...question, recommended: "fetch" } })).rejects.toThrow(/recommended must be one option's answer/);
		await expect(fx.run({ commit: fx.tip, verdict: "fail", question: { ...question, decision: "two\nlines" } })).rejects.toThrow(/decision must be one sentence/);
		await expect(fx.run({ commit: fx.tip, verdict: "fail", question, attention: "stuck" })).rejects.toThrow(/attention must be needs-human/);
		expect(fx.calls()).toEqual([]);
	});

	test("a passing evaluator writes the handoff, attention and the move to approved", async () => {
		const fx = await fixture({ role: "evaluator" });
		await fx.run({ commit: fx.tip, verdict: "pass" });
		const [handoff, ...rest] = fx.calls();
		expect(parseHandoff(JSON.parse(handoff.match(/work\.handoff (.*) --json-value$/)[1]))).toEqual({ commit: fx.tip, acceptance: ["c1"], evidence: ["bun test"], blocker: null });
		expect(rest).toEqual(["meta set h1 work.attention ok", "meta set h1 work.attention_msg -- done", "meta set h1 work.status approved --if-value reviewing", "meta set h1 work.status_by -- evaluator"]);
		expect(fx.statusNow()).toBe("approved");
	});

	test("an issue the session doesn't hold is refused, and nothing is written; a closed one gets no status writes", async () => {
		const fx = await fixture({ role: "generator", status: "ready" });
		await expect(fx.run({ commit: fx.tip })).rejects.toThrow(/work\.status is ready, not building/);
		const ev = await fixture({ role: "evaluator", status: "building" });
		await expect(ev.run({ commit: ev.tip, verdict: "pass" })).rejects.toThrow(/work\.status is building, not reviewing/);
		expect([fx.calls(), ev.calls()]).toEqual([[], []]);
		const closed = await fixture({ role: "evaluator", closed: true });
		await closed.run({ commit: closed.tip, verdict: "pass" });
		expect(closed.calls().map((c) => c.split(" ").slice(0, 4).join(" "))).toEqual(["meta set h1 work.handoff", "meta set h1 work.attention", "meta set h1 work.attention_msg"]);
	});

	test("a subagent is refused, and nothing is written", async () => {
		const fx = await fixture({ role: "generator" });
		await expect(fx.run({ commit: fx.tip }, { agent: { kind: "sub" } })).rejects.toThrow(/for the main session, not a subagent/);
		expect(fx.calls()).toEqual([]);
	});

	test("an unset work.branch is refused, and nothing is written", async () => {
		const fx = await fixture({ role: "generator", branch: null });
		await expect(fx.run({ commit: fx.tip })).rejects.toThrow(/work\.branch is not set/);
		expect(fx.calls()).toEqual([]);
	});

	test("kata failing partway through the writes says how far it got; the retry finishes the move", async () => {
		const fx = await fixture({ role: "generator", failAt: 3 });
		await expect(fx.run({ commit: fx.tip })).rejects.toThrow(/kata meta set failed after 2 of 5 writes: kata: daemon unavailable\. Fix that and call handoff again\./);
		expect(fx.calls().map((c) => c.split(" ").slice(0, 4).join(" "))).toEqual(["meta set h1 work.handoff", "meta set h1 work.attention"]);
		await fx.run({ commit: fx.tip });
		expect(fx.calls().slice(2).map((c) => c.split(" ").slice(0, 4).join(" "))).toEqual(["meta set h1 work.handoff", "meta set h1 work.attention", "meta set h1 work.attention_msg", "meta set h1 work.status", "meta set h1 work.status_by"]);
		expect(fx.statusNow()).toBe("review");
	});

	test("a generator whose branch changes a file the evaluator loads or trusts is refused, naming it; the issue is left as it was", async () => {
		const cases = [
			{ change: { "AGENTS.md": "mine\n" } },
			{ change: { ".roundhouse/config.json": "{}\n" } },
			{ change: { ".omp/extensions/x.js": "x" } },
			{ loose: { ".omp/commands/y.md": "y" } },
			{ ignored: { ".omp/extensions/z.js": "z" } },
			{ change: { "CLAUDE.md": "mine\n" } },
			{ change: { ".claude/skills/x/SKILL.md": "x\n" } },
			{ change: { ".mcp.json": "{}\n" } },
			{ change: { ".OMP/extensions/x.js": "x" } },
			{ loose: { ".Agents/AGENTS.md": "y" } },
		];
		for (const opts of cases) {
			const fx = await fixture({ role: "generator", ...opts });
			const file = Object.keys({ ...opts.change, ...opts.loose, ...opts.ignored })[0];
			await expect(fx.run({ commit: fx.tip })).rejects.toThrow(new RegExp(`changes ${file.replace(/\./g, "\\.")}: .*git checkout main.*propose the change instead: .*\`proposal\``));
			expect(fx.calls()).toEqual([]);
			expect(fx.statusNow()).toBe("building");
		}
	});

	test("a path added to the guarded list is refused by the tool too", async () => {
		GUARDED.push("docs/RULES.md");
		try {
			const fx = await fixture({ role: "generator", change: { "docs/RULES.md": "mine\n" } });
			await expect(fx.run({ commit: fx.tip })).rejects.toThrow(/changes docs\/RULES\.md/);
		} finally { GUARDED.pop(); }
	});

	test("an evaluator's handoff is not checked for those files (a generator may leave them)", async () => {
		const ev = await fixture({ role: "evaluator", change: { "AGENTS.md": "resolved\n" }, loose: { ".omp/x.js": "x" } });
		await ev.run({ commit: ev.tip, verdict: "pass" });
		expect(ev.calls()[0]).toContain("work.handoff");
	});

	// A patch as a session makes one: edit in place, `git diff` it, restore the files.
	const propose = async (fx, files, name = "p.patch") => {
		for (const [f, text] of Object.entries(files)) { mkdirSync(dirname(join(fx.repo, f)), { recursive: true }); writeFileSync(join(fx.repo, f), text); }
		await git(fx.repo, "add", "-N", "--", ...Object.keys(files));
		const patch = await git(fx.repo, "diff", "--", ...Object.keys(files));
		await git(fx.repo, "reset", "-q", "--", ...Object.keys(files));
		await git(fx.repo, "checkout", "--", ...Object.keys(files).filter((f) => f === "AGENTS.md" || f === ".roundhouse/config.json"));
		for (const f of Object.keys(files)) if (f !== "AGENTS.md" && f !== ".roundhouse/config.json") rmSync(join(fx.repo, f));
		const path = join(fx.repo, ".evidence/h1", name);
		writeFileSync(path, `${patch}\n`);
		return path;
	};
	const saved = (fx) => { try { return JSON.parse(readFileSync(join(fx.state, "proposals/h1.json"), "utf8")); } catch { return null; } };

	test("a generator's handoff carries a proposed change to the guarded files, saved under .git/roundhouse for the issue; the branch changes none of them", async () => {
		const fx = await fixture({ role: "generator", change: { "src/a.js": "a\n" } });
		const path = await propose(fx, { "AGENTS.md": "main\nnew line\n", ".omp/commands/c.md": "c\n" });
		const r = await fx.run({ commit: fx.tip, proposal: path });
		expect(r.content[0].text).toContain("Saved the proposal (.omp/commands/c.md, AGENTS.md) for the human: roundhouse approve h1.");
		expect(fx.calls()[0]).toContain("work.handoff");
		expect(saved(fx)).toMatchObject({ id: "h1", branch: "feat", commit: fx.tip, by: "generator", files: [".omp/commands/c.md", "AGENTS.md"] });
		expect(saved(fx).patch).toContain("+new line");
		expect(await git(fx.repo, "diff", "--name-only", "main...feat")).toBe("src/a.js");
		expect(await git(fx.repo, "status", "--porcelain", "--", ...GUARDED)).toBe("");
	});

	test("a proposal touching any other path, one git can't read or one that doesn't apply is refused; nothing is written or saved", async () => {
		const fx = await fixture({ role: "generator" });
		const other = await propose(fx, { "AGENTS.md": "main\nmore\n", "src/b.js": "b\n" }, "other.patch");
		await expect(fx.run({ commit: fx.tip, proposal: other })).rejects.toThrow(/proposal .*other\.patch changes src\/b\.js: a proposal may change only the guarded files/);
		writeFileSync(join(fx.repo, ".evidence/h1/junk.patch"), "not a patch\n");
		await expect(fx.run({ commit: fx.tip, proposal: ".evidence/h1/junk.patch" })).rejects.toThrow(/proposal \.evidence\/h1\/junk\.patch: git apply can't apply it/);
		writeFileSync(join(fx.repo, ".evidence/h1/stale.patch"), "diff --git a/AGENTS.md b/AGENTS.md\n--- a/AGENTS.md\n+++ b/AGENTS.md\n@@ -1 +1 @@\n-something else\n+x\n");
		await expect(fx.run({ commit: fx.tip, proposal: ".evidence/h1/stale.patch" })).rejects.toThrow(/git apply can't apply it to this branch's copies: .*AGENTS\.md/s);
		await expect(fx.run({ commit: fx.tip, proposal: ".evidence/h1/none.patch" })).rejects.toThrow(/none\.patch: can't read it \(ENOENT\)/);
		expect(fx.calls()).toEqual([]);
		expect(saved(fx)).toBeNull();
		expect(fx.statusNow()).toBe("building");
	});

	test("a proposal that changes the ignored identity .roundhouse/state.json is refused, though a worktree that only carries it hands off fine", async () => {
		const fx = await fixture({ role: "generator" });
		const id = readFileSync(join(fx.repo, ".roundhouse/state.json"), "utf8").trimEnd();
		writeFileSync(join(fx.repo, ".evidence/h1/id.patch"), `diff --git a/.roundhouse/state.json b/.roundhouse/state.json\n--- a/.roundhouse/state.json\n+++ b/.roundhouse/state.json\n@@ -1 +1 @@\n-${id}\n\\ No newline at end of file\n+{}\n\\ No newline at end of file\n`);
		await expect(fx.run({ commit: fx.tip, proposal: ".evidence/h1/id.patch" })).rejects.toThrow(/\.roundhouse\/state\.json, the checkout's identity/);
		expect(saved(fx)).toBeNull();
		await fx.run({ commit: fx.tip });
		expect(fx.statusNow()).toBe("review");
	});

	// fqzn: every commit a generator hands off is a Conventional Commit with its issue in a Refs trailer
	const age = "feat(block): show the queue's age";
	test("a generator's branch whose commit is a conventional subject with the Refs trailer for its issue is accepted", async () => {
		const fx = await fixture({ role: "generator", id: "ab12", children: [], message: `${age}\n\nRefs: alpha#ab12` });
		await fx.run({ commit: fx.tip, acceptance: [] });
		expect(fx.calls()[0]).toContain("meta set ab12 work.handoff");
	});

	test("a commit outside the shape is refused, naming it with the shape and how to reword it; reworded, the same handoff is accepted", async () => {
		const cases = [
			["alpha#ab12: show the queue's age\n\nRefs: alpha#ab12", /the subject isn't `<type>\[\(<scope>\)\]\[!\]: <description>`.*; the subject names the issue \(ab12\)/],
			["feat: Show the queue's age.\n\nRefs: alpha#ab12", /the description starts with a capital or a space; the description ends with a period/],
			[age, /no `Refs: alpha#ab12` trailer$/m],
			[`${age}\n\nRefs: alpha#zz99`, /no `Refs: alpha#ab12` trailer \(it has Refs: alpha#zz99\)/],
			[`feat(block): ${"x".repeat(80 - "feat(block): ".length)}\n\nRefs: alpha#ab12`, /the subject is 80 characters, over 72/],
		];
		for (const [message, why] of cases) {
			const fx = await fixture({ role: "generator", id: "ab12", children: [], message });
			const subject = message.split("\n")[0], sha = fx.tip.slice(0, 7);
			const err = await fx.run({ commit: fx.tip, acceptance: [] }).then(() => null, (e) => e.message);
			expect(err).toContain(`${sha} ${subject}: `);
			expect(err).toMatch(why);
			expect(err).toContain("Every commit message is `<type>[(<scope>)][!]: <description>`");
			expect(err).toContain("`git rebase -i main`, or `git commit --amend`");
			expect(fx.calls()).toEqual([]);
			expect(fx.statusNow()).toBe("building");
			await fx.git("commit", "-q", "--amend", "--allow-empty", "-m", `${age}\n\nRefs: alpha#ab12`);
			await fx.run({ commit: await fx.git("rev-parse", "HEAD"), acceptance: [] });
			expect(fx.statusNow()).toBe("review");
		}
	});

	test("a breaking change needs its BREAKING CHANGE paragraph; a commit serving several issues may name each", async () => {
		const fx = await fixture({ role: "generator", id: "ab12", children: [], message: `feat(merge)!: drop --force\n\nRefs: alpha#ab12` });
		await expect(fx.run({ commit: fx.tip, acceptance: [] })).rejects.toThrow(/`!` needs a `BREAKING CHANGE: <what breaks>` paragraph/);
		await fx.git("commit", "-q", "--amend", "--allow-empty", "-m", "feat(merge)!: drop --force\n\nBREAKING CHANGE: merge no longer takes --force.\n\nRefs: alpha#cd34\nRefs: alpha#ab12");
		await fx.run({ commit: await fx.git("rev-parse", "HEAD"), acceptance: [] });
		expect(fx.calls()[0]).toContain("work.handoff");
	});

	test("an evaluator's handoff doesn't check the commits: it publishes what the generator handed off", async () => {
		const fx = await fixture({ role: "evaluator", message: "WIP." });
		await fx.run({ commit: fx.tip, verdict: "fail" });
		expect(fx.calls()[0]).toContain("work.handoff");
	});
});

describe("the bash guard's check", () => {
	const check = "bun test/check.js --all";
	test("main's committed check is refused as typed from the root or a subdirectory, whatever the branch's copy says; the branch's own command is not", async () => {
		const fx = await fixture({ role: "generator", config: `${JSON.stringify({ check })}\n`, change: { ".roundhouse/config.json": `${JSON.stringify({ check: "make ci" })}\n`, "src/deep/a.js": "a\n" } });
		for (const cwd of [fx.repo, join(fx.repo, "src/deep")]) {
			expect((await fx.bash(check, cwd))?.block).toBe(true);
			expect((await fx.bash(check, cwd)).reason).toContain(`the full check (\`${check}\`)`);
			expect(await fx.bash("make ci", cwd)).toBeUndefined();
		}
	});

	// 4wkj: main's copy unreadable falls back to the last one read, then to HEAD's, then to no check
	const unreadable = async (fx) => { await fx.git("branch", "-m", "main", "gone"); };
	test("after one successful read, with git then failing, the check is still refused", async () => {
		const fx = await fixture({ role: "generator", config: `${JSON.stringify({ check })}\n`, change: { ".roundhouse/config.json": "{}\n" } }); // HEAD's copy names no check: only the earlier read can refuse
		expect((await fx.bash(check))?.block).toBe(true);
		await unreadable(fx);
		expect((await fx.bash(check)).reason).toContain(`the full check (\`${check}\`)`);
	});

	test("with main's copy unreadable from the first call, the copy at HEAD is used", async () => {
		const fx = await fixture({ role: "generator", config: "{torn", change: { ".roundhouse/config.json": `${JSON.stringify({ check })}\n` } });
		expect((await fx.bash(check))?.block).toBe(true);
	});

	test("with both unreadable, the typed check runs and a generator's roundhouse merge is still refused", async () => {
		const fx = await fixture({ role: "generator", config: "{torn", change: { ".roundhouse/config.json": "{torn" } });
		expect(await fx.bash(check)).toBeUndefined();
		expect((await fx.bash("roundhouse merge feat --verified abc"))?.block).toBe(true);
	});
});

describe("the session guard", () => {
	const earlier = (commit) => ({ commit, acceptance: ["c1"], evidence: ["bun test"], blocker: null });

	test("a session whose start couldn't read kata isn't ended by an earlier session's handoff", async () => {
		const fx = await fixture({ role: "generator", handoff: earlier("a".repeat(40)) });
		fx.failShow();
		await fx.fire("session_start");
		expect(await fx.fire("session_stop")).toMatchObject({ decision: "block", reason: expect.stringContaining("didn't record") });
	});

	test("a handoff identical to the previous one ends the session once the handoff tool succeeded", async () => {
		const fx = await fixture({ role: "generator" });
		fx.store(earlier(fx.tip));
		await fx.fire("session_start");
		expect(await fx.fire("session_stop")).toMatchObject({ decision: "block" }); // not yet: that one is the last session's
		await fx.run({ commit: fx.tip }); // writes the same commit, acceptance, evidence and blocker again
		expect(await fx.fire("session_stop")).toBeUndefined();
	});
});

test("the CLI records the same generator handoff, but never on a replacement claim", async () => {
	const fx = await fixture({ role: "generator" });
	const dir = dirname(fx.repo), runs = join(fx.state, "runs");
	mkdirSync(runs, { recursive: true });
	const record = { id: "h1", state: "running", role: "generator", wt: fx.repo };
	const handoff = async (token) => {
		writeFileSync(join(runs, `${token}.json`), JSON.stringify({ ...record, token, runId: token }));
		const p = Bun.spawn([resolve(import.meta.dir, "../../../bin/roundhouse"), "handoff", token, "--json"], {
			cwd: fx.repo, env: isolatedEnv({ PATH: `${join(dir, "bin")}:${process.env.PATH}`, XDG_STATE_HOME: join(dir, "state") }),
			stdin: new Blob([JSON.stringify({ commit: fx.tip, acceptance: ["c1"], evidence: [".evidence/h1/run.txt"], message: "ready", blocker: null })]), stdout: "pipe", stderr: "pipe",
		});
		return Promise.all([exitOf(p), new Response(p.stdout).text(), new Response(p.stderr).text()]);
	};
	const [failed, , why] = await handoff(crypto.randomUUID());
	expect(failed).toBe(1);
	expect(why).toContain("no longer holds");
	expect(fx.calls()).toEqual([]);
	const [code, out, err] = await handoff(RUN);
	expect(err).toBe("");
	expect(code).toBe(0);
	expect(JSON.parse(out).text).toContain("Recorded the handoff on h1");
	expect(fx.statusNow()).toBe("review");
});
