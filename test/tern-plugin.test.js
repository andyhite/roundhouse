// What only a real Tern shows of the plugin's block, palette and project setup: the package installing and loading, the
// block drawing (layout, widths, scrolling, tooltips), real panes, agents and tabs, and real `roundhouse` runs from it, in a
// Tern of its own (test/tern-harness.js), beside the other plugin test files. The decisions they rest on (what a view shows,
// what a control runs) are the Luau cases' (test/luau/cases-*.luau). Its tests run in order and share one window.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { slack } from "./loop-fixture.js";
import { basename, dirname, join } from "node:path";
import {
	MAIN, activeView, bar, block, board, button, cardOf, cardText, cardWith, cardsIn, cardsWithTables, cellOf,
	classed, click, ctl, ends, env, expectKvColumns, expectTableColumns, focusedNodes, modeProject,
	has, isButton, isTab, listed, node, nodes, onEnd, overlay, owner, picker, plugin, poll, polls, primaries,
	project, projectRow, region, repo, run, running, sends, setKv, setProjects, shellIn, shot,
	shots, shown, shownIn, showView, start, stop, takenSoFar, tablesIn, test, textOf, texts, textsIn, tmp, until, within,
} from "./tern-harness.js";

beforeAll(start);
afterEach(ends);
afterAll(stop);

test("tern plugin install of the package loads roundhouse ready, with its block, its tool and no problems", () => {
	expect(run(["tern", "plugin", "install", plugin]).code).toBe(0);
	// serve's own session runs the plugin below: a second host half here would supervise the same kv's loops too
	onEnd(() => run(["tern", "plugin", "remove", "roundhouse"]));
	expect(existsSync(join(run(["tern", "plugin", "dir"]).out.trim(), "roundhouse/bin/roundhouse"))).toBe(true);
	const r = run(["tern", "plugin", "list", "--json"]);
	expect(r.code).toBe(0);
	const list = JSON.parse(r.out);
	expect(list.problems).toEqual([]);
	expect(list.plugins.map((p) => p.id)).toEqual(["roundhouse"]);
	const [p] = list.plugins;
	expect(p.status).toBe("ready");
	expect(p.window).toBe(true);
	expect(p.blocks.map((b) => b.id)).toEqual(["loops"]);
}, 30_000);

// tower.json, which every `roundhouse tower` reads as it starts, is a FIFO here: the first poll waits on it until
// the test writes it, so the block is seen before any answer. What the block shows then (the skeleton, the empty state's
// text, Add project in its head row too, no stats strip, an empty bar, the picker's rows and its candidates command) is
// test/luau/cases-main-a.luau's first case; what stays here is the real draw and the real first poll.
test("the block draws a skeleton while the first poll is unanswered, then its empty state, whose Add project draws the picker over it", async () => {
	const towerFile = join(tmp, "config/plugin-data/roundhouse/tower.json");
	mkdirSync(dirname(towerFile), { recursive: true });
	rmSync(towerFile, { force: true });
	expect(Bun.spawnSync(["mkfifo", towerFile]).exitCode).toBe(0);
	onEnd(() => { // still a FIFO (the test failed before a poll read it): answer a poll waiting on it, then leave none
		if (!statSync(towerFile, { throwIfNoEntry: false })?.isFIFO()) return;
		Bun.spawnSync(["sh", "-c", 'printf "{}" > "$0"', towerFile], { timeout: 2_000 });
		rmSync(towerFile, { force: true });
	});
	ctl("plugins", "fixtures");
	ctl("plugins", "run", "plugin.roundhouse.loops");
	const skeleton = () => ctl("tree", ".sf-skeleton").nodes.length > 0;
	await until("the loading skeleton", () => { expect(shown()).not.toContain("No projects yet"); return skeleton(); }, 10_000);
	// each look draws frames first (`wait` runs app time forward): the skeleton stays through them, the poll's FIFO unanswered
	for (let i = 0; i < 5; i++) {
		const t0 = ctl("stats").now;
		ctl("wait", "100");
		expect(ctl("stats").now).toBeGreaterThan(t0);
		expect([skeleton(), shown().includes("No projects yet")]).toEqual([true, false]);
	}
	shot("loading");
	// the poll's answer: nothing kept, no project listed. Nothing reading it fails the write in 10 s, not the run.
	const answer = Bun.spawn(["sh", "-c", 'printf "{}" > "$0"', towerFile], { timeout: 10_000 });
	onEnd(() => answer.kill());
	await until("the empty state", () => shown().includes("No projects yet"), 10_000);
	expect(await answer.exited).toBe(0);
	expect(skeleton()).toBe(false);
	expect(shot("loops").png).toBe(join(shots, "serve/loops.png"));
	const emptyState = node((n) => /\bsf-empty\b/.test(n.class ?? ""));
	let add = null;
	has(emptyState, (n) => isButton("Add project")(n) && (add = n));
	click(add);
	await until("the Add project picker", () => picker().includes("Other folder…"), 10_000);
	shot("empty-add-project");
	ctl("key", "Escape");
	await until("the picker closed", () => overlay().length === 0, 5_000);
}, 60_000);

