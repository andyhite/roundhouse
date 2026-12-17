// git answered from a model, for tests that must start no process: repos are real folders (a .git folder, the
// working tree's files) with no git in them, and m.git(args, cwd) answers the subset of git roundhouse and its tests run
// (test/support/repo-world.js's commands, test/support/verify-harness.js's verify, test/support/loop-harness.js's loop) from each repo's model:
// - commits: a commit snapshots the checkout's working tree (its files, minus .git, nested checkouts and what
//   .gitignore or .git/info/exclude ignore, except what HEAD already tracks) on its branch, or HEAD when detached.
//   There is no index: `add` does nothing, `commit` takes the whole tree, `status` compares the tree with HEAD
//   (?? untracked, " M" changed, " D" deleted, !! ignored with --ignored; untracked and ignored folders collapse to
//   "dir/" unless --untracked-files=all; a nested checkout is always one "dir/" entry).
// - refs: branches (r.refs), HEAD per checkout (a branch, or detached at a sha), refs/remotes/* read from the real files
//   under .git, first-parent history (merge-base, A...B diffs, log: each commit's -m message and --stat). Checking out,
//   resetting, switching and stashing rewrite the working tree's tracked files and leave untracked ones, as git does;
//   checkout, switch and merge --ff-only refuse (changing nothing) when a path they would change is locally modified or
//   untracked and not ignored. branch -d refuses a branch HEAD doesn't contain; -D deletes it anyway.
// - git config (r.config: branch.main.remote, remote.<name>.url ...), worktrees (r.worktree(), `worktree add`), and
//   check-ignore [-q] <path>... (the ignore patterns above, a tracked path never ignored), and ls-files -z -- <path>... (HEAD's files).
// - fetch <remote> <ref> brings nothing (a test writes what it would, r.remoteBranch); merge --ff-only <rev>; update-ref
//   with an old value compares first.
// What isn't modelled throws, naming the command, so a test never gets a made-up answer.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

export const answer = (code = 0, out = "", err = "", extra = {}) => ({ code, out, err, signal: null, timedOut: false, ...extra });
const real = (p) => { try { return realpathSync(p); } catch { return null; } };
const LINK = "\0symlink "; // a committed symlink's entry: its target after this
// -qam → -q -a -m: every short option these commands take is a flag, except a cluster's last, which may take a value
const expand = (args) => args.flatMap((a) => (/^-[a-zA-Z]{2,}$/.test(a) ? [...a.slice(1)].map((c) => `-${c}`) : [a]));

