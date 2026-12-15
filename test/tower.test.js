// roundhouse tower: the Tern block's data, from fake loop state in a world of repos (test/repo-world.js) and a fake kata (fakeKata in test/fake-loop-kata.js).
// The tower's main runs in this process; verify waiters are fake pids that `alive` says live or not.
import { expect } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { homePath, localTime, mins, toolHash } from "../src/core.js";
import { patchDigest } from "../src/patch.js";
import { fitCell, inertMarkdown, SIDEBAR_ROWS, towerView } from "../src/tower-view.js";
import { main as nextMain } from "../src/next.js";
import { main as towerMain } from "../src/tower.js";
import { concurrent } from "./loop-fixture.js";
import { repoWorld } from "./repo-world.js";

// One world per test: the helpers below find theirs through the test's async context.
const current = new AsyncLocalStorage();
const test = (name, fn) => concurrent(name, () => current.run({ w: repoWorld({ prefix: "tower-" }), live: new Set() }, fn));
// ROUNDHOUSE_DEADLINE_SCALE: these tests read what the tower shows, not how fast.
// One clock for the whole file: ages and durations are computed against ROUNDHOUSE_NOW, never the wall clock.
const NOW = Date.now();
// Never alive; a fake verify waiter's pid is alive until endLive.
const DEAD_PID = 999_999_999;
let nextPid = 900_000;
const alive = (pid) => pid === process.pid || current.getStore().live.has(pid);
const spawnLive = (n) => Array.from({ length: n }, () => { const pid = nextPid++; current.getStore().live.add(pid); return { pid }; });
const endLive = (procs) => { for (const p of procs) current.getStore().live.delete(p.pid); };
const root = () => { const r = join(current.getStore().w.base, "r"); mkdirSync(r); return r; };
async function repo(parent, name) {
	const r = current.getStore().w.repo(join(parent, name)), dir = r.dir;
	const put = (file, data) => { mkdirSync(join(dir, ".git/roundhouse", file, ".."), { recursive: true }); writeFileSync(join(dir, ".git/roundhouse", file), typeof data === "string" ? data : JSON.stringify(data)); };
	return { dir, sha: r.refs.get("main"), put, r };
}
// Bare dirs are listed projects; flags (--keep DIR, --wanted DIR, ...) pass through with their value.
const towerArgs = (args) => args.flatMap((a, i) => (a.startsWith("--") || args[i - 1]?.startsWith("--") ? [a] : ["--project", a]));
const towerRaw = (args, extra = {}) => current.getStore().w.main(towerMain, ["tower", ...towerArgs(args)], { env: { ROUNDHOUSE_DEADLINE_SCALE: "10", ROUNDHOUSE_NOW: String(NOW), ...extra }, alive });
const towerIn = async (extra, ...args) => {
	const p = await towerRaw(args, extra);
	if (p.code !== 0 || !p.out) throw new Error(`tower ${args.join(" ")}: exit ${p.code}, empty or failed output; stderr: ${p.err}`);
	return JSON.parse(p.out);
};
const tower = (...args) => towerIn({}, ...args);
// a cell's text as it reads: its whole text where its column cuts it (its hover title), without the padding that
// keeps the column's width (fitCell)
const cell = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((s) => (typeof s === "string" ? s : s.t)).join("") : c.badge ? c.badge.title ?? c.badge.text : c.title ?? cell(c.text)).trim();
// a cell as built, without the padding fitCell adds: its shape and tones as they were; a row with its cells so
const unpad = (c) => {
	if (typeof c === "string") return c.trimEnd();
	if (Array.isArray(c)) {
		const kept = c.filter((s) => (typeof s === "string" ? s : s.t).trim()).map(unpad);
		return kept.length === 0 ? "" : kept.length === 1 && typeof kept[0] === "string" ? kept[0] : kept;
	}
	return c?.badge ? { badge: { ...c.badge, text: c.badge.text.trimEnd() } } : c && "text" in c ? { ...c, text: unpad(c.text) } : c;
};
const unpadRow = (row) => ({ ...row, cells: row.cells.map(unpad) });
// a project's cell: its tag, a badge in its tone
const tag = (name) => ({ badge: { text: name, tone: expect.any(String) } });
const texts = (section) => section.rows.map((r) => r.cells.map(cell).filter(Boolean).join(" "));
// a Needs you or Sessions row as "<its project>: <its cells>"; the Overview's Needs you groups its rows by project
const grouped = (v, rows) => rows.map((row) => `${v.scopes.find((f) => f.id === row.dir).label}: ${row.cells.map(cell).filter(Boolean).join(" ")}`);
// a section's row in the Projects table, and its card's kv as "Label: value · …"
const projectRow = (section) => section.row.cells.map(cell).filter(Boolean).join(" ");
const facts = (section) => section.facts.map(([k, spans]) => `${k}: ${spans.map((s) => s.t).join("")}`).join(" · ");
const err = (section) => section.errors.map((l) => l.map((s) => (typeof s === "string" ? s : s.t)).join("")).join("\n");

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
	expect(projectRow(alpha)).toBe("alpha running 3 0 failing 2"); // Sessions, Queue (ready issues), Main, Needs you
	expect(facts(alpha)).toBe("Slots: 2/4 busy · Main: main failing · repair fix1 · Infra failures: 0 · Done this run: 0");
	expect(texts(alpha)).toEqual([
		"looks stuck evaluator a2 Second no recorded activity 2m ?",
		"running generator a1 First no recorded activity 5m $1.50",
		"idle free", // two free slots, a row each, alike; the held issue has none: it is the section's held line
		"idle free",
		"recovery generator a3 tab vanished 0m",
	]);
	// looks stuck is a failure (error), not a wait for you; the idle row is disabled with its reason,
	// not selectable and without keys; title and reason cells carry their whole text as title
	const rowOf = (id) => alpha.rows.find((x) => x.id === id);
	expect(alpha.rows[0].cells[0]).toEqual({ dot: "error", text: "looks stuck" });
	expect(rowOf("run r1").cells[4]).toEqual({ text: "First", title: "First" });
	expect(alpha.held).toBe("1 held back: a4 waits for a1 (same files)");
	for (const i of [1, 2]) expect(rowOf(`idle ${a.dir} ${i}`)).toMatchObject({ disabled: "A free slot: the loop starts a session here when it can.", cells: [{ dot: "muted", text: "idle" }, "", "", "", { text: "free" }, "", "", ""],
		agent: { name: "idle", task: "Waiting for a ready issue", status: "idle" }, cols: { role: null, state: null, line: { text: "" } } });
	expect(alpha.rows.some((x) => x.id.startsWith("wait "))).toBe(false); // no row for the held issue
	expect(rowOf("run r3").cells[4]).toEqual({ text: "tab vanished", title: "tab vanished" });
	expect(alpha.rows.filter((x) => x.disabled).map((x) => x.id)).toEqual([`idle ${a.dir} 1`, `idle ${a.dir} 2`]);
	const projects = [`project ${a.dir}`, `project ${b.dir}`];
	expect(Object.keys(v.ids).sort()).toEqual([...projects, "run r1", "run r2", "run r3", "run r9"]);
	expect(Object.keys(v.keys.rows).sort()).toEqual([...projects, "run r1", "run r2", "run r3", "run r9"]);
	// a project's row names its own loop's keys only: beta's is stopped
	expect([v.keys.rows[projects[0]].map((k) => k.key), v.keys.rows[projects[1]].map((k) => k.key)]).toEqual([["↵", "p", "s", "⇥"], ["↵", "⇥"]]);
	expect(err(alpha)).toBe("");
	expect(projectRow(beta)).toBe("beta stopped 1 not verified 0"); // no Queue while its loop isn't running; Needs you is "0", not empty
	expect(facts(beta)).toBe("Slots: loop not running · Without a loop: 1 running · Main: main not verified · Infra failures: 0");
	expect(texts(beta)).toEqual(["running generator b1 Left over no recorded activity 0m ?"]);
	// the Sessions rows (Project mode, one project each): the Overview's Sessions column counts them
	expect(grouped(v, v.rows)).toEqual([
		"alpha: looks stuck evaluator a2 Second no recorded activity 2m ?",
		"alpha: running generator a1 First no recorded activity 5m $1.50",
		"alpha: idle free",
		"alpha: idle free",
		"alpha: recovery generator a3 tab vanished 0m",
		"beta: running generator b1 Left over no recorded activity 0m ?",
	]);
	const none = () => [{ id: "sessions", label: "Sessions", count: 0, empty: "Nothing is running" }, { id: "needs", label: "Needs you", count: 0, empty: "Nothing needs you" }, { id: "issues", label: "Issues", count: 0, empty: "No open issues" }, { id: "board", label: "Board", count: 0, empty: "No open issues" }, { id: "feed", label: "Feed", count: 0, empty: "No loop events yet" }];
	expect(v.views).toEqual({
		all: [{ id: "projects", label: "Projects", count: 2 }, { id: "needs", label: "Needs you", count: 2, empty: "Nothing needs you" }],
		[a.dir]: [{ ...none()[0], count: 3 }, { ...none()[1], count: 2 }, ...none().slice(2)],
		[b.dir]: [{ ...none()[0], count: 1 }, ...none().slice(1)],
	});
	// Needs you: the stuck session's alert and the run in recovery, each issue by its title, its id after it; nothing else waits on you
	expect(grouped(v, v.needs)).toEqual([
		"alpha: alert Second  a2 looks stuck: no activity from its agent for a while 2m",
		"alpha: blocked Third  a3 tab vanished 0m",
	]);
});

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
		let [alpha] = (await tower(a.dir)).sections;
		expect(facts(alpha)).toContain("Main: main waits for the check, 3rd in line · 2 min"); // a main check goes after the merge and every session check
		expect(facts(alpha)).toContain("Check: a2 4 min · 3 waiting, longest 2 min");
		expect(alpha.rows.map((r) => r.cells[0].text)).toEqual(["waiting for verification", "checking", "waiting for verification"]);
		expect(cell(alpha.rows[0].cells[4])).toContain(`waits for the check, 1st in line · 2 min · ${held}`);
		expect(cell(alpha.rows[1].cells[4])).toContain("runs the check · 4 min");
		expect(cell(alpha.rows[2].cells[4])).toContain(`by hand · waits for the check, 2nd in line · 2 min · ${held}`);
		endLive(live); // the waits ended (started, failed or cancelled): their files may stay behind
		[alpha] = (await tower(a.dir)).sections;
		expect(facts(alpha)).not.toContain("waiting");
		expect(facts(alpha)).toContain("Check: a2 4 min");
		expect(alpha.rows.map((r) => r.cells[0].text)).toEqual(["running", "checking"]);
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
		const [alpha] = (await tower(a.dir)).sections;
		const row = (id) => cell(alpha.rows.find((x) => x.cells.some((c) => cell(c).includes(id))).cells[4]);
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
	const view = () => towerView([{ dir: "/alpha", name: "alpha", status }], now).sections[0];
	let section = view();
	expect(cell(section.rows[0].cells[4])).toContain("waits for the check, 1st in line · 12 min · held by a2 (4 min)");
	expect(cell(section.rows[1].cells[4])).toContain("runs the check · 4 min");
	expect(facts(section)).toContain("Check: a2 4 min · 3 waiting, longest 12 min");
	const heading = (s) => s.facts.find(([k]) => k === "Check")?.[1][0];
	for (const record of [holder, waiter]) {
		const original = record.since;
		for (const ms of [14 * minute, 15 * minute, 15 * minute + 1]) {
			record.since = now - ms;
			section = view();
			const row = section.rows[record === holder ? 1 : 0], tone = ms > 15 * minute ? "warning" : "info";
			expect(row.cells[0].dot).toBe(tone);
			expect(row.cells[4][0].s).toBe(tone);
			expect(heading(section).s).toBe(tone);
		}
		record.since = original;
	}
	status.verify = { concurrent: 1, holders: [{ ...holder, session: null, for: "main check" }], waiting: [] };
	section = view();
	expect(facts(section)).toContain("Main: main · runs the check · 4 min");
	expect(section.rows).toHaveLength(2); // main's check does not get a duplicate external row
	status.verify.holders[0].for = "merge feat";
	section = view();
	expect(section.rows[2].cells[0]).toEqual({ dot: "info", text: "checking" });
	expect(cell(section.rows[2].cells[4])).toContain("merge feat · runs the check · 4 min");
	status.verify = { concurrent: 1, holders: [], waiting: [] };
	section = view();
	expect(heading(section)).toBeUndefined();
	expect(section.rows.map((r) => r.cells[0].text)).not.toContain("checking");
});

test("several held slots and another repo's checks in machine scope: each is named, another repo's by its repo", async () => {
	const now = 2_000_000, minute = 60_000;
	const status = { running: true, slots: 1, main: { status: "ok" }, pending: [], active: [{ runId: "r1", id: "a1", title: "First", session: "a1-run", start: 0 }],
		verify: { scope: "machine", concurrent: 2, repo: "alpha", common: "/alpha/.git", holders: [
			{ pid: 1, for: "ab12", issue: "ab12", repo: "webapp", common: "/webapp/.git", slot: 0, since: now - 4 * minute },
			{ pid: 2, for: "main check", issue: null, repo: "api", common: "/api/.git", slot: 1, since: now - 2 * minute },
		], waiting: [{ pid: 3, for: "a1", issue: "a1", session: "a1-run", repo: "alpha", common: "/alpha/.git", since: now - minute, position: 1 }] } };
	const [section] = towerView([{ dir: "/alpha", name: "alpha", status }], now).sections;
	expect(cell(section.rows[0].cells[4])).toContain("First · waits for the check, 1st in line · 1 min · 2 of 2 slots held: webapp ab12 (4 min), api main check (2 min)");
	expect(facts(section)).toContain("Check: webapp ab12 4 min, api main check 2 min · 1 waiting, longest 1 min");
	expect(facts(section)).toContain("Main: main ✓ ok"); // api's main check isn't this repo's
	expect(section.rows.slice(1).map((r) => [r.cells[0].text, cell(r.cells[4])])).toEqual([
		["checking", "webapp ab12 · runs the check · 4 min"],
		["checking", "api main check · runs the check · 2 min"],
	]);
});

test("held-back issues have no rows and no word in a free slot's row: every free slot reads alike, and the section's held line names each hold", async () => {
	const wait = (id, title, over = {}) => ({ id, title, with: "a1", withTitle: "First", why: "same files", ...over });
	const sectionOf = (idle, waits) => {
		const status = { running: true, slots: 3, main: { status: "ok" }, pending: [], verify: { concurrent: 1, holders: [], waiting: [] }, active: [{ runId: "r1", id: "a1", title: "First", start: 0 }], idle, waits };
		const [section] = towerView([{ dir: "/alpha", name: "alpha", status }], 1_000).sections;
		expect(section.rows.some((r) => r.id.startsWith("wait "))).toBe(false);
		return section;
	};
	const idleRows = (s) => s.rows.filter((r) => r.id.startsWith("idle ")).map(({ id, ...r }) => r);
	// several holds: each named by its id in one line, no slot row saying any of it
	const many = sectionOf({ slots: 2, reason: null }, [wait("a2", "Second"), wait("a3", "Third", { why: "linked in kata" }), wait("a4", "Fourth")]);
	expect(many.held).toBe("3 held back: a2 waits for a1 (same files); a3 waits for a1 (linked in kata); a4 waits for a1 (same files)");
	const [first, second] = idleRows(many);
	expect(first).toEqual(second);
	expect(first).toMatchObject({ disabled: "A free slot: the loop starts a session here when it can.", agent: { task: "Waiting for a ready issue" }, cells: [{ text: "idle" }, "", "", "", { text: "free" }, "", "", ""] });
	expect(JSON.stringify(idleRows(many))).not.toContain("held back");
	// another reason keeps its own words, in every free slot alike; the held line stays
	const paused = sectionOf({ slots: 2, reason: "paused" }, [wait("a2", "Second")]);
	expect(idleRows(paused).map((r) => [r.agent.task, r.cells[4].text])).toEqual([["paused", "paused"], ["paused", "paused"]]);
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
	const section = (busy) => towerView([{ dir: "/alpha", name: "alpha", status: status(busy) }], 1_000).sections[0];
	const one = section(1);
	expect(one.rows.map((r) => r.id)).toEqual(["run r0", "idle /alpha 1", "idle /alpha 2", "idle /alpha 3"]);
	expect(one.card.sessions).toEqual(["run r0", "idle /alpha 1", "idle /alpha 2", "idle /alpha 3"]);
	for (const r of one.rows.slice(1)) {
		// a placeholder: muted, no issue, cost or age, nothing selects it
		expect(r).toMatchObject({ disabled: expect.any(String), cells: [{ dot: "muted", text: "idle" }, "", "", "", { text: "nothing is ready" }, "", "", ""], agent: { name: "idle", status: "idle" } });
		expect(r.agent.stats).toBeUndefined();
	}
	expect(section(4).rows.map((r) => r.id)).toEqual(["run r0", "run r1", "run r2", "run r3"]);
	expect(section(4).card.sessions).toEqual(["run r0", "run r1", "run r2", "run r3"]);
});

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
	// the message leads; Node's code and syscall go; a path in the project is relative to it, muted
	expect(b.errors).toEqual([[{ t: "not a directory", s: "error" }, " ", { t: ".git/roundhouse/runs", s: "mono muted" }]]);
	expect(projectRow(o)).toBe("ok draining 0 0 checking 0");
	expect(facts(o)).toContain(`Main: checking ${ok.sha.slice(0, 8)}`);
	expect(t.errors).toEqual([[{ t: "Unreadable state:", s: "error" }, " ", { t: ".git/roundhouse/runs/bad.json", s: "mono muted" }]]);
});

// A stale read (a clean one kept, then the state tears) names the torn file the same way.
test("a kept repo whose state tears shows the file relative and muted, not its absolute path", async () => {
	const r = root(), a = await repo(r, "alpha");
	const kept = (...args) => towerIn({ TERN_PLUGIN_DATA: join(r, "plugin-data") }, ...args);
	a.put("runs/ok.json", { runId: "ok", id: "a1", role: "generator", state: "recovery", start: NOW });
	expect((await kept(a.dir)).sections[0].errors).toEqual([]);
	a.put("runs/bad.json", "{");
	const v = await kept(a.dir);
	expect(v.head.stale).toBe(true);
	expect(v.sections[0].errors).toEqual([[{ t: "Unreadable state:", s: "error" }, " ", { t: ".git/roundhouse/runs/bad.json", s: "mono muted" }]]);
});