test("repo() made twice under one name leaves no run, board, feed or log file of the first", () => {
	const first = repo("twice");
	first.put("runs/r1.json", {});
	first.put("loop.lock/board.json", {});
	first.put("feed.jsonl", "x\n");
	first.put("log.jsonl", "x\n");
	const second = repo("twice");
	expect(existsSync(second.state("runs"))).toBe(false);
	for (const f of ["loop.lock/board.json", "feed.jsonl", "log.jsonl"]) expect(existsSync(second.state(f))).toBe(false);
});
// Alpha runs 2 of 3 slots (one wanting approval), a blocked run, a session waiting on another and a
// failing main with its repair issue, and queues three issues (the waiting one held back) with one not ready;
// beta runs none of 2, its free slots idle because nothing is ready;
// gamma has a torn run record and delta a runs/ that isn't a directory. All are listed projects. The open
// block then follows changes to that state. What each view says (rows, tabs, counts, cards' text, keys, the stale
// read, the reported state) is test/luau/cases-main-a.luau's; what stays here is Tern's: the tables and cards as
// drawn (their classes, columns, the card beside the table, cut titles and their tooltips), Carly's real export, and the
// real watcher answering a change in the block already open within 5 s.
test("the block draws a section per loop: its tables, cards, tooltips and tones, Carly's context, and follows changes within 5 s", async () => {
	const now = Date.now();
	const [alpha, beta, gamma, delta] = ["alpha", "beta", "gamma", "delta"].map(repo);
	alpha.put("loop.lock/owner.json", { pid: process.pid, protocol: 2, token: "t", slots: 3, run: now - 60 * 60_000 }); // its run: the budget line
	const held = "held back: Update the docs waits for Parse the config (both touch the parser)"; // alpha's a4 is held back, so it has no row: its free slot says why
	const holds = [{ id: "a4", title: "Update the docs", with: "a1", withTitle: "Parse the config", why: "both touch the parser" }];
	board(alpha, { idle: { slots: 1, reason: null }, waits: holds, alerts: { r2: "approval" }, queue: {
		ready: [
			{ role: "generator", id: "a4", title: "Update the docs", priority: 1, held: { with: "a1", why: "both touch the parser" } },
			{ role: "evaluator", id: "a5", title: "Review the cache", priority: 2, held: null },
			{ role: "generator", id: "a6", title: "Docs pass", priority: 3, held: null },
		],
		notReady: [{ id: "a7", title: "Lexer rewrite", priority: 1, why: "blocked by a4" }],
	} });
	running(alpha, { runId: "r1", id: "a1", title: "Parse the config", ompFile: alpha.state("runs/r1.omp.json") });
	alpha.put("runs/r1.omp.json", { id: "s1", file: join(alpha.dir, "s1.jsonl") });
	writeFileSync(join(alpha.dir, "s1.jsonl"), JSON.stringify({ type: "message", message: { role: "assistant", usage: { cost: { total: 2.25 } } } }) + "\n");
	running(alpha, { runId: "r2", id: "a2", role: "evaluator", title: "Check the parser", start: now - 3 * 60_000 });
	running(alpha, { runId: "r3", id: "a3", title: "Old claim", state: "blocked", reason: "claim intent left by a crashed loop" });
	alpha.put("checks.json", { results: { [alpha.sha]: { status: "fail", at: now } }, repair: { sha: alpha.sha, issue: "fix1" } });
	owner(beta, 2);
	board(beta, { idle: { slots: 2, reason: "nothing is ready" } });
	beta.put("checks.json", { results: { [beta.sha]: { status: "ok", at: now } } });
	// alpha's full checks went from 4 to 6 min over its last 40 runs (slower); beta's held at 2 min; gamma and delta ran none
	const timed = (r, ...spans) => r.put("times.jsonl", spans.flatMap(([n, run]) => Array.from({ length: n }, () => JSON.stringify({ kind: "merge", at: new Date(now - 60_000).toISOString(), wait: 45_000, run, outcome: "pass" }))).join("\n") + "\n");
	timed(alpha, [20, 240_000], [20, 360_000]);
	timed(beta, [10, 120_000]);
	gamma.put("runs/torn.json", "{");
	delta.put("runs", "not a directory");

	setProjects(alpha.dir, beta.dir, gamma.dir, delta.dir);
	for (const r of [alpha, beta, gamma, delta]) await shellIn(r.dir);
	ctl("resize", "5200", "900"); // the block opens beside, at half the width, its table in the split's first pane: room for every column, the model's too
	ctl("plugins", "fixtures"); // loads the plugin when this test runs alone (-t), reloads it after the install test
	ctl("plugins", "run", "plugin.roundhouse.loops");
	// the block opens on the Overview: its Projects table, one row per project
	const rowNode = (text) => nodes(MAIN).find((n) => n.role === "row" && has(n.children, (c) => c.text === text)) ?? null;
	const cellNode = (text) => nodes(MAIN).find((n) => n.role === "cell" && has(n.children, (c) => c.text === text)) ?? null;
	await until("the overview", () => activeView() === "Projects" && ["alpha", "beta", "gamma", "delta"].every((n) => projectRow(n)), 10_000);
	shot("overview");

	// alpha's Project mode: its sessions in one table under the head naming it, no project rule and no Project column,
	// its tabs counting its own rows; no stats strip
	await showView("Sessions", "alpha");
	await until("alpha's sessions", () => block().includes("Parse the config") && block().includes("Check the parser"), 10_000);
	for (const t of ["Parse the config", "Check the parser", "claim intent left by a crashed loop", held]) expect(cellNode(t).title).toBe(t);
	expect([cardsIn(/\bsf-main\b/), tablesIn(/\bsf-main\b/)]).toEqual([0, 1]);
	expect(cardsWithTables()).toBe(0);
	shot("sessions");
	// the idle slot is a muted placeholder (disabled: its class); title and reason cells carry their whole text as title
	expect(rowNode(held).class).toMatch(/\bdis\b/);
	expect(rowNode("Parse the config").class).not.toMatch(/\bdis\b/);

	// Needs you across all projects (the Overview's): a2's alert and a3's blocked run, then gamma (a torn record) and delta (no status) as unknown, never all clear
	await showView("Projects");
	await showView("Needs you");
	for (const p of ["gamma", "delta"]) expect(nodes(MAIN).find((n) => n.role === "row" && n.title?.startsWith(`${p} can't be read`)).class).toMatch(/\bdis\b/); // nothing to act on: its reason is its tooltip
	shot("needs-you-unknown");
	// Queue: alpha's picks in its loop's order, a4 held back in its place with what it waits for, a5 next, a6 queued;
	// then, under a Not ready rule, a7 and why, muted. Nothing in it is selectable, so no card opens.
	await showView("Queue", "alpha");
	await until("the queue", () => block().includes("Not ready") && block().includes("Docs pass"), 5_000);
	shot("queue");
	// Projects: one table of the four projects; coming back from alpha's Project mode selects alpha's row, so its card
	// shows (no other project's card), and no sessions table
	await showView("Projects");
	await until("the projects table", () => projectRow("delta") !== null, 5_000);
	expect([cardsIn(/\bsf-main\b/), tablesIn(/\bsf-main\b/)]).toEqual([1, 1]);
	expect(cardOf("alpha")).not.toBeNull();
	const rowCells = (name) => projectRow(name).children.filter((c) => c.role === "cell").map((c) => textsIn(c).join("").trim()); // [Project, State, Sessions, Queue, Main, Needs you, Check]
	expect(node((n) => n.text?.trim() === "· slower").class).toMatch(/\bsf-t-warning\b/);
	shot("projects-table");
	// selecting a row shows its card: errors with the message first, Node's code and syscall gone, and no
	// absolute path but the project's own (the card's meta); each path in an error one mono, muted span
	for (const [r, p] of [[gamma, ".git/roundhouse/runs/torn.json"], [delta, ".git/roundhouse/runs"]]) {
		const name = basename(r.dir);
		const c = cardText(name);
		expect(c.split("\n").filter((x) => x.includes("/repos/"))).toEqual([`${dirname(r.dir)}/`]); // the meta's path span: its folder, then its name
		expect(node((n) => n.text === p).class).toMatch(/^(?=.*\bsf-t-mono\b)(?=.*\bsf-t-muted\b)/);
		expect([cardsIn(/\bsf-main\b/), tablesIn(/\bsf-main\b/)]).toEqual([1, 1]);
	}
	// alpha's card: its slots, main and run budget, Pause and Stop in its action row; its facts in two columns
	expectKvColumns(cardOf("alpha"));
	expect(cardsWithTables()).toBe(0);
	shot("sections");

	// Carly: the context line under Plugins and the loops export, from the same state
	ctl("carly", "open");
	ctl("carly", "context");
	// carly last <text>: ctl throws unless the last Lua answer contains <text>, so each one below checks what the plugin returned
	ctl("carly", "last", JSON.stringify("- Roundhouse: 2 loops running; 1 needs you: alpha a2; exports: loops"));
	ctl("shot", "carly-context");
	ctl("carly", "lua", JSON.stringify(`local out = {}
for _, l in await(plugins.roundhouse.loops()) do
	local n = {}
	for _, x in l.needsYou do table.insert(n, x.kind .. " " .. x.issue .. " " .. x.why) end
	table.insert(out, l.project .. " " .. l.state .. " " .. l.busy .. "/" .. tostring(l.slots) .. " [" .. table.concat(n, ", ") .. "]")
end
return table.concat(out, "; ")`));
	ctl("carly", "last", JSON.stringify("alpha running 2/3 [session a2 wants approval]; beta running 0/2 []; delta error 0/nil []; gamma not set up 0/nil []"));
	ctl("shot", "carly-loops");
	ctl("carly", "close");
	await showView("Projects");

	// each change shows within 5 s, in the block already open: none is one Tern reports, so the bound is the
	// backstop poll (10 s, 1 s at this scale), then `roundhouse tower` and the redraw, a contract, not a harness
	// deadline. It stretches only by the CPU share (slack()) when other work oversubscribes the machine.
	const within5s = async (what, change, ok) => {
		change();
		const began = Date.now();
		await poll(what, ok, 5_000 * slack());
		return Date.now() - began;
	};
	const took = { slack: slack() };
	const flat = () => block().join(" ").replace(/\s+/g, " "); // a kv value wraps over several text nodes
	took.sessionStarts = await within5s("beta's new session", () => running(beta, { runId: "b1", id: "b1", title: "Fresh session", start: Date.now() }), () => rowCells("beta")[2] === "1");
	took.sessionFinishes = await within5s("beta's session to go", () => unlinkSync(beta.state("runs/b1.json")), () => rowCells("beta")[2] === "0");
	took.mainCheckChanges = await within5s("alpha's main to pass", () => alpha.put("checks.json", { results: { [alpha.sha]: { status: "ok", at: Date.now() } } }), () => !flat().includes("main failing") && flat().includes("main ✓ ok") && rowCells("alpha")[4] === "ok");
	took.loopStops = await within5s("beta's loop to stop", () => unlinkSync(beta.state("loop.lock/owner.json")), () => rowCells("beta")[1] !== "running" && rowCells("beta")[1] !== "" && rowCells("beta")[3] === ""); // its Queue is empty while its loop isn't running
	took.loopStarts = await within5s("beta's loop back", () => owner(beta, 2), () => rowCells("beta")[1] === "running" && rowCells("beta")[3] === "0");
	took.draining = await within5s("alpha draining", () => board(alpha, { draining: true, alerts: { r2: "approval" } }), () => rowCells("alpha")[1] === "draining");
	shot("changed");
	// selecting the blocked run shows, in its card beside the table, its reason and the steps to clear it
	await showView("Sessions", "alpha");
	click(cellNode("claim intent left by a crashed loop"));
	const steps = ["roundhouse --stop --now", "ps", "kata show a3", "kata label rm a3 generating", "kata --as generator unassign a3 --expect-owner generator", `rm '${alpha.state("runs/r3.json")}'`];
	await until("a3's steps", () => block().includes("kata label rm a3 generating"), 5_000);
	const card = cardWith("kata label rm a3 generating"), table = node((n) => /\bsf-table\b/.test(n.class ?? ""));
	expect(card).not.toBeNull();
	expect(card.rect[0]).toBeGreaterThanOrEqual(table.rect[0] + table.rect[2]); // beside the table, not under its row
	for (const c of steps) expect(node((n) => n.text === c).class).toMatch(/\bcode\b/);
	// the card's facts (its issue's budget among them, no limit row: none is configured) and its Evidence button
	expect(expectKvColumns(card)).toBeGreaterThan(1); // its facts, its clear steps, its history
	shot("blocked-steps");
	// a click on an idle placeholder selects nothing (↑/↓ passing over them is test/luau/cases-main-a.luau's)
	board(alpha, { draining: true, idle: { slots: 1, reason: null }, waits: holds, alerts: { r2: "approval" } });
	await until("alpha's placeholders back", () => rowNode(held) !== null, 10_000);
	const selected = () => nodes(MAIN).filter((n) => n.role === "row" && n["aria-selected"] === "true").map((n) => n.children.find((c) => c.title)?.title ?? "?");
	const placeholders = nodes(MAIN).filter((n) => n.role === "row" && /\bdis\b/.test(n.class ?? ""));
	expect(placeholders.length).toBeGreaterThanOrEqual(1);
	for (const p of placeholders) {
		click(p);
		await takenSoFar(true);
		expect(selected()).toEqual(["claim intent left by a crashed loop"]);
	}
	shot("placeholders-unselectable");
	// a title too long for its column is cut, and hovering it shows the whole title (on alpha, whose rows sit
	// above the selected run's steps, so the cell is on screen); the window narrower meanwhile, so the table's
	// pane hasn't room for it
	const long = "Make the parser accept every config file the old loader took, including the ones with comments after values and tabs before keys";
	ctl("resize", "3600", "900");
	running(alpha, { runId: "r9", id: "a9", title: long, start: Date.now() });
	await until("alpha's long title", () => cellNode(long) !== null, 10_000);
	const cell = cellNode(long), span = cell.children.find((c) => c.text === long);
	expect(cell.title).toBe(long);
	expect(span.rect[2]).toBeLessThan(long.length * 5); // cut: far narrower than its text at any sans width
	ctl("move", String(cell.rect[0] + cell.rect[2] / 2), String(cell.rect[1] + cell.rect[3] / 2));
	// the tooltip shows after a hover delay, and serve's clock runs only while something draws: let app time pass
	await until("the hover tooltip with the whole title", () => (ctl("wait", "300"), nodes().some((n) => n.role === "tooltip" && has(n.children, (c) => c.text === long))), 5_000);
	shot("long-title-hover");
	ctl("resize", "5200", "900");
	unlinkSync(alpha.state("runs/r9.json"));
	// each active row: its issue's last recorded event since it started, with its age; none is no recorded activity
	// (from here a wider block: in the table's pane, the columns' fixed widths leave Activity out at 5200)
	ctl("resize", "7100", "900");
	alpha.put("feed.jsonl", JSON.stringify({ time: new Date(Date.now() - 4 * 60_000).toISOString(), level: "info", issue: "a1", text: "14:06  a1: handoff written" }) + "\n");
	await until("a1's last event", () => shown().includes("a1: handoff written") && shown().includes("no recorded activity"), 5_000);
	await showView("Sessions", "alpha");
	shot("activity");
	// Feed (Project mode): each project's own entries, newest first, each naming its project; the Overview has no feed.
	// No project card holds a feed, nor a Feed button.
	// Colors: each level a badge in its tone, warn and error text tinted that tone, times muted, and each
	// project a badge in a tone of its own, the same on all its rows.
	const feedLine = (min, level, text) => JSON.stringify({ time: new Date(Date.now() - min * 60_000).toISOString(), level, issue: null, text }) + "\n";
	beta.put("feed.jsonl", feedLine(2, "error", "beta's main check failed") + feedLine(1, "warn", "beta's feed entry"));
	alpha.put("feed.jsonl", readFileSync(alpha.state("feed.jsonl"), "utf8") + feedLine(3, "ok", "a0 reached main"));
	await showView("Feed", "alpha");
	await until("alpha's entries", () => shown().includes("14:06 a1: handoff written") && shown().includes("a0 reached main"), 5_000);
	const inTable = (sel) => ctl("tree", `.sf-table ${sel}`).nodes.map(textOf);
	const tones = ["accent", "info", "success", "warning", "error", "pending", "user", "muted", "neutral"];
	const badgeTones = () => tones.flatMap((t) => inTable(`.sf-badge[data-tone='${t}']`).map((text) => `${text} ${t}`)).sort();
	const tagTone = (p) => [...new Set(badgeTones().filter((b) => b.startsWith(`${p} `)))];
	const alphaTone = tagTone("alpha");
	expect(alphaTone.length).toBe(1); // one tone per project, on both its rows
	expect(badgeTones()).toEqual(expect.arrayContaining(["ok success"]));
	expect(inTable(".sf-t-muted").filter((t) => /^\d+m ago$/.test(t))).toEqual(["3m ago", "4m ago"]);
	expect(cardsWithTables()).toBe(0);
	shot("feed-alpha");
	await showView("Feed", "beta");
	await until("only beta's entries", () => shown().includes("beta's feed entry") && !shown().includes("a1: handoff written") && block().some((t) => t.trim() === "2 entries, newest first"), 5_000);
	expect(badgeTones()).toEqual(expect.arrayContaining(["error error", "warn warning"]));
	expect(tagTone("beta").length).toBe(1);
	expect(alphaTone[0].split(" ")[1]).not.toBe(tagTone("beta")[0].split(" ")[1]);
	expect([inTable(".sf-t-warning"), inTable(".sf-t-error")]).toEqual([["beta's feed entry"], ["beta's main check failed"]]);
	expect(inTable(".sf-t-muted").filter((t) => /^\d+m ago$/.test(t))).toEqual(["1m ago", "2m ago"]);
	shot("feed-beta");
	await showView("Projects");
	await showView("Sessions", "alpha");
	if (process.env.TERN_SHOTS) writeFileSync(join(shots, "took.json"), JSON.stringify(took, null, 2));
}, 120_000);

