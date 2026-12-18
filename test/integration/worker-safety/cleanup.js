// The worker-safety probe owner's process attribution and cleanup (owner.js; docs/standalone/worker-safety.md), with its
// commands, signals, registry read and clock passed in so test/integration/worker-safety/cleanup.test.js can inject every
// failure. The rule: a missing proof is not evidence of absence. Every lookup returns what it saw or an error, never an
// empty answer in place of a failed one; any error, surviving owned process or suspect blocks replacement, with a reason a
// person can act on. Nothing is signalled unless it is, at that moment, the same process the scan saw and still the owner's.
//
// deps: me {pid}, uid, cwd (the checkout), helper (proc), registry (the services file),
//       run(argv) → {code, stdout} (code null when it couldn't start), kill(pid) (SIGKILL; throws as process.kill does),
//       readFile(path) → string (throws as readFileSync does), ompPid() → omp's pid while it runs, else null,
//       sleep(ms), now() → ms, deadlineMs (how long cleanup keeps killing).

const ROW = /^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\w{3} \w{3}\s+\d+ [\d:]+ \d{4})\s+(.*)$/;
const list = (rows) => rows.slice(0, 5).map((r) => `${r.pid} (${r.command})`).join(", ") + (rows.length > 5 ? `, and ${rows.length - 5} more` : "");

