--!strict
-- Host half (runs in the daemon): the `build-loop.loops` block. Every 2 s it hands the working directory
-- of every pane on this host to `build-loop tower` (src/tower.js, beside this plugin) and draws what that
-- returns: the title, and a card per repo with a table of its sessions, idle slots, waits and blocked
-- runs. What to show, and in what order, is decided there, where `bun test` covers it.

local POLL_MS = 2000
-- The daemon's environment isn't the login shell's: bun's usual homes go first on PATH.
-- ponytail: fixed bun locations; read a configured bun path if one turns up elsewhere.
local PATH = (tern.getenv("HOME") or "") .. "/.bun/bin:/opt/homebrew/bin:/usr/local/bin:" .. (tern.getenv("PATH") or "/usr/bin:/bin")
-- When narrow, the role hides first, then the title, then time and cost.
local COLS = {
	{ id = "state", head = "State", priority = 4 },
	{ id = "role", head = "Role" },
	{ id = "issue", head = "Issue", mono = true, priority = 4 },
	{ id = "title", head = "Title", grow = 1, priority = 1 },
	{ id = "time", head = "Time", align = "end", mono = true, priority = 2 },
	{ id = "cost", head = "Cost", align = "end", mono = true, priority = 2 },
} :: { any }

local function open(cx: BlockCx): boolean
	for _, p in tern.pane.list() do
		if p.pane == cx.pane then
			return true
		end
	end
	return false
end

-- One poll at a time per block; the next starts 2 s after this one's answer, until the block closes.
local function poll(state: any, cx: BlockCx)
	local argv = { "/usr/bin/env", "bun", "../bin/build-loop", "tower" }
	local seen = {}
	for _, p in tern.pane.list() do
		if p.cwd and p.cwd ~= "" and not seen[p.cwd] then
			seen[p.cwd] = true
			table.insert(argv, p.cwd)
		end
	end
	-- cwd is the plugin dir as the OS resolves it, so ../bin finds this checkout through a linked dir
	tern.process.run(argv, { cwd = tern.plugin.dir, env = { PATH = PATH }, timeout_ms = 10000 }, function(r)
		local ok, data = pcall(tern.json.decode, r.stdout)
		if r.status == 0 and ok then
			state.data, state.error = data, nil
		else
			state.error = if r.stderr ~= "" then r.stderr else `build-loop tower exited {r.status}`
		end
		if open(cx) then
			cx:render()
			tern.timer(POLL_MS, function()
				poll(state, cx)
			end)
		end
	end)
end

tern.block.define("loops", {
	font = "sans",
	init = function(cx, _args, _saved)
		local state = {}
		poll(state, cx)
		return state
	end,
	title = function(state: any)
		return if state.data then state.data.title else "Build loops"
	end,
	view = function(state: any, _cx)
		local cards = {}
		if state.error then
			table.insert(cards, tern.ui.card({ tern.ui.span("Can't read the build loops", "error") }, {
				tern.ui.text(tern.ui.span(state.error, "muted")),
			}))
		end
		for _, s in (if state.data then state.data.sections else {}) do
			local body = {}
			if s.error ~= "" then
				table.insert(body, tern.ui.text(tern.ui.span(s.error, "error")))
			end
			if #s.rows > 0 then
				table.insert(body, tern.ui.table(COLS, s.rows))
			end
			table.insert(cards, tern.ui.card(tern.ui.span(s.name, "strong"), body, { meta = s.meta, key = s.dir }))
		end
		if #cards == 0 then
			table.insert(cards, tern.ui.card({ tern.ui.span("No build loop is running") }, {
				tern.ui.text({
					tern.ui.span("Start one with "),
					tern.ui.span("build-loop", "code"),
					tern.ui.span(" in a Tern pane in the project's main checkout."),
				}),
			}))
		end
		return { main = tern.ui.col(cards) }
	end,
})
