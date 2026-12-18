// Published and submitted work: the records roundhouse merge leaves for a branch.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { validBranch } from "../issues/handoff.ts";
import { isRecord, readJson } from "../runtime/files.ts";

// A record in statusDir/published/<sha>.json (src/publish/merge.ts writes them; roundhouse push and the pull follower
// rewrite push): push is pending, pushed, failed, disabled, already, requesting or submitted.
export interface PublishedRecord {
	sha: string;
	verified?: string; // the commit the evaluator verified, when the train rebased it to sha
	at: string;
	branch?: string;
	remote?: string;
	push?: string;
	pushedAt?: string;
	error?: string;
	retry?: string;
	resolvedBy?: string;
	base?: string;
	issue?: string | null;
	epic?: string;
	autoMerge?: boolean;
	pr?: { number?: number; url?: string; head?: string };
	notified?: string;
	merged?: string;
	outcome?: string;
	stale?: string; // why a submitted request's approval went stale while it waited (src/publish/pulls.ts)
}
// A record whose pull request is still to follow (push "submitted"), with file, its path.
export interface SubmittedWork extends PublishedRecord {
	file: string;
	branch: string;
	pr: { number: number; url?: string; head?: string };
}
export type GitRun = (cmd: string[]) => Promise<{ code: number | null; out: string }>;

// Records that read as published ones: a file that isn't JSON or doesn't have a sha and a time is skipped.
const isPublished = (v: unknown): v is PublishedRecord => isRecord(v) && typeof v.sha === "string" && typeof v.at === "string";
const published = (dir: string): { file: string; record: PublishedRecord }[] => (existsSync(dir) ? readdirSync(dir) : []).filter((n) => n.endsWith(".json"))
	.flatMap((n) => { try { const record: unknown = readJson(join(dir, n)); return isPublished(record) ? [{ file: join(dir, n), record }] : []; } catch { return []; } });

// The command that retries a publication whose push failed or never finished (status, merge's output and records name it).
export const PUSH_RETRY = "roundhouse push";

// What roundhouse merge last published from branch (statusDir/published/<sha>.json) once main contains the branch's head,
// as { sha, at, was: the words saying so }, else null: an evaluator for its issue would only re-verify code main has.
// The loop settles such an issue instead of launching one (src/loop/loop.ts settlePublished); --dry-run lists it as skipped.
// git(cmd) runs a git command in the project: { code, out }.
export async function publishedWork(statusDir: string, branch: unknown, git: GitRun) {
	if (!validBranch(branch)) return null;
	const dir = join(statusDir, "published");
	const pub = published(dir).map((p) => p.record).filter((p) => p.branch === branch).sort((a, b) => b.at.localeCompare(a.at))[0];
	if (!pub) return null;
	const head = (await git(["git", "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).out;
	if (!head || (await git(["git", "merge-base", "--is-ancestor", head, "main"])).code !== 0) return null;
	return { sha: pub.sha, verified: pub.verified ?? pub.sha, at: pub.at, was: `${branch} is in main, published at ${pub.sha.slice(0, 8)} (${pub.at})` };
}

// The newest record roundhouse merge left for branch whose pull request is still to follow (push "submitted", publish
// "pr"; src/publish/merge.ts), with file, its path; else null. The loop follows it each round (src/loop/loop.ts followPulls) and
// rewrites push once it ends: "merged", or "returned" (sent back for work, or closed unmerged).
export function submittedWork(statusDir: string, branch: unknown): SubmittedWork | null {
	if (!validBranch(branch)) return null;
	return published(join(statusDir, "published"))
		.flatMap(({ file, record }) => (record.branch === branch && record.push === "submitted" && typeof record.pr?.number === "number" && Number.isSafeInteger(record.pr.number) ? [{ ...record, branch, pr: { ...record.pr, number: record.pr.number }, file }] : []))
		.sort((a, b) => b.at.localeCompare(a.at))[0] ?? null;
}
