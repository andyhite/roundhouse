// Whether an epic (an epic root's kept plan, src/publish/plan.ts) may publish now, read live: its descendants as kata shows
// them at this moment (not a list taken when it started), how each closed, and what was integrated into its branch
// (roundhouse merge's records, push "integrated", integrated/<sha>.json). The loop asks before it starts the epic's
// publication (src/loop/epics.ts) and roundhouse merge asks again immediately before it publishes, so a child attached
// meanwhile holds it back. Nothing here changes anything: detached or not-delivered work stays on the branch for a person.
//
// Every record is proven against the tip being published, not against branches that may since have been deleted: a done
// issue's recorded work must be all in the tip, a detached or not-delivered issue's all out of it. "In the tip" is the
// recorded commit being an ancestor, or each commit it carries having a patch-equivalent there (a rebased epic, work
// restored by cherry-pick), so an original SHA needn't stay reachable. Only a proven answer passes: work partly in the tip,
// or whatever git can't prove either way (a missing commit, a record whose bounds don't hold, a merge it carries, a failing
// git), holds, as does a record that can't be read or a done issue with work.branch whose branch is gone and that left no
// record. A person clears a hold by fixing the branch or the issue, or by accepting that one problem as it is (roundhouse
// reply <epic> --accept <key>). Each problem is bound to { epic, branch, tip, kind, record, issue } and its key is that
// binding's digest, so an acceptance (accepted/<epic>.json beside the records) covers only that kind of problem with that
// record at that tip: once the tip, the branch or the finding changes, it accepts nothing. Nothing is deleted and no ref is
// touched.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { atomicWrite, isRecord, readJsonSafe } from "../runtime/files.ts";
import { classify } from "../issues/kind.ts";
import type { KataIssue } from "../issues/status.ts";
import type { RootPlan, ShowIssue } from "./plan.ts";

const jsonNames = (dir: string) => (existsSync(dir) ? readdirSync(dir) : []).filter((n) => n.endsWith(".json")).map((n) => n.slice(0, -5));

// What a key looks like (problemKey's digest); anything else is refused before it is looked up.
export const ACCEPT_KEY = /^[0-9a-f]{16}$/;
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, ISSUE = /^[0-9A-Za-z]+$/;
const BOUND = ["epic", "branch", "tip", "kind", "record", "issue"] as const;
type BoundKey = (typeof BOUND)[number];
// What a problem is bound to.
export interface Bound { epic: string; branch: string; tip: string; kind: string; record: string | null; issue: string | null }
// A problem found now: its binding, its key and its words.
export interface EpicProblem extends Bound { key: string; text: string }
// A decision a person made, as accepted/<epic>.json keeps it.
export interface Decision extends Partial<Record<BoundKey, unknown>> { epic: string; key: string; by?: unknown; at?: unknown; reply?: unknown }
export interface EpicState { open: string[]; problems: string[]; found: EpicProblem[]; members: string[] }
type Git = (args: string[]) => Promise<{ code: number; out: string }>;

// A problem's key: the digest of everything it is bound to.
export const problemKey = (b: Partial<Record<BoundKey, unknown>>) => createHash("sha256").update(JSON.stringify(BOUND.map((k) => b[k] ?? null))).digest("hex").slice(0, 16);
export const acceptedFile = (statusDir: string, id: string) => join(statusDir, "accepted", `${id}.json`);
// The decisions a person made for epic id: each one counts only while its own binding still gives its key (a damaged or
// hand-edited one accepts nothing).
const decisions = (statusDir: string, id: string): Decision[] => {
	const file: unknown = readJsonSafe(acceptedFile(statusDir, id), null);
	const d = isRecord(file) ? file.decisions : undefined;
	return Array.isArray(d) ? d.filter((x: unknown): x is Decision => isRecord(x) && x.epic === id && typeof x.key === "string" && x.key === problemKey(x)) : [];
};
// Records problems (epicState's found, each bound) as accepted for epic id, all in one write: a reply's keys are either all
// recorded or none. One already recorded is kept as it was, so a retried reply records nothing new.
export function acceptProblems(statusDir: string, id: string, problems: EpicProblem[], { by, at, reply }: { by: string; at: string; reply: string }) {
	const kept = decisions(statusDir, id), have = new Set(kept.map((d) => d.key));
	const added = problems.filter((p) => !have.has(p.key)).map((p) => ({ ...Object.fromEntries(BOUND.map((k) => [k, p[k] ?? null])), key: p.key, by, at, reply }));
	mkdirSync(dirname(acceptedFile(statusDir, id)), { recursive: true });
	atomicWrite(acceptedFile(statusDir, id), `${JSON.stringify({ decisions: [...kept, ...added] }, null, 2)}\n`);
}

