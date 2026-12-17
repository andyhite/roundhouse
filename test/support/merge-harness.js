// roundhouse merge in-process: src/publish/merge.ts's startMerge on fakes, for the tests of what merge decides
// (test/src/publish/merge.test.js). A world is one repo with no git in it: git is answered from its model (commits with their
// parents and .roundhouse/config.json, branches, worktrees, branch.main.remote), the publish lock is a map, roundhouse verify
// is a check the world's onCheck(c) ends (c.exit(code); by default it passes at once), and the push goes to a remote
// the test made (w.remote: it takes the push, rejects it, or hangs until killed); gh is GitHub as w.github() models it
// (publish "pr"). The lock's holder line,
// published/<sha>.json (in the world's project state dir, w.state) and the remotes' tracking refs (status reads them) are real files in the world's .git. A
// merge's pid is a number no process has. No real time passes: until() and ended() let what is due settle, then move
// the clock to its next timer, until what they wait for is true; with no timer left they fail at once.
//
// What only a process shows (a signal reaching roundhouse merge, the kernel dropping a dead merge's lock, hooks, the
// push's process group, a real publish and push) stays with the process tests in test/src/publish/merge.test.js.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { CONFIG } from "../../src/config/load.ts";
import { startMerge } from "../../src/publish/merge.ts";
import { main as pushMain } from "../../src/publish/push.ts";
import { main as statusMain } from "../../src/status/status.ts";
import { fakeClock } from "./loop-harness.js";
import { scratchDir } from "./loop-fixture.js";
import { identify } from "./identity.js";
import { testPlatform } from "./verify-harness.js";

const answer = (code = 0, out = "", err = "") => ({ code, out, err, signal: null, timedOut: false });
const text = (config) => (config === null ? null : typeof config === "string" ? config : JSON.stringify(config));