test("agents' live states show on their sessions' rows; one waiting for input needs you; the status line covers a running loop's repo and its worktrees", async () => {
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
	// r4's approval alert outranks its agent's state and counts once; r1 has no agent listed
	let v = await view({ 12: "working", 13: "waiting_input", 14: "waiting_input", 21: "idle" }, { 12: "stale", 13: "Pick one" });
	expect(v.title).toBe("Roundhouse · 4/4 busy · 2 need you");
	expect(texts(v.sections[0]).map((t) => t.split(" ").slice(0, -2).join(" "))).toEqual([
		"asks you generator ar3 Tr3 waiting for an answer", "wants approval generator ar4 Tr4 no recorded activity", "running generator ar1 Tr1 no recorded activity", "working generator ar2 Tr2 no recorded activity",
	]);
	expect(projectRow(v.sections[0])).toBe("alpha running 4 0 ok 2");
	expect(v.sections[0].row.cells.slice(1, 5).map(unpad)).toEqual([{ dot: "success", text: "running" }, "4", "0", [{ t: "ok", s: "success" }]]);
	expect(texts(v.sections[1])).toEqual(["idle evaluator b1 Left over no recorded activity 0m ?"]);
	expect(v.sections[1].rows[0].cells[0]).toEqual({ dot: "muted", text: "idle" }); // idle: nothing to act on
	expect(v.sections[0].rows[1].cells[0]).toEqual({ dot: "warning", text: "wants approval" });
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
		{ text: "2 need you: 1 question, 1 approval", tone: "warning" },
		{ text: "updated just now", tone: "muted" },
	];
	expect(v.status).toEqual([{ dirs: expect.any(Array), segments }]); // beta runs no loop: nothing
	// the repo, its worktree, and on macOS the /var spelling an agent's pane reports for /private/var
	const unresolved = (p) => (p.startsWith("/private/") ? [p.slice(8)] : []);
	expect(v.status[0].dirs.toSorted()).toEqual([a.dir, join(r, "alpha-w1"), ...unresolved(a.dir), ...unresolved(join(r, "alpha-w1"))].toSorted());
	// a stopped loop's section still names its dirs: Open this pane's project finds it from a pane there
	expect(v.sections[1].dirs).toContain(b.dir);
	// the agent working again stops counting; exited or unknown falls back to the record's state
	v = await view({ 13: "working", 14: "exited" }, { 13: "Pick one" });
	expect(v.targets["run r3"].asked).toBe(null);
	expect(v.title).toBe("Roundhouse · 4/4 busy · 1 needs you");
	expect(v.status[0].segments[2]).toEqual({ text: "1 needs you: 1 approval", tone: "warning" });
	a.put("loop.lock/board.json", { draining: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: {} });
	expect((await view({ 13: "garbage" })).status[0].segments[2]).toEqual({ text: "none need you", tone: "muted" });
});

const HELD = { "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human" }; // an issue waiting on you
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
	const [alpha, beta, br] = v.sections;
	expect(projectRow(alpha)).toBe("alpha running 0 0 not verified 2"); // its Needs you counts the issues waiting on you
	expect(v.needs.map(unpadRow)).toEqual([
		{ id: `ask ${a.dir}#h1`, dir: a.dir, cells: [{ dot: "pending", text: "question" }, [{ t: "Issue h1" }, { t: "  h1", s: "muted" }], { text: "Which name?", title: "Which name?" }, "7m"], menu: ["reply", "unblock-with-agent", "open-issue"],
			item: { kind: "question", filter: "questions", icon: "help", tone: "warning", label: "Issue h1", detail: "alpha · h1 · Which name?", value: "7m", issue: "h1", meta: "alpha · generator · asked 7m ago", author: "generator", body: "Which\nname?" } },
		{ id: `ask ${a.dir}#h2`, dir: a.dir, cells: [{ dot: "pending", text: "question" }, [{ t: "Issue h2" }, { t: "  h2", s: "muted" }], { text: "pick a name", title: "pick a name" }, ""], menu: ["reply", "unblock-with-agent", "open-issue"],
			item: { kind: "question", filter: "questions", icon: "help", tone: "warning", label: "Issue h2", detail: "alpha · h2 · pick a name", value: "", issue: "h2", meta: "alpha", author: null, body: null } },
		{ id: `unknown ${broken.dir}`, dir: broken.dir, disabled: "Nothing here can be answered until its next read succeeds.", cells: [{ dot: "muted", text: "unknown" }, "", expect.anything(), ""],
			item: expect.objectContaining({ kind: "unknown", filter: null, icon: "slash-circle", label: "broken" }) },
	]);
	// each question's card: its question and who asked, for the reply field; unblock: its project's questions, for Walk me through all 2
	expect(v.targets[`ask ${a.dir}#h1`]).toMatchObject({ id: "h1", pane: null, question: "Which\nname?", from: "generator · 7m ago", unblock: 2, detail: { meta: "alpha · waiting on you" } });
	expect(v.targets[`ask ${a.dir}#h2`]).toMatchObject({ question: null, from: "", unblock: 2 });
	expect(err(beta)).toBe("");
	// a restored block keeps a selection only while its row is in ids: the questions are; the unknown row isn't selectable
	expect(Object.keys(v.ids).filter((id) => !id.startsWith("project ")).sort()).toEqual([`ask ${a.dir}#h1`, `ask ${a.dir}#h2`]);
	expect(err(br)).toStartWith("Can't list what's waiting on you: ");
});

test("a project's board comes from its .roundhouse.json: its columns, the Done window and the hidden count; an unreadable config draws the default board", async () => {
	const r = root();
	const a = await repo(r, "alpha"), b = await repo(r, "beta");
	const issue = (id, work) => ({ short_id: id, title: id, status: "open", labels: [], created_at: "2026-01-01T00:00:00Z", metadata: { "work.status": work, "intake.done": "done" }, comments: [] });
	for (const x of [a, b]) writeFileSync(join(x.dir, "fake-kata.json"), JSON.stringify({ issues: { w1: issue("w1", "building"), k1: issue("k1", "blocked") } }));
	writeFileSync(join(a.dir, ".roundhouse.json"), JSON.stringify({ check: "true", board: { columns: [{ title: "Work", statuses: ["building", "review"] }], doneDays: 0 } }));
	writeFileSync(join(b.dir, ".roundhouse.json"), JSON.stringify({ check: "true", board: { doneDays: 99 } }));
	const v = await tower(a.dir, b.dir);
	const mine = v.scoped[a.dir].issues, plain = v.scoped[b.dir].issues;
	expect(mine.board.map((c) => [c.label, c.cards.length])).toEqual([["Work", 1]]);
	expect([mine.doneDays, mine.hidden]).toEqual([0, 1]);
	expect(plain.board.map((c) => c.label)).toEqual(["Triage", "Ready", "Building", "Review", "Reviewing", "Rejected", "Approved", "Blocked", "Done"]);
	expect([plain.doneDays, plain.hidden]).toEqual([3, 0]);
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
	expect(v.needs.map(unpadRow)).toEqual([
		{ id: `ask ${a.dir}#h1`, dir: a.dir, cells: [{ dot: "pending", text: "proposal" }, [{ t: "Issue h1" }, { t: "  h1", s: "muted" }], { text: "Which name?", title: "Which name?" }, "7m"], menu: ["reply", "unblock-with-agent", "open-issue"],
			item: { kind: "proposal", filter: "proposals", icon: "file-code", tone: "accent", label: "Issue h1", detail: "alpha · h1 · Which name?", value: "7m", issue: "h1", meta: "alpha · generator · asked 7m ago", author: "generator", body: "Which name?" } },
		{ id: `ask ${a.dir}#p1`, dir: a.dir, cells: [{ dot: "pending", text: "proposal" }, [{ t: "Issue p1" }, { t: "  p1", s: "muted" }], { text: "proposes a change to AGENTS.md", title: "proposes a change to AGENTS.md" }, "5m"], menu: ["reply", "open-issue"],
			item: { kind: "proposal", filter: "proposals", icon: "file-code", tone: "accent", label: "Issue p1", detail: "alpha · p1 · proposes a change to AGENTS.md", value: "5m", issue: "p1", meta: "alpha · generator · proposed 5m ago", author: "generator", body: null } },
	]);
	expect(v.targets[`ask ${a.dir}#p1`]).toMatchObject({ id: "p1", question: null, proposal: { files: ["AGENTS.md"], branch: "roundhouse/p1", by: "generator", when: "5m", digest: patchDigest(patch), notice: null, full: false,
		parts: [{ path: "AGENTS.md", label: "modified", adds: 1, dels: 1, text: patch, note: null }] } });
	expect(v.targets[`ask ${a.dir}#p1`]).not.toHaveProperty("unblock"); // a proposal alone is approved, not replied to: no agent for it
	expect(v.targets[`ask ${a.dir}#h1`].unblock).toBe(1);
	expect(v.targets[`ask ${a.dir}#p1`].detail.facts).toContainEqual(["Proposes", [{ t: "AGENTS.md", s: "mono" }]]);
	// an issue that also asks keeps its question beside the proposal
	expect(v.targets[`ask ${a.dir}#h1`]).toMatchObject({ question: "Which name?", proposal: { files: [".roundhouse.json", "AGENTS.md"], parts: [{ path: "AGENTS.md", text: patch }] } });
	expect(v.keys.proposal).toEqual([{ key: "⌘↵", what: "approve" }, { key: "Esc", what: "closes" }]);
	// the inbox's answer controls on each target: a proposal alone is decided (Approve primary, ⌘↵; Reject needs a reason),
	// one that also asks is replied to (Reply primary, Approve without a key)
	const reject = { key: "reject", act: "reject", label: "Reject", variant: "danger", primary: false, keys: null, needs: "Type the reason first" };
	const reply = { key: "reply", act: "send", label: "Reply", variant: "default", primary: true, keys: ["cmd", "enter"], needs: "Type a reply first" };
	expect(v.targets[`ask ${a.dir}#p1`].inbox).toEqual({ buttons: [reject, { key: "approve", act: "approve", label: "Approve", variant: "default", primary: true, keys: ["cmd", "enter"], needs: null }],
		placeholder: "Reason for rejecting p1's proposal", empty: null, keys: "proposal" });
	expect(v.targets[`ask ${a.dir}#h1`].inbox).toEqual({ buttons: [reject, { key: "approve", act: "approve", label: "Approve", variant: "default", primary: false, keys: null, needs: null }, reply],
		placeholder: "Reply to h1", empty: null, keys: "field" });
	expect(v.inbox.all).toEqual({ meta: "2 items · oldest 7m", filters: [{ id: "all", label: "All", count: 2 }, { id: "questions", label: "Questions", count: 0 }, { id: "proposals", label: "Proposals", count: 2 }, { id: "approvals", label: "Approvals", count: 0 }] });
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
	const rows = [...v.rows, ...v.needs, ...v.dock, ...v.sections.map((s) => s.row)];
	expect(rows.filter((x) => x.menu?.includes("reply")).map((x) => x.id)).toEqual([`ask ${c.dir}#q1`]);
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
	const rowText = (v) => grouped(v, v.needs);

	// grouped by project in the order they're listed, not by kind
	let v = await tower(a.dir, b.dir, c.dir, clone.dir);
	expect(rowText(v)).toEqual([
		"alpha: question Name it  q1 Which name? 4m",
		"beta: blocked Claimed  b1 claim intent left by a crashed loop 9m",
		"gamma: alert Checking  c1 wants approval for a tool in its tab 20m",
	]);
	expect(v.needs.map((row) => row.cells[0].dot)).toEqual(["pending", "error", "warning"]);
	expect(v.views.all[1].count).toBe(3);
	// the inbox: its filters count what each shows (a blocked run under All alone), All the same count as the tab; a
	// project's its own
	const filters = (inbox) => inbox.filters.map((f) => `${f.id} ${f.count}`);
	expect(v.inbox.all.meta).toBe("3 items · oldest 20m");
	expect(filters(v.inbox.all)).toEqual(["all 3", "questions 1", "proposals 0", "approvals 1"]);
	expect(v.needs.map((row) => row.item.filter)).toEqual(["questions", null, "approvals"]);
	expect(v.needs.map((row) => [row.item.icon, row.item.tone])).toEqual([["help", "warning"], ["lock", "error"], ["warn", "error"]]);
	expect(filters(v.inbox[c.dir])).toEqual(["all 1", "questions 0", "proposals 0", "approvals 1"]);
	expect(v.inbox[clone.dir]).toEqual({ meta: "Nothing needs you", filters: [{ id: "all", label: "All", count: 0 }, { id: "questions", label: "Questions", count: 0 }, { id: "proposals", label: "Proposals", count: 0 }, { id: "approvals", label: "Approvals", count: 0 }] });
	// the cards: the blocked run's clear steps, the alert's text
	expect(v.targets["run r1"].clear.steps.length).toBeGreaterThan(0);
	expect(v.targets["run r2"]).toMatchObject({ alert: "wants approval for a tool in its tab", pane: 5 });
	c.put("loop.lock/board.json", board({}));
	const agent5 = ["--agents", JSON.stringify({ 5: "waiting_input" }), "--asked", JSON.stringify({ 5: "Merge now?" })];
	// its omp reports no ask (an older omp, a dialog): the agent waits for something unknown, never offered a reply
	v = await tower(a.dir, b.dir, c.dir, clone.dir, ...agent5);
	expect(v.needs[2].item).toMatchObject({ kind: "waiting", filter: null, icon: "app-window", body: null });
	expect(rowText(v)[2]).toBe("gamma: waiting Checking  c1 waiting in its tab: open it to see what for 20m");
	expect(v.needs[2].menu).toEqual(["show-tab", "open-issue"]);
	expect(v.targets["run r2"]).toMatchObject({ asked: null, input: { kind: "unknown", run: "r2", ask: null } });
	// a pending tool approval
	c.put("runs/r2.state.json", { state: "waiting_approval", since: new Date(ago(20)).toISOString(), activity: new Date(ago(20)).toISOString() });
	v = await tower(a.dir, b.dir, c.dir, clone.dir, ...agent5);
	expect(v.needs[2].item).toMatchObject({ kind: "approval", filter: "approvals", icon: "shield-alert", body: null });
	expect(rowText(v)[2]).toBe("gamma: approval Checking  c1 wants approval for a tool in its tab 20m");
	expect(v.targets["run r2"]).toMatchObject({ asked: null, input: { kind: "approval", run: "r2", ask: null } });
	expect(filters(v.inbox.all)).toEqual(["all 3", "questions 1", "proposals 0", "approvals 1"]);
	// the agent asking instead of alerting is an agent asks row with what it asked
	c.put("runs/r2.state.json", { state: "waiting_input", since: new Date(ago(20)).toISOString(), activity: new Date(ago(20)).toISOString(), ask: { id: "call-1", since: new Date(ago(20)).toISOString() } });
	v = await tower(a.dir, b.dir, c.dir, clone.dir, ...agent5);
	expect(rowText(v)[2]).toBe("gamma: agent asks Checking  c1 Merge now? 20m");
	expect(v.needs[2].cells[0]).toEqual({ dot: "pending", text: "agent asks" });
	expect(v.needs[2].item).toMatchObject({ kind: "agent asks", filter: "questions", icon: "message", author: "c1 evaluator", meta: "gamma · evaluator · waiting 20m", body: "Merge now?" });
	expect(v.targets["run r2"]).toMatchObject({ asked: "Merge now?", input: { kind: "ask", run: "r2", ask: "call-1" } });
	expect(v.needs[2].menu).toEqual(["reply", "show-tab", "open-issue"]);
	expect(v.select.primary["run r2"]).toBe("send");
	expect(filters(v.inbox.all)).toEqual(["all 3", "questions 2", "proposals 0", "approvals 0"]);

	// resolved: the question answered (attention ok), the blocked run cleared, the agent back at work
	for (const x of [a, clone]) writeFileSync(join(x.dir, "fake-kata.json"), JSON.stringify({ issues: { q1: { ...asked, metadata: { "work.status": "ready", "work.attention": "ok" } } } }));
	rmSync(join(b.dir, ".git/roundhouse/runs/r1.json"));
	v = await tower(a.dir, b.dir, c.dir, clone.dir, "--agents", JSON.stringify({ 5: "working" }));
	expect(v.needs).toEqual([]);
	expect(v.views.all[1].count).toBe(0);

	// the same question in both clones only: one row, and every count says 1, the Projects row its first clone's
	for (const x of [a, clone]) writeFileSync(join(x.dir, "fake-kata.json"), JSON.stringify({ issues: { q1: asked } }));
	v = await tower(a.dir, b.dir, c.dir, clone.dir, "--agents", JSON.stringify({ 5: "working" }));
	expect(rowText(v)).toEqual(["alpha: question Name it  q1 Which name? 4m"]);
	expect([v.title, v.views.all[1].count, v.stats[1]]).toEqual(["Roundhouse · 1/8 busy · 1 needs you", 1, { label: "Needs you", value: "1", sub: "1 question", tone: "pending" }]);
	expect(v.sections.map((s) => [s.name, s.row.cells.map(cell)[5]])).toEqual([["alpha", "1"], ["beta", "0"], ["gamma", "0"], ["alpha-clone", "0"]]);
});

