// What `roundhouse install` (src/release/install.ts main) does with what is already at the launcher's path, and how its
// activation (launcher, then previous and current) fails and is retried, run in-process on signed throwaway releases in a
// temp HOME: the tarball is real and unpacked by the real tar; only the release's own --version smoke run is answered
// in-process. Each release's runtime/bun is a script printing its version, so the real launcher runs it.
// test/integration/release.test.js installs real built releases.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runCommand } from "../../../src/runtime/command.ts";
import { artifactName, installRoot, launcherText, platformId, sha256File } from "../../../src/release/release.ts";
import { main, point, pointer } from "../../../src/release/install.ts";

const keys = generateKeyPairSync("ed25519");
const trusted = [keys.publicKey.export({ type: "spki", format: "pem" }).toString()];
let T, H, root, launcher, env;

beforeEach(() => {
	T = mkdtempSync(join(tmpdir(), "rh install "));
	H = join(T, "home");
	root = join(H, ".local/share/roundhouse");
	launcher = join(H, ".local/bin/roundhouse");
	env = { HOME: H, PATH: "/usr/bin:/bin" };
});
afterEach(() => { for (const p of [launcher, dirname(launcher)]) try { chmodSync(p, 0o755); } catch {} rmSync(T, { recursive: true, force: true }); });

// A signed release directory of version v for this platform, its tarball holding RELEASE.json, bin/roundhouse and a
// runtime/bun that prints v.
async function release(v) {
	const dir = join(T, `dist ${v}`), src = join(T, `src ${v}`, "roundhouse");
	mkdirSync(join(src, "bin"), { recursive: true });
	mkdirSync(join(src, "runtime"));
	writeFileSync(join(src, "RELEASE.json"), JSON.stringify({ version: v, platform: platformId(), bun: "1.0.0" }));
	writeFileSync(join(src, "bin/roundhouse"), "");
	writeFileSync(join(src, "runtime/bun"), `#!/bin/sh\necho ${v}\n`, { mode: 0o755 });
	mkdirSync(dir);
	const file = artifactName(v, platformId());
	expect((await runCommand(["tar", "-czf", join(dir, file), "-C", dirname(src), "roundhouse"])).code).toBe(0);
	const index = Buffer.from(JSON.stringify({ format: 1, version: v, artifacts: [{ platform: platformId(), file, sha256: sha256File(join(dir, file)), bun: "1.0.0" }] }));
	writeFileSync(join(dir, "release.json"), index);
	writeFileSync(join(dir, "release.json.sig"), sign(null, index, keys.privateKey).toString("base64"));
	return dir;
}

async function install(dir) {
	const out = [], err = [];
	const v = JSON.parse(readFileSync(join(dir, "release.json"), "utf8")).version;
	const run = (argv, opts) => (argv[0] === "tar" ? runCommand(argv, opts) : Promise.resolve({ code: 0, out: v, err: "" }));
	const code = await main({ argv: ["install", dir], cwd: T, env, run, trusted, stdout: (s) => out.push(s), stderr: (s) => err.push(s) });
	return { code, out: out.join("\n"), err: err.join("\n") };
}

const link = (p) => { try { return readlinkSync(p); } catch { return null; } };
// Everything a refused install must leave as it was: current, previous, the releases, and the launcher's path itself.
function snapshot(extra = []) {
	const at = (p) => { try { const s = lstatSync(p); return s.isSymbolicLink() ? `link:${readlinkSync(p)}` : s.isFile() ? `file:${s.mode}:${(() => { try { return readFileSync(p, "utf8"); } catch { return "(unreadable)"; } })()}` : "dir"; } catch { return "none"; } };
	return { current: link(join(root, "current")), previous: link(join(root, "previous")), releases: readdirSync(join(root, "releases")).sort(), launcher: at(launcher), extra: extra.map(at) };
}

