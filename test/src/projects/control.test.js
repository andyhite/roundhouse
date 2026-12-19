// The CLI's registry and loop operations (src/projects/control.ts, src/projects/projects.ts) in this process, against a
// real in-process daemon (src/daemon/server.ts) serving the real registry and supervisor over its socket, on a fake
// clock and fake loops: a loop is a pid the fake spawn hands out, and a loop.lock the case writes as that loop would.
// Covered: targeting (ambiguous names, ids, paths), host precedence without Tern and an unavailable preferred host, a
// repeated start, a conflicting host, a paused restart, a Runs-only loop, start --slots saved only by a start that
// launches (a refused start, a stale registry and a running loop's count left as they were), bulk targets bound to their
// reviewed basis (revision, owner, launch settings, membership, the action and options asked) on the no-terminal and the
// terminal paths, and the foreground run's follow, signals and exit. Nothing starts a process apart from git.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connect } from "../../../src/daemon/client.ts";
import { startDaemon } from "../../../src/daemon/server.ts";
import { makeSupervisor } from "../../../src/daemon/supervisor.ts";
import { registryMethods } from "../../../src/projects/registry-methods.ts";
import { runCommand } from "../../../src/runtime/command.ts";
import { main as control } from "../../../src/projects/control.ts";
import { main as projects } from "../../../src/projects/projects.ts";
import { identify } from "../../support/identity.js";

let cleanup = [];
afterEach(async () => { for (const f of cleanup.reverse()) await f(); cleanup = []; });

async function world({ ready = () => null } = {}) {
	const root = realpathSync(mkdtempSync(join(process.platform === "win32" ? process.env.TEMP : "/tmp", "rhc-")));
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	const env = { HOME: root, XDG_STATE_HOME: join(root, "state"), LOCALAPPDATA: join(root, "state"), PATH: process.env.PATH };
	const home = join(env.XDG_STATE_HOME, "roundhouse");
	let t = 1_000_000, nextPid = 80_001;
	const timers = [], live = new Set(), launches = [], signals = [];
	const sup = makeSupervisor({
		env, now: () => t, roundhouse: ["roundhouse"], hostReady: (h) => ready(h),
		timer: (ms, fn) => { const x = { at: t + ms, fn, dead: false }; timers.push(x); return () => { x.dead = true; }; },
		alive: (pid) => live.has(pid),
		flock: async () => ({ code: 0, fd: -1, release() {} }),
		spawn: (argv, { cwd, stderr }) => {
			const pid = nextPid++, { promise, resolve } = Promise.withResolvers();
			writeFileSync(stderr, "");
			live.add(pid);
			launches.push({ pid, argv: argv.slice(1), cwd, launch: argv[argv.indexOf("--launch") + 1], exit: (code) => { live.delete(pid); resolve(code); } });
			return { pid, exited: promise };
		},
		signal: async (st, owner, name) => { signals.push({ pid: owner.pid, name }); return true; },
	});
	cleanup.push(() => sup.close());
	const d = await startDaemon({ env, release: "1.0.0", methods: { ...registryMethods({ env, run: runCommand }), ...sup.methods } });
	expect(d.code).toBe(0);
	cleanup.push(() => d.stop());
	const io = { env, alive: (pid) => live.has(pid), connect: (o) => connect({ ...o, release: "1.0.0", start: false, timeout: 5000 }) };
	// A git checkout with a roundhouse identity, under parent/name.
	const checkout = (name, parent = "src") => {
		const dir = join(root, parent, name);
		mkdirSync(dir, { recursive: true });
		Bun.spawnSync(["git", "init", "-q", dir]);
		const st = identify(dir, env);
		return { dir, st, id: JSON.parse(readFileSync(join(dir, ".roundhouse/state.json"), "utf8")).id };
	};
	// each call its own output, so a case can run one inside another's terminal question
	const cli = async (argv, { cwd = root, ...more } = {}) => {
		const out = [], err = [];
		const code = await (argv[0] === "projects" ? projects : control)({ ...io, stdout: (s) => out.push(s), stderr: (s) => err.push(s), argv, cwd, ...more });
		return { code, out: out.join("\n"), err: err.join("\n") };
	};
	const loops = () => { try { return JSON.parse(readFileSync(join(home, "loops.json"), "utf8")).loops; } catch { return {}; } };
	// The loop a launch brings up takes its lock (naming the launch id), as a real one does.
	const takeLock = (p, l) => {
		const pid = l.pid + 500_000;
		live.add(pid);
		mkdirSync(join(p.st, "loop.lock"), { recursive: true });
		writeFileSync(join(p.st, "loop.lock/owner.json"), JSON.stringify({ pid, protocol: 2, token: `t${l.pid}`, run: l.pid * 10, launch: l.launch, ...(l.argv.includes("headless") ? { host: "headless" } : {}) }));
		return pid;
	};
	const exitLoop = (p, l, code, stopped = true) => {
		rmSync(join(p.st, "loop.lock"), { recursive: true, force: true });
		if (stopped) writeFileSync(join(p.st, "stopped.json"), JSON.stringify({ at: t, how: "drain" }));
		live.delete(l.pid + 500_000);
		l.exit(code);
	};
	const settle = async (...ps) => { for (let i = 0; i < 3; i++) { await Bun.sleep(5); for (const p of ps) await sup.reconcile(p.id); } };
	const advance = async (ms) => { t += ms; for (const x of timers.filter((x) => !x.dead && x.at <= t)) { x.dead = true; x.fn(); } await Bun.sleep(5); };
	return { root, env, home, sup, cli, checkout, loops, launches, signals, takeLock, exitLoop, settle, advance };
}

