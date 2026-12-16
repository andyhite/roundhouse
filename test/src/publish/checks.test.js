// publish/checks.js: the verification queue and slots (verifyState, verifyHeld, inLine), machine scope.
import { describe, expect } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { inLine, verifyHeld, verifyHolder, verifyState } from "../../../src/publish/checks.js";
import { pidAlive } from "../../../src/runtime/process.js";
import { towerView } from "../../../src/tower/tower-view.js";
import { concurrent as test, exitOf, scratchDir } from "../../support/loop-fixture.js";

const tmp = () => scratchDir("roundhouse-core-");

describe("verify queue", () => {
	test("the queue: merges and a repair-time main check first, then session checks with an aged main check by arrival, a young main check last", () => {
		const dir = tmp(), now = 10_000_000, min = 60_000;
		const wait = (n, since, rec) => writeFileSync(join(dir, `wait-${since}-${n}.json`), JSON.stringify({ pid: n, since, ...rec }));
		const line = (at = now) => verifyState(dir, { alive: () => true }, at).waiting.map((w) => w.for);
		wait(1, now - 14 * min, { for: "main check" });
		wait(2, now - 10 * min, { for: "s1" });
		wait(3, now - 5 * min, { for: "merge feat", merge: true });
		wait(4, now - 4 * min, { for: "s2" });
		expect(line()).toEqual(["merge feat", "s1", "s2", "main check"]); // waited 14 min: still last
		expect(line(now + min)).toEqual(["merge feat", "main check", "s1", "s2"]); // 15 min: it takes its arrival place, ahead of the session checks that asked later
		expect(line(now + 60 * min)).toEqual(["merge feat", "main check", "s1", "s2"]); // and stays there
		wait(5, now - 3 * min, { for: "main check", repair: true });
		expect(line()).toEqual(["merge feat", "main check", "s1", "s2", "main check"]); // main recorded failing: with the merges, by arrival
	});
	test("the queue: a session check 3 merges started ahead of takes its arrival place among the merges; a stale heartbeat is dead whatever its pid", () => {
		const dir = tmp(), now = 10_000_000, s = 1_000;
		const wait = (n, since, rec) => writeFileSync(join(dir, `wait-${since}-${n}.json`), JSON.stringify({ pid: n, since, ...rec }));
		const line = () => verifyState(dir, { alive: () => true }, now).waiting.map((w) => [w.for, w.position]);
		wait(1, now - 60 * s, { for: "s1", seen: now - 5 * s, bumped: 2 });
		wait(2, now - 50 * s, { for: "merge a", merge: true, seen: now });
		wait(3, now - 40 * s, { for: "merge b", merge: true, seen: now });
		expect(line()).toEqual([["merge a", 1], ["merge b", 2], ["s1", 3]]); // two merges started ahead of it: merges still first
		wait(1, now - 60 * s, { for: "s1", seen: now, bumped: 3 });
		expect(line()).toEqual([["s1", 1], ["merge a", 2], ["merge b", 3]]); // the third: it asked first, so it goes first
		wait(4, now - 70 * s, { for: "merge c", merge: true, seen: now });
		expect(line()).toEqual([["merge c", 1], ["s1", 2], ["merge a", 3], ["merge b", 4]]); // a merge that asked before it still leads
		// a waiter killed outright whose pid now belongs to a live process: its heartbeat stopped, so it holds no place
		wait(5, now - 80 * s, { for: "dead", seen: now - 61 * s });
		wait(6, now - 75 * s, { for: "beating", seen: now - 60 * s });
		wait(7, now - 74 * s, { for: "no heartbeat" }); // a ticket without seen is judged by its pid alone
		expect(line()).toEqual([["merge c", 1], ["s1", 2], ["merge a", 3], ["merge b", 4], ["beating", 5], ["no heartbeat", 6]]);
	});
});

