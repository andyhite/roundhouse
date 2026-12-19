// apps/tui/state.ts and apps/tui/text.ts: what the terminal views decide without a terminal. Navigation (pages, focus,
// selection by key, Back), the width classes and floor, fitting text by display width, and the Project page's edits,
// Runs, boost and answers: the effect each dialog sends carries the token it was opened on, and a refusal keeps it.
import { describe, expect, test } from "bun:test";
import { arrive, dashboard, draftOf, fits, focus, liveDraft, needDraft, press, project, reconcile, selected, selectedKey, settled, start, top, UNBOUND_ANSWER, widthOf } from "../../../apps/tui/state.ts";
import { fit, right } from "../../../apps/tui/text.ts";

const rows = { projects: ["a", "b", "c"], needs: ["b\tq1"], issues: ["i1", "i2", "i3"], detail: [] };
const ctx = (width = "wide", keys = rows) => ({ width, keys: (r) => keys[r], open: (r, k) => (r === "projects" ? { id: k, goal: null } : { id: k.split("\t")[0], goal: { kind: "issue", issue: "i3" } }) });
const keys = (nav, names, c = ctx()) => names.reduce((n, name) => press(n, typeof name === "string" ? { name } : name, c).nav, nav);

describe("terminal view navigation", () => {
	test("Back from a Project returns to the Dashboard as it was left: the selected row and the focused region", () => {
		let nav = keys(start(dashboard()), ["down", "tab", "tab", "tab"]);
		expect([selected(top(nav), "projects", rows.projects), focus(top(nav), "wide")]).toEqual([1, "projects"]);
		nav = keys(nav, ["return"]);
		expect(top(nav)).toMatchObject({ kind: "project", id: "b" });
		nav = keys(nav, ["down", "down", "tab"]);
		expect([selected(top(nav), "issues", rows.issues), focus(top(nav), "wide")]).toEqual([2, "detail"]);
		nav = keys(nav, ["escape"]); // the inspector hands focus back to its list first
		expect([top(nav).kind, focus(top(nav), "wide")]).toEqual(["project", "issues"]);
		nav = keys(nav, ["escape"]);
		expect([top(nav).kind, selected(top(nav), "projects", rows.projects), nav.pages.length]).toEqual(["dashboard", 1, 1]);
	});

	test("a row opened to an issue selects it once its view is read", () => {
		const nav = keys(start(dashboard()), ["tab", "return"]);
		expect([top(nav).id, selected(top(nav), "issues", rows.issues)]).toEqual(["b", 2]);
	});

	test("a Project launched directly has nothing to go back to; narrow, Enter opens the inspector as a page and Esc returns to the same issue", () => {
		let nav = keys(start(project("p")), ["down", "return"], ctx("narrow"));
		expect([top(nav).inspector, focus(top(nav), "narrow")]).toEqual([true, "detail"]);
		expect(press(nav, { name: "down" }, ctx("narrow")).scroll).toEqual({ lines: 1 }); // the inspector scrolls; the selection stays
		nav = keys(nav, ["escape"], ctx("narrow"));
		expect([top(nav).inspector, selected(top(nav), "issues", rows.issues)]).toEqual([false, 1]);
		nav = keys(nav, ["escape", "backspace"], ctx("narrow"));
		expect([nav.pages.length, top(nav).kind]).toEqual([1, "project"]);
	});

	test("in the inspector, ↑↓ move its items until an end and then scroll; paging and Home/End only scroll", () => {
		const c = ctx("narrow", { ...rows, detail: ["a", "b"] });
		let nav = keys(start(project("p")), ["down", "return"], c);
		expect(press(nav, { name: "up" }, c).scroll).toEqual({ lines: -1 }); // on the first item
		const out = press(nav, { name: "down" }, c);
		expect([out.scroll, selected(top(out.nav), "detail", ["a", "b"])]).toEqual([undefined, 1]);
		nav = out.nav;
		expect(press(nav, { name: "down" }, c).scroll).toEqual({ lines: 1 }); // past the last
		for (const [name, scroll] of [["pagedown", { pages: 1 }], ["pageup", { pages: -1 }], ["end", "end"], ["home", "start"]]) {
			const o = press(nav, { name }, c);
			expect([o.scroll, selected(top(o.nav), "detail", ["a", "b"])]).toEqual([scroll, 1]);
		}
	});

	test("a selection follows its row when the list changes, and falls to its neighbour when the row goes", () => {
		const nav = keys(start(dashboard()), ["down"]);
		expect(selected(top(nav), "projects", ["c", "b", "a"])).toBe(1);
		expect(selected(top(nav), "projects", ["a", "c"])).toBe(1);
		expect(selected(top(nav), "projects", ["a"])).toBe(0);
		expect(selected(top(nav), "projects", [])).toBe(-1);
		expect(keys(nav, ["end", "pageup"]).pages[0].sel.projects).toEqual({ key: "a", at: 0 });
	});

	test("Tab cycles the regions a width shows; a resize keeps focus and selection", () => {
		let nav = keys(start(project("p")), ["down", { name: "tab", shift: true }]);
		expect(focus(top(nav), "mid")).toBe("detail");
		expect(focus(top(nav), "narrow")).toBe("issues"); // narrow shows the list alone until Enter
		nav = keys(nav, ["tab"]);
		expect([focus(top(nav), "wide"), selected(top(nav), "issues", rows.issues)]).toEqual(["issues", 1]);
	});

	test("the key help takes every key but its own until closed; q and Ctrl-C quit from anywhere", () => {
		let nav = keys(start(dashboard()), [{ name: "/", sequence: "?" }, "down", "return"]);
		expect([nav.help, nav.pages.length, selected(top(nav), "projects", rows.projects)]).toEqual([true, 1, 0]);
		nav = keys(nav, ["escape"]);
		expect(nav.help).toBe(false);
		expect(press(nav, { name: "q" }, ctx()).quit).toBe(true);
		expect(press(nav, { name: "c", ctrl: true }, ctx()).quit).toBe(true);
	});

	test("width classes and the 80×24 floor", () => {
		expect([widthOf(79), widthOf(99), widthOf(100), widthOf(119), widthOf(120)]).toEqual(["narrow", "narrow", "mid", "mid", "wide"]);
		expect([fits(80, 24), fits(79, 24), fits(80, 23)]).toEqual([true, false, false]);
	});
});

