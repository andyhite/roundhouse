--!strict
-- The settings page: a Tern `prefs` node of `roundhouse config view`, and its edits.
local H = require("./base")
local trim = H.trim
local Names = H.Names
local failureText = H.failureText
local roundhouse = H.roundhouse
local u16 = H.u16
local Caret = H.Caret
local blocks = H.blocks
local listed = H.listed
local press = H.press

-- ── the settings page ──────────────────────────────────────────────────────────────────────────
-- Settings (the rail's entry, the dropdown's, window.luau's Roundhouse: Settings) draws a Tern `prefs` page in the
-- block's layer, where Tern draws it as a modal window over the block (as its own Settings): the rail, the page and
-- the bar stay drawn, dimmed, behind it and keep following the polls. (Inside an `overlay` node the installed Tern
-- draws prefs as an empty 32 px strip, so it goes in the layer itself.)
-- Its pages: Global (the user config), then a page per listed project. What it shows is settingsView's
-- (src/settings.js), from `roundhouse config view <dirs>`, read again after every write. A row's id is
-- `<key>@<page>` (a page is "global" or a project's dir). Every write runs the `roundhouse config` argv the row
-- carries (settingsView's `set`, `unset`, `run` or `swaps[value]`, its parts filled in by Settings.argv), in that
-- project's repo (Global's in HOME): a change its `set` with the text, Reset and a choice's Not set its `unset`; a
-- refusal shows as the row's warning and the row keeps the file's value. A page with no route shows the route's three
-- leaves as `draft` rows, whose text stays in st.drafts until Turn on routing runs its `run` (disabled, naming what's
-- empty, until all three hold something); Turn off routing runs its `run`.
-- A project's Name row (`name@<dir>`) is no config key: its change renames the project in kv (Names.rename; Reset or
-- an empty one goes back to the folder's name), and the read after it hands `config view` the names (--names).
-- A project's Tasks (settingsView's task rows): Add task, once the New task draft holds a name, runs its `run` and then
-- edits the new task's `then`; a choice with `swaps` runs `swaps[value]` (one write; nothing for an option without
-- one), then edits `then[value]`; Run now runs `roundhouse task run <name>` in the project (as Sync now runs sync: one
-- at a time per row, reading Running… and disabled until it answers, the rows read again then, a failure toasted);
-- Remove shows its `confirm` row until a second press runs its `run` (Esc, or another page, keeps the task).
-- A text row edits in the key handler (editing.draft at editing.cursor; ↵ commits, Esc
-- cancels); with no row editing, typing goes to the search, which keeps the rows whose label or hint holds it, across
-- pages. Close and a press on the backdrop (both its plain `close`; an edit or open menu closes first) and Esc with no
-- edit or search close it, leaving the page behind as it was. While it is open it is the layer's only node (the
-- session sheet, Add project and a confirm stay in state for after) and every event not its own is dropped, so
-- nothing behind reacts.
local SETTINGS = "layer.prefs"
local HOME = tern.getenv("HOME") or "/"

-- `roundhouse config view` of the user config and dirs' projects (the block's names as --names), in HOME: done(its
-- answer) or done(nil, why it failed).
local function configView(dirs: { string }, done: (any, string?) -> ())
	local args = { "config", "view" }
	local names = Names.arg()
	if names then
		table.insert(args, "--names")
		table.insert(args, names)
	end
	for _, dir in dirs do
		table.insert(args, dir)
	end
	roundhouse(args, HOME, 30000, function(r)
		local ok, v = pcall(tern.json.decode, r.stdout or "")
		if r.status == 0 and ok and type(v) == "table" then
			done(v, nil)
		else
			done(nil, failureText(r, "roundhouse config view", 30000))
		end
	end)
end

local function readSettings(state: any, cx: BlockCx)
	configView(listed(), function(v, err)
		local st = state.settings
		if not (blocks[cx] and st) then
			return
		end
		if v then
			st.view, st.error = v, nil
		else
			st.error = err
		end
		cx:render()
	end)
end

local function openSettings(state: any, cx: BlockCx)
	if not state.settings then
		state.settings = { page = "global", query = "", warn = {}, drafts = {}, taskRuns = {} }
	end
	readSettings(state, cx)
	cx:render()
end

local Settings = {}

-- The row with id `id` as settingsView drew it, else st.made (the `then` row a write made, which the next read draws)
-- when it is that one, else nil.
function Settings.row(st: any, id: string): any
	for _, s in (if st.view then st.view.sections else {}) do
		for _, r in s.rows do
			if r.id == id then
				return r
			end
		end
	end
	return if st.made and st.made.id == id then st.made else nil
end

