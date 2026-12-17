// Needs you (src/tower/needs.js): its rows, kinds and counts, the questions' and proposals' targets, and the inbox.
import { expect } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { patchDigest } from "../../../src/publish/patch.js";
import { inertMarkdown } from "../../../src/tower/needs.js";
import { issueTree } from "../../../src/tower/issues.js";
import { towerView } from "../../../src/tower/tower-view.js";
import { NOW, repo, root, test, tower } from "../../support/tower-world.js";

const HELD = { "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human" }; // an issue waiting on you
const goodStatus = (over = {}) => ({ running: true, slots: 1, main: { status: "ok" }, pending: [], active: [], recent: [], ...over });
const needsOf = (v, name) => v.shell.projects.find((p) => p.name === name).needs;
const logged = (runId, id, ago, over = {}) => ({ runId, id, role: "generator", title: `Title ${id}`, start: new Date(NOW - (ago + 10) * 60_000).toISOString(), end: new Date(NOW - ago * 60_000).toISOString(), exit: 0, status: "open", labels: [], landed: false, handoff: { reported: null, commit: "c".repeat(40), acceptance: { closed: 0, total: 0 } }, notes: [], omp: null, ...over });

test("issues waiting on you are Needs you rows with their question, across projects; the title counts them; an unreadable list is an unknown row", async () => {
	const r = root(), now = NOW;
	const a = await repo(r, "alpha"), b = await repo(r, "beta"), broken = await repo(r, "broken");
	for (const x of [a, b, broken]) x.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1 });
	const at = (ms) => new Date(now - ms).toISOString();
	const issue = (id, created, comments, why = null) => ({ short_id: id, title: `Issue ${id}`, status: "open", labels: [], created_at: created, metadata: why ? { ...HELD, "work.attention_msg": why } : { ...HELD }, comments });
	writeFileSync(join(a.dir, "fake-kata.json"), JSON.stringify({ issues: {
		h2: issue("h2", "2026-01-02T00:00:00Z", [{ author: "human", body: "mine", created_at: at(1_000) }], "pick a name"),
		h1: issue("h1", "2026-01-01T00:00:00Z", [{ author: "generator", body: "Which\nname?", created_at: at(7 * 60_000) }, { author: "human", body: "older", created_at: at(9 * 60_000) }]),
		done: { ...issue("done", "2026-01-01T00:00:00Z", []), metadata: {} },
	} }));
	writeFileSync(join(broken.dir, "fake-kata.json"), "{");

	const v = await tower(a.dir, b.dir, broken.dir);
	expect(v.title).toBe("Roundhouse · 0/3 busy · 2 need you");
	expect(needsOf(v, "alpha")).toBe(2); // its Needs you counts the issues waiting on you
	// each question's card: its question and who asked, for the reply field; unblock: its project's questions, for Walk me through all 2
	expect(v.targets[`ask ${a.dir}#h1`]).toMatchObject({ id: "h1", pane: null, question: "Which\nname?", from: "generator · 7m ago", unblock: 2, detail: { meta: "alpha · waiting on you" } });
	expect(v.targets[`ask ${a.dir}#h2`]).toMatchObject({ question: null, from: "", unblock: 2 });
	const unknown = (dir) => v.shellNeeds.rows.filter((row) => row.dir === dir && row.item.kind === "unknown");
	expect(unknown(b.dir)).toEqual([]);
	// a restored block keeps a selection only while its row is in ids: the questions are; the unknown row isn't selectable
	expect(unknown(broken.dir)).toHaveLength(1);
	expect(unknown(broken.dir)[0].item.detail).toContain("Can't list what's waiting on you: ");
	expect(unknown(broken.dir)[0].disabled).toBeTruthy();
});

