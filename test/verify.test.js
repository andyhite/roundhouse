// roundhouse verify (src/verify.js): the repo's verification lock and signed check reuse, with real processes
// in temp repos. Ordering comes from instrumented commands, never elapsed time; cache tests use ignored markers.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pidAlive } from "../src/core.js";
import { backstop, patient } from "./loop-fixture.js";

const bin = join(import.meta.dir, "../bin/roundhouse");
const { ROUNDHOUSE_SESSION: _s, ROUNDHOUSE_VERIFY_TIMEOUT: _t, ...base } = process.env;
const scratch = [], procs = [];
afterEach(() => {
	for (const p of procs.splice(0)) try { process.kill(-p.pid, "SIGKILL"); } catch { try { p.kill("SIGKILL"); } catch {} }
	for (const d of scratch.splice(0)) rmSync(d, { recursive: true, force: true });
});
const until = async (what, ok, ms = 10_000) => {
	for (const end = Date.now() + patient(ms); Date.now() < end; await Bun.sleep(25)) if (ok()) return;
	throw new Error(`timed out waiting for ${what}`);
};
function repo(config) {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "roundhouse-verify-")));
	scratch.push(dir);
	Bun.spawnSync(["git", "init", "-q", "-b", "main"], { cwd: dir });
	if (config) writeFileSync(join(dir, ".roundhouse.json"), JSON.stringify(config));
	const order = () => (existsSync(join(dir, "order.log")) ? readFileSync(join(dir, "order.log"), "utf8").split("\n").filter(Boolean) : []);
	const status = () => JSON.parse(Bun.spawnSync([bin, "status", "--json"], { cwd: dir, env: base }).stdout.toString());
	const vdir = join(dir, ".git/roundhouse/verify");
	const feed = () => (existsSync(join(dir, ".git/roundhouse/feed.jsonl")) ? readFileSync(join(dir, ".git/roundhouse/feed.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
	return { dir, order, status, vdir, feed, go: (name) => writeFileSync(join(dir, `go-${name}`), "") };
}
// A verify whose command logs enter/exit around a wait for the test's go-<name> file. detached: its own
// process group, so a test can kill just the verify process (pid) or the whole group (-pid).
function verify(r, name, { env = {}, args = ["--for", name], body } = {}) {
	const cmd = body ?? `echo enter-${name} >> order.log; until [ -e go-${name} ]; do sleep 0.02; done; echo exit-${name} >> order.log`;
	const p = Bun.spawn([bin, "verify", ...args, "--", "sh", "-c", cmd], { cwd: r.dir, env: { ...base, ...env }, stdout: "pipe", stderr: "pipe", detached: true });
	procs.push(p);
	const res = { p, err: "" };
	res.done = (async () => { res.err = await new Response(p.stderr).text(); return p.exited; })();
	return res;
}
const session = (issue) => `${issue}-0f0e0d0c-1111-2222-3333-444455556666`;
const markerCheck = "mkdir -p .evidence; printf 'run\\n' >> .evidence/runs.log";
function git(r, ...args) {
	const p = Bun.spawnSync(["git", ...args], { cwd: r.dir });
	if (p.exitCode) throw new Error(`git ${args.join(" ")}: ${p.stderr.toString()}`);
	return p.stdout.toString().trim();
}
const commit = (r, message) => git(r, "-c", "user.name=Verify Test", "-c", "user.email=verify@example.invalid", "commit", "-qm", message);
function committedRepo(check = markerCheck) {
	const r = repo({ check });
	writeFileSync(join(r.dir, ".gitignore"), ".evidence/\n");
	writeFileSync(join(r.dir, "tracked.txt"), "committed\n");
	git(r, "add", ".");
	commit(r, "fixture");
	return { ...r, check };
}
const invoke = (r, args = [], { cwd = r.dir, env = {} } = {}) => Bun.spawnSync([bin, "verify", ...args], { cwd, env: { ...base, ...env } });
const runs = (r) => existsSync(join(r.dir, ".evidence/runs.log")) ? readFileSync(join(r.dir, ".evidence/runs.log"), "utf8").trim().split("\n") : [];
const resultFile = (r, sha = git(r, "rev-parse", "HEAD")) => join(r.vdir, "results", `${sha}.json`);
const result = (r, sha) => JSON.parse(readFileSync(resultFile(r, sha), "utf8"));

test("overlapping verifications enter the protected section one at a time; the waiter shows and says who holds it", async () => {
	const r = repo();
	const a = verify(r, "a", { env: { ROUNDHOUSE_SESSION: session("i1") }, args: [] }); // a session's check: named by its issue
	await until("a to hold", () => r.order().includes("enter-a"));
	const b = verify(r, "b", { args: ["--for", "merge feat"] });
	await until("b to wait", () => r.status().verify.waiting.length === 1);
	const s = r.status().verify;
	expect(s.holder).toMatchObject({ for: "i1", issue: "i1", session: session("i1"), pid: a.p.pid });
	expect(s.waiting).toEqual([expect.objectContaining({ for: "merge feat", pid: b.p.pid, session: null })]);
	expect(Bun.spawnSync([bin, "status"], { cwd: r.dir, env: base }).stdout.toString()).toContain(`Verification: i1 (pid ${a.p.pid}) running; merge feat (pid ${b.p.pid}) waiting`);
	await Bun.sleep(300);
	expect(r.order()).toEqual(["enter-a"]); // b is held at the boundary, not merely slow
	r.go("a");
	await until("b to enter", () => r.order().includes("enter-b"));
	expect(r.status().verify).toMatchObject({ holder: { for: "merge feat" }, waiting: [] }); // the wait cleared when its check started
	r.go("b");
	expect(await a.done).toBe(0);
	expect(await b.done).toBe(0);
	expect(r.order()).toEqual(["enter-a", "exit-a", "enter-b", "exit-b"]);
	expect(b.err).toContain(`waiting for the verification lock, held by i1 (pid ${a.p.pid})`);
	expect(r.feed().map((e) => [e.level, e.text.replace(/\d+s$/, "Ns")])).toEqual([
		["info", `merge feat: waiting for verification, held by i1 (pid ${a.p.pid})`],
		["info", "merge feat: verification starts after waiting Ns"],
	]);
	expect(r.status().verify).toEqual({ holder: null, waiting: [] });
	expect(readdirSync(r.vdir)).toEqual(["lock"]);
}, backstop(30_000));

test("work outside the boundary goes on: another repo's verification and roundhouse's other commands don't wait", async () => {
	const r = repo(), other = repo();
	verify(r, "a");
	await until("a to hold", () => r.order().includes("enter-a"));
	const o = verify(other, "o", { body: "echo ran-o >> order.log" });
	expect(await o.done).toBe(0);
	expect(other.order()).toEqual(["ran-o"]);
	expect(r.status().verify.holder.for).toBe("a"); // still holding, and status answered meanwhile
	expect(r.order()).toEqual(["enter-a"]);
	r.go("a");
}, backstop(30_000));

test("a wait is bounded: giving up runs nothing, exits 75 naming the live holder, and leaves its lock alone", async () => {
	const r = repo();
	const a = verify(r, "a");
	await until("a to hold", () => r.order().includes("enter-a"));
	const b = verify(r, "b", { env: { ROUNDHOUSE_VERIFY_TIMEOUT: "1" } });
	expect(await b.done).toBe(75);
	expect(b.err).toContain(`gave up after 1s waiting for verification, held by a (pid ${a.p.pid}); nothing ran`);
	expect(r.order()).toEqual(["enter-a"]);
	expect(r.status().verify).toMatchObject({ holder: { pid: a.p.pid }, waiting: [] });
	expect(r.feed().at(-1)).toMatchObject({ level: "warn", text: expect.stringContaining("b: gave up after 1s") });
	expect(await verify(r, "c", { args: ["--for", "c", "--timeout", "0"] }).done).toBe(75); // --timeout 0: a try that doesn't wait
	r.go("a");
	expect(await a.done).toBe(0);
	const d = verify(r, "d", { body: "echo ran-d >> order.log" });
	expect(await d.done).toBe(0);
	expect(r.order()).toEqual(["enter-a", "exit-a", "ran-d"]);
}, backstop(30_000));

test("cancelling a wait ends it at once and clears it; cancelling the holder signals its command, which keeps the lock until it exits", async () => {
	const r = repo();
	const trap = `trap 'echo term-a >> order.log; sleep 0.3; echo exit-a >> order.log; kill $!; exit 7' TERM; echo enter-a >> order.log; sleep 30 & wait`;
	const a = verify(r, "a", { body: trap });
	await until("a to hold", () => r.order().includes("enter-a"));
	const b = verify(r, "b");
	await until("b to wait", () => r.status().verify.waiting.length === 1);
	b.p.kill("SIGTERM");
	expect(await b.done).toBe(143);
	expect(r.status().verify.waiting).toEqual([]);
	expect(existsSync(join(r.vdir, `wait-${b.p.pid}.json`))).toBe(false);
	expect(r.feed().at(-1)).toMatchObject({ level: "warn", text: "b: verification cancelled (SIGTERM) while waiting; nothing ran" });
	const c = verify(r, "c", { body: "echo enter-c >> order.log" });
	await until("c to wait", () => r.status().verify.waiting.length === 1);
	a.p.kill("SIGTERM"); // the verify process only: it passes the signal on
	expect(await a.done).toBe(7);
	expect(await c.done).toBe(0);
	expect(r.order()).toEqual(["enter-a", "term-a", "exit-a", "enter-c"]); // c never ran beside a's cleanup
	expect(r.status().verify).toEqual({ holder: null, waiting: [] });
}, backstop(30_000));

test("a holder or waiter killed outright frees the lock through the kernel, and its leftover records aren't reported", async () => {
	const r = repo();
	const a = verify(r, "a");
	await until("a to hold", () => r.order().includes("enter-a"));
	const b = verify(r, "b");
	await until("b to wait", () => r.status().verify.waiting.length === 1);
	process.kill(-b.p.pid, "SIGKILL");
	await b.done;
	expect(existsSync(join(r.vdir, `wait-${b.p.pid}.json`))).toBe(true); // no exit handler ran
	expect(r.status().verify.waiting).toEqual([]); // but a dead waiter isn't shown
	const c = verify(r, "c", { body: "echo enter-c >> order.log" });
	await until("c to wait", () => r.status().verify.waiting.length === 1);
	expect(existsSync(join(r.vdir, `wait-${b.p.pid}.json`))).toBe(false); // c pruned it
	process.kill(-a.p.pid, "SIGKILL"); // the holder's whole group, as a drain's abort kills a main check
	await a.done;
	expect(await c.done).toBe(0);
	expect(r.order()).toEqual(["enter-a", "enter-c"]);
	expect(pidAlive(a.p.pid)).toBe(false);
	expect(r.status().verify).toEqual({ holder: null, waiting: [] });
	expect(readdirSync(r.vdir).sort()).toEqual(["lock"]);
}, backstop(30_000));

test("a verify process killed alone doesn't free the lock while its command lives: its guard ends the command first", async () => {
	const r = repo();
	// a's command traps TERM and holds its cleanup at go-a: the next check must not overlap that either
	const trap = `trap 'echo term-a >> order.log; until [ -e go-a ]; do sleep 0.02; done; echo exit-a >> order.log; kill $!; exit 7' TERM; echo $$ > a.pid; echo enter-a >> order.log; sleep 30 & wait`;
	const a = verify(r, "a", { body: trap });
	await until("a to hold", () => r.order().includes("enter-a"));
	const cmdPid = Number(readFileSync(join(r.dir, "a.pid"), "utf8"));
	a.p.kill("SIGKILL"); // the verify process only, not its command or guard
	await a.p.exited; // not a.done: its command still writes to that stderr
	await until("the guard to stop a's command", () => r.order().includes("term-a"));
	expect(pidAlive(cmdPid)).toBe(true);
	const b = verify(r, "b", { body: "echo enter-b >> order.log" });
	await until("b to wait", () => r.status().verify.waiting.length === 1);
	expect(r.status().verify.holder).toMatchObject({ pid: a.p.pid, for: "a" }); // its verify is gone, its guard holds on
	expect(r.order()).toEqual(["enter-a", "term-a"]);
	r.go("a");
	expect(await b.done).toBe(0);
	expect(r.order()).toEqual(["enter-a", "term-a", "exit-a", "enter-b"]); // b entered only after a's command exited
	expect(pidAlive(cmdPid)).toBe(false);
	expect(b.err).toContain("held by a");
	expect(r.status().verify).toEqual({ holder: null, waiting: [] });
}, backstop(30_000));

test("another process can't release a live holder's lock: deleting its records changes nothing, and it isn't stolen", async () => {
	const r = repo();
	verify(r, "a");
	await until("a to hold", () => r.order().includes("enter-a"));
	rmSync(join(r.vdir, "holder.json")); // all a third party could do short of deleting the lock file itself
	const b = verify(r, "b", { env: { ROUNDHOUSE_VERIFY_TIMEOUT: "1" } });
	expect(await b.done).toBe(75);
	expect(b.err).toContain("held by another process; nothing ran");
	expect(r.order()).toEqual(["enter-a"]);
	r.go("a");
}, backstop(30_000));

test("the command's status comes through; with no command it runs HEAD's check at the checkout root", async () => {
	const r = committedRepo("pwd > .evidence/where.log; exit 3");
	const sub = join(r.dir, ".evidence/sub");
	mkdirSync(sub, { recursive: true });
	const p = Bun.spawnSync([bin, "verify"], { cwd: sub, env: base });
	expect(p.exitCode).toBe(3);
	expect(readFileSync(join(r.dir, ".evidence/where.log"), "utf8").trim()).toBe(r.dir);
	expect(Bun.spawnSync([bin, "verify", "--bogus"], { cwd: r.dir, env: base }).exitCode).toBe(2);
	expect(Bun.spawnSync([bin, "verify", "--timeout", "x", "--", "true"], { cwd: r.dir, env: base }).exitCode).toBe(2);
	const none = repo({});
	const q = Bun.spawnSync([bin, "verify"], { cwd: none.dir, env: base });
	expect(q.exitCode).toBe(1);
	expect(q.stderr.toString()).toContain("no committed .roundhouse.json check");
}, backstop(30_000));

test("a signed clean pass reuses across worktrees without touching the second checkout's marker; --fresh runs again", () => {
	const r = committedRepo(), sha = git(r, "rev-parse", "HEAD");
	expect(invoke(r, ["--for", "session check"], { env: { ROUNDHOUSE_SESSION: session("cache") } }).exitCode).toBe(0);
	const observed = result(r);
	expect(observed).toMatchObject({ sha, clean: true, check: r.check, command: ["sh", "-c", r.check], cwd: r.dir, configured: true,
		exit: 0, by: "session check", session: session("cache") });
	expect(observed.pid).toBeGreaterThan(0);
	expect(observed.run).toMatch(/^[0-9a-f-]{36}$/);
	expect(new Date(observed.at).toISOString()).toBe(observed.at);
	expect(observed.signature).toMatch(/^[0-9a-f]{64}$/);
	expect(statSync(join(r.vdir, "key")).mode & 0o777).toBe(0o600);
	const key = readFileSync(join(r.vdir, "key"));
	expect(invoke(r).exitCode).toBe(0);
	expect(runs(r)).toEqual(["run"]);
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "roundhouse-verify-worktree-")));
	scratch.push(dir);
	git(r, "worktree", "add", "--detach", "-q", dir, sha);
	const other = { ...r, dir };
	mkdirSync(join(dir, ".evidence"));
	writeFileSync(join(dir, ".evidence/runs.log"), "untouched\n");
	const cached = invoke(other);
	expect(cached.exitCode).toBe(0);
	expect(cached.stdout.toString()).toContain(`check passed at ${sha} (run ${observed.at}, by session check); not rerun`);
	expect(runs(other)).toEqual(["untouched"]);
	expect(result(r)).toEqual(observed);
	expect(invoke(other, ["--fresh"]).exitCode).toBe(0);
	expect(runs(other)).toEqual(["untouched", "run"]);
	expect(result(r).run).not.toBe(observed.run);
	expect(readFileSync(join(r.vdir, "key"))).toEqual(key);
}, backstop(30_000));

