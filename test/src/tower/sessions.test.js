// Sessions (src/tower/sessions.js): each project's Sessions rows and their states, checks and waits, free slots, the dock, session details, history, tools and targets.
import { expect } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { homePath } from "../../../src/runtime/platform.js";
import { localTime, mins } from "../../../src/runtime/time.js";
import { toolHash } from "../../../src/runtime/tool-root.js";
import { patchDigest } from "../../../src/publish/patch.js";
import { issuesKey } from "../../../src/tower/issues.js";
import { inertMarkdown } from "../../../src/tower/needs.js";
import { SIDEBAR_ROWS } from "../../../src/tower/sidebar.js";
import { issueHistory } from "../../../src/tower/sessions.js";
import { towerView } from "../../../src/tower/tower-view.js";
import { main as nextMain } from "../../../src/loop/next.js";
import { alive, DEAD_PID, endLive, NOW, recentOf, repo, root, spawnLive, test, tower, towerIn, towerRaw, world } from "../../support/tower-world.js";

// A project's Sessions rows as the dashboard draws them (section i's); a row's state is its badge, else its agent's status.
const rowsOf = (v, i = 0) => v.shellSessions[issuesKey(v.sections[i].dir)].rows;
const stateOf = (r) => r.cols.state?.text ?? r.agent.status;
const lineOf = (r) => r.cols.line.text ?? r.cols.line.tool;
const goodStatus = (over = {}) => ({ running: true, slots: 1, main: { status: "ok" }, pending: [], active: [], recent: [], ...over });
const logged = (runId, id, ago, over = {}) => ({ runId, id, role: "generator", title: `Title ${id}`, start: new Date(NOW - (ago + 10) * 60_000).toISOString(), end: new Date(NOW - ago * 60_000).toISOString(), exit: 0, status: "open", labels: [], landed: false, handoff: { reported: null, commit: "c".repeat(40), acceptance: { closed: 0, total: 0 } }, notes: [], omp: null, ...over });
const log = (x, records) => x.put("log.jsonl", records.map((rec) => JSON.stringify(rec)).join("\n") + "\n");
// The selected row's issue history (detail.history), as "label: text" lines per kv part and "cell | cell" lines per table part (Attempts).
const spansText = (c) => (typeof c === "string" ? c : c.map((s) => s.t).join(""));
const history = (t) => Object.fromEntries(t.detail.history.map((h) => [h.title, h.rows ? h.rows.map((row) => row.map(spansText).join(" | ")) : h.facts.map(([k, v]) => `${k}: ${spansText(v)}`)]));

// verify/ as roundhouse verify leaves it (holder.<slot>.json, wait-<arrival ms>-<pid>.json), with live stand-in processes as their pids.
test("checks waiting for the verification lock say so and name the holder: a session's in its row, the main check on main, others as rows; dead ones vanish", async () => {
	const r = root(), now = NOW;
	const a = await repo(r, "alpha");
	const live = spawnLive(3);
	try {
		a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 2 });
		a.put("loop.lock/board.json", { draining: false, idle: null, waits: [], checking: a.sha, waitingOnYou: [], alerts: {} });
		a.put("runs/r1.json", { runId: "r1", id: "a1", role: "evaluator", title: "First", state: "running", session: "a1-r1", start: now - 5 * 60_000 });
		a.put("runs/r2.json", { runId: "r2", id: "a2", role: "generator", title: "Second", state: "running", session: "a2-r2", start: now - 5 * 60_000 });
		const rec = (p, over) => ({ pid: p.pid, session: null, issue: null, since: now - 2 * 60_000, cwd: a.dir, ...over });
		a.put("verify/holder.0.json", { pid: process.pid, for: "a2", session: "a2-r2", issue: "a2", since: now - 4 * 60_000, cwd: a.dir });
		a.put(`verify/wait-${now - 3}-${live[2].pid}.json`, rec(live[2], { for: "by hand" })); // the line is arrival order, not file order
		a.put(`verify/wait-${now - 5}-${live[0].pid}.json`, rec(live[0], { for: "merge feat", session: "a1-r1", issue: "a1" }));
		a.put(`verify/wait-${now - 6}-${DEAD_PID}.json`, rec({ pid: DEAD_PID }, { for: "dead" })); // first, but dead: skipped
		a.put(`verify/wait-${now - 4}-${live[1].pid}.json`, rec(live[1], { for: "main check" }));
		const held = "held by a2 (4 min)";
		const rows = rowsOf(await tower(a.dir));
		expect(rows.map(stateOf)).toEqual(["waiting for verification", "checking", "waiting for verification"]);
		expect(lineOf(rows[0])).toContain(`waits for the check, 1st in line · 2 min · ${held}`);
		expect(lineOf(rows[1])).toContain("runs the check · 4 min");
		expect(lineOf(rows[2])).toContain(`waits for the check, 2nd in line · 2 min · ${held}`);
		expect(rows[2].agent.task).toContain("by hand");
		endLive(live); // the waits ended (started, failed or cancelled): their files may stay behind
		expect(rowsOf(await tower(a.dir)).map(stateOf)).toEqual(["running", "checking"]);
	} finally { endLive(live); }
});

test("the block lists a waiting merge 1st in line, ahead of session checks that asked before it", async () => {
	const r = root(), now = NOW;
	const a = await repo(r, "alpha");
	const live = spawnLive(2);
	try {
		a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 2 });
		a.put("loop.lock/board.json", { draining: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: {} });
		a.put("runs/r1.json", { runId: "r1", id: "a1", role: "evaluator", title: "First", state: "running", session: "a1-r1", start: now - 5 * 60_000 });
		a.put("runs/r2.json", { runId: "r2", id: "a2", role: "generator", title: "Second", state: "running", session: "a2-r2", start: now - 5 * 60_000 });
		a.put("verify/holder.0.json", { pid: process.pid, for: "a3", since: now - 4 * 60_000, cwd: a.dir });
		const rec = (p, over) => ({ pid: p.pid, issue: null, cwd: a.dir, ...over });
		a.put(`verify/wait-${now - 9}-${live[0].pid}.json`, rec(live[0], { for: "a2", session: "a2-r2", issue: "a2", since: now - 9 }));
		a.put(`verify/wait-${now - 5}-${live[1].pid}.json`, rec(live[1], { for: "merge feat", session: "a1-r1", issue: "a1", since: now - 5, merge: true }));
		const v = await tower(a.dir);
		const row = (id) => lineOf(rowsOf(v).find((x) => x.agent.name.includes(id)));
		expect(row("a1")).toContain("waits for the check, 1st in line");
		expect(row("a2")).toContain("waits for the check, 2nd in line");
	} finally { endLive(live); }
});