// Zeta: a running session whose tab lives in another Tern session ("work"), and finished sessions in its
// log, one with an evidence folder and an omp session id. The block above is closed and a new one opened
// beside a shell in zeta: in tern serve, a session made after start-up stops blocks already open from
// polling. What the views say, the keys and their bar, the toasts and what ↵, e and i run are
// test/luau/cases-main-a.luau's; what stays here is Tern's: the card beside the table, its kv and Attempts columns, a
// path span split in folder and name, the live timer, an answer field beside the table, a real tab shown by ↵, Show tab and
// a double-click, the dock's column widths and which columns hide when it narrows, and e opening a real evidence folder.
test("the block draws a session's card beside its table with its columns, timer, answer field and tab shown, and the dock's columns and evidence folder", async () => {
	const zeta = repo("zeta", { parent: env.HOME }), now = Date.now(); // under HOME: the block shows its paths with ~
	ctl("resize", "7100", "900"); // room for the tables' fixed-width columns, the model's too, in their pane beside the inspector's
	owner(zeta, 1);
	board(zeta, {});
	const ended = (ago) => new Date(now - ago * 60_000).toISOString();
	const logged = (rec) => JSON.stringify({ role: "generator", start: ended(90), exit: 0, status: "open", labels: [], landed: false, notes: [], omp: null, ...rec }) + "\n";
	const z0wt = join(env.HOME, "worktrees/z0-run"); // under HOME, so its card shows it with ~
	mkdirSync(z0wt, { recursive: true });
	zeta.put("log.jsonl", [
		logged({ runId: "f0", id: "z8", title: "Older", end: ended(40), labels: ["needs-work"], handoff: { commit: "d".repeat(40), acceptance: { closed: 1, total: 2 } } }), // before models (and worktrees) were logged: no model cell, worktree not recorded
		// z0's first attempt: its handoff names its evidence, the criteria it claims and its cost
		logged({ runId: "fz", id: "z0", title: "Merged", start: ended(120), end: ended(100), labels: ["needs-review"], handoff: { reported: { commit: "f".repeat(40), acceptance: ["z0a", "z0b"], evidence: [".evidence/z0/report.txt"], blocker: null }, acceptance: { changed: [], closed: 0, total: 3 } }, omp: { session: "sess-fz", cost: 0.5 } }),
		logged({ runId: "f1", id: "z0", title: "Merged", role: "evaluator", end: ended(20), status: "closed", landed: true, wt: z0wt, handoff: { commit: "0123456789abcdef".repeat(2) + "01234567", acceptance: { changed: [{ id: "z0a", from: "open", to: "closed" }, { id: "z0b", from: "open", to: "closed" }], closed: 2, total: 3 } }, omp: { session: "sess-z0", cost: 1.25 }, model: "anthropic/claude-opus-5-5:high", tier: "heavy", tierP: 0.99 }),
	].join(""));
	const z0 = "0123456789abcdef".repeat(2) + "01234567", pubAt = "2026-01-01T00:00:00Z";
	zeta.put(`published/${z0}.json`, { sha: z0, branch: "roundhouse/z0", at: pubAt, remote: "origin", push: "pushed" });
	mkdirSync(join(zeta.dir, ".evidence/z0"), { recursive: true });
	writeFileSync(join(zeta.dir, ".evidence/z0/report.txt"), "ok\n");
	setProjects(zeta.dir);
	const pane = await shellIn(zeta.dir, ["session", "new", "work"]);
	running(zeta, { runId: "z1", id: "z1", title: "Zeta at work", tab: String(pane), wt: join(zeta.dir, ".worktrees/z1"), model: "anthropic/claude-sonnet-5-5:low", tier: "light", tierP: 1 });
	ctl("session", "switch", "Default");
	ctl("focus", "right");
	expect(ctl("state").focused.label).toStartWith("Roundhouse");
	ctl("close");
	await shellIn(zeta.dir, ["state"]);
	// only a real Tern draws the plugin's status segment, and runs its palette command from the focused pane's checkout
	if (!ctl("state").widgets?.shown) ctl("widgets", "classic");
	const line = () => texts(/\bwg-status-text\b/).join(" | ");
	await until("zeta's status line", () => /^zeta 1\/\d+ busy/.test(line()), 30_000, { why: () => `: it reads "${line()}"` });
	ctl("plugins", "run", "plugin.roundhouse.open-project");
	await until("zeta's mode", () => modeProject() === "zeta", 30_000);

	await showView("Sessions", "zeta");
	await until("zeta's session", () => modeProject() === "zeta" && shown().includes("Zeta at work"), 10_000);

	// Clicks go to a text's center in the block.
	const at = (text) => {
		const n = nodes(MAIN).find((n) => n.text === text);
		if (!n) throw new Error(`no "${text}" in the block`);
		return n;
	};
	const shows = (pane) => { const st = ctl("state"); return st.focused.id === pane && st.sessions.find((x) => x.current).name === "work"; };
	const backHome = async () => { ctl("session", "switch", "Default"); await until("the block again", () => block().includes("Zeta at work")); };

	// selecting the running session shows its card beside the table: its Show tab and Evidence buttons under the head
	// with their keys, then its facts and its agent with a timer that counts on between polls
	click(at("Zeta at work"));
	await until("z1's card", () => cardWith("Show tab") && has(cardWith("Show tab"), (n) => n.text === "Worktree"), 5_000);
	const card = () => cardWith("Show tab");
	const table = node((n) => /\bsf-table\b/.test(n.class ?? ""));
	expect(card().rect[0]).toBeGreaterThanOrEqual(table.rect[0] + table.rect[2]);
	const inCard = [];
	has(card(), (n) => { if (n.text) inCard.push(n.text.trim()); return false; });
	for (const t of ["Show tab", "Evidence", "Open issue"]) expect(inCard).toContain(t); // the action row under the head
	expect(expectTableColumns(card(), ["#", "Role", "Started", "Ran", "Outcome", "Cost"])).toBe(2); // the running attempt, then Total
	expectKvColumns(card());
	// a path span: its folder, then its name (the name node may follow later facts in the tree); under HOME, with ~
	expect(inCard).toContain("~/zeta/.worktrees/");
	const timer = () => { let t = null; has(card(), (n) => Boolean(/\bsf-agent\b/.test(n.class ?? "") && has(n, (c) => /\btime\b/.test(c.class ?? "") && (t = c.text)))); return t; };
	const seconds = (t) => t.split(/\s+/).reduce((sum, p) => sum + Number(p.slice(0, -1)) * { h: 3600, m: 60, s: 1 }[p.at(-1)], 0);
	await until("the agent's timer", () => timer(), 5_000);
	const first = seconds(timer());
	expect(first).toBeGreaterThanOrEqual(12 * 60);
	await until("the timer counting on", () => seconds(timer()) >= first + 2, 5_000);
	shot("running-session-card");
	// its agent waiting for input (kv agents and asked, as the window writes them): what it asked and the
	// answer field show in its card beside the table, not under its row; once it works again they go
	const asking = () => node((n) => /\bsf-card\b/.test(n.class ?? "") && has(n.children, (c) => c.text?.includes("Which colour should it be?")));
	setKv({ agents: { [pane]: "waiting_input" }, asked: { [pane]: "Which colour should it be?" } });
	await until("z1's answer field in its card", () => asking() && has(asking(), (n) => /\bsf-editor\b/.test(n.class ?? "")), 10_000);
	expect(asking().rect[0]).toBeGreaterThanOrEqual(table.rect[0] + table.rect[2]);
	expect(has(asking(), (n) => n.text === "Show tab")).toBe(true);
	shot("answer-field");
	setKv({ agents: {}, asked: {} });
	await until("the field gone", () => !asking() && cardWith("Show tab"), 10_000);
	click(at("Zeta at work"));
	// ↵, Show tab and a double-click show its tab
	ctl("key", "Enter");
	await until("↵ to show z1's tab in the work session", () => shows(pane), 5_000);
	await backHome();
	click(at("Show tab"));
	await until("Show tab to show z1's tab in the work session", () => shows(pane), 5_000);
	await backHome();
	click(at("Zeta at work"), "dblclick");
	await until("a double-click to show z1's tab in the work session", () => shows(pane), 5_000);
	await backHome();
	// Recent: the finished sessions at full width, newest first, beside the selected one's card
	await showView("Recent");
	await until("the finished sessions", () => block().includes("z0") && !shown().includes("Zeta at work"), 5_000);
	expect(cardsWithTables()).toBe(0);
	shot("dock");
	// The focused block's laid-out text nodes: each table also draws a hidden probe (sf-tbl-probe) of every column at
	// its intrinsic width, which these leave out.
	const laid = () => {
		const out = [];
		const walk = (n, on, keep) => {
			if (Array.isArray(n)) return n.forEach((c) => walk(c, on, keep));
			if (!n || typeof n !== "object" || /\bsf-tbl-probe\b/.test(n.class ?? "")) return;
			on ||= /\btn-pane\b/.test(n.class ?? "") && /\bon\b/.test(n.class);
			keep ||= on && MAIN.test(n.class ?? "");
			if (keep && n.text) out.push(n);
			walk(n.children, on, keep);
		};
		walk(ctl("tree").tree, false, false);
		return out;
	};
	const mine = () => laid().map((n) => n.text.trim());
	// Title takes the spare width; Issue a fixed five characters whatever its ids (core.js DOCK_W)
	const head = (t) => laid().filter((n) => n.text.trim() === t && /\bsf-tbl-h\b/.test(n.class)).at(-1).rect;
	const [issue, title] = ["Issue", "Title"].map(head);
	expect(issue[2]).toBeLessThan(140);
	expect(title[2]).toBeGreaterThan(issue[2] * 2);
	// a narrow block hides Criteria and Commit before Title
	ctl("resize", "2400", "900"); // the block is the window's right half, its table in the split's first pane
	await until("Criteria and Commit hidden", () => !mine().includes("Criteria") && !mine().includes("Commit"), 5_000);
	expect(mine()).toContain("Title");
	expect(mine()).toContain("Merged");
	shot("dock-narrow");
	ctl("resize", "7100", "900");
	await until("Commit back", () => mine().includes("Commit"), 5_000);
	click(at("z0"));
	await until("z0's card", () => cardWith("Outcome"), 5_000);
	expect(expectTableColumns(cardWith("Outcome"), ["#", "Role", "Started", "Ran", "Outcome", "Cost"])).toBe(3); // two attempts, then Total
	expectKvColumns(cardWith("Outcome"));
	shot("issue-history");
	ctl("key", "e");
	await until("e to open z0's evidence folder", () => texts().includes("report"), 5_000); // report.txt, its extension apart
	shot("evidence");

	ctl("close");
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await showView("Sessions");
	await until("the reopened block", () => block().includes("Zeta at work"), 10_000);
}, 120_000);

