import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import oneShot from "../omp/one-shot.js";
import { parseHandoff } from "../src/core.js";
import { isolatedEnv } from "./loop-fixture.js";

// The handoff tool (omp/one-shot.js) end to end: the real extension, a real git repo, a fake `kata` on PATH that
// serves a fixed `show` and records every other call, as what a session's `kata` would have been asked to write.
const scratch = [];
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }); });

function fixture({ role, labels = [], children = ["c1"] }) {
	const dir = mkdtempSync("/tmp/roundhouse-handoff-");
	scratch.push(dir);
	const repo = join(dir, "repo");
	mkdirSync(join(repo, ".evidence/h1"), { recursive: true });
	writeFileSync(join(repo, ".evidence/h1/run.txt"), "ok");
	mkdirSync(join(dir, "bin"));
	writeFileSync(join(dir, "show.json"), JSON.stringify({
		issue: { status: "open", metadata: { "work.branch": "feat" } },
		labels: ["generating", ...labels].map((label) => ({ label })),
		children: children.map((short_id) => ({ short_id, status: "open" })),
		comments: [],
	}));
	writeFileSync(join(dir, "bin/kata"), `#!/bin/sh\nif [ "$1" = show ]; then cat "${dir}/show.json"; else printf '%s\\n' "$*" >> "${dir}/kata.log"; fi\n`);
	chmodSync(join(dir, "bin/kata"), 0o755);
	const git = (...a) => Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: repo }).stdout.toString().trim();
	git("init", "-q", "-b", "feat");
	git("commit", "-q", "--allow-empty", "-m", "one");
	const head = git("rev-parse", "HEAD");
	git("commit", "-q", "--allow-empty", "-m", "two");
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
	const run = (input) => tools[0].execute("call", { acceptance: ["c1"], evidence: ["bun test"], blocker: null, message: "done", ...input }, undefined, undefined, { cwd: repo });
	return { run, calls, head, tip };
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
		await fx.run({ commit: fx.tip, verdict: "fail", blocker: "criterion c1 fails" });
		expect(fx.calls().slice(1)).toEqual(["meta set h1 work.attention stuck", "meta set h1 work.attention_msg done", "label rm h1 needs-review", "label add h1 needs-work"]);
	});
});
