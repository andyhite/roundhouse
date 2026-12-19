// roundhouse install <release dir> [--trust-key <public key>]... | install status [--json] | install gc
// The standalone installation (docs/standalone/distribution.md): immutable releases under installRoot, current and
// previous switched by rename, and one stable launcher that needs neither the checkout, Tern nor a Bun on PATH.
//   install <dir>  verify release.json's signature against the trusted keys (src/release/release.ts TRUSTED_KEYS, and
//                  each --trust-key you name) before reading it, then this platform's tarball against the digest it
//                  lists; unpack it into releases/.staging.<pid>, smoke-test the release's own Bun and --version with no
//                  PATH of yours, promote it to releases/<version> (immutable: the same version with other contents is
//                  refused), write the launcher (executable once in place), then point previous at the old current and
//                  current at it, under an activation record (ACTIVATION) that a failure or kill between the two leaves
//                  undone (recover): previous never names the old current while current still does. Any refusal or
//                  failure leaves current and previous as they were. The launcher is checked first (launcherPlan): install refuses, changing
//                  nothing, rather than replace a link, a folder or a file it didn't write; so it does when current is
//                  there but isn't a pointer to releases/<version> (pointer). Exit 75 while another install or gc holds
//                  the installation's lock.
//   status         the running release (this process's) beside the installed ones, and which releases live processes
//                  run (their command lines name a release's real path); read-only.
//   gc             remove every release install wrote (owned) that is neither current, previous nor run by a live
//                  process, and only its own pinned session prompt link. Refuses, removing nothing, while current or
//                  previous is there but isn't a pointer. Keeps anything else under releases/ and prompts/roundhouse/.
//                  Not on Windows.
// install and gc first undo an activation a kill interrupted (recover), under the lock, before anything else.
// main(deps) returns the exit code, printing through stdout/stderr.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, type Stats } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { KeyObject } from "node:crypto";
import { runCommand, type RunCommand } from "../runtime/command.ts";
import { atomicWrite, errCode } from "../runtime/files.ts";
import { fileLock } from "../runtime/file-lock.ts";
import { pidAlive } from "../runtime/process.ts";
import { PROMPTS, RELEASE_FILE, SESSION_PROMPT, TOOL, releaseOf, toolVersion } from "../runtime/tool-root.ts";
import { ompAgentDir } from "../integrations/omp.ts";
import { messageOf, type CliDeps } from "../projects/setup.ts";
import { INDEX, LAUNCHER_MARK, SIGNATURE, TRUSTED_KEYS, VERSION, installRoot, launcherPath, launcherText, platformId, publicKey, runtimeBun, sha256File, verifiedIndex } from "./release.ts";

const USAGE = "usage: roundhouse install <release dir> [--trust-key <public key file>]... | install status [--json] | install gc";

export interface InstallDeps extends CliDeps { tool?: string; arch?: string; pid?: number; trusted?: string[] }