export function gitModel() {
	const repos = [];
	let n = 0;
	const m = { repos };

	// A repo at dir (made if missing) with branch main checked out there; a first commit of its working tree unless
	// commit: false (an empty repo: no main).
	m.repo = (dir, { commit = true } = {}) => {
		mkdirSync(join(dir, ".git"), { recursive: true });
		const top = realpathSync(dir);
		// stashes: newest first, each a label (a stash made on main, as a test lists one) or what `stash push` saved
		const r = { dir: top, common: join(top, ".git"), commits: new Map(), refs: new Map(), config: new Map(), checkouts: [], stashes: [] };
		const main = { dir: top, branch: "main", head: null };
		r.checkouts.push(main);
		const checkout = (at = top) => r.checkouts.find((c) => c.dir === (real(at) ?? at)) ?? (() => { throw new Error(`${at} isn't a checkout of ${top}`); })();
		r.headOf = (c = main) => (c.branch ? r.refs.get(c.branch) ?? null : c.head);
		r.files = (sha) => r.commits.get(sha)?.files ?? new Map();
		// A commit of the working tree at `at` (a checkout's dir) on its branch, or HEAD when detached, with message.
		// Returns its sha.
		r.commit = (at = top, message = "") => {
			const c = checkout(at), parent = r.headOf(c), sha = (++n).toString(16).padStart(40, "0");
			r.commits.set(sha, { parent, message, files: scan(c.dir, r.common, r.files(parent)).files });
			r.setHead(c, sha);
			return sha;
		};
		r.setHead = (c, sha) => { if (c.branch) r.refs.set(c.branch, sha); else c.head = sha; };
		// A worktree of this repo at path on branch (made at main's commit if it doesn't exist yet; null: detached at
		// `at`, main's commit by default), with that commit's files checked out, as `git worktree add` leaves one.
		r.worktree = (path, branch, at = r.refs.get("main") ?? null) => {
			mkdirSync(path, { recursive: true });
			writeFileSync(join(path, ".git"), `gitdir: ${join(r.common, "worktrees", branch ?? relative(r.dir, path).replaceAll("/", "-"))}\n`);
			if (branch && !r.refs.has(branch)) r.refs.set(branch, at);
			const c = { dir: realpathSync(path), branch: branch ?? null, head: branch ? null : at };
			r.checkouts.push(c);
			place(c.dir, new Map(), r.files(r.headOf(c)), { hard: true });
			return c;
		};
		r.checkout = checkout;
		r.detach = (at = top) => { const c = checkout(at); c.head = r.headOf(c); c.branch = null; };
		r.remote = (name, url) => r.config.set(`remote.${name}.url`, url);
		// A remote-tracking ref (refs/remotes/<remote>/<name>) at sha, as a fetch leaves it: a file under .git.
		r.remoteBranch = (remote, name, sha) => { const f = join(r.common, "refs/remotes", remote, name); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, `${sha}\n`); };
		r.status = (at = top) => status(checkout(at), r, {});
		repos.push(r);
		if (commit) r.commit();
		return r;
	};

	// The repo and checkout cwd is in (the innermost checkout), or null.
	m.find = (cwd) => {
		const at = real(cwd);
		let best = null;
		for (const r of repos) for (const c of r.checkouts) if ((at === c.dir || at?.startsWith(`${c.dir}/`)) && (!best || c.dir.length > best.c.dir.length)) best = { r, c };
		return best;
	};

	m.git = (argv, cwd) => {
		let args = argv;
		for (;;) { // global options
			if (args[0] === "-C") { cwd = resolve(cwd, args[1]); args = args.slice(2); } else if (args[0] === "-c") args = args.slice(2);
			else break;
		}
		const s = args.join(" ");
		if (!existsSync(cwd)) return answer(127, "", `ENOENT: no such file or directory, posix_spawn 'git' (cwd ${cwd})`);
		const found = m.find(cwd);
		if (!found) return answer(128, "", "fatal: not a git repository (or any of the parent directories): .git");
		const { r, c } = found;
		const rev = (name) => {
			if (name.endsWith("^{commit}")) name = name.slice(0, -"^{commit}".length);
			if (name === "HEAD") return r.headOf(c);
			if (name.startsWith("refs/heads/")) return r.refs.get(name.slice(11)) ?? null;
			if (name.startsWith("refs/")) { try { return readFileSync(join(r.common, name), "utf8").trim(); } catch { return null; } }
			if (r.refs.has(name)) return r.refs.get(name);
			if (/^[0-9a-f]{4,40}$/.test(name)) { const hits = [...r.commits.keys()].filter((k) => k.startsWith(name)); return hits.length === 1 ? hits[0] : null; }
			return null;
		};
		const unknownRev = (name) => answer(128, "", `fatal: ambiguous argument '${name}': unknown revision or path not in the working tree.`);
		const history = (sha) => { const out = []; for (let b = sha; b; b = r.commits.get(b)?.parent) out.push(b); return out; };
		const opts = (list) => ({ flags: new Set(list.filter((x) => x.startsWith("-"))), rest: list.filter((x) => !x.startsWith("-")) });
		const [cmd, ...a] = args;
		const [sub] = a;

		switch (cmd) {
		case "rev-parse": {
			const { flags, rest } = opts(a);
			const lines = [];
			for (const f of a) if (f === "--show-toplevel") lines.push(c.dir); else if (f === "--git-common-dir") lines.push(r.common);
			if (lines.length) return answer(0, lines.join("\n"));
			if (rest.length !== 1) break;
			const sha = rev(rest[0]);
			if (!sha) return flags.has("--quiet") || flags.has("-q") ? answer(1) : unknownRev(rest[0]);
			return answer(0, flags.has("--short") ? sha.slice(0, 7) : sha);
		}
		case "symbolic-ref":
			if (a.at(-1) !== "HEAD") break;
			if (!c.branch) return answer(a.includes("-q") ? 1 : 128, "", a.includes("-q") ? "" : "fatal: ref HEAD is not a symbolic ref");
			return answer(0, a.includes("--short") ? c.branch : `refs/heads/${c.branch}`);
		case "branch": {
			if (s === "branch --show-current") return answer(0, c.branch ?? "");
			const { flags, rest } = opts(expand(a));
			if (flags.has("-d") || flags.has("-D")) {
				const name = rest[0];
				if (!r.refs.has(name)) return answer(1, "", `error: branch '${name}' not found`);
				if (r.checkouts.some((k) => k.branch === name)) return answer(1, "", `error: cannot delete branch '${name}' used by worktree`);
				if (!flags.has("-D") && !history(r.headOf(c)).includes(r.refs.get(name))) return answer(1, "", `error: the branch '${name}' is not fully merged.\nIf you are sure you want to delete it, run 'git branch -D ${name}'.`);
				r.refs.delete(name);
				return answer(0, `Deleted branch ${name}.`);
			}
			if (flags.size && !flags.has("-f")) break;
			const [name, start = "HEAD"] = rest, sha = rev(start);
			if (!sha) return answer(128, "", `fatal: not a valid object name: '${start}'`);
			if (r.refs.has(name) && !flags.has("-f")) return answer(128, "", `fatal: a branch named '${name}' already exists`);
			r.refs.set(name, sha);
			return answer();
		}
		case "status": {
			const dash = a.indexOf("--"), paths = dash >= 0 ? a.slice(dash + 1) : null;
			if (!(dash >= 0 ? a.slice(0, dash) : a).every((f) => ["--porcelain", "--porcelain=v1", "-z", "--untracked-files=all", "--untracked-files=no", "--ignored"].includes(f))) break;
			const entries = status(c, r, { all: a.includes("--untracked-files=all"), ignored: a.includes("--ignored"), paths }).filter((e) => !a.includes("--untracked-files=no") || !e.startsWith("?? "));
			return a.includes("-z") ? answer(0, entries.map((e) => `${e}\0`).join("")) : answer(0, entries.join("\n"));
		}
		case "check-ignore": { // exit 0 printing the ignored paths, 1 when none is
			const { flags, rest } = opts(a);
			if (!rest.length || [...flags].some((f) => f !== "-q")) break;
			const skip = ignored(c.dir, r.common), tracked = r.files(r.headOf(c));
			const hits = rest.filter((p) => { const rel = relative(c.dir, resolve(cwd, p)); return skip(rel) && !tracked.has(rel); });
			return answer(hits.length ? 0 : 1, flags.has("-q") ? "" : hits.join("\n"));
		}
		case "ls-files": { // -z -- <path>...: HEAD's files at or under each path
			const dash = a.indexOf("--");
			if (dash < 0 || a.slice(0, dash).some((f) => f !== "-z")) break;
			const paths = a.slice(dash + 1), files = [...r.files(r.headOf(c)).keys()].filter((p) => paths.some((q) => p === q || p.startsWith(`${q}/`))).sort();
			return answer(0, a.includes("-z") ? files.map((f) => `${f}\0`).join("") : files.join("\n"));
		}
		case "show": {
			if (a.length !== 1 || !a[0].includes(":")) break;
			const at = a[0].indexOf(":"), name = a[0].slice(0, at), path = a[0].slice(at + 1), sha = rev(name);
			if (!sha) return answer(128, "", `fatal: invalid object name '${name}'.`);
			const text = r.files(sha).get(path);
			return text === undefined ? answer(128, "", `fatal: path '${path}' does not exist in '${name}'`) : answer(0, text.startsWith(LINK) ? text.slice(LINK.length) : text);
		}
		case "cat-file": {
			if (sub !== "-e" || !a[1]?.includes(":")) break;
			const at = a[1].indexOf(":"), sha = rev(a[1].slice(0, at));
			return sha && r.files(sha).has(a[1].slice(at + 1)) ? answer() : answer(128, "", `fatal: path '${a[1].slice(at + 1)}' does not exist in '${a[1].slice(0, at)}'`);
		}
		case "config": {
			if (s === "config --get-regexp ^remote\\..*\\.url$") {
				const lines = [...r.config].filter(([k]) => /^remote\..*\.url$/.test(k)).map(([k, v]) => `${k} ${v}`);
				return lines.length ? answer(0, lines.join("\n")) : answer(1);
			}
			if (a.length === 1) return r.config.has(a[0]) ? answer(0, r.config.get(a[0])) : answer(1);
			break;
		}
		case "remote":
			if (a.length === 0) return answer(0, [...r.config.keys()].map((k) => /^remote\.(.+)\.url$/.exec(k)?.[1]).filter(Boolean).join("\n")); // the remotes' names, one a line
			if (sub === "get-url" && a[1] === "--push" && a.length === 3) {
				const url = r.config.get(`remote.${a[2]}.pushurl`) ?? r.config.get(`remote.${a[2]}.url`);
				return url ? answer(0, url) : answer(2, "", `error: No such remote '${a[2]}'`);
			}
			break;
		case "merge-base": {
			if (sub === "--is-ancestor" && a.length === 3) {
				const x = rev(a[1]), y = rev(a[2]);
				if (!x || !y) return answer(128, "", `fatal: Not a valid commit name ${x ? a[2] : a[1]}`);
				return history(y).includes(x) ? answer() : answer(1);
			}
			if (a.length === 2) { const base = mergeBase(a[0], a[1]); return base ? answer(0, base) : answer(1); }
			break;
		}
		case "diff": {
			const { flags, rest } = opts(a.slice(0, a.includes("--") ? a.indexOf("--") : a.length));
			const paths = a.includes("--") ? a.slice(a.indexOf("--") + 1) : null;
			if (rest.length !== 1 || !rest[0].includes("...") || [...flags].some((f) => !["--name-only", "--stat"].includes(f))) break;
			const [x, y] = rest[0].split("..."), to = rev(y);
			if (!rev(x) || !to) return unknownRev(rest[0]);
			const changed = changes(r.files(mergeBase(x, y)), r.files(to), paths);
			if (flags.has("--name-only")) return answer(0, changed.map((d) => d.p).join("\n"));
			return answer(0, stat(changed));
		}
		case "log": { // git log -n N --stat=W --format=%h %s%n%b [-E --grep=RE] <rev>: first-parent history, newest first
			if (a.length === 2 && a[0] === "--format=%h %s" && /^[^.]+\.\.[^.]+$/.test(a[1])) { // <a>..<b>: b's commits a lacks, a subject each
				const [x, y] = a[1].split(".."), from = rev(x), to = rev(y);
				if (!from || !to) return unknownRev(a[1]);
				const had = new Set(history(from));
				return answer(0, history(to).filter((b) => !had.has(b)).map((b) => `${b.slice(0, 7)} ${r.commits.get(b).message.split("\n")[0]}`).join("\n"));
			}
			const x = [...a];
			const take = (f) => { const i = x.indexOf(f); if (i < 0) return null; const v = x[i + 1]; x.splice(i, 2); return v; };
			const limit = Number(take("-n") ?? Infinity), grep = x.find((f) => f.startsWith("--grep="));
			const known = ["--stat=120", "--format=%h %s%n%b", "-E", grep].filter(Boolean);
			const rest = x.filter((f) => !known.includes(f));
			if (rest.length !== 1 || !x.includes("--format=%h %s%n%b") || (grep && !x.includes("-E"))) break;
			const head = rev(rest[0]);
			if (!head) return unknownRev(rest[0]);
			// POSIX classes as git's ERE reads them; ^ and $ match at each line of the message, as git's grep does
			const re = grep && new RegExp(grep.slice(7).replaceAll("[:alnum:]", "A-Za-z0-9"), "m");
			const out = history(head).filter((b) => !re || re.test(r.commits.get(b).message)).slice(0, limit).map((b) => {
				const { parent, message } = r.commits.get(b), cut = message.indexOf("\n\n");
				const subject = (cut < 0 ? message : message.slice(0, cut)).replaceAll("\n", " "), body = cut < 0 ? "" : `${message.slice(cut + 2)}\n`;
				const s = x.includes("--stat=120") ? stat(changes(r.files(parent), r.files(b))) : "";
				return `${b.slice(0, 7)} ${subject}\n${body}\n${s ? `\n${s}\n` : ""}`;
			});
			return answer(0, out.join(""));
		}
		case "worktree": {
			if (s === "worktree list --porcelain")
				return answer(0, r.checkouts.map((k) => [`worktree ${k.dir}`, `HEAD ${r.headOf(k) ?? "0".repeat(40)}`, k.branch ? `branch refs/heads/${k.branch}` : "detached"].join("\n")).join("\n\n"));
			if (s === "worktree prune") { r.checkouts = r.checkouts.filter((k) => k.dir === r.dir || existsSync(k.dir)); return answer(); }
			if (sub === "add") {
				const { flags, rest } = opts(a.slice(1).filter((x, i, all) => all[i - 1] !== "-b"));
				const branch = a.includes("-b") ? a[a.indexOf("-b") + 1] : null;
				const [path, start = "HEAD"] = rest, full = resolve(cwd, path), sha = rev(start);
				if (!sha) return answer(128, "", `fatal: invalid reference: ${start}`);
				const registered = r.checkouts.find((k) => k.dir === full || k.dir === real(full));
				if (registered && existsSync(full)) return answer(128, "", `fatal: '${path}' already exists`);
				if (registered && !flags.has("-f")) return answer(128, "", `fatal: '${full}' is a missing but already registered worktree;\nuse 'add -f' to override, or 'prune' or 'remove' to clear`);
				if (existsSync(full) && readdirSync(full).length) return answer(128, "", `fatal: '${path}' already exists`);
				if (registered) r.checkouts = r.checkouts.filter((k) => k !== registered);
				const named = branch ?? (flags.has("--detach") || !r.refs.has(start) ? null : start);
				if (named && r.checkouts.some((k) => k.branch === named)) return answer(128, "", `fatal: '${named}' is already used by worktree`);
				if (branch) r.refs.set(branch, sha);
				r.worktree(full, named, sha);
				return answer();
			}
			if (sub === "remove") {
				const force = a.includes("--force") || a.includes("-f"), path = a.filter((x) => !x.startsWith("-")).at(-1), k = r.checkouts.find((x) => x.dir === real(resolve(cwd, path)));
				if (!k || k.dir === r.dir) return answer(128, "", `fatal: '${path}' is not a working tree`);
				if (!force && status(k, r, { all: true }).length) return answer(128, "", `fatal: '${path}' contains modified or untracked files, use --force to delete it`);
				rmSync(k.dir, { recursive: true, force: true });
				r.checkouts = r.checkouts.filter((x) => x !== k);
				return answer();
			}
			break;
		}
		case "add": return answer(); // no index: commit takes the working tree
		case "rm": {
			const { flags, rest } = opts(expand(a));
			if (!flags.has("--cached")) for (const p of rest) rmSync(resolve(cwd, p), { recursive: flags.has("-r"), force: true });
			return answer();
		}
		case "commit": {
			const x = expand(a), message = x.filter((_, i) => x[i - 1] === "-m").join("\n\n");
			const { flags } = opts(x.filter((_, i) => x[i - 1] !== "-m"));
			if ([...flags].some((f) => !["-q", "-a", "-m", "--allow-empty"].includes(f))) break;
			const head = r.headOf(c);
			if (head && !flags.has("--allow-empty") && sameTree(scan(c.dir, r.common, r.files(head)).files, r.files(head))) return answer(1, "nothing to commit, working tree clean");
			r.commit(c.dir, message);
			return answer();
		}
		case "checkout":
		case "switch": {
			const x = expand(a).filter((f) => f !== "-q");
			let target, branch = null, detach = false;
			if (x[0] === "-b" || x[0] === "-c") { branch = x[1]; target = x[2] ?? "HEAD"; }
			else if (x[0] === "--detach") { detach = true; target = x[1] ?? "HEAD"; }
			else if (x.length === 1) { target = x[0]; if (r.refs.has(target)) branch = target; else if (cmd === "switch") return answer(128, "", `fatal: a branch is expected, got '${target}'`); else detach = true; }
			else break;
			const sha = rev(target);
			if (!sha) return answer(1, "", `error: pathspec '${target}' did not match any file(s) known to git`);
			if (branch && (x[0] === "-b" || x[0] === "-c")) {
				if (r.refs.has(branch)) return answer(128, "", `fatal: a branch named '${branch}' already exists`);
				r.refs.set(branch, sha);
			} else if (branch && r.checkouts.some((k) => k !== c && k.branch === branch)) return answer(128, "", `fatal: '${branch}' is already used by worktree`);
			const was = r.files(r.headOf(c)), blocked = place(c.dir, was, r.files(sha), { common: r.common, dry: true, by: cmd });
			if (blocked) return answer(1, "", blocked);
			Object.assign(c, branch ? { branch, head: null } : { branch: null, head: sha });
			place(c.dir, was, r.files(sha));
			return answer();
		}
		case "reset": {
			const x = a.filter((f) => f !== "-q");
			if (x[0] !== "--hard" || x.length > 2) break;
			const sha = rev(x[1] ?? "HEAD");
			if (!sha) return unknownRev(x[1]);
			const was = r.files(r.headOf(c));
			r.setHead(c, sha);
			place(c.dir, was, r.files(sha), { hard: true });
			return answer();
		}
		case "clean": {
			if (!expand(a).every((f) => ["-f", "-d", "-q"].includes(f))) break;
			for (const e of status(c, r, {})) if (e.startsWith("?? ")) { const p = join(c.dir, e.slice(3)); if (!existsSync(join(p, ".git"))) rmSync(p, { recursive: true, force: true }); }
			return answer();
		}
		case "update-ref": { // [-m <reason>] <ref> <new> [<old>]: with <old>, only while the ref is at it
			const x = a[0] === "-m" ? a.slice(2) : a;
			if (x.length !== 2 && x.length !== 3) break;
			const sha = rev(x[1]);
			if (!sha) return answer(128, "", `fatal: ${x[1]}: not a valid SHA1`);
			if (x.length === 3 && rev(x[0]) !== rev(x[2])) return answer(128, "", `fatal: update_ref failed for ref '${x[0]}': is at ${rev(x[0])} but expected ${x[2]}`);
			if (x[0] === "HEAD") r.setHead(c, sha);
			else if (x[0].startsWith("refs/heads/")) r.refs.set(x[0].slice(11), sha);
			else break;
			return answer();
		}
		case "fetch": { // [--quiet] <remote> <ref>: what it would bring is what the test wrote under refs/remotes (r.remoteBranch)
			const rest = a.filter((f) => f !== "--quiet" && f !== "-q");
			if (rest.length !== 2) break;
			return r.config.has(`remote.${rest[0]}.url`) ? answer() : answer(128, "", `fatal: '${rest[0]}' does not appear to be a git repository`);
		}
		case "merge": { // --ff-only [--quiet] <rev>: the checkout's branch (or HEAD) moves to rev only when it is an ancestor
			const rest = a.filter((f) => f !== "--quiet" && f !== "-q");
			if (rest[0] !== "--ff-only" || rest.length !== 2) break;
			const sha = rev(rest[1]), head = r.headOf(c);
			if (!sha) return answer(1, "", `merge: ${rest[1]} - not something we can merge`);
			if (!history(sha).includes(head)) return answer(128, "", "fatal: Not possible to fast-forward, aborting.");
			const blocked = place(c.dir, r.files(head), r.files(sha), { common: r.common, dry: true, by: "merge" });
			if (blocked) return answer(1, "", `Updating ${head.slice(0, 7)}..${sha.slice(0, 7)}\n${blocked}`);
			r.setHead(c, sha);
			place(c.dir, r.files(head), r.files(sha));
			return answer();
		}
		case "stash": {
			const said = (e) => (typeof e === "string" ? `On main: ${e}` : `On ${e.branch ?? "(no branch)"}: ${e.label}`);
			if (s === "stash list --format=%gs") return answer(0, r.stashes.map(said).join("\n"));
			if (s === "stash list --format=%gd %gs") return answer(0, r.stashes.map((e, i) => `stash@{${i}} ${said(e)}`).join("\n"));
			if (sub === "push" && a[1] === "--include-untracked" && a[2] === "-m" && a.length === 4) {
				const head = r.headOf(c), entries = status(c, r, { all: true });
				if (!entries.length) return answer(0, "No local changes to save");
				r.stashes.unshift({ branch: c.branch, label: a[3], files: scan(c.dir, r.common, r.files(head)).files });
				for (const e of entries) if (e.startsWith("?? ")) rmSync(join(c.dir, e.slice(3)), { recursive: true, force: true });
				place(c.dir, r.files(head), r.files(head), { hard: true });
				return answer(0, `Saved working directory and index state On ${c.branch}: ${a[3]}`);
			}
			break;
		}
		case "for-each-ref": { // local branches, and the remote-tracking refs under .git/refs/remotes (r.remoteBranch)
			if (sub !== "--format=%(objectname) %(refname)") break;
			const all = [...r.refs].map(([name, sha]) => [`refs/heads/${name}`, sha]);
			const walk = (dir, rel) => { for (const e of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).sort((x, y) => (x.name < y.name ? -1 : 1)) : []) { if (e.isDirectory()) walk(join(dir, e.name), `${rel}/${e.name}`); else all.push([`${rel}/${e.name}`, readFileSync(join(dir, e.name), "utf8").trim()]); } };
			walk(join(r.common, "refs/remotes"), "refs/remotes");
			return answer(0, all.filter(([ref]) => a.slice(1).some((p) => ref === p || ref.startsWith(`${p}/`))).map(([ref, sha]) => `${sha} ${ref}`).join("\n"));
		}
		}
		throw new Error(`the fake git has no answer for: git ${argv.join(" ")} (in ${cwd})`);

		function mergeBase(x, y) { const xs = new Set(history(rev(x))); return history(rev(y)).find((b) => xs.has(b)) ?? null; }
	};
	return m;
}

