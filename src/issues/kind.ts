// The one classification of a kata record, the rule every reader that dispatches, admits, counts or traverses work applies
// (docs/agent-plans.md#one-classification-rule-before-any-task-writes). It reads only the record's own markers, as kata
// created them; kata protects none of them afterwards (docs/agent-plans-capabilities.md K8), so a partial or conflicting
// marker is never re-guessed: it is malformed, visible for repair and never dispatched.
// - criterion: labelled acceptance (an Issue's requirement, its evaluator checks it).
// - task: labelled task AND roundhouse.kind task, roundhouse.role generator or evaluator, roundhouse.version 1, and a parent
//   (a step of its Issue's plan, never dispatched).
// - issue: anything else, source mirrors included (their source label keeps them unbuilt, as before); epic: an issue
//   with an issue among its children, known only when the caller passes them.
// It imports nothing, so src/issues/status.ts can build on it.

export type Kind = "epic" | "issue" | "criterion" | "task" | "malformed";
export interface Classified { kind: Kind; problem: string | null }

export const TASK_LABEL = "task";
export const KIND_KEY = "roundhouse.kind";
export const ROLE_KEY = "roundhouse.role";
export const VERSION_KEY = "roundhouse.version";
// The labels that say what a record is: a managed session may not add or remove them (src/integrations/session-guard.ts).
export const RESERVED_LABELS = [TASK_LABEL, "acceptance", "source"];

export const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
// A row is whatever the loop holds of an issue: a list row, a show (its issue under .issue), a normalized one; read loosely, as unknown.
const rowIssue = (row: unknown): Record<string, unknown> => (isObj(row) ? (isObj(row.issue) ? row.issue : row) : {});
// the row's own field, else its issue's
export const pick = (row: unknown, key: string): unknown => (isObj(row) ? row[key] : undefined) ?? rowIssue(row)[key];
export const metaOf = (row: unknown): Record<string, unknown> => { const m = pick(row, "metadata"); return isObj(m) ? m : {}; };
export const labelsOf = (row: unknown): string[] => {
	const labels = pick(row, "labels");
	return Array.isArray(labels) ? labels.flatMap((l: unknown) => { const v = isObj(l) && l.label != null ? l.label : l; return typeof v === "string" ? [v] : []; }) : [];
};
// kata's list rows and a show name the parent ({ short_id }); a show's children carry none, so their caller passes it.
const parentOf = (row: unknown): string | null => {
	const p = pick(row, "parent");
	return typeof p === "string" && p ? p : isObj(p) && typeof p.short_id === "string" && p.short_id ? p.short_id : null;
};

const bad = (problem: string): Classified => ({ kind: "malformed", problem });

// row: a kata record (list row, show, or a show's child with parent its parent's id). children: its own children (a
// show's), to tell an epic from an issue; without them an issue reads as issue.
export function classify(row: unknown, { parent, children }: { parent?: string; children?: unknown[] } = {}): Classified {
	const labels = labelsOf(row), meta = metaOf(row), has = (l: string) => labels.includes(l);
	const kind = meta[KIND_KEY], marked = has(TASK_LABEL) || [KIND_KEY, ROLE_KEY, VERSION_KEY].some((k) => meta[k] !== undefined);
	if (marked) {
		if (!has(TASK_LABEL)) return bad(`its ${KIND_KEY}, ${ROLE_KEY} or ${VERSION_KEY} metadata has no task label beside it`);
		if (kind !== "task") return bad(kind === undefined ? `labelled task with no ${KIND_KEY} task metadata` : `labelled task but ${KIND_KEY} is ${JSON.stringify(kind)}`);
		if (has("acceptance")) return bad("labelled both task and acceptance");
		if (has("source")) return bad("labelled both task and source");
		const role = meta[ROLE_KEY], version = meta[VERSION_KEY];
		if (role !== "generator" && role !== "evaluator") return bad(`a task whose ${ROLE_KEY} is ${role === undefined ? "missing" : JSON.stringify(role)}`);
		if (version !== "1" && version !== 1) return bad(`a task whose ${VERSION_KEY} is ${version === undefined ? "missing" : JSON.stringify(version)}`);
		if (!parentOf(row) && !parent) return bad("a task with no parent");
		return { kind: "task", problem: null };
	}
	if (has("acceptance")) return has("source") ? bad("labelled both acceptance and source") : { kind: "criterion", problem: null };
	const id = pick(row, "short_id"), under = typeof id === "string" ? id : undefined;
	const epic = (children ?? []).some((c) => classify(c, { parent: under }).kind === "issue");
	return { kind: epic ? "epic" : "issue", problem: null };
}

// An Issue or an Epic: a deliverable, the only kind the loop admits, claims, counts or runs.
export const isDeliverable = (row: unknown, opts?: { parent?: string }): boolean => { const k = classify(row, opts).kind; return k === "issue" || k === "epic"; };

// A Criterion: the only child a handoff's acceptance ids may name and the acceptance counters count. A Task never is one,
// nor is a record labelled acceptance beside a conflicting marker (malformed).
export const isCriterion = (row: unknown): boolean => classify(row).kind === "criterion";

// A blocker as the dependent's reasons name it: an issue or epic (or a blocker never read: row undefined) by its id. Any
// other kind is an edge no deliverable should wait on, kept (kata holds the dependent back all the same) and reported so
// a person removes it.
export function edgeName(id: string, row: unknown): string {
	const k = row === undefined ? "issue" : classify(row).kind;
	return k === "issue" || k === "epic" ? id : `${id} (${k === "malformed" ? "a malformed record" : `a ${k}`}: an issue waits only on issues, so remove that link)`;
}

// Why a record that is no deliverable is never dispatched, for --queue, --dry-run and a refused Run; null for a deliverable.
export function kindWhy(row: unknown, opts?: { parent?: string }): string | null {
	const c = classify(row, opts);
	if (c.kind === "malformed") return `malformed: ${c.problem ?? "conflicting kind markers"}; repair its labels or metadata`;
	if (c.kind === "task") return "task: a step of its parent's plan, never dispatched on its own";
	if (c.kind === "criterion") return "acceptance criterion: its parent's evaluator checks it";
	return null;
}
