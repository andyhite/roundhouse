--!strict
-- Window half (runs in the UI):
-- - palette commands, all going to the window's one Roundhouse block (the host's `loops`; shown, switching Tern session
--   if needed), else opening it: Roundhouse: Open overview (ctrl+alt+shift+r) shows its Overview; Add project… asks
--   for Add project; Settings opens its settings over it; Go to project opens the focused pane's project's page; Start all, Stop all and Restart all
--   run the block's head action; Answer waiting agent… and Next waiting agent
--   (ctrl+alt+shift+n), listed only while a loop session's agent waits for input (kv `tower`'s waiting, towerView's),
--   answer it from a pick and prompt, or show its tab (the one after the focused pane in kv `tower`'s waiting), cycling through the waiting ones;
-- - each agent's live state (`cx.agents:list()`: a session's omp, its tab's program, is listed by that
--   tab's pane id) into tern.kv `agents` as { [pane]: state }, and what each one waiting for input
--   asked into kv `asked` as { [pane]: text }, for host.luau to hand to its `roundhouse tower --watch`; written as the
--   window loads, on every agent_state and agent_finished event and every 10 s (a backstop), when they changed, and then
--   the Roundhouse blocks in the window's session told (an `agents` action), so the watcher answers at once;
-- - no toast when an agent starts waiting for input or fails: Tern's own banners and Needs you inbox report
--   both (Tern 0.9.16's notification banners; notify_needs_attention also posts a system notification);
-- - a status-line segment for panes at or under a running loop's repo or worktrees, from tern.kv `tower`;
-- - Carly's context line and her `loops` export, both towerView's `carly` as host.luau left it in kv `tower`;
-- - the routes the block opens for what only the window can do (host.luau says why):
--   - roundhouse://focus/<pane>: shows a session's tab (focusing a pane is window-only).
--   - roundhouse://answer/<seq>: sends the answer in the block's hidden main.ask node to the agent waiting
--     in that session's pane, and tells the block `answered` with the error, if any.
--   - roundhouse://browse/<url>: opens <url> (kata's web UI on an issue) in a browser block beside the block (browser
--     automation is window-only).
--   main.ask is read off the block's surface, not kv: kv is per machine, and a remote host's block runs on
--   another one than this window. It's taken only when its seq is the link's.
--   Add project and Set up ask inside the block (an overlay in its layer): no route here.

local TICK_MS = 2000
-- the agents' backstop (their events sync them at once), scaled down by the tests as host.luau's periods are
local SYNC_MS = 10000 * (tonumber(tern.getenv("ROUNDHOUSE_TIME_SCALE") or "") or 1)
local wrote: string? = nil -- the agents and asked texts this window last wrote
-- A waiting pane's transcript read, kept while it waits: { [pane]: { message = its last_message then, tool = the open ask's question } }
local reads: { [string]: { message: any, tool: string? } } = {}
local drawn: string? = nil -- the loops the status line was last redrawn for

local function get(key: string): any
	local ok, value = pcall(tern.kv.get, key) -- a torn kv.json raises; it retries on the next call
	return if ok then value else nil
end

-- Each asked text is capped at ASKED_MAX characters: host.luau hands every one to `roundhouse tower --watch` in one argument,
-- which the OS caps (128 KiB on Linux); the session's tab still shows the whole message.
local ASKED_MAX = 16000
-- What a waiting agent asked: its last message, and the question of an ask tool it waits in (omp's ask
-- tool leaves last_message empty; the transcript names the open question). The transcript is read when the pane
-- starts waiting and again only when its last_message changes; sync drops the read of a pane that stops waiting.
local function askedOf(cx: WindowCx, a: AgentBlock): string
	local pane = tostring(a.pane)
	local read = reads[pane]
	if not read or read.message ~= a.last_message then
		read = { message = a.last_message, tool = nil }
		local ok, t = pcall(cx.agents.transcript, cx.agents, a.pane, { last = 1 })
		for _, m in if ok then t else {} do
			for _, tool in m.tools or {} do
				if tool.name == "ask" and tool.status == "running" and type(tool.target) == "string" then
					read.tool = tool.target
				end
			end
		end
		reads[pane] = read
	end
	local parts = {}
	if type(a.last_message) == "string" and string.find(a.last_message, "%S") then
		table.insert(parts, a.last_message)
	end
	if read.tool then
		table.insert(parts, read.tool)
	end
	local text = table.concat(parts, "\n\n")
	local cut = utf8.offset(text, ASKED_MAX + 1)
	return if cut then string.sub(text, 1, cut - 1) else text
