// A world of repos with no git in them, for the tests of what roundhouse's read-and-report commands show or decide
// (tower, status, init, doctor, project): each command's main runs in this process on w.run, which answers git from
// the world's model of each repo and kata, omp and tern from the world; any other command throws, so a test that
// would start a process fails instead. Nothing waits on real time: ages come from ROUNDHOUSE_NOW or a test's clock.
//
// Files are real: a repo is a scratch folder with a .git folder, its state (.git/roundhouse), config, links and
// working tree are what the commands read and write. git's answers come from a small model of each repo:
// - commits: r.commit() snapshots the checkout's working tree (its files, minus .git, nested checkouts and what
//   .gitignore or .git/info/exclude ignore) as a new commit on its branch. `status` compares the working tree with
//   HEAD's snapshot (?? untracked, " M" changed, " D" deleted; nothing is ever staged).
// - refs: branches (r.refs), HEAD per checkout (a branch, or detached at a sha), refs/remotes/* read from the
//   real files under .git (status checks they exist), `merge-base --is-ancestor` along first parents.
// - git config (r.config: branch.main.remote, remote.<name>.url ...), worktrees (r.worktree()).
// w.run(cmd, opts) is runCommand-shaped ({ code, out, err, signal, timedOut }, out trimmed unless trim: false) and logs
// each call in w.calls ({ cmd, cwd }). w.override(fn): fn(cmd, opts) answers first (an answer, or undefined to fall
// through), for a command failing or timing out. w.main(main, argv, opts) runs a command's main on the world.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { TOOLS } from "../src/core.js";
import { fakeKata } from "./fake-kata.js";
import { scratchDir } from "./loop-fixture.js";

export const answer = (code = 0, out = "", err = "", extra = {}) => ({ code, out, err, signal: null, timedOut: false, ...extra });
// The roundhouse checkout these tests run from: doctor asks git for its HEAD.
export const TOOL_DIR = resolve(import.meta.dir, "..");
const real = (p) => { try { return realpathSync(p); } catch { return null; } };
const LINK = "\0symlink "; // a committed symlink's entry: its target after this