test("a project whose data can't be read is one unknown row in Needs you, never an empty all-clear", async () => {
	const r = root();
	const a = await repo(r, "alpha"), gone = join(r, "gone");
	mkdirSync(gone); // listed, but not a repo any more
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1 });
	let v = await tower(a.dir, gone);
	expect(v.needs.map(unpadRow)).toEqual([{ id: `unknown ${gone}`, dir: gone, disabled: "Nothing here can be answered until its next read succeeds.", cells: [{ dot: "muted", text: "unknown" }, "", expect.anything(), ""], item: expect.objectContaining({ kind: "unknown", filter: null, detail: expect.stringMatching(/^gone · .*isn't a git checkout/) }) }]);
	expect(v.inbox.all.filters[0].count).toBe(0); // an unknown row counts nowhere
	expect(v.ids[`unknown ${gone}`]).toBeUndefined();
	// the whole refresh failed and nothing was kept: every listed project is unknown
	v = await tower(a.dir, gone, "--outage", "tower timed out");
	expect(v.needs.map((row) => [v.scopes.find((f) => f.id === row.dir).label, cell(row.cells[2])])).toEqual([["alpha", "tower timed out"], ["gone", "tower timed out"]]);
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
	expect(towerView([repo], now).needs.map((row) => [cell(row.cells[0]), cell(row.cells[2])])).toEqual([["unknown", "status timed out"]]);
	// read fresh: the stuck session, the blocked run, the question; the question twice is one row
	const v = towerView([{ ...repo, status: s, last: null, error: null, waiting: [...waiting, ...waiting] }], now);
	expect(v.needs.map((row) => cell(row.cells[0]))).toEqual(["question", "alert", "blocked"]);
});

// The counting rule (towerView): the Needs you tab counts its rows but the disabled unknown ones, each condition once; the
// title says that number and so does the Needs you tile, its sub splitting it by kind; a project's row counts its own (its
// Project mode's Needs you count).
const counts = (v) => {
	const tab = v.views.all[1];
	return { title: Number(v.title.match(/(\d+) needs? you/)?.[1] ?? 0), tab: tab.count, needsTile: Number(v.stats[1].value),
		projects: Object.fromEntries(v.sections.map((s) => [s.name, Number(cell(s.row.cells[5]) || 0)])), filtered: Object.fromEntries(v.sections.map((s) => [s.name, v.views[s.dir][1].count])) };
};
test("one rule: the title, the Needs you tab and the stats count the Needs you rows, the tile's sub split by kind; a project's row counts its own", async () => {
	const now = NOW;
	const listed = (name, status, over = {}) => ({ dir: `/x/${name}`, name, listed: true, status, last: null, error: null, waiting: [], ...over });
	// the alert plus recovery-run fixture: a stuck session and a recovery run, both rows; only the recovery run is blocked
	let v = towerView([listed("alpha", goodStatus({ slots: 4, main: { status: "fail" }, active: [
		{ runId: "r1", id: "a1", role: "generator", title: "First", state: "running", start: now - 60_000 },
		{ runId: "r2", id: "a2", role: "evaluator", title: "Second", state: "running", start: now, alert: "stuck" },
	], pending: [{ runId: "r3", id: "a3", role: "generator", title: "Third", state: "recovery", reason: "tab vanished", start: now }] }))], now);
	expect(v.needs.map((r) => cell(r.cells[0]))).toEqual(["alert", "blocked"]);
	expect(v.title).toBe("Roundhouse · 2/4 busy · 2 need you");
	expect(counts(v)).toEqual({ title: 2, tab: 2, needsTile: 2, projects: { alpha: 2 }, filtered: { alpha: 2 } });
	expect(v.stats[1].sub).toBe("1 alert · 1 blocked run");
	// the stats fixture: an agent asking and a blocked run in alpha, a question in beta, an unreadable gamma (its row uncounted)
	v = towerView([
		listed("alpha", goodStatus({ slots: 2, main: { status: "fail" }, active: [{ runId: "r1", id: "a1", role: "generator", title: "Working", state: "running", start: now, tab: "7", reported: { state: "waiting_input", ask: { id: "call-1" } } }],
			pending: [{ runId: "r2", id: "a2", role: "generator", title: "Stuck claim", state: "blocked", reason: "claim intent left by a crashed loop", start: now }] })),
		listed("beta", goodStatus({ slots: 2 }), { waiting: [{ id: "h1", title: "Name it", question: { author: "generator", at: new Date(now).toISOString(), body: "Which name?" } }] }),
		listed("gamma", null, { error: "status timed out" }),
	], now, { 7: "waiting_input" });
	expect(v.needs.map((r) => cell(r.cells[0]))).toEqual(["agent asks", "blocked", "question", "unknown"]);
	expect(v.title).toBe("Roundhouse · 1/4 busy · 3 need you");
	expect(counts(v)).toEqual({ title: 3, tab: 3, needsTile: 3, projects: { alpha: 2, beta: 1, gamma: 0 }, filtered: { alpha: 2, beta: 1, gamma: 0 } });
	expect(v.stats[1].sub).toBe("1 question · 1 agent ask · 1 blocked run");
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
		expect([v.title, v.head.meta, v.stats.slice(0, 3), counts(v).tab, counts(v).projects]).toEqual(["Roundhouse", "1 project · 0 loops running", nothing.slice(0, 3), 0, { [repo.name]: 0 }]);
		expect(v.needs.map((r) => cell(r.cells[0]))).toEqual(["unknown"]); // still listed as unknown, just not counted
	}
	// beside a fresh project, the totals are that project's alone: its loop, its slot, its main all ok
	const v = towerView([stale, { dir: "/x/fresh", name: "fresh", listed: true, status: goodStatus(), last: null, error: null, waiting: [] }], now);
	expect([v.title, v.head.meta]).toEqual(["Roundhouse · 0/1 busy", "2 projects · 1 loop running"]);
	expect(v.stats.slice(0, 3)).toEqual([{ label: "Busy", value: "0/1", sub: "1 loop running" }, nothing[1], { label: "Main", value: "all ok", tone: "success" }]);
});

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

// Tern sizes a column by its cells' text (characters; a status dot 3 more, a badge 2 more) and hides columns until
// those fit, so a cell's text length must never move a column (roundhouse#a9s9).
test("every table's cells keep their column's width whatever their text, the grow column's past Tern's cap; a cut cell ends in … and carries its whole text", async () => {
	const now = NOW, at = (min) => new Date(now - min * 60_000).toISOString();
	const view = (text, model, name) => towerView([{ dir: "/x/p", name, listed: true, last: null, error: null, waiting: [{ id: "q1", title: text, question: { author: "generator", at: at(2), body: text } }],
		feed: [{ time: at(1), level: "warn", issue: "a1", text }, { time: at(1), level: "info", issue: null, text }],
		status: { running: true, slots: 4, main: { status: "ok" }, idle: { slots: 1, reason: text }, waits: [{ id: "a3", with: "a1", why: text }],
			active: [{ runId: "r1", id: "a1", role: "generator", title: text, model: `p/${model}`, state: "running", start: now - 5 * 60_000, alert: "stuck", omp: { cost: 12.5 } }],
			pending: [{ runId: "r2", id: "a2", role: "evaluator", state: "blocked", reason: text, start: now - 60_000 }],
			recent: [{ runId: "r0", id: "a0", role: "evaluator", title: text, model: `p/${model}`, start: at(30), end: at(20), exit: 0, status: "closed", landed: true, handoff: { commit: "c".repeat(40), acceptance: { closed: 1, total: 2 } }, publish: { push: "failed" } },
				{ runId: "r9", id: "a9", role: "generator", title: text, start: at(3000), end: at(2900), exit: 1, status: "open" }] } }], now);
	// display columns, as Tern draws them: a CJK character or an emoji takes two
	const cols = (s) => Bun.stringWidth(typeof s === "string" ? s : s.t);
	const width = (c) => (typeof c === "string" ? cols(c) : Array.isArray(c) ? c.reduce((n, s) => n + cols(s), 0)
		: c.badge ? cols(c.badge.text) + 2 : width(c.text) + (c.dot ? 3 : 0));
	const short = view("x", "m", "p"), long = view("x ".repeat(120), "m".repeat(60), "a-long-project-name"), wide = view("漢字テキスト🎉 ".repeat(30), "モデル".repeat(20), "プロジェクト名前");
	const tables = (v) => ({ sessions: v.rows, needs: v.needs, recent: v.dock, projects: v.sections.map((s) => s.row) });
	const grow = { sessions: [4], needs: [1, 2], recent: [2] }; // Needs you's Issue grows too (roundhouse#rgz5)
	for (const [name, rows] of Object.entries(tables(short))) {
		const all = [...rows, ...tables(long)[name], ...tables(wide)[name]];
		expect(all.length).toBeGreaterThan(1);
		all[0].cells.forEach((_, i) => {
			if (name === "projects" && i === 0) return; // the project's name: it changes only as projects are added or removed
			const widths = new Set(all.map((r) => width(r.cells[i])));
			if (grow[name]?.includes(i)) expect(Math.min(...widths)).toBeGreaterThanOrEqual(40); // Tern counts a grow column's to about 24
			else expect([name, i, widths.size]).toEqual([name, i, 1]);
		});
	}
	// long text cut at its column's width: … at the cut, the whole text its title; a grow column's isn't cut
	const [stuck] = long.rows;
	expect(stuck.cells[2]).toEqual({ text: `${"m".repeat(21)}…`, title: "m".repeat(60) });
	expect(stuck.cells[5].title).toBe(`1m ago · ${"x ".repeat(120)}`);
	expect([stuck.cells[5].text[0], stuck.cells[5].text.map((s) => (typeof s === "string" ? s : s.t)).join("")]).toEqual([{ t: "1m ago · ", s: "muted" }, expect.stringMatching(/^1m ago · x x .*x… *$/)]);
	expect(stuck.cells[4]).toEqual({ text: "x ".repeat(120), title: "x ".repeat(120) });
});

test("fitCell cuts and pads wide text to its column's display width: CJK and emoji take two columns, a wide character that won't fit whole is left for padding", () => {
	const cols = (c) => (typeof c === "string" ? Bun.stringWidth(c) : Array.isArray(c) ? c.reduce((n, s) => n + cols(s), 0) : c.badge ? cols(c.badge.text) : "t" in c ? cols(c.t) : cols(c.text));
	for (const text of ["漢字テキストです", "🎉🎉🎉🎉", "ab漢字cd", "a👨‍👩‍👧b👍🏽c", "日本", "x"]) for (const n of [5, 6, 7, 10]) {
		const fit = fitCell(text, n);
		expect([text, n, cols(fit)]).toEqual([text, n, n]);
		if (Bun.stringWidth(text) > n) expect(fit).toMatchObject({ title: text, text: expect.anything() });
		expect(cols(fitCell([{ t: text, s: "muted" }, " ", { t: "漢", s: "mono" }], n))).toBe(n);
		expect(cols(fitCell({ badge: { text, tone: "info" } }, n))).toBe(n);
	}
	// the cut keeps whole graphemes: a family emoji (two columns) isn't split into its people
	expect(fitCell("👨‍👩‍👧👨‍👩‍👧", 3)).toEqual({ text: "👨‍👩‍👧…", title: "👨‍👩‍👧👨‍👩‍👧" });
	expect(fitCell("漢字テキスト", 6)).toEqual({ text: ["漢字…", { t: " ", s: "muted" }], title: "漢字テキスト" });
	expect(fitCell("ab漢字", 6)).toBe("ab漢字"); // exactly fits: no cut, no padding
	// a column whose cells carry a dot: a dotted cell's text fills n columns, one without its dot the dot's 3 more
	expect([cols(fitCell({ dot: "success", text: "漢字テキスト" }, [10, 3])), cols(fitCell("漢字テキスト", [10, 3]))]).toEqual([10, 13]);
});

test("a session omp is retrying shows retrying with its provider's error, then provider failing once the watch alerts; a fallback shows in its model", async () => {
	const now = NOW, at = (min) => new Date(now - min * 60_000).toISOString();
	const reported = { state: "retrying", since: at(3), activity: at(0), tool: null, retry: { attempt: 2, maxAttempts: 10, error: "429 Rate limit exceeded", model: "anthropic/claude-x" } };
	const s = { running: true, slots: 2, main: { status: "ok" }, pending: [], active: [
		{ runId: "r1", id: "a1", role: "generator", title: "First", state: "running", start: now - 60_000, model: "anthropic/claude-x", reported, alert: null },
		{ runId: "r2", id: "a2", role: "generator", title: "Second", state: "running", start: now, model: "anthropic/claude-x", reported: { ...reported, since: at(16), fallback: { from: "anthropic/claude-x", to: "openai/gpt-y" } }, alert: "provider" },
	] };
	const v = towerView([{ dir: "/x/alpha", name: "alpha", listed: true, status: s, last: null, error: null, waiting: [] }], now);
	const [alpha] = v.sections;
	expect(texts(alpha)).toEqual([
		"provider failing generator claude-x → gpt-y a2 Second retrying anthropic/claude-x (429 Rate limit exceeded) · 16 min 0m ?",
		"retrying generator claude-x a1 First retrying anthropic/claude-x (429 Rate limit exceeded) · 3 min 1m ?",
	]);
	expect(alpha.rows.map((r) => r.cells[0].dot)).toEqual(["error", "warning"]); // failing: an alert; retrying: omp handles it, no alert yet
	expect(grouped(v, v.needs)).toEqual(["alpha: alert Second  a2 its model provider keeps failing: omp has retried it for a while 0m"]);
});

test("a session held at its provider's usage limit shows when it resumes, with no alert and nothing in Needs you", async () => {
	const now = NOW, at = (min) => new Date(now - min * 60_000).toISOString(), resetsAt = now + 3 * 3_600_000;
	const reported = { state: "usage_limit", since: at(3), activity: at(3), tool: null, usageLimit: { resetsAt: new Date(resetsAt).toISOString(), model: "anthropic/claude-x", error: "usage limit reached" } };
	const s = { running: true, slots: 2, main: { status: "ok" }, pending: [], active: [{ runId: "r1", id: "a1", role: "generator", title: "First", state: "running", start: now - 60_000, model: "anthropic/claude-x", reported, alert: null }] };
	const v = towerView([{ dir: "/x/alpha", name: "alpha", listed: true, status: s, last: null, error: null, waiting: [] }], now);
	const [alpha] = v.sections;
	expect(texts(alpha)).toEqual([`usage limit generator claude-x a1 First usage limit, resumes at ${localTime(resetsAt)} 1m ?`]);
	expect(alpha.rows[0].cells[0].dot).toBe("info");
	expect(grouped(v, v.needs)).toEqual([]);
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
	expect(v.stats).toEqual([
		{ label: "Busy", value: "1/4", sub: "2 loops running" },
		{ label: "Needs you", value: "3", sub: "1 question · 1 agent ask · 1 blocked run", tone: "pending" },
		{ label: "Main", value: "1 failing", sub: "alpha", tone: "error" },
		expect.objectContaining({ label: "Spent today" }),
	]);
	// mains passing, nothing waiting or blocked: no tones but Main's all ok
	a.put("checks.json", { results: { [a.sha]: { status: "ok", at: 1 } } });
	writeFileSync(join(b.dir, "fake-kata.json"), JSON.stringify({ issues: {} }));
	rmSync(join(a.dir, ".git/roundhouse/runs/r2.json"));
	expect((await tower(a.dir, b.dir)).stats).toEqual([
		{ label: "Busy", value: "1/4", sub: "2 loops running" },
		{ label: "Needs you", value: "0", sub: "nothing waits" },
		{ label: "Main", value: "all ok", tone: "success" },
		expect.objectContaining({ label: "Spent today" }),
	]);
	// no project listed: a head, no strip
	const none = await tower();
	expect([none.head, none.stats]).toEqual([{ meta: "0 projects · 0 loops running", updated: "updated just now", stale: false, error: null }, null]);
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

test("bar: loops and busy/slots, needs you (warning, opens Needs you), main failing only while some main fails, spend, updated (warning while stale), lowest priority dropping first", () => {
	const now = new Date(2026, 5, 15, 14, 0).getTime();
	const run = (runId, cost) => ({ runId, id: runId, role: "generator", title: runId, state: "running", start: now - 60_000, omp: cost === null ? null : { cost }, alert: null });
	const proj = (name, main, active) => ({ dir: `/x/${name}`, name, listed: true, status: { running: true, slots: 2, main: { status: main }, pending: [], active, recent: [] }, last: null, error: null, waiting: [] });
	const bar = (repos, outage = null) => towerView(repos, now, {}, {}, outage).bar.map(({ key, text, tone, side, act, priority, min }) => ({ key, text, tone, side, act, priority, min }));
	expect(bar([proj("alpha", "ok", [run("a1", 1.5)]), proj("beta", "ok", [])])).toEqual([
		{ key: "loops", text: "2 loops running · 1/4 busy", priority: 2 },
		{ key: "needs", text: "0 need you", act: "needs", priority: 3 },
		{ key: "spent", text: "$1.50 today", side: "right", priority: 5 },
		{ key: "updated", text: "updated just now", side: "right", priority: 1 },
	]);
	const failing = bar([proj("alpha", "fail", [run("a1", null)]), proj("beta", "fail", [])]);
	expect(failing.find((s) => s.key === "failing")).toEqual({ key: "failing", text: "main failing: alpha, beta", tone: "error", priority: 4, min: "16ch" });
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
	const [alpha, beta, gamma, delta] = v.sections.map((s) => s.card);
	expect(alpha).toEqual({ status: "running", badge: null, tone: "error", needs: "1 needs you", collapsed: false,
		menu: [{ id: "pause", label: "Pause" }, { id: "stop", label: "Stop…", danger: true }, { id: "slots", label: "Slots…" }, "-", { id: "open", label: "Open" }, { id: "remove", label: "Remove", danger: true }],
		meter: { busy: 1, slots: 3, text: "1/3 busy" }, main: { text: "failing", tone: "error" }, queue: 2,
		check: { text: "1m42s", tone: "success", series: [90_000, 102_000, 110_000] }, sessions: ["run r1"] });
	// stopped: no chip or badge (its Start says it), folded, no queue while its loop doesn't run
	expect([beta.status, beta.badge, beta.tone, beta.collapsed, beta.queue, beta.menu, v.sections[1].buttons[0].act]).toEqual([null, null, null, true, null, [{ id: "open", label: "Open" }, { id: "remove", label: "Remove", danger: true }], "start"]);
	// a state no chip says is a badge in its tone
	expect([gamma.status, gamma.badge, gamma.collapsed]).toEqual([null, { text: "paused", tone: "warning" }, false]);
	// no read: Failed, folded, no figures
	expect([delta.status, delta.collapsed, delta.meter, delta.main, delta.check, delta.sessions]).toEqual(["error", true, null, null, null, []]);
	// the Main tile names the failing project and its repair issue
	expect(v.stats[2]).toEqual({ label: "Main", value: "1 failing", sub: "alpha · repair tu-44", tone: "error" });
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
	expect(v.rail).toEqual([
		{ id: "overview", label: "Overview", icon: "home" },
		{ id: "needs", label: "Needs you", icon: "inbox", value: "2", tone: "warning" },
		{ id: a.dir, label: "alpha", detail: "2/4 · running", icon: "repeat", tone: "error", value: "2" }, // main failing: error
		{ id: b.dir, label: "beta", detail: "0/? · stopped", icon: "repeat", tone: "muted", value: "" },
	]);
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
	const row = (id) => alpha.rows.find((x) => x.id === id);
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
	expect(v.scoped[a.dir].rows.map((x) => x.agent.name)).toEqual(["a2", "a1", "idle", "a3"]);
	// Esc on the page goes to the rail; the rail's keys: move, page, then the project's own loop keys
	expect(v.keys.back).toEqual({ key: "Esc", what: "rail" });
	expect(v.keys.rail[a.dir].map((k) => k.key)).toEqual(["↑↓", "↵", "p", "s", "⇥"]);
	expect(v.keys.rail[b.dir].map((k) => k.key)).toEqual(["↑↓", "↵", "⇥"]);
	expect(v.keys.rail.all.map((k) => k.key)).toEqual(["↑↓", "↵", "p", "s"]);
});

test("carly: the context names running loops and what needs you in at most 400 characters; loops lists each listed project's state, busy/slots and its waiting items", async () => {
	const r = root(), now = NOW;
	const a = await repo(r, "alpha"), b = await repo(r, "beta"), k = await repo(r, "kept");
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 3 });
	a.put("loop.lock/board.json", { draining: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: { r3: "approval" } });
	const run = (id, tab) => a.put(`runs/${id}.json`, { runId: id, id: `a${id}`, role: "generator", title: `T${id}`, state: "running", start: now, tab, stateFile: join(a.dir, `.git/roundhouse/runs/${id}.state.json`) });
	run("r1", "7"); run("r2", "8"); run("r3", "9");
	a.put("runs/r1.state.json", { state: "waiting_input", since: new Date(now).toISOString(), activity: new Date(now).toISOString(), ask: { id: "call-1", since: new Date(now).toISOString() } });
	writeFileSync(join(b.dir, ".roundhouse.json"), "{}");
	b.put("checks.json", {});
	k.put("checks.json", {}); // a stopped loop the block isn't listing: not Carly's
	const issue = (id, body) => ({ short_id: id, title: `Issue ${id}`, status: "open", labels: [], created_at: "2026-01-01T00:00:00Z", metadata: HELD, comments: body ? [{ author: "evaluator", body, created_at: new Date(now).toISOString() }] : [] });
	writeFileSync(join(b.dir, "fake-kata.json"), JSON.stringify({ issues: { h1: issue("h1", "Which name?") } }));

	const v = await tower(a.dir, b.dir, "--keep", k.dir, "--agents", JSON.stringify({ 7: "waiting_input", 8: "working" }), "--asked", JSON.stringify({ 7: "Pick one" }));
	expect(v.carly.context).toBe("1 loop running; 3 need you: alpha ar1, alpha ar3, beta h1");
	expect(v.carly.loops).toEqual([
		{ project: "alpha", dir: a.dir, state: "running", busy: 3, slots: 3, needsYou: [
			{ kind: "session", issue: "ar1", title: "Tr1", role: "generator", pane: 7, why: "asks a question", question: "Pick one" },
			{ kind: "session", issue: "ar3", title: "Tr3", role: "generator", pane: 9, why: "wants approval", question: null },
		] },
		{ project: "beta", dir: b.dir, state: "stopped", busy: 0, slots: null, needsYou: [
			{ kind: "issue", issue: "h1", title: "Issue h1", why: "waiting on you", question: "Which name?" },
		] },
	]);

	// more than 400 characters of waiting items: cut at an item, an ellipsis saying more follow
	const ids = Array.from({ length: 5 }, (_, i) => `waiting-on-a-rather-long-issue-name-${i}`.padEnd(90, "x"));
	writeFileSync(join(b.dir, "fake-kata.json"), JSON.stringify({ issues: Object.fromEntries(ids.map((id) => [id, issue(id)])) }));
	const c = (await tower(a.dir, b.dir)).carly;
	expect(c.loops[1].needsYou).toHaveLength(5);
	expect(c.context.length).toBeLessThanOrEqual(400);
	expect(c.context).toStartWith("1 loop running; 6 need you: alpha ar3, beta waiting-on-a-rather-long-issue-name-");
	expect(c.context).toEndWith(", …");
	// nothing listed: no loops, none need you
	expect((await tower()).carly).toEqual({ context: "0 loops running; 0 need you", loops: [] });
});

test("sidebar: each project's state, the running sessions with their tabs and the actionable Needs you items, each named by issue and project; every list and text bounded", async () => {
	const r = root(), now = NOW;
	const a = await repo(r, "alpha"), b = await repo(r, "beta");
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 3 });
	a.put("loop.lock/board.json", { draining: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: { r3: "approval" } });
	const run = (id, tab) => a.put(`runs/${id}.json`, { runId: id, id: `a${id}`, role: "generator", title: `T${id}`, state: "running", start: now, tab, stateFile: join(a.dir, `.git/roundhouse/runs/${id}.state.json`) });
	run("r1", "7"); run("r2", "8"); run("r3", "9");
	a.put("runs/r1.state.json", { state: "waiting_input", since: new Date(now).toISOString(), activity: new Date(now).toISOString(), ask: { id: "call-1", since: new Date(now).toISOString() } });
	writeFileSync(join(b.dir, ".roundhouse.json"), "{}");
	b.put("checks.json", {});
	const issue = (id, title = `Issue ${id}`) => ({ short_id: id, title, status: "open", labels: [], created_at: "2026-01-01T00:00:00Z", metadata: HELD, comments: [] });
	writeFileSync(join(b.dir, "fake-kata.json"), JSON.stringify({ issues: { h1: issue("h1") } }));

	const s = (await tower(a.dir, b.dir, "--agents", JSON.stringify({ 7: "waiting_input", 8: "working" }), "--asked", JSON.stringify({ 7: "Pick one" }))).sidebar;
	expect(s.head).toEqual({ updated: "updated just now", stale: false, error: null });
	expect(s.totals).toEqual({ loops: 1, busy: 3, slots: 3, needs: 3 });
	// each project's loop controls as the dashboard offers them (Restart isn't one): a stopped loop offers none
	expect(s.projects).toEqual([
		{ dir: a.dir, name: "alpha", detail: "3/3 · running", tone: expect.any(String), needs: 2, controls: [{ act: "pause", label: "Pause" }, { act: "stop", label: "Stop" }] },
		{ dir: b.dir, name: "beta", detail: "0/? · stopped", tone: "muted", needs: 1, controls: [] },
	]);
	expect(s.sessions.map((x) => [x.id, x.project, x.issue, x.title, x.role, x.state, x.pane])).toEqual([
		["run r1", "alpha", "ar1", "Tr1", "generator", "asks you", 7],
		["run r3", "alpha", "ar3", "Tr3", "generator", "wants approval", 9],
		["run r2", "alpha", "ar2", "Tr2", "generator", "working", 8],
	]);
	// what needs you, in Needs you's order, each the id the dashboard selects, its project, issue and title, and the tab
	// a session's opens
	expect(s.needs.map((x) => [x.id, x.project, x.kind, x.issue, x.title, x.pane])).toEqual([
		["run r1", "alpha", "agent asks", "ar1", "Tr1", 7],
		["run r3", "alpha", "alert", "ar3", "Tr3", 9],
		[`ask ${b.dir}#h1`, "beta", "question", "h1", "Issue h1", null],
	]);
	expect(s.needs[0].why).toBe("Pick one");
	expect(s.more).toEqual({ projects: 0, sessions: 0, needs: 0, groups: 0 });
	// the panel's groups: one per project with rows, in project order, each its needs then its sessions, without dir and project
	expect(s.groups.map((g) => [g.dir, g.name, g.needs.map((x) => x.id), g.sessions.map((x) => x.id), g.more])).toEqual([
		[a.dir, "alpha", ["run r1", "run r3"], ["run r1", "run r3", "run r2"], 0],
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

// log.jsonl records as finalize writes them; end is minutes ago.
const logged = (runId, id, ago, over = {}) => ({ runId, id, role: "generator", title: `Title ${id}`, start: new Date(NOW - (ago + 10) * 60_000).toISOString(), end: new Date(NOW - ago * 60_000).toISOString(), exit: 0, status: "open", labels: [], landed: false, handoff: { reported: null, commit: "c".repeat(40), acceptance: { closed: 0, total: 0 } }, notes: [], omp: null, ...over });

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
	const project = (row) => v.scopes.find((f) => f.id === row.dir).label;
	expect(v.dock.map((row) => `${project(row)}: ${row.cells.map(cell).join(" ")}`)).toEqual([
		"alpha: 5m ago a3 Title a3 generator @default needs-human   ?",
		"beta: 10m ago b1 Title b1 generator  sent back 1/2  ?",
		"beta: 20m ago b2 Title b2 generator  blocked 0/1  ?",
		"alpha: 30m ago a2 Title a2 evaluator claude-sonnet-5-5:low closed 3/3 abcdef01 push failed $1.25",
		"beta: 40m ago b3 b3 generator  closed  cccccccc push unknown ?",
		"alpha: 50m ago a4 Title a4 generator  failed   ?",
	]);
	expect(v.dock[3].cells[7].dot).toBe("error");
	// a finished row as an agent row: the outcome toned (landed success, sent back and needs-human warning, blocked and failed error), the end as a badge, the run's length as its timer
	const agentOf = (id) => v.dock.find((row) => row.id === `done ${id}`).agent;
	expect(agentOf("f1")).toEqual({ name: "a2", task: "Title a2", status: "done", badges: [{ text: "evaluator", tone: "accent" }, { text: "closed", tone: "success" }], model: "claude-sonnet-5-5:low", stats: { cost: 1.25, took: 600_000 } });
	expect(agentOf("g1")).toEqual({ name: "b1", task: "Title b1", status: "aborted", badges: [{ text: "generator", tone: "info" }, { text: "sent back", tone: "warning" }], stats: { took: 600_000 } });
	expect(agentOf("f3")).toMatchObject({ status: "failed", badges: [{ text: "generator", tone: "info" }, { text: "failed", tone: "error" }] });
	// in Sessions' columns: the outcome as the state badge, the end on its second line
	expect(v.dock.find((row) => row.id === "done f1").cols).toEqual({ role: { text: "evaluator", tone: "accent" }, state: { text: "closed", tone: "success" }, line: { text: "ended 30m ago" } });
	expect(agentOf("g2").badges[1]).toEqual({ text: "blocked", tone: "error" });
	// Recent's pages are each project's own, newest first within each
	expect(v.sections.flatMap((s) => v.recent.pages[s.dir].flat()).map((row) => `${project(row)} ${cell(row.cells[1])}`)).toEqual(["alpha a3", "alpha a2", "alpha a4", "beta b1", "beta b2", "beta b3"]);
	// a running session's model cell: selector without its provider, no tier even when routed; the role name when nothing resolved it; a pinned one
	const modelOf = (s, id) => s.rows.find((row) => row.cells[3] === id).cells[2];
	expect([modelOf(v.sections[0], "a1"), modelOf(v.sections[1], "b9"), modelOf(v.sections[1], "b8")]).toEqual(["claude-opus-5-5:high", "@default", "model"]);
	expect(facts(v.sections[0])).toContain("Unpushed: 1");
	expect(facts(v.sections[1])).not.toContain("Unpushed");
	// each row's card: its facts and, for a session, its agent with the age that counts on while it runs
	const { detail: d1, ...t1 } = v.targets["run r1"];
	expect(t1).toEqual({ dir: a.dir, id: "a1", pane: 42, evidence: join(a.dir, ".worktrees/a1/.evidence/a1"), evidenceShown: join(a.dir, ".worktrees/a1/.evidence/a1"), hasEvidence: false, asked: null, input: null, alert: null, reason: null, clear: null, question: null });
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
	expect(tf1).toEqual({ dir: a.dir, id: "a2", pane: null, evidence: join(a.dir, ".worktrees/a2/.evidence/a2"), evidenceShown: join(a.dir, ".worktrees/a2/.evidence/a2"), hasEvidence: true, asked: null, input: null, alert: null, reason: null, clear: null, question: null });
	const { history: _finished, lifecycle: finishedLife, ...df1Card } = df1;
	expect(finishedLife.every((s) => s.status === "done")).toBe(true); // on main: every step done
	// a finished session's head has no state: its outcome is a kv fact, as its end, criteria and commit
	expect(df1Card).toEqual({ head: [{ t: "a2", s: "code" }, { t: "  Title a2" }], meta: "alpha · evaluator", agent: null, stage: "on main",
		sub: [{ t: "alpha · evaluator", s: "muted" }, { t: " · claude-sonnet-5-5:low", s: "muted" }], tone: null, facts: [
		["Outcome", [{ t: "closed", s: "success" }], "kv"], ["Role", [{ t: "evaluator" }], "head"], ["Model", [{ t: "claude-sonnet-5-5:low", s: "code" }], "head"], ["Project", [{ t: "alpha" }], "head"], ["Ended", [{ t: "30m ago", s: "mono" }], "kv"], ["Criteria", [{ t: "3/3", s: "mono" }], "kv"],
		["Commit", [{ t: "abcdef01", s: "mono" }, { t: " push failed", s: "error" }], "kv"], ["Cost", [{ t: "$1.25", s: "mono" }], "tile"], ["Worktree", [{ t: "not recorded", s: "muted" }], "kv"],
		["Issue spend", [{ t: "$1.25 completed, $0.00 active" }], "kv"],
	] });
	expect(Object.keys(v.ids).filter((id) => !id.startsWith("project ")).sort()).toEqual(["done f1", "done f2", "done f3", "done g1", "done g2", "done g3", "run r1", "run r2", "run r3"]); // sessions and the dock, never feed rows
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
	// roundhouse merge's record of a no-op merge (src/merge.js: push "already")
	a.put(`published/${sha}.json`, { sha, branch: "roundhouse/a1", at: "2026-01-01T00:00:00Z", push: "already" });
	const v = await tower(a.dir), row = v.dock[0];
	expect(cell(row.cells[7])).toBe("ffffffff already there");
	expect(row.cells[7].dot).toBe("muted");
	expect(v.notices.map((n) => n.text)).toEqual(["alpha: a1 reached main, already there"]);
	expect(JSON.stringify(v)).not.toContain("push unknown");
	expect(facts(v.sections[0])).not.toContain("Unpushed");
});

test("a finished row's outcome badge: handed off and landed read success even though the sheet's Outcome keeps to review as info; a record without times has no timer or end badge", async () => {
	const r = root(), a = await repo(r, "alpha");
	a.put("log.jsonl", [logged("f1", "a1", 5, { work: "review" }), logged("f2", "a2", 6, { start: undefined, end: undefined }), logged("f3", "a3", 7, { work: "approved" })].map((x) => JSON.stringify(x)).join("\n") + "\n");
	const v = await tower(a.dir), agent = (id) => v.dock.find((row) => row.id === `done ${id}`).agent;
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

test("a project's landed counts every hour of the last 7 days (zeros kept, ending today) from the publish records that reached main, and the totals", async () => {
	const r = root(), a = await repo(r, "alpha"), b = await repo(r, "beta");
	published(a, 1, "pushed", daysAgo(0, 9, 5));
	published(a, 2, "pushed", daysAgo(0, 9, 50)); // the same hour
	published(a, 3, "failed", daysAgo(3, 23, 59), { error: "denied" }); // on main whatever its push did
	published(a, 4, "merged", daysAgo(6, 0, 0)); // the first hour of the oldest day
	published(a, 5, "pushed", daysAgo(7, 12)); // one day too old
	published(a, 6, "submitted", daysAgo(3), { pr: { number: 7, url: "u", head: "x" } }); // a pull request still open: not on main
	published(a, 7, "already", daysAgo(4)); // no landing of its own
	published(a, 8, "pushed", new Date(NOW + 3 * 86_400_000).toISOString()); // future: outside the window
	published(a, 9, "pushed", daysAgo(8, 12)); // 8 days back
	const v = await tower(a.dir, b.dir), [alpha] = v.sections;
	expect(alpha.errors).toEqual([]);
	expect(alpha.landed.days.map((d) => d.date)).toEqual(Array.from({ length: 7 }, (_, i) => localDay(6 - i)));
	expect(alpha.landed.days.every((d) => d.hours.length === 24)).toBe(true);
	const hit = alpha.landed.days.flatMap((d) => d.hours.map((n, h) => [d.date, h, n])).filter(([, , n]) => n);
	expect(hit).toEqual([[localDay(6), 0, 1], [localDay(3), 23, 1], [localDay(0), 9, 2]]);
	expect(alpha.landed.total).toBe(4);
	expect(alpha.landed.today).toBe(2);
	// the Feed's charts show those counts: a row per day (today last), a cell per hour (a share of the busiest hour's
	// count, a tip naming day, hour and count), the totals; today's bars, one per hour, match the today row
	const { heat, today } = v.feed.charts[a.dir];
	const share = (day) => heat.cells[6 - day];
	expect([share(0)[9], share(3)[23], share(6)[0], share(0)[10], share(1)[9]]).toEqual([1, 0.5, 0.5, 0, 0]);
	expect(heat.cells.every((row) => row.length === 24)).toBe(true);
	const label = (n) => new Date(daysAgo(n)).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
	expect(heat.tips[6][9]).toBe(`${label(0)} (today), 09:00: 2 landed`);
	expect(heat.tips[3][23]).toBe(`${label(3)}, 23:00: 1 landed`);
	expect(heat.rows).toHaveLength(7);
	expect(heat.rows[6]).toBe("Today");
	expect(heat.cols).toEqual([{ at: 0, label: "00" }, { at: 6, label: "06" }, { at: 12, label: "12" }, { at: 18, label: "18" }]);
	expect(heat.summary).toBe("4 issues landed in the last 7 days");
	expect(today.series).toHaveLength(24);
	expect(today.series.map((s) => s.value)).toEqual(heat.cells[6].map((c) => c * 2)); // max 2: each cell's count back
	expect(today.series[9]).toEqual({ label: "09", value: 2, title: "09:00: 2 landed" });
	expect(today.summary).toBe("2 issues landed today");
	// a project with state but no publish records: the grid is 7 × 24 zeros
	b.put("checks.json", {});
	const empty = (await tower(a.dir, b.dir)).sections[1];
	expect(empty.landed.days).toHaveLength(7);
	expect(empty.landed.days.every((d) => d.hours.every((n) => n === 0))).toBe(true);
	expect(empty.landed.total).toBe(0);
});

test("a corrupt publish record shows as the project's unreadable-state error and the readable records still count", async () => {
	const r = root(), a = await repo(r, "alpha");
	published(a, 1, "pushed", daysAgo(2));
	published(a, 2, "pushed", daysAgo(2));
	a.put(`published/${"c".repeat(40)}.json`, "{ not json"); // torn
	published(a, 3, "pushed", "last tuesday"); // a landing with no usable time
	const v = await tower(a.dir), [alpha] = v.sections;
	expect(err(alpha)).toContain(`${"c".repeat(40)}.json`);
	expect(err(alpha)).toContain(`${"3".padStart(40, "0")}.json`);
	expect(alpha.errors).toHaveLength(2);
	expect(alpha.landed.days.find((d) => d.date === localDay(2)).hours[12]).toBe(2);
	expect(alpha.landed.total).toBe(2);
});

test("a session's evidence is offered only for a real directory in its worktree's own .evidence: not a file, an executable, a link out of it or a linked .evidence", async () => {
	const r = root();
	const a = await repo(r, "alpha"), out = join(r, "elsewhere");
	const ev = (id) => { const p = join(a.dir, ".worktrees", id, ".evidence"); mkdirSync(p, { recursive: true }); return p; };
	mkdirSync(join(out, "linked"), { recursive: true });
	mkdirSync(join(ev("dir"), "dir"));
	writeFileSync(join(ev("file"), "file"), "x");
	writeFileSync(join(ev("exe"), "exe"), "#!/bin/sh\n", { mode: 0o755 });
	symlinkSync(out, join(ev("out"), "out"));
	mkdirSync(join(ev("in"), "real"));
	symlinkSync(join(ev("in"), "real"), join(ev("in"), "in")); // inside .evidence: its real path is too
	mkdirSync(join(a.dir, ".worktrees/linked"));
	symlinkSync(out, join(a.dir, ".worktrees/linked/.evidence")); // the session made its .evidence a link: elsewhere/linked is a folder under it
	const ids = ["dir", "file", "exe", "out", "in", "linked", "none"];
	log(a, ids.map((id, i) => logged(`r${i}`, id, i + 1)));
	const v = await tower(a.dir);
	expect(Object.fromEntries(ids.map((id, i) => [id, v.targets[`done r${i}`].hasEvidence]))).toEqual({ dir: true, file: false, exe: false, out: false, in: true, linked: false, none: false });
});
// The selected row's issue history (detail.history), as "label: text" lines per kv part and "cell | cell" lines per
// table part (Attempts).
const spansText = (c) => (typeof c === "string" ? c : c.map((s) => s.t).join(""));
const history = (t) => Object.fromEntries(t.detail.history.map((h) => [h.title, h.rows ? h.rows.map((row) => row.map(spansText).join(" | ")) : h.facts.map(([k, v]) => `${k}: ${spansText(v)}`)]));
const log = (x, records) => x.put("log.jsonl", records.map((rec) => JSON.stringify(rec)).join("\n") + "\n");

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

test("the detail shows each criterion's result, the latest handoff and its evidence; what the log doesn't hold reads unknown", async () => {
	const r = root();
	const a = await repo(r, "alpha");
	const acc = (changed, total = 5) => ({ changed, closed: 0, total });
	log(a, [
		logged("g1", "a5", 200, { handoff: { reported: { commit: "1".repeat(40), acceptance: ["c1", "c2", "c3"], evidence: ["old run"], blocker: null }, acceptance: acc([]) }, omp: { cost: 1 } }),
		logged("e1", "a5", 150, { role: "evaluator", handoff: { reported: null, acceptance: acc(["c1", "c2", "c3"].map((id) => ({ id, from: "open", to: "closed" }))) } }),
		logged("e2", "a5", 100, { role: "evaluator", work: "rejected", handoff: { reported: null, acceptance: acc([{ id: "c3", from: "closed", to: "open" }]) } }),
		logged("g2", "a5", 50, { work: "review", handoff: { reported: { commit: "2".repeat(40), acceptance: ["c1", "c2", "c3", "c4"], evidence: [".evidence/a5/detail.png", "bun test test/tower.test.js"], blocker: null }, acceptance: acc([]) } }),
		logged("n1", "a6", 40, { handoff: { reported: null, commit: "c".repeat(40), acceptance: { changed: [], closed: 0, total: 0 } } }), // no reported handoff, no criteria
		logged("n2", "a7", 30, { handoff: null }), // logged with no handoff at all
	]);
	const v = await tower(a.dir);
	const h = history(v.targets["done g2"]);
	expect(h.Acceptance).toEqual(["c1: passed", "c2: passed", "c3: failed", "c4: not evaluated", "1 more: unknown"]);
	expect(h.Handoff).toEqual(["Commit: 22222222 (generator)", "Blocker: none", "Claims: c1 c2 c3 c4"]);
	expect(v.targets["done g2"].detail.history.find((x) => x.title === "Evidence links").facts).toEqual([
		["1.", [{ t: ".evidence/a5/detail.png", s: "path" }]], ["2.", [{ t: "bun test test/tower.test.js", s: "mono" }]],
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
	// with no run or issue limit configured, only what was spent: no limit row or "no … limit configured" text
	expect(v.sections.map((s) => Object.fromEntries(s.facts)["Run budget"])).toEqual([
		[{ t: "$1.00 completed, unknown (1 cost unknown) active of the $10.00 run limit; at most $9.00 left (incomplete: unknown costs not counted)", s: "muted" }],
		[{ t: "$2.00 completed, unknown (1 cost unknown) active", s: "muted" }],
	]);
	const budget = (row) => Object.fromEntries(v.targets[row].detail.facts.filter(([label]) => label.startsWith("Issue ")));
	expect(budget("run r-1")).toEqual({
		"Issue spend": [{ t: "$5.00 completed, unknown (1 cost unknown) active" }],
		"Issue limit": [{ t: "$5.00 issue limit; limit reached: it isn't launched again and asks you (blocked); a running session continues and can spend more", s: "warning" }],
	});
	expect(budget("run r-2")).toEqual({ "Issue spend": [{ t: "$6.00 completed, unknown (1 cost unknown) active" }] });
	expect(JSON.stringify([v.sections[1].facts, v.targets["run r-2"].detail])).not.toMatch(/limit configured/);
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
	let [sa, sb, sg] = (await tower(a.dir, b.dir, gone.dir)).sections;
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
	expect(projectRow(sb)).toBe("beta paused 0 0 not verified 0");
	// beta has no .roundhouse.json: Set up stays its card's primary while its loop runs
	expect(sb.buttons.map((b) => [b.label, b.variant])).toEqual([["Set up", "primary"], ["Resume", "default"], ["Stop", "danger"]]);
	expect(sb.controls.map((c) => c.act)).toEqual(["resume", "stop"]);
	expect(sb.controls[1].confirm.lead).toBe("No session is running.");
	expect(sb.controls[1].confirm.choices.map((x) => x.what)).toEqual(["It exits at once.", "It starts nothing new and exits."]);
	expect(sg.controls).toEqual([]);
	expect(projectRow(sg)).toBe("gone stopped 1 not verified 0");
	expect(sg.buttons.map((b) => [b.label, b.variant])).toEqual([["Start", "primary"]]);

	board(a, { draining: true });
	[sa] = (await tower(a.dir)).sections;
	expect(shape(sa)).toEqual([["stop", "Stop", null, ["Stop alpha's loop?", "stop-now Stop now --stop --now danger"]]]);

	b.put("loop.lock/owner.json", { pid: DEAD_PID, protocol: 2, slots: 1 }); // its loop exited
	const [kept] = (await tower("--keep", b.dir)).sections;
	expect([kept.name, projectRow(kept), kept.controls]).toEqual(["beta", "beta stopped 0 not verified 0", []]);
});

// wny7: Restart keeps a listed loop's slots and session, so it needs both and the pid it detaches; the head's all-actions
// each list the listed projects they apply to.
test("a listed running loop's controls add Restart, naming its pid, session and slots; Start all, Stop all and Restart all list the projects each applies to", async () => {
	const r = root(), now = NOW;
	const a = await repo(r, "alpha"), b = await repo(r, "beta"), c = await repo(r, "gamma"), d = await repo(r, "delta");
	const board = (x, over) => x.put("loop.lock/board.json", { draining: false, paused: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: {}, ...over });
	for (const x of [a, b, c, d]) writeFileSync(join(x.dir, ".roundhouse.json"), "{}");
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 2, session: "work" });
	board(a, {});
	a.put("runs/a1.json", { runId: "a1", id: "a1", role: "generator", title: "a1", state: "running", start: now });
	b.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 3, session: "beta" });
	board(b, { draining: true });
	// gamma stopped; delta's loop runs from before owner.json named its session: no Restart (it couldn't keep it)
	d.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1 });
	board(d, {});
	const v = await tower(a.dir, b.dir, c.dir, d.dir);
	const [sa, sb, sc, sd] = ["alpha", "beta", "gamma", "delta"].map((n) => v.sections.find((s) => s.name === n));
	expect(sa.controls.map((x) => x.act)).toEqual(["pause", "restart", "stop"]);
	expect(sa.controls[1]).toEqual({ act: "restart", label: "Restart", args: ["--stop", "--now"], restart: { pid: process.pid, session: "work", slots: 2 } });
	expect(sa.buttons.map((x) => [x.label, x.variant])).toEqual([["Pause", "default"], ["Restart", "default"], ["Stop", "danger"]]);
	expect(sb.controls.map((x) => x.act)).toEqual(["restart", "stop"]); // draining: Restart still detaches and starts it again
	expect([sc.controls, sd.controls.map((x) => x.act)]).toEqual([[], ["pause", "stop"]]);
	expect(v.keys.rows[sa.row.id].map((k) => k.key)).toEqual(["↵", "p", "s", "⇥"]); // Restart has no key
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

test("the bar's keys name only those that act on the selection: the loop keys for the loop they'd act on, then ⇥ for the views (the selection's actions come from the block's ACTIONS)", async () => {
	const r = root(), now = NOW;
	const a = await repo(r, "alpha"), b = await repo(r, "beta");
	const board = (x, over) => x.put("loop.lock/board.json", { draining: false, paused: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: {}, ...over });
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 3 });
	board(a, { idle: { slots: 1, reason: null } });
	a.put("runs/r1.json", { runId: "r1", id: "a1", role: "generator", title: "Tabbed", state: "running", start: now, tab: "42" });
	a.put("runs/r3.json", { runId: "r3", id: "a3", role: "generator", title: "Old", state: "blocked", reason: "claim intent left by a crashed loop", start: now });
	b.put("log.jsonl", JSON.stringify(logged("f1", "b1", 5)) + "\n"); // beta's loop is stopped
	const keys = (list) => list.map((k) => `${k.key} ${k.what}`);
	const loop = ["p pause / resume", "s stop"], tab = "⇥ views";
	let v = await tower(a.dir, b.dir);
	expect(keys(v.keys.none)).toEqual(["↑↓ select", ...loop, tab]);
	expect(keys(v.keys.rows["run r1"])).toEqual([...loop, tab]);
	expect(keys(v.keys.rows["run r3"])).toEqual([...loop, tab]);
	expect(keys(v.keys.rows["done f1"])).toEqual([tab]); // beta's finished session: beta has no loop, alpha's isn't its own
	expect(texts(v.sections[0]).find((t) => t.startsWith("idle"))).toBe("idle free"); // one free slot, no reason given
	expect(v.keys.rows[`idle ${a.dir}`]).toBeUndefined(); // a placeholder: nothing selects it
	expect(keys(v.keys.field)).toEqual(["⌘↵ reply", "Esc closes"]);

	// two running loops: nothing selected names no loop; a finished row names its own project's, a draining loop's only s (Stop now)
	b.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1 });
	board(b, { draining: true });
	v = await tower(a.dir, b.dir);
	expect(keys(v.keys.none)).toEqual(["↑↓ select", tab]);
	expect(keys(v.keys.rows["done f1"])).toEqual(["s stop", tab]);
	expect(keys(v.keys.rows["run r1"])).toEqual([...loop, tab]);
	board(a, { paused: true });
	expect(keys((await tower(a.dir)).keys.none)).toEqual(["↑↓ select", ...loop, tab]);
	b.put("loop.lock/owner.json", { pid: DEAD_PID, protocol: 2, slots: 1 }); // beta's loop exited, unkept
	expect(keys((await tower(b.dir)).keys.none)).toEqual(["↑↓ select", tab]);
	board(a, { draining: true });
	expect(keys((await tower(a.dir)).keys.rows["run r1"])).toEqual(["s stop", tab]);
	expect((await tower()).keys.none).toEqual([]); // nothing listed: nothing to select
});

