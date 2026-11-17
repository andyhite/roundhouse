import { afterAll, describe, expect, test } from "bun:test";
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import oneShot from "../omp/one-shot.js";
import { GUARDED, parseHandoff } from "../src/core.js";
import { isolatedEnv } from "./loop-fixture.js";

// The handoff tool (omp/one-shot.js) end to end: the real extension, a real git repo, a fake `kata` on PATH that
// serves `show` from show.json, records every other call, and applies label changes to show.json as kata would.
// With failAt n, the nth write fails once (unrecorded), as a kata that went away mid-handoff.
const scratch = [];
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }); });

// change: files committed on the branch after main's tip; loose: untracked files; ignored: files git ignores (info/exclude).
function fixture({ role, labels = [], children = ["c1"], branch = "feat", failAt = 0, change = {}, loose = {}, ignored = {} }) {
	const dir = mkdtempSync("/tmp/roundhouse-handoff-");
	scratch.push(dir);
	const repo = join(dir, "repo");
	mkdirSync(join(repo, ".evidence/h1"), { recursive: true });
	writeFileSync(join(repo, ".evidence/h1/run.txt"), "ok");
	mkdirSync(join(dir, "bin"));
	writeFileSync(join(dir, "show.json"), JSON.stringify({
		issue: { status: "open", metadata: branch ? { "work.branch": branch } : {} },
		labels: ["generating", ...labels].map((label) => ({ label })),
		children: children.map((short_id) => ({ short_id, status: "open" })),
		comments: [],
	}));
	if (failAt) writeFileSync(join(dir, "fail-at"), String(failAt));
	writeFileSync(join(dir, "bin/kata"), `#!/bin/sh
d="${dir}"
[ "$1" = show ] && exec cat "$d/show.json"
n=$(($(cat "$d/kata.log" 2>/dev/null | wc -l) + 1))
if [ -e "$d/fail-at" ] && [ "$n" = "$(cat "$d/fail-at")" ]; then rm "$d/fail-at"; echo "kata: daemon unavailable" >&2; exit 1; fi
printf '%s\\n' "$*" >> "$d/kata.log"
case "$1 $2" in
"label add") f='.labels += [{label: $l}]' ;;
"label rm") f='.labels |= map(select(.label != $l))' ;;
*) exit 0 ;;
esac
jq --arg l "$4" "$f" "$d/show.json" > "$d/show.tmp" && mv "$d/show.tmp" "$d/show.json"
`);
	chmodSync(join(dir, "bin/kata"), 0o755);
	const git = (...a) => Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: repo }).stdout.toString().trim();
	git("init", "-q", "-b", "feat");
	for (const f of ["AGENTS.md", ".roundhouse.json"]) writeFileSync(join(repo, f), "main\n");
	git("add", "AGENTS.md", ".roundhouse.json");
	git("commit", "-q", "-m", "one");
	const head = git("rev-parse", "HEAD");
	git("branch", "main", head);
	const put = (files) => { for (const [f, text] of Object.entries(files)) { mkdirSync(dirname(join(repo, f)), { recursive: true }); writeFileSync(join(repo, f), text); } };
	put(change);
	if (Object.keys(change).length) git("add", "--", ...Object.keys(change));
	git("commit", "-q", "--allow-empty", "-m", "two");
	// the kata link the loop makes under .omp is always there, excluded from git
	appendFileSync(join(repo, ".git/info/exclude"), [".evidence", "/.omp/extensions/kata.js", ...Object.keys(ignored)].map((p) => `${p}\n`).join(""));
	put({ ".omp/extensions/kata.js": "link", ...loose, ...ignored });
	const tip = git("rev-parse", "HEAD");

	// the extension reads its role and issue when it loads
	const saved = { ...process.env };
	Object.assign(process.env, { ROUNDHOUSE_MANAGED: "1", KATA_AUTHOR: role, ROUNDHOUSE_SESSION: "h1-8a1f2c3d-0000-4000-8000-000000000000" });
	const tools = [];
	const chain = new Proxy(() => chain, { get: (_t, k) => (k === "then" ? undefined : chain) }); // a schema builder: any chain
	const exec = async (cmd, args, { cwd }) => {
		const p = Bun.spawn([cmd, ...args], { cwd, env: isolatedEnv({ PATH: `${join(dir, "bin")}:${process.env.PATH}` }), stdout: "pipe", stderr: "pipe" });
		const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
		return { code, stdout, stderr };
	};
	oneShot({ zod: chain, on() {}, exec, registerTool: (t) => tools.push(t) });
	for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
	Object.assign(process.env, saved);

	const calls = () => { try { return readFileSync(join(dir, "kata.log"), "utf8").trim().split("\n"); } catch { return []; } };
	const labelsNow = () => JSON.parse(readFileSync(join(dir, "show.json"), "utf8")).labels.map((l) => l.label);
	const run = (input, ctx = {}) => tools[0].execute("call", { acceptance: ["c1"], evidence: ["bun test"], blocker: null, message: "done", ...input }, undefined, undefined, { cwd: repo, ...ctx });
	return { run, calls, labelsNow, head, tip };
}

