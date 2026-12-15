--!strict
-- Projects and overlays: `roundhouse project`, adding, naming, setting up and removing a project through the Add project
-- and Set up overlay (its fields, keys and node), and the page head every page and pane shares.
local H = require("./base")
local PROJECTS = H.PROJECTS
local trim = H.trim
local Names = H.Names
local failureText = H.failureText
local errorLine = H.errorLine
local roundhouse = H.roundhouse
local u16 = H.u16
local Caret = H.Caret
local blocks = H.blocks
local kept = H.kept
local lives = H.lives
local keyed = H.keyed
local listed = H.listed
local exits = H.exits
local books = H.books
local setEntry = H.setEntry

-- Runs `roundhouse project <args>` and calls done with its JSON answer, or nil and why it failed.
local function project(args: { string }, timeout: number, done: (any, string?) -> ())
	roundhouse({ "project", table.unpack(args) }, tern.plugin.dir, timeout, function(r)
		local ok, data = pcall(tern.json.decode, r.stdout)
		if not ok or type(data) ~= "table" then
			return done(nil, failureText(r, `roundhouse project {args[1]}`, timeout))
		end
		done(data, if r.status ~= 0 then data.error or `roundhouse project exited {r.status}` else nil)
	end)
end

-- The overlay's text fields: its one (Set up's check), and Set up's kata project under it; the caret shows in the one
-- that is the surface's focus.
local FIELD = "layer.ask.field"
local PROJECT_FIELD = "layer.ask.project"
Names.FIELD = "layer.ask.label"
local function openDialog(state: any, cx: BlockCx, d: any, focus: string?)
	d.carets = {} -- the field's caret, UTF-16 like the drafts' (none: at its end)
	state.dialog = d
	cx:render()
	cx:frame({ { "focus", focus or FIELD } })
end

-- Set up's overlay for section s: its check filled in with towerView's suggestion, its Project with the kata project
-- init would bind (read-only when .kata.toml binds one already).
local function openSetup(state: any, cx: BlockCx, s: any)
	local su = s.setup
	openDialog(state, cx, {
		kind = "setup",
		dir = s.dir,
		name = s.name,
		text = if type(su.check) == "string" then su.check else "",
		project = if type(su.project) == "string" then su.project else "",
		bound = su.bound == true,
		focus = "text",
	})
end

-- The Add project picker's choices: `roundhouse project candidates`, the listed repos and the loops found running left
-- out; done(items, why kata's projects couldn't be listed, if so).
local function candidates(state: any, done: (items: { any }, err: string?) -> ())
	local args = { "candidates" }
	for _, path in listed() do
		table.insert(args, "--listed")
		table.insert(args, path)
	end
	for _, s in (if state.data then state.data.sections else {}) do
		if not s.listed then
			table.insert(args, s.dir)
		end
	end
	project(args, 20000, function(data, err)
		local e = err or (data and data.error)
		done(if data and type(data.items) == "table" then data.items else {}, if type(e) == "string" and e ~= "" then e else nil)
	end)
end

local function addProject(state: any, cx: BlockCx)
	if state.adding then
		return
	end
	state.adding = true
	cx:render()
	candidates(state, function(items, e)
		state.adding = false
		if blocks[cx] then
			openDialog(state, cx, { kind = "add", items = items, error = e, query = "", label = "", sel = 1 })
		end
	end)
end

-- path: picked or typed; its repo's main checkout is what's listed, `project add` binding it to kata first if it isn't.
-- label: its display name, "" for the folder's. done(nil, `project add`'s answer, with already = true when it was
-- listed before) once it's in the list, else done(why).
local function listPath(path: string, label: string, done: (string?, any) -> ())
	project({ "add", path }, 60000, function(data, err)
		if err or not data then
			done(err or "roundhouse project add failed", nil)
			return
		end
		-- a torn kv.json raises on get (and on set): the list it can't read is never written over
		local read, held = pcall(tern.kv.get, PROJECTS)
		local list = if read and type(held) == "table" then held else {}
		for _, p in list do
			if type(p) == "table" and p.path == data.path then
				data.already = true
				done(nil, data)
				return
			end
		end
		table.insert(list, { path = data.path, name = if label ~= "" then label else nil })
		local wrote, why = false, held
		if read then
			wrote, why = pcall(tern.kv.set, PROJECTS, list)
		end
		if not wrote then
			done(errorLine(why), nil)
			return
		end
		H.pollNow()
		done(nil, data)
	end)
