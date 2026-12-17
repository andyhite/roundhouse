// The Project block's Graph (src/tower/graph.ts, carried on issueView and shellIssuesOf): each level's cards, its edges and
// their concrete pairs, containment never drawn, External cards, a projected cycle, and positions that don't move.
import { expect, test } from "bun:test";
import { BOARD } from "../../../src/config/load.ts";
import { graphOf } from "../../../src/tower/graph.ts";
import { ISSUE_BYTES, issueTree, issueView, shellIssuesOf } from "../../../src/tower/issues.ts";
import { ballastIssues, NOW, trimmedIssues } from "../../support/graph-fixture.js";

const viewOf = ({ open, closed = [], queue = { ready: [], notReady: [] } }) => issueView("/r/p", issueTree(open, closed, queue, NOW, 3), null, () => null, BOARD, NOW);
// a level as ids: cards "id@x,y" (ext "*"), edges "from>to D|I|DI: pairs"
function named(v) {
	const id = (k) => (typeof k === "number" ? v.rows[k - 1].issue : k);
	return Object.fromEntries(v.graph.levels.map((l) => [l.at ? id(l.at) : "", {
		w: l.w, h: l.h,
		cards: l.cards.map((c) => `${id(c.at ?? c.ref)}${c.ext ? "*" : ""}@${c.x},${c.y}`),
		edges: l.edges.map((e) => `${id(e.from)}>${id(e.to)} ${e.direct ? "D" : ""}${e.indirect ? "I" : ""}: ${e.pairs.map((p) => p.map(id).join(">")).join(", ")}`),
	}]));
}

test("each level holds its immediate children: solid where both ends are the cards, dashed through a child, the concrete pairs kept, containment never drawn", () => {
	const g = named(viewOf(ballastIssues()));
	expect(Object.keys(g)).toEqual(["", "win", "lay", "rel", "web", "keys"]);
	// the top: only top-level issues and parents; win's child recov blocks rel's child sign: dashed win > rel; keys blocks
	// rel itself (solid) and kn1 blocks notes (dashed) on the same two cards; win names its own child lay as a blocker and
	// sign its own epic: neither is an edge
	expect(g[""].edges).toEqual([
		"keys>rel DI: keys>rel, kn1>notes",
		"win>rel I: recov>sign",
		"appr>web I: appr>w1",
		"docs#d12>web I: docs#d12>w2",
	]);
	// one canvas: the unconnected cards fill the rows' spare columns, then a row of their own
	expect(g[""]).toMatchObject({ w: 4, h: 3, cards: ["win@0,0", "keys@1,0", "appr@2,0", "docs#d12*@3,0", "rel@0,1", "web@1,1", "chk@2,1", "guide@3,1", "perf@1,2", "help@2,2"] });
	// inside Window restoration: the done prerequisites first, Session layout's children projected onto it, sign outside
	expect(g.win.cards).toEqual(["save@0.5,0", "disp@1.5,0", "n601@0,1", "lay@1,1", "ratio@2,1", "recov@1,2", "sign*@1,3"]);
	expect(g.win.edges).toEqual(["save>n601 D: save>n601", "save>lay I: save>split", "disp>lay I: disp>tab", "disp>ratio D: disp>ratio",
		"n601>recov D: n601>recov", "lay>recov I: split>recov, tab>recov", "recov>sign D: recov>sign"]);
	// a level further down: the outside ends are External cards, the concrete issues themselves, solid to their dependents
	expect(g.lay.cards).toEqual(["save*@0,0", "disp*@1,0", "split@0,1", "tab@1,1", "recov*@0.5,2"]);
	expect(g.lay.edges).toEqual(["save>split D: save>split", "disp>tab D: disp>tab", "split>recov D: split>recov", "tab>recov D: tab>recov"]);
	// no level draws a parent and its own descendant joined
	const v = viewOf(ballastIssues());
	for (const l of v.graph.levels) for (const e of l.edges) for (const [b, d] of e.pairs) {
		if (typeof b !== "number") continue;
		expect(v.rows[d - 1].path ?? []).not.toContain(v.rows[b - 1].issue);
		expect(v.rows[b - 1].path ?? []).not.toContain(v.rows[d - 1].issue);
	}
	// links: every link between listed issues, containment too (lay blocks win, rel blocks sign), what link editing checks
	const id = (k) => v.rows[k - 1].issue;
	expect(v.graph.links.map(([b, d]) => `${id(b)}>${id(d)}`).toSorted()).toEqual(["appr>w1", "disp>ratio", "disp>tab", "keys>rel", "kn1>notes", "lay>win",
		"n601>recov", "recov>sign", "rel>sign", "save>n601", "save>split", "split>recov", "tab>recov", "w3>w4"]);
});