end

local function sync(cx: WindowCx)
	local agents, now, kept = {}, {}, {}
	for _, a in cx.agents:list() do
		if a.state ~= "exited" then
			agents[tostring(a.pane)] = a.state
			if a.state == "waiting_input" then
				now[tostring(a.pane)] = askedOf(cx, a)
				kept[tostring(a.pane)] = reads[tostring(a.pane)]
			end
		end
	end
	reads = kept
	local text = tern.json.encode({ agents, now })
	if text ~= wrote then
		tern.kv.set("agents", agents)
		tern.kv.set("asked", now)
		wrote = text -- only once both are written: a set that raised is tried again next sync
		-- no chrome redraw: the status line reads kv `tower`, not `agents`; Tern marks a waiting agent's tab itself
		for _, p in cx.session:panes() do
			if p.block == "roundhouse.loops" then
				pcall(cx.session.event, cx.session, p.pane, { ev = "action", act = "agents" })
			end
		end
	end
end

-- Every 2 s: a redraw of the status line when the loops changed since the last (formatters' answers are cached
-- per input until then); kv `tower` changes with no event.
local function tick()
	tern.timer(TICK_MS, tick) -- first, so nothing below can end the ticking
	local tower = get("tower") or {}
	local text = tern.json.encode(tower.status or {})
	if text ~= drawn then
		drawn = text
		tern.chrome.refresh()
	end
end
local function syncTick(cx: WindowCx?)
	tern.timer(SYNC_MS, syncTick)
	if cx then
		sync(cx)
	end
end
-- The first sync as the window loads: window_start for a window that opens with the plugin loaded (it runs once per
-- window, not again on a reload), the load timer's for a reload (no cx while no window has opened yet). The
-- ticks themselves start from load either way.
tern.timer(0, tick)
tern.timer(0, syncTick)
tern.on("window_start", function(cx: WindowCx)
	sync(cx)
end)

-- Only kv `agents` follows agents here; Tern itself announces one waiting or failing (see the header).
tern.on("agent_state", function(_ev: AgentStateEvent, cx: WindowCx)
	sync(cx)
end)

tern.on("agent_finished", function(_ev: AgentFinishedEvent, cx: WindowCx)
	sync(cx) -- an agent that exits or closes leaves kv `agents` now, not at the next tick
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

tern.carly.context(function(cx)
	return ((get("tower") or {}).carly or {}).context
end)

tern.carly.export("loops", {
	sig = "() -> {{project: string, dir: string, state: string, busy: number, slots: number?, needsYou: {{kind: string, issue: string, title: string, why: string, question: string?, role: string?, pane: number?}}}}",
	doc = "Each Roundhouse project listed in this Tern: its loop's state (running, paused, draining, stopped, starting, not set up, unknown, error), busy sessions of its slots, and what needs you (sessions waiting for input or wanting approval, issues waiting on your reply).",
}, function(cx, call)
	return ((get("tower") or {}).carly or {}).loops or {}
end)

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

-- One Roundhouse block per window: every palette command that shows it goes to the first one with a tab (a parked one
-- can't be shown), sends it ev and shows it, switching Tern session if needed; with none, it opens one with args, which
-- its init acts on once its first answer is in. The block is `fullscreen` (plugin.toml), so Tern opens it in a tab of its
-- own whatever `where` says. Loops don't depend on it: they run in the host whatever blocks are open.
local function toBlock(cx: WindowCx, ev: any?, args: { string }?)
	for _, p in cx.session:panes() do
		if p.block == "roundhouse.loops" and focus(cx, p.pane) then
			if ev then
				pcall(cx.session.event, cx.session, p.pane, ev)
			end
			return
		end
	end
	if not cx:new_block("roundhouse.loops", args, "beside") then
		cx:toast("error", "The roundhouse plugin is not loaded on this host")
	end
end

tern.command({
	id = "loops",
	title = "Roundhouse: Open overview",
	icon = "repeat",
	keys = { "ctrl+alt+shift+r" },
	run = function(cx)
		toBlock(cx, { ev = "action", act = "back" })
	end,
})

tern.command({
	id = "add",
	title = "Roundhouse: Add project…",
	icon = "repeat",
	run = function(cx)
		toBlock(cx, { ev = "action", act = "add" }, { "add" })
	end,
})

-- Roundhouse: Settings: the block's settings, a modal over it (the global and each project's config).
tern.command({
	id = "settings",
	title = "Roundhouse: Settings",
	icon = "repeat",
	run = function(cx)
		toBlock(cx, { ev = "action", act = "settings" }, { "settings" })
	end,
})

-- Roundhouse: Restart all, Stop all and Start all: the block's head actions. Stop all opens its confirm modal there,
-- as the button does; which projects each acts on is the host's (towerView's all).
local function allCommand(id: string, title: string, act: string)
	tern.command({
		id = id,
		title = title,
		icon = "repeat",
		run = function(cx)
			toBlock(cx, { ev = "action", act = "all=" .. act }, { "all", act })
		end,
	})
