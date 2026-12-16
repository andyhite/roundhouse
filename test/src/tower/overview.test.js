// The Overview (src/tower/overview.js): sections, their states, buttons, controls, cards, pages and rails, and the title, head, stats, all-actions, bar and spend.
import { expect } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homePath } from "../../../src/runtime/platform.js";
import { toolHash } from "../../../src/runtime/tool-root.js";
import { issuesKey } from "../../../src/tower/issues.js";
import { towerView } from "../../../src/tower/tower-view.js";
import { alive, DEAD_PID, NOW, repo, root, test, tower, world } from "../../support/tower-world.js";
import { main as towerMain } from "../../../src/tower/tower.js";

const HELD = { "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human" }; // an issue waiting on you
const goodStatus = (over = {}) => ({ running: true, slots: 1, main: { status: "ok" }, pending: [], active: [], recent: [], ...over });
const logged = (runId, id, ago, over = {}) => ({ runId, id, role: "generator", title: `Title ${id}`, start: new Date(NOW - (ago + 10) * 60_000).toISOString(), end: new Date(NOW - ago * 60_000).toISOString(), exit: 0, status: "open", labels: [], landed: false, handoff: { reported: null, commit: "c".repeat(40), acceptance: { closed: 0, total: 0 } }, notes: [], omp: null, ...over });
const proj = (v, dir) => v.shell.projects.find((p) => p.dir === dir);
const sess = (v, dir) => v.shellSessions[issuesKey(dir)];
const count = (v, dir, id) => proj(v, dir).tabs.find((t) => t.id === id).count;
const unknown = (v) => v.shellNeeds.rows.filter((x) => x.item.kind === "unknown");

test("one section per repo with a loop or saved sessions; sessions needing you lead; the title sums running loops", async () => {
	const r = root(), now = NOW;
	const a = await repo(r, "alpha"), b = await repo(r, "beta"), quiet = await repo(r, "quiet"), bare = await repo(r, "bare");
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 4 });
	a.put("loop.lock/board.json", { draining: false, idle: { slots: 2, reason: null }, waits: [{ id: "a4", title: "Fourth", with: "a1", withTitle: "First", why: "same files" }], checking: null, waitingOnYou: [], alerts: { r2: "stuck" } });
	a.put("runs/r1.json", { runId: "r1", id: "a1", role: "generator", title: "First", state: "running", start: now - 5 * 60_000, ompFile: join(a.dir, ".git/roundhouse/runs/r1.omp.json") });
	a.put("runs/r1.omp.json", { id: "s1", file: join(a.dir, "t.jsonl") });
	writeFileSync(join(a.dir, "t.jsonl"), JSON.stringify({ type: "message", message: { role: "assistant", usage: { cost: { total: 1.5 } } } }) + "\n");
	a.put("runs/r2.json", { runId: "r2", id: "a2", role: "evaluator", title: "Second", state: "running", start: now - 2 * 60_000 });
	a.put("runs/r3.json", { runId: "r3", id: "a3", role: "generator", title: "Third", state: "recovery", reason: "tab vanished", start: now });
	a.put("checks.json", { results: { [a.sha]: { status: "fail", at: 1 } }, repair: { sha: a.sha, issue: "fix1" } });
	// stopped, but a session it left still runs
	b.put("runs/r9.json", { runId: "r9", id: "b1", role: "generator", title: "Left over", state: "running", start: now });
	quiet.put("checks.json", {}); // state, but no loop and no sessions: unlisted, so no section
	mkdirSync(join(a.dir, "sub"));
	writeFileSync(join(b.dir, ".roundhouse.json"), "{}");

	const v = await tower(a.dir, join(a.dir, "sub"), b.dir);
	expect(v.title).toBe("Roundhouse · 2/4 busy · 2 need you"); // the stuck session and the recovery run: Needs you's two rows
	expect(v.sections.map((s) => s.name)).toEqual(["alpha", "beta"]);
	const [alpha, beta] = v.sections;
	const pa = proj(v, a.dir), pb = proj(v, b.dir), sa = sess(v, a.dir), sb = sess(v, b.dir);
	expect([pa.badge.text, pa.tabs.find((t) => t.id === "sessions").count, alpha.card.queue, pa.main.text, pa.needs]).toEqual(["running", 3, 0, "failing", 2]);
	expect(alpha.page.stats.slice(0, 2)).toEqual([{ label: "Slots", value: "2 / 4", sub: "1 evaluator · 1 generator" }, { label: "Main", value: "failing", tone: "error", sub: "repair fix1" }]);
	expect(sa.rows.map((x) => x.id)).toEqual(["run r2", "run r1", `idle ${a.dir} 1`, `idle ${a.dir} 2`, "run r3"]); // two free slots, a row each; the held issue has none: it is the held line
	// looks stuck is a failure (error), not a wait for you; the idle row is disabled with its reason, not selectable
	const rowOf = (id) => sa.rows.find((x) => x.id === id);
	expect(rowOf("run r2").cols.state).toEqual({ text: "looks stuck", tone: "error" });
	expect(rowOf("run r1").agent).toMatchObject({ name: "a1", task: "First", status: "running", stats: { cost: 1.5, age: 5 * 60_000 } });
	expect(sa.held).toBe("1 held back: a4 waits for a1 (same files)");
	for (const i of [1, 2]) expect(rowOf(`idle ${a.dir} ${i}`)).toMatchObject({ disabled: "A free slot: the loop starts a session here when it can.",
		agent: { name: "idle", task: "Waiting for a ready issue", status: "idle" }, cols: { role: null, state: null, line: { text: "" } } });
	expect(sa.rows.some((x) => x.id.startsWith("wait "))).toBe(false); // no row for the held issue
	expect(rowOf("run r3").cols).toMatchObject({ state: { text: "recovery", tone: "error" }, line: { text: "tab vanished" } });
	expect(sa.rows.filter((x) => x.disabled).map((x) => x.id)).toEqual([`idle ${a.dir} 1`, `idle ${a.dir} 2`]);
	expect(unknown(v)).toEqual([]);
	// beta's loop is stopped: no Queue; Needs you is 0
	expect([pb.badge.text, pb.tabs.find((t) => t.id === "sessions").count, beta.card.queue, pb.main.text, pb.needs]).toEqual(["stopped", 1, null, "not verified", 0]);
	expect(beta.page.stats[0]).toEqual({ label: "Slots", value: "1 / ?", sub: "1 generator" }); // loop not running: slots unknown, its leftover session counted
	expect(sb.rows.map((x) => [x.id, x.agent.name, x.agent.task])).toEqual([["run r9", "b1", "Left over"]]);
});

