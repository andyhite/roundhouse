// The Project inspector's Criteria and Tasks (docs/agent-plans.md#native-tern-checklists-shipped): P11's projection
// (projection.ts's plansView) cut to sections the Luau only draws (Tern caps a UI entry's source, so the wording is here).
// `roundhouse issue <id> --json` carries it as `checklists`; the CLI's `plans --json` stays the whole projection.
// - sections, each { key, title, count, note, rows }, a row { id, title, state, label, detail: [{ head, facts: [label,
//   value] }] } opening in place:
//   - criteria: each Criterion (retired and malformed ones too, said so), its state from its latest finding round, every
//     round newest first (finding, commit, evaluator, evidence, stale once its owner's digest moved), then the Tasks that
//     cover it. With no finding the loop's log says it (criteriaOf's Needs work / Not yet reviewed, or Passed once closed).
//     count: passed/active; note: the recorded pass, current or stale.
//   - plan-generator, plan-evaluator: each role's Tasks, current round first (an earlier review round's say which), with
//     phase, round, the Criteria covered, delegate and attempt. count: done/not retired. Only when it has Tasks or an
//     unreadable plan record (the note says so).
//   - problems: children whose Task markers don't hold together, to repair.
// - counts: the active Criteria passed, failed (or needing work) and still open; each role's Tasks by state.
import { closureOf } from "./status.ts";
import type { PlansView, RolePlan } from "./projection.ts";
import type { Role, TaskState } from "./plans.ts";

// icon: a glyph, or "ring" for the open circle Ready draws; tone: muted, accent, success or warning
export interface CheckRow { id: string; title: string; state: string; label: string; icon?: string; tone?: string; detail: { head: string | null; facts: [string, string][] }[] }
export interface CheckSection { key: string; title: string; count: string; note: string | null; rows: CheckRow[] }
export interface Checklists {
	counts: { criteria: { total: number; passed: number; failed: number; open: number } } & Record<Role, Record<TaskState | "total", number>>;
	sections: CheckSection[];
}
const REASON = 500; // the longest finding reason handed over
const TASK_LABELS: Record<TaskState, string> = { pending: "Not started", active: "In progress", completed: "Done", retired: "Retired" };
// each state's symbol and tone, as the inspector draws a row's (Criteria and Tasks alike)
const LOOK: Record<string, [string, string]> = { passed: ["check", "success"], completed: ["check", "success"], failed: ["warn", "warning"], "needs-work": ["wrench", "warning"],
	active: ["activity", "accent"], stale: ["clock", "muted"], retired: ["minus", "muted"], malformed: ["slash-circle", "warning"], unreadable: ["slash-circle", "warning"] };
const facts = (list: [string, string | null | undefined][]): [string, string][] => list.flatMap(([k, x]) => (x ? [[k, x] as [string, string]] : []));

function plan(role: Role, p: RolePlan): { counts: Record<TaskState | "total", number>; section: CheckSection | null } {
	const counts = { pending: 0, active: 0, completed: 0, retired: 0, total: 0 }, evaluator = role === "evaluator";
	const rows = p.rounds.toSorted((a, b) => Number(b.current) - Number(a.current) || b.lineage - a.lineage).flatMap((r) => {
		const round = evaluator ? `Review round ${r.lineage}` : p.rounds.length > 1 ? `Plan ${r.lineage}` : "Plan";
		return r.tasks.map((t): CheckRow => {
			counts[t.state]++;
			counts.total++;
			const label = t.state === "retired" ? closureOf({ status: "closed", closed_reason: t.closedReason })?.label ?? "Retired"
				: t.state === "active" && t.worker ? `Delegated to ${t.worker}` : TASK_LABELS[t.state];
			return { id: t.id, title: t.title, state: t.state, label: r.current ? label : `${label} · ${round}`, detail: [{ head: null, facts: facts([["Phase", t.phase], ["Round", round],
				["Covers", t.criteria.map((c) => c.id ?? c.uid).join(", ")], ["Delegate", t.worker], ["Attempt", t.attempt], ["Task", t.id]]) }] };
		});
	});
	const error = p.record && "error" in p.record && typeof p.record.error === "string" ? p.record.error : null;
	return { counts, section: rows.length || error ? { key: `plan-${role}`, title: evaluator ? "Evaluator tasks" : "Generator tasks", count: `${counts.completed}/${counts.total - counts.retired}`,
		note: error && `Its plan record can't be read: ${error}`, rows } : null };
}

