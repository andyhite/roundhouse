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

-- The host half with alpha listed, a block open on alpha's Issues tab and `fixture` answered: (block, watcher).
local function scene(w: any, fixture: string): (any, any)
	w.respond(function(call)
		if table.find(call.argv, "--dry-run") then
			return { status = 1, stdout = '{"error":"no preview here"}' }
		end
		return if call.argv[1] == "kata" and call.argv[2] == "ui" then { status = 0 } else nil
	end)
	w.kv.set("projects", { { path = DIR } })
	w.load("host")
	local b = w.open(5)
	w.flush()
	local watcher = w.children[1]
	answer(w, watcher, fixture)
	b.event({ ev = "action", act = "open", value = DIR })
	b.event({ ev = "select", id = "main.frame.page.nav", item = "issues" })
	return b, watcher
end

-- A cell's or span list's text, its no-break spaces (the title's indent) read as spaces.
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

-- The Issues table's rows as drawn: { id, n (the # cell), title (the whole title cell: guides, chevron, title and what
-- follows it), status, children, muted (its id cell's style says so), cells }.
local function rows(b: any): { any }
	local list = find(b.view().main, "scroll", "list")
	yes(list, "the Issues list")
	local t = list.c[1]
	eq(t.k, "table", "the Issues table")
	local out = {}
	for _, r in t.p.rows do
		table.insert(out, { id = r.id, n = spans(r.cells[1]), title = spans(r.cells[2]), status = spans(r.cells[4]), children = spans(r.cells[7]),
			muted = string.find(r.cells[3].s or "", "muted", 1, true) ~= nil, cells = r.cells, menu = r.menu })
	end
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

local function select(b: any, issue: string)
	b.event({ ev = "select", id = "main.frame.page.issues.list.0", item = `issue {DIR} {issue}` })
end

case("issues: the tab replaces Queue, counts the open issues and nests children under their parents with guides, chevrons and a parent's closed/total", function(w)
	local b = scene(w, "issues-tree")
	local tabs = {}
	for _, it in find(b.view().main, "tabs", "nav").p.items do
		table.insert(tabs, spans(it.label))
	end
	same(tabs, { "Sessions 0", "Needs you 0", "Issues 8", "Feed 0" }, "the project's tabs: Issues, no Queue")
	same(ids(b), { "top", "epic", "rev", "low", "blk", "par", "kid1", "gk" }, "the Queue sort: the closed child hidden")
	local par, kid1, gk = row(b, "par"), row(b, "kid1"), row(b, "gk")
	same({ par.title, kid1.title, gk.title }, {
		"▾  Parent work  · blocked",
		"│   ▾  Child one  · blocked",
		"│   │      Grandchild  ● waits on you",
	}, "parent, child and grandchild indented by depth, each parent's chevron open")
	eq(par.children, "1/2", "the parent's closed/total children")
	same({ row(b, "blk").status, row(b, "top").status }, { "blocked by top", "ready" }, "the blocked issue's badge names its blocker")
	local marker = nil
	for _, s in row(b, "gk").cells[2].text do
		if spans(s) == "  ● waits on you" then
			marker = s.s
		end
	end
	eq(marker, "warning", "the waiting-on-you marker's tone")
end)

case("issues: ← on a parent hides its descendants, → shows them, and the closed parent stays closed through the next answer", function(w)
	local b, watcher = scene(w, "issues-tree")
	select(b, "par")
	eq(b.key("left"), true, "← taken on a parent")
	same(ids(b), { "top", "epic", "rev", "low", "blk", "par" }, "par's child and grandchild hidden")
	has(row(b, "par").title, "▸  Parent work", "the closed chevron")
	w.advance(10000) -- the backstop asks again
	answer(w, watcher, "issues-tree")
	same(ids(b), { "top", "epic", "rev", "low", "blk", "par" }, "still hidden after the next answer")
	eq(b.state.sel, `issue {DIR} par`, "the selection kept")
	b.key("right")
	same(ids(b), { "top", "epic", "rev", "low", "blk", "par", "kid1", "gk" }, "→ opens it again")
	select(b, "top")
	eq(b.key("left"), false, "← on a leaf does nothing")
	b.event({ ev = "activate", id = "main.frame.page.issues.list.0", item = `issue {DIR} epic` })
	same(ids(b), { "top", "epic", "low", "blk", "par", "kid1", "gk" }, "a double-click closes a parent")
end)

case("issues: the Queue sort numbers the picks as next --queue orders them, mutes the rest with why; Priority reorders the top-level rows", function(w)
	local b = scene(w, "issues-tree")
	local picks = decode(FIXTURES["issues-picks"])
	local numbered = {}
	for _, r in rows(b) do
		if r.n ~= "" then
			numbered[tonumber(r.n) :: number] = string.match(r.id, "(%S+)$")
		end
	end
	same(numbered, picks, "the numbered rows: next --queue's picks in its order")
	local blk = row(b, "blk")
	same({ blk.n, blk.muted }, { "", true }, "a not-ready issue: no number, muted")
	has(blk.title, "Blocked work  · blocked by top", "its reason after its title")
	eq(row(b, "top").muted, false, "a pick isn't muted")
	b.event({ ev = "select", id = HEAD .. ".sort", item = "priority" })
	local top = {}
	for _, r in rows(b) do
		if not string.find(r.title, "│", 1, true) then
			table.insert(top, (string.match(r.id, "(%S+)$")))
		end
	end
	same(top, { "top", "blk", "par", "epic", "low" }, "Priority: the top-level rows by priority")
	same({ row(b, "top").n, row(b, "blk").muted }, { "", false }, "no numbers or not-ready muting outside Queue")
	lacks(row(b, "blk").title, "· blocked by", "why only under Queue")
end)

case("issues: the status control on review shows only review issues and their ancestors, the ancestor muted", function(w)
	local b = scene(w, "issues-tree")
	b.event({ ev = "change", id = HEAD .. ".status", value = "review" })
	same(ids(b), { "epic", "rev" }, "the review issue and its parent")
	same({ row(b, "epic").muted, row(b, "rev").muted }, { true, false }, "the parent shown for context, muted")
	b.event({ ev = "change", id = HEAD .. ".status", value = "approved" })
	same(ids(b), {}, "no approved issues")
	local t = find(b.view().main, "scroll", "list").c[1]
	eq(t.p.empty, "No approved issues", "the empty line")
end)

case("issues: Last 3 days shows a closed issue muted with its close reason; Hide removes it", function(w)
	local b = scene(w, "issues-tree")
	eq(row(b, "kid2"), nil, "hidden by default")
	b.event({ ev = "select", id = HEAD .. ".closed", item = "recent" })
	local kid2 = row(b, "kid2")
	yes(kid2, "the closed child under Last 3 days")
	same({ kid2.muted, kid2.status }, { true, "closed" }, "muted, its badge closed")
	has(kid2.title, "Child two  · closed: done", "its close reason")
	same(ids(b), { "top", "epic", "rev", "low", "blk", "par", "kid1", "gk", "kid2" }, "under its parent, after its open sibling")
	b.event({ ev = "select", id = HEAD .. ".closed", item = "hide" })
	eq(row(b, "kid2"), nil, "Hide removes it")
end)

case("issues: ↑/↓ move the selection through the rows shown; the next answer without the selected issue deselects it", function(w)
	local b, watcher = scene(w, "issues-tree")
	b.key("down")
	eq(b.state.sel, `issue {DIR} top`, "↓ selects the first")
	b.key("down")
	b.key("down")
	eq(b.state.sel, `issue {DIR} rev`, "↓↓ the third")
	b.key("up")
	eq(b.state.sel, `issue {DIR} epic`, "↑ the one before")
	local t = find(b.view().main, "scroll", "list").c[1]
	eq(t.p.selected, `issue {DIR} epic`, "drawn selected")
	select(b, "low")
	w.advance(10000)
	answer(w, watcher, "issues-tree-nolow")
	eq(b.state.sel, nil, "Low task gone: deselected")
	lacks(b.text("main"), "Low task", "its row gone")
end)

case("issues: / opens the filter, matching title or id; i and the right-click menu open the issue in kata's web UI", function(w)
	local b = scene(w, "issues-tree")
	eq(b.key("slash", "/"), true, "/ opens the filter")
	for _, c in { "g", "r", "a", "n", "d" } do
		b.key(c, c)
	end
	same(ids(b), { "par", "kid1", "gk" }, "Grandchild with its ancestors")
	b.key("escape")
	same(ids(b), { "top", "epic", "rev", "low", "blk", "par", "kid1", "gk" }, "Esc clears it")
	select(b, "rev")
	b.key("i", "i")
	local runs = w.callsWith("ui")
	same({ #runs, runs[1].argv[3], runs[1].cwd }, { 1, "rev", DIR }, "i runs kata ui rev in alpha")
	same(row(b, "low").menu, { "open-issue" }, "a row's right-click menu")
	b.event({ ev = "action", id = "main.frame.page.issues.list.0", act = "open-issue", item = `issue {DIR} low` })
	runs = w.callsWith("ui")
	same({ #runs, runs[2].argv[3], b.state.sel }, { 2, "low", `issue {DIR} low` }, "Open issue on low selects it and opens it")
	lacks(fake.text(b.view().dock), "close / open", "a leaf's key hints")
	select(b, "par")
	has(fake.text(b.view().dock), "close / open", "a parent's key hints: ←→")
end)

case("issues: an empty project says No open issues", function(w)
	local b = scene(w, "issues-empty")
	eq(find(b.view().main, "scroll", "list").c[1].p.empty, "No open issues", "the empty line")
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
