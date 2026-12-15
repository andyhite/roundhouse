// The dashboard preview's model (towerView's `shell`, src/tower-view.js) and its documented bounds: what the
// roundhouse-sidebar package's `dashboard` entry draws (test/luau/cases-dashboard.luau drives it on the fake SDK), the
// payload bound a large answer is held to, and the entry's bundle bound, Tern's 256 KiB for an entry with its modules.
import { expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { SHELL_BYTES, SHELL_READ, SHELL_ROWS, SHELL_SESSIONS, towerView } from "../src/tower-view.js";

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
	expect(s.bar.map((b) => b.key)).toEqual(v.bar.map((b) => b.key));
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

test("the dashboard entry, with its modules, stays within Tern's 256 KiB bundle bound and asks for no capability", () => {
	const manifest = Bun.TOML.parse(readFileSync(join(root, "sidebar/plugin.toml"), "utf8"));
	const entry = manifest.ui.dashboard;
	expect(entry).toEqual({ entry: "dashboard.luau" });
	expect(manifest.capabilities ?? []).toEqual([]);
	const bytes = [entry.entry, ...(entry.modules ?? [])].reduce((n, f) => n + statSync(join(root, "sidebar", f)).size, 0);
	expect(bytes).toBeLessThanOrEqual(256 * 1024);
	// the styles, package-wide, within Tern's 256 KiB for a package's sheets
	expect(manifest.styles.reduce((n, f) => n + statSync(join(root, "sidebar", f)).size, 0)).toBeLessThanOrEqual(256 * 1024);
});
