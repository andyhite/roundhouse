--!strict
-- The Project block's Needs you (main.luau draws it into its body): this project's durable requests, oldest first, from
-- the model's needs (tern/host/dashboard.luau's needsPart: towerView's shellNeeds rows of this project, their targets, the
-- inbox's order and types, and the host half's word on each answer). Only durable requests: a live ask is its session's,
-- answered in its tab, and a dependency wait is the Queue's. Each row leads with what it asks: its type (Blocked run,
-- Proposal, Question) and age, the decision, its reason, and where it sits (the epic's title, the issue's); an urgent
-- issue's flag. A search (decision, reason, context, title or id) and a type filter narrow it; a filter or search that
-- finds nothing says so and offers Reset, apart from Nothing needs you. A press inspects its issue in the one inspector
-- (inspector.luau), the decision first (decide.luau), beside the list or, narrow, in its place under Back. Once a
-- decision went its row leaves, the selection moving to the next one in its place, and the counts follow.
-- What it keeps is this pane's, per project (Requests.saved): the search, the type, the selection and whether its
-- inspector is open. What it sends: issue "<dir>\n<id>" as the inspected issue changes, and the inspector's own.
-- Keys: `/` focuses the search (Esc clears it, ↓ goes to the rows); ↑/↓, Home and End move, ↵ opens the inspector; Esc
-- in the inspector (or Back) goes back to its row.
local kit = tern.kit
local Inspector = require("inspector")
local Decide = require("decide")
local Browser = require("browser")

local Requests = {}

local TYPE = { question = { "Question", "help" }, proposal = { "Proposal", "file-code" }, blocked = { "Blocked run", "warn" } }
local TYPES = { "all", "question", "proposal", "blocked" }

local uis: { [string]: any } = {}

local function uiOf(dir: string): any
	local u = uis[dir]
	if not u then
		u = { q = "", type = "all", sel = nil, open = false, order = {} }
		uis[dir] = u
	end
	return u
end

function Requests.saved(): any
	local out = {}
	for dir, u in uis do
		out[dir] = { q = u.q, type = u.type, sel = u.sel, issue = u.issue, open = u.open or nil }
	end
	return out
end

function Requests.restore(t: any)
	for dir, x in (if type(t) == "table" then t else {}) do
		if type(dir) == "string" and type(x) == "table" then
			local u = uiOf(dir)
			u.q = if type(x.q) == "string" then x.q else ""
			u.type = if table.find(TYPES, x.type) then x.type else "all"
			u.sel = if type(x.sel) == "string" then x.sel else nil
			u.issue = if type(x.issue) == "string" then x.issue else nil
			u.open = x.open == true
		end
	end
end

-- The requests c's model lists that no answer has taken yet, oldest first: decide.luau's needs.
local function live(c: any): { any }
	local out = {}
	local n = c.needs
	for _, id in (if n and n.inbox and type(n.inbox.order) == "table" then n.inbox.order else {}) do
		local need = c.needAt(id)
		if need then
			table.insert(out, need)
		end
	end
	return out
end

-- How many wait (the tab's count and the foot's).
function Requests.count(c: any): number
	return #live(c)
end

-- The issue the Needs you of dir inspects now, else nil.
function Requests.inspected(dir: string): string?
	local u = uis[dir]
	return if u and u.open then u.issue else nil
end

-- Selects request id of dir with its inspector open (a go from the host: its row's issue, when its row is listed, is the
-- one inspected), the search and type cleared so the row isn't filtered out.
function Requests.go(dir: string, id: string, issue: string?)
	local u = uiOf(dir)
	u.q, u.type, u.sel, u.open, u.issue = "", "all", id, true, issue
end

-- What the last draw left for after the view is in place: the next request focused once a decision took its row.
local pending: string? = nil
function Requests.after(ui: PaneUI)
	local k = pending
	pending = nil
	if k then
		ui.focus(k)
		ui.scroll_into_view(k, "nearest")
	end
end

