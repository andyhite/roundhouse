// apps/tui/dashboard.ts and the Dashboard's keys in apps/tui/state.ts, on the shared views (src/views/model.ts
// projectView) of the five projects in test/support/dashboard-fixture.js: cells, rows and folds, sort, rails, footer,
// Find, the actions menu as each view's own availability says, bulk targets with their basis, and the dialogs' keys.
import { describe, expect, test } from "bun:test";
import { runOp } from "../../../apps/tui/actions.ts";
import { activityRows, allDialog, cellsOf, failureOf, findOpen, footerOf, found, menuOf, moveWhy, needRows, openOf, orphaned, resultsDialog, rowsOf, sessionLine, setupDialog, sheetOf, startDialog, updateLine } from "../../../apps/tui/dashboard.ts";
import { follow } from "../../../apps/tui/feeds.ts";
import { dashboard, press, start, top } from "../../../apps/tui/state.ts";
import { wrap } from "../../../apps/tui/text.ts";
import { DaemonError } from "../../../src/daemon/client.ts";
import { projectView } from "../../../src/views/model.ts";
import { BAD_MODEL, crowdId, IDS, repoOf, world } from "../../support/dashboard-fixture.js";

const NOW = Date.parse("2026-12-18T15:00:00Z");
// The daemon's views of w now: echo's read failed, so it shows its last one, stale. patch(name, repo): a project's read changed.
const viewsOf = (w, patch = (_, repo) => repo) => w.state.members.map((m, i) => {
	const loop = w.state.loops[w.nameOf(m.id)];
	return projectView({ instance: "i1", member: m, order: i, loop, repo: patch(m.name, repoOf(m.name, m.path, loop, NOW)), readError: m.name === "echo" ? "can't read echo: kata list failed" : null, receipts: [] }, 1, NOW, "/home");
});
const byName = (views) => Object.fromEntries(views.map((v) => [v.settings.name, v]));
const ORDER = { col: "order", desc: false };

describe("the Dashboard's table", () => {
	test("every state's row: running with a Run worker and a partial cost, paused, stopped, failed with why, stale", () => {
		const v = byName(viewsOf(world("/r")));
		expect(cellsOf(v.alpha)).toEqual({ loop: "Running", slots: "2/3 +1 run", ready: "", needs: "1", today: "$1.75+", state: "" });
		expect(cellsOf(v.bravo)).toMatchObject({ loop: "Paused", slots: "0/3", today: "$0.00" });
		expect(cellsOf(v.charlie)).toMatchObject({ loop: "Stopped", slots: "—/3" });
		expect([cellsOf(v.delta).loop, failureOf(v.delta)]).toEqual(["Failed", BAD_MODEL]);
		expect(cellsOf(v.echo).state).toBe("stale");
	});

	test("rows: sessions under their project (a Run worker says it takes no regular slot), a failure under its; a fold hides the sessions", () => {
		const views = viewsOf(world("/r"));
		const rows = rowsOf(views, ORDER, []);
		expect(rows.map((r) => r.kind === "project" ? r.v.settings.name : r.kind === "session" ? `  ${r.s.issue}` : `  ! ${r.text}`)).toEqual(
			["alpha", "  a3", "  a2", "  a1", "bravo", "charlie", "delta", `  ! Failed to start: ${BAD_MODEL}`, "echo"]);
		expect(sessionLine(rows[1].s)).toContain("Run worker: no regular slot");
		expect(sessionLine(rows[3].s)).toContain("regular slot");
		expect(rowsOf(views, ORDER, [IDS.alpha]).map((r) => r.key).filter(Boolean)).toEqual([IDS.alpha, IDS.bravo, IDS.charlie, IDS.delta, IDS.echo]);
	});

	test("sorting by a column, reversed, ties in list order", () => {
		const views = viewsOf(world("/r"));
		const names = (sort) => rowsOf(views, sort, Object.values(IDS)).filter((r) => r.kind === "project").map((r) => r.v.settings.name);
		expect(names({ col: "name", desc: true })).toEqual(["echo", "delta", "charlie", "bravo", "alpha"]);
		expect(names({ col: "today", desc: true })[0]).toBe("alpha");
		expect(names({ col: "loop", desc: false })).toEqual(["delta", "bravo", "alpha", "charlie", "echo"]);
	});

	test("the rails and footer: Needs you, Activity newest first across projects, totals with the partial cost", () => {
		const views = viewsOf(world("/r"));
		expect(activityRows(views).map((x) => [x.v.settings.name, x.a.event])).toEqual([["alpha", "Claimed"], ["bravo", "Warning"], ["alpha", "Landed"]]);
		expect(footerOf(views)).toBe("5 projects · 2 running · 2/6 busy +1 run · today $1.75+ · 1 needs you");
		expect(footerOf([])).toBe("0 projects · 0 running · 0/0 busy · today — · 0 need you");
	});

	test("Find picks projects, sessions and issues by every word typed", () => {
		const views = viewsOf(world("/r"));
		expect(found(views, "window").map(({ f }) => [f.kind, f.issue])).toEqual([["session", "a1"]]);
		expect(found(views, "del").map(({ f }) => f.label)).toEqual(["delta"]);
	});
});

