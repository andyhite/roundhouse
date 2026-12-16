--!strict
-- The block: tern.block.define("loops"), thin. Its pane mounts the package's `dashboard` UI (plugin.toml, tern/ui/dashboard/main.luau),
-- so there is no view, key or editing here: `model` hands the UI what to draw and `event` runs what it sends
-- (dashboard.luau, which holds the navigation, the requests and the model). This file builds the base state the
-- services (shell.luau, selection.luau, projects.luau, start.luau) act on, registers the block for the watcher's
-- publish (watcher.luau draws every block again on each answer: that re-runs `model`) and drops it when its pane ends.
local Base = require("./base")
local Watcher = require("./watcher")
local Dashboard = require("./dashboard")
local blocks = Base.blocks

tern.block.define("loops", {
	init = function(cx, args, saved)
		-- data and error: the watcher's latest answer until the next. The rest is what the services keep per block: drafts,
		-- picks, askAt, sending, failed and hidden (the Needs you answers), running and ctlFailed (a loop's control in
		-- flight, its failure), starts (Start requests), liveSlots (a running loop's Slots field), setups, syncing and
		-- syncFailed (a project's Set up and Sync now), and all (the last all-action's failures, nil with none).
		local state = { drafts = {}, picks = {}, askAt = {}, hidden = {}, sending = {}, failed = {}, running = {}, ctlFailed = {}, starts = {}, liveSlots = {}, setups = {}, syncing = {}, syncFailed = {}, data = Base.latest.data, error = Base.latest.error }
		blocks[cx] = state
		Dashboard.dashInit(state, cx, args, saved)
		Watcher.pollNow() -- fresh data at once, not up to BACKSTOP_MS later
		return state
	end,
	-- What init rebuilds the block from: its navigation (the dashboard's: entry, tab, rail, keep).
	save = function(state)
		return Dashboard.dashSave(state)
	end,
	title = function(state)
		return if state.data then state.data.title else "Roundhouse"
	end,
	model = function(state, cx)
		return Dashboard.dashModel(state, cx)
	end,
	event = function(state, ev, cx)
		Dashboard.dashEvent(state, ev, cx)
	end,
	unmount = function(state, cx)
		blocks[cx] = nil
		Dashboard.dashEnd(state, cx.pane)
	end,
})
