// roundhouse init: sets up the working tree it runs in for the loop. Binds kata (kata init, which writes .kata.toml and
// .gitignore; init itself writes neither, and never touches the root .gitignore for identity) and writes .roundhouse/config.json
// where missing (its check, a $10 per issue and $50 per
// run budget, and push false in a repo with no remote; each said in its report, which src/projects/project.ts picks for the block). Links
// the prompts: user-level, every prompt in omp/prompts/: /roundhouse-next, which every session starts
// with, and the commands you run yourself (a project's .omp/commands/<name>.md overrides one), linked to this tool so every
// repo runs the current version. A kata extension link an earlier roundhouse made in the checkout is removed (kata's
// contract is the optional user-level omp/extensions/kata.ts now); a file there that isn't roundhouse's stays.
// Never overwrites a file; a prompt link that points nowhere (the tool moved) or at a file whose content differs from the tool's is relinked.
// The main checkout also gets its identity (src/runtime/project-state.ts: .roundhouse/.gitignore, the ignored .roundhouse/state.json and
// the user's state dir): kept on a rerun, --reconnect <uuid> restores a lost one, --new gives a copy its own. A repo still
// laid out as before (.roundhouse.json, .git/roundhouse) is refused with the roundhouse upgrade step, nothing written.
// On Windows a link is placed as src/integrations/links.ts does (a copy where the system refuses a symlink), and a copy of its own
// whose source changed is refreshed. For a publish "merge-request" project it also
// reports gh's setup (prFindings), each problem as a step. Run it on a branch, then commit
// what it wrote. Before kata init it asks kata about the name: one kata project is one issue queue, shared by every
// checkout bound to it, so a name another checkout already uses is refused (NAME_TAKEN, nothing written; --project picks
// another), and a .kata.toml naming a project this machine's kata lacks is refused with how to create it.
// main(deps) (argv as after `roundhouse`) returns the exit code, printing through stdout/stderr; its commands run in
// cwd with env through run, HOME and PATH (the tools it looks for) are env's and platform is the OS, so tests run it in-process
// (symlink: fs.symlinkSync or a stand-in, as src/integrations/links.ts takes it).
// With neither lockf nor flock on PATH (on Windows, no powershell) it refuses before changing anything, as the loop's startup does.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { PROMPTS, TOOL } from "../runtime/tool-root.ts";
import { CONFIG, DEFAULTS, isObject, loadConfig, userConfigFile } from "../config/load.ts";
import { IDENTITY_FILE, IGNORE_FILE, LEGACY_CONFIG, PROJECT_DIR, checkoutOf, legacyStateDir, projectState, setUpIdentity, withSetupLock, type Flock } from "../runtime/project-state.ts";
import { ompAgentDir } from "../integrations/omp.ts";
import { kataNotFound, messageOf, missingProject, noMain, remoteId, tomlProjectName } from "./setup.ts";
import type { CliDeps } from "./setup.ts";
import type { RunCommand } from "../runtime/command.ts";
import { prFindings } from "../publish/github.ts";
import { readJson, readJsonSafe } from "../runtime/files.ts";
import { lockLocation, lockTool, noLockTool, ternVersion, toolFindings } from "../runtime/platform.ts";
import { runCommand } from "../runtime/command.ts";
import { linkTool, removeLegacyKataLink } from "../integrations/links.ts";
import { readRegistry } from "./registry.ts";

const usage = "usage: roundhouse init [--check <command>] [--project <name>] [--worktrees <path>] [--reconnect <uuid> | --new]";
const tool = TOOL;
const FAILED = Symbol("failed");
// The budget a config.json init creates starts with (the built-in default stays no limit).
const NEW_BUDGET = { issue: 10, run: 50 };
// How init's refusal of a name another checkout uses starts: src/projects/project.ts tells the block by it which field to ask again.
export const NAME_TAKEN = "kata already has a project named";
const real = (p: string) => { try { return realpathSync(p); } catch { return p; } };
const FLAGS: Record<string, "check" | "project" | "worktrees" | "reconnect" | undefined> = { "--check": "check", "--project": "project", "--worktrees": "worktrees", "--reconnect": "reconnect" };

// The warnings (each with its fix) and next steps a run reports, apart, for src/projects/project.ts to hand the Tern block.
export interface InitSteps { warnings: string[]; next: string[] }
// flock: how the identity's setup lock is asked for (withSetupLock's default: fileLock). expect: the listed project the
// checkout must still be (src/projects/project.ts setup --expect); checked under that lock before anything is written.
export interface InitDeps extends CliDeps { symlink?: typeof symlinkSync; report?: (steps: InitSteps) => void; flock?: Flock; expect?: string }

