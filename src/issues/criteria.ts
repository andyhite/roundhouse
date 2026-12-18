// The Criterion contract (docs/agent-plans.md#criteria-read-model-shipped): what an Issue's requirements are, read from kata, and
// the digests that say whether they changed. Criterion records are authoritative; the Issue's own text is the contract only
// while it has no active Criterion. Pure: src/issues/issue.ts does the reads (`roundhouse issue <id> criteria --json`).
// - Identity: kata's project UID and record UID, never a title, a position or a short id.
// - Digests: SHA-256 over a JSON array (a version tag, then title and body as separate fields), of the text with only its
//   line endings and its list checkmarks normalized. Comments, attachments, display order, labels and metadata are not in it.
// - Each acceptance child is active (open, or closed as done: a passed requirement stays one), retired (closed with any
//   other reason kata gave: the explicit retirement, history kept) or malformed (conflicting kind markers: never active).
//   A child closed with no reason kata names stays active: only an explicit reason retires a requirement.
// - A record an earlier handoff named that is no longer a child is departed (moved, missing or unreadable), never retired.
// - Discrepancy: a description's `## Acceptance` checklist that differs from the baseline intake recorded (CHECKLIST_KEY):
//   Markdown is an intake format only, so one written after intake is never merged into the requirements; the workflow
//   holds review and publication on it until a person converts or removes it. No baseline is legacy text: never held.
import { createHash } from "node:crypto";
import { classify, isObj, labelsOf, pick } from "./kind.ts";
import { closureOf } from "./status.ts";
import type { KataIssue, KataShow } from "./status.ts";
import type { LogRecord } from "../loop/records.ts";

export const CRITERIA_VERSION = 1;

// Line endings to \n, and a list item's checkmark ([x] or [X]) to [ ] outside fenced code: whether a box is ticked is no
// requirement (docs/agent-plans.md: a checked box never proves a pass), while code, spacing and punctuation stay as written.
export function canonical(text: string): string {
	let fence: string | null = null;
	return text.replace(/\r\n?/g, "\n").split("\n").map((line) => {
		const f = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
		if (f && (fence === null || (f[0] === fence[0] && f.length >= fence.length))) { fence = fence === null ? f : null; return line; }
		return fence === null ? line.replace(/^(\s*(?:[-*+]|\d+[.)])\s+)\[[xX]\]/, "$1[ ]") : line;
	}).join("\n");
}

const digest = (tag: string, title: string, body: string) =>
	`sha256:${createHash("sha256").update(JSON.stringify([`${tag}/${CRITERIA_VERSION}`, canonical(title), canonical(body)])).digest("hex")}`;
// A Criterion's content; the parent Issue's own requirements (its whole title and body) under a tag of their own.
export const criterionDigest = (title: string, body: string) => digest("roundhouse.criterion", title, body);
export const requirementsDigest = (title: string, body: string) => digest("roundhouse.requirements", title, body);