describe("roundhouse install and the launcher's path", () => {
	test("writes the launcher, leaves it on a repeat install and rewrites an older one it wrote on an upgrade", async () => {
		const [a, b] = [await release("1.0.0"), await release("1.0.1")];
		expect(await install(a)).toMatchObject({ code: 0, err: "" });
		expect(readFileSync(launcher, "utf8")).toBe(launcherText(root, process.platform));
		const before = lstatSync(launcher).mtimeMs;
		expect(await install(a)).toMatchObject({ code: 0, out: expect.stringContaining("already installed") });
		expect(lstatSync(launcher).mtimeMs).toBe(before);
		writeFileSync(launcher, "#!/bin/sh\n# roundhouse's stable launcher (roundhouse install): an older text\nexec false\n");
		expect(await install(b)).toMatchObject({ code: 0, err: "" });
		expect(readFileSync(launcher, "utf8")).toBe(launcherText(root, process.platform));
		expect([link(join(root, "current")), link(join(root, "previous"))]).toEqual(["releases/1.0.1", "releases/1.0.0"]);
	});

	const cases = [
		["a dangling symlink", () => symlinkSync(join(T, "gone"), launcher), "which doesn't exist"],
		["a developer's symlink to a checkout", () => { mkdirSync(join(T, "checkout/bin"), { recursive: true }); writeFileSync(join(T, "checkout/bin/roundhouse"), "#!/usr/bin/env bun\n"); symlinkSync(join(T, "checkout/bin/roundhouse"), launcher); }, "is a symlink (to "],
		["a file roundhouse didn't write", () => writeFileSync(launcher, "#!/bin/sh\necho mine\n"), "didn't write"],
		["a folder", () => mkdirSync(launcher), "isn't a file"],
		...(process.getuid?.() === 0 ? [] : [["an unreadable file", () => { writeFileSync(launcher, "secret"); chmodSync(launcher, 0); }, "couldn't read"]]),
	];
	for (const [name, put, says] of cases) test(`refuses ${name} at the launcher's path, leaving it, its target, current and previous as they were`, async () => {
		const [a, b] = [await release("1.0.0"), await release("1.0.1")];
		expect((await install(a)).code).toBe(0);
		rmSync(launcher);
		put();
		const before = snapshot([join(T, "checkout/bin/roundhouse")]);
		const r = await install(b);
		expect(r.code).toBe(1);
		expect(r.err).toContain(says);
		expect(r.err).toContain("move it aside (or set XDG_BIN_HOME to another folder) and install again; nothing changed");
		expect(snapshot([join(T, "checkout/bin/roundhouse")])).toEqual(before);
		expect(before.releases).toEqual(["1.0.0"]);
		// Moved aside, the same install goes through.
		rmSync(launcher, { recursive: true, force: true });
		expect(await install(b)).toMatchObject({ code: 0, err: "" });
		expect(existsSync(join(root, "releases/1.0.1"))).toBe(true);
	});

	test("refuses a foreign launcher on a first install too, creating no release or current", async () => {
		mkdirSync(dirname(launcher), { recursive: true });
		writeFileSync(launcher, "mine");
		expect(await install(await release("1.0.0"))).toMatchObject({ code: 1, err: expect.stringContaining("didn't write") });
		expect([existsSync(join(root, "releases")), link(join(root, "current")), readFileSync(launcher, "utf8")]).toEqual([false, null, "mine"]);
	});
});

// What the launcher runs now, through the real launcher: the release current names, or its failure.
function launches() {
	const r = Bun.spawnSync(["/bin/sh", "-c", "exec \"$0\"", launcher], { env: { PATH: "/usr/bin:/bin" } });
	return r.exitCode === 0 ? r.stdout.toString().trim() : `exit ${r.exitCode}: ${r.stderr.toString().trim()}`;
}
const mode = (p) => lstatSync(p).mode & 0o777;
const pointers = () => [link(join(root, "current")), link(join(root, "previous"))];

