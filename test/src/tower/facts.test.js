// The facts every feature reads (src/tower/facts.js): stale, partial, unreadable and malformed reads, outages, and what a waiting agent waits for.
import { expect, spyOn } from "bun:test";
import * as fs from "node:fs";
import { join } from "node:path";
import { issueTree, issuesKey } from "../../../src/tower/issues.js";
import { towerView } from "../../../src/tower/tower-view.js";
import { NOW, repo, root, test, tower, towerIn, towerRaw } from "../../support/tower-world.js";

const goodStatus = (over = {}) => ({ running: true, slots: 1, main: { status: "ok" }, pending: [], active: [], recent: [], ...over });
const clean = (v) => expect(JSON.stringify(v)).not.toMatch(/NaN|undefined|-\d+m\b/);
// the unknown Needs you rows' text: "<project> · <why it can't be read>"
const cant = (v) => v.shellNeeds.rows.filter((r) => r.item.kind === "unknown").map((r) => r.item.detail);
const rowIds = (v, dir) => v.shellSessions[issuesKey(dir)].rows.map((r) => r.id);
const counts = (v) => ({ tab: v.shellNeeds.inbox.all.filters[0].count, projects: Object.fromEntries(v.shell.projects.map((p) => [p.name, p.needs])) });

test("a repo whose state can't be read names the file or the error; the others still show", async () => {
	const r = root();
	const ok = await repo(r, "ok"), torn = await repo(r, "torn"), broken = await repo(r, "broken");
	ok.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 2 });
	ok.put("loop.lock/board.json", { draining: true, idle: null, waits: [], checking: ok.sha, waitingOnYou: [], alerts: {} });
	torn.put("runs/bad.json", "{");
	broken.put("runs", "not a directory");
	const v = await tower(ok.dir, torn.dir, broken.dir);
	expect(v.title).toBe("Roundhouse · 0/2 busy");
	expect(v.sections.map((s) => s.name)).toEqual(["ok", "torn", "broken"]);
	const [o, t, b] = v.sections;
	expect(cant(v)).toEqual([expect.stringMatching(/^torn · Unreadable state: .*\.git\/roundhouse\/runs\/bad\.json$/), expect.stringMatching(/^broken · .*not a directory.*\.git\/roundhouse\/runs/)]);
	expect(JSON.stringify(o.card.main)).toContain("checking");
});

// A stale read (a clean one kept, then the state tears) names the torn file the same way.
test("a kept repo whose state tears names the torn file", async () => {
	const r = root(), a = await repo(r, "alpha");
	const kept = (...args) => towerIn({ TERN_PLUGIN_DATA: join(r, "plugin-data") }, ...args);
	a.put("runs/ok.json", { runId: "ok", id: "a1", role: "generator", state: "recovery", start: NOW });
	expect(cant(await kept(a.dir))).toEqual([]);
	a.put("runs/bad.json", "{");
	const v = await kept(a.dir);
	expect(v.head.stale).toBe(true);
	expect(cant(v)).toEqual([expect.stringMatching(/^alpha · Unreadable state: .*\.git\/roundhouse\/runs\/bad\.json$/)]);
});

test("a stale or unreadable project adds nothing to the title, the stats or the loop totals", async () => {
	const now = NOW;
	const waiting = [{ id: "q1", title: "T", question: { author: "generator", at: new Date(now).toISOString(), body: "Q?" } }];
	const kept = goodStatus({ slots: 2, main: { status: "fail" }, active: [{ runId: "r1", id: "a1", role: "generator", state: "running", start: now, alert: "stuck" }],
		pending: [{ runId: "r2", id: "a2", role: "generator", state: "blocked", reason: "why", start: now }] });
	const stale = { dir: "/x/stale", name: "stale", listed: true, status: null, last: { at: now - 3_600_000, status: kept }, error: "boom", waiting };
	const unreadable = { dir: "/x/gone", name: "gone", listed: true, status: null, last: null, error: "not a repo", waiting };
	const nothing = [
		{ label: "Busy", value: "0/0", sub: "0 loops running" },
		{ label: "Needs you", value: "0", sub: "nothing waits" },
		{ label: "Main", value: "none running" },
		{ label: "Spent today", value: "$0.00", sub: "0 sessions" },
	];
	for (const repo of [stale, unreadable]) {
		const v = towerView([repo], now);
		expect([v.title, v.head.meta, v.shell.stats.slice(0, 3), counts(v).tab, counts(v).projects]).toEqual(["Roundhouse", "1 project · 0 loops running", nothing.slice(0, 3), 0, { [repo.name]: 0 }]);
		expect(v.shellNeeds.rows.map((r) => r.item.kind)).toEqual(["unknown"]); // still listed as unknown, just not counted
	}
	// beside a fresh project, the totals are that project's alone: its loop, its slot, its main all ok
	const v = towerView([stale, { dir: "/x/fresh", name: "fresh", listed: true, status: goodStatus(), last: null, error: null, waiting: [] }], now);
	expect([v.title, v.head.meta]).toEqual(["Roundhouse · 0/1 busy", "2 projects · 1 loop running"]);
	expect(v.shell.stats.slice(0, 3)).toEqual([{ label: "Busy", value: "0/1", sub: "1 loop running" }, nothing[1], { label: "Main", value: "all ok", tone: "success" }]);
});