// p within pathspec q; q may carry git's :(icase) magic, which ignores case.
const under = (p, q) => {
	if (q.startsWith(":(icase)")) { p = p.toLowerCase(); q = q.slice(8).toLowerCase(); }
	return p === q || p.startsWith(`${q}/`) || q.startsWith(`${p}/`);
};
// The paths whose text differs between commit files `was` and `now` (within paths, a pathspec, when given), sorted, each
// with its lines added and removed, counted as a multiset of lines on each side.
function changes(was, now, paths = null) {
	const lines = (t) => (t === undefined ? [] : t.replace(/\n$/, "").split("\n"));
	return [...new Set([...was.keys(), ...now.keys()])].filter((p) => was.get(p) !== now.get(p) && (!paths || paths.some((q) => under(p, q)))).sort().map((p) => {
		const pool = lines(was.get(p));
		let ins = 0;
		for (const l of lines(now.get(p))) { const at = pool.indexOf(l); if (at >= 0) pool.splice(at, 1); else ins++; }
		return { p, ins, del: pool.length };
	});
}
// --stat's text for changes(): a line per path and the summary, or "" when nothing changed.
function stat(counts) {
	if (!counts.length) return "";
	const w = Math.max(...counts.map((c) => c.p.length)), nw = Math.max(...counts.map((c) => String(c.ins + c.del).length));
	const ins = counts.reduce((s, c) => s + c.ins, 0), del = counts.reduce((s, c) => s + c.del, 0), plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
	return [...counts.map((c) => ` ${c.p.padEnd(w)} | ${String(c.ins + c.del).padStart(nw)} ${"+".repeat(c.ins)}${"-".repeat(c.del)}`),
		` ${[plural(counts.length, "file") + " changed", ins && `${plural(ins, "insertion")}(+)`, del && `${plural(del, "deletion")}(-)`].filter(Boolean).join(", ")}`].join("\n");
}
const sameTree = (x, y) => x.size === y.size && [...x].every(([p, t]) => y.get(p) === t);

