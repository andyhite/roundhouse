--!strict
-- The views cases on the fake SDK (test/luau/fake-tern.luau): what the block shows for a tower answer and what its
-- dialogs, buttons and keys run: Add project and Set up, the two modes, same-named projects, a kv the plugin can't
-- use, a proposal's Approve and Reject, a question's options and replies, Unblock with agent, a source's Sync now and a
-- mirror's Plan with agent. Their fixtures are cases-views.fixtures.js (towerView answers). Every case name starts with "views:".
local fake, FIXTURES = ...
local case, eq, same, yes, has, lacks = fake.case, fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local find, decode, encode = fake.find, fake.jsonDecode, fake.jsonEncode

local BIN = "/plugin/bin/roundhouse"
local PLUGIN = "/plugin"

-- ---------------------------------------------------------------- helpers

-- What a process.run call ran: `bun BIN <want>` in cwd, with its deadline when given.
local function ran(call: any, want: { string }, cwd: string, what: string, timeout: number?)
	same({ table.unpack(call.argv, 1, 2) }, { "bun", BIN }, `{what}'s program`)
	same({ table.unpack(call.argv, 3) }, want, `{what}'s arguments`)
	eq(call.cwd, cwd, `{what}'s directory`)
	if timeout then
		eq(call.timeout, timeout, `{what}'s deadline`)
	end
end

