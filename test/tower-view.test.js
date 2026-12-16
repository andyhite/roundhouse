// tower/tower-view.js: issueTree, issueView, findOf, toastOf and selection rules.
import { describe, expect } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ago } from "../src/runtime/time.js";
import { FIND_ROWS, findOf, issueTree, issueView, missingParents, selection, toastOf } from "../src/tower/tower-view.js";
import { concurrent as test, scratchDir } from "./loop-fixture.js";

const tmp = () => scratchDir("roundhouse-core-");

describe("tower view data", () => {
	const at = (config) => { const dir = tmp(); if (config !== undefined) writeFileSync(join(dir, ".roundhouse.json"), JSON.stringify(config)); return dir; };
	test("issueTree keeps the closed issues of the last doneDays days, none at 0; issueView builds its board from the config and counts the open issues no column holds", () => {
		const NOW = 1_800_000_000_000, DAY = 86_400_000, iso = (ago) => new Date(NOW - ago).toISOString();
		const issue = (id, work, extra = {}) => ({ short_id: id, title: id, status: "open", priority: 2, labels: [], created_at: iso(DAY), child_counts: { open: 0, total: 0 }, metadata: work ? { "work.status": work } : {}, ...extra });
		const open = [issue("a", "triage"), issue("b", "building"), issue("c", "blocked"), issue("d", "review"), issue("e", "ready", { labels: [{ label: "acceptance" }] })];
		const closed = [issue("x", "approved", { status: "closed", closed_at: iso(2 * DAY) }), issue("y", "approved", { status: "closed", closed_at: iso(5 * DAY) })];
		const queue = { ready: [], notReady: [] };
		const ids = (rows) => rows.filter((r) => r.state === "closed").map((r) => r.id);
		expect(ids(issueTree(open, closed, queue, NOW))).toEqual(["x"]);
		expect(ids(issueTree(open, closed, queue, NOW, 7))).toEqual(["x", "y"]);
		expect(ids(issueTree(open, closed, queue, NOW, 0))).toEqual([]);
		const view = (board, days) => issueView("/r", issueTree(open, closed, queue, NOW, days), null, undefined, board);
		const shape = (v) => v.board.map((c) => `${c.id}/${c.label}: ${c.cards.map((k) => v.rows[k.at - 1].issue).join(",")}`);
		const plain = view(undefined);
		expect(shape(plain)).toEqual(["triage/Triage: a", "ready/Ready: ", "building/Building: b", "review/Review: d", "reviewing/Reviewing: ", "rejected/Rejected: ", "approved/Approved: ", "blocked/Blocked: c", "done/Done: x"]);
		expect([plain.doneDays, plain.hidden]).toEqual([3, 0]);
		const cfg = { columns: [{ title: "Todo", statuses: ["triage", "ready"] }, { title: "Doing", statuses: ["building", "review"] }], doneDays: 7 };
		const mine = view(cfg, 7);
		expect(shape(mine)).toEqual(["triage/Todo: a", "building/Doing: b,d", "done/Done: x,y"]);
		expect([mine.doneDays, mine.hidden]).toEqual([7, 1]);
		expect(shape(view({ ...cfg, doneDays: 0 }, 0))).toEqual(["triage/Todo: a", "building/Doing: b,d"]);
	});
	test("an open issue whose parent closed past doneDays sits at depth 1 under that parent's context row, a grandparent missing the same way at depth 0 above it", () => {
		const NOW = 1_800_000_000_000, DAY = 86_400_000, iso = (ago) => new Date(NOW - ago).toISOString();
		const ref = (id, project = "p") => ({ short_id: id, project, qualified_id: `${project}#${id}`, status: "closed" });
		const issue = (id, extra = {}) => ({ short_id: id, qualified_id: `p#${id}`, title: id, status: "open", priority: 2, labels: [], created_at: iso(40 * DAY), child_counts: { open: 0, total: 0 }, metadata: { "work.status": "ready" }, ...extra });
		const shut = (id, extra) => issue(id, { status: "closed", closed_at: iso(30 * DAY), closed_reason: "done", metadata: {}, ...extra });
		const child = issue("kid", { parent: ref("par") });
		const par = shut("par", { parent: ref("gp"), child_counts: { open: 1, total: 1 } }), gp = shut("gp", { child_counts: { open: 0, total: 1 } });
		const queue = { ready: [{ id: "kid" }], notReady: [] };
		// par is in the closed list (closed 30 days ago, past doneDays 3); gp is in neither list: what tower reads with kata show
		expect(missingParents([child], [par], NOW, 3).map((p) => p.short_id)).toEqual(["gp"]);
		expect(missingParents([child], [par], NOW, 3, [gp])).toEqual([]);
		const rows = issueTree([child], [par], queue, NOW, 3, [gp]);
		expect(rows.map((r) => [r.id, r.depth, r.state, r.context ?? false])).toEqual([["gp", 0, "closed", true], ["par", 1, "closed", true], ["kid", 2, "open", false]]);
		// with no grandparent: kid at depth 1 under par's context row at depth 0
		const lone = { ...par, parent: undefined };
		expect(issueTree([child], [lone], queue, NOW, 3).map((r) => [r.id, r.depth, r.context ?? false])).toEqual([["par", 0, true], ["kid", 1, false]]);
		// gp unread (kata can't read it): par stays the top, kid under it
		expect(issueTree([child], [par], queue, NOW, 3).map((r) => [r.id, r.depth])).toEqual([["par", 0], ["kid", 1]]);
		// the view: muted closed context rows with their reason; no card, not counted among the open
		const v = issueView("/r", rows, null);
		expect(v.rows.map((r) => [r.issue, r.context ?? false, r.note ?? null])).toEqual([["gp", true, "closed: done"], ["par", true, "closed: done"], ["kid", false, null]]);
		expect(v.board.flatMap((c) => c.cards.map((k) => v.rows[k.at - 1].issue))).toEqual(["kid"]);
		// a context row with no issue left under it isn't drawn
		expect(issueTree([], [par], queue, NOW, 3, [gp])).toEqual([]);
	});
	test("an issue whose parent is in another project stays at depth 0, and that parent isn't asked for", () => {
		const NOW = 1_800_000_000_000;
		const child = { short_id: "kid", qualified_id: "p#kid", title: "kid", status: "open", labels: [], parent: { short_id: "far", project: "other", qualified_id: "other#far", status: "closed" } };
		expect(missingParents([child], [], NOW, 3)).toEqual([]);
		expect(issueTree([child], [], { ready: [], notReady: [] }, NOW, 3).map((r) => [r.id, r.depth])).toEqual([["kid", 0]]);
	});
	test("findOf lists held issues in --queue's notReady order with why, not the tree's; caps each text; counts sessions toward its row bound", () => {
		const NOW = 1_800_000_000_000;
		const issue = (id, priority) => ({ short_id: id, title: id, status: "open", priority, labels: [], created_at: "2026-01-01T00:00:00Z", child_counts: { open: 0, total: 0 }, metadata: { "work.status": "ready" } });
		// the tree orders siblings by priority (b before a); notReady's order (a, then b) is the one Find… keeps
		const rows = issueTree([issue("a", 3), issue("b", 1), issue("c", 2)], [], { ready: [{ id: "c" }], notReady: [{ id: "a", why: "someday" }, { id: "b", why: "blocked by c" }] }, NOW);
		expect(rows.map((r) => [r.id, r.queue, r.held ?? null])).toEqual([["b", null, { at: 2, why: "blocked by c" }], ["c", 1, null], ["a", null, { at: 1, why: "someday" }]]);
		const long = "x".repeat(200);
		const found = findOf([{ dir: "/r/p", name: "p", detail: "1/2", sessions: [{ id: "run 1", issue: "s1", title: long, role: "generator", state: "working", pane: 7 }], issues: rows }]);
		expect(found.map((r) => `${r.kind} ${r.label.slice(0, 8)} | ${r.detail}`)).toEqual(["project p | 1/2", `session s1 xxxxx | p · generator · working`, "issue c c | p · #1 in queue", "issue a a | p · held: someday", "issue b b | p · held: blocked by c"]);
		expect([found[1].label.length, found[1].label.endsWith("…")]).toEqual([120, true]);
		const many = Array.from({ length: FIND_ROWS }, (_, n) => ({ id: `run ${n}`, issue: `s${n}`, title: "t", role: null, state: "working", pane: n }));
		const capped = findOf([{ dir: "/r/p", name: "p", detail: "", sessions: many, issues: rows }]);
		expect([capped.length, capped.at(-1)]).toEqual([FIND_ROWS + 2, { id: "more /r/p", kind: "more", dir: "/r/p", project: "p", label: "3 more in p", detail: "opens its Issues tab" }]);
	});
});