test("the head meta counts listed projects and running loops; the stats sum busy slots, what needs you, blocked runs and failing mains", async () => {
	const r = root(), now = NOW;
	const a = await repo(r, "alpha"), b = await repo(r, "beta");
	for (const x of [a, b]) x.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 2 });
	a.put("runs/r1.json", { runId: "r1", id: "a1", role: "generator", title: "Working", state: "running", start: now, tab: "7", stateFile: join(a.dir, ".git/roundhouse/runs/r1.state.json") });
	a.put("runs/r1.state.json", { state: "waiting_input", since: new Date(now).toISOString(), activity: new Date(now).toISOString(), ask: { id: "call-1", since: new Date(now).toISOString() } });
	a.put("runs/r2.json", { runId: "r2", id: "a2", role: "generator", title: "Stuck claim", state: "blocked", reason: "claim intent left by a crashed loop", start: now });
	a.put("checks.json", { results: { [a.sha]: { status: "fail", at: 1 } } });
	b.put("checks.json", { results: { [b.sha]: { status: "ok", at: 1 } } });
	writeFileSync(join(b.dir, "fake-kata.json"), JSON.stringify({ issues: {
		h1: { short_id: "h1", title: "Name it", status: "open", labels: [], created_at: "2026-01-01T00:00:00Z", metadata: HELD, comments: [{ author: "generator", body: "Which name?", created_at: new Date(now).toISOString() }] },
	} }));

	const v = await tower(a.dir, b.dir, "--agents", JSON.stringify({ 7: "waiting_input" }));
	expect(v.head).toEqual({ meta: "2 projects · 2 loops running", updated: "updated just now", stale: false, error: null });
	// mains passing, nothing waiting or blocked: no tones but Main's all ok
	a.put("checks.json", { results: { [a.sha]: { status: "ok", at: 1 } } });
	writeFileSync(join(b.dir, "fake-kata.json"), JSON.stringify({ issues: {} }));
	rmSync(join(a.dir, ".git/roundhouse/runs/r2.json"));
	expect((await tower(a.dir, b.dir)).shell.stats).toEqual([
		{ label: "Busy", value: "1/4", sub: "2 loops running" },
		{ label: "Needs you", value: "0", sub: "nothing waits" },
		{ label: "Main", value: "all ok", tone: "success" },
		expect.objectContaining({ label: "Spent today" }),
	]);
	// no project listed: a head, no strip
	const none = await tower();
	expect([none.head, none.shell.stats]).toEqual([{ meta: "0 projects · 0 loops running", updated: "updated just now", stale: false, error: null }, null]);
});

test("all.spent sums today's running and finished sessions across listed projects from local midnight; an unknown cost makes it partial, not $0", () => {
	const now = new Date(2026, 5, 15, 14, 0).getTime(), at = (hoursAgo) => new Date(now - hoursAgo * 3_600_000).toISOString();
	const run = (runId, cost) => ({ runId, id: runId, role: "generator", title: runId, state: "running", start: now - 60_000, omp: cost === null ? null : { cost }, alert: null });
	const done = (runId, hoursAgo, cost) => ({ runId, id: runId, role: "generator", title: runId, start: Date.parse(at(hoursAgo + 1)), end: at(hoursAgo), exit: 0, status: "ok", omp: cost === null ? null : { cost } });
	const proj = (name, listed, active, recent) => ({ dir: `/x/${name}`, name, listed, status: { running: true, slots: 2, main: { status: "ok" }, pending: [], active, recent }, last: null, error: null, waiting: [] });
	const spent = (...repos) => towerView(repos, now).all.spent;
	// two projects' today (14:00 now: 3 hours ago is 11:00 today, 15 hours ago is yesterday 23:00); yesterday's, and an unlisted project's, are not counted
	const alpha = proj("alpha", true, [run("a1", 1.5)], [done("a2", 3, 2.25), done("a3", 15, 9)]);
	const beta = proj("beta", true, [], [done("b1", 3, 3.1)]);
	const other = proj("other", false, [run("o1", 100)], [done("o2", 3, 100)]);
	expect(spent(alpha, beta, other)).toEqual({ text: "$6.85", usd: 6.85, sessions: 3, unknown: 0, sub: "3 sessions" });
	// a session today without a cost: the known sum, a plus, and the unknown count
	const partial = proj("gamma", true, [run("g1", null)], [done("g2", 2, 0.4)]);
	expect(spent(alpha, beta, partial)).toEqual({ text: "$7.25+", usd: 7.25, sessions: 5, unknown: 1, sub: "5 sessions · 1 cost unknown" });
	// every cost unknown is unknown, not $0; no sessions today is genuinely $0.00
	expect(spent(proj("d", true, [run("d1", null), run("d2", null)], []))).toEqual({ text: "unknown", usd: null, sessions: 2, unknown: 2, sub: "2 sessions · 2 costs unknown" });
	expect(spent(proj("e", true, [], [done("e1", 15, 5)]))).toEqual({ text: "$0.00", usd: 0, sessions: 0, unknown: 0, sub: "0 sessions" });
	// a run in both lists counts once
	expect(spent(proj("f", true, [run("f1", 2)], [done("f1", 1, 2)])).sessions).toBe(1);
});

