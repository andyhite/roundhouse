// What the window and host get (src/tower/window.js): the block's status, Carly's context, toasts, the status line, waiting agents and Find….
import { describe, expect } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { issueTree } from "../../../src/tower/issues.js";
import { towerView } from "../../../src/tower/tower-view.js";
import { FIND_ROWS, findOf, toastOf } from "../../../src/tower/window.js";
import { NOW, repo, root, test, tower } from "../../support/tower-world.js";

const HELD = { "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human" }; // an issue waiting on you

test("blockStatus: an error names the project whose loop didn't start or whose main fails, else nothing: issues waiting on you aren't a blocked status", () => {
	const now = Date.now();
	const q = (id) => ({ id, title: id, question: { author: "generator", at: new Date(now).toISOString(), body: "Q?" } });
	const s = (extra = {}) => ({ running: true, slots: 1, active: [], pending: [], main: { status: "ok" }, ...extra });
	const repo = (name, status, extra = {}) => ({ dir: `/x/${name}`, name, listed: true, status, last: null, error: null, waiting: [], ...extra });
	const status = (...repos) => towerView(repos, now).blockStatus;
	expect(status(repo("alpha", s()))).toBeNull();
	// an agent waiting for input is Tern's own to report; it isn't counted
	const active = [{ runId: "r1", id: "a1", role: "generator", state: "running", start: now, tab: "7" }];
	expect(towerView([repo("alpha", s({ active }))], now, { 7: "waiting_input" }).blockStatus).toBeNull();
	expect(status(repo("alpha", s(), { waiting: [q("q1")] }))).toBeNull();
	// two clones of one project asking the same question are one issue; another project's is another
	expect(status(repo("alpha", s({ main: { status: "fail" } }), { waiting: [q("q1")] }), repo("alpha2", s(), { waiting: [q("q1")] }), repo("beta", s(), { waiting: [q("q2")] }))).toEqual({ state: "error", msg: "alpha: main fails its check · 2 issues wait on your reply" });
	expect(status(repo("alpha", s({ main: { status: "fail" } })))).toEqual({ state: "error", msg: "alpha: main fails its check" });
	expect(status(repo("alpha", s({ running: false, startError: { error: "boom" } })), repo("beta", s({ main: { status: "fail" } }), { waiting: [q("q1")] })))
		.toEqual({ state: "error", msg: "alpha: the loop exited at startup · beta: main fails its check · 1 issue waits on your reply" });
	// a loop the plugin is starting again isn't a startup failure yet
	expect(status(repo("alpha", s({ running: false, startError: { error: "boom" } }), { wanted: true }))).toBeNull();
});