end

local function add(_state: any, cx: BlockCx, path: string, label: string)
	listPath(path, label, function(err, data)
		if err then
			cx:toast("error", "Can't add that project", err)
			return
		end
		local shown = if label ~= "" then label else data.name
		if data.already then
			cx:toast("info", `{data.name} is listed already`)
		elseif type(data.warning) == "string" then
			cx:toast("info", `Added {shown}; kata isn't set up`, data.warning)
		else
			cx:toast("success", `Added {shown}`, if type(data.kata) == "string" then `{data.path} · {data.kata}` else data.path)
		end
	end)
end

-- Rename (the settings page's Name row): the project's kv entry takes the name (a blank one clears it: the folder's
-- name again). The kata project and the checkout keep their names; a loop started without a session after this runs in a Tern session of this name.
function Names.rename(cx: BlockCx, dir: string, label: string)
	local ok, why = pcall(setEntry, dir, { name = if label == "" then false else label })
	if not ok then
		cx:toast("error", "Can't rename that project", errorLine(why))
		return
	end
	H.pollNow()
end

local OTHER = { name = "Other folder…", detail = "Type the path of a checkout", group = "Other", other = true }
-- The candidates whose name or detail holds the filter (any case), then Other folder…, always.
-- ponytail: substring filter in Luau, no process per keystroke; fuzzy matching if names get long.
local function choices(d: any): { any }
	local q, out = string.lower(trim(d.query)), {}
	for _, it in d.items do
		if q == "" or string.find(string.lower(`{it.name} {it.detail or ""}`), q, 1, true) then
			table.insert(out, it)
		end
	end
	table.insert(out, OTHER)
	return out
end

-- The add overlay's row i: Other folder… swaps the filter for a path field; any other adds its checkout.
local function choose(state: any, cx: BlockCx, i: number)
	local d = state.dialog
	local it = d and d.kind == "add" and not d.path and choices(d)[i]
	if not it then
		return
	elseif it.other then
		d.path, d.focus = "", nil
		cx:frame({ { "focus", FIELD } })
	else
		state.dialog = nil
		add(state, cx, it.path, trim(d.label))
	end
end

-- Remove: the project's kv entry goes, and with it what this VM keeps for it: the supervisor's (a project listed
-- again starts afresh, no restart of the old one due) and every open block's (its Start panel, Stop's modal, a
-- running loop's preview and Slots field; the others redraw on the poll that follows). A loop this VM started runs
-- on (procs), untouched. Returns why it couldn't, toasted unless quiet (the dashboard preview shows it in place).
local function remove(cx: BlockCx, dir: string, quiet: boolean?): string?
	-- as add: a torn kv.json raises, and the list it can't read is never written over
	local read, held = pcall(tern.kv.get, PROJECTS)
	local keep = {}
	for _, p in (if read and type(held) == "table" then held else {}) do
		if not (type(p) == "table" and p.path == dir) then
			table.insert(keep, p)
		end
	end
	local wrote, why = false, held
	if read then
		wrote, why = pcall(tern.kv.set, PROJECTS, keep)
	end
	if not wrote then
		if not quiet then
			cx:toast("error", "Can't remove that project", errorLine(why))
		end
		return errorLine(why)
	end
	exits[dir], books[dir], kept[dir], lives[dir] = nil, nil, nil, nil
	for _, st in blocks do
		st.setups[dir], st.starts[dir], st.liveSlots[dir], st.ctlFailed[dir] = nil, nil, nil, nil
		if st.all then
			st.all.failed[dir] = nil
		end
		if st.startDir == dir then
			st.startDir = nil
		end
		if st.confirm and st.confirm.dir == dir then
			st.confirm = nil
		end
	end
	cx:render()
	-- its snapshot entry goes too (tower.json keeps repos a poll didn't read), or an outage would draw it again; the poll follows
	local asked = pcall(roundhouse, { "tower", "--forget", dir }, tern.plugin.dir, 10000, function(_)
		H.pollNow()
	end)
	if not asked then
		H.pollNow()
	end
	return nil
end

-- Sync now: `roundhouse sync` in dir (120 s: the source command may be a slow tracker query), one at a time per project
-- in a block (state.syncing); once it ends a poll brings the state it recorded. Its failure is kept (state.syncFailed,
-- what the dashboard preview shows) and, unless quiet, toasted.
local function sync(state: any, cx: BlockCx, dir: string, quiet: boolean?)
	if state.syncing[dir] then
		return
	end
	state.syncFailed[dir] = nil
	local function settle(why: string?)
		state.syncing[dir] = nil
		state.syncFailed[dir] = why
		if why and not quiet and blocks[cx] then
			cx:toast("error", "Sync failed", why)
		end
		H.pollNow()
		if blocks[cx] then
			cx:render()
		end
		H.shellBeat()
	end
	state.syncing[dir] = true
	local ok, err = pcall(roundhouse, { "sync" }, dir, 120000, function(r: any)
		settle(if r.status ~= 0 then failureText(r, "roundhouse sync", 120000) else nil)
	end)
	if not ok then
		settle(tostring(err))
	else
		cx:render()
	end
end

-- Runs roundhouse init for Set up's overlay d: its check, and its Project as --project (unless .kata.toml binds one).
-- init's refusal of the name (another checkout's kata project) opens the overlay again as it was, the refusal in it and
-- the Project field focused; any other outcome shows in the project's section. d.shell (the dashboard preview's Set up)
-- opens nothing: the refusal is the outcome, its field named.
local function setup(state: any, cx: BlockCx, d: any)
	local dir = d.dir
	if (state.setups[dir] and state.setups[dir].busy) or trim(d.text) == "" then
		return
	end
	state.setups[dir] = { busy = true }
	cx:render()
	local args = { "setup", dir, "--check", trim(d.text) }
	if not d.bound and trim(d.project) ~= "" then
		table.insert(args, "--project")
		table.insert(args, trim(d.project))
	end
	project(args, 90000, function(data, err)
		if data and data.field == "project" and not d.shell and blocks[cx] and not state.dialog then
			state.setups[dir] = nil
			d.error, d.focus = err, "project"
			openDialog(state, cx, d, PROJECT_FIELD)
			return
		end
		state.setups[dir] = { wrote = if data and data.wrote then data.wrote else {}, notes = if data and type(data.notes) == "table" then data.notes else {}, warnings = if data and data.warnings then data.warnings else {}, next = if data and data.next then data.next else {}, error = err,
			field = if data and type(data.field) == "string" then data.field else nil }
		H.pollNow()
		H.shellBeat()
		if blocks[cx] then
			cx:render()
		end
	end)
