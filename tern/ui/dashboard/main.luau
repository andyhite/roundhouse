--!strict
-- The `dashboard` UI entry: the `roundhouse.loops` block's UI, one page drawn with tern.kit's keyed view from the model the
-- host half builds (tern/host/dashboard.luau): { v (the protocol version: any other than PROTOCOL below draws only a notice
-- and sends nothing), rev, state = "live" | "stale" | "missing", age (a stale one's), error, shell (towerView's bounded
-- `shell`), work (roundhouse's host half's: busy, failed, all, slots, preview, and the forms'; tern/host/shell.luau),
-- pending ({ [dir or "*"]: act }: requests handed over and not yet seen there), nav (the saved navigation, at mount only),
-- go (an entry point's navigation, followed once per seq) }.
-- What it draws, the approved Dashboard (docs/redesign/README.md):
-- - the head: Roundhouse, the summary (loops running of those listed, regular slots busy, extra workers while there are
--   any, today's spend, partial while a cost is unknown), All loops (an anchored menu: Start stopped loops…, Restart
--   active loops…, Stop active loops…, each with how many it affects), Add project and the cog (the Settings page);
-- - a banner while the answer is stale or failing: what's shown is a snapshot, loop controls are unavailable, Reconnect;
-- - the project table: a sortable head (Project, with expand/collapse all; Loop, Slots, Ready, Main, Today), one row per
--   project (its name over its muted path, its loop's state, a mark per regular slot (busy ones filled) only while its
--   loop runs, ready issues, main's health, today's spend ("—" when unknown, never $0), and its controls: the quick one
--   (Start, Retry, Set up, Cancel, Resume, Add) beside an anchored menu, else Manage); a project with sessions in flight
--   folds open into an indented list, each session one line: its activity icon at the name's left edge, its quiet phase
--   and elapsed time, a fine separator, its ancestors' titles with small chevrons, its title, and what it does now at the
--   right. Folds and sort follow each project by its dir, through refreshes and renames;
-- - on the right (below the table when narrow) the global Needs you (decision first, project · type, age; a press opens
--   that request in a Project block) and Activity (newest first; a press on one naming an issue opens it in a Project
--   block). Nothing on the table filters or scopes them;
-- - the foot: freshness, and Update available while an installed update waits for its loops' restart.
-- Dialogs, over the page with Escape and Cancel closing them and focus going back to what opened them: a session's
-- details (its work, phase, latest activity, diagnostics and Show tab: never a loop control), Start (slots and the
-- read-only preview of what it would launch), Stop (Drain or Stop now), Restart, and each All loops action, which names
-- its targets and sends exactly those: a project that goes while it's open is said to be skipped, never replaced. A
-- project's Manage menu also has Project settings… (Display name, Checkout path and Regular slots, one Save; More settings
-- opens its Project block on its settings view), Set up (forms.luau's) and Remove… (a confirmation); Sync now and Move up
-- and down send at once, and a failure of those shows under the project's row. Add project and Settings are pages of
-- their own in place of the table (forms.luau's), with Dashboard to go back.
-- It reads nothing and runs nothing; what it sends is data the host checks:
-- - nav "<entry>": the page shown (overview, add or settings), sent on each move; a saved one naming a project's dir
--   (an entry point's reveal) lands on the overview with that row focused;
-- - keep "<JSON>": { forms, table: { sort, desc, folds } }, after an event that changed it; restored at mount;
-- - open "<rev>\n<kind>\n<value>": item (a session: its tab shown), need (a Needs you row: the Project block on it), issue
--   ("<dir>\n<id>": the Project block on it), project (a dir: Open Project) or settings (a dir: its Project block on its settings view);
-- - retry "<rev>": Reconnect;
-- - act "<rev>\n<kind>\n<dir>\n<arg>": ctl (pause, resume, restart, unwant, stop, stop-now), start (the slot count),
--   retry-start, all (dir "", arg "<act>\n<dir>\n…": the targets confirmed);
-- - preview "<dir>\n<slots>": what dir's loop would launch with slots ("" for none), for an open Start dialog;
-- - boost "<JSON>" ({ dir, seq, mode, expect, owner }: the "+N more?" chip's sheet, shared/boost.luau), acts "<JSON>": retry while
--   offline, show-tab while a session's details are open; followed "<seq>"; and forms.luau's
--   proj (add, setup, setup-done, sync, move, remove and edit: Project settings' one save) and pref.
-- rev is the model's it was pressed on: the host refuses an open, retry or act from a model it has since replaced.
local kit = tern.kit
local PROTOCOL = 1 -- the model's `v` this UI speaks (tern/host/dashboard.luau's); any other draws only a notice
local json = require("json")
local Boost: any = nil -- tern/ui/shared/boost.luau, loaded when a "+N more?" chip opens it (a pane draws it only then)

-- forms.luau loads on first use, not with the entry: Tern loads a UI entry and every module it requires under one 50 ms
-- budget. Until it loads, what init and restore hand it are held, saved gives the latter back, and the rest do nothing.
local forms: any = {}
do
	local m: any, ctx: any, held: any = nil, nil, nil
	local function load(): any
		if not m then
			m = require("forms")
			m.init(ctx)
			if held ~= nil then
				m.restore(held)
				held = nil
			end
		end
		return m
	end
	local idle: { [string]: any } = {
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
	}
	for _, k in { "init", "begin", "focus", "saved", "restore", "reset", "enterSettings", "enterAdd", "openSetup", "closeSetup", "setupBody", "openEdit", "closeEdit", "editDone", "editBody", "addListed", "addPage", "settingsPage" } do
		forms[k] = function(...): any
			if m == nil and idle[k] then
				return idle[k](...)
			end
			return load()[k](...)
		end
	end
end

local view = kit.view()
local model: any = nil
local nav = { entry = "overview" } -- the page: overview, add or settings (a saved project's dir lands on the overview)
local sortBy = { col = "", desc = false } -- "" keeps the listed order
local folds: { [string]: boolean } = {} -- a project folded (false) or unfolded (true) by hand, by dir
local dlg: any = nil -- the open dialog: { kind, dir?, name?, targets?, choice?, slots?, id?, back (the key focus returns to) }
local notes: { [string]: string } = {} -- why a dialog closed by itself, by dir ("*" for All loops), until the next press
local dismissed: string? = nil -- the bulk outcome Dismiss hid, until it changes
local menuOn: string? = nil -- whose menu is open: "*" (All loops) or a project's dir
local want: string? = nil -- what takes focus after this render: "dialog", "row <dir>" or a node key
local wantKey: string? = nil

-- An activity's symbol (the Project block's, tern/ui/project/browser.luau).
local ACTIVITY = {
	implementing = "code", revising = "pen", reworking = "pen", fixing = "wrench", rebasing = "rebase", reviewing = "eye",
	merging = "merge", verifying = "check", ["awaiting-verification"] = "clock", ["awaiting-review"] = "clock",
	["awaiting-revision"] = "clock", ["awaiting-fix"] = "clock", ["awaiting-rebase"] = "clock", ["sent-back"] = "undo",
	["awaiting-approval"] = "shield", ["awaiting-merge"] = "merge", interrupted = "slash-circle", unknown = "code",
}
-- A Needs you request's symbol by its kind.
local NEED_ICON = { question = "help", proposal = "file-code", blocked = "lock", alert = "warn", unknown = "slash-circle" }
-- The quick control beside a row's menu, and each control's label in the menu.
local QUICK = { start = "Start", ["retry-start"] = "Retry", setup = "Set up", add = "Add", unwant = "Cancel", resume = "Resume" }
local MENU_LABEL = { start = "Start…", ["retry-start"] = "Retry start", setup = "Set up…", add = "Add to Roundhouse", unwant = "Cancel start",
	pause = "Pause", resume = "Resume", restart = "Restart…", stop = "Stop…" }
local COLS = { { id = "name", label = "Project" }, { id = "loop", label = "Loop" }, { id = "slots", label = "Slots" },
	{ id = "ready", label = "Ready", num = true }, { id = "main", label = "Main" }, { id = "today", label = "Today", num = true } }

local function shell(): any
	return model and model.shell
end

local function project(dir: string?): any
	for _, p in (if dir and shell() then shell().projects else {}) do
		if p.dir == dir then
			return p
		end
	end
	return nil
end

local function plural(n: number, one: string, many: string?): string
	return `{n} {if n == 1 then one else many or one .. "s"}`
end

-- A plain copy of a list from the model (decoded JSON can't be table.clone'd: its tables are protected).
local function copy(list: { any }?): { any }
	local out = {}
	for i, x in list or {} do
		out[i] = x
	end
	return out
end

local function cap(s: string?): string
	s = s or ""
	return string.upper(string.sub(s, 1, 1)) .. string.sub(s, 2)
end

local function work(): any
	return (model and model.work) or {}
end

-- Loop controls are unavailable while what's shown is a snapshot: stale, or the refresh failed.
local function offline(): boolean
	return model.state ~= "live" or (shell() ~= nil and shell().head.error ~= nil)
end

-- The control running on target (a dir, or "*"), as the host half reports it or a press here is on its way.
local function busyOf(target: string): string?
	local w = work()
	return (type(w.busy) == "table" and w.busy[target]) or (model and model.pending and model.pending[target]) or nil
end

local function sendNav(ui: PaneUI, key: string)
	ui.send(key, "nav", nav.entry)
end

local function sendOpen(ui: PaneUI, key: string, kind: string, value: string)
	ui.send(key, "open", `{model.rev}\n{kind}\n{value}`)
end

local function sendAct(ui: PaneUI, key: string, kind: string, dir: string, arg: string)
	ui.send(key, "act", `{model.rev}\n{kind}\n{dir}\n{arg}`)
end

local function sendProj(ui: PaneUI, key: string, req: { [string]: any })
	ui.send(key, "proj", json.encode(req))
end

-- shortcut: a step sends its preview at once (no debounce: the fake SDK has no ui.after), so quick steps each start a dry
-- run whose answer only the last keeps; debounce with ui.after once the fake has it.
local function sendPreview(ui: PaneUI, key: string, dir: string?, slots: number?)
	ui.send(key, "preview", if dir and slots then `{dir}\n{slots}` else "")
end

local render: (ui: PaneUI) -> ()

local function buttonOf(p: any, act: string): any
	for _, b in p.buttons or {} do
		if b.act == act then
			return b
		end
	end
	return nil
end

-- The control drawn beside a row's menu: Start, Retry, Set up, Add or Cancel when the project offers it, Resume while paused.
local function quickOf(p: any): any
	for _, b in p.buttons or {} do
		if QUICK[b.act] and b.act ~= "resume" then
			return b
		end
	end
	return buttonOf(p, "resume")
end

-- A project's sessions folded open: by hand, else while any is in flight.
local function isOpen(p: any): boolean
	if #(p.sessions or {}) == 0 then
		return false
	end
	local f = folds[p.dir]
	return if f ~= nil then f else true
end

-- ── navigation ──────────────────────────────────────────────────────────────────────────────────────────────────────
local function go(ui: PaneUI, key: string, entry: string)
	if entry ~= nav.entry then
		nav.entry = entry
		if entry == "settings" then
			forms.enterSettings(ui, key, nil)
		elseif entry == "add" then
			forms.enterAdd(ui, key)
		end
		sendNav(ui, key)
	end
	render(ui)
end

-- Back to the table with dir's row shown, unfolded and focused.
local function reveal(ui: PaneUI?, key: string, dir: string)
	if project(dir) and #(project(dir).sessions or {}) > 0 then
		folds[dir] = true
	end
	want = `row {dir}`
	if ui and nav.entry ~= "overview" then
		go(ui, key, "overview")
	else
		nav.entry = "overview"
	end
end

-- ── dialogs ─────────────────────────────────────────────────────────────────────────────────────────────────────────
local function open(kind: string, back: string, fields: any?)
	dlg = { kind = kind, back = back }
	for k, v in fields or {} do
		dlg[k] = v
	end
	want = "dialog"
end

local function close(ui: PaneUI, key: string)
	local back = dlg and dlg.back
	if dlg and dlg.kind == "start" then
		sendPreview(ui, key)
	elseif dlg and dlg.kind == "edit" then
		forms.closeEdit(dlg.dir)
	elseif dlg and dlg.kind == "setup" then
		forms.closeSetup(dlg.dir)
		local runs = work().setups
		if type(runs) == "table" and runs[dlg.dir] then
			sendProj(ui, key, { op = "setup-done", dir = dlg.dir }) -- what init wrote was seen: the host drops it
		end
	end
	dlg = nil
	render(ui)
	if back and back ~= "" then
		ui.focus(back)
	end
end

-- What a project's Stop offers: { act, label, what } for Drain (act stop: no new work, its sessions finish) and Stop now
-- (stop-now: it exits, its sessions run on), each only while the project's own Stop offers it.
local CHOICE = {
	stop = { label = "Drain", what = "Stop picking up work. Finish current sessions first." },
	["stop-now"] = { label = "Stop now", what = "Detach from active sessions without killing them." },
}

-- Opens p's Stop dialog (Drain first while its Stop offers it); false when its Stop isn't offered.
local function stopDialog(p: any, back: string): boolean
	local b = buttonOf(p, "stop")
	if not (b and b.confirm) then
		return false
	end
	local first = "stop-now"
	for _, c in b.confirm.choices do
		if c.act == "stop" then
			first = "stop"
		end
	end
	open("stop", back, { dir = p.dir, choice = first })
	return true
end

-- The projects an All loops action applies to now, in table order: Start the stopped ones that start, Restart and Stop
-- the running ones, update the ones an installed update waits on.
local function targetsOf(act: string): { string }
	local out = {}
	for _, p in shell().projects do
		local ok = if act == "start" then buttonOf(p, "start") ~= nil or buttonOf(p, "retry-start") ~= nil
			elseif act == "update" then p.update == true and buttonOf(p, "restart") ~= nil
			else buttonOf(p, act) ~= nil
		if ok and p.listed then
			table.insert(out, p.dir)
		end
	end
	return out
end

-- Who a dialog names: each target's name, a gone one by its folder and said to be skipped.
local function namesOf(targets: { string }): (string, { string })
	local names, gone = {}, {}
	for _, dir in targets do
		local p = project(dir)
		if p then
			table.insert(names, p.name)
		else
			table.insert(gone, string.match(dir, "([^/]+)/*$") or dir)
		end
	end
	return table.concat(names, ", "), gone
end

-- Choosing act on p (its row's quick button or menu): Start opens its dialog, Stop and Restart ask first, Set up, Project
-- settings… and Remove… open theirs, Sync now and Move up and down send at once, Open Project opens the Project block,
-- the rest send at once.
local function press(ui: PaneUI, key: string, p: any, act: string)
	local dir = p.dir
	notes[dir], notes["*"] = nil, nil
	if busyOf(dir) or (offline() and act ~= "open-project") then
		return
	end
	if act == "start" then
		local kept = work().slots
		local n = (type(kept) == "table" and kept[dir]) or 2
		open("start", key, { dir = dir, slots = n })
		sendPreview(ui, key, dir, n)
	elseif act == "stop" then
		if not stopDialog(p, key) then
			return
		end
	elseif act == "restart" then
		open("restart", key, { dir = dir })
	elseif act == "setup" then
		forms.openSetup(dir)
		open("setup", key, { dir = dir, name = p.name })
	elseif act == "edit" then
		forms.openEdit(p)
		open("edit", key, { dir = dir, name = p.name })
	elseif act == "remove" then
		open("remove", key, { dir = dir, name = p.name })
	elseif act == "sync" then
		sendProj(ui, key, { op = "sync", dir = dir })
	elseif act == "move-up" or act == "move-down" then
		sendProj(ui, key, { op = "move", dir = dir, by = if act == "move-up" then -1 else 1 })
	elseif act == "open-project" then
		sendOpen(ui, key, "project", dir)
		return
	elseif act == "add" then
		forms.addListed(ui, key, dir)
		return
	elseif act == "retry-start" then
		sendAct(ui, key, "retry-start", dir, "")
	else
		sendAct(ui, key, "ctl", dir, act)
	end
	render(ui)
end

-- What a refresh leaves open: a project's dialog while what it asks is still offered (else closed, saying why); an All
-- loops dialog stays, naming any target that went.
local function settle()
	if not dlg then
		return
	end
	local p = project(dlg.dir)
	if dlg.kind == "edit" then
		local at = forms.editDone(dlg.dir) -- its save took: closed, Manage focused (at the new checkout, once it's listed there)
		if at then
			forms.closeEdit(dlg.dir)
			want, dlg = `ctl {at}`, nil
			return
		end
	end
	local gone: string? = nil
	if dlg.kind == "start" and not (p and (buttonOf(p, "start") or buttonOf(p, "retry-start"))) then
		gone = "Start isn't offered now: its loop changed."
	elseif dlg.kind == "stop" and not (p and buttonOf(p, "stop")) then
		gone = "Stop isn't offered now: its loop changed."
	elseif dlg.kind == "restart" and not (p and buttonOf(p, "restart")) then
		gone = "Restart isn't offered now: its loop changed."
	elseif dlg.kind == "edit" or dlg.kind == "remove" then
		gone = if p and p.listed then nil else `{dlg.name} isn't listed now: its dialog closed.`
	elseif dlg.kind == "setup" then
		local run = type(work().setups) == "table" and work().setups[dlg.dir]
		gone = if p and (p.setup or run) then nil else `Set up isn't offered now: {dlg.name} {if p then "is set up already" else "isn't listed"}.`
	elseif dlg.kind == "session" then
		local here = false
		for _, x in (if p then p.sessions else {}) do
			here = here or x.id == dlg.id
		end
		gone = if here then nil else "That session has ended."
	end
	if dlg.kind == "stop" and p and not gone then
		local offered = false
		for _, c in buttonOf(p, "stop").confirm.choices do
			offered = offered or c.act == dlg.choice
		end
		dlg.choice = if offered then dlg.choice else "stop-now"
	end
	if gone then
		if p then
			notes[dlg.dir], want = gone, `row {dlg.dir}`
		else
			notes["*"] = gone -- its row is gone: the table's own note says it
		end
		if dlg.kind == "edit" then
			forms.closeEdit(dlg.dir)
		elseif dlg.kind == "setup" then
			forms.closeSetup(dlg.dir)
		end
		dlg = nil
	end
end

-- tabindex -1: a click on the dialog's own text keeps focus inside it, where its Escape key is claimed (Tern's keys
-- apply only while focus is inside the node), as the Project block's sheets and Run dialog do.
local function veil(root: any, title: string, onClose: (ui: PaneUI, key: string) -> ()): any
	local v = kit.el(root, "veil", "div", { class = "rhb-veil" })
	return kit.el(v, "dialog", "div", { class = "rhb-dialog", role = "dialog", ["aria-modal"] = "true", ["aria-label"] = title, tabindex = "-1", keys = { escape = "close" }, on = {
		shortcut = function(ui: PaneUI, ev: PaneEvent)
			onClose(ui, ev.key)
		end,
	} })
end

local function actions(box: any, cancelLabel: string, onCancel: (ui: PaneUI, key: string) -> ()): any
	local row = kit.el(box, "actions", "div", { class = "rhb-actions" })
	local c = kit.button(row, "cancel", { class = "rhd-button", on = { click = function(ui: PaneUI, ev: PaneEvent)
		onCancel(ui, ev.key)
	end } }, nil, cancelLabel)
	if want == "dialog" then
		wantKey = c.key
	end
	return row
end

-- Focus back on what opened a dialog that just sent (an entry point's opens from nothing: none).
local function refocus(ui: PaneUI, back: string?)
	if back and back ~= "" then
		ui.focus(back)
	end
end

-- What the Start dialog's preview says: the host's answer for this dir and count, else that it's being worked out.
local function previewLines(parent: any, dir: string, n: number)
	local box = kit.el(parent, "preview", "div", { class = "rhd-preview rhb-well", role = "status" })
	local pv = work().preview
	if not (pv and pv.dir == dir and pv.slots == n) or (not pv.error and not pv.plan) then
		kit.el(box, "wait", "div", { class = "rhd-what", text = "Working out what it would launch…" })
		return
	elseif pv.error then
		kit.el(box, "error", "div", { class = "rhd-fail", text = `Can't tell what it would launch: {pv.error}` })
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

-- A slot stepper: − (disabled at 1), the count and +; a step changes only the count (and asks its preview again).
local function stepper(parent: any, n: number, step: (ui: PaneUI, ev: PaneEvent, by: number) -> ())
	local row = kit.el(parent, "stepper", "div", { class = "rhd-stepper rhb-field", role = "group", ["aria-label"] = "Regular slots" })
	kit.el(row, "label", "span", { class = "rhb-field-label", text = "Regular slots" })
	kit.button(row, "dec", { class = "rhd-step", ["aria-label"] = "Fewer slots", disabled = n <= 1, on = {
		click = function(ui: PaneUI, ev: PaneEvent)
			if n > 1 then
				step(ui, ev, -1)
			end
		end,
	} }, nil, "−")
	kit.el(row, "value", "span", { class = "rhd-step-value", ["aria-live"] = "polite", text = tostring(n) })
	local inc = kit.button(row, "inc", { class = "rhd-step", ["aria-label"] = "More slots", on = {
		click = function(ui: PaneUI, ev: PaneEvent)
			step(ui, ev, 1)
		end,
	} }, nil, "+")
	return inc
end

-- The primary (or danger) button ending a dialog: disabled saying why while it can't act.
local function commit(row: any, label: string, variant: string, why: string?, click: (ui: PaneUI, ev: PaneEvent) -> ())
	kit.button(row, "go", { class = "rhd-button", ["data-variant"] = variant, disabled = why ~= nil, title = why, on = {
		click = function(ui: PaneUI, ev: PaneEvent)
			if not why then
				click(ui, ev)
			end
		end,
	} }, nil, label)
end

local function sessionOf(p: any, id: string): any
	for _, x in (if p then p.sessions else {}) do
		if x.id == id then
			return x
		end
	end
	return nil
end

local function phaseOf(x: any): string
	local label = if type(x.activity) == "table" and x.activity.label then x.activity.label else "Working"
	return if x.since and x.since ~= "" then `{label} for {x.since}` else label
end

local function dialog(root: any)
	local d = dlg
	local p = project(d.dir)
	local why = if offline() then "Loop controls are unavailable while this is a snapshot" elseif d.dir and busyOf(d.dir) then "A change is running" else nil
	if d.kind == "session" then
		local x = sessionOf(p, d.id)
		local trail = copy(x.path)
		table.insert(trail, x.title or x.issue)
		local box = veil(root, table.concat(trail, " › "), close)
		kit.el(box, "title", "h2", { class = "rhb-dialog-title", text = table.concat(trail, " › ") })
		kit.el(box, "meta", "p", { class = "rhb-muted", text = `{p.name} · {x.origin or "Regular slot"} · {x.issue}` })
		kit.el(box, "phase", "div", { class = "rhb-strong", text = if x.since and x.since ~= "" then `{x.activity and x.activity.label or "Working"} · {x.since}` else (x.activity and x.activity.label or "Working") })
		local well = kit.el(box, "latest", "div", { class = "rhb-well" })
		kit.el(well, "label", "div", { class = "rhb-muted", text = "Latest activity" })
		kit.el(well, "text", "div", { text = if x.latest and x.latest ~= "" then cap(x.latest) else "Nothing reported yet" })
		if x.state and x.state ~= "working" and x.state ~= "running" then
			kit.el(box, "state", "p", { class = "rhb-diag", ["data-tone"] = x.tone, text = cap(x.state) })
		end
		local row = actions(box, "Close", close)
		if type(x.pane) == "number" then
			kit.button(row, "tab", { class = "rhd-button", on = { click = function(ui: PaneUI, ev: PaneEvent)
				sendOpen(ui, ev.key, "item", x.id)
			end } }, nil, "Show tab")
		end
		return
	elseif d.kind == "start" then
		local n = d.slots
		local box = veil(root, `Start {p.name}`, close)
		kit.el(box, "title", "h2", { class = "rhb-dialog-title", text = `Start {p.name}` })
		stepper(box, n, function(ui, ev, by)
			d.slots = n + by
			sendPreview(ui, ev.key, d.dir, d.slots)
			render(ui)
		end)
		previewLines(box, d.dir, n)
		local row = actions(box, "Cancel", close)
		commit(row, "Start loop", "primary", why, function(ui, ev)
			local back = d.back
			dlg = nil
			sendAct(ui, ev.key, "start", p.dir, tostring(n))
			sendPreview(ui, ev.key)
			render(ui)
			refocus(ui, back)
		end)
		return
	elseif d.kind == "restart" then
		local box = veil(root, `Restart {p.name}?`, close)
		kit.el(box, "title", "h2", { class = "rhb-dialog-title", text = `Restart {p.name}?` })
		kit.el(box, "lead", "p", { class = "rhb-muted", text = "Keep the current slots and reconnect to active sessions." })
		local row = actions(box, "Cancel", close)
		commit(row, "Restart", "primary", why, function(ui, ev)
			local back = d.back
			dlg = nil
			sendAct(ui, ev.key, "ctl", p.dir, "restart")
			render(ui)
			refocus(ui, back)
		end)
		return
	elseif d.kind == "edit" then
		local title = `{p.name} · Project settings`
		local box = veil(root, title, close)
		kit.el(box, "title", "h2", { class = "rhb-dialog-title", text = title })
		forms.editBody(box, p, close, function(ui: PaneUI, key: string)
			sendOpen(ui, key, "settings", p.dir)
		end)
		return
	elseif d.kind == "setup" then
		local title = `Set up {p.name}`
		local box = veil(root, title, close)
		kit.el(box, "title", "h2", { class = "rhb-dialog-title", text = title })
		forms.setupBody(box, p, close)
		return
	elseif d.kind == "remove" then
		local title = `Remove {p.name} from Roundhouse?`
		local box = veil(root, title, close)
		kit.el(box, "title", "h2", { class = "rhb-dialog-title", text = title })
		kit.el(box, "lead", "p", { class = "rhb-muted", text = "Only the list changes: its checkout, its kata project and a loop running there are untouched. Add it again any time." })
		local row = actions(box, "Cancel", close)
		commit(row, "Remove", "danger", why, function(ui, ev)
			local back = d.back
			dlg = nil
			sendProj(ui, ev.key, { op = "remove", dir = p.dir })
			render(ui)
			refocus(ui, back)
		end)
		return
	end
	-- Stop (one project's, or All loops'), and All loops' Start, Restart and update: each names its targets
	local bulk = d.kind ~= "stop"
	local act = if d.kind == "all-start" then "start" elseif d.kind == "all-restart" then "restart" elseif d.kind == "update" then "update" else "stop"
	local targets = d.targets or { d.dir }
	local names, gone = namesOf(targets)
	local n = #targets - #gone
	local verb = if act == "start" then "Start" elseif act == "restart" then "Restart" elseif act == "update" then "Update and restart" else "Stop"
	local title = if d.kind == "stop" then `Stop {p.name}?` else `{verb} {plural(#targets, "loop")}?`
	local box = veil(root, title, close)
	kit.el(box, "title", "h2", { class = "rhb-dialog-title", text = title })
	kit.el(box, "lead", "p", { class = "rhb-muted", text = if n > 0 then (if d.kind == "stop" then (buttonOf(p, "stop").confirm.lead or names) else names) else "None of them is listed now." })
	for i, g in gone do
		kit.el(box, "gone" .. i, "p", { class = "rhb-diag", ["data-tone"] = "warning", role = "status", text = `{g} is no longer listed: it will be skipped.` })
	end
	if act == "stop" then
		local group = kit.el(box, "choices", "div", { class = "rhb-choices", role = "radiogroup", ["aria-label"] = "How to stop", keys = { up = "prev", down = "next" }, on = {
			shortcut = function(ui: PaneUI, ev: PaneEvent)
				d.choice = if d.choice == "stop" then "stop-now" else "stop"
				render(ui)
				ui.focus(`{ev.key}/{d.choice}`)
			end,
		} })
		local offered: { string } = { "stop", "stop-now" }
		if d.kind == "stop" then
			offered = {}
			for _, c in buttonOf(p, "stop").confirm.choices do
				table.insert(offered, c.act)
			end
			table.sort(offered, function(a, b)
				return a == "stop" and b ~= "stop"
			end)
		end
		for _, a in offered do
			local c = CHOICE[a]
			local on = d.choice == a
			local b = kit.el(group, a, "button", { class = "rhb-choice", type = "button", role = "radio", ["aria-checked"] = if on then "true" else "false", tabindex = if on then "0" else "-1", on = {
				click = function(ui: PaneUI, _ev: PaneEvent)
					d.choice = a
					render(ui)
				end,
			} })
			kit.el(b, "mark", "span", { class = "rhb-radio", ["aria-hidden"] = "true" })
			local t = kit.el(b, "text", "span", { class = "rhb-choice-text" })
			kit.el(t, "label", "span", { class = "rhb-strong", text = c.label })
			kit.el(t, "what", "span", { class = "rhb-muted", text = c.what })
		end
	elseif act == "start" then
		kit.el(box, "what", "p", { class = "rhb-muted", text = "Each starts at the slots it last ran with. New workers may increase spend." })
	else
		kit.el(box, "what", "p", { class = "rhb-muted", text = "Each keeps its slots and reconnects to its active sessions." })
	end
	local row = actions(box, "Cancel", close)
	commit(row, verb, if act == "stop" then "danger" else "primary", if n == 0 then "Nothing to act on" else (if offline() then why else (if not bulk then why else nil)), function(ui, ev)
		local back = d.back
		local a = if act == "stop" then d.choice else act
		dlg = nil
		if bulk then
			notes["*"] = nil
			sendAct(ui, ev.key, "all", "", a .. "\n" .. table.concat(targets, "\n"))
		else
			sendAct(ui, ev.key, "ctl", p.dir, a)
		end
		render(ui)
		refocus(ui, back)
	end)
end

-- ── the head ────────────────────────────────────────────────────────────────────────────────────────────────────────
local function allMenu(ui: PaneUI, ev: PaneEvent)
	local function row(id: string, label: string, act: string, destructive: boolean?): any
		local n = #targetsOf(act)
		return { id = id, label = label, keys = tostring(n), disabled = n == 0 or busyOf("*") ~= nil, destructive = destructive }
	end
	menuOn = "*"
	ui.menu(ev.key, { row("all-start", "Start stopped loops…", "start"), row("all-restart", "Restart active loops…", "restart"), "-",
		row("all-stop", "Stop active loops…", "stop", true) })
	render(ui)
end

local function head(root: any, s: any)
	local h = kit.el(root, "head", "header", { class = "rhb-head" })
	kit.el(h, "title", "span", { class = "rhb-title", text = "Roundhouse" })
	if s and #s.projects > 0 and s.summary then
		local m = s.summary
		local sum = kit.el(h, "summary", "div", { class = "rhb-summary" })
		local function part(key: string, strong: string, rest: string, cls: string?, title: string?)
			local x = kit.el(sum, key, "span", { class = cls, title = title })
			kit.el(x, "b", "b", { text = strong })
			kit.el(x, "t", "span", { text = rest })
		end
		part("running", `{m.running}/{m.projects}`, " running")
		if m.slots > 0 then
			part("busy", `{m.busy}/{m.slots}`, " slots busy")
		end
		if (m.extra or 0) > 0 then
			kit.el(sum, "extra", "span", { class = "rhb-info", text = `+{m.extra} extra` })
		end
		part("spend", m.spend.text, if m.spend.partial then " today · partial" else " today", nil,
			if m.spend.partial then "Some sessions' costs aren't known: the total counts only the known ones" else nil)
	end
	local acts = kit.el(h, "actions", "div", { class = "rhb-head-actions" })
	if s and #s.projects > 0 then
		kit.button(acts, "all", { class = "rhd-button rhb-menu-button", ["aria-haspopup"] = "menu", ["aria-expanded"] = if menuOn == "*" then "true" else "false",
			disabled = offline(), title = if offline() then "Loop controls are unavailable while this is a snapshot" else nil, on = {
				click = function(ui: PaneUI, ev: PaneEvent)
					if not offline() then
						allMenu(ui, ev)
					end
				end,
				menu = function(ui: PaneUI, ev: PaneEvent)
					menuOn = nil
					local kind = ev.value
					local act = if kind == "all-start" then "start" elseif kind == "all-restart" then "restart" elseif kind == "all-stop" then "stop" else nil
					if act and not offline() then
						local targets = targetsOf(act)
						if #targets > 0 then
							open(kind, ev.key, { targets = targets, choice = "stop" })
						end
					end
					render(ui)
					if not act then
						ui.focus(ev.key)
					end
				end,
			} }, "chev", "All loops")
		-- the page's one primary action, but not while a dialog's or a page's own decision is the one to make
		kit.button(acts, "add", { class = "rhd-button", ["data-variant"] = if dlg or Boost and Boost.dir() or nav.entry ~= "overview" then nil else "primary", disabled = offline(), on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				go(ui, ev.key, "add")
			end,
		} }, "plus", "Add project")
	end
	kit.button(acts, "settings", { class = "rhd-button rhb-icon-button", ["aria-label"] = "Roundhouse settings", title = "Roundhouse settings", on = {
		click = function(ui: PaneUI, ev: PaneEvent)
			go(ui, ev.key, "settings")
		end,
	} }, "gear")
end

-- ── the table ───────────────────────────────────────────────────────────────────────────────────────────────────────
-- Main's health as the table says it: Passing, Failing, Checking, Not verified; "—" with no read.
local MAIN_WORD = { ok = "Passing", failing = "Failing", checking = "Checking" }
local function mainWord(p: any): string
	return if p.main then MAIN_WORD[p.main.text] or cap(p.main.text) else "—"
end

local function money(t: any): number?
	return if type(t) == "table" and type(t.text) == "string" then tonumber(string.match(t.text, "[%d%.]+")) else nil
end

local function sortKey(p: any, col: string): any
	if col == "name" then
		return string.lower(p.name)
	elseif col == "loop" then
		return if p.loop then p.loop.text else nil
	elseif col == "slots" then
		return if p.marks then p.marks.busy + (p.marks.extra or 0) else nil
	elseif col == "ready" then
		return p.ready
	elseif col == "main" then
		return if p.main then mainWord(p) else nil
	elseif col == "today" then
		return money(p.today)
	end
	return nil
end

-- The projects in the table's order: the listed order, else by the sorted column (an unknown value last, ties as listed).
local function ordered(list: { any }): { any }
	local out = copy(list)
	if sortBy.col == "" then
		return out
	end
	local at = {}
	for i, p in list do
		at[p.dir] = i
	end
	table.sort(out, function(a, b)
		local x, y = sortKey(a, sortBy.col), sortKey(b, sortBy.col)
		if x == nil or y == nil or x == y then
			if (x == nil) ~= (y == nil) then
				return y == nil
			end
			return at[a.dir] < at[b.dir]
		end
		if sortBy.desc then
			return x > y
		end
		return x < y
	end)
	return out
end

local function headRow(tbl: any, list: { any })
	local hr = kit.el(tbl, "head", "div", { class = "rhb-tr rhb-th-row", role = "row" })
	local foldable, allOpen = false, true
	for _, p in list do
		if #(p.sessions or {}) > 0 then
			foldable = true
			allOpen = allOpen and isOpen(p)
		end
	end
	for i, c in COLS do
		local sorted = sortBy.col == c.id
		local th = kit.el(hr, c.id, "div", { class = if c.num then "rhb-th rhb-num" else "rhb-th", role = "columnheader",
			["aria-sort"] = if sorted then (if sortBy.desc then "descending" else "ascending") else nil })
		if i == 1 and foldable then
			kit.button(th, "fold", { class = "rhb-foldall", ["aria-label"] = if allOpen then "Collapse all projects" else "Expand all projects",
				title = if allOpen then "Collapse all projects" else "Expand all projects", on = {
					click = function(ui: PaneUI, _ev: PaneEvent)
						for _, p in list do
							if #(p.sessions or {}) > 0 then
								folds[p.dir] = not allOpen
							end
						end
						render(ui)
					end,
				} }, if allOpen then "shrink" else "expand")
		end
		kit.el(th, "sort", "button", { class = "rhb-sort", type = "button", text = if sorted then `{c.label} {if sortBy.desc then "↓" else "↑"}` else c.label,
			["aria-label"] = `Sort by {c.label}`, on = {
				click = function(ui: PaneUI, _ev: PaneEvent)
					sortBy.desc = sortBy.col == c.id and not sortBy.desc
					sortBy.col = c.id
					render(ui)
				end,
			} })
	end
	kit.el(hr, "acts", "div", { class = "rhb-th", role = "columnheader", ["aria-label"] = "Controls" })
end

local function marks(cell: any, p: any)
	local m = p.marks
	if m then
		local box = kit.el(cell, "marks", "span", { class = "rhb-marks", role = "img", tabindex = "0", ["aria-label"] = m.text, title = m.text })
		for i = 1, math.min(math.max(m.slots, m.busy), 24) do
			kit.el(box, i, "i", { ["data-busy"] = if i <= m.busy then "true" else nil })
		end
		for i = 1, math.min(m.extra or 0, 12) do
			kit.el(box, "x" .. i, "i", { ["data-extra"] = "true" })
		end
	end
	-- an offer, not occupied capacity: more slots that would start work now (the same preview as the Project block's Queue)
	local b = p.boost
	if b then
		local off = offline()
		local opener = kit.button(cell, "boost", { class = "rhb-boost", ["aria-haspopup"] = "dialog", disabled = off,
			["aria-label"] = `Add slots to {p.name}: {plural(b.add, "more issue")} can start now`,
			title = if off then "Loop controls are unavailable while this is a snapshot" else `{plural(b.add, "more issue")} can start now if you add {plural(b.add, "slot")}`, on = {
				click = function(ui: PaneUI, ev: PaneEvent)
					Boost = Boost or require("boost")
					Boost.open(ui, p.dir, ev.key, "shell/head/actions/add", render)
				end,
			} }, nil, `+{b.add} more?`)
		if Boost then
			Boost.opener(opener.key)
		end
	end
end

local function menuRows(p: any, quick: any): { any }
	local rows: { any } = {}
	local running = busyOf(p.dir)
	local off = offline()
	for _, b in p.buttons or {} do
		if MENU_LABEL[b.act] and not (quick and quick.act == b.act) then
			local label = MENU_LABEL[b.act]
			table.insert(rows, { id = b.act, label = if running then `{label} (a change is running)` else label, disabled = running ~= nil or off, destructive = b.act == "stop" or nil })
		end
	end
	if p.listed then
		if #rows > 0 then
			table.insert(rows, "-")
		end
		local locked = running ~= nil or off
		local w = work()
		local syncing = (type(w.syncing) == "table" and w.syncing[p.dir] ~= nil) or busyOf(`proj:sync:{p.dir}`) ~= nil
		local list: { string } = {}
		for _, x in shell().projects do
			if x.listed then
				table.insert(list, x.dir)
			end
		end
		local at = table.find(list, p.dir) or 1
		local moving = busyOf(`proj:move:{p.dir}`) ~= nil
		table.insert(rows, { id = "open-project", label = "Open Project" })
		table.insert(rows, { id = "edit", label = "Project settings…", disabled = locked })
		if p.sync then
			table.insert(rows, { id = "sync", label = if syncing then "Syncing…" else if p.sync.text then `Sync now · {p.sync.text}` else "Sync now", disabled = locked or syncing })
		end
		table.insert(rows, "-")
		table.insert(rows, { id = "move-up", label = "Move up", disabled = locked or moving or at <= 1 })
		table.insert(rows, { id = "move-down", label = "Move down", disabled = locked or moving or at >= #list })
		table.insert(rows, "-")
		table.insert(rows, { id = "remove", label = "Remove…", disabled = locked, destructive = true })
	end
	return rows
end

local function controls(cell: any, p: any)
	local quick = quickOf(p)
	local running = busyOf(p.dir)
	local off = offline()
	local box = kit.el(cell, "ctl", "div", { class = "rhb-ctl" })
	if quick then
		local mine = running ~= nil and running == quick.act
		kit.button(box, "quick", { class = "rhb-quick", ["aria-busy"] = if mine then "true" else nil, disabled = running ~= nil or off,
			title = if off then "Loop controls are unavailable while this is a snapshot" elseif running and not mine then "A change is running" else nil,
			["aria-label"] = `{QUICK[quick.act]} {p.name}`, on = {
				click = function(ui: PaneUI, ev: PaneEvent)
					press(ui, ev.key, p, quick.act)
				end,
			} }, nil, if mine then `{QUICK[quick.act]}…` else QUICK[quick.act])
	end
	local rows = menuRows(p, quick)
	if #rows == 0 then
		return
	end
	local b = kit.button(box, "menu", { class = if quick then "rhb-more" else "rhb-manage", ["aria-haspopup"] = "menu", ["aria-label"] = `{p.name} controls`,
		["aria-expanded"] = if menuOn == p.dir then "true" else "false",
		title = if running then "A change is running" else nil, on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				menuOn = p.dir
				ui.menu(ev.key, menuRows(p, quickOf(p)))
				render(ui)
			end,
			menu = function(ui: PaneUI, ev: PaneEvent)
				menuOn = nil
				local now = project(p.dir)
				if ev.value ~= "" and now then
					press(ui, ev.key, now, ev.value)
				else
					render(ui)
				end
				if ev.value == "" then
					ui.focus(ev.key)
				end
			end,
		} }, if quick then "more" else "chev", if quick then nil else (if running then "Manage…" else "Manage"))
	if want == `ctl {p.dir}` then
		wantKey = b.key
	end
end

local function flight(group: any, p: any)
	local list = kit.el(group, "flight", "div", { class = "rhb-flight", role = "group", id = `flight-{p.dir}`, ["aria-label"] = `{p.name}'s sessions` })
	for _, x in p.sessions do
		local act = if type(x.activity) == "table" then x.activity else { key = "unknown", label = "Working" }
		local full = copy(x.path)
		table.insert(full, x.title or x.issue)
		local b = kit.el(list, x.id, "button", { class = "rhb-task", type = "button", ["data-origin"] = if x.origin and x.origin ~= "Regular slot" then "extra" else nil,
			title = `{table.concat(full, " › ")} · {phaseOf(x)}{if x.latest and x.latest ~= "" then " · " .. x.latest else ""} · {x.origin or "Regular slot"}`, on = {
				click = function(ui: PaneUI, ev: PaneEvent)
					open("session", ev.key, { dir = p.dir, id = x.id })
					render(ui)
				end,
			} })
		kit.glyph(b, "icon", ACTIVITY[act.key] or "code", "rhb-task-icon")
		kit.el(b, "phase", "span", { class = "rhb-phase", text = phaseOf(x) })
		local trail = kit.el(b, "trail", "span", { class = "rhb-trail" })
		for i, a in x.path or {} do
			kit.el(trail, "a" .. i, "span", { class = "rhb-ancestor", text = a })
			kit.glyph(trail, "s" .. i, "chev-r", "rhb-crumb")
		end
		kit.el(trail, "leaf", "span", { class = "rhb-leaf", text = x.title or x.issue })
		if x.latest and x.latest ~= "" then
			kit.el(b, "latest", "span", { class = "rhb-latest", text = cap(x.latest) })
		end
	end
	if (p.more or 0) > 0 then
		kit.el(list, "more", "div", { class = "rhs-more rhb-more-line", text = `{p.more} more not shown` })
	end
end

local function projectRow(tbl: any, p: any)
	local group = kit.el(tbl, p.dir, "div", { class = "rhb-group", role = "rowgroup" })
	local row = kit.el(group, "row", "div", { class = "rhb-tr rhb-project", role = "row", ["data-main"] = if p.main and p.main.tone == "error" then "error" else nil })
	local name = kit.el(row, "name", "div", { class = "rhb-td rhb-name", role = "cell" })
	local has = #(p.sessions or {}) > 0
	local opened = isOpen(p)
	local id: any = nil
	if has then
		id = kit.el(name, "id", "button", { class = "rhb-identity", type = "button", ["aria-expanded"] = if opened then "true" else "false", ["aria-controls"] = `flight-{p.dir}`,
			title = `{p.name} · {plural(#p.sessions, "session")} in flight`, on = {
				click = function(ui: PaneUI, _ev: PaneEvent)
					folds[p.dir] = not opened
					render(ui)
				end,
			} })
		kit.glyph(id, "chev", "chev-r", if opened then "rhb-chev open" else "rhb-chev")
	else
		id = kit.el(name, "id", "div", { class = "rhb-identity", tabindex = "-1" })
		kit.el(id, "spacer", "span", { class = "rhb-chev", ["aria-hidden"] = "true" })
	end
	local names = kit.el(id, "names", "span", { class = "rhb-names" })
	kit.el(names, "name", "span", { class = "rhb-project-name", text = p.name })
	kit.el(names, "path", "span", { class = "rhb-path", title = p.path, text = p.path })
	if want == `row {p.dir}` then
		wantKey = id.key
	end
	local loop = p.loop or { key = "unknown", text = cap(p.badge and p.badge.text), tone = p.badge and p.badge.tone }
	local lc = kit.el(row, "loop", "div", { class = "rhb-td", role = "cell" })
	local ls = kit.el(lc, "state", "span", { class = "rhb-loop", ["data-tone"] = loop.tone, ["data-state"] = loop.key })
	kit.el(ls, "dot", "i", { class = "rhb-dot", ["aria-hidden"] = "true" })
	kit.el(ls, "text", "span", { text = loop.text })
	marks(kit.el(row, "slots", "div", { class = "rhb-td", role = "cell" }), p)
	kit.el(row, "ready", "div", { class = "rhb-td rhb-num", role = "cell", text = if type(p.ready) == "number" then tostring(p.ready) else "—" })
	kit.el(row, "main", "div", { class = "rhb-td rhb-main", role = "cell", ["data-tone"] = if p.main and p.main.tone == "error" then "error" else nil, text = mainWord(p) })
	kit.el(row, "today", "div", { class = "rhb-td rhb-num", role = "cell", title = if p.today and p.today.partial then "Some sessions' costs aren't known" else nil,
		text = if p.today then p.today.text else "—" })
	controls(kit.el(row, "acts", "div", { class = "rhb-td rhb-acts", role = "cell" }), p)
	local w = work()
	local ops = if type(w.ops) == "table" then w.ops else {}
	local function opErr(op: string): string?
		local o = ops[`{op} {p.dir}`]
		return if type(o) == "table" and o.error then `Can't {op} it: {o.error}` else nil
	end
	local syncErr = if type(w.syncFailed) == "table" then w.syncFailed[p.dir] else nil
	local why = (type(w.failed) == "table" and w.failed[p.dir]) or (if syncErr then `Sync failed: {syncErr}` else nil) or opErr("move") or opErr("remove") or notes[p.dir]
	if why then
		kit.el(group, "note", "div", { class = if notes[p.dir] then "rhb-row-note" else "rhb-row-note rhd-fail", role = if notes[p.dir] then "status" else "alert", text = why })
	end
	local run = if type(w.setups) == "table" then w.setups[p.dir] else nil
	if type(run) == "table" and not run.busy and not (dlg and dlg.kind == "setup" and dlg.dir == p.dir) then
		local sn = kit.el(group, "setup-note", "div", { class = if run.error then "rhb-row-note rhd-fail" else "rhb-row-note", role = if run.error then "alert" else "status" })
		kit.el(sn, "text", "span", { text = if run.error then `Set up failed: {run.error}` else "Set up finished" })
		kit.button(sn, "show", { class = "rhb-link", on = { click = function(ui: PaneUI, ev: PaneEvent)
			forms.openSetup(p.dir)
			open("setup", "", { dir = p.dir, name = p.name }) -- its Show button goes while the dialog is open: no focus to return to
			render(ui)
		end } }, nil, "Show")
	end
	if has and opened then
		flight(group, p)
	end
end

-- The last All loops action's outcome by project: what failed and what was skipped, until Dismiss.
local function outcome(parent: any)
	local done = work().all
	if type(done) ~= "table" or (#(done.failed or {}) == 0 and #(done.skipped or {}) == 0) then
		return
	end
	local said = done.label or ""
	for _, x in done.failed or {} do
		said ..= `\n{x.dir}\n{x.text}`
	end
	for _, x in done.skipped or {} do
		said ..= `\n{x.dir}\n{x.text}`
	end
	if said == dismissed then
		return
	end
	local f = kit.el(parent, "outcome", "div", { class = "rhd-notice rhb-outcome", role = "alert", ["data-tone"] = if #(done.failed or {}) > 0 then "error" else "warning" })
	local t = kit.el(f, "text", "div", { class = "rhd-notice-text" })
	kit.el(t, "head", "span", { class = "rhb-strong", text = `{done.label}: {plural(#(done.failed or {}) + #(done.skipped or {}), "project")} didn't` })
	local function line(i: string, x: any, what: string)
		local p = project(x.dir)
		kit.el(t, i, "span", { class = "rhd-what", text = `{if p then p.name else (string.match(x.dir, "([^/]+)/*$") or x.dir)}: {what}{x.text}` })
	end
	for i, x in done.failed or {} do
		line("f" .. i, x, "")
	end
	for i, x in done.skipped or {} do
		line("s" .. i, x, "skipped: ")
	end
	kit.button(f, "dismiss", { class = "rhd-button", on = {
		click = function(ui: PaneUI, _ev: PaneEvent)
			dismissed = said
			render(ui)
		end,
	} }, nil, "Dismiss")
end

local function projectTable(parent: any, s: any)
	local box = kit.el(parent, "loops", "section", { class = "rhb-loops", ["aria-label"] = "Projects" })
	outcome(box)
	if notes["*"] then
		kit.el(box, "note", "div", { class = "rhb-row-note", role = "status", text = notes["*"] })
	end
	local list = ordered(s.projects)
	local tbl = kit.el(box, "table", "div", { class = "rhb-table", role = "table", ["aria-label"] = "Projects" })
	headRow(tbl, list)
	for _, p in list do
		projectRow(tbl, p)
	end
	if s.more and s.more.projects > 0 then
		kit.el(box, "more", "div", { class = "rhs-more", text = `{plural(s.more.projects, "more project")} not shown` })
	end
end

-- ── the global lists ────────────────────────────────────────────────────────────────────────────────────────────────
local function needsList(side: any, s: any)
	local sec = kit.el(side, "needs", "section", { class = "rhb-side-list rhb-inbox", ["aria-label"] = "Needs you" })
	local h = kit.el(sec, "heading", "div", { class = "rhb-side-head" })
	kit.el(h, "title", "h2", { text = "Needs you" })
	local n = #s.needs + ((s.more and s.more.needs) or 0)
	if n > 0 then
		kit.el(h, "count", "span", { class = "rhb-counter", text = tostring(n) })
	end
	if #s.needs == 0 then
		kit.el(sec, "none", "div", { class = "rhb-empty-line", text = "Nothing needs you" })
		return
	end
	-- oldest first: the order they're listed in keeps each project's own, so sort by age where it's known
	for _, x in s.needs do
		local b = kit.el(sec, x.id, "button", { class = "rhb-event", type = "button", title = if x.why and x.why ~= "" then `{x.title} · {x.why}` else x.title, on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				sendOpen(ui, ev.key, "need", x.id)
			end,
		} })
		kit.glyph(b, "icon", NEED_ICON[x.kind] or "warn", "rhb-event-icon rhb-warn")
		local t = kit.el(b, "text", "span", { class = "rhb-event-text" })
		kit.el(t, "subject", "span", { class = "rhb-subject", text = x.title })
		kit.el(t, "sub", "span", { class = "rhb-event-sub", text = if x.type and x.type ~= "" then `{x.project} · {x.type}` else x.project })
		kit.el(b, "age", "span", { class = "rhb-age", text = x.age or "" })
	end
end

local function activityList(side: any, s: any)
	local sec = kit.el(side, "activity", "section", { class = "rhb-side-list rhb-updates", ["aria-label"] = "Activity" })
	local h = kit.el(sec, "heading", "div", { class = "rhb-side-head" })
	kit.el(h, "title", "h2", { text = "Activity" })
	local rows = s.activity or {}
	local today = #rows > 0
	for _, x in rows do
		today = today and x.day == "Today"
	end
	if today then
		kit.el(h, "when", "span", { class = "rhb-muted rhb-push", text = "Today" })
	end
	if #rows == 0 then
		kit.el(sec, "none", "div", { class = "rhb-empty-line", text = "Nothing has happened yet" })
		return
	end
	for _, x in rows do
		local props: any = { class = "rhb-event", title = if x.detail ~= "" then `{x.event} · {x.detail}` else x.event }
		local tag = "div"
		if x.issue then
			tag, props.type = "button", "button"
			props.on = { click = function(ui: PaneUI, ev: PaneEvent)
				sendOpen(ui, ev.key, "issue", `{x.dir}\n{x.issue}`)
			end }
		end
		local b = kit.el(sec, x.id, tag, props)
		kit.glyph(b, "icon", x.icon or "info", "rhb-event-icon")
		local t = kit.el(b, "text", "span", { class = "rhb-event-text" })
		kit.el(t, "subject", "span", { class = "rhb-subject", ["data-tone"] = x.tone, text = `{x.project} · {x.event}` })
		if x.detail and x.detail ~= "" then
			kit.el(t, "sub", "span", { class = "rhb-event-sub", text = x.detail })
		end
		kit.el(b, "age", "span", { class = "rhb-age", text = x.age or "" })
	end
end

-- ── the pages ───────────────────────────────────────────────────────────────────────────────────────────────────────

local function pageView(root: any)
	local page = kit.el(root, "page", "main", { class = "rhb-page", ["aria-label"] = if nav.entry == "add" then "Add project" else "Settings" })
	local bar = kit.el(page, "bar", "div", { class = "rhb-page-bar" })
	local back = kit.button(bar, "back", { class = "rhd-button", on = {
		click = function(ui: PaneUI, ev: PaneEvent)
			go(ui, ev.key, "overview")
		end,
	} }, "back", "Dashboard")
	if want == "page" then
		wantKey = back.key
	end
	if nav.entry == "add" then
		forms.addPage(page)
	elseif nav.entry == "settings" then
		forms.settingsPage(page)
	end
end

local function foot(root: any, s: any)
	local f = kit.el(root, "foot", "footer", { class = "rhb-foot" })
	local stale = offline() or (s and s.head.stale)
	kit.el(f, "dot", "i", { class = "rhb-dot", ["data-tone"] = if stale then "warning" else "success", ["aria-hidden"] = "true" })
	kit.el(f, "fresh", "span", { class = "rhb-fresh", role = "status", text = if model.state == "stale" then "Stale snapshot" else cap(s and s.head.updated or "") })
	local u = s and s.all and s.all.update
	if u and #targetsOf("update") > 0 then
		kit.button(f, "update", { class = "rhb-link", disabled = offline(), title = u.text, on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				if not offline() then
					open("update", ev.key, { targets = targetsOf("update") })
					render(ui)
				end
			end,
		} }, "chev-r", "Update available")
	end
end

local function retryButton(parent: any, label: string)
	kit.button(parent, "retry", { class = "rhd-button", on = {
		click = function(ui: PaneUI, _ev: PaneEvent)
			ui.send(_ev.key, "retry", tostring(model.rev))
		end,
	} }, nil, label)
end

local function draw(root0: any, _ui: PaneUI)
	if model.v ~= PROTOCOL then
		kit.el(root0, "version", "div", { class = "rhd-banner", role = "alert", ["data-tone"] = "error", text = "This Roundhouse host runs a different version: reload the plugin (or restart Tern)" })
		return
	end
	local s = shell()
	if s then
		settle()
		if nav.entry ~= "overview" and nav.entry ~= "add" and nav.entry ~= "settings" then
			if project(nav.entry) then
				want = `row {nav.entry}` -- a saved reveal of a project: its row on the table
			end
			nav.entry = "overview"
		end
	end
	local root = kit.el(root0, "shell", "div", { class = "rhd rhb", ["aria-label"] = "Roundhouse dashboard" })
	head(root, s)
	if not s then
		local acts = kit.empty(root, "offline", {}, "Roundhouse isn't connected", "This shows what the roundhouse plugin reports. Reconnect reads it again.", "repeat")
		if model.error and model.error ~= "" then
			kit.el(root, "offline-error", "code", { class = "rhd-fail", role = "alert", text = model.error })
		end
		retryButton(acts, "Reconnect")
		return
	end
	if offline() then
		local banner = kit.el(root, "banner", "div", { class = "rhb-callout", role = "status", ["data-tone"] = if s.head.error then "error" else "warning" })
		kit.el(banner, "text", "span", { class = "rhb-callout-text", text = if s.head.error then `Offline · {s.head.error}. Loop controls are unavailable.`
			else `Offline · Last snapshot {model.age or "a while"} ago. Loop controls are unavailable.` })
		retryButton(banner, "Reconnect")
	end
	if nav.entry ~= "overview" then
		pageView(root)
	elseif #s.projects == 0 then
		local box = kit.el(root, "empty", "div", { class = "rhb-empty" })
		kit.el(box, "title", "h2", { text = "No projects yet" })
		kit.el(box, "lead", "p", { class = "rhb-muted", text = "Add a checkout to monitor it here. Its loop stays stopped." })
		kit.button(box, "add", { class = "rhd-button", ["data-variant"] = "primary", disabled = offline(), on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				go(ui, ev.key, "add")
			end,
		} }, nil, "Add project")
	else
		local desk = kit.el(root, "desk", "div", { class = "rhb-desk" })
		projectTable(desk, s)
		local side = kit.el(desk, "side", "aside", { class = "rhb-side", ["aria-label"] = "Across all projects" })
		needsList(side, s)
		activityList(side, s)
	end
	foot(root, s)
	if dlg and nav.entry == "overview" and #s.projects > 0 then
		dialog(root)
	end
	if Boost and Boost.dir() and nav.entry == "overview" and #s.projects > 0 then
		local dir = Boost.dir() :: string
		local bp = project(dir)
		local words = work().boosts
		Boost.draw(root, { dir = dir, name = if bp then bp.name else dir, named = true, offer = if bp then bp.boost else nil, word = if type(words) == "table" then words[dir] else nil, render = render,
			send = function(ui: PaneUI, key: string, req: any)
				ui.send(key, "boost", json.encode(req))
			end })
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
	if Boost then
		Boost.after(ui)
	end
	if want then
		if wantKey then
			ui.focus(wantKey)
			if string.sub(want, 1, 4) == "row " then
				ui.scroll_into_view(wantKey, "nearest")
			end
		end
		-- a saved project's new checkout isn't on the table until the poll after it: its Manage button takes focus then
		if not (string.sub(want, 1, 4) == "ctl " and not wantKey and not project(string.sub(want, 5))) then
			want = nil
		end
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
	offline = offline,
	stepper = stepper,
	render = function(ui: PaneUI)
		render(ui)
	end,
	-- forms.luau's moves: overview, add, settings, or a project's dir (Add's Open <name>: its row on the table)
	go = function(ui: PaneUI, key: string, id: string)
		if project(id) then
			reveal(ui, key, id)
			render(ui)
		else
			go(ui, key, id)
		end
	end,
})

-- Where an entry point asked the dashboard to open (the host's go: { seq, entry, session?, confirm?, followed? }), followed
-- once per seq, at mount or on an update, and never once the host marks it followed: a project's row shown (unfolded,
-- focused), with its session's details open (session: its row id) or its Stop dialog (confirm stop); an All loops
-- dialog (entry overview, confirm all-start, all-restart or all-stop); Add project or Settings. Following sends nothing.
local followed: number? = nil
local acked: number? = nil -- the last followed seq the host was told of
local function follow(g: any): boolean
	if type(g) ~= "table" or type(g.seq) ~= "number" or g.seq == followed or g.followed == true or type(g.entry) ~= "string" then
		return false
	end
	followed = g.seq
	dlg = nil
	local p = project(g.entry)
	if p then
		reveal(nil, "", p.dir)
		if type(g.session) == "string" and sessionOf(p, g.session) then
			open("session", "", { dir = p.dir, id = g.session })
		elseif g.confirm == "stop" and buttonOf(p, "stop") then
			stopDialog(p, "")
		end
	elseif g.entry == "add" or g.entry == "settings" then
		nav.entry = g.entry
		if g.entry == "settings" then
			forms.enterSettings(nil, "", "global", true)
		end
	elseif g.entry == "overview" then
		nav.entry = "overview"
		local act = ({ ["all-start"] = "start", ["all-restart"] = "restart", ["all-stop"] = "stop" })[g.confirm or ""]
		if act and #targetsOf(act) > 0 then
			open(g.confirm, "", { targets = targetsOf(act), choice = "stop" })
		end
	end
	return true
end

-- What a reload keeps, beside the navigation (the host keeps it in kv `dashboard`, and hands it back in model.nav.keep at
-- the next mount, in any window): the forms' drafts and page, the table's sort and folds.
local function saved(): any
	local f = {}
	for dir, on in folds do
		f[dir] = on
	end
	return { forms = forms.saved(), table = { sort = sortBy.col, desc = sortBy.desc, folds = f } }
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
		forms.restore(t.forms)
		local tb = t.table
		if type(tb) == "table" then
			for _, c in COLS do
				if tb.sort == c.id then
					sortBy.col = c.id
				end
			end
			sortBy.desc = tb.desc == true
			for dir, on in (if type(tb.folds) == "table" then tb.folds else {}) do
				if type(dir) == "string" and type(on) == "boolean" then
					folds[dir] = on
				end
			end
		end
	end
	kept = json.encode(saved())
end

-- The acts the host's palette may offer now (JSON { [id]: { ev, value } }, the send their button makes), told when that
-- changed. Only called from the event hook, the one place a send is allowed.
local sentActs: string?
local function publish(ui: PaneUI, key: string)
	local out: any = {}
	local s = shell()
	if not s or offline() then
		out.retry = { ev = "retry", value = tostring(model.rev) }
	end
	if dlg and dlg.kind == "session" then
		local x = sessionOf(project(dlg.dir), dlg.id)
		if x and type(x.pane) == "number" then
			out["show-tab"] = { ev = "open", value = `{model.rev}\nitem\n{x.id}` }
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
		local sv = m.nav
		if type(sv) == "table" and type(sv.entry) == "string" then
			nav.entry = sv.entry
		end
		restore(if type(sv) == "table" then sv.keep else nil)
		if m.v == PROTOCOL then
			follow(m.go)
		end
		render(ui)
	end,
	-- a pane UI may send only inside its event hook: nothing is sent from mount or update
	update = function(ui: PaneUI, m: any)
		model = m
		if m.v == PROTOCOL then
			follow(m.go)
		end
		render(ui)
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
		dlg, want, dismissed, menuOn = nil, nil, nil, nil
		table.clear(notes)
		forms.reset()
		if Boost then
			Boost.reset()
		end
	end,
}
