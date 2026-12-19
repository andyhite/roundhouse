// The headless owner's process attribution and cleanup (owner.ts; docs/standalone/worker-safety.md), with its commands,
// signals, registry read and clock passed in so test/src/integrations/headless/cleanup.test.js can inject every failure. The
// rule: a missing proof is not evidence of absence. Every lookup returns what it saw or an error, never an empty answer in
// place of a failed one; any error, surviving owned process or suspect blocks replacement, with a reason a person can act
// on. Nothing is signalled unless it is, at that moment, the same process the scan saw and still the owner's.
import { errCode, isRecord } from "../../runtime/files.ts";
import type { Cleanup, OwnerRecord, ScannedProcess } from "./worker.ts";

export interface CleanupDeps {
	me: { pid: number };
	uid: number;
	cwd: string; // the checkout
	helper: string; // proc
	registry: string; // the services file
	run: (argv: string[]) => { code: number | null; stdout: string }; // code null when it couldn't start
	kill: (pid: number) => void; // SIGKILL; throws as process.kill does
	readFile: (path: string) => string; // throws as readFileSync does
	ompPid: () => number | null; // omp's pid while it runs
	sleep: (ms: number) => Promise<void>;
	now: () => number;
	deadlineMs?: number; // how long cleanup keeps killing
}
type Failed = { error: string };
type Owned = { error?: undefined; mine: ScannedProcess[]; kept: ScannedProcess[]; rows: ScannedProcess[]; resp: Map<number, number> };

const ROW = /^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\w{3} \w{3}\s+\d+ [\d:]+ \d{4})\s+(.*)$/;
const list = (rows: ScannedProcess[]): string => rows.slice(0, 5).map((r) => `${r.pid} (${r.command})`).join(", ") + (rows.length > 5 ? `, and ${rows.length - 5} more` : "");
const exitedWith = (code: number | null): string => (code === null ? "couldn't start" : `exited ${code}`);

