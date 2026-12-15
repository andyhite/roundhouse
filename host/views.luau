--!strict
-- The views: the key hints and status bar, the selected row's card and the session sheet, the Sessions, Needs you,
-- Feed and Overview pages, the filter field, and the rail and its dropdown.
local H = require("./base")
local LOOP_ICONS = H.LOOP_ICONS
local trim = H.trim
local u16 = H.u16
local Caret = H.Caret
local Issues = H.Issues
local keyed = H.keyed
local procs = H.procs
local setupNotes = H.setupNotes
local pageHead = H.pageHead
local startPanel = H.startPanel
local livePanel = H.livePanel
local answering = H.answering
local isQuestion = H.isQuestion
local sheetTarget = H.sheetTarget
local primary = H.primary
local answerField = H.answerField
local answerNote = H.answerNote
local replyText = H.replyText
local inboxRows = H.inboxRows
local viewsOf = H.viewsOf
local needle = H.needle
local pagesOf = H.pagesOf
local recentRows = H.recentRows
local inRecent = H.inRecent
local feedRows = H.feedRows
local feedLoaded = H.feedLoaded
local dropHidden = H.dropHidden
local PAGE = H.PAGE
local PLACES = H.PLACES
local PROJECT_LIST = H.PROJECT_LIST
local CARDS = H.CARDS
local here = H.here
local target = H.target
local blocks = H.blocks
local RAIL_COLS = H.RAIL_COLS
local SCALE = H.SCALE

