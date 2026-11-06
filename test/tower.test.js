// build-loop tower: the Tern block's data, from fake loop state in temp repos.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tool = join(import.meta.dir, "../bin/build-loop");
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const roots = [];
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const root = () => { const d = realpathSync(mkdtempSync(join(tmpdir(), "build-loop-tower-"))); roots.push(d); return d; };
function repo(parent, name) {
	const dir = join(parent, name);
	mkdirSync(dir);
	for (const args of [["init", "-q", "-b", "main"], ["commit", "--allow-empty", "-qm", "init"]]) expect(Bun.spawnSync(["git", ...args], { cwd: dir, env }).exitCode).toBe(0);
	const sha = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: dir }).stdout.toString().trim();
	const put = (file, data) => { mkdirSync(join(dir, ".git/build-loop", file, ".."), { recursive: true }); writeFileSync(join(dir, ".git/build-loop", file), typeof data === "string" ? data : JSON.stringify(data)); };
	return { dir, sha, put };
}
const tower = (...dirs) => {
	const p = Bun.spawnSync([process.execPath, tool, "tower", ...dirs], { env });
	expect(p.exitCode).toBe(0);
	return JSON.parse(p.stdout.toString());
};
const texts = (section) => section.rows.map((r) => r.cells.map((c) => (typeof c === "string" ? c : c.text ?? c.badge.text)).filter(Boolean).join(" "));
const meta = (section) => section.meta.map((s) => (typeof s === "string" ? s : s.t)).join("");

test("one section per repo with a loop or saved sessions; sessions needing you lead; the title sums running loops", () => {
	const r = root(), now = Date.now();
	const a = repo(r, "alpha"), b = repo(r, "beta"), quiet = repo(r, "quiet"), bare = repo(r, "bare");
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 4 });
	a.put("loop.lock/board.json", { draining: false, idle: { slots: 1, reason: "nothing is ready" }, waits: [{ id: "a4", with: "a1", why: "same files" }], checking: null, waitingOnYou: [], alerts: { r2: "stuck" } });
	a.put("runs/r1.json", { runId: "r1", id: "a1", role: "generator", title: "First", state: "running", start: now - 5 * 60_000, ompFile: join(a.dir, ".git/build-loop/runs/r1.omp.json") });
	a.put("runs/r1.omp.json", { id: "s1", file: join(a.dir, "t.jsonl") });
	writeFileSync(join(a.dir, "t.jsonl"), JSON.stringify({ type: "message", message: { role: "assistant", usage: { cost: { total: 1.5 } } } }) + "\n");
	a.put("runs/r2.json", { runId: "r2", id: "a2", role: "evaluator", title: "Second", state: "running", start: now - 2 * 60_000 });
	a.put("runs/r3.json", { runId: "r3", id: "a3", role: "generator", title: "Third", state: "recovery", reason: "tab vanished", start: now });
	a.put("checks.json", { results: { [a.sha]: { status: "fail", at: 1 } }, repair: { sha: a.sha, issue: "fix1" } });
	// stopped, but a session it left still runs
	b.put("runs/r9.json", { runId: "r9", id: "b1", role: "generator", title: "Left over", state: "running", start: now });
	quiet.put("checks.json", {}); // state, but no loop and no sessions
	mkdirSync(join(a.dir, "sub"));

	const v = tower(a.dir, join(a.dir, "sub"), b.dir, quiet.dir, bare.dir, r);
	expect(v.title).toBe("Build loops · 2/4 busy · 1 needs you");
	expect(v.sections.map((s) => s.name)).toEqual(["alpha", "beta"]);
	const [alpha, beta] = v.sections;
	expect(meta(alpha)).toBe("2/4 busy  ·  1 needs you  ·  main failing · repair fix1");
	expect(texts(alpha)).toEqual([
		"looks stuck evaluator a2 Second 2m",
		"running generator a1 First 5m $1.50",
		"idle nothing is ready",
		"waiting a4 waits for a1: same files",
		"recovery generator a3 tab vanished 0m",
	]);
	expect(alpha.error).toBe("");
	expect(meta(beta)).toBe("loop stopped  ·  main not verified");
	expect(texts(beta)).toEqual(["running generator b1 Left over 0m"]);
});

test("a repo whose state can't be read names the file or the error; the others still show", () => {
	const r = root();
	const ok = repo(r, "ok"), torn = repo(r, "torn"), broken = repo(r, "broken");
	ok.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 2 });
	ok.put("loop.lock/board.json", { draining: true, idle: null, waits: [], checking: ok.sha, waitingOnYou: [], alerts: {} });
	torn.put("runs/bad.json", "{");
	broken.put("runs", "not a directory");
	const v = tower(ok.dir, torn.dir, broken.dir);
	expect(v.title).toBe("Build loops · 0/2 busy");
	expect(v.sections.map((s) => s.name)).toEqual(["broken", "ok", "torn"]);
	const [b, o, t] = v.sections;
	expect(b.error).toContain("ENOTDIR");
	expect(meta(o)).toBe(`0/2 busy  ·  draining  ·  checking ${ok.sha.slice(0, 8)}`);
	expect(t.error).toBe(`Unreadable state: ${join(torn.dir, ".git/build-loop/runs/bad.json")}`);
});
