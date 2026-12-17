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
import { publishProblem, type Config } from "../config/load.ts";
import { validBranch } from "../issues/handoff.ts";
import type { KataIssue, KataShow, Meta } from "../issues/status.ts";
import { atomicWrite, isRecord, readJsonSafe } from "../runtime/files.ts";

// A kept plan (plans/<id>.json). root, branch, epicBase and created belong to an epic root's (see above); at is when it was kept.
export interface Plan {
	integration: Config["integration"];
	publish: Config["publish"];
	autoMerge: boolean;
	base: string;
	from: Record<string, string>;
	at?: string;
	epic?: string;
	root?: boolean;
	branch?: string;
	epicBase?: string;
	created?: boolean;
}
export interface RootPlan extends Plan { epic: string; root: true; branch: string }
// What the project's config says of publication, before anything has checked it (a Config, or main's committed file's values).
export interface PlanDefaults { integration?: unknown; publish?: unknown; autoMerge?: unknown; push?: unknown }
// A plan before publishProblem has accepted its choices.
interface Chosen { integration: unknown; publish: unknown; autoMerge: unknown; base: string; from: Record<string, string> }
// One issue of resolvePlan's chain (the issue, then each ancestor), its choices as choicesOf gives them.
export interface ChainEntry { id: string; metadata: Meta; parent: boolean; title?: string }
export type PlanResult = { plan: Plan; root?: { id: string; plan: RootPlan } } | { problem: string };
export type ShowIssue = (ref: string) => Promise<KataShow>;
export type GitCall = (args: string[]) => Promise<{ code: number; out: string; err: string }>;

export const CHOICE_KEYS = ["integration", "publish", "autoMerge"] as const;
export type ChoiceKey = (typeof CHOICE_KEYS)[number];
export const CHOICES: Record<ChoiceKey, string> = { integration: "publication.integration", publish: "publication.publish", autoMerge: "publication.autoMerge" };
export const BRANCH_CHOICE = "publication.branch";
// A Publication save's whole decision (src/issues/issue.ts): JSON { integration, publish, autoMerge, branch }, each a value or
// null, written in one guarded write before the per-key writes and cleared after them. While it is set it is the issue's
// choices, so no reader ever plans from a save's per-key writes half done.
export const SAVE_CHOICE = "publication.save";
const NAMED: Record<string, string> = { ...CHOICES, branch: BRANCH_CHOICE };
export const VALUES: Record<string, readonly unknown[]> = { integration: ["issue", "epic"], publish: ["merge", "merge-request"], autoMerge: [true, false] };

export interface SaveDecision { integration: "issue" | "epic" | null; publish: "merge" | "merge-request" | null; autoMerge: boolean | null; branch: string | null; [key: string]: unknown }

// A save's decision, or null when raw isn't a whole one: an object with exactly the four keys, each null (inherit) or a
// value the engine takes. A missing key is never read as inherit: it may be a write that lost its other fields.
export function saveDecision(raw: unknown): SaveDecision | null {
	let d: unknown = null;
	try { d = typeof raw === "string" ? JSON.parse(raw) : raw; } catch {}
	if (!isRecord(d)) return null;
	if (Object.keys(d).length !== 4 || !Object.keys(NAMED).every((k) => Object.hasOwn(d, k))) return null;
	const { integration, publish, autoMerge, branch } = d;
	if ((integration === null || integration === "issue" || integration === "epic") && (publish === null || publish === "merge" || publish === "merge-request")
		&& (autoMerge === null || typeof autoMerge === "boolean") && (branch === null || (typeof branch === "string" && validBranch(branch)))) return { integration, publish, autoMerge, branch };
	return null;
}

