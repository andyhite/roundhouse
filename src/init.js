// build-loop init: sets up the working tree it runs in for the loop. Binds kata (kata init) and
// writes the loop's files where they're missing: .build-loop.json and .omp/extensions/kata.js
// (kata's contract in every omp prompt). /build-loop-next, the prompt every session starts with, is
// one user-level omp prompt linked to this tool; a project's .omp/commands/build-loop-next.md overrides it.
// Never overwrites a file. Run it on a branch, then commit what it wrote.
import { copyFileSync, existsSync, lstatSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { CONFIG, loadConfig, readJson } from "./core.js";

const usage = "usage: build-loop init [--check <command>] [--project <name>] [--worktrees <path>]";
const tool = resolve(import.meta.dir, "..");
const fail = (text, code = 1) => { console.error(text); process.exit(code); };

const opts = {};
const argv = process.argv.slice(3);
for (let i = 0; i < argv.length; i++) {
	const key = { "--check": "check", "--project": "project", "--worktrees": "worktrees" }[argv[i]];
	if (argv[i] === "--help" || argv[i] === "-h") { console.log(usage); process.exit(0); }
	if (!key || !argv[i + 1]) fail(usage, 2);
	opts[key] = argv[++i];
}

const git = (...a) => Bun.spawnSync(["git", ...a], { stdout: "pipe", stderr: "pipe" });
const top = git("rev-parse", "--show-toplevel");
if (top.exitCode) fail("Run build-loop init inside a git repository.");
const here = top.stdout.toString().trim();
const main = dirname(git("rev-parse", "--path-format=absolute", "--git-common-dir").stdout.toString().trim());
const done = [], todo = [];

const missing = ["git", "jq", "kata", "tern", "omp"].filter((b) => !Bun.which(b));
if (missing.includes("kata")) fail("kata isn't on PATH: install it first.");
if (missing.length) todo.push(`Install ${missing.join(", ")}: the loop needs ${missing.length === 1 ? "it" : "them"}.`);
// The check is the one thing the loop can't guess; ask for it before changing anything.
const hasConfig = existsSync(join(here, CONFIG));
const check = hasConfig ? null : opts.check ?? (existsSync(join(here, "scripts/check")) ? "scripts/check" : null);
if (!hasConfig && !check) fail(`Pass --check '<command>': the command that passes (exit 0) when the project builds and its tests pass. ${usage}`, 2);

// kata: the project this repo's issues live in.
if (existsSync(join(here, ".kata.toml"))) done.push("kept .kata.toml");
else {
	const project = opts.project ?? basename(main).toLowerCase();
	const r = Bun.spawnSync(["kata", "init", "--project", project], { cwd: here, stdout: "pipe", stderr: "pipe" });
	if (r.exitCode) fail(`kata init failed: ${(r.stderr.toString() || r.stdout.toString()).trim()}`);
	done.push(`bound kata project ${project} (.kata.toml)`);
}

if (hasConfig) done.push(`kept ${CONFIG}`);
else {
	writeFileSync(join(here, CONFIG), JSON.stringify({ check, ...(opts.worktrees && { worktrees: opts.worktrees }), shared: [".evidence"] }, null, "\t") + "\n");
	done.push(`wrote ${CONFIG} (check: ${check})`);
}
try { loadConfig(here); } catch (e) { fail(e.message); }

const kataExt = ".omp/extensions/kata.js";
if (existsSync(join(here, kataExt))) done.push(`kept ${kataExt}`);
else {
	mkdirSync(dirname(join(here, kataExt)), { recursive: true });
	copyFileSync(join(tool, "omp/kata.js"), join(here, kataExt));
	done.push(`wrote ${kataExt}`);
}

const userNext = join(homedir(), ".omp/agent/prompts/build-loop-next.md");
if (existsSync(join(here, ".omp/commands/build-loop-next.md"))) done.push("kept .omp/commands/build-loop-next.md (this project's own /build-loop-next)");
else if (existsSync(userNext) || (() => { try { return lstatSync(userNext).isSymbolicLink(); } catch { return false; } })()) done.push(`kept ${userNext}`);
else {
	mkdirSync(dirname(userNext), { recursive: true });
	symlinkSync(join(tool, "prompts/build-loop-next.md"), userNext);
	done.push(`linked /build-loop-next: ${userNext} → ${join(tool, "prompts/build-loop-next.md")}`);
}

const lock = readJson(join(here, CONFIG)).lock;
if (lock && !existsSync(resolve(here, lock))) todo.push(`${CONFIG} names lock ${lock}, which doesn't exist yet.`);
todo.push("Commit .kata.toml, .gitignore, .build-loop.json and .omp/ on a branch and merge it to main.",
	"Make sure AGENTS.md says how to build, test and verify the project: every session reads it.",
	"File work as kata issues (kata create); children labelled acceptance are what the evaluator checks.",
	`Start the loop in a Tern pane in ${main}: build-loop`);
console.log([...done.map((d) => `✓ ${d}`), "", "Next:", ...todo.map((t, i) => `${i + 1}. ${t}`)].join("\n"));
