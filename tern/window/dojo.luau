--!strict
-- Dojo: a project's interactive omp conversation beside its Project block, and Discuss, what a Project block sends one.
-- Which agents a project's Dojo may use is towerView's `dojo` (src/tower/dojo.js, from what main.luau's sync writes to kv
-- `interactive`): by real checkout, never a loop's worker. Here each is checked again against this window as it is now
-- (live): still listed by cx.agents:list() in the same folder, not exited, not a worker, and a pane of this window
-- (cx.session:pane), so another window's agent is never revealed or written to from here.
-- - Roundhouse: Open Dojo…: the project of the focused pane's checkout (towerView's places, the deepest match, as Open
--   Project Beside matches it), else a picker (the folder in two projects: just those; else every listed one). Its
--   live agents: none, one new tab `Dojo · <name>` with omp started in the checkout beside a Project block on it (Dojo,
--   no prompt: nothing is sent); one, its tab shown, with a Project block split beside it unless its tab holds one on
--   that project already (a Project block on another project stays as it is; nothing else of the layout moves); several,
--   a picker of them. The route roundhouse://dojo/<dir> (a Project block's Open Dojo) does the same for that project.
-- - roundhouse://discuss/<id>: a Project block's Send. The link is untrusted and carries only an id: what is sent, to
--   whom, and which block hears back is the pending Send the host half (tern/host/project.luau) recorded under that id
--   in kv `discuss` (bound to the Project block's pane and mount, the project, the issue, the conversation and the exact
--   message), never anything the link says. An id the host doesn't hold (never recorded, expired, cancelled, the block
--   closed or already answered) is refused with a toast and asks nothing. Each id is acted on at most once: before any
--   ask it is claimed as a file of its own, <plugin data>/discussed/<id> (one file per claim, as the inbox writes, so two
--   windows claiming at once never drop each other's, as a shared kv list rewritten from each window's read would), so a
--   repeat, in any window and after a window reload, is refused. A claim goes once its id is no longer pending (each
--   claim sweeps them). The Send's block must be a Project block of this window; the target must still be one of dir's
--   live agents, in the folder the block showed, idle (one working or waiting for input would take it as a queued prompt
--   behind what it does), and the text not blank; then cx.agents:ask, Tern's native prompt submission, sends the
--   recorded text once. Never typed into a terminal. What happened (sent, or why not) goes back to the block through the
--   file inbox as a `discussed` action { id, ok, error }.
local Block = require("./block")

local Dojo = {}

-- Whether agent a is a loop's worker: its command carries the variable every session the loop launches sets.
function Dojo.managed(a: AgentBlock): boolean
	return type(a.command) == "string" and string.find(a.command, "ROUNDHOUSE_MANAGED=1", 1, true) ~= nil
end

local function tower(): any
	return Block.get("tower") or {}
end

local function placeOf(dir: string): any
	for _, p in tower().places or {} do
		if p.dir == dir then
			return p
		end
	end
	return nil
end

