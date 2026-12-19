// roundhouse verify (src/publish/verify.ts): the repo's verification lock and signed check reuse, in three parts.
// 1. What verify decides (who is next in line, what a waiter is told, when a wait gives up, what a signal and
//    checks.timeout do, what a queued check reuses): startVerify in this process with every effect a fake, on a fake
//    clock (verifyWorld in test/support/verify-harness.js). No process starts and no real time passes, so machine load can't
//    fail them.
// 2. What it signs and reuses: the same, one call after another, each check an effect the test gives it on the real
//    files and the git model (test/support/git-model.js), so a check can dirty its checkout or move HEAD as a real one can.
// 3. What only a process shows: real `roundhouse verify` processes in temp repos, for the kernel dropping a dead
//    holder's lock, the guard, signals reaching the check's process group, and the sessions' verify tool. Ordering
//    comes from instrumented commands, never elapsed time; their waits are the only real-time deadlines here.
// Every test is concurrent: its repos are scratchDir()s and its verify processes die with onCleanup, so nothing is
// shared but `base` (repo scope keeps its state in each repo; a world brings its own XDG_STATE_HOME).
// The two verify-tool tests patch process.env, so they take turns (alone).
import { expect } from "bun:test";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readTimes, TIMES_CAP, timesFile } from "../../../src/publish/check-times.ts";
import { verifyState } from "../../../src/publish/checks.ts";
import { LOCK_TOOL_NEXT, LOCK_TOOLS, NO_LOCK_TOOL, NO_SHELL, SHELL_NEXT } from "../../../src/runtime/platform.ts";
import { pidAlive } from "../../../src/runtime/process.ts";
import { startVerify } from "../../../src/publish/verify.ts";
import { fileLock } from "../../../src/runtime/file-lock.ts";
import { runCommand } from "../../../src/runtime/command.ts";
import { main as statusMain } from "../../../src/status/status.ts";
import { git as realGit } from "../../support/git.js";
import { concurrent as test, exitOf, isolatedEnv, needs, onCleanup, scratchDir, until as poll, within } from "../../support/loop-fixture.js";
import { bothPlatforms, verifyWorld } from "../../support/verify-harness.js";
import { identify, stateDirOf } from "../../support/identity.js";

const bin = join(import.meta.dir, "../../../bin/roundhouse");
const base = isolatedEnv();
const session = (issue) => `${issue}-0f0e0d0c-1111-2222-3333-444455556666`;
const ticket = (r, pid) => readdirSync(r.vdir).some((n) => n.startsWith("wait-") && n.endsWith(`-${pid}.json`));
// The waiter's own "waiting for verification" feed line (written before it asks for a slot again): proof it ran the wait.
const said = (r, prefix) => r.feed().some((e) => e.text.startsWith(`${prefix}: waiting for verification`));
const bothWays = (names) => names.flatMap((n) => [`enter-${n}`, `exit-${n}`]);

// ── 1. what verify decides: in-process, every effect a fake, on a fake clock ─────────────────
// Each check is ended by the test as soon as it is seen running, so the queue alone decides who runs next. Each test of
// parts 1 and 2 runs twice: as on macOS and Linux, and with the platform set to Windows (decision: bothPlatforms).
const decision = bothPlatforms(test);
async function drain(w, r, vs) {
	for (const v of vs) {
		await w.until(`${v.name} to run`, () => r.order.includes(`enter-${v.name}`));
		v.exit();
	}
	for (const v of vs) expect(await w.ended(v)).toBe(0);
}
async function holding(w, r, name = "h", opts) {
	const v = w.verify(r, name, opts);
	await w.until(`${name} to hold`, () => r.order.includes(`enter-${name}`));
	return v;
}

decision("checks get the lock in the order they asked for it, each told its place in line", async () => {
	const w = verifyWorld(), r = w.repo(), h = await holding(w, r);
	const names = ["w1", "w2", "w3", "w4", "w5"], ws = await w.queue(r, names);
	expect((await w.status(r)).verify.waiting.map((x) => [x.for, x.position])).toEqual(names.map((n, i) => [n, i + 1]));
	await w.pass(60); // w1 has just looked at the lock: the next four looks are w2's to w5's, who must leave a free lock to w1
	await drain(w, r, [h, ...names.map((n) => ws[n])]);
	expect(r.order).toEqual(bothWays(["h", ...names]));
	expect(ws.w3.err).toContain(`waiting for verification: 3rd in line, held by h (pid ${h.pid})`);
	expect(ws.w3.err).toContain("roundhouse verify: waiting for verification: 1st in line, held by "); // told again as its place changed
	expect(r.feed().some((e) => e.text.startsWith("w3: waiting for verification: 1st in line, held by "))).toBe(true);
	expect(r.line()).toMatchObject({ holders: [], waiting: [] });
});

decision("a dead waiter's ticket holds no place in line", async () => {
	const w = verifyWorld(), r = w.repo(), h = await holding(w, r);
	const ws = await w.queue(r, ["w1", "w3", "w4"]);
	// a waiter killed outright leaves its ticket: the oldest one here, of a pid nothing has
	writeFileSync(join(r.vdir, "wait-1-4999999.json"), JSON.stringify({ pid: 4_999_999, for: "w2", since: 1 }));
	expect((await w.status(r)).verify.waiting.map((x) => [x.for, x.position])).toEqual([["w1", 1], ["w3", 2], ["w4", 3]]);
	await drain(w, r, [h, ws.w1, ws.w3, ws.w4]);
	expect(r.order).toEqual(bothWays(["h", "w1", "w3", "w4"]));
	expect(ticket(r, 4_999_999)).toBe(true); // nobody who was already in line removes it
	await drain(w, r, [w.verify(r, "next")]);
	expect(ticket(r, 4_999_999)).toBe(false); // the next verify to start prunes it
});

// roundhouse merge's check (src/publish/merge.ts asks for `verify --main --for "merge <branch>"`) lands work: it goes ahead of
// waiting session checks, never ahead of the holder.
const mergeCheck = (w, r, branch) => w.verify(r, `merge-${branch}`, { args: ["--main", "--for", `merge ${branch}`] });

decision("a merge that asks after two session checks runs before them, as the holder exits; status shows it 1st in line", async () => {
	const w = verifyWorld(), r = w.repo(), h = await holding(w, r);
	const ws = await w.queue(r, ["sa", "sb"]);
	const m = mergeCheck(w, r, "feat");
	await w.until("the merge to queue", () => r.waiting().length === 3);
	expect((await w.status(r)).verify.waiting.map((x) => [x.for, x.position, x.merge ?? false])).toEqual([["merge feat", 1, true], ["sa", 2, false], ["sb", 3, false]]);
	const text = await w.status(r, []);
	expect(text.indexOf(`merge feat (pid ${m.pid}) waits for the check, 1st in line`)).toBeLessThan(text.indexOf("sa (pid "));
	expect(text).toContain("waits for the check, 2nd in line");
	await w.until("sa to be told it moved back", () => r.feed().some((e) => e.text.startsWith("sa: waiting for verification: 2nd in line")));
	expect(r.order).toEqual(["enter-h"]); // the holder is never interrupted
	await drain(w, r, [h, m, ws.sa, ws.sb]);
	expect(r.order).toEqual(bothWays(["h", "merge-feat", "sa", "sb"]));
	expect(m.err).toContain(`waiting for verification: 1st in line, held by h (pid ${h.pid})`);
});

decision("merges keep arrival order among themselves, both ahead of waiting session checks", async () => {
	const w = verifyWorld(), r = w.repo(), h = await holding(w, r);
	const ws = await w.queue(r, ["s1"]);
	const m1 = mergeCheck(w, r, "one");
	await w.until("merge one to queue", () => r.waiting().length === 2);
	const m2 = mergeCheck(w, r, "two");
	await w.until("merge two to queue", () => r.waiting().length === 3);
	expect((await w.status(r)).verify.waiting.map((x) => [x.for, x.position])).toEqual([["merge one", 1], ["merge two", 2], ["s1", 3]]);
	await drain(w, r, [h, m1, m2, ws.s1]);
	expect(r.order).toEqual(bothWays(["h", "merge-one", "merge-two", "s1"]));
});

decision("back-to-back merges start ahead of a waiting session check at most 3 times; then it runs before later merges", async () => {
	const w = verifyWorld(), r = w.repo(), h = await holding(w, r);
	const ws = await w.queue(r, ["s1"]), all = { h, s1: ws.s1 };
	const bumped = () => r.waiting().find((x) => x.for === "s1")?.bumped ?? 0;
	for (let i = 1; i <= 5; i++) {
		all[`merge-m${i}`] = mergeCheck(w, r, `m${i}`);
		await w.until(`merge m${i} to queue`, () => r.waiting().some((x) => x.for === `merge m${i}`));
		// a merge arrives while each check runs: end whichever runs, and let the next one start
		const run = r.order.filter((e) => e.startsWith("enter-")).map((e) => e.slice(6)).find((n) => !r.order.includes(`exit-${n}`));
		const entered = r.order.length;
		all[run].exit();
		await w.until("the next check to start", () => r.order.slice(entered).some((e) => e.startsWith("enter-")));
		if (i <= 3) await w.until(`s1 to count merge m${i}`, () => bumped() === i);
	}
	await drain(w, r, [all["merge-m4"], all["merge-m5"]]);
	expect(await w.ended(ws.s1)).toBe(0);
	expect(r.order).toEqual(bothWays(["h", "merge-m1", "merge-m2", "merge-m3", "s1", "merge-m4", "merge-m5"]));
});

// A merge writes its holder file as it takes the slot and again once its check has started: a waiter that looks at the
// line in between still counts that merge once, so a session check is passed by MERGE_BUMPS merges, not fewer.
decision("a waiter that looks at the line between a merge's two holder writes counts that merge once", async () => {
	const w = verifyWorld(), r = w.repo(), h = await holding(w, r);
	const ws = await w.queue(r, ["s1"]), m = mergeCheck(w, r, "one");
	await w.until("the merge to queue", () => r.waiting().length === 2);
	const bumped = () => r.waiting().find((x) => x.for === "s1")?.bumped ?? 0;
	const holderFile = join(r.vdir, "holder.0.json");
	let open = null;
	m.stall = () => { // the merge's first git call once it holds the slot waits for the test: its check hasn't started
		if (open || !existsSync(holderFile) || JSON.parse(readFileSync(holderFile, "utf8")).pid !== m.pid) return;
		return new Promise((res) => { open = res; });
	};
	h.exit();
	await w.until("the merge to hold the slot before its check starts", () => !!open);
	await w.pass(1000); // s1 looks at the line five times meanwhile
	expect(bumped()).toBe(1);
	open();
	await w.until("the merge's check to run", () => r.order.includes("enter-merge-one"));
	await w.pass(1000);
	expect(bumped()).toBe(1);
	await drain(w, r, [m, ws.s1]);
	expect(r.order).toEqual(bothWays(["h", "merge-one", "s1"]));
});