end
allCommand("restart-all", "Roundhouse: Restart all", "restart")
allCommand("stop-all", "Roundhouse: Stop all", "stop-all")
allCommand("start-all", "Roundhouse: Start all", "start")

-- Roundhouse: Go to project: the focused pane's project's page in the block. Which project the directory is in
-- is the host's (a listed project's checkout or one of its worktrees); none says so there.
tern.command({
	id = "open-project",
	title = "Roundhouse: Go to project",
	icon = "repeat",
	run = function(cx)
		local focused = cx.session:focused()
		local pane = focused and cx.session:pane(focused)
		local cwd = pane and pane.cwd
		if not cwd then
			cx:toast("info", "The focused pane has no working directory")
			return
		end
		toBlock(cx, { ev = "action", act = "project", value = cwd }, { "project", cwd })
	end,
})

-- The loop sessions whose agent waits for input, by pane: { pane, project, issue, role, title, asked }, from the tower's
-- answer (towerView's waiting): a waiting agent no loop session runs isn't one.
local function waiting(): { any }
	return (get("tower") or {}).waiting or {}
end

local function anyWaiting(): boolean
	return #waiting() > 0
end

-- The first waiting session after the focused pane, else the first: each press shows the next in turn. waiting() is in
-- pane order (towerView's).
tern.command({
	id = "next",
	title = "Roundhouse: Next waiting agent",
	icon = "repeat",
	keys = { "ctrl+alt+shift+n" },
	available = anyWaiting,
	run = function(cx)
		local list, at = waiting(), cx.session:focused() or -1
		local pick = list[1]
		for _, w in list do
			if w.pane > at then
				pick = w
				break
			end
		end
		if not pick then
			cx:toast("info", "No loop session's agent is waiting")
		elseif not focus(cx, pick.pane) then
			cx:toast("error", "That session's tab is gone")
		end
	end,
})

-- Sends a.text to the agent in pane a.pane while it waits for input. omp's ask tool keeps a prompt queued
-- until its question closes, so once Tern takes the answer the open question is interrupted and the answer
-- goes in as the agent's next message. An agent that isn't waiting is left alone: its turn isn't cut.
local function answerAgent(cx: WindowCx, a: any): string?
	local state = "exited"
	for _, ag in cx.agents:list() do
		if ag.pane == a.pane then
			state = ag.state
		end
	end
	if state == "exited" then
		return "The agent has exited, so it can't take the answer."
	elseif state ~= "waiting_input" then
		return `The agent isn't waiting for an answer now (it's {string.gsub(state, "_", " ")}).`
	end
	local function why(err: any): string
		-- Tern's error without the Luau prefix and traceback: "agent already has a pending prompt"
		local s = string.gsub(string.match(tostring(err), "^[^\n]*") or "", "^runtime error: ", "")
		return (string.gsub(s, "^.-:%d+: ", ""))
	end
	local ok, err = pcall(cx.agents.ask, cx.agents, a.pane, a.text)
	if not ok then
		return `The agent can't take the answer: {why(err)}.`
	end
	ok, err = pcall(cx.agents.interrupt, cx.agents, a.pane)
	return if ok then nil else `The answer is queued, but the agent's question didn't close: {why(err)}.`
end

tern.command({
	id = "answer",
	title = "Roundhouse: Answer waiting agent…",
	icon = "repeat",
	available = anyWaiting,
	run = function(cx)
		local items: { PickItem } = {}
		for _, w in waiting() do
			local q = string.gsub(w.asked, "%s+", " ")
			table.insert(items, { label = `{w.issue} ({w.role})`, detail = if string.find(q, "%S") then q else w.title, group = w.project, pane = w.pane, issue = w.issue })
		end
		cx:pick({ items = items, placeholder = "Answer waiting agent…", icon = "repeat", action = "answer" }):next(function(item, _, cx2)
			if not item or not cx2 then
				return
			end
			cx2:prompt({ placeholder = `Answer {item.issue}'s agent`, icon = "repeat", action = "send" }):next(function(text, _, cx3)
				if not cx3 or not text or not string.find(text, "%S") then
					return
				end
				local err = answerAgent(cx3, { pane = item.pane, text = text })
				if err then
					cx3:toast("error", `{item.issue}'s agent didn't get the answer`, err)
				else
					cx3:toast("success", `Answered {item.issue}'s agent`)
				end
			end)
		end)
	end,
})

local function findNode(node: any, id: string): any?
	if type(node) ~= "table" then
		return nil
	elseif node.id == id then
		return node
	end
	for _, child in if type(node.c) == "table" then node.c else {} do
		local hit = findNode(child, id)
		if hit then
			return hit
		end
	end
	return nil
end

-- What the block in pane asked for: its hidden main.ask node, decoded; nil when it has none.
local function askOf(cx: WindowCx, pane: number): any?
	local ok, tree = pcall(cx.session.surface, cx.session, pane, { root = "main.ask", max_chars = 64000 })
	local node = ok and type(tree) == "table" and findNode(tree.main, "main.ask")
	local text = node and type(node.p) == "table" and node.p.text
	local decoded, a = pcall(tern.json.decode, if type(text) == "string" then text else "")
	return if decoded then a else nil
end

-- seq is the ask the link names. The block renders it before opening the link, but over a remote host the link
-- can arrive first: look again for up to 2 s before saying no block asked.
local function claimAnswer(req: any, cx: WindowCx, seq: number?, tries: number)
	local a = askOf(cx, req.pane)
	if type(a) ~= "table" or a.kind ~= "answer" or a.seq ~= seq then
		if tries > 0 then
			tern.timer(100, function(cx2)
				if cx2 then
					claimAnswer(req, cx2, seq, tries - 1)
				end
			end)
		else
			cx:toast("error", "That request came from no Roundhouse block")
		end
		return
	end
	local err = answerAgent(cx, a)
	-- The block that asked may be gone by now (closed, or its session replaced): nothing takes the
	-- answer then, and a raise here would toast "timer failed" from Tern.
	pcall(function()
		cx.session:event(req.pane, { ev = "action", act = "answered", value = tern.json.encode({ key = a.key, error = err }) })
	end)
end

tern.route.link(function(req, cx)
	local seq = string.match(req.url, "^roundhouse://answer/(%d+)$")
	if seq then
		claimAnswer(req, cx, tonumber(seq), 20)
		return { handled = true }
	end
	local url = string.match(req.url, "^roundhouse://browse/(https?://.+)$")
	if url then
		cx.browser:call({ op = "open", owner = req.pane, url = url, how = "beside" }):next(function(r: any, err: any, cx2: any)
			local why = err or (r and r.error and r.error.message)
			if why then
				cx2:toast("error", "Can't open kata's web UI", tostring(why))
			end
		end)
		return { handled = true }
	end
	local pane = tonumber(string.match(req.url, "^roundhouse://focus/(%d+)$"))
	if not pane then
		return nil
	end
	if not focus(cx, pane) then
		cx:toast("error", "That session's tab is gone")
	end
	return { handled = true }
end)
