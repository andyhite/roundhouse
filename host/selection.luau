--!strict
-- Selection, send and controls: the selected row, project and target, the primary button, sending a reply, answer or
-- proposal decision, a loop's controls and the all-actions with their confirm modal, the rows each view steps through,
-- mode and view changes, and what a row's keys run.
local H = require("./base")
local PATH = H.PATH
local trim = H.trim
local failureText = H.failureText
local errorLine = H.errorLine
local roundhouse = H.roundhouse
local u16 = H.u16
local Issues = H.Issues
local blocks = H.blocks
local kept = H.kept
local keyed = H.keyed
local setEntry = H.setEntry
local moveProject = H.moveProject
local keepRunning = H.keepRunning
local section = H.section
local choice = H.choice
local slotsOf = H.slotsOf
local start = H.start

-- The selected project's section (a row of the Projects view), else nil.
local function picked(state: any): any
	for _, x in (if state.data then state.data.sections else {}) do
		if x.row.id == state.sel then
			return x
		end
	end
	return nil
end

-- ⌥↑/⌥↓ in the Overview's Projects view: the selected project one place up or down. True for any project row there,
-- moved or not (the first one's ⌥↑ does nothing, and isn't a plain ↑).
local function nudge(state: any, by: number): boolean
	local s = picked(state)
	if state.view ~= "projects" or state.scope ~= "all" or not s then
		return false
	end
	for i, x in state.data.sections do
		if x == s then
			moveProject(state, s.dir, i - 1 + by)
			break
		end
	end
	return true
end

-- The selected row's own primary button (towerView's select.primary: Send, Start, Retry or Set up), else nil, and nil while
-- a sent reply or answer hides its row until a later poll.
local function rowPrimary(state: any): string?
	local sel = state.sel
	return if sel and state.data and not state.hidden[sel] then state.data.select.primary[sel] else nil
end

-- The target of the selected session row while its answer field shows: its agent asks (towerView's input.kind "ask":
-- Send is its primary), or there's a draft or a failed answer to keep. Nil otherwise, and while a sent answer awaits the
-- next poll. An approval or a dialog (any other kind) has no field: answerNote says what to do instead.
local function answering(state: any): any
	local key = state.sel
	local t = key and string.sub(key, 1, 4) == "run " and state.data and state.data.targets[key]
	if not t or type(t.pane) ~= "number" or state.hidden[key] then
		return nil
	end
	return if rowPrimary(state) == "send" or (state.drafts[key] or "") ~= "" or state.failed[key] then t else nil
end