test("check holders, waits and heading show their own ages, warn only over 15 minutes, and clear when absent", async () => {
	const now = 2_000_000, minute = 60_000;
	const holder = { pid: 1, for: "a2", issue: "a2", session: "a2-run", slot: 0, since: now - 4 * minute };
	const waiter = { pid: 2, for: "a1", session: "a1-run", since: now - 12 * minute, position: 1 };
	const status = { running: true, slots: 2, main: { status: "ok" }, pending: [], active: [
		{ runId: "r1", id: "a1", title: "First", session: "a1-run", start: 0 },
		{ runId: "r2", id: "a2", title: "Second", session: "a2-run", start: 0 },
	], verify: { concurrent: 1, holders: [holder], waiting: [waiter, { ...waiter, pid: 3, session: null, position: 2 }, { ...waiter, pid: 4, session: null, position: 3 }] } };
	const view = () => towerView([{ dir: "/alpha", name: "alpha", status }], now);
	expect(lineOf(rowsOf(view())[0])).toContain("waits for the check, 1st in line · 12 min · held by a2 (4 min)");
	expect(lineOf(rowsOf(view())[1])).toContain("runs the check · 4 min");
	// each session's tone: its state badge's
	for (const record of [holder, waiter]) {
		const original = record.since;
		for (const ms of [14 * minute, 15 * minute, 15 * minute + 1]) {
			record.since = now - ms;
			const row = rowsOf(view())[record === holder ? 1 : 0], tone = ms > 15 * minute ? "warning" : "info";
			expect(row.cols.state.tone).toBe(tone);
		}
		record.since = original;
	}
	status.verify = { concurrent: 1, holders: [{ ...holder, session: null, for: "main check" }], waiting: [] };
	expect(rowsOf(view())).toHaveLength(2); // main's check does not get a duplicate external row
	status.verify.holders[0].for = "merge feat";
	expect(rowsOf(view())[2].cols.state).toEqual({ text: "checking", tone: "info" });
	expect(lineOf(rowsOf(view())[2])).toContain("runs the check · 4 min");
	expect(rowsOf(view())[2].agent.task).toContain("merge feat");
	status.verify = { concurrent: 1, holders: [], waiting: [] };
	expect(rowsOf(view()).map(stateOf)).not.toContain("checking");
});

test("several held slots and another repo's checks in machine scope: each is named, another repo's by its repo", async () => {
	const now = 2_000_000, minute = 60_000;
	const status = { running: true, slots: 1, main: { status: "ok" }, pending: [], active: [{ runId: "r1", id: "a1", title: "First", session: "a1-run", start: 0 }],
		verify: { scope: "machine", concurrent: 2, repo: "alpha", common: "/alpha/.git", holders: [
			{ pid: 1, for: "ab12", issue: "ab12", repo: "webapp", common: "/webapp/.git", slot: 0, since: now - 4 * minute },
			{ pid: 2, for: "main check", issue: null, repo: "api", common: "/api/.git", slot: 1, since: now - 2 * minute },
		], waiting: [{ pid: 3, for: "a1", issue: "a1", session: "a1-run", repo: "alpha", common: "/alpha/.git", since: now - minute, position: 1 }] } };
	const rows = rowsOf(towerView([{ dir: "/alpha", name: "alpha", status }], now));
	expect(lineOf(rows[0])).toContain("waits for the check, 1st in line · 1 min · 2 of 2 slots held: webapp ab12 (4 min), api main check (2 min)");
	expect(rows.slice(1).map((r) => [stateOf(r), r.agent.task, lineOf(r)])).toEqual([
		["checking", "webapp ab12", "runs the check · 4 min"],
		["checking", "api main check", "runs the check · 2 min"],
	]);
});

test("held-back issues have no rows and no word in a free slot's row: every free slot reads alike, and the section's held line names each hold", async () => {
	const wait = (id, title, over = {}) => ({ id, title, with: "a1", withTitle: "First", why: "same files", ...over });
	const sectionOf = (idle, waits) => {
		const status = { running: true, slots: 3, main: { status: "ok" }, pending: [], verify: { concurrent: 1, holders: [], waiting: [] }, active: [{ runId: "r1", id: "a1", title: "First", start: 0 }], idle, waits };
		const v = towerView([{ dir: "/alpha", name: "alpha", status }], 1_000), s = v.shellSessions[issuesKey("/alpha")];
		expect(s.rows.some((r) => r.id.startsWith("wait "))).toBe(false);
		return s;
	};
	const idleRows = (s) => s.rows.filter((r) => r.id.startsWith("idle ")).map(({ id, ...r }) => r);
	// several holds: each named by its id in one line, no slot row saying any of it
	const many = sectionOf({ slots: 2, reason: null }, [wait("a2", "Second"), wait("a3", "Third", { why: "linked in kata" }), wait("a4", "Fourth")]);
	expect(many.held).toBe("3 held back: a2 waits for a1 (same files); a3 waits for a1 (linked in kata); a4 waits for a1 (same files)");
	const [first, second] = idleRows(many);
	expect(first).toEqual(second);
	expect(first).toMatchObject({ disabled: "A free slot: the loop starts a session here when it can.", agent: { task: "Waiting for a ready issue" }, cols: { role: null, state: null, line: { text: "" } } });
	expect(JSON.stringify(idleRows(many))).not.toContain("held back");
	// another reason keeps its own words, in every free slot alike; the held line stays
	const paused = sectionOf({ slots: 2, reason: "paused" }, [wait("a2", "Second")]);
	expect(idleRows(paused).map((r) => r.agent.task)).toEqual(["paused", "paused"]);
	expect(paused.held).toBe("1 held back: a2 waits for a1 (same files)");
	expect(sectionOf({ slots: 1, reason: "nothing is ready" }, []).held).toBe(null);
	// every slot busy: the loop reports no idle slots and no slot row; the held line still names the hold
	const busy = sectionOf(null, [wait("a2", "Second")]);
	expect(idleRows(busy)).toEqual([]);
	expect(busy.held).toBe("1 held back: a2 waits for a1 (same files)");
});

test("each free slot is its own muted placeholder after the busy ones, on the project's card too; a loop with none free has none", () => {
	const status = (busy) => ({ running: true, slots: 4, main: { status: "ok" }, pending: [], verify: { concurrent: 1, holders: [], waiting: [] },
		active: Array.from({ length: busy }, (_, i) => ({ runId: `r${i}`, id: `a${i}`, title: `Issue ${i}`, start: 0 })), idle: busy < 4 ? { slots: 4 - busy, reason: "nothing is ready" } : null });
	const section = (busy) => towerView([{ dir: "/alpha", name: "alpha", status: status(busy) }], 1_000);
	const one = rowsOf(section(1));
	expect(one.map((r) => r.id)).toEqual(["run r0", "idle /alpha 1", "idle /alpha 2", "idle /alpha 3"]);
	for (const r of one.slice(1)) {
		// a placeholder: muted, no issue, cost or age, nothing selects it
		expect(r).toMatchObject({ disabled: expect.any(String), cols: { role: null, state: null }, agent: { name: "idle", status: "idle" } });
		expect(r.agent.stats).toBeUndefined();
	}
	expect(rowsOf(section(4)).map((r) => r.id)).toEqual(["run r0", "run r1", "run r2", "run r3"]);
});

