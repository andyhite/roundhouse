// A project's setup: its kata project, its main branch and its remote, as init, doctor and the loop read them.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG, isObject } from "../config/load.ts";
import type { CommandResult, RunCommand } from "../runtime/command.ts";

// What the commands' main(deps) take: argv as after `roundhouse`, the cwd and env commands run in, the runner, and the printers.
export interface CliDeps {
	argv: string[];
	cwd?: string;
	env?: NodeJS.ProcessEnv;
	run?: RunCommand;
	stdout?: (text: string) => void;
	stderr?: (text: string) => void;
	platform?: NodeJS.Platform;
}

export const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// The [project] name in a .kata.toml's text (throws when it isn't TOML), or null when it names none.
export function tomlProjectName(text: string): string | null {
	const parsed: unknown = Bun.TOML.parse(text);
	const project = isObject(parsed) ? parsed.project : null;
	return isObject(project) && typeof project.name === "string" && project.name ? project.name : null;
}

// What's wrong when refs/heads/main is missing (the loop's trunk is the branch named main), and the one step: [text, next].
// With commits the trunk is renamed, never a second one made beside it (each landing would push a new main to the
// remote that the team's trunk never sees); `branch` is the branch HEAD is on (null: detached).
export const noMain = (branch: string | null, hasCommits: boolean): [text: string, next: string] => hasCommits
	? ["there's no main branch: the loop publishes to main.", `Rename the trunk: git branch -m ${branch ?? "<trunk>"} main, then make main the default branch on the remote.`]
	: ["this repo has no commits yet: the loop builds from main.", "Make a first commit on main."];

// A remote URL as kata names a repo: github.com/owner/repo for git@github.com:owner/repo.git, https://… or ssh://….
export const remoteId = (url: string): string => url.trim().toLowerCase().replace(/^[a-z+]+:\/\//, "").replace(/^[^@/]+@/, "").replace(/^([^/:]+):/, "$1/").replace(/\.git$/, "").replace(/\/+$/, "");

// `kata projects show <name> --json`'s answer when kata has no such project (kata 0.24: exit 4, error.kind not_found).
export function kataNotFound(r: Pick<CommandResult, "out" | "err">): boolean {
	try {
		const answer: unknown = JSON.parse(r.err || r.out);
		return isObject(answer) && isObject(answer.error) && answer.error.kind === "not_found";
	} catch { return false; }
}

// What init and doctor say when .kata.toml names a project this machine's kata lacks (a fresh clone of someone's repo).
export const missingProject = (name: string): { text: string; next: string } => ({ text: `.kata.toml names the kata project ${name}, which this machine's kata doesn't have.`, next: `Create it: kata projects create ${name}, then Set up again.` });

// Why the loop can't start from this repo, or null: it builds from main and lands on it, and roundhouse verify and merge read the
// check committed on main, so a main without .roundhouse/config.json would give paid sessions whose work can't land. git(argv) is the
// caller's command runner ({ code }); the loop's startup and --dry-run (so the block's Start preview) say it in these words.
export async function trunkRefusal(git: (argv: string[]) => Promise<{ code: number }>): Promise<string | null> {
	if ((await git(["git", "rev-parse", "--verify", "--quiet", "refs/heads/main"])).code) return "there's no main branch: the loop builds from main and lands on it. Rename the trunk to main (git branch -m <current> main).";
	if ((await git(["git", "cat-file", "-e", `refs/heads/main:${CONFIG}`])).code) return `${CONFIG} isn't committed on main: commit the setup files (${CONFIG}, .roundhouse/.gitignore, .kata.toml, .gitignore) and merge them to main, then Start.`;
	return null;
}

// The kata project a checkout is bound to: .kata.toml's [project] name in dir (kata finds its project from there), or null.
export function kataProject(dir: string): string | null {
	try { return tomlProjectName(readFileSync(join(dir, ".kata.toml"), "utf8")); } catch { return null; }
}
