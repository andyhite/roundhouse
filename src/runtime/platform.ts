// What the machine offers: the tools on PATH and their floors, the OS-dependent features (locks, shell, screen lock,
// keeping awake), paths compared per OS and the per-OS state and config homes.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, posix, resolve, win32 } from "node:path";
import type { CommandResult, CommandOptions, RunCommand } from "./command.ts";

// Bun.which's call shape, so tests can pass a fake PATH.
export type Which = (command: string) => string | null;

// One row of doctor's report: an area's status with the text to print, what to do next, and the structured data (--json).
export interface Finding { area: string; status: "ok" | "fail" | "unknown" | "note"; text: string; next: string | null; data: Record<string, unknown> }

// The OS-dependent features (platformFeatures); tool and path are null where none implements it.
export interface PlatformFeature { feature: string; required: boolean; state: "on" | "off" | "unavailable"; tool: string | null; path: string | null; why: string | null; next: string | null }
export interface PlatformFeatures { locks: PlatformFeature; keepAwake: PlatformFeature; screenLock: PlatformFeature; shell?: PlatformFeature }

// What the loop runs besides bun, and the lock tool: roundhouse merge (src/publish/merge.ts), verify, init and the loop's startup
// take their locks with lockf (BSD; macOS ships it) where it is on PATH, else flock (util-linux). Windows has neither:
// there the lock is a byte-range lock held by powershell, which Windows ships (fileLock (src/runtime/file-lock.ts)). MIN_BUN is
// the README's floor: older Bun has a subprocess-wait bug (oven-sh/bun#34069). Tern isn't one of them: only the Tern host and
// the Roundhouse block need it (OPTIONAL_TOOLS), so a machine without it sets up and runs loops headless.
export const TOOLS = ["git", "kata", "omp"];
export const OPTIONAL_TOOLS = ["tern"];

export const LOCK_TOOLS = ["lockf", "flock"];

export const NO_LOCK_TOOL = "neither lockf nor flock is on PATH: the loop needs one";

export const LOCK_TOOL_NEXT = "Install flock (util-linux) or lockf, or put one on PATH.";

export const NO_POWERSHELL = "powershell isn't on PATH: the loop's locks on Windows need it";

export const POWERSHELL_NEXT = "Put Windows PowerShell's folder (%SystemRoot%\\System32\\WindowsPowerShell\\v1.0) on PATH.";

export const WINDOWS_LOCK = "a byte-range lock (LockFileEx) held by powershell";

// The lock tool in use on platform: the first of LOCK_TOOLS which finds (powershell on Windows), else null.
export const lockTool = (which: Which = Bun.which, platform: NodeJS.Platform = process.platform): string | null => (platform === "win32" ? ["powershell"] : LOCK_TOOLS).find((n) => which(n)) ?? null;

// Why there is no lock tool on platform, and the next step: [why, next].
export const noLockTool = (platform: NodeJS.Platform = process.platform): [string, string] => (platform === "win32" ? [NO_POWERSHELL, POWERSHELL_NEXT] : [NO_LOCK_TOOL, LOCK_TOOL_NEXT]);

export const MIN_BUN = "1.4.3";

// What's wrong with a Bun this old (doctor, init and the loop's start say it the same way), or null: { text, next }.
export const bunProblem = ({ version, path }: { version: string; path: string }): { text: string; next: string } | null => Bun.semver.order(version, MIN_BUN) < 0
	? { text: `bun ${version} at ${path} is older than ${MIN_BUN}, the oldest roundhouse runs on (older releases have a subprocess-wait bug).`, next: `Upgrade Bun to ${MIN_BUN} or newer (bun upgrade).` }
	: null;

// The oldest Tern the plugin runs on: the SDK its Luau cases pin (test/tern/run.js's SNAPSHOT_NAME), which named UI
// entries ([ui.<name>]) and the block's tab labels need. It binds only actual Tern use: the daemon refuses to start a loop on
// the Tern host below it (ternReady), and doctor and init name it. Tern itself never compares versions.
export const MIN_TERN = "0.9.55";

type TernAnswer = Pick<CommandResult, "code" | "out" | "err">;