// The items of a top-level `## Acceptance` checklist in the body (outside fenced code; the section ends at the next heading
// of level one or two), each with its checkmark cleared: with active Criteria beside it the input is mixed, and the records
// stay the contract.
export function checklistItems(body: string): string[] {
	let fence = false, inSection = false;
	const items: string[] = [];
	for (const line of body.replace(/\r\n?/g, "\n").split("\n")) {
		if (/^ {0,3}(`{3,}|~{3,})/.test(line)) { fence = !fence; continue; }
		if (fence) continue;
		const h = /^(#{1,2})\s+(.*?)\s*#*\s*$/.exec(line);
		if (h) { inSection = h[1] === "##" && h[2].toLowerCase() === "acceptance"; continue; }
		if (inSection && /^[-*+] \[[ xX]\] \S/.test(line)) items.push(line.replace(/^([-*+]) \[[xX]\]/, "$1 [ ]").trimEnd());
	}
	return items;
}
export const bodyChecklist = (body: string): number => checklistItems(body).length;

// The baseline: the checklist's digest ("none" without one) as intake admitted the Issue, or as the loop first found a
// legacy admitted one. Ticking a box changes nothing; adding, removing or rewording an item does.
export const CHECKLIST_KEY = "roundhouse.checklist";
export function checklistDigest(body: string): string {
	const items = checklistItems(body);
	return items.length ? `sha256:${createHash("sha256").update(JSON.stringify([`roundhouse.checklist/${CRITERIA_VERSION}`, ...items])).digest("hex")}` : "none";
}
// Why an admitted Issue's description holds a checklist intake never took (null: none, unchanged, or no baseline yet).
export function discrepancyOf(issue: KataIssue): string | null {
	const m = issue.metadata ?? {}, body = issue.body ?? "", base = m[CHECKLIST_KEY], n = bodyChecklist(body), id = issue.short_id ?? "the issue";
	if (!n || m["intake.done"] == null || typeof base !== "string" || base === checklistDigest(body)) return null;
	return `${id}'s description has a ## Acceptance checklist (${n} ${n === 1 ? "item" : "items"}) that intake never imported: Markdown is read only at intake, so it isn't part of the requirements and isn't merged into them. Put the requirements in its acceptance children (edit, add or retire them) and remove the checklist, or convert it explicitly (roundhouse issue ${id} criteria convert, then --apply)`;
}

export type CriterionState = "active" | "retired" | "malformed";
// revision: kata's record revision (what meta set and close --if-match take); contentRevision: kata's count of title and body edits.
export interface Revisions { revision: number | null; contentRevision: number | null }
export interface CriterionView extends Revisions {
	id: string | null; uid: string | null; project: string | null; title: string; body: string;
	status: string | null; state: CriterionState; closed: { reason: string | null } | null; problem: string | null; digest: string;
}
export interface Departed { id: string; state: "moved" | "missing" | "unreadable"; parent: string | null; project: string | null; detail: string | null }
export interface CriteriaView {
	version: number;
	issue: Revisions & { id: string | null; uid: string | null; project: string | null; title: string };
	source: "criteria" | "body"; requirementsDigest: string; mixed: boolean; bodyChecklist: number; discrepancy: string | null;
	criteria: CriterionView[]; active: { uid: string; digest: string }[]; departed: Departed[];
}
// The requirements every reader takes: the active Criteria (retired and malformed ones never), else the Issue's own text.
export const activeCriteria = (v: CriteriaView): CriterionView[] => v.criteria.filter((c) => c.state === "active");

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const revisions = (r: KataIssue): Revisions => { const c = pick(r, "content_revision"); return { revision: r.revision ?? null, contentRevision: typeof c === "number" ? c : null }; };

function criterionOf(c: KataIssue, parent: string | undefined): CriterionView {
	const title = c.title ?? "", body = c.body ?? "", closure = closureOf(c), kind = classify(c, { parent });
	const state: CriterionState = kind.kind === "malformed" ? "malformed" : closure?.delivered === false ? "retired" : "active";
	return { id: c.short_id ?? null, uid: c.uid ?? null, project: str(pick(c, "project_uid")), title, body, ...revisions(c),
		status: c.status ?? null, state, closed: closure ? { reason: closure.reason } : null, problem: kind.problem, digest: criterionDigest(title, body) };
}

// Every record id the issue's handoffs ever named as acceptance: its current work.handoff and the loop's log records (what a
// handoff reported, and the entries an attempt changed). The ones no longer among its children are the departed candidates.
export function namedIds(shown: KataShow, logged: LogRecord[]): string[] {
	const ids = new Set<string>();
	const add = (v: unknown) => { if (Array.isArray(v)) for (const x of v) if (typeof x === "string" && x) ids.add(x); };
	const h = shown.issue.metadata?.["work.handoff"];
	if (isObj(h)) add(h.acceptance);
	for (const r of logged) {
		add(r.handoff?.reported?.acceptance);
		const a = r.handoff?.acceptance, changed = isObj(a) && Array.isArray(a.changed) ? a.changed : [];
		add(changed.map((c: unknown) => (isObj(c) ? c.id : null)));
	}
	const children = new Set(shown.children.map((c) => c.short_id));
	return [...ids].filter((id) => !children.has(id)).sort();
}

// A departed record's own read: its show (moved: kata knows it, under another parent, another project or none), not found
// (missing: deleted or never this project's), or a failed read (unreadable: nothing is known).
export type DepartedRead = { shown: KataShow } | { missing: true } | { error: string };
export function departedOf(id: string, read: DepartedRead): Departed {
	if ("missing" in read) return { id, state: "missing", parent: null, project: null, detail: null };
	if ("error" in read) return { id, state: "unreadable", parent: null, project: null, detail: read.error };
	// kata show names the parent beside the issue ({ short_id, qualified_id }); a list row names it on the issue
	const i = read.shown.issue, p = isObj(read.shown.parent) ? read.shown.parent : i.parent;
	return { id, state: "moved", parent: str(p?.qualified_id) ?? str(p?.short_id), project: str(pick(i, "project_uid")), detail: null };
}

// The typed view of an issue's requirements, from its show (children read) and its departed records.
export function criteriaView(shown: KataShow, departed: Departed[] = []): CriteriaView {
	const i = shown.issue, title = i.title ?? "", body = i.body ?? "";
	// every child labelled acceptance: a Criterion, or a malformed record still carrying the label, shown (never active) for repair
	const criteria = shown.children.filter((c) => labelsOf(c).includes("acceptance")).map((c) => criterionOf(c, i.short_id))
		.sort((a, b) => (a.uid ?? "").localeCompare(b.uid ?? ""));
	const active = criteria.flatMap((c) => (c.state === "active" && c.uid ? [{ uid: c.uid, digest: c.digest }] : []));
	const checklist = bodyChecklist(body);
	return {
		version: CRITERIA_VERSION,
		issue: { id: i.short_id ?? null, uid: i.uid ?? null, project: str(pick(i, "project_uid")), ...revisions(i), title },
		source: active.length ? "criteria" : "body", requirementsDigest: requirementsDigest(title, body),
		mixed: active.length > 0 && checklist > 0, bodyChecklist: checklist, discrepancy: discrepancyOf(i), criteria, active, departed,
	};
}