test("a failed fresh run replaces a prior pass and is rerun until an observed success", () => {
	const r = committedRepo(`${markerCheck}; if [ -e .evidence/fail ]; then exit 7; fi`);
	expect(invoke(r).exitCode).toBe(0);
	writeFileSync(join(r.dir, ".evidence/fail"), "");
	expect(invoke(r, ["--fresh"]).exitCode).toBe(7);
	expect(result(r)).toMatchObject({ exit: 7, clean: true });
	expect(invoke(r).exitCode).toBe(7);
	expect(runs(r)).toHaveLength(3);
	rmSync(join(r.dir, ".evidence/fail"));
	expect(invoke(r).exitCode).toBe(0);
	expect(invoke(r).exitCode).toBe(0);
	expect(runs(r)).toHaveLength(4);
}, backstop(30_000));

for (const dirty of ["tracked", "untracked"]) test(`${dirty} dirty runs never reuse or preserve an earlier reusable pass`, () => {
	const r = committedRepo();
	expect(invoke(r).exitCode).toBe(0);
	const file = join(r.dir, dirty === "tracked" ? "tracked.txt" : "untracked.txt");
	writeFileSync(file, "dirty\n");
	expect(invoke(r).exitCode).toBe(0);
	expect(result(r)).toMatchObject({ clean: false, exit: 0 });
	expect(invoke(r).exitCode).toBe(0);
	expect(runs(r)).toHaveLength(3);
	if (dirty === "tracked") writeFileSync(file, "committed\n");
	else rmSync(file);
	expect(invoke(r).exitCode).toBe(0);
	expect(result(r).clean).toBe(true);
	expect(invoke(r).exitCode).toBe(0);
	expect(runs(r)).toHaveLength(4);
}, backstop(30_000));

