// Whether an epic (an epic root's kept plan, src/publish/plan.js) may publish now, read live: its descendants as kata shows
// them at this moment (not a list taken when it started), how each closed, and what was integrated into its branch
// (roundhouse merge's records, push "integrated", integrated/<sha>.json). The loop asks before it starts the epic's
// publication (src/loop/epics.js) and roundhouse merge asks again immediately before it publishes, so a child attached
// meanwhile holds it back. Nothing here changes anything: detached or not-delivered work stays on the branch for a person.
//
// Every record is proven against the tip being published, not against branches that may since have been deleted: a done
// issue's recorded work must be all in the tip, a detached or not-delivered issue's all out of it. "In the tip" is the
// recorded commit being an ancestor, or each commit it carries having a patch-equivalent there (a rebased epic, work
// restored by cherry-pick), so an original SHA needn't stay reachable. Only a proven answer passes: work partly in the tip,
// or whatever git can't prove either way (a missing commit, a record whose bounds don't hold, a merge it carries, a failing
// git), holds, as does a record that can't be read or a done issue with work.branch whose branch is gone and that left no
// record. A person clears a hold by fixing the branch or the issue, or by accepting that one problem as it is (roundhouse
// reply <epic> --accept <key>, which writes accepted/<epic>/<key>.json beside the records; nothing is deleted and no ref is
// touched).
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { readJsonSafe } from "../runtime/files.js";

const isAcceptance = (c) => (c.labels ?? []).some((l) => (l?.label ?? l) === "acceptance");
const jsonNames = (dir) => (existsSync(dir) ? readdirSync(dir) : []).filter((n) => n.endsWith(".json")).map((n) => n.slice(0, -5));

// What an acceptance is keyed by: a commit sha, a record's file name or an issue id.
export const ACCEPT_KEY = /^[0-9A-Za-z]+$/;
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
export const acceptedDir = (statusDir, id) => join(statusDir, "accepted", id);
// The keys a person accepted for epic id: each file's own key must match its name (a damaged one accepts nothing).
const acceptedKeys = (statusDir, id) => new Set(jsonNames(acceptedDir(statusDir, id)).filter((k) => readJsonSafe(join(acceptedDir(statusDir, id), `${k}.json`), null)?.key === k));

