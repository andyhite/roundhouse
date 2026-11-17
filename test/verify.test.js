// roundhouse verify (src/verify.js): the repo's verification lock and signed check reuse, with real processes
// in temp repos. Ordering comes from instrumented commands, never elapsed time; cache tests use ignored markers.
// Every test is concurrent: its repos are scratchDir()s and its verify processes die with onCleanup, so nothing is
// shared but `base` (repo scope keeps its state in each repo; the machine-scope test brings its own XDG_STATE_HOME).
// The two verify-tool tests patch process.env, so they take turns (alone).
import { expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pidAlive } from "../src/core.js";
import { runCommand } from "../src/command.js";
import { concurrent as test, isolatedEnv, onCleanup, patient, scratchDir } from "./loop-fixture.js";

const bin = join(import.meta.dir, "../bin/roundhouse");
const base = isolatedEnv();
// Tests that patch process.env run one at a time; every other test passes its env explicitly.
let envTurn = Promise.resolve();
const alone = (fn) => { const run = envTurn.then(fn); envTurn = run.catch(() => {}); return run; };
// ok may be async and may throw (a status read that came back empty under load): both just retry until the deadline.
const until = async (what, ok, ms = 10_000) => {
	let last;
	for (const end = Date.now() + patient(ms); Date.now() < end; await Bun.sleep(25)) {
		try { if (await ok()) return; } catch (e) { last = e; }
	}
	throw new Error(`timed out waiting for ${what}${last ? `: ${last.message}` : ""}`);
};
// The committed check runs $VERIFY_BODY: verify takes no command, so a test's command reaches it through the env.
const bodyCheck = 'eval "$VERIFY_BODY"';
// A repo with config committed (unless unborn); verify reads its check from HEAD.
async function repo(config = { check: bodyCheck }, { unborn = false } = {}) {
	const dir = scratchDir("roundhouse-verify-");
	const procs = [];
	onCleanup(() => { for (const p of procs) try { process.kill(-p.pid, "SIGKILL"); } catch { try { p.kill("SIGKILL"); } catch {} } }); // before the dir goes
	await git({ dir }, "init", "-q", "-b", "main");
	writeFileSync(join(dir, ".roundhouse.json"), JSON.stringify(config));
	if (!unborn) {
		await git({ dir }, "add", ".roundhouse.json");
		await commit({ dir }, "check");
	}
	const order = () => (existsSync(join(dir, "order.log")) ? readFileSync(join(dir, "order.log"), "utf8").split("\n").filter(Boolean) : []);
	const status = async () => JSON.parse((await runCommand([bin, "status", "--json"], { cwd: dir, env: base })).out);
	const vdir = join(dir, ".git/roundhouse/verify");
	const feed = () => (existsSync(join(dir, ".git/roundhouse/feed.jsonl")) ? readFileSync(join(dir, ".git/roundhouse/feed.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
	return { dir, procs, order, status, vdir, feed, go: (name) => writeFileSync(join(dir, `go-${name}`), "") };
}
// A verify whose check (bodyCheck) logs enter/exit around a wait for the test's go-<name> file. detached: its own
// process group, so a test can kill just the verify process (pid) or the whole group (-pid).
function verify(r, name, { env = {}, args = ["--for", name], body } = {}) {
	const cmd = body ?? `echo enter-${name} >> order.log; until [ -e go-${name} ]; do sleep 0.02; done; echo exit-${name} >> order.log`;
	const p = Bun.spawn([bin, "verify", ...args], { cwd: r.dir, env: { ...base, VERIFY_BODY: cmd, ...env }, stdout: "pipe", stderr: "pipe", detached: true });
	r.procs.push(p);
	const res = { p, err: "" };
	res.done = (async () => { res.err = await new Response(p.stderr).text(); return p.exited; })();
	return res;
}
const session = (issue) => `${issue}-0f0e0d0c-1111-2222-3333-444455556666`;
const ticket = (r, pid) => readdirSync(r.vdir).some((n) => n.startsWith("wait-") && n.endsWith(`-${pid}.json`));
// The waiter's own "waiting for verification" feed line (written before it asks for a slot again): proof it ran the wait.
const said = (r, prefix) => r.feed().some((e) => e.text.startsWith(`${prefix}: waiting for verification`));
const markerCheck = "mkdir -p .evidence; printf 'run\\n' >> .evidence/runs.log";
async function git(r, ...args) {
	const p = await runCommand(["git", ...args], { cwd: r.dir });
	if (p.code) throw new Error(`git ${args.join(" ")}: ${p.err}`);
	if (args[0] === "rev-parse" && !p.out) throw new Error(`git ${args.join(" ")}: empty output`);
	return p.out;
}
const commit = (r, message) => git(r, "-c", "user.name=Verify Test", "-c", "user.email=verify@example.invalid", "commit", "-qm", message);
async function committedRepo(check = `${markerCheck}; ${bodyCheck}`) {
	const r = await repo({ check }, { unborn: true });
	writeFileSync(join(r.dir, ".gitignore"), ".evidence/\n");
	writeFileSync(join(r.dir, "tracked.txt"), "committed\n");
	await git(r, "add", ".");
	await commit(r, "fixture");
	return { ...r, check };
}
const invoke = (r, args = [], { cwd = r.dir, env = {} } = {}) => runCommand([bin, "verify", ...args], { cwd, env: { ...base, ...env } });
const runs = (r) => existsSync(join(r.dir, ".evidence/runs.log")) ? readFileSync(join(r.dir, ".evidence/runs.log"), "utf8").trim().split("\n") : [];
const resultFile = async (r, sha) => join(r.vdir, "results", `${sha ?? await git(r, "rev-parse", "HEAD")}.json`);
const result = async (r, sha) => JSON.parse(readFileSync(await resultFile(r, sha), "utf8"));

test("overlapping verifications enter the protected section one at a time; the waiter shows and says who holds it", async () => {
	const r = await repo()
	const a = verify(r, "a", { env: { ROUNDHOUSE_SESSION: session("i1") }, args: [] }); // a session's check: named by its issue
	await until("a to hold", () => r.order().includes("enter-a"));
	const b = verify(r, "b", { args: ["--for", "merge feat"] });
	await until("b to wait", async () => (await r.status()).verify.waiting.length === 1);
	const s = (await r.status()).verify;
	expect(s.holders[0]).toMatchObject({ for: "i1", issue: "i1", session: session("i1"), pid: a.p.pid });
	expect(s.waiting).toEqual([expect.objectContaining({ for: "merge feat", pid: b.p.pid, session: null, position: 1 })]);
	expect(s.holders[0].elapsedMs).toBeGreaterThanOrEqual(0);
	expect(s.waiting[0].elapsedMs).toBeGreaterThanOrEqual(0);
	const text = (await runCommand([bin, "status"], { cwd: r.dir, env: base })).out;
	expect(text).toContain(`Verification: i1 (pid ${a.p.pid}) runs the check · 0 min`);
	expect(text).toContain(`merge feat (pid ${b.p.pid}) waits for the check, 1st in line · 0 min · held by i1 (pid ${a.p.pid}) (0 min)`);
	await until("b to say it waits", () => said(r, "merge feat")); // not merely slow to start: it ran its wait
	expect(r.order()).toEqual(["enter-a"]); // b is held at the boundary, not merely slow
	r.go("a");
	await until("b to enter", () => r.order().includes("enter-b"));
	expect((await r.status()).verify).toMatchObject({ holders: [{ for: "merge feat" }], waiting: [] }); // the wait cleared when its check started
	r.go("b");
	expect(await a.done).toBe(0);
	expect(await b.done).toBe(0);
	expect(r.order()).toEqual(["enter-a", "exit-a", "enter-b", "exit-b"]);
	expect(b.err).toContain(`waiting for verification: 1st in line, held by i1 (pid ${a.p.pid})`);
	expect(r.feed().map((e) => [e.level, e.text.replace(/\d+s$/, "Ns")])).toEqual([
		["info", `merge feat: waiting for verification: 1st in line, held by i1 (pid ${a.p.pid})`],
		["info", "merge feat: verification starts after waiting Ns"],
	]);
	expect((await r.status()).verify).toMatchObject({ holders: [], waiting: [] });
	expect(readdirSync(r.vdir).sort()).toEqual(["key", "lock.0", "results"]);
});

// Arrival is the ticket's: each waiter is queued before the next starts.
async function queue(r, names) {
	const ws = {};
	for (const n of names) {
		ws[n] = verify(r, n);
		await until(`${n} to queue`, async () => (await r.status()).verify.waiting.some((w) => w.for === n));
		// no spacing sleep: a ticket's name is its arrival ms, and each next spawn starts after the last one was seen queued
	}
	return ws;
}

test("checks get the lock in the order they asked for it, each told its place in line", async () => {
	const r = await repo()
	verify(r, "h");
	await until("h to hold", () => r.order().includes("enter-h"));
	const names = ["w1", "w2", "w3", "w4", "w5"], ws = await queue(r, names);
	expect((await r.status()).verify.waiting.map((w) => [w.for, w.position])).toEqual(names.map((n, i) => [n, i + 1]));
	for (const n of ["h", ...names]) r.go(n); // every gate open at once: the queue alone decides who goes next
	for (const n of names) expect(await ws[n].done).toBe(0);
	expect(r.order()).toEqual(["h", ...names].flatMap((n) => [`enter-${n}`, `exit-${n}`]));
	expect(ws.w3.err).toContain(`waiting for verification: 3rd in line, held by h (pid `);
	expect(ws.w3.err).toContain("roundhouse verify: waiting for verification: 1st in line, held by "); // told again as its place changed
	expect(r.feed().some((e) => e.text.startsWith("w3: waiting for verification: 1st in line, held by "))).toBe(true);
	expect((await r.status()).verify).toMatchObject({ holders: [], waiting: [] });
}, 60_000);

test("a waiter that dies leaves the line without holding it up", async () => {
	const r = await repo()
	verify(r, "h");
	await until("h to hold", () => r.order().includes("enter-h"));
	const ws = await queue(r, ["w1", "w2", "w3", "w4"]);
	process.kill(-ws.w2.p.pid, "SIGKILL");
	await ws.w2.done;
	expect(ticket(r, ws.w2.p.pid)).toBe(true); // its ticket stays, but nobody counts it
	expect((await r.status()).verify.waiting.map((w) => [w.for, w.position])).toEqual([["w1", 1], ["w3", 2], ["w4", 3]]);
	for (const n of ["h", "w1", "w2", "w3", "w4"]) r.go(n);
	for (const n of ["w1", "w3", "w4"]) expect(await ws[n].done).toBe(0);
	expect(r.order()).toEqual(["h", "w1", "w3", "w4"].flatMap((n) => [`enter-${n}`, `exit-${n}`]));
}, 60_000);

// roundhouse merge's check (merge-to-main runs `verify --main --for "merge <branch>"`) lands work: it goes ahead of
// waiting session checks, never ahead of the holder.
const mergeCheck = (r, branch) => verify(r, `merge-${branch}`, { args: ["--main", "--for", `merge ${branch}`] });

test("a merge that asks after two session checks runs before them, as the holder exits; status shows it 1st in line", async () => {
	const r = await repo()
	verify(r, "h");
	await until("h to hold", () => r.order().includes("enter-h"));
	const ws = await queue(r, ["sa", "sb"]);
	const m = mergeCheck(r, "feat");
	await until("the merge to queue", async () => (await r.status()).verify.waiting.length === 3);
	expect((await r.status()).verify.waiting.map((w) => [w.for, w.position, w.merge ?? false])).toEqual([["merge feat", 1, true], ["sa", 2, false], ["sb", 3, false]]);
	const text = (await runCommand([bin, "status"], { cwd: r.dir, env: base })).out;
	expect(text.indexOf(`merge feat (pid ${m.p.pid}) waits for the check, 1st in line`)).toBeLessThan(text.indexOf("sa (pid "));
	expect(text).toContain("waits for the check, 2nd in line");
	await until("sa to be told it moved back", () => r.feed().some((e) => e.text.startsWith("sa: waiting for verification: 2nd in line")));
	// sa's move to 2nd place (above) is the observed signal that the waiters ran after the merge queued
	expect(r.order()).toEqual(["enter-h"]); // the holder is never interrupted
	for (const n of ["h", "merge-feat", "sa", "sb"]) r.go(n); // every gate open at once: the queue alone decides
	for (const w of [m, ws.sa, ws.sb]) expect(await w.done).toBe(0);
	expect(r.order()).toEqual(["h", "merge-feat", "sa", "sb"].flatMap((n) => [`enter-${n}`, `exit-${n}`]));
	expect(m.err).toContain("waiting for verification: 1st in line, held by h (pid ");
}, 60_000);

test("merges keep arrival order among themselves, both ahead of waiting session checks", async () => {
	const r = await repo()
	verify(r, "h");
	await until("h to hold", () => r.order().includes("enter-h"));
	const ws = await queue(r, ["s1"]);
	const m1 = mergeCheck(r, "one");
	await until("merge one to queue", async () => (await r.status()).verify.waiting.length === 2);
	// ticket ms ordering needs no spacing: merge two spawns only after merge one is seen queued
	const m2 = mergeCheck(r, "two");
	await until("merge two to queue", async () => (await r.status()).verify.waiting.length === 3);
	expect((await r.status()).verify.waiting.map((w) => [w.for, w.position])).toEqual([["merge one", 1], ["merge two", 2], ["s1", 3]]);
	for (const n of ["h", "merge-one", "merge-two", "s1"]) r.go(n);
	for (const w of [m1, m2, ws.s1]) expect(await w.done).toBe(0);
	expect(r.order()).toEqual(["h", "merge-one", "merge-two", "s1"].flatMap((n) => [`enter-${n}`, `exit-${n}`]));
}, 60_000);

test("status reports distinct hold and wait durations in text and JSON", async () => {
	const r = await repo(), now = Date.now();
	mkdirSync(r.vdir, { recursive: true });
	const put = (name, minutes) => writeFileSync(join(r.vdir, name), JSON.stringify({ pid: process.pid, for: name === "holder.0.json" ? "a2" : name, since: now - minutes * 60_000 }));
	put("holder.0.json", 4);
	put(`wait-${now}-${process.pid}.json`, 12);
	const state = (await r.status()).verify;
	expect(state.holders[0].elapsedMs).toBeGreaterThanOrEqual(4 * 60_000);
	expect(state.holders[0].elapsedMs).toBeLessThan(5 * 60_000);
	expect(state.waiting[0].elapsedMs).toBeGreaterThanOrEqual(12 * 60_000);
	expect(state.waiting[0].elapsedMs).toBeLessThan(13 * 60_000);
	const text = (await runCommand([bin, "status"], { cwd: r.dir, env: base })).out;
	expect(text).toContain("runs the check · 4 min");
	expect(text).toContain(`waits for the check, 1st in line · 12 min · held by a2 (pid ${process.pid}) (4 min)`);
});

test("work outside the boundary goes on: another repo's verification and roundhouse's other commands don't wait", async () => {
	const r = await repo(), other = await repo();
	verify(r, "a");
	await until("a to hold", () => r.order().includes("enter-a"));
	const o = verify(other, "o", { body: "echo ran-o >> order.log" });
	expect(await o.done).toBe(0);
	expect(other.order()).toEqual(["ran-o"]);
	expect((await r.status()).verify.holders[0].for).toBe("a"); // still holding, and status answered meanwhile
	expect(r.order()).toEqual(["enter-a"]);
	r.go("a");
});

test("a wait is bounded: giving up runs nothing, exits 75 naming the live holder, and leaves its lock alone", async () => {
	const r = await repo()
	const a = verify(r, "a");
	await until("a to hold", () => r.order().includes("enter-a"));
	const b = verify(r, "b", { env: { ROUNDHOUSE_VERIFY_TIMEOUT: "1" } });
	expect(await b.done).toBe(75);
	expect(b.err).toContain(`gave up after 1s waiting for verification, held by a (pid ${a.p.pid}); nothing ran`);
	expect(r.order()).toEqual(["enter-a"]);
	expect((await r.status()).verify).toMatchObject({ holders: [{ pid: a.p.pid }], waiting: [] });
	expect(r.feed().at(-1)).toMatchObject({ level: "warn", text: expect.stringContaining("b: gave up after 1s") });
	expect(await verify(r, "c", { args: ["--for", "c", "--timeout", "0"] }).done).toBe(75); // --timeout 0: a try that doesn't wait
	r.go("a");
	expect(await a.done).toBe(0);
	const d = verify(r, "d", { body: "echo ran-d >> order.log" });
	expect(await d.done).toBe(0);
	expect(r.order()).toEqual(["enter-a", "exit-a", "ran-d"]);
});

test("cancelling a wait ends it at once and clears it; cancelling the holder signals its command, which keeps the lock until it exits", async () => {
	const r = await repo()
	const trap = `trap 'echo term-a >> order.log; sleep 0.3; echo exit-a >> order.log; kill $!; exit 7' TERM; echo enter-a >> order.log; sleep 30 & wait`;
	const a = verify(r, "a", { body: trap });
	await until("a to hold", () => r.order().includes("enter-a"));
	const b = verify(r, "b");
	await until("b to wait", async () => (await r.status()).verify.waiting.length === 1);
	b.p.kill("SIGTERM");
	expect(await b.done).toBe(143);
	expect((await r.status()).verify.waiting).toEqual([]);
	expect(ticket(r, b.p.pid)).toBe(false);
	expect(r.feed().at(-1)).toMatchObject({ level: "warn", text: "b: verification cancelled (SIGTERM) while waiting; nothing ran" });
	const c = verify(r, "c", { body: "echo enter-c >> order.log" });
	await until("c to wait", async () => (await r.status()).verify.waiting.length === 1);
	a.p.kill("SIGTERM"); // the verify process only: it passes the signal on
	expect(await a.done).toBe(7);
	expect(await c.done).toBe(0);
	expect(r.order()).toEqual(["enter-a", "term-a", "exit-a", "enter-c"]); // c never ran beside a's cleanup
	expect((await r.status()).verify).toMatchObject({ holders: [], waiting: [] });
});

test("a holder or waiter killed outright frees the lock through the kernel, and its leftover records aren't reported", async () => {
	const r = await repo()
	const a = verify(r, "a");
	await until("a to hold", () => r.order().includes("enter-a"));
	const b = verify(r, "b");
	await until("b to wait", async () => (await r.status()).verify.waiting.length === 1);
	process.kill(-b.p.pid, "SIGKILL");
	await b.done;
	expect(ticket(r, b.p.pid)).toBe(true); // no exit handler ran
	expect((await r.status()).verify.waiting).toEqual([]); // but a dead waiter isn't shown
	const c = verify(r, "c", { body: "echo enter-c >> order.log" });
	await until("c to wait", async () => (await r.status()).verify.waiting.length === 1);
	expect(ticket(r, b.p.pid)).toBe(false); // c pruned it
	process.kill(-a.p.pid, "SIGKILL"); // the holder's whole group, as a drain's abort kills a main check
	await a.done;
	expect(await c.done).toBe(0);
	expect(r.order()).toEqual(["enter-a", "enter-c"]);
	expect(pidAlive(a.p.pid)).toBe(false);
	expect((await r.status()).verify).toMatchObject({ holders: [], waiting: [] });
	expect(readdirSync(r.vdir).sort()).toEqual(["key", "lock.0", "results"]);
});

test("a verify process killed alone doesn't free the lock while its command lives: its guard ends the command first", async () => {
	const r = await repo()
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
	await until("b to wait", async () => (await r.status()).verify.waiting.length === 1);
	expect((await r.status()).verify.holders[0]).toMatchObject({ pid: a.p.pid, for: "a" }); // its verify is gone, its guard holds on
	expect(r.order()).toEqual(["enter-a", "term-a"]);
	r.go("a");
	expect(await b.done).toBe(0);
	expect(r.order()).toEqual(["enter-a", "term-a", "exit-a", "enter-b"]); // b entered only after a's command exited
	expect(pidAlive(cmdPid)).toBe(false);
	expect(b.err).toContain("held by a");
	expect((await r.status()).verify).toMatchObject({ holders: [], waiting: [] });
});

test("another process can't release a live holder's lock: deleting its records changes nothing, and it isn't stolen", async () => {
	const r = await repo()
	verify(r, "a");
	await until("a to hold", () => r.order().includes("enter-a"));
	rmSync(join(r.vdir, "holder.0.json")); // all a third party could do short of deleting the lock file itself
	const b = verify(r, "b", { env: { ROUNDHOUSE_VERIFY_TIMEOUT: "1" } });
	expect(await b.done).toBe(75);
	expect(b.err).toContain("held by another process; nothing ran");
	expect(r.order()).toEqual(["enter-a"]);
	r.go("a");
});

test("the check's status comes through; it runs HEAD's check at the checkout root", async () => {
	const r = await committedRepo("pwd > .evidence/where.log; exit 3");
	const sub = join(r.dir, ".evidence/sub");
	mkdirSync(sub, { recursive: true });
	const p = await runCommand([bin, "verify"], { cwd: sub, env: base });
	expect(p.code).toBe(3);
	expect(readFileSync(join(r.dir, ".evidence/where.log"), "utf8").trim()).toBe(r.dir);
	expect((await runCommand([bin, "verify", "--bogus"], { cwd: r.dir, env: base })).code).toBe(2);
	expect((await runCommand([bin, "verify", "--timeout", "x"], { cwd: r.dir, env: base })).code).toBe(2);
	const none = await repo({});
	const q = await runCommand([bin, "verify"], { cwd: none.dir, env: base });
	expect(q.code).toBe(1);
	expect(q.err).toMatch(/\.roundhouse\.json at [0-9a-f]{8} has no check; nothing ran\.$/m);
});

test("a signed clean pass reuses across worktrees without touching the second checkout's marker; --fresh runs again", async () => {
	const r = await committedRepo(), sha = await git(r, "rev-parse", "HEAD");
	expect((await invoke(r, ["--for", "session check"], { env: { ROUNDHOUSE_SESSION: session("cache") } })).code).toBe(0);
	const observed = await result(r)
	expect(observed).toMatchObject({ sha, clean: true, check: r.check, command: ["sh", "-c", r.check], cwd: r.dir, configured: true,
		exit: 0, by: "session check", session: session("cache") });
	expect(observed.pid).toBeGreaterThan(0);
	expect(observed.run).toMatch(/^[0-9a-f-]{36}$/);
	expect(new Date(observed.at).toISOString()).toBe(observed.at);
	expect(observed.signature).toMatch(/^[0-9a-f]{64}$/);
	expect(statSync(join(r.vdir, "key")).mode & 0o777).toBe(0o600);
	const key = readFileSync(join(r.vdir, "key"));
	expect((await invoke(r)).code).toBe(0);
	expect(runs(r)).toEqual(["run"]);
	const dir = scratchDir("roundhouse-verify-worktree-");
	await git(r, "worktree", "add", "--detach", "-q", dir, sha);
	const other = { ...r, dir };
	mkdirSync(join(dir, ".evidence"));
	writeFileSync(join(dir, ".evidence/runs.log"), "untouched\n");
	const cached = await invoke(other)
	expect(cached.code).toBe(0);
	expect(cached.out).toContain(`check passed at ${sha} (run ${observed.at}, by session check); not rerun`);
	expect(runs(other)).toEqual(["untouched"]);
	expect(await result(r)).toEqual(observed);
	expect((await invoke(other, ["--fresh"])).code).toBe(0);
	expect(runs(other)).toEqual(["untouched", "run"]);
	expect((await result(r)).run).not.toBe(observed.run);
	expect(readFileSync(join(r.vdir, "key"))).toEqual(key);
});

test("a failed fresh run replaces a prior pass and is rerun until an observed success", async () => { const r = await committedRepo(`${markerCheck}; if [ -e .evidence/fail ]; then exit 7; fi`)
	expect((await invoke(r)).code).toBe(0);
	writeFileSync(join(r.dir, ".evidence/fail"), "");
	expect((await invoke(r, ["--fresh"])).code).toBe(7);
	expect(await result(r)).toMatchObject({ exit: 7, clean: true });
	expect((await invoke(r)).code).toBe(7);
	expect(runs(r)).toHaveLength(3);
	rmSync(join(r.dir, ".evidence/fail"));
	expect((await invoke(r)).code).toBe(0);
	expect((await invoke(r)).code).toBe(0);
	expect(runs(r)).toHaveLength(4); });

for (const dirty of ["tracked", "untracked"]) test(`${dirty} dirty runs never reuse or preserve an earlier reusable pass`, async () => { const r = await committedRepo()
	expect((await invoke(r)).code).toBe(0);
	const file = join(r.dir, dirty === "tracked" ? "tracked.txt" : "untracked.txt");
	writeFileSync(file, "dirty\n");
	expect((await invoke(r)).code).toBe(0);
	expect(await result(r)).toMatchObject({ clean: false, exit: 0 });
	expect((await invoke(r)).code).toBe(0);
	expect(runs(r)).toHaveLength(3);
	if (dirty === "tracked") writeFileSync(file, "committed\n");
	else rmSync(file);
	expect((await invoke(r)).code).toBe(0);
	expect((await result(r)).clean).toBe(true);
	expect((await invoke(r)).code).toBe(0);
	expect(runs(r)).toHaveLength(4); });

test("a check that dirties its checkout after starting clean is never reusable", async () => { const r = await committedRepo(`${markerCheck}; printf dirty > produced.txt`)
	expect((await invoke(r)).code).toBe(0);
	expect(await result(r)).toMatchObject({ clean: false, exit: 0 });
	rmSync(join(r.dir, "produced.txt"));
	expect((await invoke(r)).code).toBe(0);
	expect(runs(r)).toHaveLength(2);
	expect((await result(r)).clean).toBe(false); });

test("a check that changes only HEAD cannot sign a clean pass for its original SHA", async () => { const r = await committedRepo(`${markerCheck}; if [ -e .evidence/move-head ]; then git update-ref HEAD "$(cat .evidence/move-head)"; fi`)
	const old = await git(r, "rev-parse", "HEAD")
	await git(r, "-c", "user.name=Verify Test", "-c", "user.email=verify@example.invalid", "commit", "--allow-empty", "-qm", "same tree, new SHA");
	const sha = await git(r, "rev-parse", "HEAD")
	mkdirSync(join(r.dir, ".evidence"));
	writeFileSync(join(r.dir, ".evidence/move-head"), old);
	expect((await invoke(r)).code).toBe(0);
	expect(await git(r, "rev-parse", "HEAD")).toBe(old);
	expect(await result(r, sha)).toMatchObject({ sha, clean: false, exit: 0 });
	rmSync(join(r.dir, ".evidence/move-head"));
	await git(r, "update-ref", "HEAD", sha);
	expect((await invoke(r)).code).toBe(0);
	expect(runs(r)).toHaveLength(2);
	expect((await result(r)).clean).toBe(true); });

test("default verification reads the committed check, not an edited working-copy policy", async () => { const r = await committedRepo()
	writeFileSync(join(r.dir, ".roundhouse.json"), JSON.stringify({ check: "exit 29" }));
	expect((await invoke(r)).code).toBe(0);
	expect(runs(r)).toEqual(["run"]);
	expect(await result(r)).toMatchObject({ check: r.check, configured: true, clean: false });
	writeFileSync(join(r.dir, ".roundhouse.json"), JSON.stringify({ check: r.check }));
	expect((await invoke(r)).code).toBe(0);
	expect((await invoke(r)).code).toBe(0);
	expect(runs(r)).toHaveLength(2); });

test("another SHA and a changed committed check both require their own observed run", async () => { const r = await committedRepo()
	expect((await invoke(r)).code).toBe(0);
	const old = await result(r)
	await git(r, "-c", "user.name=Verify Test", "-c", "user.email=verify@example.invalid", "commit", "--allow-empty", "-qm", "different SHA");
	writeFileSync(await resultFile(r), JSON.stringify(old)); // an intact signature is not evidence for a different SHA
	expect((await invoke(r)).code).toBe(0);
	expect(runs(r)).toHaveLength(2);
	const check = `${markerCheck}; printf 'changed\\n' >> .evidence/runs.log`;
	writeFileSync(join(r.dir, ".roundhouse.json"), JSON.stringify({ check }));
	await git(r, "add", ".roundhouse.json");
	await commit(r, "different check");
	expect((await invoke(r)).code).toBe(0);
	expect((await result(r)).check).toBe(check);
	expect(runs(r)).toEqual(["run", "run", "run", "changed"]); });

test("a command is refused: verify exits 2 naming the configured check and runs nothing, even with the lock free", async () => { const r = await committedRepo()
	for (const args of [["--", "sh", "-c", "touch .evidence/ran"], ["--for", "bench", "--fresh", "--", "bun", "bench.mjs"], ["--"]]) {
		const p = await invoke(r, args)
		expect(p.code).toBe(2);
		expect(p.err).toContain(`roundhouse verify runs only the configured check, \`${r.check}\` in .roundhouse.json, and takes no command; nothing ran.`);
	}
	const main = await invoke(r, ["--main", "--", "true"])
	expect(main.code).toBe(2);
	expect(main.err).toContain(`\`${r.check}\` in .roundhouse.json on main`);
	expect(existsSync(join(r.dir, ".evidence"))).toBe(false);
	expect(existsSync(r.vdir)).toBe(false); // no lock taken, no wait, no record
});

test("--main runs the check committed on main, reusable only when it equals HEAD's", async () => { const r = await committedRepo()
	await git(r, "switch", "-qc", "feat");
	writeFileSync(join(r.dir, ".roundhouse.json"), JSON.stringify({ check: "exit 9" }));
	await git(r, "add", ".roundhouse.json");
	await commit(r, "weaker check");
	expect((await invoke(r)).code).toBe(9);
	expect((await invoke(r, ["--main"])).code).toBe(0);
	expect(await result(r)).toMatchObject({ check: r.check, configured: false, clean: true });
	expect((await invoke(r, ["--main"])).code).toBe(0);
	expect(runs(r)).toEqual(["run", "run"]); // not reused: main's check isn't this commit's
});

test("missing or malformed committed checks fail usefully and run nothing", async () => { const r = await committedRepo()
	await git(r, "rm", "-q", ".roundhouse.json");
	await commit(r, "no check");
	expect((await invoke(r)).err).toContain("can't read .roundhouse.json at");
	writeFileSync(join(r.dir, ".roundhouse.json"), "{broken");
	await git(r, "add", ".roundhouse.json");
	await commit(r, "invalid policy");
	const invalid = await invoke(r)
	expect(invalid.code).toBe(1);
	expect(invalid.err).toContain("isn't valid JSON");
	expect(runs(r)).toEqual([]);
	const unborn = await repo({ check: "exit 99" }, { unborn: true })
	const u = await invoke(unborn)
	expect(u.code).toBe(1);
	expect(u.err).toContain("HEAD has no committed .roundhouse.json check; nothing ran.");
	expect(existsSync(unborn.vdir)).toBe(false); });

test("hand-written, malformed, and tampered pid/run/check records cannot claim an observed pass", async () => { const r = await committedRepo()
	mkdirSync(join(r.vdir, "results"), { recursive: true });
	writeFileSync(await resultFile(r), JSON.stringify({ sha: await git(r, "rev-parse", "HEAD"), clean: true, check: r.check, command: ["sh", "-c", r.check],
		cwd: r.dir, configured: true, exit: 0, at: new Date().toISOString(), by: "hand-written", pid: process.pid,
		run: "00000000-0000-4000-8000-000000000000", session: null, signature: "0".repeat(64) }));
	expect((await invoke(r)).code).toBe(0);
	let count = 1;
	for (const tamper of [
		(rec) => { const { signature: _, ...unsigned } = rec; return JSON.stringify(unsigned); },
		() => "{not-json",
		(rec) => JSON.stringify({ ...rec, pid: rec.pid + 1 }),
		(rec) => JSON.stringify({ ...rec, run: "00000000-0000-4000-8000-000000000000" }),
		(rec) => JSON.stringify({ ...rec, check: `${rec.check}; : forged` }),
		(rec) => JSON.stringify({ ...rec, signature: "0".repeat(64) }),
	]) {
		writeFileSync(await resultFile(r), tamper(await result(r)));
		const run = await invoke(r)
		expect(run.code).toBe(0);
		expect(runs(r)).toHaveLength(++count);
	}
	expect((await invoke(r)).code).toBe(0);
	expect(runs(r)).toHaveLength(count); });

test("a queued duplicate rechecks the signed result after taking the lock", async () => {
	const r = await committedRepo(`${markerCheck}; until [ -e .evidence/go ]; do sleep 0.02; done`)
	const a = verify(r, "first");
	await until("the first configured check to start", () => runs(r).length === 1);
	const b = verify(r, "duplicate");
	await until("the duplicate to wait", async () => (await r.status()).verify.waiting.length === 1);
	writeFileSync(join(r.dir, ".evidence/go"), "");
	expect(await a.done).toBe(0);
	expect(await b.done).toBe(0);
	expect(runs(r)).toEqual(["run"]);
	expect(await result(r)).toMatchObject({ by: "first", pid: a.p.pid, clean: true });
	expect((await r.status()).verify).toMatchObject({ holders: [], waiting: [] });
});

test("a queued default check refreshes HEAD and policy instead of reusing its pre-wait snapshot", async () => {
	const r = await committedRepo()
	const holder = verify(r, "holder", { body: "mkdir -p .evidence; echo held > .evidence/held; until [ -e .evidence/go ]; do sleep 0.02; done" });
	await until("the holder to start", () => existsSync(join(r.dir, ".evidence/held")));
	const p = Bun.spawn([bin, "verify", "--for", "queued default"], { cwd: r.dir, env: base, stdout: "pipe", stderr: "pipe", detached: true });
	r.procs.push(p);
	const err = new Response(p.stderr).text();
	await until("the default check to wait", async () => (await r.status()).verify.waiting.length === 1);
	const check = `${markerCheck}; printf 'new-policy\\n' >> .evidence/runs.log`;
	writeFileSync(join(r.dir, ".roundhouse.json"), JSON.stringify({ check }));
	await git(r, "add", ".roundhouse.json");
	await commit(r, "queued policy changed");
	const sha = await git(r, "rev-parse", "HEAD")
	writeFileSync(join(r.dir, ".evidence/go"), "");
	expect(await holder.done).toBe(0);
	expect(await p.exited).toBe(0);
	expect(await err).toContain("waiting for verification: 1st in line, held by holder");
	expect(runs(r)).toEqual(["run", "run", "new-policy"]); // the holder's run, then the new policy's
	expect(await result(r)).toMatchObject({ sha, check, clean: true, configured: true, by: "queued default" });
});

test("an existing clean pass can be reused without waiting behind a running check", async () => {
	const r = await committedRepo()
	expect((await invoke(r)).code).toBe(0);
	const holder = verify(r, "unrelated", { args: ["--for", "unrelated", "--fresh"], body: "mkdir -p .evidence; echo held > .evidence/held; until [ -e .evidence/go ]; do sleep 0.02; done" });
	await until("the unrelated command to hold", () => existsSync(join(r.dir, ".evidence/held")));
	const cached = await invoke(r, ["--timeout", "0"])
	expect(cached.code).toBe(0);
	expect(cached.out).toContain("not rerun");
	expect(runs(r)).toEqual(["run", "run"]); // the first pass, and the fresh holder's
	writeFileSync(join(r.dir, ".evidence/go"), "");
	expect(await holder.done).toBe(0);
});

test("the hold is the run: as the check exits its holder.json goes and the waiting request starts, before the result is recorded", async () => {
	const r = await repo()
	// a's verify records its result through this git, which stalls `git status` once a's check has exited
	const shim = scratchDir("roundhouse-verify-git-");
	writeFileSync(join(shim, "git"), `#!/bin/sh\nif [ "$1" = status ] && [ -e ${shim}/exited ]; then until [ -e ${shim}/release ]; do sleep 0.02; done; fi\nexec ${Bun.which("git")} "$@"\n`, { mode: 0o755 });
	const a = verify(r, "a", { env: { PATH: `${shim}:${process.env.PATH}` }, body: `echo enter-a >> order.log; until [ -e go-a ]; do sleep 0.02; done; echo exit-a >> order.log; touch ${shim}/exited` });
	await until("a to hold", () => r.order().includes("enter-a"));
	expect((await r.status()).verify.holders[0]).toMatchObject({ for: "a", pid: a.p.pid });
	const b = verify(r, "b");
	await until("b to wait", async () => (await r.status()).verify.waiting.length === 1);
	r.go("a");
	await until("b to enter", () => r.order().includes("enter-b"));
	expect(pidAlive(a.p.pid)).toBe(true); // a's verify is still recording: the hold ended with its check, not with it
	expect((await r.status()).verify).toMatchObject({ holders: [{ for: "b", pid: b.p.pid }], waiting: [] });
	writeFileSync(join(shim, "release"), "");
	expect(await a.done).toBe(0);
	r.go("b");
	expect(await b.done).toBe(0);
	expect(r.order()).toEqual(["enter-a", "exit-a", "enter-b", "exit-b"]);
	expect((await r.status()).verify).toMatchObject({ holders: [], waiting: [] });
});

test("a second call queues behind the requests already waiting, even when the lock comes free before they wake", async () => {
	const r = await repo(), env = { ROUNDHOUSE_SESSION: session("s1") };
	const a = verify(r, "a", { env, args: [] });
	await until("a to hold", () => r.order().includes("enter-a"));
	const b = verify(r, "b");
	await until("b to wait", async () => (await r.status()).verify.waiting.length === 1);
	process.kill(-b.p.pid, "SIGSTOP"); // b can't take the lock the moment it frees: only its turn holds its place
	r.go("a");
	expect(await a.done).toBe(0);
	const again = verify(r, "again", { env, args: [] }); // the same session's next run
	await until("the second call to wait", async () => (await r.status()).verify.waiting.length === 2);
	await until("the second call to say it waits", () => said(r, "s1")); // only `again` says anything: a took the lock silently
	expect(r.order()).toEqual(["enter-a", "exit-a"]); // the lock is free, but b waited first
	expect((await r.status()).verify.waiting.map((w) => w.pid)).toEqual([b.p.pid, again.p.pid]);
	process.kill(-b.p.pid, "SIGCONT");
	await until("b to enter", () => r.order().includes("enter-b"));
	r.go("b"); r.go("again");
	expect(await b.done).toBe(0);
	expect(await again.done).toBe(0);
	expect(r.order()).toEqual(["enter-a", "exit-a", "enter-b", "exit-b", "enter-again", "exit-again"]);
});

// ── checks: { concurrent, scope } ────────────────────────────────────────────────────────────
test("checks.concurrent 2 runs two checks at once and queues the third until one finishes, naming both holders", async () => {
	const r = await repo({ check: bodyCheck, checks: { concurrent: 2 } })
	const a = verify(r, "a");
	await until("a to hold", () => r.order().includes("enter-a"));
	const b = verify(r, "b");
	await until("b to run beside a", () => r.order().includes("enter-b"));
	const c = verify(r, "c");
	await until("c to wait", async () => (await r.status()).verify.waiting.length === 1);
	await until("c to say it waits", () => said(r, "c"));
	expect(r.order()).toEqual(["enter-a", "enter-b"]); // c is held at the boundary, not merely slow
	expect((await r.status()).verify).toMatchObject({ scope: "repo", concurrent: 2, holders: [{ for: "a", slot: 0, pid: a.p.pid }, { for: "b", slot: 1, pid: b.p.pid }], waiting: [{ for: "c", position: 1 }] });
	const text = (await runCommand([bin, "status"], { cwd: r.dir, env: base })).out;
	expect(text).toContain(`c (pid ${c.p.pid}) waits for the check, 1st in line · 0 min · 2 of 2 slots held: a (pid ${a.p.pid}) (0 min), b (pid ${b.p.pid}) (0 min)`);
	r.go("b");
	await until("c to take b's slot", () => r.order().includes("enter-c"));
	expect(r.order()).toEqual(["enter-a", "enter-b", "exit-b", "enter-c"]);
	expect((await r.status()).verify.holders.map((h) => [h.for, h.slot])).toEqual([["a", 0], ["c", 1]]);
	r.go("a"); r.go("c");
	for (const w of [a, b, c]) expect(await w.done).toBe(0);
	expect(c.err).toContain(`waiting for verification: 1st in line, 2 of 2 slots held: a (pid ${a.p.pid}), b (pid ${b.p.pid})`);
	expect(r.feed().map((e) => e.text)).toContain(`c: waiting for verification: 1st in line, 2 of 2 slots held: a (pid ${a.p.pid}), b (pid ${b.p.pid})`);
	expect(readdirSync(r.vdir).sort()).toEqual(["key", "lock.0", "lock.1", "results"]);
});

test("machine scope shares the slots across repos, and a wait names the other repo's holder; repo scope runs them together", async () => {
	const state = scratchDir("roundhouse-state-");
	const env = { XDG_STATE_HOME: state };
	const machine = { check: bodyCheck, checks: { scope: "machine", concurrent: 1 } };
	const r1 = await repo(machine), r2 = await repo(machine), name1 = basename(r1.dir);
	const status2 = async () => JSON.parse((await runCommand([bin, "status", "--json"], { cwd: r2.dir, env: { ...base, ...env } })).out).verify;
	const a = verify(r1, "a", { env: { ...env, ROUNDHOUSE_SESSION: session("ab12") }, args: [] });
	await until("a to hold", () => r1.order().includes("enter-a"));
	const b = verify(r2, "b", { env });
	await until("b to wait for r1's check", async () => (await status2()).waiting.length === 1);
	await until("b to say it waits", () => said(r2, "b"));
	expect(r2.order()).toEqual([]);
	expect((await status2())).toMatchObject({ scope: "machine", concurrent: 1, repo: basename(r2.dir), holders: [{ repo: name1, issue: "ab12", slot: 0, pid: a.p.pid }], waiting: [{ for: "b", repo: basename(r2.dir), position: 1 }] });
	const text = (await runCommand([bin, "status"], { cwd: r2.dir, env: { ...base, ...env } })).out;
	expect(text).toContain(`Verification: ${name1} ab12 (pid ${a.p.pid}) runs the check · 0 min; b (pid ${b.p.pid}) waits for the check, 1st in line · 0 min · held by ${name1} ab12 (pid ${a.p.pid}) (0 min)`);
	r1.go("a");
	await until("b to enter", () => r2.order().includes("enter-b"));
	r2.go("b");
	expect(await a.done).toBe(0);
	expect(await b.done).toBe(0);
	expect(b.err).toContain(`waiting for verification: 1st in line, held by ${name1} ab12 (pid ${a.p.pid})`);
	expect(r2.feed().map((e) => e.text)).toContain(`b: waiting for verification: 1st in line, held by ${name1} ab12 (pid ${a.p.pid})`);
	expect(readdirSync(join(state, "roundhouse/verify")).filter((n) => n.startsWith("lock"))).toEqual(["lock.0"]);
	expect(readdirSync(r1.vdir).sort()).toEqual(["key", "results"]); // signed results stay per repo
	// repo scope (the default), same state dir: each repo has its own slot, so both run at once
	const r3 = await repo(), r4 = await repo();
	const c = verify(r3, "c", { env }), d = verify(r4, "d", { env });
	await until("both to run", () => r3.order().includes("enter-c") && r4.order().includes("enter-d"));
	r3.go("c"); r4.go("d");
	expect(await c.done).toBe(0);
	expect(await d.done).toBe(0);
});

test("a holder of slot 1 of 2 killed outright: its guard stops its command, the slot frees for a waiter, and every lock file stays", async () => {
	const r = await repo({ check: bodyCheck, checks: { concurrent: 2 } })
	const a = verify(r, "a");
	await until("a to hold", () => r.order().includes("enter-a"));
	const trap = `trap 'echo term-b >> order.log; exit 7' TERM; echo $$ > b.pid; echo enter-b >> order.log; sleep 30 & wait`;
	const b = verify(r, "b", { body: trap });
	await until("b to hold", () => r.order().includes("enter-b"));
	expect((await r.status()).verify.holders.map((h) => [h.for, h.slot])).toEqual([["a", 0], ["b", 1]]);
	const c = verify(r, "c", { body: "echo enter-c >> order.log" });
	await until("c to wait", async () => (await r.status()).verify.waiting.length === 1);
	const cmdPid = Number(readFileSync(join(r.dir, "b.pid"), "utf8"));
	b.p.kill("SIGKILL"); // b's verify process only: its guard stops the command
	await b.p.exited;
	expect(await c.done).toBe(0);
	expect(r.order()).toEqual(["enter-a", "enter-b", "term-b", "enter-c"]); // c entered only after b's command exited
	expect(pidAlive(cmdPid)).toBe(false);
	expect((await r.status()).verify).toMatchObject({ holders: [{ for: "a", slot: 0, pid: a.p.pid }], waiting: [] }); // a kept its slot throughout
	expect(readdirSync(r.vdir).filter((n) => n.startsWith("lock")).sort()).toEqual(["lock.0", "lock.1"]);
	r.go("a");
	expect(await a.done).toBe(0);
});

test("a bad committed checks runs nothing, naming each bad part", async () => { const r = await repo({ check: "echo ran >> order.log", checks: { concurrent: 0, scope: "galaxy" } })
	const p = await invoke(r)
	expect(p.code).toBe(1);
	expect(p.err).toContain('roundhouse verify: .roundhouse.json: checks.concurrent 0 must be a positive integer; checks.scope "galaxy" must be repo or machine; nothing ran.');
	expect(r.order()).toEqual([]); });

test("a check that outlives checks.timeout is terminated with its children and exits 124; the slot frees and no pass is left for the commit", async () => {
	const r = await repo({ check: bodyCheck, checks: { timeout: 1 } })
	const a = verify(r, "a", { body: "echo $$ > a.pid; sleep 30 & echo $! > sleeper.pid; wait" });
	expect(await a.done).toBe(124);
	expect(a.err).toContain("outlived checks.timeout (1s)");
	expect(pidAlive(Number(readFileSync(join(r.dir, "sleeper.pid"), "utf8")))).toBe(false);
	expect(pidAlive(Number(readFileSync(join(r.dir, "a.pid"), "utf8")))).toBe(false);
	expect(readdirSync(r.vdir).filter((n) => n.startsWith("holder"))).toEqual([]);
	expect((await r.status()).verify).toMatchObject({ holders: [], waiting: [] });
	expect(r.feed().at(-1)).toMatchObject({ level: "warn", text: "a: the check outlived checks.timeout (1s) and was terminated" });
	expect((await result(r)).exit).toBe(124); // recorded as a failure: merge, which needs exit 0, stops on it
	const b = verify(r, "b", { body: "echo ran-b >> order.log" }); // not reused: it runs, and a check inside the timeout passes
	expect(await b.done).toBe(0);
	expect(r.order()).toEqual(["ran-b"]);
	expect((await result(r)).exit).toBe(0);
});

test("a check that ignores TERM is KILLed after the grace, and a check inside checks.timeout is untouched", async () => {
	const r = await repo({ check: bodyCheck, checks: { timeout: 30 } })
	expect(await verify(r, "fast", { body: "exit 3" }).done).toBe(3);
	const bad = await repo({ check: bodyCheck, checks: { timeout: 1 } })
	const stubborn = verify(bad, "s", { body: "trap '' TERM; echo ready >> order.log; while :; do sleep 0.1; done" });
	expect(await stubborn.done).toBe(124);
}, 40_000);

// omp/verify.js, the sessions' verify tool, driven as omp drives it: its factory gets a stand-in pi, its execute an
// AbortSignal and onUpdate. It runs the real roundhouse verify with this process's env, so the env is set per test.
async function verifyTool(env) {
	const saved = { ...process.env };
	for (const k of Object.keys(process.env)) if (/^(ROUNDHOUSE_|KATA_|XDG_)/.test(k)) delete process.env[k];
	Object.assign(process.env, isolatedEnv(env));
	const chain = () => ({ optional: chain, describe: chain });
	let tool = null;
	try { (await import("../omp/verify.js")).default({ zod: { object: (o) => o, boolean: chain }, registerTool: (t) => { tool = t; } }); }
	finally { if (!tool) restore(saved); }
	return tool && { tool, restore: () => restore(saved) };
}
function restore(saved) {
	for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
	Object.assign(process.env, saved);
}
const call = (tool, r, params = {}) => {
	const updates = [], abort = new AbortController();
	const res = tool.execute("t1", params, abort.signal, (u) => updates.push(u.content[0].text), { cwd: r.dir });
	res.catch(() => {}); // awaited by the test
	return { res, updates, abort };
};
const wait = (body) => `${body ?? ""} echo enter-t >> order.log; until [ -e go-t ]; do sleep 0.02; done; echo exit-t >> order.log`;

test("the verify tool waits its turn saying its place, then returns the check's result; a failing check is a tool error; an evaluator has no tool", () => alone(async () => {
	expect(await verifyTool({ KATA_AUTHOR: "evaluator" })).toBe(null);
	const r = await repo()
	verify(r, "h");
	await until("h to hold", () => r.order().includes("enter-h"));
	const t = await verifyTool({ KATA_AUTHOR: "generator", ROUNDHOUSE_SESSION: session("i7"), VERIFY_BODY: wait() });
	try {
		expect(t.tool).toMatchObject({ name: "verify", loadMode: "essential" });
		const c = call(t.tool, r);
		await until("the tool to wait", async () => (await r.status()).verify.waiting.some((w) => w.session === session("i7"))); // the watch's waiting-in-line test
		await until("its place to show", () => c.updates.length > 0);
		expect(c.updates[0]).toStartWith("roundhouse verify: waiting for verification: 1st in line, held by h (pid ");
		r.go("h");
		await until("its check to run", () => r.order().includes("enter-t"));
		expect((await r.status()).verify.holders).toMatchObject([{ issue: "i7", session: session("i7") }]);
		r.go("t");
		const ok = await c.res;
		expect(ok.details).toEqual({ exit: 0 });
		expect(ok.content[0].text).toStartWith("the check passed: roundhouse verify exited 0\n");
		process.env.VERIFY_BODY = "echo the-failure-says-this; exit 3";
		const failed = call(t.tool, r, { fresh: true });
		await expect(failed.res).rejects.toThrow("the check failed: roundhouse verify exited 3\nthe-failure-says-this");
	} finally { t.restore(); }
}));

test("aborting the verify tool ends its wait, or its check's process group, and the next waiter goes on", () => alone(async () => {
	const r = await repo()
	verify(r, "h");
	await until("h to hold", () => r.order().includes("enter-h"));
	const t = await verifyTool({ KATA_AUTHOR: "generator", ROUNDHOUSE_SESSION: session("i8"), VERIFY_BODY: wait("echo $$ > t.pid;") });
	try {
		const queued = call(t.tool, r);
		await until("the tool to wait", async () => (await r.status()).verify.waiting.length === 1);
		queued.abort.abort();
		await expect(queued.res).rejects.toThrow("cancelled: roundhouse verify ended");
		expect(readdirSync(r.vdir).filter((n) => n.startsWith("wait-"))).toEqual([]); // its ticket went with it
		r.go("h");
		await until("h to finish", () => r.order().includes("exit-h"));
		const running = call(t.tool, r);
		await until("its check to run", () => r.order().includes("enter-t"));
		const w = verify(r, "w", { body: "echo enter-w >> order.log" });
		await until("w to wait", async () => (await r.status()).verify.waiting.length === 1);
		const cmdPid = Number(readFileSync(join(r.dir, "t.pid"), "utf8"));
		running.abort.abort();
		await expect(running.res).rejects.toThrow("cancelled: roundhouse verify ended (exit 143)");
		expect(pidAlive(cmdPid)).toBe(false);
		expect(await w.done).toBe(0); // the next waiter proceeds
		expect(r.order()).toEqual(["enter-h", "exit-h", "enter-t", "enter-w"]);
		expect(readdirSync(r.vdir).filter((n) => /^(wait-|holder\.)/.test(n))).toEqual([]);
	} finally { t.restore(); }
}));
