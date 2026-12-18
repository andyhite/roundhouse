// The shell model towerView hands the block's dashboard (`shell`, and the per-project `shellIssues` and `shellNeeds` the
// Project block reads, src/tower/tower-view.ts; tern/ui/dashboard/*.luau draws shell, test/tern/ui/dashboard/*.cases.luau drive it on the
// fake SDK), their documented bounds, and the entry's bundle bound, Tern's 256 KiB for an entry with its modules.
import { expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { ISSUE_BYTES, ISSUE_ROWS, issuesKey, issueTree } from "../../../src/tower/issues.ts";
import { NEED_BYTES } from "../../../src/tower/needs.ts";
import { SHELL_BYTES, SHELL_ROWS, SHELL_SESSIONS } from "../../../src/tower/overview.ts";
import { towerView } from "../../../src/tower/tower-view.ts";
import { fixtures as decisionFixtures } from "../../tern/ui/project/decisions.fixtures.js";

const NOW = 1_800_000_000_000, MIN = 60_000;
const root = join(import.meta.dir, "../../..");
const run = (runId, id, title, tab) => ({ runId, id, role: "generator", title, state: "running", start: NOW - 12 * MIN, tab });
const repo = (dir, name, status, waiting = []) => ({ dir, name, listed: true, last: null, error: null, waiting, feed: [], status });
const running = (dir, name, active, slots = 2) => repo(dir, name, { running: true, slots, main: { status: "ok" }, pending: [], recent: [], active });
const question = (id, title) => ({ id, title, question: { author: "evaluator", at: new Date(NOW - 5 * MIN).toISOString(), body: `Which name for ${id}?` } });
const stopped = (dir, name, waiting) => repo(dir, name, { running: false, slots: null, main: {}, pending: [], active: [], recent: [] }, waiting);

test("shell: the Overview's figures, each project's card and running sessions, and Needs you named by project, as the sidebar names them", () => {
	const v = towerView([running("/r/alpha", "alpha", [run("r1", "a1", "Parse the config", "7")]), stopped("/r/beta", "beta", [question("q1", "Name the parser")])], NOW, { 7: "working" }, {});
	const s = v.shell;
	expect(s.head).toEqual({ meta: "2 projects · 1 loop running", updated: "updated just now", stale: false, error: null });
	expect(s.totals).toEqual(v.sidebar.totals);
	const [alpha, beta] = s.projects;
	expect(alpha).toMatchObject({ dir: "/r/alpha", name: "alpha", detail: "1/2 · running", badge: { text: "running" }, main: { text: "ok", tone: "success" }, meter: { busy: 1, slots: 2 }, more: 0 });
	expect(alpha.sessions).toEqual([{ id: "run r1", issue: "a1", title: "Parse the config", role: "generator", state: "working", tone: "success", pane: 7, activity: { key: "implementing", label: "Implementing" }, since: "12m", path: [], latest: "working", origin: "Regular slot" }]);
	expect(beta).toMatchObject({ badge: { text: "stopped" }, meter: null, needs: 1, sessions: [] });
	// the ids an event names are the sidebar's (and the dashboard's own: its `item` action selects them)
	expect(s.needs.map((n) => [n.id, n.project, n.kind])).toEqual([["ask /r/beta#q1", "beta", "question"]]);
	expect(s.needs.map((n) => n.id)).toEqual(v.sidebar.needs.map((n) => n.id));
	expect(s.more).toEqual({ projects: 0, needs: 0, activity: 0 });
	// nothing listed: no projects
	expect(towerView([], NOW, {}, {}).shell).toMatchObject({ projects: [], needs: [], more: { projects: 0, needs: 0, activity: 0 } });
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
	expect(alpha).toMatchObject({ live: { slots: 2, paused: false }, waiting: 1, update: false });
	expect(beta).toMatchObject({ buttons: [{ act: "start", label: "Start", variant: "primary" }], live: null, waiting: 0 });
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
	const dir = (p) => `/r/${"deep/".repeat(30)}p${p}`; // past the text bound: kept whole, it's what an event names
	const repos = Array.from({ length: 45 }, (_, p) => running(dir(p), `project-${p}-${"ä".repeat(40)}`,
		Array.from({ length: 10 }, (_, s) => run(`p${p}s${s}`, `p${p}i${s}`, long(s), String(1000 + p * 10 + s))), 10));
	repos[0].waiting = Array.from({ length: 60 }, (_, i) => question(`w${i}`, long(i)));
	const s = towerView(repos, NOW, {}, {}).shell;
	expect(Buffer.byteLength(JSON.stringify(s))).toBeLessThanOrEqual(SHELL_BYTES);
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
	expect(f.rows.length).toBeLessThanOrEqual(ISSUE_ROWS);
	expect(f.rows.length + f.more).toBe(600);
	f.rows.forEach((r, n) => {
		if (r.up) expect(r.up).toBeLessThan(n + 1);
		expect(r.kids).toBe(f.rows.filter((x) => x.up === n + 1).length);
		expect(r.title.length).toBeLessThanOrEqual(400);
	});
	for (const list of Object.values(f.orders)) for (const at of list) expect(at).toBeLessThanOrEqual(f.rows.length);
	for (const c of f.board) for (const k of c.cards) expect(k.at).toBeLessThanOrEqual(f.rows.length);
	// the Board's columns keep their whole count past the cut: every issue is ready, so Ready counts all 600
	const ready = f.board.find((c) => c.id === "ready");
	expect(ready.count).toBe(600);
	expect(ready.cards.length).toBe(f.rows.length);
	expect(f.board.filter((c) => c.id !== "ready").map((c) => c.count)).toEqual(f.board.filter((c) => c.id !== "ready").map(() => 0));
});

test("shellNeeds: every project's durable Needs you rows in order with their project, each scope's filters, and what each item shows and acts on; a live ask is no row", () => {
	const n = JSON.parse(decisionFixtures().dec).shellNeeds;
	expect(n.rows.map((r) => [r.id, r.project, r.item.kind, r.item.type])).toEqual([
		["ask /r/kite#n601", "kite", "question", "blocked"], ["ask /r/kite#wacz", "kite", "proposal", "proposal"], ["ask /r/kite#v91s", "kite", "question", "question"], ["ask /r/kite-2#n601", "kite-2", "question", "question"]]);
	expect(n.inbox.all.filters.map((f) => [f.id, f.count])).toEqual([["all", 4], ["questions", 3], ["proposals", 1]]);
	expect(n.inbox["/r/kite-2"].filters[0].count).toBe(1);
	const t = n.targets;
	expect(t["ask /r/kite#v91s"]).toMatchObject({ issue: "v91s", ask: { recommended: "Use ⇧⌘F" } });
	expect(t["ask /r/kite#wacz"].proposal).toMatchObject({ digest: expect.stringMatching(/^[0-9a-f]{64}$/), parts: [{ path: "AGENTS.md" }, { path: ".roundhouse/config.json" }] });
	expect(t["ask /r/kite#n601"]).toMatchObject({ issue: "n601" });
	expect(n.more).toBe(0);
	for (const r of n.rows) expect(Object.keys(r).filter((k) => k === "cells" || k === "menu")).toEqual([]);
});

test("shellNeeds: many long items stay within NEED_BYTES, dropping rows from the end, each left out counted", () => {
	const long = (i) => `Ünïcödé 🚀 rewrite ${i} `.repeat(40);
	const waiting = Array.from({ length: 200 }, (_, i) => question(`w${i}`, long(i)));
	const n = towerView([{ ...running("/r/alpha", "alpha", []), waiting }], NOW, {}, {}).shellNeeds;
	const bytes = Buffer.byteLength(JSON.stringify(n));
	expect(bytes).toBeLessThanOrEqual(NEED_BYTES);
	expect(n.more).toBeGreaterThan(0);
	expect(n.rows.length + n.more).toBe(n.inbox.all.filters[0].count);
	expect(n.rows[0].id).toBe("ask /r/alpha#w0"); // the first rows kept
	for (const r of n.rows) expect(n.targets[r.id]).toBeDefined();
	expect(Object.keys(n.targets).every((id) => n.rows.some((r) => r.id === id))).toBe(true);
});

test("the dashboard entry, with its modules, stays within Tern's 256 KiB bundle bound and asks for no capability", () => {
	const manifest = Bun.TOML.parse(readFileSync(join(root, "plugin.toml"), "utf8"));
	const entry = manifest.ui.dashboard;
	expect(entry.entry).toBe("tern/ui/dashboard/main.luau");
	expect(manifest.capabilities ?? []).toEqual([]);
	expect(entry.capabilities ?? []).toEqual([]);
	const bytes = [entry.entry, ...(entry.modules ?? [])].reduce((n, f) => n + statSync(join(root, f)).size, 0);
	expect(bytes).toBeLessThanOrEqual(256 * 1024);
	// the styles, package-wide, within Tern's 256 KiB for a package's sheets
	expect(manifest.styles.reduce((n, f) => n + statSync(join(root, f)).size, 0)).toBeLessThanOrEqual(256 * 1024);
});