test("a progress refresh moves no card: status, activity and priority changes give the same graph", () => {
	const moved = ballastIssues({ progress: true });
	for (const i of moved.open) i.priority = i.priority === 0 ? 3 : 0; // a reprioritisation reorders the tree, not the graph
	expect(named(viewOf(moved))).toEqual(named(viewOf(ballastIssues())));
});

test("separate child links can project onto a cycle: both edges stay, each with its own pair, and every card gets a place", () => {
	const k = (id, extra = {}) => ({ short_id: id, qualified_id: `p#${id}`, project: "p", title: id, status: "open", labels: [], created_at: `2026-01-01T00:00:${id.length}0Z`,
		child_counts: { open: 0, total: 0 }, metadata: { "work.status": "ready" }, ...extra });
	const under = (id) => ({ parent: { short_id: id, project: "p", qualified_id: `p#${id}`, status: "open" } });
	const after = (id) => ({ blocked_by: [{ short_id: id, project: "p", qualified_id: `p#${id}`, status: "open" }] });
	const g = named(viewOf({ open: [k("a"), k("a1", under("a")), k("a2", { ...under("a"), ...after("b2") }), k("b"), k("b1", { ...under("b"), ...after("a1") }), k("b2", under("b"))] }));
	expect(g[""].edges).toEqual(["b>a I: b2>a2", "a>b I: a1>b1"]);
	expect(g[""].cards).toEqual(["a@0,0", "b@0,1"]);
	// a real ticket cycle is kept as data too
	const c = named(viewOf({ open: [k("x", after("y")), k("y", after("x"))] }));
	expect(c[""].edges).toEqual(["y>x D: y>x", "x>y D: x>y"]);
	expect(c[""].cards).toHaveLength(2);
});

test("an issue the read didn't list: an open one is an External card, a closed one (satisfied, not listed) is left out", () => {
	const k = (id, blocked_by) => ({ short_id: id, qualified_id: `p#${id}`, project: "p", title: id, status: "open", labels: [], created_at: "2026-01-01T00:00:00Z",
		child_counts: { open: 0, total: 0 }, metadata: { "work.status": "ready" }, blocked_by });
	const g = named(viewOf({ open: [k("a", [{ short_id: "z9", project: "q", qualified_id: "q#z9", status: "open" }]), k("b", [{ short_id: "old", project: "p", qualified_id: "p#old", status: "closed" }])] }));
	expect(g[""].cards).toEqual(["q#z9*@0,0", "b@1,0", "a@0.5,1"]);
	expect(g[""].edges).toEqual(["q#z9>a D: q#z9>a"]);
});

test("a local issue and another project's with the same short id are two cards, each pair its own", () => {
	const k = (id, blocked_by = []) => ({ short_id: id, qualified_id: `p#${id}`, project: "p", title: id, status: "open", labels: [], created_at: "2026-01-01T00:00:00Z",
		child_counts: { open: 0, total: 0 }, metadata: { "work.status": "ready" }, blocked_by });
	const at = (project, id) => ({ short_id: id, project, qualified_id: `${project}#${id}`, status: "open" });
	const g = named(viewOf({ open: [k("a123"), k("b123", [at("q", "a123")]), k("c1", [at("p", "a123"), at("q", "a123")])] }));
	expect(g[""].edges.toSorted()).toEqual(["a123>c1 D: a123>c1", "q#a123>b123 D: q#a123>b123", "q#a123>c1 D: q#a123>c1"]);
});

test("a large generated graph: deterministic, one place per card, every edge between drawn cards and every crossing pair accounted for", () => {
	let seed = 7;
	const rand = (n) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
	const open = [];
	for (let n = 0; n < 240; n++) {
		const id = `i${n}`, up = n >= 12 ? `i${rand(Math.min(n, 60))}` : null;
		const b = n > 0 && rand(3) === 0 ? `i${rand(n)}` : null;
		const blocked_by = b ? [{ short_id: b, project: "p", qualified_id: `p#${b}`, status: "open" }] : [];
		open.push({ short_id: id, qualified_id: `p#${id}`, project: "p", title: `Issue ${n}`, status: "open", labels: [], created_at: new Date(n * 1000).toISOString(),
			child_counts: { open: 0, total: 0 }, metadata: { "work.status": "ready" }, blocked_by, ...(up ? { parent: { short_id: up, project: "p", qualified_id: `p#${up}`, status: "open" } } : {}) });
	}
	const t0 = performance.now();
	const v = viewOf({ open });
	expect(performance.now() - t0).toBeLessThan(2000);
	expect(JSON.stringify(viewOf({ open: structuredClone(open) }).graph)).toBe(JSON.stringify(v.graph));
	for (const l of v.graph.levels) {
		const at = new Set(l.cards.map((c) => `${c.x},${c.y}`));
		expect(at.size).toBe(l.cards.length);
		const keys = new Set(l.cards.map((c) => c.at ?? c.ref));
		for (const e of l.edges) expect(keys.has(e.from) && keys.has(e.to) && e.pairs.length > 0).toBe(true);
		for (const c of l.cards) expect(c.x >= 0 && c.x <= l.w - 1 && c.y >= 0 && c.y < l.h).toBe(true);
	}
	// at the top every pair joins two different top-level branches, or one branch inside itself, or a parent and its descendant
	const top = v.graph.levels[0];
	const drawn = top.edges.reduce((s, e) => s + e.pairs.length, 0);
	const rootOf = (k) => (v.rows[k - 1].up ? rootOf(v.rows[k - 1].up) : k);
	let crossing = 0;
	v.rows.forEach((r, n) => {
		const by = open.find((i) => i.short_id === r.issue).blocked_by.map((b) => v.rows.findIndex((x) => x.issue === b.short_id) + 1);
		for (const b of by) if (rootOf(b) !== rootOf(n + 1)) crossing++;
	});
	expect(drawn).toBe(crossing);
});