decision("a ticket whose heartbeat stopped holds no place even while its pid lives again; the next verify prunes it", async () => {
	const w = verifyWorld(), r = w.repo(), h = await holding(w, r);
	const ws = await w.queue(r, ["w1"]);
	// a waiter killed outright, its pid since reused by a live process: only its stale heartbeat tells
	const reused = w.pid(), at = w.clock.now() - 120_000;
	writeFileSync(join(r.vdir, `wait-${at}-${reused}.json`), JSON.stringify({ pid: reused, for: "dead", since: at, seen: at }));
	expect((await w.status(r)).verify.waiting.map((x) => x.for)).toEqual(["w1"]);
	await drain(w, r, [h, ws.w1]);
	expect(ticket(r, reused)).toBe(true);
	await drain(w, r, [w.verify(r, "next")]);
	expect(ticket(r, reused)).toBe(false);
});

// The loop's main check (--for "main check"): after every waiting merge and session check, unless it has waited
// MAIN_CHECK_PATIENCE (checks.test.js) or main is recorded failing (checks.json has a repair).
const mainCheck = (w, r) => w.verify(r, "mc", { args: ["--for", "main check"] });

decision("a main check that asked first runs after session checks that asked later; each is told the place the order gives", async () => {
	const w = verifyWorld(), r = w.repo(), h = await holding(w, r);
	const mc = mainCheck(w, r);
	await w.until("the main check to queue", () => r.waiting().length === 1);
	await w.pass(30);
	const ws = await w.queue(r, ["s1", "s2"]);
	expect((await w.status(r)).verify.waiting.map((x) => [x.for, x.position])).toEqual([["s1", 1], ["s2", 2], ["main check", 3]]);
	const text = await w.status(r, []);
	expect(text).toContain(`main check (pid ${mc.pid}) waits for the check, 3rd in line`);
	expect(text).toContain("s1 (pid ");
	await w.until("the main check to be told its place", () => r.feed().some((e) => e.text.startsWith("main check: waiting for verification: 3rd in line")));
	expect(mc.err).toContain("waiting for verification: 1st in line"); // as it asked, before anyone else did
	expect(mc.err).toContain("waiting for verification: 3rd in line");
	await drain(w, r, [h, ws.s1, ws.s2, mc]);
	expect(r.order).toEqual(bothWays(["h", "s1", "s2", "mc"]));
});

decision("while main is recorded failing, a main check runs before session checks that asked earlier, beside the merges", async () => {
	const w = verifyWorld(), r = w.repo(), h = await holding(w, r);
	mkdirSync(r.state, { recursive: true });
	writeFileSync(join(r.state, "checks.json"), JSON.stringify({ results: {}, broken: { sha: r.head, at: 1 }, repair: { sha: r.head, issue: "fix0" } }));
	const ws = await w.queue(r, ["s1"]);
	const m = mergeCheck(w, r, "feat");
	await w.until("the merge to queue", () => r.waiting().length === 2);
	await w.pass(30);
	const mc = mainCheck(w, r);
	await w.until("the main check to queue", () => r.waiting().length === 3);
	expect((await w.status(r)).verify.waiting.map((x) => [x.for, x.position])).toEqual([["merge feat", 1], ["main check", 2], ["s1", 3]]);
	await drain(w, r, [h, m, mc, ws.s1]);
	expect(r.order).toEqual(bothWays(["h", "merge-feat", "mc", "s1"]));
	// main ok (the repair gone): the same arrival order puts it last
	rmSync(join(r.state, "checks.json"));
	const h2 = await holding(w, r, "h2"), s2 = await w.queue(r, ["s2"]), mc2 = w.verify(r, "mc2", { args: ["--for", "main check"] });
	await w.until("the second main check to queue", () => r.waiting().length === 2);
	expect((await w.status(r)).verify.waiting.map((x) => [x.for, x.position])).toEqual([["s2", 1], ["main check", 2]]);
	await drain(w, r, [h2, s2.s2, mc2]);
});

decision("work outside the boundary goes on: another repo's verification doesn't wait", async () => {
	const w = verifyWorld(), r = w.repo(), other = w.repo(), a = await holding(w, r, "a");
	await drain(w, other, [w.verify(other, "o")]);
	expect(other.order).toEqual(bothWays(["o"]));
	expect((await w.status(r)).verify.holders[0].for).toBe("a"); // still holding
	expect(r.order).toEqual(["enter-a"]);
	await drain(w, r, [a]);
});

decision("a wait is bounded: giving up runs nothing, exits 75 naming the live holder, and leaves its lock alone", async () => {
	const w = verifyWorld(), r = w.repo(), a = await holding(w, r, "a");
	const asked = w.clock.now();
	const b = w.verify(r, "b", { env: { ROUNDHOUSE_VERIFY_TIMEOUT: "1" } });
	expect(await w.ended(b)).toBe(75);
	expect(w.clock.now() - asked).toBe(1000); // the clock's second, not a moment more: it looks every 200 ms
	expect(b.err).toContain(`gave up after 1s waiting for verification, held by a (pid ${a.pid}); nothing ran`);
	expect(r.order).toEqual(["enter-a"]);
	expect(r.line()).toMatchObject({ holders: [{ pid: a.pid }], waiting: [] });
	expect(r.feed().at(-1)).toMatchObject({ level: "warn", text: expect.stringContaining("b: gave up after 1s") });
	const now = w.clock.now();
	expect(await w.ended(w.verify(r, "c", { args: ["--for", "c", "--timeout", "0"] }))).toBe(75); // --timeout 0: a try that doesn't wait
	expect(w.clock.now()).toBe(now);
	await drain(w, r, [a, w.verify(r, "d")]);
	expect(r.order).toEqual(bothWays(["a", "d"]));
});

