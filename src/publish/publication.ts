// An issue's publication as the Project block's inspector shows it, and the checks an edit of it passes before anything is
// written (roundhouse issue <id> publication, src/issues/issue.ts). Both read the plan exactly as the loop would make it
// (resolvePlan in src/publish/plan.ts) from the project's defaults (.roundhouse/config.json integration, publish, autoMerge,
// push), the issues as `kata list --status all` lists them, and the plans the loop already kept (kept(id): readPlan's).
//
// publicationOf(defaults, issues, kept, id): { rev, integration, publish, autoMerge, role, branch, frozen, source, path,
// line, problem, editor }, or null when the list lacks id. role: "issue" (lands by itself), "epic" (an epic root: its
// branch publishes once) or "child" (integrates into an epic's branch). frozen: the kept plan's time ({ at }) once the
// loop fixed it, when the plan shown is that one and nothing edits it. source: where the plan comes from, worded
// ("Project defaults", "Inherited from <title>", "Fixed at start"; null when it is the issue's own choice). path: the
// epic branch and where it goes ("<branch> → main"; the branch alone for a child), else null. line: what publishing does,
// worded. problem: why the loop can't plan it (the plan fields are then the project's defaults). editor: what Edit
// changes, or null when nothing may (why: editLocked): { id (the issue whose choices it edits: the epic root for an issue
// that only inherits its epic's, else the issue itself), title, parent (it has issues under it, so integration and an
// epic branch apply), rev (the edit's stale guard: a digest of everything its plan depends on), own ({ integration,
// publish, autoMerge, branch }: what it sets, null where it inherits), inherit (what each would be without its own
// choice), unfinished (why to save again when a save of its choices stopped before it finished, else null) }. A view whose
// editor is null says why in locked. Choices are read as plan.ts's choicesOf gives them: an unfinished save's decision
// is the issue's choices.
//
// publicationEdit(defaults, issues, kept, id, changes, branchTaken): { writes, save } or { problem }. changes: { integration?,
// publish?, autoMerge?, branch? }, each a value or null (inherit); keys left out stay. Refused: an issue not listed, a
// closed one, a plan already kept (its own, or its epic's for an epic choice), a value the engine doesn't take, an
// integration or branch on an issue with nothing under it, a branch name git or roundhouse can't use (main included) or
// one that already exists and isn't the epic's own (branchTaken(name)), nothing changed (with no unfinished save to
// finish), and any plan the change would break: the issue's own and that of every open issue under it that has no kept
// plan. save: the whole decision, SAVE_CHOICE's value. writes: [["set", key, value] | ["unset", key]] in order, what
// brings the per-key choices to it.
import { createHash } from "node:crypto";
import { validBranch } from "../issues/handoff.ts";
import { isDeliverable } from "../issues/kind.ts";
import type { KataIssue } from "../issues/status.ts";
import { BRANCH_CHOICE, CHOICES, SAVE_CHOICE, VALUES, choiceValue, choicesOf, chosenPlan, resolvePlan, saveDecision, type ChainEntry, type Plan, type PlanDefaults } from "./plan.ts";

const KEYS: Record<string, string> = { ...CHOICES, branch: BRANCH_CHOICE };
const parentOf = (i: KataIssue) => i.parent?.short_id ?? null;

// What an issue sets itself, per choice (null where it inherits).
type Own = Record<string, unknown>;
type Role = "issue" | "epic" | "child";
// What Edit changes (see above): the issue whose choices it edits, and its starting point.
export interface PublicationEditor { id: string; title: string; parent: boolean; rev: string; own: Own; unfinished: string | null; inherit: Record<string, unknown> }
// publicationOf's answer; integration, publish and autoMerge are the plan's, or the project's defaults as they stand when it has a problem.
export interface PublicationView {
	rev: string; integration: unknown; publish: unknown; autoMerge: unknown; role: Role; branch: string | null; frozen: { at: string | null } | null;
	source: string | null; path: string | null; line: string | null; problem: string | null; editor: PublicationEditor | null; locked: string | null;
}

interface Index { byId: Map<string, KataIssue>; kids: Map<string, string[]> }

// The list as lookups: byId, and each issue's work children (deliverables: never a criterion, task or malformed record).
function index(issues: KataIssue[]): Index {
	const byId = new Map(issues.flatMap((i): [string, KataIssue][] => (i.short_id ? [[i.short_id, i]] : [])));
	const kids = new Map<string, string[]>();
	for (const i of issues) {
		const p = parentOf(i);
		if (p && i.short_id && isDeliverable(i)) kids.set(p, [...(kids.get(p) ?? []), i.short_id]);
	}
	return { byId, kids };
}

