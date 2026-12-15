--!strict
-- The `dashboard` UI entry: the native dashboard shell's preview, drawn with tern.kit's keyed view from what window.luau hands
-- it (model: { rev, state = "live" | "stale" | "missing", age (a stale one's), shell (towerView's bounded `shell`), nav (the
-- saved navigation, at mount only) }). It reads nothing and runs nothing; what it sends is data window.luau checks:
-- - nav "<rail>\n<tab>\n<entry>": where it is now (the rail's share in basis points, the project page's tab, the entry:
--   overview, needs or a project's dir), sent on each move, for window.luau to keep for the next mount (any window's);
-- - open "<rev>\n<kind>\n<value>": a press on something Roundhouse lists (window.luau's openDash says what each opens);
-- - retry "<rev>": Retry, on an offline, stale or failing answer.
-- rev is the model's it was pressed on: window.luau refuses an event from a model it has since replaced.
-- What it draws: a head (Roundhouse, the freshness badge, the head's meta and its updated line, the narrow layout's jump
-- menu and Dashboard), a banner for a stale or failing answer (with Retry), then the rail (Overview, Needs you and each
-- project with its busy/slots · state, needs-you count and tone, as the dashboard's) beside the selected entry's page, a
-- divider between them that a drag resizes (kit split), and the dock (towerView's bar). The pages: the Overview (its tiles,
-- then a card per project: state, needs, slots, main, queue, check and its running sessions); Needs you (every item); a
-- project's (its tiles, then its tabs: Sessions and Needs you drawn here, Issues, Board and Feed each its count and a
-- button opening it in the dashboard). No answer yet: an offline state with Retry; no project listed: an empty state.
-- Below 640 px (a container query, dashboard.css) the rail and the divider give way to the head's jump menu.
-- Keys: ↑/↓, Home and End move between rail entries, ↵ or Space opens one (focus stays there); ←/→ move between tabs and
-- [ and ] switch tabs from anywhere in the page. On mount, focus goes to the selected entry's rail button.
local kit = tern.kit

local view = kit.view()
local model: any = nil
local nav = { entry = "overview", tab = "sessions", rail = 2400 }
local rails: { string } = {} -- the rail buttons' keys in order, for ↑/↓
local railKey: { [string]: string } = {} -- entry id -> its rail button's key
local tabKeys: { string } = {} -- the shown tabs' button keys, for ←/→
local at: string? = nil -- the focused rail button's key
local RAIL_MIN, RAIL_MAX = 1200, 5000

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

-- Opens entry `id`: a project opens on the tab it was on, else Sessions.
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
		end
		sendNav(ui, key)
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

local function needRows(list: any, needs: { any })
	for _, x in needs do
		local head = { { x.kind, "badge", x.tone } }
		if x.issue then
			table.insert(head, { x.issue, "rhs-id" })
		end
		table.insert(head, { x.title, "rhs-label" })
		row(list, x.id, "item", x.id, head, join({ x.project, x.why }))
	end
end

local function overview(page: any)
	local s = model.shell
	tiles(page, s.stats)
	local cards = kit.el(page, "cards", "div", { class = "rhd-cards" })
	for _, p in s.projects do
		local card = kit.el(cards, p.dir, "section", { class = "rhd-card", ["data-tone"] = if p.main and p.main.tone == "error" then "error" else nil })
		local top = kit.el(card, "top", "button", { class = "rhd-card-top", type = "button", title = p.path, on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				go(ui, ev.key, p.dir)
			end,
		} })
		kit.el(top, "name", "span", { class = "rhd-card-name", text = p.name })
		kit.badge(top, "state", p.badge.text, p.badge.tone)
		if p.needs > 0 then
			kit.badge(top, "needs", `{p.needs} need{if p.needs == 1 then "s" else ""} you`, "warning")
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
		if #p.sessions > 0 then
			local list = kit.el(card, "sessions", "div", { class = "rhs-list", role = "list" })
			sessionRows(list, p.sessions)
			if p.more > 0 then
				kit.el(card, "more", "div", { class = "rhs-more", text = `{p.more} more in the dashboard` })
			end
		end
	end
	if s.more.projects > 0 then
		kit.el(page, "more", "div", { class = "rhs-more", text = `{plural(s.more.projects, "more project")} in the dashboard` })
	end
end

local function needsPage(page: any, needs: { any }, more: number)
	if #needs == 0 then
		kit.empty(page, "empty", {}, "Nothing needs you", "Questions, proposals and waiting agents show here.", "inbox")
		return
	end
	section(page, "needs", "Needs you", #needs + more, more, function(list)
		needRows(list, needs)
	end)
end

