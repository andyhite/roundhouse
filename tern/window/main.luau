--!strict
-- Window half (runs in the UI). Its modules, each required explicitly: block.luau (reaching the Roundhouse block and a
-- session's tab) and surfaces.luau (the status displays: the status-line segment, the sidebar, the status bar indicator
-- and its overview). This file holds:
-- - palette commands, all going to the window's one Roundhouse block (the host's `loops`; shown, switching Tern session
--   if needed), else opening it: Roundhouse: Open overview (ctrl+alt+shift+r) shows its Overview; Add project… asks
--   for Add project; Settings opens its settings over it; Go to project opens the focused pane's project's page; Start
--   all, Stop all and Restart all run the block's head action; Answer waiting agent… (listed only while a loop session's
--   agent asks an omp question: kv `tower`'s waiting entries with input "ask") and Next waiting agent
--   (ctrl+alt+shift+n), the latter listed while any loop session's agent waits for input (an approval or dialog too),
--   answer it from a pick and prompt (the block sends it: `roundhouse answer`, no interrupt), or show its tab (the one
--   after the focused pane in kv `tower`'s waiting), cycling through the waiting ones; and, only while the focused pane
--   is a Roundhouse block whose selection they act on, Show tab and Retry: that block's own
--   buttons' actions (see ACTIONS below; Evidence and Open issue are the Project block's own);
-- - Roundhouse: Find… (ctrl+alt+shift+f): a picker over every listed project, its running sessions, its queued issues
--   and the issues its loop holds back (see the command);
-- - Roundhouse: Open Project Beside: a Project block (`roundhouse.project`) split beside the focused pane, on the listed
--   project its working directory is in (see the command); unlike the commands above, never the Roundhouse block;
-- - Roundhouse: Open Dojo… and the Discuss sends: dojo.luau;
-- - each agent's live state (`cx.agents:list()`: a session's omp, its tab's program, is listed by that
--   tab's pane id) into tern.kv `agents` as { [pane]: state }, what each one waiting for input asked into kv `asked` as
--   { [pane]: text }, and each one's folder and whether it is a loop's worker into kv `interactive` as { [pane]: { cwd,
--   managed } } (dojo.luau's managed), for the host half to hand to its `roundhouse tower --watch`; written as
--   the window loads, on every agent_state and agent_finished event and every 10 s (a backstop), when they changed, and
--   then the Roundhouse blocks in the window's session told (an `agents` action), so the watcher answers at once;
-- - no toast when an agent starts waiting for input or fails: Tern's own banners and Needs you inbox report
--   both (Tern 0.9.16's notification banners; notify_needs_attention also posts a system notification);
-- - Carly's context line and her `loops` export, both towerView's `carly` as the host half left it in kv `tower`;
-- - the routes the block opens for what only the window can do (tern/host/main.luau says why):
--   - roundhouse://focus/<pane>: shows a session's tab (focusing a pane is window-only).
--   - roundhouse://browse/<url>: opens <url> (kata's web UI on an issue) in a browser block beside the block (browser
--     automation is window-only).
--   - roundhouse://issue/<dir>/<id> (each part percent-encoded): the lenses' rows (tern/host/lens.luau); hands the dashboard
--     block the issue, as Find… does, and it opens the Project block of the project <dir> is in on that issue.
--   - roundhouse://project/<dir>[/issue/<id> | /need/<row id>] (each part percent-encoded): the host's opens (a click on a
--     project, an issue or a Needs you row): a Project block beside the requesting pane (Block.toProject), on that issue or
--     request when named. The host asks for one only when none shows that project already: it hands that one the go itself.
--   - roundhouse://dojo/<dir> and roundhouse://discuss/<id>: a Project block's Open Dojo and Discuss Send (dojo.luau).
--   Answer waiting agent… hands its answer to the block as an `answer-live` action (or opens one with args { "answer", json });
--   the block runs `roundhouse answer`, which delivers it only while that omp still asks that question.
--   Add project, Set up and Settings are the block's own pages: no route here.
local Block = require("./block")
require("./surfaces")
local Dojo = require("./dojo")
local get, focus, toPane, toBlock, BLOCK = Block.get, Block.focus, Block.toPane, Block.toBlock, Block.BLOCK