// resolvePlan's chain for id, nearest first, from the list (issueChain's shape, plus title).
function chainOf({ byId, kids }: Index, id: string, meta: (i: KataIssue) => Record<string, unknown> = (i) => i.metadata ?? {}): ChainEntry[] {
	const chain: ChainEntry[] = [];
	for (let ref: string | null = id, seen = new Set<string>(); ref && byId.has(ref) && !seen.has(ref); ) {
		seen.add(ref);
		const i: KataIssue | undefined = byId.get(ref);
		if (!i) break;
		chain.push({ id: ref, title: i.title ?? ref, metadata: choicesOf(meta(i)), parent: (kids.get(ref) ?? []).length > 0 });
		ref = parentOf(i);
	}
	return chain;
}

const own = (c: Pick<ChainEntry, "metadata">): Own => Object.fromEntries(Object.entries(KEYS).map(([k, key]) => [k, c.metadata?.[key] == null ? null : choiceValue(k, c.metadata[key])]));
const chooses = (c: ChainEntry) => Object.values(own(c)).some((v) => v !== null);

// The digest of what id's plan depends on: the defaults, every choice on its chain, its children, and the kept plans there.
function digest(defaults: PlanDefaults, chain: ChainEntry[], kept: (id: string) => Plan | null) {
	const d = { integration: defaults.integration ?? "issue", publish: defaults.publish ?? "merge", autoMerge: defaults.autoMerge ?? false, push: defaults.push ?? true };
	const parts = chain.map((c) => [c.id, own(c), c.parent, kept(c.id)?.at ?? null]);
	return createHash("sha256").update(JSON.stringify([d, parts])).digest("hex").slice(0, 16);
}

// What publishing does, worded for the inspector (prototype copy).
function lineOf(role: Role, plan: Plan, leaf: boolean) {
	if (role === "child") return "Integrate on the epic branch. This issue won't publish the epic.";
	const review = plan.autoMerge ? "Auto-merge" : "Team review";
	if (role === "epic") return plan.publish === "merge-request" ? `One merge request for the epic · ${review}` : "Merge the finished epic into main";
	if (plan.publish === "merge-request") return `${leaf ? "A merge request for this issue" : "A merge request per issue"} · ${review}`;
	return leaf ? "Merge this issue into main" : "Merge each issue into main";
}

// The outermost ancestor of chain[0] whose plan resolves to epic integration (resolvePlan's E), or null.
function epicOf(defaults: PlanDefaults, chain: ChainEntry[]) {
	let e: ChainEntry | null = null;
	for (let k = 1; k < chain.length; k++) if (chosenPlan(defaults, chain.slice(k)).integration === "epic") e = chain[k];
	return e;
}

// Why to save again while a save's decision is set, else null.
const unfinishedOf = (raw: unknown) => (raw == null ? null
	: saveDecision(raw) ? "A save of these choices stopped before it finished: they apply as saved. Save again to finish it"
	: "A save of these choices can't be read, so nothing is planned from them: save again to replace it");

export function publicationOf(defaults: PlanDefaults, issues: KataIssue[], kept: (id: string) => Plan | null, id: string): PublicationView | null {
	const ix = index(issues);
	const issue = ix.byId.get(id);
	if (!issue) return null;
	const chain = chainOf(ix, id);
	const mine = kept(id);
	const r = mine ? { plan: mine } : resolvePlan(defaults, chain, kept);
	const E = epicOf(defaults, chain);
	// Edit changes the epic's choices for an issue that only inherits them, else the issue's own.
	const target = E && !chooses(chain[0]) ? chain.slice(chain.indexOf(E)) : chain;
	const T = target[0];
	const locked = mine ? "Its work started on this plan, so it stays as it is"
		: kept(T.id) && T.id !== id ? `${T.title}'s plan is fixed: its work started on it`
		: issue.status === "closed" ? "It's closed" : null;
	const editor = locked ? null : {
		id: T.id, title: T.title ?? T.id, parent: T.parent, rev: digest(defaults, target, kept), own: own(T),
		unfinished: unfinishedOf(ix.byId.get(T.id)?.metadata?.[SAVE_CHOICE]),
		inherit: { ...Object.fromEntries(Object.keys(CHOICES).map((k) => [k, chosenPlan(defaults, target.slice(1))[k as keyof typeof CHOICES]])), branch: `epic/${T.id}` },
	};
	if ("problem" in r) {
		const p = chosenPlan(defaults, []);
		return { rev: digest(defaults, chain, kept), integration: p.integration, publish: p.publish, autoMerge: p.autoMerge, role: "issue", branch: null, frozen: null, source: null, path: null, line: null, problem: r.problem, editor, locked };
	}
	const plan = r.plan;
	const role = plan.root ? "epic" : plan.integration === "epic" ? "child" : "issue";
	const branch = role === "epic" ? plan.branch ?? null : role === "child" ? plan.base : null;
	const from = Object.values(plan.from ?? {}).find((f) => f !== "project" && f !== id);
	const source = mine ? "Fixed at start"
		: role === "child" ? `Inherited from ${ix.byId.get(plan.epic ?? "")?.title ?? plan.epic}`
		: from ? `Inherited from ${ix.byId.get(from)?.title ?? from}`
		: Object.values(plan.from ?? {}).every((f) => f === "project") ? "Project defaults" : null;
	return {
		rev: digest(defaults, chain, kept), integration: plan.integration, publish: plan.publish, autoMerge: plan.autoMerge, role, branch,
		frozen: mine ? { at: mine.at ?? null } : null, source, path: branch ? (role === "child" ? branch : `${branch} → main`) : null,
		line: lineOf(role, plan, !chain[0].parent), problem: null, editor, locked,
	};
}

