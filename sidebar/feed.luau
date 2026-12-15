--!strict
-- The dashboard preview's Feed tab: a project's loop events, newest first under a heading per day, with the landed charts
-- over them, drawn with tern.kit into the tab's body. What it draws is the model's `feed` (sidebar/window.luau: { dir,
-- view (the project's feed file: towerView's shellFeed entry), stale (the view is the last good read) }); what it sends is
-- an entry's issue opened (c.openIssue: dashboard.luau selects it on the Issues tab). It reads and runs nothing.
-- The head: the text filter (`/` focuses it, Esc clears it, ↓ goes to the entries) and the level filter (All, Warn+,
-- Landed), with how many entries they keep. The charts (towerView's landed charts; none without a read) are drawn on the
-- kit's canvas in theme tokens: the heatmap, a row per day of the last seven (Today last) and a column per hour, each cell
-- filled by its share of the busiest hour (in four steps, so the step reads without telling colors apart), and today's
-- bars by hour. Each canvas is an image named by its summary; the cell or bar under the pointer (or pressed) is read out
-- in a live line under it, and a visually hidden list says every day's and hour's landings as text.
-- The entries the filters keep, a page of view.size at a time (Show more, or →, adds the next and moves focus to its
-- first entry; the ones already drawn stay put, so the reader's place holds), each under its day's heading: its time,
-- its kind's glyph and words, its issue (a button opening it on the Issues tab when the tab lists it; ↵ on the entry does
-- the same), the issue's title, its text and its further lines. An entry is keyed by its id in the list's scope and
-- placed under its day's group, so polling, a page added and a day rolling over at midnight move it without drawing it
-- again. Keys in the list: ↑/↓, Home and End move between the entries drawn. The filters, the pages shown and the
-- selection are kept per project while the preview is open, whatever polling brings; a selected entry that leaves the
-- file, or that the filters hide, is dropped.
local kit = tern.kit

local Feed = {}

Feed.LEVELS = { { id = "all", label = "All" }, { id = "warn", label = "Warn+" }, { id = "landed", label = "Landed" } }

local uis: { [string]: any } = {}

-- dir's state, made on first use: level, q (the text filter), pages (shown, from 1), sel (an entry's id), heat and bar
-- (the chart cell or bar read out: "<day>:<hour>" and "<hour>").
function Feed.ui(dir: string): any
	local u = uis[dir]
	if not u then
		u = { level = "all", q = "", pages = 1, sel = nil, heat = nil, bar = nil }
		uis[dir] = u
	end
	return u
end

-- Forgets every project's state: the preview went.
function Feed.reset()
	table.clear(uis)
end

