// roundhouse projects candidates|prepare|check-move|setup: what the Tern block roundhouse.loops runs to add and set
// up the projects it lists. The list itself is the plugin's (tern.kv); this keeps no state.
// - candidates [--listed DIR]... [DIR...]: JSON { items: [{ path, name, group, detail }], error } for the
//   Add project picker: each kata project's checkouts on this machine (the `aliases` of `kata projects
//   show <name> --json` that exist and are a repo's main checkout, so no worktrees, missing or temp
//   folders), then the DIRs, repos where a loop was found running. kata knows a repo with a remote by
//   that remote (a git alias such as github.com/owner/repo), not its folder: those are the main
//   checkouts beside any folder it or the block knows (one level under their parents) with a remote of
//   that name. Listed repos are left out, each repo is offered once. `error` says why kata's projects,
//   or any one project's `show`, couldn't be read (the rest are still offered).
// - prepare PATH: JSON { path, name, kata, warning } for the main checkout of the repo PATH sits in (~ expands), made ready
//   for kata first: with no .kata.toml, kata init binds it to the folder's name in lower case (as init would; a name
//   another checkout uses is left for Set up to ask another for); a .kata.toml naming a project this machine's kata lacks
//   (a fresh clone) gets it created. kata says what was done (null: nothing needed), warning why kata isn't ready (the
//   repo is still added: Set up binds it). Exit 1 with why when PATH is no repo's checkout.
// - check-move OLD-DIR NEW-PATH [--listed DIR]...: JSON { path, name, kata, same } for the main checkout NEW-PATH (~ expands) sits in,
//   when the listed project at OLD-DIR may move there: kata binds it (.kata.toml) to a project it knows, the one OLD-DIR's
//   checkout is bound to (if it still exists and is bound), and no other --listed DIR is it (realpaths compared); same: it
//   is OLD-DIR itself. Else exit 1 with { error, field: "path" }: also when, at OLD-DIR or (another) NEW-PATH, a loop is
//   running, a session record isn't blocked or can't be read, or a Run is saved (src/loop/scopes.ts, its owner live or
//   not). Moves and writes nothing.
// - setup DIR --check CMD [--project NAME] [--expect UUID]: runs `roundhouse init --check CMD [--project NAME]` (in-process) in DIR and
//   prints JSON { ok, wrote, notes, warnings, next, output, error, field }: wrote lists the files init added or changed in the
//   checkout (git status before and after), notes the defaults init's report says it chose (budget, push), warnings and next
//   are init's problems and its closing steps as two lists of lines (empty when init failed), output is init's report, error
//   its failure (exit 1); field is "project" when init refused the project name (another checkout's kata project), so the
//   block asks for another, else null. --expect binds it to a listed project (the Dashboard's Set up): unless UUID is still
//   listed, its record's checkout still holds it and DIR is that checkout, it refuses (exit 1) before writing anything, so a
//   checkout that moved, was replaced or was removed while the form was open is never set up in its place. That check runs
//   before git status, then again in init under its setup lock before init's first write (a swap in between is refused too).
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { runCommand } from "../runtime/command.ts";
import { kataNotFound, messageOf, remoteId, tomlProjectName } from "./setup.ts";
import type { CliDeps } from "./setup.ts";
import type { CommandResult } from "../runtime/command.ts";
import { isObject } from "../config/load.ts";
import { homePath, pathWithin, samePath } from "../runtime/platform.ts";
import { bindKata, main as init, NAME_TAKEN } from "./init.ts";
import { LEGACY_CONFIG, checkoutOf, isUuid, legacyStateDir, projectState, type Flock } from "../runtime/project-state.ts";
import type { InitSteps } from "./init.ts";
import { locate, readRegistry, stateBusy } from "./registry.ts";

const real = (p: string) => { try { return realpathSync(p); } catch { return null; } };
// The temp folders the picker skips (scratch checkouts, not projects): the OS's, as env names it, and /tmp off Windows.
export const tempFolders = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string[] => (platform === "win32" ? [env.TEMP || env.TMP || tmpdir()] : [env.TMPDIR || tmpdir(), "/tmp"]);


