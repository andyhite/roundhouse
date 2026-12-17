// Issues and Board (src/tower/issues.js): the issue tree from kata's reads, context parents, the board and their bounds.
import { expect } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { homePath } from "../../../src/runtime/platform.js";
import { localTime, mins } from "../../../src/runtime/time.js";
import { toolHash } from "../../../src/runtime/tool-root.js";
import { patchDigest } from "../../../src/publish/patch.js";
import { BOARD } from "../../../src/config/load.js";
import { issuesKey, issueTree, issueView, missingParents } from "../../../src/tower/issues.js";
import { inertMarkdown } from "../../../src/tower/needs.js";
import { SIDEBAR_ROWS } from "../../../src/tower/sidebar.js";
import { towerView } from "../../../src/tower/tower-view.js";
import { main as nextMain } from "../../../src/loop/next.js";
import { main as towerMain } from "../../../src/tower/tower.js";
import { alive, DEAD_PID, endLive, NOW, recentOf, repo, root, spawnLive, test, tower, towerIn, towerRaw, world } from "../../support/tower-world.js";

const kataIssue = (id, { parent, closedAgo, blockedBy, kids = [0, 0], ...rest } = {}) => ({
	short_id: id, qualified_id: `p#${id}`, title: `Issue ${id}`, status: closedAgo === undefined ? "open" : "closed", labels: [], body: `body of ${id}`, comments: [],
	owner: null, created_at: `2026-01-01T00:00:0${id.length}Z`, updated_at: new Date(NOW - 60_000).toISOString(), metadata: { "intake.done": "done", "work.status": "ready" },
	child_counts: { open: kids[0], total: kids[1] },
	...(parent ? { parent: { short_id: parent, qualified_id: `p#${parent}`, status: "open" } } : {}),
	...(closedAgo !== undefined ? { closed_at: new Date(NOW - closedAgo).toISOString(), closed_reason: "done" } : {}),
	...(blockedBy ? { blocked: true, blocked_by: [{ short_id: blockedBy, qualified_id: `p#${blockedBy}`, status: "open" }] } : {}),
	...rest,
});
const setUp = async (r, name, issues) => {
	const p = await repo(r, name);
	writeFileSync(join(p.dir, ".roundhouse.json"), "{}");
	writeFileSync(join(p.dir, "fake-kata.json"), JSON.stringify({ issues: Object.fromEntries(issues.map((i) => [i.short_id, i])) }));
	return p;
};

test("a project's board comes from its .roundhouse.json: its columns, the Done window and the hidden count; an unreadable config draws the default board", async () => {
	const r = root();
	const a = await repo(r, "alpha"), b = await repo(r, "beta");
	const issue = (id, work) => ({ short_id: id, title: id, status: "open", labels: [], created_at: "2026-01-01T00:00:00Z", metadata: { "work.status": work, "intake.done": "done" }, comments: [] });
	for (const x of [a, b]) writeFileSync(join(x.dir, "fake-kata.json"), JSON.stringify({ issues: { w1: issue("w1", "building"), k1: issue("k1", "blocked") } }));
	writeFileSync(join(a.dir, ".roundhouse.json"), JSON.stringify({ check: "true", board: { columns: [{ title: "Work", statuses: ["building", "review"] }], doneDays: 0 } }));
	writeFileSync(join(b.dir, ".roundhouse.json"), JSON.stringify({ check: "true", board: { doneDays: 99 } }));
	const v = await tower(a.dir, b.dir);
	const mine = v.shellIssues[issuesKey(a.dir)], plain = v.shellIssues[issuesKey(b.dir)];
	expect(mine.board.map((c) => [c.label, c.cards.length])).toEqual([["Work", 1]]);
	expect([mine.doneDays, mine.hidden]).toEqual([0, 1]);
	expect(plain.board.map((c) => c.label)).toEqual(["Triage", "Ready", "Building", "Review", "Reviewing", "Rejected", "Approved", "Blocked", "Done"]);
	expect([plain.doneDays, plain.hidden]).toEqual([3, 0]);
});