// A Project opened from a Dashboard row or Find result, and its view as arrive() sees it (sight): issues i1 i2 i3 shown,
// c1 closed (folded away), h1 hidden by the view, requests q1 (i2's) and q2 (i3's), session r1 running.
describe("opening a Dashboard row's exact destination", () => {
	const ROWS = { i1: {}, i2: {}, i3: {}, c1: { closed: true }, h1: {} };
	const sight = (o = {}) => () => ({ issues: ["i1", "i2", "i3"], row: (i) => (ROWS[i] ? { closed: Boolean(ROWS[i].closed) } : null),
		needs: [{ id: "q1", issue: "i2" }, { id: "q2", issue: "i3" }], session: (a) => a === "r1", stale: null, ...o });
	const opened = (goal, s = sight()) => arrive({ ...start(dashboard()), pages: [dashboard(), project("p", goal)] }, s);
	const at = (nav) => { const p = top(nav); return [p.dest, focus(p, "wide"), selectedKey(p, p.dest, p.dest === "needs" ? ["q1", "q2"] : rows.issues), p.notice, p.goal]; };

	test("until its view is read nothing is selected, not even the first row; then the goal's row is", () => {
		const nav = { ...start(dashboard()), pages: [dashboard(), project("p", { kind: "issue", issue: "i2" })] };
		expect(arrive(nav, () => null)).toBe(nav);
		expect(selected(top(nav), "issues", ["i1", "i3"])).toBe(-1);
		expect(at(arrive(nav, sight()))).toEqual(["issues", "issues", "i2", null, null]);
	});

	test("a request opens Needs you with it selected; an approval's opens the issue's request", () => {
		expect(at(opened({ kind: "need", need: "q2", issue: "i3" }))).toEqual(["needs", "needs", "q2", null, null]);
		expect(at(opened({ kind: "need", need: null, issue: "i2" }))).toEqual(["needs", "needs", "q1", null, null]);
	});

	test("a session opens its issue with its details over it", () => {
		const nav = opened({ kind: "session", issue: "i3", attempt: "r1" });
		expect(at(nav)).toEqual(["issues", "issues", "i3", null, null]);
		expect(nav.session).toEqual({ project: "p", attempt: "r1", issue: "i3", mode: "details", busy: null, error: null, note: null });
		// under another page, or with an overlay already open, it opens no overlay of its own
		const open = { project: "x", attempt: "r9", issue: "z", mode: "details", busy: null, error: null, note: null };
		expect(arrive({ ...start(dashboard()), session: open, pages: [dashboard(), project("p", { kind: "session", issue: "i3", attempt: "r1" })] }, sight()).session).toBe(open);
	});

	test("each unavailable destination opens as far as it can and says why, never on another row", () => {
		const none = (goal, s) => at(opened(goal, s)).slice(2, 4);
		expect(at(opened({ kind: "need", need: "q9", issue: "i1" }))).toEqual(["issues", "issues", "i1", "That request no longer waits on you (answered or withdrawn).", null]);
		expect(none({ kind: "need", need: null, issue: "i1" })).toEqual(["i1", "No request of i1 waits on you now."]);
		expect(none({ kind: "need", need: "q9", issue: null })).toEqual([null, "That request no longer waits on you (answered or withdrawn)."]);
		expect(none({ kind: "issue", issue: "gone" })).toEqual([null, "gone is no longer among this project's issues (closed and dropped, moved or deleted)."]);
		expect(none({ kind: "issue", issue: "c1" })).toEqual([null, "c1 is closed, and closed issues are folded away here: v › Closed issues shows them."]);
		expect(none({ kind: "issue", issue: "h1" })).toEqual([null, "h1 isn't shown by this view (its search, folds or layout)."]);
		const ended = opened({ kind: "session", issue: "i2", attempt: "r0" });
		expect([...at(ended).slice(2, 4), ended.session]).toEqual(["i2", "i2's session has ended: its History tab lists it (select it, then i).", null]);
		expect(none({ kind: "issue", issue: "i2" }, () => ({ why: "this project is no longer registered" }))[1]).toBe("Can't open i2: this project is no longer registered.");
		expect(none({ kind: "need", need: "q1", issue: "i2" }, () => ({ why: "its issues aren't read (kata list failed)" }))[1]).toBe("Can't open that request: its issues aren't read (kata list failed).");
		expect(none({ kind: "issue", issue: "gone" }, sight({ stale: "offline: the daemon doesn't answer" }))[1]).toMatch(/deleted\)\. This view may be out of date \(offline: the daemon doesn't answer\)\.$/);
		// what wasn't there is never stood in for: a key moves from nothing to the first row
		const nav = opened({ kind: "issue", issue: "gone" });
		expect(selected(top(keys(nav, ["down"])), "issues", rows.issues)).toBe(0);
	});

	test("Find opens its result's destination the same way", () => {
		const c = { ...ctx(), finds: () => [{ id: "p", goal: { kind: "need", need: "q2", issue: "i3" } }] };
		const nav = keys(start(dashboard()), [{ name: "/", sequence: "/" }, { name: "q", sequence: "q" }, "return"], c);
		expect(at(arrive(nav, sight()))).toEqual(["needs", "needs", "q2", null, null]);
	});
});

describe("fitting text to cells", () => {
	test("cuts at the end with … by display width, never mid-cluster; a line break is a space", () => {
		expect(fit("Restore windows after a crash", 12)).toBe("Restore win…");
		expect(fit("再起動のテスト", 7)).toBe("再起動…");
		expect(Bun.stringWidth(fit("再起動のテスト", 7))).toBe(7);
		expect(fit("a👩‍💻b👩‍💻c", 5)).toBe("a👩‍💻b…");
		expect(fit("first\nsecond", 20)).toBe("first second");
		expect(fit("short", 8, true)).toBe("short   ");
		expect(right("7", 3)).toBe("  7");
	});
});

// A Project page's keys on fake rows: i1 (a parent of i2), i2, i3; its detail has labels and a publication editor.
const pctx = (over = {}, width = "wide", issueKeys = ["i1", "i2", "i3"], detailKeys = ["criterion:a", "c:7"]) => {
	let nav; // set by the caller through press's own nav: issue() reads the selection the key sees
	const c = {
		width,
		keys: (r) => (r === "issues" ? issueKeys : r === "detail" ? detailKeys : []),
		open: () => null,
		project: {
			issue: () => null, exists: (i) => issueKeys.includes(i), board: null, isParent: (i) => i === "i1", parent: (i) => (i === "i2" ? "i1" : null), folded: () => false,
			labels: () => ({ on: ["bug"], all: ["bug", "docs"] }),
			pub: (_i, draft = {}) => ({ rev: "r1", fields: [{ key: "publish", label: "Publish", choices: [{ id: "inherit", label: "Inherit" }, { id: "merge", label: "merge" }, { id: "merge-request", label: "merge-request" }], value: draft.publish ?? "inherit" }] }),
			refusal: (b, d) => (b === "i3" && d === "i1" ? "That would make a cycle: i1 already comes before i3." : null),
			pairs: () => [["i1", "i3"]], comment: (k) => k.startsWith("c:"), toggles: (k) => k.startsWith("criterion:"),
			...over,
		},
	};
	return { c, at: (n) => { nav = n; c.project.issue = () => issueKeys[selected(top(nav), "issues", issueKeys)] ?? null; return c; } };
};
const go = (nav, names, p) => names.reduce((n, name) => press(n, typeof name === "string" ? (name.length === 1 ? { name, sequence: name } : { name }) : name, p.at(n)).nav, nav);
const typeIn = (nav, s, p) => go(nav, [...s].map((ch) => ({ name: ch, sequence: ch })), p);

describe("Project page: browser, inspector and edits", () => {
	test("a comment draft is kept per issue across selection changes, a closed dialog and a refusal, and goes once posted", () => {
		const p = pctx();
		let nav = go(start(project("P")), ["c"], p); // on i1
		nav = typeIn(nav, "first line", p);
		nav = go(nav, ["return"], p); // a line break in free text
		nav = typeIn(nav, "second", p);
		nav = go(nav, ["escape", "down", "c"], p); // i2 gets its own empty draft
		expect(draftOf(nav, "P", "i2").text).toBe("");
		nav = typeIn(nav, "other", p);
		nav = go(nav, ["escape", "up", "c"], p);
		expect(draftOf(nav, "P", "i1").text).toBe("first line\nsecond");
		nav = go(nav, ["tab"], p);
		const out = press(nav, { name: "return" }, p.at(nav));
		expect(out.effect).toEqual({ kind: "comment", sent: 23, project: "P", issue: "i1", text: "first line\nsecond", reply: null, rev: 17 });
		nav = settled(out.nav, out.effect, { ok: false, error: "kata comment: offline" });
		expect([top(nav).dialog.error, top(nav).dialog.busy, draftOf(nav, "P", "i1").text]).toEqual(["kata comment: offline", null, "first line\nsecond"]);
		const again = press(nav, { name: "return" }, p.at(nav));
		nav = settled(again.nav, again.effect, { ok: true, message: "Posted your comment on i1." });
		expect([top(nav).dialog, top(nav).notice, draftOf(nav, "P", "i1").text, draftOf(nav, "P", "i2").text]).toEqual([null, "Posted your comment on i1.", "", "other"]);
	});

	test("Reply targets the selected comment; a paste into the search field joins its lines, into a comment keeps them", () => {
		const p = pctx();
		let nav = go(start(project("P")), ["tab", "down", "r"], p); // inspector, the comment item c:7
		expect(draftOf(nav, "P", "i1").reply).toBe("c:7");
		nav = go(nav, [{ name: "paste", sequence: "a\r\nb" }], p);
		expect(draftOf(nav, "P", "i1").text).toBe("a\nb");
		nav = go(nav, ["escape", "/", { name: "paste", sequence: "split\nratio" }], p);
		expect([top(nav).browse.q, top(nav).find]).toEqual(["split ratio", true]);
		nav = go(nav, ["escape"], p); // Esc clears the search
		expect([top(nav).browse.q, top(nav).find]).toEqual(["", false]);
	});

	test("View options edit a draft: Esc drops it, Enter applies; Tree folds with ← and → and ← climbs to the parent", () => {
		const p = pctx();
		let nav = go(start(project("P")), ["v", "right", "escape"], p);
		expect(top(nav).browse.opts.layout).toBe("tree");
		nav = go(nav, ["v", "right", "down", "right", "return"], p); // List, grouped by the next choice
		expect(top(nav).browse.opts).toMatchObject({ layout: "list", groups: { list: "priority" } });
		nav = go(nav, ["v", "left", "return"], p); // back to Tree
		nav = go(nav, ["left"], p);
		expect(top(nav).browse.folds).toEqual(["i1"]);
		const fold = pctx({ folded: (i) => i === "i1" });
		nav = go(nav, ["right"], fold);
		expect(top(nav).browse.folds).toEqual([]);
		nav = go(nav, ["down", "left"], p); // on i2: ← climbs to i1
		expect(selected(top(nav), "issues", ["i1", "i2", "i3"])).toBe(0);
	});

	test("Graph: Link refuses a cycle before sending, reverses with Tab, then adds; d removes the one pair; Esc climbs a level", () => {
		const p = pctx();
		let nav = go(start(project("P")), ["v", "right", "right", "right", "return"], p);
		expect(top(nav).browse.opts.layout).toBe("graph");
		nav = go(nav, ["end", "L", "home", "return"], p); // i3 then i1: "i3 blocks i1"
		expect(top(nav).dialog).toMatchObject({ kind: "link", blocker: "i3", dependent: "i1" });
		let out = press(nav, { name: "return" }, p.at(nav));
		expect([out.effect, top(out.nav).dialog.error]).toEqual([undefined, "That would make a cycle: i1 already comes before i3."]);
		nav = go(out.nav, ["tab"], p);
		out = press(nav, { name: "return" }, p.at(nav));
		expect(out.effect).toEqual({ kind: "link", sent: 1, project: "P", op: "add", blocker: "i1", dependent: "i3" });
		nav = settled(out.nav, out.effect, { ok: false, error: "That would make a cycle: i3 already comes before i1. Nothing changed." }); // kata's own recheck
		expect(top(nav).dialog.error).toContain("cycle");
		nav = go(nav, ["escape", "d"], p);
		out = press(nav, { name: "return" }, p.at(nav));
		expect(out.effect).toEqual({ kind: "link", sent: 2, project: "P", op: "rm", blocker: "i1", dependent: "i3" });
		nav = go(start(project("P")), ["v", "left", "return", "o"], p); // Graph is one step left of Tree; on i1 (a parent): into it
		expect(top(nav).browse.gpath).toEqual(["i1"]);
		nav = go(nav, ["escape"], p);
		expect([top(nav).browse.gpath, top(nav).sel.issues.key]).toEqual([[], "i1"]);
	});

	test("the publication editor sends its draft against the shown rev; a stale rev's refusal keeps the draft", () => {
		const p = pctx();
		let nav = go(start(project("P")), ["p", "right", "right"], p);
		expect(top(nav).dialog.draft).toEqual({ publish: "merge-request" });
		let out = press(nav, { name: "return" }, p.at(nav));
		expect(out.effect).toEqual({ kind: "pub", sent: 1, project: "P", issue: "i1", rev: "r1", draft: { publish: "merge-request" } });
		nav = settled(out.nav, out.effect, { ok: false, error: "i1's publication changed since it was shown: nothing changed. Look at it again and save once more." });
		expect([top(nav).dialog.kind, top(nav).dialog.draft, top(nav).dialog.error]).toEqual(["pub", { publish: "merge-request" }, expect.stringContaining("changed since it was shown")]);
	});

	test("a disappearing selection: the dialog bound to it closes with a notice and keeps the draft; the selection falls to its neighbour", () => {
		const p = pctx();
		let nav = go(start(project("P")), ["down", "c"], p);
		nav = typeIn(nav, "half", p);
		nav = reconcile(nav, (_pid, kind, i) => kind !== "issue" || i !== "i2");
		expect([top(nav).dialog, top(nav).notice, draftOf(nav, "P", "i2").text]).toEqual([null, "i2 is no longer in the list: its dialog closed; your draft is kept.", "half"]);
		expect(selected(top(nav), "issues", ["i1", "i3"])).toBe(1);
		expect(reconcile(nav, () => true)).toBe(nav); // nothing gone, nothing changed
	});

	// Esc while an edit runs closes its dialog; its answer may then arrive over a newer draft, another dialog or a reopened page.
	const post = (nav, p) => { const out = press(go(nav, ["tab"], p), { name: "return" }, p.at(go(nav, ["tab"], p))); return out; };
	const ok = (message) => ({ ok: true, message }), no = (error) => ({ ok: false, error });

	test("a late post on the same issue clears only the text it sent, never a draft edited since, in either order", () => {
		const p = pctx();
		let nav = typeIn(go(start(project("P")), ["c"], p), "A", p);
		const a = post(nav, p);
		nav = go(a.nav, ["escape", "c"], p); // the same issue's dialog again, before A's answer
		expect(top(nav).dialog.busy).toBe(null);
		nav = typeIn(nav, " more", p);
		const b = post(nav, p);
		expect([a.effect.sent, b.effect.sent, b.effect.text]).toEqual([2, 8, "A more"]);
		// A first: B's dialog stays busy, the newer draft stays; then B clears it
		let n = settled(b.nav, a.effect, ok("Posted your comment on i1."));
		expect([top(n).dialog?.busy, top(n).notice, draftOf(n, "P", "i1").text]).toEqual([8, "Posted your comment on i1.", "A more"]);
		n = settled(n, b.effect, ok("Posted your comment on i1."));
		expect([top(n).dialog, draftOf(n, "P", "i1").text]).toEqual([null, ""]);
		// B first: it clears its draft and closes its dialog; A's late answer touches nothing
		n = settled(b.nav, b.effect, ok("Posted your comment on i1."));
		n = typeIn(go(n, ["c"], p), "next", p);
		n = settled(n, a.effect, ok("Posted your comment on i1."));
		expect([top(n).dialog?.kind, top(n).dialog?.busy, draftOf(n, "P", "i1").text]).toEqual(["comment", null, "next"]);
		// reopened but not edited, the draft is the text posted and goes; one edit since and it stays
		n = settled(go(a.nav, ["escape", "c"], p), a.effect, ok("Posted your comment on i1."));
		expect([draftOf(n, "P", "i1").text, top(n).dialog?.kind]).toEqual(["", "comment"]);
		n = typeIn(go(a.nav, ["escape", "c"], p), "!", p);
		n = settled(n, a.effect, ok("Posted your comment on i1."));
		expect([draftOf(n, "P", "i1").text, top(n).dialog?.kind]).toEqual(["A!", "comment"]);
		// B clears the draft first; a new draft typed as long as A's never takes A's revision, so A's late answer leaves it
		n = settled(b.nav, b.effect, ok("Posted your comment on i1."));
		n = typeIn(go(n, ["c"], p), "x", p);
		n = settled(n, a.effect, ok("Posted your comment on i1."));
		expect(draftOf(n, "P", "i1").text).toBe("x");
	});

	test("a late answer never closes or attaches to another issue's dialog; a failure is a notice naming the edit", () => {
		const p = pctx();
		let nav = typeIn(go(start(project("P")), ["c"], p), "on i1", p);
		const a = post(nav, p);
		nav = typeIn(go(a.nav, ["escape", "down", "c"], p), "on i2", p);
		const b = post(nav, p);
		let n = settled(b.nav, a.effect, ok("Posted your comment on i1."));
		expect([top(n).dialog?.issue, top(n).dialog?.busy, draftOf(n, "P", "i1").text, draftOf(n, "P", "i2").text]).toEqual(["i2", b.effect.sent, "", "on i2"]);
		n = settled(b.nav, a.effect, no("kata comment: offline"));
		expect([top(n).dialog?.busy, top(n).dialog?.error, top(n).notice, draftOf(n, "P", "i1").text])
			.toEqual([b.effect.sent, null, "Posting your comment on i1 failed: kata comment: offline (your draft is kept)", "on i1"]);
		n = settled(n, b.effect, no("kata comment: busy")); // B's own refusal still lands on B
		expect([top(n).dialog?.issue, top(n).dialog?.busy, top(n).dialog?.error]).toEqual(["i2", null, "kata comment: busy"]);
		// a label dialog opened since isn't closed by a comment's answer, nor a comment dialog by a label's
		const l = press(go(a.nav, ["escape", "l"], p), { name: "return" }, p.at(go(a.nav, ["escape", "l"], p)));
		n = settled(l.nav, a.effect, ok("Posted your comment on i1."));
		expect([top(n).dialog?.kind, top(n).dialog?.busy]).toEqual(["label", l.effect.sent]);
		n = settled(n, l.effect, ok("Removed label bug from i1."));
		expect([top(n).dialog, top(n).notice]).toEqual([null, "Removed label bug from i1."]);
	});

	test("a page reopened after Back gets the old page's answer as a notice only", () => {
		const p = pctx();
		let nav = keys(start(dashboard()), ["down", "return"]); // project b
		nav = typeIn(go(nav, ["c"], p), "x", p);
		const a = post(nav, p);
		nav = go(a.nav, ["escape"], p);
		nav = keys(nav, ["escape", "return"]); // Back to the Dashboard, then b again: a new page
		nav = typeIn(go(nav, ["c"], p), "y", p);
		const b = post(nav, p);
		const n = settled(b.nav, a.effect, no("kata comment: offline"));
		expect([top(n).dialog?.busy, top(n).dialog?.error, top(n).notice, draftOf(n, "b", "i1").text])
			.toEqual([b.effect.sent, null, "Posting your comment on i1 failed: kata comment: offline (your draft is kept)", "xy"]);
	});

	test("Graph: a late link or unlink answer leaves the dialog opened since alone and names itself", () => {
		const p = pctx();
		let nav = go(start(project("P")), ["v", "right", "right", "right", "return"], p);
		nav = go(nav, ["L", "end", "return"], p); // i1 blocks i3
		const link = press(nav, { name: "return" }, p.at(nav));
		nav = go(link.nav, ["escape", "d"], p);
		const unlink = press(nav, { name: "return" }, p.at(nav));
		expect([link.effect.sent, unlink.effect.sent, top(unlink.nav).dialog.kind]).toEqual([1, 2, "unlink"]);
		let n = settled(unlink.nav, link.effect, no("kata: offline"));
		expect([top(n).dialog?.kind, top(n).dialog?.busy, top(n).dialog?.error, top(n).notice]).toEqual(["unlink", 2, null, "Making i1 block i3 failed: kata: offline"]);
		n = settled(n, unlink.effect, ok("i1 no longer blocks i3."));
		expect([top(n).dialog, top(n).notice]).toEqual([null, "i1 no longer blocks i3."]);
		// unlink first, then the link's late success: the unlink dialog's refusal stays; the success is a notice
		n = settled(unlink.nav, unlink.effect, no("kata: busy"));
		n = settled(n, link.effect, ok("i1 now blocks i3."));
		expect([top(n).dialog?.kind, top(n).dialog?.error, top(n).notice]).toEqual(["unlink", "kata: busy", "i1 now blocks i3."]);
	});

	test("Board and Graph open the inspector as a page at any width; q types into a field instead of quitting", () => {
		const p = pctx();
		let nav = go(start(project("P")), ["v", "right", "right", "return", "return"], p); // Board, then Enter
		expect([top(nav).inspector, focus(top(nav), "wide")]).toEqual([true, "detail"]);
		nav = go(nav, ["escape", "/"], p);
		const out = press(nav, { name: "q", sequence: "q" }, p.at(nav));
		expect([out.quit, top(out.nav).browse.q]).toEqual([undefined, "q"]);
	});
});

// A Project page over a Queue (i1's epic Run R1, then i2 up next) and Needs you (i2 asks a question, i3 proposes a
// change, i1 asks a structured question). i1 runs (revision 3 under loop run 171); i2 may start a Run.
const RUN = { run: "R1", epic: true, revision: 3, owner: "171", paused: false, workers: 2 };
const NEEDS = {
	"ask d#i2": { issue: "i2", asks: "a1", hold: "h1", digest: null, options: [], buttons: ["send"], off: null },
	"ask d#i3": { issue: "i3", asks: "a3", hold: "h3", digest: "d1", options: [], buttons: ["reject", "approve"], off: null },
	"ask d#i1": { issue: "i1", asks: "a4", hold: "h4", digest: null, options: ["Keep it", "Drop it"], buttons: [], off: null },
};
// r5's agent asks ask-1 of omp run g1 (its row last in Needs you); i2's question offers Unblock with agent, i3's nothing,
// i1 is a ticket's mirror (Plan with agent); two questions wait on a reply in all
const LIVE = { "live r5": { run: "r5", ask: "ask-1", generation: "g1", issue: "i2" } };
const GUIDE = { "ask d#i2": { issue: "i2", unblock: true, plan: false, all: 2 }, "ask d#i3": { issue: "i3", unblock: false, plan: false, all: 2 }, "ask d#i1": { issue: "i1", unblock: false, plan: true, all: 2 } };
const wctx = (over = {}, width = "wide") => {
	const lists = { issues: ["i1", "i2", "i3"], queue: ["run:R1", "next:i2"], needs: [...Object.keys(NEEDS), ...Object.keys(LIVE)], detail: [] };
	const project = { ...pctx().c.project, run: (i) => (i === "i1" ? RUN : i === "i2" ? { epic: false, open: 1, models: ["m-fast", "m-deep"], owner: "171" } : { why: "It can't start a Run now." }),
		boost: () => ({ plan: "p1", expect: "i2,i3", owner: "171", add: 2, to: 4 }), need: (id) => NEEDS[id] ?? null, live: (id) => LIVE[id] ?? null,
		guide: (id) => GUIDE[id] ?? { issue: null, unblock: false, plan: false, all: 2 }, ...over };
	const c = { width, keys: (r) => lists[r] ?? [], open: () => null, project };
	const issueOf = { "run:R1": "i1", "next:i2": "i2", "live r5": "i2", ...Object.fromEntries(Object.entries(NEEDS).map(([k, n]) => [k, n.issue])) };
	return { c, at: (n) => { const pg = top(n), k = selectedKey(pg, pg.dest, lists[pg.dest]); project.issue = () => issueOf[k] ?? k; return c; } };
};

describe("Project page: Queue, Runs and Needs you", () => {
	test("1 2 3 switch lists, each keeping its own selection; Enter inspects a Queue entry and Esc returns focus to it", () => {
		const p = wctx();
		let nav = go(start(project("P")), ["down", "2", "down"], p);
		expect([top(nav).dest, focus(top(nav), "wide"), selectedKey(top(nav), "queue", ["run:R1", "next:i2"])]).toEqual(["queue", "queue", "next:i2"]);
		nav = go(nav, ["return"], p);
		expect(focus(top(nav), "wide")).toBe("detail");
		nav = go(nav, ["escape", "1"], p);
		expect([top(nav).dest, selected(top(nav), "issues", ["i1", "i2", "i3"])]).toEqual(["issues", 1]);
		nav = go(nav, ["2"], p);
		expect(selectedKey(top(nav), "queue", ["run:R1", "next:i2"])).toBe("next:i2");
	});

	test("a Run with scheduling off: Start Run sends the issue and the models picked; a refusal keeps the dialog, Esc returns focus", () => {
		const p = wctx();
		let nav = go(start(project("P")), ["2", "down", "R"], p);
		expect(top(nav).dialog).toMatchObject({ kind: "run", issue: "i2", epic: false, models: ["m-fast", "m-deep"] });
		nav = go(nav, ["right"], p); // Generator: the first model
		let out = press(nav, { name: "return" }, p.at(nav));
		expect(out.effect).toEqual({ kind: "runStart", sent: out.effect.sent, project: "P", issue: "i2", epic: false, workers: 1, generator: "m-fast", evaluator: null, owner: "171" });
		nav = settled(out.nav, out.effect, { ok: false, error: "No Run started: i2 is waiting on you." });
		expect([top(nav).dialog.error, top(nav).dialog.busy, top(nav).dialog.generator]).toEqual(["No Run started: i2 is waiting on you.", null, "m-fast"]);
		out = press(nav, { name: "return" }, p.at(nav));
		nav = settled(out.nav, out.effect, { ok: true, message: "The Run of i2 started, in none of the regular slots." });
		expect([top(nav).dialog, top(nav).notice, focus(top(nav), "wide"), selectedKey(top(nav), "queue", ["run:R1", "next:i2"])]).toEqual([null, "The Run of i2 started, in none of the regular slots.", "queue", "next:i2"]);
		nav = go(nav, ["down", "R"], wctx({ run: () => ({ epic: true, open: 3, models: [] }) }));
		nav = go(nav, ["right", "right", "right", "right"], p); // workers stop at the epic's open work
		expect(top(nav).dialog.workers).toBe(3);
		nav = go(nav, ["escape", "R"], wctx({ run: () => ({ why: "It can't start a Run now." }) }));
		expect([top(nav).dialog, top(nav).notice]).toEqual([null, "It can't start a Run now."]);
	});

	test("a stale owner or revision: controls send the Run's revision and owner as shown; the refusal stays; Stop asks first", () => {
		const p = wctx();
		let nav = go(start(project("P")), ["2", "R"], p); // on the Run
		expect(top(nav).dialog).toMatchObject({ kind: "runctl", run: "R1", revision: 3, owner: "171" });
		let out = press(nav, { name: "return" }, p.at(nav)); // Pause
		expect(out.effect).toEqual({ kind: "runCtl", sent: out.effect.sent, project: "P", run: "R1", issue: "i1", op: "pause", revision: 3, owner: "171", workers: 2 });
		nav = settled(out.nav, out.effect, { ok: false, error: "Run R1 not changed: the repo's loop changed since (you saw loop run 171; loop run 172 runs now): read it again." });
		expect([top(nav).dialog.kind, top(nav).dialog.error]).toEqual(["runctl", expect.stringContaining("not changed")]);
		nav = go(nav, ["down", "right"], p);
		expect(press(nav, { name: "return" }, p.at(nav)).effect).toMatchObject({ op: "workers", workers: 3, revision: 3 });
		nav = go(nav, ["down"], p);
		out = press(nav, { name: "return" }, p.at(nav));
		expect([out.effect, top(out.nav).dialog.confirm]).toEqual([undefined, true]);
		out = press(out.nav, { name: "return" }, p.at(out.nav));
		expect(out.effect).toMatchObject({ op: "stop", revision: 3, owner: "171" });
		nav = reconcile(out.nav, (_p, kind) => kind !== "run");
		expect([top(nav).dialog, top(nav).notice]).toEqual([null, "That Run is no longer active: its dialog closed."]);
	});

	test("a stale boost: Add sends the plan shown; the loop's refusal keeps the dialog; no offer says why", () => {
		const p = wctx();
		let nav = go(start(project("P")), ["2", "b", "right", "down"], p); // Keep slots, then Add 2
		const out = press(nav, { name: "return" }, p.at(nav));
		expect(out.effect).toEqual({ kind: "boost", sent: out.effect.sent, project: "P", mode: "keep", expect: "i2,i3", plan: "p1", owner: "171", to: 4 });
		nav = settled(out.nav, out.effect, { ok: false, error: "No slots added: the plan changed (now 0123456789abcdef): i3's place moved." });
		expect([top(nav).dialog.kind, top(nav).dialog.plan, top(nav).dialog.error]).toEqual(["boost", "p1", expect.stringContaining("No slots added")]);
		nav = reconcile(nav, (_p, kind) => kind !== "boost");
		expect(top(nav).notice).toBe("The capacity boost is no longer on offer: its dialog closed.");
		nav = go(nav, ["b"], wctx({ boost: () => null }));
		expect([top(nav).dialog, top(nav).notice]).toEqual([null, expect.stringContaining("No capacity boost is on offer")]);
	});

	test("a changed hold and an answered request: the reply carries the hold shown, a refusal keeps the draft, a new question rebinds", () => {
		const p = wctx();
		let nav = go(start(project("P")), ["3", "a"], p); // i2's question
		expect(top(nav).dialog).toMatchObject({ kind: "answer", need: "ask d#i2", hold: "h1", asks: "a1" });
		nav = typeIn(nav, "Use the old API", p);
		nav = go(nav, ["tab"], p); // Reply
		let out = press(nav, { name: "return" }, p.at(nav));
		expect(out.effect).toEqual({ kind: "reply", sent: out.effect.sent, project: "P", need: "ask d#i2", issue: "i2", text: "Use the old API", hold: "h1", rev: draftOf(nav, "P", needDraft("ask d#i2")).rev });
		nav = settled(out.nav, out.effect, { ok: false, error: "Not posted: i2 holds another question now. Nothing was changed." });
		expect([top(nav).dialog.error, draftOf(nav, "P", needDraft("ask d#i2")).text]).toEqual([expect.stringContaining("another question"), "Use the old API"]);
		const asked = wctx({ need: (id) => (id === "ask d#i2" ? { ...NEEDS[id], asks: "a2", hold: "h2" } : NEEDS[id]) });
		out = press(nav, { name: "return" }, asked.at(nav));
		expect([out.effect, top(out.nav).dialog.hold, top(out.nav).dialog.error]).toEqual([undefined, "h2", expect.stringContaining("changed since you opened this")]);
		expect(press(out.nav, { name: "return" }, asked.at(out.nav)).effect).toMatchObject({ kind: "reply", hold: "h2", text: "Use the old API" });
		nav = reconcile(out.nav, (_p, kind) => kind !== "need"); // answered elsewhere
		expect([top(nav).dialog, top(nav).notice, draftOf(nav, "P", needDraft("ask d#i2")).text, focus(top(nav), "wide")])
			.toEqual([null, "That request no longer waits on you (answered or withdrawn): its dialog closed; your draft is kept.", "Use the old API", "needs"]);
	});

	test("an outdated patch: Approve sends the digest shown and a refusal keeps it; Reject needs a reason; a structured question sends the picked answer", () => {
		const p = wctx();
		let nav = go(start(project("P")), ["3", "down", "a", "tab", "tab"], p); // i3's proposal: field, Reject, Approve
		let out = press(nav, { name: "return" }, p.at(nav));
		expect(out.effect).toEqual({ kind: "approve", sent: out.effect.sent, project: "P", need: "ask d#i3", issue: "i3", digest: "d1", reject: null, rev: 0 });
		nav = settled(out.nav, out.effect, { ok: false, error: "Not applied: i3's proposal changed since it was shown (patch d2). Review it again." });
		expect([top(nav).dialog.kind, top(nav).dialog.digest, top(nav).dialog.error]).toEqual(["answer", "d1", expect.stringContaining("changed since")]);
		nav = go(nav, [{ name: "tab", shift: true }], p);
		out = press(nav, { name: "return" }, p.at(nav));
		expect([out.effect, top(out.nav).dialog.error]).toEqual([undefined, "Type the reason first."]);
		nav = go(nav, ["escape", "down", "a"], p); // i1's structured question: its first option
		out = press(nav, { name: "return" }, p.at(nav));
		expect(out.effect).toMatchObject({ kind: "reply", project: "P", need: "ask d#i1", issue: "i1", text: "Keep it", hold: "h4" });
	});

	test("narrow: Enter opens the request as a page and Enter there answers it; a row nothing answers says so", () => {
		const p = wctx({}, "narrow");
		let nav = go(start(project("P")), ["3", "return"], p);
		expect([top(nav).inspector, focus(top(nav), "narrow")]).toEqual([true, "detail"]);
		nav = go(nav, ["return"], p);
		expect(top(nav).dialog).toMatchObject({ kind: "answer", need: "ask d#i2" });
		nav = go(nav, ["escape", "escape", "a"], wctx({ need: () => null }, "narrow"));
		expect([top(nav).dialog, top(nav).notice]).toEqual([null, expect.stringContaining("Nothing here is answered")]);
	});

	test("a live agent question: Send carries the ask and omp run shown; a refusal keeps the draft; one asked since starts empty, a repeated Enter sends nothing, and the old answer goes only through Use your earlier answer, then Send", () => {
		const p = wctx(), ask1 = liveDraft(LIVE["live r5"]), ask2 = liveDraft({ ...LIVE["live r5"], ask: "ask-2" });
		let nav = go(start(project("P")), ["3", "down", "down", "down", "a"], p);
		expect(top(nav).dialog).toMatchObject({ kind: "live", need: "live r5", run: "r5", ask: "ask-1", generation: "g1", issue: "i2", earlier: null, focus: 0 });
		nav = go(nav, ["tab"], p);
		expect([press(nav, { name: "return" }, p.at(nav)).effect, top(press(nav, { name: "return" }, p.at(nav)).nav).dialog.error]).toEqual([undefined, "Type an answer first."]);
		nav = go(nav, ["tab"], p);
		nav = typeIn(nav, "Use tokens", p);
		nav = go(nav, ["tab"], p);
		let out = press(nav, { name: "return" }, p.at(nav));
		expect(out.effect).toEqual({ kind: "answer", sent: out.effect.sent, project: "P", need: "live r5", issue: "i2", run: "r5", ask: "ask-1", generation: "g1", text: "Use tokens", rev: draftOf(nav, "P", ask1).rev });
		expect(press(out.nav, { name: "return" }, p.at(out.nav)).effect).toBeUndefined(); // busy: once only
		nav = settled(out.nav, out.effect, { ok: false, error: "i2's agent asks something else now: read its new question first. Nothing was sent." });
		expect([top(nav).dialog.error, top(nav).dialog.busy, draftOf(nav, "P", ask1).text]).toEqual([expect.stringContaining("Nothing was sent"), null, "Use tokens"]);
		const asked = wctx({ live: (id) => (id === "live r5" ? { ...LIVE[id], ask: "ask-2" } : null) });
		out = press(nav, { name: "return" }, asked.at(nav));
		expect([out.effect, top(out.nav).dialog.ask, top(out.nav).dialog.focus, top(out.nav).dialog.earlier, top(out.nav).dialog.error])
			.toEqual([undefined, "ask-2", 0, `P\t${ask1}`, expect.stringContaining("asks something else now than when you opened this")]);
		expect([draftOf(out.nav, "P", ask2).text, draftOf(out.nav, "P", ask1).text]).toEqual(["", "Use tokens"]); // the old answer kept apart
		nav = go(out.nav, ["return", "tab", "return"], asked); // Enter again (a new line in the empty field), then Send
		expect(top(nav).dialog.error).toBe("Type an answer first.");
		nav = go(nav, ["tab"], asked);
		expect(top(nav).dialog.focus).toBe(2); // Use your earlier answer, offered only while one is kept
		nav = go(nav, ["return"], asked);
		expect([top(nav).dialog.focus, top(nav).dialog.earlier, draftOf(nav, "P", ask2).text, nav.drafts[`P\t${ask1}`]]).toEqual([0, null, "Use tokens", undefined]);
		out = press(go(nav, ["tab"], asked), { name: "return" }, asked.at(go(nav, ["tab"], asked)));
		expect(out.effect).toMatchObject({ kind: "answer", ask: "ask-2", generation: "g1", text: "Use tokens" });
		nav = settled(out.nav, out.effect, { ok: true, message: "Answered i2's agent." });
		expect([top(nav).dialog, top(nav).notice, draftOf(nav, "P", ask2).text]).toEqual([null, "Answered i2's agent.", ""]);
		nav = typeIn(go(nav, ["a"], asked), "Later", asked);
		nav = reconcile(nav, (_p, kind) => kind !== "need"); // answered in its tab
		expect([top(nav).dialog, top(nav).notice, draftOf(nav, "P", ask2).text]).toEqual([null, expect.stringContaining("no longer asks anything"), "Later"]);
	});

	test("PgUp PgDn Home End scroll a comment's, a reply's and a live answer's draft from any focus, never typing, moving or sending", () => {
		const c = pctx(), w = wctx();
		const comment = typeIn(go(start(project("P")), ["c"], c), "a\nb", c), reply = typeIn(go(start(project("P")), ["3", "a"], w), "a\nb", w);
		const live = typeIn(go(start(project("P")), ["3", "down", "down", "down", "a"], w), "a\nb", w);
		for (const [nav, p] of [[comment, c], [go(comment, ["tab"], c), c], [reply, w], [go(reply, ["tab"], w), w], [live, w], [go(live, ["tab"], w), w]])
			for (const [name, scroll] of [["pageup", { pages: -1 }], ["pagedown", { pages: 1 }], ["home", "start"], ["end", "end"]]) {
				const out = press(nav, { name }, p.at(nav));
				expect([out.scroll, out.effect, out.nav]).toEqual([scroll, undefined, nav]);
			}
	});

	test("a live ask id asked again after a relaunch (a new generation) is a new question: the old draft is offered, never sent as its answer", () => {
		const p = wctx(), relaunched = wctx({ live: (id) => (id === "live r5" ? { ...LIVE[id], generation: "g2" } : null) });
		let nav = typeIn(go(start(project("P")), ["3", "down", "down", "down", "a"], p), "Old", p);
		nav = go(nav, ["tab"], p);
		let out = press(nav, { name: "return" }, relaunched.at(nav));
		expect([out.effect, top(out.nav).dialog.generation, top(out.nav).dialog.earlier]).toEqual([undefined, "g2", `P\t${liveDraft(LIVE["live r5"])}`]);
		nav = go(out.nav, ["escape", "a"], relaunched); // reopened: the earlier answer is offered, the field empty
		expect([top(nav).dialog.generation, top(nav).dialog.earlier, draftOf(nav, "P", liveDraft({ ...LIVE["live r5"], generation: "g2" })).text]).toEqual(["g2", `P\t${liveDraft(LIVE["live r5"])}`, ""]);
		out = press(go(nav, ["tab"], relaunched), { name: "return" }, relaunched.at(go(nav, ["tab"], relaunched)));
		expect([out.effect, top(out.nav).dialog.error]).toEqual([undefined, "Type an answer first."]);
	});

	test("a live question whose generation is unknown is never sent unbound", () => {
		const unbound = wctx({ live: (id) => (id === "live r5" ? { ...LIVE[id], generation: null } : null) });
		let nav = typeIn(go(start(project("P")), ["3", "down", "down", "down", "a"], unbound), "Yes", unbound);
		nav = go(nav, ["tab"], unbound);
		const out = press(nav, { name: "return" }, unbound.at(nav));
		expect([out.effect, top(out.nav).dialog.error, draftOf(out.nav, "P", liveDraft({ ...LIVE["live r5"], generation: null })).text]).toEqual([undefined, UNBOUND_ANSWER, "Yes"]);
	});

	test("a late receipt for an earlier ask clears only that ask's answer, never the one typed to the ask after it", () => {
		const p = wctx(), asked = wctx({ live: (id) => (id === "live r5" ? { ...LIVE[id], ask: "ask-2" } : null) });
		const ask1 = liveDraft(LIVE["live r5"]), ask2 = liveDraft({ ...LIVE["live r5"], ask: "ask-2" });
		let nav = go(typeIn(go(start(project("P")), ["3", "down", "down", "down", "a"], p), "First", p), ["tab"], p);
		const first = press(nav, { name: "return" }, p.at(nav));
		nav = go(first.nav, ["escape", "a"], asked); // its receipt not in yet; ask-2 asked since
		expect([top(nav).dialog.ask, top(nav).dialog.earlier, draftOf(nav, "P", ask2).text]).toEqual(["ask-2", `P\t${ask1}`, ""]);
		nav = typeIn(nav, "Second", asked);
		const late = settled(nav, first.effect, { ok: false, error: "Nothing was sent." });
		expect([top(late).dialog.ask, top(late).notice, draftOf(late, "P", ask1).text, draftOf(late, "P", ask2).text])
			.toEqual(["ask-2", expect.stringContaining("(your draft is kept)"), "First", "Second"]);
		nav = settled(nav, first.effect, { ok: true, message: "Answered i2's agent." });
		expect([top(nav).dialog.ask, top(nav).dialog.busy, draftOf(nav, "P", ask1).text, draftOf(nav, "P", ask2).text]).toEqual(["ask-2", null, "", "Second"]);
	});

	test("u, U and P hand the terminal to the guided command of the selected request, the page left as it is; a row that offers none says why", () => {
		const p = wctx();
		let nav = go(start(project("P")), ["3"], p); // i2's question
		let out = press(nav, { name: "u", sequence: "u" }, p.at(nav));
		expect([out.effect, out.nav]).toEqual([{ kind: "foreground", project: "P", command: "unblock", target: "i2" }, nav]);
		out = press(nav, { name: "U", sequence: "U", shift: true }, p.at(nav));
		expect(out.effect).toEqual({ kind: "foreground", project: "P", command: "unblock", target: null });
		out = press(nav, { name: "P", sequence: "P", shift: true }, p.at(nav));
		expect([out.effect, top(out.nav).notice]).toEqual([undefined, expect.stringContaining("Plan with agent is for a tracker ticket's mirror")]);
		nav = go(nav, ["down", "down"], p); // i1, a mirror
		out = press(nav, { name: "P", sequence: "P", shift: true }, p.at(nav));
		expect(out.effect).toEqual({ kind: "foreground", project: "P", command: "plan", target: "i1" });
		out = press(nav, { name: "u", sequence: "u" }, p.at(nav));
		expect([out.effect, top(out.nav).notice]).toEqual([undefined, expect.stringContaining("Unblock with agent is for a question a reply answers")]);
		const none = wctx({ guide: () => ({ issue: null, unblock: false, plan: false, all: 0 }) });
		out = press(nav, { name: "U", sequence: "U", shift: true }, none.at(nav));
		expect([out.effect, top(out.nav).notice]).toEqual([undefined, expect.stringContaining("nothing to walk through")]);
		expect(press(go(start(project("P")), ["1"], p), { name: "u", sequence: "u" }, p.at(nav)).effect).toBe(undefined); // the issue list's own keys
	});

	// Esc while a Run, boost or answer runs closes its dialog; its answer may then arrive over a dialog opened since.
	const ok = (message) => ({ ok: true, message }), no = (error) => ({ ok: false, error });
	const enter = (nav, p) => press(nav, { name: "return" }, p.at(nav));

	test("a late Run start, Run control or boost answer never closes or attaches to the dialog opened since; it names itself", () => {
		const p = wctx();
		let nav = go(start(project("P")), ["2", "down", "R"], p);
		const a = enter(nav, p); // Start Run on i2
		nav = go(a.nav, ["escape", "R"], p); // i2's Start Run again
		const b = enter(nav, p);
		expect([a.effect.sent < b.effect.sent, top(b.nav).dialog.busy]).toEqual([true, b.effect.sent]);
		// A's success first: B still waits; then B's own refusal lands on B
		let n = settled(b.nav, a.effect, ok("The Run of i2 started, in none of the regular slots."));
		expect([top(n).dialog?.kind, top(n).dialog?.busy, top(n).notice]).toEqual(["run", b.effect.sent, "The Run of i2 started, in none of the regular slots."]);
		n = settled(n, b.effect, no("No Run started: i2 has a Run already."));
		expect([top(n).dialog?.busy, top(n).dialog?.error]).toEqual([null, "No Run started: i2 has a Run already."]);
		// B first, then A's late failure: a notice naming the start, no dialog reopened
		n = settled(b.nav, b.effect, ok("The Run of i2 started, in none of the regular slots."));
		n = settled(n, a.effect, no("roundhouse: offline"));
		expect([top(n).dialog, top(n).notice]).toEqual([null, "Starting a Run of i2 failed: roundhouse: offline"]);
		// a boost sent, Esc, then the Run's controls: the boost's answers leave Pause waiting
		nav = go(start(project("P")), ["2", "b"], p);
		const boost = enter(go(nav, ["down"], p), p);
		nav = go(boost.nav, ["escape", "up", "R"], p);
		const pause = enter(nav, p);
		expect([top(pause.nav).dialog.kind, pause.effect.op]).toEqual(["runctl", "pause"]);
		n = settled(pause.nav, boost.effect, no("No slots added: the plan changed."));
		expect([top(n).dialog?.kind, top(n).dialog?.busy, top(n).dialog?.error, top(n).notice])
			.toEqual(["runctl", pause.effect.sent, null, "The capacity boost failed: No slots added: the plan changed."]);
		n = settled(n, boost.effect, ok("Added 2 slots."));
		expect([top(n).dialog?.busy, top(n).notice]).toEqual([pause.effect.sent, "Added 2 slots."]);
		// and Pause's late answer leaves a boost dialog opened since alone
		nav = go(pause.nav, ["escape", "b"], p);
		n = settled(nav, pause.effect, no("Run R1 not changed: the repo's loop changed since."));
		expect([top(n).dialog?.kind, top(n).dialog?.busy, top(n).dialog?.error, top(n).notice])
			.toEqual(["boost", null, null, "Pausing the Run of i1 failed: Run R1 not changed: the repo's loop changed since."]);
	});

	test("a late reply or decision clears only the answer draft it sent, never one edited since, in either order; another request's dialog stays", () => {
		const p = wctx(), need = needDraft("ask d#i2");
		let nav = typeIn(go(start(project("P")), ["3", "a"], p), "A", p);
		const a = enter(go(nav, ["tab"], p), p);
		nav = typeIn(go(a.nav, ["escape", "a"], p), " more", p); // reopened: the draft is still there, edited since
		const b = enter(go(nav, ["tab"], p), p);
		expect([a.effect.text, b.effect.text, a.effect.rev < b.effect.rev]).toEqual(["A", "A more", true]);
		// A first: the newer draft and B's dialog stay; then B clears it
		let n = settled(b.nav, a.effect, ok("Answered i2."));
		expect([top(n).dialog?.busy, draftOf(n, "P", need).text, top(n).notice]).toEqual([b.effect.sent, "A more", "Answered i2."]);
		n = settled(n, b.effect, ok("Answered i2."));
		expect([top(n).dialog, draftOf(n, "P", need).text]).toEqual([null, ""]);
		// B first, a new draft typed as long as A's: A's late answer leaves it
		n = settled(b.nav, b.effect, ok("Answered i2."));
		n = typeIn(go(n, ["a"], p), "x", p);
		n = settled(n, a.effect, ok("Answered i2."));
		expect([top(n).dialog?.kind, top(n).dialog?.busy, draftOf(n, "P", need).text]).toEqual(["answer", null, "x"]);
		// A's late failure over i3's dialog: a notice, i3's dialog keeps waiting on nothing of A's
		nav = go(a.nav, ["escape", "down", "a"], p);
		n = settled(nav, a.effect, no("kata: offline"));
		expect([top(n).dialog?.need, top(n).dialog?.busy, top(n).dialog?.error, top(n).notice])
			.toEqual(["ask d#i3", null, null, "Answering i2 failed: kata: offline (your draft is kept)"]);
		// Approve sent, Esc, then a Reject reason typed: Approve's late success keeps the reason
		nav = go(start(project("P")), ["3", "down", "a", "tab", "tab"], p);
		const appr = enter(nav, p);
		nav = typeIn(go(appr.nav, ["escape", "a"], p), "too broad", p);
		n = settled(nav, appr.effect, ok("Approved i3's proposal."));
		expect([top(n).dialog?.kind, draftOf(n, "P", needDraft("ask d#i3")).text, top(n).notice]).toEqual(["answer", "too broad", "Approved i3's proposal."]);
		// the Reject itself: its success clears the reason it sent; its refusal keeps it with a named notice once Esc'd
		const rej = enter(go(n, ["tab"], p), p); // from the reason field to Reject
		expect(rej.effect).toMatchObject({ kind: "approve", reject: "too broad" });
		n = settled(go(rej.nav, ["escape"], p), rej.effect, no("kata: busy"));
		expect([top(n).notice, draftOf(n, "P", needDraft("ask d#i3")).text]).toEqual(["Rejecting i3's proposal failed: kata: busy (your draft is kept)", "too broad"]);
		n = settled(rej.nav, rej.effect, ok("Rejected i3's proposal."));
		expect([top(n).dialog, draftOf(n, "P", needDraft("ask d#i3")).text]).toEqual([null, ""]);
	});
});
