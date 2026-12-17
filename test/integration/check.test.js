// Exercise the real check runner against scratch suites: overlap, serial fallback, each runner's failure and times,
// the ROUNDHOUSE_TEST_PARALLEL setting, signals and the git config it gives its runners.
// Each suite has its own copy of test/check.js, started from / (outside the suite): the runner finds its tests by
// its own location, not the caller's directory.
import { expect } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pidAlive } from "../../src/runtime/process.ts";
import { runCommand } from "../../src/runtime/command.ts";
import { concurrent as test, exitOf, onCleanup, patient, until } from "../support/loop-fixture.js";

// Scratch tests: integration/tern-plugin-smoke.test.js ("smoke"), other.test.js ("other") and one more file per name in `more` (a
// path under test/). Each logs "<name> start"/"<name> end" to events and "<name> <pid> <ppid>" to procs, and writes
// <name>.started. overlap: named files wait for each other's .started; hang: each then sleeps on; git: each
// records `git config` of core.fsmonitor and roundhouse.preset in <name>.git. env: added to the suite's env, which
// starts with no GIT_CONFIG_COUNT entries (this test's own check gave it some). The Luau cases' runner
// (test/tern/run.js) is a stub that logs "ran" to luau, and fails a case named "luau" when fail is "luau"; the typecheck's
// (test/typecheck.js) one that logs "ran" to tsc, and fails "tsc --noEmit" when fail is "tsc".
async function suite({ overlap = [], fail = null, hang = false, git = false, more = [], env: extra = {} } = {}) {
	const cwd = mkdtempSync("/tmp/roundhouse-check-"); // not tmpdir(): see the fixtures' base in test/support/loop-fixture.js
	onCleanup(() => rmSync(cwd, { recursive: true, force: true }));
	const parent = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_CONFIG_(COUNT|KEY_|VALUE_)/.test(k)));
	const env = { ...parent, HOME: cwd, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", ...extra };
	const init = await runCommand(["git", "init", "-q"], { cwd, env });
	if (init.code) throw new Error(init.err);
	mkdirSync(join(cwd, "test"));
	const check = join(cwd, "test", "check.js");
	copyFileSync(join(import.meta.dir, "../check.js"), check);
	const base = { smoke: "integration/tern-plugin-smoke.test.js", other: "other.test.js" };
	const files = { ...base, ...Object.fromEntries(more.map((name) => [name, `${name}.test.js`])) };
	for (const [name, file] of Object.entries(files)) {
		const peers = overlap.filter((n) => n !== name), path = join(cwd, "test", file), flat = name.replaceAll("/", "-");
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, `
import { test, expect } from "bun:test";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
test(${JSON.stringify(name)}, async () => {
  appendFileSync("events", ${JSON.stringify(name + " start\n")});
  appendFileSync("procs", ${JSON.stringify(name)} + " " + process.pid + " " + process.ppid + "\\n");
  ${git ? `const { runCommand } = await import(${JSON.stringify(join(import.meta.dir, "../../src/runtime/command.ts"))});
  writeFileSync(${JSON.stringify(flat + ".git")}, (await Promise.all(["core.fsmonitor", "roundhouse.preset"].map(async (k) => (await runCommand(["git", "config", "--get", k])).out))).join(" "));` : ""}
  writeFileSync(${JSON.stringify(flat + ".started")}, String(process.pid));
  ${overlap.includes(name) ? `const until = Date.now() + ${patient(10_000)};
  const all = () => ${JSON.stringify(peers)}.every((p) => existsSync(p + ".started"));
  while (!all() && Date.now() < until) await Bun.sleep(10);
  expect(all()).toBe(true);` : hang ? "await Bun.sleep(600_000);" : "await Bun.sleep(200);"}
  appendFileSync("events", ${JSON.stringify(name + " end\n")});
  ${fail === name ? 'expect("intentional failure").toBe("pass");' : ""}
}${hang ? ", 600_000" : ""});
`);
	}
	mkdirSync(join(cwd, "test", "tern"));
	writeFileSync(join(cwd, "test", "tern", "run.js"), `
import { appendFileSync } from "node:fs";
appendFileSync("luau", "ran\\n");
${fail === "luau" ? 'console.error("error: intentional failure"); console.error("(fail) luau"); process.exit(1);' : 'console.error("(pass) luau");'}
`);
	writeFileSync(join(cwd, "test", "typecheck.js"), `
import { appendFileSync } from "node:fs";
appendFileSync("tsc", "ran\\n");
${fail === "tsc" ? 'console.error("error: intentional failure"); console.error("(fail) tsc --noEmit"); process.exit(1);' : 'console.error("(pass) tsc --noEmit");'}
`);
	const read = (name) => (existsSync(join(cwd, name)) ? readFileSync(join(cwd, name), "utf8").trim().split("\n") : []);
	const runEnv = (workers) => ({ ...env, ROUNDHOUSE_TEST_PARALLEL: String(workers) });
	return {
		cwd,
		run: (workers, ...args) => runCommand([process.execPath, check, ...args], { cwd: "/", env: runEnv(workers) }),
		spawn: (workers) => {
			const p = Bun.spawn([process.execPath, check], { cwd: "/", env: runEnv(workers), stdout: "ignore", stderr: "pipe" });
			onCleanup(() => { try { p.kill("SIGKILL"); } catch {} });
			return p;
		},
		events: () => read("events"),
		luau: () => read("luau"),
		tsc: () => read("tsc"),
		procs: () => read("procs").map((l) => { const [name, pid, ppid] = l.split(" "); return { name, pid: Number(pid), ppid: Number(ppid) }; }),
		started: (name) => existsSync(join(cwd, `${name}.started`)),
		git: (name) => readFileSync(join(cwd, `${name}.git`), "utf8"),
	};
}