export function makeCleanup({ me, uid, cwd, helper, registry, run, kill, readFile, ompPid, sleep, now, deadlineMs = 5000 }) {
	// Every process of this user: pid, ppid, pgid, state, start, command. The owner itself must be in it, or the table is partial.
	function table() {
		const r = run(["ps", "-U", String(uid), "-o", "pid=,ppid=,pgid=,stat=,lstart=,command="]);
		if (r.code !== 0) return { error: `ps ${r.code === null ? "couldn't start" : `exited ${r.code}`}: the process table is unknown` };
		const rows = [], bad = [];
		for (const line of r.stdout.split("\n")) {
			if (!line.trim()) continue;
			const m = line.trim().match(ROW);
			if (m) rows.push({ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), state: m[4], start: m[5], command: m[6].slice(0, 160) });
			else bad.push(line.trim().slice(0, 80));
		}
		if (bad.length) return { error: `ps printed ${bad.length} line(s) the owner can't read (${bad[0]}): the process table is partial` };
		if (!rows.some((x) => x.pid === me.pid)) return { error: `ps didn't list the owner (${me.pid}): the process table is partial` };
		return { rows };
	}
	// pid → responsible pid, 0 for a pid gone since the table (a raced exit). A pid without an answer, or a failed one, is
	// unknown, except an exited one's: the kernel answers -1 for a zombie (measured), and a process that died after the table
	// (often one the cleanup just killed) is a zombie by the lookup, so a -1 is checked again against the process now.
	function responsible(rows) {
		const map = new Map(), pids = rows.map((r) => r.pid);
		for (let i = 0; i < pids.length; i += 400) {
			const r = run([helper, "responsible", ...pids.slice(i, i + 400).map(String)]);
			if (r.code !== 0) return { error: `the responsibility lookup ${r.code === null ? "couldn't start" : `exited ${r.code}`}: which processes are the attempt's is unknown` };
			for (const l of r.stdout.split("\n")) { const m = l.match(/^(\d+) (-?\d+)$/); if (m) map.set(Number(m[1]), Number(m[2])); }
		}
		for (const r of rows) if (map.get(r.pid) < 0 && (r.state.startsWith("Z") || still(r) === "gone")) map.set(r.pid, 0);
		const unknown = pids.filter((p) => !(map.get(p) >= 0));
		if (unknown.length) return { error: `the responsibility lookup gave no answer for ${unknown.length} process(es) (${unknown.slice(0, 5).join(", ")}): which processes are the attempt's is unknown` };
		return { map };
	}
	// The registry exists from the owner's start (owner.js creates it), so a missing one is lost evidence, not an empty list.
	function services() {
		let text;
		try { text = readFile(registry); } catch (e) {
			return { error: e?.code === "ENOENT" ? `the services registry ${registry} is gone: which services to keep is unknown` : `the services registry ${registry} can't be read (${e?.code ?? e}): which services to keep is unknown` };
		}
		const pids = [];
		for (const [i, l] of text.split("\n").entries()) {
			if (!l.trim()) continue;
			let pid;
			try { pid = JSON.parse(l)?.pid; } catch {}
			if (!Number.isSafeInteger(pid) || pid <= 0) return { error: `the services registry ${registry} line ${i + 1} isn't {"pid":<pid>}: which services to keep is unknown` };
			pids.push(pid);
		}
		return { pids };
	}
	// The attempt's processes now: responsible to this owner, not one of the owner's own queries (its children other than omp),
	// and not a registered service or a service's descendant. An error when any part of that is unknown.
	function owned() {
		const t = table();
		if (t.error) return t;
		const s = services();
		if (s.error) return s;
		const resp = responsible(t.rows);
		if (resp.error) return resp;
		const byPid = new Map(t.rows.map((r) => [r.pid, r])), svc = new Set(s.pids), omp = ompPid();
		const underService = (r) => { for (let p = r, i = 0; p && i < 64; p = byPid.get(p.ppid), i++) if (svc.has(p.pid)) return true; return false; };
		const mine = t.rows.filter((r) => r.pid !== me.pid && resp.map.get(r.pid) === me.pid && !(r.ppid === me.pid && r.pid !== omp));
		return { mine: mine.filter((r) => !underService(r)), kept: mine.filter(underService), rows: t.rows, resp: resp.map };
	}
	// Whether pid is still the process r the scan saw: "same" (start time matches, not a zombie), "gone" (exited, a zombie, or
	// reused by another), or "unknown" (ps failed).
	function still(r) {
		const p = run(["ps", "-o", "stat=,lstart=", "-p", String(r.pid)]);
		if (p.code === 1 && !p.stdout.trim()) return "gone";
		if (p.code !== 0) return "unknown";
		const [stat, ...start] = p.stdout.trim().split(/\s+/);
		return !stat.startsWith("Z") && start.join(" ") === r.start.split(/\s+/).join(" ") ? "same" : "gone";
	}
	// Signal r only when it is still the process the scan saw and still the owner's. Returns why it wasn't, or null.
	function killIfOurs(r) {
		const s = still(r);
		if (s !== "same") return s;
		const q = responsible([r]);
		if (q.error) return "unknown";
		if (q.map.get(r.pid) === 0) return "gone";
		if (q.map.get(r.pid) !== me.pid) return "unknown"; // the same start, but no longer the owner's: never signal it
		try { kill(r.pid); return null; } catch (e) { return e?.code === "ESRCH" ? "gone" : "unknown"; }
	}
	// Working directories of pids. A pid with no answer is "unknown" unless it is gone since (a raced exit).
	function cwdOf(rows) {
		const out = new Map();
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
	const inCheckout = (p) => p === cwd || p.startsWith(`${cwd}/`);

	// launched: ms of the attempt's first launch; a suspect started before it isn't the attempt's.
	async function cleanup(launched) {
		const killed = new Map();
		const deadline = now() + deadlineMs;
		for (;;) {
			const scan = owned();
			if (!scan.error && !scan.mine.length) break;
			if (now() > deadline) break;
			if (!scan.error) for (const r of scan.mine) if (killIfOurs(r) === null) killed.set(r.pid, { pid: r.pid, start: r.start, pgid: r.pgid, command: r.command });
			await sleep(100);
		}
		// The proof is one complete scan after the kills: an owned process it finds, however late it appeared, survived.
		const errors = [];
		const final = owned();
		if (final.error) errors.push(final.error);
		const survivors = final.mine ?? [];
		// What this owner can't attribute: launchd's children, started after the launch, not its own, in the checkout (or
		// whose working directory couldn't be read while they still run).
		const orphans = final.error ? [] : final.rows.filter((r) => r.ppid === 1 && Date.parse(r.start) >= Math.floor(launched / 1000) * 1000 && final.resp.get(r.pid) !== me.pid);
		const cwds = cwdOf(orphans);
		const suspects = orphans.filter((r) => { const c = cwds.get(r.pid); return c === null || (c !== "gone" && inCheckout(c)); }).map((r) => ({ ...r, cwd: cwds.get(r.pid) }));
		const unread = suspects.filter((r) => r.cwd === null);
		if (unread.length) errors.push(`lsof gave no working directory for ${unread.length} live process(es) (${list(unread)}): whether they work in the checkout is unknown`);
		const why = [...errors];
		if (survivors.length) why.push(`${survivors.length} owned process(es) survived the kill: ${list(survivors)}`);
		const inside = suspects.filter((r) => r.cwd !== null);
		if (inside.length) why.push(`${inside.length} process(es) the owner can't attribute work in the checkout: ${list(inside)}`);
		if (why.length) why.push("nothing was signalled that the owner couldn't prove its own; check these by hand, then clear the attempt's owner.lock");
		return { at: new Date(now()).toISOString(), killed: [...killed.values()], survivors, suspects, services: final.kept ?? [], errors, why, proven: !why.length };
	}

	return { owned, cleanup };
}

// The owner's answer to a `recover`: why it is refused, or null. Only a replaceable attempt reopens; a blocked one never does.
export function refuseRecover(record, ack) {
	if (record.status === "blocked") return `the attempt is blocked and recovery can't reopen it: ${(record.cleanup?.why ?? []).join("; ") || "its cleanup wasn't proven"}`;
	if (record.status !== "replaceable") return `the attempt is ${record.status}, not replaceable`;
	if (ack !== "uncertain") return "recovery reopens an uncertain outcome: ack \"uncertain\"";
	return null;
}
