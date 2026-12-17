--!strict
-- The Project block's Discuss: an issue's context and your question, sent to one of the project's interactive omp
-- conversations (its Dojo), only when you press Send. The inspector's head draws the button (Discuss.button); the
-- block's frame (main.luau) draws the dialog over the block (Discuss.dialog) from the model's `dojo`: { agents (the
-- project's conversations: towerView's dojo, { pane, cwd, state }), send (the host half's word on the last Send: { seq,
-- issue, pane, state = "busy" | "sent" | "failed", error }) }.
-- The dialog: the exact destination (the one conversation, preselected; several, a choice you must make; none, Open Dojo
-- to start one), the qualified reference, the title and status, the context it sends (what to read with kata, not the
-- thread) and your question. Send is pressable only with a question, a chosen conversation still listed and idle, and
-- nothing on its way; one Send at a time, whatever the clicks. Sent closes the dialog and drops the draft; a refusal or
-- failure keeps both, the reason under them. Copy reference copies the qualified reference, with or without a
-- conversation. Opening, choosing and Cancel (or Escape) send nothing; one while a Send waits for Tern's window withdraws
-- it. Drafts are this pane's, by project and issue, kept across a reload (Discuss.saved). It sends data the host half
-- checks (tern/host/project.luau):
-- - discuss "<dir>\n<id>\n<seq>\n<pane>\n<message>": Send; discuss-cancel "<dir>\n<id>\n<seq>": withdraw that Send;
-- - copy-ref "<dir>\n<id>": Copy reference; dojo "<dir>": Open Dojo.
local kit = tern.kit

local Discuss = {}

local drafts: { [string]: any } = {} -- by dir .. "\n" .. id: { text, caret, pane (the conversation chosen) }
local open: any = nil -- the dialog: { dir, id, ref, title, status, why, back (the key focus goes back to) }
local at = "" -- the dialog's key, as last drawn
local sending: { [string]: any } = {} -- by dir\nid: { seq, rev } of the Send on its way, until the host half's word on it
local seq = 0

local STATES = { idle = "idle", working = "working", waiting_input = "waiting for input" }

local function trim(s: string): string
	return string.match(s, "^%s*(.-)%s*$") or ""
end

local function folder(path: string): string
	return string.match(path, "([^/\\]+)[/\\]*$") or path
end

function Discuss.saved(): any
	local out = {}
	for k, d in drafts do
		if trim(d.text) ~= "" or d.pane then
			out[k] = { text = d.text, caret = d.caret, pane = d.pane }
		end
	end
	return out
end

function Discuss.restore(t: any)
	for k, d in (if type(t) == "table" then t else {}) do
		if type(k) == "string" and type(d) == "table" and type(d.text) == "string" then
			drafts[k] = { text = d.text, caret = if type(d.caret) == "number" then d.caret else nil, pane = if type(d.pane) == "number" then d.pane else nil }
		end
	end
end

-- After each model: the host half's word on a Send replaces what this pane waits for; a newer model with no word on it
-- (the host refused it before it ran) ends the wait, the draft kept.
function Discuss.settle(rev: number, dojo: any)
	local send = if type(dojo) == "table" and type(dojo.send) == "table" then dojo.send else nil
	for k, w in table.clone(sending) do
		if send and send.seq == w.seq then
			if send.state == "sent" then
				drafts[k], sending[k] = nil, nil
				if open and `{open.dir}\n{open.id}` == k then
					open = nil
				end
			elseif send.state ~= "busy" then
				sending[k] = nil
			end
		elseif w.rev ~= rev then
			sending[k] = nil
		end
	end
end

-- The context a Send leads with: the reference, title, status and reason, and where to read the rest.
local function context(o: any): string
	local lines = { `Let's discuss {o.ref}: {o.title}`, `Status: {o.status}` }
	if o.why ~= "" then
		table.insert(lines, `Why: {o.why}`)
	end
	table.insert(lines, `Read the current issue with: kata show {o.ref}`)
	return table.concat(lines, "\n")
end