test("an issue with a pending proposed change is a proposal row in Needs you; its card carries the files and the diff, and an issue that also asks keeps its question", async () => {
	const r = root(), now = NOW;
	const a = await repo(r, "alpha");
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1 });
	const patch = "diff --git a/AGENTS.md b/AGENTS.md\n--- a/AGENTS.md\n+++ b/AGENTS.md\n@@ -1 +1 @@\n-old\n+new\n";
	const proposal = (id, files, at) => a.put(`proposals/${id}.json`, { id, files, patch, branch: `roundhouse/${id}`, by: "generator", at: new Date(now - at).toISOString() });
	proposal("p1", ["AGENTS.md"], 5 * 60_000);
	proposal("h1", [".roundhouse.json", "AGENTS.md"], 2 * 60_000);
	const issue = (id, metadata, comments) => ({ short_id: id, title: `Issue ${id}`, status: "open", labels: [], created_at: "2026-01-01T00:00:00Z", metadata, comments });
	writeFileSync(join(a.dir, "fake-kata.json"), JSON.stringify({ issues: {
		p1: issue("p1", [], []),
		h1: issue("h1", HELD, [{ author: "generator", body: "Which name?", created_at: new Date(now - 7 * 60_000).toISOString() }]),
	} }));

	const v = await tower(a.dir);
	expect(v.targets[`ask ${a.dir}#p1`]).toMatchObject({ id: "p1", question: null, proposal: { files: ["AGENTS.md"], branch: "roundhouse/p1", by: "generator", when: "5m", digest: patchDigest(patch), notice: null, full: false,
		parts: [{ path: "AGENTS.md", label: "modified", adds: 1, dels: 1, text: patch, note: null }] } });
	expect(v.targets[`ask ${a.dir}#p1`]).not.toHaveProperty("unblock"); // a proposal alone is approved, not replied to: no agent for it
	expect(v.targets[`ask ${a.dir}#h1`].unblock).toBe(1);
	expect(v.targets[`ask ${a.dir}#p1`].detail.facts).toContainEqual(["Proposes", [{ t: "AGENTS.md", s: "mono" }]]);
	// an issue that also asks keeps its question beside the proposal
	expect(v.targets[`ask ${a.dir}#h1`]).toMatchObject({ question: "Which name?", proposal: { files: [".roundhouse.json", "AGENTS.md"], parts: [{ path: "AGENTS.md", text: patch }] } });
	// the inbox's answer controls on each target: a proposal alone is decided (Approve primary, ⌘↵; Reject needs a reason),
	// one that also asks is replied to (Reply primary, Approve without a key)
	const reject = { key: "reject", act: "reject", label: "Reject", variant: "danger", primary: false, keys: null, needs: "Type the reason first" };
	const reply = { key: "reply", act: "send", label: "Reply", variant: "default", primary: true, keys: ["cmd", "enter"], needs: "Type a reply first" };
	expect(v.targets[`ask ${a.dir}#p1`].inbox).toEqual({ buttons: [reject, { key: "approve", act: "approve", label: "Approve", variant: "default", primary: true, keys: ["cmd", "enter"], needs: null }],
		placeholder: "Reason for rejecting p1's proposal", empty: null, keys: "proposal" });
	expect(v.targets[`ask ${a.dir}#h1`].inbox).toEqual({ buttons: [reject, { key: "approve", act: "approve", label: "Approve", variant: "default", primary: false, keys: null, needs: null }, reply],
		placeholder: "Reply to h1", empty: null, keys: "field" });
	// a held issue that asked nothing: Reply alone, and the line saying nothing was asked; one that asks: Reply under its question
	writeFileSync(join(a.dir, "fake-kata.json"), JSON.stringify({ issues: { q2: issue("q2", HELD, []),
		q3: issue("q3", HELD, [{ author: "generator", body: "Ship it?", created_at: new Date(now - 60_000).toISOString() }]) } }));
	rmSync(join(a.dir, ".git/roundhouse/proposals"), { recursive: true });
	const held = await tower(a.dir);
	expect(held.targets[`ask ${a.dir}#q2`]).not.toHaveProperty("proposal");
	expect(held.targets[`ask ${a.dir}#q2`].inbox).toEqual({ buttons: [reply], placeholder: "Reply to q2", empty: "No question asked", keys: "field" });
	expect(held.targets[`ask ${a.dir}#q3`].inbox).toEqual({ buttons: [reply], placeholder: "Reply to q3", empty: null, keys: "field" });
});