-- The argv a row's write runs, from settingsView's (src/settings.js says its parts): value fills a { value } part, as
-- typed (with no value the part stays, for a later fill: a `then` row's set); a { draft } part is that draft's text,
-- trimmed (JSON-encoded with json).
function Settings.argv(st: any, argv: { any }, value: string?): { any }
	local function part(p: any): any
		if type(p) == "string" then
			return p
		elseif p.value then
			return value or p
		end
		local t = trim(st.drafts[p.draft] or "")
		return if p.json then tern.json.encode(t) else t
	end
	local out = {}
	for _, a in argv do
		if type(a) == "table" and a[1] ~= nil then
			local s = ""
			for _, p in a do
				s ..= part(p)
			end
			table.insert(out, s)
		else
			table.insert(out, part(a))
		end
	end
	return out
end

-- Runs row id's write, argv on its row (Settings.argv's), in its page's repo (Global's in HOME); then the rows read
-- again, a refusal on the row; done runs after a success.
function Settings.run(state: any, cx: BlockCx, id: string, argv: { string }, done: (() -> ())?)
	local page = string.match(id, "@(.+)$") :: string
	roundhouse(argv, if page == "global" then HOME else page, 30000, function(res)
		local st = state.settings
		if not (blocks[cx] and st) then
			return
		end
		st.warn[id] = if res.status == 0 then nil else failureText(res, "roundhouse config", 30000)
		if res.status == 0 and done then
			done()
		end
		readSettings(state, cx)
		cx:render()
	end)
end

-- Row id's change: value as its text (its `set`), or nil for Reset (its `unset`); a draft row keeps it instead, and the
-- Name row renames the project.
function Settings.set(state: any, cx: BlockCx, id: string, value: string?)
	local st = state.settings
	local key, page = string.match(id, "^([^@]+)@(.+)$")
	local r = Settings.row(st, id)
	if key == "name" and page then
		Names.rename(cx, page, if value then trim(value) else "")
		readSettings(state, cx)
	elseif r and r.draft then
		st.drafts[id] = if value and trim(value) ~= "" then value else nil
	elseif r then
		Settings.run(state, cx, id, Settings.argv(st, if value == nil then r.unset else r.set, value))
	end
end

-- The prefs node: the page's sections, or with a search every page's rows whose label or hint holds it.
local function settingsNode(state: any): any
	local st = state.settings
	local v = st.view or { pages = { { id = "global", label = "Global", icon = "globe" } }, leads = {}, sections = {} }
	local q = string.lower(trim(st.query))
	local sections = {}
	for _, s in v.sections do
		local rows = {}
		for _, r in s.rows do
			if (q == "" and s.page == st.page) or (q ~= "" and string.find(string.lower(`{r.label} {r.hint or ""}`), q, 1, true)) then
				local row = table.clone(r)
				row.warning = st.warn[r.id]
				if st.confirm == r.id and r.confirm then
					row.label, row.hint = r.confirm.label, r.confirm.hint
					row.control = table.clone(r.control)
					row.control.label = r.confirm.button
				elseif st.taskRuns[r.id] then
					row.control = table.clone(r.control)
					row.control.label = "Running…"
					row.disabled = "Running…"
				end
				if r.draft then
					row.control = table.clone(r.control)
					row.control.value = st.drafts[r.id] or ""
				elseif r.needs then
					-- Turn on routing: disabled, naming its empty drafts
					local missing = {}
					for _, need in r.needs do
						if not st.drafts[need] then
							local n = Settings.row(st, need)
							table.insert(missing, if n then n.label else need)
						end
					end
					row.disabled = if #missing > 0 then `Fill in {table.concat(missing, ", ")} first.` else nil
				end
				table.insert(rows, row)
			end
		end
		if #rows > 0 then
			table.insert(sections, { id = s.id, title = s.title, page = s.page, rows = rows })
		end
	end
	local lead = if st.error then st.error elseif st.view then v.leads[st.page] else "Reading the settings…"
	return tern.ui.node("prefs", { key = "prefs", title = "Roundhouse", pages = v.pages, page = st.page, lead = lead, sections = sections,
		query = st.query, cursor = if st.editing then nil else u16(st.query), editing = st.editing })
end