test("a stopped, set-up project's issues come as a tree with each open one's place in next --queue", async () => {
	const r = root(), DAY = 86_400_000;
	const a = await setUp(r, "alpha", [
		kataIssue("par", { kids: [1, 2], priority: 1 }),
		kataIssue("kid1", { parent: "par", kids: [1, 1] }),
		kataIssue("kid2", { parent: "par", closedAgo: DAY / 4 }),
		kataIssue("gk", { parent: "kid1", metadata: { "intake.done": "done", "work.status": "blocked", "work.attention": "needs-human", "work.attention_msg": "which name?" } }),
		kataIssue("blk", { blockedBy: "bby" }),
		kataIssue("bby", { priority: 0 }),
		kataIssue("old", { closedAgo: 10 * DAY }),
		kataIssue("far", { parent: "gone" }), // its parent closed long ago: top-level
	]);
	const v = await tower(a.dir), rows = v.sections[0].issues;
	expect(v.sections[0].issuesError).toBeNull();
	expect(rows.map((i) => [i.id, i.depth, i.state])).toEqual([
		["bby", 0, "open"], ["par", 0, "open"], ["kid1", 1, "open"], ["gk", 2, "open"], ["kid2", 1, "closed"], ["blk", 0, "open"], ["far", 0, "open"],
	]);
	const row = (id) => rows.find((i) => i.id === id);
	expect(row("blk").blockedBy).toEqual(["bby"]);
	expect(row("par").children).toEqual({ open: 1, closed: 1 });
	expect(row("kid2").closed).toEqual({ at: new Date(NOW - DAY / 4).toISOString(), reason: "done", label: "Done", delivered: true });
	// the ticket status apart from attention: a held one is Blocked and waits on you; a ready one behind an open blocked-by
	// issue is Blocked by that relationship alone and waits on no one; its ancestors in order
	expect(row("gk")).toMatchObject({ ticket: "blocked", activity: null, path: ["par", "kid1"] });
	expect(row("blk")).toMatchObject({ ticket: "blocked", attention: null, path: [] });
	expect([row("bby").ticket, row("par").ticket]).toEqual(["todo", "todo"]);
	expect(row("gk")).toMatchObject({ parent: "kid1", status: "blocked", attention: { state: "needs-human", message: "which name?" } });
	expect(row("par").attention).toBeNull();
	expect(rows.some((i) => "body" in i || "comments" in i)).toBe(false);
	// each open row's place is what `roundhouse next --queue` prints for the same kata
	const q = JSON.parse((await world().main(nextMain, ["next", "--queue"], { cwd: a.dir })).out);
	for (const i of rows.filter((i) => i.state === "open")) {
		const at = q.ready.findIndex((p) => p.id === i.id);
		expect([i.id, i.queue]).toEqual([i.id, at < 0 ? null : at + 1]);
	}
	expect(row("bby").queue).toBe(1);
	expect(row("blk").queue).toBeNull();
});

test("two issues that parent each other both appear in the issues, once each, the first at depth 0", async () => {
	const r = root();
	const a = await setUp(r, "alpha", [kataIssue("aa", { parent: "bb" }), kataIssue("bb", { parent: "aa" }), kataIssue("cc")]);
	const rows = (await tower(a.dir)).sections[0].issues;
	expect(rows.map((i) => [i.id, i.depth])).toEqual([["cc", 0], ["aa", 0], ["bb", 1]]);
});