describe("the handoff tool", () => {
	test("a generator's valid call writes the handoff, attention and the label flip, in that order", async () => {
		const fx = fixture({ role: "generator", labels: ["needs-work"] });
		await fx.run({ commit: fx.tip, evidence: ["bun test", ".evidence/h1/run.txt"] });
		const [handoff, ...rest] = fx.calls();
		expect(parseHandoff(JSON.parse(handoff.match(/work\.handoff (.*) --json-value$/)[1]))).toEqual({ commit: fx.tip, acceptance: ["c1"], evidence: ["bun test", ".evidence/h1/run.txt"], blocker: null });
		expect(rest).toEqual(["meta set h1 work.attention ok", "meta set h1 work.attention_msg done", "label rm h1 needs-work", "label add h1 needs-review"]);
	});

	test("it refuses a commit that isn't the branch head, a missing evidence path or a foreign acceptance id, and writes nothing", async () => {
		const fx = fixture({ role: "generator" });
		await expect(fx.run({ commit: fx.head })).rejects.toThrow(/not the head of work\.branch feat/);
		await expect(fx.run({ commit: "f".repeat(40) })).rejects.toThrow(/not a commit/);
		await expect(fx.run({ commit: fx.tip, evidence: [".evidence/h1/gone.png"] })).rejects.toThrow(/gone\.png does not exist/);
		await expect(fx.run({ commit: fx.tip, acceptance: ["zzzz"] })).rejects.toThrow(/zzzz is not a child of h1/);
		expect(fx.calls()).toEqual([]);
	});

	test("it refuses claimed acceptance without evidence and a blank message, and writes nothing", async () => {
		const fx = fixture({ role: "generator" });
		await expect(fx.run({ commit: fx.tip, evidence: [] })).rejects.toThrow(/evidence is empty/);
		await expect(fx.run({ commit: fx.tip, message: " " })).rejects.toThrow(/message is empty/);
		expect(fx.calls()).toEqual([]);
	});

	test("a failing evaluator flips the labels back; a blocker marks the issue stuck", async () => {
		const fx = fixture({ role: "evaluator", labels: ["needs-review"] });
		await expect(fx.run({ commit: fx.tip })).rejects.toThrow(/verdict must be pass or fail/);
		expect(fx.calls()).toEqual([]);
		await fx.run({ commit: fx.tip, verdict: "fail", blocker: "criterion c1 fails" });
		expect(fx.calls().slice(1)).toEqual(["meta set h1 work.attention stuck", "meta set h1 work.attention_msg done", "label rm h1 needs-review", "label add h1 needs-work"]);
	});

	test("a passing evaluator writes the handoff and attention and leaves the labels alone", async () => {
		const fx = fixture({ role: "evaluator", labels: ["needs-review"] });
		await fx.run({ commit: fx.tip, verdict: "pass" });
		const [handoff, ...rest] = fx.calls();
		expect(parseHandoff(JSON.parse(handoff.match(/work\.handoff (.*) --json-value$/)[1]))).toEqual({ commit: fx.tip, acceptance: ["c1"], evidence: ["bun test"], blocker: null });
		expect(rest).toEqual(["meta set h1 work.attention ok", "meta set h1 work.attention_msg done"]);
		expect(fx.labelsNow()).toEqual(["generating", "needs-review"]);
	});

	test("a subagent is refused, and nothing is written", async () => {
		const fx = fixture({ role: "generator" });
		await expect(fx.run({ commit: fx.tip }, { agent: { kind: "sub" } })).rejects.toThrow(/for the main session, not a subagent/);
		expect(fx.calls()).toEqual([]);
	});

	test("an unset work.branch is refused, and nothing is written", async () => {
		const fx = fixture({ role: "generator", branch: null });
		await expect(fx.run({ commit: fx.tip })).rejects.toThrow(/work\.branch is not set/);
		expect(fx.calls()).toEqual([]);
	});

	test("kata failing partway through the writes says how far it got; the retry finishes with no duplicate labels", async () => {
		const fx = fixture({ role: "generator", labels: ["needs-work"], failAt: 3 });
		await expect(fx.run({ commit: fx.tip })).rejects.toThrow(/kata meta set failed after 2 of 5 writes: kata: daemon unavailable\. Fix that and call handoff again\./);
		expect(fx.calls().map((c) => c.split(" ").slice(0, 4).join(" "))).toEqual(["meta set h1 work.handoff", "meta set h1 work.attention"]);
		await fx.run({ commit: fx.tip });
		expect(fx.calls().slice(2).map((c) => c.split(" ").slice(0, 4).join(" "))).toEqual(["meta set h1 work.handoff", "meta set h1 work.attention", "meta set h1 work.attention_msg", "label rm h1 needs-work", "label add h1 needs-review"]);
		expect(fx.labelsNow()).toEqual(["generating", "needs-review"]);
	});

	test("a generator whose branch changes a file the evaluator loads or trusts is refused, naming it; the issue is left as it was", async () => {
		const cases = [
			{ change: { "AGENTS.md": "mine\n" } },
			{ change: { ".roundhouse.json": "{}\n" } },
			{ change: { ".omp/extensions/x.js": "x" } },
			{ loose: { ".omp/commands/y.md": "y" } },
			{ ignored: { ".omp/extensions/z.js": "z" } },
		];
		for (const opts of cases) {
			const fx = fixture({ role: "generator", labels: ["needs-work"], ...opts });
			const file = Object.keys({ ...opts.change, ...opts.loose, ...opts.ignored })[0];
			await expect(fx.run({ commit: fx.tip })).rejects.toThrow(new RegExp(`changes ${file.replace(/\./g, "\\.")}: .*git checkout main.*your comment on h1`));
			expect(fx.calls()).toEqual([]);
			expect(fx.labelsNow()).toEqual(["generating", "needs-work"]);
		}
	});

	test("a path added to the guarded list is refused by the tool too", async () => {
		GUARDED.push("docs/RULES.md");
		try {
			const fx = fixture({ role: "generator", change: { "docs/RULES.md": "mine\n" } });
			await expect(fx.run({ commit: fx.tip })).rejects.toThrow(/changes docs\/RULES\.md/);
		} finally { GUARDED.pop(); }
	});

	test("an evaluator's handoff is not checked for those files (every fixture also holds the kata link, which a generator may leave)", async () => {
		const ev = fixture({ role: "evaluator", labels: ["needs-review"], change: { "AGENTS.md": "resolved\n" }, loose: { ".omp/x.js": "x" } });
		await ev.run({ commit: ev.tip, verdict: "pass" });
		expect(ev.calls()[0]).toContain("work.handoff");
	});
});
