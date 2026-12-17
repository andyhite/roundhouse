// GitHub through gh: a pull request's state, CI on a commit, and what doctor checks for publish "merge-request".
import { isRecord } from "../runtime/files.ts";
import type { RunCommand } from "../runtime/command.ts";

// Every gh call goes through run, as roundhouse's other commands do (runCommand's options and result).
export type Run = RunCommand;
export interface PublishFinding { area: "publish"; status: "ok" | "fail" | "unknown"; text: string; next: string | null; data: Record<string, unknown> | null }
export interface FailedCheck { name: string; url: string | null }

const rec = (v: unknown): Record<string, unknown> => (isRecord(v) ? v : {});
const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const num = (v: unknown) => (typeof v === "number" ? v : 0);
// The setup a publish "merge-request" project needs, as doctor's findings (area publish), which init turns into steps: gh
// on PATH and signed in, the repo allowing merge commits and, with autoMerge true, auto-merge, and whether main's
// protection or rulesets require approvals (a note: the request then waits for a person). Only gh's reads: auth status,
// repo view and two GETs. fixed: the policy is an issue's kept plan (roundhouse merge's diagnosis), which a config change
// no longer moves, so the fixes name only gh and GitHub's settings.
export async function prFindings({ run, cwd, env, which = Bun.which, autoMerge = false, fixed = false }: { run: Run; cwd: string; env?: NodeJS.ProcessEnv; which?: (cmd: string) => string | null; autoMerge?: boolean; fixed?: boolean }): Promise<PublishFinding[]> {
	const f = (status: PublishFinding["status"], text: string, next: string | null = null, data: Record<string, unknown> | null = null): PublishFinding => ({ area: "publish", status, text, next, data });
	if (!which("gh")) return [f("fail", 'gh isn\'t on PATH: publish "merge-request" opens pull requests with the GitHub CLI.', `Install it (brew install gh)${fixed ? "" : ', or set "publish": "merge"'}.`)];
	const gh = (...a: string[]) => run(["gh", ...a], { cwd, env: { ...env, GH_PROMPT_DISABLED: "1" }, timeout: 15_000 });
	if ((await gh("auth", "status")).code) return [f("fail", "gh isn't signed in to GitHub: roundhouse merge can't open pull requests.", "Run gh auth login.")];
	const view = await gh("repo", "view", "--json", "nameWithOwner,mergeCommitAllowed,autoMergeAllowed");
	let parsed: unknown;
	try { parsed = JSON.parse(view.out); } catch {}
	const repo = rec(parsed), nameWithOwner = repo.nameWithOwner;
	if (view.code || typeof nameWithOwner !== "string" || !nameWithOwner) return [f("unknown", `couldn't read the GitHub repo's settings with gh repo view: ${view.err || view.out || `exit ${view.code}`}`)];
	const name = nameWithOwner, settings = `Settings → General → Pull Requests of ${name}`;
	const out = [repo.mergeCommitAllowed
		? f("ok", `${name} allows merge commits, the method roundhouse merge's pull requests use.`, null, { repo: name })
		: f("fail", `${name} doesn't allow merge commits, the only method publish "merge-request" uses (rebase and squash give main new SHAs): pull requests can't land as verified.`, `Turn on "Allow merge commits" in ${settings}.`, { repo: name })];
	if (autoMerge) out.push(repo.autoMergeAllowed
		? f("ok", `${name} allows auto-merge.`)
		: f("fail", `${name} has auto-merge disabled: roundhouse merge can't leave a pull request to merge once its checks pass ("autoMerge": true).`, `Turn on "Allow auto-merge" in ${settings}${fixed ? "" : ', or set "autoMerge": false (a person merges each request)'}.`));
	// Required approvals, from main's rulesets and its classic protection (which only an admin may read: a 403 is unknown).
	let approvals = 0, unread: string | null = null;
	const rules = await gh("api", `repos/${name}/rules/branches/main`);
	try {
		const list: unknown = JSON.parse(rules.out);
		if (!Array.isArray(list)) throw new TypeError("not a list");
		for (const r of list) if (rec(r).type === "pull_request") approvals = Math.max(approvals, num(rec(rec(r).parameters).required_approving_review_count));
	} catch { unread = "rulesets"; }
	const prot = await gh("api", `repos/${name}/branches/main/protection/required_pull_request_reviews`);
	if (!prot.code) try { approvals = Math.max(approvals, num(rec(JSON.parse(prot.out)).required_approving_review_count)); } catch { unread ??= "branch protection"; }
	else if (!/HTTP 404/.test(`${prot.err}${prot.out}`)) unread ??= "branch protection";
	if (approvals) out.push(f("ok", `main requires ${approvals} approving review${approvals === 1 ? "" : "s"}: each pull request waits for a person to approve it before it can merge (roundhouse never approves).`, null, { approvals }));
	else if (unread) out.push(f("unknown", `couldn't read main's ${unread} on ${name}: whether pull requests wait for a person's approval isn't known.`, null, { approvals: null }));
	else out.push(f("ok", `main requires no approving review: ${autoMerge ? "auto-merge merges a pull request once its required checks pass" : "a pull request waits only for a person to merge it"}.`, null, { approvals: 0 }));
	return out;
}