test("agents' live states show on their sessions' rows, never as Needs you requests; the status line covers a running loop's repo and its worktrees", async () => {
	const r = root(), now = NOW;
	const a = await repo(r, "alpha"), b = await repo(r, "beta");
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 4 });
	a.put("loop.lock/board.json", { draining: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: { r4: "approval" } });
	const run = (id, tab, start) => a.put(`runs/${id}.json`, { runId: id, id: `a${id}`, role: "generator", title: `T${id}`, state: "running", start: now - start * 60_000, tab, stateFile: join(a.dir, `.git/roundhouse/runs/${id}.state.json`) });
	run("r1", "11", 4); run("r2", "12", 3); run("r3", "13", 2); run("r4", "14", 1);
	a.put("runs/r3.state.json", { state: "waiting_input", since: new Date(now).toISOString(), activity: new Date(now).toISOString(), ask: { id: "call-7", since: new Date(now).toISOString() } }); // a live omp ask
	a.put("checks.json", { results: { [a.sha]: { status: "ok", at: 1 } } });
	b.put("runs/r9.json", { runId: "r9", id: "b1", role: "evaluator", title: "Left over", state: "running", start: now, tab: "21" });
	// a worktree outside the repo's folder, and no pane in it: the status line still covers it
	a.r.worktree(join(r, "alpha-w1"), "w1");
	const view = (agents, asked = {}) => tower("--agents", JSON.stringify(agents), "--asked", JSON.stringify(asked), a.dir, b.dir);
	// r4's approval alert outranks its agent's state; r1 has no agent listed. A live ask and a live approval are their
	// sessions' states, reached on their rows: no durable request, so nothing counts as needing you
	let v = await view({ 12: "working", 13: "waiting_input", 14: "waiting_input", 21: "idle" }, { 12: "stale", 13: "Pick one" });
	expect(v.title).toBe("Roundhouse · 4/4 busy");
	expect(rowsOf(v).map((r) => [stateOf(r), r.agent.name, lineOf(r)])).toEqual([
		["asks you", "ar3", "Pick one"], ["wants approval", "ar4", "wants approval for a tool in its tab"], ["running", "ar1", "Working…"], ["running", "ar2", "Working…"],
	]);
	const alphaTabs = v.shell.projects[0].tabs;
	expect([alphaTabs.find((t) => t.id === "sessions").count, v.shell.projects[0].needs, v.sidebar.totals.needs]).toEqual([4, 0, 0]);
	expect(rowsOf(v, 1).map((r) => [stateOf(r), r.cols.state?.tone])).toEqual([["idle", "muted"]]); // idle: nothing to act on
	expect(rowsOf(v)[1].cols.state).toEqual({ text: "wants approval", tone: "warning" });
	expect(v.sessions["13"]).toEqual({ project: "alpha", issue: "ar3", role: "generator", title: "Tr3" });
	expect(v.sessions["21"]).toEqual({ project: "beta", issue: "b1", role: "evaluator", title: "Left over" });
	// what a waiting agent asked goes to its row's target ("" when it said nothing); others have none
	expect([v.targets["run r3"].asked, v.targets["run r4"].asked, v.targets["run r2"].asked, v.targets["run r1"].asked]).toEqual(["Pick one", null, null, null]);
	expect(v.targets["run r3"].input).toEqual({ kind: "ask", run: "r3", ask: "call-7" });
	expect(v.targets["run r4"].input).toEqual({ kind: "unknown", run: "r4", ask: null }); // an alert's agent also waits, its state says nothing of what for
	expect(v.targets["run r2"].input).toBeNull();
	const segments = [
		{ text: "alpha 4/4 busy", icon: "repeat", command: "plugin.roundhouse.loops" },
		{ text: "main ✓ ok", tone: "success" },
		{ text: "none need you", tone: "muted" },
		{ text: "updated just now", tone: "muted" },
	];
	expect(v.status).toEqual([{ dirs: expect.any(Array), segments }]); // beta runs no loop: nothing
	// the repo, its worktree, and on macOS the /var spelling an agent's pane reports for /private/var
	const unresolved = (p) => (p.startsWith("/private/") ? [p.slice(8)] : []);
	expect(v.status[0].dirs.toSorted()).toEqual([a.dir, join(r, "alpha-w1"), ...unresolved(a.dir), ...unresolved(join(r, "alpha-w1"))].toSorted());
	// a stopped loop's section still names its dirs: Open this pane's project finds it from a pane there
	expect(v.sections[1].dirs).toContain(b.dir);
	// the agent working again: no longer asking; exited or unknown falls back to the record's state
	v = await view({ 13: "working", 14: "exited" }, { 13: "Pick one" });
	expect(v.targets["run r3"].asked).toBe(null);
	expect(v.title).toBe("Roundhouse · 4/4 busy");
	// a session the watch finds stuck is a durable request: it counts, on the status line too
	a.put("loop.lock/board.json", { draining: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: { r4: "stuck" } });
	v = await view({ 13: "working", 14: "working" });
	expect([v.title, v.status[0].segments[2]]).toEqual(["Roundhouse · 4/4 busy · 1 needs you", { text: "1 needs you: 1 alert", tone: "warning" }]);
	a.put("loop.lock/board.json", { draining: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: {} });
	expect((await view({ 13: "garbage" })).status[0].segments[2]).toEqual({ text: "none need you", tone: "muted" });
});

const HELD = { "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human" }; // an issue waiting on you
test("a session omp is retrying shows retrying with its provider's error, then provider failing once the watch alerts; a fallback shows in its model", async () => {
	const now = NOW, at = (min) => new Date(now - min * 60_000).toISOString();
	const reported = { state: "retrying", since: at(3), activity: at(0), tool: null, retry: { attempt: 2, maxAttempts: 10, error: "429 Rate limit exceeded", model: "anthropic/claude-x" } };
	const s = { running: true, slots: 2, main: { status: "ok" }, pending: [], active: [
		{ runId: "r1", id: "a1", role: "generator", title: "First", state: "running", start: now - 60_000, model: "anthropic/claude-x", reported, alert: null },
		{ runId: "r2", id: "a2", role: "generator", title: "Second", state: "running", start: now, model: "anthropic/claude-x", reported: { ...reported, since: at(16), fallback: { from: "anthropic/claude-x", to: "openai/gpt-y" } }, alert: "provider" },
	] };
	const v = towerView([{ dir: "/x/alpha", name: "alpha", listed: true, status: s, last: null, error: null, waiting: [] }], now);
	const rows = rowsOf(v);
	expect(rows.map((r) => [stateOf(r), r.agent.model, lineOf(r)])).toEqual([
		["provider failing", "claude-x → gpt-y", "its model provider keeps failing: omp has retried it for a while"],
		["retrying", "claude-x", "retrying anthropic/claude-x (429 Rate limit exceeded) · 3 min"],
	]);
	expect(rows.map((r) => r.cols.state.tone)).toEqual(["error", "warning"]); // failing: an alert; retrying: omp handles it, no alert yet
});

