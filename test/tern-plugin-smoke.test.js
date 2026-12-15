// What only a real Tern shows of the plugin, in the full check's one Tern (test/tern-harness.js: one `tern daemon`, one
// `tern serve`): the installed copy loads and finds its tool, and the block draws each of its pages, shot at an
// ordinary, an intermediate and a narrow width, reached through the rail (ordinary, intermediate) or the dropdown that
// stands in for it (narrow), with no head-row, rail or confirm-modal control clipped (a head row too wide for its block
// once pushed Add project off its right edge, where no click reaches it), and what the views' own widths reflow
// (styles.css's @container rules) whole. What a view shows and what a control runs are the Luau cases'
// (test/luau/cases-*.luau). Its tests run in order and share one window.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { activeView, board, classed, ctl, ends, jump, onEnd, owner, place, plugin, project, railItems, repo, run, running, setNav, setProjects, shot, shown, showView, start, stop, test, until, within } from "./tern-harness.js";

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

// The focused block's regions: its main region, the page's head row and the rail (null in a narrow block) in it, and
// its dock (the bar). `tree SEL` lists a match without its children: the node is
// the full tree's with the same class and rect.
const regions = () => {
	const pane = within(ctl("tree").tree, "tn-pane").find((n) => classed(n, "on"));
	const main = within(pane, "sf-main")[0], dock = within(pane, "sf-dock")[0];
	if (!main?.children?.length || !dock) throw new Error("the focused pane shows no Roundhouse block");
	const byId = (id) => {
		const [hit] = ctl("tree", `[data-id='${id}']`).nodes;
		if (!hit) return null;
		const all = [];
		const walk = (n) => { all.push(n); (n.children ?? []).forEach(walk); };
		walk(main);
		return all.find((n) => n.class === hit.class && String(n.rect) === String(hit.rect)) ?? null;
	};
	// Each selector starts another tern ctl process. Read only the regions this assertion needs.
	return {
		main, dock,
		get head() { return byId("main.frame.page.head"); },
		get rail() { return byId("main.frame.rail"); },
		get answer() { return byId("main.frame.page.needs.split.answer"); },
		get issuesHead() { return byId("main.frame.page.issues.head"); },
		get issuesList() { return byId("main.frame.page.issues.list"); },
		get boardCols() { return byId("main.frame.page.board.cols"); },
	};
};
const inside = (r, box) => r[0] >= box[0] - 0.5 && r[1] >= box[1] - 0.5 && r[0] + r[2] <= box[0] + box[2] + 0.5 && r[1] + r[3] <= box[1] + box[3] + 0.5;
// The Sessions page's cards (host.luau's sessionRow, running and finished), from the full tree: each a column of two
// lines, its parts side by side in each.
const sessionRows = () => {
	const { main } = regions(), all = [];
	const walk = (n) => { all.push(n); (n.children ?? []).forEach(walk); };
	walk(main);
	const hits = ctl("tree", "[data-role='roundhouse.row'], [data-role='roundhouse.picked'], [data-role='roundhouse.slot']").nodes;
	return hits.map((h) => all.find((n) => n.class === h.class && String(n.rect) === String(h.rect))).filter((n) => n && classed(n, "sf-col"));
};
// A card's head-line parts by name: its title (the first part after the glyph, id and badges) and its model (the one
// reading `<name>:high`).
const cardParts = (r) => {
	const cells = r.children?.[0]?.children ?? [];
	return { title: cells.slice(2).find((c) => !classed(c, "sf-badge")), model: cells.find((c) => /:high$/.test(textOf(c))) };
};
// The width each model name takes when nothing cuts it (the ordinary width's), to tell a cut one at a narrower width.
const naturalModel = {};
// Each card wholly inside the main region, its parts inside it and none overlapping the next on its line (a narrow
// Sessions view wraps a card's head line: its title on a line of its own, its model, cost and timer on the next); the
// cards all the same height; the second line starting at the card's content edge, at the first line's x; the model
// name whole whenever the card has the room (the ordinary width) and cut only once the title is down to its minimum, 64 px.
const rowFaults = (width) => {
	const { main } = regions(), out = [], rows = sessionRows();
	const right = (c) => c.rect[0] + c.rect[2];
	for (const r of rows) {
		if (!inside(r.rect, main.rect)) out.push(`session card at ${r.rect} outside ${main.rect}`);
		const [head, now] = r.children ?? [];
		if (!head || !now) { out.push(`a card of ${r.children?.length ?? 0} lines: ${textOf(r)}`); continue; }
		for (const line of [head, now]) {
			const cells = line.children ?? [];
			cells.forEach((c, i) => {
				if (!inside(c.rect, r.rect)) out.push(`${textOf(c) || c.class} at ${c.rect} outside its card ${r.rect}`);
				const prev = cells[i - 1], sameLine = prev && Math.abs(prev.rect[1] - c.rect[1]) < c.rect[3] / 2;
				if (sameLine && right(prev) > c.rect[0] + 0.5) out.push(`${textOf(prev) || "a part"} overlaps the next in ${textOf(r)}`);
			});
		}
		if (Math.abs(head.children[0].rect[0] - now.children[0].rect[0]) > 0.5) out.push(`${textOf(r)}: its second line starts at ${now.children[0].rect[0]}, its first at ${head.children[0].rect[0]}`);
		const { title, model } = cardParts(r);
		if (!title || !model) { out.push(`${textOf(r)}: no title or no model part`); continue; }
		const name = textOf(model);
		if (width === "ordinary") naturalModel[name] = model.rect[2];
		else if (naturalModel[name] !== undefined && model.rect[2] < naturalModel[name] - 0.5 && title.rect[2] > 64.5) out.push(`${textOf(r)}: its model is cut (${model.rect[2]} of ${naturalModel[name]} px) while its title still has ${title.rect[2]} px`);
	}
	const [first] = rows;
	for (const r of rows.slice(1)) if (Math.abs(r.rect[3] - first.rect[3]) > 0.5) out.push(`${textOf(r)} is ${r.rect[3]} tall, ${textOf(first)} ${first.rect[3]}`);
	return out;
};
// The Issues tab's elements with data-role role (host.luau's issuesView: an issue's row, its children's col, its badge's
// and id's cells), each with its rect and text; a role is one of a node's marks (data-role holds a list of them).
const byRole = (role) => ctl("tree", `[data-role~='${role}']`).nodes ?? [];
const issueRows = () => [...byRole("roundhouse.issue"), ...byRole("roundhouse.issue-picked")].sort((x, y) => x.rect[1] - y.rect[1]);
// The Issues tab: its head row's controls (the filter field, the sort, the status, Hide / Last 3 days) and its tree's
// rows, each wholly inside the main region with its status badge and id chip inside it; the badges at one x and
// width at every depth (the id chip sits after the chevron, so it follows the indent); each open parent's guide (its children's col, whose left border styles.css draws) starting at
// its row and running to its last child's row, deeper ones indented further.
const issueFaults = () => {
	const { main, issuesHead, issuesList } = regions(), out = [];
	if (!issuesHead || !issuesList) return ["no Issues head row or list"];
	for (const c of [...(issuesHead.children ?? []), ...within(issuesHead, "sf-tab")]) if (!inside(c.rect, main.rect)) out.push(`Issues control ${textOf(c) || c.class} at ${c.rect} outside ${main.rect}`);
	const rows = issueRows(), cells = (role) => byRole(role).filter((c) => rows.some((r) => inside(c.rect, r.rect)));
	if (rows.length < 5) out.push(`${rows.length} Issues rows drawn`);
	for (const r of rows) {
		if (!inside(r.rect, main.rect)) out.push(`Issues row ${textOf(r)} at ${r.rect} outside ${main.rect}`);
		// the chevron, the badge and the id whole inside their row: none clipped
		for (const c of [...within(r, "sf-button"), ...within(r, "sf-badge")]) if (!inside(c.rect, r.rect)) out.push(`${textOf(c) || c.class} at ${c.rect} outside its row ${textOf(r)} at ${r.rect}`);
	}
	// every row has its badge, at one x and width at every depth; the ids are all drawn or, in a block too narrow for them, none
	const ids = cells("roundhouse.id").length;
	if (ids !== 0 && ids !== rows.length) out.push(`${ids} ids for ${rows.length} rows`);
	const cs = byRole("roundhouse.status");
	if (cells("roundhouse.status").length !== rows.length || cs.length !== rows.length) out.push(`${cs.length} roundhouse.status cells for ${rows.length} rows, ${cells("roundhouse.status").length} inside one`);
	for (const c of cs) if (Math.abs(c.rect[0] - cs[0].rect[0]) > 0.5 || Math.abs(c.rect[2] - cs[0].rect[2]) > 0.5) out.push(`roundhouse.status ${textOf(c)} at ${c.rect}, not lined up with ${cs[0].rect}`);
	const kids = byRole("roundhouse.kids");
	if (kids.length < 2) out.push(`${kids.length} open parents' guides drawn`);
	for (const k of kids) {
		const above = rows.filter((r) => r.rect[1] + r.rect[3] <= k.rect[1] + 0.5).at(-1), under = rows.filter((r) => inside(r.rect, k.rect));
		if (!above || k.rect[1] - (above.rect[1] + above.rect[3]) > 2) out.push(`a guide at ${k.rect} not joined to its parent's row ${above?.rect}`);
		if (!under.length || Math.abs(k.rect[1] + k.rect[3] - (under.at(-1).rect[1] + under.at(-1).rect[3])) > 2) out.push(`a guide at ${k.rect} not running to its last child's row ${under.at(-1)?.rect}`);
		if (above && k.rect[0] <= above.rect[0]) out.push(`a guide at ${k.rect} not indented past its parent's row ${above.rect}`);
	}
	return out;
};
// The Board tab: nine columns, each column's head and each card's text and badges whole inside it (a column never
// narrower than they need, so nothing is cut mid-text), each card as wide as its column; scrolls: the columns run past
// the board's box, which scrolls sideways.
const boardFaults = (scrolls) => {
	const { boardCols } = regions(), out = [];
	if (!boardCols) return ["no Board columns"];
	const cols = boardCols.children ?? [];
	if (cols.length !== 9) out.push(`${cols.length} Board columns`);
	const across = (r, box) => r[0] >= box[0] - 0.5 && r[0] + r[2] <= box[0] + box[2] + 0.5;
	for (const c of cols) {
		for (const t of within(c, "sf-text").filter((t) => !within(c, "sf-card").some((k) => inside(t.rect, k.rect)))) if (!inside(t.rect, c.rect)) out.push(`column head ${textOf(t)} at ${t.rect} outside its column ${c.rect}`);
		for (const k of within(c, "sf-card")) {
			if (!across(k.rect, c.rect)) out.push(`card ${textOf(k)} at ${k.rect} outside its column ${c.rect}`);
			for (const t of [...within(k, "sf-text"), ...within(k, "sf-badge")]) if (!inside(t.rect, k.rect)) out.push(`${textOf(t)} at ${t.rect} outside its card ${k.rect}`);
		}
	}
	const right = Math.max(...cols.map((c) => c.rect[0] + c.rect[2]));
	if (scrolls && right <= boardCols.rect[0] + boardCols.rect[2] + 0.5) out.push(`the columns (to ${right}) fit the board ${boardCols.rect}: nothing to scroll sideways`);
	return out;
};
// The head-row, rail, inbox item and dock controls clipped: each button (and the head's filter segments) not wholly
// inside its region's box (the main region, or the dock), or whose label isn't wholly inside the button, named with its
// rect and the box it overflows.
const clipped = () => {
	const { main, head, rail, answer, dock } = regions(), out = [];
	for (const [where, root, box] of [["head row", head, main.rect], ["rail", rail, main.rect], ["inbox item", answer, main.rect], ["dock", dock, dock.rect]]) {
		for (const b of root ? [...within(root, "sf-button"), ...within(root, "sf-tab")] : []) {
			const label = within(b, "sf-btn-label")[0];
			const name = label?.text ?? b.text ?? b.title ?? "?";
			if (!inside(b.rect, box)) out.push(`${where} ${name} at ${b.rect} outside ${box}`);
			else if (label && !inside(label.rect, b.rect)) out.push(`${where} ${name}'s label at ${label.rect} outside its button at ${b.rect}`);
		}
	}
	return out;
};
// The status bar's shown segs (host.luau's statusBar, towerView's bar; Tern's tree leaves out a seg it dropped for room),
// each named by its text, with its drop priority; and what is wrong with the bar: a shown seg not wholly inside the dock,
// or whose text runs past it, or the ? (the keys) not shown; given the full bar (every seg shown), also a seg dropped
// while one of lower priority still shows.
const PRIORITY = [["?", 9], ["today", 5], ["spend unknown", 5], ["main failing", 4], ["need", 3], ["running", 2], ["updated", 1], ["stale", 1], ["partial", 1], ["unavailable", 1]];
const segs = () => within(regions().dock, "sf-seg").map((s) => {
	const text = within(s, "sf-seg-t")[0]?.text?.trim() ?? "";
	return { s, text, priority: PRIORITY.find(([t]) => text.includes(t))?.[1] };
});
const barFaults = (full = null) => {
	const { dock } = regions(), shown = segs(), out = [];
	if (!shown.length) return ["no status bar in the dock"];
	for (const { s, text, priority } of shown) {
		if (priority === undefined) out.push(`a seg "${text}" with no known priority`);
		if (!inside(s.rect, dock.rect)) out.push(`seg "${text}" at ${s.rect} outside the dock ${dock.rect}`);
		const t = within(s, "sf-seg-t")[0];
		if (t && !inside(t.rect, s.rect)) out.push(`seg "${text}"'s text at ${t.rect} outside it at ${s.rect}`);
	}
	if (!shown.some((x) => x.text === "?")) out.push("the ? seg isn't shown");
	for (const d of (full ?? []).filter((f) => !shown.some((x) => x.text === f.text))) {
		const lower = shown.find((x) => x.priority < d.priority);
		if (lower) out.push(`"${d.text}" dropped while "${lower.text}" shows`);
	}
	return out;
};
// The labels of the buttons in the head row, or in the dock.
const buttons = (where) => within(regions()[where], "sf-btn-label").map((n) => n.text);
// Every text under node n, joined.
const textOf = (n) => [n.text, ...(n.children ?? []).map(textOf)].filter(Boolean).join(" ");
// The window's sizes: the block has its tab to itself, so it takes the window's whole width. The rail shows at the
// ordinary and the intermediate one (where a docked sheet leaves the list a narrow strip), the dropdown at the narrow one.
const WIDTHS = { ordinary: ["1280", "800"], intermediate: ["1150", "800"], narrow: ["860", "800"] };