// root: where the world's scratch folder goes (test/project.test.js: not under /tmp, which `project candidates` hides).
export function repoWorld({ prefix = "roundhouse-world-", root } = {}) {
	const base = root ? scratchDir(prefix, root) : scratchDir(prefix);
	const home = join(base, "home"), bin = join(base, "bin"), tmp = join(base, "tmp");
	for (const d of [home, bin, tmp]) mkdirSync(d);
	// Only what a command reads: no developer's KATA_*, ROUNDHOUSE_* or XDG_* reaches it.
	const env = { HOME: home, PATH: bin, TMPDIR: tmp, XDG_CONFIG_HOME: join(home, ".config"), XDG_STATE_HOME: join(home, ".state"), TERN_PLUGIN_DATA: "" };
	const repos = [], overrides = [];
	let n = 0;
	const w = { base, home, bin, tmp, env, repos, calls: [], modelRoles: null, tern: { sessions: [] }, toolHead: "70017001".padEnd(40, "0") };

	// name on PATH (w.bin): an empty executable (Bun.which only looks), or a link to target.
	w.onPath = (name, target = null) => {
		const p = join(bin, name);
		if (target) symlinkSync(target, p);
		else { writeFileSync(p, ""); chmodSync(p, 0o755); }
		return p;
	};
	for (const t of TOOLS) w.onPath(t);

	// ── the repos ──────────────────────────────────────────────────────────────────────────────
	// A repo at dir (made if missing) with branch main checked out there; a first commit of its working tree unless
	// commit: false (an empty repo: no main).
	w.repo = (dir, { commit = true } = {}) => {
		mkdirSync(join(dir, ".git"), { recursive: true });
		const top = realpathSync(dir);
		const r = { dir: top, common: join(top, ".git"), commits: new Map(), refs: new Map(), config: new Map(), checkouts: [], stashes: [] };
		const main = { dir: top, branch: "main", head: null };
		r.checkouts.push(main);
		const checkout = (at = top) => r.checkouts.find((c) => c.dir === real(at)) ?? (() => { throw new Error(`${at} isn't a checkout of ${top}`); })();
		r.headOf = (c = main) => (c.branch ? r.refs.get(c.branch) ?? null : c.head);
		// A commit of the working tree at `at` (a checkout's dir) on its branch, or HEAD when detached. Returns its sha.
		r.commit = (at = top) => {
			const c = checkout(at), sha = (++n).toString(16).padStart(40, "0");
			r.commits.set(sha, { parent: r.headOf(c), files: snapshot(c.dir, r.common) });
			if (c.branch) r.refs.set(c.branch, sha); else c.head = sha;
			return sha;
		};
		// A worktree of this repo at path on branch (made at main's commit if it doesn't exist yet; null: detached at
		// main), with that commit's files checked out, as `git worktree add` leaves one.
		r.worktree = (path, branch) => {
			mkdirSync(path, { recursive: true });
			writeFileSync(join(path, ".git"), `gitdir: ${join(r.common, "worktrees", branch ?? "detached")}\n`);
			if (branch && !r.refs.has(branch)) r.refs.set(branch, r.refs.get("main"));
			const c = { dir: realpathSync(path), branch: branch ?? null, head: branch ? null : r.refs.get("main") };
			r.checkouts.push(c);
			for (const [p, text] of r.commits.get(r.headOf(c))?.files ?? []) {
				mkdirSync(dirname(join(c.dir, p)), { recursive: true });
				if (text.startsWith(LINK)) symlinkSync(text.slice(LINK.length), join(c.dir, p)); else writeFileSync(join(c.dir, p), text);
			}
			return c;
		};
		r.checkout = checkout;
		r.detach = (at = top) => { const c = checkout(at); c.head = r.headOf(c); c.branch = null; };
		r.remote = (name, url) => r.config.set(`remote.${name}.url`, url);
		r.remoteBranch = (remote, name, sha) => { const f = join(r.common, "refs/remotes", remote, name); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, `${sha}\n`); };
		r.status = (at = top) => status(checkout(at), r);
		repos.push(r);
		if (commit) r.commit();
		return r;
	};

	const findCheckout = (cwd) => {
		const at = real(cwd);
		let best = null;
		for (const r of repos) for (const c of r.checkouts) if ((at === c.dir || at?.startsWith(`${c.dir}/`)) && (!best || c.dir.length > best.c.dir.length)) best = { r, c };
		return best;
	};

	// ── git ───────────────────────────────────────────────────────────────────────────────────
	const git = (args, cwd) => {
		const s = args.join(" ");
		if (real(cwd) === TOOL_DIR && s === "rev-parse --verify --quiet HEAD") return answer(0, w.toolHead);
		if (!existsSync(cwd)) return answer(127, "", `ENOENT: no such file or directory, posix_spawn 'git' (cwd ${cwd})`);
		const found = findCheckout(cwd);
		if (!found) return answer(128, "", "fatal: not a git repository (or any of the parent directories): .git");
		const { r, c } = found;
		const rev = (name) => {
			if (name === "HEAD" || name === "HEAD^{commit}") return r.headOf(c);
			if (name.startsWith("refs/heads/")) return r.refs.get(name.slice(11)) ?? null;
			if (name.startsWith("refs/")) { try { return readFileSync(join(r.common, name), "utf8").trim(); } catch { return null; } }
			if (r.refs.has(name)) return r.refs.get(name);
			return r.commits.has(name) ? name : null;
		};
		if (s === "rev-parse --show-toplevel") return answer(0, c.dir);
		if (s === "rev-parse --path-format=absolute --git-common-dir") return answer(0, r.common);
		if (s === "rev-parse --path-format=absolute --show-toplevel --git-common-dir") return answer(0, `${c.dir}\n${r.common}`);
		if (s === "symbolic-ref --short -q HEAD") return c.branch ? answer(0, c.branch) : answer(1);
		if (s === "branch --show-current") return answer(0, c.branch ?? "");
		if (s === "status --porcelain") return answer(0, status(c, r).join("\n"));
		if (s === "status --porcelain=v1 -z --untracked-files=all") return answer(0, status(c, r).map((e) => `${e}\0`).join(""));
		if (args[0] === "rev-parse" && args[1] === "--verify" && args[2] === "--quiet" && args.length === 4) {
			const sha = rev(args[3]);
			return sha ? answer(0, sha) : answer(1);
		}
		if (s === "worktree list --porcelain")
			return answer(0, r.checkouts.map((k) => [`worktree ${k.dir}`, `HEAD ${r.headOf(k) ?? "0".repeat(40)}`, k.branch ? `branch refs/heads/${k.branch}` : "detached"].join("\n")).join("\n\n"));
		if (args[0] === "show" && args.length === 2 && args[1].includes(":")) {
			const at = args[1].indexOf(":"), name = args[1].slice(0, at), path = args[1].slice(at + 1), sha = rev(name);
			if (!sha) return answer(128, "", `fatal: invalid object name '${name}'.`);
			const text = r.commits.get(sha).files.get(path);
			return text === undefined ? answer(128, "", `fatal: path '${path}' does not exist in '${name}'`) : answer(0, text);
		}
		if (s === "config --get-regexp ^remote\\..*\\.url$") {
			const lines = [...r.config].filter(([k]) => /^remote\..*\.url$/.test(k)).map(([k, v]) => `${k} ${v}`);
			return lines.length ? answer(0, lines.join("\n")) : answer(1);
		}
		if (args[0] === "config" && args.length === 2) return r.config.has(args[1]) ? answer(0, r.config.get(args[1])) : answer(1);
		if (args[0] === "remote" && args[1] === "get-url" && args[2] === "--push" && args.length === 4) {
			const url = r.config.get(`remote.${args[3]}.pushurl`) ?? r.config.get(`remote.${args[3]}.url`);
			return url ? answer(0, url) : answer(2, "", `error: No such remote '${args[3]}'`);
		}
		if (args[0] === "merge-base" && args[1] === "--is-ancestor" && args.length === 4) {
			const a = rev(args[2]);
			for (let b = rev(args[3]); b; b = r.commits.get(b)?.parent) if (b === a) return answer(0);
			return answer(1);
		}
		if (args[0] === "for-each-ref" && args[1] === "--format=%(objectname) %(refname)") { // local branches, and the remote-tracking refs under .git/refs/remotes (r.remoteBranch)
			const all = [...r.refs].map(([name, sha]) => [`refs/heads/${name}`, sha]);
			const walk = (dir, rel) => { for (const e of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)) : []) { if (e.isDirectory()) walk(join(dir, e.name), `${rel}/${e.name}`); else all.push([`${rel}/${e.name}`, readFileSync(join(dir, e.name), "utf8").trim()]); } };
			walk(join(r.common, "refs/remotes"), "refs/remotes");
			return answer(0, all.filter(([ref]) => args.slice(2).some((p) => ref === p || ref.startsWith(`${p}/`))).map(([ref, sha]) => `${sha} ${ref}`).join("\n"));
		}
		if (s === "stash list --format=%gd %gs") return answer(0, r.stashes.map((label, i) => `stash@{${i}} On main: ${label}`).join("\n"));
		throw new Error(`the fake git has no answer for: git ${s} (in ${cwd})`);
	};

	w.override = (fn) => overrides.push(fn);
	w.run = async (cmd, opts = {}) => {
		w.calls.push({ cmd, cwd: opts.cwd });
		let r;
		for (const fn of overrides) if ((r = await fn(cmd, opts)) !== undefined) break;
		if (r === undefined) {
			if (cmd[0] === "git") {
				if (!opts.cwd) throw new Error(`git ${cmd.slice(1).join(" ")} without a cwd: it would run in the test's own directory`);
				r = git(cmd.slice(1), opts.cwd);
			} else if (cmd[0] === "kata") {
				try { r = fakeKata(cmd.slice(1), { cwd: opts.cwd ?? base, home: (opts.env ?? env).HOME }); } catch (e) { r = answer(1, "", e.message); }
			} else if (cmd.join(" ") === "omp config get modelRoles --json") r = w.modelRoles ? answer(0, JSON.stringify({ value: w.modelRoles })) : answer(1, "", "omp: can't read modelRoles");
			else if (cmd.join(" ") === "tern inspect --json") r = w.tern ? answer(0, JSON.stringify(w.tern)) : answer(1, "", "tern: daemon not answering");
			else throw new Error(`the world runs no ${cmd.join(" ")}`);
		}
		return opts.trim === false ? r : { ...r, out: r.out.trim() };
	};

	// main({ argv, cwd, env, run, stdout, stderr, ...deps }) on the world: { code, out, err }, each printed line ending "\n".
	// env adds to the world's; cwd defaults to the first repo.
	w.main = async (main, argv, { cwd = repos[0]?.dir ?? base, env: extra = {}, ...deps } = {}) => {
		const out = [], err = [];
		const code = await main({ argv, cwd, env: { ...env, ...extra }, run: w.run, stdout: (t) => out.push(`${t}\n`), stderr: (t) => err.push(`${t?.stack ?? t}\n`), ...deps });
		return { code, out: out.join(""), err: err.join("") };
	};
	return w;
}