// One fixture for Carly, the status line, the sidebar and Needs you: every count comes from the same durable rows.
test("carly: counts and lists exactly the Needs you rows the block, sidebar and status line count; live asks, approvals and dependencies add none; one id in two projects stays two", async () => {
	const r = root(), now = NOW;
	const a = await repo(r, "alpha"), b = await repo(r, "beta"), k = await repo(r, "kept");
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 3 });
	a.put("loop.lock/board.json", { draining: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: { r2: "approval", r3: "stuck" } });
	const run = (id, tab, state = "running") => a.put(`runs/${id}.json`, { runId: id, id: `a${id}`, role: "generator", title: `T${id}`, state, start: now, tab, stateFile: join(a.dir, `.git/roundhouse/runs/${id}.state.json`),
		...(state === "blocked" ? { reason: "claim intent left by a crashed loop" } : {}) });
	run("r1", "7"); run("r2", "8"); run("r3", "9"); run("r4", undefined, "blocked");
	a.put("runs/r1.state.json", { state: "waiting_input", since: new Date(now).toISOString(), activity: new Date(now).toISOString(), ask: { id: "call-1", since: new Date(now).toISOString() } });
	writeFileSync(join(b.dir, ".roundhouse.json"), "{}");
	b.put("checks.json", {});
	k.put("checks.json", {}); // a stopped loop the block isn't listing: not Carly's
	const issue = (id, uid, body, metadata = HELD, extra = {}) => ({ short_id: id, uid, title: `Issue ${id}`, status: "open", labels: [], created_at: "2026-01-01T00:00:00Z", metadata,
		comments: body ? [{ author: "evaluator", body, created_at: new Date(now).toISOString() }] : [], ...extra });
	// alpha: q1 timed out to you; g2 waits on g3 through a dependency alone, g3 held with nobody asked. beta: its own q1, the
	// same id, title and question in another kata project
	const dep = { g3: issue("g3", "uid-g3", null, { "work.status": "blocked", "work.status_before": "ready", "work.attention": "ok" }, { blocks: [{ short_id: "g2", status: "open" }] }),
		g2: issue("g2", "uid-g2", null, { "work.status": "ready" }, { blocked_by: [{ short_id: "g3", status: "open" }] }) };
	const kata = (x, issues) => writeFileSync(join(x.dir, "fake-kata.json"), JSON.stringify({ issues }));
	kata(a, { q1: issue("q1", "uid-alpha-q1", "Which name?"), ...dep });
	kata(b, { q1: issue("q1", "uid-beta-q1", "Which name?") });
	const live = ["--agents", JSON.stringify({ 7: "waiting_input", 8: "working", 9: "working" }), "--asked", JSON.stringify({ 7: "Pick one" })];
	const counts = (v) => ({ carly: v.carly.context, loops: v.carly.loops.map((l) => [l.project, l.needsYou.map((n) => `${n.kind} ${n.issue}`)]),
		needs: v.shellNeeds.rows.filter((row) => !row.disabled).map((row) => `${row.item.kind} ${row.item.issue}`), sidebar: v.sidebar.totals.needs, line: v.status[0]?.segments[2].text });

	let v = await tower(a.dir, b.dir, "--keep", k.dir, ...live);
	expect(counts(v)).toEqual({ carly: "1 loop running; 4 need you: alpha q1, alpha ar3, alpha ar4, beta q1",
		loops: [["alpha", ["question q1", "alert ar3", "blocked ar4"]], ["beta", ["question q1"]]],
		needs: ["question q1", "alert ar3", "blocked ar4", "question q1"], sidebar: 4, line: "3 need you: 1 question, 1 alert, 1 blocked run" });
	expect(v.carly.loops[0]).toMatchObject({ project: "alpha", dir: a.dir, state: "running", busy: 3, slots: 3 });
	expect(v.carly.loops[0].needsYou[0]).toEqual({ kind: "question", issue: "q1", title: "Issue q1", why: "Which name?", question: "Which name?", pane: null });
	expect(v.carly.loops[0].needsYou[1]).toMatchObject({ kind: "alert", issue: "ar3", title: "Tr3", question: null, pane: 9 });
	expect(v.carly.loops[1]).toMatchObject({ project: "beta", dir: b.dir, state: "stopped", busy: 0, slots: null });

	// alpha's q1 answered: it leaves every count once; beta's q1, the same id elsewhere, stays
	kata(a, { q1: issue("q1", "uid-alpha-q1", "Which name?", { "work.status": "ready", "work.attention": "ok" }), ...dep });
	v = await tower(a.dir, b.dir, "--keep", k.dir, ...live);
	expect(counts(v)).toEqual({ carly: "1 loop running; 3 need you: alpha ar3, alpha ar4, beta q1",
		loops: [["alpha", ["alert ar3", "blocked ar4"]], ["beta", ["question q1"]]],
		needs: ["alert ar3", "blocked ar4", "question q1"], sidebar: 3, line: "2 need you: 1 alert, 1 blocked run" });

	// more than 400 characters of waiting items: cut at an item, an ellipsis saying more follow
	const ids = Array.from({ length: 5 }, (_, i) => `waiting-on-a-rather-long-issue-name-${i}`.padEnd(90, "x"));
	kata(b, Object.fromEntries(ids.map((id) => [id, issue(id, `uid-${id}`)])));
	const c = (await tower(a.dir, b.dir)).carly;
	expect(c.loops[1].needsYou).toHaveLength(5);
	expect(c.context.length).toBeLessThanOrEqual(400);
	expect(c.context).toStartWith("1 loop running; 7 need you: alpha ar3, alpha ar4, beta waiting-on-a-rather-long-issue-name-");
	expect(c.context).toEndWith(", …");
	// nothing listed: no loops, none need you
	expect((await tower()).carly).toEqual({ context: "0 loops running; 0 need you", loops: [] });
});

