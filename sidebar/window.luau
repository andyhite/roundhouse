--!strict
-- The roundhouse-sidebar window half. It mounts the package's `sidebar` UI entry (panel.luau) in Tern's sidebar
-- (tern.ui.mount, slot sidebar.panel; switching tabs never hides it) and hands it what to draw; the entry sends back what
-- was pressed, and this half acts on it.
-- - What it draws is one file: sidebar.json, which roundhouse's host half writes in its own data folder (the sibling of
--   this package's, `<state>/plugin-data/roundhouse/`) on every tower answer and outage, and again on its backstop
--   (host/watcher.luau): towerView's bounded `sidebar` summary and `at`, when it was written. Each window reads it on one
--   timer (READ_MS), whatever is mounted, and hands the entry a new model only when what it would draw changed; nothing
--   here starts a process, polls per mount or supervises a loop.
-- - What the entry shows (the model's `state`): "live"; "stale", when the file's `at` is older than STALE_S (the host half
--   stopped answering: Tern quit, roundhouse unloaded) and still drawn, saying how old; "missing", with no readable file
--   (roundhouse isn't installed or hasn't answered yet). An outage or partial read the tower itself reports is its head's.
-- - Roundhouse: Toggle sidebar shows or hides it, and tern.kv `shown` keeps the choice for every window: each window's
--   read follows it (one already in that state does nothing), and a window or a reload mounts it again while it's on.
--   A mount that fails leaves it off in that window until the next toggle.
-- - What a press does, checked against the file as it is now (an item the summary no longer lists says so and opens
--   nothing): a session or a waiting agent with a tab shows that tab (switching Tern session if needed); any other item,
--   a project, or a tab that's gone opens roundhouse's dashboard (the `roundhouse.loops` block) on that item's selection
--   or that project's page, in the open block (shown, switching Tern session if needed) or, with none open, a new one
--   given it as its argument; Dashboard opens its Overview.

local MOUNT = "roundhouse"
-- Scaled down with roundhouse's own periods by the tests (ROUNDHOUSE_TIME_SCALE).
local SCALE = tonumber(tern.getenv("ROUNDHOUSE_TIME_SCALE") or "") or 1
local READ_MS = 2000 * SCALE
-- Three of the host half's 10 s backstops, and a little: a file older than this was written by a host half that stopped.
local STALE_S = 35 * SCALE
-- The summary is bounded where it's made (towerView's sidebar); this bounds what a read takes whatever is there.
local MAX_BYTES = 256 * 1024
local FILE = (string.match(tern.plugin.data, "^(.*)[/\\][^/\\]+[/\\]?$") or ".") .. "/roundhouse/sidebar.json"
local BLOCK = "roundhouse.loops"

local mounted = false
local failed = false -- a mount that failed in this window: off until the next toggle
local sent: string? = nil -- the model last handed to the mount

local function get(key: string): any
	local ok, value = pcall(tern.kv.get, key) -- a torn kv.json raises; it retries on the next call
	return if ok then value else nil
end

-- What the file says now: { state = "live" | "stale" | "missing", age (seconds since it was written), sidebar }.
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

-- The entry's model: the read's state (and, stale, how old), and the summary.
local function modelOf(r: any): any
	return { state = r.state, age = if r.state == "stale" then ago(r.age) else nil, sidebar = r.sidebar }
end

local onEvent: (ev: any, cx: WindowCx) -> ()

local function mount(model: any)
	sent = tern.json.encode(model)
	local ok, err = pcall(tern.ui.mount, MOUNT, {
		ui = "sidebar",
		slot = "sidebar.panel",
		model = model,
		event = function(ev: any, cx: WindowCx)
			onEvent(ev, cx)
		end,
		closed = function(reason: string, why: string?, _cx: WindowCx)
			mounted = false
			if reason == "failed" then
				failed = true
				tern.log.warn("roundhouse-sidebar: the sidebar failed", why or "")
			end
		end,
	})
	mounted, failed = ok, not ok
	if not ok then
		tern.log.warn("roundhouse-sidebar: can't mount the sidebar", tostring(err))
	end
end

local function unmount()
	tern.ui.unmount(MOUNT)
	mounted, sent = false, nil
end

-- One read: the mount follows kv `shown`, and a mounted one gets the model when it changed.
local function sync()
	local want = get("shown") == true
	if not want then
		if mounted then
			unmount()
		end
		failed = false
		return
	end
	if failed then
		return
	end
	local model = modelOf(read())
	if not mounted then
		mount(model)
	elseif tern.json.encode(model) ~= sent then
		sent = tern.json.encode(model)
		tern.ui.update(MOUNT, model)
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
		failed = false
		sync()
	end,
})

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

-- The entry's events: { ev = "open", value = "<kind> <value>" }, kind item (a session or a needs item by id: its tab when
-- it has one, else its dashboard selection), dash (the same item's dashboard selection), project (by dir) or dashboard.
function onEvent(ev: any, cx: WindowCx)
	if ev.ev ~= "open" or type(ev.value) ~= "string" then
		return
	end
	local kind, value = string.match(ev.value, "^(%S+) ?(.*)$")
	if kind == "dashboard" then
		dashboard(cx, { ev = "action", act = "back" }, {})
		return
	end
	local now = read().sidebar
	if kind == "project" then
		if find(now, "projects", "dir", value) then
			dashboard(cx, { ev = "action", act = "project", value = value }, { "project", value })
		else
			cx:toast("info", "That project is no longer listed")
			sync()
		end
	elseif kind == "item" or kind == "dash" then
		local x = find(now, "needs", "id", value) or find(now, "sessions", "id", value)
		if not x then
			cx:toast("info", "That item is no longer listed", "The sidebar shows what Roundhouse lists now")
			sync()
		elseif kind == "dash" or not (type(x.pane) == "number" and focus(cx, x.pane)) then
			dashboard(cx, { ev = "action", act = "item", value = value }, { "item", value })
		end
	end
end