test("a check that dirties its checkout after starting clean is never reusable", () => {
	const r = committedRepo(`${markerCheck}; printf dirty > produced.txt`);
	expect(invoke(r).exitCode).toBe(0);
	expect(result(r)).toMatchObject({ clean: false, exit: 0 });
	rmSync(join(r.dir, "produced.txt"));
	expect(invoke(r).exitCode).toBe(0);
	expect(runs(r)).toHaveLength(2);
	expect(result(r).clean).toBe(false);
}, backstop(30_000));

test("a check that changes only HEAD cannot sign a clean pass for its original SHA", () => {
	const r = committedRepo(`${markerCheck}; if [ -e .evidence/move-head ]; then git update-ref HEAD "$(cat .evidence/move-head)"; fi`);
	const old = git(r, "rev-parse", "HEAD");
	git(r, "-c", "user.name=Verify Test", "-c", "user.email=verify@example.invalid", "commit", "--allow-empty", "-qm", "same tree, new SHA");
	const sha = git(r, "rev-parse", "HEAD");
	mkdirSync(join(r.dir, ".evidence"));
	writeFileSync(join(r.dir, ".evidence/move-head"), old);
	expect(invoke(r).exitCode).toBe(0);
	expect(git(r, "rev-parse", "HEAD")).toBe(old);
	expect(result(r, sha)).toMatchObject({ sha, clean: false, exit: 0 });
	rmSync(join(r.dir, ".evidence/move-head"));
	git(r, "update-ref", "HEAD", sha);
	expect(invoke(r).exitCode).toBe(0);
	expect(runs(r)).toHaveLength(2);
	expect(result(r).clean).toBe(true);
}, backstop(30_000));

