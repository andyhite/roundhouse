--!strict
-- Host half (runs in the daemon): the `build-loop.loops` block. Every 2 s it hands the working directory
-- of every pane on this host to `build-loop tower` (src/tower.js, beside this plugin) and draws what that
-- returns: the title, and a card per repo with a table of its sessions, idle slots, waits and blocked
-- runs, then a table of the issues waiting on you. What to show, and in what order, is decided there,
-- where `bun test` covers it.
--
-- Selecting an issue waiting on you opens a reply field under its table. Keys typed while one is selected
-- edit its draft; Send (or ⌘↵) runs `build-loop reply <id> -m <draft>` in the repo, which posts it as
-- yours and puts the issue back in the queue. A failed reply keeps the draft and shows the error; sending
-- again never posts twice (reply's own rule). A sent issue stays hidden until a poll started after it.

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
local WAIT_COLS = {
	{ id = "issue", head = "Issue", mono = true, priority = 4 },
	{ id = "title", head = "Title", grow = 1, priority = 2 },
	{ id = "question", head = "Question", grow = 2, priority = 3 },
	{ id = "asked", head = "Asked", align = "end", priority = 1 },
} :: { any }

local function trim(s: string): string
	return string.match(s, "^%s*(.-)%s*$") or ""
end

-- The editor's cursor is in UTF-16 units; drafts are edited at their end only.
-- ponytail: caret fixed at the end; track a cursor if editing mid-draft is wanted.
local function u16(s: string): number
	local n = 0
	for _, c in utf8.codes(s) do
		n += if c > 0xFFFF then 2 else 1
	end
	return n
end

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
	state.gen += 1
	local gen = state.gen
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
			-- this poll started after those replies went out: it says whether they're still waiting
			for key, at in state.hidden do
				if at < gen then
					state.hidden[key] = nil
				end
			end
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

-- key: "<repo dir>#<issue id>", the waiting row's id.
local function send(state: any, cx: BlockCx, key: string)
	local dir, id = string.match(key, "^(.*)#([^#]+)$")
	local text = state.drafts[key] or ""
	if not dir or not id or not state.data or trim(text) == "" or state.sending[key] then
		return
	end
	state.sending[key], state.failed[key] = true, nil
	local argv = { "/usr/bin/env", "bun", state.data.bin, "reply", id, "-m", text }
	tern.process.run(argv, { cwd = dir, env = { PATH = PATH }, timeout_ms = 30000 }, function(r)
		state.sending[key] = nil
		if r.status == 0 then
			state.drafts[key], state.hidden[key] = nil, state.gen
			if state.sel == key then
				state.sel = nil
			end
		else
			state.failed[key] = trim(if r.stderr ~= "" then r.stderr else `build-loop reply exited {r.status}`)
		end
		if open(cx) then
			cx:render()
		end
	end)
end

local function replyField(state: any, w: any): { any }
	local key = w.row.id
	local draft = state.drafts[key] or ""
	local nodes = {
		tern.ui.text({ tern.ui.span(w.id, "code"), tern.ui.span(if w.from ~= "" then "  " .. w.from else "", "muted") }),
		if w.question then tern.ui.md(w.question) else tern.ui.text(tern.ui.span("No question asked", "muted")),
		tern.ui.node("editor", { key = "reply", text = draft, cursor = u16(draft), placeholder = `Reply to {w.id}`, maxLines = 8 }),
		tern.ui.row({
			tern.ui.button("Send", {
				key = "send",
				variant = "primary",
				keys = { "⌘", "↵" },
				busy = state.sending[key] == true,
				disabled = if trim(draft) == "" then "Type a reply first" else nil,
				actions = { click = "send=" .. key },
			}),
			tern.ui.text(tern.ui.span("Esc closes", "muted")),
		}),
	}
	if state.failed[key] then
		table.insert(nodes, tern.ui.text(tern.ui.span(state.failed[key], "error")))
	end
	return nodes
end

tern.block.define("loops", {
	font = "sans",
	features = { "edit" },
	init = function(cx, _args, _saved)
		local state = { gen = 0, hidden = {}, drafts = {}, sending = {}, failed = {} }
		poll(state, cx)
		return state
	end,
	title = function(state: any)
		return if state.data then state.data.title else "Build loops"
	end,
	event = function(state: any, ev: UiEvent, cx: BlockCx)
		if ev.ev == "select" and type(ev.item) == "string" and string.find(ev.item, "#", 1, true) then
			state.sel = ev.item
		elseif ev.ev == "action" and ev.act == "send" and type(ev.value) == "string" then
			send(state, cx, ev.value)
		end
	end,
	-- While an issue is selected, typing edits its draft.
	key = function(state: any, k: Key, cx: BlockCx): boolean?
		local key = state.sel
		if not key then
			return false
		end
		if k.name == "escape" then
			state.sel = nil
			return true
		end
		if k.name == "enter" and (k.meta or k.ctrl) then
			send(state, cx, key)
			return true
		end
		if state.sending[key] or ((k.meta or k.ctrl) and k.name ~= "paste") then
			return false
		end
		local d = state.drafts[key] or ""
		if k.name == "enter" then
			d ..= "\n"
		elseif k.name == "backspace" then
			d = if d == "" then d else string.sub(d, 1, (utf8.offset(d, -1) :: number) - 1)
		elseif k.text then
			d ..= k.text
		else
			return false
		end
		state.drafts[key] = d
		return true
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
			local rows, chosen = {}, nil
			for _, w in s.waiting do
				if not state.hidden[w.row.id] then
					table.insert(rows, w.row)
					chosen = if w.row.id == state.sel then w else chosen
				end
			end
			if #rows > 0 then
				table.insert(body, tern.ui.rule("Waiting on you"))
				table.insert(body, tern.ui.table(WAIT_COLS, rows, { selectable = true, selected = state.sel }))
			end
			if chosen then
				table.insert(body, tern.ui.col(replyField(state, chosen)))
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
