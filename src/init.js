// roundhouse init: sets up the working tree it runs in for the loop. Binds kata (kata init) and
// writes .roundhouse.json where it's missing. Links .omp/extensions/kata.js (kata's contract in every
// omp prompt; kept out of git, and the loop links it into each worktree) and the user-level
// /roundhouse-next, the prompt every session starts with (a project's .omp/commands/roundhouse-next.md
// overrides it), to this tool so every repo runs the current version. Never overwrites a file; a link
// that points nowhere (the tool moved) is relinked. Run it on a branch, then commit what it wrote.
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { CONFIG, KATA_EXT, atomicWrite, excludeFromGit, loadConfig, readJson, toolFindings } from "./core.js";
import { runCommand } from "./command.js";

const usage = "usage: roundhouse init [--check <command>] [--project <name>] [--worktrees <path>]";
const tool = resolve(import.meta.dir, "..");
// A refusal says what this run left on disk, so a rerun (or a cleanup) starts from what's really there.
const wrote = [];
const fail = (text, code = 1) => { console.error(code === 1 ? `${text} ${wrote.length ? `Left on disk: ${wrote.join(", ")}.` : "Nothing changed."}` : text); process.exit(code); };

const opts = {};
const argv = process.argv.slice(3);
for (let i = 0; i < argv.length; i++) {
	const key = { "--check": "check", "--project": "project", "--worktrees": "worktrees" }[argv[i]];
	if (argv[i] === "--help" || argv[i] === "-h") { console.log(usage); process.exit(0); }
	if (key === "check" && argv[i + 1] !== undefined && !argv[i + 1].trim()) fail("--check must be a command, not blank.");
	if (!key || !argv[i + 1] || argv[i + 1].startsWith("--")) fail(usage, 2); // `--check --project x` is a mistake, not a check
	opts[key] = argv[++i];
}

