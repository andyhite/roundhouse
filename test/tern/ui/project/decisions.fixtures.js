// The tower answers the Project block's Queue and Needs you cases draw (test/tern/ui/project/decisions.cases.luau), each
// real towerView output for /r/kite (a running loop, three slots) and /r/kite-2 (a similar name, its own n601):
//   dec:          kite's queue: vs (urgent) and a1 up next to implement, rn up next to revise; long picked but held back
//                 (it may change y7hp's files); a2 held behind a1 (kata blocked-by) and k9 waiting for intake; y7hp
//                 reviewing for 4m, qjvn fixing for 9m. Its Needs you, oldest first: n601 (a retry limit, 42m), wacz
//                 (restricted edits to AGENTS.md and .roundhouse/config.json, 18m), v91s (a timed-out structured question, 7m).
//                 kite-2: its own n601 waiting on a question
//   dec-asked:    v91s's question asked again, worded otherwise (what a reply was typed against changed)
//   dec-replaced: wacz's proposal replaced by another patch (its digest changed)
//   dec-answered: n601 answered elsewhere: kite's Needs you holds wacz and v91s
//   dec-none:     nothing waits on you in kite
//   dec-stopped:  kite's loop stopped: the same picks, nothing in flight
//   dec-hold:     n601 with the hold roundhouse waiting lists for it (a reply passes it on as --hold)
//   dec-mirror:   n601 a tracker ticket's mirror (source LIN-42): Plan with agent, and v91s the one question left to unblock
import { previewPatch } from "../../../../src/publish/patch.ts";
import { issueTree } from "../../../../src/tower/issues.ts";
import { towerView } from "../../../../src/tower/tower-view.ts";

const NOW = 1_800_000_000_000, MIN = 60_000, DAY = 86_400_000;
const iso = (ago) => new Date(NOW - ago).toISOString();
const ref = (project, id) => ({ short_id: id, project, qualified_id: `${project}#${id}`, status: "open" });
const issue = (project, id, title, meta = {}, extra = {}) => ({ short_id: id, qualified_id: `${project}#${id}`, project, title, status: "open", priority: 2, labels: [],
	created_at: iso(5 * DAY), updated_at: iso(2 * 60 * MIN), child_counts: { open: 0, total: 0 }, metadata: { "intake.done": "done", ...meta }, ...extra });
const held = (reason) => ({ "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human", "work.status_reason": reason });

const PATCH = "diff --git a/AGENTS.md b/AGENTS.md\n--- a/AGENTS.md\n+++ b/AGENTS.md\n@@ -1 +1 @@\n-Check the archive.\n+Verify the signature before uploading the archive.\n"
	+ "diff --git a/.roundhouse/config.json b/.roundhouse/config.json\n--- a/.roundhouse/config.json\n+++ b/.roundhouse/config.json\n@@ -1 +1 @@\n-\"check\": \"bun test\"\n+\"check\": \"bun test && bun run verify-signature\"\n";
const proposal = (text) => {
	const v = previewPatch(text);
	return { files: ["AGENTS.md", ".roundhouse/config.json"], diff: v.diff, branch: "roundhouse/wacz", by: "generator", at: iso(18 * MIN), commit: "0123456789abcdef", digest: v.digest,
		path: "/r/kite/.git/roundhouse/proposals/wacz.json", bytes: v.bytes, lines: v.lines, truncated: v.truncated, stats: v.stats };
};
const ASK = { decision: "Which shortcut should open project search?", options: [{ answer: "Use ⇧⌘F", consequence: "Keeps the system search shortcut free." },
	{ answer: "Use ⌘K", consequence: "Moves the command menu to a different shortcut." }], recommended: "Use ⇧⌘F", why: "Fewer clashes with the system.", context: "Search is new in this release." };