// One project with a loop running a session and its main failing (its Overview card toned error, the Main tile naming
// it), and one stopped (its card folded to its head with Start), so the head row holds Restart all (its menu Start all
// and Stop all) and Add project on the Overview's page and the project's own buttons on its page, and with a structured
// question, a proposal and a tracker ticket's mirror waiting on you, so Needs you's inbox has items; the running one
// syncs a source, so its page's head row has Sync now and its last sync. Each page, at each width, reached through the
// rail (ordinary) or the dropdown (narrow), never both: a shot, and what its head row and rail show clipped; on Needs
// you's pages, a shot more with the question, the proposal and the mirror selected beside the list; then the session sheet
// (its buttons whole inside it) and Stop's confirm modal over the block, the same. Every clipped control, at every width
// and view, is named once at the end, so a control clipped only in a narrow block fails it as one clipped at both.
test("the block draws each page at an ordinary, an intermediate and a narrow width, through the rail or its dropdown, with no head-row, rail or confirm-modal control clipped and its status bar fitted, dropping its lowest-priority segs first", async () => {
	const a = await project("alpha"), g = await project("gamma");
	rmSync(join(g.dir, ".roundhouse.json")); // gamma isn't set up: its card offers Set up
	owner(a, 2);
	board(a, {});
	running(a, { runId: "a1", id: "a1", title: "Alpha at work", model: "anthropic/claude-sonnet-5-5:high", stateFile: a.state("runs/a1.state.json") });
	// what its omp reports (omp/one-shot.js): working, with its context and two subagents, so its sheet draws both parts
	a.put("runs/a1.state.json", { state: "working", since: new Date().toISOString(), activity: new Date().toISOString(), tool: null, cost: 0.4,
		context: { window: 200_000, used: 84_200, free: 95_800, reserve: 20_000, categories: [{ id: "systemPrompt", label: "System prompt", tokens: 9_200 }, { id: "systemTools", label: "System tools", tokens: 14_000 }, { id: "skills", label: "Skills", tokens: 0 }, { id: "messages", label: "Messages", tokens: 61_000 }] },
		subagents: { running: 2, finished: 1, jobs: [{ id: "j1", name: "ParserTests", state: "running", since: new Date(Date.now() - 180_000).toISOString(), completion: 40 }, { id: "j2", name: "DocsPass", state: "running", since: new Date(Date.now() - 60_000).toISOString() }] } });
	// three finished sessions, newest first: crashed, sent back, landed
	const finished = (id, role, title, start, end, over) => ({ runId: `${id}r`, id, role, title, model: "openai-codex/gpt-6-astra:high", start: new Date(Date.now() - start * 60_000).toISOString(), end: new Date(Date.now() - end * 60_000).toISOString(), exit: 0, status: "open", labels: [], landed: false, notes: [], omp: { cost: 0.5 },
		handoff: { reported: null, commit: "c".repeat(40), acceptance: { closed: 0, total: 0 } }, ...over });
	a.put("log.jsonl", [
		finished("a7", "evaluator", "Landed docs fix", 90, 75, { status: "closed", landed: true, omp: { cost: 1.25 }, publish: { push: "pushed" } }),
		finished("a8", "generator", "Sent back parser change", 60, 50, { work: "rejected" }),
		finished("a9", "generator", "Crashed lexer rewrite", 30, 28, { exit: 1 }),
	].map((e) => JSON.stringify(e)).join("\n") + "\n");
	// a feed over two days and three landings, so the Feed draws its charts and its timeline under day rules
	const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
	a.put("feed.jsonl", [
		{ time: ago(2), level: "info", issue: "a0", text: "a0 landed at 0ec731b3: checked none (no open issue is tied to it) · updated none" },
		{ time: ago(3), level: "ok", issue: null, text: "✓ main passes the check at 0ec731b3" },
		{ time: ago(5), level: "alert", issue: "a1", text: "a1 (Alpha at work) wants approval for a tool in its tab." },
		{ time: ago(12), level: "ok", issue: "a1", text: "▶ generator a1  Alpha at work" },
		{ time: ago(26 * 60), level: "info", issue: null, text: "roundhouse loop  2 slots · tabs in Tern session Roundhouse" },
	].reverse().map((e) => JSON.stringify(e)).join("\n") + "\n");
	for (const [n, min] of [[1, 2], [2, 26 * 60], [3, 9 * 24 * 60]]) a.put(`published/${String(n).padStart(40, "0")}.json`, { sha: String(n).padStart(40, "0"), branch: `roundhouse/a${n}`, at: ago(min), remote: "origin", push: "pushed" });
	// its source: configured (committed), its last pass two minutes ago; and two tasks, for the settings' Tasks section
	const tasks = { nightly: { at: "02:00", command: "make nightly", worktree: true }, triage: { every: 3600, issue: { title: "Triage the inbox", labels: ["chore"] } } };
	writeFileSync(join(a.dir, ".roundhouse.json"), JSON.stringify({ check: "true", source: { command: "true" }, tasks }));
	run(["git", "-C", a.dir, "commit", "-qam", "source"]);
	a.put("checks.json", { results: { [run(["git", "-C", a.dir, "rev-parse", "HEAD"]).out.trim()]: { status: "fail", at: 1 } } });
	a.put("source.json", { at: Date.now() - 2 * 60_000, ok: true, error: null, mirrors: 1, since: null });
	const at = ago(4);
	const question = { decision: "Should the new command be called sync or pull?", options: [{ answer: "sync", consequence: "matches the other tools' verb" }, { answer: "pull", consequence: "matches git's verb" }],
		recommended: "sync", why: "the README already says sync", by: "generator", at };
	const waiting = (id, title, metadata, comments) => ({ short_id: id, title, status: "open", labels: [], created_at: at, metadata: { "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human", ...metadata }, comments });
	writeFileSync(join(a.dir, "fake-kata.json"), JSON.stringify({ issues: {
		q1: waiting("q1", "Name the command", { "work.question": question }, [{ author: "generator", body: "Decision: Should the new command be called **sync** or `pull`?", created_at: at }]),
		p1: waiting("p1", "Fix the check wording", {}, []),
		m1: { ...waiting("m1", "PROJ-1: Add login", { "source.key": "PROJ-1" }, [{ author: "roundhouse", body: "roundhouse sync: PROJ-1 is yours. Plan it into issues: roundhouse plan m1", created_at: at }]), labels: ["source"] },
		// the Issues tab: a parent, its child and grandchild, nested
		par: { short_id: "par", title: "Rework the parser and every caller of it across the tool", status: "open", labels: [], priority: 1, created_at: at, updated_at: at, metadata: { "work.status": "triage" }, child_counts: { open: 1, total: 1 } },
		kid: { short_id: "kid", title: "Split the lexer out", status: "open", labels: ["enhancement", "bug"], priority: 2, created_at: at, updated_at: at, child_counts: { open: 1, total: 1 }, parent: { short_id: "par", status: "open" },
			// two attachments, as kata keeps them: attachment.<id> references on the issue (the second one's name is long)
			metadata: { "work.status": "ready", "attachment.01A": { name: "lexer-before.png", media_type: "image/png", size: 48210 }, "attachment.01B": { name: "an-evidence-transcript-with-a-rather-long-name.txt", media_type: "text/plain", size: 1572864 } },
			body: "Move the lexer into **its own module**, with its tests.\n\n```sh\nbun test test/lexer.test.js\n```", comments: [{ author: "generator", body: "Plan: move `lex()` and its helpers, then the callers.", created_at: at }] },
		gk: { short_id: "gk", title: "Name the token kinds", status: "open", labels: [], priority: 2, created_at: at, updated_at: at, metadata: { "work.status": "ready" }, child_counts: { open: 0, total: 0 }, parent: { short_id: "kid", status: "open" } },
	} }));
	// two files, the second added: the proposal's card draws one diff each, under its path and what happened to it
	a.put("proposals/p1.json", { id: "p1", files: ["AGENTS.md", ".omp/notes.md"], patch: "diff --git a/AGENTS.md b/AGENTS.md\n--- a/AGENTS.md\n+++ b/AGENTS.md\n@@ -1 +1 @@\n-`bun test` must pass.\n+`bun test` must pass before handoff.\ndiff --git a/.omp/notes.md b/.omp/notes.md\nnew file mode 100644\n--- /dev/null\n+++ b/.omp/notes.md\n@@ -0,0 +1,2 @@\n+# Notes\n+Run the check once per handoff.\n", commit: "0123456789abcdef", branch: "roundhouse/p1", by: "generator", at });
	setProjects(a.dir, g.dir);
	onEnd(() => { try { ctl("close"); } catch {} setProjects(); ctl("resize", ...WIDTHS.ordinary); });
	const tabsBefore = ctl("state").tabs.length;
	ctl("plugins", "fixtures");
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await until("alpha listed", () => shown().includes("alpha"), 20000);
	// opened in a new tab of its own, as that tab's only pane: not split off the pane the command was run in
	const { tabs } = ctl("state");
	expect(tabs.length).toBe(tabsBefore + 1);
	expect(tabs.filter((t) => t.active).map((t) => t.panes)).toEqual([1]);
	expect(tabs.findIndex((t) => t.active)).toBe(tabs.length - 1);
	const seen = [];
	for (const [width, size] of Object.entries(WIDTHS)) {
		ctl("resize", ...size);
		// the block draws again at the new size (cx.cols): the rail at the ordinary and intermediate widths, the dropdown at the narrow one
		const wide = width !== "narrow";
		await until(`the ${width} layout`, () => (railItems().length > 0) === wide && (jump() !== null) === !wide, 10_000);
		for (const [view, project] of [["Projects"], ["Needs you"], ["Sessions", "alpha"], ["Needs you", "alpha"], ["Issues", "alpha"], ["Board", "alpha"], ["Feed", "alpha"]]) {
			await showView(view, project);
			if (project) expect([place(), activeView()]).toEqual([project, view]);
			else expect([place(), activeView()]).toEqual([view === "Projects" ? "Overview" : view, null]); // the Overview's pages have no tabs
			// the rail beside the page in an ordinary block; in a narrow one the dropdown at the top in its place
			expect([railItems().length > 0, jump() !== null]).toEqual(wide ? [true, false] : [false, true]);
			// a layout that holds across two reads 300 ms apart: the view drawn after the resize or a poll
			let last = null;
			await until(`${view} drawn at the ${width} width`, () => {
				const now = JSON.stringify([buttons("head"), clipped()]);
				const same = now === last;
				last = now;
				ctl("wait", "300");
				return same;
			}, 10_000);
			// a project's page: its name in the head (with its state badge and path), no breadcrumb anywhere; Needs you's
			// head is the inbox's, its filter at its right
			if (project) expect([textOf(regions().head).includes(project), /Synced \d+m ago/.test(textOf(regions().head)), buttons("head").includes("Sync now")]).toEqual([true, true, true]);
			else if (view === "Needs you") expect(textOf(regions().head)).toContain("Questions");
			else expect(buttons("head")).toContain("Add project");
			expect(within(regions().main, "bc-crumb")).toEqual([]);
			const name = `${width}-${project ? "project-" : ""}${view.replace(" ", "-").toLowerCase()}`;
			shot(name);
			seen.push(...clipped().map((c) => `${name}: ${c}`), ...barFaults().map((c) => `${name} bar: ${c}`));
			// alpha's Sessions: its running session, then under a Recent head its three finished ones, the outcomes as badges, each
			// row whole inside the block (the shot shows both sections)
			// alpha's Issues: Queue (the default) lists the loop's picks flat; under Priority the parent, its child and
			// grandchild nested, its head row's controls and rows whole in the block; a click on the parent's chevron closes
			// it and selects nothing (no sheet opens), a second opens it again
			if (view === "Issues") {
				const tab = within(regions().issuesHead, "sf-tab").find((t) => textOf(t) === "Priority");
				expect(tab).toBeTruthy();
				ctl("click", String(tab.rect[0] + tab.rect[2] / 2), String(tab.rect[1] + tab.rect[3] / 2));
				await until(`the Priority sort's tree at the ${width} width`, () => (ctl("wait", "200"), issueRows().length >= 5), 5_000);
				shot(`${name}-tree`);
				const text = textOf(regions().main);
				for (const t of ["Rework the parser", "Split the lexer out", "Name the token kinds", "Queue", "Last 3 days"]) expect(text).toContain(t);
				seen.push(...issueFaults().map((c) => `${name}: ${c}`));
				const n = issueRows().length, chev = (role) => byRole(role).find((c) => issueRows().some((r) => inside(c.rect, r.rect) && textOf(r).includes("Rework the parser"))) ?? null;
				for (const [from, to, rows] of [["roundhouse.chev-open", "roundhouse.chev", n - 2], ["roundhouse.chev", "roundhouse.chev-open", n]]) {
					const c = chev(from);
					expect(c).not.toBeNull();
					ctl("click", String(c.rect[0] + c.rect[2] / 2), String(c.rect[1] + c.rect[3] / 2));
					await until(`the parent's chevron turned to ${to} at the ${width} width`, () => (ctl("wait", "200"), chev(to) !== null && issueRows().length === rows), 5_000);
					expect([within(ctl("tree").tree, "sf-ov-card").length, byRole("roundhouse.issue-picked").length]).toEqual([0, 0]);
					if (to === "roundhouse.chev") shot(`${name}-closed`);
				}
			}
			// alpha's Board: a column per status, its cards whole in them; at the narrow width the columns run past the block
			// and scroll sideways. At the ordinary width a card clicked opens the issue sheet, and → to the Blocked column
			// (past the block's right edge) scrolls the board to it
			if (view === "Board") {
				const text = textOf(regions().main);
				for (const t of ["Triage", "Ready", "Building", "Reviewing", "Rejected", "Approved", "Blocked", "Done", "Rework the parser", "Split the lexer out", "Name the command"]) expect(text).toContain(t);
				seen.push(...boardFaults(width === "narrow").map((c) => `${name}: ${c}`));
				if (width === "ordinary") {
					const selected = () => within(regions().boardCols, "sf-card").find((k) => classed(k, "selected")) ?? null;
					await until("a Board card selected", () => {
						if (textOf(selected() ?? {}).includes("Rework the parser")) return true;
						const card = within(regions().boardCols, "sf-card").find((k) => textOf(k).includes("Rework the parser"));
						if (card) ctl("click", String(card.rect[0] + card.rect[2] / 2), String(card.rect[1] + card.rect[3] / 2));
						ctl("wait", "300");
						return false;
					}, 10_000);
					ctl("key", "ArrowRight"); // Ready
					ctl("key", "ArrowRight"); // Blocked, past Building … Approved
					await until("the Blocked card selected and scrolled into view, clear of the sheet", () => {
						const k = selected(), box = regions().boardCols.rect, sheet = within(ctl("tree").tree, "sf-ov-card")[0];
						ctl("wait", "200");
						return k && sheet && ["Name the command", "Fix the check wording", "PROJ-1"].some((t) => textOf(k).includes(t)) && k.rect[0] >= box[0] - 0.5 && k.rect[0] + k.rect[2] <= sheet.rect[0] + 0.5;
					}, 10_000);
					shot(`${name}-scrolled`);
					ctl("key", "Escape");
					await until("the Board's sheet closed", () => !selected(), 5_000);
				}
			}
			if (view === "Sessions" && project) {
				const text = textOf(regions().main);
				for (const t of ["Alpha at work", "Recent", "Landed docs fix", "Sent back parser change", "Crashed lexer rewrite", "closed", "sent back", "failed"]) expect(text).toContain(t);
				expect(sessionRows().length).toBe(4); // a1 and the three finished
				seen.push(...rowFaults(width).map((c) => `${name}: ${c}`));
				// squeezed far past the narrow width, the title gives way first and the model only after it; squeezed further
				// (a Sessions view under 480 px), each card's head line wraps alike: its title on a line of its own, its model,
				// cost and timer whole on the next
				if (width === "narrow") {
					for (const [px, what] of [["560", "squeezed"], ["440", "wrapped"]]) {
						ctl("resize", px, "800");
						await until(`the cards drawn at ${px} px`, () => (ctl("wait", "300"), sessionRows().length === 4 && sessionRows()[0].rect[2] < Number(px)), 10_000);
						shot(`${name}-${what}`);
						seen.push(...rowFaults(what).map((c) => `${name}-${what}: ${c}`));
						if (what === "wrapped") for (const r of sessionRows()) {
							const { title, model } = cardParts(r), [glyph] = r.children[0].children;
							if (!title || !model || !(title.rect[1] > glyph.rect[1] + 0.5 && model.rect[1] > title.rect[1] + 0.5)) seen.push(`${name}-wrapped: ${textOf(r)}: its title and model not each on a line under the one before`);
							else if (model.rect[2] < naturalModel[textOf(model)] - 0.5) seen.push(`${name}-wrapped: ${textOf(r)}: its model is cut (${model.rect[2]} of ${naturalModel[textOf(model)]} px)`);
						}
					}
					ctl("resize", ...size);
					await until("the cards drawn at the narrow width again", () => (ctl("wait", "300"), sessionRows().length === 4 && sessionRows()[0].rect[2] > 700), 10_000);
				}
			}
			// the inbox: the question, the proposal, then the mirror, selected beside the list, each shot
			if (view === "Needs you") {
				for (const [item, shown] of [["Name the command", "Reply"], ["Fix the check wording", "Approve"], ["PROJ-1: Add login", "Plan with agent"]]) {
					await until(`${item} selected at the ${width} width`, () => {
						if (textOf(regions().answer ?? {}).includes(shown)) return true;
						const hit = within(regions().main, "sf-item-label").find((n) => n.text?.trim() === item);
						if (hit) ctl("click", String(hit.rect[0] + hit.rect[2] / 2), String(hit.rect[1] + hit.rect[3] / 2));
						ctl("wait", "300");
						return false;
					}, 10_000);
					ctl("wait", "500"); // let the selection's layout settle: measured at once, under load, Reject sat 2px past the region
					const what = `${name}-${{ "Name the command": "question", "Fix the check wording": "proposal" }[item] ?? "mirror"}`;
					shot(what);
					seen.push(...clipped().map((c) => `${what}: ${c}`));
				}
			}
			// the Feed's filter field (always in its head row; `/` opens the filter), shot open: its whole box inside the
			// block, Esc closing it (the field stays, empty)
			if (view === "Feed") {
				ctl("type", '"/"');
				await until(`${view}'s filter field at the ${width} width`, () => within(regions().main, "sf-input").length > 0, 5_000);
				ctl("wait", "300");
				shot(`${name}-filter`);
				const main = regions().main;
				for (const f of within(main, "sf-input")) if (!inside(f.rect, main.rect)) seen.push(`${name}-filter: the field at ${f.rect} outside ${main.rect}`);
				ctl("key", "Escape");
				await until(`${view}'s filter field closed`, () => within(regions().main, "sf-input").length === 1, 5_000);
			}
		}
		// the session sheet: a click on alpha's session row opens it docked at the right, every button in its head and
		// footer whole inside it and it inside the block's layer (which covers the bar too); Esc closes it
		await showView("Sessions", "alpha");
		const sheet = () => within(ctl("tree").tree, "sf-ov-card")[0] ?? null;
		await until(`the session sheet at the ${width} width`, () => {
			if (!sheet()) {
				const row = sessionRows()[0];
				if (row) ctl("click", String(row.rect[0] + row.rect[2] / 2), String(row.rect[1] + row.rect[3] / 2));
				ctl("wait", "200");
			}
			return within(sheet(), "sf-btn-label").some((n) => n.text === "Show tab");
		}, 10_000);
		ctl("wait", "500"); // the sheet slides in
		shot(`${width}-session-sheet`);
		const card = sheet(), layer = within(ctl("tree").tree, "sf-overlay")[0];
		if (!inside(card.rect, layer.rect)) seen.push(`${width}-session-sheet: the sheet at ${card.rect} outside the layer ${layer.rect}`);
		for (const b of within(card, "sf-button")) {
			const label = within(b, "sf-btn-label")[0];
			if (!inside(b.rect, card.rect)) seen.push(`${width}-session-sheet: ${label?.text ?? b.title ?? "?"} at ${b.rect} outside the sheet ${card.rect}`);
			else if (label && !inside(label.rect, b.rect)) seen.push(`${width}-session-sheet: ${label.text}'s label at ${label.rect} outside its button at ${b.rect}`);
		}
		expect(within(card, "sf-btn-label").map((n) => n.text)).toEqual(["Evidence", "Stop session", "Show tab"]);
		ctl("key", "Escape");
		await until("the sheet closed", () => !sheet(), 5_000);
		// a crashed finished session's sheet (alpha's a9, under Recent): Copy diagnostic report… whole inside it, and the review
		// it opens (a modal over the block: the report as code, Cancel and Copy whole inside its card). Nothing here presses Copy:
		// that would write the real clipboard. Esc closes the review, then the sheet
		const crashed = () => sessionRows().find((r) => textOf(r).includes("Crashed lexer rewrite"));
		await until(`the crashed session's sheet at the ${width} width`, () => {
			if (!sheet()) {
				const row = crashed();
				if (row) ctl("click", String(row.rect[0] + row.rect[2] / 2), String(row.rect[1] + row.rect[3] / 2));
				ctl("wait", "200");
			}
			return within(sheet(), "sf-btn-label").some((n) => n.text === "Copy diagnostic report…");
		}, 10_000);
		ctl("wait", "500");
		shot(`${width}-failed-session-sheet`);
		const failed = sheet();
		for (const b of within(failed, "sf-button")) {
			const label = within(b, "sf-btn-label")[0];
			if (!inside(b.rect, failed.rect)) seen.push(`${width}-failed-session-sheet: ${label?.text ?? b.title ?? "?"} at ${b.rect} outside the sheet ${failed.rect}`);
			else if (label && !inside(label.rect, b.rect)) seen.push(`${width}-failed-session-sheet: ${label.text}'s label at ${label.rect} outside its button at ${b.rect}`);
		}
		const copyButton = within(failed, "sf-button").find((b) => within(b, "sf-btn-label").some((n) => n.text === "Copy diagnostic report…"));
		ctl("click", String(copyButton.rect[0] + copyButton.rect[2] / 2), String(copyButton.rect[1] + copyButton.rect[3] / 2));
		const review = () => within(ctl("tree").tree, "sf-ov-card").find((c) => within(c, "sf-btn-label").some((n) => n.text === "Cancel") && textOf(c).includes("Roundhouse diagnostic report")) ?? null;
		await until("the report's review", () => review(), 5_000);
		ctl("wait", "400"); // it fades in
		shot(`${width}-report-review`);
		const looking = review();
		expect(textOf(looking)).toContain("Failure reason");
		expect(textOf(looking)).toContain("Nothing is copied until you press Copy");
		expect(within(looking, "sf-btn-label").map((n) => n.text)).toEqual(["Cancel", "Copy"]);
		for (const b of within(looking, "sf-button")) {
			const label = within(b, "sf-btn-label")[0];
			if (!inside(b.rect, looking.rect)) seen.push(`${width}-report-review: ${label?.text ?? "?"} at ${b.rect} outside the review ${looking.rect}`);
			else if (label && !inside(label.rect, b.rect)) seen.push(`${width}-report-review: ${label.text}'s label at ${label.rect} outside its button at ${b.rect}`);
		}
		ctl("key", "Escape");
		await until("the review closed", () => !review(), 5_000);
		ctl("key", "Escape");
		await until("the failed session's sheet closed", () => !sheet(), 5_000);
		// the issue sheet: a click on alpha's Split the lexer out row opens its detail (roundhouse issue, on the fake kata),
		// docked at the right in an ordinary block, in the page's place under Back in a narrow one; every button and the
		// relations' rows whole inside it, its body and comment drawn; Esc closes it
		await showView("Issues", "alpha");
		const issueBox = () => (wide ? within(ctl("tree").tree, "sf-ov-card")[0] : regions().main) ?? null;
		await until(`the issue sheet at the ${width} width`, () => {
			const box = issueBox(), text = box ? textOf(box) : "";
			if (text.includes("Plan: move") && text.includes("Open issue")) return true;
			if (!within(box, "sf-btn-label").some((n) => n.text === "Open issue")) {
				const row = issueRows().find((r) => textOf(r).includes("Split the lexer out"));
				if (row) ctl("click", String(row.rect[0] + row.rect[2] / 2), String(row.rect[1] + row.rect[3] / 2));
			}
			ctl("wait", "300");
			return false;
		}, 10_000);
		ctl("wait", "500"); // the sheet slides in
		shot(`${width}-issue-sheet`);
		const issueCard = issueBox(), issueText = textOf(issueCard);
		for (const t of ["Split the lexer out", "Relations", "Rework the parser", "Name the token kinds", "Attachments", "lexer-before.png", "47.1 KB", "an-evidence-transcript", "1.5 MB", "its own module", "Comments"]) expect(issueText).toContain(t);
		// the label chips and the comment field under the comments: Add label, a remove control per chip, Comment
		for (const t of ["enhancement", "bug", "Add label", "Comment"]) expect(issueText).toContain(t);
		for (const n of [...within(issueCard, "sf-button"), ...within(issueCard, "sf-tbl-row")]) {
			const label = within(n, "sf-btn-label")[0];
			if (!inside(n.rect, issueCard.rect)) seen.push(`${width}-issue-sheet: ${label?.text ?? textOf(n) ?? n.title ?? "?"} at ${n.rect} outside the sheet ${issueCard.rect}`);
			else if (label && !inside(label.rect, n.rect)) seen.push(`${width}-issue-sheet: ${label.text}'s label at ${label.rect} outside its button at ${n.rect}`);
		}
		expect(within(issueCard, "sf-btn-label").map((n) => n.text).filter((t) => t === "Open issue" || t === "Back")).toEqual(wide ? ["Open issue"] : ["Back", "Open issue"]);
		// the docked sheet (a wide block): no badge or id under it, whatever the list's rows hold; the head row's controls
		// wrapped clear of it; every row's id and badge drawn, the badges lined up (the list's own width drops the rest)
		if (wide) {
			for (const c of [...byRole("roundhouse.status"), ...byRole("roundhouse.id")]) if (c.rect[0] + c.rect[2] > issueCard.rect[0] + 0.5) seen.push(`${width}-issue-sheet: ${textOf(c) || c.class} at ${c.rect} under the sheet ${issueCard.rect}`);
			const { issuesHead } = regions();
			for (const c of [...(issuesHead?.children ?? []), ...within(issuesHead, "sf-tab")]) if (c.rect[0] + c.rect[2] > issueCard.rect[0] + 0.5) seen.push(`${width}-issue-sheet: Issues control ${textOf(c) || c.class} at ${c.rect} under the sheet ${issueCard.rect}`);
			const rows = issueRows(), cs = byRole("roundhouse.status");
			if (byRole("roundhouse.id").length !== rows.length) seen.push(`${width}-issue-sheet: ${byRole("roundhouse.id").length} ids for ${rows.length} rows`);
			for (const c of cs) if (Math.abs(c.rect[0] + c.rect[2] - (cs[0].rect[0] + cs[0].rect[2])) > 0.5) seen.push(`${width}-issue-sheet: badge ${textOf(c)} at ${c.rect}, not lined up with ${cs[0].rect}`);
		}
		// resized with the sheet open, its row selected and a draft typed in its comment field: the sheet moves between
		// the layer and the page's place, the row stays selected, and the draft and the field's focus go with it
		if (width === "ordinary") {
			const comment = () => ctl("tree", "[data-id$='issue-comment']").nodes?.[0] ?? null;
			// the field sits under the sheet's footer until the sheet's body scrolls it up
			ctl("move", String(issueCard.rect[0] + issueCard.rect[2] / 2), String(issueCard.rect[1] + issueCard.rect[3] / 2));
			ctl("wheel", "0", "600");
			ctl("wait", "300");
			const c = comment();
			ctl("click", String(c.rect[0] + 20), String(c.rect[1] + c.rect[3] / 2));
			ctl("wait", "200");
			ctl("type", '"half a thought"');
			await until("the draft typed", () => (ctl("wait", "200"), JSON.stringify(comment()).includes("half a thought")), 5_000);
			for (const [to, docked] of [[WIDTHS.narrow, false], [WIDTHS.ordinary, true]]) {
				ctl("resize", ...to);
				await until(`the sheet ${docked ? "docked" : "in the page's place"} with its draft`, () => {
					ctl("wait", "300");
					const f = comment(), card = within(ctl("tree").tree, "sf-ov-card")[0];
					return f && Boolean(card && inside(f.rect, card.rect)) === docked && JSON.stringify(f).includes("half a thought") && classed(f, "focused");
				}, 10_000);
			}
			shot(`${width}-issue-sheet-resized`);
			ctl("type", '" kept"');
			await until("typing goes on in the field after the resizes", () => (ctl("wait", "200"), JSON.stringify(comment()).includes("half a thought kept")), 5_000);
			expect(byRole("roundhouse.issue-picked").length).toBe(1);
		}
		// Esc leaves a typed-in comment field first, then closes the sheet
		await until("the issue sheet closed", () => {
			if (!textOf(issueBox() ?? {}).includes("Plan: move")) return true;
			ctl("key", "Escape");
			ctl("wait", "300");
			return false;
		}, 5_000);
		// Stop's confirm modal over the block, from the Overview (`s` on its one running loop): every button whole inside
		// its card, Stop now its one primary; Esc closes it
		await showView("Projects");
		ctl("type", '"s"');
		const modal = () => within(ctl("tree").tree, "sf-ov-card").find((c) => within(c, "sf-btn-label").some((n) => n.text === "Let them finish")) ?? null;
		await until("Stop's modal", () => modal(), 5_000);
		ctl("wait", "400"); // it fades in
		shot(`${width}-stop-modal`);
		const box = modal();
		for (const b of within(box, "sf-button")) {
			const label = within(b, "sf-btn-label")[0];
			if (!inside(b.rect, box.rect)) seen.push(`${width}-stop-modal: ${label?.text ?? "?"} at ${b.rect} outside the modal ${box.rect}`);
			else if (label && !inside(label.rect, b.rect)) seen.push(`${width}-stop-modal: ${label.text}'s label at ${label.rect} outside its button at ${b.rect}`);
		}
		expect(within(box, "sf-btn-label").map((n) => n.text)).toEqual(["Cancel", "Let them finish", "Stop now"]);
		ctl("key", "Escape");
		await until("the modal gone", () => !modal(), 5_000);
		// Set up's overlay over the block (gamma has no .roundhouse.json, so its card offers Set up): its field, Cancel and
		// Set up whole inside its card, the line about what Set up writes outside the repo in it; Esc closes it
		const setupCard = () => within(ctl("tree").tree, "sf-ov-card").find((c) => textOf(c).includes("Check command for gamma")) ?? null;
		await until(`gamma's Set up overlay at the ${width} width`, () => {
			if (setupCard()) return true;
			const hit = within(regions().main, "sf-btn-label").find((n) => n.text === "Set up");
			if (hit) ctl("click", String(hit.rect[0] + hit.rect[2] / 2), String(hit.rect[1] + hit.rect[3] / 2));
			ctl("wait", "300");
			return false;
		}, 10_000);
		ctl("wait", "400");
		shot(`${width}-setup`);
		const form = setupCard();
		expect(textOf(form)).toContain("Also links slash commands into omp's prompts folder and adds the project to kata. Details: docs/files.md.");
		for (const b of [...within(form, "sf-button"), ...within(form, "sf-input")]) {
			const label = within(b, "sf-btn-label")[0];
			if (!inside(b.rect, form.rect)) seen.push(`${width}-setup: ${label?.text ?? "field"} at ${b.rect} outside the overlay ${form.rect}`);
			else if (label && !inside(label.rect, b.rect)) seen.push(`${width}-setup: ${label.text}'s label at ${label.rect} outside its button at ${b.rect}`);
		}
		for (const t of within(form, "sf-text")) if (!inside(t.rect, form.rect)) seen.push(`${width}-setup: text ${t.text ?? ""} at ${t.rect} outside the overlay ${form.rect}`);
		ctl("key", "Escape");
		await until("Set up's overlay gone", () => !setupCard(), 5_000);
		if (width === "intermediate") continue; // the settings are Tern's own window: the ordinary and narrow widths cover it
		// the settings, Tern's modal Settings window over the block (a prefs node in its layer): the rail's Settings
		// (ordinary), the palette's Roundhouse: Settings (narrow, at 720 px, where the window takes nearly the block's width
		// and turns its nav into an icon strip). The rail (or the dropdown), the page's head and the bar stay drawn behind
		// it, the same after it closes; every control of the window that shows is whole inside it, and it inside the pane.
		// A press on the backdrop closes it (ordinary), as Esc does (narrow), back to the page shown before
		const prefs = () => within(ctl("tree").tree, "pf")[0] ?? null;
		const behind = () => JSON.stringify([railItems().map((n) => n.text), jump() !== null, regions().head !== null, segs().length > 0]);
		const was = behind();
		if (width === "ordinary") {
			const entry = within(ctl("tree").tree, "sf-btn-label").find((n) => n.text === "Settings");
			expect(entry).toBeTruthy();
			ctl("click", String(entry.rect[0] + entry.rect[2] / 2), String(entry.rect[1] + entry.rect[3] / 2));
		} else {
			ctl("resize", "720", "800");
			ctl("plugins", "run", "plugin.roundhouse.settings");
		}
		await until(`the settings at the ${width} width`, () => textOf(prefs() ?? {}).includes("Review rounds"), 10_000);
		ctl("wait", "400");
		shot(`${width}-settings`);
		const win = prefs();
		expect(classed(win, "wide")).toBe(width === "ordinary");
		expect(textOf(win)).toContain("alpha");
		if (width === "ordinary") expect(behind()).toBe(was);
		else expect(jump()).not.toBeNull();
		const pane = within(ctl("tree").tree, "tn-pane").find((n) => classed(n, "on"));
		// every control of the window that shows is whole inside it, and it inside the pane
		const prefsFaults = (what) => {
			const w = prefs();
			if (!inside(w.rect, pane.rect)) seen.push(`${what}: the window at ${w.rect} outside the pane ${pane.rect}`);
			for (const cls of ["btn", "icon-btn", "nav-row", "pf-sw", "pf-step", "pf-pick", "pf-seg", "pf-in", "pf-reset"]) {
				for (const b of within(w, cls)) {
					const mid = b.rect[1] + b.rect[3] / 2;
					if (b.rect[3] > 0 && mid > w.rect[1] && mid < w.rect[1] + w.rect[3] && (b.rect[0] < w.rect[0] - 0.5 || b.rect[0] + b.rect[2] > w.rect[0] + w.rect[2] + 0.5)) {
						seen.push(`${what}: ${cls} ${textOf(b) || b.title || ""} at ${b.rect} outside the window ${w.rect}`);
					}
				}
			}
		};
		prefsFaults(`${width}-settings`);
		// alpha's page, scrolled to its Tasks section (New task, Add task, nightly's group: its head's Run now, the trigger,
		// the command rows), then to triage's group (an issue task's rows, Remove): a shot each, its heading and its first
		// button in view, no control clipped
		ctl("click", `.nav-row[data-v='${a.dir}']`);
		await until(`alpha's Tasks at the ${width} width`, () => ["Add task", "nightly", "triage", "Run now", "Issue title"].every((t) => textOf(prefs() ?? {}).includes(t)), 10_000);
		for (const [title, name] of [["Tasks", "tasks"], ["triage", "triage"]]) {
			const sec = () => within(prefs(), "pf-sec").find((s) => (within(s, "pf-sec-t")[0]?.text ?? "") === title);
			const doc = within(prefs(), "pf-scroll")[0];
			ctl("move", String(doc.rect[0] + doc.rect[2] / 2), String(doc.rect[1] + doc.rect[3] / 2));
			ctl("wheel", "0", String(Math.round(sec().rect[1] - doc.rect[1] - 24)));
			ctl("wait", "400");
			shot(`${width}-settings-${name}`);
			const head = within(sec(), "pf-sec-t")[0], first = within(sec(), "btn")[0] ?? within(sec(), "pf-in")[0];
			for (const n of [head, first]) if (!n || !inside(n.rect, doc.rect)) seen.push(`${width}-settings-${name}: ${n ? textOf(n) || n.class : "a control"} of ${title} at ${n?.rect} isn't in view in ${doc.rect}`);
			prefsFaults(`${width}-settings-${name}`);
		}
		if (width === "ordinary") {
			const main = regions().main;
			ctl("click", String((main.rect[0] + win.rect[0]) / 2), String(win.rect[1] + win.rect[3] / 2));
		} else ctl("key", "Escape");
		await until("the settings closed", () => !prefs() && place() === "Overview", 5_000);
		if (width === "ordinary") expect(behind()).toBe(was);
		if (width === "narrow") ctl("resize", ...size);
	}
	// a block narrower still: the bar drops its lowest-priority segs first, keeping the ? and spend (full: the
	// Overview's bar at the narrow width, where every seg shows). Every seg includes the freshness one (priority 1),
	// which the bar leaves out while a poll has failed: a full taken then holds only the five that still fit at 520 px.
	await showView("Projects");
	await until("the full bar at the narrow width, its freshness seg too", () => segs().some((x) => x.priority === 1), 10_000, { why: () => `: shown ${JSON.stringify(segs().map((x) => x.text))}` });
	const full = segs();
	ctl("resize", "520", "800");
	await until("the bar fitted at 520 px", () => segs().length < full.length, 10_000, { why: () => `: full ${JSON.stringify(full.map((x) => x.text))}, shown ${JSON.stringify(segs().map((x) => x.text))}` });
	ctl("wait", "300");
	shot("tight-bar");
	seen.push(...barFaults(full).map((c) => `tight bar: ${c}`));
	expect(segs().some((x) => x.text.endsWith("today") || x.text === "spend unknown")).toBe(true);
	// a block too narrow for Needs you's list beside its item: the list alone, then the item a click selects alone under
	// Back, then Esc back to the list; each shot, none clipped
	ctl("resize", "400", "800");
	await showView("Needs you");
	const labels = () => within(regions().main, "sf-item-label");
	// the item selected at the narrow width is still selected: alone under Back, which Esc leaves for the list
	await until("Needs you's list alone at 400 px", () => {
		if (regions().answer) ctl("key", "Escape");
		ctl("wait", "300");
		return !regions().answer && labels().length > 0;
	}, 10_000);
	shot("tight-needs-you");
	seen.push(...clipped().map((c) => `tight-needs-you: ${c}`));
	await until("its question alone under Back at 400 px", () => {
		const { answer } = regions();
		if (answer && textOf(answer).includes("Back") && textOf(answer).includes("Reply")) return true;
		const hit = labels().find((n) => n.text?.trim() === "Name the command");
		if (hit) ctl("click", String(hit.rect[0] + hit.rect[2] / 2), String(hit.rect[1] + hit.rect[3] / 2));
		ctl("wait", "300");
		return false;
	}, 10_000);
	expect(labels()).toEqual([]);
	shot("tight-needs-you-question");
	seen.push(...clipped().map((c) => `tight-needs-you-question: ${c}`));
	ctl("key", "Escape");
	await until("the list again after Esc", () => (ctl("wait", "200"), !regions().answer && labels().length > 0), 5_000);
	expect(seen).toEqual([]);
}, 120_000);

