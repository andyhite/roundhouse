--!strict
-- The entry points of the `roundhouse.loops` block's dashboard: roundhouse's own window half (its palette commands, the
-- status-line segment's command, roundhouse://issue links and Find…, in one world with its host half and the block) and the
-- sidebar package's window (its rows and the popover's, a world of their own sharing roundhouse's data folder and kv). Each
-- opens a block with args when none is open, else hands the open one an `action` event (cx.session:event); the block turns
-- either into its dashboard's go: the right project, tab, row or strip, what's gone said so. FIXTURES `route` is a real
-- towerView answer (test/tern/ui/dashboard/entry-points.fixtures.js).
local fake, FIXTURES = ...
local case, eq, same, yes, has = fake.case, fake.eq, fake.same, fake.yes, fake.has
local decode, encode = fake.jsonDecode, fake.jsonEncode

local ALPHA, BETA = "/r/alpha", "/r/beta"
local A = "%2Fr%2Falpha"
local RAIL = "shell/body/rail/"
local BQ1 = "ask /r/beta#q1"
local BLOCK = "roundhouse.loops"

-- roundhouse's host and window halves in one world, alpha and beta listed, the watcher's answer `fixture` drawn; no block
-- open. `roundhouse issue <id> --json` and the forms' reads answered.
local function scene(w: any, fixture: string): any
	w.kv.set("projects", { { path = ALPHA }, { path = BETA } })
	w.respond(function(call)
		if call.argv[3] == "issue" then
			return { stdout = encode({ id = call.argv[4], title = "Port the rows", status = "building", labels = {}, comments = {}, attachments = {}, body = "" }) }
		end
		return if table.find(call.argv, "candidates") or table.find(call.argv, "config") or table.find(call.argv, "--pause") then { status = 0, stdout = "{}" } else nil
	end)
	-- The status-line segment is off while this window's indicator is mounted (and it is by default): off here, so the
	-- segment is there; sidebar() turns the indicator and sidebar on.
	w.kv.set("indicator", false)
	w.load("host")
	w.load("window")
	w.flush()
	local watcher = w.children[1]
	w.say(watcher, FIXTURES[fixture])
	return watcher
end

local function current(m: any): string?
	for _, c in m.node("shell/body/rail").children do
		if c.attrs["aria-current"] == "page" then
			return string.match(c.key, "[^/]+$")
		end
	end
	return nil
end

local function tab(m: any): string?
	for _, c in m.node("shell/body/page/tabs").children do
		if c.attrs["aria-selected"] == "true" then
			return string.match(c.key, "[^/]+$")
		end
	end
	return nil
end

local function opened(w: any): { string }
	local out = {}
	for _, b in w.newBlocks do
		table.insert(out, b.kind)
	end
	return out
end

-- Runs an entry point twice, each time checked by check(mount, how): with no block open (a block opens with the args the
-- window gave: the first answer is in, so the block's init acts on them once its timer runs), then, moved away to Needs
-- you, with the block open in pane 5 (it hears an action event in that pane and no second block opens).
local function both(w: any, run: () -> (), check: (any, string) -> ())
	local was = #w.newBlocks
	run()
	eq(#w.newBlocks, was + 1, "a block opened")
	eq(w.newBlocks[#w.newBlocks].kind, BLOCK, "the loops block")
	local b = w.open(5, w.newBlocks[#w.newBlocks].args)
	w.tabOf[5] = 1
	w.flush()
	check(b.mount, "new block")
	b.mount.click(RAIL .. "needs")
	local events = #w.events
	run()
	eq(#w.newBlocks, was + 1, "no second block")
	eq(w.events[events + 1].pane, 5, "the open block's pane")
	eq(w.events[events + 1].ev.ev, "action", "an action event")
	w.advance(300) -- the host's inbox poll applies it
	check(b.mount, "open block")
	w.close(5)
end

-- ---- roundhouse's window half

case("Open overview, the status segment's command and Go to project: the Overview, and the project the focused pane's folder is in, a worktree's too", function(w)
	scene(w, "route")
	yes(w.status({ cwd = "/r/alpha/.worktrees/c1" }), "the status-line segment in a worktree")
	both(w, function()
		w.commands.loops.run(w.cx)
	end, function(m, how)
		eq(current(m), "overview", `{how}: the Overview`)
	end)
	w.paneInfo[3] = { pane = 3, cwd = "/r/alpha/.worktrees/c1" }
	both(w, function()
		w.focused = 3
		w.commands["open-project"].run(w.cx)
	end, function(m, how)
		eq(current(m), A, `{how}: alpha's page`)
		eq(tab(m), "sessions", `{how}: its first tab`)
	end)
end)

case("a remount of the block's pane (Tern reloading a paused UI entry) keeps the page you went to after an entry point, not the entry point's", function(w)
	scene(w, "route")
	w.commands.loops.run(w.cx)
	local b = w.open(5, w.newBlocks[#w.newBlocks].args)
	w.flush()
	eq(current(b.mount), "overview", "Open overview's Overview")
	b.mount.click(RAIL .. "needs")
	b.remount()
	eq(current(b.mount), "needs", "still Needs you")
	b.mount.click(RAIL .. A)
	b.remount()
	eq(current(b.mount), A, "still alpha's page")
	w.close(5)
end)

case("Go to project from a folder in no project says so and moves nothing; a pane with no folder says so at once", function(w)
	scene(w, "route")
	w.paneInfo[3] = { pane = 3, cwd = "/elsewhere" }
	w.focused = 3
	w.commands["open-project"].run(w.cx)
	local b = w.open(5, w.newBlocks[1].args)
	w.flush()
	eq(w.toasts[#w.toasts].text, "No Roundhouse project here", "said")
	eq(current(b.mount), "overview", "still the Overview")
	w.paneInfo[4] = { pane = 4 }
	w.focused = 4
	w.commands["open-project"].run(w.cx)
	eq(w.toasts[#w.toasts].text, "The focused pane has no working directory", "said")
	eq(#w.newBlocks, 1, "no block")
end)

case("Add project… and Settings open their pages, the block asking for what each reads; Stop all opens the Overview with its strip", function(w)
	scene(w, "route")
	both(w, function()
		w.commands.add.run(w.cx)
	end, function(m, how)
		eq(current(m), "add", `{how}: Add project`)
	end)
	yes(#w.callsWith("candidates") >= 2, "its choices asked")
	both(w, function()
		w.commands.settings.run(w.cx)
	end, function(m, how)
		eq(current(m), "settings", `{how}: Settings`)
	end)
	yes(#w.callsWith("config") >= 2, "its page read")
	both(w, function()
		w.commands["stop-all"].run(w.cx)
	end, function(m, how)
		eq(current(m), "overview", `{how}: the Overview`)
		yes(m.node("shell/body/page/all/confirm"), `{how}: Stop all's strip`)
	end)
end)

case("a roundhouse://issue link (a lens row's) opens the project's Issues tab with the issue selected, its sheet open and its detail read; one no longer listed says so", function(w)
	scene(w, "route")
	both(w, function()
		same(w.link({ url = "roundhouse://issue/%2Fr%2Falpha%2F.worktrees%2Fc1%2Fsrc/c1", pane = 3 }, w.cx), { handled = true }, "the link claimed")
	end, function(m, how)
		eq(current(m), A, `{how}: alpha`)
		eq(tab(m), "issues", `{how}: its Issues tab`)
		eq(m.node("shell/body/page/tab/issues/body/list/c1").attrs["aria-selected"], "true", `{how}: c1 selected`)
		yes(m.node("shell/body/page/tab/issues/body/sheet"), `{how}: its sheet`)
	end)
	local read = false
	for _, c in w.calls do
		read = read or (c.argv[3] == "issue" and c.argv[4] == "c1" and c.argv[5] == "--json")
	end
	yes(read, "its detail read")
	w.link({ url = "roundhouse://issue/%2Fr%2Falpha/zz", pane = 3 }, w.cx)
	local b = w.open(5, w.newBlocks[#w.newBlocks].args)
	w.flush()
	eq(w.toasts[#w.toasts].text, "That issue is no longer listed", "said")
	eq(tab(b.mount), "issues", "its tab still")
end)

case("Find… opens a project's page, an issue's Issues tab with it selected", function(w)
	scene(w, "route")
	local function pick(label: string)
		w.commands.find.run(w.cx)
		local p = w.picks[#w.picks]
		local item = nil
		for _, it in p.opts.items do
			if string.find(it.label, label, 1, true) then
				item = it
			end
		end
		p.cb(assert(item, `Find… lists {label}`), nil, w.cx)
	end
	both(w, function()
		pick("u1")
	end, function(m, how)
		eq(current(m), A, `{how}: alpha`)
		eq(tab(m), "issues", `{how}: Issues`)
		eq(m.node("shell/body/page/tab/issues/body/list/u1").attrs["aria-selected"], "true", `{how}: u1 selected`)
	end)
end)

-- ---- the sidebar's presses

-- The same world with the indicator and the sidebar on, read now (window_start syncs at once, as a window opening does).
local function sidebar(w: any): any
	w.kv.set("indicator", true)
	w.kv.set("shown", true)
	w.fire("window_start")
	w.flush()
	return w
end

-- The sidebar's row button whose text holds want, in the part of its key `section` names when given (the popover's
-- "projects/", "needs/"; the panel's "/session ", its sessions' rows).
local function row(m: any, want: string, section: string?): string
	local found = nil
	local function text(n: any): string
		local parts = { n.text }
		for _, c in n.children do
			table.insert(parts, text(c))
		end
		return table.concat(parts, " ")
	end
	local function walk(n: any)
		if not found and n.classes == "rhs-go" and string.find(text(n), want, 1, true) and (not section or string.find(n.key, section, 1, true)) then
			found = n.key
		end
		for _, c in n.children do
			walk(c)
		end
	end
	walk(m.node(""))
	return assert(found, `no row holds {want}`)
end

-- The status bar's popover, opened (the sidebar panel lists no projects: their rows are the popover's).
local function popover(side: any): any
	side.mounts["roundhouse-indicator"].click("ind")
	return side.mounts["roundhouse-popover"]
end

-- A control button of the popover on alpha's project row.
local function ctl(m: any, act: string): string
	local found = nil
	local function walk(n: any)
		if not found and string.find(n.classes or "", "rhs-ctl", 1, true) and string.match(n.key, "/" .. act .. "$") and string.find(n.attrs["aria-label"] or "", "alpha", 1, true) then
			found = n.key
		end
		for _, c in n.children do
			walk(c)
		end
	end
	walk(m.node(""))
	return assert(found, `no {act} control`)
end

case("a sidebar press on a project opens a block on its page with the args it gives, or tells the open block; its row and a Needs you row likewise", function(w)
	scene(w, "route")
	local side = sidebar(w)
	local m = popover(side)
	m.click(row(m, "alpha", "projects/"))
	same(opened(side), { BLOCK }, "no block open: one opens")
	same(side.newBlocks[1].args, { "project", ALPHA }, "on alpha")
	local b = w.open(5, side.newBlocks[1].args)
	w.flush()
	eq(current(b.mount), A, "alpha's page")
	eq(tab(b.mount), "sessions", "on its first tab")
	eq(b.mount.focused, RAIL .. A, "focus on its rail entry")
	eq(decode(w.store.dashboard).entry, ALPHA, "kept for the next block")
	-- the block open: the press is an event for it, and the block moves
	side.panes, side.tabOf[5] = { 5 }, 1
	m = popover(side)
	m.click(row(m, "beta", "projects/"))
	same(side.events[1], { pane = 5, ev = { ev = "action", act = "project", value = BETA } }, "handed to the open block")
	b.event(side.events[1].ev)
	eq(current(b.mount), "%2Fr%2Fbeta", "beta's page")
	m = popover(side)
	m.click(row(m, "q1", "needs/"))
	b.event(side.events[2].ev)
	eq(current(b.mount), "needs", "Needs you")
	eq(b.mount.node("shell/body/page/inbox/body/list/g %2Fr%2Fbeta/" .. (string.gsub(BQ1, "/", "%%2F"))).attrs["aria-selected"], "true", "q1 selected")
end)

case("a session with no tab open opens its project's Sessions tab, it selected and its inspector open; one with a tab shows the tab, handing the block nothing", function(w)
	scene(w, "route")
	local side = sidebar(w)
	local m = side.mounts.roundhouse
	m.click(row(m, "c1", "/session "))
	same(side.newBlocks[1].args[1], "item", "an item")
	local b = w.open(5, side.newBlocks[1].args)
	w.flush()
	eq(current(b.mount), A, "alpha")
	eq(tab(b.mount), "sessions", "Sessions")
	eq(b.mount.node("shell/body/page/tab/sessions/body/list/running/run r1").attrs["aria-selected"], "true", "r1 selected")
	yes(b.mount.node("shell/body/page/tab/sessions/body/sheet/session"), "its inspector open")
	side.tabOf[7] = 1
	local blocks, events = #side.newBlocks, #side.events
	m.click(row(m, "c1", "/session "))
	eq(side.focused, 7, "its tab shown")
	eq(#side.newBlocks + #side.events, blocks + events, "no block opened or told")
end)

case("the popover's Stop opens the block on its project with Stop's strip open and focused, sending nothing; its Pause runs as the block's button does", function(w)
	scene(w, "route")
	local side = sidebar(w)
	side.mounts["roundhouse-indicator"].click("ind")
	local pop = side.mounts["roundhouse-popover"]
	pop.click(ctl(pop, "stop"))
	same(side.newBlocks[1].args, { "ctl", "stop", ALPHA }, "the args")
	local calls = #w.calls
	local b = w.open(5, side.newBlocks[1].args)
	w.flush()
	eq(current(b.mount), A, "alpha's page")
	local strip = "shell/body/page/controls/confirm"
	yes(b.mount.node(strip), "Stop's strip")
	eq(string.sub(b.mount.focused or "", 1, #strip), strip, "focus in it")
	eq(#w.calls, calls, "nothing run")
	-- Pause: the open block hears it as an event and asks the loop, checking what the answer offers
	side.panes, side.tabOf[5] = { 5 }, 1
	side.mounts["roundhouse-indicator"].click("ind")
	pop = side.mounts["roundhouse-popover"]
	pop.click(ctl(pop, "pause"))
	same(side.events[1], { pane = 5, ev = { ev = "action", act = "ctl", value = `pause {ALPHA}` } }, "handed to the open block")
	b.event(side.events[1].ev)
	eq(#w.callsWith("--pause"), 1, "the loop asked to pause")
	eq(current(b.mount), A, "its page shown")
	eq(b.mount.node(strip), nil, "no strip: Pause doesn't ask")
end)

case("a sidebar press on a project no longer listed says so and opens nothing", function(w)
	scene(w, "route")
	local side = sidebar(w)
	local m = popover(side)
	local key = row(m, "alpha", "projects/")
	w.say(w.children[1], FIXTURES["route-long"]) -- another set of projects: alpha's folder is gone
	m.click(key)
	eq(side.toasts[#side.toasts].text, "That project is no longer listed", "said")
	eq(#side.newBlocks + #side.events, 0, "nothing opened or told")
end)

-- ---- long folders

case("long folders: every page draws within Tern's 128-byte UI keys (the Overview, Needs you grouped by project, each project tab) and an entry point still finds its row", function(w)
	w.kv.set("projects", { { path = "/private/var/tmp/roundhouse-tern-501/12860-sPCAQ2/projects/alpha" }, { path = "/private/var/tmp/roundhouse-tern-501/12860-sPCAQ2/projects/beta" } })
	w.respond(function(call)
		return if call.argv[3] == "issue" then { stdout = "{}" } else nil
	end)
	w.load("host")
	w.flush()
	local answer = decode(FIXTURES["route-long"])
	w.say(w.children[1], FIXTURES["route-long"])
	local b = w.open(5, { "item", answer.shell.needs[1].id })
	w.flush()
	local d = b.mount
	eq(current(d), "needs", "Needs you, its row found") -- the fake, as Tern, refuses a key past 128 bytes
	local dir = answer.shell.projects[1].dir
	for _, t in { "sessions", "needs", "issues", "board", "feed" } do
		b.event({ ev = "action", act = "project", value = dir })
		d.click("shell/body/page/tabs/" .. t)
		eq(tab(d), t, t)
	end
	b.event({ ev = "action", act = "back" })
	eq(current(d), "overview", "the Overview")
end)

-- ---- the dashboard's own presses

case("a running session's row on a card with no tab open selects it on its project's Sessions tab; the block stays", function(w)
	scene(w, "route")
	local b = w.open(5)
	local d = b.mount
	d.click(`shell/body/page/cards/{A}/sessions/run r1/go`)
	eq(current(d), A, "alpha")
	eq(tab(d), "sessions", "Sessions")
	eq(d.node("shell/body/page/tab/sessions/body/list/running/run r1").attrs["aria-selected"], "true", "r1 selected")
	eq(#w.newBlocks, 0, "no other block")
end)

-- ---- the host's inbox

case("the inbox: a request is applied once and deleted; a stale one, one for a pane with no block and a malformed one are dropped and deleted", function(w)
	scene(w, "route")
	local b = w.open(5)
	w.flush()
	local dir = "/state/plugin-data/roundhouse/inbox/"
	local now = fake.EPOCH + w.now // 1000
	local function file(name: string, doc: any)
		w.files[dir .. name] = if type(doc) == "string" then doc else encode(doc)
	end
	file("1-a.json", { pane = 5, at = now - 60, ev = { ev = "action", act = "project", value = ALPHA } }) -- stale
	file("2-b.json", { pane = 9, at = now, ev = { ev = "action", act = "project", value = ALPHA } }) -- no such block
	file("3-c.json", "{ torn")
	file("4-d.json", { pane = 5, at = now, ev = { ev = "run", act = "x" } }) -- not an action
	w.advance(300)
	eq(current(b.mount), "overview", "none applied")
	file("5-e.json", { pane = 5, at = fake.EPOCH + w.now // 1000, ev = { ev = "action", act = "project", value = ALPHA } })
	w.advance(300)
	eq(current(b.mount), A, "a fresh request for the open pane applied")
	for _, n in { "1-a", "2-b", "3-c", "4-d", "5-e" } do
		eq(w.files[dir .. n .. ".json"], nil, `{n} deleted`)
	end
end)
