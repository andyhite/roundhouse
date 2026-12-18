// Handoffs: what a session leaves (snapshot, work.handoff), and what the handoff tool checks and writes.
import { activeCriteria, criteriaView } from "./criteria.ts";
import { buildManifest, manifestWrites, verificationRequired } from "./verification.ts";
import type { Manifest } from "./verification.ts";
import { classify } from "./kind.ts";
import { unsettled } from "./plans.ts";
import { isQuestion, questionProblems, questionWrites } from "./questions.ts";
import { CAUSES, issueStatus, statusWrites } from "./status.ts";
import type { KataComment, KataIssue, KataLabel } from "./status.ts";
import { GUARDED, guardedPath } from "../publish/guarded.ts";
import { isObject } from "../config/load.ts";

// work.branch is metadata any session can write and reaches git by name: a leading `-` would be an option, `main`
// would be "in main" trivially (and `branch -d main` would follow), and a name git rejects makes every retry fail.
// Simple names only: git's own ref-format rules for what the pattern admits (no `..`, `//`, trailing `/` or `.`,
// `.lock`, or a component starting with `.`), and never main.
export const validBranch = (b: unknown): b is string => typeof b === "string" && /^[A-Za-z0-9][\w./-]*$/.test(b) && b.toLowerCase() !== "main"
	&& !/\.\.|\/\/|[/.]$|\.lock(\/|$)|(^|\/)\./.test(b);

// What "progress" compares: the branch HEAD, the acceptance entries' states, the issue's state and labels. children holds
// the issue's children but its plan's (src/issues/kind.ts: a Task, or a malformed record that may be one): those never
// count as acceptance progress, in the counters, or as an id a handoff may claim. Issue children stay, as they always were.
// A show's children carry no parent, so the caller names it (the issue shown).
const planned = (c: KataIssue, parent?: string) => { const k = classify(c, { parent }).kind; return k === "task" || k === "malformed"; };
export interface Snapshot {
	head: string | null; status: string; labels: string[]; work: unknown; before: unknown; children: Record<string, string>; branch: unknown;
	meta: { handoff: unknown; evidence: unknown; attention: unknown; message: unknown };
	comment: { author: string | undefined; at: string | undefined; body: string } | null;
}
// what snapshot and the handoff checks read of a show: normalizeShow's, or a partial one (kata omits what a leaf issue lacks)
export interface ShownIssue { issue?: KataIssue; labels?: KataLabel[]; children?: KataIssue[]; comments?: KataComment[] }
export function snapshot(shown: ShownIssue, head?: string | null): Snapshot {
	const issue = shown.issue ?? {}, last = shown.comments?.at(-1);
	return {
		head: head ?? null,
		status: issue.status ?? "?",
		labels: (shown.labels ?? []).map((l) => l.label).sort(),
		work: issue.metadata?.["work.status"] ?? null, before: issue.metadata?.["work.status_before"] ?? null,
		children: Object.fromEntries((shown.children ?? []).filter((c) => !planned(c, issue.short_id)).map((c) => [String(c.short_id ?? c.title), c.status ?? "?"])),
		branch: issue.metadata?.["work.branch"] ?? "",
		meta: { handoff: issue.metadata?.["work.handoff"] ?? null, evidence: issue.metadata?.["work.evidence"] ?? null, attention: issue.metadata?.["work.attention"] ?? null, message: issue.metadata?.["work.attention_msg"] ?? null },
		comment: last ? { author: last.author, at: last.created_at, body: String(last.body ?? "").slice(0, 1000) } : null,
	};
}

export const sigOf = (s: Snapshot): string => JSON.stringify([s.head, s.status, s.work ?? null, s.labels, s.children]);

// work.handoff is {commit, acceptance:[ids], evidence:[...], blocker} written by the agent. Valid
// objects are carried as they are; anything else is kept as `unverified` reference and never read
// as proof that something was verified.
export interface Handoff { commit: string; acceptance: string[]; evidence: string[]; blocker: string | null }
export function parseHandoff(raw: unknown): Handoff | null {
	let h = raw;
	if (typeof raw === "string") { try { h = JSON.parse(raw); } catch { return null; } }
	const list = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
	if (!isObject(h) || typeof h.commit !== "string" || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(h.commit) || !list(h.acceptance) || !list(h.evidence) || !(h.blocker === null || typeof h.blocker === "string")) return null;
	return { commit: h.commit, acceptance: h.acceptance, evidence: h.evidence, blocker: h.blocker };
}

