// What a standalone release decides without running one (src/release/release.ts, src/release/install.ts): which signed
// indexes are trusted, where an installation and its launcher live per OS, the launcher's text, and the current/previous
// switch (symlinks; pointer files on Windows). test/integration/release.test.js runs real releases.
import { describe, expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readFileSync, readlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { artifactName, installRoot, launcherPath, launcherText, verifiedIndex } from "../../../src/release/release.ts";
import { point, pointer } from "../../../src/release/install.ts";

const pair = () => generateKeyPairSync("ed25519");
const sha = "a".repeat(64);
const indexBytes = (over = {}) => Buffer.from(JSON.stringify({ format: 1, version: "1.2.3", artifacts: [{ platform: "darwin-arm64", file: artifactName("1.2.3", "darwin-arm64"), sha256: sha, bun: "1.4.5" }], ...over }));

describe("the signed index", () => {
	const k = pair(), other = pair(), bytes = indexBytes(), sig = sign(null, bytes, k.privateKey).toString("base64");
	test("verifies against any trusted key and is read only then", () => {
		expect(verifiedIndex(bytes, sig, [other.publicKey, k.publicKey])).toEqual({ format: 1, version: "1.2.3", artifacts: [{ platform: "darwin-arm64", file: "roundhouse-1.2.3-darwin-arm64.tar.gz", sha256: sha, bun: "1.4.5" }] });
	});
	test("is refused with no trusted key, another key's signature, or one changed byte", () => {
		expect(verifiedIndex(bytes, sig, []).error).toContain("--trust-key");
		expect(verifiedIndex(bytes, sig, [other.publicKey]).error).toContain("matches no trusted key");
		const tampered = Buffer.from(bytes.toString().replace(sha, "b".repeat(64)));
		expect(verifiedIndex(tampered, sig, [k.publicKey]).error).toContain("matches no trusted key");
	});
	test("is refused when signed but not a usable index: a path for a file name, a bad digest or version", () => {
		for (const bad of [{ artifacts: [{ platform: "darwin-arm64", file: "../evil.tar.gz", sha256: sha, bun: "1" }] }, { artifacts: [{ platform: "darwin-arm64", file: artifactName("1.2.3", "darwin-arm64"), sha256: "x", bun: "1" }] }, { version: "../1" }, { format: 2 }]) {
			const b = indexBytes(bad);
			expect(verifiedIndex(b, sign(null, b, k.privateKey).toString("base64"), [k.publicKey]).error).toContain("isn't a release index");
		}
	});
});

describe("where an installation lives", () => {
	test("XDG on macOS and Linux, %LOCALAPPDATA% on Windows; relative XDG values are ignored", () => {
		expect(installRoot({ HOME: "/h" }, "darwin")).toBe("/h/.local/share/roundhouse");
		expect(installRoot({ HOME: "/h", XDG_DATA_HOME: "/d d" }, "linux")).toBe("/d d/roundhouse");
		expect(installRoot({ HOME: "/h", XDG_DATA_HOME: "rel" }, "linux")).toBe("/h/.local/share/roundhouse");
		expect(installRoot({ LOCALAPPDATA: "C:\\Users\\A B\\AppData\\Local" }, "win32")).toBe("C:\\Users\\A B\\AppData\\Local\\roundhouse");
		expect(launcherPath({ HOME: "/h" }, "darwin", "/r")).toBe("/h/.local/bin/roundhouse");
		expect(launcherPath({ HOME: "/h", XDG_BIN_HOME: "/b" }, "linux", "/r")).toBe("/b/roundhouse");
		expect(launcherPath({}, "win32", "C:\\R")).toBe("C:\\R\\bin\\roundhouse.cmd");
	});
});

describe("the stable launcher", () => {
	test("sh: resolves current once, by its real path, quoting a root with spaces and quotes", () => {
		const text = launcherText("/a b/it's", "darwin");
		expect(text).toContain(`cd -P -- '/a b/it'\\''s/current'`);
		expect(text).toContain(`exec "$r/runtime/bun" "$r/bin/roundhouse" "$@"`);
	});
	test("Windows: a .cmd reading current.txt once and running that release's own bun.exe; a root it can't quote is refused", () => {
		const text = launcherText("C:\\Users\\A B\\AppData\\Local\\roundhouse", "win32");
		expect(text.split("\r\n")).toEqual(["@echo off", expect.stringContaining("rem "), "setlocal", `set "RH_ROOT=C:\\Users\\A B\\AppData\\Local\\roundhouse"`, `set /p RH_V=<"%RH_ROOT%\\current.txt"`,
			`"%RH_ROOT%\\releases\\%RH_V%\\runtime\\bun.exe" "%RH_ROOT%\\releases\\%RH_V%\\bin\\roundhouse" %*`, "exit /b %ERRORLEVEL%", ""]);
		expect(launcherText("C:\\100%", "win32")).toBeNull();
	});
});

describe("the switch", () => {
	for (const platform of ["darwin", "win32"]) test(`${platform}: current and previous name releases, replaced whole (${platform === "win32" ? "pointer files" : "relative symlinks"})`, () => {
		const root = mkdtempSync(join(tmpdir(), "roundhouse-switch "));
		try {
			expect(pointer(root, "current", platform)).toBeNull();
			point(root, "current", "1.0.0", platform);
			point(root, "previous", "1.0.0", platform);
			point(root, "current", "1.1.0", platform);
			expect([pointer(root, "current", platform), pointer(root, "previous", platform)]).toEqual(["1.1.0", "1.0.0"]);
			if (platform === "win32") expect(readFileSync(join(root, "current.txt"), "utf8")).toBe("1.1.0");
			else expect(readlinkSync(join(root, "current"))).toBe("releases/1.1.0");
		} finally { rmSync(root, { recursive: true, force: true }); }
	});
});
