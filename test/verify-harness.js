// roundhouse verify in-process: src/verify.js's startVerify, for the tests of what verify decides
// (test/verify.test.js). Two ways to run one:
//
// verifyWorld(): every effect a fake, on a fake clock. A world's repos are scratch folders with no git in them: git
// is answered from each repo's { head, main, clean, configs } (commit() moves them), the slots' locks are a map, a
// verify's pid is a number no process has (the world's `alive` says which live), its guard is nothing and its check
// is a child the test ends: enter-<name> goes on the repo's order as it starts, v.exit(code) ends it (exit-<name>).
// A signal verify sends the check ends it at once (term-<name>), unless it was started stubborn: then only SIGKILL
// does, or the test's v.exit. Tickets, holder files, results, the key and the feed are the real files. No real time
// passes: until() and ended() let what is due settle, then move the clock to its next timer, until what they wait
// for is true; with no timer left they fail at once instead of timing out.
//
// verifyHere(dir, args, opts): one verify with the real git, lockf and sh in this process (its exit awaited), for
// the tests of what it signs and reuses, which run one after another in a real repo. Only the bun process is saved.
//
// What only a process shows (the kernel dropping a dead holder's lock, the guard, signals reaching a process
// group) stays with the real `roundhouse verify` processes in test/verify.test.js.
import { spawn as nodeSpawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { verifyState } from "../src/core.js";
import { main as statusMain } from "../src/status.js";
import { startVerify } from "../src/verify.js";
import { fakeClock } from "./loop-harness.js";
import { isolatedEnv, scratchDir } from "./loop-fixture.js";

const answer = (code = 0, out = "", err = "") => ({ code, out, err, signal: null, timedOut: false });
const settle = () => new Promise((r) => setImmediate(r)); // every promise chain that waits on no timer has run by then

export function verifyWorld() {
	const clock = fakeClock(), locks = new Map(), live = new Set(), repos = new Map(), running = new Map();
	const state = scratchDir("roundhouse-verify-state-"); // $XDG_STATE_HOME: where machine scope keeps its slots
	const env = { HOME: state, XDG_STATE_HOME: state };
	const alive = (pid) => live.has(pid);
	let pids = 5_000_000, commits = 0; // pids above any real one: nothing signals them
	const git = (r, a) => {
		const s = a.join(" ");
		if (s === "rev-parse --path-format=absolute --git-common-dir") return answer(0, r.common);
		if (s === "rev-parse --show-toplevel") return answer(0, r.dir);
		if (s === "rev-parse --verify --quiet HEAD^{commit}") return r.head ? answer(0, r.head) : answer(1);
		if (s === "rev-parse --verify --quiet refs/heads/main") return r.main ? answer(0, r.main) : answer(1);
		if (s === "status --porcelain=v1 --untracked-files=all") return answer(0, r.clean ? "" : " M tracked.txt");
		if (a[0] === "show" && a[1]?.endsWith(":.roundhouse.json")) {
			const rev = a[1].slice(0, -":.roundhouse.json".length), config = r.configs[rev === "refs/heads/main" ? r.main : rev];
			return config === undefined ? answer(128, "", `fatal: path '.roundhouse.json' does not exist in '${rev}'`) : answer(0, typeof config === "string" ? config : JSON.stringify(config));
		}
		throw new Error(`the fake git has no answer for: git ${s}`);
	};
	const world = { clock, env, alive, settle, slots: join(state, "roundhouse/verify") };

	// A repo at one commit whose .roundhouse.json is config (an object, or a string for a file that isn't JSON; null: none).
	// Its checkout is dirty unless clean: a pass there is never reused, so each verify of a queue test runs its own check.
	world.repo = (config = { check: "the check" }, { clean = false } = {}) => {
		const dir = scratchDir("roundhouse-verify-");
		mkdirSync(join(dir, ".git"));
		const r = { dir, name: basename(dir), common: join(dir, ".git"), vdir: join(dir, ".git/roundhouse/verify"), head: null, main: null, clean, configs: {}, order: [] };
		// A new commit with that .roundhouse.json, HEAD's; main's too unless main: false (a branch ahead of main).
		r.commit = (next = r.configs[r.head], { main = true } = {}) => {
			r.head = (++commits).toString(16).padStart(40, "0");
			if (next !== null) r.configs[r.head] = next;
			if (main) {
				r.main = r.head;
				if (next !== null) writeFileSync(join(dir, ".roundhouse.json"), typeof next === "string" ? next : JSON.stringify(next)); // status reads the main checkout's file
			}
			return r.head;
		};
		r.commit(config);
		r.line = (slots = r.vdir) => verifyState(slots, { alive }, clock.now());
		r.waiting = (slots) => r.line(slots).waiting;
		r.feed = () => (existsSync(join(r.common, "roundhouse/feed.jsonl")) ? readFileSync(join(r.common, "roundhouse/feed.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
		r.result = (sha = r.head) => JSON.parse(readFileSync(join(r.vdir, "results", `${sha}.json`), "utf8"));
		repos.set(dir, r);
		return r;
	};

	// roundhouse verify <args> in repo r, named name on its order. stall(args): a promise a git call of this verify waits for.
	world.verify = (r, name, { args = ["--for", name], env: extra = {}, stubborn = false } = {}) => {
		const pid = ++pids, v = { name, pid, out: "", err: "", signals: [], check: null, command: null, code: undefined, stall: null };
		live.add(pid);
		const run = async (cmd, { cwd } = {}) => {
			if (cmd[0] !== "git" || !repos.has(cwd)) throw new Error(`the fake world runs only git in its repos, not: ${cmd.join(" ")} in ${cwd}`);
			await v.stall?.(cmd.slice(1));
			return git(repos.get(cwd), cmd.slice(1));
		};
		const flock = async (file) => {
			if (locks.has(file)) return { code: 75 };
			locks.set(file, v);
			return { code: 0, release: () => { if (locks.get(file) === v) locks.delete(file); } };
		};
		const spawn = (file, argv, opts) => {
			const child = Object.assign(new EventEmitter(), { pid: ++pids, kill() {}, stdin: { write() {} } });
			if (opts.stdio?.[0] === "pipe") return child; // the guard: its job is a killed verify's, which is no one's here
			live.add(child.pid);
			Object.assign(v, { check: child, command: argv.at(-1), cwd: opts.cwd });
			running.set(child.pid, { v, r, stubborn });
			r.order.push(`enter-${name}`);
			return child;
		};
		const end = (code, signal, mark) => {
			const child = v.check;
			if (!child || !live.has(child.pid)) throw new Error(`${name}'s check isn't running`);
			live.delete(child.pid);
			running.delete(child.pid);
			r.order.push(`${mark}-${name}`);
			child.emit("exit", code, signal);
		};
		const kill = (target, signal) => {
			const c = running.get(-target);
			if (!c) throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH" });
			c.v.signals.push(signal);
			if (signal === "SIGKILL" || !c.stubborn) end(null, signal, signal === "SIGKILL" ? "kill" : "term");
		};
		v.exit = (code = 0) => end(code, null, "exit");
		v.handle = startVerify({
			argv: ["verify", ...args], cwd: r.dir, env: { ...env, ...extra }, run, spawn, flock, clock, pid, alive, kill, exit: () => {},
			stdout: (text) => { v.out += `${text}\n`; }, stderr: (text) => { v.err += `${text}\n`; },
		});
		v.signal = (name) => v.handle.signal(name);
		v.handle.exited.then((code) => { live.delete(pid); v.code = code; });
		return v;
	};

	// roundhouse status in r, reading the world's line: its JSON (the default), or its text with args [].
	world.status = async (r, args = ["--json"]) => {
		let out = "";
		const code = await statusMain({ argv: ["status", ...args], cwd: r.dir, env, alive, run: async (cmd, { cwd }) => git(repos.get(cwd), cmd.slice(1)), stdout: (text) => { out += `${text}\n`; }, stderr: (text) => { out += `${text}\n`; } });
		if (code) throw new Error(`roundhouse status exited ${code}: ${out}`);
		return args.includes("--json") ? JSON.parse(out) : out;
	};

	world.until = async (what, ok) => {
		for (let steps = 0; steps < 50_000; steps++) {
			await settle();
			if (await ok()) return;
			if (!clock.next()) throw new Error(`waiting for ${what}: no timer is left that could bring it`);
		}
		throw new Error(`waiting for ${what}: not after 50000 steps of the clock`);
	};
	// The verify's exit code, once it has ended.
	world.ended = async (v) => { await world.until(`${v.name} to end`, () => v.code !== undefined); return v.code; };
	// ms of the clock pass, with whatever is due in them.
	world.pass = async (ms) => {
		let over = false;
		clock.setTimeout(() => { over = true; }, ms);
		await world.until(`${ms} ms to pass`, () => over);
	};
	// Each named verify queued in turn, behind whatever waits, 30 ms of the clock apart: arrival is the ticket's, and
	// waiters that arrived at different moments look at the lock at different moments, as real ones do.
	world.queue = async (r, names, opts) => {
		const vs = {};
		for (const n of names) {
			vs[n] = world.verify(r, n, opts);
			await world.until(`${n} to queue`, () => r.waiting(opts?.slots).some((w) => w.pid === vs[n].pid));
			await world.pass(30);
		}
		return vs;
	};
	return world;
}

// One real verify in this process: real git, lockf and sh, in dir, with the process's pid. The check's own output is dropped.
const quiet = (file, args, opts) => nodeSpawn(file, args, { ...opts, stdio: opts.stdio === "inherit" ? "ignore" : opts.stdio });
export async function verifyHere(dir, args = [], { env = isolatedEnv() } = {}) {
	let out = "", err = "";
	const code = await startVerify({ argv: ["verify", ...args], cwd: dir, env, spawn: quiet, exit: () => {}, stdout: (text) => { out += `${text}\n`; }, stderr: (text) => { err += `${text}\n`; } }).exited;
	return { code, out: out.trim(), err: err.trim() };
}
