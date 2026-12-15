--!strict
-- The block: tern.block.define("loops"), its init, save, events and keys, drawn from the other modules.
local H = require("./base")
local trim = H.trim
local Names = H.Names
local failureText = H.failureText
local roundhouse = H.roundhouse
local u16 = H.u16
local Caret = H.Caret
local editorId = H.editorId
local keyedId = H.keyedId
local Issues = H.Issues
local blocks = H.blocks
local lives = H.lives
local procs = H.procs
local books = H.books
local setEntry = H.setEntry
local moveProject = H.moveProject
local restored = H.restored
local section = H.section
local agentsMoved = H.agentsMoved
local retry = H.retry
-- Retry's event act (its buttons', `r`'s and the palette's: H.retryOf picks the one on show): the loops' refresh, the
-- scope's issues read (the watcher reads them again), or the picked issue's detail read.
local function runRetry(state: any, cx: BlockCx, act: string?): boolean
	if act == "retry" then
		retry()
	elseif act == "issues-retry" then
		H.pollNow()
	elseif act == "issue-retry" then
		local r = Issues.picked(state)
		if r then
			Issues.read(state, cx, r)
		end
		cx:render()
	else
		return false
	end
	return true
end
local FIELD = H.FIELD
local PROJECT_FIELD = H.PROJECT_FIELD
local openSetup = H.openSetup
local addProject = H.addProject
local choose = H.choose
local remove = H.remove
local submit = H.submit
local dialogField = H.dialogField
local dialogEdit = H.dialogEdit
local dialogKey = H.dialogKey
local pageHead = H.pageHead
local dialogOverlay = H.dialogOverlay
local previewSoon = H.previewSoon
local slotsShown = H.slotsShown
local setSlots = H.setSlots
local openStart = H.openStart
local start = H.start
local retryStart = H.retryStart
local picked = H.picked
local nudge = H.nudge
local answering = H.answering
local isQuestion = H.isQuestion
local sheetTarget = H.sheetTarget
local primary = H.primary
local answerLive = H.answerLive
local bindAsk = H.bindAsk
local send = H.send
local decide = H.decide
local control = H.control
local press = H.press
local confirmOverlay = H.confirmOverlay
local reportOverlay = H.reportOverlay
local viewsOf = H.viewsOf
local pagesOf = H.pagesOf
local inRecent = H.inRecent
local feedRows = H.feedRows
local feedLoaded = H.feedLoaded
local order = H.order
local dropHidden = H.dropHidden
local switch = H.switch
local enter = H.enter
local leave = H.leave
local PAGE = H.PAGE
local TABS = H.TABS
local JUMP = H.JUMP
local PLACES = H.PLACES
local PROJECT_LIST = H.PROJECT_LIST
local RAIL_COLS = H.RAIL_COLS
local ALL_MENU = H.ALL_MENU
local cardOf = H.cardOf
local go = H.go
local railStep = H.railStep
local reveal = H.reveal
local stopSession = H.stopSession
local evidence = H.evidence
local openIssue = H.openIssue
local agent = H.agent
local rowKey = H.rowKey
local statusBar = H.statusBar
local sessionSheet = H.sessionSheet
local sessionsView = H.sessionsView
local inboxFilter = H.inboxFilter
local INBOX = H.INBOX
local inboxView = H.inboxView
local feedView = H.feedView
local projectButtons = H.projectButtons
local projectNotes = H.projectNotes
local projectsView = H.projectsView
local nav = H.nav
local filterField = H.filterField
local LEVEL = H.LEVEL
local filterEdit = H.filterEdit
local filterKey = H.filterKey
local railNode = H.railNode
local jumpNode = H.jumpNode
local issuesView = H.issuesView
local openSettings = H.openSettings
local settingsNode = H.settingsNode
local settingsEvent = H.settingsEvent
local settingsKey = H.settingsKey

