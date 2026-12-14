--!strict
-- The `sidebar` UI entry: what window.luau's model says, drawn with tern.kit's view. It reads nothing and runs nothing:
-- a press is sent to the window half as { ev = "open", value = "<kind> <value>" } (window.luau says what each opens).
-- - Its head: Roundhouse, a badge for a summary that's stale (with its age) or missing, the totals (loops running,
--   busy/slots, how many need you), the tower's own freshness when it isn't "updated just now", and Dashboard.
-- - Then, with a summary: Needs you (each item's kind, issue id and title, its project and why), Sessions (each running
--   session's issue id and title, its project, role and state) and Projects (each one's name, busy/slots · state and its
--   needs-you count), each list's left-out rows as "N more in the dashboard". An item with a tab has a second button
--   that opens its dashboard selection instead. No summary: an empty state; no project listed: another.
-- - Keys: every row is a button (Tab, ↵ and Space as ever); ↑/↓, Home and End move between rows.
local kit = tern.kit

local view = kit.view()
local rows: { string } = {} -- the rows' keys in the order drawn, for ↑/↓
local at: string? = nil -- the focused row's key

-- A row: a button that sends `open <target>`; its first line `head` parts, its second `sub` (muted).
local function row(list: any, key: string, target: string, head: { { any } }, sub: string, dash: string?)
	local r = kit.el(list, key, "div", { class = "rhs-row" })
	local b = kit.el(r, "go", "button", {
		class = "rhs-go",
		type = "button",
		title = sub,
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
		else
			kit.el(line, i, "span", { class = p[2], text = p[1] })
		end
	end
	kit.el(b, "sub", "span", { class = "rhs-sub", text = sub })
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

local function join(parts: { string? }): string
	local out = {}
	for _, p in parts do
		if p and p ~= "" then
			table.insert(out, p)
		end
	end
	return table.concat(out, " · ")
end

local function plural(n: number, one: string, many: string?): string
	return `{n} {if n == 1 then one else many or one .. "s"}`
end

local function draw(root: any, model: any)
	table.clear(rows)
	local s = model.sidebar
	local head = kit.el(root, "head", "div", { class = "rhs-head" })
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
	if not s then
		kit.empty(root, "empty", {}, "Roundhouse isn't connected", "Its sidebar shows what the roundhouse plugin reports. Install it, or open its dashboard once to start it.", "repeat")
		return
	end
	local t = s.totals
	kit.el(head, "totals", "div", { class = "rhs-totals", text = join({ plural(t.loops, "loop") .. " running", `{t.busy}/{t.slots} busy`, `{t.needs} need{if t.needs == 1 then "s" else ""} you` }) })
	if s.head.stale or s.head.error then
		kit.el(head, "updated", "div", { class = "rhs-updated", ["data-tone"] = "warning", text = s.head.error or s.head.updated })
	end
	if #s.projects == 0 then
		kit.empty(root, "empty", {}, "No projects yet", "Add a project in the Roundhouse dashboard.", "repeat")
		return
	end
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
	section(body, "projects", "Projects", #s.projects + s.more.projects, s.more.projects, function(list)
		for _, p in s.projects do
			local head = { { p.name, "rhs-label" } }
			if p.needs > 0 then
				table.insert(head, { tostring(p.needs), "badge", "warning" })
			end
			row(list, p.dir, "project " .. p.dir, head, p.detail)
		end
	end)
end

local function render(ui: PaneUI, model: any)
	view.render(ui, "", nil, function(root)
		draw(root, model)
	end)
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
	end,
}
