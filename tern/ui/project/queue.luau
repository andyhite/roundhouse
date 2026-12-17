--!strict
-- The Project block's Queue (main.luau draws it into its body): what the loop schedules, never a backlog a person
-- orders, from the issues view's queue (towerView: src/tower/issues.js's queueOf). Three fixed groups, each folding on
-- its heading: Up next (the loop's picks in its own order, each its absolute rank, its title and what the session will
-- do: Implement, Review, Revise, Fix, Rebase), In flight (what a session works on now: its activity and how long) and Held
-- back (why each waits, in its row: a temporary wait on a running session's files apart from kata's blockers). A search
-- filters the rows by title, id, role or reason and keeps every rank as it is. A press on any row inspects its issue in
-- the one inspector (inspector.luau), beside the list or, narrow, in its place under Back. Nothing here reorders work:
-- priorities and dependencies change in kata. With the loop stopped Up next is the order it starts them in; with nothing
-- scheduled it says so, and a search that finds nothing offers to clear it.
-- What it keeps is this pane's, per project (Queue.saved): the search, the groups folded, the selection and whether its
-- inspector is open. What it sends: issue "<dir>\n<id>" as the inspected issue changes, and the inspector's own.
-- Keys: `/` focuses the search (Esc clears it, ↓ goes to the rows); in the rows ↑/↓, Home and End move, ↵ opens the
-- inspector; Esc in the inspector (or Back) goes back to its row.
local kit = tern.kit
local Inspector = require("inspector")
local Decide = require("decide")
local Browser = require("browser")

local Queue = {}

local GROUPS = { { id = "next", label = "Up next", aside = "Dispatch order" }, { id = "flight", label = "In flight", aside = "Elapsed" },
	{ id = "held", label = "Held back", aside = nil } }

local uis: { [string]: any } = {}

local function uiOf(dir: string): any
	local u = uis[dir]
	if not u then
		u = { q = "", sel = nil, open = false, shut = {} }
		uis[dir] = u
	end
	return u
end

function Queue.saved(): any
	local out = {}
	for dir, u in uis do
		local shut = {}
		for g, on in u.shut do
			if on then
				table.insert(shut, g)
			end
		end
		table.sort(shut)
		out[dir] = { q = u.q, sel = u.sel, open = u.open or nil, shut = shut }
	end
	return out
end

function Queue.restore(t: any)
	for dir, x in (if type(t) == "table" then t else {}) do
		if type(dir) == "string" and type(x) == "table" then
			local u = uiOf(dir)
			u.q = if type(x.q) == "string" then x.q else ""
			u.sel = if type(x.sel) == "string" then x.sel else nil
			u.open = x.open == true
			for _, g in (if type(x.shut) == "table" then x.shut else {}) do
				if g == "next" or g == "flight" or g == "held" then
					u.shut[g] = true
				end
			end
		end
	end
end

-- The issue the Queue of dir inspects now, else nil.
function Queue.inspected(dir: string): string?
	local u = uis[dir]
	return if u and u.open then u.sel else nil
end