export function buildHandoff(before: Snapshot | null | undefined, after: Snapshot) {
	const changed = Object.entries(after.children).filter(([k, v]) => before?.children?.[k] !== v).map(([id, to]) => ({ id, from: before?.children?.[id] ?? null, to }));
	const reported = parseHandoff(after.meta.handoff);
	return {
		reported, // the agent's structured claim, or null when absent/invalid
		valid: Boolean(reported),
		commit: after.head, headBefore: before?.head ?? null,
		acceptance: { changed, closed: Object.values(after.children).filter((v) => v === "closed").length, total: Object.keys(after.children).length },
		message: after.meta.message ?? null, // work.attention_msg: the handoff in one line (history --sent-back lists the evaluator's)
		blocker: reported?.blocker ?? (after.work === "blocked" ? after.meta.message ?? "blocked" : null),
		unverified: { evidence: after.meta.evidence, rawHandoff: reported || after.meta.handoff == null ? null : String(typeof after.meta.handoff === "string" ? after.meta.handoff : JSON.stringify(after.meta.handoff)).slice(0, 1000), lastComment: after.comment },
		status: after.status, work: after.work, labels: after.labels,
	};
}

// Why a managed session may not end yet, or null: work.handoff must read valid as finalize reads it (snapshot,
// parseHandoff) and differ from start, its value when the session started, so it is this session's. An unknown start
// (undefined: kata couldn't be read then) can't tell an earlier session's handoff from this one's: refused, so only
// the handoff tool's own success (omp/extensions/roundhouse.ts) ends such a session, as it ends one whose handoff repeats the last.
export function handoffRefusal(id: string, start: unknown, shown: ShownIssue): string | null {
	const now = snapshot(shown).meta.handoff;
	if (start !== undefined && parseHandoff(now) && JSON.stringify(now) !== JSON.stringify(start)) return null;
	const why = now == null ? "has no work.handoff"
		: !parseHandoff(now) ? "has a work.handoff that isn't valid ({commit: full sha, acceptance: [ids], evidence: [strings], blocker: string or null})"
		: start === undefined ? "has a work.handoff this session didn't record (kata couldn't be read when it started)"
		: "still has the work.handoff an earlier session wrote";
	return `roundhouse: ${id} ${why}. Before ending, call the handoff tool: it records work.handoff, work.attention and work.status in one checked call.`;
}

// The one shape of a loop session's commit message (omp/prompts/roundhouse-next.md, Rules), as the handoff tool names it.
const COMMIT_TYPES = ["feat", "fix", "docs", "test", "refactor", "perf", "ci", "chore"];

const commitShape = (ref: string) => `\`<type>[(<scope>)][!]: <description>\`, a blank line, an optional body, then the trailer \`Refs: ${ref}\` in the last paragraph. type is one of ${COMMIT_TYPES.join(", ")}; scope is one lowercase word; description starts lowercase, has no trailing period and no issue id, and the whole subject is at most 72 characters; \`!\` marks a breaking change and needs a \`BREAKING CHANGE: <what breaks>\` paragraph in the body`;