describe("registry operations and targeting", () => {
	test("add, set, move and remove by name, id and path; a name two projects share is refused with both ids", async () => {
		const w = await world();
		const a = w.checkout("app", "work"), b = w.checkout("app", "home"), c = w.checkout("tool");
		for (const p of [a, b, c]) expect((await w.cli(["projects", "add", p.dir])).code).toBe(0);
		expect((await w.cli(["projects", "add", a.dir])).out).toContain("Already listed");
		const amb = await w.cli(["start", "app"]);
		expect(amb.code).toBe(1);
		expect(amb.err).toContain("2 projects are named app");
		expect(amb.err).toContain(a.id.slice(0, 8));
		expect(amb.err).toContain(b.id.slice(0, 8));
		expect(w.launches).toHaveLength(0);
		expect((await w.cli(["projects", "set", a.dir, "--display-name", "work app", "--slots", "3", "--host", "headless"])).code).toBe(0);
		expect((await w.cli(["projects", "move", "tool", "--before", "work app"])).code).toBe(0);
		const list = JSON.parse((await w.cli(["projects", "list", "--json"])).out).projects;
		expect(list.map((p) => [p.id, p.shown, p.slots, p.host])).toEqual([[c.id, "tool", null, null], [a.id, "work app", 3, "headless"], [b.id, "app", null, null]]);
		expect((await w.cli(["projects", "remove", b.id])).code).toBe(0);
		expect((await w.cli(["projects", "remove", "nobody"])).err).toContain("no project is named nobody");
		expect(JSON.parse((await w.cli(["projects", "list", "--json"])).out).projects.map((p) => p.id)).toEqual([c.id, a.id]);
	});

	test("set --revision (the Dashboard's Project settings): a rename every listing shows, its checkout unmoved; a path without the project's identity or a stale revision is refused, nothing changed; slots reach a running loop", async () => {
		const w = await world(), a = w.checkout("alpha"), other = w.checkout("beta"), bare = join(w.root, "bare");
		mkdirSync(bare);
		Bun.spawnSync(["git", "init", "-q", bare]); // a checkout with no identity at all
		await w.cli(["projects", "add", a.dir]);
		const list = async () => JSON.parse((await w.cli(["projects", "list", "--json"])).out);
		const r0 = (await list()).revision, set = (rev, ...flags) => w.cli(["projects", "set", a.id, "--revision", String(rev), ...flags]);
		expect(await set(r0, "--display-name", "Alpha One")).toEqual({ code: 0, out: `alpha (${a.id.slice(0, 8)}) is shown as Alpha One.`, err: "" });
		const now = await list();
		expect(now.projects.map((p) => [p.shown, p.path])).toEqual([["Alpha One", a.dir]]);
		expect(readdirSync(a.dir).sort()).toEqual([".git", ".roundhouse"]); // nothing moved
		const stale = await set(r0, "--slots", "4");
		expect([stale.code, stale.err]).toEqual([1, expect.stringContaining(`the registry is at revision ${now.revision}, not ${r0}`)]);
		for (const [dir, why] of [[bare, "bare"], [other.dir, `is project ${other.id}, not ${a.id}`]]) {
			const r = await set(now.revision, "--path", dir, "--slots", "4");
			expect([r.code, r.err]).toEqual([1, expect.stringContaining(why)]);
		}
		expect(await list()).toEqual(now);
		await w.cli(["start", a.id]);
		await w.settle(a);
		const pid = w.takeLock(a, w.launches[0]);
		await w.settle(a);
		const slots = await set((await list()).revision, "--slots", "4");
		expect(slots.out).toBe(`Saved 4 slots; loop ${pid} runs that many from now on.`);
		expect(JSON.parse(readFileSync(join(a.st, "slots"), "utf8"))).toEqual({ run: w.launches[0].pid * 10, slots: 4 });
		expect((await list()).projects[0].slots).toBe(4);
	});

	test("set --path with other settings is one change: a moved checkout with refused slots or name, or a concurrent edit, stays unmoved; a valid combined save moves it and saves the rest", async () => {
		const w = await world(), a = w.checkout("alpha"), moved = join(w.root, "moved");
		await w.cli(["projects", "add", a.dir]);
		renameSync(a.dir, moved);
		const list = async () => JSON.parse((await w.cli(["projects", "list", "--json"])).out);
		const set = (rev, ...flags) => w.cli(["projects", "set", a.id, "--revision", String(rev), "--path", moved, ...flags]);
		const r0 = await list(), record = readFileSync(join(a.st, "project.json"), "utf8");
		expect(r0.projects[0]).toMatchObject({ path: a.dir, status: "missing" });
		for (const [flags, why] of [[["--slots", "0"], "--slots takes a whole number from 1 to 1000"], [["--slots", "1001"], "--slots"], [["--display-name", "x".repeat(65)], "--display-name takes a name"]]) {
			const r = await set(r0.revision, ...flags);
			expect([r.code, r.err]).toEqual([2, expect.stringContaining(why)]);
		}
		await w.cli(["projects", "set", a.id, "--host", "tern"]); // another client, after the form read r0
		const r1 = await list();
		const stale = await set(r0.revision, "--slots", "4");
		expect([stale.code, stale.err]).toEqual([1, expect.stringContaining(`the registry is at revision ${r1.revision}, not ${r0.revision}`)]);
		expect(await list()).toEqual(r1);
		expect(r1.projects[0]).toMatchObject({ path: a.dir, status: "missing" });
		expect(readFileSync(join(a.st, "project.json"), "utf8")).toBe(record); // the state record still names the old folder
		const ok = await set(r1.revision, "--slots", "4", "--display-name", "Alpha");
		expect(ok).toEqual({ code: 0, out: [`alpha (${a.id.slice(0, 8)}) is now at ${moved}; nothing was moved.`, `alpha (${a.id.slice(0, 8)}) is shown as Alpha.`, "Saved 4 slots: the next start runs that many."].join("\n"), err: "" });
		const r2 = await list();
		expect([r2.revision, r2.projects[0]]).toEqual([r1.revision + 1, expect.objectContaining({ path: moved, status: "ok", slots: 4, shown: "Alpha", host: "tern" })]);
	});

	test("no target is the checkout the command runs in; an unregistered one names the add", async () => {
		const w = await world(), a = w.checkout("alpha");
		const r = await w.cli(["start"], { cwd: a.dir });
		expect([r.code, r.err]).toEqual([1, expect.stringContaining(`isn't a registered project. Add it: roundhouse projects add ${a.dir}`)]);
		await w.cli(["projects", "add", a.dir]);
		expect((await w.cli(["start"], { cwd: a.dir })).code).toBe(0);
	});
});

