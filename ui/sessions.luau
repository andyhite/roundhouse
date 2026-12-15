--!strict
-- The dashboard preview's Sessions tab: a project's sessions as cards, its Recent ones a page at a time, and the session
-- inspector (session-sheet.luau) beside the selected one, drawn with tern.kit into the tab's body. What it draws is the
-- model's `sessions` (host/dashboard.luau: { dir, view (the project's sessions file: towerView's shellSessions entry),
-- acts (what the host half runs for each row) }); what it sends is data the host half checks: session-act
-- "<dir>\n<id>\n<act>" (e Evidence, t Show tab, and the inspector's) and the inspector's answer.
-- Cards, each keyed by its row's id so a card keeps its place and focus when the list reorders: running sessions, a
-- placeholder per idle slot, checks and waits for verification, blocked runs and merging issues (towerView's rows, in its
-- order), then the held-back line, then Recent (its count) with the page shown of its finished sessions and a pager. A
-- card: its glyph (live, done, failed, stopped or pending), issue id, role and state badges, title, model (the part after
-- the last /, the whole as its tooltip), tool count, cost and age (ran for, once finished), and a second line: the tool a
-- working session runs now, else what its state means. A disabled card (an idle slot, a merge) takes no press, its tooltip
-- saying why. A press selects a card (and opens the inspector, which a narrow tab shows in the list's place, with Back).
-- Keys in the list: ↑/↓, Home and End move between the cards drawn, ←/→ the Recent pages, ↵ opens the inspector, e
-- Evidence, t Show tab; Esc in the inspector goes back to the card. The selection, its page and the open inspector are kept
-- per project while the preview is open, whatever polling brings: a running session that finished follows to its Recent
-- row (and page), and a selection whose session left both lists is dropped. A right-click on a card selects it and opens a
-- menu of what its inspector offers (Inspect; Show tab, Evidence and Stop session… as that row has them); each choice runs
-- what the inspector's button runs, Stop session… only opening the inspector's in-place confirmation.
local kit = tern.kit
local Sheet = require("session-sheet")

local Sessions = {}

local uis: { [string]: any } = {}

-- dir's state, made on first use: sel (a row id), open (the inspector shown, narrow), page (Recent's, from 1).
function Sessions.ui(dir: string): any
	local u = uis[dir]
	if not u then
		u = { sel = nil, open = false, page = 1 }
		uis[dir] = u
	end
	return u
end

-- Forgets every project's state: the pane went.
function Sessions.reset()
	table.clear(uis)
end

-- What a reload keeps (dashboard.luau's keep): each project's selection, its Recent page and whether the inspector is open.
function Sessions.saved(): any
	local out = {}
	for dir, u in uis do
		out[dir] = { sel = u.sel, open = u.open or nil, page = u.page }
	end
	return out
end

-- Takes back what saved kept, each field only of its type (a selection the file no longer lists is dropped as it draws).
function Sessions.restore(t: any)
	for dir, x in (if type(t) == "table" then t else {}) do
		if type(dir) == "string" and type(x) == "table" then
			local u = Sessions.ui(dir)
			u.sel = if type(x.sel) == "string" then x.sel else nil
			u.open = x.open == true
			u.page = if type(x.page) == "number" and x.page >= 1 then math.floor(x.page) else 1
		end
	end
end

local function find(list: { any }?, id: string?): (any, number?)
	for i, r in (if id then list or {} else {}) do
		if r.id == id then
			return r, i
		end
	end
	return nil, nil
end

-- The row whose card is selected: { row, recent (whether it's a finished one), at (its place in recent) } or nil.
local function picked(view: any, id: string?): any
	local r = find(view.rows, id)
	if r then
		return { row = r }
	end
	local d, at = find(view.recent.rows, id)
	return if d then { row = d, recent = true, at = at } else nil
end

local function cost(n: any): string?
	if type(n) ~= "number" or n <= 0 then
		return nil
	end
	return if n < 0.01 then "<$0.01" else string.format("$%.2f", n)
end
local dur = Sheet.dur

local GLYPH = { running = { "●", "success" }, done = { "✓", "success" }, failed = { "▲", "error" }, aborted = { "■", "muted" } }

-- One session's card into parent, keyed by its row's id; returns its node.
local function card(parent: any, r: any, selected: boolean, on: any): any
	local a, c = r.agent or { name = r.id, status = "pending" }, r.cols or {}
	local el = kit.el(parent, r.id, "div", { class = "rhx-card", role = "option", tabindex = if selected then "0" else "-1",
		["aria-selected"] = if selected then "true" else "false", ["aria-disabled"] = if r.disabled then "true" else nil,
		["data-status"] = a.status, title = if type(r.disabled) == "string" then r.disabled else nil, on = if r.disabled then nil else on })
	local head = kit.el(el, "head", "div", { class = "rhx-line" })
	local g = GLYPH[a.status] or { "○", if a.status == "pending" and c.state then c.state.tone else "muted" }
	kit.el(head, "glyph", "span", { class = "rhx-glyph", ["data-tone"] = g[2], ["aria-label"] = a.status, text = g[1] })
	kit.el(head, "id", "span", { class = "rhs-id", text = a.name or "" })
	if c.role then
		kit.badge(head, "role", c.role.text, c.role.tone)
	end
	if c.state then
		kit.badge(head, "state", c.state.text, c.state.tone)
	end
	kit.el(head, "task", "span", { class = "rhx-task", title = a.task, text = a.task or "" })
	local stats = a.stats or {}
	if type(a.model) == "string" then
		kit.el(head, "model", "span", { class = "rhx-meta rhx-model", title = a.model, text = string.match(a.model, "[^/]+$") or a.model })
	end
	if type(stats.tools) == "number" and stats.tools > 0 then
		kit.el(head, "tools", "span", { class = "rhx-meta rhx-tools", title = "Tool calls", text = `{stats.tools} tools` })
	end
	local spent = cost(stats.cost)
	if spent then
		kit.el(head, "cost", "span", { class = "rhx-meta mono", text = spent })
	end
	local age = stats.took or stats.age
	if type(age) == "number" then
		kit.el(head, "age", "span", { class = "rhx-meta mono", title = if stats.took then "Ran for" else "Running for", text = dur(age) })
	end
	local line = c.line or {}
	local now = kit.el(el, "now", "div", { class = "rhx-line rhx-now" })
	if type(line.tool) == "table" then
		kit.el(now, "tool", "span", { class = "rhx-tool", text = line.tool.name or "" })
		kit.el(now, "intent", "span", { class = "rhx-intent", title = line.tool.intent, text = line.tool.intent or "" })
		if type(line.tool.age) == "number" then
			kit.el(now, "age", "span", { class = "rhx-meta mono", text = dur(line.tool.age) })
		end
	else
		kit.el(now, "text", "span", { class = "rhx-intent", title = line.text, text = if type(line.text) == "string" and line.text ~= "" then line.text else " " })
	end
	return el
end

-- What the dashboard's palette can do on the selected session now, as drawn last: act id -> { event, value } to send.
local cur: { [string]: { string } } = {}
function Sessions.acts(): { [string]: { string } }
	return cur
end

-- c: { sessions (the model's), send (ui, key, ev, value), render (ui) }.
function Sessions.draw(parent: any, c: any)
	cur = {}
	local m = c.sessions
	local view = m and m.view
	if not view then
		kit.el(parent, "loading", "div", { class = "rhs-more", role = "status", text = "Reading the sessions…" })
		return
	end
	local dir = m.dir
	local u = Sessions.ui(dir)
	local size = math.max(1, view.recent.size or 20)
	local pages = math.max(1, math.ceil(#view.recent.rows / size))
	if u.sel and not picked(view, u.sel) then
		-- a running session that finished is its Recent row now; one gone from both lists goes
		local done = if string.sub(u.sel, 1, 4) == "run " then "done " .. string.sub(u.sel, 5) else nil
		local _, at = find(view.recent.rows, done)
		if at then
			u.sel, u.page = done, (at - 1) // size + 1
		else
			u.sel, u.open = nil, false
		end
	end
	u.page = math.clamp(u.page, 1, pages)
	local from = (u.page - 1) * size + 1
	local shownRecent = table.move(view.recent.rows, from, math.min(#view.recent.rows, from + size - 1), 1, {})

	-- the cards that take a selection, in the order drawn, for the keys
	local order = {}
	for _, r in view.rows do
		if not r.disabled then
			table.insert(order, r.id)
		end
	end
	for _, r in shownRecent do
		table.insert(order, r.id)
	end
	local keys: { [string]: string } = {}

	local box = kit.el(parent, "sessions", "div", { class = "rhi rhx", ["data-open"] = if u.open and u.sel then "true" else nil })
	local body = kit.el(box, "body", "div", { class = if u.sel then "rhi-body sheeted" else "rhi-body" })
	local function pick(ui: PaneUI, id: string, open: boolean?, focus: boolean?)
		u.sel = id
		u.open = u.open or open == true
		c.render(ui)
		if focus and keys[id] then
			ui.focus(keys[id])
		end
	end
	local function page(ui: PaneUI, by: number)
		local to = math.clamp(u.page + by, 1, pages)
		if to ~= u.page then
			u.page = to
			c.render(ui)
		end
	end
	local list = kit.el(body, "list", "div", { class = "rhx-list", role = "listbox", ["aria-label"] = "Sessions",
		keys = { up = "prev", down = "next", home = "first", ["end"] = "last", left = "newer", right = "older", enter = "open", e = "evidence", t = "show-tab" }, on = {
			shortcut = function(ui: PaneUI, ev: PaneEvent)
				local a = ev.value
				local i = table.find(order, u.sel or "") or 0
				if a == "older" or a == "newer" then
					page(ui, if a == "older" then 1 else -1)
					return
				elseif (a == "evidence" or a == "show-tab") and u.sel then
					c.send(ui, ev.key, "session-act", `{dir}\n{u.sel}\n{a}`)
					return
				elseif a == "open" then
					if u.sel then
						u.open = true
						c.render(ui)
						ui.focus(`{body.key}/sheet`)
					end
					return
				end
				local to = if a == "first" then 1 elseif a == "last" then #order elseif a == "next" then i + 1 else (if i == 0 then 1 else i - 1)
				local id = order[math.clamp(to, 1, math.max(1, #order))]
				if id then
					pick(ui, id, false, true)
				end
			end,
		} })
	-- what the inspector offers for row r, as the card's right-click menu: each choice runs what its button runs
	local function menuRows(r: any, recent: boolean): { any }
		local t = (view.targets or {})[r.id]
		local rows: { any } = { { id = "inspect", label = "Inspect" } }
		if not t then
			return rows
		end
		local pane = if not recent and type(t.pane) == "number" then t.pane else nil
		if pane then
			table.insert(rows, { id = "show-tab", label = "Show tab" })
		end
		if t.hasEvidence then
			table.insert(rows, { id = "evidence", label = "Evidence" })
		end
		local stop = ((m.acts or {})[r.id] or {}).stop
		if pane and not (stop and stop.state ~= "failed") then
			table.insert(rows, { id = "stop", label = "Stop session…", destructive = true })
		end
		return rows
	end
	local function on(r: any, recent: boolean): any
		return {
			click = function(ui: PaneUI, _ev: PaneEvent)
				pick(ui, r.id, true)
			end,
			dblclick = function(ui: PaneUI, ev: PaneEvent)
				c.send(ui, ev.key, "session-act", `{dir}\n{r.id}\nshow-tab`)
			end,
			contextmenu = function(ui: PaneUI, ev: PaneEvent)
				pick(ui, r.id, false)
				ui.menu(ev.key, menuRows(r, recent), { x = ev.clientX, y = ev.clientY })
			end,
			menu = function(ui: PaneUI, ev: PaneEvent)
				local choice = ev.value
				if choice == "inspect" then
					pick(ui, r.id, true)
					ui.focus(`{body.key}/sheet`)
				elseif choice == "show-tab" or choice == "evidence" then
					c.send(ui, ev.key, "session-act", `{dir}\n{r.id}\n{choice}`)
				elseif choice == "stop" then
					-- asks in place, in the inspector: only its Stop session sends
					local pane = ((view.targets or {})[r.id] or {}).pane
					if not recent and type(pane) == "number" then
						Sheet.askStop(dir, r.id, pane)
						pick(ui, r.id, true)
						ui.focus(`{body.key}/sheet/session/confirm/actions/ok`)
					end
				end
			end,
		}
	end
	local running = kit.el(list, "running", "div", { class = "rhx-group", role = "group", ["aria-label"] = "Running" })
	if #view.rows == 0 then
		kit.el(running, "empty", "div", { class = "rhs-more", role = "status", text = "Nothing is running" })
	end
	for _, r in view.rows do
		keys[r.id] = card(running, r, r.id == u.sel, on(r, false)).key
	end
	if type(view.held) == "string" then
		kit.el(list, "held", "div", { class = "rhx-held", role = "note", text = view.held })
	end
	local total = #view.recent.rows + (view.recent.more or 0)
	local rh = kit.el(list, "recent-head", "div", { class = "rhs-section-head" })
	kit.el(rh, "title", "span", { class = "rhs-title", text = "Recent" })
	kit.el(rh, "count", "span", { class = "rhs-count", text = tostring(total) })
	local recent = kit.el(list, "recent", "div", { class = "rhx-group", role = "group", ["aria-label"] = "Recent" })
	if total == 0 then
		kit.el(recent, "empty", "div", { class = "rhs-more", role = "status", text = "No finished sessions yet" })
	end
	for _, r in shownRecent do
		keys[r.id] = card(recent, r, r.id == u.sel, on(r, true)).key
	end
	if #view.recent.rows > size then
		local pager = kit.el(list, "pager", "div", { class = "rhx-pager", role = "navigation", ["aria-label"] = "Recent pages" })
		kit.button(pager, "newer", { class = "rhd-button", disabled = u.page <= 1, title = "Newer (←)", on = {
			click = function(ui: PaneUI, _ev: PaneEvent)
				page(ui, -1)
			end,
		} }, nil, "Newer")
		kit.el(pager, "at", "span", { class = "rhd-fact-label", ["aria-live"] = "polite", text = `{from}–{from + #shownRecent - 1} of {#view.recent.rows}` })
		kit.button(pager, "older", { class = "rhd-button", disabled = u.page >= pages, title = "Older (→)", on = {
			click = function(ui: PaneUI, _ev: PaneEvent)
				page(ui, 1)
			end,
		} }, nil, "Older")
	end
	if (view.recent.more or 0) > 0 then
		kit.el(list, "cut", "div", { class = "rhs-more", text = `{view.recent.more} more in the dashboard` })
	end

	-- the inspector of the selected session
	local p = picked(view, u.sel)
	if p then
		local t, base = (view.targets or {})[p.row.id], `{dir}\n{p.row.id}\n`
		if t and not p.recent and type(t.pane) == "number" then
			cur["show-tab"] = { "session-act", base .. "show-tab" }
		end
		if t and t.hasEvidence then
			cur.evidence = { "session-act", base .. "evidence" }
		end
		local function back(ui: PaneUI)
			u.open = false
			c.render(ui)
			if keys[p.row.id] then
				ui.focus(keys[p.row.id])
			end
		end
		local sheet = kit.el(body, "sheet", "section", { class = "rhi-sheet", tabindex = "-1", ["aria-label"] = `Session {p.row.id}`, keys = { escape = "back" }, on = {
			shortcut = function(ui: PaneUI, _ev: PaneEvent)
				back(ui)
			end,
		} })
		kit.button(sheet, "back", { class = "rhd-button rhi-back", on = {
			click = function(ui: PaneUI, _ev: PaneEvent)
				back(ui)
			end,
		} }, "back", "Back")
		Sheet.draw(sheet, {
			dir = dir,
			row = p.row,
			target = (view.targets or {})[p.row.id],
			running = not p.recent,
			act = (m.acts or {})[p.row.id],
			send = c.send,
			render = c.render,
		})
	end
end

return Sessions
