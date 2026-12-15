--!strict
-- Window half (runs in the UI):
-- - palette commands, all going to the window's one Roundhouse block (the host's `loops`; shown, switching Tern session
--   if needed), else opening it: Roundhouse: Open overview (ctrl+alt+shift+r) shows its Overview; Add project… asks
--   for Add project; Settings opens its settings over it; Go to project opens the focused pane's project's page; Start all, Stop all and Restart all
--   run the block's head action; Answer waiting agent… (listed only while a loop session's agent asks an omp question: kv
--   `tower`'s waiting entries with input "ask") and Next waiting agent
--   (ctrl+alt+shift+n), the latter listed while any loop session's agent waits for input (an approval or dialog too),
--   answer it from a pick and prompt (the block sends it: `roundhouse answer`, no interrupt), or show its tab (the one after the focused pane in kv `tower`'s waiting), cycling through the waiting ones;
--   and, only while the focused pane is a Roundhouse block whose selection they act on, Show tab, Evidence, Open issue
--   and Retry: that block's own buttons' actions (see ACTIONS below);
-- - Roundhouse: Find… (ctrl+alt+shift+f): a picker over every listed project, its running sessions, its queued issues
--   and the issues its loop holds back (see the command);
-- - each agent's live state (`cx.agents:list()`: a session's omp, its tab's program, is listed by that
--   tab's pane id) into tern.kv `agents` as { [pane]: state }, and what each one waiting for input
--   asked into kv `asked` as { [pane]: text }, for host.luau to hand to its `roundhouse tower --watch`; written as the
--   window loads, on every agent_state and agent_finished event and every 10 s (a backstop), when they changed, and then
--   the Roundhouse blocks in the window's session told (an `agents` action), so the watcher answers at once;
-- - no toast when an agent starts waiting for input or fails: Tern's own banners and Needs you inbox report
--   both (Tern 0.9.16's notification banners; notify_needs_attention also posts a system notification);
-- - a status-line segment for panes at or under a running loop's repo or worktrees, from tern.kv `tower`, left off while the
--   roundhouse-sidebar package's status bar indicator is mounted (its heartbeat file, fresh: the indicator shows the same
--   loops, and a status bar never shows them twice);
-- - Carly's context line and her `loops` export, both towerView's `carly` as host.luau left it in kv `tower`;
-- - the routes the block opens for what only the window can do (host.luau says why):
--   - roundhouse://focus/<pane>: shows a session's tab (focusing a pane is window-only).
--   - roundhouse://browse/<url>: opens <url> (kata's web UI on an issue) in a browser block beside the block (browser
--     automation is window-only).
--   - roundhouse://issue/<dir>/<id> (each part percent-encoded): the lenses' rows (host/lens.luau); opens the block on
--     the Issues tab of the project <dir> is in, issue <id> selected, as Find… does.
--   Answer waiting agent… hands its answer to the block as an `answer-live` action (or opens one with args { "answer", json });
--   the block runs `roundhouse answer`, which delivers it only while that omp still asks that question.
--   Add project and Set up ask inside the block (an overlay in its layer): no route here.
-- - while the roundhouse-sidebar package's dashboard preview takes the entry points (ROUNDHOUSE_PREVIEW=1, the isolated
--   smoke harness, and its Dashboard preview takes entry points on), every one of those that opens the block on something
--   (the palette's Open overview, Add project…, Settings, Go to project, Find…, the all-actions, the status-line segment's
--   command and roundhouse://issue) opens the preview on it instead (toBlock's toPreview); Answer waiting agent… and the
--   selection's actions still go to the block.

local TICK_MS = 2000
-- the agents' backstop (their events sync them at once), scaled down by the tests as host.luau's periods are
local SCALE = tonumber(tern.getenv("ROUNDHOUSE_TIME_SCALE") or "") or 1
local SYNC_MS = 10000 * SCALE
local wrote: string? = nil -- the agents and asked texts this window last wrote
-- A waiting pane's transcript read, kept while it waits: { [pane]: { message = its last_message then, tool = the open ask's question } }
local reads: { [string]: { message: any, tool: string? } } = {}
local drawn: string? = nil -- the loops (and whether the indicator is on) the status line was last redrawn for
-- The sidebar package's heartbeat (sidebar/window.luau writes the time into its own data folder while its indicator is
-- mounted): fresh while it's at most three of its 10 s beats old.
local BEAT_FILE = (string.match(tern.plugin.data, "^(.*)[/\\][^/\\]+[/\\]?$") or ".") .. "/roundhouse-sidebar/indicator"
local BEAT_FRESH_S = 35 * SCALE
local indicator = false

local function get(key: string): any
	local ok, value = pcall(tern.kv.get, key) -- a torn kv.json raises; it retries on the next call
	return if ok then value else nil
end

-- Each asked text is capped at ASKED_MAX characters: host.luau hands every one to `roundhouse tower --watch` in one argument,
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

-- Every 2 s: a redraw of the status line when the loops changed since the last, or the indicator came or went (formatters'
-- answers are cached per input until then); kv `tower` changes with no event, and the heartbeat is a file.
local function indicatorOn(): boolean
	local ok, text = pcall(tern.fs.read, BEAT_FILE, 32)
	local at = if ok then tonumber(text) else nil
	return at ~= nil and at > 0 and os.time() - at <= BEAT_FRESH_S
