// The tower answers (towerView, src/tower-view.js) the views cases draw: what `roundhouse tower --watch` prints for each scene.
// The inputs are the repos' reads (status, waiting, feed); every answer is computed, never written by hand.
import { towerView } from "../../src/tower-view.js";
import { patchDigest, previewPatch } from "../../src/patch.js";

const NOW = 1_800_000_000_000;
const iso = (agoMs) => new Date(NOW - agoMs).toISOString();
const MIN = 60_000;

const status = (over = {}) => ({ running: true, slots: 2, main: { status: "ok" }, pending: [], recent: [], active: [], ...over });
const stopped = () => status({ running: false, slots: null });
const view = (repos, seen = null, agents = {}, asked = {}) => towerView(repos, NOW, agents, asked, null, seen);
const json = (v) => JSON.stringify(v);

// ── Modes: three listed projects, two running one session each (an alert, a blocked run, a queue, a finished one, a feed entry)
const done = (id) => ({ runId: `${id}d`, id, title: `${id} finished`, role: "generator", start: NOW - 40 * MIN, end: iso(30 * MIN), exit: 0, status: "open", work: "review", landed: false, notes: [], omp: null });
const queued = (id) => ({ ready: [{ role: "generator", id: `${id}3`, title: `${id} queued work`, priority: 2, held: null }], notReady: [{ id: `${id}4`, title: `${id} later work`, priority: 3, why: "waits for intake" }] });
const modeRepo = (name, id, alert, extra = {}) => ({
	dir: `/r/${name}`, name, listed: true, last: null, error: null, waiting: [],
	feed: [{ time: iso(MIN), level: "info", issue: `${id}1`, text: `${id} feed entry` }],
	status: status({
		active: [{ runId: `${id}1`, id: `${id}1`, role: "generator", title: `${id}1 session`, state: "running", start: NOW - 5 * MIN, tab: id === "xa" ? "11" : "12", alert }],
		recent: [done(`${id}2`)], queue: queued(id), ...extra,
	}),
});
const modes = [
	modeRepo("pma", "xa", "approval", { pending: [{ runId: "xa5", id: "xa5", role: "generator", title: "xa5 stuck session", state: "blocked", reason: "claim intent left by a crashed loop", start: NOW - 3 * MIN }] }),
	modeRepo("pmb", "xb", "stuck"),
	{ dir: "/r/pmc", name: "pmc", listed: true, last: null, error: null, waiting: [], feed: [], status: stopped() },
];

// ── Two checkouts named app, each running a session
const sameName = ["work", "side"].map((p) => ({
	dir: `/r/${p}/app`, name: "app", listed: true, last: null, error: null, waiting: [], feed: [],
	status: status({ slots: 1, active: [{ runId: p[0] + "1", id: p[0] + "1", role: "generator", title: `${p[0]}1 work`, state: "running", start: NOW - 5 * MIN, tab: p === "work" ? "21" : "22" }] }),
}));

// ── Set up: a listed checkout with no .roundhouse.json, its check suggested
const unsetRepo = { dir: "/r/keys3", name: "keys3", listed: true, last: null, error: null, waiting: [], feed: [], status: null, setup: { check: "scripts/check" } };

// ── Notices: a loop with no feed, then one whose feed gained two alerts in one poll
const toasty = (entries) => ({ dir: "/r/toasty", name: "toasty", listed: true, last: null, error: null, waiting: [], feed: entries, status: status({ slots: 1 }) });
const t0 = view([toasty([])]);
const alert = (agoMs, text) => ({ time: iso(agoMs), level: "alert", issue: null, text });

// kvt: a listed, stopped project that Add project puts in the list
const kvt = { dir: "/r/kvt", name: "kvt", listed: true, last: null, error: null, waiting: [], feed: [], status: stopped() };
// ── A kv the plugin didn't write: alarm runs a loop whose feed raises a notice, kvs is set up and stopped
const alarm = (entries) => ({ dir: "/r/alarm", name: "alarm", listed: true, last: null, error: null, waiting: [], feed: entries, status: status({ slots: 1 }) });
const kvs = { dir: "/r/kvs", name: "kvs", listed: true, last: null, error: null, waiting: [], feed: [], status: stopped() };
const a1 = alert(30_000, "a1 looks stuck"), a2 = alert(10_000, "a2 looks stuck");
const al0 = view([alarm([]), kvs]);
const al1 = view([alarm([a1]), kvs], al0.seen);
const al2 = view([alarm([a1]), kvs], al1.seen);
const al3 = view([alarm([a2, a1]), kvs], al2.seen);