decision("a slot's lock that fails (an exit other than 0 and 75, or no lock tool at all) runs nothing and says it couldn't take a verification slot", async () => {
	const w = verifyWorld(), r = w.repo();
	w.lockFails = { code: 9 };
	const a = w.verify(r, "a");
	expect(await w.ended(a)).toBe(1);
	expect(a.err).toMatch(/roundhouse verify: couldn't take a verification slot in \S+ \(\S+ exited 9\); nothing ran\./);
	w.lockFails = { error: "no lockf or flock on PATH." };
	const b = w.verify(r, "b");
	expect(await w.ended(b)).toBe(1);
	expect(b.err).toContain("roundhouse verify: couldn't take a verification slot: no lockf or flock on PATH. Nothing ran.");
	expect(r.order).toEqual([]);
	expect(r.line().holders).toEqual([]);
});

// The holder is in another repo of the machine-scope line, with a long checks.timeout, so its own timeout never frees the slot first.
decision("a wait's default bound follows checks.timeout: max(1800 s, 1.5 × it); the env var and --timeout still win", async () => {
	const w = verifyWorld(), line = { scope: "machine", concurrent: 1 };
	const holder = w.repo({ check: "the check", checks: { ...line, timeout: 100_000 } }), h = await holding(w, holder, "h");
	for (const [timeout, wait, extra] of [[2400, 3600, {}], [1200, 1800, {}], [2400, 60, { env: { ROUNDHOUSE_VERIFY_TIMEOUT: "60" } }], [2400, 7, { args: ["--for", "t", "--timeout", "7"] }]]) {
		const r = w.repo({ check: "the check", checks: { ...line, timeout } }), asked = w.clock.now();
		const b = w.verify(r, "b", extra);
		await w.pass(wait * 1000 - 1000);
		expect(b.code).toBeUndefined(); // still waiting a second before its bound
		expect(await w.ended(b)).toBe(75);
		expect(w.clock.now() - asked).toBe(wait * 1000);
		expect(b.err).toContain(`gave up after ${wait}s waiting for verification`);
	}
	await drain(w, holder, [h]);
});

decision("cancelling a wait ends it at once and clears it; cancelling the holder signals its command, which keeps the lock until it exits", async () => {
	const w = verifyWorld(), r = w.repo(), a = await holding(w, r, "a", { stubborn: true }); // a's command traps TERM and cleans up first
	const b = w.verify(r, "b");
	await w.until("b to say it waits", () => said(r, "b"));
	b.signal("SIGTERM");
	expect(await w.ended(b)).toBe(143);
	expect(r.waiting()).toEqual([]);
	expect(ticket(r, b.pid)).toBe(false);
	expect(r.feed().at(-1)).toMatchObject({ level: "warn", text: "b: verification cancelled (SIGTERM) while waiting; nothing ran" });
	const c = w.verify(r, "c");
	await w.until("c to say it waits", () => said(r, "c"));
	a.signal("SIGTERM"); // the verify only: it passes the signal on
	for (let looks = 0; looks < 10; looks++) { await w.settle(); w.clock.next(); } // c looks again and again meanwhile
	expect(a.signals).toEqual(["SIGTERM"]);
	expect(a.code).toBe(undefined);
	expect(r.line().holders).toMatchObject([{ for: "a", pid: a.pid }]);
	expect(r.order).toEqual(["enter-a"]); // c never runs beside a's cleanup
	a.exit(7);
	expect(await w.ended(a)).toBe(7);
	await drain(w, r, [c]);
	expect(r.order).toEqual(bothWays(["a", "c"]));
	expect(r.line()).toMatchObject({ holders: [], waiting: [] });
});

decision("a signal before verify has anything of its own ends it with 128+n and leaves nothing behind", async () => {
	const w = verifyWorld(), r = w.repo(), a = w.verify(r, "a");
	a.signal("SIGTERM"); // still reading the repo
	expect(await w.ended(a)).toBe(143);
	expect(r.order).toEqual([]);
	expect(existsSync(r.vdir)).toBe(false);
});

decision("a queued duplicate rechecks the signed result after taking the lock", async () => {
	const w = verifyWorld(), r = w.repo(undefined, { clean: true }), a = await holding(w, r, "first");
	const b = w.verify(r, "duplicate");
	await w.until("the duplicate to wait", () => r.waiting().length === 1);
	a.exit();
	expect(await w.ended(a)).toBe(0);
	expect(await w.ended(b)).toBe(0);
	expect(r.order).toEqual(bothWays(["first"])); // the duplicate's check never ran
	expect(b.out).toContain(`check passed at ${r.head} (run ${r.result().at}, by first); not rerun`);
	expect(r.result()).toMatchObject({ by: "first", pid: a.pid, clean: true, exit: 0 });
	expect(r.line()).toMatchObject({ holders: [], waiting: [] });
});

decision("a queued default check refreshes HEAD and policy instead of reusing its pre-wait snapshot", async () => {
	const w = verifyWorld(), r = w.repo(undefined, { clean: true }), holder = await holding(w, r, "holder");
	const q = w.verify(r, "queued", { args: ["--for", "queued default"] });
	await w.until("the default check to wait", () => r.waiting().length === 1);
	const sha = r.commitConfig({ check: "the new check" });
	await drain(w, r, [holder, q]);
	expect(holder.command).toBe("the check");
	expect(q.command).toBe("the new check");
	expect(q.err).toContain("waiting for verification: 1st in line, held by holder");
	expect(r.result()).toMatchObject({ sha, check: "the new check", clean: true, configured: true, by: "queued default" });
});

decision("an existing clean pass can be reused without waiting behind a running check", async () => {
	const w = verifyWorld(), r = w.repo(undefined, { clean: true });
	await drain(w, r, [w.verify(r, "first")]);
	const holder = await holding(w, r, "unrelated", { args: ["--for", "unrelated", "--fresh"] });
	const cached = w.verify(r, "cached", { args: ["--timeout", "0"] });
	expect(await w.ended(cached)).toBe(0);
	expect(cached.out).toContain("not rerun");
	expect(r.order).toEqual([...bothWays(["first"]), "enter-unrelated"]); // the first pass, and the fresh holder's
	await drain(w, r, [holder]);
});

decision("the hold is the run: as the check exits its holder.json goes and the waiting request starts, before the result is recorded", async () => {
	const w = verifyWorld(), r = w.repo(), a = await holding(w, r, "a");
	expect((await w.status(r)).verify.holders[0]).toMatchObject({ for: "a", pid: a.pid });
	const b = w.verify(r, "b");
	await w.until("b to wait", () => r.waiting().length === 1);
	// a records its result through git status, which stalls from here on
	let release;
	const stalled = new Promise((done) => { release = done; });
	a.stall = (args) => (args[0] === "status" ? stalled : null);
	a.exit();
	await w.until("b to enter", () => r.order.includes("enter-b"));
	expect(a.code).toBe(undefined); // a is still recording: the hold ended with its check, not with it
	expect(existsSync(join(r.vdir, "results"))).toBe(true);
	expect(readdirSync(join(r.vdir, "results"))).toEqual([]);
	expect((await w.status(r)).verify).toMatchObject({ holders: [{ for: "b", pid: b.pid }], waiting: [] });
	release();
	expect(await w.ended(a)).toBe(0);
	await drain(w, r, [b]);
	expect(r.order).toEqual(bothWays(["a", "b"]));
	expect(r.line()).toMatchObject({ holders: [], waiting: [] });
});

decision("a second call queues behind the requests already waiting, even when the lock comes free before they wake", async () => {
	const w = verifyWorld(), r = w.repo(), env = { ROUNDHOUSE_SESSION: session("s1") };
	const a = await holding(w, r, "a", { env, args: [] });
	const b = w.verify(r, "b");
	await w.until("b to say it waits", () => said(r, "b"));
	a.exit(); // b's next look at the lock is a timer away: only its turn holds its place
	await w.settle();
	expect(a.code).toBe(0);
	const again = w.verify(r, "again", { env, args: [] }); // the same session's next run
	await w.settle();
	expect(r.order).toEqual(bothWays(["a"])); // the lock is free, but b waited first
	expect(r.waiting().map((x) => x.pid)).toEqual([b.pid, again.pid]);
	expect(r.feed().some((e) => e.text.startsWith("s1: waiting for verification: 2nd in line"))).toBe(true); // only `again` says it: a took the lock silently
	await drain(w, r, [b, again]);
	expect(r.order).toEqual(bothWays(["a", "b", "again"]));
});

// ── checks: { concurrent, scope, timeout } ───────────────────────────────────────────────────
decision("checks.concurrent 2 runs two checks at once and queues the third until one finishes, naming both holders", async () => {
	const w = verifyWorld(), r = w.repo({ check: "the check", checks: { concurrent: 2 } });
	const a = await holding(w, r, "a"), b = await holding(w, r, "b"); // b runs beside a
	const c = w.verify(r, "c");
	await w.until("c to say it waits", () => said(r, "c"));
	expect(r.order).toEqual(["enter-a", "enter-b"]); // c is held at the boundary
	expect((await w.status(r)).verify).toMatchObject({ scope: "repo", concurrent: 2, holders: [{ for: "a", slot: 0, pid: a.pid }, { for: "b", slot: 1, pid: b.pid }], waiting: [{ for: "c", position: 1 }] });
	expect(await w.status(r, [])).toContain(`c (pid ${c.pid}) waits for the check, 1st in line · 0 min · 2 of 2 slots held: a (pid ${a.pid}) (0 min), b (pid ${b.pid}) (0 min)`);
	b.exit();
	await w.until("c to take b's slot", () => r.order.includes("enter-c"));
	expect(r.order).toEqual(["enter-a", "enter-b", "exit-b", "enter-c"]);
	expect((await w.status(r)).verify.holders.map((h) => [h.for, h.slot])).toEqual([["a", 0], ["c", 1]]);
	a.exit(); c.exit();
	for (const v of [a, b, c]) expect(await w.ended(v)).toBe(0);
	expect(c.err).toContain(`waiting for verification: 1st in line, 2 of 2 slots held: a (pid ${a.pid}), b (pid ${b.pid})`);
	expect(r.feed().map((e) => e.text)).toContain(`c: waiting for verification: 1st in line, 2 of 2 slots held: a (pid ${a.pid}), b (pid ${b.pid})`);
});

decision("the user config's checks apply where main's .roundhouse/config.json leaves them out; a project leaf keeps the others and a project value wins", async () => {
	const w = verifyWorld(), userFile = join(w.env.HOME, ".config/roundhouse/config.json");
	mkdirSync(join(w.env.HOME, ".config/roundhouse"), { recursive: true });
	writeFileSync(userFile, JSON.stringify({ checks: { concurrent: 2 } }));
	for (const checks of [undefined, { scope: "repo" }]) {
		const r = w.repo({ check: "the check", ...(checks && { checks }) });
		const a = await holding(w, r, "a"), b = await holding(w, r, "b"); // two slots, from the user config alone
		expect((await w.status(r)).verify).toMatchObject({ scope: "repo", concurrent: 2 });
		a.exit(); b.exit();
		for (const v of [a, b]) expect(await w.ended(v)).toBe(0);
	}
	const own = w.repo({ check: "the check", checks: { concurrent: 1 } });
	const a = await holding(w, own, "a"), b = w.verify(own, "b");
	await w.until("b to wait behind a", () => said(own, "b"));
	expect(own.order).toEqual(["enter-a"]);
	a.exit();
	await drain(w, own, [b]);
	writeFileSync(userFile, JSON.stringify({ checks: { concurrent: 0 } }));
	const bad = await w.invoke(w.repo(), ["--for", "x"]);
	expect(bad.code).not.toBe(0);
	expect(bad.err).toContain(`roundhouse verify: ${userFile}: checks.concurrent 0 must be a positive integer; nothing ran.`);
});

decision("machine scope shares the slots across repos, and a wait names the other repo's holder; repo scope runs them together", async () => {
	const w = verifyWorld(), machine = { check: "the check", checks: { scope: "machine", concurrent: 1 } };
	const r1 = w.repo(machine), r2 = w.repo(machine);
	const a = await holding(w, r1, "a", { env: { ROUNDHOUSE_SESSION: session("ab12") }, args: [] });
	const b = w.verify(r2, "b");
	await w.until("b to wait for r1's check", () => r2.waiting(w.slots).length === 1);
	await w.until("b to say it waits", () => said(r2, "b"));
	expect(r2.order).toEqual([]);
	expect((await w.status(r2)).verify).toMatchObject({ scope: "machine", concurrent: 1, repo: r2.name, holders: [{ repo: r1.name, issue: "ab12", slot: 0, pid: a.pid }], waiting: [{ for: "b", repo: r2.name, position: 1 }] });
	expect(await w.status(r2, [])).toContain(`Verification: ${r1.name} ab12 (pid ${a.pid}) runs the check · 0 min; b (pid ${b.pid}) waits for the check, 1st in line · 0 min · held by ${r1.name} ab12 (pid ${a.pid}) (0 min)`);
	a.exit();
	await w.until("b to enter", () => r2.order.includes("enter-b"));
	b.exit();
	expect(await w.ended(a)).toBe(0);
	expect(await w.ended(b)).toBe(0);
	expect(b.err).toContain(`waiting for verification: 1st in line, held by ${r1.name} ab12 (pid ${a.pid})`);
	expect(r2.feed().map((e) => e.text)).toContain(`b: waiting for verification: 1st in line, held by ${r1.name} ab12 (pid ${a.pid})`);
	expect(readdirSync(w.slots)).toEqual(["lock.0"]); // the tickets and holder files were the machine's, and are gone; lockf's file stays
	expect(readdirSync(r1.vdir).sort()).toEqual(["key", "results"]); // signed results stay per repo
	// repo scope (the default), same state dir: each repo has its own slot, so both run at once
	const r3 = w.repo(), r4 = w.repo();
	const c = await holding(w, r3, "c"), d = await holding(w, r4, "d");
	await drain(w, r3, [c]);
	await drain(w, r4, [d]);
});

decision("a first check in a fresh repo creates the project's verify directory and the machine-scope one with mode 0700", async () => {
	const w = verifyWorld(), r = w.repo({ check: "the check", checks: { scope: "machine", concurrent: 1 } });
	const mode = (dir) => statSync(dir).mode & 0o777;
	expect(existsSync(r.vdir)).toBe(false);
	expect(existsSync(w.slots)).toBe(false);
	await drain(w, r, [await holding(w, r, "a")]);
	expect([mode(r.state), mode(r.vdir), mode(w.slots), mode(join(w.slots, ".."))]).toEqual([0o700, 0o700, 0o700, 0o700]);
});

decision("a bad committed checks runs nothing, naming each bad part", async () => {
	const w = verifyWorld(), r = w.repo({ check: "the check", checks: { concurrent: 0, scope: "galaxy" } });
	const p = w.verify(r, "p");
	expect(await w.ended(p)).toBe(1);
	expect(p.err).toContain('roundhouse verify: .roundhouse/config.json: checks.concurrent 0 must be a positive integer; checks.scope "galaxy" must be repo or machine; nothing ran.');
	expect(r.order).toEqual([]);
});

decision("a precheck runs at once while a full check holds its slot and another waits; two prechecks of one repo never run at once", async () => {
	const w = verifyWorld(), r = w.repo({ check: "the check", precheck: "the precheck" }), line = join(r.vdir, "pre");
	const pre = (name) => w.verify(r, name, { args: ["--pre", "--for", name] });
	const h = await holding(w, r, "h");
	const { c } = await w.queue(r, ["c"]); // a full check waiting behind h
	const p1 = pre("p1");
	await w.until("p1 to run beside h", () => r.order.includes("enter-p1"));
	expect([h.command, p1.command]).toEqual(["the check", "the precheck"]);
	expect(p1.err).toContain("roundhouse verify: precheck `the precheck`, not the check");
	const p2 = pre("p2");
	await w.until("p2 to wait", () => r.waiting(line).some((x) => x.pid === p2.pid));
	await w.pass(1000);
	expect(r.order).toEqual(["enter-h", "enter-p1"]);
	expect(p2.err).toContain(`roundhouse verify: waiting for the precheck: 1st in line, held by p1 (pid ${p1.pid})`);
	p1.exit();
	await w.until("p2 to run", () => r.order.includes("enter-p2"));
	p2.exit();
	h.exit();
	await w.until("c to run", () => r.order.includes("enter-c"));
	c.exit();
	for (const v of [h, c, p1, p2]) expect(await w.ended(v)).toBe(0);
	expect(r.order).toEqual(["enter-h", "enter-p1", "exit-p1", "enter-p2", "exit-p2", "exit-h", "enter-c", "exit-c"]);
	expect(r.line(line)).toMatchObject({ holders: [], waiting: [] });
});

decision("a check that outlives checks.timeout is terminated and exits 124; the slot frees and no pass is left for the commit", async () => {
	const w = verifyWorld(), r = w.repo({ check: "the check", checks: { timeout: 60 } });
	const a = await holding(w, r, "a"), started = w.clock.now();
	expect(await w.ended(a)).toBe(124);
	expect(w.clock.now() - started).toBe(60_000);
	expect(a.signals).toEqual(["SIGTERM"]); // to its process group; it went, so no KILL followed
	expect(a.err).toContain("outlived checks.timeout (60s)");
	expect(r.order).toEqual(["enter-a", "term-a"]);
	expect(r.line()).toMatchObject({ holders: [], waiting: [] });
	expect(r.feed().at(-1)).toMatchObject({ level: "warn", text: "a: the check outlived checks.timeout (60s) and was terminated" });
	expect(r.result().exit).toBe(124); // recorded as a failure: merge, which needs exit 0, stops on it
	await drain(w, r, [w.verify(r, "b")]); // not reused: it runs, and a check inside the timeout passes
	expect(r.result().exit).toBe(0);
});

decision("with no checks.timeout in .roundhouse/config.json a check is terminated at the 1200 s default and verify exits 124", async () => {
	const w = verifyWorld(), r = w.repo({ check: "the check" });
	const a = await holding(w, r, "a"), started = w.clock.now();
	expect(await w.ended(a)).toBe(124);
	expect(w.clock.now() - started).toBe(1_200_000);
	expect(a.signals).toEqual(["SIGTERM"]);
	expect(a.err).toContain("outlived checks.timeout (1200s)");
	expect(r.result().exit).toBe(124); // no pass stands for the commit
});

decision("a configured checks.timeout replaces the 1200 s default, longer or shorter", async () => {
	const w = verifyWorld();
	const longer = w.repo({ check: "the check", checks: { timeout: 3600 } });
	const l = await holding(w, longer, "l"), started = w.clock.now();
	await w.pass(1_300_000); // past the default: still running
	expect(l.signals).toEqual([]);
	l.exit();
	expect(await w.ended(l)).toBe(0);
	const shorter = w.repo({ check: "the check", checks: { timeout: 30 } });
	const s = await holding(w, shorter, "s"), t0 = w.clock.now();
	expect(await w.ended(s)).toBe(124);
	expect(w.clock.now() - t0).toBe(30_000);
	expect(started).toBeLessThan(t0);
});

decision("a check that ignores TERM is KILLed 10 s on, and a check inside checks.timeout is untouched", async () => {
	const w = verifyWorld(), r = w.repo({ check: "the check", checks: { timeout: 60 } });
	const fast = await holding(w, r, "fast");
	fast.exit(3);
	expect(await w.ended(fast)).toBe(3);
	expect(fast.signals).toEqual([]);
	const stubborn = await holding(w, r, "s", { stubborn: true }), started = w.clock.now();
	expect(await w.ended(stubborn)).toBe(124);
	expect(stubborn.signals).toEqual(["SIGTERM", "SIGKILL"]);
	expect(w.clock.now() - started).toBe(70_000);
	expect(r.order).toEqual([...bothWays(["fast"]), "enter-s", "kill-s"]);
});

decision("two first checks at once both run: one that finds the signing key just created waits for its 32 bytes", async () => {
	const w = verifyWorld(), r = w.repo({ check: "the check", checks: { concurrent: 2 } });
	mkdirSync(r.vdir, { recursive: true });
	writeFileSync(join(r.vdir, "key"), ""); // another first check's, created, its key not yet written
	const a = w.verify(r, "a"), b = w.verify(r, "b");
	await w.pass(500);
	expect(r.order).toEqual([]); // both hold a slot and wait for the key
	const key = Buffer.alloc(32, 7);
	writeFileSync(join(r.vdir, "key"), key);
	await drain(w, r, [a, b]);
	expect(r.order.filter((e) => e.startsWith("enter-")).sort()).toEqual(["enter-a", "enter-b"]);
	expect(readFileSync(join(r.vdir, "key"))).toEqual(key);
});

decision("a signing key still incomplete 5 s after another check created it ends verify with exit 1; nothing ran", async () => {
	const w = verifyWorld(), r = w.repo();
	mkdirSync(r.vdir, { recursive: true });
	writeFileSync(join(r.vdir, "key"), "");
	const q = await w.invoke(r, ["--for", "a"]);
	expect(q.code).toBe(1);
	expect(q.err).toContain("is still incomplete after 5s; nothing ran.");
	expect(r.order).toEqual([]);
});

decision("a user checks.timeout of -1 under the project's checks.timeout of 600 verifies: what's validated is what applies", async () => {
	const w = verifyWorld(), r = w.repo({ check: "the check", checks: { timeout: 600 } });
	mkdirSync(join(w.env.HOME, ".config/roundhouse"), { recursive: true });
	writeFileSync(join(w.env.HOME, ".config/roundhouse/config.json"), JSON.stringify({ checks: { timeout: -1 } }));
	const q = await w.invoke(r, [], { effect: () => 0 });
	expect(q.err).toBe("");
	expect(q.code).toBe(0);
	expect(r.order).toEqual(bothWays(["verify"]));
});

decision("on Windows with no sh on PATH or in Git for Windows' folder, verify exits 1 saying it can't run sh and naming Git for Windows; nothing ran", async () => {
	const w = verifyWorld(), r = w.repo();
	const q = await w.invoke(r, [], { platform: "win32", env: { PATH: "" } });
	expect(q.code).toBe(1);
	expect(q.err).toBe(`roundhouse verify: can't run sh: ${NO_SHELL}. ${SHELL_NEXT} Nothing ran.`);
	expect(q.err).toContain("Git for Windows");
	expect(r.order).toEqual([]);
});

test("on Windows the slot's lock holder is the check's guard: told the check's pid, named as the holder's guard while it runs, and released as the check exits", async () => {
	const w = verifyWorld({ platform: "win32" }), r = w.repo(), v = await holding(w, r);
	expect(v.guarded).toBe(v.check.pid);
	const [h] = (await w.status(r)).verify.holders;
	expect(h).toMatchObject({ pid: v.pid, for: "h" });
	expect([h.guard === v.pid, w.alive(h.guard)]).toEqual([false, true]);
	v.exit();
	expect(await w.ended(v)).toBe(0);
	expect(w.alive(h.guard)).toBe(false);
});

// ── the check-times record: <git common dir>/roundhouse/times.jsonl ──────────────────────────
const times = (r) => readTimes(timesFile(r.state));
const iso = (t) => new Date(t).toISOString();

decision("a pass, a fail and a timed-out run each leave one times.jsonl entry: its kind, when it asked, its wait in line, its run time and outcome", async () => {
	const w = verifyWorld(), r = w.repo({ check: "the check", checks: { timeout: 60 } });
	const t0 = w.clock.now(), a = await holding(w, r, "a"); // a session's check, at once
	const tb = w.clock.now(); // roundhouse merge's check, behind a
	let bStarted = null;
	const b = w.verify(r, "merge-x", { args: ["--main", "--for", "merge x"], effect: () => { bStarted = w.clock.now(); } });
	await w.until("b to queue", () => r.waiting().length === 1);
	await w.pass(5_000);
	const aEnd = w.clock.now();
	a.exit(0);
	await w.until("b to run", () => bStarted !== null);
	await w.pass(2_000);
	b.exit(1);
	expect([await w.ended(a), await w.ended(b)]).toEqual([0, 1]);
	const tc = w.clock.now(), c = w.verify(r, "main", { args: ["--for", "main check"] }); // the loop's main check, which outlives checks.timeout
	expect(await w.ended(c)).toBe(124);
	expect(bStarted - tb).toBeGreaterThanOrEqual(5_000); // it waited for a
	expect(times(r)).toEqual([
		{ kind: "check", at: iso(t0), wait: 0, run: aEnd - t0, outcome: "pass" },
		{ kind: "merge", at: iso(tb), wait: bStarted - tb, run: 2_000, outcome: "fail" },
		{ kind: "main", at: iso(tc), wait: 0, run: 60_000, outcome: "timeout" },
	]);
	w.env.ROUNDHOUSE_NOW = String(w.clock.now());
	const full = (await w.status(r, ["--json"], "checks")).full;
	const runs = [aEnd - t0, 2_000, 60_000];
	expect(full.week).toEqual({ runs: 3, average: (runs[0] + runs[1] + runs[2]) / 3, median: runs.toSorted((x, y) => x - y)[1], wait: (bStarted - tb) / 3, passRate: 1 / 3, reused: 0, interrupted: 0, gaveUp: 0 });
	expect((await w.status(r, [], "checks"))).toContain("full check (session, main and merge checks)\n  last 7 days   3 runs");
});

decision("a reused pass and a check a signal ended are recorded without a run time, and move no run-time figure", async () => {
	const w = verifyWorld(), r = committedRepo(w);
	expect((await w.invoke(r)).code).toBe(0); // runs and passes
	expect((await w.invoke(r)).out).toContain("not rerun"); // reused
	const s = await holding(w, r, "s", { args: ["--fresh", "--for", "s"], effect: () => undefined });
	s.signal("SIGTERM");
	expect(await w.ended(s)).toBe(143);
	const [ran, reused, cut] = times(r);
	expect([ran.outcome, reused, cut]).toEqual(["pass", { kind: "check", at: expect.any(String), wait: null, run: null, outcome: "reused" }, { kind: "check", at: expect.any(String), wait: 0, run: null, outcome: "interrupted" }]);
	w.env.ROUNDHOUSE_NOW = String(w.clock.now());
	const { full } = await w.status(r, ["--json"], "checks");
	expect([full.week.runs, full.week.average, full.week.median, full.week.reused, full.week.interrupted, full.last20.median]).toEqual([1, ran.run, ran.run, 1, 1, ran.run]);
});

decision("times.jsonl never grows past TIMES_CAP: a verify that would pass it cuts it to its newest whole entries", async () => {
	const w = verifyWorld(), r = w.repo();
	const line = `${JSON.stringify({ kind: "check", at: iso(0), wait: 0, run: 1, outcome: "pass" })}\n`;
	mkdirSync(r.state, { recursive: true });
	writeFileSync(timesFile(r.state), line.repeat(Math.floor(TIMES_CAP / line.length)));
	expect((await w.invoke(r, ["--for", "next"], { effect: () => 0 })).code).toBe(0);
	const size = statSync(timesFile(r.state)).size, text = readFileSync(timesFile(r.state), "utf8");
	expect(size).toBeLessThanOrEqual(TIMES_CAP);
	expect(text.split("\n").filter(Boolean).length).toBe(times(r).length); // every line whole
	expect(times(r).at(-1)).toMatchObject({ kind: "check", outcome: "pass", at: iso(w.clock.now()) });
});

// ── 2. what verify signs and reuses: in-process, on the git model ──────────────────────────
// Each check is an effect on the real files and the git model: log() writes its line (run, pre, ...) to
// .evidence/runs.log in the checkout it ran in, which .gitignore leaves out of git status.
const log = (cwd, line = "run") => { mkdirSync(join(cwd, ".evidence"), { recursive: true }); appendFileSync(join(cwd, ".evidence/runs.log"), `${line}\n`); };
// A clean repo whose committed .roundhouse/config.json has check (plus extra), with a tracked file and that .gitignore; its
// check runs effect (by default: logs a run and passes).
function committedRepo(w, effect = ({ cwd }) => { log(cwd); return 0; }, extra = {}, check = "the logging check") {
	const r = w.repo({ check, ...extra }, { clean: true, unborn: true });
	writeFileSync(join(r.dir, ".gitignore"), ".evidence/\n");
	writeFileSync(join(r.dir, "tracked.txt"), "committed\n");
	r.commit();
	return Object.assign(r, { effect, check });
}
const git = (w, r, ...args) => {
	const p = w.model.git(args, r.dir);
	if (p.code) throw new Error(`git ${args.join(" ")}: ${p.err}`);
	return p.out;
};
const runs = (r, dir = r.dir) => existsSync(join(dir, ".evidence/runs.log")) ? readFileSync(join(dir, ".evidence/runs.log"), "utf8").trim().split("\n") : [];
const resultFile = (r, sha = r.head) => join(r.vdir, "results", `${sha}.json`);
const result = (r, sha) => JSON.parse(readFileSync(resultFile(r, sha), "utf8"));

decision("a precheck pass is never recorded: the next verify runs the full check, and a full pass recorded first is still reused after a precheck", async () => {
	const w = verifyWorld(), r = committedRepo(w, ({ cwd, command }) => { log(cwd, command === "the precheck" ? "pre" : "run"); return 0; }, { precheck: "the precheck" });
	const p = await w.invoke(r, ["--pre"]);
	expect(p.code).toBe(0);
	expect(p.err).toContain("roundhouse verify: precheck `the precheck`, not the check");
	expect(runs(r)).toEqual(["pre"]);
	expect(existsSync(resultFile(r))).toBe(false);
	const full = await w.invoke(r);
	expect(full.code).toBe(0);
	expect(full.out).not.toContain("not rerun");
	expect(runs(r)).toEqual(["pre", "run"]);
	const observed = result(r);
	expect((await w.invoke(r, ["--pre"])).code).toBe(0);
	expect(runs(r)).toEqual(["pre", "run", "pre"]); // a recorded full pass doesn't stand in for the precheck either
	expect(result(r)).toEqual(observed);
	const reused = await w.invoke(r);
	expect(reused.out).toContain(`check passed at ${observed.sha} (run ${observed.at}, by `);
	expect(runs(r)).toEqual(["pre", "run", "pre"]);
	expect((await w.invoke(r, ["--pre", "--main"])).code).toBe(2); // HEAD's precheck or main's check: not both
	// without a precheck, --pre is a plain verify: it runs the check, records it and reuses that pass
	const plain = committedRepo(w);
	expect((await w.invoke(plain, ["--pre"])).code).toBe(0);
	expect((await w.invoke(plain, ["--pre"])).out).toContain("not rerun");
	expect(runs(plain)).toEqual(["run"]);
});

decision("the check's status comes through; it runs HEAD's check at the checkout root", async () => {
	const w = verifyWorld(), r = committedRepo(w, ({ cwd }) => { log(cwd, cwd); return 3; });
	const sub = join(r.dir, ".evidence/sub");
	mkdirSync(sub, { recursive: true });
	const p = await w.invoke(r, [], { cwd: sub });
	expect(p.code).toBe(3);
	expect(runs(r)).toEqual([r.dir]);
	expect((await w.invoke(r, ["--bogus"])).code).toBe(2);
	expect((await w.invoke(r, ["--timeout", "x"])).code).toBe(2);
	expect(await w.invoke(r, ["--help"])).toMatchObject({ code: 0, out: expect.stringContaining("usage: roundhouse verify") });
	const none = w.repo({}, { clean: true });
	const q = await w.invoke(none);
	expect(q.code).toBe(1);
	expect(q.err).toMatch(/\.roundhouse\/config\.json at [0-9a-f]{8} has no check; nothing ran\.$/m);
});

decision("a signed clean pass reuses across worktrees without touching the second checkout's marker; --fresh runs again", async () => {
	const w = verifyWorld(), r = committedRepo(w), sha = r.head;
	const first = await w.invoke(r, ["--for", "session check"], { env: { ROUNDHOUSE_SESSION: session("cache") } });
	expect(first.code).toBe(0);
	const observed = result(r);
	expect(observed).toMatchObject({ sha, clean: true, check: r.check, command: ["sh", "-c", r.check], cwd: r.dir, configured: true,
		exit: 0, by: "session check", pid: first.v.pid, session: session("cache") });
	expect(observed.run).toMatch(/^[0-9a-f-]{36}$/);
	expect(new Date(observed.at).toISOString()).toBe(observed.at);
	expect(observed.signature).toMatch(/^[0-9a-f]{64}$/);
	expect(statSync(join(r.vdir, "key")).mode & 0o777).toBe(0o600);
	const key = readFileSync(join(r.vdir, "key"));
	expect((await w.invoke(r)).code).toBe(0);
	expect(runs(r)).toEqual(["run"]);
	const dir = scratchDir("roundhouse-verify-worktree-");
	git(w, r, "worktree", "add", "--detach", "-q", dir, sha);
	log(dir, "untouched");
	const cached = await w.invoke(r, [], { cwd: dir });
	expect(cached.code).toBe(0);
	expect(cached.out).toContain(`check passed at ${sha} (run ${observed.at}, by session check); not rerun`);
	expect(runs(r, dir)).toEqual(["untouched"]);
	expect(result(r)).toEqual(observed);
	expect((await w.invoke(r, ["--fresh"], { cwd: dir })).code).toBe(0);
	expect(runs(r, dir)).toEqual(["untouched", "run"]);
	expect(result(r).run).not.toBe(observed.run);
	expect(readFileSync(join(r.vdir, "key"))).toEqual(key);
	expect(readdirSync(r.vdir).sort()).toEqual(["key", "lock.0", "results"]); // no ticket or holder file outlives its verify
});

decision("a failed fresh run replaces a prior pass and is rerun until an observed success", async () => {
	const w = verifyWorld(), r = committedRepo(w, ({ cwd }) => { log(cwd); return existsSync(join(cwd, ".evidence/fail")) ? 7 : 0; });
	expect((await w.invoke(r)).code).toBe(0);
	writeFileSync(join(r.dir, ".evidence/fail"), "");
	expect((await w.invoke(r, ["--fresh"])).code).toBe(7);
	expect(result(r)).toMatchObject({ exit: 7, clean: true });
	expect((await w.invoke(r)).code).toBe(7);
	expect(runs(r)).toHaveLength(3);
	rmSync(join(r.dir, ".evidence/fail"));
	expect((await w.invoke(r)).code).toBe(0);
	expect((await w.invoke(r)).code).toBe(0);
	expect(runs(r)).toHaveLength(4);
});

for (const dirty of ["tracked", "untracked"]) decision(`${dirty} dirty runs never reuse or preserve an earlier reusable pass`, async () => {
	const w = verifyWorld(), r = committedRepo(w);
	expect((await w.invoke(r)).code).toBe(0);
	const file = join(r.dir, dirty === "tracked" ? "tracked.txt" : "untracked.txt");
	writeFileSync(file, "dirty\n");
	expect((await w.invoke(r)).code).toBe(0);
	expect(result(r)).toMatchObject({ clean: false, exit: 0 });
	expect((await w.invoke(r)).code).toBe(0);
	expect(runs(r)).toHaveLength(3);
	if (dirty === "tracked") writeFileSync(file, "committed\n");
	else rmSync(file);
	expect((await w.invoke(r)).code).toBe(0);
	expect(result(r).clean).toBe(true);
	expect((await w.invoke(r)).code).toBe(0);
	expect(runs(r)).toHaveLength(4);
});

decision("a check that dirties its checkout after starting clean is never reusable", async () => {
	const w = verifyWorld(), r = committedRepo(w, ({ cwd }) => { log(cwd); writeFileSync(join(cwd, "produced.txt"), "dirty"); return 0; });
	expect((await w.invoke(r)).code).toBe(0);
	expect(result(r)).toMatchObject({ clean: false, exit: 0 });
	rmSync(join(r.dir, "produced.txt"));
	expect((await w.invoke(r)).code).toBe(0);
	expect(runs(r)).toHaveLength(2);
	expect(result(r).clean).toBe(false);
});

decision("a check that changes only HEAD cannot sign a clean pass for its original SHA", async () => {
	const w = verifyWorld(), move = (cwd) => join(cwd, ".evidence/move-head");
	const r = committedRepo(w, ({ cwd }) => { log(cwd); if (existsSync(move(cwd))) w.model.git(["update-ref", "HEAD", readFileSync(move(cwd), "utf8")], cwd); return 0; });
	const old = r.head;
	git(w, r, "commit", "--allow-empty", "-qm", "same tree, new SHA");
	const sha = r.head;
	mkdirSync(join(r.dir, ".evidence"));
	writeFileSync(move(r.dir), old);
	expect((await w.invoke(r)).code).toBe(0);
	expect(r.head).toBe(old);
	expect(result(r, sha)).toMatchObject({ sha, clean: false, exit: 0 });
	rmSync(move(r.dir));
	git(w, r, "update-ref", "HEAD", sha);
	expect((await w.invoke(r)).code).toBe(0);
	expect(runs(r)).toHaveLength(2);
	expect(result(r).clean).toBe(true);
});

decision("default verification reads the committed check, not an edited working-copy policy", async () => {
	const w = verifyWorld(), r = committedRepo(w);
	writeFileSync(join(r.dir, ".roundhouse/config.json"), JSON.stringify({ check: "exit 29" }));
	expect((await w.invoke(r)).code).toBe(0);
	expect(runs(r)).toEqual(["run"]);
	expect(result(r)).toMatchObject({ check: r.check, configured: true, clean: false });
	writeFileSync(join(r.dir, ".roundhouse/config.json"), JSON.stringify({ check: r.check }));
	expect((await w.invoke(r)).code).toBe(0);
	expect((await w.invoke(r)).code).toBe(0);
	expect(runs(r)).toHaveLength(2);
});

decision("another SHA and a changed committed check both require their own observed run", async () => {
	const changed = "the changed check";
	const w = verifyWorld(), r = committedRepo(w, ({ cwd, command }) => { log(cwd); if (command === changed) log(cwd, "changed"); return 0; });
	expect((await w.invoke(r)).code).toBe(0);
	const old = result(r);
	git(w, r, "commit", "--allow-empty", "-qm", "different SHA");
	writeFileSync(resultFile(r), JSON.stringify(old)); // an intact signature is not evidence for a different SHA
	expect((await w.invoke(r)).code).toBe(0);
	expect(runs(r)).toHaveLength(2);
	writeFileSync(join(r.dir, ".roundhouse/config.json"), JSON.stringify({ check: changed }));
	git(w, r, "commit", "-qam", "different check");
	expect((await w.invoke(r)).code).toBe(0);
	expect(result(r).check).toBe(changed);
	expect(runs(r)).toEqual(["run", "run", "run", "changed"]);
});

decision("a command is refused: verify exits 2 naming the configured check and runs nothing, even with the lock free", async () => {
	const w = verifyWorld(), r = committedRepo(w);
	for (const args of [["--", "sh", "-c", "touch .evidence/ran"], ["--for", "bench", "--fresh", "--", "bun", "bench.mjs"], ["--"]]) {
		const p = await w.invoke(r, args);
		expect(p.code).toBe(2);
		expect(p.err).toContain(`roundhouse verify runs only the configured check, \`${r.check}\` in .roundhouse/config.json, and takes no command; nothing ran.`);
	}
	const main = await w.invoke(r, ["--main", "--", "true"]);
	expect(main.code).toBe(2);
	expect(main.err).toContain(`\`${r.check}\` in .roundhouse/config.json on main`);
	expect(existsSync(join(r.dir, ".evidence"))).toBe(false);
	expect(existsSync(r.vdir)).toBe(false); // no lock taken, no wait, no record
});

decision("--main runs the check committed on main, reusable only when it equals HEAD's", async () => {
	const w = verifyWorld(), r = committedRepo(w, ({ cwd, command }) => { if (command === "the weaker check") return 9; log(cwd); return 0; });
	git(w, r, "switch", "-qc", "feat");
	writeFileSync(join(r.dir, ".roundhouse/config.json"), JSON.stringify({ check: "the weaker check" }));
	git(w, r, "commit", "-qam", "weaker check");
	expect((await w.invoke(r)).code).toBe(9);
	expect((await w.invoke(r, ["--main"])).code).toBe(0);
	expect(result(r)).toMatchObject({ check: r.check, configured: false, clean: true });
	expect((await w.invoke(r, ["--main"])).code).toBe(0);
	expect(runs(r)).toEqual(["run", "run"]); // not reused: main's check isn't this commit's
});

decision("missing or malformed committed checks fail usefully and run nothing", async () => {
	const w = verifyWorld(), r = committedRepo(w);
	git(w, r, "rm", "-q", ".roundhouse/config.json");
	git(w, r, "commit", "-qm", "no check");
	expect((await w.invoke(r)).err).toContain("can't read .roundhouse/config.json at");
	writeFileSync(join(r.dir, ".roundhouse/config.json"), "{broken");
	git(w, r, "commit", "-qam", "invalid policy");
	const invalid = await w.invoke(r);
	expect(invalid.code).toBe(1);
	expect(invalid.err).toContain("isn't valid JSON");
	expect(runs(r)).toEqual([]);
	const unborn = w.repo({ check: "exit 99" }, { clean: true, unborn: true });
	const u = await w.invoke(unborn);
	expect(u.code).toBe(1);
	expect(u.err).toContain("HEAD has no committed .roundhouse/config.json check; nothing ran.");
	expect(existsSync(unborn.vdir)).toBe(false);
});

decision("hand-written, malformed, and tampered pid/run/check records cannot claim an observed pass", async () => {
	const w = verifyWorld(), r = committedRepo(w);
	mkdirSync(join(r.vdir, "results"), { recursive: true });
	writeFileSync(resultFile(r), JSON.stringify({ sha: r.head, clean: true, check: r.check, command: ["sh", "-c", r.check],
		cwd: r.dir, configured: true, exit: 0, at: new Date().toISOString(), by: "hand-written", pid: process.pid,
		run: "00000000-0000-4000-8000-000000000000", session: null, signature: "0".repeat(64) }));
	expect((await w.invoke(r)).code).toBe(0);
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
		expect((await w.invoke(r)).code).toBe(0);
		expect(runs(r)).toHaveLength(++count);
	}
	expect((await w.invoke(r)).code).toBe(0);
	expect(runs(r)).toHaveLength(count);
});