test("rows' right-click menus offer the actions their keys can run there: Sessions, Needs you and Recent, each mapped to its key", async () => {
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
	const menu = (rows, id) => rows.find((x) => x.id === id).menu;
	let v = await tower(a.dir, b.dir);
	// every action names the key it runs on the row
	expect(v.menuKeys).toEqual({ "show-tab": "enter", "open-evidence": "e", "open-issue": "i", "pause-loop": "p", "resume-loop": "p", "stop-loop": "s", reply: "reply", "unblock-with-agent": "unblock", "plan-with-agent": "plan" });
	expect(menu(v.rows, "run r1")).toEqual(["show-tab", "open-evidence", "open-issue", "pause-loop", "stop-loop"]);
	// what can't run is left out: a blocked run has no tab or evidence folder
	expect(menu(v.rows, "run r3")).toEqual(["open-issue", "pause-loop", "stop-loop"]);
	expect(menu(v.dock, "done f1")).toEqual(["open-evidence", "open-issue"]);
	// Needs you: reply for a question or an agent waiting for input, unblock-with-agent for a question, show-tab with a tab, open-issue for any issue
	expect(menu(v.needs, `ask ${b.dir}#q1`)).toEqual(["reply", "unblock-with-agent", "open-issue"]);
	// a tracker ticket's mirror: plan-with-agent in unblock-with-agent's place; q1 alone counts toward Walk me through
	expect(menu(v.needs, `ask ${b.dir}#m1`)).toEqual(["reply", "plan-with-agent", "open-issue"]);
	expect([v.targets[`ask ${b.dir}#m1`].plan, v.targets[`ask ${b.dir}#m1`].unblock, v.targets[`ask ${b.dir}#q1`].unblock]).toEqual(["PROJ-1", undefined, 1]);
	expect(menu(v.needs, "run r2")).toEqual(["show-tab", "open-issue"]); // an alert: nothing to reply to
	expect(menu(v.needs, "run r3")).toEqual(["open-issue"]); // blocked: no tab, nothing to reply to
	// open-issue runs `kata ui <id>` in the issue's repo: its target names both
	expect([v.targets["run r3"].dir, v.targets["run r3"].id, v.targets[`ask ${b.dir}#q1`].dir, v.targets[`ask ${b.dir}#q1`].id]).toEqual([a.dir, "a3", b.dir, "q1"]);
	v = await tower(a.dir, b.dir, "--agents", JSON.stringify({ 43: "waiting_input" }));
	expect(menu(v.needs, "run r2")).toEqual(["show-tab", "open-issue"]); // waiting, but its omp reports no ask: unknown
	board(a, {});
	a.put("runs/r2.state.json", { state: "waiting_input", since: new Date(now).toISOString(), activity: new Date(now).toISOString(), ask: { id: "call-9", since: new Date(now).toISOString() } });
	v = await tower(a.dir, b.dir, "--agents", JSON.stringify({ 43: "waiting_input" }));
	expect(menu(v.needs, "run r2")).toEqual(["reply", "show-tab", "open-issue"]);
	board(a, { alerts: { r2: "approval" } });

	// a paused loop resumes; a draining one offers neither p nor s; with no loop running, neither runs
	board(a, { paused: true });
	expect(menu((await tower(a.dir)).rows, "run r1").slice(3)).toEqual(["resume-loop", "stop-loop"]);
	board(a, { draining: true });
	expect(menu((await tower(a.dir)).rows, "run r1")).toEqual(["show-tab", "open-evidence", "open-issue"]);
	a.put("loop.lock/owner.json", { pid: DEAD_PID, protocol: 2, slots: 3 }); // alpha's loop exited
	expect(menu((await tower(a.dir)).rows, "run r1")).toEqual(["show-tab", "open-evidence", "open-issue"]);
	// disabled rows (an idle slot) have no menu
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 4 });
	board(a, { idle: { slots: 1, reason: null } });
	expect((await tower(a.dir)).rows.find((x) => x.id === `idle ${a.dir} 1`).menu).toBeUndefined();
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
	expect([projectRow(by.fresh), by.fresh.listed, by.fresh.setup, acts(by.fresh)]).toEqual(["fresh not set up 0", true, { check: "scripts/check", project: "fresh", bound: false }, ["Set up (primary)"]]);
	expect(unpad(by.fresh.row.cells[1])).toEqual({ dot: "warning", text: "not set up" });
	expect([projectRow(by.ready), by.ready.setup, acts(by.ready), by.ready.rows, by.ready.facts]).toEqual(["ready stopped 0", null, ["Start (primary)"], [], []]);
	expect(unpadRow(by.ready.row)).toEqual({ id: `project ${ready.dir}`, cells: ["ready", { dot: "muted", text: "stopped" }, "", "", "", "0", ""] });
	expect([projectRow(by.ran), acts(by.ran)]).toEqual(["ran stopped 0 not verified 0", ["Start (primary)"]]);
	expect([by.gone.listed, projectRow(by.gone), acts(by.gone)]).toEqual([true, "gone error 0", []]);
	expect(err(by.gone)).toContain(`${gone} isn't a git checkout`);
	expect([projectRow(by.loose), by.loose.listed, acts(by.loose)]).toEqual(["loose running 0 0 not verified 0", false, ["Pause", "Add", "Stop"]]); // Stop, the danger button, last
	// one row per project, each selectable
	for (const s of v.sections) expect(v.ids[s.row.id]).toBe(true);
	expect(by.loose.setup).toBe(null); // a loop it didn't list runs as it is
	expect((await current.getStore().w.main(towerMain, ["tower", loose.dir], { alive })).code).toBe(2);
	// a .kata.toml binding a project: Set up shows its name, bound (read-only in the block)
	writeFileSync(join(fresh.dir, ".kata.toml"), '[project]\nname = "shared"\n');
	const bound = (await tower("--project", fresh.dir)).sections[0].setup;
	expect(bound).toEqual({ check: "scripts/check", project: "shared", bound: true });
});