// pager's log holds 60 finished sessions: Recent shows 20 at a time, newest first (the pages, their keys and what a page
// change does to the selection are test/luau/cases-main-a.luau's); here the real range pager draws them and its arrows page.
test("Recent's range pager draws and its arrows page through the 60 finished sessions", async () => {
	const pager = repo("pager"), now = Date.now();
	pager.put("log.jsonl", Array.from({ length: 60 }, (_, i) => JSON.stringify({ runId: `o${i}`, id: `o${i}`, role: "generator", title: `Omega ${i}`, start: now - (62 - i) * 60_000, end: new Date(now - (60 - i) * 60_000).toISOString(), exit: 0, status: "open", labels: [], omp: null }) + "\n").join(""));
	setProjects(pager.dir);
	ctl("resize", "7100", "900"); // as the test before leaves it: room for the table and its pager beside the inspector
	await shellIn(pager.dir);
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await showView("Recent", "pager");
	const issues = () => nodes(MAIN).filter((n) => /\bsf-tbl-c\b/.test(n.class ?? "") && /^o\d+$/.test(n.text)).map((n) => n.text).join(" ");
	const page = (from) => Array.from({ length: 20 }, (_, i) => `o${59 - from - i}`).join(" ");
	const range = () => { const out = []; has(node((n) => /\bsf-pager-range\b/.test(n.class ?? "")), (n) => { if (n.text) out.push(n.text); return false; }); return out.join(" ").replace(/\s+/g, " "); };
	const step = (dir) => click(node((n) => /\bsf-pager-step\b/.test(n.class ?? "") && new RegExp(`\\b${dir}\\b`).test(n.class)));
	await until("Recent's first page", () => issues() === page(0), 10_000);
	expect(range()).toMatch(/^1\D+20\D+60\b/);
	shot("recent-page-1");
	step("next");
	await until("the second page", () => issues() === page(20) && /^21\D+40\D+60\b/.test(range()), 5_000);
	shot("recent-page-2");
	step("prev");
	await until("back to the first page", () => issues() === page(0) && /^1\D+20\D+60\b/.test(range()), 5_000);
}, 60_000);

