// Verification records as an evaluator's findings and pass leave them (src/issues/findings.ts, src/issues/verification.ts),
// for a test to put in its kata state: passRecords(show, { candidate, attempt }) takes an issue's show (as `kata show --json`
// gives it) and returns the metadata a passing review of candidate by attempt leaves: { issue: meta, children: { id: meta } },
// a passed round with command evidence on each active criterion (none: on the issue itself), then the manifest.
import { activeCriteria, criteriaView } from "../../src/issues/criteria.ts";
import { FINDINGS_KEY } from "../../src/issues/findings.ts";
import { normalizeShow } from "../../src/issues/status.ts";
import { buildManifest, MANIFEST_KEY } from "../../src/issues/verification.ts";

export function passRecords(raw, { candidate, attempt = "eval-1" }) {
	const shown = normalizeShow(raw), view = criteriaView(shown), active = activeCriteria(view);
	const rounds = (kind, uid, id, digest) => JSON.stringify({ version: 1, rounds: [{
		op: `f-${id}`, round: 1, attempt, commit: candidate, result: "passed", reason: "verified", subject: { kind, uid, id, digest, revision: null, contentRevision: null },
		requirementsDigest: view.requirementsDigest, evidence: [{ kind: "command", command: "bun test", exit: 0 }], at: "2026-12-17T00:00:00Z",
	}] });
	const children = Object.fromEntries(active.map((c) => [c.id, { [FINDINGS_KEY]: rounds("criterion", c.uid, c.id, c.digest) }]));
	const issue = active.length ? {} : { [FINDINGS_KEY]: rounds("issue", shown.issue.uid, shown.issue.short_id, view.requirementsDigest) };
	const recorded = { ...shown, issue: { ...shown.issue, metadata: { ...shown.issue.metadata, ...issue } }, children: shown.children.map((c) => ({ ...c, metadata: { ...c.metadata, ...children[c.short_id] } })) };
	const built = buildManifest(recorded, { candidate, attempt });
	if (built.problems) throw new Error(built.problems.join("; "));
	return { issue: { ...issue, [MANIFEST_KEY]: JSON.stringify(built.manifest) }, children };
}
