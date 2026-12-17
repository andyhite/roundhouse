import type { KataIssue } from "./status.ts";

// What a dependency change between two of a project's issues may not do, decided on kata's own read of them: the rule
// `roundhouse issue <dependent> blocked-by add|rm <blocker>` (issue.ts) checks just before it edits the one link, so the
// Project block's Graph never writes a link kata would hold wrong or one it no longer has.
//
// linkRefusal(issues, op, blocker, dependent): issues are `kata list --status all`'s (short_id, project, status, parent,
// blocked_by), op add or rm, blocker and dependent short ids (rm's blocker may be another project's qualified id, as kata
// lists it in blocked_by). Every end is compared by project and id: a ref of another project is its qualified id, never
// the local issue with the same short id. -> why the change can't be made, one sentence, or null when it can:
// - either end not an issue of the project (rm: the dependent);
// - add: the same issue twice; a parent and its own descendant (containment, never a dependency); a closed end; a link
//   that is already there; one that closes a cycle (the dependent already comes before the blocker, through any links);
// - rm: no such link now (a stale pair).
export function linkRefusal(issues: KataIssue[], op: "add" | "rm", blocker: string, dependent: string): string | null {
	const byId = new Map<string | undefined, KataIssue>(issues.map((i) => [i.short_id, i]));
	const d = byId.get(dependent);
	if (!d) return `${dependent} isn't an issue of this project.`;
	const projectOf = (r: KataIssue | undefined) => r?.project ?? r?.qualified_id?.split("#")[0] ?? null;
	const here = projectOf(d);
	// a ref's identity: the short id for this project's issue, the qualified id for another project's
	const key = (r: KataIssue): string => {
		const p = projectOf(r);
		return p && p !== here ? `${p}#${r.short_id}` : r.short_id ?? "";
	};
	const want = blocker.includes("#") && blocker.split("#")[0] === here ? blocker.split("#")[1] : blocker;
	const prereqs = (i: KataIssue | undefined) => (i?.blocked_by ?? []).map(key);
	const linked = prereqs(d).includes(want);
	if (op === "rm") return linked ? null : `${blocker} no longer blocks ${dependent}.`;
	const b = byId.get(blocker);
	if (!b) return `${blocker} isn't an issue of this project.`;
	if (blocker === dependent) return "An issue can't block itself.";
	const within = (inner: string, outer: string) => {
		const seen = new Set();
		for (let p = byId.get(inner)?.parent; p && !seen.has(key(p)); p = byId.get(key(p))?.parent) {
			if (key(p) === outer) return true;
			seen.add(key(p));
		}
		return false;
	};
	if (within(dependent, blocker) || within(blocker, dependent)) return "A parent and its own child can't be linked: it already contains it.";
	const closed = [b, d].find((i) => i.status === "closed");
	if (closed) return `${closed.short_id} is closed: its dependencies don't change.`;
	if (linked) return `${blocker} already blocks ${dependent}.`;
	// a cycle: the dependent is already among the blocker's prerequisites, at any depth (another project's never lead back)
	const seen = new Set([blocker]);
	for (const queue = [blocker]; queue.length; ) {
		for (const p of prereqs(byId.get(queue.shift()))) {
			if (p === dependent) return `That would make a cycle: ${dependent} already comes before ${blocker}.`;
			if (!seen.has(p)) seen.add(p), queue.push(p);
		}
	}
	return null;
}