describe("hosts", () => {
	test("without Tern: a CLI start with no preference is headless; a preferred or explicit tern is refused, nothing launched, no fallback", async () => {
		const w = await world({ ready: (h) => (h === "tern" ? "tern isn't on the daemon's PATH" : null) });
		const a = w.checkout("alpha"), b = w.checkout("beta");
		await w.cli(["projects", "add", a.dir]);
		await w.cli(["projects", "add", b.dir, "--host", "tern"]);
		const ok = await w.cli(["start", "alpha", "--json"]);
		expect(JSON.parse(ok.out)).toMatchObject({ did: "started", desired: { host: "headless" } });
		await w.settle(a);
		expect(w.launches.map((l) => l.argv.slice(0, 3))).toEqual([["run", "--host", "headless"]]);
		const pref = await w.cli(["start", "beta"]);
		expect([pref.code, pref.err]).toEqual([1, expect.stringContaining("can't start on host tern: tern isn't on the daemon's PATH. Nothing was started and no other host is tried")]);
		const explicit = await w.cli(["start", "alpha", "--host", "tern"]); // and a running loop's host never changes
		expect([explicit.code, explicit.err]).toEqual([1, expect.stringContaining("wanted on host headless, not tern")]);
		await w.settle(a, b);
		expect(w.launches).toHaveLength(1);
		expect(w.loops()[b.id]).toBeUndefined();
	});

	test("with Tern: the saved preference launches in a Tern session; a repeated start changes nothing and launches once", async () => {
		const w = await world(), a = w.checkout("alpha");
		await w.cli(["projects", "add", a.dir, "--host", "tern", "--name", "Alpha"]);
		expect((await w.cli(["start", "Alpha", "--slots", "4"])).out).toBe("Started Alpha (" + a.id.slice(0, 8) + ")'s loop on host tern, 4 slots.");
		const again = await w.cli(["start", "Alpha"]);
		expect([again.code, again.out]).toEqual([0, expect.stringContaining("Nothing changed: Alpha")]);
		await w.settle(a);
		expect(w.launches.map((l) => l.argv)).toEqual([["run", "--session", "Alpha", "--checkout", a.id, "--launch", w.launches[0].launch, "--slots", "4"]]);
	});
});