// Set up's overlay over the block, for a listed project with no .roundhouse.json, at each width: a shot, its two fields
// (the check, then the Project) and its buttons each whole inside its card; Esc closes it.
test("Set up's overlay draws its check and Project fields and its buttons whole at an ordinary and a narrow width", async () => {
	const d = await repo("delta");
	setProjects(d.dir);
	onEnd(() => { try { ctl("close"); } catch {} setProjects(); ctl("resize", ...WIDTHS.ordinary); });
	ctl("plugins", "fixtures");
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await until("delta listed", () => shown().includes("delta"), 20000);
	const card = () => within(ctl("tree").tree, "sf-ov-card").find((c) => textOf(c).includes("Set up delta")) ?? null;
	const seen = [];
	for (const [width, size] of Object.entries(WIDTHS)) {
		ctl("resize", ...size);
		await until(`Set up's overlay at the ${width} width`, () => {
			if (card()) return true;
			const hit = within(ctl("tree").tree, "sf-btn-label").find((n) => n.text === "Set up");
			if (hit) ctl("click", String(hit.rect[0] + hit.rect[2] / 2), String(hit.rect[1] + hit.rect[3] / 2));
			ctl("wait", "300");
			return false;
		}, 10_000);
		ctl("wait", "400"); // it fades in
		shot(`${width}-setup`);
		const box = card();
		const fields = within(box, "sf-input");
		expect(fields.length).toBe(2);
		for (const f of fields) if (!inside(f.rect, box.rect)) seen.push(`${width}-setup: a field at ${f.rect} outside the overlay ${box.rect}`);
		for (const b of within(box, "sf-button")) {
			const label = within(b, "sf-btn-label")[0];
			if (!inside(b.rect, box.rect)) seen.push(`${width}-setup: ${label?.text ?? "?"} at ${b.rect} outside the overlay ${box.rect}`);
			else if (label && !inside(label.rect, b.rect)) seen.push(`${width}-setup: ${label.text}'s label at ${label.rect} outside its button at ${b.rect}`);
		}
		expect(within(box, "sf-btn-label").map((n) => n.text)).toEqual(["Cancel", "Set up"]);
		ctl("key", "Escape");
		await until("the overlay closed", () => !card(), 5_000);
	}
	expect(seen).toEqual([]);
}, 60_000);