test("default verification reads the committed check, not an edited working-copy policy", () => {
	const r = committedRepo();
	writeFileSync(join(r.dir, ".roundhouse.json"), JSON.stringify({ check: "exit 29" }));
	expect(invoke(r).exitCode).toBe(0);
	expect(runs(r)).toEqual(["run"]);
	expect(result(r)).toMatchObject({ check: r.check, configured: true, clean: false });
	writeFileSync(join(r.dir, ".roundhouse.json"), JSON.stringify({ check: r.check }));
	expect(invoke(r).exitCode).toBe(0);
	expect(invoke(r).exitCode).toBe(0);
	expect(runs(r)).toHaveLength(2);
}, backstop(30_000));

test("another SHA and a changed committed check both require their own observed run", () => {
	const r = committedRepo();
	expect(invoke(r).exitCode).toBe(0);
	const old = result(r);
	git(r, "-c", "user.name=Verify Test", "-c", "user.email=verify@example.invalid", "commit", "--allow-empty", "-qm", "different SHA");
	writeFileSync(resultFile(r), JSON.stringify(old)); // an intact signature is not evidence for a different SHA
	expect(invoke(r).exitCode).toBe(0);
	expect(runs(r)).toHaveLength(2);
	const check = `${markerCheck}; printf 'changed\\n' >> .evidence/runs.log`;
	writeFileSync(join(r.dir, ".roundhouse.json"), JSON.stringify({ check }));
	git(r, "add", ".roundhouse.json");
	commit(r, "different check");
	expect(invoke(r).exitCode).toBe(0);
	expect(result(r).check).toBe(check);
	expect(runs(r)).toEqual(["run", "run", "run", "changed"]);
}, backstop(30_000));