-- c: main.luau's (issues, needs, project, send, render, need, needAt, queued, title, rowOf, stopped, needSend).
function Requests.draw(parent: any, c: any)
	local m = c.issues
	local view = m and m.view
	local n = c.needs
	if not n then
		kit.el(parent, "loading", "div", { class = "rhs-more", role = "status", text = "Reading what needs you…" })
		return
	end
	local dir = m.dir
	local u = uiOf(dir)
	local all = live(c)
	local q = string.lower(u.q)
	local rows, byId = {}, {}
	for _, need in all do
		local it = need.row.item
		local ctx = table.concat(if type(it.context) == "table" then it.context else {}, " · ")
		local hay = string.lower(`{it.head or ""} {it.why or ""} {ctx} {it.label or ""} {it.issue or ""}`)
		if (u.type == "all" or it.type == u.type) and (q == "" or string.find(hay, q, 1, true)) then
			table.insert(rows, need)
			byId[need.row.id] = need
		end
	end
	-- the selection's request gone (answered here or elsewhere, or filtered out): the next one selected in its place, its
	-- inspector closed until it's opened (its issue is read then), the focus on it
	local focusAfter: string? = nil -- the row (or "" the list) to focus once drawn: the selection moved by an answer
	if u.sel and not byId[u.sel] then
		local was = table.find(u.order, u.sel)
		local nextId = nil
		for i = (was or 0) + 1, #u.order do
			nextId = nextId or (if byId[u.order[i]] then u.order[i] else nil)
		end
		if was and u.open then
			focusAfter = nextId or ""
		end
		u.sel, u.open, u.issue = nextId, false, nil
	end
	u.order = {}
	for _, need in rows do
		table.insert(u.order, need.row.id)
	end
	local sel = u.sel and byId[u.sel]
	local open = u.open and sel ~= nil

	local box = kit.el(parent, "needs", "div", { class = "rhp-browser rhp-coll", ["data-layout"] = "needs", ["data-split"] = "true", ["data-open"] = if open then "true" else nil,
		keys = { ["/"] = "search" }, on = {
			shortcut = function(ui: PaneUI, ev: PaneEvent)
				if ev.value == "search" then
					ui.focus(`{ev.key}/tools/find/q`)
				end
			end,
		} })
	local mainKey = `{box.key}/body/main`
	local keyOf: { [string]: string } = {}
	local function inspect(ui: PaneUI, key: string, need: any)
		u.sel, u.open, u.issue = need.row.id, true, need.row.item.issue
		c.send(ui, key, "issue", `{dir}\n{need.row.item.issue or ""}`)
		c.render(ui)
	end

	local tools = kit.el(box, "tools", "div", { class = "rhp-tools" })
	local find = kit.el(tools, "find", "label", { class = "rhp-find" })
	kit.glyph(find, "ico", "search", "rhp-find-ico")
	kit.el(find, "q", "input", { class = "rhp-search", type = "search", placeholder = "Search requests", ["aria-label"] = "Search requests", value = u.q,
		keys = { escape = "clear", down = "list" }, on = {
			input = function(ui: PaneUI, ev: PaneEvent)
				u.q = ev.value
				c.render(ui)
			end,
			shortcut = function(ui: PaneUI, ev: PaneEvent)
				if ev.value == "clear" then
					u.q = ""
					c.render(ui)
				elseif rows[1] then
					local to = if sel then sel.row.id else rows[1].row.id
					u.sel = to
					c.render(ui)
					ui.focus(keyOf[to] or mainKey)
				end
			end,
		} })
	kit.el(find, "kbd", "span", { class = "rhp-kbd", ["aria-hidden"] = "true", text = "/" })
	local options = {}
	for _, t in (if n.inbox and type(n.inbox.types) == "table" then n.inbox.types else {}) do
		table.insert(options, { id = t.id, label = if t.id == "all" then t.label else `{t.label} · {t.count}` })
	end
	if #options > 0 then
		kit.select(tools, "type", { class = "rhp-select", ["aria-label"] = "Show requests of type" }, options, u.type, function(ui: PaneUI, id: string)
			u.type = id
			c.render(ui)
		end)
	end

	local body = kit.el(box, "body", "div", { class = "rhp-split" })
	local main = kit.el(body, "main", "div", { class = "rhp-main", role = "listbox", ["aria-label"] = "Needs you",
		keys = { up = "prev", down = "next", home = "first", ["end"] = "last", enter = "open" }, on = {
			shortcut = function(ui: PaneUI, ev: PaneEvent)
				local at = if u.sel then table.find(u.order, u.sel) or 0 else 0
				if ev.value == "open" then
					if sel then
						inspect(ui, ev.key, sel)
						ui.focus(`{box.key}/body/sheet`)
					end
					return
				end
				local to = if ev.value == "first" then 1 elseif ev.value == "last" then #u.order elseif ev.value == "next" then at + 1 else (if at == 0 then 1 else at - 1)
				local id = u.order[math.clamp(to, 1, math.max(1, #u.order))]
				if id then
					u.sel = id
					if u.open and byId[id] then
						c.send(ui, ev.key, "issue", `{dir}\n{byId[id].row.item.issue or ""}`)
					end
					c.render(ui)
					ui.focus(keyOf[id] or mainKey)
				end
			end,
		} })
	if type(n.cant) == "string" then
		kit.el(main, "cant", "div", { class = "rhd-banner", role = "status", ["data-tone"] = "warning", text = `Can't tell everything that needs you: {n.cant}` })
	end
	if #all == 0 then
		local e = kit.el(main, "empty", "div", { class = "rhp-empty rhp-done", role = "status" })
		kit.el(e, "sym", "span", { class = "rhp-sym", icon = "check", ["data-tone"] = "success", ["aria-hidden"] = "true" })
		kit.el(e, "text", "span", { class = "rhp-empty-title", text = "Nothing needs you" })
		kit.el(e, "sub", "span", { class = "rhp-quiet", text = "Questions, proposals and blocked runs will appear here." })
	elseif #rows == 0 then
		local e = kit.el(main, "empty", "div", { class = "rhp-empty", role = "status" })
		kit.el(e, "text", "span", { text = if u.q ~= "" then `No requests match “{u.q}”` else "No requests of this type" })
		kit.button(e, "reset", { class = "rhd-button", on = {
			click = function(ui: PaneUI, _ev: PaneEvent)
				u.q, u.type = "", "all"
				c.render(ui)
				ui.focus(`{box.key}/tools/find/q`)
			end,
		} }, nil, "Reset")
	end
	for _, need in rows do
		local it, id = need.row.item, need.row.id
		local ty = TYPE[it.type or ""] or TYPE.blocked
		local r = if type(it.issue) == "string" then c.rowOf(it.issue) else nil
		local urgent = r ~= nil and r.priority == "P0"
		local ctx = table.concat(if type(it.context) == "table" then it.context else {}, " · ")
		local picked = id == u.sel
		local about = { ty[1], it.head or "", it.why or "", ctx, if it.value and it.value ~= "" then `{it.value} ago` else "" }
		local el = kit.el(main, id, "div", { class = "rhq-need", role = "option", tabindex = if picked then "0" else "-1", ["aria-selected"] = if picked then "true" else "false",
			["aria-label"] = table.concat(about, " · "), title = table.concat(about, " · "), ["data-busy"] = Decide.onWay(need) ~= nil, on = {
				click = function(ui: PaneUI, ev: PaneEvent)
					inspect(ui, ev.key, need)
				end,
			} })
		keyOf[id] = el.key
		local top = kit.el(el, "top", "div", { class = "rhq-need-top" })
		kit.el(top, "sym", "span", { class = "rhp-sym", icon = ty[2], ["data-tone"] = "warning", ["aria-hidden"] = "true" })
		kit.el(top, "type", "span", { class = "rhq-need-type", text = ty[1] })
		if urgent then
			kit.el(top, "prio", "span", { class = "rhp-flag", role = "img", ["aria-label"] = "Urgent priority" })
		end
		kit.el(top, "age", "span", { class = "rhq-need-age", text = it.value or "" })
		kit.el(el, "head", "div", { class = "rhq-need-head", text = it.head or it.label or "" })
		if it.why and it.why ~= "" then
			kit.el(el, "why", "div", { class = "rhq-need-line", text = it.why })
		end
		if ctx ~= "" then
			kit.el(el, "ctx", "div", { class = "rhq-need-line", text = ctx })
		end
	end

	if focusAfter then
		pending = if focusAfter ~= "" and keyOf[focusAfter] then keyOf[focusAfter] else mainKey
	end

	-- the inspector of the selected request's issue, its decision first
	if open and sel then
		local it = sel.row.item
		local issue = if type(it.issue) == "string" then it.issue else ""
		-- an issue the list doesn't have (a proposal on one closed since): its decision still shows, on what the request says
		local r = c.rowOf(issue) or { issue = issue, title = it.label or issue }
		local function back(ui: PaneUI)
			u.open = false
			c.render(ui)
			if keyOf[sel.row.id] then
				ui.focus(keyOf[sel.row.id])
				ui.scroll_into_view(keyOf[sel.row.id], "nearest")
			end
		end
		local sheet = kit.el(body, "sheet", "section", { class = "rhp-sheet", tabindex = "-1", ["aria-label"] = `Issue {issue}`, keys = { escape = "back" }, on = {
			shortcut = function(ui: PaneUI, _ev: PaneEvent)
				back(ui)
			end,
		} })
		local up = if r.up and view and view.rows[r.up] then view.rows[r.up] else nil
		local session = false
		for _, x in (if c.project then c.project.sessions else {}) do
			session = session or (type(x.pane) == "number" and x.issue == issue)
		end
		Inspector.draw(sheet, {
			dir = dir, row = r, ref = if view and view.kata then `{view.kata}#{issue}` else issue, up = if up then { id = up.issue, title = up.title } else nil,
			state = Browser.state(r), detail = if m.detail and m.detail.issue == issue then m.detail else nil, session = session,
			back = back, from = "Needs you",
			-- a related issue is a press away while it has a request of its own here: Issues and Queue reach the rest
			listed = function(x: string): boolean
				local other = c.need(x)
				return other ~= nil and byId[other.row.id] ~= nil
			end,
			go = function(ui: PaneUI, x: string)
				local other = c.need(x)
				if other and byId[other.row.id] then
					inspect(ui, mainKey, other)
				end
			end,
			need = sel, queue = c.queued(issue), stopped = c.stopped, title = c.title, dialogKey = `{box.key}/veil/decide`,
			needSend = c.needSend, send = c.send, render = c.render,
		})
	else
		local e = kit.el(body, "sheet", "section", { class = "rhp-sheet rhp-sheet-none", ["aria-label"] = "No request selected" })
		kit.el(e, "none", "div", { class = "rhp-quiet", text = if #all == 0 then "All caught up" else "Select a request to decide it." })
	end
	Decide.dialog(box, c.needAt, { render = c.render, send = c.needSend })
end

return Requests
