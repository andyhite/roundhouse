// A project's setup: its kata project, its main branch and its remote, as init, doctor and the loop read them.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG } from "../config/load.ts";

// What's wrong when refs/heads/main is missing (the loop's trunk is the branch named main), and the one step: [text, next].
// With commits the trunk is renamed, never a second one made beside it (each landing would push a new main to the
// remote that the team's trunk never sees); `branch` is the branch HEAD is on (null: detached).
export const noMain = (branch, hasCommits) => hasCommits
	? ["there's no main branch: the loop publishes to main.", `Rename the trunk: git branch -m ${branch ?? "<trunk>"} main, then make main the default branch on the remote.`]
	: ["this repo has no commits yet: the loop builds from main.", "Make a first commit on main."];

// A remote URL as kata names a repo: github.com/owner/repo for git@github.com:owner/repo.git, https://… or ssh://….
export const remoteId = (url) => url.trim().toLowerCase().replace(/^[a-z+]+:\/\//, "").replace(/^[^@/]+@/, "").replace(/^([^/:]+):/, "$1/").replace(/\.git$/, "").replace(/\/+$/, "");

// `kata projects show <name> --json`'s answer when kata has no such project (kata 0.24: exit 4, error.kind not_found).
export function kataNotFound(r) {
	try { return JSON.parse(r.err || r.out).error?.kind === "not_found"; } catch { return false; }
}

// What init and doctor say when .kata.toml names a project this machine's kata lacks (a fresh clone of someone's repo).
export const missingProject = (name) => ({ text: `.kata.toml names the kata project ${name}, which this machine's kata doesn't have.`, next: `Create it: kata projects create ${name}, then Set up again.` });

// Why the loop can't start from this repo, or null: it builds from main and lands on it, and roundhouse verify and merge read the
// check committed on main, so a main without .roundhouse.json would give paid sessions whose work can't land. git(argv) is the
// caller's command runner ({ code }); the loop's startup and --dry-run (so the block's Start preview) say it in these words.
export async function trunkRefusal(git) {
	if ((await git(["git", "rev-parse", "--verify", "--quiet", "refs/heads/main"])).code) return "there's no main branch: the loop builds from main and lands on it. Rename the trunk to main (git branch -m <current> main).";
	if ((await git(["git", "cat-file", "-e", `refs/heads/main:${CONFIG}`])).code) return `${CONFIG} isn't committed on main: commit the setup files (${CONFIG}, .kata.toml, .gitignore) and merge them to main, then Start.`;
	return null;
}

// The kata project a checkout is bound to: .kata.toml's [project] name in dir (kata finds its project from there), or null.
export function kataProject(dir) {
	try { return Bun.TOML.parse(readFileSync(join(dir, ".kata.toml"), "utf8")).project?.name || null; } catch { return null; }
}
