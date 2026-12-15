--!strict
-- The session inspector: one session's detail and its actions, drawn with tern.kit into a parent the caller declares (the
-- dashboard preview's Sessions tab, sessions.luau). It reads nothing and runs nothing: what it draws is the sessions file's
-- row and target (towerView's shellSessions) and what the window half runs for it (act), and what it sends is data the
-- window half checks (window.luau's sessionEvent):
-- - answer "<dir>\n<id>\n<seq>\n<ask>\n<text>": Send (or ⌘↵) in the answer field, while its agent waits in an omp
--   question. The draft is this session's own and is bound to the question showing when its first character was typed: a
--   different question since disables Send, saying so, until the draft is cleared. It stays until the window half says
--   that seq went through; a failure keeps it, saying why;
-- - session-act "<dir>\n<id>\n<act>[\n<arg>]": Show tab and Stop session (while its tab is open), Evidence, Stop's
--   confirmation (stop, arg the pane it was asked about) and the diagnostic report's Copy (copy, arg the text reviewed).
-- What it draws: its head (title, then project · role, state, model), what the watch alerts about it, a blocked run's
-- reason and the steps that clear it, a waiting agent's question and answer field (or why it can't be answered here), the
-- diagnostic report's Copy… (a failed, blocked or tab-closed run's: a review of the exact text first, Copy only from there),
-- its facts (state, role, model with its fallback, cost, started, worktree, spend; "unknown" or "unavailable" where the reads
-- can't say, never 0), its lifecycle, its recent tool steps, a running one's context and subagents (an estimate marked),
-- its issue's history, then Evidence, Stop session (asks in place first, then closes its tab) and Show tab. Stop's
-- confirmation and the report's review close by themselves, saying why, once what they ask about has changed. An agent's
-- words and the report are untrusted: drawn as plain text, never anything that runs.
local kit = tern.kit

local Sheet = {}

local drafts: { [string]: any } = {} -- each session's answer draft, by dir .. "\n" .. row id: { text, ask (bound) }
local sent: { [string]: number } = {} -- the seq of each session's answer last sent
local confirms: { [string]: number } = {} -- an open Stop confirmation: the pane it asks about
local reviews: { [string]: string } = {} -- an open report review: the text it shows
local notes: { [string]: string } = {} -- why a confirmation or review closed by itself, until the next press there
local seq = 0

-- What a reload keeps (dashboard.luau's keep): each session's answer draft with its caret and the question it's bound
-- to, by dir .. "\n" .. row id; not one sent and not yet answered.
function Sheet.saved(): any
	local out = {}
	for k, d in drafts do
		if not sent[k] and d.text ~= "" then
			out[k] = { text = d.text, ask = d.ask, caret = d.caret }
		end
	end
	return out
end

-- Takes back what saved kept, each field only of its type; nothing is sent.
function Sheet.restore(t: any)
	for k, d in (if type(t) == "table" then t else {}) do
		if type(k) == "string" and type(d) == "table" and type(d.text) == "string" then
			drafts[k] = { text = d.text, ask = if type(d.ask) == "string" then d.ask else nil, caret = if type(d.caret) == "number" then d.caret else nil }
		end
	end
end

local function trim(s: string): string
	return string.match(s, "^%s*(.-)%s*$") or ""
end

-- spans ({ t, s } each, or a plain string) as spans into parent under key
local function spans(parent: any, key: any, v: any, class: string?): any
	local el = kit.el(parent, key, "span", { class = class or "rhx-spans" })
	if type(v) == "string" then
		kit.el(el, 1, "span", { text = v })
	else
		for i, sp in (if type(v) == "table" then v else {}) do
			if type(sp) == "table" then
				kit.el(el, i, "span", { ["data-s"] = sp.s, text = if type(sp.t) == "string" then sp.t else "" })
			end
		end
	end
	return el
end

local function plain(v: any): string
	if type(v) == "string" then
		return v
	end
	local out = {}
	for _, sp in (if type(v) == "table" then v else {}) do
		table.insert(out, if type(sp) == "table" and type(sp.t) == "string" then sp.t else "")
	end
	return table.concat(out)
end

local function facts(parent: any, key: string, list: { any }?)
	local box = kit.el(parent, key, "dl", { class = "rhx-facts" })
	for i, f in list or {} do
		local row = kit.el(box, i, "div", { class = "rhx-fact" })
		kit.el(row, "l", "dt", { class = "rhd-fact-label", text = tostring(f[1]) })
		local dd = kit.el(row, "v", "dd", { class = "rhx-fact-value" })
		spans(dd, "s", f[2])
	end
end

local MARK = { done = "✓", active = "●", pending = "○", running = "●", error = "▲" }

-- trace lines: { id, title, target, status, took, age, detail }, one an item
local function lines(parent: any, key: string, list: { any }?, label: string)
	local box = kit.el(parent, key, "ol", { class = "rhx-trace", ["aria-label"] = label })
	for i, l in list or {} do
		local li = kit.el(box, l.id or i, "li", { class = "rhx-step", ["data-status"] = l.status })
		kit.el(li, "mark", "span", { class = "rhx-glyph", ["aria-label"] = l.status, text = MARK[l.status] or "·" })
		kit.el(li, "title", "span", { class = "rhx-step-title", text = l.title or "" })
		kit.el(li, "target", "span", { class = "rhx-intent", title = l.target, text = l.target or "" })
		local t = if type(l.took) == "number" then l.took elseif type(l.age) == "number" then l.age else nil
		if t then
			kit.el(li, "time", "span", { class = "rhx-meta mono", text = Sheet.dur(t) })
		end
		if l.detail then
			kit.el(li, "detail", "span", { class = "rhx-step-detail", text = l.detail })
		end
	end
end

local ATTEMPT_HEADS = { "#", "Role", "Started", "Ran", "Outcome", "Cost" }

-- s: { dir, row (the sessions file's), target (its target, nil when none), running (a row of Sessions, not Recent), act
-- (what the window half runs for it: { stop, answer }), send (ui, key, ev, value), render (ui) }. Returns its node.
function Sheet.draw(parent: any, s: any): any
	local r, t = s.row, s.target
	local id = r.id
	local k = s.dir .. "\n" .. id
	local act = s.act or {}
	local sheet = kit.el(parent, "session", "div", { class = "rhi-detail", ["aria-label"] = `Session {id}` })
	if not t then
		kit.el(sheet, "none", "div", { class = "rhs-more", role = "status", text = "Nothing more is known about this one." })
		return sheet
	end
	local d = t.detail or {}
	local issue = t.issue or id
	local pane = if s.running and type(t.pane) == "number" then t.pane else nil
	local function send(ui: PaneUI, key: string, ev: string, rest: string)
		s.send(ui, key, ev, `{s.dir}\n{id}\n{rest}`)
	end

	-- what closes by itself: a confirmation whose session's tab changed, a review whose report did
	if confirms[k] and confirms[k] ~= pane then
		confirms[k] = nil
		notes[k] = `{issue}'s session ended before you confirmed: nothing was stopped`
	end
	if reviews[k] and reviews[k] ~= t.report then
		reviews[k] = nil
		notes[k] = if type(t.report) == "string" then "The report changed: review it again before copying" else "The report is gone: nothing was copied"
	end

	-- its head
	local head = kit.el(sheet, "head", "div", { class = "rhi-sheet-head" })
	local title = if type(d.head) == "table" and type(d.head[2]) == "table" then trim(plain({ d.head[2] })) else ""
	kit.el(head, "title", "span", { class = "rhi-sheet-title", text = if title ~= "" then title else issue })
	local line = kit.el(head, "line", "span", { class = "rhs-line" })
	kit.el(line, "id", "span", { class = "rhs-id", text = issue })
	spans(line, "sub", d.sub, "rhx-spans rhx-sub")

	if type(t.alert) == "string" then
		kit.el(sheet, "alert", "div", { class = "rhd-banner", role = "alert", ["data-tone"] = "warning", text = `{issue} {t.alert}` })
	end
	-- a blocked run: why, and the steps that clear it
	if type(t.clear) == "table" then
		local box = kit.el(sheet, "clear", "section", { class = "rhx-clear", ["aria-label"] = "How to clear it" })
		kit.el(box, "why", "div", { class = "rhi-error", text = `blocked: {t.reason or ""}` })
		kit.el(box, "lead", "div", { class = "rhi-text", text = t.clear.lead or "" })
		local ol = kit.el(box, "steps", "ol", { class = "rhx-steps" })
		for i, step in t.clear.steps or {} do
			kit.el(ol, i, "li", { class = "rhi-text mono", text = plain(step) })
		end
		if t.clear.after then
			kit.el(box, "after", "div", { class = "rhi-text", text = plain(t.clear.after) })
		end
	elseif type(t.reason) == "string" and not s.running then
		kit.el(sheet, "reason", "div", { class = "rhi-text", text = t.reason })
	end

	-- a waiting agent: its question and the answer field, or why it's answered in its tab
	local input = if s.running and type(t.input) == "table" then t.input else nil
	if input then
		local box = kit.el(sheet, "answer", "section", { class = "rhi-compose rhx-answer", ["aria-label"] = `Answer {issue}'s agent` })
		if input.kind == "ask" then
			local said = type(t.asked) == "string" and string.find(t.asked, "%S") ~= nil
			kit.el(box, "head", "div", { class = "rhd-fact-label", text = `{issue}'s agent asks` })
			kit.el(box, "asked", "div", { class = if said then "rhi-text" else "rhs-more", text = if said then t.asked else "It said nothing before waiting: its tab has the whole conversation." })
			local dr = drafts[k] or { text = "" }
			if act.answer and act.answer.seq == sent[k] and act.answer.state == "done" then
				drafts[k], sent[k], dr = nil, nil, { text = "" }
			end
			local busy = act.answer and act.answer.state == "busy" and act.answer.seq == sent[k]
			local off = if dr.ask and dr.ask ~= input.ask then "Its agent asks something else now: clear the draft to answer that" else nil
			local function answer(ui: PaneUI, key: string)
				local text = trim((drafts[k] or { text = "" }).text)
				if text == "" or busy or off then
					return
				end
				seq += 1
				sent[k] = seq
				send(ui, key, "answer", `{seq}\n{(drafts[k] or {}).ask or input.ask}\n{text}`)
			end
			kit.el(box, "field", "textarea", { class = "rhi-input", rows = 3, placeholder = `Answer {issue}'s agent`, ["aria-label"] = `Answer {issue}'s agent`,
				value = dr.text, disabled = busy, keys = { ["cmd+enter"] = "send" }, on = {
					input = function(ui: PaneUI, ev: PaneEvent)
						local was = drafts[k] or { text = "" }
						local empty = trim(was.text) == ""
						-- bound to the question on screen as it's typed; an emptied draft frees it
						drafts[k] = { text = ev.value, ask = if trim(ev.value) == "" then nil else was.ask or input.ask, caret = ev.caret }
						if empty ~= (trim(ev.value) == "") then
							s.render(ui)
						end
					end,
					shortcut = function(ui: PaneUI, ev: PaneEvent)
						answer(ui, ev.key)
					end,
				} })
			kit.button(box, "send", { class = "rhd-button", ["data-variant"] = "primary", title = off or (if busy then "Sending…" elseif trim(dr.text) == "" then "Type an answer first" else "⌘↵"),
				disabled = busy or off ~= nil or trim(dr.text) == "", on = {
					click = function(ui: PaneUI, ev: PaneEvent)
						answer(ui, ev.key)
					end,
				} }, nil, if busy then "Sending…" else "Send")
			if off then
				kit.el(box, "off", "div", { class = "rhi-error", role = "status", text = off })
			end
			if act.answer and act.answer.state == "failed" and act.answer.seq == sent[k] then
				kit.el(box, "error", "div", { class = "rhi-error", role = "alert", text = act.answer.error or "" })
			end
		else
			kit.el(box, "note", "div", { class = "rhs-more", text = if input.kind == "approval" then "Its agent wants approval for a tool: answer it in its tab."
				else "Its agent is waiting in its tab for something Roundhouse can't answer: open it." })
		end
	end

	-- the diagnostic report: reviewed first, copied only from the review
	if type(t.report) == "string" then
		local box = kit.el(sheet, "report", "section", { class = "rhx-report", ["aria-label"] = "Diagnostic report" })
		if reviews[k] then
			kit.el(box, "lead", "div", { class = "rhs-more", text = "This exact text is what Copy puts on your clipboard, and nothing else. Nothing is copied until you press Copy." })
			kit.el(box, "text", "pre", { class = "rhx-pre", tabindex = "0", text = reviews[k] })
			local row = kit.el(box, "actions", "div", { class = "rhd-actions", keys = { escape = "cancel" }, on = {
				shortcut = function(ui: PaneUI, _ev: PaneEvent)
					reviews[k] = nil
					s.render(ui)
				end,
			} })
			kit.button(row, "cancel", { class = "rhd-button", on = {
				click = function(ui: PaneUI, _ev: PaneEvent)
					reviews[k] = nil
					s.render(ui)
				end,
			} }, nil, "Cancel")
			kit.button(row, "copy", { class = "rhd-button", ["data-variant"] = "primary", on = {
				click = function(ui: PaneUI, ev: PaneEvent)
					local text = reviews[k]
					reviews[k] = nil
					if text then
						send(ui, ev.key, "session-act", `copy\n{text}`)
					end
					s.render(ui)
				end,
			} }, nil, "Copy")
		else
			kit.button(box, "open", { class = "rhd-button", title = "Shows exactly what would be copied; nothing is copied until you confirm", on = {
				click = function(ui: PaneUI, ev: PaneEvent)
					notes[k], reviews[k] = nil, t.report
					s.render(ui)
					ui.focus(`{ev.key:match("^(.*)/open$") or ev.key}/actions/copy`)
				end,
			} }, nil, "Copy diagnostic report…")
		end
	end

	-- its facts, lifecycle, tool steps, context and subagents, history
	facts(sheet, "facts", d.facts)
	if type(d.lifecycle) == "table" and #d.lifecycle > 0 then
		kit.el(sheet, "life-head", "div", { class = "rhs-title", text = "Lifecycle" })
		local ol = kit.el(sheet, "lifecycle", "ol", { class = "rhx-trace", ["aria-label"] = "Lifecycle" })
		for _, x in d.lifecycle do
			local li = kit.el(ol, x.id, "li", { class = "rhx-step", ["data-status"] = x.status, ["aria-current"] = if x.status == "active" then "step" else nil })
			kit.el(li, "mark", "span", { class = "rhx-glyph", ["aria-label"] = x.status, text = MARK[x.status] or "○" })
			kit.el(li, "text", "span", { class = "rhx-step-title", text = x.text or "" })
		end
	end
	if type(d.trace) == "table" and #d.trace > 0 then
		kit.el(sheet, "steps-head", "div", { class = "rhs-title", text = "Recent tool activity" })
		lines(sheet, "steps", d.trace, "Recent tool activity")
	end
	for _, part in d.live or {} do
		kit.el(sheet, `live-head {part.title}`, "div", { class = "rhs-title", text = part.title })
		facts(sheet, `live {part.title}`, part.facts)
		if type(part.lines) == "table" and #part.lines > 0 then
			lines(sheet, `lines {part.title}`, part.lines, part.title)
		end
	end
	for _, h in d.history or {} do
		kit.el(sheet, `history-head {h.title}`, "div", { class = "rhs-title", text = h.title })
		if type(h.rows) == "table" then
			local tbl = kit.el(sheet, `history {h.title}`, "table", { class = "rhx-table" })
			local hr = kit.el(kit.el(tbl, "head", "thead", {}), "r", "tr", {})
			for i, name in ATTEMPT_HEADS do
				kit.el(hr, i, "th", { text = name })
			end
			local tb = kit.el(tbl, "body", "tbody", {})
			for i, cells in h.rows do
				local tr = kit.el(tb, i, "tr", {})
				for j, cell in cells do
					spans(kit.el(tr, j, "td", {}), "s", cell)
				end
			end
		else
			facts(sheet, `history {h.title}`, h.facts)
		end
	end

	-- its footer: Evidence, Stop session (asks first), Show tab
	local foot = kit.el(sheet, "foot", "div", { class = "rhi-foot" })
	kit.button(foot, "evidence", { class = "rhd-button", title = if t.hasEvidence then "e" else `{issue} has no evidence folder`, on = {
		click = function(ui: PaneUI, ev: PaneEvent)
			send(ui, ev.key, "session-act", "evidence")
		end,
	} }, nil, "Evidence")
	if s.running then
		local stopping = act.stop and act.stop.state ~= "failed"
		kit.button(foot, "stop", { class = "rhd-button", ["data-variant"] = "danger", disabled = pane == nil or stopping or confirms[k] ~= nil,
			title = if pane == nil then "Its tab isn't open" elseif stopping then "Stopping…" else nil, on = {
				click = function(ui: PaneUI, ev: PaneEvent)
					if pane then
						notes[k], confirms[k] = nil, pane
						s.render(ui)
						ui.focus(`{(string.gsub(ev.key, "/foot/stop$", ""))}/confirm/actions/ok`)
					end
				end,
			} }, nil, if stopping then "Stopping…" else "Stop session")
		kit.button(foot, "reveal", { class = "rhd-button", ["data-variant"] = "primary", disabled = pane == nil, title = if pane == nil then "Its tab isn't open" else "t", on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				send(ui, ev.key, "session-act", "show-tab")
			end,
		} }, nil, "Show tab")
		if act.stop and act.stop.state == "failed" then
			kit.el(sheet, "stop-error", "div", { class = "rhi-error", role = "alert", text = `Can't stop {issue}'s session: {act.stop.error or ""}` })
		end
	end
	if confirms[k] then
		local strip = kit.el(sheet, "confirm", "div", { class = "rhd-confirm", role = "alertdialog", ["aria-label"] = `Stop {issue}'s session?`, keys = { escape = "cancel" }, on = {
			shortcut = function(ui: PaneUI, _ev: PaneEvent)
				confirms[k] = nil
				s.render(ui)
			end,
		} })
		kit.el(strip, "head", "div", { class = "rhd-confirm-head", text = `Stop {issue}'s session?` })
		kit.el(strip, "what", "div", { class = "rhd-what", text = "Closes its tab, ending its agent; the loop records the run as tab closed, as when you close the tab yourself." })
		local row = kit.el(strip, "actions", "div", { class = "rhd-actions" })
		kit.button(row, "cancel", { class = "rhd-button", on = {
			click = function(ui: PaneUI, _ev: PaneEvent)
				confirms[k] = nil
				s.render(ui)
			end,
		} }, nil, "Cancel")
		kit.button(row, "ok", { class = "rhd-button", ["data-variant"] = "danger", on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				local at = confirms[k]
				confirms[k] = nil
				if at then
					send(ui, ev.key, "session-act", `stop\n{at}`)
				end
				s.render(ui)
			end,
		} }, nil, "Stop session")
	end
	if notes[k] then
		kit.el(sheet, "note", "div", { class = "rhd-what", role = "status", text = notes[k] })
	end
	return sheet
end

-- Opens Stop's in-place confirmation for a running session whose tab is pane (what the inspector's Stop session button
-- does), for the card's right-click menu; nothing is stopped until its Stop session is pressed.
function Sheet.askStop(dir: string, id: string, pane: number)
	local k = dir .. "\n" .. id
	notes[k], confirms[k] = nil, pane
end

-- How long ms is: 45s, 12m, 2h 5m.
function Sheet.dur(ms: any): string
	if type(ms) ~= "number" then
		return ""
	end
	local s = math.floor(ms / 1000)
	if s < 60 then
		return `{s}s`
	elseif s < 3600 then
		return `{s // 60}m`
	end
	return `{s // 3600}h {(s % 3600) // 60}m`
end

return Sheet