-- The Discuss button, into parent. s: { dir, id, ref, title, status, why (a short reason, or ""), render (ui) }.
function Discuss.button(parent: any, s: any)
	kit.button(parent, "discuss", { class = "rhd-button rhq-discuss", ["aria-haspopup"] = "dialog", title = `Discuss {s.ref} with an omp conversation in Dojo`, on = {
		click = function(ui: PaneUI, ev: PaneEvent)
			open = { dir = s.dir, id = s.id, ref = s.ref, title = s.title, status = s.status, why = s.why, back = ev.key }
			drafts[`{s.dir}\n{s.id}`] = drafts[`{s.dir}\n{s.id}`] or { text = "" }
			s.render(ui)
			ui.focus(`{at}/field`)
		end,
	} }, "message", "Discuss")
end

-- The open dialog over the block, into box. c: { dir (the project the block shows), project (its name), dojo (the
-- model's), rev, render (ui), send (ui, key, ev, value) }. A dialog for another project than the block shows now closes.
function Discuss.dialog(box: any, c: any)
	if not open then
		return
	elseif open.dir ~= c.dir then
		open = nil
		return
	end
	local o = open
	local k = `{o.dir}\n{o.id}`
	local d = drafts[k] or { text = "" }
	drafts[k] = d
	local dojo = if type(c.dojo) == "table" then c.dojo else {}
	local agents = if type(dojo.agents) == "table" then dojo.agents else {}
	local send = if type(dojo.send) == "table" and dojo.send.issue == o.id then dojo.send else nil
	local busy = sending[k] ~= nil
	local function close(ui: PaneUI)
		local w = sending[k]
		if w then -- a Send still waiting for the window: withdraw it
			c.send(ui, o.back, "discuss-cancel", `{o.dir}\n{o.id}\n{w.seq}`)
		end
		open = nil
		c.render(ui)
		ui.focus(o.back)
	end
	-- the conversation it goes to: the one chosen while it's still listed, else the only one listed when none was chosen;
	-- a chosen one that's gone is never swapped for another without a new choice
	local to = if #agents == 1 and not d.pane then agents[1] else nil
	for _, a in agents do
		if d.pane == a.pane then
			to = a
		end
	end
	local choose = #agents > 1 or (#agents == 1 and not to)
	local why: string? = nil -- why Send can't go now
	if #agents == 0 then
		why = "No conversation to send it to"
	elseif not to then
		why = if d.pane then "That conversation is gone: choose another" else "Choose a conversation"
	elseif to.state ~= "idle" then
		why = if to.state == "working" then "That conversation is working: send once its turn ends" else "That conversation is waiting for an answer in its tab"
	elseif trim(d.text) == "" then
		why = "Type your question first"
	end
	local message = `{context(o)}\n\n{trim(d.text)}`
	local function go(ui: PaneUI, key: string)
		if busy or why or not to then
			return
		end
		seq += 1
		sending[k] = { seq = seq, rev = c.rev }
		c.send(ui, key, "discuss", `{o.dir}\n{o.id}\n{seq}\n{to.pane}\n{message}`)
		c.render(ui)
	end

	local veil = kit.el(box, "veil", "div", { class = "rhp-veil" })
	local dlg = kit.el(veil, "discuss", "div", { class = "rhp-dialog rhq-dialog", role = "dialog", ["aria-modal"] = "true", ["aria-label"] = "Discuss in Dojo", keys = { escape = "cancel" }, on = {
		shortcut = function(ui: PaneUI, _ev: PaneEvent)
			close(ui)
		end,
	} })
	at = dlg.key
	kit.el(dlg, "title", "h2", { class = "rhp-dialog-title", text = "Discuss in Dojo" })
	kit.el(dlg, "ref", "div", { class = "rhq-mono", text = o.ref })
	kit.el(dlg, "what", "p", { class = "rhq-text", text = `{o.title} · {o.status}` })
	-- where it goes
	if #agents == 0 then
		local n = kit.el(dlg, "none", "div", { class = "rhd-notice", role = "status" })
		kit.el(n, "text", "span", { class = "rhd-notice-text", text = `No omp conversation is open in {c.project}'s checkout. Open Dojo starts one beside this project; Copy reference copies {o.ref} to paste anywhere.` })
		kit.button(n, "dojo", { class = "rhd-button", on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				c.send(ui, ev.key, "dojo", o.dir)
			end,
		} }, nil, "Open Dojo")
	elseif not choose then
		kit.el(dlg, "to", "div", { class = "rhq-quiet", title = to.cwd, text = `To omp in {folder(to.cwd)} · {STATES[to.state] or to.state} · pane {to.pane}` })
	else
		kit.el(dlg, "to-h", "div", { class = "rhq-quiet", text = if #agents == 1 then `The conversation you chose is gone: choose this one to send it here`
			else `{#agents} conversations are open in {c.project}'s checkout: choose one` })
		local list = kit.el(dlg, "to", "div", { class = "rhq-options", role = "radiogroup", tabindex = "-1", ["aria-label"] = "Send to" })
		for _, a in agents do
			local on = d.pane == a.pane
			local b = kit.el(list, a.pane, "button", { class = "rhq-option", type = "button", role = "radio", ["aria-checked"] = if on then "true" else "false", disabled = busy, on = {
				click = function(ui: PaneUI, _ev: PaneEvent)
					d.pane = a.pane
					c.render(ui)
				end,
			} })
			kit.el(b, "dot", "span", { class = "rhq-radio", ["aria-hidden"] = "true" })
			local t = kit.el(b, "t", "span", { class = "rhq-option-text" })
			kit.el(t, "answer", "span", { class = "rhq-option-answer", text = `omp in {folder(a.cwd)}` })
			kit.el(t, "what", "span", { class = "rhq-quiet", text = `{a.cwd} · {STATES[a.state] or a.state} · pane {a.pane}` })
		end
	end
	kit.el(dlg, "context", "div", { class = "rhq-quiet rhq-context", ["aria-label"] = "Sent before your question", text = context(o) })
	kit.el(dlg, "field", "textarea", { class = "rhi-input", rows = 4, placeholder = "What do you recommend for this issue?", ["aria-label"] = "Your question",
		value = d.text, disabled = busy, keys = { ["cmd+enter"] = "go" }, on = {
			input = function(ui: PaneUI, ev: PaneEvent)
				local blank = trim(d.text) == ""
				d.text, d.caret = ev.value, ev.caret
				if blank ~= (trim(ev.value) == "") then
					c.render(ui) -- Send follows: no draw per key otherwise
				end
			end,
			shortcut = function(ui: PaneUI, ev: PaneEvent)
				go(ui, ev.key)
			end,
		} })
	if why and #agents > 0 and trim(d.text) ~= "" then
		kit.el(dlg, "why", "div", { class = "rhq-quiet", role = "status", text = why })
	end
	if send and send.state == "failed" and not busy then
		kit.el(dlg, "error", "div", { class = "rhi-error", role = "alert", text = if type(send.error) == "string" then send.error else "Not sent" })
	end
	kit.el(dlg, "note", "div", { class = "rhq-quiet", text = "Nothing is sent until you press Send." })
	local acts = kit.el(dlg, "actions", "div", { class = "rhp-actions" })
	kit.button(acts, "copy", { class = "rhd-button rhq-copy", on = {
		click = function(ui: PaneUI, ev: PaneEvent)
			c.send(ui, ev.key, "copy-ref", `{o.dir}\n{o.id}`)
		end,
	} }, nil, "Copy reference")
	kit.button(acts, "cancel", { class = "rhd-button", on = {
		click = function(ui: PaneUI, _ev: PaneEvent)
			close(ui)
		end,
	} }, nil, "Cancel")
	kit.button(acts, "go", { class = "rhd-button", ["data-variant"] = "primary", disabled = busy or why ~= nil, ["aria-busy"] = if busy then "true" else nil,
		title = if busy then "Sending…" else why or "⌘↵", on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				go(ui, ev.key)
			end,
		} }, nil, if busy then "Sending…" else "Send")
end

return Discuss
