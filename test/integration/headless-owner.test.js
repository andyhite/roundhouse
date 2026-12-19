// The headless stdio owner (src/integrations/headless/owner.ts) as a real process, with the real proc helper, a fake rpc-ui omp
// (test/support/fake-rpc-omp.js) and real child processes: how an attempt ends (finished, failed, replaceable), what is killed
// and what is kept, that the files are bounded, and that a killed owner leaves its attempt claimed. macOS only (process
// responsibility). Temp HOME and state dir; every process a test starts is killed in afterAll.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ensureHelper } from "../../src/integrations/headless/helper.ts";
import { workerFiles } from "../../src/integrations/headless/worker.ts";

const ROOT = join(import.meta.dir, "../..");
const OWNER = join(ROOT, "src/integrations/headless/owner.ts"), FAKE = join(ROOT, "test/support/fake-rpc-omp.js");
const TAG = String(Math.floor(Math.random() * 900000 + 100000)); // every sleep a test starts is `sleep <n>.TAG`, so afterAll finds it
const sleeping = (n) => spawnSync("pgrep", ["-f", `sleep ${n}\\.${TAG}`]).stdout.toString().split("\n").filter(Boolean).map(Number);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms, what) => { for (const end = Date.now() + ms; Date.now() < end; await pause(100)) { const v = await fn(); if (v) return v; } throw new Error(`timed out (${ms} ms) waiting for ${what}`); };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const readJson = (f) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } };

