--!strict
-- The settings page both surfaces draw (a module of the `dashboard` entry, which draws Roundhouse's own settings, and of the
-- `project` entry, which draws one project's), with tern.kit's native controls (kit.field inputs, kit.select, kit.switch,
-- kit.tooltip) on what the host hands the entry: `settings`, the page it last read ({ page, busy, error, lead, disabled,
-- sections: [{ id, title, rows }] }, each row's control, warning and saving; tern/host/settings.luau). It writes nothing itself:
-- each change is data, a `pref` request as JSON ({ op, id?, value?, drafts? }) the surface's `send` hands to the host, which
-- checks it against the page as it is now and runs roundhouse's own `config` write in the right repo.
-- The surface hands S.init a ctx: st() (the host's `settings`), page() ("global" or the project's dir: a read of another page
-- isn't this page's), title() (the head's text), scope() (the line under it), send(ui, key, req), pending(target) (a request
-- of the dashboard's still on its way; nil in the pane, which has none), render(ui), back(ui)? (the pane's: a Back button
-- leads the head's row; the dashboard's page bar has its own).
-- Layout, top to bottom: the head (Back, cog, title, Reload), the scope line, the lead (the loop-restart notice, warning tone,
-- Applying's button inline), the filter, then the categories and rows; a row is two columns (name and fallback, then the
-- control) when the rows are wide, stacked when narrow (CSS container queries).
-- - Categories: the sections, each a category by its title, a project's `tasks` and its `task.<name>` sections as one Tasks;
--   Applying (what restarts the loop) is no category: its button sits inline at the end of the lead. Wide, a rail at the left; narrow, a select (both are drawn and
--   the block's width, a container query, shows one). Only the category chosen shows, and while the filter holds text every
--   section's matches, whatever the category.
-- - Filter: keeps the rows whose label, hint, id or current value contains the text (case-insensitive; 'No setting matches' when
--   none is; Esc clears it).
-- - Drafts: what's typed in a field is kept by row (drafts) from its first keystroke, so a model update never takes it back; a
--   submit sends it and keeps it until the host's answer shows it took (the row reads its value), or why not (the draft stays,
--   to fix). Revert and Esc drop it. Checks before sending, in place under the field with focus moved to it: a number that isn't
--   whole or is out of the row's range, a value past 4096 bytes. What the host refuses shows the same way.
-- - Inheritance: a row shows the value it falls back to (towerView's defaultLabel: Default or Global), as its field's placeholder
--   too, a Set here badge while its scope's file sets it, and Reset (back to that) then. A choice whose value its schema doesn't
--   list keeps it as an option, marked current.
-- All state is this instance's: drafts, errors, the filter, the category and the open tip (saved/restore keep what a reload keeps).
local kit = tern.kit

local S = {}
local ctx: any = nil

local VALUE = 4096 -- the host's bound
local UNSET = "\0unset" -- a choice's Not set (the menu's "" is a dismissal)

local drafts: { [string]: string } = {} -- row key ("pref:<id>") -> its text, as typed
local errs: { [string]: string } = {} -- row key -> why it can't be sent (this module's own check)
local sent: { [string]: any } = {} -- row key -> { value?, phase: "asked" | "running", clears?, fresh? }: a submit not yet answered
local seen: { [string]: string } = {} -- error source -> the error last drawn: a new one takes focus once
local focusField: string? = nil -- the row key to focus after this render
local focusKey: string? = nil
local confirmRow: string? = nil -- the task row whose Remove asks in place
local tipOpen: string? = nil -- the row whose hint shows
local filter = "" -- the filter's text
local cat = "" -- the category shown ("" until one is chosen: the first)

local encode = require("json").encode

local function trim(s: string): string
	return (string.match(s, "^%s*(.-)%s*$") :: string)
end

local function pending(target: string): boolean
	return ctx.pending ~= nil and ctx.pending(target)
end

-- The row with id in the page as the host last read it.
local function findRow(id: string): any
	local st = ctx.st()
	for _, s in (if type(st) == "table" then st.sections else {}) do
		for _, r in s.rows do
			if r.id == id then
				return r
			end
		end
	end
	return nil
end

local function base(id: string): string
	return string.match(id, "^([^@]+)@") or id
end

-- The error source's error, focusing field the first time this text is drawn.
local function noticed(source: string, text: string?, field: string?): string?
	if text and seen[source] ~= text and field then
		focusField = field
	end
	seen[source] = text
	return text
end

-- A labelled one-line field keyed fkey: its draft (else value), a hint under it, and its error (this module's check, else err)
-- as an alert it's described by. opts: { placeholder, disabled, hint, submit (↵), numeric, err }.
local function field(parent: any, key: string, fkey: string, label: string, value: string, opts: any): any
	local box = kit.el(parent, key, "div", { class = "rhf-field" })
	kit.el(box, "label", "span", { class = "rhf-label", text = label })
	local err = errs[fkey] or opts.err
	local input = kit.field(box, "input", { class = "rhf-input", value = drafts[fkey] or value, placeholder = opts.placeholder or "", ["aria-label"] = label,
		["aria-invalid"] = if err then "true" else nil, disabled = opts.disabled == true, inputmode = if opts.numeric then "numeric" else nil, on = {
			-- each keystroke draws again (the value isn't echoed back): Save and a cleared error follow the draft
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

-- A check failed: its why under fkey's field, which takes focus.
local function refuse(ui: PaneUI, fkey: string, why: string)
	errs[fkey], focusField = why, fkey
	ctx.render(ui)
end

local function send(ui: PaneUI, key: string, req: { [string]: any })
	ctx.send(ui, key, req)
end

-- ── state ───────────────────────────────────────────────────────────────────────────────────────────────────────────

function S.init(c: any)
	ctx = c
end

-- Before a render: what the host's answers settled. A write is asked, then running (saving), then done: a warning keeps its
-- draft, else the draft goes. Where the surface has no pending map, an asked write that never started (refused) is over after
-- the render that sent it.
function S.begin()
	focusKey = nil
	for k, s in table.clone(sent) do
		local id = string.match(k, "^pref:(.+)$")
		local r = id and findRow(id)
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
		elseif ctx.pending == nil then
			if s.fresh then
				s.fresh = nil
			else
				sent[k] = nil
			end
		end
	end
end

function S.focus(): string?
	local k = focusKey
	focusKey, focusField = nil, nil
	return k
end

function S.reset()
	table.clear(drafts)
	table.clear(errs)
	table.clear(sent)
	table.clear(seen)
	focusField, focusKey, confirmRow, tipOpen, filter, cat = nil, nil, nil, nil, "", ""
end

-- What a reload keeps: every row's draft (not one whose submit is on its way), the filter and the category.
function S.saved(): any
	local d = {}
	for k, t in drafts do
		if t ~= "" and not sent[k] then
			d[k] = t
		end
	end
	return { drafts = d, filter = filter, cat = cat }
end

-- Takes back what saved kept, each field only of its type; nothing is sent.
function S.restore(t: any)
	if type(t) ~= "table" then
		return
	end
	for k, x in (if type(t.drafts) == "table" then t.drafts else {}) do
		if type(k) == "string" and type(x) == "string" then
			drafts[k] = x
		end
	end
	filter = if type(t.filter) == "string" then t.filter else ""
	cat = if type(t.cat) == "string" then t.cat else ""
end

-- Opens the page: reads it (quiet: not, an entry point's go whose read the host asks itself: an update can't send).
function S.enter(ui: PaneUI?, key: string, quiet: boolean?)
	confirmRow = nil
	if not quiet and ui then
		send(ui, key, { op = "read", page = ctx.page() })
	end
end

-- ── rows ────────────────────────────────────────────────────────────────────────────────────────────────────────────

local function sendSet(ui: PaneUI, key: string, r: any, value: string)
	local k = "pref:" .. r.id
	sent[k] = { value = value, phase = "asked", fresh = true }
	send(ui, key, { op = "set", id = r.id, value = value })
	ctx.render(ui)
end

-- A text or number row's draft, checked, sent as its change; an unset field left empty stays unset (its placeholder is what
-- applies).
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

-- One row: its name (Set here while its scope's file sets it), its hint in a tooltip on ?, what it falls back to, its control,
-- Reset, and its warning or this module's check.
local function prefRow(list: any, r: any)
	local k = "pref:" .. r.id
	local c = r.control or {}
	local busy = busyRow(r)
	-- keyed by its key alone (its id less "@<page>"), its parts' names short: a project's dir or a long task name would run its
	-- node keys past Tern's 128 bytes (row and section keys past 48 bytes are cut to 41 by the kit)
	local row = kit.el(list, base(r.id), "div", { class = "rhf-row", role = "group", ["aria-label"] = r.label })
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
				local n = findRow(need)
				table.insert(missing, if n then n.label else need)
			end
		end
		local why = if type(r.disabled) == "string" then r.disabled elseif #missing > 0 then `Fill in {table.concat(missing, ", ")} first.` else nil
		local function act(ui: PaneUI, ev: PaneEvent)
			local d = {}
			for _, need in r.needs or {} do
				d[need] = trim(drafts["pref:" .. need] or "")
			end
			sent[k] = { phase = "asked", clears = r.needs, fresh = true }
			send(ui, ev.key, { op = "act", id = r.id, drafts = d })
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
			sent[k] = { phase = "asked", fresh = true }
			send(ui, ev.key, { op = "reset", id = r.id })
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

-- One section: its title over the rows of it that match q (all with ""); the number drawn.
local function drawSection(parent: any, s: any, q: string): number
	local kept = {}
	for _, r in s.rows do
		if q == "" or matches(r, q) then
			table.insert(kept, r)
		end
	end
	if #kept > 0 then
		local sec = kit.el(parent, base(s.id), "section", { class = "rhf-section", ["aria-label"] = s.title })
		kit.el(sec, "title", "h3", { class = "rhf-section-title", text = s.title })
		local list = kit.el(sec, "r", "div", { class = "rhf-rows" })
		for _, r in kept do
			prefRow(list, r)
		end
	end
	return #kept
end

-- The sections as categories (Tasks gathers a project's `tasks` and `task.<name>` sections; Applying is none: it's the lead's
-- rows), a section with no row left out: { { id, title, sections } }, and the Applying section.
local function categories(st: any): ({ any }, any)
	local cats, byId, applying = {}, {}, nil
	for _, s in st.sections do
		local b = base(s.id)
		if b == "applying" then
			applying = s
		elseif #s.rows > 0 then
			local id = if b == "tasks" or string.sub(b, 1, 5) == "task." then "tasks" else b
			local c = byId[id]
			if not c then
				c = { id = id, title = if id == "tasks" then "Tasks" else s.title, sections = {} }
				byId[id] = c
				table.insert(cats, c)
			end
			table.insert(c.sections, s)
		end
	end
	return cats, applying
end

-- The page, in parent: its head (the cog, the title, Reload), what the read says, the filter, the categories and the rows.
function S.draw(parent: any)
	local st = ctx.st()
	local page = ctx.page()
	local box = kit.el(parent, "set", "section", { class = "rhf-form rhf-set", ["aria-label"] = ctx.title() })
	local head = kit.el(box, "head", "div", { class = "rhd-actions rhf-head" })
	if ctx.back then
		button(head, "back", "Back", {}, function(ui, _ev)
			ctx.back(ui)
		end)
	end
	kit.glyph(head, "ico", "gear", "rhf-ico")
	kit.el(head, "title", "h2", { class = "rhf-title", text = ctx.title() })
	local reading = (type(st) == "table" and st.busy and st.page == page) or pending("pref:" .. page)
	button(head, "reload", "Reload", { busy = reading }, function(ui, ev)
		S.enter(ui, ev.key)
		ctx.render(ui)
	end)
	if type(st) ~= "table" or st.page ~= page or (st.busy and #(st.sections or {}) == 0 and not st.error) then
		local actions = kit.empty(box, "unread", {}, "Reading the settings…", "Roundhouse reads them with roundhouse config view.", "repeat")
		button(actions, "read", "Read them", { busy = reading }, function(ui, ev)
			S.enter(ui, ev.key)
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
	kit.el(box, "scope", "p", { class = "rhd-what rhf-scope", text = ctx.scope() })
	local cats, applying = categories(st)
	-- the lead, in the warning tone, with Applying's button (Restart loop, Restart all) inline at its end
	if st.lead or applying then
		local lead = kit.el(box, "lead", "div", { class = "rhf-lead", role = "status", ["data-tone"] = "warning" })
		kit.el(lead, "text", "span", { text = st.lead or "" })
		for _, r in (if applying then applying.rows else {}) do
			local k = "pref:" .. r.id
			local c = r.control or {}
			local warn = noticed("pref " .. r.id, r.warning, k)
			button(lead, "act", c.label or r.label, { busy = busyRow(r), why = if type(r.disabled) == "string" then r.disabled else nil, title = r.hint }, function(ui, ev)
				sent[k] = { phase = "asked", fresh = true }
				send(ui, ev.key, { op = "act", id = r.id, drafts = {} })
				ctx.render(ui)
			end)
			if warn then
				kit.el(lead, "warning", "span", { class = "rhd-fail", role = "alert", text = warn })
			end
		end
	end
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
	local cur = cats[1]
	for _, c in cats do
		if c.id == cat then
			cur = c
		end
	end
	local body = kit.el(box, "body", "div", { class = "rhf-set-body", ["data-filtering"] = if q ~= "" then "true" else nil })
	if q == "" and cur and #cats > 1 then
		-- the rail and the select say the same; the block's width (a container query) shows one
		local rail = kit.el(body, "cats", "nav", { class = "rhf-cats", ["aria-label"] = "Categories" })
		local opts = {}
		for _, c in cats do
			table.insert(opts, { id = c.id, label = c.title })
			kit.button(rail, c.id, { class = "rhf-cat", ["aria-current"] = if c == cur then "true" else nil, on = {
				click = function(ui: PaneUI, _ev: PaneEvent)
					cat = c.id
					ctx.render(ui)
				end,
			} }, nil, c.title)
		end
		kit.select(body, "cat", { class = "rhf-select rhf-cat-select", ["aria-label"] = "Category" }, opts, cur.id, function(ui: PaneUI, id: string, _ev: PaneEvent)
			cat = id
			ctx.render(ui)
		end)
	end
	local main = kit.el(body, "main", "div", { class = "rhf-set-main" })
	local shown = 0
	for _, c in cats do
		if q ~= "" or c == cur then
			for _, s in c.sections do
				shown += drawSection(main, s, q)
			end
		end
	end
	if shown == 0 and q ~= "" then
		note(main, "none", "No setting matches", nil)
	end
end

return S
