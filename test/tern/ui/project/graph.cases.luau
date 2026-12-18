--!strict
-- The Project browser's Graph (tern/ui/project/graph.luau, through browser.luau and view.luau) on the fake SDK: the top level
-- drawn natively (each card a hit region, solid and dashed arrows, External cards), a click inspecting with the one
-- inspector, a double-click and Open drilling a level and a nested one, the breadcrumb, Back and Escape, Go to, Inspect
-- epic, zoom, the keys, a search dimming what doesn't match, the narrow list's Blocks / Blocked by, stable places through a
-- progress refresh and a reload, and a larger generated graph. FIXTURES `graph*` are real towerView answers
-- (test/tern/ui/project/graph.fixtures.js). Every name starts with "graph:".
local fake, FIXTURES = ...
local eq, same, yes, has, lacks = fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local function case(name: string, run: (any) -> ())
	fake.case("graph: " .. name, run)
end

local DIR, DIR2 = "/r/ballast", "/r/ballast-2"
local TOOL = "/plugin/bin/roundhouse"
local BR = "p/body/browser"
local MAIN = BR .. "/body/main"
local SHEET = BR .. "/body/sheet"
local VIEW = BR .. "/veil/view"
local BAR = MAIN .. "/gbar"
local LEVEL = MAIN .. "/glevel"
local DRAW = LEVEL .. "/wide/stage/draw"
local NARROW = LEVEL .. "/narrow"
local FILTER = BR .. "/tools/find/q"

local function scene(w: any, first: string?)
	w.respond(function(call)
		if call.argv[3] == "issue" and call.argv[5] == "--json" then
			return { stdout = fake.jsonEncode({ id = call.argv[4], title = `{call.cwd} {call.argv[4]}`, status = "ready", priority = 2, labels = {}, created = "2026-11-01T10:00:00Z",
				updated = "2026-12-01T10:00:00Z", blockedBy = {}, blocks = {}, children = {}, attachments = {}, body = `The body of {call.argv[4]}.`, bodyMd = { { t = "div", a = { class = "rhq-text rhq-md-p", text = `The body of {call.argv[4]}.` }, k = {} } }, comments = {} }) }
		end
		return if table.find(call.argv, "supervise") then { status = 0, stdout = '{"projects":[]}' } else nil
	end)
	w.kv.set("projects", { { path = DIR }, { path = DIR2 } })
	w.load("host")
	w.flush()
	w.say(w.children[1], FIXTURES[first or "graph"])
	w.flush()
end

local function open(w: any, pane: number, dir: string, saved: any?): any
	local b = w.open(pane, { "open", dir }, saved, "project")
	w.flush()
	return b
end

local function answer(w: any, fixture: string)
	w.say(w.children[1], FIXTURES[fixture])
	w.flush()
end

local function toGraph(m: any)
	m.click(BR .. "/tools/view")
	m.click(VIEW .. "/layouts/graph")
	m.click(VIEW .. "/actions/apply")
end

-- The drawing's items, flat: each { kind, x, y, w, h, text, hit, fill, stroke } as placed (transforms' scale applied to x, y).
local function flat(items: { any }): { any }
	local out = {}
	local function go(list: { any }, s: number, ox: number, oy: number)
		for _, it in list do
			local k = it[1]
			if k == "transform" then
				local t = it[2]
				go(it[3], s * t[1], ox + t[5] * s, oy + t[6] * s)
			elseif k == "clip" then
				go(it[6], s, ox, oy)
			elseif k == "rect" then
				table.insert(out, { kind = k, x = ox + it[2] * s, y = oy + it[3] * s, w = it[4] * s, h = it[5] * s, hit = it.hit, fill = it.fill, stroke = it.stroke, radius = it.radius })
			elseif k == "text" then
				table.insert(out, { kind = k, x = ox + it[2] * s, y = oy + it[3] * s, text = it[4], ink = it.ink })
			else
				table.insert(out, { kind = k, d = it[2], stroke = it.stroke, fill = it.fill, width = it.width })
			end
		end
	end
	go(items, 1, 0, 0)
	return out
