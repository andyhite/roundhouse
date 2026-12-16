--!strict
-- The `sidebar` UI entry: what tern/window/surfaces.luau's model says, drawn with tern.kit's view. It reads nothing and runs nothing:
-- a press is sent to the window half as { ev = "open", value = "<kind> <value>" } (tern/window/surfaces.luau says what each opens).
-- It's the sidebar panel's content and, with model.popover, the status bar indicator's popover (tern/window/surfaces.luau mounts it in
-- statusbar.popover): the same rows, and each project's own Pause or Resume and Stop buttons (the loop controls its summary
-- lists), which only ask the dashboard to press them. A popover keeps no focus of its own to give: Tern leaves it where it was.
-- - Its head, in the status bar popover only (the sidebar panel needs the height for rows, and the status bar
--   indicator already shows the totals): Roundhouse, a badge for a summary that's stale (with its age) or missing, the
--   totals (loops running, busy/slots, how many need you), the tower's own freshness when it isn't "updated just now",
--   and Dashboard. The panel has instead one warning line above the rows while the summary is stale (its age), the
--   tower's own outage or staleness line when it reports one, and, with no summary, the "isn't connected" empty state.
-- - Then, with a summary: in the panel, one section per project that has rows (its scope label and count), its Needs
--   you items then its running sessions, each row two lines: a status icon (its kind's or state's, toned; the word is in
--   the tooltip and aria-label) and the title, then, muted, the issue id and the why (items) or role (sessions); a project
--   with neither isn't shown. The status bar popover keeps flat Needs you (each item's kind, issue id and title, its project and
--   why), Sessions (issue id and title, project, role and state) and Projects (each one's name, busy/slots · state and its
--   needs-you count). Each list's left-out rows are "N more in the dashboard". An item with a tab
--   has a second button that opens its dashboard selection instead. No summary: an empty state; the popover with no project
--   listed, and the panel with no session and nothing needing you: another each.
-- - Keys: every row is a button (Tab, ↵ and Space as ever); ↑/↓, Home and End move between rows. A row's actions also
--   have keys of their own, labelled (ui.shortcut), so the command palette and Keyboard settings list them, with their
--   keys, only while focus is in that row: t Show tab on a row whose item has a tab, d Show in the dashboard on every row.
--   Either, chosen or pressed, sends what the row's own buttons send; outside the rows nothing is claimed.
local kit = tern.kit

local view = kit.view()
local rows: { string } = {} -- the rows' keys in the order drawn, for ↑/↓
local at: string? = nil -- the focused row's key
local CATEGORY = "Roundhouse"
-- Each row's labelled keys, { [row key]: { [chord]: { action, label } } }: as this pass wants them, and as last claimed.
local wanted: { [string]: { [string]: { string } } } = {}
local claimed: { [string]: { [string]: { string } } } = {}

-- Claims the row's keys as wanted, releases those it no longer has; a row gone took its claims with it.
local function claim(ui: PaneUI)
	for key, keys in wanted do
		local had = claimed[key] or {}
		for chord, k in keys do
			local h = had[chord]
			if not h or h[1] ~= k[1] or h[2] ~= k[2] then
				ui.shortcut(key, chord, k[1], { label = k[2], category = CATEGORY })
			end
		end
		for chord in had do
			if not keys[chord] then
				ui.shortcut(key, chord, "")
			end
		end
	end
	claimed, wanted = wanted, {}
end

local function join(parts: { string? }, sep: string?): string
	local out = {}
	for _, p in parts do
		if p and p ~= "" then
			table.insert(out, p)
		end
	end
	return table.concat(out, sep or " · ")
end