// --seen is the answer before's seen: a notice toasts once it's new since, notices new together sharing one toast
// at the most severe one's level. Without --seen (the host's first watcher) nothing toasts.
test("an issue waiting on you and an alert new in the same answer share one toast at the alert's error level, with both texts", async () => {
	const r = root();
	const a = await repo(r, "alpha");
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1 });
	const before = await tower(a.dir);
	expect(before.toast).toBeNull();
	a.put("loop.lock/board.json", { waitingOnYou: [{ id: "a9", title: "Name it", why: "which name?" }] }); // info
	a.put("feed.jsonl", JSON.stringify({ time: new Date(NOW).toISOString(), level: "alert", issue: "a1", text: "a1's tab is gone" }) + "\n"); // then an alert
	const v = await tower(a.dir, "--seen", JSON.stringify(before.seen));
	expect(v.toast).toEqual({ level: "error", text: "alpha: a1's tab is gone · alpha: Name it needs you", sub: "a9 · which name?" });
	expect((await tower(a.dir, "--seen", JSON.stringify(v.seen))).toast).toBeNull(); // still true: toasted once
	expect((await tower(a.dir, "--outage", "down", "--seen", JSON.stringify(before.seen))).toast).toBeNull(); // an outage draws old news
});

// A followed request (board merging) toasts once on entering each wait on a person: review, then (autoMerge off) a manual
// merge. Checks running, a failure, a round that couldn't read it, landing and reloads raise nothing; the session row of
// a manual merge reads warning with what to do.
test("a team-reviewed request toasts once on approval → awaiting merge, once on a direct merge wait, never on polls, reloads, checks or landing; equal PR numbers in two projects are two notices", async () => {
	const r = root();
	const a = await repo(r, "alpha"), b = await repo(r, "beta");
	for (const p of [a, b]) p.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1 });
	const URL7 = "https://example.com/pr/7";
	const m = (state, wait, extra = {}) => ({ id: "m1", title: "Merge the lexer", pr: { number: 7, url: URL7 }, state, wait, approvers: null, since: NOW, ...extra });
	const board = (p, ...merging) => p.put("loop.lock/board.json", { merging });
	const step = async (seen, ...dirs) => tower(...dirs, ...(seen ? ["--seen", JSON.stringify(seen)] : []));
	const row = (v) => Object.values(v.shellSessions)[0].rows.find((x) => x.id.startsWith("merging "));

	board(a, m("checks running", null));
	let v = await step(null, a.dir);
	expect(v.toast).toBeNull(); // the first answer only learns
	expect(row(v)).toMatchObject({ disabled: expect.stringContaining("nothing to do here") });
	v = await step(v.seen, a.dir);
	expect(v.toast).toBeNull(); // checks running: no prompt
	board(a, m("waiting for review", "approval", { approvers: ["team web"] }));
	v = await step(v.seen, a.dir);
	expect(v.toast).toEqual({ level: "info", text: "alpha: Merge the lexer waits for review", sub: `pull request #7 · team web can approve · ${URL7}` });
	board(a, m("waiting for someone to merge it", "merge"));
	v = await step(v.seen, a.dir);
	expect(v.toast).toEqual({ level: "info", text: "alpha: Merge the lexer waits for someone to merge it", sub: `pull request #7 · anyone allowed to merge it can merge · ${URL7}` });
	expect(row(v)).toMatchObject({ disabled: expect.stringContaining("merge it at its link") });
	expect(JSON.stringify(row(v))).toContain("warning");
	expect([v.shell.needs, v.blockStatus]).toEqual([[], null]); // no Needs you row, no blocked status
	expect((v = await step(v.seen, a.dir)).toast).toBeNull(); // an unchanged poll
	expect((await step(null, a.dir)).toast).toBeNull(); // a reload (no seen) repeats nothing
	board(a, m("not followed: gh failed", "merge"));
	v = await step(v.seen, a.dir);
	expect(v.toast).toBeNull(); // a round that couldn't read it
	expect(row(v).disabled).toContain("nothing to do here");
	board(a, m("waiting for someone to merge it", "merge"));
	expect((v = await step(v.seen, a.dir)).toast).toBeNull(); // read again: still the same wait
	board(a);
	expect((v = await step(v.seen, a.dir)).toast).toBeNull(); // merged and gone: no merge prompt

	// a direct merge wait (no review needed), and the same pull request number in another project: each toasts once
	board(a, m("checks running", null));
	board(b, m("checks running", null));
	v = await step(null, a.dir, b.dir);
	board(a, m("waiting for someone to merge it", "merge"));
	v = await step(v.seen, a.dir, b.dir);
	expect(v.toast.text).toBe("alpha: Merge the lexer waits for someone to merge it");
	board(b, m("waiting for someone to merge it", "merge"));
	v = await step(v.seen, a.dir, b.dir);
	expect(v.toast.text).toBe("beta: Merge the lexer waits for someone to merge it");
	expect((await step(v.seen, a.dir, b.dir)).toast).toBeNull();
});

