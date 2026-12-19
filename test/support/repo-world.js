// A world of repos with no git in them, for the tests of what roundhouse's read-and-report commands show or decide
// (tower, status, init, doctor, project): each command's main runs in this process on w.run, which answers git from
// the world's model of each repo (test/support/git-model.js) and kata, omp and tern from the world; any other command throws,
// so a test that would start a process fails instead. Nothing waits on real time: ages come from ROUNDHOUSE_NOW or a
// test's clock.
//
// Files are real: a repo is a scratch folder with a .git folder, its state (the project's state dir under w.env's XDG state home), config, links and
// working tree are what the commands read and write; w.repo(dir) is the model's repo (r.commit(), r.worktree(),
// r.refs, r.config ...). w.run(cmd, opts) is runCommand-shaped ({ code, out, err, signal, timedOut }, out trimmed unless
// trim: false) and logs each call in w.calls ({ cmd, cwd }). w.override(fn): fn(cmd, opts) answers first (an answer, or
// undefined to fall through), for a command failing or timing out. w.main(main, argv, opts) runs a command's main on the world.
import { chmodSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { MIN_TERN, OPTIONAL_TOOLS, TOOLS } from "../../src/runtime/platform.ts";
import { fakeKata } from "./fake-loop-kata.js";
import { answer, gitModel } from "./git-model.js";
import { identify } from "./identity.js";
import { scratchDir } from "./loop-fixture.js";

export { answer };
// The roundhouse checkout these tests run from: doctor asks git for its HEAD.
export const TOOL_DIR = resolve(import.meta.dir, "../..");
const real = (p) => { try { return realpathSync(p); } catch { return null; } };

// root: where the world's scratch folder goes (test/src/projects/project.test.js: not under /tmp, which `projects candidates` hides).
export function repoWorld({ prefix = "roundhouse-world-", root } = {}) {
	const base = root ? scratchDir(prefix, root) : scratchDir(prefix);
	const home = join(base, "home"), bin = join(base, "bin"), tmp = join(base, "tmp");
	for (const d of [home, bin, tmp]) mkdirSync(d);
	// Only what a command reads: no developer's KATA_*, ROUNDHOUSE_* or XDG_* reaches it. omp's session directory is the
	// whole world, so a transcript a test writes anywhere in it is one ompUsage reads.
	const env = { HOME: home, PATH: bin, TMPDIR: tmp, XDG_CONFIG_HOME: join(home, ".config"), XDG_STATE_HOME: join(home, ".state"), TERN_PLUGIN_DATA: "", PI_CODING_AGENT_SESSION_DIR: base };
	const model = gitModel(), overrides = [];
	// ompWorktree false: the world's omp has no `omp worktree add`; ternVersion: what `tern --version` names (null: it fails)
	const w = { base, home, bin, tmp, env, repos: model.repos, calls: [], modelRoles: null, ompWorktree: true, ternVersion: MIN_TERN, tern: { sessions: [] }, toolHead: "70017001".padEnd(40, "0") };

	// name on PATH (w.bin): an empty executable (Bun.which only looks), or a link to target.
	w.onPath = (name, target = null) => {
		const p = join(bin, name);
		if (target) symlinkSync(target, p);
		else { writeFileSync(p, ""); chmodSync(p, 0o755); }
		return p;
	};
	for (const t of [...TOOLS, ...OPTIONAL_TOOLS, "lockf"]) w.onPath(t);

	// A repo at dir (made if missing) with branch main checked out there; a first commit of its working tree unless
	// commit: false (an empty repo: no main).
	w.repo = model.repo;
	// A repo that roundhouse init has set up: its identity (.roundhouse/state.json, ignored) and state dir, which r.state names.
	w.identified = (dir, opts) => { const r = model.repo(dir, opts); r.state = identify(r.dir, w.env); return r; };

	w.override = (fn) => overrides.push(fn);
	w.run = async (cmd, opts = {}) => {
		w.calls.push({ cmd, cwd: opts.cwd });
		let r;
		for (const fn of overrides) if ((r = await fn(cmd, opts)) !== undefined) break;
		if (r === undefined) {
			if (cmd[0] === "git") {
				if (!opts.cwd) throw new Error(`git ${cmd.slice(1).join(" ")} without a cwd: it would run in the test's own directory`);
				r = real(opts.cwd) === TOOL_DIR && cmd.slice(1).join(" ") === "rev-parse --verify --quiet HEAD" ? answer(0, w.toolHead) : model.git(cmd.slice(1), opts.cwd);
			} else if (cmd[0] === "kata") {
				try { r = fakeKata(cmd.slice(1), { cwd: opts.cwd ?? base, home: (opts.env ?? env).HOME }); } catch (e) { r = answer(1, "", e.message); }
			} else if (cmd.join(" ") === "omp config list --json") r = w.modelRoles ? answer(0, JSON.stringify({ modelRoles: { value: w.modelRoles }, modelPresets: {}, modelPreset: {} })) : answer(1, "", "omp: can't read its config");
			else if (cmd.join(" ") === "omp worktree --help") r = answer(0, w.ompWorktree === false ? "List or clear managed worktrees" : "List or clear managed Git and ovnfs worktrees, or add a linked Git worktree at a path\n  omp worktree add ../feature");
			else if (cmd.join(" ") === "tern inspect --json") r = w.tern ? answer(0, JSON.stringify(w.tern)) : answer(1, "", "tern: daemon not answering");
			else if (cmd.join(" ") === "tern --version") r = w.ternVersion ? answer(0, `tern ${w.ternVersion} (201d3ca)`) : answer(1, "", "tern: unknown flag");
			else throw new Error(`the world runs no ${cmd.join(" ")}`);
		}
		return opts.trim === false ? r : { ...r, out: r.out.trim() };
	};

	// gh on PATH, answering prFindings' reads as GitHub would for repo o/r; the settings returned can change between
	// runs: signedIn, mergeCommitAllowed, autoMergeAllowed, rules (main's rulesets), protection (main's required
	// reviews: null is unprotected, gh's 404; "forbidden" is a 403, not an admin), and ci (main's commit as the CI query
	// reads it: { oid, statusCheckRollup }, null rollup for a commit with no check run or status at all).
	w.github = (opts = {}) => {
		const s = { signedIn: true, mergeCommitAllowed: true, autoMergeAllowed: true, rules: [], protection: null, ci: { oid: "c".repeat(40), statusCheckRollup: { state: "SUCCESS", contexts: { nodes: [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }] } } }, ...opts };
		w.onPath("gh");
		w.override((cmd) => {
			if (cmd[0] !== "gh") return undefined;
			const a = cmd.slice(1).join(" ");
			if (a === "auth status") return s.signedIn ? answer(0, "github.com\n  ✓ Logged in to github.com") : answer(1, "", "You are not logged into any GitHub hosts. To log in, run: gh auth login");
			if (a === "repo view --json nameWithOwner,mergeCommitAllowed,autoMergeAllowed") return answer(0, JSON.stringify({ nameWithOwner: "o/r", mergeCommitAllowed: s.mergeCommitAllowed, autoMergeAllowed: s.autoMergeAllowed }));
			if (a === "api repos/o/r/rules/branches/main") return answer(0, JSON.stringify(s.rules));
			if (cmd[1] === "api" && cmd[2] === "graphql") return answer(0, JSON.stringify({ data: { repository: { object: s.ci } } }));
			if (a === "api repos/o/r/branches/main/protection/required_pull_request_reviews")
				return s.protection === null ? answer(1, '{"message":"Branch not protected","status":"404"}', "gh: Branch not protected (HTTP 404)")
					: s.protection === "forbidden" ? answer(1, "", "gh: Resource not accessible by integration (HTTP 403)") : answer(0, JSON.stringify(s.protection));
			return undefined;
		});
		return s;
	};

	// main({ argv, cwd, env, run, stdout, stderr, ...deps }) on the world: { code, out, err }, each printed line ending
	// "\n". env adds to the world's; cwd defaults to the first repo; flock (init's setup lock) is granted in-process.
	w.main = async (main, argv, { cwd = w.repos[0]?.dir ?? base, env: extra = {}, ...deps } = {}) => {
		const out = [], err = [];
		const flock = async () => ({ code: 0, pid: undefined, guard() {}, release() {} });
		const code = await main({ argv, cwd, env: { ...env, ...extra }, run: w.run, stdout: (t) => out.push(`${t}\n`), stderr: (t) => err.push(`${t?.stack ?? t}\n`), flock, ...deps });
		return { code, out: out.join(""), err: err.join("") };
	};
	return w;
}
