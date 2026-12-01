// roundhouse init: sets up the working tree it runs in for the loop. Binds kata (kata init, which writes .kata.toml and
// .gitignore; init itself writes neither) and writes .roundhouse.json where missing (its check, a $10 per issue and $50 per
// run budget, and push false in a repo with no remote; each said in its report, which src/project.js picks for the block). Links
// .omp/extensions/kata.js (kata's contract in every omp prompt; kept out of git through .git/info/exclude, and the loop
// links it into each worktree) and, user-level, every prompt in prompts/: /roundhouse-next, which every session starts
// with, and the commands you run yourself (a project's .omp/commands/<name>.md overrides one), to this tool so every
// repo runs the current version. Outside the repo it also adds the loop's board
// lanes for the project to tern-kata's lanes.toml (lanesFile in src/core.js: macOS ~/Library/Application Support/tern-kata/,
// Linux $XDG_CONFIG_HOME or ~/.config/tern-kata/, Windows %APPDATA%\tern-kata\) when neither kata
// nor that file has them, under flock(2) on lanes.toml.lock beside it, so concurrent inits keep each other's entries.
// Never overwrites a file; a link that points nowhere (the tool moved) or at a file whose content differs from the tool's is relinked.
// On Windows a link is placed as src/links.js does (a copy where the system refuses a symlink), and a copy of its own
// whose source changed is refreshed. For a publish "pr" project it also
// reports gh's setup (prFindings), each problem as a step. Run it on a branch, then commit
// what it wrote. Before kata init it asks kata about the name: one kata project is one issue queue, shared by every
// checkout bound to it, so a name another checkout already uses is refused (NAME_TAKEN, nothing written; --project picks
// another), and a .kata.toml naming a project this machine's kata lacks is refused with how to create it.
// main(deps) (argv as after `roundhouse`) returns the exit code, printing through stdout/stderr; its commands run in
// cwd with env through run, HOME and PATH (the tools it looks for) are env's and platform is the OS, so tests run it in-process
// (symlink: fs.symlinkSync or a stand-in, as src/links.js takes it). flock(file)
// takes the lanes.toml lock as verify's fileLock does (asked once, without waiting; { code: 75 } while another holds it).
// With neither lockf nor flock on PATH (on Windows, no powershell) it refuses before changing anything, as the loop's startup does.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { CONFIG, DEFAULTS, KATA_EXT, atomicWrite, excludeFromGit, kataNotFound, lanesFile, loadConfig, lockTool, missingProject, noLockTool, noMain, ompAgentDir, prFindings, readJson, readJsonSafe, remoteId, sameContent, toolFindings, userConfigFile } from "./core.js";
import { runCommand } from "./command.js";
import { fileLock } from "./verify.js";
import { ownCopy, place, refreshCopy } from "./links.js";

const usage = "usage: roundhouse init [--check <command>] [--project <name>] [--worktrees <path>]";
const tool = resolve(import.meta.dir, "..");
const FAILED = Symbol("failed");
// The budget a .roundhouse.json init creates starts with (the built-in default stays no limit).
const NEW_BUDGET = { issue: 10, run: 50 };
// How init's refusal of a name another checkout uses starts: src/project.js tells the block by it which field to ask again.
export const NAME_TAKEN = "kata already has a project named";
const real = (p) => { try { return realpathSync(p); } catch { return p; } };