test("parallel check runs the smoke file and the Luau cases in runners of their own beside the worker suite, and prints each one's run time", async () => {
	const fx = await suite({ overlap: ["smoke", "other"] });
	const result = await fx.run(2);
	expect(result.code).toBe(0);
	const events = fx.events();
	expect(events.slice(0, 2).sort()).toEqual(["other start", "smoke start"]);
	expect(events.slice(2).sort()).toEqual(["other end", "smoke end"]);
	expect(fx.luau()).toEqual(["ran"]);
	expect(fx.tsc()).toEqual(["ran"]);
	const times = result.err.split("\n").filter((l) => l.startsWith("check: ")).map((l) => l.replace(/^check: \d+\.\d s, /, ""));
	expect(times).toEqual(["the Tern smoke test", "the Luau plugin cases", "the typecheck", "the other files on 2 workers", "the Tern smoke test, the Luau cases and the typecheck beside 2 workers"]);
	// every other line names the runner that printed it
	const lines = result.err.split("\n").filter((l) => l && !l.startsWith("check: "));
	expect(lines.filter((l) => !/^\[(smoke|luau|tsc|workers)\] /.test(l))).toEqual([]);
	expect(new Set(lines.map((l) => l.slice(0, l.indexOf("]") + 1)))).toEqual(new Set(["[smoke]", "[luau]", "[tsc]", "[workers]"]));
});

test("the precheck overlaps files beside the typecheck, skips Tern and Luau, and reports a retried pass", async () => {
	const { fx } = await retrySuite(["flaky"], { more: ["third"], overlap: ["other", "third"] });
	const result = await fx.run(2, "--retry=1", "--path-ignore-patterns", "**/tern-plugin*.test.js");
	expect(result.code).toBe(0);
	expect(fx.events().slice(0, 2).sort()).toEqual(["other start", "third start"]);
	expect(fx.events().slice(2).sort()).toEqual(["other end", "third end"]);
	expect(fx.luau()).toEqual([]);
	expect(fx.tsc()).toEqual(["ran"]);
	expect(result.err).toMatch(/^check: \d+\.\d s, one bun test beside the typecheck$/m);
	expect(retried(result)).toEqual(["check: retried: 1 test", "check: retried: test/retry.test.js > flaky"]);
});

test("serial fallback finishes one file before starting the next, beside the Luau cases", async () => {
	const fx = await suite();
	const result = await fx.run(1);
	expect(result.code).toBe(0);
	const events = fx.events();
	for (let i = 0; i < events.length; i += 2) expect(events[i + 1]).toBe(events[i].replace("start", "end"));
	expect(events).toHaveLength(4);
	expect(fx.luau()).toEqual(["ran"]);
	expect(fx.tsc()).toEqual(["ran"]);
	expect(result.err).toMatch(/^check: \d+\.\d s, one bun test beside the Luau cases and the typecheck$/m);
});

test("a name filter can select only the non-smoke suite without manufacturing an empty runner failure", async () => {
	const fx = await suite();
	const result = await fx.run(2, "-t", "other");
	expect(result.code).toBe(0);
	expect(fx.events()).toEqual(["other start", "other end"]);
	expect(fx.luau()).toEqual([]); // arguments are one bun test's
	expect(fx.tsc()).toEqual([]);
});

// A scratch file whose "flaky" test fails its first try (a marker file says it ran), "bad" always fails, "fine" passes.
async function retrySuite(tests, options) {
	const fx = await suite(options);
	writeFileSync(join(fx.cwd, "test", "retry.test.js"), `
import { test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
${tests.includes("flaky") ? 'test("flaky", () => { if (!existsSync("tried")) { writeFileSync("tried", "1"); throw new Error("first try"); } });' : ""}
${tests.includes("bad") ? 'test("bad", () => { throw new Error("every try"); });' : ""}
${tests.includes("fine") ? 'test("fine", () => {});' : ""}
`);
	return { fx, run: () => fx.run(1, "--retry=1", join(fx.cwd, "test", "retry.test.js")) };
}
const retried = (result) => result.err.split("\n").filter((l) => l.startsWith("check: retried: "));