export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, stdout = console.log, stderr = console.error, platform = process.platform, tool = TOOL, arch = process.arch, pid = process.pid, trusted = TRUSTED_KEYS }: InstallDeps): Promise<number> {
	const sub = argv[1];
	if (sub === undefined || sub === "--help" || sub === "-h") { (sub ? stdout : stderr)(USAGE); return sub ? 0 : 2; }
	const root = installRoot(env, platform);
	if (sub === "status") {
		if (argv.length > 3 || (argv[2] !== undefined && argv[2] !== "--json")) { stderr(USAGE); return 2; }
		const s = { running: { version: toolVersion(tool), path: tool, release: releaseOf(tool) !== null }, installed: installed(root, env, platform), inUse: await inUse(root, run, platform, pid) };
		if (argv[2] === "--json") { stdout(JSON.stringify(s)); return 0; }
		stdout(`running: roundhouse ${s.running.version ?? "(no version)"} at ${tool}${s.running.release ? "" : " (a checkout, not an installed release)"}`);
		const i = s.installed;
		stdout(i.releases.length ? `installed at ${root}: current ${i.current ?? "none"}, previous ${i.previous ?? "none"}, releases ${i.releases.join(", ")}` : `installed: nothing at ${root}`);
		for (const p of i.problems) stdout(`problem: ${p}; ${FIX_POINTER}`);
		stdout(`launcher: ${i.launcher}${i.launcherWritten ? "" : " (not written)"}`);
		if (i.activating) stdout(`activation: interrupted (${ACTIVATION} is left); the next install or gc puts previous back`);
		if (s.inUse) for (const [v, pids] of Object.entries(s.inUse)) stdout(`in use: ${v} by pid ${pids.join(", ")}`);
		return 0;
	}
	if (sub === "gc" && (argv.length > 2 || platform === "win32")) { stderr(platform === "win32" ? "roundhouse install gc: not supported on Windows yet; nothing removed" : USAGE); return 2; }
	// Refused before the root is even made: a .cmd launcher can't quote this root, so no release under it could run.
	const text = launcherText(root, platform);
	if (text === null) { stderr(`roundhouse install: refused: ${root} holds % or ", which a .cmd launcher can't quote; nothing changed`); return 1; }
	mkdirSync(root, { recursive: true });
	const lock = await fileLock(join(root, "install.lock"), Bun.which, platform);
	if (!("release" in lock)) { stderr(lock.code === 75 ? "roundhouse install: another install or gc is running on this installation; nothing changed" : `roundhouse install: couldn't lock ${root}: ${"error" in lock ? lock.error : lock.code}`); return lock.code === 75 ? 75 : 1; }
	try {
		recover(root, platform);
		if (sub === "gc") return await gc(root, env, run, platform, pid, stdout, stderr);
		const keyFiles: string[] = [], rest: string[] = [];
		for (let i = 1; i < argv.length; i++) { if (argv[i] === "--trust-key" && argv[i + 1]) keyFiles.push(argv[++i] ?? ""); else rest.push(argv[i] ?? ""); }
		if (rest.length !== 1 || rest[0]?.startsWith("-")) { stderr(USAGE); return 2; }
		const keys: KeyObject[] = [...trusted, ...keyFiles.map((f) => readFileSync(resolve(cwd, f), "utf8"))].map(publicKey);
		return await install(resolve(cwd, rest[0] ?? ""), { root, text, keys, env, run, platform, arch, pid, stdout, stderr });
	} catch (e) { stderr(`roundhouse install: ${messageOf(e)}; current unchanged`); return 1; } finally { lock.release(); }
}

interface Ctx { root: string; text: string; keys: KeyObject[]; env: NodeJS.ProcessEnv; run: RunCommand; platform: NodeJS.Platform; arch: string; pid: number; stdout: (s: string) => void; stderr: (s: string) => void }