// A named UI entry (`[ui.<name>]`) in a real Tern, on the test package test/luau/ui-probe (test/luau/cases-ui-probe.luau
// runs it on the fake SDK): it installs with no problems, its entry's styles scoped to its mounts, and in serve its
// window entry mounts the entry, a click on its button updates it in place, Hide unmounts it and Escape dismisses it.
test("a named UI entry installs, mounts, updates on its event, unmounts and dismisses in a real Tern", async () => {
	expect(run(["tern", "plugin", "install", join(plugin, "test/luau/ui-probe")]).code).toBe(0);
	onEnd(() => run(["tern", "plugin", "remove", "ui-probe"]));
	const list = JSON.parse(run(["tern", "plugin", "list", "--json"]).out);
	expect(list.problems).toEqual([]);
	const p = list.plugins.find((x) => x.id === "ui-probe");
	expect([p.status, p.window, p.blocks]).toEqual(["ready", true, []]);
	expect(p.ui_entries.map((e) => [e.name, e.capabilities])).toEqual([["probe", []]]);
	expect(p.ui_entries[0].styles).toContain('@scope (.plugin-mount[data-plugin="ui-probe"][data-ui="probe"])');
	ctl("plugins", "fixtures");
	onEnd(() => ctl("plugins", "run", "plugin.ui-probe.hide"));
	const mount = () => ctl("tree", "[data-plugin='ui-probe'][data-ui='probe']").nodes[0]?.text ?? null;
	const command = (id) => ctl("plugins", "run", `plugin.ui-probe.${id}`);
	command("show");
	await until("the probe mounted at count 0", () => mount() === "count 0Bump", 10_000);
	ctl("click", "[data-ui='probe'] button");
	await until("Bump updated its count", () => mount() === "count 1Bump", 10_000);
	shot("ui-probe");
	command("hide");
	await until("Hide unmounted it", () => mount() === null, 10_000);
	command("show");
	await until("Show mounted it again at the kept count", () => mount() === "count 1Bump", 10_000);
	ctl("key", "Escape");
	await until("Escape dismissed it", () => mount() === null, 10_000);
	command("show");
	await until("closed started the count again", () => mount() === "count 0Bump", 10_000);
}, 60_000);

