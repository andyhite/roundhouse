--!strict
-- The Project block's decisions: what a Needs you request asks of you, atop the inspector's Issue tab, and the one
-- deliberate operation that answers it, in a dialog over the block (Decide.dialog). A plain comment never releases a
-- hold; only these do. A need n: { row (towerView's shellNeeds row), t (its target), work ({ busy }, { sent } or
-- { error }), rev }. It draws:
-- - a blocked run (retry/budget limit, stuck agent, guarded files): why, Reply and unblock… (next session reads it;
--   the issue returns to its held stage), Review attempts;
-- - a timed-out question: decision, recommendation, Answer… (options with consequences, recommended marked, Something
--   else for a written answer);
-- - a proposal of restricted edits: files, what the preview omits (Open stored proposal), diffs, Approve… (whole
--   patch, digest named), Reject… (reason required);
-- - a row a session holds (stuck session, unsettled run): why, and the steps that clear it. No reply: its session
--   answers a live question.
-- Beside a question's or blocked run's answer: Unblock with agent (and Walk me through all N with two or more in the
-- project), or on a tracker ticket's mirror Plan with agent: each opens an omp tab for it (`roundhouse unblock` / `plan`),
-- answering nothing and releasing no hold.
-- A send names what it was typed on and the host refuses another: a reply the question's asks (bound at draft start),
-- Approve and Reject the digest shown. A changed question or patch under an open dialog disables its send, draft kept
-- (Use this draft for the new question rebinds); a changed patch closes Approve or Reject. One answer per request at a
-- time; a failure shows under it, draft kept. Drafts survive a reload (Decide.saved).
local kit = tern.kit

local Decide = {}