test("sections list the projects in --project's order, whatever their names, and a lost one in its place; unlisted kept repos follow by name", async () => {
	const r = root();
	const a = await repo(r, "a"), b = await repo(r, "b"), c = await repo(r, "c"), z = await repo(r, "z"), k = await repo(r, "k");
	for (const p of [a, b, c]) p.put("checks.json", {}); // ran once: a clean read the snapshot keeps
	z.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1 });
	k.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1 });
	const gone = join(r, "gone"), data = { TERN_PLUGIN_DATA: join(r, "plugin-data") };
	expect((await towerIn(data, c.dir, gone, a.dir, b.dir, "--keep", z.dir, "--keep", k.dir)).sections.map((s) => s.name)).toEqual(["c", "gone", "a", "b", "k", "z"]);
	expect((await tower(b.dir, a.dir, c.dir)).sections.map((s) => s.name)).toEqual(["b", "a", "c"]);
	// the outage answer, drawn from the snapshot, keeps the order too
	const o = await towerRaw(["--outage", "refresh failed", c.dir, gone, a.dir, b.dir], data);
	expect(JSON.parse(o.out).sections.map((s) => s.name)).toEqual(["c", "gone", "a", "b", "k", "z"]); // the snapshot's unlisted ones, by name, after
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
	const check = (s) => s.row.cells[6];
	expect(cell(check(by.slow))).toBe("6m00s · wait 30s · slower");
	expect(check(by.slow).find((x) => x.t.includes("slower")).s).toBe("warning");
	expect(facts(by.slow)).toContain("Check time: 6m00s median of 20 runs, 30s wait  slower than the 20 before (4m00s)");
	expect(cell(check(by.steady))).toBe("4m10s · wait 30s");
	expect(facts(by.steady)).toContain("Check time: 4m10s median of 20 runs, 30s wait");
	expect(cell(check(by.none))).toBe("");
	expect(facts(by.none)).not.toContain("Check time");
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
	expect([projectRow(by.up), acts(by.up), err(by.up), "pane" in by.up]).toEqual(["up running 0 0 not verified 0", ["Pause", "Stop"], "", false]);
	expect([projectRow(by.down), acts(by.down), "pane" in by.down]).toEqual(["down failed 0 not verified 0", ["Retry"], false]);
	expect(by.down.buttons[0]).toMatchObject({ act: "retry-start", variant: "primary" });
	expect(unpad(by.down.row.cells[1])).toEqual({ dot: "error", text: "failed" });
	expect(err(by.down)).toBe("The loop exited at startup: Model bad/x (generator) failed its startup probe: not found\nsecond line");
	expect(facts(by.down)).toStartWith("Start failed: 3m ago · ");
	expect(v.notices.filter((n) => n.key.startsWith("start ")).map((n) => [n.level, n.text, n.sub])).toEqual([["error", "down: the loop failed to start", "Model bad/x (generator) failed its startup probe: not found"]]);
	// while a loop runs, an error a failed second start left (the lock was held) isn't shown
	up.put("start-error.json", { at: 2, error: "Another loop is running (pid 1)." });
	expect(err((await tower("--project", up.dir)).sections[0])).toBe("");
	// a project the plugin keeps running (--wanted) whose loop isn't up is starting: no Start, Cancel start
	// instead, and the last failure is stale (a new one would have stopped it); a running one shows as running
	const w = Object.fromEntries((await tower("--project", up.dir, "--project", down.dir, "--wanted", up.dir, "--wanted", down.dir)).sections.map((s) => [s.name, s]));
	expect([projectRow(w.down), acts(w.down), err(w.down)]).toEqual(["down starting 0 not verified 0", ["Cancel start"], ""]);
	expect([projectRow(w.up), acts(w.up)]).toEqual(["up running 0 0 not verified 0", ["Pause", "Stop"]]);
});

