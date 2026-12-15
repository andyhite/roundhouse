--!strict
-- The dashboard preview's controls and what it's told of them. The roundhouse-sidebar package's `dashboard` entry draws
-- towerView's shell (its controls included) and asks first itself (Stop's and Stop all's choices, the Start panel's slot
-- count); its window half checks each request against shell.json and hands it to an open block as action `shell` (its
-- JSON), or to a new one as its argument { "shell", <JSON> }. A request: { kind, dir?, act?, slots? }:
-- - ctl: act on dir's loop: pause, resume, restart, a Stop choice (stop-now, stop) or unwant (Cancel start), run here as
--   the block's own button or modal choice runs it (control: one at a time per loop, Restart kept running by the supervisor);
-- - all: one of the head's all-actions (start, restart, update, or a Stop all choice), as allAction runs it, failures by
--   project in state.all;
-- - start (Start loop with slots, kept in the project's entry as the block's Start panel does) and retry-start;
-- - slots: a running loop's `roundhouse --slots N`, as its Slots panel's Apply;
-- - preview: what dir's loop would launch with slots (`roundhouse --dry-run --json --slots N`, read-only), the one the
--   shell shows; with no dir, none. key (the loop's live key, or "") reruns it when the loop changed.
-- Each checks the block's own answer first: what its section no longer offers says so and runs nothing. Before the
-- block's first answer it waits for it (pendingShell, publish).
-- H.shellWork is what host/watcher.luau writes beside the shell (shell.json's `work`): busy ({ [dir]: the control
-- running there }), failed ({ [dir]: its last control's failure }), all (the last all-action's failures: { label, failed:
-- [{ dir, text }] }, null with none), slots ({ [dir]: the count a Start keeps, Start's default }) and preview ({ dir, slots,
-- key, busy, error, plan: { slots, paused, inUse, launch: [{ role, id, title }], skipped: [{ id, why }], more } }, null
-- with none), every list and text bounded.
local H = require("./base")
local blocks = H.blocks

local LIST, TEXT = 20, 120
local preview: any = nil -- the shell's launch preview: { dir, slots, key, seq, busy, plan, error }

local function cap(s: any): string?
	if type(s) ~= "string" then
		return nil
	end
	return if #s > TEXT then string.sub(s, 1, TEXT - 3) .. "..." else s
end

-- Whether s's card offers act, among its buttons or Stop's choices.
local function offers(s: any, act: string): boolean
	for _, b in (if s then s.buttons else {}) do
		if b.act == act then
			return true
		end
	end
	return H.choice(s, act) ~= nil
end

local function planOf(p: any): any
	if type(p) ~= "table" then
		return nil
	end
	local launch, skipped = {}, {}
	for i, l in (if type(p.launch) == "table" then p.launch else {}) do
		if i <= LIST then
			table.insert(launch, { role = cap(l.role), id = cap(l.id), title = cap(l.title) })
		end
	end
	for i, s in (if type(p.skipped) == "table" then p.skipped else {}) do
		if i <= LIST then
			table.insert(skipped, { id = cap(s.id), why = cap(s.why) })
		end
	end
	local more = math.max(0, #(p.launch or {}) - LIST) + math.max(0, #(p.skipped or {}) - LIST)
	return { slots = p.slots, paused = p.paused == true, inUse = if type(p.inUse) == "table" then #p.inUse else 0, launch = launch, skipped = skipped, more = more }
end

function H.shellWork(): any
	local busy, failed, all = {}, {}, nil
	for _, state in blocks do
		for dir, act in state.running do
			busy[dir] = act
		end
		for dir, why in state.ctlFailed do
			failed[dir] = cap(why)
		end
		if state.all and next(state.all.failed) then
			local list = {}
			for dir, why in state.all.failed do
				table.insert(list, { dir = dir, text = cap(why) })
			end
			table.sort(list, function(a, b)
				return a.dir < b.dir
			end)
			all = { label = state.all.label, failed = list }
		end
	end
	local slots = {}
	for _, s in (if H.latest.data then H.latest.data.sections else {}) do
		if s.listed then
			slots[s.dir] = H.slotsOf(s.dir)
		end
	end
	local p = preview
	return { busy = busy, failed = failed, all = all, slots = slots,
		preview = p and { dir = p.dir, slots = p.slots, key = p.key, busy = p.busy == true, error = cap(p.error), plan = planOf(p.plan) } }
end

-- Cancel start: a loop that's starting or waiting to restart isn't started again. Once this VM launched its process the
-- card no longer offers it: Stop stops it.
function H.unwant(dir: string)
	if not H.procs[dir] then
		H.setEntry(dir, { run = false })
		H.books[dir] = nil
	end
end

-- A slot count: a whole number from 1 (the Slots steppers' floor) to 999 (a bound on what a request names).
local function count(n: any): number?
	return if type(n) == "number" and n == math.floor(n) and n >= 1 and n <= 999 then n else nil
end

-- Runs the shell's preview's dry run (one at a time: only the latest's answer is kept).
local function runPreview(dir: string, n: number, key: string)
	local st = { dir = dir, slots = n, key = key, seq = 0 }
	preview = st
	H.dryRun(st, dir, { "--slots", tostring(n) }, function()
		return preview == st
	end, H.shellBeat)
end

-- A running loop's preview follows it, as the dashboard's own Slots panel does: a new answer whose live key differs (a
-- slot change, Pause or Resume, a session starting or ending) runs it again. A Start panel's (key "") doesn't.
function H.shellFollow(data: any)
	local p = preview
	if not (p and p.key ~= "") then
		return
	end
	for _, s in (if data then data.sections else {}) do
		if s.dir == p.dir and s.live and s.live.key ~= p.key then
			runPreview(p.dir, p.slots, s.live.key)
		end
	end
end

function H.shellAction(state: any, cx: BlockCx, req: any)
	if not state.data then
		state.pendingShell = req
		return
	end
	local kind, dir, act = req.kind, req.dir, req.act
	local s = if type(dir) == "string" then H.section(state, dir) else nil
	local function no()
		cx:toast("info", "That loop no longer offers it", "The dashboard shows what Roundhouse offers now")
	end
	if kind == "ctl" and s and type(act) == "string" then
		if not offers(s, act) then
			no()
		elseif act == "unwant" then
			H.unwant(s.dir)
		elseif H.choice(s, act) then
			H.control(state, cx, s.dir, act)
		else
			no() -- Stop itself: the shell sends the choice it asked for
		end
	elseif kind == "all" and type(act) == "string" then
		if act == "stop" or act == "stop-now" then
			state.confirm = { all = true, act = act } -- the shell asked, as Stop all's modal does
		end
		H.allAction(state, cx, act)
	elseif (kind == "start" or kind == "retry-start") and s then
		local n = if kind == "start" then count(req.slots) else H.slotsOf(s.dir)
		if not (n and offers(s, kind)) then
			no()
		else
			state.starts[s.dir] = { slots = n }
			H.start(state, cx, s.dir)
		end
	elseif kind == "slots" and s then
		local n = count(req.slots)
		if not (n and s.live) then
			no()
		elseif n ~= s.live.slots then
			state.liveSlots[s.dir] = n
			H.setSlots(state, cx, s.dir)
		end
	elseif kind == "preview" then
		local n = count(req.slots)
		local key = if s and s.live then s.live.key else "" -- a running loop's: its preview follows it (shellFollow)
		if not (s and n) then
			preview = nil
		elseif not (preview and preview.dir == s.dir and preview.slots == n and preview.key == key and not preview.error) then
			runPreview(s.dir, n, key)
		end
	else
		no() -- a project no longer listed, or a request of no known kind
	end
	H.shellBeat()
	cx:render()
end