async function install(dir: string, { root, text, keys, env, run, platform, arch, pid, stdout, stderr }: Ctx): Promise<number> {
	const refuse = (why: string) => { stderr(`roundhouse install: refused: ${why}; nothing changed`); return 1; };
	const launcher = launcherPath(env, platform, root);
	const plan = launcherPlan(launcher, text, platform);
	if (typeof plan !== "string") return refuse(plan.refuse);
	const cur = pointer(root, "current", platform);
	if (broken(cur)) return refuse(`${cur.error}; ${FIX_POINTER}`);
	if (!existsSync(join(dir, INDEX)) || !existsSync(join(dir, SIGNATURE))) return refuse(`${dir} has no ${INDEX} and ${SIGNATURE}`);
	const index = verifiedIndex(readFileSync(join(dir, INDEX)), readFileSync(join(dir, SIGNATURE), "utf8"), keys);
	if ("error" in index) return refuse(index.error);
	const target = platformId(platform, arch), artifact = index.artifacts.find((a) => a.platform === target);
	if (!artifact) return refuse(`roundhouse ${index.version} has no artifact for ${target} (it has ${index.artifacts.map((a) => a.platform).join(", ") || "none"})`);
	const tarball = join(dir, artifact.file);
	if (!existsSync(tarball)) return refuse(`${tarball} is missing`);
	const have = sha256File(tarball);
	if (have !== artifact.sha256) return refuse(`${artifact.file} has sha256 ${have}; the signed index says ${artifact.sha256}`);
	const releases = join(root, "releases"), final = join(releases, index.version);
	mkdirSync(releases, { recursive: true });
	// An install killed before its promotion leaves its staging folder; it is never run, so it goes once its pid is gone.
	for (const n of readdirSync(releases)) { const p = /^\.staging\.(\d+)$/.exec(n)?.[1]; if (p && !pidAlive(Number(p))) rmSync(join(releases, n), { recursive: true, force: true }); }
	if (existsSync(final)) {
		if (releaseOf(final)?.sha256 !== artifact.sha256) return refuse(`roundhouse ${index.version} is installed with other contents; releases are immutable`);
		stdout(`roundhouse ${index.version} is already installed at ${final}`);
	} else {
		const stage = join(releases, `.staging.${pid}`);
		rmSync(stage, { recursive: true, force: true });
		mkdirSync(stage);
		try {
			const tar = await run(["tar", "-xzf", tarball, "-C", stage, "--strip-components", "1"], { env, timeout: 300_000 });
			if (tar.code !== 0) return refuse(`couldn't unpack ${artifact.file}: ${tar.err}`);
			const shipped = releaseOf(stage);
			if (shipped?.version !== index.version || shipped.platform !== target) return refuse(`${artifact.file} holds ${shipped ? `${shipped.version} for ${shipped.platform}` : `no ${RELEASE_FILE}`}, not ${index.version} for ${target}`);
			// The release must run on its own Bun alone: no PATH of yours, no Bun or mise from a login shell.
			const smoke = await run([join(stage, runtimeBun(platform)), join(stage, "bin/roundhouse"), "--version"], { env: platform === "win32" ? env : { PATH: "/usr/bin:/bin", HOME: env.HOME ?? "" }, timeout: 60_000 });
			if (smoke.code !== 0 || smoke.out.trim() !== index.version) return refuse(`the release's own --version answered ${JSON.stringify((smoke.out || smoke.err).trim())} (exit ${smoke.code}), not ${index.version}`);
			atomicWrite(join(stage, RELEASE_FILE), `${JSON.stringify({ ...shipped, sha256: artifact.sha256 })}\n`);
			renameSync(stage, final);
		} finally { rmSync(stage, { recursive: true, force: true }); }
	}
	// The launcher goes in before the switch: its text names only the root, so it runs the old current as well as the new,
	// and a failure writing it (or switching) leaves current as it was and runnable. Its mode is set on the temp file
	// before the rename, so it is never in place without being executable.
	if (plan === "write") { mkdirSync(dirname(launcher), { recursive: true }); atomicWrite(launcher, text, 0o755); }
	// A launcher write killed before its rename leaves its temp file beside it; it goes once its pid is gone.
	const bin = dirname(launcher), tmp = new RegExp(`^${basename(launcher).replaceAll(".", "\\.")}\\.(\\d+)\\.[0-9a-f]{6}\\.tmp$`);
	for (const n of existsSync(bin) ? readdirSync(bin) : []) { const p = tmp.exec(n)?.[1]; if (p && !pidAlive(Number(p))) rmSync(join(bin, n), { force: true }); }
	if (cur !== index.version) {
		if (cur) {
			// A broken previous ({error}) goes in as written: recover can't restore it, so a failure leaves the record and gc refuses until someone looks.
			atomicWrite(join(root, ACTIVATION), `${JSON.stringify({ to: index.version, previous: pointer(root, "previous", platform) })}\n`);
			try {
				point(root, "previous", cur, platform);
				point(root, "current", index.version, platform);
			} catch (e) {
				// An undo that fails too leaves the record, which the next install or gc finishes.
				try { recover(root, platform); } catch {}
				throw e;
			}
			rmSync(join(root, ACTIVATION));
		} else point(root, "current", index.version, platform);
	}
	const prev = pointer(root, "previous", platform);
	const was = broken(prev) ? "unknown (see roundhouse install status)" : prev ?? "none";
	stdout(`installed roundhouse ${index.version} for ${target} (Bun ${artifact.bun}): current ${index.version}, previous ${was}; launcher ${launcher}`);
	if (!(env.PATH ?? "").split(platform === "win32" ? ";" : ":").includes(dirname(launcher))) stdout(`${dirname(launcher)} isn't on your PATH: add it to run roundhouse from any shell.`);
	return 0;
}

// What install may do with the launcher's path, decided before it changes anything: write it (nothing there, or a
// launcher some install wrote, LAUNCHER_MARK), keep it (already this text, executable), or refuse. It never replaces a
// symlink (a developer's link to a checkout, a dangling one), a folder, a file without the mark, or one it can't read.
export function launcherPlan(launcher: string, text: string, platform: NodeJS.Platform): "write" | "keep" | { refuse: string } {
	const aside = `move it aside${platform === "win32" ? "" : " (or set XDG_BIN_HOME to another folder)"} and install again`;
	let st: Stats;
	try { st = lstatSync(launcher); } catch (e) { return errCode(e) === "ENOENT" ? "write" : { refuse: `couldn't check the launcher's path ${launcher}: ${messageOf(e)}` }; }
	if (st.isSymbolicLink()) {
		let to = "?";
		try { to = readlinkSync(launcher); } catch {}
		return { refuse: `${launcher} is a symlink (to ${to}${existsSync(launcher) ? "" : ", which doesn't exist"}), not the launcher roundhouse install writes; ${aside}` };
	}
	if (!st.isFile()) return { refuse: `${launcher} isn't a file, so not the launcher roundhouse install writes; ${aside}` };
	let old: string;
	try { old = readFileSync(launcher, "utf8"); } catch (e) { return { refuse: `couldn't read ${launcher} to check it is roundhouse's launcher (${messageOf(e)}); make it readable, or ${aside}` }; }
	// The same text without its 0755 is an install stopped between its write and its chmod (before the mode moved into the
	// atomic write): rewritten, so a retry repairs it.
	if (old === text) return platform === "win32" || (st.mode & 0o755) === 0o755 ? "keep" : "write";
	return old.includes(LAUNCHER_MARK) ? "write" : { refuse: `${launcher} is a file roundhouse install didn't write; ${aside}` };
}