// metadata with an unfinished save's decision in place of the per-key choices. One that isn't a whole decision is left in,
// and resolvePlan refuses to plan from it.
export function choicesOf(metadata: Meta = {}): Meta {
	const raw = metadata?.[SAVE_CHOICE];
	if (raw == null) return metadata;
	const d = saveDecision(raw);
	if (!d) return metadata;
	const keys = new Set([SAVE_CHOICE, ...Object.values(NAMED)]);
	const out: Meta = Object.fromEntries(Object.entries(metadata).filter(([k]) => !keys.has(k)));
	for (const [k, key] of Object.entries(NAMED)) if (d[k] != null) out[key] = String(d[k]);
	return out;
}

const ID = /^[A-Za-z0-9_-]+$/;
export const planFile = (statusDir: string, id: string) => join(statusDir, "plans", `${id}.json`);

// A kept plan as it reads: each choice is the value it holds when the engine takes it, else the project's default (a plan
// written by hand may leave some out), and a field of another type is left out.
const keptPlan = (v: unknown): Plan | null => (isRecord(v) ? {
	integration: v.integration === "epic" ? "epic" : "issue",
	publish: v.publish === "merge-request" ? "merge-request" : "merge",
	autoMerge: v.autoMerge === true,
	base: typeof v.base === "string" ? v.base : "main",
	from: isRecord(v.from) ? Object.fromEntries(Object.entries(v.from).flatMap(([k, f]) => (typeof f === "string" ? [[k, f]] : []))) : {},
	...(typeof v.at === "string" ? { at: v.at } : {}),
	...(typeof v.epic === "string" ? { epic: v.epic } : {}),
	...(typeof v.root === "boolean" ? { root: v.root } : {}),
	...(typeof v.branch === "string" ? { branch: v.branch } : {}),
	...(typeof v.epicBase === "string" ? { epicBase: v.epicBase } : {}),
	...(typeof v.created === "boolean" ? { created: v.created } : {}),
} : null);
export const isRootPlan = (p: Plan): p is RootPlan => p.root === true && typeof p.branch === "string" && typeof p.epic === "string";

// The kept plan for id, or null.
export function readPlan(statusDir: string, id: string): Plan | null {
	if (!ID.test(id)) return null;
	return keptPlan(readJsonSafe(planFile(statusDir, id), null));
}

// Every kept epic root's plan, as [{ id, plan }].
export function rootPlans(statusDir: string): { id: string; plan: RootPlan }[] {
	let names: string[] = [];
	try { names = readdirSync(join(statusDir, "plans")); } catch {}
	return names.filter((n) => n.endsWith(".json")).flatMap((n) => { const id = n.slice(0, -5), plan = readPlan(statusDir, id); return plan && isRootPlan(plan) ? [{ id, plan }] : []; });
}

// kata keeps a metadata value as a string unless it was set with --json-value: "true" and "false" are autoMerge's too.
export const choiceValue = (k: string, v: unknown) => (k === "autoMerge" && (v === "true" || v === "false") ? v === "true" : v);
const set = (c: ChainEntry, key: string) => c.metadata?.[key] !== undefined && c.metadata[key] !== null;
const keep = (statusDir: string, id: string, plan: Plan) => {
	mkdirSync(join(statusDir, "plans"), { recursive: true, mode: 0o700 });
	atomicWrite(planFile(statusDir, id), `${JSON.stringify(plan)}\n`);
};

// The plan the choices of chain (from its first entry up) give with the project's defaults: nearest choice wins.
export function chosenPlan(defaults: PlanDefaults, chain: ChainEntry[]): Chosen {
	const plan: Chosen = { integration: defaults.integration ?? "issue", publish: defaults.publish ?? "merge", autoMerge: defaults.autoMerge ?? false, base: "main", from: {} };
	for (const k of CHOICE_KEYS) {
		const key = CHOICES[k], by = chain.find((c) => set(c, key));
		plan.from[k] = by ? by.id : "project";
		if (by) plan[k] = choiceValue(k, by.metadata[key]);
	}
	return plan;
}
// c as a plan, or why the engine refuses it (naming the issues whose choices it holds).
const checked = (c: Chosen, push: unknown): Plan | string => {
	const why = publishProblem({ ...c, push });
	if (!why && (c.integration === "issue" || c.integration === "epic") && (c.publish === "merge" || c.publish === "merge-request") && typeof c.autoMerge === "boolean") return { ...c, integration: c.integration, publish: c.publish, autoMerge: c.autoMerge };
	const chosen = Object.entries(c.from).filter(([, f]) => f !== "project").map(([k, f]) => `${f}'s ${NAMED[k]}`);
	const text = why ?? "its choices aren't values the engine takes";
	return chosen.length ? `${text} (with ${chosen.join(", ")})` : text;
};

