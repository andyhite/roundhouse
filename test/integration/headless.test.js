// The headless execution host end to end with real processes (macOS only: process attribution): the daemon's worker entry `roundhouse run --host headless --checkout <id> --launch <id>`
// drives the fixture's omp, a fake speaking rpc-ui (test/support/loop-fixture.js, test/support/fake-rpc-omp.js), under the production
// owner (src/integrations/headless/owner.ts) and the real proc helper, with `tern` absent from PATH. Each case keeps a transcript in
// .evidence/s2rf/ and kills every process it started (owners and omp by pid + start identity, never by a broad pattern).
import { describe, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ensureHelper } from "../../src/integrations/headless/helper.ts";
import { workerFiles } from "../../src/integrations/headless/worker.ts";
import { cli, concurrent as test, exited, fixture, status, waitFor as waitUntil } from "../support/loop-fixture.js";

const ROOT = join(import.meta.dir, "../..");
const OWNER = join(ROOT, "src/integrations/headless/owner.ts");
const EVIDENCE = join(ROOT, ".evidence/s2rf");
const newTag = () => String(Math.floor(Math.random() * 900000 + 100000)); // each case's sleeps are `sleep <n>.<its tag>`: only its own
const bun = process.execPath;
// waitFor that returns what its predicate found.
const waitFor = async (fx, what, pred, ms = 20_000) => { let v; await waitUntil(fx, what, async () => (v = await pred()), ms); return v; };

const readJson = (f) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } };
const idOf = (pid) => spawnSync("ps", ["-o", "lstart=", "-p", String(pid)]).stdout.toString().trim() || null;
const ident = (pid) => ({ pid, start: idOf(pid) });
const same = (id) => id.start !== null && idOf(id.pid) === id.start; // a reused pid is never the same process
const sleeping = (fx, n) => spawnSync("pgrep", ["-f", `sleep ${n}\\.${fx.tag}`]).stdout.toString().split("\n").filter(Boolean).map(Number);
const killId = (id) => { if (id && same(id)) try { process.kill(id.pid, "SIGKILL"); } catch {} };
const descendants = (pid) => { const kids = spawnSync("pgrep", ["-P", String(pid)]).stdout.toString().split("\n").filter(Boolean).map(Number); return [...kids, ...kids.flatMap(descendants)]; };

