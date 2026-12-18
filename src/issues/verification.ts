// An evaluator's verification manifest: the index of the findings
// (src/issues/findings.ts) a pass rests on, stored on the Issue as work.verification and checked again from kata before
// anything publishes or closes. Pure: the handoff (src/issues/handoff.ts), roundhouse merge, the pull follower and the
// loop's closure recovery read it through these functions.
// - In force once the Issue carries verification records (a finding on it or a Criterion, or a manifest): readers before
//   writers, so an Issue nobody recorded findings for keeps the handoff's legacy contract.
// - A pass needs, for every active Criterion (none active: the Issue itself), a latest round that passed, recorded by this
//   evaluator's attempt on the candidate commit, against the Criterion's and the Issue's current digests, with evidence.
//   An Issue-level round on the candidate (the full check) must pass too. Only an evaluator records findings, so a
//   generator's acceptance claim never enters a manifest.
// - The manifest holds no time: rebuilt from the same records it is the same bytes, so a retried handoff writes nothing
//   twice and a stored one is valid only while a rebuild from live kata equals it.
import { criteriaView } from "./criteria.ts";
import { FINDINGS_KEY, findingsView, ledgerIn, LEDGER_KEY } from "./findings.ts";
import type { OwnerFindings, Ref } from "./findings.ts";
import { isObj, metaOf } from "./kind.ts";
import type { KataShow } from "./status.ts";

export const MANIFEST_KEY = "work.verification", ARCHIVE_KEY = "roundhouse.verifications";

export interface ManifestEntry { id: string; short: string; digest: string; round: number; op: string; evidence: Ref[] }
export interface Manifest {
	version: 1; issue: string; issueId: string; candidate: string; requirementsDigest: string; round: number; attempt: string;
	verdict: "pass"; criteria: ManifestEntry[]; issueFinding: ManifestEntry | null;
}

// Whether the Issue carries verification records, so a pass must rest on a manifest.
export function verificationRequired(shown: KataShow): boolean {
	const m = metaOf(shown.issue);
	return m[MANIFEST_KEY] !== undefined || m[LEDGER_KEY] !== undefined || m[FINDINGS_KEY] !== undefined || shown.children.some((c) => metaOf(c)[FINDINGS_KEY] !== undefined);
}

const short = (sha: string) => sha.slice(0, 12);

// The manifest a pass of candidate by attempt rests on, or why there is none (every reason, nothing written).
export function buildManifest(shown: KataShow, { candidate, attempt }: { candidate: string; attempt: string }): { manifest: Manifest } | { problems: string[] } {
	const view = criteriaView(shown), found = findingsView(shown, view), problems: string[] = [];
	const issueUid = shown.issue.uid, issueId = shown.issue.short_id ?? "";
	if (!issueUid) return { problems: [`kata gave no uid for ${issueId}`] };
	const meta = metaOf(shown.issue);
	if (meta[LEDGER_KEY] !== undefined) {
		const ledger = ledgerIn(meta);
		if (!ledger) problems.push(`${LEDGER_KEY} can't be read: a person repairs it before anything passes`);
		else if (ledger.pending) problems.push(`evidence uploads of ${ledger.pending.op} (${ledger.pending.files.join(", ")}) are outstanding: retry that finding to finish them`);
	}
	// the owner's latest round, held to the pass rule; null with its reasons in problems
	const entry = (o: OwnerFindings, what: string, optional = false): ManifestEntry | null => {
		if (!o.uid) { problems.push(`${what} has no Kata identity`); return null; }
		if (o.error) { problems.push(`${what}'s findings can't be read: ${o.error}`); return null; }
		const f = o.rounds.reduce<OwnerFindings["rounds"][number] | null>((a, r) => (!a || r.round > a.round ? r : a), null);
		if (!f || (optional && f.commit !== candidate)) {
			if (!optional) problems.push(`${what} has no finding: record one for ${short(candidate)} before passing`);
			return null;
		}
		const bad: string[] = [];
		if (f.stale) bad.push(`it reviewed an earlier version of ${o.kind === "issue" ? "the issue's requirements" : "the criterion"}`);
		else if (f.requirementsDigest !== view.requirementsDigest) bad.push("it reviewed earlier issue requirements");
		if (f.commit !== candidate) bad.push(`it reviewed ${short(f.commit)}, not the candidate ${short(candidate)}`);
		if (f.attempt !== attempt) bad.push(`attempt ${f.attempt} recorded it, not this evaluator's ${attempt || "(none)"}`);
		if (f.result !== "passed") bad.push(`it failed: ${f.reason}`);
		if (!f.evidence.length) bad.push("it has no evidence");
		if (bad.length) { problems.push(`${what}'s round ${f.round} can't support a pass: ${bad.join("; ")}`); return null; }
		return { id: o.uid, short: o.id, digest: o.digest, round: f.round, op: f.op, evidence: f.evidence };
	};
	const [own, ...rest] = found.owners;
	const active = rest.filter((o) => o.state === "active");
	const criteria = active.flatMap((o) => { const e = entry(o, `criterion ${o.id}`); return e ? [e] : []; });
	// no active Criterion: the Issue's own finding is the proof; with them it is cross-cutting, required only on this candidate
	const issueFinding = own ? entry(own, `issue ${issueId}`, active.length > 0) : null;
	if (problems.length) return { problems };
	const rounds = [...criteria, ...(issueFinding ? [issueFinding] : [])].map((e) => e.round);
	return { manifest: {
		version: 1, issue: issueUid, issueId, candidate, requirementsDigest: view.requirementsDigest, round: Math.max(0, ...rounds), attempt, verdict: "pass",
		criteria: criteria.sort((a, b) => a.id.localeCompare(b.id)), issueFinding,
	} };
}

