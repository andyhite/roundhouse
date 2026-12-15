--!strict
-- The roundhouse-sidebar window half. It mounts the package's UI entries in Tern's window slots (tern.ui.mount) and hands
-- them what to draw; the entries send back what was pressed, and this half acts on it.
-- - What they draw is one file: sidebar.json, which roundhouse's host half writes in its own data folder (the sibling of
--   this package's, `<state>/plugin-data/roundhouse/`) on every tower answer and outage, and again on its backstop
--   (host/watcher.luau): towerView's bounded `sidebar` summary and `at`, when it was written. Each window reads it on one
--   timer (READ_MS), whatever is mounted, and hands a mount a new model only when what it would draw changed; nothing
--   here starts a process, polls per mount or supervises a loop.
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
--   control as the dashboard offers it: it's handed to the dashboard, which presses it as its own button does (it checks
--   the loop still offers it, and Stop asks in its own modal), so nothing here confirms or stops a loop.
-- - The dashboard preview (`dashboard` entry, slot overlay.modal): the native dashboard shell, offered only while
--   ROUNDHOUSE_PREVIEW=1 (the isolated smoke harness sets it; until the dashboard moves to a UI entry, roundhouse's own
--   `loops` block stays the dashboard). Roundhouse: Dashboard preview mounts it or takes it down. What it draws is shell.json,
--   which roundhouse's host half writes beside sidebar.json (towerView's bounded `shell`, and `work`: what its controls
--   run there), read on the same timer only while it's mounted, at most SHELL_READ bytes (a bigger file reads as none),
--   and handed over with a rev, the count of models handed, only when what it would draw changed. Its navigation (entry,
--   tab, rail width) is kept in tern.kv `dashboard` as it moves, checked against what's listed, and a mount (in any window)
--   starts from it. What it sends is data, checked here (dashEvent): a nav naming nothing listed isn't kept; an open, a
--   retry or an act from a model since replaced (its rev isn't the last handed) is refused, saying so; an open checks its
--   target against the file as it is now and does what the sidebar's press does (openDash), then the preview goes; Retry
--   reads again and, still not live or failing, hands Retry to an open dashboard block, whose watcher starts again (none
--   open: it says to open it). An act (a loop control the preview already asked about) is checked against what the file
--   offers now (refusal) and handed to roundhouse's dashboard (request: an open block's `shell` action, else a new block
--   with it as its argument), which runs it as its own buttons do; the same one again while it's on its way is refused
--   (asked). A preview ask goes to an open block only (a read-only dry run there); with none, the preview says so.
--   Nothing here runs a process.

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
local DASH = "roundhouse-dashboard"
local SHELL_FILE = DATA .. "/roundhouse/shell.json"
-- towerView's SHELL_READ: the writer keeps the model under SHELL_BYTES (64 KiB of JSON; \u escapes at most triple it), so
-- a file past this was never one
local SHELL_READ = 256 * 1024
local PREVIEW = tern.getenv("ROUNDHOUSE_PREVIEW") == "1"
local RAIL_MIN, RAIL_MAX = 1200, 5000 -- the rail's share, in basis points (dashboard.luau's)

local panelMounted, panelFailed = false, false -- panelFailed: a mount that failed in this window: off until the next toggle
local indMounted, indFailed = false, false
local popMounted = false
local dashMounted = false
local dashSent: string? = nil -- the model last handed to the preview, without its rev
local rev = 0 -- models handed to the preview: an event names the one it was pressed on
local panelSent: string?, indSent: string?, popSent: string? = nil, nil, nil -- the models last handed to each mount
local before: number? = nil -- the pane that had focus when the popover opened
local beatAt = 0 -- os.time() of the last heartbeat written

local function get(key: string): any
	local ok, value = pcall(tern.kv.get, key) -- a torn kv.json raises; it retries on the next call
	return if ok then value else nil
end