// What `gh pr view <n> --json PR_FIELDS` says of a submitted pull request, as { kind, text, … }; the first that holds:
// merged (sha: its merge commit), closed (without merging), conflict (conflicts with main, or behind a main the branch
// must be up to date with: GitHub won't merge it as it is), failed (checks: [{ name, url }], each check run whose
// conclusion failed and each status that failed or errored), review (awaiting approval: a required approval not given,
// or changes requested; approvers: who was asked, else []), pending (its checks run, or auto-merge is about to merge
// it), else, with autoMerge false (the request waits for a person), merge (awaiting merge: approved or needing no
// approval, its checks done, and nobody has merged it). An approval alone is never merged.
export const PR_FIELDS = "state,mergeable,mergeStateStatus,reviewDecision,reviewRequests,statusCheckRollup,mergeCommit";

const FAILED_RUN = new Set(["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"]);

// A check run not completed, or a status still pending or expected.
const running = (rollup: unknown) => (Array.isArray(rollup) ? rollup : []).some((c: unknown) => { const q = rec(c); return (q.status && q.status !== "COMPLETED") || q.state === "PENDING" || q.state === "EXPECTED"; });

export type PrState =
	| { kind: "merged"; text: string; sha: string | null }
	| { kind: "closed"; text: string }
	| { kind: "conflict"; text: string }
	| { kind: "merge"; text: string }
	| { kind: "failed"; text: string; checks: FailedCheck[] }
	| { kind: "review"; text: string; approvers: string[] }
	| { kind: "pending"; text: string; checking: boolean };

export function prState(v: unknown, autoMerge = true): PrState {
	const p = rec(v);
	if (p.state === "MERGED") return { kind: "merged", text: "merged", sha: str(rec(p.mergeCommit).oid) ?? null };
	if (p.state === "CLOSED") return { kind: "closed", text: "closed without merging" };
	if (p.mergeable === "CONFLICTING" || p.mergeStateStatus === "DIRTY") return { kind: "conflict", text: "conflicts with main" };
	if (p.mergeStateStatus === "BEHIND") return { kind: "conflict", text: "is behind main, which it must be up to date with" };
	const checks = failedChecks(p.statusCheckRollup);
	if (checks.length) return { kind: "failed", text: `${checks.length} check${checks.length === 1 ? "" : "s"} failed`, checks };
	if (p.reviewDecision === "REVIEW_REQUIRED" || p.reviewDecision === "CHANGES_REQUESTED") {
		const approvers = (Array.isArray(p.reviewRequests) ? p.reviewRequests : []).flatMap((r: unknown) => { const q = rec(r), who = q.login ?? (q.slug ? `team ${q.slug}` : q.name); return typeof who === "string" && who ? [who] : []; });
		return { kind: "review", text: p.reviewDecision === "CHANGES_REQUESTED" ? "waiting for review (changes requested)" : "waiting for review", approvers };
	}
	const checking = !!running(p.statusCheckRollup);
	if (autoMerge || checking) return { kind: "pending", text: "checks running", checking };
	return { kind: "merge", text: "waiting for someone to merge it" };
}

