--!strict
-- A project's Board tab (host.luau's Issues.boardView) on real towerView answers (cases-board.fixtures.js): beta's
-- issues as a column per status, the cards' marks, the keys, a card moving column between two answers, and Open issue.
local fake, FIXTURES = ...
local case, eq, same, yes, has, lacks = fake.case, fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local decode, find = fake.jsonDecode, fake.find

local DIR = "/r/beta"
local COLS = "main.frame.page.board.cols"

-- The watcher's answer `fixture`, at its latest input line's `at`.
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

-- The host half with beta listed, a block open on beta's Board tab and `fixture` answered: (block, watcher). A selected
-- card's `roundhouse issue <id> --json` gets a bare answer.
local function scene(w: any, fixture: string): (any, any)
	w.respond(function(call)
		if table.find(call.argv, "--dry-run") then
			return { status = 1, stdout = '{"error":"no preview here"}' }
		elseif call.argv[3] == "issue" then
			return { status = 0, stdout = `\{"id":"{call.argv[4]}","title":"read"}` }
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
	b.event({ ev = "select", id = "main.frame.page.nav", item = "board" })
	return b, watcher
end

-- The board's columns as drawn: { id, head (its head's text), cards (each { id (the issue id), node }) }.
local function columns(b: any): { any }
	local row = find(b.view().main, "row", "cols")
	yes(row, "the board's columns")
	local out = {}
	for _, c in row.c do
		local cards = {}
		for _, k in find(c, "scroll", "list").c do
			eq(k.k, "card", "a card")
			table.insert(cards, { id = string.match(k.p.key, "(%S+)$"), node = k })
		end
		local head = {}
		for _, s in find(c, "text", "head").p.spans do
			table.insert(head, s.t)
		end
		table.insert(out, { id = c.p.key, head = table.concat(head), cards = cards })
	end
	return out
end

-- The card of issue id as drawn, nil when no column holds it; and its column's id.
local function card(b: any, id: string): (any, string?)
	for _, c in columns(b) do
		for _, k in c.cards do
			if k.id == id then
				return k.node, c.id
			end
		end
	end
	return nil, nil
end

-- A click on issue id's card.
local function click(b: any, id: string)
	local node = card(b, id)
	yes(node, `{id}'s card`)
	b.click(node.p.actions.click)
end

-- The `roundhouse issue` reads run so far: their issue ids, in order.
local function reads(w: any): { string }
	local out = {}
	for _, c in w.calls do
		if c.argv[3] == "issue" then
			table.insert(out, c.argv[4])
		end
	end
	return out
end

case("board: a tab after Issues; nine columns in the loop's order, each its name and count over its card, Done the one closed today", function(w)
	local b = scene(w, "board-each")
	local tabs = {}
	for _, it in find(b.view().main, "tabs", "nav").p.items do
		table.insert(tabs, it.id)
	end
	same(tabs, { "sessions", "needs", "issues", "board", "feed" }, "Board after Issues")
	local got = {}
	for _, c in columns(b) do
		local ids = {}
		for _, k in c.cards do
			table.insert(ids, k.id)
		end
		table.insert(got, `{c.head}: {table.concat(ids, ",")}`)
	end
	same(got, {
		"Triage  1: tri", "Ready  1: rdy", "Building  1: bld", "Review  1: rev", "Reviewing  1: rvw",
		"Rejected  1: rej", "Approved  1: app", "Blocked  1: blk", "Done  1: done",
	}, "nine columns, one card each")
	has(fake.text(card(b, "bld")), "Build the lexer", "a card's title")
	has(fake.text(card(b, "bld")), "generator", "its owner")
	has(fake.text(card(b, "bld")), "P1", "its priority")
	has(fake.text(card(b, "done")), "closed: done", "a Done card's close reason")
end)