test("an outage before any successful read is unavailable, not fresh or stuck", async () => {
	const r = root(), a = await repo(r, "alpha");
	const p = await towerRaw(["--outage", "refresh failed", "--project", a.dir], { TERN_PLUGIN_DATA: join(r, "plugin-data") });
	expect(p.code).toBe(0);
	const v = JSON.parse(p.out);
	expect(v.head).toMatchObject({ stale: true, error: "refresh failed" });
	expect(v.head.updated).toContain("unavailable");
	expect(cant(v)).toEqual(["alpha · refresh failed"]);
	expect(v.shellSessions[issuesKey(a.dir)].rows).toEqual([]);
	expect(v.notices).toEqual([]);
});

test("a repo whose status lacks active, pending or main is an error section while the others render", async () => {
	const good = { dir: "/good", name: "good", status: goodStatus() };
	for (const key of ["active", "pending", "main"]) {
		const { [key]: _, ...broken } = goodStatus();
		const v = towerView([good, { dir: "/bad", name: "bad", status: broken }], 1_000);
		expect(v.sections.map((s) => s.name)).toEqual(["good", "bad"]);
		expect(cant(v)).toEqual([expect.stringContaining(`no usable ${key}`)]);
		expect(v.shellSessions[issuesKey("/bad")].rows).toEqual([]);
	}
	// a kept good read stands in, stale, when a fresh one is misshapen
	const v = towerView([{ dir: "/bad", name: "bad", status: { running: true }, last: { at: 0, status: goodStatus() } }], 1_000);
	expect(v.head.stale).toBe(true);
});

test("null and non-object entries in active, pending, recent and waiting are dropped; the good rows beside them still draw", () => {
	const now = NOW;
	const run = { runId: "r1", id: "a1", role: "generator", title: "First", state: "running", start: now - 60_000, tab: "5" };
	const done = { runId: "r2", id: "a2", role: "generator", title: "Second", state: "done", end: new Date(now - 1000).toISOString() };
	const junk = [null, undefined, 7, "x", [], {}, { id: null }];
	const v = towerView([{ dir: "/a", name: "a", listed: true, waiting: [...junk, { id: "q1", title: "Q", question: { author: "g", body: "Why?" } }],
		status: goodStatus({ active: [...junk, run], pending: [...junk, { runId: "r3", id: "a3", role: "generator", state: "blocked", reason: "no" }], recent: [...junk, done], waitingOnYou: junk }) }], now);
	expect(rowIds(v, "/a")).toEqual(["run r1", "run r3"]);
	expect(v.sessions["5"].issue).toBe("a1");
	clean(v);
});

test("a waiting that isn't a list, an agents or asked map that is null, and feed entries that aren't objects draw as none", () => {
	for (const waiting of ["oops", { id: "x" }, 5, [null]]) {
		const v = towerView([{ dir: "/a", name: "a", listed: true, waiting, feed: [null, 3, "x"], status: goodStatus({ active: [{ runId: "r1", id: "a1", role: "generator", state: "running", start: NOW, tab: "5" }] }) }], NOW, null, null);
		expect(rowIds(v, "/a")).toEqual(["run r1"]);
		clean(v);
	}
});

test("a recent that is a string is no records, not one per character; slots that isn't a count shows no number", () => {
	const v = towerView([{ dir: "/a", name: "a", listed: true, status: goodStatus({ recent: "done", slots: "x" }) }], NOW);
	expect(v.title).toBe("Roundhouse");
	expect(rowIds(v, "/a")).toEqual([]);
	clean(v);
});