test("only an explicit configured root command can be reused; other commands record their actual argv", () => {
	const r = committedRepo();
	expect(invoke(r, ["--", "sh", "-c", r.check]).exitCode).toBe(0);
	expect(invoke(r).exitCode).toBe(0);
	expect(runs(r)).toHaveLength(1);
	const other = `${r.check}; : another-command`;
	expect(invoke(r, ["--", "sh", "-c", other]).exitCode).toBe(0);
	expect(result(r)).toMatchObject({ check: other, command: ["sh", "-c", other], configured: false, clean: true });
	expect(invoke(r, ["--", "sh", "-c", other]).exitCode).toBe(0);
	expect(runs(r)).toHaveLength(3);
	const argv = ["printf", "%s|%s", "one two", "three"];
	expect(invoke(r, ["--", ...argv]).stdout.toString()).toBe("one two|three");
	expect(result(r)).toMatchObject({ check: JSON.stringify(argv), command: argv, configured: false });
	expect(invoke(r).exitCode).toBe(0);
	expect(runs(r)).toHaveLength(4);
	const sub = join(r.dir, ".evidence/sub");
	mkdirSync(sub, { recursive: true });
	expect(invoke(r, ["--", "sh", "-c", r.check], { cwd: sub }).exitCode).toBe(0);
	expect(result(r)).toMatchObject({ cwd: sub, configured: false, clean: true });
	expect(readFileSync(join(sub, ".evidence/runs.log"), "utf8")).toBe("run\n");
	expect(invoke(r).exitCode).toBe(0);
	expect(runs(r)).toHaveLength(5);
}, backstop(30_000));

