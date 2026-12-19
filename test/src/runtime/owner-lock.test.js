// runtime/owner-lock.js: the owner-token lock (acquireLock, lockOwner, releaseLock).
import { describe, expect, spyOn } from "bun:test";
import * as fs from "node:fs";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { verifyState } from "../../../src/publish/checks.ts";
import { acquireLock, lockOwner, releaseLock } from "../../../src/runtime/owner-lock.ts";
import { pidAlive } from "../../../src/runtime/process.ts";
import { concurrent as test, scratchDir } from "../../support/loop-fixture.js";

const tmp = () => scratchDir("roundhouse-core-");

describe("lock", () => {
	test("a live owner keeps the lock; a dead one is replaced; only the token releases", () => {
		const dir = join(tmp(), "loop.lock");
		const a = acquireLock(dir, { pid: 10, alive: () => true });
		expect(a.ok).toBe(true);
		expect(acquireLock(dir, { pid: 11, alive: () => true })).toMatchObject({ ok: false, pid: 10 });
		const b = acquireLock(dir, { pid: 11, alive: (p) => p !== 10 });
		expect(b.ok).toBe(true);
		expect(lockOwner(dir)).toMatchObject({ pid: 11, protocol: 2, token: b.token });
		releaseLock(dir, a.token); // the old holder's token does nothing now
		expect(lockOwner(dir)?.pid).toBe(11);
		releaseLock(dir, b.token);
		expect(existsSync(dir)).toBe(false);
	});
	test("a lock with no readable owner, or a takeover in progress, is refused, never stolen", () => {
		const root = tmp(), dir = join(root, "loop.lock");
		mkdirSync(dir);
		expect(acquireLock(dir, { pid: 5, alive: () => false, now: () => Date.now() + 3_600_000 }).ok).toBe(false);
		rmSync(dir, { recursive: true });
		expect(acquireLock(dir, { pid: 1, alive: () => true }).ok).toBe(true);
		mkdirSync(`${dir}.takeover`);
		expect(acquireLock(dir, { pid: 2, alive: () => false }).ok).toBe(false);
		expect(lockOwner(dir).pid).toBe(1);
	});
	test("a failed token write during a takeover surfaces its own error and leaves no mutex behind", () => {
		const dir = join(tmp(), "loop.lock");
		acquireLock(dir, { pid: 1, alive: () => true });
		const sync = spyOn(fs, "fsyncSync").mockImplementation(() => { throw new Error("disk full"); });
		try { expect(() => acquireLock(dir, { pid: 2, alive: () => false })).toThrow("disk full"); } finally { sync.mockRestore(); }
		expect(existsSync(`${dir}.takeover`)).toBe(false);
		expect(acquireLock(dir, { pid: 3, alive: () => false }).ok).toBe(true);
	});
	test("pid 0 and negative pids are never alive, in the lock check or a verification slot", () => {
		expect([0, -1, 1.5, NaN, null].map(pidAlive)).toEqual([false, false, false, false, false]);
		expect(pidAlive(process.pid)).toBe(true);
		const dir = tmp();
		for (const [slot, pid] of [[0, 0], [1, -1]]) writeFileSync(join(dir, `holder.${slot}.json`), JSON.stringify({ pid, since: 0 }));
		expect(verifyState(dir).holders).toEqual([]);
		const lock = join(tmp(), "loop.lock");
		mkdirSync(lock);
		writeFileSync(join(lock, "owner.json"), JSON.stringify({ pid: -1, protocol: 2, token: "t" }));
		expect(acquireLock(lock, { pid: 7 }).ok).toBe(true);
	});
	test("claimed runs for the winner alone, before owner.json shows it: a start racing it in between is refused and runs none", () => {
		const dir = join(tmp(), "loop.lock");
		const ran = [];
		let racer = null;
		const a = acquireLock(dir, { pid: 1, alive: () => true, claimed: () => {
			ran.push("a");
			expect(lockOwner(dir)).toBeNull(); // no reader sees an owner yet
			racer = acquireLock(dir, { pid: 2, alive: () => true, claimed: () => ran.push("b") });
		} });
		expect(a.ok).toBe(true);
		expect(racer).toMatchObject({ ok: false });
		expect(ran).toEqual(["a"]);
		// over a dead owner too: the takeover's winner runs it, a throw leaves the dead lock as it was
		expect(() => acquireLock(dir, { pid: 3, alive: () => false, claimed: () => { throw new Error("disk full"); } })).toThrow("disk full");
		expect(lockOwner(dir)?.pid).toBe(1);
		expect(existsSync(`${dir}.takeover`)).toBe(false);
		expect(acquireLock(dir, { pid: 4, alive: () => false, claimed: () => ran.push("d") }).ok).toBe(true);
		expect(ran).toEqual(["a", "d"]);
	});
});
