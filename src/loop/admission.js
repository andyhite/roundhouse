// Admission: which issues the loop claims next, what holds one back, and what parallel work would collide.
import { issueStatus, sourceWhy, waitsOnYou } from "../issues/status.js";

// The only way a session starts. d: { slots(), occupied(), busy() -> ids, draining(), stopping()?, gate() -> null | {only} | {block},
//   nextIssue({exclude, only}) -> "role id" | "" (read-only: nothing is claimed),
//   clash(role, id), onClash(id, clash), allowed(role, id) -> false | plan (what the record starts with: its model),
//   reserve(role, id, plan) -> record | null (saves a "claiming" record with its token, then claims; null: someone else got it),
//   unreserve(rec) (releases the claim, then drops the record; keeps a blocked record if the release fails),
//   onSkip(id, error), launch(rec) -> true | false | "keep" }
// clash and allowed decide before anything is claimed, so an issue that waits (a clash, a budget, a limit, a failing
// provider) is never claimed, labelled and released again: the claim settles only who gets the issue.
// clash, allowed or reserve throwing skips just that issue for the rest of the pass (onSkip says why); launch throwing
// still rejects the fill.
// false: nothing started. "keep": a blocked record holds the claim. Drain is rechecked after each await; a claim not
// launched is always released through unreserve. stopping (--stop --now asked) ends the pass before any new pick, as
// drain does, but a claim already made still launches: the loop exits once it is recorded.
export function parseNext(out) {
	if (!out) return null;
	const m = /^(generator|evaluator) ([a-z0-9]+)$/.exec(out.trim()); // the id names a worktree dir: never "..", "/" or "-"
	if (!m) throw new Error(`roundhouse next printed "${out}"`);
	return [m[1], m[2]];
}

export function makeFill(d) {
	let running = null, again = false;
	async function pass() {
		const later = new Set(), halt = () => d.draining() || d.stopping?.();
		while (!halt() && d.occupied() < d.slots()) {
			const gate = d.gate?.() ?? null;
			if (gate?.block) return;
			const next = parseNext(await d.nextIssue({ exclude: [...d.busy(), ...later], only: gate?.only ?? "" }));
			if (!next) return;
			const [role, id] = next;
			if (halt()) return; // nothing is claimed yet
			// A throw from this issue's admission (a failed show, a refused label, an unexpected claim output) skips only it
			// for this pass; reserve settles or blocks its own claim.
			let plan;
			try {
				const clash = role === "generator" ? await d.clash(role, id) : null;
				if (halt()) return;
				if (clash) { later.add(id); d.onClash(id, clash); continue; }
				plan = await d.allowed(role, id);
			} catch (e) { later.add(id); d.onSkip(id, e); continue; }
			if (!plan) { later.add(id); continue; }
			if (halt()) return;
			// The run's token is on disk before the claim; reserve removes it unless the claim holds.
			let rec;
			try { rec = await d.reserve(role, id, plan); } catch (e) { later.add(id); d.onSkip(id, e); continue; }
			if (!rec) { later.add(id); continue; } // someone else got it
			let outcome = false;
			try {
				if (d.draining()) return;
				outcome = await d.launch(rec);
				if (outcome === false) return;
			} finally {
				if (outcome === false) await d.unreserve(rec);
			}
		}
	}
	return function fill() {
		if (running) { again = true; return running; }
		running = (async () => {
			try { do { again = false; await pass(); } while (again); } finally { running = null; }
		})();
		return running;
	};
}

// roundhouse --dry-run: why an open issue (a kata list entry) wouldn't launch now, first reason wins.
// c: { open: list entries (to name blockers), ready: Set of ids kata ready lists, gate, limit(role, id) -> why | null, paused, slots, inUse,
//   merging?: Map id -> what its pull request is (the loop follows it: no slot, no session), children?: Map of a source issue's id -> its children }
// A not-ready issue with no open blocker and no someday flag says "blocked", the word roundhouse next --queue uses (src/loop/next.js).
export function skipReason(issue, c) {
	const id = issue.short_id, has = (l) => (issue.labels ?? []).includes(l), s = issueStatus(issue), claim = s === "building" || s === "reviewing";
	if (issue.owner) return `owned by ${issue.owner}${claim ? ` (${s})` : ""}`;
	if (claim) return `${s} with no owner`;
	if (s === "blocked") return "blocked: waiting on you";
	if (waitsOnYou(issue) && !has("source")) return "waiting on you";
	if (has("source")) return sourceWhy(c.children?.get(id));
	if (s === "approved") return `approved: ${c.merging?.get(id) ?? "its pull request has no submitted record"}; the loop follows it each round, in no slot`;
	if (has("acceptance")) return "acceptance criterion: its parent's evaluator checks it";
	if (s === "triage") return "waiting for intake";
	if (!c.ready.has(id)) {
		const by = c.open.filter((o) => o.blocks?.some((b) => b.short_id === id)).map((o) => o.short_id);
		return `not ready: ${by.length ? `blocked by ${by.join(", ")}` : issue.metadata?.someday ? "someday" : "blocked"}`;
	}
	if (c.gate?.block) return "main fails the check and its repair issue isn't filed yet";
	if (c.gate?.only && c.gate.only !== id) return `main fails the check: only its repair issue ${c.gate.only} is admitted`;
	const why = c.limit(s === "review" ? "evaluator" : "generator", id);
	if (why) return why;
	if (c.paused) return "the running loop is paused (roundhouse --resume resumes it)";
	return `no free slot (${c.slots} slot${c.slots === 1 ? "" : "s"}, ${c.inUse} in use)`;
}

// Deterministic: linked or shared files; then the model's score when it answered; without it, no
// file evidence on either side, or the same top-level area, waits.
export function clashReason({ linked, mineFiles, theirFiles, score = null, threshold = 0.4 }) {
	if (linked) return "linked in kata";
	const both = mineFiles.filter((f) => theirFiles.includes(f));
	if (both.length) return `both change ${both.slice(0, 3).join(", ")}${both.length > 3 ? "…" : ""}`;
	if (score != null) return score >= threshold ? `the model expects overlap (${score.toFixed(2)})` : null;
	if (!mineFiles.length || !theirFiles.length) return "no changed files to compare and the model didn't answer";
	const area = (f) => f.split("/").slice(0, -1).slice(0, 2).join("/") || f; // its directory, at most two levels; a root file is its own area
	const mine = new Set(mineFiles.map(area)), shared = [...new Set(theirFiles.map(area))].filter((a) => mine.has(a));
	return shared.length ? `same area ${shared[0]} and the model didn't answer` : null;
}

// Whose claim is this? roundhouse next --claim stamps work.run with a fresh token. A record may touch an
// issue's claim and lane labels only while the token still matches (a record with no token matches
// only an issue with none), so a replayed finalization never disturbs a newer worker, even the same actor.
export function claimState(shown, role, token) {
	const run = shown.issue.metadata?.["work.run"] ?? null;
	if (run !== (token ?? null)) return "other-run";
	const owner = shown.issue.owner ?? null;
	return owner && owner !== role ? "other-owner" : "ours";
}
