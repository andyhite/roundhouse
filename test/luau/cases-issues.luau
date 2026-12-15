--!strict
-- A project's Issues tab (host.luau's issuesView) on real towerView answers (cases-issues.fixtures.js): alpha's
-- issues nested under their parents, the sorts, the status and closed controls, the keys, the `/` filter, what a poll
-- keeps and drops, a failed read and an empty project.
local fake, FIXTURES = ...
local case, eq, same, yes, has, lacks = fake.case, fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local decode, find = fake.jsonDecode, fake.find

local DIR = "/r/alpha"
local HEAD = "main.frame.page.issues.head"

-- The watcher's answer `fixture`, at its latest input line's `at` (as main-b's cases give it).
local function answer(w: any, watcher: any, fixture: string)
	local text = FIXTURES[fixture]
	local n = #watcher.writes
	local at = if n > 0 then decode(watcher.writes[n]).at else 0
	if at > 0 then
		text = string.sub(text, 1, -2) .. `,"at":{at}}`
	end
	w.say(watcher, text)
	w.flush()
end

-- The host half with alpha listed, a block open on alpha's Issues tab under the Priority sort (the tree; Queue, the
-- default, is the flat pick list its own case covers) and `fixture` answered: (block, watcher). A
-- selected issue's `roundhouse issue <id> --json` is answered with its fixture (issue-<id>, else a bare one), unless
-- `manual`: then the case answers it.
local function scene(w: any, fixture: string, manual: boolean?): (any, any)
	w.respond(function(call)
		if table.find(call.argv, "--dry-run") then
			return { status = 1, stdout = '{"error":"no preview here"}' }
		elseif call.argv[3] == "issue" then
			return if manual then nil else { status = 0, stdout = FIXTURES["issue-" .. call.argv[4]] or `\{"id":"{call.argv[4]}"}` }
		end
		return if table.find(call.argv, "ui") then { status = 0, stdout = '{"url":"http://127.0.0.1:1/kata"}' } else nil
	end)
	w.kv.set("projects", { { path = DIR } })
	w.load("host")
	local b = w.open(5)
	w.flush()
	local watcher = w.children[1]
	answer(w, watcher, fixture)
	b.event({ ev = "action", act = "open", value = DIR })
	b.event({ ev = "select", id = "main.frame.page.nav", item = "issues" })
	b.event({ ev = "select", id = HEAD .. ".sort", item = "priority" })
	return b, watcher
end

-- A cell's or span list's text, no-break spaces read as spaces.
local function spans(v: any): string
	if type(v) == "string" then
		return (string.gsub(v, "\u{A0}", " "))
	elseif type(v) ~= "table" then
		return ""
	elseif v.t then
		return spans(v.t)
	elseif v.text then
		return spans(v.text)
	elseif v.badge then
		return v.badge.text
	end
	local out = {}
	for _, s in v do
		table.insert(out, spans(s))
	end
	return table.concat(out)
end

-- The Issues tree's rows as drawn, in order: { id, depth, parent (the id of the issue whose node holds its node, nil at
-- the top), title, note, status (the badge's text), muted (its title's style says so), row (the row node), chev (its
-- chevron button), cell (its parts by key) }. Every issue's node is a col keyed by its id holding its row and, while it
-- has children shown, a `kids` col of their nodes.
local function rows(b: any): { any }
	local list = find(b.view().main, "scroll", "list")
	yes(list, "the Issues list")
	local tree = list.c[1]
	eq(tree.p.key, "tree", "the Issues tree")
	local out = {}
	local function walk(nodes: { any }, depth: number, parent: string?)
		for _, n in nodes do
			if n.p.key == "empty" then
				continue
			end
			eq(n.k, "col", "an issue's node")
			local row = n.c[1]
			eq(row.p.key, "row", "its row first")
			local cell: any = {}
			for _, c in row.c do
				cell[c.p.key] = c
			end
			local badge = cell.status.c and cell.status.c[1]
			table.insert(out, { id = n.p.key, depth = depth, parent = parent,
				title = spans(cell.title.p.spans), note = if cell.note then spans(cell.note.p.spans) else "", status = if badge then badge.p.text else "",
				idCell = cell.id, muted = string.find(cell.title.p.spans[1].s or "", "muted", 1, true) ~= nil, row = row, chev = cell.chev, cell = cell })
			if n.c[2] then
				eq(n.c[2].p.key, "kids", "its children's col second")
				walk(n.c[2].c, depth + 1, n.p.key)
			end
		end
	end
	walk(tree.c, 0, nil)
	return out
end

-- The issue ids of the rows drawn, in order.
local function ids(b: any): { string }
	local out = {}
	for _, r in rows(b) do
		table.insert(out, (string.match(r.id, "(%S+)$")))
	end
	return out
end

local function row(b: any, issue: string): any
	for _, r in rows(b) do
		if r.id == `issue {DIR} {issue}` then
			return r
		end
	end
	return nil
end

-- The empty line under the head row, nil while issues show.
local function emptyLine(b: any): string?
	local e = find(find(b.view().main, "col", "tree"), "text", "empty")
	return if e then spans(e.p.spans) else nil
end

-- A click on issue's row (its click action, as Tern sends it).
local function select(b: any, issue: string)
	local r = row(b, issue)
	yes(r, `{issue}'s row`)
	b.click(r.row.p.actions.click)
end

-- Every string the view holds.
local function anySpan(b: any, needle: string): boolean
	return string.find(b.text(), needle, 1, true) ~= nil
end

