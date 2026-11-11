// What the loop decides, run in-process: src/loop.js's startLoop with the fake commands and fake clock of
// test/loop-harness.js. These are the tests that moved here from test/cli.test.js (each keeps every assertion
// it had there); what only a process shows (signals, drains, --stop --now, self-restart, supervise, a loop
// killed mid-claim, lock takeover, relaunched tabs across restarts) stays there.
import { afterAll, describe, expect } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startLoop as start } from "../src/loop.js";
import { kataCall } from "./fake-loop-kata.js";
import { fakeClock } from "./loop-harness.js";
import { cleanup, concurrent as test } from "./loop-fixture.js";

afterAll(() => cleanup());

// ── startLoop: the loop with nothing real under it ──────────────────────────────────────────
// Every command it runs is answered here (git too) and anything else fails the test, so no child process
// runs; time is the fake clock's, moved only by next(), so nothing waits for real time.
test("startLoop admits an issue, launches it, finalizes it and drains, all in-process on a fake clock", async () => {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "roundhouse-startloop-")));
	try {
		const repo = join(dir, "repo"), common = join(repo, ".git"), fake = join(dir, "fake");
		for (const d of [common, fake, join(fake, "tabs")]) mkdirSync(d, { recursive: true });
		writeFileSync(join(repo, ".roundhouse.json"), JSON.stringify({ check: "exit 0" }));
		writeFileSync(join(fake, "kata.json"), JSON.stringify({ issues: { g1: { short_id: "g1", title: "Issue one", status: "open", labels: [], owner: null, priority: 1, created_at: "2026-01-01T00:00:00Z", metadata: {} } } }));
		const env = { FAKE_DIR: fake, PATH: "/nonexistent" };
		const sha = "a".repeat(40), calls = [], unknown = [];
		let tab = null, typed = null;
		const ok = (out = "", code = 0) => ({ code, out, err: "", signal: null, timedOut: false });
		const git = (a, cwd) => {
			const k = a.join(" ");
			if (k === "rev-parse --path-format=absolute --git-common-dir") return ok(common);
			if (k === "rev-parse main" || k === "rev-parse HEAD" || k === "rev-parse --verify --quiet HEAD") return ok(sha);
			if (k === `show ${sha}:.roundhouse.json`) return ok(JSON.stringify({ check: "exit 0" }));
			if (a[0] === "worktree" && a[1] === "add") { mkdirSync(a.at(-2), { recursive: true }); return ok(); }
			if (a[0] === "worktree" && a[1] === "remove") { rmSync(a[2], { recursive: true, force: true }); return ok(); }
			if (k === "symbolic-ref -q HEAD") return ok("", 1);
			if (k === "merge-base --is-ancestor HEAD main") return ok();
			if (k === "branch --show-current") return ok(cwd === repo ? "main" : "");
			if (["status --porcelain", "worktree prune"].includes(k)) return ok();
			return null;
		};
		const run = async (cmd, opts = {}) => {
			calls.push(cmd.join(" "));
			const name = cmd[0].split("/").at(-1);
			if (name === "git") return git(cmd.slice(1), opts.cwd) ?? (unknown.push(cmd.join(" ")), ok("", 1));
			if (name === "kata") { const r = await kataCall(cmd.slice(1), opts.env ?? env); return ok(r.out.trim(), r.code); }
			if (cmd[1]?.endsWith("bin/roundhouse") && cmd[2] === "verify") return ok("check passed");
			if (name === "omp" && cmd.at(-1) === "Reply with OK.") return ok("OK");
			if (name === "next-issue") {
				if (!cmd.includes("--claim")) return ok("generator g1");
				const token = cmd[cmd.indexOf("--run") + 1];
				for (const a of [["claim", "g1"], ["meta", "set", "g1", "work.run", token], ["label", "add", "g1", "generating"]]) await kataCall(["--as", "generator", ...a], env);
				return ok("generator g1");
			}
			if (cmd[1]?.endsWith("bin/roundhouse") && cmd[2] === "verify") return ok("check passed");
			if (name === "tern") {
				const a = cmd.slice(1);
				if (a[0] === "inspect") return ok(JSON.stringify({ sessions: [{ id: "7", name: "pane", tabs: [{ blocks: tab ? [{ id: Number(tab), exited: null, cwd: join(repo, ".worktrees/g1"), program: "/bin/zsh", args: [], command: null }] : [] }] }], clients: [{ kind: "window" }] }));
				if (a[0] === "new") { tab = "101"; return ok(JSON.stringify({ block: 101 })); }
				if (a[0] === "run") { typed = a[2]; return ok(); }
				if (["wait", "rename", "close", "capture"].includes(a[0])) return ok();
			}
			unknown.push(cmd.join(" "));
			return ok("", 1);
		};
		const spawned = [];
		const spawn = (cmd) => { spawned.push(cmd[0]); return { exited: Promise.resolve(0) }; };
		const clock = fakeClock(Date.parse("2026-01-05T10:00:00Z"));
		const handle = start({ argv: ["run", "--session", "pane", "--slots", "1"], cwd: repo, env, run, spawn, clock, exit: () => {} });
		let code;
		handle.exited.then((c) => { code = c; });
		// Settle what's due, then move the clock to the next timer: no real time passes.
		const until = async (what, pred) => {
			for (let i = 0; i < 20_000 && !pred(); i++) { for (let j = 0; j < 20; j++) await null; if (!pred()) clock.next(); }
			if (!pred()) throw new Error(`never happened: ${what}; unknown commands: ${unknown.join(" | ")}`);
		};
		const issue = () => JSON.parse(readFileSync(join(fake, "kata.json"), "utf8")).issues.g1;
		const started = clock.now();

		await until("g1's launch", () => typed !== null);
		expect(issue()).toMatchObject({ owner: "generator", labels: ["generating"] });
		expect(typed).toContain("'/roundhouse-next generator g1'");
		expect(handle.state().running).toMatchObject([{ id: "g1", role: "generator", state: "running", tab: "101" }]);

		handle.stop(); // drain: the running session finishes and is finalized, nothing new starts
		await until("the drain", () => handle.state().draining);
		// The session ends: it hands g1 to review and its typed command writes its exit status.
		await kataCall(["label", "add", "g1", "needs-review"], { ...env, KATA_AUTHOR: "generator" });
		const status = typed.match(/&& mv '[^']+' '([^']+)'$/)[1];
		writeFileSync(status, "0\n");

		await until("the loop to exit", () => code !== undefined);
		expect(code).toBe(0);
		expect(issue()).toMatchObject({ owner: null, labels: ["needs-review"] }); // finalized: claim and lane label released
		const log = readFileSync(join(common, "roundhouse/log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
		expect(log).toMatchObject([{ id: "g1", role: "generator", exit: 0, status: "open", labels: ["needs-review"] }]);
		expect(calls.filter((c) => c.startsWith("tern run"))).toHaveLength(1); // drained: no evaluator after it
		expect(calls).toContain("tern close 101");
		expect(unknown).toEqual([]);
		expect(spawned.every((c) => ["caffeinate", "osascript"].includes(c))).toBe(true);
		expect(clock.now() - started).toBeGreaterThan(0); // time passed on the fake clock alone
	} finally { rmSync(dir, { recursive: true, force: true }); }
});