end
local function drawing(m: any): { any }
	local n = m.node(DRAW)
	yes(n and n.canvas, "the level is drawn")
	return flat(n.canvas)
end
-- the cards drawn: their hit names "c\t<id>" -> { x, y, fill }
local function cards(m: any): { [string]: any }
	local out = {}
	for _, it in drawing(m) do
		if it.kind == "rect" and it.hit and string.sub(it.hit, 1, 2) == "c\t" then
			out[string.sub(it.hit, 3)] = { x = it.x, y = it.y, fill = it.fill }
		end
	end
	return out
end
local function ids(t: { [string]: any }): { string }
	local out = {}
	for k in t do
		table.insert(out, k)
	end
	table.sort(out)
	return out
end
local function texts(m: any): string
	local out = {}
	for _, it in drawing(m) do
		if it.kind == "text" then
			table.insert(out, it.text)
		end
	end
	return table.concat(out, " | ")
end
-- the arrows (each head a filled path) and the dashed shafts among them (a path of many moves)
local function shafts(m: any): (number, number)
	local heads, dashed = 0, 0
	for _, it in drawing(m) do
		if it.kind == "path" and it.fill == "--t3" then
			heads += 1
		elseif it.kind == "path" and it.stroke == "--t3" and it.width == 1.5 and select(2, string.gsub(it.d, "M", "")) > 1 then
			dashed += 1
		end
	end
	return heads, dashed
end
local function crumbs(m: any): { string }
	local out = {}
	for _, n in m.node(BAR .. "/crumbs").children do
		if n.text and n.text ~= "" then
			table.insert(out, n.text .. (if n.attrs["aria-current"] then "*" else ""))
		end
	end
	return out
end
local function narrow(m: any): { string }
	local out = {}
	for _, n in m.node(NARROW).children do
		table.insert(out, string.match(n.key, "[^/]+$") :: string)
	end
	return out
end
local function textOf(m: any, key: string): string
	local out = {}
	local function go(n: any)
		if n.text and n.text ~= "" then
			table.insert(out, n.text)
		end
		for _, c in n.children do
			go(c)
		end
	end
	go(m.node(key))
	return table.concat(out, " ")
end
local function runs(w: any): { string }
	local out = {}
	for _, c in w.calls do
		if c.argv[1] == "bun" and c.argv[2] == TOOL then
			table.insert(out, `{c.cwd}: {table.concat(c.argv, " ", 3)}`)
		end
	end
	return out
end

