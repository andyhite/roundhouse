--!strict
-- Keeping loops running: the listed projects (tern.kv PROJECTS) and their entries, and the supervise rounds that
-- launch or adopt each project's loop.
local Base = require("./base")
local Supervisor: any = {}
-- Slot: watcher.luau, which requires this module, sets pollNow (the polls supervision asks for).
Supervisor.pollNow = nil
local SCALE = Base.SCALE
local PROJECTS = Base.PROJECTS
local PATH = Base.PATH
local NO_BUN = Base.NO_BUN
local roundhouseArgv = Base.roundhouseArgv
local Names = Base.Names
local failureText = Base.failureText
local roundhouse = Base.roundhouse
local blocks = Base.blocks

-- The listed projects' paths, in the order they were added; while kv can't be read, the last list it read (lastListed;
-- not none: the watcher would forget every project and the block draw "No projects yet").
local lastListed: { string } = {}
local function listed(): { string }
	local ok, list = pcall(tern.kv.get, PROJECTS)
	if not ok then
		return lastListed
	end
	local paths = {}
	for _, p in (if type(list) == "table" then list else {}) do
		if type(p) == "table" and type(p.path) == "string" then
			table.insert(paths, p.path)
		end
	end
	lastListed = paths
	return paths
end

-- ── keeping loops running ──────────────────────────────────────────────────────────────────────
-- A listed project's kv entry has run = true from Start until a stop: Stop or Stop now from the block, or
-- `roundhouse supervise` finding the loop stopped or failed at startup. While any has it, this
-- asks `roundhouse supervise` (src/projects/supervise.js; the rules are supervision() and bookkeeping() in src/projects/supervise.js, where bun
-- test covers them) what to do about each, and applies its answer: the kv entry's fields it sets, what it keeps for the
-- project (sent back with the next ask), a round when a start falls due, and a launch of
-- `bun <the plugin's bin/roundhouse> run --session S --slots N` in the main checkout. A loop that's already running (its
-- lock's owner lives: one this VM started, one an earlier load of the plugin or daemon left running, or one
-- started by hand) is adopted: watched through its lock, never started twice. The entry's `since` is when
-- its loop was last launched, or first adopted (supervise's clock), so a loop that stops after it, a reload in between or not, isn't
-- taken for a crash. The loop is a tern.process.spawn child, never stopped by this VM going away; the entry's `pid` is
-- that child's, so a loop that ends after a reload (Tern reports that as a process_exit event, its exit callback having
-- gone with the old VM) is matched to its project and reaches supervise with its status and stderr, as one this VM
-- watched does. What only this VM can know (its process while it runs, what supervise asked it to keep) is lost on reload.
-- Supervise rounds come every SUPERVISE_MS, the backstop for a loop this VM didn't start, and at once when a loop
-- this VM started exits or a start's delay falls due.
local SUPERVISE_MS = 10000 * SCALE

local STDERR_KEEP = 4000 -- bytes of a loop's stderr kept for supervise
local procs: { [string]: boolean } = {} -- dirs whose loop process this VM started and that still runs
local exits: { [string]: any } = {} -- how that process ended ({ status, ms, stderr, timedOut }), until the next launch
local books: { [string]: any } = {} -- the last answer's keep (backoff, quick, due, retrying), sent with the next ask
local supervising = false
local again = false -- a round was asked for while one ran: run it once that one's answer is in
local supervise: () -> ()

local function entries(): { any }
	local ok, list = pcall(tern.kv.get, PROJECTS)
	return if ok and type(list) == "table" then list else {}
end

-- Sets fields (false clears one) on dir's kv entry, if it's still listed. A kv.get that raises raises here, before
-- anything is written: writing back a list it couldn't read would delete every project.
local function setEntry(dir: string, fields: { [string]: any })
	local list = tern.kv.get(PROJECTS)
	if type(list) ~= "table" then
		return
	end
	for _, p in list do
		if type(p) == "table" and p.path == dir then
			for k, v in fields do
				p[k] = if v == false then nil else v
			end
		end
	end
	tern.kv.set(PROJECTS, list)
end

-- The listed projects' display names (kv entries' `name`) as tower's --names JSON; nil while none has one.
function Names.arg(): string?
	local names, any = {}, false
	for _, p in entries() do
		if type(p) == "table" and type(p.path) == "string" and type(p.name) == "string" and p.name ~= "" then
			names[p.path], any = p.name, true
		end
	end
	return if any then tern.json.encode(names) else nil
end

local function wanted(): { any }
	local out = {}
	for _, p in entries() do
		if type(p) == "table" and type(p.path) == "string" and p.run == true then
			table.insert(out, p)
		end
	end
	return out
end

