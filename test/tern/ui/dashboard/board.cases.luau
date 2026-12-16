--!strict
-- The roundhouse.loops block's Board tab (tern/ui/dashboard/board.luau) and the issue sheet it shares with the Issues tab
-- (tern/ui/dashboard/issue-sheet.luau) on the fake SDK, with the host (tern/host/dashboard.luau) holding the watcher's answer and running
-- `roundhouse issue`: the project's own columns in order with their counts, hidden statuses, Done, an empty column, cards,
-- keys and focus, the selected card scrolled into view (a card a new answer moves too), menus, the sheet, the selection
-- shared with the Issues tab, narrow Back, a very wide board, no issues, and a cut answer.
local fake, FIXTURES = ...
local case, eq, same, yes, has, lacks = fake.case, fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local encode = fake.jsonEncode

local ALPHA = "/r/alpha"
local BRD = "shell/body/page/tab/board"
local COLS = BRD .. "/body/cols"
local SHEET = BRD .. "/body/sheet"
local DETAIL = SHEET .. "/issue"


local function detail(id: string, over: any?): string
	local d: any = { id = id, title = "Port the rows", status = "building", owner = "generator", priority = 2, labels = { "urgent" },
		parent = { id = "p1", title = "Rebuild the tree" }, children = { { id = "a1", title = "The sheet keeps drafts", status = "ready" } },
		blockedBy = {}, blocks = {}, attachments = {}, body = "Port every row.", comments = {} }
	for k, v in over or {} do
		d[k] = v
	end
	return encode(d)
end

-- The host with the projects listed and the watcher's first answer `fixture`, the block (pane 5) opened on alpha's Board
-- tab; `roundhouse issue <id> --json` answered from details. Returns the mount.
local function scene(w: any, fixture: string, details: any?): any
	w.respond(function(call)
		if call.argv[3] == "issue" and call.argv[5] == "--json" then
			local d = (details or {})[call.argv[4]]
			return if d then { stdout = d } else { status = 1, stderr = `roundhouse issue: kata doesn't know {call.argv[4]}` }
		end
		return if table.find(call.argv, "supervise") then { status = 0, stdout = '{"projects":[]}' } else nil
	end)
	w.kv.set("projects", { { path = ALPHA } })
	w.kv.set("dashboard", { entry = ALPHA, tab = "board", rail = 2400 })
	w.load("host")
	local b = w.open(5)
	w.flush()
	w.say(w.children[1], FIXTURES[fixture])
	return b.mount
end

-- The watcher's next answer.
local function answer(w: any, fixture: string)
	w.say(w.children[1], FIXTURES[fixture])
	w.flush()
end

-- The targets the block asked its window to open.
local function opens(w: any): { string }
	local out = {}
	for _, e in w.events do
		if e.open then
			table.insert(out, e.open)
		end
	end
	return out
end

local function textOf(n: any): string
	local parts = {}
	local function walk(x: any)
		if x.text ~= "" then
			table.insert(parts, x.text)
		end
		for _, c in x.children do
			walk(c)
		end
	end
	walk(n)
	return table.concat(parts, " ")
end

local function card(col: string, id: string): string
	return `{COLS}/{col}/cards/{id}`
end

-- The columns drawn, each "<label> <count>: <card ids>" (a muted card " ~").
local function board(m: any): { string }
	local out = {}
	for _, c in m.node(COLS).children do
		if c.tag == "section" then
			local ids = {}
			for _, k in m.node(c.key .. "/cards").children do
				if k.attrs.role == "option" then
					table.insert(ids, string.match(k.key, "[^/]+$") .. (if k.attrs["data-muted"] then " ~" else ""))
				end
			end
			table.insert(out, `{c.attrs["aria-label"]} {m.node(c.key .. "/head/count").text}: {table.concat(ids, ",")}`)
		end
	end
	return out
end

local function sent(m: any, ev: string): { string }
	local out = {}
	for _, s in m.sent do
		if s.ev == ev then
			table.insert(out, s.value)
		end
	end
	return out
end

-- ---- the columns

