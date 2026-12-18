// Where the per-user daemon keeps its files: <state home>/daemon/ (stateDir: $XDG_STATE_HOME/roundhouse, …), one daemon per
// user and state home. The folder is private (0700, the user's own); the socket (macOS, Linux) and daemon.json, which
// holds the endpoint and the connection token, live in it, so reaching either already needs the user's access.
// - daemon.lock: held by the running daemon for its whole life (the singleton: only the holder binds or removes the socket).
// - daemon.json: { pid, instance, release, protocol, endpoint, token, started }, written by the holder before it listens.
// - daemon.sock: the Unix socket. Windows has a named pipe instead, its name random per instance (in daemon.json), so
//   another user can't take the name first.
// - daemon.log (and daemon.log.1, the previous one): what the daemon did, redacted.
import { lstatSync, mkdirSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { isRecord, readJson } from "../runtime/files.ts";
import { stateDir } from "../runtime/platform.ts";

export interface DaemonPaths { dir: string; lock: string; info: string; log: string; socket: string }

export const daemonPaths = (env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): DaemonPaths => {
	const dir = join(stateDir(env, platform), "daemon");
	return { dir, lock: join(dir, "daemon.lock"), info: join(dir, "daemon.json"), log: join(dir, "daemon.log"), socket: join(dir, "daemon.sock") };
};

export const pipeName = (instance: string) => `\\\\.\\pipe\\roundhouse-${instance}`;

// sun_path's size less its NUL: 104 bytes on macOS and the BSDs, 108 on Linux.
export const socketMax = (platform: NodeJS.Platform) => (platform === "linux" ? 107 : 103);

export interface DaemonInfo { pid: number; instance: string; release: string; protocol: { min: number; max: number }; endpoint: string; token: string; started: string }

// daemon.json as written by a daemon, or null when it is missing or not one (a reader treats both as no daemon).
export function readInfo(file: string): DaemonInfo | null {
	let v: unknown;
	try { v = readJson(file); } catch { return null; }
	if (!isRecord(v) || !isRecord(v.protocol)) return null;
	const { pid, instance, release, endpoint, token, started } = v, { min, max } = v.protocol;
	return typeof pid === "number" && typeof instance === "string" && typeof release === "string" && typeof endpoint === "string" && typeof token === "string" && typeof started === "string" && typeof min === "number" && typeof max === "number"
		? { pid, instance, release, protocol: { min, max }, endpoint, token, started }
		: null;
}

// Why path isn't this user's own private entry (a directory or a socket, kind), or null when it is. On Windows, where
// there is no uid or mode, the folder's place under the user's own %LOCALAPPDATA% is what keeps it private.
export function privacyProblem(path: string, kind: "directory" | "socket", platform: NodeJS.Platform = process.platform, uid: number | undefined = process.getuid?.()): string | null {
	let s;
	try { s = lstatSync(path); } catch { return `${path} doesn't exist`; }
	if (s.isSymbolicLink()) return `${path} is a symlink`;
	if (kind === "directory" ? !s.isDirectory() : !s.isSocket()) return `${path} is not a ${kind}`;
	if (platform === "win32" || uid === undefined) return null;
	if (s.uid !== uid) return `${path} belongs to uid ${s.uid}, not ${uid}`;
	if (s.mode & 0o077) return `${path} is open to other users (mode ${(s.mode & 0o777).toString(8)})`;
	return null;
}

// Makes the daemon folder (0700) or checks the one there; one of the user's own with a wider mode is narrowed. Returns
// why it can't be used, or null.
export function ensurePrivateDir(dir: string, platform: NodeJS.Platform = process.platform): string | null {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	if (platform !== "win32") {
		const s = lstatSync(dir);
		if (!s.isSymbolicLink() && s.isDirectory() && s.uid === process.getuid?.() && s.mode & 0o077) chmodSync(dir, 0o700);
	}
	return privacyProblem(dir, "directory", platform);
}
