// Whether an epic (an epic root's kept plan, src/publish/plan.js) may publish now, read live: its descendants as kata shows
// them at this moment (not a list taken when it started), how each closed, and what was integrated into its branch
// (roundhouse merge's records, push "integrated", integrated/<sha>.json). The loop asks before it starts the epic's
// publication (src/loop/epics.js) and roundhouse merge asks again immediately before it publishes, so a child attached
// meanwhile holds it back. Nothing here changes anything: detached or not-delivered work stays on the branch for a person.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { readJsonSafe } from "../runtime/files.js";

const isAcceptance = (c) => (c.labels ?? []).some((l) => (l?.label ?? l) === "acceptance");

// Every integration record for epic id: [{ sha, issue, branch, target }].
export function integrations(statusDir, id) {
	const dir = join(statusDir, "integrated");
	return (existsSync(dir) ? readdirSync(dir) : []).filter((n) => n.endsWith(".json"))
		.map((n) => readJsonSafe(join(dir, n), null)).filter((p) => p?.push === "integrated" && p.epic === id);
}

// { open, problems, members }: open the descendants still open (the epic waits for them), problems why publishing now
// would be unsafe (each needs a person), members every descendant. show(ref): `kata show <ref> --json`, parsed (throws on a
// failure); git(args): { code, out } in the repo; tip: the epic branch's head.
export async function epicState({ id, plan, statusDir, show, git, tip }) {
	const members = new Map(), todo = [id], open = [], problems = [];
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
	for (const r of integrations(statusDir, id)) {
		const c = members.get(r.issue);
		if (!c) problems.push(`${r.issue}'s work was integrated into ${plan.branch} at ${r.sha.slice(0, 12)}, but ${r.issue} is no longer under ${id}: it stays on ${plan.branch}; move ${r.issue} back under ${id}, or revert its commits from ${plan.branch}`);
		else if (c.status === "closed" && !done(c)) problems.push(`${r.issue} is closed as ${c.closed_reason ?? c.close_reason}, but its work is integrated into ${plan.branch} at ${r.sha.slice(0, 12)}: revert it from ${plan.branch}, or reopen ${r.issue}`);
	}
	for (const c of members.values()) {
		const branch = c.metadata?.["work.branch"];
		if (c.status !== "closed" || !done(c) || !branch) continue;
		const ref = await git(["rev-parse", "--verify", "-q", `refs/heads/${branch}`]);
		if (ref.code) continue; // no branch left: nothing of it can be missing from the epic
		if ((await git(["merge-base", "--is-ancestor", ref.out, tip])).code) problems.push(`${c.short_id} is closed as done, but ${branch} isn't in ${plan.branch}`);
	}
	if (!open.length && !problems.length && tip === plan.epicBase) problems.push(`nothing was integrated into ${plan.branch}: there is nothing to publish`);
	return { open, problems, members: [...members.keys()] };
}