// The plan from defaults (the project's config) and chain (the issue, then each ancestor: { id, metadata, parent }, parent
// whether it has children other than acceptance entries), or why it can't be made: { plan } or { problem }. A problem names
// the issue whose choice is refused. kept(id): an issue's kept plan or null; an epic root's kept plan is its frozen target.
// An epic child's plan is returned with root, the epic's plan to keep first if it isn't kept yet ({ id, plan, metadata }).
export function resolvePlan(defaults: PlanDefaults, chain: ChainEntry[] = [], kept: (id: string) => Plan | null = () => null): PlanResult {
	const torn = chain.find((c) => c.metadata?.[SAVE_CHOICE] != null);
	if (torn) return { problem: `${torn.id}'s ${SAVE_CHOICE} ${JSON.stringify(torn.metadata[SAVE_CHOICE])} isn't a whole publication save (integration, publish, autoMerge and branch, each a value or null): save its publication again` };
	const mine = chosenPlan(defaults, chain);
	let e = -1;
	for (let k = 1; k < chain.length; k++) if (chosenPlan(defaults, chain.slice(k)).integration === "epic") e = k;
	const branchOf = (c: ChainEntry) => { const b = c.metadata?.[BRANCH_CHOICE]; return typeof b === "string" ? b : `epic/${c.id}`; };
	if (e < 0) {
		const plan = checked(mine, defaults.push);
		if (typeof plan === "string") return { problem: plan };
		const root = mine.integration === "epic" && chain[0]?.parent;
		if (!root) return { plan: { ...plan, integration: "issue" } };
		return { plan: { ...plan, epic: chain[0].id, root: true, branch: branchOf(chain[0]) } };
	}
	const E = chain[e];
	const inner = chain.slice(1, e).find((c) => kept(c.id)?.root);
	if (inner) return { problem: `${inner.id} already integrates its own epic branch ${kept(inner.id)?.branch}, so ${E.id} (an epic around it) can't take it over: an epic's target is fixed once it starts` };
	const keptPlan = kept(E.id), keptRoot = keptPlan && isRootPlan(keptPlan) ? keptPlan : null;
	let rootPlan: RootPlan;
	if (keptRoot) rootPlan = keptRoot;
	else {
		const draft = { ...chosenPlan(defaults, chain.slice(e)), epic: E.id, root: true as const, branch: branchOf(E) };
		const plan = checked(draft, defaults.push);
		if (typeof plan === "string") return { problem: `epic ${E.id}: ${plan}` };
		rootPlan = { ...plan, epic: draft.epic, root: true, branch: draft.branch };
	}
	// No issue under the epic may choose otherwise: its work reaches main only with the epic.
	for (const c of chain.slice(0, e)) {
		for (const k of CHOICE_KEYS) {
			const key = CHOICES[k];
			if (!set(c, key) || choiceValue(k, c.metadata[key]) === rootPlan[k]) continue;
			return { problem: `${c.id}'s ${key} ${JSON.stringify(c.metadata[key])} conflicts with epic ${E.id}'s ${JSON.stringify(rootPlan[k])}: an epic's issues integrate into its branch and publish with it` };
		}
		if (set(c, BRANCH_CHOICE) && c.metadata[BRANCH_CHOICE] !== rootPlan.branch) return { problem: `${c.id}'s ${BRANCH_CHOICE} ${JSON.stringify(c.metadata[BRANCH_CHOICE])} conflicts with epic ${E.id}'s branch ${rootPlan.branch}` };
	}
	const plan: Plan = { integration: "epic", publish: rootPlan.publish, autoMerge: rootPlan.autoMerge, base: rootPlan.branch, epic: E.id, from: { integration: E.id, publish: E.id, autoMerge: E.id } };
	return { plan, ...(keptRoot ? {} : { root: { id: E.id, plan: rootPlan } }) };
}

