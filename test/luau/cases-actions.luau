--!strict
-- The selection's actions in the command palette and Keyboard settings. The dashboard's: the block's UI tells the host which
-- of Show tab, Evidence, Open issue and Retry act on its selection (its `acts` event, into kv `actions`); window.luau
-- lists each only while the focused pane is that Roundhouse block and sends the block `palette <id>`, which the host
-- replays as the very send the UI's key or button makes. The sidebar's: its rows' labelled keys, listed only while focus is
-- in that row. FIXTURES `act` is a real towerView answer (cases-actions.fixtures.js); `side` cases-sidebar's.
local fake, FIXTURES = ...
local case, eq, same, yes, has = fake.case, fake.eq, fake.same, fake.yes, fake.has
local decode, encode = fake.jsonDecode, fake.jsonEncode

local ALPHA = "/r/alpha"
local IDS = { "show-tab", "open-evidence", "open-issue", "retry" }
local LABELS = { ["show-tab"] = "Show tab", ["open-evidence"] = "Evidence", ["open-issue"] = "Open issue", retry = "Retry" }
local SES = "shell/body/page/tab/sessions/body/list/running/"
local NEEDS = "shell/body/page/inbox/body/list/"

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

-- The first node under the mount satisfying want (nil: none).
local function findNode(m: any, want: (any) -> boolean): any
	local hit = nil
	local function walk(n: any)
		if not hit and want(n) then
			hit = n
		end
		for _, c in n.children do
			walk(c)
		end
	end
	walk(m.node(""))
	return hit
end

-- The button whose text is label.
local function button(m: any, label: string): any
	return assert(findNode(m, function(n)
		return n.tag == "button" and textOf(n) == label
	end), `no button {label}`)
end

-- Selects session row `id` and opens its inspector (↵).
local function inspect(m: any, id: string)
	m.click(SES .. id)
	m.focus(SES .. id)
	m.press("enter")
end

case("the palette lists a selection's actions only while its Roundhouse block is focused, each one only while it acts there, under its button's label", function(w)
	local m, b = scene(w)
	same(listed(w), {}, "nothing selected")
	m.click(SES .. "run r2")
	same(listed(w), { "show-tab" }, "a working session with a tab and no evidence folder")
	m.click(SES .. "run r1")
	same(listed(w), { "show-tab", "open-evidence" }, "a waiting agent with a tab and an evidence folder")
	for _, id in IDS do
		eq(w.commands[id].title, "Roundhouse: " .. LABELS[id], `{id}'s title`)
		eq(w.commands[id].keys, nil, `{id} claims no chord of its own`)
	end
	inspect(m, "run r1")
	local evidence = button(m, LABELS["open-evidence"])
	eq(evidence.attrs.title, "e", "the inspector's Evidence: the command's label, and its key")
	m.click("shell/body/rail/needs")
	m.click(NEEDS .. "g %2Fr%2Fbeta/ask %2Fr%2Fbeta#q1")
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
	w.focused = 6
	c.mount.click("shell/body/rail/overview")
	same(listed(w), {}, "another block, on the Overview: its own selection's actions")
	w.focused = 5
	same(listed(w), { "open-issue" }, "the first block focused again")
	eq(b.pane, 5, "the first block")
end)

case("a palette choice runs what its button and key run, once each, and leaves a draft being typed as it was", function(w)
	local m = scene(w)
	m.click(SES .. "run r2")
	w.commands["show-tab"].run(w.cx)
	w.advance(300) -- the host's inbox poll applies it
	eq(opened(w, "roundhouse://focus/8"), 1, "Show tab from the palette")
	m.focus(SES .. "run r2")
	m.press("t")
	eq(opened(w, "roundhouse://focus/8"), 2, "t: once more")
	m.press("enter")
	m.click(button(m, "Show tab").key)
	eq(opened(w, "roundhouse://focus/8"), 3, "the inspector's Show tab: once more")
	m.click("shell/body/rail/needs")
	m.click(NEEDS .. "g %2Fr%2Fbeta/ask %2Fr%2Fbeta#q1")
	w.commands["open-issue"].run(w.cx)
	w.advance(300)
	w.flush()
	eq(calls(w, "sh"), 1, "Open issue from the palette: one kata ui")
	same(w.events[#w.events], { pane = 5, open = "roundhouse://browse/http://kata/q1" }, "its web UI opened")
	m.click("shell/body/rail/" .. fake.kitPart(ALPHA))
	m.click("shell/body/page/tabs/sessions")
	-- the waiting agent's answer field holds the keys: typing stays there, and the palette acts beside it
	inspect(m, "run r1")
	local field = assert(findNode(m, function(n)
		return n.tag == "textarea"
	end), "the answer field").key
	m.type(field, "x")
	w.commands["open-evidence"].run(w.cx)
	w.advance(300)
	eq(calls(w, "open"), 1, "Evidence from the palette: one opener")
	w.commands["show-tab"].run(w.cx)
	w.advance(300)
	eq(opened(w, "roundhouse://focus/7"), 1, "Show tab from the palette")
	m.focus(field)
	m.press("enter")
	eq(opened(w, "roundhouse://focus/7"), 1, "↵ in the answer field is typed, not run")
	m.press("e")
	eq(calls(w, "open"), 1, "e is typed too")
	eq(m.node(field).value, "x", "the draft, as typed")
end)

case("a strip asking to stop leaves Show tab beside it; a choice that no longer acts runs nothing and says so; a closed block's actions go", function(w)
	local m = scene(w)
	inspect(m, "run r2")
	m.click(button(m, "Stop session").key)
	yes(findNode(m, function(n)
		return string.find(textOf(n), "Stop a2's session?", 1, true) ~= nil
	end), "Stop session asks")
	same(listed(w), { "show-tab" }, "Show tab still acts on the session")
	m.click("shell/body/rail/needs")
	m.click(NEEDS .. "g %2Fr%2Fbeta/ask %2Fr%2Fbeta#q1")
	same(listed(w), { "open-issue" }, "a question: no tab to show")
	w.events = {}
	w.blocks[5].event({ ev = "action", act = "palette", value = "show-tab" }) -- listed before the selection moved
	eq(opened(w, "roundhouse://focus/8"), 0, "a stale Show tab shows nothing")
	eq(w.toasts[#w.toasts].text, "That action isn't available here now", "and says so")
	w.blocks[5].event({ ev = "action", act = "palette", value = "open-evidence" })
	eq(calls(w, "open"), 0, "an action that doesn't act here runs nothing")
	-- a closed block's actions leave kv `actions`
	w.close(5)
	eq((w.kv.get("actions") or {})["5"], nil, "the closed block's entry")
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
	local m = b.mount
	has(textOf(m.node("")), "Roundhouse isn't connected", "the error card")
	has(textOf(button(m, "Retry")), "Retry", "its Retry")
	w.focused = 5
	m.focus(button(m, "Retry").key)
	m.press("?") -- an event: the UI tells the host what acts now
	m.press("escape")
	same(listed(w), { "retry" }, "Retry listed")
	w.spawnFails = nil
	w.commands.retry.run(w.cx)
	w.advance(300) -- the host's inbox poll applies the palette command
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
