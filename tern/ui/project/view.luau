--!strict
-- The Project browser's View options (browser.luau): what each option can be, a pane's preferences checked when they come
-- back from a reload, and the View dialog that edits a draft of them. The dialog sits over the block, inside it (a veil
-- the block's size, so it never spills onto a neighbouring pane, however narrow): four
-- illustrated layout tiles (Tree, List, Board, Graph), Organization (Group by, Sort by, Closed
-- issues: Group by offers None only for List, and each layout remembers its own grouping), Issue rows (Density and Titles
-- as segmented pairs, Priority, Status; Board draws no Status choice: its cards always say theirs), a live preview the
-- caller draws from the draft, a note, then Cancel and Apply. Graph has none of those fields or the preview: it groups,
-- sorts and lays out nothing a field could change (graph.luau), so only its note shows. It changes nothing itself:
-- Cancel (or Escape) drops the draft, Apply hands it to the caller, which keeps it for this pane alone.
local kit = tern.kit

local View = {}

View.LAYOUTS = { { id = "tree", label = "Tree" }, { id = "list", label = "List" }, { id = "board", label = "Board" }, { id = "graph", label = "Graph" } }
View.GROUPS = {
	{ id = "epic", label = "Epic" },
	{ id = "status", label = "Ticket status" },
	{ id = "priority", label = "Priority" },
	{ id = "activity", label = "Activity" },
	{ id = "attention", label = "Attention" },
	{ id = "none", label = "None" },
}
View.SORTS = { { id = "project", label = "Project order" }, { id = "priority", label = "Priority" }, { id = "updated", label = "Updated" }, { id = "title", label = "Title" } }
View.CLOSED = { { id = "collapsed", label = "Collapsed" }, { id = "show", label = "Show" }, { id = "hide", label = "Hide" } }
View.DENSITY = { { id = "compact", label = "Compact" }, { id = "comfortable", label = "Comfortable" } }
View.TITLES = { { id = "one", label = "One line" }, { id = "two", label = "Two lines" } }
View.PRIORITY = { { id = "urgent", label = "Urgent only" }, { id = "bars", label = "Bars" }, { id = "hidden", label = "Hidden" } }
View.STATUS = { { id = "adaptive", label = "Adaptive" }, { id = "icons", label = "Icons only" }, { id = "text", label = "Icon and text" } }

-- A pane's preferences when it has none of its own: the approved defaults.
function View.defaults(): any
	return { layout = "tree", groups = { tree = "epic", list = "status", board = "status" }, sort = "project", closed = "collapsed",
		density = "compact", titles = "one", priority = "urgent", status = "adaptive" }
end

local function has(list: { any }, id: any): boolean
	for _, x in list do
		if x.id == id then
			return true
		end
	end
	return false
end

-- The groupings a layout offers: None only for List.
function View.groupsFor(layout: string): { any }
	local out = {}
	for _, g in View.GROUPS do
		if g.id ~= "none" or layout == "list" then
			table.insert(out, g)
		end
	end
	return out
end

-- A copy of p: each field one of its choices, else the default's (what a reload brings back, or a draft).
function View.clean(p: any): any
	local d = View.defaults()
	local t = if type(p) == "table" then p else {}
	local out = table.clone(d)
	for _, f in { { "layout", View.LAYOUTS }, { "sort", View.SORTS }, { "closed", View.CLOSED }, { "density", View.DENSITY }, { "titles", View.TITLES },
		{ "priority", View.PRIORITY }, { "status", View.STATUS } } do
		out[f[1]] = if has(f[2], t[f[1]]) then t[f[1]] else d[f[1]]
	end
	out.groups = table.clone(d.groups)
	local g = if type(t.groups) == "table" then t.groups else {}
	for layout in d.groups do
		out.groups[layout] = if has(View.groupsFor(layout), g[layout]) then g[layout] else d.groups[layout]
	end
	return out
end

local function label(list: { any }, id: string): string
	for _, x in list do
		if x.id == id then
			return x.label
		end
	end
	return id
end
View.label = label

local function field(parent: any, key: string, name: string, options: { any }, value: string, pick: (PaneUI, string) -> ())
	local row = kit.el(parent, key, "div", { class = "rhp-field" })
	kit.el(row, "name", "span", { class = "rhp-field-name", text = name })
	kit.select(row, "pick", { class = "rhp-select", ["aria-label"] = name }, options, value, function(ui: PaneUI, id: string)
		pick(ui, id)
	end)
end

local function segment(parent: any, key: string, name: string, options: { any }, value: string, pick: (PaneUI, string) -> ())
	local row = kit.el(parent, key, "div", { class = "rhp-field" })
	kit.el(row, "name", "span", { class = "rhp-field-name", text = name })
	local seg = kit.el(row, "seg", "div", { class = "rhp-seg", role = "radiogroup", ["aria-label"] = name })
	for _, o in options do
		kit.el(seg, o.id, "button", { class = "rhp-seg-b", type = "button", role = "radio", text = o.label,
			["aria-checked"] = if o.id == value then "true" else "false", on = {
				click = function(ui: PaneUI, _ev: PaneEvent)
					pick(ui, o.id)
				end,
			} })
	end
end

-- Draws the dialog for draft d (View.clean's shape, edited in place) into parent. c: { preview (parent, draft): draws
-- the preview rows, render (ui), apply (ui), cancel (ui) }. Returns the dialog's node.
function View.draw(parent: any, d: any, c: any): any
	local function set(k: string, v: string)
		return function(ui: PaneUI)
			d[k] = v
			c.render(ui)
		end
	end
	-- inside the block, not a top layer: a layer is sized and placed against the window, so a narrow pane's dialog spilled
	local veil = kit.el(parent, "veil", "div", { class = "rhp-veil" })
	local box = kit.el(veil, "view", "div", { class = "rhp-dialog", role = "dialog", ["aria-modal"] = "true", ["aria-label"] = "View options",
		keys = { escape = "cancel" }, on = {
			shortcut = function(ui: PaneUI, _ev: PaneEvent)
				c.cancel(ui)
			end,
		} })
	kit.el(box, "title", "h2", { class = "rhp-dialog-title", text = "View options" })
	local tiles = kit.el(box, "layouts", "div", { class = "rhp-tiles", role = "radiogroup", ["aria-label"] = "Layout" })
	for _, l in View.LAYOUTS do
		local t = kit.el(tiles, l.id, "button", { class = "rhp-tile", type = "button", role = "radio", ["aria-checked"] = if d.layout == l.id then "true" else "false",
			["data-layout"] = l.id, on = {
				click = function(ui: PaneUI, _ev: PaneEvent)
					d.layout = l.id
					c.render(ui)
				end,
			} })
		kit.el(t, "art", "span", { class = "rhp-art", ["aria-hidden"] = "true" })
		kit.el(t, "label", "span", { text = l.label })
	end
	if d.layout ~= "graph" then
		local org = kit.el(box, "org", "section", { class = "rhp-fields", ["aria-label"] = "Organization" })
		kit.el(org, "head", "h3", { class = "rhp-fields-head", text = "Organization" })
		field(org, "group", "Group by", View.groupsFor(d.layout), d.groups[d.layout], function(ui: PaneUI, id: string)
			d.groups[d.layout] = id
			c.render(ui)
		end)
		field(org, "sort", "Sort by", View.SORTS, d.sort, function(ui: PaneUI, id: string)
			set("sort", id)(ui)
		end)
		field(org, "closed", "Closed issues", View.CLOSED, d.closed, function(ui: PaneUI, id: string)
			set("closed", id)(ui)
		end)
		local rows = kit.el(box, "rows", "section", { class = "rhp-fields", ["aria-label"] = "Issue rows" })
		kit.el(rows, "head", "h3", { class = "rhp-fields-head", text = "Issue rows" })
		segment(rows, "density", "Density", View.DENSITY, d.density, function(ui: PaneUI, id: string)
			set("density", id)(ui)
		end)
		segment(rows, "titles", "Titles", View.TITLES, d.titles, function(ui: PaneUI, id: string)
			set("titles", id)(ui)
		end)
		field(rows, "priority", "Priority", View.PRIORITY, d.priority, function(ui: PaneUI, id: string)
			set("priority", id)(ui)
		end)
		if d.layout ~= "board" then
			field(rows, "status", "Status", View.STATUS, d.status, function(ui: PaneUI, id: string)
				set("status", id)(ui)
			end)
		end
		c.preview(kit.el(box, "preview", "div", { class = "rhp-preview", role = "group", ["aria-label"] = "Preview" }), d)
	end
	kit.el(box, "note", "p", { class = "rhp-note", text = if d.layout == "graph" then "Arrows run from prerequisite to dependent: solid between the two issues, dashed through a child. Narrow panes list what each issue blocks and is blocked by."
		elseif d.layout == "board" then "Columns stack into sections in narrow panes."
		elseif d.status == "adaptive" then "Narrow lists keep text labels only for items that need you."
		else "Hover any issue for its full title, ID, priority and status." })
	local actions = kit.el(box, "actions", "div", { class = "rhp-actions" })
	kit.button(actions, "cancel", { class = "rhd-button", on = {
		click = function(ui: PaneUI, _ev: PaneEvent)
			c.cancel(ui)
		end,
	} }, nil, "Cancel")
	kit.button(actions, "apply", { class = "rhd-button", ["data-variant"] = "primary", on = {
		click = function(ui: PaneUI, _ev: PaneEvent)
			c.apply(ui)
		end,
	} }, nil, "Apply")
	return box
end

return View