end
local function tick()
	tern.timer(TICK_MS, tick) -- first, so nothing below can end the ticking
	local tower = get("tower") or {}
	local on = indicatorOn()
	local text = tern.json.encode({ tower.status or {}, on })
	if text ~= drawn then
		drawn, indicator = text, on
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
tern.on("agent_state", function(ev: AgentStateEvent, cx: WindowCx)
	reads[tostring(ev.pane)] = nil
	sync(cx)
end)

tern.on("agent_finished", function(_ev: AgentFinishedEvent, cx: WindowCx)
	sync(cx) -- an agent that exits or closes leaves kv `agents` now, not at the next tick
end)

-- The deepest match wins, so a repo inside another's folder shows its own loop.
tern.chrome.status(function(pane: StatusPaneInfo)
	local cwd, best, len = pane.cwd, nil, 0
	if not cwd or indicator then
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
-- While the dashboard preview takes the entry points (ROUNDHOUSE_PREVIEW=1, and the sidebar package's switch on: its data
-- folder's `entries` file says "1") the same argument goes to the roundhouse-sidebar package's preview instead (toPreview).
local PREVIEW = tern.getenv("ROUNDHOUSE_PREVIEW") == "1"
local ENTRIES_FILE = (string.match(tern.plugin.data, "^(.*)[/\\][^/\\]+[/\\]?$") or ".") .. "/roundhouse-sidebar/entries"
local GO_FILE = tern.plugin.data .. "/preview-go.json"
local handed = 0

local function previewTakes(): boolean
	if not PREVIEW then
		return false
	end
	local ok, text = pcall(tern.fs.read, ENTRIES_FILE, 8)
	return ok and text == "1"
end

-- Hands args (the block's own arguments: { "back" }, { "add" }, { "settings" }, { "all", act }, { "project", path },
-- { "issue", path, id? }) to the dashboard preview of this window: Tern's recursion guard keeps a plugin's handler from
-- running another plugin's command, so it goes in a file the sidebar package's window half reads while preview mode is on
-- (sidebar/window.luau's goTick), named by a fresh id and this window's key, which resolves it against what's listed then.
local function toPreview(cx: WindowCx, args: { string })
	handed += 1
	local doc = { id = string.format("%d.%d.%.6f", os.time(), handed, os.clock()), window = cx:window_key(), at = os.time(), args = args }
	local ok, err = pcall(tern.fs.write, GO_FILE, tern.json.encode(doc))
	if not ok then
		cx:toast("error", "Can't hand that to the dashboard preview", tostring(err))
	end
end

local function toBlock(cx: WindowCx, ev: any?, args: { string }?)
	if previewTakes() then
		toPreview(cx, args or { "back" })
		return
	end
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

-- Opens the block on the Issues tab of the project path is in, issue id selected (none: the tab alone); the block says so
-- when it no longer lists it.
local function openIssue(cx: WindowCx, path: string, id: string?)
	local args = if id then { "issue", path, id } else { "issue", path }
	toBlock(cx, { ev = "action", act = "issue", value = tern.json.encode({ path = path, id = id }) }, args)
end

-- Roundhouse: Find…: a picker over towerView's find (kv `tower`, as host.luau last left it): each listed project, its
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
		if p.block == "roundhouse.loops" then
			pcall(cx.session.event, cx.session, p.pane, { ev = "action", act = "answer-live", value = value })
			return
		end
	end
	if not cx:new_block("roundhouse.loops", { "answer", value }, "beside") then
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

-- The focused Roundhouse block's selection actions (host/selection.luau's ACTIONS: the same ids and labels): each listed
-- in the palette and Keyboard settings only while the focused pane is a roundhouse.loops block whose selection it acts on
-- (kv `actions`, which each block writes as it draws), and run there as its button's event (the block checks it again).
-- No default chord: in the block their keys (↵, e, i, r) are its own, so a palette choice and a key press each run it
-- once, and nothing is claimed outside it; a chord bound in Keyboard settings runs the command.
local ACTIONS = {
	{ id = "show-tab", label = "Show tab" },
	{ id = "open-evidence", label = "Evidence" },
	{ id = "open-issue", label = "Open issue" },
	{ id = "retry", label = "Retry" },
}

-- The focused pane, when it's a Roundhouse block, and the actions it says act on its selection now.
local function focusedActions(cx: WindowCx): (number?, { string })
	local f = cx.session:focused()
	local p = f and cx.session:pane(f)
	if not (f and p and p.block == "roundhouse.loops") then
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
				pcall(cx.session.event, cx.session, pane, { ev = "action", act = "palette", value = a.id })
			else
				cx:toast("info", `{a.label} isn't available here`, "It acts on the selection of a focused Roundhouse block")
			end
		end,
	})
end

tern.route.link(function(req, cx)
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
		local function unescape(s: string): string
			return (string.gsub(s, "%%(%x%x)", function(h: string): string
				return string.char(tonumber(h, 16) :: number)
			end))
		end
		openIssue(cx, unescape(dir), unescape(id))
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