local drafts: { [string]: any } = {} -- by row id: { text, pick (an option's place; 0: Something else), asks, caret }
local open: any = nil -- the dialog: { id, op (reply, answer, approve or reject), digest, back (focus returns there) }
local shown: { [string]: boolean } = {} -- keys of the buttons that open a dialog, as last drawn (reset before the render that closes one)
local notes: { [string]: string } = {} -- by row id: why a dialog closed itself, until the next press there
local sending: { [string]: number } = {} -- by row id: the model rev a request went on, until a newer model says

local function trim(s: string): string
	return string.match(s, "^%s*(.-)%s*$") or ""
end

local function text(s: any): string
	return if type(s) == "string" then s else ""
end

function Decide.saved(): any
	local out = {}
	for id, d in drafts do
		if not sending[id] and (trim(d.text) ~= "" or d.pick) then
			out[id] = { text = d.text, pick = d.pick, asks = d.asks, caret = d.caret }
		end
	end
	return out
end

function Decide.restore(t: any)
	for id, d in (if type(t) == "table" then t else {}) do
		if type(id) == "string" and type(d) == "table" and type(d.text) == "string" then
			drafts[id] = { text = d.text, pick = if type(d.pick) == "number" then d.pick else nil, asks = if type(d.asks) == "string" then d.asks else nil,
				caret = if type(d.caret) == "number" then d.caret else nil }
		end
	end
end

-- After each model: a newer model's word replaces what was sent; an answer that went drops its draft.
function Decide.settle(rev: number, work: any)
	for id, at in table.clone(sending) do
		if at ~= rev then
			sending[id] = nil
		end
	end
	for id, w in (if type(work) == "table" then work else {}) do
		if type(w) == "table" and w.sent then
			drafts[id] = nil
			if open and open.id == id then
				open = nil
			end
		end
	end
end

-- "busy" while its answer is on its way, "sent" once it went (its row hides until a later poll), else nil.
local function onWay(n: any): string?
	local w = n.work
	if type(w) == "table" and w.sent then
		return "sent"
	elseif sending[n.row.id] == n.rev or (type(w) == "table" and w.busy) then
		return "busy"
	end
	return nil
end
Decide.onWay = onWay

-- What a need asks for: proposal, question (answered from its options), reply (any other Reply and unblock) or none.
local function kindOf(t: any): string
	if type(t.proposal) == "table" then
		return "proposal"
	elseif type(t.ask) == "table" then
		return "question"
	end
	for _, b in (if type(t.inbox) == "table" then t.inbox.buttons else {}) do
		if b.act == "send" then
			return "reply"
		end
	end
	return "none"
end
Decide.kindOf = kindOf

local function draftOf(n: any): any
	local d = drafts[n.row.id]
	if not d then
		d = { text = "", asks = n.t.asks }
		drafts[n.row.id] = d
	end
	return d
end

local function staleOf(n: any, d: any): string?
	if type(n.t.asks) == "string" and d.asks ~= n.t.asks then
		return "What it asks changed since you started this draft: read it again. Your draft is kept."
	end
	return nil
end

local function ask(ui: PaneUI, n: any, op: string, back: string, c: any)
	if onWay(n) then
		return
	end
	notes[n.row.id] = nil
	open = { id = n.row.id, op = op, digest = if n.t.proposal then n.t.proposal.digest or "" else nil, back = back }
	if op == "reply" or op == "answer" or op == "reject" then
		draftOf(n)
	end
	c.render(ui)
	ui.focus(c.dialogKey .. (if op == "reply" or op == "reject" then "/field" elseif op == "answer" then "/options" else "/actions/go"))
end

-- The panel for need n atop the Issue tab. c: { render, history (ui): History tab, dialogKey, send (ui, key, op, id,
-- extra) }.
function Decide.panel(parent: any, n: any, c: any)
	local t, it, id = n.t, n.row.item, n.row.id
	local kind = kindOf(t)
	local way = onWay(n)
	local busy = way ~= nil
	local w = n.work
	local box = kit.el(parent, "decide", "section", { class = "rhq-decide", ["data-tone"] = "warning", role = "group", ["aria-label"] = text(it.head) })
	local p = t.proposal
	local title = if kind == "proposal" then `Restricted edits · {#(p.files or {})} file{if #(p.files or {}) == 1 then "" else "s"}`
		elseif kind == "question" then "Question" else text(it.head)
	kit.el(box, "title", "div", { class = "rhq-decide-title", text = title })
	local acts: any
	local function button(key: string, label: string, op: string, primary: boolean, why: string?)
		acts = acts or kit.el(box, "acts", "div", { class = "rhq-decide-acts" })
		shown[kit.button(acts, key, { class = "rhd-button", ["data-variant"] = if primary then "primary" else nil, disabled = busy or why ~= nil,
			["aria-busy"] = if busy then "true" else nil, title = why, on = {
				click = function(ui: PaneUI, ev: PaneEvent)
					ask(ui, n, op, ev.key, c)
				end,
			} }, nil, if way == "busy" and primary then "Sending…" else label).key] = true
	end
	-- the agent actions the target offers (towerView's plan or unblock), as links in the panel's actions
	local function agents()
		local function link(key: string, label: string)
			acts = acts or kit.el(box, "acts", "div", { class = "rhq-decide-acts" })
			kit.button(acts, key, { class = "rhq-link", on = {
				click = function(ui: PaneUI, ev: PaneEvent)
					c.send(ui, ev.key, key, id)
				end,
			} }, nil, label)
		end
		if type(t.plan) == "string" then
			link("plan", "Plan with agent")
		elseif type(t.unblock) == "number" then
			link("unblock", "Unblock with agent")
			if t.unblock > 1 then
				link("walk", `Walk me through all {t.unblock}`)
			end
		end
	end
	if kind == "question" then
		local q = t.ask
		kit.el(box, "decision", "div", { class = "rhq-decide-head", text = text(q.decision) })
		kit.el(box, "lead", "div", { class = "rhq-text", text = "The agent timed out waiting for an answer. Yours goes on the issue for the next agent." })
		if text(q.recommended) ~= "" then
			kit.el(box, "rec", "div", { class = "rhq-quiet", text = `Recommended: {q.recommended}` })
		end
		button("answer", "Answer…", "answer", true)
		agents()
	elseif kind == "proposal" then
		kit.el(box, "lead", "div", { class = "rhq-text", text = "Review the full proposal before applying it to the project." })
		if type(p.notice) == "table" then
			local nb = kit.el(box, "notice", "div", { class = "rhd-notice", role = "status", ["data-tone"] = p.notice.tone })
			kit.el(nb, "text", "span", { class = "rhd-notice-text", text = text(p.notice.text) })
		end
		for i, part in (if type(p.parts) == "table" then p.parts else {}) do
			local file = kit.el(box, `file{i}`, "section", { class = "rhq-file", ["aria-label"] = text(part.path) })
			local h = kit.el(file, "head", "div", { class = "rhq-file-head" })
			kit.el(h, "path", "span", { class = "rhq-mono", text = text(part.path) })
			kit.el(h, "label", "span", { class = "rhq-quiet", text = text(part.label) })
			if type(part.adds) == "number" then
				kit.el(h, "n", "span", { class = "rhq-quiet", text = `+{part.adds} −{part.dels or 0}` })
			end
			if type(part.text) == "string" then
				-- diff as text, a line each, its kind for its colour: what Approve applies, never run
				local pre = kit.el(file, "diff", "pre", { class = "rhq-diff", tabindex = "0", ["aria-label"] = `{text(part.path)}'s diff` })
				local ln = 0
				local body = if string.sub(part.text, -1) == "\n" then part.text else part.text .. "\n"
				for l in string.gmatch(body, "(.-)\n") do
					ln += 1
					local k = string.sub(l, 1, 1)
					local meta = string.sub(l, 1, 4) == "diff" or string.sub(l, 1, 3) == "+++" or string.sub(l, 1, 3) == "---" or string.sub(l, 1, 5) == "index"
					if not meta then
						kit.el(pre, ln, "span", { class = "rhq-diff-line", ["data-k"] = if string.sub(l, 1, 2) == "@@" then "hunk" elseif k == "+" then "add" elseif k == "-" then "del" else nil, text = l .. "\n" })
					end
				end
			end
			if type(part.note) == "string" then
				kit.el(file, "note", "div", { class = "rhq-quiet", text = part.note })
			end
		end
		local facts = { text(p.branch), if text(p.by) ~= "" then `by {p.by}{if text(p.when) ~= "" then ` · {p.when} ago` else ""}` else "", text(p.patch) }
		local shown = {}
		for _, f in facts do
			if f ~= "" then
				table.insert(shown, f)
			end
		end
		kit.el(box, "facts", "div", { class = "rhq-quiet rhq-mono", text = table.concat(shown, " · ") })
		button("approve", "Approve…", "approve", true, if not p.digest then "There is no patch to apply" else nil)
		button("reject", "Reject…", "reject", false)
		if p.full then
			kit.button(acts, "open-patch", { class = "rhq-link", on = {
				click = function(ui: PaneUI, ev: PaneEvent)
					c.send(ui, ev.key, "open-patch", id)
				end,
			} }, nil, "Open stored proposal")
		end
	elseif kind == "reply" then
		local why = if text(it.why) ~= "" then it.why elseif type(t.question) == "string" then t.question else ""
		if it.type == "question" and type(t.question) == "string" then
			kit.el(box, "asked", "div", { class = "rhq-text", text = t.question })
			if text(t.from) ~= "" then
				kit.el(box, "from", "div", { class = "rhq-quiet", text = t.from })
			end
		elseif why ~= "" then
			kit.el(box, "why", "div", { class = "rhq-text", text = why })
		end
		button("reply", "Reply and unblock…", "reply", true)
		kit.button(acts, "attempts", { class = "rhq-link", on = {
			click = function(ui: PaneUI, _ev: PaneEvent)
				c.history(ui)
			end,
		} }, nil, "Review attempts")
		agents()
	else
		kit.el(box, "why", "div", { class = "rhq-text", text = text(it.why) })
		if type(t.clear) == "table" then
			if text(t.clear.lead) ~= "" then
				kit.el(box, "lead", "div", { class = "rhq-quiet", text = t.clear.lead })
			end
			local ol = kit.el(box, "steps", "ol", { class = "rhq-steps" })
			for i, step in (if type(t.clear.steps) == "table" then t.clear.steps else {}) do
				local parts = {}
				for _, sp in (if type(step) == "table" then step else { step }) do
					table.insert(parts, if type(sp) == "table" then text(sp.t) else text(sp))
				end
				kit.el(ol, i, "li", { class = "rhq-mono", text = table.concat(parts) })
			end
		end
		if type(t.pane) == "number" then
			acts = kit.el(box, "acts", "div", { class = "rhq-decide-acts" })
			kit.button(acts, "show-tab", { class = "rhd-button", on = {
				click = function(ui: PaneUI, ev: PaneEvent)
					c.send(ui, ev.key, "show-tab", id)
				end,
			} }, nil, "Show tab")
		end
	end
	if notes[id] then
		kit.el(box, "noted", "div", { class = "rhq-quiet", role = "status", text = notes[id] })
	end
	if type(w) == "table" and type(w.error) == "string" and not busy then
		kit.el(box, "error", "div", { class = "rhi-error", role = "alert", text = w.error })
	end
end

-- The open dialog, if its request is need(id) now, into box (a collection's root). c: { render, send }. A request no
-- longer listed closes it; a changed patch closes Approve and Reject, saying so in the panel.
function Decide.dialog(box: any, need: (string) -> any, c: any)
	if not open then
		return
	end
	local n = need(open.id)
	if not n or onWay(n) == "sent" then
		open = nil
		return
	end
	local t, id, op = n.t, n.row.id, open.op
	if (op == "approve" or op == "reject") and not (t.proposal and (t.proposal.digest or "") == open.digest) then
		notes[id], open = "The proposal changed: review it again before you decide.", nil
		return
	end
	local busy = onWay(n) ~= nil
	local back = open.back
	-- focus goes back to the button that opened the dialog only while it's drawn: its sheet may have gone meanwhile
	local function done(ui: PaneUI)
		shown = {}
		c.render(ui)
		if shown[back] then
			ui.focus(back)
		end
	end
	local function close(ui: PaneUI)
		open = nil
		done(ui)
	end
	local p = t.proposal
	local q = t.ask
	local nfiles = if p then #(p.files or {}) else 0
	local title = if op == "reply" then "Reply and unblock" elseif op == "answer" then text(q and q.decision)
		elseif op == "approve" then (if nfiles == 1 then "Approve this edit?" elseif nfiles == 2 then "Approve both edits?" else `Approve all {nfiles} edits?`)
		else "Reject this proposal?"
	local veil = kit.el(box, "veil", "div", { class = "rhp-veil" })
	local dlg = kit.el(veil, "decide", "div", { class = "rhp-dialog rhq-dialog", role = "dialog", ["aria-modal"] = "true", ["aria-label"] = title, keys = { escape = "cancel" }, on = {
		shortcut = function(ui: PaneUI, _ev: PaneEvent)
			close(ui)
		end,
	} })
	local d = drafts[id] or { text = "" }
	local files = if p then table.concat(p.files or {}, " and ") else ""
	local stale = if op == "reply" or op == "answer" then staleOf(n, d) else nil
	-- what send button sends, or nil while it can't
	local function payload(): any
		if op == "reply" then
			return if trim(d.text) ~= "" then { text = d.text, ask = d.asks } else nil
		elseif op == "answer" then
			local o = if d.pick and d.pick > 0 and q and q.options[d.pick] then q.options[d.pick] else nil
			return if o then { text = o.answer, ask = d.asks } elseif d.pick == 0 and trim(d.text) ~= "" then { text = d.text, ask = d.asks } else nil
		elseif op == "reject" then
			return if trim(d.text) ~= "" then { text = d.text, digest = open.digest } else nil
		end
		return { digest = open.digest }
	end
	local function go(ui: PaneUI, key: string)
		local body = payload()
		if busy or stale or not body then
			return
		end
		sending[id] = n.rev
		open = nil
		c.send(ui, key, if op == "answer" then "reply" else op, id, body)
		done(ui)
	end
	local function setText(ui: PaneUI, ev: PaneEvent)
		local was = drafts[id] or { text = "", asks = t.asks }
		local blank = trim(was.text) == ""
		was.text, was.caret = ev.value, ev.caret
		drafts[id] = was
		d = was
		if blank ~= (trim(ev.value) == "") then
			c.render(ui) -- the send button follows: no draw per key otherwise
		end
	end
	kit.el(dlg, "title", "h2", { class = "rhp-dialog-title", text = title })
	if op == "approve" or op == "reject" then
		kit.el(dlg, "files", "div", { class = "rhq-mono", text = files })
	end
	local lead = if op == "reply" then text(n.row.item.why)
		elseif op == "approve" then `Apply the reviewed changes together: the whole patch ({text(p.patch)}), not only what the preview shows.`
		elseif op == "reject" then "Drop the proposal and tell the agent what to change."
		else ""
	if lead ~= "" then
		kit.el(dlg, "lead", "p", { class = "rhq-text", text = lead })
	end
	if op == "answer" and q then
		local list = kit.el(dlg, "options", "div", { class = "rhq-options", role = "radiogroup", tabindex = "-1", ["aria-label"] = text(q.decision) })
		local function option(key: any, n2: number, label: string, what: string)
			local on = d.pick == n2
			local b = kit.el(list, key, "button", { class = "rhq-option", type = "button", role = "radio", ["aria-checked"] = if on then "true" else "false", on = {
				click = function(ui: PaneUI, _ev: PaneEvent)
					local was = drafts[id] or { text = "", asks = t.asks }
					was.pick = n2
					drafts[id] = was
					c.render(ui)
					if n2 == 0 then
						ui.focus(`{dlg.key}/other`)
					end
				end,
			} })
			kit.el(b, "dot", "span", { class = "rhq-radio", ["aria-hidden"] = "true" })
			local txt = kit.el(b, "t", "span", { class = "rhq-option-text" })
			kit.el(txt, "answer", "span", { class = "rhq-option-answer", text = label })
			kit.el(txt, "what", "span", { class = "rhq-quiet", text = what })
		end
		for i, o in (if type(q.options) == "table" then q.options else {}) do
			local rec = o.answer == q.recommended
			option(i, i, text(o.answer), (if rec then "Recommended. " else "") .. text(o.consequence))
		end
		option("else", 0, "Something else", "Describe a different answer.")
		if d.pick == 0 then
			kit.el(dlg, "other", "textarea", { class = "rhi-input", rows = 3, placeholder = "Your answer…", ["aria-label"] = "Your answer", value = d.text, disabled = busy,
				keys = { ["cmd+enter"] = "go" }, on = { input = setText, shortcut = function(ui: PaneUI, ev: PaneEvent)
					go(ui, ev.key)
				end } })
		end
		if text(q.why) ~= "" or text(q.context) ~= "" then
			kit.el(dlg, "context", "p", { class = "rhq-quiet", text = trim(`{text(q.why)} {text(q.context)}`) })
		end
	elseif op == "reply" or op == "reject" then
		kit.el(dlg, "field", "textarea", { class = "rhi-input", rows = 4, placeholder = if op == "reply" then "Instructions for the next agent…" else "Reason for rejecting…",
			["aria-label"] = if op == "reply" then "Your reply" else "Reason for rejecting", value = d.text, disabled = busy, keys = { ["cmd+enter"] = "go" }, on = {
				input = setText,
				shortcut = function(ui: PaneUI, ev: PaneEvent)
					go(ui, ev.key)
				end,
			} })
	end
	if stale then
		local s = kit.el(dlg, "stale", "div", { class = "rhd-notice", role = "alert", ["data-tone"] = "warning" })
		kit.el(s, "text", "span", { class = "rhd-notice-text", text = stale })
		kit.button(s, "rebind", { class = "rhd-button", on = {
			click = function(ui: PaneUI, _ev: PaneEvent)
				local was = drafts[id] or { text = "" }
				was.asks = t.asks
				drafts[id] = was
				c.render(ui)
			end,
		} }, nil, "Use this draft for the new question")
	end
	local acts = kit.el(dlg, "actions", "div", { class = "rhp-actions" })
	kit.button(acts, "cancel", { class = "rhd-button", on = {
		click = function(ui: PaneUI, _ev: PaneEvent)
			close(ui)
		end,
	} }, nil, "Cancel")
	local label = if op == "reply" or op == "answer" then (if op == "reply" then "Reply and unblock" else "Answer and unblock")
		elseif op == "reject" then "Reject proposal"
		else (if #(p.files or {}) == 2 then "Approve both" elseif #(p.files or {}) == 1 then "Approve" else "Approve all")
	local ready = payload() ~= nil
	kit.button(acts, "go", { class = "rhd-button", ["data-variant"] = if op == "reject" then "danger" else "primary", disabled = busy or stale ~= nil or not ready,
		title = if stale then stale elseif not ready then (if op == "answer" then "Pick an answer or write one" else "Type it first") else "⌘↵", on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				go(ui, ev.key)
			end,
		} }, nil, label)
end

function Decide.isOpen(): boolean
	return open ~= nil
end

return Decide