// The version `tern --version`'s answer r ("tern 0.9.55 (201d3ca)") names, or null.
const ternVersionOf = (r: TernAnswer): string | null => (r.code === 0 ? /^tern (\d+\.\d+\.\d+)\b/.exec(r.out.trim())?.[1] ?? null : null);

// What's wrong with the tern at path when its answer r names a version older than MIN_TERN, or null: { text, next }.
const ternOlder = (r: TernAnswer, path: string): { text: string; next: string } | null => {
	const version = ternVersionOf(r);
	return version && Bun.semver.order(version, MIN_TERN) < 0
		? { text: `tern ${version} at ${path} is older than ${MIN_TERN}, the oldest the Tern host and the Roundhouse block run on: the block's pages draw wrong or don't load.`, next: `Update Tern to ${MIN_TERN} or newer, then reopen the Roundhouse block.` }
		: null;
};

// The tern finding from `tern --version`'s answer r for the tern at path. Tern is optional, so none of it fails doctor: ok,
// a note when older than MIN_TERN (with the update step; the Tern host refuses to start there, ternReady), unknown when it
// names no version.
export function ternFinding(r: TernAnswer, path: string): Finding {
	const version = ternVersionOf(r);
	const data = { name: "tern", path, version };
	if (!version) return { area: "tools", status: "unknown", text: `tern at ${path} didn't say its version (tern --version: ${(r.err || r.out).trim() || `exit ${r.code}`}); the Tern host and the Roundhouse block need Tern ${MIN_TERN} or newer.`, next: null, data };
	const old = ternOlder(r, path);
	if (old) return { area: "tools", status: "note", ...old, data };
	return { area: "tools", status: "ok", text: `tern ${version} at ${path}`, next: null, data };
}

// Why the Tern host can't run a loop here, or null: tern isn't on PATH (which) or its version is below MIN_TERN. A version it
// doesn't name isn't refused (doctor says unknown); run is asked only when tern is on PATH, and never reaches its daemon.
export async function ternReady(run: RunCommand, which: Which, env: CommandOptions["env"]): Promise<string | null> {
	const at = which("tern");
	if (!at) return "tern isn't on the daemon's PATH";
	const r = await run(["tern", "--version"], { env, timeout: 10_000 });
	return ternOlder(r, at)?.text ?? null;
}

// The tools findings doctor reports and init turns into steps: bun's version, then each tool on PATH, then tern, which is
// optional: absent or older than MIN_TERN it is a note, never a failure; on PATH, with its version when its `tern --version`
// answer is given (tern: that answer, or null). `tern --version` prints the build's version without reaching a daemon; omp's
// isn't asked, since running omp could start a session.
export function toolFindings({ version, path }: { version: string; path: string }, which: Which = Bun.which, tern: TernAnswer | null = null): Finding[] {
	const old = bunProblem({ version, path });
	const out: Finding[] = [old
		? { area: "tools", status: "fail", ...old, data: { name: "bun", path, version } }
		: { area: "tools", status: "ok", text: `bun ${version} at ${path}`, next: null, data: { name: "bun", path, version } }];
	for (const name of TOOLS) {
		const at = which(name);
		out.push(at
			? { area: "tools", status: "ok", text: `${name} at ${at}`, next: null, data: { name, path: at, version: null } }
			: { area: "tools", status: "fail", text: `${name} isn't on PATH: the loop needs it.`, next: `Install ${name}, or put it on PATH.`, data: { name, path: null, version: null } });
	}
	const at = which("tern");
	out.push(!at ? { area: "tools", status: "note", text: `tern isn't on PATH: optional. Loops run on the headless host without it (roundhouse start, run); the Tern host and the Roundhouse block need Tern ${MIN_TERN} or newer.`, next: null, data: { name: "tern", path: null, version: null } }
		: tern ? ternFinding(tern, at) : { area: "tools", status: "ok", text: `tern at ${at}`, next: null, data: { name: "tern", path: at, version: null } });
	return out;
}

// `tern --version` through run, only when tern is on PATH (which), for toolFindings: its answer, or null. Never a probe of
// a missing Tern, and never of its daemon.
export const ternVersion = (run: RunCommand, which: Which, env: CommandOptions["env"]): Promise<CommandResult> | null => (which("tern") ? run(["tern", "--version"], { env, timeout: 10_000 }) : null);