test("shellIssuesOf's cut keeps only the kept rows' levels, cards and pairs", () => {
	const v = viewOf(ballastIssues());
	const { open, closed, queue } = ballastIssues();
	expect(graphOf(v.rows, issueTree(open, closed, queue, NOW, 3))).toEqual(v.graph);
	expect(shellIssuesOf(v).graph).toEqual(v.graph);
	// 520 issues in a chain, each after the one before: the first 500 rows are kept, and nothing of the rest
	const many = Array.from({ length: 520 }, (_, n) => ({ short_id: `c${n}`, qualified_id: `p#c${n}`, project: "p", title: `c${n}`, status: "open", labels: [],
		created_at: new Date(n * 1000).toISOString(), child_counts: { open: 0, total: 0 }, metadata: { "work.status": "ready" },
		blocked_by: n ? [{ short_id: `c${n - 1}`, project: "p", qualified_id: `p#c${n - 1}`, status: "open" }] : [] }));
	const s = shellIssuesOf(viewOf({ open: many }));
	const n = s.rows.length;
	expect(n).toBeLessThan(520);
	for (const l of s.graph.levels) {
		expect(l.cards.every((c) => c.at <= n)).toBe(true);
		expect(l.edges.every((e) => e.from <= n && e.to <= n && e.pairs.every(([b, d]) => b <= n && d <= n))).toBe(true);
	}
	expect(s.graph.levels[0].edges).toHaveLength(n - 1);
});

test("shellIssuesOf's cut keeps each kept edge's flags true to kata, counts the pairs it cut, and makes none up", () => {
	const v = viewOf(trimmedIssues());
	const s = shellIssuesOf(v);
	const n = s.rows.length, at = (id) => s.rows.findIndex((r) => r.issue === id) + 1;
	expect(at("a0")).toBeGreaterThan(0);
	expect(at("a598")).toBe(0);
	expect(at("a599")).toBe(0);
	const g = named(s), lv = Object.fromEntries(s.graph.levels.map((l) => [l.at ? s.rows[l.at - 1].issue : "", l]));
	const edge = (l, a, b) => lv[l].edges.find((e) => e.from === at(a) && e.to === at(b));
	// P > A: its last pair cut, still dashed (p1 does block a599 in kata), with no pair to offer and one counted
	expect(g[""].edges).toContain("P>A I: ");
	expect(edge("", "P", "A").more).toBe(1);
	// Q > A: direct and indirect at once, one indirect pair cut and the kept ones listed
	expect(g[""].edges).toContain("Q>A DI: Q>A, q1>a0");
	expect(edge("", "Q", "A").more).toBe(1);
	expect(lv[""].more).toBe(2);
	// External endpoints: Q's level keeps the listed a0 and counts the cut a598; P's level keeps no edge to the cut a599
	expect(g.Q.edges).toEqual(["q1>a0 D: q1>a0"]);
	expect(g.Q.cards.map((c) => c.split("@")[0])).toEqual(["q1", "a0*"]);
	expect(lv.Q.more).toBe(1);
	expect(g.P.edges).toEqual([]);
	expect(lv.P.more).toBe(1);
	expect(edge("Q", "q1", "a0").more).toBeUndefined();
	// every pair the cut keeps is listed and real, and the whole stays bounded
	for (const l of s.graph.levels) for (const e of l.edges) for (const [b, d] of e.pairs) expect((typeof b !== "number" || b <= n) && d <= n).toBe(true);
	expect(Buffer.byteLength(JSON.stringify(s))).toBeLessThanOrEqual(ISSUE_BYTES);
});
