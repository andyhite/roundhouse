--!strict
-- Projects: `roundhouse projects` and what the dashboard's project forms run through shell.luau: Add project's
-- choices, adding a project to the list, renaming it, setting it up, removing it, syncing its source and the Project
-- settings dialog's one save (edit: name, checkout path, regular slots).
local Base = require("./base")
local Supervisor = require("./supervisor")
local Start = require("./start")
local Config = require("./settings")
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
local entries = Supervisor.entries

-- Runs `roundhouse projects <args>` and calls done with its JSON answer, or nil and why it failed.
local function project(args: { string }, timeout: number, done: (any, string?) -> ())
	roundhouse({ "projects", table.unpack(args) }, tern.plugin.dir, timeout, function(r)
		local ok, data = pcall(tern.json.decode, r.stdout)
		if not ok or type(data) ~= "table" then
			return done(nil, failureText(r, `roundhouse projects {args[1]}`, timeout))
		end
		done(data, if r.status ~= 0 then data.error or `roundhouse projects exited {r.status}` else nil)
	end)
end

-- The Add project picker's choices: `roundhouse projects candidates`, the listed repos and the loops found running left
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

-- path: picked or typed; its repo's main checkout is what's listed, `projects prepare` binding it to kata first if it isn't.
-- label: its display name, "" for the folder's. done(nil, `projects prepare`'s answer, with already = true when it was
-- listed before) once it's in the list, else done(why).
local function listPath(path: string, label: string, done: (string?, any) -> ())
	project({ "prepare", path }, 60000, function(data, err)
		if err or not data then
			done(err or "roundhouse projects prepare failed", nil)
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

-- What this VM keeps for dir (the supervisor's: a project listed again starts afresh, no restart of the old one due; and
-- every open block's: its Start request, a running loop's Slots field; the others redraw on the poll that follows), and
-- its snapshot entry: tower.json keeps repos a poll didn't read, so an outage would draw it again. The poll follows.
local function forget(dir: string)
	exits[dir], books[dir], kept[dir] = nil, nil, nil
	for _, st in blocks do
		st.setups[dir], st.starts[dir], st.liveSlots[dir], st.ctlFailed[dir] = nil, nil, nil, nil
		if st.all then
			st.all.failed[dir] = nil
		end
	end
	Watcher.shellBeat()
	local asked = pcall(roundhouse, { "tower", "--forget", dir }, tern.plugin.dir, 10000, function(_)
		Watcher.pollNow()
	end)
	if not asked then
		Watcher.pollNow()
	end
end

-- Remove: the project's kv entry goes, and with it what this VM keeps for it (forget). A loop this VM started runs on
-- (procs), untouched. Returns why it couldn't (the dashboard shows it in place).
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
	Projects.edits[dir] = nil
	forget(dir)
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

-- The Project settings dialog's save, by dir: { seq, busy } while it runs, { seq, error, field ("name", "path" or
-- "slots": the dialog's field the error goes under) } when it was refused, { seq, done, dir (the checkout the project is
-- listed at now) } when it took. seq grows with each save, so the dialog tells its own save's answer from an older one.
local edits: { [string]: any } = {}
local editSeq = 0

-- Saves req's name, path and slots (the ones it has) for the listed project at dir (s: its section in the answer).
-- A new path is validated first (`roundhouse projects check-move`, which moves and writes nothing); refused, nothing is saved.
-- Then the kv entry takes all of it in one write, keeping what it doesn't name (run flags, order). A running loop's slots
-- go to the loop itself (`roundhouse --slots`: a shrink lets its sessions finish), a stopped one's to its entry.
local STOP = "Stop its loop first: a checkout can't change while its loop or its sessions run."
local LIVE = { running = true, paused = true, draining = true, starting = true }
-- Whether the last answer shows a loop or a session at d, listed or found running.
local function liveAt(d: string): boolean
	for _, s in (if Base.latest.data then Base.latest.data.sections or {} else {}) do
		if s.dir == d and (s.live ~= nil or (s.loop and LIVE[s.loop.key])) then
			return true
		end
	end
	return false
end
local function edit(state: any, cx: BlockCx, s: any, req: any)
	local dir = s.dir
	if edits[dir] and edits[dir].busy then
		return
	end
	editSeq += 1
	local seq = editSeq
	local function finish(r: any)
		r.seq = seq
		edits[dir] = r
		Watcher.shellBeat()
	end
	local loop = s.loop and s.loop.key
	local running = s.live ~= nil
	if req.path ~= nil and (running or LIVE[loop]) then
		finish({ error = STOP, field = "path" })
		return
	end
	local function apply(path: string?)
		local at = false
		for _, p in entries() do
			at = at or (type(p) == "table" and p.path == dir)
		end
		if not at then
			return finish({ error = "That project isn't listed any more.", field = if req.path ~= nil then "path" elseif req.name ~= nil then "name" else "slots" })
		end
		local fields: { [string]: any } = { path = path }
		if path then
			-- relocate's answer is as old as its run: what changed since (a Start, an add or another move to the same
			-- checkout, a loop found there) is checked again here, at the one write
			local now = nil
			for _, p in entries() do
				if type(p) == "table" and p.path == dir then
					now = p
				elseif type(p) == "table" and p.path == path then
					return finish({ error = `{Base.homeText(path)} is already in the list. Pick another checkout, or remove that one first.`, field = "path" })
				end
			end
			if (now and now.run == true) or Supervisor.procs[dir] or liveAt(dir) then
				return finish({ error = STOP, field = "path" })
			end
			if Supervisor.procs[path] or liveAt(path) then
				return finish({ error = `A loop is running at {Base.homeText(path)}: stop it first.`, field = "path" })
			end
		end
		if req.name ~= nil then
			fields.name = if trim(req.name) == "" then false else trim(req.name)
		end
		if req.slots ~= nil and not running then
			fields.slots = req.slots
		end
		local ok, why = pcall(setEntry, dir, fields)
		if not ok then
			return finish({ error = errorLine(why), field = if path then "path" elseif req.name ~= nil then "name" else "slots" })
		end
		if req.slots ~= nil and running then
			state.liveSlots[dir] = req.slots
			Start.setSlots(state, cx, dir)
		end
		if path then
			for pcx, ps in Base.projectBlocks do
				if ps.dir == dir then
					ps.dir, ps.want, ps.keep, ps.go = path, nil, nil, nil
					if type(ps.details) == "table" then
						table.clear(ps.details)
					end
					pcx:save() -- a reload reopens it on the new checkout
					if ps.prefs and ps.holder then
						Config.Prefs.read(ps.holder()) -- its settings view reads the new checkout's page
					end
					pcx:render()
				end
			end
			Base.publishViews() -- Open Dojo finds the moved project at its new checkout, and none at the old
			forget(dir)
		end
		Watcher.pollNow()
		finish({ done = true, dir = path or dir })
	end
	edits[dir] = { seq = seq, busy = true }
	Watcher.shellBeat()
	if req.path == nil then
		return apply(nil)
	end
	local args = { "check-move", dir, req.path }
	for _, path in listed() do
		table.insert(args, "--listed")
		table.insert(args, path)
	end
	project(args, 60000, function(data, err)
		if err or not data or type(data.path) ~= "string" then
			return finish({ error = err or "roundhouse projects check-move gave no path", field = "path" })
		end
		apply(if data.same == true then nil else data.path)
	end)
end

Projects.candidates = candidates
Projects.listPath = listPath
Projects.remove = remove
Projects.sync = sync
Projects.setup = setup
Projects.edit = edit
Projects.edits = edits
return Projects