case("the top level: only top-level issues and parents on one canvas, solid and dashed arrows, an External card, nothing selected or started", function(w)
	scene(w)
	local m = open(w, 11, DIR).mount
	toGraph(m)
	eq(m.node(BR).attrs["data-layout"], "graph", "the Graph layout")
	same(crumbs(m), { "ballast*" }, "at the top: the project")
	eq(m.node(BAR .. "/back"), nil, "no Back at the top")
	eq(m.node(BAR .. "/inspect"), nil, "nothing to inspect as an epic")
	same(ids(cards(m)), { "appr", "chk", "docs#d12", "guide", "help", "keys", "perf", "rel", "web", "win" }, "the top level's cards, unconnected ones on the same canvas")
	-- no child of an epic is drawn at the top
	lacks(texts(m), "Session layout", "no nested card")
	local c = cards(m)
	eq(c.win.fill, "--accent-fill", "Window restoration: work under it runs, the accent")
	eq(c.keys.fill, "--warn-fill", "Keyboard navigation: only a question under it, the warning fill")
	eq(c.help.fill, "--l2", "a closed one: the muted fill")
	eq(c.chk.fill, "--bg-3", "a waiting one: plain")
	has(texts(m), "1 needs you", "win's needs-you count on its accent card")
	-- the chip sits on the card surface, not a hardcoded white: --warn-ink is the theme's own pair for it
	local chip, chipRect
	for _, it in drawing(m) do
		if it.kind == "text" and it.text == "1 needs you" and it.ink == "--warn-ink" then
			chip = it
		end
	end
	yes(chip, "win's needs-you chip is drawn in the theme's warning ink (on the warning fill the card's white ink stays)")
	for _, it in drawing(m) do
		if it.kind == "rect" and it.fill and chip and math.abs(it.x + 3 - chip.x) < 0.5 and math.abs(it.y + 12 - (chip.y)) < 0.5 then
			chipRect = it
		end
	end
	eq(chipRect and chipRect.fill, "--bg-3", "on the card surface")
	has(texts(m), "External · docs", "another project's open blocker: External")
	has(texts(m), "2/7", "closed/total beside a parent's title")
	-- keys > rel is direct and indirect at once (two arrows), win > rel, appr > web and docs > web dashed
	same({ shafts(m) }, { 5, 4 }, "five arrows, four of them dashed")
	-- every path is in whole hundredths of a px, as Tern's canvas reads a path (graph.luau's UNIT)
	for _, it in drawing(m) do
		if it.kind == "path" then
			yes(not string.find(it.d, "%."), `a path in whole hundredths: {string.sub(it.d, 1, 40)}`)
		end
	end
	-- the narrow list: the same cards in reading order, each with its relations
	same(narrow(m), { "win", "keys", "appr", "docs#d12", "rel", "web", "chk", "guide", "perf", "help" }, "stacked in reading order")
	has(textOf(m, NARROW .. "/rel"), "Blocked by Keyboard navigation", "Blocked by")
	has(textOf(m, NARROW .. "/keys"), "Blocks Release preparation", "Blocks")
	eq(m.node(NARROW .. "/win/r1").attrs["data-indirect"], "true", "win blocks rel only through a child: dashed")
	eq(m.node(NARROW .. "/keys/r1").attrs["data-indirect"], nil, "keys blocks rel itself: solid")
	has(textOf(m, MAIN .. "/glegend"), "Prerequisite → dependent", "the legend")
	same(runs(w), {}, "nothing read or run")
end)

case("a click inspects in place; a double-click opens a parent's level, Inspect epic and Back; Escape goes back with the parent selected", function(w)
	scene(w)
	local m = open(w, 11, DIR).mount
	toGraph(m)
	m.event(DRAW, "hit", "c\twin")
	w.flush()
	yes(m.node(SHEET), "the one inspector beside the graph")
	eq(m.node(BR).attrs["data-open"], "true", "split")
	has(textOf(m, SHEET), "The body of win.", "win's detail")
	same(crumbs(m), { "ballast*" }, "still the top level")
	same(runs(w), { "/r/ballast: issue win --json" }, "one read")
	-- the selection ring is drawn around the selected card
	local ring = false
	for _, it in drawing(m) do
		ring = ring or (it.kind == "rect" and it.stroke == "--accent" and it.hit == nil)
	end
	yes(ring, "the selected card ringed")
	-- double-click: win's own level
	m.event(DRAW, "dblclick", "c\twin")
	same(crumbs(m), { "ballast", "Window restoration*" }, "the breadcrumb")
	eq(m.node(SHEET), nil, "the sheet closed on opening a level")
	yes(m.node(BAR .. "/back"), "Back")
	same(ids(cards(m)), { "disp", "lay", "n601", "ratio", "recov", "save", "sign" }, "its immediate children and the External sign")
	has(texts(m), "External · Release preparation", "sign names its parent")
	has(texts(m), "Go to Release preparation", "and offers to go there")
	eq(cards(m).n601.fill, "--warn-fill", "the question: the warning fill")
	eq(cards(m).save.fill, "--l2", "a done prerequisite: muted")
	eq(cards(m).lay.fill, "--accent-fill", "Session layout: work under it")
	same({ shafts(m) }, { 7, 3 }, "an arrow per edge, the three projected ones dashed")
	has(textOf(m, NARROW .. "/lay"), "Blocks Recover unsaved documents", "lay blocks recov through its children")
	-- Inspect epic: win in the inspector, still at its level
	m.click(BAR .. "/inspect")
	w.flush()
	has(textOf(m, SHEET), "The body of win.", "the epic inspected")
	same(crumbs(m), { "ballast", "Window restoration*" }, "the level kept")
	-- Escape on the drawing: back to the top, win selected
	m.focus(DRAW)
	m.press("escape")
	same(crumbs(m), { "ballast*" }, "back at the top")
	eq(m.node(NARROW .. "/win").attrs["aria-selected"], "true", "win still selected")
	eq(m.focused, DRAW, "focus on the drawing")
end)