// Eta runs two sessions, e1 and e2, each in a tab of the Tern session "agents" where a fake omp (a shell
// command named omp, typed into the tab's shell: serve lists only a typed omp as an agent, where Tern lists the
// loop's, its tab's program) waits for input: paused progress (OSC 9;4;4) is waiting_input
// to Tern. It logs each line it's given, and INT for the Ctrl-C that closes an open question.
test("palette: Answer waiting agent and Next waiting agent work on real waiting agents: Answer reaches the one picked (Tern's ask, interrupt and the pty), Next cycles through their tabs, the block's answer field delivers once through the window's route, and Add project opens the block with its picker", async () => {
	const eta = repo("eta");
	owner(eta, 2);
	board(eta, {});
	setProjects(eta.dir);
	const bin = join(tmp, "agent-bin");
	mkdirSync(bin, { recursive: true });
	writeFileSync(join(bin, "omp"), `#!/bin/sh\ntrap 'echo INT >> agent.log' INT\nprintf '\\033]9;4;4;0\\007'\nwhile :; do IFS= read -r line && echo "$line" >> agent.log; done\n`, { mode: 0o755 });
	onEnd(() => { // no agent waits after this: later tests' toasts stay theirs
		for (const f of ["r1", "r2"]) rmSync(eta.state(`runs/${f}.json`), { force: true });
		Bun.spawnSync(["pkill", "-f", join(bin, "omp")]);
	});
	const [a, b] = ["e1", "e2"].map((id) => { const d = join(eta.dir, id); mkdirSync(d); return d; });
	const paneA = await shellIn(a, ["session", "new", "agents"]);
	const paneB = await shellIn(b);
	running(eta, { runId: "r1", id: "e1", title: "Eta one", tab: String(paneA) });
	running(eta, { runId: "r2", id: "e2", role: "evaluator", title: "Eta two", tab: String(paneB) });
	ctl("session", "switch", "Default");
	// a session made after start-up stops open blocks from polling (see zeta's test): the key opens a new one
	ctl("key", "Control+Alt+Shift+r");
	await showView("Sessions", "eta"); // the opened block shows the Overview: eta's Project mode lists its sessions
	await until("the block's eta sessions", () => block().includes("Eta one") && block().includes("Eta two"), 10_000); // Title hides last
	expect(ctl("state").focused.label).toStartWith("Roundhouse");
	const home = ctl("state").focused.id;

	// The palette's rows for "Roundhouse": the match is drawn apart from the rest of a row's label, so a row
	// is all the text under its label. Which commands are offered when is test/luau/cases-main-a.luau's; here Tern asks.
	const toast = () => texts(/\btoast\b/).join(" | ");
	const paletteRows = () => {
		ctl("plugins", "run", "palette");
		ctl("type", '"Roundhouse"');
		const rows = nodes(/\btn-pal\b/).filter((n) => /\bck-label\b/.test(n.class ?? "")).map((n) => {
			const t = [];
			has(n, (c) => { if (c.text) t.push(c.text); return false; });
			return t.join(" ");
		});
		ctl("key", "Escape");
		return rows;
	};
	const offers = (rows, title) => rows.some((r) => r.includes(title));
	let rows = [];

	for (const [dir, pane] of [[a, paneA], [b, paneB]]) {
		ctl("session", "switch", "agents");
		ctl("plugins", "run", `goto_tab:${pane === paneA ? 1 : 2}`);
		await until(`the shell in ${dir}`, () => ctl("state").focused.id === pane, 5_000);
		ctl("type", JSON.stringify(`PATH=${bin}:$PATH; omp`));
		ctl("key", "Enter");
		await until(`omp running in ${dir}`, () => /\bomp\b/.test(JSON.stringify(ctl("state").focused.running ?? "")), 10_000);
	}
	ctl("session", "switch", "Default");
	await until("both agents waiting, as the palette shows", () => {
		rows = paletteRows();
		return offers(rows, "Answer waiting agent…") && offers(rows, "Next waiting agent");
	}, 20_000);
	ctl("plugins", "run", "palette");
	ctl("type", '"Roundhouse"');
	ctl("shot", "palette-waiting");
	ctl("key", "Escape");

	// Next waiting agent's key: the focused block's pane is newer than both, so e1's tab, then e2's, then e1's again.
	const shows = (pane) => { const st = ctl("state"); return st.focused.id === pane && st.sessions.find((x) => x.current).name === "agents"; };
	for (const [pane, what] of [[paneA, "e1's tab"], [paneB, "e2's tab"], [paneA, "e1's tab again"]]) {
		ctl("key", "Control+Alt+Shift+n");
		await until(`Next to show ${what}`, () => shows(pane), 5_000);
	}
	ctl("shot", "next-waiting");

	// Answer waiting agent: a pick of both, by issue and role under the project; e2's gets the answer.
	ctl("session", "switch", "Default");
	await until("the block again", () => ctl("state").focused.id === home, 5_000);
	ctl("plugins", "run", "plugin.roundhouse.answer");
	await until("the pick", () => texts().includes("e1 (generator)") && texts().includes("e2 (evaluator)"), 5_000);
	ctl("shot", "answer-pick");
	ctl("type", '"e2"');
	ctl("key", "Enter");
	await until("the answer prompt", () => JSON.stringify(ctl("tree")).includes("Answer e2's agent"), 5_000);
	ctl("type", '"Keep the old flag"');
	ctl("key", "Enter");
	await until("the answer toast", () => toast().includes("Answered e2's agent"), 5_000);
	const log = (dir) => (existsSync(join(dir, "agent.log")) ? readFileSync(join(dir, "agent.log"), "utf8") : "");
	await until("e2's agent to get it", () => log(b).includes("Keep the old flag") && log(b).includes("INT"), 20_000); // as e1's below: the answer crosses Tern's ask, interrupt and the pty
	expect(log(a)).toBe("");

	// The block's answer field: e1's answer goes once; then the block's main.ask, which a roundhouse://answer link
	// makes the window deliver, is gone, so the same link opened again (stale, or one in drawn text) delivers nothing.
	await showView("Sessions");
	const draft = () => { const n = node((x) => /\bsf-ed-text\b/.test(x.class ?? "")); return n ? n.text ?? "" : null; };
	let clicked = 0; // a click a redraw loses is repeated, as showView's
	await until("e1's answer field", () => {
		if (draft() === "") return true;
		const cell = cellOf("e1");
		if (cell && Date.now() - clicked > 1_000) { click(cell); clicked = Date.now(); }
		return false;
	}, 10_000);
	ctl("type", '"Use the block"');
	await until("the typed answer", () => draft() === "Use the block", 5_000);
	ctl("key", "Meta+Enter");
	await until("e1's agent to get it", () => log(a).includes("Use the block"), 20_000);
	await until("the draft gone", () => draft() !== "Use the block", 10_000);
	// main.ask as the window reads it (cx.session:surface, here through Carly's window Lua)
	ctl("carly", "open");
	ctl("carly", "lua", JSON.stringify(`local t = cx.session:surface(${home}, { root = "main.ask", max_chars = 64000 })
local s = if type(t) == "table" then tern.json.encode(t) else tostring(t)
return if string.find(s, "Use the block", 1, true) then "ask still there" else "no ask"`));
	ctl("carly", "last", JSON.stringify("no ask"));
	ctl("carly", "close");
	expect(log(a).split("\n").filter((l) => l === "Use the block")).toHaveLength(1);

	// Add project: the block opens with its picker.
	ctl("plugins", "run", "plugin.roundhouse.add");
	await until("the Add project picker", () => texts().includes("Other folder…"), 10_000);
	expect(ctl("state").focused.label).toStartWith("Roundhouse");
	ctl("shot", "add-project");
	ctl("key", "Escape");
	ctl("close");
}, 120_000);

// epsilon's loop (a shell standing in for it, which logs each SIGUSR2) has two issues waiting on you. What Needs you lists,
// the reply field's text and keys, and the replies' argv and answers are test/luau/cases-main-a.luau's cases; what stays here
// is real: the field's caret and native editing under a real pointer, a reply sent through a real `roundhouse reply` (kata's
// comment, its label, replied/<id>, the loop woken) and one whose label removal fails: the error shows, the draft stays and
// sending it again posts nothing twice.
test("a reply typed into the selected question's card goes out through a real roundhouse reply and wakes the loop; the field edits at a real caret; a failed one keeps its draft for a retry", async () => {
	const eps = repo("epsilon"), now = Date.now();
	const woke = join(eps.dir, "woke.log");
	const fakeLoop = Bun.spawn(["sh", "-c", `trap 'echo usr2 >> "$0"' USR2; while [ -d "\${0%/*}" ]; do sleep 0.1; done`, woke]); // ends with its repo
	try {
		eps.put("loop.lock/owner.json", { pid: fakeLoop.pid, protocol: 2, token: "t", slots: 1 });
		const asked = (id, body, mins, created) => ({ short_id: id, title: `Name the ${id} thing`, status: "open", labels: ["needs-human"], created_at: created, metadata: {}, comments: [{ author: "evaluator", body, created_at: new Date(now - mins * 60_000).toISOString() }] });
		const kataFile = join(eps.dir, "fake-kata.json"), kataLog = join(eps.dir, "fake-kata.log");
		writeFileSync(kataFile, JSON.stringify({ issues: { h1: asked("h1", "Which name should the parser use?", 7, "2026-01-01T00:00:00Z"), h2: asked("h2", "Keep the old flag?", 3, "2026-01-02T00:00:00Z") } }));
		const kata = () => JSON.parse(readFileSync(kataFile, "utf8")).issues;
		const calls = (re) => (existsSync(kataLog) ? readFileSync(kataLog, "utf8").split("\n").filter((l) => re.test(l)).length : 0);
		setProjects(eps.dir);
		await shellIn(eps.dir);
		ctl("plugins", "run", "plugin.roundhouse.loops");
		await showView("Needs you");
		await until("epsilon's waiting issues", () => block().includes("Which name should the parser use?"), 10_000);
		shot("waiting");

		const row = cellOf;
		const draft = () => { const n = node((x) => /\bsf-ed-text\b/.test(x.class ?? "")); return n ? n.text ?? "" : null; };
		// selecting h1 shows its card with its question and reply field, focused (its caret live)
		click(row("h1"));
		await until("h1's reply field", () => draft() === "");
		expectKvColumns(cardWith("Asked"));
		const one = (sel) => ctl("tree", sel).nodes[0];
		await until("the field focused", () => /\bfocused\b/.test(one(".sf-editor").class), 5_000);
		shot("bar-reply-field");
		// The block's native editing: a double-click selects a word and typing replaces only it; a click
		// places the caret, typing inserts there and Backspace deletes the character before it.
		const caretX = () => one(".sf-caret").rect[0];
		const typed = async (text, want) => { ctl("type", JSON.stringify(text)); await until(`the draft "${want}"`, () => draft() === want, 5_000).catch((e) => { throw new Error(`${e.message}; it reads "${draft()}"`); }); };
		await typed("Use the lnog", "Use the lnog");
		const wordEnd = caretX();
		await typed(" name", "Use the lnog name");
		const y = String(one(".sf-ed-text").rect[1] + 8);
		ctl("dblclick", String(wordEnd - 4), y);
		await until("lnog selected", () => one(".sf-ed-sel")?.text === "lnog", 5_000);
		await typed("short", "Use the short name");
		const shortEnd = caretX();
		const text = one(".sf-ed-text").rect;
		ctl("click", String(text[0] + text[2] - 4), y); // right of the line: the caret goes to its end
		await until("the caret at the end", () => caretX() > shortEnd + 10, 5_000);
		ctl("click", String(shortEnd - 1), y); // inside short's last letter, nearer its end
		await until("the caret after short", () => Math.abs(caretX() - shortEnd) < 1, 5_000);
		await typed("estX", "Use the shortestX name");
		ctl("key", "Backspace");
		await until("X deleted", () => draft() === "Use the shortest name", 5_000);
		shot("reply");
		// Send sits inside the reply editor, the one primary on screen, with no Send row of its own
		expect(sends()).toEqual({ all: 1, inEditor: 1 });
		expect(primaries()).toEqual([expect.stringContaining("Send")]);
		click(node((n) => /\bsf-btn-label\b/.test(n.class ?? "") && n.text === "Send"));
		let began = Date.now();
		await until("h1 to leave the list", () => !row("h1"), 5_000);
		const took = { replyLeavesList: Date.now() - began };
		expect(kata().h1.comments.at(-1)).toMatchObject({ author: "human", body: "Use the shortest name" });
		expect(kata().h1.labels).toEqual([]);
		expect(existsSync(eps.state("replied/h1"))).toBe(true); // the loop clears its counters from this
		await until("the loop woken", () => existsSync(woke) && readFileSync(woke, "utf8").includes("usr2"));

		// the label removal fails: the error shows and the draft stays; sending again posts nothing twice
		writeFileSync(join(eps.dir, "fail-label-rm"), "");
		click(row("h2"));
		await until("h2's reply field", () => draft() === "");
		expect(one(".sf-editor").class).toMatch(/\bfocused\b/);
		ctl("type", '"Drop it"');
		await until("the typed draft", () => draft() === "Drop it");
		ctl("key", "Meta+Enter");
		await until("the failure", () => shown().includes("removing needs-human failed"), 10_000);
		expect(shown()).toContain("kata: label rm failed");
		expect(draft()).toBe("Drop it");
		expect(block()).toContain("Name the h2 thing");
		shot("failed");
		unlinkSync(join(eps.dir, "fail-label-rm"));
		ctl("key", "Meta+Enter");
		began = Date.now();
		await until("h2 to leave the list", () => !row("h2"), 5_000);
		took.retryLeavesList = Date.now() - began;
		expect(calls(/^comment h2 /)).toBe(1);
		expect(kata().h2.comments.filter((c) => c.author === "human").map((c) => c.body)).toEqual(["Drop it"]);
		expect(kata().h2.labels).toEqual([]);
		shot("answered");
		if (process.env.TERN_SHOTS) writeFileSync(join(shots, "reply-took.json"), JSON.stringify(took, null, 2));
	} finally {
		fakeLoop.kill();
	}
}, 120_000);

