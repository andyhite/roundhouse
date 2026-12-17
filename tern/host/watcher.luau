--!strict
-- The tower watcher and publish: one long-lived `roundhouse tower --watch`, its answers drawn into every open block
-- (publish) and written to tern.kv `tower` for the window, its toasts, restarts and backstop, and the Tern events that
-- poll it.
local Base = require("./base")
local Supervisor = require("./supervisor")
local Watcher: any = {}
-- Calls up the stack, filled in by the later modules that own them (shell.luau, dashboard.luau). They require this
-- module, so this one can't require them back: a require cycle is an error.
Watcher.later = {} :: any
local BACKSTOP_MS = Base.BACKSTOP_MS
local AGENTS_MS = Base.AGENTS_MS
local RESTART_MS = Base.RESTART_MS
local RESTART_MAX_MS = Base.RESTART_MAX_MS
local PROJECTS = Base.PROJECTS
local PATH = Base.PATH
local NO_BUN = Base.NO_BUN
local roundhouseArgv = Base.roundhouseArgv
local trim = Base.trim
local Names = Base.Names
local errorLine = Base.errorLine
local roundhouse = Base.roundhouse
local blocks = Base.blocks
local kept = Base.kept
local listed = Supervisor.listed
local entries = Supervisor.entries
local wanted = Supervisor.wanted

-- The watcher's last answer's toast (towerView's: what's new since the answer before), shown once by the next publish,
-- and its seen, which a watcher started again carries on from (--seen), so a restart neither drops nor repeats one.
-- nil after a load: the first answer only learns.
local toast: any = nil
local seen: any = nil
-- tern.kv `tower` for the window, set only when kv holds something else (a stale answer carries towerView's
-- stale segments). Another VM's set at the same instant can drop this one (the last rename wins, and the
-- window writes `agents` on every agent change), so it's compared with what kv holds, not what was last set.
-- tern.kv `summary`, for the window's sidebar, overview and status bar indicator (tern/window/surfaces.luau, one reader
-- per window): towerView's bounded `sidebar` and `at`, the os.time() it was set. An answer or outage sets it only when the
-- summary changed, and the backstop sets it again unchanged (force), so a reader tells a host half that stopped answering
-- (its `at` too old) from one with nothing new. One over SUMMARY_MAX isn't set: the last one stays, and goes stale. The
-- dashboard block reads no summary: its models are made from Base.latest.data (towerView's whole answer: shell, shellIssues,
-- shellSessions, shellFeed, shellNeeds) in memory, and every block is drawn again on each answer (publish).
local SUMMARY_MAX = 256 * 1024
local sidebar: any = nil
local summarySet: string? = nil -- the summary last set
local function beat(force: boolean)
	if sidebar == nil then
		return
	end
	local text = tern.json.encode(sidebar)
	if (force or text ~= summarySet) and #text <= SUMMARY_MAX and pcall(tern.kv.set, "summary", { at = os.time(), sidebar = sidebar }) then
		summarySet = text
	end