test("a session held at its provider's usage limit shows when it resumes, with no alert and nothing in Needs you", async () => {
	const now = NOW, at = (min) => new Date(now - min * 60_000).toISOString(), resetsAt = now + 3 * 3_600_000;
	const reported = { state: "usage_limit", since: at(3), activity: at(3), tool: null, usageLimit: { resetsAt: new Date(resetsAt).toISOString(), model: "anthropic/claude-x", error: "usage limit reached" } };
	const s = { running: true, slots: 2, main: { status: "ok" }, pending: [], active: [{ runId: "r1", id: "a1", role: "generator", title: "First", state: "running", start: now - 60_000, model: "anthropic/claude-x", reported, alert: null }] };
	const v = towerView([{ dir: "/x/alpha", name: "alpha", listed: true, status: s, last: null, error: null, waiting: [] }], now);
	const [row] = rowsOf(v);
	expect([stateOf(row), lineOf(row)]).toEqual(["usage limit", `usage limit, resumes at ${localTime(resetsAt)}`]);
	expect(row.cols.state.tone).toBe("info");
});

test("the dock lists finished sessions across loops, newest first, with outcome, criteria, landed commit and cost; rows carry their actions' targets", async () => {
	const r = root(), now = NOW;
	const a = await repo(r, "alpha"), b = await repo(r, "beta");
	for (const x of [a, b]) x.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1 });
	a.put("loop.lock/board.json", { waitingOnYou: [{ id: "a9", title: "Pick a name", why: "which name?" }] });
	a.put("runs/r1.json", { runId: "r1", id: "a1", role: "generator", title: "Running", state: "running", start: now - 3 * 60_000, tab: "42", wt: join(a.dir, ".worktrees/a1"), ompFile: join(a.dir, ".git/roundhouse/runs/r1.omp.json"), model: "anthropic/claude-opus-5-5:high", tier: "heavy", tierP: 0.99 });
	b.put("runs/r2.json", { runId: "r2", id: "b9", role: "evaluator", title: "Unrouted", state: "running", start: now, model: null });
	b.put("runs/r3.json", { runId: "r3", id: "b8", role: "generator", title: "Pinned", state: "running", start: now, model: "cli/model" });
	a.put("runs/r1.omp.json", { id: "s1", file: join(a.dir, "missing.jsonl") });
	mkdirSync(join(a.dir, ".worktrees/a2/.evidence/a2"), { recursive: true });
	a.put("log.jsonl", [
		logged("f1", "a2", 30, { role: "evaluator", status: "closed", landed: true, handoff: { reported: null, commit: "abcdef0123456789".repeat(2) + "abcdef01", acceptance: { closed: 3, total: 3 } }, omp: { session: "sess-f1", cost: 1.25 }, model: "anthropic/claude-sonnet-5-5:low", tier: "light", tierP: 1 }),
		logged("f2", "a3", 5, { work: "blocked", model: null }),
		logged("f3", "a4", 50, { exit: 1 }),
	].map((x) => JSON.stringify(x)).join("\n") + "\n");
	b.put("log.jsonl", [ // logged before roundhouse logged models: no model key, an empty cell
		logged("g1", "b1", 10, { work: "rejected", handoff: { reported: null, commit: "d".repeat(40), acceptance: { closed: 1, total: 2 } } }),
		logged("g2", "b2", 20, { handoff: { reported: { blocker: "no API key" }, commit: "e".repeat(40), acceptance: { closed: 0, total: 1 } } }),
		logged("g3", "b3", 40, { status: "closed", landed: undefined, notes: ["roundhouse/b3 is in main"], title: undefined }), // logged before `landed`; no title: its id stands in
	].map((x) => JSON.stringify(x)).join("\n") + "\n");
	// roundhouse merge's record of a2's publication: on main, push failed; b3 has none (logged before them)
	const a2 = "abcdef0123456789".repeat(2) + "abcdef01";
	a.put(`published/${a2}.json`, { sha: a2, branch: "roundhouse/a2", at: "2026-01-01T00:00:00Z", remote: "origin", push: "failed", error: "remote: denied", retry: "git push origin main" });

	const v = await tower(a.dir, b.dir);
	// a finished row as an agent row: the outcome toned (landed success, sent back and needs-human warning, blocked and failed error), the end as a badge, the run's length as its timer
	const agentOf = (id) => recentOf(v).find((row) => row.id === `done ${id}`).agent;
	expect(agentOf("f1")).toEqual({ name: "a2", task: "Title a2", status: "done", badges: [{ text: "evaluator", tone: "accent" }, { text: "closed", tone: "success" }], model: "claude-sonnet-5-5:low", stats: { cost: 1.25, took: 600_000 } });
	expect(agentOf("g1")).toEqual({ name: "b1", task: "Title b1", status: "aborted", badges: [{ text: "generator", tone: "info" }, { text: "sent back", tone: "warning" }], stats: { took: 600_000 } });
	expect(agentOf("f3")).toMatchObject({ status: "failed", badges: [{ text: "generator", tone: "info" }, { text: "failed", tone: "error" }] });
	// in Sessions' columns: the outcome as the state badge, the end on its second line
	expect(agentOf("g2").badges[1]).toEqual({ text: "blocked", tone: "error" });
	// Recent's pages are each project's own, newest first within each
	// a running session's model cell: selector without its provider, no tier even when routed; the role name when nothing resolved it; a pinned one
	const modelOf = (i, id) => rowsOf(v, i).find((row) => row.agent.name === id).agent.model;
	expect([modelOf(0, "a1"), modelOf(1, "b9"), modelOf(1, "b8")]).toEqual(["claude-opus-5-5:high", "@default", "model"]);
	// each row's card: its facts and, for a session, its agent with the age that counts on while it runs
	const { detail: d1, ...t1 } = v.targets["run r1"];
	expect(t1).toEqual({ dir: a.dir, id: "a1", pane: 42, evidence: join(a.dir, ".worktrees/a1/.evidence/a1"), hasEvidence: false, asked: null, input: null, alert: null, reason: null, clear: null, question: null });
	const { agent: { stats, ...agent }, history: _running, lifecycle, ...card } = d1;
	expect(lifecycle.map((s) => `${s.id} ${s.status}`)).toEqual(["claimed done", "generator active", "precheck pending", "evaluator pending", "main pending"]);
	// each fact carries where the session sheet shows it: the head (state, role, model, project), a tile or the kv
	expect(card).toEqual({ head: [{ t: "a1", s: "code" }, { t: "  Running" }], meta: "alpha · generator", stage: "generator working",
		sub: [{ t: "alpha · generator", s: "muted" }, { t: " · ", s: "muted" }, { t: "running", s: "success" }, { t: " · claude-opus-5-5:high", s: "muted" }], tone: "success", facts: [
		["State", [{ t: "running", s: "success" }], "head"], ["Role", [{ t: "generator" }], "head"], ["Model", [{ t: "claude-opus-5-5:high", s: "code" }], "head"], ["Project", [{ t: "alpha" }], "head"], ["Started", [{ t: "3m ago", s: "mono" }], "tile"],
		["Cost", [{ t: "unknown", s: "muted" }], "tile"], ["Worktree", [{ t: join(a.dir, ".worktrees/a1"), s: "path" }], "kv"],
		["Issue spend", [{ t: "$0.00 completed, unknown (1 cost unknown) active" }], "kv"],
	], live: [] }); // a running session whose omp hasn't reported its context or subagents: neither part
	expect(agent).toEqual({ name: "a1", task: "Running", status: "running", badges: [{ text: "generator", tone: "info" }] });
	expect(stats.age).toBeGreaterThanOrEqual(3 * 60_000);
	expect(stats.age).toBeLessThan(4 * 60_000);
	const { detail: df1, ...tf1 } = v.targets["done f1"];
	expect(tf1).toEqual({ dir: a.dir, id: "a2", pane: null, evidence: join(a.dir, ".worktrees/a2/.evidence/a2"), hasEvidence: true, asked: null, input: null, alert: null, reason: null, clear: null, question: null });
	const { history: _finished, lifecycle: finishedLife, ...df1Card } = df1;
	expect(finishedLife.every((s) => s.status === "done")).toBe(true); // on main: every step done
	// a finished session's head has no state: its outcome is a kv fact, as its end, criteria and commit
	expect(df1Card).toEqual({ head: [{ t: "a2", s: "code" }, { t: "  Title a2" }], meta: "alpha · evaluator", agent: null, stage: "on main",
		sub: [{ t: "alpha · evaluator", s: "muted" }, { t: " · claude-sonnet-5-5:low", s: "muted" }], tone: null, facts: [
		["Outcome", [{ t: "closed", s: "success" }], "kv"], ["Role", [{ t: "evaluator" }], "head"], ["Model", [{ t: "claude-sonnet-5-5:low", s: "code" }], "head"], ["Project", [{ t: "alpha" }], "head"], ["Ended", [{ t: "30m ago", s: "mono" }], "kv"], ["Criteria", [{ t: "3/3", s: "mono" }], "kv"],
		["Commit", [{ t: "abcdef01", s: "mono" }, { t: " push failed", s: "error" }], "kv"], ["Cost", [{ t: "$1.25", s: "mono" }], "tile"], ["Worktree", [{ t: "not recorded", s: "muted" }], "kv"],
		["Issue spend", [{ t: "$1.25 completed, $0.00 active" }], "kv"],
	] });
	expect(v.notices.map((n) => [n.key, n.dir, n.text, n.sub])).toEqual([
		[`main ${a.dir} f1`, a.dir, "alpha: a2 reached main, push failed", "Title a2"],
		[`push ${a.dir} ${a2}`, a.dir, "alpha: abcdef01 is on main but its push to origin failed", "Retry: roundhouse push"],
		[`human ${a.dir} a9`, a.dir, "alpha: Pick a name needs you", "a9 · which name?"],
		[`main ${b.dir} g3`, b.dir, "beta: b3 reached main, push unknown", ""],
	]);
});