// kata list reads at most 200 closed issues: a parent and grandparent closed long ago, behind 200 newer ones, are read
// with kata show; a --watch keeps what it read, so a second poll with nothing changed shows neither again.
test("a parent past the closed list is a context row, read with one kata show however many polls ask for it", async () => {
	const r = root(), DAY = 86_400_000;
	const fill = Array.from({ length: 200 }, (_, n) => kataIssue(`f${n}`, { closedAgo: 20 * DAY }));
	const a = await setUp(r, "alpha", [...fill, kataIssue("kid", { parent: "par" }), kataIssue("par", { parent: "gp", closedAgo: 30 * DAY, kids: [1, 1] }), kataIssue("gp", { closedAgo: 30 * DAY, kids: [0, 1] }), kataIssue("far", { parent: "gone" })]);
	const stdin = new PassThrough(), lines = [];
	let wake = () => {};
	const answers = (n) => new Promise((res) => { wake = () => lines.length >= n && setImmediate(res); wake(); });
	const done = world().main(towerMain, ["tower", "--watch", "--project", a.dir], {
		env: { ROUNDHOUSE_DEADLINE_SCALE: "10", ROUNDHOUSE_NOW: String(NOW) }, alive, stdin, watch: () => ({ close: () => {}, on: () => {} }), stdout: (t) => { lines.push(JSON.parse(t)); wake(); },
	});
	await answers(1);
	stdin.write(`${JSON.stringify({ at: 1, args: ["--project", a.dir] })}\n`);
	await answers(2);
	stdin.end();
	expect((await done).code).toBe(0);
	for (const v of lines) {
		const s = v.sections[0];
		expect(s.issues.map((i) => [i.id, i.depth, i.context ?? false])).toEqual([["far", 0, false], ["gp", 0, true], ["par", 1, true], ["kid", 2, false]]);
	}
	const shows = readFileSync(join(a.dir, "fake-kata.log"), "utf8").split("\n").filter((l) => l.startsWith("show "));
	// one read of each over both polls; gone, which kata can't read, too: it leaves far at the top
	expect(shows.toSorted()).toEqual(["show gone", "show gp", "show par"]);
});

test("200 issues with 5 kB bodies keep the answer under 200 kB", async () => {
	const r = root(), body = "x".repeat(5_000);
	const a = await setUp(r, "alpha", Array.from({ length: 200 }, (_, n) => kataIssue(`i${n}`, { body })));
	const p = await towerRaw([a.dir]);
	expect(JSON.parse(p.out).sections[0].issues).toHaveLength(200);
	expect(p.out.length).toBeLessThan(200_000);
});

test("a project whose kata fails has an issues error; the others keep their issues", async () => {
	const r = root();
	const a = await setUp(r, "alpha", [kataIssue("a1")]), b = await setUp(r, "beta", [kataIssue("b1")]);
	writeFileSync(join(a.dir, "fail-kata"), "");
	const v = await tower(a.dir, b.dir), [alpha, beta] = v.sections;
	expect([alpha.issues, alpha.issuesError]).toEqual([null, "kata: can't reach the kata daemon"]);
	expect([beta.issues.map((i) => i.id), beta.issuesError]).toEqual([["b1"], null]);
});