end
-- The block's own state changed (a control started or ended, an answer went out, a form's outcome is in): every block
-- draws its model again, the Project blocks too (they show a Needs you answer's outcome).
function Watcher.shellBeat()
	for cx in blocks do
		cx:render()
	end
	for cx in Base.projectBlocks do
		cx:render()
	end
end
local function writeTower(data: any)
	local tower = { waiting = data.waiting, status = data.status, carly = data.carly, find = data.find, places = data.places, dojo = data.dojo }
	local text = tern.json.encode(tower)
	local ok, held = pcall(tern.kv.get, "tower")
	if not ok or tern.json.encode(held) ~= text then
		tern.kv.set("tower", tower)
	end
	sidebar = data.sidebar
	Watcher.later.shellFollow(data)
	beat(false)
end

local function section(state: any, dir: string): any
	for _, s in (if state.data then state.data.sections else {}) do
		if s.dir == dir then
			return s
		end
	end
	return nil
end

-- The control (towerView's controls entry, or one of Stop's choices) of the loop in dir that runs act.
local function choice(s: any, act: string): any
	for _, c in (if s then s.controls else {}) do
		for _, x in (if c.confirm then c.confirm.choices else { c }) do
			if x.act == act and x.args then
				return x
			end
		end
	end
	return nil
end

-- Hands the last poll's answer (latest) to every open block; poll `at` is the one that produced it. Its toast
-- (towerView's) shows once, through the first block, whatever the number open.
local function publish(at: number)
	local panes = {}
	for _, p in tern.pane.list() do
		panes[p.pane] = true
	end
	local shown = if Base.latest.error == nil then toast else nil
	toast = nil
	if Base.latest.error == nil then
		Watcher.later.shellSettle(at) -- the Needs you answers: shown again once a poll started after them answers
	end
	for cx, state in blocks do
		if panes[cx.pane] then
			state.data, state.error = Base.latest.data, Base.latest.error
			-- a running loop's Slots field goes back to following the loop once it runs the count asked for
			for _, s in (if state.data then state.data.sections else {}) do
				if s.live and state.liveSlots[s.dir] == s.live.slots and not state.running[s.dir] then
					state.liveSlots[s.dir] = nil
				end
			end
			if Base.latest.error == nil then
				-- this poll started after those replies went out: it says whether they're still waiting
				for key, sent in state.hidden do
					if sent < at then
						state.hidden[key] = nil
					end
				end
				Watcher.later.dashSettle(state, cx) -- a go waiting for this first answer, what is no longer listed
				if shown then
					cx:toast(shown.level, shown.text, shown.sub)
					shown = nil
				end
			end
			-- cx:status came in Tern 0.9.24; an older Tern has none, and calling it would end this publish before render
			if Base.latest.data and cx.status then
				local bs = Base.latest.data.blockStatus
				if bs then
					cx:status(bs.state, { msg = bs.msg, kind = bs.kind })
				else
					cx:status(nil)
				end
			end
			cx:render()
		else
			blocks[cx] = nil
			Watcher.later.dashEnd(state, cx.pane) -- the window's commands no longer act on it
		end
	end
	-- the Project blocks (project.luau) draw the same answer, each from its own state (and show the toast when no `loops`
	-- block did); one whose pane is gone is dropped, so it hears nothing more
	for cx, state in Base.projectBlocks do
		if panes[cx.pane] then
			Watcher.later.projectSettle(state, cx)
			if shown then
				cx:toast(shown.level, shown.text, shown.sub)
				shown = nil
			end
			cx:render()
		else
			Base.projectBlocks[cx] = nil
		end
	end
end

-- Panes whose program exited (pane_exited): their agent is gone, whatever kv `agents` says until the window writes it.
local exited: { [string]: boolean } = {}
-- kv key's { [pane]: value } without the exited panes; a kv read that fails would end the watcher's inputs, so it reads as none.
local function livePanes(key: string): any
	local ok, map = pcall(tern.kv.get, key)
	local out = {}
	for pane, v in (if ok and type(map) == "table" then map else {}) do
		if not exited[pane] then
			out[pane] = v
		end
	end
	return out
end

-- ── the tower watcher ─────────────────────────────────────────────────────────────────────────
-- One `roundhouse tower --watch` (src/tower/tower.js) per host, a tern.process.spawn child. It answers at once for the inputs it
-- started with, then on each line pollNow writes to its stdin (the inputs as they are now: what Tern reports, the window's
-- agents, an action, Start, and every BACKSTOP_MS the backstop for what no file shows, such as kata's labels, a dead pid or
-- kv projects another VM wrote) and whenever a listed repo's .git/roundhouse/ changes (a feed line, a claim, main's
-- check). Each answer line is drawn as it comes (answer); no process starts for any of it. A watcher that exits, or
-- can't start, has the kept snapshot drawn stale (failed: `tower --outage`) and starts again after a backoff; Retry (`r`
-- on the error card) starts it at once. Unload stops it: a child outliving its VM would watch on for nobody.
local watcher: any = nil -- the running child
local spawnAt = 0 -- gen when it started: its answers with `at` 0 are for the inputs it started with
local restartIn = RESTART_MS -- the delay before the next start after an exit
local restartTimer: any = nil
local fresh = 0 -- usable answers drawn: an outage drawing that finishes after one is dropped
local heard = 0 -- tern.now() of the watcher's last answer (or its start): the backstop kills one silent too long
local startWatcher: () -> ()

-- The watcher's inputs, as `tower` flags. The project list is what finds loops: the agents' folders (kv `interactive`)
-- only say which agents a project's Dojo may use.
local sentAgents = "" -- the agents, asked and interactive these inputs handed it last (see agentsMoved)
local function agentInputs(): (string, string, string)
	return tern.json.encode(livePanes("agents")), tern.json.encode(livePanes("asked")), tern.json.encode(livePanes("interactive"))