test("a question's row id carries the ask prefix, so a project whose path holds a # gets reply only on its questions", async () => {
	const r = root(), c = await repo(r, "c#-app");
	c.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1 });
	c.put("loop.lock/board.json", { draining: false, idle: { slots: 1, reason: "nothing ready" }, waits: [], checking: null, waitingOnYou: [], alerts: {} });
	writeFileSync(join(c.dir, "fake-kata.json"), JSON.stringify({ issues: { q1: { short_id: "q1", title: "Name it", status: "open", labels: [], created_at: "2026-01-01T00:00:00Z", metadata: HELD, comments: [] } } }));
	const v = await tower(c.dir);
	expect(c.dir).toContain("#");
	const ids = Object.keys(v.ids);
	expect(ids.filter((id) => id.startsWith("ask "))).toEqual([`ask ${c.dir}#q1`]);
	expect(ids).toContain(`project ${c.dir}`); // the project's own row: its id holds the path's #, and no ask prefix
});

test("Needs you lists a question, a blocked run and an alert from three projects; each leaves once resolved, and one condition shows once", async () => {
	const r = root(), now = NOW;
	const a = await repo(r, "alpha"), b = await repo(r, "beta"), c = await repo(r, "gamma"), clone = await repo(r, "alpha-clone");
	for (const x of [a, b, c, clone]) x.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 2 });
	const board = (alerts) => ({ draining: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts });
	const ago = (m) => now - m * 60_000;
	const asked = { short_id: "q1", title: "Name it", status: "open", labels: [], created_at: "2026-01-01T00:00:00Z", metadata: HELD, comments: [{ author: "generator", body: "Which name?", created_at: new Date(ago(4)).toISOString() }] };
	// alpha and its clone share a kata project: the same question twice
	for (const x of [a, clone]) writeFileSync(join(x.dir, "fake-kata.json"), JSON.stringify({ issues: { q1: asked } }));
	b.put("runs/r1.json", { runId: "r1", id: "b1", role: "generator", title: "Claimed", state: "blocked", reason: "claim intent left by a crashed loop", start: ago(9) });
	c.put("runs/r2.json", { runId: "r2", id: "c1", role: "evaluator", title: "Checking", state: "running", start: ago(20), tab: "5", stateFile: join(c.dir, ".git/roundhouse/runs/r2.state.json") });
	c.put("loop.lock/board.json", board({ r2: "approval" }));

	// grouped by project in the order they're listed, not by kind
	let v = await tower(a.dir, b.dir, c.dir, clone.dir);
	// the inbox: its filters count what each shows (a blocked run under All alone), All the same count as the tab; a
	// project's its own
	const filters = (inbox) => inbox.filters.map((f) => `${f.id} ${f.count}`);
	// the cards: the blocked run's clear steps, the alert's text
	expect(v.targets["run r1"].clear.steps.length).toBeGreaterThan(0);
	expect(v.targets["run r2"]).toMatchObject({ alert: "wants approval for a tool in its tab", pane: 5 });
	c.put("loop.lock/board.json", board({}));
	const agent5 = ["--agents", JSON.stringify({ 5: "waiting_input" }), "--asked", JSON.stringify({ 5: "Merge now?" })];
	// its omp reports no ask (an older omp, a dialog): the agent waits for something unknown, never offered a reply
	v = await tower(a.dir, b.dir, c.dir, clone.dir, ...agent5);
	expect(v.targets["run r2"]).toMatchObject({ asked: null, input: { kind: "unknown", run: "r2", ask: null } });
	// a pending tool approval
	c.put("runs/r2.state.json", { state: "waiting_approval", since: new Date(ago(20)).toISOString(), activity: new Date(ago(20)).toISOString() });
	v = await tower(a.dir, b.dir, c.dir, clone.dir, ...agent5);
	expect(v.targets["run r2"]).toMatchObject({ asked: null, input: { kind: "approval", run: "r2", ask: null } });
	// the agent asking instead of alerting is an agent asks row with what it asked
	c.put("runs/r2.state.json", { state: "waiting_input", since: new Date(ago(20)).toISOString(), activity: new Date(ago(20)).toISOString(), ask: { id: "call-1", since: new Date(ago(20)).toISOString() } });
	v = await tower(a.dir, b.dir, c.dir, clone.dir, ...agent5);
	expect(v.targets["run r2"]).toMatchObject({ asked: "Merge now?", input: { kind: "ask", run: "r2", ask: "call-1" } });

	// resolved: the question answered (attention ok), the blocked run cleared, the agent back at work
	for (const x of [a, clone]) writeFileSync(join(x.dir, "fake-kata.json"), JSON.stringify({ issues: { q1: { ...asked, metadata: { "work.status": "ready", "work.attention": "ok" } } } }));
	rmSync(join(b.dir, ".git/roundhouse/runs/r1.json"));
	v = await tower(a.dir, b.dir, c.dir, clone.dir, "--agents", JSON.stringify({ 5: "working" }));

	// the same question in both clones only: one row, and every count says 1, the Projects row its first clone's
	for (const x of [a, clone]) writeFileSync(join(x.dir, "fake-kata.json"), JSON.stringify({ issues: { q1: asked } }));
	v = await tower(a.dir, b.dir, c.dir, clone.dir, "--agents", JSON.stringify({ 5: "working" }));
	expect(v.shell.projects.map((p) => [p.name, p.needs])).toEqual([["alpha", 1], ["beta", 0], ["gamma", 0], ["alpha-clone", 0]]);
});

