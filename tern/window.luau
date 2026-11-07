--!strict
-- Window half (runs in the UI):
-- - the Build loops palette command, which opens the host's `loops` block;
-- - each agent's live state (`cx.agents:list()`: a session's omp, typed into its tab's shell, is listed
--   by that tab's pane id) into tern.kv `agents` as { [pane]: state }, for host.luau to hand to
--   `build-loop tower`; written on every agent_state event and every 2 s, when it changed;
-- - one toast when a loop session's agent starts waiting for input, named from host.luau's tern.kv `tower`;
-- - a status-line segment for panes at or under a running loop's repo or worktrees, from tern.kv `tower`;
-- - the routes the block opens for what only the window can do (host.luau says why):
--   - build-loop://focus/<pane>: shows a session's tab (focusing a pane is window-only).
--   - build-loop://add: the Add project picker, from the items the block left in kv ask.<its pane>, with
--     Other folder… for a typed path; the choice goes back to the block as an `add` action.
--   - build-loop://setup: asks for the check command of the project in kv ask.<its pane>, the block's
--     suggestion filled in; the answer goes back as a `setup-run` action.
--   - build-loop://start: opens the tab a project's loop runs in and types its command (startTab says
--     where); answered with a `started` or `start-failed` action.

local TICK_MS = 2000
local wrote: string? = nil -- the agents this window last wrote
local drawn: string? = nil -- the loops the status line was last redrawn for

local function get(key: string): any
	local ok, value = pcall(tern.kv.get, key) -- a torn kv.json raises; it retries on the next call
	return if ok then value else nil
end

local function sync(cx: WindowCx)
	local agents = {}
	for _, a in cx.agents:list() do
		if a.state ~= "exited" then
			agents[tostring(a.pane)] = a.state
		end
	end
	local text = tern.json.encode(agents)
	if text ~= wrote then
		wrote = text
		tern.kv.set("agents", agents)
	end
end