case("issues: the tab replaces Queue, counts the open issues and nests each child's node inside its parent's, with no indent, guide or chevron characters and no table", function(w)
	local b = scene(w, "issues-tree")
	local tabs = {}
	for _, it in find(b.view().main, "tabs", "nav").p.items do
		table.insert(tabs, spans(it.label))
	end
	same(tabs, { "Sessions 0", "Needs you 0", "Issues 8", "Board 8", "Feed 0" }, "the project's tabs: Issues, no Queue")
	same(ids(b), { "top", "blk", "par", "kid1", "gk", "epic", "rev", "low" }, "the Priority sort: the closed child hidden")
	b.event({ ev = "select", id = HEAD .. ".closed", item = "recent" })
	local par, kid1, kid2, gk = row(b, "par"), row(b, "kid1"), row(b, "kid2"), row(b, "gk")
	same({ par.parent, kid1.parent, kid2.parent, gk.parent }, { nil, par.id, par.id, kid1.id }, "both children inside the parent's node, the grandchild inside the first child's")
	same({ par.depth, kid1.depth, kid2.depth, gk.depth }, { 0, 1, 1, 2 }, "nested one level each")
	same({ par.title, kid1.title, gk.title }, { "Parent work", "Child one", "Grandchild" }, "the titles alone")
	for _, c in { "│", "▾", "▸", "\u{A0}" } do
		yes(not anySpan(b, c), `no span of the view holds {c}`)
	end
	eq(#fake.allWithIds(b.view().main, "main", "table", {}), 0, "no table")
	same({ par.chev.p.icon, par.chev.p.role, par.chev.p.actions.click }, { "chev-r", "roundhouse.chev-open", `fold={par.id}` }, "a parent's chevron: an icon button, turned open")
	same({ row(b, "blk").chev.p.role, row(b, "blk").chev.p.disabled }, { "roundhouse.chev-none", true }, "a leaf beside a parent keeps the chevron's place, hidden and inert")
	eq(gk.chev, nil, "a leaf with no parent among its siblings has no chevron's place: it starts at its level's edge")
	local blk, top = row(b, "blk"), row(b, "top")
	same({ blk.status, find(blk.row, "badge", "badge").p.title, top.status }, { "blocked", "blocked by top", "ready" }, "the blocked issue's badge says blocked, its blocker in the tooltip")
	lacks(b.text("main"), "waits on you", "no waits-on-you marker: Needs you lists those")
	same({ spans(top.cell.prio.p.spans), top.cell.prio.p.spans[1].s, spans(row(b, "epic").cell.prio.p.spans), row(b, "epic").cell.prio.p.spans[1].s }, { "P0", "strong error", "P3", "muted" }, "the priority column, colored by urgency")
	yes(string.match(spans(top.cell.age.p.spans), "^%d+[mhd] ago$"), "the age column: how long ago it was updated, in one unit")
	local function keys(r: any): { string }
		local out = {}
		for _, c in r.row.c do
			table.insert(out, c.p.key)
		end
		return out
	end
	same(keys(gk), { "id", "title", "owner", "age", "prio", "status" }, "a row's parts in order: the id chip, the title, then the owner, age, priority and status columns")
	same(keys(blk), { "chev", "id", "title", "owner", "age", "prio", "status" }, "a leaf beside a parent: its chevron's place, then the id chip")
	same({ par.title, par.row.c[3].p.title, par.row.c[3].p.truncate }, { "Parent work", "Parent work", "end" }, "the title cut at its end, the whole title its tooltip")
	lacks(b.text("main"), "1/2", "no children count on the row")
end)

case("issues: a click on a parent's chevron hides its descendants and leaves the selection; they stay hidden after the next answer; ← and → on the selected parent do the same", function(w)
	local b, watcher = scene(w, "issues-tree")
	select(b, "top")
	b.click(row(b, "par").chev.p.actions.click)
	same(ids(b), { "top", "blk", "par", "epic", "rev", "low" }, "par's child and grandchild hidden")
	eq(b.state.sel, `issue {DIR} top`, "the selection left where it was")
	same({ row(b, "par").chev.p.role, row(b, "par").chev.p.title }, { "roundhouse.chev", "Open" }, "the chevron turned back")
	w.advance(10000) -- the backstop asks again
	answer(w, watcher, "issues-tree")
	same(ids(b), { "top", "blk", "par", "epic", "rev", "low" }, "still hidden after the next answer")
	b.click(row(b, "par").chev.p.actions.click)
	same(ids(b), { "top", "blk", "par", "kid1", "gk", "epic", "rev", "low" }, "a second click opens it")
	eq(b.state.sel, `issue {DIR} top`, "the selection still where it was")
	select(b, "par")
	eq(b.key("left"), true, "← taken on a parent")
	same(ids(b), { "top", "blk", "par", "epic", "rev", "low" }, "← hides them")
	eq(row(b, "par").chev.p.role, "roundhouse.chev", "the closed chevron")
	w.advance(10000)
	answer(w, watcher, "issues-tree")
	same(ids(b), { "top", "blk", "par", "epic", "rev", "low" }, "still hidden after the next answer")
	eq(b.state.sel, `issue {DIR} par`, "the selection kept")
	b.key("right")
	same(ids(b), { "top", "blk", "par", "kid1", "gk", "epic", "rev", "low" }, "→ opens it again")
	select(b, "top")
	eq(b.key("left"), false, "← on a leaf does nothing")
	b.click(row(b, "epic").row.p.actions.dblclick)
	same(ids(b), { "top", "blk", "par", "kid1", "gk", "epic", "low" }, "a double-click closes a parent")
end)

case("issues: a click on a row selects it and the issue sheet shows; its right-click menu offers Open issue", function(w)
	local b = scene(w, "issues-tree")
	select(b, "rev")
	eq(b.state.sel, `issue {DIR} rev`, "rev selected")
	eq(row(b, "rev").row.p.role, "roundhouse.issue-picked", "drawn selected")
	eq(row(b, "top").row.p.role, "roundhouse.issue", "another row not")
	yes(find(b.view().layer, "overlay", "sheet"), "the issue sheet shows")
	has(fake.text(b.view().layer), "Review me", "rev's sheet")
	local menu = row(b, "low").row.p.actions.menu
	same({ #menu, menu[1].label }, { 1, "Open issue" }, "a row's right-click menu")
	b.click(menu[1].id)
	local runs = w.callsWith("ui")
	same({ #runs, runs[1].argv[6], runs[1].cwd, b.state.sel }, { 1, "low", DIR, `issue {DIR} low` }, "Open issue on low selects it and opens it in kata's web UI")
end)

-- The `reveal` ops sent since `from` frames, as the node ids they name.
local function reveals(w: any, from: number): { string }
	local out = {}
	for i = from + 1, #w.frames do
		for _, op in w.frames[i].ops do
			if op[1] == "reveal" then
				table.insert(out, op[2])
			end
		end
	end
	return out
end
local TREE = "main.frame.page.issues.list.tree."
local function at(issue: string): string
	return `issue {DIR} {issue}`
end

case("issues: a row draws every part at any block width, styles.css dropping them by the list's own width; the tree is that container, marked with its deepest level drawn", function(w)
	local b = scene(w, "issues-tree")
	b.event({ ev = "select", id = HEAD .. ".closed", item = "recent" })
	local function parts(issue: string): { string }
		local out = {}
		for _, c in row(b, issue).row.c do
			table.insert(out, c.p.key)
		end
		return out
	end
	local ALL = { "chev", "id", "title", "note", "owner", "age", "prio", "status" }
	same(parts("kid2"), ALL, "an ordinary block: every part")
	same({ row(b, "kid2").row.c[5].p.role, row(b, "kid2").row.c[7].p.role }, { "roundhouse.owner roundhouse.lead", "roundhouse.prio" }, "the owner leads the right-hand columns")
	eq(find(b.view().main, "col", "tree").p.role, "roundhouse.tree roundhouse.d2", "the tree's container, two levels deep")
	for _, cols in { 80, 60 } do
		b.cx.cols = cols
		same(parts("kid2"), ALL, `{cols} columns: still every part`)
		eq(find(b.view().main, "col", "tree").p.role, "roundhouse.tree roundhouse.d2", `{cols} columns: the same marks`)
	end
	local gk = row(b, "gk")
	same({ gk.title, gk.status, gk.idCell ~= nil }, { "Grandchild", "blocked", true }, "a leaf: its badge and its id")
	b.click(row(b, "par").chev.p.actions.click)
	eq(find(b.view().main, "col", "tree").p.role, "roundhouse.tree roundhouse.d1", "the grandchild's line folded: one level less")
end)

case("issues: a block wide enough for the sheet beside the list marks the tree and its head row sheeted, so both stop short of it; a narrow block, whose sheet takes the page's place, doesn't", function(w)
	local b = scene(w, "issues-tree")
	eq(find(b.view().main, "col", "tree").p.role, "roundhouse.tree roundhouse.d2", "no sheet: no padding")
	local function issuesHead(): any
		return find(find(b.view().main, "col", "issues"), "row", "head")
	end
	eq(issuesHead().p.role, nil, "no sheet: the head row unmarked")
	select(b, "top")
	b.view()
	eq(find(b.view().main, "col", "tree").p.role, "roundhouse.tree roundhouse.d2 roundhouse.sheeted", "the sheet docked: the tree padded")
	eq(issuesHead().p.role, "roundhouse.sheeted", "and its head row")
	same(row(b, "top").idCell ~= nil, true, "the id still drawn")
	b.cx.cols = 100
	eq(find(b.view().main, "col", "tree"), nil, "a narrow block: the sheet in the list's place")
	b.cx.cols = 260
	eq(find(b.view().main, "col", "tree").p.role, "roundhouse.tree roundhouse.d2 roundhouse.sheeted", "wide again: docked beside the list")
end)

case("issues: ↓ onto a row sends one reveal for that row; a click on a row sends none; a poll that leaves the selection where it was sends none, one that moves it sends one", function(w)
	local b, watcher = scene(w, "issues-tree")
	local from = #w.frames
	select(b, "top")
	b.view()
	same(reveals(w, from), {}, "a click on a row: no reveal")
	b.key("down")
	b.view()
	same(reveals(w, from), { TREE .. at("blk") .. ".row" }, "↓ onto Blocked work: one reveal for its row")
	b.key("down")
	b.key("down")
	b.view()
	same(reveals(w, from), { TREE .. at("blk") .. ".row", TREE .. at("par") .. ".kids." .. at("kid1") .. ".row" }, "↓↓ onto Child one (drawn once): its row under its parent's kids")
	from = #w.frames
	w.advance(10000)
	answer(w, watcher, "issues-tree-touched")
	b.view()
	same(reveals(w, from), {}, "a poll that leaves it where it was")
	select(b, "kid1")
	b.view()
	same(reveals(w, from), {}, "a click on a row in view")
	w.advance(10000)
	answer(w, watcher, "issues-tree-notop")
	b.view()
	same(reveals(w, from), { TREE .. at("par") .. ".kids." .. at("kid1") .. ".row" }, "a poll that moves it: one reveal, nested under its parent")
	from = #w.frames
	b.click(row(b, "kid1").chev.p.actions.click)
	b.view()
	same(reveals(w, from), {}, "folding the selected parent with the selection in place sends none")
end)

case("issues: Queue, the default sort, lists only the loop's picks, flat, in next --queue's order: no ancestors, no chevrons, no numbers; with none it says so", function(w)
	local b = scene(w, "issues-tree")
	b.event({ ev = "select", id = HEAD .. ".sort", item = "queue" })
	local picks = decode(FIXTURES["issues-picks"])
	yes(#picks > 1, "the fixture has picks to order")
	same(ids(b), picks, "the picks, in next --queue's order, nothing else")
	for _, r in rows(b) do
		same({ r.depth, r.parent, r.chev, r.muted }, { 0, nil, nil, false }, `{r.id}: top level, no chevron, not muted`)
	end
	local keys = {}
	for _, c in row(b, "rev").row.c do
		table.insert(keys, c.p.key)
	end
	same(keys, { "id", "title", "owner", "age", "prio", "status" }, "a child pick (Review me, under Epic) alone: its id, title and columns")
	select(b, "rev")
	eq(b.key("left"), false, "← folds nothing in the flat list")
	b.event({ ev = "change", id = HEAD .. ".status", value = "blocked" })
	eq(emptyLine(b), "No blocked issues", "a status no pick has")
	b.event({ ev = "change", id = HEAD .. ".status", value = "all" })
	b.event({ ev = "select", id = HEAD .. ".sort", item = "priority" })
	local top = {}
	for _, r in rows(b) do
		if r.depth == 0 then
			table.insert(top, (string.match(r.id, "(%S+)$")))
		end
	end
	same(top, { "top", "blk", "par", "epic", "low" }, "Priority: the tree again, the top-level rows by priority")
end)

case("issues: Queue with nothing the loop would pick says Nothing queued to pick up", function(w)
	local b = scene(w, "issues-nopicks")
	b.event({ ev = "select", id = HEAD .. ".sort", item = "queue" })
	eq(emptyLine(b), "Nothing queued to pick up", "the empty line")
end)

case("issues: the status control on one status shows a matching grandchild with its parent and grandparent as muted context rows", function(w)
	local b = scene(w, "issues-tree")
	b.event({ ev = "change", id = HEAD .. ".status", value = "blocked" })
	same(ids(b), { "par", "kid1", "gk" }, "the blocked grandchild and its ancestors")
	same({ row(b, "par").muted, row(b, "kid1").muted, row(b, "gk").muted }, { true, true, false }, "the ancestors muted for context")
	same({ row(b, "kid1").parent, row(b, "gk").parent }, { `issue {DIR} par`, `issue {DIR} kid1` }, "still nested")
	b.event({ ev = "change", id = HEAD .. ".status", value = "review" })
	same(ids(b), { "epic", "rev" }, "the review issue and its parent")
	b.event({ ev = "change", id = HEAD .. ".status", value = "approved" })
	same(ids(b), {}, "no approved issues")
	eq(emptyLine(b), "No approved issues", "the empty line")
end)

case("issues: Last 3 days shows a closed issue muted with its close reason; Hide removes it", function(w)
	local b = scene(w, "issues-tree")
	eq(row(b, "kid2"), nil, "hidden by default")
	b.event({ ev = "select", id = HEAD .. ".closed", item = "recent" })
	local kid2 = row(b, "kid2")
	yes(kid2, "the closed child under Last 3 days")
	same({ kid2.muted, kid2.status, kid2.note }, { true, "closed", "closed: done" }, "muted, its badge closed, its close reason")
	same(ids(b), { "top", "blk", "par", "kid1", "gk", "kid2", "epic", "rev", "low" }, "under its parent, after its open sibling")
	b.event({ ev = "select", id = HEAD .. ".closed", item = "hide" })
	eq(row(b, "kid2"), nil, "Hide removes it")
end)

case("issues: a parent closed long ago shows above its open child muted with its close reason under Hide, uncounted, and goes when nothing under it shows", function(w)
	local b = scene(w, "issues-context")
	local tabs = {}
	for _, it in find(b.view().main, "tabs", "nav").p.items do
		table.insert(tabs, spans(it.label))
	end
	same({ tabs[3], tabs[4] }, { "Issues 9", "Board 9" }, "the open issues counted, the context parent not, and no card of it")
	local shown = ids(b)
	local at = table.find(shown, "old")
	yes(at, "the context parent drawn under Hide")
	eq(shown[(at :: number) + 1], "orph", "its open child right under it")
	local old, orph = row(b, "old"), row(b, "orph")
	same({ old.muted, old.status, old.note }, { true, "closed", "closed: done" }, "muted, its badge closed, its close reason")
	same({ old.depth, orph.depth, orph.parent }, { 0, 1, old.id }, "the child one level under it, in its node")
	b.event({ ev = "select", id = HEAD .. ".closed", item = "recent" })
	yes(row(b, "old"), "shown under Last 3 days too")
	b.event({ ev = "change", id = HEAD .. ".status", value = "review" })
	same(ids(b), { "epic", "rev" }, "a status nothing under it has: the context parent goes too")
end)

case("issues: ↑/↓ move the selection through the rows shown; the next answer without the selected issue deselects it", function(w)
	local b, watcher = scene(w, "issues-tree")
	b.key("down")
	eq(b.state.sel, `issue {DIR} top`, "↓ selects the first")
	b.key("down")
	b.key("down")
	eq(b.state.sel, `issue {DIR} par`, "↓↓ the third")
	b.key("up")
	eq(b.state.sel, `issue {DIR} blk`, "↑ the one before")
	eq(row(b, "blk").row.p.role, "roundhouse.issue-picked", "drawn selected")
	select(b, "low")
	w.advance(10000)
	answer(w, watcher, "issues-tree-nolow")
	eq(b.state.sel, nil, "Low task gone: deselected")
	lacks(b.text("main"), "Low task", "its row gone")
end)

case("issues: / opens the filter, matching title or id; i opens the issue in kata's web UI", function(w)
	local b = scene(w, "issues-tree")
	eq(b.key("slash", "/"), true, "/ opens the filter")
	for _, c in { "g", "r", "a", "n", "d" } do
		b.key(c, c)
	end
	same(ids(b), { "par", "kid1", "gk" }, "Grandchild with its ancestors")
	b.key("escape")
	same(ids(b), { "top", "blk", "par", "kid1", "gk", "epic", "rev", "low" }, "Esc clears it")
	select(b, "rev")
	b.key("i", "i")
	local runs = w.callsWith("ui")
	same({ #runs, runs[1].argv[6], runs[1].cwd }, { 1, "rev", DIR }, "i runs kata ui rev in alpha")
	lacks(fake.text(b.view().dock), "close / open", "a leaf's key hints")
	select(b, "par")
	has(fake.text(b.view().dock), "close / open", "a parent's key hints: ←→")
end)

case("issues: an empty project says No open issues", function(w)
	local b = scene(w, "issues-empty")
	eq(emptyLine(b), "No open issues", "the empty line")
end)

case("issues: a failed read shows its error with Retry, which asks the watcher again", function(w)
	local b, watcher = scene(w, "issues-error")
	local card = find(b.view().main, "card", "error")
	yes(card, "the error card")
	has(fake.text(card), "kata: can't reach the kata daemon", "its error")
	local before = #watcher.writes
	b.event({ ev = "action", act = "issues-retry" })
	w.flush()
	eq(#watcher.writes, before + 1, "Retry asks the watcher again")
end)

-- The `roundhouse issue` reads run so far, in order.
local function reads(w: any): { any }
	local out = {}
	for _, c in w.calls do
		if c.argv[3] == "issue" and c.argv[5] == "--json" then
			table.insert(out, c)
		end
	end
	return out
end

-- The issue sheet's relations table rows as drawn: "<kind> <title> <id> <status>" each.
local function relations(b: any): { string }
	local t = find(b.view().layer, "table", "rel")
	local out = {}
	for _, r in (if t then t.p.rows else {}) do
		table.insert(out, `{spans(r.cells[1])} {spans(r.cells[2])} {spans(r.cells[3])} {spans(r.cells[4])}`)
	end
	return out
end

case("issue sheet: selecting an issue runs roundhouse issue <id> --json in its project and draws its title, facts, relations, body and comments", function(w)
	local b = scene(w, "issues-tree", true)
	select(b, "kid1")
	local layer = b.view().layer
	local runs = reads(w)
	same({ #runs, runs[1].argv[3], runs[1].argv[4], runs[1].argv[5], runs[1].cwd }, { 1, "issue", "kid1", "--json", DIR }, "one read, in alpha")
	yes(find(layer, "overlay", "sheet"), "the sheet docked in the layer")
	yes(find(layer, "skeleton", "loading"), "a skeleton while it loads")
	has(fake.text(layer), "Child one", "the title already, from the list")
	w.reply(runs[1], { status = 0, stdout = FIXTURES["issue-kid1"] })
	w.flush()
	layer = b.view().layer
	eq(find(layer, "skeleton", "loading"), nil, "no skeleton once read")
	local facts = fake.text(find(layer, "kv", "facts"))
	for _, t in { "Status", "ready", "Attention", "needs-human · which lexer?", "Owner", "generator", "Priority", "P1" } do
		has(facts, t, "the facts")
	end
	local chips = {}
	for _, c in find(layer, "row", "labels").c do
		if c.p.key ~= "head" then
			table.insert(chips, c.p.key)
		end
	end
	same(chips, { "chip bug", "chip enhancement", "chip acceptance", "add" }, "the labels as chips, then Add label")
	same(relations(b), { "Parent Parent work par ", "Child Grandchild gk blocked", "Blocked by Top task top open" }, "parent, child and blocker as rows")
	has(find(layer, "md", "body").p.text, "Split it.", "the body as markdown")
	local text = fake.text(layer)
	local first, second = string.find(text, "Plan: split the lexer.", 1, true), string.find(text, "Sent back: **tests** missing.", 1, true)
	yes(first and second and first < second, "the comments, oldest first")
	has(text, "generator", "a comment's author")
	local foot = {}
	for _, n in find(layer, "row", "foot").c do
		table.insert(foot, n.p.text)
	end
	same(foot, { "Open issue" }, "the footer: no session, no evidence")
	b.key("escape")
	eq(b.state.sel, nil, "Esc closes it")
	eq(b.view().layer, nil, "no sheet")
end)

case("issue sheet: a body holding a shell code block is drawn with no Run control, its comments too", function(w)
	local b = scene(w, "issues-tree")
	select(b, "kid1")
	b.view()
	w.flush()
	local layer = b.view().layer
	local body = find(layer, "md", "body")
	has(body.p.text, "```sh\nrm -rf build\n```", "the shell code block")
	eq(body.p.run, false, "its Run turned off")
	for _, c in fake.allWithIds(layer, "layer", "md", {}) do
		eq(c.node.p.run, false, `{c.id}: no Run`)
	end
end)

case("issue sheet: clicking a child row selects that child in the list, opening its closed ancestor, and reads its detail", function(w)
	local b = scene(w, "issues-tree")
	select(b, "kid1")
	b.click(row(b, "par").chev.p.actions.click) -- par closed: kid1 and gk hidden, kid1 still selected
	b.view()
	w.flush()
	b.event({ ev = "select", id = "layer.sheet.rel", item = `issue {DIR} gk` })
	eq(b.state.sel, `issue {DIR} gk`, "gk selected")
	same(ids(b), { "top", "blk", "par", "kid1", "gk", "epic", "rev", "low" }, "par opened again: gk in the list")
	b.view()
	local runs = reads(w)
	same({ #runs, runs[2].argv[4] }, { 2, "gk" }, "gk's detail read")
	w.flush()
	has(fake.text(b.view().layer), "Name them.", "gk's detail drawn")
end)

case("issue sheet: a failed read shows its message and Retry, which runs the read again", function(w)
	local b = scene(w, "issues-tree", true)
	select(b, "kid1")
	b.view()
	w.reply(reads(w)[1], { status = 1, stderr = "roundhouse issue: kata show kid1: kata: can't reach the kata daemon\n" })
	w.flush()
	local layer = b.view().layer
	has(fake.text(find(layer, "row", "error")), "can't reach the kata daemon", "the reason")
	eq(find(layer, "skeleton", "loading"), nil, "no skeleton")
	b.press("layer", "retry")
	same({ #reads(w), reads(w)[2].argv[4] }, { 2, "kid1" }, "Retry reads it again")
	w.reply(reads(w)[2], { status = 0, stdout = FIXTURES["issue-kid1"] })
	w.flush()
	eq(find(b.view().layer, "row", "error"), nil, "the detail in its place")
end)

case("issues: each failed read's Retry is the selection's Retry action: listed for the palette and the ? card, r and a palette choice each read once", function(w)
	local b, watcher = scene(w, "issues-error")
	b.view()
	same((w.kv.get("actions") or {})["5"], { "retry" }, "the failed issue read: Retry acts")
	has(fake.text(b.view().dock), "Retry", "the ? card lists it")
	local before = #watcher.writes
	b.key("r", "r")
	w.flush()
	eq(#watcher.writes, before + 1, "r asks the watcher again, once")
	b.event({ ev = "action", act = "palette", value = "retry" })
	w.flush()
	eq(#watcher.writes, before + 2, "the palette's Retry: once more")
end)

case("issue sheet: its Retry is the selection's Retry action too: r and a palette choice each read it once more", function(w)
	local b = scene(w, "issues-tree", true)
	select(b, "kid1")
	b.view()
	same((w.kv.get("actions") or {})["5"], { "open-issue" }, "no Retry while the read hasn't failed")
	w.reply(reads(w)[1], { status = 1, stderr = "kata: can't reach the kata daemon\n" })
	w.flush()
	b.view()
	same((w.kv.get("actions") or {})["5"], { "open-issue", "retry" }, "its failed read: Retry acts")
	b.key("r", "r")
	same({ #reads(w), reads(w)[2].argv[4] }, { 2, "kid1" }, "r reads it again, once")
	w.reply(reads(w)[2], { status = 1, stderr = "kata: can't reach the kata daemon\n" })
	w.flush()
	b.view()
	b.event({ ev = "action", act = "palette", value = "retry" })
	eq(#reads(w), 3, "the palette's Retry: once more")
	w.reply(reads(w)[3], { status = 0, stdout = FIXTURES["issue-kid1"] })
	w.flush()
	b.view()
	same((w.kv.get("actions") or {})["5"], { "open-issue" }, "read: no Retry")
end)

-- The attachments table's rows as drawn: "<name> <size>" each; nil when the sheet has no such section.
local function attachments(b: any): { string }?
	local t = find(b.view().layer, "table", "att")
	if not t then
		return nil
	end
	local out = {}
	for _, r in t.p.rows do
		table.insert(out, `{spans(r.cells[1])} {spans(r.cells[2])}`)
	end
	return out
end

case("issue sheet: attachments draw as a section of their own, each file's name and size in kata's order; an issue with none has no section", function(w)
	local b = scene(w, "issues-tree")
	select(b, "kid1")
	b.view()
	w.flush()
	same(attachments(b), { "shot.png 2.0 KB", "notes.txt 12 B" }, "both files, in kata's order")
	has(fake.text(find(b.view().layer, "rule", "rule-att")), "Attachments", "the section's head")
	select(b, "gk")
	b.view()
	w.flush()
	eq(attachments(b), nil, "no table for an issue with none")
	eq(find(b.view().layer, "rule", "rule-att"), nil, "no section head")
end)

case("issue sheet: selecting an attachment runs one kata docbank attachments get for that issue and id into a temporary path, then the opener on it; a failed get toasts why and opens nothing", function(w)
	local openStatus = 0
	w.respond(function(call)
		return if call.argv[1] == "open" then { status = openStatus, stderr = "no handler" } else nil
	end)
	local b = scene(w, "issues-tree")
	select(b, "kid1")
	b.view()
	w.flush()
	local dir = "/tmp/roundhouse-attachments/kid1/01A"
	b.event({ ev = "select", id = "layer.sheet.att", item = "01A" })
	local gets = w.callsWith("attachments")
	same({ #gets, gets[1].argv, gets[1].cwd }, { 1, { "kata", "docbank", "attachments", "get", "kid1", "01A", "-o", `{dir}/shot.png`, "--force" }, DIR }, "one get, in alpha, into a temporary folder")
	same(w.dirs, { dir }, "its folder made first")
	eq(#w.callsWith("open"), 0, "nothing opened before it arrived")
	b.event({ ev = "select", id = "layer.sheet.att", item = "01A" })
	eq(#w.callsWith("attachments"), 1, "the same file again while it downloads: no second get")
	w.reply(gets[1], { status = 0 })
	w.flush()
	local opens = w.callsWith("open")
	same({ #opens, opens[1].argv }, { 1, { "open", `{dir}/shot.png` } }, "the opener on that path")
	eq(#w.toasts, 0, "no toast")
	-- a failed get: its error toasted, no opener
	b.event({ ev = "select", id = "layer.sheet.att", item = "01B" })
	gets = w.callsWith("attachments")
	same(gets[2].argv[8], "/tmp/roundhouse-attachments/kid1/01B/notes.txt", "the second file's own folder")
	w.reply(gets[2], { status = 4, stderr = "kata: attachment not found\n" })
	w.flush()
	eq(#w.callsWith("open"), 1, "no opener for a failed get")
	same({ #w.toasts, w.toasts[1].level, w.toasts[1].text }, { 1, "error", "Can't open notes.txt" }, "the toast")
	has(w.toasts[1].sub, "attachment not found", "says why")
	-- a failed opener toasts too
	openStatus = 1
	b.event({ ev = "select", id = "layer.sheet.att", item = "01A" })
	w.reply(w.callsWith("attachments")[3], { status = 0 })
	w.flush()
	same({ #w.toasts, w.toasts[2].text }, { 2, "Can't open shot.png" }, "the opener's failure toasted")
end)

case("issue sheet: an answer where the selected issue's updated time changed reads it again; one where it didn't does not", function(w)
	local b, watcher = scene(w, "issues-tree")
	select(b, "kid1")
	b.view()
	w.flush()
	eq(#reads(w), 1, "read once")
	w.advance(10000)
	answer(w, watcher, "issues-tree")
	b.view()
	eq(#reads(w), 1, "the same updated time: not read again")
	w.advance(10000)
	answer(w, watcher, "issues-tree-touched")
	b.view()
	same({ #reads(w), reads(w)[2].argv[4] }, { 2, "kid1" }, "updated since: read again")
	w.flush()
	b.view()
	eq(#reads(w), 2, "once")
end)

case("issue sheet: in a block too narrow for list and sheet, it takes the page's place with Back", function(w)
	local b = scene(w, "issues-tree")
	b.cx.cols = 100
	select(b, "kid1")
	b.view()
	w.flush()
	local v = b.view()
	eq(v.layer, nil, "no docked sheet")
	yes(find(v.main, "col", "issue"), "the sheet in the page")
	eq(find(v.main, "scroll", "list") and find(v.main, "table", "rel") ~= nil, true, "its relations there")
	has(fake.text(v.main), "Split it.", "its body")
	b.press("main", "back")
	eq(b.state.sel, nil, "Back closes it")
	yes(find(b.view().main, "scroll", "list"), "the list again")
end)

-- The sheet's own commands so far: `roundhouse issue <id> <verb> …` ("comment", "label"), in order.
local function writes(w: any, verb: string): { any }
	local out = {}
	for _, c in w.calls do
		if c.argv[3] == "issue" and c.argv[5] == verb then
			table.insert(out, c)
		end
	end
	return out
end

-- A block with `issue`'s sheet open and its detail read (`answer`, else its fixture): the sheet's own commands are the
-- case's to answer.
local function sheet(w: any, issue: string, answer: string?): any
	local b = scene(w, "issues-tree", true)
	select(b, issue)
	b.view()
	w.reply(reads(w)[1], { status = 0, stdout = answer or FIXTURES["issue-" .. issue] })
	w.flush()
	b.view()
	return b
end

-- The comment editor, as drawn now.
local function commentField(b: any): any
	local field = find(b.view().layer, "editor", "issue-comment")
	yes(field, "the comment field")
	return field
end

-- Types text into the field the keys edit.
local function type_(b: any, text: string)
	for c in string.gmatch(text, ".") do
		b.key(c, c)
	end
end

-- The keys of a chip's parts.
local function chipKeys(b: any, name: string): { string }
	local out = {}
	for _, c in find(b.view().layer, "row", `chip {name}`).c do
		table.insert(out, c.p.key)
	end
	return out
end

-- A click on the remove control of label `name`'s chip.
local function remove(b: any, name: string)
	local chip = find(b.view().layer, "row", `chip {name}`)
	yes(chip and chip.c[2], `{name} has a remove control`)
	yes(not chip.c[2].p.disabled, `{name}'s remove control is enabled`)
	b.click(chip.c[2].p.actions.click)
end

-- Opens Add label, answering the project's label names.
local function addLabel(w: any, b: any)
	b.click("label-open")
	local names = {}
	for _, c in w.calls do
		if c.argv[3] == "issue" and c.argv[4] == "--labels" then
			table.insert(names, c)
		end
	end
	same({ #names, names[1].cwd }, { 1, DIR }, "the project's labels read once, in alpha")
	w.reply(names[1], { status = 0, stdout = '["acceptance","bug","enhancement","found-by-review","source"]' })
	w.flush()
	b.view()
end

case("issue sheet: ⌘↵ on a typed comment runs one comment command with that text in the project's checkout and no author; the next detail shows it and the field is empty", function(w)
	local b = sheet(w, "kid1")
	local field = commentField(b)
	eq(field.p.buttons[1].disabled, "Type a comment first", "Comment is disabled while the field is empty")
	b.event({ ev = "focus", id = b.state.cfield })
	type_(b, "Looks good")
	eq(commentField(b).p.text, "Looks good", "the draft")
	eq(commentField(b).p.buttons[1].disabled, nil, "Comment is enabled with a draft")
	eq(b.key("enter", nil, { meta = true }), true, "⌘↵ taken")
	local runs = writes(w, "comment")
	same({ #runs, runs[1].argv[4], runs[1].argv[6], runs[1].argv[7], runs[1].cwd }, { 1, "kid1", "-m", "Looks good", DIR }, "one comment command, in alpha")
	eq(runs[1].env.KATA_AUTHOR, nil, "no loop role is passed as author")
	eq(runs[1].env.KATA_TEAMMATE, nil, "no teammate either")
	w.reply(runs[1], { status = 0, stdout = "Posted your comment on kid1." })
	w.flush()
	local read = reads(w)[2]
	same({ #reads(w), read.argv[4], read.argv[5] }, { 2, "kid1", "--json" }, "the detail is read again")
	w.reply(read, { status = 0, stdout = FIXTURES["issue-kid1-posted"] })
	w.flush()
	local layer = b.view().layer
	has(fake.text(layer), "Looks good", "the posted comment in the sheet")
	eq(commentField(b).p.text, "", "the field is empty")
	eq(find(layer, "text", "comment-error"), nil, "no error")
end)

case("issue sheet: a failed post keeps the draft and shows the command's error; pressing Comment twice quickly runs one command", function(w)
	local b = sheet(w, "kid1")
	b.event({ ev = "focus", id = b.state.cfield })
	type_(b, "oops")
	b.click("comment-post")
	eq(commentField(b).p.buttons[1].disabled, "Posting…", "Comment is disabled while the post is in flight")
	b.click("comment-post")
	b.key("enter", nil, { meta = true })
	local runs = writes(w, "comment")
	same({ #runs, runs[1].argv[7] }, { 1, "oops" }, "one command for all three presses")
	w.reply(runs[1], { status = 1, stderr = "roundhouse issue: kata comment kid1: kata: can't reach the kata daemon\n" })
	w.flush()
	eq(commentField(b).p.text, "oops", "the draft is kept")
	eq(commentField(b).p.buttons[1].disabled, nil, "Comment works again")
	has(fake.text(find(b.view().layer, "text", "comment-error")), "can't reach the kata daemon", "the error under the field")
	eq(#reads(w), 1, "no read again after a failure")
end)

case("issue sheet: a resize across the rail's width moves the sheet between the layer and the page with the selection, the comment draft and its focus kept", function(w)
	local b = sheet(w, "kid1")
	b.event({ ev = "focus", id = b.state.cfield })
	type_(b, "half a thought")
	local layerField = b.state.cfield
	has(layerField, "layer.", "docked: the field is in the layer")
	local from = #w.frames
	local function focuses(): { string }
		local out = {}
		for i = from + 1, #w.frames do
			for _, op in w.frames[i].ops do
				if op[1] == "focus" then
					table.insert(out, op[2])
				end
			end
		end
		return out
	end
	b.cx.cols = 100
	local view = b.view()
	local field = find(view.main, "editor", "issue-comment")
	yes(field, "narrow: the field in the page's place")
	same({ b.state.sel, field.p.text, b.state.typing and b.state.typing.kind }, { at("kid1"), "half a thought", "comment" }, "the selection, the draft and the typing kept")
	same(focuses(), { b.state.cfield }, "the moved field takes the focus")
	has(b.state.cfield, "main.", "its new place")
	type_(b, "!")
	b.cx.cols = 200
	same({ commentField(b).p.text, b.state.cfield }, { "half a thought!", layerField }, "wide again: the draft, typed on, back in the layer")
	same(focuses(), { "main.frame.page.issue.pane.list.issue-comment", layerField }, "focus followed it back")
end)

case("issue sheet: removing a chip runs one label removal, adding one runs one label add; neither changes the chips until kata's answer", function(w)
	local b = sheet(w, "kid1")
	same(chipKeys(b, "bug"), { "name", "rm" }, "bug has a remove control")
	remove(b, "bug")
	same(chipKeys(b, "bug"), { "name", "rm" }, "the chip stays until kata answers")
	local rm = writes(w, "label")
	same({ #rm, rm[1].argv[4], rm[1].argv[6], rm[1].argv[7], rm[1].cwd }, { 1, "kid1", "rm", "bug", DIR }, "one removal, in alpha")
	eq(rm[1].env.KATA_AUTHOR, nil, "no loop role is passed as author")
	same(find(b.view().layer, "row", "chip enhancement").c[2].p.disabled, true, "another change waits while one runs")
	w.reply(rm[1], { status = 0, stdout = "Removed label bug from kid1." })
	w.flush()
	w.reply(reads(w)[2], { status = 0, stdout = FIXTURES["issue-kid1"] })
	w.flush()
	addLabel(w, b)
	type_(b, "enhancement")
	eq(b.key("enter"), true, "↵ in the field")
	local add = writes(w, "label")
	same({ #add, add[2].argv[4], add[2].argv[6], add[2].argv[7], add[2].cwd }, { 2, "kid1", "add", "enhancement", DIR }, "one label add, in alpha")
	w.reply(add[2], { status = 0, stdout = "Added label enhancement to kid1." })
	w.flush()
	w.reply(reads(w)[3], { status = 0, stdout = FIXTURES["issue-kid1"] })
	w.flush()
	eq(find(b.view().layer, "input", "issue-label"), nil, "the field closes once added")
end)

case("issue sheet: Add label offers the project's labels as you type, ↓ picks one and ↵ adds it; acceptance and source have no remove control and are refused with no command", function(w)
	local b = sheet(w, "kid1")
	same(chipKeys(b, "acceptance"), { "name" }, "acceptance has no remove control")
	addLabel(w, b)
	local function offered(): { string }
		local out = {}
		local row = find(b.view().layer, "row", "offered")
		for _, c in (if row then row.c else {}) do
			table.insert(out, c.p.text)
		end
		return out
	end
	same(offered(), { "found-by-review" }, "the labels not on the issue and not locked")
	type_(b, "so")
	same(offered(), {}, "source is never offered")
	type_(b, "urce")
	b.key("enter")
	eq(#writes(w, "label"), 0, "no command for source")
	has(fake.text(find(b.view().layer, "text", "label-error")), "source marks a tracker ticket's mirror: the sync sets it", "source refused with its reason")
	for _ = 1, 6 do
		b.key("backspace")
	end
	type_(b, "acceptance")
	b.key("enter")
	eq(#writes(w, "label"), 0, "no command for acceptance")
	has(fake.text(find(b.view().layer, "text", "label-error")), "acceptance marks an acceptance criterion of its parent: planning sets it", "acceptance refused with its reason too")
	for _ = 1, 10 do
		b.key("backspace")
	end
	type_(b, "fo")
	same(offered(), { "found-by-review" }, "offered as you type")
	eq(b.key("down"), true, "↓ highlights it")
	b.key("enter")
	local add = writes(w, "label")
	same({ #add, add[1].argv[6], add[1].argv[7] }, { 1, "add", "found-by-review" }, "↵ adds the one picked")
	w.reply(add[1], { status = 0, stdout = "Added label found-by-review to kid1." })
	w.flush()
	w.reply(reads(w)[2], { status = 0, stdout = FIXTURES["issue-kid1"] })
	w.flush()
end)

case("issue sheet: a failed label change shows the error and leaves the chips as kata has them", function(w)
	local b = sheet(w, "kid1")
	remove(b, "enhancement")
	local rm = writes(w, "label")
	w.reply(rm[1], { status = 1, stderr = "roundhouse issue: kata label rm kid1 enhancement: kata: can't reach the kata daemon\n" })
	w.flush()
	has(fake.text(find(b.view().layer, "text", "label-error")), "can't reach the kata daemon", "the error under the chips")
	w.reply(reads(w)[2], { status = 0, stdout = FIXTURES["issue-kid1"] })
	w.flush()
	same(chipKeys(b, "enhancement"), { "name", "rm" }, "the chip is still there: kata still has it")
	has(fake.text(find(b.view().layer, "text", "label-error")), "can't reach the kata daemon", "the error stays")
	remove(b, "enhancement") -- tried again: a second command, since the first ended
	eq(#writes(w, "label"), 2, "a change after a failure runs")
	w.reply(writes(w, "label")[2], { status = 0, stdout = "Removed label enhancement from kid1." })
	w.flush()
	w.reply(reads(w)[3], { status = 0, stdout = FIXTURES["issue-kid1"] })
	w.flush()
end)

case("issue sheet: on a closed issue the comment field and the label controls are disabled, their tooltip saying it is closed", function(w)
	local b = scene(w, "issues-tree", true)
	b.event({ ev = "select", id = HEAD .. ".closed", item = "recent" })
	select(b, "kid2")
	b.view()
	w.reply(reads(w)[1], { status = 0, stdout = FIXTURES["issue-kid2"] })
	w.flush()
	local layer = b.view().layer
	local field = commentField(b)
	same({ field.p.disabled, field.p.title, field.p.buttons[1].disabled }, { "This issue is closed", "This issue is closed", "This issue is closed" }, "the field and Comment")
	local rm = find(layer, "row", "chip bug").c[2]
	same({ rm.p.disabled, rm.p.title }, { "This issue is closed", "This issue is closed" }, "a chip's remove control")
	same(chipKeys(b, "source"), { "name" }, "a locked chip has none anyway")
	local add = find(layer, "button", "add")
	same({ add.p.disabled, add.p.title }, { "This issue is closed", "This issue is closed" }, "Add label")
	b.click("label-open")
	b.click("label-rm=bug")
	b.click("comment-post")
	b.event({ ev = "focus", id = b.state.cfield })
	type_(b, "late")
	same({ #writes(w, "label"), #writes(w, "comment"), b.state.drafts[`comment issue {DIR} kid2`] }, { 0, 0, nil }, "nothing runs and nothing is typed")
end)

case("issue sheet: comments and labels work on an issue a session is reviewing", function(w)
	local b = sheet(w, "rev", '{"id":"rev","title":"Review me","status":"review","labels":["bug"],"comments":[]}')
	b.event({ ev = "focus", id = b.state.cfield })
	type_(b, "fine")
	b.key("enter", nil, { meta = true })
	local c = writes(w, "comment")
	same({ #c, c[1].argv[4], c[1].argv[7] }, { 1, "rev", "fine" }, "a comment on it")
	w.reply(c[1], { status = 0 })
	w.flush()
	w.reply(reads(w)[2], { status = 0, stdout = '{"id":"rev","labels":["bug"],"comments":[]}' })
	w.flush()
	remove(b, "bug")
	local l = writes(w, "label")
	same({ #l, l[1].argv[4], l[1].argv[6], l[1].argv[7] }, { 1, "rev", "rm", "bug" }, "a label change on it")
	w.reply(l[1], { status = 0 })
	w.flush()
	w.reply(reads(w)[3], { status = 0, stdout = '{"id":"rev","labels":[],"comments":[]}' })
	w.flush()
end)