describe("verification slots", () => {
	const deadPid = async () => { const p = Bun.spawn(["true"]); await exitOf(p); return p.pid; };
	test("verifyState: live records only; merges first, then arrival, then pid; holders by slot", async () => {
		const dir = tmp(), dead = await deadPid(), live = process.pid;
		const put = (name, rec) => writeFileSync(join(dir, name), typeof rec === "string" ? rec : JSON.stringify(rec));
		put("wait-100-50.json", { pid: live, for: "a", since: 100 });
		put("wait-100-40.json", { pid: live, for: "b", since: 100 });
		put("wait-200-1.json", { pid: live, for: "m", since: 2_000, merge: true });
		put("wait-50-1.json", { pid: dead, for: "dead", since: 50 });
		put("wait-60-1.json", "{torn");
		put("wait-70-1.json", { pid: dead, guard: live, for: "guarded", since: 70 });
		put("wait-x.json", { pid: live, for: "misnamed", since: 0 });
		put("holder.2.json", { pid: live, for: "h2", since: 0 });
		put("holder.0.json", { pid: live, for: "h0", since: 1_000 });
		put("holder.1.json", { pid: dead, for: "gone", since: 0 });
		const v = verifyState(dir, { concurrent: 3, scope: "machine", repo: "r" }, 1_500);
		expect(pidAlive(dead)).toBe(false);
		expect([v.scope, v.concurrent, v.repo]).toEqual(["machine", 3, "r"]);
		expect(v.waiting.map((w) => [w.for, w.position, w.elapsedMs])).toEqual([["m", 1, 0], ["guarded", 2, 1_430], ["b", 3, 1_400], ["a", 4, 1_400]]);
		expect(v.holders.map((h) => [h.for, h.slot, h.elapsedMs])).toEqual([["h0", 0, 500], ["h2", 2, 1_500]]);
		expect(verifyState(join(dir, "missing"))).toEqual({ scope: "repo", concurrent: 1, repo: null, common: null, holders: [], waiting: [] });
	});
	test("machine scope: two repos named app with different git common dirs don't read each other's records; the name still shows", () => {
		const now = 1_000_000, mine = "/home/a/app/.git", theirs = "/home/b/app/.git";
		// the other app's main check holds the only slot while this app's main is recorded failing
		const status = { running: true, slots: 1, main: { status: "fail" }, pending: [], active: [],
			verify: { scope: "machine", concurrent: 1, repo: "app", common: mine, holders: [{ pid: 7, for: "main check", issue: null, repo: "app", common: theirs, slot: 0, since: now - 60_000 }], waiting: [] } };
		const v = towerView([{ dir: "/home/a/app", name: "app", status }], now), [section] = v.sections;
		expect(section.card.main).toEqual({ text: "failing", tone: "error" });
		expect(Object.values(v.shellSessions)[0].rows.filter((r) => r.id.startsWith("verify ")).map((r) => [r.agent.task, r.cols.line.text])).toEqual([["app main check", "runs the check · 1 min"]]);
		expect(verifyHolder({ pid: 7, for: "main check", repo: "app", common: theirs }, mine)).toBe("app main check (pid 7)");
		expect(verifyHolder({ pid: 8, for: "main check", repo: "app", common: mine }, mine)).toBe("main check (pid 8)");
	});
	test("verifyHeld names the holders of the slots a waiter can take", () => {
		const name = (h) => h.for, held = (concurrent, holders) => verifyHeld({ concurrent, holders }, name);
		expect(held(1, [])).toBe("held by another process");
		expect(held(1, [{ slot: 0, for: "x" }])).toBe("held by x");
		expect(held(1, [{ slot: 1, for: "y" }])).toBe("held by another process"); // a slot past concurrent isn't this waiter's
		expect(held(3, [])).toBe("0 of 3 slots held");
		expect(held(3, [{ slot: 0, for: "a" }, { slot: 2, for: "b" }, { slot: 3, for: "c" }])).toBe("2 of 3 slots held: a, b");
	});
	test("inLine gives English ordinals, teens included", () => {
		expect([0, 1, 2, 3, 4, 10, 11, 12, 13, 14, 21, 22, 23, 101, 111, 112, 113, 1011].map(inLine).map((s) => s.replace(" in line", "")))
			.toEqual(["0th", "1st", "2nd", "3rd", "4th", "10th", "11th", "12th", "13th", "14th", "21st", "22nd", "23rd", "101st", "111th", "112th", "113th", "1011th"]);
		expect(inLine(2)).toBe("2nd in line");
	});
});