test("a running loop's card names its slots, lock holder (or free), infra failures in a row and sessions done this run", async () => {
	const r = root(), x = await repo(r, "x");
	x.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1 });
	const board = (over) => x.put("loop.lock/board.json", { draining: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: {}, ...over });
	board({ lock: { holder: "g1-run" }, infra: 2, done: 3 });
	expect(facts((await tower(x.dir)).sections[0])).toBe("Slots: 0/1 busy · Main: main not verified · Lock: g1-run · Infra failures: 2 · Done this run: 3");
	board({ lock: { holder: null } });
	expect(facts((await tower(x.dir)).sections[0])).toBe("Slots: 0/1 busy · Main: main not verified · Lock: free · Infra failures: 0 · Done this run: 0");
});

// y2vh, 1p2x: after `roundhouse --slots N` lowered a loop's count, it runs more sessions than slots until they end.
test("a loop over its slot count shows it honestly, shrinking, with no negative idle row; a running, undrained loop's card has its live preview", async () => {
	const r = root(), x = await repo(r, "x"), now = NOW;
	x.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 4 });
	const board = (over) => x.put("loop.lock/board.json", { draining: false, paused: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: {}, ...over });
	board({ idle: { slots: -2, reason: null } }); // a board an older loop wrote while over its count
	for (let n = 1; n <= 6; n++) x.put(`runs/r${n}.json`, { runId: `r${n}`, id: `x${n}`, role: "generator", title: `T${n}`, state: "running", start: now });
	let [s] = (await tower(x.dir)).sections;
	expect(facts(s)).toStartWith("Slots: 6/4 busy  shrinking · ");
	expect(s.facts[0][1]).toEqual([{ t: "6/4 busy", s: "mono" }, { t: "  shrinking", s: "muted" }]);
	expect(unpad(s.row.cells[2])).toBe("6"); // the Sessions column counts them; the slots show on its card
	expect(texts(s).filter((t) => /idle/.test(t))).toEqual([]);
	expect(s.live).toEqual({ slots: 4, paused: false, key: "4 false r1 r2 r3 r4 r5 r6" });

	// at or under its count: no note; paused: the key says so; draining or stopped: no preview
	x.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 6 });
	board({ paused: true });
	[s] = (await tower(x.dir)).sections;
	expect([facts(s).split(" · ")[0], cell(s.row.cells[2])]).toEqual(["Slots: 6/6 busy", "6"]);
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
			{ role: "generator", id: "a2", title: "Config loader", priority: 1, held: { with: "a1", why: "both change src/config.js" } },
			{ role: "evaluator", id: "a3", title: "Review the cache", priority: 2, held: null },
			{ role: "generator", id: "a4", title: "Docs", priority: 3, held: null },
		],
		notReady: [{ id: "a5", title: "Later work", priority: 1, why: "blocked by a2" }, { id: "a6", title: "New idea", priority: null, why: "waits for intake" }],
	});
	board(b, { ready: [{ role: "generator", id: "b1", title: "Beta thing", priority: 0, held: null }], notReady: [] });
	off.put("loop.lock/board.json", { queue: { ready: [{ role: "generator", id: "o1", title: "Off", priority: 0, held: null }], notReady: [] } }); // no loop: never shown
	const v = await tower(a.dir, b.dir, off.dir);
	expect(v.sections.map((s) => [s.name, cell(s.row.cells[3])])).toEqual([["alpha", "3"], ["beta", "1"], ["off", ""]]);
	expect(v.sections.map((s) => s.card.queue)).toEqual([3, 1, null]);
	// no loop running anywhere: nothing queued, and the empty line says why
	for (const x of [a, b]) x.put("loop.lock/owner.json", { pid: DEAD_PID, protocol: 2, slots: 2 });
	const stopped = await tower(a.dir, b.dir);
	expect(stopped.sections.map((s) => cell(s.row.cells[3]))).toEqual(["", ""]);
});

// b3aa: a loop runs the code it started with (owner.json hash); the tower tells it from the code it runs from itself.
test("a running loop on other code than the tower's install shows an Update fact and one notice; on the same code, or stopped, none", async () => {
	const r = root(), x = await repo(r, "x");
	const installed = toolHash(join(import.meta.dir, ".."));
	const update = (v) => [v.sections[0].facts.find(([k]) => k === "Update")?.[1].map((s) => s.t).join("") ?? null, v.notices.filter((n) => n.key.startsWith("update ")).map((n) => `${n.text} · ${n.sub}`)];
	x.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 3, hash: "older" });
	expect(update(await tower(x.dir))).toEqual(["installed; Stop, then Start, runs it", ["x: an update is installed · Stop, then Start, runs it"]]);
	expect(cell((await tower(x.dir)).sections[0].row.cells[1])).toBe("running"); // no Restart (no session): not "update ready"
	x.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 3, hash: installed });
	expect(update(await tower(x.dir))).toEqual([null, []]);
	x.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 3 }); // a loop from before owner.json named its code
	expect(update(await tower(x.dir))).toEqual([null, []]);
	x.put("loop.lock/owner.json", { pid: DEAD_PID, protocol: 2, slots: 3, hash: "older" }); // never alive: stopped
	expect(update(await tower(x.dir))).toEqual([null, []]);
	// with the session it runs in (a loop Restart can start again), the fact and notice say Restart, and the head's
	// update notice counts it and restarts only it
	const y = await repo(r, "y");
	x.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 3, session: "S", hash: "older" });
	y.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1, session: "S", hash: installed });
	const both = await tower(x.dir, y.dir);
	const state = (v, s) => cell(v.sections.find((t) => t.name === s).row.cells[1]);
	expect([state(both, "x"), state(both, "y")]).toEqual(["update ready", "running"]); // the Overview's State: x's loop runs older code and Restart is available
	expect(both.sections[0].update).toBe(true);
	expect(update(both)).toEqual(["installed; Restart runs it", ["x: an update is installed · Restart runs it"]]);
	expect(both.all.update).toEqual({ act: "restart", text: "Update ready: restart 1 loop", sub: "x", label: "Restart", dirs: [x.dir] });
	expect(both.all.restart.dirs).toEqual([x.dir, y.dir]);
	y.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1, session: "S", hash: "older" });
	expect((await tower(x.dir, y.dir)).all.update).toMatchObject({ text: "Update ready: restart 2 loops", sub: "x, y", dirs: [x.dir, y.dir] });
	for (const z of [x, y]) z.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1, session: "S", hash: installed });
	expect((await tower(x.dir, y.dir)).all.update).toBe(null);
});

// A headless loop's feed.jsonl: its latest entries newest first (a torn line skipped), each issue by the title its
// repo's read gives (a session's, what waits on you), else its id; its alerts as error notices naming the project,
// ahead of the others, the issue's title below one whose text doesn't say it; a blocked run's row carries its reason and steps.
test("the feed lists the loop's entries newest first; an alert in it is an error notice; a blocked run's target has the steps to clear it", async () => {
	const r = root(), now = NOW;
	const a = await repo(r, "alpha");
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1 });
	a.put("loop.lock/board.json", { waitingOnYou: [{ id: "a9", title: "Name it", why: "which name?" }] });
	const at = (ago) => new Date(now - ago * 60_000).toISOString();
	a.put("feed.jsonl", [
		{ time: at(30), level: "info", issue: "a1", text: "launched generator a1" },
		{ time: at(20), level: "alert", issue: "a1", text: "a1 (First) hasn't changed for 20 min: it looks stuck." },
		{ time: at(10), level: "alert", issue: "a3", text: "a3's tab is gone" },
		{ time: at(8), level: "info", issue: "a9", text: "a9 waits on you" },
	].map((e) => JSON.stringify(e)).join("\n") + "\n{torn\n" + JSON.stringify({ time: at(5), level: "warn", issue: null, text: "Draining:\n  no new sessions" }) + "\n");
	a.put("runs/r3.json", { runId: "r3", id: "a3", role: "evaluator", title: "Third", state: "blocked", reason: "tab vanished", session: "s3", token: "tok3", start: now });

	const v = await tower(a.dir);
	expect(v.sections[0].feed).toBeUndefined(); // no project section holds a feed
	// each entry a timeline line: the local clock time, the kind's words, the issue and the title a read gives; the text
	// on one line, its further lines as the detail
	const clock = (ago) => { const d = new Date(now - ago * 60_000); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
	const rows = v.feed.rows[a.dir];
	expect(rows.map((r) => [r.line.title.map((s) => s.t).join(""), r.line.target, r.line.detail ?? null])).toEqual([
		[`${clock(5)}  Warning`, "Draining:", "no new sessions"],
		[`${clock(8)}  a9  Name it`, "a9 waits on you", null],
		[`${clock(10)}  Error  a3  Third`, "a3's tab is gone", null],
		[`${clock(20)}  Error  a1`, "a1 (First) hasn't changed for 20 min: it looks stuck.", null], // a1: no read names its title
		[`${clock(30)}  a1`, "launched generator a1", null],
	]);
	// time muted; warn and alert lines in their tone and in Warn+, an alert's line an error
	expect(rows.every((r) => r.line.title[0].s === "muted")).toBe(true);
	expect(rows.map((r) => [r.line.icon, r.line.title[1].s, r.line.status, r.warn])).toEqual([
		["warn", "warning", "done", true], ["info", "code", "done", false], ["warn", "error", "error", true], ["warn", "error", "error", true], ["info", "code", "done", false]]);
	expect(rows.map((r) => r.find)).toEqual(["draining:\n  no new sessions", "a9 name it a9 waits on you", "a3 third a3's tab is gone", "a1 a1 (first) hasn't changed for 20 min: it looks stuck.", "a1 launched generator a1"]);
	expect(v.notices.map((n) => [n.level, n.text, n.sub])).toEqual([
		["error", "alpha: a3's tab is gone", "Third"],
		["error", "alpha: a1 (First) hasn't changed for 20 min: it looks stuck.", ""],
		["info", "alpha: Name it needs you", "a9 · which name?"],
	]);
	const t = v.targets["run r3"];
	expect(t.reason).toBe("tab vanished");
	expect(t.clear.lead).toBe("Nothing is released or deleted for you. To clear it, in order:");
	expect(t.clear.steps).toHaveLength(5);
	const code = (step) => step.filter((p) => p.s === "code").map((p) => p.t);
	expect(t.clear.steps.map(code)).toEqual([["roundhouse --stop --now"], ["ps"], ["kata show a3"],
		["kata meta set a3 work.status <status> --if-value reviewing", "kata --as evaluator unassign a3 --expect-owner evaluator"], [`rm '${join(a.dir, ".git/roundhouse/runs/r3.json")}'`]]);
	expect(t.clear.steps[2][1]).toContain("work.run is tok3");
});

// The Feed's timeline: what the loop writes for each kind of event gives its line's icon, tone and status; each entry
// sits under its local day's rule; Warn+ and Landed are flags on the rows.
test("feed entries read as a timeline: landed, check passed or failed, approval asked, claimed, loop restarted and error each an icon and tone, under Today, Yesterday or a date", () => {
	const now = new Date(2026, 10, 30, 15).getTime(), iso = (h) => new Date(now - h * 3600_000).toISOString(); // a Monday, 15:00 local
	const v = towerView([{ dir: "/r/a", name: "a", listed: true, last: null, error: null, waiting: [], feed: [
		{ time: iso(0.5), level: "info", issue: "a1", text: "14:30  a1 landed at 0ec731b3: checked none (no open issue is tied to it) · updated none" },
		{ time: iso(1), level: "ok", issue: null, text: "14:00  ✓ main passes the check at 0ec731b3" },
		{ time: iso(2), level: "alert", issue: null, text: "main fails the check at 1dbe6a96: q9 is the only work admitted." },
		{ time: iso(3), level: "alert", issue: "a2", text: "a2 (Second) wants approval for a tool in its tab." },
		{ time: iso(20), level: "ok", issue: "a1", text: "19:00  ▶ generator a1  First thing" },
		{ time: iso(40), level: "info", issue: null, text: "roundhouse loop  4 slots · tabs in Tern session X" },
		{ time: iso(60), level: "error", issue: null, text: "checking main: boom" },
		{ time: "not a time", level: "info", issue: null, text: "undated" },
	], status: { running: true, slots: 1, main: { status: "ok" }, active: [{ runId: "r1", id: "a1", role: "generator", title: "First thing", state: "running", start: now - 60_000 }], pending: [], recent: [] } }], now);
	const rows = v.feed.rows["/r/a"];
	expect(rows.map((r) => [r.day, r.line.icon, r.line.title.slice(1).map((s) => [s.t.trim(), s.s]), r.line.target, r.line.status, r.warn, r.landed])).toEqual([
		["Today", "merge", [["Landed", "success"], ["a1", "code"], ["First thing", "strong"]], "a1 landed at 0ec731b3: checked none (no open issue is tied to it) · updated none", "done", false, true],
		["Today", "check", [["Check passed", "success"]], "main passes the check at 0ec731b3", "done", false, false],
		["Today", "x-circle", [["Check failed", "error"]], "main fails the check at 1dbe6a96: q9 is the only work admitted.", "error", true, false],
		["Today", "shield-alert", [["Approval asked", "warning"], ["a2", "code"]], "a2 (Second) wants approval for a tool in its tab.", "done", true, false],
		["Yesterday", "play", [["Claimed", "info"], ["a1", "code"], ["First thing", "strong"]], "generator a1 First thing", "done", false, false],
		["Sat, Nov 28", "repeat", [["Loop restarted", "muted"]], "roundhouse loop 4 slots · tabs in Tern session X", "done", false, false],
		["Sat, Nov 28", "warn", [["Error", "error"]], "checking main: boom", "error", true, false],
		["Undated", "info", [], "undated", "done", false, false],
	]);
	expect(rows.slice(0, 7).map((r) => r.line.title[0])).toEqual(["14:30", "14:00", "13:00", "12:00", "19:00", "23:00", "03:00"].map((t) => ({ t, s: "muted" })));
	expect(rows[7].line.title).toEqual([]); // no time to show
	expect(v.feed.size).toBe(50);
	expect(v.feed.charts["/r/a"]).toBeNull(); // a status from before landings: no charts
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
	expect(v.scopes).toEqual([{ id: "all", label: "All projects" }, { id: a.dir, label: "alpha" }, { id: b.dir, label: "beta" }, { id: c.dir, label: "gamma" }]);
	expect(Object.keys(v.views)).toEqual(["all", a.dir, b.dir, c.dir]);
	expect(v.views.all).toEqual([{ id: "projects", label: "Projects", count: 3 }, { id: "needs", label: "Needs you", count: 2, empty: "Nothing needs you" }]);
	// across projects: the title, the stats and the Overview's Needs you still count both loops' rows
	expect(v.title).toBe("Roundhouse · 2/4 busy · 2 need you");
	expect(v.rows.map((row) => row.id)).toEqual(["run r1", "run r2"]);
	expect(v.needs.map((row) => row.id)).toEqual(["run r1", "run r2"]);
	expect(v.dock.length).toBe(3);
	expect(v.feed.rows[a.dir].length + v.feed.rows[b.dir].length).toBe(4);
	const want = { [a.dir]: { sessions: 1, needs: 1, issues: 0, board: 0, feed: 2 }, [b.dir]: { sessions: 1, needs: 1, issues: 0, board: 0, feed: 2 }, [c.dir]: { sessions: 0, needs: 0, issues: 0, board: 0, feed: 0 } };
	for (const s of v.sections) {
		const dir = s.dir, own = v.scoped[dir], tabs = Object.fromEntries(v.views[dir].map((x) => [x.id, x.count]));
		expect(v.views[dir].map((x) => x.id), s.name).toEqual(["sessions", "needs", "issues", "board", "feed"]);
		// every list says whose it is, and its tab counts what it draws
		const recent = v.recent.pages[dir].flat(), feed = v.feed.rows[dir];
		for (const [name, rows] of [["rows", own.rows], ["needs", own.needs], ["recent", recent], ["feed", feed]]) expect(rows.every((row) => row.dir === dir), `${s.name} ${name}`).toBe(true);
		expect(tabs, s.name).toEqual({ sessions: own.rows.filter((row) => !row.disabled && v.targets[row.id]).length, needs: own.needs.filter((row) => !row.disabled).length, issues: own.issues.rows.filter((row) => !row.closed).length, board: own.issues.board.filter((c) => c.id !== "done").flatMap((c) => c.cards).length, feed: feed.length });
		expect(tabs, s.name).toEqual(want[dir]);
		// the Overview row says the same: Sessions, Needs you
		const [sessions, needs] = [2, 5].map((i) => cell(s.row.cells[i]));
		expect([Number(sessions || 0), Number(needs)], s.name).toEqual([tabs.sessions, tabs.needs]);
	}
	expect(v.views[b.dir][4]).toMatchObject({ count: 2, empty: "No loop events yet" });
	expect([a.dir, b.dir, c.dir].map((dir) => v.recent.pages[dir].flat().length)).toEqual([1, 2, 0]); // the Recent section under Sessions, not a tab
	expect(v.recent.empty).toBe("No finished sessions yet");
	// the Sessions and Needs you rows of each project
	expect(v.scoped[a.dir].rows.map((row) => row.id)).toEqual(["run r1"]);
	expect(v.scoped[b.dir].rows.map((row) => row.id)).toEqual(["run r2"]);
	expect(v.scoped[a.dir].needs.map((row) => row.id)).toEqual(["run r1"]);
	expect(v.scoped[b.dir].needs.map((row) => row.id)).toEqual(["run r2"]);
	// Recent's pages and the Feed's rows per project; each issue by the title its project's reads give it, its id before
	const line = (row) => `${row.line.title.slice(1).map((s) => s.t.trim()).join(" ")} | ${row.line.target}`;
	expect(v.feed.size).toBe(50);
	expect(v.feed.rows[a.dir].map(line)).toEqual(["a2 Title a2 | alpha second", "a1 Alpha work | alpha first"]);
	expect(v.feed.rows[b.dir].map(line)).toEqual(["b2 Title b2 | beta second", "b1 Beta work | beta first"]);
	expect(v.feed.rows[c.dir]).toEqual([]);
	expect(v.recent.pages[a.dir].flat().map((row) => cell(row.cells[1]))).toEqual(["a2"]);
	expect(v.recent.pages[b.dir].flat().map((row) => cell(row.cells[1]))).toEqual(["b2", "b3"]);
	expect(v.recent.pages[c.dir]).toEqual([[]]);
	expect(Object.keys(v.recent.pages)).toEqual([a.dir, b.dir, c.dir]); // by project only: the Overview has no Recent or Feed
	expect(Object.keys(v.feed.rows)).toEqual([a.dir, b.dir, c.dir]);

	// 120 of alpha's entries: all of them under alpha (the block shows them 50 more at a time), beta's unchanged
	a.put("feed.jsonl", feed(...Array.from({ length: 120 }, (_, i) => [200 - i, "a1", `entry ${i}`])));
	const w = await tower(a.dir, b.dir, c.dir);
	expect(w.views[a.dir][4].count).toBe(120);
	expect(w.views[b.dir][4].count).toBe(2);
	expect(w.feed.rows[a.dir]).toHaveLength(120);
	expect(w.feed.rows[b.dir]).toHaveLength(2);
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
	expect(Object.fromEntries(v.scopes.map((f) => [f.id, f.label]))).toEqual({ all: "All projects", [work.dir]: homePath(work.dir), [side.dir]: "side/app", [far.dir]: homePath(far.dir), [solo.dir]: "solo" });
	expect(new Set(v.scopes.map((f) => f.label)).size).toBe(5);
	expect(grouped(v, v.rows).map((t) => t.split(":")[0]).toSorted()).toEqual([homePath(work.dir), "side/app"].toSorted());
	// without the third app, the parent folder alone tells them apart
	const w = await tower(work.dir, side.dir);
	expect(w.scopes.map((f) => f.label).toSorted()).toEqual(["All projects", "side/app", "work/app"]);
});

