// The Project block's Graph (tern/ui/project/graph.luau draws it): a project's dependencies, one level per parent, as
// issueView carries it (`graph`). Pure and deterministic: the same issues and links always give the same places, and a
// change of status, activity or priority never moves a card (positions come from membership, links and creation order).
//
// graphOf(rows, list): rows are issueView's (up: the parent's place, 1 the first; acceptance), list issueTree's in the same
// order (project, id, created, prereqs: every blocked_by link as { ref, id, closed }). -> { levels, links }: links every
// [blocker, dependent] link between two listed issues (places), open or closed, containment too; one level for the
// top (at 0) and one for each row with children that are work (at: its place), each { at, w, h, cards, edges }:
// - cards: the level's immediate children that are work (no acceptance criteria), then its External cards: the outside
//   endpoint of a link that crosses the level's edge, the concrete issue itself (key: its place; an issue the read didn't
//   list: { ref, closed: false }, only while it is open, since an old closed prerequisite is satisfied and not listed).
//   Each card { at | ref, x, y, ext? }: x the column (a half when its row is centered on an odd count), y the row,
//   in reading order (y, then x). w columns by h rows hold them all.
// - edges: prerequisite -> dependent between two cards, { from, to (a card's at or ref), direct (some pair joins the two
//   cards themselves: solid), indirect (some pair joins them through a child: dashed), pairs ([blocker, dependent] each,
//   the concrete links, at or ref) }. A pair projects each endpoint onto the level's card holding it (itself or its
//   ancestor); one inside two cards' common branch (both on one card) isn't drawn, and neither is containment (a
//   parent and its own descendant: the tree, not a dependency), so no parent gate is ever made up.
// Layout: the cards with an edge in layers (longest path, then a card with no prerequisite moved down to just above its
// nearest dependent; a cycle, real or one the
// projection makes, is broken at the edge that closes it in creation order, drawn all the same), each layer ordered by
// its neighbours' places (barycenter, a few sweeps, ties kept), then the cards with no edge packed into the rows'
// spare columns and rows of their own below: one canvas, no rail. Rows are centered in w.

const ROW_MIN = 3; // the narrowest grid of unconnected cards, as the approved study lays out a level's handful

const refOf = (i) => `${i.project ?? ""}#${i.id}`;
const cmpKey = (a, b) => (typeof a === typeof b ? (a < b ? -1 : a > b ? 1 : 0) : typeof a === "number" ? -1 : 1);

export function graphOf(rows, list) {
	const byRef = new Map(list.map((i, n) => [refOf(i), n + 1]));
	const up = (k) => rows[k - 1].up ?? 0;
	const isWork = (k) => !rows[k - 1].acceptance;
	// every concrete link once: [blocker (place, or { ref } unlisted and open), dependent (place)]
	const pairs = [];
	list.forEach((i, n) => {
		const seen = new Set();
		for (const p of i.prereqs ?? []) {
			const ref = p.ref ?? `${i.project ?? ""}#${p.id}`;
			if (seen.has(ref)) continue;
			seen.add(ref);
			const at = byRef.get(ref);
			if (at === n + 1) continue;
			if (at) pairs.push([at, n + 1]);
			else if (!p.closed) pairs.push([{ ref }, n + 1]);
		}
	});
	const created = (k) => list[k - 1].created ?? "";
	const stable = (a, b) => created(a).localeCompare(created(b)) || list[a - 1].id.localeCompare(list[b - 1].id) || a - b;
	// either end, a place or an unlisted ref: places by creation, then refs by name (never by the tree's order, which
	// a priority change reshuffles)
	const end = (a, b) => (typeof a === "number" && typeof b === "number" ? stable(a, b) : typeof a === "number" ? -1 : typeof b === "number" ? 1 : cmpKey(a, b));
	pairs.sort((p, q) => stable(p[1], q[1]) || end(p[0].ref ?? p[0], q[0].ref ?? q[0]));
	const ancestors = (k) => {
		const out = new Set();
		for (let a = up(k); a; a = up(a)) out.add(a);
		return out;
	};
	const anc = rows.map((_, n) => ancestors(n + 1));
	const contains = (a, b) => typeof a === "number" && typeof b === "number" && anc[b - 1].has(a);
	// a place's card at level L: itself or the ancestor whose parent is L; null when it isn't under L
	const repAt = (k, L) => {
		for (let x = k; x; x = up(x)) if (up(x) === L) return x;
		return null;
	};
	const kidsOf = new Map();
	rows.forEach((_, n) => {
		const k = n + 1;
		if (!isWork(k)) return;
		const p = up(k);
		if (!kidsOf.has(p)) kidsOf.set(p, []);
		kidsOf.get(p).push(k);
	});
	const levels = [];
	for (const L of [0, ...rows.map((_, n) => n + 1).filter((k) => kidsOf.has(k))]) {
		const members = (kidsOf.get(L) ?? []).toSorted(stable);
		if (!members.length) continue;
		const isMember = new Set(members);
		const ext = new Map(); // key -> card
		const edges = new Map();
		const keyOf = (e) => (typeof e === "number" ? e : e.ref);
		for (const [b, d] of pairs) {
			if (contains(b, d) || contains(d, b)) continue;
			const rb = typeof b === "number" ? repAt(b, L) : null, rd = repAt(d, L);
			if ((rb && !isMember.has(rb)) || (rd && !isMember.has(rd))) continue; // projected onto a criterion: not work
			let from, to, direct;
			if (rb && rd) {
				if (rb === rd) continue;
				[from, to, direct] = [rb, rd, rb === b && rd === d];
			} else if (rb || rd) {
				const out = rb ? d : b; // never L or its ancestor: that pair is containment, left out above
				const k = keyOf(out);
				if (!ext.has(k)) ext.set(k, typeof out === "number" ? { at: out, ext: true } : { ref: out.ref, ext: true });
				[from, to, direct] = rb ? [rb, k, rb === b] : [k, rd, rd === d];
			} else continue;
			const id = `${from}>${to}`;
			if (!edges.has(id)) edges.set(id, { from, to, direct: false, indirect: false, pairs: [] });
			const e = edges.get(id);
			e[direct ? "direct" : "indirect"] = true;
			e.pairs.push([keyOf(b), d]);
		}
		const cards = [...members.map((at) => ({ at })), ...[...ext.values()].sort((a, b) => end(a.at ?? a.ref, b.at ?? b.ref))];
		const level = { at: L, ...layout(cards, [...edges.values()]), edges: [...edges.values()] };
		levels.push(level);
	}
	// every link between two listed issues, containment too: what the Graph's link editing checks a new one against
	return { levels, links: pairs.filter(([b]) => typeof b === "number") };
}