describe("loop controls", () => {
	test("a paused loop restarts paused, with its saved slots and models", async () => {
		const w = await world(), a = w.checkout("alpha");
		await w.cli(["projects", "add", a.dir, "--slots", "2"]);
		await w.cli(["start", "alpha", "--paused"]);
		await w.settle(a);
		const first = w.launches[0];
		expect(first.argv).toContain("--pause");
		w.takeLock(a, first);
		await w.settle(a);
		await w.cli(["projects", "set", "alpha", "--slots", "5"]);
		expect(JSON.parse(readFileSync(join(a.st, "slots"), "utf8"))).toEqual({ run: first.pid * 10, slots: 5 }); // the running loop takes it now
		expect((await w.cli(["restart", "alpha"])).out).toContain("Restarting alpha");
		expect(w.signals).toEqual([{ pid: first.pid + 500_000, name: "SIGUSR1" }]);
		w.exitLoop(a, first, 0, false);
		await w.settle(a);
		expect(w.launches).toHaveLength(2);
		expect(w.launches[1].argv.slice(-3)).toEqual(["--slots", "5", "--pause"]);
		expect((await w.cli(["resume", "alpha"])).out).toBe(`Resumed alpha (${a.id.slice(0, 8)})'s loop.`);
	});

	test("a Runs-only loop: started with --runs, it has no scheduling to pause", async () => {
		const w = await world(), a = w.checkout("alpha");
		await w.cli(["projects", "add", a.dir]);
		expect((await w.cli(["start", "alpha", "--runs"])).out).toContain("its saved Runs alone");
		await w.settle(a);
		expect(w.launches[0].argv).toContain("--runs");
		const p = await w.cli(["pause", "alpha"]);
		expect([p.code, p.err]).toEqual([1, expect.stringContaining("a Runs-only loop has no scheduling to pause")]);
		expect((await w.cli(["start", "alpha", "--runs", "--paused"])).code).toBe(2);
	});

	test("stop --all: no terminal previews and does nothing; --confirm acts on exactly that set, skipping what changed or left", async () => {
		const w = await world(), a = w.checkout("alpha"), b = w.checkout("beta"), c = w.checkout("gamma");
		for (const p of [a, b]) { await w.cli(["projects", "add", p.dir]); await w.cli(["start", p.dir]); }
		await w.settle(a, b);
		const preview = await w.cli(["stop", "--all"], { ask: null });
		expect(preview.code).toBe(2);
		expect(preview.out).toContain("Nothing was done");
		const set = /--confirm (\S+)/.exec(preview.out)[1];
		expect(set.split(",").map((t) => t.replace(/:[0-9a-f]{16}$/, ""))).toEqual([`${a.id}@1`, `${b.id}@1`]);
		expect([w.loops()[a.id].run, w.loops()[b.id].run]).toEqual([true, true]);
		// meanwhile: beta changes, gamma joins and starts
		await w.cli(["pause", "beta"]);
		await w.cli(["projects", "add", c.dir]);
		await w.cli(["start", "gamma"]);
		const gone = "00000000-0000-4000-8000-000000000000";
		const r = await w.cli(["stop", "--all", "--confirm", `${set},${gone}@0:0123456789abcdef`, "--json"]);
		expect(r.code).toBe(1);
		expect(JSON.parse(r.out).results.map((x) => [x.id, x.outcome, x.did])).toEqual([[a.id, "done", "draining"], [b.id, "skipped", null], [gone, "skipped", null]]);
		expect([w.loops()[a.id].run, w.loops()[b.id].run, w.loops()[c.id].run]).toEqual([false, true, true]);
		// a terminal asks first, and acts on the set it showed
		const asked = [];
		expect((await w.cli(["stop", "--all"], { ask: async (q) => { asked.push(q); return true; } })).code).toBe(0);
		expect(asked).toEqual(["Stop these? [y/N] "]);
		expect([w.loops()[b.id].run, w.loops()[c.id].run]).toEqual([false, false]);
	});

	// started loop of p whose lock its launch l has taken, reconciled
	const running = async (w, p) => {
		await w.cli(["start", p.dir]);
		await w.settle(p);
		const l = w.launches.findLast((x) => x.cwd === p.dir);
		w.takeLock(p, l);
		await w.settle(p);
		return l;
	};
	// the supervisor brings a crashed loop back: a new owner at the same loop revision
	const crashAndReplace = async (w, p, l) => {
		const rev = w.loops()[p.id].revision;
		w.exitLoop(p, l, 1, false);
		const n = w.launches.length;
		for (let i = 0; i < 10 && w.launches.length === n; i++) { await w.settle(p); await w.advance(5_000); }
		const next = w.launches.at(-1);
		expect([w.launches.length, next.cwd]).toEqual([n + 1, p.dir]);
		w.takeLock(p, next);
		await w.settle(p);
		expect(w.loops()[p.id].revision).toBe(rev);
	};

	test("stop --all: a token is the reviewed drain of that owner; a replaced owner or --now on it is skipped, the rest act once", async () => {
		const w = await world(), a = w.checkout("alpha"), b = w.checkout("beta");
		for (const p of [a, b]) await w.cli(["projects", "add", p.dir]);
		const la = await running(w, a);
		const lb = await running(w, b);
		const preview = await w.cli(["stop", "--all", "--json"], { ask: null });
		const pv = JSON.parse(preview.out);
		expect([preview.code, pv.applied, pv.targets.map((t) => [t.id, t.pid !== null])]).toEqual([2, false, [[a.id, true], [b.id, true]]]);
		const set = pv.targets.map((t) => t.token).join(",");
		expect(pv.confirm).toContain(`--confirm ${set}`);
		// the same tokens on another action: nothing is done
		const now = await w.cli(["stop", "--all", "--now", "--confirm", set, "--json"]);
		expect([now.code, JSON.parse(now.out).results.map((x) => x.outcome)]).toEqual([1, ["skipped", "skipped"]]);
		expect(w.signals).toEqual([]);
		await crashAndReplace(w, a, la);
		const r = await w.cli(["stop", "--all", "--confirm", set, "--json"]);
		expect(JSON.parse(r.out).results.map((x) => [x.id, x.outcome, x.did])).toEqual([[a.id, "skipped", null], [b.id, "done", "draining"]]);
		expect([w.loops()[a.id].run, w.loops()[b.id].run]).toEqual([true, false]);
		expect(w.signals.map((s) => s.pid)).toEqual([lb.pid + 500_000]); // beta's drain alone, once
		expect((await w.cli(["stop", "--all", "--confirm", set, "--json"])).code).toBe(1); // spent: beta's loop moved on
		expect(w.signals).toHaveLength(1);
		w.exitLoop(b, lb, 0);
		await w.settle(b);

		// a terminal: the owner replaced while the question is open
		const c = w.checkout("gamma");
		await w.cli(["projects", "add", c.dir]);
		const lc = await running(w, c);
		const sent = w.signals.length;
		const asked = await w.cli(["stop", "--all"], { ask: async () => { await crashAndReplace(w, c, lc); return true; } });
		expect(asked.code).toBe(1);
		expect(asked.out).toMatch(/Stop 2 loops \(no new sessions; each exits once its running sessions are finalized\):\n {2}alpha .* pid \d+\n {2}gamma .* pid \d+/);
		expect(asked.out).toContain(`alpha (${a.id.slice(0, 8)}): draining`);
		expect(asked.out).toContain(`gamma (${c.id.slice(0, 8)}): skipped: it changed since the preview`);
		expect([w.loops()[a.id].run, w.loops()[c.id].run]).toEqual([false, true]);
		expect(w.signals.length - sent).toBe(1);
	});

	test("start --all: a token binds the options and the host and slots shown; a changed or removed project is skipped, the rest launch once", async () => {
		const w = await world(), a = w.checkout("alpha"), b = w.checkout("beta"), c = w.checkout("gamma"), d = w.checkout("delta");
		for (const p of [a, b, c, d]) await w.cli(["projects", "add", p.dir]);
		await w.cli(["projects", "set", "beta", "--slots", "3", "--host", "headless"]);
		const preview = await w.cli(["start", "--all"], { ask: null });
		expect(preview.code).toBe(2);
		expect(preview.out).toContain("Start 4 loops (each launched as shown):");
		expect(preview.out).toMatch(/ {2}alpha .* on host headless, 2 slots\n {2}beta .* on host headless, 3 slots\n/);
		const set = /--confirm (\S+)/.exec(preview.out)[1];
		// other options than the reviewed ones: nothing starts
		const other = await w.cli(["start", "--all", "--paused", "--confirm", set, "--json"]);
		expect(JSON.parse(other.out).results.map((x) => x.outcome)).toEqual(["skipped", "skipped", "skipped", "skipped"]);
		await w.cli(["projects", "set", "beta", "--slots", "5"]);
		await w.cli(["projects", "set", "gamma", "--host", "tern"]);
		await w.cli(["projects", "remove", "delta"]);
		const r = await w.cli(["start", "--all", "--confirm", set, "--json"]);
		expect(r.code).toBe(1);
		expect(JSON.parse(r.out).results.map((x) => [x.id, x.outcome, x.did])).toEqual([[a.id, "done", "started"], [b.id, "skipped", null], [c.id, "skipped", null], [d.id, "skipped", null]]);
		await w.settle(a, b, c);
		expect(w.launches.map((l) => l.cwd)).toEqual([a.dir]);
		expect([w.loops()[b.id], w.loops()[c.id]]).toEqual([undefined, undefined]);

		// a terminal: slots changed while the question is open
		const asked = await w.cli(["start", "--all"], { ask: async () => { await w.cli(["projects", "set", "gamma", "--slots", "4"]); return true; } });
		expect(asked.out).toMatch(/ {2}beta .* on host headless, 5 slots\n {2}gamma .* on host tern, 2 slots\n/);
		expect(asked.out).toContain(`beta (${b.id.slice(0, 8)}): started`);
		expect(asked.out).toContain(`gamma (${c.id.slice(0, 8)}): skipped: it changed since the preview`);
		await w.settle(a, b, c);
		expect(w.launches.map((l) => l.cwd)).toEqual([a.dir, b.dir]);
	});

	test("restart --all: the preview shows the slots each relaunches with; a registry-only edit after it is skipped, the rest restart once", async () => {
		const w = await world(), a = w.checkout("alpha"), b = w.checkout("beta");
		for (const p of [a, b]) await w.cli(["projects", "add", p.dir, "--slots", "2"]);
		const la = await running(w, a);
		await running(w, b);
		await w.cli(["projects", "set", "alpha", "--slots", "5"]); // saved, not the loop's revision
		const preview = await w.cli(["restart", "--all", "--json"], { ask: null });
		const pv = JSON.parse(preview.out);
		expect(pv.targets.map((t) => [t.id, t.launch.slots])).toEqual([[a.id, 5], [b.id, 2]]);
		const set = pv.targets.map((t) => t.token).join(",");
		await w.cli(["projects", "set", "beta", "--slots", "6"]);
		const r = await w.cli(["restart", "--all", "--confirm", set, "--json"]);
		expect([r.code, JSON.parse(r.out).results.map((x) => [x.id, x.outcome, x.did])]).toEqual([1, [[a.id, "done", "restarting"], [b.id, "skipped", null]]]);
		expect(w.signals).toEqual([{ pid: la.pid + 500_000, name: "SIGUSR1" }]);
		w.exitLoop(a, la, 0, false);
		await w.settle(a, b);
		const la2 = w.launches.at(-1);
		expect([la2.cwd, ...la2.argv.slice(-2)]).toEqual([a.dir, "--slots", "5"]);
		w.takeLock(a, la2);
		await w.settle(a);

		// a terminal: the preview says 6 for beta; the count changed while the question is open
		const asked = await w.cli(["restart", "--all"], { ask: async () => { await w.cli(["projects", "set", "beta", "--slots", "3"]); return true; } });
		expect(asked.out).toMatch(/ {2}alpha .* on host headless, 5 slots\n {2}beta .* on host headless, 6 slots\n/);
		expect(asked.out).toContain(`alpha (${a.id.slice(0, 8)}): restarting`);
		expect(asked.out).toContain(`beta (${b.id.slice(0, 8)}): skipped: it changed since the preview`);
		expect(w.signals).toEqual([{ pid: la.pid + 500_000, name: "SIGUSR1" }, { pid: la2.pid + 500_000, name: "SIGUSR1" }]); // never beta's
		expect(w.loops()[b.id].restart).toBeNull();
	});
});