export function publicationEdit(defaults: PlanDefaults, issues: KataIssue[], kept: (id: string) => Plan | null, id: string, changes: Record<string, unknown>, branchTaken: (name: string) => boolean = () => false): { problem: string } | { writes: string[][]; save: string } {
	const ix = index(issues);
	const i = ix.byId.get(id);
	if (!i) return { problem: `${id} isn't one of this project's issues` };
	if (i.status === "closed") return { problem: `${id} is closed` };
	if (kept(id)) return { problem: `${id}'s work started on its plan, which stays as it is` };
	const chain = chainOf(ix, id), T = chain[0];
	for (const [k, v] of Object.entries(changes)) {
		if (!(k in KEYS)) return { problem: `${k} isn't a publication choice` };
		if (v === null) continue;
		if (k === "branch" ? !validBranch(v) : !VALUES[k].includes(v)) return { problem: `${JSON.stringify(v)} isn't a ${k === "branch" ? "usable branch name (a plain git branch, never main)" : `value of ${k}: ${VALUES[k].join(" or ")}`}` };
	}
	if (!T.parent && (changes.integration === "epic" || (changes.branch ?? null) !== null)) return { problem: `${id} has no issues under it: ${changes.integration === "epic" ? "epic integration" : "an epic branch"} applies only to an issue with children` };
	const before = own(T);
	const after: Own = { ...before, ...changes };
	if (typeof after.branch === "string" && after.branch !== before.branch && branchTaken(after.branch)) return { problem: `a branch named ${after.branch} already exists: roundhouse won't take over a branch it didn't make. Choose another name` };
	// against the per-key choices as kata holds them, so saving again finishes a save that stopped partway
	const raw = own({ metadata: i.metadata ?? {} });
	const writes = Object.keys(KEYS).filter((k) => after[k] !== raw[k]).map((k) => (after[k] === null ? ["unset", KEYS[k]] : ["set", KEYS[k], String(after[k])]));
	if (!writes.length && i.metadata?.[SAVE_CHOICE] == null) return { problem: "Nothing changed" };
	// every plan the change reaches, resolved with it: the issue's and each open, not yet planned issue under it
	const meta = (x: KataIssue) => (x.short_id === id ? { ...Object.fromEntries(Object.entries(x.metadata ?? {}).filter(([k]) => k !== SAVE_CHOICE && !Object.values(KEYS).includes(k))), ...Object.fromEntries(Object.entries(after).filter(([, v]) => v !== null).map(([k, v]) => [KEYS[k], String(v)])) } : x.metadata ?? {});
	const reached = [id];
	for (let n = 0; n < reached.length; n++) reached.push(...(ix.kids.get(reached[n]) ?? []));
	for (const ref of reached) {
		if (ix.byId.get(ref)?.status === "closed" || kept(ref)) continue;
		const r = resolvePlan(defaults, chainOf(ix, ref, meta), kept);
		if ("problem" in r) return { problem: ref === id ? r.problem : `${ref} (${ix.byId.get(ref)?.title ?? ref}) couldn't be planned then: ${r.problem}` };
	}
	const save = JSON.stringify(after);
	// a choice kata holds that the engine doesn't take would make a decision no reader plans from
	if (!saveDecision(save)) return { problem: `${id}'s publication choices ${save} aren't all values the engine takes: change the ones that aren't` };
	return { writes, save };
}
