--!strict
-- The roundhouse-sidebar window half. It mounts the package's UI entries in Tern's window slots (tern.ui.mount) and hands
-- them what to draw; the entries send back what was pressed, and this half acts on it.
-- - What they draw is one file: sidebar.json, which roundhouse's host half writes in its own data folder (the sibling of
--   this package's, `<state>/plugin-data/roundhouse/`) on every tower answer and outage, and again on its backstop
--   (host/watcher.luau): towerView's bounded `sidebar` summary and `at`, when it was written. Each window reads it on one
--   timer (READ_MS), whatever is mounted, and hands a mount a new model only when what it would draw changed; nothing
--   here polls per mount, supervises a loop or starts a process.
-- - What the entries show (the model's `state`): "live"; "stale", when the file's `at` is older than STALE_S (the host half
--   stopped answering: Tern quit, roundhouse unloaded) and still drawn, saying how old; "missing", with no readable file
--   (roundhouse isn't installed or hasn't answered yet). An outage or partial read the tower itself reports is its head's.
-- - The sidebar (`sidebar` entry, slot sidebar.panel): Roundhouse: Toggle sidebar shows or hides it, and tern.kv `shown`
--   keeps the choice for every window: each window's read follows it (one already in that state does nothing), and a
--   window or a reload mounts it again while it's on. A mount that fails leaves it off in that window until the next toggle.
-- - The indicator (`indicator` entry, slot statusbar.widget): busy/slots and how many need you, in the status bar, on while
--   tern.kv `indicator` isn't false (Roundhouse: Toggle status bar indicator, every window's next read follows it). A press
--   opens the overview: the sidebar's program as the `overview` entry (model.popover, slot statusbar.popover), from the
--   same reads (Roundhouse: Quick overview does the same from the palette). Escape (with focus in it), a press outside or
--   the indicator again dismisses it and focus goes back to the pane that had it; a press on a row ends it, as the
--   press's own target takes focus. Opening it only mounts: it starts nothing and acts on nothing.
-- - While an indicator is mounted this half keeps a heartbeat file (indicator, in this package's data folder, the time it
--   was last written; 0 once it's gone): roundhouse's window half leaves its own status-line segment off while it's fresh,
--   so one status bar never shows the same loops twice.
-- - What a press does, checked against the file as it is now (an item, project or control the summary no longer lists says
--   so and opens nothing): a session or a waiting agent with a tab shows that tab (switching Tern session if needed); any
--   other item, a project, or a tab that's gone opens roundhouse's dashboard (the `roundhouse.loops` block) on that item's
--   selection or that project's page, in the open block (shown, switching Tern session if needed) or, with none open, a
--   new one given it as its argument; Dashboard opens its Overview. A project's Pause, Resume or Stop is that loop's
--   control as the dashboard offers it: it's handed to the dashboard, which acts on it as its own buttons do (it checks
--   the loop still offers it, and Stop asks in its own sheet), so nothing here confirms or stops a loop.

local PANEL, IND, POP = "roundhouse", "roundhouse-indicator", "roundhouse-popover"
-- Scaled down with roundhouse's own periods by the tests (ROUNDHOUSE_TIME_SCALE).
local SCALE = tonumber(tern.getenv("ROUNDHOUSE_TIME_SCALE") or "") or 1
local READ_MS = 2000 * SCALE
-- Three of the host half's 10 s backstops, and a little: a file older than this was written by a host half that stopped.
local STALE_S = 35 * SCALE
-- The heartbeat's period: a third of what roundhouse's window half takes as fresh (STALE_S, the same 35 s there).
local BEAT_S = 10 * SCALE
-- The summary is bounded where it's made (towerView's sidebar); this bounds what a read takes whatever is there.
local MAX_BYTES = 256 * 1024
local DATA = string.match(tern.plugin.data, "^(.*)[/\\][^/\\]+[/\\]?$") or "."
local FILE = DATA .. "/roundhouse/sidebar.json"
local BEAT_FILE = tern.plugin.data .. "/indicator"
local BLOCK = "roundhouse.loops"