-- Every 2 s: the agents for the host, and a redraw of the status line when the loops changed since the
-- last (its formatter's answers are cached per pane until then).
local function tick(cx: WindowCx?)
	tern.timer(TICK_MS, tick) -- first, so nothing below can end the ticking
	if cx then
		sync(cx)
	end
	local text = tern.json.encode((get("tower") or {}).status or {})
	if text ~= drawn then
		drawn = text
		tern.chrome.refresh()
	end
end
-- From load, not window_start: that runs once per window, and not again when the plugin reloads.
tern.timer(0, tick)

tern.on("agent_state", function(ev: AgentStateEvent, cx: WindowCx)
	sync(cx)
	if ev.new == "waiting_input" and ev.old ~= "waiting_input" then
		local s = ((get("tower") or {}).sessions or {})[tostring(ev.pane)]
		if s then
			cx:toast("info", `{s.project}: {s.issue} ({s.role}) needs you`, s.title)
		end
	end
end)

-- The deepest match wins, so a repo inside another's folder shows its own loop.
tern.chrome.status(function(pane: StatusPaneInfo)
	local cwd, best, len = pane.cwd, nil, 0
	if not cwd then
		return nil
	end
	for _, loop in (get("tower") or {}).status or {} do
		for _, d in loop.dirs do
			if #d > len and (cwd == d or string.sub(cwd, 1, #d + 1) == d .. "/") then
				best, len = loop.segments, #d
			end
		end
	end
	return best
end)

tern.command({
	id = "loops",
	title = "Build loops",
	icon = "repeat",
	run = function(cx)
		if not cx:new_block("build-loop.loops", nil, "beside") then
			cx:toast("error", "The build-loop plugin is not loaded on this host")
		end
	end,
})

-- The tab a loop starts in: in the session holding a pane at or under the project's checkout, else the one
-- named after the project, else a new one by that name. Focus stays where it was. Once its shell shows a
-- prompt, the loop's command is typed into it, so the loop gets the user's shell environment and a loop
-- that exits leaves its output and the shell to read. done(cx, pane) or done(cx, nil, why).
local PROMPT_MS = 15000
local function startTab(cx: WindowCx, a: any, done: (WindowCx, number?, string?) -> ())
	local dir = a.dir
	local tabSession = {}
	for _, t in cx.session:tabs() do
		tabSession[t.id] = t.session
	end
	local session = nil
	for _, p in cx.session:panes() do
		local cwd = p.cwd or ""
		if p.tab and tabSession[p.tab] and (cwd == dir or string.sub(cwd, 1, #dir + 1) == dir .. "/") then
			session = tabSession[p.tab]
			break
		end
	end
	session = session or cx.session:find_session(a.name)
	local current, focused = cx.sessions:current(), cx.session:focused()
	local pane: number? = nil
	if session then
		pane = cx.layout:new_tab({ cwd = dir }, { focus = false })
		if pane and session ~= current.id then
			local moved, why = cx.layout:move_to_new_tab(pane, session, { focus = false })
			if not moved then
				cx.layout:close(pane)
				return done(cx, nil, why or "the tab couldn't be moved to its session")
			end
		end
	else
		-- create shows the new session; the user's session and focused pane come back at once
		local s = cx.sessions:create({ name = a.name, cwd = dir })
		for _, info in cx.session:sessions() do
			if info.id == s.id and info.tabs[1] then
				pane = (cx.session:layout(info.tabs[1]) or {}).focus
			end
		end
		cx.sessions:switch(current.id)
		if focused then
			cx.layout:focus(focused)
		end
	end
	if not pane then
		return done(cx, nil, "no tab opened")
	end
	local opened, at = pane, tern.now()
	local function typed(cx2: WindowCx?)
		if not cx2 then
			return
		end
		-- a shell still starting can raise ("no program runs in that pane"): that's retried like no prompt yet
		local ok, state = pcall(function(): string
			local p = cx2.session:pane(opened)
			if not p then
				return "gone"
			elseif p.at_prompt then
				cx2:run(opened, a.command .. "\r")
				return "typed"
			end
			return "waiting"
		end)
		if ok and state == "typed" then
			done(cx2, opened)
		elseif ok and state == "gone" then
			done(cx2, nil, "its tab closed before its shell was ready")
		elseif tern.now() - at > PROMPT_MS then
			done(cx2, nil, if ok then "its tab's shell showed no prompt within 15 s" else tostring(state))
		else
			tern.timer(100, typed)
		end
	end
	typed(cx)
end

local function claimAsk(req: any, cx: WindowCx, kind: string)
	local key = "ask." .. req.pane
	local a = tern.kv.get(key)
	tern.kv.set(key, nil)
	if type(a) ~= "table" or a.kind ~= kind then
		cx:toast("error", "That request came from no Build loops block")
		return
	end
	local function answer(cx2: WindowCx, act: string, value: string)
		cx2.session:event(req.pane, { ev = "action", act = act, value = value })
	end
	if kind == "start" then
		startTab(cx, a, function(cx2, pane, why)
			if pane then
				answer(cx2, "started", tern.json.encode({ dir = a.dir, pane = pane }))
			else
				answer(cx2, "start-failed", tern.json.encode({ dir = a.dir, error = why }))
			end
		end)
		return
	end
	if kind == "setup" then
		cx:prompt({ value = a.check, placeholder = `Check command for {a.name}: exits 0 when it builds and its tests pass`, icon = "check", action = "set up" }):next(function(text, _, cx2)
			if cx2 and text and string.find(text, "%S") then
				answer(cx2, "setup-run", tern.json.encode({ dir = a.dir, check = text }))
			end
		end)
		return
	end
	if type(a.error) == "string" and a.error ~= "" then
		cx:toast("error", "kata's projects aren't listed", a.error)
	end
	local items: { PickItem } = {}
	for _, it in if type(a.items) == "table" then a.items else {} do
		table.insert(items, { label = it.name, detail = it.detail, group = it.group, path = it.path })
	end
	table.insert(items, { label = "Other folder…", detail = "Type the path of a checkout", group = "Other", icon = "folder", typed = true })
	cx:pick({ items = items, placeholder = "Add project…", icon = "repeat", action = "add" }):next(function(item, _, cx2)
		if not item or not cx2 then
			return
		elseif item.typed then
			cx2:prompt({ placeholder = "Full path of the project's checkout", icon = "folder", action = "add" }):next(function(text, _, cx3)
				if cx3 and text and string.find(text, "%S") then
					answer(cx3, "add", text)
				end
			end)
		else
			answer(cx2, "add", item.path)
		end
	end)
end

tern.route.link(function(req, cx)
	local kind = string.match(req.url, "^build%-loop://(%a+)$")
	if kind == "add" or kind == "setup" or kind == "start" then
		claimAsk(req, cx, kind)
		return { handled = true }
	end
	local pane = tonumber(string.match(req.url, "^build%-loop://focus/(%d+)$"))
	if not pane then
		return nil
	end
	local tab = cx.session:tab_of(pane)
	if not tab then
		cx:toast("error", "That session's tab is gone")
		return { handled = true }
	end
	-- Its tab may live in another Tern session: show that one first.
	for _, s in cx.session:sessions() do
		if table.find(s.tabs, tab) then
			if not s.current then
				cx.sessions:switch(s.id)
			end
			break
		end
	end
	cx.layout:focus(pane)
	return { handled = true }
end)
