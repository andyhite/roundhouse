--!strict
-- The dashboard preview's entry points while preview mode is on (ROUNDHOUSE_PREVIEW=1): the sidebar's and the popover's
-- presses, the preview's own presses on a project or an item with no tab, and roundhouse's window half (its palette
-- commands, the status-line segment's command, roundhouse://issue) handing its argument over in preview-go.json, which
-- the sidebar package's window half reads (goTick) and opens the preview on (goTo, dashboard.luau's follow): the right
-- project, tab, row or strip; what's gone said so; another window's or an old handoff ignored, none replayed at load;
-- and with preview mode off, nothing changes. FIXTURES `route` is a real towerView answer
-- (cases-dashboard-routes.fixtures.js).
local fake, FIXTURES = ...
local case, eq, same, yes, has = fake.case, fake.eq, fake.same, fake.yes, fake.has
local decode, encode = fake.jsonDecode, fake.jsonEncode

local SIDEBAR = "roundhouse-sidebar"
local DATA = "/state/plugin-data/roundhouse/"
local GO = DATA .. "preview-go.json"
local DASH = "roundhouse-dashboard"
local TOOL = "/roundhouse/bin/roundhouse"
local ALPHA, BETA = "/r/alpha", "/r/beta"
local A = "%2Fr%2Falpha"
local RAIL = "shell/body/rail/"
local BQ1 = "ask /r/beta#q1"

-- The files as roundhouse's host half writes them, from the `route` answer.
local function write(w: any)
	local f = decode(FIXTURES.route).files
	for name, doc in f do
		if name == "sidebar.json" or name == "shell.json" then
			doc.at = fake.EPOCH + w.now // 1000
		end
		w.files[DATA .. name] = encode(doc)
	end
end

-- The sidebar package's window half in preview mode with the files written, the sidebar shown (its mount), a dashboard
-- block open in pane 5 when `open`; `roundhouse issue <id> --json` answered.
local function scene(w: any, open: boolean?): any
	write(w)
	w.paths[TOOL] = {}
	w.respond(function(call)
		return if call.argv[3] == "issue" then { stdout = encode({ id = call.argv[4], title = "Port the rows", status = "building", labels = {}, comments = {}, attachments = {}, body = "" }) } else nil
	end)
	if open then
		w.panes = { 5 }
	end
	w.env.ROUNDHOUSE_PREVIEW = "1"
	w.kv.set("entries", true)
	w.kv.set("indicator", false)
	w.kv.set("shown", true)
	w.load("window")
	w.flush()
	return w.mounts.roundhouse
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
local function popover(w: any): any
	if not w.mounts["roundhouse-indicator"] then
		w.kv.set("indicator", true)
		w.advance(2000)
	end
	w.mounts["roundhouse-indicator"].click("ind")
	return w.mounts["roundhouse-popover"]
end