// The version current or previous names; null when there is none; { error } when something is there that isn't a
// pointer to releases/<version> (a folder, a link elsewhere or to a bare <version>, an unreadable or malformed file):
// callers fail closed on it rather than read it as none. macOS and Linux: a symlink whose target is exactly
// releases/<version> (a bare 1.0.2 resolves to <root>/1.0.2, not the release); Windows: <name>.txt holding the version.
export function pointer(root: string, name: "current" | "previous", platform: NodeJS.Platform): string | null | { error: string } {
	const p = join(root, platform === "win32" ? `${name}.txt` : name);
	let v: string;
	try {
		if (platform === "win32") v = readFileSync(p, "utf8").trim();
		else { const to = readlinkSync(p); if (!to.startsWith("releases/")) return { error: `${p} names ${JSON.stringify(to)}, not releases/<version>` }; v = to.slice("releases/".length); }
	} catch (e) {
		const code = errCode(e);
		return code === "ENOENT" ? null : { error: `${p} ${code === "EINVAL" ? "isn't a symlink" : `can't be read (${messageOf(e)})`}, so which release it names is unknown` };
	}
	return VERSION.test(v) ? v : { error: `${p} names ${JSON.stringify(v)}, not releases/<version>` };
}
const broken = (p: string | null | { error: string }): p is { error: string } => typeof p === "object" && p !== null;
const FIX_POINTER = "point it at an installed release (ln -sfn releases/<version> <path>; Windows: write the version into the file) or move it aside, then run again";

// Points name at releases/<version> by renaming a fresh link (or pointer file) over the old one: a reader sees the old
// release or the new, never none (ln -sfn unlinks first).
export function point(root: string, name: "current" | "previous", version: string, platform: NodeJS.Platform): void {
	if (platform === "win32") { atomicWrite(join(root, `${name}.txt`), version); return; }
	const fresh = join(root, `.${name}.new`);
	rmSync(fresh, { force: true });
	symlinkSync(`releases/${version}`, fresh);
	renameSync(fresh, join(root, name));
}

// The activation in progress: the release becoming current and what previous named before. Written before previous
// switches and removed once current has, so a failure or kill between the two can't leave both naming the old current,
// which would let gc remove the one rollback release for a release never activated.
const ACTIVATION = "activation.json";

// Undoes an activation that didn't finish: previous goes back to what it was (or away, when there was none) unless
// current reached the new release, then the record goes. Idempotent, so a kill during it is undone the next time.
// A record that isn't one fails closed: nothing is decided on it.
function recover(root: string, platform: NodeJS.Platform): void {
	const file = join(root, ACTIVATION);
	let text: string;
	try { text = readFileSync(file, "utf8"); } catch (e) { if (errCode(e) === "ENOENT") return; throw e; }
	let rec: unknown;
	try { rec = JSON.parse(text); } catch {}
	const to = typeof rec === "object" && rec !== null && "to" in rec ? rec.to : undefined, prev = typeof rec === "object" && rec !== null && "previous" in rec ? rec.previous : undefined;
	if (typeof to !== "string" || !VERSION.test(to) || (prev !== null && (typeof prev !== "string" || !VERSION.test(prev)))) throw new Error(`${file} isn't an activation record install wrote, so which release previous should name is unknown; move it aside and run again`);
	if (pointer(root, "current", platform) !== to) {
		if (prev) point(root, "previous", prev, platform);
		else rmSync(join(root, platform === "win32" ? "previous.txt" : "previous"), { force: true });
	}
	rmSync(file);
}

function installed(root: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform) {
	let releases: string[] = [];
	try { releases = readdirSync(join(root, "releases")).filter((n) => VERSION.test(n)).sort(); } catch {}
	const launcher = launcherPath(env, platform, root);
	const current = pointer(root, "current", platform), previous = pointer(root, "previous", platform);
	// A pointer to a release that isn't there is as unknown as a broken one: what was meant to be kept can't be told.
	const problems = ([["current", current], ["previous", previous]] as const).flatMap(([n, p]) => (broken(p) ? [p.error] : p && !existsSync(join(root, "releases", p)) ? [`${join(root, platform === "win32" ? `${n}.txt` : n)} names releases/${p}, which isn't installed`] : []));
	return { root, current: broken(current) ? null : current, previous: broken(previous) ? null : previous, problems, releases, launcher, launcherWritten: existsSync(launcher), activating: existsSync(join(root, ACTIVATION)) };
}

// Why releases/<v> isn't provably a release install wrote, or null when it is: a real folder (not a link) whose
// RELEASE.json names v with the tarball's sha256, which install adds only at promotion.
function notOwned(dir: string, v: string): string | null {
	let st: Stats;
	try { st = lstatSync(dir); } catch (e) { return `couldn't check it: ${messageOf(e)}`; }
	if (!st.isDirectory()) return `${st.isSymbolicLink() ? "a symlink" : "not a folder"}, not a release roundhouse install wrote`;
	const r = releaseOf(dir);
	return r?.version === v && /^[0-9a-f]{64}$/.test(r.sha256 ?? "") ? null : `no ${RELEASE_FILE} install wrote for ${v}, not a release roundhouse install wrote`;
}

// Each installed release some live process runs (pid: this one, left out), by the release's real path on its command
// line: the launcher execs <release>/runtime/bun <release>/bin/roundhouse, and everything a release starts (the loop,
// the daemon, workers, omp's -e extension) names that same real path. Null on Windows, which this doesn't read.
async function inUse(root: string, run: RunCommand, platform: NodeJS.Platform, pid: number): Promise<Record<string, number[]> | null> {
	if (platform === "win32") return null;
	let real: string;
	try { real = realpathSync(join(root, "releases")); } catch { return {}; }
	const ps = await run(["ps", "-A", "-ww", "-o", "pid=", "-o", "args="], { timeout: 30_000 });
	if (ps.code !== 0) throw new Error(`ps failed: ${ps.err}`);
	const used: Record<string, number[]> = {};
	for (const line of ps.out.split("\n")) {
		const m = /^\s*(\d+)\s+(.*)$/.exec(line);
		if (!m || Number(m[1]) === pid) continue;
		for (const hit of (m[2] ?? "").matchAll(new RegExp(`${RegExp.escape(`${real}/`)}([^/\\s]+)/`, "g"))) {
			const v = hit[1] ?? "";
			if (VERSION.test(v) && !used[v]?.includes(Number(m[1]))) (used[v] ??= []).push(Number(m[1]));
		}
	}
	return used;
}

async function gc(root: string, env: NodeJS.ProcessEnv, run: RunCommand, platform: NodeJS.Platform, pid: number, stdout: (s: string) => void, stderr: (s: string) => void): Promise<number> {
	const { current, previous, problems, releases } = installed(root, env, platform);
	if (problems.length) { stderr(`roundhouse install gc: refused: ${problems.join("; ")}; ${FIX_POINTER}; nothing removed`); return 1; }
	const used = (await inUse(root, run, platform, pid)) ?? {};
	const pinned = join(ompAgentDir(env), "prompts/roundhouse"), prompt = join(PROMPTS, `${SESSION_PROMPT}.md`);
	for (const v of releases) {
		if (v === current || v === previous) { stdout(`kept ${v} (${v === current ? "current" : "previous"})`); continue; }
		if (used[v]) { stdout(`kept ${v} (running: pid ${used[v].join(", ")})`); continue; }
		const dir = join(root, "releases", v), why = notOwned(dir, v);
		if (why) { stdout(`kept ${v} (${why})`); continue; }
		// Its pinned session prompt (src/integrations/omp-harness.ts) links into it by the release's real path: that exact
		// link goes with it; any other link there, dangling or not, is someone else's.
		const ours = [join(dir, prompt), join(realpathSync(dir), prompt)];
		rmSync(dir, { recursive: true, force: true });
		stdout(`removed ${v}`);
		const link = join(pinned, `${SESSION_PROMPT}@${v}.md`);
		let to: string | null = null;
		try { to = readlinkSync(link); } catch {}
		if (to !== null && ours.includes(to)) rmSync(link);
	}
	return 0;
}
