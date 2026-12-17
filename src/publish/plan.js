// An issue's publication plan: what it integrates into, how it publishes and whether its merge request merges itself,
// resolved once from the project's defaults (.roundhouse.json integration, publish, autoMerge) and the choices set on the
// issue or its ancestors (kata metadata publication.integration, publication.publish, publication.autoMerge; the
// nearest that sets one wins), then kept in <git common dir>/roundhouse/plans/<id>.json. The loop fixes it before the
// issue's first claim and roundhouse merge publishes by it, so changing a default or a choice later never redirects work
// already started. A plan is { integration, publish, autoMerge, base, from, at }: base the branch it lands on (main),
// from where each choice came ("project" or the issue id that set it).
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { publishProblem } from "../config/load.js";
import { atomicWrite, readJsonSafe } from "../runtime/files.js";

export const CHOICES = { integration: "publication.integration", publish: "publication.publish", autoMerge: "publication.autoMerge" };

const ID = /^[A-Za-z0-9_-]+$/;
export const planFile = (statusDir, id) => join(statusDir, "plans", `${id}.json`);

// The kept plan for id, or null.
export const readPlan = (statusDir, id) => (ID.test(id) ? readJsonSafe(planFile(statusDir, id), null) : null);

// kata keeps a metadata value as a string unless it was set with --json-value: "true" and "false" are autoMerge's too.
const value = (k, v) => (k === "autoMerge" && (v === "true" || v === "false") ? v === "true" : v);

// The plan from defaults (the project's config) and chain (the issue, then each ancestor: { id, metadata }), or why it
// can't be made: { plan } or { problem }. A problem names the issue whose choice is refused.
export function resolvePlan(defaults, chain = []) {
	const plan = { integration: defaults.integration ?? "issue", publish: defaults.publish ?? "merge", autoMerge: defaults.autoMerge ?? false, base: "main", from: {} };
	for (const [k, key] of Object.entries(CHOICES)) {
		const by = chain.find((c) => c.metadata?.[key] !== undefined && c.metadata[key] !== null);
		plan.from[k] = by ? by.id : "project";
		if (by) plan[k] = value(k, by.metadata[key]);
	}
	const why = publishProblem({ ...plan, push: defaults.push });
	if (!why) return { plan };
	const chosen = Object.entries(plan.from).filter(([, f]) => f !== "project").map(([k, f]) => `${f}'s ${CHOICES[k]}`);
	return { problem: chosen.length ? `${why} (with ${chosen.join(", ")})` : why };
}

// The issue and its ancestors, nearest first, as resolvePlan's chain: show(ref) is `kata show <ref> --json`, parsed.
export async function issueChain(show, id) {
	const chain = [];
	for (let ref = id, seen = new Set(); ref && !seen.has(ref); ) {
		seen.add(ref);
		const s = await show(ref);
		chain.push({ id: ref, metadata: s.issue?.metadata ?? {} });
		ref = (s.links ?? []).find((l) => l.type === "parent" && l.from?.short_id === ref)?.to?.short_id;
	}
	return chain;
}

// id's kept plan, else one resolved now and kept: { plan } or { problem } (nothing kept). show as issueChain's.
export async function freezePlan(statusDir, id, defaults, show, now = Date.now()) {
	if (!ID.test(id)) return { problem: `${JSON.stringify(id)} isn't an issue id` };
	const kept = readPlan(statusDir, id);
	if (kept) return { plan: kept };
	const r = resolvePlan(defaults, await issueChain(show, id));
	if (r.problem) return r;
	const plan = { ...r.plan, at: new Date(now).toISOString() };
	mkdirSync(join(statusDir, "plans"), { recursive: true, mode: 0o700 });
	atomicWrite(planFile(statusDir, id), `${JSON.stringify(plan)}\n`);
	return { plan };
}
