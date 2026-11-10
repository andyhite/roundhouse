// roundhouse verify (src/verify.js): the repo's verification lock, with real processes in temp repos. Ordering is
// read from what the instrumented commands append to order.log, never from elapsed time.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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

test("the command's status comes through; with no command it runs the checkout's check at its root", async () => {
	const r = repo({ check: "pwd > where.log; exit 3" });
	const sub = join(r.dir, "sub");
	Bun.spawnSync(["mkdir", sub]);
	const p = Bun.spawnSync([bin, "verify"], { cwd: sub, env: base });
	expect(p.exitCode).toBe(3);
	expect(readFileSync(join(r.dir, "where.log"), "utf8").trim()).toBe(r.dir);
	expect(Bun.spawnSync([bin, "verify", "--bogus"], { cwd: r.dir, env: base }).exitCode).toBe(2);
	expect(Bun.spawnSync([bin, "verify", "--timeout", "x", "--", "true"], { cwd: r.dir, env: base }).exitCode).toBe(2);
	const none = repo({});
	const q = Bun.spawnSync([bin, "verify"], { cwd: none.dir, env: base });
	expect(q.exitCode).toBe(1);
	expect(q.stderr.toString()).toContain("has no check");
}, backstop(30_000));