const d = process.platform === "darwin" ? describe : describe.skip;
d("the headless stdio owner", () => {
	let tmp, helper;
	const owners = [];
	beforeAll(() => {
		tmp = realpathSync(mkdtempSync("/var/tmp/rh-ho-"));
		helper = ensureHelper({ HOME: join(tmp, "home"), XDG_STATE_HOME: join(tmp, "state") }, "darwin");
	});
	afterAll(() => {
		spawnSync("pkill", ["-KILL", "-f", `sleep [0-9]+\\.${TAG}`]);
		for (const o of owners) {
			const r = readJson(o.files.record);
			for (const pid of [r?.owner?.pid, ...(r?.launches ?? []).map((l) => l.pid), o.child.pid]) if (pid && alive(pid)) try { process.kill(pid, "SIGKILL"); } catch {}
		}
		rmSync(tmp, { recursive: true, force: true });
	});

	// Starts an owner for a new attempt the way the host does (helper exec-disclaimed, a session of its own) and resolves its
	// handles; `over` adjusts the spec (argv, caps), `script` is the fake omp's.
	function start(name, script, over = {}) {
		const dir = join(tmp, name), files = workerFiles(dir);
		mkdirSync(dir);
		writeFileSync(join(tmp, `${name}.script.json`), JSON.stringify(typeof script === "function" ? script(files) : script));
		const spec = {
			attempt: name, dir, socket: join(tmp, "s", `${name}.sock`), cwd: tmp, prompt: "go",
			argv: [process.execPath, FAKE, "--mode", "rpc-ui"], start: ["--session-id", name], resume: ["--resume", name],
			env: { PATH: process.env.PATH, HOME: tmp, FAKE_RPC: join(tmp, `${name}.script.json`) },
			helper, heartbeatMs: 200, sampleMs: 200, lingerMs: 0, stderrCap: 1 << 20, journalCap: 1 << 24, ...over,
		};
		writeFileSync(files.spec, JSON.stringify(spec));
		const run = () => spawn(helper, ["exec-disclaimed", process.execPath, OWNER, files.spec], { detached: true, stdio: ["ignore", "ignore", "ignore"] });
		const child = run();
		const exit = new Promise((r) => child.once("exit", (code) => r(code)));
		const o = { dir, files, spec, child, exit, record: () => readJson(files.record), run, journal: () => (existsSync(files.journal) ? readFileSync(files.journal, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []) };
		owners.push(o);
		return o;
	}

	test("a clean finish: finished, the lock removed, ended", async () => {
		const o = start("clean", { steps: [{ do: "sh", cmd: "true" }] });
		expect(await o.exit).toBe(0);
		const r = o.record();
		expect(r.status).toBe("finished");
		expect(r.ended).toBeTruthy();
		expect(r.launches).toHaveLength(1);
		expect(r.launches[0].exit).toMatchObject({ code: 0, signal: null, inTurn: false, toolsRunning: 0 });
		expect(existsSync(o.files.lock)).toBe(false);
		expect(statSync(join(tmp, "s")).mode & 0o077).toBe(0); // the socket's folder is the owner's alone
		expect(o.journal().filter((f) => f.owner === "prompt")).toHaveLength(1);
	}, 30_000);

	test("omp can't be started: failed, ended, nothing left running", async () => {
		const o = start("nobinary", {}, { argv: [join(tmp, "no-such-omp"), "--mode", "rpc-ui"] });
		expect(await o.exit).toBe(0);
		const r = o.record();
		expect(r.status).toBe("failed");
		expect(r.failed).toMatch(/couldn't be started/);
		expect(r.ended).toBeTruthy();
		expect(r.launches).toHaveLength(0);
		expect(existsSync(o.files.lock)).toBe(false);
		expect(alive(r.owner.pid)).toBe(false);
		expect(spawnSync("pgrep", ["-f", o.dir]).stdout.toString().trim()).toBe(""); // no process of the attempt's folder either
	}, 30_000);

	test("a crash mid-turn: its processes are killed, a registered service is kept, the attempt is replaceable", async () => {
		const o = start("crash", (files) => ({
			steps: [
				{ do: "sh", cmd: `nohup /bin/sleep 301.${TAG} >/dev/null 2>&1 & /usr/bin/perl -MPOSIX -e 'exit if fork; setsid; exec "/bin/sleep", "302.${TAG}"' >/dev/null 2>&1; /bin/sleep 303.${TAG} >/dev/null 2>&1 & echo "{\\"pid\\":$!}" >> ${files.services}` },
				{ do: "crash", code: 3 },
			],
		}));
		expect(await o.exit).toBe(0);
		const r = o.record();
		expect(r.launches[0].exit).toMatchObject({ code: 3, inTurn: true });
		expect(r.status).toBe("replaceable");
		expect(r.outcome).toBe("uncertain");
		expect(r.cleanup.proven).toBe(true);
		expect(r.cleanup.killed.map((k) => k.command).join("\n")).toMatch(/301\./);
		expect(r.cleanup.killed.map((k) => k.command).join("\n")).toMatch(/302\./);
		expect(r.cleanup.services.map((k) => k.command).join("\n")).toMatch(/303\./);
		expect(sleeping(301)).toEqual([]);
		expect(sleeping(302)).toEqual([]);
		expect(sleeping(303)).toHaveLength(1); // the service outlives the attempt
		expect(existsSync(o.files.lock)).toBe(false);
	}, 60_000);

	test("stderr and the journal are bounded; the rest is counted", async () => {
		const o = start("flood", { steps: [{ do: "stderr", bytes: 200_000 }] }, { stderrCap: 1000, journalCap: 400 });
		expect(await o.exit).toBe(0);
		const r = o.record();
		expect(r.status).toBe("finished");
		expect(statSync(o.files.stderr(0)).size).toBe(1000);
		expect(r.dropped.stderr).toBe(199_000);
		expect(r.dropped.journal).toBeGreaterThan(0);
		const events = o.journal();
		expect(events.at(-1)).toMatchObject({ owner: "end" }); // owner events are kept past the cap
		expect(events.filter((f) => f.omp).length).toBeLessThan(o.journal().length);
	}, 30_000);

	test("a killed owner: the lock stays, omp exits, a second owner is refused", async () => {
		const o = start("killed", { steps: [{ do: "sh", cmd: `/bin/sleep 304.${TAG}` }] });
		await waitFor(() => sleeping(304).length, 20_000, "the command to run");
		const r = o.record();
		process.kill(r.owner.pid, "SIGKILL");
		await o.exit;
		await waitFor(() => !alive(r.launches[0].pid), 15_000, "omp to exit with its owner gone");
		expect(existsSync(o.files.lock)).toBe(true);
		const second = spawnSync(helper, ["exec-disclaimed", process.execPath, OWNER, o.files.spec], { encoding: "utf8" });
		expect(second.status).toBe(3);
		expect(second.stderr).toMatch(/lost its owner/);
		expect(readJson(o.files.record).ended).toBeUndefined(); // an owner that never ended says so
	}, 60_000);

	test("an unreadable spec starts nothing: exit 2", () => {
		const bad = join(tmp, "bad.json");
		writeFileSync(bad, JSON.stringify({ attempt: "x" }));
		const r = spawnSync(process.execPath, [OWNER, bad], { encoding: "utf8" });
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(/spec/);
	});
});