// The stored manifest (work.verification as kata gives it), or why it can't be read.
export function parseManifest(raw: unknown): Manifest | string {
	if (raw === undefined || raw === null) return `${MANIFEST_KEY} is missing: the evaluator's pass recorded no manifest`;
	let v: unknown = raw;
	if (typeof raw === "string") { try { v = JSON.parse(raw); } catch { return `${MANIFEST_KEY} can't be read`; } }
	if (!isObj(v) || v.version !== 1 || v.verdict !== "pass" || typeof v.candidate !== "string" || typeof v.attempt !== "string" || !Array.isArray(v.criteria) || !v.criteria.every((c) => isObj(c) && typeof c.short === "string" && typeof c.digest === "string")) return `${MANIFEST_KEY} can't be read`;
	return v as unknown as Manifest;
}

// Why the Issue's stored manifest no longer authorizes publishing (empty: it does): rebuilt from live kata it must be the
// same bytes, so a changed Criterion, an added, removed or retired one, changed issue requirements, a newer round or a
// lost finding all show. candidates: the commits it may vouch for (the one published, or the one rebased from); attempt:
// the evaluator run that must still hold it (merge), or none (the claim was released).
export function manifestProblems(shown: KataShow, { candidates, attempt = null }: { candidates: string[]; attempt?: string | null }): string[] {
	const m = parseManifest(metaOf(shown.issue)[MANIFEST_KEY]);
	if (typeof m === "string") return [m];
	if (m.issue !== shown.issue.uid) return [`${MANIFEST_KEY} is for another issue (${m.issueId})`];
	if (!candidates.includes(m.candidate)) return [`the pass verified ${short(m.candidate)}, not ${candidates.map(short).join(" or ")}: a new candidate needs its own review`];
	if (attempt !== null && m.attempt !== attempt) return [`the pass was recorded by attempt ${m.attempt}, but ${attempt} holds the issue now`];
	const now = buildManifest(shown, { candidate: m.candidate, attempt: m.attempt });
	if ("problems" in now) return now.problems;
	const ids = (x: Manifest) => x.criteria.map((c) => `${c.short}@${c.digest}`);
	const added = ids(now.manifest).filter((c) => !ids(m).includes(c)), gone = ids(m).filter((c) => !ids(now.manifest).includes(c));
	if (added.length || gone.length) return [`the active criteria changed since the pass${added.length ? `; now required: ${added.map((c) => c.split("@")[0]).join(", ")}` : ""}${gone.length ? `; no longer as reviewed: ${gone.map((c) => c.split("@")[0]).join(", ")}` : ""}`];
	if (now.manifest.requirementsDigest !== m.requirementsDigest) return ["the issue's requirements changed since the pass"];
	if (JSON.stringify(now.manifest) !== JSON.stringify(m)) return [`the findings changed since the pass (round ${m.round}): ${MANIFEST_KEY} no longer matches them`];
	return [];
}

// The open Criteria a stored pass vouches for once candidates are published (short ids), so their closing never waits on
// a session that published and died; or why the pass no longer holds, and nothing is closed on it.
export type Closable = { ids: string[] } | { problems: string[] };
export function closable(shown: KataShow, candidates: string[]): Closable {
	const problems = manifestProblems(shown, { candidates });
	if (problems.length) return { problems };
	const m = parseManifest(metaOf(shown.issue)[MANIFEST_KEY]), uids = new Set(typeof m === "string" ? [] : m.criteria.map((c) => c.id));
	return { ids: shown.children.flatMap((c) => (c.status !== "closed" && c.uid && uids.has(c.uid) && c.short_id ? [c.short_id] : [])) };
}

// The kata writes that store manifest as the current one: the old one appended to the archive first (never lost on
// replacement), each a compare-and-swap on what was read, so a concurrent change fails the write rather than overwrite
// it. None when it is already stored (a retried handoff).
export function manifestWrites(id: string, meta: Record<string, unknown>, manifest: Manifest): string[][] {
	const raw = meta[MANIFEST_KEY], next = JSON.stringify(manifest);
	if (raw === next) return [];
	const guard = (v: unknown) => (v === undefined ? ["--if-absent"] : ["--if-value", String(v)]);
	const writes: string[][] = [];
	if (raw !== undefined) {
		const archived = meta[ARCHIVE_KEY];
		let list: unknown[] = [];
		try { const a: unknown = typeof archived === "string" ? JSON.parse(archived) : undefined; if (isObj(a) && Array.isArray(a.manifests)) list = a.manifests; } catch { /* rewritten whole below, guarded */ }
		if (JSON.stringify(list.at(-1)) !== String(raw)) {
			let old: unknown = raw;
			try { old = JSON.parse(String(raw)); } catch { /* kept as the text it was */ }
			writes.push(["meta", "set", id, ARCHIVE_KEY, JSON.stringify({ version: 1, manifests: [...list, old] }), ...guard(archived)]);
		}
	}
	writes.push(["meta", "set", id, MANIFEST_KEY, next, ...guard(raw)]);
	return writes;
}