// An acceptance entry of an epic: it is checked, never built, so it is no work of the epic's.
export const isAcceptance = (i: Pick<KataIssue, "labels">) => (i.labels ?? []).some((l) => (typeof l === "string" ? l : l.label) === "acceptance");

// The issue and its ancestors, nearest first, as resolvePlan's chain: show(ref) is `kata show <ref> --json`, parsed.
export async function issueChain(show: ShowIssue, id: string): Promise<ChainEntry[]> {
	const chain: ChainEntry[] = [];
	for (let ref: string | undefined = id, seen = new Set<string>(); ref && !seen.has(ref); ) {
		seen.add(ref);
		const s = await show(ref);
		const work = (s.children ?? []).filter((c) => !isAcceptance(c));
		chain.push({ id: ref, metadata: choicesOf(s.issue?.metadata ?? {}), parent: work.length > 0 });
		const self: string = ref;
		ref = (s.links ?? []).find((l) => l.type === "parent" && l.from?.short_id === self)?.to?.short_id;
	}
	return chain;
}

// An epic root's plan, kept with its branch made: plan as resolvePlan gives it (kept or new). git(args): { code, out, err }
// of a git command in the repo. Returns { plan } or { problem }. The intent (branch, epicBase) is kept before the branch is
// made, so a crash between them finds its own branch at epicBase and marks it made; a branch anywhere else was never
// roundhouse's. A made branch that is gone is refused: the epic's integrated work went with it.
export async function keepRoot(statusDir: string, id: string, plan: RootPlan, git: GitCall, now = Date.now()): Promise<{ plan: RootPlan } | { problem: string }> {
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
		const made = await git(["branch", p.branch, p.epicBase ?? ""]);
		if (made.code) return { problem: `couldn't make epic ${id}'s branch ${p.branch}: ${made.err || made.code}` };
	}
	p = { ...p, created: true };
	keep(statusDir, id, p);
	return { plan: p };
}

// id's kept plan, else one resolved now and kept: { plan } or { problem } (nothing kept). show as issueChain's; git as
// keepRoot's, for an epic root's branch.
export async function freezePlan(statusDir: string, id: string, defaults: PlanDefaults, show: ShowIssue, now = Date.now(), git: GitCall | null = null): Promise<{ plan: Plan } | { problem: string }> {
	if (!ID.test(id)) return { problem: `${JSON.stringify(id)} isn't an issue id` };
	const mine = readPlan(statusDir, id);
	if (mine && !(mine.root && !mine.created)) return { plan: mine };
	const kept = (ref: string) => readPlan(statusDir, ref);
	const r: PlanResult = mine ? { plan: mine } : resolvePlan(defaults, await issueChain(show, id), kept);
	if ("problem" in r) return r;
	const cantMake = { problem: `${r.plan.epic ?? id}'s epic branch can't be made here` };
	if (isRootPlan(r.plan)) return git ? keepRoot(statusDir, id, r.plan, git, now) : cantMake;
	if (r.root) {
		if (!git) return cantMake;
		const root = await keepRoot(statusDir, r.root.id, r.root.plan, git, now);
		if ("problem" in root) return root;
	}
	const plan = { ...r.plan, at: new Date(now).toISOString() };
	keep(statusDir, id, plan);
	return { plan };
}
