--!strict
-- The inspector's Publication: the summary (Publication.summary) and the editor its Edit opens (Publication.open, drawn by
-- Publication.dialog), from the detail's publication (src/publish/publication.js words it and picks whose choices Edit
-- changes). The editor shows Integration only for a parent, Auto-merge only for a merge request, Epic branch only for an
-- epic; Save sends what differs from the issue's own choices (every shown one while editor.unfinished says a save stopped
-- partway, so saving again finishes it): publication "<dir>\n<id>\n<seq>\n<digest>\n<JSON>", each
-- value or "inherit", checked again by tern/host/project.luau and `roundhouse issue <id> publication`. The host's word
-- (model issues.publication { seq, state, error }) closes it on done, else keeps the draft with the reason. open's done
-- (ui, saved) hands back to a caller (a Run dialog) without touching its own draft; a reload keeps the open editor.
local kit = tern.kit
local json = require("json")

local P = {}
local open: any, saving: any, failed: string?, returned: any, at, focusOpen, seq = nil, nil, nil, nil, "", false, 0
local NAMES = { integration = "Integration", publish = "Publish", autoMerge = "Auto-merge" }
local CHOICES = { integration = { "issue", "epic" }, publish = { "merge", "merge-request" }, autoMerge = { "off", "on" } }

-- A field's choice id from the detail's value: autoMerge's booleans as off/on, "inherit" for none.
local function idOf(k: string, v: any): string
	return if v == nil then "inherit" elseif k == "autoMerge" then (if v == true then "on" else "off") else tostring(v)
end
local function label(k: string, id: string): string
	return if k == "autoMerge" then (if id == "on" then "On" else "Off") else id
end
local function inherit(o: any, k: string): any
	return if type(o.editor.inherit) == "table" then o.editor.inherit[k] else nil
end
local function own(o: any): any
	return if type(o.editor.own) == "table" then o.editor.own else {}
end
local function value(o: any, k: string): string
	local d = o.draft[k]
	return if d ~= "inherit" then d else idOf(k, inherit(o, k))
end
local function trim(s: string): string
	return string.match(s, "^%s*(.-)%s*$") or ""
end

local function shown(o: any): any
	local parent = o.editor.parent == true
	return { integration = parent or own(o).integration ~= nil, publish = true, autoMerge = value(o, "publish") == "merge-request",
		branch = parent and value(o, "integration") == "epic" }
end

local function changes(o: any): any
	local out = {}
	local finish = type(o.editor.unfinished) == "string"
	for k, on in shown(o) do
		local d = if k == "branch" then (if trim(o.draft.branch) == "" then "inherit" else trim(o.draft.branch)) else o.draft[k]
		if on and (finish or d ~= (if k == "branch" then (own(o).branch or "inherit") else idOf(k, own(o)[k]))) then
			out[k] = if k == "autoMerge" and d ~= "inherit" then tostring(d == "on") else d
		end
	end
	return out
end

function P.saved(): any
	return if open then { dir = open.dir, editor = open.editor, draft = open.draft } else nil
end

function P.isOpen(): boolean
	return open ~= nil
end

function P.restore(t: any)
	if type(t) == "table" and type(t.dir) == "string" and type(t.editor) == "table" and type(t.editor.id) == "string" and type(t.draft) == "table" then
		open = { dir = t.dir, editor = t.editor, draft = {} }
		for _, k in { "integration", "publish", "autoMerge", "branch" } do
			open.draft[k] = if type(t.draft[k]) == "string" then t.draft[k] elseif k == "branch" then "" else "inherit"
		end
	end
end

