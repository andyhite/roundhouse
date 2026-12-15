--!strict
-- The dashboard preview's Issues tab: a project's issues as a tree, with the shared issue sheet (issue-sheet.luau) beside
-- the selected one, drawn with tern.kit into the tab's body. What it draws is the model's `issues` (host/dashboard.luau:
-- { dir, view (the project's issues file: towerView's shellIssues entry), detail }); what it sends is data the host half
-- checks: issue "<dir>\n<id>" as the selection moves (the host half reads its detail), issue-act "<dir>\n<id>\n<act>"
-- from a row's menu, and the sheet's (issue-sheet.luau).
-- Its controls, kept per project for as long as the preview is open, whatever polling brings: the filter (`/` focuses it,
-- Esc clears it, ↓ goes to the list), the sort (towerView's orders: Queue, Priority, Updated, Created), the status (All or
-- one work.status, a menu) and closed issues (hidden, or the last doneDays days', none with 0), the parents folded (by
-- id), the selection and how many rows are drawn. Queue is the loop's picks as a flat list in pick order, each its place
-- (#n); the other sorts are the tree: a row the filters keep and each of its ancestors for context (muted, as a closed
-- issue), minus what a folded parent hides; an issue the loop holds back says why (held: …). A context row of towerView's
-- (an ancestor shown only for the issues under it) is never kept itself. ISSUE_PAGE rows are drawn, Show more draws the
-- next; a file that cut rows (its `more`) says how many.
-- A row: its fold control (a parent's, in the tree), id, title, a closed one's note, its queue place or held reason, owner,
-- age, priority and status badge. A click selects it (and, narrow, opens its sheet), a click on its fold control or a
-- double-click folds it, a right-click offers Show tab (while a session runs on it), Evidence (when it has a folder) and
-- Open issue. Keys in the list: ↑/↓, Home and End move the selection, → opens a parent (or goes to its first child), ←
-- folds it (or goes to the parent), ↵ opens the sheet, e its evidence and i Open issue; Esc in the sheet goes back to the list. A selection whose issue
-- leaves the file goes with it; one the filters hide keeps its sheet. Below 600 px of its own width (dashboard.css) the
-- sheet takes the list's place while it's open, with Back.
local kit = tern.kit
local Sheet = require("issue-sheet")

local Issues = {}

Issues.SORTS = { { id = "queue", label = "Queue" }, { id = "priority", label = "Priority" }, { id = "updated", label = "Updated" }, { id = "created", label = "Created" } }
local ISSUE_PAGE = 200
local DEEP = 3 -- from this depth the indent stops growing (dashboard.css)

local uis: { [string]: any } = {}

-- dir's controls, made on first use.
function Issues.ui(dir: string): any
	local u = uis[dir]
	if not u then
		u = { sort = "queue", status = "all", closed = "hide", shut = {}, q = "", sel = nil, open = false, limit = ISSUE_PAGE }
		uis[dir] = u
	end
	return u
end

-- What a reload keeps (dashboard.luau's keep): each project's controls (sort, status, closed window, filter, the parents
-- folded), its selection and whether its sheet is open.
function Issues.saved(): any
	local out = {}
	for dir, u in uis do
		local shut = {}
		for id, on in u.shut do
			if on then
				table.insert(shut, id)
			end
		end
		table.sort(shut)
		out[dir] = { sort = u.sort, status = u.status, closed = u.closed, q = u.q, shut = shut, sel = u.sel, open = u.open or nil }
	end
	return out
end

-- Takes back what saved kept, each field only of its type (a selection the file no longer lists is dropped as it draws).
function Issues.restore(t: any)
	for dir, x in (if type(t) == "table" then t else {}) do
		if type(dir) == "string" and type(x) == "table" then
			local u = Issues.ui(dir)
			for _, s in Issues.SORTS do
				u.sort = if x.sort == s.id then s.id else u.sort
			end
			u.status = if type(x.status) == "string" then x.status else u.status
			u.closed = if x.closed == "recent" then "recent" else "hide"
			u.q = if type(x.q) == "string" then x.q else ""
			for _, id in (if type(x.shut) == "table" then x.shut else {}) do
				if type(id) == "string" then
					u.shut[id] = true
				end
			end
			u.sel = if type(x.sel) == "string" then x.sel else nil
			u.open = x.open == true
			u.reveal = u.sel -- shown however the controls came back (an older save brings no sort)
		end
	end
end

local function upOf(u: any, r: any): number?
	return if u.sort == "queue" then nil else r.up
end

-- The rows drawn, in the sort's order: { row, at (its place in the rows), context }.
function Issues.rows(view: any, u: any): { any }
	local rows, keep, out = view.rows, {}, {}
	local q = if u.q ~= "" then string.lower(u.q) else nil
	for i, r in rows do
		if not r.context and (u.status == "all" or r.status == u.status) and (not r.closed or u.closed == "recent") and (not q or string.find(string.lower(r.issue .. " " .. r.title), q, 1, true)) then
			keep[i] = "match"
			local up = upOf(u, r)
			while up and rows[up] and not keep[up] do
				keep[up] = "context"
				up = rows[up].up
			end
		end
	end
	for _, at in (view.orders and (view.orders[u.sort] or view.orders.queue)) or {} do
		local r = rows[at]
		if r and keep[at] then
			local up, hidden = upOf(u, r), false
			while up and rows[up] and not hidden do
				hidden = u.shut[rows[up].issue] == true
				up = rows[up].up
			end
			if not hidden then
				table.insert(out, { row = r, at = at, context = keep[at] == "context" })
			end
		end
	end
	return out
end

local function rowOf(view: any, id: string?): any
	for _, r in (if view and id then view.rows else {}) do
		if r.issue == id then
			return r
		end
	end
	return nil
end

-- What the dashboard's palette can do on the selected issue now, as drawn last: act id -> { event, value } to send.
local cur: { [string]: { string } } = {}
function Issues.acts(): { [string]: { string } }
	return cur
end

-- c: { issues (the model's), project (the shell's), send (ui, key, ev, value), render (ui) }.
function Issues.draw(parent: any, c: any)
	cur = {}
	local m = c.issues
	local view = m and m.view
	if not view then
		kit.el(parent, "loading", "div", { class = "rhs-more", role = "status", text = "Reading the issues…" })
		return
	end
	local dir = m.dir
	local u = Issues.ui(dir)
	if u.sel and not rowOf(view, u.sel) then
		u.sel, u.open = nil, false -- its issue left the list
	end
	if u.reveal then
		-- an entry point's go (dashboard.luau's follow): widen what would hide it (Queue lists only the loop's picks, a
		-- filter, a status, the closed window, a folded parent), as the block's Issues.go does
		local r = rowOf(view, u.reveal)
		local shown = false
		for _, x in (if r then Issues.rows(view, u) else {}) do
			shown = shown or x.row == r
		end
		if r and not shown then
			u.q, u.status = "", "all"
			u.closed = if r.closed then "recent" else u.closed
			u.sort = if u.sort == "queue" then "priority" else u.sort
			local up = r.up
			while up and view.rows[up] do
				u.shut[view.rows[up].issue] = nil
				up = view.rows[up].up
			end
		end
		u.reveal = nil
	end
	local flat = u.sort == "queue"
	local shown = Issues.rows(view, u)
	local session = {}
	for _, x in (if c.project then c.project.sessions else {}) do
		if type(x.pane) == "number" and x.issue then
			session[x.issue] = true
		end
	end
	for _, x in shown do
		if x.row.issue == u.sel then
			local r, base = x.row, `{dir}\n{u.sel}\n`
			if session[r.issue] then
				cur["show-tab"] = { "issue-act", base .. "show-tab" }
			end
			if r.evidence then
				cur.evidence = { "issue-act", base .. "evidence" }
			end
			cur["open-issue"] = { "issue-act", base .. "open-issue" }
		end
	end

	local box = kit.el(parent, "issues", "div", { class = "rhi", ["data-open"] = if u.open and u.sel then "true" else nil, keys = { ["/"] = "search" }, on = {
		shortcut = function(ui: PaneUI, ev: PaneEvent)
			if ev.value == "search" then
				ui.focus(`{ev.key}/head/q`)
			end
		end,
	} })
	local listKey = box.key .. "/body/list"
	-- a row's key, as the kit makes it: the list's, "/" and its id (`/` and `%` escaped; ids are short, never hashed)
	local function rowKey(id: string): string
		return `{listKey}/{(string.gsub(id, "[/%%]", { ["/"] = "%2F", ["%"] = "%25" }))}`
	end
	-- selects issue id (it's drawn: the list moves focus to it), telling the host half
	local function pick(ui: PaneUI, key: string, id: string, focus: boolean?)
		if u.sel ~= id then
			u.sel = id
			c.send(ui, key, "issue", `{dir}\n{id}`)
		end
		for i, x in shown do
			if x.row.issue == id and i > u.limit then
				u.limit = i
			end
		end
		c.render(ui)
		if focus then
			ui.focus(rowKey(id))
		end
	end
	local function fold(ui: PaneUI, r: any, open: boolean?)
		if r.kids > 0 and not flat then
			if open == nil then
				open = u.shut[r.issue] == true
			end
			u.shut[r.issue] = if open then nil else true
			c.render(ui)
		end
	end

	-- the head: filter, sort, status, closed
	local head = kit.el(box, "head", "div", { class = "rhi-head" })
	kit.el(head, "q", "input", { class = "rhi-input rhi-search", type = "search", placeholder = "Filter issues", ["aria-label"] = "Filter issues", value = u.q,
		keys = { escape = "clear", down = "list" }, on = {
			input = function(ui: PaneUI, ev: PaneEvent)
				u.q, u.limit = ev.value, ISSUE_PAGE
				c.render(ui)
			end,
			shortcut = function(ui: PaneUI, _ev: PaneEvent)
				if _ev.value == "clear" then
					u.q = ""
					c.render(ui)
				else
					local first = u.sel or (shown[1] and shown[1].row.issue)
					if first then
						pick(ui, _ev.key, first, true)
					end
				end
			end,
		} })
	local sorts = kit.el(head, "sort", "div", { class = "rhi-seg", role = "group", ["aria-label"] = "Sort" })
	for _, s in Issues.SORTS do
		kit.el(sorts, s.id, "button", { class = "rhi-seg-b", type = "button", text = s.label, ["aria-pressed"] = if u.sort == s.id then "true" else "false", on = {
			click = function(ui: PaneUI, _ev: PaneEvent)
				u.sort, u.limit = s.id, ISSUE_PAGE
				c.render(ui)
			end,
		} })
	end
	kit.button(head, "status", { class = "rhd-button", ["aria-haspopup"] = "menu", title = "Status", on = {
		click = function(ui: PaneUI, ev: PaneEvent)
			local items = { { id = "all", label = "All statuses" } }
			for _, st in view.statuses or {} do
				table.insert(items, { id = st, label = st })
			end
			ui.menu(ev.key, items, { select = u.status })
		end,
		menu = function(ui: PaneUI, ev: PaneEvent)
			if ev.value ~= "" then
				u.status, u.limit = ev.value, ISSUE_PAGE
				c.render(ui)
			end
		end,
	} }, nil, if u.status == "all" then "All statuses" else u.status)
	if (view.doneDays or 0) > 0 then
		local closed = kit.el(head, "closed", "div", { class = "rhi-seg", role = "group", ["aria-label"] = "Closed issues" })
		for _, x in { { id = "hide", label = "Open" }, { id = "recent", label = `+ closed {view.doneDays}d` } } do
			kit.el(closed, x.id, "button", { class = "rhi-seg-b", type = "button", text = x.label, ["aria-pressed"] = if u.closed == x.id then "true" else "false", on = {
				click = function(ui: PaneUI, _ev: PaneEvent)
					u.closed = x.id
					c.render(ui)
				end,
			} })
		end
	end
	if view.error then
		local err = kit.el(box, "error", "div", { class = "rhd-banner", role = "status", ["data-tone"] = "error" })
		kit.el(err, "why", "span", { class = "rhd-banner-text", text = `Can't read the issues: {view.error}` })
	end

	-- the list
	local body = kit.el(box, "body", "div", { class = if rowOf(view, u.sel) then "rhi-body sheeted" else "rhi-body" })
	local list = kit.el(body, "list", "div", { class = "rhi-list", role = "tree", ["aria-label"] = "Issues",
		keys = { up = "prev", down = "next", home = "first", ["end"] = "last", left = "left", right = "right", enter = "open", e = "evidence", i = "open-issue" }, on = {
			shortcut = function(ui: PaneUI, ev: PaneEvent)
				local i = 0
				for j, x in shown do
					i = if x.row.issue == u.sel then j else i
				end
				local a = ev.value
				local x = shown[i]
				if (a == "evidence" or a == "open-issue") and x then
					c.send(ui, ev.key, "issue-act", `{dir}\n{x.row.issue}\n{a}`)
					return
				elseif a == "open" then
					if x then
						u.open = true
						c.render(ui)
						ui.focus(`{box.key}/body/sheet`)
					end
					return
				elseif (a == "left" or a == "right") and x then
					local r = x.row
					local open = not u.shut[r.issue]
					if a == "right" and r.kids > 0 and not flat and not open then
						fold(ui, r, true)
					elseif a == "right" and r.kids > 0 and not flat and shown[i + 1] and shown[i + 1].row.up == x.at then
						pick(ui, ev.key, shown[i + 1].row.issue, true)
					elseif a == "left" and r.kids > 0 and not flat and open then
						fold(ui, r, false)
					elseif a == "left" and upOf(u, r) then
						pick(ui, ev.key, view.rows[r.up].issue, true)
					end
					return
				end
				local to = if a == "first" then 1 elseif a == "last" then #shown elseif a == "next" then i + 1 else (if i == 0 then 1 else i - 1)
				local y = shown[math.clamp(to, 1, math.max(1, #shown))]
				if y then
					pick(ui, ev.key, y.row.issue, true)
				end
			end,
		} })
	if #shown == 0 then
		local q = u.q ~= ""
		local empty = if #view.rows == 0 then "No issues yet"
			elseif q then `No issues match “{u.q}”`
			elseif u.status ~= "all" then `No {u.status} issues`
			elseif flat then "Nothing queued to pick up"
			else "No open issues"
		kit.el(list, "empty", "div", { class = "rhs-more", role = "status", text = empty })
	end
	local gutter = false
	for _, x in shown do
		gutter = gutter or (x.row.kids > 0 and not flat)
	end
	for i, x in shown do
		if i > u.limit then
			break
		end
		local r = x.row
		local parentRow = r.kids > 0 and not flat
		local open = not u.shut[r.issue]
		local picked = r.issue == u.sel
		local menu = {}
		if session[r.issue] then
			table.insert(menu, { id = "show-tab", label = "Show tab" })
		end
		if r.evidence then
			table.insert(menu, { id = "evidence", label = "Evidence" })
		end
		table.insert(menu, { id = "open-issue", label = "Open issue" })
		local depth = if flat then 0 else math.min(r.depth or 0, DEEP)
		local el = kit.el(list, r.issue, "div", { class = `rhi-row d{depth}`, role = "treeitem", tabindex = if picked then "0" else "-1",
			["aria-selected"] = if picked then "true" else "false", ["aria-expanded"] = if parentRow then (if open then "true" else "false") else nil,
			["aria-level"] = depth + 1, ["data-muted"] = (x.context or r.closed) == true, title = r.title, on = {
				click = function(ui: PaneUI, ev: PaneEvent)
					if parentRow and ev.target == `{ev.key}/chev` then
						fold(ui, r)
						return
					end
					u.open = true
					pick(ui, ev.key, r.issue)
				end,
				dblclick = function(ui: PaneUI, _ev: PaneEvent)
					fold(ui, r)
				end,
				contextmenu = function(ui: PaneUI, ev: PaneEvent)
					pick(ui, ev.key, r.issue)
					ui.menu(ev.key, menu, { x = ev.clientX, y = ev.clientY })
				end,
				menu = function(ui: PaneUI, ev: PaneEvent)
					if ev.value ~= "" then
						c.send(ui, ev.key, "issue-act", `{dir}\n{r.issue}\n{ev.value}`)
					end
				end,
			} })
		if parentRow then
			kit.glyph(el, "chev", "chev-r", if open then "rhi-chev open" else "rhi-chev")
		elseif gutter then
			kit.el(el, "chev", "span", { class = "rhi-chev none" })
		end
		kit.el(el, "id", "span", { class = "rhs-id", text = r.issue })
		kit.el(el, "title", "span", { class = "rhi-title", text = r.title })
		if r.note then
			kit.el(el, "note", "span", { class = "rhi-note", text = r.note })
		end
		if r.queue then
			kit.badge(el, "queue", `#{r.queue}`, "info")
		elseif r.held then
			kit.el(el, "held", "span", { class = "rhi-note rhi-held", title = r.held, text = `held: {r.held}` })
		end
		kit.el(el, "owner", "span", { class = "rhi-col rhi-owner", text = r.owner or "" })
		kit.el(el, "age", "span", { class = "rhi-col rhi-age", text = if r.age then `{r.age} ago` else "" })
		kit.el(el, "prio", "span", { class = "rhi-col rhi-prio", ["data-tone"] = r.priority, text = r.priority or "" })
		if r.badge then
			kit.badge(el, "status", r.badge.text, r.badge.tone)
		end
	end
	if #shown > u.limit then
		kit.button(list, "more", { class = "rhd-button rhi-more", on = {
			click = function(ui: PaneUI, _ev: PaneEvent)
				u.limit += ISSUE_PAGE
				c.render(ui)
			end,
		} }, nil, `Show {math.min(ISSUE_PAGE, #shown - u.limit)} more of {#shown - u.limit}`)
	end
	if (view.more or 0) > 0 then
		kit.el(list, "cut", "div", { class = "rhs-more", text = `{view.more} more issue{if view.more == 1 then "" else "s"} in the dashboard` })
	end

	-- the sheet of the selected issue
	local r = rowOf(view, u.sel)
	if r then
		local sheet = kit.el(body, "sheet", "section", { class = "rhi-sheet", tabindex = "-1", ["aria-label"] = `Issue {r.issue}`, keys = { escape = "back" }, on = {
			shortcut = function(ui: PaneUI, _ev: PaneEvent)
				u.open = false
				c.render(ui)
				ui.focus(rowKey(r.issue))
			end,
		} })
		kit.button(sheet, "back", { class = "rhd-button rhi-back", on = {
			click = function(ui: PaneUI, _ev: PaneEvent)
				u.open = false
				c.render(ui)
				ui.focus(rowKey(r.issue))
			end,
		} }, "back", "Back")
		local d = m.detail
		Sheet.draw(sheet, {
			dir = dir,
			row = r,
			detail = if d and d.issue == r.issue then d else nil,
			session = session[r.issue] == true,
			listed = function(id: string): boolean
				return rowOf(view, id) ~= nil
			end,
			-- a relation pressed: that issue selected, its ancestors opened; when the controls would hide it, they go back
			-- to showing everything (closed ones too, for a closed one)
			go = function(ui: PaneUI, id: string)
				local to = rowOf(view, id)
				if not to then
					return
				end
				local up = to.up
				while up and view.rows[up] do
					u.shut[view.rows[up].issue] = nil
					up = view.rows[up].up
				end
				local visible = false
				for _, x in Issues.rows(view, u) do
					visible = visible or x.row.issue == id
				end
				if not visible then
					u.status, u.q = "all", ""
					if to.closed then
						u.closed = "recent"
					end
					if u.sort == "queue" and not to.queue then
						u.sort = "priority"
					end
				end
				shown = Issues.rows(view, u)
				pick(ui, `{listKey}`, id, true)
			end,
			send = c.send,
			render = c.render,
		})
	end
end

return Issues