-- Whether a row id is an issue waiting on you ("ask <repo dir>#<issue id>"): by its prefix, since a project's dir
-- (in every other row's id) may itself hold a "#".
local function isQuestion(key: string?): boolean
	return key ~= nil and string.sub(key, 1, 4) == "ask "
end

-- The session the sheet shows: the selected row's in a project's Sessions (running or recent), when towerView gives it a lifecycle
-- (a session's detail); nil anywhere else (Needs you keeps its card).
local function sheetTarget(state: any): any
	if state.view ~= "sessions" then
		return nil
	end
	local t = state.sel and state.data and state.data.targets[state.sel]
	return if t and t.detail and t.detail.lifecycle then t else nil
end

-- What the one primary button is: "dialog" (an open overlay's own), "confirm", "send" (the selected reply or
-- answer field's), "sheet" (the session sheet's Show tab, while its session has a tab) or "start=<dir>" (the Start panel opened or stepped last); nil
-- leaves it to the selected project's card (towerView's buttons). An overlay (a confirm modal too) covers everything under it; the
-- rest is rowPrimary's.
local function primary(state: any): string?
	if state.dialog then
		return "dialog"
	elseif state.confirm or state.report then
		return "confirm"
	elseif rowPrimary(state) == "send" or answering(state) then
		return "send"
	elseif (sheetTarget(state) or {}).pane ~= nil then
		return "sheet"
	elseif state.startDir and state.starts[state.startDir] then
		return "start=" .. state.startDir
	end
	return nil
end

-- Send, inside a reply or answer editor. off: why it can't go whatever the draft holds.
local function sendButton(state: any, key: string, empty: string, off: string?): any
	return {
		act = "send=" .. key,
		text = "Send",
		variant = if primary(state) == "send" then "primary" else "default",
		keys = { "⌘", "↵" },
		busy = state.sending[key] ~= nil,
		disabled = off or (if trim(state.drafts[key] or "") == "" then empty else nil),
	}
end

-- A reply, answer or decision went out (sent, below order): its row hides until a later poll.
local sent: (state: any, key: string) -> ()

-- The draft of session row key was just edited: its first character binds it to the question on screen (askAt, which answerOff
-- checks), an emptied draft frees it. Bound where it's typed, not where it's drawn, so an answer arriving between a
-- keystroke and the next frame can't move it to a question the typist never saw.
local function bindAsk(state: any, key: string)
	local t = state.data and state.data.targets[key]
	if string.sub(key, 1, 4) ~= "run " or (state.drafts[key] or "") == "" then
		state.askAt[key] = nil
	elseif t and type(t.input) == "table" and t.input.kind == "ask" then
		state.askAt[key] = state.askAt[key] or t.input.ask
	end
end

-- Why the answer to session t (row key) can't be sent now, else nil: only a live omp question takes one, and only the one
-- its draft was started on (state.askAt, bound as it's typed), never another that replaced it meanwhile.
local function answerOff(state: any, key: string, t: any): string?
	local i = t.input
	if type(i) ~= "table" or i.kind ~= "ask" then
		return "Its agent isn't asking a question now"
	end
	local bound = state.askAt[key]
	if bound and bound ~= i.ask then
		return "Its agent asks something else now: clear the draft to answer that"
	end
	return nil
end

-- `roundhouse answer <run> --ask <ask> -m <text>` in dir: the one command an answer to a live omp question goes by (the
-- CLI checks again that the run still asks that question, and its omp delivers it without interrupting anything).
local function answerRun(a: any, done: (any) -> ())
	roundhouse({ "answer", a.run, "--ask", a.ask, "-m", a.text }, a.dir, 20000, done)
end

-- key: "run <run id>", the session's row id.
local function answerSend(state: any, cx: BlockCx, key: string)
	local t = state.data and state.data.targets[key]
	local text = trim(state.drafts[key] or "")
	if not t or type(t.dir) ~= "string" or text == "" or state.sending[key] or answerOff(state, key, t) then
		return
	end
	state.sending[key], state.failed[key] = true, nil
	answerRun({ dir = t.dir, run = t.input.run, ask = t.input.ask, text = text }, function(r)
		state.sending[key] = nil
		H.pollNow()
		if r.status == 0 then
			state.drafts[key], state.cursors[key], state.askAt[key] = nil, nil, nil
			sent(state, key)
		else
			state.failed[key] = failureText(r, "roundhouse answer", 20000)
		end
		if state.after then
			state.after() -- the dashboard preview's inbox: its outcome written beside the shell (host/shell.luau)
		end
		if blocks[cx] then
			cx:render()
		end
	end)
end

-- A palette answer (window.luau's Answer waiting agent…, value: JSON { dir, run, ask, issue, text }): the same command,
-- its outcome toasted on this block. Nothing else of the block changes.
function H.answerLive(cx: BlockCx, value: string)
	local ok, a = pcall(tern.json.decode, value)
	if not ok or type(a) ~= "table" or type(a.dir) ~= "string" or type(a.run) ~= "string" or type(a.ask) ~= "string" or type(a.issue) ~= "string" or type(a.text) ~= "string" or trim(a.text) == "" then
		return
	end
	local function told(r: any)
		H.pollNow()
		if not blocks[cx] then
			return
		elseif r.status == 0 then
			cx:toast("success", `Answered {a.issue}'s agent`)
		else
			cx:toast("error", `{a.issue}'s agent didn't get the answer`, failureText(r, "roundhouse answer", 20000))
		end
	end
	local ran, err = pcall(answerRun, { dir = a.dir, run = a.run, ask = a.ask, text = trim(a.text) }, told)
	if not ran then
		cx:toast("error", `{a.issue}'s agent didn't get the answer`, tostring(err))
	end
end

-- What a session's card says instead of an answer field while its agent waits for something Roundhouse can't answer
-- (towerView's input.kind approval or unknown: Show tab is the way), else nil.
local function answerNote(t: any): string?
	local k = type(t.input) == "table" and t.input.kind
	if k == "approval" then
		return "Its agent wants approval for a tool: answer it in its tab."
	elseif k == "unknown" then
		return "Its agent is waiting in its tab for something Roundhouse can't answer: open it."
	end
	return nil
end

-- Draws the answer field.
local function answerField(state: any, t: any): { any }
	local key = state.sel
	local draft = state.drafts[key] or ""
	local asks = type(t.input) == "table" and t.input.kind == "ask"
	local said = asks and type(t.asked) == "string" and string.find(t.asked, "%S")
	local nodes = {
		tern.ui.text({ tern.ui.span(t.id, "code"), tern.ui.span(if asks then "  its agent asks" else "  its agent isn't asking now", "muted") }),
		-- an agent's and a comment's text are untrusted: drawn as text, never markdown, so a link in them is no link
		if said then tern.ui.text(t.asked)
			elseif asks then tern.ui.text(tern.ui.span("It said nothing before waiting: its tab has the whole conversation.", "muted"))
			else tern.ui.text(tern.ui.span("Your draft is kept; its tab has the whole conversation.", "muted")),
		tern.ui.node("editor", { key = "answer", text = draft, cursor = state.cursors[key] or u16(draft), placeholder = `Answer {t.id}'s agent`, maxLines = 8, buttons = { sendButton(state, key, "Type an answer first", answerOff(state, key, t)) } }),
	}
	if state.failed[key] then
		table.insert(nodes, tern.ui.text(tern.ui.span(state.failed[key], "error")))
	end
	return nodes
end

-- What a reply to the issue waiting on you sends: the draft (a structured question's Something else… answer too), else
-- the answer of the option picked in its `questions` (state.picks; picking one clears the draft), else "".
local function replyText(state: any, t: any, key: string): string
	local d = state.drafts[key] or ""
	if trim(d) ~= "" then
		return d
	end
	local o = t and t.ask and state.picks[key] and t.ask.options[state.picks[key]]
	return if o then o.answer else ""
end

-- key: "ask <repo dir>#<issue id>", the waiting row's id (its reply is replyText's), or a session's "run <run id>" (answerSend).
local function send(state: any, cx: BlockCx, key: string)
	if string.sub(key, 1, 4) == "run " then
		return answerSend(state, cx, key)
	end
	local dir, id = string.match(key, "^ask (.*)#([^#]+)$")
	-- a proposal's row has no reply to send (its Approve and Reject are decide's), unless an issue also asks something
	local at = state.data and state.data.targets[key]
	if at and at.proposal and not at.question then
		return
	end
	local text = replyText(state, at, key)
	if not dir or not id or not state.data or trim(text) == "" or state.sending[key] then
		return
	end
	state.sending[key], state.failed[key] = true, nil
	roundhouse({ "reply", id, "-m", text }, dir, 30000, function(r)
		state.sending[key] = nil
		H.pollNow()
		if r.status == 0 then
			state.drafts[key], state.cursors[key], state.picks[key] = nil, nil, nil
			sent(state, key)
		else
			state.failed[key] = failureText(r, "roundhouse reply", 30000)
		end
		if state.after then
			state.after()
		end
		if blocks[cx] then
			cx:render()
		end
	end)
end

-- Approve (reject false) or Reject (the draft is the reason) of the proposed change an issue waits on, `roundhouse approve`
-- in its repo, naming the patch that is shown (--patch <sha256>: a proposal replaced since is refused by the command, the
-- item and the draft kept). Approve of a proposal with no patch text does nothing. An error shows under the item and keeps
-- it (and the draft); a success toasts the command's message and hides the item as a sent reply does. key: the waiting row's id.
local function decide(state: any, cx: BlockCx, key: string, reject: boolean)
	local dir, id = string.match(key, "^ask (.*)#([^#]+)$")
	local reason = trim(state.drafts[key] or "")
	local proposal = state.data and state.data.targets[key] and state.data.targets[key].proposal
	if not dir or not id or not proposal or state.sending[key] or (reject and reason == "") or (not reject and not proposal.digest) then
		return
	end
	state.sending[key], state.failed[key] = true, nil
	local args = if reject then { "approve", id, "--reject", "-m", reason } else { "approve", id }
	if proposal.digest then
		table.insert(args, "--patch")
		table.insert(args, proposal.digest)
	end
	roundhouse(args, dir, 60000, function(r)
		state.sending[key] = nil
		H.pollNow()
		if r.status == 0 then
			state.drafts[key], state.cursors[key] = nil, nil
			sent(state, key)
			if blocks[cx] and trim(r.stdout) ~= "" then
				cx:toast("success", trim(r.stdout))
			end
		else
			state.failed[key] = if not r.timed_out and r.stderr == "" and r.stdout ~= "" then trim(r.stdout) else failureText(r, "roundhouse approve", 60000)
		end
		if state.after then
			state.after()
		end
		if blocks[cx] then
			cx:render()
		end
	end)
end

-- Open stored proposal: the file that holds a cut preview's whole patch, with the OS's opener.
local function openPatch(state: any, cx: BlockCx, key: string)
	local proposal = state.data and state.data.targets[key] and state.data.targets[key].proposal
	if proposal and proposal.path then
		Issues.opener(cx, proposal.path, "Can't open the stored proposal")
	end
end

-- Runs a control of the loop in dir; one at a time per loop. Restart, once its `--stop --now` detached the loop, keeps
-- the project running with that loop's slots and session (keepRunning): the supervisor waits for it to go, then
-- starts the next, which adopts its running sessions. fromAll: one project's part of an all-action, whose failure the
-- head lists too, by project.
local function control(state: any, cx: BlockCx, dir: string, act: string, fromAll: boolean?)
	local c = choice(section(state, dir), act)
	if not c or state.running[dir] then
		return
	end
	state.confirm, state.running[dir], state.ctlFailed[dir] = nil, act, nil
	roundhouse(c.args, dir, 15000, function(r)
		state.running[dir] = nil
		if r.status == 0 then
			if act == "stop" or act == "stop-now" then
				kept[dir] = kept[dir] or false
				setEntry(dir, { run = false }) -- asked to stop: not started again
			elseif act == "restart" and c.restart then
				keepRunning(dir, c.restart.slots, c.restart.session, c.restart.pid)
			end
		else
			state.ctlFailed[dir] = failureText(r, `roundhouse {table.concat(c.args, " ")}`, 15000)
			if fromAll and state.all then
				state.all.failed[dir] = state.ctlFailed[dir]
			end
		end
		H.shellBeat() -- the dashboard preview's record: not running now, and why it failed
		H.pollNow()
		if blocks[cx] then
			cx:render()
		end
	end)
end

-- A click on a control: Stop opens its confirm modal with its first choice (Stop now) on ↵; the others run.
local function press(state: any, cx: BlockCx, dir: string, act: string)
	local s = section(state, dir)
	for _, c in (if s then s.controls else {}) do
		if c.act == act then
			if c.confirm then
				state.confirm = { dir = dir, act = c.confirm.choices[1].act }
				cx:render()
			else
				control(state, cx, dir, act)
			end
		end
	end
end

-- A control pressed from outside the page (the sidebar package's Pause, Resume or Stop on a project, or a `ctl` event):
-- press as a click on it, so its eligibility is the section's now and Stop asks in its own modal. A control the loop no
-- longer offers says so and does nothing. Before the first answer it waits for it (pendingCtl, publish).
function H.ctlAction(state: any, cx: BlockCx, act: string, dir: string)
	if not state.data then
		state.pendingCtl = { act = act, dir = dir }
		return
	end
	local s = section(state, dir)
	local offered = false
	for _, c in (if s then s.controls else {}) do
		offered = offered or c.act == act
	end
	if offered then
		press(state, cx, dir, act)
	else
		cx:toast("info", "That loop no longer offers it", act)
	end
	cx:render()
end

-- The head's all-actions (towerView's all, act one of start, restart, update, stop-all, or a Stop all choice: stop or
-- stop-now): Start all keeps each stopped project running at its kept slots; Restart all and the update notice's Restart
-- run each listed loop's Restart; Stop all (stop-all) opens its confirm modal, whose choice runs that Stop on each loop it lists.
-- Each project gets its own action, so one that fails leaves the others acted on; state.all lists the failures by
-- project in the head until the next all-action or Dismiss. Before the first answer (a palette command that opened the
-- block), it waits for it (pendingAll, publish).
function H.allAction(state: any, cx: BlockCx, act: string)
	local all = state.data and state.data.all
	if not all then
		state.pendingAll = act
		return
	end
	if act == "stop-all" then
		if #all.stop.dirs > 0 then
			state.confirm = { all = true, act = all.stop.confirm.choices[1].act }
		end
		cx:render()
		return
	end
	local a = if act == "update" then all.update elseif act == "stop" or act == "stop-now" then all.stop else all[act]
	if not a or (a == all.stop and not (state.confirm and state.confirm.all)) then
		return -- a Stop all choice runs only from its open modal
	end
	local dirs = a.dirs
	if a.confirm then
		dirs = {}
		for _, x in a.confirm.choices do
			if x.act == act then
				dirs = x.dirs
			end
		end
	end
	state.confirm = nil
	state.all = { label = a.label, failed = {} }
	for _, dir in dirs do
		if act == "start" then
			local ok, why = pcall(keepRunning, dir, slotsOf(dir))
			state.starts[dir] = nil
			if not ok then
				state.all.failed[dir] = errorLine(why)
			end
		else
			control(state, cx, dir, if act == "update" then "restart" else act, true)
		end
	end
	H.pollNow()
	cx:render()
end

-- The open confirmation, a modal in the block's layer: Stop's (or Stop all's) question, how many sessions run, what
-- each choice does, then Cancel and the choices (the default, Stop now, the primary on ↵); the session sheet's Stop
-- session asks the same way, its one choice closing that session's tab. Esc, Cancel or a press on its backdrop
-- (`actions.outside`, as on the Add project overlay) closes it, running nothing.
local function confirmModal(head: string, icon: string, lead: string?, choices: { any }, cancel: string, default: string, click: (string) -> string): any
	local body = {}
	if lead then
		table.insert(body, keyed(tern.ui.text(tern.ui.span(lead)), "lead"))
	end
	local foot, last = { tern.ui.button("Cancel", { key = "cancel", variant = "quiet", keys = { "esc" }, actions = { click = cancel } }) }, nil
	for _, x in choices do
		table.insert(body, keyed(tern.ui.text({ tern.ui.span(x.label .. "  ", "strong"), tern.ui.span(x.what, "muted") }), "what " .. x.act))
		local on = x.act == default
		local b = tern.ui.button(x.label, {
			key = x.act,
			variant = if on then "primary" else "default",
			keys = if on then { "enter" } else nil,
			actions = { click = click(x.act) },
		})
		if on then last = b else table.insert(foot, b) end
	end
	-- the default (primary) button last, in the corner
	if last then
		table.insert(foot, last)
	end
	table.insert(body, tern.ui.node("row", { key = "foot", gap = "sm", justify = "end" }, foot))
	return tern.ui.node("overlay", { key = "confirm", icon = icon, head = head, size = "sm", modal = true, tone = "error", foot = "layer.confirm.foot", actions = { outside = cancel } }, body)
end
local function confirmOverlay(state: any): any?
	local want = state.confirm
	local session = want and want.session and state.data and state.data.targets[want.session]
	if session then
		return confirmModal(`Stop {session.id}'s session?`, "terminal", nil, {
			{ act = "stop-session-ok", label = "Stop session", what = "Closes its tab, ending its agent; the loop records the run as tab closed, as when you close the tab yourself." },
		}, "cancel=session", "stop-session-ok", function(act: string): string return act end)
	end
	local stopAll = want and want.all and state.data and state.data.all.stop.confirm
	if stopAll then
		return confirmModal(stopAll.head, "warn", stopAll.lead, stopAll.choices, "cancel=all", want.act, function(act: string): string return "all=" .. act end)
	end
	local s = want and want.dir and section(state, want.dir)
	for _, c in (if s then s.controls else {}) do
		if c.confirm and choice(s, want.act) then
			return confirmModal(c.confirm.head, "warn", c.confirm.lead, c.confirm.choices, "cancel=" .. s.dir, want.act, function(act: string): string return `confirm={act} {s.dir}` end)
		end
	end
	return nil
end

-- The loop p, s and ⇧S act on (towerView's select.loops and only): the selected row's own project's, and nothing
-- when that project has no running loop; with no selection, or one no list shows, the only running loop in the Overview,
-- and in Project mode its project's.
local function selectedLoop(state: any): string?
	local select = state.data and state.data.select
	if not select then
		return nil
	end
	local dir = select.loops[state.sel or ""]
	if dir == nil and state.scope ~= "all" then
		dir = select.loops["project " .. state.scope]
	end
	if dir == nil then
		return select.only
	end
	return dir or nil
end

-- The mode a block shows is state.scope (towerView's scopes): "all", the Overview (its Projects and one Needs you across
-- every project), or a project's dir, its Project mode (that project's Sessions with its Recent section, Needs you, Issues and Feed, its
-- lists towerView's scoped, recent and feed pages for it: no row of another project's). Each scope keeps its own views.

-- The Needs you rows to draw: the scope's (towerView's needs, or the project's), less the ones a sent reply or answer
-- hides until a later poll.
local function needRows(state: any): { any }
	local rows = {}
	for _, r in (if state.scope == "all" then state.data.needs else state.data.scoped[state.scope].needs) do
		if not state.hidden[r.id] then
			table.insert(rows, r)
		end
	end
	return rows
end

-- The inbox's rows: needRows the active filter (state.inbox) shows, by towerView's row item filter; All shows every one.
local function inboxRows(state: any): { any }
	local f, rows = state.inbox or "all", {}
	for _, r in needRows(state) do
		if f == "all" or r.item.filter == f then
			table.insert(rows, r)
		end
	end
	return rows
end

-- The scope's tabs (towerView's views), in tab order.
local function viewsOf(state: any): { any }
	return state.data.views[state.scope] or state.data.views.all
end

-- The Feed's filter text, lower case, while it has any (state.filter is nil unless the field is open in the Feed).
local function needle(state: any): string?
	local t = state.filter and state.filter.text
	return if t and t ~= "" then string.lower(t) else nil
end

-- The active view's pages in the scope (towerView's select.pages: each page the row ids ↑/↓ step through, as drawn; a
-- project's Sessions has one per page of its Recent section), and the page shown: the view's own, clamped into them.
local function pagesOf(state: any): ({ { string } }, number)
	local pages = state.data.select.pages[state.scope][state.view]
	return pages, math.clamp(state.pages[state.view] or 1, 1, #pages)
end

-- The project's Recent section under its Sessions (towerView's recent): the rows of the page shown, and how many finished
-- sessions it holds in all.
local function recentRows(state: any): ({ any }, number)
	local _, p = pagesOf(state)
	local pages, n = state.data.recent.pages[state.scope], 0
	for _, pg in pages do
		n += #pg
	end
	return pages[p], n
end

-- Whether row id is one of the Recent rows shown, the only place ←/→ page.
local function inRecent(state: any, id: string?): boolean
	if id == nil or state.view ~= "sessions" or state.scope == "all" then
		return false
	end
	for _, r in (recentRows(state)) do
		if r.id == id then
			return true
		end
	end
	return false
end

-- The Feed's entries in the scope that the level filter (state.level: all, warn or landed) and the text filter keep,
-- newest first (towerView's feed rows).
local function feedRows(state: any): { any }
	local level, n, out = state.level or "all", needle(state), {}
	for _, r in state.data.feed.rows[state.scope] or {} do
		if (level == "all" or (level == "warn" and r.warn) or (level == "landed" and r.landed)) and (not n or string.find(r.find, n, 1, true)) then
			table.insert(out, r)
		end
	end
	return out
end

-- How many of the Feed's pages show (state.pages.feed: one, then one more per Show more or →), clamped to n entries'.
local function feedLoaded(state: any, n: number): number
	return math.clamp(state.pages.feed or 1, 1, math.max(1, math.ceil(n / state.data.feed.size)))
end

-- The row ids ↑/↓ step through on the page shown; in Needs you the inbox's rows (inboxRows: filtered, less the ones a
-- sent reply or answer hides) that aren't disabled.
local function order(state: any): { string }
	local ids = {}
	if not state.data then
		return ids
	end
	if state.view == "board" then
		for _, c in Issues.columns(state) do
			for _, x in c.cards do
				table.insert(ids, x.row.id)
			end
		end
		return ids
	elseif state.view == "issues" then
		for _, x in Issues.rows(state) do
			table.insert(ids, x.row.id)
		end
		return ids
	elseif state.view == "needs" then
		for _, r in inboxRows(state) do
			if not r.disabled then
				table.insert(ids, r.id)
			end
		end
		return ids
	end
	local pages, p = pagesOf(state)
	for _, id in pages[p] do
		table.insert(ids, id)
	end
	return ids
end

-- A selected row the active view doesn't show (another page, another view or scope) is dropped, its card with it, so
-- ↑/↓ start from the first or last row shown.
local function dropHidden(state: any)
	if state.sel and not table.find(order(state), state.sel) then
		state.sel = nil
	end
end

-- A sent reply, answer or decision's row hides until a poll started after it answers; selected in Needs you, the next
-- row (else the one before) is selected in its place, so the inbox moves on to what's left.
sent = function(state: any, key: string)
	local ids = if state.sel == key and state.view == "needs" then order(state) else {}
	local i = table.find(ids, key)
	state.hidden[key] = H.gen
	if state.sel == key then
		state.sel = if i then ids[i + 1] or ids[i - 1] else nil
	end
end

-- Keeps the scope and view drawable against the data: a project that's gone (removed) goes back to the Overview, and a
-- view its scope doesn't have to the scope's first.
function H.settle(state: any)
	if not state.data then
		return
	end
	if not state.data.views[state.scope] then
		state.scope, state.sel = "all", nil
	end
	for _, v in viewsOf(state) do
		if v.id == state.view then
			return
		end
	end
	state.view, state.sel, state.filter = viewsOf(state)[1].id, nil, nil
end

-- Each scope's views keep their own selection: switching puts the one left aside and takes up the one the view had, if
-- its row is still there.
local function switch(state: any, to: string)
	local known = false
	for _, v in (if state.data then viewsOf(state) else {}) do
		known = known or v.id == to
	end
	if to == state.view or not known then
		return
	end
	state.picked[state.scope .. " " .. state.view] = state.sel
	if state.filter then
		state.pages[state.view] = 1 -- the page number was the filter's
	end
	state.view, state.filter = to, nil
	local back = state.picked[state.scope .. " " .. to]
	state.sel = if back and state.data.ids[back] then back else nil
	dropHidden(state)
end

-- A project's page for dir (its rail entry, ↵ or a double-click on its Overview row, the block's project argument, the
-- palette's Go to project): its Sessions first, Recent and Feed on their first page. Nothing for a dir no scope names.
local function enter(state: any, dir: string): boolean
	if not (state.data and state.data.views[dir]) or state.scope == dir then
		return false
	end
	state.picked[state.scope .. " " .. state.view] = state.sel
	state.scope, state.view, state.sel, state.confirm, state.filter = dir, "sessions", nil, nil, nil
	state.pages.sessions, state.pages.feed, state.level = 1, 1, nil
	return true
end

-- Back to the Overview (the rail's Overview or Needs you, window.luau's Open overview), nothing selected: a card's ring
-- is the keyboard's cursor, so only ↑/↓ put it there.
local function leave(state: any): boolean
	if state.scope == "all" then
		return false
	end
	state.scope, state.view, state.confirm, state.filter, state.sel = "all", "projects", nil, nil, nil
	return true
end

-- The view tree's ids the events name: the page beside the rail (main.frame, a split: the rail and the page; in a narrow
-- block the page alone, the dropdown JUMP above it), its tabs, and the rail's two lists, whose items' ids are theirs,
-- a dot and the entry's id.
local PAGE = "main.frame.page"
local TABS = PAGE .. ".nav"
local JUMP = "main.jump"
local PLACES = "main.frame.rail.places"
local PROJECT_LIST = "main.frame.rail.projects"
-- A block narrower than this many columns has no room for the rail beside a readable page: the dropdown stands in for it.
local RAIL_COLS = 140
-- The Overview's project cards (projectsView), each keyed by its row id, and the head's Start all / Stop all menu (the
-- split beside Restart all).
local CARDS = PAGE .. ".projects.list.cards"
local ALL_MENU = PAGE .. ".head.actions.all.more"
-- The section whose Overview card, or that card's "…" menu, is node id, else nil.
local function cardOf(state: any, id: string): any
	for _, s in (if state.data then state.data.sections else {}) do
		local card = CARDS .. "." .. s.row.id
		if id == card or id == `{card}.end.loop-menu {s.dir}` then
			return s
		end
	end
	return nil
end

-- The rail entry (towerView's rail id) whose page shows: the project's dir, else Needs you or the Overview.
local function here(state: any): string
	if state.scope ~= "all" then
		return state.scope
	end
	return if state.view == "needs" then "needs" else "overview"
end

-- Shows rail entry id's page: the Overview's Projects or Needs you, or a project's page. False when it shows already
-- or no entry has that id.
local function go(state: any, id: string): boolean
	if id == "overview" or id == "needs" then
		if here(state) == id then
			return false
		end
		leave(state)
		switch(state, if id == "needs" then "needs" else "projects")
		return true
	end
	return enter(state, id)
end

-- ↑/↓ while the rail holds the keys: the entry before or after the one shown, and its page.
local function railStep(state: any, by: number): boolean
	local entries = state.data and state.data.rail
	if not entries then
		return false
	end
	local at = 1
	for i, e in entries do
		if e.id == here(state) then
			at = i
		end
	end
	local to = entries[math.clamp(at + by, 1, #entries)]
	go(state, to.id)
	return true
end

-- The project a path is in (a pane's working directory: the palette's Go to project, the block's project argument): the
-- section with the deepest of its dirs (towerView's: the main checkout and its worktrees) at or above it, else nil.
local function projectOf(state: any, path: string): string?
	local best, len = nil, 0
	for _, s in (if state.data then state.data.sections else {}) do
		for _, d in s.dirs or { s.dir } do
			if #d > len and (path == d or string.sub(path, 1, #d + 1) == d .. "/") then
				best, len = s.dir, #d
			end
		end
	end
	return best
end

-- Opens Project mode for the project path is in; a path in no listed project says so and stays where it is. Before the
-- first answer it waits for it (pendingProject, publish).
function H.openProject(state: any, cx: BlockCx, path: string)
	if not state.data then
		state.pendingProject = path
		return
	end
	local dir = projectOf(state, path)
	if dir then
		enter(state, dir)
	else
		cx:toast("info", "No Roundhouse project here", path)
	end
	cx:render()
end

-- Opens the Issues tab of the project path is in (projectOf) with issue id selected (Issues.go: its ancestors opened, the
-- controls widened when they'd hide it): window.luau's Roundhouse: Find… and its lenses' rows (roundhouse://issue).
-- No id: the tab alone (Find…'s more row). A path in no listed project, or an id its Issues tab no longer lists (closed
-- long ago, deleted), says so. Before the first answer it waits for it (pendingIssue, publish).
function H.showIssue(state: any, cx: BlockCx, path: string, id: string?)
	if not state.data then
		state.pendingIssue = { path = path, id = id }
		return
	end
	local dir = projectOf(state, path)
	if not dir then
		cx:toast("info", "No Roundhouse project here", path)
	else
		enter(state, dir)
		switch(state, "issues")
		local row = id and `issue {dir} {id}`
		if row and Issues.row(state, row) then
			Issues.go(state, row)
			state.railFocus = false
		elseif id then
			cx:toast("info", "That issue is no longer listed", id)
		end
	end
	cx:render()
end

-- Selects item id, an id the sidebar package names (towerView's sidebar: a Needs you row's, else a running session's
-- Sessions row): Needs you with that row selected, else its project's Sessions with it selected. Before the first answer
-- it waits for it (pendingItem, publish); one the answer no longer lists says so and leaves the page as it was.
function H.openItem(state: any, cx: BlockCx, id: string)
	if not state.data then
		state.pendingItem = id
		return
	end
	local found = false
	for _, r in state.data.needs do
		if r.id == id and not r.disabled then
			go(state, "needs")
			found = true
			break
		end
	end
	for _, r in (if found then {} else state.data.rows) do
		if r.id == id and not r.disabled and state.data.views[r.dir] then
			if not enter(state, r.dir) then
				switch(state, "sessions")
			end
			found = true
			break
		end
	end
	if found then
		state.sel, state.railFocus = id, false
	else
		cx:toast("info", "That item is no longer listed", id)
	end
	cx:render()
end

-- What the row actions (↵, e, i and the right-click menu's) act on: towerView's target for the selection, or for an
-- Issues row its issue in the scope's project (its evidence folder, when it has one; the tab of a session running on it).
local function target(state: any): any
	local t = state.sel and state.data and state.data.targets[state.sel]
	if t then
		return t
	end
	local r = Issues.row(state, state.sel)
	local s = r and Issues.session(state, r.issue)
	return r and { dir = state.scope, id = r.issue, pane = s and s.pane, hasEvidence = r.evidence ~= nil, evidence = r.evidence and r.evidence.path, evidenceShown = r.evidence and r.evidence.shown }
end

local function reveal(state: any, cx: BlockCx): boolean
	local t = target(state)
	if not (t and t.pane) then
		return false
	end
	cx:open(`roundhouse://focus/{t.pane}`)
	return true
end

-- Stop session's modal, confirmed: `tern close <pane>` closes the session's tab, as the loop closes its own tabs; the loop
-- then records the run as tab closed, as it does when you close the tab yourself. A failure toasts why.
local function stopSession(state: any, cx: BlockCx)
	local want = state.confirm
	local t = want and want.session and state.data and state.data.targets[want.session]
	state.confirm = nil
	if not (t and t.pane) then
		return
	end
	local ok, err = pcall(tern.process.run, { "tern", "close", tostring(t.pane) }, { cwd = t.dir, env = { PATH = PATH }, timeout_ms = 15000 }, function(r: any)
		if r.status == 0 then
			cx:toast("success", `Stopped {t.id}'s session`)
			H.pollNow()
		else
			cx:toast("error", `Can't stop {t.id}'s session`, failureText(r, "tern close", 15000))
		end
	end)
	if not ok then
		cx:toast("error", `Can't stop {t.id}'s session`, tostring(err))
	end
end

-- Copy diagnostic report…, the sheet's button: opens the review of the report towerView's target holds (what would be
-- copied), for the row the button was drawn on. A selection that has moved since opens nothing. Nothing is copied
-- until Copy.
local function openReport(state: any, cx: BlockCx, key: any)
	local t = sheetTarget(state)
	if key ~= state.sel or not t or type(t.report) ~= "string" then
		cx:toast("info", "That session isn't selected any more", "Select it again to copy its report")
		return
	end
	state.report = { key = key, text = t.report }
end

-- The review while it still shows what the target's report says now (the same session, its report unchanged); a poll that
-- changed or dropped it ends the review (watcher.luau), and Copy refuses it as well.
local function reviewed(state: any): any
	local want = state.report
	local t = want and state.data and state.data.targets[want.key]
	return if t and t.report == want.text then want else nil
end

-- The review's Copy, a user's click or ↵ only: copies the text reviewed, nothing else, and says so only once the copy
-- went through. A refusal (the clipboard denies it, or the window can't take it) toasts why and keeps the review open;
-- a stale one copies nothing.
local function copyReport(state: any, cx: BlockCx)
	local want = state.report
	if not want then
		return
	end
	if not reviewed(state) then
		state.report = nil
		cx:toast("warning", "That report changed or its session is gone", "Nothing was copied")
		return
	end
	local ok, err = pcall(cx.copy, cx, want.text)
	if ok then
		state.report = nil
		cx:toast("success", "Copied the diagnostic report", "Paste it where it's needed")
	else
		cx:toast("error", "Can't copy the report", errorLine(err))
	end
end

-- The review, a modal in the block's layer: the whole text that Copy would put on the clipboard, then Cancel and Copy
-- (↵). Esc, Cancel or a press on its backdrop closes it, copying nothing.
local function reportOverlay(state: any): any?
	local want = reviewed(state)
	if not want then
		return nil
	end
	local body = {
		keyed(tern.ui.text(tern.ui.span("This exact text is what Copy puts on your clipboard, and nothing else. Nothing is copied until you press Copy.", "muted")), "lead"),
		keyed(tern.ui.code(want.text), "text"),
		tern.ui.node("row", { key = "foot", gap = "sm", justify = "end" }, {
			tern.ui.button("Cancel", { key = "cancel", variant = "quiet", keys = { "esc" }, actions = { click = "report-cancel" } }),
			tern.ui.button("Copy", { key = "copy", variant = "primary", keys = { "enter" }, actions = { click = "report-copy" } }),
		}),
	}
	return tern.ui.node("overlay", { key = "report", icon = "terminal", head = `Diagnostic report for {state.data.targets[want.key].id}`, size = "md", modal = true, foot = "layer.report.foot", actions = { outside = "report-cancel" } }, body)
end

local function evidence(state: any, cx: BlockCx): boolean
	local t = target(state)
	if not t then
		return false
	end
	if t.hasEvidence then
		Issues.opener(cx, t.evidence, `Can't open {t.id}'s evidence folder`)
	else
		cx:toast("info", `{t.id} has no evidence folder`, t.evidenceShown)
	end
	return true
end

-- `kata ui <id> --json` prints its web UI's URL for the issue; kata has no switch to skip opening the system browser, so it
-- runs with no-op `open`/`xdg-open` first on its PATH. Opening a browser block is window-only, so the block opens
-- roundhouse://browse/<url>, which window.luau claims.
local KATA_URL = [[d=$(mktemp -d) || exit 1; trap 'rm -rf "$d"' EXIT
for b in open xdg-open; do printf '#!/bin/sh\n' >"$d/$b"; chmod +x "$d/$b"; done
PATH="$d:$PATH" "$0" "$@" --json]]

-- i or Open issue: the issue in kata's web UI, in a Tern browser block beside this one; a failure says why.
local function openIssue(state: any, cx: BlockCx): boolean
	local t = target(state)
	if not t then
		return false
	end
	local ok, err = pcall(tern.process.run, { "sh", "-c", KATA_URL, "kata", "ui", t.id }, { cwd = t.dir, env = { PATH = PATH }, timeout_ms = 30000 }, function(r: any)
		local okJson, v = pcall(tern.json.decode, r.stdout or "")
		if r.status == 0 and okJson and type(v) == "table" and type(v.url) == "string" then
			cx:open(`roundhouse://browse/{v.url}`)
		else
			cx:toast("error", `Can't open {t.id}`, failureText(r, "kata ui", 30000))
		end
	end)
	if not ok then
		cx:toast("error", `Can't open {t.id}`, tostring(err))
	end
	return true
end

-- Unblock with agent ("unblock"; "unblock-all" = Walk me through all N): `roundhouse unblock <id>` (or `--all`) in the
-- question's project opens an omp tab that walks you through it (src/unblock.js); only on a question there is to reply
-- to (towerView's target `unblock`: that project's count of them). Plan with agent ("plan"): `roundhouse plan <id>` in a
-- tracker ticket's mirror's project (towerView's target `plan`) opens an omp tab that plans it into issues (src/plan.js).
-- Either prints { block }: the block then shows that tab, and a failure says why.
local function agent(state: any, cx: BlockCx, kind: string): boolean
	local t = target(state)
	if not (t and (if kind == "plan" then t.plan else t.unblock)) then
		return false
	end
	local all = kind == "unblock-all"
	local args = if kind == "plan" then { "plan", t.id } else { "unblock", if all then "--all" else t.id }
	local what = if all then `{t.unblock} issues waiting on you` else t.id
	local ok, err = pcall(roundhouse, args, t.dir, 30000, function(r: any)
		local okJson, v = pcall(tern.json.decode, r.stdout or "")
		if r.status == 0 and okJson and type(v) == "table" and v.block ~= nil then
			cx:open(`roundhouse://focus/{v.block}`)
			cx:toast("success", `Opened an agent for {what}`)
		else
			cx:toast("error", `Can't open an agent for {what}`, failureText(r, "roundhouse " .. args[1], 30000))
		end
	end)
	if not ok then
		cx:toast("error", `Can't open an agent for {what}`, tostring(err))
	end
	return true
end

-- ↵ on a project's row in the Overview opens its Project mode, but presses Start loop while its card's Start panel is
-- open and that button is the primary. Nothing while another button is primary (a confirm modal, a field's Send).
local function pressProject(state: any, cx: BlockCx): boolean
	local s = state.view == "projects" and picked(state)
	if not s then
		return false
	end
	local p = primary(state)
	if p == "start=" .. s.dir and rowPrimary(state) == "start" then
		start(state, cx, s.dir)
	elseif p == nil then
		enter(state, s.dir)
	else
		return false
	end
	return true
end

-- What a row key does on the selection: ↵ (enter) shows its tab, e its evidence, i opens the issue, p
-- pauses or resumes, s opens Stop's modal with Stop now on ↵, when Stop offers it.
-- The keys and the rows' right-click menus (towerView's `row=<key>` items) both run it.
local function rowKey(state: any, cx: BlockCx, k: string): boolean
	if k == "enter" then
		return reveal(state, cx) or pressProject(state, cx)
	elseif k == "e" then
		return evidence(state, cx)
	elseif k == "i" then
		return openIssue(state, cx)
	elseif k == "unblock" or k == "plan" then -- the right-click menu's Unblock or Plan with agent (no key of their own)
		return agent(state, cx, k)
	elseif k ~= "p" and k ~= "s" then
		return false
	end
	local dir = selectedLoop(state)
	local s = dir and section(state, dir)
	if not s then
		return false
	end
	if k == "p" then
		press(state, cx, s.dir, if s.controls[1].act == "resume" then "resume" else "pause")
		return true
	end
	if not choice(s, "stop-now") then
		return false
	end
	state.confirm = { dir = s.dir, act = "stop-now" }
	return true
end

-- The selection's actions the command palette and Keyboard settings list: window.luau's commands of the same ids (the
-- row menus' names, towerView's menuKeys) and labels. Each is its button's label, keys and click event, so a button, its
-- key, its key hint (actionHints) and a palette choice run one dispatch; `can` is when it acts on the block as it stands
-- now. None does while an overlay (settings, Add project, Set up) or a confirm modal holds the keys: the palette keeps
-- that modal scope. Retry's event is the Retry on show: the loops' read's, else the scope's issues read's (the Issues or
-- Board view's error card), else the picked issue's sheet's.
local function retryOf(state: any): string?
	if state.error ~= nil then
		return "retry"
	end
	local v = Issues.of(state)
	if v and v.error and (state.view == "issues" or state.view == "board") then
		return "issues-retry"
	end
	local r = Issues.picked(state)
	local d = r and state.issueDetail and state.issueDetail[r.id]
	return if d and d.error then "issue-retry" else nil
end
local ACTIONS: { any } = {
	{ id = "show-tab", label = "Show tab", keys = { "enter" }, act = "reveal", can = function(state: any): boolean
		local t = target(state)
		return t ~= nil and t.pane ~= nil
	end },
	{ id = "open-evidence", label = "Evidence", keys = { "e" }, act = "evidence", can = function(state: any): boolean
		local t = target(state)
		return t ~= nil and t.hasEvidence == true
	end },
	{ id = "open-issue", label = "Open issue", keys = { "i" }, act = "issue", can = function(state: any): boolean
		return target(state) ~= nil
	end },
	{ id = "retry", label = "Retry", keys = { "r" }, act = retryOf, can = function(state: any): boolean
		return retryOf(state) ~= nil
	end },
}
local function actionOf(id: any): any
	for _, a in ACTIONS do
		if a.id == id then
			return a
		end
	end
	return nil
end

-- The ids of the actions that act on the block now, in ACTIONS' order.
local function actionsOf(state: any): { string }
	local ids = {}
	if state.settings or state.dialog or state.confirm or state.report then
		return ids
	end
	for _, a in ACTIONS do
		if a.can(state) then
			table.insert(ids, a.id)
		end
	end
	return ids
end

-- The palette's action id, while it still acts on the block (a stale one, the selection moved or a modal opened since
-- the palette listed it, gives nil), as the event its button sends.
local function paletteAction(state: any, id: any): string?
	if not table.find(actionsOf(state), id) then
		return nil
	end
	local a = actionOf(id)
	return if type(a.act) == "function" then a.act(state) else a.act
end

-- The hint bar's entries for the actions that act on the block now: each its first key (↵ for enter) and its label.
local function actionHints(state: any): { any }
	local out = {}
	for _, id in actionsOf(state) do
		local a = actionOf(id)
		table.insert(out, { key = if a.keys[1] == "enter" then "↵" else a.keys[1], what = a.label })
	end
	return out
end

-- Action id's button: its label, keys and click event (act: which of Retry's, see retryOf), with props (key, size,
-- variant, disabled, …).
local function actionButton(id: string, props: { [string]: any }, act: string?): any
	local a = actionOf(id)
	local p = table.clone(props)
	p.keys, p.actions = a.keys, { click = act or a.act }
	return tern.ui.button(a.label, p)
end

-- tern.kv ACTIONS_KV, { [pane]: ids }: what each open block's actionsOf is, for window.luau's commands' `available`.
-- Each block writes its own entry as it draws, only when it changed; a closed block's goes (dropActions).
local ACTIONS_KV = "actions"
local sharedActions: { [string]: string } = {}
local function writeActions(pane: string, ids: { string }?)
	local text = if ids then table.concat(ids, " ") else nil
	if sharedActions[pane] == text then
		return
	end
	local ok, map = pcall(tern.kv.get, ACTIONS_KV)
	local all = if ok and type(map) == "table" then map else {}
	all[pane] = if ids and #ids > 0 then ids else nil
	if pcall(tern.kv.set, ACTIONS_KV, all) then -- one that fails is tried again on the next draw
		sharedActions[pane] = text
	end
end
local function shareActions(state: any, cx: BlockCx)
	writeActions(tostring(cx.pane), actionsOf(state))
end
local function dropActions(pane: number)
	writeActions(tostring(pane), nil)
end

H.picked = picked
H.nudge = nudge
H.answering = answering
H.isQuestion = isQuestion
H.sheetTarget = sheetTarget
H.primary = primary
H.answerNote = answerNote
H.bindAsk = bindAsk
H.answerField = answerField
H.replyText = replyText
H.send = send
H.decide = decide
H.openPatch = openPatch
H.control = control
H.press = press
H.confirmOverlay = confirmOverlay
H.openReport = openReport
H.copyReport = copyReport
H.reportOverlay = reportOverlay
H.inboxRows = inboxRows
H.viewsOf = viewsOf
H.needle = needle
H.pagesOf = pagesOf
H.recentRows = recentRows
H.inRecent = inRecent
H.feedRows = feedRows
H.feedLoaded = feedLoaded
H.order = order
H.dropHidden = dropHidden
H.switch = switch
H.enter = enter
H.leave = leave
H.PAGE = PAGE
H.TABS = TABS
H.JUMP = JUMP
H.PLACES = PLACES
H.PROJECT_LIST = PROJECT_LIST
H.RAIL_COLS = RAIL_COLS
H.CARDS = CARDS
H.ALL_MENU = ALL_MENU
H.cardOf = cardOf
H.here = here
H.go = go
H.railStep = railStep
H.target = target
H.reveal = reveal
H.stopSession = stopSession
H.evidence = evidence
H.openIssue = openIssue
H.agent = agent
H.rowKey = rowKey
H.actionsOf = actionsOf
H.actionHints = actionHints
H.paletteAction = paletteAction
H.retryOf = retryOf
H.actionButton = actionButton
H.shareActions = shareActions
H.dropActions = dropActions