// ── the working tree ───────────────────────────────────────────────────────────────────────
// Ignore patterns as these tests write them: a path, a folder (trailing /, or any prefix), * within a name. .roundhouse/.gitignore's
// lines are anchored in .roundhouse/, as git reads a nested .gitignore (what roundhouse init writes there: /state.json).
function ignored(dir, common) {
	const read = (f) => { try { return readFileSync(f, "utf8").split("\n"); } catch { return []; } };
	const lines = [...read(join(dir, ".gitignore")), ...read(join(common, "info/exclude")), ...read(join(dir, ".roundhouse/.gitignore")).map((l) => l.trim() && !l.startsWith("#") ? `.roundhouse/${l.trim().replace(/^\//, "")}` : l)];
	const pats = lines.map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).map((l) => l.replace(/^\//, "").replace(/\/$/, ""));
	const res = pats.map((p) => new RegExp(`^${(p.includes("/") ? "" : "(?:.*/)?")}${p.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", "[^/]*").replaceAll("?", "[^/]")}(?:/.*)?$`));
	return (path) => res.some((re) => re.test(path));
}
// What git sees in the checkout at dir: files (path -> text: tracked ones, and the rest unless ignored), ignored (the
// ignored files' paths) and nested (the folders of nested checkouts).
function scan(dir, common, tracked = new Map()) {
	const files = new Map(), skipped = [], nested = [], skip = ignored(dir, common);
	const walk = (at) => {
		for (const e of readdirSync(at, { withFileTypes: true })) {
			const p = join(at, e.name), rel = relative(dir, p);
			if (e.name === ".git") continue;
			const off = skip(rel) && !tracked.has(rel) && ![...tracked.keys()].some((t) => t.startsWith(`${rel}/`));
			if (e.isSymbolicLink()) (off ? skipped.push(rel) : files.set(rel, `${LINK}${readlinkSync(p)}`));
			else if (e.isDirectory()) { if (existsSync(join(p, ".git"))) { if (!skip(rel)) nested.push(rel); } else walk(p); }
			else if (off) skipped.push(rel);
			else files.set(rel, readFileSync(p, "utf8"));
		}
	};
	walk(dir);
	return { files, ignored: skipped, nested };
}
// The working tree at dir moved from commit files `was` to `now`: what `was` tracked and `now` doesn't goes, `now`'s files
// are written. Untracked files stay; a tracked file changed in the tree is overwritten only when hard (reset --hard).
// dry: write nothing; return git's refusal (by: the command it names) when a path the move changes is locally modified
// (its text differs from `was`'s) or untracked and not ignored (common: the repo's .git, for its exclude file), else null.
function place(dir, was, now, { hard = false, dry = false, common = null, by = "checkout" } = {}) {
	if (dry) {
		const skip = ignored(dir, common), modified = [], untracked = [];
		for (const p of new Set([...was.keys(), ...now.keys()])) {
			if (was.get(p) === now.get(p)) continue;
			const here = onDisk(join(dir, p));
			if (here === null) continue;
			if (was.has(p) ? here !== was.get(p) : !skip(p)) (was.has(p) ? modified : untracked).push(p);
		}
		const list = (ps) => ps.sort().map((p) => `\t${p}\n`).join("");
		if (modified.length) return `error: Your local changes to the following files would be overwritten by ${by}:\n${list(modified)}Please commit your changes or stash them before you ${by === "merge" ? "merge" : "switch branches"}.\nAborting`;
		if (untracked.length) return `error: The following untracked working tree files would be overwritten by ${by}:\n${list(untracked)}Please move or remove them before you ${by === "merge" ? "merge" : "switch branches"}.\nAborting`;
		return null;
	}
	for (const p of was.keys()) if (!now.has(p)) rmSync(join(dir, p), { force: true });
	for (const [p, text] of now) {
		const file = join(dir, p);
		if (!hard && was.get(p) === text && existsSync(file)) continue;
		mkdirSync(dirname(file), { recursive: true });
		rmSync(file, { force: true });
		if (text.startsWith(LINK)) symlinkSync(text.slice(LINK.length), file); else writeFileSync(file, text);
	}
}
// A path's text as a commit would hold it (a symlink's target after LINK), or null when it is missing or a folder.
function onDisk(file) {
	try {
		const st = lstatSync(file);
		return st.isSymbolicLink() ? `${LINK}${readlinkSync(file)}` : st.isFile() ? readFileSync(file, "utf8") : null;
	} catch { return null; }
}
// porcelain v1 entries ("XY path"), by path. all: --untracked-files=all; ignored: --ignored; paths: a pathspec.
function status(c, r, { all = false, ignored: withIgnored = false, paths = null }) {
	const head = r.headOf(c), was = r.files(head), { files: now, ignored: off, nested } = scan(c.dir, r.common, was);
	// an untracked (or ignored) file shows as the shallowest folder above it that holds nothing tracked, unless all
	const fold = (p) => {
		if (all) return p;
		const parts = p.split("/");
		for (let i = 1; i < parts.length; i++) {
			const d = parts.slice(0, i).join("/");
			if (![...was.keys()].some((t) => t.startsWith(`${d}/`))) return `${d}/`;
		}
		return p;
	};
	const out = new Map();
	for (const [p, text] of was) if (!now.has(p)) out.set(p, " D"); else if (now.get(p) !== text) out.set(p, " M");
	for (const p of now.keys()) if (!was.has(p)) out.set(fold(p), "??");
	for (const d of nested) out.set(all ? `${d}/` : fold(`${d}/x`), "??"); // a nested checkout is one folder: git never looks inside
	if (withIgnored) for (const p of off) if (!out.has(fold(p))) out.set(fold(p), "!!");
	return [...out].filter(([p]) => !paths || paths.some((q) => under(p.replace(/\/$/, ""), q)))
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([p, xy]) => `${xy} ${p}`);
}