// Every attempt's folder: its spec, owner record and journal.
const attempts = (fx) => {
	const d = join(fx.state, "workers");
	return !existsSync(d) ? [] : readdirSync(d).sort().map((name) => {
		const dir = join(d, name), files = workerFiles(dir);
		const journal = existsSync(files.journal) ? readFileSync(files.journal, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
		return { name, dir, files, spec: readJson(files.spec), rec: readJson(files.record), journal, prompts: journal.filter((e) => e.owner === "prompt").length };
	});
};
const attempt = (fx, role) => attempts(fx).find((a) => a.spec?.env.KATA_AUTHOR === role);
// Under bun --no-orphans as the fixture's loops are: its flag must not reach the owner, which outlives the loop (case 2). Run as the
// daemon's worker entry runs it (a bare `run --host headless` is the foreground client, which asks a daemon).
const runLoop = (fx) => { const id = readJson(join(fx.repo, ".roundhouse/state.json")).id, l = fx.spawn(["run", "--host", "headless", "--checkout", id, "--launch", crypto.randomUUID(), "--slots", "1"], "ignore", {}, fx.repo); fx.loops.push(l); return l; };
const starts = (fx, id = "g1") => fx.lines(`omp-${id}.starts`).length;

// A fixture with tern absent (no fake tern, a PATH with none), its processes killed whatever the case did.
async function fixtureOf(config) {
	const fx = await fixture(config, { tern: false });
	fx.tag = newTag();
	expect(existsSync(join(fx.dir, "bin/tern"))).toBe(false);
	expect(Bun.which("tern", { PATH: fx.env.PATH })).toBeNull();
	return fx;
}
async function reap(fx) {
	for (const l of fx.loops) { try { fx.kill9(l); } catch {} }
	for (const p of fx.procs) { for (const k of descendants(p.pid)) try { process.kill(k, "SIGKILL"); } catch {} try { p.kill("SIGKILL"); } catch {} }
	for (const a of attempts(fx)) {
		killId(a.rec?.owner);
		for (const l of a.rec?.launches ?? []) killId(l);
		try { const [pid, ...start] = readFileSync(a.files.lock, "utf8").split(" "); killId({ pid: Number(pid), start: start.join(" ") }); } catch {}
	}
	for (const n of [301, 302, 303, 304, 305, 306, 307]) for (const pid of sleeping(fx, n)) { try { process.kill(pid, "SIGKILL"); } catch {} }
}
const hl = (name, fn, timeout = 90_000) => test(name, async () => {
	const fx = await fixtureOf();
	try { await fn(fx); } finally { await reap(fx); }
}, timeout);
const saveEvidence = (fx, name, extra = {}) => {
	mkdirSync(EVIDENCE, { recursive: true });
	const feed = join(fx.state, "feed.jsonl");
	writeFileSync(join(EVIDENCE, `${name}.json`), JSON.stringify({
		case: name,
		tern: { onPath: Bun.which("tern", { PATH: fx.env.PATH }), fakeTernWritten: existsSync(join(fx.dir, "bin/tern")) },
		feed: existsSync(feed) ? readFileSync(feed, "utf8").split("\n").filter(Boolean).slice(0, 60).map((l) => JSON.parse(l).text) : [],
		log: fx.jsonl(),
		issue: fx.issue(),
		attempts: attempts(fx).map(({ name, spec, rec, journal, prompts }) => ({ name, argv: spec?.argv, role: spec?.env.KATA_AUTHOR, record: rec, prompts, journal: journal.slice(0, 40) })),
		...extra,
	}, null, 1));
};
const settled = (fx, role) => waitFor(fx, `the ${role}'s run finalized`, () => fx.jsonl().some((r) => r.role === role));
const stopLoop = async (fx, loop) => { expect((await cli(fx, ["--stop"])).code).toBe(0); expect(await exited(fx, loop, "the loop to drain and exit")).toBe(0); };

describe.skipIf(process.platform !== "darwin")("the headless host, end to end", () => {
	// process: the real loop starts the owner (helper exec-disclaimed) and the owner starts omp over rpc-ui; tern is not on PATH
	hl("a workflow with no terminal: generator and evaluator run as headless workers and the issue lands", async (fx) => {
		writeFileSync(fx.f("land-g1"), "");
		fx.release();
		const loop = runLoop(fx);
		await waitFor(fx, "g1 closed by its evaluator", () => fx.issue().status === "closed");
		await settled(fx, "evaluator");
		expect(fx.jsonl().map((r) => [r.id, r.role, r.exit])).toEqual([["g1", "generator", 0], ["g1", "evaluator", 0]]);
		const as = attempts(fx);
		expect(as.map((a) => a.spec.env.KATA_AUTHOR).sort()).toEqual(["evaluator", "generator"]);
		for (const a of as) {
			expect(a.spec.argv.slice(-2)).toEqual(["--mode", "rpc-ui"]);
			expect(a.prompts).toBe(1);
			expect(a.rec.status).toBe("finished");
			expect(a.rec.launches).toHaveLength(1);
		}
		expect(fx.lines("tern.log")).toEqual([]);
		saveEvidence(fx, "1-workflow", { worker_list: (await cli(fx, ["worker", "list"])).out });
		await stopLoop(fx, loop);
	});

	// process: SIGKILL of the loop (and its wrapper) leaves the owner and omp running; a new loop follows the same worker
	hl("a killed loop leaves the worker running and the next loop follows it", async (fx) => {
		writeFileSync(fx.f("land-g1"), "");
		const first = runLoop(fx);
		const a = await waitFor(fx, "the generator's worker to be running", () => { const x = attempt(fx, "generator"); return x?.rec?.launches.length && existsSync(fx.f("omp-g1.started")) && x; });
		const before = { owner: a.rec.owner, omp: ident(a.rec.launches[0].pid), name: a.name };
		fx.kill9(first);
		await waitFor(fx, "the first loop to be gone", () => fx.loopPid() === null || !same({ pid: fx.loopPid(), start: idOf(fx.loopPid()) }));
		expect(same(before.owner)).toBe(true);
		expect(same(before.omp)).toBe(true);
		const second = runLoop(fx);
		await waitFor(fx, "the second loop to hold the lock", () => fx.loopPid() !== null && fx.loopPid() !== first.p.pid);
		await fx.rounds("pause", 3); // it has looked at the run, not relaunched it
		expect(attempts(fx).filter((x) => x.spec.env.KATA_AUTHOR === "generator")).toHaveLength(1);
		expect(starts(fx)).toBe(1);
		fx.release();
		await waitFor(fx, "g1 closed by its evaluator", () => fx.issue().status === "closed");
		await settled(fx, "evaluator");
		const gen = attempt(fx, "generator");
		expect(gen.name).toBe(before.name);
		expect(gen.rec.owner).toEqual(before.owner);
		expect(gen.rec.launches).toHaveLength(1);
		expect(gen.rec.launches[0].pid).toBe(before.omp.pid);
		expect(gen.prompts).toBe(1);
		expect(fx.jsonl().map((r) => [r.role, r.exit])).toEqual([["generator", 0], ["evaluator", 0]]);
		saveEvidence(fx, "2-loop-killed", { before, second_loop_pid: fx.loopPid() });
		await stopLoop(fx, second);
	});

	// process: SIGKILL of a `worker follow` client; the owner never notices, and a second client replays the journal
	hl("a killed follow client changes nothing: the worker finishes and a second follow replays the journal", async (fx) => {
		writeFileSync(fx.f("land-g1"), "");
		const loop = runLoop(fx);
		const a = await waitFor(fx, "the generator's worker to be running", () => { const x = attempt(fx, "generator"); return x?.rec?.launches.length && existsSync(fx.f("omp-g1.started")) && x; });
		const before = { owner: a.rec.owner, omp: ident(a.rec.launches[0].pid) };
		const c1 = fx.spawn(["worker", "follow", a.name]);
		await waitFor(fx, "the first follow to print the journal", () => c1.out.includes('"owner":"prompt"'));
		for (const k of descendants(c1.p.pid)) try { process.kill(k, "SIGKILL"); } catch {}
		c1.p.kill("SIGKILL");
		expect(await exited(fx, c1, "the killed client to end", 10_000)).toBe(137);
		expect(same(before.owner)).toBe(true);
		expect(same(before.omp)).toBe(true);
		const c2 = fx.spawn(["worker", "follow", a.name, "--from", "0"]);
		await waitFor(fx, "the second follow to replay from seq 0", () => c2.out.includes('"seq":1,') && c2.out.includes('"owner":"prompt"'));
		fx.release();
		expect(await exited(fx, c2, "the second follow to end with the worker", 30_000)).toBe(0);
		await waitFor(fx, "g1 closed by its evaluator", () => fx.issue().status === "closed");
		await settled(fx, "evaluator");
		const gen = attempt(fx, "generator");
		expect(gen.rec.status).toBe("finished");
		expect(gen.rec.owner).toEqual(before.owner);
		expect(gen.prompts).toBe(1);
		expect(fx.jsonl().map((r) => [r.role, r.exit])).toEqual([["generator", 0], ["evaluator", 0]]);
		saveEvidence(fx, "3-client-killed", { before, second_follow: c2.out.split("\n").filter(Boolean).slice(0, 12) });
		await stopLoop(fx, loop);
	});

	// process: SIGKILL of the owner; omp sees stdin EOF and exits, what it started stays, and the run is blocked, never relaunched
	hl("a killed owner blocks the run: claim kept, nothing relaunched, the lock stays and a second owner exits 3", async (fx) => {
		const helper = ensureHelper(fx.env, "darwin");
		writeFileSync(fx.f("script-g1"), `/bin/sleep 304.${fx.tag} & echo $! > "$FAKE_DIR/sleep.pid"; wait $!\n`);
		runLoop(fx);
		const a = await waitFor(fx, "the long command to run", () => { const x = attempt(fx, "generator"); return x?.rec?.launches.length && sleeping(fx, 304).length && existsSync(fx.f("sleep.pid")) && x; });
		const sleeper = ident(Number(readFileSync(fx.f("sleep.pid"), "utf8")));
		const omp = ident(a.rec.launches[0].pid);
		const ownerBefore = fx.issue().owner;
		expect(ownerBefore).toBe("generator");
		process.kill(a.rec.owner.pid, "SIGKILL");
		await waitFor(fx, "omp to exit with its owner gone", () => !same(omp));
		const s = await waitFor(fx, "the run to be blocked with the owner-lost reason", async () => { const st = await status(fx); return /owner was lost/.test(JSON.stringify(st)) && st; });
		await fx.rounds("pause", 3);
		expect(fx.issue().owner).toBe(ownerBefore);
		expect(starts(fx)).toBe(1);
		expect(attempts(fx)).toHaveLength(1);
		expect(JSON.stringify(s)).toContain(a.name);
		expect(JSON.stringify(s)).toContain(String(a.rec.owner.pid));
		expect(existsSync(a.files.lock)).toBe(true);
		expect(same(sleeper)).toBe(true); // the surviving command: the owner's death killed omp, not what omp started
		const second = spawnSync(helper, ["exec-disclaimed", bun, OWNER, a.files.spec], { encoding: "utf8" });
		expect(second.status).toBe(3);
		expect(second.stderr).toMatch(/lost its owner/);
		saveEvidence(fx, "4-owner-killed", { status: s, second_owner: { exit: second.status, stderr: second.stderr }, survivor: sleeper });
		killId(sleeper);
	});

	// process: a crash mid-turn with a nohup child, a setsid child and a registered service
	hl("a crash mid-turn: its children are gone, the service stays, the attempt is replaceable and the run failed with its claim released", async (fx) => {
		writeFileSync(fx.f("script-g1"), [
			`nohup /bin/sleep 301.${fx.tag} >/dev/null 2>&1 &`,
			`/usr/bin/perl -MPOSIX -e 'exit if fork; setsid; exec "/bin/sleep", "302.${fx.tag}"' >/dev/null 2>&1`,
			`/bin/sleep 303.${fx.tag} >/dev/null 2>&1 & echo "{\\"pid\\":$!}" >> "$ROUNDHOUSE_SERVICES"; echo $! > "$FAKE_DIR/service.pid"`,
			`sleep 0.3`,
			"exit 3", "",
		].join("\n"));
		runLoop(fx);
		await settled(fx, "generator");
		const run = fx.jsonl().find((r) => r.role === "generator");
		expect(run.exit).not.toBe(0);
		const a = attempt(fx, "generator");
		expect(a.rec.status).toBe("replaceable");
		expect(a.rec.outcome).toBe("uncertain");
		expect(a.rec.cleanup.proven).toBe(true);
		expect(a.rec.launches).toHaveLength(1);
		expect(a.rec.launches[0].exit).toMatchObject({ code: 3, inTurn: true });
		expect(a.rec.cleanup.killed.map((k) => k.command).join("\n")).toMatch(/301\./);
		expect(a.rec.cleanup.killed.map((k) => k.command).join("\n")).toMatch(/302\./);
		expect(sleeping(fx, 301)).toEqual([]);
		expect(sleeping(fx, 302)).toEqual([]);
		const svc = a.rec.cleanup.services[0];
		expect(svc.command).toMatch(/303\./);
		expect(sleeping(fx, 303)).toEqual([svc.pid]);
		const service = { pid: svc.pid, start: idOf(svc.pid) };
		await waitFor(fx, "the claim to be released", () => fx.issue().owner === null);
		expect(a.prompts).toBe(1);
		expect(a.journal.filter((e) => e.owner === "launch")).toHaveLength(1);
		expect(a.journal.filter((e) => e.owner === "recover" || e.owner === "continue")).toEqual([]);
		saveEvidence(fx, "5-crash-mid-turn", { service, survivors: sleeping(fx, 303) });
		expect(same(service)).toBe(true);
		killId(service);
	});

	// process: omp can't be started by the owner (no executable omp on the session's PATH once the worktree exists)
	hl("a failed launch leaves no orphan: the owner ends failed and the claim is released", async (fx) => {
		writeFileSync(fx.f("break-omp"), ""); // the fake omp makes itself non-executable after `omp worktree add`
		runLoop(fx);
		const a = await waitFor(fx, "the owner to report the failed launch", () => { const x = attempts(fx).find((y) => y.rec?.status === "failed"); return x; });
		expect(Bun.which("omp", { PATH: fx.env.PATH })).toBeNull();
		expect(a.rec.failed).toMatch(/couldn't be started/);
		expect(a.rec.launches).toEqual([]);
		expect(a.rec.ended).toBeTruthy();
		await waitFor(fx, "the owner to be gone", () => !same(a.rec.owner));
		expect(existsSync(a.files.lock)).toBe(false);
		await waitFor(fx, "the claim to be released", () => fx.issue().owner === null);
		expect(starts(fx)).toBe(0);
		saveEvidence(fx, "6-failed-launch", { owner: a.rec.owner, ownerAlive: same(a.rec.owner) });
	});

	// process: a process the owner can't attribute (its own responsible process, launchd as parent, cwd in the worktree)
	hl("unproven cleanup blocks: the suspect is left alone, the run stays blocked, worker show says why, and a loop restart keeps it", async (fx) => {
		const helper = ensureHelper(fx.env, "darwin");
		writeFileSync(fx.f("script-g1"), `( "${helper}" exec-disclaimed /bin/sleep 307.${fx.tag} >/dev/null 2>&1 & )\nwhile [ -z "$(pgrep -f 'sleep 307\\.${fx.tag}')" ]; do sleep 0.05; done\nexit 3\n`);
		const first = runLoop(fx);
		const a = await waitFor(fx, "the attempt to be blocked", () => { const x = attempt(fx, "generator"); return x?.rec?.status === "blocked" && x; });
		expect(a.spec.helper).toBe(helper);
		expect(a.rec.cleanup.proven).toBe(false);
		expect(a.rec.cleanup.why.join("\n")).toMatch(/can't attribute work in the checkout/);
		expect(a.rec.cleanup.why.join("\n")).toMatch(/307\./);
		const suspect = ident(sleeping(fx, 307)[0]);
		expect(suspect.pid).toBeGreaterThan(0);
		const s = await waitFor(fx, "the run to be blocked in the loop with that reason", async () => { const st = await status(fx); return /can't be proven gone/.test(JSON.stringify(st)) && st; });
		expect(JSON.stringify(s)).toContain(a.name);
		expect(JSON.stringify(s)).toContain(String(a.rec.owner.pid));
		expect(JSON.stringify(s)).toMatch(/307\./);
		expect(same(suspect)).toBe(true); // never signalled
		expect(fx.issue().owner).toBe("generator");
		expect(existsSync(a.files.lock)).toBe(true);
		const show = await cli(fx, ["worker", "show", a.name]);
		expect(show.code).toBe(0);
		expect(show.out).toMatch(/can't attribute work in the checkout/);
		expect(show.out).toMatch(/307\./);
		// a loop restart: the blocked attempt stays blocked, nothing relaunches
		fx.kill9(first);
		await waitFor(fx, "the first loop to be gone", () => fx.loopPid() === null || !same({ pid: fx.loopPid(), start: idOf(fx.loopPid()) }));
		const second = runLoop(fx);
		await waitFor(fx, "the second loop to hold the lock", () => fx.loopPid() !== null && fx.loopPid() !== first.p.pid);
		await fx.rounds("pause", 4);
		const s2 = await status(fx);
		expect(JSON.stringify(s2)).toMatch(/can't be proven gone/);
		expect(fx.issue().owner).toBe("generator");
		expect(attempts(fx)).toHaveLength(1);
		expect(starts(fx)).toBe(1);
		expect(existsSync(a.files.lock)).toBe(true);
		expect(same(suspect)).toBe(true);
		expect(attempt(fx, "generator").rec.status).toBe("blocked");
		saveEvidence(fx, "7-unproven-cleanup", { suspect, status_after_restart: s2, worker_show: show.out });
		killId(suspect);
		expect(second.p.exitCode).toBeNull();
	});

	// process: the standalone path with no Tern on PATH, through real bin/roundhouse processes: init and doctor in a fresh
	// checkout, help, the no-terminal refusals of plan and unblock, offline reads, then a Run from `run --issue` (no --session,
	// no --host: headless) with its controls, landing through the evaluator's verified merge. Its transcript goes to .evidence/6bgg/.
	hl("standalone CLI with no Tern: setup, doctor, help, no-terminal and offline answers, and a CLI Run with its controls that lands", async (fx) => {
		const log = [];
		const step = async (args, cwd = fx.repo) => { const r = await cli(fx, args, 30_000, cwd); log.push({ args, cwd, code: r.code, out: r.out.slice(0, 40_000), err: r.err.slice(0, 4000) }); return r; };
		const git = (cwd, ...a) => expect(spawnSync("git", a, { cwd, env: fx.env }).status).toBe(0);
		const fresh = join(fx.dir, "fresh");
		mkdirSync(fresh);
		git(fresh, "init", "-q", "-b", "main");
		writeFileSync(join(fresh, "README.md"), "fresh\n");
		writeFileSync(join(fresh, ".kata.toml"), `[project]\nname = "fresh"\n`); // bound already: this fake kata answers projects show, not init
		git(fresh, "add", "-A");
		git(fresh, "commit", "-q", "-m", "init");
		const init = await step(["init", "--check", "exit 0"], fresh);
		expect(init.code).toBe(0);
		expect(init.out).toContain(`Start the loop: roundhouse projects add ${fresh}, then roundhouse start`);
		expect(init.out).not.toContain("tern");
		git(fresh, "add", "-A"); // init's first next step: commit what it wrote (here straight on main)
		git(fresh, "commit", "-q", "-m", "roundhouse setup");
		const doctor = await step(["doctor", "--json"], fresh);
		expect(doctor.code).toBe(0);
		const tools = JSON.parse(doctor.out).findings.filter((f) => f.area === "tools");
		expect(tools.find((f) => f.data?.name === "tern")).toMatchObject({ status: "note", data: { path: null } });
		expect(tools.filter((f) => f.status === "fail")).toEqual([]);
		expect((await step(["--help"])).out).toContain("plan <id> [--tern]");
		for (const args of [["unblock", "--all"], ["plan", "g1"]]) {
			const r = await step(args);
			expect([r.code, r.err]).toEqual([2, expect.stringContaining("pass --tern to open it in a Tern tab")]);
		}
		expect((await step(["daemon", "status", "--json"])).code).toBe(3); // offline: none has run, none is started
		expect((await step(["projects", "list", "--json"])).out).toContain('"source":"offline"');

		const run = fx.spawn(["run", "--issue", "g1"], "ignore", {}, fx.repo, false);
		fx.loops.push(run);
		const id = await waitFor(fx, "the Run saved and its generator running", async () => { const s = await status(fx); return existsSync(fx.f("omp-g1.started")) && s.runs?.[0]?.id; });
		expect((await step(["--run", id, "--pause"])).code).toBe(0);
		expect((await status(fx)).runs[0].paused).toBe(true);
		expect((await step(["--run", id, "--resume"])).code).toBe(0);
		expect((await status(fx)).runs[0].paused).toBe(false);
		writeFileSync(fx.f("land-g1"), "");
		fx.release();
		await waitFor(fx, "g1 closed by its evaluator", () => fx.issue().status === "closed", 60_000);
		expect(await exited(fx, run, "the Run's loop to exit once no Run is left", 60_000)).toBe(0);
		expect(fx.jsonl().map((r) => [r.id, r.role, r.exit])).toEqual([["g1", "generator", 0], ["g1", "evaluator", 0]]);
		expect(readFileSync(fx.f("merge-g1.log"), "utf8")).toMatch(/PUSHED|push is false|UNPUSHED/);
		expect(spawnSync("git", ["show", "main:landed-g1.txt"], { cwd: fx.repo, env: fx.env }).stdout.toString()).toBe("g1\n");
		expect(attempts(fx).every((a) => a.spec.argv.slice(-2).join(" ") === "--mode rpc-ui")).toBe(true);
		expect(fx.lines("tern.log")).toEqual([]);
		const ended = (await status(fx)).endedRuns;
		const dir = join(ROOT, ".evidence/6bgg");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "standalone-cli.json"), JSON.stringify({ tern: Bun.which("tern", { PATH: fx.env.PATH }), steps: log, runLog: fx.jsonl(), endedRuns: ended, merge: readFileSync(fx.f("merge-g1.log"), "utf8"), issue: fx.issue() }, null, 1));
	}, 150_000);
});
