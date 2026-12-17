--!strict
-- The Project block's issue browser (tern/ui/project/main.luau draws it into its body): one project's issues as a Tree, a
-- List, a Board or a Graph, laid out by this pane's View options (view.luau), beside the inspector (inspector.luau) of
-- the selected issue. What it draws is the model's `issues` (tern/host/dashboard.luau's issuesPart: { dir, view (towerView's
-- shellIssues entry: its rows, kata project and more), detail }); what it sends is data the host half checks: issue
-- "<dir>\n<id>" as the selection moves, issue-act "<dir>\n<id>\n<act>" from a row's menu or keys, and the sheet's.
-- Everything it keeps is this pane's, per project (Browser.ui): the search, the View options, the parents and groups
-- folded, the closed issues shown, the selection, whether its sheet is open, each layout's scroll and the Graph's level
-- and zoom. Polling never touches them, a layout change keeps them, and a reload brings them back (Browser.saved,
-- Browser.restore).
-- The rows: an issue labelled acceptance is a criterion of its parent, shown in its sheet, never here; a parent is an
-- issue with listed children that are work, or with children kata counts and none listed. A row shows a status symbol,
-- the title, the priority mark the View asks for (Urgent only: a flag on urgent issues; Bars: four bars; Hidden) and the
-- status text the View asks for (Adaptive: below 450 px of the list's own width only what needs you keeps its text; Icons
-- only: the same at any width; Icon and text). No id and no P-label is drawn: the title, qualified id, priority and
-- status are the row's accessible name and tooltip, and the search matches the title, the id, the qualified id and the
-- status. A parent's row: its fold control (apart from its title, which selects it like any row), its title, its
-- closed/total pill (resolved children, not all delivered: Won't fix counts) and its own priority.
-- Layouts (each grouped by the View's Group by: Epic, Ticket status, Priority, Activity, Attention, or None for List):
-- - Tree: by Epic, each top-level parent a section of its own nested children (No epic last, for the top-level issues
--   with none); by another grouping, each group a section holding the tree of its issues and their ancestors. A search
--   keeps every ancestor of a match; a parent that matches keeps its children.
-- - List: each group's issues that aren't parents (a parent is their context, not a row), flat, by the sort.
-- - Board: a lane per group (by Ticket status always Backlog, To do, In progress, Blocked and Closed), each its count
--   over its cards (the issues that aren't parents): parent context, priority, title, status and how long its live
--   session has run, else its queue place. Lanes share the width equally and scroll on their own; below 600 px of the
--   pane's width they stack as groups of two-line rows. A selection (a click, which opens the sheet, or a key) is
--   scrolled into view as far as it takes, after the sheet narrows the lanes. The Board only shows: it moves no issue.
-- - Graph (graph.luau): one level of the dependency graph at a time, the top first, drilled into parent by parent; it
--   only shows: it edits no link. It uses the whole width until a selection opens the sheet.
-- Closed issues (the View's Closed issues): Collapsed folds each parent's (and each group's) closed issues behind a row
-- that shows them (a search shows them anyway), Show draws them, Hide leaves them out.
-- Keys: `/` focuses the search (Esc clears it, ↓ goes to the issues); in the issues ↑/↓, Home and End move the selection
-- (on the Board within a lane, ←/→ across lanes), → opens a parent (← folds it, or goes to its parent), ↵ opens the sheet,
-- e its evidence and i Open issue; Esc in the sheet (or Back) closes it, focus back on its row.
local kit = tern.kit
local Inspector = require("inspector")
local Decide = require("decide")
local View = require("view")
local Graph = require("graph")
local Links = require("links")

local Browser = {}

local PRI = { "Urgent", "High", "Normal", "Low", "Lowest" }
local TICKETS = { backlog = "Backlog", todo = "To do", ["in-progress"] = "In progress", blocked = "Blocked", closed = "Closed" }
local STATUS_ORDER = { "backlog", "todo", "in-progress", "blocked", "closed", "none" }
-- An activity's symbol and tone: working ones in the accent, waiting ones muted.
local ACTIVITY = {
	implementing = { "code", "accent" },
	revising = { "pen", "accent" },
	reworking = { "pen", "accent" },
	fixing = { "wrench", "accent" },
	rebasing = { "rebase", "accent" },
	reviewing = { "eye", "accent" },
	merging = { "merge", "accent" },
	verifying = { "check", "accent" },
	["awaiting-verification"] = { "clock", "muted" },
	["awaiting-review"] = { "eye", "muted" },
	["awaiting-revision"] = { "undo", "muted" },
	["awaiting-fix"] = { "wrench", "muted" },
	["awaiting-rebase"] = { "rebase", "muted" },
	["sent-back"] = { "undo", "muted" },
	["awaiting-approval"] = { "shield", "muted" },
	["awaiting-merge"] = { "merge", "muted" },
	interrupted = { "slash-circle", "warning" },
	unknown = { "slash-circle", "muted" },
}
-- What a hold that needs you says: the request itself, not its plumbing.
local HOLD = { question = { "help", "Question" }, approval = { "file-code", "Proposal" } }

local uis: { [string]: any } = {}
local pending: ((PaneUI) -> ())? = nil -- what Browser.after runs once the view is drawn
local drawnKeys: { [string]: string } = {} -- the last draw's keyOf: where each issue is drawn now, after a render

-- dir's state, made on first use.
function Browser.ui(dir: string): any
	local u = uis[dir]
	if not u then
		u = { q = "", sel = nil, open = false, shut = {}, more = {}, prefs = View.defaults(), scroll = {}, gpath = {}, zoom = 100 }
		uis[dir] = u
	end
	return u
end

local function list(set: { [string]: boolean }): { string }
	local out = {}
	for k, on in set do
		if on then
			table.insert(out, k)
		end
	end
	table.sort(out)
	return out
end

-- What a reload keeps: each project's search, View options, folds, closed issues shown, selection, open sheet and scroll.
function Browser.saved(): any
	local out = {}
	for dir, u in uis do
		out[dir] = { q = u.q, prefs = u.prefs, shut = list(u.shut), more = list(u.more), sel = u.sel, open = u.open or nil, scroll = u.scroll,
			gpath = if #u.gpath > 0 then u.gpath else nil, zoom = if u.zoom ~= 100 then u.zoom else nil }
	end
	return out
end

-- Takes back what saved kept, each field only of its type (a selection the rows no longer list is dropped as it draws).
function Browser.restore(t: any)
	for dir, x in (if type(t) == "table" then t else {}) do
		if type(dir) == "string" and type(x) == "table" then
			local u = Browser.ui(dir)
			u.q = if type(x.q) == "string" then x.q else ""
			u.prefs = View.clean(x.prefs)
			for _, f in { "shut", "more" } do
				for _, k in (if type(x[f]) == "table" then x[f] else {}) do
					if type(k) == "string" then
						u[f][k] = true
					end
				end
			end
			u.sel = if type(x.sel) == "string" then x.sel else nil
			u.open = x.open == true
			for _, l in View.LAYOUTS do
				local s = if type(x.scroll) == "table" then x.scroll[l.id] else nil
				u.scroll[l.id] = if type(s) == "number" then s else nil
			end
			u.gpath = {}
			for _, id in (if type(x.gpath) == "table" then x.gpath else {}) do
				if type(id) == "string" then
					table.insert(u.gpath, id)
				end
			end
			u.zoom = if table.find(Graph.ZOOMS, x.zoom) then x.zoom else 100
			u.restored = true -- scrolled back where it was once drawn
		end
	end
end

local function prio(r: any): number?
	return if type(r.priority) == "string" then tonumber(string.sub(r.priority, 2)) else nil
end

-- A row's status: { icon (a glyph, or "ring": Ready's open circle), label, tone, keep (its text stays at any width:
-- what needs you) }, nil for an issue with none.
function Browser.state(r: any): any
	if r.closed then
		return { icon = if r.note == "Done" then "check" else "minus", label = r.note or "Closed", tone = "muted" }
	elseif r.attention then
		local h = HOLD[r.hold or ""] or { "warn", "Needs you" }
		return { icon = h[1], label = h[2], tone = "warning", keep = true }
	elseif r.activity and ACTIVITY[r.activity.key] then
		local a = ACTIVITY[r.activity.key]
		return { icon = a[1], label = r.activity.label, tone = a[2] }
	elseif r.blockers then
		return { icon = "lock", label = `Blocked by {r.blockers}`, tone = "muted" }
	elseif r.held then
		return { icon = "lock", label = "Held back", tone = "muted", why = r.held }
	elseif r.ticket == "blocked" then
		return { icon = "lock", label = "Blocked", tone = "muted" }
	elseif r.ticket == "todo" then
		return { icon = "ring", label = "Ready", tone = "muted" }
	elseif r.ticket == "backlog" then
		return { icon = "inbox", label = "Not scheduled", tone = "muted" }
	elseif r.ticket == "in-progress" then
		return { icon = "activity", label = "In progress", tone = "muted" }
	end
	return nil
end

-- The rows as this pane reads them: { rows, kids (by parent's place, 0 the top: its children that are work, in the
-- sort's order), parent (by place: true for a parent), root (by place: its top-level ancestor's), match (by place: the
-- search keeps it, itself or through an ancestor), state, ref (by place: its qualified id) }.
function Browser.prep(view: any, u: any): any
	local rows, p = view.rows, u.prefs
	local P: any = { rows = rows, kids = {}, parent = {}, root = {}, match = {}, state = {}, ref = {} }
	local q = if u.q ~= "" then string.lower(u.q) else nil
	for i, r in rows do
		P.state[i] = Browser.state(r)
		P.ref[i] = if view.kata then `{view.kata}#{r.issue}` else r.issue
		if not r.acceptance then
			local up = r.up or 0
			P.kids[up] = P.kids[up] or {}
			table.insert(P.kids[up], i)
			P.root[i] = if r.up and P.root[r.up] then P.root[r.up] else i
			local self = not q or string.find(string.lower(`{r.title} {r.issue} {P.ref[i]} {if P.state[i] then P.state[i].label else ""}`), q, 1, true) ~= nil
			P.match[i] = self or (r.up ~= nil and P.match[r.up] == true)
		end
	end
	for i, r in rows do
		P.parent[i] = not r.acceptance and ((P.kids[i] ~= nil) or (r.kids == 0 and r.children ~= nil))
	end
	local function less(a: number, b: number): boolean
		local x, y = rows[a], rows[b]
		local cx, cy = x.closed == true, y.closed == true
		if cx ~= cy then
			return cy
		end
		if p.sort == "priority" then
			local px, py = prio(x) or 9, prio(y) or 9
			if px ~= py then
				return px < py
			end
		elseif p.sort == "updated" then
			local ux, uy = x.updated or "", y.updated or ""
			if ux ~= uy then
				return ux > uy
			end
		elseif p.sort == "title" then
			local tx, ty = string.lower(x.title or ""), string.lower(y.title or "")
			if tx ~= ty then
				return tx < ty
			end
		end
		return a < b
	end
	P.less = less
	for _, k in P.kids do
		table.sort(k, less)
	end
	return P
end

-- The group issue i (a place in rows) falls in under grouping g: its key and label.
local function groupOf(P: any, i: number, g: string): (string, string)
	local r = P.rows[i]
	if g == "epic" then
		local root = P.root[i]
		if root and P.parent[root] then
			return `e:{P.rows[root].issue}`, P.rows[root].title
		end
		return "noepic", "No epic"
	elseif g == "status" then
		local t = r.ticket or (if r.closed then "closed" else nil)
		if t and TICKETS[t] then
			return t, TICKETS[t]
		end
		return "none", "No status"
	elseif g == "priority" then
		local n = prio(r)
		if n and PRI[n + 1] then
			return `p{n}`, PRI[n + 1]
		end
		return "p9", "No priority"
	elseif g == "activity" then
		local s = P.state[i]
		local word = if r.closed then "Closed" elseif r.attention then "Needs you" elseif r.blockers or r.ticket == "blocked" then "Blocked" elseif s then s.label else "No status"
		return `a:{word}`, word
	elseif g == "attention" then
		if r.attention then
			return "needs", "Needs you"
		end
		return "ok", "No action needed"
	end
	return "all", ""
end

-- The groups of grouping g, in order, each { key, label, items (the places whose own group it is, in the sort's order
-- across the whole project) }: every group with items, and by Ticket status on the Board every column.
local function groups(P: any, g: string, board: boolean): { any }
	local by: { [string]: any } = {}
	local order: { any } = {}
	local all = {}
	for i in P.root do
		table.insert(all, i)
	end
	table.sort(all, P.less)
	if g == "status" then
		for _, k in STATUS_ORDER do
			by[k] = { key = k, label = TICKETS[k] or "No status", items = {} }
			table.insert(order, by[k])
		end
	elseif g == "priority" then
		for n = 0, 4 do
			by[`p{n}`] = { key = `p{n}`, label = PRI[n + 1], items = {} }
			table.insert(order, by[`p{n}`])
		end
		by.p9 = { key = "p9", label = "No priority", items = {} }
		table.insert(order, by.p9)
	elseif g == "attention" then
		by.needs = { key = "needs", label = "Needs you", items = {} }
		by.ok = { key = "ok", label = "No action needed", items = {} }
		order = { by.needs, by.ok }
	elseif g == "epic" then
		-- the top-level parents in the sort's order, No epic last
		for _, i in P.kids[0] or {} do
			if P.parent[i] then
				local k = `e:{P.rows[i].issue}`
				by[k] = { key = k, label = P.rows[i].title, root = i, items = {} }
				table.insert(order, by[k])
			end
		end
		by.noepic = { key = "noepic", label = "No epic", items = {} }
		table.insert(order, by.noepic)
	end
	for _, i in all do
		local k, label = groupOf(P, i, g)
		if not by[k] then
			by[k] = { key = k, label = label, items = {} }
			table.insert(order, by[k])
		end
		table.insert(by[k].items, i)
	end
	local out = {}
	for _, x in order do
		if #x.items > 0 or (board and g == "status" and x.key ~= "none") then
			table.insert(out, x)
		end
	end
	return out
end

-- Which places a group draws (in: "self" for its own, "ctx" for an ancestor drawn for what's under it) and its closed
-- issues the View's Closed issues folds, per container ("<gkey>><parent's id>", "" at the top; flat: one per group,
-- "<gkey>>"): { key, count (how many), shown (whether they are drawn) }. fit(i) says which of the group's own items it
-- draws (the Board's cards: no parents).
local function include(P: any, u: any, items: { number }, gkey: string, fit: ((number) -> boolean)?, flat: boolean?): (any, any)
	local inc, closed = {}, {}
	local mode = u.prefs.closed
	for _, i in items do
		local r = P.rows[i]
		if not r.context and P.match[i] and (not fit or fit(i)) then
			local ok = true
			if r.closed then
				local c = if flat then `{gkey}>` else `{gkey}>{if r.up then P.rows[r.up].issue else ""}`
				if mode == "hide" then
					ok = false
				elseif mode == "collapsed" and u.q == "" then
					local x = closed[c] or { count = 0, shown = u.more[c] == true, key = c }
					closed[c] = x
					x.count += 1
					ok = x.shown
				end
			end
			if ok then
				inc[i] = "self"
				local up = r.up
				while up and not inc[up] do
					inc[up] = "ctx"
					up = P.rows[up].up
				end
			end
		end
	end
	return inc, closed
end

-- A priority mark as the View asks for it: Urgent only (a flag on an urgent issue), Bars (four, filled by priority).
local function mark(parent: any, r: any, style: string)
	local n = prio(r)
	if not n or style == "hidden" or (style == "urgent" and n ~= 0) then
		return
	end
	local name = `{PRI[n + 1] or "No"} priority`
	if style == "urgent" then
		kit.el(parent, "prio", "span", { class = "rhp-flag", role = "img", ["aria-label"] = name, title = name })
		return
	end
	local bars = kit.el(parent, "prio", "span", { class = "rhp-bars", role = "img", ["aria-label"] = name, title = name, ["data-urgent"] = n == 0 })
	for b = 1, 4 do
		kit.el(bars, b, "i", { ["data-on"] = b <= 4 - n })
	end
end

local function symbol(parent: any, s: any)
	if not s then
		kit.el(parent, "sym", "span", { class = "rhp-sym", ["aria-hidden"] = "true" })
	elseif s.icon == "ring" then
		kit.el(parent, "sym", "span", { class = "rhp-sym rhp-ring", ["data-tone"] = s.tone, ["aria-hidden"] = "true" })
	else
		kit.el(parent, "sym", "span", { class = "rhp-sym", icon = s.icon, ["data-tone"] = s.tone, ["aria-hidden"] = "true" })
	end
end

-- The accessible name and tooltip of place i: its full title, qualified id, priority and status.
local function about(P: any, i: number): string
	local r, s = P.rows[i], P.state[i]
	local n = prio(r)
	local parts = { r.title, P.ref[i] }
	if n and PRI[n + 1] then
		table.insert(parts, `{PRI[n + 1]} priority`)
	end
	if r.ticket and TICKETS[r.ticket] then
		table.insert(parts, TICKETS[r.ticket])
	end
	if s and s.label ~= TICKETS[r.ticket or ""] then
		table.insert(parts, s.label)
	end
	if r.children then
		table.insert(parts, `{r.children} closed`)
	end
	if r.elapsed then
		table.insert(parts, `running for {r.elapsed}`)
	elseif r.queue then
		table.insert(parts, `#{r.queue} in queue`)
	end
	if s and s.why then
		table.insert(parts, s.why)
	end
	return table.concat(parts, " · ")
end

-- c: { issues (the model's), project (the shell's), send (ui, key, ev, value), render (ui), and what the collections share
-- (main.luau's): need (issue -> decide.luau's need, or nil), needAt (row id -> the same), queued (issue -> its queue place),
-- stopped, title (issue -> its title), needSend (ui, key, op, id, extra) }. Draws the toolbar, the layout and the sheet
-- into parent, and the View dialog or a decision's dialog while one is open.
function Browser.draw(parent: any, c: any)
	local m = c.issues
	local view = m and m.view
	if not view then
		kit.el(parent, "loading", "div", { class = "rhs-more", role = "status", text = "Reading the issues…" })
		return
	end
	local dir = m.dir
	local u = Browser.ui(dir)
	local p = u.prefs
	local rowsByIssue = {}
	for i, r in view.rows do
		rowsByIssue[r.issue] = rowsByIssue[r.issue] or i
	end
	if u.sel and not rowsByIssue[u.sel] then
		u.sel, u.open = nil, false -- its issue left the list
	end
	local P = Browser.prep(view, u)
	local layout = p.layout
	local g = p.groups[layout]
	local session = {}
	for _, x in (if c.project then c.project.sessions else {}) do
		if type(x.pane) == "number" and x.issue then
			session[x.issue] = true
		end
	end
	local keyOf: { [string]: string } = {} -- each drawn issue's row or card key (its first, when it's drawn twice)
	drawnKeys = keyOf
	local issueAt: { [string]: string } = {} -- each drawn row's or card's key -> its issue
	local nav: { string } = {} -- the issues the keys move through, in drawn order, each once
	local lanes: { { string } } = {} -- the Board's: each lane's cards, in order
	local showSheet = u.sel ~= nil and u.open
	local box = kit.el(parent, "browser", "div", { class = "rhp-browser", ["data-layout"] = layout, ["data-open"] = if showSheet then "true" else nil,
		keys = { ["/"] = "search" }, on = {
			shortcut = function(ui: PaneUI, ev: PaneEvent)
				if ev.value == "search" then
					ui.focus(`{ev.key}/tools/find/q`)
				end
			end,
		} })
	local mainKey = `{box.key}/body/main`
	local gs: any = nil -- the Graph's (graph.luau's g), while it's the layout

	local function pick(ui: PaneUI, key: string, id: string, focus: boolean?)
		if u.sel ~= id then
			u.sel = id
			c.send(ui, key, "issue", `{dir}\n{id}`)
		end
		c.render(ui)
		if drawnKeys[id] then
			if focus then
				ui.focus(drawnKeys[id])
			end
			-- after the reflow (an opened sheet narrows the lanes): in view, scrolled only as far as it takes
			ui.scroll_into_view(drawnKeys[id], "nearest")
		end
	end
	local function act(ui: PaneUI, key: string, a: string)
		if u.sel then
			c.send(ui, key, "issue-act", `{dir}\n{u.sel}\n{a}`)
		end
	end
	local function openSheet(ui: PaneUI)
		if u.sel then
			u.open = true
			c.render(ui)
			ui.focus(`{box.key}/body/sheet`)
		end
	end
	local function menuOf(r: any): { any }
		local menu = {}
		if session[r.issue] then
			table.insert(menu, { id = "show-tab", label = "Show tab" })
		end
		if r.evidence then
			table.insert(menu, { id = "evidence", label = "Evidence" })
		end
		table.insert(menu, { id = "open-issue", label = "Open issue" })
		return menu
	end

	-- the toolbar: search, the Board's grouping, View
	local tools = kit.el(box, "tools", "div", { class = "rhp-tools" })
	local find = kit.el(tools, "find", "label", { class = "rhp-find" })
	kit.glyph(find, "ico", "search", "rhp-find-ico")
	kit.el(find, "q", "input", { class = "rhp-search", type = "search", placeholder = "Search issues", ["aria-label"] = "Search issues", value = u.q,
		keys = { escape = "clear", down = "list" }, on = {
			input = function(ui: PaneUI, ev: PaneEvent)
				u.q = ev.value
				c.render(ui)
			end,
			shortcut = function(ui: PaneUI, ev: PaneEvent)
				if ev.value == "clear" then
					u.q = ""
					c.render(ui)
				else
					local first = u.sel or nav[1]
					if first then
						pick(ui, ev.key, first, true)
					end
				end
			end,
		} })
	kit.el(find, "kbd", "span", { class = "rhp-kbd", ["aria-hidden"] = "true", text = "/" })
	if layout == "board" then
		local gb = kit.el(tools, "group", "label", { class = "rhp-inline" })
		kit.el(gb, "name", "span", { class = "rhp-field-name", text = "Group by" })
		kit.select(gb, "pick", { class = "rhp-select", ["aria-label"] = "Group by" }, View.groupsFor("board"), g, function(ui: PaneUI, id: string)
			p.groups.board = id
			c.render(ui)
		end)
	end
	kit.button(tools, "view", { class = "rhd-button rhp-view-b", ["aria-haspopup"] = "dialog", on = {
		click = function(ui: PaneUI, _ev: PaneEvent)
			u.draft = View.clean(p)
			c.render(ui)
			ui.focus(`{box.key}/veil/view/layouts/{u.draft.layout}`)
		end,
	} }, "sliders", "View")
	if view.error then
		kit.el(box, "error", "div", { class = "rhd-banner", role = "status", ["data-tone"] = "error", text = `Can't read the issues: {view.error}` })
	end

	local body = kit.el(box, "body", "div", { class = "rhp-split" })
	local present = { status = p.status, titles = p.titles, density = p.density }
	local main = kit.el(body, "main", "div", { class = "rhp-main", ["data-status"] = present.status, ["data-titles"] = present.titles, ["data-density"] = present.density,
		role = if layout == "board" then "listbox" elseif layout == "graph" then "group" else "tree", ["aria-label"] = "Issues", ["aria-orientation"] = if layout == "board" then "horizontal" else nil,
		-- the Graph claims its own keys (graph.luau): arrows move by place there
		keys = if layout == "graph" then nil else { up = "prev", down = "next", home = "first", ["end"] = "last", left = "left", right = "right", enter = "open", e = "evidence", i = "open-issue" }, on = {
			scroll = function(_ui: PaneUI, ev: PaneEvent)
				u.scroll[layout] = ev.dy
			end,
			shortcut = function(ui: PaneUI, ev: PaneEvent)
				local a = ev.value
				-- keys act from the focused row or card (focus can sit on one that isn't selected yet)
				local from = issueAt[ev.target] or u.sel
				if from and from ~= u.sel and (a == "open" or a == "evidence" or a == "open-issue") then
					u.sel = from
					c.send(ui, ev.key, "issue", `{dir}\n{from}`)
				end
				if a == "evidence" or a == "open-issue" then
					act(ui, ev.key, a)
					return
				elseif a == "open" then
					openSheet(ui)
					return
				end
				if layout == "board" then
					-- ↑/↓ within the lane, ←/→ the nearest card of the next lane that has one
					local li, ci = nil, nil
					for x, lane in lanes do
						for y, id in lane do
							if id == from then
								li, ci = x, y
							end
						end
					end
					local to: string? = nil
					if not (li and ci) then
						for _, lane in lanes do
							to = to or lane[1]
						end
					elseif a == "prev" or a == "next" then
						to = lanes[li][math.clamp(ci + (if a == "next" then 1 else -1), 1, #lanes[li])]
					elseif a == "first" or a == "last" then
						to = lanes[li][if a == "first" then 1 else #lanes[li]]
					else
						local by = if a == "right" then 1 else -1
						local x = li + by
						while lanes[x] and #lanes[x] == 0 do
							x += by
						end
						to = if lanes[x] then lanes[x][math.min(ci, #lanes[x])] else from
					end
					if to then
						pick(ui, ev.key, to, true)
					end
					return
				end
				local at = 0
				for n, id in nav do
					at = if id == from then n else at
				end
				local i = if from then rowsByIssue[from] else nil
				local r = if i then view.rows[i] else nil
				if (a == "left" or a == "right") and r and i then
					local isParent = P.parent[i] and layout == "tree"
					local open = not u.shut[r.issue]
					if a == "right" and isParent and not open then
						u.shut[r.issue] = nil
						c.render(ui)
					elseif a == "right" and isParent and nav[at + 1] and view.rows[rowsByIssue[nav[at + 1]]].up == i then
						pick(ui, ev.key, nav[at + 1], true)
					elseif a == "left" and isParent and open then
						u.shut[r.issue] = true
						c.render(ui)
					elseif a == "left" and layout == "tree" and r.up and keyOf[view.rows[r.up].issue] then
						pick(ui, ev.key, view.rows[r.up].issue, true)
					end
					return
				end
				local to = if a == "first" then 1 elseif a == "last" then #nav elseif a == "next" then at + 1 else (if at == 0 then 1 else at - 1)
				local id = nav[math.clamp(to, 1, math.max(1, #nav))]
				if id then
					pick(ui, ev.key, id, true)
				end
			end,
		} })

	-- one issue's row (tree and list): symbol, title, priority mark, status text
	local function drawRow(at: any, i: number, level: number?, ctx: boolean?, prefs: any?): any
		local r, s = P.rows[i], P.state[i]
		local pr = prefs or p
		local picked = r.issue == u.sel
		local el = kit.el(at, r.issue, "div", { class = "rhp-row", role = if layout == "list" then "option" else "treeitem",
			tabindex = if picked and not prefs then "0" else "-1", ["aria-selected"] = if picked then "true" else "false", ["aria-level"] = level,
			["aria-label"] = about(P, i), title = about(P, i), ["data-muted"] = ctx == true or r.closed == true, ["data-attention"] = r.attention ~= nil, on = if prefs then nil else {
				click = function(ui: PaneUI, ev: PaneEvent)
					u.open = true
					pick(ui, ev.key, r.issue)
				end,
				contextmenu = function(ui: PaneUI, ev: PaneEvent)
					pick(ui, ev.key, r.issue)
					ui.menu(ev.key, menuOf(r), { x = ev.clientX, y = ev.clientY })
				end,
				menu = function(ui: PaneUI, ev: PaneEvent)
					if ev.value ~= "" then
						c.send(ui, ev.key, "issue-act", `{dir}\n{r.issue}\n{ev.value}`)
					end
				end,
			} })
		symbol(el, s)
		kit.el(el, "title", "span", { class = "rhp-title", text = r.title })
		mark(el, r, pr.priority)
		if s then
			kit.el(el, "state", "span", { class = "rhp-state", ["data-tone"] = s.tone, ["data-keep"] = s.keep == true, text = s.label })
		end
		if not prefs then
			keyOf[r.issue] = keyOf[r.issue] or el.key
			issueAt[el.key] = r.issue
		end
		return el
	end

	-- a parent's row: fold control, title, closed/total, priority
	local function drawParent(at: any, i: number, level: number, top: boolean, ctx: boolean, prefs: any?): any
		local r = P.rows[i]
		local pr = prefs or p
		local open = not u.shut[r.issue]
		local picked = r.issue == u.sel
		local el = kit.el(at, r.issue, "div", { class = "rhp-row rhp-parent", role = "treeitem", ["data-top"] = top, ["data-muted"] = ctx or r.closed == true,
			tabindex = if picked and not prefs then "0" else "-1", ["aria-selected"] = if picked then "true" else "false", ["aria-level"] = level,
			["aria-expanded"] = if open then "true" else "false", ["aria-label"] = about(P, i), title = about(P, i), on = if prefs then nil else {
				click = function(ui: PaneUI, ev: PaneEvent)
					if ev.target == `{ev.key}/fold` or string.sub(ev.target, 1, #ev.key + 6) == `{ev.key}/fold/` then
						u.shut[r.issue] = if open then true else nil
						c.render(ui)
						return
					end
					u.open = true
					pick(ui, ev.key, r.issue)
				end,
				contextmenu = function(ui: PaneUI, ev: PaneEvent)
					pick(ui, ev.key, r.issue)
					ui.menu(ev.key, menuOf(r), { x = ev.clientX, y = ev.clientY })
				end,
				menu = function(ui: PaneUI, ev: PaneEvent)
					if ev.value ~= "" then
						c.send(ui, ev.key, "issue-act", `{dir}\n{r.issue}\n{ev.value}`)
					end
				end,
			} })
		local fold = kit.el(el, "fold", "span", { class = "rhp-fold", ["aria-hidden"] = "true" })
		kit.glyph(fold, "i", "chev-r", if open then "rhp-chev open" else "rhp-chev")
		kit.el(el, "title", "span", { class = "rhp-title", text = r.title })
		if r.children then
			local closed, total = string.match(r.children, "^(%d+)/(%d+)$")
			kit.el(el, "pill", "span", { class = "rhp-pill", title = `{closed or "?"} of {total or "?"} closed`, text = r.children })
		end
		mark(el, r, pr.priority)
		if not prefs then
			keyOf[r.issue] = keyOf[r.issue] or el.key
			issueAt[el.key] = r.issue
		end
		return el
	end

	-- a group's heading (not an issue): its fold control, name and count
	local function heading(at: any, key: string, name: string, count: number): boolean
		local open = not u.shut[`g:{key}`]
		local h = kit.el(at, "head", "button", { class = "rhp-group", type = "button", ["aria-expanded"] = if open then "true" else "false", on = {
			click = function(ui: PaneUI, _ev: PaneEvent)
				u.shut[`g:{key}`] = if open then true else nil
				c.render(ui)
			end,
		} })
		kit.glyph(h, "chev", "chev-r", if open then "rhp-chev open" else "rhp-chev")
		kit.el(h, "name", "span", { class = "rhp-group-name", text = name })
		kit.el(h, "count", "span", { class = "rhp-pill", text = tostring(count) })
		return open
	end

	-- the row that shows or folds closed issues x ({ key, count, shown })
	local function closedToggle(at: any, x: any)
		local b = kit.el(at, `closed:{x.key}`, "button", { class = "rhp-more", type = "button", ["aria-expanded"] = if x.shown then "true" else "false", on = {
			click = function(ui: PaneUI, _ev: PaneEvent)
				u.more[x.key] = if x.shown then nil else true
				c.render(ui)
			end,
		} })
		kit.glyph(b, "chev", "chev-r", if x.shown then "rhp-chev open" else "rhp-chev")
		kit.el(b, "text", "span", { text = `{x.count} closed` })
	end

	-- the tree under place `under` (0: the top), each kid its row (a parent's with its own kids under it, unless folded),
	-- then the row for its closed ones
	local function tree(at: any, under: number, level: number, inc: any, closed: any, gkey: string)
		for _, i in P.kids[under] or {} do
			if inc[i] then
				table.insert(nav, P.rows[i].issue)
				if P.parent[i] then
					drawParent(at, i, level, false, inc[i] == "ctx")
					if not u.shut[P.rows[i].issue] then
						tree(kit.el(at, `kids:{P.rows[i].issue}`, "div", { class = "rhp-kids", role = "group" }), i, level + 1, inc, closed, gkey)
					end
				else
					drawRow(at, i, level, inc[i] == "ctx")
				end
			end
		end
		local x = if under > 0 then closed[`{gkey}>{P.rows[under].issue}`] else nil
		if x then
			closedToggle(at, x)
		end
	end

	-- what any layout draws from: the rows that are issues of this project, and those the search keeps
	local anyRow, anyMatch = false, false
	for i = 1, #P.rows do
		if P.root[i] and not P.rows[i].context then
			anyRow = true
			anyMatch = anyMatch or P.match[i] == true
		end
	end
	local toggles = 0
	if not anyMatch then
		local empty = kit.el(main, "empty", "div", { class = "rhp-empty", role = "status" })
		if not anyRow then
			kit.el(empty, "text", "span", { text = "No issues yet" })
		else
			kit.el(empty, "text", "span", { text = `No issues match “{u.q}”` })
			kit.button(empty, "clear", { class = "rhd-button", on = {
				click = function(ui: PaneUI, _ev: PaneEvent)
					u.q = ""
					c.render(ui)
					ui.focus(`{box.key}/tools/find/q`)
				end,
			} }, nil, "Clear search")
		end
	elseif layout == "tree" then
		-- by Epic the containers are the parents themselves (each issue is in one section), so the top's closed issues
		-- (closed epics and closed issues with no parent) share one row after the last section
		local top = { key = ">", count = 0, shown = u.more[">"] == true }
		for _, x in groups(P, g, false) do
			local gk = if g == "epic" then "" else x.key
			local inc, closed = include(P, u, x.items, gk)
			if closed[`{gk}>`] and g == "epic" then
				top.count += closed[`{gk}>`].count
			end
			if next(inc) ~= nil or (g ~= "epic" and closed[`{gk}>`]) then
				local sec = kit.el(main, x.key, "section", { class = "rhp-section", role = "group", ["aria-label"] = x.label })
				if x.root and inc[x.root] then
					-- an epic: its own row heads its section
					local root = x.root
					table.insert(nav, P.rows[root].issue)
					drawParent(sec, root, 1, true, inc[root] == "ctx")
					if not u.shut[P.rows[root].issue] then
						tree(kit.el(sec, "kids", "div", { class = "rhp-kids", role = "group" }), root, 2, inc, closed, gk)
					end
				else
					local count = 0
					for _, v in inc do
						count += if v == "self" then 1 else 0
					end
					if heading(sec, x.key, x.label, count) then
						local kids = kit.el(sec, "kids", "div", { class = "rhp-kids", ["data-group"] = true, role = "group" })
						tree(kids, 0, 1, inc, closed, gk)
						if g ~= "epic" and closed[`{gk}>`] then
							closedToggle(kids, closed[`{gk}>`])
						end
					end
				end
			end
		end
		if top.count > 0 then
			toggles += 1
			closedToggle(main, top)
		end
	elseif layout == "list" then
		for _, x in groups(P, g, false) do
			local inc, closed = include(P, u, x.items, x.key, function(i: number): boolean
				return not P.parent[i] -- a parent is its children's context, not a row of its own
			end, true)
			local items = {}
			for _, i in x.items do
				if inc[i] == "self" then
					table.insert(items, i)
				end
			end
			local cx = closed[`{x.key}>`]
			if #items > 0 or cx then
				local sec = kit.el(main, x.key, "section", { class = "rhp-section", role = "group", ["aria-label"] = if x.label ~= "" then x.label else "Issues" })
				if g == "none" or heading(sec, x.key, x.label, #items + (if cx and not cx.shown then cx.count else 0)) then
					local rows = kit.el(sec, "kids", "div", { class = "rhp-flat", role = "group" })
					for _, i in items do
						table.insert(nav, P.rows[i].issue)
						drawRow(rows, i, nil, false)
					end
					if cx then
						closedToggle(rows, cx)
					end
				end
			end
		end
	elseif layout == "graph" then
		gs = { view = view, P = P, u = u, project = if c.project then c.project.name else dir, state = Browser.state, rowsByIssue = rowsByIssue,
			keyOf = keyOf, issueAt = issueAt, nav = nav, render = c.render, links = Links, dir = dir, send = c.send, linkState = m.link,
			dialogKey = `{box.key}/veil/link`,
			after = function(f: (PaneUI) -> ())
				pending = f
			end,
			about = function(i: number): string
				return about(P, i)
			end,
			select = function(ui: PaneUI, key: string, id: string, open: boolean)
				u.open = u.open or open
				if u.sel ~= id then
					u.sel = id
					c.send(ui, key, "issue", `{dir}\n{id}`)
				end
				c.render(ui)
			end }
		Graph.draw(main, gs)
	else
		for _, x in groups(P, g, true) do
			local inc, closed = include(P, u, x.items, x.key, function(i: number): boolean
				return not P.parent[i]
			end, true)
			local items = {}
			for _, i in x.items do
				if inc[i] == "self" then
					table.insert(items, i)
				end
			end
			local cx = closed[`{x.key}>`]
			local total = #items + (if cx and not cx.shown then cx.count else 0)
			local lane = kit.el(main, x.key, "section", { class = "rhp-lane", role = "group", ["aria-label"] = `{x.label}, {total}` })
			local ids = {}
			if heading(lane, x.key, x.label, total) then
				local cards = kit.el(lane, "cards", "div", { class = "rhp-cards" })
				if total == 0 then
					kit.el(cards, "empty", "div", { class = "rhp-quiet", text = "No issues" })
				end
				for _, i in items do
					local r, s = P.rows[i], P.state[i]
					local picked = r.issue == u.sel
					-- its context: by Epic its ticket status, else its parent
					local ctx = if g == "epic" then (if r.ticket then TICKETS[r.ticket] else "") elseif r.up then P.rows[r.up].title else "No epic"
					local card = kit.el(cards, r.issue, "div", { class = "rhp-card", role = "option", tabindex = if picked then "0" else "-1",
						["aria-selected"] = if picked then "true" else "false", ["aria-label"] = about(P, i), title = about(P, i), ["data-muted"] = r.closed == true,
						["data-attention"] = r.attention ~= nil, on = {
							click = function(ui: PaneUI, ev: PaneEvent)
								u.open = true
								pick(ui, ev.key, r.issue)
							end,
							contextmenu = function(ui: PaneUI, ev: PaneEvent)
								pick(ui, ev.key, r.issue)
								ui.menu(ev.key, menuOf(r), { x = ev.clientX, y = ev.clientY })
							end,
							menu = function(ui: PaneUI, ev: PaneEvent)
								if ev.value ~= "" then
									c.send(ui, ev.key, "issue-act", `{dir}\n{r.issue}\n{ev.value}`)
								end
							end,
						} })
					kit.el(card, "ctx", "span", { class = "rhp-ctx", text = ctx })
					mark(card, r, p.priority)
					kit.el(card, "title", "span", { class = "rhp-title", text = r.title })
					local meta = kit.el(card, "meta", "span", { class = "rhp-meta" })
					symbol(meta, s)
					kit.el(meta, "state", "span", { class = "rhp-state", ["data-tone"] = if s then s.tone else nil, text = if s then s.label else "" })
					kit.el(card, "info", "span", { class = "rhp-info", text = if r.elapsed then r.elapsed elseif r.queue then `#{r.queue}` else "" })
					keyOf[r.issue] = keyOf[r.issue] or card.key
					issueAt[card.key] = r.issue
					table.insert(ids, r.issue)
				end
				if cx then
					closedToggle(cards, cx)
				end
			end
			if cx then
				toggles += 1
			end
			table.insert(lanes, ids)
			for _, id in ids do
				table.insert(nav, id)
			end
		end
	end
	if anyMatch and #nav == 0 and toggles == 0 and layout ~= "board" and layout ~= "graph" then
		kit.el(main, "empty", "div", { class = "rhp-empty", role = "status", text = "No open issues" })
	end
	if (view.more or 0) > 0 then
		kit.el(main, "cut", "div", { class = "rhp-quiet", text = `{view.more} more issue{if view.more == 1 then "" else "s"} not shown` })
	end

	-- the inspector of the selected issue
	local si = if u.sel then rowsByIssue[u.sel] else nil
	if si and showSheet then
		local r = view.rows[si]
		local function back(ui: PaneUI)
			u.open = false
			c.render(ui)
			if drawnKeys[r.issue] then
				ui.focus(drawnKeys[r.issue])
				ui.scroll_into_view(drawnKeys[r.issue], "nearest")
			end
			if layout == "graph" then
				ui.focus(`{mainKey}/glevel/wide/stage/draw`) -- the drawing, where it shows (narrow: the item above keeps focus)
			end
		end
		local sheet = kit.el(body, "sheet", "section", { class = "rhp-sheet", tabindex = "-1", ["aria-label"] = `Issue {P.ref[si]}`, keys = { escape = "back" }, on = {
			shortcut = function(ui: PaneUI, _ev: PaneEvent)
				back(ui)
			end,
		} })
		local d = m.detail
		local up = if r.up and view.rows[r.up] then view.rows[r.up] else nil
		Inspector.draw(sheet, {
			dir = dir,
			row = r,
			ref = P.ref[si],
			up = if up then { id = up.issue, title = up.title } else nil,
			state = P.state[si],
			detail = if d and d.issue == r.issue then d else nil,
			session = session[r.issue] == true,
			back = back,
			listed = function(id: string): boolean
				return rowsByIssue[id] ~= nil
			end,
			-- a relation pressed: that issue selected, its ancestors unfolded and what would hide it cleared
			go = function(ui: PaneUI, id: string)
				local to = rowsByIssue[id]
				if not to then
					return
				end
				local up = view.rows[to].up
				while up and view.rows[up] do
					u.shut[view.rows[up].issue] = nil
					up = view.rows[up].up
				end
				u.q = ""
				if view.rows[to].closed and p.closed ~= "show" then
					p.closed = "show"
				end
				u.sel = id
				if layout == "graph" then
					u.gpath = Graph.pathTo(view, id, rowsByIssue)
				end
				c.send(ui, `{mainKey}`, "issue", `{dir}\n{id}`)
				c.render(ui)
				if drawnKeys[id] then
					ui.scroll_into_view(drawnKeys[id], "nearest")
				end
			end,
			from = "Issues",
			need = c.need(r.issue),
			queue = c.queued(r.issue),
			stopped = c.stopped,
			title = c.title,
			dialogKey = `{box.key}/veil/decide`,
			-- in the Graph, Link from this issue (narrow, the way in: the cards' own Link is drawn wide)
			link = if gs and not r.closed then function(ui: PaneUI)
				Links.start(ui, gs, r.issue)
			end else nil,
			needSend = c.needSend,
			send = c.send,
			render = c.render,
		})
	end

	-- the View dialog, over the block while it's open
	if u.draft then
		local function close(ui: PaneUI)
			u.draft = nil
			c.render(ui)
			ui.focus(`{box.key}/tools/view`)
		end
		View.draw(box, u.draft, {
			render = c.render,
			cancel = close,
			apply = function(ui: PaneUI)
				local was = p.layout
				u.prefs = View.clean(u.draft)
				u.draft = nil
				c.render(ui)
				if u.prefs.layout ~= was then
					ui.scroll(mainKey, 0, u.scroll[u.prefs.layout] or 0)
				end
				if u.sel and drawnKeys[u.sel] then
					ui.scroll_into_view(drawnKeys[u.sel], "nearest")
					ui.focus(drawnKeys[u.sel])
				else
					ui.focus(`{box.key}/tools/view`)
				end
			end,
			-- a parent with open work under it (one that needs you first), and two of its issues, as the draft would draw them
			preview = function(at: any, d: any)
				local box2 = kit.el(at, "rows", "div", { class = "rhp-main", ["data-status"] = d.status, ["data-titles"] = d.titles, ["data-density"] = d.density, ["aria-hidden"] = "true" })
				local best, score = nil, 0
				for i = 1, #P.rows do
					for _, k in (if P.parent[i] then P.kids[i] or {} else {}) do
						local s = if P.rows[k].closed or P.parent[k] then 0 elseif P.rows[k].attention then 2 else 1
						if s > score then
							best, score = i, s
						end
					end
				end
				local picked = {}
				for _, k in (if best then P.kids[best] else P.kids[0] or {}) do
					if not P.rows[k].closed and not P.parent[k] then
						table.insert(picked, k)
					end
				end
				table.sort(picked, function(a: number, b: number): boolean
					local x, y = P.rows[a].attention ~= nil, P.rows[b].attention ~= nil
					return if x ~= y then x else P.less(a, b)
				end)
				while #picked > 2 do
					table.remove(picked)
				end
				if best then
					drawParent(box2, best, 1, false, false, d)
				end
				for _, k in picked do
					drawRow(box2, k, if best then 2 else 1, false, d)
				end
			end,
		})
	end
	if gs then
		Links.dialog(box, gs)
	end
	Decide.dialog(box, c.needAt, { render = c.render, send = c.needSend })

	-- once after a reload: back to where it was scrolled, the selection in view (Browser.after, once the view is drawn)
	if u.restored then
		u.restored = nil
		pending = function(ui: PaneUI)
			ui.scroll(mainKey, 0, u.scroll[layout] or 0)
			if u.sel and keyOf[u.sel] then
				ui.scroll_into_view(keyOf[u.sel], "nearest")
			end
		end
	end
end

-- Runs what the last draw left for after the view is in place (a reload's scroll), once.
function Browser.after(ui: PaneUI)
	local f = pending
	pending = nil
	if f then
		f(ui)
	end
end

-- The open and closed issues a foot counts: every row but context and acceptance ones.
function Browser.counts(view: any): (number, number)
	local open, closed = 0, 0
	for _, r in (if view then view.rows else {}) do
		if not r.context and not r.acceptance then
			if r.closed then
				closed += 1
			else
				open += 1
			end
		end
	end
	return open, closed
end

return Browser
