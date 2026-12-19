// What a standalone release is, shared by `roundhouse release` (src/release/build.ts) and `roundhouse install`
// (src/release/install.ts): the signed index, the per-platform artifact names, where an installation lives and the
// stable launcher it writes. docs/standalone/distribution.md is the design.
//
// A release directory holds release.json (the index: { format, version, artifacts: [{ platform, file, sha256, bun }] }),
// release.json.sig (an Ed25519 signature over release.json's exact bytes, base64) and one tarball per platform. Nothing
// in the index is read until its signature verifies against a trusted key.
import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { isRecord } from "../runtime/files.ts";

export const INDEX = "release.json";
export const SIGNATURE = "release.json.sig";
export const FORMAT = 1;

// The public keys a release must be signed by (PEM, SPKI Ed25519), shipped with every release so an install is checked
// by the keys of the roundhouse already trusted. None yet: no release has been published, so an install today names
// its key explicitly (`roundhouse install --trust-key`).
export const TRUSTED_KEYS: string[] = [];

export interface Artifact { platform: string; file: string; sha256: string; bun: string }
export interface Index { format: number; version: string; artifacts: Artifact[] }

// A version as a release folder's name: no separators, no leading dot (staging folders start with one).
export const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+_-]*$/;

// The platform an artifact is for: Bun's names, as process.platform and process.arch give them.
export const platformId = (platform: NodeJS.Platform = process.platform, arch: string = process.arch) => `${platform}-${arch}`;
export const artifactName = (version: string, platform: string) => `roundhouse-${version}-${platform}.tar.gz`;
// The Bun a release runs on, inside it (runtime/), per OS.
export const runtimeBun = (platform: NodeJS.Platform) => (platform === "win32" ? "runtime/bun.exe" : "runtime/bun");

export const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
export const sha256File = (path: string) => { const h = createHash("sha256"); h.update(readFileSync(path)); return h.digest("hex"); };

// The index's bytes, verified: the parsed index when sig is a valid signature over bytes by one of keys, else why not.
export function verifiedIndex(bytes: Uint8Array, sig: string, keys: KeyObject[]): Index | { error: string } {
	if (!keys.length) return { error: "no trusted key: this roundhouse ships none yet, so name the release's public key with --trust-key" };
	let signature: Buffer;
	try { signature = Buffer.from(sig.trim(), "base64"); } catch { return { error: `${SIGNATURE} isn't base64` }; }
	if (!keys.some((k) => { try { return verify(null, bytes, k, signature); } catch { return false; } })) return { error: `${SIGNATURE} matches no trusted key` };
	let raw: unknown;
	try { raw = JSON.parse(Buffer.from(bytes).toString("utf8")); } catch { return { error: `${INDEX} isn't JSON` }; }
	const index = parseIndex(raw);
	return index ?? { error: `${INDEX} isn't a release index of format ${FORMAT}` };
}

export function parseIndex(raw: unknown): Index | null {
	if (!isRecord(raw) || raw.format !== FORMAT || typeof raw.version !== "string" || !VERSION.test(raw.version) || !Array.isArray(raw.artifacts)) return null;
	const artifacts: Artifact[] = [];
	for (const a of raw.artifacts) {
		if (!isRecord(a) || typeof a.platform !== "string" || typeof a.file !== "string" || typeof a.sha256 !== "string" || typeof a.bun !== "string") return null;
		if (a.file !== artifactName(raw.version, a.platform) || !/^[0-9a-f]{64}$/.test(a.sha256)) return null; // a file name is never a path
		artifacts.push({ platform: a.platform, file: a.file, sha256: a.sha256, bun: a.bun });
	}
	return { format: FORMAT, version: raw.version, artifacts };
}

export const publicKey = (pem: string): KeyObject => {
	const k = createPublicKey(pem);
	if (k.asymmetricKeyType !== "ed25519") throw new Error(`not an Ed25519 public key (${k.asymmetricKeyType})`);
	return k;
};

// Where an installation lives: releases/<version>/ (immutable), current and previous (symlinks; on Windows the pointer
// files current.txt and previous.txt, which, unlike a junction, a rename replaces atomically) and the install lock.
// macOS and Linux: $XDG_DATA_HOME when absolute, else ~/.local/share, then roundhouse. Windows: %LOCALAPPDATA%\roundhouse.
export const installRoot = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string => platform === "win32"
	? win32.join(env.LOCALAPPDATA || win32.join(env.USERPROFILE || homedir(), "AppData", "Local"), "roundhouse")
	: posix.join(env.XDG_DATA_HOME?.startsWith("/") ? env.XDG_DATA_HOME : posix.join(env.HOME || homedir(), ".local/share"), "roundhouse");

// Where the stable launcher goes: $XDG_BIN_HOME when absolute, else ~/.local/bin; on Windows the installation's bin\.
export const launcherPath = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform, root: string): string => platform === "win32"
	? win32.join(root, "bin", "roundhouse.cmd")
	: posix.join(env.XDG_BIN_HOME?.startsWith("/") ? env.XDG_BIN_HOME : posix.join(env.HOME || homedir(), ".local/bin"), "roundhouse");

const shQuote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

// Every launcher roundhouse install writes, of any version, carries this phrase: install replaces only a file holding it.
export const LAUNCHER_MARK = "roundhouse's stable launcher (roundhouse install)";

// The stable launcher: never rewritten by an update, it resolves current once, to its real path, and runs that
// release's bin/roundhouse on that release's own Bun, so one launch runs one release whatever switches meanwhile (and
// bin/roundhouse realpaths itself, so everything the process starts stays on it). It needs no Bun, mise or login shell
// on PATH. Windows reads the version from current.txt once. A root holding `%` or `"` can't be quoted in a .cmd: null.
export function launcherText(root: string, platform: NodeJS.Platform): string | null {
	if (platform === "win32") {
		if (/[%"]/.test(root)) return null;
		return ["@echo off", `rem ${LAUNCHER_MARK}: runs the release current.txt names, on its own Bun.`, "setlocal",
			`set "RH_ROOT=${root}"`, `set /p RH_V=<"%RH_ROOT%\\current.txt"`,
			`"%RH_ROOT%\\releases\\%RH_V%\\runtime\\bun.exe" "%RH_ROOT%\\releases\\%RH_V%\\bin\\roundhouse" %*`, "exit /b %ERRORLEVEL%", ""].join("\r\n");
	}
	const current = shQuote(posix.join(root, "current"));
	return `#!/bin/sh
# ${LAUNCHER_MARK}: runs the release current names, by its real path, on its own Bun.
r=$(CDPATH= cd -P -- ${current} 2>/dev/null && pwd -P) || { echo "roundhouse: no release is installed at "${current} >&2; exit 127; }
exec "$r/runtime/bun" "$r/bin/roundhouse" "$@"
`;
}