export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, stdout = console.log, stderr = console.error, platform = process.platform, symlink = symlinkSync, report = () => {}, flock, expect }: InitDeps): Promise<number> {
	// A refusal says what this run left on disk, so a rerun (or a cleanup) starts from what's really there.
	const wrote: string[] = [];
	let code = 0;
	const fail: (text: string, c?: number) => never = (text, c = 1) => { stderr(c === 1 ? `${text} ${wrote.length ? `Left on disk: ${wrote.join(", ")}.` : "Nothing changed."}` : text); code = c; throw FAILED; };
	try {
		const opts: { check?: string; project?: string; worktrees?: string; reconnect?: string } = {};
		let fresh = false;
		const args = argv.slice(1);
		for (let i = 0; i < args.length; i++) {
			const key = FLAGS[args[i]];
			if (args[i] === "--help" || args[i] === "-h") { stdout(usage); return 0; }
			if (args[i] === "--new") { fresh = true; continue; }
			if (key === "check" && args[i + 1] !== undefined && !args[i + 1].trim()) fail("--check must be a command, not blank.");
			if (!key || !args[i + 1] || args[i + 1].startsWith("--")) fail(usage, 2); // `--check --project x` is a mistake, not a check
			opts[key] = args[++i];
		}
		if (fresh && opts.reconnect !== undefined) fail("--reconnect and --new can't be used together.", 2);

		const top = await run(["git", "rev-parse", "--show-toplevel"], { cwd, env });
		if (top.code) fail("Run roundhouse init inside a git repository.");
		const here = top.out;
		const checkout = await checkoutOf(run, cwd, env);
		if (!checkout || !isAbsolute(here)) fail(`git rev-parse printed no path (${JSON.stringify(here)}); run roundhouse init again.`);
		const { common, root: main } = checkout;
		// The old layout is moved by roundhouse upgrade, never half-read here.
		const oldFiles = [existsSync(join(here, LEGACY_CONFIG)) && join(here, LEGACY_CONFIG), existsSync(legacyStateDir(common)) && legacyStateDir(common)].filter(Boolean);
		if (oldFiles.length) fail(`${oldFiles.join(" and ")} ${oldFiles.length > 1 ? "are" : "is"} the layout before ${PROJECT_DIR}/. Stop the loop and its sessions, then run roundhouse upgrade in ${main} (docs/files.md#upgrading).`);
		// warnings: what's wrong with this machine or repo (each with its fix); next: the steps every setup ends with.
		// Printed as one numbered "Next:" list; `report` gets them apart, for the Tern block's Set up.
		const done: string[] = [], warnings: string[] = [], next: string[] = [];

		const which = (name: string) => Bun.which(name, { PATH: env.PATH ?? "" });
		const tools = toolFindings({ version: Bun.version, path: process.execPath }, which, await ternVersion(run, which, env));
		if (tools.some((f) => f.data.name === "kata" && f.status === "fail")) fail("kata isn't on PATH: install it first.");
		if (!lockTool(which, platform)) fail(noLockTool(platform).join(". "));
		warnings.push(...tools.flatMap((f) => ((f.status === "fail" || f.status === "note") && f.next ? [f.next] : [])));
		// The loop's trunk is the branch named main; say so now rather than at the first landing.
		if ((await run(["git", "rev-parse", "--verify", "--quiet", "refs/heads/main"], { cwd: here, env })).code) {
			const branch = (await run(["git", "symbolic-ref", "--short", "-q", "HEAD"], { cwd: here, env })).out || null;
			const hasCommits = !(await run(["git", "rev-parse", "--verify", "--quiet", "HEAD"], { cwd: here, env })).code;
			warnings.push(noMain(branch, hasCommits).join(" "));
		}
		// A rerun keeps existing files, so a flag that differs from them would be silently ignored: refuse instead.
		let kept: Record<string, unknown> | null = null;
		try { const raw: unknown = readJson(join(here, CONFIG), null); kept = isObject(raw) ? raw : null; } catch (e) { fail(`${join(here, CONFIG)} isn't valid JSON: ${messageOf(e)}.`); }
		// The user config's worktrees fill in for a project file that leaves them out (else the built-in default), and its budget
		// wins over the one a new project file would start with, so a user budget means none is written.
		const userRaw: unknown = readJsonSafe(userConfigFile(env), {});
		const user: Record<string, unknown> = isObject(userRaw) ? userRaw : {};
		const globalWorktrees = user.worktrees ?? DEFAULTS.worktrees, userBudget = Object.hasOwn(user, "budget");
		let keptProject: string | undefined;
		if (opts.project && existsSync(join(here, ".kata.toml")))
			try { keptProject = tomlProjectName(readFileSync(join(here, ".kata.toml"), "utf8")) ?? undefined; } catch (e) { fail(`can't read .kata.toml: ${messageOf(e)}`); }
		const ignored = [
			kept && opts.check && opts.check !== kept.check && `--check (${CONFIG} has ${JSON.stringify(kept.check)})`,
			kept && opts.worktrees && opts.worktrees !== (kept.worktrees ?? globalWorktrees) && `--worktrees (${CONFIG} has ${JSON.stringify(kept.worktrees ?? globalWorktrees)})`,
			keptProject !== undefined && opts.project !== keptProject && `--project (.kata.toml has ${JSON.stringify(keptProject)})`,
		].filter(Boolean);
		if (ignored.length) fail(`roundhouse init never overwrites existing files, so these flags would be ignored: ${ignored.join(", ")}. Edit the files instead, or drop the flags.`);
		// The check is the one thing the loop can't guess; ask for it before changing anything.
		const hasConfig = existsSync(join(here, CONFIG));
		const check = hasConfig ? null : opts.check ?? (existsSync(join(here, "scripts/check")) ? "scripts/check" : null);
		if (!hasConfig && !check) fail(`Pass --check '<command>': the command that passes (exit 0) when the project builds and its tests pass. ${usage}`, 2);

		// The identity: --reconnect and --new are recoveries and go first (their refusals leave the repo as it was). Otherwise it is
		// made after kata's checks pass, so a refusal there leaves nothing behind; a state it would refuse (a copy, a tracked state.json,
		// a symlink ...) is refused now.
		const identity = async () => {
			try {
				const { did } = await setUpIdentity(run, checkout, { env, flock, reconnect: opts.reconnect, fresh });
				for (const d of did) { done.push(d); if (d.startsWith("wrote ")) wrote.push(IGNORE_FILE); else if (!d.startsWith("kept")) wrote.push(IDENTITY_FILE); }
			} catch (e) { fail(messageOf(e)); }
		};
		if (opts.reconnect !== undefined || fresh) await identity();
		else {
			const s = await withSetupLock(checkout, async () => {
				const s = await projectState(checkout, { env, run });
				// The preflight's checkout can be swapped before init runs (setup awaits git status between): read it again here.
				if (expect !== undefined) {
					let listed = false;
					try { listed = readRegistry(env, platform).projects.some((m) => m.id === expect); } catch (e) { fail(`can't read the project list: ${messageOf(e)}.`); }
					if (!listed) fail(`project ${expect} isn't listed any more.`);
					if (!s.ok || s.id !== expect || s.moved || real(here) !== main) fail(`${here} isn't project ${expect}'s checkout any more${s.ok ? ` (it holds ${s.id})` : ""}.`);
				}
				return s;
			}, { env, flock });
			if (!s.ok && s.kind !== "absent") fail(`${s.why}. ${s.next}`);
		}
		// kata: the project this repo's issues live in.
		const show = (name: string) => run(["kata", "projects", "show", name, "--json"], { cwd: here, env });
		if (existsSync(join(here, ".kata.toml"))) done.push("kept .kata.toml");
		else {
			const project = opts.project ?? basename(main).toLowerCase();
			const why = await bindKata({ run, here, main, env, project });
			if (why) fail(why.startsWith(NAME_TAKEN) ? `${why} Run again with --project <another name>.` : why);
			wrote.push(".kata.toml (kata init)");
			done.push(`bound kata project ${project} (.kata.toml)`);
		}
		let proj: string | null = null;
		try { proj = tomlProjectName(readFileSync(join(here, ".kata.toml"), "utf8")); } catch (e) { fail(`can't read .kata.toml: ${messageOf(e)}`); }
		if (!proj) fail(".kata.toml names no [project] name.");
		const shown = await show(proj);
		if (shown.code && kataNotFound(shown)) { const m = missingProject(proj); fail(`${m.text} ${m.next}`); }
		if (shown.code) fail(`kata projects show ${proj} failed: ${shown.err || shown.out}`);

		// The identity is made once the config is known good (a refusal above leaves only what kata init wrote).
		if (hasConfig) done.push(`kept ${CONFIG}`);
		else {
			// A new project starts with a spend limit, and with no push where there's nowhere to push (every landing would record a failed one).
			const noRemote = !(await run(["git", "remote"], { cwd: here, env })).out.trim();
			mkdirSync(join(here, PROJECT_DIR), { recursive: true });
			writeFileSync(join(here, CONFIG), JSON.stringify({ check, ...(opts.worktrees && opts.worktrees !== globalWorktrees && { worktrees: opts.worktrees }), ...(!userBudget && { budget: NEW_BUDGET }), ...(noRemote && { push: false }) }, null, "\t") + "\n");
			wrote.push(CONFIG);
			done.push(`wrote ${CONFIG} (check: ${check})`, userBudget ? "budget: from your user config" : `budget: $${NEW_BUDGET.issue} per issue, $${NEW_BUDGET.run} per run (change it in ${CONFIG} or the block's settings)`);
			if (noRemote) done.push("push: off (this repo has no remote)");
		}
		let config: ReturnType<typeof loadConfig>;
		try { config = loadConfig(here, env); } catch (e) { fail(messageOf(e)); }
		if (opts.reconnect === undefined && !fresh) await identity();
		// publish "merge-request": gh's setup, each problem a step (and the approvals note a line of what's there).
		if (config.publish === "merge-request")
			for (const f of await prFindings({ run, cwd: here, env, which, autoMerge: config.autoMerge }))
				if (f.status === "ok") done.push(f.text); else warnings.push(f.next ? `${f.text} ${f.next}` : f.text);

		const link = (src: string, dest: string) => done.push(linkTool(src, dest, { platform, env, symlink }));
		if (await removeLegacyKataLink(here, tool, env, run)) done.push("removed the kata extension link an earlier roundhouse made (.omp/extensions/kata.js)");
		const agentDir = ompAgentDir(env);
		for (const name of readdirSync(join(tool, PROMPTS)).filter((n) => n.endsWith(".md")).sort()) {
			if (existsSync(join(here, ".omp/commands", name))) done.push(`kept .omp/commands/${name} (this project's own /${name.slice(0, -3)})`);
			else link(join(tool, PROMPTS, name), join(agentDir, "prompts", name));
		}

		const written: unknown = readJson(join(here, CONFIG));
		const lock = isObject(written) ? written.lock : undefined;
		if (typeof lock === "string") {
			const { path, onPath } = lockLocation(lock, here, which, platform);
			if (onPath && !path) warnings.push(`${CONFIG} names lock ${lock}, which isn't on PATH (a lock with no / is looked up there).`);
			else if (!onPath && !(path && existsSync(path))) warnings.push(`${CONFIG} names lock ${lock}, which doesn't exist yet.`);
		}
		next.push(`Commit .kata.toml, .gitignore, ${CONFIG} and ${IGNORE_FILE} (never ${IDENTITY_FILE}) on a branch and merge it to main.`,
			"Make sure AGENTS.md says how to build, test and verify the project: every session reads it.",
			"File work as kata issues (kata create); children labelled acceptance are what the evaluator checks.",
			`Start the loop: roundhouse projects add ${main}, then roundhouse start (roundhouse run follows it in this terminal), or in Tern's Roundhouse block: Add project, then Start.`);
		report({ warnings, next });
		stdout([...done.map((d) => `✓ ${d}`), "", "Next:", ...[...warnings, ...next].map((t, i) => `${i + 1}. ${t}`)].join("\n"));
		return 0;
	} catch (e) {
		if (e === FAILED) return code;
		throw e;
	}
}