// Not Bun.spawnSync: under load it can return exit 0 with no output (roundhouse#3rn5).
const top = await runCommand(["git", "rev-parse", "--show-toplevel"]);
if (top.code) fail("Run roundhouse init inside a git repository.");
const here = top.out;
const common = (await runCommand(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"])).out;
if (!isAbsolute(here) || !isAbsolute(common)) fail(`git rev-parse printed no path (${JSON.stringify(here)}, ${JSON.stringify(common)}); run roundhouse init again.`);
const main = dirname(common);
const done = [], todo = [];

const tools = toolFindings({ version: Bun.version, path: process.execPath });
if (tools.some((f) => f.data.name === "kata" && f.status === "fail")) fail("kata isn't on PATH: install it first.");
todo.push(...tools.filter((f) => f.status === "fail").map((f) => f.next));
// A rerun keeps existing files, so a flag that differs from them would be silently ignored: refuse instead.
const kept = readJson(join(here, CONFIG), null);
let keptProject;
if (opts.project && existsSync(join(here, ".kata.toml")))
	try { keptProject = Bun.TOML.parse(readFileSync(join(here, ".kata.toml"), "utf8")).project?.name; } catch (e) { fail(`can't read .kata.toml: ${e.message}`); }
const ignored = [
	kept && opts.check && opts.check !== kept.check && `--check (${CONFIG} has ${JSON.stringify(kept.check)})`,
	kept && opts.worktrees && opts.worktrees !== (kept.worktrees ?? ".worktrees") && `--worktrees (${CONFIG} has ${JSON.stringify(kept.worktrees ?? ".worktrees")})`,
	keptProject !== undefined && opts.project !== keptProject && `--project (.kata.toml has ${JSON.stringify(keptProject)})`,
].filter(Boolean);
if (ignored.length) fail(`roundhouse init never overwrites existing files, so these flags would be ignored: ${ignored.join(", ")}. Edit the files instead, or drop the flags.`);
// The check is the one thing the loop can't guess; ask for it before changing anything.
const hasConfig = existsSync(join(here, CONFIG));
const check = hasConfig ? null : opts.check ?? (existsSync(join(here, "scripts/check")) ? "scripts/check" : null);
if (!hasConfig && !check) fail(`Pass --check '<command>': the command that passes (exit 0) when the project builds and its tests pass. ${usage}`, 2);

// kata: the project this repo's issues live in.
if (existsSync(join(here, ".kata.toml"))) done.push("kept .kata.toml");
else {
	const project = opts.project ?? basename(main).toLowerCase();
	const r = await runCommand(["kata", "init", "--project", project], { cwd: here });
	if (r.code) fail(`kata init failed: ${r.err || r.out}`);
	wrote.push(".kata.toml (kata init)");
	done.push(`bound kata project ${project} (.kata.toml)`);
}

if (hasConfig) done.push(`kept ${CONFIG}`);
else {
	writeFileSync(join(here, CONFIG), JSON.stringify({ check, ...(opts.worktrees && { worktrees: opts.worktrees }), shared: [".evidence"] }, null, "\t") + "\n");
	wrote.push(CONFIG);
	if (!existsSync(join(here, ".evidence"))) wrote.push(".evidence/");
	mkdirSync(join(here, ".evidence"), { recursive: true }); // there before the first session; the loop also recreates it when missing
	done.push(`wrote ${CONFIG} (check: ${check})`);
}
try { loadConfig(here); } catch (e) { fail(e.message); }

// Board lanes: tern-kata reads project.metadata['tern.lanes'], then the machine lanes.toml table keyed by
// the project's uid. Seed the loop's lanes only where neither exists; never touch a table that's there.
let proj;
try { proj = Bun.TOML.parse(readFileSync(join(here, ".kata.toml"), "utf8")).project?.name; } catch (e) { fail(`can't read .kata.toml: ${e.message}`); }
if (!proj) fail(".kata.toml names no [project] name: can't seed the board lanes.");
const shown = await runCommand(["kata", "projects", "show", proj, "--json"], { cwd: here });
if (shown.code) fail(`kata projects show ${proj} failed: ${shown.err || shown.out}`);
let info;
try { info = JSON.parse(shown.out).project; } catch { fail(`kata projects show ${proj} returned unreadable JSON.`); }
if (!info?.uid) fail(`kata projects show ${proj} returned no uid.`);
if (info.metadata?.["tern.lanes"]) done.push(`kept the shared board lanes of ${proj}`);
else {
	const lanes = join(homedir(), "Library/Application Support/tern-kata/lanes.toml");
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
		mkdirSync(dirname(lanes), { recursive: true });
		atomicWrite(lanes, next);
		done.push(`added board lanes for ${proj} to ${lanes}`);
	}
}

function link(src, dest) {
	let st = null;
	try { st = lstatSync(dest); } catch {}
	if (st && !(st.isSymbolicLink() && !existsSync(dest))) return done.push(`kept ${dest}`);
	if (st) rmSync(dest);
	mkdirSync(dirname(dest), { recursive: true });
	symlinkSync(src, dest);
	done.push(`${st ? "relinked" : "linked"} ${dest} → ${src}`);
}
link(join(tool, "omp/kata.js"), join(here, KATA_EXT));
excludeFromGit(common, [KATA_EXT]);
if (!lstatSync(join(here, KATA_EXT)).isSymbolicLink()) todo.push(`Replace ${KATA_EXT} with roundhouse's: git rm it, then rerun roundhouse init.`);
const agentDir = join(homedir(), ".omp/agent");
if (existsSync(join(here, ".omp/commands/roundhouse-next.md"))) done.push("kept .omp/commands/roundhouse-next.md (this project's own /roundhouse-next)");
else link(join(tool, "prompts/roundhouse-next.md"), join(agentDir, "prompts/roundhouse-next.md"));

const lock = readJson(join(here, CONFIG)).lock;
if (lock && !existsSync(resolve(here, lock))) todo.push(`${CONFIG} names lock ${lock}, which doesn't exist yet.`);
todo.push("Commit .kata.toml, .gitignore and .roundhouse.json on a branch and merge it to main.",
	"Make sure AGENTS.md says how to build, test and verify the project: every session reads it.",
	"File work as kata issues (kata create); children labelled acceptance are what the evaluator checks.",
	`Start the loop from Tern's Roundhouse block: Add project (${main}), then Start.`);
console.log([...done.map((d) => `✓ ${d}`), "", "Next:", ...todo.map((t, i) => `${i + 1}. ${t}`)].join("\n"));
