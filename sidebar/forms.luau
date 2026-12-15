--!strict
-- The dashboard preview's forms (a module of the `dashboard` entry): Add project, a project's management (Sync now, Set
-- up, Move up/down, Settings, Remove) and the Settings page, drawn with tern.kit's native controls (kit.field inputs,
-- kit.select, kit.switch, kit.tooltip) on what window.luau hands the entry: towerView's shell (each project's listed,
-- setup and sync) and roundhouse's host half's work (adding, added, setups, syncing, syncFailed, ops and settings: the
-- page it last read, each row's control, warning and saving; host/shell.luau). It writes nothing itself: each submit is
-- data, `proj` or `pref` as JSON ({ op, … }), which window.luau checks against the file as it is now and hands to the
-- host half, where roundhouse's own commands run it (`roundhouse project`, `roundhouse config`, the project list).
-- - Drafts: what's typed in a field is kept here by field (drafts) from its first keystroke, so a model update (a poll)
--   never takes it back; a submit sends it and keeps it until the host half's answer shows it took (the row reads its
--   value, or the add or Set up ended), or shows why not (the draft stays, to fix). Cancel, Esc and Revert drop it.
-- - Checks before sending, each in place under its field with focus moved to it: an empty path or check, a name too
--   long, a number that isn't whole or is out of the row's range, a value past 4096 bytes. What the host half refuses
--   (init's refusal of a kata project name, `roundhouse config`'s refusal, a kv write that failed) shows the same way,
--   focus moving to its field once, as it arrives.
-- - Duplicate submits: a submit's button reads busy and sends nothing while it's on its way (model.pending, what
--   window.luau handed over) or running (work), and window.luau refuses the same request twice.
-- - Inheritance: a settings row shows the value it falls back to (towerView's defaultLabel: Default or Global), as its
--   field's placeholder too, a Set here badge while its scope's file sets it, and Reset (back to that) then. A choice
--   whose value its schema doesn't list (an older or newer roundhouse wrote it) keeps it as an option, marked current.
-- - Settings filter: a field at the top of the page keeps the rows whose label, hint, id or current value contains the text
--   (case-insensitive; sections with none are hidden, 'No setting matches' when none is; Esc clears it). It survives polls,
--   a page change resets it, and drafts are by field, so a hidden row's draft is kept.
local kit = tern.kit

local F = {}
local ctx: any = nil -- the entry's: model(), project(dir), render(ui), go(ui, key, id)

local VALUE, NAME = 4096, 200 -- window.luau's bounds
local OTHER = "\0other" -- Add project's Other folder… (no path is that)
local UNSET = "\0unset" -- a choice's Not set (the menu's "" is a dismissal)

local drafts: { [string]: string } = {} -- field key -> its text, as typed
local errs: { [string]: string } = {} -- field key -> why it can't be sent (this module's own check)
local sent: { [string]: any } = {} -- field or row key -> { value?, phase: "asked" | "running", clears? }: a submit not yet answered
local seen: { [string]: string } = {} -- error source -> the error last drawn: a new one takes focus once
local focusField: string? = nil -- the field key to focus after this render
local focusKey: string? = nil
local removing: string? = nil -- the dir whose Remove asks in place
local confirmRow: string? = nil -- the task row whose Remove asks in place
local setupOpen: { [string]: boolean } = {}
local page = "global" -- the Settings page shown: "global" or a listed dir
local addPath: string? = nil -- the path of the add this preview sent, until its answer
local tipOpen: string? = nil -- the settings row whose hint shows
local filter = "" -- the Settings page's filter text: kept across polls, cleared on a page change

local function trim(s: string): string
	return (string.match(s, "^%s*(.-)%s*$") :: string)
end

-- JSON of a table (strings, numbers, booleans, nested tables; a table with a [1] an array), keys sorted so the same
-- table always encodes the same: the bundle has no tern.json.
local ESC = { ['"'] = '\\"', ["\\"] = "\\\\", ["\n"] = "\\n", ["\r"] = "\\r", ["\t"] = "\\t" }
local function quote(s: string): string
	return '"' .. (string.gsub(s, '[%c"\\]', function(c: string): string
		return ESC[c] or string.format("\\u%04x", string.byte(c))
	end)) .. '"'
end
local encode: (t: { [any]: any }) -> string
local function value(v: any): string?
	return if type(v) == "string" then quote(v) elseif type(v) == "number" then tostring(v) elseif type(v) == "boolean" then tostring(v)
		elseif type(v) == "table" then encode(v) else nil
end
function encode(t: { [any]: any }): string
	if t[1] ~= nil then
		local items = {}
		for _, v in ipairs(t) do
			table.insert(items, value(v) or "null")
		end
		return "[" .. table.concat(items, ",") .. "]"
	end
	local parts = {}
	for k, v in t do
		local x = value(v)
		if x and type(k) == "string" then
			table.insert(parts, quote(k) .. ":" .. x)
		end
	end
	table.sort(parts)
	return "{" .. table.concat(parts, ",") .. "}"
end
F.encode = encode -- the Needs you inbox's requests (needs.luau) and what the dashboard keeps (dashboard.luau) too