const at = (config) => { const dir = tmp(); if (config !== undefined) writeFileSync(join(dir, ".roundhouse.json"), JSON.stringify(config)); return dir; };
test("issueTree keeps the closed issues of the last doneDays days, none at 0; issueView builds its board from the config and counts the open issues no column holds", () => {
	const NOW = 1_800_000_000_000, DAY = 86_400_000, iso = (ago) => new Date(NOW - ago).toISOString();
	const issue = (id, work, extra = {}) => ({ short_id: id, title: id, status: "open", priority: 2, labels: [], created_at: iso(DAY), child_counts: { open: 0, total: 0 }, metadata: work ? { "work.status": work } : {}, ...extra });
	const open = [issue("a", "triage"), issue("b", "building"), issue("c", "blocked"), issue("d", "review"), issue("e", "ready", { labels: [{ label: "acceptance" }] })];
	const closed = [issue("x", "approved", { status: "closed", closed_at: iso(2 * DAY) }), issue("y", "approved", { status: "closed", closed_at: iso(5 * DAY) })];
	const queue = { ready: [], notReady: [] };
	const ids = (rows) => rows.filter((r) => r.state === "closed").map((r) => r.id);
	expect(ids(issueTree(open, closed, queue, NOW))).toEqual(["x"]);
	expect(ids(issueTree(open, closed, queue, NOW, 7))).toEqual(["x", "y"]);
	expect(ids(issueTree(open, closed, queue, NOW, 0))).toEqual([]);
	const view = (board, days) => issueView("/r", issueTree(open, closed, queue, NOW, days), null, () => null, board ?? BOARD, NOW);
	const shape = (v) => v.board.map((c) => `${c.id}/${c.label}: ${c.cards.map((k) => v.rows[k.at - 1].issue).join(",")}`);
	const plain = view(undefined);
	expect(shape(plain)).toEqual(["triage/Triage: a", "ready/Ready: ", "building/Building: b", "review/Review: d", "reviewing/Reviewing: ", "rejected/Rejected: ", "approved/Approved: ", "blocked/Blocked: c", "done/Done: x"]);
	expect([plain.doneDays, plain.hidden]).toEqual([3, 0]);
	const cfg = { columns: [{ title: "Todo", statuses: ["triage", "ready"] }, { title: "Doing", statuses: ["building", "review"] }], doneDays: 7 };
	const mine = view(cfg, 7);
	expect(shape(mine)).toEqual(["triage/Todo: a", "building/Doing: b,d", "done/Done: x,y"]);
	expect([mine.doneDays, mine.hidden]).toEqual([7, 1]);
	expect(shape(view({ ...cfg, doneDays: 0 }, 0))).toEqual(["triage/Todo: a", "building/Doing: b,d"]);
});
test("an open issue whose parent closed past doneDays sits at depth 1 under that parent's context row, a grandparent missing the same way at depth 0 above it", () => {
	const NOW = 1_800_000_000_000, DAY = 86_400_000, iso = (ago) => new Date(NOW - ago).toISOString();
	const ref = (id, project = "p") => ({ short_id: id, project, qualified_id: `${project}#${id}`, status: "closed" });
	const issue = (id, extra = {}) => ({ short_id: id, qualified_id: `p#${id}`, title: id, status: "open", priority: 2, labels: [], created_at: iso(40 * DAY), child_counts: { open: 0, total: 0 }, metadata: { "work.status": "ready" }, ...extra });
	const shut = (id, extra) => issue(id, { status: "closed", closed_at: iso(30 * DAY), closed_reason: "done", metadata: {}, ...extra });
	const child = issue("kid", { parent: ref("par") });
	const par = shut("par", { parent: ref("gp"), child_counts: { open: 1, total: 1 } }), gp = shut("gp", { child_counts: { open: 0, total: 1 } });
	const queue = { ready: [{ id: "kid" }], notReady: [] };
	// par is in the closed list (closed 30 days ago, past doneDays 3); gp is in neither list: what tower reads with kata show
	expect(missingParents([child], [par], NOW, 3).map((p) => p.short_id)).toEqual(["gp"]);
	expect(missingParents([child], [par], NOW, 3, [gp])).toEqual([]);
	const rows = issueTree([child], [par], queue, NOW, 3, [gp]);
	expect(rows.map((r) => [r.id, r.depth, r.state, r.context ?? false])).toEqual([["gp", 0, "closed", true], ["par", 1, "closed", true], ["kid", 2, "open", false]]);
	// with no grandparent: kid at depth 1 under par's context row at depth 0
	const lone = { ...par, parent: undefined };
	expect(issueTree([child], [lone], queue, NOW, 3).map((r) => [r.id, r.depth, r.context ?? false])).toEqual([["par", 0, true], ["kid", 1, false]]);
	// gp unread (kata can't read it): par stays the top, kid under it
	expect(issueTree([child], [par], queue, NOW, 3).map((r) => [r.id, r.depth])).toEqual([["par", 0], ["kid", 1]]);
	// the view: muted closed context rows with their reason; no card, not counted among the open
	const v = issueView("/r", rows, null, () => null, BOARD, NOW);
	expect(v.rows.map((r) => [r.issue, r.context ?? false, r.note ?? null])).toEqual([["gp", true, "Done"], ["par", true, "Done"], ["kid", false, null]]);
	expect(v.board.flatMap((c) => c.cards.map((k) => v.rows[k.at - 1].issue))).toEqual(["kid"]);
	// a context row with no issue left under it isn't drawn
	expect(issueTree([], [par], queue, NOW, 3, [gp])).toEqual([]);
});
test("an issue whose parent is in another project stays at depth 0, and that parent isn't asked for", () => {
	const NOW = 1_800_000_000_000;
	const child = { short_id: "kid", qualified_id: "p#kid", title: "kid", status: "open", labels: [], parent: { short_id: "far", project: "other", qualified_id: "other#far", status: "closed" } };
	expect(missingParents([child], [], NOW, 3)).toEqual([]);
	expect(issueTree([child], [], { ready: [], notReady: [] }, NOW, 3).map((r) => [r.id, r.depth])).toEqual([["kid", 0]]);
});
test("the rows say who waits on a person and why, how many open issues block one, which are acceptance criteria and the kata project their qualified ids are in; a closed one only while open fields stay off", () => {
	const NOW = 1_800_000_000_000;
	const issue = (id, meta, extra = {}) => ({ short_id: id, project: "p", qualified_id: `p#${id}`, title: id, status: "open", priority: 2, labels: [], created_at: "2026-01-01T00:00:00Z",
		child_counts: { open: 0, total: 0 }, metadata: { "work.status": "ready", ...meta }, ...extra });
	const open = [
		issue("q", { "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human", "work.status_reason": "question" }),
		issue("s", { "work.status": "blocked", "work.status_before": "ready", "work.attention": "stuck" }),
		issue("b", {}, { blocked_by: [{ short_id: "q", status: "open" }, { short_id: "z", status: "closed" }] }),
		issue("a", {}, { labels: ["acceptance"], parent: { short_id: "b", project: "p", qualified_id: "p#b", status: "open" } }),
	];
	const closed = [issue("w", { "work.attention": "needs-human" }, { status: "closed", closed_at: new Date(NOW - 60_000).toISOString(), closed_reason: "wontfix" })];
	const v = issueView("/r", issueTree(open, closed, { ready: [], notReady: [] }, NOW, 3), null, () => null, BOARD, NOW);
	const by = Object.fromEntries(v.rows.map((r) => [r.issue, r]));
	expect(v.kata).toBe("p");
	expect([by.q.attention, by.q.hold, by.s.attention, by.s.hold]).toEqual(["needs-human", "question", "stuck", undefined]);
	expect([by.b.blockers, by.q.blockers]).toEqual([1, undefined]); // the closed blocker isn't counted
	expect([by.a.acceptance, by.b.acceptance]).toEqual([true, undefined]);
	expect([by.w.note, by.w.attention, by.w.closed]).toEqual(["Won't fix", undefined, true]);
	expect(issueView("/r", [], null, () => null, BOARD, NOW).kata).toBe(null);
});