test("missing or malformed committed checks fail usefully without blocking explicit commands", () => {
	const r = committedRepo();
	git(r, "rm", "-q", ".roundhouse.json");
	commit(r, "no check");
	expect(invoke(r).stderr.toString()).toContain("can't read .roundhouse.json at");
	expect(invoke(r, ["--", "true"]).exitCode).toBe(0);
	expect(result(r)).toMatchObject({ command: ["true"], check: '["true"]', configured: false });
	writeFileSync(join(r.dir, ".roundhouse.json"), "{broken");
	git(r, "add", ".roundhouse.json");
	commit(r, "invalid policy");
	const invalid = invoke(r);
	expect(invalid.exitCode).toBe(1);
	expect(invalid.stderr.toString()).toContain("isn't valid JSON");
	expect(invoke(r, ["--", "true"]).exitCode).toBe(0);
	const unborn = repo({ check: "exit 99" });
	expect(invoke(unborn, ["--", "sh", "-c", "exit 4"]).exitCode).toBe(4);
	expect(readdirSync(unborn.vdir)).toEqual(["lock"]);
}, backstop(30_000));

test("hand-written, malformed, and tampered pid/run/check records cannot claim an observed pass", () => {
	const r = committedRepo();
	mkdirSync(join(r.vdir, "results"), { recursive: true });
	writeFileSync(resultFile(r), JSON.stringify({ sha: git(r, "rev-parse", "HEAD"), clean: true, check: r.check, command: ["sh", "-c", r.check],
		cwd: r.dir, configured: true, exit: 0, at: new Date().toISOString(), by: "hand-written", pid: process.pid,
		run: "00000000-0000-4000-8000-000000000000", session: null, signature: "0".repeat(64) }));
	expect(invoke(r).exitCode).toBe(0);
	let count = 1;
	for (const tamper of [
		(rec) => { const { signature: _, ...unsigned } = rec; return JSON.stringify(unsigned); },
		() => "{not-json",
		(rec) => JSON.stringify({ ...rec, pid: rec.pid + 1 }),
		(rec) => JSON.stringify({ ...rec, run: "00000000-0000-4000-8000-000000000000" }),
		(rec) => JSON.stringify({ ...rec, check: `${rec.check}; : forged` }),
		(rec) => JSON.stringify({ ...rec, signature: "0".repeat(64) }),
	]) {
		writeFileSync(resultFile(r), tamper(result(r)));
		const run = invoke(r);
		expect(run.exitCode).toBe(0);
		expect(runs(r)).toHaveLength(++count);
	}
	expect(invoke(r).exitCode).toBe(0);
	expect(runs(r)).toHaveLength(count);
}, backstop(30_000));