// Why each commit in commits is outside that shape for issue id of kata project (null: unknown, then any project's
// <name>#<id> but the placeholder `project` counts), one "<sha> <subject>: <reasons>" line each; [] when all are in it.
// commits: [{ sha (short), subject, body (the whole message), refs (its Refs trailers' values, as git parses them) }].
export interface CommitInfo { sha: string; subject: string; body: string; refs: string[] }
export function commitProblems(commits: CommitInfo[], project: string | null, id: string): string[] {
	const head = new RegExp(`^(?:${COMMIT_TYPES.join("|")})(?:\\([a-z][a-z0-9-]*\\))?(!?): (.*)$`);
	const named = new RegExp(`(^|[^A-Za-z0-9])${id}($|[^A-Za-z0-9])`);
	const ours = (r: string) => (project ? r === `${project}#${id}` : r.endsWith(`#${id}`) && !r.startsWith("project#"));
	const out: string[] = [];
	for (const { sha, subject, body, refs } of commits) {
		const why: string[] = [], m = head.exec(subject);
		if (!m) why.push(`the subject isn't \`<type>[(<scope>)][!]: <description>\` with a type of ${COMMIT_TYPES.join(", ")}`);
		else {
			if (!/^[^A-Z\s]/.test(m[2])) why.push("the description starts with a capital or a space");
			if (/\.$/.test(m[2])) why.push("the description ends with a period");
			if (m[1] && !/^BREAKING CHANGE: \S/m.test(body)) why.push("`!` needs a `BREAKING CHANGE: <what breaks>` paragraph in the body");
		}
		if (subject.length > 72) why.push(`the subject is ${subject.length} characters, over 72`);
		if (named.test(subject)) why.push(`the subject names the issue (${id}); it goes in the Refs: trailer`);
		if (!refs.some((r) => ours(r.trim()))) why.push(`no \`Refs: ${project ?? "<project>"}#${id}\` trailer${refs.length ? ` (it has ${refs.map((r) => `Refs: ${r.trim()}`).join(", ")})` : ""}`);
		if (why.length) out.push(`${sha} ${subject}: ${why.join("; ")}`);
	}
	return out;
}