describe("roundhouse install's activation: the launcher is in place before current switches", () => {
	const older = "#!/bin/sh\n# roundhouse's stable launcher (roundhouse install): an older text\nr=$(CDPATH= cd -P -- \"$(dirname \"$0\")/../share/roundhouse/current\" && pwd -P) && exec \"$r/runtime/bun\"\n";

	// Each failure is injected after the release is promoted, at one activation step; the retry with the obstacle gone
	// finishes the install.
	const steps = [
		...(process.getuid?.() === 0 ? [] : [["the launcher's write (its folder unwritable)", () => { writeFileSync(launcher, older, { mode: 0o755 }); chmodSync(dirname(launcher), 0o555); }, () => chmodSync(dirname(launcher), 0o755), "permission denied", [["releases/1.0.0", null], older]]]),
		["the previous switch", () => mkdirSync(join(root, ".previous.new")), () => rmSync(join(root, ".previous.new"), { recursive: true }), ".previous.new", [["releases/1.0.0", null], "new"]],
		["the current switch", () => mkdirSync(join(root, ".current.new")), () => rmSync(join(root, ".current.new"), { recursive: true }), ".current.new", [["releases/1.0.0", null], "new"]],
	];
	for (const [name, inject, clear, says, [left, text]] of steps) test(`a failure at ${name} leaves current on the old release, which the launcher still runs; a retry finishes`, async () => {
		const [a, b] = [await release("1.0.0"), await release("1.0.1")];
		expect((await install(a)).code).toBe(0);
		inject();
		const r = await install(b);
		expect(r.code).toBe(1);
		expect(r.err.toLowerCase()).toContain(says);
		expect(r.err).toContain("current unchanged");
		expect(pointers()).toEqual(left);
		expect(readFileSync(launcher, "utf8")).toBe(text === "new" ? launcherText(root, process.platform) : text);
		expect(mode(launcher)).toBe(0o755);
		expect(launches()).toBe("1.0.0");
		clear();
		expect(await install(b)).toMatchObject({ code: 0, err: "" });
		expect(pointers()).toEqual(["releases/1.0.1", "releases/1.0.0"]);
		expect(readFileSync(launcher, "utf8")).toBe(launcherText(root, process.platform));
		expect(launches()).toBe("1.0.1");
	});

	test("a launcher folder that is a file is refused before any change, and the first install then makes nothing", async () => {
		mkdirSync(join(H, ".local"), { recursive: true });
		writeFileSync(dirname(launcher), "a file where the launcher's folder goes");
		const r = await install(await release("1.0.0"));
		expect(r).toMatchObject({ code: 1, err: expect.stringContaining("nothing changed") });
		expect([existsSync(join(root, "releases")), link(join(root, "current"))]).toEqual([false, null]);
	});

	test("a retry repairs the launcher an install stopped between its write and its chmod left, and clears a dead write's temp file", async () => {
		const a = await release("1.0.0");
		expect((await install(a)).code).toBe(0);
		chmodSync(launcher, 0o644);
		const dead = `${launcher}.999999.abcdef.tmp`;
		writeFileSync(dead, "half");
		expect(launches()).toStartWith("exit 126");
		expect(await install(a)).toMatchObject({ code: 0, err: "" });
		expect([readFileSync(launcher, "utf8"), mode(launcher), existsSync(dead)]).toEqual([launcherText(root, process.platform), 0o755, false]);
		expect(launches()).toBe("1.0.0");
	});

	test("Windows: a root a .cmd launcher can't quote is refused before the root, a lock or a release is made", async () => {
		const winEnv = { LOCALAPPDATA: join(T, "100%"), PATH: "" }, calls = [], err = [];
		const code = await main({ argv: ["install", await release("1.0.0")], cwd: T, env: winEnv, platform: "win32", trusted, run: (argv) => { calls.push(argv); return Promise.resolve({ code: 0, out: "", err: "" }); }, stdout: () => {}, stderr: (s) => err.push(s) });
		expect(code).toBe(1);
		expect(err.join("\n")).toContain(`holds % or ", which a .cmd launcher can't quote; nothing changed`);
		expect([calls, existsSync(installRoot(winEnv, "win32")), readdirSync(T).filter((n) => n.includes("%"))]).toEqual([[], false, []]);
	});
});

// install gc on the same throwaway installations: ps is answered in-process (ps: its output, or null for a failed ps).
async function gc(ps = "") {
	const out = [], err = [];
	const run = (argv) => Promise.resolve(argv[0] === "ps" && ps !== null ? { code: 0, out: ps, err: "" } : { code: 1, out: "", err: "no" });
	const code = await main({ argv: ["install", "gc"], cwd: T, env, run, trusted, stdout: (s) => out.push(s), stderr: (s) => err.push(s) });
	return { code, out: out.join("\n"), err: err.join("\n") };
}
const prompts = () => join(H, ".omp/agent/prompts/roundhouse");
// The link the omp harness makes for release v's sessions: into the release's real path.
const ownPrompt = (v) => join(realpathSync(join(root, "releases", v)), "omp/prompts/roundhouse-next.md");
function promptLink(name, to) { mkdirSync(prompts(), { recursive: true }); symlinkSync(to, join(prompts(), name)); }
async function installAll(...vs) { for (const v of vs) expect(await install(await release(v))).toMatchObject({ code: 0, err: "" }); }

