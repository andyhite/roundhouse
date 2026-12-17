// src/runtime/launch.ts, the tab program Windows sessions run (tabProgram in src/loop/sessions.ts), run for real: a bun child under it, given its
// variables by the launcher's env file. Its own temp folder, not test/support/loop-fixture.js's /tmp one, so it runs on Windows too.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tabProgram } from "../../../src/loop/sessions.ts";
import { exitOf } from "../../support/loop-fixture.js";

const tool = join(import.meta.dir, "../../..");
const dir = mkdtempSync(join(tmpdir(), "roundhouse-launch-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const VALUE = 'a b"c=d é';
// The child: prints its X and PATH as JSON and exits with its first argument; with "wait", sets its SIGTERM handler (exit 3)
// before it prints, so a test that signals once it reads the line never finds the child without it, and waits.
const child = join(dir, "child.js");
writeFileSync(child, `const wait = process.argv[2] === "wait";
if (wait) process.on("SIGTERM", () => process.exit(3));
process.stdout.write(JSON.stringify({ x: process.env.X, path: process.env.PATH }) + "\\n");
if (wait) setInterval(() => {}, 1000); else process.exit(Number(process.argv[2]));
`);
const launch = (platform, vars, ...args) => {
	const file = join(dir, `${Math.random().toString(36).slice(2)}.env`);
	writeFileSync(file, JSON.stringify(vars));
	return Bun.spawn(tabProgram(platform, vars, file, [process.execPath, child, ...args], tool), { stdout: "pipe", stderr: "pipe" });
};
const firstLine = async (p) => {
	const reader = p.stdout.getReader(), dec = new TextDecoder();
	let text = "";
	while (!text.includes("\n")) { const { value, done } = await reader.read(); if (done) break; text += dec.decode(value, { stream: true }); }
	reader.releaseLock();
	return JSON.parse(text.split("\n")[0]);
};

test("the launcher sets its file's variables, a value with spaces, quotes, = and non-ASCII intact, and exits with its child's status", async () => {
	const p = launch("win32", { X: VALUE, PATH: `${join(tool, "bin")};${process.env.PATH}` }, "7");
	expect(await firstLine(p)).toEqual({ x: VALUE, path: `${join(tool, "bin")};${process.env.PATH}` });
	expect(await exitOf(p)).toBe(7);
	const ok = launch("win32", { X: VALUE }, "0");
	expect((await firstLine(ok)).x).toBe(VALUE);
	expect(await exitOf(ok)).toBe(0);
}, 30_000);

test.skipIf(process.platform === "win32")("the launcher passes a request to stop (SIGTERM) on to its child and exits with the status the child stops with (POSIX only, skipped on Windows: it has no signal to send)", async () => {
	const p = launch("win32", { X: VALUE }, "wait");
	expect((await firstLine(p)).x).toBe(VALUE); // the child is up, its handler set
	p.kill("SIGTERM");
	expect(await exitOf(p)).toBe(3);
}, 30_000);

test.skipIf(process.platform !== "win32")("on Windows the launcher replaces the parent's Path with the file's PATH, whatever its spelling (Windows only, skipped elsewhere: variable names are case-insensitive only there)", async () => {
	const path = `${join(tool, "bin")};${process.env.PATH}`;
	const p = launch("win32", { X: VALUE, PATH: path }, "5");
	expect(await firstLine(p)).toEqual({ x: VALUE, path });
	expect(await exitOf(p)).toBe(5);
}, 30_000);