test("a project whose data can't be read is one unknown row in Needs you, never an empty all-clear", async () => {
	const r = root();
	const a = await repo(r, "alpha"), gone = join(r, "gone");
	mkdirSync(gone); // listed, but not a repo any more
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1 });
	let v = await tower(a.dir, gone);
	expect(v.ids[`unknown ${gone}`]).toBeUndefined();
	expect(v.shellNeeds.rows.filter((row) => row.dir === gone).map((row) => [row.item.kind, Boolean(row.disabled)])).toEqual([["unknown", true]]);
	// the whole refresh failed and nothing was kept: every listed project is unknown
	v = await tower(a.dir, gone, "--outage", "tower timed out");
	expect(v.shellNeeds.rows.filter((row) => row.item.kind === "unknown").map((row) => row.dir).sort()).toEqual([a.dir, gone].sort());
});

test("what a question or an agent said is inert markdown in the inbox: its emphasis and code stay, no link forms", () => {
	expect(inertMarkdown("Use **sync**, see `a[1]` and [x](roundhouse://answer/1).")).toBe("Use **sync**, see `a[1]` and [x]\\(roundhouse://answer/1).");
	expect(inertMarkdown("[x][r]\n\n[r]: roundhouse://answer/1")).toBe("[x][r]\n\n[r]\\: roundhouse://answer/1");
	expect(inertMarkdown("open <roundhouse://answer/1> or <b>")).toBe("open \\<roundhouse://answer/1> or <b>");
});

test("a stale project shows only its unknown row in Needs you, not what it last held", async () => {
	const now = NOW;
	const s = { running: true, slots: 1, active: [{ runId: "r1", id: "a1", role: "generator", state: "running", start: now, alert: "stuck" }], pending: [{ runId: "r2", id: "a2", role: "generator", state: "blocked", reason: "why", start: now }], main: { status: "ok" } };
	const waiting = [{ id: "q1", title: "T", question: { author: "generator", at: new Date(now).toISOString(), body: "Q?" } }];
	const repo = { dir: "/x/alpha", name: "alpha", listed: true, status: null, last: { at: now - 60_000, status: s }, error: "status timed out", waiting };
	expect(towerView([repo], now).shellNeeds.rows.map((row) => [row.item.kind, row.item.detail.split(" · ").at(-1)])).toEqual([["unknown", "status timed out"]]);
	// read fresh: the stuck session, the blocked run, the question; the question twice is one row
	const v = towerView([{ ...repo, status: s, last: null, error: null, waiting: [...waiting, ...waiting] }], now);
	expect(v.shellNeeds.rows.map((row) => row.item.kind)).toEqual(["question", "alert", "blocked"]);
});

