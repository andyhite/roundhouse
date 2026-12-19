// The headless owner's cleanup (src/integrations/headless/cleanup.ts) on a fake process table: every command it runs (ps, the
// responsibility helper, lsof), every signal and the services registry are answered in-process, so each lookup failure is
// injected deterministically and no real process is ever signalled.
import { describe, expect, test } from "bun:test";
import { makeCleanup, refuseRecover } from "../../../../src/integrations/headless/cleanup.ts";

const OWNER = 500, CWD = "/work/repo", LAUNCHED = Date.parse("2026-12-18T10:00:00");
const start = (s) => `Fri Dec 18 10:00:${String(s).padStart(2, "0")} 2026`;

// procs: { pid, ppid, start, command, resp, cwd }; faults: what to break, each a function of the call so a fault can be
// limited to some calls. onScan(n, world) runs before the n-th full ps scan (a late survivor appears there).
function world({ procs = [], registry = "", faults = {}, onScan } = {}) {
	const w = { procs: new Map(), killed: [], calls: [], scans: 0, clock: LAUNCHED + 60_000, registry };
	const add = (p) => w.procs.set(p.pid, { ppid: 1, pgid: p.pid, state: "S", start: start(5), resp: OWNER, cwd: CWD, ...p });
	w.add = add;
	add({ pid: OWNER, ppid: 1, start: start(0), command: "bun owner.js", resp: OWNER });
	for (const p of procs) add(p);
	const run = (argv) => {
		w.calls.push(argv);
		if (argv[0] === "ps" && argv[1] === "-U") {
			w.scans++;
			onScan?.(w.scans, w);
			const f = faults.ps?.(w.scans);
			if (f) return f;
			return { code: 0, stdout: [...w.procs.values()].map((p) => `${p.pid} ${p.ppid} ${p.pgid} ${p.state} ${p.start} ${p.command}`).join("\n") };
		}
		if (argv[0] === "ps" && argv[1] === "-o") {
			const f = faults.psOne?.(argv);
			if (f) return f;
			const p = w.procs.get(Number(argv[4]));
			return p ? { code: 0, stdout: `${p.nowState ?? p.state} ${p.start}\n` } : { code: 1, stdout: "" };
		}
		if (argv[0] === "proc") {
			const f = faults.helper?.(argv);
			if (f) return f;
			const pids = argv.slice(2).map(Number).filter((p) => !faults.omit?.has(p));
			return { code: 0, stdout: pids.map((p) => `${p} ${w.procs.get(p)?.resp ?? 0}`).join("\n") };
		}
		if (argv[0] === "lsof") {
			const f = faults.lsof?.(argv);
			if (f) return f;
			const asked = argv.at(-1).split(",").map(Number), pids = asked.filter((p) => w.procs.has(p) && !faults.noCwd?.has(p));
			return { code: pids.length === asked.length ? 0 : 1, stdout: pids.map((p) => `p${p}\nfcwd\nn${w.procs.get(p).cwd}`).join("\n") };
		}
		throw new Error(`unexpected command ${argv.join(" ")}`);
	};
	const kill = (pid) => {
		if (!w.procs.has(pid)) throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
		w.killed.push(pid); w.procs.delete(pid);
	};
	const readFile = () => { if (w.registry instanceof Error) throw w.registry; return w.registry; };
	w.attribution = makeCleanup({
		me: { pid: OWNER }, uid: 501, cwd: CWD, helper: "proc", registry: "/runs/a.services", run, kill, readFile,
		ompPid: () => null, sleep: async (ms) => { w.clock += ms; }, now: () => w.clock, deadlineMs: 1000,
	});
	w.cleanup = () => w.attribution.cleanup(LAUNCHED);
	return w;
}
const blocked = (c) => { expect(c.proven).toBe(false); expect(c.why.at(-1)).toMatch(/check these by hand/); };

