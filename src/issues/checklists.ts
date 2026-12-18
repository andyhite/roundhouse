// The Project inspector's Criteria: each acceptance child's findings
// and the recorded pass, cut to a section the Luau only draws (Tern caps a UI entry's source, so the wording is here).
// `roundhouse issue <id> --json` carries it as `checklists`.
// - sections, each { key, title, count, note, rows }, a row { id, title, state, label, detail: [{ head, facts: [label,
//   value] }] } opening in place:
//   - criteria: each Criterion (retired and malformed ones too, said so), its state from its latest finding round, every
//     round newest first (finding, commit, evaluator, evidence, stale once its owner's digest moved). With no finding the
//     loop's log says it (criteriaOf's Needs work / Not yet reviewed, or Passed once closed).
//     count: passed/active; note: the recorded pass, current or stale.
//   Only when the Issue has acceptance children; a body-only Issue has no section.
// - counts: the active Criteria passed, failed (or needing work) and still open.
import { closureOf } from "./status.ts";
import type { KataShow } from "./status.ts";
import { criteriaView } from "./criteria.ts";
import { findingsView } from "./findings.ts";
import { verificationOf } from "./projection.ts";

// icon: a glyph, or "ring" for the open circle Ready draws; tone: muted, accent, success or warning
export interface CheckRow { id: string; title: string; state: string; label: string; icon?: string; tone?: string; detail: { head: string | null; facts: [string, string][] }[] }
export interface CheckSection { key: string; title: string; count: string; note: string | null; rows: CheckRow[] }
export interface Checklists {
	counts: { criteria: { total: number; passed: number; failed: number; open: number } };
	sections: CheckSection[];
}
const REASON = 500; // the longest finding reason handed over
// each state's symbol and tone, as the inspector draws a row's
const LOOK: Record<string, [string, string]> = { passed: ["check", "success"], failed: ["warn", "warning"], "needs-work": ["wrench", "warning"],
	stale: ["clock", "muted"], retired: ["minus", "muted"], malformed: ["slash-circle", "warning"], unreadable: ["slash-circle", "warning"] };
const facts = (list: [string, string | null | undefined][]): [string, string][] => list.flatMap(([k, x]) => (x ? [[k, x] as [string, string]] : []));

// shown: the Issue's show; legacy: criteriaOf's states by id (what the loop's log says, for a Criterion with no finding).
export function checklistsOf(shown: KataShow, legacy: { id?: string; state: string }[]): Checklists {
	const requirements = criteriaView(shown);
	if (!requirements.criteria.length) return { counts: { criteria: { total: 0, passed: 0, failed: 0, open: 0 } }, sections: [] };
	const findings = findingsView(shown, requirements), verification = verificationOf(shown);
	const owners = new Map(findings.owners.filter((o) => o.kind === "criterion").map((o) => [o.id, o]));
	const counts = { total: 0, passed: 0, failed: 0, open: 0 };
	const rows = requirements.criteria.map((c): CheckRow => {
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
		return { id, title: c.title, state, label, detail: detail.length ? detail : [{ head: "No finding recorded yet.", facts: [] }] };
	});
	const m = verification.manifest, vs = verification.state;
	const note = vs === "current" && m ? `Pass recorded for ${m.candidate.slice(0, 12)} in round ${m.round}` : vs === "stale" ? `The recorded pass is stale: ${verification.problems[0] ?? "it no longer matches"}`
		: vs === "unreadable" ? "The recorded verification can't be read" : null;
	return {
		counts: { criteria: counts },
		sections: [{ key: "criteria", title: "Criteria", count: `${counts.passed}/${counts.total}`, note,
			rows: rows.map((r) => ({ ...r, icon: LOOK[r.state]?.[0] ?? "ring", tone: LOOK[r.state]?.[1] ?? "muted" })) }],
	};
}
