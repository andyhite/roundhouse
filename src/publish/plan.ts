// An issue's publication plan: what it integrates into, how it publishes and whether its merge request merges itself,
// resolved once from the project's defaults (.roundhouse.json integration, publish, autoMerge) and the choices set on the
// issue or its ancestors (kata metadata publication.integration, publication.publish, publication.autoMerge; the
// nearest that sets one wins), then kept in <git common dir>/roundhouse/plans/<id>.json. The loop fixes it before the
// issue's first claim and roundhouse merge publishes by it, so changing a default or a choice later never redirects work
// already started. A plan is { integration, publish, autoMerge, base, from, at }: base the branch it lands on, from where
// each choice came ("project" or the issue id that set it).
//
// Epic integration. The epic of an issue is its outermost ancestor whose own resolved integration is "epic"; the issue
// then integrates into that epic's branch (plan { integration: "epic", epic, base: the epic's branch }) and publishes with
// it (the epic's publish and autoMerge), never by itself: a choice below the epic that differs from the epic's (a child
// choosing "issue", another publish, autoMerge or branch) is refused, as is an inner epic that has already started a
// branch of its own. An issue with no such ancestor whose own integration resolves to "epic" and that has children (other
// than acceptance entries) is an epic root: plan { integration: "epic", epic: its id, root: true, branch, epicBase,
// created, base: "main" }. It is never built; the loop publishes its branch once every descendant is closed
// (src/loop/epics.ts). A root's plan is kept the first time it or any descendant is planned, its branch (publication.branch,
// else epic/<id>) made then at main's tip (epicBase): a branch of that name roundhouse didn't make is someone else's, so the
// plan is refused and the branch left exactly as it is. A childless issue resolving to "epic" lands by itself (integration
// "issue").
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { publishProblem } from "../config/load.ts";
import { validBranch } from "../issues/handoff.ts";
import { atomicWrite, readJsonSafe } from "../runtime/files.ts";

export const CHOICES = { integration: "publication.integration", publish: "publication.publish", autoMerge: "publication.autoMerge" };
export const BRANCH_CHOICE = "publication.branch";
// A Publication save's whole decision (src/issues/issue.ts): JSON { integration, publish, autoMerge, branch }, each a value or
// null, written in one guarded write before the per-key writes and cleared after them. While it is set it is the issue's
// choices, so no reader ever plans from a save's per-key writes half done.
export const SAVE_CHOICE = "publication.save";
const NAMED = { ...CHOICES, branch: BRANCH_CHOICE };
export const VALUES = { integration: ["issue", "epic"], publish: ["merge", "merge-request"], autoMerge: [true, false] };

// A save's decision, or null when raw isn't a whole one: an object with exactly the four keys, each null (inherit) or a
// value the engine takes. A missing key is never read as inherit: it may be a write that lost its other fields.
export function saveDecision(raw) {
	let d = null;
	try { d = typeof raw === "string" ? JSON.parse(raw) : raw; } catch {}
	if (!d || typeof d !== "object" || Array.isArray(d)) return null;
	const keys = Object.keys(d);
	if (keys.length !== 4 || !Object.keys(NAMED).every((k) => Object.hasOwn(d, k))) return null;
	return keys.every((k) => d[k] === null || (k === "branch" ? validBranch(d[k]) : VALUES[k].includes(d[k]))) ? d : null;
}

// metadata with an unfinished save's decision in place of the per-key choices. One that isn't a whole decision is left in,
// and resolvePlan refuses to plan from it.
export function choicesOf(metadata = {}) {
	const raw = metadata?.[SAVE_CHOICE];
	if (raw == null) return metadata;
	const d = saveDecision(raw);
	if (!d) return metadata;
	const keys = new Set([SAVE_CHOICE, ...Object.values(NAMED)]);
	const out = Object.fromEntries(Object.entries(metadata).filter(([k]) => !keys.has(k)));
	for (const [k, key] of Object.entries(NAMED)) if (d[k] != null) out[key] = String(d[k]);
	return out;
}

const ID = /^[A-Za-z0-9_-]+$/;
export const planFile = (statusDir, id) => join(statusDir, "plans", `${id}.json`);

// The kept plan for id, or null.
export const readPlan = (statusDir, id) => (ID.test(id) ? readJsonSafe(planFile(statusDir, id), null) : null);

// Every kept epic root's plan, as [{ id, plan }].
export function rootPlans(statusDir) {
	let names = [];
	try { names = readdirSync(join(statusDir, "plans")); } catch {}
	return names.filter((n) => n.endsWith(".json")).map((n) => ({ id: n.slice(0, -5), plan: readPlan(statusDir, n.slice(0, -5)) })).filter((r) => r.plan?.root === true);
}

