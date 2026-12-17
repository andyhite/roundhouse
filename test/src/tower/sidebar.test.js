// The sidebar summary (src/tower/sidebar.ts): its projects, sessions, Needs you rows and groups, every list and text bounded.
import { expect } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { SIDEBAR_ROWS } from "../../../src/tower/sidebar.ts";
import { NOW, repo, root, test, tower } from "../../support/tower-world.js";

const HELD = { "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human" }; // an issue waiting on you

test("sidebar: each project's state, the running sessions with their tabs and the durable Needs you items, each named by issue and project; a live ask is its session's state, not a need; every list and text bounded", async () => {
	const r = root(), now = NOW;
	const a = await repo(r, "alpha"), b = await repo(r, "beta");
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 3 });
	a.put("loop.lock/board.json", { draining: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: { r3: "stuck" } });
	const run = (id, tab) => a.put(`runs/${id}.json`, { runId: id, id: `a${id}`, role: "generator", title: `T${id}`, state: "running", start: now, tab, stateFile: join(a.dir, `.git/roundhouse/runs/${id}.state.json`) });
	run("r1", "7"); run("r2", "8"); run("r3", "9");
	a.put("runs/r1.state.json", { state: "waiting_input", since: new Date(now).toISOString(), activity: new Date(now).toISOString(), ask: { id: "call-1", since: new Date(now).toISOString() } });
	writeFileSync(join(b.dir, ".roundhouse.json"), "{}");
	b.put("checks.json", {});
	const issue = (id, title = `Issue ${id}`) => ({ short_id: id, title, status: "open", labels: [], created_at: "2026-01-01T00:00:00Z", metadata: HELD, comments: [] });
	writeFileSync(join(b.dir, "fake-kata.json"), JSON.stringify({ issues: { h1: issue("h1") } }));

	const s = (await tower(a.dir, b.dir, "--agents", JSON.stringify({ 7: "waiting_input", 8: "working" }), "--asked", JSON.stringify({ 7: "Pick one" }))).sidebar;
	expect(s.head).toEqual({ updated: "updated just now", stale: false, error: null });
	expect(s.totals).toEqual({ loops: 1, busy: 3, slots: 3, extra: 0, needs: 2 });
	// each project's loop controls as the dashboard offers them (Restart isn't one): a stopped loop offers none
	expect(s.projects).toEqual([
		{ dir: a.dir, name: "alpha", detail: "3/3 · running", tone: expect.any(String), needs: 1, controls: [{ act: "pause", label: "Pause" }, { act: "stop", label: "Stop" }] },
		{ dir: b.dir, name: "beta", detail: "0/? · stopped", tone: "muted", needs: 1, controls: [] },
	]);
	// r1's live ask is reached on its session's row, with its tab; it is no request
	expect(s.sessions.map((x) => [x.id, x.project, x.issue, x.title, x.role, x.state, x.pane])).toEqual([
		["run r1", "alpha", "ar1", "Tr1", "generator", "asks you", 7],
		["run r3", "alpha", "ar3", "Tr3", "generator", "looks stuck", 9],
		["run r2", "alpha", "ar2", "Tr2", "generator", "working", 8],
	]);
	// what needs you, in Needs you's order, each the id the dashboard selects, its project, issue and title, and the tab
	// a session's opens
	expect(s.needs.map((x) => [x.id, x.project, x.kind, x.issue, x.title, x.pane])).toEqual([
		["run r3", "alpha", "alert", "ar3", "Tr3", 9],
		[`ask ${b.dir}#h1`, "beta", "question", "h1", "Issue h1", null],
	]);
	expect(s.needs[0].why).toBe("looks stuck: no activity from its agent for a while");
	expect(s.more).toEqual({ projects: 0, sessions: 0, needs: 0, groups: 0 });
	// the panel's groups: one per project with rows, in project order, each its needs then its sessions, without dir and project
	expect(s.groups.map((g) => [g.dir, g.name, g.needs.map((x) => x.id), g.sessions.map((x) => x.id), g.more])).toEqual([
		[a.dir, "alpha", ["run r3"], ["run r1", "run r3", "run r2"], 0],
		[b.dir, "beta", [`ask ${b.dir}#h1`], [], 0],
	]);
	expect(s.groups[0].needs[0]).not.toHaveProperty("project");
	expect(s.groups[0].needs[0]).not.toHaveProperty("dir");
	expect(s.groups[0].sessions[0]).not.toHaveProperty("project");

	// more items than SIDEBAR_ROWS, with titles far past its text bound: each list cut, how many it leaves out said
	const many = Object.fromEntries(Array.from({ length: SIDEBAR_ROWS + 5 }, (_, i) => [`w${i}`, issue(`w${i}`, "x".repeat(500))]));
	writeFileSync(join(b.dir, "fake-kata.json"), JSON.stringify({ issues: many }));
	const cut = (await tower(b.dir)).sidebar;
	expect(cut.needs).toHaveLength(SIDEBAR_ROWS);
	expect(cut.more.needs).toBe(5);
	expect(cut.needs[0].title).toHaveLength(120);
	expect(cut.needs[0].title).toEndWith("…");
	expect(cut.groups).toHaveLength(1);
	expect(cut.groups[0].needs).toHaveLength(SIDEBAR_ROWS);
	expect(cut.groups[0].more).toBe(5);
	expect(cut.groups[0].needs[0].title).toEndWith("…");
	// the rows are bounded in all, filled in project order: alpha's keep their share, and a project left with none has no group
	const both = (await tower(a.dir, b.dir)).sidebar;
	expect(both.groups.map((g) => [g.name, g.needs.length + g.sessions.length, g.more])).toEqual([["alpha", 4, 0], ["beta", SIDEBAR_ROWS - 4, 9]]);
	expect(both.more.groups).toBe(0);
	// a third project whose rows all fall past the bound has no group of its own: more.groups counts them
	const c = await repo(r, "gamma");
	writeFileSync(join(c.dir, ".roundhouse.json"), "{}");
	c.put("checks.json", {});
	writeFileSync(join(c.dir, "fake-kata.json"), JSON.stringify({ issues: { g1: issue("g1"), g2: issue("g2") } }));
	const three = (await tower(a.dir, b.dir, c.dir)).sidebar;
	expect(three.groups.map((g) => g.name)).toEqual(["alpha", "beta"]);
	expect(three.more.groups).toBe(2);
	expect(JSON.stringify(cut).length).toBeLessThan(16_000);
	// nothing listed: empty lists
	expect((await tower()).sidebar).toMatchObject({ projects: [], sessions: [], needs: [], groups: [], totals: { loops: 0, needs: 0 } });
});
