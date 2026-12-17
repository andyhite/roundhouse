--!strict
-- The capacity boost both blocks draw: the Queue's offer (cta) and its sheet (draw): Add sends { dir, seq, mode, expect, plan, owner }
-- for exactly that offer; the host's word (Shell.boost) closes it or keeps it with why.
local kit = tern.kit
local B = {}
local s: any, seq, at, home, refocus = nil, 0, "", "", nil :: string?
local drawn: { [string]: boolean } = {} -- the keys of the buttons that open the sheet, as drawn since the last After
local MODES = { { "batch", "This batch" }, { "keep", "Keep slots" } }

local function slots(n: number): string
	return `{n} slot{if n == 1 then "" else "s"}`
end

local function el(parent: any, key: any, tag: string, class: string, text: string?, more: any?): any
	local a: any = { class = class, text = text }
	for k, v in more or {} do
		a[k] = v
	end
	return kit.el(parent, key, tag, a)
end

-- Opens dir's sheet; focus returns to back, or to fall if the offer takes it along.
function B.open(ui: PaneUI, dir: string, back: string, fall: string, render: (PaneUI) -> ())
	s, home = { dir = dir, back = back, mode = "batch" }, fall
	render(ui)
	ui.focus(at)
end

function B.dir(): string?
	return if s then s.dir else nil
end

function B.reset()
	s, refocus = nil, nil
end

-- A button that opens the sheet is drawn at key.
function B.opener(key: string)
	drawn[key] = true
end

-- A sheet closed gives focus back, to the button that opened it only while it's drawn: its page may have gone meanwhile.
function B.after(ui: PaneUI)
	if refocus and (drawn[refocus] or refocus == home) then
		ui.focus(refocus)
	end
	refocus = nil
	drawn = {}
end

-- The Queue's offer with its button (open), else the batch's note.
function B.cta(parent: any, boost: any, batch: any, open: (PaneUI, string) -> ())
	local box = el(parent, "boost", "div", "rhq-boost", nil, { role = "group", ["aria-label"] = "Capacity" })
	local t = el(box, "t", "div", "rhq-boost-t")
	el(t, "lead", "span", "rhq-boost-lead", if boost then `{boost.add} more issue{if boost.add == 1 then "" else "s"} can start now` else `{slots(batch.count)} for this batch`)
	el(t, "sub", "span", "rhq-quiet", if boost then `All {boost.from} slots are busy.` else `Back to {batch.slots or "the normal limit"} when these issues finish or block.`)
	if boost then
		B.opener(kit.button(box, "add", { class = "rhd-button", ["aria-haspopup"] = "dialog", on = { click = function(ui: PaneUI, ev: PaneEvent)
			open(ui, ev.key)
		end } }, nil, `Add {slots(boost.add)}…`).key)
	end
end

-- The sheet. c: { dir, name, offer, word, named (the title names the project), render, send }.
function B.draw(box: any, c: any)
	local me = s
	if not me then
		return
	end
	local w, offer = c.word, c.offer
	if me.wait and w and w.seq == me.wait then
		if w.state == "done" then
			refocus, s = if offer then me.back else home, nil
			return
		elseif w.state == "failed" then
			me.wait, me.err = nil, w.error or "Nothing added"
		end
	end
	offer = offer or (if me.wait then me.offer else nil) -- on its way: the plan it was sent for
	if me.dir ~= c.dir or not offer then
		s, refocus = nil, if offer then nil else home -- another project's, or no offer now: closed
		return
	end
	me.offer = offer
	local busy = me.wait ~= nil
	local title = `Add {slots(offer.add)}{if c.named then ` to {c.name}` else ""}?`
	local function close(ui: PaneUI)
		if not busy then
			s, refocus = nil, me.back
			c.render(ui)
		end
	end
	local dl = el(el(box, "boostveil", "div", "rhx-veil"), "boost", "div", "rhx-sheet", nil, { role = "dialog", ["aria-modal"] = "true", ["aria-label"] = title,
		tabindex = "-1", keys = { escape = "cancel" }, on = { shortcut = function(ui: PaneUI, _ev: PaneEvent)
			close(ui)
		end } })
	at = dl.key
	el(dl, "title", "h2", "rhx-title", title)
	local cap = el(dl, "cap", "div", "rhx-cap")
	local t = el(cap, "t", "div", "rhx-cap-t")
	el(t, "n", "div", "rhx-cap-n", `{offer.from} → {offer.to} slots`)
	el(t, "of", "div", "rhx-quiet", `{c.name} · Project loop`)
	local marks = el(cap, "marks", "span", "rhx-marks", nil, { ["aria-hidden"] = "true" })
	for n = 1, math.min(offer.to, 24) do
		kit.el(marks, n, "i", {})
	end
	el(dl, "together", "h3", "rhx-h", "Can start together")
	local list = el(dl, "starts", "ul", "rhx-list")
	for i, x in offer.starts do
		local row = el(list, i, "li", "rhx-row")
		el(row, "title", "span", "rhx-row-t", x.title)
		el(row, "role", "span", "rhx-quiet", x.role)
	end
	for i, x in offer.waits do
		el(dl, `wait{i}`, "p", "rhx-quiet", x.text, { title = x.why })
	end
	local group = el(dl, "modes", "div", "rhx-modes", nil, { role = "radiogroup", ["aria-label"] = "How to add slots" })
	for _, m in MODES do
		local b = el(group, m[1], "button", "rhx-mode", nil, { type = "button", role = "radio", ["aria-checked"] = if me.mode == m[1] then "true" else "false", disabled = busy,
			on = { click = function(ui: PaneUI, _ev: PaneEvent)
				me.mode = m[1]
				c.render(ui)
			end } })
		el(b, "mark", "span", "rhx-radio", nil, { ["aria-hidden"] = "true" })
		local x = el(b, "text", "span", "rhx-mode-text")
		el(x, "label", "span", "rhx-strong", m[2])
		el(x, "what", "span", "rhx-quiet", if m[1] == "batch"
			then `Each extra slot follows one issue through review and merge. It retires when the issue finishes or blocks. The normal limit stays at {offer.from}.`
			else `Set the normal limit to {offer.to}. New issues can use these slots, even after a restart.`)
	end
	el(dl, "note", "p", "rhx-quiet", "More workers can increase spend. Budgets and verification limits still apply.")
	if me.err then
		el(dl, "error", "div", "rhi-error", me.err, { role = "alert" })
	end
	local acts = el(dl, "actions", "div", "rhx-actions")
	kit.button(acts, "cancel", { class = "rhd-button", disabled = busy, on = { click = function(ui: PaneUI, _ev: PaneEvent)
		close(ui)
	end } }, nil, "Cancel")
	kit.button(acts, "go", { class = "rhd-button", ["data-variant"] = "primary", disabled = busy, ["aria-busy"] = if busy then "true" else nil, on = { click = function(ui: PaneUI, ev: PaneEvent)
		if not busy then
			seq += 1
			me.wait, me.err = seq, nil
			c.send(ui, ev.key, { dir = me.dir, seq = seq, mode = me.mode, expect = offer.expect, plan = offer.plan, owner = offer.owner })
			c.render(ui)
		end
	end } }, nil, if busy then "Adding…" else `Add {slots(offer.add)}`)
end

return B
