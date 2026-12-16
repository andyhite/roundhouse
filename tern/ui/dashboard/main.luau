--!strict
-- The `dashboard` UI entry: the `roundhouse.loops` block's UI, drawn with tern.kit's keyed view from the model the host
-- half builds (tern/host/dashboard.luau): { v (the protocol version: any other than PROTOCOL below draws only a notice and
-- sends nothing), rev, state = "live" | "stale" | "missing", age (a stale one's), shell (towerView's bounded `shell`), work
-- (roundhouse's host half's: busy, failed, all, slots, preview; tern/host/shell.luau), pending ({ [dir or "*"]: act }: requests
-- handed over and not yet seen there), issues (on a project's Issues or Board tab: { dir, view, detail }, issues.luau's
-- and board.luau's), sessions (on its Sessions tab: { dir, view, acts }, sessions.luau's), feed (on its Feed tab:
-- { dir, view, stale }, feed.luau's), needs (on a Needs you page: { scope, view }, needs.luau's),
-- nav (the saved navigation, at mount only), go (an entry point's navigation, followed once per seq) }).
-- It reads nothing and runs nothing; what it sends is data the host checks:
-- - nav "<rail>\n<tab>\n<entry>": where it is now (the rail's share in basis points, the project page's tab, the entry:
--   overview, needs or a project's dir), sent on each move, for the host to keep for the next mount (any window's);
-- - open "<rev>\n<kind>\n<value>": a press on something Roundhouse lists (kind project or item);
-- - retry "<rev>": Retry, on an offline, stale or failing answer;
-- - acts "<JSON>": { [id]: { ev, value } } for the ids among show-tab, open-evidence, open-issue and retry that act on the
--   current selection, each the send its key or button makes; sent after an event, when that changed (never from mount or update);
-- - act "<rev>\n<kind>\n<dir>\n<arg>": a loop control, asked first here where it asks (kind ctl: arg pause, resume,
--   restart, unwant or a Stop choice, stop-now or stop; all: dir "", arg start, restart, update or a Stop all choice;
--   start: arg the slot count; retry-start; slots: arg a running loop's new count);
-- - preview "<dir>\n<slots>": what dir's loop would launch with slots, "" for none: an open Start or Slots panel's
--   read-only preview, asked again on each step (a running loop's follows it: tern/host/shell.luau).
-- - the Issues and Board tabs' and their issue sheet's (issues.luau, board.luau, issue-sheet.luau: the host's
--   issueEvent), the Sessions tab's and its session inspector's (sessions.luau, session-sheet.luau: the host's
--   sessionEvent), and the Needs you inbox's need (needs.luau: the host's needEvent).
-- rev is the model's it was pressed on: the host refuses an open, retry or act from a model it has since replaced.
-- What it draws: a head (Roundhouse, the freshness badge, the head's meta and its updated line, the narrow layout's jump
-- menu), a banner for a stale or failing answer (with Retry), then the rail (Overview, Needs you and each
-- project with its busy/slots · state, needs-you count and tone, as the dashboard's) beside the selected entry's page, a
-- divider between them that a drag resizes (kit split), and the dock (towerView's bar). The pages: the Overview (its tiles,
-- the all-actions: Start all, Restart all and Stop all…, the update notice with its Restart, the last all-action's
-- failures by project with Dismiss, then a card per project: its fold toggle and head (name, state, needs, update; a
-- press opens its page), then, unless folded (a card with no loop and no session starts folded), its facts (slots,
-- main, queue, check, waiting, update), its controls and its running sessions); Needs you (every project's inbox,
-- needs.luau); a project's (its head with its controls, its tiles, then its tabs: Sessions by sessions.luau with the
-- session inspector, Needs you by needs.luau (its own items), Issues by issues.luau and Board by board.luau, each with
-- the issue sheet, Feed by feed.luau (an entry's issue opens it on the Issues tab: selected, its sheet open, as the
-- tree's press does)). No answer yet: an offline state with Retry; no project listed: an
-- empty state. Below 640 px (a container query, dashboard.css) the rail and the divider give way to the head's jump menu.
-- A project's controls are its towerView buttons: Start opens a panel (a slot stepper from the count its last start
-- kept, Start loop, Cancel, and under them the read-only preview), Stop asks in a strip in place (its choices, Stop now
-- first and focused, each saying what it does, and Cancel; Esc cancels), Slots… (a running loop's) opens its Slots panel
-- (stepper, Apply while it differs from the loop's count, Revert, Close, the preview), Set up and Add open its page in the
-- dashboard, the rest send at once. Stop all asks the same way. While a control runs on a project (work.busy or pending)
-- its button reads busy and the others are disabled; a press drawn before that sends nothing. A refresh keeps an open
-- strip while what it asks is still offered, else closes it saying so; a panel whose control went closes. Cancel, Close,
-- Revert, a fold and a step send nothing but the dry-run preview's own ask, which runs nothing.
-- Keys: ↑/↓, Home and End move between rail entries, ↵ or Space opens one (focus stays there); ←/→ move between tabs and
-- [ and ] switch tabs from anywhere in the page. On mount, focus goes to the selected entry's rail button.
-- The rail ends with Add project and Settings, and the Overview's head has Add project, as the dashboard's: their pages,
-- a project page's management row (Sync now, Set up, Move up and down, Settings, Remove) and an unlisted loop's Add are
-- forms.luau's (its header says what they send: proj and pref, JSON a form's request, which the host checks against
-- the file as it is now rather than the rev).
local kit = tern.kit
local PROTOCOL = 1 -- the model's `v` this UI speaks (tern/host/dashboard.luau's); any other draws only a notice
local json = require("json")

-- The page modules load on first use, not with the entry: Tern loads a UI entry and every module it requires under one
-- 50 ms budget, and with them all this bundle went past it under load (the mount then fails with "error converting Lua
-- nil to table"). Each is a stand-in with the members this file calls (the bundle has no setmetatable): until its module
-- loads, what init and restore hand it are held (init's given it first as it loads, restore's after) and saved gives the
-- latter back, reset drops it, begin does nothing, and focus and reveal have nothing to give; loading one first loads
-- the modules it requires (deps), so a restore reaches the copy they use.
local function lazy(name: string, members: { string }, deps: { any }?): any
	local m: any = nil
	local held: any = nil
	local ctx: any = nil
	local proxy: any = {}
	function proxy.load(): any
		if not m then
			for _, d in deps or {} do
				d.load()
			end
			m = require(name)
			if ctx ~= nil then
				m.init(ctx)
			end
			if held ~= nil then
				m.restore(held)
				held = nil
			end
		end
		return m
	end
	local idle = {
		init = function(c: any)
			ctx = c
		end,
		saved = function(): any
			return held
		end,
		restore = function(t: any)
			held = t
		end,
		reset = function()
			held = nil
		end,
		begin = function() end,
		focus = function(): any
			return nil
		end,
		reveal = function(): any
			return nil
		end,
	}
	for _, k in members do
		proxy[k] = function(...): any
			if m == nil and idle[k] then
				return idle[k](...)
			end
			return proxy.load()[k](...)
		end
	end
	return proxy
end
local IssueSheet = lazy("issue-sheet", { "saved", "restore" })
local SessionSheet = lazy("session-sheet", { "saved", "restore" })
local Issues = lazy("issues", { "draw", "ui", "saved", "restore", "acts" }, { IssueSheet })
local Board = lazy("board", { "draw", "reveal", "reset", "acts" }, { Issues, IssueSheet })
local Sessions = lazy("sessions", { "draw", "ui", "saved", "restore", "reset", "acts" }, { SessionSheet })
local Feed = lazy("feed", { "draw", "saved", "restore", "reset" })
local Needs = lazy("needs", { "draw", "ui", "saved", "restore", "reset", "acts" })
local forms = lazy("forms", { "init", "begin", "focus", "saved", "restore", "reset", "enterSettings", "enterAdd", "openSetup", "addListed",
	"manage", "addPage", "settingsPage" })

local view = kit.view()
local model: any = nil
local nav = { entry = "overview", tab = "sessions", rail = 2400 }
local help: { from: string? }? = nil -- the open keys help (from: what had focus before it opened)
local rails: { string } = {} -- the rail buttons' keys in order, for ↑/↓
local railKey: { [string]: string } = {} -- entry id -> its rail button's key
local tabKeys: { string } = {} -- the shown tabs' button keys, for ←/→
local at: string? = nil -- the focused rail button's key
local RAIL_MIN, RAIL_MAX = 1200, 5000
local confirm: any = nil -- the open confirm strip: { target (a dir, or "*" for Stop all), act (the button's) }
local starts: { [string]: number } = {} -- each open Start panel's slot count, by dir
local drafts: { [string]: number } = {} -- each open Slots panel's count, by dir
local folds: { [string]: boolean } = {} -- a card folded (true) or unfolded (false) by hand, by dir
local notes: { [string]: string } = {} -- why a strip closed by itself, by target, until the next press there
local dismissed: string? = nil -- the all-action failures Dismiss hid (their JSON), until they change
local want: string? = nil -- what takes focus after this render: "confirm" (the strip's default) or "<target>\n<act>" (a button)
local wantKey: string? = nil

local function project(dir: string): any
	for _, p in (if model and model.shell then model.shell.projects else {}) do
		if p.dir == dir then
			return p
		end
	end
	return nil
end

local function plural(n: number, one: string, many: string?): string
	return `{n} {if n == 1 then one else many or one .. "s"}`
end

local function join(parts: { string? }): string
	local out = {}
	for _, p in parts do
		if p and p ~= "" then
			table.insert(out, p)
		end
	end
	return table.concat(out, " · ")
end

local function sendNav(ui: PaneUI, key: string)
	ui.send(key, "nav", `{nav.rail}\n{nav.tab}\n{nav.entry}`)
end

local function sendOpen(ui: PaneUI, key: string, kind: string, value: string)
	ui.send(key, "open", `{model.rev}\n{kind}\n{value}`)
end

local function sendAct(ui: PaneUI, key: string, kind: string, dir: string, arg: string)
	ui.send(key, "act", `{model.rev}\n{kind}\n{dir}\n{arg}`)
end

-- shortcut: a step sends its preview at once (no debounce: the fake SDK has no ui.after), so quick steps each start a dry
-- run whose answer only the last keeps; debounce with ui.after once the fake has it.
local function sendPreview(ui: PaneUI, key: string, dir: string?, slots: number?)
	ui.send(key, "preview", if dir and slots then `{dir}\n{slots}` else "")
end

local function work(): any
	return (model and model.work) or {}
end

-- The control running on target (a dir, or "*"), as the host half reports it or a press here is on its way.
local function busyOf(target: string): string?
	local w = work()
	return (type(w.busy) == "table" and w.busy[target]) or (model and model.pending and model.pending[target]) or nil
end

-- The rail's entries: { id, label, detail?, value?, tone? }.
local function entries(): { any }
	local s = model.shell
	local list = {
		{ id = "overview", label = "Overview" },
		{ id = "needs", label = "Needs you", value = if s.totals.needs > 0 then tostring(s.totals.needs) else nil, tone = if s.totals.needs > 0 then "warning" else nil },
	}
	for _, p in s.projects do
		table.insert(list, { id = p.dir, label = p.name, detail = p.detail, value = if p.needs > 0 then tostring(p.needs) else nil, tone = p.tone })
	end
	table.insert(list, { id = "add", label = "Add project" })
	table.insert(list, { id = "settings", label = "Settings" })
	return list
end

local function labelOf(id: string): string
	for _, e in entries() do
		if e.id == id then
			return e.label
		end
	end
	return "Overview"
end

local render: (ui: PaneUI) -> ()

-- Opens entry `id`: a project opens on the tab it was on, else Sessions; Add project asks for its choices and Settings
-- reads its page.
local function go(ui: PaneUI, key: string, id: string)
	if id ~= nav.entry then
		nav.entry = id
		local p = project(id)
		if p then
			local known = false
			for _, t in p.tabs do
				known = known or t.id == nav.tab
			end
			nav.tab = if known then nav.tab else (p.tabs[1] and p.tabs[1].id or "sessions")
		elseif id == "settings" then
			forms.enterSettings(ui, key, nil)
		end
		sendNav(ui, key)
	end
	if id == "add" then
		forms.enterAdd(ui, key)
	end
	render(ui)
end

-- A row: a button whose press sends open <kind> <value>; its first line `head` parts ({ text, class } or { text, "badge",
-- tone }), its second `sub` (muted). The sidebar's row classes.
local function row(list: any, key: string, kind: string, value: string, head: { { any } }, sub: string)
	local r = kit.el(list, key, "div", { class = "rhs-row", role = "listitem" })
	local b = kit.el(r, "go", "button", { class = "rhs-go", type = "button", title = sub, on = {
		click = function(ui: PaneUI, ev: PaneEvent)
			sendOpen(ui, ev.key, kind, value)
		end,
	} })
	local line = kit.el(b, "head", "span", { class = "rhs-line" })
	for i, p in head do
		if p[2] == "badge" then
			kit.badge(line, i, p[1], p[3])
		else
			kit.el(line, i, "span", { class = p[2], text = p[1] })
		end
	end
	kit.el(b, "sub", "span", { class = "rhs-sub", text = sub })
end

local function tiles(root: any, list: { any }?)
	if not list then
		return
	end
	local box = kit.el(root, "tiles", "div", { class = "rhd-tiles" })
	for i, t in list do
		local tile = kit.el(box, i, "div", { class = "rhd-tile", ["data-tone"] = t.tone })
		kit.el(tile, "label", "span", { class = "rhd-tile-label", text = t.label })
		kit.el(tile, "value", "span", { class = "rhd-tile-value", text = t.value })
		if t.sub and t.sub ~= "" then
			kit.el(tile, "sub", "span", { class = "rhd-tile-sub", text = t.sub })
		end
	end
end

local function sessionRows(list: any, sessions: { any }, project: string?)
	for _, x in sessions do
		row(list, x.id, "item", x.id, { { x.state, "badge", x.tone }, { x.issue, "rhs-id" }, { x.title, "rhs-label" } }, join({ project, x.role }))
	end
end

local ICONS = { start = "play", ["retry-start"] = "repeat", setup = "wrench", add = "plus", pause = "pause", resume = "play", restart = "repeat", stop = "stop", update = "repeat", slots = "check", ["slots-open"] = "sliders" }

-- A control button: busy while its own control runs, disabled (saying why) while another runs on its target; `want`
-- names it "<target>\n<act>" to take focus after the render.
local function control(parent: any, key: string, target: string, act: string, label: string, opts: any, click: (ui: PaneUI, ev: PaneEvent) -> ())
	local running = busyOf(target)
	local mine = running ~= nil and (running == act or (act == "stop" and running == "stop-now"))
	local why = if opts.none then opts.none elseif running and not mine then "A change is running" else nil
	local b = kit.button(parent, key, { class = "rhd-button", ["data-variant"] = opts.variant, ["aria-busy"] = if mine then "true" else nil,
		disabled = mine or why ~= nil, title = why, on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				if busyOf(target) == nil and not opts.none then -- Tern sends nothing for a disabled button; one drawn before it was sends nothing either
					click(ui, ev)
				end
			end,
		} }, ICONS[act], if mine then `{label}…` else label)
	if want == `{target}\n{act}` then
		wantKey = b.key
	end
end

-- The open strip's question: for target "*" Stop all's, else the project's button act's confirm; nil once it's not offered.
local function asked(target: string, act: string): any
	if target == "*" then
		local stop = model.shell.all and model.shell.all.stop
		return if stop and stop.count > 0 then stop.confirm else nil
	end
	for _, b in (project(target) or {}).buttons or {} do
		if b.act == act and b.confirm then
			return b.confirm
		end
	end
	return nil
end

-- The confirm strip in place: its question, how many run, each choice and what it does, Cancel and the choices (the
-- first, Stop now, focused as it opens). Esc cancels; Cancel sends nothing.
local function confirmStrip(parent: any, target: string, c: any)
	local strip = kit.el(parent, "confirm", "div", { class = "rhd-confirm", role = "alertdialog", ["aria-label"] = c.head, keys = { escape = "cancel" }, on = {
		shortcut = function(ui: PaneUI, _ev: PaneEvent)
			confirm, want = nil, `{target}\nstop`
			render(ui)
		end,
	} })
	kit.el(strip, "head", "div", { class = "rhd-confirm-head", text = c.head })
	kit.el(strip, "lead", "div", { class = "rhd-what", text = c.lead })
	for _, x in c.choices do
		local line = kit.el(strip, "what " .. x.act, "div", { class = "rhd-choice" })
		kit.el(line, "label", "span", { class = "rhd-choice-label", text = x.label })
		kit.el(line, "what", "span", { class = "rhd-what", text = x.what })
	end
	local row = kit.el(strip, "actions", "div", { class = "rhd-actions" })
	kit.button(row, "cancel", { class = "rhd-button", on = {
		click = function(ui: PaneUI, _ev: PaneEvent)
			confirm, want = nil, `{target}\nstop`
			render(ui)
		end,
	} }, nil, "Cancel")
	for i, x in c.choices do
		local b = kit.button(row, x.act, { class = "rhd-button", ["data-variant"] = if x.danger then "danger" else nil, on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				confirm = nil
				if target == "*" then
					sendAct(ui, ev.key, "all", "", x.act)
				else
					sendAct(ui, ev.key, "ctl", target, x.act)
				end
				render(ui)
			end,
		} }, nil, x.label)
		if i == 1 and want == "confirm" then
			wantKey = b.key
		end
	end
end

-- What the open panel's preview says: the host's answer for this dir and count, else that it's being worked out.
local function previewLines(parent: any, dir: string, n: number)
	local box = kit.el(parent, "preview", "div", { class = "rhd-preview", role = "status" })
	local pv = work().preview
	if not (pv and pv.dir == dir and pv.slots == n) then
		kit.el(box, "wait", "div", { class = "rhd-what", text = "Working out what it would launch…" })
		return
	elseif pv.error then
		kit.el(box, "error", "div", { class = "rhd-fail", text = `Can't tell what it would launch: {pv.error}` })
		return
	elseif not pv.plan then
		kit.el(box, "wait", "div", { class = "rhd-what", text = "Working out what it would launch…" })
		return
	end
	local p = pv.plan
	if p.paused then
		kit.el(box, "paused", "div", { class = "rhd-fail", ["data-tone"] = "warning", text = "The loop is paused: it launches nothing until it's resumed." })
	end
	local inUse = if p.inUse > 0 then `, {p.inUse} in use` else ""
	kit.el(box, "head", "div", { text = if #p.launch > 0 then `With {p.slots} slots{inUse} it would launch now:` else `With {p.slots} slots{inUse} it would launch nothing now.` })
	local function list(key: string, rows: { any }, line: (x: any) -> { { string } })
		local l = kit.el(box, key, "ul", { class = "rhd-plan" })
		for i, x in rows do
			local li = kit.el(l, i, "li", {})
			for j, part in line(x) do
				kit.el(li, j, "span", { class = part[2], text = part[1] })
			end
		end
	end
	list("launch", p.launch, function(x)
		return { { x.role or "", "rhd-what" }, { x.id or "", "rhs-id" }, { x.title or "", "rhs-label" } }
	end)
	if #p.skipped > 0 then
		kit.el(box, "skipped-head", "div", { text = "Skipped:" })
		list("skipped", p.skipped, function(x)
			return { { x.id or "", "rhs-id" }, { x.why or "", "rhd-what" } }
		end)
	end
	if p.more > 0 then
		kit.el(box, "more", "div", { class = "rhs-more", text = `{p.more} more not shown` })
	end
	if pv.busy then
		kit.el(box, "updating", "div", { class = "rhd-what", text = "Updating…" })
	end
end

-- A slot stepper: its label, − and + (− disabled at 1) and the count; a step only changes the panel's count (and asks
-- its preview again).
local function stepper(parent: any, n: number, step: (ui: PaneUI, ev: PaneEvent, by: number) -> ())
	local row = kit.el(parent, "stepper", "div", { class = "rhd-stepper", role = "group", ["aria-label"] = "Slots" })
	kit.el(row, "label", "span", { class = "rhd-fact-label", text = "Slots" })
	kit.button(row, "dec", { class = "rhd-step", ["aria-label"] = "Fewer slots", disabled = n <= 1, on = {
		click = function(ui: PaneUI, ev: PaneEvent)
			if n > 1 then
				step(ui, ev, -1)
			end
		end,
	} }, nil, "−")
	kit.el(row, "value", "span", { class = "rhd-step-value", ["aria-live"] = "polite", text = tostring(n) })
	kit.button(row, "inc", { class = "rhd-step", ["aria-label"] = "More slots", on = {
		click = function(ui: PaneUI, ev: PaneEvent)
			step(ui, ev, 1)
		end,
	} }, nil, "+")
end

-- The Start panel: the slot count (from what the project's last start kept), Start loop, Cancel, and the preview. Esc
-- closes it, as Cancel does.
local function startPanel(parent: any, p: any)
	local dir = p.dir
	local close = function(ui: PaneUI, ev: PaneEvent)
		starts[dir], want = nil, `{dir}\nstart`
		sendPreview(ui, ev.key)
		render(ui)
	end
	local panel = kit.el(parent, "start", "div", { class = "rhd-panel", role = "group", ["aria-label"] = `Start {p.name}`, keys = { escape = "close" }, on = { shortcut = close } })
	local n = starts[dir]
	stepper(panel, n, function(ui, ev, by)
		starts[dir] = n + by
		sendPreview(ui, ev.key, dir, starts[dir])
		render(ui)
	end)
	local row = kit.el(panel, "actions", "div", { class = "rhd-actions" })
	control(row, "go", dir, "start", "Start loop", { variant = "primary" }, function(ui, ev)
		starts[dir] = nil
		sendAct(ui, ev.key, "start", dir, tostring(n))
		sendPreview(ui, ev.key)
		render(ui)
	end)
	kit.button(row, "cancel", { class = "rhd-button", on = { click = close } }, nil, "Cancel")
	previewLines(panel, dir, n)
end

-- A running loop's Slots panel: the count it runs, which only the stepper changes; Apply (`roundhouse --slots N`, while it
-- differs), Revert (back to the loop's), Close (Esc too), and the preview at the panel's count.
local function slotsPanel(parent: any, p: any)
	local dir, live = p.dir, p.live
	local n = drafts[dir]
	local close = function(ui: PaneUI, ev: PaneEvent)
		drafts[dir], want = nil, `{dir}\nslots`
		sendPreview(ui, ev.key)
		render(ui)
	end
	local panel = kit.el(parent, "slots", "div", { class = "rhd-panel", role = "group", ["aria-label"] = `{p.name}'s slots`, keys = { escape = "close" }, on = { shortcut = close } })
	stepper(panel, n, function(ui, ev, by)
		drafts[dir] = n + by
		sendPreview(ui, ev.key, dir, drafts[dir])
		render(ui)
	end)
	local row = kit.el(panel, "actions", "div", { class = "rhd-actions" })
	control(row, "apply", dir, "slots", "Apply", { variant = "primary", none = if n == live.slots then `The loop already runs {live.slots} slots` else nil }, function(ui, ev)
		sendAct(ui, ev.key, "slots", dir, tostring(n))
		render(ui)
	end)
	if n ~= live.slots then
		kit.button(row, "revert", { class = "rhd-button", on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				drafts[dir] = live.slots
				sendPreview(ui, ev.key, dir, live.slots)
				render(ui)
			end,
		} }, nil, "Revert")
	end
	kit.button(row, "close", { class = "rhd-button", on = { click = close } }, nil, "Close")
	previewLines(panel, dir, n)
end

local SLOTS = { act = "slots-open", label = "Slots…" }

-- What pressing button b on p's controls does (the card's, its page's and its menu's alike): Stop asks in a strip, Start
-- and Slots… open their panels, Set up and Add go to their forms, the rest send at once.
local function press(ui: PaneUI, key: string, p: any, b: any)
	local dir = p.dir
	notes[dir] = nil
	if b.act == "slots-open" then
		drafts[dir] = p.live.slots
		sendPreview(ui, key, dir, p.live.slots)
	elseif b.confirm then
		confirm, want = { target = dir, act = b.act }, "confirm"
	elseif b.act == "start" then
		local kept = work().slots
		starts[dir] = (type(kept) == "table" and kept[dir]) or 2
		sendPreview(ui, key, dir, starts[dir])
	elseif b.act == "setup" then
		forms.openSetup(dir) -- its panel, on the project's page
		go(ui, key, dir)
		return
	elseif b.act == "add" then
		forms.addListed(ui, key, dir)
		return
	elseif b.act == "retry-start" then
		sendAct(ui, key, "retry-start", dir, "")
	else
		sendAct(ui, key, "ctl", dir, b.act)
	end
	render(ui)
end

-- p's buttons as the controls draw them: towerView's, then Slots… for a running loop.
local function buttonsOf(p: any): { any }
	local list = {}
	for _, b in p.buttons or {} do
		table.insert(list, b)
	end
	if p.live then
		table.insert(list, SLOTS)
	end
	return list
end

-- Keys p (Pause, or Resume as the project offers it) and s (Stop…) on a card or a project's page: the button's press, or
-- nothing when it isn't offered or another control runs.
local function hotkey(ui: PaneUI, ev: PaneEvent, p: any)
	if busyOf(p.dir) then
		return
	end
	for _, b in p.buttons or {} do
		local wanted = if ev.value == "stop" then b.act == "stop" else (b.act == "pause" or b.act == "resume")
		if wanted then
			press(ui, ev.key, p, b)
			return
		end
	end
end

-- Right-click on a card's head or a project's rail entry: its page, then each control, disabled saying why while another
-- runs on it. Adds contextmenu and menu to `on`.
local function cardMenu(p: any, on: any): any
	on.contextmenu = function(ui: PaneUI, ev: PaneEvent)
		local running = busyOf(p.dir)
		local rows: { any } = { { id = "open", label = "Open" } }
		for _, b in buttonsOf(p) do
			local label = if b.confirm then `{b.label}…` else b.label
			table.insert(rows, { id = b.act, label = if running then `{label} (a change is running)` else label, disabled = running ~= nil, destructive = b.act == "stop" or nil })
		end
		ui.menu(ev.key, rows, { x = ev.clientX, y = ev.clientY })
	end
	on.menu = function(ui: PaneUI, ev: PaneEvent)
		local now = project(p.dir)
		if ev.value == "" or not now then
			return
		elseif ev.value == "open" then
			go(ui, ev.key, now.dir)
			return
		elseif busyOf(now.dir) then
			return
		end
		for _, b in buttonsOf(now) do
			if b.act == ev.value then
				press(ui, ev.key, now, b)
				return
			end
		end
	end
	return on
end

-- The `?` help: what keys act on the page shown, one table per page so the list is in one place. Each row is
-- { keys, what }, taken from the modules' own `keys` maps.
local HELP = {
	rail = { title = "Rail", { "↑ ↓ Home End", "Move between entries" }, { "↵ Space", "Open the entry" }, { "?", "Show or hide these keys" } },
	tabs = { title = "Tabs", { "← →", "Move between tabs (focus on a tab)" }, { "[ ]", "Previous or next tab, from anywhere" } },
	overview = { title = "Overview", { "p", "Pause or Resume the focused card's loop" }, { "s", "Stop… the focused card's loop" }, { "Right-click", "A card's head or a project's rail entry: its actions" } },
	project = { title = "Project", { "p", "Pause or Resume its loop" }, { "s", "Stop… its loop" }, { "Right-click", "Its rail entry: its actions" } },
	sessions = { title = "Sessions", { "↑ ↓ Home End", "Move between sessions" }, { "← →", "Newer or older session" }, { "↵", "Open the session" }, { "e", "Evidence" }, { "t", "Show its tab" }, { "Right-click", "A session's actions" } },
	issues = { title = "Issues", { "/", "Search" }, { "↑ ↓ Home End", "Move between issues" }, { "← →", "Fold or unfold" }, { "↵", "Open the issue" }, { "e", "Evidence" }, { "i", "Open the issue's page" }, { "Right-click", "An issue's actions" } },
	board = { title = "Board", { "↑ ↓ ← → Home End", "Move between cards" }, { "↵", "Open the card" }, { "e", "Evidence" }, { "i", "Open the issue's page" }, { "Right-click", "A card's actions" } },
	feed = { title = "Feed", { "/", "Search" }, { "↑ ↓ Home End", "Move between entries" }, { "→", "Show more" }, { "↵", "Open the entry's issue" } },
	needs = { title = "Needs you", { "↑ ↓ Home End", "Move between items" }, { "↵", "Open the item" }, { "e", "Evidence" }, { "t", "Show its tab" }, { "i", "Open the issue's page" }, { "⌘↵", "Send the reply" }, { "⌥← ⌥→", "Move the divider" }, { "Right-click", "An item's actions" } },
	settings = { title = "Settings", { "Esc", "In the filter: clear it" } },
}

-- The tables that apply to the page shown.
local function helpPages(): { any }
	local list = { HELP.rail }
	if project(nav.entry) then
		table.insert(list, HELP.tabs)
		table.insert(list, HELP.project)
		table.insert(list, HELP[nav.tab])
	elseif nav.entry == "needs" then
		table.insert(list, HELP.needs)
	elseif nav.entry == "overview" then
		table.insert(list, HELP.overview)
	elseif nav.entry == "settings" then
		table.insert(list, HELP.settings)
	end
	return list
end

-- Opens the help (remembering what had focus: Esc gives it back) or closes it.
local function toggleHelp(ui: PaneUI, ev: PaneEvent)
	local back = if help then help.from else ev.target
	help = if help then nil else { from = back }
	want = if help then "help" else nil
	render(ui)
	if not help and back then
		ui.focus(back)
	end
end

local function helpPanel(root: any)
	local panel = kit.el(root, "keys", "div", { class = "rhd-help", role = "dialog", ["aria-label"] = "Keys", keys = { escape = "help" }, on = {
		shortcut = function(ui: PaneUI, ev: PaneEvent)
			toggleHelp(ui, ev)
		end,
	} })
	local head = kit.el(panel, "head", "div", { class = "rhd-help-head" })
	kit.el(head, "title", "span", { class = "rhd-confirm-head", text = "Keys" })
	local close = kit.button(head, "close", { class = "rhd-button", on = {
		click = function(ui: PaneUI, ev: PaneEvent)
			toggleHelp(ui, ev)
		end,
	} }, nil, "Close")
	if want == "help" then
		wantKey = close.key
	end
	for i, page in helpPages() do
		local sec = kit.el(panel, i, "div", { class = "rhd-help-section", role = "group", ["aria-label"] = page.title })
		kit.el(sec, "title", "div", { class = "rhd-help-title", text = page.title })
		for j, r in ipairs(page) do
			local line = kit.el(sec, j, "div", { class = "rhd-help-row" })
			kit.el(line, "keys", "kbd", { class = "rhd-help-keys", text = r[1] })
			kit.el(line, "what", "span", { class = "rhd-what", text = r[2] })
		end
	end
end

-- A project's controls (its towerView buttons, and Slots… for a running loop), then what's open under them (Stop's strip,
-- the Start or Slots panel) and why the last one failed or a strip closed by itself.
local function controls(parent: any, p: any)
	local dir = p.dir
	local box = kit.el(parent, "controls", "div", { class = "rhd-controls" })
	local row = kit.el(box, "buttons", "div", { class = "rhd-actions", role = "toolbar", ["aria-label"] = `{p.name}'s loop` })
	for _, b in p.buttons or {} do
		control(row, b.act, dir, b.act, if b.confirm then `{b.label}…` else b.label, { variant = b.variant }, function(ui, ev)
			press(ui, ev.key, p, b)
		end)
	end
	if p.live then
		control(row, "slots", dir, "slots-open", SLOTS.label, {}, function(ui, ev)
			press(ui, ev.key, p, SLOTS)
		end)
	end
	if confirm and confirm.target == dir then
		confirmStrip(box, dir, asked(dir, confirm.act))
	elseif starts[dir] then
		startPanel(box, p)
	elseif drafts[dir] and p.live then
		slotsPanel(box, p)
	end
	local failed = work().failed
	if type(failed) == "table" and failed[dir] then
		kit.el(box, "failed", "div", { class = "rhd-fail", role = "alert", text = failed[dir] })
	end
	if notes[dir] then
		kit.el(box, "note", "div", { class = "rhd-what", role = "status", text = notes[dir] })
	end
end

-- The Overview's all-actions: Start all, Restart all and Stop all… (each disabled, saying why, when it applies to none),
-- then Add project, the update notice and the last all-action's failures by project.
local function allActions(page: any)
	local all = model.shell.all
	if not all then
		return
	end
	local box = kit.el(page, "all", "div", { class = "rhd-controls" })
	local row = kit.el(box, "buttons", "div", { class = "rhd-actions", role = "toolbar", ["aria-label"] = "All projects" })
	local function each(act: string, a: any)
		control(row, act, "*", act, if act == "stop" then `{a.label}…` else a.label, { variant = if act == "stop" then "danger" else nil, none = if a.count == 0 then a.none else nil }, function(ui, ev)
			notes["*"] = nil
			if act == "stop" then
				confirm, want = { target = "*", act = "stop" }, "confirm"
			else
				sendAct(ui, ev.key, "all", "", act)
			end
			render(ui)
		end)
	end
	each("start", all.start)
	each("restart", all.restart)
	each("stop", all.stop)
	kit.button(row, "add", { class = "rhd-button", on = {
		click = function(ui: PaneUI, ev: PaneEvent)
			go(ui, ev.key, "add")
		end,
	} }, ICONS.add, "Add project")
	if confirm and confirm.target == "*" then
		confirmStrip(box, "*", asked("*", "stop"))
	end
	if notes["*"] then
		kit.el(box, "note", "div", { class = "rhd-what", role = "status", text = notes["*"] })
	end
	if all.update then
		local u = kit.el(box, "update", "div", { class = "rhd-notice", role = "status", ["data-tone"] = "warning" })
		local t = kit.el(u, "text", "div", { class = "rhd-notice-text" })
		kit.el(t, "head", "span", { text = all.update.text })
		kit.el(t, "sub", "span", { class = "rhd-what", text = all.update.sub })
		control(u, "restart", "*", "update", all.update.label, {}, function(ui, ev)
			sendAct(ui, ev.key, "all", "", "update")
			render(ui)
		end)
	end
	local done = work().all
	local said = ""
	for _, x in (if type(done) == "table" then done.failed else {}) do
		said ..= `{x.dir}\n{x.text}\n`
	end
	if type(done) == "table" and `{done.label}\n{said}` ~= dismissed then
		local f = kit.el(box, "failed", "div", { class = "rhd-notice", role = "alert", ["data-tone"] = "error" })
		local t = kit.el(f, "text", "div", { class = "rhd-notice-text" })
		kit.el(t, "head", "span", { text = `{done.label}: {plural(#done.failed, "project")} didn't` })
		for i, x in done.failed do
			local p = project(x.dir)
			kit.el(t, i, "span", { class = "rhd-what", text = `{if p then p.name else x.dir}: {x.text}` })
		end
		kit.button(f, "dismiss", { class = "rhd-button", on = {
			click = function(ui: PaneUI, _ev: PaneEvent)
				dismissed = `{done.label}\n{said}`
				render(ui)
			end,
		} }, nil, "Dismiss")
	end
end

local function overview(page: any)
	local s = model.shell
	tiles(page, s.stats)
	allActions(page)
	local cards = kit.el(page, "cards", "div", { class = "rhd-cards" })
	for _, p in s.projects do
		local open = confirm and confirm.target == p.dir or starts[p.dir] or drafts[p.dir] or notes[p.dir]
		local folded = not open and (if folds[p.dir] ~= nil then folds[p.dir] else p.collapsed == true)
		local card = kit.el(cards, p.dir, "section", { class = "rhd-card", ["data-tone"] = if p.main and p.main.tone == "error" then "error" else nil, keys = { p = "pause", s = "stop" }, on = {
			shortcut = function(ui: PaneUI, ev: PaneEvent)
				hotkey(ui, ev, p)
			end,
		} })
		local head = kit.el(card, "head", "div", { class = "rhd-card-head", on = cardMenu(p, {}) })
		kit.el(head, "fold", "button", { class = "rhd-fold", type = "button", ["aria-expanded"] = if folded then "false" else "true",
			["aria-label"] = `{if folded then "Show" else "Hide"} {p.name}'s details`, text = if folded then "▸" else "▾", on = {
				click = function(ui: PaneUI, _ev: PaneEvent)
					folds[p.dir] = not folded
					render(ui)
				end,
			} })
		local top = kit.el(head, "top", "button", { class = "rhd-card-top", type = "button", title = p.path, on = cardMenu(p, {
			click = function(ui: PaneUI, ev: PaneEvent)
				go(ui, ev.key, p.dir)
			end,
		}) })
		kit.el(top, "name", "span", { class = "rhd-card-name", text = p.name })
		kit.badge(top, "state", p.badge.text, p.badge.tone)
		if p.needs > 0 then
			kit.badge(top, "needs", `{p.needs} need{if p.needs == 1 then "s" else ""} you`, "warning")
		end
		if folded then
			continue
		end
		local facts = kit.el(card, "facts", "div", { class = "rhd-facts" })
		local function fact(key: string, label: string, text: string?, tone: string?)
			if text then
				local f = kit.el(facts, key, "span", { class = "rhd-fact", ["data-tone"] = tone })
				kit.el(f, "l", "span", { class = "rhd-fact-label", text = label })
				kit.el(f, "v", "span", { class = "rhd-fact-value", text = text })
			end
		end
		fact("slots", "Slots", if p.meter then p.meter.text else nil)
		fact("main", "Main", if p.main then p.main.text else nil, if p.main then p.main.tone else nil)
		fact("queue", "Queue", if p.queue ~= nil then tostring(p.queue) else nil)
		fact("check", "Check", if p.check then p.check.text else nil, if p.check then p.check.tone else nil)
		fact("waiting", "Waiting", if (p.waiting or 0) > 0 then `{p.waiting} for input` else nil, "warning")
		fact("update", "Update", if p.update then "ready · Restart runs it" else nil, "warning")
		controls(card, p)
		if #p.sessions > 0 then
			local list = kit.el(card, "sessions", "div", { class = "rhs-list", role = "list" })
			sessionRows(list, p.sessions)
			if p.more > 0 then
				kit.el(card, "more", "div", { class = "rhs-more", text = `{p.more} more not shown` })
			end
		end
	end
	if s.more.projects > 0 then
		kit.el(page, "more", "div", { class = "rhs-more", text = `{plural(s.more.projects, "more project")} not shown` })
	end
end

-- The Needs you inbox, the Overview's (scope "all") or a project's tab (its dir): needs.luau, on the model's needs while
-- it's this scope's (the host reads the file only while a Needs you page shows).
local function needsPage(page: any, scope: string)
	Needs.draw(page, {
		needs = if model.needs and model.needs.scope == scope then model.needs else nil,
		work = model.work,
		pending = model.pending,
		rev = model.rev,
		send = function(ui: PaneUI, key: string, ev: string, value: string)
			ui.send(key, ev, value)
		end,
		render = render,
	})
end

local function projectPage(page: any, p: any)
	local head = kit.el(page, "head", "div", { class = "rhd-page-head" })
	kit.el(head, "name", "span", { class = "rhd-page-name", text = p.name })
	kit.badge(head, "state", p.badge.text, p.badge.tone)
	kit.el(head, "path", "span", { class = "rhd-path", text = p.path })
	controls(page, p)
	forms.manage(page, p)
	tiles(page, p.stats)
	table.clear(tabKeys)
	local bar = kit.el(page, "tabs", "div", { class = "rhd-tabs", role = "tablist", keys = { left = "prev", right = "next" }, on = {
		shortcut = function(ui: PaneUI, ev: PaneEvent)
			local i = 1
			for j, t in p.tabs do
				i = if t.id == nav.tab then j else i
			end
			local t = p.tabs[math.clamp(i + (if ev.value == "next" then 1 else -1), 1, #p.tabs)]
			nav.tab = t.id
			sendNav(ui, ev.key)
			render(ui)
			ui.focus(tabKeys[table.find(p.tabs, t) :: number])
		end,
	} })
	for _, t in p.tabs do
		local b = kit.el(bar, t.id, "button", { class = "rhd-tab", type = "button", role = "tab", ["aria-selected"] = if t.id == nav.tab then "true" else "false", on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				nav.tab = t.id
				sendNav(ui, ev.key)
				render(ui)
			end,
		} })
		table.insert(tabKeys, b.key)
		kit.el(b, "label", "span", { text = t.label })
		kit.el(b, "count", "span", { class = "rhs-count", text = tostring(t.count) })
	end
	local body = kit.el(page, "tab", "div", { class = "rhd-tab-body", role = "tabpanel" })
	if nav.tab == "sessions" then
		Sessions.draw(body, {
			sessions = if model.sessions and model.sessions.dir == p.dir then model.sessions else nil,
			send = function(ui: PaneUI, key: string, ev: string, value: string)
				ui.send(key, ev, value)
			end,
			render = render,
		})
	elseif nav.tab == "needs" then
		needsPage(body, p.dir)
	elseif nav.tab == "feed" then
		Feed.draw(body, {
			feed = if model.feed and model.feed.dir == p.dir then model.feed else nil,
			render = render,
			-- the issue selected on the Issues tab with its sheet open, which then reads it (the host's issue event)
			openIssue = function(ui: PaneUI, key: string, issue: string)
				local u = Issues.ui(p.dir)
				u.sel, u.open = issue, true
				nav.tab = "issues"
				sendNav(ui, key)
				ui.send(key, "issue", `{p.dir}\n{issue}`)
				render(ui)
				for i, t in p.tabs do
					if t.id == "issues" and tabKeys[i] then
						ui.focus(tabKeys[i])
					end
				end
			end,
		})
	elseif nav.tab == "issues" then
		Issues.draw(body, {
			issues = if model.issues and model.issues.dir == p.dir then model.issues else nil,
			project = p,
			send = function(ui: PaneUI, key: string, ev: string, value: string)
				ui.send(key, ev, value)
			end,
			render = render,
		})
	elseif nav.tab == "board" then
		Board.draw(body, {
			issues = if model.issues and model.issues.dir == p.dir then model.issues else nil,
			project = p,
			send = function(ui: PaneUI, key: string, ev: string, value: string)
				ui.send(key, ev, value)
			end,
			render = render,
			tab = function(ui: PaneUI, key: string, id: string)
				nav.tab = id
				sendNav(ui, key)
				render(ui)
			end,
		})
	end
end

local function retryButton(parent: any)
	kit.button(parent, "retry", { class = "rhd-button", on = {
		click = function(ui: PaneUI, ev: PaneEvent)
			ui.send(ev.key, "retry", tostring(model.rev))
		end,
	} }, nil, "Retry")
end

-- What a refresh leaves open: a strip while what it asks is still offered (else closed, saying so), a Start panel while
-- Start is, a Slots panel while its loop runs live.
local function settle()
	if confirm and not asked(confirm.target, confirm.act) then
		notes[confirm.target] = if confirm.target == "*" then "Stop all isn't offered now: no loop is running." else "Stop isn't offered now: its loop changed."
		confirm = nil
	end
	for dir in table.clone(starts) do
		local offered = false
		for _, b in (project(dir) or {}).buttons or {} do
			offered = offered or b.act == "start"
		end
		if not offered then
			starts[dir] = nil
		end
	end
	for dir in table.clone(drafts) do
		if not (project(dir) or {}).live then
			drafts[dir] = nil
		end
	end
end

local function draw(root0: any, ui: PaneUI)
	if model.v ~= PROTOCOL then
		kit.el(root0, "version", "div", { class = "rhd-banner", role = "alert", ["data-tone"] = "error", text = "This Roundhouse host runs a different version: reload the plugin (or restart Tern)" })
		return
	end
	table.clear(rails)
	table.clear(railKey)
	if model.shell then
		settle()
	end
	local s = model.shell
	local root = kit.el(root0, "shell", "div", { class = "rhd", ["aria-label"] = "Roundhouse dashboard", keys = { ["["] = "tab-prev", ["]"] = "tab-next", ["?"] = "help" }, on = {
		shortcut = function(ui2: PaneUI, ev: PaneEvent)
			if ev.value == "help" then
				toggleHelp(ui2, ev)
				return
			end
			local p = project(nav.entry)
			if p and #p.tabs > 0 then
				local i = 1
				for j, t in p.tabs do
					i = if t.id == nav.tab then j else i
				end
				nav.tab = p.tabs[(i + (if ev.value == "tab-next" then 0 else -2)) % #p.tabs + 1].id
				sendNav(ui2, ev.key)
				render(ui2)
			end
		end,
	} })
	local head = kit.el(root, "head", "div", { class = "rhd-head" })
	kit.el(head, "name", "span", { class = "rhs-name", text = "Roundhouse" })
	if model.state == "stale" then
		kit.badge(head, "state", `not updated for {model.age}`, "warning")
	elseif model.state == "missing" then
		kit.badge(head, "state", "not connected", "muted")
	end
	if s then
		kit.el(head, "meta", "span", { class = "rhd-meta", text = s.head.meta })
		kit.el(head, "updated", "span", { class = "rhs-updated", ["data-tone"] = if s.head.stale then "warning" else nil, text = s.head.updated })
	end
	if s and #s.projects > 0 then
		kit.button(head, "jump", { class = "rhd-jump", title = "Go to", ["aria-haspopup"] = "menu", on = {
			click = function(ui2: PaneUI, ev: PaneEvent)
				local items = {}
				for _, e in entries() do
					table.insert(items, { id = e.id, label = if e.value then `{e.label} · {e.value}` else e.label })
				end
				ui2.menu(ev.key, items, { select = nav.entry })
			end,
			menu = function(ui2: PaneUI, ev: PaneEvent)
				if ev.value ~= "" then
					go(ui2, ev.key, ev.value)
				end
			end,
		} }, nil, labelOf(nav.entry))
	end
	if not s then
		local actions = kit.empty(root, "offline", {}, "Roundhouse isn't connected", "This shows what the roundhouse plugin reports. Retry reads it again.", "repeat")
		if model.error and model.error ~= "" then
			kit.el(root, "offline-error", "code", { class = "rhd-fail", role = "alert", text = model.error })
		end
		retryButton(actions)
		return
	end
	if model.state == "stale" or s.head.error then
		local banner = kit.el(root, "banner", "div", { class = "rhd-banner", role = "status", ["data-tone"] = if s.head.error then "error" else "warning" })
		kit.el(banner, "text", "span", { class = "rhd-banner-text", text = s.head.error or `Roundhouse hasn't updated this for {model.age}` })
		retryButton(banner)
	end
	local formPage = nav.entry == "add" or nav.entry == "settings"
	if #s.projects == 0 and not formPage then
		local actions = kit.empty(root, "empty", {}, "No projects yet", "Add a checkout to start building its kata issues.", "repeat")
		kit.button(actions, "add", { class = "rhd-button", ["data-variant"] = "primary", on = {
			click = function(ui2: PaneUI, ev: PaneEvent)
				go(ui2, ev.key, "add")
			end,
		} }, ICONS.add, "Add project")
		kit.button(actions, "settings", { class = "rhd-button", on = {
			click = function(ui2: PaneUI, ev: PaneEvent)
				go(ui2, ev.key, "settings")
			end,
		} }, nil, "Settings")
		return
	end
	if not formPage and nav.entry ~= "overview" and nav.entry ~= "needs" and not project(nav.entry) then
		nav.entry = "overview" -- its project is gone: the host drops it from what it keeps too
	end
	local body = kit.el(root, "body", "div", { class = "rhd-body", split = { first = "rail", grip = "grip", second = "page", bp = nav.rail }, on = {
		resize = function(ui2: PaneUI, ev: PaneEvent)
			local f = tonumber(ev.value)
			if f then
				nav.rail = math.clamp(math.floor(f * 10000 + 0.5), RAIL_MIN, RAIL_MAX)
				sendNav(ui2, ev.key)
			end
		end,
	} })
	local rail = kit.el(body, "rail", "nav", { class = "rhd-rail", ["aria-label"] = "Roundhouse", keys = { up = "prev", down = "next", home = "first", ["end"] = "last" }, on = {
		shortcut = function(ui2: PaneUI, ev: PaneEvent)
			local i = if at then table.find(rails, at) else table.find(rails, railKey[nav.entry])
			local to = if ev.value == "first" then 1 elseif ev.value == "last" then #rails elseif ev.value == "next" then (i or 0) + 1 else (i or 2) - 1
			local key = rails[math.clamp(to, 1, math.max(1, #rails))]
			if key then
				ui2.focus(key)
			end
		end,
	} })
	for _, e in entries() do
		local ep = project(e.id)
		local on: any = { click = function(ui2: PaneUI, ev: PaneEvent)
			go(ui2, ev.key, e.id)
		end, focus = function(_ui: PaneUI, ev: PaneEvent)
			at = ev.key
		end }
		if ep then
			cardMenu(ep, on)
		end
		local b = kit.el(rail, e.id, "button", { class = "rhd-entry", type = "button", ["aria-current"] = if e.id == nav.entry then "page" else nil, ["data-tone"] = e.tone, on = on })
		table.insert(rails, b.key)
		railKey[e.id] = b.key
		local line = kit.el(b, "line", "span", { class = "rhs-line" })
		kit.el(line, "label", "span", { class = "rhs-label", text = e.label })
		if e.value then
			kit.badge(line, "value", e.value, "warning")
		end
		if e.detail then
			kit.el(b, "detail", "span", { class = "rhs-sub", text = e.detail })
		end
	end
	kit.el(body, "grip", "div", { class = "rhd-grip", role = "separator", ["aria-orientation"] = "vertical", ["aria-label"] = "Resize the rail" })
	local p = project(nav.entry)
	local page = kit.el(body, "page", "main", { class = "rhd-page", ["aria-label"] = labelOf(nav.entry), keys = if p then { p = "pause", s = "stop" } else nil, on = {
		shortcut = function(ui2: PaneUI, ev: PaneEvent)
			if p then
				hotkey(ui2, ev, p)
			end
		end,
	} })
	if p then
		projectPage(page, p)
	elseif nav.entry == "needs" then
		needsPage(page, "all")
	elseif nav.entry == "add" then
		forms.addPage(page)
	elseif nav.entry == "settings" then
		forms.settingsPage(page)
	else
		overview(page)
	end
	local dock = kit.el(root, "dock", "footer", { class = "rhd-dock" })
	for _, seg in s.bar do
		local d = kit.el(dock, seg.key, "span", { class = "rhd-seg", ["data-side"] = seg.side, ["data-tone"] = seg.tone })
		if seg.icon then
			kit.glyph(d, "icon", seg.icon)
		end
		kit.el(d, "text", "span", { text = seg.text })
	end
	kit.button(dock, "help", { class = "rhd-help-button", ["aria-label"] = "Keys", title = "Keys (?)", ["aria-haspopup"] = "dialog", ["aria-expanded"] = if help then "true" else "false", on = {
		click = function(ui2: PaneUI, ev: PaneEvent)
			toggleHelp(ui2, ev)
		end,
	} }, nil, "?")
	if help then
		helpPanel(root)
	end
end

function render(ui: PaneUI)
	wantKey = nil
	if model and model.v == PROTOCOL and model.shell then
		forms.begin()
	end
	view.render(ui, "", nil, function(root)
		draw(root, ui)
	end)
	local card = Board.reveal()
	if card then
		ui.scroll_into_view(card, "nearest")
	end
	if at and not table.find(rails, at) then
		at = nil -- its entry is gone: ↑/↓ start again from the selected one
	end
	if want then
		if wantKey then
			ui.focus(wantKey)
		end
		want = nil
	end
	local fk = forms.focus() -- a form's field that refused, or an error that just came in
	if fk then
		ui.focus(fk)
	end
end

forms.init({
	model = function(): any
		return model
	end,
	project = project,
	render = function(ui: PaneUI)
		render(ui)
	end,
	go = function(ui: PaneUI, key: string, id: string)
		go(ui, key, id)
	end,
})

-- Where an entry point asked the dashboard to open (the host's go: { seq, entry, tab?, sel?, confirm?, followed? }), followed
-- once per seq, at mount or on an update, and never once the host marks it followed (told by the next event, so a remount
-- doesn't go back there): the entry (a project on tab, else the tab it was on), the row sel selected there with
-- its sheet or item open (an issue revealed: what would hide it widened), or Stop's (confirm "stop") or Stop all's ("stop-all") strip
-- open and focused. The host half has kept that navigation and asked for what it reads (an issue's detail, Add
-- project's choices, the Settings page): following sends nothing. Returns whether it moved.
local followed: number? = nil
local acked: number? = nil -- the last followed seq the host was told of
local function follow(g: any): boolean
	if type(g) ~= "table" or type(g.seq) ~= "number" or g.seq == followed or g.followed == true or type(g.entry) ~= "string" then
		return false
	end
	followed = g.seq
	nav.entry, confirm, want = g.entry, nil, nil
	local sel = if type(g.sel) == "string" then g.sel else nil
	local p = project(g.entry)
	if p then
		local known, kept = false, false
		for _, t in p.tabs do
			known = known or t.id == g.tab
			kept = kept or t.id == nav.tab
		end
		nav.tab = if known then g.tab elseif kept then nav.tab else (p.tabs[1] and p.tabs[1].id or "sessions")
		if sel and (nav.tab == "issues" or nav.tab == "board") then
			local u = Issues.ui(p.dir)
			u.sel, u.open, u.reveal = sel, true, sel
		elseif sel and nav.tab == "sessions" then
			local u = Sessions.ui(p.dir)
			u.sel, u.open = sel, true
		elseif sel and nav.tab == "needs" then
			local u = Needs.ui(p.dir)
			u.sel, u.open, u.filter = sel, true, "all"
		end
		if g.confirm == "stop" and asked(p.dir, "stop") then
			confirm, want = { target = p.dir, act = "stop" }, "confirm"
		end
	elseif g.entry == "needs" and sel then
		local u = Needs.ui("all")
		u.sel, u.open, u.filter = sel, true, "all"
	elseif g.entry == "settings" then
		forms.enterSettings(nil, "", "global", true)
	elseif g.entry == "overview" and g.confirm == "stop-all" and asked("*", "stop") then
		confirm, want = { target = "*", act = "stop" }, "confirm"
	end
	return true
end

-- Focus after a go: the open strip (render's want), else the entry's rail button.
local function landed(ui: PaneUI)
	local key = railKey[nav.entry]
	if not confirm and key then
		ui.focus(key)
	end
end

-- What a reload keeps, beside the navigation (the host keeps it in kv `dashboard` with it, and hands it back in
-- model.nav.keep at the next mount, in any window): each page's selection, filters and open sheet, and every draft with
-- its caret and the question it's bound to, but no draft whose request is on its way. Sent as keep (its JSON) after an
-- event that changed it; restored before the first render, sending nothing. Tern 0.9.55's pane UI can't place a native
-- field's caret, so a restored draft's caret is kept, not placed.
local function saved(): any
	return { needs = Needs.saved(), sessions = Sessions.saved(), answers = SessionSheet.saved(), issues = Issues.saved(), comments = IssueSheet.saved(),
		feed = Feed.saved(), forms = forms.saved() }
end
local kept: string? = nil
local function keep(ui: PaneUI, key: string)
	local text = json.encode(saved())
	if text ~= kept then
		kept = text
		ui.send(key, "keep", text)
	end
end
local function restore(t: any)
	if type(t) == "table" then
		Needs.restore(t.needs)
		Sessions.restore(t.sessions)
		SessionSheet.restore(t.answers)
		Issues.restore(t.issues)
		IssueSheet.restore(t.comments)
		Feed.restore(t.feed)
		forms.restore(t.forms)
	end
	kept = json.encode(saved())
end

-- The acts the host's palette may offer now, on the current page's selection: show-tab, open-evidence and open-issue are
-- the page modules' (what their keys and buttons act on, as drawn last), retry is the offline, stale or failing state's
-- button. act id -> { event, value } to send.
local PAGE_ACT = { ["show-tab"] = "show-tab", ["open-evidence"] = "evidence", ["open-issue"] = "open-issue" }
local ACT_ORDER = { "show-tab", "open-evidence", "open-issue", "retry" }
local function pageActs(): { [string]: { string } }
	local out: { [string]: { string } } = {}
	local s = model.shell
	local from: { [string]: { string } } = {}
	local p = project(nav.entry)
	if p then
		if nav.tab == "sessions" then
			from = Sessions.acts()
		elseif nav.tab == "needs" then
			from = Needs.acts()
		elseif nav.tab == "issues" then
			from = Issues.acts()
		elseif nav.tab == "board" then
			from = Board.acts()
		end
	elseif nav.entry == "needs" and s then
		from = Needs.acts()
	end
	for id, k in PAGE_ACT do
		out[id] = from[k]
	end
	if not s or model.state == "stale" or s.head.error then
		out.retry = { "retry", tostring(model.rev) }
	end
	return out
end

-- Tells the host which acts apply now (JSON { [id]: { ev, value } }: the send their key or button makes), when that
-- changed since last told. Only called from the event hook, the one place a send is allowed.
local sentActs: string?
local function publish(ui: PaneUI, key: string)
	local acts = pageActs()
	local out = {}
	for _, id in ACT_ORDER do
		local a = acts[id]
		if a then
			out[id] = { ev = a[1], value = a[2] }
		end
	end
	local text = json.encode(out)
	if text ~= sentActs then
		sentActs = text
		ui.send(key, "acts", text)
	end
end

return {
	mount = function(ui: PaneUI, m: any)
		model = m
		local saved = m.nav
		if type(saved) == "table" then
			nav.entry = if type(saved.entry) == "string" then saved.entry else nav.entry
			nav.tab = if type(saved.tab) == "string" and saved.tab ~= "" then saved.tab else nav.tab
			nav.rail = if type(saved.rail) == "number" then math.clamp(saved.rail, RAIL_MIN, RAIL_MAX) else nav.rail
		end
		restore(if type(saved) == "table" then saved.keep else nil)
		if m.v == PROTOCOL then
			follow(m.go)
		end
		render(ui)
		landed(ui)
	end,
	-- a pane UI may send only inside its event hook: nothing is sent from mount or update
	update = function(ui: PaneUI, m: any)
		model = m
		local moved = m.v == PROTOCOL and follow(m.go)
		render(ui)
		if moved then
			landed(ui)
		end
	end,
	event = function(ui: PaneUI, ev: PaneEvent)
		view.event(ui, ev)
		if model.v == PROTOCOL then
			keep(ui, ev.key)
			publish(ui, ev.key)
			-- the host marks a go followed once told: a remount (Tern reloading the entry) must not follow it again
			if followed and followed ~= acked then
				acked = followed
				ui.send(ev.key, "followed", tostring(followed))
			end
		end
	end,
	unmount = function(_ui: PaneUI)
		sentActs = nil
		view.reset()
		confirm, want, dismissed = nil, nil, nil
		table.clear(starts)
		table.clear(drafts)
		table.clear(notes)
		Sessions.reset()
		Feed.reset()
		Needs.reset()
		forms.reset()
		Board.reset()
	end,
}