local panelMounted, panelFailed = false, false -- panelFailed: a mount that failed in this window: off until the next toggle
local indMounted, indFailed = false, false
local popMounted = false
local panelSent: string?, indSent: string?, popSent: string? = nil, nil, nil -- the models last handed to each mount
local before: number? = nil -- the pane that had focus when the popover opened
local beatAt = 0 -- os.time() of the last heartbeat written

local function get(key: string): any
	local ok, value = pcall(tern.kv.get, key) -- a torn kv.json raises; it retries on the next call
	return if ok then value else nil
end

-- What the summary file says now: { state = "live" | "stale" | "missing", age (seconds since it was written), sidebar }.
local function read(): any
	local ok, text = pcall(tern.fs.read, FILE, MAX_BYTES)
	local okJson, doc = false, nil
	if ok then
		okJson, doc = pcall(tern.json.decode, text)
	end
	if not okJson or type(doc) ~= "table" or type(doc.sidebar) ~= "table" or type(doc.at) ~= "number" then
		return { state = "missing" }
	end
	local age = math.max(0, os.time() - doc.at)
	return { state = if age > STALE_S then "stale" else "live", age = age, sidebar = doc.sidebar }
end

-- "5 s", "3 min", "2 h": how long ago the file was written, for a stale one.
local function ago(s: number): string
	if s < 60 then
		return `{s} s`
	elseif s < 3600 then
		return `{s // 60} min`
	end
	return `{s // 3600} h`
end

-- The sidebar's model, and the popover's (the same, with popover): the read's state (and, stale, how old), and the summary.
local function modelOf(r: any, popover: boolean?): any
	return { state = r.state, age = if r.state == "stale" then ago(r.age) else nil, sidebar = r.sidebar, popover = popover }
end

