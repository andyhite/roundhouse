// roundhouse cleanup [--dry-run] [--remote] [--json]: removes the leftovers of closed issues and worktree tasks that
// `roundhouse doctor` reports as safe (src/projects/leftovers.ts is the one reading): a worktree whose folder is gone or whose HEAD is in main with
// nothing uncommitted, then local branches in main, and with --remote the publish remote's branches in main (the one
// thing that touches a remote; without it they are skipped, with the hint). Everything else (unsafe, unknown, a folder
// git doesn't know, a stash) is listed as left alone with doctor's reason and never touched.
// One line per action with its outcome; a failed action doesn't stop the rest (exit 1 at the end); --dry-run prints
// what would be done and changes nothing. --json prints one object { ok, dryRun, actions, skipped, leftAlone } instead.
// It is the human's: under ROUNDHOUSE_MANAGED=1 (a loop's session) it refuses before reading anything.
// main(deps) as src/projects/doctor.ts's: argv as after `roundhouse`, commands through run; returns the exit code (0 done, 1 a
// refusal or a failed action, 2 usage).
import { dirname } from "node:path";
import { runCommand } from "../runtime/command.ts";
import { loadConfig } from "../config/load.ts";
import { listLeftovers } from "./leftovers.ts";
import { messageOf } from "./setup.ts";
import type { CliDeps } from "./setup.ts";

const usage = `usage: roundhouse cleanup [--dry-run] [--remote] [--json]
  Remove the worktrees and branches of closed issues that roundhouse doctor lists as safe: worktrees whose folder is
  gone or whose HEAD is in main with nothing uncommitted, and local branches in main. --remote also deletes the
  remote's branches that are in main. Stashes, unknown folders and anything not safe are left alone. --dry-run
  changes nothing. Exits 1 when an action failed.`;

export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, stdout = console.log, stderr = console.error }: CliDeps): Promise<number> {
	const args = argv.slice(1);
	if (args.includes("--help") || args.includes("-h")) { stdout(usage); return 0; }
	if (args.some((a) => !["--dry-run", "--remote", "--json"].includes(a))) { stderr(usage); return 2; }
	const [dryRun, remote, json] = ["--dry-run", "--remote", "--json"].map((f) => args.includes(f));
	if (env.ROUNDHOUSE_MANAGED === "1") { stderr("roundhouse cleanup is the human's: it refuses in a loop's session (ROUNDHOUSE_MANAGED=1). Nothing changed."); return 1; }
	const refuse = (why: string) => { stderr(`${why} Nothing changed.`); return 1; };

	const git = (dir: string, ...a: string[]) => run(["git", ...a], { cwd: dir, env, timeout: 30_000 });
	const top = await git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir");
	if (top.code) return refuse(`not inside a git repository (${top.err || top.code}).`);
	const root = dirname(top.out);
	if ((await git(root, "rev-parse", "--verify", "--quiet", "refs/heads/main")).code) return refuse("there's no main branch.");
	let config;
	try { config = loadConfig(root, env); } catch (e) { return refuse(`${root}/.roundhouse.json: ${messageOf(e)}`); }
	const which = (name: string) => Bun.which(name, { PATH: env.PATH ?? "" });
	const found = await listLeftovers({ root, worktrees: config.worktrees, git, run, env, which });
	if (!found.items) return refuse(found.unknown);

	interface Action { what: string; cmd: string[] }
	const worktrees: Action[] = [], branches: Action[] = [], remotes: Action[] = [], skipped: string[] = [], leftAlone: string[] = [];
	const leftWorktrees = found.items.flatMap((i) => (i.data?.kind === "worktree" && i.data.safe !== true ? [i.data] : []));
	for (const { text, data } of found.items) {
		if (data?.kind === "worktree" && data.safe === true) worktrees.push({ what: `worktree ${data.path}`, cmd: ["git", "worktree", "remove", data.path] });
		else if (data?.kind === "branch" && data.safe === true) {
			if (data.remote) {
				const what = `remote branch ${data.remote}/${data.name}`, cmd = ["git", "push", data.remote, "--delete", data.name];
				if (remote) remotes.push({ what, cmd }); else skipped.push(`${what} of ${data.owner} is in main: pass --remote to delete it.`);
			} else {
				// git refuses to delete a branch some worktree has checked out: when that worktree stays, so does the branch
				const held = leftWorktrees.find((w) => w.branch === data.name);
				if (held) leftAlone.push(`branch ${data.name} of ${data.owner} is in main, but it is checked out in ${held.path}, which is left alone.`);
				// -D: doctor proved it is in main; -d would judge by the checked-out branch instead and could refuse
				else branches.push({ what: `branch ${data.name}`, cmd: ["git", "branch", "-D", data.name] });
			}
		} else leftAlone.push(text);
	}

	// Worktrees first: a branch is free to delete only once its worktree is gone.
	const actions = [];
	const queue = [...worktrees.map((a) => ({ verb: "remove", past: "removed", a })), ...branches.map((a) => ({ verb: "delete", past: "deleted", a })), ...remotes.map((a) => ({ verb: "delete", past: "deleted", a }))];
	for (const { verb, past, a } of queue) {
		let outcome = "would", error: string | null = null;
		if (!dryRun) {
			const r = await run(a.cmd, { cwd: root, env, timeout: 60_000 });
			if (r.code) { outcome = "failed"; error = r.err || r.out || `status ${r.code}`; } else outcome = "done";
		}
		actions.push({ action: `${verb} ${a.what}`, outcome, ...(error ? { error } : {}), command: a.cmd.join(" ") });
		if (!json) stdout(outcome === "would" ? `would ${verb} ${a.what}` : outcome === "done" ? `${past} ${a.what}` : `failed to ${verb} ${a.what}: ${error}`);
	}
	const failed = actions.filter((a) => a.outcome === "failed").length;
	if (json) stdout(JSON.stringify({ ok: !failed, dryRun, actions, skipped, leftAlone }, null, 2));
	else {
		for (const s of skipped) stdout(`skipped: ${s}`);
		for (const l of leftAlone) stdout(`left alone: ${l}`);
		if (!actions.length && !skipped.length && !leftAlone.length) stdout("Nothing to clean up.");
	}
	return failed ? 1 : 0;
}