-- roundhouse's window half hands args over, as toPreview writes it, written `ago` seconds before now in window `key`.
local function handoff(w: any, id: string, args: { string }, key: string?, ago: number?)
	w.files[GO] = encode({ id = id, window = key or "", at = fake.EPOCH + w.now // 1000 - (ago or 0), args = args })
end

local function current(m: any): string?
	for _, c in m.node("shell/body/rail").children do
		if c.attrs["aria-current"] == "page" then
			return string.match(c.key, "[^/]+$")
		end
	end
	return nil
end

-- The sidebar's control button act on alpha's project row.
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

-- ---- the sidebar and the popover

case("a sidebar press on a project opens the preview on its page, not the dashboard block; the kept navigation follows", function(w)
	scene(w)
	local m = popover(w)
	m.click(row(m, "alpha", "projects/"))
	local d = w.mounts[DASH]
	yes(d, "the preview mounted")
	eq(d.slot, "overlay.modal", "in its slot")
	eq(current(d), A, "alpha's page")
	eq(tab(d), "sessions", "on its first tab")
	same(opened(w), {}, "no block opened")
	eq(#w.events, 0, "nothing handed to a block")
	eq(decode(w.store.dashboard).entry, ALPHA, "kept for the next mount")
	eq(d.focused, "shell/body/rail/" .. A, "focus on its rail entry")
end, SIDEBAR)

case("a session with no tab open opens the preview on its project's Sessions tab, it selected and its inspector open; one with a tab shows the tab", function(w)
	local m = scene(w)
	m.click(row(m, "c1", "/session "))
	local d = w.mounts[DASH]
	eq(current(d), A, "alpha")
	eq(tab(d), "sessions", "Sessions")
	eq(d.node("shell/body/page/tab/sessions/body/list/running/run r1").attrs["aria-selected"], "true", "r1 selected")
	yes(d.node("shell/body/page/tab/sessions/body/sheet/session"), "its inspector open")
	w.dismiss(DASH)
	w.tabOf[7] = 1
	m.click(row(m, "c1", "/session "))
	eq(w.focused, 7, "its tab shown")
	eq(w.mounts[DASH], nil, "no preview")
end, SIDEBAR)

case("a Needs you row in the popover opens the preview's Needs you with it selected; the popover ends", function(w)
	write(w)
	w.paths[TOOL] = {}
	w.env.ROUNDHOUSE_PREVIEW = "1"
	w.kv.set("entries", true)
	w.load("window")
	w.flush()
	w.mounts["roundhouse-indicator"].click("ind")
	local pop = w.mounts["roundhouse-popover"]
	yes(pop, "the popover")
	pop.click(row(pop, "q1", "needs/"))
	eq(w.mounts["roundhouse-popover"], nil, "the popover ended")
	local d = w.mounts[DASH]
	eq(current(d), "needs", "Needs you")
	eq(d.node("shell/body/page/inbox/body/list/g %2Fr%2Fbeta/" .. (string.gsub(BQ1, "/", "%%2F"))).attrs["aria-selected"], "true", "q1 selected")
end, SIDEBAR)

case("the popover's Stop opens the preview on its project with Stop's strip open and focused, sending nothing; its Pause is handed over as the preview's button does", function(w)
	write(w)
	w.paths[TOOL] = {}
	w.panes = { 5 }
	w.env.ROUNDHOUSE_PREVIEW = "1"
	w.kv.set("entries", true)
	w.load("window")
	w.flush()
	w.mounts["roundhouse-indicator"].click("ind")
	w.mounts["roundhouse-popover"].click(ctl(w.mounts["roundhouse-popover"], "stop"))
	local d = w.mounts[DASH]
	eq(current(d), A, "alpha's page")
	local strip = "shell/body/page/controls/confirm"
	yes(d.node(strip), "Stop's strip")
	eq(string.sub(d.focused or "", 1, #strip), strip, "focus in it")
	eq(#w.events, 0, "nothing handed")
	w.dismiss(DASH)
	w.mounts["roundhouse-indicator"].click("ind")
	w.mounts["roundhouse-popover"].click(ctl(w.mounts["roundhouse-popover"], "pause"))
	same(decode(w.events[1].ev.value), { kind = "ctl", dir = ALPHA, act = "pause" }, "Pause handed to the open dashboard")
	eq(w.events[1].pane, 5, "pane 5")
	eq(current(w.mounts[DASH]), A, "its page shown")
end, SIDEBAR)

case("a handoff in this window opens the preview on the issue it names, from a worktree's path: its Issues tab, it selected, its sheet open and its detail read", function(w)
	scene(w)
	handoff(w, "1", { "issue", "/r/alpha/.worktrees/c1/src", "c1" })
	w.advance(250)
	local d = w.mounts[DASH]
	yes(d, "the preview")
	eq(current(d), A, "alpha")
	eq(tab(d), "issues", "its Issues tab")
	eq(d.node("shell/body/page/tab/issues/body/list/c1").attrs["aria-selected"], "true", "c1 selected")
	yes(d.node("shell/body/page/tab/issues/body/sheet"), "its sheet")
	local read = false
	for _, c in w.calls do
		read = read or (c.argv[3] == "issue" and c.argv[4] == "c1" and c.argv[5] == "--json")
	end
	yes(read, "its detail read")
	-- the same handoff again moves nothing; a new one moves the open preview
	w.advance(1000)
	handoff(w, "2", { "back" })
	w.advance(250)
	eq(current(w.mounts[DASH]), "overview", "the Overview")
end, SIDEBAR)

case("what's gone says so: an issue no longer listed opens its tab without it, a path in no project opens nothing", function(w)
	scene(w)
	handoff(w, "1", { "issue", ALPHA, "zz" })
	w.advance(250)
	eq(w.toasts[#w.toasts].text, "That issue is no longer listed", "said")
	eq(tab(w.mounts[DASH]), "issues", "its tab still")
	w.dismiss(DASH)
	handoff(w, "2", { "project", "/elsewhere" })
	w.advance(250)
	eq(w.toasts[#w.toasts].text, "No Roundhouse project here", "said")
	eq(w.mounts[DASH], nil, "nothing opened")
end, SIDEBAR)

case("another window's handoff, an old one and the one there at load are never acted on", function(w)
	write(w)
	handoff(w, "0", { "project", ALPHA })
	w.paths[TOOL] = {}
	w.env.ROUNDHOUSE_PREVIEW = "1"
	w.kv.set("entries", true)
	w.kv.set("indicator", false)
	w.load("window")
	w.advance(1000)
	eq(w.mounts[DASH], nil, "the one at load: not replayed")
	handoff(w, "1", { "project", ALPHA }, "w2")
	w.advance(500)
	eq(w.mounts[DASH], nil, "another window's")
	handoff(w, "2", { "project", ALPHA }, "", 60)
	w.advance(500)
	eq(w.mounts[DASH], nil, "a minute old")
	w.windowKey = "w2"
	handoff(w, "3", { "project", ALPHA }, "w2")
	w.advance(250)
	eq(current(w.mounts[DASH]), A, "this window's (w2) opens")
end, SIDEBAR)

case("Stop all opens the Overview with its strip; Start all and a loop's Pause are handed to the open dashboard; Add project and Settings open their pages, asking what they read", function(w)
	scene(w, true)
	handoff(w, "1", { "all", "stop-all" })
	w.advance(250)
	local d = w.mounts[DASH]
	eq(current(d), "overview", "the Overview")
	yes(d.node("shell/body/page/all/confirm"), "Stop all's strip")
	eq(#w.events, 0, "nothing handed")
	handoff(w, "2", { "all", "start" })
	w.advance(250)
	same(decode(w.events[1].ev.value), { kind = "all", act = "start" }, "Start all handed over")
	eq(d.node("shell/body/page/all/confirm"), nil, "the strip went with the move")
	w.advance(11000)
	handoff(w, "3", { "add" })
	w.advance(250)
	eq(current(d), "add", "Add project")
	same(decode(w.events[#w.events].ev.value), { kind = "proj", op = "candidates" }, "its choices asked")
	handoff(w, "4", { "settings" })
	w.advance(250)
	eq(current(d), "settings", "Settings")
	same(decode(w.events[#w.events].ev.value), { kind = "pref", op = "read", page = "global" }, "its page read")
end, SIDEBAR)

case("with preview mode off a sidebar press opens the dashboard block, as before, and a handoff file is never read", function(w)
	write(w)
	w.kv.set("indicator", false)
	w.kv.set("shown", true)
	w.load("window")
	w.flush()
	local m = w.mounts.roundhouse
	handoff(w, "1", { "project", ALPHA })
	w.advance(2000)
	eq(w.mounts[DASH], nil, "no preview")
	m = popover(w)
	m.click(row(m, "alpha", "projects/"))
	same(opened(w), { "roundhouse.loops" }, "the block")
	same(w.newBlocks[1].args, { "project", ALPHA }, "on alpha")
end, SIDEBAR)

case("in preview mode with its switch off the entry points open the block, as before; the switch turns them over to the preview, and its file tells roundhouse's window half", function(w)
	write(w)
	w.env.ROUNDHOUSE_PREVIEW = "1"
	w.kv.set("indicator", false)
	w.kv.set("shown", true)
	w.load("window")
	w.flush()
	eq(w.files["/state/plugin-data/roundhouse-sidebar/entries"], "0", "off, said to roundhouse")
	local m = w.mounts.roundhouse
	handoff(w, "1", { "project", ALPHA })
	w.advance(500)
	eq(w.mounts[DASH], nil, "a handoff isn't taken")
	m = popover(w)
	m.click(row(m, "alpha", "projects/"))
	same(opened(w), { "roundhouse.loops" }, "the block")
	yes(w.commands["preview-entries"].available(), "the switch, offered in preview mode")
	w.commands["preview-entries"].run(w.cx)
	eq(w.files["/state/plugin-data/roundhouse-sidebar/entries"], "1", "on, said to roundhouse")
	m = popover(w)
	m.click(row(m, "alpha", "projects/"))
	eq(current(w.mounts[DASH]), A, "now the preview, on alpha")
	same(opened(w), { "roundhouse.loops" }, "no other block")
end, SIDEBAR)

case("roundhouse's window half opens the block while the preview doesn't take its entry points", function(w)
	w.env.ROUNDHOUSE_PREVIEW = "1"
	w.files["/state/plugin-data/roundhouse-sidebar/entries"] = "0"
	w.load("window")
	w.flush()
	w.commands.loops.run(w.cx)
	same(opened(w), { "roundhouse.loops" }, "the block")
	eq(w.files["/state/plugin-data/roundhouse/preview-go.json"], nil, "nothing handed over")
end)

case("long folders: every page draws within Tern's 128-byte UI keys (the Overview, Needs you grouped by project, each project tab) and an entry point still finds its row", function(w)
	local f = decode(FIXTURES["route-long"])
	for name, doc in f.files do
		if name == "sidebar.json" or name == "shell.json" then
			doc.at = fake.EPOCH + w.now // 1000
		end
		w.files[DATA .. name] = encode(doc)
	end
	w.paths[TOOL] = {}
	w.env.ROUNDHOUSE_PREVIEW = "1"
	w.kv.set("indicator", false)
	w.kv.set("entries", true)
	w.load("window")
	w.flush()
	local a = f.answer.shell.projects[1].dir
	handoff(w, "1", { "item", f.answer.shell.needs[1].id })
	w.advance(250)
	local d = w.mounts[DASH]
	eq(current(d), "needs", "Needs you, its row found") -- the fake, as Tern, refuses a key past 128 bytes
	for _, t in { "sessions", "needs", "issues", "board", "feed" } do
		handoff(w, t, { "project", a })
		w.advance(250)
		d.click("shell/body/page/tabs/" .. t)
		w.advance(2000)
		eq(tab(d), t, t)
	end
	handoff(w, "back", { "back" })
	w.advance(250)
	eq(current(d), "overview", "the Overview")
end, SIDEBAR)

-- ---- the preview's own presses

case("in the preview, a running session's row on a card with no tab open selects it on its project's Sessions tab; the preview stays", function(w)
	scene(w)
	w.commands.dashboard.run(w.cx)
	local d = w.mounts[DASH]
	d.click(`shell/body/page/cards/{A}/sessions/run r1/go`)
	yes(w.mounts[DASH], "still open")
	eq(current(d), A, "alpha")
	eq(tab(d), "sessions", "Sessions")
	eq(d.node("shell/body/page/tab/sessions/body/list/running/run r1").attrs["aria-selected"], "true", "r1 selected")
end, SIDEBAR)

-- ---- roundhouse's window half

-- roundhouse's window half in preview mode, kv tower as host.luau leaves it from the answer.
local function roundhouse(w: any)
	local v = decode(FIXTURES.route).answer
	w.env.ROUNDHOUSE_PREVIEW = "1"
	w.kv.set("entries", true)
	w.files["/state/plugin-data/roundhouse-sidebar/entries"] = "1" -- the sidebar package takes the entry points
	w.kv.set("tower", { find = v.find, waiting = v.waiting, status = v.status, carly = v.carly })
	w.load("window")
	w.flush()
end

local function handed(w: any): any
	return decode(w.files["/state/plugin-data/roundhouse/preview-go.json"] or "null")
end

case("roundhouse's palette, its status segment's command and its issue links hand their argument to the preview, opening no block", function(w)
	roundhouse(w)
	w.focused = 3
	w.paneInfo[3] = { pane = 3, cwd = "/r/alpha/.worktrees/c1" }
	w.commands["open-project"].run(w.cx)
	same(handed(w).args, { "project", "/r/alpha/.worktrees/c1" }, "Go to project: the focused pane's folder")
	eq(handed(w).window, "", "this window's key")
	local first = handed(w).id
	w.commands.loops.run(w.cx) -- also the status-line segment's command
	same(handed(w).args, { "back" }, "Open overview")
	yes(handed(w).id ~= first, "a fresh id")
	w.commands.add.run(w.cx)
	same(handed(w).args, { "add" }, "Add project…")
	w.commands.settings.run(w.cx)
	same(handed(w).args, { "settings" }, "Settings")
	w.commands["stop-all"].run(w.cx)
	same(handed(w).args, { "all", "stop-all" }, "Stop all")
	same(w.link({ url = "roundhouse://issue/%2Fr%2Falpha/c1", pane = 3 }, w.cx), { handled = true }, "the link claimed")
	same(handed(w).args, { "issue", ALPHA, "c1" }, "roundhouse://issue")
	w.commands.find.run(w.cx)
	local pick = w.picks[1]
	local item = nil
	for _, it in pick.opts.items do
		if string.find(it.label, "u1", 1, true) then
			item = it
		end
	end
	pick.cb(assert(item, "Find… lists u1"), nil, w.cx)
	same(handed(w).args, { "issue", ALPHA, "u1" }, "Find…")
	same(opened(w), {}, "no block opened")
	eq(#w.events, 0, "nothing handed to a block")
	-- what stays the block's or the window's: Carly's export and the status line
	same(w.exports.loops.fn(w.cx, {}), decode(FIXTURES.route).answer.carly.loops, "Carly's loops export")
	yes(w.status({ cwd = "/r/alpha/.worktrees/c1" }), "the status-line segment in a worktree")
end)

case("end to end: Go to project in roundhouse's window opens the sidebar package's preview on that project", function(w)
	roundhouse(w)
	local side = fake.world(fake.sources.packages[SIDEBAR])
	scene(side)
	w.focused = 3
	w.paneInfo[3] = { pane = 3, cwd = "/r/alpha/.worktrees/c1/sub" }
	w.commands["open-project"].run(w.cx)
	side.files[GO] = w.files[GO]
	side.advance(250)
	local d = side.mounts[DASH]
	yes(d, "the preview")
	eq(current(d), A, "alpha's page")
end)