// main({ argv }) (argv as after `roundhouse`) returns the exit code. Commands run through `run`, in `cwd` with `env`;
// platform is the OS (process.platform's names).
export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, stdout = console.log, stderr = console.error, platform = process.platform, flock }: CliDeps & { flock?: Flock }): Promise<number> {
	const [sub, ...args] = argv.slice(1);
	const out = (v: object, code = 0) => { stdout(JSON.stringify(v)); return code; };
	const home = env.HOME || homedir();
	// The kata and git commands' deadlines; tests stretch them (ROUNDHOUSE_DEADLINE_SCALE, as for the tower's reads) so a
	// loaded machine, slow to start even the fake kata, can't turn a healthy read into a failure (roundhouse#n56t).
	const ms = (n: number) => n * (Number(env.ROUNDHOUSE_DEADLINE_SCALE) || 1);

	// The main checkout of the repo `dir` sits in, and whether `dir` is that checkout itself; null if none.
	async function checkout(dir: string): Promise<{ main: string; isMain: boolean } | null> {
		const r = await run(["git", "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], { cwd: dir, env, timeout: ms(3_000) });
		if (r.code) return null;
		const [top, common] = r.out.split("\n");
		const main = basename(common) === ".git" ? dirname(common) : null; // a bare repo has no main checkout
		return main ? { main, isMain: real(top) === real(main) } : null;
	}

	// The main checkouts one level under `parents`, by the remoteId of each of their remotes.
	// ponytail: one level only; a checkout nested deeper is added with Other folder….
	async function byRemote(parents: Set<string>) {
		const found = new Map<string, (string | null)[]>();
		const dirs = [...parents].flatMap((parent) => {
			try { return readdirSync(parent, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => join(parent, e.name)); } catch { return []; }
		});
		await Promise.all(dirs.map(async (dir) => {
			const c = await checkout(dir);
			if (!c?.isMain) return;
			const r = await run(["git", "config", "--get-regexp", "^remote\\..*\\.url$"], { cwd: dir, env, timeout: ms(3_000) });
			for (const url of r.out.split("\n").map((l) => l.split(" ")[1]).filter(Boolean)) {
				const id = remoteId(url);
				found.set(id, [...(found.get(id) ?? []), real(c.main)]);
			}
		}));
		return found;
	}

	if (sub === "candidates") {
		const listed = new Set<string>(), running: string[] = [];
		for (let i = 0; i < args.length; i++) args[i] === "--listed" ? listed.add(real(args[++i]) ?? args[i]) : running.push(args[i]);
		const temp = tempFolders(env, platform).map(real).filter((t): t is string => t !== null);
		const inTemp = (dir: string) => temp.some((t) => pathWithin(dir, t, platform));
		const seen = new Set(listed), items: { path: string; name: string; group: string; detail: string }[] = [];
		const offer = (path: string, item: { group: string; detail: string }) => { if (!seen.has(path)) { seen.add(path); items.push({ path, name: basename(path), ...item }); } };
		let error: string | null = null;
		const list = await run(["kata", "projects", "list", "--json"], { cwd, env, timeout: ms(5_000) });
		let projects: string[] = [];
		try {
			const parsed: unknown = JSON.parse(list.out);
			if (!isObject(parsed) || !Array.isArray(parsed.projects)) throw new Error("no projects list");
			projects = parsed.projects.flatMap((p) => (isObject(p) && p.active !== false && typeof p.name === "string" ? [p.name] : []));
		} catch { error = list.err || `kata projects list exited ${list.code}`; }
		// A kata project's aliases: what its checkouts are known by (a folder as local://<path>, a repo as its git remote).
		interface Alias { identity: string; kind: string | null }
		interface Shown { name: string; aliases: Alias[]; why?: string }
		const shown = await Promise.all(projects.map(async (name): Promise<Shown> => {
			const r = await run(["kata", "projects", "show", name, "--json"], { cwd, env, timeout: ms(5_000) });
			try {
				const parsed: unknown = JSON.parse(r.out);
				if (!isObject(parsed)) throw new Error("not an object");
				const aliases = Array.isArray(parsed.aliases) ? parsed.aliases : [];
				return { name, aliases: aliases.filter(isObject).map((a) => ({ identity: typeof a.alias_identity === "string" ? a.alias_identity : "", kind: typeof a.alias_kind === "string" ? a.alias_kind : null })) };
			} catch { return { name, aliases: [], why: `kata projects show ${name} failed: ${r.err || `exit ${r.code}`}` }; }
		}));
		const unshown = shown.flatMap((s) => (s.why ? [s.why] : []));
		if (unshown.length) error = [error, ...unshown].filter(Boolean).join("; ");
		const localDirs = (aliases: Alias[]) => aliases.flatMap((a) => { const dir = /^local:\/\/(\/.*)$/.exec(a.identity)?.[1]; return dir ? [dir] : []; });
		const found = await Promise.all(shown.map(async ({ name, aliases }) => {
			const dirs = await Promise.all(localDirs(aliases).map(async (p) => {
				const dir = real(p);
				if (!dir || inTemp(dir)) return null;
				const c = await checkout(dir);
				return c?.isMain ? real(c.main) : null;
			}));
			return dirs.flatMap((path) => (path ? [{ path, project: name }] : []));
		}));
		// Parents of folders that are gone count too: a repo kata knew by folder before it moved is often beside it.
		const remotes = shown.flatMap(({ name, aliases }) => aliases.filter((a) => a.kind === "git").map((a) => ({ name, id: remoteId(a.identity) })));
		if (remotes.length) {
			const known = [...shown.flatMap(({ aliases }) => localDirs(aliases)), ...listed, ...running];
			const checkouts = await byRemote(new Set(known.map((d) => real(dirname(d))).filter((d): d is string => d !== null && !inTemp(d))));
			found.push(remotes.flatMap(({ name, id }) => (checkouts.get(id) ?? []).flatMap((path) => (path === null ? [] : [{ path, project: name }]))));
		}
		for (const { path, project } of found.flat().sort((a, b) => basename(a.path).localeCompare(basename(b.path)) || a.path.localeCompare(b.path)))
			offer(path, { group: "kata projects", detail: `${project} · ${homePath(path, home)}` });
		for (const dir of running) {
			const c = await checkout(dir);
			if (c) { const main = real(c.main) ?? c.main; offer(main, { group: "Loops running", detail: homePath(main, home) }); }
		}
		return out({ items, error });
	}
	if (sub === "prepare") {
		const typed = (args[0] ?? "").trim().replace(/^~(?=\/|$)/, home);
		if (!isAbsolute(typed)) return out({ error: `Type the full path of the project's checkout, not "${args[0] ?? ""}".` }, 1);
		if (!existsSync(typed)) return out({ error: `${typed} doesn't exist.` }, 1);
		const c = await checkout(typed);
		if (!c) return out({ error: `${typed} isn't in a git repository with a checkout.` }, 1);
		const path = real(c.main) ?? c.main, timeout = ms(20_000);
		let kata: string | null = null, warning: string | null = null;
		const toml = join(path, ".kata.toml");
		if (!existsSync(toml)) {
			const name = basename(path).toLowerCase();
			const why = await bindKata({ run, here: path, main: path, env, project: name, timeout });
			if (!why) kata = `bound kata project ${name}: commit .kata.toml and .gitignore`;
			else warning = why.startsWith(NAME_TAKEN) ? `${why} Set up asks for another name.` : why;
		} else {
			let name: string | null = null;
			try { name = tomlProjectName(readFileSync(toml, "utf8")); } catch (e) { warning = `can't read .kata.toml: ${messageOf(e)}`; }
			const shown = name ? await run(["kata", "projects", "show", name, "--json"], { cwd: path, env, timeout }) : null;
			if (name && shown && kataNotFound(shown)) {
				const r = await run(["kata", "projects", "create", name], { cwd: path, env, timeout });
				if (r.code) warning = `kata projects create ${name} failed: ${r.err || r.out}`;
				else kata = `created kata project ${name}`;
			} else if (shown?.code) warning = `kata projects show ${name} failed: ${shown.err || shown.out}`;
		}
		// A checkout still in the layout before .roundhouse/ can't be set up or started until roundhouse upgrade moves it.
		const old = [LEGACY_CONFIG, ".git/roundhouse"].filter((f) => existsSync(join(path, f)));
		if (old.length && !warning) warning = `${path} still has ${old.join(" and ")} from before .roundhouse/: stop its loop and sessions, then run roundhouse upgrade there (docs/files.md#upgrading).`;
		return out({ path, name: basename(path), kata, warning });
	}
	if (sub === "check-move") {
		const [oldDir, typedPath, ...rest] = args;
		const refuse = (error: string) => out({ error, field: "path" }, 1);
		const typed = (typedPath ?? "").trim().replace(/^~(?=\/|$)/, home);
		if (!typed) return refuse("Type the full path of the project's checkout.");
		if (!isAbsolute(typed)) return refuse(`Type the full path of the project's checkout, not "${typed}".`);
		if (!existsSync(typed)) return refuse(`${typed} doesn't exist.`);
		const c = await checkout(typed);
		if (!c) return refuse(`${typed} isn't in a git repository with a checkout.`);
		const path = real(c.main) ?? c.main, oldReal = real(oldDir) ?? oldDir, same = path === oldReal;
		const listed = rest.flatMap((a, i) => (rest[i - 1] === "--listed" ? [real(a) ?? a] : [])).filter((d) => d !== oldReal);
		if (listed.includes(path)) return refuse(`${path} is already in the list. Pick another checkout, or remove that one first.`);
		// What still acts or waits at a checkout: the loop's owner lock (as status reads it), its run records (a blocked one too:
		// its outcome is unknown until the human clears it; a recovery one still holds its claim, worktree and lock), and its saved
		// Runs (src/loop/scopes.ts), which outlive their owner (a paused Run, one handed to a stopped loop). A record or Run file
		// it can't read counts too: repointing the entry past either would strand its recovery, or attach supervision to work that isn't the project's.
		// Both stores count: an old loop still holds its lock in <git dir>/roundhouse until roundhouse upgrade moves it.
		const busyAt = async (dir: string) => {
			const c = await checkoutOf(run, dir, env);
			if (!c) return false;
			const s = await projectState(c, { env, ignoreLegacy: true });
			return [legacyStateDir(c.common), ...(s.ok ? [s.dir] : [])].some(stateBusy);
		};
		if (await busyAt(oldReal)) return refuse(`The loop at ${oldReal} is running or has live, recovering or blocked sessions, unreadable session records or saved Runs: stop its loop and finish or clear them first.`);
		if (!same && await busyAt(path)) return refuse(`A loop is running at ${path}, or it has live, recovering or blocked sessions, unreadable session records or saved Runs: stop it and finish or clear them first.`);
		const nameOf = (dir: string) => { try { return tomlProjectName(readFileSync(join(dir, ".kata.toml"), "utf8")); } catch { return null; } };
		const kata = nameOf(path);
		if (!kata) return refuse(`${path} has no .kata.toml binding. Add the project from the Add project picker first, or bind it with kata init.`);
		const before = nameOf(oldReal);
		if (before && before !== kata) return refuse(`${path} is bound to kata project ${kata}, not ${before}. Pick a checkout of the same project.`);
		const shown = await run(["kata", "projects", "show", kata, "--json"], { cwd: path, env, timeout: ms(20_000) });
		if (shown.code) return refuse(kataNotFound(shown) ? `kata doesn't know project ${kata}. Add the checkout from the Add project picker first.` : `kata projects show ${kata} failed: ${shown.err || shown.out}`);
		return out({ path, name: basename(path), kata, same });
	}
	if (sub === "setup") {
		const [dir, ...flags] = args;
		const usage = "usage: roundhouse projects setup <dir> --check <command> [--project <name>] [--expect <uuid>]";
		const opt = new Map<string, string>();
		for (let i = 0; i < flags.length; i += 2) {
			const f = flags[i] ?? "", v = flags[i + 1];
			if (!["--check", "--project", "--expect"].includes(f) || opt.has(f) || !v?.trim()) return out({ ok: false, error: usage }, 2);
			opt.set(f, v);
		}
		const check = opt.get("--check"), name = opt.get("--project"), expected = opt.get("--expect");
		if (!dir || !check || (expected !== undefined && !isUuid(expected))) return out({ ok: false, error: usage }, 2);
		// Why dir isn't where the listed project `expected` is now, or null. Read before any write; init checks it again.
		const notThere = async (id: string): Promise<string | null> => {
			let listed: boolean;
			try { listed = readRegistry(env, platform).projects.some((m) => m.id === id); } catch (e) { return `can't read the project list: ${messageOf(e)}.`; }
			if (!listed) return `project ${id} isn't listed any more.`;
			const at = await locate({ env, platform, run }, id);
			if (at.status !== "ok" || !at.path) return `project ${id}'s checkout isn't where the list says: ${at.why}.`;
			return samePath(real(dir) ?? dir, real(at.path) ?? at.path, platform) ? null : `project ${id} is at ${at.path} now, not ${dir}.`;
		};
		const stale = expected === undefined ? null : await notThere(expected);
		if (stale) return out({ ok: false, wrote: [], output: "", error: `${stale} Nothing was written.`, field: null }, 1);
		// Each changed path's status and content, so a file init changes again while already dirty still counts.
		// -z keeps the first entry's leading space (a trimmed ` M .gitignore` read as `gitignore`) and leaves paths unquoted.
		const status = async (): Promise<Map<string, string> | null> => {
			let r: CommandResult;
			try { r = await run(["git", "status", "--porcelain=v1", "-z", "--untracked-files=all"], { cwd: dir, env, timeout: ms(10_000), trim: false }); } catch { return null; } // a missing dir
			if (r.code !== 0) return null; // a timeout's kill too
			const files = new Map<string, string>(), entries = r.out.split("\0");
			for (let i = 0; i < entries.length; i++) {
				const e = entries[i];
				if (!e) continue;
				let body: number | bigint | null = null;
				try { body = Bun.hash(readFileSync(join(dir, e.slice(3)))); } catch {} // deleted, or a submodule's folder
				files.set(e.slice(3), `${e.slice(0, 2)} ${body}`);
				if (e[0] === "R" || e[0] === "C") i++; // the rename's source path follows
			}
			return files;
		};
		const before = await status();
		if (!before) return out({ ok: false, wrote: [], output: "", error: `${dir} isn't a git checkout.` }, 1);
		const so: string[] = [], se: string[] = [];
		let code: number, steps: InitSteps = { warnings: [], next: [] };
		try { code = await init({ argv: ["init", "--check", check.trim(), ...(name ? ["--project", name.trim()] : [])], cwd: dir, env, run, flock, expect: expected, stdout: (t) => so.push(t), stderr: (t) => se.push(t), report: (r) => { steps = r; } }); } catch (e) { code = 1; se.push(messageOf(e)); }
		const o = so.join("\n").trim(), er = se.join("\n").trim();
		const after = (await status()) ?? new Map<string, string>();
		const wrote = [...after.keys()].filter((f) => before.get(f) !== after.get(f)).sort();
		// The defaults init chose for a new config.json (its budget, push off), which the block's Set up notes show.
		const notes = o.split("\n").filter((l) => /^✓ (budget|push): /.test(l)).map((l) => l.slice(2));
		return out({ ok: !code, wrote, notes, ...(code ? { warnings: [], next: [] } : steps), output: o, error: code ? er || o || `roundhouse init exited ${code}` : null, field: code && er.startsWith(NAME_TAKEN) ? "project" : null }, code ? 1 : 0);
	}
	stderr("usage: roundhouse projects candidates [--listed DIR]... [DIR...] | prepare <path> | check-move <old-dir> <new-path> [--listed DIR]... | setup <dir> --check <command> [--project <name>] [--expect <uuid>]");
	return 2;
}