test("malformed towerView input costs only its project: a status of the wrong type or shape is its error, garbage kept state or a missing waiting list nothing, and non-object live maps are no agent data", () => {
	const now = NOW;
	const listed = (name, over) => ({ dir: `/x/${name}`, name, listed: true, last: null, error: null, waiting: [], ...over });
	const repos = [listed("str", { status: "nope" }), listed("arr", { status: [] }), listed("main", { status: goodStatus({ main: "ok" }) }),
		listed("last", { status: null, error: "boom", last: { at: "x", status: "y" } }), listed("nowait", { status: goodStatus(), waiting: null }),
		listed("good", { status: goodStatus({ active: [{ runId: "r1", id: "a1", role: "generator", title: "First", state: "running", start: now, tab: "0" }] }) })];
	const v = towerView(repos, now);
	expect(v.sections.map((s) => s.name)).toEqual(["str", "arr", "main", "last", "nowait", "good"]);
	expect(cant(v)).toEqual(["str · roundhouse status --json has no usable active, pending, main", "arr · roundhouse status --json has no usable active, pending, main",
		"main · roundhouse status --json has no usable main", "last · boom"]);
	expect(repos.map((x) => rowIds(v, x.dir).length)).toEqual([0, 0, 0, 0, 0, 1]);
	expect([v.title, v.head.meta, v.head.stale]).toEqual(["Roundhouse · 1/2 busy", "6 projects · 2 loops running", true]);
	clean(v);
	for (const [agents, asked] of [["x", "y"], [[1], [2]], [42, true]]) expect(towerView(repos, now, agents, asked)).toEqual(v);
});

// What a waiting_input agent waits for comes from the omp's reported state on a fresh, whole read, never from the last message:
// ask (free text answers it), approval and unknown (Show tab only).
test("a waiting agent's input kind: ask only on a fresh read reporting an ask id; approval; everything else unknown", () => {
	const now = NOW, iso = new Date(now).toISOString();
	const run = (n, reported) => ({ runId: `r${n}`, id: `a${n}`, role: "generator", title: `T${n}`, state: "running", start: now, tab: String(n), ...(reported && { reported: { since: iso, activity: iso, ...reported } }) });
	const active = [run(1, { state: "waiting_input", ask: { id: "call-1", since: iso } }), run(2, { state: "waiting_approval" }), run(3, { state: "waiting_input" }), run(4), run(5, { state: "working" })];
	const agents = { 1: "waiting_input", 2: "waiting_input", 3: "waiting_input", 4: "waiting_input", 5: "waiting_input" };
	const asked = { 1: "Pick one", 2: "stale words", 3: "dialog text", 4: "x", 5: "y" };
	const repo = (over = {}) => ({ dir: "/x/alpha", name: "alpha", listed: true, status: goodStatus({ slots: 5, active }), last: null, error: null, waiting: [], ...over });
	let v = towerView([repo()], now, agents, asked);
	const t = (n) => v.targets[`run r${n}`];
	expect([1, 2, 3, 4, 5].map((n) => t(n).input)).toEqual([
		{ kind: "ask", run: "r1", ask: "call-1" }, { kind: "approval", run: "r2", ask: null }, { kind: "unknown", run: "r3", ask: null }, { kind: "unknown", run: "r4", ask: null }, { kind: "unknown", run: "r5", ask: null },
	]);
	expect([1, 2, 3, 4, 5].map((n) => t(n).asked)).toEqual(["Pick one", null, null, null, null]); // another kind's words are never offered as a question
	expect(v.status[0].segments[2].text).toBe("none need you"); // five agents waiting live: Tern reports them, the loop asks nothing durable of you
	expect(v.waiting).toEqual([1, 2, 3, 4, 5].map((n) => ({ pane: n, project: "alpha", issue: `a${n}`, role: "generator", title: `T${n}`, input: ["ask", "approval", "unknown", "unknown", "unknown"][n - 1], run: `r${n}`, ask: n === 1 ? "call-1" : null, dir: "/x/alpha", asked: n === 1 ? "Pick one" : "" })));
	expect(v.carly.loops[0].needsYou.map((x) => [x.why, x.question])).toEqual([["asks a question", "Pick one"], ["wants approval", null], ["waiting in its tab", null], ["waiting in its tab", null], ["waiting in its tab", null]]);
	// a stale or partial read of the same session is unknown whatever it last reported: the question may be gone
	v = towerView([repo({ status: null, last: { at: now - 60_000, status: goodStatus({ slots: 5, active }) }, error: "timed out" })], now, agents, asked);
	expect(t(1)).toMatchObject({ input: { kind: "unknown", ask: null }, asked: null });
	expect(v.waiting[0]).toMatchObject({ input: "unknown", ask: null, asked: "" });
	v = towerView([repo({ status: goodStatus({ slots: 5, active, unreadable: ["/x/bad.json"] }) })], now, agents, asked);
	expect(t(1)).toMatchObject({ input: { kind: "unknown" }, asked: null });
	// a session whose agent isn't waiting has no input
	v = towerView([repo()], now, { 1: "working" }, asked);
	expect(t(1).input).toBeNull();
	expect(v.waiting).toEqual([]);
});