// v: plansView of the Issue; legacy: criteriaOf's states by id (what the loop's log says, for a Criterion with no finding).
export function checklistsOf(v: PlansView, legacy: { id?: string; state: string }[]): Checklists {
	const owners = new Map(v.findings.owners.filter((o) => o.kind === "criterion").map((o) => [o.id, o]));
	const covers = new Map<string, string[]>();
	for (const r of ["generator", "evaluator"] as const) for (const round of v.plans[r].rounds) for (const t of round.tasks) for (const c of t.criteria) if (c.id) covers.set(c.id, [...covers.get(c.id) ?? [], t.id]);
	const counts = { total: 0, passed: 0, failed: 0, open: 0 };
	const rows = v.requirements.criteria.map((c): CheckRow => {
		const id = c.id ?? "", o = owners.get(id), rounds = (o?.rounds ?? []).toReversed(), last = rounds[0], old = legacy.find((l) => l.id === id)?.state;
		const [state, label] = c.state === "malformed" ? ["malformed", c.problem ?? "Malformed"]
			: c.state === "retired" ? ["retired", `Retired: ${closureOf({ status: "closed", closed_reason: c.closed?.reason })?.label ?? "Closed"}`]
			: o?.error ? ["unreadable", "Its findings can't be read"]
			: last?.stale ? ["stale", `Round ${last.round} result is stale: the criterion changed since`]
			: last ? [last.result, `${last.result === "passed" ? "Passed" : "Failed"} in round ${last.round}`]
			: old === "passed" ? ["passed", "Passed"] : old === "needs-work" ? ["needs-work", "Needs work"] : ["not-reviewed", "Not yet reviewed"];
		if (c.state === "active") {
			counts.total++;
			if (state === "passed") counts.passed++;
			else if (state === "failed" || state === "needs-work") counts.failed++;
			else counts.open++;
		}
		const detail = rounds.map((f) => ({ head: `Round ${f.round} · ${f.result === "passed" ? "Passed" : "Failed"}${f.stale ? " · stale" : ""}`, facts: facts([["Finding", f.reason.slice(0, REASON)],
			["Commit", f.commit.slice(0, 12)], ["Evaluator", f.attempt], ["Evidence", f.evidence.map((r) => (r.kind === "command" ? `${r.command} (exit ${r.exit})` : r.name)).join("\n")], ["Recorded", f.at.slice(0, 16).replace("T", " ")]]) }));
		return { id, title: c.title, state, label, detail: [...(detail.length ? detail : [{ head: "No finding recorded yet.", facts: [] }]), { head: null, facts: facts([["Tasks", covers.get(id)?.join(", ")]]) }] };
	});
	const m = v.verification.manifest, vs = v.verification.state;
	const note = vs === "current" && m ? `Pass recorded for ${m.candidate.slice(0, 12)} in round ${m.round}` : vs === "stale" ? `The recorded pass is stale: ${v.verification.problems[0] ?? "it no longer matches"}`
		: vs === "unreadable" ? "The recorded verification can't be read" : null;
	const g = plan("generator", v.plans.generator), e = plan("evaluator", v.plans.evaluator);
	return {
		counts: { criteria: counts, generator: g.counts, evaluator: e.counts },
		sections: [...(rows.length ? [{ key: "criteria", title: "Criteria", count: `${counts.passed}/${counts.total}`, note, rows }] : []), ...[g.section, e.section].filter((s) => s !== null),
			...(v.problems.length ? [{ key: "problems", title: "Records to repair", count: String(v.problems.length), note: null, rows: v.problems.map((x) => ({ id: x.id, title: x.id, state: "malformed", label: x.problem, detail: [] })) }] : [])]
			.map((s) => ({ ...s, rows: s.rows.map((r) => ({ ...r, icon: LOOK[r.state]?.[0] ?? "ring", tone: LOOK[r.state]?.[1] ?? "muted" })) })),
	};
}