-- What a summary file says now: { state = "live" | "stale" | "missing", age (seconds since it was written), [field],
-- work (shell.json's: what the preview's controls run in roundhouse's host half, host/shell.luau) }.
local function readDoc(path: string, field: string, max: number): any
	local ok, text = pcall(tern.fs.read, path, max)
	local okJson, doc = false, nil
	if ok then
		okJson, doc = pcall(tern.json.decode, text)
	end
	if not okJson or type(doc) ~= "table" or type(doc[field]) ~= "table" or type(doc.at) ~= "number" then
		return { state = "missing" }
	end
	local age = math.max(0, os.time() - doc.at)
	return { state = if age > STALE_S then "stale" else "live", age = age, [field] = doc[field], work = if type(doc.work) == "table" then doc.work else nil }
end
local function read(): any
	return readDoc(FILE, "sidebar", MAX_BYTES)
end
local function readShell(): any
	return readDoc(SHELL_FILE, "shell", SHELL_READ)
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

-- ── the dashboard preview ──────────────────────────────────────────────────────────────────────────────────────────
-- Whether entry names something the preview can show in this shell: overview, needs or a listed project's dir.
local function listedEntry(shell: any, entry: string): boolean
	if entry == "overview" or entry == "needs" then
		return true
	end
	for _, p in (if shell then shell.projects else {}) do
		if p.dir == entry then
			return true
		end
	end
	return false
end

-- The kept navigation (kv `dashboard`) as it holds against shell: an entry no longer listed is the Overview.
local function savedNav(shell: any): any
	local n = get("dashboard")
	if type(n) ~= "table" then
		return nil
	end
	return {
		entry = if type(n.entry) == "string" and listedEntry(shell, n.entry) then n.entry else "overview",
		tab = if type(n.tab) == "string" then n.tab else "",
		rail = if type(n.rail) == "number" then math.clamp(n.rail, RAIL_MIN, RAIL_MAX) else nil,
	}
end

-- Requests handed to roundhouse's dashboard and not yet seen there: { [target .. " " .. act]: os.time() }, target a dir or
-- "*" for an all-action. One is dropped once the model changes (the host took it, or it ran) or after ASKED_S; while it's
-- held the same request is refused and the preview draws its button busy.
local asked: { [string]: number } = {}
local ASKED_S = 10
-- The preview's launch preview when no dashboard is open to run it: { dir, slots, nohost = true }.
local noHost: any = nil

-- The preview's model: the read's state and age, the shell, work (with noHost's preview in place of the host's) and, unless
-- bare, pending ({ [target]: act }: what asked holds).
local function dashModelOf(r: any, bare: boolean?): any
	local pending = {}
	for k in (if bare then {} else asked) do
		local target, act = string.match(k, "^(.-) (%S+)$")
		if target then
			pending[target] = act
		end
	end
	local work = r.work
	if noHost then
		work = table.clone(work or {})
		work.preview = noHost
	end
	return { state = r.state, age = if r.state == "stale" then ago(r.age) else nil, shell = r.shell, work = work, pending = if bare then nil else pending }
end

local dashBase: string? = nil -- the last read's model without pending: a change drops what asked holds

-- Hands the preview what it would draw now, when that changed, under the next rev.
local function dashSync(r: any?)
	if not dashMounted then
		return
	end
	local read = r or readShell()
	local base = tern.json.encode(dashModelOf(read, true))
	local now = os.time()
	for k, at in asked do
		if base ~= dashBase or now - at >= ASKED_S then
			asked[k] = nil -- the model moved on (the host took it, or it ran), or nothing came of it
		end
	end
	dashBase = base
	local model = dashModelOf(read)
	local text = tern.json.encode(model)
	if text ~= dashSent then
		dashSent = text
		rev += 1
		model.rev = rev
		tern.ui.update(DASH, model)
	end
end

local function closeDash()
	if dashMounted then
		tern.ui.unmount(DASH)
	end
	dashMounted, dashSent, dashBase, noHost = false, nil, nil, nil
	table.clear(asked)
end

local function openDashboard()
	local r = readShell()
	local model = dashModelOf(r)
	dashSent, dashBase = tern.json.encode(model), tern.json.encode(dashModelOf(r, true))
	rev += 1
	model.rev, model.nav = rev, savedNav(r.shell)
	dashMounted = mount(DASH, "dashboard", "overlay.modal", model, function(_reason: string, _cx: WindowCx)
		dashMounted, dashSent, dashBase, noHost = false, nil, nil, nil
		table.clear(asked)
	end)
	if not dashMounted then
		dashSent, dashBase = nil, nil
	end
end

-- One read: each mount follows its switch (kv `shown`, kv `indicator`), and a mounted one gets its model when it changed.
local function sync()
	dashSync()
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

-- roundhouse's dashboard: the first open block with a tab gets ev (shown first), else a new one opens with args.
local function dashboard(cx: WindowCx, ev: any, args: { string })
	for _, p in cx.session:panes() do
		if p.block == BLOCK and focus(cx, p.pane) then
			pcall(cx.session.event, cx.session, p.pane, ev)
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
		dashboard(cx, { ev = "action", act = "back" }, {})
		return true
	end
	local now = read().sidebar
	if kind == "project" then
		if find(now, "projects", "dir", value) then
			dashboard(cx, { ev = "action", act = "project", value = value }, { "project", value })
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
			dashboard(cx, { ev = "action", act = "ctl", value = value }, { "ctl", act, dir })
			return true
		end
		cx:toast("info", "That loop no longer offers it", "The overview shows what Roundhouse offers now")
	elseif kind == "item" or kind == "dash" then
		local x = find(now, "needs", "id", value) or find(now, "sessions", "id", value)
		if not x then
			cx:toast("info", "That item is no longer listed", "The sidebar shows what Roundhouse lists now")
		else
			if kind == "dash" or not (type(x.pane) == "number" and focus(cx, x.pane)) then
				dashboard(cx, { ev = "action", act = "item", value = value }, { "item", value })
			end
			return true
		end
	end
	sync()
	return false
end

-- What a preview press of `kind` on `value` does, checked against shell.json as it is now: true when it did something
-- (so the preview goes), false when it said why it couldn't. kind item (a running session or a needs item by id: its tab
-- when it has one, else its dashboard selection), project (by dir: its page in the dashboard) or dashboard (its Overview).
local function openDash(cx: WindowCx, kind: string, value: string): boolean
	if kind == "dashboard" then
		dashboard(cx, { ev = "action", act = "back" }, {})
		return true
	end
	local now = readShell().shell
	if kind == "project" then
		if find(now, "projects", "dir", value) then
			dashboard(cx, { ev = "action", act = "project", value = value }, { "project", value })
			return true
		end
		cx:toast("info", "That project is no longer listed")
	elseif kind == "item" then
		local x = find(now, "needs", "id", value)
		for _, p in (if x or not now then {} else now.projects) do
			x = x or find(p, "sessions", "id", value)
		end
		if not x then
			cx:toast("info", "That item is no longer listed", "The dashboard shows what Roundhouse lists now")
		else
			if not (type(x.pane) == "number" and focus(cx, x.pane)) then
				dashboard(cx, { ev = "action", act = "item", value = value }, { "item", value })
			end
			return true
		end
	end
	return false
end

-- The first open dashboard block's pane, with no focus change (a parked one too): what a request is handed to.
local function blockPane(cx: WindowCx): number?
	for _, p in cx.session:panes() do
		if p.block == BLOCK then
			return p.pane
		end
	end
	return nil
end

-- Whether the preview's request req ({ kind, dir?, act?, slots? }) is what shell offers now (its project's buttons and
-- Stop's choices, the all-actions' counts, a running loop's live count): towerView decides what's offered, this only
-- checks a request names it. nil when it is, else why not.
local function refusal(shell: any, req: any): string?
	local p = if req.dir then find(shell, "projects", "dir", req.dir) else nil
	if req.kind ~= "all" and not p then
		return "That project is no longer listed"
	end
	local function offered(act: string): boolean
		for _, b in p.buttons or {} do
			for _, x in (if b.confirm then b.confirm.choices else { b }) do
				if x.act == act then
					return true
				end
			end
		end
		return false
	end
	local n = req.slots
	local okCount = type(n) == "number" and n == math.floor(n) and n >= 1 and n <= 999
	if req.kind == "ctl" then
		-- Stop itself asks first: what comes here is a choice of its (stop-now, or stop: Let them finish)
		local ok = table.find({ "pause", "resume", "restart", "stop-now", "stop", "unwant" }, req.act) ~= nil and offered(req.act)
		return if ok then nil else "That loop no longer offers it"
	elseif req.kind == "start" or req.kind == "retry-start" then
		return if offered(req.kind) and (req.kind == "retry-start" or okCount) then nil else "That project can't be started now"
	elseif req.kind == "slots" then
		return if p.live and okCount and n ~= p.live.slots then nil else "That loop's slots can't change to that now"
	elseif req.kind == "all" then
		local all = shell.all or {}
		local a = if req.act == "start" or req.act == "restart" then all[req.act] elseif req.act == "update" then all.update else nil
		local count = if a then a.count else 0
		for _, x in (if req.act == "stop" or req.act == "stop-now" then all.stop.confirm.choices else {}) do
			count = if x.act == req.act then x.count else count
		end
		return if count > 0 then nil else "Nothing listed takes that now"
	end
	return "That isn't something the dashboard does"
end

-- A request the preview pressed, checked against shell.json as it is now and handed to roundhouse's dashboard, which runs
-- it as its own buttons do (host/shell.luau): an open one is told (action `shell`), with none one opens with it as its
-- argument. A target (a dir, or "*" for an all-action) with the same request on its way, or a control running there,
-- refuses it.
local function request(cx: WindowCx, req: any)
	local r = readShell()
	local why = if r.shell then refusal(r.shell, req) else "Roundhouse isn't connected"
	local target = req.dir or "*"
	local key = `{target} {req.act or req.kind}`
	if why then
		cx:toast("info", why, "The dashboard preview shows what Roundhouse offers now")
	elseif asked[key] or (r.work and type(r.work.busy) == "table" and r.work.busy[target]) then
		cx:toast("info", "That's already on its way", "The dashboard preview shows it busy until it's done")
	else
		local text = tern.json.encode(req)
		local pane = blockPane(cx)
		if pane then
			pcall(cx.session.event, cx.session, pane, { ev = "action", act = "shell", value = text })
		elseif not cx:new_block(BLOCK, { "shell", text }, "beside") then
			cx:toast("error", "Roundhouse is not loaded on this host", "Its dashboard runs the loops' controls")
			return
		end
		asked[key] = os.time()
	end
	dashSync(r)
end

-- The preview's launch preview: what dir's loop would launch with slots, run by an open dashboard (read-only: a dry run);
-- with none open it says so (noHost) rather than open one. An empty value: none.
local function previewRequest(cx: WindowCx, v: string)
	local dir, slots = string.match(v, "^(.-)\n(%d+)$")
	local shell = readShell().shell
	local p = if dir then find(shell, "projects", "dir", dir) else nil
	local n = tonumber(slots)
	local pane = blockPane(cx)
	noHost = nil
	if p and n and n >= 1 and n <= 999 and not pane then
		noHost = { dir = dir, slots = n, nohost = true }
	elseif pane then
		local req = if p and n and n >= 1 and n <= 999 then { kind = "preview", dir = dir, slots = n } else { kind = "preview" }
		pcall(cx.session.event, cx.session, pane, { ev = "action", act = "shell", value = tern.json.encode(req) })
	end
	dashSync()
end

-- The preview's events, which are data: nav "<rail>\n<tab>\n<entry>", open "<rev>\n<kind>\n<value>", retry "<rev>", act
-- "<rev>\n<kind>\n<dir>\n<act or slots>" (a control: request) and preview "<dir>\n<slots>" (or "" for none).
-- Anything else, or a malformed one, does nothing.
local function dashEvent(ev: any, cx: WindowCx)
	local v = if type(ev.value) == "string" then ev.value else ""
	if ev.ev == "nav" then
		local rail, tab, entry = string.match(v, "^(%d+)\n([%w%-]*)\n(.+)$")
		if rail and listedEntry(readShell().shell, entry) then
			pcall(tern.kv.set, "dashboard", { entry = entry, tab = tab, rail = math.clamp(tonumber(rail) :: number, RAIL_MIN, RAIL_MAX) })
		end
		return
	elseif ev.ev == "preview" then
		previewRequest(cx, v)
		return
	end
	local at, rest = string.match(v, "^(%d+)(.*)$")
	if (ev.ev ~= "open" and ev.ev ~= "retry" and ev.ev ~= "act") or not at then
		return
	end
	if tonumber(at) ~= rev then
		cx:toast("info", "That changed before your click", "The dashboard preview shows what Roundhouse lists now")
		return
	end
	if ev.ev == "act" then
		local kind, dir, arg = string.match(rest, "^\n([%w%-]+)\n(.-)\n(.*)$")
		if kind == "all" and dir == "" then
			request(cx, { kind = "all", act = arg })
		elseif kind == "ctl" and dir ~= "" then
			request(cx, { kind = "ctl", dir = dir, act = arg })
		elseif (kind == "start" or kind == "slots") and dir ~= "" and string.match(arg, "^%d+$") then
			request(cx, { kind = kind, dir = dir, slots = tonumber(arg) })
		elseif kind == "retry-start" and dir ~= "" then
			request(cx, { kind = kind, dir = dir })
		end
		return
	end
	if ev.ev == "retry" then
		local r = readShell()
		dashSync(r)
		if r.state ~= "live" or r.shell.head.error then
			for _, p in cx.session:panes() do
				if p.block == BLOCK then
					pcall(cx.session.event, cx.session, p.pane, { ev = "action", act = "retry" })
					return
				end
			end
			cx:toast("info", "Roundhouse's dashboard isn't open", "Open it to start Roundhouse's watcher again")
		end
		return
	end
	local kind, value = string.match(rest, "^\n(%S+)\n(.*)$")
	if kind and openDash(cx, kind, value) then
		closeDash()
	end
end

-- Roundhouse: Dashboard preview mounts the preview in a modal over the window (or takes it down); only while
-- ROUNDHOUSE_PREVIEW=1.
tern.command({
	id = "dashboard",
	title = "Roundhouse: Dashboard preview",
	icon = "repeat",
	available = function()
		return PREVIEW
	end,
	run = function(_cx)
		if not PREVIEW then
			return
		elseif dashMounted then
			closeDash()
		else
			openDashboard()
		end
	end,
})

-- The entries' events: { ev = "open", value = "<kind> <value>" } from the sidebar and the popover (open says what each
-- does), { ev = "toggle" } from the indicator: the popover, mounted with the summary as it is now or ended with
-- focus back where it was; and the preview's (dashEvent).
function onEvent(from: string, ev: any, cx: WindowCx)
	if from == DASH then
		dashEvent(ev, cx)
		return
	end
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