test("bar: loops and busy/slots, needs you (warning), main failing only while some main fails, spend, updated (warning while stale)", () => {
	const now = new Date(2026, 5, 15, 14, 0).getTime();
	const run = (runId, cost) => ({ runId, id: runId, role: "generator", title: runId, state: "running", start: now - 60_000, omp: cost === null ? null : { cost }, alert: null });
	const proj = (name, main, active) => ({ dir: `/x/${name}`, name, listed: true, status: { running: true, slots: 2, main: { status: main }, pending: [], active, recent: [] }, last: null, error: null, waiting: [] });
	const bar = (repos, outage = null) => towerView(repos, now, {}, {}, outage).shell.bar.map(({ key, text, tone, side }) => ({ key, text, tone, side }));
	expect(bar([proj("alpha", "ok", [run("a1", 1.5)]), proj("beta", "ok", [])])).toEqual([
		{ key: "loops", text: "2 loops running · 1/4 busy", tone: null, side: null },
		{ key: "needs", text: "0 need you", tone: null, side: null },
		{ key: "spent", text: "$1.50 today", tone: null, side: "right" },
		{ key: "updated", text: "updated just now", tone: null, side: "right" },
	]);
	const failing = bar([proj("alpha", "fail", [run("a1", null)]), proj("beta", "fail", [])]);
	expect(failing.find((s) => s.key === "failing")).toEqual({ key: "failing", text: "main failing: alpha, beta", tone: "error", side: null });
	expect(failing.find((s) => s.key === "spent").text).toBe("spend unknown");
	expect(bar([proj("alpha", "ok", [])], "boom").find((s) => s.key === "updated")).toMatchObject({ tone: "warning", text: "unavailable · no data read yet" });
});

test("each project's Overview card: its state as the chip or a badge, error tone while main fails, its slot meter, main, queue, check with its series and running sessions; a stopped one folds", () => {
	const now = NOW;
	const listed = (name, status, over = {}) => ({ dir: `/x/${name}`, name, listed: true, status, last: null, error: null, waiting: [], ...over });
	const times = { full: { last20: { runs: 3, median: 102_000, wait: null }, slower: false, series: [90_000, 102_000, 110_000] } };
	const v = towerView([
		listed("alpha", goodStatus({ slots: 3, main: { status: "fail", repair: { issue: "tu-44" } }, times, queue: { ready: [{ id: "q1" }, { id: "q2" }], notReady: [] },
			active: [{ runId: "r1", id: "a1", role: "generator", title: "One", state: "running", start: now, tab: "7" }] }), { waiting: [{ id: "h1", title: "Name it", question: { author: "generator", at: new Date(now).toISOString(), body: "?" } }] }),
		listed("beta", goodStatus({ running: false, slots: 2 })),
		listed("gamma", goodStatus({ paused: true, slots: 2 })),
		listed("delta", null, { error: "status timed out" }),
	], now, { 7: "working" });
	const [alpha, beta, gamma, delta] = v.sections;
	expect(alpha.card).toEqual({ main: { text: "failing", tone: "error" }, meter: { busy: 1, slots: 3, text: "1/3 busy" }, queue: 2, check: { text: "1m42s", tone: "success" }, collapsed: false });
	expect([alpha.page.badge, alpha.rail]).toEqual([{ text: "running", tone: "success" }, { detail: "1/3 · running", tone: "error" }]);
	expect(proj(v, "/x/alpha").needs).toBe(1);
	// stopped: folded, no queue while its loop doesn't run; Start offers it
	expect([beta.card.collapsed, beta.card.queue, beta.buttons[0].act, beta.page.badge.text]).toEqual([true, null, "start", "stopped"]);
	// a state no chip says is a badge in its tone
	expect([gamma.page.badge, gamma.card.collapsed]).toEqual([{ text: "paused", tone: "warning" }, false]);
	// no read: error, folded, no figures
	expect([delta.page.badge.text, delta.card.collapsed, delta.card.meter, delta.card.main, delta.card.check]).toEqual(["error", true, null, null, null]);
});