describe("roundhouse install gc", () => {
	test("removes owned unused releases and only their own prompt links, keeping current, previous, running ones and foreign links", async () => {
		await installAll("1.0.0", "1.0.1", "1.0.2", "1.0.3");
		promptLink("roundhouse-next@1.0.0.md", ownPrompt("1.0.0"));
		promptLink("roundhouse-next@1.0.2.md", ownPrompt("1.0.2"));
		promptLink("roundhouse-next@custom.md", join(T, "gone.md")); // dangling, someone's own
		promptLink("roundhouse-next@0.9.0.md", join(T, "elsewhere/releases/0.9.0/omp/prompts/roundhouse-next.md")); // dangling, no release of this root
		writeFileSync(join(prompts(), "notes.md"), "mine");
		const ps = `  4242 ${realpathSync(join(root, "releases"))}/1.0.1/runtime/bun ${realpathSync(join(root, "releases"))}/1.0.1/bin/roundhouse daemon\n`;
		expect(await gc(ps)).toEqual({ code: 0, err: "", out: ["removed 1.0.0", "kept 1.0.1 (running: pid 4242)", "kept 1.0.2 (previous)", "kept 1.0.3 (current)"].join("\n") });
		expect(readdirSync(join(root, "releases")).sort()).toEqual(["1.0.1", "1.0.2", "1.0.3"]);
		expect(readdirSync(prompts()).sort()).toEqual(["notes.md", "roundhouse-next@0.9.0.md", "roundhouse-next@1.0.2.md", "roundhouse-next@custom.md"]);
		// The running one goes once nothing runs it; its prompt link (none here) and the others stay as they were.
		expect((await gc("")).out).toBe(["removed 1.0.1", "kept 1.0.2 (previous)", "kept 1.0.3 (current)"].join("\n"));
		expect(readFileSync(join(prompts(), "notes.md"), "utf8")).toBe("mine");
	});

	test("keeps version-shaped folders, links and files install didn't write, with what they hold and links into them", async () => {
		await installAll("1.0.0", "1.0.1", "1.0.2");
		const rel = (v) => join(root, "releases", v);
		mkdirSync(rel("2.0.0"));
		writeFileSync(join(rel("2.0.0"), "sentinel"), "keep me");
		mkdirSync(rel("2.0.1"));
		writeFileSync(join(rel("2.0.1"), "RELEASE.json"), JSON.stringify({ version: "2.0.1", platform: platformId(), bun: "1.0.0" })); // no digest: not promoted by install
		mkdirSync(join(T, "elsewhere"));
		writeFileSync(join(T, "elsewhere/sentinel"), "keep me too");
		symlinkSync(join(T, "elsewhere"), rel("2.0.2"));
		writeFileSync(rel("2.0.3"), "a file");
		promptLink("roundhouse-next@2.0.0.md", ownPrompt("2.0.0"));
		// A failed ps leaves running releases unknown: nothing goes.
		expect(await gc(null)).toMatchObject({ code: 1, err: expect.stringContaining("ps failed") });
		expect(readdirSync(join(root, "releases")).sort()).toEqual(["1.0.0", "1.0.1", "1.0.2", "2.0.0", "2.0.1", "2.0.2", "2.0.3"]);
		const r = await gc();
		expect(r.code).toBe(0);
		expect(r.out.split("\n")).toEqual(["removed 1.0.0", "kept 1.0.1 (previous)", "kept 1.0.2 (current)",
			"kept 2.0.0 (no RELEASE.json install wrote for 2.0.0, not a release roundhouse install wrote)",
			"kept 2.0.1 (no RELEASE.json install wrote for 2.0.1, not a release roundhouse install wrote)",
			"kept 2.0.2 (a symlink, not a release roundhouse install wrote)", "kept 2.0.3 (not a folder, not a release roundhouse install wrote)"]);
		expect([readFileSync(join(rel("2.0.0"), "sentinel"), "utf8"), readFileSync(join(T, "elsewhere/sentinel"), "utf8"), readlinkSync(rel("2.0.2")), readFileSync(rel("2.0.3"), "utf8")]).toEqual(["keep me", "keep me too", join(T, "elsewhere"), "a file"]);
		expect(readlinkSync(join(prompts(), "roundhouse-next@2.0.0.md"))).toBe(ownPrompt("2.0.0"));
	});

	const broken = [
		["current", "a folder", (p) => mkdirSync(p), "isn't a symlink"],
		["current", "an absolute link", (p) => symlinkSync(join(root, "releases/1.0.2"), p), "not releases/<version>"],
		["current", "a link outside releases/", (p) => symlinkSync("releases/../x", p), "not releases/<version>"],
		["current", "a link to a release that isn't installed", (p) => symlinkSync("releases/9.9.9", p), "which isn't installed"],
		// A bare version resolves beside releases/, not into it: dangling, though releases/1.0.2 is there.
		["current", "a bare version link", (p) => symlinkSync("1.0.2", p), "not releases/<version>"],
		["previous", "a file", (p) => writeFileSync(p, "1.0.1"), "isn't a symlink"],
		["previous", "a dangling link elsewhere", (p) => symlinkSync(join(T, "gone"), p), "not releases/<version>"],
		["previous", "a bare version link", (p) => symlinkSync("1.0.1", p), "not releases/<version>"],
	];
	for (const [name, what, put, says] of broken) test(`refuses, removing nothing, while ${name} is ${what}; fixed, gc goes through`, async () => {
		await installAll("1.0.0", "1.0.1", "1.0.2");
		promptLink("roundhouse-next@1.0.0.md", ownPrompt("1.0.0"));
		const p = join(root, name);
		rmSync(p);
		put(p);
		const extra = [join(root, "current"), join(root, "previous"), join(prompts(), "roundhouse-next@1.0.0.md")];
		const before = snapshot(extra);
		const r = await gc();
		expect(r).toMatchObject({ code: 1, out: "" });
		expect(r.err).toContain(`roundhouse install gc: refused: ${p} `);
		expect(r.err).toContain(says);
		expect(r.err).toEndWith("nothing removed");
		expect(snapshot(extra)).toEqual(before);
		expect(before.releases).toEqual(["1.0.0", "1.0.1", "1.0.2"]);
		const status = [];
		expect(await main({ argv: ["install", "status"], cwd: T, env, run: () => Promise.resolve({ code: 0, out: "", err: "" }), stdout: (s) => status.push(s), stderr: () => {} })).toBe(0);
		expect(status.join("\n")).toContain(`problem: ${p} `);
		// install refuses on a current it can't read the same way, before changing anything: a new release, or a reinstall
		// of the release a bare link seems to name (which must not skip switching the dangling current).
		if (name === "current" && !what.includes("isn't installed")) {
			expect(await install(await release("1.0.3"))).toMatchObject({ code: 1, err: expect.stringContaining(`refused: ${p} `) });
			expect(await install(join(T, "dist 1.0.2"))).toMatchObject({ code: 1, err: expect.stringContaining(`refused: ${p} `) });
			expect(snapshot(extra)).toEqual(before);
		}
		if (what === "a bare version link" && name === "current") expect(launches()).toStartWith("exit ");
		// The documented recovery: point it at an installed release, and gc goes through.
		rmSync(p, { recursive: true, force: true });
		point(root, name, name === "current" ? "1.0.2" : "1.0.1", process.platform);
		expect(await gc()).toEqual({ code: 0, err: "", out: ["removed 1.0.0", "kept 1.0.1 (previous)", "kept 1.0.2 (current)"].join("\n") });
		expect(existsSync(join(prompts(), "roundhouse-next@1.0.0.md"))).toBe(false);
		expect(launches()).toBe("1.0.2");
	});

	test("pointer: none, a version, or an error for an unreadable or malformed pointer file (Windows)", () => {
		mkdirSync(root, { recursive: true });
		const file = join(root, "current.txt");
		expect(pointer(root, "current", "win32")).toBeNull();
		writeFileSync(file, "1.0.0\r\n");
		expect(pointer(root, "current", "win32")).toBe("1.0.0");
		writeFileSync(file, "..\\elsewhere");
		expect(pointer(root, "current", "win32")).toEqual({ error: expect.stringContaining("not releases/<version>") });
		if (process.getuid?.() !== 0) {
			writeFileSync(file, "1.0.0");
			chmodSync(file, 0);
			try { expect(pointer(root, "current", "win32")).toEqual({ error: expect.stringContaining("can't be read") }); } finally { chmodSync(file, 0o644); }
		}
	});
});