test("a session whose merge found its commit already on main shows on main, already published, with no push warning", async () => {
	const r = root(), a = await repo(r, "alpha"), sha = "f".repeat(40);
	a.put("log.jsonl", JSON.stringify(logged("f1", "a1", 5, { role: "evaluator", status: "closed", landed: true, handoff: { reported: null, commit: sha, acceptance: { closed: 1, total: 1 } } })) + "\n");
	// roundhouse merge's record of a no-op merge (src/publish/merge.js: push "already")
	a.put(`published/${sha}.json`, { sha, branch: "roundhouse/a1", at: "2026-01-01T00:00:00Z", push: "already" });
	const v = await tower(a.dir);
	expect(v.targets["done f1"].detail.facts.find((f) => f[0] === "Commit")[1].map((s) => s.t).join("")).toBe("ffffffff already there");
	expect(v.notices.map((n) => n.text)).toEqual(["alpha: a1 reached main, already there"]);
	expect(JSON.stringify(v)).not.toContain("push unknown");
});

test("a finished row's outcome badge: handed off and landed read success even though the sheet's Outcome keeps to review as info; a record without times has no timer or end badge", async () => {
	const r = root(), a = await repo(r, "alpha");
	a.put("log.jsonl", [logged("f1", "a1", 5, { work: "review" }), logged("f2", "a2", 6, { start: undefined, end: undefined }), logged("f3", "a3", 7, { work: "approved" })].map((x) => JSON.stringify(x)).join("\n") + "\n");
	const v = await tower(a.dir), agent = (id) => recentOf(v).find((row) => row.id === `done ${id}`).agent;
	expect(agent("f1").badges[1]).toEqual({ text: "to review", tone: "success" });
	expect(agent("f3").badges[1]).toEqual({ text: "approved", tone: "success" });
	expect(agent("f1").status).toBe("done");
	expect(v.targets["done f1"].detail.facts[0]).toEqual(["Outcome", [{ t: "to review", s: "info" }], "kv"]);
	expect(agent("f2").badges).toEqual([{ text: "generator", tone: "info" }, { text: "unfinished", tone: "muted" }]);
	expect(agent("f2").stats).toEqual({});
});

// local time h:00 (plus m minutes) of the day n days before today (the clock's), as a publish record's timestamp
const daysAgo = (n, h = 12, m = 0) => { const t = new Date(NOW); return new Date(t.getFullYear(), t.getMonth(), t.getDate() - n, h, m).toISOString(); };
const localDay = (n) => { const t = new Date(NOW), d = new Date(t.getFullYear(), t.getMonth(), t.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const published = (x, n, push, at, over = {}) => { const sha = String(n).padStart(40, "0"); x.put(`published/${sha}.json`, { sha, branch: `roundhouse/i${n}`, at, remote: "origin", push, ...over }); };

test("a selected row's detail lists its issue's attempts oldest first with outcomes; the total sums known costs and names unknown ones", async () => {
	const r = root(), now = NOW;
	const a = await repo(r, "alpha");
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 2 });
	// a session of a3 running now, after one logged attempt
	a.put("runs/r9.json", { runId: "r9", id: "a3", role: "evaluator", title: "Live", state: "running", start: now - 5 * 60_000 });
	log(a, [
		logged("g1", "a1", 120, { work: "review", omp: { session: "s-g1", cost: 2 } }),
		logged("x1", "a2", 110, { omp: { cost: 9 } }), // another issue: never in a1's history
		logged("e1", "a1", 90, { role: "evaluator", work: "rejected", omp: { session: "s-e1", cost: 1.5 } }),
		logged("g2", "a1", 60, { work: "review", omp: null }), // the repair, its cost unknown
		logged("g3", "a3", 30, { work: "review", omp: { cost: 0.75 } }),
	]);
	const v = await tower(a.dir);
	const h = history(v.targets["done g2"]);
	expect(h.Attempts).toEqual([
		"1 | generator | 2h10m ago | 10m | to review | $2.00",
		"2 | evaluator | 1h40m ago | 10m | sent back | $1.50",
		"3 | generator | 1h10m ago | 10m | to review | unknown",
		" | Total |  |  |  | $3.50 + 1 unknown",
	]);
	// any of the issue's rows shows the same history
	expect(history(v.targets["done e1"]).Attempts).toEqual(h.Attempts);
	// a running session: its logged attempts, then the one it runs now
	expect(history(v.targets["run r9"]).Attempts).toEqual([
		"1 | generator | 40m ago | 10m | to review | $0.75",
		"2 | evaluator | 5m ago | — | running | unknown",
		" | Total |  |  |  | $0.75 + 1 unknown",
	]);
});