test("the rail lists Overview, Needs you and each project with busy/slots, state, needs-you count and tone; a project's page has its state badge and stats; its rows carry agent props", async () => {
	const r = root(), now = NOW;
	const a = await repo(r, "alpha"), b = await repo(r, "beta");
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 4, run: now - 60 * 60_000 });
	a.put("loop.lock/board.json", { draining: false, idle: { slots: 1, reason: null }, waits: [], checking: null, waitingOnYou: [], alerts: {} });
	a.put("runs/r1.json", { runId: "r1", id: "a1", role: "generator", title: "First", state: "running", start: now - 5 * 60_000, tab: "7", model: "anthropic/opus", ompFile: join(a.dir, ".git/roundhouse/runs/r1.omp.json"),
		stateFile: join(a.dir, ".git/roundhouse/runs/r1.state.json") });
	a.put("runs/r1.state.json", { state: "working", since: new Date(now - 60_000).toISOString(), activity: new Date(now).toISOString(), tool: { name: "edit", command: "src/menubar.rs", since: new Date(now - 3000).toISOString() } });
	a.put("runs/r1.omp.json", { id: "s1", file: join(a.dir, "t.jsonl") });
	writeFileSync(join(a.dir, "t.jsonl"), JSON.stringify({ type: "message", message: { role: "assistant", usage: { cost: { total: 1.5 } } } }) + "\n");
	a.put("runs/r2.json", { runId: "r2", id: "a2", role: "evaluator", title: "Second", state: "running", start: now - 2 * 60_000, tab: "8" });
	a.put("runs/r3.json", { runId: "r3", id: "a3", role: "generator", title: "Third", state: "blocked", reason: "tab vanished", start: now });
	a.put("checks.json", { results: { [a.sha]: { status: "fail", at: 1 } }, repair: { sha: a.sha, issue: "fix1" } });
	writeFileSync(join(a.dir, ".roundhouse.json"), JSON.stringify({ check: "true", budget: { run: 20 } }));
	b.put("checks.json", {});
	writeFileSync(join(b.dir, ".roundhouse.json"), "{}");

	const v = await tower(a.dir, b.dir, "--agents", JSON.stringify({ 7: "working", 8: "waiting_input" }));
	const [alpha, beta] = v.sections;
	expect(alpha.page).toEqual({ badge: { text: "running", tone: "success" }, stats: [
		{ label: "Slots", value: "2 / 4", sub: "1 evaluator · 1 generator" },
		{ label: "Main", value: "failing", tone: "error", sub: "repair fix1" },
		{ label: "Check", value: "–", sub: "no check recorded" },
		{ label: "Run budget", value: "$1.50", sub: "of $20.00 · 8%" },
	] });
	// no run limit configured: no Run budget tile
	expect(beta.page.stats.map((s) => s.label)).toEqual(["Slots", "Main", "Check"]);
	expect(beta.page.stats[0]).toEqual({ label: "Slots", value: "0 / ?", sub: "loop not running" });
	expect([alpha.rail, beta.rail.detail]).toEqual([{ detail: "2/4 · running", tone: "error" }, "0/? · stopped"]);
	const row = (id) => sess(v, a.dir).rows.find((x) => x.id === id);
	const agent = (id) => row(id).agent;
	expect(agent("run r1")).toEqual({ name: "a1", task: "First", status: "running", badges: [{ text: "generator", tone: "info" }], model: "opus",
		tool: { name: "edit", intent: "src/menubar.rs", age: 3000 }, stats: { cost: 1.5, age: 5 * 60_000 } });
	// a session waiting on you: its state as a badge, a hollow glyph
	expect(agent("run r2")).toMatchObject({ name: "a2", status: "pending", badges: [{ text: "evaluator", tone: "accent" }, { text: "needs you", tone: "warning" }] });
	expect(agent("run r3")).toMatchObject({ name: "a3", task: "Third", status: "failed", badges: [{ text: "generator", tone: "info" }, { text: "blocked", tone: "error" }] });
	expect(agent(`idle ${a.dir} 1`)).toEqual({ name: "idle", task: "Waiting for a ready issue", status: "idle" });
	// Sessions' columns: role and state badges apart, and the second line: the tool a plain working session runs, what a
	// state means (never "Working…" on one that isn't working), a blocked run's reason, an empty line for a free slot
	expect(row("run r1").cols).toEqual({ role: { text: "generator", tone: "info" }, state: null, line: { tool: { name: "edit", intent: "src/menubar.rs", age: 3000 } } });
	expect(row("run r2").cols).toEqual({ role: { text: "evaluator", tone: "accent" }, state: { text: "needs you", tone: "warning" }, line: { text: "waiting in its tab: open it to see what for" } }); // no ask reported: unknown, never offered a reply
	expect(row("run r3").cols).toEqual({ role: { text: "generator", tone: "info" }, state: { text: "blocked", tone: "error" }, line: { text: "tab vanished" } });
	expect(row(`idle ${a.dir} 1`).cols).toEqual({ role: null, state: null, line: { text: "" } });
	// the scoped rows a project's Sessions draws keep them
	// Esc on the page goes to the rail; the rail's keys: move, page, then the project's own loop keys
});

test("each running loop's section shows its run budget, and a selected session's card its issue's, per project: a shared issue id never mixes", async () => {
	const r = root(), now = NOW;
	const a = await repo(r, "alpha"), b = await repo(r, "beta");
	writeFileSync(join(a.dir, ".roundhouse.json"), JSON.stringify({ check: "true", budget: { issue: 5, run: 10 } }));
	for (const [x, cost] of [[a, 1], [b, 2]]) {
		x.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1, run: now - 60 * 60_000 });
		x.put("log.jsonl", [logged("old", "x1", 120, { omp: { session: "o", cost: 4 } }), logged("f", "x1", 30, { omp: { session: "f", cost } })].map((e) => JSON.stringify(e)).join("\n") + "\n");
		x.put("runs/r.json", { runId: `r-${cost}`, id: "x1", role: "evaluator", title: "Shared", state: "running", start: now, tab: "7" });
	}
	const v = await tower(a.dir, b.dir);
	// only a run limit configured shows a Run budget tile; with none there is no limit text anywhere
	expect(v.sections.map((s) => s.page.stats.find((t) => t.label === "Run budget") ?? null)).toEqual([expect.objectContaining({ sub: expect.stringContaining("of $10.00") }), null]);
	const targets = (dir) => sess(v, dir).targets;
	const budget = (dir, row) => Object.fromEntries(targets(dir)[row].detail.facts.filter(([label]) => label.startsWith("Issue ")));
	expect(budget(a.dir, "run r-1")).toEqual({
		"Issue spend": [{ t: "$5.00 completed, unknown (1 cost unknown) active" }],
		"Issue limit": [{ t: "$5.00 issue limit; limit reached: it isn't launched again and asks you (blocked); a running session continues and can spend more", s: "warning" }],
	});
	expect(budget(b.dir, "run r-2")).toEqual({ "Issue spend": [{ t: "$6.00 completed, unknown (1 cost unknown) active" }] });
	expect(JSON.stringify(targets(b.dir)["run r-2"].detail)).not.toMatch(/limit configured/);
});

