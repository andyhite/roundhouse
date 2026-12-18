// The shared read of an Issue's plans and verification (docs/agent-plans.md#plan-and-verification-projection-shipped): one
// pure projection over `kata show` and the loop's records, which `roundhouse issue <id> plans --json` prints and the later
// clients (native Tern, OpenTUI) draw. Persisted data only, so it needs no live harness: what isn't known reads null,
// never empty, and a record that can't be read says so where it sits.
// - presence keeps the claim apart from what runs: kata's owner and work.run (who holds the Issue) beside the live
//   sessions the loop's run records show (null: those records weren't read). A claim with no live session is not activity.
// - Each role's plan: its record, whether its writer still leads (owner is the role and the writer is work.run), its
//   Tasks by round (lineage: the generator's one, each review round's own), and its delegates (Tasks a worker started).
// - verification: the stored work.verification manifest, current only while a rebuild from live kata is the same bytes
//   (verification.ts's manifestProblems), else stale with why; the archived ones are the earlier passes.
// - focus: a direct lookup of a Task, Criterion or malformed child answers its parent's projection at that child.
import { criteriaView } from "./criteria.ts";
import type { CriteriaView, CriterionView, Departed } from "./criteria.ts";
import { findingsView } from "./findings.ts";
import type { FindingsView, OwnerFindings } from "./findings.ts";
import { classify, isObj, metaOf } from "./kind.ts";
import type { Kind } from "./kind.ts";
import { plansOf, ROLES } from "./plans.ts";
import type { Plans, Role, TaskState, TaskView } from "./plans.ts";
import type { KataShow } from "./status.ts";
import { ARCHIVE_KEY, MANIFEST_KEY, manifestProblems, parseManifest } from "./verification.ts";
import type { Manifest } from "./verification.ts";
import type { Attempt } from "./issue.ts";

export const PROJECTION_VERSION = 1;

export interface RoundView { lineage: number; current: boolean; counts: Record<TaskState, number>; tasks: TaskView[] }
export interface RolePlan {
	record: Plans["plans"][Role]; lead: boolean; rounds: RoundView[];
	delegates: { task: string; title: string; worker: string; attempt: string | null; state: TaskState; lineage: number }[];
}
export interface VerificationView { state: "none" | "current" | "stale" | "unreadable"; manifest: Manifest | null; problems: string[]; archived: Manifest[] }
export interface Focus { id: string; kind: Kind; task: TaskView | null; criterion: CriterionView | null; findings: OwnerFindings | null }
export interface PlansView {
	version: number;
	issue: { id: string; uid: string | null; title: string; kind: Kind; state: string; status: string | null; revision: number | null; contentRevision: number | null };
	presence: { owner: string | null; run: string | null; live: { run: string | null; role: string | null; since: string | null }[] | null };
	focus: Focus | null;
	requirements: CriteriaView; verification: VerificationView; findings: FindingsView;
	plans: Record<Role, RolePlan>; problems: Plans["problems"];
	history: Attempt[] | null;
}

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const STATES: readonly TaskState[] = ["pending", "active", "completed", "retired"];

function verificationOf(shown: KataShow): VerificationView {
	const meta = metaOf(shown.issue);
	let archived: Manifest[] = [];
	try {
		const a: unknown = JSON.parse(String(meta[ARCHIVE_KEY] ?? "null"));
		if (isObj(a) && Array.isArray(a.manifests)) archived = a.manifests.flatMap((m) => { const p = parseManifest(m); return typeof p === "string" ? [] : [p]; });
	} catch { /* an unreadable archive lists no earlier pass */ }
	if (meta[MANIFEST_KEY] === undefined) return { state: "none", manifest: null, problems: [], archived };
	const m = parseManifest(meta[MANIFEST_KEY]);
	if (typeof m === "string") return { state: "unreadable", manifest: null, problems: [m], archived };
	const problems = manifestProblems(shown, { candidates: [m.candidate] });
	return { state: problems.length ? "stale" : "current", manifest: m, problems, archived };
}

function roleOf(role: Role, p: Plans, owner: string | null, run: string | null): RolePlan {
	const record = p.plans[role], tasks = p.tasks.filter((t) => t.role === role);
	const known = record && record.error === undefined ? record : null;
	const current = known?.lineage ?? Math.max(1, ...tasks.map((t) => t.lineage));
	const lineages = [...new Set([...tasks.map((t) => t.lineage), ...(known ? [known.lineage] : [])])].sort((a, b) => a - b);
	return {
		record, lead: Boolean(known && owner === role && run !== null && known.writer === run),
		rounds: lineages.map((lineage) => {
			const mine = tasks.filter((t) => t.lineage === lineage);
			return { lineage, current: lineage === current, counts: Object.fromEntries(STATES.map((s) => [s, mine.filter((t) => t.state === s).length])) as Record<TaskState, number>, tasks: mine };
		}),
		delegates: tasks.flatMap((t) => (t.worker ? [{ task: t.id, title: t.title, worker: t.worker, attempt: t.attempt, state: t.state, lineage: t.lineage }] : [])),
	};
}

// The projection of the Issue shown. history: attemptsOf's attempts from the loop's records, newest first (null: not
// read); departed: the criteria read's departed records; focus: the child a direct lookup named.
export function plansView(shown: KataShow, { history = null, departed = [], focus = null }: { history?: Attempt[] | null; departed?: Departed[]; focus?: string | null } = {}): PlansView {
	const i = shown.issue, m = metaOf(i), p = plansOf(shown), owner = i.owner ?? null, run = str(m["work.run"]);
	const requirements = criteriaView(shown, departed), findings = findingsView(shown);
	const child = focus ? shown.children.find((c) => c.short_id === focus) : undefined;
	return {
		version: PROJECTION_VERSION,
		issue: { id: i.short_id ?? "", uid: i.uid ?? null, title: i.title ?? "", kind: classify(i, { children: shown.children }).kind, state: i.status === "closed" ? "closed" : "open",
			status: str(m["work.status"]), revision: requirements.issue.revision, contentRevision: requirements.issue.contentRevision },
		presence: { owner, run, live: history ? history.filter((a) => a.running).map((a) => ({ run: a.run, role: a.role, since: a.start })) : null },
		focus: focus ? { id: focus, kind: child ? classify(child, { parent: i.short_id }).kind : "issue", task: p.tasks.find((t) => t.id === focus) ?? null,
			criterion: requirements.criteria.find((c) => c.id === focus) ?? null, findings: findings.owners.find((o) => o.kind === "criterion" && o.id === focus) ?? null } : null,
		requirements, verification: verificationOf(shown), findings,
		plans: Object.fromEntries(ROLES.map((r) => [r, roleOf(r, p, owner, run)])) as Record<Role, RolePlan>,
		problems: p.problems, history,
	};
}
