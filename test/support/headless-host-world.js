// The headless host (src/integrations/headless-host.ts) over a fake owner, as test/support/host-lifecycle.js's host
// world. spawnOwner writes what the real owner (src/integrations/headless/owner.ts) writes into the attempt's real
// folder under the case's temp dir (owner.lock, owner.json) instead of starting a process, and `ps` is answered from an
// in-memory table of owner pids. Each world verb maps onto the closest owner behaviour:
//   timeoutNext(created)  the owner starts but omp doesn't launch in time: created has it write its lock and a "starting"
//                         record (so carrying finds it by its token), else it writes nothing (an owner that never came)
//   exit(handle, status)  omp exits and the owner ends: record finished with launch exit code status, lock removed, its pid gone
//   lose() / restore()    the workers folder becomes unreadable (chmod 000) / readable again: the host can't read the record
//   reuse(handle)         the folder's record now names another attempt, as another launch's owner would leave
//   shellIn(handle)       the same: a folder that no longer shows this attempt's token (the host has no shell to run in)
//   launches()            the owners that launched omp (or started and hung); closed() the folders with a closed marker
//   dieNext(saved)        the next owner dies while starting: after its lock (saved false: no record, so omp never ran)
//                         or after its pre-spawn "starting" record (saved true: omp may have run)
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeHeadlessHost } from "../../src/integrations/headless-host.ts";
import { workerDir, workerFiles, workersDir } from "../../src/integrations/headless/worker.ts";

const answer = (code, out = "") => ({ code, out, err: "", signal: null, timedOut: false });

export function headlessHostWorld() {
	let lost = false, timeout = null, die = null, hang = 0, launched = 0, pids = 100, statusDir = null;
	const table = new Map(), others = new Map(); // owner pid → its start; handle → the attempt its record names now
	const startOf = (pid) => `Mon Dec 18 10:00:${String(pid % 60).padStart(2, "0")} 2026`;
	const recordOf = (handle, pid, over) => ({
		attempt: others.get(handle) ?? handle, owner: { pid, start: startOf(pid) }, socket: "", launches: [{ pid: pid + 1, start: null, resume: false, at: "t", exit: null }],
		status: "running", outcome: null, cleanup: null, ...over,
	});
	const write = (handle, rec) => writeFileSync(workerFiles(workerDir(statusDir, handle)).record, JSON.stringify(rec));
	const owners = new Map(); // handle → owner pid
	const handles = () => readdirSync(workersDir(statusDir));
	return {
		launches: () => launched,
		closed: () => {
			if (lost) chmodSync(workersDir(statusDir), 0o755); // the case reads the folder; the host still can't
			try { return handles().filter((h) => existsSync(workerFiles(workerDir(statusDir, h)).closed)); } finally { if (lost) chmodSync(workersDir(statusDir), 0o000); }
		},
		timeoutNext: (created) => { timeout = { created }; },
		dieNext: (saved) => { die = { saved }; },
		lose: () => { lost = true; chmodSync(workersDir(statusDir), 0o000); },
		restore: () => { lost = false; chmodSync(workersDir(statusDir), 0o755); },
		exit: (handle, status) => {
			const pid = owners.get(handle), f = workerFiles(workerDir(statusDir, handle));
			write(handle, recordOf(handle, pid, { status: "finished", ended: "t", launches: [{ pid: pid + 1, start: null, resume: false, at: "t", exit: { code: status, signal: null, at: "t", inTurn: false, toolsRunning: 0 } }] }));
			rmSync(f.lock, { force: true });
			table.delete(pid);
		},
		reuse: (handle) => { others.set(handle, "another-launch"); write(handle, recordOf(handle, owners.get(handle), {})); },
		shellIn: (handle) => { others.set(handle, "shell"); write(handle, recordOf(handle, owners.get(handle), {})); },
		host({ dir, time, alert }) {
			statusDir = join(dir, "state");
			mkdirSync(workersDir(statusDir), { recursive: true });
			let dead = false;
			// A launch whose owner never launches omp waits out its deadline: the clock moves with its polls, as real time does.
			// A stopped loop's host is gone: its waits never resume.
			const sleep = async (n) => { const slept = time.sleep(n); if (time.now() <= hang) time.advance(); await slept; if (dead) await new Promise(() => {}); };
			const spawnOwner = (argv) => {
				const spec = JSON.parse(readFileSync(argv[4], "utf8")), pid = pids += 10, dirOf = workerDir(statusDir, spec.attempt), f = workerFiles(dirOf);
				owners.set(spec.attempt, pid);
				if (die) { // its lock and perhaps its record, then gone: ps never finds its pid
					const d = die;
					die = null;
					writeFileSync(f.lock, `${pid} ${startOf(pid)}`);
					if (d.saved) { launched++; write(spec.attempt, recordOf(spec.attempt, pid, { status: "starting", launches: [] })); }
					return { pid };
				}
				table.set(pid, startOf(pid));
				const t = timeout;
				timeout = null;
				if (t) hang = time.now() + 6000;
				if (t && !t.created) return { pid }; // an owner that never came
				writeFileSync(f.lock, `${pid} ${startOf(pid)}`);
				launched++;
				write(spec.attempt, recordOf(spec.attempt, pid, t ? { status: "starting", launches: [] } : {}));
				return { pid };
			};
			const run = async (cmd) => {
				if (cmd[0] !== "ps") throw new Error(`unexpected ${cmd.join(" ")}`);
				const start = table.get(Number(cmd[4]));
				return start ? answer(0, start) : answer(1);
			};
			const host = makeHeadlessHost({
				statusDir, platform: "darwin", uid: 501, tool: dir, env: {}, helper: () => "/bin/helper", spawnOwner, run,
				time: { now: time.now, sleep }, ms: (n) => n, alert, launchTimeoutMs: 5000,
			});
			return { host, start: () => host.start(), stop: () => { dead = true; } };
		},
	};
}