-- What a reload keeps (dashboard.luau's keep): each project's filters, how many pages it shows and the entry selected.
function Feed.saved(): any
	local out = {}
	for dir, u in uis do
		out[dir] = { level = u.level, q = u.q, pages = u.pages, sel = u.sel }
	end
	return out
end

-- Takes back what saved kept, each field only of its type.
function Feed.restore(t: any)
	for dir, x in (if type(t) == "table" then t else {}) do
		if type(dir) == "string" and type(x) == "table" then
			local u = Feed.ui(dir)
			for _, l in Feed.LEVELS do
				u.level = if x.level == l.id then l.id else u.level
			end
			u.q = if type(x.q) == "string" then x.q else ""
			u.pages = if type(x.pages) == "number" and x.pages >= 1 then math.floor(x.pages) else 1
			u.sel = if type(x.sel) == "string" then x.sel else nil
		end
	end
end

-- The entries the level and text filters keep, newest first.
function Feed.rows(view: any, u: any): { any }
	local q = string.lower(string.match(u.q, "^%s*(.-)%s*$") or "")
	local out = {}
	for _, r in view.rows do
		if (u.level == "all" or (u.level == "warn" and r.warn) or (u.level == "landed" and r.landed))
			and (q == "" or string.find(r.find or "", q, 1, true)) then
			table.insert(out, r)
		end
	end
	return out
end

-- The charts' geometry, in px: a heat cell and its gap, the day labels' column, the hour labels' row, a bar and its gap.
local CELL, GAP, LABEL_W, TICK_H = 12, 2, 34, 14
local BAR_W, BAR_GAP, BAR_H = 10, 2, 56
local INK_LABEL, INK_EMPTY, INK_HEAT, INK_BAR = "--t3", "--l2", "--ok", "--accent"

-- The heatmap's canvas items: a well per cell (its hit region "<day>:<hour>"), filled from its centre by its share in
-- four steps, the day labels and the hours' ticks.
local function heatItems(h: any): { any }
	local items = {}
	local step = CELL + GAP
	for i, day in h.rows do
		local y = (i - 1) * step
		table.insert(items, { "text", 0, y + CELL - 2, day, size = 10, ink = INK_LABEL })
		for hour = 0, 23 do
			local x, hit = LABEL_W + hour * step, `{i}:{hour}`
			table.insert(items, { "rect", x, y, CELL, CELL, fill = INK_EMPTY, radius = 2, hit = hit })
			local share = (h.cells[i] or {})[hour + 1] or 0
			if share > 0 then
				local side = math.round(CELL * (0.4 + 0.15 * math.ceil(math.min(share, 1) * 4)))
				local at = (CELL - side) / 2
				table.insert(items, { "rect", x + at, y + at, side, side, fill = INK_HEAT, radius = 2, hit = hit })
			end
		end
	end
	for _, c in h.cols or {} do
		table.insert(items, { "text", LABEL_W + c.at * step, #h.rows * step + TICK_H - 3, c.label, size = 10, ink = INK_LABEL })
	end
	return items
end

-- Today's bars: a column per hour (its hit region "<hour>"), its bar the hour's share of the busiest, and the ticks.
local function barItems(series: { any }): { any }
	local items, max = {}, 0
	for _, b in series do
		max = math.max(max, b.value or 0)
	end
	local step = BAR_W + BAR_GAP
	for i, b in series do
		local x, n = (i - 1) * step, b.value or 0
		table.insert(items, { "rect", x, 0, BAR_W, BAR_H, fill = "--l1", radius = 2, hit = tostring(i - 1) })
		if n > 0 then
			local tall = math.max(2, math.round(BAR_H * n / max))
			table.insert(items, { "rect", x, BAR_H - tall, BAR_W, tall, fill = INK_BAR, radius = 2, hit = tostring(i - 1) })
		end
	end
	for i, b in series do
		if (i - 1) % 6 == 0 then
			table.insert(items, { "text", (i - 1) * step, BAR_H + TICK_H - 3, b.label, size = 10, ink = INK_LABEL })
		end
	end
	return items
end

-- One chart into parent: its head (the summary), the canvas (an image the summary names; hover and press read a part
-- out), the read-out line and the hidden text list. pick(ui, part or nil) keeps what's read out.
local function chart(parent: any, key: string, c: any)
	local fig = kit.el(parent, key, "figure", { class = `rhfd-chart rhfd-{key}` })
	kit.el(fig, "head", "div", { class = "rhfd-chart-head", text = c.summary })
	kit.el(fig, "canvas", "div", { class = "rhfd-canvas", role = "img", ["aria-label"] = c.summary, canvas = c.items, on = {
		hover = function(ui: PaneUI, ev: PaneEvent)
			c.pick(ui, if ev.value ~= "" then ev.value else nil)
		end,
		hit = function(ui: PaneUI, ev: PaneEvent)
			c.pick(ui, ev.value)
		end,
	} })
	kit.el(fig, "readout", "div", { class = "rhfd-readout", ["aria-live"] = "polite", text = c.readout or " " })
	local sr = kit.el(fig, "text", "ul", { class = "rhfd-sr" })
	for i, line in c.lines do
		kit.el(sr, i, "li", { text = line })
	end
end

local function charts(parent: any, ch: any, u: any, render: (PaneUI) -> ())
	local box = kit.el(parent, "charts", "div", { class = "rhfd-charts", role = "group", ["aria-label"] = "Landed issues" })
	local h = ch.heat
	local day, hour = string.match(u.heat or "", "^(%d+):(%d+)$")
	local tip = if day then ((h.tips or {})[tonumber(day) :: number] or {})[(tonumber(hour) :: number) + 1] else nil
	local lines = {}
	for i, name in h.rows do
		local said = {}
		for j, share in h.cells[i] or {} do
			if share > 0 then
				table.insert(said, (string.match(((h.tips or {})[i] or {})[j] or "", "(%d%d:00: .*)$")) or `{j - 1}:00`)
			end
		end
		table.insert(lines, `{name}: {if #said > 0 then table.concat(said, ", ") else "none landed"}`)
	end
	chart(box, "heat", { summary = h.summary, items = heatItems(h), readout = tip, lines = lines, pick = function(ui: PaneUI, part: string?)
		if u.heat ~= part then
			u.heat = part
			render(ui)
		end
	end })
	local t = ch.today
	local bar = if u.bar then t.series[(tonumber(u.bar) or -1) + 1] else nil
	local said = {}
	for _, b in t.series do
		if (b.value or 0) > 0 then
			table.insert(said, b.title)
		end
	end
	chart(box, "today", { summary = t.summary, items = barItems(t.series), readout = if bar then bar.title else nil,
		lines = if #said > 0 then said else { "Nothing landed today" }, pick = function(ui: PaneUI, part: string?)
			if u.bar ~= part then
				u.bar = part
				render(ui)
			end
		end })
end

-- What an entry says, whole, for its accessible name.
local function spoken(r: any): string
	local parts = {}
	for _, p in { r.clock, r.words, r.issue, r.title } do
		if type(p) == "string" and p ~= "" then
			table.insert(parts, p)
		end
	end
	table.insert(parts, r.text or "")
	if type(r.detail) == "string" then
		table.insert(parts, r.detail)
	end
	return table.concat(parts, ", ")
end

-- c: { feed (the model's), render (ui), openIssue (ui, key, issue) }.
function Feed.draw(parent: any, c: any)
	local m = c.feed
	local view = m and m.view
	if not view then
		kit.el(parent, "loading", "div", { class = "rhs-more", role = "status", text = "Reading the feed…" })
		return
	end
	local u = Feed.ui(m.dir)
	local shown = Feed.rows(view, u)
	local size = math.max(1, view.size or 50)
	local pages = math.max(1, math.ceil(#shown / size))
	u.pages = math.clamp(u.pages, 1, pages)
	local limit = math.min(#shown, u.pages * size)
	local at = 0
	for i = 1, limit do
		at = if shown[i].id == u.sel then i else at
	end
	if at == 0 then
		u.sel = nil -- its entry left the file, or the filters (or the pages shown) hide it
	end

	local box = kit.el(parent, "feed", "div", { class = "rhfd", keys = { ["/"] = "search" }, on = {
		shortcut = function(ui: PaneUI, ev: PaneEvent)
			ui.focus(`{ev.key}/head/q`)
		end,
	} })
	local list: any = nil -- the entries' node (declared below): each entry is keyed in its scope
	local function rowKey(id: string): string
		return kit.key(list, id)
	end
	-- selects the ith entry the filters keep (one past the drawn ones only when a page was just added) and focuses it
	local function pick(ui: PaneUI, i: number, upTo: number?)
		local r = shown[math.clamp(i, 1, math.max(1, upTo or limit))]
		if r then
			u.sel = r.id
			c.render(ui)
			ui.focus(rowKey(r.id))
		end
	end
	local function more(ui: PaneUI)
		if limit < #shown then
			u.pages += 1
			pick(ui, limit + 1, limit + 1)
		end
	end
	local function open(ui: PaneUI, key: string, r: any)
		if r.issue and r.linked then
			c.openIssue(ui, key, r.issue)
		end
	end

	local head = kit.el(box, "head", "div", { class = "rhi-head rhfd-head" })
	kit.el(head, "q", "input", { class = "rhi-input rhi-search", type = "search", placeholder = "Filter events", ["aria-label"] = "Filter events", value = u.q,
		keys = { escape = "clear", down = "list" }, on = {
			input = function(ui: PaneUI, ev: PaneEvent)
				u.q, u.pages = ev.value, 1
				c.render(ui)
			end,
			shortcut = function(ui: PaneUI, ev: PaneEvent)
				if ev.value == "clear" then
					u.q, u.pages = "", 1
					c.render(ui)
				else
					pick(ui, if at > 0 then at else 1)
				end
			end,
		} })
	local levels = kit.el(head, "level", "div", { class = "rhi-seg", role = "group", ["aria-label"] = "Level" })
	for _, l in Feed.LEVELS do
		kit.el(levels, l.id, "button", { class = "rhi-seg-b", type = "button", text = l.label, ["aria-pressed"] = if u.level == l.id then "true" else "false", on = {
			click = function(ui: PaneUI, _ev: PaneEvent)
				u.level, u.pages = l.id, 1
				c.render(ui)
			end,
		} })
	end
	kit.el(head, "count", "span", { class = "rhfd-count", ["aria-live"] = "polite",
		text = if #shown == #view.rows then `{#view.rows} entr{if #view.rows == 1 then "y" else "ies"}` else `{#shown} of {#view.rows}` })
	if m.stale then
		local b = kit.el(box, "stale", "div", { class = "rhd-banner", role = "status", ["data-tone"] = "warning" })
		kit.el(b, "why", "span", { class = "rhd-banner-text", text = "Showing the last feed read: the latest couldn't be read. It updates once a read succeeds." })
	end

	if view.charts then
		charts(box, view.charts, u, c.render)
	end

	if #view.rows == 0 then
		kit.empty(box, "empty", {}, "No loop events yet", "Claims, checks, landings and alerts show here as the loop runs.", "repeat")
		return
	end
	list = kit.el(box, "list", "div", { class = "rhfd-list", role = "feed", ["aria-label"] = "Feed",
		keys = { up = "prev", down = "next", home = "first", ["end"] = "last", right = "more", enter = "open" }, on = {
			shortcut = function(ui: PaneUI, ev: PaneEvent)
				local a = ev.value
				if a == "more" then
					more(ui)
				elseif a == "open" then
					if shown[at] then
						open(ui, ev.key, shown[at])
					end
				else
					pick(ui, if a == "first" then 1 elseif a == "last" then limit elseif a == "next" then at + 1 else (if at == 0 then 1 else at - 1))
				end
			end,
		} })
	if #shown == 0 then
		local q = string.match(u.q, "^%s*(.-)%s*$") or ""
		kit.el(list, "none", "div", { class = "rhs-more", role = "status", text = if q ~= "" then `No entries match “{q}”`
			elseif u.level == "warn" then "No warnings or errors"
			else "Nothing landed in the feed" })
	end
	local group: any = nil
	for i = 1, limit do
		local r = shown[i]
		if not group or group.day ~= r.day then
			local g = kit.el(list, `day {r.day}`, "section", { class = "rhfd-day", role = "group", ["aria-label"] = r.day })
			kit.el(g, "rule", "h3", { class = "rhfd-rule", text = r.day })
			group = { day = r.day, node = g }
		end
		local selected = r.id == u.sel
		local el = kit.place(list, r.id, group.node, "article", { class = "rhfd-entry", tabindex = if selected or (at == 0 and i == 1) then "0" else "-1",
			["aria-selected"] = if selected then "true" else "false", ["aria-posinset"] = i, ["aria-setsize"] = #shown, ["aria-label"] = spoken(r),
			["data-tone"] = r.tone, ["data-status"] = r.status, on = {
				click = function(ui: PaneUI, ev: PaneEvent)
					if r.issue and r.linked and ev.target == `{ev.key}/line/issue` then
						open(ui, ev.key, r)
						return
					end
					pick(ui, i)
				end,
			} })
		local line = kit.el(el, "line", "div", { class = "rhfd-line" })
		kit.glyph(line, "icon", r.icon or "info", "rhfd-icon")
		kit.el(line, "clock", "span", { class = "rhfd-clock mono", text = r.clock or "" })
		if type(r.words) == "string" and r.words ~= "" then
			kit.badge(line, "kind", r.words, r.tone)
		end
		if r.issue and r.linked then
			kit.el(line, "issue", "button", { class = "rhfd-issue rhs-id", type = "button", title = `Open {r.issue} on the Issues tab`, text = r.issue })
		elseif r.issue then
			kit.el(line, "issue", "span", { class = "rhs-id", text = r.issue })
		end
		if r.title then
			kit.el(line, "title", "span", { class = "rhfd-title", title = r.title, text = r.title })
		end
		kit.el(el, "text", "div", { class = "rhfd-text", text = r.text or "" })
		if type(r.detail) == "string" then
			kit.el(el, "detail", "div", { class = "rhfd-detail", text = r.detail })
		end
	end
	if limit < #shown then
		kit.button(box, "more", { class = "rhd-button rhfd-more", title = "Show more (→)", on = {
			click = function(ui: PaneUI, _ev: PaneEvent)
				more(ui)
			end,
		} }, nil, `Show {math.min(size, #shown - limit)} more of {#shown - limit}`)
	end
	if (view.more or 0) > 0 then
		kit.el(box, "cut", "div", { class = "rhs-more", text = `{view.more} older entr{if view.more == 1 then "y" else "ies"} in the dashboard` })
	end
end

return Feed