test("a running loop's section has Pause or Resume and one Stop, whose confirm offers Let them finish and Stop now; draining offers only Stop now; a stopped loop has none, and --keep shows it", async () => {
	const r = root(), now = NOW;
	const a = await repo(r, "alpha"), b = await repo(r, "beta"), gone = await repo(r, "gone");
	const board = (x, over) => x.put("loop.lock/board.json", { draining: false, paused: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: {}, ...over });
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 2 });
	board(a, {});
	for (const [id, role, ago] of [["a1", "generator", 2], ["a2", "evaluator", 1]]) a.put(`runs/${id}.json`, { runId: id, id, role, title: id, state: "running", start: now - ago * 60_000 });
	b.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1 });
	board(b, { paused: true, idle: { slots: 1, reason: "paused" } });
	gone.put("runs/g1.json", { runId: "g1", id: "g1", role: "generator", title: "g1", state: "running", start: now }); // no loop
	writeFileSync(join(gone.dir, ".roundhouse.json"), "{}");
	const v0 = await tower(a.dir, b.dir, gone.dir);
	let [sa, sb, sg] = v0.sections;
	const shape = (s) => s.controls.map((c) => [c.act, c.label, c.args?.join(" ") ?? null, c.confirm ? [c.confirm.head, ...c.confirm.choices.map((x) => `${x.act} ${x.label} ${x.args.join(" ")}${x.danger ? " danger" : ""}`)] : null]);
	expect(shape(sa)).toEqual([
		["pause", "Pause", "--pause", null],
		["stop", "Stop", null, ["Stop alpha's loop?", "stop-now Stop now --stop --now danger", "stop Let them finish --stop"]],
	]);
	expect(sa.controls[1].confirm.lead).toBe("2 sessions are running: a1 (generator), a2 (evaluator).");
	expect(sa.controls[1].confirm.choices.map((x) => x.what)).toEqual([
		"It exits at once; they keep running without a loop, and the next start picks them up.",
		"It starts nothing new, lets them finish first, then exits.",
	]);
	expect([proj(v0, b.dir).badge.text, count(v0, b.dir, "sessions"), count(v0, b.dir, "needs")]).toEqual(["paused", 0, 0]);
	// beta has no .roundhouse.json: Set up stays its card's primary while its loop runs
	expect(sb.buttons.map((b) => [b.label, b.variant])).toEqual([["Set up", "primary"], ["Resume", "default"], ["Stop", "danger"]]);
	expect(sb.controls.map((c) => c.act)).toEqual(["resume", "stop"]);
	expect(sb.controls[1].confirm.lead).toBe("No session is running.");
	expect(sb.controls[1].confirm.choices.map((x) => x.what)).toEqual(["It exits at once.", "It starts nothing new and exits."]);
	expect(sg.controls).toEqual([]);
	expect([proj(v0, gone.dir).badge.text, count(v0, gone.dir, "sessions")]).toEqual(["stopped", 1]);
	expect(sg.buttons.map((b) => [b.label, b.variant])).toEqual([["Start", "primary"]]);

	board(a, { draining: true });
	[sa] = (await tower(a.dir)).sections;
	expect(shape(sa)).toEqual([["stop", "Stop", null, ["Stop alpha's loop?", "stop-now Stop now --stop --now danger"]]]);

	b.put("loop.lock/owner.json", { pid: DEAD_PID, protocol: 2, slots: 1 }); // its loop exited
	const keptV = await tower("--keep", b.dir), [kept] = keptV.sections;
	expect([kept.name, proj(keptV, b.dir).badge.text, count(keptV, b.dir, "sessions"), kept.controls]).toEqual(["beta", "stopped", 0, []]);
});

// Restart is offered for session-based loops, not legacy pane owners. The supervisor chooses the new session.
test("Restart carries the pid and slots; Start all, Stop all and Restart all list the projects each applies to", async () => {
	const r = root(), now = NOW;
	const a = await repo(r, "alpha"), b = await repo(r, "beta"), c = await repo(r, "gamma"), d = await repo(r, "delta");
	const board = (x, over) => x.put("loop.lock/board.json", { draining: false, paused: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: {}, ...over });
	for (const x of [a, b, c, d]) writeFileSync(join(x.dir, ".roundhouse.json"), "{}");
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 2, session: "work" });
	board(a, {});
	a.put("runs/a1.json", { runId: "a1", id: "a1", role: "generator", title: "a1", state: "running", start: now });
	b.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 3, session: "beta" });
	board(b, { draining: true });
	// gamma stopped; delta's legacy loop has no session and offers no Restart
	d.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1 });
	board(d, {});
	const v = await tower(a.dir, b.dir, c.dir, d.dir);
	const [sa, sb, sc, sd] = ["alpha", "beta", "gamma", "delta"].map((n) => v.sections.find((s) => s.name === n));
	expect(sa.controls.map((x) => x.act)).toEqual(["pause", "restart", "stop"]);
	expect(sa.controls[1]).toEqual({ act: "restart", label: "Restart", args: ["--stop", "--now"], restart: { pid: process.pid, slots: 2 } });
	expect(sa.buttons.map((x) => [x.label, x.variant])).toEqual([["Pause", "default"], ["Restart", "default"], ["Stop", "danger"]]);
	expect(sb.controls.map((x) => x.act)).toEqual(["restart", "stop"]); // draining: Restart still detaches and starts it again
	expect([sc.controls, sd.controls.map((x) => x.act)]).toEqual([[], ["pause", "stop"]]);
	const dirs = (x) => x.dirs.map((dir) => v.sections.find((s) => s.dir === dir).name);
	expect([dirs(v.all.start), dirs(v.all.restart), dirs(v.all.stop)]).toEqual([["gamma"], ["alpha", "beta"], ["alpha", "beta", "delta"]]);
	expect(v.all.stop.confirm.head).toBe("Stop 3 loops?");
	expect(v.all.stop.confirm.choices.map((x) => [x.act, x.label, dirs(x)])).toEqual([["stop-now", "Stop now", ["alpha", "beta", "delta"]], ["stop", "Let them finish", ["alpha", "delta"]]]);
	expect(v.all.update).toBe(null);
	// nothing to act on: each says why its button is disabled
	for (const x of [a, b, d]) x.put("loop.lock/owner.json", { pid: DEAD_PID, protocol: 2, slots: 1 });
	const stopped = await tower(a.dir, b.dir, c.dir, d.dir);
	expect([stopped.all.restart.dirs, stopped.all.stop.dirs, stopped.all.stop.none, stopped.all.restart.none, dirs(stopped.all.start).length]).toEqual([[], [], "No loop is running", "No loop is running", 4]);
	// a project the block doesn't list isn't acted on: a loop the block stopped, shown again with --keep
	const kept = await tower("--keep", b.dir);
	expect([kept.sections.map((s) => s.listed), kept.all.start.dirs]).toEqual([[false], []]);
});