// The issue rows carry the one derivation (src/issues/status.js) with what only the loop's read knows: a claim no session
// or blocked run explains is interrupted, a pull request waiting on a person is an approval wait, and a read that isn't
// whole knows neither. Closed rows say how they closed; a parent's count is resolved children, not shipped ones.
test("issue rows: ticket, activity with the loop's live state, closure and ancestors; a stale read invents no interruption", () => {
	const now = NOW, q = { ready: [], notReady: [] };
	const k = (id, m, more = {}) => kataIssue(id, { metadata: { "intake.done": "done", ...m }, ...more });
	const open = [
		k("ep", { "work.status": "ready" }, { kids: [3, 6] }),
		k("held", { "work.status": "building", "work.status_before": "ready" }, { owner: "generator", parent: "ep" }),
		k("runs", { "work.status": "building", "work.status_before": "rejected", "work.status_reason": "verification" }, { owner: "generator", parent: "ep" }),
		k("pr", { "work.status": "approved" }, { parent: "runs" }),
	];
	const closed = [["done1", "done"], ["nope", "wontfix"], ["dup", "duplicate"], ["old", null]].map(([id, reason]) => kataIssue(id, { closedAgo: 60_000, parent: "ep", closed_reason: reason }));
	const status = { running: true, slots: 2, main: { status: "ok" }, pending: [], recent: [], active: [{ runId: "r1", id: "runs", role: "generator", title: "runs", state: "running", start: now - 3 * 60_000 }],
		merging: [{ id: "pr", title: "pr", pr: { number: 7 }, state: "waiting for review", wait: "approval", kind: "review" }] };
	const view = (over) => towerView([{ dir: "/r/alpha", name: "alpha", listed: true, last: null, error: null, waiting: [], status, issues: issueTree(open, closed, q, now, 3), ...over }], now, {}, {});
	const rows = (v) => Object.fromEntries(v.shellIssues[issuesKey("/r/alpha")].rows.map((r) => [r.issue, r]));
	const r = rows(view());
	expect(["ep", "held", "runs", "pr"].map((id) => [id, r[id].ticket, r[id].activity?.label ?? null, r[id].badge?.text])).toEqual([
		["ep", "todo", null, "To do"], ["held", "in-progress", "Interrupted", "Interrupted"], ["runs", "in-progress", "Fixing", "Fixing"], ["pr", "in-progress", "Awaiting approval", "Awaiting approval"]]);
	expect(r.pr.path).toEqual(["ep", "runs"]);
	expect(["done1", "nope", "dup", "old"].map((id) => [id, r[id].note, r[id].badge.text])).toEqual([["done1", "Done", "Closed"], ["nope", "Won't fix", "Closed"], ["dup", "Duplicate", "Closed"], ["old", "closed", "Closed"]]);
	expect(r.ep.children).toBe("3/6"); // resolved, whichever way: the closure notes tell what shipped
	// how long the live session has run, on its own issue alone: none for one no session holds, none guessed from updated
	expect([r.runs.elapsed, r.held.elapsed, r.pr.elapsed, r.done1.elapsed]).toEqual(["3m", undefined, undefined, undefined]);
	// the same issues on a stale read: whether a session holds held isn't known, so it reads as kata says
	const stale = rows(view({ status: null, last: { at: now - 60_000, status }, error: "status timed out" }));
	expect([stale.held.activity.label, stale.runs.activity.label, stale.pr.activity.label]).toEqual(["Implementing", "Fixing", "Unknown"]);
	expect(stale.runs.elapsed).toBe(undefined); // a stale read knows no live session, so no time
});

