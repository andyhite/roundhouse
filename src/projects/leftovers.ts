// What closed issues and worktree tasks left behind in a repo: worktrees, branches and stashes. The one reading
// `roundhouse doctor` reports and `roundhouse cleanup` acts on, so the two never disagree on what is safe. A worktree
// task's (src/loop/tasks.ts) are its branch roundhouse/task-<name> and the worktree <worktrees>/.task-<name> holding it (a
// failed run's, kept for reading until the task's next run), judged as a closed issue's are.
// listLeftovers({ root, worktrees, git, run, env, which }) -> { unknown } (why they can't be listed) or { items }, each
// { text, next, data }; data.safe is true (in main, nothing uncommitted), false (commits main lacks, uncommitted
// changes) or null (couldn't tell); folders and stashes carry no safe. data.owner says whose ("closed issue <id>", or
// "task <name>" with data.issue null). Read-only: git (through `git`) and `kata list --status closed` (through `run`).
import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { isObject } from "../config/load.ts";
import type { CommandResult, RunCommand } from "../runtime/command.ts";

// What each leftover carries as data (see the contract above); doctor prints it as JSON and cleanup acts on the safe ones.
export type LeftoverData =
	| { kind: "worktree"; issue: string | null; owner: string; path: string; branch: string | null; head: string | null; safe: boolean | null; reason?: "commits" | "uncommitted" }
	| { kind: "folder"; path: string; issue: string | null }
	| { kind: "branch"; issue: string | null; owner: string; name: string; remote: string | null; sha: string; safe: boolean | null }
	| { kind: "stash"; issue: string; ref: string };
export interface Leftover { text: string; next: string | null; data: LeftoverData | null }
export type Leftovers = { unknown: string; items?: undefined } | { unknown?: undefined; items: Leftover[] };
export interface LeftoverDeps {
	root: string;
	worktrees: string;
	git: (dir: string, ...argv: string[]) => Promise<CommandResult>;
	run: RunCommand;
	env: NodeJS.ProcessEnv;
	which: (name: string) => string | null;
}

// What a safe worktree or branch's next step adds: the one command that does all of them.
export const CLEANUP_HINT = "Or every safe leftover at once: roundhouse cleanup";
export const CLEANUP_REMOTE_HINT = "Or every safe leftover at once, remote branches too: roundhouse cleanup --remote";