case("Open drills repeatedly: a nested parent shows its children and the outside ends as External cards; the breadcrumb and Back return", function(w)
	scene(w)
	local m = open(w, 11, DIR).mount
	toGraph(m)
	m.event(DRAW, "hit", "o\twin")
	m.event(DRAW, "hit", "o\tlay")
	same(crumbs(m), { "ballast", "Window restoration", "Session layout*" }, "two levels down")
	same(ids(cards(m)), { "disp", "recov", "save", "split", "tab" }, "its children, its prerequisites and dependent outside")
	has(texts(m), "External · Window restoration", "each External card names its parent")
	has(texts(m), "4m", "how long a session has run")
	same({ shafts(m) }, { 4, 0 }, "every pair joins the cards themselves: solid")
	same(narrow(m), { "save", "disp", "split", "tab", "recov" }, "the narrow list in reading order")
	has(textOf(m, NARROW .. "/split"), "Blocked by Save window frames", "split after save")
	has(textOf(m, NARROW .. "/save"), "Go to Window restoration", "Go to on an External card")
	-- the breadcrumb's middle goes to that level, with lay selected
	m.click(BAR .. "/crumbs/c2")
	same(crumbs(m), { "ballast", "Window restoration*" }, "one level up")
	m.click(BAR .. "/back")
	same(crumbs(m), { "ballast*" }, "Back to the top")
	-- Open on a card that is no parent does nothing
	m.event(DRAW, "dblclick", "c\tchk")
	same(crumbs(m), { "ballast*" }, "no level for an issue without children")
end)

case("Go to shows an External card where it lives, selected and inspected; Go to never claims or runs anything", function(w)
	scene(w)
	local m = open(w, 11, DIR).mount
	toGraph(m)
	m.event(DRAW, "hit", "o\twin")
	m.event(DRAW, "hit", "g\tsign")
	w.flush()
	same(crumbs(m), { "ballast", "Release preparation*" }, "sign's own level")
	eq(m.model.issues.detail.issue, "sign", "sign inspected")
	same(ids(cards(m)), { "impl", "kn1", "notes", "recov", "sign" }, "rel's children with its own outside ends")
	-- an External card is filled as any card: kn1 waits on you, so the warning fill with white ink and a white dashed outline
	eq(cards(m).kn1.fill, "--warn-fill", "the External kn1: the warning fill")
	local outline, title = nil, nil
	for _, it in drawing(m) do
		if it.kind == "text" and string.find(it.text, "Pick the focus", 1, true) == 1 then
			title = it.ink
		end
		outline = outline or (it.kind ~= "rect" and it.kind ~= "text" and it.stroke == "#ffffffb3")
	end
	eq(title, "#ffffff", "its title in the fill's white ink")
	yes(outline, "its dashed outline in white")
	same(runs(w), { "/r/ballast: issue sign --json" }, "only a read")
end)

case("keys: arrows move between cards by place, ↵ inspects, o opens, Escape and ⌫ go back, = - 0 zoom", function(w)
	scene(w)
	local m = open(w, 11, DIR).mount
	toGraph(m)
	m.focus(DRAW)
	m.press("right")
	w.flush()
	eq(m.model.issues.detail.issue, "win", "the first card")
	m.press("right")
	w.flush()
	eq(m.model.issues.detail.issue, "keys", "→ along the row")
	m.press("down")
	w.flush()
	eq(m.model.issues.detail.issue, "web", "↓ the nearest in the next row")
	eq(m.node(SHEET), nil, "moving doesn't open the inspector")
	m.press("enter")
	yes(m.node(SHEET), "↵ inspects")
	m.focus(DRAW)
	m.press("o")
	same(crumbs(m), { "ballast", "WEB-142 · Account recovery*" }, "o opens the parent")
	m.press("backspace")
	same(crumbs(m), { "ballast*" }, "⌫ back")
	m.press("=")
	eq(m.node(LEVEL .. "/wide/stage").attrs["data-zoom"], "125", "zoomed in")
	eq(m.node(BAR .. "/zoom/pct").text, "125%", "its percentage")
	local t = m.node(DRAW).canvas[1][2]
	eq(t[1], 1.25, "the drawing scaled")
	m.press("=")
	eq(m.node(BAR .. "/zoom/in").attrs.disabled, "true", "the largest: + off")
	m.press("0")
	eq(m.node(BAR .. "/zoom/pct").text, "100%", "0 resets")
	m.click(BAR .. "/zoom/out")
	m.click(BAR .. "/zoom/out")
	eq(m.node(BAR .. "/zoom/out").attrs.disabled, "true", "the smallest: − off")
end)