-- The Needs you inbox's divider: the list's share of its split (the item's the rest), kept in tern.kv INBOX_KV for every
-- block, so it outlives polls, a reload and a block closed and opened again. A drag's `change` sets it (Tern holds the
-- split's `min` there); ⌥←/⌥→ move it INBOX_STEP (inboxResize), clamped so each side keeps INBOX_MIN cells, its handle
-- drawn held (`active`) for HELD_MS after the last. A page narrower than both sides (inboxNarrow) shows one pane: the
-- list, or with an item selected the item under Back (Esc too); widening it again draws the split at the share kept.
local INBOX_KV = "inbox-split"
local INBOX_MIN = { 20, 36 }
local INBOX_PAD = 6 -- the panes' padding and the divider, in cells
local INBOX_STEP = 0.05
local HELD_MS = 1200 * SCALE
local inboxShared: number? = nil -- kv's share, read once
local function inboxShare(): number
	if inboxShared == nil then
		local ok, v = pcall(tern.kv.get, INBOX_KV)
		inboxShared = if ok and type(v) == "number" and v > 0 and v < 1 then v else 0.36
	end
	return inboxShared :: number
end
local function setInboxShare(v: number)
	inboxShared = math.floor(v * 10000 + 0.5) / 10000
	pcall(tern.kv.set, INBOX_KV, inboxShared) -- a kv that can't be written keeps it for this run only
end
-- The page's width in cells: the block's, less the rail's (its least or its default share) beside it.
local function inboxCols(state: any): number
	local cols = state.cols or RAIL_COLS
	return if cols >= RAIL_COLS then cols - math.max(22, math.floor(cols * 0.2)) else cols
end
local function inboxNarrow(state: any): boolean
	return inboxCols(state) < INBOX_MIN[1] + INBOX_MIN[2] + INBOX_PAD
end
-- ⌥←/⌥→ in Needs you while its split shows: the divider one INBOX_STEP toward dir (-1 left, 1 right), each side kept
-- usable. False elsewhere.
local function inboxResize(state: any, cx: any, dir: number): boolean
	if state.view ~= "needs" or not state.data or inboxNarrow(state) then
		return false
	end
	local w, half = inboxCols(state), INBOX_PAD / 2
	setInboxShare(math.clamp(inboxShare() + dir * INBOX_STEP, (INBOX_MIN[1] + half) / w, 1 - (INBOX_MIN[2] + half) / w))
	local n = (state.inboxHeld or 0) + 1
	state.inboxHeld = n
	tern.timer(HELD_MS, function()
		if blocks[cx] and state.inboxHeld == n then
			state.inboxHeld = nil
			cx:render()
		end
	end)
	return true
end
-- A drag's release: every pane's share as drawn, the list's first.
local function inboxDrag(state: any, value: any)
	if type(value) == "table" and type(value[1]) == "number" and value[1] > 0 and value[1] < 1 then
		setInboxShare(value[1])
		state.inboxHeld = nil
	end
end

-- An issue's Attempts table in the selected row's card (towerView's history part with rows): oldest first, its
-- Total last. A card too narrow for all six hides #, then Ran, then Started, then Role; Outcome and Cost stay.
local ATTEMPT_COLS = {
	{ id = "n", head = "#", align = "end", mono = true, priority = 1 },
	{ id = "role", head = "Role", priority = 4 },
	{ id = "started", head = "Started", mono = true, priority = 3 },
	{ id = "ran", head = "Ran", mono = true, priority = 2 },
	{ id = "outcome", head = "Outcome", grow = 1, priority = 5 },
	{ id = "cost", head = "Cost", align = "end", mono = true, priority = 5 },
} :: { any }

-- The key hints in the bar: while the rail holds the keys, towerView's for the rail on the entry shown; else its keys
-- for an open reply or answer field, else for the selected row, else for nothing selected; then ←→ pages while the view
-- has more than one, and Esc to the rail where nothing else takes it.
local function hint(state: any): any
	local keys = state.data and state.data.keys
	if not keys then
		return nil
	end
	local spans = {}
	local function add(k: any)
		table.insert(spans, tern.ui.span(k.key, "key"))
		table.insert(spans, tern.ui.span(` {k.what}   `, "muted"))
	end
	if state.railFocus and keys.rail then
		for _, k in keys.rail[state.scope] or keys.rail.all do
			add(k)
		end
		return tern.ui.text(spans)
	end
	local sel = state.sel
	local picked = sel and state.data.targets[sel]
	local field = sel and (isQuestion(sel) or answering(state))
	local row = not field and Issues.row(state, sel)
	local list = if field then keys[picked and picked.inbox and picked.inbox.keys or "field"] elseif row and state.view == "board" and keys.board then keys.board[state.scope] elseif row and keys.issues then keys.issues[state.scope] else (sel and keys.rows[sel]) or (state.scope ~= "all" and keys.scoped[state.scope]) or keys.none
	if not field then -- the selection's actions first, as the palette lists them (H.actionHints: ACTIONS' labels and gates)
		for _, k in H.actionHints(state) do
			add(k)
		end
	end
	for _, k in list do
		add(k)
		if k.key == "↑↓" and row and row.kids > 0 and state.view == "issues" then
			add(keys.fold) -- a parent's ←→ after ↑↓
		end
	end
	if inRecent(state, sel) and #pagesOf(state) > 1 then
		add(keys.pages)
	elseif state.view == "feed" and keys.more and #feedRows(state) > state.data.feed.size then
		add(keys.more)
	elseif state.view == "needs" and keys.divider and not inboxNarrow(state) then
		add(keys.divider)
	end
	if not field and #spans > 0 then
		add(keys.back)
	end
	return if #spans > 0 then tern.ui.text(spans) else nil
end

-- The bar under the page, on every page: towerView's bar segments, then at its right a ? whose hovercard lists the key
-- hints (hint). The segs drop by priority as the block narrows; ? ranks above them all. A poll whose projection also
-- failed keeps the old data, and its old freshness isn't drawn (as in the head).
local function statusBar(state: any): any
	local data = state.data
	if not (data and data.bar) then
		return nil
	end
	local segs = {}
	for _, s in data.bar do
		if s.key ~= "updated" or not state.error or data.head.stale then
			table.insert(segs, tern.ui.node("seg", { key = s.key, icon = s.icon, text = s.text, tone = s.tone, side = s.side, priority = s.priority, title = s.title,
				min = if s.min then { w = s.min } else nil, actions = if s.act then { click = s.act } else nil }))
		end
	end
	local keys = hint(state)
	if keys then
		table.insert(segs, tern.ui.node("seg", { key = "keys", text = "?", side = "right", priority = 9, hovercard = keys }))
	end
	return tern.ui.node("status", { key = "bar" }, segs)
end

-- Why the selected blocked run is blocked and, in order, what clears it (clearSteps' lead, steps and after).
local function clearNotes(t: any): { any }
	local nodes = {
		tern.ui.text({ tern.ui.span(t.id, "code"), tern.ui.span("  blocked: " .. (t.reason or ""), "error") }),
		tern.ui.text(t.clear.lead),
	}
	local steps = {}
	for i, step in t.clear.steps do
		table.insert(steps, { tern.ui.span(`{i}.`, "muted"), step })
	end
	table.insert(nodes, tern.ui.kv(steps))
	if t.clear.after then
		table.insert(nodes, tern.ui.text(t.clear.after))
	end
	return nodes
end

-- The selected row's card under the Needs you and Projects lists (towerView's target detail; a session's shows in its
-- sheet instead, sessionSheet): under its head the action row (buttons for ↵ and e), then its facts,
-- a session's agent with its live timer, what the loop's watch alerts about it, a blocked run's clear steps, a
-- waiting agent's answer field, an issue waiting on you's question and reply field (Send stays in its editor),
-- then its issue's history (detail.history: a rule and a kv per part, a table for Attempts, which hides its least
-- useful columns first in a narrow pane: ATTEMPT_COLS' priorities).
--
-- With a row selected the card is the second pane of a stacked split under the list, at a fixed height (INSPECTOR's
-- least: the split's shares only ask for the least of it, which its minimum then holds, and styles.css takes the
-- divider's drag away), each pane scrolling on its own. With nothing selected there is no second pane: the list
-- alone takes the view.
local INSPECTOR = { "6lines", "16lines" }
local function beside(key: string, list: any, card: any): any
	if not card then
		return tern.ui.node("col", { key = key, grow = 1 }, { list })
	end
	return tern.ui.node("split", { key = key, grow = 1, dir = "col", sizes = { 0.999, 0.001 }, min = INSPECTOR }, { list, card })
end

-- A session's or issue's history under its card or sheet (detail.history): a rule and a kv per part, a table for Attempts.
local function historyNodes(d: any, body: { any })
	for _, h in d.history or {} do
		table.insert(body, keyed(tern.ui.rule(h.title), "rule " .. h.title))
		table.insert(body, keyed(if h.rows then tern.ui.table(ATTEMPT_COLS, h.rows) else tern.ui.kv(h.facts), "history " .. h.title))
	end
end

local function detailCard(state: any, asking: any): any
	local t = target(state)
	local d = t and t.detail
	if not d or sheetTarget(state) then
		return nil
	end
	-- the action row under the head, as in every card: Show tab, then Evidence and Open issue
	local buttons = {}
	if t.pane then
		table.insert(buttons, H.actionButton("show-tab", { key = "reveal", size = "sm" }))
	end
	table.insert(buttons, H.actionButton("open-evidence", { key = "evidence", size = "sm" }))
	table.insert(buttons, H.actionButton("open-issue", { key = "issue", size = "sm" }))
	local body = { tern.ui.node("row", { key = "actions", gap = "sm" }, buttons) }
	if t.unblock then -- an issue waiting on your reply: an agent to walk you through it, or all of its project's (a row of
		-- their own: the inspector's 56 columns don't hold them beside the others)
		local agentButtons = { tern.ui.button("Unblock with agent", { key = "unblock", icon = "app-omp", size = "sm", actions = { click = "unblock" } }) }
		if t.unblock > 1 then
			table.insert(agentButtons, tern.ui.button(`Walk me through all {t.unblock}`, { key = "unblock-all", icon = "list-checks", size = "sm", actions = { click = "unblock-all" } }))
		end
		table.insert(body, tern.ui.node("row", { key = "unblock", gap = "sm" }, agentButtons))
	elseif t.plan then -- a tracker ticket's mirror: an agent to plan it into issues
		table.insert(body, tern.ui.node("row", { key = "plan", gap = "sm" }, { tern.ui.button("Plan with agent", { key = "plan", icon = "app-omp", size = "sm", actions = { click = "plan" } }) }))
	end
	local facts = {} -- [label, spans] rows (a session's carry its sheet slot third, which the kv leaves out)
	for _, f in d.facts do
		table.insert(facts, { f[1], f[2] })
	end
	table.insert(body, tern.ui.kv(facts))
	if d.agent then
		local agent = table.clone(d.agent)
		agent.key = "agent"
		table.insert(body, tern.ui.node("agent", agent))
	end
	if type(t.alert) == "string" then
		table.insert(body, tern.ui.text({ tern.ui.span(t.id, "code"), tern.ui.span("  " .. t.alert, "warning") }))
	end
	if type(t.clear) == "table" then
		table.insert(body, tern.ui.col(clearNotes(t)))
	end
	if asking then
		table.insert(body, tern.ui.col(answerField(state, asking)))
	elseif answerNote(t) then
		table.insert(body, tern.ui.text(tern.ui.span(answerNote(t), "muted")))
	end
	historyNodes(d, body)
	return tern.ui.card(d.head, body, { key = "detail", meta = d.meta })
end

-- The selected session's sheet (sheetTarget: a project's Sessions row, running or recent; an Overview card's session row opens
-- its project with that row selected), docked right in the block's layer, not modal, so the list beside it still takes
-- clicks and ↑/↓ move the selection, the sheet following. Its head: the issue id and title, a close button (Esc does the
-- same). Its body: towerView's facts, what the watch alerts about it, a blocked run's clear steps, a waiting agent's
-- answer field, its lifecycle as a checklist (detail.lifecycle), its recent tool steps as a trace (detail.trace: none
-- without a readable transcript), a running session's context and subagents (detail.live: a rule and a kv each, its
-- running subagents as a trace), then its issue's history. Its footer: Evidence (e), Stop session (danger: asks in
-- a confirm modal, then closes its tab) and Show tab (↵, primary), the last two only while it has a tab.
local function sessionSheet(state: any, asking: any): any
	local t = sheetTarget(state)
	if not t then
		return nil
	end
	local d = t.detail
	local live = t.pane ~= nil
	-- its head (pageHead): the issue's title, under it towerView's sub (project and role, its state, its model when known),
	-- toned as its state; then its facts by their slot: tiles as a stats strip ("—" for an unknown one), kv as a kv (a
	-- head fact is what the head already says)
	local title = trim(if type(d.head) == "table" and d.head[2] then d.head[2].t else t.id)
	local tiles, rest = {}, {}
	for _, f in d.facts do
		local label, spans, slot = f[1], f[2], f[3]
		if slot == "tile" then
			local unknown = spans[1] and spans[1].s == "muted"
			table.insert(tiles, { label = label, value = if unknown then "—" else spans, sub = if unknown then spans else nil })
		elseif slot == "kv" then
			table.insert(rest, { label, spans })
		end
	end
	local sub = {}
	for _, s in d.sub or {} do
		table.insert(sub, tern.ui.span(s.t, s.s))
	end
	local body = {
		tern.ui.button("", { key = "close", icon = "x", size = "sm", variant = "quiet", title = "Close", keys = { "esc" }, actions = { click = "sheet-close" } }),
		pageHead("head", "terminal", d.tone, title, nil, sub, {}),
		tern.ui.node("stats", { key = "stats", items = tiles }),
	}
	if #rest > 0 then
		table.insert(body, keyed(tern.ui.kv(rest), "facts"))
	end
	if type(t.alert) == "string" then
		table.insert(body, tern.ui.text({ tern.ui.span(t.id, "code"), tern.ui.span("  " .. t.alert, "warning") }))
	end
	if type(t.clear) == "table" then
		table.insert(body, tern.ui.col(clearNotes(t)))
	end
	if asking then
		table.insert(body, tern.ui.col(answerField(state, asking)))
	elseif answerNote(t) then
		table.insert(body, tern.ui.text(tern.ui.span(answerNote(t), "muted")))
	end
	if type(t.report) == "string" then -- a failed, blocked or tab-closed run: its diagnostic report, reviewed before anything is copied
		table.insert(body, tern.ui.node("row", { key = "report", gap = "sm" }, {
			tern.ui.button("Copy diagnostic report…", { key = "copy-report", size = "sm", title = "Shows exactly what would be copied; nothing is copied until you confirm", actions = { click = "report-open=" .. (state.sel or "") } }),
		}))
	end
	table.insert(body, tern.ui.node("checklist", { key = "lifecycle", phases = { { id = "lifecycle", title = "Lifecycle", items = d.lifecycle } } }))
	if d.trace and #d.trace > 0 then
		table.insert(body, tern.ui.node("trace", { key = "steps", lines = d.trace }))
	end
	for _, part in d.live or {} do
		table.insert(body, keyed(tern.ui.rule(part.title), "rule " .. part.title))
		table.insert(body, keyed(tern.ui.kv(part.facts), "live " .. part.title))
		if part.lines and #part.lines > 0 then
			table.insert(body, tern.ui.node("trace", { key = "lines " .. part.title, lines = part.lines }))
		end
	end
	historyNodes(d, body)
	table.insert(body, tern.ui.node("row", { key = "foot", gap = "sm", justify = "end" }, {
		H.actionButton("open-evidence", { key = "evidence", variant = "quiet" }),
		tern.ui.button("Stop session", { key = "stop-session", icon = "stop", variant = "danger", disabled = if live then nil else "Its tab isn't open", actions = { click = "stop-session" } }),
		H.actionButton("show-tab", { key = "reveal", variant = if primary(state) == "sheet" then "primary" else "default",
			disabled = if live then nil else "Its tab isn't open" }),
	}))
	return tern.ui.node("overlay", { key = "sheet", side = "right", size = "md", head = { tern.ui.span("Session  ", "muted"), tern.ui.span(t.id, "code") }, ["end"] = "layer.sheet.close", foot = "layer.sheet.foot" }, body)