// gc and status as the CLI runs them, with no live process running any release.
async function cli(...argv) {
	const out = [], err = [];
	const code = await main({ argv: ["install", ...argv], cwd: T, env, run: () => Promise.resolve({ code: 0, out: "", err: "" }), trusted, stdout: (s) => out.push(s), stderr: (s) => err.push(s) });
	return { code, out: out.join("\n"), err: err.join("\n") };
}
const record = () => join(root, "activation.json");

describe("roundhouse install keeps the rollback release when an activation fails or is interrupted", () => {
	test("A, B, then C failing at the current switch: previous stays A, gc before the retry keeps it, the retry makes B previous", async () => {
		const [a, b, c] = [await release("1.0.0"), await release("1.0.1"), await release("1.0.2")];
		expect((await install(a)).code).toBe(0);
		expect((await install(b)).code).toBe(0);
		mkdirSync(join(root, ".current.new"));
		expect(await install(c)).toMatchObject({ code: 1, err: expect.stringContaining(".current.new") });
		expect([...pointers(), existsSync(record())]).toEqual(["releases/1.0.1", "releases/1.0.0", false]);
		expect(await cli("gc")).toMatchObject({ code: 0, out: "kept 1.0.0 (previous)\nkept 1.0.1 (current)\nremoved 1.0.2" });
		rmSync(join(root, ".current.new"), { recursive: true });
		expect((await install(c)).code).toBe(0);
		expect([...pointers(), existsSync(record())]).toEqual(["releases/1.0.2", "releases/1.0.1", false]);
		expect(launches()).toBe("1.0.2");
		expect((await cli("gc")).out).toBe("removed 1.0.0\nkept 1.0.1 (previous)\nkept 1.0.2 (current)");
	});

	// What a kill between the previous and current switches leaves: C promoted, its record, previous already on B.
	async function interrupted() {
		const [a, b, c] = [await release("1.0.0"), await release("1.0.1"), await release("1.0.2")];
		for (const d of [a, b, c]) expect((await install(d)).code).toBe(0);
		symlinkSync("releases/1.0.1", join(root, ".x")); renameSync(join(root, ".x"), join(root, "current"));
		symlinkSync("releases/1.0.1", join(root, ".x")); renameSync(join(root, ".x"), join(root, "previous"));
		writeFileSync(record(), JSON.stringify({ to: "1.0.2", previous: "1.0.0" }));
		return c;
	}

	test("an interrupted activation is reported by status and undone by gc before it decides, keeping A", async () => {
		await interrupted();
		expect((await cli("status")).out).toContain("activation: interrupted");
		expect(await cli("gc")).toMatchObject({ code: 0, out: "kept 1.0.0 (previous)\nkept 1.0.1 (current)\nremoved 1.0.2" });
		expect([...pointers(), existsSync(record())]).toEqual(["releases/1.0.1", "releases/1.0.0", false]);
	});

	test("an interrupted activation is undone by the retry, which then activates C over B", async () => {
		const c = await interrupted();
		expect((await install(c)).code).toBe(0);
		expect([...pointers(), existsSync(record())]).toEqual(["releases/1.0.2", "releases/1.0.1", false]);
	});

	test("a record left after current switched only goes: the activation finished", async () => {
		const [a, b] = [await release("1.0.0"), await release("1.0.1")];
		expect((await install(a)).code).toBe(0);
		expect((await install(b)).code).toBe(0);
		writeFileSync(record(), JSON.stringify({ to: "1.0.1", previous: null }));
		expect((await cli("gc")).code).toBe(0);
		expect([...pointers(), existsSync(record())]).toEqual(["releases/1.0.1", "releases/1.0.0", false]);
	});

	test("a record from a first upgrade (no previous before) takes previous away again", async () => {
		const [a, b] = [await release("1.0.0"), await release("1.0.1")];
		expect((await install(a)).code).toBe(0);
		expect((await install(b)).code).toBe(0);
		symlinkSync("releases/1.0.0", join(root, ".x")); renameSync(join(root, ".x"), join(root, "current"));
		writeFileSync(record(), JSON.stringify({ to: "1.0.1", previous: null }));
		expect((await cli("gc")).out).toBe("kept 1.0.0 (current)\nremoved 1.0.1");
		expect(pointers()).toEqual(["releases/1.0.0", null]);
	});

	test("a record that isn't one stops gc and install, removing and switching nothing", async () => {
		const [a, b] = [await release("1.0.0"), await release("1.0.1")];
		expect((await install(a)).code).toBe(0);
		writeFileSync(record(), "{\"to\":\"x\"}");
		const g = await cli("gc");
		expect([g.code, g.err]).toEqual([1, expect.stringContaining("isn't an activation record")]);
		expect((await install(b)).code).toBe(1);
		expect([...pointers(), readdirSync(join(root, "releases")), existsSync(record())]).toEqual(["releases/1.0.0", null, ["1.0.0"], true]);
	});
});