-- How many are up next (the tab's count); nil before the issues are read.
function Queue.upNext(view: any): number?
	return if view and view.queue then #view.queue.next else nil
end

-- The foot: "6 queued · 3 in flight · 6 held back".
function Queue.counts(q: any): string
	return `{#q.next} queued · {#q.flight} in flight · {#q.held} held back`
end

local function prio(r: any): number?
	return if type(r.priority) == "string" then tonumber(string.sub(r.priority, 2)) else nil
end

-- c: main.luau's (issues, project, send, render, need, needAt, queued, title, rowOf, stopped, needSend).
function Queue.draw(parent: any, c: any)
	local m = c.issues
	local view = m and m.view
	if not (view and view.queue) then
		kit.el(parent, "loading", "div", { class = "rhs-more", role = "status", text = "Reading the queue…" })
		return
	end
	local dir = m.dir
	local u = uiOf(dir)
	local q = view.queue
	local qtext = string.lower(u.q)
	-- each group's entries the search keeps, with the row each names
	local kept: { [string]: { any } } = {}
	local total, shown = 0, 0
	for _, g in GROUPS do
		kept[g.id] = {}
		for _, x in q[g.id] do
			local r = view.rows[x.at]
			if r then
				total += 1
				local s = Browser.state(r)
				local hay = string.lower(`{r.title} {r.issue} {x.role or ""} {x.why or ""} {if s then s.label else ""}`)
				if qtext == "" or string.find(hay, qtext, 1, true) then
					table.insert(kept[g.id], { x = x, r = r, s = s })
					shown += 1
				end
			end
		end
	end
	local open = u.open and u.sel ~= nil and c.rowOf(u.sel) ~= nil
	local box = kit.el(parent, "queue", "div", { class = "rhp-browser rhp-coll", ["data-layout"] = "queue", ["data-split"] = "true", ["data-open"] = if open then "true" else nil,
		keys = { ["/"] = "search" }, on = {
			shortcut = function(ui: PaneUI, ev: PaneEvent)
				if ev.value == "search" then
					ui.focus(`{ev.key}/tools/find/q`)
				end
			end,
		} })
	local mainKey = `{box.key}/body/main`
	local keyOf: { [string]: string } = {}
	local nav: { string } = {}
	local function inspect(ui: PaneUI, key: string, id: string)
		u.sel, u.open = id, true
		c.send(ui, key, "issue", `{dir}\n{id}`)
		c.render(ui)
	end

	local tools = kit.el(box, "tools", "div", { class = "rhp-tools" })
	local find = kit.el(tools, "find", "label", { class = "rhp-find" })
	kit.glyph(find, "ico", "search", "rhp-find-ico")
	kit.el(find, "q", "input", { class = "rhp-search", type = "search", placeholder = "Search queue", ["aria-label"] = "Search queue", value = u.q,
		keys = { escape = "clear", down = "list" }, on = {
			input = function(ui: PaneUI, ev: PaneEvent)
				u.q = ev.value
				c.render(ui)
			end,
			shortcut = function(ui: PaneUI, ev: PaneEvent)
				if ev.value == "clear" then
					u.q = ""
					c.render(ui)
				elseif nav[1] then
					local to = if u.sel and keyOf[u.sel] then u.sel else nav[1]
					u.sel = to
					c.render(ui)
					ui.focus(keyOf[to])
				end
			end,
		} })
	kit.el(find, "kbd", "span", { class = "rhp-kbd", ["aria-hidden"] = "true", text = "/" })

	local body = kit.el(box, "body", "div", { class = "rhp-split" })
	local main = kit.el(body, "main", "div", { class = "rhp-main", role = "listbox", ["aria-label"] = "Queue",
		keys = { up = "prev", down = "next", home = "first", ["end"] = "last", enter = "open" }, on = {
			shortcut = function(ui: PaneUI, ev: PaneEvent)
				local at = 0
				for i, id in nav do
					at = if id == u.sel then i else at
				end
				if ev.value == "open" then
					if u.sel and keyOf[u.sel] then
						inspect(ui, ev.key, u.sel)
						ui.focus(`{box.key}/body/sheet`)
					end
					return
				end
				local to = if ev.value == "first" then 1 elseif ev.value == "last" then #nav elseif ev.value == "next" then at + 1 else (if at == 0 then 1 else at - 1)
				local id = nav[math.clamp(to, 1, math.max(1, #nav))]
				if id then
					u.sel = id
					if u.open then
						c.send(ui, ev.key, "issue", `{dir}\n{id}`)
					end
					c.render(ui)
					ui.focus(keyOf[id])
				end
			end,
		} })
	if c.stopped and #q.next > 0 then
		kit.el(main, "stopped", "div", { class = "rhp-quiet rhp-lead", role = "note", text = "The loop is stopped: Up next is the order it starts them in." })
	end
	if total == 0 then
		local e = kit.el(main, "empty", "div", { class = "rhp-empty", role = "status" })
		kit.el(e, "text", "span", { text = "Nothing is queued" })
		kit.el(e, "sub", "span", { class = "rhp-quiet", text = "Ready issues show here in the order the loop takes them." })
	elseif shown == 0 then
		local e = kit.el(main, "empty", "div", { class = "rhp-empty", role = "status" })
		kit.el(e, "text", "span", { text = `No issues match “{u.q}”` })
		kit.button(e, "clear", { class = "rhd-button", on = {
			click = function(ui: PaneUI, _ev: PaneEvent)
				u.q = ""
				c.render(ui)
				ui.focus(`{box.key}/tools/find/q`)
			end,
		} }, nil, "Clear search")
	end
	for _, g in GROUPS do
		local list = kept[g.id]
		if #list > 0 then
			local sec = kit.el(main, g.id, "section", { class = "rhp-section rhq-group", role = "group", ["aria-label"] = g.label })
			local fold = not u.shut[g.id]
			local h = kit.el(sec, "head", "div", { class = "rhq-group-head" })
			local hb = kit.el(h, "fold", "button", { class = "rhp-group", type = "button", ["aria-expanded"] = if fold then "true" else "false", on = {
				click = function(ui: PaneUI, _ev: PaneEvent)
					u.shut[g.id] = if fold then true else nil
					c.render(ui)
				end,
			} })
			kit.glyph(hb, "chev", "chev-r", if fold then "rhp-chev open" else "rhp-chev")
			kit.el(hb, "name", "span", { class = "rhp-group-name", text = g.label })
			kit.el(hb, "count", "span", { class = "rhp-pill", text = tostring(#list) })
			if g.aside then
				kit.el(h, "aside", "span", { class = "rhp-quiet", text = g.aside })
			end
			if fold then
				local rows = kit.el(sec, "rows", "div", { class = "rhp-flat", role = "group" })
				for _, e in list do
					local r, x, s = e.r, e.x, e.s
					table.insert(nav, r.issue)
					local picked = r.issue == u.sel
					local n = prio(r)
					local about = { r.title, if view.kata then `{view.kata}#{r.issue}` else r.issue }
					if g.id == "next" then
						table.insert(about, `#{x.rank} · {x.role}`)
					elseif g.id == "flight" and s then
						table.insert(about, `{s.label}{if x.since ~= "" then ` for {x.since}` else ""}`)
					elseif x.why then
						table.insert(about, x.why)
					end
					local el = kit.el(rows, r.issue, "div", { class = "rhp-row rhq-qrow", role = "option", ["data-group"] = g.id, ["data-two"] = g.id == "held",
						tabindex = if picked then "0" else "-1", ["aria-selected"] = if picked then "true" else "false", ["aria-label"] = table.concat(about, " · "),
						title = table.concat(about, " · "), on = {
							click = function(ui: PaneUI, ev: PaneEvent)
								inspect(ui, ev.key, r.issue)
							end,
						} })
					keyOf[r.issue] = el.key
					if g.id == "next" then
						kit.el(el, "rank", "span", { class = "rhq-rank", ["data-first"] = x.rank == 1, text = tostring(x.rank) })
						kit.el(el, "title", "span", { class = "rhp-title", text = r.title })
						if n == 0 then
							kit.el(el, "prio", "span", { class = "rhp-flag", role = "img", ["aria-label"] = "Urgent priority" })
						end
						kit.el(el, "role", "span", { class = "rhp-state rhq-role", text = x.role })
					elseif g.id == "flight" then
						kit.el(el, "sym", "span", { class = "rhp-sym", icon = if s then s.icon else "activity", ["data-tone"] = "accent", ["aria-hidden"] = "true" })
						kit.el(el, "title", "span", { class = "rhp-title", text = r.title })
						kit.el(el, "state", "span", { class = "rhp-state", ["data-tone"] = "accent", ["data-keep"] = true, text = if s then s.label else "" })
						kit.el(el, "since", "span", { class = "rhq-since", text = x.since })
					else
						kit.el(el, "sym", "span", { class = "rhp-sym", icon = if x.kind == "collision" then "file-code" else "lock", ["data-tone"] = "muted", ["aria-hidden"] = "true" })
						local t = kit.el(el, "t", "span", { class = "rhq-two" })
						kit.el(t, "title", "span", { class = "rhp-title", text = r.title })
						kit.el(t, "why", "span", { class = "rhq-why", text = x.why })
					end
				end
			end
		end
	end

	-- the inspector of the selected issue, beside the list or (narrow) in its place
	if open then
		local r = c.rowOf(u.sel)
		local function back(ui: PaneUI)
			u.open = false
			c.render(ui)
			if keyOf[r.issue] then
				ui.focus(keyOf[r.issue])
				ui.scroll_into_view(keyOf[r.issue], "nearest")
			end
		end
		local sheet = kit.el(body, "sheet", "section", { class = "rhp-sheet", tabindex = "-1", ["aria-label"] = `Issue {r.issue}`, keys = { escape = "back" }, on = {
			shortcut = function(ui: PaneUI, _ev: PaneEvent)
				back(ui)
			end,
		} })
		local up = if r.up and view.rows[r.up] then view.rows[r.up] else nil
		local session = false
		for _, x in (if c.project then c.project.sessions else {}) do
			session = session or (type(x.pane) == "number" and x.issue == r.issue)
		end
		Inspector.draw(sheet, {
			dir = dir, row = r, ref = if view.kata then `{view.kata}#{r.issue}` else r.issue, up = if up then { id = up.issue, title = up.title } else nil,
			state = Browser.state(r), detail = if m.detail and m.detail.issue == r.issue then m.detail else nil, session = session,
			back = back, from = "Queue",
			listed = function(id: string): boolean
				return c.rowOf(id) ~= nil
			end,
			go = function(ui: PaneUI, id: string)
				if c.rowOf(id) then
					u.sel = id
					c.send(ui, mainKey, "issue", `{dir}\n{id}`)
					c.render(ui)
				end
			end,
			need = c.need(r.issue), queue = c.queued(r.issue), stopped = c.stopped, title = c.title, dialogKey = `{box.key}/veil/decide`,
			needSend = c.needSend, send = c.send, render = c.render,
		})
	else
		local e = kit.el(body, "sheet", "section", { class = "rhp-sheet rhp-sheet-none", ["aria-label"] = "No issue selected" })
		kit.el(e, "none", "div", { class = "rhp-quiet", text = if total > 0 then "Select an issue to see what the loop will do with it." else "" })
	end
	if u.open and not open then
		u.open = false -- its issue left the list
	end
	Decide.dialog(box, c.needAt, { render = c.render, send = c.needSend })
end

return Queue