export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, flock = fileLock, stdout = console.log, stderr = console.error, platform = process.platform, symlink = symlinkSync, report = () => {} }) {
	// A refusal says what this run left on disk, so a rerun (or a cleanup) starts from what's really there.
	const wrote = [];
	let code = 0;
	const fail = (text, c = 1) => { stderr(c === 1 ? `${text} ${wrote.length ? `Left on disk: ${wrote.join(", ")}.` : "Nothing changed."}` : text); code = c; throw FAILED; };
	try {
		const opts = {};
		const args = argv.slice(1);
		for (let i = 0; i < args.length; i++) {
			const key = { "--check": "check", "--project": "project", "--worktrees": "worktrees" }[args[i]];
			if (args[i] === "--help" || args[i] === "-h") { stdout(usage); return 0; }
			if (key === "check" && args[i + 1] !== undefined && !args[i + 1].trim()) fail("--check must be a command, not blank.");
			if (!key || !args[i + 1] || args[i + 1].startsWith("--")) fail(usage, 2); // `--check --project x` is a mistake, not a check
			opts[key] = args[++i];
		}

		const top = await run(["git", "rev-parse", "--show-toplevel"], { cwd, env });
		if (top.code) fail("Run roundhouse init inside a git repository.");
		const here = top.out;
		const common = (await run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, env })).out;
		if (!isAbsolute(here) || !isAbsolute(common)) fail(`git rev-parse printed no path (${JSON.stringify(here)}, ${JSON.stringify(common)}); run roundhouse init again.`);
		const main = dirname(common);
		// warnings: what's wrong with this machine or repo (each with its fix); next: the steps every setup ends with.
		// Printed as one numbered "Next:" list; `report` gets them apart, for the Tern block's Set up.
		const done = [], warnings = [], next = [];

		const which = (name) => Bun.which(name, { PATH: env.PATH ?? "" });
		const tools = toolFindings({ version: Bun.version, path: process.execPath }, which);
		if (tools.some((f) => f.data.name === "kata" && f.status === "fail")) fail("kata isn't on PATH: install it first.");
		if (!lockTool(which, platform)) fail(noLockTool(platform).join(". "));
		warnings.push(...tools.filter((f) => f.status === "fail").map((f) => f.next));
		// The loop's trunk is the branch named main; say so now rather than at the first landing.
		if ((await run(["git", "rev-parse", "--verify", "--quiet", "refs/heads/main"], { cwd: here, env })).code) {
			const branch = (await run(["git", "symbolic-ref", "--short", "-q", "HEAD"], { cwd: here, env })).out || null;
			const hasCommits = !(await run(["git", "rev-parse", "--verify", "--quiet", "HEAD"], { cwd: here, env })).code;
			warnings.push(noMain(branch, hasCommits).join(" "));
		}
		// A rerun keeps existing files, so a flag that differs from them would be silently ignored: refuse instead.
		const kept = readJson(join(here, CONFIG), null);
		// The worktrees a project file that leaves them out gets: the user config's, else the built-in default.
		const globalWorktrees = readJsonSafe(userConfigFile(env), {})?.worktrees ?? DEFAULTS.worktrees;
		let keptProject;
		if (opts.project && existsSync(join(here, ".kata.toml")))
			try { keptProject = Bun.TOML.parse(readFileSync(join(here, ".kata.toml"), "utf8")).project?.name; } catch (e) { fail(`can't read .kata.toml: ${e.message}`); }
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

		// kata: the project this repo's issues live in.
		const show = (name) => run(["kata", "projects", "show", name, "--json"], { cwd: here, env });
		if (existsSync(join(here, ".kata.toml"))) done.push("kept .kata.toml");
		else {
			const project = opts.project ?? basename(main).toLowerCase();
			// kata init on a name kata has joins that project: refuse it when other checkouts use it (its aliases: a folder,
			// or a git remote for a repo with one), unless one of them is this repo. A project nobody is bound to is free.
			const known = await show(project);
			if (!known.code) {
				let aliases;
				try { aliases = JSON.parse(known.out).aliases ?? []; } catch { fail(`kata projects show ${project} returned unreadable JSON.`); }
				const remotes = (await run(["git", "config", "--get-regexp", "^remote\\..*\\.url$"], { cwd: here, env })).out.split("\n").map((l) => l.split(" ")[1]).filter(Boolean).map(remoteId);
				const users = aliases.map((a) => {
					const id = a.alias_identity ?? "", path = /^local:\/\/(\/.*)$/.exec(id)?.[1];
					return path ? { name: path, mine: [here, main].some((d) => real(d) === real(path)) } : { name: id, mine: remotes.includes(remoteId(id)) };
				});
				if (users.length && !users.some((u) => u.mine))
					fail(`${NAME_TAKEN} ${project}, used by ${users.map((u) => u.name).join(", ")}. Sharing a name shares one issue queue. Run again with --project <another name>.`);
			} else if (!kataNotFound(known)) fail(`kata projects show ${project} failed: ${known.err || known.out}`);
			const r = await run(["kata", "init", "--project", project], { cwd: here, env });
			if (r.code) fail(`kata init failed: ${r.err || r.out}`);
			wrote.push(".kata.toml (kata init)");
			done.push(`bound kata project ${project} (.kata.toml)`);
		}
		let proj;
		try { proj = Bun.TOML.parse(readFileSync(join(here, ".kata.toml"), "utf8")).project?.name; } catch (e) { fail(`can't read .kata.toml: ${e.message}`); }
		if (!proj) fail(".kata.toml names no [project] name: can't seed the board lanes.");
		const shown = await show(proj);
		if (shown.code && kataNotFound(shown)) { const m = missingProject(proj); fail(`${m.text} ${m.next}`); }
		if (shown.code) fail(`kata projects show ${proj} failed: ${shown.err || shown.out}`);
		let info;
		try { info = JSON.parse(shown.out).project; } catch { fail(`kata projects show ${proj} returned unreadable JSON.`); }
		if (!info?.uid) fail(`kata projects show ${proj} returned no uid.`);

		if (hasConfig) done.push(`kept ${CONFIG}`);
		else {
			// A new project starts with a spend limit, and with no push where there's nowhere to push (every landing would record a failed one).
			const noRemote = !(await run(["git", "remote"], { cwd: here, env })).out.trim();
			writeFileSync(join(here, CONFIG), JSON.stringify({ check, ...(opts.worktrees && opts.worktrees !== globalWorktrees && { worktrees: opts.worktrees }), budget: NEW_BUDGET, ...(noRemote && { push: false }) }, null, "\t") + "\n");
			wrote.push(CONFIG);
			done.push(`wrote ${CONFIG} (check: ${check})`, `budget: $${NEW_BUDGET.issue} per issue, $${NEW_BUDGET.run} per run (change it in ${CONFIG} or the block's settings)`);
			if (noRemote) done.push("push: off (this repo has no remote)");
		}
		let config;
		try { config = loadConfig(here, env); } catch (e) { fail(e.message); }
		// publish "pr": gh's setup, each problem a step (and the approvals note a line of what's there).
		if (config.publish === "pr")
			for (const f of await prFindings({ run, cwd: here, env, which }))
				if (f.status === "ok") done.push(f.text); else warnings.push(f.next ? `${f.text} ${f.next}` : f.text);

		// Board lanes: tern-kata reads project.metadata['tern.lanes'], then the machine lanes.toml table keyed by
		// the project's uid. Seed the loop's lanes only where neither exists; never touch a table that's there.

		if (info.metadata?.["tern.lanes"]) done.push(`kept the shared board lanes of ${proj}`);
		else {
			const lanes = lanesFile(platform, env);
			if (!lanes) fail("APPDATA isn't set: can't place tern-kata's board lanes file.");
			const lockFile = `${lanes}.lock`;
			// Held through the read and the write, so concurrent inits each append to the file the other left. Asked
			// every 200 ms for up to 30 s; the kernel frees it however init ends.
			mkdirSync(dirname(lanes), { recursive: true });
			let hold;
			for (const deadline = Date.now() + 30_000; ; await Bun.sleep(200)) {
				try { hold = await flock(lockFile); } catch (e) { fail(`can't open ${lockFile}: ${e.message}`); }
				if (hold.code !== 75 || Date.now() >= deadline) break;
			}
			if (hold.code !== 0) fail(`couldn't lock ${lockFile}: ${hold.error ?? `${lockTool(which, platform)} exited ${hold.code}.`} ${lanes} left untouched.`);
			try {
				let text = "";
				try { text = readFileSync(lanes, "utf8"); } catch (e) { if (e.code !== "ENOENT") fail(`can't read ${lanes}: ${e.message}`); }
				const parse = (t) => { try { return Bun.TOML.parse(t); } catch (e) { fail(`${lanes} isn't valid TOML, left untouched: ${e.message}`); } };
				// The trailing newline surfaces a header cut off at EOF that some parsers accept.
				const table = parse(text + "\n");
				if (table[info.uid]) done.push(`kept the board lanes of ${proj} in ${lanes}`);
				else {
					const labels = JSON.stringify(["needs-human", "generating", "evaluating", "needs-review", "needs-work"]).replaceAll(",", ", ");
					const sep = !text ? "" : text.endsWith("\n\n") ? "" : text.endsWith("\n") ? "\n" : "\n\n";
					const next = `${text}${sep}[${JSON.stringify(info.uid)}]\nname = ${JSON.stringify(info.name ?? proj)}\nlabels = ${labels}\n`;
					parse(next);
					atomicWrite(lanes, next);
					done.push(`added board lanes for ${proj} to ${lanes}`);
				}
			} finally { hold.release(); }
		}

		const link = (src, dest) => {
			let st = null;
			try { st = lstatSync(dest); } catch {}
			let old = null;
			if (st) {
				if (!st.isSymbolicLink()) {
					if (!ownCopy(dest, env) || sameContent(dest, src)) return done.push(`kept ${dest}`);
					refreshCopy(src, dest, env);
					return done.push(`refreshed ${dest} from ${src} (roundhouse's copy: this system refuses symlinks)`);
				}
				old = readlinkSync(dest);
				if (sameContent(dest, src)) return done.push(`kept ${dest}`);
			}
			if (st) rmSync(dest, { force: true });
			mkdirSync(dirname(dest), { recursive: true });
			// The prompts are links under HOME, shared by every repo's init: a concurrent init can make one between the
			// lstat and here. Its link is to this same tool, so it is kept.
			let how;
			try { how = place(src, dest, { platform, env, symlink }); } catch (e) { if (e.code === "EEXIST") return done.push(`kept ${dest}`); throw e; }
			done.push(how === "copy" ? `copied ${src} to ${dest} (this system refuses symlinks; init refreshes the copy when the tool's file changes)`
				: old === null ? `linked ${dest} → ${src}` : `relinked ${dest} → ${src} (was ${old})`);
		};
		link(join(tool, "omp/kata.js"), join(here, KATA_EXT));
		excludeFromGit(common, [KATA_EXT]);
		if (!lstatSync(join(here, KATA_EXT)).isSymbolicLink() && !ownCopy(join(here, KATA_EXT), env)) warnings.push(`Replace ${KATA_EXT} with roundhouse's: git rm it, then rerun roundhouse init.`);
		const agentDir = ompAgentDir(env);
		for (const name of readdirSync(join(tool, "prompts")).filter((n) => n.endsWith(".md")).sort()) {
			if (existsSync(join(here, ".omp/commands", name))) done.push(`kept .omp/commands/${name} (this project's own /${name.slice(0, -3)})`);
			else link(join(tool, "prompts", name), join(agentDir, "prompts", name));
		}

		const lock = readJson(join(here, CONFIG)).lock;
		if (lock && !existsSync(resolve(here, lock))) warnings.push(`${CONFIG} names lock ${lock}, which doesn't exist yet.`);
		next.push("Commit .kata.toml, .gitignore and .roundhouse.json on a branch and merge it to main.",
			"Make sure AGENTS.md says how to build, test and verify the project: every session reads it.",
			"File work as kata issues (kata create); children labelled acceptance are what the evaluator checks.",
			`Start the loop from Tern's Roundhouse block: Add project (${main}), then Start.`);
		report({ warnings, next });
		stdout([...done.map((d) => `✓ ${d}`), "", "Next:", ...[...warnings, ...next].map((t, i) => `${i + 1}. ${t}`)].join("\n"));
		return 0;
	} catch (e) {
		if (e === FAILED) return code;
		throw e;
	}
}