// phi's loop has one issue waiting on you. What the block reports (cx:status: blocked for the question, an error naming the
// project for a failing main) is test/luau/cases-main-a.luau's "the block reports to Tern"; what is Tern's own stays here:
// its inbox gets an entry naming one issue for the block's pane (when it isn't the focused one), and its tab is busy, which
// is also what makes Tern ask before closing it. Answering clears that. A failing main is an error entry naming the project.
test("Tern's inbox and tab busy flag follow what the block reports: a question waiting on you as blocked until it's answered, a failing main as an error", async () => {
	const phi = repo("phi"), now = Date.now();
	ctl("plugins", "fixtures"); // loads the plugin when this test runs alone (-t), reloads it after the others
	const fakeLoop = Bun.spawn(["sh", "-c", `while [ -d "$0" ]; do sleep 0.1; done`, phi.dir]); // ends with its repo
	try {
		phi.put("loop.lock/owner.json", { pid: fakeLoop.pid, protocol: 2, token: "t", slots: 1 });
		const kataFile = join(phi.dir, "fake-kata.json");
		const asked = { short_id: "p1", title: "Name the p1 thing", status: "open", labels: ["needs-human"], created_at: "2026-01-01T00:00:00Z", metadata: {}, comments: [{ author: "evaluator", body: "Which name?", created_at: new Date(now - 60_000).toISOString() }] };
		const relabel = (labels) => writeFileSync(kataFile, JSON.stringify({ issues: { p1: { ...asked, labels } } }));
		relabel(["needs-human"]);
		setProjects(phi.dir);
		await shellIn(phi.dir);
		ctl("plugins", "run", "plugin.roundhouse.loops");
		const pane = ctl("state").focused.id;
		await shellIn(phi.dir); // the inbox lists what a block in the background reports, not the focused one
		const reported = () => ctl("state").inbox.entries.filter((e) => e.pane === pane).map((e) => `${e.kind}: ${e.detail}`);
		// every open block reports the same, so all the Roundhouse tabs agree on busy
		const busy = () => [...new Set(ctl("state").tabs.filter((t) => t.title.startsWith("Roundhouse")).map((t) => t.busy))];
		// the block's opening and its first poll: 20 s, as the palette test's first delivery wait, for a check that runs every plugin file at once
		await until("the question reported", () => reported().includes("waiting: 1 issue waits on your reply"), 20_000);
		expect(busy()).toEqual([true]);
		shot("status-blocked");
		relabel([]);
		await polls(2); // a poll that started after the label went
		await until("the question answered", () => busy().join() === "false", 10_000);
		phi.put("checks.json", { results: { [phi.sha]: { status: "fail", at: now } } });
		await polls(2); // `ctl state` in a tight loop starves the host's polls, so let two go first
		await until("the error reported", () => reported().includes("failed: phi: main fails its check"), 10_000);
		expect(busy()).toEqual([false]);
		shot("status-error");
	} finally {
		fakeLoop.kill();
	}
}, 120_000);

// Twenty-four listed projects, more rows than the block's height holds: the table scrolls on its own between the
// tabs and the bar, and the head row, stats strip, tabs and bar (the key hints at the block's bottom) stay put. What the
// plugin puts in the head row, stats strip and bar is test/luau/cases-main-b.luau's; here Tern lays it out: Add project
// at the head row's right on the title's line, the stats strip under it and above the first row. The first runs a loop,
// so the bar has keys to name.
test("the head row's Add project sits at its right on the title's line, the stats strip under it; the head, stats, key hints and an open confirm strip stay put while the table scrolls", async () => {
	ctl("plugins", "fixtures"); // loads the plugin when this test runs alone (-t)
	const many = Array.from({ length: 24 }, (_, i) => repo(`many${String(i).padStart(2, "0")}`));
	owner(many[0], 1);
	board(many[0], {});
	running(many[0], { runId: "m1", id: "m1", title: "Many at work" });
	setProjects(...many.map((r) => r.dir));
	ctl("resize", "2900", "700");
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await showView("Projects");
	// The focused block (other tests' blocks stay open beside it): its regions' boxes, the texts that show
	// inside its main region's box and its bar's, the head row's title and Add project, a stats tile's label.
	const find = (root, ok) => { let f = null; has(root, (n) => Boolean(!f && ok(n) && (f = n))); return f; };
	const cls = (c) => (n) => new RegExp(`\\b${c}\\b`).test(n.class ?? "");
	const view = () => {
		const pane = find(ctl("tree").tree, (n) => cls("tn-pane")(n) && cls("on")(n));
		const main = find(pane, cls("sf-main")), dock = find(pane, cls("sf-dock"));
		if (!main || !dock) return null;
		const at = (text) => find(main, (n) => n.text?.trim() === text)?.rect;
		return { main: main.rect, dock: dock.rect, cards: shownIn(main), bar: shownIn(dock).join(" ").replace(/\s+/g, " ").trim(),
			add: find(main, isButton("Add project"))?.rect, title: at("Roundhouse"), busy: at("Busy"), first: at("many00") };
	};
	const bottom = (r) => r[1] + r[3], middle = (r) => r[1] + r[3] / 2;
	const hints = "↑↓ select P pause / resume S stop ⇧S stop now ⇥ views"; // keycaps draw in capitals
	await until("the cards and the bar's keys", () => view()?.cards.includes("many00") && view().bar === hints, 10_000);
	const v = view();
	expect(v.cards).not.toContain("many23"); // below the fold
	expect(v.dock[1]).toBeGreaterThanOrEqual(bottom(v.main) - 1); // the bar sits under the cards
	// the head row: Add project at its right, on the title's line
	expect(v.add[0]).toBeGreaterThan(v.title[0] + v.title[2]);
	expect(Math.abs(middle(v.add) - middle(v.title))).toBeLessThan(v.add[3]);
	// the stats strip: under the head row, above the first card
	expect(v.busy[1]).toBeGreaterThanOrEqual(bottom(v.add));
	expect(bottom(v.busy)).toBeLessThanOrEqual(v.first[1]);
	shot("head-stats");
	// A wheel goes where the pointer is: aim at the table's pane (the split's left one; the block's centre can fall on the
	// inspector's) on every try, so a hover that went stale under load can't leave it scrolling nothing.
	const aim = () => { const m = view().main; ctl("move", String(m[0] + m[2] / 4), String(m[1] + m[3] / 2)); };
	await until("the last row scrolled into view", () => { aim(); ctl("wheel", "0", "400"); return view().cards.includes("many23"); }, 10_000);
	const after = view();
	expect(after.cards).not.toContain("many00"); // the table's first rows scrolled out
	for (const t of ["Blocked", "Roundhouse"]) expect(after.cards).toContain(t);
	expect([after.title, after.busy, after.dock, after.bar]).toEqual([v.title, v.busy, v.dock, hints]); // the head, stats and bar didn't move
	shot("bar-scrolled");
	// s opens many00's Stop strip in the dock while the table is scrolled down; scrolling back leaves
	// the strip where it is, above the key legend; Esc closes it
	ctl("type", '"s"');
	await until("the strip in the dock", () => view().bar.startsWith("Stop many00's loop?"), 5_000);
	const asking = view();
	expect(asking.cards).not.toContain("many00");
	expect(asking.bar).toContain("Let them finish");
	expect(asking.bar.endsWith(hints)).toBe(true); // the key legend under it
	shot("strip-scrolled");
	await until("the first rows back in view", () => { aim(); ctl("wheel", "0", "-400"); return view().cards.includes("many00"); }, 10_000)
		.catch((e) => { throw new Error(`${e.message}; the block shows ${JSON.stringify({ ...view(), asking, before: v, panes: ctl("state").panes.length })}`); });
	expect([view().dock, view().bar]).toEqual([asking.dock, asking.bar]);
	shot("strip-top");
	ctl("key", "Escape");
	await until("the strip gone", () => view().bar === hints, 5_000);
	ctl("close");
	setProjects();
	ctl("resize", "3600", "900");
}, 60_000);