decision("status reports distinct hold and wait durations in text and JSON", async () => {
	const w = verifyWorld(), r = w.repo(), now = Date.now(), pid = w.pid();
	mkdirSync(r.vdir, { recursive: true });
	const put = (name, minutes) => writeFileSync(join(r.vdir, name), JSON.stringify({ pid, for: name === "holder.0.json" ? "a2" : name, since: now - minutes * 60_000 }));
	put("holder.0.json", 4);
	put(`wait-${now}-${pid}.json`, 12);
	const state = (await w.status(r)).verify;
	expect(Math.floor(state.holders[0].elapsedMs / 60_000)).toBe(4);
	expect(Math.floor(state.waiting[0].elapsedMs / 60_000)).toBe(12);
	const text = await w.status(r, []);
	expect(text).toContain("runs the check · 4 min");
	expect(text).toContain(`waits for the check, 1st in line · 12 min · held by a2 (pid ${pid}) (4 min)`);
});

// ── 3. what only a process shows: real `roundhouse verify` processes ─────────────────────────
// The committed check runs $VERIFY_BODY: verify takes no command, so a test's command reaches it through the env.
const bodyCheck = 'eval "$VERIFY_BODY"';
// A real git repo with config committed; verify reads its check from HEAD.
async function repo(config = { check: bodyCheck }) {
	needs(...LOCK_TOOLS); // a real verify's slot lock
	const dir = scratchDir("roundhouse-verify-");
	const procs = [];
	onCleanup(() => { for (const p of procs) try { process.kill(-p.pid, "SIGKILL"); } catch { try { p.kill("SIGKILL"); } catch {} } }); // before the dir goes
	await realGit(dir, "init", "-q", "-b", "main");
	mkdirSync(join(dir, ".roundhouse"), { recursive: true });
	writeFileSync(join(dir, ".roundhouse/config.json"), JSON.stringify(config));
	const state = identify(dir, base); // before the commit: .roundhouse/.gitignore keeps state.json out of it
	await realGit(dir, "add", ".roundhouse/config.json", ".roundhouse/.gitignore");
	await realGit(dir, "-c", "user.name=Verify Test", "-c", "user.email=verify@example.invalid", "commit", "-qm", "check");
	const order = () => (existsSync(join(dir, "order.log")) ? readFileSync(join(dir, "order.log"), "utf8").split("\n").filter(Boolean) : []);
	// status in-process (its git through runCommand, liveness pidAlive): a status process per read could sit out its whole
	// 60 s deadline under the check's load with nothing printed (main at 587b6f9f), and what status says is the point here,
	// not that it runs as a process. Its own git can still fail under that load (main at 40e7aae1: a read failed about 60 s
	// in and printed only {"error"}), so each git call gets 10 s and a failed read is read again, twice at most.
	const run = (cmd, opts) => runCommand(cmd, { ...opts, timeout: 10_000 });
	const statusText = async (args) => {
		for (let tries = 1; ; tries++) {
			let out = "", err = "";
			const code = await statusMain({ argv: ["status", ...args], cwd: dir, env: base, run, stdout: (t) => { out += t; }, stderr: (t) => { err += t; } });
			if (!code) return out;
			if (tries === 3) throw new Error(`status ${args.join(" ")} exited ${code}: ${err || out}`);
		}
	};
	const status = async () => JSON.parse(await statusText(["--json"]));
	const vdir = join(state, "verify");
	// The queue as status reports it (status --json's verify.waiting), read in-process: a wait polls it every 25 ms, and a
	// status process per poll would starve the very verify processes it waits on under the check's load.
	const waiting = () => verifyState(vdir).waiting;
	const feed = () => (existsSync(join(state, "feed.jsonl")) ? readFileSync(join(state, "feed.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
	return { dir, state, procs, order, status, statusText, waiting, vdir, feed, go: (name) => writeFileSync(join(dir, `go-${name}`), "") };
}

// ok may be async and may throw: both just retry until the deadline.
const until = (what, ok, ms) => poll(what, ok, ms, { retry: true });
// A verify whose check (bodyCheck) logs enter/exit around a wait for the test's go-<name> file. detached: its own
// process group, so a test can kill just the verify process (pid) or the whole group (-pid). done: its exit code, its
// stderr read whole into err; bounded, so a verify that never ends (or an exit bun never reports) fails naming it.
// Its stderr is a file under .git (outside the checkout verify signs), not a pipe: when bun loses a child's exit
// (exitOf) it never sees that pipe close either, and a pipe closes only once the check's own children let go of it.
// Lazy: a test that never awaits it (its command outlives the verify) leaves no deadline running.
let errs = 0;
function verify(r, name, { env = {}, args = ["--for", name], body } = {}) {
	const cmd = body ?? `echo enter-${name} >> order.log; until [ -e go-${name} ]; do sleep 0.02; done; echo exit-${name} >> order.log`;
	const errFile = join(r.dir, ".git", `verify-${name}-${++errs}.err`), fd = openSync(errFile, "w");
	let p;
	try { p = Bun.spawn([bin, "verify", ...args], { cwd: r.dir, env: { ...base, VERIFY_BODY: cmd, ...env }, stdout: "ignore", stderr: fd, detached: true }); }
	finally { closeSync(fd); }
	r.procs.push(p);
	let done;
	const res = {
		p, err: "",
		get done() {
			return (done ??= (async () => {
				const code = await within(exitOf(p), 30_000, `verify ${name} to exit`);
				res.err = readFileSync(errFile, "utf8");
				return code;
			})());
		},
	};
	return res;
}

// The lock itself (fileLock), through each lock tool this host has: asked once without waiting, 75 while another
// process holds it, and free for the next taker once the kernel sees its holder die, however it died.
const onlyTool = (tool) => (n) => (n === tool ? Bun.which(n) : null);
for (const tool of LOCK_TOOLS.filter((n) => Bun.which(n)))
	test(`with ${tool}: a lock another process holds is 75, and free once that process is SIGKILLed`, async () => {
		const dir = scratchDir("roundhouse-lock-"), file = join(dir, "lock"), taken = join(dir, "taken");
		const holder = Bun.spawn([process.execPath, "-e", `
			const { fileLock } = await import(${JSON.stringify(join(import.meta.dir, "../../../src/runtime/file-lock.ts"))});
			const r = await fileLock(${JSON.stringify(file)}, (n) => (n === ${JSON.stringify(tool)} ? Bun.which(n) : null));
			require("node:fs").writeFileSync(${JSON.stringify(taken)}, String(r.code));
			setInterval(() => {}, 60_000);`], { stdout: "ignore", stderr: "inherit" });
		onCleanup(() => { try { holder.kill("SIGKILL"); } catch {} });
		await until("the holder to take the lock", () => existsSync(taken) && readFileSync(taken, "utf8") === "0");
		expect(await fileLock(file, onlyTool(tool))).toEqual({ code: 75 });
		expect(await fileLock(file, onlyTool(tool))).toEqual({ code: 75 }); // asked again: still not waiting, still 75
		holder.kill("SIGKILL");
		await within(exitOf(holder), 10_000, "the holder to die");
		const mine = await fileLock(file, onlyTool(tool));
		expect(mine.code).toBe(0);
		expect(await fileLock(file, onlyTool(tool))).toEqual({ code: 75 }); // ours now: another descriptor, in this process too, is refused
		mine.release();
		const next = await fileLock(file, onlyTool(tool));
		expect(next.code).toBe(0);
		next.release();
	});

test("with neither lockf nor flock on PATH the lock is refused naming both and the next step, and no file is opened", async () => {
	const file = join(scratchDir("roundhouse-lock-"), "lock");
	expect(await fileLock(file, () => null)).toEqual({ code: 127, error: `${NO_LOCK_TOOL}. ${LOCK_TOOL_NEXT}` });
	expect(existsSync(file)).toBe(false);
});

test("as processes: overlapping verifications enter the protected section one at a time; the waiter shows and says who holds it", async () => {
	const r = await repo()
	const a = verify(r, "a", { env: { ROUNDHOUSE_SESSION: session("i1") }, args: [] }); // a session's check: named by its issue
	await until("a to hold", () => r.order().includes("enter-a"));
	const b = verify(r, "b", { args: ["--for", "merge feat"] });
	await until("b to wait", () => r.waiting().length === 1);
	const s = (await r.status()).verify;
	expect(s.holders[0]).toMatchObject({ for: "i1", issue: "i1", session: session("i1"), pid: a.p.pid });
	expect(s.waiting).toEqual([expect.objectContaining({ for: "merge feat", pid: b.p.pid, session: null, position: 1 })]);
	expect(s.holders[0].elapsedMs).toBeGreaterThanOrEqual(0);
	expect(s.waiting[0].elapsedMs).toBeGreaterThanOrEqual(0);
	const text = await r.statusText([]);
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

test("as processes: cancelling a wait ends it at once and clears it; cancelling the holder signals its command, which keeps the lock until it exits", async () => {
	const r = await repo()
	// a holds until the test signals it: its command waits on go-a (written by no one here), so only SIGTERM ends it,
	// however long the steps before take under load; the group kill in repo()'s cleanup ends it if the test fails first.
	const trap = `trap 'echo term-a >> order.log; sleep 0.3; echo exit-a >> order.log; kill $!; exit 7' TERM; echo enter-a >> order.log; until [ -e go-a ]; do sleep 0.02; done & wait`;
	const a = verify(r, "a", { body: trap });
	await until("a to hold", () => r.order().includes("enter-a"));
	const b = verify(r, "b");
	await until("b to say it waits", () => said(r, "b"));
	b.p.kill("SIGTERM");
	expect(await b.done).toBe(143);
	expect((await r.status()).verify.waiting).toEqual([]);
	expect(ticket(r, b.p.pid)).toBe(false);
	expect(r.feed().at(-1)).toMatchObject({ level: "warn", text: "b: verification cancelled (SIGTERM) while waiting; nothing ran" });
	const c = verify(r, "c", { body: "echo enter-c >> order.log" });
	// a or c ending before c queues makes "c waits" impossible: say so at once rather than poll it out
	const ended = {};
	for (const [n, v] of [["a", a], ["c", c]]) exitOf(v.p).then((code) => { ended[n] = code; });
	await poll("c to wait", () => r.waiting().length === 1, 10_000, { retry: true, step: async () => {
		const early = Object.entries(ended).map(([n, code]) => `${n} exited ${code}`);
		if (early.length) throw new Error(`before c queued, ${early.join(" and ")}; order: ${r.order().join(", ")}`);
		await Bun.sleep(25);
	} });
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
	await until("b to wait", () => r.waiting().length === 1);
	process.kill(-b.p.pid, "SIGKILL");
	await b.done;
	expect(ticket(r, b.p.pid)).toBe(true); // no exit handler ran
	expect((await r.status()).verify.waiting).toEqual([]); // but a dead waiter isn't shown
	const c = verify(r, "c", { body: "echo enter-c >> order.log" });
	await until("c to wait", () => r.waiting().length === 1);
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
	// enter-a can print before verify rewrites its holder record with the guard's pid; killed in that gap its record names only the dead verify
	const holder = () => { try { return JSON.parse(readFileSync(join(r.vdir, "holder.0.json"), "utf8")); } catch { return null; } };
	await until("the holder record to name its guard", () => Number.isInteger(holder()?.guard));
	const guardPid = holder().guard, cmdPid = Number(readFileSync(join(r.dir, "a.pid"), "utf8"));
	// b queues while a's verify still lives. The guard TERMs a's command the moment that verify dies and KILLs it 50 rounds
	// of `sleep 0.2` later (10 s idle, more under load), freeing the lock without a's cleanup: a b started after the kill
	// whose startup outlasts that under load finds the lock free and enters unqueued. Its ticket is taken before it asks
	// for a slot, so even a b that never waits shows in the queue for a moment: its feed line is the proof it waited.
	const b = verify(r, "b", { body: "echo enter-b >> order.log" });
	let bExit, termed;
	exitOf(b.p).then((code) => { bExit = code; });
	const why = () => `; order: ${r.order().join(", ") || "none"}; b ${bExit === undefined ? "alive" : `exited ${bExit}`}; lock: ${JSON.stringify(verifyState(r.vdir))}; guard ${pidAlive(guardPid) ? "alive" : "gone"}; a's command ${pidAlive(cmdPid) ? "alive" : "gone"}${termed ? `; ${Date.now() - termed} ms since term-a` : ""}`;
	const bLives = async () => { if (bExit !== undefined) throw new Error(`b exited before it was let in${why()}`); await Bun.sleep(25); };
	await poll("b to say it waits", () => said(r, "b"), 10_000, { retry: true, step: bLives, why });
	a.p.kill("SIGKILL"); // the verify process only, not its command or guard
	await poll("the guard to stop a's command", () => r.order().includes("term-a"), 10_000, { retry: true, step: bLives, why });
	termed = Date.now();
	// From here to go-a only reads of files and pids: nothing slow stands between the guard's TERM and a's cleanup ending
	expect(pidAlive(cmdPid)).toBe(true);
	expect(verifyState(r.vdir)).toMatchObject({ holders: [{ pid: a.p.pid, for: "a", guard: guardPid }], waiting: [{ pid: b.p.pid, for: "b" }] }); // its verify is gone, its guard holds on, b waits
	expect(r.order()).toEqual(["enter-a", "term-a"]);
	const goAfter = Date.now() - termed;
	r.go("a");
	expect(await a.done).toBe(137);
	expect(await b.done).toBe(0);
	if (!r.order().includes("exit-a")) throw new Error(`a's command ended without its cleanup (the guard's KILL?); go-a came ${goAfter} ms after term-a${why()}`);
	expect(r.order()).toEqual(["enter-a", "term-a", "exit-a", "enter-b"]); // b entered only after a's command exited
	expect(pidAlive(cmdPid)).toBe(false);
	expect(b.err).toContain("held by a");
	expect((await r.status()).verify).toMatchObject({ holders: [], waiting: [] });
});

test("another process can't release a live holder's lock: deleting its records changes nothing, and it isn't stolen", async () => {
	const r = await repo()
	verify(r, "a");
	await until("a to hold", () => r.order().includes("enter-a"));
	// enter-a can print before verify rewrites its holder record with the guard's pid; deleted in that gap the rewrite brings it back
	await until("the holder record to name its guard", () => { try { return Number.isInteger(JSON.parse(readFileSync(join(r.vdir, "holder.0.json"), "utf8")).guard); } catch { return false; } });
	rmSync(join(r.vdir, "holder.0.json")); // all a third party could do short of deleting the lock file itself
	const b = verify(r, "b", { env: { ROUNDHOUSE_VERIFY_TIMEOUT: "1" } });
	expect(await b.done).toBe(75);
	expect(b.err).toContain("held by another process; nothing ran");
	expect(r.order()).toEqual(["enter-a"]);
	r.go("a");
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
	await until("c to wait", () => r.waiting().length === 1);
	const cmdPid = Number(readFileSync(join(r.dir, "b.pid"), "utf8"));
	b.p.kill("SIGKILL"); // b's verify process only: its guard stops the command
	await within(exitOf(b.p), 30_000, "b's verify to die");
	expect(await c.done).toBe(0);
	expect(r.order()).toEqual(["enter-a", "enter-b", "term-b", "enter-c"]); // c entered only after b's command exited
	expect(pidAlive(cmdPid)).toBe(false);
	expect((await r.status()).verify).toMatchObject({ holders: [{ for: "a", slot: 0, pid: a.p.pid }], waiting: [] }); // a kept its slot throughout
	expect(readdirSync(r.vdir).filter((n) => n.startsWith("lock")).sort()).toEqual(["lock.0", "lock.1"]);
	r.go("a");
	expect(await a.done).toBe(0);
});

test("as processes: a check that outlives checks.timeout is terminated with its children and exits 124", async () => {
	const r = await repo({ check: bodyCheck, checks: { timeout: 1 } })
	const a = verify(r, "a", { body: "echo $$ > a.pid; sleep 30 & echo $! > sleeper.pid; wait" });
	expect(await a.done).toBe(124);
	expect(a.err).toContain("outlived checks.timeout (1s)");
	expect(pidAlive(Number(readFileSync(join(r.dir, "sleeper.pid"), "utf8")))).toBe(false);
	expect(pidAlive(Number(readFileSync(join(r.dir, "a.pid"), "utf8")))).toBe(false);
	expect(readdirSync(r.vdir).filter((n) => n.startsWith("holder"))).toEqual([]);
	expect((await r.status()).verify).toMatchObject({ holders: [], waiting: [] });
});

test("as processes: a check whose child ignores TERM is gone, its whole group, when verify returns after checks.timeout", async () => {
	const r = await repo({ check: bodyCheck, checks: { timeout: 1 } });
	// the child ignores TERM (inherited across exec); the check's sh exits on it, leaving the child in its group. Its output
	// goes to /dev/null, so verify's own stderr closing never waits on it.
	const a = verify(r, "a", { body: "(trap '' TERM; exec sleep 60 >/dev/null 2>&1) & echo $! > stubborn.pid; wait" });
	expect(await a.done).toBe(124);
	const stubborn = Number(readFileSync(join(r.dir, "stubborn.pid"), "utf8"));
	// SIGKILLed before verify returned; its reaping (it was reparented) can trail by a moment, far inside the 10 s KILL
	await until("the TERM-ignoring child to be gone", () => !pidAlive(stubborn), 2_000);
	expect((await r.status()).verify).toMatchObject({ holders: [], waiting: [] });
});

// omp/internal/verify.ts, the sessions' verify tool, driven as omp drives it: its factory gets a stand-in pi, its execute an
// AbortSignal and onUpdate. It runs the real roundhouse verify with this process's env, so the env is set per test.
async function verifyTool(env) {
	const saved = { ...process.env };
	for (const k of Object.keys(process.env)) if (/^(ROUNDHOUSE_|KATA_|XDG_)/.test(k)) delete process.env[k];
	Object.assign(process.env, isolatedEnv(env));
	const chain = () => ({ optional: chain, describe: chain });
	let tool = null;
	try { (await import("../../../omp/internal/verify.ts")).registerVerify({ zod: { object: (o) => o, boolean: chain }, registerTool: (t) => { tool = t; } }); }
	finally { if (!tool) restore(saved); }
	return tool && { tool, restore: () => restore(saved) };
}
function restore(saved) {
	for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
	Object.assign(process.env, saved);
}
// Tests that patch process.env run one at a time; every other test passes its env explicitly.
let envTurn = Promise.resolve();
const alone = (fn) => { const run = envTurn.then(fn); envTurn = run.catch(() => {}); return run; };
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
		await until("the tool to wait", () => r.waiting().some((w) => w.session === session("i7"))); // the watch's waiting-in-line test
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
		await until("the tool to wait", () => r.waiting().length === 1);
		queued.abort.abort();
		await expect(queued.res).rejects.toThrow("cancelled: roundhouse verify ended");
		expect(readdirSync(r.vdir).filter((n) => n.startsWith("wait-"))).toEqual([]); // its ticket went with it
		r.go("h");
		await until("h to finish", () => r.order().includes("exit-h"));
		const running = call(t.tool, r);
		await until("its check to run", () => r.order().includes("enter-t"));
		const w = verify(r, "w", { body: "echo enter-w >> order.log" });
		await until("w to wait", () => r.waiting().length === 1);
		const cmdPid = Number(readFileSync(join(r.dir, "t.pid"), "utf8"));
		running.abort.abort();
		await expect(running.res).rejects.toThrow("cancelled: roundhouse verify ended (exit 143)");
		expect(pidAlive(cmdPid)).toBe(false);
		expect(await w.done).toBe(0); // the next waiter proceeds
		expect(r.order()).toEqual(["enter-h", "exit-h", "enter-t", "enter-w"]);
		expect(readdirSync(r.vdir).filter((n) => /^(wait-|holder\.)/.test(n))).toEqual([]);
	} finally { t.restore(); }
}));

test("with a precheck set, the verify tool runs only the precheck and says so, pass or fail", () => alone(async () => {
	const r = await repo({ check: "echo check >> check.log", precheck: 'echo precheck >> precheck.log; [ -z "$PRE_FAIL" ] || { echo the-precheck-says-this; exit 4; }' });
	const t = await verifyTool({ KATA_AUTHOR: "generator", ROUNDHOUSE_SESSION: session("i9") });
	try {
		const ok = await call(t.tool, r).res;
		expect(ok.content[0].text).toStartWith("the precheck passed: roundhouse verify exited 0\n");
		expect(existsSync(join(r.dir, "check.log"))).toBe(false);
		expect(readFileSync(join(r.dir, "precheck.log"), "utf8")).toBe("precheck\n");
		process.env.PRE_FAIL = "1";
		await expect(call(t.tool, r).res).rejects.toThrow("the precheck failed: roundhouse verify exited 4\n");
		expect(existsSync(join(r.dir, "check.log"))).toBe(false);
	} finally { t.restore(); }
}));

test("recording a result keeps only the newest 200 in results/ by mtime", async () => {
	const w = verifyWorld(), r = committedRepo(w);
	const dir = join(r.vdir, "results");
	mkdirSync(dir, { recursive: true });
	// 205 older results, oldest first (the new one makes 206: the 6 oldest go); plus a file that isn't a result
	const old = Array.from({ length: 205 }, (_, i) => `${String(i).padStart(40, "0")}.json`);
	old.forEach((n, i) => { writeFileSync(join(dir, n), "{}"); utimesSync(join(dir, n), 1_000_000 + i, 1_000_000 + i); });
	writeFileSync(join(dir, "notes.txt"), "");
	expect((await w.invoke(r)).code).toBe(0);
	expect(readdirSync(dir).sort()).toEqual([...old.slice(6), `${r.head}.json`, "notes.txt"].sort());
	expect(r.result().exit).toBe(0);
});

// ── on Windows, for real (the CI Windows job) ───────────────────────────────────────────────
// roundhouse verify's own code on real git, sh, powershell and processes, in this process or as roundhouse verify
// processes. Its slot is the real lock (fileLock: a byte-range lock powershell holds, which is the guard too). The
// checks write their processes' Windows pids (Git for Windows' /proc/<pid>/winpid), which no `$$` gives.
const onWindows = test.skipIf(process.platform !== "win32");
const windowsRepo = async (config) => {
	const dir = scratchDir("roundhouse-win-verify-");
	mkdirSync(join(dir, ".roundhouse"), { recursive: true });
	writeFileSync(join(dir, ".roundhouse/config.json"), JSON.stringify(config));
	identify(dir, base);
	await realGit(dir, "init", "-q", "-b", "main");
	await realGit(dir, "add", "-A");
	await realGit(dir, "commit", "-q", "-m", "the check");
	return dir;
};
const windowsVerify = async (config) => {
	const dir = await windowsRepo(config);
	let err = "";
	const h = startVerify({ argv: ["verify", "--for", "windows"], cwd: dir, env: isolatedEnv(), exit: () => {}, stdout: () => {}, stderr: (t) => { err += `${t}\n`; } });
	return { dir, code: await h.exited, err };
};
// A roundhouse verify process in dir, its output ignored (its check's children may hold it), killed at the end.
const windowsProcess = (dir, name) => {
	const p = Bun.spawn([process.execPath, bin, "verify", "--for", name], { cwd: dir, env: isolatedEnv(), stdio: ["ignore", "ignore", "ignore"] });
	onCleanup(() => { try { p.kill("SIGKILL"); } catch {} });
	return p;
};
const realTime = { every: 100, scale: (t) => t };
const pidsIn = (dir, names) => names.map((n) => Number(readFileSync(join(dir, n), "utf8")));
onWindows("on Windows, for real: of two processes asking for one lock the second gets 75, and once the holder is killed outright the next asker gets it within 2 s (Windows only, skipped elsewhere: powershell's byte-range lock)", async () => {
	const dir = scratchDir("roundhouse-lock-"), file = join(dir, "lock"), taken = join(dir, "taken");
	const holder = Bun.spawn([process.execPath, "-e", `
		const { fileLock } = await import(${JSON.stringify(join(import.meta.dir, "../../../src/runtime/file-lock.ts"))});
		const r = await fileLock(${JSON.stringify(file)});
		require("node:fs").writeFileSync(${JSON.stringify(taken)}, String(r.code));
		setInterval(() => {}, 60_000);`], { stdout: "ignore", stderr: "inherit" });
	onCleanup(() => { try { holder.kill("SIGKILL"); } catch {} });
	await poll("the holder to take the lock", () => existsSync(taken) && readFileSync(taken, "utf8") === "0", 30_000, realTime);
	expect(await fileLock(file)).toEqual({ code: 75 });
	expect(await fileLock(file)).toEqual({ code: 75 }); // asked again: still not waiting, still 75
	holder.kill("SIGKILL");
	const killed = Date.now();
	let mine;
	while ((mine = await fileLock(file)).code === 75 && Date.now() - killed < 10_000);
	const took = Date.now() - killed;
	expect(mine.code).toBe(0);
	expect(took).toBeLessThan(2000);
	expect(await fileLock(file)).toEqual({ code: 75 }); // ours now: another asker, in this process too, is refused
	writeFileSync(file, "merge's holder line\n"); // its bytes stay writable and readable while it is held
	expect(readFileSync(file, "utf8")).toBe("merge's holder line\n");
	mine.release();
	let next;
	await poll("the released lock to be free", async () => (next = await fileLock(file)).code === 0, 10_000, realTime);
	next.release();
}, 60_000);
onWindows("on Windows, for real: a roundhouse verify killed outright mid-check leaves no process of its check, its sh or its sleep, and its slot is free afterwards (Windows only, skipped elsewhere: its guard is powershell's)", async () => {
	const dir = await windowsRepo({ check: "cat /proc/$$/winpid > sh.pid; sleep 60 & cat /proc/$!/winpid > sleep.pid; wait" });
	const v = windowsProcess(dir, "killed");
	await poll("the check to start its sleep", () => ["sh.pid", "sleep.pid"].every((n) => existsSync(join(dir, n)) && readFileSync(join(dir, n), "utf8").trim()), 30_000, realTime);
	const pids = pidsIn(dir, ["sh.pid", "sleep.pid"]);
	expect(pids.every((p) => p > 0 && pidAlive(p))).toBe(true);
	v.kill("SIGKILL");
	await within(exitOf(v), 10_000, "the verify process to die");
	await poll("every process of the check to be gone", () => pids.every((p) => !pidAlive(p)), 20_000, realTime);
	const slot = join(stateDirOf(dir, base), "verify/lock.0");
	let free;
	await poll("its slot to be free", async () => (free = await fileLock(slot)).code === 0, 10_000, realTime);
	free.release();
}, 60_000);
onWindows("on Windows, for real: two roundhouse verify runs on one repo with checks.concurrent 1 never run their checks at the same time (Windows only, skipped elsewhere: powershell's byte-range lock)", async () => {
	const dir = await windowsRepo({ check: "echo enter >> order.log; sleep 2; echo exit >> order.log", checks: { concurrent: 1 } });
	const runs = [windowsProcess(dir, "a"), windowsProcess(dir, "b")];
	expect(await Promise.all(runs.map((p) => within(exitOf(p), 60_000, "a verify run to end")))).toEqual([0, 0]);
	expect(readFileSync(join(dir, "order.log"), "utf8").split(/\r?\n/).filter(Boolean)).toEqual(["enter", "exit", "enter", "exit"]);
}, 90_000);
test.skipIf(process.platform !== "win32")("on Windows roundhouse verify runs the check through sh and exits with its status, 3 for `exit 3` (Windows only, skipped elsewhere: it proves Windows' sh lookup and spawn)", async () => {
	const { code, err } = await windowsVerify({ check: "exit 3" });
	expect([code, err]).toEqual([3, ""]);
}, 60_000);
test.skipIf(process.platform !== "win32")("on Windows a check of sleep 60 past checks.timeout 1 makes roundhouse verify exit 124 and leaves no process: its sh and its sleep are gone within 5 s (Windows only, skipped elsewhere: taskkill runs only there)", async () => {
	const { dir, code, err } = await windowsVerify({ check: 'cat /proc/$$/winpid > sh.pid; sleep 60 & cat /proc/$!/winpid > sleep.pid; wait', checks: { timeout: 1 } });
	expect(code).toBe(124);
	expect(err).toContain("outlived checks.timeout (1s)");
	const pids = ["sh.pid", "sleep.pid"].map((n) => Number(readFileSync(join(dir, n), "utf8")));
	expect(pids.every((p) => p > 0)).toBe(true);
	await poll("the check's sh and sleep to be gone", () => pids.every((p) => !pidAlive(p)), 5_000, { every: 100, scale: (t) => t });
}, 60_000);
