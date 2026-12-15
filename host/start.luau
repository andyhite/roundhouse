--!strict
-- Start, slots and dry runs: a project's last slot count, the Start panel, a running loop's Slots stepper and the
-- `roundhouse --dry-run --json` preview under each.
local H = require("./base")
local failureText = H.failureText
local roundhouse = H.roundhouse
local blocks = H.blocks
local lives = H.lives
local entries = H.entries
local keepRunning = H.keepRunning

-- The project's last slot count (Start's, or the one its running loop ran last: see poll), else 2.
local function slotsOf(dir: string): number
	for _, p in entries() do
		if type(p) == "table" and p.path == dir and type(p.slots) == "number" then
			return p.slots
		end
	end
	return 2
end

-- Runs `roundhouse --dry-run --json` (then args) in dir for st, a Start panel's or a running loop's preview
-- ({ seq, busy, plan, error }), then render(). Only the answer to st's latest run is kept, and only while current()
-- says st shows.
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

-- What the loop would launch with the Start panel's slots.
local function preview(state: any, cx: BlockCx, dir: string)
	local st = state.starts[dir]
	if not st or not state.data then
		return
	end
	dryRun(st, dir, { "--slots", tostring(st.slots) }, function()
		return state.starts[dir] == st
	end, function()
		if blocks[cx] then
			cx:render()
		end
	end)
end

-- The Start panel's stepper: a click shows its count at once, Updating…, and its dry run waits STEP_MS, each later click
-- starting the wait again and dropping any answer still to come, so a run of quick clicks starts one dry run, for
-- the count the last left. (tern.process.run gives no handle to stop a run already started.)
local STEP_MS = 150
local function previewSoon(state: any, cx: BlockCx, dir: string)
	local st = state.starts[dir]
	st.seq += 1
	st.busy = true
	local seq = st.seq
	tern.timer(STEP_MS, function()
		if blocks[cx] and state.starts[dir] == st and st.seq == seq then
			preview(state, cx, dir)
		end
	end)
end

-- Each running loop's preview (towerView's live), one per loop while some open block shows its Slots panel (livePanel,
-- state.slotsOpen): its dry run at the loop's own slots (the dry run reads them from its lock), rerun whenever live.key
-- changes: a slot change, Pause or Resume, a session starting or ending. A loop no open panel shows runs none (the dry
-- run runs admission over kata, and may start the omp gateway); opening one runs it (see the card's "slots" action).
-- An answer only replaces lives[dir] and redraws the blocks: the selection, drafts and the rest of the screen stay as
-- they are.
local function slotsShown(dir: string): boolean
	for _, state in blocks do
		if state.slotsOpen[dir] then
			return true
		end
	end
	return false
end

function H.refreshLives(data: any)
	local shown = {}
	for _, s in (if data then data.sections else {}) do
		if s.live and slotsShown(s.dir) then
			local dir, lv = s.dir, lives[s.dir] or { seq = 0 }
			shown[dir], lives[dir] = true, lv
			if lv.key ~= s.live.key then
				lv.key = s.live.key
				dryRun(lv, dir, {}, function()
					return lives[dir] == lv
				end, function()
					for cx in blocks do
						cx:render()
					end
				end)
			end
		end
	end
	for dir in lives do
		if not shown[dir] then
			lives[dir] = nil
		end
	end
end

-- The running loop's Slots Apply: `roundhouse --slots N` in dir with the field's count, one control at a time per
-- loop. The field keeps the count until the loop runs it (publish), so a failure leaves it to retry.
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
		H.shellBeat() -- the dashboard preview's record: not running now, and why it failed
		H.pollNow()
		if blocks[cx] then
			cx:render()
		end
	end)
end

local function openStart(state: any, cx: BlockCx, dir: string)
	state.starts[dir] = { slots = slotsOf(dir), seq = 0, busy = true }
	state.startDir = dir
	preview(state, cx, dir)
	cx:render()
end