// Recent keeps up to 100 finished sessions, newest first, 20 a page.
test("with 60 finished sessions Recent holds all 60 in three pages of 20; past 100 it keeps the newest 100", async () => {
	const r = root(), now = NOW;
	const a = await repo(r, "alpha");
	const log = (n) => a.put("log.jsonl", Array.from({ length: n }, (_, i) => JSON.stringify({ runId: `r${i}`, id: `i${i}`, role: "generator", title: `T${i}`, start: now - (n - i + 1) * 60_000, end: new Date(now - (n - i) * 60_000).toISOString(), exit: 0, status: "open" })).join("\n") + "\n");
	log(60);
	const v = await tower(a.dir);
	expect(v.recent.pages[a.dir].flat().length).toBe(60);
	expect([v.recent.size, v.recent.pages[a.dir].map((p) => p.length)]).toEqual([20, [20, 20, 20]]);
	expect(v.recent.pages[a.dir].flat().map((row) => cell(row.cells[1]))).toEqual(Array.from({ length: 60 }, (_, i) => `i${59 - i}`)); // every one, newest first
	expect(v.recent.pages[a.dir].flat().every((row) => v.ids[row.id] && v.targets[row.id])).toBe(true);
	log(130);
	const w = await tower(a.dir);
	expect([w.recent.pages[a.dir].flat().length, w.recent.pages[a.dir].length, cell(w.recent.pages[a.dir][0][0].cells[1]), cell(w.recent.pages[a.dir][4][19].cells[1])]).toEqual([100, 5, "i129", "i30"]);
});

// A session's activity is its issue's newest feed entry since it started: the feed is sparse, so it's the
// last recorded event with its age, never a current step; none is unknown, never stuck.
test("an active row shows its issue's last recorded event and its age; one with none says no recorded activity and isn't stuck", async () => {
	const r = root(), now = NOW;
	const a = await repo(r, "alpha");
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 2 });
	a.put("loop.lock/board.json", { draining: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: {} });
	const at = (ago) => new Date(now - ago * 60_000).toISOString();
	a.put("runs/r1.json", { runId: "r1", id: "a1", role: "generator", title: "First", state: "running", start: now - 10 * 60_000 });
	a.put("runs/r2.json", { runId: "r2", id: "a2", role: "evaluator", title: "Second", state: "running", start: now - 3 * 60_000 });
	a.put("feed.jsonl", [
		{ time: at(9), level: "info", issue: "a1", text: "14:01  ▶ generator  a1  First" },
		{ time: at(8), level: "info", issue: "a2", text: "14:02  a2: an earlier session's entry, before this one started" },
		{ time: at(4), level: "info", issue: "a1", text: "14:06  a1: handoff written" },
		{ time: at(7), level: "info", issue: "a1", text: "delayed older event" },
		{ time: "invalid", level: "info", issue: "a1", text: "undated event" },
		{ time: at(1), level: "info", issue: null, text: "14:09  Nothing is ready." },
	].map((e) => JSON.stringify(e)).join("\n") + "\n");
	const v = await tower(a.dir);
	expect(texts(v.sections[0])).toEqual([
		"running generator a1 First 4m ago · a1: handoff written 10m ?",
		"running evaluator a2 Second no recorded activity 3m ?",
	]);
	expect(v.notices).toEqual([]);
	expect(v.stats[1]).toMatchObject({ label: "Needs you", value: "0" });
});

// What a session's omp reports (omp/one-shot.js's state file) is current, so it shows instead of the feed's last
// event; a run without a readable report (an older loop's, or a torn file) falls back to the feed.
test("an active row shows its session's reported state; one without a readable report shows its feed event", async () => {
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
	run(1, "Tool", { state: "working", since: at(9), activity: at(4), tool: { name: "bash", command: "bun test\nmore", since: at(4) } });
	run(2, "Approval", { state: "waiting_approval", since: at(1), activity: at(1), tool: { name: "bash", command: "rm x", since: at(1) } });
	run(3, "Idle", { state: "idle", since: at(0), activity: at(0), tool: null });
	run(4, "Asking", { state: "waiting_input", since: at(2), activity: at(2), tool: { name: "ask", since: at(2) } });
	run(5, "Unreported");
	run(6, "Torn", "{ not json");
	a.put("feed.jsonl", JSON.stringify({ time: at(3), level: "info", issue: "a5", text: "14:06  a5: handoff written" }) + "\n");
	expect(texts((await tower(a.dir)).sections[0])).toEqual([
		"running generator a1 Tool running bun test · 4 min 19m ?",
		"running generator a2 Approval waiting for approval 18m ?",
		"running generator a3 Idle idle 17m ?",
		"running generator a4 Asking waiting for an answer 16m ?",
		"running generator a5 Unreported 3m ago · a5: handoff written 15m ?",
		"running generator a6 Torn no recorded activity 14m ?",
	]);
});

test("an outage before any successful read is unavailable, not fresh or stuck", async () => {
	const r = root(), a = await repo(r, "alpha");
	const p = await towerRaw(["--outage", "refresh failed", "--project", a.dir], { TERN_PLUGIN_DATA: join(r, "plugin-data") });
	expect(p.code).toBe(0);
	const v = JSON.parse(p.out);
	expect(v.head).toMatchObject({ stale: true, error: "refresh failed" });
	expect(v.head.updated).toContain("unavailable");
	expect(err(v.sections[0])).toBe("refresh failed");
	expect(v.sections[0].rows).toEqual([]);
	expect(v.notices).toEqual([]);
});

// --watch, in this process: stdin a stream, fs.watch a fake whose callbacks the test fires (a burst of them is one answer).
test("--watch answers at once, again on a change in a read repo's state and on each stdin line with its at, watching what it read; stdin's end ends it", async () => {
	const r = root();
	const a = await repo(r, "alpha"), b = await repo(r, "beta");
	a.put("feed.jsonl", "");
	const stdin = new PassThrough(), lines = [], watched = new Map();
	let wake = () => {};
	// resolves once n answers are out and what follows the nth (its watches) has run
	const answers = (n) => new Promise((res) => { wake = () => lines.length >= n && setImmediate(res); wake(); });
	const watch = (p, { recursive }, cb) => { watched.set(p, { recursive, cb }); return { close: () => watched.delete(p), on: () => {} }; };
	const done = current.getStore().w.main(towerMain, ["tower", "--watch", "--project", a.dir], {
		env: { ROUNDHOUSE_DEADLINE_SCALE: "10", ROUNDHOUSE_NOW: String(NOW) }, alive, stdin, watch, stdout: (t) => { lines.push(JSON.parse(t)); wake(); },
	});
	await answers(1);
	expect(lines[0].at).toBe(0);
	expect(lines[0].sections.map((s) => s.name)).toEqual(["alpha"]);
	expect([...watched].map(([p, w]) => [p, w.recursive])).toEqual([[join(a.dir, ".git/roundhouse"), true]]);
	a.put("feed.jsonl", `${JSON.stringify({ time: new Date(NOW).toISOString(), level: "info", text: "a fresh line" })}\n`);
	const changed = watched.get(join(a.dir, ".git/roundhouse")).cb;
	changed();
	changed();
	await answers(2);
	expect(JSON.stringify(lines[1].feed)).toContain("a fresh line");
	// beta has no loop state yet: its git common dir is watched, not recursively, for the folder to appear
	stdin.write(`${JSON.stringify({ at: 7, args: ["--project", b.dir] })}\n`);
	await answers(3);
	expect(lines[2].at).toBe(7);
	expect(lines[2].sections.map((s) => s.name)).toEqual(["beta"]);
	expect([...watched].map(([p, w]) => [p, w.recursive])).toEqual([[join(b.dir, ".git"), false]]);
	stdin.end();
	expect((await done).code).toBe(0);
	expect(lines.length).toBe(3); // the burst of two changes was one answer
	expect(watched.size).toBe(0);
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

test("--watch carries each answer's seen to its next: a notice new since toasts once, whatever its lines' args say", async () => {
	const r = root();
	const a = await repo(r, "alpha");
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 1 });
	const stdin = new PassThrough(), lines = [];
	let wake = () => {};
	const answers = (n) => new Promise((res) => { wake = () => lines.length >= n && setImmediate(res); wake(); });
	const watch = () => ({ close: () => {}, on: () => {} });
	const done = current.getStore().w.main(towerMain, ["tower", "--watch", "--project", a.dir], {
		env: { ROUNDHOUSE_DEADLINE_SCALE: "10", ROUNDHOUSE_NOW: String(NOW) }, alive, stdin, watch, stdout: (t) => { lines.push(JSON.parse(t)); wake(); },
	});
	await answers(1);
	expect(lines[0].toast).toBeNull(); // the first only learns
	a.put("loop.lock/board.json", { waitingOnYou: [{ id: "a9", title: "Name it", why: "which name?" }] });
	stdin.write(`${JSON.stringify({ at: 1, args: ["--project", a.dir] })}\n`);
	await answers(2);
	expect(lines[1].toast).toEqual({ level: "info", text: "alpha: Name it needs you", sub: "a9 · which name?" });
	stdin.write(`${JSON.stringify({ at: 2, args: ["--project", a.dir] })}\n`);
	await answers(3);
	expect(lines[2].toast).toBeNull(); // still true: no repeat
	stdin.end();
	expect((await done).code).toBe(0);
});

// one repo's misshapen status, feed line or run record costs that repo (or that row), never the whole block
const goodStatus = (over = {}) => ({ running: true, slots: 1, main: { status: "ok" }, pending: [], active: [], recent: [], ...over });

test("a repo whose status lacks active, pending or main is an error section while the others render", async () => {
	const good = { dir: "/good", name: "good", status: goodStatus() };
	for (const key of ["active", "pending", "main"]) {
		const { [key]: _, ...broken } = goodStatus();
		const v = towerView([good, { dir: "/bad", name: "bad", status: broken }], 1_000);
		expect(v.sections.map((s) => s.name)).toEqual(["good", "bad"]);
		expect(projectRow(v.sections[0])).toBe("good running 0 0 ok 0");
		expect(err(v.sections[1])).toContain(`no usable ${key}`);
		expect(v.sections[1].rows).toEqual([]);
	}
	// a kept good read stands in, stale, when a fresh one is misshapen
	const v = towerView([{ dir: "/bad", name: "bad", status: { running: true }, last: { at: 0, status: goodStatus() } }], 1_000);
	expect(projectRow(v.sections[0])).toContain("stale");
});

test("a feed entry without a level is shown with the default info level", async () => {
	const v = towerView([{ dir: "/a", name: "a", status: goodStatus(), feed: [{ time: new Date(1_000).toISOString(), text: "no level here" }] }], 1_000);
	expect(v.feed.rows["/a"].map((r) => [r.line.icon, r.line.status, r.warn])).toEqual([["info", "done", false]]);
});

test("a recent run record without end renders in the dock with an empty date", async () => {
	const recent = [{ runId: "r1", id: "a1", role: "generator", title: "First", state: "done" }, { runId: "r2", id: "a2", role: "generator", title: "Second", state: "done", end: new Date(500).toISOString() }];
	const v = towerView([{ dir: "/a", name: "a", status: goodStatus({ recent }) }], 1_000);
	expect(v.dock.map((r) => r.id)).toEqual(["done r2", "done r1"]);
	expect(cell(v.dock[1].cells[0])).toBe("");
});

test("durations round to whole minutes first; a bad or negative time is empty text, never 60m, NaN, a negative or undefined", async () => {
	const now = NOW, at = (ms) => new Date(now - ms).toISOString();
	expect([3_580_000, 7_199_999, 59_999, 90_000].map(mins)).toEqual(["1h00m", "2h00m", "1m", "2m"]);
	expect([NaN, undefined, -60_000, Infinity].map(mins)).toEqual(["", "", "", ""]);
	const v = towerView([{ dir: "/a", name: "a", listed: true, last: null, error: null, waiting: [{ id: "q1", title: "T", question: { author: "generator", body: "Q?" } }],
		feed: [{ level: "info", text: "hi" }, { time: "not a date", level: "info", text: "hi" }, { time: at(3 * 60_000), level: "info", text: "hi" }],
		status: goodStatus({ active: [{ runId: "r1", id: "a1", role: "generator", state: "running", start: now + 10 * 60_000 }] }) }], now);
	expect(v.feed.rows["/a"].map((r) => r.line.title.length).sort()).toEqual([0, 0, 1]); // only a good time shows one
	expect(JSON.stringify(v)).not.toMatch(/NaN|undefined|-\d+m\b/);
	expect(v.needs.map((r) => cell(r.cells[3]))).toEqual([""]);
});

// element-level garbage in a status or its lists: the bad row (or project) costs only itself, and nothing draws NaN or undefined
const clean = (v) => expect(JSON.stringify(v)).not.toMatch(/NaN|undefined|-\d+m\b/);

test("null and non-object entries in active, pending, recent and waiting are dropped; the good rows beside them still draw", () => {
	const now = NOW;
	const run = { runId: "r1", id: "a1", role: "generator", title: "First", state: "running", start: now - 60_000, tab: "5" };
	const done = { runId: "r2", id: "a2", role: "generator", title: "Second", state: "done", end: new Date(now - 1000).toISOString() };
	const junk = [null, undefined, 7, "x", [], {}, { id: null }];
	const v = towerView([{ dir: "/a", name: "a", listed: true, waiting: [...junk, { id: "q1", title: "Q", question: { author: "g", body: "Why?" } }],
		status: goodStatus({ active: [...junk, run], pending: [...junk, { runId: "r3", id: "a3", role: "generator", state: "blocked", reason: "no" }], recent: [...junk, done], waitingOnYou: junk }) }], now);
	expect(v.sections[0].rows.map((r) => r.id)).toEqual(["run r1", "run r3"]);
	expect(v.dock.map((r) => r.id)).toEqual(["done r2"]);
	expect(v.needs.map((r) => r.id)).toContain("ask /a#q1");
	expect(v.sessions["5"].issue).toBe("a1");
	clean(v);
});

test("a waiting that isn't a list, an agents or asked map that is null, and feed entries that aren't objects draw as none", () => {
	for (const waiting of ["oops", { id: "x" }, 5, [null]]) {
		const v = towerView([{ dir: "/a", name: "a", listed: true, waiting, feed: [null, 3, "x"], status: goodStatus({ active: [{ runId: "r1", id: "a1", role: "generator", state: "running", start: NOW, tab: "5" }] }) }], NOW, null, null);
		expect(v.sections[0].rows.map((r) => r.id)).toEqual(["run r1"]);
		expect(v.needs).toEqual([]);
		expect(v.feed.rows["/a"]).toEqual([]);
		clean(v);
	}
});

test("a recent that is a string is no records, not one per character; slots that isn't a count shows no number", () => {
	const v = towerView([{ dir: "/a", name: "a", listed: true, status: goodStatus({ recent: "done", slots: "x" }) }], NOW);
	expect(v.dock).toEqual([]);
	expect(v.title).toBe("Roundhouse");
	expect(v.sections[0].facts.find(([k]) => k === "Slots")[1].map((s) => s.t).join("")).toContain("0/?"); // the Slots fact: a count that isn't one shows no number
	clean(v);
});