local function work(): any
	local m = ctx.model()
	return (m and m.work) or {}
end

local function pending(target: string): boolean
	local m = ctx.model()
	return m ~= nil and m.pending ~= nil and m.pending[target] ~= nil
end

local function send(ui: PaneUI, key: string, kind: string, req: { [string]: any })
	ui.send(key, kind, encode(req))
end

-- The error source's error, focusing field the first time this text is drawn.
local function noticed(source: string, text: string?, field: string?): string?
	if text and seen[source] ~= text and field then
		focusField = field
	end
	seen[source] = text
	return text
end

-- A labelled one-line field keyed fkey: its draft (else value), a hint under it, and its error (this module's check, else
-- err) as an alert it's described by. opts: { placeholder, disabled, hint, submit (↵), numeric, err }.
local function field(parent: any, key: string, fkey: string, label: string, value: string, opts: any): any
	local box = kit.el(parent, key, "div", { class = "rhf-field" })
	kit.el(box, "label", "span", { class = "rhf-label", text = label })
	local err = errs[fkey] or opts.err
	local input = kit.field(box, "input", { class = "rhf-input", value = drafts[fkey] or value, placeholder = opts.placeholder or "", ["aria-label"] = label,
		["aria-invalid"] = if err then "true" else nil, disabled = opts.disabled == true, inputmode = if opts.numeric then "numeric" else nil, on = {
			-- each keystroke draws again (the value isn't echoed back): Save, Turn on and a cleared error follow the draft
			input = function(ui: PaneUI, ev: PaneEvent)
				drafts[fkey], errs[fkey] = ev.value, nil
				ctx.render(ui)
			end,
			submit = opts.submit and function(ui: PaneUI, ev: PaneEvent)
				drafts[fkey] = ev.value
				opts.submit(ui, ev)
			end or nil,
		} })
	if opts.hint then
		kit.el(box, "hint", "span", { class = "rhd-what", text = opts.hint })
	end
	if err then
		kit.el(box, "error", "span", { class = "rhd-fail", role = "alert", text = err })
	end
	if focusField == fkey then
		focusKey = input.key
	end
	return input
end

-- A check failed: its why under fkey's field, which takes focus.
local function refuse(ui: PaneUI, fkey: string, why: string)
	errs[fkey], focusField = why, fkey
	ctx.render(ui)
end

local function button(parent: any, key: string, label: string, opts: any, click: (ui: PaneUI, ev: PaneEvent) -> ()): any
	local b = kit.button(parent, key, { class = "rhd-button", ["data-variant"] = opts.variant, ["aria-busy"] = if opts.busy then "true" else nil,
		disabled = opts.busy == true or opts.why ~= nil, title = opts.why or opts.title, on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				if not (opts.busy or opts.why) then -- Tern sends nothing for a disabled button; one drawn before it was sends nothing either
					click(ui, ev)
				end
			end,
		} }, nil, if opts.busy then `{label}…` else label)
	if opts.focus then
		focusKey = b.key
	end
	return b
end

local function note(parent: any, key: string, text: string, tone: string?, alert: boolean?)
	kit.el(parent, key, "div", { class = if tone == "error" then "rhd-fail" else "rhd-what", ["data-tone"] = if tone ~= "error" then tone else nil,
		role = if alert then "alert" else "status", text = text })
end

-- ── each render ────────────────────────────────────────────────────────────────────────────────────────────────────

-- Before a render: what the host half's answers settled (a sent draft it took, or refused), what's no longer there.
function F.begin()
	focusKey = nil
	local w = work()
	-- an add: its drafts go once it's in the list
	local a = w.added
	if addPath and type(a) == "table" and not a.busy and a.path == addPath and not pending("proj:add:") then
		if not a.error then
			drafts["add.path"], drafts["add.label"], drafts["add.pick"] = nil, nil, nil
		end
		addPath = nil
	end
	-- a settings write: asked, then running (saving), then done: a warning keeps its draft, else the draft goes
	for k, s in table.clone(sent) do
		local id = string.match(k, "^pref:(.+)$")
		local r = id and F.row(id)
		if not r then
			sent[k] = nil
		elseif r.saving or r.running or pending(k) then
			s.phase = "running"
		elseif s.phase == "running" or (s.value ~= nil and r.control and tostring(r.control.value) == s.value) then
			if not r.warning then
				drafts[k] = nil
				for _, need in s.clears or {} do
					drafts["pref:" .. need] = nil
				end
			end
			sent[k] = nil
		end
	end
	if removing and not ctx.project(removing) then
		removing = nil
	end
end

function F.focus(): string?
	local k = focusKey
	focusKey, focusField = nil, nil
	return k
end

function F.reset()
	table.clear(drafts)
	table.clear(errs)
	table.clear(sent)
	table.clear(seen)
	table.clear(setupOpen)
	focusField, focusKey, removing, confirmRow, addPath, page, tipOpen, filter = nil, nil, nil, nil, nil, "global", nil, ""
end

