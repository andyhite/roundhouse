// Exercise the real check runner against scratch suites: overlap, serial fallback, and either runner's failure.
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
	for (const name of ["plugin", "other"]) {
		const peer = name === "plugin" ? "other" : "plugin";
		writeFileSync(join(cwd, "test", name === "plugin" ? "tern-plugin.test.js" : "other.test.js"), `
import { test, expect } from "bun:test";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
test(${JSON.stringify(name)}, async () => {
  appendFileSync("events", ${JSON.stringify(name + " start\n")});
  writeFileSync(${JSON.stringify(name + ".started")}, String(process.pid));
  ${overlap ? `const until = Date.now() + 10000;
  while (!existsSync(${JSON.stringify(peer + ".started")}) && Date.now() < until) await Bun.sleep(10);
  expect(existsSync(${JSON.stringify(peer + ".started")})).toBe(true);` : "await Bun.sleep(200);"}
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

test("parallel check overlaps the plugin and worker suites exactly once", async () => {
	const fx = await suite({ overlap: true });
	const result = await fx.run(2);
	expect(result.code).toBe(0);
	const events = fx.events();
	expect(events.slice(0, 2).sort()).toEqual(["other start", "plugin start"]);
	expect(events.slice(2).sort()).toEqual(["other end", "plugin end"]);
});

test("serial fallback finishes one file before starting the next", async () => {
	const fx = await suite();
	expect((await fx.run(1)).code).toBe(0);
	const events = fx.events();
	const first = events[0].split(" ")[0], second = first === "plugin" ? "other" : "plugin";
	expect(events).toEqual([`${first} start`, `${first} end`, `${second} start`, `${second} end`]);
});

test("a name filter can select only the non-plugin suite without manufacturing an empty runner failure", async () => {
	const fx = await suite();
	const result = await fx.run(2, "-t", "other");
	expect(result.code).toBe(0);
	expect(fx.events()).toEqual(["other start", "other end"]);
});

for (const fail of ["plugin", "other"]) test(`${fail} failure fails the check after both runners finish`, async () => {
	const fx = await suite({ fail });
	const result = await fx.run(2);
	expect(result.code).not.toBe(0);
	expect(result.err).toContain("intentional failure");
	expect(fx.events().sort()).toEqual(["other end", "other start", "plugin end", "plugin start"]);
});