// The roundhouse sidebar (sidebar/, package roundhouse-sidebar; test/luau/cases-sidebar.luau runs it on the fake SDK) in a
// real Tern: it installs with no problems, one UI entry and no capabilities; in serve, beside roundhouse (whose host half
// writes the summary it draws), with side tabs (the sidebar holds them and the panel under them), Toggle sidebar mounts it
// with the running session and the question waiting on you, a new tab leaves it there, its rows sit whole inside it (a
// title too long for it cut) at an ordinary and a narrow window width (a shot each), a click on the question opens the
// dashboard, closed until then, on Needs you with the question selected, and Toggle sidebar unmounts it.
test("the sidebar package mounts in Tern's sidebar with roundhouse's summary, stays across a tab change, draws whole at an ordinary and a narrow width and opens the dashboard on an item", async () => {
	expect(run(["tern", "plugin", "install", join(plugin, "sidebar")]).code).toBe(0);
	onEnd(() => run(["tern", "plugin", "remove", "roundhouse-sidebar"]));
	const list = JSON.parse(run(["tern", "plugin", "list", "--json"]).out);
	expect(list.problems).toEqual([]);
	const p = list.plugins.find((x) => x.id === "roundhouse-sidebar");
	expect([p.status, p.window, p.blocks]).toEqual(["ready", true, []]);
	expect(p.ui_entries.map((e) => [e.name, e.capabilities])).toEqual([["dashboard", []], ["indicator", []], ["overview", []], ["sidebar", []]]);
	const a = await project("sidealpha");
	owner(a, 2);
	board(a, {});
	running(a, { runId: "s1", id: "s1", title: "Sidebar at work on a title far too long for the sidebar to show whole", tab: "999" });
	const at = new Date().toISOString();
	writeFileSync(join(a.dir, "fake-kata.json"), JSON.stringify({ issues: { sq: { short_id: "sq", title: "Name the sidebar", status: "open", labels: [], created_at: at,
		metadata: { "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human" }, comments: [{ author: "generator", body: "Decision: left or right?", created_at: at }] } } }));
	setProjects(a.dir);
	onEnd(() => { try { ctl("close"); } catch {} setProjects(); ctl("resize", ...WIDTHS.ordinary); });
	ctl("plugins", "fixtures");
	if (ctl("state").tab_orientation !== "vertical") {
		ctl("plugins", "run", "toggle_tab_orientation");
		onEnd(() => ctl("plugins", "run", "toggle_tab_orientation"));
	}
	const sidebar = () => ctl("tree", "[data-plugin='roundhouse-sidebar'][data-ui='sidebar']").nodes[0] ?? null;
	const command = (id) => ctl("plugins", "run", `plugin.roundhouse-sidebar.${id}`);
	command("toggle");
	onEnd(() => { if (sidebar()) command("toggle"); });
	await until("the sidebar mounted with the session and the question", () => {
		const t = sidebar()?.text ?? "";
		return t.includes("Sidebar at work") && t.includes("Name the sidebar");
	}, 20_000, { why: () => `; the sidebar: ${JSON.stringify(sidebar())}` });
	const tabs = ctl("state").tabs.length;
	ctl("plugins", "run", "new_tab");
	await until("a new tab", () => ctl("state").tabs.length === tabs + 1, 5_000);
	expect(sidebar().text).toContain("Sidebar at work");
	const seen = [];
	for (const [width, size] of [["ordinary", WIDTHS.ordinary], ["narrow", WIDTHS.narrow]]) {
		ctl("resize", ...size);
		ctl("wait", "300");
		const box = sidebar(), rows = ctl("tree", "[data-ui='sidebar'] .rhs-go").nodes;
		if (rows.length < 2) seen.push(`${width}: ${rows.length} rows`);
		for (const b of [...rows, ...ctl("tree", "[data-ui='sidebar'] .rhs-line > *").nodes]) if (!inside(b.rect, box.rect)) seen.push(`${width}: ${b.text} at ${b.rect} outside the sidebar ${box.rect}`);
		shot(`sidebar-${width}`);
	}
	expect(seen).toEqual([]);
	ctl("click", "[data-ui='sidebar'] .rhs-section:first-child .rhs-go");
	await until("the dashboard opened on the question", () => place() === "Needs you" && regions().answer !== null, 20_000, { retry: true });
	expect(textOf(regions().main)).toContain("left or right?");
	command("toggle");
	await until("Toggle sidebar unmounted it", () => sidebar() === null, 10_000);
}, 90_000);

