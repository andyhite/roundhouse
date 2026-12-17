// Whether an epic (an epic root's kept plan, src/publish/plan.js) may publish now, read live: its descendants as kata shows
// them at this moment (not a list taken when it started), how each closed, and what was integrated into its branch
// (roundhouse merge's records, push "integrated", integrated/<sha>.json). The loop asks before it starts the epic's
// publication (src/loop/epics.js) and roundhouse merge asks again immediately before it publishes, so a child attached
// meanwhile holds it back. Nothing here changes anything: detached or not-delivered work stays on the branch for a person.
//
// Every record is proven against the tip being published, not against branches that may since have been deleted: a done
// issue's recorded work must be in the tip, a detached or not-delivered issue's must not. "In the tip" is the recorded
// commit being an ancestor, or every commit it carries having a patch-equivalent there (a rebased epic, work restored by
// cherry-pick), so an original SHA needn't stay reachable. What can't be proven fails closed: a record that can't be read,
// a missing commit, a done issue with work.branch whose branch is gone and that left no record. A person clears a hold by
// fixing the branch or the issue, or by accepting that one problem as it is (roundhouse reply <epic> --accept <key>, which
// writes accepted/<epic>/<key>.json beside the records; nothing is deleted and no ref is touched).
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { readJsonSafe } from "../runtime/files.js";

const isAcceptance = (c) => (c.labels ?? []).some((l) => (l?.label ?? l) === "acceptance");
const jsonNames = (dir) => (existsSync(dir) ? readdirSync(dir) : []).filter((n) => n.endsWith(".json")).map((n) => n.slice(0, -5));

// What an acceptance is keyed by: a commit sha, a record's file name or an issue id.
export const ACCEPT_KEY = /^[0-9A-Za-z]+$/;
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
	const ancestor = async (a, b) => (await git(["merge-base", "--is-ancestor", a, b])).code === 0;
	// sha's work is in the tip: an ancestor, or no commit of it since onto (the epic's tip it landed on, as its record says;
	// else the epic's base) lacks a patch-equivalent there. A missing commit, a merge (it has no patch-id to match) or a
	// failing git proves nothing.
	const inTip = async (sha, onto) => {
		if (await ancestor(sha, tip)) return true;
		const r = await git(["rev-list", "--cherry-pick", "--right-only", `${tip}...${sha}`, `^${typeof onto === "string" && onto ? onto : plan.epicBase}`]);
		return r.code === 0 && !r.out.trim();
	};
	const b = plan.branch;

	const dir = join(statusDir, "integrated"), records = [];
	for (const name of jsonNames(dir)) {
		const r = readJsonSafe(join(dir, `${name}.json`), null);
		if (r?.push === "integrated" && typeof r.epic === "string" && typeof r.sha === "string" && typeof r.issue === "string") { if (r.epic === id) records.push(r); continue; }
		if (typeof r?.epic === "string" && r.epic !== id) continue; // another epic's, readable enough to say so
		if (await ancestor(name, "refs/heads/main")) continue; // whatever it recorded is published already
		problem(name, `integrated/${name}.json can't be read as an integration record, so if it was ${id}'s, its work can't be proven to be in ${b}: restore the file`);
	}
	for (const r of records) {
		const c = members.get(r.issue), at = `${b} at ${r.sha.slice(0, 12)}`;
		if (c && c.status !== "closed") continue; // the epic waits for it
		if (!c) { if (await inTip(r.sha, r.onto)) problem(r.sha, `${r.issue}'s work was integrated into ${at}, but ${r.issue} is no longer under ${id} and that work is still in ${b}: move ${r.issue} back under ${id}, or take its commits out of ${b}`); }
		else if (!done(c)) { if (await inTip(r.sha, r.onto)) problem(r.sha, `${r.issue} is closed as ${c.closed_reason ?? c.close_reason}, but its work integrated into ${at} is still in ${b}: reopen ${r.issue}, or take its commits out of ${b}`); }
		else if (!(await inTip(r.sha, r.onto))) problem(r.sha, `${r.issue} is closed as done, but its work integrated into ${at} isn't in ${b} any more: put it back (git merge or cherry-pick ${r.sha.slice(0, 12)} on ${b}), or reopen ${r.issue}`);
	}
	for (const c of members.values()) {
		const branch = c.metadata?.["work.branch"];
		if (c.status !== "closed" || !done(c) || !branch) continue;
		const ref = await git(["rev-parse", "--verify", "-q", `refs/heads/${branch}`]);
		if (!ref.code) { if (!(await inTip(ref.out))) problem(ref.out, `${c.short_id} is closed as done, but ${branch} isn't in ${b}`); }
		else if (!records.some((r) => r.issue === c.short_id)) problem(c.short_id, `${c.short_id} is closed as done, but nothing records its work being integrated into ${b} and its branch ${branch} is gone, so it can't be proven to be there: reopen ${c.short_id}`);
	}
	const accepted = acceptedKeys(statusDir, id);
	const problems = found.filter((p) => !accepted.has(p.key)).map((p) => `${p.text}; or, to publish ${b} as it is, accept it: roundhouse reply ${id} --accept ${p.key}`);
	if (!open.length && !problems.length && tip === plan.epicBase) problems.push(`nothing was integrated into ${b}: there is nothing to publish`);
	return { open, problems, members: [...members.keys()] };
}