-- The host half loaded with `projects` in kv, a block open in pane 5 and its watcher started, which answers
-- `fixture` (a towerView answer) when given. A running loop's preview (`roundhouse --dry-run --json`) is answered
-- by `preview` when it returns a reply, else with an error: most cases aren't about it.
local function scene(w: any, projects: { any }, fixture: string?, preview: ((any) -> any?)?): (any, any)
	w.respond(function(call)
		if table.find(call.argv, "--dry-run") then
			return (if preview then preview(call) else nil) or { status = 1, stdout = '{"error":"no preview here"}' }
		end
		return nil
	end)
	w.kv.set("projects", projects)
	w.load("host")
	local b = w.open(5)
	w.flush() -- the watcher starts on the next tick
	eq(#w.children, 1, "watchers started")
	local watcher = w.children[1]
	if fixture then
		w.say(watcher, FIXTURES[fixture])
	end
	return b, watcher
end

local function pick(b: any, id: string)
	b.event({ ev = "select", item = id })
end
local function tab(b: any, id: string)
	b.event({ ev = "select", id = "main.frame.page.nav", item = id })
end

-- Types text into whatever the block takes keys for (an overlay's field, a reply draft), one key a character.
local function typeText(b: any, text: string)
	for _, c in utf8.codes(text) do
		local ch = utf8.char(c)
		b.key(ch, ch)
	end
end

-- ⌘↵, which b.key can't send.
local function chord(w: any, b: any, name: string): boolean?
	return w.blockDefs.loops.key(b.state, { name = name, text = nil, ctrl = false, alt = false, shift = false, meta = true }, b.cx)
end

local function lastCall(w: any): any
	return w.calls[#w.calls]
end

-- Answers a pending call with a process result and lets the plugin handle it.
local function answer(w: any, call: any, status: number, stdout: string?, stderr: string?)
	w.reply(call, { status = status, stdout = stdout, stderr = stderr })
	w.flush()
end

local function kvPaths(w: any): { string }
	local out = {}
	for _, p in w.kv.get("projects") do
		table.insert(out, p.path)
	end
	return out
end

local function lastToast(w: any): any
	return w.toasts[#w.toasts]
end

local function trim(s: string): string
	return (string.gsub(s, "^%s*(.-)%s*$", "%1"))
end

-- A table cell as drawn: a string, a {dot, text}, a badge or a list of spans, as one string.
local function flat(c: any): string
	if type(c) == "string" then
		return c
	elseif type(c) ~= "table" then
		return ""
	elseif type(c.t) == "string" then
		return c.t
	elseif c.text ~= nil then
		return flat(c.text)
	elseif c.badge ~= nil then
		return flat(c.badge.text)
	end
	local out = {}
	for _, x in c do
		table.insert(out, flat(x))
	end
	return table.concat(out)
end

-- A project's row in the Overview's table: each cell trimmed.
local function projectCells(s: any): { string }
	local out = {}
	for _, c in s.row.cells do
		table.insert(out, trim(flat(c)))
	end
	return out
end

-- The first node of `kind` (any key) under node.
local function ofKind(node: any, kind: string): any?
	if type(node) ~= "table" then
		return nil
	elseif node.k == kind then
		return node
	end
	for _, c in (if type(node.c) == "table" then node.c else {}) do
		local hit = ofKind(c, kind)
		if hit then
			return hit
		end
	end
	return nil
end

-- The selected item's reply, answer or reason field: its editor node.
local function editor(b: any): any
	local ed = ofKind(b.view().main, "editor")
	yes(ed, "no editor in the card")
	return ed
end
-- The props of the button keyed `key` (reply, approve, reject …) as drawn now; nil when there's none.
local function act(b: any, key: string): any?
	local x = find(b.view().main, "button", key)
	return x and x.p
end

-- The inbox's list (the Needs you page's), whose events name it and its items by their row ids.
local INBOX = "main.frame.page.needs.split.items.list"
-- The ids of the inbox items drawn for dir, in order, as the block hides the answered ones.
local function needIds(b: any, dir: string): { string }
	local l = find(b.view().main, "list", "list")
	local dirs = {}
	for _, r in b.state.data.needs do
		dirs[r.id] = r.dir
	end
	local ids = {}
	for _, it in (if l then l.c else {}) do
		if dirs[it.p.key] == dir then
			table.insert(ids, it.p.key)
		end
	end
	return ids
end
-- A click on the inbox item for row id.
local function selectItem(b: any, id: string)
	b.event({ ev = "select", id = INBOX, item = `{INBOX}.{id}` })
end
-- The list's selected item's row id, nil for none.
local function selectedItem(b: any): string?
	local l = find(b.view().main, "list", "list")
	local sel = l and l.p.selected
	return if sel then string.sub(sel, #INBOX + 2) else nil
end

-- The window half's palette command "Go to project", run from a window whose focused pane (9) reports `cwd` and has
-- b's block in a tab of its session; the block gets the event the command sends. Returns the pane the command focused.
local function openProjectFrom(w: any, b: any, cwd: string): number?
	w.tabOf[b.pane] = 1
	w.sessionList[1].tabs = { 1 }
	local focused: number? = nil
	rawset(w.cx.session, "focused", function(_self: any)
		return 9
	end)
	rawset(w.cx.session, "pane", function(_self: any, pane: number)
		return { pane = pane, cwd = cwd }
	end)
	rawset(w.cx.session, "panes", function(_self: any)
		return { { pane = b.pane, block = "roundhouse.loops" } }
	end)
	rawset(w.cx.session, "event", function(_self: any, pane: number, ev: any)
		table.insert(w.events, { pane = pane, ev = ev })
		b.event(ev)
	end)
	rawset(w.cx, "layout", {
		focus = function(_self: any, pane: number)
			focused = pane
		end,
	})
	w.commands["open-project"].run(w.cx)
	return focused
end

-- ---------------------------------------------------------------- Add project and Set up (dialogs)

local KEYS1 = { path = "/r/keys1", name = "keys1", group = "kata projects", detail = "/r/keys1" }
local KEYS2 = { path = "/r/keys2", name = "keys2", group = "kata projects", detail = "/r/keys2" }

-- Presses Add project and answers `roundhouse project candidates` with items; `listed` is what it must be handed.
local function openAdd(w: any, b: any, items: { any }, listed: { string })
	b.press("main", "add-project")
	local want = { "project", "candidates" }
	for _, d in listed do
		table.insert(want, "--listed")
		table.insert(want, d)
	end
	ran(lastCall(w), want, PLUGIN, "the candidates listing", 20000)
	answer(w, lastCall(w), 0, encode({ items = items }))
end

local function selectedRow(b: any): string
	local list = find(b.view().layer, "list", "list")
	yes(list, "no list in the overlay")
	return list.p.selected
end

local function fieldText(b: any): string
	local input = find(b.view().layer, "input", "field")
	yes(input, "no field in the overlay")
	return input.p.text
end

case("views: Add project's ↓ ↓ ↑ moves the selection to the second row, and ↵ adds that project", function(w)
	local b, watcher = scene(w, { { path = "/r/keys3" } }, "views_unset")
	openAdd(w, b, { KEYS1, KEYS2 }, { "/r/keys3" })
	local layer = b.text("layer")
	for _, t in { "keys1", "keys2", "Other folder…" } do
		has(layer, t, "the picker's rows")
	end
	eq(selectedRow(b), "layer.ask.list.i1", "the first row selected")
	b.key("down")
	b.key("down")
	eq(selectedRow(b), "layer.ask.list.i3", "Other folder… selected after two ↓")
	b.key("up")
	eq(selectedRow(b), "layer.ask.list.i2", "keys2 selected after ↑")
	b.key("enter")
	ran(lastCall(w), { "project", "add", "/r/keys2" }, PLUGIN, "the add", 60000)
	answer(w, lastCall(w), 0, encode({ path = "/r/keys2", name = "keys2" }))
	same(kvPaths(w), { "/r/keys3", "/r/keys2" }, "the listed projects")
	same(lastToast(w), { level = "success", text = "Added keys2", sub = "/r/keys2" }, "the toast")
	same(decode(watcher.writes[#watcher.writes]).args, { "--agents", "{}", "--asked", "{}", "--project", "/r/keys3", "--project", "/r/keys2" }, "the watcher's inputs once it's listed")
	eq(b.text("layer"), "", "the overlay once it's added")
end)

case("views: typing in Add project's filter selects the first row again, and ↵ adds it, not Other folder…", function(w)
	local b = scene(w, { { path = "/r/keys3" }, { path = "/r/keys2" } }, "views_unset")
	openAdd(w, b, { KEYS1 }, { "/r/keys3", "/r/keys2" })
	b.key("down")
	eq(selectedRow(b), "layer.ask.list.i2", "Other folder… selected after ↓")
	b.key("k", "k")
	eq(fieldText(b), "k", "the filter")
	eq(selectedRow(b), "layer.ask.list.i1", "keys1 selected again after typing")
	b.key("enter")
	ran(lastCall(w), { "project", "add", "/r/keys1" }, PLUGIN, "the add", 60000)
	answer(w, lastCall(w), 0, encode({ path = "/r/keys1", name = "keys1" }))
	same(kvPaths(w), { "/r/keys3", "/r/keys2", "/r/keys1" }, "the listed projects")
	lacks(b.text("layer"), "Full path of the project's checkout", "Other folder…'s path field")
	eq(b.text("layer"), "", "the overlay")
end)

case("views: Set up's field starts at the suggested check, ⌫ edits it, ↵ with none runs nothing, and ↵ with one runs project setup and lists what it wrote", function(w)
	local b, watcher = scene(w, { { path = "/r/keys3" } }, "views_unset")
	pick(b, "project /r/keys3")
	b.press("main", "setup")
	has(b.text("layer"), "Set up keys3", "the overlay's head")
	eq(fieldText(b), "scripts/check", "the suggested check")
	eq(find(b.view().layer, "button", "ok").p.disabled, nil, "Set up with a check")
	for _ = 1, 5 do
		b.key("backspace")
	end
	eq(fieldText(b), "scripts/", "the check cut by 5 ⌫")
	for _ = 1, 8 do
		b.key("backspace")
	end
	eq(fieldText(b), "", "the check cut to nothing")
	eq(find(b.view().layer, "button", "ok").p.disabled, "Type a check command first", "Set up with no check")
	b.key("enter")
	eq(#w.callsWith("setup"), 0, "setup runs with no check")
	typeText(b, "true")
	eq(fieldText(b), "true", "the field, typed in after ↵ with none")
	eq(#w.callsWith("setup"), 0, "setup runs before ↵")
	local before = #watcher.writes
	b.key("enter")
	ran(lastCall(w), { "project", "setup", "/r/keys3", "--check", "true" }, PLUGIN, "the setup", 90000)
	eq(b.text("layer"), "", "the overlay once it runs")
	has(b.text("main"), "Running roundhouse init…", "the card while init runs")
	answer(w, lastCall(w), 0, '{"ok":true,"wrote":[".roundhouse.json"],"output":"","error":null}')
	local main = b.text("main")
	for _, t in { "roundhouse init wrote:", ".roundhouse.json", "Commit them on a branch and merge it to main", "Dismiss" } do
		has(main, t, "the card after init")
	end
	yes(#watcher.writes > before, "the watcher asked again after init")
end)

case("views: a typed path that isn't a repo's checkout toasts why and lists nothing", function(w)
	local b = scene(w, { { path = "/r/keys3" } }, "views_unset")
	openAdd(w, b, {}, { "/r/keys3" })
	b.click("pick=1") -- Other folder…, the only row
	has(b.text("layer"), "Full path of the project's checkout", "the path field")
	typeText(b, "/home/u/not-a-repo")
	b.key("enter")
	ran(lastCall(w), { "project", "add", "/home/u/not-a-repo" }, PLUGIN, "the add", 60000)
	answer(w, lastCall(w), 1, '{"error":"/home/u/not-a-repo isn\'t in a git repository with a checkout."}')
	same(lastToast(w), { level = "error", text = "Can't add that project", sub = "/home/u/not-a-repo isn't in a git repository with a checkout." }, "the toast")
	same(kvPaths(w), { "/r/keys3" }, "the listed projects")
end)

-- ---------------------------------------------------------------- notices

case("views: notices new in the same poll share one toast that names each", function(w)
	local _, watcher = scene(w, { { path = "/r/toasty" } }, "views_toasty_quiet")
	eq(#w.toasts, 0, "toasts on the first answer")
	w.say(watcher, FIXTURES.views_toasty_alerts)
	eq(#w.toasts, 1, "toasts for the two alerts")
	local t = lastToast(w)
	has(t.text, "toasty: t1 is blocked: its tab is gone", "the toast")
	has(t.text, "toasty: t2 looks stuck", "the toast")
end)

-- ---------------------------------------------------------------- the two modes

local MODES = { { path = "/r/pma" }, { path = "/r/pmb" }, { path = "/r/pmc" } }

-- The ids of the items in a project card's loop menu.
local function menuItems(b: any, dir: string): { [string]: boolean }
	local menu = find(b.view().main, "menu", "loop-menu " .. dir)
	yes(menu, `no loop menu for {dir}`)
	local ids = {}
	for _, it in menu.p.items or {} do
		if type(it) == "table" then
			ids[it.id] = true
		end
	end
	return ids
end

case("views: the Overview lists each project once with its counts and controls", function(w)
	local b = scene(w, MODES, "views_modes")
	local rows = {}
	for _, s in b.state.data.sections do
		table.insert(rows, projectCells(s))
	end
	local names = { "pma", "pmb", "pmc" }
	eq(#rows, 3, "projects listed")
	for i, name in names do
		eq(#rows[i], 7, `{name}'s cells (with Check)`)
		eq(rows[i][1], name, "the first cell")
	end
	same({ rows[1][2], rows[2][2], rows[3][2] }, { "running", "running", "stopped" }, "the States")
	same({ rows[1][3], rows[1][4] }, { "2", "1" }, "pma's Sessions and Queue")
	same({ rows[2][3], rows[2][4] }, { "1", "1" }, "pmb's Sessions and Queue")
	local main = b.text("main")
	for _, name in names do
		local n = 0
		for _, r in rows do
			if r[1] == name then
				n += 1
			end
		end
		eq(n, 1, `{name}'s rows`)
	end
	for _, l in { "Start all", "Stop all", "Restart all" } do
		has(main, l, "the head's buttons")
	end
	-- a row's card menu has its loop controls: a running loop's, a stopped one's
	pick(b, "project /r/pma")
	local pma = menuItems(b, "/r/pma")
	for _, key in { "pause", "stop", "open" } do
		yes(pma[key], `pma's {key} menu item`)
	end
	pick(b, "project /r/pmc")
	yes(find(b.view().main, "button", "start"), "pmc's Start button")
	eq(menuItems(b, "/r/pmc").pause, nil, "pmc's Pause menu item")
	-- Needs you: both projects' items under their headings, and the title counts them
	tab(b, "needs")
	main = b.text("main")
	has(main, "pma", "the Needs you heading")
	has(main, "pmb", "the Needs you heading")
	local total = tonumber(string.match(w.blockDefs.loops.title(b.state), "(%d+) need you"))
	eq(total, (tonumber(rows[1][6]) :: number) + (tonumber(rows[2][6]) :: number), "the title's needs-you count")
end)

local function tabCount(b: any, id: string): string?
	local nav = find(b.view().main, "tabs", "nav")
	yes(nav, "no tabs")
	for _, it in nav.p.items do
		if it.id == id then
			return string.match(it.label, "(%d+)$")
		end
	end
	return nil
end

case("views: a project's mode shows only its rows, its tab counts equal the Overview row's, and Esc gives the rail the keys, whose Overview entry returns", function(w)
	local b = scene(w, MODES, "views_modes")
	local pma = projectCells(b.state.data.sections[1])
	pick(b, "project /r/pma")
	b.key("enter")
	for _, key in { "pause", "stop" } do
		yes(find(b.view().main, "button", key), `project mode's {key} button`)
	end
	eq(find(b.view().main, "button", "back"), nil, "no back button: the way back is the rail")
	eq(find(b.view().main, "breadcrumb", "trail"), nil, "no trail")
	local title = find(b.view().main, "row", "title")
	yes(title, "project mode's title row")
	eq(find(title, "text", "name").p.spans[1].t, "pma", "its name")
	eq(find(b.view().main, "button", "open"), nil, "project mode's Open button")
	has(b.text("main"), "pma", "the head")
	local mine = {
		{ "sessions", pma[3], "xa1 session" },
		{ "needs", pma[6], "xa5 stuck session" },
		{ "issues", nil, "No open issues" },
		{ "sessions", nil, "xa2" }, -- Recent, under the running rows
		{ "feed", nil, "xa feed entry" },
	}
	for _, v in mine do
		tab(b, v[1] :: string)
		local text = b.text("main")
		has(text, v[3] :: string, `the {v[1]} rows`)
		lacks(text, "xb", `the {v[1]} rows`)
		if v[2] then
			eq(tabCount(b, v[1] :: string), v[2], `the {v[1]} tab's count`)
		end
	end
	-- the title still counts every project's needs
	has(w.blockDefs.loops.title(b.state), "3 need you", "the title in a project's mode")
	eq(b.key("escape"), true, "Esc taken")
	eq(b.state.railFocus, true, "Esc gives the rail the keys")
	eq(b.state.scope, "/r/pma", "Esc doesn't leave the project")
	b.event({ ev = "select", id = "main.frame.rail.places", item = "main.frame.rail.places.overview" })
	eq(b.state.scope, "all", "the rail's Overview entry")
	eq(find(b.view().main, "tabs", "nav"), nil, "no tabs strip in the Overview")
	yes(menuItems(b, "/r/pma").pause, "the Overview: pma's card offers its Pause")
	eq(b.state.sel, nil, "no card selected")
end)

case("views: selecting the rail's Overview entry goes back to the Overview with nothing selected; the project's own entry does nothing new", function(w)
	local b = scene(w, MODES, "views_modes")
	pick(b, "project /r/pma")
	b.key("enter")
	local places, projects = "main.frame.rail.places", "main.frame.rail.projects"
	b.event({ ev = "select", id = projects, item = projects .. "./r/pma" })
	eq(b.state.scope, "/r/pma", "still the project's mode after its own entry")
	b.event({ ev = "select", id = places, item = places .. ".overview" })
	eq(b.state.scope, "all", "the Overview's scope")
	eq(b.state.sel, nil, "no card selected: only ↑/↓ select one")
end)

case("views: the status line of a pane in pmb's checkout is pmb's loop and counts every project's needs, whichever mode the block is in", function(w)
	local b = scene(w, MODES, "views_modes")
	pick(b, "project /r/pma")
	b.key("enter") -- pma's mode: it narrows the block, not the status line
	w.load("window")
	w.flush()
	local segs = w.status({ pane = 3, cwd = "/r/pmb" })
	yes(segs, "segments in pmb's checkout")
	eq(segs[1].text, "pmb 1/2 busy", "the loop segment")
	eq(segs[3].text, "1 needs you: 1 other", "the needs segment")
	has(w.blockDefs.loops.title(b.state), "3 need you", "the title")
end)

case("views: the palette's Go to project opens the focused pane's project mode in the open block", function(w)
	local b = scene(w, MODES, "views_modes")
	w.load("window")
	w.flush()
	eq(openProjectFrom(w, b, "/r/pmb"), 5, "the pane the command shows")
	same(w.events[#w.events], { pane = 5, ev = { ev = "action", act = "project", value = "/r/pmb" } }, "the event it sent")
	eq(#w.newBlocks, 0, "blocks it opened")
	eq(find(find(b.view().main, "row", "title"), "text", "name").p.spans[1].t, "pmb", "pmb's mode: its head")
	has(b.text("main"), "xb1 session", "pmb's rows")
	lacks(b.text("main"), "xa1", "pmb's rows")
end)

case("views: the palette's Go to project with no block open opens one, which opens the pane's project mode once its first answer is in", function(w)
	w.respond(function(call)
		return if table.find(call.argv, "--dry-run") then { status = 1, stdout = '{"error":"no preview here"}' } else nil
	end)
	w.kv.set("projects", MODES)
	w.load("host")
	w.load("window")
	rawset(w.cx.session, "focused", function(_self: any)
		return 9
	end)
	rawset(w.cx.session, "pane", function(_self: any, pane: number)
		return { pane = pane, cwd = "/r/pmb" }
	end)
	w.commands["open-project"].run(w.cx)
	same(w.newBlocks, { { kind = "roundhouse.loops", args = { "project", "/r/pmb" }, how = "beside" } }, "the block it opens")
	local b = w.open(6, w.newBlocks[1].args)
	w.flush()
	eq(b.state.scope, "all", "the mode before an answer")
	w.say(w.children[1], FIXTURES.views_modes)
	eq(find(find(b.view().main, "row", "title"), "text", "name").p.spans[1].t, "pmb", "pmb's mode: its head")
	has(b.text("main"), "xb1 session", "pmb's rows")
	lacks(b.text("main"), "xa1", "pmb's rows")
end)

-- ---------------------------------------------------------------- projects at the edges

case("views: two projects with the same folder name have distinct Overview rows and Project mode heads", function(w)
	local b = scene(w, { { path = "/r/work/app" }, { path = "/r/side/app" } }, "views_samename")
	w.load("window")
	w.flush()
	local rows = {}
	for _, s in b.state.data.sections do
		table.insert(rows, projectCells(s))
	end
	same({ rows[1][1], rows[2][1] }, { "app", "app" }, "the Overview's two rows")
	-- each Project mode's head tells them apart by path, and lists only its own session
	for _, x in { { "/r/side/app", "s1 work", "w1 work" }, { "/r/work/app", "w1 work", "s1 work" } } do
		b.event({ ev = "select", id = "main.frame.rail.places", item = "main.frame.rail.places.overview" })
		openProjectFrom(w, b, x[1])
		local main = b.text("main")
		has(main, x[1], "the head")
		has(main, x[2], `{x[1]}'s session`)
		lacks(main, x[3], `{x[1]}'s mode`)
	end
	b.event({ ev = "select", id = "main.frame.rail.places", item = "main.frame.rail.places.overview" })
	eq(b.state.scope, "all", "the Overview again")
end)

-- A kv the plugin didn't write: alarm runs a loop whose feed raises a notice, kvs is a set-up project, stopped,
-- for Start (slotsOf) and Remove. Entries that aren't maps, a path that's a number, kvs's slots a string, a toasted
-- list that isn't a map.
local ALARM, KVS = "/r/alarm", "/r/kvs"
local function junk(): { any }
	return { 5, "junk", { path = 7 }, { path = ALARM }, { path = KVS, slots = "x" } }
end

local function malformed(w: any, fixture: string?, preview: ((any) -> any?)?): (any, any)
	w.kv.set("toasted", "junk")
	return scene(w, junk(), fixture, preview)
end

case("views: a feed alert toasts and the loop's slots land in kv past project entries that aren't maps and a toasted list that isn't one", function(w)
	local _, watcher = malformed(w, "views_alarm_quiet")
	same({ table.unpack(watcher.argv, 5) }, { "--agents", "{}", "--asked", "{}", "--project", ALARM, "--project", KVS }, "the watcher's inputs: the entries that are maps with a path")
	eq(#w.toasts, 0, "toasts on the first answer")
	w.say(watcher, FIXTURES.views_alarm_a1)
	same(lastToast(w), { level = "error", text = "alarm: a1 looks stuck" }, "the alert's toast")
	-- alarm's slots: what its loop runs (the poll), the rest as they were
	same(w.kv.get("projects"), { 5, "junk", { path = 7 }, { path = ALARM, slots = 1 }, { path = KVS, slots = "x" } }, "the kv entries")
end)

case("views: Start's panel opens at the default 2 slots when the entry's slots isn't a number", function(w)
	local b = malformed(w, "views_alarm_quiet", function(call)
		return if call.cwd == KVS then { status = 0, stdout = '{"slots":2,"launch":[],"skipped":[],"inUse":[],"paused":false}' } else nil
	end)
	pick(b, "project " .. KVS)
	b.press("main", "start")
	w.flush()
	local run = w.callsWith("--slots")[1]
	ran(run, { "--dry-run", "--json", "--slots", "2" }, KVS, "Start's preview", 30000)
	eq(find(b.view().main, "input", "slots " .. KVS).p.text, "2", "the slot count")
	has(b.text("main"), "With 2 slots it would launch nothing now.", "the panel's preview")
	b.press("main", "start-cancel")
	lacks(b.text("main"), "With 2 slots", "the panel once cancelled")
end)

case("views: Add and Remove leave entries that aren't maps as they were", function(w)
	local b, watcher = malformed(w, "views_alarm_quiet")
	w.say(watcher, FIXTURES.views_alarm_a1) -- alarm's slots land in kv
	openAdd(w, b, {}, { ALARM, KVS })
	b.click("pick=1")
	typeText(b, "/r/kvt")
	b.key("enter")
	ran(lastCall(w), { "project", "add", "/r/kvt" }, PLUGIN, "the add", 60000)
	answer(w, lastCall(w), 0, encode({ path = "/r/kvt", name = "kvt" }))
	same(w.kv.get("projects"), { 5, "junk", { path = 7 }, { path = ALARM, slots = 1 }, { path = KVS, slots = "x" }, { path = "/r/kvt" } }, "the entries once kvt is added")
	w.say(watcher, FIXTURES.views_alarm_kvt)
	pick(b, "project /r/kvt")
	b.choose("main", "remove", "project /r/kvt")
	ran(lastCall(w), { "tower", "--forget", "/r/kvt" }, PLUGIN, "the snapshot's forget", 10000)
	answer(w, lastCall(w), 0, "")
	same(w.kv.get("projects"), { 5, "junk", { path = 7 }, { path = ALARM, slots = 1 }, { path = KVS, slots = "x" } }, "the entries once kvt is removed")
end)

-- kv.json torn: every kv.get and kv.set raises until it's whole again (the case's w.kv still reads what it was set to).
-- Returns the keys set was asked for, and the function that makes the file whole.
local function tear(w: any): ({ string }, () -> ())
	local kv, sets = w.tern.kv, {}
	local get, set = rawget(kv, "get"), rawget(kv, "set")
	local message = "EOF while parsing a list at line 1 column 14"
	rawset(kv, "get", function(_key: string)
		error(message, 0)
	end)
	rawset(kv, "set", function(key: string, _value: any)
		table.insert(sets, key)
		error(message, 0)
	end)
	return sets, function()
		rawset(kv, "get", get)
		rawset(kv, "set", set)
	end
end

case("views: a torn kv.json draws the last answer stale, refuses Add and Remove writing nothing, opens Start at 2 slots, and is whole again with the next alert toasted", function(w)
	local b, watcher = scene(w, { { path = ALARM }, { path = KVS } }, "views_alarm_a1")
	w.respond(function(call)
		return if table.find(call.argv, "--outage") then { status = 1, stderr = "no snapshot kept" } else nil
	end)
	local sets, whole = tear(w)
	-- before a poll draws the block stale, slotsOf reads the torn kv
	pick(b, "project " .. KVS)
	b.press("main", "start")
	w.flush()
	eq(find(b.view().main, "input", "slots " .. KVS).p.text, "2", "Start's slot count")
	ran(w.callsWith("--slots")[1], { "--dry-run", "--json", "--slots", "2" }, KVS, "Start's preview")
	-- the next answer can't be kept: the block keeps what it drew, with the error
	w.say(watcher, FIXTURES.views_alarm_again)
	local outage = w.callsWith("--outage")[1]
	same({ outage.argv[3], outage.argv[4] }, { "tower", "--outage" }, "the outage read")
	has(outage.argv[5], "EOF while parsing", "the outage read's reason")
	w.flush()
	local main = b.text("main")
	has(main, "Can't read the loops", "the error card")
	has(main, "EOF while parsing", "the error card's reason")
	has(main, "alarm", "the last answer, still drawn")
	-- Remove and Add say they can't
	pick(b, "project " .. ALARM)
	b.choose("main", "remove", "project " .. ALARM)
	local toast = lastToast(w)
	same({ toast.level, toast.text }, { "error", "Can't remove that project" }, "Remove's toast")
	has(toast.sub, "EOF while parsing", "Remove's reason")
	openAdd(w, b, {}, { ALARM, KVS }) -- the last list read, not none
	b.click("pick=1")
	typeText(b, "/r/kvt")
	b.key("enter")
	ran(lastCall(w), { "project", "add", "/r/kvt" }, PLUGIN, "the add", 60000)
	answer(w, lastCall(w), 0, encode({ path = "/r/kvt", name = "kvt" }))
	toast = lastToast(w)
	same({ toast.level, toast.text }, { "error", "Can't add that project" }, "Add's toast")
	has(toast.sub, "EOF while parsing", "Add's reason")
	eq(table.find(sets, "projects"), nil, "a write of the project list")
	-- whole again: fresh, and the next alert toasts
	whole()
	w.kv.set("projects", { { path = ALARM }, { path = KVS } })
	w.say(watcher, FIXTURES.views_alarm_again)
	lacks(b.text("main"), "EOF while parsing", "the block once the kv is whole")
	lacks(b.text("main"), "Can't read the loops", "the block once the kv is whole")
	w.say(watcher, FIXTURES.views_alarm_a2)
	same(lastToast(w), { level = "error", text = "alarm: a2 looks stuck" }, "the next alert's toast")
	for _, t in w.toasts do
		yes(not (string.find(t.text, "failed", 1, true) or string.find(t.text, "attempt to", 1, true)), `a raised error toasted: {t.text}`)
	end
end)

-- ---------------------------------------------------------------- a proposed change: Approve and Reject

local SIGMA = "/r/sigma"
-- the sha256 of each fixture patch: what Approve and Reject pass as --patch, the one shown
local DIGESTS = decode(FIXTURES.views_digests)

-- Every node of `kind` under node, in order.
local function allOfKind(node: any, kind: string, out: { any }?): { any }
	local found = out or {}
	if type(node) == "table" then
		if node.k == kind then
			table.insert(found, node)
		end
		for _, c in (if type(node.c) == "table" then node.c else {}) do
			allOfKind(c, kind, found)
		end
	end
	return found
end
local function ask(dir: string, id: string): string
	return `ask {dir}#{id}`
end

case("views: a proposal is a Needs you item beside its files, branch, author and diff, with Reject disabled until it has a reason and ⌘↵ approving", function(w)
	local b = scene(w, { { path = SIGMA } }, "views_proposals")
	tab(b, "needs")
	local main = b.text("main")
	for _, t in { "file-code", "Change a1", "sigma · a1 · proposes a change to AGENTS.md" } do
		has(main, t, "the proposals' items")
	end
	same(needIds(b, SIGMA), { ask(SIGMA, "a1"), ask(SIGMA, "r1"), ask(SIGMA, "f1") }, "the items")
	selectItem(b, ask(SIGMA, "a1"))
	eq(selectedItem(b), ask(SIGMA, "a1"), "the selected item")
	main = b.text("main")
	for _, t in { "proposal", "Change a1", "AGENTS.md", "roundhouse/a1", "generator · 4m ago", "Reason for rejecting a1's proposal" } do
		has(main, t, "a1's detail")
	end
	eq(ofKind(b.view().main, "diff").p.text, "diff --git a/AGENTS.md b/AGENTS.md\n--- a/AGENTS.md\n+++ b/AGENTS.md\n@@ -1 +1 @@\n-old line\n+new line\n", "a1's diff")
	eq(editor(b).p.text, "", "the reason's draft")
	eq(act(b, "reply"), nil, "a Reply button")
	eq((act(b, "approve") :: any).variant, "primary", "the Approve button's variant")
	same((act(b, "approve") :: any).keys, { "cmd", "enter" }, "Approve's keys")
	yes((act(b, "reject") :: any).disabled, "Reject, with no reason yet, is disabled")
	b.click((act(b, "reject") :: any).actions.click) -- a click that gets through anyway runs nothing
	eq(#w.callsWith("approve"), 0, "approve runs for a disabled Reject")
	eq(b.key("enter", nil, { meta = true }), true, "⌘↵ taken")
	ran(lastCall(w), { "approve", "a1", "--patch", DIGESTS.a }, SIGMA, "⌘↵'s Approve", 60000)
	eq(#w.callsWith("reply"), 0, "reply runs for ⌘↵")
	answer(w, lastCall(w), 0, "Applied a1's proposal\n")
end)

case("views: Approve runs roundhouse approve with the issue id, the item goes and the next is selected; Reject runs it with --reject and the typed reason", function(w)
	local b, watcher = scene(w, { { path = SIGMA } }, "views_proposals")
	tab(b, "needs")
	selectItem(b, ask(SIGMA, "a1"))
	local before = #watcher.writes
	b.press("main", "approve")
	ran(lastCall(w), { "approve", "a1", "--patch", DIGESTS.a }, SIGMA, "Approve", 60000)
	eq((act(b, "approve") :: any).busy, true, "Approve while it runs")
	answer(w, lastCall(w), 0, "Applied a1's proposal\n")
	same(needIds(b, SIGMA), { ask(SIGMA, "r1"), ask(SIGMA, "f1") }, "the items once a1 is approved")
	eq(selectedItem(b), ask(SIGMA, "r1"), "the next item, selected")
	same(lastToast(w), { level = "success", text = "Applied a1's proposal" }, "the command's message")
	yes(#watcher.writes > before, "the watcher asked again after it")
	-- Reject: its reason first
	typeText(b, "Too broad")
	eq(editor(b).p.text, "Too broad", "the typed reason")
	eq((act(b, "reject") :: any).disabled, nil, "Reject with a reason")
	b.press("main", "reject")
	ran(lastCall(w), { "approve", "r1", "--reject", "-m", "Too broad", "--patch", DIGESTS.a }, SIGMA, "Reject", 60000)
	answer(w, lastCall(w), 0, "Rejected r1\n")
	same(needIds(b, SIGMA), { ask(SIGMA, "f1") }, "the items once r1 is rejected")
	eq(selectedItem(b), ask(SIGMA, "f1"), "the last item, selected")
	eq(#w.callsWith("approve"), 2, "approve runs")
end)

case("views: a failed approve shows its message under the item, keeps it and can be tried again", function(w)
	local b = scene(w, { { path = SIGMA } }, "views_proposals")
	tab(b, "needs")
	selectItem(b, ask(SIGMA, "f1"))
	b.press("main", "approve")
	ran(lastCall(w), { "approve", "f1", "--patch", DIGESTS.a }, SIGMA, "Approve", 60000)
	answer(w, lastCall(w), 1, "", "f1's proposal doesn't apply to main (abc123): AGENTS.md, hunk @@ -1 +1 @@")
	local main = b.text("main")
	has(main, "doesn't apply to main (abc123)", "the failure")
	has(main, "hunk @@ -1 +1 @@", "the failure")
	yes(table.find(needIds(b, SIGMA), ask(SIGMA, "f1")), "f1's item after the failure")
	eq(selectedItem(b), ask(SIGMA, "f1"), "f1 still selected")
	eq((act(b, "approve") :: any).busy, false, "Approve after the failure")
	b.press("main", "approve")
	ran(lastCall(w), { "approve", "f1", "--patch", DIGESTS.a }, SIGMA, "Approve again", 60000)
	answer(w, lastCall(w), 0, "Applied f1's proposal\n")
	eq(table.find(needIds(b, SIGMA), ask(SIGMA, "f1")), nil, "f1's item once it's approved")
	eq(selectedItem(b), ask(SIGMA, "r1"), "the item before it, selected: f1 was the last")
	eq(#w.callsWith("approve"), 2, "approve runs")
end)

case("views: a patch of several files is one card per file under its facts: path, what happened to it, +/− counts over its own diff, a binary file as a note, and its patch id", function(w)
	local b = scene(w, { { path = SIGMA } }, "views_patches")
	tab(b, "needs")
	selectItem(b, ask(SIGMA, "m1"))
	local main = b.text("main")
	for _, t in { "AGENTS.md, .omp/x.md, .omp/y.md, .omp/new.md, .omp/img.png", "roundhouse/m1", "generator · 4m ago", "sha256 " .. string.sub(DIGESTS.many, 1, 12), "commit 012345678" } do
		has(main, t, "m1's facts")
	end
	for _, t in { " · modified", " · added", " · deleted", " · renamed from .omp/old.md", " · modified · binary", "  +2", " −1", "Binary file: git printed no text for it" } do
		has(main, t, "m1's cards")
	end
	local diffs = allOfKind(b.view().main, "diff")
	same({ #diffs, diffs[1].p.path, diffs[2].p.path, diffs[3].p.path, diffs[4].p.path }, { 4, "AGENTS.md", ".omp/x.md", ".omp/y.md", ".omp/new.md" }, "a diff per file with text, the binary one has none")
	eq(diffs[2].p.text, "diff --git a/.omp/x.md b/.omp/x.md\nnew file mode 100644\n--- /dev/null\n+++ b/.omp/x.md\n@@ -0,0 +1,2 @@\n+a\n+b\n", "the added file's own diff")
	lacks(main, "Showing the first", "a cut notice for a whole patch")
	eq(find(b.view().main, "button", "open-patch"), nil, "Open stored proposal for a whole patch")
	eq(#w.callsWith("approve"), 0, "approve runs for a render")
	b.press("main", "approve")
	ran(lastCall(w), { "approve", "m1", "--patch", DIGESTS.many }, SIGMA, "Approve", 60000)
	answer(w, lastCall(w), 0, "Applied m1's proposal\n")
end)

case("views: an oversized patch shows its first lines, says how much of it, that Approve applies all of it and where the rest is; the files past the cut are named without text and Open stored proposal opens the stored file", function(w)
	local b = scene(w, { { path = SIGMA } }, "views_patches")
	tab(b, "needs")
	selectItem(b, ask(SIGMA, "o1"))
	local main = b.text("main")
	for _, t in { "Showing the first 1500 of 2011 lines", "Approve applies the whole patch, not only this part", "roundhouse approve o1 --show", " · modified", "  +1999", " · added", "Past the preview's cut: not shown here.", "The preview ends inside this file." } do
		has(main, t, "o1's disclosure")
	end
	local diffs = allOfKind(b.view().main, "diff")
	eq(#diffs, 1, "diffs drawn: only what the preview holds")
	eq(select(2, string.gsub(diffs[1].p.text, "\n", "")), 1500, "the lines of the shown diff")
	b.press("main", "open-patch")
	same(w.callsWith("open")[1].argv, { "open", "/r/sigma/.git/roundhouse/proposals/o1.json" }, "the opener on the stored proposal")
	eq(#w.callsWith("approve"), 0, "approve runs for opening it")
	answer(w, w.callsWith("open")[1], 0)
	-- the cut does not stop Approve, which names the whole patch's digest
	b.press("main", "approve")
	ran(lastCall(w), { "approve", "o1", "--patch", DIGESTS.huge }, SIGMA, "Approve", 60000)
	answer(w, lastCall(w), 0, "Applied o1's proposal\n")
end)

case("views: a proposal with no patch text says so, Approve is disabled and runs nothing (⌘↵ too), and Reject runs with its reason and no --patch", function(w)
	local b = scene(w, { { path = SIGMA } }, "views_patches")
	tab(b, "needs")
	selectItem(b, ask(SIGMA, "u1"))
	has(b.text("main"), "holds no patch text: there is nothing to review and Approve is off", "u1's notice")
	eq(#allOfKind(b.view().main, "diff"), 0, "diffs drawn")
	eq((act(b, "approve") :: any).disabled, "There is no patch to apply", "Approve's tooltip")
	b.click((act(b, "approve") :: any).actions.click) -- a click that gets through anyway runs nothing
	eq(b.key("enter", nil, { meta = true }), true, "⌘↵ taken")
	eq(#w.callsWith("approve"), 0, "approve runs with no patch")
	typeText(b, "stale")
	b.press("main", "reject")
	ran(lastCall(w), { "approve", "u1", "--reject", "-m", "stale" }, SIGMA, "Reject", 60000)
	answer(w, lastCall(w), 0, "Rejected u1\n")
end)

case("views: a proposal replaced mid-review: Approve names the patch that was shown, the refusal shows under the item with the reason typed and the item kept, and the new patch is shown and approved under its own digest", function(w)
	local b, watcher = scene(w, { { path = SIGMA } }, "views_proposals")
	tab(b, "needs")
	selectItem(b, ask(SIGMA, "a1"))
	typeText(b, "Too broad")
	b.press("main", "approve")
	ran(lastCall(w), { "approve", "a1", "--patch", DIGESTS.a }, SIGMA, "Approve", 60000)
	-- the session proposed again before the block heard of it: the command refuses
	answer(w, lastCall(w), 1, "", "a1's proposal changed since the patch you reviewed (sha256 aaaaaaaaaaaa, now bbbbbbbbbbbb): nothing changed and the proposal is kept.")
	has(b.text("main"), "a1's proposal changed since the patch you reviewed", "the refusal")
	eq(selectedItem(b), ask(SIGMA, "a1"), "a1 still selected")
	eq(editor(b).p.text, "Too broad", "the reason's draft kept")
	eq((act(b, "approve") :: any).busy, false, "Approve after the refusal")
	-- the answer after it: the new patch replaces the old one in the diff
	w.say(watcher, FIXTURES.views_proposals_replaced)
	eq(ofKind(b.view().main, "diff").p.text, "diff --git a/AGENTS.md b/AGENTS.md\n--- a/AGENTS.md\n+++ b/AGENTS.md\n@@ -1 +1 @@\n-old line\n+another line\n", "the diff now shown")
	eq(editor(b).p.text, "Too broad", "the reason's draft kept through the new answer")
	b.press("main", "approve")
	ran(lastCall(w), { "approve", "a1", "--patch", DIGESTS.b }, SIGMA, "Approve the new patch", 60000)
	answer(w, lastCall(w), 0, "Applied a1's proposal\n")
	eq(table.find(needIds(b, SIGMA), ask(SIGMA, "a1")), nil, "a1's item once it's approved")
	-- a failed Reject keeps its draft too
	selectItem(b, ask(SIGMA, "r1"))
	typeText(b, "No thanks")
	b.press("main", "reject")
	ran(lastCall(w), { "approve", "r1", "--reject", "-m", "No thanks", "--patch", DIGESTS.a }, SIGMA, "Reject", 60000)
	answer(w, lastCall(w), 1, "", "kata: down")
	eq(editor(b).p.text, "No thanks", "the rejection's reason kept after its failure")
	yes(table.find(needIds(b, SIGMA), ask(SIGMA, "r1")), "r1's item after the failure")
end)

-- ---------------------------------------------------------------- a question: options and replies

local KAPPA = "/r/kappa"
local DECISION = "Should the new command be called sync or pull?"
local ESCALATION = "roundhouse: 3 generator sessions in a row left q1 where it was, so it isn't launched again; read their comments, then reply with what to do next and it runs again."

case("views: a structured question shows the session's message, a questions choice per option with the recommended one marked, a free-text answer, and the escalation", function(w)
	local b = scene(w, { { path = KAPPA } }, "views_questions")
	tab(b, "needs")
	has(b.text("main"), DECISION, "q1's item: its decision, not roundhouse's escalation")
	lacks(b.text("main"), ESCALATION, "the items")
	selectItem(b, ask(KAPPA, "q1"))
	local view = b.view().main
	local m = ofKind(view, "message")
	yes(m, "the session's message")
	eq(m.p.author, "generator", "its author")
	eq(m.p.time, "6m ago", "its time")
	eq(ofKind(m, "md").p.text, `Decision: {DECISION} …`, "its body, as markdown")
	eq(ofKind(m, "md").p.run, false, "its markdown runs nothing")
	local q = find(view, "questions", "ask")
	yes(q, "the questions")
	local item = q.p.items[1]
	eq(item.prompt, DECISION, "the question's prompt")
	has(item.description, "Recommended: sync. the README already says sync", "why one is recommended")
	same({ item.choices[1].label, item.choices[1].detail }, { "sync · recommended", "matches the other tools' verb" }, "the first choice")
	same({ item.choices[2].label, item.choices[2].detail }, { "pull", "matches git's verb" }, "the second choice")
	yes(find(q, "input", "ask.other"), "the free-text answer")
	for _, t in { "Both names are free.", ESCALATION, "Name the command", "kappa · generator · asked 6m ago" } do
		has(b.text("main"), t, "q1's detail")
	end
	eq(ofKind(view, "editor"), nil, "a reply editor beside the questions")
	eq(q.p.submit, "Reply", "the questions' own submit is Reply")
	eq(item.required, true, "it waits for an answer, with no Skip")
	eq(act(b, "reply"), nil, "no second Reply beside it")
end)

case("views: choosing an option and pressing Reply sends its answer through roundhouse reply; the item goes and the next is selected", function(w)
	local b, watcher = scene(w, { { path = KAPPA } }, "views_questions")
	tab(b, "needs")
	selectItem(b, ask(KAPPA, "q1"))
	local before = #watcher.writes
	local q = find(b.view().main, "questions", "ask")
	b.event({ ev = "change", id = "main.frame.page.needs.split.answer.detail.ask", item = "ask", value = q.p.items[1].choices[2].value })
	eq(find(b.view().main, "questions", "ask").p.answers.ask, "2", "the pick drawn as the answer")
	eq(#w.callsWith("reply"), 0, "replies before Reply")
	b.event({ ev = "action", id = "main.frame.page.needs.split.answer.detail.ask", act = "submit", value = { ask = "2" } })
	ran(lastCall(w), { "reply", "q1", "-m", "pull" }, KAPPA, "the reply", 30000)
	answer(w, lastCall(w), 0, "Posted your reply on q1; back to ready.\n")
	same(needIds(b, KAPPA), { ask(KAPPA, "p1") }, "the items once q1 is answered")
	eq(selectedItem(b), ask(KAPPA, "p1"), "the next item, selected")
	has(b.text("main"), "Keep the old flag?", "the next item's detail")
	yes(#watcher.writes > before, "the watcher asked again after it")
end)

case("views: a structured question's free-text answer, typed in its field, is the reply over a pick; ↵ there sends it", function(w)
	local b = scene(w, { { path = KAPPA } }, "views_questions")
	tab(b, "needs")
	selectItem(b, ask(KAPPA, "q1"))
	b.event({ ev = "change", id = "main.frame.page.needs.split.answer.detail.ask", item = "ask", value = "1" })
	typeText(b, "neither")
	eq(find(b.view().main, "input", "ask.other").p.text, "neither", "the typed answer")
	eq(find(b.view().main, "questions", "ask").p.answers.ask, "neither", "the typed answer drawn as the answer")
	eq(b.key("enter"), true, "↵ taken")
	ran(lastCall(w), { "reply", "q1", "-m", "neither" }, KAPPA, "the reply", 30000)
	answer(w, lastCall(w), 0, "")
end)

case("views: a prose question is answered by typed text: the session's message and a reply field, no questions, ⌘↵ sends", function(w)
	local b = scene(w, { { path = KAPPA } }, "views_questions")
	tab(b, "needs")
	selectItem(b, ask(KAPPA, "p1"))
	local main = b.text("main")
	has(main, "Keep the old flag?", "p1's detail")
	has(main, "Reply to p1", "p1's detail")
	eq(find(b.view().main, "questions", "ask"), nil, "a questions")
	typeText(b, "Drop it")
	eq(editor(b).p.text, "Drop it", "the typed draft")
	same((act(b, "reply") :: any).keys, { "cmd", "enter" }, "Reply's keys")
	eq(b.key("enter", nil, { meta = true }), true, "⌘↵ taken")
	ran(lastCall(w), { "reply", "p1", "-m", "Drop it" }, KAPPA, "the reply", 30000)
	answer(w, lastCall(w), 0, "Posted your reply on p1.\n")
	same(needIds(b, KAPPA), { ask(KAPPA, "q1") }, "the items once p1 is answered")
	eq(selectedItem(b), ask(KAPPA, "q1"), "the item before it, selected: p1 was the last")
end)

-- ---------------------------------------------------------------- the inbox's filter

local OMEGA, PSI = "/r/omega", "/r/psi"

-- The inbox filter's tabs as drawn: { "<id> <label> <count>" }, and the active one.
local function filters(b: any): ({ string }, string)
	local f = find(b.view().main, "tabs", "inbox-filter")
	yes(f, "the filter")
	eq(f.p.variant, "segmented", "the filter's look")
	local out = {}
	for _, x in f.p.items do
		table.insert(out, `{x.id} {x.label[1].t}{x.label[2].t}`)
	end
	return out, f.p.active
end
-- The kinds of the items drawn, by their icons.
local function icons(b: any): { string }
	local l = find(b.view().main, "list", "list")
	local out = {}
	for _, it in (if l then l.c else {}) do
		table.insert(out, it.p.icon)
	end
	return out
end
local function filterBy(b: any, id: string)
	b.event({ ev = "select", id = "main.frame.page.head.actions.inbox-filter", item = id })
end

case("views: the inbox filters by kind, each filter's count the number of items it shows and All the Needs you count the rail and tab give", function(w)
	local b = scene(w, { { path = OMEGA }, { path = PSI } }, "views_inbox")
	b.event({ ev = "select", id = "main.frame.rail.places", item = "main.frame.rail.places.needs" })
	has(b.text("main"), "Needs you", "the page's head")
	has(b.text("main"), "6 items · oldest 11m", "the head's count and oldest")
	local f, active = filters(b)
	same(f, { "all All 6", "questions Questions 3", "proposals Proposals 1", "approvals Approvals 1" }, "the filters")
	eq(active, "all", "the filter shown")
	eq(b.state.data.rail[2].value, "6", "the rail's Needs you count")
	same(icons(b), { "help", "help", "file-code", "warn", "lock", "help" }, "All: every kind")
	filterBy(b, "questions")
	same(icons(b), { "help", "help", "help" }, "Questions")
	same(needIds(b, OMEGA), { ask(OMEGA, "q1"), ask(OMEGA, "p1") }, "omega's questions")
	same(needIds(b, PSI), { ask(PSI, "h1") }, "psi's question")
	filterBy(b, "proposals")
	same(needIds(b, OMEGA), { ask(OMEGA, "a1") }, "Proposals")
	filterBy(b, "approvals")
	same(icons(b), { "warn" }, "Approvals: the session asking for approval")
	has(b.text("main"), "wants approval for a tool in its tab", "its reason")
	-- a selection the filter doesn't show is dropped; ↑/↓ walk only what it shows
	filterBy(b, "all")
	selectItem(b, ask(PSI, "h1"))
	filterBy(b, "proposals")
	eq(selectedItem(b), nil, "a question selected under Proposals")
	b.key("down")
	eq(selectedItem(b), ask(OMEGA, "a1"), "↓ under Proposals")
	b.key("down")
	eq(selectedItem(b), ask(OMEGA, "a1"), "↓ again: Proposals has one")
end)

case("views: a project's Needs you tab is its own inbox: its count, its filter and only its items", function(w)
	local b = scene(w, { { path = OMEGA }, { path = PSI } }, "views_inbox")
	b.event({ ev = "select", id = "main.frame.rail.projects", item = "main.frame.rail.projects." .. OMEGA })
	tab(b, "needs")
	has(b.text("main"), "5 items · oldest 11m", "omega's count and oldest")
	same((filters(b)), { "all All 5", "questions Questions 2", "proposals Proposals 1", "approvals Approvals 1" }, "omega's filters")
	b.event({ ev = "select", id = "main.frame.page.needs.bar.inbox-filter", item = "questions" })
	same(needIds(b, OMEGA), { ask(OMEGA, "q1"), ask(OMEGA, "p1") }, "omega's questions")
	same(needIds(b, PSI), {}, "psi's")
end)

-- ---------------------------------------------------------------- the inbox's divider and a narrow inbox

local SPLIT = "main.frame.page.needs.split"
-- The inbox's split as drawn: its sizes (4 places, the list's first), its panes' keys and its held handle.
local function inboxSplit(b: any): ({ string }, { string }, number?)
	local s = find(b.view().main, "split", "split")
	yes(s, "the inbox's split")
	local sizes, panes = {}, {}
	for _, x in s.p.sizes or {} do
		table.insert(sizes, string.format("%.4f", x))
	end
	for _, c in s.c do
		table.insert(panes, c.p.key)
	end
	return sizes, panes, s.p.active
end
local function keyHints(b: any): string
	local seg = find(b.view().dock, "seg", "keys")
	return if seg then fake.text(seg.p.hovercard) else ""
end
local function alt(b: any, name: string): boolean?
	return b.key(name, nil, { alt = true })
end

case("views: Needs you's divider moves by a drag and by ⌥←/⌥→, clamped to both sides' least, and is kept in kv for every block", function(w)
	local b = scene(w, { { path = KAPPA } }, "views_questions")
	tab(b, "needs")
	local sizes, panes, held = inboxSplit(b)
	same(sizes, { "0.3600", "0.6400" }, "the default split")
	same(panes, { "items", "answer" }, "the list beside the item")
	same(find(b.view().main, "split", "split").p.min, { "20ch", "36ch" }, "each side's least")
	eq(held, nil, "no handle held")
	has(keyHints(b), "divider", "the key hint")
	-- a drag let go: its shares kept; one cancelled sends nothing, and another split's or a malformed change moves nothing
	b.event({ ev = "change", id = SPLIT, value = { 0.5, 0.5 } })
	same((inboxSplit(b)), { "0.5000", "0.5000" }, "after the drag")
	eq(w.kv.get("inbox-split"), 0.5, "kept in kv")
	b.event({ ev = "change", id = "main.frame", value = { 0.3, 0.7 } })
	b.event({ ev = "change", id = SPLIT, value = "0.1" })
	b.event({ ev = "change", id = SPLIT, value = { 0, 1 } })
	same((inboxSplit(b)), { "0.5000", "0.5000" }, "the rail's drag, a malformed and an empty share")
	-- ⌥→ moves it a step, its handle held until a while after the last
	eq(alt(b, "right"), true, "⌥→ taken")
	sizes, panes, held = inboxSplit(b)
	same(sizes, { "0.5500", "0.4500" }, "after ⌥→")
	eq(held, 0, "its handle held")
	w.advance(1199)
	eq(select(3, inboxSplit(b)), 0, "held still")
	w.advance(1)
	eq(select(3, inboxSplit(b)), nil, "let go")
	-- clamped: the list keeps 20 cells and the item 36 (and the panes' padding) of the page's 112 beside the rail
	for _ = 1, 20 do
		alt(b, "left")
	end
	same((inboxSplit(b)), { "0.2054", "0.7946" }, "⌥← as far as it goes")
	for _ = 1, 20 do
		alt(b, "right")
	end
	same((inboxSplit(b)), { "0.6518", "0.3482" }, "⌥→ as far as it goes")
	eq(w.kv.get("inbox-split"), 0.6518, "kv follows the keys")
	-- another view's ⌥→ isn't the divider's
	tab(b, "projects")
	eq(alt(b, "right"), false, "⌥→ in Projects")
	eq(w.kv.get("inbox-split"), 0.6518, "kv")
end)

case("views: a block opened with a kept divider draws it there", function(w)
	w.kv.set("inbox-split", 0.42)
	local b = scene(w, { { path = KAPPA } }, "views_questions")
	tab(b, "needs")
	same((inboxSplit(b)), { "0.4200", "0.5800" }, "the kept share")
end)

case("views: a share in kv that isn't one draws the default split", function(w)
	w.kv.set("inbox-split", "wide")
	local b = scene(w, { { path = KAPPA } }, "views_questions")
	tab(b, "needs")
	same((inboxSplit(b)), { "0.3600", "0.6400" }, "the default")
end)

case("views: a narrow Needs you shows the list, then the item under Back; a resize while typing keeps the draft, its caret and the focus, and widening restores the split", function(w)
	local b = scene(w, { { path = KAPPA } }, "views_questions")
	tab(b, "needs")
	b.event({ ev = "change", id = SPLIT, value = { 0.45, 0.55 } })
	b.cx.cols = 60
	local sizes, panes = inboxSplit(b)
	same(panes, { "items" }, "narrow, nothing selected: the list alone")
	same(sizes, {}, "one pane: no shares")
	lacks(keyHints(b), "divider", "no divider to move")
	selectItem(b, ask(KAPPA, "p1"))
	same(select(2, inboxSplit(b)), { "answer" }, "an item selected: the item alone")
	yes(act(b, "back"), "its Back")
	has(b.text("main"), "Keep the old flag?", "p1's detail")
	typeText(b, "Drop it")
	b.key("left")
	eq(alt(b, "left"), true, "⌥← taken by the draft's caret, no divider showing")
	eq(editor(b).p.cursor, 5, "the caret, two back")
	local field = "main.frame.page.needs.split.answer.detail.reply"
	-- widened while typing: the split at its kept share, the draft, its caret and the focus where they were
	b.cx.cols = 140
	sizes, panes = inboxSplit(b)
	same(panes, { "items", "answer" }, "wide again: the list beside the item")
	same(sizes, { "0.4500", "0.5500" }, "at the share kept")
	eq(selectedItem(b), ask(KAPPA, "p1"), "p1 still selected")
	eq(editor(b).p.text, "Drop it", "the draft")
	eq(editor(b).p.cursor, 5, "its caret")
	same(w.frames[#w.frames].ops, { { "focus", field } }, "the field takes the focus again")
	-- ⌥→ while typing moves the divider, not the caret, and types nothing
	eq(alt(b, "right"), true, "⌥→ taken")
	same((inboxSplit(b)), { "0.5000", "0.5000" }, "the divider")
	eq(editor(b).p.text, "Drop it", "the draft after ⌥→")
	eq(editor(b).p.cursor, 5, "its caret after ⌥→")
	typeText(b, "!")
	eq(editor(b).p.text, "Drop !it", "typing goes on at the caret")
	-- narrowed again: Esc (or Back) is the list, the draft kept for when the item is selected again
	b.cx.cols = 60
	same(select(2, inboxSplit(b)), { "answer" }, "narrow: the item")
	same(w.frames[#w.frames].ops, { { "focus", field } }, "the focus again")
	b.key("escape")
	same(select(2, inboxSplit(b)), { "items" }, "Esc: the list")
	eq(selectedItem(b), nil, "nothing selected")
	selectItem(b, ask(KAPPA, "p1"))
	eq(editor(b).p.text, "Drop !it", "the draft kept")
	b.press("main", "back")
	same(select(2, inboxSplit(b)), { "items" }, "Back: the list")
	-- ↑/↓ in the list open the item they select, and traverse items from there
	b.key("down")
	same(select(2, inboxSplit(b)), { "answer" }, "↓ opens the first item")
	local first = b.state.sel
	yes(first, "an item selected")
	b.key("down")
	yes(b.state.sel and b.state.sel ~= first, "↓ again: the next item")
end)

case("views: a narrow Needs you's failed reply keeps its draft and error across a resize; an item a poll drops is the list again", function(w)
	local b, watcher = scene(w, { { path = KAPPA } }, "views_questions")
	tab(b, "needs")
	b.cx.cols = 60
	selectItem(b, ask(KAPPA, "p1"))
	typeText(b, "Drop it")
	eq(b.key("enter", nil, { meta = true }), true, "⌘↵ taken")
	ran(lastCall(w), { "reply", "p1", "-m", "Drop it" }, KAPPA, "the reply", 30000)
	answer(w, lastCall(w), 1, "", "kata: the server is offline")
	has(b.text("main"), "the server is offline", "the failure")
	eq(editor(b).p.text, "Drop it", "the draft kept")
	b.cx.cols = 140
	has(b.text("main"), "the server is offline", "the failure, wide")
	eq(editor(b).p.text, "Drop it", "the draft, wide")
	b.cx.cols = 60
	has(b.text("main"), "the server is offline", "the failure, narrow again")
	-- the next poll no longer lists p1: the selection goes and the list shows
	w.say(watcher, FIXTURES.views_inbox)
	eq(b.state.sel, nil, "p1's selection dropped")
	same(select(2, inboxSplit(b)), { "items" }, "the list")
end)

case("views: an approval shows what is asked and its actions as a session's card does", function(w)
	local b = scene(w, { { path = OMEGA }, { path = PSI } }, "views_inbox")
	b.event({ ev = "select", id = "main.frame.rail.places", item = "main.frame.rail.places.needs" })
	selectItem(b, "run o5")
	local main = b.text("main")
	has(main, "wants approval for a tool in its tab", "what it asks")
	yes(act(b, "reveal"), "Show tab")
	yes(act(b, "issue"), "Open issue")
	b.key("enter")
	same(w.events, { { pane = 5, open = "roundhouse://focus/31" } }, "↵ shows its tab")
end)

-- ---------------------------------------------------------------- Unblock with agent

local UPSILON = "/r/upsilon"

case("views: a question's card offers Unblock with agent, and Walk me through all 2 for its project's two", function(w)
	local b = scene(w, { { path = UPSILON } }, "views_unblock")
	tab(b, "needs")
	pick(b, ask(UPSILON, "h1"))
	has(b.text("main"), "Decide h1", "h1's card")
	eq(find(b.view().main, "button", "unblock").p.text, "Unblock with agent", "the button")
	eq(find(b.view().main, "button", "unblock-all").p.text, "Walk me through all 2", "the second button")
end)

case("views: Unblock with agent runs roundhouse unblock <id> in the question's project and the block shows the tab it opened; Walk me through all runs --all", function(w)
	local b = scene(w, { { path = UPSILON } }, "views_unblock")
	tab(b, "needs")
	pick(b, ask(UPSILON, "h1"))
	b.press("main", "unblock")
	ran(lastCall(w), { "unblock", "h1" }, UPSILON, "unblock", 30000)
	same(w.events, {}, "the block shows a tab before the command has opened one")
	answer(w, lastCall(w), 0, '{"block":7,"issues":["h1"]}')
	same(w.events, { { pane = 5, open = "roundhouse://focus/7" } }, "the block's open")
	same(lastToast(w), { level = "success", text = "Opened an agent for h1" }, "the toast")
	-- all: one tab for the project's two
	pick(b, ask(UPSILON, "h2"))
	b.press("main", "unblock-all")
	ran(lastCall(w), { "unblock", "--all" }, UPSILON, "unblock --all", 30000)
	answer(w, lastCall(w), 0, '{"block":7,"issues":["h1","h2"]}')
	eq(#w.events, 2, "tabs the block showed")
	same(w.events[2], { pane = 5, open = "roundhouse://focus/7" }, "the second open")
	same(lastToast(w), { level = "success", text = "Opened an agent for 2 issues waiting on you" }, "the second toast")
	eq(#w.callsWith("reply"), 0, "opening a tab posts nothing")
end)

case("views: a failed unblock toasts why and shows no tab", function(w)
	local b = scene(w, { { path = UPSILON } }, "views_unblock")
	tab(b, "needs")
	pick(b, ask(UPSILON, "h1"))
	b.press("main", "unblock")
	answer(w, lastCall(w), 1, "", "h1 isn't waiting on your reply: no tab opened.")
	same(lastToast(w), { level = "error", text = "Can't open an agent for h1", sub = "h1 isn't waiting on your reply: no tab opened." }, "the toast")
	same(w.events, {}, "tabs the block showed")
end)

-- ---------------------------------------------------------------- a tracker source: Sync now and Plan with agent

local TAU = "/r/tau"
local function page(b: any, dir: string)
	b.event({ ev = "select", id = "main.frame.rail.projects", item = "main.frame.rail.projects." .. dir })
end
-- The span under v whose text is t: { t, s }, nil for none.
local function spanOf(v: any, t: string): any?
	if type(v) ~= "table" then
		return nil
	elseif v.t == t then
		return v
	end
	for _, c in v do
		local hit = spanOf(c, t)
		if hit then
			return hit
		end
	end
	return nil
end

case("views: a project with a source shows its last sync, muted, under its name and Sync now in its head; one without shows neither", function(w)
	local b = scene(w, { { path = SIGMA }, { path = TAU } }, "views_source")
	page(b, SIGMA)
	eq((spanOf(b.view().main, "Synced 2m ago") or {}).s, "muted", "the last sync, muted")
	eq(act(b, "sync").text, "Sync now", "the button")
	page(b, TAU)
	lacks(b.text("main"), "Synced", "tau's sync state")
	eq(act(b, "sync"), nil, "tau's Sync now")
end)

case("views: Sync now runs roundhouse sync in the project, disabled and reading Syncing… until it ends, then the new state shows", function(w)
	local b, watcher = scene(w, { { path = SIGMA }, { path = TAU } }, "views_source")
	page(b, SIGMA)
	local before = #watcher.writes
	b.press("main", "sync")
	ran(lastCall(w), { "sync" }, SIGMA, "sync", 120000)
	local busy = act(b, "sync")
	eq(busy.text, "Syncing…", "the button while it runs")
	eq(busy.disabled, true, "disabled while it runs")
	b.click("sync=" .. SIGMA)
	eq(#w.callsWith("sync"), 1, "a second press while it runs")
	answer(w, lastCall(w), 0, "")
	eq(act(b, "sync").text, "Sync now", "the button once it ends")
	yes(not act(b, "sync").disabled, "enabled once it ends")
	yes(#watcher.writes > before, "the watcher asked again after it")
	eq(#w.toasts, 0, "toasts of a sync that passed")
	w.say(watcher, FIXTURES.views_source_synced)
	eq((spanOf(b.view().main, "Synced 1s ago") or {}).s, "muted", "the new state")
end)

case("views: a failed Sync now toasts its error; a failing source shows the error in its place", function(w)
	local b, watcher = scene(w, { { path = SIGMA }, { path = TAU } }, "views_source")
	page(b, SIGMA)
	b.press("main", "sync")
	answer(w, lastCall(w), 1, "", "the source command exited 1: tracker: 401 unauthorized")
	same(lastToast(w), { level = "error", text = "Sync failed", sub = "the source command exited 1: tracker: 401 unauthorized" }, "the toast")
	eq(act(b, "sync").text, "Sync now", "the button once it ends")
	w.say(watcher, FIXTURES.views_source_failed)
	eq((spanOf(b.view().main, "the source command exited 1: tracker: 401 unauthorized") or {}).s, "error", "the error, in its tone")
	lacks(b.text("main"), "Synced", "the old state")
end)

case("views: a mirror offers Plan with agent, not Unblock with agent, and a question beside it is unchanged; Walk me through counts only the questions", function(w)
	local b = scene(w, { { path = SIGMA }, { path = TAU } }, "views_source")
	b.event({ ev = "select", id = "main.frame.rail.places", item = "main.frame.rail.places.needs" })
	selectItem(b, ask(SIGMA, "m1"))
	has(b.text("main"), "PROJ-1 was assigned to you", "m1's message")
	eq(act(b, "plan").text, "Plan with agent", "the button")
	eq(act(b, "unblock"), nil, "Unblock with agent on a mirror")
	eq(act(b, "unblock-all"), nil, "Walk me through on a mirror")
	yes(editor(b), "m1's reply field")
	selectItem(b, ask(SIGMA, "h1"))
	eq(act(b, "plan"), nil, "Plan with agent on a question")
	eq(act(b, "unblock").text, "Unblock with agent", "h1's button")
	eq(act(b, "unblock-all").text, "Walk me through all 2", "one mirror and two questions")
end)

case("views: Plan with agent, or its right-click entry, runs roundhouse plan <id> in the mirror's project and the block shows the tab it opened; a failure toasts", function(w)
	local b = scene(w, { { path = SIGMA }, { path = TAU } }, "views_source")
	b.event({ ev = "select", id = "main.frame.rail.places", item = "main.frame.rail.places.needs" })
	selectItem(b, ask(SIGMA, "m1"))
	b.press("main", "plan")
	ran(lastCall(w), { "plan", "m1" }, SIGMA, "plan", 30000)
	same(w.events, {}, "the block shows a tab before the command has opened one")
	answer(w, lastCall(w), 0, '{"block":9,"issue":"m1"}')
	same(w.events, { { pane = 5, open = "roundhouse://focus/9" } }, "the block's open")
	same(lastToast(w), { level = "success", text = "Opened an agent for m1" }, "the toast")
	-- the right-click menu's Plan with agent on m1's row, with h1 selected
	selectItem(b, ask(SIGMA, "h1"))
	local row = nil
	for _, r in b.state.data.needs do
		if r.id == ask(SIGMA, "m1") then
			row = r
		end
	end
	yes(row and table.find(row.menu, "plan-with-agent"), "m1's menu")
	b.event({ ev = "action", id = INBOX, item = ask(SIGMA, "m1"), act = "plan-with-agent" })
	ran(lastCall(w), { "plan", "m1" }, SIGMA, "the menu's plan", 30000)
	answer(w, lastCall(w), 1, "", "m1 is closed: no tab opened.")
	same(lastToast(w), { level = "error", text = "Can't open an agent for m1", sub = "m1 is closed: no tab opened." }, "the failure's toast")
	eq(#w.events, 1, "tabs the block showed")
end)

case("views: replying to a mirror sends it through roundhouse reply and dismisses it from the inbox", function(w)
	local b = scene(w, { { path = SIGMA }, { path = TAU } }, "views_source")
	b.event({ ev = "select", id = "main.frame.rail.places", item = "main.frame.rail.places.needs" })
	selectItem(b, ask(SIGMA, "m1"))
	typeText(b, "Not mine")
	eq(b.key("enter", nil, { meta = true }), true, "⌘↵ taken")
	ran(lastCall(w), { "reply", "m1", "-m", "Not mine" }, SIGMA, "the reply", 30000)
	answer(w, lastCall(w), 0, "Posted your reply on m1; back to ready.\n")
	same(needIds(b, SIGMA), { ask(SIGMA, "h1"), ask(SIGMA, "h2") }, "the items once m1 is answered")
end)
