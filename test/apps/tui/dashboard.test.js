// apps/tui/dashboard.ts and the Dashboard's keys in apps/tui/state.ts, on the shared views (src/views/model.ts
// projectView) of the five projects in test/support/dashboard-fixture.js: cells, rows and folds, sort, rails, footer,
// Find, the actions menu as each view's own availability says, bulk targets with their basis, and the dialogs' keys.
import { describe, expect, test } from "bun:test";
import { runOp } from "../../../apps/tui/actions.ts";
import { activityRows, allDialog, cellsOf, failureOf, footerOf, found, menuOf, moveWhy, rowsOf, sessionLine, startDialog } from "../../../apps/tui/dashboard.ts";
import { dashboard, press, start, top } from "../../../apps/tui/state.ts";
import { projectView } from "../../../src/views/model.ts";
import { BAD_MODEL, IDS, repoOf, world } from "../../support/dashboard-fixture.js";

const NOW = Date.parse("2026-12-18T15:00:00Z");
// The daemon's views of w now: echo's read failed, so it shows its last one, stale.
const viewsOf = (w) => w.state.members.map((m, i) => {
	const loop = w.state.loops[m.name];
	return projectView({ instance: "i1", member: m, order: i, loop, repo: repoOf(m.name, m.path, loop, NOW), readError: m.name === "echo" ? "can't read echo: kata list failed" : null, receipts: [] }, 1, NOW, "/home");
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

	test("All loops previews exactly the projects each action applies to, with the basis each is acted on", () => {
		const w = world("/r"), before = byName(viewsOf(w));
		const start = allDialog(Object.values(before)).choices[0];
		expect(start.label).toBe("Start all (3)");
		const op = start.next.choices[0].op;
		expect(op.targets.map((t) => t.name)).toEqual(["charlie", "delta", "echo"]);
		w.act("start", IDS.delta); // started elsewhere after the preview
		const after = byName(viewsOf(w));
		expect(op.targets.map((t) => t.basis === after[t.name].actions.start.basis)).toEqual([true, false, true]); // the daemon refuses delta's as stale
		expect(allDialog(Object.values(after)).choices.map((c) => c.label)).toEqual(["Start all (2)", "Restart all (3)", "Stop all, letting sessions finish (3)", "Cancel"]);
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
		expect(p.calls).toEqual([[["rh", "--dry-run", "--json", "--slots", "3"], "/r/charlie"]]);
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
			finds: (q) => found(views, q).map(({ v, f }) => ({ id: v.id, issue: f.issue ?? null })) };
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
		expect([nav.dialog, top(nav)]).toEqual([null, expect.objectContaining({ kind: "project", id: IDS.alpha, sel: { issues: { key: "a1", at: 0 } } })]);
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
});