local function settingsEvent(state: any, ev: UiEvent, cx: BlockCx)
	local st = state.settings
	if ev.id ~= SETTINGS then
		return -- the page behind: it takes nothing while the settings show
	end
	if ev.ev == "action" and ev.act == "close" and ev.value == nil then
		-- Close, or a press on the backdrop (Tern sends the same): an edit or an open menu closes first
		if st.editing then
			st.editing = nil
		else
			state.settings = nil
		end
	elseif ev.ev == "action" and ev.act == "close" then
		st.editing = nil -- an open menu's button again, or a click outside it
	elseif ev.ev == "action" and ev.act == "page" and type(ev.value) == "string" then
		st.page, st.query, st.editing, st.confirm = ev.value, "", nil, nil
	elseif ev.ev == "action" and ev.act == "restart" and type(ev.value) == "string" then
		press(state, cx, string.match(ev.value, "@(.+)$") or "", "restart")
	elseif ev.ev == "action" and ev.act == "restart-all" then
		H.allAction(state, cx, "restart")
	elseif ev.ev == "action" and (ev.act == "route-on" or ev.act == "route-off") and type(ev.value) == "string" then
		local r = Settings.row(st, ev.value)
		if r and ev.act == "route-off" then
			Settings.run(state, cx, ev.value, Settings.argv(st, r.run))
		elseif r and r.needs then
			-- Turn on routing, once every draft it needs holds something (Tern sends nothing for it while disabled)
			for _, need in r.needs do
				if not st.drafts[need] then
					return
				end
			end
			Settings.run(state, cx, ev.value, Settings.argv(st, r.run), function()
				for _, need in r.needs do
					st.drafts[need] = nil
				end
			end)
		end
	elseif ev.ev == "action" and ev.act == "task-add" and type(ev.value) == "string" then
		-- Add task, once its name draft holds something: the task its row writes, then its command edits
		local r = Settings.row(st, ev.value)
		if r and r.needs and st.drafts[r.needs[1]] then
			local made = { id = Settings.argv(st, { r["then"].id })[1], set = Settings.argv(st, r["then"].set) }
			Settings.run(state, cx, ev.value, Settings.argv(st, r.run), function()
				st.drafts[r.needs[1]] = nil
				st.made, st.editing = made, { row = made.id, draft = "", cursor = 0 }
			end)
		end
	elseif ev.ev == "action" and ev.act == "task-remove" and type(ev.value) == "string" then
		local r = Settings.row(st, ev.value)
		if r and st.confirm ~= ev.value then
			st.confirm = ev.value
		elseif r then
			st.confirm = nil
			Settings.run(state, cx, ev.value, Settings.argv(st, r.run))
		end
	elseif ev.ev == "action" and ev.act == "task-run" and type(ev.value) == "string" then
		local r, page, id = Settings.row(st, ev.value), string.match(ev.value, "@(.+)$"), ev.value
		if r and page and not r.disabled and not st.taskRuns[id] then
			local function settle()
				st.taskRuns[id] = nil
				if blocks[cx] and state.settings == st then
					readSettings(state, cx)
					cx:render()
				end
			end
			st.taskRuns[id] = true
			local ok, err = pcall(roundhouse, { "task", "run", r.task }, page, r.wait, function(res: any)
				if res.status ~= 0 and blocks[cx] then
					cx:toast("error", `Task {r.task} failed`, failureText(res, "roundhouse task run", r.wait))
				end
				settle()
			end)
			if not ok then
				cx:toast("error", `Task {r.task} failed`, tostring(err))
				settle()
			end
		end
	elseif ev.ev == "activate" and type(ev.item) == "string" then
		-- a text field: its draft, the caret at its end; a popup choice: its menu
		local r = Settings.row(st, ev.item)
		if r and r.control.k == "text" then
			local v = if r.draft then st.drafts[ev.item] or "" else r.control.value
			st.editing = { row = ev.item, draft = v, cursor = u16(v) }
		elseif r then
			st.editing = { row = ev.item }
		end
	elseif ev.ev == "change" and type(ev.item) == "string" then
		st.editing = nil
		local r = Settings.row(st, ev.item)
		if r and r.swaps then
			-- a task's Trigger or Action: the whole task in one write, then the row it names edits
			local argv = r.swaps[tostring(ev.value)]
			local after = r["then"] and r["then"][tostring(ev.value)]
			if argv then
				Settings.run(state, cx, ev.item, Settings.argv(st, argv), function()
					if after then
						st.made, st.editing = after, { row = after.id, draft = "", cursor = 0 }
					end
				end)
			end
		else
			-- Reset sends null; a choice's Not set "", which unsets too (the loop reads its default)
			Settings.set(state, cx, ev.item, if ev.value == nil or ev.value == "" then nil else tostring(ev.value))
		end
	else
		return
	end
	cx:render()
end

-- Keys while the settings page shows: a text row's draft while one edits (Caret.key, one line: a pasted newline is
-- dropped), else the search; Esc cancels the edit, then clears the search, then closes the page.
local function settingsKey(state: any, key: Key, cx: BlockCx): boolean
	local st = state.settings
	local e = st.editing
	if key.name == "escape" then
		if e then
			st.editing = nil
		elseif st.confirm then
			st.confirm = nil
		elseif st.query ~= "" then
			st.query = ""
		else
			state.settings = nil
		end
		return true
	end
	if e and e.draft == nil then
		return false -- an open menu: its clicks choose
	end
	if e and key.name == "enter" then
		st.editing = nil
		-- an unset field left empty stays unset (its placeholder is what applies), rather than writing a blank
		local r = Settings.row(st, e.row)
		if r and (r.draft or not (e.draft == "" and not r.changed)) then
			Settings.set(state, cx, e.row, e.draft)
		end
		return true
	elseif not e and (key.name == "left" or key.name == "right" or key.name == "home" or key.name == "end") then
		return false -- the search's caret stays at its end
	end
	local texts = { d = if e then e.draft else st.query }
	local carets = { d = if e then e.cursor else nil }
	if not Caret.key(texts, carets, "d", key) then
		return false
	end
	if e then
		e.draft, e.cursor = texts.d, carets.d
	else
		st.query = texts.d
	end
	return true
end

H.configView = configView
H.Settings = Settings
H.HOME = HOME
H.openSettings = openSettings
H.settingsNode = settingsNode
H.settingsEvent = settingsEvent
H.settingsKey = settingsKey