// The counting rule (towerView): the Needs you tab counts its rows but the disabled unknown ones, each condition once; the
// title says that number and so does the Needs you tile, its sub splitting it by kind; a project's row counts its own (its
// Project mode's Needs you count).
const counts = (v) => ({ title: Number(v.title.match(/(\d+) needs? you/)?.[1] ?? 0), tab: v.shellNeeds.inbox.all.filters[0].count, needsTile: Number(v.shell.stats[1].value),
	projects: Object.fromEntries(v.sections.map((s) => [s.name, needsOf(v, s.name)])), filtered: Object.fromEntries(v.sections.map((s) => [s.name, v.shellNeeds.inbox[s.dir].filters[0].count])) });
test("one rule: the title, the Needs you tab and the stats count the Needs you rows, the tile's sub split by kind; a project's row counts its own", async () => {
	const now = NOW;
	const listed = (name, status, over = {}) => ({ dir: `/x/${name}`, name, listed: true, status, last: null, error: null, waiting: [], ...over });
	// the alert plus recovery-run fixture: a stuck session and a recovery run, both rows; only the recovery run is blocked
	let v = towerView([listed("alpha", goodStatus({ slots: 4, main: { status: "fail" }, active: [
		{ runId: "r1", id: "a1", role: "generator", title: "First", state: "running", start: now - 60_000 },
		{ runId: "r2", id: "a2", role: "evaluator", title: "Second", state: "running", start: now, alert: "stuck" },
	], pending: [{ runId: "r3", id: "a3", role: "generator", title: "Third", state: "recovery", reason: "tab vanished", start: now }] }))], now);
	expect(v.title).toBe("Roundhouse · 2/4 busy · 2 need you");
	expect(counts(v)).toEqual({ title: 2, tab: 2, needsTile: 2, projects: { alpha: 2 }, filtered: { alpha: 2 } });
	// the stats fixture: an agent asking live (its session's state, no request) and a blocked run in alpha, a question in
	// beta, an unreadable gamma (its row uncounted)
	v = towerView([
		listed("alpha", goodStatus({ slots: 2, main: { status: "fail" }, active: [{ runId: "r1", id: "a1", role: "generator", title: "Working", state: "running", start: now, tab: "7", reported: { state: "waiting_input", ask: { id: "call-1" } } }],
			pending: [{ runId: "r2", id: "a2", role: "generator", title: "Stuck claim", state: "blocked", reason: "claim intent left by a crashed loop", start: now }] })),
		listed("beta", goodStatus({ slots: 2 }), { waiting: [{ id: "h1", title: "Name it", question: { author: "generator", at: new Date(now).toISOString(), body: "Which name?" } }] }),
		listed("gamma", null, { error: "status timed out" }),
	], now, { 7: "waiting_input" });
	expect(v.title).toBe("Roundhouse · 1/4 busy · 2 need you");
	expect(counts(v)).toEqual({ title: 2, tab: 2, needsTile: 2, projects: { alpha: 1, beta: 1, gamma: 0 }, filtered: { alpha: 1, beta: 1, gamma: 0 } });
});

