--!strict
-- The dashboard preview's Needs you inbox: the Overview's page (every project's items, grouped under each project's name)
-- and a project's Needs you tab (its own), drawn with tern.kit into the caller's parent. What it draws is the model's
-- `needs` (host/dashboard.luau: { scope ("all" or the project's dir), view (needs.json: towerView's shellNeeds) }), and
-- `work.needs` and `pending` for what's on its way; what it sends is data the host half checks against needs.json as it
-- is now: need, a JSON { op, id, text?, digest?, ask? }. show-tab, evidence, open-issue and open-patch run there; reply,
-- approve, reject, unblock, walk and plan are handed to roundhouse's dashboard, which runs them with its own inbox code
-- (host/shell.luau, host/selection.luau's send, decide and agent).
-- What it draws: a head (the scope's count line and its filter: All, Questions, Proposals, Approvals with their counts),
-- then the list beside the selected item, split by a divider a drag moves (kit split; below 600 px of its own width, a
-- container query, the list alone, or the item under Back while one is open). The list: each item (its kind as a badge in
-- its tone, its issue's title, the issue id, its project · issue · why and its age), the Overview's under its project's
-- name; an unknown row disabled, its reason its tooltip; a row a sent answer hides until a later poll isn't drawn (the
-- next one is selected in its place). The item: its title, kind · id · who and when, its actions (Show tab while its
-- session has a tab, Evidence, Open issue; Unblock with agent and, from two, Walk me through all N, or Plan with agent),
-- what was asked (plain text: an agent's or a comment's words are untrusted) or why nothing was, what roundhouse said
-- after it, then its answer: a structured question's options (its consequence under each, the recommended one marked, its
-- why and context) with Something else…, a reply field (multiline; a waiting agent's is bound to the question showing when
-- its first character was typed, and a different question since disables Reply, saying so), a proposal's files, branch,
-- author and patch, what its preview leaves out (Open stored proposal for a cut one), one card per file with its diff,
-- and a reason field (Reject's). Approve and Reject ask in place first (Esc or Cancel closes it, sending nothing); a strip
-- whose proposal changed closes by itself, saying so. An approval, alert, waiting agent or blocked run shows its alert,
-- what to do in its tab, the steps that clear it and its facts. Under the answer: the error of a failed one (its draft
-- kept: Reply again retries), busy while it runs.
-- Drafts are each row's own (by row id, which names its project: one issue id in two projects is two drafts), kept while
-- the preview is open whatever polling brings, never written back into a field that's being typed in (the kit writes a
-- field only when its text differs from what was last typed), and dropped once its answer went. A press does nothing
-- while its row's answer is on its way (pending, busy or sent): one action never sends twice.
-- Keys in the list: ↑/↓, Home and End move between items, ↵ opens the item (focus on its answer), e Evidence, t Show
-- tab, i Open issue; in the item ⌘↵ sends its reply (or asks to Approve a proposal alone), Esc goes back to the list. ⌥←/⌥→
-- in the list or the item move the divider 500 bp (kept per scope, within the drag's 25-70%). A right-click on a row
-- selects it and offers its item's actions (Approve… and Reject… open the in-place strip, sending nothing themselves).
local kit = tern.kit
local encode = require("json").encode

local Needs = {}

local uis: { [string]: any } = {} -- by scope: { sel (a row id), open (the item shown, narrow), filter, share }
local drafts: { [string]: any } = {} -- by row id: { text, ask (a waiting agent's question it's bound to), pick (an option) }
local confirms: { [string]: any } = {} -- by row id: an open Approve or Reject strip: { op, digest }
local notes: { [string]: string } = {} -- by row id: why a strip closed by itself, until the next press there
local sending: { [string]: number } = {} -- by row id: the model rev a request was sent on, until a newer model says
local FILTERS = { "all", "questions", "proposals", "approvals" }
local SHARE_MIN, SHARE_MAX, SHARE_STEP = 2500, 7000, 500 -- the list's share of the split, in basis points

local function trim(s: string): string
	return string.match(s, "^%s*(.-)%s*$") or ""
end

-- spans ({ t, s } each), a span, or a string, as its plain text
local function plain(v: any): string
	if type(v) == "string" then
		return v
	elseif type(v) == "table" and type(v.t) == "string" then
		return v.t
	end
	local out = {}
	for _, sp in (if type(v) == "table" then v else {}) do
		table.insert(out, plain(sp))
	end
	return table.concat(out)
end

-- Forgets every scope's state: the pane went.
function Needs.reset()
	table.clear(uis)
	table.clear(drafts)
	table.clear(confirms)
	table.clear(notes)
	table.clear(sending)
end

local function uiOf(scope: string): any
	local u = uis[scope]
	if not u then
		u = { sel = nil, open = false, filter = "all", share = 4000 }
		uis[scope] = u
	end
	return u
end

-- scope's state, made on first use: what an entry point's go selects (dashboard.luau's follow).
function Needs.ui(scope: string): any
	return uiOf(scope)
end

-- What a reload keeps (dashboard.luau's keep): each scope's selection, filter and divider, and each row's draft with its
-- caret, the question it's bound to and the option picked; not a draft whose answer is on its way from here (the window
-- half drops one roundhouse is still running).
function Needs.saved(): any
	local u, d = {}, {}
	for scope, x in uis do
		u[scope] = { sel = x.sel, open = x.open or nil, filter = x.filter, share = x.share }
	end
	for id, x in drafts do
		if not sending[id] and (x.text ~= "" or x.pick) then
			d[id] = { text = x.text, pick = x.pick, ask = x.ask, caret = x.caret }
		end
	end
	return { ui = u, drafts = d }
end

-- Takes back what saved kept (at mount, before the first render), each field only of its type; nothing is sent.
function Needs.restore(t: any)
	if type(t) ~= "table" then
		return
	end
	for scope, x in (if type(t.ui) == "table" then t.ui else {}) do
		if type(scope) == "string" and type(x) == "table" then
			local u = uiOf(scope)
			u.sel = if type(x.sel) == "string" then x.sel else nil
			u.open = x.open == true
			u.filter = if table.find(FILTERS, x.filter) then x.filter else "all"
			u.share = if type(x.share) == "number" then math.clamp(x.share, 2500, 7000) else u.share
		end
	end
	for id, x in (if type(t.drafts) == "table" then t.drafts else {}) do
		if type(id) == "string" and type(x) == "table" and type(x.text) == "string" then
			drafts[id] = { text = x.text, pick = if type(x.pick) == "number" then x.pick else nil, ask = if type(x.ask) == "string" then x.ask else nil,
				caret = if type(x.caret) == "number" then x.caret else nil }
		end
	end
end

-- What's on its way for row id: "busy" (sent from here and no newer model yet, pending in the host half, or running in
-- roundhouse's dashboard), "sent" (it went; its row hides until a later poll), else nil.
local function onWay(c: any, id: string): string?
	local w = c.work and c.work.needs and c.work.needs[id]
	if type(w) == "table" and w.sent then
		return "sent"
	elseif (sending[id] and sending[id] == c.rev) or (c.pending and c.pending["need:" .. id]) or (type(w) == "table" and w.busy) then
		return "busy"
	end
	return nil
end

-- What the dashboard's palette can do on the selected item now, as drawn last: act id -> { event, value } to send.
local cur: { [string]: { string } } = {}
function Needs.acts(): { [string]: { string } }
	return cur
end

-- c: { needs (the model's), work, pending, rev, send (ui, key, ev, value), render (ui) }.
function Needs.draw(parent: any, c: any)
	cur = {}
	local m = c.needs
	local view = m and m.view
	if not view then
		kit.el(parent, "loading", "div", { class = "rhs-more", role = "status", text = "Reading what needs you…" })
		return
	end
	local scope = m.scope
	local u = uiOf(scope)
	local head = view.inbox[scope] or view.inbox.all or { meta = "", filters = {} }
	for id, rev in table.clone(sending) do
		if rev ~= c.rev then
			sending[id] = nil -- a newer model: pending or work says what's on its way now
		end
	end

	-- the rows this scope shows: its own, under the filter, less what a sent answer hides
	local rows, order, byId = {}, {}, {}
	for _, r in view.rows do
		local mine = scope == "all" or r.dir == scope
		if mine and (u.filter == "all" or r.item.filter == u.filter) and onWay(c, r.id) ~= "sent" then
			table.insert(rows, r)
			byId[r.id] = r
			if not r.disabled then
				table.insert(order, r.id)
			end
		end
		if mine and onWay(c, r.id) == "sent" and drafts[r.id] then
			drafts[r.id] = nil -- its answer went
		end
	end
	if u.sel and not byId[u.sel] then
		-- gone (answered here or elsewhere, filtered out, or no longer listed): the next one in its place
		local was = table.find(u.order or {}, u.sel)
		local nextId = nil
		for i = (was or 0) + 1, #(u.order or {}) do
			nextId = nextId or (if byId[u.order[i]] and not byId[u.order[i]].disabled then u.order[i] else nil)
		end
		u.sel = nextId
		u.open = u.open and nextId ~= nil
	end
	local tg = if u.sel and byId[u.sel] then view.targets[u.sel] else nil
	if tg then
		local function can(op: string)
			cur[op] = { "need", encode({ op = op, id = u.sel }) }
		end
		if type(tg.pane) == "number" then
			can("show-tab")
		end
		if tg.hasEvidence then
			can("evidence")
		end
		can("open-issue")
	end
	u.order = order

	local box = kit.el(parent, "inbox", "div", { class = "rhi rhn", ["data-open"] = if u.open and u.sel then "true" else nil })
	local bar = kit.el(box, "head", "div", { class = "rhn-head" })
	kit.el(bar, "meta", "span", { class = "rhd-meta", text = head.meta })
	local seg = kit.el(bar, "filter", "div", { class = "rhi-seg", role = "group", ["aria-label"] = "Show" })
	for _, f in head.filters do
		if table.find(FILTERS, f.id) then
			kit.el(seg, f.id, "button", { class = "rhi-seg-b", type = "button", ["aria-pressed"] = if u.filter == f.id then "true" else "false", text = `{f.label} {f.count}`, on = {
				click = function(ui: PaneUI, _ev: PaneEvent)
					u.filter = f.id
					c.render(ui)
				end,
			} })
		end
	end

	local keys: { [string]: string } = {}
	local body = kit.el(box, "body", "div", { class = "rhn-body", split = { first = "list", grip = "grip", second = "item", bp = u.share }, keys = { ["alt+left"] = "narrower", ["alt+right"] = "wider" }, on = {
		resize = function(_ui: PaneUI, ev: PaneEvent)
			local f = tonumber(ev.value)
			if f then
				u.share = math.clamp(math.floor(f * 10000 + 0.5), SHARE_MIN, SHARE_MAX)
			end
		end,
		-- ⌥←/⌥→ with focus in the list or the item: the divider a step, kept as a drag keeps it
		shortcut = function(ui: PaneUI, ev: PaneEvent)
			local to = math.clamp(u.share + (if ev.value == "wider" then SHARE_STEP else -SHARE_STEP), SHARE_MIN, SHARE_MAX)
			if to ~= u.share then
				u.share = to
				c.render(ui)
			end
		end,
	} })
	local function pick(ui: PaneUI, id: string, open: boolean, focus: string?)
		u.sel, u.open = id, open
		c.render(ui)
		if focus then
			ui.focus(focus)
		end
	end
	local function send(ui: PaneUI, key: string, op: string, id: string, extra: any?)
		local here = op == "show-tab" or op == "evidence" or op == "open-issue" or op == "open-patch"
		if not here and onWay(c, id) then
			return -- already on its way: nothing twice
		end
		local req: any = { op = op, id = id }
		for k, v in extra or {} do
			req[k] = v
		end
		if not here then
			sending[id] = c.rev
		end
		c.send(ui, key, "need", encode(req))
	end

	local list = kit.el(body, "list", "div", { class = "rhi-list rhn-list", role = "listbox", ["aria-label"] = "Needs you",
		keys = { up = "prev", down = "next", home = "first", ["end"] = "last", enter = "open", e = "evidence", t = "show-tab", i = "open-issue" }, on = {
			shortcut = function(ui: PaneUI, ev: PaneEvent)
				local a = ev.value
				if a == "evidence" or a == "show-tab" or a == "open-issue" then
					if u.sel then
						send(ui, ev.key, a, u.sel)
					end
					return
				elseif a == "open" then
					if u.sel then
						u.open = true
						c.render(ui)
						ui.focus(`{body.key}/item`)
					end
					return
				end
				local i = table.find(order, u.sel or "") or 0
				local to = if a == "first" then 1 elseif a == "last" then #order elseif a == "next" then i + 1 else (if i == 0 then 1 else i - 1)
				local id = order[math.clamp(to, 1, math.max(1, #order))]
				if id then
					pick(ui, id, false, keys[id])
				end
			end,
		} })
	if #rows == 0 then
		kit.empty(list, "empty", {}, if u.filter == "all" then "Nothing needs you" else "Nothing here", "Questions, proposals and waiting agents show here.", "inbox")
	end
	-- the right-click menu of row r: what its item offers, each choice sending what its button sends
	local function menuRows(r: any): { any }
		local t = view.targets[r.id]
		local rows: { any } = {}
		if not t then
			return rows
		end
		local busy = onWay(c, r.id) ~= nil
		if type(t.pane) == "number" then
			table.insert(rows, { id = "show-tab", label = "Show tab" })
		end
		if t.hasEvidence then
			table.insert(rows, { id = "evidence", label = "Evidence" })
		end
		table.insert(rows, { id = "open-issue", label = "Open issue" })
		if type(t.unblock) == "number" then
			table.insert(rows, { id = "unblock", label = "Unblock with agent", disabled = busy })
			if t.unblock > 1 then
				table.insert(rows, { id = "walk", label = `Walk me through all {t.unblock}`, disabled = busy })
			end
		elseif t.plan then
			table.insert(rows, { id = "plan", label = "Plan with agent", disabled = busy })
		end
		if t.proposal and t.inbox then
			for _, b in t.inbox.buttons do
				if b.act == "approve" or b.act == "reject" then
					local blank = trim((drafts[r.id] or { text = "" }).text) == ""
					table.insert(rows, { id = b.act, label = b.label .. "…", disabled = busy or b.off ~= nil or (b.needs ~= nil and blank), destructive = b.variant == "danger" })
				end
			end
		end
		return rows
	end
	-- A group's key: its dir, or for a long one (a temp folder, a deep checkout) a short hash of it, so a row's key under
	-- it (its id names the dir again, and its parts their own) stays within Tern's 128 bytes for a UI key.
	local function groupKey(dir: string): string
		if #dir <= 24 then
			return "g " .. dir
		end
		local h = 5381
		for i = 1, #dir do
			h = (h * 33 + string.byte(dir, i)) % 4294967296
		end
		return string.format("g~%08x", h)
	end
	local group, last = list, nil
	for _, r in rows do
		if scope == "all" and r.dir ~= last then
			last = r.dir
			group = kit.el(list, groupKey(r.dir), "div", { class = "rhx-group", role = "group", ["aria-label"] = r.project })
			kit.el(group, "name", "div", { class = "rhs-title", text = r.project })
		end
		local it = r.item
		local el = kit.el(group, r.id, "div", { class = "rhi-row rhn-row", role = "option", tabindex = if r.id == u.sel then "0" else "-1",
			["aria-selected"] = if r.id == u.sel then "true" else "false", ["aria-disabled"] = if r.disabled then "true" else nil,
			title = if type(r.disabled) == "string" then r.disabled else nil, on = if r.disabled then nil else {
				click = function(ui: PaneUI, _ev: PaneEvent)
					pick(ui, r.id, true)
				end,
				dblclick = function(ui: PaneUI, ev: PaneEvent)
					send(ui, ev.key, "show-tab", r.id)
				end,
				contextmenu = function(ui: PaneUI, ev: PaneEvent)
					pick(ui, r.id, false)
					ui.menu(ev.key, menuRows(r), { x = ev.clientX, y = ev.clientY })
				end,
				menu = function(ui: PaneUI, ev: PaneEvent)
					local op, t = ev.value, view.targets[r.id]
					if op == "approve" or op == "reject" then
						-- asks in place first, like the buttons: only the strip's Approve/Reject sends
						if t and t.proposal and not onWay(c, r.id) then
							notes[r.id], confirms[r.id] = nil, { op = op, digest = t.proposal.digest or "" }
							pick(ui, r.id, true, `{body.key}/item/need/answer/confirm/actions/go`)
						end
					elseif op ~= "" then
						send(ui, ev.key, op, r.id)
					end
				end,
			} })
		keys[r.id] = el.key
		local line = kit.el(el, "line", "div", { class = "rhs-line" })
		kit.badge(line, "kind", it.kind, it.tone)
		kit.el(line, "title", "span", { class = "rhi-title", text = it.label or "" })
		if it.issue then
			kit.el(line, "id", "span", { class = "rhs-id", text = it.issue })
		end
		if it.value and it.value ~= "" then
			kit.el(line, "age", "span", { class = "rhi-col rhi-age", text = it.value })
		end
		kit.el(el, "sub", "div", { class = "rhs-sub", title = it.detail, text = it.detail or "" })
	end
	local more = view.more or 0
	if more > 0 then
		kit.el(list, "more", "div", { class = "rhs-more", text = `{more} more in the dashboard` })
	end
	kit.el(body, "grip", "div", { class = "rhd-grip rhn-grip", role = "separator", ["aria-orientation"] = "vertical", ["aria-label"] = "Resize the list" })

	-- the selected item, answered in place
	local item = kit.el(body, "item", "section", { class = "rhi-sheet rhn-item", tabindex = "-1", ["aria-label"] = "The selected item", keys = { escape = "back" }, on = {
		shortcut = function(ui: PaneUI, _ev: PaneEvent)
			local id = u.sel
			u.open = false
			c.render(ui)
			if id and keys[id] then
				ui.focus(keys[id])
			end
		end,
	} })
	local r = u.sel and byId[u.sel]
	local t = r and view.targets[r.id]
	if not (r and t) then
		kit.el(item, "none", "div", { class = "rhs-more", role = "status", text = if #order > 0 then "Select an item to answer it" else "" })
		return
	end
	kit.button(item, "back", { class = "rhd-button rhi-back", on = {
		click = function(ui: PaneUI, _ev: PaneEvent)
			u.open = false
			c.render(ui)
			if keys[r.id] then
				ui.focus(keys[r.id])
			end
		end,
	} }, "back", "Back")
	Needs.item(item, r, t, c, send)
end

-- The selected row r's item (t its target) into parent.
function Needs.item(parent: any, r: any, t: any, c: any, send: (ui: PaneUI, key: string, op: string, id: string, extra: any?) -> ())
	local id, it = r.id, r.item
	local way = onWay(c, id)
	local busy = way ~= nil
	local d = drafts[id] or { text = "" }
	local w = c.work and c.work.needs and c.work.needs[id]
	local failed = if type(w) == "table" and type(w.error) == "string" and not busy then w.error else nil
	local p, q, answer = t.proposal, t.ask, t.inbox
	local i = if type(t.input) == "table" then t.input else nil
	local run = string.sub(id, 1, 4) == "run "

	-- a strip whose proposal changed since it was asked closes by itself
	local cf = confirms[id]
	if cf and not (p and (p.digest or "") == cf.digest) then
		confirms[id] = nil
		notes[id] = "The proposal changed: review it again before you decide"
	end

	local sheet = kit.el(parent, "need", "div", { class = "rhi-detail", ["aria-label"] = it.label })
	local head = kit.el(sheet, "head", "div", { class = "rhi-sheet-head" })
	kit.el(head, "title", "span", { class = "rhi-sheet-title", text = it.label or t.issue })
	local line = kit.el(head, "line", "span", { class = "rhs-line" })
	kit.badge(line, "kind", it.kind, it.tone)
	kit.el(line, "id", "span", { class = "rhs-id", text = t.issue or "" })
	kit.el(line, "meta", "span", { class = "rhs-sub", text = it.meta or "" })

	-- its actions: the session's tab, Evidence, Open issue, then an agent for it
	local acts = kit.el(sheet, "acts", "div", { class = "rhd-actions" })
	local function action(key: string, label: string, op: string, title: string?, disabled: boolean?)
		kit.button(acts, key, { class = "rhd-button", title = title, disabled = disabled == true, on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				send(ui, ev.key, op, id)
			end,
		} }, nil, label)
	end
	if type(t.pane) == "number" then
		action("show-tab", "Show tab", "show-tab", "t")
	end
	action("evidence", "Evidence", "evidence", if t.hasEvidence then "e" else `{t.issue} has no evidence folder`)
	action("open-issue", "Open issue", "open-issue", "i")
	if type(t.unblock) == "number" then
		action("unblock", "Unblock with agent", "unblock", "Opens an agent that walks you through it", busy)
		if t.unblock > 1 then
			action("walk", `Walk me through all {t.unblock}`, "walk", "Opens an agent that walks you through this project's questions", busy)
		end
	elseif t.plan then
		action("plan", "Plan with agent", "plan", `Opens an agent that plans {t.plan} into issues`, busy)
	end

	-- what was asked, and what roundhouse said after it
	if run and i and i.kind == "ask" then
		local said = type(t.asked) == "string" and string.find(t.asked, "%S") ~= nil
		kit.el(sheet, "asked", "div", { class = if said then "rhi-text" else "rhs-more", text = if said then t.asked else "It said nothing before waiting: its tab has the whole conversation." })
	elseif type(it.body) == "string" then
		local msg = kit.el(sheet, "message", "div", { class = "rhi-comment" })
		kit.el(msg, "who", "div", { class = "rhs-sub", text = t.from or it.author or "" })
		kit.el(msg, "body", "div", { class = "rhi-text", text = it.body })
	elseif answer and answer.empty then
		kit.el(sheet, "empty", "div", { class = "rhs-more", text = answer.empty })
	end
	if type(t.said) == "string" then
		kit.el(sheet, "said", "div", { class = "rhs-more rhi-text", text = t.said })
	end

	-- an approval, alert, waiting agent or blocked run: what holds it and how to clear it
	if type(t.alert) == "string" then
		kit.el(sheet, "alert", "div", { class = "rhd-banner", role = "alert", ["data-tone"] = "warning", text = `{t.issue} {t.alert}` })
	end
	if type(t.clear) == "table" then
		local box = kit.el(sheet, "clear", "section", { class = "rhx-clear", ["aria-label"] = "How to clear it" })
		kit.el(box, "why", "div", { class = "rhi-error", text = `blocked: {t.reason or ""}` })
		kit.el(box, "lead", "div", { class = "rhi-text", text = t.clear.lead or "" })
		local ol = kit.el(box, "steps", "ol", { class = "rhx-steps" })
		for n, step in t.clear.steps or {} do
			local s = plain(step)
			kit.el(ol, n, "li", { class = "rhi-text mono", text = s })
		end
	elseif type(t.reason) == "string" and not answer then
		kit.el(sheet, "reason", "div", { class = "rhi-error", text = `blocked: {t.reason}` })
	end
	if i and i.kind ~= "ask" then
		kit.el(sheet, "note", "div", { class = "rhs-more", text = if i.kind == "approval" then "Its agent wants approval for a tool: answer it in its tab."
			else "Its agent is waiting in its tab for something Roundhouse can't answer: open it." })
	elseif not answer and type(t.alert) == "string" and string.find(t.alert, "approval") then
		kit.el(sheet, "note", "div", { class = "rhs-more", text = "Answer it in its tab: Show tab opens it." })
	end

	-- a structured question: its options, the recommended one marked, and Something else…
	local function setDraft(ui: PaneUI, text: string, pickN: number?, caret: number?)
		local was = drafts[id] or { text = "" }
		local blank = trim(was.text) == "" and was.pick == nil
		drafts[id] = { text = text, pick = pickN, ask = if run and trim(text) ~= "" then was.ask or (i and i.ask) else nil, caret = caret }
		if blank ~= (trim(text) == "" and pickN == nil) or pickN ~= was.pick then
			c.render(ui) -- only when Reply's state changes: a render per keystroke would fight an IME
		end
	end
	if q then
		-- a div, not a fieldset: Tern's UI bundle draws no `fieldset` ("unsupported tag")
		local box = kit.el(sheet, "ask", "div", { class = "rhn-ask", role = "radiogroup", ["aria-label"] = q.decision or "" })
		kit.el(box, "legend", "div", { class = "rhi-sheet-title", text = q.decision or "" })
		kit.el(box, "why", "div", { class = "rhs-more", text = `Recommended: {q.recommended or ""}. {q.why or ""}` })
		for n, o in q.options or {} do
			local on = d.pick == n and trim(d.text) == ""
			local opt = kit.el(box, n, "button", { class = "rhn-option", type = "button", role = "radio", ["aria-checked"] = if on then "true" else "false", on = {
				click = function(ui: PaneUI, _ev: PaneEvent)
					setDraft(ui, "", n)
				end,
			} })
			kit.el(opt, "answer", "span", { class = "rhn-answer", text = if o.answer == q.recommended then `{o.answer} · recommended` else o.answer })
			kit.el(opt, "what", "span", { class = "rhd-what", text = o.consequence or "" })
		end
		kit.el(box, "other", "input", { class = "rhi-input", type = "text", placeholder = "Something else…", ["aria-label"] = "Something else", value = d.text, on = {
			input = function(ui: PaneUI, ev: PaneEvent)
				setDraft(ui, ev.value, if trim(ev.value) == "" then (drafts[id] or {}).pick else nil, ev.caret)
			end,
		} })
		if type(q.context) == "string" and q.context ~= "" then
			kit.el(box, "context", "div", { class = "rhs-more", text = q.context })
		end
	end

	-- a proposal: its facts, what its preview leaves out, one card per file with its diff
	if p then
		local facts = kit.el(sheet, "facts", "dl", { class = "rhx-facts" })
		local function fact(key: string, label: string, text: string?)
			local row = kit.el(facts, key, "div", { class = "rhx-fact" })
			kit.el(row, "l", "dt", { class = "rhd-fact-label", text = label })
			kit.el(row, "v", "dd", { class = "rhx-fact-value mono", text = text or "unknown" })
		end
		fact("files", "Files", table.concat(p.files or {}, ", "))
		fact("branch", "Branch", p.branch)
		fact("by", "By", if p.by then (if p.when and p.when ~= "" then `{p.by} · {p.when} ago` else p.by) else nil)
		if p.patch then
			fact("patch", "Patch", p.patch)
		end
		if p.notice then
			local n = kit.el(sheet, "notice", "div", { class = "rhd-notice", role = "status", ["data-tone"] = p.notice.tone })
			kit.el(n, "text", "span", { class = "rhd-notice-text", text = p.notice.text })
			if p.full then
				kit.button(n, "open-patch", { class = "rhd-button", on = {
					click = function(ui: PaneUI, ev: PaneEvent)
						send(ui, ev.key, "open-patch", id)
					end,
				} }, nil, "Open stored proposal")
			end
		end
		for n, part in p.parts or {} do
			local card = kit.el(sheet, `patch{n}`, "section", { class = "rhn-file", ["aria-label"] = part.path })
			local h = kit.el(card, "head", "div", { class = "rhs-line" })
			kit.el(h, "path", "span", { class = "rhs-id", text = part.path })
			kit.el(h, "label", "span", { class = "rhs-sub", text = part.label })
			if part.adds then
				kit.el(h, "adds", "span", { class = "rhn-add", text = `+{part.adds}` })
				kit.el(h, "dels", "span", { class = "rhn-del", text = `−{part.dels}` })
			end
			if type(part.text) == "string" then
				-- the diff, a line each, its kind for its color: what Approve applies, drawn as text, never run
				local pre = kit.el(card, "diff", "pre", { class = "rhn-diff", tabindex = "0", ["aria-label"] = `{part.path}'s diff` })
				local ln = 0
				local text = if string.sub(part.text, -1) == "\n" then part.text else part.text .. "\n"
				for l in string.gmatch(text, "(.-)\n") do
					ln += 1
					local k = string.sub(l, 1, 1)
					local kind = if string.sub(l, 1, 2) == "@@" then "hunk" elseif string.sub(l, 1, 3) == "+++" or string.sub(l, 1, 3) == "---" or string.sub(l, 1, 4) == "diff" then "meta" elseif k == "+" then "add" elseif k == "-" then "del" else nil
					kit.el(pre, ln, "span", { class = "rhn-line", ["data-k"] = kind, text = l .. "\n" })
				end
			end
			if part.note then
				kit.el(card, "note", "div", { class = "rhs-more", text = part.note })
			end
		end
	end

	-- the reply or reason field, and the answer's buttons
	if answer and (answer.placeholder or q or #answer.buttons > 0) then
		local box = kit.el(sheet, "answer", "section", { class = "rhi-compose", ["aria-label"] = `Answer {t.issue}` })
		local off = if run and d.ask and i and d.ask ~= i.ask then "Its agent asks something else now: clear the draft to answer that"
			elseif run and not (i and i.kind == "ask") then "Its agent isn't asking a question now"
			else nil
		local replyText = if trim(d.text) ~= "" then d.text elseif q and d.pick and q.options[d.pick] then q.options[d.pick].answer else ""
		local function reply(ui: PaneUI, key: string)
			if busy or off or trim(replyText) == "" then
				return
			end
			send(ui, key, "reply", id, { text = replyText, ask = if run then d.ask or (i and i.ask) else nil })
			c.render(ui)
		end
		local function ask(ui: PaneUI, op: string)
			if busy or not p then
				return
			end
			notes[id], confirms[id] = nil, { op = op, digest = p.digest or "" }
			c.render(ui)
			ui.focus(`{box.key}/confirm/actions/go`)
		end
		local decideOnly = p and not q and answer.keys == "proposal"
		if answer.placeholder then
			kit.el(box, "field", "textarea", { class = "rhi-input", rows = 3, placeholder = answer.placeholder, ["aria-label"] = answer.placeholder,
				value = d.text, disabled = busy, keys = { ["cmd+enter"] = "send" }, on = {
					input = function(ui: PaneUI, ev: PaneEvent)
						setDraft(ui, ev.value, nil, ev.caret)
					end,
					shortcut = function(ui: PaneUI, ev: PaneEvent)
						if decideOnly then
							if p.digest then
								ask(ui, "approve")
							end
						else
							reply(ui, ev.key)
						end
					end,
				} })
		end
		local row = kit.el(box, "buttons", "div", { class = "rhd-actions" })
		local buttons = answer.buttons
		if q then
			buttons = { { key = "reply", act = "send", label = "Reply", primary = true, needs = "Pick an answer or type one first" } }
		end
		for _, b in buttons do
			local blank = trim(if b.act == "send" then replyText else d.text) == ""
			local why = if b.off then b.off elseif b.needs and blank then b.needs elseif b.act == "send" then off else nil
			kit.button(row, b.key, { class = "rhd-button", ["data-variant"] = if b.variant == "danger" then "danger" elseif b.primary then "primary" else nil,
				["aria-busy"] = if busy then "true" else nil, disabled = busy or why ~= nil, title = why or (if b.keys then "⌘↵" else nil), on = {
					click = function(ui: PaneUI, ev: PaneEvent)
						if b.act == "send" then
							reply(ui, ev.key)
						elseif not why then
							ask(ui, b.act)
						end
					end,
				} }, nil, if busy and way == "busy" then `{b.label}…` else b.label)
		end
		-- Approve and Reject ask here first
		local open = confirms[id]
		if open and p then
			local reject = open.op == "reject"
			local strip = kit.el(box, "confirm", "div", { class = "rhd-confirm", role = "alertdialog", ["aria-label"] = if reject then "Reject the proposal" else "Approve the proposal", keys = { escape = "cancel" }, on = {
				shortcut = function(ui: PaneUI, _ev: PaneEvent)
					confirms[id] = nil
					c.render(ui)
				end,
			} })
			kit.el(strip, "head", "div", { class = "rhd-confirm-head", text = if reject then `Reject {t.issue}'s proposal?` else `Approve {t.issue}'s proposal?` })
			kit.el(strip, "lead", "div", { class = "rhd-what", text = if reject then "It's dropped and your reason goes on the issue; the session can propose again."
				else `It applies the whole patch ({p.patch or "no patch id"}) to {table.concat(p.files or {}, ", ")} on main.` })
			local acts2 = kit.el(strip, "actions", "div", { class = "rhd-actions" })
			kit.button(acts2, "cancel", { class = "rhd-button", on = {
				click = function(ui: PaneUI, _ev: PaneEvent)
					confirms[id] = nil
					c.render(ui)
				end,
			} }, nil, "Cancel")
			kit.button(acts2, "go", { class = "rhd-button", ["data-variant"] = if reject then "danger" else "primary", on = {
				click = function(ui: PaneUI, ev: PaneEvent)
					local was = confirms[id]
					confirms[id] = nil
					if was and not busy then
						send(ui, ev.key, was.op, id, { digest = was.digest, text = if reject then (drafts[id] or { text = "" }).text else nil })
					end
					c.render(ui)
				end,
			} }, nil, if reject then "Reject" else "Approve")
		end
		if notes[id] then
			kit.el(box, "noted", "div", { class = "rhd-what", role = "status", text = notes[id] })
		end
		if off and trim(d.text) ~= "" then
			kit.el(box, "off", "div", { class = "rhi-error", role = "status", text = off })
		end
		if failed then
			kit.el(box, "error", "div", { class = "rhi-error", role = "alert", text = failed })
		end
	end

	-- its facts (a session's state, project, started; an issue's asked)
	if type(t.detail) == "table" and type(t.detail.facts) == "table" then
		local facts = kit.el(sheet, "about", "dl", { class = "rhx-facts" })
		for n, f in t.detail.facts do
			local row = kit.el(facts, n, "div", { class = "rhx-fact" })
			kit.el(row, "l", "dt", { class = "rhd-fact-label", text = tostring(f[1]) })
			kit.el(row, "v", "dd", { class = "rhx-fact-value", text = plain(f[2]) })
		end
	end
end

return Needs