-- Moves the listed project dir to the 0-based place `to` among the shown projects (a drag's value, or one step of ⌥↑/⌥↓):
-- kv projects is the order everywhere (the tower lists --project's order), and the answers already drawn follow it at
-- once, so a dragged row doesn't spring back while the next answer comes. False when dir isn't listed or doesn't move.
local function moveProject(state: any, dir: string, to: number): boolean
	local list, from = entries(), nil
	for i, p in list do
		if type(p) == "table" and p.path == dir then
			from = i
		end
	end
	to = math.clamp(to + 1, 1, #list)
	if not from or from == to then
		return false
	end
	table.insert(list, to, table.remove(list, from))
	tern.kv.set(PROJECTS, list)
	local at = {}
	for i, p in list do
		if type(p) == "table" then
			at[p.path] = i
		end
	end
	for _, data in { state.data, Base.latest.data } do
		if data then
			local was = {}
			for i, s in data.sections do
				was[s] = i
			end
			table.sort(data.sections, function(a, b) -- unlisted ones last, in the order they came
				local x, y = at[a.dir] or math.huge, at[b.dir] or math.huge
				return if x ~= y then x < y else was[a] < was[b]
			end)
			local ids = {}
			for _, s in data.sections do
				table.insert(ids, s.row.id)
			end
			data.select.pages.all.projects = { ids }
		end
	end
	Supervisor.pollNow()
	return true
end

local function launch(p: any, args: { string })
	local dir, started = p.path, tern.now()
	procs[dir], exits[dir] = true, nil
	for cx in blocks do -- its card stops offering Cancel start now, not a poll later
		cx:render()
	end
	local said = ""
	local ok, child = pcall(tern.process.spawn, roundhouseArgv(args), {
		cwd = dir,
		env = { PATH = PATH },
		stderr = function(line: string)
			said = string.sub(said .. line .. "\n", -STDERR_KEEP)
			tern.log.warn(`roundhouse: {dir}: {line}`) -- as it arrives, not once the loop ends
		end,
		exit = function(r: any)
			procs[dir] = nil
			exits[dir] = { status = r.status, ms = tern.now() - started, stderr = said, timedOut = false }
			pcall(setEntry, dir, { pid = false }) -- a kv that can't be written still lets supervise see the exit
			supervise()
			Supervisor.pollNow()
		end,
	})
	if ok then
		pcall(setEntry, dir, { pid = child.pid })
	else
		procs[dir] = nil
		exits[dir] = { status = 127, ms = 0, stderr = NO_BUN or tostring(child), timedOut = false }
	end
	Supervisor.pollNow()
end

-- A loop an earlier load of this plugin launched ended after it: its exit callback went with that VM, so Tern says so
-- here, and its project is the entry holding its pid. It ran from the entry's `since` (epoch ms) until now.
tern.on("process_exit", function(ev: any)
	for _, p in entries() do
		if type(p) == "table" and type(p.path) == "string" and p.pid == ev.pid then
			exits[p.path] = { status = ev.status, ms = math.max(0, os.time() * 1000 - (p.since or 0)), stderr = string.sub(ev.stderr, -STDERR_KEEP), timedOut = ev.timed_out }
			setEntry(p.path, { pid = false })
			supervise()
			Supervisor.pollNow()
		end
	end
end)

function supervise()
	local want = wanted()
	if supervising then
		again = true
		return
	elseif #want == 0 then
		return
	end
	supervising = true
	local ask, restarts = {}, {}
	for _, p in want do
		restarts[p.path] = p.restart or false
		local a = { dir = p.path, slots = p.slots, name = if type(p.name) == "string" and p.name ~= "" then p.name else nil, own = procs[p.path] == true, exit = exits[p.path], since = p.since, restart = p.restart }
		for k, v in books[p.path] or {} do
			a[k] = v
		end
		table.insert(ask, a)
	end
	local ok = pcall(roundhouse, { "supervise", "--projects", tern.json.encode(ask) }, tern.plugin.dir, 15000, function(r)
		supervising = false
		if again then
			again = false
			tern.timer(0, supervise) -- after this answer is applied
		end
		local decoded, answer = pcall(tern.json.decode, r.stdout)
		if r.status ~= 0 or not decoded or type(answer) ~= "table" then
			tern.log.warn(`roundhouse: {failureText(r, "roundhouse supervise", 15000)}`)
			return
		end
		local still = {}
		for _, p in wanted() do
			still[p.path] = p
		end
		for _, d in answer.projects do
			local p = still[d.dir]
			if not p or (p.restart or false) ~= restarts[d.dir] then
				continue -- stopped from the block meanwhile, or restarted: this answer is about the loop before
			end
			if d.warn then
				tern.log.warn(`roundhouse: {d.dir}: {d.warn}`)
				if d.set and d.set.run == false then
					Supervisor.startFailed[d.dir] = d.warn -- the page draws it until the next Start or Retry (shellWork)
				end
			end
			-- the entry first: when kv can't take it, nothing else applies and the next round asks again
			if d.set and not pcall(setEntry, d.dir, d.set) then
				continue
			end
			books[d.dir] = d.keep
			if d.wake then
				tern.timer(d.wake, supervise) -- when the start falls due, not a backstop round later
			end
			if d.launch then
				launch(p, d.args)
			end
		end
	end)
	if not ok then
		supervising = false
	end
end

local function superviseTick()
	tern.timer(SUPERVISE_MS, superviseTick) -- first, so nothing below can end it
	supervise()
end
tern.timer(500, superviseTick)

-- Marks dir's loop to keep running from now on (Start loop, Start all, Restart) and supervises at once: with slots and,
-- for a Restart, the pid of the loop it detached, which supervise waits for to go (supervision's restarting). Start
-- clears it. Supervise picks the session, from the project's name, as for a first start.
local function keepRunning(dir: string, slots: number, restart: number?)
	setEntry(dir, { slots = slots, run = true, since = false, restart = restart or false })
	exits[dir], books[dir], Supervisor.startFailed[dir] = nil, nil, nil
	supervise()
end

Supervisor.startFailed = {} -- dir -> why its loop failed at startup, until the next start
Supervisor.listed = listed
Supervisor.procs = procs
Supervisor.exits = exits
Supervisor.books = books
Supervisor.entries = entries
Supervisor.setEntry = setEntry
Supervisor.wanted = wanted
Supervisor.moveProject = moveProject
Supervisor.keepRunning = keepRunning
return Supervisor