test("a queued duplicate rechecks the signed result after taking the lock", async () => {
	const r = committedRepo(`${markerCheck}; until [ -e .evidence/go ]; do sleep 0.02; done`);
	const a = verify(r, "first", { body: r.check });
	await until("the first configured check to start", () => runs(r).length === 1);
	const b = verify(r, "duplicate", { body: r.check });
	await until("the duplicate to wait", () => r.status().verify.waiting.length === 1);
	writeFileSync(join(r.dir, ".evidence/go"), "");
	expect(await a.done).toBe(0);
	expect(await b.done).toBe(0);
	expect(runs(r)).toEqual(["run"]);
	expect(result(r)).toMatchObject({ by: "first", pid: a.p.pid, clean: true });
	expect(r.status().verify).toEqual({ holder: null, waiting: [] });
}, backstop(30_000));

test("a queued default check refreshes HEAD and policy instead of reusing its pre-wait snapshot", async () => {
	const r = committedRepo();
	const holder = verify(r, "holder", { body: "mkdir -p .evidence; echo held > .evidence/held; until [ -e .evidence/go ]; do sleep 0.02; done" });
	await until("the holder to start", () => existsSync(join(r.dir, ".evidence/held")));
	const p = Bun.spawn([bin, "verify", "--for", "queued default"], { cwd: r.dir, env: base, stdout: "pipe", stderr: "pipe", detached: true });
	procs.push(p);
	const err = new Response(p.stderr).text();
	await until("the default check to wait", () => r.status().verify.waiting.length === 1);
	const check = `${markerCheck}; printf 'new-policy\\n' >> .evidence/runs.log`;
	writeFileSync(join(r.dir, ".roundhouse.json"), JSON.stringify({ check }));
	git(r, "add", ".roundhouse.json");
	commit(r, "queued policy changed");
	const sha = git(r, "rev-parse", "HEAD");
	writeFileSync(join(r.dir, ".evidence/go"), "");
	expect(await holder.done).toBe(0);
	expect(await p.exited).toBe(0);
	expect(await err).toContain("waiting for the verification lock");
	expect(runs(r)).toEqual(["run", "new-policy"]);
	expect(result(r)).toMatchObject({ sha, check, clean: true, configured: true, by: "queued default" });
}, backstop(30_000));

test("an existing clean pass can be reused without waiting behind an unrelated command", async () => {
	const r = committedRepo();
	expect(invoke(r).exitCode).toBe(0);
	const holder = verify(r, "unrelated", { body: "mkdir -p .evidence; echo held > .evidence/held; until [ -e .evidence/go ]; do sleep 0.02; done" });
	await until("the unrelated command to hold", () => existsSync(join(r.dir, ".evidence/held")));
	const cached = invoke(r, ["--timeout", "0"]);
	expect(cached.exitCode).toBe(0);
	expect(cached.stdout.toString()).toContain("not rerun");
	expect(runs(r)).toEqual(["run"]);
	writeFileSync(join(r.dir, ".evidence/go"), "");
	expect(await holder.done).toBe(0);
}, backstop(30_000));