test("a future time is empty in every ago, and a run with a tab but no title names its session by its issue", () => {
	const now = NOW;
	const feed = [{ time: new Date(now + 1000).toISOString(), level: "info", text: "later" }, { time: new Date(now + 3_600_000).toISOString(), level: "info", text: "much later" }];
	const v = towerView([{ dir: "/a", name: "a", listed: true, feed, waiting: [{ id: "q1", question: { author: "g", body: "Q", at: new Date(now + 1000).toISOString() } }],
		status: goodStatus({ active: [{ runId: "r1", id: "a1", role: "generator", state: "running", start: now + 1000, tab: "5" }] }) }], now);
	expect(v.feed.rows["/a"].map((r) => r.line.target)).toEqual(["much later", "later"]);
	expect(v.sessions["5"].title).toBe("a1");
	expect(JSON.stringify(v)).not.toMatch(/0m ago|-0|undefined/);
});

// 85a5: the host's Remove runs `tower --forget` while the poll before it may still be reading the project; that poll's
// save mustn't bring the entry back (an outage would draw a removed project). Listed again, its next read is kept.
test("a read that started before tower --forget and saves after it doesn't bring the forgotten project back; a later read does", async () => {
	const r = root();
	const a = await repo(r, "alpha"), b = await repo(r, "beta");
	for (const x of [a, b]) x.put("runs/ok.json", { runId: "ok", id: "x1", role: "generator", state: "recovery", start: NOW }); // a clean read, kept
	const data = join(r, "plugin-data"), beta = realpathSync(b.dir), w = current.getStore().w;
	let clock = 1_000; // the tower's wall clock (an entry's `at`, a forget's mark): each run starts a tick later
	const run = async (...args) => { const p = await w.main(towerMain, ["tower", ...towerArgs(args)], { env: { ROUNDHOUSE_DEADLINE_SCALE: "10", ROUNDHOUSE_NOW: String(NOW), TERN_PLUGIN_DATA: data }, alive, now: () => clock }); expect(p.code).toBe(0); };
	const snapshot = () => Object.keys(JSON.parse(readFileSync(join(data, "tower.json"), "utf8")).repos).map((d) => d.split("/").pop()).sort();
	await run(a.dir, b.dir);
	expect(snapshot()).toEqual(["alpha", "beta"]);
	// the poll before the Remove, held at beta's first git command until the forget has landed
	let reached, release, hold = true;
	const atBeta = new Promise((ok) => { reached = ok; }), gate = new Promise((ok) => { release = ok; });
	w.override(async (_, opts) => { if (hold && opts.cwd === beta) { hold = false; reached(); await gate; } });
	clock += 1;
	const poll = run(a.dir, b.dir);
	await atBeta;
	clock += 1;
	await run("--forget", b.dir);
	expect(snapshot()).toEqual(["alpha"]);
	clock += 1;
	release();
	await poll;
	expect(snapshot()).toEqual(["alpha"]);
	await run(a.dir, b.dir); // listed again: its read started after the forget
	expect(snapshot()).toEqual(["alpha", "beta"]);
});

test("malformed towerView input costs only its project: a status of the wrong type or shape is its error, garbage kept state or a missing waiting list nothing, and non-object live maps are no agent data", () => {
	const now = NOW;
	const listed = (name, over) => ({ dir: `/x/${name}`, name, listed: true, last: null, error: null, waiting: [], ...over });
	const repos = [listed("str", { status: "nope" }), listed("arr", { status: [] }), listed("main", { status: goodStatus({ main: "ok" }) }),
		listed("last", { status: null, error: "boom", last: { at: "x", status: "y" } }), listed("nowait", { status: goodStatus(), waiting: null }),
		listed("good", { status: goodStatus({ active: [{ runId: "r1", id: "a1", role: "generator", title: "First", state: "running", start: now, tab: "0" }] }) })];
	const v = towerView(repos, now);
	expect(v.sections.map((s) => [s.name, err(s), s.rows.length])).toEqual([
		["str", "roundhouse status --json has no usable active, pending, main", 0], ["arr", "roundhouse status --json has no usable active, pending, main", 0],
		["main", "roundhouse status --json has no usable main", 0], ["last", "boom", 0], ["nowait", "", 0], ["good", "", 1]]);
	expect(v.needs.map((r) => r.id)).toEqual(["unknown /x/str", "unknown /x/arr", "unknown /x/main", "unknown /x/last"]);
	expect([v.title, v.head.meta, v.head.stale]).toEqual(["Roundhouse · 1/2 busy", "6 projects · 2 loops running", true]);
	clean(v);
	for (const [agents, asked] of [["x", "y"], [[1], [2]], [42, true]]) expect(towerView(repos, now, agents, asked)).toEqual(v);
});

test("an issue waiting on you twice counts once, in the title, the tab, the stats and its project's row", () => {
	const now = NOW;
	const q = (id) => ({ id, title: id, question: { author: "generator", at: new Date(now).toISOString(), body: "Q?" } });
	const v = towerView([{ dir: "/x/alpha", name: "alpha", listed: true, status: goodStatus(), last: null, error: null, waiting: [q("q1"), q("q1"), q("q2"), q("q1")] }], now);
	expect(v.needs.map((r) => r.id)).toEqual(["ask /x/alpha#q1", "ask /x/alpha#q2"]);
	expect(counts(v)).toEqual({ title: 2, tab: 2, needsTile: 2, projects: { alpha: 2 }, filtered: { alpha: 2 } });
});

// The plugin's data dir as the host passes it: where each read keeps its snapshot (tower.json).
const withData = (data, ...args) => towerIn({ TERN_PLUGIN_DATA: data }, ...args);
const keptDirs = (data) => Object.keys(JSON.parse(readFileSync(join(data, "tower.json"), "utf8")).repos).sort();

test("tower with no arguments draws an empty block and keeps an empty snapshot", async () => {
	const data = join(root(), "data");
	const v = await withData(data);
	expect([v.title, v.head.meta, v.sections, v.rows, v.needs, v.stats, v.notices]).toEqual(["Roundhouse", "0 projects · 0 loops running", [], [], [], null, []]);
	expect(keptDirs(data)).toEqual([]);
});

test("a corrupt or old-format tower.json is dropped, never thrown on: an outage has nothing kept to draw, and the next clean read keeps a good snapshot", async () => {
	const r = root(), a = await repo(r, "alpha"), data = join(r, "data"), file = join(data, "tower.json"), dir = realpathSync(a.dir);
	a.put("runs/ok.json", { runId: "ok", id: "a1", role: "generator", title: "First", state: "recovery", start: NOW });
	mkdirSync(data);
	const old = { dir, status: goodStatus() }; // kept before name, common and cwds were
	for (const bad of ["{", "", "null", '"x"', "[1]", '{"repos":null}', '{"repos":[1]}', JSON.stringify({ repos: { [dir]: old, "/x": null } })]) {
		writeFileSync(file, bad);
		const out = await withData(data, "--outage", "refresh failed", a.dir);
		expect([bad, out.head.updated, out.sections.map((s) => [s.name, err(s), s.rows.length])]).toEqual([bad, expect.stringContaining("unavailable"), [["alpha", "refresh failed", 0]]]);
		const v = await withData(data, a.dir);
		expect([bad, v.head.stale, v.sections.map((s) => [s.name, s.errors])]).toEqual([bad, false, [["alpha", []]]]);
		expect(keptDirs(data)).toEqual([dir]);
	}
});

test("concurrent reads sharing a data dir each draw in full and leave one whole snapshot an outage can draw", async () => {
	const r = root(), data = join(r, "data");
	const a = await repo(r, "alpha"), b = await repo(r, "beta");
	for (const x of [a, b]) x.put("runs/ok.json", { runId: "ok", id: "a1", role: "generator", title: "First", state: "recovery", start: NOW });
	const views = await Promise.all(Array.from({ length: 8 }, () => withData(data, a.dir, b.dir)));
	for (const v of views) expect(v.sections.map((s) => [s.name, s.errors])).toEqual([["alpha", []], ["beta", []]]);
	expect(keptDirs(data)).toEqual([realpathSync(a.dir), realpathSync(b.dir)].sort());
	const out = await withData(data, "--outage", "down", a.dir, b.dir);
	expect(out.sections.map((s) => [s.name, err(s), s.rows.length])).toEqual([["alpha", "down", 1], ["beta", "down", 1]]);
});

// A live map the host passes that isn't an { [pane]: … } object (a torn kv value) is no agent data; an object still is.
test("--agents or --asked JSON that isn't an object is ignored: the block draws as a run without it does", async () => {
	const r = root(), a = await repo(r, "alpha");
	// a session on tab 0, which an array or a string would index
	a.put("runs/r1.json", { runId: "r1", id: "g1", role: "generator", title: "Issue one", state: "running", start: NOW, tab: "0" });
	const waiting = JSON.stringify({ 0: "waiting_input" });
	const plain = await tower(a.dir), asking = await tower("--agents", waiting, a.dir);
	expect([plain.needs.map((row) => row.id), asking.needs.map((row) => row.id)]).toEqual([[], ["run r1"]]); // an object still counts
	for (const bad of ['"x"', "[1]", '["waiting_input"]', '"waiting_input"', "42", "null", "{"]) {
		expect([bad, await tower("--agents", bad, a.dir)]).toEqual([bad, plain]);
		expect([bad, await tower("--agents", waiting, "--asked", bad, a.dir)]).toEqual([bad, asking]);
	}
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
		call("c1", "bash", { command: "bun test test/x.test.js\nsecond line" }, 50),
		result("c1", "bash", 49, { isError: true, details: { exitCode: 101 } }),
		call("c2", "verify", {}, 40, "Running the precheck"),
		result("c2", "verify", 30, { isError: true, content: [{ type: "text", text: "the precheck failed\n 2 fail\n 10 pass" }] }),
		call("c3", "read", { path: "src/core.js:1-50" }, 20),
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
				{ name: "read", target: "src/core.js:1-50", ok: true, note: null, ms: 1000 },
				{ name: "verify", target: "Running the precheck", ok: false, note: "2 failed", ms: 10_000 },
				{ name: "bash", target: "bun test test/x.test.js", ok: false, note: "exit 101", ms: 1000 },
			],
		});
		expect(v.sections[0].rows.find((x) => x.id === "run r1").tool).toEqual({ name: "edit", target: "Patching core", ran: 10_000 });
		expect(d("r4").tools).toEqual({ count: 0, current: null, recent: [] });
		for (const id of ["r2", "r3", "r5", "r6"]) expect([id, "tools" in d(id)]).toEqual([id, false]);
		expect(v.sections[0].rows.filter((x) => "tool" in x).map((x) => x.id)).toEqual(["run r1"]);
		// the sheet's trace: the steps oldest first, a failed one an error with its note, the call in progress last
		expect(d("r1").trace).toEqual([
			{ id: "s0", icon: "terminal", title: "Ran", target: "bun test test/x.test.js", status: "error", took: 1000, detail: "exit 101" },
			{ id: "s1", icon: "check", title: "Checked", target: "Running the precheck", status: "error", took: 10_000, detail: "2 failed" },
			{ id: "s2", icon: "doc", title: "Read", target: "src/core.js:1-50", status: "done", took: 1000 },
			{ id: "now", icon: "pen", title: "Editing", target: "Patching core", status: "running", age: 10_000 },
		]);
		expect(d("r4").trace).toEqual([]);
		for (const id of ["r2", "r3", "r5", "r6"]) expect([id, "trace" in d(id)]).toEqual([id, false]);
		// its lifecycle at the stage: the precheck active after the generator's work; an unknown stage guesses nothing
		const life = (id) => d(id).lifecycle.map((s) => s.status).join(" ");
		expect([life("r1"), life("r3"), life("r5"), life("r6")]).toEqual(["done done active pending pending", "active pending pending pending pending", "done done done active pending", "pending pending pending pending pending"]);
		// the agent row: the call in progress as its tool line, and its tool count; a row with no transcript read has neither
		const agentOf = (id) => v.sections[0].rows.find((x) => x.id === `run ${id}`).agent;
		expect([agentOf("r1").tool, agentOf("r1").stats.tools]).toEqual([{ name: "edit", intent: "Patching core", age: 10_000 }, 4]);
		expect(["tool" in agentOf("r2"), "tools" in agentOf("r2").stats, "tools" in agentOf("r4").stats]).toEqual([false, false, false]);
	} finally { endLive(live); }
});

// Tern's agent node draws line 2 as the tool's name then its intent: a call with nothing to show but its name must leave the
// intent out, or the row reads "wait wait".
test("an agent row's tool carries an intent only when the call has a target or the reported tool a command", async () => {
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
	const v = await tower(a.dir), tool = (id) => v.sections[0].rows.find((x) => x.id === `run ${id}`).agent.tool;
	expect(tool("r1")).toEqual({ name: "wait", age: 5000 });
	expect(tool("r2")).toEqual({ name: "bash", intent: "bun test", age: 5000 });
	expect(tool("r3")).toEqual({ name: "wait", age: 4000 });
	expect(tool("r4")).toEqual({ name: "bash", intent: "bun test", age: 4000 });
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
	expect(row("kid2").closed).toEqual({ at: new Date(NOW - DAY / 4).toISOString(), reason: "done" });
	expect(row("gk")).toMatchObject({ parent: "kid1", status: "blocked", attention: { state: "needs-human", message: "which name?" } });
	expect(row("par").attention).toBeNull();
	expect(rows.some((i) => "body" in i || "comments" in i)).toBe(false);
	// each open row's place is what `roundhouse next --queue` prints for the same kata
	const q = JSON.parse((await current.getStore().w.main(nextMain, ["next", "--queue"], { cwd: a.dir })).out);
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
	const done = current.getStore().w.main(towerMain, ["tower", "--watch", "--project", a.dir], {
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
		expect(v.views[a.dir].find((x) => x.id === "issues").count).toBe(2); // kid and far: the context rows aren't counted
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

// --names: a listed project's display name replaces its folder's wherever the answer names the project, on a live read
// and on an outage's kept snapshot; a blank one, or one for another dir, changes nothing.
test("--names shows a project under its display name: its section, row, status-line segment, a needs-you row's project and the outage's snapshot", async () => {
	const r = root(), data = { TERN_PLUGIN_DATA: join(r, "plugin-data") };
	const a = await repo(r, "alpha"), b = await repo(r, "beta");
	a.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, slots: 2 });
	a.put("loop.lock/board.json", { draining: false, idle: null, waits: [], checking: null, waitingOnYou: [], alerts: { r1: "stuck" } });
	a.put("runs/r1.json", { runId: "r1", id: "a1", role: "generator", title: "First", state: "running", start: NOW - 5 * 60_000 });
	const names = JSON.stringify({ [a.dir]: "Roundhouse app", [b.dir]: "   ", "/nowhere": "Nobody" });
	const v = await towerIn(data, a.dir, b.dir, "--names", names);
	expect(v.sections.map((s) => s.name)).toEqual(["Roundhouse app", "beta"]);
	expect(projectRow(v.sections[0]).startsWith("Roundhouse app ")).toBe(true);
	expect(v.status.flatMap((s) => s.segments.map((x) => x.text))).toContain("Roundhouse app 1/2 busy");
	expect(grouped(v, v.needs)[0].startsWith("Roundhouse app: ")).toBe(true);
	// nothing but the label changes: the section is the same checkout
	expect(v.sections[0].dir).toBe(a.dir);
	// an outage draws the kept snapshot (the folder's name inside it) under the name it is handed now, and under the folder's without
	const o = JSON.parse((await towerRaw(["--outage", "down", "--project", a.dir, "--names", JSON.stringify({ [a.dir]: "Renamed" })], data)).out);
	expect(o.sections.map((s) => s.name)).toEqual(["Renamed"]);
	const folder = JSON.parse((await towerRaw(["--outage", "down", "--project", a.dir], data)).out);
	expect(folder.sections.map((s) => s.name)).toEqual(["alpha"]);
});

test("on Windows a section built from git's C:/a/b is the C:\\a\\b project resolve stores, so the host's == finds it", async () => {
	const out = [];
	const run = async (cmd) => (cmd[0] === "git" && cmd.includes("--git-common-dir") ? { code: 0, out: "C:/a/b/.git", err: "" } : { code: 1, out: "", err: `no ${cmd[0]} here` });
	const code = await towerMain({ argv: ["tower", "--project", "C:\\a\\b"], env: { ROUNDHOUSE_NOW: String(NOW) }, run, alive, platform: "win32", stdout: (t) => out.push(t), stderr: (t) => out.push(t) });
	expect(code).toBe(0);
	expect(JSON.parse(out.join("")).sections.map((s) => [s.dir, s.name])).toEqual([["C:\\a\\b", "b"]]);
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
	expect(v.select.primary).toEqual({ "run r1": "send" });
	expect(v.needs.map((r) => [r.id, r.item.kind, r.item.filter, r.item.body !== null])).toEqual([
		["run r1", "agent asks", "questions", true], ["run r2", "approval", "approvals", false], ["run r3", "waiting", null, false], ["run r4", "waiting", null, false], ["run r5", "waiting", null, false],
	]);
	expect(v.needs.map((r) => r.menu.includes("reply"))).toEqual([true, false, false, false, false]);
	expect(v.stats[1].sub).toBe("1 agent ask · 1 approval · 3 waiting");
	expect(v.status[0].segments[2].text).toBe("5 need you: 1 question, 1 approval, 3 other");
	expect(v.sections[0].rows.map((r) => r.cells[0].text).toSorted()).toEqual(["asks you", "needs you", "needs you", "needs you", "wants approval"]);
	expect(v.waiting).toEqual([1, 2, 3, 4, 5].map((n) => ({ pane: n, project: "alpha", issue: `a${n}`, role: "generator", title: `T${n}`, input: ["ask", "approval", "unknown", "unknown", "unknown"][n - 1], run: `r${n}`, ask: n === 1 ? "call-1" : null, dir: "/x/alpha", asked: n === 1 ? "Pick one" : "" })));
	expect(v.carly.loops[0].needsYou.map((x) => [x.why, x.question])).toEqual([["asks a question", "Pick one"], ["wants approval", null], ["waiting in its tab", null], ["waiting in its tab", null], ["waiting in its tab", null]]);
	// a stale or partial read of the same session is unknown whatever it last reported: the question may be gone
	v = towerView([repo({ status: null, last: { at: now - 60_000, status: goodStatus({ slots: 5, active }) }, error: "timed out" })], now, agents, asked);
	expect(t(1)).toMatchObject({ input: { kind: "unknown", ask: null }, asked: null });
	expect(v.waiting[0]).toMatchObject({ input: "unknown", ask: null, asked: "" });
	expect(v.select.primary).toEqual({});
	v = towerView([repo({ status: goodStatus({ slots: 5, active, unreadable: ["/x/bad.json"] }) })], now, agents, asked);
	expect(t(1)).toMatchObject({ input: { kind: "unknown" }, asked: null });
	// a session whose agent isn't waiting has no input
	v = towerView([repo()], now, { 1: "working" }, asked);
	expect(t(1).input).toBeNull();
	expect(v.waiting).toEqual([]);
});
