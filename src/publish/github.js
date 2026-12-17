// GitHub through gh: a pull request's state, CI on a commit, and what doctor checks for publish "merge-request".


// The setup a publish "merge-request" project needs, as doctor's findings (area publish), which init turns into steps: gh
// on PATH and signed in, the repo allowing merge commits and, with autoMerge true, auto-merge, and whether main's
// protection or rulesets require approvals (a note: the request then waits for a person). Only gh's reads: auth status,
// repo view and two GETs. fixed: the policy is an issue's kept plan (roundhouse merge's diagnosis), which a config change
// no longer moves, so the fixes name only gh and GitHub's settings.
export async function prFindings({ run, cwd, env, which = Bun.which, autoMerge = false, fixed = false }) {
	const f = (status, text, next = null, data = null) => ({ area: "publish", status, text, next, data });
	if (!which("gh")) return [f("fail", 'gh isn\'t on PATH: publish "merge-request" opens pull requests with the GitHub CLI.', `Install it (brew install gh)${fixed ? "" : ', or set "publish": "merge"'}.`)];
	const gh = (...a) => run(["gh", ...a], { cwd, env: { ...env, GH_PROMPT_DISABLED: "1" }, timeout: 15_000 });
	if ((await gh("auth", "status")).code) return [f("fail", "gh isn't signed in to GitHub: roundhouse merge can't open pull requests.", "Run gh auth login.")];
	const view = await gh("repo", "view", "--json", "nameWithOwner,mergeCommitAllowed,autoMergeAllowed");
	let repo;
	try { repo = JSON.parse(view.out); } catch {}
	if (view.code || !repo?.nameWithOwner) return [f("unknown", `couldn't read the GitHub repo's settings with gh repo view: ${view.err || view.out || `exit ${view.code}`}`)];
	const name = repo.nameWithOwner, settings = `Settings → General → Pull Requests of ${name}`;
	const out = [repo.mergeCommitAllowed
		? f("ok", `${name} allows merge commits, the method roundhouse merge's pull requests use.`, null, { repo: name })
		: f("fail", `${name} doesn't allow merge commits, the only method publish "merge-request" uses (rebase and squash give main new SHAs): pull requests can't land as verified.`, `Turn on "Allow merge commits" in ${settings}.`, { repo: name })];
	if (autoMerge) out.push(repo.autoMergeAllowed
		? f("ok", `${name} allows auto-merge.`)
		: f("fail", `${name} has auto-merge disabled: roundhouse merge can't leave a pull request to merge once its checks pass ("autoMerge": true).`, `Turn on "Allow auto-merge" in ${settings}${fixed ? "" : ', or set "autoMerge": false (a person merges each request)'}.`));
	// Required approvals, from main's rulesets and its classic protection (which only an admin may read: a 403 is unknown).
	let approvals = 0, unread = null;
	const rules = await gh("api", `repos/${name}/rules/branches/main`);
	try { for (const r of JSON.parse(rules.out)) if (r.type === "pull_request") approvals = Math.max(approvals, r.parameters?.required_approving_review_count ?? 0); } catch { unread = "rulesets"; }
	const prot = await gh("api", `repos/${name}/branches/main/protection/required_pull_request_reviews`);
	if (!prot.code) try { approvals = Math.max(approvals, JSON.parse(prot.out).required_approving_review_count ?? 0); } catch { unread ??= "branch protection"; }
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
const running = (rollup) => (Array.isArray(rollup) ? rollup : []).some((c) => (c?.status && c.status !== "COMPLETED") || c?.state === "PENDING" || c?.state === "EXPECTED");

export function prState(v, autoMerge = true) {
	if (v?.state === "MERGED") return { kind: "merged", text: "merged", sha: v.mergeCommit?.oid ?? null };
	if (v?.state === "CLOSED") return { kind: "closed", text: "closed without merging" };
	if (v?.mergeable === "CONFLICTING" || v?.mergeStateStatus === "DIRTY") return { kind: "conflict", text: "conflicts with main" };
	if (v?.mergeStateStatus === "BEHIND") return { kind: "conflict", text: "is behind main, which it must be up to date with" };
	const checks = failedChecks(v?.statusCheckRollup);
	if (checks.length) return { kind: "failed", text: `${checks.length} check${checks.length === 1 ? "" : "s"} failed`, checks };
	if (v?.reviewDecision === "REVIEW_REQUIRED" || v?.reviewDecision === "CHANGES_REQUESTED") {
		const approvers = (Array.isArray(v.reviewRequests) ? v.reviewRequests : []).map((r) => r?.login ?? (r?.slug ? `team ${r.slug}` : r?.name)).filter(Boolean);
		return { kind: "review", text: v.reviewDecision === "CHANGES_REQUESTED" ? "waiting for review (changes requested)" : "waiting for review", approvers };
	}
	const checking = running(v?.statusCheckRollup);
	if (autoMerge || checking) return { kind: "pending", text: "checks running", checking };
	return { kind: "merge", text: "waiting for someone to merge it" };
}

// The checks in a statusCheckRollup (a pull request's, or a commit's: CheckRun and StatusContext nodes) that failed:
// [{ name, url }], each check run whose conclusion failed and each status that failed or errored.
function failedChecks(rollup) {
	return (Array.isArray(rollup) ? rollup : [])
		.filter((c) => FAILED_RUN.has(c?.conclusion) || c?.state === "FAILURE" || c?.state === "ERROR")
		.map((c) => ({ name: c.name ?? c.context ?? "a check", url: c.detailsUrl ?? c.targetUrl ?? null }));
}

// What CI says of a commit on GitHub (publish "pr": CI is main's check), from `gh api graphql -F owner='{owner}'
// -F name='{repo}' -f expr=<sha or branch> -f query=CI_QUERY`: { kind, text, sha, checks? }; the first that holds:
// unknown (GitHub has no such commit), none (the commit has no check run or status at all: not known to be green or red,
// so never red), failed (checks: [{ name, url }]; also a rollup that says failed with no check named, as past the
// first 100), ok (every check passed), else pending (some check still runs or is expected).
const CI_QUERY = "query($owner:String!,$name:String!,$expr:String!){repository(owner:$owner,name:$name){object(expression:$expr){oid ... on Commit{statusCheckRollup{state contexts(first:100){nodes{__typename ... on CheckRun{name status conclusion detailsUrl} ... on StatusContext{context state targetUrl}}}}}}}}";

function ciState(v) {
	const obj = v?.data?.repository?.object;
	if (!obj?.oid) return { kind: "unknown", text: "GitHub has no such commit", sha: null };
	const sha = obj.oid, rollup = obj.statusCheckRollup;
	if (!rollup) return { kind: "none", text: "GitHub reports no CI status for it", sha };
	const checks = failedChecks(rollup.contexts?.nodes);
	if (checks.length || rollup.state === "FAILURE" || rollup.state === "ERROR") return { kind: "failed", text: checks.length ? `${checks.length} check${checks.length === 1 ? "" : "s"} failed` : "CI failed", sha, checks };
	return rollup.state === "SUCCESS" ? { kind: "ok", text: "CI passes", sha } : { kind: "pending", text: "CI is still running", sha };
}

// ciState of expr (a sha, or a branch name GitHub resolves) in the repo gh finds from cwd. A failed or unreadable
// answer throws; one with no such commit is { kind: "unknown" }.
export async function readCi({ run, cwd, env }, expr) {
	const r = await run(["gh", "api", "graphql", "-F", "owner={owner}", "-F", "name={repo}", "-f", `expr=${expr}`, "-f", `query=${CI_QUERY}`], { cwd, env: { ...env, GH_PROMPT_DISABLED: "1" }, timeout: 30_000 });
	if (r.code) throw new Error(`gh api graphql failed: ${r.err || r.out || `exit ${r.code}`}`);
	let v;
	try { v = JSON.parse(r.out); } catch { throw new Error(`gh api graphql printed no JSON: ${r.out.slice(0, 200)}`); }
	return ciState(v);
}
