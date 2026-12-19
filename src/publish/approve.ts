// roundhouse approve <id> [--now]: applies the change a session proposed to the guarded files (AGENTS.md,
//   .roundhouse/config.json, .omp; the handoff tool's proposal, saved in <project state dir>/proposals/<id>.json) to main, as one
//   commit naming the issue, then records the approval and drops the proposal. Only once the issue's branch is in main,
//   so main's AGENTS.md never describes code main lacks: its branch is an ancestor of main, or, the branch gone (the
//   loop deletes it once it landed), the issue is closed. --now applies it before that (a config line the code needs to
//   land with). The commit is built on main's tree in a temporary index, so no checkout changes but main's own: where
//   main is checked out it is fast-forwarded there (git refuses if that would overwrite local changes), elsewhere the
//   ref moves by compare-and-swap. A patch that doesn't apply to main changes nothing and names the file and hunk.
//   Before anything else it reads the paths the patch itself touches (both sides of a rename) and refuses, changing
//   nothing and keeping the proposal, unless every one is a guarded path (GUARDED in src/publish/guarded.ts); those paths, not the
//   proposal's files field, are what the commit message and the summary list.
//   Not pushed: the next roundhouse merge pushes main.
// roundhouse approve <id> --reject -m <why>: comments the reason on the issue, records the rejection and drops the proposal.
// Either takes --patch <sha256>, the patch the human reviewed (roundhouse waiting's proposal.digest): a proposal whose
// patch has changed since (a session proposed again) is refused, changing nothing and keeping it, so what is applied or
// dropped is only what was shown. --checkout <uuid> (the Project view passes its project's id) refuses, changing nothing,
// unless the checkout it runs in holds that identity now (notProject in src/runtime/project-state.ts).
// roundhouse approve <id> --show: prints the stored patch whole, as the block's truncated preview offers; changes nothing.
// Both are the human's: under ROUNDHOUSE_MANAGED=1 (a loop's session) it refuses before reading anything (the bash
// guard, bashRefusal in src/integrations/session-guard.ts, refuses it typed). Not a sandbox: it catches honest mistakes.
// Each decision is appended to <project state dir>/approvals.jsonl: { at, id, decision: approved | rejected, by (kata
// whoami), files, branch, commit (approved: main's new commit), now (approved), reason (rejected) }.
// main(deps) as src/issues/reply.ts's: argv as after `roundhouse`, commands through run, platform the OS (process.platform's
// names: on Windows a patch's path may use either separator), returns the exit code (0 done, 1 refused or failed, 2 usage).
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runCommand, type CommandOptions, type RunCommand } from "../runtime/command.ts";
import { messageOf } from "../issues/failure.ts";
import { normalizeShow } from "../issues/status.ts";
import type { Must } from "../loop/types.ts";
import { kataProject } from "../projects/setup.ts";
import { GUARDED, guardedPath, identityPath, proposalsDir } from "./guarded.ts";
import { isUuid, notProject, requireState } from "../runtime/project-state.ts";
import { isRecord, readJson } from "../runtime/files.ts";
import { patchDigest } from "./patch.ts";

const usage = "usage: roundhouse approve <id> [--now] [--patch <sha256>] [--checkout <uuid>] | roundhouse approve <id> --reject -m <why> [--patch <sha256>] [--checkout <uuid>] | roundhouse approve <id> --show";
const FAILED = Symbol("failed");

// The hunk of patch that git reported failing ("patch failed: <file>:<line>", line being the hunk's old start), as its
// @@ header, or null.
export function failedHunk(patch: string, file: string, line: number): string | null {
	let cur: string | null = null, header = false;
	for (const l of patch.split("\n")) {
		if (l.startsWith("diff --git ")) { cur = null; header = true; continue; }
		if (header && l.startsWith("--- ") && !l.endsWith("/dev/null")) cur = l.slice(4);
		else if (header && l.startsWith("+++ ") && !l.endsWith("/dev/null")) cur = l.slice(4);
		else if (l.startsWith("@@ ")) {
			header = false;
			const at = /^@@ -(\d+)/.exec(l)?.[1];
			const name = cur?.replaceAll("\\", "/"), want = file.replaceAll("\\", "/");
			if (name && (name === want || name.endsWith(`/${want}`)) && Number(at) === line) return l;
		}
	}
	return null;
}