// kata keeps a metadata value as a string unless it was set with --json-value: "true" and "false" are autoMerge's too.
export const choiceValue = (k, v) => (k === "autoMerge" && (v === "true" || v === "false") ? v === "true" : v);
const set = (c, key) => c.metadata?.[key] !== undefined && c.metadata[key] !== null;
const keep = (statusDir, id, plan) => {
	mkdirSync(join(statusDir, "plans"), { recursive: true, mode: 0o700 });
	atomicWrite(planFile(statusDir, id), `${JSON.stringify(plan)}\n`);
};

// The plan the choices of chain (from its first entry up) give with the project's defaults: nearest choice wins.
export function chosenPlan(defaults, chain) {
	const plan = { integration: defaults.integration ?? "issue", publish: defaults.publish ?? "merge", autoMerge: defaults.autoMerge ?? false, base: "main", from: {} };
	for (const [k, key] of Object.entries(CHOICES)) {
		const by = chain.find((c) => set(c, key));
		plan.from[k] = by ? by.id : "project";
		if (by) plan[k] = choiceValue(k, by.metadata[key]);
	}
	return plan;
}
const problemOf = (plan, push) => {
	const why = publishProblem({ ...plan, push });
	if (!why) return null;
	const chosen = Object.entries(plan.from).filter(([, f]) => f !== "project").map(([k, f]) => `${f}'s ${CHOICES[k]}`);
	return chosen.length ? `${why} (with ${chosen.join(", ")})` : why;
};

// The plan from defaults (the project's config) and chain (the issue, then each ancestor: { id, metadata, parent }, parent
// whether it has children other than acceptance entries), or why it can't be made: { plan } or { problem }. A problem names
// the issue whose choice is refused. kept(id): an issue's kept plan or null; an epic root's kept plan is its frozen target.
// An epic child's plan is returned with root, the epic's plan to keep first if it isn't kept yet ({ id, plan, metadata }).
export function resolvePlan(defaults, chain = [], kept = () => null) {
	const torn = chain.find((c) => c.metadata?.[SAVE_CHOICE] != null);
	if (torn) return { problem: `${torn.id}'s ${SAVE_CHOICE} ${JSON.stringify(torn.metadata[SAVE_CHOICE])} isn't a whole publication save (integration, publish, autoMerge and branch, each a value or null): save its publication again` };
	const mine = chosenPlan(defaults, chain);
	let e = -1;
	for (let k = 1; k < chain.length; k++) if (chosenPlan(defaults, chain.slice(k)).integration === "epic") e = k;
	if (e < 0) {
		const why = problemOf(mine, defaults.push);
		if (why) return { problem: why };
		const root = mine.integration === "epic" && chain[0]?.parent;
		if (!root) return { plan: { ...mine, integration: "issue" } };
		return { plan: { ...mine, epic: chain[0].id, root: true, branch: chain[0].metadata?.[BRANCH_CHOICE] ?? `epic/${chain[0].id}` } };
	}
	const E = chain[e];
	const inner = chain.slice(1, e).find((c) => kept(c.id)?.root);
	if (inner) return { problem: `${inner.id} already integrates its own epic branch ${kept(inner.id).branch}, so ${E.id} (an epic around it) can't take it over: an epic's target is fixed once it starts` };
	const keptRoot = kept(E.id)?.root ? kept(E.id) : null;
	const rootPlan = keptRoot ?? { ...chosenPlan(defaults, chain.slice(e)), epic: E.id, root: true, branch: E.metadata?.[BRANCH_CHOICE] ?? `epic/${E.id}` };
	if (!keptRoot) {
		const why = problemOf(rootPlan, defaults.push);
		if (why) return { problem: `epic ${E.id}: ${why}` };
	}
	// No issue under the epic may choose otherwise: its work reaches main only with the epic.
	for (const c of chain.slice(0, e)) {
		for (const [k, key] of Object.entries(CHOICES)) {
			if (!set(c, key) || choiceValue(k, c.metadata[key]) === rootPlan[k]) continue;
			return { problem: `${c.id}'s ${key} ${JSON.stringify(c.metadata[key])} conflicts with epic ${E.id}'s ${JSON.stringify(rootPlan[k])}: an epic's issues integrate into its branch and publish with it` };
		}
		if (set(c, BRANCH_CHOICE) && c.metadata[BRANCH_CHOICE] !== rootPlan.branch) return { problem: `${c.id}'s ${BRANCH_CHOICE} ${JSON.stringify(c.metadata[BRANCH_CHOICE])} conflicts with epic ${E.id}'s branch ${rootPlan.branch}` };
	}
	const plan = { integration: "epic", publish: rootPlan.publish, autoMerge: rootPlan.autoMerge, base: rootPlan.branch, epic: E.id, from: { integration: E.id, publish: E.id, autoMerge: E.id } };
	return { plan, ...(keptRoot ? {} : { root: { id: E.id, plan: rootPlan } }) };
}

