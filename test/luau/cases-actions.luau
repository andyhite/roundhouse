--!strict
-- The selection's actions in the command palette and Keyboard settings. The dashboard's: window.luau's Show tab,
-- Evidence, Open issue and Retry, listed only while the focused pane is a Roundhouse block whose selection (or error
-- card) they act on, and run there as its buttons' events. The sidebar's: its rows' labelled keys, listed only while
-- focus is in that row. FIXTURES `act` is a real towerView answer (cases-actions.fixtures.js); `side` cases-sidebar's.
local fake, FIXTURES = ...
local case, eq, same, yes, has = fake.case, fake.eq, fake.same, fake.yes, fake.has
local decode, encode = fake.jsonDecode, fake.jsonEncode

local ALPHA = "/r/alpha"
local IDS = { "show-tab", "open-evidence", "open-issue", "retry" }
local LABELS = { ["show-tab"] = "Show tab", ["open-evidence"] = "Evidence", ["open-issue"] = "Open issue", retry = "Retry" }

-- The window's events reach the block as Tern delivers them, the block drawn after each (as cx:render asks).
local function deliver(w: any, b: any)
	rawset(w.cx.session, "event", function(_self: any, pane: number, ev: any)
		table.insert(w.events, { pane = pane, ev = ev })
		if pane == b.pane then
			b.event(ev)
			b.view()
		end
	end)
end