test("a tracker ticket's mirror offers plan, a question unblock; open-issue's target names the issue's repo", async () => {
	const r = root(), now = NOW;
	const a = await repo(r, "alpha"), b = await repo(r, "beta");
	const board = (x, over) => x.put("loop.lock/board.json", { draining: false, paused: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: {}, ...over });
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 3 });
	board(a, { alerts: { r2: "approval" } });
	a.put("runs/r1.json", { runId: "r1", id: "a1", role: "generator", title: "Tabbed", state: "running", start: now, tab: "42", ompFile: join(a.dir, ".git/roundhouse/runs/r1.omp.json") });
	a.put("runs/r1.omp.json", { id: "s1", file: join(a.dir, "missing.jsonl") });
	a.put("runs/r2.json", { runId: "r2", id: "a2", role: "evaluator", title: "Alerting", state: "running", start: now, tab: "43", stateFile: join(a.dir, ".git/roundhouse/runs/r2.state.json") });
	a.put("runs/r3.json", { runId: "r3", id: "a3", role: "generator", title: "Old", state: "blocked", reason: "claim intent left by a crashed loop", start: now });
	mkdirSync(join(a.dir, ".worktrees/a1/.evidence/a1"), { recursive: true });
	b.put("log.jsonl", JSON.stringify(logged("f1", "b1", 5)) + "\n"); // beta's loop is stopped
	writeFileSync(join(b.dir, "fake-kata.json"), JSON.stringify({ issues: { q1: { short_id: "q1", title: "Name it", status: "open", labels: [], created_at: "2026-01-01T00:00:00Z", metadata: HELD, comments: [] },
		m1: { short_id: "m1", title: "PROJ-1: Add login", status: "open", labels: ["source"], created_at: "2026-01-01T00:00:00Z", metadata: { "source.key": "PROJ-1", "work.attention": "needs-human" }, comments: [] } } }));
	mkdirSync(join(b.dir, ".worktrees/b1/.evidence/b1"), { recursive: true });
	const v = await tower(a.dir, b.dir);
	expect([v.targets[`ask ${b.dir}#m1`].plan, v.targets[`ask ${b.dir}#m1`].unblock, v.targets[`ask ${b.dir}#q1`].unblock]).toEqual(["PROJ-1", undefined, 1]);
	// open-issue runs `kata ui <id>` in the issue's repo: its target names both
	expect([v.targets["run r3"].dir, v.targets["run r3"].id, v.targets[`ask ${b.dir}#q1`].dir, v.targets[`ask ${b.dir}#q1`].id]).toEqual([a.dir, "a3", b.dir, "q1"]);
});

test("an issue waiting on you twice counts once, in the title, the tab, the stats and its project's row", () => {
	const now = NOW;
	const q = (id) => ({ id, title: id, question: { author: "generator", at: new Date(now).toISOString(), body: "Q?" } });
	const v = towerView([{ dir: "/x/alpha", name: "alpha", listed: true, status: goodStatus(), last: null, error: null, waiting: [q("q1"), q("q1"), q("q2"), q("q1")] }], now);
	expect(counts(v)).toEqual({ title: 2, tab: 2, needsTile: 2, projects: { alpha: 2 }, filtered: { alpha: 2 } });
});