// towerView is a function of its arguments: same inputs, same model, and it reads no file (the reads are collect.js's).
test("towerView gives identical models for identical inputs without touching the file system; home changes only the ~-shown paths", () => {
	const now = 1_800_000_000_000, iso = (ago) => new Date(now - ago).toISOString(), DAY = 86_400_000;
	const issue = (id, p) => ({ short_id: id, title: `Issue ${id}`, status: "open", priority: p, labels: [], created_at: iso(DAY), child_counts: { open: 0, total: 0 }, metadata: { "work.status": "ready" } });
	const finished = (n, over = {}) => ({ runId: `d${n}`, id: `f${n}`, role: "generator", title: `Done ${n}`, start: iso((n + 10) * 60_000), end: iso(n * 60_000), exit: 0, status: "open", labels: [], landed: false,
		handoff: { reported: null, commit: "c".repeat(40), acceptance: { closed: 0, total: 0 } }, notes: [], omp: null, ...over });
	const reported = { state: "waiting_input", since: iso(60_000), activity: iso(60_000), ask: { id: "call-1", since: iso(60_000) } };
	const status = goodStatus({ slots: 3, active: [{ runId: "r1", id: "a1", role: "generator", title: "Running", state: "running", start: now - 300_000, tab: "5", wt: "/home/u/code/alpha/.worktrees/a1", reported }],
		pending: [{ runId: "r2", id: "a2", role: "generator", title: "Held", state: "blocked", reason: "needs a decision", start: now }],
		recent: [finished(3), finished(5, { wt: "/home/u/code/alpha/.worktrees/f5" })] });
	const repos = () => [
		{ dir: "/home/u/code/alpha", name: "alpha", dirs: ["/home/u/code/alpha"], listed: true, status, last: null, error: null, liveWorktrees: ["/home/u/code/alpha/.worktrees/f5"], evidence: ["f5"],
			waiting: [{ id: "q1", title: "Name it", question: { author: "generator", at: iso(120_000), body: "Which name?" } }],
			feed: [{ time: iso(30_000), level: "alert", text: "a1 is stuck", issue: "a1" }, { time: iso(90_000), level: "info", text: "a2 held" }],
			issues: issueTree([issue("i1", 1), issue("i2", 2)], [], { ready: [{ id: "i1" }], notReady: [] }, now), issuesError: null },
		{ dir: "/x/beta", name: "beta", listed: true, status: null, error: "timed out", last: { at: now - 3_600_000, status }, evidence: [], liveWorktrees: [], waiting: [] },
	];
	const agents = { 5: "waiting_input" }, asked = { 5: "Pick one" };
	const build = (home = "/home/u") => towerView(repos(), now, agents, asked, null, null, home);
	const first = build();
	expect(first.waiting).toHaveLength(1); // the fixture is rich: a waiting agent, a stale repo, alerts
	expect(first.notices.length).toBeGreaterThan(0);
	expect(build()).toEqual(first);
	const spies = ["existsSync", "statSync", "readFileSync", "readdirSync"].map((name) => spyOn(fs, name).mockImplementation(() => { throw new Error(`towerView read the file system: ${name}`); }));
	try { expect(build()).toEqual(first); } finally { for (const spy of spies) spy.mockRestore(); }
	// home only decides how a path under it is shown
	expect(first.sections[0].path).toBe("~/code/alpha");
	const away = build("/elsewhere");
	expect(away.sections[0].path).toBe("/home/u/code/alpha");
	const paths = (v) => JSON.stringify(v).replaceAll("~/code/alpha", "/home/u/code/alpha");
	expect(paths(away)).toBe(paths(first));
});