-- roundhouse's two halves with alpha and beta listed; a block in pane 5, focused, drawn on its first answer `act`. The
-- OS opener and `kata ui` answer as they would.
local function scene(w: any): any
	w.respond(function(call)
		if table.find(call.argv, "--dry-run") then
			return { status = 1, stdout = '{"error":"no preview here"}' }
		elseif call.argv[1] == "open" then
			return { status = 0 }
		elseif call.argv[1] == "sh" and table.find(call.argv, "ui") then
			return { status = 0, stdout = '{"url":"http://kata/' .. call.argv[#call.argv] .. '"}' }
		end
		return nil
	end)
	w.kv.set("projects", { { path = ALPHA }, { path = "/r/beta" } })
	w.load("host")
	w.load("window")
	local b = w.open(5)
	w.flush()
	w.say(w.children[1], FIXTURES.act)
	deliver(w, b)
	w.focused = 5
	b.view()
	return b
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

local function select(b: any, id: string)
	b.event({ ev = "action", act = "item", value = id })
	b.view()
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

-- The button keyed key in the block's view (main or layer).
local function button(b: any, key: string): any
	local v = b.view()
	return fake.find(v.layer, "button", key) or fake.find(v.main, "button", key)
end

case("the palette lists a selection's actions only while its Roundhouse block is focused, each one only while it acts there, under its button's label", function(w)
	local b = scene(w)
	same(listed(w), {}, "nothing selected")
	select(b, "run r2")
	same(listed(w), { "show-tab", "open-issue" }, "a working session with a tab and no evidence folder")
	select(b, "run r1")
	same(listed(w), { "show-tab", "open-evidence", "open-issue" }, "a waiting agent with a tab and an evidence folder")
	for _, id in IDS do
		eq(w.commands[id].title, "Roundhouse: " .. LABELS[id], `{id}'s title`)
		eq(w.commands[id].keys, nil, `{id} claims no chord of its own`)
	end
	select(b, "run r2")
	eq(button(b, "evidence").p.text, LABELS["open-evidence"], "the session sheet's Evidence: the command's label")
	same(button(b, "evidence").p.keys, { "e" }, "and its key")
	select(b, "ask /r/beta#q1")
	same(listed(w), { "open-issue" }, "a question: no tab, no evidence folder")
	-- focus elsewhere: an unrelated pane, no pane, a Roundhouse block that isn't this one's
	w.paneInfo[9] = { pane = 9, program = "zsh" }
	w.focused = 9
	same(listed(w), {}, "an unrelated pane focused")
	w.commands["open-issue"].run(w.cx)
	eq(w.toasts[#w.toasts].text, "Open issue isn't available here", "a command run anyway says so")
	eq(calls(w, "sh"), 0, "and runs nothing")
	w.focused = nil
	same(listed(w), {}, "nothing focused")
	local c = w.open(6)
	b.view()
	w.focused = 6
	c.view()
	same(listed(w), {}, "another block, nothing selected in it")
	w.focused = 5
	same(listed(w), { "open-issue" }, "the first block focused again")
end)

case("a palette choice runs what its button and key run, once each, and leaves a draft being typed as it was", function(w)
	local b = scene(w)
	select(b, "run r2")
	w.commands["show-tab"].run(w.cx)
	eq(opened(w, "roundhouse://focus/8"), 1, "Show tab from the palette")
	b.key("enter")
	eq(opened(w, "roundhouse://focus/8"), 2, "↵: once more")
	b.press("layer", "reveal")
	eq(opened(w, "roundhouse://focus/8"), 3, "Show tab: once more")
	w.commands["open-issue"].run(w.cx)
	w.flush()
	eq(calls(w, "sh"), 1, "Open issue from the palette: one kata ui")
	same(w.events[#w.events], { pane = 5, open = "roundhouse://browse/http://kata/a2" }, "its web UI opened")
	-- the waiting agent's answer field holds the keys: typing stays there, and the palette acts beside it
	select(b, "run r1")
	b.key("x", "x")
	w.commands["open-evidence"].run(w.cx)
	eq(calls(w, "open"), 1, "Evidence from the palette: one opener")
	w.commands["show-tab"].run(w.cx)
	eq(opened(w, "roundhouse://focus/7"), 1, "Show tab from the palette")
	b.key("enter")
	eq(opened(w, "roundhouse://focus/7"), 1, "↵ in the answer field is typed, not run")
	b.key("e", "e")
	eq(calls(w, "open"), 1, "e is typed too")
	eq(b.state.drafts["run r1"], "x\ne", "the draft, as typed")
end)

case("a confirm modal hides the selection's actions; a stale choice runs nothing; a closed block's actions go", function(w)
	local b = scene(w)
	select(b, "run r2")
	b.press("layer", "stop-session")
	b.view()
	yes(b.state.confirm, "Stop session asks")
	same(listed(w), {}, "nothing while it asks")
	b.event({ ev = "action", act = "palette", value = "show-tab" }) -- listed before it opened
	eq(opened(w, "roundhouse://focus/8"), 0, "a stale Show tab shows nothing")
	eq(w.toasts[#w.toasts].text, "That action isn't available here now", "and says so")
	yes(b.state.confirm, "the modal still asks")
	b.key("escape")
	b.view()
	same(listed(w), { "show-tab", "open-issue" }, "listed again once it's cancelled")
	b.event({ ev = "action", act = "palette", value = "open-evidence" }) -- r2 has no evidence folder
	eq(calls(w, "open"), 0, "an action that doesn't act here runs nothing")
	-- a closed block's actions leave kv `actions`
	w.panes = {}
	w.say(w.children[1], FIXTURES.act)
	eq((w.kv.get("actions") or {})["5"], nil, "the closed block's entry")
end)

-- The selection's actions the ? card lists, by id, in its order.
local function hinted(b: any): { string }
	local out = {}
	local dock = b.view().dock
	local seg = dock and fake.find(dock, "seg", "keys")
	local spans = if seg then seg.p.hovercard.p.spans else {}
	for i = 2, #spans, 2 do
		local what = (string.gsub(spans[i].t, "^%s*(.-)%s*$", "%1"))
		for _, id in IDS do
			if LABELS[id] == what then
				table.insert(out, id)
			end
		end
	end
	return out
end

case("the ? card lists the palette's actions, under the same labels and the same conditions", function(w)
	local b = scene(w)
	same(hinted(b), listed(w), "nothing selected")
	select(b, "run r2")
	same(hinted(b), listed(w), "a working session")
	same(hinted(b), { "show-tab", "open-issue" }, "no Evidence where there's no evidence folder")
	has(fake.text(b.view().dock), "Show tab", "Show tab's label")
	select(b, "run r1")
	same(hinted(b), {}, "an open answer field takes ↵ and e as typing: the card lists its own keys")
	select(b, "ask /r/beta#q1")
	same(hinted(b), {}, "a question's reply field too")
end)

case("the error card's Retry is in the palette while it shows, and starts the watcher again as r does", function(w)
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
	deliver(w, b)
	w.focused = 5
	has(b.text("main"), "Can't read the loops", "the error card")
	eq(button(b, "end").p.text, "Retry", "its Retry")
	same(listed(w), { "retry" }, "Retry listed")
	w.spawnFails = nil
	w.commands.retry.run(w.cx)
	w.flush()
	eq(#w.children, 1, "the watcher started at once")
end)

-- ---- the sidebar's rows

local SIDEBAR = "roundhouse-sidebar"
local FILE = "/state/plugin-data/roundhouse/sidebar.json"

local function sidebar(w: any): any
	w.files[FILE] = encode({ at = fake.EPOCH, sidebar = decode(FIXTURES.side).sidebar })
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
	local agent = rowKey(m, "agent asks a1")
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
	m.focus(rowKey(m, "question q1"))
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
	w.files[FILE] = encode({ at = fake.EPOCH + w.now // 1000, sidebar = summary })
	w.advance(2000)
	m.focus(agent)
	same(labels(m), { "Roundhouse: Show in the dashboard (d)" }, "the item, its tab gone")
	m.focused = nil
	same(labels(m), {}, "focus in another pane")
end, SIDEBAR)