// One repo: main at a commit whose .roundhouse/config.json is config (an object, a string for a file that isn't JSON, null
// for none), checked out at w.root; branch feat one commit ahead (w.sha), checked out at w.wt.path. platform: the OS its
// merges are told they run on (testPlatform(): POSIX's, or Windows' for bothPlatforms' second run).
export function mergeWorld({ config = { check: "scripts/check" }, platform = testPlatform() } = {}) {
	const clock = fakeClock(), base = scratchDir("roundhouse-merge-");
	const root = join(base, "repo"), common = join(root, ".git");
	mkdirSync(common, { recursive: true });
	const env = { HOME: base, XDG_CONFIG_HOME: join(base, ".config"), XDG_STATE_HOME: join(base, ".state") };
	const state = identify(root, env); // the project state dir: where merge keeps its records (the publish lock stays in .git)
	const commits = new Map(), refs = new Map(); // sha -> { parents, config (its text), from (the sha a rebase replayed) }; branch -> sha
	const w = {
		clock, root, common, state, env, refs, locks: new Map(), remotes: new Map(), worktrees: [], checks: [], pushes: [],
		added: [], // each command that made a worktree (omp worktree add, or git worktree add with clone false)
		remote: null, // branch.main.remote, unset by default (git then pushes to origin)
		refLocked: false, // git can't take main's ref lock: the fast-forward fails
		keepFails: false, // reset --keep refuses (a local change it would lose): the branch stays where it was
		onGit: null, // (args, dir): called before each git command is answered (a race a test stages)
		conflicts: new Set(), // commits a rebase can't replay cleanly
		live: new Set(), // the pids of the merges still running (alive)
		onCheck: (c) => c.exit(0),
		// No issue owns any branch: merge publishes by the project's defaults (src/publish/plan.ts).
		kata: (args) => { if (args.join(" ") === "list --limit 0 --json") return answer(0, "[]"); throw new Error("this world has no kata"); },
		gh: () => { throw new Error("this world has no gh"); },
	};
	let n = 0, pids = 7_000_000;

	// A new commit on branch name (its tip's child unless parents), with config (default: its first parent's) and files,
	// the other paths it changes.
	w.commit = (name, { config: next, parents, files = [] } = {}) => {
		const tip = refs.get(name), sha = (++n).toString(16).padStart(7, "0").padEnd(40, "e");
		const ps = parents ?? (tip ? [tip] : []);
		commits.set(sha, { parents: ps, files, config: next === undefined ? commits.get(ps[0])?.config ?? null : text(next) });
		refs.set(name, sha);
		return sha;
	};
	w.worktree = (path, name) => { const t = { path, ref: name ? `refs/heads/${name}` : null, head: null, dirty: "", broken: false }; w.worktrees.push(t); return t; };
	const head = (t) => (t.ref ? refs.get(t.ref.slice("refs/heads/".length)) : t.head);
	const resolve = (rev, t) => {
		if (rev === "HEAD") return head(t);
		if (rev.startsWith("refs/heads/")) return refs.get(rev.slice("refs/heads/".length));
		const remote = /^refs\/remotes\/(.+)\/main$/.exec(rev);
		if (remote) return w.remotes.get(remote[1])?.tracking ?? undefined;
		return commits.has(rev) ? rev : undefined;
	};
	const isAncestor = (a, b) => {
		for (const seen = new Set(), todo = [b]; todo.length;) {
			const c = todo.pop();
			if (c === a) return true;
			if (!seen.has(c)) { seen.add(c); todo.push(...commits.get(c).parents); }
		}
		return false;
	};
	// Whether the tree at tip has sha's change: sha itself or a rebased copy of it is an ancestor of tip.
	w.carries = (tip, sha) => {
		for (const seen = new Set(), todo = [tip]; todo.length;) {
			const c = todo.pop();
			if (c === sha || commits.get(c).from === sha) return true;
			if (!seen.has(c)) { seen.add(c); todo.push(...commits.get(c).parents); }
		}
		return false;
	};
	// The commit checked out at path (a branch's tip, or a detached HEAD).
	w.headAt = (path) => head(w.worktrees.find((x) => x.path === path));

	const git = (dir, a) => {
		const s = a.join(" "), t = w.worktrees.find((x) => x.path === dir);
		if (s === "rev-parse --path-format=absolute --git-common-dir") return answer(0, common);
		if (a[0] === "merge-base" && a[1] === "--is-ancestor") {
			const x = resolve(a[2], t), y = resolve(a[3], t);
			return !x || !y ? answer(128, "", `fatal: Not a valid commit name ${x ? a[3] : a[2]}`) : answer(isAncestor(x, y) ? 0 : 1);
		}
		if (a[0] === "rev-parse" && a[1] === "--short") return answer(0, resolve(a[2], t).slice(0, 7));
		if (a[0] === "cat-file" && a[1] === "-e") return commits.has(a[2].replace(/\^\{commit\}$/, "")) ? answer(0) : answer(1, "", `fatal: Not a valid object name ${a[2]}`);
		if (a[0] === "rev-parse" && a[1] === "--verify") { const x = resolve(a.at(-1), t); return x ? answer(0, x) : answer(1); }
		if (s === "worktree list --porcelain") return answer(0, w.worktrees.map((x) => `worktree ${x.path}\nHEAD ${head(x)}\n${x.ref ? `branch ${x.ref}` : "detached"}`).join("\n\n"));
		if (s === "worktree prune") return answer(0);
		if (a[0] === "worktree" && a[1] === "add") { w.worktree(a.at(-2)).head = resolve(a.at(-1)); w.added.push(["git", ...a]); return answer(0); }
		if (a[0] === "worktree" && a[1] === "remove") { w.worktrees = w.worktrees.filter((x) => x.path !== a.at(-1)); return answer(0); }
		if (!t) throw new Error(`the fake git has no worktree at ${dir} for: git ${s}`);
		// rebase --onto <onto> <upstream> <commit>: replays commit's first-parent line back to upstream onto onto, detached.
		if (a[0] === "rebase" && a[1] === "--onto") {
			const line = [];
			for (let c = resolve(a[4], t); c && !isAncestor(c, resolve(a[3], t)); c = commits.get(c).parents[0]) line.unshift(c);
			const bad = line.find((c) => w.conflicts.has(c));
			if (bad) return answer(1, "", `CONFLICT (content): Merge conflict in f.txt\nerror: could not apply ${bad.slice(0, 7)}... ${bad.slice(0, 7)}`);
			let tip = resolve(a[2], t);
			for (const c of line) {
				const sha = (++n).toString(16).padStart(7, "0").padEnd(40, "e");
				commits.set(sha, { parents: [tip], config: commits.get(tip).config, from: commits.get(c).from ?? c });
				tip = sha;
			}
			t.head = tip;
			return answer(0);
		}
		if (s === "rebase --abort") return answer(0);
		if (a[0] === "checkout" && a.includes("--detach")) { t.head = resolve(a.at(-1), t); return answer(0); }
		if (a[0] === "reset" && a.includes("--keep")) {
			if (w.keepFails) return answer(128, "", `error: Entry 'f.txt' not uptodate. Cannot merge.\nfatal: Could not reset index file to revision '${a.at(-1)}'.`);
			refs.set(t.ref.slice("refs/heads/".length), resolve(a.at(-1), t));
			return answer(0);
		}
		if (s === "symbolic-ref -q HEAD") return t.ref ? answer(0, t.ref) : answer(1);
		if (a[0] === "status") return t.broken ? answer(128, "", "fatal: index file smaller than expected") : answer(0, a.includes("--untracked-files=no") ? t.dirty.split("\n").filter((l) => l && !l.startsWith("??")).join("\n") : t.dirty);
		// diff --name-only <x> <y> -- <pathspec>…: the paths y's commits x lacks change (.roundhouse/config.json when its text
		// differs), within a pathspec (:(icase) ignores case).
		if (a[0] === "diff" && a[1] === "--name-only" && a[4] === "--") {
			const x = resolve(a[2], t), y = resolve(a[3], t), paths = new Set();
			if (commits.get(x).config !== commits.get(y).config) paths.add(CONFIG);
			for (const seen = new Set(), todo = [y]; todo.length;) {
				const c = todo.pop();
				if (seen.has(c) || isAncestor(c, x)) continue;
				seen.add(c);
				for (const f of commits.get(c).files ?? []) paths.add(f);
				todo.push(...commits.get(c).parents);
			}
			const within = (p, q) => { if (q.startsWith(":(icase)")) { p = p.toLowerCase(); q = q.slice(8).toLowerCase(); } return p === q || p.startsWith(`${q}/`); };
			return answer(0, [...paths].filter((p) => a.slice(5).some((q) => within(p, q))).sort().join("\n"));
		}
		if (a[0] === "ls-files") return answer(0); // identity untracked
		if (a[0] === "show" && a[1].endsWith(`:${CONFIG}`)) {
			const c = commits.get(resolve(a[1].slice(0, -`:${CONFIG}`.length), t))?.config;
			return c == null ? answer(128, "", `fatal: path '${CONFIG}' does not exist in '${a[1]}'`) : answer(0, c);
		}
		if (a[0] === "merge" && a[1] === "--ff-only") {
			const name = t.ref.slice("refs/heads/".length), from = refs.get(name);
			if (w.refLocked) return answer(128, "", `fatal: Unable to create '${common}/refs/heads/${name}.lock': File exists.`);
			if (!isAncestor(from, a[2])) return answer(128, "", "fatal: Not possible to fast-forward, aborting.");
			refs.set(name, a[2]);
			return answer(0, `Updating ${from.slice(0, 7)}..${a[2].slice(0, 7)}\nFast-forward`);
		}
		if (a[0] === "update-ref" && a[1] === "-m" && a[3].startsWith("refs/heads/")) {
			const name = a[3].slice("refs/heads/".length);
			if (w.refLocked || refs.get(name) !== a[5]) return answer(128, "", `fatal: update_ref failed for ref '${a[3]}': cannot lock ref '${a[3]}': is at ${refs.get(name)} but expected ${a[5]}`);
			refs.set(name, a[4]);
			w.updateRefMessage = a[2];
			return answer(0);
		}
		// branch <name> <start>: a new branch, refused where one is (git never moves an existing branch without -f)
		if (a[0] === "branch" && a.length === 3) {
			if (refs.has(a[1])) return answer(128, "", `fatal: a branch named '${a[1]}' already exists`);
			refs.set(a[1], resolve(a[2], t));
			return answer(0);
		}
		if (s === "config branch.main.remote") return w.remote ? answer(0, w.remote) : answer(1);
		throw new Error(`the fake git has no answer for: git ${s}`);
	};
	const run = async (cmd, { cwd, env: e } = {}) => {
		if (cmd[0] === "kata") return w.kata(cmd.slice(1));
		if (cmd[0] === "gh") return w.gh(cmd.slice(1), { cwd, env: e });
		// omp worktree add -q --detach -C <root> <path> <commit>: the train's worktree, as a clone (the world has no files to carry).
		if (cmd.slice(0, 3).join(" ") === "omp worktree add") { w.worktree(cmd.at(-2)).head = resolve(cmd.at(-1)); w.added.push(cmd); return answer(0); }
		if (cmd[0] !== "git") throw new Error(`the fake world runs only git, kata, gh and omp worktree add, not: ${cmd.join(" ")}`);
		let a = cmd.slice(1), dir = cwd;
		if (a[0] === "-C") { dir = a[1]; a = a.slice(2); }
		await w.onGit?.(a, dir);
		return git(dir, a);
	};

	// A remote named name: it takes pushes unless reject (the remote's message: it refuses them) or hang (a push to it
	// runs until it is killed). Its tracking ref (refs/remotes/<name>/main) follows each push it takes.
	w.addRemote = (name, { reject = null, hang = false } = {}) => {
		const r = { name, reject, hang, main: null, tracking: null, branches: new Map() };
		w.remotes.set(name, r);
		return r;
	};
	// git push <name> main by hand (the printed retry): the remote and its tracking ref take main.
	w.pushByHand = (name) => {
		const r = w.remotes.get(name);
		r.main = r.tracking = refs.get("main");
		mkdirSync(join(common, "refs/remotes", name), { recursive: true });
		writeFileSync(join(common, "refs/remotes", name, "main"), `${r.main}\n`);
	};

	// The push a remote takes, rejects or hangs on (see addRemote), as startMerge's and push.main's deps see it; sink
	// collects each push it was asked for, reads each ls-remote.
	const fakePush = (sink, reads = []) => (cmd, opts) => {
		const read = cmd.includes("ls-remote"), name = cmd.at(-2), r = w.remotes.get(name), ref = /^(\w+):refs\/heads\/(.+)$/.exec(cmd.at(-1));
		const lease = cmd.find((x) => x.startsWith("--force-with-lease="))?.slice("--force-with-lease=".length).split(":");
		let done;
		const p = { cmd, env: opts.env, signals: [], ended: false, exited: new Promise((res) => { done = res; }) };
		const end = (result) => { if (!p.ended) { p.ended = true; done(result); } };
		p.kill = (sig) => { p.signals.push(sig); end({ code: 128 + constants.signals[sig], out: "" }); };
		(read ? reads : w.pushes).push(p);
		if (!read) sink.push(p);
		if (read && r && !r.hang) {
			const at = r.branches.get(cmd.at(-1).slice("refs/heads/".length));
			end({ code: 0, out: at ? `${at}\t${cmd.at(-1)}` : "" });
			r.onRead?.(); // a push that lands between the read and the push
		} else if (!r) end({ code: 128, out: name.includes("://") ? `fatal: unable to access '${name}/': Failed to connect to 127.0.0.1 port 1` : `fatal: '${name}' does not appear to be a git repository\nfatal: Could not read from remote repository.` });
		else if (r.reject) end({ code: 1, out: `remote: ${r.reject}\nTo ${base}/${name}.git\n ! [remote rejected] main -> main (pre-receive hook declined)\nerror: failed to push some refs to '${base}/${name}.git'` });
		else if (ref && lease && (r.branches.get(ref[2]) ?? "") !== lease[1]) end({ code: 1, out: `To ${base}/${name}.git\n ! [rejected] ${ref[1].slice(0, 7)} -> ${ref[2]} (stale info)\nerror: failed to push some refs to '${base}/${name}.git'` });
		else if (ref && !r.hang) { r.branches.set(ref[2], ref[1]); end({ code: 0, out: "" }); }
		else if (!r.hang) { w.pushByHand(name); end({ code: 0, out: "" }); }
		return p;
	};

	// roundhouse push <args>, in-process on the world's git and remotes: its output (r.out, r.stdout, r.stderr), the pushes
	// it made and r.code once it ended. env adds to the world's.
	w.pushRetry = (args = [], { env: extra = {} } = {}) => {
		const r = { out: "", stdout: "", stderr: "", pushes: [], code: undefined };
		pushMain({
			argv: ["push", ...args], cwd: root, env: { ...env, ...extra }, run, push: fakePush(r.pushes), clock, pid: ++pids, signals: new EventEmitter(),
			stdout: (t) => { r.stdout += `${t}\n`; r.out += `${t}\n`; }, stderr: (t) => { r.stderr += `${t}\n`; r.out += `${t}\n`; },
		}).then((code) => { r.code = code; });
		return clock.until("roundhouse push to end", () => r.code !== undefined).then(() => r);
	};

	// GitHub, as gh sees it: g.prs ({ number, url, head (branch), base, title, body, state, auto: the merge method
	// auto-merge is on with (null: off; undefined: gh prints no autoMergeRequest), autoBy: who turned it on, cross: from a
	// fork's branch of that name, oid: its head commit when not what the branch's last push left }), g.calls (each gh argv)
	// and g.envs (its env). autoMergeAllowed false refuses gh pr merge --auto as GitHub does; fail: a gh subcommand
	// ("pr list" (capped at --limit, gh's default 30 without one, as gh does), "pr create", "pr merge", "pr view", "auth status") that fails with that message; on: a gh subcommand to
	// the callback run before it answers (someone acting on GitHub meanwhile). A pull request's head commit is what the
	// branch's last push left on the remote (the world's first). repo view answers the repo's settings (o/r, merge
	// commits allowed unless mergeCommitAllowed is false); api answers no ruleset and no classic protection.
	w.github = ({ autoMergeAllowed = true, mergeCommitAllowed = true, fail = {}, on = {} } = {}) => {
		const g = { prs: [], calls: [], envs: [], autoMergeAllowed, fail, on };
		const pushed = (branch) => [...w.remotes.values()][0]?.branches.get(branch) ?? null;
		const auto = (p) => (p.auto === undefined ? {} : { autoMergeRequest: p.auto === null ? null : { mergeMethod: p.auto.toUpperCase(), enabledBy: { login: p.autoBy ?? "roundhouse" } } });
		w.gh = (a, { env: e } = {}) => {
			g.calls.push(a);
			g.envs.push(e);
			const sub = a.slice(0, 2).join(" "), opt = (k) => a[a.indexOf(k) + 1];
			g.on[sub]?.(a);
			if (g.fail[sub]) return answer(1, "", g.fail[sub]);
			if (sub === "auth status") return answer(0, "Logged in to github.com");
			if (sub === "repo view") return answer(0, JSON.stringify({ nameWithOwner: "o/r", mergeCommitAllowed, autoMergeAllowed: g.autoMergeAllowed }));
			if (a[0] === "api") return a[1].endsWith("/rules/branches/main") ? answer(0, "[]") : answer(1, "", "gh: Not Found (HTTP 404)");
			if (sub === "pr list") return answer(0, JSON.stringify(g.prs.filter((p) => p.state === "OPEN" && (!a.includes("--head") || p.head === opt("--head")) && (!a.includes("--base") || p.base === opt("--base"))).slice(0, a.includes("--limit") ? Number(opt("--limit")) : 30).map((p) => ({ number: p.number, url: p.url, headRefName: p.head, baseRefName: p.base, isCrossRepository: Boolean(p.cross), ...auto(p) }))));
			if (sub === "pr view") {
				const p = g.prs.find((x) => x.number === Number(a[2]));
				return p ? answer(0, JSON.stringify({ number: p.number, url: p.url, state: p.state, headRefName: p.head, baseRefName: p.base, headRefOid: p.oid ?? pushed(p.head), isCrossRepository: Boolean(p.cross), ...auto(p) })) : answer(1, "", `GraphQL: Could not resolve to a PullRequest with the number of ${a[2]}.`);
			}
			if (sub === "pr create") {
				const number = 100 + g.prs.length, url = `https://github.com/o/r/pull/${number}`;
				g.prs.push({ number, url, head: opt("--head"), base: opt("--base"), title: opt("--title"), body: opt("--body"), state: "OPEN", auto: null });
				return answer(0, url);
			}
			if (sub === "pr merge") {
				const p = g.prs.find((x) => x.number === Number(a[2]));
				if (!g.autoMergeAllowed) return answer(1, "", "GraphQL: Auto merge is not allowed for this repository (enablePullRequestAutoMerge)");
				if (pushed(p.head) !== opt("--match-head-commit")) return answer(1, "", "GraphQL: Head sha didn't match expected head sha (enablePullRequestAutoMerge)");
				p.auto = ["--merge", "--rebase", "--squash"].find((m) => a.includes(m)).slice(2);
				return answer(0);
			}
			throw new Error(`the fake gh has no answer for: gh ${a.join(" ")}`);
		};
		return g;
	};

	// roundhouse merge <args>: its output (m.out, both streams in order; m.stdout, m.stderr), its checks and pushes, and
	// m.code once it ended. env adds to the world's.
	w.merge = (args, { env: extra = {} } = {}) => {
		const m = { pid: ++pids, out: "", stdout: "", stderr: "", checks: [], pushes: [], reads: [], code: undefined };
		const flock = async (file) => {
			if (w.locks.has(file)) return { code: 75 };
			w.locks.set(file, m);
			return { code: 0, release: () => { if (w.locks.get(file) === m) w.locks.delete(file); } };
		};
		// roundhouse verify: ends with c.exit(code); a signal ends it as the check it stops would (128+n), unless the
		// test made it stubborn first.
		const verify = (argv, { cwd }) => {
			let done;
			const c = { argv, cwd, signals: [], code: undefined, stubborn: false, exited: new Promise((r) => { done = r; }), cleanup() {} };
			c.exit = (code = 0) => { if (c.code === undefined) { c.code = code; done(code); } };
			c.signal = (sig) => { c.signals.push(sig); if (!c.stubborn) c.exit(128 + constants.signals[sig]); };
			w.checks.push(c);
			m.checks.push(c);
			w.onCheck(c);
			return c;
		};
		const push = fakePush(m.pushes, m.reads);
		w.live.add(m.pid);
		m.handle = startMerge({
			argv: ["merge", ...args], cwd: root, env: { ...env, ...extra }, run, flock, verify, push, clock, pid: m.pid, alive: (p) => w.live.has(p), exit: () => {}, platform, which: () => "/fake/bin/gh",
			stdout: (t) => { m.stdout += `${t}\n`; m.out += `${t}\n`; }, stderr: (t) => { m.stderr += `${t}\n`; m.out += `${t}\n`; },
		});
		m.signal = (sig) => m.handle.signal(sig);
		m.handle.exited.then((code) => { m.code = code; w.live.delete(m.pid); });
		return m;
	};

	w.until = clock.until;
	w.ended = async (m) => { await w.until(`the merge (pid ${m.pid}) to end`, () => m.code !== undefined); return m; };
	// roundhouse merge <args>, to its end.
	w.publish = (args, opts) => w.ended(w.merge(args, opts));

	// roundhouse status or history <args> in the repo, in-process, on the world's git: { code, out }.
	w.cli = async (...args) => {
		let out = "";
		const code = await statusMain({ argv: args, cwd: root, env, run, alive: () => false, stdout: (t) => { out += `${t}\n`; }, stderr: (t) => { out += `${t}\n`; } });
		return { code, out };
	};
	w.json = async (...args) => JSON.parse((await w.cli(...args, "--json")).out);
	w.pub = (sha) => JSON.parse(readFileSync(join(state, "published", `${sha}.json`), "utf8"));
	w.integ = (sha) => JSON.parse(readFileSync(join(state, "integrated", `${sha}.json`), "utf8"));
	// log.jsonl lines as the loop's finalize writes them for sessions whose work landed at these SHAs
	w.landed = (shas) => {
		mkdirSync(state, { recursive: true });
		writeFileSync(join(state, "log.jsonl"), shas.map((sha, i) => JSON.stringify({ runId: `r${i}`, id: `i${i}`, role: "evaluator", status: "closed", exit: 0, end: `2026-01-0${i + 1}T00:00:00Z`, landed: true, handoff: { commit: sha } })).join("\n") + "\n");
	};

	w.commit("main", { config });
	w.main = w.worktree(root, "main");
	refs.set("feat", refs.get("main"));
	w.wt = w.worktree(join(base, "wt"), "feat");
	w.sha = w.commit("feat");
	return w;
}
