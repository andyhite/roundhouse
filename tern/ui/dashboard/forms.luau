--!strict
-- The dashboard's forms (a module of the `dashboard` entry): Add project, the bodies of a project's Project settings and Set
-- up dialogs (main.luau draws the dialog and Remove's confirmation; Sync now and Move up/down are its menu's) and the
-- Settings page, drawn with tern.kit's native controls (kit.field inputs,
-- kit.select, kit.switch, kit.tooltip) on what the host hands the entry: towerView's shell (each project's listed,
-- setup and sync) and roundhouse's host half's work (adding, added, setups, syncing, syncFailed, ops, edits, names and settings: the
-- page it last read, each row's control, warning and saving; tern/host/shell.luau). It writes nothing itself: each submit is
-- data, `proj` or `pref` as JSON ({ op, … }), which the host checks against the file as it is now and hands to the
-- host half, where roundhouse's own commands run it (`roundhouse projects`, `roundhouse config`, the project list).
-- - Drafts: what's typed in a field is kept here by field (drafts) from its first keystroke, so a model update (a poll)
--   never takes it back; a submit sends it and keeps it until the host half's answer shows it took (the row reads its
--   value, or the add or Set up ended), or shows why not (the draft stays, to fix). Cancel, Esc and Revert drop it.
-- - Checks before sending, each in place under its field with focus moved to it: an empty path or check, a name too
--   long, a number that isn't whole or is out of the row's range, a value past 4096 bytes. What the host half refuses
--   (init's refusal of a kata project name, `roundhouse config`'s refusal, a kv write that failed) shows the same way,
--   focus moving to its field once, as it arrives.
-- - Duplicate submits: a submit's button reads busy and sends nothing while it's on its way (model.pending, what
--   the host handed over) or running (work), and the host refuses the same request twice.
-- - The Settings page is tern/ui/shared/settings.luau's (drafts, categories, filter, inheritance and Reset: its header says);
--   this module hands it the host's `settings` and the page's requests (Global only here).
local kit = tern.kit
local Settings = require("settings")

local F = {}
local ctx: any = nil -- the entry's: model(), project(dir), render(ui), go(ui, key, id), offline(), stepper(parent, n, step)

local VALUE, NAME = 4096, 200 -- the host's bounds
local OTHER = "\0other" -- Add project's Other folder… (no path is that)

local drafts: { [string]: string } = {} -- field key -> its text, as typed
local errs: { [string]: string } = {} -- field key -> why it can't be sent (this module's own check)
local seen: { [string]: string } = {} -- error source -> the error last drawn: a new one takes focus once
local focusField: string? = nil -- the field key to focus after this render
local focusKey: string? = nil
local editSlots: { [string]: number } = {} -- Project settings: dir -> the dialog's slot count once stepped (until then the loop's own)
local editBase: { [string]: number } = {} -- dir -> the host's last save's seq when Save was pressed: only a later one is this save's answer
local addPath: string? = nil -- the path of the add this preview sent, until its answer

local function trim(s: string): string
	return (string.match(s, "^%s*(.-)%s*$") :: string)
end

local encode = require("json").encode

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
	Settings.begin()
end

function F.focus(): string?
	local k = focusKey or Settings.focus()
	focusKey, focusField = nil, nil
	return k
end

function F.reset()
	table.clear(drafts)
	table.clear(errs)
	table.clear(seen)
	table.clear(editSlots)
	table.clear(editBase)
	focusField, focusKey, addPath = nil, nil, nil
	Settings.reset()
end

-- What a reload keeps (dashboard.luau's keep): every field's draft by its key, and the Settings page's own (its drafts,
-- filter and category).
function F.saved(): any
	local d = {}
	for k, t in drafts do
		if t ~= "" and not string.find(k, "^edit%.") then -- a Project settings dialog doesn't outlive the reload
			d[k] = t
		end
	end
	return { drafts = d, settings = Settings.saved() }
end

-- Takes back what saved kept, each field only of its type; nothing is sent.
function F.restore(t: any)
	if type(t) ~= "table" then
		return
	end
	for k, x in (if type(t.drafts) == "table" then t.drafts else {}) do
		if type(k) == "string" and type(x) == "string" then
			drafts[k] = x
		end
	end
	Settings.restore(t.settings)
end

