// Published and submitted work: the records roundhouse merge leaves for a branch.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { validBranch } from "../issues/handoff.js";
import { readJson } from "../runtime/files.js";

// The command that retries a publication whose push failed or never finished (status, merge's output and records name it).
export const PUSH_RETRY = "roundhouse push";

// What roundhouse merge last published from branch (statusDir/published/<sha>.json) once main contains the branch's head,
// as { sha, at, was: the words saying so }, else null: an evaluator for its issue would only re-verify code main has.
// The loop settles such an issue instead of launching one (src/loop/loop.js settlePublished); --dry-run lists it as skipped.
// git(cmd) runs a git command in the project: { code, out }.
export async function publishedWork(statusDir, branch, git) {
	if (!validBranch(branch)) return null;
	const dir = join(statusDir, "published");
	const pub = (existsSync(dir) ? readdirSync(dir) : []).filter((n) => n.endsWith(".json"))
		.map((n) => { try { return readJson(join(dir, n)); } catch { return null; } })
		.filter((p) => p?.branch === branch).sort((a, b) => String(b.at).localeCompare(String(a.at)))[0];
	if (!pub) return null;
	const head = (await git(["git", "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).out;
	if (!head || (await git(["git", "merge-base", "--is-ancestor", head, "main"])).code !== 0) return null;
	return { sha: pub.sha, at: pub.at, was: `${branch} is in main, published at ${pub.sha.slice(0, 8)} (${pub.at})` };
}

// The newest record roundhouse merge left for branch whose pull request is still to follow (push "submitted", publish
// "pr"; src/publish/merge.js), with file, its path; else null. The loop follows it each round (src/loop/loop.js followPulls) and
// rewrites push once it ends: "merged", or "returned" (sent back for work, or closed unmerged).
export function submittedWork(statusDir, branch) {
	if (!validBranch(branch)) return null;
	const dir = join(statusDir, "published");
	return (existsSync(dir) ? readdirSync(dir) : []).filter((n) => n.endsWith(".json"))
		.map((n) => { try { return { ...readJson(join(dir, n)), file: join(dir, n) }; } catch { return null; } })
		.filter((p) => p?.branch === branch && p.push === "submitted" && Number.isSafeInteger(p.pr?.number) && typeof p.sha === "string")
		.sort((a, b) => String(b.at).localeCompare(String(a.at)))[0] ?? null;
}