// One project with thirty sessions, more rows than the block's height holds, the first wanting approval so Needs you lists
// it, and twelve finished attempts at the first one's issue in its log: Recent lists them and the first session's card lists
// each, taller than the block. Each view with an inspector (Sessions, Needs you, Projects, Recent) is a split, the table's
// pane beside the inspector's, both from under the tabs to the bar: the empty state sits in the inspector's middle while
// nothing is selected, a selected row's card takes its place with the panes where they were and its content as far from its
// pane's top edge as from its left. The table and the card each scroll on their own; the head row, stats, tabs, toolbar and
// bar never move, and the block doesn't scroll. What the empty state and the card say, and the card's buttons, are
// test/luau/cases-main-b.luau's.
test("the inspector's pane beside the table's, full height, holding the empty state while nothing is selected and the row's card with even padding once one is; only the table and the inspector scroll", async () => {
	const ins = repo("inspect"), now = Date.now();
	const two = (i) => String(i).padStart(2, "0");
	owner(ins, 30);
	board(ins, { alerts: { s00: "approval" } });
	// distinct starts, so the table lists them in order (equal ones fall back to the directory's order)
	for (let i = 0; i < 30; i++) running(ins, { runId: `s${two(i)}`, id: `i${two(i)}`, title: `Inspect ${two(i)}`, start: now - (12 * 60 + 30 - i) * 1000 });
	ins.put("log.jsonl", Array.from({ length: 12 }, (_, i) => JSON.stringify({
		runId: `f${two(i)}`, id: "i00", title: "Inspect 00", role: i % 2 ? "evaluator" : "generator", start: now - (130 - 10 * i) * 60_000,
		end: new Date(now - (125 - 10 * i) * 60_000).toISOString(), exit: 0, status: "open", labels: ["needs-work"], landed: false, notes: [],
		handoff: { reported: { commit: "e".repeat(40), acceptance: ["c1", "c2"], evidence: [`.evidence/i00/run${i}.txt`], blocker: null }, acceptance: { changed: [], closed: 0, total: 2 } },
		omp: { session: `sess-${i}`, cost: 0.25 },
	}) + "\n").join(""));
	setProjects(ins.dir);
	ctl("resize", "5800", "800"); // room for the tables' fixed-width columns in their pane beside the inspector's: earlier tests' blocks stay open beside this one
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await until("the overview's inspect row", () => activeView() === "Projects" && projectRow("inspect"), 10_000);
	// the focused block's boxes: its main region and bar, the view's table (its scroll; the split's pane once a card
	// shows) and inspector (the split's other pane), the card's head (its title) and its action row (the buttons
	// sharing the first button's line), and where a text shows
	const box = () => {
		const all = focusedNodes(), cls = (c) => (n) => new RegExp(`\\b${c}\\b`).test(n.class ?? "");
		const main = all.find(cls("sf-main")), dock = all.find(cls("sf-dock")), card = all.find(cls("sf-card"));
		const scrolls = all.filter(cls("sf-scroll")), panes = all.filter(cls("sf-split-pane"));
		const holds = (c) => (n) => has(n, cls(c));
		const head = card && card.children.find(cls("sf-card-head"));
		const inHead = head ? [...head.children].filter((n) => (cls("sf-head")(n) || cls("sf-card-end")(n)) && !cls("sf-hidden")(n) && n.rect[3] > 0) : [];
		const tabsBottom = Math.max(...all.filter(isTab).map((n) => n.rect[1] + n.rect[3]));
		const node_ = (n, c) => { let found = n; has(n, (x) => cls(c)(x) && (found = x)); return found; }; // the descendant with class c (the label, apart from its keycap)
		const buttons = [];
		if (card) has(card, (n) => { if (cls("sf-button")(n)) buttons.push(n); return false; });
		const first = buttons[0];
		const actions = first && head ? { gap: first.rect[1] - (head.rect[1] + head.rect[3]), left: first.rect[0] - card.rect[0], height: first.rect[3],
			row: buttons.filter((n) => n.rect[1] === first.rect[1]).map((n) => textOf(node_(n, "sf-btn-label"))) } : null;
		return {
			main: main.rect, dock: dock.rect, tabsBottom, card: card?.rect ?? null, actions,
			list: (panes.find(holds("sf-table")) ?? scrolls.find(holds("sf-table")))?.rect, side: panes.find((n) => !holds("sf-table")(n) || holds("sf-card")(n))?.rect ?? null,
			content: inHead.length ? [Math.min(...inHead.map((n) => n.rect[0])), Math.min(...inHead.map((n) => n.rect[1]))] : null,
			shown: shownIn(main), at: (t) => all.find((n) => n.text === t)?.rect ?? null,
		};
	};
	const pick = (t) => click(focusedNodes().find((n) => n.text === t));
	// Projects first: the Overview opens with nothing selected, where coming back from a Project mode selects its project's row
	const variants = [["Projects", "inspect", "projects", "No project selected"], ["Sessions", "Inspect 01", "sessions", "No session selected"], ["Needs you", "i00", "needs-you", "Nothing selected"], ["Recent", "Inspect 00", "recent", "No session selected"]];
	const bottoms = [], rows = {};
	for (const [view, row, name, nothing] of variants) {
		await showView(view, view === "Projects" ? null : "inspect");
		await until(`${view}'s rows`, () => box().shown.includes(row), 10_000);
		// nothing selected: no card, but the inspector's pane all the same, an empty state in its middle saying so
		let b = box();
		const none = b, mid = (r, i) => r[i] + r[i + 2] / 2, title = b.at(nothing);
		expect(b.card).toBe(null);
		for (const i of [0, 1]) expect(Math.abs(mid(title, i) - mid(b.side, i))).toBeLessThan(b.side[i + 2] / 4);
		ctl("wait", "300"); // the empty state fades in
		shot(`inspector-none-${name}`);
		// a row selected: the view is a split, the table's pane beside the inspector's, both from under the tabs
		// to the bar whatever the card's content (a card longer than its pane scrolls inside it); the card's head
		// content as far below the pane's top edge as right of its left one
		pick(row);
		await until(`${view}'s card`, () => box().card !== null, 5_000);
		await polls(1); // a poll can redraw the card's content; its box stays
		b = box();
		expect([b.list, b.side]).toEqual([none.list, none.side]); // the panes are where they were: only the inspector's content changed
		const end = (r) => r[1] + r[3];
		expect(b.list[0] + b.list[2]).toBeLessThanOrEqual(b.side[0]);
		expect(b.side[0] + b.side[2]).toBeLessThanOrEqual(b.main[0] + b.main[2]);
		expect([b.list[1], end(b.list)]).toEqual([b.side[1], end(b.side)]);
		expect(b.card[0]).toBeGreaterThanOrEqual(b.side[0]);
		expect(b.card[1]).toBeGreaterThanOrEqual(b.side[1]);
		expect(b.side[1]).toBeGreaterThanOrEqual(b.tabsBottom);
		expect(b.side[1] - b.tabsBottom).toBeLessThan(24);
		expect(b.dock[1]).toBeGreaterThanOrEqual(end(b.side));
		expect(b.dock[1] - end(b.side)).toBeLessThan(24);
		expect(Math.abs((b.content[1] - b.side[1]) - (b.content[0] - b.side[0]))).toBeLessThanOrEqual(1);
		bottoms.push(end(b.side));
		rows[name] = b.actions;
		shot(`inspector-${name}`);
	}
	expect(new Set(bottoms).size).toBe(1); // every variant reaches the same bar, long or short
	// one action row in every variant: directly under the head, at the same offsets and button height (its buttons and
	// their order are test/luau/cases-main-b.luau's)
	for (const r of Object.values(rows)) for (const k of ["gap", "left", "height"]) expect(Math.abs(r[k] - rows.sessions[k])).toBeLessThanOrEqual(1);

	// Sessions with the first session selected: its card (twelve attempts) is taller than the view, and so is the
	// table (thirty rows). The wheel over the table moves only its rows; over the card, only the card; over the
	// head row, nothing.
	await showView("Sessions", "inspect");
	pick("Inspect 00");
	const selectedRow = () => focusedNodes().find((n) => n.role === "row" && n["aria-selected"] === "true");
	await until("i00's row selected", () => selectedRow() && has(selectedRow(), (n) => n.text === "Inspect 00") && box().card !== null, 5_000);
	await Bun.sleep(300); // its card drawn
	const still = (b) => [b.at("Roundhouse"), b.tabsBottom, b.dock, b.main, b.list, b.side]; // no stats strip in a project's mode; its card's own texts scroll with the card
	const before = box();
	const head = (b) => b.content[1];
	expect(before.shown).not.toContain("Inspect 29");
	ctl("move", String(before.list[0] + before.list[2] / 2), String(before.list[1] + before.list[3] / 2));
	await until("the table's last rows", () => { ctl("wheel", "0", "400"); return box().shown.includes("Inspect 29"); }, 10_000);
	const scrolled = box();
	expect(scrolled.shown).not.toContain("Inspect 01");
	expect(head(scrolled)).toBe(head(before)); // the card stayed
	expect(still(scrolled)).toEqual(still(before));
	shot("inspector-table-scrolled");
	ctl("move", String(before.side[0] + before.side[2] / 2), String(before.side[1] + before.side[3] / 2));
	await until("the card scrolled", () => { ctl("wheel", "0", "400"); return head(box()) < before.side[1]; }, 10_000);
	const carded = box();
	expect(carded.at("Inspect 29")).toEqual(scrolled.at("Inspect 29")); // the table stayed
	expect(still(carded)).toEqual(still(before));
	shot("inspector-card-scrolled");
	// a sideways wheel over the card moves nothing: the inspector never scrolls sideways
	for (let i = 0; i < 3; i++) ctl("wheel", "400", "0");
	ctl("wait", "300"); // frames drawn after the wheel
	expect([box().content[0], box().card[0]]).toEqual([carded.content[0], carded.card[0]]);
	const top = before.at("Roundhouse");
	ctl("move", String(top[0] + top[2] / 2), String(top[1] + top[3] / 2));
	ctl("wheel", "0", "400");
	ctl("wait", "300");
	const atHead = box();
	expect([still(atHead), head(atHead), atHead.at("Inspect 29")]).toEqual([still(before), head(carded), carded.at("Inspect 29")]);
	// the inspector keeps its size whatever the block's: a wider block widens only the table
	for (const w of ["7000", "4600"]) {
		ctl("resize", w, "800");
		await until(`the block at ${w}`, () => box().main[2] !== before.main[2], 5_000);
		const b = box();
		expect(b.side[2]).toBe(before.side[2]);
		expect(b.list[2]).not.toBe(before.list[2]);
	}
	// a narrow block stacks it under the table, the table as wide, at one height whatever the block's
	const stacked = [];
	for (const h of ["800", "1000"]) {
		ctl("resize", "1500", h);
		await until(`stacked at ${h}`, () => { const b = box(); return b.side && b.side[1] > b.list[1]; }, 5_000);
		await Bun.sleep(300);
		const b = box();
		expect([b.side[0], b.side[2]]).toEqual([b.list[0], b.list[2]]);
		expect(b.side[1]).toBeGreaterThanOrEqual(b.list[1] + b.list[3]);
		stacked.push(b.side[3]);
	}
	expect(stacked[0]).toBe(stacked[1]);
	shot("inspector-stacked");
	ctl("close");
	setProjects();
	ctl("resize", "3600", "900");
}, 90_000);

