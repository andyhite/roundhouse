--!strict
-- An issue's labels, attachments and actions, drawn with tern.kit for the Project block's inspector
-- (tern/ui/project/inspector.luau). It reads nothing and runs nothing: what it draws is the issues view's row and the
-- host half's detail (`roundhouse issue <id> --json`, bounded), and what it sends is data the host half checks (the
-- host's issueEvent):
-- - label "<dir>\n<id>\n<seq>\n<add|rm>\n<name>": a chip's remove control, or Add label's ↵/Add (the suggestion
--   highlighted with ↑/↓, else what's typed); a locked label (LOCKED) has no remove control, and typing one is refused
--   with its reason; the field closes once the host half says that seq added it;
-- - labels "<dir>": the project's label names, asked for as Add label opens;
-- - issue-act "<dir>\n<id>\n<act>[\n<arg>]": Show tab (while a session runs on it), Evidence (when it has a folder),
--   Open issue, and an attachment's row (arg: its id).
-- A closed issue's labels and their controls are disabled, their tooltip saying why. Add label's draft lives here per
-- issue, so polling never touches what's typed.
local kit = tern.kit

local Sheet = {}

-- The labels roundhouse sets itself (src/issues/issue.js's LOCKED_LABELS): no remove control, and typing one is refused.
Sheet.LOCKED = {
	acceptance = "acceptance marks an acceptance criterion of its parent: planning sets it",
	source = "source marks a tracker ticket's mirror: the sync sets it",
}
Sheet.SHUT = "This issue is closed"

local adds: { [string]: any } = {} -- each issue's open Add label field: { text, hi (the suggestion highlighted) }
local sent: { [string]: any } = {} -- each issue's last label change sent: { label = seq, labelOp }
local seq = 0

local function trim(s: string): string
	return string.match(s, "^%s*(.-)%s*$") or ""
end

local function text(s: any): string
	return if type(s) == "string" or type(s) == "number" then tostring(s) else ""
end

-- The labels Add label offers for what's typed: the project's, not on the issue yet and not locked, whose name holds the
-- text (any case); six at the most.
local function suggest(names: { string }?, have: { [string]: boolean }, typed: string): { string }
	local q, out = string.lower(trim(typed)), {}
	for _, name in names or {} do
		if not have[name] and not Sheet.LOCKED[name] and (q == "" or string.find(string.lower(name), q, 1, true)) then
			table.insert(out, name)
			if #out == 6 then
				break
			end
		end
	end
	return out
end

-- The send of an issue's own events: "<dir>\n<id>\n<rest>".
local function sender(s: any): (PaneUI, string, string, string) -> ()
	return function(ui: PaneUI, key: string, ev: string, rest: string)
		s.send(ui, key, ev, `{s.dir}\n{s.row.issue}\n{rest}`)
	end
end

-- The issue's labels into parent: a chip each (a remove control on all but a locked one), then Add label or its open
-- field and the suggestions. s: the inspector's, its detail read.
function Sheet.labels(parent: any, s: any)
	local r, d = s.row, s.detail
	local k = s.dir .. "\n" .. r.issue
	local v = d.data
	local shut = if r.closed then Sheet.SHUT else nil
	local was = sent[k] or {}
	sent[k] = was
	local send = sender(s)
	-- what the host half says of what was sent: an added label's field closes
	if d.label and d.label.seq == was.label and d.label.state == "done" then
		if was.labelOp == "add" then
			adds[k] = nil
		end
		was.label = nil
	end
	local have = {}
	local labels = kit.el(parent, "labels", "div", { class = "rhi-labels", role = "group", ["aria-label"] = "Labels" })
	kit.el(labels, "head", "span", { class = "rhd-fact-label", text = "Labels" })
	local busy = d.label and d.label.state == "busy"
	for _, name in (if type(v.labels) == "table" then v.labels else {}) do
		if type(name) == "string" then
			have[name] = true
			local chip = kit.el(labels, "chip " .. name, "span", { class = "rhi-chip", title = Sheet.LOCKED[name] })
			kit.el(chip, "name", "span", { text = name })
			if not Sheet.LOCKED[name] then
				kit.button(chip, "rm", { class = "rhi-chip-x", title = shut or `Remove {name}`, ["aria-label"] = `Remove {name}`, disabled = shut ~= nil or busy, on = {
					click = function(ui: PaneUI, ev: PaneEvent)
						seq += 1
						was.label, was.labelOp = seq, "rm"
						send(ui, ev.key, "label", `{seq}\nrm\n{name}`)
					end,
				} }, "x")
			end
		end
	end
	local add = if shut then nil else adds[k]
	if add then
		local offered = suggest(d.names, have, add.text)
		local function commit(ui: PaneUI, key: string, name: string)
			name = trim(name)
			if name == "" or busy then
				return
			end
			seq += 1
			was.label, was.labelOp = seq, "add"
			send(ui, key, "label", `{seq}\nadd\n{name}`)
		end
		kit.el(labels, "field", "input", { class = "rhi-input", type = "text", placeholder = "Add label", ["aria-label"] = "Add label", value = add.text,
			keys = { enter = "add", escape = "close", up = "up", down = "down" }, on = {
				input = function(ui: PaneUI, ev: PaneEvent)
					add.text, add.hi = ev.value, nil
					s.render(ui)
				end,
				shortcut = function(ui: PaneUI, ev: PaneEvent)
					if ev.value == "add" then
						commit(ui, ev.key, offered[add.hi or 0] or add.text)
					elseif ev.value == "close" then
						adds[k] = nil
						s.render(ui)
					elseif #offered > 0 then
						add.hi = math.clamp((add.hi or 0) + (if ev.value == "down" then 1 else -1), 0, #offered)
						add.hi = if add.hi == 0 then nil else add.hi
						s.render(ui)
					end
				end,
			} })
		kit.button(labels, "go", { class = "rhd-button", disabled = busy or (trim(add.text) == "" and not add.hi), title = if busy then "Changing labels…" else nil, on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				commit(ui, ev.key, offered[add.hi or 0] or add.text)
			end,
		} }, nil, "Add")
		kit.button(labels, "close", { class = "rhi-chip-x", title = "Close", ["aria-label"] = "Close", on = {
			click = function(ui: PaneUI, _ev: PaneEvent)
				adds[k] = nil
				s.render(ui)
			end,
		} }, "x")
		if #offered > 0 then
			local list = kit.el(parent, "offered", "div", { class = "rhi-labels", role = "listbox", ["aria-label"] = "Labels to add" })
			for i, name in offered do
				kit.button(list, name, { class = "rhi-chip", role = "option", ["aria-selected"] = if i == add.hi then "true" else "false", on = {
					click = function(ui: PaneUI, ev: PaneEvent)
						commit(ui, ev.key, name)
					end,
				} }, nil, name)
			end
		end
	else
		kit.button(labels, "add", { class = "rhi-chip", title = shut, disabled = shut ~= nil, on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				adds[k] = { text = "" }
				s.send(ui, ev.key, "labels", s.dir)
				s.render(ui)
				ui.focus(`{parent.key}/labels/field`)
			end,
		} }, "plus", "Add label")
	end
	if d.label and d.label.state == "failed" and d.label.seq == was.label then
		kit.el(parent, "label-error", "div", { class = "rhi-error", role = "alert", text = d.label.error or "" })
	end
end

-- The issue's attachments into parent, in kata's order: a press downloads and opens one. Nothing without any.
function Sheet.files(parent: any, s: any)
	local v = s.detail.data
	local files = if type(v.attachments) == "table" then v.attachments else {}
	if #files == 0 then
		return
	end
	local send = sender(s)
	local box = kit.el(parent, "files", "section", { class = "rhs-section" })
	local h = kit.el(box, "head", "div", { class = "rhs-section-head" })
	kit.el(h, "title", "span", { class = "rhs-title", text = "Attachments" })
	kit.el(h, "count", "span", { class = "rhs-count", text = tostring(#files) })
	for _, a in files do
		if type(a) == "table" and type(a.id) == "string" then
			local name = if type(a.name) == "string" then a.name else a.id
			local b = kit.el(box, a.id, "button", { class = "rhi-rel", type = "button", title = `Open {name}`, on = {
				click = function(ui: PaneUI, ev: PaneEvent)
					send(ui, ev.key, "issue-act", `attachment\n{a.id}`)
				end,
			} })
			kit.el(b, "name", "span", { class = "rhi-title", text = name })
			kit.el(b, "size", "span", { class = "rhd-fact-label", text = Sheet.size(a.size) })
		end
	end
end

-- The issue's actions into parent: Show tab (while a session with a tab runs on it), Evidence (when it has a folder),
-- Open issue.
function Sheet.foot(parent: any, s: any)
	local send = sender(s)
	local foot = kit.el(parent, "foot", "div", { class = "rhi-foot" })
	local function act(key: string, label: string, what: string)
		kit.button(foot, key, { class = "rhd-button", on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				send(ui, ev.key, "issue-act", what)
			end,
		} }, nil, label)
	end
	if s.session then
		act("reveal", "Show tab", "show-tab")
	end
	if s.row.evidence then
		act("evidence", "Evidence", "evidence")
	end
	act("open", "Open issue", "open-issue")
end

-- A file's size as the sheet shows it: bytes, then KB, MB and GB with one decimal; blank when kata gave none.
function Sheet.size(n: any): string
	if type(n) ~= "number" then
		return ""
	elseif n < 1024 then
		return `{n} B`
	elseif n < 1024 * 1024 then
		return string.format("%.1f KB", n / 1024)
	elseif n < 1024 * 1024 * 1024 then
		return string.format("%.1f MB", n / (1024 * 1024))
	end
	return string.format("%.1f GB", n / (1024 * 1024 * 1024))
end

return Sheet
