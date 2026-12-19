--!strict
-- The sidebar, indicator and overview on the fake SDK: the window half (tern/window/surfaces.luau) mounting its
-- `sidebar` entry in sidebar.panel and drawing the summary the host half sets in kv, the presses it acts on, its states
-- (stale, missing, empty), its one reader per window and its keys; and the host half setting that summary from the
-- watcher's answers, and the dashboard's `item` argument and action. FIXTURES `side*` are real towerView answers
-- (test/tern/ui/sidebar/sidebar.fixtures.js).
local fake, FIXTURES = ...
local case, eq, same, yes, has, lacks = fake.case, fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local decode, encode = fake.jsonDecode, fake.jsonEncode

local ALPHA = "/r/alpha"

-- kv `summary` as roundhouse's host half sets it: fixture's sidebar, set `ago` seconds before now.
local function write(w: any, fixture: string, ago: number?)
	w.kv.set("summary", { at = fake.EPOCH + w.now // 1000 - (ago or 0), sidebar = decode(FIXTURES[fixture]).sidebar })
end

-- How many times the window half has read kv `summary`.
local function summaryReads(w: any): number
	local n = 0
	for _, k in w.kvReads do
		n += if k == "summary" then 1 else 0
	end
	return n
end

-- The window half loaded with the summary set from `fixture` (none: no summary) and the sidebar on (kv shown).
local function scene(w: any, fixture: string?, opts: any?): any
	local o = opts or {}
	if fixture then
		write(w, fixture)
	end
	w.kv.set("shown", o.shown ~= false)
	w.load("window")
	w.flush()
	return w.mounts.roundhouse
end

-- The mount's row buttons (class rhs-go) in tree order: { key, text }, its text its lines joined.
local function rows(m: any): { any }
	local out = {}
	local function text(n: any): string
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
	local function walk(n: any)
		if n.classes == "rhs-go" then
			table.insert(out, { key = n.key, text = text(n) })
		end
		for _, c in n.children do
			walk(c)
		end
	end
	walk(m.node(""))
	return out
end

-- The key of the row whose text holds `want`.
local function row(m: any, want: string): string
	for _, r in rows(m) do
		if string.find(r.text, want, 1, true) then
			return r.key
		end
	end
	error(`no row holds {want}`)
end

-- ---- what it shows

case("the sidebar groups Needs you items and running sessions under their project, needs first, each row without the project's name, and no Projects", function(w)
	local m = scene(w, "side")
	yes(m, "the sidebar is mounted")
	eq(m.slot, "sidebar.panel", "its slot")
	eq(m.entry, "sidebar", "its entry")
	local text = m.text()
	lacks(text, "loop running", "no totals: the status bar indicator shows them")
	local list = {}
	for _, r in rows(m) do
		table.insert(list, r.text)
	end
	same(list, {
		"Parse the config a1 looks stuck: no activity from its agent for a while",
		"Parse the config a1 generator",
		"Check the parser a2 generator",
		"Name the parser q1 Which name for q1?",
	}, "alpha's needs then its sessions, then beta's: title, then id and why or role")
	local at = { string.find(text, "alpha", 1, true), string.find(text, "beta", 1, true) }
	yes(at[1] and at[2] and at[1] < at[2], "one section per project, in the summary's project order")
	has(text, "alpha 3", "its section's count")
	lacks(text, "Needs you", "no kind sections")
	lacks(text, "Sessions", "no kind sections")
	lacks(text, "alpha ·", "the project's name isn't repeated on its rows")
	lacks(text, "Dashboard", "no Dashboard button")
	lacks(text, "Roundhouse", "no name")
	eq(m.node("head"), nil, "no head row")
	eq(m.node("notice"), nil, "no notice on a live summary")
	lacks(text, "more in the dashboard", "lists that fit")
end)

case("a row is two lines: a toned status icon then the title, then the id and the role or why; the state or kind word is in its tooltip and aria-label, not its text", function(w)
	local m = scene(w, "side")
	local function parts(want: string): (any, any)
		local node = m.node(row(m, want))
		return node.children[1], node.children[2]
	end
	local line, meta = parts("a2 generator")
	same({ #line.children, line.children[1].icon, line.children[1].attrs["data-tone"], line.children[2].text }, { 2, "play", "success", "Check the parser" }, "a working session: icon, tone, title")
	same({ meta.children[1].text, meta.children[2].text }, { "a2", "generator" }, "line 2: id, role")
	eq(m.node(row(m, "a2 generator")).attrs.title, "working · generator", "the tooltip names the state")
	eq(m.node(row(m, "a2 generator")).attrs["aria-label"], "working, Check the parser, a2, generator", "the aria-label names it too")
	line, meta = parts("a1 looks")
	same({ line.children[1].icon, line.children[1].attrs["data-tone"], line.children[2].text }, { "warn", "error", "Parse the config" }, "a stuck agent's alert: its kind's icon")
	same({ meta.children[1].text, meta.children[2].text }, { "a1", "looks stuck: no activity from its agent for a while" }, "line 2: id, why")
	eq(m.node(row(m, "a1 looks")).attrs["aria-label"], "alert, Parse the config, a1, looks stuck: no activity from its agent for a while", "the kind in the aria-label")
	lacks(m.text(), "working", "no state word drawn")
	lacks(m.text(), "alert", "no kind word drawn")
end)

case("a project with no session and nothing needing you has no section, even with its loop running", function(w)
	local m = scene(w, "side-idle")
	lacks(m.text(), "alpha", "the running project with no rows is not shown")
	has(m.text(), "beta", "the one with a row")
	eq(#rows(m), 1, "its row")
end)

case("a list longer than the summary keeps says how many more the dashboard has", function(w)
	local m = scene(w, "side-many")
	local needs = 0
	for _, r in rows(m) do
		needs += if string.find(r.text, "^Waiting") then 1 else 0
	end
	eq(needs, 20, "Needs you rows drawn")
	has(m.text(), "5 more in the dashboard", "the left-out count")
	eq(w.mounts.roundhouse.node("head"), nil, "no totals line: the status bar indicator counts them")
end)

case("no summary says Roundhouse isn't connected; nothing running and nothing needing you says so, projects listed or not; the tower's own outage shows above the rows", function(w)
	local m = scene(w, nil)
	has(m.text(), "Roundhouse isn't connected", "the empty state with no summary")
	eq(#rows(m), 0, "rows with no summary")
	write(w, "side-empty")
	w.advance(2000)
	lacks(m.text(), "isn't connected", "once a summary is there")
	has(m.text(), "Nothing running", "the empty state with none listed")
	local data = decode(FIXTURES.side)
	data.sidebar.needs, data.sidebar.sessions, data.sidebar.groups = {}, {}, {}
	w.kv.set("summary", { at = fake.EPOCH + w.now // 1000, sidebar = data.sidebar })
	w.advance(2000)
	has(m.text(), "Nothing running", "the empty state with projects listed and no work")
	lacks(m.text(), "alpha", "no project row")
	write(w, "side-down")
	w.advance(2000)
	has(m.text(), "roundhouse tower --watch exited 1", "the outage's error above the rows")
	eq(#rows(m), 2, "the outage's last rows still drawn: its two sessions")
end)

case("a summary the host half stopped setting shows how old it is after 35 s above the rows, and is live again once it sets it", function(w)
	local m = scene(w, "side")
	w.advance(34000)
	lacks(m.text(), "Not updated", "at 34 s")
	w.advance(4000)
	has(m.text(), "Not updated for 38 s", "at 38 s")
	eq(#rows(m), 4, "its rows still drawn")
	w.advance(60000)
	has(m.text(), "Not updated for 1 min", "a minute and more")
	write(w, "side")
	w.advance(2000)
	lacks(m.text(), "Not updated", "set again")
end)

case("a summary that isn't one (no sidebar, no time) reads as missing", function(w)
	w.kv.set("summary", "torn")
	local m = scene(w, nil)
	has(m.text(), "isn't connected", "not a table")
	w.kv.set("summary", { at = fake.EPOCH })
	w.advance(2000)
	has(m.text(), "isn't connected", "no sidebar")
	w.kv.set("summary", { sidebar = decode(FIXTURES.side).sidebar })
	w.advance(2000)
	has(m.text(), "isn't connected", "no time")
end)

-- ---- one reader, one mount

case("each window reads the summary once per 2 s whatever is mounted, and updates the mount only when what it draws changed", function(w)
	local m = scene(w, "side")
	local reads = summaryReads(w)
	w.advance(10000)
	eq(summaryReads(w) - reads, 5, "reads in 10 s")
	eq(m.updates, nil, "updates while nothing changed")
	write(w, "side-many")
	w.advance(2000)
	eq(m.updates, 1, "updates once it changed")
end)

case("Toggle sidebar hides and shows it in this window and every window's next read; toggling again and again keeps one mount and one reader", function(w)
	local m = scene(w, "side")
	w.commands.toggle.run(w.cx)
	eq(w.mounts.roundhouse, nil, "hidden")
	eq(w.kv.get("shown"), false, "kv shown off for every window")
	for _ = 1, 3 do
		w.commands.toggle.run(w.cx)
		w.commands.toggle.run(w.cx)
	end
	w.commands.toggle.run(w.cx)
	yes(w.mounts.roundhouse and w.mounts.roundhouse ~= m, "shown again, a new instance")
	local reads = summaryReads(w)
	w.advance(10000)
	eq(summaryReads(w) - reads, 5, "reads in 10 s after the toggles: one timer")
	-- another window turns it off: this one follows on its next read, then on again
	w.kv.set("shown", false)
	w.advance(2000)
	eq(w.mounts.roundhouse, nil, "unmounted on the next read")
	w.kv.set("shown", true)
	w.advance(2000)
	yes(w.mounts.roundhouse, "mounted again on the next read")
end)

case("a window that opens or a reload mounts it while it's on, and not while it's off", function(w)
	scene(w, "side", { shown = false })
	eq(w.mounts.roundhouse, nil, "off: no mount")
	w.advance(4000)
	eq(w.mounts.roundhouse, nil, "off: none on the reads")
	w.kv.set("shown", true)
	w.fire("window_start")
	yes(w.mounts.roundhouse, "a window opening with it on")
end)

case("a mount that fails leaves the sidebar off in that window until the next toggle", function(w)
	local m = scene(w, "side")
	w.mounts.roundhouse = nil
	m.spec.closed("failed", "boom", w.cx)
	w.advance(4000)
	eq(w.mounts.roundhouse, nil, "no remount on the reads")
	w.commands.toggle.run(w.cx)
	w.commands.toggle.run(w.cx)
	yes(w.mounts.roundhouse, "mounted again by the toggle")
end)

case("a kv read that fails (kv.json torn) keeps the sidebar mounted with its rows, and a toggle meanwhile still hides it", function(w)
	local m = scene(w, "side")
	local kv = w.tern.kv
	local real = rawget(kv, "get")
	rawset(kv, "get", function()
		error("EOF while parsing a list at line 1 column 14", 0)
	end)
	w.advance(4000)
	eq(w.mounts.roundhouse, m, "the same mount through two failed reads")
	eq(#rows(m), 4, "its rows still drawn")
	w.commands.toggle.run(w.cx)
	eq(w.mounts.roundhouse, nil, "the toggle read it as on, so it hid it")
	rawset(kv, "get", real)
	eq(w.kv.get("shown"), false, "kv shown off")
end)

-- ---- what a press does

case("a stuck agent's row shows its tab, switching Tern session; its d key opens its selection in the dashboard", function(w)
	w.sessionList = { { id = 1, name = "Default", current = true, tabs = { 1 } }, { id = 2, name = "loops", current = false, tabs = { 3 } } }
	w.tabOf[7] = 3
	local m = scene(w, "side")
	m.click(row(m, "a1 looks"))
	eq(w.focused, 7, "the agent's pane focused")
	yes(w.sessionList[2].current, "its Tern session shown")
	eq(#w.newBlocks, 0, "no dashboard opened")
	-- no dashboard open: one opens with the item as its argument
	m.focus(row(m, "a1 looks"))
	m.choose("Show in the dashboard")
	same(w.newBlocks[1], { kind = "roundhouse.loops", args = { "item", "run r1" }, how = "beside" }, "the dashboard opened on the item")
	-- one open: it's shown and told
	w.panes, w.tabOf[5] = { 5 }, 1
	m.focus(row(m, "a2 generator"))
	m.choose("Show in the dashboard")
	eq(#w.newBlocks, 1, "no second dashboard")
	eq(w.focused, 5, "the dashboard shown")
	same(w.events[#w.events], { pane = 5, ev = { ev = "action", act = "item", value = "run r2" } }, "the dashboard told the item")
end)

case("a question opens the dashboard on it, open or not", function(w)
	local m = scene(w, "side")
	m.click(row(m, "q1 Which"))
	same(w.newBlocks[1].args, { "item", "ask /r/beta#q1" }, "a closed dashboard opened on the question")
	w.panes, w.tabOf[5] = { 5 }, 1
	m.click(row(m, "q1 Which"))
	same(w.events[#w.events].ev, { ev = "action", act = "item", value = "ask /r/beta#q1" }, "an open dashboard told the question")
	lacks(m.text(), "Dashboard", "the panel has no Dashboard button")
	eq(#w.newBlocks, 1, "no dashboard opened while one is open")
end)

case("a session whose tab is gone opens its dashboard selection; with no roundhouse plugin loaded that says so", function(w)
	local m = scene(w, "side")
	m.click(row(m, "a2 generator")) -- w.tabOf has no pane 8
	same(w.newBlocks[1].args, { "item", "run r2" }, "the dashboard opened on the session")
	w.noBlock = true
	m.click(row(m, "a2 generator"))
	eq(w.toasts[#w.toasts].text, "The roundhouse plugin is not loaded on this host", "the toast")
end)

case("a press on an item the summary no longer lists says so, opens nothing and redraws", function(w)
	w.tabOf[7] = 3
	local m = scene(w, "side")
	local stale = row(m, "a1 looks")
	write(w, "side-empty") -- written since the last read: the rows on screen are gone
	m.click(stale)
	eq(w.focused, nil, "no tab shown")
	eq(#w.newBlocks, 0, "no dashboard opened")
	eq(w.toasts[1].text, "That item is no longer listed", "the toast")
	has(m.text(), "Nothing running", "redrawn at once")
end)

-- ---- keys

case("↓ and ↑ move focus from row to row across the lists, Home and End to the first and last; nothing claims them outside the rows", function(w)
	local m = scene(w, "side")
	local list = rows(m)
	eq(m.press("down"), false, "↓ with focus outside the sidebar")
	m.focus(list[1].key)
	m.press("down")
	eq(m.focused, list[2].key, "↓ from the first")
	m.press("down")
	eq(m.focused, list[3].key, "↓ again, on to the third row")
	m.press("up")
	eq(m.focused, list[2].key, "↑")
	m.press("end")
	eq(m.focused, list[#list].key, "End")
	m.press("down")
	eq(m.focused, list[#list].key, "↓ at the last stays")
	m.press("home")
	eq(m.focused, list[1].key, "Home")
	m.press("up")
	eq(m.focused, list[1].key, "↑ at the first stays")
	eq(m.press("down"), true, "a claimed key")
	yes(m.node(list[2].key).binds.click, "a row is a button its click opens (↵ and Space press it)")
end)

case("a redraw keeps a row's node and its place; a row gone takes its focus with it", function(w)
	local m = scene(w, "side")
	local key = row(m, "a2 generator")
	local node = m.node(key)
	m.focus(key)
	write(w, "side-down")
	w.advance(2000)
	yes(m.node(key) == node, "the session row's node kept through the update")
	write(w, "side-empty")
	w.advance(2000)
	eq(m.node(key), nil, "the row removed")
	eq(m.press("down"), false, "↓ with its row gone")
end)

-- ---- roundhouse's side: the summary and the dashboard's item

-- What the block asked its window to open (roundhouse://project/… links), in order.
local function opens(w: any): { string }
	local out = {}
	for _, e in w.events do
		if e.open then
			table.insert(out, e.open)
		end
	end
	return out
end

-- roundhouse's host half with alpha and beta listed, its watcher's first answer `fixture`, and a block open in pane 5
-- when `open`: (watcher, block).
local function hostScene(w: any, fixture: string, open: boolean?): (any, any)
	w.respond(function(call)
		return if table.find(call.argv, "--dry-run") then { status = 1, stdout = '{"error":"no preview here"}' } else nil
	end)
	w.kv.set("projects", { { path = ALPHA }, { path = "/r/beta" } })
	w.load("host")
	local b = if open then w.open(5) else nil
	w.flush()
	local watcher = w.children[1]
	w.say(watcher, FIXTURES[fixture])
	return watcher, b
end

case("the host half sets kv summary on each answer that changes it and the outage, and again on each 10 s backstop", function(w)
	local watcher = hostScene(w, "side")
	local doc = w.kv.get("summary")
	same(doc.sidebar, decode(FIXTURES.side).sidebar, "the answer's sidebar")
	eq(doc.at, fake.EPOCH, "set now")
	w.advance(5000)
	w.say(watcher, FIXTURES.side)
	eq(w.kv.get("summary").at, fake.EPOCH, "the same answer again doesn't set it")
	w.advance(5000)
	eq(w.kv.get("summary").at, fake.EPOCH + 10, "set again by the backstop, unchanged")
	w.say(watcher, FIXTURES["side-many"])
	same(w.kv.get("summary").sidebar, decode(FIXTURES["side-many"]).sidebar, "the next answer's")
	w.say(watcher, FIXTURES["side-down"])
	same(w.kv.get("summary").sidebar, decode(FIXTURES["side-down"]).sidebar, "the outage's")
end)

case("a summary over 256 KiB isn't set", function(w)
	local watcher = hostScene(w, "side")
	local data = decode(FIXTURES["side-many"])
	data.sidebar.pad = string.rep("x", 300 * 1024)
	w.say(watcher, encode(data))
	same(w.kv.get("summary").sidebar, decode(FIXTURES.side).sidebar, "the earlier summary stays")
end)

case("what the host half sets is what the sidebar draws", function(w)
	hostScene(w, "side")
	w.kv.set("shown", true)
	w.load("window")
	w.flush()
	has(w.mounts.roundhouse.text(), "Parse the config a1 looks stuck", "the sidebar")
end)

case("the dashboard opened with an item once the answer is in: a waiting agent's request opens its Project block, a session its details dialog", function(w)
	w.kv.set("projects", { { path = ALPHA }, { path = "/r/beta" } })
	w.respond(function(call)
		return if table.find(call.argv, "--dry-run") then { status = 1, stdout = '{"error":"no preview here"}' } else nil
	end)
	w.load("host")
	local b = w.open(5, { "item", "run r1" })
	local c = w.open(6, { "item", "run r2" })
	w.flush()
	eq(#opens(w), 0, "nothing before the answer")
	w.say(w.children[1], FIXTURES.side)
	local b0, c0 = b.mount.model.nav.entry, c.mount.model.nav.entry
	same(opens(w), { "roundhouse://project/%2Fr%2Falpha/need/run%20r1" }, "r1, a waiting agent's request: alpha's Project block on it, and only that")
	eq(b0, "overview", "its dashboard stays on the table")
	eq(b.mount.node("shell/veil/dialog"), nil, "with no dialog")
	eq(c0, ALPHA, "r2, a session: its project's row")
	yes(c.mount.node("shell/veil/dialog"), "with its details dialog")
end)

case("an open dashboard told an item acts on it: a request opens its Project block, a session its details dialog; one it no longer lists says so and changes nothing", function(w)
	local _, b = hostScene(w, "side", true)
	b.event({ ev = "action", act = "item", value = "ask /r/beta#q1" })
	same(opens(w), { "roundhouse://project/%2Fr%2Fbeta/need/ask%20%2Fr%2Fbeta%23q1" }, "the question: beta's Project block on it")
	eq(b.mount.node("shell/veil/dialog"), nil, "no dialog")
	b.event({ ev = "action", act = "item", value = "run r2" })
	eq(b.mount.model.nav.entry, ALPHA, "the session: its project's row")
	yes(b.mount.node("shell/veil/dialog"), "its details dialog")
	eq(#opens(w), 1, "no other block asked for")
	b.event({ ev = "action", act = "item", value = "run gone" })
	eq(w.toasts[#w.toasts].text, "That item is no longer listed", "the toast")
end)

-- ---- the status bar: the indicator and its popover

local IND, POP = "roundhouse-indicator", "roundhouse-popover"

-- The mount's project control buttons (class rhs-ctl) in tree order: { key, text }.
local function ctls(m: any): { any }
	local out = {}
	local function walk(n: any)
		if n.classes == "rhs-ctl" then
			table.insert(out, { key = n.key, text = n.text })
		end
		for _, c in n.children do
			walk(c)
		end
	end
	walk(m.node(""))
	return out
end

local function texts(list: { any }): { string }
	local out = {}
	for _, r in list do
		table.insert(out, r.text)
	end
	return out
end

-- A scene with only the indicator on (the sidebar off) and pane 3 focused; (the indicator's mount).
local function barScene(w: any, fixture: string?): any
	w.focused, w.tabOf[3] = 3, 1
	scene(w, fixture, { shown = false })
	return w.mounts[IND]
end

case("the indicator is one status bar button: busy/slots and a badge of how many need you, toned by what it knows", function(w)
	local panel = scene(w, "side")
	local ind = w.mounts[IND]
	yes(panel, "the sidebar too")
	eq(ind.slot, "statusbar.widget", "its slot")
	eq(ind.entry, "indicator", "its entry")
	eq(ind.text(), "2/2 2", "busy/slots, then the needs-you badge")
	eq(ind.node("ind").attrs["data-tone"], "ok", "a live summary")
	write(w, "side-many")
	w.advance(2000)
	eq(ind.text(), "idle 25", "no loop running, 25 waiting")
	eq(ind.node("ind").attrs["data-tone"], "muted", "idle")
	write(w, "side-down")
	w.advance(2000)
	eq(ind.text(), "2/2", "the outage's last rows, nothing needing you")
	eq(ind.node("ind").attrs["data-tone"], "warning", "the tower's own outage")
	write(w, "side-empty")
	w.advance(2000)
	eq(ind.text(), "no projects", "nothing listed")
	write(w, "side")
	w.advance(2000 + 38000)
	eq(ind.text(), "stale 2", "a summary nobody writes any more")
	eq(ind.node("ind").attrs["data-tone"], "warning", "stale")
end)

case("with no summary the indicator says Roundhouse isn't connected, and is live once it is set", function(w)
	local ind = barScene(w, nil)
	eq(ind.text(), "not connected", "no summary")
	eq(ind.node("ind").attrs["data-tone"], "muted", "muted")
	write(w, "side")
	w.advance(2000)
	eq(ind.text(), "2/2 2", "set")
end)

case("the popover keeps its head: name, totals and Dashboard (the Overview), and its stale badge", function(w)
	local ind = barScene(w, "side")
	ind.click("ind")
	local pop = w.mounts[POP]
	has(pop.text(), "Roundhouse", "the name")
	has(pop.text(), "1 loop running · 2/2 busy · 2 need you", "the totals")
	lacks(pop.text(), "not updated", "live")
	w.advance(40000)
	has(w.mounts[POP].text(), "not updated for", "the stale badge")
	w.panes, w.tabOf[5] = { 5 }, 1
	w.mounts[POP].click("pop/head/top/dashboard")
	same(w.events[#w.events].ev, { ev = "action", act = "back" }, "Dashboard: the Overview")
end)

case("a press opens the overview in the status bar's popover from the sidebar's rows and each project's own controls, starting nothing", function(w)
	local ind = barScene(w, "side")
	local started, children = #w.calls, #w.children
	ind.click("ind")
	local pop = w.mounts[POP]
	yes(pop, "the popover is mounted")
	eq(pop.slot, "statusbar.popover", "its slot")
	eq(pop.model.popover, true, "drawn as a popover")
	eq(pop.entry, "overview", "the sidebar's program, as its own entry")
	same(texts(rows(pop)), {
		"alert a1 Parse the config alpha · looks stuck: no activity from its agent for a while",
		"question q1 Name the parser beta · Which name for q1?",
		"looks stuck a1 Parse the config alpha · generator",
		"working a2 Check the parser alpha · generator",
		"alpha 1 2/2 · running",
		"beta 1 0/? · stopped",
	}, "the sidebar's rows")
	same(texts(ctls(pop)), { "Pause", "Stop" }, "alpha's loop controls (beta's stopped loop has none)")
	eq(#w.calls, started, "no process run by opening it")
	eq(#w.children, children, "no watcher started")
	eq(#w.newBlocks, 0, "no dashboard opened")
	eq(w.mounts.roundhouse, nil, "the sidebar panel isn't mounted by it")
end)

case("in the popover a project opens its page in the dashboard, open or not", function(w)
	local ind = barScene(w, "side")
	ind.click("ind")
	local pop = w.mounts[POP]
	pop.click(row(pop, "beta 1"))
	same(w.newBlocks[1].args, { "project", "/r/beta" }, "a closed dashboard opened on the project")
	w.panes, w.tabOf[5] = { 5 }, 1
	ind.click("ind")
	pop = w.mounts[POP]
	pop.click(row(pop, "alpha 1"))
	same(w.events[#w.events].ev, { ev = "action", act = "project", value = ALPHA }, "an open dashboard told the project")
	eq(#w.newBlocks, 1, "no dashboard opened while one is open")
end)

case("Escape or a press outside gives focus back to the pane that had it; the indicator pressed again does the same", function(w)
	local ind = barScene(w, "side")
	ind.click("ind")
	w.focused = nil -- focus moved into the popover
	w.dismiss(POP)
	eq(w.focused, 3, "focus back after Escape")
	eq(w.mounts[POP], nil, "closed")
	ind.click("ind")
	w.focused = nil
	ind.click("ind")
	eq(w.mounts[POP], nil, "closed by the indicator")
	eq(w.focused, 3, "focus back")
	-- the pane's tab is gone: nothing to focus
	ind.click("ind")
	w.focused, w.tabOf[3] = nil, nil
	w.dismiss(POP)
	eq(w.focused, nil, "a gone pane is left alone")
end)

case("the open popover is refreshed in place on the one read, not remounted", function(w)
	local ind = barScene(w, "side")
	ind.click("ind")
	local pop = w.mounts[POP]
	local reads = summaryReads(w)
	w.advance(2000)
	eq(summaryReads(w) - reads, 1, "one read per 2 s with a popover open")
	eq(pop.updates, nil, "nothing changed, nothing sent")
	write(w, "side-many")
	w.advance(2000)
	yes(w.mounts[POP] == pop, "the same instance")
	eq(pop.updates, 1, "updated once")
	has(pop.text(), "25 need you", "the new summary")
	write(w, "side-empty")
	w.advance(2000)
	has(pop.text(), "No projects yet", "no projects")
	eq(#ctls(pop), 0, "no controls")
	w.kv.set("indicator", false)
	w.advance(2000)
	eq(w.mounts[POP], nil, "the popover goes with its indicator")
	eq(w.mounts[IND], nil, "the indicator off")
end)

case("a project's Pause and Stop are handed to the dashboard, which presses them: it's shown, or opened with the control, and the popover ends", function(w)
	local ind = barScene(w, "side")
	ind.click("ind")
	local pop = w.mounts[POP]
	pop.click(ctls(pop)[1].key)
	same(w.newBlocks[1], { kind = "roundhouse.loops", args = { "ctl", "pause", ALPHA }, how = "beside" }, "no dashboard open: one opens with the control")
	eq(w.mounts[POP], nil, "the popover ended")
	eq(w.focused, 3, "focus not moved by closing it")
	ind.click("ind")
	pop = w.mounts[POP]
	w.panes, w.tabOf[5] = { 5 }, 1
	pop.click(ctls(pop)[2].key)
	eq(#w.newBlocks, 1, "no second dashboard")
	eq(w.focused, 5, "the dashboard shown")
	same(w.events[#w.events], { pane = 5, ev = { ev = "action", act = "ctl", value = "stop " .. ALPHA } }, "it's told Stop, whose modal is its own")
end)

case("a control, project or item the summary no longer lists says so, opens nothing and leaves the popover redrawn", function(w)
	w.tabOf[7] = 3
	local ind = barScene(w, "side")
	ind.click("ind")
	local pop = w.mounts[POP]
	local pause = ctls(pop)[1].key
	write(w, "side-empty") -- written since the last read
	pop.click(pause)
	eq(w.toasts[1].text, "That loop no longer offers it", "the toast")
	eq(#w.newBlocks, 0, "no dashboard opened")
	yes(w.mounts[POP], "the popover stays")
	has(pop.text(), "No projects yet", "redrawn at once")
	write(w, "side")
	w.advance(2000)
	local item = row(pop, "alert a1")
	write(w, "side-empty")
	pop.click(item)
	eq(w.toasts[2].text, "That item is no longer listed", "an item that went too")
	eq(w.focused, 3, "no tab shown")
end)

case("in the popover a session whose tab went opens its dashboard selection, and a tab that's there is shown", function(w)
	w.sessionList = { { id = 1, name = "Default", current = true, tabs = { 1 } }, { id = 2, name = "loops", current = false, tabs = { 3 } } }
	local ind = barScene(w, "side")
	ind.click("ind")
	local pop = w.mounts[POP]
	pop.click(row(pop, "alert a1")) -- pane 7's tab is gone
	same(w.newBlocks[1].args, { "item", "run r1" }, "the dashboard opened on it")
	eq(w.mounts[POP], nil, "ended")
	w.tabOf[7] = 3
	ind.click("ind")
	pop = w.mounts[POP]
	pop.click(row(pop, "alert a1"))
	eq(w.focused, 7, "its tab shown")
	yes(w.sessionList[2].current, "in its Tern session")
	eq(#w.newBlocks, 1, "no dashboard")
end)

case("Toggle status bar indicator takes the button away in every window's next read, and brings it back", function(w)
	local ind = barScene(w, "side")
	yes(ind, "on by default")
	w.commands["toggle-indicator"].run(w.cx)
	eq(w.mounts[IND], nil, "off")
	eq(w.kv.get("indicator"), false, "kv indicator for every window")
	w.advance(10000)
	eq(w.mounts[IND], nil, "stays off")
	w.kv.set("indicator", true)
	w.advance(2000)
	yes(w.mounts[IND], "on again on the next read")
	-- a mount that fails stays off in this window until the next toggle
	local m = w.mounts[IND]
	w.mounts[IND] = nil
	m.spec.closed("failed", "boom", w.cx)
	w.advance(4000)
	eq(w.mounts[IND], nil, "no remount on the reads")
	w.commands["toggle-indicator"].run(w.cx)
	w.commands["toggle-indicator"].run(w.cx)
	yes(w.mounts[IND], "mounted again by the toggles")
end)

case("roundhouse's status-line segment is off while this window's indicator is mounted, and back once it's toggled off or its mount failed", function(w)
	local data = decode(FIXTURES.side)
	w.kv.set("tower", { sessions = data.sessions, status = data.status, carly = data.carly })
	w.load("window")
	w.flush()
	yes(w.mounts[IND], "the indicator is on by default")
	eq(w.status({ pane = 3, cwd = ALPHA }), nil, "none while the indicator shows the loops")
	w.commands["toggle-indicator"].run(w.cx)
	yes(w.status({ pane = 3, cwd = ALPHA }), "back once the indicator is toggled off")
	w.commands["toggle-indicator"].run(w.cx)
	eq(w.status({ pane = 3, cwd = ALPHA }), nil, "none again with it on")
	local m = w.mounts[IND]
	w.mounts[IND] = nil
	m.spec.closed("failed", "boom", w.cx)
	yes(w.status({ pane = 3, cwd = ALPHA }), "back when its mount failed")
end)

case("the dashboard presses the control it's told: Pause runs, Stop asks in its own modal, one its loop doesn't offer says so", function(w)
	local _, b = hostScene(w, "side", true)
	b.event({ ev = "action", act = "ctl", value = "pause " .. ALPHA })
	local runs = w.callsWith("--pause")
	eq(#runs, 1, "Pause ran")
	eq(runs[1].cwd, ALPHA, "in the project")
	w.reply(runs[1], { status = 0 })
	b.event({ ev = "action", act = "ctl", value = "stop " .. ALPHA })
	yes(b.mount.node("shell/veil/dialog"), "Stop's dialog open")
	has(b.mount.text(), "Stop alpha", "for alpha")
	eq(#w.callsWith("--stop"), 0, "Stop runs nothing until a choice")
	b.event({ ev = "action", act = "ctl", value = "resume " .. ALPHA })
	eq(w.toasts[#w.toasts].text, "That loop no longer offers it", "a loop that isn't paused offers no Resume")
	b.event({ ev = "action", act = "ctl", value = "pause /r/none" })
	eq(w.toasts[#w.toasts].text, "That project is no longer listed", "a project that isn't listed")
end)

case("the dashboard opened with a control presses it once its answer is in", function(w)
	w.kv.set("projects", { { path = ALPHA }, { path = "/r/beta" } })
	w.respond(function(call)
		return if table.find(call.argv, "--dry-run") then { status = 1, stdout = '{"error":"no preview here"}' } else nil
	end)
	w.load("host")
	local b = w.open(5, { "ctl", "stop", ALPHA })
	w.flush()
	eq(b.mount.model.go, nil, "nothing before the answer")
	w.say(w.children[1], FIXTURES.side)
	eq(b.mount.model.go.confirm, "stop", "Stop's dialog asked for")
	yes(b.mount.node("shell/veil/dialog"), "Stop's dialog open")
	has(b.mount.text(), "Stop alpha", "for alpha")
end)

case("Roundhouse: Quick overview opens and closes the overview from the palette, and is listed only while the indicator is on", function(w)
	barScene(w, "side")
	yes(w.commands.quick.available(), "listed with the indicator on")
	w.commands.quick.run(w.cx)
	yes(w.mounts[POP], "opened")
	w.focused = nil
	w.commands.quick.run(w.cx)
	eq(w.mounts[POP], nil, "closed by the second")
	eq(w.focused, 3, "focus back on the pane that had it")
	w.kv.set("indicator", false)
	eq(w.commands.quick.available(), false, "not listed with the indicator off")
end)