// ── Proposals: three issues with a pending change to AGENTS.md. A proposal is what `roundhouse waiting` lists (src/reply.js):
// its patch bounded, its digest and stats; `limit` is the bound a case wants to hit.
const patch = "diff --git a/AGENTS.md b/AGENTS.md\n--- a/AGENTS.md\n+++ b/AGENTS.md\n@@ -1 +1 @@\n-old line\n+new line\n";
const patchB = patch.replace("+new line", "+another line");
const proposal = (dir, id, text, over = {}, limit) => {
	const v = previewPatch(text, limit);
	return { files: ["AGENTS.md"], diff: v.diff, branch: `roundhouse/${id}`, by: "generator", at: iso(4 * MIN), commit: "0123456789abcdef", digest: v.digest, path: `${dir}/.git/roundhouse/proposals/${id}.json`,
		bytes: v.bytes, lines: v.lines, truncated: v.truncated, stats: v.stats, ...over };
};
const sigmaProposals = (a1Patch) => view([{
	dir: "/r/sigma", name: "sigma", listed: true, last: null, error: null, feed: [], status: status({ slots: 1 }),
	waiting: ["a1", "r1", "f1"].map((id) => ({ id, title: `Change ${id}`, question: null, ask: null, reason: null, proposal: proposal("/r/sigma", id, id === "a1" ? a1Patch : patch) })),
}]);
const proposals = sigmaProposals(patch);

// A patch of every kind of file, one past the preview's cut, and one with no patch text
const added = "diff --git a/.omp/x.md b/.omp/x.md\nnew file mode 100644\n--- /dev/null\n+++ b/.omp/x.md\n@@ -0,0 +1,2 @@\n+a\n+b\n";
const deleted = "diff --git a/.omp/y.md b/.omp/y.md\ndeleted file mode 100644\n--- a/.omp/y.md\n+++ /dev/null\n@@ -1 +0,0 @@\n-gone\n";
const renamed = "diff --git a/.omp/old.md b/.omp/new.md\nsimilarity index 100%\nrename from .omp/old.md\nrename to .omp/new.md\n";
const binary = "diff --git a/.omp/img.png b/.omp/img.png\nindex 1..2 100644\nBinary files a/.omp/img.png and b/.omp/img.png differ\n";
const many = patch + added + deleted + renamed + binary;
const huge = `diff --git a/AGENTS.md b/AGENTS.md\n--- a/AGENTS.md\n+++ b/AGENTS.md\n@@ -1 +1,2000 @@\n same\n${Array.from({ length: 1999 }, (_, i) => `+line ${i}`).join("\n")}\n${added}`;
const patches = view([{
	dir: "/r/sigma", name: "sigma", listed: true, last: null, error: null, feed: [], status: status({ slots: 1 }),
	waiting: [
		{ id: "m1", title: "Change m1", question: null, ask: null, reason: null, proposal: proposal("/r/sigma", "m1", many, { files: ["AGENTS.md", ".omp/x.md", ".omp/y.md", ".omp/new.md", ".omp/img.png"] }) },
		{ id: "o1", title: "Change o1", question: null, ask: null, reason: null, proposal: proposal("/r/sigma", "o1", huge, { files: ["AGENTS.md", ".omp/x.md"] }) },
		{ id: "u1", title: "Change u1", question: null, ask: null, reason: null, proposal: { files: ["AGENTS.md"], diff: "", branch: "roundhouse/u1", by: "generator", at: iso(4 * MIN), commit: null, digest: null, path: "/r/sigma/.git/roundhouse/proposals/u1.json", bytes: 0, lines: 0, truncated: false, stats: [] } },
	],
}]);

// ── Questions: q1 in the fixed shape with roundhouse's escalation after it, p1 free prose
const q = { decision: "Should the new command be called sync or pull?", options: [{ answer: "sync", consequence: "matches the other tools' verb" }, { answer: "pull", consequence: "matches git's verb" }], recommended: "sync", why: "the README already says sync", context: "Both names are free." };
const escalation = "roundhouse: 3 generator sessions in a row left q1 where it was, so it isn't launched again; read their comments, then reply with what to do next and it runs again.";
const questions = view([{
	dir: "/r/kappa", name: "kappa", listed: true, last: null, error: null, feed: [], status: status({ slots: 1 }),
	waiting: [
		{ id: "q1", title: "Name the command", question: { author: "generator", at: iso(6 * MIN), body: `Decision: ${q.decision} …` }, ask: q, reason: { author: "roundhouse", at: iso(2 * MIN), body: escalation } },
		{ id: "p1", title: "Old prose question", question: { author: "evaluator", at: iso(3 * MIN), body: "Keep the old flag?" }, ask: null, reason: null },
	],
}]);

