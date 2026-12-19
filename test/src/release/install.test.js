// What `roundhouse install` (src/release/install.ts main) does with what is already at the launcher's path, run in-process
// on signed throwaway releases in a temp HOME: the tarball is real and unpacked by the real tar; only the release's own
// --version smoke run is answered in-process. test/integration/release.test.js installs real built releases.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runCommand } from "../../../src/runtime/command.ts";
import { artifactName, launcherText, platformId, sha256File } from "../../../src/release/release.ts";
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
afterEach(() => { try { chmodSync(launcher, 0o644); } catch {} rmSync(T, { recursive: true, force: true }); });

// A signed release directory of version v for this platform, its tarball holding only RELEASE.json and bin/roundhouse.
async function release(v) {
	const dir = join(T, `dist ${v}`), src = join(T, `src ${v}`, "roundhouse");
	mkdirSync(join(src, "bin"), { recursive: true });
	writeFileSync(join(src, "RELEASE.json"), JSON.stringify({ version: v, platform: platformId(), bun: "1.0.0" }));
	writeFileSync(join(src, "bin/roundhouse"), "");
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