end
local function towerArgs(): { string }
	local agents, asked, interactive = agentInputs()
	sentAgents = agents .. "\n" .. asked .. "\n" .. interactive
	local args = { "--agents", agents, "--asked", asked, "--interactive", interactive }
	local names = Names.arg()
	if names then
		table.insert(args, "--names")
		table.insert(args, names)
	end
	for _, path in listed() do
		table.insert(args, "--project")
		table.insert(args, path)
	end
	for _, p in wanted() do
		table.insert(args, "--wanted")
		table.insert(args, p.path)
	end
	for dir in kept do
		table.insert(args, "--keep")
		table.insert(args, dir)
	end
	return args
end

-- Whether kv agents, asked or interactive differ from what the watcher last got: the window's `agents` action asks for an
-- answer only then, so busy agents' events that change nothing it reads (and every block but the first told of one change) cost none.
local function agentsMoved(): boolean
	local agents, asked, interactive = agentInputs()
	return agents .. "\n" .. asked .. "\n" .. interactive ~= sentAgents
end

-- Fresh data now (a block opened, an event, an action, Start): the watcher gets the inputs as they are, and answers.
-- With none running, one starts on the next tick (never inside the caller's handler), unless a restart is already due.
function Watcher.pollNow()
	if watcher then
		Base.gen += 1
		local line = tern.json.encode({ at = Base.gen, args = towerArgs() }) .. "\n"
		pcall(watcher.write, watcher, line) -- raises once the child ended: its exit starts the next one
	elseif not restartTimer then
		restartTimer = tern.timer(0, startWatcher)
	end
end

-- Retry on the error card: a watcher that's down starts now, not when its backoff ends.
local function retry()
	if not watcher and restartTimer then
		restartTimer:cancel()
		restartTimer = nil
	end
	Watcher.pollNow()
end

-- The watcher failed (exited, couldn't start, or an answer that can't be drawn): ask for the kept snapshot drawn stale
-- (--outage, with none of the inputs: they may be what failed). If that fails too, the old answer stays with the error;
-- head.error is the error of a projection that worked. A usable answer drawn meanwhile wins over it. missing: env found
-- no bun (127), which --outage would only meet again: the old answer stays with the error at once.
local function failed(why: string, missing: boolean?)
	local since = fresh
	local function keep(data: any)
		if fresh ~= since then
			return
		end
		pcall(function() -- a raise here (a kv write) must not cost the publish
			if data then
				Base.latest = { data = data, error = data.head.error }
				writeTower(data)
			else
				Base.latest = { data = Base.latest.data, error = why }
			end
		end)
		publish(Base.gen)
	end
	if missing then
		return keep(nil)
	end
	local outageArgs = { "tower", "--outage", string.sub(why, 1, 2000) }
	local names = Names.arg()
	if names then
		table.insert(outageArgs, "--names")
		table.insert(outageArgs, names)
	end
	-- the listed projects, in kv order: without them the outage ranks every kept repo alike, by name, and a drag or
	-- ⌥↑/⌥↓ on a card drawn there would move a project by a place it doesn't hold in the list
	for _, path in listed() do
		table.insert(outageArgs, "--project")
		table.insert(outageArgs, path)
	end
	local asked, _ = pcall(roundhouse, outageArgs, tern.plugin.dir, 10000, function(r)
		local ok, data = pcall(tern.json.decode, r.stdout)
		keep(if r.status == 0 and ok and type(data) == "table" then data else nil)
	end)
	if not asked then
		keep(nil)
	end
end

-- One line the watcher printed: towerView's answer, drawn in every block.
local function answer(line: string)
	heard = tern.now()
	local ok, data = pcall(tern.json.decode, line)
	-- an answer without sections (null, a number, {}) or a projection that raises (a kv write) fails like an exit,
	-- but the watcher runs on: its next answer is drawn as ever
	local worked, why = false, nil
	if ok and type(data) == "table" and type(data.sections) == "table" then
		worked, why = pcall(function()
			for _, s in data.sections do
				local running = #s.controls > 0
				if kept[s.dir] ~= nil and running == kept[s.dir] then
					kept[s.dir] = if running then nil else true
				end
			end
			-- a running loop's entry keeps the count it runs, however it changed (the card's Slots, roundhouse
			-- --slots N): the supervisor restarts it with that, and Start offers it
			local list, changed = entries(), false
			for _, s in data.sections do
				for _, p in (if s.live then list else {}) do
					if type(p) == "table" and p.path == s.dir and p.slots ~= s.live.slots then
						p.slots, changed = s.live.slots, true
					end
				end
			end
			if changed then
				tern.kv.set(PROJECTS, list)
			end
			writeTower(data)
			Base.latest = { data = data }
			toast, seen = data.toast, data.seen
		end)
	end
	if worked then
		fresh += 1
		restartIn = RESTART_MS
		publish(if type(data.at) == "number" and data.at > 0 then data.at else spawnAt)
	else
		failed(`roundhouse tower's answer was unusable: {string.sub(tostring(why or line), 1, 200)}`)
	end