// The OS-dependent features, for a platform (process.platform's names, passed in so tests cover every OS) and a PATH
// (which): each { feature, required, state, tool, path, why, next }. state is "on" (its tool found, at path), "off" (its
// tool isn't on PATH: why) or "unavailable" (nothing implements it on this OS: why). Locks are required (lockTool);
// keep-awake's inhibitor is caffeinate on macOS and systemd-inhibit on Linux (none on Windows); screen-lock detection
// (ioreg on macOS, loginctl on Linux, for holdWhenLocked and the locked-screen alert; none on Windows); on Windows only, shell: the sh
// check, precheck and notify run with (findShell), required. doctor reports them (platformFindings) and the loop's startup acts on them.
const OS_NAMES: Record<string, string> = { darwin: "macOS", linux: "Linux", win32: "Windows" };

// Path text compared the way platform's file system names it: on Windows either separator and any case (C:\x and c:/x
// are one folder). samePath: one path; pathWithin: path is dir itself or inside it.
const pathKey = (p: string, platform: NodeJS.Platform) => (platform === "win32" ? p.replaceAll("\\", "/").toLowerCase() : p).replace(/\/+$/, "");

export const samePath = (a: unknown, b: unknown, platform: NodeJS.Platform = process.platform): boolean => typeof a === "string" && typeof b === "string" && pathKey(a, platform) === pathKey(b, platform);

export function pathWithin(path: unknown, dir: unknown, platform: NodeJS.Platform = process.platform): boolean {
	if (typeof path !== "string" || typeof dir !== "string") return false;
	const p = pathKey(path, platform), d = pathKey(dir, platform);
	return p === d || p.startsWith(`${d}/`);
}

// The user config's and machine-scope state's folders (each ending in roundhouse). macOS and Linux: $XDG_CONFIG_HOME when
// it is an absolute path, else ~/.config; $XDG_STATE_HOME, else ~/.local/state. Windows: an XDG_* value that is an
// absolute Windows path (C:\…, \\server\…), else %APPDATA% and %LOCALAPPDATA%.
const winAbsolute = (p: string | undefined): p is string => /^([a-zA-Z]:[\\/]|[\\/]{2}[^\\/])/.test(p ?? "");

const winProfile = (env: NodeJS.ProcessEnv, sub: string) => win32.join(env.USERPROFILE || env.HOME || homedir(), "AppData", sub);

export const userConfigDir = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string => platform === "win32"
	? win32.join(winAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : env.APPDATA || winProfile(env, "Roaming"), "roundhouse")
	: posix.join(env.XDG_CONFIG_HOME?.startsWith("/") ? env.XDG_CONFIG_HOME : posix.join(env.HOME || homedir(), ".config"), "roundhouse");