export async function listLeftovers({ root, worktrees, git, run, env, which }: LeftoverDeps): Promise<Leftovers> {
	if (!which("kata")) return { unknown: "kata isn't on PATH: which issues are closed can't be read, so leftovers can't be listed." };
	const r = await run(["kata", "list", "--status", "closed", "--limit", "0", "--json"], { cwd: root, env, timeout: 30_000 });
	let issues: unknown = null;
	try { const parsed: unknown = JSON.parse(r.out); issues = isObject(parsed) ? parsed.issues : null; } catch {}
	if (r.code || !Array.isArray(issues)) return { unknown: `kata list --status closed failed, so leftovers can't be listed: ${r.err || r.out || r.code}` };
	// A closed issue's id names its worktree folder; its branch is work.branch, or the name a session makes (roundhouse/<id>; build-loop/<id> from before the rename)
	const ids = new Set<string>(), byBranch = new Map<string, string>();
	for (const i of issues) {
		if (!isObject(i) || typeof i.short_id !== "string") continue;
		ids.add(i.short_id);
		const recorded = isObject(i.metadata) ? i.metadata["work.branch"] : undefined;
		for (const b of [`roundhouse/${i.short_id}`, `build-loop/${i.short_id}`, recorded]) if (typeof b === "string" && b && b !== "main") byBranch.set(b, i.short_id);
	}
	const q = (s: string) => (/^[\w@%+=:,./{}-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);
	const inMain = async (ref: string) => (await git(root, "merge-base", "--is-ancestor", ref, "main")).code; // 0 in main, 1 not, else couldn't tell
	const items: Leftover[] = [];
	const leftover = (text: string, next: string | null, data: LeftoverData | null) => items.push({ text, next, data });

	const wtDir = resolve(root, worktrees);
	const listed = (await git(root, "worktree", "list", "--porcelain")).out.split("\n\n").filter(Boolean).map((b) => {
		const l = b.split("\n");
		return { path: l[0].replace(/^worktree /, ""), head: l.find((x) => x.startsWith("HEAD "))?.slice(5) ?? null, branch: l.find((x) => x.startsWith("branch refs/heads/"))?.slice(18) ?? null };
	});
	const taskOf = (branch: string | null) => /^roundhouse\/task-([a-z0-9-]+)$/.exec(branch ?? "")?.[1] ?? null; // tasks.ts taskBranch
	for (const w of listed) {
		const id = dirname(w.path) === wtDir ? basename(w.path) : null;
		const task = id === `.task-${taskOf(w.branch)}` ? taskOf(w.branch) : null; // a headless task's (detached) is no leftover
		if (!task && (!id || !ids.has(id))) continue; // not a session's worktree, or its issue is open: the next session reuses it
		const owner = task ? `task ${task}` : `closed issue ${id}`;
		const data = { kind: "worktree" as const, issue: task ? null : id, owner, path: w.path, branch: w.branch, head: w.head };
		const gone = `${w.path} is the worktree of ${owner}`;
		if (!existsSync(w.path)) { leftover(`${gone}, but its folder is gone and git still lists it.`, `git worktree prune\n${CLEANUP_HINT}`, { ...data, safe: true }); continue; }
		const head = w.head ?? "", anc = await inMain(head), dirty = (await git(w.path, "status", "--porcelain")).out;
		if (anc === 0 && !dirty) leftover(`${gone}: safe to remove, its HEAD ${head.slice(0, 12)} is in main and nothing is uncommitted.`, `git worktree remove ${q(w.path)}\n${CLEANUP_HINT}`, { ...data, safe: true });
		else if (anc === 1) leftover(`${gone}: not safe to remove, its HEAD ${head.slice(0, 12)} has commits main lacks.`, `See them: git -C ${q(w.path)} log --oneline main..HEAD\nWhen they're merged or not wanted: git worktree remove ${q(w.path)}`, { ...data, safe: false, reason: "commits" });
		else if (anc === 0) leftover(`${gone}: not safe to remove, it has uncommitted changes.`, `See them: git -C ${q(w.path)} status`, { ...data, safe: false, reason: "uncommitted" });
		else leftover(`${gone}: couldn't tell whether its HEAD is in main.`, null, { ...data, safe: null });
	}
	// Folders under the worktrees path that git doesn't list: what an older tool left, or a worktree git already pruned.
	const known = new Set(listed.map((w) => w.path));
	for (const e of existsSync(wtDir) ? readdirSync(wtDir, { withFileTypes: true }) : []) {
		const path = join(wtDir, e.name);
		if (e.isDirectory() && !known.has(path)) leftover(`${path} is a folder git doesn't know as a worktree${ids.has(e.name) ? `; its issue ${e.name} is closed` : ""}.`, `Look inside, and when nothing in it is wanted: rm -r ${q(path)}`, { kind: "folder", path, issue: ids.has(e.name) ? e.name : null });
	}

	// Local branches and the publish remote's remote-tracking branches (as of the last fetch: never fetches).
	const remote = (await git(root, "config", "branch.main.remote")).out || "origin";
	const prefix = `refs/remotes/${remote}/`;
	const refs = await git(root, "for-each-ref", "--format=%(objectname) %(refname)", "refs/heads", `${prefix}roundhouse`);
	if (refs.code) leftover(`couldn't list branches: ${refs.err || refs.code}`, null, null);
	for (const line of refs.code ? [] : refs.out.split("\n").filter(Boolean)) {
		const [sha, ref] = line.split(" ");
		const isRemote = ref.startsWith(prefix), name = ref.slice(isRemote ? prefix.length : "refs/heads/".length), id = byBranch.get(name), task = taskOf(name);
		if (!id && !task) continue;
		const owner = id ? `closed issue ${id}` : `task ${task}`;
		const shown = isRemote ? `${remote}/${name}` : name, data = { kind: "branch" as const, issue: id ?? null, owner, name, remote: isRemote ? remote : null, sha };
		const had = `${isRemote ? "remote branch" : "branch"} ${shown} belongs to ${owner}`, anc = await inMain(sha);
		if (anc === 0) leftover(`${had}: safe to delete, it is in main.`, `${isRemote ? `git push ${q(remote)} --delete ${q(name)}` : `git branch -d ${q(name)}`}\n${isRemote ? CLEANUP_REMOTE_HINT : CLEANUP_HINT}`, { ...data, safe: true });
		else if (anc === 1) leftover(`${had}: not safe to delete, it has commits main lacks.`, `See them: git log --oneline main..${q(shown)}`, { ...data, safe: false });
		else leftover(`${had}: couldn't tell whether it is in main.`, null, { ...data, safe: null });
	}

	// A stash a session left (finalize names it for the run); one for a closed issue is stale.
	for (const line of (await git(root, "stash", "list", "--format=%gd %gs")).out.split("\n")) {
		const m = /^(stash@\{\d+\}) .*roundhouse: (?:generator|evaluator) (\S+) left these on /.exec(line);
		if (m && ids.has(m[2])) leftover(`${m[1]} holds uncommitted changes a session left for closed issue ${m[2]}.`, `See them: git stash show -p ${m[1]}\nWhen not wanted: git stash drop ${m[1]}`, { kind: "stash", issue: m[2], ref: m[1] });
	}
	return { items };
}