describe("a failed or partial lookup blocks, and nothing unproven is signalled", () => {
	test("ps fails on every scan: blocked, naming ps, nothing killed", async () => {
		const w = world({ procs: [{ pid: 601, command: "sleep 1" }], faults: { ps: () => ({ code: 1, stdout: "" }) } });
		const c = await w.cleanup();
		blocked(c);
		expect(c.errors[0]).toMatch(/ps exited 1: the process table is unknown/);
		expect(w.killed).toEqual([]);
	});

	test("ps that exits 0 but lists only part of the table (not the owner): blocked", async () => {
		const w = world({ procs: [{ pid: 601, command: "sleep 1" }], faults: { ps: () => ({ code: 0, stdout: `601 1 601 S ${start(5)} sleep 1` }) } });
		const c = await w.cleanup();
		blocked(c);
		expect(c.errors[0]).toMatch(/didn't list the owner/);
		expect(w.killed).toEqual([]);
	});

	test("the responsibility lookup omits a process: blocked, that process neither killed nor called absent", async () => {
		const w = world({ procs: [{ pid: 601, command: "sleep 1" }, { pid: 602, command: "sleep 2" }], faults: { omit: new Set([602]) } });
		const c = await w.cleanup();
		blocked(c);
		expect(c.errors[0]).toMatch(/no answer for 1 process\(es\) \(602\)/);
		expect(w.killed).toEqual([]);
		expect(w.procs.has(602)).toBe(true);
	});

	test("a live process the responsibility lookup answers -1 for: blocked, not signalled", async () => {
		const w = world({ procs: [{ pid: 601, command: "sleep 1", resp: -1 }] });
		const c = await w.cleanup();
		blocked(c);
		expect(c.errors[0]).toMatch(/no answer for 1 process\(es\) \(601\)/);
		expect(w.killed).toEqual([]);
	});

	test("a zombie (answered -1, as the kernel does) has exited: no block", async () => {
		const w = world({ procs: [{ pid: 690, ppid: 77, state: "Z", command: "lsof", resp: -1 }] });
		const c = await w.cleanup();
		expect(c.proven).toBe(true);
		expect(w.killed).toEqual([]);
	});

	test("a process that became a zombie after the table (answered -1) has exited: no block", async () => {
		const w = world({ procs: [{ pid: 691, ppid: 77, state: "S", nowState: "Z", command: "dying", resp: -1 }] });
		const c = await w.cleanup();
		expect(c.proven).toBe(true);
		expect(w.killed).toEqual([]);
	});

	test("the responsibility helper exits non-zero: blocked", async () => {
		const w = world({ procs: [{ pid: 601, command: "sleep 1" }], faults: { helper: () => ({ code: 1, stdout: "" }) } });
		const c = await w.cleanup();
		blocked(c);
		expect(c.errors[0]).toMatch(/responsibility lookup exited 1/);
		expect(w.killed).toEqual([]);
	});

	for (const [name, registry, why] of [
		["unreadable", Object.assign(new Error("EACCES"), { code: "EACCES" }), /can't be read \(EACCES\)/],
		["gone", Object.assign(new Error("ENOENT"), { code: "ENOENT" }), /is gone/],
		["malformed", '{"pid":700}\n{"pid":\n', /line 2 isn't/],
	]) {
		test(`a ${name} services registry: blocked, and neither the service nor anything else is killed`, async () => {
			const w = world({ procs: [{ pid: 700, command: "the service" }, { pid: 701, ppid: 700, command: "its worker" }, { pid: 601, command: "sleep 1" }], registry });
			const c = await w.cleanup();
			blocked(c);
			expect(c.errors[0]).toMatch(why);
			expect(c.errors[0]).toMatch(/which services to keep is unknown/);
			expect(w.killed).toEqual([]);
		});
	}

	test("a late survivor the final scan finds: blocked, listed as a survivor", async () => {
		// the first scans see 601 and kill it; 602 appears only in the final scan, after the loop saw an empty table
		const w = world({ procs: [{ pid: 601, command: "sleep 1" }], onScan: (n, x) => { if (n === 3) x.add({ pid: 602, command: "late child" }); } });
		const c = await w.cleanup();
		blocked(c);
		expect(w.killed).toEqual([601]);
		expect(c.survivors.map((s) => s.pid)).toEqual([602]);
		expect(c.why[0]).toMatch(/1 owned process\(es\) survived the kill: 602 \(late child\)/);
	});

	test("a suspect whose working directory can't be read while it runs: blocked, reported, not signalled", async () => {
		const w = world({ procs: [{ pid: 650, command: "disclaimed thing", resp: 650 }], faults: { noCwd: new Set([650]) } });
		const c = await w.cleanup();
		blocked(c);
		expect(c.suspects).toEqual([expect.objectContaining({ pid: 650, cwd: null })]);
		expect(c.errors[0]).toMatch(/no working directory for 1 live process/);
		expect(w.killed).toEqual([]);
	});

	test("lsof failing outright: every live suspect candidate blocks", async () => {
		const w = world({ procs: [{ pid: 650, command: "elsewhere", resp: 650, cwd: "/tmp" }], faults: { lsof: () => ({ code: null, stdout: "" }) } });
		const c = await w.cleanup();
		blocked(c);
		expect(c.suspects.map((s) => s.pid)).toEqual([650]);
		expect(w.killed).toEqual([]);
	});

	test("revalidation can't tell whether the pid is still the scanned process: not signalled, so it survives and blocks", async () => {
		const w = world({ procs: [{ pid: 601, command: "sleep 1" }], faults: { psOne: () => ({ code: null, stdout: "" }) } });
		const c = await w.cleanup();
		blocked(c);
		expect(w.killed).toEqual([]);
		expect(c.survivors.map((s) => s.pid)).toEqual([601]);
	});

	test("a pid reused by another process between scan and kill is not signalled", async () => {
		// the scan sees 601 as the attempt's; before the kill it is another process (another start time, not the owner's)
		let reused = false;
		const w = world({ procs: [{ pid: 601, command: "sleep 1" }], faults: { psOne: (argv) => { if (!reused && argv[4] === "601") { reused = true; w.procs.set(601, { pid: 601, ppid: 1, pgid: 601, start: start(9), resp: 77, cwd: "/tmp", command: "unrelated" }); } return null; } } });
		const c = await w.cleanup();
		expect(w.killed).toEqual([]);
		expect(w.procs.get(601).command).toBe("unrelated");
		expect(c.proven).toBe(true);
	});

	test("a transient lookup failure in the final proof is taken again: the planted suspect is still checked and reported", async () => {
		// 602 (not the attempt's, still running) gets no answer once, in the first final observation (scan 2): a mid-exit
		// moment, not evidence. The retried observation is complete, so the suspect 650 working in the checkout blocks.
		const faults = {};
		const w = world({
			procs: [{ pid: 650, command: "disclaimed sleep", resp: 650 }, { pid: 602, ppid: 77, command: "busy", resp: 77, cwd: "/tmp" }],
			faults, onScan: (n) => { faults.omit = n === 2 ? new Set([602]) : undefined; },
		});
		const c = await w.cleanup();
		blocked(c);
		expect(w.scans).toBe(3);
		expect(c.errors).toEqual([]);
		expect(c.why[0]).toMatch(/1 process\(es\) the owner can't attribute work in the checkout: 650 \(disclaimed sleep\)/);
		expect(c.suspects.map((s) => s.pid)).toEqual([650]);
		expect(w.killed).toEqual([]);
	});

	test("a final-proof failure that lasts the whole budget blocks, and the proof stops at the deadline", async () => {
		const faults = {};
		const w = world({ procs: [{ pid: 650, command: "disclaimed sleep", resp: 650 }], faults, onScan: (n) => { faults.omit = n >= 2 ? new Set([650]) : undefined; } });
		const c = await w.cleanup();
		blocked(c);
		expect(c.errors[0]).toMatch(/no answer for 1 process\(es\) \(650\)/);
		expect(w.clock - (LAUNCHED + 60_000)).toBeLessThanOrEqual(1100);
		expect(w.killed).toEqual([]);
	});

	test("a cleanup that can't prove itself can't be recovered", () => {
		const record = { status: "blocked", cleanup: { why: ["ps exited 1: the process table is unknown"] } };
		expect(refuseRecover(record, "uncertain")).toMatch(/blocked and recovery can't reopen it: ps exited 1/);
		expect(refuseRecover({ status: "interrupted" }, "uncertain")).toMatch(/interrupted, not replaceable/);
		expect(refuseRecover({ status: "replaceable" }, undefined)).toMatch(/ack "uncertain"/);
		expect(refuseRecover({ status: "replaceable" }, "uncertain")).toBe(null);
	});
});

describe("what was proven still passes", () => {
	test("owned processes are killed and the attempt is replaceable", async () => {
		const w = world({ procs: [{ pid: 601, command: "sleep 1" }, { pid: 602, ppid: 601, command: "child" }, { pid: 603, ppid: 1, pgid: 603, command: "escaped" }] });
		const c = await w.cleanup();
		expect(c).toMatchObject({ proven: true, errors: [], why: [], survivors: [], suspects: [] });
		expect(w.killed.sort()).toEqual([601, 602, 603]);
	});

	test("a registered service and its descendants are kept; an unrelated process is untouched", async () => {
		const w = world({
			registry: '{"pid":700}\n',
			procs: [{ pid: 700, command: "service" }, { pid: 701, ppid: 700, command: "its worker" }, { pid: 601, command: "sleep 1" }, { pid: 800, command: "unrelated", resp: 800, cwd: "/elsewhere" }],
		});
		const c = await w.cleanup();
		expect(c.proven).toBe(true);
		expect(w.killed).toEqual([601]);
		expect(c.services.map((s) => s.pid).sort()).toEqual([700, 701]);
		expect(w.procs.has(800)).toBe(true);
	});

	test("an empty registry is a valid empty list", async () => {
		const w = world({ procs: [{ pid: 601, command: "sleep 1" }] });
		expect((await w.cleanup()).proven).toBe(true);
	});

	test("a process that exits between the scan and the kill is a raced exit, not a failure", async () => {
		const w = world({ procs: [{ pid: 601, command: "sleep 1" }], faults: { psOne: (argv) => { if (argv[4] === "601") w.procs.delete(601); return null; } } });
		const c = await w.cleanup();
		expect(c.proven).toBe(true);
		expect(w.killed).toEqual([]);
	});

	test("a candidate suspect gone before lsof reads it (lsof exits 1) is valid absence", async () => {
		const w = world({ procs: [{ pid: 650, command: "short-lived", resp: 650 }], faults: { lsof: () => { w.procs.delete(650); return null; } } });
		const c = await w.cleanup();
		expect(c.proven).toBe(true);
		expect(w.calls.some((a) => a[0] === "lsof")).toBe(true);
	});

	test("a checkout-prefixed sibling directory isn't the checkout", async () => {
		const w = world({ procs: [{ pid: 650, command: "sibling", resp: 650, cwd: `${CWD}-other` }, { pid: 651, command: "inside", resp: 651, cwd: `${CWD}/sub` }] });
		const c = await w.cleanup();
		expect(c.suspects.map((s) => s.pid)).toEqual([651]);
		expect(c.proven).toBe(false);
		expect(w.killed).toEqual([]);
	});
});