// The cause each retry worked on goes log.jsonl → status --json issues[id] → the tower's History, the same after the attempt
// ends as while it runs: a finished conflict retry still says Rebasing. A record logged before causes has none, and none is guessed.
test("History keeps each logged retry's cause through status: review, verification and conflict, a legacy record none, the live attempt its own", async () => {
	const r = root(), now = NOW;
	const a = await repo(r, "alpha");
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 2 });
	a.put("runs/r9.json", { runId: "r9", id: "a1", role: "generator", cause: "conflict", title: "Live", state: "running", start: now - 5 * 60_000 });
	const back = { role: "evaluator", work: "rejected" };
	log(a, [
		logged("g1", "a1", 200), logged("e1", "a1", 180, back),
		logged("g2", "a1", 160, { cause: "review" }), logged("e2", "a1", 140, back),
		logged("g3", "a1", 120, { cause: "verification" }), logged("e3", "a1", 100, back),
		logged("g4", "a1", 80, { cause: "conflict" }), logged("e4", "a1", 60, back),
		logged("g5", "a1", 40), // a retry logged before the log kept causes
	]);
	const v = await tower(a.dir);
	const roles = (t) => history(t).Attempts.slice(0, -1).map((row) => row.split(" | ")[1]);
	const done = ["generator", "evaluator", "generator · Revising", "evaluator", "generator · Fixing", "evaluator", "generator · Rebasing", "evaluator", "generator"];
	expect(roles(v.targets["done g4"])).toEqual(done);
	expect(roles(v.targets["run r9"])).toEqual([...done, "generator · Rebasing"]);
});

test("the detail shows each criterion's result, the latest handoff and its evidence; what the log doesn't hold reads unknown", async () => {
	const r = root();
	const a = await repo(r, "alpha");
	const acc = (changed, total = 5) => ({ changed, closed: 0, total });
	log(a, [
		logged("g1", "a5", 200, { handoff: { reported: { commit: "1".repeat(40), acceptance: ["c1", "c2", "c3"], evidence: ["old run"], blocker: null }, acceptance: acc([]) }, omp: { cost: 1 } }),
		logged("e1", "a5", 150, { role: "evaluator", handoff: { reported: null, acceptance: acc(["c1", "c2", "c3"].map((id) => ({ id, from: "open", to: "closed" }))) } }),
		logged("e2", "a5", 100, { role: "evaluator", work: "rejected", handoff: { reported: null, acceptance: acc([{ id: "c3", from: "closed", to: "open" }]) } }),
		logged("g2", "a5", 50, { work: "review", handoff: { reported: { commit: "2".repeat(40), acceptance: ["c1", "c2", "c3", "c4"], evidence: [".evidence/a5/detail.png", "bun test test/src/tower/tower.test.js"], blocker: null }, acceptance: acc([]) } }),
		logged("n1", "a6", 40, { handoff: { reported: null, commit: "c".repeat(40), acceptance: { changed: [], closed: 0, total: 0 } } }), // no reported handoff, no criteria
		logged("n2", "a7", 30, { handoff: null }), // logged with no handoff at all
	]);
	const v = await tower(a.dir);
	const h = history(v.targets["done g2"]);
	expect(h.Acceptance).toEqual(["c1: passed", "c2: passed", "c3: failed", "c4: not evaluated", "1 more: unknown"]);
	expect(h.Handoff).toEqual(["Commit: 22222222 (generator)", "Blocker: none", "Claims: c1 c2 c3 c4"]);
	expect(v.targets["done g2"].detail.history.find((x) => x.title === "Evidence links").facts).toEqual([
		["1.", [{ t: ".evidence/a5/detail.png", s: "path" }]], ["2.", [{ t: "bun test test/src/tower/tower.test.js", s: "mono" }]],
	]);
	const none = history(v.targets["done n1"]);
	expect([none.Handoff, none.Acceptance, none["Evidence links"]]).toEqual([["Handoff: unknown"], ["Criteria: none"], ["Links: unknown"]]);
	const bare = history(v.targets["done n2"]);
	expect([bare.Handoff, bare.Acceptance, bare["Evidence links"], bare.Attempts.at(-1)]).toEqual([["Handoff: unknown"], ["Criteria: unknown"], ["Links: unknown"], " | Total |  |  |  | unknown"]);
});

test("the same issue id in two projects shows only its own project's history", async () => {
	const r = root();
	const a = await repo(r, "alpha"), b = await repo(r, "beta");
	const handoff = (n) => ({ reported: { commit: String(n).repeat(40), acceptance: [], evidence: [`.evidence/ab12/${n}.png`], blocker: null }, acceptance: { changed: [], closed: 0, total: 0 } });
	log(a, [logged("a-1", "ab12", 90, { omp: { cost: 1 } }), logged("a-2", "ab12", 60, { role: "evaluator", status: "closed", handoff: handoff(1), omp: { cost: 2 } })]);
	log(b, [logged("b-1", "ab12", 30, { handoff: handoff(7), omp: { cost: 0.25 } })]);
	const v = await tower(a.dir, b.dir);
	const ha = history(v.targets["done a-2"]), hb = history(v.targets["done b-1"]);
	expect(ha.Attempts).toEqual(["1 | generator | 1h40m ago | 10m | unfinished | $1.00", "2 | evaluator | 1h10m ago | 10m | closed | $2.00", " | Total |  |  |  | $3.00"]);
	expect(ha.Handoff[0]).toBe("Commit: 11111111 (evaluator)");
	expect(ha["Evidence links"]).toEqual(["1.: .evidence/ab12/1.png"]);
	expect(hb.Attempts).toEqual(["1 | generator | 40m ago | 10m | unfinished | $0.25", " | Total |  |  |  | $0.25"]);
	expect(hb.Handoff[0]).toBe("Commit: 77777777 (generator)");
	expect(hb["Evidence links"]).toEqual(["1.: .evidence/ab12/7.png"]);
});

// Recent keeps up to 100 finished sessions, newest first, 20 a page.
test("with 60 finished sessions Recent holds all 60 in three pages of 20; past 100 it keeps the newest 100", async () => {
	const r = root(), now = NOW;
	const a = await repo(r, "alpha");
	const log = (n) => a.put("log.jsonl", Array.from({ length: n }, (_, i) => JSON.stringify({ runId: `r${i}`, id: `i${i}`, role: "generator", title: `T${i}`, start: now - (n - i + 1) * 60_000, end: new Date(now - (n - i) * 60_000).toISOString(), exit: 0, status: "open" })).join("\n") + "\n");
	log(60);
	const recent = (v) => v.shellSessions[issuesKey(a.dir)].recent;
	const v = await tower(a.dir);
	expect(recent(v).rows).toHaveLength(60);
	expect(recent(v).size).toBe(20);
	expect(recent(v).rows.map((row) => row.agent.name)).toEqual(Array.from({ length: 60 }, (_, i) => `i${59 - i}`)); // every one, newest first
	expect(recent(v).rows.every((row) => v.ids[row.id] && v.targets[row.id])).toBe(true);
	log(130);
	const w = await tower(a.dir);
	expect([recent(w).rows.length + recent(w).more, recent(w).rows[0].agent.name]).toEqual([100, "i129"]);
});