-- What a reload keeps (dashboard.luau's keep): every field's draft by its key (not one whose submit is on its way), the
-- Settings page shown and its filter.
function F.saved(): any
	local d = {}
	for k, t in drafts do
		if t ~= "" and not sent[k] then
			d[k] = t
		end
	end
	return { drafts = d, page = page, filter = filter }
end

-- Takes back what saved kept, each field only of its type (a page no longer listed falls back to Global as it draws);
-- nothing is sent.
function F.restore(t: any)
	if type(t) ~= "table" then
		return
	end
	for k, x in (if type(t.drafts) == "table" then t.drafts else {}) do
		if type(k) == "string" and type(x) == "string" then
			drafts[k] = x
		end
	end
	page = if type(t.page) == "string" then t.page else page
	filter = if type(t.filter) == "string" then t.filter else ""
end

function F.init(c: any)
	ctx = c
end

-- ── Add project ────────────────────────────────────────────────────────────────────────────────────────────────────

-- Opening Add project asks for its choices (once a mount, and again on Refresh).
function F.enterAdd(ui: PaneUI, key: string)
	if not work().adding then
		send(ui, key, "proj", { op = "candidates" })
	end
end

-- The choice Add project's select shows: the one picked, else Other folder… once there's nothing else to pick (none while
-- the choices are still coming).
local function pickOf(a: any): string?
	local items = if type(a) == "table" then a.items or {} else {}
	local p = drafts["add.pick"]
	if p == OTHER then
		return p
	end
	for _, it in items do
		if it.path == p then
			return p
		end
	end
	return if #items == 0 and type(a) == "table" and not a.busy then OTHER else nil
end

local function submitAdd(ui: PaneUI, key: string)
	local w = work()
	local pick = pickOf(w.adding)
	local label = trim(drafts["add.label"] or "")
	if not pick then
		return refuse(ui, "add.pick", "Choose a project, or Other folder… to type a path")
	end
	local path = if pick == OTHER then trim(drafts["add.path"] or "") else pick
	if path == "" then
		return refuse(ui, "add.path", "Type the path of the project's checkout")
	elseif #path > VALUE then
		return refuse(ui, "add.path", `A path is at most {VALUE} bytes`)
	elseif #label > NAME then
		return refuse(ui, "add.label", `A name is at most {NAME} bytes`)
	end
	addPath = path
	send(ui, key, "proj", { op = "add", path = path, label = label })
	ctx.render(ui)
end

function F.addPage(page0: any)
	local w = work()
	local a = w.adding or { busy = true, items = {} }
	local box = kit.el(page0, "add", "section", { class = "rhf-form", ["aria-label"] = "Add project", keys = { escape = "cancel" }, on = {
		shortcut = function(ui: PaneUI, ev: PaneEvent)
			drafts["add.path"], drafts["add.label"], drafts["add.pick"] = nil, nil, nil
			table.clear(errs)
			ctx.go(ui, ev.key, "overview")
		end,
	} })
	kit.el(box, "title", "h2", { class = "rhf-title", text = "Add project" })
	kit.el(box, "lead", "p", { class = "rhd-what", text = "Pick a checkout kata knows on this machine, or type a folder's path. Its repo's main checkout is listed; kata is bound first if it isn't." })
	local items = a.items or {}
	local opts = {}
	for _, it in items do
		table.insert(opts, { id = it.path, label = if it.detail and it.detail ~= "" then `{it.name} · {it.detail}` else it.name })
	end
	if #opts > 0 then
		table.insert(opts, "-")
	end
	table.insert(opts, { id = OTHER, label = "Other folder…" })
	local pick = pickOf(a)
	local add = w.added
	local mine = type(add) == "table" and not add.busy
	local addErr = noticed("add", if mine then add.error else nil, if pick == OTHER then "add.path" else "add.pick")
	local row = kit.el(box, "pick", "div", { class = "rhf-field" })
	kit.el(row, "label", "span", { class = "rhf-label", text = "Project" })
	local line = kit.el(row, "line", "div", { class = "rhd-actions" })
	local sel = kit.select(line, "select", { class = "rhf-select", ["aria-label"] = "Project", ["aria-invalid"] = if errs["add.pick"] then "true" else nil }, opts, pick, function(ui: PaneUI, id: string)
		drafts["add.pick"], errs["add.pick"] = id, nil
		if id == OTHER then
			focusField = "add.path"
		end
		ctx.render(ui)
	end, if a.busy and #items == 0 then "Looking for projects…" else "Choose a project")
	if focusField == "add.pick" then
		focusKey = sel.key
	end
	button(line, "refresh", "Refresh", { busy = a.busy or pending("proj:candidates:") }, function(ui, ev)
		send(ui, ev.key, "proj", { op = "candidates" })
		ctx.render(ui)
	end)
	if errs["add.pick"] then
		kit.el(row, "error", "span", { class = "rhd-fail", role = "alert", text = errs["add.pick"] })
	end
	if a.error then
		note(box, "kata", `kata's projects aren't listed: {a.error}`, "warning")
	end
	if pick == OTHER then
		field(box, "path", "add.path", "Folder", "", { placeholder = "Full path of the project's checkout (~ for your home)", submit = function(ui, ev)
			submitAdd(ui, ev.key)
		end })
	end
	field(box, "label", "add.label", "Name (optional)", "", { placeholder = "The folder's name", hint = "Shown in Roundhouse only: the kata project and the checkout keep theirs.", submit = function(ui, ev)
		submitAdd(ui, ev.key)
	end })
	local actions = kit.el(box, "actions", "div", { class = "rhd-actions" })
	button(actions, "go", "Add", { variant = "primary", busy = (add and add.busy) or pending("proj:add:") }, function(ui, ev)
		submitAdd(ui, ev.key)
	end)
	button(actions, "cancel", "Cancel", {}, function(ui, ev)
		drafts["add.path"], drafts["add.label"], drafts["add.pick"] = nil, nil, nil
		table.clear(errs)
		ctx.go(ui, ev.key, "overview")
	end)
	if mine then
		local out = kit.el(box, "outcome", "div", { class = "rhf-outcome" })
		if addErr then
			note(out, "error", `Can't add that project: {addErr}`, "error", true)
		elseif add.already then
			note(out, "already", `{add.name or add.path} is listed already.`)
		elseif add.warning then
			note(out, "added", `Added {add.name}; kata isn't set up: {add.warning}`, "warning")
		else
			note(out, "added", `Added {add.name}{if add.kata then ` · kata project {add.kata}` else ""}.`, "success")
		end
		if not addErr and add.dir and ctx.project(add.dir) then
			button(out, "open", `Open {add.name or "it"}`, {}, function(ui, ev)
				ctx.go(ui, ev.key, add.dir)
			end)
		end
	end
end

-- An unlisted project's Add (a loop found running): its own checkout, under its folder's name.
function F.addListed(ui: PaneUI, key: string, dir: string)
	addPath = dir
	send(ui, key, "proj", { op = "add", path = dir, label = "" })
	ctx.render(ui)
end

function F.addBusy(): boolean
	local a = work().added
	return (type(a) == "table" and a.busy == true) or pending("proj:add:")
end

-- ── a project's management ─────────────────────────────────────────────────────────────────────────────────────────

function F.openSetup(dir: string)
	setupOpen[dir] = true
	focusField = "setup.check:" .. dir
end

local function submitSetup(ui: PaneUI, key: string, p: any)
	local dir, su = p.dir, p.setup
	local ck, pk = "setup.check:" .. dir, "setup.project:" .. dir
	local check = trim(drafts[ck] or su.check or "")
	local proj = trim(drafts[pk] or su.project or "")
	if check == "" then
		return refuse(ui, ck, "Type a check command first: it exits 0 when the project builds and its tests pass")
	elseif #check > VALUE then
		return refuse(ui, ck, `A check command is at most {VALUE} bytes`)
	elseif not su.bound and #proj > NAME then
		return refuse(ui, pk, `A kata project name is at most {NAME} bytes`)
	end
	seen["setup " .. dir] = nil
	send(ui, key, "proj", if su.bound then { op = "setup", dir = dir, check = check } else { op = "setup", dir = dir, check = check, project = proj })
	ctx.render(ui)
end

local function setupPanel(parent: any, p: any)
	local dir, su = p.dir, p.setup
	local run = type(work().setups) == "table" and work().setups[dir] or nil
	local ck, pk = "setup.check:" .. dir, "setup.project:" .. dir
	local close = function(ui: PaneUI, _ev: PaneEvent)
		setupOpen[dir], drafts[ck], drafts[pk], errs[ck], errs[pk] = nil, nil, nil, nil, nil
		focusField = nil
		ctx.render(ui)
	end
	local panel = kit.el(parent, "setup", "div", { class = "rhd-panel rhf-form", role = "group", ["aria-label"] = `Set up {p.name}`, keys = { escape = "close" }, on = { shortcut = close } })
	local busy = (run and run.busy) or pending("proj:setup:" .. dir)
	local err = noticed("setup " .. dir, if run and not run.busy then run.error else nil, if run and run.field == "project" then pk else ck)
	if su then
		kit.el(panel, "about", "p", { class = "rhd-what", text = `Set up writes {p.name}'s .roundhouse.json with the check every change must pass (roundhouse init).` })
		field(panel, "check", ck, "Check command", su.check or "", { placeholder = "bun test", disabled = busy, hint = "Exits 0 when the project builds and its tests pass.",
			err = if err and run and run.field ~= "project" then err else nil, submit = function(ui, ev)
				submitSetup(ui, ev.key, p)
			end })
		field(panel, "project", pk, "Kata project", su.project or "", { disabled = su.bound == true or busy, err = if err and run and run.field == "project" then err else nil,
			hint = if su.bound then "Bound by .kata.toml." else "The kata project whose issues this loop builds.", submit = function(ui, ev)
				submitSetup(ui, ev.key, p)
			end })
		kit.el(panel, "outside", "p", { class = "rhd-what", text = "It also links slash commands into omp's prompts folder and adds the project to kata. Details: docs/files.md." })
		local actions = kit.el(panel, "actions", "div", { class = "rhd-actions" })
		button(actions, "go", "Set up", { variant = "primary", busy = busy }, function(ui, ev)
			submitSetup(ui, ev.key, p)
		end)
		button(actions, "cancel", "Cancel", {}, close)
	end
	if busy then
		kit.el(panel, "running", "div", { class = "rhd-what", role = "status", ["aria-busy"] = "true", text = "Running roundhouse init…" })
	elseif run and not run.error then
		local out = kit.el(panel, "outcome", "div", { class = "rhf-outcome", role = "status" })
		if #run.wrote > 0 then
			kit.el(out, "wrote", "div", { text = "roundhouse init wrote:" })
			local list = kit.el(out, "files", "ul", { class = "rhd-plan" })
			for i, f in run.wrote do
				kit.el(list, i, "li", { class = "rhs-id", text = f })
			end
			kit.el(out, "commit", "div", { class = "rhd-what", text = "Commit them on a branch and merge it to main (README › Set up a project). Roundhouse commits nothing." })
		else
			kit.el(out, "wrote", "div", { text = "roundhouse init wrote no files to commit." })
		end
		for i, n in run.notes do
			kit.el(out, "note" .. i, "div", { class = "rhd-what", text = n })
		end
		for i, x in run.warnings do
			kit.el(out, "warn" .. i, "div", { class = "rhd-what", ["data-tone"] = "warning", text = x })
		end
		if #run.next > 0 then
			kit.el(out, "next", "div", { class = "rhd-what", text = "Next:" })
			for i, x in run.next do
				kit.el(out, "step" .. i, "div", { text = x })
			end
		end
		button(out, "dismiss", "Dismiss", {}, function(ui, ev)
			setupOpen[dir] = nil
			send(ui, ev.key, "proj", { op = "setup-done", dir = dir })
			ctx.render(ui)
		end)
	elseif err and not su then
		note(panel, "error", `roundhouse init failed: {err}`, "error", true)
	end
end

-- The project page's management row: Sync now (with its source's state), Set up…, Move up and down, Settings and
-- Remove… (asking in place), then what's open under it (Set up's panel, Remove's strip) and why one failed.
function F.manage(parent: any, p: any)
	local dir = p.dir
	local w = work()
	local box = kit.el(parent, "manage", "div", { class = "rhd-controls" })
	local row = kit.el(box, "buttons", "div", { class = "rhd-actions", role = "toolbar", ["aria-label"] = `Manage {p.name}` })
	if p.sync then
		kit.el(row, "sync-state", "span", { class = "rhd-what", ["data-tone"] = p.sync.tone, text = p.sync.text })
		button(row, "sync", "Sync now", { busy = (type(w.syncing) == "table" and w.syncing[dir] ~= nil) or pending("proj:sync:" .. dir) }, function(ui, ev)
			seen["sync " .. dir] = nil
			send(ui, ev.key, "proj", { op = "sync", dir = dir })
			ctx.render(ui)
		end)
	end
	if p.setup and not setupOpen[dir] then
		button(row, "setup", "Set up…", { variant = "primary" }, function(ui, _ev)
			F.openSetup(dir)
			ctx.render(ui)
		end)
	end
	if p.listed then
		local list = {}
		for _, x in ctx.model().shell.projects do
			if x.listed then
				table.insert(list, x.dir)
			end
		end
		local at = table.find(list, dir) or 1
		local moving = pending("proj:move:" .. dir)
		button(row, "up", "Move up", { busy = moving, why = if at <= 1 then "It's first" else nil }, function(ui, ev)
			send(ui, ev.key, "proj", { op = "move", dir = dir, by = -1 })
			ctx.render(ui)
		end)
		button(row, "down", "Move down", { busy = moving, why = if at >= #list then "It's last" else nil }, function(ui, ev)
			send(ui, ev.key, "proj", { op = "move", dir = dir, by = 1 })
			ctx.render(ui)
		end)
		button(row, "settings", "Settings", {}, function(ui, ev)
			F.enterSettings(ui, ev.key, dir)
			ctx.go(ui, ev.key, "settings")
		end)
		button(row, "remove", "Remove…", { variant = "danger", busy = pending("proj:remove:" .. dir) }, function(ui, _ev)
			removing, focusField = dir, "remove"
			ctx.render(ui)
		end)
	end
	if setupOpen[dir] or (type(w.setups) == "table" and w.setups[dir]) then
		setupPanel(box, p)
	end
	if removing == dir then
		local cancel = function(ui: PaneUI, _ev: PaneEvent)
			removing = nil
			ctx.render(ui)
		end
		local strip = kit.el(box, "remove", "div", { class = "rhd-confirm", role = "alertdialog", ["aria-label"] = `Remove {p.name}?`, keys = { escape = "cancel" }, on = { shortcut = cancel } })
		kit.el(strip, "head", "div", { class = "rhd-confirm-head", text = `Remove {p.name} from Roundhouse?` })
		kit.el(strip, "lead", "div", { class = "rhd-what", text = "Only the list changes: its checkout, its kata project and a loop running there are untouched. Add it again any time." })
		local actions = kit.el(strip, "actions", "div", { class = "rhd-actions" })
		button(actions, "cancel", "Cancel", { focus = removing == dir and focusField == "remove" }, cancel)
		button(actions, "go", "Remove", { variant = "danger" }, function(ui, ev)
			removing = nil
			send(ui, ev.key, "proj", { op = "remove", dir = dir })
			ctx.render(ui)
		end)
	end
	local ops = type(w.ops) == "table" and w.ops or {}
	local syncErr = noticed("sync " .. dir, type(w.syncFailed) == "table" and w.syncFailed[dir] or nil, nil)
	if syncErr then
		note(box, "sync-failed", `Sync failed: {syncErr}`, "error", true)
	end
	for _, op in { "remove", "move" } do
		local o = ops[`{op} {dir}`]
		if type(o) == "table" and o.error then
			note(box, op .. "-failed", `Can't {op} it: {o.error}`, "error", true)
		end
	end
end

-- Remove…'s strip opens with Cancel focused (focusField "remove").
function F.removing(): string?
	return removing
end

-- ── Settings ───────────────────────────────────────────────────────────────────────────────────────────────────────

function F.row(id: string): any
	local st = work().settings
	for _, s in (if type(st) == "table" then st.sections else {}) or {} do
		for _, r in s.rows do
			if r.id == id then
				return r
			end
		end
	end
	return nil
end

-- Opens the Settings page on dir's page (nil: the page it was on, Global while none is listed), reading it; quiet: not
-- read (an entry point's go, whose read the window half asks itself: an update can't send).
function F.enterSettings(ui: PaneUI?, key: string, dir: string?, quiet: boolean?)
	if dir and dir ~= page then
		filter = ""
	end
	page = dir or page
	if page ~= "global" and not (ctx.project(page) and ctx.project(page).listed) then
		page = "global"
	end
	confirmRow = nil
	if not quiet and ui then
		send(ui, key, "pref", { op = "read", page = page })
	end
end

local function sendSet(ui: PaneUI, key: string, r: any, value: string)
	local k = "pref:" .. r.id
	sent[k] = { value = value, phase = "asked" }
	send(ui, key, "pref", { op = "set", id = r.id, value = value })
	ctx.render(ui)
end

-- A text or number row's draft, checked, sent as its change; an unset field left empty stays unset (its placeholder is
-- what applies).
local function commit(ui: PaneUI, key: string, r: any)
	local k = "pref:" .. r.id
	local v = drafts[k]
	if v == nil then
		return
	end
	local c = r.control
	if c.k == "number" then
		local n = tonumber(trim(v))
		local unit = if c.unit then ` {c.unit}` else ""
		if not (n and n == math.floor(n)) then
			return refuse(ui, k, "Type a whole number")
		elseif type(c.min) == "number" and n < c.min then
			return refuse(ui, k, `At least {c.min}{unit}`)
		elseif type(c.max) == "number" and n > c.max then
			return refuse(ui, k, `At most {c.max}{unit}`)
		end
		v = tostring(n)
	elseif #v > VALUE then
		return refuse(ui, k, `At most {VALUE} bytes`)
	end
	if trim(v) == "" and not r.changed then
		drafts[k] = nil
		ctx.render(ui)
		return
	end
	sendSet(ui, key, r, v)
end

local function busyRow(r: any): boolean
	return r.saving or r.running or pending("pref:" .. r.id)
end

-- One row: its name (Set here while its scope's file sets it), its hint in a tooltip on ?, what it falls back to, its
-- control, Reset, and its warning or this module's check.
local function prefRow(list: any, r: any)
	local k = "pref:" .. r.id
	local c = r.control or {}
	local busy = busyRow(r)
	-- keyed by its key alone (its id less "@<page>"), its parts' names short: a project's dir or a long task name would
	-- run its node keys past Tern's 128 bytes (row and section keys past 48 bytes are cut to 41 by the kit)
	local row = kit.el(list, string.match(r.id, "^([^@]+)@") or r.id, "div", { class = "rhf-row", role = "group", ["aria-label"] = r.label })
	local head = kit.el(row, "head", "div", { class = "rhf-row-head" })
	kit.el(head, "name", "span", { class = "rhf-name", text = r.label })
	if r.changed then
		kit.badge(head, "set", "Set here", "accent")
	end
	if r.hint and r.hint ~= "" then
		-- its hint: a tooltip on ?, declared only while shown (pointer over it, keyboard focus, or a press), one at a time
		local function tip(ui: PaneUI, on: boolean)
			local want = if on then r.id else (if tipOpen == r.id then nil else tipOpen)
			if want ~= tipOpen then
				tipOpen = want
				ctx.render(ui)
			end
		end
		local open = tipOpen == r.id
		local info = kit.button(head, "info", { class = "rhf-info", ["aria-label"] = `About {r.label}`, ["aria-expanded"] = if open then "true" else "false", on = {
			click = function(ui: PaneUI, _ev: PaneEvent)
				tip(ui, not open)
			end,
			focus = function(ui: PaneUI, _ev: PaneEvent)
				tip(ui, true)
			end,
			blur = function(ui: PaneUI, _ev: PaneEvent)
				tip(ui, false)
			end,
			pointerenter = function(ui: PaneUI, _ev: PaneEvent)
				tip(ui, true)
			end,
			pointerleave = function(ui: PaneUI, _ev: PaneEvent)
				tip(ui, false)
			end,
		} }, nil, "?")
		if open then
			kit.tooltip(head, "tip", info, r.hint, { side = "above" })
		end
	end
	if r.defaultLabel and not r.draft then
		kit.el(row, "default", "span", { class = "rhd-what", text = r.defaultLabel })
	end
	local ctl = kit.el(row, "c", "div", { class = "rhf-control" })
	local disabled = type(r.disabled) == "string" or r.disabled == true
	local warn = noticed("pref " .. r.id, r.warning, k)
	if c.k == "switch" then
		local sw = kit.switch(ctl, "switch", { ["aria-label"] = r.label, disabled = disabled or busy }, c.on == true, function(ui: PaneUI, on: boolean, ev: PaneEvent)
			sendSet(ui, ev.key, r, if on then "true" else "false")
		end)
		if focusField == k then
			focusKey = sw.key
		end
	elseif c.k == "choice" then
		local opts, known = {}, false
		for _, o in c.options or {} do
			table.insert(opts, { id = if o.value == "" then UNSET else o.value, label = o.label })
			known = known or o.value == c.value
		end
		if not known and type(c.value) == "string" and c.value ~= "" then
			table.insert(opts, { id = c.value, label = `{c.value} (current)` }) -- a value the schema doesn't list stays
		end
		local sel = kit.select(ctl, "select", { class = "rhf-select", ["aria-label"] = r.label, disabled = disabled or busy }, opts, if c.value == "" then UNSET else c.value, function(ui: PaneUI, id: string, ev: PaneEvent)
			sendSet(ui, ev.key, r, if id == UNSET then "" else id)
		end, "Not set")
		if focusField == k then
			focusKey = sel.key
		end
	elseif c.k == "number" or c.k == "text" then
		local unit = if c.unit then ` {c.unit}` else ""
		local range = if c.k ~= "number" then nil
			elseif type(c.min) == "number" and type(c.max) == "number" then `{c.min}–{c.max}{unit}`
			elseif type(c.min) == "number" then `{c.min}{unit} or more`
			elseif type(c.max) == "number" then `At most {c.max}{unit}`
			else nil
		field(ctl, "f", k, r.label, if c.k == "number" then tostring(c.value) else c.value or "", { placeholder = c.placeholder, disabled = disabled, numeric = c.k == "number",
			hint = range, err = warn, submit = if r.draft then nil else function(ui, ev)
				commit(ui, ev.key, r)
			end })
		local d = drafts[k]
		if not r.draft and d ~= nil and d ~= (if c.k == "number" then tostring(c.value) else c.value or "") then
			local actions = kit.el(ctl, "a", "div", { class = "rhd-actions" })
			button(actions, "save", "Save", { variant = "primary", busy = busy }, function(ui, ev)
				commit(ui, ev.key, r)
			end)
			button(actions, "revert", "Revert", {}, function(ui, _ev)
				drafts[k], errs[k] = nil, nil
				ctx.render(ui)
			end)
		end
	elseif c.k == "action" then
		local missing = {}
		for _, need in r.needs or {} do
			if trim(drafts["pref:" .. need] or "") == "" then
				local n = F.row(need)
				table.insert(missing, if n then n.label else need)
			end
		end
		local why = if type(r.disabled) == "string" then r.disabled elseif #missing > 0 then `Fill in {table.concat(missing, ", ")} first.` else nil
		local function act(ui: PaneUI, ev: PaneEvent)
			local d = {}
			for _, need in r.needs or {} do
				d[need] = trim(drafts["pref:" .. need] or "")
			end
			sent[k] = { phase = "asked", clears = r.needs }
			send(ui, ev.key, "pref", { op = "act", id = r.id, drafts = d })
			ctx.render(ui)
		end
		if r.confirm and confirmRow == r.id then
			local strip = kit.el(ctl, "k", "div", { class = "rhd-confirm", role = "alertdialog", ["aria-label"] = r.confirm.label, keys = { escape = "cancel" }, on = {
				shortcut = function(ui: PaneUI, _ev: PaneEvent)
					confirmRow = nil
					ctx.render(ui)
				end,
			} })
			kit.el(strip, "head", "div", { class = "rhd-confirm-head", text = r.confirm.label })
			local actions = kit.el(strip, "a", "div", { class = "rhd-actions" })
			button(actions, "cancel", "Cancel", { focus = focusField == k }, function(ui, _ev)
				confirmRow = nil
				ctx.render(ui)
			end)
			button(actions, "go", r.confirm.button or "Remove", { variant = "danger" }, function(ui, ev)
				confirmRow = nil
				act(ui, ev)
			end)
		else
			button(ctl, "act", c.label or r.label, { variant = if c.act == "task-remove" then "danger" else nil, busy = busy, why = why }, function(ui, ev)
				if r.confirm then
					confirmRow, focusField = r.id, k
					ctx.render(ui)
				else
					act(ui, ev)
				end
			end)
		end
	elseif c.k == "long" then
		kit.el(ctl, "long", "span", { class = "rhs-id", text = c.value or "" })
		kit.el(ctl, "why", "span", { class = "rhd-what", text = "Too long to edit here: roundhouse config set changes it." })
	end
	if r.reset then
		button(row, "reset", "Reset", { busy = busy, why = if disabled then "Can't change now" else nil, title = if r.defaultLabel then `Back to {r.defaultLabel}` else nil }, function(ui, ev)
			drafts[k], errs[k] = nil, nil
			sent[k] = { phase = "asked" }
			send(ui, ev.key, "pref", { op = "reset", id = r.id })
			ctx.render(ui)
		end)
	end
	if busy then
		kit.el(row, "saving", "span", { class = "rhd-what", role = "status", text = if r.running then "Running…" else "Saving…" })
	end
	if type(r.disabled) == "string" and c.k ~= "action" then
		kit.el(row, "disabled", "span", { class = "rhd-what", text = r.disabled })
	end
	if warn and c.k ~= "number" and c.k ~= "text" then
		kit.el(row, "warning", "div", { class = "rhd-fail", role = "alert", text = warn })
	end
end

-- Whether row r's label, hint, id or current value contains q (lower case). Hiding a row keeps its draft: drafts are by key.
local function matches(r: any, q: string): boolean
	local c = r.control or {}
	local v = if c.k == "switch" then tostring(c.on == true) else tostring(c.value or "")
	for _, s in { r.label, r.hint, r.id, v } do
		if type(s) == "string" and string.find(string.lower(s), q, 1, true) then
			return true
		end
	end
	return false
end

function F.settingsPage(parent: any)
	local m = ctx.model()
	local st = work().settings
	if page ~= "global" and not (ctx.project(page) and ctx.project(page).listed) then
		page = "global" -- its project is gone
	end
	local box = kit.el(parent, "set", "section", { class = "rhf-form", ["aria-label"] = "Settings" })
	local head = kit.el(box, "head", "div", { class = "rhd-actions" })
	kit.el(head, "title", "h2", { class = "rhf-title", text = "Settings" })
	local pages = { { id = "global", label = "Global (your user config)" } }
	for _, p in m.shell.projects do
		if p.listed then
			table.insert(pages, { id = p.dir, label = p.name })
		end
	end
	kit.select(head, "page", { class = "rhf-select", ["aria-label"] = "Settings for" }, pages, page, function(ui: PaneUI, id: string, ev: PaneEvent)
		F.enterSettings(ui, ev.key, id)
		ctx.render(ui)
	end)
	local reading = (type(st) == "table" and st.busy and st.page == page) or pending("pref:" .. page)
	button(head, "reload", "Reload", { busy = reading }, function(ui, ev)
		F.enterSettings(ui, ev.key, page)
		ctx.render(ui)
	end)
	if type(st) ~= "table" or st.page ~= page then
		local actions = kit.empty(box, "unread", {}, "Reading the settings…", "Roundhouse reads them with roundhouse config view.", "repeat")
		button(actions, "read", "Read them", { busy = reading }, function(ui, ev)
			F.enterSettings(ui, ev.key, page)
			ctx.render(ui)
		end)
		return
	end
	if st.disabled then
		note(box, "disabled", `Can't read this project's settings: {st.disabled}`, "error", true)
		return
	end
	if st.error then
		note(box, "error", `Can't read the settings: {st.error}`, "error", true)
	end
	if st.lead then
		note(box, "lead", st.lead, "warning")
	end
	kit.el(box, "scope", "p", { class = "rhd-what", text = if page == "global" then "Your user config: every project reads it, unless its own .roundhouse.json sets the key." else "This project's .roundhouse.json on main: each change is a commit there. An empty field falls back to what it shows." })
	local q = string.lower(trim(filter))
	kit.el(box, "q", "input", { class = "rhi-input rhf-search", type = "search", value = filter, placeholder = "Filter settings", ["aria-label"] = "Filter settings",
		keys = { escape = "clear" }, on = {
			input = function(ui: PaneUI, ev: PaneEvent)
				filter = ev.value
				ctx.render(ui)
			end,
			shortcut = function(ui: PaneUI, _ev: PaneEvent)
				filter = ""
				ctx.render(ui)
			end,
		} })
	local shown = 0
	for _, s in st.sections do
		local kept = {}
		for _, r in s.rows do
			if q == "" or matches(r, q) then
				table.insert(kept, r)
			end
		end
		if #kept > 0 then
			shown += #kept
			local sec = kit.el(box, string.match(s.id, "^([^@]+)@") or s.id, "section", { class = "rhf-section", ["aria-label"] = s.title })
			kit.el(sec, "title", "h3", { class = "rhf-section-title", text = s.title })
			local list = kit.el(sec, "r", "div", { class = "rhf-rows" })
			for _, r in kept do
				prefRow(list, r)
			end
		end
	end
	if shown == 0 and q ~= "" then
		note(box, "none", "No setting matches", nil)
	end
end

return F