-- the agents' backstop (their events sync them at once), scaled down by the tests as the host's periods are
local SCALE = tonumber(tern.getenv("ROUNDHOUSE_TIME_SCALE") or "") or 1
local SYNC_MS = 10000 * SCALE
local wrote: string? = nil -- the agents and asked texts this window last wrote
-- A waiting pane's transcript read, kept while it waits: { [pane]: { message = its last_message then, tool = the open ask's question } }
local reads: { [string]: { message: any, tool: string? } } = {}

-- Each asked text is capped at ASKED_MAX characters: the host hands every one to `roundhouse tower --watch` in one argument,
-- which the OS caps (128 KiB on Linux); the session's tab still shows the whole message.
local ASKED_MAX = 16000
-- What a waiting agent asked: its last message, and the question of an ask tool it waits in (omp's ask
-- tool leaves last_message empty; the transcript names the open question). The transcript is read when the pane
-- starts waiting, when its last_message changes, and on every agent_state event naming the pane (a new question can leave
-- last_message as it was); sync drops the read of a pane that stops waiting.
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
	local agents, now, kept, folders = {}, {}, {}, {}
	for _, a in cx.agents:list() do
		if a.state ~= "exited" then
			agents[tostring(a.pane)] = a.state
			folders[tostring(a.pane)] = { cwd = a.cwd, managed = Dojo.managed(a) }
			if a.state == "waiting_input" then
				now[tostring(a.pane)] = askedOf(cx, a)
				kept[tostring(a.pane)] = reads[tostring(a.pane)]
			end
		end
	end
	reads = kept
	local text = tern.json.encode({ agents, now, folders })
	if text ~= wrote then
		tern.kv.set("agents", agents)
		tern.kv.set("asked", now)
		tern.kv.set("interactive", folders)
		wrote = text -- only once all three are written: a set that raised is tried again next sync
		-- no chrome redraw: the status line reads kv `tower`, not `agents`; Tern marks a waiting agent's tab itself
		for _, p in cx.session:panes() do
			if p.block == BLOCK then
				toPane(p.pane, { ev = "action", act = "agents" })
			end
		end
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
tern.timer(0, syncTick)
tern.on("window_start", function(cx: WindowCx)
	sync(cx)
end)

-- Only kv `agents` follows agents here; Tern itself announces one waiting or failing (see the header).
tern.on("agent_state", function(ev: AgentStateEvent, cx: WindowCx)
	reads[tostring(ev.pane)] = nil
	sync(cx)
end)

tern.on("agent_finished", function(_ev: AgentFinishedEvent, cx: WindowCx)
	sync(cx) -- an agent that exits or closes leaves kv `agents` now, not at the next tick
end)

tern.carly.context(function(cx)
	return ((get("tower") or {}).carly or {}).context
end)

tern.carly.export("loops", {
	sig = "() -> {{project: string, dir: string, state: string, busy: number, slots: number?, needsYou: {{kind: string, issue: string, title: string, why: string, question: string?, pane: number?}}}}",
	doc = "Each Roundhouse project listed in this Tern: its loop's state (running, paused, draining, stopped, starting, not set up, unknown, error), busy sessions of its slots, and what needs you: the Needs you inbox's durable requests (questions, proposals, stuck sessions, blocked runs). An agent asking or waiting in its tab is Tern's own attention, not listed here.",
}, function(cx, call)
	return ((get("tower") or {}).carly or {}).loops or {}
end)