// Binds the checkout `here` (of the repo whose main checkout is `main`) to kata project `project` with kata init. kata init
// on a name kata has joins that project: refused when other checkouts use it (its aliases: a folder, or a git remote for a
// repo with one), unless one of them is this repo. A project nobody is bound to is free. Returns null, or why not (starting
// NAME_TAKEN for a taken name); writes nothing when it refuses. `timeout` bounds each kata call (none: no deadline).
export interface BindKataDeps { run: RunCommand; here: string; main: string; env: NodeJS.ProcessEnv; project: string; timeout?: number }
export async function bindKata({ run, here, main, env, project, timeout }: BindKataDeps): Promise<string | null> {
	const known = await run(["kata", "projects", "show", project, "--json"], { cwd: here, env, timeout });
	if (!known.code) {
		let aliases: unknown[];
		try {
			const shown: unknown = JSON.parse(known.out);
			if (!isObject(shown)) throw new Error("not an object");
			aliases = Array.isArray(shown.aliases) ? shown.aliases : [];
		} catch { return `kata projects show ${project} returned unreadable JSON.`; }
		const remotes = (await run(["git", "config", "--get-regexp", "^remote\\..*\\.url$"], { cwd: here, env, timeout })).out.split("\n").map((l) => l.split(" ")[1]).filter(Boolean).map(remoteId);
		const users = aliases.map((a) => {
			const id = isObject(a) && typeof a.alias_identity === "string" ? a.alias_identity : "", path = /^local:\/\/(\/.*)$/.exec(id)?.[1];
			return path ? { name: path, mine: [here, main].some((d) => real(d) === real(path)) } : { name: id, mine: remotes.includes(remoteId(id)) };
		});
		if (users.length && !users.some((u) => u.mine))
			return `${NAME_TAKEN} ${project}, used by ${users.map((u) => u.name).join(", ")}. Sharing a name shares one issue queue.`;
	} else if (!kataNotFound(known)) return `kata projects show ${project} failed: ${known.err || known.out}`;
	const r = await run(["kata", "init", "--project", project], { cwd: here, env, timeout });
	return r.code ? `kata init failed: ${r.err || r.out}` : null;
}