// { open, problems, members }: open the descendants still open (the epic waits for them), problems why publishing now
// would be unsafe (each needs a person), members every descendant. show(ref): `kata show <ref> --json`, parsed (throws on a
// failure); git(args): { code, out } in the repo; tip: the epic branch's head.
export async function epicState({ id, plan, statusDir, show, git, tip }) {
	const members = new Map(), todo = [id], open = [], found = [];
	while (todo.length) {
		const ref = todo.shift();
		for (const c of (await show(ref)).children ?? []) {
			if (isAcceptance(c) || members.has(c.short_id) || c.short_id === id) continue;
			members.set(c.short_id, c);
			if (c.status !== "closed") open.push(c.short_id);
			todo.push(c.short_id);
		}
	}
	const done = (c) => (c.closed_reason ?? c.close_reason ?? "done") === "done";
	const problem = (key, text) => found.push({ key, text });
	// Whether a is an ancestor of b: true, false, or null when git can't say (a missing object, a failing git).
	const ancestor = async (a, b) => { const c = (await git(["merge-base", "--is-ancestor", a, b])).code; return c === 0 ? true : c === 1 ? false : null; };
	const b = plan.branch, short = (s) => s.slice(0, 12);
	// How much of sha's work the tip has. Its work is base..sha: base is onto (the epic's tip it landed on, as its record
	// says), else the epic's base. { state: "all" } when sha is an ancestor of the tip or every commit of it has a
	// patch-equivalent there, "none" when no commit does, "partial" ({ have, of }) between; "unknown" ({ why }) when
	// that can't be proven: a missing commit, a base that isn't an ancestor of sha (nothing bounds its work), no commit
	// in the range, a merge in it (it has no patch-id to match), a failing git or output it can't read.
	const presence = async (sha, onto) => {
		const base = onto ?? plan.epicBase, unknown = (why) => ({ state: "unknown", why });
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
	const some = (p) => `${p.have} of its ${p.of} commits`;

	const dir = join(statusDir, "integrated"), records = [];
	for (const name of jsonNames(dir)) {
		const r = readJsonSafe(join(dir, `${name}.json`), null);
		if (r?.push === "integrated" && typeof r.epic === "string" && r.sha === name && SHA.test(r.sha) && typeof r.issue === "string" && ACCEPT_KEY.test(r.issue) && (r.onto == null || SHA.test(r.onto))) { if (r.epic === id) records.push(r); continue; }
		if (typeof r?.epic === "string" && r.epic !== id) continue; // another epic's, readable enough to say so
		if (SHA.test(name) && (await ancestor(name, "refs/heads/main"))) continue; // whatever it recorded is published already
		problem(name, `integrated/${name}.json can't be read as an integration record, so if it was ${id}'s, its work can't be proven to be in ${b}: restore the file`);
	}
	for (const r of records) {
		const c = members.get(r.issue), at = `${b} at ${short(r.sha)}`;
		if (c && c.status !== "closed") continue; // the epic waits for it
		const p = await presence(r.sha, r.onto);
		if (!c || !done(c)) {
			if (p.state === "none") continue;
			const work = p.state === "all" ? `its work integrated into ${at} is still in ${b}` : p.state === "partial" ? `${some(p)} integrated into ${at} are still in ${b}` : `its work integrated into ${at} can't be proven out of ${b} (${p.why})`;
			const fix = `take ${p.state === "partial" ? "the rest of its" : "its"} commits out of ${b}`;
			if (!c) problem(r.sha, `${r.issue} is no longer under ${id}, but ${work}: move ${r.issue} back under ${id}, or ${fix}`);
			else problem(r.sha, `${r.issue} is closed as ${c.closed_reason ?? c.close_reason}, but ${work}: reopen ${r.issue}, or ${fix}`);
		} else if (p.state === "none") problem(r.sha, `${r.issue} is closed as done, but its work integrated into ${at} isn't in ${b} any more: put it back (git merge or cherry-pick ${short(r.sha)} on ${b}), or reopen ${r.issue}`);
		else if (p.state === "partial") problem(r.sha, `${r.issue} is closed as done, but only ${some(p)} integrated into ${at} are in ${b}: put the rest back (git cherry-pick on ${b}), or reopen ${r.issue}`);
		else if (p.state === "unknown") problem(r.sha, `${r.issue} is closed as done, but its work integrated into ${at} can't be proven to be in ${b} (${p.why}): fix the record or ${b}, or reopen ${r.issue}`);
	}
	for (const c of members.values()) {
		const branch = c.metadata?.["work.branch"];
		if (c.status !== "closed" || !done(c) || !branch) continue;
		const ref = await git(["rev-parse", "--verify", "-q", `refs/heads/${branch}`]);
		if (!ref.code) { const p = await presence(ref.out); if (p.state !== "all") problem(ref.out, `${c.short_id} is closed as done, but ${branch} isn't ${p.state === "partial" ? `all in ${b}: only ${some(p)} are` : p.state === "none" ? `in ${b}` : `provably in ${b} (${p.why})`}`); }
		else if (!records.some((r) => r.issue === c.short_id)) problem(c.short_id, `${c.short_id} is closed as done, but nothing records its work being integrated into ${b} and its branch ${branch} is gone, so it can't be proven to be there: reopen ${c.short_id}`);
	}
	const accepted = acceptedKeys(statusDir, id);
	const problems = found.filter((p) => !accepted.has(p.key)).map((p) => `${p.text}; or, to publish ${b} as it is, accept it: roundhouse reply ${id} --accept ${p.key}`);
	if (!open.length && !problems.length && tip === plan.epicBase) problems.push(`nothing was integrated into ${b}: there is nothing to publish`);
	return { open, problems, members: [...members.keys()] };
}