case("a search dims the cards with no match in or under them; clearing it lights them again", function(w)
	scene(w)
	local m = open(w, 11, DIR).mount
	toGraph(m)
	m.type(FILTER, "signed build")
	local c = cards(m)
	eq(c.rel.fill, "--accent-fill", "rel holds the match: lit")
	eq(c.win.fill, "--fill-1", "win: dimmed")
	eq(m.node(NARROW .. "/chk").attrs["data-dim"], "true", "dimmed in the narrow list too")
	m.type(FILTER, "")
	eq(cards(m).win.fill, "--accent-fill", "lit again")
end)

case("a progress refresh moves no card and keeps the level, selection and zoom; a reload brings them back", function(w)
	scene(w)
	local b = open(w, 11, DIR)
	local m = b.mount
	toGraph(m)
	m.event(DRAW, "hit", "o\twin")
	m.event(DRAW, "hit", "c\tlay")
	m.click(BAR .. "/zoom/in")
	local before = cards(m)
	answer(w, "graph-moved")
	same(crumbs(m), { "ballast", "Window restoration*" }, "the level kept")
	local after = cards(m)
	for id, c in before do
		same({ after[id].x, after[id].y }, { c.x, c.y }, `{id} stays put`)
	end
	eq(m.model.issues.detail.issue, "lay", "the selection kept")
	eq(m.node(BAR .. "/zoom/pct").text, "125%", "the zoom kept")
	local w2 = fake.world(fake.sources)
	scene(w2)
	local m2 = open(w2, 11, DIR, b.saved).mount
	same(crumbs(m2), { "ballast", "Window restoration*" }, "the level back after a reload")
	eq(m2.node(BAR .. "/zoom/pct").text, "125%", "the zoom back")
	same(cards(m2).lay, cards(m).lay, "the same place")
	w2.finish()
end)

case("another project's pane on the same ids draws its own graph and keeps its own level", function(w)
	scene(w)
	local a, b = open(w, 11, DIR).mount, open(w, 12, DIR2).mount
	toGraph(a)
	toGraph(b)
	a.event(DRAW, "hit", "o\twin")
	same(crumbs(a), { "ballast", "Window restoration*" }, "a opened win")
	same(crumbs(b), { "ballast-2*" }, "b still at its top")
	same(ids(cards(b)), { "win" }, "ballast-2's own win, alone")
	has(texts(b), "Ballast-2's own window issue", "its own title")
end)

case("a larger generated graph: every card of a level drawn once with its own place, and the keys reach them", function(w)
	scene(w, "graph-big")
	local m = open(w, 11, DIR).mount
	toGraph(m)
	same(ids(cards(m)), { "e0", "e1", "e2", "e3", "e4", "e5", "e6", "e7" }, "the eight epics at the top")
	m.event(DRAW, "hit", "o\te3")
	local c = cards(m)
	local n, places = 0, {}
	for id, x in c do
		n += 1
		local p = `{x.x},{x.y}`
		yes(not places[p], `{id} has a place of its own`)
		places[p] = true
	end
	yes(n >= 19, "e3's 19 children and its outside ends")
	eq(#narrow(m), n, "the narrow list has each")
	m.focus(DRAW)
	for _ = 1, 30 do
		m.press("down")
		m.press("right")
	end
	w.flush()
	yes(c[m.model.issues.detail.issue] ~= nil, "the keys stay on this level's cards")
end)