end

local function restartLater()
	restartTimer = tern.timer(restartIn, startWatcher)
	restartIn = math.min(restartIn * 2, RESTART_MAX_MS)
end

function startWatcher()
	restartTimer = nil
	Base.gen += 1
	spawnAt = Base.gen
	local argv = roundhouseArgv({ "tower", "--watch" })
	for _, a in towerArgs() do
		table.insert(argv, a)
	end
	if seen ~= nil then
		table.insert(argv, "--seen")
		table.insert(argv, tern.json.encode(seen))
	end
	local said = "" -- the tail of its stderr: why it exited
	local ok, child = pcall(tern.process.spawn, argv, {
		cwd = tern.plugin.dir,
		env = { PATH = PATH },
		stdout = answer,
		stderr = function(line: string)
			said = string.sub(said .. line .. "\n", -2000)
		end,
		exit = function(r: any)
			watcher = nil
			local why = trim(said)
			failed(if why ~= "" then why else `roundhouse tower --watch exited {r.status}`, r.status == 127)
			restartLater()
		end,
	})
	if ok then
		watcher, heard = child, tern.now()
	else
		-- raised at the call (the program couldn't start, an argument list too long): no exit comes
		local why = NO_BUN or errorLine(child) -- not its traceback
		failed(`roundhouse tower couldn't start: {why}`)
		restartLater()
	end
end
restartTimer = tern.timer(0, startWatcher)

-- The backstop also notices a watcher alive but silent (a read blocked on a stalled mount, say): one with no answer for
-- 3 backstop periods is killed, and its exit draws the outage and starts the next, as any exit does.
local function backstop()
	tern.timer(BACKSTOP_MS, backstop) -- first, so nothing below can end it
	beat(true)
	if watcher and tern.now() - heard > 3 * BACKSTOP_MS then
		pcall(watcher.kill, watcher)
		return
	end
	Watcher.pollNow()
end
tern.timer(BACKSTOP_MS, backstop)

-- The window's agents and asked reach the watcher at once through a block's `agents` action; with no block open this
-- timer is what notices them (agentsMoved reads kv, so it costs no process while they stand still).
local function agentsTick()
	tern.timer(AGENTS_MS, agentsTick) -- first, so nothing below can end it
	if agentsMoved() then
		Watcher.pollNow()
	end
end
tern.timer(AGENTS_MS, agentsTick)

tern.on("unload", function()
	if watcher then
		watcher:kill()
	end
end)

-- Tern's events that change a loop session, each polling at once, and how one is told to be a session's: "pane",
-- a pane the last answer's `sessions` names; "line", the command line the loop types into a session's tab
-- (src/loop/loop.js), which sets ROUNDHOUSE_SESSION. A user's own shells poll nothing.
local EVENTS = {
	pane_exited = "pane",
	command_started = "line",
	command_finished = "line",
}
for name, by in EVENTS do
	tern.on(name, function(ev: any)
		local pane = tostring(ev.pane)
		if name == "pane_exited" then
			exited[pane] = true
		end
		local sessions = (Base.latest.data or {}).sessions or {}
		if (by == "pane" and sessions[pane]) or (by == "line" and string.find(ev.line or "", "ROUNDHOUSE_SESSION=", 1, true)) then
			Watcher.pollNow()
		end
	end)
end

-- The key of project dir's per-project reads in Base.latest.data (shellIssues, shellSessions and shellFeed are { [key]: … }):
-- the one its shell project names (towerView's issuesKey), else nil while dir isn't listed or has none yet.
function Watcher.projectKey(dir: string): string?
	local shell = if Base.latest.data then Base.latest.data.shell else nil
	for _, p in (if shell then shell.projects else {}) do
		if p.dir == dir and type(p.issues) == "string" and string.match(p.issues, "^%x+$") then
			return p.issues
		end
	end
	return nil
end

Watcher.section = section
Watcher.choice = choice
Watcher.agentsMoved = agentsMoved
Watcher.retry = retry
-- supervisor.luau polls through this too and is required before it is: the same cycle, one slot.
Supervisor.pollNow = Watcher.pollNow
return Watcher