-- spec: { dir, editor (the detail's), back (the key focus returns to), done ((ui, saved): optional) }
function P.open(_ui: PaneUI, spec: any)
	open = { dir = spec.dir, editor = spec.editor, draft = {}, back = spec.back, done = spec.done }
	for _, k in { "integration", "publish", "autoMerge" } do
		open.draft[k] = idOf(k, own(open)[k])
	end
	open.draft.branch = own(open).branch or ""
	failed, focusOpen = nil, true
end

-- The host's word on the Save on its way, by seq; a newer model without one means it was refused before it ran.
function P.settle(rev: number, st: any)
	if not saving then
		return
	elseif type(st) == "table" and st.seq == saving.seq then
		if st.state == "done" then
			returned = open and { back = open.back, done = open.done, saved = true }
			open, saving = nil, nil
		elseif st.state ~= "busy" then
			saving, failed = nil, if type(st.error) == "string" then st.error else "Not saved"
		end
	elseif saving.rev ~= rev then
		saving, failed = nil, "Not saved: the issues changed before it was sent. Check and save again"
	end
end

-- After a render: a new editor's fields take focus; a closed one hands focus and control back.
function P.after(ui: PaneUI)
	if focusOpen and open then
		ui.focus(`{at}/fields`)
	end
	focusOpen = false
	local r = returned
	returned = nil
	if r and r.back then
		ui.focus(r.back)
	end
	if r and r.done then
		r.done(ui, r.saved)
	end
end

-- s: { dir, issue, pub (the detail's publication), render, edit ((ui, key): optional, else this editor) }
function P.summary(parent: any, s: any)
	local p = s.pub
	if type(p) ~= "table" then
		return
	end
	local box = kit.el(parent, "publication", "section", { class = "rhq-pub", ["aria-label"] = "Publication" })
	local h = kit.el(box, "h", "div", { class = "rhq-pub-h" })
	kit.el(h, "t", "span", { class = "rhq-pub-title", text = "Publication" })
	if type(p.source) == "string" then
		kit.el(h, "source", "span", { class = "rhq-quiet rhq-pub-source", text = p.source })
	end
	if type(p.editor) == "table" then
		kit.button(h, "edit", { class = "rhq-link rhq-pub-edit", ["aria-haspopup"] = "dialog", title = `Edit {p.editor.title}'s publication`, on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				if s.edit then
					s.edit(ui, ev.key)
				else
					P.open(ui, { dir = s.dir, editor = p.editor, back = ev.key })
				end
				s.render(ui)
			end,
		} }, nil, "Edit")
	end
	if type(p.editor) == "table" and type(p.editor.unfinished) == "string" then
		kit.el(box, "unfinished", "div", { class = "rhq-pub-problem", text = p.editor.unfinished })
	end
	for _, f in { { "error", "rhq-pub-problem" }, { "problem", "rhq-pub-problem" }, { "path", "rhq-mono rhq-pub-path" }, { "line", "rhq-quiet" } } do
		if type(p[f[1]]) == "string" and not (f[1] ~= "error" and f[1] ~= "problem" and p.problem) then
			kit.el(box, f[1], "div", { class = f[2], text = if f[1] == "error" then `Can't read the publication: {p.error}` else p[f[1]] })
		end
	end
end

-- c: { dir (the block's project: an editor for another closes), rev, render, send }
function P.dialog(box: any, c: any)
	if not open then
		return
	elseif open.dir ~= c.dir then
		open, saving = nil, nil
		return
	end
	local o, busy = open, saving ~= nil
	local want = changes(o)
	local none = next(want) == nil
	local veil = kit.el(box, "pubveil", "div", { class = "rhp-veil" })
	local dlg = kit.el(veil, "publication", "div", { class = "rhp-dialog rhq-dialog rhq-pub-dialog", role = "dialog", ["aria-modal"] = "true", ["aria-label"] = "Publication",
		keys = { escape = "cancel" }, on = {
			shortcut = function(ui: PaneUI, _ev: PaneEvent)
				if not busy then
					returned, open, failed = { back = o.back, done = o.done, saved = false }, nil, nil
					c.render(ui)
				end
			end,
		} })
	at = dlg.key
	kit.el(dlg, "title", "h2", { class = "rhp-dialog-title", text = "Publication" })
	kit.el(dlg, "what", "div", { class = "rhq-pub-what", text = tostring(o.editor.title) })
	local on = shown(o)
	local fields = kit.el(dlg, "fields", "div", { class = "rhp-fields", tabindex = "-1" })
	for _, k in { "integration", "publish", "autoMerge" } do
		if on[k] then
			local opts = { { id = "inherit", label = `Inherit ({label(k, idOf(k, inherit(o, k)))})` } }
			for _, v in CHOICES[k] do
				table.insert(opts, { id = v, label = label(k, v) })
			end
			local row = kit.el(fields, k, "div", { class = "rhp-field" })
			kit.el(row, "name", "span", { class = "rhp-field-name", text = NAMES[k] })
			kit.select(row, "pick", { class = "rhp-select", ["aria-label"] = NAMES[k], disabled = busy }, opts, o.draft[k], function(ui: PaneUI, id: string)
				o.draft[k], failed = id, nil
				c.render(ui)
			end)
		end
	end
	if on.branch then
		local row = kit.el(fields, "branch", "div", { class = "rhq-pub-branch" })
		kit.el(row, "name", "span", { class = "rhp-field-name", text = "Epic branch" })
		kit.field(row, "input", { class = "rhf-input rhq-mono", value = o.draft.branch, ["aria-label"] = "Epic branch", disabled = busy, placeholder = inherit(o, "branch") or "", on = {
			input = function(ui: PaneUI, ev: PaneEvent)
				o.draft.branch, failed = ev.value, nil
				c.render(ui)
			end,
		} })
	end
	local mr = if on.autoMerge then "Merge request → " else ""
	kit.el(dlg, "path", "div", { class = "rhq-quiet", text = `{if on.branch then "Epic branch" else "Issue branches"} → {mr}main` })
	kit.el(dlg, "note", "div", { class = "rhq-quiet", text = "Applies to future Runs and continuous work. Active Runs keep their plan." })
	if failed then
		kit.el(dlg, "error", "div", { class = "rhi-error", role = "alert", text = failed })
	end
	local acts = kit.el(dlg, "actions", "div", { class = "rhp-actions" })
	kit.button(acts, "cancel", { class = "rhd-button", disabled = busy, on = {
		click = function(ui: PaneUI, _ev: PaneEvent)
			returned, open, failed = { back = o.back, done = o.done, saved = false }, nil, nil
			c.render(ui)
		end,
	} }, nil, "Cancel")
	kit.button(acts, "save", { class = "rhd-button", ["data-variant"] = "primary", disabled = busy or none, ["aria-busy"] = if busy then "true" else nil,
		title = if none then "Nothing changed" else nil, on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				if not (saving or none) then
					seq += 1
					saving, failed = { seq = seq, rev = c.rev }, nil
					c.send(ui, ev.key, "publication", `{o.dir}\n{o.editor.id}\n{seq}\n{o.editor.rev}\n{json.encode(want)}`)
					c.render(ui)
				end
			end,
		} }, nil, if busy then "Saving…" else "Save")
end

return P
