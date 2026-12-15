// The shell model towerView hands the block's dashboard (`shell` and the per-project `shellIssues`, `shellSessions`,
// `shellFeed` and `shellNeeds`, src/tower-view.js; ui/*.luau draws them, test/luau/cases-dashboard*.luau drive it on the
// fake SDK), their documented bounds, and the entry's bundle bound, Tern's 256 KiB for an entry with its modules.
import { expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { FEED_BYTES, FEED_READ, ISSUE_BYTES, ISSUE_READ, ISSUE_ROWS, issuesKey, issueTree, NEED_BYTES, NEED_READ, SESSION_BYTES, SESSION_READ, SHELL_BYTES, SHELL_READ, SHELL_ROWS, SHELL_SESSIONS, towerView } from "../src/tower-view.js";
import { fixtures as feedFixtures } from "./luau/cases-dashboard-feed.fixtures.js";
import { fixtures as needFixtures } from "./luau/cases-dashboard-needs.fixtures.js";
import { fixtures as sessionFixtures } from "./luau/cases-dashboard-sessions.fixtures.js";

const NOW = 1_800_000_000_000, MIN = 60_000;
const root = join(import.meta.dir, "..");
const run = (runId, id, title, tab) => ({ runId, id, role: "generator", title, state: "running", start: NOW - 12 * MIN, tab });
const repo = (dir, name, status, waiting = []) => ({ dir, name, listed: true, last: null, error: null, waiting, feed: [], status });
const running = (dir, name, active, slots = 2) => repo(dir, name, { running: true, slots, main: { status: "ok" }, pending: [], recent: [], active });
const question = (id, title) => ({ id, title, question: { author: "evaluator", at: new Date(NOW - 5 * MIN).toISOString(), body: `Which name for ${id}?` } });
const stopped = (dir, name, waiting) => repo(dir, name, { running: false, slots: null, main: {}, pending: [], active: [], recent: [] }, waiting);

test("shell: the Overview's figures, each project's card, page tiles, tabs and running sessions, and Needs you named by project, as the sidebar names them", () => {
	const v = towerView([running("/r/alpha", "alpha", [run("r1", "a1", "Parse the config", "7")]), stopped("/r/beta", "beta", [question("q1", "Name the parser")])], NOW, { 7: "working" }, {});
	const s = v.shell;
	expect(s.head).toEqual({ meta: "2 projects · 1 loop running", updated: "updated just now", stale: false, error: null });
	expect(s.totals).toEqual(v.sidebar.totals);
	expect(s.stats.map((t) => t.label)).toEqual(["Busy", "Needs you", "Main", "Spent today"]);
	expect(s.bar.map((b) => b.key)).toEqual(["loops", "needs", "spent", "updated"]);
	const [alpha, beta] = s.projects;
	expect(alpha).toMatchObject({ dir: "/r/alpha", name: "alpha", detail: "1/2 · running", badge: { text: "running" }, main: { text: "ok", tone: "success" }, meter: { busy: 1, slots: 2 }, queue: 0, more: 0 });
	expect(alpha.tabs.map((t) => [t.id, t.count])).toEqual([["sessions", 1], ["needs", 0], ["issues", 0], ["board", 0], ["feed", 0]]);
	expect(alpha.sessions).toEqual([{ id: "run r1", issue: "a1", title: "Parse the config", role: "generator", state: "working", tone: "success", pane: 7 }]);
	expect(alpha.stats.map((t) => t.label)).toEqual(["Slots", "Main", "Check"]);
	expect(beta).toMatchObject({ badge: { text: "stopped" }, meter: null, queue: null, needs: 1, sessions: [] });
	// the ids an event names are the sidebar's (and the dashboard's own: its `item` action selects them)
	expect(s.needs.map((n) => [n.id, n.project, n.kind])).toEqual([["ask /r/beta#q1", "beta", "question"]]);
	expect(s.needs.map((n) => n.id)).toEqual(v.sidebar.needs.map((n) => n.id));
	expect(s.more).toEqual({ projects: 0, needs: 0 });
	// nothing listed: no tiles, no projects
	expect(towerView([], NOW, {}, {}).shell).toMatchObject({ stats: null, projects: [], needs: [], more: { projects: 0, needs: 0 } });
	// the watcher's outage: its error in the head
	expect(towerView([], NOW, {}, {}, "roundhouse tower --watch exited 1").shell.head.error).toBe("roundhouse tower --watch exited 1");
	// a project's worktrees, whole however long (what a path an entry point names is matched to); its checkout is its dir
	const tree = `/r/alpha/.worktrees/${"w".repeat(200)}`;
	expect(towerView([{ ...running("/r/alpha", "alpha", []), dirs: ["/r/alpha", tree] }], NOW, {}, {}).shell.projects[0].dirs).toEqual([tree]);
	expect(alpha.dirs).toEqual([]);
});

test("shell: each project's controls as its card offers them (Stop with its choices), its live slots, update and waiting, and the all-actions as counts", () => {
	const loop = { running: true, pid: 4242, session: "rh-alpha", slots: 2, main: { status: "ok" }, pending: [], recent: [], active: [{ ...run("r1", "a1", "Parse the config", "7"), reported: { state: "waiting_input" } }] };
	const v = towerView([repo("/r/alpha", "alpha", loop), stopped("/r/beta", "beta"), { ...repo("/r/gamma", "gamma", { ...loop, pid: 4343, session: "rh-gamma", active: [] }), update: true }], NOW, { 7: "waiting_input" }, {});
	const [alpha, beta, gamma] = v.shell.projects;
	expect(alpha.buttons.map((b) => [b.act, b.label, b.variant])).toEqual([["pause", "Pause", "default"], ["restart", "Restart", "default"], ["stop", "Stop", "danger"]]);
	// Stop carries what it asks; no button carries the flags a control runs (the host's own section has them)
	expect(alpha.buttons[2].confirm).toEqual({ head: "Stop alpha's loop?", lead: "1 session is running: a1 (generator).", choices: [
		{ act: "stop-now", label: "Stop now", what: "It exits at once; it keeps running without a loop, and the next start picks it up.", danger: true },
		{ act: "stop", label: "Let them finish", what: "It starts nothing new, lets it finish first, then exits.", danger: false }] });
	expect(JSON.stringify(v.shell)).not.toContain("--stop");
	expect(alpha).toMatchObject({ live: { slots: 2, paused: false }, waiting: 1, update: false, collapsed: false });
	expect(beta).toMatchObject({ buttons: [{ act: "start", label: "Start", variant: "primary" }], live: null, waiting: 0, collapsed: true });
	expect(gamma.update).toBe(true);
	expect(v.shell.all).toEqual({ start: { label: "Start all", count: 1, none: "No stopped project to start" }, restart: { label: "Restart all", count: 2, none: "No loop is running" },
		stop: { label: "Stop all", count: 2, none: "No loop is running", confirm: { head: "Stop 2 loops?", lead: "1 session is running across them.", choices: [
			{ act: "stop-now", label: "Stop now", what: expect.any(String), danger: true, count: 2 }, { act: "stop", label: "Let them finish", what: expect.any(String), danger: false, count: 2 }] } },
		update: { text: "Update ready: restart 1 loop", sub: "gamma", label: "Restart", count: 1 } });
	// a draining loop's Stop offers Stop now alone; no Slots while it drains
	const draining = towerView([repo("/r/alpha", "alpha", { ...loop, draining: true })], NOW, {}, {}).shell.projects[0];
	expect(draining.buttons.find((b) => b.act === "stop").confirm.choices.map((c) => c.act)).toEqual(["stop-now"]);
	expect(draining.live).toBeNull();
});

test("shell: a large answer stays under SHELL_BYTES of JSON, each list and text bounded, every row shown or counted, ids and dirs whole", () => {
	const long = (i) => `Ünïcödé 🚀 rewrite ${i} `.repeat(12);
	const dir = (p) => `/r/${"deep/".repeat(40)}p${p}`; // past the text bound: kept whole, it's what an event names
	const repos = Array.from({ length: 45 }, (_, p) => running(dir(p), `project-${p}-${"ä".repeat(40)}`,
		Array.from({ length: 10 }, (_, s) => run(`p${p}s${s}`, `p${p}i${s}`, long(s), String(1000 + p * 10 + s))), 10));
	repos[0].waiting = Array.from({ length: 60 }, (_, i) => question(`w${i}`, long(i)));
	const s = towerView(repos, NOW, {}, {}).shell;
	expect(Buffer.byteLength(JSON.stringify(s))).toBeLessThanOrEqual(SHELL_BYTES);
	// what the window half reads, at most: room for it whatever the host's encoder escapes (\u escapes at most triple a
	// character's UTF-8 bytes)
	expect(Buffer.byteLength(JSON.stringify(s)) * 3).toBeLessThanOrEqual(SHELL_READ);
	expect(s.projects.length).toBeLessThanOrEqual(SHELL_ROWS);
	expect(s.needs.length).toBeLessThanOrEqual(SHELL_ROWS);
	expect(s.projects.length + s.more.projects).toBe(45);
	expect(s.needs.length + s.more.needs).toBe(60);
	for (const p of s.projects) {
		expect(p.sessions.length).toBeLessThanOrEqual(SHELL_SESSIONS);
		expect(p.sessions.length + p.more).toBe(10);
		expect(p.dir).toBe(dir(Number(p.dir.slice(p.dir.lastIndexOf("p") + 1))));
		expect(p.name.length).toBeLessThanOrEqual(120);
		for (const x of p.sessions) expect(x.title).toHaveLength(120);
	}
	expect(s.needs[0].title).toEndWith("…");
});

test("shellIssues: each listed project's Issues tab by its file's key, rows without their id and menu, queue places and held reasons kept", () => {
	const issue = (id, extra = {}) => ({ short_id: id, title: id, status: "open", priority: 2, labels: [], created_at: new Date(NOW - 60 * MIN).toISOString(), child_counts: { open: 0, total: 0 }, metadata: { "work.status": "ready" }, ...extra });
	const rows = issueTree([issue("p", { child_counts: { open: 1, total: 1 } }), issue("k", { parent: { short_id: "p" } }), issue("h")], [], { ready: [{ id: "k" }], notReady: [{ id: "h", why: "someday" }] }, NOW);
	const v = towerView([{ ...running("/r/alpha", "alpha", []), issues: rows }], NOW, {}, {});
	const key = issuesKey("/r/alpha");
	expect(v.shell.projects[0].issues).toBe(key);
	const f = v.shellIssues[key];
	expect(f.rows.map((r) => [r.issue, r.up ?? null, r.kids, r.queue ?? null, r.held ?? null])).toEqual([["p", null, 1, null, null], ["k", 1, 0, 1, null], ["h", null, 0, null, "someday"]]);
	for (const r of f.rows) expect(Object.keys(r).filter((k) => k === "id" || k === "menu")).toEqual([]);
	expect(f.orders.queue).toEqual([2]);
	expect(f.more).toBe(0);
});

test("shellIssues: a large project keeps its first rows in the tree's order within ISSUE_ROWS and ISSUE_BYTES, each kept row's parent with it, the rest counted, each board column its whole count", () => {
	const long = (i) => `Ünïcödé 🚀 rewrite ${i} `.repeat(12);
	const issue = (id, extra = {}) => ({ short_id: id, title: long(id), status: "open", priority: 2, labels: [], created_at: new Date(NOW - 60 * MIN).toISOString(), child_counts: { open: 0, total: 0 }, metadata: { "work.status": "ready" }, ...extra });
	const open = [];
	for (let p = 0; p < 40; p++) {
		open.push(issue(`e${p}`, { child_counts: { open: 14, total: 14 } }));
		for (let c = 0; c < 14; c++) open.push(issue(`e${p}k${c}`, { parent: { short_id: `e${p}` } }));
	}
	const f = Object.values(towerView([{ ...running("/r/alpha", "alpha", []), issues: issueTree(open, [], { ready: open.slice(0, 50).map((i) => ({ id: i.short_id })), notReady: [] }, NOW) }], NOW, {}, {}).shellIssues)[0];
	const bytes = Buffer.byteLength(JSON.stringify(f));
	expect(bytes).toBeLessThanOrEqual(ISSUE_BYTES);
	expect(bytes * 3).toBeLessThanOrEqual(ISSUE_READ);
	expect(f.rows.length).toBeLessThanOrEqual(ISSUE_ROWS);
	expect(f.rows.length + f.more).toBe(600);
	f.rows.forEach((r, n) => {
		if (r.up) expect(r.up).toBeLessThan(n + 1);
		expect(r.kids).toBe(f.rows.filter((x) => x.up === n + 1).length);
		expect(r.title.length).toBeLessThanOrEqual(200);
	});
	for (const list of Object.values(f.orders)) for (const at of list) expect(at).toBeLessThanOrEqual(f.rows.length);
	for (const c of f.board) for (const k of c.cards) expect(k.at).toBeLessThanOrEqual(f.rows.length);
	// the Board's columns keep their whole count past the cut: every issue is ready, so Ready counts all 600
	const ready = f.board.find((c) => c.id === "ready");
	expect(ready.count).toBe(600);
	expect(ready.cards.length).toBe(f.rows.length);
	expect(f.board.filter((c) => c.id !== "ready").map((c) => c.count)).toEqual(f.board.filter((c) => c.id !== "ready").map(() => 0));
});

test("shellSessions: each listed project's Sessions tab by its file's key: every kind of row in order, the held line, Recent newest first, and each row's inspector target", () => {
	const f = sessionFixtures(), key = issuesKey("/r/alpha");
	const s = JSON.parse(f.ses).shellSessions[key];
	expect(s.rows.map((r) => [r.id, r.disabled ? "disabled" : "", r.cols.state?.text ?? null])).toEqual([
		["run r1", "", "asks you"], ["run r2", "", null], ["idle /r/alpha 1", "disabled", null], ["run r3", "", "blocked"], ["merging /r/alpha m1", "disabled", "waiting for review"]]);
	expect(s.held).toBe("1 held back: a4 waits for a1 (both touch the parser)");
	expect(s.recent).toMatchObject({ size: 20, more: 0 });
	expect(s.recent.rows.map((r) => r.id).slice(0, 2)).toEqual(["done f0", "done f1"]);
	expect(s.recent.rows).toHaveLength(25);
	for (const r of [...s.rows, ...s.recent.rows]) expect(Object.keys(r).filter((k) => k === "cells" || k === "menu")).toEqual([]);
	// what each inspector acts on: the live question, the tab, a blocked run's steps, a failed run's report, the evidence
	expect(s.targets["run r1"]).toMatchObject({ issue: "a1", pane: 11, input: { kind: "ask", run: "r1", ask: "call-1" }, asked: "Which config format?", report: null });
	expect(s.targets["run r1"].detail.facts.find((x) => x[0] === "Model")[1][0].t).toContain("→ gpt-6-astra");
	expect(s.targets["run r2"].detail.trace.map((l) => l.status)).toEqual(["error", "done", "running"]);
	expect(s.targets["run r2"].detail.live.map((p) => p.title)).toEqual(["Context", "Subagents"]);
	expect(s.targets["run r3"].clear.steps.length).toBeGreaterThan(0);
	expect(s.targets["done f0"].report).toContain("Outcome: tab closed");
	expect(s.targets["done f1"]).toMatchObject({ hasEvidence: true, evidence: "/r/alpha/.worktrees/z1/.evidence/z1" });
	expect(s.targets["idle /r/alpha 1"]).toBeUndefined();
	// nothing known reads unknown, never 0
	const b = JSON.parse(f.ses).shellSessions[issuesKey("/r/beta")];
	expect(b.rows[0].agent.stats).toEqual({});
	expect(b.targets["run b1"].detail.facts.filter((x) => ["Model", "Cost", "Started"].includes(x[0])).map((x) => x[1][0].t)).toEqual(["unknown", "unknown", "unknown"]);
});

test("shellSessions: a project with many long finished sessions stays within SESSION_BYTES, dropping Recent from its oldest, each left out counted", () => {
	const s = JSON.parse(sessionFixtures()["ses-big"]).shellSessions[issuesKey("/r/alpha")];
	const bytes = Buffer.byteLength(JSON.stringify(s));
	expect(bytes).toBeLessThanOrEqual(SESSION_BYTES);
	expect(bytes * 3).toBeLessThanOrEqual(SESSION_READ);
	expect(s.recent.more).toBeGreaterThan(0);
	expect(s.recent.rows.length + s.recent.more).toBe(100); // towerView's dock: the latest 100 finished sessions
	expect(s.rows).toHaveLength(5); // the running rows are never dropped
	for (const r of s.recent.rows) expect(s.targets[r.id]).toBeDefined();
	expect(Object.keys(s.targets)).toHaveLength(3 + s.recent.rows.length);
});

test("shellFeed: each listed project's Feed tab by its file's key: entries newest first, keyed stably, linked to its Issues tab, with the landed charts", () => {
	const f = feedFixtures(), a = issuesKey("/r/alpha"), b = issuesKey("/r/beta");
	const v = JSON.parse(f.feed).shellFeed[a];
	expect(v.size).toBe(50);
	expect(v.rows.map((r) => [r.day, r.clock, r.words, r.issue, r.linked, r.title, r.warn, r.landed])).toEqual([
		["Today", "14:55", "Landed", "a1", true, "Parse the config", false, true], ["Today", "14:40", "Error", "a1", true, "Parse the config", true, false],
		["Today", "14:20", "Check passed", null, false, null, false, false], ["Today", "14:00", "Loop restarted", null, false, null, false, false],
		["Today", "14:00", "Loop restarted", null, false, null, false, false], ["Today", "13:00", "Warning", null, false, null, true, false],
		["Yesterday", "19:00", "Claimed", "a2", false, null, false, false]]);
	expect(v.rows[5]).toMatchObject({ text: "Draining:", detail: "no new sessions", tone: "warning", icon: "warn" });
	expect(v.rows[0].find).toContain("parse the config"); // the Issues tab's title is searched too
	// two entries of the same time: the later one is #1, so a new entry renames neither
	expect(v.rows[3].id).toBe(`${v.rows[4].id}#1`);
	const after = JSON.parse(f["feed-new"]).shellFeed[a];
	expect(after.rows.slice(1).map((r) => r.id)).toEqual(v.rows.map((r) => r.id));
	// the charts: seven days by 24 hours, a landing's cell never rounded away, today's bars
	expect(v.charts.heat.rows).toEqual(["Tue", "Wed", "Thu", "Fri", "Sat", "Sun", "Today"]);
	expect(v.charts.heat.cells[6][9]).toBe(1);
	expect(v.charts.heat.cells[6][14]).toBe(0.5);
	expect(v.charts.today.summary).toBe("3 issues landed today");
	// beta: no history, no landings read
	expect(JSON.parse(f.feed).shellFeed[b]).toEqual({ size: 50, more: 0, charts: null, rows: [] });
	// a share too small to round to a hundredth still shows
	const many = Array.from({ length: 300 }, () => new Date(2026, 10, 30, 9).toISOString());
	const repo = { dir: "/r/a", name: "a", listed: true, last: null, error: null, waiting: [], feed: [], issues: [],
		status: { running: false, slots: null, main: {}, pending: [], active: [], recent: [], landings: [...many, new Date(2026, 10, 30, 10).toISOString()] } };
	expect(towerView([repo], new Date(2026, 10, 30, 15).getTime(), {}, {}).shellFeed[issuesKey("/r/a")].charts.heat.cells[6][10]).toBe(0.01);
});

test("shellFeed: midnight moves an entry from Today to Yesterday under the same id", () => {
	const f = feedFixtures(), a = issuesKey("/r/alpha");
	const late = JSON.parse(f["feed-late"]).shellFeed[a].rows, early = JSON.parse(f["feed-early"]).shellFeed[a].rows;
	expect(late.map((r) => [r.id, r.day])).toEqual(early.map((r) => [r.id, "Today"]));
	expect(early.map((r) => r.day)).toEqual(["Yesterday", "Yesterday"]);
});

test("shellFeed: a long feed stays within FEED_BYTES, dropping its oldest entries, each left out counted", () => {
	const v = JSON.parse(feedFixtures()["feed-big"]).shellFeed[issuesKey("/r/alpha")];
	const bytes = Buffer.byteLength(JSON.stringify(v));
	expect(bytes).toBeLessThanOrEqual(FEED_BYTES);
	expect(bytes * 3).toBeLessThanOrEqual(FEED_READ);
	expect(v.more).toBeGreaterThan(0);
	expect(v.rows.length + v.more).toBe(200); // readFeed's newest 200
	expect(v.rows[0].text.length).toBeLessThanOrEqual(1000);
	expect(v.rows[0].clock).toBeDefined();
});

test("shellNeeds: every project's Needs you rows in order with their project, each scope's filters, and what each item shows and acts on", () => {
	const n = JSON.parse(needFixtures().need).shellNeeds;
	expect(n.rows.map((r) => [r.id, r.project, r.item.kind])).toEqual([
		["ask /r/alpha#q1", "alpha", "question"], ["ask /r/alpha#p1", "alpha", "question"], ["ask /r/alpha#a1", "alpha", "proposal"], ["ask /r/alpha#s1", "alpha", "question"],
		["run r7", "alpha", "agent asks"], ["run o5", "alpha", "alert"], ["run o6", "alpha", "blocked"], ["ask /r/beta#q1", "beta", "question"], ["ask /r/beta#h2", "beta", "question"]]);
	expect(n.inbox.all.filters.map((f) => [f.id, f.count])).toEqual([["all", 9], ["questions", 6], ["proposals", 1], ["approvals", 1]]);
	expect(n.inbox["/r/beta"].filters[0].count).toBe(2);
	expect(n.more).toBe(0);
	const t = n.targets;
	expect(t["ask /r/alpha#q1"]).toMatchObject({ issue: "q1", ask: { recommended: "sync" }, unblock: 2, inbox: { buttons: [] } });
	expect(t["ask /r/alpha#a1"].proposal).toMatchObject({ digest: expect.stringMatching(/^[0-9a-f]{64}$/), parts: [{ path: "AGENTS.md", adds: 1, dels: 1 }] });
	expect(t["ask /r/alpha#a1"].proposal.parts[0].text).toContain("+new line");
	expect(t["ask /r/alpha#s1"].plan).toBe("PROJ-1");
	expect(t["run r7"]).toMatchObject({ pane: 32, input: { kind: "ask", run: "r7", ask: "call-1" }, asked: "Which config format?" });
	expect(t["run o6"].clear.steps.length).toBeGreaterThan(0);
	expect(t["ask /r/beta#q1"]).toMatchObject({ issue: "q1", unblock: 2 });
	for (const r of n.rows) expect(Object.keys(r).filter((k) => k === "cells" || k === "menu")).toEqual([]);
});

test("shellNeeds: many long items stay within NEED_BYTES, dropping rows from the end, each left out counted", () => {
	const n = JSON.parse(needFixtures()["need-big"]).shellNeeds;
	const bytes = Buffer.byteLength(JSON.stringify(n));
	expect(bytes).toBeLessThanOrEqual(NEED_BYTES);
	expect(bytes * 3).toBeLessThanOrEqual(NEED_READ);
	expect(n.more).toBeGreaterThan(0);
	expect(n.rows.length + n.more).toBe(n.inbox.all.filters[0].count);
	expect(n.rows[0].id).toBe("ask /r/alpha#q1"); // the first rows kept
	for (const r of n.rows) if (r.id.startsWith("ask ")) expect(n.targets[r.id]).toBeDefined();
	expect(Object.keys(n.targets).every((id) => n.rows.some((r) => r.id === id))).toBe(true);
});

test("the dashboard entry, with its modules, stays within Tern's 256 KiB bundle bound and asks for no capability", () => {
	const manifest = Bun.TOML.parse(readFileSync(join(root, "plugin.toml"), "utf8"));
	const entry = manifest.ui.dashboard;
	expect(entry).toEqual({ entry: "ui/dashboard.luau", modules: ["ui/issues.luau", "ui/board.luau", "ui/issue-sheet.luau", "ui/sessions.luau", "ui/session-sheet.luau", "ui/needs.luau", "ui/forms.luau", "ui/feed.luau", "ui/json.luau"] });
	expect(manifest.capabilities ?? []).toEqual([]);
	expect(entry.capabilities ?? []).toEqual([]);
	const bytes = [entry.entry, ...(entry.modules ?? [])].reduce((n, f) => n + statSync(join(root, f)).size, 0);
	expect(bytes).toBeLessThanOrEqual(256 * 1024);
	// the styles, package-wide, within Tern's 256 KiB for a package's sheets
	expect(manifest.styles.reduce((n, f) => n + statSync(join(root, f)).size, 0)).toBeLessThanOrEqual(256 * 1024);
});