// What a session's omp reports (omp/extensions/one-shot.js's state file) is current, so it shows as the row's state and second line; a run without a readable report (an older loop's, or a torn file) is plain working.
test("an active row shows its session's reported state and tool; one without a readable report is plain working", async () => {
	const r = root(), now = NOW;
	const a = await repo(r, "alpha");
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 6 });
	a.put("loop.lock/board.json", { draining: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: {} });
	const at = (ago) => new Date(now - ago * 60_000).toISOString();
	const run = (n, title, reported) => {
		const stateFile = join(a.dir, `.git/roundhouse/runs/r${n}.state.json`);
		a.put(`runs/r${n}.json`, { runId: `r${n}`, id: `a${n}`, role: "generator", title, state: "running", start: now - (20 - n) * 60_000, stateFile });
		if (reported !== undefined) a.put(`runs/r${n}.state.json`, reported);
	};
	// an older extension's state file kept a bash command's first line, here holding a synthetic token
	run(1, "Tool", { state: "working", since: at(9), activity: at(4), tool: { name: "bash", command: "API_TOKEN=sk-synthetic0123456789abcdef bun test\nmore", since: at(4) } });
	run(2, "Approval", { state: "waiting_approval", since: at(1), activity: at(1), tool: { name: "bash", command: "rm x", since: at(1) } });
	run(3, "Idle", { state: "idle", since: at(0), activity: at(0), tool: null });
	run(4, "Asking", { state: "waiting_input", since: at(2), activity: at(2), tool: { name: "ask", since: at(2) } });
	run(5, "Unreported");
	run(6, "Torn", "{ not json");
	const v = await tower(a.dir);
	expect(rowsOf(v).map((r) => [r.agent.name, stateOf(r), r.cols.line])).toEqual([
		["a1", "running", { tool: { name: "bash", age: 240_000 } }], // a reported tool by its name alone, never its command
		["a2", "running", { tool: { name: "bash", age: 60_000 } }],
		["a3", "running", { text: "Working…" }],
		["a4", "running", { tool: { name: "ask", age: 120_000 } }],
		["a5", "running", { text: "Working…" }],
		["a6", "running", { text: "Working…" }],
	]);
	// the command reaches no part of the answer: not the rows, the sidebar, the details or the status line
	expect(JSON.stringify(v)).not.toContain("sk-synthetic");
	expect(JSON.stringify(v)).not.toContain("rm x");
});

test("a recent run record without end renders in the dock with an empty date", async () => {
	const recent = [{ runId: "r1", id: "a1", role: "generator", title: "First", state: "done" }, { runId: "r2", id: "a2", role: "generator", title: "Second", state: "done", end: new Date(500).toISOString() }];
	const v = towerView([{ dir: "/a", name: "a", status: goodStatus({ recent }) }], 1_000);
	expect(recentOf(v).map((r) => r.id)).toEqual(["done r2", "done r1"]);
});

test("durations round to whole minutes first; a bad or negative time is empty text, never 60m, NaN, a negative or undefined", async () => {
	const now = NOW, at = (ms) => new Date(now - ms).toISOString();
	expect([3_580_000, 7_199_999, 59_999, 90_000].map(mins)).toEqual(["1h00m", "2h00m", "1m", "2m"]);
	expect([NaN, undefined, -60_000, Infinity].map(mins)).toEqual(["", "", "", ""]);
	const v = towerView([{ dir: "/a", name: "a", listed: true, last: null, error: null, waiting: [{ id: "q1", title: "T", question: { author: "generator", body: "Q?" } }],
		feed: [{ level: "info", text: "hi" }, { time: "not a date", level: "info", text: "hi" }, { time: at(3 * 60_000), level: "info", text: "hi" }],
		status: goodStatus({ active: [{ runId: "r1", id: "a1", role: "generator", state: "running", start: now + 10 * 60_000 }] }) }], now);
	expect(JSON.stringify(v)).not.toMatch(/NaN|undefined|-\d+m\b/);
});

// element-level garbage in a status or its lists: the bad row (or project) costs only itself, and nothing draws NaN or undefined
const clean = (v) => expect(JSON.stringify(v)).not.toMatch(/NaN|undefined|-\d+m\b/);

test("a future time is empty in every ago, and a run with a tab but no title names its session by its issue", () => {
	const now = NOW;
	const feed = [{ time: new Date(now + 1000).toISOString(), level: "info", text: "later" }, { time: new Date(now + 3_600_000).toISOString(), level: "info", text: "much later" }];
	const v = towerView([{ dir: "/a", name: "a", listed: true, feed, waiting: [{ id: "q1", question: { author: "g", body: "Q", at: new Date(now + 1000).toISOString() } }],
		status: goodStatus({ active: [{ runId: "r1", id: "a1", role: "generator", state: "running", start: now + 1000, tab: "5" }] }) }], now);
	expect(v.sessions["5"].title).toBe("a1");
	expect(JSON.stringify(v)).not.toMatch(/0m ago|-0|undefined/);
});

