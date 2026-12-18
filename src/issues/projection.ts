// The stored work.verification manifest as `roundhouse issue <id> findings --json` and the inspector's checklists read
// it: current only while a rebuild from live kata is the same bytes (verification.ts's manifestProblems), else stale with
// why; the archived ones are the earlier passes. Persisted data only: what isn't known reads null, never empty.
import { isObj, metaOf } from "./kind.ts";
import type { KataShow } from "./status.ts";
import { ARCHIVE_KEY, MANIFEST_KEY, manifestProblems, parseManifest } from "./verification.ts";
import type { Manifest } from "./verification.ts";

export interface VerificationView { state: "none" | "current" | "stale" | "unreadable"; manifest: Manifest | null; problems: string[]; archived: Manifest[] }

export function verificationOf(shown: KataShow): VerificationView {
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
