// The loop's worktrees (src/loop.js): where each session's worktree comes from, the build caches cloned into it and the
// shared paths linked into it. makeWorktrees(deps) is called once by the loop, which passes the state and effects it
// uses: config, root (the main checkout), common (its git dir), wtDir, tool (this checkout of roundhouse), mainCheck
// (the main check's worktree), run and must (src/loop.js's commands), checking() (whether the main check runs now)
// and syncMain() (src/main-check.js). It returns worktree(id), seedCaches(wt, fresh), linkShared(wt) and seeding()
// (cache copies in flight, which the main check waits on).
import { existsSync, lstatSync, mkdirSync, readlinkSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { excludeFromGit, KATA_EXT } from "./core.js";

export function makeWorktrees({ config, root, common, wtDir, tool, mainCheck, run, must, checking, syncMain }) {
	// ── worktrees ───────────────────────────────────────────────────────────────────────────────
	// Shared paths (config shared, globs allowed) stay in the main checkout and are symlinked into every
	// worktree. They, the kata extension link and a worktrees folder inside the repo stay out of git
	// status via info/exclude. A missing shared path is left for whoever creates it, file or folder:
	// its link dangles until then and is relinked on each launch. The one exception is .evidence, the
	// folder the session prompt writes to: it's created in the main checkout when missing, because a
	// worktree can't create a folder through a dangling link (mkdir -p fails on it).
	let seeding = 0; // cache copies in flight: the main check waits for none
	const glob = (p) => /[*?[]/.test(p);
	// Globs are expanded at each launch: a match created after the loop started is linked too.
	const shared = () => config.shared.flatMap((p) => (glob(p) ? [...new Bun.Glob(p).scanSync({ cwd: root, onlyFiles: false, dot: true })] : [p]));
	{
		const inRepo = relative(root, wtDir);
		excludeFromGit(common, [...config.shared, KATA_EXT, ...(inRepo.startsWith("..") ? [] : [inRepo])]);
	}
	// Build caches (config caches) cloned (APFS, no extra disk) into a new worktree, only from a source
	// proven idle: the loop's main check when it isn't running, else the main checkout when nothing
	// matching config busy runs. Otherwise the worktree builds from scratch. A copy goes to <cache>.partial and is
	// renamed into place once whole, so a cache is never half a copy; a .partial left by a loop killed mid-copy is
	// removed and its cache copied again, even into a worktree that already exists (fresh: one just made).

	async function idleSource(dir) {
		if (dir === mainCheck) return !checking();
		if (!config.busy) return false; // nothing says what a build looks like: never assume it's idle
		return (await run(["pgrep", "-f", config.busy])).code === 1; // 1 = nothing found; anything else is unknown
	}
	async function seedCaches(wt, fresh) {
		seeding++;
		try {
			for (const cache of config.caches) {
				const to = resolve(wt, cache), partial = `${to}.partial`; // resolve: a trailing slash would put .partial inside it
				const torn = existsSync(partial);
				if (torn) rmSync(partial, { recursive: true, force: true });
				if (existsSync(to) || !(fresh || torn)) continue;
				let from = null;
				for (const dir of [mainCheck, root]) {
					const path = resolve(dir, cache);
					if (path !== to && existsSync(path) && (await idleSource(dir))) { from = path; break; }
				}
				if (!from) continue;
				mkdirSync(dirname(to), { recursive: true });
				const r = await run(["cp", "-c", "-R", from, partial], { timeout: 0 }); // size has no short deadline
				if (r.code) rmSync(partial, { recursive: true, force: true }); // build from scratch
				else renameSync(partial, to);
			}
		} finally { seeding--; }
	}
	function linkShared(wt) {
		for (const path of shared()) { // a dangling link (its target removed) fails existsSync but still blocks symlinkSync
			const link = join(wt, path);
			if (path === ".evidence" && !existsSync(join(root, path))) mkdirSync(join(root, path), { recursive: true });
			if (!existsSync(link)) { rmSync(link, { force: true }); mkdirSync(dirname(link), { recursive: true }); symlinkSync(join(root, path), link); } // its parent may be untracked
		}
	}
	async function worktree(id) {
		const wt = join(wtDir, id);
		const fresh = !existsSync(wt);
		if (fresh) {
			await syncMain(); // publish "pr": new work starts from what the remote's main has
			// -f: a folder deleted while still registered makes a plain add refuse ("missing but already
			// registered"). It overrides only that for this path; --detach means no branch is in use anywhere.
			await must(["git", "worktree", "add", "-f", "--detach", wt, "main"]);
		}
		await seedCaches(wt, fresh);
		linkShared(wt);
		// Anything but the expected link is relinked, unless main tracks the path (a project's own copy wins; a change to
		// it on the branch or in the worktree is what guardEvaluator refuses): a regular file or foreign link there is
		// code the generator left for the evaluator to load.
		const ext = join(wt, KATA_EXT), want = join(tool, "omp/kata.js");
		const linked = (() => { try { return lstatSync(ext).isSymbolicLink() && readlinkSync(ext) === want; } catch { return false; } })();
		if (!linked && (await run(["git", "cat-file", "-e", `main:${KATA_EXT}`])).code !== 0) {
			rmSync(ext, { recursive: true, force: true }); mkdirSync(dirname(ext), { recursive: true }); symlinkSync(want, ext);
		}
		return wt;
	}
	return { worktree, seedCaches, linkShared, seeding: () => seeding };
}