tern.block.define("loops", {
	font = "sans",
	features = { "edit" },
	init = function(cx, args, saved)
		-- the watcher's latest answer until the next
		local state = { scope = "all", view = "projects", inbox = "all", picked = {}, pages = {}, hidden = {}, drafts = {}, cursors = {}, askAt = {}, picks = {}, sending = {}, failed = {}, running = {}, ctlFailed = {}, setups = {}, starts = {}, liveSlots = {}, slotsOpen = {}, syncing = {}, issueUi = {}, issueDetail = {}, labelNames = {}, adding = false, data = H.latest.data, error = H.latest.error }
		-- after a reload or a Tern restart: the drafts, their cursors, the mode, its view and its selection (save below)
		if type(saved) == "table" then
			local cursors = if type(saved.cursors) == "table" then saved.cursors else {}
			for key, d in (if type(saved.drafts) == "table" then saved.drafts else {}) do
				if type(key) == "string" and type(d) == "string" then
					state.drafts[key] = d
					-- a cursor past its draft's end (or not a number) is dropped: the caret goes to the end
					local c = cursors[key]
					if type(c) == "number" and c >= 0 and c <= u16(d) then
						state.cursors[key] = c
					end
				end
			end
			state.scope = if type(saved.scope) == "string" then saved.scope else "all"
			state.view = if type(saved.view) == "string" then saved.view else "projects"
			state.sel = if type(saved.sel) == "string" then saved.sel else nil
			state.restoring = true
			for key, a in (if type(saved.askAt) == "table" then saved.askAt else {}) do
				if type(key) == "string" and type(a) == "string" and state.drafts[key] then
					state.askAt[key] = a
				end
			end
			restored(state)
		end
		H.settle(state)
		blocks[cx] = state
		H.pollNow() -- fresh data at once, not up to BACKSTOP_MS later
		-- window.luau's Add project… opens the block with args { "add" }. Not on a reload (saved): it was asked once.
		if not saved and type(args) == "table" and table.find(args, "add") then
			tern.timer(0, function()
				if blocks[cx] then
					addProject(state, cx)
				end
			end)
		end
		-- window.luau's Answer waiting agent… opens it, when no block is open in that session, with { "answer", json }: the
		-- same command as the action answer-live. Not on a reload (saved): it was sent once.
		if not saved and type(args) == "table" and args[1] == "answer" and type(args[2]) == "string" then
			local value = args[2]
			tern.timer(0, function()
				if blocks[cx] then
					answerLive(cx, value)
				end
			end)
		end
		-- window.luau's Roundhouse: Settings opens it with { "settings" }
		if not saved and type(args) == "table" and table.find(args, "settings") then
			tern.timer(0, function()
				if blocks[cx] then
					openSettings(state, cx)
				end
			end)
		end
		-- its Restart all, Stop all and Start all open it, when no block is open in that session, with { "all", act }:
		-- acted on once the first answer is in (publish)
		if not saved and type(args) == "table" and args[1] == "all" and type(args[2]) == "string" then
			state.pendingAll = args[2]
		end
		-- a project argument, { "project", path } (window.luau's Open project, with the focused pane's working directory;
		-- or a project's dir): it opens in that project's Project mode once an answer is in (publish; pollNow above asks for one)
		if not saved and type(args) == "table" and args[1] == "project" and type(args[2]) == "string" then
			state.pendingProject = args[2]
		end
		-- the sidebar package's item ({ "item", id }: a Needs you row's or a session's id, towerView's sidebar): selected once
		-- an answer is in (publish)
		if not saved and type(args) == "table" and args[1] == "item" and type(args[2]) == "string" then
			state.pendingItem = args[2]
		end
		-- window.luau's Find… or a lens row ({ "issue", path, id? }): that project's Issues tab, the issue selected, once an
		-- answer is in (publish)
		if not saved and type(args) == "table" and args[1] == "issue" and type(args[2]) == "string" then
			state.pendingIssue = { path = args[2], id = if type(args[3]) == "string" then args[3] else nil }
		end
		-- a control argument ({ "ctl", act, dir }: the sidebar package's Pause, Resume or Stop on a project's loop): pressed
		-- once an answer is in (publish), when its loop still offers it
		if not saved and type(args) == "table" and args[1] == "ctl" and type(args[2]) == "string" and type(args[3]) == "string" then
			state.pendingCtl = { act = args[2], dir = args[3] }
		end
		-- the dashboard preview's request ({ "shell", <JSON> }, host/shell.luau): run once an answer is in (publish)
		if not saved and type(args) == "table" and args[1] == "shell" and type(args[2]) == "string" then
			local ok, req = pcall(tern.json.decode, args[2])
			state.pendingShell = if ok and type(req) == "table" then req else nil
		end
		return state
	end,
	-- What init rebuilds the block from. A draft being sent isn't kept: it may go out before the reload ends,
	-- and one sent already is gone from drafts. Sending, failures and hidden rows start afresh.
	save = function(state)
		local drafts, cursors, askAt = {}, {}, {}
		for key, d in state.drafts do
			if d ~= "" and not state.sending[key] then
				drafts[key], cursors[key], askAt[key] = d, state.cursors[key], state.askAt[key]
			end
		end
		return { drafts = drafts, cursors = cursors, askAt = askAt, scope = state.scope, view = state.view, sel = state.sel }
	end,
	title = function(state)
		return if state.data then state.data.title else "Roundhouse"
	end,
	view = function(state, cx)
		local data = state.data
		state.cols = cx.cols -- the rail gives way to its dropdown in a narrow block
		local overview = state.scope == "all"
		local proj = if overview then nil else section(state, state.scope)
		-- the Overview's Needs you page: its head is the inbox's (its count and the filter), with no stats strip
		local inboxPage = overview and state.view == "needs" and data ~= nil and #data.sections > 0
		local headEnd = {}
		if proj then
			-- a project's page: its own buttons (its Overview card's), the head's size, as the Overview's; Sync now first while
			-- it has a source (towerView's sync; Syncing…, disabled, while roundhouse sync runs)
			if proj.sync then
				local busy = state.syncing[proj.dir] == true
				table.insert(headEnd, tern.ui.button(if busy then "Syncing…" else "Sync now", { key = "sync", icon = "repeat", size = "md", disabled = busy, busy = busy, actions = { click = "sync=" .. proj.dir } }))
			end
			for _, b in projectButtons(state, proj, primary(state), nil, "md") do
				table.insert(headEnd, b)
			end
		elseif inboxPage then
			table.insert(headEnd, inboxFilter(state))
		else
			-- Restart all as a split button whose menu holds Start all and Stop all (towerView's all) while a project is
			-- listed, each disabled while it applies to none; all default: the head stays quiet, and Stop all's modal
			-- (error-toned) is where it asks
			if data and data.all and #data.sections > 0 then
				local r = data.all.restart
				local items = {}
				for _, a in { data.all.start, data.all.stop } do
					table.insert(items, { id = if a.act == "stop" then "stop-all" else a.act, label = a.label, icon = if a.act == "stop" then "stop" else "play", disabled = if #a.dirs == 0 then a.none else nil })
				end
				table.insert(headEnd, tern.ui.node("buttons", { key = "all", variant = "split" }, {
					tern.ui.button(r.label, { key = "all-restart", icon = "repeat", disabled = if #r.dirs == 0 then r.none else nil, actions = { click = "all=restart" } }),
					tern.ui.node("menu", { key = "more", icon = "chev", align = "end", title = "Start all, Stop all", items = items }),
				}))
			end
			table.insert(headEnd, tern.ui.button("Add project", { key = "add-project", icon = "plus", size = "md", busy = state.adding, actions = { click = "add-project" } }))
		end
		-- freshness is towerView's (head.updated); the status bar says it on every page, so the head says it only while
		-- it's stale (amber). A poll whose projection also failed keeps the old data with its error card, and its old
		-- freshness isn't drawn
		local updated, tone = "", "muted"
		if data and data.head.stale then
			updated, tone = " · " .. data.head.updated, "warning"
		end
		-- the page from the top: the head (pageHead), the stats strip and the tabs directly on it, never in a card,
		-- then the active view (only it is drawn)
		local head
		if proj then
			-- a project's page: its name and its state's badge (towerView's page), the tile toned as that state; under them
			-- its path (cut in the middle, keeping the checkout's own name), its source's last sync (muted, or its error)
			-- and freshness while stale
			local badge = proj.page and proj.page.badge
			head = pageHead("head", "repeat", badge and badge.tone, proj.name, badge and tern.ui.node("badge", { key = "state", text = badge.text, tone = badge.tone }),
				{ tern.ui.span(proj.path, "path muted"), tern.ui.span(if proj.sync then " · " else "", "muted"), tern.ui.span(if proj.sync then proj.sync.text else "", if proj.sync then proj.sync.tone else "muted"), tern.ui.span(updated, tone) }, headEnd)
		elseif inboxPage then
			head = pageHead("head", "inbox", "warning", "Needs you", nil, { tern.ui.span(data.inbox.all.meta, "muted"), tern.ui.span(updated, tone) }, headEnd)
		else
			-- the Overview: what's listed and running, then how many things need you (amber, while any do)
			local sub = { tern.ui.span(if data then data.head.meta else "Reading the loops…", "muted") }
			for _, e in (if data and data.rail then data.rail else {}) do
				local n = tostring(e.value or "")
				if e.id == "needs" and n ~= "" and n ~= "0" then
					table.insert(sub, tern.ui.span(" · ", "muted"))
					table.insert(sub, tern.ui.span(`{n} need{if n == "1" then "s" else ""} you`, "warning"))
				end
			end
			table.insert(sub, tern.ui.span(updated, tone))
			head = pageHead("head", "home", "accent", "Overview", nil, sub, headEnd)
		end
		local nodes = { head }
		-- the update notice, the Overview's: the loops running older code than this install, and Restart for exactly those.
		-- A callout (styles.css's rh-callout), not a card, so it doesn't read as one more project: a tinted strip with its
		-- tile, what's ready over the loops it names, and its button centred at the end
		local update = overview and data and data.all and data.all.update
		if update then
			table.insert(nodes, tern.ui.el("div", { key = "update", class = "rh-callout", tone = "warning" }, {
				tern.ui.el("div", { key = "tile", class = "rh-tile", tone = "warning" }, { tern.ui.node("icon", { key = "icon", name = "sparkle" }) }),
				tern.ui.node("col", { key = "text", gap = "xs", grow = 1, shrink = 1, min = { w = "0ch" } }, {
					tern.ui.text(tern.ui.span(update.text, "strong")),
					tern.ui.node("text", { key = "sub", spans = { tern.ui.span(update.sub, "muted") }, truncate = "end" }),
				}),
				tern.ui.button(update.label, { key = "restart", icon = "repeat", actions = { click = "all=update" } }),
			}))
		end
		-- a project's page: what its buttons leave to show (a failed control, its errors, its Start panel, Set up's notes)
		local notes = if proj then projectNotes(state, proj, primary(state)) else {}
		if #notes > 0 then
			table.insert(nodes, tern.ui.card({ tern.ui.span(proj.name, "strong") }, notes, { key = "project" }))
		end
		-- the last all-action's failures, each naming its project, until the next one or Dismiss
		local failed = {}
		for dir, why in (if state.all then state.all.failed else {}) do
			local s = section(state, dir)
			table.insert(failed, tern.ui.text({ tern.ui.span((if s then s.name else dir) .. ": ", "strong"), tern.ui.span(why, "error") }))
		end
		if #failed > 0 then
			table.insert(failed, 1, tern.ui.node("row", { key = "end", gap = "sm" }, { tern.ui.button("Dismiss", { key = "dismiss", size = "sm", variant = "quiet", actions = { click = "all-dismiss" } }) }))
			table.insert(nodes, tern.ui.card({ tern.ui.span(`{state.all.label}: {#failed - 1} project{if #failed == 2 then "" else "s"} failed`) }, failed, { key = "all-failed", tone = "error", ["end"] = PAGE .. ".all-failed.end" }))
		end
		-- the stats strip: the Overview's across the projects, a project's own (towerView's page)
		local stats = if inboxPage then nil elseif overview then data and data.stats else proj and proj.page and proj.page.stats
		if stats then
			table.insert(nodes, tern.ui.node("stats", { key = "stats", items = stats }))
		end
		local any = data ~= nil and #data.sections > 0
		-- a project's tabs; the Overview's two pages are the rail's entries
		if any and not overview then
			table.insert(nodes, nav(state))
		end
		-- the four states: a failed poll with nothing to draw is an error card in the view's place (with data, it
		-- sits above the view drawn stale); before the first answer a skeleton; no project listed, an empty state
		if state.error then
			local key = if any then "error" else state.view
			table.insert(nodes, tern.ui.card({ tern.ui.span("Can't read the loops") }, {
				H.actionButton("retry", { key = "end" }, "retry"),
				tern.ui.code(state.error),
			}, { key = key, tone = "error", ["end"] = `{PAGE}.{key}.end` }))
		end
		if any then
			local asking = answering(state)
			table.insert(nodes, if state.view == "projects" then projectsView(state)
				elseif state.view == "needs" then inboxView(state)
				elseif state.view == "feed" then feedView(state)
				elseif state.view == "issues" then issuesView(state)
				elseif state.view == "board" then Issues.boardView(state)
				else sessionsView(state, asking))
		elseif not data and not state.error then
			table.insert(nodes, tern.ui.node("skeleton", { key = state.view, shape = "rows", rows = 6 }))
		elseif not state.error then
			table.insert(nodes, tern.ui.node("empty", {
				key = state.view,
				icon = "inbox",
				title = "No projects yet",
				text = "Add project lists this machine's kata checkouts. Start then runs a project's loop here, with no terminal pane.",
			}, {
				tern.ui.button("Add project", { key = "add", variant = "primary", icon = "plus", busy = state.adding, actions = { click = "add-project" } }),
			}))
		end
		-- the selected issue's sheet (Issues.sheet; its detail read first, Issues.load): docked at the right in the layer,
		-- or in a block too narrow for list and sheet side by side, in the page's place under a Back control (Esc too)
		Issues.load(state, cx)
		local issueBody, issueFoot = Issues.sheet(state)
		local wide = (state.cols or RAIL_COLS) >= RAIL_COLS
		if issueBody and not wide then
			local picked = Issues.picked(state)
			nodes = { tern.ui.node("col", { key = "issue", gap = "sm" }, {
				tern.ui.node("row", { key = "back", gap = "sm", align = "center" }, {
					tern.ui.button("Back", { key = "back", variant = "quiet", keys = { "esc" }, actions = { click = "sheet-close" } }),
					tern.ui.text({ tern.ui.span("Issue  ", "muted"), tern.ui.span(picked.issue, "code") }),
				}),
				tern.ui.node("col", { key = "pane" }, { tern.ui.node("scroll", { key = "list" }, issueBody) }),
				issueFoot,
			}) }
		end
		-- the frame: the rail beside the page, resizable; a block too narrow for both shows the page alone (a split of one
		-- pane, so the page's ids stay the same) under the dropdown
		local page = tern.ui.node("col", { key = "page", grow = 1, gap = "md" }, nodes)
		local frame = if wide
			then tern.ui.node("split", { key = "frame", grow = 1, sizes = { 0.2, 0.8 }, min = { "22ch", "60ch" } }, { railNode(state), page })
			else tern.ui.node("split", { key = "frame", grow = 1 }, { page })
		local mainNodes = if wide then { frame } else { jumpNode(state), frame }
		local main = tern.ui.col(mainNodes)
		-- the layer: the selected session's sheet, under an open Add project or Set up overlay, under an open confirmation;
		-- while the settings show, only their prefs node (Tern's modal Settings window; it narrows its nav to an icon strip
		-- in a narrow block). Nothing in the settings asks a confirm (Restart all doesn't).
		local overlays = {}
		if state.settings then
			table.insert(overlays, settingsNode(state))
		else
			local sheet = sessionSheet(state, answering(state))
			if sheet then
				table.insert(overlays, sheet)
			elseif issueBody and wide then
				local picked = Issues.picked(state)
				table.insert(issueBody, 1, tern.ui.button("", { key = "close", icon = "x", size = "sm", variant = "quiet", title = "Close", keys = { "esc" }, actions = { click = "sheet-close" } }))
				table.insert(issueBody, issueFoot)
				table.insert(overlays, tern.ui.node("overlay", { key = "sheet", side = "right", size = "md", head = { tern.ui.span("Issue  ", "muted"), tern.ui.span(picked.issue, "code") }, ["end"] = "layer.sheet.close", foot = "layer.sheet.foot" }, issueBody))
			end
			if state.dialog then
				table.insert(overlays, dialogOverlay(state.dialog))
			end
			local confirm = confirmOverlay(state)
			if confirm then
				table.insert(overlays, confirm)
			end
			local report = reportOverlay(state)
			if report then
				table.insert(overlays, report)
			end
		end
		local layer = if #overlays > 0 then tern.ui.col(overlays) else nil
		-- the issue sheet's comment and Add label fields (it holds one at most), whose ids the events name
		state.cfield = keyedId(main, "main", "issue-comment") or (layer and keyedId(layer, "layer", "issue-comment"))
		state.lfield = keyedId(main, "main", "issue-label") or (layer and keyedId(layer, "layer", "issue-label"))
		-- the Board keeps the selected card's column in view (it scrolls sideways): revealed once per card and column, so
		-- a card a poll moves to another column is brought into view there too. The Issues list does the same for the
		-- selected row: once per place in the rows drawn ("nearest": no scroll when it is in view already), so ↑/↓, a
		-- relation's click in the sheet and a poll that moves it bring it into view, and a poll that leaves it doesn't
		local listed = (wide or not issueBody) and any
		local cols = if state.view == "board" and listed then Issues.columns(state) else {}
		local ci = Issues.at(state, cols)
		local at = if state.view == "issues" and listed and Issues.of(state) then Issues.spot(state, Issues.rows(state)) else nil
		local shown = if ci then `{state.sel} {cols[ci].id}` else at
		if shown and shown ~= state.revealed then
			local r = Issues.row(state, state.sel)
			cx:frame({ { "reveal", if ci then `{PAGE}.board.cols.{cols[ci].id}.list.{state.sel}` else `{PAGE}.issues.list.tree.{Issues.path(state, r)}`, "nearest" } })
		end
		state.revealed = shown
		-- A reply or answer field showing for a new selection takes the focus, so its caret draws live (a session's
		-- answer field is in its sheet, in the layer).
		-- Ops queued here apply after this view's frame, which adds the field.
		state.field = editorId(main, "main") or (layer and editorId(layer, "layer"))
		-- the field is one line (a structured question's Something else…): ↵ sends there, as ⌘↵ does
		state.oneLine = state.field ~= nil and string.sub(state.field, -10) == ".ask.other"
		-- a Needs you page narrowed to one pane (or widened back) draws the field anew: it takes the focus again
		local want = state.field and `{state.sel} {state.field}{if state.view == "needs" and H.inboxNarrow(state) then " narrow" else ""}`
		local held = state.dialog or state.settings
		if want and want ~= state.focused and not held then
			cx:frame({ { "focus", state.field } })
		end
		-- while an overlay holds the focus, forget it so the field takes it back when the overlay closes
		state.focused = if held then nil else want
		-- a resize across RAIL_COLS moves the issue sheet between the layer and the page, so the comment (or Add label)
		-- field being typed in gets a new id: it takes the focus back there, its draft kept in state.drafts
		local typed = if state.typing then (if state.typing.kind == "comment" then state.cfield else state.lfield) else nil
		if typed and state.typedField and typed ~= state.typedField and not held then
			cx:frame({ { "focus", typed } })
		end
		state.typedField = typed
		-- Add label's field takes the focus once drawn
		local wanted = if state.wantFocus == "label" then state.lfield else nil
		if wanted then
			cx:frame({ { "focus", wanted } })
		end
		state.wantFocus = nil
		local bar = statusBar(state)
		H.shareActions(state, cx)
		return { main = main, dock = if bar then tern.ui.col({ bar }) else nil, layer = layer }
	end,
	event = function(state: any, ev: UiEvent, cx: BlockCx)
		if ev.ev == "action" and ev.act == "palette" then
			-- a palette command (window.luau's, or a chord bound to it in Keyboard settings): the event its button sends,
			-- while it still acts on the block; a stale one (the selection moved, a modal opened since) runs nothing
			local act = H.paletteAction(state, ev.value)
			if not act then
				cx:toast("info", "That action isn't available here now")
				return
			end
			ev = { ev = "action", act = act } :: any
		end
		if state.settings then
			settingsEvent(state, ev, cx)
		elseif ev.ev == "action" and ev.act == "settings" then
			openSettings(state, cx) -- the rail's Settings, or window.luau's Roundhouse: Settings in a block open already
		elseif ev.ev == "change" and ev.id == JUMP and ev.value == "settings" then
			openSettings(state, cx)
		elseif ev.ev == "change" and ev.id == H.INBOX_SPLIT then
			-- the Needs you divider let go: kept for every block (inboxDrag)
			H.inboxDrag(state, ev.value)
			cx:render()
		elseif ev.ev == "edit" and ev.id == state.field and state.sel and not state.sending[state.sel] then
			-- Native editing: Tern's selection typed or deleted over, or the caret placed by a click. An edit
			-- computed against another text than the draft (len) is stale: dropped.
			if type(ev.from) == "number" and type(ev.to) == "number" and type(ev.cursor) == "number" and ev.len == u16(state.drafts[state.sel] or "") then
				Caret.edit(state.drafts, state.cursors, state.sel, ev.from, ev.to, if type(ev.text) == "string" then ev.text else "", not state.oneLine, ev.cursor)
				bindAsk(state, state.sel)
			end
		elseif ev.ev == "edit" and ev.id ~= nil and (ev.id == state.cfield or ev.id == state.lfield) then
			-- the issue sheet's comment draft or Add label field, edited the same way
			Issues.edit(state, ev)
			cx:render()
		elseif ev.ev == "edit" and (ev.id == FIELD or ev.id == PROJECT_FIELD or ev.id == Names.FIELD) and state.dialog and not (ev.id == PROJECT_FIELD and (state.dialog.kind ~= "setup" or state.dialog.bound)) and not (ev.id == Names.FIELD and state.dialog.kind == "setup") then
			-- the overlay's fields, edited the same way (Set up's Project: unless .kata.toml binds it; the name: Add's)
			local d = state.dialog
			if d.kind == "setup" then
				d.focus = if ev.id == PROJECT_FIELD then "project" else "text"
			elseif d.kind == "add" then
				d.focus = if ev.id == Names.FIELD then "label" else nil
			end
			if type(ev.from) == "number" and type(ev.to) == "number" and type(ev.cursor) == "number" and ev.len == u16(d[dialogField(d)]) then
				dialogEdit(d, ev.from, ev.to, if type(ev.text) == "string" then ev.text else "", ev.cursor)
				cx:render()
			end
		elseif ev.ev == "edit" and ev.id == filterField(state) then
			-- the filter, edited the same way (the Feed's and Issues' field is always there: an edit in it opens the filter)
			state.filter = state.filter or { text = "", carets = {} }
			local f = state.filter
			if type(ev.from) == "number" and type(ev.to) == "number" and type(ev.cursor) == "number" and ev.len == u16(f.text) then
				filterEdit(state, ev.from, ev.to, if type(ev.text) == "string" then ev.text else "", ev.cursor)
			end
			cx:render()
		elseif ev.ev == "focus" and type(ev.id) == "string" then
			-- a click in the issue sheet's comment field (or Add label's) is where the keys go; in any other, they go elsewhere
			if ev.id == state.cfield or ev.id == state.lfield then
				if state.sel and Issues.picked(state) then
					state.typing, state.railFocus = { kind = if ev.id == state.cfield then "comment" else "label", sel = state.sel }, false
					state.typedField = ev.id
				end
			else
				state.typing = nil
			end
			-- a click in the Feed's or Issues' field opens the filter, so what's typed goes there and the page holds the keys
			if ev.id == filterField(state) and not state.filter then
				state.filter, state.railFocus = { text = "", carets = {} }, false
				cx:render()
			end
			-- a click in one of Set up's fields makes it the one the keys edit (a bound Project takes none)
			local d = state.dialog
			if d and d.kind == "setup" and (ev.id == FIELD or (ev.id == PROJECT_FIELD and not d.bound)) then
				d.focus = if ev.id == PROJECT_FIELD then "project" else "text"
			end
			if d and d.kind == "add" and (ev.id == FIELD or ev.id == Names.FIELD) then
				d.focus = if ev.id == Names.FIELD then "label" else nil
			end
			cx:frame({ { "focus", ev.id } })
		elseif (ev.ev == "select" or ev.ev == "activate") and ev.id == INBOX and type(ev.item) == "string" then
			-- an inbox item: a click selects it, a double-click also shows its tab
			local id = string.sub(ev.item, #INBOX + 2)
			if state.data and state.data.ids[id] then
				state.sel, state.railFocus = id, false
				if ev.ev == "activate" then
					reveal(state, cx)
				end
				cx:render()
			end
		elseif ev.ev == "select" and type(ev.id) == "string" and string.match(ev.id, "%.inbox%-filter$") and type(ev.item) == "string" then
			-- the inbox's filter: only that kind's items, a selection it doesn't show dropped
			state.inbox, state.railFocus = ev.item, false
			dropHidden(state)
			cx:render()
		elseif ev.ev == "change" and type(ev.id) == "string" and string.match(ev.id, "%.ask$") and ev.item == "ask" and state.sel then
			-- a structured question's option picked: its answer is the reply, the Something else… draft cleared
			local n = tonumber(ev.value)
			if n then
				state.picks[state.sel], state.drafts[state.sel], state.cursors[state.sel] = n, nil, nil
				cx:render()
			end
		elseif ev.ev == "action" and ev.act == "submit" and type(ev.id) == "string" and string.match(ev.id, "%.ask$") and state.sel then
			-- the questions' own Reply (its submit), with every answer as the user left it: a choice's value or typed text
			local v = if type(ev.value) == "table" then ev.value.ask else nil
			if type(v) == "string" and trim(v) ~= "" then
				local n = tonumber(v)
				local t = state.data and state.data.targets[state.sel]
				if n and t and t.ask and t.ask.options[n] then
					state.picks[state.sel], state.drafts[state.sel], state.cursors[state.sel] = n, nil, nil
				else
					state.drafts[state.sel] = v
				end
			end
			send(state, cx, state.sel)
		elseif ev.ev == "select" and ev.id == TABS and type(ev.item) == "string" then
			switch(state, ev.item)
			state.railFocus = false -- a click on the page's tabs: the page holds the keys
			cx:render()
		elseif ev.ev == "select" and ev.id == LEVEL and (ev.item == "all" or ev.item == "warn" or ev.item == "landed") then
			-- the Feed's level filter: its entries from the first page again
			state.level, state.pages.feed, state.railFocus = ev.item, 1, false
			cx:render()
		elseif ev.ev == "select" and (ev.id == Issues.HEAD .. ".sort" or ev.id == Issues.HEAD .. ".closed") and type(ev.item) == "string" and state.view == "issues" then
			-- the Issues' sort, or Hide / Last N days for closed ones: a selection the rows no longer show dropped
			Issues.ui(state)[if ev.id == Issues.HEAD .. ".sort" then "sort" else "closed"] = ev.item
			state.railFocus = false
			dropHidden(state)
			cx:render()
		elseif ev.ev == "change" and ev.id == Issues.HEAD .. ".status" and type(ev.value) == "string" and state.view == "issues" then
			-- the Issues' status: All, or one status's issues with their ancestors
			Issues.ui(state).status = ev.value
			dropHidden(state)
			cx:render()
		elseif ev.ev == "action" and (ev.act == "issues-retry" or ev.act == "issue-retry") then
			runRetry(state, cx, ev.act)
		elseif ev.ev == "action" and ev.act == "comment-post" then
			local r = Issues.picked(state)
			if r then
				Issues.post(state, cx, r)
			end
			cx:render()
		elseif ev.ev == "action" and (ev.act == "label-open" or ev.act == "label-close") then
			Issues.openLabel(state, cx, ev.act == "label-open")
		elseif ev.ev == "action" and (ev.act == "label-rm" or ev.act == "label-add") and type(ev.value) == "string" then
			local r = Issues.picked(state)
			if r then
				Issues.label(state, cx, r, string.sub(ev.act, 7), ev.value)
			end
			cx:render()
		elseif ev.ev == "action" and ev.act == "label-add-typed" then
			local r = Issues.picked(state)
			if r then
				Issues.commit(state, cx, r)
			end
			cx:render()
		elseif ev.ev == "select" and type(ev.id) == "string" and string.match(ev.id, "%.att$") and type(ev.item) == "string" and (state.view == "issues" or state.view == "board") then
			-- a file row in the issue sheet's attachments: downloaded to a temporary folder and opened
			local r = Issues.picked(state)
			if r then
				Issues.download(state, cx, r, ev.item)
			end
			cx:render()
		elseif (ev.ev == "select" or ev.ev == "activate") and type(ev.id) == "string" and string.match(ev.id, "%.rel$") and type(ev.item) == "string" and (state.view == "issues" or state.view == "board") then
			-- a parent, child or blocker row in the issue sheet: that issue selected in the list, its detail shown; on the
			-- Board, its card, or in Issues when it has none
			if state.view == "board" and table.find(order(state), ev.item) then
				state.sel = ev.item
			else
				switch(state, "issues")
				Issues.go(state, ev.item)
			end
			state.railFocus = false
			cx:render()
		elseif (ev.ev == "select" or ev.ev == "activate") and (ev.id == PLACES or ev.id == PROJECT_LIST) and type(ev.item) == "string" then
			-- a rail entry: its page, and the rail takes the keys (↑↓ walk it)
			go(state, string.sub(ev.item, #ev.id + 2))
			state.railFocus = true
			cx:render()
		elseif ev.ev == "change" and ev.id == JUMP and type(ev.value) == "string" then
			-- the narrow block's dropdown: the entry chosen's page
			go(state, ev.value)
			cx:render()
		elseif ev.ev == "action" and ev.act == "needs" then
			-- the bar's needs-you count: the Needs you page
			go(state, "needs")
		elseif ev.ev == "action" and type(ev.act) == "string" and ev.id == ALL_MENU then
			-- the head's split menu: Start all or Stop all, as their own buttons did
			H.allAction(state, cx, ev.act)
		elseif ev.ev == "action" and type(ev.act) == "string" and type(ev.id) == "string" and cardOf(state, ev.id) then
			-- a project card's "…" menu or its right-click: a loop control (Stop asks in its modal), Open or Remove
			local s = cardOf(state, ev.id)
			if ev.act == "open" then
				enter(state, s.dir)
				state.railFocus = false
			elseif ev.act == "slots" then
				if not slotsShown(s.dir) then
					lives[s.dir] = nil -- followed by no panel until now: its preview runs afresh
				end
				state.slotsOpen[s.dir] = true
				H.refreshLives(H.latest.data)
			elseif ev.act == "remove" then
				remove(cx, s.dir)
			else
				press(state, cx, s.dir, ev.act)
			end
			cx:render()
		elseif ev.ev == "action" and ev.act == "go-row" and type(ev.value) == "string" then
			-- a session row in a project's Overview card: that project's page, the row selected there
			for _, r in (if state.data then state.data.rows else {}) do
				if r.id == ev.value and enter(state, r.dir) then
					state.sel, state.railFocus = r.id, false
				end
			end
			cx:render()
		elseif ev.ev == "action" and (ev.act == "row" or ev.act == "open-row") and type(ev.value) == "string" then
			-- an agent row of a project's Sessions, a Board card or an Issues row: a click selects it, a double-click also
			-- shows its session's tab, and folds or unfolds an Issues parent
			if state.data and state.data.ids[ev.value] then
				state.sel, state.railFocus = ev.value, false
				if ev.act == "open-row" then
					reveal(state, cx)
					if state.view == "issues" then
						Issues.fold(state)
					end
				end
				if state.view == "issues" and Issues.of(state) then
					state.revealed = Issues.spot(state, Issues.rows(state)) -- a row clicked is in view: no scroll
				end
				cx:render()
			end
		elseif ev.ev == "action" and ev.act == "fold" and type(ev.value) == "string" and state.view == "issues" then
			-- an Issues parent's chevron: its children hidden or shown, the selection left where it was
			local u = Issues.ui(state)
			u.shut[ev.value] = if u.shut[ev.value] then nil else true
			state.railFocus = false
			cx:render()
		elseif ev.ev == "action" and ev.act == "rowmenu" and type(ev.value) == "string" then
			-- an agent row's right-click choice: as a table row's (below), the row selected, then its key run on it
			local name, id = string.match(ev.value, "^(%S+) (.+)$")
			local k = name and state.data and state.data.menuKeys and state.data.menuKeys[name]
			if k and id and state.data.ids[id] then
				state.sel, state.railFocus = id, false
				rowKey(state, cx, k)
				cx:render()
			end
		elseif (ev.ev == "select" or ev.ev == "activate") and type(ev.item) == "string" then
			state.sel, state.railFocus = ev.item, false
			if ev.ev == "activate" then
				-- a double-click: a session's tab, or a project's page
				if not reveal(state, cx) and state.view == "projects" and picked(state) then
					enter(state, picked(state).dir)
				end
			end
			cx:render()
		elseif ev.ev == "action" and ev.act == "reorder" and type(ev.id) == "string" and type(ev.item) == "string" and type(ev.value) == "number" then
			-- a project's grip dragged to another place: the child's id is its container's, a dot, and its key (the row's id)
			for _, x in (if state.data then state.data.sections else {}) do
				if ev.item == ev.id .. "." .. x.row.id then
					moveProject(state, x.dir, ev.value)
				end
			end
			cx:render()
		elseif ev.ev == "action" and ev.act == "open" and type(ev.value) == "string" then
			enter(state, ev.value) -- a project card's Open
			cx:render()
		elseif ev.ev == "action" and ev.act == "back" then
			leave(state) -- window.luau's Open overview
			cx:render()
		elseif ev.ev == "action" and ev.act == "project" and type(ev.value) == "string" then
			H.openProject(state, cx, ev.value) -- window.luau's Go to project, in a block open already
		elseif ev.ev == "action" and ev.act == "item" and type(ev.value) == "string" then
			H.openItem(state, cx, ev.value) -- the sidebar package's item, in a block open already
		elseif ev.ev == "action" and ev.act == "issue" and type(ev.value) == "string" then
			-- window.luau's Find… or a lens row, in a block open already: { path, id? } as JSON
			local ok, want = pcall(tern.json.decode, ev.value)
			if ok and type(want) == "table" and type(want.path) == "string" then
				H.showIssue(state, cx, want.path, if type(want.id) == "string" then want.id else nil)
			end
		elseif ev.ev == "action" and ev.act == "add" then
			addProject(state, cx) -- window.luau's Add project…, in a block open already
		elseif ev.ev == "action" and ev.act == "send" and type(ev.value) == "string" then
			send(state, cx, ev.value)
		elseif ev.ev == "action" and (ev.act == "approve" or ev.act == "reject") and type(ev.value) == "string" then
			decide(state, cx, ev.value, ev.act == "reject")
		elseif ev.ev == "action" and ev.act == "open-patch" and type(ev.value) == "string" then
			H.openPatch(state, cx, ev.value)
		elseif ev.ev == "action" and ev.act == "ctl" and type(ev.value) == "string" then
			local act, dir = string.match(ev.value, "^(%S+) (.+)$")
			if act and dir then
				H.ctlAction(state, cx, act, dir)
			end
		elseif ev.ev == "action" and ev.act == "shell" and type(ev.value) == "string" then
			-- the dashboard preview's request, its window half's checks passed (host/shell.luau)
			local ok, req = pcall(tern.json.decode, ev.value)
			if ok and type(req) == "table" then
				H.shellAction(state, cx, req)
			end
		elseif ev.ev == "action" and ev.act == "confirm" and type(ev.value) == "string" then
			local act, dir = string.match(ev.value, "^(%S+) (.+)$")
			if act and dir and state.confirm and state.confirm.dir == dir then
				control(state, cx, dir, act)
			end
			cx:render()
		elseif ev.ev == "action" and type(ev.act) == "string" and (ev.act == "all" or string.sub(ev.act, 1, 4) == "all=") then
			-- the head's buttons, Stop all's modal and the update notice (a click splits "all=<act>"), and a palette
			-- command, whose event (cx.session:event) arrives unsplit
			local act = if ev.act == "all" then ev.value else string.sub(ev.act, 5)
			if type(act) == "string" then
				H.allAction(state, cx, act)
			end
		elseif ev.ev == "action" and ev.act == "all-dismiss" then
			state.all = nil
			cx:render()
		elseif ev.ev == "action" and ev.act == "cancel" then
			state.confirm = nil
			cx:render()
		elseif ev.ev == "action" and ev.act == "sheet-close" then
			state.sel = nil -- the session sheet's close button, as Esc
			cx:render()
		elseif ev.ev == "action" and ev.act == "stop-session" then
			-- the sheet's Stop session asks first, in a confirm modal
			local t = sheetTarget(state)
			if t and t.pane then
				state.confirm = { session = state.sel }
			end
			cx:render()
		elseif ev.ev == "action" and ev.act == "report-open" then
			-- the sheet's Copy diagnostic report…: the review comes first, and copies nothing
			H.openReport(state, cx, ev.value)
			cx:render()
		elseif ev.ev == "action" and ev.act == "report-copy" then
			-- the review's Copy: the one place the report goes to the clipboard, on this click
			H.copyReport(state, cx)
			cx:render()
		elseif ev.ev == "action" and ev.act == "report-cancel" then
			state.report = nil
			cx:render()
		elseif ev.ev == "action" and ev.act == "stop-session-ok" then
			stopSession(state, cx)
			cx:render()
		elseif ev.ev == "action" and ev.act == "pick" and type(ev.value) == "string" then
			choose(state, cx, tonumber(ev.value) or 0)
			cx:render()
		elseif ev.ev == "action" and ev.act == "ask-ok" then
			submit(state, cx)
			cx:render()
		elseif ev.ev == "action" and ev.act == "ask-cancel" then
			state.dialog = nil
			cx:render()
		elseif ev.ev == "action" and ev.act == "retry" then
			retry()
		elseif ev.ev == "action" and ev.act == "agents" then -- window.luau's agents changed
			if agentsMoved() then
				H.pollNow()
			end
		elseif ev.ev == "action" and ev.act == "add-project" then
			addProject(state, cx)
		elseif ev.ev == "action" and ev.act == "remove" and type(ev.value) == "string" then
			remove(cx, ev.value)
		elseif ev.ev == "action" and ev.act == "setup" and type(ev.value) == "string" then
			for _, s in (if state.data then state.data.sections else {}) do
				if s.dir == ev.value and s.setup then
					openSetup(state, cx, s)
				end
			end
		elseif ev.ev == "action" and ev.act == "answer-live" and type(ev.value) == "string" then
			answerLive(cx, ev.value)
		elseif ev.ev == "action" and ev.act == "reveal" then
			reveal(state, cx)
		elseif ev.ev == "action" and ev.act == "evidence" then
			evidence(state, cx)
		elseif ev.ev == "action" and ev.act == "issue" then
			openIssue(state, cx)
		elseif ev.ev == "action" and (ev.act == "unblock" or ev.act == "unblock-all" or ev.act == "plan") then
			agent(state, cx, ev.act)
		elseif ev.ev == "action" and ev.act == "sync" and type(ev.value) == "string" then
			-- Sync now: `roundhouse sync` in that project (120 s: the source command may be a slow tracker query), one at a
			-- time per project in this block; once it ends a poll brings the state it recorded, and a failure toasts
			local dir = ev.value
			if not state.syncing[dir] then
				local function settle()
					state.syncing[dir] = nil
					H.pollNow()
					if blocks[cx] then
						cx:render()
					end
				end
				state.syncing[dir] = true
				local ok, err = pcall(roundhouse, { "sync" }, dir, 120000, function(r: any)
					if r.status ~= 0 and blocks[cx] then
						cx:toast("error", "Sync failed", failureText(r, "roundhouse sync", 120000))
					end
					settle()
				end)
				if not ok then
					cx:toast("error", "Sync failed", tostring(err))
					settle()
				else
					cx:render()
				end
			end
		elseif ev.ev == "action" and type(ev.item) == "string" and state.data and state.data.menuKeys and state.data.menuKeys[ev.act] then
			-- a row's right-click choice (towerView's menu): the row becomes the selection, then its key runs on it
			if state.data.ids[ev.item] then
				state.sel = ev.item
				rowKey(state, cx, state.data.menuKeys[ev.act])
				cx:render()
			end
		elseif ev.ev == "action" and ev.act == "setup-done" and type(ev.value) == "string" then
			state.setups[ev.value] = nil
			cx:render()
		elseif ev.ev == "action" and ev.act == "start" and type(ev.value) == "string" then
			openStart(state, cx, ev.value)
		elseif ev.ev == "action" and ev.act == "retry-start" and type(ev.value) == "string" then
			retryStart(state, cx, ev.value)
		elseif ev.ev == "action" and (ev.act == "inc" or ev.act == "dec") and type(ev.id) == "string" and string.match(ev.id, "%.live%-slots .+$") then
			-- a running loop's Slots stepper (livePanel)
			local dir = string.match(ev.id, "%.live%-slots (.+)$") :: string
			local s = section(state, dir)
			if s and s.live then
				local at = state.liveSlots[dir] or s.live.slots
				local n = math.max(1, at + (if ev.act == "inc" then 1 else -1))
				if n ~= at then
					state.liveSlots[dir] = if n == s.live.slots then nil else n
					cx:render()
				end
			end
		elseif ev.ev == "action" and (ev.act == "inc" or ev.act == "dec") and type(ev.id) == "string" then
			local dir = string.match(ev.id, "%.slots (.+)$")
			local st = dir and state.starts[dir]
			local n = st and math.max(1, st.slots + (if ev.act == "inc" then 1 else -1))
			if st and n ~= st.slots then
				st.slots, state.startDir = n, dir
				previewSoon(state, cx, dir :: string)
				cx:render()
			end
		elseif ev.ev == "action" and ev.act == "start-loop" and type(ev.value) == "string" then
			start(state, cx, ev.value)
		elseif ev.ev == "action" and ev.act == "start-cancel" and type(ev.value) == "string" then
			state.starts[ev.value] = nil
			cx:render()
		elseif ev.ev == "action" and ev.act == "live-apply" and type(ev.value) == "string" then
			setSlots(state, cx, ev.value)
			cx:render()
		elseif ev.ev == "action" and ev.act == "live-revert" and type(ev.value) == "string" then
			state.liveSlots[ev.value] = nil
			cx:render()
		elseif ev.ev == "action" and ev.act == "live-close" and type(ev.value) == "string" then
			state.liveSlots[ev.value], state.slotsOpen[ev.value] = nil, nil
			cx:render()
		elseif ev.ev == "action" and ev.act == "unwant" and type(ev.value) == "string" then
			-- Cancel start: once this VM launched its process the card no longer offers it (a click on a card drawn before
			-- that does nothing): Stop stops it
			H.unwant(ev.value)
			cx:render()
		elseif ev.ev == "change" and type(ev.id) == "string" and string.match(ev.id, "%.pager$") and type(ev.value) == "number" then
			state.pages[state.view] = ev.value
			dropHidden(state)
			cx:render()
		elseif ev.ev == "action" and ev.act == "more" and state.data and state.view == "feed" then
			-- the Feed's Show more: one more page of what its filters keep
			state.pages.feed = feedLoaded(state, #feedRows(state)) + 1
			cx:render()
		end
	end,
	key = function(state: any, key: Key, cx: BlockCx): boolean?
		if state.settings then
			return settingsKey(state, key, cx)
		end
		-- An open Add project or Set up overlay takes every key; what it doesn't use does nothing.
		if state.dialog then
			return dialogKey(state, key, cx)
		end
		-- While the diagnostic report's review shows, ↵ copies it and Esc closes it; other keys leave it open.
		if state.report then
			if key.name == "enter" then
				H.copyReport(state, cx)
			elseif key.name == "escape" then
				state.report = nil
			end
			return true
		end
		-- While Stop's (or Stop session's) modal asks, ↵ runs its ↵ choice and Esc cancels; other keys leave it asking.
		if state.confirm then
			if key.name == "enter" then
				if state.confirm.all then
					H.allAction(state, cx, state.confirm.act)
				elseif state.confirm.session then
					stopSession(state, cx)
				else
					control(state, cx, state.confirm.dir, state.confirm.act)
				end
				return true
			elseif key.name == "escape" then
				state.confirm = nil
				return true
			end
			return true -- every other key does nothing while it asks
		end
		-- Esc closes an Overview card's open Slots panel, putting its field back to the count the loop runs
		if key.name == "escape" and state.scope == "all" and next(state.slotsOpen) then
			for dir in state.slotsOpen do
				state.liveSlots[dir] = nil
			end
			state.slotsOpen = {}
			return true
		end
		-- Tab and ⇧Tab switch views anywhere, an open field included; [ and ] where they aren't typed (below)
		local function step(by: number): boolean
			if not (state.data and #state.data.sections > 0) then
				return false
			end
			local views = viewsOf(state)
			local at = 1
			for i, v in views do
				if v.id == state.view then
					at = i
				end
			end
			switch(state, views[(at - 1 + by) % #views + 1].id)
			return true
		end
		if key.name == "tab" then
			return step(if key.shift then -1 else 1)
		end
		-- While the rail holds the keys (Esc from the page, or a click on it): ↑/↓ show the entry before or after, ↵, → and
		-- Esc give the keys back to the page, and p, s and ⇧S act on the loop of the page shown (rowKey), as there
		if state.railFocus then
			if key.name == "up" or key.name == "down" then
				return railStep(state, if key.name == "down" then 1 else -1)
			elseif key.name == "enter" or key.name == "right" or key.name == "escape" then
				state.railFocus = false
				return true
			elseif key.text == "r" and H.retryOf(state) then
				return runRetry(state, cx, H.retryOf(state))
			end
			return rowKey(state, cx, key.text or "")
		end
		-- the issue sheet's comment or Add label field, once clicked into (or opened), takes its keys before the page's
		local typed = Issues.key(state, key, cx)
		if typed ~= nil then
			return typed
		end
		-- `/` and the open filter's keys come before the draft's and the row keys
		local filtered = filterKey(state, key, cx)
		if filtered ~= nil then
			return filtered
		end
		if key.alt and (key.name == "up" or key.name == "down") and nudge(state, if key.name == "down" then 1 else -1) then
			return true
		end
		-- ⌥←/⌥→ move Needs you's divider, a draft being typed included (its caret stays)
		if key.alt and (key.name == "left" or key.name == "right") and H.inboxResize(state, cx, if key.name == "right" then 1 else -1) then
			return true
		end
		-- While an issue waiting on you, or a session whose answer field shows, is selected, typing edits
		-- its draft; keys the draft doesn't take (↑/↓) fall through to the row actions.
		local sel = state.sel
		if sel and (isQuestion(sel) or answering(state)) then
			if key.name == "escape" then
				state.sel = nil
				return true
			end
			if key.name == "enter" and (key.meta or key.ctrl or state.oneLine) then
				-- ⌘↵ (↵ in a one-line field): Reply, or Approve on a proposal no question comes with
				local t = state.data and state.data.targets[sel]
				if t and t.proposal and not t.question then
					decide(state, cx, sel, false)
				else
					send(state, cx, sel)
				end
				return true
			end
			-- typed text, a paste, Enter, Backspace and the caret keys act at the kept caret (the end until one is placed)
			if not state.sending[sel] and Caret.key(state.drafts, state.cursors, sel, key, not state.oneLine) then
				bindAsk(state, sel)
				return true
			end
			if key.name ~= "up" and key.name ~= "down" then
				return false
			end
		end
		-- Esc closes the session or issue sheet (the selection goes), and a narrow Needs you's item (the list again); where
		-- nothing above took it, it gives the rail the keys (it no longer goes back: the rail is the way to any page)
		if key.name == "escape" then
			if sheetTarget(state) or Issues.picked(state) or (state.view == "needs" and state.sel and H.inboxNarrow(state)) then
				state.sel = nil
			else
				state.railFocus = true
			end
			return true
		end
		if key.text == "[" or key.text == "]" then
			return step(if key.text == "[" then -1 else 1)
		end
		-- ←/→ page Recent while a row in it is selected, show fewer or more of the Feed, and close or open the selected
		-- Issues parent
		if (key.name == "left" or key.name == "right") and state.data then
			if state.view == "feed" then
				local n = #feedRows(state)
				state.pages.feed = math.clamp(feedLoaded(state, n) + (if key.name == "right" then 1 else -1), 1, math.max(1, math.ceil(n / state.data.feed.size)))
				return true
			elseif state.view == "issues" then
				return Issues.fold(state, key.name == "right")
			elseif state.view == "board" then
				return Issues.step(state, key.name)
			elseif not inRecent(state, state.sel) then
				return false
			end
			local pages, p = pagesOf(state)
			state.pages.sessions = math.clamp(p + (if key.name == "right" then 1 else -1), 1, #pages)
			dropHidden(state)
			return true
		end
		if (key.name == "up" or key.name == "down") and state.view == "board" and state.data then
			return Issues.step(state, key.name)
		end
		if key.name == "up" or key.name == "down" then
			local ids = order(state)
			if #ids == 0 then
				return false
			end
			local at = table.find(ids, state.sel or "")
			at = if at == nil then (if key.name == "down" then 1 else #ids) else math.clamp(at + (if key.name == "down" then 1 else -1), 1, #ids)
			state.sel = ids[at]
			return true
		elseif key.text == "r" and H.retryOf(state) then
			return runRetry(state, cx, H.retryOf(state)) -- the Retry on show
		end
		return rowKey(state, cx, if key.name == "enter" then "enter" else key.text or "")
	end,
})