// The status bar indicator and its overview (sidebar/, the `indicator` entry in statusbar.widget and `overview` in
// statusbar.popover; test/luau/cases-sidebar.luau runs them on the fake SDK) in a real Tern: the indicator shows the
// running loop's busy/slots and the question waiting on you, a click opens the overview with its rows and each project's
// Pause and Stop whole inside the window at an ordinary and a narrow width (a shot each), Escape and a click outside
// dismiss it, and Stop in it hands the dashboard the control: it opens, and its own modal asks (nothing stops).
test("the status bar indicator shows the loops, opens an overview that draws whole at an ordinary and a narrow width, dismisses on Escape and outside, and hands Stop to the dashboard's own modal", async () => {
	expect(run(["tern", "plugin", "install", join(plugin, "sidebar")]).code).toBe(0);
	onEnd(() => run(["tern", "plugin", "remove", "roundhouse-sidebar"]));
	const a = await project("baralpha");
	owner(a, 2);
	board(a, {});
	running(a, { runId: "b1", id: "b1", title: "Bar at work on a title far too long for the overview to show whole", tab: "999" });
	const at = new Date().toISOString();
	writeFileSync(join(a.dir, "fake-kata.json"), JSON.stringify({ issues: { bq: { short_id: "bq", title: "Name the bar", status: "open", labels: [], created_at: at,
		metadata: { "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human" }, comments: [{ author: "generator", body: "Decision: left or right?", created_at: at }] } } }));
	setProjects(a.dir);
	onEnd(() => { try { ctl("close"); } catch {} setProjects(); ctl("resize", ...WIDTHS.ordinary); });
	ctl("plugins", "fixtures");
	const mount = (ui) => ctl("tree", `[data-plugin='roundhouse-sidebar'][data-ui='${ui}']`).nodes[0] ?? null;
	await until("the indicator shows the running loop and the question", () => mount("indicator")?.text === "1/21", 20_000, { why: () => `; the indicator: ${JSON.stringify(mount("indicator"))}` });
	expect(mount("overview")).toBeNull(); // merely having the indicator opens nothing
	const seen = [];
	for (const [width, size] of [["ordinary", WIDTHS.ordinary], ["narrow", WIDTHS.narrow]]) {
		ctl("resize", ...size);
		ctl("wait", "300");
		ctl("click", "[data-ui='indicator'] .rhs-ind");
		await until(`the overview opened at the ${width} width`, () => (mount("overview")?.text ?? "").includes("Name the bar"), 10_000, { why: () => `; the overview: ${JSON.stringify(mount("overview"))}` });
		const box = mount("overview"), view = [0, 0, Number(size[0]), Number(size[1])];
		if (!inside(box.rect, view)) seen.push(`${width}: the overview at ${box.rect} outside the window ${view}`);
		const rows = ctl("tree", "[data-ui='overview'] .rhs-go").nodes, buttons = ctl("tree", "[data-ui='overview'] .rhs-ctl").nodes;
		if (rows.length < 3) seen.push(`${width}: ${rows.length} rows`);
		if (buttons.map((b) => b.text).join() !== "Pause,Stop") seen.push(`${width}: controls ${buttons.map((b) => b.text)}`);
		for (const b of [...rows, ...buttons, ...ctl("tree", "[data-ui='overview'] .rhs-line > *").nodes]) if (!inside(b.rect, box.rect)) seen.push(`${width}: ${b.text} at ${b.rect} outside the overview ${box.rect}`);
		shot(`statusbar-${width}`);
		ctl("a11y", "focus", ".rhs-go"); // Tern dismisses a popover on Escape while focus is in it (a mount doesn't take it)
		ctl("key", "Escape");
		await until(`Escape dismissed the overview at the ${width} width`, () => mount("overview") === null, 10_000);
		await until("focus went back to the terminal", () => String(ctl("state").focused_element).startsWith("textarea"), 5_000);
	}
	expect(seen).toEqual([]);
	ctl("resize", ...WIDTHS.ordinary);
	ctl("wait", "300");
	ctl("click", "[data-ui='indicator'] .rhs-ind");
	await until("the overview opened again", () => mount("overview") !== null, 10_000);
	ctl("click", "900", "300");
	await until("a click outside dismissed it", () => mount("overview") === null, 10_000);
	ctl("click", "[data-ui='indicator'] .rhs-ind");
	await until("the overview opened once more", () => mount("overview") !== null, 10_000);
	ctl("click", "[data-ui='overview'] .rhs-section:last-child .rhs-ctl:last-child");
	const modal = () => within(ctl("tree").tree, "sf-ov-card").find((c) => within(c, "sf-btn-label").some((n) => n.text === "Let them finish")) ?? null;
	await until("Stop opened the dashboard's own modal", () => modal(), 20_000, { retry: true });
	expect(mount("overview")).toBeNull();
	ctl("key", "Escape"); // Cancel: nothing stops
	await until("the modal gone", () => !modal(), 5_000);
	expect(existsSync(join(a.dir, ".git/roundhouse/loop.lock/owner.json"))).toBe(true); // the loop's still there
}, 120_000);

