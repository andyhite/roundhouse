// roundhouse verify in-process: src/publish/verify.ts's startVerify with every effect a fake, on a fake clock, for the tests
// of what verify decides and what it signs and reuses (test/src/publish/verify.test.js), and for the loop's main check in
// test/support/loop-harness.js.
//
// verifyWorld({ clock, model }): a world's repos are scratch folders with no git in them: git is answered from the
// world's git model (test/support/git-model.js; w.repo(config) commits a .roundhouse/config.json, r.commit(config) another, w.model.git
// runs anything else a test does to a repo), the slots' locks are a map (with the lock files lockf leaves), a verify's pid
// is a number no process has (the world's `alive` says which live), its guard is nothing and its check is a child that
// ends in one of two ways. Given an effect (the verify's `effect`, else its repo's r.effect, else the world's w.effect),
// the check runs it as it starts, effect({ cwd, env, command, v }), on the real files and the model: a number (or a
// promise of one) is its exit code, an { code, out } its output too (what the verify's caller reads after verify's own);
// undefined leaves it running. Otherwise the test ends it: enter-<name> goes on the repo's order as it starts,
// v.exit(code) ends it (exit-<name>). A signal verify sends the check ends it at once (term-<name>), unless it was started
// stubborn: then only SIGKILL does, or the test's v.exit. Tickets, holder files, results, the key and the feed are the
// real files. No real time passes: until() and ended() let what is due settle, then move the clock to its next timer,
// until what they wait for is true; with no timer left they fail at once instead of timing out.
//
// What only a process shows (the kernel dropping a dead holder's lock, the guard, signals reaching a process
// group) stays with the real `roundhouse verify` processes in test/src/publish/verify.test.js.
import { AsyncLocalStorage } from "node:async_hooks";
import { EventEmitter } from "node:events";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { verifyState } from "../../src/publish/checks.ts";
import { main as statusMain } from "../../src/status/status.ts";
import { startVerify } from "../../src/publish/verify.ts";
import { gitModel } from "./git-model.js";
import { identify } from "./identity.js";
import { fakeClock } from "./loop-harness.js";
import { scratchDir } from "./loop-fixture.js";

const settle = () => new Promise((r) => setImmediate(r)); // every promise chain that waits on no timer has run by then
let pids = 5_000_000; // pids above any real one: nothing signals them

// The platform a test's worlds (this one's and test/support/merge-harness.js's) are told they run on: POSIX's, or Windows'
// for a test bothPlatforms registered the second time. bothPlatforms(test) is a test function that registers each test
// twice, as it is and with the platform set to Windows, its name saying so.
const platformOf = new AsyncLocalStorage();
export const testPlatform = () => platformOf.getStore() ?? "linux";
export const bothPlatforms = (test) => (name, fn, ...rest) => {
	test(name, fn, ...rest);
	test(`${name} (with the platform set to Windows)`, (...a) => platformOf.run("win32", () => fn(...a)), ...rest);
};