// --project DIRs are the block's listed projects: each gets a section, stopped or never run; one without
// .roundhouse.json isn't set up (Set up suggests scripts/check when it exists). A set-up one whose loop is
// stopped offers Start. A repo the block doesn't list shows only as the repo of a --keep DIR, with Add.
test("listed projects show stopped, not set up or lost, with Start, Set up and Remove; a kept unlisted repo offers Add; positional DIRs are refused", async () => {
	const r = root();
	const fresh = await repo(r, "fresh"), ready = await repo(r, "ready"), ran = await repo(r, "ran"), loose = await repo(r, "loose"), idle = await repo(r, "idle");
	mkdirSync(join(fresh.dir, "scripts"));
	writeFileSync(join(fresh.dir, "scripts/check"), "#!/bin/sh\n");
	writeFileSync(join(ready.dir, ".roundhouse.json"), "{}");
	writeFileSync(join(ran.dir, ".roundhouse.json"), "{}");
	ran.put("checks.json", {}); // ran once, stopped
	loose.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1 });
	idle.put("checks.json", {}); // unlisted, not kept: no section
	const gone = join(r, "gone");

	const v = await tower("--project", fresh.dir, "--project", ready.dir, "--project", ran.dir, "--project", gone, "--keep", loose.dir);
	const by = Object.fromEntries(v.sections.map((s) => [s.name, s]));
	expect(Object.keys(by)).toEqual(["fresh", "ready", "ran", "gone", "loose"]); // the listed in --project's order, the kept unlisted one after
	const acts = (s) => s.buttons.map((b) => `${b.label}${b.variant === "primary" ? " (primary)" : ""}`);
	const state = (dir) => proj(v, dir).badge.text;
	expect([state(fresh.dir), count(v, fresh.dir, "sessions"), by.fresh.listed, by.fresh.setup, acts(by.fresh)]).toEqual(["not set up", 0, true, { check: "scripts/check", project: "fresh", bound: false }, ["Set up (primary)"]]);
	expect(proj(v, fresh.dir).badge).toEqual({ text: "not set up", tone: "warning" });
	expect([state(ready.dir), by.ready.setup, acts(by.ready), sess(v, ready.dir).rows]).toEqual(["stopped", null, ["Start (primary)"], []]);
	expect(proj(v, ready.dir)).toMatchObject({ badge: { text: "stopped", tone: "muted" }, needs: 0, queue: null });
	expect([state(ran.dir), acts(by.ran)]).toEqual(["stopped", ["Start (primary)"]]);
	expect([by.gone.listed, state(gone), acts(by.gone)]).toEqual([true, "error", []]);
	expect(JSON.stringify(unknown(v))).toContain(`${gone} isn't a git checkout`);
	expect([state(loose.dir), by.loose.listed, acts(by.loose)]).toEqual(["running", false, ["Pause", "Add", "Stop"]]); // Stop, the danger button, last
	// one entry per project in the dashboard's model
	expect(v.shell.projects.map((p) => p.dir)).toEqual(v.sections.map((s) => s.dir));
	expect(by.loose.setup).toBe(null); // a loop it didn't list runs as it is
	expect((await world().main(towerMain, ["tower", loose.dir], { alive })).code).toBe(2);
	// a .kata.toml binding a project: Set up shows its name, bound (read-only in the block)
	writeFileSync(join(fresh.dir, ".kata.toml"), '[project]\nname = "shared"\n');
	const bound = (await tower("--project", fresh.dir)).sections[0].setup;
	expect(bound).toEqual({ check: "scripts/check", project: "shared", bound: true });
});

test("a project's Check shows its full check's median run time and wait in line, marked slower when the record says so; no runs, no figure", async () => {
	const r = root(), slow = await repo(r, "slow"), steady = await repo(r, "steady"), none = await repo(r, "none");
	const at = new Date(NOW - 3_600_000).toISOString(), line = (kind, outcome, run, wait = 30_000) => JSON.stringify({ kind, at, wait, run, outcome });
	const runs = (n, ms, kind = "merge") => Array.from({ length: n }, () => line(kind, "pass", ms));
	for (const p of [slow, steady, none]) { writeFileSync(join(p.dir, ".roundhouse.json"), "{}"); p.put("checks.json", {}); }
	// 20 runs of 4 min, then 20 of 6 min (1.5x); a reused pass and a precheck count in no full-check figure
	slow.put("times.jsonl", `${[...runs(20, 240_000), ...runs(20, 360_000, "check"), line("merge", "reused", null, null), line("precheck", "pass", 5_000)].join("\n")}\n`);
	steady.put("times.jsonl", `${[...runs(20, 240_000), ...runs(20, 250_000, "main")].join("\n")}\n`);
	none.put("times.jsonl", `${[line("precheck", "pass", 5_000), line("merge", "interrupted", null)].join("\n")}\n`);
	const by = Object.fromEntries((await tower(slow.dir, steady.dir, none.dir)).sections.map((s) => [s.name, s]));
	const check = (s) => [s.card.check, s.page.stats.find((t) => t.label === "Check")];
	expect(check(by.slow)).toEqual([{ text: "6m00s", tone: "warning" }, { label: "Check", value: "6m00s", tone: "warning", sub: "median of 20 · wait 30s · slower" }]);
	expect(check(by.steady)).toEqual([{ text: "4m10s", tone: "success" }, { label: "Check", value: "4m10s", sub: "median of 20 · wait 30s" }]);
	expect(check(by.none)[0]).toBe(null);
	expect(check(by.none)[1].value).toBe("–");
});

