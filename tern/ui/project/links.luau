--!strict
-- The Graph's dependency editing (graph.luau draws the level, browser.luau wires this in as g.links): Link starts on a
-- card, the first endpoint is kept through Open, Back, the breadcrumb and Go to, a second card chosen opens Add
-- dependency; an edge (or a narrow relation, or d on a card) opens Remove dependency. It decides no relationship: what it
-- sends is `link "<dir>\n<seq>\n<add|rm>\n<blocker>\n<dependent>"`, which the host checks against what it lists and
-- `roundhouse issue <dependent> blocked-by add|rm <blocker>` checks against kata again before the one edit; the host's word
-- comes back as the model's issues.link { seq, state, error }.
-- What it keeps is the caller's per-project state u: link (the first endpoint while choosing the second), lnote (why a
-- choice was refused, under the prompt) and edit (the dialog: { kind = "add", a, b, dir = "blocks" | "blocked-by" } or
-- { kind = "rm", from, to (an edge's cards), curve ("direct": its solid arrow, "indirect": its dashed one, nil: both, a
-- narrow relation) | card (every pair of one card's edges), pick ("<blocker>>dependent>") },
-- each with sent (the seq on its way) and error (the host's refusal)). Nothing writes on Cancel, Escape, a refused
-- choice, a stale pair or a second click while one is on its way.
-- g: graph.luau's (view, P, u, rowsByIssue, state, project, render, level, drawKey) and browser.luau's (dir, send (ui, key,
-- ev, value), linkState (the model's issues.link), dialogKey (where the dialog is drawn), after (fn: run once drawn)).
local kit = tern.kit
local Graph = require("graph")

local Links = {}
local seq = 0

local function titleOf(g: any, key: string): string
	local at = g.rowsByIssue[key]
	return if at then g.view.rows[at].title else key
end

-- Whether issue a is inside b (b an ancestor of a), by the rows' parents.
local function inside(g: any, a: string, b: string): boolean
	local at = g.rowsByIssue[a]
	local up = if at then g.view.rows[at].up else nil
	while up do
		if g.view.rows[up].issue == b then
			return true
		end
		up = g.view.rows[up].up
	end
	return false
end

-- Why "blocker blocks dependent" can't be added, as the host and kata would refuse it, or nil: the dialog says so before
-- you confirm (roundhouse issue checks kata's own read again).
function Links.refusal(g: any, blocker: string, dependent: string): string?
	local b, d = g.rowsByIssue[blocker], g.rowsByIssue[dependent]
	if not (b and d) then
		return "That issue is no longer listed."
	elseif b == d then
		return "Select a different ticket."
	elseif inside(g, blocker, dependent) or inside(g, dependent, blocker) then
		return "A parent and its own child can't be linked."
	end
	local rows = g.view.rows
	for _, at in { b, d } do
		if rows[at].closed then
			return `“{rows[at].title}” is closed: its dependencies don't change.`
		elseif rows[at].acceptance then
			return "An acceptance criterion isn't work to link."
		end
	end
	local before: { [number]: { number } } = {} -- each place's blockers
	for _, p in (if g.view.graph then g.view.graph.links or {} else {}) do
		if p[1] == b and p[2] == d then
			return "These tickets already have this dependency."
		end
		before[p[2]] = before[p[2]] or {}
		table.insert(before[p[2]], p[1])
	end
	-- a cycle: the dependent already comes before the blocker, through any links
	local seen, queue = { [b] = true }, { b }
	while #queue > 0 do
		for _, x in before[table.remove(queue, 1) :: number] or {} do
			if x == d then
				return "This direction would create a dependency cycle."
			elseif not seen[x] then
				seen[x] = true
				table.insert(queue, x)
			end
		end
	end
	return nil
end

-- Focus back on the graph: the card's narrow item (hidden wide) and the drawing (hidden narrow).
local function refocus(ui: PaneUI, g: any, id: string?)
	local k = id and g.keyOf[id]
	if k then
		ui.focus(k)
	end
	ui.focus(g.drawKey)
end

-- Link from issue id: the prompt shows until a second card is chosen or Cancel.
function Links.start(ui: PaneUI, g: any, id: string)
	local u = g.u
	u.link, u.lnote, u.open = id, nil, false
	g.render(ui)
	refocus(ui, g, id)
end

function Links.cancel(ui: PaneUI, g: any)
	local u = g.u
	local was = u.link
	u.link, u.lnote = nil, nil
	g.render(ui)
	refocus(ui, g, was)
end

-- The second card chosen while linking: Add dependency, unless it's the first one or contains it (or is inside it).
function Links.choose(ui: PaneUI, g: any, key: string)
	local u = g.u
	if not (u.link and g.rowsByIssue[key]) then
		return
	elseif key == u.link then
		u.lnote = "Select a different ticket."
	elseif inside(g, key, u.link) or inside(g, u.link, key) then
		u.lnote = "A parent and its own child can't be linked."
	else
		u.lnote = nil
		u.edit = { kind = "add", a = u.link, b = key, dir = "blocks" }
		g.render(ui)
		ui.focus(`{g.dialogKey}/dir/blocks`)
		return
	end
	g.render(ui)
end

-- Remove: the edge from card a to card b (one confirmation, or one choice per concrete pair), only its solid or dashed
-- arrow's pairs when curve says which.
function Links.edge(ui: PaneUI, g: any, a: string, b: string, curve: string?)
	g.u.edit = { kind = "rm", from = a, to = b, curve = curve }
	g.render(ui)
	ui.focus(`{g.dialogKey}/actions/cancel`)
end

-- Remove: a dependency of card key, any of its edges' pairs on this level (the keyboard's d).
function Links.card(ui: PaneUI, g: any, key: string)
	g.u.edit = { kind = "rm", card = key }
	g.render(ui)
	ui.focus(`{g.dialogKey}/actions/cancel`)
end

-- The concrete pairs the open rm dialog offers, from the level as it is now: { b, d (issue ids or a ref), direct }, and
-- how many more its edges carry that the shell cut (an edge's more: indirect pairs through issues past its listing
-- limit, never offered, since only a listed pair is a link this dialog can name).
local function pairsOf(g: any, e: any): ({ any }, number)
	local out, more = {}, 0
	local rows = g.view.rows
	local function keyOf(k: any): string
		return if type(k) == "number" then rows[k].issue else k
	end
	for _, edge in (if g.level then g.level.edges else {}) do
		local from, to = keyOf(edge.from), keyOf(edge.to)
		if (e.card and (from == e.card or to == e.card)) or (from == e.from and to == e.to) then
			for _, p in edge.pairs do
				local b, d = keyOf(p[1]), rows[p[2]].issue
				local direct = b == from and d == to
				if e.curve == nil or (e.curve == "direct") == direct then
					table.insert(out, { b = b, d = d, direct = direct })
				end
			end
			if e.curve ~= "direct" then
				more += edge.more or 0
			end
		end
	end
	return out, more
end

-- A card as the graph draws it, in a dialog: el its node's key, key the issue (or ref).
local function card(parent: any, el: string, key: string, g: any, roll: any)
	local c = Graph.cardOf(g, key)
	local L = Graph.look(c, g, roll)
	local item = kit.el(parent, el, "div", { class = "rhg-item rhg-preview", ["data-look"] = L.kind, ["data-ext"] = c.ext, ["aria-hidden"] = "true" })
	Graph.cardBody(item, c, g, roll)
end

-- The open dialog over the block, into box (browser.luau's root), settled first by the host's word on what it sent.
function Links.dialog(box: any, g: any)
	local u = g.u
	if u.link and not g.rowsByIssue[u.link] then
		u.link, u.lnote = nil, nil -- the first endpoint left the list
	end
	local e = u.edit
	if not e then
		return
	end
	local l = g.linkState
	if e.sent and l and l.seq == e.sent and l.state ~= "busy" then
		if l.state == "done" then
			u.edit, u.link, u.lnote = nil, nil, nil
			g.after(function(ui: PaneUI)
				refocus(ui, g, u.sel)
			end)
			return
		end
		e.sent, e.error = nil, l.error or "Nothing changed"
	end
	local busy = e.sent ~= nil
	local function close(ui: PaneUI)
		u.edit = nil
		g.render(ui)
		refocus(ui, g, u.sel)
	end
	local function send(ui: PaneUI, key: string, op: string, blocker: string, dependent: string)
		if busy then
			return
		elseif l and l.state == "busy" then
			-- another change (from a dialog closed while it ran) still on its way: the host would refuse this one
			e.error = "Nothing changed: another dependency change is on its way. Try again once it's done."
			g.render(ui)
			return
		end
		seq = math.max(seq, if l then l.seq or 0 else 0) + 1
		e.sent, e.error = seq, nil
		g.send(ui, key, "link", `{g.dir}\n{seq}\n{op}\n{blocker}\n{dependent}`)
		g.render(ui)
	end
	local roll = Graph.rollup(g)
	local title, lead
	local pairs, chosen, multi, more = {}, nil, false, 0
	if e.kind == "add" then
		title = "Add dependency"
	else
		pairs, more = pairsOf(g, e)
		for _, p in pairs do
			chosen = if e.pick == `{p.b}>{p.d}` then p else chosen
		end
		if e.pick and not chosen then
			e.pick, e.gone = nil, true -- the pair chosen went: nothing is chosen for you
		end
		if #pairs == 1 and not e.gone then
			chosen = pairs[1]
		end
		multi = #pairs > 1 or e.gone == true
		local direct = #pairs == 1 and pairs[1].direct and not e.card and more == 0
		local cut = if more > 0 then ` {more} more {if more == 1 then "runs" else "run"} through issues past this project's listing limit and can't be listed here.` else ""
		title = if direct or (e.card and #pairs == 1 and more == 0) then "Remove dependency?" elseif e.card then "Remove a dependency?" else "Remove underlying dependency?"
		lead = if #pairs == 0 and more > 0 then `{more} dependenc{if more == 1 then "y runs" else "ies run"} through issues past this project's listing limit and can't be listed here: nothing to remove.`
			elseif #pairs == 0 then "This dependency is no longer there: nothing to remove."
			elseif e.gone and not chosen then "The pair you chose is no longer there: nothing was removed. Choose again."
			elseif multi then (if e.card or e.gone then "Select one pair to unlink." else "Select one pair to unlink. The dashed arrow stays until the last dependency is removed.") .. cut
			elseif more > 0 then `Only this dependency can be removed here.{cut}`
			elseif direct or e.card then "These tickets will remain in the project. Only this dependency will be removed."
			else "This arrow comes from the following dependency. Remove it from these tickets?"
	end
	local veil = kit.el(box, "veil", "div", { class = "rhp-veil" })
	local dlg = kit.el(veil, "link", "div", { class = "rhp-dialog rhg-dialog", ["data-pairs"] = multi, role = "dialog", ["aria-modal"] = "true",
		["aria-label"] = title, keys = { escape = "cancel" }, on = {
			shortcut = function(ui: PaneUI, _ev: PaneEvent)
				close(ui)
			end,
		} })
	kit.el(dlg, "title", "h2", { class = "rhp-dialog-title", text = title })
	local ready, go
	if e.kind == "add" then
		local blocker, dependent = if e.dir == "blocks" then e.a else e.b, if e.dir == "blocks" then e.b else e.a
		local why = Links.refusal(g, blocker, dependent)
		card(dlg, "a", e.a, g, roll)
		local seg = kit.el(dlg, "dir", "div", { class = "rhg-seg", role = "radiogroup", ["aria-label"] = "Dependency direction", keys = { left = "flip", right = "flip" }, on = {
			shortcut = function(ui: PaneUI, _ev: PaneEvent)
				e.dir = if e.dir == "blocks" then "blocked-by" else "blocks"
				g.render(ui)
				ui.focus(`{g.dialogKey}/dir/{e.dir}`)
			end,
		} })
		for _, x in { { id = "blocks", label = "Blocks" }, { id = "blocked-by", label = "Blocked by" } } do
			kit.el(seg, x.id, "button", { class = "rhg-seg-b", type = "button", role = "radio", ["aria-checked"] = if e.dir == x.id then "true" else "false",
				tabindex = if e.dir == x.id then "0" else "-1", disabled = busy, text = x.label, on = {
					click = function(ui: PaneUI, _ev: PaneEvent)
						e.dir, e.error = x.id, nil
						g.render(ui)
					end,
				} })
		end
		card(dlg, "b", e.b, g, roll)
		kit.el(dlg, "say", "p", { class = "rhg-say", role = "status", ["data-tone"] = if why then "warning" else nil,
			text = why or `“{titleOf(g, blocker)}” must finish before “{titleOf(g, dependent)}” can start.` })
		ready = why == nil
		go = function(ui: PaneUI, key: string)
			send(ui, key, "add", blocker, dependent)
		end
	else
		kit.el(dlg, "lead", "p", { class = "rhq-text", text = lead })
		local list = kit.el(dlg, "pairs", "div", { class = "rhg-pairs", role = if multi then "radiogroup" else nil, ["aria-label"] = if multi then "Dependencies" else nil })
		for n, p in pairs do
			local name = `{p.b}>{p.d}`
			local on = chosen == p
			local about = `{titleOf(g, p.b)} blocks {titleOf(g, p.d)}`
			local row = kit.el(list, n, if multi then "button" else "div", { class = "rhg-pair", type = if multi then "button" else nil,
				role = if multi then "radio" else "group", ["aria-checked"] = if multi then (if on then "true" else "false") else nil,
				["aria-label"] = about, disabled = if multi then busy else nil, on = if multi then {
					click = function(ui: PaneUI, _ev: PaneEvent)
						e.pick, e.error = name, nil
						g.render(ui)
					end,
				} else nil })
			if multi then
				kit.el(row, "dot", "span", { class = "rhq-radio", ["aria-hidden"] = "true" })
			end
			local both = kit.el(row, "cards", "span", { class = "rhg-pair-cards" })
			card(both, "b", p.b, g, roll)
			local mid = kit.el(both, "dir", "span", { class = "rhg-pair-dir", ["aria-hidden"] = "true" })
			kit.glyph(mid, "ico", "chev-r", "rhg-pair-ico")
			kit.el(mid, "t", "span", { text = "Blocks" })
			card(both, "d", p.d, g, roll)
		end
		ready = chosen ~= nil
		go = function(ui: PaneUI, key: string)
			if chosen then
				send(ui, key, "rm", chosen.b, chosen.d)
			end
		end
	end
	if e.error then
		local s = kit.el(dlg, "error", "div", { class = "rhd-notice", role = "alert", ["data-tone"] = "error" })
		kit.el(s, "text", "span", { class = "rhd-notice-text", text = e.error })
	end
	local acts = kit.el(dlg, "actions", "div", { class = "rhp-actions" })
	kit.button(acts, "cancel", { class = "rhd-button", on = {
		click = function(ui: PaneUI, _ev: PaneEvent)
			close(ui)
		end,
	} }, nil, "Cancel")
	local label = if e.kind == "add" then (if busy then "Adding…" else "Add dependency") else (if busy then "Removing…" else "Remove dependency")
	kit.button(acts, "go", { class = "rhd-button", ["data-variant"] = "primary", disabled = busy or not ready,
		title = if not ready and multi then "Select one pair first" else nil, on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				if ready then
					go(ui, ev.key)
				end
			end,
		} }, nil, label)
end

-- The prompt while linking, under the graph's bar: which card links, Cancel, and why a choice was refused.
function Links.prompt(main: any, g: any)
	local u = g.u
	if not (u.link and g.rowsByIssue[u.link]) then
		return
	end
	local p = kit.el(main, "gprompt", "div", { class = "rhg-prompt", role = "status" })
	local t = kit.el(p, "t", "span", { class = "rhg-prompt-text" })
	kit.el(t, "a", "span", { text = "Link " })
	kit.el(t, "what", "strong", { text = titleOf(g, u.link) })
	kit.el(t, "b", "span", { text = " to another ticket. Choose the direction next." })
	if u.lnote then
		kit.el(p, "note", "span", { class = "rhg-prompt-note", text = u.lnote })
	end
	kit.button(p, "cancel", { class = "rhd-button", on = {
		click = function(ui: PaneUI, _ev: PaneEvent)
			Links.cancel(ui, g)
		end,
	} }, nil, "Cancel")
end

return Links