// How much of a commit's work the epic's tip has.
type Presence = { state: "all" } | { state: "none" } | { state: "partial"; have: number; of: number } | { state: "unknown"; why: string };
// What an integration record says of one done issue's work (the rest of the file is merge's own).
interface Integrated { sha: string; issue: string; onto: string | null }

// { open, problems, found, members }: open the descendants still open (the epic waits for them: its deliverables, and an
// open malformed record, which may be a deliverable whose markers broke, without its descendants), problems why publishing
// now would be unsafe and no person has accepted (each needs a person), found every problem found now, accepted or not
// ({ key, epic, branch, tip, kind, record, issue, text }), members every deliverable descendant (never a criterion or a
// task: src/issues/kind.ts). show(ref): `kata show <ref> --json`,
// parsed (throws on a failure); git(args): { code, out } in the repo; tip: the epic branch's head.
export async function epicState({ id, plan, statusDir, show, git, tip }: { id: string; plan: RootPlan; statusDir: string; show: ShowIssue; git: Git; tip: string }): Promise<EpicState> {
	const members = new Map<string, KataIssue>(), todo = [id], open: string[] = [], found: EpicProblem[] = [];
	for (let ref = todo.shift(); ref !== undefined; ref = todo.shift()) {
		for (const c of (await show(ref)).children ?? []) {
			const sid = c.short_id, kind = classify(c, { parent: ref }).kind;
			if (!sid || members.has(sid) || sid === id) continue;
			if (kind === "malformed" && c.status !== "closed" && !open.includes(sid)) open.push(sid);
			if (kind !== "issue" && kind !== "epic") continue;
			members.set(sid, c);
			if (c.status !== "closed") open.push(sid);
			todo.push(sid);
		}
	}
	const done = (c: KataIssue) => (c.closed_reason ?? c.close_reason ?? "done") === "done";
	const b = plan.branch, short = (s: string) => s.slice(0, 12);
	// kind: what was found; record: the integration record (its sha or file name) or the commit it concerns; issue: whose.
	const problem = (kind: string, record: string | null, issue: string | null, text: string) => { const p: Bound = { epic: id, branch: b, tip, kind, record, issue }; found.push({ ...p, key: problemKey(p), text }); };
	// Whether a is an ancestor of b: true, false, or null when git can't say (a missing object, a failing git).
	const ancestor = async (a: string, b: string) => { const c = (await git(["merge-base", "--is-ancestor", a, b])).code; return c === 0 ? true : c === 1 ? false : null; };
	// How much of sha's work the tip has. Its work is base..sha: base is onto (the epic's tip it landed on, as its record
	// says), else the epic's base. { state: "all" } when sha is an ancestor of the tip or every commit of it has a
	// patch-equivalent there, "none" when no commit does, "partial" ({ have, of }) between; "unknown" ({ why }) when
	// that can't be proven: a missing commit, a base that isn't an ancestor of sha (nothing bounds its work), no commit
	// in the range, a merge in it (it has no patch-id to match), a failing git or output it can't read.
	const presence = async (sha: string, onto?: string | null): Promise<Presence> => {
		const base = onto ?? plan.epicBase ?? "", unknown = (why: string): Presence => ({ state: "unknown", why });
		if ((await git(["cat-file", "-e", `${sha}^{commit}`])).code) return unknown(`commit ${short(sha)} is missing`);
		const bounded = await ancestor(base, sha);
		if (bounded === null) return unknown(`git can't compare ${short(sha)} with ${short(base)}`);
		if (!bounded) return unknown(`${short(base)}, where it starts, isn't an ancestor of ${short(sha)}`);
		const reached = await ancestor(sha, tip);
		if (reached === null) return unknown(`git can't compare ${short(sha)} with ${b}`);
		if (reached) return { state: "all" };
		const own = await git(["rev-list", "--parents", `${base}..${sha}`]);
		const rows = own.out.trim() ? own.out.trim().split("\n").map((l) => l.split(" ")) : [];
		if (own.code || rows.some((r) => !r.every((s) => SHA.test(s)))) return unknown(`git can't list the commits of ${short(base)}..${short(sha)}`);
		if (!rows.length) return unknown(`${short(base)}..${short(sha)} carries no commit`);
		if (rows.some((r) => r.length > 2)) return unknown(`${short(base)}..${short(sha)} holds a merge, which has no patch to match`);
		// Each of its commits the tip doesn't reach, marked = (a patch-equivalent is in the tip) or + (none is).
		const marked = await git(["rev-list", "--cherry-mark", "--right-only", "--no-merges", `${tip}...${sha}`, `^${base}`]);
		const marks = marked.out.trim() ? marked.out.trim().split("\n") : [];
		if (marked.code || marks.some((m) => !/^[=+]/.test(m) || !SHA.test(m.slice(1)))) return unknown(`git can't match ${short(base)}..${short(sha)} against ${b}`);
		const have = rows.length - marks.filter((m) => m[0] === "+").length;
		return have === rows.length ? { state: "all" } : have ? { state: "partial", have, of: rows.length } : { state: "none" };
	};
	const some = (p: { have: number; of: number }) => `${p.have} of its ${p.of} commits`;
	// Each finding of delivered work by how much of it the tip has, so accepting one never covers another at the same SHA.
	const doneKind = { none: "missing", partial: "partial", unknown: "unprovable" };

	const dir = join(statusDir, "integrated"), records: Integrated[] = [];
	for (const name of jsonNames(dir)) {
		const r: unknown = readJsonSafe(join(dir, `${name}.json`), null);
		if (isRecord(r) && r.push === "integrated" && typeof r.epic === "string" && typeof r.sha === "string" && r.sha === name && SHA.test(r.sha) && typeof r.issue === "string" && ISSUE.test(r.issue) && (r.onto == null || (typeof r.onto === "string" && SHA.test(r.onto)))) {
			if (r.epic === id) records.push({ sha: r.sha, issue: r.issue, onto: r.onto ?? null });
			continue;
		}
		if (isRecord(r) && typeof r.epic === "string" && r.epic !== id) continue; // another epic's, readable enough to say so
		if (SHA.test(name) && (await ancestor(name, "refs/heads/main"))) continue; // whatever it recorded is published already
		problem("unreadable", name, null, `integrated/${name}.json can't be read as an integration record, so if it was ${id}'s, its work can't be proven to be in ${b}: restore the file`);
	}
	for (const r of records) {
		const c = members.get(r.issue), at = `${b} at ${short(r.sha)}`;
		if (c && c.status !== "closed") continue; // the epic waits for it
		const p = await presence(r.sha, r.onto);
		if (!c || !done(c)) {
			if (p.state === "none") continue;
			const work = p.state === "all" ? `its work integrated into ${at} is still in ${b}` : p.state === "partial" ? `${some(p)} integrated into ${at} are still in ${b}` : `its work integrated into ${at} can't be proven out of ${b} (${p.why})`;
			const fix = `take ${p.state === "partial" ? "the rest of its" : "its"} commits out of ${b}`;
			const kind = `${c ? "undelivered" : "detached"}${p.state === "all" ? "" : `-${p.state}`}`;
			if (!c) problem(kind, r.sha, r.issue, `${r.issue} is no longer under ${id}, but ${work}: move ${r.issue} back under ${id}, or ${fix}`);
			else problem(kind, r.sha, r.issue, `${r.issue} is closed as ${c.closed_reason ?? c.close_reason}, but ${work}: reopen ${r.issue}, or ${fix}`);
		} else if (p.state === "none") problem(doneKind.none, r.sha, r.issue, `${r.issue} is closed as done, but its work integrated into ${at} isn't in ${b} any more: put it back (git merge or cherry-pick ${short(r.sha)} on ${b}), or reopen ${r.issue}`);
		else if (p.state === "partial") problem(doneKind.partial, r.sha, r.issue, `${r.issue} is closed as done, but only ${some(p)} integrated into ${at} are in ${b}: put the rest back (git cherry-pick on ${b}), or reopen ${r.issue}`);
		else if (p.state === "unknown") problem(doneKind.unknown, r.sha, r.issue, `${r.issue} is closed as done, but its work integrated into ${at} can't be proven to be in ${b} (${p.why}): fix the record or ${b}, or reopen ${r.issue}`);
	}
	for (const [sid, c] of members) {
		const branch = c.metadata?.["work.branch"];
		if (c.status !== "closed" || !done(c) || typeof branch !== "string" || !branch) continue;
		const ref = await git(["rev-parse", "--verify", "-q", `refs/heads/${branch}`]);
		if (!ref.code) { const p = await presence(ref.out); if (p.state !== "all") problem(`branch-${doneKind[p.state]}`, ref.out, sid, `${sid} is closed as done, but ${branch} isn't ${p.state === "partial" ? `all in ${b}: only ${some(p)} are` : p.state === "none" ? `in ${b}` : `provably in ${b} (${p.why})`}`); }
		else if (!records.some((r) => r.issue === sid)) problem("unrecorded", null, sid, `${sid} is closed as done, but nothing records its work being integrated into ${b} and its branch ${branch} is gone, so it can't be proven to be there: reopen ${sid}`);
	}
	const accepted = new Set(decisions(statusDir, id).map((d) => d.key));
	const problems = found.filter((p) => !accepted.has(p.key)).map((p) => `${p.text}; or, to publish ${b} at ${tip.slice(0, 12)} as it is, accept it: roundhouse reply ${id} --accept ${p.key}`);
	if (!open.length && !problems.length && tip === plan.epicBase) problems.push(`nothing was integrated into ${b}: there is nothing to publish`);
	return { open, problems, found, members: [...members.keys()] };
}
