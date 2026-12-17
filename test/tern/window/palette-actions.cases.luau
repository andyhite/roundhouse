--!strict
-- The selection's actions in the command palette and Keyboard settings. The dashboard's: the block's UI tells the host which
-- of Show tab and Retry act on its selection (its `acts` event, into kv `actions`; Show tab is an `open` of an item);
-- tern/window/main.luau lists each only while the focused pane is that Roundhouse block and sends the block `palette <id>`,
-- which the host replays as the very send the UI's key or button makes. The cases send `acts` as the UI does. The sidebar's:
-- its rows' labelled keys, listed only while focus is in that row. FIXTURES `act` is a real towerView answer
-- (palette-actions.fixtures.js); `side` ui/sidebar/sidebar.fixtures.js's.
local fake, FIXTURES = ...
local case, eq, same, yes, has = fake.case, fake.eq, fake.same, fake.yes, fake.has
local decode, encode = fake.jsonDecode, fake.jsonEncode

local ALPHA = "/r/alpha"
local IDS = { "show-tab", "retry" }
local LABELS = { ["show-tab"] = "Show tab", retry = "Retry" }

-- roundhouse's two halves with alpha and beta listed; the block (pane 5, on alpha's Sessions tab) focused and drawn on
-- its first answer `act`; alpha's agents' tabs (panes 7 and 8) open. The OS opener and `kata ui` answer as they would.
-- Returns its mount and the block.
local function scene(w: any): (any, any)
	w.respond(function(call)
		if table.find(call.argv, "--dry-run") then
			return { status = 1, stdout = '{"error":"no preview here"}' }
		elseif table.find(call.argv, "supervise") then
			return { status = 0, stdout = '{"projects":[]}' }
		elseif call.argv[1] == "open" then
			return { status = 0 }
		elseif call.argv[1] == "sh" and table.find(call.argv, "ui") then
			return { status = 0, stdout = '{"url":"http://kata/' .. call.argv[#call.argv] .. '"}' }
		end
		return nil
	end)
	w.kv.set("projects", { { path = ALPHA }, { path = "/r/beta" } })
	w.kv.set("dashboard", { entry = ALPHA, tab = "sessions", rail = 2400 })
	w.load("host")
	w.load("window")
	table.insert(w.panes, 7)
	table.insert(w.panes, 8)
	local b = w.open(5)
	w.flush()
	w.say(w.children[1], FIXTURES.act)
	w.focused = 5
	return b.mount, b
end

-- The dashboard commands the palette lists now, in IDS' order.
local function listed(w: any): { string }
	local out = {}
	for _, id in IDS do
		if w.commands[id].available(w.cx) then
			table.insert(out, id)
		end
	end
	return out
end

-- How many times the block opened url.
local function opened(w: any, url: string): number
	local n = 0
	for _, e in w.events do
		n += if e.open == url then 1 else 0
	end
	return n
end

local function calls(w: any, first: string): number
	local n = 0
	for _, c in w.calls do
		n += if c.argv[1] == first then 1 else 0
	end
	return n
end

-- The `acts` event as the UI sends it: Show tab acts on session row r2 (when shown), Retry (when retry).
local function publish(b: any, shown: boolean, retry: boolean)
	local rev = b.mount.model.rev
	local acts: any = {}
	if shown then
		acts["show-tab"] = { ev = "open", value = `{rev}\nitem\nrun r2` }
	end
	if retry then
		acts.retry = { ev = "retry", value = `{rev}` }
	end
	acts["open-evidence"] = { ev = "evidence", value = "x" } -- not an action the dashboard has now: kept out
	b.event({ ev = "acts", value = encode(acts) })
end

case("the palette lists the actions the focused Roundhouse block's selection says act, only those the dashboard has, under their labels", function(w)
	local _, b = scene(w)
	same(listed(w), {}, "nothing published")
	publish(b, true, false)
	same(listed(w), { "show-tab" }, "a working session with a tab")
	publish(b, true, true)
	same(listed(w), { "show-tab", "retry" }, "and Retry")
	for _, id in IDS do
		eq(w.commands[id].title, "Roundhouse: " .. LABELS[id], `{id}'s title`)
		eq(w.commands[id].keys, nil, `{id} claims no chord of its own`)
	end
	yes(w.commands["open-evidence"] == nil and w.commands["open-issue"] == nil, "no Evidence or Open issue command: the Project block has them")
	publish(b, false, false)
	same(listed(w), {}, "the selection gone")
	publish(b, true, false)
	-- focus elsewhere: an unrelated pane, no pane, a Roundhouse block that isn't this one's
	w.paneInfo[9] = { pane = 9, program = "zsh" }
	w.focused = 9
	same(listed(w), {}, "an unrelated pane focused")
	w.commands["show-tab"].run(w.cx)
	eq(w.toasts[#w.toasts].text, "Show tab isn't available here", "a command run anyway says so")
	w.focused = nil
	same(listed(w), {}, "nothing focused")
	w.open(6)
	w.focused = 6
	same(listed(w), {}, "another block: its own selection's actions")
	w.focused = 5
	same(listed(w), { "show-tab" }, "the first block focused again")
end)

case("a palette choice runs what its button and key run: the very send, with its rev checked", function(w)
	local _, b = scene(w)
	publish(b, true, false)
	w.commands["show-tab"].run(w.cx)
	w.advance(300) -- the host's inbox poll applies it
	eq(opened(w, "roundhouse://focus/8"), 1, "Show tab from the palette")
	b.event({ ev = "open", value = `{b.mount.model.rev}\nitem\nrun r2` })
	eq(opened(w, "roundhouse://focus/8"), 2, "the UI's own send: once more")
	b.event({ ev = "open", value = `{b.mount.model.rev + 1}\nitem\nrun r2` })
	eq(opened(w, "roundhouse://focus/8"), 2, "a send from a model since replaced shows nothing")
	eq(w.toasts[#w.toasts].text, "That changed before your click", "and says so")
end)

case("a choice that no longer acts runs nothing and says so; a closed block's actions go", function(w)
	local _, b = scene(w)
	publish(b, true, false)
	publish(b, false, false) -- the selection moved
	w.events = {}
	w.blocks[5].event({ ev = "action", act = "palette", value = "show-tab" }) -- listed before the selection moved
	eq(opened(w, "roundhouse://focus/8"), 0, "a stale Show tab shows nothing")
	eq(w.toasts[#w.toasts].text, "That action isn't available here now", "and says so")
	publish(b, true, false)
	-- a closed block's actions leave kv `actions`
	w.close(5)
	eq((w.kv.get("actions") or {})["5"], nil, "the closed block's entry")
end)

case("the error card's Retry is in the palette while the UI says it shows, and starts the watcher again as r does", function(w)
	w.spawnFails = function(_argv)
		return "Argument list too long (os error 7)"
	end
	w.respond(function(call)
		return if table.find(call.argv, "--outage") then { status = 1, stderr = "no snapshot" } else nil
	end)
	w.kv.set("projects", { { path = "/r/x" } })
	w.load("host")
	w.load("window")
	w.flush()
	local b = w.open(5)
	w.flush()
	eq(b.mount.model.state, "missing", "no answer: the error card")
	w.focused = 5
	publish(b, false, true)
	same(listed(w), { "retry" }, "Retry listed")
	w.spawnFails = nil
	w.commands.retry.run(w.cx)
	w.advance(300) -- the host's inbox poll applies the palette command
	w.flush()
	eq(#w.children, 1, "the watcher started at once")
end)

-- ---- the sidebar's rows

local function sidebar(w: any): any
	w.kv.set("summary", { at = fake.EPOCH, sidebar = decode(FIXTURES.side).sidebar })
	w.kv.set("shown", true)
	w.load("window")
	w.flush()
	return w.mounts.roundhouse
end

-- The key of the sidebar row button whose text holds want.
local function rowKey(m: any, want: string): string
	local found: string? = nil
	local function walk(n: any)
		if n.classes == "rhs-go" and not found then
			local parts = {}
			local function text(x: any)
				if x.text ~= "" then
					table.insert(parts, x.text)
				end
				for _, c in x.children do
					text(c)
				end
			end
			text(n)
			if string.find(table.concat(parts, " "), want, 1, true) then
				found = n.key
			end
		end
		for _, c in n.children do
			walk(c)
		end
	end
	walk(m.node(""))
	return assert(found, `no row holds {want}`)
end

local function labels(m: any): { string }
	local out = {}
	for _, p in m.palette() do
		table.insert(out, `{p.category}: {p.label} ({p.chord})`)
	end
	return out
end

case("a sidebar row's actions are in the palette, with their keys, only while focus is in that row; choosing one sends what its button does", function(w)
	w.tabOf[7] = 3
	local m = sidebar(w)
	same(labels(m), {}, "focus outside the sidebar")
	eq(m.press("t"), false, "t outside the sidebar")
	local agent = rowKey(m, "a1 looks")
	m.focus(agent)
	same(labels(m), { "Roundhouse: Show in the dashboard (d)", "Roundhouse: Show tab (t)" }, "an item with a tab")
	m.choose("Show tab")
	eq(w.focused, 7, "Show tab from the palette shows its tab")
	same(m.sent[#m.sent], { key = string.sub(agent, 1, #agent - 3), ev = "open", value = "item run r1" }, "what its row's button sends")
	local sent = #m.sent
	m.press("t")
	eq(#m.sent, sent + 1, "t: once")
	m.choose("Show in the dashboard")
	same(w.newBlocks[1], { kind = "roundhouse.loops", args = { "item", "run r1" }, how = "beside" }, "its dashboard selection")
	m.focus(rowKey(m, "q1 Which"))
	same(labels(m), { "Roundhouse: Show in the dashboard (d)" }, "an item with no tab")
	eq(m.press("t"), false, "no t there")
	-- projects are listed by the status bar's popover, not the panel
	w.mounts["roundhouse-indicator"].click("ind")
	local pop = w.mounts["roundhouse-popover"]
	pop.focus(rowKey(pop, "alpha 1"))
	same(labels(pop), { "Roundhouse: Show in the dashboard (d)" }, "a project")
	pop.choose("Show in the dashboard")
	same(w.newBlocks[#w.newBlocks].args, { "project", ALPHA }, "its page")
	-- the row's tab gone from the summary: its Show tab goes with it
	local summary = decode(FIXTURES.side).sidebar
	for _, g in summary.groups do
		for _, x in g.needs do
			x.pane = nil
		end
	end
	w.kv.set("summary", { at = fake.EPOCH + w.now // 1000, sidebar = summary })
	w.advance(2000)
	m.focus(agent)
	same(labels(m), { "Roundhouse: Show in the dashboard (d)" }, "the item, its tab gone")
	m.focused = nil
	same(labels(m), {}, "focus in another pane")
end)