-- One icon per session state and per Needs you kind (names Tern's icons already have); a state with no icon of its own
-- takes its tone's. The word itself stays in the row's tooltip and aria-label.
local KIND_ICON = { question = "help", proposal = "file-code", ["agent asks"] = "message", approval = "shield-alert", waiting = "app-window", alert = "warn", blocked = "lock", unknown = "slash-circle" }
local STATE_ICON = { working = "play", idle = "pause", ["asks you"] = "message", ["wants approval"] = "shield-alert", ["needs you"] = "app-window", ["looks stuck"] = "warn", ["provider failing"] = "warn", retrying = "repeat", ["usage limit"] = "clock", ["waiting for verification"] = "clock", checking = "check" }
local TONE_ICON = { success = "play", error = "x-circle", warning = "warn", info = "clock", muted = "pause" }

-- A row's icon part: the state's word may end in " (stale)" or " (partial)".
local function stateIcon(word: string, tone: string): { any }
	return { STATE_ICON[string.match(word, "^(.-) %(") or word] or TONE_ICON[tone] or "info", "icon", tone, word }
end

-- A row: a button that sends `open <target>`; its first line `head` parts, its second `sub` (muted). dash: the item's
-- id when it has a tab (its row's button shows the tab, a second one its dashboard selection). A head that starts with an
-- icon part ({ name, "icon", tone, word }) is the panel's two-line row: line 1 the icon and the title, line 2 `id` then
-- `sub`; the word is in its tooltip and aria-label.
local function row(list: any, key: string, target: string, head: { { any } }, sub: string, dash: string?, controls: { any }?, dir: string?, id: string?)
	local ico = if head[1][2] == "icon" then head[1] else nil
	local r = kit.el(list, key, "div", { class = "rhs-row", on = {
		shortcut = function(ui: PaneUI, ev: PaneEvent)
			ui.send(ev.key, "open", ev.value)
		end,
	} })
	wanted[r.key] = if dash
		then { t = { target, "Show tab" }, d = { "dash " .. dash, "Show in the dashboard" } }
		else { d = { target, "Show in the dashboard" } }
	local b = kit.el(r, "go", "button", {
		class = "rhs-go",
		type = "button",
		title = if ico then join({ ico[4], sub }) else sub,
		["aria-label"] = if ico then join({ ico[4], head[2][1], id, sub }, ", ") else nil,
		on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				ui.send(ev.key, "open", target)
			end,
			focus = function(_ui: PaneUI, ev: PaneEvent)
				at = ev.key
			end,
		},
	})
	table.insert(rows, b.key)
	local line = kit.el(b, "head", "span", { class = "rhs-line" })
	for i, p in head do
		if p[2] == "badge" then
			kit.badge(line, i, p[1], p[3])
		elseif p[2] == "icon" then
			kit.el(line, i, "span", { class = "rhs-ico", icon = p[1], ["data-tone"] = p[3], ["aria-hidden"] = "true" })
		else
			kit.el(line, i, "span", { class = p[2], text = p[1] })
		end
	end
	if ico then
		local meta = kit.el(b, "sub", "span", { class = "rhs-sub rhs-meta" })
		if id then
			kit.el(meta, "id", "span", { class = "rhs-id", text = id })
		end
		kit.el(meta, "why", "span", { class = "rhs-why", text = sub })
	else
		kit.el(b, "sub", "span", { class = "rhs-sub", text = sub })
	end
	if dash then
		kit.button(r, "dash", {
			class = "rhs-dash",
			title = "Show in the dashboard",
			["aria-label"] = "Show in the dashboard",
			on = {
				click = function(ui: PaneUI, ev: PaneEvent)
					ui.send(ev.key, "open", "dash " .. dash)
				end,
			},
		}, "repeat")
	end
	for _, c in controls or {} do
		kit.button(r, c.act, {
			class = "rhs-ctl",
			title = `{c.label} {sub}`,
			["aria-label"] = `{c.label} {head[1][1]}`,
			on = {
				click = function(ui: PaneUI, ev: PaneEvent)
					ui.send(ev.key, "open", `ctl {c.act} {dir}`)
				end,
			},
		}, nil, c.label)
	end
end

-- A section: its title and count, its rows, then how many it leaves out.
local function section(root: any, key: string, title: string, count: number, more: number, fill: (list: any) -> ())
	local box = kit.el(root, key, "section", { class = "rhs-section" })
	local head = kit.el(box, "head", "div", { class = "rhs-section-head" })
	kit.el(head, "title", "span", { class = "rhs-title", text = title })
	kit.el(head, "count", "span", { class = "rhs-count", text = tostring(count) })
	fill(kit.el(box, "list", "div", { class = "rhs-list", role = "list" }))
	if more > 0 then
		kit.el(box, "more", "div", { class = "rhs-more", text = `{more} more in the dashboard` })
	end
end

local function plural(n: number, one: string, many: string?): string
	return `{n} {if n == 1 then one else many or one .. "s"}`
end

local function draw(root0: any, model: any)
	table.clear(rows)
	local s = model.sidebar
	local pop = model.popover
	local root = if pop then kit.el(root0, "pop", "div", { class = "rhs-pop", tabindex = "-1", role = "dialog", ["aria-label"] = "Roundhouse overview" }) else root0
	local head = if pop then kit.el(root, "head", "div", { class = "rhs-head" }) else nil
	if head then
		local top = kit.el(head, "top", "div", { class = "rhs-top" })
		kit.el(top, "name", "span", { class = "rhs-name", text = "Roundhouse" })
		if model.state == "stale" then
			kit.badge(top, "state", `not updated for {model.age}`, "warning")
		elseif model.state == "missing" then
			kit.badge(top, "state", "not connected", "muted")
		end
		kit.button(top, "dashboard", {
			class = "rhs-open",
			title = "Open the Roundhouse dashboard",
			on = {
				click = function(ui: PaneUI, ev: PaneEvent)
					ui.send(ev.key, "open", "dashboard")
				end,
			},
		}, nil, "Dashboard")
	end
	-- the panel has no head: a frozen summary or a tower outage gets one warning line instead (a missing summary is the
	-- empty state below)
	if not pop and s then
		local why = if model.state == "stale" then `Not updated for {model.age}` elseif s.head.stale or s.head.error then s.head.error or s.head.updated else nil
		if why then
			kit.el(root, "notice", "div", { class = "rhs-updated rhs-notice", ["data-tone"] = "warning", text = why })
		end
	end
	if not s then
		kit.empty(root, "empty", {}, "Roundhouse isn't connected", "Its sidebar shows what the roundhouse plugin reports. Install it, or open its dashboard once to start it.", "repeat")
		return
	end
	if head then
		local t = s.totals
		kit.el(head, "totals", "div", { class = "rhs-totals", text = join({ plural(t.loops, "loop") .. " running", `{t.busy}/{t.slots} busy`, `{t.needs} need{if t.needs == 1 then "s" else ""} you` }) })
	end
	if head and (s.head.stale or s.head.error) then
		kit.el(head, "updated", "div", { class = "rhs-updated", ["data-tone"] = "warning", text = s.head.error or s.head.updated })
	end
	-- the panel lists work only; the popover keeps its Projects, which carry the loops' controls
	if if pop then #s.projects == 0 else #s.groups == 0 then
		if pop then
			kit.empty(root, "empty", {}, "No projects yet", "Add a project in the Roundhouse dashboard.", "repeat")
		else
			kit.empty(root, "empty", {}, "Nothing running", "Nothing needs you and no session is running.", "repeat")
		end
		return
	end
	local t = s.totals
	local body = kit.el(root, "body", "div", { class = "rhs-body", keys = { up = "prev", down = "next", home = "first", ["end"] = "last" }, on = {
		shortcut = function(ui: PaneUI, ev: PaneEvent)
			local i = if at then table.find(rows, at) else nil
			local to = if ev.value == "first" then 1 elseif ev.value == "last" then #rows elseif ev.value == "next" then (i or 0) + 1 else (i or 2) - 1
			local key = rows[math.clamp(to, 1, math.max(1, #rows))]
			if key then
				ui.focus(key)
			end
		end,
	} })
	if not pop then
		for _, g in s.groups do
			section(body, g.dir, g.name, #g.needs + #g.sessions + g.more, g.more, function(list)
				for _, x in g.needs do
					row(list, "need " .. x.id, "item " .. x.id, { { KIND_ICON[x.kind] or "info", "icon", x.tone, x.kind }, { x.title, "rhs-label" } }, x.why or "", if x.pane then x.id else nil, nil, nil, x.issue)
				end
				for _, x in g.sessions do
					row(list, "session " .. x.id, "item " .. x.id, { stateIcon(x.state, x.tone), { x.title, "rhs-label" } }, x.role or "", x.id, nil, nil, x.issue)
				end
			end)
		end
		if s.more.groups > 0 then
			kit.el(body, "more", "div", { class = "rhs-more", text = `{s.more.groups} more in the dashboard` })
		end
		return
	end
	if #s.needs > 0 then
		section(body, "needs", "Needs you", t.needs, s.more.needs, function(list)
			for _, x in s.needs do
				local head = { { x.kind, "badge", x.tone } }
				if x.issue then
					table.insert(head, { x.issue, "rhs-id" })
				end
				table.insert(head, { x.title, "rhs-label" })
				row(list, x.id, "item " .. x.id, head, join({ x.project, x.why }), if x.pane then x.id else nil)
			end
		end)
	end
	if #s.sessions > 0 then
		section(body, "sessions", "Sessions", #s.sessions + s.more.sessions, s.more.sessions, function(list)
			for _, x in s.sessions do
				row(list, x.id, "item " .. x.id, { { x.state, "badge", x.tone }, { x.issue, "rhs-id" }, { x.title, "rhs-label" } }, join({ x.project, x.role }), x.id)
			end
		end)
	end
	if pop then
		section(body, "projects", "Projects", #s.projects + s.more.projects, s.more.projects, function(list)
			for _, p in s.projects do
				local head = { { p.name, "rhs-label" } }
				if p.needs > 0 then
					table.insert(head, { tostring(p.needs), "badge", "warning" })
				end
				row(list, p.dir, "project " .. p.dir, head, p.detail, nil, p.controls, p.dir)
			end
		end)
	end
end

local function render(ui: PaneUI, model: any)
	view.render(ui, "", nil, function(root)
		draw(root, model)
	end)
	claim(ui)
	if at and not table.find(rows, at) then
		at = nil -- its row is gone: ↑/↓ start again from the ends
	end
end

return {
	mount = render,
	update = render,
	event = function(ui: PaneUI, ev: PaneEvent)
		view.event(ui, ev)
	end,
	unmount = function(_ui: PaneUI)
		view.reset()
		claimed = {}
	end,
}
