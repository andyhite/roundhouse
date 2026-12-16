--!strict
-- Projects: `roundhouse project` and what the dashboard's project forms run through shell.luau: Add project's
-- choices, adding a project to the list, renaming it, setting it up, removing it and syncing its source.
local Base = require("./base")
local Supervisor = require("./supervisor")
local Watcher = require("./watcher")
local Projects: any = {}
local PROJECTS = Base.PROJECTS
local trim = Base.trim
local Names = Base.Names
local failureText = Base.failureText
local errorLine = Base.errorLine
local roundhouse = Base.roundhouse
local blocks = Base.blocks
local kept = Base.kept
local listed = Supervisor.listed
local exits = Supervisor.exits
local books = Supervisor.books
local setEntry = Supervisor.setEntry

-- Runs `roundhouse project <args>` and calls done with its JSON answer, or nil and why it failed.
local function project(args: { string }, timeout: number, done: (any, string?) -> ())
	roundhouse({ "project", table.unpack(args) }, tern.plugin.dir, timeout, function(r)
		local ok, data = pcall(tern.json.decode, r.stdout)
		if not ok or type(data) ~= "table" then
			return done(nil, failureText(r, `roundhouse project {args[1]}`, timeout))
		end
		done(data, if r.status ~= 0 then data.error or `roundhouse project exited {r.status}` else nil)
	end)
end

-- The Add project picker's choices: `roundhouse project candidates`, the listed repos and the loops found running left
-- out; done(items, why kata's projects couldn't be listed, if so).
local function candidates(state: any, done: (items: { any }, err: string?) -> ())
	local args = { "candidates" }
	for _, path in listed() do
		table.insert(args, "--listed")
		table.insert(args, path)
	end
	for _, s in (if state.data then state.data.sections else {}) do
		if not s.listed then
			table.insert(args, s.dir)
		end
	end
	project(args, 20000, function(data, err)
		local e = err or (data and data.error)
		done(if data and type(data.items) == "table" then data.items else {}, if type(e) == "string" and e ~= "" then e else nil)
	end)
end

-- path: picked or typed; its repo's main checkout is what's listed, `project add` binding it to kata first if it isn't.
-- label: its display name, "" for the folder's. done(nil, `project add`'s answer, with already = true when it was
-- listed before) once it's in the list, else done(why).
local function listPath(path: string, label: string, done: (string?, any) -> ())
	project({ "add", path }, 60000, function(data, err)
		if err or not data then
			done(err or "roundhouse project add failed", nil)
			return
		end
		-- a torn kv.json raises on get (and on set): the list it can't read is never written over
		local read, held = pcall(tern.kv.get, PROJECTS)
		local list = if read and type(held) == "table" then held else {}
		for _, p in list do
			if type(p) == "table" and p.path == data.path then
				data.already = true
				done(nil, data)
				return
			end
		end
		table.insert(list, { path = data.path, name = if label ~= "" then label else nil })
		local wrote, why = false, held
		if read then
			wrote, why = pcall(tern.kv.set, PROJECTS, list)
		end
		if not wrote then
			done(errorLine(why), nil)
			return
		end
		Watcher.pollNow()
		done(nil, data)
	end)
end

-- Rename (the settings page's Name row): the project's kv entry takes the name (a blank one clears it: the folder's
-- name again). The next start or restart uses this Tern session name; the kata project and checkout keep their names.
function Names.rename(cx: BlockCx, dir: string, label: string)
	local ok, why = pcall(setEntry, dir, { name = if label == "" then false else label })
	if not ok then
		cx:toast("error", "Can't rename that project", errorLine(why))
		return
	end
	Watcher.pollNow()
end

-- Remove: the project's kv entry goes, and with it what this VM keeps for it: the supervisor's (a project listed
-- again starts afresh, no restart of the old one due) and every open block's (its Start request, a running loop's Slots
-- field; the others redraw on the poll that follows). A loop this VM started runs on (procs), untouched. Returns why it
-- couldn't (the dashboard shows it in place).
local function remove(dir: string): string?
	-- a torn kv.json raises on get (and on set): the list it can't read is never written over
	local read, held = pcall(tern.kv.get, PROJECTS)
	local keep = {}
	for _, p in (if read and type(held) == "table" then held else {}) do
		if not (type(p) == "table" and p.path == dir) then
			table.insert(keep, p)
		end
	end
	local wrote, why = false, held
	if read then
		wrote, why = pcall(tern.kv.set, PROJECTS, keep)
	end
	if not wrote then
		return errorLine(why)
	end
	exits[dir], books[dir], kept[dir] = nil, nil, nil
	for _, st in blocks do
		st.setups[dir], st.starts[dir], st.liveSlots[dir], st.ctlFailed[dir] = nil, nil, nil, nil
		if st.all then
			st.all.failed[dir] = nil
		end
	end
	Watcher.shellBeat()
	-- its snapshot entry goes too (tower.json keeps repos a poll didn't read), or an outage would draw it again; the poll follows
	local asked = pcall(roundhouse, { "tower", "--forget", dir }, tern.plugin.dir, 10000, function(_)
		Watcher.pollNow()
	end)
	if not asked then
		Watcher.pollNow()
	end
	return nil
end

-- Sync now: `roundhouse sync` in dir (120 s: the source command may be a slow tracker query), one at a time per project
-- in a block (state.syncing); once it ends a poll brings the state it recorded. Its failure is kept (state.syncFailed,
-- which the dashboard shows).
local function sync(state: any, dir: string)
	if state.syncing[dir] then
		return
	end
	state.syncFailed[dir] = nil
	local function settle(why: string?)
		state.syncing[dir] = nil
		state.syncFailed[dir] = why
		Watcher.pollNow()
		Watcher.shellBeat()
	end
	state.syncing[dir] = true
	local ok, err = pcall(roundhouse, { "sync" }, dir, 120000, function(r: any)
		settle(if r.status ~= 0 then failureText(r, "roundhouse sync", 120000) else nil)
	end)
	if not ok then
		settle(tostring(err))
	else
		Watcher.shellBeat()
	end
end

-- Runs roundhouse init for Set up of d.dir: its check (d.text), and its Project (d.project) as --project unless
-- .kata.toml binds one (d.bound). The outcome is state.setups[dir]: what init wrote, its notes and warnings, or its
-- error with the field it names (init's refusal of the name another checkout uses).
local function setup(state: any, dir: string, d: any)
	if (state.setups[dir] and state.setups[dir].busy) or trim(d.text) == "" then
		return
	end
	state.setups[dir] = { busy = true }
	Watcher.shellBeat()
	local args = { "setup", dir, "--check", trim(d.text) }
	if not d.bound and trim(d.project) ~= "" then
		table.insert(args, "--project")
		table.insert(args, trim(d.project))
	end
	project(args, 90000, function(data, err)
		state.setups[dir] = { wrote = if data and data.wrote then data.wrote else {}, notes = if data and type(data.notes) == "table" then data.notes else {}, warnings = if data and data.warnings then data.warnings else {}, next = if data and data.next then data.next else {}, error = err,
			field = if data and type(data.field) == "string" then data.field else nil }
		Watcher.pollNow()
		Watcher.shellBeat()
	end)
end

Projects.candidates = candidates
Projects.listPath = listPath
Projects.remove = remove
Projects.sync = sync
Projects.setup = setup
return Projects
