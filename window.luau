--!strict
-- Window half (runs in the UI):
-- - the Roundhouse palette command, which opens the host's `loops` block;
-- - each agent's live state (`cx.agents:list()`: a session's omp, typed into its tab's shell, is listed
--   by that tab's pane id) into tern.kv `agents` as { [pane]: state }, and what each one waiting for input
--   asked into kv `asked` as { [pane]: text }, for host.luau to hand to `roundhouse tower`; written on
--   every agent_state event and every 2 s, when they changed;
-- - one toast when a loop session's agent starts waiting for input, named from host.luau's tern.kv `tower`;
-- - a status-line segment for panes at or under a running loop's repo or worktrees, from tern.kv `tower`;
-- - Carly's context line and her `loops` export, both towerView's `carly` as host.luau left it in kv `tower`;
-- - the routes the block opens for what only the window can do (host.luau says why):
--   - roundhouse://focus/<pane>: shows a session's tab (focusing a pane is window-only).
--   - roundhouse://answer/<seq>: sends the answer in the block's hidden main.ask node to the agent waiting
--     in that session's pane, and tells the block `answered` with the error, if any.
--   main.ask is read off the block's surface, not kv: kv is per machine, and a remote host's block runs on
--   another one than this window. It's taken only when its seq is the link's.
--   Add project and Set up ask inside the block (an overlay in its layer): no route here.

local TICK_MS = 2000
local wrote: string? = nil -- the agents and asked texts this window last wrote
local drawn: string? = nil -- the loops the status line was last redrawn for

local function get(key: string): any
	local ok, value = pcall(tern.kv.get, key) -- a torn kv.json raises; it retries on the next call
	return if ok then value else nil
end

-- What a waiting agent asked: its last message, and the question of an ask tool it waits in (omp's ask
-- tool leaves last_message empty; the transcript names the open question).
local function askedOf(cx: WindowCx, a: AgentBlock): string
	local parts = {}
	if type(a.last_message) == "string" and string.find(a.last_message, "%S") then
		table.insert(parts, a.last_message)
	end
	local ok, t = pcall(cx.agents.transcript, cx.agents, a.pane, { last = 1 })
	for _, m in if ok then t else {} do
		for _, tool in m.tools or {} do
			if tool.name == "ask" and tool.status == "running" and type(tool.target) == "string" then
				table.insert(parts, tool.target)
			end
		end
	end
	return table.concat(parts, "\n\n")
end

local function sync(cx: WindowCx)
	local agents, asked = {}, {}
	for _, a in cx.agents:list() do
		if a.state ~= "exited" then
			agents[tostring(a.pane)] = a.state
			if a.state == "waiting_input" then
				asked[tostring(a.pane)] = askedOf(cx, a)
			end
		end
	end
	local text = tern.json.encode({ agents, asked })
	if text ~= wrote then
		wrote = text
		tern.kv.set("agents", agents)
		tern.kv.set("asked", asked)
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

tern.carly.context(function(cx)
	return ((get("tower") or {}).carly or {}).context
end)

tern.carly.export("loops", {
	sig = "() -> {{project: string, dir: string, state: string, busy: number, slots: number?, needsYou: {{kind: string, issue: string, title: string, why: string, question: string?, role: string?, pane: number?}}}}",
	doc = "Each Roundhouse project listed in this Tern: its loop's state (running, paused, draining, stopped, starting, not set up, unknown, error), busy sessions of its slots, and what needs you (sessions waiting for input or wanting approval, issues waiting on your reply).",
}, function(cx, call)
	return ((get("tower") or {}).carly or {}).loops or {}
end)

tern.command({
	id = "loops",
	title = "Roundhouse",
	icon = "repeat",
	run = function(cx)
		if not cx:new_block("roundhouse.loops", nil, "beside") then
			cx:toast("error", "The roundhouse plugin is not loaded on this host")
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
	local pane = tonumber(string.match(req.url, "^roundhouse://focus/(%d+)$"))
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