tern.command({
	id = "loops",
	title = "Roundhouse: Open overview",
	icon = "repeat",
	keys = { "ctrl+alt+shift+r" },
	run = function(cx)
		toBlock(cx, { ev = "action", act = "back" }, { "back" })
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

-- Roundhouse: Settings: the block's settings page.
tern.command({
	id = "settings",
	title = "Roundhouse: Settings",
	icon = "repeat",
	run = function(cx)
		toBlock(cx, { ev = "action", act = "settings" }, { "settings" })
	end,
})

-- Roundhouse: Restart all, Stop all and Start all: the block's head actions; which projects each acts on is the host's
-- (towerView's all).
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

-- Roundhouse: Open Project Beside: a Project block split to the right of the focused pane (the conversation stays there,
-- focused), on the listed project (kv `tower`'s places) the pane's working directory is in, its checkout or a worktree
-- of it. With none to match, a picker: the directory in two projects at once lists just those two; in none, Add a
-- project… (the Roundhouse block's Add project page) and every listed project; no directory, every listed project. A
-- choice is looked up again in kv `tower` as it is then (one gone since says so); dismissed, nothing opens. No project
-- listed and no directory: a toast pointing at Add project.
local function places(): { any }
	return (get("tower") or {}).places or {}
end

tern.command({
	id = "project-beside",
	title = "Roundhouse: Open Project Beside",
	icon = "repeat",
	run = function(cx)
		local at = cx.session:focused()
		local pane = at and cx.session:pane(at)
		local cwd = pane and pane.cwd
		local all = places()
		local hits = if cwd then Block.placesAt(all, cwd) else {}
		if #hits == 1 then
			Block.toProject(cx, hits[1].dir, at)
			return
		end
		local items: { PickItem } = {}
		local group = if #hits > 1 then "This folder is in more than one project" elseif cwd then "Not in a Roundhouse project: open another" else "Projects"
		if cwd and #hits == 0 then
			table.insert(items, { label = "Add a project…", detail = cwd, group = "Not in a Roundhouse project", key = "" })
		end
		for _, p in (if #hits > 1 then hits else all) do
			table.insert(items, { label = p.name, detail = p.path, group = group, key = p.dir })
		end
		if #items == 0 then
			cx:toast("info", "No Roundhouse project is listed yet", "Add one with Roundhouse: Add project…")
			return
		end
		cx:pick({ items = items, placeholder = "Open which project beside?", icon = "repeat", action = "open" }):next(function(item, _, cx2)
			if not item or not cx2 then
				return
			elseif item.key == "" then
				toBlock(cx2, { ev = "action", act = "add" }, { "add" })
				return
			end
			for _, p in places() do
				if p.dir == item.key then
					Block.toProject(cx2, p.dir, at)
					return
				end
			end
			cx2:toast("info", "That project is no longer listed", item.label)
		end)
	end,
})

-- Opens the block on the Issues tab of the project path is in, issue id selected (none: the tab alone); the block says so
-- when it no longer lists it.
local function openIssue(cx: WindowCx, path: string, id: string?)
	local args = if id then { "issue", path, id } else { "issue", path }
	toBlock(cx, { ev = "action", act = "issue", value = tern.json.encode({ path = path, id = id }) }, args)
end

-- Roundhouse: Find…: a picker over towerView's find (kv `tower`, as the host half last left it): each listed project, its
-- running sessions, its queue's picks in pick order and the issues it holds back with why, grouped by project, each
-- row's detail leading with it (one id in two projects is two rows). Typing filters on a row's label: a project's
-- name, an issue's or a session's id and title. The choice is looked up again in kv `tower` as it is then: a row gone
-- since says so; a session shows its own tab (closed since: says so); a project opens its page, an issue its project's
-- Issues tab with it selected, a more row that tab alone. Nothing listed: a toast, no empty picker. Dismissed: nothing.
local function findRows(): { any }
	return (get("tower") or {}).find or {}
end

tern.command({
	id = "find",
	title = "Roundhouse: Find…",
	icon = "repeat",
	keys = { "ctrl+alt+shift+f" },
	run = function(cx)
		local items: { PickItem } = {}
		for _, r in findRows() do
			table.insert(items, { label = r.label, detail = r.detail, group = r.project, key = r.id })
		end
		if #items == 0 then
			cx:toast("info", "Nothing to find", "No Roundhouse project is listed yet")
			return
		end
		cx:pick({ items = items, placeholder = "Find a project, issue or session…", icon = "repeat", action = "open" }):next(function(item, _, cx2)
			if not item or not cx2 then
				return
			end
			local r = nil
			for _, x in findRows() do
				if x.id == item.key then
					r = x
				end
			end
			if not r then
				cx2:toast("info", "That's no longer listed", item.label)
			elseif r.kind == "session" then
				if not focus(cx2, r.pane) then
					cx2:toast("error", "That session's tab is gone")
				end
			elseif r.kind == "project" then
				toBlock(cx2, { ev = "action", act = "project", value = r.dir }, { "project", r.dir })
			else
				openIssue(cx2, r.dir, if r.kind == "issue" then r.issue else nil)
			end
		end)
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

-- The waiting sessions whose agent asks an omp question (towerView's input "ask"): the only ones a free-text answer
-- goes to.
local function asking(): { any }
	local list = {}
	for _, w in waiting() do
		if w.input == "ask" then
			table.insert(list, w)
		end
	end
	return list
end

-- Gives the block of this session (the first roundhouse.loops pane, no focus change) the answer to run; none: opens one
-- with it. The block runs `roundhouse answer` and toasts the outcome.
local function answerVia(cx: WindowCx, value: string)
	for _, p in cx.session:panes() do
		if p.block == BLOCK then
			toPane(p.pane, { ev = "action", act = "answer-live", value = value })
			return
		end
	end
	if not cx:new_block(BLOCK, { "answer", value }, "beside") then
		cx:toast("error", "The roundhouse plugin is not loaded on this host")
	end
end

tern.command({
	id = "answer",
	title = "Roundhouse: Answer waiting agent…",
	icon = "repeat",
	available = function()
		return #asking() > 0
	end,
	run = function(cx)
		local items: { PickItem } = {}
		for _, w in asking() do
			local q = string.gsub(w.asked, "%s+", " ")
			table.insert(items, { label = `{w.issue} ({w.role})`, detail = if string.find(q, "%S") then q else w.title, group = w.project, pane = w.pane, issue = w.issue, run = w.run, ask = w.ask, dir = w.dir })
		end
		cx:pick({ items = items, placeholder = "Answer waiting agent…", icon = "repeat", action = "answer" }):next(function(item, _, cx2)
			if not item or not cx2 then
				return
			end
			cx2:prompt({ placeholder = `Answer {item.issue}'s agent`, icon = "repeat", action = "send" }):next(function(text, _, cx3)
				if not cx3 or not text or not string.find(text, "%S") then
					return
				end
				answerVia(cx3, tern.json.encode({ dir = item.dir, run = item.run, ask = item.ask, issue = item.issue, text = text }))
			end)
		end)
	end,
})

-- The focused Roundhouse block's selection actions (the same ids and labels as dashboard.luau's PALETTE): each listed
-- in the palette and Keyboard settings only while the focused pane is a roundhouse.loops block whose selection it acts on
-- (kv `actions`, which each block writes as it draws), and run there as its button's event (the block checks it again).
-- No default chord: in the block their keys (↵, r) are its own, so a palette choice and a key press each run it
-- once, and nothing is claimed outside it; a chord bound in Keyboard settings runs the command.
local ACTIONS = {
	{ id = "show-tab", label = "Show tab" },
	{ id = "retry", label = "Retry" },
}

-- The focused pane, when it's a Roundhouse block, and the actions it says act on its selection now.
local function focusedActions(cx: WindowCx): (number?, { string })
	local f = cx.session:focused()
	local p = f and cx.session:pane(f)
	if not (f and p and p.block == BLOCK) then
		return nil, {}
	end
	local all = get("actions")
	local ids = if type(all) == "table" then all[tostring(f)] else nil
	return f, if type(ids) == "table" then ids else {}
end

for _, a in ACTIONS do
	tern.command({
		id = a.id,
		title = "Roundhouse: " .. a.label,
		icon = "repeat",
		available = function(cx: WindowCx): boolean
			local _, ids = focusedActions(cx)
			return table.find(ids, a.id) ~= nil
		end,
		run = function(cx)
			local pane, ids = focusedActions(cx)
			if pane and table.find(ids, a.id) then
				toPane(pane, { ev = "action", act = "palette", value = a.id })
			else
				cx:toast("info", `{a.label} isn't available here`, "It acts on the selection of a focused Roundhouse block")
			end
		end,
	})
end

tern.route.link(function(req, cx)
	local handled = Dojo.route(req, cx)
	if handled then
		return handled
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
	local dir, id = string.match(req.url, "^roundhouse://issue/([^/]+)/([^/]+)$")
	if dir and id then
		openIssue(cx, Block.unescape(dir), Block.unescape(id))
		return { handled = true }
	end
	local project, kind, what = string.match(req.url, "^roundhouse://project/([^/]+)/(%a+)/([^/]+)$")
	if not project then
		project = string.match(req.url, "^roundhouse://project/([^/]+)$")
	end
	if project then
		Block.toProject(cx, Block.unescape(project), req.pane, if kind == "issue" or kind == "need" then kind else nil, if what then Block.unescape(what) else nil, true)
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