// What the Project block's Needs you lists for one project: each request typed (a blocked run, a proposal, a timed-out
// question), its decision, reason and place in the epic, oldest first; and what a reply is bound to, so a changed
// question is told apart. The same issue id in another project is that project's own row.
test("a project's requests: typed, with their decision, reason and context, oldest first; a reply is bound to the question it was typed on", () => {
	const now = NOW, M = 60_000, iso = (m) => new Date(now - m * M).toISOString();
	const kata = (id, title, meta = {}, more = {}) => ({ short_id: id, qualified_id: `k#${id}`, project: "k", title, status: "open", priority: 2, labels: [], created_at: iso(500),
		child_counts: { open: 0, total: 0 }, metadata: { "intake.done": "done", ...meta }, ...more });
	const held = (reason) => ({ "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human", "work.status_reason": reason });
	const under = (id) => ({ parent: { short_id: id, qualified_id: `k#${id}`, project: "k", status: "open" } });
	const open = [kata("win", "Window restoration"), kata("n601", "Restore windows after a crash", held("retry_limit"), under("win")),
		kata("rel", "Release preparation"), kata("wacz", "Document the release checks", held("approval"), under("rel")),
		kata("v91s", "Choose a shortcut for search", held("question"))];
	const ask = { decision: "Which shortcut should open project search?", options: [{ answer: "Use ⇧⌘F", consequence: "Keeps the system search free." }, { answer: "Use ⌘K", consequence: "Moves the command menu." }],
		recommended: "Use ⇧⌘F", why: "Fewer clashes", context: "Search is new." };
	const waiting = (question = "Which shortcut, ⇧⌘F or ⌘K?") => [
		{ id: "v91s", title: "Choose a shortcut for search", why: "The agent timed out waiting for an answer.", question: { author: "generator", at: iso(7), body: question }, reason: null, ask },
		{ id: "n601", title: "Restore windows after a crash", why: "Three reviews flagged the same duplicate window.", question: { author: "roundhouse", at: iso(42), body: "roundhouse: 3 reviews sent it back, so it isn't launched again." }, reason: null, ask: null },
		{ id: "wacz", title: "Document the release checks", why: null, question: null, reason: null, ask: null,
			proposal: { files: ["AGENTS.md", ".roundhouse.json"], diff: "diff --git a/AGENTS.md b/AGENTS.md\n--- a/AGENTS.md\n+++ b/AGENTS.md\n@@ -1 +1 @@\n-old\n+new\n", at: iso(18), digest: "d".repeat(64), by: "generator", branch: "roundhouse/wacz" } },
	];
	const repo = (dir, w) => ({ dir, name: dir.slice(3), listed: true, status: goodStatus(), last: null, error: null, waiting: w, issues: issueTree(open, [], { ready: [], notReady: [] }, now, 3) });
	// kite-2's own n601: another issue under the same id (one with the same title and question would be a clone of kite's)
	const view = (w) => towerView([repo("/x/kite", w), repo("/x/kite-2", [{ ...w[1], title: "Kite-2's own issue" }])], now);
	const v = view(waiting());
	const mine = v.shellNeeds.inbox["/x/kite"], rows = Object.fromEntries(v.shellNeeds.rows.map((r) => [r.id, r.item]));
	// oldest first, by the time each was asked or proposed
	expect(mine.order).toEqual(["ask /x/kite#n601", "ask /x/kite#wacz", "ask /x/kite#v91s"]);
	expect(mine.order.map((id) => { const i = rows[id]; return [i.type, i.head, i.why, i.context, i.value]; })).toEqual([
		["blocked", "Retry limit reached", "Three reviews flagged the same duplicate window.", ["Window restoration", "Restore windows after a crash"], "42m"],
		["proposal", "Review changes to 2 restricted files", "AGENTS.md and .roundhouse.json", ["Release preparation", "Document the release checks"], "18m"],
		["question", "Which shortcut should open project search?", "The agent timed out waiting for an answer.", ["Choose a shortcut for search"], "7m"]]);
	expect(mine.types.map((t) => `${t.id} ${t.count}`)).toEqual(["all 3", "question 1", "proposal 1", "blocked 1"]);
	// the same id in kite-2 is kite-2's own row, in its own order
	expect(v.shellNeeds.inbox["/x/kite-2"].order).toEqual(["ask /x/kite-2#n601"]);
	// a reply is bound to what was asked: the same question reads the same, a changed one reads otherwise
	const asks = (x) => x.shellNeeds.targets["ask /x/kite#v91s"].asks;
	expect(asks(view(waiting()))).toBe(asks(v));
	expect(asks(view(waiting("Which shortcut, after all?")))).not.toBe(asks(v));
	// the same words held again (another hold, roundhouse waiting's) read otherwise too, and the target carries the hold to send
	const holding = (hold) => view(waiting().map((x, n) => (n === 0 ? { ...x, hold } : x)));
	expect(asks(holding("0123456789abcdef"))).not.toBe(asks(holding("fedcba9876543210")));
	expect(holding("0123456789abcdef").shellNeeds.targets["ask /x/kite#v91s"].hold).toBe("0123456789abcdef");
});