-- Whether cwd is the folder the tower listed agent c in: c.cwd itself, or one of c.aliases, the other spellings the tower
-- verified on the filesystem are that folder (src/tower/collect.js's aliasesOf: macOS's /var and /tmp are /private's, and
-- Tern reports a pane's either way). No prefix is ever taken on trust: a spelling the tower didn't verify is another folder.
local function inDir(c: any, cwd: any): boolean
	if type(cwd) ~= "string" or type(c.cwd) ~= "string" then
		return false
	elseif cwd == c.cwd then
		return true
	end
	for _, x in if type(c.aliases) == "table" then c.aliases else {} do
		if x == cwd then
			return true
		end
	end
	return false
end

-- dir's agents (towerView's dojo) as they are now in this window: { pane, cwd (the live one), listed (the tower's entry),
-- state }, by pane.
function Dojo.live(cx: WindowCx, dir: string): { any }
	local now = {}
	for _, a in cx.agents:list() do
		now[a.pane] = a
	end
	local out = {}
	local list = (tower().dojo or {})[dir]
	for _, c in if type(list) == "table" then list else {} do
		local a = now[c.pane]
		if a and inDir(c, a.cwd) and a.state ~= "exited" and not Dojo.managed(a) and cx.session:pane(c.pane) ~= nil then
			table.insert(out, { pane = c.pane, cwd = a.cwd, listed = c, state = a.state })
		end
	end
	return out
end

local STATES = { idle = "idle", working = "working", waiting_input = "waiting for input" }

-- Shows agent c of project p, and a Project block beside it on p unless its tab already holds one on p (kv `views`,
-- which tern/host/project.luau keeps: pane -> { dir }). A Project block on another project is left as it is, drafts
-- included; one not known to show p (no record) isn't taken for it.
local function reveal(cx: WindowCx, p: any, c: any)
	if Block.focus(cx, c.pane) ~= "shown" then
		cx:toast("error", "That conversation's tab is gone")
		return
	end
	local tab = cx.session:tab_of(c.pane)
	local views = Block.get("views")
	for _, x in cx.session:panes() do
		local v = if type(views) == "table" then views[tostring(x.pane)] else nil
		if x.block == Block.PROJECT and tab ~= nil and cx.session:tab_of(x.pane) == tab and type(v) == "table" and v.dir == p.dir then
			return
		end
	end
	Block.toProject(cx, p.dir, c.pane)
end

-- Opens project p's Dojo (see the header).
function Dojo.open(cx: WindowCx, p: any)
	local list = Dojo.live(cx, p.dir)
	if #list == 1 then
		reveal(cx, p, list[1])
		return
	elseif #list == 0 then
		local tab, err = cx.layout:tab({ name = `Dojo · {p.name}`, cwd = p.dir, split = "right", ratio = 0.64,
			{ launch = { cwd = p.dir, command = "omp" } },
			{ launch = { block = Block.PROJECT, args = { "open", p.dir } } } })
		if not tab then
			cx:toast("error", `Can't open {p.name}'s Dojo`, err)
		end
		return
	end
	local items: { PickItem } = {}
	for _, c in list do
		table.insert(items, { label = `omp in {string.match(c.cwd, "([^/\\]+)[/\\]*$") or c.cwd}`, detail = `{c.cwd} · {STATES[c.state] or c.state} · pane {c.pane}`,
			group = `{p.name}: more than one conversation`, key = tostring(c.pane) })
	end
	cx:pick({ items = items, placeholder = `Open which of {p.name}'s conversations?`, icon = "repeat", action = "open" }):next(function(item, _, cx2)
		if not item or not cx2 then
			return
		end
		for _, c in Dojo.live(cx2, p.dir) do
			if tostring(c.pane) == item.key then
				reveal(cx2, p, c)
				return
			end
		end
		cx2:toast("info", "That conversation is no longer one of this project's", item.label)
	end)
end

tern.command({
	id = "dojo",
	title = "Roundhouse: Open Dojo…",
	icon = "repeat",
	run = function(cx)
		local at = cx.session:focused()
		local pane = at and cx.session:pane(at)
		local cwd = pane and pane.cwd
		local all = tower().places or {}
		local hits = if cwd and cwd ~= "" then Block.placesAt(all, cwd) else {}
		if #hits == 1 then
			Dojo.open(cx, hits[1])
			return
		end
		local items: { PickItem } = {}
		for _, p in (if #hits > 1 then hits else all) do
			table.insert(items, { label = p.name, detail = p.path, group = if #hits > 1 then "This folder is in more than one project" else "Projects", key = p.dir })
		end
		if #items == 0 then
			cx:toast("info", "No Roundhouse project is listed yet", "Add one with Roundhouse: Add project…")
			return
		end
		cx:pick({ items = items, placeholder = "Open which project's Dojo?", icon = "repeat", action = "open" }):next(function(item, _, cx2)
			if not item or not cx2 then
				return
			end
			local p = placeOf(item.key)
			if p then
				Dojo.open(cx2, p)
			else
				cx2:toast("info", "That project is no longer listed", item.label)
			end
		end)
	end,
})

local CLAIMS = tern.plugin.data .. "/discussed" -- one file per claimed id

-- Why pending Send r can't be sent to its agent now, else nil.
local function refusal(cx: WindowCx, r: any): string?
	local from = cx.session:pane(r.block)
	if not from or from.block ~= Block.PROJECT then
		return "Nothing sent: the Project view that sent it is closed"
	elseif not string.find(r.text, "%S") then
		return "Nothing sent: the message is blank"
	end
	local listed = false
	for _, a in cx.agents:list() do
		if a.pane == r.pane and a.state ~= "exited" then
			listed = true
		end
	end
	if not listed then
		return "Nothing sent: that conversation is gone"
	elseif cx.session:pane(r.pane) == nil then
		return "Nothing sent: that conversation is in another Tern window"
	end
	for _, c in Dojo.live(cx, r.dir) do
		if c.pane == r.pane then
			if not inDir(c.listed, r.cwd) then
				return "Nothing sent: that conversation moved to another folder"
			elseif c.state == "working" then
				return "Nothing sent: that conversation is working. Send once its turn ends"
			elseif c.state ~= "idle" then
				return "Nothing sent: that conversation is waiting for an answer in its tab"
			end
			return nil
		end
	end
	return "Nothing sent: that conversation is no longer one of this project's"
end

-- Claims id (pending in kv `discuss`) as its own file, first removing the claims no longer pending; false when it can't be
-- written. The folder is listed before `discuss` is read again: a claim listed here was made for a Send recorded before
-- this read, so one still pending is never swept.
local function claim(id: string): boolean
	local ok, names = pcall(tern.fs.list, CLAIMS)
	local all = Block.get("discuss")
	for _, x in if ok and type(all) == "table" then names else {} do
		if all[x] == nil then
			pcall(tern.fs.remove, `{CLAIMS}/{x}`)
		end
	end
	return (pcall(function()
		tern.fs.mkdir(CLAIMS)
		tern.fs.write(`{CLAIMS}/{id}`, "")
	end))
end

local function discuss(cx: WindowCx, id: string)
	local all = Block.get("discuss")
	all = if type(all) == "table" then all else {}
	local r = all[id]
	if not (type(r) == "table" and type(r.block) == "number" and type(r.dir) == "string" and type(r.pane) == "number"
		and type(r.cwd) == "string" and type(r.text) == "string") then
		cx:toast("info", "Nothing sent: that Send isn't pending", "It expired, was cancelled or was never pressed in a Project view")
		return
	elseif tern.fs.exists(`{CLAIMS}/{id}`) then -- id is the host's (pending), never a path the link made up
		cx:toast("info", "Nothing sent: that Send was already acted on")
		return
	end
	local why = if claim(id) then refusal(cx, r) else "Nothing sent: Roundhouse couldn't record that Send. Try again"
	if not why then
		local ok, err = pcall(cx.agents.ask, cx.agents, r.pane, r.text)
		why = if ok then nil else `Not sent: {tostring(err)}`
	end
	Block.toPane(r.block, { ev = "action", act = "discussed", value = tern.json.encode({ id = id, ok = why == nil, error = why }) })
end

-- The routes above: { handled = true } for one of them, else nil.
function Dojo.route(req: any, cx: WindowCx): any
	local dir = string.match(req.url, "^roundhouse://dojo/([^/]+)$")
	if dir then
		local p = placeOf(Block.unescape(dir))
		if p then
			Dojo.open(cx, p)
		else
			cx:toast("info", "That project is no longer listed")
		end
		return { handled = true }
	end
	local id = string.match(req.url, "^roundhouse://discuss/([^/]+)$")
	if not id then
		return nil
	end
	discuss(cx, id)
	return { handled = true }
end

return Dojo