-- Start loop: keeps the slot count in the project's kv entry and marks it to keep running; the supervisor
-- above launches it at once. The panel closes: the polls show the loop starting, then running or its error.
-- Retry (a failed start's card) takes the same path with the slots it last ran, without the panel.
local function start(state: any, cx: BlockCx, dir: string)
	local st = state.starts[dir]
	if not st then
		return
	end
	keepRunning(dir, st.slots)
	state.starts[dir] = nil
	H.pollNow()
	cx:render()
end

local function retryStart(state: any, cx: BlockCx, dir: string)
	state.starts[dir] = { slots = slotsOf(dir) }
	start(state, cx, dir)
end

-- A preview's lines: what it would launch, why the rest is skipped, and what a dry run can't tell.
local function planNodes(st: any): { any }
	local nodes = {}
	if st.error then
		table.insert(nodes, tern.ui.text({ tern.ui.span("Can't tell what it would launch: ", "error"), tern.ui.span(st.error, "error") }))
	elseif not st.plan then
		table.insert(nodes, tern.ui.text(tern.ui.span("Working out what it would launch…", "muted")))
	else
		local p = st.plan
		local launch = {}
		for _, l in p.launch do
			table.insert(launch, { label = { tern.ui.span(l.role .. " ", "muted"), tern.ui.span(l.id, "code"), tern.ui.span("  " .. l.title) } })
		end
		if p.paused then
			table.insert(nodes, tern.ui.text(tern.ui.span("The loop is paused: it launches nothing until it's resumed.", "warning")))
		end
		local inUse = if #p.inUse > 0 then `, {#p.inUse} in use` else ""
		table.insert(nodes, tern.ui.text(tern.ui.span(if #launch > 0 then `With {p.slots} slots{inUse} it would launch now:` else `With {p.slots} slots{inUse} it would launch nothing now.`)))
		if #launch > 0 then
			table.insert(nodes, tern.ui.list(launch))
		end
		local skipped = {}
		for _, s in p.skipped do
			table.insert(skipped, { label = { tern.ui.span(s.id, "code"), tern.ui.span("  " .. s.why, "muted") } })
		end
		if #skipped > 0 then
			table.insert(nodes, tern.ui.text(tern.ui.span("Skipped:")))
			table.insert(nodes, tern.ui.list(skipped))
		end
	end
	if st.busy and st.plan then
		table.insert(nodes, tern.ui.text(tern.ui.span("Updating…", "muted")))
	end
	return nodes
end

-- A slots row (the Start panel's, a running loop's Slots panel): its "Slots" label beside the stepper, then the panel's
-- buttons, all one line and the buttons the input's height, so nothing sits off its baseline (a `field` put its label
-- above the input, which pushed the input below the buttons). props: the row's own (an outside action).
local function slotsRow(key: string, at: number, buttons: { any }, props: any?): any
	local row = {
		tern.ui.text(tern.ui.span("Slots", "muted")),
		tern.ui.node("input", { key = key, text = tostring(at), stepper = true, unit = "slots", aria = "Slots" }),
	}
	for _, b in buttons do
		table.insert(row, b)
	end
	local p = props or {}
	p.gap, p.align = "sm", "center"
	return tern.ui.node("row", p, row)
end

-- The Start panel: the slot count, what the loop would launch with it and why the rest is skipped.
-- The count's stepper sends inc/dec from the input keyed "slots <dir>" (see event).
local function startPanel(st: any, dir: string, primary: boolean): { any }
	local nodes = {
		slotsRow("slots " .. dir, st.slots, {
			tern.ui.button("Start loop", { key = "start-loop", icon = "play", variant = if primary then "primary" else "default", actions = { click = "start-loop=" .. dir } }),
			tern.ui.button("Cancel", { key = "start-cancel", variant = "quiet", actions = { click = "start-cancel=" .. dir } }),
		}),
	}
	for _, n in planNodes(st) do
		table.insert(nodes, n)
	end
	return nodes
end

-- A running loop's Slots panel, in its Overview card while opened from its menu (state.slotsOpen): its Slots stepper (the
-- input keyed "live-slots <dir>") only changes the field; Apply (`roundhouse --slots N`, once) is enabled while it
-- differs from the count the loop runs, Revert puts it back, and Close (Esc) closes the panel, dropping an edit. Under
-- them, read-only, its preview.
local function livePanel(state: any, s: any): { any }
	local dir, running = s.dir, s.live.slots
	local at = state.liveSlots[dir] or running
	local row = {
		tern.ui.button("Apply", {
			key = "live-apply", icon = "check", busy = state.running[dir] == "slots",
			disabled = if at == running then `The loop already runs {running} slots` elseif state.running[dir] then "A change is running" else nil,
			actions = { click = "live-apply=" .. dir },
		}),
	}
	if at ~= running then
		table.insert(row, tern.ui.button("Revert", { key = "live-revert", icon = "undo", variant = "quiet", actions = { click = "live-revert=" .. dir } }))
	end
	table.insert(row, tern.ui.button("Close", { key = "live-close", variant = "quiet", keys = { "Esc" }, actions = { click = "live-close=" .. dir } }))
	local nodes = { slotsRow("live-slots " .. dir, at, row, { actions = { outside = if at ~= running then "live-revert=" .. dir else nil } }) }
	for _, n in planNodes(lives[dir] or {}) do
		table.insert(nodes, n)
	end
	return nodes
end

H.dryRun = dryRun
H.slotsOf = slotsOf
H.previewSoon = previewSoon
H.slotsShown = slotsShown
H.setSlots = setSlots
H.openStart = openStart
H.start = start
H.retryStart = retryStart
H.startPanel = startPanel
H.livePanel = livePanel
