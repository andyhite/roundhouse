--!strict
-- The tower watcher and publish: one long-lived `roundhouse tower --watch`, its answers drawn into every open block
-- (publish) and written to tern.kv `tower` for the window, its toasts, restarts and backstop, and the Tern events that
-- poll it.
local H = require("./base")
local BACKSTOP_MS = H.BACKSTOP_MS
local AGENTS_MS = H.AGENTS_MS
local RESTART_MS = H.RESTART_MS
local RESTART_MAX_MS = H.RESTART_MAX_MS
local PROJECTS = H.PROJECTS
local PATH = H.PATH
local NO_BUN = H.NO_BUN
local roundhouseArgv = H.roundhouseArgv
local trim = H.trim
local Names = H.Names
local errorLine = H.errorLine
local roundhouse = H.roundhouse
local blocks = H.blocks
local kept = H.kept
local listed = H.listed
local entries = H.entries
local wanted = H.wanted

-- The watcher's last answer's toast (towerView's: what's new since the answer before), shown once by the next publish,
-- and its seen, which a watcher started again carries on from (--seen), so a restart neither drops nor repeats one.
-- nil after a load: the first answer only learns.
local toast: any = nil
local seen: any = nil
-- tern.kv `tower` for the window, set only when kv holds something else (a stale answer carries towerView's
-- stale segments). Another VM's set at the same instant can drop this one (the last rename wins, and the
-- window writes `agents` on every agent change), so it's compared with what kv holds, not what was last set.
-- The roundhouse-sidebar package's inputs (sidebar/window.luau reads them, one reader per window): towerView's bounded
-- `sidebar` and `at`, the os.time() it was written, as sidebar.json in this plugin's data folder (`<state>/plugin-data/
-- roundhouse/`, beside the sidebar's own), and towerView's bounded `shell` (its dashboard preview's), `work` (what the
-- preview's controls run here: H.shellWork, host/shell.luau) and `at` as shell.json there. Every answer and outage writes
-- them, and the backstop again unchanged (beat), so a reader tells a host half that stopped answering (its `at` too old)
-- from one with nothing new; a control the preview asked for writes them as it starts and as its preview answers. Each
-- listed project's Issues tab for the preview (towerView's shellIssues, by key) is issues-<key>.json there, written only
-- when it changed: its freshness is shell.json's; its Sessions tab (towerView's shellSessions, by the same key) is
-- sessions-<key>.json and its Feed tab (towerView's shellFeed) feed-<key>.json, the same way; its Needs you inbox
-- (towerView's shellNeeds, every project's) is needs.json.
local SIDEBAR_FILE = tern.plugin.data .. "/sidebar.json"
local SHELL_FILE = tern.plugin.data .. "/shell.json"
local sidebar: any = nil
local shell: any = nil
local filesSent: { [string]: string } = {} -- each issues, sessions or feed file's text as last written, by its name
local function beat()
	if sidebar then
		pcall(tern.fs.write, SIDEBAR_FILE, tern.json.encode({ at = os.time(), sidebar = sidebar }))
	end
	if shell then
		pcall(tern.fs.write, SHELL_FILE, tern.json.encode({ at = os.time(), shell = shell, work = H.shellWork() }))
	end
end
H.shellBeat = beat
local function writeFiles(kind: string, all: any)
	for key, v in (if type(all) == "table" then all else {}) do
		if type(key) == "string" and string.match(key, "^%x+$") then
			local name, text = `{kind}-{key}.json`, tern.json.encode(v)
			-- shortcut: a project no longer listed keeps its files (nothing reads them: the reader checks the list first);
			-- sweep the folder if projects come and go by the hundred
			if filesSent[name] ~= text and pcall(tern.fs.write, `{tern.plugin.data}/{name}`, text) then
				filesSent[name] = text
			end
		end
	end
end
local function writeTower(data: any)
	local tower = { sessions = data.sessions, waiting = data.waiting, status = data.status, carly = data.carly, find = data.find }
	local text = tern.json.encode(tower)
	local ok, held = pcall(tern.kv.get, "tower")
	if not ok or tern.json.encode(held) ~= text then
		tern.kv.set("tower", tower)
	end
	sidebar, shell = data.sidebar, data.shell
	H.shellFollow(data)
	beat()
	writeFiles("issues", data.shellIssues)
	writeFiles("sessions", data.shellSessions)
	writeFiles("feed", data.shellFeed)
	local text = tern.json.encode(data.shellNeeds or {})
	if data.shellNeeds and filesSent["needs.json"] ~= text and pcall(tern.fs.write, `{tern.plugin.data}/needs.json`, text) then
		filesSent["needs.json"] = text
	end
end


-- A restored block's saved selection, mode and view, checked against the first poll it gets: a row, project or view
-- that's gone is dropped without a word (settle).
local function restored(state: any)
	if not (state.restoring and state.data) then
		return
	end
	state.restoring = nil
	if state.sel and not state.data.ids[state.sel] then
		state.sel = nil
	end
	H.settle(state)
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

-- Whether Stop all's modal offers choice act on some listed loop (towerView's all.stop).
local function stopAllOffers(data: any, act: string): boolean
	for _, x in data.all.stop.confirm.choices do
		if x.act == act and #x.dirs > 0 then
			return true
		end
	end
	return false
end

-- Hands the last poll's answer (latest) to every open block; poll `at` is the one that produced it. Its toast
-- (towerView's) shows once, through the first block, whatever the number open.
local function publish(at: number)
	local panes = {}
	for _, p in tern.pane.list() do
		panes[p.pane] = true
	end
	local shown = if H.latest.error == nil then toast else nil
	toast = nil
	if next(blocks) ~= nil then -- previews only while a block can draw them
		H.refreshLives(H.latest.data)
	end
	if H.latest.error == nil then
		H.shellSettle(at) -- the preview's sent replies: shown again once a poll started after them answers
	end
	for cx, state in blocks do
		if panes[cx.pane] then
			state.data, state.error = H.latest.data, H.latest.error
			restored(state)
			H.settle(state) -- a project removed from the list takes its Project mode with it
			-- a running loop's Slots field goes back to following the loop once it runs the count asked for
			for _, s in (if state.data then state.data.sections else {}) do
				if s.live and state.liveSlots[s.dir] == s.live.slots and not state.running[s.dir] then
					state.liveSlots[s.dir] = nil
				end
			end
			if H.latest.error == nil then
				-- this poll started after those replies went out: it says whether they're still waiting
				for key, sent in state.hidden do
					if sent < at then
						state.hidden[key] = nil
					end
				end
				-- a selected row this answer doesn't list is dropped with its card, so nothing acts on it and typing edits
				-- no hidden draft; a sent reply's or answer's row stays selected until a later poll
				local sel = state.sel
				if sel and not state.data.ids[sel] and not state.hidden[sel] then
					state.sel = nil
				end
				-- Stop's modal closes once its loop no longer offers its ↵ choice: the loop stopped by itself, or drains;
				-- Stop all's once no listed loop offers it; Stop session's once its session has no tab
				local want = state.confirm
				local t = want and want.session and state.data.targets[want.session]
				if want and not (if want.all then stopAllOffers(state.data, want.act) elseif want.session then t and t.pane ~= nil else choice(section(state, want.dir), want.act)) then
					state.confirm = nil
				end
				-- the diagnostic report's review closes once its session's report is gone or has changed: what's shown is what's copied
				local reported = state.report and state.data.targets[state.report.key]
				if state.report and not (reported and reported.report == state.report.text) then
					state.report = nil
				end
				if state.pendingAll then -- a palette command that opened this block: now there's an answer to act on
					local act = state.pendingAll
					state.pendingAll = nil
					H.allAction(state, cx, act)
				end
				if state.pendingProject then -- opened with a project (its argument, or the palette's Go to project)
					local path = state.pendingProject
					state.pendingProject = nil
					H.openProject(state, cx, path)
				end
				if state.pendingItem then -- opened with an item (the sidebar package's)
					local id = state.pendingItem
					state.pendingItem = nil
					H.openItem(state, cx, id)
				end
				if state.pendingIssue then -- opened with an issue (window.luau's Find… or a lens row)
					local want = state.pendingIssue
					state.pendingIssue = nil
					H.showIssue(state, cx, want.path, want.id)
				end
				if state.pendingCtl then -- opened with a control (the sidebar package's)
					local c = state.pendingCtl
					state.pendingCtl = nil
					H.ctlAction(state, cx, c.act, c.dir)
				end
				if state.pendingShell then -- opened with a request (the dashboard preview's)
					local req = state.pendingShell
					state.pendingShell = nil
					H.shellAction(state, cx, req)
				end
				if shown then
					cx:toast(shown.level, shown.text, shown.sub)
					shown = nil
				end
			end
			-- cx:status came in Tern 0.9.24; an older Tern has none, and calling it would end this publish before render
			if H.latest.data and cx.status then
				local bs = H.latest.data.blockStatus
				if bs then
					cx:status(bs.state, { msg = bs.msg, kind = bs.kind })
				else
					cx:status(nil)
				end
			end
			cx:render()
		else
			blocks[cx] = nil
			H.dropActions(cx.pane) -- the window's commands no longer act on it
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
-- One `roundhouse tower --watch` (src/tower.js) per host, a tern.process.spawn child. It answers at once for the inputs it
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

-- The watcher's inputs, as `tower` flags. The project list is what finds loops: no pane's working directory is passed.
local sentAgents = "" -- the agents and asked these inputs handed it last (see agentsMoved)
local function towerArgs(): { string }
	local agents, asked = tern.json.encode(livePanes("agents")), tern.json.encode(livePanes("asked"))
	sentAgents = agents .. "\n" .. asked
	local args = { "--agents", agents, "--asked", asked }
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

-- Whether kv agents or asked differ from what the watcher last got: the window's `agents` action asks for an answer only
-- then, so busy agents' events that change nothing it reads (and every block but the first told of one change) cost none.
local function agentsMoved(): boolean
	return tern.json.encode(livePanes("agents")) .. "\n" .. tern.json.encode(livePanes("asked")) ~= sentAgents
end

-- Fresh data now (a block opened, an event, an action, Start): the watcher gets the inputs as they are, and answers.
-- With none running, one starts on the next tick (never inside the caller's handler), unless a restart is already due.
function H.pollNow()
	if watcher then
		H.gen += 1
		local line = tern.json.encode({ at = H.gen, args = towerArgs() }) .. "\n"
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
	H.pollNow()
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
				H.latest = { data = data, error = data.head.error }
				writeTower(data)
			else
				H.latest = { data = H.latest.data, error = why }
			end
		end)
		publish(H.gen)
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
			H.latest = { data = data }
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
	H.gen += 1
	spawnAt = H.gen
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
	beat()
	if watcher and tern.now() - heard > 3 * BACKSTOP_MS then
		pcall(watcher.kill, watcher)
		return
	end
	H.pollNow()
end
tern.timer(BACKSTOP_MS, backstop)

-- The window's agents and asked reach the watcher at once through a block's `agents` action; with no block open this
-- timer is what notices them (agentsMoved reads kv, so it costs no process while they stand still).
local function agentsTick()
	tern.timer(AGENTS_MS, agentsTick) -- first, so nothing below can end it
	if agentsMoved() then
		H.pollNow()
	end
end
tern.timer(AGENTS_MS, agentsTick)

tern.on("unload", function()
	if watcher then
		watcher:kill()
	end
end)

-- Tern's events that change a loop session, each polling at once, and how one is told to be a session's: "pane",
-- a pane kv tower names (its `sessions`); "line", the command line the loop types into a session's tab
-- (src/loop.js), which sets ROUNDHOUSE_SESSION. A user's own shells poll nothing.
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
		local sessions = (H.latest.data or {}).sessions or {}
		if (by == "pane" and sessions[pane]) or (by == "line" and string.find(ev.line or "", "ROUNDHOUSE_SESSION=", 1, true)) then
			H.pollNow()
		end
	end)
end

H.restored = restored
H.section = section
H.choice = choice
H.agentsMoved = agentsMoved
H.retry = retry
