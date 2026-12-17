// What a dependency change between two of a project's issues may not do, decided on kata's own read of them: the rule
// `roundhouse issue <dependent> blocked-by add|rm <blocker>` (issue.js) checks just before it edits the one link, so the
// Project block's Graph never writes a link kata would hold wrong or one it no longer has.
//
// linkRefusal(issues, op, blocker, dependent): issues are `kata list --status all`'s (short_id, status, parent, blocked_by),
// op add or rm, blocker and dependent short ids (rm's blocker may be another project's qualified id, as kata lists it in
// blocked_by). -> why the change can't be made, one sentence, or null when it can:
// - either end not an issue of the project (rm: the dependent);
// - add: the same issue twice; a parent and its own descendant (containment, never a dependency); a closed end; a link
//   that is already there; one that closes a cycle (the dependent already comes before the blocker, through any links);
// - rm: no such link now (a stale pair).
export function linkRefusal(issues, op, blocker, dependent) {
	const byId = new Map(issues.map((i) => [i.short_id, i]));
	const d = byId.get(dependent);
	if (!d) return `${dependent} isn't an issue of this project.`;
	const prereqs = (i) => (i?.blocked_by ?? []).map((b) => (blocker.includes("#") ? b.qualified_id ?? `${b.project}#${b.short_id}` : b.short_id));
	const linked = prereqs(d).includes(blocker);
	if (op === "rm") return linked ? null : `${blocker} no longer blocks ${dependent}.`;
	const b = byId.get(blocker);
	if (!b) return `${blocker} isn't an issue of this project.`;
	if (blocker === dependent) return "An issue can't block itself.";
	const within = (inner, outer) => {
		const seen = new Set();
		for (let p = byId.get(inner)?.parent?.short_id; p && !seen.has(p); p = byId.get(p)?.parent?.short_id) {
			if (p === outer) return true;
			seen.add(p);
		}
		return false;
	};
	if (within(dependent, blocker) || within(blocker, dependent)) return "A parent and its own child can't be linked: it already contains it.";
	const closed = [b, d].find((i) => i.status === "closed");
	if (closed) return `${closed.short_id} is closed: its dependencies don't change.`;
	if (linked) return `${blocker} already blocks ${dependent}.`;
	// a cycle: the dependent is already among the blocker's prerequisites, at any depth
	const seen = new Set([blocker]);
	for (const queue = [blocker]; queue.length; ) {
		for (const p of byId.get(queue.shift())?.blocked_by ?? []) {
			if (p.short_id === dependent) return `That would make a cycle: ${dependent} already comes before ${blocker}.`;
			if (!seen.has(p.short_id)) seen.add(p.short_id), queue.push(p.short_id);
		}
	}
	return null;
}
