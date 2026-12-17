--!strict
-- Start, slots and dry runs: a project's last slot count, Start loop and a running loop's Slots change, and the
-- `roundhouse --dry-run --json` run the dashboard's launch preview shows (shell.luau).
local Base = require("./base")
local Supervisor = require("./supervisor")
local Watcher = require("./watcher")
local Start: any = {}
local failureText = Base.failureText
local roundhouse = Base.roundhouse
local entries = Supervisor.entries
local keepRunning = Supervisor.keepRunning

-- The project's last slot count (Start's, or the one its running loop ran last: see poll), else 2.
local function slotsOf(dir: string): number
	for _, p in entries() do
		if type(p) == "table" and p.path == dir and type(p.slots) == "number" then
			return p.slots
		end
	end
	return 2
end

-- Runs `roundhouse --dry-run --json` (then args) in dir for st, a launch preview ({ seq, busy, plan, error }), then
-- render(). Only the answer to st's latest run is kept, and only while current() says st shows.
local function dryRun(st: any, dir: string, args: { string }, current: () -> boolean, render: () -> ())
	st.seq += 1
	local seq = st.seq
	st.busy = true
	roundhouse({ "--dry-run", "--json", table.unpack(args) }, dir, 30000, function(r)
		if not current() or st.seq ~= seq then
			return
		end
		local ok, data = pcall(tern.json.decode, r.stdout)
		st.busy = false
		if ok and type(data) == "table" and r.status == 0 then
			st.plan, st.error = data, nil
		else
			st.plan = nil
			st.error = if ok and type(data) == "table" and data.error then data.error else failureText(r, "roundhouse --dry-run", 30000)
		end
		render()
	end)
end

-- A running loop's new Regular slots (Project settings' save, projects.luau): `roundhouse --slots N` in dir with the count
-- (state.liveSlots), one control at a time per loop. The count stays until the loop runs it (publish), so a failure leaves it to retry.
local function setSlots(state: any, cx: BlockCx, dir: string)
	local n = state.liveSlots[dir]
	if not n or state.running[dir] then
		return
	end
	state.running[dir], state.ctlFailed[dir] = "slots", nil
	roundhouse({ "--slots", tostring(n) }, dir, 15000, function(r)
		state.running[dir] = nil
		if r.status ~= 0 then
			state.ctlFailed[dir] = failureText(r, `roundhouse --slots {n}`, 15000)
		end
		Watcher.shellBeat() -- the models carry what runs and why it failed: every block draws it again
		Watcher.pollNow()
	end)
end

-- Marks dir's loop to keep running at slots (keepRunning: the supervisor launches it). A loop running only Runs
-- (towerView's section runsOnly: its pid) holds the project's lock with its scheduling off: it is detached first
-- (`--stop --now`: its sessions and saved Runs go on), as Restart does, and the supervisor waits for that pid to go before
-- the project's loop starts and adopts them. One control at a time per loop (state.running).
local function begin(state: any, dir: string, slots: number)
	local s = Watcher.section(state, dir)
	local pid = if s then s.runsOnly else nil
	if type(pid) ~= "number" then
		keepRunning(dir, slots)
		return
	elseif state.running[dir] then
		return
	end
	state.running[dir], state.ctlFailed[dir] = "start", nil
	roundhouse({ "--stop", "--now" }, dir, 15000, function(r)
		state.running[dir] = nil
		if r.status == 0 then
			keepRunning(dir, slots, pid)
		else
			state.ctlFailed[dir] = failureText(r, "roundhouse --stop --now", 15000)
		end
		Watcher.shellBeat()
		Watcher.pollNow()
	end)
end

-- Start loop (state.starts[dir] holds the slots asked): keeps the slot count in the project's kv entry and marks it to
-- keep running (begin); the supervisor launches it at once. The polls show the loop starting, then running or its error.
-- Retry (a failed start's card) takes the same path with the slots it last ran.
local function start(state: any, cx: BlockCx, dir: string)
	local st = state.starts[dir]
	if not st then
		return
	end
	begin(state, dir, st.slots)
	state.starts[dir] = nil
	Watcher.pollNow()
	cx:render()
end

local function retryStart(state: any, cx: BlockCx, dir: string)
	state.starts[dir] = { slots = slotsOf(dir) }
	start(state, cx, dir)
end

Start.dryRun = dryRun
Start.slotsOf = slotsOf
Start.setSlots = setSlots
Start.begin = begin
Start.start = start
Start.retryStart = retryStart
return Start