end

-- What Set up shows in its section: init running, its error, or the files it wrote, the defaults it chose (project setup's
-- notes: budget, push), its warnings and what to do next.
local function setupNotes(run: any, dir: string): { any }
	if run.busy then
		return { tern.ui.text(tern.ui.span("Running roundhouse init…", "muted")) }
	end
	local nodes = {}
	if run.error then
		table.insert(nodes, tern.ui.text({ tern.ui.span("roundhouse init failed: ", "error"), tern.ui.span(run.error, "error") }))
	else
		local files = {}
		for _, f in run.wrote do
			table.insert(files, { label = tern.ui.span(f, "path"), icon = "file" })
		end
		table.insert(nodes, tern.ui.text(tern.ui.span(if #files > 0 then "roundhouse init wrote:" else "roundhouse init wrote no files to commit.")))
		if #files > 0 then
			table.insert(nodes, tern.ui.list(files))
			table.insert(nodes, tern.ui.text({
				tern.ui.span("Commit them on a branch and merge it to main "),
				tern.ui.span("(README › Set up a project)", "muted"),
				tern.ui.span(". The block commits nothing."),
			}))
		end
		for _, n in run.notes or {} do
			table.insert(nodes, tern.ui.text(tern.ui.span(n)))
		end
		for _, w in run.warnings do
			table.insert(nodes, tern.ui.text(tern.ui.span(w, "warning")))
		end
		if #run.next > 0 then
			table.insert(nodes, tern.ui.text(tern.ui.span("Next:", "muted")))
			for _, step in run.next do
				table.insert(nodes, tern.ui.text(tern.ui.span(step)))
			end
		end
	end
	table.insert(nodes, tern.ui.button("Dismiss", { key = "dismiss", size = "sm", variant = "quiet", actions = { click = "setup-done=" .. dir } }))
	return nodes
end

-- ↵ or the overlay's primary button: Set up runs init with the check, the path field adds that folder,
-- the filter takes its selected row.
local function submit(state: any, cx: BlockCx)
	local d = state.dialog
	if not d then
		return
	elseif d.kind == "setup" then
		if trim(d.text) ~= "" then
			state.dialog = nil
			setup(state, cx, d)
		end
	elseif d.path then
		if trim(d.path) ~= "" then
			state.dialog = nil
			add(state, cx, trim(d.path), trim(d.label))
		end
	else
		choose(state, cx, d.sel)
	end
end

-- The overlay's field: Set up's check or (focused, not bound) its Project, Add's name (focused), Other folder…'s
-- path, else the add list's filter.
local function dialogField(d: any): string
	if d.kind == "setup" then
		return if d.focus == "project" and not d.bound then "project" else "text"
	elseif d.focus == "label" then
		return "label"
	end
	return if d.path then "path" else "query"
end

-- A native edit of the overlay's field (every field is one line: Caret.edit). A change to the filter selects its
-- first row again, as one by a key does.
local function dialogEdit(d: any, from: number, to: number, text: string, caret: number?)
	local before = d.query
	Caret.edit(d, d.carets, dialogField(d), from, to, text, false, caret)
	if d.query ~= before then
		d.sel = 1
	end
end

-- Keys while an overlay is open: Esc closes it, ↵ submits, ↑/↓ move the add list's selection, Tab and ⇧Tab move between
-- Set up's check and its Project (unless bound), ←/→, Home and End move the field's caret, and typing, paste and ⌫ edit the
-- field at it.
local function dialogKey(state: any, key: Key, cx: BlockCx): boolean
	local d = state.dialog
	local f = dialogField(d)
	local before = d.query
	if key.name == "escape" then
		state.dialog = nil
	elseif key.name == "enter" then
		submit(state, cx)
	elseif key.name == "tab" then
		if d.kind == "setup" and not d.bound then
			d.focus = if f == "project" then "text" else "project"
			cx:frame({ { "focus", if d.focus == "project" then PROJECT_FIELD else FIELD } })
		elseif d.kind == "add" then
			d.focus = if f == "label" then nil else "label"
			cx:frame({ { "focus", if d.focus == "label" then Names.FIELD else FIELD } })
		else
			return false
		end
	elseif key.name == "up" or key.name == "down" then
		if f ~= "query" then
			return false
		end
		d.sel = math.clamp(d.sel + (if key.name == "down" then 1 else -1), 1, #choices(d))
	elseif Caret.key(d, d.carets, f, key) then
		if d.query ~= before then
			d.sel = 1
		end
	else
		return false
	end
	return true
end

-- The one header shape every page and detail pane has: an icon tile toned for what it heads (styles.css's rh-tile), a
-- title with what sits beside it (a state badge), one line under it (spans: what, where, when), and its actions at the
-- right, aligned with the title's top rather than centred on the taller block. key names the row; its children keep
-- the head's ids: `title` (tile and text) then `actions`.
local function pageHead(key: string, icon: string, tone: string?, title: string, beside: any?, sub: { any }, actions: { any }): any
	local line1 = { tern.ui.node("text", { key = "name", spans = { tern.ui.span(title, "title") }, shrink = 0 }) }
	if beside then
		table.insert(line1, beside)
	end
	-- the sub line is cut in the middle when the head is short of room (a long path): its tooltip holds all of it
	local whole = {}
	for _, s in sub do
		table.insert(whole, if type(s) == "table" then s.t else s)
	end
	local text = tern.ui.node("col", { key = "text", gap = "xs", shrink = 1, min = { w = "0ch" } }, {
		tern.ui.node("row", { key = "line1", gap = "sm", align = "center" }, line1),
		tern.ui.node("text", { key = "sub", spans = sub, truncate = "middle", title = table.concat(whole) }),
	})
	local tile = tern.ui.el("div", { key = "tile", class = "rh-tile", tone = tone or "accent" }, { tern.ui.node("icon", { key = "icon", name = icon }) })
	return tern.ui.node("row", { key = key, justify = "between", align = "start", gap = "md" }, {
		tern.ui.node("row", { key = "title", gap = "md", align = "center", shrink = 1 }, { tile, text }),
		tern.ui.node("row", { key = "actions", gap = "sm" }, actions),
	})
end

-- The overlay state.dialog asks with, in the block's layer.
local function dialogOverlay(d: any): any
	local body, head, icon, primary = {}, "Add project", "plus", nil
	-- f: which of d's texts the field shows (default the one the keys edit); only that one draws the caret
	local function field(placeholder: string, fieldIcon: string?, key: string?, f: string?, disabled: string?)
		f = f or dialogField(d)
		local cursor = if f == dialogField(d) then d.carets[f] or u16(d[f]) else nil
		table.insert(body, tern.ui.node("input", { key = key or "field", text = d[f], cursor = cursor, placeholder = placeholder, icon = fieldIcon, disabled = disabled }))
	end
	if d.kind == "setup" then
		head, icon = `Set up {d.name}`, "check"
		table.insert(body, keyed(tern.ui.text(tern.ui.span(`Check command for {d.name}: exits 0 when it builds and its tests pass.`, "muted")), "about"))
		field("Check command", nil, "field", "text")
		table.insert(body, keyed(tern.ui.text(tern.ui.span(if d.bound then "Project: the kata project .kata.toml binds." else "Project: the kata project whose issues this loop builds.", "muted")), "project-about"))
		field("Project", "repeat", "project", "project", if d.bound then "Bound by .kata.toml" else nil)
		table.insert(body, keyed(tern.ui.text(tern.ui.span("Also links slash commands into omp's prompts folder and adds the project to kata. Details: docs/files.md.", "muted")), "outside"))
		if d.error then
			table.insert(body, keyed(tern.ui.text(tern.ui.span(d.error, "error")), "error"))
		end
		primary = tern.ui.button("Set up", { key = "ok", variant = "primary", keys = { "↵" }, disabled = if trim(d.text) == "" then "Type a check command first" else nil, actions = { click = "ask-ok" } })
	elseif d.path then
		field("Full path of the project's checkout", "folder", nil, "path")
		field("Name (optional: the folder's by default)", "tag", "label", "label")
		primary = tern.ui.button("Add", { key = "ok", variant = "primary", keys = { "↵" }, disabled = if trim(d.path) == "" then "Type a path first" else nil, actions = { click = "ask-ok" } })
	else
		field("Filter projects", "search", nil, "query")
		field("Name (optional: the folder's by default)", "tag", "label", "label")
		if d.error then
			table.insert(body, keyed(tern.ui.text({ tern.ui.span("kata's projects aren't listed: ", "error"), tern.ui.span(d.error, "error") }), "error"))
		end
		local rows, group = {}, nil
		for i, it in choices(d) do
			if it.group ~= group then
				group = it.group
				table.insert(rows, keyed(tern.ui.text(tern.ui.span(group or "", "muted")), `g{i}`))
			end
			table.insert(rows, tern.ui.node("item", { key = `i{i}`, label = it.name, detail = it.detail, icon = if it.other then "folder" else "repeat", actions = { click = `pick={i}` } }))
		end
		table.insert(body, tern.ui.node("list", { key = "list", selected = `layer.ask.list.i{d.sel}`, filter = d.query, max = { lines = 12 } }, rows))
	end
	local foot = { tern.ui.button("Cancel", { key = "cancel", variant = "quiet", keys = { "Esc" }, actions = { click = "ask-cancel" } }) }
	table.insert(foot, primary)
	table.insert(body, tern.ui.node("row", { key = "foot", gap = "sm", justify = "end" }, foot))
	return tern.ui.node("overlay", { key = "ask", head = head, icon = icon, anchor = "top", size = "md", modal = true, foot = "layer.ask.foot", actions = { outside = "ask-cancel" } }, body)
end

H.FIELD = FIELD
H.PROJECT_FIELD = PROJECT_FIELD
H.openSetup = openSetup
H.addProject = addProject
H.candidates = candidates
H.listPath = listPath
H.choose = choose
H.remove = remove
H.sync = sync
H.setup = setup
H.setupNotes = setupNotes
H.submit = submit
H.dialogField = dialogField
H.dialogEdit = dialogEdit
H.dialogKey = dialogKey
H.pageHead = pageHead
H.dialogOverlay = dialogOverlay
