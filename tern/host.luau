--!strict
-- Host half (runs in the daemon): the `build-loop.loops` block. Every 2 s it hands the working directory
-- of every pane on this host to `build-loop tower` (src/tower.js, beside this plugin) and draws what that
-- returns: the title, a card per repo with a table of its sessions, idle slots, waits and blocked runs,
-- then a table of the issues waiting on you, and a dock of the latest finished sessions. What to show, in
-- what order, what each row's actions act on and what deserves a toast are decided there, where `bun test`
-- covers it.
--
-- Row actions: a click selects a row, ↑/↓ move the selection. ↵ or a double-click on a running session
-- shows its Tern tab: focusing is window-only, so the block opens build-loop://focus/<pane>, which
-- window.luau claims. `e` opens the issue's .evidence/<id>/ in the repo's main checkout, `o` copies
-- `omp --resume <session id>`.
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
local DOCK_COLS = {
	{ id = "ended", head = "Ended", mono = true, priority = 3 },
	{ id = "project", head = "Project", grow = 1, priority = 3 },
	{ id = "issue", head = "Issue", mono = true, priority = 4 },
	{ id = "role", head = "Role" },
	{ id = "outcome", head = "Outcome", priority = 4 },
	{ id = "acceptance", head = "Criteria", align = "end", mono = true, priority = 1 },
	{ id = "commit", head = "Commit", mono = true, priority = 1 },
	{ id = "cost", head = "Cost", align = "end", mono = true, priority = 2 },
} :: { any }
-- Keys of the notices already toasted, shared by every open block so each toasts once.
local TOASTED = "toasted"

local function open(cx: BlockCx): boolean
	for _, p in tern.pane.list() do
		if p.pane == cx.pane then
			return true
		end
	end
	return false
end

-- A notice toasts when it's new since this block's last poll, its repo was shown then too, and no other
-- block toasted it. So the first poll after the block opens, or after a repo comes into view, only learns
-- what's already there, and reopening repeats nothing. A toast replaces the one before, so notices new
-- in the same poll share one.
local function notify(state: any, cx: BlockCx, data: any)
	local toasted = tern.kv.get(TOASTED) or {}
	local now, keep, fresh, dropped = {}, {}, {}, false
	for _, s in data.sections do
		now[s.dir] = true
	end
	for _, n in data.notices do
		now[n.key] = true
		if state.seen and state.seen[n.dir] and not state.seen[n.key] and not toasted[n.key] then
			table.insert(fresh, n)
			toasted[n.key] = true
		end
		keep[n.key] = toasted[n.key]
	end
	for k in toasted do
		dropped = dropped or not keep[k]
	end
	state.seen = now
	if #fresh == 1 then
		cx:toast(fresh[1].level, fresh[1].text, if fresh[1].sub ~= "" then fresh[1].sub else nil)
	elseif #fresh > 1 then
		local texts = {}
		for _, n in fresh do
			table.insert(texts, n.text)
		end
		cx:toast(fresh[1].level, table.concat(texts, " · "))
	end
	if #fresh > 0 or dropped then
		tern.kv.set(TOASTED, keep)
	end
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
			if state.error == nil then
				notify(state, cx, data)
			end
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

-- Row ids in the order they're drawn: the sections' rows, then the dock's.
local function order(state: any): { string }
	local ids = {}
	if state.data then
		for _, s in state.data.sections do
			for _, r in s.rows do
				table.insert(ids, r.id)
			end
		end
		for _, r in state.data.dock do
			table.insert(ids, r.id)
		end
	end
	return ids
end

local function target(state: any): any
	return state.sel and state.data and state.data.targets[state.sel]
end

local function reveal(state: any, cx: BlockCx): boolean
	local t = target(state)
	if not (t and t.pane) then
		return false
	end
	cx:open(`build-loop://focus/{t.pane}`)
	return true
end

local function evidence(state: any, cx: BlockCx): boolean
	local t = target(state)
	if not t then
		return false
	end
	if t.hasEvidence then
		cx:open(t.evidence)
	else
		cx:toast("info", `{t.id} has no evidence folder`, t.evidence)
	end
	return true
end

local function resume(state: any, cx: BlockCx): boolean
	local t = target(state)
	if not t then
		return false
	end
	if t.session then
		cx:copy(`omp --resume {t.session}`)
		cx:toast("success", `Copied omp --resume {t.session}`)
	else
		cx:toast("info", `{t.id}'s omp session isn't known`)
	end
	return true
end

local function hint(): any
	local k = function(key: string, what: string)
		return { tern.ui.span(key, "key"), tern.ui.span(` {what}   `, "muted") }
	end
	local spans = {}
	for _, part in { k("↵", "show its tab"), k("e", "evidence"), k("o", "copy omp --resume") } do
		for _, s in part do
			table.insert(spans, s)
		end
	end
	return tern.ui.text(spans)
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
	view = function(state: any, _cx)
		local cards = {}
		local opts = { selectable = true, selected = state.sel }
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
				table.insert(body, tern.ui.table(COLS, s.rows, opts))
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
		local dock = state.data and state.data.dock or {}
		if #dock > 0 then
			table.insert(cards, tern.ui.card(tern.ui.span("Recent sessions", "strong"), {
				tern.ui.table(DOCK_COLS, dock, opts),
			}, { key = "dock" }))
		end
		if #order(state) > 0 then
			table.insert(cards, hint())
		end
		return { main = tern.ui.col(cards) }
	end,
	event = function(state: any, ev: UiEvent, cx: BlockCx)
		if (ev.ev == "select" or ev.ev == "activate") and type(ev.item) == "string" then
			state.sel = ev.item
			if ev.ev == "activate" then
				reveal(state, cx)
			end
			cx:render()
		elseif ev.ev == "action" and ev.act == "send" and type(ev.value) == "string" then
			send(state, cx, ev.value)
		end
	end,
	key = function(state: any, key: Key, cx: BlockCx): boolean?
		-- While an issue waiting on you is selected (its row id holds "#"), typing edits its draft; keys
		-- the draft doesn't take (↑/↓) fall through to the row actions.
		local sel = state.sel
		if sel and string.find(sel, "#", 1, true) then
			if key.name == "escape" then
				state.sel = nil
				return true
			end
			if key.name == "enter" and (key.meta or key.ctrl) then
				send(state, cx, sel)
				return true
			end
			if not state.sending[sel] and not ((key.meta or key.ctrl) and key.name ~= "paste") then
				local d = state.drafts[sel] or ""
				local took = true
				if key.name == "enter" then
					d ..= "\n"
				elseif key.name == "backspace" then
					d = if d == "" then d else string.sub(d, 1, (utf8.offset(d, -1) :: number) - 1)
				elseif key.text then
					d ..= key.text
				else
					took = false
				end
				if took then
					state.drafts[sel] = d
					return true
				end
			end
			if key.name ~= "up" and key.name ~= "down" then
				return false
			end
		end
		if key.name == "up" or key.name == "down" then
			local ids = order(state)
			if #ids == 0 then
				return false
			end
			local at = table.find(ids, state.sel or "")
			at = if at == nil then (if key.name == "down" then 1 else #ids) else math.clamp(at + (if key.name == "down" then 1 else -1), 1, #ids)
			state.sel = ids[at]
			return true
		elseif key.name == "enter" then
			return reveal(state, cx)
		elseif key.text == "e" then
			return evidence(state, cx)
		elseif key.text == "o" then
			return resume(state, cx)
		end
		return false
	end,
})