end

-- A range pager under a paged table: page of total items, size a page.
local function pager(page: number, total: number, size: number, label: string): any
	return tern.ui.node("pager", { key = "pager", page = page, total = total, size = size, label = label })
end

-- The `empty` line towerView gives view id's table in the scope.
local function emptyLine(state: any, id: string): string?
	if id == state.view and needle(state) then
		return `No rows match "{state.filter.text}"`
	end
	if id == "feed" and state.level == "warn" then
		return "No warnings or errors"
	elseif id == "feed" and state.level == "landed" then
		return "Nothing landed in the feed"
	end
	for _, v in viewsOf(state) do
		if v.id == id then
			return v.empty
		end
	end
	return nil
end

-- A project's Sessions: each of its rows as a session card (sessionRow, below), each free slot an idle card (a
-- placeholder), then the project's held-back issues as one muted line (towerView's held, when any); under them a Recent
-- head with its count and the page shown of the project's latest finished sessions (towerView's recent), each a session
-- card of the same look, then the range pager. A click on a card selects it (`row`), a double-click shows its tab
-- (`open-row`), a right-click offers towerView's menu for it (`rowmenu`, as a table row's), and the selected one draws as
-- such (styles.css, its role). A disabled card (idle slots, a merge) takes none, its tooltip towerView's. The selected
-- row's session opens in the sheet; any other card stacks under the list (beside).
local function menuLabel(name: string): string
	local words = string.gsub(name, "%-", " ")
	return string.upper(string.sub(words, 1, 1)) .. string.sub(words, 2)