export const stateDir = (env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string => platform === "win32"
	? win32.join(winAbsolute(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME : env.LOCALAPPDATA || winProfile(env, "Local"), "roundhouse")
	: posix.join(env.XDG_STATE_HOME || posix.join(env.HOME || homedir(), ".local/state"), "roundhouse");

export const pathsOf = (platform: NodeJS.Platform) => (platform === "win32" ? win32 : posix);

// The sh that runs check, precheck and notify (`sh -c`, on every OS): { path, git }. On macOS and Linux, PATH's sh, as
// spawn finds it ("sh"). On Windows, PATH's sh, else the one in the Git for Windows install PATH's git belongs to (git
// at <Git>\cmd, <Git>\bin or <Git>\mingw64\bin; sh at <Git>\usr\bin or <Git>\bin), git true then; path null when neither.
export function findShell(platform: NodeJS.Platform, which: Which = Bun.which): { path: string | null; git: boolean } {
	if (platform !== "win32") return { path: "sh", git: false };
	const onPath = which("sh");
	if (onPath) return { path: onPath, git: false };
	const git = which("git");
	for (let dir: string | null = git ? dirname(dirname(git)) : null, n = 0; dir && n < 2; dir = dirname(dir), n++)
		for (const sh of [join(dir, "usr", "bin", "sh.exe"), join(dir, "bin", "sh.exe")]) if (existsSync(sh)) return { path: sh, git: true };
	return { path: null, git: false };
}

export const NO_SHELL = "sh isn't on PATH, nor in the Git for Windows install of PATH's git: check, precheck and notify run with sh -c";

export const SHELL_NEXT = "Install Git for Windows (https://gitforwindows.org), which ships sh, or put an sh on PATH.";

export function platformFeatures({ platform = process.platform, which = Bun.which, env = process.env }: { platform?: NodeJS.Platform; which?: Which; env?: NodeJS.ProcessEnv } = {}): PlatformFeatures {
	// tools: the tool implementing the feature on each OS that has one.
	const byOs = (feature: string, tools: Partial<Record<NodeJS.Platform, string>>, effect: string): PlatformFeature => {
		const tool = tools[platform] ?? Object.values(tools)[0] ?? "";
		const path = tools[platform] ? which(tool) ?? null : null;
		const state = !tools[platform] ? "unavailable" : path ? "on" : "off";
		const why = state === "unavailable" ? `nothing implements it on ${OS_NAMES[platform] ?? platform}` : state === "off" ? `${tool} isn't on PATH` : null;
		return { feature, required: false, state, tool, path, why: why && `${why}; ${effect}`, next: null };
	};
	const lock = lockTool(which, platform), [noLock, lockNext] = noLockTool(platform);
	const lockName = platform === "win32" ? WINDOWS_LOCK : lock ?? LOCK_TOOLS.join(" or ");
	return {
		locks: { feature: "locks", required: true, state: lock ? "on" : "off", tool: lockName, path: lock ? which(lock) : null, why: lock ? null : noLock, next: lock ? null : lockNext },
		keepAwake: byOs("keep-awake", { darwin: "caffeinate", linux: "systemd-inhibit" }, "the machine may sleep while sessions run"),
		screenLock: screenLockFeature(platform, which, env, byOs),
		...(platform === "win32" && { shell: shellFeature(which) }), // macOS and Linux always have one
	};
}

// Windows' sh (findShell), required: without it no check runs.
function shellFeature(which: Which): PlatformFeature {
	const { path, git } = findShell("win32", which);
	return { feature: "shell", required: true, state: path ? "on" : "off", tool: git ? "Git for Windows' sh" : "sh", path, why: path ? null : NO_SHELL, next: path ? null : SHELL_NEXT };
}

// Screen-lock detection: ioreg on macOS; on Linux loginctl, reading systemd-logind's LockedHint for the loop's login
// session (XDG_SESSION_ID), so a machine or service with no login session has none (an ssh session has one, which
// lockState below refuses); unavailable on Windows.
function screenLockFeature(platform: NodeJS.Platform, which: Which, env: NodeJS.ProcessEnv, byOs: (feature: string, tools: Partial<Record<NodeJS.Platform, string>>, effect: string) => PlatformFeature): PlatformFeature {
	const effect = "holdWhenLocked can't be on and a locked screen isn't alerted";
	if (platform !== "linux") return byOs("screen-lock detection", { darwin: "ioreg" }, effect);
	const path = which("loginctl") ?? null, f = { feature: "screen-lock detection", required: false, tool: "loginctl", next: null };
	if (!path) return { ...f, state: "off", path, why: `loginctl isn't on PATH; ${effect}` };
	if (!env.XDG_SESSION_ID) return { ...f, state: "unavailable", path, why: `this loop has no login session (XDG_SESSION_ID isn't set: a headless machine or a service); ${effect}` };
	return { ...f, state: "on", path, why: null };
}

// The command that reads the lock state where screenLock is on, and what its result says: "locked", "unlocked" or
// null (unknown: it failed, or said nothing usable, or on Linux the session is a remote one, whose hint never changes).
// A probe that can't be read is never "unlocked".
export const lockProbe = (platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] => platform === "linux"
	? ["loginctl", "show-session", env.XDG_SESSION_ID ?? "", "-p", "LockedHint", "-p", "Remote"]
	: ["ioreg", "-n", "Root", "-d1"];

export function lockState(platform: NodeJS.Platform, { code, out }: Pick<CommandResult, "code" | "out">): "locked" | "unlocked" | null {
	if (code !== 0) return null;
	// ioreg names the console users' sessions under IOConsoleUsers; output without it (empty too) says nothing usable
	if (platform !== "linux") return !out.includes("IOConsoleUsers") ? null : /"CGSSessionScreenIsLocked"=Yes/.test(out) ? "locked" : "unlocked";
	if (/^Remote=yes$/m.test(out)) return null;
	const hint = /^LockedHint=(yes|no)$/m.exec(out)?.[1];
	return hint ? (hint === "yes" ? "locked" : "unlocked") : null;
}

// Where the loop's spawn of the lock command finds it: a name with no path separator on PATH (onPath; path null when it
// isn't there), any other path from the repo root. Windows' process search tries the working directory (the repo root) first.
export function lockLocation(lock: string, root: string, which: Which, platform: NodeJS.Platform = process.platform): { onPath: boolean; path: string | null } {
	if (/[\\/]/.test(lock)) return { onPath: false, path: resolve(root, lock) };
	if (platform === "win32" && existsSync(join(root, lock))) return { onPath: false, path: join(root, lock) };
	return { onPath: true, path: which(lock) ?? null };
}

// One line saying a feature's state: what doctor's finding and the loop's startup note print.
export const featureLine = (f: PlatformFeature): string => f.state === "on" ? (f.tool ? `${f.feature} on: ${f.tool} at ${f.path}` : `${f.feature}: ${f.path}`)
	: f.required ? `${f.why}.` : `${f.feature} ${f.state}: ${f.why}.`;

// keepAwake's levels, least first; the loop's inhibitor for one (null for "off"), holding while the loop's pid lives.
// caffeinate waits on the pid itself. systemd-inhibit holds while its command runs, here a shell that polls the pid
// each second, so it ends within a second or so of the loop however the loop ends; it can't keep a display on, so
// display and system inhibit idle and sleep alike.
export const KEEP_AWAKE: string[] = ["off", "idle", "display", "system"];

export function inhibitorCommand(level: string, tool: string | null, pid: number | string): string[] | null {
	if (level === "off") return null;
	if (tool === "caffeinate") return ["caffeinate", ({ idle: "-i", display: "-di", system: "-dims" } as Record<string, string>)[level] ?? "", "-w", String(pid)];
	return ["systemd-inhibit", `--what=${level === "idle" ? "idle" : "idle:sleep"}`, "--who=roundhouse", "--why=a roundhouse loop is running", "--mode=block",
		"sh", "-c", `while kill -0 ${pid} 2>/dev/null; do sleep 1; done`];
}

// doctor's platform area: one finding per feature; a required one that isn't on fails, an optional one is a note.
// level: keepAwake in effect (null when the config can't be read), which the keep-awake finding states with its inhibitor.
export const platformFindings = (features: PlatformFeatures, level: string | null = null): Finding[] => Object.values(features).map((f) => {
	const keep = f === features.keepAwake && level ? level : null, off = keep === "off";
	const inhibitor = keep && f.state === "on" ? inhibitorCommand(keep, f.tool, "<loop pid>")?.join(" ") ?? null : null;
	const text = off ? `keep-awake: keepAwake is "off": the loop starts no inhibitor and sessions keep nothing awake.`
		: inhibitor ? `keep-awake "${level}" on: ${inhibitor} (${f.tool} at ${f.path})`
		: featureLine(keep ? { ...f, feature: `keep-awake "${level}"` } : f);
	return {
		area: "platform", status: f.state === "on" || off ? "ok" : f.required ? "fail" : "note", text, next: f.state === "on" ? null : f.next,
		data: { feature: f.feature, state: f.state, tool: f.tool, path: f.path, why: f.why, ...(keep ? { level, inhibitor } : {}) },
	};
});

// A path as the block shows it: under HOME, with ~ for HOME. Actions (open, copy) keep the real path.
export function homePath(p: string, home: string = process.env.HOME || homedir()): string {
	return home && (p === home || p?.startsWith(`${home}/`)) ? `~${p.slice(home.length)}` : p;
}

// A message as the block shows it: each path under HOME in it with ~, only where a path starts (not /mnt/Users/me/x).
export const homeText = <T>(s: T, home: string = process.env.HOME || homedir()): T | string => (home && typeof s === "string"
	? s.replaceAll(`${home}/`, (m: string, i: number) => (i === 0 || !/[\w.~/@+-]/.test(s[i - 1] ?? "") ? "~/" : m)) : s);