local function projectPage(page: any, p: any)
	local head = kit.el(page, "head", "div", { class = "rhd-page-head" })
	kit.el(head, "name", "span", { class = "rhd-page-name", text = p.name })
	kit.badge(head, "state", p.badge.text, p.badge.tone)
	kit.el(head, "path", "span", { class = "rhd-path", text = p.path })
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
	local mine = {}
	for _, x in model.shell.needs do
		if x.dir == p.dir then
			table.insert(mine, x)
		end
	end
	if nav.tab == "sessions" then
		if #p.sessions == 0 then
			kit.empty(body, "empty", {}, "Nothing is running", "Its running sessions show here.", "repeat")
		else
			section(body, "sessions", "Sessions", #p.sessions + p.more, p.more, function(list)
				sessionRows(list, p.sessions)
			end)
		end
	elseif nav.tab == "needs" then
		needsPage(body, mine, 0)
	else
		local t = nil
		for _, x in p.tabs do
			t = if x.id == nav.tab then x else t
		end
		local actions = kit.empty(body, "elsewhere", {}, `{t and t.label or "This tab"}: {t and t.count or 0}`, "This preview doesn't draw it yet: the dashboard does.", "repeat")
		kit.button(actions, "open", { class = "rhd-button", on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				sendOpen(ui, ev.key, "project", p.dir)
			end,
		} }, nil, "Open in the dashboard")
	end
end

local function retryButton(parent: any)
	kit.button(parent, "retry", { class = "rhd-button", on = {
		click = function(ui: PaneUI, ev: PaneEvent)
			ui.send(ev.key, "retry", tostring(model.rev))
		end,
	} }, nil, "Retry")
end

local function dashboardButton(parent: any, key: string, label: string)
	kit.button(parent, key, { class = "rhd-button", on = {
		click = function(ui: PaneUI, ev: PaneEvent)
			sendOpen(ui, ev.key, "dashboard", "")
		end,
	} }, nil, label)
end

local function draw(root0: any, ui: PaneUI)
	table.clear(rails)
	table.clear(railKey)
	local s = model.shell
	local root = kit.el(root0, "shell", "div", { class = "rhd", ["aria-label"] = "Roundhouse dashboard", keys = { ["["] = "tab-prev", ["]"] = "tab-next" }, on = {
		shortcut = function(ui2: PaneUI, ev: PaneEvent)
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
	dashboardButton(head, "dashboard", "Dashboard")
	if not s then
		local actions = kit.empty(root, "offline", {}, "Roundhouse isn't connected", "This shows what the roundhouse plugin reports. Retry reads it again; its dashboard starts it.", "repeat")
		retryButton(actions)
		dashboardButton(actions, "open", "Open the dashboard")
		return
	end
	if model.state == "stale" or s.head.error then
		local banner = kit.el(root, "banner", "div", { class = "rhd-banner", role = "status", ["data-tone"] = if s.head.error then "error" else "warning" })
		kit.el(banner, "text", "span", { class = "rhd-banner-text", text = s.head.error or `Roundhouse hasn't updated this for {model.age}` })
		retryButton(banner)
	end
	if #s.projects == 0 then
		local actions = kit.empty(root, "empty", {}, "No projects yet", "Add a project in the Roundhouse dashboard.", "repeat")
		dashboardButton(actions, "open", "Open the dashboard")
		return
	end
	if nav.entry ~= "overview" and nav.entry ~= "needs" and not project(nav.entry) then
		nav.entry = "overview" -- its project is gone: window.luau drops it from what it keeps too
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
		local b = kit.el(rail, e.id, "button", { class = "rhd-entry", type = "button", ["aria-current"] = if e.id == nav.entry then "page" else nil, ["data-tone"] = e.tone, on = {
			click = function(ui2: PaneUI, ev: PaneEvent)
				go(ui2, ev.key, e.id)
			end,
			focus = function(_ui: PaneUI, ev: PaneEvent)
				at = ev.key
			end,
		} })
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
	local page = kit.el(body, "page", "main", { class = "rhd-page", ["aria-label"] = labelOf(nav.entry) })
	local p = project(nav.entry)
	if p then
		projectPage(page, p)
	elseif nav.entry == "needs" then
		needsPage(page, s.needs, s.more.needs)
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
end

function render(ui: PaneUI)
	view.render(ui, "", nil, function(root)
		draw(root, ui)
	end)
	if at and not table.find(rails, at) then
		at = nil -- its entry is gone: ↑/↓ start again from the selected one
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
		render(ui)
		local key = railKey[nav.entry]
		if key then
			ui.focus(key)
		end
	end,
	update = function(ui: PaneUI, m: any)
		model = m
		render(ui)
	end,
	event = function(ui: PaneUI, ev: PaneEvent)
		view.event(ui, ev)
	end,
	unmount = function(_ui: PaneUI)
		view.reset()
	end,
}