test("findOf lists held issues in --queue's notReady order with why, not the tree's; caps each text; counts sessions toward its row bound", () => {
	const NOW = 1_800_000_000_000;
	const issue = (id, priority) => ({ short_id: id, title: id, status: "open", priority, labels: [], created_at: "2026-01-01T00:00:00Z", child_counts: { open: 0, total: 0 }, metadata: { "work.status": "ready" } });
	// the tree orders siblings by priority (b before a); notReady's order (a, then b) is the one Find… keeps
	const rows = issueTree([issue("a", 3), issue("b", 1), issue("c", 2)], [], { ready: [{ id: "c" }], notReady: [{ id: "a", why: "someday" }, { id: "b", why: "blocked by c" }] }, NOW);
	expect(rows.map((r) => [r.id, r.queue, r.held ?? null])).toEqual([["b", null, { at: 2, why: "blocked by c" }], ["c", 1, null], ["a", null, { at: 1, why: "someday" }]]);
	const long = "x".repeat(200);
	const found = findOf([{ dir: "/r/p", name: "p", detail: "1/2", sessions: [{ id: "run 1", issue: "s1", title: long, role: "generator", state: "working", pane: 7 }], issues: rows }]);
	expect(found.map((r) => `${r.kind} ${r.label.slice(0, 8)} | ${r.detail}`)).toEqual(["project p | 1/2", `session s1 xxxxx | p · generator · working`, "issue c c | p · #1 in queue", "issue a a | p · held: someday", "issue b b | p · held: blocked by c"]);
	expect([found[1].label.length, found[1].label.endsWith("…")]).toEqual([120, true]);
	const many = Array.from({ length: FIND_ROWS }, (_, n) => ({ id: `run ${n}`, issue: `s${n}`, title: "t", role: null, state: "working", pane: n }));
	const capped = findOf([{ dir: "/r/p", name: "p", detail: "", sessions: many, issues: rows }]);
	expect([capped.length, capped.at(-1)]).toEqual([FIND_ROWS + 2, { id: "more /r/p", kind: "more", dir: "/r/p", project: "p", label: "3 more in p", detail: "opens its Issues tab" }]);
});

describe("the block's toast", () => {
	const sections = [{ dir: "/a" }, { dir: "/b" }];
	const info = { key: "human /a a9", dir: "/a", level: "info", text: "alpha: Pick a name needs you", sub: "a9 · which name?" };
	const alert = { key: "alert /a t1", dir: "/a", level: "error", text: "alpha: a1 is blocked", sub: "" };
	const merged = { key: "main /b f1", dir: "/b", level: "success", text: "beta: b2 reached main, pushed", sub: "Title b2" };
	test("notices new together share one toast at the most severe level, its texts and subs most severe first", () => {
		const seen = toastOf([], sections, null).seen; // the first answer: only learns
		expect(toastOf([merged, info, alert], sections, seen).toast).toEqual({ level: "error", text: "alpha: a1 is blocked · alpha: Pick a name needs you · beta: b2 reached main, pushed", sub: "a9 · which name? · Title b2" });
		expect(toastOf([info, alert], sections, seen).toast.level).toBe("error"); // an info, then an alert: the alert's level
		expect(toastOf([info], sections, seen).toast).toEqual({ level: "info", text: info.text, sub: info.sub });
		expect(toastOf([alert], sections, seen).toast).toEqual({ level: "error", text: alert.text, sub: null });
	});
	test("only what's new since the answer before toasts: never on the first, a repo coming into view or a repeat", () => {
		expect(toastOf([info], sections, null).toast).toBeNull();
		const first = toastOf([info], sections, toastOf([], sections, null).seen);
		expect(first.toast.text).toBe(info.text);
		expect(toastOf([info], sections, first.seen).toast).toBeNull(); // still true: no repeat
		expect(toastOf([info], sections, toastOf([], [{ dir: "/b" }], null).seen).toast).toBeNull(); // alpha wasn't shown before
		expect(toastOf([info], sections, toastOf([], sections, null).seen).toast).not.toBeNull(); // gone, then back: new again
	});
});
