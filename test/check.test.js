// Exercise the real check runner against scratch suites: overlap, serial fallback, each runner's failure and times.
import { expect } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCommand } from "../src/command.js";
import { concurrent as test, onCleanup } from "./loop-fixture.js";

const check = join(import.meta.dir, "check.js");
async function suite({ overlap = false, fail = null } = {}) {
	const cwd = mkdtempSync("/tmp/roundhouse-check-"); // not tmpdir(): see the fixtures' base in test/loop-fixture.js
	onCleanup(() => rmSync(cwd, { recursive: true, force: true }));
	const env = { ...process.env, HOME: cwd, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
	const git = await runCommand(["git", "init", "-q"], { cwd, env });
	if (git.code) throw new Error(git.err);
	mkdirSync(join(cwd, "test"));
	const files = { plugin: "tern-plugin.test.js", plugin2: "tern-plugin-2.test.js", other: "other.test.js" };
	for (const [name, file] of Object.entries(files)) {
		const peers = Object.keys(files).filter((n) => n !== name);
		writeFileSync(join(cwd, "test", file), `
import { test, expect } from "bun:test";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
test(${JSON.stringify(name)}, async () => {
  appendFileSync("events", ${JSON.stringify(name + " start\n")});
  writeFileSync(${JSON.stringify(name + ".started")}, String(process.pid));
  ${overlap ? `const until = Date.now() + 10000;
  const all = () => ${JSON.stringify(peers)}.every((p) => existsSync(p + ".started"));
  while (!all() && Date.now() < until) await Bun.sleep(10);
  expect(all()).toBe(true);` : "await Bun.sleep(200);"}
  appendFileSync("events", ${JSON.stringify(name + " end\n")});
  ${fail === name ? 'expect("intentional failure").toBe("pass");' : ""}
});
`);
	}
	return {
		run: (workers, ...args) => runCommand([process.execPath, check, ...args], { cwd, env: { ...env, ROUNDHOUSE_TEST_PARALLEL: String(workers) } }),
		events: () => readFileSync(join(cwd, "events"), "utf8").trim().split("\n"),
	};
}

test("parallel check runs each plugin file in its own runner beside the worker suite, and prints each one's run time", async () => {
	const fx = await suite({ overlap: true });
	const result = await fx.run(2);
	expect(result.code).toBe(0);
	const events = fx.events();
	expect(events.slice(0, 3).sort()).toEqual(["other start", "plugin start", "plugin2 start"]);
	expect(events.slice(3).sort()).toEqual(["other end", "plugin end", "plugin2 end"]);
	const times = result.err.split("\n").filter((l) => l.startsWith("check: ")).map((l) => l.replace(/^check: \d+\.\d s, /, ""));
	expect(times).toEqual(["tern-plugin-2.test.js", "tern-plugin.test.js", "the other files on 2 workers", "2 plugin test files beside 2 workers"]);
});

test("serial fallback finishes one file before starting the next", async () => {
	const fx = await suite();
	expect((await fx.run(1)).code).toBe(0);
	const events = fx.events();
	for (let i = 0; i < events.length; i += 2) expect(events[i + 1]).toBe(events[i].replace("start", "end"));
	expect(events).toHaveLength(6);
});

test("a name filter can select only the non-plugin suite without manufacturing an empty runner failure", async () => {
	const fx = await suite();
	const result = await fx.run(2, "-t", "other");
	expect(result.code).toBe(0);
	expect(fx.events()).toEqual(["other start", "other end"]);
});

for (const fail of ["plugin", "other"]) test(`${fail} failure fails the check after every runner finishes`, async () => {
	const fx = await suite({ fail });
	const result = await fx.run(2);
	expect(result.code).not.toBe(0);
	expect(result.err).toContain("intentional failure");
	const why = 'expect\\(received\\)\\.toBe\\(expected\\) Expected: "pass" Received: "intentional failure"';
	expect(result.err).toMatch(new RegExp(`check: \\d+\\.\\d s, ${fail === "plugin" ? "tern-plugin\\.test\\.js" : "the other files on 2 workers"} \\(failed: ${fail}: ${why}\\)`));
	expect(fx.events().sort()).toEqual(["other end", "other start", "plugin end", "plugin start", "plugin2 end", "plugin2 start"]);
});