describe("start --slots", () => {
	const saved = async (w, p) => JSON.parse((await w.cli(["projects", "list", "--json"])).out).projects.find((x) => x.id === p.id).slots;
	// a connection that runs edit just before its loops.start: another client's registry change in between
	const racing = (edit) => ({ connect: async (o) => {
		const c = await connect({ ...o, release: "1.0.0", start: false, timeout: 5000 }), call = c.call.bind(c);
		c.call = async (m, p) => { if (m === "loops.start") await edit(); return call(m, p); };
		return c;
	} });

	test("a refused start saves no slots: a host that can't run here, a conflicting host, a registry changed since it was listed", async () => {
		const w = await world({ ready: (h) => (h === "tern" ? "tern isn't on the daemon's PATH" : null) });
		const a = w.checkout("alpha"), b = w.checkout("beta");
		for (const p of [a, b]) await w.cli(["projects", "add", p.dir]);
		const unready = await w.cli(["start", "alpha", "--host", "tern", "--slots", "5"]);
		expect([unready.code, unready.err]).toEqual([1, expect.stringContaining("can't start on host tern")]);
		expect([await saved(w, a), w.loops()[a.id]]).toEqual([null, undefined]);
		expect((await w.cli(["start", "alpha", "--slots", "3"])).out).toContain("on host headless, 3 slots");
		const conflict = await w.cli(["start", "alpha", "--host", "tern", "--slots", "7"]);
		expect([conflict.code, conflict.err]).toEqual([1, expect.stringContaining("wanted on host headless, not tern")]);
		expect([await saved(w, a), w.loops()[a.id].slots]).toEqual([3, 3]);
		// another client renames beta between this start's listing and its start: stale, nothing saved or started
		const stale = await w.cli(["start", "beta", "--slots", "4"], racing(() => w.cli(["projects", "set", "beta", "--display-name", "Beta"])));
		expect([stale.code, stale.err]).toEqual([1, expect.stringContaining("the registry is at revision")]);
		expect(stale.err).toContain("Nothing was started.");
		expect([await saved(w, b), w.loops()[b.id]]).toEqual([null, undefined]);
		// and another client's slots edit is never overwritten
		const edited = await w.cli(["start", b.dir, "--slots", "4"], racing(() => w.cli(["projects", "set", b.dir, "--slots", "6"])));
		expect([edited.code, edited.err]).toEqual([1, expect.stringContaining("the registry is at revision")]);
		expect([await saved(w, b), w.loops()[b.id]]).toEqual([6, undefined]);
		await w.settle(a, b);
		expect(w.launches.map((l) => [l.cwd, l.argv.at(-1)])).toEqual([[a.dir, "3"]]);
	});

	test("a running loop keeps its count: the same --slots is Nothing changed, another is refused; projects set changes it live; a new launch saves it", async () => {
		const w = await world(), a = w.checkout("alpha");
		await w.cli(["projects", "add", a.dir, "--slots", "2"]);
		await w.cli(["start", "alpha"]);
		await w.settle(a);
		const first = w.launches[0];
		w.takeLock(a, first);
		await w.settle(a);
		expect((await w.cli(["start", "alpha", "--slots", "2"])).out).toBe(`Nothing changed: alpha (${a.id.slice(0, 8)})'s loop already runs on host headless, 2 slots.`);
		const other = await w.cli(["start", "alpha", "--slots", "6"]);
		expect([other.code, other.out]).toEqual([1, ""]);
		expect(other.err).toContain("already runs with 2 slots; a start's slots apply only to a loop it launches. Nothing was changed. To change a running loop's slots, run roundhouse projects set");
		expect([await saved(w, a), existsSync(join(a.st, "slots"))]).toEqual([2, false]);
		await w.cli(["projects", "set", "alpha", "--slots", "6"]);
		expect(JSON.parse(readFileSync(join(a.st, "slots"), "utf8"))).toEqual({ run: first.pid * 10, slots: 6 });
		expect((await w.cli(["start", "alpha"])).out).toContain("already runs on host headless, 6 slots");
		expect((await w.cli(["start", "alpha", "--slots", "6"])).code).toBe(0);
		// a restart takes the saved count
		await w.cli(["restart", "alpha"]);
		w.exitLoop(a, first, 0, false);
		await w.settle(a);
		expect(w.launches[1].argv.slice(-2)).toEqual(["--slots", "6"]);
		// stopped, a start with --slots launches with that count and saves it
		w.takeLock(a, w.launches[1]);
		await w.settle(a);
		await w.cli(["stop", "alpha"]);
		w.exitLoop(a, w.launches[1], 0);
		await w.settle(a);
		expect((await w.cli(["start", "alpha", "--slots", "3"])).out).toContain("Started alpha");
		await w.settle(a);
		expect([await saved(w, a), w.launches[2].argv.slice(-2)]).toEqual([3, ["--slots", "3"]]);
	});

	test("foreground run --slots: refused on a running loop with another count, saved on a launch", async () => {
		const w = await world(), a = w.checkout("alpha");
		await w.cli(["projects", "add", a.dir]);
		await w.cli(["start", "alpha"]);
		await w.settle(a);
		const refused = await w.cli(["run", "--slots", "4"], { cwd: a.dir, onSignal: () => () => {}, sleep: async () => {} });
		expect([refused.code, refused.err]).toEqual([1, expect.stringContaining("already runs with 2 slots")]);
		expect(await saved(w, a)).toBe(null);
		await w.cli(["stop", "alpha", "--now"]);
		w.launches[0].exit(0);
		await w.settle(a);
		let send = () => {}, n = 0;
		const r = await w.cli(["run", "--slots", "4"], { cwd: a.dir, onSignal: (fn) => { send = fn; return () => {}; }, sleep: async () => {
			const l = w.launches[1];
			if (n === 0) w.takeLock(a, l);
			if (n === 1) send("SIGINT");
			if (n === 2) w.exitLoop(a, l, 0);
			n++;
			await w.settle(a);
		} });
		expect(r.code).toBe(0);
		expect(r.out).toContain("on host headless, 4 slots");
		expect([await saved(w, a), w.launches[1].argv.slice(-2)]).toEqual([4, ["--slots", "4"]]);
	});
});