// the handoff tool's parameters (omp/extensions/roundhouse.ts); question is checked by questionProblems, not trusted
export interface HandoffInput {
	commit: string; acceptance: string[]; evidence: string[]; message?: string; verdict?: string; question?: unknown;
	blocker?: string | null; attention?: string; cause?: string | null; proposal?: string;
}
export interface HandoffDeps {
	shown: ShownIssue; commit: string | null; head: string | null; exists: (path: string) => boolean; guarded?: string[]; commits?: CommitInfo[];
	project?: string | null; proposal?: { files: string[]; error?: string | null } | null; now?: string;
}
// The handoff tool (omp/extensions/roundhouse.ts): what to write for a session's outcome, or the reasons it can't be written yet.
// input is the tool's parameters; commit is input.commit resolved to a full sha (null: no such commit) and head is the
// tip of work.branch (null: no such branch); exists says whether a path under the worktree does. Nothing is written
// unless every check passes. guarded: the guarded files the branch changes (guardedFiles); a generator's handoff with any
// is refused. commits (generator): the branch's commits main lacks, as commitProblems takes them, with project the kata
// project's name; a generator's handoff with one outside the commit shape is refused, naming each. proposal
// (input.proposal given): { files: what the patch changes, error: why git can't read or apply it,
// or null }; a patch that changes anything but guarded files is refused. blocker: a string, or null; empty text or a
// word for nothing (null, none, n/a, no, nil, any case) is stored as null. question (input.question): what the session
// leaves for a person (questionProblems' shape), and the one way attention becomes needs-human: it's stored as
// work.question with by and at (now, an ISO time), posted as questionText, and the issue is blocked, returning to where
// the handoff sends it. writes are `kata` argument lists, run in order: the handoff first, the status move last. The
// move: a generator's to review; an evaluator's pass to approved (it publishes next: roundhouse merge publishes only an
// approved issue), its fail to rejected. From building (generator) or reviewing (evaluator), or where an earlier try of
// the same handoff left it; on an issue already blocked (a hold put on it while the session ran) only where it returns
// to changes; on a closed one, none. cause (an evaluator's fail): why it goes back, one of CAUSES.rejected (review
// when not given: its verdict; verification, a check failed; conflict, its branch can't merge), stored as the
// rejected status's work.status_reason (or the one its hold returns to).
export function handoffPlan(role: string, id: string, input: HandoffInput, { shown, commit, head, exists, guarded = [], commits = [], project = null, proposal = null, now = new Date().toISOString() }: HandoffDeps): { error: string } | { writes: string[][] } {
	const snap = snapshot(shown), bad: string[] = [];
	const { acceptance, evidence, message, verdict, question = null } = input;
	// sessions pass the word for "nothing" as often as JSON null: both mean no blocker, so neither makes the issue stuck
	const blocker = /^(|null|none|n\/a|no|nil)$/i.test((input.blocker ?? "").trim()) ? null : input.blocker;
	const attention = input.attention ?? (question ? "needs-human" : blocker ? "stuck" : "ok");
	if (attention === "stuck" && !blocker) bad.push("attention stuck needs a `blocker`: say what stops the work, or leave attention at ok");
	if (question) bad.push(...questionProblems(question));
	if (attention === "needs-human" && !question) bad.push("attention needs-human needs a `question`: the decision, 2 to 4 options with their consequences, the one you recommend and why");
	else if (question && attention !== "needs-human") bad.push(`a \`question\` puts the issue in front of a person: attention must be needs-human, not ${attention}`);
	if (role === "evaluator" && verdict !== "pass" && verdict !== "fail") bad.push("an evaluator's verdict must be pass or fail");
	const target = role === "generator" ? "review" : verdict === "fail" ? "rejected" : "approved", cur = issueStatus(shown);
	const cause = target === "rejected" ? input.cause ?? "review" : null;
	if (input.cause != null && !(target === "rejected" && CAUSES.rejected.some((c) => c === input.cause))) bad.push(`cause ${input.cause}: only an evaluator's fail names a cause, one of ${CAUSES.rejected.join(", ")}`);
	const froms = role === "generator" ? ["building", "review", "blocked"] : ["reviewing", "approved", "rejected", "blocked"];
	if (cur !== null && !froms.includes(cur)) bad.push(`${id}'s work.status is ${cur}, not ${role === "generator" ? "building" : "reviewing"}: this session doesn't hold it`);
	if (!commit) bad.push(`commit ${input.commit} is not a commit in this repository`);
	else if (!head) bad.push(`work.branch ${snap.branch ? `(${snap.branch}) names no branch` : "is not set"}`);
	else if (commit !== head) bad.push(`commit ${commit} is not the head of work.branch ${snap.branch} (${head})`);
	const bare = (s: string) => s.replace(/^.*#/, "");
	for (const a of acceptance) {
		if (Object.keys(snap.children).some((c) => bare(c) === bare(a))) continue;
		const step = (shown.children ?? []).find((c) => planned(c, id) && bare(String(c.short_id ?? "")) === bare(a));
		bad.push(step ? `acceptance ${a} is a ${classify(step, { parent: id }).kind === "task" ? "task" : "malformed record"} of ${id}, not an acceptance criterion: it can't satisfy acceptance` : `acceptance ${a} is not a child of ${id}`);
	}
	for (const e of evidence) if (/^\.evidence\/[^\n]+$/.test(e) && !exists(e)) bad.push(`evidence ${e} does not exist`);
	if (!evidence.some((e) => e.trim()) && (acceptance.length || (role === "evaluator" && verdict === "pass"))) bad.push("evidence is empty: a handoff that claims acceptance ids or a pass needs at least one evidence entry (what ran, or a path under .evidence/)");
	if (!message?.trim()) bad.push("message is empty: say the handoff in one line");
	if (role === "generator" && guarded.length) bad.push(`work.branch ${snap.branch} changes ${guarded.join(", ")}: what the evaluator loads or trusts is not the generator's to write, so no evaluator would be launched. Restore ${guarded.length === 1 ? "it" : "them"} to main's (\`git checkout main -- <path>\`, or delete a file main lacks), commit, and propose the change instead: a patch (\`git diff\` output) passed as this tool's \`proposal\`, which the human approves onto main`);
	const reword = role === "generator" ? commitProblems(commits, project, id) : [];
	if (reword.length) bad.push(`work.branch ${snap.branch} has ${reword.length === 1 ? "a commit" : "commits"} main lacks outside the commit shape:\n  ${reword.join("\n  ")}\n  Every commit message is ${commitShape(`${project ?? "<project>"}#${id}`)}. Reword ${reword.length === 1 ? "it" : "them"} (\`git rebase -i main\`, or \`git commit --amend\` for the last one), then call handoff again with the new head`);
	if (proposal?.error) bad.push(`proposal ${input.proposal}: ${proposal.error}`);
	else if (proposal && !proposal.files.length) bad.push(`proposal ${input.proposal} changes nothing`);
	for (const f of proposal?.files.filter((f) => !guardedPath(f)) ?? []) bad.push(`proposal ${input.proposal} changes ${f}: a proposal may change only the guarded files (${GUARDED.join(", ")}, each with what is under it); commit other changes on the branch`);
	// a successful transition (a generator's with no blocker or question, an evaluator's pass) settles the role's plan
	// first; a blocked, questioned or failed one reports its outcome with the plan as it is (docs/agent-plans.md)
	const succeeds = role === "generator" ? !blocker && !question : role === "evaluator" && verdict === "pass";
	const open = succeeds ? unsettled(id, shown, [role === "evaluator" ? "evaluator" : "generator"]) : [];
	if (open.length) bad.push(`${role === "evaluator" ? "a pass" : "a successful handoff"} settles ${role === "evaluator" ? "this round's and earlier rounds'" : "the generator's"} tasks first:\n  ${open.join("\n  ")}\n  Complete each with its findings and evidence, or retire it with a truthful reason (roundhouse issue ${id} task complete|retire); nothing is closed for you. A handoff with a \`blocker\`${role === "evaluator" ? " or a fail" : " or a `question`"} may leave them open`);
	let manifest: Manifest | null = null;
	if (role === "evaluator" && verdict === "pass") {
		// the active Criteria (criteriaView: a retired one is no requirement); none: the issue's own text is the contract
		const full = { issue: shown.issue ?? {}, children: shown.children ?? [], links: [], comments: [], labels: [] };
		const view = criteriaView(full);
		const required = activeCriteria(view).map((c) => c.id ?? c.title);
		const missing = required.filter((c) => !acceptance.some((a) => bare(a) === bare(c)));
		if (missing.length) bad.push(`a passing evaluator must list every active acceptance criterion; missing: ${missing.join(", ")}`);
		if (view.discrepancy) bad.push(`a pass is held: ${view.discrepancy}. Finish with verdict fail and a \`blocker\` naming it, so a person resolves it before anything is published`);
		// an issue with verification records passes only on a complete, current manifest of them (src/issues/verification.ts)
		else if (verificationRequired(full)) {
			const twice = acceptance.filter((a, n) => acceptance.findIndex((b) => bare(b) === bare(a)) !== n);
			if (twice.length) bad.push(`acceptance lists ${twice.join(", ")} more than once`);
			const retired = view.criteria.filter((c) => c.state !== "active" && acceptance.some((a) => bare(a) === bare(c.id ?? "")));
			if (retired.length) bad.push(`acceptance ${retired.map((c) => `${c.id} is ${c.state}`).join(", ")}: only an active criterion can pass`);
			const run = shown.issue?.metadata?.["work.run"];
			const built = commit ? buildManifest(full, { candidate: commit, attempt: typeof run === "string" ? run : "" }) : null;
			if (built && "problems" in built) bad.push(`a pass needs a current verification finding with evidence for every requirement (roundhouse issue ${id} finding):\n  ${built.problems.join("\n  ")}`);
			else if (built) manifest = built.manifest;
		}
	}
	if (bad.length) return { error: `handoff refused, nothing was written:\n- ${bad.join("\n- ")}` };
	// the manifest before the verdict: a write that fails part way leaves no approval for merge to act on
	const writes: string[][] = manifest ? manifestWrites(id, shown.issue?.metadata ?? {}, manifest) : [];
	writes.push(
		["meta", "set", id, "work.handoff", JSON.stringify({ commit, acceptance, evidence, blocker }), "--json-value"],
		["meta", "set", id, "work.attention", attention],
		["meta", "set", id, "work.attention_msg", "--", message ?? ""], // `--`: kata reads a message starting with "-" as flags
	);
	if (cur === null) return { writes };
	if (isQuestion(question)) writes.push(...questionWrites(role, id, question, shown, now, { before: target, returned: cause }));
	else writes.push(...(cur === "blocked" ? statusWrites(id, shown, undefined, "blocked", { before: target, returned: cause }) : statusWrites(id, shown, cur, target, { by: role, cause })));
	return { writes };
}