test("a test that failed its first try and passed its retry passes the check and is named on a retried line", async () => {
	const { run } = await retrySuite(["flaky", "fine"]);
	const result = await run();
	expect(result.code).toBe(0);
	expect(retried(result)).toEqual(["check: retried: 1 test", "check: retried: test/retry.test.js > flaky"]);
	expect(result.err).toMatch(/^check: \d+\.\d s, one bun test$/m);
});

test("a test that fails every try fails the check and is not named on a retried line", async () => {
	const { run } = await retrySuite(["bad", "fine"]);
	const result = await run();
	expect(result.code).not.toBe(0);
	expect(retried(result)).toEqual([]);
});

test("a run where nothing was retried prints no retried line", async () => {
	const { run } = await retrySuite(["fine"]);
	const result = await run();
	expect(result.code).toBe(0);
	expect(retried(result)).toEqual([]);
});

const GROUP = { smoke: ["the Tern smoke test", "smoke"], other: ["the other files on 2 workers", "workers"], luau: ["the Luau plugin cases", "luau"], tsc: ["the typecheck", "tsc"] };
for (const fail of ["smoke", "other", "luau", "tsc"]) test(`${fail} failure fails the check after every runner finishes`, async () => {
	const fx = await suite({ fail });
	const result = await fx.run(2);
	expect(result.code).not.toBe(0);
	expect(result.err).toContain("intentional failure");
	const [name, label] = GROUP[fail];
	const why = fail === "luau" || fail === "tsc" ? "intentional failure" : 'expect\\(received\\)\\.toBe\\(expected\\) Expected: "pass" Received: "intentional failure"';
	const failed = fail === "tsc" ? "tsc --noEmit" : fail;
	expect(result.err).toMatch(new RegExp(`check: \\d+\\.\\d s, ${name} \\(failed: ${failed}: ${why}\\)`));
	expect(result.err).toMatch(new RegExp(`^\\[${label}\\] \\(fail\\) ${failed}\\b`, "m"));
	expect(result.err).toMatch(new RegExp(`^\\[${label}\\] .*intentional failure`, "m"));
	expect(fx.events().sort()).toEqual(["other end", "other start", "smoke end", "smoke start"]);
	expect(fx.luau()).toEqual(["ran"]);
	expect(fx.tsc()).toEqual(["ran"]);
});

for (const value of ["0", "abc", "2.5", ""]) test(`ROUNDHOUSE_TEST_PARALLEL=${JSON.stringify(value)} is refused before any test runs`, async () => {
	const fx = await suite();
	const result = await fx.run(value);
	expect(result.code).toBe(1);
	expect(result.err).toContain("check: ROUNDHOUSE_TEST_PARALLEL must be a positive integer");
	expect(fx.events()).toEqual([]);
});

test("every other file runs once in the worker group, the smoke file once in a runner of its own", async () => {
	const fx = await suite({ more: ["third", "sub/deep", "tern-plugin-x"] });
	expect((await fx.run(2)).code).toBe(0);
	const procs = fx.procs(), [smoke] = procs.filter((p) => p.name === "smoke"), workers = procs.filter((p) => p.name !== "smoke");
	expect(procs.map((p) => p.name).sort()).toEqual(["other", "smoke", "sub/deep", "tern-plugin-x", "third"]);
	// the worker group: processes of one `bun test --parallel` coordinator, which is neither the smoke runner nor its parent
	expect(new Set(workers.map((p) => p.ppid)).size).toBe(1);
	for (const w of workers) expect([smoke.pid, smoke.ppid]).not.toContain(w.ppid);
	expect(workers.map((w) => w.pid)).not.toContain(smoke.pid);
});

test("SIGTERM to the check ends every runner and fails the check", async () => {
	const fx = await suite({ hang: true }); // tests that sleep past the check's own --timeout: only the signal ends them
	const p = fx.spawn(2);
	let code;
	exitOf(p).then((c) => { code = c; });
	await until("every runner's test to start", () => ["smoke", "other"].every(fx.started));
	// the smoke runner, the worker running other.test.js and that worker's coordinator, the other runner
	const pids = fx.procs().flatMap((p) => (p.name === "smoke" ? [p.pid] : [p.pid, p.ppid]));
	onCleanup(() => { for (const pid of pids) try { process.kill(pid, "SIGKILL"); } catch {} });
	p.kill("SIGTERM");
	await until("the check to exit", () => code !== undefined);
	expect(code).not.toBe(0);
	await until("the runners' processes to end", () => pids.every((pid) => !pidAlive(pid)));
	expect(fx.events().filter((e) => e.endsWith(" end"))).toEqual([]);
});

test("a runner's git sees core.fsmonitor=false beside a GIT_CONFIG_COUNT entry the caller already set", async () => {
	const fx = await suite({ git: true, env: { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "roundhouse.preset", GIT_CONFIG_VALUE_0: "kept" } });
	expect((await fx.run(2)).code).toBe(0);
	for (const name of ["smoke", "other"]) expect(fx.git(name)).toBe("false kept");
});