describe("foreground run", () => {
	// run in a's checkout, with fake signals and a sleep that lets the case act between polls
	const follow = (w, a, argv, step) => {
		let send = () => {}, n = 0;
		return w.cli(argv, { cwd: a.dir, onSignal: (fn) => { send = fn; return () => {}; }, sleep: async () => { await step(n++, send); await w.settle(a); } });
	};

	test("starts the loop, follows it; Ctrl-C drains it and run exits 0 once it stopped", async () => {
		const w = await world(), a = w.checkout("alpha");
		await w.cli(["projects", "add", a.dir]);
		const r = await follow(w, a, ["run", "--host", "headless", "--model", "m1"], async (n, send) => {
			if (n === 0) w.takeLock(a, w.launches[0]);
			if (n === 1) send("SIGINT");
			if (n === 2) w.exitLoop(a, w.launches[0], 0);
		});
		expect(r.code).toBe(0);
		expect(w.launches.map((l) => l.argv.slice(-2))).toEqual([["--model", "m1"]]);
		expect(w.signals.map((s) => s.name)).toEqual(["SIGTERM"]);
		expect(r.out).toContain("Draining the loop");
		expect(r.out).toEndWith("The loop has exited.");
	});

	test("a second Ctrl-C stops it now; a hangup ends only the following, leaving the loop wanted", async () => {
		const w = await world(), a = w.checkout("alpha");
		await w.cli(["projects", "add", a.dir]);
		const twice = await follow(w, a, ["run"], async (n, send) => {
			if (n === 0) w.takeLock(a, w.launches[0]);
			if (n === 1) { send("SIGINT"); send("SIGINT"); }
			if (n === 2) w.exitLoop(a, w.launches[0], 0, false);
		});
		expect(twice.code).toBe(0);
		expect(w.signals.map((s) => s.name)).toEqual(["SIGTERM", "SIGUSR1"]);
		const hup = await follow(w, a, ["run"], async (n, send) => { if (n === 0) send("SIGHUP"); });
		expect([hup.code, hup.out]).toEqual([129, expect.stringContaining("the daemon keeps the loop running")]);
		expect(w.loops()[a.id].run).toBe(true);
	});

	test("a loop that fails to start again ends run with exit 1 and why", async () => {
		const w = await world(), a = w.checkout("alpha");
		await w.cli(["projects", "add", a.dir]);
		const r = await follow(w, a, ["run"], async (n) => {
			if (n === 0) { rmSync(join(a.dir, ".roundhouse/state.json")); w.launches[0].exit(1); } // its checkout lost its identity, then the loop died
			if (n > 0) await w.advance(120_000);
		});
		expect(r.code).toBe(1);
		expect(r.err).toContain("roundhouse run: the loop failed");
	});
});