export function makeCleanup({ me, uid, cwd, helper, registry, run, kill, readFile, ompPid, sleep, now, deadlineMs = 5000 }: CleanupDeps) {
	// Every process of this user: pid, ppid, pgid, state, start, command. The owner itself must be in it, or the table is partial.
	function table(): Failed | { error?: undefined; rows: ScannedProcess[] } {
		const r = run(["ps", "-U", String(uid), "-o", "pid=,ppid=,pgid=,stat=,lstart=,command="]);
		if (r.code !== 0) return { error: `ps ${exitedWith(r.code)}: the process table is unknown` };
		const rows: ScannedProcess[] = [], bad: string[] = [];
		for (const line of r.stdout.split("\n")) {
			if (!line.trim()) continue;
			const m = ROW.exec(line.trim());
			if (m) rows.push({ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), state: m[4]!, start: m[5]!, command: m[6]!.slice(0, 160) });
			else bad.push(line.trim().slice(0, 80));
		}
		if (bad.length) return { error: `ps printed ${bad.length} line(s) the owner can't read (${bad[0]}): the process table is partial` };
		if (!rows.some((x) => x.pid === me.pid)) return { error: `ps didn't list the owner (${me.pid}): the process table is partial` };
		return { rows };
	}
	// pid → responsible pid, 0 for a pid gone since the table (a raced exit). A pid without an answer, or a failed one, is
	// unknown, except an exited one's: the kernel answers -1 for a zombie (measured), and a process that died after the table
	// (often one the cleanup just killed) is a zombie by the lookup, so a -1 is checked again against the process now.
	function responsible(rows: ScannedProcess[]): Failed | { error?: undefined; map: Map<number, number> } {
		const map = new Map<number, number>(), pids = rows.map((r) => r.pid);
		for (let i = 0; i < pids.length; i += 400) {
			const r = run([helper, "responsible", ...pids.slice(i, i + 400).map(String)]);
			if (r.code !== 0) return { error: `the responsibility lookup ${exitedWith(r.code)}: which processes are the attempt's is unknown` };
			for (const l of r.stdout.split("\n")) { const m = /^(\d+) (-?\d+)$/.exec(l); if (m) map.set(Number(m[1]), Number(m[2])); }
		}
		for (const r of rows) if ((map.get(r.pid) ?? 0) < 0 && (r.state.startsWith("Z") || still(r) === "gone")) map.set(r.pid, 0);
		const unknown = pids.filter((p) => !((map.get(p) ?? -1) >= 0));
		if (unknown.length) return { error: `the responsibility lookup gave no answer for ${unknown.length} process(es) (${unknown.slice(0, 5).join(", ")}): which processes are the attempt's is unknown` };
		return { map };
	}
	// The registry exists from the owner's start (owner.ts creates it), so a missing one is lost evidence, not an empty list.
	function services(): Failed | { error?: undefined; pids: number[] } {
		let text: string;
		try { text = readFile(registry); } catch (e) {
			const code = errCode(e);
			return { error: code === "ENOENT" ? `the services registry ${registry} is gone: which services to keep is unknown` : `the services registry ${registry} can't be read (${code ?? String(e)}): which services to keep is unknown` };
		}
		const pids: number[] = [];
		for (const [i, l] of text.split("\n").entries()) {
			if (!l.trim()) continue;
			let pid: unknown;
			try { const o: unknown = JSON.parse(l); pid = isRecord(o) ? o.pid : undefined; } catch { /* not JSON: refused below */ }
			if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) return { error: `the services registry ${registry} line ${i + 1} isn't {"pid":<pid>}: which services to keep is unknown` };
			pids.push(pid);
		}
		return { pids };
	}
	// The attempt's processes now: responsible to this owner, not one of the owner's own queries (its children other than omp),
	// and not a registered service or a service's descendant. An error when any part of that is unknown.
	function owned(): Failed | Owned {
		const t = table();
		if (t.error !== undefined) return t;
		const s = services();
		if (s.error !== undefined) return s;
		const resp = responsible(t.rows);
		if (resp.error !== undefined) return resp;
		const byPid = new Map(t.rows.map((r) => [r.pid, r])), svc = new Set(s.pids), omp = ompPid();
		const underService = (r: ScannedProcess): boolean => { for (let p: ScannedProcess | undefined = r, i = 0; p && i < 64; p = byPid.get(p.ppid), i++) if (svc.has(p.pid)) return true; return false; };
		const mine = t.rows.filter((r) => r.pid !== me.pid && resp.map.get(r.pid) === me.pid && !(r.ppid === me.pid && r.pid !== omp));
		return { mine: mine.filter((r) => !underService(r)), kept: mine.filter(underService), rows: t.rows, resp: resp.map };
	}
	// Whether pid is still the process r the scan saw: "same" (start time matches, not a zombie), "gone" (exited, a zombie, or
	// reused by another), or "unknown" (ps failed).
	function still(r: ScannedProcess): "same" | "gone" | "unknown" {
		const p = run(["ps", "-o", "stat=,lstart=", "-p", String(r.pid)]);
		if (p.code === 1 && !p.stdout.trim()) return "gone";
		if (p.code !== 0) return "unknown";
		const [stat = "", ...start] = p.stdout.trim().split(/\s+/);
		return !stat.startsWith("Z") && start.join(" ") === r.start.split(/\s+/).join(" ") ? "same" : "gone";
	}
	// Signal r only when it is still the process the scan saw and still the owner's. Returns why it wasn't, or null.
	function killIfOurs(r: ScannedProcess): string | null {
		const s = still(r);
		if (s !== "same") return s;
		const q = responsible([r]);
		if (q.error !== undefined) return "unknown";
		if (q.map.get(r.pid) === 0) return "gone";
		if (q.map.get(r.pid) !== me.pid) return "unknown"; // the same start, but no longer the owner's: never signal it
		try { kill(r.pid); return null; } catch (e) { return errCode(e) === "ESRCH" ? "gone" : "unknown"; }
	}
	// Working directories of pids. A pid with no answer is "unknown" (null) unless it is gone since (a raced exit).
	function cwdOf(rows: ScannedProcess[]): Map<number, string | null> {
		const out = new Map<number, string | null>();
		if (!rows.length) return out;
		// lsof exits 1 when a listed pid has gone: its rows for the others still count.
		const r = run(["lsof", "-a", "-d", "cwd", "-Fpn", "-p", rows.map((x) => x.pid).join(",")]);
		if (r.code === 0 || r.code === 1) {
			let pid = 0;
			for (const l of r.stdout.split("\n")) { if (l[0] === "p") pid = Number(l.slice(1)); else if (l[0] === "n" && pid) out.set(pid, l.slice(1)); }
		}
		for (const x of rows) if (!out.has(x.pid)) out.set(x.pid, still(x) === "gone" ? "gone" : null);
		return out;
	}
	const inCheckout = (p: string): boolean => p === cwd || p.startsWith(`${cwd}/`);

	// launched: ms of the attempt's first launch; a suspect started before it isn't the attempt's.
	async function cleanup(launched: number): Promise<Cleanup> {
		const killed = new Map<number, Cleanup["killed"][number]>();
		const deadline = now() + deadlineMs;
		for (;;) {
			const scan = owned();
			if (scan.error === undefined && !scan.mine.length) break;
			if (now() > deadline) break;
			if (scan.error === undefined) for (const r of scan.mine) if (killIfOurs(r) === null) killed.set(r.pid, { pid: r.pid, start: r.start, pgid: r.pgid, command: r.command });
			await sleep(100);
		}
		// The proof is one complete observation after the kills: an owned process it finds, however late it appeared, survived.
		// An observation with missing evidence (a lookup that failed or gave no answer, as a process mid-exit can for a moment)
		// is taken again while the cleanup's budget lasts; only the last one counts, so an error still standing at the deadline
		// blocks, and a survivor or suspect a complete one finds is never retried away.
		let o = observe(launched);
		while (o.errors.length && now() <= deadline) { await sleep(100); o = observe(launched); }
		const { errors, survivors, suspects, kept } = o;
		const why = [...errors];
		if (survivors.length) why.push(`${survivors.length} owned process(es) survived the kill: ${list(survivors)}`);
		const inside = suspects.filter((r) => r.cwd !== null);
		if (inside.length) why.push(`${inside.length} process(es) the owner can't attribute work in the checkout: ${list(inside)}`);
		if (why.length) why.push("nothing was signalled that the owner couldn't prove its own; check these by hand, then clear the attempt's owner.lock");
		return { at: new Date(now()).toISOString(), killed: [...killed.values()], survivors, suspects, services: kept, errors, why, proven: !why.length };
	}
	// One complete observation: the owned scan, and what this owner can't attribute: launchd's children, started after the
	// launch, not its own, in the checkout (or whose working directory couldn't be read while they still run).
	function observe(launched: number) {
		const final = owned();
		if (final.error !== undefined) return { errors: [final.error], survivors: [], suspects: [], kept: [] };
		const orphans = final.rows.filter((r) => r.ppid === 1 && Date.parse(r.start) >= Math.floor(launched / 1000) * 1000 && final.resp.get(r.pid) !== me.pid);
		const cwds = cwdOf(orphans);
		const suspects = orphans.filter((r) => { const c = cwds.get(r.pid); return c === null || (c !== "gone" && c !== undefined && inCheckout(c)); }).map((r) => ({ ...r, cwd: cwds.get(r.pid) ?? null }));
		const unread = suspects.filter((r) => r.cwd === null);
		const errors = unread.length ? [`lsof gave no working directory for ${unread.length} live process(es) (${list(unread)}): whether they work in the checkout is unknown`] : [];
		return { errors, survivors: final.mine, suspects, kept: final.kept };
	}

	return { owned, cleanup };
}

// The owner's answer to a `recover`: why it is refused, or null. Only a replaceable attempt reopens; a blocked one never does.
export function refuseRecover(record: OwnerRecord, ack: unknown): string | null {
	if (record.status === "blocked") return `the attempt is blocked and recovery can't reopen it: ${(record.cleanup?.why ?? []).join("; ") || "its cleanup wasn't proven"}`;
	if (record.status !== "replaceable") return `the attempt is ${record.status}, not replaceable`;
	if (ack !== "uncertain") return "recovery reopens an uncertain outcome: ack \"uncertain\"";
	return null;
}
