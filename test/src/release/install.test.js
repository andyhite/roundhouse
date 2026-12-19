// What `roundhouse install` (src/release/install.ts main) does with what is already at the launcher's path, and how its
// activation (launcher, then previous and current) fails and is retried, run in-process on signed throwaway releases in a
// temp HOME: the tarball is real and unpacked by the real tar; only the release's own --version smoke run is answered
// in-process. Each release's runtime/bun is a script printing its version, so the real launcher runs it.
// test/integration/release.test.js installs real built releases.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runCommand } from "../../../src/runtime/command.ts";
import { artifactName, installRoot, launcherText, platformId, sha256File } from "../../../src/release/release.ts";
import { main } from "../../../src/release/install.ts";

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
		["the current switch", () => mkdirSync(join(root, ".current.new")), () => rmSync(join(root, ".current.new"), { recursive: true }), ".current.new", [["releases/1.0.0", "releases/1.0.0"], "new"]],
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