// Places cards (each with at or ref) on a grid: { w, h, cards } with x, y set and cards in reading order.
function layout(cards, edges) {
	const key = (c) => c.at ?? c.ref;
	const idx = new Map(cards.map((c, n) => [key(c), n]));
	const out = cards.map(() => []), inn = cards.map(() => []);
	for (const e of edges) {
		const a = idx.get(e.from), b = idx.get(e.to);
		out[a].push(b);
		inn[b].push(a);
	}
	const linked = cards.map((_, n) => out[n].length + inn[n].length > 0);
	// break cycles: a DFS in card order; an edge back to a card on the stack is left out of the layering
	const state = cards.map(() => 0), back = new Set();
	const dfs = (v) => {
		state[v] = 1;
		for (const w of out[v]) {
			if (state[w] === 1) back.add(`${v}>${w}`);
			else if (state[w] === 0) dfs(w);
		}
		state[v] = 2;
	};
	cards.forEach((_, n) => linked[n] && state[n] === 0 && dfs(n));
	const fwd = (v) => out[v].filter((w) => !back.has(`${v}>${w}`));
	const preds = cards.map(() => []);
	cards.forEach((_, v) => fwd(v).forEach((w) => preds[w].push(v)));
	const layer = cards.map(() => -1);
	const depth = (v) => {
		if (layer[v] < 0) layer[v] = preds[v].length ? Math.max(...preds[v].map(depth)) + 1 : 0;
		return layer[v];
	};
	cards.forEach((_, n) => linked[n] && depth(n));
	// a card with no prerequisite sits just above its nearest dependent, not at the top: its arrow then crosses no row
	cards.forEach((_, v) => {
		const next = fwd(v).map((w) => layer[w]);
		if (linked[v] && !preds[v].length && next.length) layer[v] = Math.min(...next) - 1;
	});
	const rowsOf = [];
	cards.forEach((_, n) => {
		if (linked[n]) (rowsOf[layer[n]] ??= []).push(n);
	});
	// barycenter sweeps: down by prerequisites, up by dependents; a card with none keeps its place
	const pos = new Array(cards.length).fill(0);
	const place = () => rowsOf.forEach((r) => r.forEach((v, i) => (pos[v] = i)));
	place();
	const bary = (v, nbrs) => (nbrs.length ? nbrs.reduce((s, x) => s + pos[x], 0) / nbrs.length : pos[v]);
	for (let pass = 0; pass < 4; pass++) {
		const down = pass % 2 === 0;
		const order = down ? rowsOf.map((_, i) => i).slice(1) : rowsOf.map((_, i) => i).reverse().slice(1);
		for (const l of order) {
			const r = rowsOf[l];
			const keyed = r.map((v) => [v, bary(v, down ? inn[v].filter((x) => layer[x] < l) : out[v].filter((x) => layer[x] > l))]);
			keyed.sort((a, b) => a[1] - b[1] || pos[a[0]] - pos[b[0]]);
			rowsOf[l] = keyed.map((x) => x[0]);
			place();
		}
	}
	const lone = cards.map((_, n) => n).filter((n) => !linked[n]);
	const widest = Math.max(0, ...rowsOf.map((r) => r.length));
	// at least the widest layer; lone cards sit beside it up to ROW_MIN columns (more, about a square, when there are many)
	const w = Math.max(widest, Math.min(widest + lone.length, Math.max(ROW_MIN, Math.ceil(Math.sqrt(lone.length)))), 1);
	const grid = rowsOf.map((r) => [...r]);
	let next = 0;
	for (const r of grid) while (r.length < w && next < lone.length) r.push(lone[next++]);
	while (next < lone.length) grid.push(lone.slice(next, (next += w)));
	const placed = [];
	grid.forEach((r, y) => r.forEach((v, j) => placed.push({ ...cards[v], x: (w - r.length) / 2 + j, y })));
	return { w, h: grid.length, cards: placed };
}