function kite({ running = true, asked = "Which shortcut, ⇧⌘F or ⌘K?", patch = PATCH, answered = false, none = false, hold, mirror = false } = {}) {
	const k = (id, title, meta, extra) => issue("kite", id, title, meta, extra);
	const under = (id) => ({ parent: ref("kite", id) });
	const open = [
		k("w142", "WEB-142 · Account recovery", {}, { priority: 1, child_counts: { open: 2, total: 2 } }),
		k("a1", "Create single-use recovery tokens", { "work.status": "ready" }, under("w142")),
		k("a2", "Build the recovery form", { "work.status": "ready" }, { ...under("w142"), blocked_by: [ref("kite", "a1")] }),
		k("win", "Window restoration", {}, { priority: 1, child_counts: { open: 4, total: 4 } }),
		k("n601", "Restore windows after a crash without reopening the last active window twice", held("retry_limit"), { ...under("win"), priority: 0 }),
		k("y7hp", "Preserve split positions", { "work.status": "reviewing" }, { ...under("win"), owner: "evaluator" }),
		k("qjvn", "Restore the selected tab", { "work.status": "building", "work.status_before": "rejected", "work.status_reason": "verification" }, { ...under("win"), owner: "generator" }),
		k("long", "Retain split ratios across display changes", { "work.status": "ready" }, under("win")),
		k("rel", "Release preparation", {}, { priority: 0, child_counts: { open: 3, total: 3 } }),
		k("vs", "Verify release signatures", { "work.status": "ready" }, { ...under("rel"), priority: 0 }),
		k("rn", "Update release notes", { "work.status": "rejected", "work.status_reason": "review" }, under("rel")),
		k("wacz", "Document the release checks for signed builds", held("approval"), under("rel")),
		k("v91s", "Choose a shortcut for search", held("question")),
		k("k9", "Refresh the troubleshooting guide", {}, { metadata: {} }),
	];
	const queue = { ready: [{ id: "vs", role: "generator" }, { id: "a1", role: "generator" }, { id: "rn", role: "generator" }, { id: "long", role: "generator" }],
		notReady: [{ id: "a2", why: "blocked by a1" }, { id: "k9", why: "waits for intake" }] };
	const run = (runId, id, role, mins, tab) => ({ runId, id, role, title: id, state: "running", start: NOW - mins * MIN, tab });
	const waiting = none ? [] : [
		...(answered ? [] : [{ id: "n601", title: "Restore windows after a crash without reopening the last active window twice", why: "Three reviews flagged the same duplicate window.",
			question: { author: "roundhouse", at: iso(42 * MIN), body: "roundhouse: 3 reviews sent it back, so it isn't launched again." }, reason: null, ask: null, ...(hold ? { hold } : {}),
			...(mirror ? { source: "LIN-42" } : {}) }]),
		{ id: "wacz", title: "Document the release checks for signed builds", why: null, question: null, reason: null, ask: null, proposal: proposal(patch) },
		{ id: "v91s", title: "Choose a shortcut for search", why: "The agent timed out waiting for an answer.", question: { author: "generator", at: iso(7 * MIN), body: asked }, reason: null, ask: ASK },
	];
	return { dir: "/r/kite", dirs: ["/r/kite"], name: "kite", listed: true, last: null, error: null, feed: [], waiting,
		status: running ? { running: true, slots: 3, main: { status: "ok" }, pending: [], recent: [], active: [run("r1", "y7hp", "evaluator", 4, "7"), run("r2", "qjvn", "generator", 9, "8")],
			waits: [{ id: "long", title: "Retain split ratios across display changes", with: "y7hp", withTitle: "Preserve split positions", why: "both change src/layout.js" }] }
			: { running: false, slots: null, main: {}, pending: [], active: [], recent: [] },
		issues: issueTree(open, [], queue, NOW, 3) };
}
const kite2 = { dir: "/r/kite-2", name: "kite-2", listed: true, last: null, error: null, feed: [],
	status: { running: true, slots: 1, main: { status: "ok" }, pending: [], recent: [], active: [] },
	waiting: [{ id: "n601", title: "Kite-2's own n601", why: null, question: { author: "generator", at: iso(3 * MIN), body: "Which parser should kite-2 keep?" }, reason: null, ask: null }],
	issues: issueTree([issue("kite-2", "n601", "Kite-2's own n601", held("question"))], [], { ready: [], notReady: [] }, NOW, 3) };

const answer = (repos) => JSON.stringify(towerView(repos, NOW, { 7: "working", 8: "working" }, {}));

export function fixtures() {
	return {
		dec: answer([kite(), kite2]),
		"dec-asked": answer([kite({ asked: "Which shortcut should open search now: ⇧⌘F, ⌘K or ⌘P?" }), kite2]),
		"dec-replaced": answer([kite({ patch: PATCH.replace("verify-signature", "verify-signatures") }), kite2]),
		"dec-answered": answer([kite({ answered: true }), kite2]),
		"dec-none": answer([kite({ none: true }), kite2]),
		"dec-stopped": answer([kite({ running: false }), kite2]),
		"dec-hold": answer([kite({ hold: "0123456789abcdef" }), kite2]),
		"dec-mirror": answer([kite({ mirror: true }), kite2]),
	};
}