// One attempt's stages from the files roundhouse verify and the loop leave (a real status read, the fake kata): its own
// session's ticket in the check's line or the precheck's, then its hold; an approved issue the evaluator holds merges once
// its check is done; a pull request waits on a person only while the loop's follow says so. A stopped loop keeps the
// checks it can still see and knows no pull request; a partial read knows neither. Identical ids in two kata projects stay
// apart, two clones of one share.
test("issue activity follows each attempt's own check and pull request, per kata project; a stopped or partial read claims no wait on a person", async () => {
	const r = root(), now = NOW;
	const owned = (id, status, owner, more = {}) => kataIssue(id, { owner, metadata: { "intake.done": "done", "work.status": status, ...more } });
	const a = await setUp(r, "alpha", [
		owned("w1", "building", "generator"), owned("c1", "building", "generator"), owned("m1", "approved", "evaluator"), owned("g1", "approved", "evaluator"),
		owned("x1", "building", "generator"), owned("f1", "rejected", null, { "work.status_reason": "verification" }),
		owned("pa", "approved", null), owned("pm", "approved", null), owned("pc", "approved", null), owned("pu", "approved", null),
		owned("z1", "building", "generator"), // project p's z1: no session of p holds it
	]);
	const b = await setUp(r, "beta", [kataIssue("z1", { qualified_id: "q#z1", owner: "generator", metadata: { "intake.done": "done", "work.status": "building" } })]);
	const c = await setUp(r, "gamma", [owned("s1", "building", "generator")]); // another clone of p: alpha's loop holds s1
	const runs = (x, list) => list.forEach(([id, role], n) => x.put(`runs/${id}-r.json`, { runId: `${id}-r`, id, role, title: id, state: "running", session: `${id}-s`, start: now - (n + 5) * 60_000 }));
	const pr = (id, more) => ({ id, title: id, pr: { number: id.length }, state: "", wait: null, kind: null, approvers: null, since: now, ...more });
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 6 });
	a.put("loop.lock/board.json", { draining: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: {},
		merging: [pr("pa", { wait: "approval", kind: "review" }), pr("pm", { wait: "merge", kind: "merge" }), pr("pc", { kind: "pending", checking: true })] });
	runs(a, [["w1", "generator"], ["c1", "generator"], ["m1", "evaluator"], ["g1", "evaluator"], ["x1", "generator"], ["s1", "generator"]]);
	b.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1 });
	b.put("loop.lock/board.json", { draining: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: {}, merging: [] });
	runs(b, [["z1", "generator"]]);
	const live = spawnLive(2);
	try {
		a.put("verify/holder.0.json", { pid: process.pid, for: "merge m1", session: "m1-s", issue: "m1", merge: true, since: now - 60_000, cwd: a.dir });
		a.put(`verify/wait-${now - 9}-${live[0].pid}.json`, { pid: live[0].pid, for: "w1", session: "w1-s", issue: "w1", since: now - 9_000, cwd: a.dir });
		a.put(`verify/wait-${now - 8}-${live[1].pid}.json`, { pid: live[1].pid, for: "x1", session: null, issue: "x1", since: now - 8_000, cwd: a.dir }); // by hand: no attempt's
		a.put("verify/pre/holder.0.json", { pid: process.pid, for: "c1", session: "c1-s", issue: "c1", since: now - 30_000, cwd: a.dir });
		const words = (v, x) => Object.fromEntries(v.shellIssues[issuesKey(x.dir)].rows.map((row) => [row.issue, row.activity?.label ?? null]));
		const v = await tower(a.dir, b.dir, c.dir), A = words(v, a);
		expect(A).toEqual({ w1: "Awaiting verification", c1: "Verifying", m1: "Verifying", g1: "Merging", x1: "Implementing", f1: "Awaiting fix",
			pa: "Awaiting approval", pm: "Awaiting merge", pc: "Verifying", pu: "Unknown", z1: "Interrupted" });
		expect([words(v, b).z1, words(v, c).s1]).toEqual(["Implementing", "Implementing"]);
		const badge = (id) => v.shellIssues[issuesKey(a.dir)].rows.find((row) => row.issue === id).badge;
		expect([badge("pu"), badge("z1").tone]).toEqual([{ text: "Unknown", tone: "muted" }, "warning"]);
		// no extra Needs you: neither a wait on a person nor an unknown one is a durable request
		expect(v.shellNeeds.rows).toEqual([]);
		// the check moves on: m1's merge check done, w1 now holds the slot
		a.put("verify/holder.0.json", { pid: process.pid, for: "w1", session: "w1-s", issue: "w1", since: now, cwd: a.dir });
		endLive([live[0]]);
		expect(words(await tower(a.dir), a)).toMatchObject({ w1: "Verifying", m1: "Merging" });
		// a stopped loop: the checks are still read, what its pull requests wait for is not
		rmSync(join(a.dir, ".git/roundhouse/loop.lock/owner.json"));
		expect(words(await tower(a.dir), a)).toMatchObject({ w1: "Verifying", c1: "Verifying", pa: "Unknown", pm: "Unknown", pc: "Unknown" });
		// a partial read (an unreadable run record) knows none of it: kata alone, and still no wait on a person
		a.put("runs/bad.json", "{");
		expect(words(await tower(a.dir), a)).toMatchObject({ w1: "Implementing", m1: "Merging", z1: "Implementing", pa: "Unknown" });
	} finally { endLive(live); }
});