function F.init(c: any)
	ctx = c
	Settings.init({
		st = function(): any
			return work().settings
		end,
		page = function(): string
			return "global"
		end,
		title = function(): string
			return "Roundhouse settings"
		end,
		scope = function(): string
			return "Your user config: every project reads it, unless its own .roundhouse/config.json sets the key."
		end,
		send = function(ui: PaneUI, key: string, req: any)
			send(ui, key, "pref", req)
		end,
		pending = pending,
		render = c.render,
	})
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
	field(box, "label", "add.label", "Name (optional)", "", { placeholder = "The folder's name", hint = "Shown in Roundhouse and names the loop's Tern session: the kata project and the checkout keep theirs.", submit = function(ui, ev)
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

-- ── a project's dialogs ────────────────────────────────────────────────────────────────────────────────────────────
-- The bodies of the Dashboard's Project settings and Set up dialogs (main.luau draws the veil, the title and Escape, and
-- keeps which one is open; Remove's confirmation is its own). Drafts are kept here by field, so a model update never takes
-- them back; opening or closing a dialog drops them.

local SLOTS_MAX = 999 -- Project settings' slot stepper's top (a bound on what a request names)

local function folderOf(dir: string): string
	return string.match(dir, "([^/]+)/*$") or dir
end

local function editOf(dir: string): any
	local e = work().edits
	return if type(e) == "table" then e[dir] else nil
end

-- The count the Slots stepper starts from: a running loop's, else the one a Start keeps.
local function slotsOf(p: any): number
	if p.live then
		return p.live.slots
	end
	local kept = work().slots
	return (type(kept) == "table" and kept[p.dir]) or 2
end

-- Whether p's loop runs or has sessions in flight: its checkout can't change then.
local function loopRuns(p: any): boolean
	local k = if p.loop then p.loop.key else nil
	return (p.live and true or false) or #(p.sessions or {}) > 0 or k == "running" or k == "paused" or k == "draining" or k == "starting"
end

function F.openEdit(p: any)
	local dir = p.dir
	F.closeEdit(dir)
	focusField = "edit.name:" .. dir
end

function F.closeEdit(dir: string)
	for _, k in { "name", "path", "slots" } do
		drafts[`edit.{k}:{dir}`], errs[`edit.{k}:{dir}`] = nil, nil
	end
	editSlots[dir], editBase[dir], seen["edit " .. dir] = nil, nil, nil
end

-- Where the project is listed once its save took (the dialog closes then), else nil.
function F.editDone(dir: string): string?
	local e, base = editOf(dir), editBase[dir]
	if base ~= nil and type(e) == "table" and e.seq > base and e.done then
		return e.dir or dir
	end
	return nil
end

-- What Save sends for p (its dir and only what changed), or nil, the field key and why when a check fails. A blank name is
-- the folder's again; a path that is p's own (as shown, or whole) changes nothing.
local function editRequest(p: any): (any, string?, string?)
	local dir = p.dir
	local nk, pk, sk = "edit.name:" .. dir, "edit.path:" .. dir, "edit.slots:" .. dir
	local req: any = { op = "edit", dir = dir }
	local names = work().names
	local was = (type(names) == "table" and names[dir]) or ""
	if drafts[nk] ~= nil then
		local name = trim(drafts[nk])
		if #name > NAME then
			return nil, nk, `A name is at most {NAME} bytes`
		elseif name ~= was then
			req.name = name
		end
	end
	if drafts[pk] ~= nil then
		local path = trim(drafts[pk])
		if path == "" then
			return nil, pk, "Type the path of the project's checkout"
		elseif #path > VALUE then
			return nil, pk, `A path is at most {VALUE} bytes`
		elseif path ~= p.path and path ~= dir then
			if loopRuns(p) then
				return nil, pk, "Stop its loop first: a checkout can't change while its loop or its sessions run."
			end
			req.path = path
		end
	end
	local n = editSlots[dir]
	if n ~= nil and n ~= slotsOf(p) then
		if n ~= math.floor(n) or n < 1 or n > SLOTS_MAX then
			return nil, sk, `Slots are a whole number from 1 to {SLOTS_MAX}`
		end
		req.slots = n
	end
	return req, nil, nil
end

-- Project settings: Display name, Checkout path and Regular slots, saved together (nothing changed: Save just closes). The
-- host checks the path before saving anything; what it refuses (or fails to write) shows under the field it names, focused
-- once, and the dialog stays. close(ui, key) ends the dialog; more(ui, key) opens the project's own settings.
function F.editBody(box: any, p: any, close: (ui: PaneUI, key: string) -> (), more: (ui: PaneUI, key: string) -> ())
	local dir = p.dir
	local nk, pk, sk = "edit.name:" .. dir, "edit.path:" .. dir, "edit.slots:" .. dir
	local e, base = editOf(dir), editBase[dir]
	local mine = base ~= nil and type(e) == "table" and e.seq > base
	local busy = (mine and e.busy == true) or pending("proj:edit:" .. dir)
	local hostKey = if mine and e.field == "name" then nk elseif mine and e.field == "slots" then sk else pk
	local why = noticed("edit " .. dir, if mine and not e.busy then e.error else nil, hostKey)
	local function save(ui: PaneUI, key: string)
		local req, bad, reason = editRequest(p)
		if not req then
			return refuse(ui, bad :: string, reason :: string)
		elseif req.name == nil and req.path == nil and req.slots == nil then
			return close(ui, key)
		end
		local cur = editOf(dir)
		editBase[dir] = if cur then cur.seq else 0
		seen["edit " .. dir] = nil
		send(ui, key, "proj", req)
		ctx.render(ui)
	end
	local form = kit.el(box, "form", "div", { class = "rhb-edit" })
	local names = work().names
	field(form, "name", nk, "Display name", (type(names) == "table" and names[dir]) or "", { placeholder = folderOf(dir), submit = function(ui, ev)
		save(ui, ev.key)
	end, err = if hostKey == nk then why else nil })
	field(form, "path", pk, "Checkout path", p.path, { placeholder = "Full path of the project's checkout (~ for your home)", submit = function(ui, ev)
		save(ui, ev.key)
	end, err = if hostKey == pk then why else nil })
	local n = editSlots[dir] or slotsOf(p)
	local inc = ctx.stepper(form, n, function(ui: PaneUI, _ev: PaneEvent, by: number)
		editSlots[dir], errs[sk] = math.clamp(n + by, 1, SLOTS_MAX), nil
		ctx.render(ui)
	end)
	if focusField == sk then
		focusKey = inc.key
	end
	local slotErr = errs[sk] or (if hostKey == sk then why else nil)
	if slotErr then
		kit.el(form, "slots-error", "span", { class = "rhd-fail", role = "alert", text = slotErr })
	end
	kit.el(form, "hint", "p", { class = "rhd-what", text = "The slot limit persists across restarts. Reducing it lets active sessions finish." })
	kit.button(form, "more", { class = "rhb-link", on = { click = function(ui: PaneUI, ev: PaneEvent)
		more(ui, ev.key)
	end } }, nil, "More settings ↗")
	local row = kit.el(box, "actions", "div", { class = "rhb-actions" })
	button(row, "cancel", "Cancel", {}, function(ui, ev)
		close(ui, ev.key)
	end)
	button(row, "go", "Save", { variant = "primary", busy = busy, why = if ctx.offline() then "Changes are unavailable while this is a snapshot" else nil }, function(ui, ev)
		save(ui, ev.key)
	end)
end

function F.openSetup(dir: string)
	focusField = "setup.check:" .. dir
end

function F.closeSetup(dir: string)
	local ck, pk = "setup.check:" .. dir, "setup.project:" .. dir
	drafts[ck], drafts[pk], errs[ck], errs[pk], seen["setup " .. dir] = nil, nil, nil, nil, nil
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

-- Set up: the check and the kata project it runs `roundhouse init` with, then what init wrote. Closing it (Dismiss, Cancel,
-- Escape) is main.luau's close, which also tells the host to drop the outcome.
function F.setupBody(box: any, p: any, close: (ui: PaneUI, key: string) -> ())
	local dir, su = p.dir, p.setup
	local run = type(work().setups) == "table" and work().setups[dir] or nil
	local ck, pk = "setup.check:" .. dir, "setup.project:" .. dir
	local busy = (run and run.busy) or pending("proj:setup:" .. dir)
	local err = noticed("setup " .. dir, if run and not run.busy then run.error else nil, if run and run.field == "project" then pk else ck)
	if su then
		kit.el(box, "about", "p", { class = "rhd-what", text = `Set up writes {p.name}'s .roundhouse/config.json with the check every change must pass (roundhouse init).` })
		field(box, "check", ck, "Check command", su.check or "", { placeholder = "bun test", disabled = busy, hint = "Exits 0 when the project builds and its tests pass.",
			err = if err and run and run.field ~= "project" then err else nil, submit = function(ui, ev)
				submitSetup(ui, ev.key, p)
			end })
		field(box, "project", pk, "Kata project", su.project or "", { disabled = su.bound == true or busy, err = if err and run and run.field == "project" then err else nil,
			hint = if su.bound then "Bound by .kata.toml." else "The kata project whose issues this loop builds.", submit = function(ui, ev)
				submitSetup(ui, ev.key, p)
			end })
		kit.el(box, "outside", "p", { class = "rhd-what", text = "It also links slash commands into omp's prompts folder and adds the project to kata. Details: docs/files.md." })
		local actions = kit.el(box, "actions", "div", { class = "rhb-actions" })
		button(actions, "cancel", "Cancel", {}, function(ui, ev)
			close(ui, ev.key)
		end)
		button(actions, "go", "Set up", { variant = "primary", busy = busy }, function(ui, ev)
			submitSetup(ui, ev.key, p)
		end)
	end
	if busy then
		kit.el(box, "running", "div", { class = "rhd-what", role = "status", ["aria-busy"] = "true", text = "Running roundhouse init…" })
	elseif run and not run.error then
		local out = kit.el(box, "outcome", "div", { class = "rhf-outcome", role = "status" })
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
		local row = kit.el(out, "actions", "div", { class = "rhb-actions" })
		button(row, "dismiss", "Dismiss", {}, function(ui, ev)
			close(ui, ev.key)
		end)
	elseif err and not su then
		note(box, "error", `roundhouse init failed: {err}`, "error", true)
	end
end

-- ── Settings ───────────────────────────────────────────────────────────────────────────────────────────────────────
-- Roundhouse's own settings page (Global only: a project's is its Project pane's) is tern/ui/shared/settings.luau's.

function F.enterSettings(ui: PaneUI?, key: string, _dir: string?, quiet: boolean?)
	Settings.enter(ui, key, quiet)
end

function F.settingsPage(parent: any)
	Settings.draw(parent)
end

return F
