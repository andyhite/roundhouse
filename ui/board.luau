--!strict
-- The dashboard preview's Board tab: a project's issues as columns of cards, with the shared issue sheet
-- (issue-sheet.luau) beside the selected one, drawn with tern.kit into the tab's body. What it draws is the model's
-- `issues` (host/dashboard.luau: { dir, view (the project's issues file: towerView's shellIssues entry, its `board`,
-- `hidden` and `doneDays`), detail }), the same file and detail the Issues tab draws; what it sends is the Issues tab's
-- (issues.luau): issue "<dir>\n<id>" as the selection moves, issue-act "<dir>\n<id>\n<act>" from a card's menu or keys,
-- and the sheet's. The selection and the open sheet are the Issues tab's (Issues.ui), one per project, as in the
-- dashboard, where Issues and Board share theirs.
-- What it draws: how many open issues no column shows (their status is in none of the project's board.columns), then
-- the columns side by side in a row that scrolls sideways when they don't fit (dashboard.css), each its label and count
-- (the column's whole count: a file that cut rows says how many of its cards it left out) over its cards, in towerView's
-- order; Done (the closed issues of the last doneDays days) last, none with 0. A card: its title, its id, priority, owner
-- and children closed/total, a warning marker while it waits on a person, a blocked badge naming its open blockers, a
-- Done card's close reason. A click selects it and opens the sheet, a double-click shows the tab of the session running
-- on it, a right-click offers Show tab (while a session runs on it), Evidence (when it has a folder) and Open issue.
-- Keys in the columns: ↑/↓ the card above or below in its column, Home and End its column's first and last, ←/→ the
-- nearest card (the same place, else its last) in the next column that has one that way, ↵ opens the sheet, e its
-- evidence and i Open issue; Esc in the sheet goes back to the card. The selected card's column is scrolled into view
-- once per card and column, so a card a poll moves to another column is followed there. A relation pressed in the sheet
-- selects that issue: its card, or on the Issues tab when it has none. Below 600 px of its own width (dashboard.css) the
-- sheet takes the columns' place while it's open, with Back.
local kit = tern.kit
local Issues = require("issues")
local Sheet = require("issue-sheet")

local Board = {}

local cardKeys: { [string]: string } = {} -- each drawn card's key, by issue id, as the last draw made them
local revealed: { [string]: string } = {} -- by dir: "<issue> <column>" last scrolled into view while the Board shows
local reveal: string? = nil -- the card key the dashboard scrolls into view after this render
local drew = false -- whether this render drew the Board

-- The columns as drawn: { id, label, count, cards = { { row, card } } }, each card's row from the file.
function Board.columns(view: any): { any }
	local out = {}
	for _, c in view.board or {} do
		local cards = {}
		for _, k in c.cards do
			local r = view.rows[k.at]
			if r then
				table.insert(cards, { row = r, card = k })
			end
		end
		table.insert(out, { id = c.id, label = c.label, count = c.count or #cards, cards = cards })
	end
	return out
end

-- Where issue id's card is: its column's place and its own, nil when no column holds it.
function Board.at(cols: { any }, id: string?): (number?, number?)
	for i, c in (if id then cols else {}) do
		for j, x in c.cards do
			if x.row.issue == id then
				return i, j
			end
		end
	end
	return nil, nil
end

-- The card a key moves to from the selection (sel): ↑/↓ (prev/next) and Home/End within its column, ←/→ the nearest
-- card in the next column with one that way; with no card selected, the first card of the first column with one.
function Board.step(cols: { any }, sel: string?, a: string): string?
	local ci, ri = Board.at(cols, sel)
	if not (ci and ri) then
		for _, c in cols do
			if #c.cards > 0 then
				return c.cards[1].row.issue
			end
		end
		return nil
	end
	local cards = cols[ci].cards
	if a == "prev" or a == "next" then
		return cards[math.clamp(ri + (if a == "next" then 1 else -1), 1, #cards)].row.issue
	elseif a == "first" or a == "last" then
		return cards[if a == "first" then 1 else #cards].row.issue
	end
	local by = if a == "right" then 1 else -1
	local i = ci + by
	while cols[i] and #cols[i].cards == 0 do
		i += by
	end
	if not cols[i] then
		return sel
	end
	local to = cols[i].cards
	return to[math.min(ri, #to)].row.issue
end

-- The card key to scroll into view after this render (once per card and column, and again when the Board is drawn
-- anew), then none. The dashboard asks after every render.
function Board.reveal(): string?
	if not drew then
		table.clear(revealed) -- its columns are drawn anew next time, scrolled to their start
	end
	local k = reveal
	reveal, drew = nil, false
	return k
end

function Board.reset()
	table.clear(revealed)
	reveal, drew = nil, false
end

local function rowOf(view: any, id: string?): any
	for _, r in (if view and id then view.rows else {}) do
		if r.issue == id then
			return r
		end
	end
	return nil
end

-- What the dashboard's palette can do on the selected card now, as drawn last: act id -> { event, value } to send.
local cur: { [string]: { string } } = {}
function Board.acts(): { [string]: { string } }
	return cur
end

-- c: { issues (the model's), project (the shell's), send (ui, key, ev, value), render (ui), tab (ui, key, tab id) }.
function Board.draw(parent: any, c: any)
	cur = {}
	table.clear(cardKeys)
	local m = c.issues
	local view = m and m.view
	if not view then
		kit.el(parent, "loading", "div", { class = "rhs-more", role = "status", text = "Reading the issues…" })
		return
	end
	local dir = m.dir
	drew = true
	local u = Issues.ui(dir)
	if u.sel and not rowOf(view, u.sel) then
		u.sel, u.open = nil, false -- its issue left the list
	end
	local cols = Board.columns(view)
	local session = {}
	for _, x in (if c.project then c.project.sessions else {}) do
		if type(x.pane) == "number" and x.issue then
			session[x.issue] = true
		end
	end
	local sr = rowOf(view, u.sel)
	if sr then
		local base = `{dir}\n{u.sel}\n`
		if session[sr.issue] then
			cur["show-tab"] = { "issue-act", base .. "show-tab" }
		end
		if sr.evidence then
			cur.evidence = { "issue-act", base .. "evidence" }
		end
		cur["open-issue"] = { "issue-act", base .. "open-issue" }
	end
	local ci = Board.at(cols, u.sel)
	local spot = if ci then `{u.sel} {cols[ci].id}` else nil
	local moved = spot ~= revealed[dir] -- its card is new, or a poll moved it to another column: scrolled into view
	revealed[dir] = spot

	-- selects issue id, telling the host half; focus moves to its card
	local function pick(ui: PaneUI, key: string, id: string, focus: boolean?)
		if u.sel ~= id then
			u.sel = id
			c.send(ui, key, "issue", `{dir}\n{id}`)
		end
		c.render(ui)
		if focus and cardKeys[id] then
			ui.focus(cardKeys[id])
		end
	end

	local box = kit.el(parent, "board", "div", { class = "rhi rhb", ["data-open"] = if u.open and u.sel then "true" else nil })
	if view.error then
		local err = kit.el(box, "error", "div", { class = "rhd-banner", role = "status", ["data-tone"] = "error" })
		kit.el(err, "why", "span", { class = "rhd-banner-text", text = `Can't read the issues: {view.error}` })
	end
	if (view.hidden or 0) > 0 then
		kit.el(box, "hidden", "div", { class = "rhi-head rhs-more", role = "note",
			text = `{view.hidden} open issue{if view.hidden == 1 then "" else "s"} hidden: their status is in no column` })
	end
	local body = kit.el(box, "body", "div", { class = if rowOf(view, u.sel) then "rhi-body sheeted" else "rhi-body" })
	local list = kit.el(body, "cols", "div", { class = "rhi-list rhb-cols", role = "listbox", ["aria-label"] = "Board", ["aria-orientation"] = "horizontal",
		keys = { up = "prev", down = "next", home = "first", ["end"] = "last", left = "left", right = "right", enter = "open", e = "evidence", i = "open-issue" }, on = {
			shortcut = function(ui: PaneUI, ev: PaneEvent)
				local a = ev.value
				if a == "evidence" or a == "open-issue" then
					if u.sel then
						c.send(ui, ev.key, "issue-act", `{dir}\n{u.sel}\n{a}`)
					end
					return
				elseif a == "open" then
					if u.sel then
						u.open = true
						c.render(ui)
						ui.focus(`{body.key}/sheet`)
					end
					return
				end
				local to = Board.step(cols, u.sel, a)
				if to then
					pick(ui, ev.key, to, true)
				end
			end,
		} })
	if #cols == 0 then
		kit.el(list, "empty", "div", { class = "rhs-more", role = "status", text = "This board has no columns" })
	end
	for _, col in cols do
		local done = col.id == "done"
		local box2 = kit.el(list, col.id, "section", { class = "rhb-col", role = "group", ["aria-label"] = col.label,
			title = if done then `Closed in the last {view.doneDays} day{if view.doneDays == 1 then "" else "s"}` else nil })
		local head = kit.el(box2, "head", "div", { class = "rhs-section-head" })
		kit.el(head, "title", "span", { class = "rhs-title", text = col.label })
		kit.el(head, "count", "span", { class = "rhs-count", text = tostring(col.count) })
		local cards = kit.el(box2, "cards", "div", { class = "rhb-cards" })
		if col.count == 0 then
			kit.el(cards, "empty", "div", { class = "rhs-more", text = "No cards" })
		end
		for _, x in col.cards do
			local r, k = x.row, x.card
			local picked = r.issue == u.sel
			local menu = {}
			if session[r.issue] then
				table.insert(menu, { id = "show-tab", label = "Show tab" })
			end
			if r.evidence then
				table.insert(menu, { id = "evidence", label = "Evidence" })
			end
			table.insert(menu, { id = "open-issue", label = "Open issue" })
			local el = kit.el(cards, r.issue, "div", { class = "rhb-card", role = "option", tabindex = if picked then "0" else "-1",
				["aria-selected"] = if picked then "true" else "false", ["data-muted"] = r.closed == true, title = r.title, on = {
					click = function(ui: PaneUI, ev: PaneEvent)
						u.open = true
						pick(ui, ev.key, r.issue)
					end,
					dblclick = function(ui: PaneUI, ev: PaneEvent)
						if session[r.issue] then
							c.send(ui, ev.key, "issue-act", `{dir}\n{r.issue}\nshow-tab`)
						end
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
			cardKeys[r.issue] = el.key
			if picked and moved then
				reveal = el.key
			end
			kit.el(el, "title", "div", { class = "rhb-title", text = r.title })
			local meta = kit.el(el, "meta", "div", { class = "rhs-line rhb-meta" })
			kit.el(meta, "id", "span", { class = "rhs-id", text = r.issue })
			if r.priority then
				kit.el(meta, "prio", "span", { class = "rhi-prio", ["data-tone"] = r.priority, text = r.priority })
			end
			if r.owner then
				kit.el(meta, "owner", "span", { class = "rhi-col", text = r.owner })
			end
			if r.children then
				kit.el(meta, "kids", "span", { class = "rhi-col", text = `{r.children} children` })
			end
			if k.warn then
				kit.el(el, "warn", "div", { class = "rhb-warn", role = "note", text = `● {k.warn}` })
			end
			if k.blocked then
				kit.badge(el, "blocked", k.blocked, "error")
			end
			if r.closed and r.note then
				kit.el(el, "note", "div", { class = "rhi-note", text = r.note })
			end
		end
		if col.count > #col.cards then
			local n = col.count - #col.cards
			kit.el(box2, "cut", "div", { class = "rhs-more", text = `{n} more card{if n == 1 then "" else "s"} in the dashboard` })
		end
	end

	-- the sheet of the selected issue
	local r = rowOf(view, u.sel)
	if r then
		local function back(ui: PaneUI)
			u.open = false
			c.render(ui)
			if cardKeys[r.issue] then
				ui.focus(cardKeys[r.issue])
				ui.scroll_into_view(cardKeys[r.issue], "nearest") -- narrow, its columns were hidden when it was last scrolled to
			end
		end
		local sheet = kit.el(body, "sheet", "section", { class = "rhi-sheet", tabindex = "-1", ["aria-label"] = `Issue {r.issue}`, keys = { escape = "back" }, on = {
			shortcut = function(ui: PaneUI, _ev: PaneEvent)
				back(ui)
			end,
		} })
		kit.button(sheet, "back", { class = "rhd-button rhi-back", on = {
			click = function(ui: PaneUI, _ev: PaneEvent)
				back(ui)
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
			-- a relation pressed: its card selected, or, with none, the Issues tab on it
			go = function(ui: PaneUI, id: string)
				if not rowOf(view, id) then
					return
				end
				if Board.at(cols, id) then
					pick(ui, list.key, id, true)
				else
					if u.sel ~= id then
						u.sel = id
						c.send(ui, list.key, "issue", `{dir}\n{id}`)
					end
					c.tab(ui, list.key, "issues")
				end
			end,
			send = c.send,
			render = c.render,
		})
	end
end

return Board
