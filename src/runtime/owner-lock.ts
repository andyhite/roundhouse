// The singleton lock: a directory one live owner holds (the loop's loop.lock), taken over only from a dead one.
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { atomicWrite, errCode, isRecord, readJsonSafe } from "./files.ts";
import { pidAlive } from "./process.ts";

// owner.json as read: a JSON object whose fields (pid, protocol, token, at, and the caller's info) are the reader's to check.
export type LockOwner = Record<string, unknown>;
export type LockResult = { ok: true; token: string } | { ok: false; pid: number | null; why?: string };
// claimed: runs once the lock is this caller's and before owner.json shows it to anyone (a reader sees no owner yet), so
// what it writes is the winner's alone and in place before any control can reach the owner; a throw gives the lock back.
export interface LockOptions { pid?: number; alive?: (pid: unknown) => boolean; now?: () => number; info?: Record<string, unknown>; claimed?: () => void }
const ownerAt = (dir: string): LockOwner | null => { const o = readJsonSafe(join(dir, "owner.json"), null); return isRecord(o) ? o : null; };

// mkdir is the atomic claim; owner.json carries pid, protocol, a random token and the caller's info
// (the loop's slots, Tern session, run start and the hash of the code it runs), and only the token's
// holder releases. A lock whose owner is dead is replaced under a second mkdir mutex that is
// tokenized the same way. Anything unclear (no owner file yet, a mutex left behind) refuses: it never
// waits out a timeout and steals, because a creator can always be slow. Remove it by hand if it's stale.
// An owner that can't be written (a full disk) takes its fresh lock dir with it: an ownerless lock refuses every start.
// ponytail: liveness is a pid check; a recycled pid keeps a dead loop's lock until removed by hand.
export function acquireLock(dir: string, { pid = process.pid, alive = pidAlive, now = Date.now, info = {}, claimed }: LockOptions = {}): LockResult {
	const token = randomBytes(8).toString("hex");
	const write = (): LockResult => { claimed?.(); atomicWrite(join(dir, "owner.json"), JSON.stringify({ ...info, pid, protocol: 2, token, at: now() })); return { ok: true, token }; };
	const make = (): LockResult => {
		mkdirSync(dir);
		try { return write(); } catch (e) { rmSync(dir, { recursive: true, force: true }); throw e; }
	};
	try { return make(); } catch (e) { if (errCode(e) !== "EEXIST") throw e; }
	const owner = ownerAt(dir);
	const ownerPid = typeof owner?.pid === "number" ? owner.pid : null;
	if (!owner?.pid) return { ok: false, pid: null, why: `its owner isn't written yet or is unreadable; if no loop runs, remove ${dir}` };
	if (alive(owner.pid)) return { ok: false, pid: ownerPid }; // a pid that isn't a number is not alive: the lock is taken over
	const mutex = `${dir}.takeover`;
	try { mkdirSync(mutex); } catch (e) {
		if (errCode(e) === "EEXIST") return { ok: false, pid: ownerPid, why: "another loop is taking over a dead lock" };
		throw e;
	}
	try {
		atomicWrite(join(mutex, "token"), token);
		const again = ownerAt(dir);
		const againPid = typeof again?.pid === "number" ? again.pid : null;
		if (again?.token !== owner.token || alive(again?.pid)) return { ok: false, pid: againPid };
		// replaced in place, never removed: a reader (status, supervise) never sees the lock free in between
		rmSync(join(dir, "board.json"), { force: true }); // the dead loop's
		return write();
	} catch (e) {
		if (errCode(e) === "EEXIST") return { ok: false, pid: null };
		throw e;
	} finally {
		// The token may never have been written (the write above failed): nothing then says another loop owns the mutex.
		let held: string | undefined; try { held = readFileSync(join(mutex, "token"), "utf8"); } catch {}
		if (held === undefined || held === token) rmSync(mutex, { recursive: true, force: true });
	}
}

export function lockOwner(dir: string): LockOwner | null { return ownerAt(dir); }

// Whether owner.json's loop runs.
export const ownerAlive = (o: LockOwner | null, alive: (pid: unknown) => boolean = pidAlive): boolean => o?.protocol === 2 && typeof o.pid === "number" && Number.isSafeInteger(o.pid) && o.pid > 0 && alive(o.pid);

export function releaseLock(dir: string, token?: string | null): void {
	if (token && lockOwner(dir)?.token === token) rmSync(dir, { recursive: true, force: true });
}