case("board: an empty column stays, its count a muted 0", function(w)
	local b = scene(w, "board-moved")
	local building = columns(b)[3]
	same({ building.id, #building.cards }, { "building", 0 }, "Building empty")
	local count = find(b.view().main, "col", "building").c[1].p.spans[2]
	same({ count.t, count.s }, { "0", "muted" }, "a muted 0")
end)

case("board: issues labelled acceptance and issues with no status are no card", function(w)
	local b = scene(w, "board-each")
	eq(card(b, "acc"), nil, "the acceptance child")
	eq(card(b, "nos"), nil, "the issue with no status")
	local _, col = card(b, "rdy")
	eq(col, "ready", "its parent is Ready's one card")
end)

case("board: a card waiting on a person has the warning marker, a blocked one the badge naming its blocker, a parent closed/total", function(w)
	local b = scene(w, "board-each")
	local warn = find(card(b, "rej"), "text", "warn")
	yes(warn, "the warning marker")
	same({ warn.p.spans[1].t, warn.p.spans[1].s }, { "● which name?", "warning" }, "amber, with the attention's message")
	eq(find(card(b, "rev"), "text", "warn"), nil, "none on an issue nothing waits on")
	local badge = find(card(b, "blk"), "badge", "blocked")
	yes(badge, "the blocked badge")
	same({ badge.p.text, badge.p.tone }, { "blocked by tri", "error" }, "naming its open blocker")
	eq(find(card(b, "rev"), "badge", "blocked"), nil, "none on an unblocked issue")
	has(fake.text(card(b, "rdy")), "1/2 children", "the parent's children closed/total")
	lacks(fake.text(card(b, "rev")), "children", "none on an issue without children")
end)

case("board: a click selects a card and requests its detail; → selects a card in the next non-empty column, ← back, ↑/↓ stay in it", function(w)
	local b = scene(w, "board-moved")
	click(b, "rdy")
	eq(b.state.sel, `issue {DIR} rdy`, "Ready's card selected")
	yes(card(b, "rdy").p.selected, "drawn selected")
	b.view()
	same(reads(w), { "rdy" }, "its detail requested")
	yes(find(b.view().layer, "overlay", "sheet"), "the issue sheet open")
	b.key("right")
	eq(b.state.sel, `issue {DIR} rev`, "→ skips the empty Building: Review's first card")
	b.view()
	same(reads(w), { "rdy", "rev" }, "its detail requested")
	b.key("down")
	eq(b.state.sel, `issue {DIR} bld`, "↓ the next card in Review")
	b.key("down")
	eq(b.state.sel, `issue {DIR} bld`, "↓ on its last card stays")
	b.key("left")
	eq(b.state.sel, `issue {DIR} rdy`, "← the nearest card back past Building: Ready's only one")
	b.key("down")
	eq(b.state.sel, `issue {DIR} rdy`, "↓ in a one-card column stays")
	b.key("escape")
	eq(b.state.sel, nil, "Esc closes the sheet")
	b.key("right")
	eq(b.state.sel, `issue {DIR} tri`, "with nothing selected: the first card")
end)

case("board: an issue moving from Building to Review between two answers is drawn in Review after the second, still selected and brought into view", function(w)
	local b, watcher = scene(w, "board-each")
	click(b, "bld")
	b.view()
	local _, before = card(b, "bld")
	eq(before, "building", "in Building")
	local frames = #w.frames
	w.advance(10000)
	answer(w, watcher, "board-moved")
	local node, after = card(b, "bld")
	eq(after, "review", "in Review after the next answer")
	eq(b.state.sel, `issue {DIR} bld`, "still selected")
	yes(node.p.selected, "drawn selected there")
	local revealed = nil
	for i = frames + 1, #w.frames do
		for _, op in w.frames[i].ops do
			if op[1] == "reveal" then
				revealed = op[2]
			end
		end
	end
	eq(revealed, `{COLS}.review.list.issue {DIR} bld`, "its new column brought into view")
	local ids = {}
	for _, k in columns(b)[4].cards do
		table.insert(ids, k.id)
	end
	same(ids, { "rev", "bld" }, "Review's cards: the loop's next pick first, then the rest by priority")
end)

case("board: i and the right-click menu's Open issue open the selected card's issue in kata", function(w)
	local b = scene(w, "board-each")
	local node = card(b, "app")
	local items = {}
	for _, it in node.p.actions.menu do
		table.insert(items, it.label)
	end
	same(items, { "Open issue" }, "the card's menu")
	b.event({ ev = "action", act = "rowmenu", value = `open-issue issue {DIR} app` })
	eq(b.state.sel, `issue {DIR} app`, "the card selected")
	click(b, "rev")
	b.key("i", "i")
	local opened = {}
	for _, c in w.calls do
		if c.argv[4] == "kata" and c.argv[5] == "ui" then
			table.insert(opened, `{c.argv[6]} {c.cwd}`)
		end
	end
	same(opened, { `app {DIR}`, `rev {DIR}` }, "kata ui <id> in beta, from the menu, then i")
end)

-- Each column as `head: ids`, in the order drawn.
local function summary(b: any): { string }
	local got = {}
	for _, c in columns(b) do
		local ids = {}
		for _, k in c.cards do
			table.insert(ids, k.id)
		end
		table.insert(got, `{c.head}: {table.concat(ids, ",")}`)
	end
	return got
end

case("board: with three configured columns the board shows those three titles with all their statuses' cards, then Done", function(w)
	local b = scene(w, "board-three")
	same(summary(b), { "Todo  2: tri,rdy", "In progress  5: rev,bld,rvw,rej,app", "Blocked  1: blk", "Done  1: done" }, "Todo, In progress, Blocked, then Done; one column's cards in the loop's pick order (rej waits on you: not picked), then priority")
	eq(find(b.view().main, "text", "hidden"), nil, "nothing hidden: no head note")
end)

case("board: a status in no column has no card, and the board's head says how many open issues are hidden", function(w)
	local b = scene(w, "board-hidden")
	same(summary(b), { "Todo  2: tri,rdy", "In progress  5: rev,bld,rvw,rej,app", "Done  1: done" }, "no Blocked column")
	eq(card(b, "blk"), nil, "the blocked issue has no card")
	has(fake.text(find(b.view().main, "text", "hidden")), "1 open issue hidden", "the head counts it")
end)

-- The Issues tab's closed control: its labels, nil when the tab has none.
local function closedControl(b: any): { string }?
	b.event({ ev = "select", id = "main.frame.page.nav", item = "issues" })
	local tabs = find(b.view().main, "tabs", "closed")
	if not tabs then
		return nil
	end
	local labels = {}
	for _, it in tabs.p.items do
		table.insert(labels, it.label)
	end
	return labels
end

case("board: doneDays 0 removes the Done column and the Issues tab's closed control", function(w)
	local b = scene(w, "board-no-done")
	same(#columns(b), 8, "the eight status columns and no Done")
	eq(columns(b)[8].head, "Blocked  1", "Blocked last")
	eq(closedControl(b), nil, "no closed control in Issues")
end)

case("board: doneDays 7 labels the closed control and reaches an issue closed 5 days ago", function(w)
	local b = scene(w, "board-seven")
	same(summary(b)[9], "Done  2: done,old", "Done holds both, newest closed first")
	same(closedControl(b), { "Hide", "Last 7 days" }, "the control's label follows doneDays")
end)

case("board: with no board key the board and the closed control are as before: Done for 3 days", function(w)
	local b = scene(w, "board-default-window")
	same(#columns(b), 9, "nine columns")
	same(summary(b)[9], "Done  1: done", "the issue closed 5 days ago is past Done's 3 days")
	same(closedControl(b), { "Hide", "Last 3 days" }, "Hide or Last 3 days")
end)
