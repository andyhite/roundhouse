// The check queue roundhouse verify keeps: its slots, tickets and waits, and how a wait is shown.
import { readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { readJsonSafe } from "../runtime/files.ts";
import { pathsOf, stateDir } from "../runtime/platform.ts";
import { pidAlive } from "../runtime/process.ts";

// How long a waiter waits when no env var or --timeout says: a verify for a check slot gives up after 1.5 check timeouts
// (never under 1800 s), a merge for the publish lock after that plus one more check timeout, the holder's whole check.
export const verifyWait = (checks) => Math.max(1800, Math.ceil(1.5 * checks.timeout));

export const mergeWait = (checks) => verifyWait(checks) + checks.timeout;

// Where the slots' lock files, holders and tickets live for a repo whose git common dir is common.
export const verifyDir = (common, checks, env = process.env, platform = process.platform) => checks.scope === "machine"
	? pathsOf(platform).join(stateDir(env, platform), "verify")
	: join(common, "roundhouse/verify");

// The precheck's line (`roundhouse verify --pre`): its own slot, tickets and holder, always the repo's own.
export const precheckDir = (common) => join(common, "roundhouse/verify/pre");

// A repo's name in the slots' records, for display only: its main checkout's folder (two clones can share it). A record
// says whose it is by its common field, the repo's git common dir.
export const repoName = (common) => basename(dirname(common));

// The queue's ranks, lowest first: a merge's check (landing is what finishes work) and a main check while main is
// recorded failing (the ticket says so: repair; admission is narrowed to the repair issue until it passes, so every
// minute it waits is idle slots); then session checks, with a main check that has waited MAIN_CHECK_PATIENCE, which takes
// its arrival place among them (bounded under verify's own wait, 1800 s at least, after which the loop would start a new wait);
// last, a main check that hasn't, since it only confirms what already landed and only the newest tip matters.
// A rank-1 waiter that MERGE_BUMPS merges have started ahead of since it asked (its ticket's bumped, which its verify
// counts) takes its arrival place among the merges, so back-to-back merges can't starve it.
export const MAIN_CHECK_PATIENCE = 15 * 60_000, MERGE_BUMPS = 3;

const queueRank = (w, now) => {
	const rank = w.merge === true || (w.for === MAIN_CHECK && w.repair === true) ? 0 : w.for === MAIN_CHECK && now - w.since < MAIN_CHECK_PATIENCE ? 2 : 1;
	return rank === 1 && w.bumped >= MERGE_BUMPS ? 0 : rank;
};

// A waiting verify rewrites its ticket's seen every TICKET_BEAT; one not rewritten for TICKET_STALE is dead whatever
// its pid says (a dead waiter's pid can be reused by a live process). A ticket without seen is judged by its pid alone.
export const TICKET_BEAT = 10_000, TICKET_STALE = 60_000;

export const staleTicket = (r, now) => Number.isFinite(r?.seen) && now - r.seen > TICKET_STALE;

// The verification slots as `roundhouse verify` (src/publish/verify.ts) leaves them in dir (verifyDir):
// { scope, concurrent, repo, common, holders: who runs a check now, one per held slot, waiting: the queue }, each
// { pid, for, session, issue, repo, common, since, cwd, elapsedMs } (holders also slot), and only live processes: a killed
// one's files stay behind, but the kernel already released its lock. common is the reader's git common dir, which tells
// its own records from another repo's in machine scope (repo, its folder's name, only names one). A hold is holder.<slot>.json. A wait is a ticket,
// wait-<arrival ms>-<pid>.json: the queue is the live tickets in queueRank order, arrival order (pid breaks a tie) within each rank, each with
// its 1-based position. A holder is never in the queue, so a running check is never overtaken. A holder also
// names its guard, which keeps the lock while the command of a killed verify still runs: it counts as live while either does.
// A ticket is live while its pid is and its heartbeat isn't stale (staleTicket).
// ponytail: a holder's liveness is kill(pid, 0) alone, so a reused pid shows a stale holder record (it never wedges
// the line: the first in line asks the kernel whatever the holder files say); record process start times if that misleads.
// alive(pid) is that liveness test: pidAlive, or the stand-in of a test whose verifies run in its own process.
export function verifyState(dir, { concurrent = 1, scope = "repo", repo = null, common = null, alive = pidAlive } = {}, now = Date.now()) {
	const live = (r) => (r && Number.isInteger(r.pid) && (alive(r.pid) || (Number.isInteger(r.guard) && alive(r.guard))) ? { ...r, elapsedMs: Math.max(0, now - r.since) } : null);
	let names = [];
	try { names = readdirSync(dir); } catch {}
	const waiting = names.map((n) => /^wait-(\d+)-(\d+)\.json$/.exec(n)).filter(Boolean)
		.sort((a, b) => a[1] - b[1] || a[2] - b[2])
		.map((m) => { const r = readJsonSafe(join(dir, m[0]), null); return staleTicket(r, now) ? null : live(r); }).filter(Boolean)
		.sort((a, b) => queueRank(a, now) - queueRank(b, now)) // stable: arrival order stays within each rank
		.map((w, i) => ({ ...w, position: i + 1 }));
	const holders = names.map((n) => /^holder\.(\d+)\.json$/.exec(n)).filter(Boolean)
		.map((m) => { const h = live(readJsonSafe(join(dir, m[0]), null)); return h && { ...h, slot: Number(m[1]) }; }).filter(Boolean)
		.sort((a, b) => a.slot - b.slot);
	return { scope, concurrent, repo, common, holders, waiting };
}

// Another repo's record (by its git common dir: here is the reader's) says whose it is by name; the reader's own needs no prefix.
export const repoPrefix = (r, here) => (r.repo && r.common !== here ? `${r.repo} ` : "");

// Who holds a slot, for the waiters' messages and status.
export const verifyHolder = (h, here) => `${repoPrefix(h, here)}${h.for} (pid ${h.pid})`;

// Who holds the slots a waiter of v can take, each named by name: "held by X" for one slot, "k of N slots held: X, Y" for more.
export function verifyHeld(v, name) {
	const mine = v.holders.filter((h) => h.slot < v.concurrent);
	return v.concurrent === 1 ? `held by ${mine[0] ? name(mine[0]) : "another process"}` : `${mine.length} of ${v.concurrent} slots held${mine.length ? `: ${mine.map(name).join(", ")}` : ""}`;
}

export const inLine = (n) => `${n}${(n % 100 > 10 && n % 100 < 14) ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"} in line`;

export const MAIN_CHECK = "main check"; // the loop's main check's --for: the block shows its wait on main

export const verifyTime = (r, now = Date.now()) => `${Math.floor(Math.max(0, now - r.since) / 60_000)} min`;