case("the Board draws the project's own columns in order with their counts, hidden statuses, Done and an empty column; nothing runs", function(w)
	local m = scene(w, "brd")
	same(board(m), { "Inbox 1: u1", "Ready 3: c2,p1,b1", "Doing 2: c1,w1", "Stuck 0: ", "Done 1: x1 ~" }, "columns in config order, the loop's pick first, Done last")
	has(textOf(m.node(BRD .. "/hidden")), "2 open issues hidden: their status is in no column", "the hidden statuses said")
	has(textOf(m.node(COLS .. "/rejected")), "No cards", "an empty column says so")
	eq(m.node(COLS .. "/done").attrs.title, "Closed in the last 3 days", "Done's reach")
	eq(m.node(card("ready", "a1")), nil, "an acceptance child is no card")
	has(textOf(m.node(card("ready", "p1"))), "Rebuild the tree p1 P1", "a card: title, id, priority")
	has(textOf(m.node(card("building", "c1"))), "generator", "its owner")
	has(textOf(m.node(card("ready", "p1"))), "0/2 children", "a parent's children closed/total")
	has(textOf(m.node(card("ready", "b1"))), "blocked by c2", "a blocked badge naming its blocker")
	has(textOf(m.node(card("building", "w1"))), "● Pick a name", "a waiting marker")
	has(textOf(m.node(card("done", "x1"))), "closed: done", "a Done card's reason")
	eq(m.node(card("ready", "c2")).attrs.tabindex, "-1", "nothing selected yet")
	eq(#w.calls, 0, "reading the board runs nothing: no claim, no queue read")
	same(m.scrolled, {}, "nothing to scroll to")
end)

case("no issues and doneDays 0: no Done column, each column says it's empty, and the keys move nothing", function(w)
	local m = scene(w, "brd-none")
	same(board(m), { "Inbox 0: ", "Ready 0: ", "Doing 0: ", "Stuck 0: " }, "the columns alone")
	eq(m.node(BRD .. "/hidden"), nil, "nothing hidden")
	m.focus(COLS)
	m.press("down")
	eq(#sent(m, "issue"), 0, "nothing to select")
end)

case("a cut file: a column keeps its whole count and says how many cards it left out", function(w)
	local m = scene(w, "brd-cut")
	local cards = 0
	for _, k in m.node(COLS .. "/ready/cards").children do
		cards += if k.attrs.role == "option" then 1 else 0
	end
	eq(m.node(COLS .. "/ready/head/count").text, "600", "Ready's whole count")
	yes(cards > 0 and cards < 600, "some of its cards")
	has(textOf(m.node(COLS .. "/ready/cut")), `{600 - cards} more cards not shown`, "the rest counted")
end)

case("a very wide board: every column in order, → skipping the empty ones, the selected card scrolled into view", function(w)
	local m = scene(w, "brd-wide")
	local labels = {}
	for _, c in m.node(COLS).children do
		table.insert(labels, c.attrs["aria-label"])
	end
	eq(#labels, 21, "the default columns, twelve more and Done")
	eq(labels[9], "Stage 0", "in config order")
	m.focus(COLS)
	m.press("down")
	eq(m.focused, card("triage", "k0"), "the first key selects the first card")
	m.press("end")
	m.press("right")
	eq(m.focused, card("stage0", "k36"), "→ from Triage's 4th: past seven empty columns, Stage 0's last (it has 3)")
	m.press("right")
	m.press("right")
	m.press("right")
	eq(m.focused, card("stage3", "k39"), "on through the stages")
	same(m.scrolled[#m.scrolled], { key = card("stage3", "k39"), align = "nearest" }, "its card scrolled into view")
end)

-- ---- selection, keys and the sheet

case("keys: ↑/↓, Home and End in a column, ←/→ the nearest card in the next column with one; each move selects, focuses and scrolls once", function(w)
	local m = scene(w, "brd")
	m.click(card("ready", "c2"))
	same(sent(m, "issue"), { "/r/alpha\nc2" }, "a click selects")
	same(m.scrolled, { { key = card("ready", "c2"), align = "nearest" } }, "and scrolls it into view")
	m.focus(card("ready", "c2"))
	m.press("down")
	eq(m.focused, card("ready", "p1"), "↓")
	m.press("end")
	eq(m.focused, card("ready", "b1"), "End")
	m.press("down")
	eq(m.focused, card("ready", "b1"), "↓ at the end stays")
	m.press("home")
	eq(m.focused, card("ready", "c2"), "Home")
	m.press("end")
	m.press("right")
	eq(m.focused, card("building", "w1"), "→ from Ready's 3rd: Doing's last (it has 2)")
	m.press("right")
	eq(m.focused, card("done", "x1"), "→ skips Stuck, which is empty")
	m.press("right")
	eq(m.focused, card("done", "x1"), "→ at the last column stays")
	m.press("left")
	eq(m.focused, card("building", "c1"), "← back: Doing's first, the same place")
	m.press("left")
	m.press("left")
	eq(m.focused, card("triage", "u1"), "← to Inbox")
	eq(m.node(card("triage", "u1")).attrs["aria-selected"], "true", "selected")
	same(sent(m, "issue"), { "/r/alpha\nc2", "/r/alpha\np1", "/r/alpha\nb1", "/r/alpha\nc2", "/r/alpha\nb1", "/r/alpha\nw1", "/r/alpha\nx1", "/r/alpha\nc1", "/r/alpha\nc2", "/r/alpha\nu1" }, "each move told the window half once")
	local n = #m.scrolled
	m.event(BRD .. "/body/cols/triage/cards/u1", "click")
	eq(#m.scrolled, n, "the same card in the same column isn't scrolled again")
end)

case("↵ opens the shared issue sheet with its detail; Esc goes back to the card; e and i act on it; a click opens it too", function(w)
	local m = scene(w, "brd", { c1 = detail("c1"), u1 = detail("u1", { title = "Triage me", status = "triage" }) })
	m.focus(COLS)
	m.press("right")
	eq(m.focused, card("triage", "u1"), "→ with nothing selected: the first card")
	m.press("enter")
	eq(m.node(BRD).attrs["data-open"], "true", "↵ opens the sheet")
	eq(m.focused, SHEET, "focus in it")
	w.flush()
	has(textOf(m.node(DETAIL)), "Triage me u1", "its detail, read through roundhouse issue")
	m.press("escape")
	eq(m.node(BRD).attrs["data-open"], nil, "Esc goes back")
	eq(m.focused, card("triage", "u1"), "to its card")
	m.press("e")
	eq(w.toasts[#w.toasts].text, "u1 has no evidence folder", "e: its evidence")
	m.click(card("building", "c1"))
	w.flush()
	eq(m.node(BRD).attrs["data-open"], "true", "a click opens the sheet")
	eq(m.node(BRD .. "/body").classes, "rhi-body sheeted", "beside the columns when wide")
	has(textOf(m.node(DETAIL .. "/foot")), "Show tab Evidence Open issue", "the sheet's actions")
	m.click(SHEET .. "/back")
	eq(m.node(BRD).attrs["data-open"], nil, "narrow Back goes back to the columns")
	eq(m.focused, card("building", "c1"), "on its card")
	m.focus(card("building", "c1"))
	w.respond(function(call)
		if call.argv[1] == "sh" then
			return { stdout = '{"url":"http://127.0.0.1:7777/issues/c1"}' }
		end
		return if call.argv[1] == "open" or call.argv[1] == "kata" then { status = 0 } else nil
	end)
	m.press("e")
	w.flush()
	same(w.callsWith("open")[1].argv, { "open", "/r/alpha/.worktrees/c1/.evidence/c1" }, "e opens its evidence folder")
	m.press("i")
	w.flush()
	same(w.callsWith("ui")[1].argv, { "sh", "-c", w.callsWith("ui")[1].argv[3], "kata", "ui", "c1" }, "i: Open issue, kata ui")
end)

case("a card's menu: Show tab, Evidence and Open issue as its row's; a double-click shows its session's tab", function(w)
	table.insert(w.panes, 7) -- the session's tab is open
	local m = scene(w, "brd")
	m.event(card("triage", "u1"), "contextmenu")
	same(#m.menus[card("triage", "u1")].rows, 1, "no session, no evidence: Open issue alone")
	eq(m.node(card("triage", "u1")).attrs["aria-selected"], "true", "a right-click selects")
	m.pick(card("triage", "u1"), "")
	m.event(card("triage", "u1"), "dblclick")
	eq(#opens(w), 0, "a double-click with no session shows nothing")
	m.event(card("building", "c1"), "contextmenu")
	local menu = m.menus[card("building", "c1")]
	same({ menu.rows[1].label, menu.rows[2].label, menu.rows[3].label }, { "Show tab", "Evidence", "Open issue" }, "its actions")
	m.pick(card("building", "c1"), "")
	m.event(card("building", "c1"), "dblclick")
	same(opens(w), { "roundhouse://focus/7" }, "its session's tab shown")
end)

case("the selection is the Issues tab's: a card picked here is the row selected there; a relation with no card opens it there", function(w)
	local m = scene(w, "brd", { c1 = detail("c1"), p1 = detail("p1", { title = "Rebuild the tree", parent = nil, children = {} }), a1 = detail("a1") })
	m.click(card("building", "c1"))
	w.flush()
	m.click(DETAIL .. "/rels/1")
	eq(m.focused, card("ready", "p1"), "its parent's card, selected and focused")
	w.flush()
	has(textOf(m.node(DETAIL)), "Rebuild the tree p1", "its sheet")
	m.click(card("building", "c1"))
	w.flush()
	m.click(DETAIL .. "/rels/2")
	eq(m.node("shell/body/page/tabs/issues").attrs["aria-selected"], "true", "a1 has no card: the Issues tab")
	eq(m.node("shell/body/page/tab/issues/body/sheet").attrs["aria-label"], "Issue a1", "with a1's sheet")
	m.click("shell/body/page/tabs/board")
	eq(m.node(BRD .. "/body").classes, "rhi-body sheeted", "back on the Board a1's sheet stays")
	m.click("shell/body/page/tabs/issues")
	m.click("shell/body/page/tab/issues/head/sort/priority")
	m.click("shell/body/page/tab/issues/body/list/u1")
	m.click("shell/body/page/tabs/board")
	eq(m.node(card("triage", "u1")).attrs["aria-selected"], "true", "a row picked in Issues is the card selected here")
	same(m.scrolled[#m.scrolled], { key = card("triage", "u1"), align = "nearest" }, "and scrolled into view as the Board draws anew")
end)

case("a poll that moves the selected card to another column keeps it selected there and scrolls it into view; one that doesn't move it scrolls nothing", function(w)
	local m = scene(w, "brd", { c2 = detail("c2"), c1 = detail("c1") })
	m.click(card("ready", "c2"))
	w.flush()
	local n = #m.scrolled
	answer(w, "brd") -- a poll with nothing moved
	w.advance(2000)
	w.flush()
	eq(#m.scrolled, n, "nothing moved: no scroll")
	answer(w, "brd-moved")
	w.advance(2000)
	w.flush()
	same(board(m), { "Inbox 1: u1", "Ready 2: p1,b1", "Doing 3: c1,c2,w1", "Stuck 0: ", "Done 1: x1 ~" }, "c2 in Doing now")
	eq(m.node(card("building", "c2")).attrs["aria-selected"], "true", "still selected there")
	same(m.scrolled[#m.scrolled], { key = card("building", "c2"), align = "nearest" }, "scrolled into view in its new column")
	eq(#m.scrolled, n + 1, "once")
	m.focus(card("building", "c2"))
	m.press("up")
	eq(m.focused, card("building", "c1"), "the keys follow its new column")
end)

case("a selection whose issue leaves the file goes with it", function(w)
	local m = scene(w, "brd", { h1 = detail("h1") })
	m.click(card("ready", "c2"))
	answer(w, "brd-none")
	w.advance(2000)
	w.flush()
	eq(m.node(SHEET), nil, "no sheet")
	eq(m.node(BRD).attrs["data-open"], nil, "nothing open")
	lacks(textOf(m.node(BRD)), "c2", "c2 gone")
end)

-- The Issues tab's closed control, nil when the tab has none.
local function closedControl(m: any): string?
	m.click("shell/body/page/tabs/issues")
	local n = m.node("shell/body/page/tab/issues/head/closed")
	return if n then textOf(n) else nil
end

case("doneDays 0 removes the Done column and the Issues tab's closed control", function(w)
	local m = scene(w, "brd-nodone")
	same(board(m), { "Inbox 1: u1", "Ready 3: c2,p1,b1", "Doing 2: c1,w1", "Stuck 0: " }, "no Done")
	eq(closedControl(m), nil, "no closed control in Issues")
end)

case("doneDays 7 labels the closed control and reaches an issue closed 5 days ago", function(w)
	local m = scene(w, "brd-seven")
	eq(board(m)[5], "Done 2: x1 ~,x5 ~", "Done holds both, newest closed first")
	has(closedControl(m) or "", "closed 7d", "the control's label follows doneDays")
end)

case("with no board key the board and the closed control are the defaults: nine columns, Done for 3 days", function(w)
	local m = scene(w, "brd-default")
	eq(#board(m), 9, "nine columns")
	eq(board(m)[9], "Done 1: x1 ~", "the issue closed 5 days ago is past Done's 3 days")
	has(closedControl(m) or "", "closed 3d", "Hide or Last 3 days")
end)