// A running loop offers no Show loop (it has no pane); a loop that exited at startup left its error,
// shown on the failed project, with Retry and a toast, until a loop gets through startup.
test("a running loop's card head has its controls and it has no pane; a failed start shows its error, when, a toast and Retry on the failed project", async () => {
	const r = root();
	const up = await repo(r, "up"), down = await repo(r, "down");
	for (const x of [up, down]) writeFileSync(join(x.dir, ".roundhouse.json"), "{}");
	up.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 2, pane: 17 });
	down.put("start-error.json", { at: NOW - 3 * 60_000, error: "Model bad/x (generator) failed its startup probe: not found\nsecond line" });
	const v = await tower("--project", up.dir, "--project", down.dir);
	const by = Object.fromEntries(v.sections.map((s) => [s.name, s]));
	const acts = (s) => s.buttons.map((b) => b.label);
	const state = (dir, vv = v) => proj(vv, dir).badge;
	expect([state(up.dir).text, acts(by.up), "pane" in by.up]).toEqual(["running", ["Pause", "Stop"], false]);
	expect([state(down.dir), acts(by.down), "pane" in by.down]).toEqual([{ text: "failed", tone: "error" }, ["Retry"], false]);
	expect(by.down.buttons[0]).toMatchObject({ act: "retry-start", variant: "primary" });
	expect(v.notices.filter((n) => n.key.startsWith("start ")).map((n) => [n.level, n.text, n.sub])).toEqual([["error", "down: the loop failed to start", "Model bad/x (generator) failed its startup probe: not found"]]);
	// while a loop runs, an error a failed second start left (the lock was held) isn't shown
	up.put("start-error.json", { at: 2, error: "Another loop is running (pid 1)." });
	expect((await tower("--project", up.dir)).notices.filter((n) => n.key.startsWith("start "))).toEqual([]);
	// a project the plugin keeps running (--wanted) whose loop isn't up is starting: no Start, Cancel start
	// instead, and the last failure is stale (a new one would have stopped it); a running one shows as running
	const wv = await tower("--project", up.dir, "--project", down.dir, "--wanted", up.dir, "--wanted", down.dir);
	const w = Object.fromEntries(wv.sections.map((s) => [s.name, s]));
	expect([state(down.dir, wv).text, acts(w.down), wv.notices.filter((n) => n.key.startsWith("start "))]).toEqual(["starting", ["Cancel start"], []]);
	expect([state(up.dir, wv).text, acts(w.up)]).toEqual(["running", ["Pause", "Stop"]]);
});


// y2vh, 1p2x: after `roundhouse --slots N` lowered a loop's count, it runs more sessions than slots until they end.
test("a loop over its slot count shows it honestly, shrinking, with no negative idle row; a running, undrained loop's card has its live preview", async () => {
	const r = root(), x = await repo(r, "x"), now = NOW;
	x.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 4 });
	const board = (over) => x.put("loop.lock/board.json", { draining: false, paused: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: {}, ...over });
	board({ idle: { slots: -2, reason: null } }); // a board an older loop wrote while over its count
	for (let n = 1; n <= 6; n++) x.put(`runs/r${n}.json`, { runId: `r${n}`, id: `x${n}`, role: "generator", title: `T${n}`, state: "running", start: now });
	let v = await tower(x.dir), [s] = v.sections;
	expect(s.page.stats[0].value).toBe("6 / 4");
	expect(s.card.meter).toEqual({ busy: 6, slots: 4, text: "6/4 busy" });
	expect(count(v, x.dir, "sessions")).toBe(6); // the Sessions tab counts them; the slots show on its card
	expect(sess(v, x.dir).rows.filter((r) => r.id.startsWith("idle"))).toEqual([]);
	expect(s.live).toEqual({ slots: 4, paused: false, key: "4 false r1 r2 r3 r4 r5 r6" });

	// at or under its count: no note; paused: the key says so; draining or stopped: no preview
	x.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 6 });
	board({ paused: true });
	v = await tower(x.dir); [s] = v.sections;
	expect([s.page.stats[0].value, s.card.meter.text, count(v, x.dir, "sessions")]).toEqual(["6 / 6", "6/6 busy", 6]);
	expect(s.live).toMatchObject({ slots: 6, paused: true, key: "6 true r1 r2 r3 r4 r5 r6" });
	board({ draining: true });
	expect((await tower(x.dir)).sections[0].live).toBeNull();
	x.put("loop.lock/owner.json", { pid: DEAD_PID, protocol: 2, slots: 6 }); // never alive: stopped
	expect((await tower(x.dir)).sections[0].live).toBeNull();
});

// 20zq: the Overview's Queue column, from each running loop's board queue (roundhouse next --queue, its picks).
test("the Overview's Queue column counts each running loop's ready issues, none while its loop isn't running", async () => {
	const r = root(), now = NOW;
	const a = await repo(r, "alpha"), b = await repo(r, "beta"), off = await repo(r, "off");
	for (const x of [a, b]) x.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 2 });
	const board = (x, queue) => x.put("loop.lock/board.json", { draining: false, paused: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: {}, queue });
	a.put("runs/r1.json", { runId: "r1", id: "a1", role: "generator", title: "Parse the config", state: "running", start: now });
	board(a, {
		ready: [
			{ role: "generator", id: "a2", title: "Config loader", priority: 1, held: { with: "a1", why: "both change src/config/config.js" } },
			{ role: "evaluator", id: "a3", title: "Review the cache", priority: 2, held: null },
			{ role: "generator", id: "a4", title: "Docs", priority: 3, held: null },
		],
		notReady: [{ id: "a5", title: "Later work", priority: 1, why: "blocked by a2" }, { id: "a6", title: "New idea", priority: null, why: "waits for intake" }],
	});
	board(b, { ready: [{ role: "generator", id: "b1", title: "Beta thing", priority: 0, held: null }], notReady: [] });
	off.put("loop.lock/board.json", { queue: { ready: [{ role: "generator", id: "o1", title: "Off", priority: 0, held: null }], notReady: [] } }); // no loop: never shown
	const v = await tower(a.dir, b.dir, off.dir);
	expect(v.shell.projects.map((p) => p.queue)).toEqual([3, 1, null]);
	expect(v.sections.map((s) => s.card.queue)).toEqual([3, 1, null]);
	// no loop running anywhere: nothing queued, and the empty line says why
	for (const x of [a, b]) x.put("loop.lock/owner.json", { pid: DEAD_PID, protocol: 2, slots: 2 });
	const stopped = await tower(a.dir, b.dir);
	expect(stopped.shell.projects.map((p) => p.queue)).toEqual([null, null]);
});