// The checks in a statusCheckRollup (a pull request's, or a commit's: CheckRun and StatusContext nodes) that failed:
// [{ name, url }], each check run whose conclusion failed and each status that failed or errored.
function failedChecks(rollup: unknown): FailedCheck[] {
	return (Array.isArray(rollup) ? rollup : []).flatMap((c: unknown) => {
		const q = rec(c);
		if (!((typeof q.conclusion === "string" && FAILED_RUN.has(q.conclusion)) || q.state === "FAILURE" || q.state === "ERROR")) return [];
		return [{ name: str(q.name) ?? str(q.context) ?? "a check", url: str(q.detailsUrl) ?? str(q.targetUrl) ?? null }];
	});
}

// What CI says of a commit on GitHub (publish "pr": CI is main's check), from `gh api graphql -F owner='{owner}'
// -F name='{repo}' -f expr=<sha or branch> -f query=CI_QUERY`: { kind, text, sha, checks? }; the first that holds:
// unknown (GitHub has no such commit), none (the commit has no check run or status at all: not known to be green or red,
// so never red), failed (checks: [{ name, url }]; also a rollup that says failed with no check named, as past the
// first 100), ok (every check passed), else pending (some check still runs or is expected).
const CI_QUERY = "query($owner:String!,$name:String!,$expr:String!){repository(owner:$owner,name:$name){object(expression:$expr){oid ... on Commit{statusCheckRollup{state contexts(first:100){nodes{__typename ... on CheckRun{name status conclusion detailsUrl} ... on StatusContext{context state targetUrl}}}}}}}}";

export type CiState =
	| { kind: "unknown"; text: string; sha: null }
	| { kind: "none" | "ok" | "pending"; text: string; sha: string }
	| { kind: "failed"; text: string; sha: string; checks: FailedCheck[] };

function ciState(v: unknown): CiState {
	const obj = rec(rec(rec(rec(v).data).repository).object), sha = str(obj.oid);
	if (!sha) return { kind: "unknown", text: "GitHub has no such commit", sha: null };
	if (!isRecord(obj.statusCheckRollup)) return { kind: "none", text: "GitHub reports no CI status for it", sha };
	const rollup = obj.statusCheckRollup;
	const checks = failedChecks(rec(rollup.contexts).nodes);
	if (checks.length || rollup.state === "FAILURE" || rollup.state === "ERROR") return { kind: "failed", text: checks.length ? `${checks.length} check${checks.length === 1 ? "" : "s"} failed` : "CI failed", sha, checks };
	return rollup.state === "SUCCESS" ? { kind: "ok", text: "CI passes", sha } : { kind: "pending", text: "CI is still running", sha };
}

// ciState of expr (a sha, or a branch name GitHub resolves) in the repo gh finds from cwd. A failed or unreadable
// answer throws; one with no such commit is { kind: "unknown" }.
export async function readCi({ run, cwd, env }: { run: Run; cwd: string; env?: NodeJS.ProcessEnv }, expr: string): Promise<CiState> {
	const r = await run(["gh", "api", "graphql", "-F", "owner={owner}", "-F", "name={repo}", "-f", `expr=${expr}`, "-f", `query=${CI_QUERY}`], { cwd, env: { ...env, GH_PROMPT_DISABLED: "1" }, timeout: 30_000 });
	if (r.code) throw new Error(`gh api graphql failed: ${r.err || r.out || `exit ${r.code}`}`);
	let v: unknown;
	try { v = JSON.parse(r.out); } catch { throw new Error(`gh api graphql printed no JSON: ${r.out.slice(0, 200)}`); }
	return ciState(v);
}