// roundhouse#a9s9: Tern hides a table's lowest-priority columns until its estimates of their widths fit, and reads
// those from the cells' text. One loop with a running session, a blocked run, a finished one and a feed entry, every
// text of a poll as long as that poll says: at one width each table keeps its columns, and their widths, poll after
// poll; only the block's width and the inspector change which show.
// What the plugin declares (each table's columns and priorities, the order narrowing hides them in, a cut cell's whole text) is
// test/luau/cases-main-b.luau's; this is Tern's reading of it: the columns it shows and their widths.
test("columns stay put while the data changes: Tern keeps each table's columns at one width as texts grow and shrink; narrowing hides them in priority order, widening brings them back, the inspector too", async () => {
	const col = repo("columns"), now = Date.now();
	owner(col, 3);
	board(col, {});
	// one poll's data: each text starts with tag and is n characters long; returns the model and event texts
	const write = (tag, n) => {
		const t = (what) => `${tag} ${what} ${"lorem ipsum dolor sit amet ".repeat(8)}`.slice(0, Math.max(n, tag.length + what.length + 1)).trim();
		const model = t("model").replaceAll(" ", "-");
		running(col, { runId: "c1", id: "c1", title: t("title"), model: `anthropic/${model}`, start: now - 5 * 60_000 });
		running(col, { runId: "c2", id: "c2", title: t("blocked"), state: "blocked", reason: t("reason"), start: now - 60_000 });
		col.put("feed.jsonl", JSON.stringify({ time: new Date(now - 60_000).toISOString(), level: "info", issue: "c1", text: t("event") }) + "\n");
		col.put("log.jsonl", JSON.stringify({ runId: "d1", id: "d1", title: t("done"), role: "generator", model: `anthropic/${model}`, start: now - 40 * 60_000, end: new Date(now - 30 * 60_000).toISOString(), exit: 0, status: "open", labels: ["needs-review"], landed: false, notes: [], omp: null }) + "\n");
		return { model, event: t("event") };
	};
	// the focused block's table: [head, width] of each column it shows (a table's hidden probe left out)
	const columns = () => {
		const tbl = focusedNodes().find((n) => classed(n, "sf-tbl") && !classed(n, "sf-tbl-probe"));
		return tbl ? within(tbl, "sf-tbl-h").filter((n) => n.rect[2] > 0).map((n) => [n.text?.trim() || within(n, "sf-tbl-t")[0]?.text?.trim() || "", Math.round(n.rect[2])]) : [];
	};
	const colHeads = () => columns().map(([h]) => h);
	// a read that holds across two reads 300 ms apart: the view drawn after a poll or a resize
	const settled = async (what, read) => {
		let last = JSON.stringify(read());
		await until(what, async () => {
			await Bun.sleep(300);
			const next = JSON.stringify(read());
			const held = next === last && next !== "[]";
			last = next;
			return held;
		}, 10_000, { every: 0 });
		return JSON.parse(last);
	};
	const shows = (tag) => shown().split("\n").some((t) => t.trim().startsWith(`${tag} `));
	const VIEWS = ["Sessions", "Needs you", "Recent", "Feed"];
	// Needs you's and Feed's Issue grow beside Reason or Text (roundhouse#rgz5): Tern splits the spare width between the
	// two by their text, a pixel or two either way from poll to poll; which columns show and every other width stay put
	const SHARED = { "Needs you": ["Issue", "Reason"], Feed: ["Issue", "Text"] };
	const unsplit = (view, cols) => cols.map(([h, w]) => [h, SHARED[view]?.includes(h) ? "grow" : w]);
	// each view's columns once a poll has read what wrote tag (Sessions' Title, which hides last, shows it; in the other
	// views the column holding it may be hidden)
	const read = async (tag) => {
		await showView("Sessions", "columns");
		await until(`Sessions with ${tag}`, () => shows(tag), 10_000);
		await polls(1);
		const out = {};
		for (const view of VIEWS) {
			await showView(view);
			out[view] = unsplit(view, await settled(`${view}'s columns`, columns));
		}
		return out;
	};
	write("p0", 5);
	setProjects(col.dir);
	ctl("resize", "2900", "900");
	// fixtures loads the plugin when this test runs alone (-t) and reloads it after the others; one run, then a patient
	// wait: a run retried while a slow machine is still opening the first block leaves two (the next tests see both)
	ctl("plugins", "fixtures");
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await until("the block", () => ctl("state").focused.label.startsWith("Roundhouse"), 10_000);
	// roundhouse#s1b2: texts of 5, 90, 5 and 40 characters, the same columns at the same widths every poll
	const first = await read("p0");
	expect(first.Sessions.length).toBeLessThan(8); // a width that hides some: one where they could flap
	shot("columns-short");
	for (const [tag, n] of [["p1", 90], ["p2", 5], ["p3", 40]]) {
		write(tag, n);
		expect(await read(tag)).toEqual(first);
		if (tag === "p1") shot("columns-long");
	}

	// roundhouse#yed9: narrowing hides Sessions' columns in priority order (host.luau's COLS: the lowest first, the later of a
	// tie first), widening brings them back as they went
	await showView("Sessions", "columns");
	const order = ["Role", "Activity", "Model", "Cost", "Time", "Issue", "State", "Title"];
	const all = ["State", "Role", "Model", "Issue", "Title", "Activity", "Time", "Cost"];
	const mainWidth = () => focusedNodes().find((n) => classed(n, "sf-main"))?.rect[2];
	const at = async (w) => {
		const was = mainWidth();
		ctl("resize", String(w), "900");
		await until(`the block at ${w}`, () => mainWidth() !== was, 5_000);
		const seen = await settled(`Sessions at ${w}`, colHeads);
		const hidden = all.filter((h) => !seen.includes(h));
		expect([w, hidden.sort()]).toEqual([w, order.slice(0, hidden.length).sort()]);
		return seen;
	};
	// (earlier tests' blocks may share the window: 9700 leaves this one's table, in its pane beside the inspector's,
	// room for every column)
	const down = [];
	for (const w of [9700, 5800, 3900, 2900, 2300]) {
		down.push(await at(w));
		if (w !== 9700) continue;
		expect(down[0]).toEqual(all);
		shot("columns-wide");
	}
	expect(new Set(down.map((s) => s.length)).size).toBeGreaterThan(2); // the widths did hide columns
	shot("columns-narrow");
	const up = [];
	for (const w of [2900, 3900, 5800, 9700]) up.push(await at(w));
	expect(up).toEqual(down.slice(0, -1).reverse());

	// roundhouse#yed9: the inspector's pane is there whether a row is selected or not, so selecting one changes no column and
	// clearing it none; while its card shows, polls with longer and shorter texts leave them as they are
	await at(3900);
	const open = await settled("Sessions at 3900", columns);
	click(focusedNodes().find((n) => n.text?.trim().startsWith("p3 title")));
	await until("c1's card", () => focusedNodes().some((n) => classed(n, "sf-card")), 5_000);
	const inspected = await settled("Sessions beside the card", columns);
	expect(inspected).toEqual(open);
	expect(all.filter((h) => !inspected.map(([x]) => x).includes(h)).sort()).toEqual(order.slice(0, all.length - inspected.length).sort());
	for (const [tag, n] of [["p4", 90], ["p5", 5]]) {
		write(tag, n);
		await until(`Sessions with ${tag}`, () => shows(tag), 10_000);
		expect(await settled("Sessions beside the inspector", columns)).toEqual(inspected);
	}
	shot("columns-inspector");
	// c1 ends: its row goes and its card with it; the table keeps its columns, though its rows changed
	rmSync(col.state("runs/c1.json"));
	await until("no card", () => !focusedNodes().some((n) => classed(n, "sf-card")), 5_000);
	expect(await settled("Sessions without the inspector", columns)).toEqual(open);
	ctl("close");
	setProjects();
	ctl("resize", "2200", "900");
}, 120_000);