// The issue and its ancestors, nearest first, as resolvePlan's chain: show(ref) is `kata show <ref> --json`, parsed.
export async function issueChain(show, id) {
	const chain = [];
	for (let ref = id, seen = new Set(); ref && !seen.has(ref); ) {
		seen.add(ref);
		const s = await show(ref);
		const work = (s.children ?? []).filter((c) => !(c.labels ?? []).some((l) => (l?.label ?? l) === "acceptance"));
		chain.push({ id: ref, metadata: choicesOf(s.issue?.metadata ?? {}), parent: work.length > 0 });
		ref = (s.links ?? []).find((l) => l.type === "parent" && l.from?.short_id === ref)?.to?.short_id;
	}
	return chain;
}

// An epic root's plan, kept with its branch made: plan as resolvePlan gives it (kept or new). git(args): { code, out, err }
// of a git command in the repo. Returns { plan } or { problem }. The intent (branch, epicBase) is kept before the branch is
// made, so a crash between them finds its own branch at epicBase and marks it made; a branch anywhere else was never
// roundhouse's. A made branch that is gone is refused: the epic's integrated work went with it.
export async function keepRoot(statusDir, id, plan, git, now = Date.now()) {
	if (!validBranch(plan.branch)) return { problem: `epic ${id}'s branch ${JSON.stringify(plan.branch)} isn't a usable branch name (${BRANCH_CHOICE})` };
	const at = await git(["rev-parse", "--verify", "-q", `refs/heads/${plan.branch}`]);
	if (at.code && at.code !== 1) return { problem: `can't read branch ${plan.branch}: ${at.err || at.code}` };
	const exists = at.code === 0;
	let p = plan;
	if (!p.at) {
		if (exists) return { problem: `epic ${id}'s branch ${plan.branch} already exists and roundhouse didn't make it; it is left exactly as it is. Set ${id}'s ${BRANCH_CHOICE} to a new name, or delete that branch yourself` };
		const main = await git(["rev-parse", "--verify", "refs/heads/main"]);
		if (main.code) return { problem: `can't read main: ${main.err || main.code}` };
		p = { ...plan, epicBase: main.out, created: false, at: new Date(now).toISOString() };
		keep(statusDir, id, p);
	}
	if (p.created) return exists ? { plan: p } : { problem: `epic ${id}'s branch ${p.branch} is gone, and the work integrated into it with it; nothing is published. Restore it (its first commit is ${p.epicBase}), then reply` };
	if (exists && at.out !== p.epicBase) return { problem: `epic ${id}'s branch ${p.branch} already exists at ${at.out.slice(0, 12)} and roundhouse didn't make it; it is left exactly as it is. Set ${id}'s ${BRANCH_CHOICE} to a new name, or delete that branch yourself` };
	if (!exists) {
		const made = await git(["branch", p.branch, p.epicBase]);
		if (made.code) return { problem: `couldn't make epic ${id}'s branch ${p.branch}: ${made.err || made.code}` };
	}
	p = { ...p, created: true };
	keep(statusDir, id, p);
	return { plan: p };
}

// id's kept plan, else one resolved now and kept: { plan } or { problem } (nothing kept). show as issueChain's; git as
// keepRoot's, for an epic root's branch.
export async function freezePlan(statusDir, id, defaults, show, now = Date.now(), git = null) {
	if (!ID.test(id)) return { problem: `${JSON.stringify(id)} isn't an issue id` };
	const mine = readPlan(statusDir, id);
	if (mine && !(mine.root && !mine.created)) return { plan: mine };
	const kept = (ref) => readPlan(statusDir, ref);
	const r = mine ? { plan: mine } : resolvePlan(defaults, await issueChain(show, id), kept);
	if (r.problem) return r;
	if (!git && (r.plan.root || r.root)) return { problem: `${r.plan.epic ?? id}'s epic branch can't be made here` };
	if (r.plan.root) return keepRoot(statusDir, id, r.plan, git, now);
	if (r.root) {
		const root = await keepRoot(statusDir, r.root.id, r.root.plan, git, now);
		if (root.problem) return root;
	}
	const plan = { ...r.plan, at: new Date(now).toISOString() };
	keep(statusDir, id, plan);
	return { plan };
}