end
-- One session of a project's Sessions as a card (a col styles.css draws as one), from towerView's row r (its agent
-- props, and cols: role and state badges and the second line). Its head line is glyph, issue id, role, state, title (the
-- rest of the width, cut with an ellipsis), then its meta at the right: model, tool count, cost and age (counting on
-- while it runs, frozen once it ended). Each part is as wide as its own content, and one with nothing to show is left
-- out; only the title grows, and the model is cut only once the title has no room left. Line two, always there so every
-- card is as tall, starts at the card's content edge: the tool a plain working session runs (name and target, its own
-- timer at the right), else towerView's text (muted; "Working…", a state's meaning, a reason, or nothing). click is its
-- click action. With plain (an Overview card's rows, click showing it on its page) it is Tern's `agent` row of r's agent
-- props instead, no card.
local function sessionRow(state: any, r: any, click: string, plain: boolean?): any
	local props: any = { key = r.id, role = "roundhouse.slot" }
	if r.disabled then
		props.title = if type(r.disabled) == "string" then r.disabled else nil
	else
		local menu = {}
		for _, name in r.menu or {} do
			table.insert(menu, { id = `rowmenu={name} {r.id}`, label = menuLabel(name) })
		end
		props.actions = { click = click, dblclick = "open-row=" .. r.id, menu = if #menu > 0 then menu else nil }
		props.role = if r.id == state.sel then "roundhouse.picked" else "roundhouse.row"
	end
	local a, c = r.agent or { name = r.id, status = "pending" }, r.cols or {}
	if plain then
		local p = table.clone(a)
		for k, v in props do
			p[k] = v
		end
		p.role = if r.disabled then nil else p.role
		return tern.ui.node("agent", p)
	end
	local stats = a.stats or {}
	local NBSP = "\u{A0}"
	local function str(s: any): string
		return if type(s) == "string" then s else ""
	end
	local function cellText(name: string, spans: any, extra: any?): any
		local p: any = { key = name, spans = spans, truncate = "end" }
		for k, v in extra or {} do
			p[k] = v
		end
		return tern.ui.node("text", p)
	end
	-- the glyph by its status (pending: its state badge's tone): a live dot, a check, a triangle, a square or a ring
	local g = ({ running = { "●", "success" }, done = { "✓", "success" }, failed = { "▲", "error" }, aborted = { "■", "muted" } })[a.status]
		or { "○", if a.status == "pending" and c.state then c.state.tone else "muted" }
	local glyph = tern.ui.span(g[1], g[2])
	if a.status == "running" then
		glyph.fx = "pulse"
	end
	local function badge(name: string, b: any?): any?
		return if b then tern.ui.node("badge", { key = name, text = b.text, tone = b.tone }) else nil
	end
	local timer = nil
	if type(stats.age) == "number" and (a.status == "running" or a.status == "pending") then
		timer = tern.ui.node("row", { key = "age" }, { tern.ui.node("elapsed", { key = "t", age = stats.age }) })
	elseif type(stats.took or stats.age) == "number" then
		timer = tern.ui.node("row", { key = "age" }, { tern.ui.node("elapsed", { key = "t", stopped = stats.took or stats.age }) })
	end
	local model = if type(a.model) == "string" then a.model else nil
	local short = if model then string.match(model, "[^/]+$") else nil
	local cost = stats.cost
	local head: { any } = {
		cellText("glyph", { glyph }, { aria = str(a.status) }),
		cellText("id", { tern.ui.span(str(a.name), "strong mono") }),
	}
	local function add(n: any?)
		if n then
			table.insert(head, n)
		end
	end
	add(badge("role", c.role))
	add(badge("state", c.state))
	-- the title and the model each name themselves in full on hover, however much of them a narrow card cuts
	add(cellText("task", { tern.ui.span(str(a.task)) }, { title = if str(a.task) ~= "" then a.task else nil }))
	if short then
		add(cellText("model", { tern.ui.span(short, "muted") }, { title = model }))
	end
	if type(stats.tools) == "number" and stats.tools > 0 then
		add(cellText("tools", { tern.ui.span("\u{F0AD}", "icon muted"), tern.ui.span(tostring(stats.tools), "muted mono") }))
	end
	if type(cost) == "number" and cost > 0 then
		add(cellText("cost", { tern.ui.span(if cost < 0.01 then "<$0.01" else string.format("$%.2f", cost), "mono") }))
	end
	add(timer)
	local line = c.line or {}
	local tool = if type(line.tool) == "table" then line.tool else nil
	local now: { any }
	if tool then
		local intent = tern.ui.span(if tool.intent then "  " .. tool.intent else "", "muted")
		intent.fx = "shimmer"
		now = { cellText("text", { tern.ui.span(str(tool.name)), intent }) }
		if type(tool.age) == "number" then
			table.insert(now, tern.ui.node("row", { key = "age" }, { tern.ui.node("elapsed", { key = "t", age = tool.age }) }))
		end
	else
		local text = str(line.text)
		now = { cellText("text", { tern.ui.span(if text ~= "" then text else NBSP, "muted") }) }
	end
	return tern.ui.node("col", props, {
		tern.ui.node("row", { key = "head", gap = "sm" }, head),
		tern.ui.node("row", { key = "now", gap = "sm" }, now),
	})
end
local function sessionsView(state: any, asking: any): any
	local scoped = state.data.scoped[state.scope]
	local list = {}
	for _, r in scoped.rows do
		table.insert(list, sessionRow(state, r, "row=" .. r.id))
	end
	if #list == 0 then
		table.insert(list, tern.ui.text(tern.ui.span(emptyLine(state, "sessions") or "", "muted")))
	end
	local recent, total = recentRows(state)
	local done = {}
	for _, r in recent do
		table.insert(done, sessionRow(state, r, "row=" .. r.id))
	end
	if total == 0 then
		table.insert(done, tern.ui.text(tern.ui.span(state.data.recent.empty, "muted")))
	end
	local _, p = pagesOf(state)
	local pane = { tern.ui.node("col", { key = "agents", gap = "xs" }, list) }
	if type(scoped.held) == "string" then
		table.insert(pane, keyed(tern.ui.text(tern.ui.span(scoped.held, "muted")), "held"))
	end
	table.insert(pane, keyed(tern.ui.rule({ tern.ui.span("Recent "), tern.ui.span(tostring(total), "muted") }), "recent-head"))
	table.insert(pane, tern.ui.node("col", { key = "recent", gap = "xs" }, done))
	if total > 0 then
		table.insert(pane, pager(p, total, state.data.recent.size, "sessions"))
	end
	return beside("sessions", tern.ui.node("col", { key = "pane", grow = 1, basis = 0 }, {
		tern.ui.node("scroll", { key = "list" }, pane),
	}), detailCard(state, asking))
end

-- The inbox's filter, a segmented strip: All, Questions, Proposals, Approvals with their counts (towerView's inbox).
local function inboxFilter(state: any): any
	local items = {}
	for _, f in state.data.inbox[state.scope].filters do
		table.insert(items, { id = f.id, label = { tern.ui.span(f.label .. " "), tern.ui.span(tostring(f.count), "muted") } })
	end
	return tern.ui.node("tabs", { key = "inbox-filter", variant = "segmented", active = state.inbox, items = items })
end

-- The selected question or proposal, answered in place: its head (pageHead: its kind's icon, the issue's title, then
-- kind · issue · project · who · when, with Open session and Unblock with agent at its right) and a rule; what
-- was asked as a message (towerView's item body: the issue's question, or what the waiting agent said, as markdown made
-- inert, its code running nothing); what roundhouse said after it, muted. A structured question (towerView's ask) is a
-- `questions` of its options (one click picks one; its consequence under it, the recommended one marked) with a Something
-- else… field, the draft, and its own submit is Reply; any other question a reply field. A proposal adds its files,
-- branch, author and patch id, what the preview leaves out (a cut one offers the stored proposal), one card per file of the
-- patch (towerView's proposal parts: path, what happened to it, +/− counts) over its native diff, and a reason field (Reject's). Under them, the error of a failed send, then the answer's
-- actions (towerView's target inbox: which, their labels and which is primary, the field's placeholder and the line when
-- nothing was asked); this adds only each one's disabled, while what it sends is blank.
-- Anything else (an alert, a blocked run) is its card as Sessions shows it.
local function inboxDetail(state: any, row: any): any
	local t = state.data.targets[row.id]
	local it, key = row.item, row.id
	if not t or not t.inbox then
		return detailCard(state, answering(state))
	end
	local p, q, inbox = t.proposal, t.ask, t.inbox
	local draft = state.drafts[key] or ""
	-- its head (pageHead): the kind's icon and tone, the issue's title, then kind · id · project, role and age; Open session
	-- and Unblock with agent (Walk me through all N) at its right, the answers' buttons staying under the form
	local headActs = {}
	if t.pane then
		table.insert(headActs, tern.ui.button("Open session", { key = "reveal", icon = "terminal", variant = "quiet", actions = { click = "reveal" } }))
	end
	if t.unblock then
		table.insert(headActs, tern.ui.button("Unblock with agent", { key = "unblock", icon = "app-omp", variant = "quiet", actions = { click = "unblock" } }))
		if t.unblock > 1 then
			table.insert(headActs, tern.ui.button(`Walk me through all {t.unblock}`, { key = "unblock-all", icon = "list-checks", variant = "quiet", actions = { click = "unblock-all" } }))
		end
	elseif t.plan then
		table.insert(headActs, tern.ui.button("Plan with agent", { key = "plan", icon = "app-omp", variant = "quiet", actions = { click = "plan" } }))
	end
	local kind = string.upper(string.sub(it.kind, 1, 1)) .. string.sub(it.kind, 2)
	local nodes = {
		pageHead("head", it.icon or "inbox", it.tone, it.label, nil,
			{ tern.ui.span(kind, it.tone or "muted"), tern.ui.span(" · ", "muted"), tern.ui.span(t.id, "code"), tern.ui.span(" · " .. it.meta, "muted") }, headActs),
		tern.ui.node("rule", { key = "rule" }),
	}
	if it.body then
		table.insert(nodes, tern.ui.node("message", { key = "message", author = it.author or t.id, time = if it.value ~= "" then it.value .. " ago" else nil }, {
			tern.ui.node("md", { text = it.body, run = false }),
		}))
	elseif inbox.empty then
		table.insert(nodes, tern.ui.text(tern.ui.span(inbox.empty, "muted")))
	end
	if t.said then
		table.insert(nodes, tern.ui.text(tern.ui.span(t.said, "muted")))
	end
	if q then
		local choices = {}
		for n, o in q.options do
			table.insert(choices, { value = tostring(n), label = if o.answer == q.recommended then o.answer .. " · recommended" else o.answer, detail = o.consequence })
		end
		local answer = if trim(draft) ~= "" then draft elseif state.picks[key] then tostring(state.picks[key]) else nil
		-- its own Submit, labelled Reply, sends it (one click on a choice, then Reply); required: no Skip, and Reply waits for an answer
		table.insert(nodes, tern.ui.node("questions", { key = "ask", submit = "Reply", answers = { ask = answer }, items = {
			{ id = "ask", prompt = q.decision, description = `Recommended: {q.recommended}. {q.why}`, choices = choices, other = { placeholder = "Something else…" }, required = true },
		} }, {
			tern.ui.node("input", { key = "ask.other", text = draft, cursor = state.cursors[key] or u16(draft), placeholder = "Something else…", icon = "pencil" }),
		}))
		if type(q.context) == "string" and q.context ~= "" then
			table.insert(nodes, tern.ui.text(tern.ui.span(q.context, "muted")))
		end
	end
	if p then
		local files = {}
		for i, f in p.files do
			table.insert(files, tern.ui.span(if i > 1 then ", " .. f else f, "path"))
		end
		local by = p.by or "unknown"
		if p.when and p.when ~= "" then
			by ..= ` · {p.when} ago`
		end
		local facts = {
			{ { tern.ui.span("Files") }, files },
			{ { tern.ui.span("Branch") }, { tern.ui.span(p.branch or "unknown", if p.branch then "code" else "muted") } },
			{ { tern.ui.span("By") }, { tern.ui.span(by) } },
		}
		if p.patch then
			table.insert(facts, { { tern.ui.span("Patch") }, { tern.ui.span(p.patch, "code") } })
		end
		table.insert(nodes, tern.ui.kv(facts))
		-- what the preview leaves out (cut, or no patch at all); a cut one offers the stored proposal
		if p.notice then
			local notice = { tern.ui.text(tern.ui.span(p.notice.text, p.notice.tone)) }
			if p.full then
				table.insert(notice, tern.ui.button("Open stored proposal", { key = "open-patch", variant = "quiet", icon = "file-code", actions = { click = `open-patch={key}` } }))
			end
			table.insert(nodes, tern.ui.node("row", { key = "patch-notice", gap = "sm", align = "center" }, notice))
		end
		-- one card per file of the patch: its path, what happened to it and its counts over its own native diff
		for i, part in p.parts do
			local head = { tern.ui.span(part.path, "path"), tern.ui.span(" · " .. part.label, "muted") }
			if part.adds then
				table.insert(head, tern.ui.span(`  +{part.adds}`, "success"))
				table.insert(head, tern.ui.span(` −{part.dels}`, "error"))
			end
			local body = {}
			if part.text then
				table.insert(body, tern.ui.node("diff", { key = "diff", text = part.text, path = part.path }))
			end
			if part.note then
				table.insert(body, tern.ui.text(tern.ui.span(part.note, "muted")))
			end
			table.insert(nodes, tern.ui.card(head, body, { key = `patch{i}` }))
		end
	end
	if inbox.placeholder then
		table.insert(nodes, tern.ui.node("editor", { key = "reply", text = draft, cursor = state.cursors[key] or u16(draft), maxLines = 8, placeholder = inbox.placeholder }))
	end
	if state.failed[key] then
		table.insert(nodes, tern.ui.text(tern.ui.span(state.failed[key], "error")))
	end
	local busy, lead = state.sending[key] ~= nil, primary(state) == "send"
	local acts = {}
	for _, b in inbox.buttons do
		-- Reply sends replyText (a structured question's pick too); Reject, the reason typed
		local blank = trim(if b.act == "send" then replyText(state, t, key) else draft) == ""
		table.insert(acts, tern.ui.button(b.label, { key = b.key, variant = if b.primary and lead then "primary" else b.variant, busy = busy, keys = b.keys,
			disabled = if b.off then b.off elseif b.needs and blank then b.needs else nil, actions = { click = `{b.act}={key}` } }))
	end
	if #acts > 0 then
		table.insert(nodes, tern.ui.node("row", { key = "acts", gap = "sm", justify = "end" }, acts))
	end
	return tern.ui.node("col", { key = "detail", gap = "md" }, nodes)
end

-- The Needs you page (the Overview's, and a project's tab): the inbox, a split of the list of what needs you (towerView's
-- row items: icon and tone by kind, the title, project · issue · reason, the age; the filter's only) and the selected
-- one beside it (inboxDetail), each pane scrolling on its own, the divider where the user left it (inboxShare). A page
-- too narrow for both (inboxNarrow) shows one pane under the same ids: the list, or the selected item under Back. A
-- project's tab heads it with its count and the filter (the
-- Overview's page has them in its head). A click selects an item, a double-click also shows its tab, a right-click
-- offers towerView's menu for it (as a Sessions row's); an unknown row is disabled, its reason its tooltip.
local INBOX_SPLIT = PAGE .. ".needs.split"
local INBOX = INBOX_SPLIT .. ".items.list"
local function inboxView(state: any): any
	local rows, items, pickedRow = inboxRows(state), {}, nil
	for _, r in rows do
		local menu = {}
		for _, name in r.menu or {} do
			table.insert(menu, { id = `rowmenu={name} {r.id}`, label = menuLabel(name) })
		end
		local it = r.item
		table.insert(items, tern.ui.node("item", { key = r.id, label = it.label, detail = it.detail, value = it.value, icon = it.icon, tone = it.tone,
			disabled = if r.disabled then true else nil, title = if type(r.disabled) == "string" then r.disabled else nil,
			actions = if #menu > 0 then { menu = menu } else nil }))
		if r.id == state.sel then
			pickedRow = r
		end
	end
	local list = if #items > 0 then tern.ui.node("list", { key = "list", selected = if pickedRow then `{INBOX}.{pickedRow.id}` else nil }, items)
		else tern.ui.node("empty", { key = "list", icon = "inbox", title = emptyLine(state, "needs") })
	local detail = if pickedRow then inboxDetail(state, pickedRow)
		else tern.ui.node("empty", { key = "detail", icon = "inbox", title = if #items > 0 then "Select an item to answer it" else "" })
	local nodes = {}
	if state.scope ~= "all" then
		table.insert(nodes, tern.ui.node("row", { key = "bar", justify = "between", align = "center" }, {
			tern.ui.text(tern.ui.span(state.data.inbox[state.scope].meta, "muted")), inboxFilter(state),
		}))
	end
	local items, answer = tern.ui.node("scroll", { key = "items" }, { list }), tern.ui.node("scroll", { key = "answer" }, { detail })
	if not inboxNarrow(state) then
		local share = inboxShare()
		table.insert(nodes, tern.ui.node("split", { key = "split", grow = 1, sizes = { share, 1 - share }, min = { `{INBOX_MIN[1]}ch`, `{INBOX_MIN[2]}ch` },
			active = if state.inboxHeld then 0 else nil }, { items, answer }))
	elseif pickedRow then
		-- Back (and Esc) drops the selection: the list again, the item's draft kept
		answer = tern.ui.node("scroll", { key = "answer" }, {
			tern.ui.node("row", { key = "back" }, { tern.ui.button("Back", { key = "back", variant = "quiet", keys = { "esc" }, actions = { click = "sheet-close" } }) }),
			detail,
		})
		table.insert(nodes, tern.ui.node("split", { key = "split", grow = 1 }, { answer }))
	else
		table.insert(nodes, tern.ui.node("split", { key = "split", grow = 1 }, { items }))
	end
	-- gap: a project's tab's count and filter bar stands clear of the inbox's frame under it
	return tern.ui.node("col", { key = "needs", grow = 1, gap = "sm" }, nodes)
end

-- The Feed view: its head row, the filter field (state.filter: a click in it or `/` opens it) and the level filter
-- (All, Warn+, Landed); then, scrolling under it (styles.css), the landed charts (towerView's feed charts: none
-- without a read), the entries feedRows keeps, as many as Show more has loaded, each day's under a rule naming it
-- (Today, Yesterday, a date) as one `trace` timeline, and the Show more row while they're more than a page.
local LEVELS = { { id = "all", label = "All" }, { id = "warn", label = "Warn+" }, { id = "landed", label = "Landed" } }
local function feedView(state: any): any
	local f, feed = state.filter, state.data.feed
	local rows = feedRows(state)
	local loaded = feedLoaded(state, #rows)
	local list = {}
	local c = feed.charts[state.scope]
	if c then
		table.insert(list, tern.ui.node("row", { key = "charts", gap = "lg" }, {
			tern.ui.node("chart", { key = "heat", kind = "heatmap", token = "success", rows = c.heat.rows, cols = c.heat.cols, cells = c.heat.cells, tips = c.heat.tips, summary = c.heat.summary }),
			tern.ui.node("chart", { key = "today", kind = "bars", size = "sm", series = c.today.series, summary = c.today.summary }),
		}))
	end
	local days = {}
	for i = 1, math.min(#rows, loaded * feed.size) do
		local r = rows[i]
		if #days == 0 or days[#days].day ~= r.day then
			table.insert(days, { day = r.day, lines = {} })
		end
		table.insert(days[#days].lines, r.line)
	end
	for _, d in days do
		table.insert(list, keyed(tern.ui.rule(d.day), "day " .. d.day))
		table.insert(list, tern.ui.node("trace", { key = "lines " .. d.day, lines = d.lines }))
	end
	if #rows == 0 then
		table.insert(list, keyed(tern.ui.text(tern.ui.span(emptyLine(state, "feed") or "", "muted")), "empty"))
	elseif #rows > feed.size then
		table.insert(list, tern.ui.node("pager", { key = "more", variant = "more", page = loaded, total = #rows, size = feed.size, label = "entries" }))
	end
	return tern.ui.node("col", { key = "feed", gap = "sm" }, {
		tern.ui.node("row", { key = "head", gap = "sm", align = "center", justify = "end" }, {
			tern.ui.node("input", { key = "filter", text = if f then f.text else "", cursor = if f then f.carets.text or u16(f.text) else 0, placeholder = "Filter events", icon = "search", min = { w = "24ch" } }),
			tern.ui.node("tabs", { key = "level", variant = "segmented", active = state.level or "all", items = LEVELS }),
		}),
		tern.ui.node("scroll", { key = "entries", gap = "sm" }, list),
	})
end

-- A project's action buttons (towerView's buttons: the one primary, its loop controls, Add or Cancel start, Stop last),
-- in its Project mode's head and, its loop controls left to its menu (noControls), in its Overview card's. The primary
-- stays the screen's only one: it yields to an open confirm modal or Start panel (other, primary's).
local function projectButtons(state: any, s: any, other: string?, noControls: boolean?, size: string?): { any }
	local buttons = {}
	for _, b in s.buttons do
		if b.act == "unwant" and procs[s.dir] or noControls and b.control then
			continue -- a launched loop is stopped (Stop, once it's up), not cancelled; a card's controls are its menu's
		end
		table.insert(buttons, tern.ui.button(b.label, {
			key = b.act,
			icon = LOOP_ICONS[b.act],
			size = size or "sm",
			variant = if b.variant == "primary" and other then "default" else b.variant,
			busy = if b.act == "setup" then state.setups[s.dir] ~= nil and state.setups[s.dir].busy == true
				elseif b.act == "stop" then state.running[s.dir] == "stop" or state.running[s.dir] == "stop-now"
				elseif b.control then state.running[s.dir] == b.act
				else nil,
			actions = { click = if b.control then `ctl={b.act} {s.dir}` else `{b.act}={s.dir}` },
		}))
	end
	return buttons
end

-- What a project's buttons leave to show, under them: a control that failed, its errors, its open Start panel and Set
-- up's notes.
local function projectNotes(state: any, s: any, other: string?): { any }
	local body = {}
	if state.ctlFailed[s.dir] then
		table.insert(body, tern.ui.text(tern.ui.span(state.ctlFailed[s.dir], "error")))
	end
	for _, line in s.errors do
		table.insert(body, tern.ui.text(line))
	end
	local st = state.starts[s.dir]
	if st and s.buttons[1] and s.buttons[1].act == "start" then
		table.insert(body, tern.ui.node("col", { actions = { outside = "start-cancel=" .. s.dir } }, startPanel(st, s.dir, other == "start=" .. s.dir)))
	end
	if state.setups[s.dir] then
		table.insert(body, tern.ui.col(setupNotes(state.setups[s.dir], s.dir)))
	end
	return body
end

-- The Overview's Projects page: one card per project (towerView's sections' card) in their order, which a drag moves.
-- Its head: the name and path, then at its end the needs-you badge, its state's badge (where the card's status chip
-- doesn't say it), its buttons but its loop controls (projectButtons: Start, Retry, Set up, Cancel start, Add; primary
-- only while its card is selected) and its "…" menu (card.menu: the loop controls, Open, Remove; the card's right-click
-- offers the same); toned error while its main fails; folded while nothing runs, and any card folds. Its body: a summary
-- row (the slot meter as blocks, main, queue, the check median beside a sparkline of its last runs; its facts as its
-- hovercard) whose click opens the project's page, its running sessions as agent rows (a click opens the project's page
-- with that row selected, a double-click shows its tab, a right-click offers its menu), then projectNotes. ↑/↓ select a
-- card (drawn selected), ↵ opens it.
local function cardMenu(c: any): { any }
	local items = {}
	for _, m in c.menu do
		local item = if type(m) == "table" then table.clone(m) else m
		if type(item) == "table" and item.id and not item.icon then
			item.icon = LOOP_ICONS[item.id]
		end
		table.insert(items, item)
	end
	return items
end
local function projectCard(state: any, s: any, rows: { [string]: any }): any
	local c, picked = s.card, s.row.id == state.sel
	local other = primary(state)
	local head = {}
	if c.needs then
		table.insert(head, tern.ui.node("badge", { key = "needs", text = c.needs, tone = "warning" }))
	end
	if c.badge then
		table.insert(head, tern.ui.node("badge", { key = "state", text = c.badge.text, tone = c.badge.tone }))
	end
	for _, b in projectButtons(state, s, if picked then other else "card", true) do
		table.insert(head, b)
	end
	table.insert(head, tern.ui.node("menu", { key = "loop-menu " .. s.dir, size = "sm", trigger = "quiet", align = "end", title = s.name .. " actions", items = cardMenu(c) }))
	local body = { tern.ui.node("row", { key = "end", gap = "sm", align = "center" }, head) }
	if c.main then
		local summary = {}
		if c.meter then
			local m = c.meter
			table.insert(summary, tern.ui.node("meter", { key = "slots", style = "blocks", size = "sm", steps = if m.slots >= 1 and m.slots <= 20 then m.slots else nil,
				value = if m.slots > 0 then math.min(1, m.busy / m.slots) else 0, label = m.text, grow = 0 }))
		end
		table.insert(summary, tern.ui.text({ tern.ui.span("main ", "muted"), tern.ui.span(c.main.text, c.main.tone) }))
		if c.queue then
			table.insert(summary, tern.ui.text({ tern.ui.span("queue ", "muted"), tern.ui.span(tostring(c.queue), "mono") }))
		end
		if c.check then
			table.insert(summary, tern.ui.text({ tern.ui.span("check ", "muted"), tern.ui.span(c.check.text, c.check.tone) }))
			if #c.check.series > 0 then
				local series = {}
				for i, ms in c.check.series do
					series[i] = { value = ms, label = tostring(i) }
				end
				table.insert(summary, tern.ui.node("chart", { key = "check-times", kind = "spark", series = series, token = c.check.tone }))
			end
		end
		table.insert(body, tern.ui.node("row", { key = "summary", gap = "md", align = "center", title = "Open " .. s.name,
			hovercard = if #s.facts > 0 then tern.ui.kv(s.facts) else nil, actions = { click = "open=" .. s.dir } }, summary))
	end
	local agents = {}
	for _, id in c.sessions do
		if rows[id] then
			table.insert(agents, sessionRow(state, rows[id], "go-row=" .. id, true))
		end
	end
	if #agents > 0 then
		table.insert(body, tern.ui.node("col", { key = "agents", gap = "xs" }, agents))
	end
	if s.live and state.slotsOpen[s.dir] then
		table.insert(body, tern.ui.col(livePanel(state, s)))
	end
	-- what its buttons left to show (Start's panel, a failed control, Set up's notes) unfolds a folded card: else Start
	-- on a stopped project's card opened its panel out of sight
	local notes = projectNotes(state, s, other)
	for _, n in notes do
		table.insert(body, n)
	end
	return tern.ui.node("card", { key = s.row.id, head = { tern.ui.span(s.name, "strong") }, meta = { tern.ui.span(s.path, "path") }, ["end"] = `{CARDS}.{s.row.id}.end`,
		status = c.status, tone = c.tone, collapsible = true, collapsed = c.collapsed and #notes == 0, selected = picked,
		actions = { menu = cardMenu(c) } }, body)
end
local function projectsView(state: any): any
	local rows = {}
	for _, r in state.data.rows do
		rows[r.id] = r
	end
	local cards = {}
	for _, x in state.data.sections do
		table.insert(cards, projectCard(state, x, rows))
	end
	return tern.ui.node("col", { key = "projects", grow = 1 }, {
		tern.ui.node("scroll", { key = "list", grow = 1, basis = 0 }, { tern.ui.node("col", { key = "cards", gap = "sm", drag = "reorder" }, cards) }),
	})
end

-- The tabs strip: the scope's views with their counts (towerView's views). Each label is plain text: Tern 0.9.55 appends
-- a tab's span label again on every redraw instead of replacing it ("Sessions 1Sessions 1"), so the count can't be a
-- muted span until it draws them right.
local function nav(state: any): any
	local items = {}
	for _, v in viewsOf(state) do
		table.insert(items, { id = v.id, label = `{v.label} {v.count}` })
	end
	return tern.ui.node("tabs", { key = "nav", active = state.view, items = items })
end

-- The filter field (`/`, in Project mode) of the Feed and of Issues, always in its view's head row (feedView,
-- issuesView): the block's input node "filter", nil in another view; its caret is UTF-16 like the drafts'.
local function filterField(state: any): string?
	return if state.view == "feed" or state.view == "issues" then `{PAGE}.{state.view}.head.filter` else nil
end
local LEVEL = PAGE .. ".feed.head.level"
Issues.HEAD = PAGE .. ".issues.head"

-- A native edit of the filter (one line: Caret.edit). A change shows the matches from their first page, dropping a
-- selection they don't hold, as one by a key does.
local function filterEdit(state: any, from: number, to: number, text: string, caret: number?)
	local f = state.filter
	local before = f.text
	Caret.edit(f, f.carets, "text", from, to, text, false, caret)
	if f.text ~= before then
		state.pages[state.view] = 1
		dropHidden(state)
	end
end

-- Keys for the filter: `/` in the Feed or Issues (Project mode) opens it; while it is open Esc clears it and closes the
-- field, ←/→, Home and End move its caret and typing, paste and ⌫ edit it there. Nil for a key it doesn't take (↑/↓, ↵
-- and the like go on to the rows).
local function filterKey(state: any, key: Key, cx: BlockCx): boolean?
	local f = state.filter
	if not f then
		local field = filterField(state)
		if key.text == "/" and not (key.meta or key.ctrl) and state.data and state.scope ~= "all" and field then
			state.filter = { text = "", carets = {} }
			cx:render()
			cx:frame({ { "focus", field } })
			return true
		end
		return nil
	end
	local before = f.text
	if key.name == "escape" then
		state.filter = nil
		state.pages[state.view] = 1
		dropHidden(state)
	elseif Caret.key(f, f.carets, "text", key) then
		if f.text ~= before then
			state.pages[state.view] = 1
			dropHidden(state)
		end
	else
		return nil
	end
	return true
end

-- The rail's entries (towerView's rail), or before the first answer Overview and Needs you alone.
local BARE_RAIL = { { id = "overview", label = "Overview", icon = "home" }, { id = "needs", label = "Needs you", icon = "inbox" } }
local function railEntries(state: any): { any }
	return if state.data and state.data.rail then state.data.rail else BARE_RAIL
end

-- The rail, the frame's left pane: Overview and Needs you (its count), then under a Projects rule each project with its
-- busy/slots · state, its needs-you count and its tone, the entry shown selected; Add project at its bottom. A click
-- shows that entry's page and gives the rail the keys (↑↓ walk it); its role says so while it holds them (styles.css).
local function railNode(state: any): any
	local places, projects = {}, {}
	for i, e in railEntries(state) do
		table.insert(if i <= 2 then places else projects, tern.ui.node("item", { key = e.id, label = e.label, detail = e.detail, value = e.value, icon = e.icon, tone = e.tone }))
	end
	local at = here(state)
	local place = at == "overview" or at == "needs"
	return tern.ui.node("col", { key = "rail", gap = "sm", role = if state.railFocus then "roundhouse.rail-focused" else "roundhouse.rail" }, {
		tern.ui.node("list", { key = "places", selected = if place then `{PLACES}.{at}` else nil }, places),
		keyed(tern.ui.rule("Projects"), "rule"),
		tern.ui.node("list", { key = "projects", selected = if place then nil else `{PROJECT_LIST}.{at}` }, projects),
		tern.ui.node("spacer", { key = "fill", grow = 1 }),
		tern.ui.button("Add project", { key = "add-project", icon = "plus", variant = "quiet", busy = state.adding, actions = { click = "add-project" } }),
		tern.ui.button("Settings", { key = "settings", icon = "gear", variant = "quiet", actions = { click = "settings" } }),
	})
end

-- The narrow block's dropdown at its top, in the rail's place: the same entries, the projects under their group, each
-- with its busy/slots · state and needs-you count; choosing one shows its page (a `change`).
local function jumpNode(state: any): any
	local options = {}
	for i, e in railEntries(state) do
		local detail = {}
		if e.detail and e.detail ~= "" then
			table.insert(detail, e.detail)
		end
		if e.value and e.value ~= "" then
			table.insert(detail, `{e.value} need you`)
		end
		table.insert(options, { value = e.id, label = e.label, icon = e.icon, detail = if #detail > 0 then table.concat(detail, " · ") else nil, group = if i > 2 then "Projects" else nil })
	end
	table.insert(options, { value = "settings", label = "Settings", icon = "gear" })
	return tern.ui.node("select", { key = "jump", value = here(state), options = options, role = if state.railFocus then "roundhouse.rail-focused" else "roundhouse.rail" })
end

H.statusBar = statusBar
H.sessionSheet = sessionSheet
H.emptyLine = emptyLine
H.menuLabel = menuLabel
H.sessionsView = sessionsView
H.inboxFilter = inboxFilter
H.INBOX = INBOX
H.INBOX_SPLIT = INBOX_SPLIT
H.inboxNarrow = inboxNarrow
H.inboxResize = inboxResize
H.inboxDrag = inboxDrag
H.inboxView = inboxView
H.feedView = feedView
H.projectButtons = projectButtons
H.projectNotes = projectNotes
H.projectsView = projectsView
H.nav = nav
H.filterField = filterField
H.LEVEL = LEVEL
H.filterEdit = filterEdit
H.filterKey = filterKey
H.railNode = railNode
H.jumpNode = jumpNode