// The paths a patch touches, from git's own reading of it: apply --numstat -z names each file's new path (a rename's
// old one only in its "rename from" header, which a quoted name leaves quoted: not a guarded path, so refused).
export function patchPaths(numstat: string, patch: string): string[] {
	const paths = new Set(numstat.split("\0").filter(Boolean).map((e) => e.split("\t").slice(2).join("\t")).filter(Boolean));
	for (const l of patch.split("\n")) if (l.startsWith("rename from ")) paths.add(l.slice("rename from ".length));
	return [...paths];
}

// Where refs/heads/main is checked out, or "" (must: the caller's git runner that fails on an error).
export async function mainWorktree(must: Must): Promise<string> {
	let path = "", mainWt = "";
	for (const l of (await must(["git", "worktree", "list", "--porcelain"])).split("\n")) {
		if (l.startsWith("worktree ")) path = l.slice("worktree ".length);
		else if (l === "branch refs/heads/main") mainWt = path;
	}
	return mainWt;
}
// What commitToMain takes: git through run (the result is read) and must (fails on an error), where it runs, the folder for
// its temporary index, how to change that index, the commit's message and the ref move's reason, and optionally the main
// commit it must build on (what the caller read; default main now).
export interface CommitToMainDeps {
	run: RunCommand;
	must: Must;
	cwd: string;
	env: NodeJS.ProcessEnv;
	tmp: string;
	stage: (index: { cwd: string; env: NodeJS.ProcessEnv }, base: string) => Promise<void>;
	message: string;
	reason: string;
	base?: string;
}
// One commit on main's tree, built in a temporary index (tmp/index) so no checkout changes but main's own, then main
// moved to it: fast-forwarded where it is checked out (git refuses if that would overwrite local changes), elsewhere by
// compare-and-swap on the ref. stage(index, base) changes the index ({ cwd, env } for must). roundhouse approve and
// roundhouse config --project share it. moved: the move's result; nonzero code, main untouched, as when main is no
// longer base (a commit built on what the caller read never replaces one made since).
export async function commitToMain({ run, must, cwd, env, tmp, stage, message, reason, base: given }: CommitToMainDeps) {
	const index = { cwd, env: { ...env, GIT_INDEX_FILE: join(tmp, "index") } };
	const base = given ?? await must(["git", "rev-parse", "--verify", "-q", "refs/heads/main"]);
	await must(["git", "read-tree", base], index);
	await stage(index, base);
	const tree = await must(["git", "write-tree"], index);
	const commit = await must(["git", "commit-tree", tree, "-p", base, "-m", message]);
	const mainWt = await mainWorktree(must);
	// a checked-out main moves by merge --ff-only, which has no expected old value: check it is still base first
	const now = mainWt ? await must(["git", "rev-parse", "--verify", "-q", "refs/heads/main"]) : base;
	const moved = now !== base
		? { code: 1, signal: null, out: "", err: `main moved to ${now.slice(0, 12)} since ${base.slice(0, 12)} was read`, timedOut: false }
		: mainWt
			? await run(["git", "-C", mainWt, "merge", "--ff-only", "-q", commit], { cwd, env })
			: await run(["git", "update-ref", "-m", reason, "refs/heads/main", commit, base], { cwd, env });
	return { base, commit, moved };
}
// main's dependencies, as the header lists them; each defaults to the real effect.
export interface ApproveDeps {
	argv: string[];
	cwd?: string;
	env?: NodeJS.ProcessEnv;
	run?: RunCommand;
	stdout?: (text: string) => void;
	stderr?: (text: string) => void;
	platform?: NodeJS.Platform;
}
export async function main({ argv, cwd = process.cwd(), env: processEnv = process.env, run = runCommand, stdout = console.log, stderr = console.error, platform = process.platform }: ApproveDeps): Promise<number> {
	const env = { ...processEnv };
	delete env.KATA_TEAMMATE;
	delete env.KATA_AUTHOR;
	let code = 0;
	const fail: (text: string, c?: number) => never = (text, c = 1) => { stderr(text); code = c; throw FAILED; };
	const must: Must = async (cmd, opts: CommandOptions = {}) => {
		const r = await run(cmd, { cwd, env, ...opts });
		if (r.code) fail(`${cmd.slice(0, 3).join(" ")}: ${r.err || r.out || `status ${r.code}`}`);
		return r.out;
	};
	const kata = async (...args: string[]): Promise<unknown> => JSON.parse(await must(["kata", ...args, "--json"]));
	let tmp: string | null = null;
	try {
		const [, id, ...rest] = argv;
		let reject = false, now = false, show = false, why: string | null = null, expect: string | null = null, checkout: string | null = null, bad = false;
		for (let i = 0; i < rest.length; i++) {
			const a = rest[i];
			if (a === "--reject") reject = true;
			else if (a === "--now") now = true;
			else if (a === "--show") show = true;
			else if (a === "-m" && i + 1 < rest.length) why = rest[++i];
			else if (a === "--patch" && i + 1 < rest.length) expect = rest[++i];
			else if (a === "--checkout" && checkout === null && isUuid(rest[i + 1])) checkout = rest[++i];
			else bad = true;
		}
		if (!id || id.startsWith("-") || bad || (show && (reject || now || why !== null || expect !== null)) || (reject ? now || why === null : why !== null)) fail(usage, 2);
		if (reject && !why?.trim()) fail("--reject needs a reason: -m <why>. Nothing changed.", 2);
		if (processEnv.ROUNDHOUSE_MANAGED === "1") fail("roundhouse approve is the human's: it refuses in a loop's session (ROUNDHOUSE_MANAGED=1). Nothing changed.");
		if (checkout !== null) { const not = await notProject(run, cwd, env, checkout); if (not) fail(`${not} Nothing changed.`); }
		// git apply reads a patch's paths from where it runs: from a subfolder it would skip the root's files and exit 0.
		cwd = await must(["git", "rev-parse", "--show-toplevel"]);
		const common = await must(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"]);
		let state: string;
		try { state = (await requireState(run, cwd, { env })).dir; } catch (e) { fail(`${messageOf(e)} Nothing changed.`); }
		const file = join(proposalsDir(state), `${id}.json`);
		let stored: unknown;
		try { stored = readJson(file); } catch { fail(`${file} is not readable JSON. Nothing changed.`); }
		const p = isRecord(stored) ? stored : {};
		const patch = typeof p.patch === "string" && p.patch ? p.patch : null;
		const noProposal: () => never = () => fail(`No proposal pending for ${id}. Nothing changed.`);
		// a proposal file with no patch text (the block lists it, Approve off) can still be rejected, to clear it
		if (!patch && !(reject && p.id)) noProposal();
		if (show && patch) { stdout(patch.replace(/\n$/, "")); return 0; }
		const digest = patch ? patchDigest(patch) : null;
		if (expect !== null && expect !== digest) fail(`${id}'s proposal changed since the patch you reviewed (sha256 ${expect.slice(0, 12)}, now ${digest?.slice(0, 12) ?? "none"}): nothing changed and the proposal is kept. Review the new patch, then try again.`);
		const who = await kata("whoami");
		const by = isRecord(who) && typeof who.actor === "string" ? who.actor : undefined;
		const proposed = Array.isArray(p.files) ? p.files.filter((f): f is string => typeof f === "string") : [];
		const proposedBranch = typeof p.branch === "string" ? p.branch : undefined, proposedCommit = typeof p.commit === "string" ? p.commit : undefined;
		const approvals = join(state, "approvals.jsonl");
		const record = (r: Record<string, unknown>) => appendFileSync(approvals, `${JSON.stringify({ at: new Date().toISOString(), id, by, files: proposed, branch: proposedBranch, ...r })}\n`);

		if (reject) {
			const reason = (why ?? "").trim();
			await must(["kata", "comment", id, "-m", `Rejected the proposed change to ${proposed.join(", ")}: ${reason}`]);
			record({ decision: "rejected", reason });
			rmSync(file, { force: true });
			stdout(`Rejected ${id}'s proposal (${proposed.join(", ")}): commented the reason on ${id} and dropped it.`);
			return 0;
		}
		if (!patch) noProposal(); // only a rejection goes on without a patch to apply

		// What the patch itself touches, read before anything else: only guarded paths may be applied, and the
		// proposal's own files field (the commit message's and summary's) is not trusted to say.
		tmp = mkdtempSync(join(tmpdir(), "roundhouse-approve-"));
		const patchFile = join(tmp, "proposal.patch");
		writeFileSync(patchFile, patch);
		const files = patchPaths(await must(["git", "apply", "--numstat", "-z", patchFile]), patch);
		const outside = files.filter((f) => !guardedPath(f, platform) || identityPath(f));
		if (!files.length || outside.length) fail(`${id}'s proposal changes ${outside.length ? `${outside.join(", ")}, not a guarded path (${GUARDED.join(", ")})` : "no file"}: approve applies only changes to guarded files. Nothing changed and the proposal is kept: reject it (--reject -m <why>) and ask for a new one.`);
		if (!now) {
			const branch = proposedBranch, git = (...args: string[]) => run(["git", ...args], { cwd, env });
			const has = branch && !(await git("rev-parse", "--verify", "-q", `refs/heads/${branch}`)).code;
			const landed = has
				? !(await git("merge-base", "--is-ancestor", `refs/heads/${branch}`, "refs/heads/main")).code
				: normalizeShow(await kata("show", id)).issue.status === "closed";
			if (!landed) fail(`${id}'s branch ${branch ?? "(none recorded)"} isn't in main yet, so its proposal (${files.join(", ")}) waits: approve it once the branch has landed, or now with --now. Nothing changed.`);
		}

		// The commit shape a session's commits have (omp/prompts/roundhouse-next.md): Conventional Commits, the issue in the
		// Refs trailer, named with the kata project the main checkout is bound to.
		const project = kataProject(dirname(common));
		const message = `chore: apply the approved change to ${files.join(", ")}\n\nProposed in ${id}'s handoff${proposedBranch ? ` on ${proposedBranch}` : ""}${proposedCommit ? ` (${proposedCommit})` : ""}; approved by ${by}${now ? " before the branch was in main (--now)" : ""}.\n\nRefs: ${project ? `${project}#` : ""}${id}`;
		const { commit, moved } = await commitToMain({ run, must, cwd, env, tmp, message, reason: `roundhouse approve ${id}`, stage: async (index, base) => {
			const applied = await run(["git", "apply", "--cached", patchFile], index);
			if (applied.code) {
				const [, f, line] = /patch failed: (.+):(\d+)/.exec(applied.err) ?? /error: (.+?): /.exec(applied.err) ?? [];
				const hunk = f && line ? failedHunk(patch, f, Number(line)) : null;
				fail(`${id}'s proposal doesn't apply to main (${base.slice(0, 12)}): ${f ? `${f}${hunk ? `, hunk ${hunk}` : line ? `, the hunk at line ${line}` : ""}` : "see git's output"}. Main and the proposal are untouched: reject it (--reject -m <why>) and ask for a new one.\n${applied.err}`);
			}
		} });
		if (moved.code) fail(`couldn't move main to the approved commit (${moved.err || moved.out}). Main and the proposal are untouched; run it again.`);
		record({ decision: "approved", files, commit, now });
		rmSync(file, { force: true });
		stdout(`Applied ${id}'s proposal to main as ${commit.slice(0, 12)} (${files.join(", ")}); recorded in ${approvals}. Not pushed: the next roundhouse merge pushes main.`);
		return 0;
	} catch (e) {
		if (e !== FAILED) { stderr(messageOf(e)); return 1; }
		return code;
	} finally {
		if (tmp) rmSync(tmp, { recursive: true, force: true });
	}
}