describe("the Dashboard's actions", () => {
	test("a project's menu offers what its view enables, each disabled one with why; a failed one offers Retry", () => {
		const views = viewsOf(world("/r")), v = byName(views);
		const menu = (x) => Object.fromEntries(menuOf(x, views, ORDER).choices.map((c) => [c.label, c.enabled ? true : c.why]));
		expect(menu(v.delta)).toMatchObject({ "Retry…": true, Pause: "the daemon doesn't keep its loop running", "Remove…": true, "Move down": true });
		expect(menu(v.alpha)).toMatchObject({ "Start…": "its loop is already kept running", Pause: true, "Stop…": true, "Remove…": "its loop runs or is kept running: stop it first", "Move up": "it is first" });
		expect(menu(v.bravo)).toMatchObject({ Resume: true });
		expect(moveWhy(views, IDS.bravo, -1, { col: "name", desc: false })).toBe("the list is sorted: sort by order (s) to reorder");
	});

	test("each control the menu offers sends its own op on the shown basis: Pause, Resume, Restart…, Stop… (both), Remove…, and Add's path; each reaches the daemon", async () => {
		const w = world("/r"), views = viewsOf(w), v = byName(views);
		const pick = (x, ...labels) => labels.reduce((d, l) => { const c = d.choices.find((c) => c.label.startsWith(l)); return c.next ?? c; }, menuOf(x, views, ORDER));
		const act = (x, action) => ({ kind: "act", action, target: { id: x.id, name: x.settings.name, basis: x.actions[action].basis } });
		expect(pick(v.alpha, "Pause").op).toEqual(act(v.alpha, "pause"));
		expect(pick(v.bravo, "Resume").op).toEqual(act(v.bravo, "resume"));
		expect(pick(v.alpha, "Restart…", "Restart").op).toEqual(act(v.alpha, "restart"));
		expect(pick(v.alpha, "Stop…", "Stop now").op).toEqual(act(v.alpha, "detach"));
		expect(pick(v.alpha, "Stop…", "Let them finish").op).toEqual(act(v.alpha, "drain"));
		expect(pick(v.charlie, "Remove…", "Remove").op).toEqual({ kind: "remove", id: IDS.charlie, name: "charlie" });
		const calls = [];
		const deps = { write: async () => ({ call: async (m, p) => { calls.push([m, p]); return m === "projects.list" ? w.list() : m === "projects.add" ? { added: true, member: { id: "ffffffff-0000" } } : {}; }, close() {} }), roundhouse: ["rh"], view: () => null };
		expect(await runOp(pick(v.bravo, "Resume").op, deps)).toEqual({ notice: "bravo: resumed." });
		expect(await runOp(pick(v.charlie, "Remove…", "Remove").op, deps)).toEqual({ notice: "Removed charlie from the list. Its history stays." });
		expect(await runOp({ kind: "add", path: "/r/new" }, deps)).toEqual({ notice: "Added ffffffff. No loop was started." });
		expect(calls.filter(([m]) => m !== "projects.list")).toEqual([["views.act", { id: IDS.bravo, action: "resume", basis: v.bravo.actions.resume.basis }],
			["projects.remove", { id: IDS.charlie, revision: 1 }], ["projects.add", { path: "/r/new", revision: 1 }]]);
	});

	test("All loops previews exactly the projects each action applies to, with the basis each is acted on", () => {
		const w = world("/r"), before = byName(viewsOf(w));
		const start = allDialog(Object.values(before)).choices[0];
		expect(start.label).toBe("Start all (3)");
		const op = start.next.choices[0].op;
		expect(op.targets.map((t) => t.name)).toEqual(["charlie (cccccccc)", "delta (dddddddd)", "echo (eeeeeeee)"]);
		expect(start.next.lines).toEqual(["charlie (cccccccc) · on host headless, 3 slots", "delta (dddddddd) · on host headless, 3 slots", "echo (eeeeeeee) · on host headless, 3 slots"]);
		expect(start.next.choices.map((c) => c.label)).toEqual(["Start all (3)", "Cancel"]);
		w.act("start", IDS.delta); // started elsewhere after the preview
		const after = byName(viewsOf(w));
		expect(op.targets.map((t) => t.basis === Object.values(after).find((v) => v.id === t.id).actions.start.basis)).toEqual([true, false, true]); // the daemon refuses delta's as stale
		expect(allDialog(Object.values(after)).choices.map((c) => c.label)).toEqual(["Start all (2)", "Restart all (3)", "Stop all, letting sessions finish (3)", "Cancel"]);
	});

	// 30 stopped projects, one with a long name and two named twin, previewed on an 80×24 screen, then wide, then narrow again.
	test("a 30-project preview at 80×24: Confirm and Cancel always on the sheet, every target reached by PgDn and End, its place kept across resizes, Esc sends nothing", () => {
		const views = viewsOf(world("/r", { crowd: 30 }));
		let size = [80, 24];
		const ctx = { width: "narrow", keys: () => [], open: () => null, all: () => allDialog(views), sheet: (d) => sheetOf(d, [], ...size) };
		const key = (nav, name, sequence = name) => press(nav, { name, sequence }, ctx);
		let out = key(key(start(dashboard()), "A", "A").nav, "return"); // Start all (30)
		const d0 = out.nav.dialog, targets = d0.choices[0].op.targets;
		expect([d0.title, targets.length, d0.choices.map((c) => c.label)]).toEqual(["Start all: exactly these 30?", 30, ["Start all (30)", "Cancel"]]);
		expect(d0.lines[3]).toBe("twin (00000003) · /r/c3 · on host tern, 4 slots"); // a shared name: told apart by id and checkout
		expect(d0.lines[27]).toBe("twin (00000027) · /r/c27 · on host tern, 4 slots");
		expect(d0.lines[0]).toBe("crowd 00 (00000000) · on host tern, 1 slot");
		const seen = new Set();
		for (let i = 0; i < 8; i++) {
			const s = sheetOf(out.nav.dialog, [], ...size);
			expect(s.h).toBeLessThanOrEqual(22); // inside the 24 rows, under the title line
			expect(s.controls.map((c) => c.join(" "))).toEqual(["Start all (30)", "Cancel"]);
			expect(s.hint).toBe(`${s.top + 1}–${s.top + s.body.length} of ${s.total} · PgUp PgDn Home End scroll · ↑↓ choose · Enter · Esc closes`);
			for (const l of s.body) seen.add(l);
			out = key(out.nav, "pagedown");
		}
		const all = d0.lines.flatMap((l) => wrap(l, sheetOf(d0, [], 80, 24).iw));
		expect(all.length).toBe(31); // the long name wraps once
		expect(all.every((l) => seen.has(l))).toBe(true);
		let s = sheetOf(out.nav.dialog, [], ...size);
		expect(s.body.at(-1)).toBe("crowd 29 (00000029) · on host headless, 2 slots"); // PgDn stops at the last
		size = [130, 36]; // wide: more rows, the place bounded again
		s = sheetOf(out.nav.dialog, [], ...size);
		expect([s.top + s.body.length, s.total, s.controls.length]).toEqual([31, 31, 2]);
		out = key(out.nav, "home");
		expect(sheetOf(out.nav.dialog, [], ...size).body[0]).toBe("crowd 00 (00000000) · on host tern, 1 slot");
		out = key(out.nav, "end");
		size = [80, 24];
		s = sheetOf(out.nav.dialog, [], ...size);
		expect([s.top + s.body.length, s.h <= 22, s.controls.length]).toEqual([31, true, 2]);
		out = key(out.nav, "pageup");
		expect(sheetOf(out.nav.dialog, [], ...size).top).toBe(Math.max(0, s.top - s.body.length));
		expect(out.nav.dialog.choices[0].op.targets).toEqual(targets); // scrolling leaves the reviewed set as it was
		const esc = key(out.nav, "escape"), cancel = key(key(out.nav, "down").nav, "return");
		expect([esc.nav.dialog, esc.op, cancel.nav.dialog, cancel.op]).toEqual([null, undefined, null, undefined]);
	});

	test("a restart's preview says the host and slots it relaunches with; results name every refusal first, wherever it is", () => {
		const w = world("/r", { crowd: 3 });
		for (const i of [0, 1, 2]) w.act("start", crowdId(i));
		Object.assign(w.state.loops.c1.desired, { host: "tern", slots: 5, paused: true });
		w.state.members[1].slots = null; // no saved count: the loop's own
		Object.assign(w.state.loops.c2.desired, { mode: "runs" });
		const restart = allDialog(viewsOf(w)).choices[1].next;
		expect(restart.lines).toEqual(["crowd 00 (00000000) · on host tern, 1 slot", "crowd 01 (00000001) · on host tern, 5 slots, paused", "crowd 02 (00000002) · on host headless, its saved Runs alone"]);
		const out = Array.from({ length: 30 }, (_, i) => ({ name: `p${i}`, error: i === 28 ? "the view isn't current" : null }));
		const r = resultsDialog("Start all", "started", out);
		expect([r.title, r.lines[0], r.lines[29], r.lines.length]).toEqual(["Start all: results, 29 of 30 started", "Not started (1): p28", "p28: not started: the view isn't current", 31]);
		expect(sheetOf(r, [], 80, 24).body[0]).toBe("Not started (1): p28"); // on screen as the results open
		expect(resultsDialog("Stop all", "draining", out.slice(0, 2)).lines[0]).toBe("Every one draining.");
	});

	test("Start's preview: host, slots, what it would launch, and why not when the dry run fails", () => {
		const v = byName(viewsOf(world("/r")));
		const d = startDialog(v.charlie, { launch: [{ role: "generator", id: "c1", title: "First" }], skipped: [{}, {}] }, null);
		expect(d.lines).toEqual(["Host: headless · slots: 3 · checkout: /r/charlie", "Would launch: generator c1 First", "2 other open issues skipped (roundhouse --dry-run says why)."]);
		const retry = startDialog(v.delta, null, "not a roundhouse project");
		expect([retry.title, retry.lines.slice(1), retry.choices[0].op]).toEqual(["Retry delta?", ["No preview: not a roundhouse project", `The last start failed: ${BAD_MODEL}`],
			{ kind: "act", action: "start", target: { id: IDS.delta, name: "delta", basis: v.delta.actions.start.basis } }]);
	});

	// The dry run answers only when the test says, so the views can change while it runs.
	const previewing = (w, name) => {
		let views = viewsOf(w), answer;
		const calls = [], answered = new Promise((res) => { answer = res; });
		const done = runOp({ kind: "preview", id: IDS[name] }, { write: async () => { throw new Error("no writes"); }, roundhouse: ["rh"],
			run: async (argv, o) => { calls.push([argv, o.cwd]); return answered; }, view: (id) => views.find((v) => v.id === id) ?? null });
		return { calls, done, answer, set: (next) => { views = next; } };
	};
	const LAUNCH = { code: 0, out: JSON.stringify({ launch: [{ role: "generator", id: "c1", title: "First" }], skipped: [] }), err: "" };
	test("a start's preview runs in the project's checkout at its slots and confirms on the basis it was made for", async () => {
		const w = world("/r"), p = previewing(w, "charlie");
		await Bun.sleep(0);
		expect(p.calls).toEqual([[["rh", "--dry-run", "--json", "--slots", "3", "--checkout", IDS.charlie], "/r/charlie"]]);
		p.set(viewsOf(w)); // a new read of the same facts: nothing it starts from changed
		p.answer(LAUNCH);
		const { dialog } = await p.done;
		expect([dialog.lines, dialog.choices[0].op.target.basis]).toEqual([["Host: headless · slots: 3 · checkout: /r/charlie", "Would launch: generator c1 First"], byName(viewsOf(w)).charlie.actions.start.basis]);
	});

	test("a preview whose slots, host, checkout or loop changed while it ran, or whose project left, is dropped with no confirm", async () => {
		const changes = {
			slots: (w) => { w.state.members.find((m) => m.name === "charlie").slots = 10; },
			host: (w) => { w.state.members.find((m) => m.name === "charlie").host = "tern"; },
			path: (w) => { w.state.members.find((m) => m.name === "charlie").path = "/r/elsewhere"; },
			loop: (w) => w.act("start", IDS.charlie),
		};
		for (const [what, change] of Object.entries(changes)) {
			const w = world("/r"), p = previewing(w, "charlie");
			change(w);
			p.set(viewsOf(w));
			p.answer(LAUNCH);
			expect([what, await p.done]).toEqual([what, { notice: "charlie changed while its preview ran, so it was dropped: choose Start… again for a fresh one." }]);
		}
		const w = world("/r"), p = previewing(w, "charlie");
		p.set(viewsOf(w).filter((v) => v.settings.name !== "charlie"));
		p.answer(LAUNCH);
		expect(await p.done).toEqual({ notice: "That project is no longer listed." });
	});

	test("a preview refused because another project now holds the checkout shows none of it and offers no Start, though its view is unchanged", async () => {
		const w = world("/r"), p = previewing(w, "charlie");
		p.set(viewsOf(w)); // the same feed and facts: only the dry run can tell the path changed hands
		const error = `/r/charlie is project ${IDS.delta} now, not ${IDS.charlie}: its checkout moved or was replaced.`;
		p.answer({ code: 1, out: JSON.stringify({ error, refused: "checkout" }), err: "" });
		expect(await p.done).toEqual({ notice: `charlie wasn't previewed or started: ${error}` });
	});

	test("keys: a opens the menu, Stop… then Stop now sends a detach on the shown basis; a disabled choice says why and sends nothing", () => {
		const views = viewsOf(world("/r")), v = byName(views);
		const ctx = { width: "wide", keys: () => [IDS.alpha, IDS.bravo], open: () => null, menu: (k) => menuOf(views.find((x) => x.id === k), views, ORDER) };
		const key = (nav, name, sequence = name) => press(nav, { name, sequence }, ctx);
		let out = key(start(dashboard()), "a");
		expect(out.nav.dialog.title).toBe("alpha");
		out = key(out.nav, "return"); // Start…: disabled
		expect([out.op, out.notice, out.nav.dialog.title]).toEqual([undefined, "Start…: its loop is already kept running", "alpha"]);
		for (const k of ["down", "down", "down", "return"]) out = key(out.nav, k); // Stop…
		expect(out.nav.dialog.title).toBe("Stop alpha's loop?");
		out = key(out.nav, "return");
		expect([out.nav.dialog, out.op]).toEqual([null, { kind: "act", action: "detach", target: { id: IDS.alpha, name: "alpha", basis: v.alpha.actions.detach.basis } }]);
	});

	test("keys: Space folds, s sorts, [ ] reorder or say why not, n takes a pasted path on one line, / opens what it finds", () => {
		const views = viewsOf(world("/r"));
		const ctx = { width: "wide", keys: () => [IDS.alpha, `${IDS.alpha}\tx`], open: () => null, move: (k, d) => (d < 0 ? "it is first" : { kind: "move", id: k }),
			finds: (q) => found(views, q).map(findOpen) };
		const key = (nav, name, sequence = name) => press(nav, { name, sequence }, ctx);
		let nav = key(start(dashboard()), "space", " ").nav;
		expect(top(nav).folded).toEqual([IDS.alpha]);
		nav = key(nav, "s").nav;
		expect(top(nav).sort).toEqual({ col: "name", desc: false });
		expect(key(nav, "S").nav.pages[0].sort).toEqual({ col: "name", desc: true });
		expect(key(nav, "[").notice).toBe("Can't move it: it is first");
		expect(key(nav, "]").op).toEqual({ kind: "move", id: IDS.alpha });
		nav = key(key(nav, "n").nav, "paste", "~/code/\nnew\r\n").nav;
		expect(key(nav, "return").op).toEqual({ kind: "add", path: "~/code/ new" });
		nav = key(nav, "escape").nav;
		nav = key(nav, "/").nav;
		for (const ch of "window") nav = key(nav, ch).nav;
		nav = key(nav, "return").nav;
		// the hit is a1's session: its project opens on a1 (nothing selected until its view is read) with that session as its goal
		expect([nav.dialog, top(nav)]).toEqual([null, expect.objectContaining({ kind: "project", id: IDS.alpha, sel: { issues: { key: "a1", at: -1 } }, goal: { kind: "session", issue: "a1", attempt: "r1" } })]);
	});

	test("Set up sends the project's id with the checkout its form names; a refusal reopens the form on the view now, the typed check kept", async () => {
		const notSetUp = (v, path = v.settings.path) => ({ ...v, settings: { ...v.settings, path }, summary: { ...v.summary, setup: { check: "true", project: "charlie", bound: false } } });
		const views = viewsOf(world("/r")), v = notSetUp(byName(views).charlie);
		const ctx = { width: "wide", keys: () => [IDS.charlie], open: () => null, menu: () => menuOf(v, views, ORDER) };
		const key = (nav, name, sequence = name) => press(nav, { name, sequence }, ctx);
		let out = key(start(dashboard()), "a");
		for (const k of ["down", "down", "down", "down", "return"]) out = key(out.nav, k); // Set up…
		expect(out.nav.dialog.lines).toContain("Writes .roundhouse/config.json in /r/charlie with this check and binds it to Kata project charlie, as one commit on main (roundhouse projects setup).");
		out = key(key(out.nav, "space", " ").nav, "x"); // the check typed: "true x"
		const op = key(out.nav, "return").op;
		expect(op).toEqual({ kind: "setup", id: IDS.charlie, name: "charlie", dir: "/r/charlie", check: "true x", project: "charlie" });

		// the command refuses: the registry now says charlie's checkout is elsewhere
		const ran = [], refusal = `project ${IDS.charlie} is at /r/charlie-moved now, not /r/charlie. Nothing was written.`;
		let now = notSetUp(v, "/r/charlie-moved");
		const deps = { write: () => { throw new Error("no daemon call"); }, roundhouse: ["rh"], view: () => now,
			run: async (argv) => { ran.push(argv); return { code: 1, out: JSON.stringify({ ok: false, wrote: [], output: "", error: refusal, field: null }), err: "" }; } };
		const d = (await runOp(op, deps)).dialog;
		expect(ran).toEqual([["rh", "projects", "setup", "/r/charlie", "--check", "true x", "--project", "charlie", "--expect", IDS.charlie]]);
		expect([d.purpose, d.text, d.setup.dir, d.lines[0]]).toEqual(["setup", "true x", "/r/charlie-moved", `Not set up: ${refusal}`]);
		// removed from the list meanwhile: the check is quoted, nothing reopened
		now = null;
		expect(await runOp(op, deps)).toEqual({ notice: `Set up charlie failed: ${refusal} It is no longer listed or no longer needs setup; your check was: true x` });
		deps.run = async () => ({ code: 0, out: "{}", err: "" });
		expect(await runOp(op, deps)).toEqual({ notice: "charlie is set up." });
	});

	test("what each row opens: a project alone, a session's issue and session, a request, an Activity row's issue (an approval's request), Find's the same", () => {
		const views = viewsOf(world("/r")), rows = rowsOf(views, ORDER, []), open = (region, key) => openOf(views, rows, region, key);
		expect(open("projects", IDS.alpha)).toEqual({ id: IDS.alpha, goal: null });
		expect(open("projects", `${IDS.alpha}\trun r2`)).toEqual({ id: IDS.alpha, goal: { kind: "session", issue: "a2", attempt: "r2" } });
		const need = needRows(views)[0];
		expect(open("needs", need.key)).toEqual({ id: IDS.alpha, goal: { kind: "need", need: need.n.id, issue: "a4" } });
		const [claimed, warning, landed] = activityRows(views);
		expect([claimed, warning, landed].map((x) => open("activity", x.key))).toEqual([
			{ id: IDS.alpha, goal: { kind: "issue", issue: "a1" } }, { id: IDS.bravo, goal: null }, { id: IDS.alpha, goal: { kind: "issue", issue: "a0" } }]);
		// an approval asked opens the issue's request waiting on you, whichever it is by then
		const asked = views.map((v) => (v.id !== IDS.alpha ? v : { ...v, activity: v.activity.map((a) => (a.issue === "a1" ? { ...a, event: "Approval asked" } : a)) }));
		expect(openOf(asked, rows, "activity", claimed.key)).toEqual({ id: IDS.alpha, goal: { kind: "need", need: null, issue: "a1" } });
		expect([open("activity", "nope"), open("needs", "nope"), open("projects", "nope")]).toEqual([null, null, null]);
		expect(found(views, "alpha").map(findOpen)).toContainEqual({ id: IDS.alpha, goal: null });
	});

	test("a Dashboard dialog whose project left the registry closes with why, quoting what was typed; one whose projects are listed stays", () => {
		const views = viewsOf(world("/r")), v = byName(views), listed = (gone) => (id) => id !== gone;
		expect(orphaned(menuOf(v.alpha, views, ORDER), listed(IDS.bravo))).toBeNull();
		expect(orphaned(menuOf(v.alpha, views, ORDER), listed(IDS.alpha))).toBe("alpha is no longer registered: alpha closed.");
		expect(orphaned(allDialog(views), listed(IDS.bravo))).toBe("bravo (bbbbbbbb) is no longer registered: All loops closed.");
		const setup = setupDialog(v.charlie, { check: "true", project: "charlie" }, "/r/charlie", "bun test");
		expect(orphaned(setup, listed(IDS.charlie))).toBe("charlie is no longer registered: Set up charlie closed; what you typed: bun test.");
	});
});