describe("the block's toast", () => {
	const sections = [{ dir: "/a" }, { dir: "/b" }];
	const info = { key: "human /a a9", dir: "/a", level: "info", text: "alpha: Pick a name needs you", sub: "a9 · which name?" };
	const alert = { key: "alert /a t1", dir: "/a", level: "error", text: "alpha: a1 is blocked", sub: "" };
	const merged = { key: "main /b f1", dir: "/b", level: "success", text: "beta: b2 reached main, pushed", sub: "Title b2" };
	test("notices new together share one toast at the most severe level, its texts and subs most severe first", () => {
		const seen = toastOf([], sections, null).seen; // the first answer: only learns
		expect(toastOf([merged, info, alert], sections, seen).toast).toEqual({ level: "error", text: "alpha: a1 is blocked · alpha: Pick a name needs you · beta: b2 reached main, pushed", sub: "a9 · which name? · Title b2" });
		expect(toastOf([info, alert], sections, seen).toast.level).toBe("error"); // an info, then an alert: the alert's level
		expect(toastOf([info], sections, seen).toast).toEqual({ level: "info", text: info.text, sub: info.sub });
		expect(toastOf([alert], sections, seen).toast).toEqual({ level: "error", text: alert.text, sub: null });
	});
	test("only what's new since the answer before toasts: never on the first, a repo coming into view or a repeat", () => {
		expect(toastOf([info], sections, null).toast).toBeNull();
		const first = toastOf([info], sections, toastOf([], sections, null).seen);
		expect(first.toast.text).toBe(info.text);
		expect(toastOf([info], sections, first.seen).toast).toBeNull(); // still true: no repeat
		expect(toastOf([info], sections, toastOf([], [{ dir: "/b" }], null).seen).toast).toBeNull(); // alpha wasn't shown before
		expect(toastOf([info], sections, toastOf([], sections, null).seen).toast).not.toBeNull(); // gone, then back: new again
	});
});

