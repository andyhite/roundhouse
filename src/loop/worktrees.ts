// The loop's worktrees (src/loop/loop.ts): how each session's worktree, the main check's folder and a task's (src/loop/tasks.ts)
// are made and the shared paths linked into them. makeWorktrees(deps) is called once by the loop (and by roundhouse task
// run), which passes the state and effects it uses:
// config, root (the main checkout), common (its git dir), statusDir (the project state dir), wtDir, tool (this checkout of roundhouse), run and must
// (src/loop/loop.ts's commands), syncMain() (src/loop/main-check.ts), warn(text) (a feed warning), and platform, env and symlink,
// with which links are placed (src/integrations/links.ts: on Windows a junction, or a copy where the system refuses a symlink). It
// returns worktree(id), add(wt, commit), linkShared(wt, fresh), pristine(wt, sha) and drift(wt, sha).
import { existsSync, lstatSync, mkdirSync, readlinkSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { KATA_SOURCE, KATA_EXT } from "../runtime/tool-root.ts";
import { commandOut } from "../runtime/command.ts";
import { excludeFromGit, sameContent } from "../runtime/files.ts";
import { ownCopy, place, refreshCopy } from "../integrations/links.ts";
import { readPlan } from "../publish/plan.ts";
import { isObject } from "../config/load.ts";
import type { Must, Run } from "./types.ts";

// The config keys worktrees read: shared paths (globs allowed) and whether omp clones the checkout.
export interface WorktreesConfig { shared: readonly string[]; clone: boolean }
export interface WorktreesDeps {
	config: WorktreesConfig; root: string; common: string; statusDir: string; wtDir: string; tool: string;
	run: Run; must: Must; syncMain: () => Promise<unknown>; warn: (text: string) => void;
	platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; symlink?: typeof symlinkSync;
}
export interface Worktrees {
	worktree(id: string): Promise<string>;
	add(wt: string, commit: string): Promise<void>;
	linkShared(wt: string, fresh?: boolean): Promise<void>;
	pristine(wt: string, sha: string): Promise<void>;
	drift(wt: string, sha: string): Promise<string | null>;
}

export function makeWorktrees({ config, root, common, statusDir, wtDir, tool, run, must, syncMain, warn, platform = process.platform, env = process.env, symlink = symlinkSync }: WorktreesDeps): Worktrees {
	const put = (src: string, dest: string, kind: string) => place(src, dest, { platform, env, symlink, kind });
	// ── worktrees ───────────────────────────────────────────────────────────────────────────────
	// Shared paths (config shared, globs allowed) stay in the main checkout and are symlinked into every
	// worktree. They, .evidence, the kata extension link and a worktrees folder inside the repo stay out of git
	// status via info/exclude. A missing shared path is left for whoever creates it, file or folder:
	// its link dangles until then and is relinked on each launch. .evidence is where a session keeps its evidence,
	// and it's each worktree's own: it goes when the worktree does, after the loop attached what the handoffs cite (src/loop/evidence.ts).
	const glob = (p: string) => /[*?[]/.test(p);
	// Globs are expanded at each launch: a match created after the loop started is linked too.
	const shared = () => config.shared.flatMap((p) => (glob(p) ? [...new Bun.Glob(p).scanSync({ cwd: root, onlyFiles: false, dot: true })] : [p]));
	const inRepo = relative(root, wtDir);
	const wtInRepo = inRepo && !inRepo.startsWith("..") ? inRepo : null;
	excludeFromGit(common, [...config.shared, ".evidence", KATA_EXT, ...(wtInRepo ? [wtInRepo] : [])]);

	// wt, a new linked worktree detached at commit. With config clone (the default) omp makes it as a copy-on-write clone
	// of the main checkout, so ignored files (node_modules, build folders) come along and nothing builds from scratch;
	// omp leaves out .git, other worktrees and untracked .env files. What else the clone carried that is the main
	// checkout's own goes: its .evidence and its copy of the worktrees folder. Where the disk can't clone, omp makes a
	// plain checkout and says so: one warning, and the launch goes on. clone false: a plain git checkout.
	// -f (git): a folder deleted while still registered makes a plain add refuse ("missing but already registered");
	// it overrides only that for this path. omp's add takes that case itself.
	async function add(wt: string, commit: string): Promise<void> {
		if (!config.clone) return void (await must(["git", "worktree", "add", "-f", "--detach", wt, commit], { timeout: 0 })); // a big checkout has no short deadline either
		const cmd = ["omp", "worktree", "add", "-q", "--detach", "-C", root, wt, commit];
		const r = await run(cmd, { timeout: 0 }); // a copy where the disk can't clone has no short deadline
		commandOut(cmd, r);
		const fell = /worktree clone fell back to plain checkout:?(.*)/.exec(r.err.replace(/\x1b\[[\d;]*m/g, ""));
		if (fell) warn(`${basename(wt)}: omp made a plain checkout in ${wt}, not a clone (${(fell[1] ?? "").trim() || "no reason given"}): ignored files such as build folders weren't carried, so it builds them from scratch.`);
		for (const p of [".evidence", ...(wtInRepo ? [wtInRepo] : [])]) rmSync(join(wt, p), { recursive: true, force: true });
	}
	// fresh: wt was just made. A clone carries the main checkout's shared files and folders as copies: each one main
	// doesn't track becomes the link. Otherwise only a missing (or dangling) link is made, and a shared file that is the
	// tool's copy is refreshed from the main checkout's: a copy goes one way, so edits to it in a worktree stay there.
	async function linkShared(wt: string, fresh = false): Promise<void> {
		const paths = shared();
		const tracked = fresh && paths.length ? (await must(["git", "ls-files", "-z", "--", ...paths], { cwd: wt })).split("\0").filter(Boolean) : [];
		for (const path of paths) { // a dangling link (its target removed) fails existsSync but still blocks symlinkSync
			const link = join(wt, path);
			const st = lstatSync(link, { throwIfNoEntry: false });
			const copy = fresh && st && !st.isSymbolicLink() && !tracked.some((t) => t === path || t.startsWith(`${path}/`));
			if (existsSync(link) && !copy) { refreshCopy(join(root, path), link, env); continue; }
			rmSync(link, { recursive: true, force: true });
			mkdirSync(dirname(link), { recursive: true }); // its parent may be untracked
			put(join(root, path), link, "shared");
		}
	}
	// A new worktree starts from its issue's target: main, or for an epic's issue its epic's branch (its kept plan,
	// src/publish/plan.ts), so its work is built and checked on what it integrates into.
	async function worktree(id: string): Promise<string> {
		const wt = join(wtDir, id);
		const fresh = !existsSync(wt);
		if (fresh) {
			const plan = readPlan(statusDir, id);
			const base = isObject(plan) && plan.integration === "epic" && !plan.root && typeof plan.base === "string" ? plan.base : "main";
			if (base === "main") await syncMain(); // publish "merge-request": new work starts from what the remote's main has
			await add(wt, base);
		}
		await linkShared(wt, fresh);
		// Anything but the expected link (or the tool's up-to-date copy) is relinked, unless main tracks the path (a project's
		// own copy wins; a change to it on the branch or in the worktree is what guardEvaluator refuses): a regular file or
		// foreign link there, or the tool's copy edited since, is code the generator left for the evaluator to load.
		const ext = join(wt, KATA_EXT), want = join(tool, KATA_SOURCE);
		const placed = (() => {
			try { return lstatSync(ext).isSymbolicLink() ? readlinkSync(ext) === want : !!ownCopy(ext, env) && sameContent(ext, want); } catch { return false; }
		})();
		if (!placed && (await run(["git", "cat-file", "-e", `main:${KATA_EXT}`])).code !== 0) {
			rmSync(ext, { recursive: true, force: true }); mkdirSync(dirname(ext), { recursive: true }); put(want, ext, "kata");
		}
		return wt;
	}
	// null when wt is a detached, clean checkout of sha (ignored build folders don't count), else why not.
	async function drift(wt: string, sha: string): Promise<string | null> {
		const git = (...a: string[]) => run(["git", ...a], { cwd: wt });
		const head = await git("rev-parse", "HEAD");
		if (head.code || head.out !== sha) return `its HEAD is ${head.out.slice(0, 8) || "unreadable"}, not ${sha.slice(0, 8)}`;
		if ((await git("symbolic-ref", "-q", "HEAD")).code !== 1) return "its HEAD isn't detached";
		const status = await git("status", "--porcelain");
		if (status.code || status.out) return status.code ? `git status failed: ${status.err}` : "it has uncommitted or untracked files";
		return null;
	}
	// wt, one of the loop's own folders (.main-check, a task's), made a pristine checkout of sha: tracked changes dropped,
	// untracked (not ignored) files cleaned, then detached at sha. Ignored build folders stay. A folder that isn't this
	// repository's worktree is left alone. A new one is made as a session's worktree is (add), at sha.
	async function pristine(wt: string, sha: string): Promise<void> {
		const fresh = !existsSync(wt);
		if (fresh) await add(wt, sha);
		else {
			const git = (...a: string[]) => must(["git", ...a], { cwd: wt });
			const [top, gc] = [await git("rev-parse", "--show-toplevel"), await git("rev-parse", "--path-format=absolute", "--git-common-dir")];
			if (realpathSync(top) !== realpathSync(wt) || realpathSync(gc) !== realpathSync(common)) throw new Error(`${wt} isn't this repository's worktree; left alone`);
			await git("reset", "--hard", "-q");
			await git("clean", "-fdq");
			await git("switch", "--detach", "-q", sha);
		}
		await linkShared(wt, fresh); // its command reads shared inputs (fixtures, models' references) like any worktree's
		const why = await drift(wt, sha);
		if (why) throw new Error(`${wt} couldn't be made a clean checkout of ${sha.slice(0, 8)}: ${why}`);
	}
	return { worktree, add, linkShared, pristine, drift };
}
