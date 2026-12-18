-- The park-probe window half: every 100 ms it reads $PARK_PROBE_DIR/request.json ({n, op, key?, pane?, session?, reveal?}),
-- carries out request n once with the window's own cx, and writes {n, ok, result | err} to answer-<n>.json, so a
-- driving script (test/integration/park-probe.js) reaches what Tern offers only a window: park, unpark, focus,
-- move to a new tab, the session's panes (parked ones included), its sessions and their split trees, its current
-- session and its agents. A layout snapshot is opaque, so `save` keeps one here for a later `restore`. One Tern
-- process can show several windows (it reopens every window key the daemon keeps), each running this half on the
-- same folder: a request naming `key` is carried out only by the window of that key (cx:window_key()).
local dir = tern.getenv("PARK_PROBE_DIR")
local done = 0
local saved = nil

local ops = {
	panes = function(cx, _r) return cx.session:panes() end,
	sessions = function(cx, _r) return cx.session:sessions() end,
	current = function(cx, _r) return { name = cx.sessions:current().name, key = cx:window_key() } end,
	focused = function(cx, _r) return cx.session:focused() end,
	layouts = function(cx, _r)
		local out = {}
		for _, s in cx.session:sessions() do
			local tabs = {}
			for _, t in s.tabs do
				table.insert(tabs, cx.session:layout(t))
			end
			table.insert(out, { name = s.name, tabs = tabs })
		end
		return out
	end,
	save = function(cx, _r) saved = cx.layout:snapshot(); return true end,
	restore = function(cx, _r) return { cx.layout:restore(saved) } end,
	agents = function(cx, _r) return cx.agents:list() end,
	park = function(cx, r) return { cx.layout:park(r.pane) } end,
	unpark = function(cx, r) return { cx.layout:unpark(r.pane, r.reveal) } end,
	focus = function(cx, r) cx.layout:focus(r.pane); return true end,
	move_to_new_tab = function(cx, r) return { cx.layout:move_to_new_tab(r.pane, r.session, r.reveal) } end,
	switch = function(cx, r) cx.sessions:switch(r.session); return true end,
	new_tab = function(cx, r) return cx.layout:new_tab(r.launch, r.reveal) end,
}

local function tick(cx)
	tern.timer(100, tick)
	if not dir or not cx then
		return
	end
	local okRead, text = pcall(tern.fs.read, dir .. "/request.json", 65536)
	if not okRead then
		return
	end
	local okJson, r = pcall(tern.json.decode, text)
	if not okJson or type(r) ~= "table" or type(r.n) ~= "number" or r.n <= done then
		return
	end
	if r.key ~= nil and r.key ~= cx:window_key() then
		return
	end
	done = r.n
	local op = ops[r.op]
	local ok, result = pcall(function()
		if not op then
			error("unknown op " .. tostring(r.op))
		end
		return op(cx, r)
	end)
	local answer = if ok then { n = r.n, ok = true, result = result } else { n = r.n, ok = false, err = tostring(result) }
	local okEnc, body = pcall(tern.json.encode, answer)
	if not okEnc then
		body = tern.json.encode({ n = r.n, ok = false, err = tostring(body) })
	end
	tern.fs.write(dir .. "/answer-" .. r.n .. ".json", body)
end

tern.timer(100, tick)