// The dashboard preview (sidebar/, the `dashboard` entry in overlay.modal; test/luau/cases-dashboard.luau and
// cases-controls.luau run it on the fake SDK) in a real Tern, on the model roundhouse's host half writes (shell.json): at an
// ordinary width its rail beside the Overview, a card's head opening the project's page with its tabs; at a narrow one the
// head's jump menu in the rail's place; each with its controls whole inside the preview and the preview inside the window
// (a shot each): the all-actions, the card's loop controls, Stop's strip in place (Cancel sends nothing: the loop's
// still there) and the Slots panel with its stepper; its Sessions tab's cards and a session's inspector, its Needs you
// inbox with a question's item (its reply field and Reply), and its Issues tab's tree and an issue's sheet (read through
// `roundhouse issue` on the fake kata), each beside its list at the ordinary width and in its place under Back at the
// narrow one; its Board's columns with that issue's card selected and scrolled into view, beside the shared sheet at the
// ordinary width and under it (Back) at the narrow one; its Feed tab's charts and entries whole, Show more keeping the
// reader's place, an entry's issue opening its sheet on the Issues tab; and Escape dismissing it.
test("the dashboard preview mounts with roundhouse's overview, draws its rail or its narrow jump menu whole at an ordinary and a narrow width, opens a project's tabs and its issues and dismisses on Escape", async () => {
	expect(run(["tern", "plugin", "install", join(plugin, "sidebar")]).code).toBe(0);
	onEnd(() => run(["tern", "plugin", "remove", "roundhouse-sidebar"]));
	const list = JSON.parse(run(["tern", "plugin", "list", "--json"]).out);
	expect(list.problems).toEqual([]);
	expect(list.plugins.find((x) => x.id === "roundhouse-sidebar").ui_entries.find((e) => e.name === "dashboard").capabilities).toEqual([]);
	const a = await project("dashalpha");
	owner(a, 2);
	board(a, {});
	running(a, { runId: "d1", id: "d1", title: "Dashboard at work on a title far too long for a narrow card to show whole", tab: "999" });
	// sixty-one feed entries over the last hour (a page and more), dq's among them, and two landings for the charts
	const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
	a.put("feed.jsonl", [...Array.from({ length: 60 }, (_, i) => ({ time: ago(62 - i), level: i % 9 ? "info" : "warn", issue: i % 2 ? "dq" : null, text: `step ${i} of the dashboard's loop` })),
		{ time: ago(1), level: "info", issue: "dq", text: "dq landed at 0ec731b3: checked none (no open issue is tied to it) · updated none" }].map((e) => JSON.stringify(e)).join("\n") + "\n");
	for (const [n, min] of [[1, 2], [2, 26 * 60]]) a.put(`published/${String(n).padStart(40, "0")}.json`, { sha: String(n).padStart(40, "0"), branch: `roundhouse/d${n}`, at: ago(min), remote: "origin", push: "pushed" });
	const at = new Date().toISOString();
	writeFileSync(join(a.dir, "fake-kata.json"), JSON.stringify({ issues: { dq: { short_id: "dq", title: "Name the shell", status: "open", labels: [], created_at: at,
		metadata: { "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human" }, comments: [{ author: "generator", body: "Decision: left or right?", created_at: at }] } } }));
	setProjects(a.dir);
	onEnd(() => { try { ctl("close"); } catch {} setProjects(); ctl("resize", ...WIDTHS.ordinary); });
	ctl("plugins", "fixtures");
	const mount = () => ctl("tree", "[data-plugin='roundhouse-sidebar'][data-ui='dashboard']").nodes[0] ?? null;
	const nodes = (sel) => ctl("tree", `[data-ui='dashboard'] ${sel}`).nodes.filter((n) => n.rect[2] > 0 && n.rect[3] > 0);
	const toggle = () => ctl("plugins", "run", "plugin.roundhouse-sidebar.dashboard");
	onEnd(() => { if (mount()) toggle(); });
	const seen = [];
	for (const [width, size] of [["ordinary", WIDTHS.ordinary], ["narrow", ["620", "800"]]]) {
		ctl("resize", ...size);
		ctl("wait", "300");
		setNav("overview"); // each width from the Overview with nothing kept: the last one's selections and open sheets kept otherwise
		toggle();
		await until(`the preview at the ${width} width with the project and the question`, () => {
			const t = nodes(":is(.rhd-card-top, .rhs-go, .rhd-entry)").map((n) => n.text).join(" ");
			return t.includes("dashalpha") && t.includes("1 needs you") && t.includes("Dashboard at work");
		}, 20_000, { why: () => `; the preview: ${JSON.stringify(mount())}` });
		ctl("wait", "400");
		const box = nodes(".rhd")[0], view = [0, 0, Number(size[0]), Number(size[1])];
		if (!inside(box.rect, view)) seen.push(`${width}: the preview at ${box.rect} outside the window ${view}`);
		const wide = width === "ordinary";
		if ((nodes(".rhd-entry").length >= 3) !== wide) seen.push(`${width}: ${nodes(".rhd-entry").length} rail entries drawn`);
		if ((nodes(".rhd-jump").length === 1) === wide) seen.push(`${width}: the jump menu ${wide ? "drawn" : "missing"}`);
		// skip: nodes (an open sheet) whose own controls scroll with the tab's body, their sides checked on their own
		const whole = (skip = []) => {
			const b = nodes(".rhd")[0].rect;
			for (const n of nodes(":is(.rhd-button, .rhd-jump, .rhd-entry, .rhd-tab, .rhd-card-top, .rhd-tile, .rhs-go, .rhd-step, .rhd-fold)")) if (!inside(n.rect, b) && !skip.some((s) => inside(n.rect, s.rect))) seen.push(`${width}: ${n.text} at ${n.rect} outside the preview ${b}`);
		};
		whole();
		if (nodes("[aria-label='All projects'] .rhd-button").length !== 4) seen.push(`${width}: the all-actions and Add project not drawn`);
		shot(`dashboard-${width}`);
		// Stop asks in place; Cancel closes it, sending nothing
		ctl("click", "[data-ui='dashboard'] .rhd-card .rhd-button[data-variant='danger']");
		await until(`Stop's strip at the ${width} width`, () => nodes(".rhd-confirm .rhd-button").length === 3, 10_000, { why: () => `; the preview: ${JSON.stringify(mount())}` });
		ctl("wait", "300");
		whole();
		shot(`dashboard-${width}-stop`);
		ctl("click", "[data-ui='dashboard'] .rhd-confirm .rhd-button");
		await until("Cancel closed it", () => nodes(".rhd-confirm").length === 0, 10_000);
		// the Slots panel: its stepper, Apply, Close and the preview (no dashboard open: it says so, opening none)
		ctl("click", "[data-ui='dashboard'] .rhd-card [role='toolbar'] .rhd-button:last-child");
		await until(`the Slots panel at the ${width} width`, () => nodes(".rhd-panel .rhd-step").length === 2, 10_000, { why: () => `; the preview: ${JSON.stringify(mount())}` });
		ctl("click", "[data-ui='dashboard'] .rhd-panel .rhd-step:last-of-type");
		await until("the count stepped", () => nodes(".rhd-step-value")[0]?.text === "3", 10_000);
		ctl("wait", "300");
		whole();
		shot(`dashboard-${width}-slots`);
		ctl("click", "[data-ui='dashboard'] .rhd-panel .rhd-actions .rhd-button:last-child");
		await until("Close closed it", () => nodes(".rhd-panel").length === 0, 10_000);
		expect(existsSync(join(a.dir, ".git/roundhouse/loop.lock/owner.json"))).toBe(true); // nothing stopped
		ctl("click", "[data-ui='dashboard'] .rhd-card-top");
		await until(`the project's page at the ${width} width`, () => nodes(".rhd-tab").length === 5, 10_000, { why: () => `; the preview: ${JSON.stringify(mount())}` });
		ctl("wait", "300");
		whole();
		shot(`dashboard-${width}-project`);
		// its Sessions tab: d1's card, then its inspector (beside the cards at the ordinary width, in their place under Back
		// at the narrow one)
		ctl("click", "[data-ui='dashboard'] .rhd-tab:nth-child(1)");
		await until(`its Sessions tab at the ${width} width`, () => nodes(".rhx-card").some((n) => n.text.includes("Dashboard at work")), 20_000, { why: () => `; the tab: ${nodes(".rhd-tab-body")[0]?.text}` });
		ctl("wait", "300");
		whole();
		for (const n of nodes(":is(.rhx-card, .rhx-pager .rhd-button)")) if (!inside(n.rect, nodes(".rhd")[0].rect)) seen.push(`${width}: ${n.text} at ${n.rect} outside the preview`);
		shot(`dashboard-${width}-sessions`);
		ctl("click", "[data-ui='dashboard'] .rhx-group .rhx-card:first-child");
		await until(`d1's inspector at the ${width} width`, () => nodes(".rhi-sheet .rhx-facts").length > 0 && nodes(".rhi-sheet .rhx-trace").length > 0, 10_000, { why: () => `; the tab: ${nodes(".rhd-tab-body")[0]?.text}` });
		ctl("wait", "300");
		{
			const b = nodes(".rhd")[0].rect;
			for (const n of nodes(".rhi-sheet :is(button, .rhi-sheet-title, .rhx-facts)")) if (n.rect[0] < b[0] || n.rect[0] + n.rect[2] > b[0] + b[2]) seen.push(`${width}: ${n.text} at ${n.rect} past the preview's sides ${b}`);
			if ((nodes(".rhx-list").length === 1) !== wide) seen.push(`${width}: the cards ${wide ? "missing beside" : "drawn under"} the inspector`);
			if ((nodes(".rhi-back").length === 1) === wide) seen.push(`${width}: Back ${wide ? "drawn" : "missing"}`);
		}
		shot(`dashboard-${width}-session`);
		ctl("click", "[data-ui='dashboard'] .rhd-tab:nth-child(2)");
		await until(`its Needs you tab at the ${width} width`, () => (nodes(".rhd-tab-body")[0]?.text ?? "").includes("Name the shell"), 10_000);
		shot(`dashboard-${width}-needs`);
		// its Needs you item: dq's question, its reply field and Reply whole, beside the list at the ordinary width and in its
		// place under Back at the narrow one
		ctl("click", "[data-ui='dashboard'] .rhn-row");
		await until(`dq's item at the ${width} width`, () => (nodes(".rhn-item")[0]?.text ?? "").includes("Decision: left or right?") && nodes(".rhn-item textarea").length === 1, 10_000, { why: () => `; the tab: ${nodes(".rhd-tab-body")[0]?.text}` });
		ctl("wait", "300");
		{
			const b = nodes(".rhd")[0].rect;
			for (const n of nodes(".rhn-item :is(button, textarea, .rhi-sheet-title)")) if (n.rect[0] < b[0] || n.rect[0] + n.rect[2] > b[0] + b[2]) seen.push(`${width}: ${n.text} at ${n.rect} past the preview's sides ${b}`);
			if ((nodes(".rhn-list").length === 1) !== wide) seen.push(`${width}: the inbox's list ${wide ? "missing beside" : "drawn under"} its item`);
			if ((nodes(".rhn-item .rhi-back").length === 1) === wide) seen.push(`${width}: the item's Back ${wide ? "drawn" : "missing"}`);
		}
		shot(`dashboard-${width}-needs-item`);
		if (!wide) {
			ctl("click", "[data-ui='dashboard'] .rhn-item .rhi-back");
			await until("Back to the inbox's list", () => nodes(".rhn-list").length === 1, 10_000);
		}
		// its Issues tab, under Priority (dq waits on you: it's no pick, so Queue's list is empty), then dq's sheet
		ctl("click", "[data-ui='dashboard'] .rhd-tab:nth-child(3)");
		await until(`its Issues tab at the ${width} width`, () => nodes(".rhi-head").length === 1, 10_000, { why: () => `; the preview: ${JSON.stringify(mount())}` });
		ctl("click", "[data-ui='dashboard'] .rhi-seg-b:nth-child(2)");
		await until(`the tree at the ${width} width`, () => nodes(".rhi-row").some((n) => n.text.includes("Name the shell")), 20_000, { why: () => `; the tab: ${nodes(".rhd-tab-body")[0]?.text}` });
		ctl("wait", "300");
		whole();
		for (const n of nodes(":is(.rhi-row, .rhi-seg-b, .rhi-input)")) if (!inside(n.rect, nodes(".rhd")[0].rect)) seen.push(`${width}: ${n.text} at ${n.rect} outside the preview`);
		shot(`dashboard-${width}-issues`);
		ctl("click", "[data-ui='dashboard'] .rhi-row");
		await until(`dq's sheet at the ${width} width`, () => (nodes(".rhi-detail")[0]?.text ?? "").includes("Decision: left or right?"), 30_000, { why: () => `; the sheet: ${nodes(".rhi-sheet")[0]?.text}` });
		ctl("wait", "300");
		const b = nodes(".rhd")[0].rect;
		for (const n of nodes(".rhi-sheet :is(button, textarea, .rhi-sheet-title)")) if (n.rect[0] < b[0] || n.rect[0] + n.rect[2] > b[0] + b[2]) seen.push(`${width}: ${n.text} at ${n.rect} past the preview's sides ${b}`);
		if ((nodes(".rhi-list").length === 1) !== wide) seen.push(`${width}: the list ${wide ? "missing beside" : "drawn under"} the sheet`);
		if ((nodes(".rhi-back").length === 1) === wide) seen.push(`${width}: Back ${wide ? "drawn" : "missing"}`);
		shot(`dashboard-${width}-issue`);
		// its Board: the default columns and Done, dq's card (Blocked, the last open column) selected, the sheet still open:
		// beside the columns at the ordinary width (which then run past their box: dq's column scrolled into view), in
		// their place at the narrow one, where Back shows the columns with dq's card in view
		ctl("click", "[data-ui='dashboard'] .rhd-tab:nth-child(4)");
		const columns = () => ctl("tree", "[data-ui='dashboard'] .rhb-col").nodes.length === 9;
		// narrow, the open sheet hides the columns: the tab's text holds them
		await until(`its Board at the ${width} width`, () => (wide ? columns() : (nodes(".rhd-tab-body")[0]?.text ?? "").includes("Blocked1")), 10_000, { why: () => `; the tab: ${nodes(".rhd-tab-body")[0]?.text}` });
		await until(`dq's sheet beside the Board at the ${width} width`, () => (nodes(".rhi-detail")[0]?.text ?? "").includes("Decision: left or right?"), 30_000, { why: () => `; the tab: ${nodes(".rhd-tab-body")[0]?.text}` });
		const cardInView = () => {
			const cols = nodes(".rhb-cols")[0], card = nodes(".rhb-card[aria-selected='true']")[0];
			return cols && card && card.text.includes("Name the shell") && card.rect[0] >= cols.rect[0] - 1 && card.rect[0] + card.rect[2] <= cols.rect[0] + cols.rect[2] + 1;
		};
		if (wide) {
			await until(`dq's card scrolled into view at the ${width} width`, cardInView, 10_000, { why: () => `; the columns: ${JSON.stringify(nodes(".rhb-cols")[0]?.rect)}, the card: ${JSON.stringify(nodes(".rhb-card[aria-selected='true']")[0]?.rect)}` });
		} else if (nodes(".rhb-cols").length !== 0 || nodes(".rhi-back").length !== 1) {
			seen.push(`${width}: the Board's sheet not in the columns' place under Back`);
		}
		ctl("wait", "300");
		whole(nodes(".rhi-sheet"));
		for (const n of nodes(".rhi-sheet :is(button, textarea, .rhi-sheet-title)")) if (n.rect[0] < b[0] || n.rect[0] + n.rect[2] > b[0] + b[2]) seen.push(`${width}: ${n.text} at ${n.rect} past the preview's sides ${b}`);
		shot(`dashboard-${width}-board-sheet`);
		if (!wide) {
			ctl("click", "[data-ui='dashboard'] .rhi-back");
			await until(`the Board's columns again with dq's card in view at the ${width} width`, () => columns() && cardInView(), 10_000, { why: () => `; the columns: ${JSON.stringify(nodes(".rhb-cols")[0]?.rect)}, the card: ${JSON.stringify(nodes(".rhb-card[aria-selected='true']")[0]?.rect)}` });
			ctl("wait", "300");
			whole();
			shot(`dashboard-${width}-board`);
		}
		for (const n of nodes(".rhb-col .rhs-section-head")) if (n.rect[2] < 40) seen.push(`${width}: a Board column head squeezed to ${n.rect[2]} px`);
		// its Feed tab: the charts and the entries whole in the preview; Show more keeps the last entry read where it was;
		// an entry's issue opens its sheet on the Issues tab
		ctl("click", "[data-ui='dashboard'] .rhd-tab:nth-child(5)");
		await until(`its Feed tab at the ${width} width`, () => nodes(".rhfd-entry").length === 50 && nodes(".rhfd-canvas").length === 2, 20_000, { why: () => `; the preview: ${JSON.stringify(mount())?.slice(0, 3000)}` });
		ctl("wait", "300");
		// the entries run past the preview's height (it scrolls): only their sides are checked
		{
			const b = nodes(".rhd")[0].rect;
			for (const n of nodes(":is(.rhfd-chart, .rhfd-head, .rhfd-rule, .rhfd-entry .rhfd-line)")) if (n.rect[0] < b[0] || n.rect[0] + n.rect[2] > b[0] + b[2]) seen.push(`${width}: ${n.text.slice(0, 40)} at ${n.rect} past the preview's sides ${b}`);
			const [heat, today] = nodes(".rhfd-canvas");
			if (Math.round(heat.rect[2]) !== 370 || Math.round(heat.rect[3]) !== 112 || Math.round(today.rect[2]) !== 288 || Math.round(today.rect[3]) !== 70) seen.push(`${width}: the charts drawn at ${heat.rect} and ${today.rect}`);
		}
		shot(`dashboard-${width}-feed`);
		// the reader at the end of the page: Show more in view, then pressed
		ctl("a11y", "scroll-into-view", ".rhfd-more");
		ctl("wait", "300");
		const last = () => nodes(".rhfd-entry").find((n) => n.text.includes("step 11 of"))?.rect;
		const before = last();
		ctl("click", "[data-ui='dashboard'] .rhfd-more");
		await until(`Show more at the ${width} width`, () => nodes(".rhfd-entry").length === 61, 10_000);
		ctl("wait", "300");
		if (!before || !last() || Math.abs(last()[1] - before[1]) > 60) seen.push(`${width}: Show more moved the last entry read from ${before} to ${last()}`);
		shot(`dashboard-${width}-feed-more`);
		ctl("click", "[data-ui='dashboard'] .rhfd-issue");
		await until(`dq's sheet from the Feed at the ${width} width`, () => nodes(".rhd-tab[aria-selected='true']")[0]?.text.startsWith("Issues") && (nodes(".rhi-detail")[0]?.text ?? "").includes("Decision: left or right?"), 30_000, { why: () => `; the tab: ${nodes(".rhd-tab-body")[0]?.text}` });
		ctl("click", "[data-ui='dashboard'] .rhd-tab:nth-child(2)");
		await until(`its Needs you tab again at the ${width} width`, () => (nodes(".rhd-tab-body")[0]?.text ?? "").includes("Name the shell") && nodes(".rhi-head").length === 0, 10_000);
		ctl("a11y", "focus", ".rhd-tab"); // Tern dismisses a modal mount on Escape while focus is in it
		ctl("key", "Escape");
		await until(`Escape dismissed the preview at the ${width} width`, () => mount() === null, 10_000);
		toggle(); // reopened on the kept project page and tab, then back to the Overview for the next width
		await until("the kept page", () => nodes(".rhd-tab").length === 5 && nodes(".rhd-tab[aria-selected='true']")[0]?.text.startsWith("Needs you"), 10_000);
		if (wide) {
			ctl("click", "[data-ui='dashboard'] .rhd-entry");
			await until("the Overview again", () => nodes(".rhd-card-top").length === 1, 10_000);
		}
		toggle();
		await until("closed", () => mount() === null, 10_000);
	}
	expect(seen).toEqual([]);
}, 180_000);