// ── Unblock: two questions in one project, oldest first
const unblock = view([{
	dir: "/r/upsilon", name: "upsilon", listed: true, last: null, error: null, feed: [], status: status({ slots: 1 }),
	waiting: [
		{ id: "h1", title: "Decide h1", question: { author: "evaluator", at: iso(5 * MIN), body: "Which name should the parser use?" }, ask: null, reason: null },
		{ id: "h2", title: "Decide h2", question: { author: "evaluator", at: iso(5 * MIN), body: "Keep the old flag?" }, ask: null, reason: null },
	],
}]);

// ── The inbox: omega with a structured question, a prose one, a proposal, a session asking for approval and a blocked
// run; psi with one question
const inbox = view([{
	dir: "/r/omega", name: "omega", listed: true, last: null, error: null, feed: [],
	status: status({
		active: [{ runId: "o5", id: "o5", role: "generator", title: "Run the migration", state: "running", start: NOW - 8 * MIN, tab: "31", alert: "approval" }],
		pending: [{ runId: "o6", id: "o6", role: "generator", title: "Blocked work", state: "blocked", reason: "claim intent left by a crashed loop", start: NOW - 2 * MIN }],
	}),
	waiting: [
		{ id: "q1", title: "Name the command", question: { author: "generator", at: iso(6 * MIN), body: `Decision: ${q.decision} …` }, ask: q, reason: null },
		{ id: "p1", title: "Old prose question", question: { author: "evaluator", at: iso(3 * MIN), body: "Keep the old flag?" }, ask: null, reason: null },
		{ id: "a1", title: "Change a1", question: null, ask: null, reason: null, proposal: proposal("/r/omega", "a1", patch, { at: iso(11 * MIN) }) },
	],
}, {
	dir: "/r/psi", name: "psi", listed: true, last: null, error: null, feed: [], status: status({ slots: 1 }),
	waiting: [{ id: "h1", title: "Decide h1", question: { author: "evaluator", at: iso(5 * MIN), body: "Which name should the parser use?" }, ask: null, reason: null }],
}]);

// ── Source: sigma syncs a tracker; m1 mirrors PROJ-1 (in its inbox) beside two questions.
// tau has no source. Each answer is sigma's last sync: 2m ago, a second ago (after Sync now), or failing.
const sigma = (source) => ({
	dir: "/r/sigma", name: "sigma", listed: true, last: null, error: null, feed: [],
	status: status({ slots: 1, source, queue: { ready: [], notReady: [{ id: "m1", title: "PROJ-1 Add login", priority: 2, why: "source: needs planning" }] } }),
	waiting: [
		{ id: "m1", title: "PROJ-1 Add login", question: { author: "roundhouse", at: iso(9 * MIN), body: "PROJ-1 was assigned to you: plan it." }, ask: null, reason: null, source: "PROJ-1" },
		{ id: "h1", title: "Decide h1", question: { author: "evaluator", at: iso(5 * MIN), body: "Which name should the parser use?" }, ask: null, reason: null },
		{ id: "h2", title: "Decide h2", question: { author: "evaluator", at: iso(4 * MIN), body: "Keep the old flag?" }, ask: null, reason: null },
	],
});
const tau = { dir: "/r/tau", name: "tau", listed: true, last: null, error: null, waiting: [], feed: [], status: stopped() };
const synced = (agoMs) => ({ at: NOW - agoMs, ok: true, error: null, mirrors: 1, since: null });

export function fixtures() {
	return {
		views_modes: json(view(modes)),
		views_samename: json(view(sameName)),
		views_unset: json(view([unsetRepo])),
		views_toasty_quiet: json(t0),
		views_toasty_alerts: json(view([toasty([alert(20_000, "t1 is blocked: its tab is gone"), alert(10_000, "t2 looks stuck")])], t0.seen)),
		views_alarm_quiet: json(al0),
		views_alarm_a1: json(al1),
		views_alarm_again: json(al2),
		views_alarm_a2: json(al3),
		views_proposals: json(proposals),
		views_proposals_replaced: json(sigmaProposals(patchB)),
		views_patches: json(patches),
		views_digests: json({ a: patchDigest(patch), b: patchDigest(patchB), many: patchDigest(many), huge: patchDigest(huge) }),
		views_questions: json(questions),
		views_inbox: json(inbox),
		views_unblock: json(unblock),
		views_source: json(view([sigma(synced(2 * MIN)), tau])),
		views_source_synced: json(view([sigma(synced(1000)), tau])),
		views_source_failed: json(view([sigma({ at: NOW - MIN, ok: false, error: "the source command exited 1: tracker: 401 unauthorized", mirrors: null, since: NOW - 5 * MIN }), tau])),
		views_alarm_kvt: json(view([alarm([a1]), kvs, kvt], al1.seen)),
	};
}