-- The indicator's model: only what the status bar draws, so it changes (and is handed over) no more often than that does.
local function indicatorOf(r: any): any
	local s = r.sidebar
	if not s then
		return { state = r.state }
	end
	local t = s.totals
	return { state = r.state, loops = t.loops, busy = t.busy, slots = t.slots, needs = t.needs, projects = #s.projects, warn = s.head.stale or s.head.error ~= nil }
end

-- Shows pane's tab, switching to the Tern session it lives in first; false when its tab is gone.
local function focus(cx: WindowCx, pane: number): boolean
	local tab = cx.session:tab_of(pane)
	if not tab then
		return false
	end
	for _, s in cx.session:sessions() do
		if table.find(s.tabs, tab) then
			if not s.current then
				cx.sessions:switch(s.id)
			end
			break
		end
	end
	cx.layout:focus(pane)
	return true
end

local onEvent: (from: string, ev: any, cx: WindowCx) -> ()

-- Mounts entry `ui` in `slot` as mount `id` with `model`; whether it mounted. A mount that goes by itself says why: a
-- failed one is off in this window until its next toggle, a dismissed popover gives focus back.
local function mount(id: string, ui: string, slot: string, model: any, closed: (reason: string, cx: WindowCx) -> ()): boolean
	local ok, err = pcall(tern.ui.mount, id, {
		ui = ui,
		slot = slot,
		model = model,
		event = function(ev: any, cx: WindowCx)
			onEvent(id, ev, cx)
		end,
		closed = function(reason: string, why: string?, cx: WindowCx)
			if reason == "failed" then
				tern.log.warn(`roundhouse-sidebar: {id} failed`, why or "")
			end
			closed(reason, cx)
		end,
	})
	if not ok then
		tern.log.warn(`roundhouse-sidebar: can't mount {id}`, tostring(err))
	end
	return ok
end

-- The heartbeat: now while an indicator is mounted (written again every BEAT_S), 0 once it isn't. A write that fails
-- costs nothing but roundhouse's own segment staying.
local function beat(on: boolean)
	local now = os.time()
	if on and now - beatAt < BEAT_S then
		return
	end
	beatAt = if on then now else 0
	pcall(tern.fs.write, BEAT_FILE, tostring(if on then now else 0))
end

local function closePopover(cx: WindowCx?, restore: boolean)
	local was = popMounted
	if was then
		tern.ui.unmount(POP)
	end
	popMounted, popSent = false, nil
	local pane = before
	before = nil
	if restore and was and cx and pane then
		focus(cx, pane)
	end
end

local function openPopover(cx: WindowCx, r: any)
	local model = modelOf(r, true)
	before = cx.session:focused()
	popSent = tern.json.encode(model)
	popMounted = mount(POP, "overview", "statusbar.popover", model, function(reason: string, cx2: WindowCx)
		popMounted, popSent = false, nil
		local pane = before
		before = nil
		if reason == "dismissed" and pane then
			focus(cx2, pane)
		end
	end)
	if not popMounted then
		before, popSent = nil, nil
	end
end

-- One read: each mount follows its switch (kv `shown`, kv `indicator`), and a mounted one gets its model when it changed.
local function sync()
	local wantPanel, wantInd = get("shown") == true, get("indicator") ~= false
	if not wantPanel then
		if panelMounted then
			tern.ui.unmount(PANEL)
			panelMounted, panelSent = false, nil
		end
		panelFailed = false
	end
	if not wantInd then
		if indMounted then
			tern.ui.unmount(IND)
			indMounted, indSent = false, nil
		end
		indFailed = false
		closePopover(nil, false)
		beat(false)
	end
	if not (wantPanel or wantInd) then
		return
	end
	local r = read()
	if wantPanel and not panelFailed then
		local model = modelOf(r)
		if not panelMounted then
			panelSent = tern.json.encode(model)
			panelMounted = mount(PANEL, "sidebar", "sidebar.panel", model, function(reason: string, _cx: WindowCx)
				panelMounted, panelSent = false, nil
				panelFailed = reason == "failed"
			end)
			panelFailed = not panelMounted
		elseif tern.json.encode(model) ~= panelSent then
			panelSent = tern.json.encode(model)
			tern.ui.update(PANEL, model)
		end
	end
	if wantInd and not indFailed then
		local model = indicatorOf(r)
		if not indMounted then
			indSent = tern.json.encode(model)
			beatAt = 0
			indMounted = mount(IND, "indicator", "statusbar.widget", model, function(reason: string, cx: WindowCx)
				indMounted, indSent = false, nil
				indFailed = reason == "failed"
				closePopover(cx, false)
				beat(false)
			end)
			indFailed = not indMounted
		elseif tern.json.encode(model) ~= indSent then
			indSent = tern.json.encode(model)
			tern.ui.update(IND, model)
		end
		if indMounted then
			beat(true)
		end
	end
	if popMounted then
		local model = modelOf(r, true)
		if tern.json.encode(model) ~= popSent then
			popSent = tern.json.encode(model)
			tern.ui.update(POP, model)
		end
	end
end

local function tick()
	tern.timer(READ_MS, tick) -- first, so nothing below can end the reading
	sync()
end
-- The first read as the window loads (window_start for a window that opens with the plugin loaded; the load timer for a
-- reload, which runs no window_start); the ticks start from load either way.
tern.timer(0, tick)
tern.on("window_start", function(_cx: WindowCx)
	sync()
end)

tern.command({
	id = "toggle",
	title = "Roundhouse: Toggle sidebar",
	icon = "repeat",
	run = function(_cx)
		tern.kv.set("shown", not (get("shown") == true))
		panelFailed = false
		sync()
	end,
})

tern.command({
	id = "toggle-indicator",
	title = "Roundhouse: Toggle status bar indicator",
	icon = "repeat",
	run = function(_cx)
		tern.kv.set("indicator", not (get("indicator") ~= false))
		indFailed = false
		sync()
	end,
})

-- Roundhouse: Quick overview opens the status bar's overview from the palette (or closes it).
tern.command({
	id = "quick",
	title = "Roundhouse: Quick overview",
	icon = "repeat",
	available = function()
		return get("indicator") ~= false
	end,
	run = function(cx)
		if popMounted then
			closePopover(cx, true)
		else
			openPopover(cx, read())
		end
	end,
})

-- A request for an open roundhouse block goes into roundhouse's inbox (Tern drops a session event for a block with a `ui`):
-- one whole file `<at>-<seq>-<random>.json` = { pane, ev, at } in <roundhouse data>/inbox, which roundhouse's host polls.
local inboxSeq = 0
local function toPane(pane: number, ev: any)
	local dir = DATA .. "/roundhouse/inbox"
	inboxSeq += 1
	local at = os.time()
	pcall(function()
		tern.fs.mkdir(dir)
		tern.fs.write(string.format("%s/%d-%06d-%06d.json", dir, at, inboxSeq, math.random(0, 999999)), tern.json.encode({ pane = pane, ev = ev, at = at }))
	end)
end

-- roundhouse's dashboard block: the first open block with a tab gets ev (shown first), else a new one opens with args.
local function block(cx: WindowCx, ev: any, args: { string })
	for _, p in cx.session:panes() do
		if p.block == BLOCK and focus(cx, p.pane) then
			toPane(p.pane, ev)
			return
		end
	end
	if not cx:new_block(BLOCK, args, "beside") then
		cx:toast("error", "Roundhouse is not loaded on this host", "Its dashboard opens from the roundhouse plugin")
	end
end

-- The summary's entry with that id (sessions and needs) or dir (projects), as the file says now.
local function find(sidebar: any, list: string, field: string, value: string): any
	for _, x in (if sidebar then sidebar[list] else nil) or {} do
		if x[field] == value then
			return x
		end
	end
	return nil
end

-- What a press of `kind` on `value` does: true when it did something (so a popover ends), false when it said why it
-- couldn't. kind item (a session or a needs item by id: its tab when it has one, else its dashboard selection), dash (the
-- same item's dashboard selection), project (by dir), ctl (`<act> <dir>`: a project's loop control, handed to the
-- dashboard) or dashboard.
local function open(cx: WindowCx, kind: string, value: string): boolean
	if kind == "dashboard" then
		block(cx, { ev = "action", act = "back" }, {})
		return true
	end
	local now = read().sidebar
	if kind == "project" then
		if find(now, "projects", "dir", value) then
			block(cx, { ev = "action", act = "project", value = value }, { "project", value })
			return true
		end
		cx:toast("info", "That project is no longer listed")
	elseif kind == "ctl" then
		local act, dir = string.match(value, "^(%S+) (.+)$")
		local p = if act then find(now, "projects", "dir", dir) else nil
		local offered = false
		for _, c in (if p then p.controls else nil) or {} do
			offered = offered or c.act == act
		end
		if offered then
			block(cx, { ev = "action", act = "ctl", value = value }, { "ctl", act, dir })
			return true
		end
		cx:toast("info", "That loop no longer offers it", "The overview shows what Roundhouse offers now")
	elseif kind == "item" or kind == "dash" then
		local x = find(now, "needs", "id", value) or find(now, "sessions", "id", value)
		if not x then
			cx:toast("info", "That item is no longer listed", "The sidebar shows what Roundhouse lists now")
		else
			if kind == "dash" or not (type(x.pane) == "number" and focus(cx, x.pane)) then
				block(cx, { ev = "action", act = "item", value = value }, { "item", value })
			end
			return true
		end
	end
	sync()
	return false
end

-- The entries' events: { ev = "open", value = "<kind> <value>" } from the sidebar and the popover (open says what each
-- does), { ev = "toggle" } from the indicator: the popover, mounted with the summary as it is now or ended with
-- focus back where it was.
function onEvent(from: string, ev: any, cx: WindowCx)
	if from == IND and ev.ev == "toggle" then
		if popMounted then
			closePopover(cx, true)
		else
			openPopover(cx, read())
		end
		return
	end
	if ev.ev ~= "open" or type(ev.value) ~= "string" then
		return
	end
	local kind, value = string.match(ev.value, "^(%S+) ?(.*)$")
	if kind and open(cx, kind, value) and from == POP then
		closePopover(cx, false)
	end
end