// The dashboard preview's forms (sidebar/forms.luau; test/luau/cases-forms.luau runs them on the fake SDK) in a real Tern,
// with roundhouse's dashboard open to run what they ask: at an ordinary and a narrow width, Add project (its choices as
// roundhouse project candidates answers them, then Add with nothing picked: its refusal in place, announced), a project's
// Set up panel (its check and kata project fields) and the Settings page roundhouse config view reads, each with its
// controls whole across the preview (a shot each, `forms-*.png`).
test("the dashboard preview's Add project, Set up and Settings draw their native controls whole at an ordinary and a narrow width", async () => {
	expect(run(["tern", "plugin", "install", join(plugin, "sidebar")]).code).toBe(0);
	onEnd(() => run(["tern", "plugin", "remove", "roundhouse-sidebar"]));
	const a = await project("formalpha");
	const d = await repo("formdelta");
	setProjects(a.dir, d.dir);
	onEnd(() => { try { ctl("close"); } catch {} setProjects(); ctl("resize", ...WIDTHS.ordinary); });
	ctl("plugins", "fixtures");
	ctl("plugins", "run", "plugin.roundhouse.loops"); // the dashboard the forms' requests go to
	await until("both listed", () => shown().includes("formalpha") && shown().includes("formdelta"), 20_000);
	const mount = () => ctl("tree", "[data-plugin='roundhouse-sidebar'][data-ui='dashboard']").nodes[0] ?? null;
	const nodes = (sel) => ctl("tree", `[data-ui='dashboard'] ${sel}`).nodes.filter((n) => n.rect[2] > 0 && n.rect[3] > 0);
	const toggle = () => ctl("plugins", "run", "plugin.roundhouse-sidebar.dashboard");
	onEnd(() => { if (mount()) toggle(); });
	const press = (sel, text) => {
		const n = nodes(sel).find((x) => (x.text ?? "").startsWith(text));
		if (n) ctl("click", String(n.rect[0] + n.rect[2] / 2), String(n.rect[1] + n.rect[3] / 2));
		return Boolean(n);
	};
	const why = () => `; the preview: ${JSON.stringify(mount())}`;
	const seen = [];
	// opens the preview on entry (its kept navigation), closing it first when it's up
	const open = async (entry, ready) => {
		if (mount()) { toggle(); await until("closed", () => mount() === null, 10_000); }
		setNav(entry);
		ctl("wait", "200");
		toggle();
		await until(`the preview on ${entry}`, ready, 20_000, { why });
	};
	for (const [width, size] of [["ordinary", WIDTHS.ordinary], ["narrow", ["620", "800"]]]) {
		ctl("resize", ...size);
		ctl("wait", "300");
		// across the preview: a page may scroll, but no control is cut at its sides
		const across = (what) => {
			const b = nodes(".rhd")[0].rect;
			for (const n of nodes(":is(.rhd-button, .rhf-input, .rhf-select, .sf-switch, .rhf-info)")) {
				if (n.rect[0] < b[0] - 0.5 || n.rect[0] + n.rect[2] > b[0] + b[2] + 0.5) seen.push(`${width} ${what}: ${n.text ?? "a control"} at ${n.rect} cut by the preview ${b}`);
			}
		};
		// Add project, from the Overview's head: its choices come from roundhouse project candidates; Add with nothing
		// picked is refused in place
		await open("overview", () => nodes(".rhd-card-top").length === 2);
		ctl("click", "[data-ui='dashboard'] [aria-label='All projects'] .rhd-button:nth-child(4)");
		await until(`Add project at the ${width} width, its choices in`, () => nodes(".sf-select-v").length === 1 && !nodes(".sf-select-v")[0].text.startsWith("Looking"), 30_000, { why });
		ctl("click", "[data-ui='dashboard'] [aria-label='Add project'] .rhd-button[data-variant='primary']");
		await until("its refusal", () => nodes(".rhf-field .rhd-fail").length === 1, 10_000, { why });
		ctl("wait", "300");
		across("Add project");
		shot(`forms-${width}-add`);
		// Set up: formdelta's panel with its two fields
		await open(d.dir, () => nodes(".rhd-page-name")[0]?.text === "formdelta");
		await until(`Set up's panel at the ${width} width`, () => nodes(".rhd-panel .rhf-input").length === 2 || (press(".rhd-button", "Set up…") && false), 10_000, { why });
		ctl("wait", "300");
		across("Set up");
		shot(`forms-${width}-setup`);
		// Settings: formalpha's page as roundhouse config view reads it
		await open(a.dir, () => nodes(".rhd-page-name")[0]?.text === "formalpha");
		press(".rhd-button", "Settings");
		await until(`Settings at the ${width} width, read`, () => nodes(".rhf-row").length > 10 && nodes(".sf-switch").length > 0, 30_000, { why });
		ctl("wait", "300");
		across("Settings");
		shot(`forms-${width}-settings`);
		toggle();
		await until("closed", () => mount() === null, 10_000);
	}
	expect(seen).toEqual([]);
}, 180_000);

// The dashboard preview taking the entry points (sidebar/window.luau's goTo; test/luau/cases-dashboard-routes.luau and
// cases-dashboard-restore.luau run it on the fake SDK) in a real Tern, its switch on, through the packaged copies: at an
// ordinary and a narrow width, roundhouse's own palette commands (Open overview, Stop all, Settings, Add project…, handed
// over across the two packages) and the sidebar's press on a running session open the preview on their target; its keys
// help and Stop all's strip draw whole (a shot each, `routes-*.png`, and the help again in the dark theme); a draft typed in
// Needs you comes back when the preview goes and opens again. (The right-click menus are Tern's own, drawn on the press the
// Luau cases make: `tern ctl`'s right-click reaches no contextmenu binding in serve.)
test("the dashboard preview takes the entry points: roundhouse's palette and the sidebar open it on their target, its help draws whole, and a draft comes back", async () => {
	expect(run(["tern", "plugin", "install", join(plugin, "sidebar")]).code).toBe(0);
	onEnd(() => run(["tern", "plugin", "remove", "roundhouse-sidebar"]));
	const a = await project("routealpha");
	owner(a, 2);
	board(a, {});
	running(a, { runId: "r1", id: "r1", title: "Route the entry points", tab: "999" });
	const at = new Date().toISOString();
	writeFileSync(join(a.dir, "fake-kata.json"), JSON.stringify({ issues: { rq: { short_id: "rq", title: "Pick a route", status: "open", labels: [], created_at: at,
		metadata: { "work.status": "blocked", "work.status_before": "ready", "work.attention": "needs-human" }, comments: [{ author: "generator", body: "Which way?", created_at: at }] } } }));
	setProjects(a.dir);
	setNav("overview");
	onEnd(() => { try { ctl("close"); } catch {} setProjects(); ctl("resize", ...WIDTHS.ordinary); });
	ctl("plugins", "fixtures");
	if (ctl("state").tab_orientation !== "vertical") { // the sidebar's slot shows with vertical tabs
		ctl("plugins", "run", "toggle_tab_orientation");
		onEnd(() => ctl("plugins", "run", "toggle_tab_orientation"));
	}
	const mount = () => ctl("tree", "[data-plugin='roundhouse-sidebar'][data-ui='dashboard']").nodes[0] ?? null;
	const nodes = (sel) => ctl("tree", `[data-ui='dashboard'] ${sel}`).nodes.filter((n) => n.rect[2] > 0 && n.rect[3] > 0);
	const toggle = () => ctl("plugins", "run", "plugin.roundhouse-sidebar.dashboard");
	const take = () => ctl("plugins", "run", "plugin.roundhouse-sidebar.preview-entries");
	take();
	onEnd(() => { take(); if (mount()) toggle(); });
	const why = () => `; the preview: ${JSON.stringify(mount())?.slice(0, 3000)}`;
	// where the preview is: the rail's current entry, or the narrow jump menu's label
	const where = () => (nodes(".rhd-entry[aria-current='page']")[0] ?? nodes(".rhd-jump")[0])?.text ?? "";
	const seen = [];
	for (const [width, size] of [["ordinary", WIDTHS.ordinary], ["narrow", ["620", "800"]]]) {
		ctl("resize", ...size);
		ctl("wait", "300");
		const whole = (sel, what) => {
			const b = nodes(".rhd")[0].rect;
			for (const n of nodes(sel)) if (!inside(n.rect, b)) seen.push(`${width} ${what}: ${n.text} at ${n.rect} outside the preview ${b}`);
		};
		// roundhouse's palette: Open overview, then Stop all (its strip, in place), Settings and Add project…
		ctl("plugins", "run", "plugin.roundhouse.loops");
		await until(`Open overview opened the preview at the ${width} width`, () => mount() && where().startsWith("Overview") && nodes(".rhd-card-top").length === 1, 20_000, { why });
		ctl("plugins", "run", "plugin.roundhouse.stop-all");
		await until(`Stop all's strip at the ${width} width`, () => nodes(".rhd-confirm .rhd-button").length >= 2, 10_000, { why });
		ctl("wait", "300");
		whole(".rhd-confirm .rhd-button", "Stop all");
		shot(`routes-${width}-stop-all`);
		ctl("click", "[data-ui='dashboard'] .rhd-confirm .rhd-button");
		await until("Cancel closed it", () => nodes(".rhd-confirm").length === 0, 10_000);
		expect(existsSync(join(a.dir, ".git/roundhouse/loop.lock/owner.json"))).toBe(true); // nothing stopped
		ctl("plugins", "run", "plugin.roundhouse.settings");
		await until(`Settings at the ${width} width`, () => where().startsWith("Settings"), 10_000, { why });
		ctl("plugins", "run", "plugin.roundhouse.add");
		await until(`Add project at the ${width} width`, () => where().startsWith("Add project") && nodes("[aria-label='Add project']").length > 0, 10_000, { why });
		// the keys help for the page shown, from the dock's ?; Escape closes it, the preview stays
		ctl("plugins", "run", "plugin.roundhouse.loops");
		await until("the Overview again", () => where().startsWith("Overview") && nodes(".rhd-card-top").length === 1, 10_000, { why });
		ctl("click", "[data-ui='dashboard'] .rhd-dock [aria-label='Keys']");
		await until(`the keys help at the ${width} width`, () => nodes(".rhd-help .rhd-help-row").length > 3, 10_000, { why });
		ctl("wait", "300");
		whole(".rhd-help :is(.rhd-help-row, .rhd-button)", "help");
		shot(`routes-${width}-help`);
		ctl("key", "Escape");
		await until("Escape closed the help", () => nodes(".rhd-help").length === 0 && mount(), 10_000, { why });
		toggle();
		await until("closed", () => mount() === null, 10_000);
		// the sidebar's press on the running session: the preview on its Sessions tab with it selected (its tab isn't open)
		ctl("plugins", "run", "plugin.roundhouse-sidebar.toggle");
		await until("the sidebar", () => ctl("tree", "[data-ui='sidebar'] .rhs-go").nodes.some((n) => n.text.includes("Route the entry points")), 20_000);
		const row = ctl("tree", "[data-ui='sidebar'] .rhs-go").nodes.find((n) => n.text.includes("Route the entry points"));
		ctl("click", String(row.rect[0] + row.rect[2] / 2), String(row.rect[1] + row.rect[3] / 2));
		// selected: its card beside the inspector, or (narrow) the inspector in the cards' place under Back
		await until(`the session selected in the preview at the ${width} width`, () => mount() && (width === "ordinary" ? nodes(".rhx-card[aria-selected='true']").some((n) => n.text.includes("Route the entry points"))
			: nodes(".rhi-back").length === 1 && (nodes(".rhi-sheet")[0]?.text ?? "").includes("Route the entry points")), 20_000, { why: () => `; the tab: ${nodes(".rhd-tab[aria-selected='true']")[0]?.text}; its body: ${nodes(".rhd-tab-body")[0]?.text?.slice(0, 1500)}${why()}` });
		ctl("wait", "300");
		shot(`routes-${width}-session`);
		toggle();
		await until("closed", () => mount() === null, 10_000);
		ctl("plugins", "run", "plugin.roundhouse-sidebar.toggle");
	}
	// a draft typed in Needs you, back when the preview goes and opens again; then the help in the dark theme
	ctl("resize", ...WIDTHS.ordinary);
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await until("the preview", () => mount() && nodes(".rhd-entry").length > 2, 20_000, { why });
	ctl("click", "[data-ui='dashboard'] .rhd-entry:nth-child(2)");
	await until("Needs you with rq", () => nodes(".rhn-item textarea").length === 1 || (nodes("[role='option']").some((n) => n.text.includes("Pick a route")) && (ctl("click", "[data-ui='dashboard'] [role='option']"), false)), 20_000, { why });
	ctl("click", "[data-ui='dashboard'] .rhn-item textarea");
	ctl("type", "Left-then-right");
	ctl("wait", "300");
	toggle();
	await until("closed", () => mount() === null, 10_000);
	toggle();
	await until("the draft back in its field", () => (nodes(".rhn-item textarea")[0]?.value ?? nodes(".rhn-item textarea")[0]?.text ?? "").includes("Left-then-right"), 20_000, { why: () => `; the field: ${JSON.stringify(nodes(".rhn-item textarea")[0])}${why()}` });
	const dark = ctl("state").theme_dark;
	ctl("plugins", "run", "plugin.roundhouse.loops");
	await until("the Overview", () => where().startsWith("Overview"), 10_000, { why });
	ctl("click", "[data-ui='dashboard'] .rhd-dock [aria-label='Keys']");
	await until("the keys help", () => nodes(".rhd-help .rhd-help-row").length > 3, 10_000, { why });
	if (dark) {
		ctl("prefs", "preview", String(dark));
		ctl("wait", "400");
		shot("routes-ordinary-help-dark");
		ctl("prefs", "close");
	}
	expect(seen).toEqual([]);
}, 240_000);