// platform: as testPlatform() says by default. On Windows the world's PATH has an sh (verify looks for one there; the
// world's checks are its effects, so it never runs), and a slot's lock is held by a holder process of its own, which
// guards the check (fileLock's { pid, guard }): here a live pid the release ends.
export function verifyWorld({ clock = fakeClock(), model = gitModel(), platform = testPlatform() } = {}) {
	const locks = new Map(), live = new Set(), running = new Map();
	const state = scratchDir("roundhouse-verify-state-"); // $XDG_STATE_HOME: where machine scope keeps its slots
	const env = { HOME: state, XDG_STATE_HOME: state };
	if (platform === "win32") {
		env.PATH = scratchDir("roundhouse-verify-bin-");
		for (const n of ["sh", "sh.cmd"]) { writeFileSync(join(env.PATH, n), ""); chmodSync(join(env.PATH, n), 0o755); }
	}
	const alive = (pid) => live.has(pid);
	const git = (cmd, cwd) => {
		if (cmd[0] !== "git") throw new Error(`the fake world runs only git, not: ${cmd.join(" ")} in ${cwd}`);
		return model.git(cmd.slice(1), cwd);
	};
	// lockFails: what every slot's lock answers instead of taking it, as lockf failing does: { code } (an exit other than
	// 0 and 75) or { error } (it couldn't run); null: the lock works.
	const world = { clock, env, alive, live, model, settle, platform, effect: null, lockFails: null, slots: join(state, "roundhouse/verify") };
	// A new live pid, for a holder or ticket a test writes by hand.
	world.pid = () => { const pid = ++pids; live.add(pid); return pid; };

	// A repo whose .roundhouse/config.json is config (an object, or a string for a file that isn't JSON; null: none), committed
	// on main unless unborn. Its checkout is dirty unless clean (a file the commits never match): a pass
	// there is never reused, so each verify of a queue test runs its own check.
	world.repo = (config = { check: "the check" }, { clean = false, unborn = false } = {}) => {
		const dir = scratchDir("roundhouse-verify-");
		const put = (next) => { if (next !== null) { mkdirSync(join(dir, ".roundhouse"), { recursive: true }); writeFileSync(join(dir, ".roundhouse/config.json"), typeof next === "string" ? next : JSON.stringify(next)); } };
		const dirty = () => { if (!clean) writeFileSync(join(dir, "untracked.txt"), `${clock.now()} ${Math.random()}\n`); };
		put(config);
		const stateDir = identify(dir, env); // before the first commit: .roundhouse/.gitignore keeps state.json out of it
		const r = Object.assign(model.repo(dir, { commit: !unborn }), { name: basename(dir), order: [], effect: null, state: stateDir });
		r.vdir = join(stateDir, "verify");
		Object.defineProperty(r, "head", { get: () => r.headOf() });
		dirty();
		// A new commit on main with that .roundhouse/config.json, its checkout dirty again unless clean.
		r.commitConfig = (next) => {
			put(next);
			const sha = r.commit();
			dirty();
			return sha;
		};
		r.line = (slots = r.vdir) => verifyState(slots, { alive }, clock.now());
		r.waiting = (slots) => r.line(slots).waiting;
		r.feed = () => (existsSync(join(stateDir, "feed.jsonl")) ? readFileSync(join(stateDir, "feed.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
		r.result = (sha = r.head) => JSON.parse(readFileSync(join(r.vdir, "results", `${sha}.json`), "utf8"));
		return r;
	};

	// roundhouse verify <args> in repo r (at cwd, its root by default), named name on its order. stall(args): a promise a
	// git call of this verify waits for. out and err: what it printed, then its check's output. pid: its own, else a new one.
	// platform: the OS verify is told it runs on; the world's by default. On POSIX the world's checks are its
	// effects, so no sh is looked for on its PATH (it has none). v.guarded: the check's pid its Windows lock was told to guard.
	world.verify = (r, name, { args = ["--for", name], env: extra = {}, stubborn = false, cwd = r.dir, effect = null, pid = ++pids, platform = world.platform } = {}) => {
		const v = { name, pid, out: "", err: "", signals: [], check: null, command: null, code: undefined, stall: null };
		live.add(pid);
		const run = async (cmd, opts = {}) => {
			await v.stall?.(cmd.slice(1));
			return git(cmd, opts.cwd);
		};
		const flock = async (file) => {
			if (!existsSync(file)) writeFileSync(file, ""); // as lockf leaves it
			if (world.lockFails) return world.lockFails;
			if (locks.has(file)) return { code: 75 };
			locks.set(file, v);
			const release = () => { if (locks.get(file) === v) locks.delete(file); };
			if (platform !== "win32") return { code: 0, release };
			const holder = world.pid();
			return { code: 0, pid: holder, guard: (p) => { v.guarded = p; }, release: () => { live.delete(holder); release(); } };
		};
		const end = (code, signal, mark) => {
			const child = v.check;
			if (!child || !live.has(child.pid)) throw new Error(`${name}'s check isn't running`);
			live.delete(child.pid);
			running.delete(child.pid);
			r.order.push(`${mark}-${name}`);
			child.emit("exit", code, signal);
		};
		const spawn = (file, argv, opts) => {
			const child = Object.assign(new EventEmitter(), { pid: ++pids, kill() {}, stdin: { write() {} } });
			if (opts.stdio?.[0] === "pipe") return child; // the guard: its job is a killed verify's, which is no one's here
			live.add(child.pid);
			Object.assign(v, { check: child, command: argv.at(-1), cwd: opts.cwd });
			running.set(child.pid, { v, r, stubborn });
			r.order.push(`enter-${name}`);
			const fn = effect ?? r.effect ?? world.effect;
			if (fn) void (async () => {
				const got = await fn({ cwd: opts.cwd, env: opts.env, command: v.command, v });
				if (got === undefined || !live.has(child.pid)) return;
				const { code, out = "" } = typeof got === "number" ? { code: got } : got;
				v.out += out;
				end(code, null, "exit");
			})().catch((e) => { v.err += `the check's effect threw: ${e.stack}\n`; if (live.has(child.pid)) end(1, null, "exit"); });
			return child;
		};
		const kill = (target, signal) => {
			const c = running.get(target);
			if (!c) throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH" });
			c.v.signals.push(signal);
			if (signal === "SIGKILL" || !c.stubborn) end(null, signal, signal === "SIGKILL" ? "kill" : "term");
		};
		v.exit = (code = 0) => end(code, null, "exit");
		v.running = () => !!v.check && live.has(v.check.pid);
		v.handle = startVerify({
			argv: ["verify", ...args], cwd, env: { ...env, ...extra }, run, spawn, flock, clock, pid, alive, kill, platform, exit: () => {},
			stdout: (text) => { v.out += `${text}\n`; }, stderr: (text) => { v.err += `${text}\n`; },
		});
		v.signal = (name) => v.handle.signal(name);
		v.handle.exited.then((code) => { live.delete(pid); v.code = code; });
		return v;
	};

	// roundhouse status in r, reading the world's line: its JSON (the default), or its text with args []; command "checks"
	// runs roundhouse checks instead.
	world.status = async (r, args = ["--json"], command = "status") => {
		let out = "";
		const code = await statusMain({ argv: [command, ...args], cwd: r.dir, env, alive, run: async (cmd, { cwd }) => git(cmd, cwd), stdout: (text) => { out += `${text}\n`; }, stderr: (text) => { out += `${text}\n`; } });
		if (code) throw new Error(`roundhouse status exited ${code}: ${out}`);
		return args.includes("--json") ? JSON.parse(out) : out;
	};

	world.until = clock.until;
	// The verify's exit code, once it has ended.
	world.ended = async (v) => { await world.until(`${v.name} to end`, () => v.code !== undefined); return v.code; };
	// One verify run to its end: { code, out, err }, trimmed.
	world.invoke = async (r, args = [], opts = {}) => {
		const v = world.verify(r, args.join(" ") || "verify", { args, ...opts });
		const code = await world.ended(v);
		return { code, out: v.out.trim(), err: v.err.trim(), v };
	};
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