// b3aa: a loop runs the code it started with (owner.json hash); the tower tells it from the code it runs from itself.
test("a running loop on other code than the tower's install shows an Update fact and one notice; on the same code, or stopped, none", async () => {
	const r = root(), x = await repo(r, "x");
	const installed = toolHash(join(import.meta.dir, "../../.."));
	const update = (v) => v.notices.filter((n) => n.key.startsWith("update ")).map((n) => `${n.text} · ${n.sub}`);
	x.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 3, hash: "older" });
	expect(update(await tower(x.dir))).toEqual(["x: an update is installed · Stop, then Start, runs it"]);
	const lone = await tower(x.dir);
	expect([proj(lone, x.dir).badge.text, lone.sections[0].update]).toEqual(["running", false]); // no Restart (no session): not "update ready"
	x.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 3, hash: installed });
	expect(update(await tower(x.dir))).toEqual([]);
	x.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 3 }); // a loop from before owner.json named its code
	expect(update(await tower(x.dir))).toEqual([]);
	x.put("loop.lock/owner.json", { pid: DEAD_PID, protocol: 2, slots: 3, hash: "older" }); // never alive: stopped
	expect(update(await tower(x.dir))).toEqual([]);
	// with the session it runs in (a loop Restart can start again), the fact and notice say Restart, and the head's
	// update notice counts it and restarts only it
	const y = await repo(r, "y");
	x.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 3, session: "S", hash: "older" });
	y.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1, session: "S", hash: installed });
	const both = await tower(x.dir, y.dir);
	const state = (v, dir) => proj(v, dir).badge.text;
	expect([state(both, x.dir), state(both, y.dir)]).toEqual(["update ready", "running"]); // the Overview's State: x's loop runs older code and Restart is available
	expect([both.sections[0].update, both.sections[1].update]).toEqual([true, false]);
	expect(update(both)).toEqual(["x: an update is installed · Restart runs it"]);
	expect(both.all.update).toEqual({ act: "restart", text: "Update ready: restart 1 loop", sub: "x", label: "Restart", dirs: [x.dir] });
	expect(both.all.restart.dirs).toEqual([x.dir, y.dir]);
	y.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1, session: "S", hash: "older" });
	expect((await tower(x.dir, y.dir)).all.update).toMatchObject({ text: "Update ready: restart 2 loops", sub: "x, y", dirs: [x.dir, y.dir] });
	for (const z of [x, y]) z.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1, session: "S", hash: installed });
	expect((await tower(x.dir, y.dir)).all.update).toBe(null);
});

// Project mode: each project's Sessions, Needs you, Queue, Recent and Feed hold only its rows, and each tab's count is
// its list's length, the Overview's cells for that project.
test("each project's Project mode lists only its own rows, its tab counts are its lists' lengths and its Overview row's cells; the title and stats still count every project", async () => {
	const r = root(), now = NOW;
	const a = await repo(r, "alpha"), b = await repo(r, "beta"), c = await repo(r, "gamma");
	const at = (ago) => new Date(now - ago * 60_000).toISOString();
	const feed = (...es) => es.map(([ago, issue, text]) => JSON.stringify({ time: at(ago), level: "info", issue, text })).join("\n") + "\n";
	for (const x of [a, b]) x.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 2 });
	a.put("loop.lock/board.json", { alerts: { r1: "stuck" } });
	b.put("loop.lock/board.json", { alerts: { r2: "stuck" } });
	a.put("runs/r1.json", { runId: "r1", id: "a1", role: "generator", title: "Alpha work", state: "running", start: now - 5 * 60_000 });
	b.put("runs/r2.json", { runId: "r2", id: "b1", role: "generator", title: "Beta work", state: "running", start: now - 4 * 60_000 });
	a.put("log.jsonl", JSON.stringify(logged("f1", "a2", 30)) + "\n");
	b.put("log.jsonl", [logged("g1", "b2", 10), logged("g2", "b3", 20)].map((x) => JSON.stringify(x)).join("\n") + "\n");
	a.put("feed.jsonl", feed([30, "a1", "alpha first"], [10, "a2", "alpha second"]));
	b.put("feed.jsonl", feed([20, "b1", "beta first"], [5, "b2", "beta second"]));

	const v = await tower(a.dir, b.dir, c.dir);
	// across projects: the title and the Overview's Needs you still count both loops' rows
	expect(v.title).toBe("Roundhouse · 2/4 busy · 2 need you");
	const want = { [a.dir]: { sessions: 1, needs: 1, issues: 0, board: 0, feed: 2 }, [b.dir]: { sessions: 1, needs: 1, issues: 0, board: 0, feed: 2 }, [c.dir]: { sessions: 0, needs: 0, issues: 0, board: 0, feed: 0 } };
	for (const s of v.sections) {
		const p = proj(v, s.dir), tabs = Object.fromEntries(p.tabs.map((x) => [x.id, x.count]));
		expect(tabs, s.name).toEqual(want[s.dir]);
		// its rail's needs-you count and its Sessions list say the same
		expect([p.needs, sess(v, s.dir).rows.length], s.name).toEqual([tabs.needs, tabs.sessions]);
	}
});

// Two checkouts named app: each label (the scope's and its group's heading) adds its parent folder; two whose
// parent folders share a name too are told apart by their whole paths.
test("projects with the same folder name have distinct labels in the scopes and the group headings", async () => {
	const r = root();
	const work = await repo(r, "work/app"), side = await repo(r, "side/app"), far = await repo(r, "far/work/app"), solo = await repo(r, "solo");
	for (const [x, id] of [[work, "w1"], [side, "s1"]]) {
		x.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1 });
		x.put(`runs/${id}.json`, { runId: id, id, role: "generator", title: `${id} work`, state: "running", start: NOW - 60_000 });
	}
	const v = await tower(work.dir, side.dir, far.dir, solo.dir);
	expect(Object.fromEntries(v.shell.projects.map((p) => [p.dir, p.name]))).toEqual({ [work.dir]: homePath(work.dir), [side.dir]: "side/app", [far.dir]: homePath(far.dir), [solo.dir]: "solo" });
	// without the third app, the parent folder alone tells them apart
	const w = await tower(work.dir, side.dir);
	expect(w.shell.projects.map((p) => p.name).toSorted()).toEqual(["side/app", "work/app"]);
});