// A session's tool steps come from its omp transcript (status's `steps`) and its stage from its run state and the verify
// queue; what the reads can't place is unknown, and a session without a readable transcript has no step fields at all.
test("sessions report their current tool, recent steps and lifecycle stage; no readable transcript means none of those fields", async () => {
	const r = root(), now = NOW, a = await repo(r, "alpha");
	const at = (s) => new Date(now - s * 1000).toISOString();
	const call = (id, name, args, s, intent) => JSON.stringify({ type: "message", timestamp: at(s), message: { role: "assistant", content: [{ type: "toolCall", id, name, arguments: args, ...(intent && { intent }) }] } });
	const result = (id, name, s, extra = {}) => JSON.stringify({ type: "message", timestamp: at(s), message: { role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text: "out" }], ...extra } });
	const transcript = (name, lines) => { const f = join(r, `${name}.jsonl`); writeFileSync(f, `${lines.join("\n")}\n`); return f; };
	const run = (id, role, state, file, extra = {}) => {
		a.put(`runs/${id}.json`, { runId: id, id: `i-${id}`, role, title: id, state, session: `i-${id}-${id}`, start: now - 60_000, ...(file ? { ompFile: join(a.dir, `.git/roundhouse/runs/${id}.omp.json`) } : {}), ...extra });
		if (file) a.put(`runs/${id}.omp.json`, { id: `s-${id}`, file });
	};
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 6 });
	a.put("loop.lock/board.json", { draining: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: {} });
	run("r1", "generator", "running", transcript("t1", [
		call("c1", "bash", { command: "GH_TOKEN=ghp_synthetic0123456789abcdefghij bun test test/x.test.js\nsecond line" }, 50, "Running the x test"),
		result("c1", "bash", 49, { isError: true, details: { exitCode: 101 } }),
		call("c2", "verify", {}, 40, "Running the precheck"),
		result("c2", "verify", 30, { isError: true, content: [{ type: "text", text: "the precheck failed\n 2 fail\n 10 pass" }] }),
		call("c3", "read", { path: "src/loop/core.js:1-50" }, 20),
		result("c3", "read", 19),
		call("c4", "edit", { input: "PUT ..." }, 10, "Patching core"),
	]));
	run("r2", "evaluator", "running", join(r, "missing.jsonl")); // a sidecar whose transcript isn't there yet
	run("r3", "generator", "launching", null);
	run("r4", "generator", "running", transcript("t4", [])); // a transcript with no call yet: it made none
	run("r5", "evaluator", "running", null);
	run("r6", "generator", "recovery", null, { reason: "tab vanished" });
	a.put("verify/holder.0.json", { pid: process.pid, for: "i-r1", session: "i-r1-r1", issue: "i-r1", since: now - 20_000, cwd: a.dir }); // r1's precheck
	const live = spawnLive(1);
	try {
		a.put(`verify/wait-${now - 1}-${live[0].pid}.json`, { pid: live[0].pid, session: "i-r5-r5", issue: "i-r5", for: "merge i-r5", since: now - 5_000, cwd: a.dir }); // the evaluator's merge check
		const v = await tower(a.dir), d = (id) => v.targets[`run ${id}`].detail;
		expect(["r1", "r2", "r3", "r4", "r5", "r6"].map((id) => [id, d(id).stage])).toEqual([["r1", "precheck"], ["r2", "evaluator reviewing"], ["r3", "claimed"], ["r4", "generator working"], ["r5", "merging"], ["r6", "unknown"]]);
		expect(d("r1").tools).toEqual({
			count: 4, current: { name: "edit", target: "Patching core", ran: 10_000 },
			recent: [
				{ name: "read", target: "src/loop/core.js:1-50", ok: true, note: null, ms: 1000 },
				{ name: "verify", target: "Running the precheck", ok: false, note: "2 failed", ms: 10_000 },
				{ name: "bash", target: "Running the x test", ok: false, note: "exit 101", ms: 1000 },
			],
		});
		expect(d("r4").tools).toEqual({ count: 0, current: null, recent: [] });
		for (const id of ["r2", "r3", "r5", "r6"]) expect([id, "tools" in d(id)]).toEqual([id, false]);
		expect(rowsOf(v).filter((x) => "tool" in x.agent).map((x) => x.id)).toEqual(["run r1"]);
		// the sheet's trace: the steps oldest first, a failed one an error with its note, the call in progress last
		expect(d("r1").trace).toEqual([
			{ id: "s0", icon: "terminal", title: "Ran", target: "Running the x test", status: "error", took: 1000, detail: "exit 101" },
			{ id: "s1", icon: "check", title: "Checked", target: "Running the precheck", status: "error", took: 10_000, detail: "2 failed" },
			{ id: "s2", icon: "doc", title: "Read", target: "src/loop/core.js:1-50", status: "done", took: 1000 },
			{ id: "now", icon: "pen", title: "Editing", target: "Patching core", status: "running", age: 10_000 },
		]);
		expect(d("r4").trace).toEqual([]);
		// a step shows its intent, never its command: the command's token reaches no part of the answer
		expect(JSON.stringify(v)).not.toContain("ghp_synthetic");
		for (const id of ["r2", "r3", "r5", "r6"]) expect([id, "trace" in d(id)]).toEqual([id, false]);
		// its lifecycle at the stage: the precheck active after the generator's work; an unknown stage guesses nothing
		const life = (id) => d(id).lifecycle.map((s) => s.status).join(" ");
		expect([life("r1"), life("r3"), life("r5"), life("r6")]).toEqual(["done done active pending pending", "active pending pending pending pending", "done done done active pending", "pending pending pending pending pending"]);
		// the agent row: the call in progress as its tool line, and its tool count; a row with no transcript read has neither
		const agentOf = (id) => rowsOf(v).find((x) => x.id === `run ${id}`).agent;
		expect([agentOf("r1").tool, agentOf("r1").stats.tools]).toEqual([{ name: "edit", intent: "Patching core", age: 10_000 }, 4]);
		expect(["tool" in agentOf("r2"), "tools" in agentOf("r2").stats, "tools" in agentOf("r4").stats]).toEqual([false, false, false]);
	} finally { endLive(live); }
});

// Tern's agent node draws line 2 as the tool's name then its intent: a call with nothing to show but its name must leave the
// intent out, or the row reads "wait wait". A command is never an intent.
test("an agent row's tool carries an intent only when the call has one or a target; never a command", async () => {
	const r = root(), now = NOW, a = await repo(r, "alpha");
	const at = (s) => new Date(now - s * 1000).toISOString();
	const call = (id, name, args) => JSON.stringify({ type: "message", timestamp: at(5), message: { role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }] } });
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 6 });
	a.put("loop.lock/board.json", { draining: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: {} });
	const run = (id, extra) => a.put(`runs/${id}.json`, { runId: id, id: `i-${id}`, role: "generator", title: id, state: "running", session: `i-${id}-${id}`, start: now - 60_000, ...extra });
	const withTranscript = (id, line) => {
		const file = join(r, `${id}.jsonl`);
		writeFileSync(file, `${line}\n`);
		a.put(`runs/${id}.omp.json`, { id: `s-${id}`, file });
		run(id, { ompFile: join(a.dir, `.git/roundhouse/runs/${id}.omp.json`) });
	};
	const reported = (id, tool) => {
		a.put(`runs/${id}.state.json`, { state: "working", since: at(9), activity: at(4), tool });
		run(id, { stateFile: join(a.dir, `.git/roundhouse/runs/${id}.state.json`) });
	};
	withTranscript("r1", call("c1", "wait", {}));
	withTranscript("r2", call("c2", "bash", { command: "bun test\nmore" }));
	reported("r3", { name: "wait", since: at(4) });
	reported("r4", { name: "bash", command: "bun test\nmore", since: at(4) });
	const v = await tower(a.dir), tool = (id) => rowsOf(v).find((x) => x.id === `run ${id}`).agent.tool;
	expect(tool("r1")).toEqual({ name: "wait", age: 5000 });
	expect(tool("r2")).toEqual({ name: "bash", age: 5000 });
	expect(tool("r3")).toEqual({ name: "wait", age: 4000 });
	expect(tool("r4")).toEqual({ name: "bash", age: 4000 });
});

// A kata issue as `kata list --json` gives it, in project p; a body to show it never reaches the answer.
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


// History keeps each attempt's own cause: the retry that took a sent-back issue says what it revised, fixed or rebased;
// a first attempt and an old record with no cause say nothing of one; a cost the log lacks is unknown, never 0.
test("History: each attempt's role with the cause it worked on, and the known costs' sum naming the unknown ones", () => {
	const at = (m) => new Date(NOW - m * 60_000).toISOString();
	const rec = (role, cause, cost, start) => ({ role, ...(cause && { cause }), start: at(start), end: at(start - 5), omp: cost == null ? null : { cost }, handoff: null, status: "open", work: "review", exit: 0 });
	const [, attempts] = issueHistory([rec("generator", null, 1, 60), rec("evaluator", null, null, 50), rec("generator", "review", 0.5, 40), rec("generator", "verification", 2, 30), rec("generator", "conflict", null, 20)], null, NOW, "/home");
	expect(attempts.rows.slice(0, -1).map((r) => r[1].map((s) => s.t).join(""))).toEqual(["generator", "evaluator", "generator · Revising", "generator · Fixing", "generator · Rebasing"]);
	expect(attempts.rows.at(-1)[5]).toEqual([{ t: "$3.50", s: "mono" }, { t: " + 2 unknown", s: "muted" }]);
});
