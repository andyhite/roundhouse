// The Roundhouse block's two modes: the Overview (every project once, with its loop state, sessions, queue and
// needs-you count, and its controls) and a project's own mode (only its rows, counts equal the Overview row's), the
// title and status line still counting across all projects, and the palette command opening a pane's project.
// In a Tern of its own (test/tern-harness.js), beside the other plugin test files.
import { afterAll, beforeAll, expect } from "bun:test";
import { activeView, board, button, click, ctl, groupHeads, modeProject, owner, project, projectRow, repo, running, setProjects, shellIn, shot, shown, showView, start, stop, tabOf, test, texts, textsIn, until } from "./tern-harness.js";

beforeAll(start);
afterAll(stop);

test("the Overview lists each project once with its counts and controls; a project's mode shows only its rows, matching the Overview's counts, and Esc returns", async () => {
	const now = Date.now();
	const [pa, pb, pc] = ["pma", "pmb", "pmc"].map((n) => project(n));
	const queued = (id) => ({ ready: [{ role: "generator", id: `${id}3`, title: `${id} queued work`, priority: 2, held: null }], notReady: [{ id: `${id}4`, title: `${id} later work`, priority: 3, why: "waits for intake" }] });
	const done = (id) => JSON.stringify({ runId: `${id}d`, id, title: `${id} finished`, role: "generator", start: now - 40 * 60_000, end: new Date(now - 30 * 60_000).toISOString(), exit: 0, status: "open", labels: ["needs-review"], landed: false, notes: [], omp: null }) + "\n";
	for (const [r, id] of [[pa, "xa"], [pb, "xb"]]) {
		owner(r, 2);
		running(r, { runId: `${id}1`, id: `${id}1`, title: `${id}1 session` });
		r.put("log.jsonl", done(`${id}2`));
		r.put("feed.jsonl", JSON.stringify({ time: new Date(now - 60_000).toISOString(), level: "info", issue: `${id}1`, text: `${id} feed entry` }) + "\n");
	}
	running(pa, { runId: "xa5", id: "xa5", title: "xa5 stuck session", state: "blocked", reason: "claim intent left by a crashed loop" });
	board(pa, { alerts: { xa1: "approval" }, queue: queued("xa") });
	board(pb, { alerts: { xb1: "stuck" }, queue: queued("xb") });
	setProjects(pa.dir, pb.dir, pc.dir);
	ctl("plugins", "fixtures");
	const inB = await shellIn(pb.dir);
	ctl("resize", "5800", "800");
	ctl("plugins", "run", "plugin.roundhouse.loops");

	// Overview: each project once, with its cells; the head's buttons; a row's card has its controls
	await until("the Overview", () => activeView() === "Projects" && ["pma", "pmb", "pmc"].every((n) => projectRow(n)), 15_000, { why: () => `: ${activeView()} / ${shown().slice(0, 800)}` });
	const cells = (n) => textsIn(projectRow(n));
	const cellsOf = (n) => projectRow(n).children.filter((c) => c.role === "cell").map((c) => textsIn(c).join("").trim());
	const [a, b, c] = ["pma", "pmb", "pmc"].map(cellsOf);
	for (const [row, name] of [[a, "pma"], [b, "pmb"], [c, "pmc"]]) expect([row.length, row[0]]).toEqual([7, name]); // with Check (dn5z)
	expect([a[1], b[1], c[1]]).toEqual(["running", "running", "stopped"]);
	expect([a[2], a[3]]).toEqual(["2", "1"]); // Sessions, Queue
	expect([b[2], b[3]]).toEqual(["1", "1"]);
	expect(cells("pma").filter((t) => t === "pma")).toHaveLength(1);
	for (const l of ["Start all", "Stop all", "Restart all"]) expect(button(l)).toBeTruthy();
	click(projectRow("pma"));
	await until("pma's controls", () => ["Pause", "Stop", "Open"].every((l) => button(l)), 10_000, { why: () => ` ${buttonLabels()}` });
	click(projectRow("pmc"));
	await until("pmc's Start", () => button("Start") && !button("Pause"), 10_000);
	shot("modes-overview");
	await showView("Needs you");
	await until("both projects' items under their headings", () => groupHeads().join().includes("pma") && groupHeads().join().includes("pmb"), 10_000);
	const total = Number(ctl("state").focused.label.match(/(\d+) need you/)[1]);
	expect(total).toBe(Number(a[5]) + Number(b[5]));

	// Project mode: opened with ↵, only its rows, tab counts the Overview row's
	const count = (view) => Number(tabOf(view).children.map((x) => x.text).join(""));
	await showView("Projects");
	click(projectRow("pma"));
	ctl("key", "Enter");
	await until("pma's mode", () => modeProject() === "pma" && tabOf("Sessions"), 10_000);
	expect(["All projects", "Pause", "Stop"].every((l) => button(l))).toBe(true);
	expect(button("Open")).toBeNull();
	const mine = { Sessions: [Number(a[2]), "xa1 session"], "Needs you": [Number(a[5]), "xa5 stuck session"], Queue: [Number(a[3]), "xa3"], Recent: [null, "xa2"], Feed: [null, "xa feed entry"] };
	for (const [view, [n, text]] of Object.entries(mine)) {
		await showView(view);
		await until(`${view} rows`, () => shown().includes(text), 10_000, { why: () => `: ${shown().slice(0, 900)}` });
		expect(shown()).not.toContain("xb");
		if (n !== null) expect(count(view)).toBe(n);
	}
	shot("modes-project");
	// the title and the status line of a shell in pmb's checkout still count every project
	expect(Number(ctl("state").focused.label.match(/(\d+) need you/)[1])).toBe(total);
	ctl("key", "Escape");
	await until("the Overview, pma selected", () => tabOf("Projects") && !modeProject() && button("Pause"), 10_000);
	for (let i = 0; i < 8 && ctl("state").focused.id !== inB; i++) ctl("focus", "next");
	if (!ctl("state").widgets?.shown) ctl("widgets", "classic");
	const line = () => texts(/\bwg-status-text\b/).join(" | ");
	// a pane's status line is its own project's loop, whichever mode the block is in; Project mode didn't narrow it
	await until("pmb's status line", () => /^pmb 1\/2 busy \| .*\| 1 needs you/.test(line()), 10_000, { why: () => `: it reads "${line()}"` });

	// the palette command opens the focused pane's project
	ctl("plugins", "run", "plugin.roundhouse.open-project");
	await until("pmb's mode", () => modeProject() === "pmb", 15_000);
	expect(shown()).not.toContain("xa1");
}, 120_000);