// ── the working tree ───────────────────────────────────────────────────────────────────────
// Ignore patterns as these tests write them: a path, a folder (trailing /, or any prefix), * within a name.
function ignored(dir, common) {
	const lines = [join(dir, ".gitignore"), join(common, "info/exclude")].flatMap((f) => { try { return readFileSync(f, "utf8").split("\n"); } catch { return []; } });
	const pats = lines.map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).map((l) => l.replace(/^\//, "").replace(/\/$/, ""));
	const res = pats.map((p) => new RegExp(`^${(p.includes("/") ? "" : "(?:.*/)?")}${p.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", "[^/]*").replaceAll("?", "[^/]")}(?:/.*)?$`));
	return (path) => res.some((re) => re.test(path));
}
// path -> text of each file in the checkout git would see (no .git, no nested checkout, nothing ignored)
function snapshot(dir, common) {
	const files = new Map(), skip = ignored(dir, common);
	const walk = (at) => {
		for (const e of readdirSync(at, { withFileTypes: true })) {
			const p = join(at, e.name), rel = relative(dir, p);
			if (e.name === ".git" || skip(rel)) continue;
			if (e.isSymbolicLink()) files.set(rel, `${LINK}${readlinkSync(p)}`);
			else if (e.isDirectory()) { if (!existsSync(join(p, ".git"))) walk(p); }
			else files.set(rel, readFileSync(p, "utf8"));
		}
	};
	walk(dir);
	return files;
}
// porcelain v1 entries ("XY path"), by path
function status(c, r) {
	const head = r.headOf(c), was = head ? r.commits.get(head).files : new Map(), now = snapshot(c.dir, r.common);
	const out = [];
	for (const [p, text] of was) if (!now.has(p)) out.push([p, " D"]); else if (now.get(p) !== text) out.push([p, " M"]);
	for (const p of now.keys()) if (!was.has(p)) out.push([p, "??"]);
	return out.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([p, xy]) => `${xy} ${p}`);
}