describe("the block's selection rules", () => {
	// alpha's loop runs (one session, an idle slot, a question, a finished session); beta's is stopped and not set up
	const sections = [
		{ dir: "/a", row: { id: "project /a" }, rows: [{ id: "run r1" }, { id: "idle /a", disabled: true }], controls: [{ act: "pause" }], buttons: [{ act: "pause", variant: "default" }] },
		{ dir: "/b", row: { id: "project /b" }, rows: [{ id: "run r2" }], controls: [], buttons: [{ act: "setup", variant: "primary" }] },
	];
	const rows = sections.flatMap((s) => s.rows.map((r) => ({ ...r, dir: s.dir })));
	const needs = [{ id: "ask /a#a9", dir: "/a" }, { id: "run r2", dir: "/b" }, { id: "unknown /b", dir: "/b", disabled: true }];
	const dock = [{ id: "done f1", dir: "/a" }, { id: "done f2", dir: "/b" }, { id: "done f3", dir: "/a" }];
	const scoped = { "/a": { rows: [rows[0], rows[1]], needs: [needs[0]] }, "/b": { rows: [rows[2]], needs: [needs[1], needs[2]] } };
	const recent = { pages: { "/a": [[dock[0], dock[2]]], "/b": [[dock[1]]] } };
	const targets = { "run r1": { pane: 7, asked: null }, "run r2": { pane: 8, asked: "Which one?" }, "ask /a#a9": { pane: null, asked: null } };
	const v = selection({ sections, rows, needs, dock, scoped, recent, targets });
	test("the loop p, s and ⇧S act on: a row's own project's running loop, none while it has none; with nothing selected, the only one", () => {
		expect(v.loops).toEqual({ "run r1": "/a", "idle /a": "/a", "run r2": false, "ask /a#a9": "/a", "unknown /b": false, "done f1": "/a", "done f2": false, "done f3": "/a", "project /a": "/a", "project /b": false });
		expect(v.only).toBe("/a");
		expect(selection({ sections: [sections[0], { ...sections[1], controls: [{ act: "pause" }] }], rows, needs, dock, scoped, recent, targets }).only).toBeNull(); // two running: none
	});
	test("pages: each scope's views' rows ↑/↓ step through per page, as drawn, without disabled rows", () => {
		expect(v.pages.all).toEqual({ projects: [["project /a", "project /b"]], needs: [["ask /a#a9", "run r2"]] }); // the Overview: every project, Needs you across them
		expect(v.pages["/a"]).toEqual({ sessions: [["run r1", "done f1", "done f3"]], needs: [["ask /a#a9"]], issues: [[]], board: [[]], feed: [[]] }); // Sessions: the running rows, then Recent's page
		expect(v.pages["/b"]).toEqual({ sessions: [["run r2", "done f2"]], needs: [["run r2"]], issues: [[]], board: [[]], feed: [[]] }); // pages; Issues the block orders, nothing to select in Feed
	});
	test("primary: Send for a question and for a session whose agent waits, a project's card's primary, nothing else", () => {
		expect(v.primary).toEqual({ "ask /a#a9": "send", "run r2": "send", "project /b": "setup" });
		// a row that isn't a question gets no Send for a "#" in its project's path
		const odd = selection({ sections, rows, needs: [...needs, { id: "unknown /c#d", dir: "/c#d" }], dock, scoped, recent, targets });
		expect(odd.primary).toEqual(v.primary);
	});
});