describe("dispatch", () => {
	test("singular project is the Project view, never an old setup call; refused views and non-TUI commands never load OpenTUI", () => {
		const root = realpathSync(mkdtempSync(join(process.platform === "win32" ? process.env.TEMP : "/tmp", "rhd-")));
		cleanup.push(() => rmSync(root, { recursive: true, force: true }));
		const guard = join(root, "guard.js");
		writeFileSync(guard, `Bun.plugin({ setup(b) { b.onResolve({ filter: /opentui/ }, () => { throw new Error("OpenTUI loaded"); }); } });\n`);
		const main = join(import.meta.dir, "../../../apps/cli/main.ts");
		const env = { HOME: root, XDG_STATE_HOME: root, PATH: process.env.PATH };
		const run = (...args) => Bun.spawnSync([process.execPath, "--preload", guard, main, ...args], { cwd: root, env });
		const old = run("project", "setup", root, "--check", "true");
		expect([old.exitCode, old.stderr.toString()]).toEqual([2, expect.stringContaining("it is `roundhouse projects setup` now")]);
		for (const args of [["dashboard"], ["project", "alpha"]]) { // no terminal here: refused before anything loads
			const r = run(...args);
			expect([args, r.exitCode, r.stderr.toString()]).toEqual([args, 2, expect.stringContaining("the terminal views need a terminal")]);
		}
		for (const args of [["projects", "--help"], ["start", "--help"], ["stop", "--help"], ["--help"]]) {
			const r = run(...args);
			expect([args, r.exitCode, r.stderr.toString()]).toEqual([args, 0, ""]);
		}
	});
});