// The Project block's Queue is the loop's own schedule: its picks in pick order with what each session will do, the work in
// flight with how long, and what it holds back and why, a temporary clash apart from kata's blockers.
test("the queue: picks in the loop's order with their next role, work in flight with its elapsed time, and held-back issues by cause", () => {
	const now = NOW, M = 60_000;
	const k = (id, m, more = {}) => kataIssue(id, { title: `T ${id}`, metadata: { "intake.done": "done", ...m }, ...more });
	const open = [
		k("imp", { "work.status": "ready" }), k("rev", { "work.status": "rejected", "work.status_reason": "review" }),
		k("fix", { "work.status": "rejected", "work.status_reason": "verification" }), k("old", { "work.status": "rejected" }),
		k("eva", { "work.status": "review" }), k("clash", { "work.status": "ready" }),
		k("bld", { "work.status": "building" }, { owner: "generator" }), k("chk", { "work.status": "reviewing" }, { owner: "evaluator" }),
		k("blk", { "work.status": "ready" }, { blocked_by: [{ short_id: "imp", status: "open" }, { short_id: "rev", status: "open" }] }),
		k("later", { "work.status": "ready" }), k("new", {}), k("you", { "work.status": "ready", "work.attention": "needs-human" }),
		k("epic", {}, { kids: [2, 3] }), // a parent waiting for intake: its children are the work, so not held back itself
	];
	const queue = { ready: [["imp", "generator"], ["rev", "generator"], ["fix", "generator"], ["old", "generator"], ["eva", "evaluator"], ["clash", "generator"]].map(([id, role]) => ({ id, role })),
		notReady: [{ id: "blk", why: "blocked by imp, rev" }, { id: "later", why: "scheduled for 2027-01-04" }, { id: "new", why: "waits for intake" }, { id: "epic", why: "waits for intake" }, { id: "you", why: "waiting on you" }] };
	const status = { running: true, slots: 2, main: { status: "ok" }, pending: [], recent: [],
		active: [{ runId: "r1", id: "chk", role: "evaluator", title: "T chk", state: "running", start: now - 9 * M }, { runId: "r2", id: "bld", role: "generator", title: "T bld", state: "running", start: now - 4 * M }],
		waits: [{ id: "clash", title: "T clash", with: "bld", withTitle: "T bld", why: "both change src/a.js" }] };
	const repo = (over) => ({ dir: "/r/alpha", name: "alpha", listed: true, last: null, error: null, waiting: [], status, issues: issueTree(open, [], queue, now, 3), ...over });
	const qOf = (v) => {
		const s = v.shellIssues[issuesKey("/r/alpha")], id = (at) => s.rows[at - 1].issue;
		return { next: s.queue.next.map((x) => [x.rank, id(x.at), x.role]), flight: s.queue.flight.map((x) => [id(x.at), s.rows[x.at - 1].activity.label, x.since]),
			held: s.queue.held.map((x) => [id(x.at), x.kind, x.why, x.with]) };
	};
	const q = qOf(towerView([repo()], now, {}, {}));
	// the picks keep their absolute ranks; the one a clash holds back leaves Up next (its rank 6 is no gap a search makes)
	expect(q.next).toEqual([[1, "imp", "Implement"], [2, "rev", "Revise"], [3, "fix", "Fix"], [4, "old", "Rework"], [5, "eva", "Review"]]);
	expect(q.flight).toEqual([["chk", "Reviewing", "9m"], ["bld", "Implementing", "4m"]]);
	expect(q.held).toEqual([
		["clash", "collision", "May change the same files as “T bld” (both change src/a.js). The loop checks again when that session finishes.", ["bld"]],
		["blk", "blocker", "Waiting for 2 issues: T imp and T rev.", ["imp", "rev"]],
		["later", "schedule", "Scheduled for 2027-01-04.", []], ["new", "intake", "Waiting for intake to admit it.", []], ["you", "you", "Waiting on your answer under Needs you.", []]]);
	// a stopped loop: the same picks (what it would take when started), nothing in flight, no clash from a loop that isn't running
	const stopped = qOf(towerView([repo({ status: { running: false, slots: null, main: {}, pending: [], active: [], recent: [] } })], now, {}, {}));
	expect(stopped.next.map(([n, id]) => [n, id])).toEqual([[1, "imp"], [2, "rev"], [3, "fix"], [4, "old"], [5, "eva"], [6, "clash"]]);
	expect([stopped.flight, stopped.held.map(([id, kind]) => [id, kind])[0]]).toEqual([[], ["blk", "blocker"]]);
	// a stale read knows no clash and no start: nothing moves on it
	const stale = qOf(towerView([repo({ status: null, last: { at: now - M, status }, error: "status timed out" })], now, {}, {}));
	expect([stale.next.length, stale.flight]).toEqual([6, []]);
});