describe("Project settings, Sync now, Update available and Reconnect", () => {
	// A writer connection whose projects.list answers the fixture's registry as it is now.
	const daemon = (w) => async () => ({ call: async (m) => { if (m !== "projects.list") throw new Error(`no ${m}`); return w.list(); }, close() {} });
	const keysOn = (views) => {
		const ctx = { width: "wide", keys: () => views.map((v) => v.id), open: () => null, menu: (k) => menuOf(views.find((x) => x.id === k), views, ORDER) };
		return (nav, name, sequence = name) => press(nav, { name, sequence }, ctx);
	};
	const settingsOf = async (w, key) => {
		let out = key(start(dashboard()), "a");
		for (let i = 0; i < 5; i++) out = key(out.nav, "down");
		expect(out.nav.dialog.choices[5].label).toBe("Project settings…");
		out = key(out.nav, "return");
		expect(out.op).toEqual({ kind: "settings", id: IDS.alpha, name: "alpha" });
		const { dialog } = await runOp(out.op, { write: daemon(w), run: async () => { throw new Error("no command"); }, roundhouse: ["rh"], view: () => null });
		return { ...out.nav, dialog };
	};

	test("Project settings… opens on the registry's member and revision; Enter sends only what changed, with that revision; nothing changed sends nothing", async () => {
		const w = world("/r"), key = keysOn(viewsOf(w));
		w.state.revision = 7;
		let nav = await settingsOf(w, key);
		expect([nav.dialog.title, nav.dialog.revision, nav.dialog.draft]).toEqual(["alpha · Project settings", 7, { name: "alpha", path: "/r/alpha", slots: 3, host: "headless" }]);
		expect(key(nav, "return").notice).toBe("Nothing to save: every setting is as it was.");
		nav = key(nav, "paste", " one\n").nav; // a paste's line break is a space: the field is one line
		for (const k of ["tab", "down", "right", "right", "down", "right"]) nav = key(nav, k).nav; // slots 3 → 5, host headless → tern
		expect(nav.dialog.draft).toEqual({ name: "alpha one ", path: "/r/alpha", slots: 5, host: "tern" });
		const out = key(key(nav, "down").nav, "return"); // on Save
		expect([out.nav.dialog, out.op]).toEqual([null, { kind: "set", id: IDS.alpha, name: "alpha", revision: 7, flags: ["--display-name", "alpha one", "--slots", "5", "--host", "tern"],
			edits: { name: "alpha one ", slots: 5, host: "tern" } }]);
		// emptied, the name is cleared; Cancel sends nothing
		nav = await settingsOf(w, key);
		for (let i = 0; i < 5; i++) nav = key(nav, "backspace").nav;
		expect(key(nav, "return").op.flags).toEqual(["--clear-name"]);
		nav = key(nav, "up").nav; // around to Cancel
		expect(key(nav, "return")).toEqual({ nav: { ...nav, dialog: null } });
	});

	test("a save runs projects set with the form's revision; a refusal (stale, a path without the identity) reopens the form on the registry now, the edits kept over it, with why", async () => {
		const w = world("/r"), ran = [];
		let answer = { code: 0, out: "alpha (aaaaaaaa) is shown as Alpha.\nSaved 4 slots; loop 9 runs that many from now on.\n", err: "" };
		const deps = { write: daemon(w), roundhouse: ["rh"], view: () => null, run: async (argv) => { ran.push(argv); return answer; } };
		const op = { kind: "set", id: IDS.alpha, name: "alpha", revision: 1, flags: ["--display-name", "Alpha", "--slots", "4"], edits: { name: "Alpha", slots: 4 } };
		expect(await runOp(op, deps)).toEqual({ notice: "alpha (aaaaaaaa) is shown as Alpha. Saved 4 slots; loop 9 runs that many from now on." });
		expect(ran).toEqual([["rh", "projects", "set", IDS.alpha, "--revision", "1", "--display-name", "Alpha", "--slots", "4"]]);
		// another client changed alpha's host meanwhile: the registry moved to revision 2
		Object.assign(w.state.members[0], { host: "tern" });
		w.state.revision = 2;
		answer = { code: 1, out: "", err: "roundhouse projects: the registry is at revision 2, not 1. List the projects again and retry with the new revision.\n" };
		const d = (await runOp(op, deps)).dialog;
		expect([d.kind, d.revision, d.lines[0], d.draft]).toEqual(["settings", 2, "Not saved: the registry is at revision 2, not 1. List the projects again and retry with the new revision.",
			{ name: "Alpha", path: "/r/alpha", slots: 4, host: "tern" }]); // the edits, over the host set elsewhere: never written back
		answer = { code: 1, out: "", err: "roundhouse projects: /r/elsewhere is project dddddddd-4444-4444-8444-444444444444, not aaaaaaaa-1111-4111-8111-111111111111. Pick the checkout that holds this project's identity.\n" };
		const path = (await runOp({ ...op, revision: 2, flags: ["--path", "/r/elsewhere"], edits: { path: "/r/elsewhere" } }, deps)).dialog;
		expect([path.lines[0], path.draft.path, path.was.path]).toEqual([`Not saved: ${answer.err.trim().slice("roundhouse projects: ".length)}`, "/r/elsewhere", "/r/alpha"]);
		w.state.members.shift(); // no longer listed: said, nothing reopened
		expect(await runOp(op, deps)).toEqual({ notice: `alpha's settings weren't saved: ${answer.err.trim().slice("roundhouse projects: ".length)} It is no longer listed.` });
	});

	test("Sync now: only in the menu of a project with a source, with its last sync; disabled with why while one runs or the checkout is missing; runs sync --checkout in its checkout", async () => {
		const w = world("/r"), v = byName(viewsOf(w, (name, repo) => (name === "alpha" ? { ...repo, status: { ...repo.status, source: { at: NOW - 2 * 60_000, ok: true } } } : repo)));
		const views = Object.values(v), menu = (x, busy = false) => Object.fromEntries(menuOf(x, views, ORDER, busy).choices.map((c) => [c.label, c.enabled ? c.op : c.why]));
		expect(menu(v.alpha)["Sync now · Synced 2m ago"]).toEqual({ kind: "sync", id: IDS.alpha, name: "alpha", dir: "/r/alpha" });
		expect(Object.keys(menu(v.bravo)).filter((l) => l.startsWith("Sync"))).toEqual([]); // no source: not offered
		expect(menu(v.alpha, true)["Sync now · Synced 2m ago"]).toBe("a sync of it is running");
		expect(menu({ ...v.alpha, settings: { ...v.alpha.settings, path: null } })["Sync now · Synced 2m ago"]).toBe("its checkout is missing");
		const ran = [];
		let answer = { code: 0, out: "A-1 mirrored as s1\n1 created, 0 updated, 0 closed, 0 reopened, 0 held, 0 unchanged\n", err: "" };
		const deps = { write: daemon(w), roundhouse: ["rh"], view: () => null, run: async (argv, o) => { ran.push([argv, o.cwd]); return answer; } };
		const op = menu(v.alpha)["Sync now · Synced 2m ago"];
		expect(await runOp(op, deps)).toEqual({ notice: "alpha synced: 1 created, 0 updated, 0 closed, 0 reopened, 0 held, 0 unchanged." });
		expect(ran).toEqual([[["rh", "sync", "--checkout", IDS.alpha], "/r/alpha"]]);
		answer = { code: 1, out: "", err: "roundhouse sync: tracker said 401. Nothing in kata changed.\n" };
		expect(await runOp(op, deps)).toEqual({ notice: "alpha: Sync failed: tracker said 401. Nothing in kata changed." });
	});

	test("Update available: loops running older code than installed are named, apart from the install; All loops restarts exactly those", () => {
		const w = world("/r"), plain = viewsOf(w);
		expect([updateLine(plain), allDialog(plain).choices.map((c) => c.label)]).toEqual([null, ["Start all (3)", "Restart all (2)", "Stop all, letting sessions finish (2)", "Cancel"]]);
		// a status as a running loop reports it (its pid and session: what a restart relaunches), its code older than installed
		const views = viewsOf(w, (name, repo) => (name === "alpha" ? { ...repo, update: true, status: { ...repo.status, pid: 4242, session: "alpha" } } : repo)), v = byName(views);
		expect(cellsOf(v.alpha).loop).toBe("Update ready");
		expect(updateLine(views)).toBe("Update installed, nothing left to install · 1 loop still runs the old code (alpha): restart it with A → Restart outdated, or Restart… on each");
		expect(footerOf(views)).toStartWith("5 projects · 2 running"); // still a running loop
		const outdated = allDialog(views).choices.find((c) => c.label === "Restart outdated (1)");
		expect([outdated.next.lines, outdated.next.choices[0].op]).toEqual([["alpha (aaaaaaaa) · on host headless, 3 slots"],
			{ kind: "bulk", action: "restart", label: "Restart outdated", targets: [{ id: IDS.alpha, name: "alpha (aaaaaaaa)", basis: v.alpha.actions.restart.basis }] }]);
	});

	test("Reconnect: r on the Dashboard asks for it; a feed's retry tries the daemon at once instead of after its wait", async () => {
		expect(press(start(dashboard()), { name: "r", sequence: "r" }, { width: "wide", keys: () => [], open: () => null })).toEqual({ nav: start(dashboard()), reconnect: true });
		let tries = 0;
		const never = () => Promise.withResolvers().promise; // a wait that ends only when cut short
		const feed = follow(async () => { tries++; throw new DaemonError("unavailable", "no daemon answers"); }, { scope: "dashboard" }, () => {}, never);
		await feed.first;
		expect([tries, feed.down]).toEqual([1, "no daemon answers"]);
		await Bun.sleep(5);
		expect(tries).toBe(1); // still waiting
		feed.retry();
		await Bun.sleep(0);
		expect(tries).toBe(2);
		feed.stop();
		feed.retry();
	});
});
