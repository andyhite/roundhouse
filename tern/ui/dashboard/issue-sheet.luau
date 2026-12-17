--!strict
-- The issue sheet: one issue's detail and its editing, drawn with tern.kit into a parent the caller declares, for the
-- dashboard's Issues tab (issues.luau) and its Board. It reads nothing and runs nothing: what it draws is the
-- issues view's row (tern/host/dashboard.luau hands it over) and the host half's detail (`roundhouse issue <id> --json`,
-- bounded), and what it sends is data the host half checks (the host's issueEvent):
-- - issue-retry "<dir>\n<id>": Retry on a failed read;
-- - comment "<dir>\n<id>\n<seq>\n<text>": Comment (or ⌘↵ in the field); the draft stays until the host half says that
--   seq was posted, and a failure keeps it, saying why under the field;
-- - label "<dir>\n<id>\n<seq>\n<add|rm>\n<name>": a chip's remove control, or Add label's ↵/Add (the suggestion
--   highlighted with ↑/↓, else what's typed); a locked label (LOCKED) has no remove control, and typing one is refused
--   with its reason; the field closes once the host half says that seq added it;
-- - labels "<dir>": the project's label names, asked for as Add label opens;
-- - issue-act "<dir>\n<id>\n<act>[\n<arg>]": Show tab (while a session runs on it), Evidence (when it has a folder),
--   Open issue, and an attachment's row (arg: its id).
-- A relation's row (its parent, children, blockers and the issues it blocks) calls the caller's go with that issue's id
-- when the list has it (else it's disabled). A closed issue's comment field, labels and their controls are disabled,
-- their tooltip saying why. The drafts (a comment's text, Add label's) live here per issue, so polling never touches
-- what's typed or where the caret is (a field's value is never echoed back over typing). Issue text (body, comments) is
-- kata's, untrusted: drawn as plain wrapped text, never Markdown or anything that runs.
local kit = tern.kit

local Sheet = {}

-- The labels roundhouse sets itself (src/issues/issue.js's LOCKED_LABELS): no remove control, and typing one is refused.
Sheet.LOCKED = {
	acceptance = "acceptance marks an acceptance criterion of its parent: planning sets it",
	source = "source marks a tracker ticket's mirror: the sync sets it",
}
Sheet.SHUT = "This issue is closed"

local drafts: { [string]: string } = {} -- each issue's comment draft, by dir .. "\n" .. id
local adds: { [string]: any } = {} -- each issue's open Add label field: { text, hi (the suggestion highlighted) }
local sent: { [string]: any } = {} -- the last comment and label change sent: { post = seq, label = seq, labelOp }
local seq = 0
local carets: { [string]: number? } = {} -- each comment draft's caret, as its last input left it

-- What a reload keeps (dashboard.luau's keep): each issue's comment draft with its caret, by dir .. "\n" .. id; not one
-- whose comment is on its way.
function Sheet.saved(): any
	local out = {}
	for k, t in drafts do
		if t ~= "" and not (sent[k] and sent[k].post) then
			out[k] = { text = t, caret = carets[k] }
		end
	end
	return out
end

-- Takes back what saved kept, each field only of its type; nothing is sent.
function Sheet.restore(t: any)
	for k, d in (if type(t) == "table" then t else {}) do
		if type(k) == "string" and type(d) == "table" and type(d.text) == "string" then
			drafts[k], carets[k] = d.text, if type(d.caret) == "number" then d.caret else nil
		end
	end
end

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
-- field and the suggestions. s: Sheet.draw's, its detail read. Shared with the Project block's inspector.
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

-- s: { dir, row (the issues file's row), detail (the host half's, or nil before its first answer), session (whether a
-- session with a tab runs on it), listed (id -> whether the list has that issue), go (ui, id), send (ui, key, ev, value),
-- render (ui) }. Returns the sheet's node.
function Sheet.draw(parent: any, s: any): any
	local r, d = s.row, s.detail
	local id = r.issue
	local k = s.dir .. "\n" .. id
	local v = if d and type(d.data) == "table" then d.data else nil
	local shut = if r.closed then Sheet.SHUT else nil
	local was = sent[k] or {}
	sent[k] = was
	-- what the host half says of what was sent: a posted comment's draft goes
	if d and d.post and d.post.seq == was.post and d.post.state == "done" then
		drafts[k], was.post = nil, nil
	end
	local function send(ui: PaneUI, key: string, ev: string, rest: string)
		s.send(ui, key, ev, `{s.dir}\n{id}\n{rest}`)
	end

	local sheet = kit.el(parent, "issue", "div", { class = "rhi-detail", ["aria-label"] = `Issue {id}` })
	local head = kit.el(sheet, "head", "div", { class = "rhi-sheet-head" })
	kit.el(head, "title", "span", { class = "rhi-sheet-title", text = if v and type(v.title) == "string" then v.title else r.title })
	local line = kit.el(head, "line", "span", { class = "rhs-line" })
	kit.el(line, "id", "span", { class = "rhs-id", text = id })
	local badge = r.badge or { text = "no status", tone = "muted" }
	kit.badge(line, "status", badge.text, badge.tone)

	if d and d.error then
		local err = kit.el(sheet, "error", "div", { class = "rhd-banner", role = "status", ["data-tone"] = "error" })
		kit.el(err, "why", "span", { class = "rhd-banner-text", text = d.error })
		kit.button(err, "retry", { class = "rhd-button", on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				s.send(ui, ev.key, "issue-retry", `{s.dir}\n{id}`)
			end,
		} }, nil, "Retry")
	elseif not v then
		kit.el(sheet, "loading", "div", { class = "rhs-more", role = "status", text = `Reading {id}…` })
	else
		-- facts: status, attention, owner, priority, closed and why
		local facts = kit.el(sheet, "facts", "div", { class = "rhd-facts" })
		local function fact(key: string, label: string, value: string, tone: string?)
			local f = kit.el(facts, key, "span", { class = "rhd-fact", ["data-tone"] = if value == "" then nil else tone })
			kit.el(f, "l", "span", { class = "rhd-fact-label", text = label })
			kit.el(f, "v", "span", { class = "rhd-fact-value", text = if value == "" then "—" else value })
		end
		fact("status", "Status", text(v.status), badge.tone)
		if type(v.attention) == "table" then
			fact("attention", "Attention", text(v.attention.state) .. (if text(v.attention.message) ~= "" then " · " .. text(v.attention.message) else ""), "warning")
		end
		fact("owner", "Owner", text(v.owner))
		fact("priority", "Priority", if type(v.priority) == "number" then `P{v.priority}` else "")
		if type(v.closed) == "table" then
			fact("closed", "Closed", string.sub(text(v.closed.at), 1, 10) .. (if text(v.closed.reason) ~= "" then " · " .. text(v.closed.reason) else ""))
		end

		Sheet.labels(sheet, s)

		-- relations: parent, children, blockers and what it blocks, a row each
		local rels = {}
		local function rel(kind: string, x: any, status: string)
			if type(x) == "table" and type(x.id) == "string" then
				table.insert(rels, { kind = kind, id = x.id, title = if type(x.title) == "string" then x.title else x.id, status = status })
			end
		end
		rel("Parent", v.parent, "")
		for _, c in (if type(v.children) == "table" then v.children else {}) do
			rel("Child", c, text(c.status))
		end
		for _, b in (if type(v.blockedBy) == "table" then v.blockedBy else {}) do
			rel("Blocked by", b, if b.open then "open" else "closed")
		end
		for _, b in (if type(v.blocks) == "table" then v.blocks else {}) do
			rel("Blocks", b, if b.open then "open" else "closed")
		end
		if #rels > 0 then
			local box = kit.el(sheet, "rels", "section", { class = "rhs-section" })
			kit.el(box, "head", "div", { class = "rhs-title", text = "Relations" })
			for i, x in rels do
				local listed = s.listed(x.id)
				local b = kit.el(box, i, "button", { class = "rhi-rel", type = "button", disabled = not listed, title = if listed then x.title else `{x.id} isn't in this list`, on = {
					click = function(ui: PaneUI, _ev: PaneEvent)
						s.go(ui, x.id)
					end,
				} })
				kit.el(b, "kind", "span", { class = "rhd-fact-label", text = x.kind })
				kit.el(b, "title", "span", { class = "rhi-title", text = x.title })
				kit.el(b, "id", "span", { class = "rhs-id", text = x.id })
				if x.status ~= "" then
					kit.el(b, "status", "span", { class = "rhd-fact-label", text = x.status })
				end
			end
		end
		Sheet.files(sheet, s)

		-- the description, then the comments, oldest first, as plain text
		kit.el(sheet, "body-head", "div", { class = "rhs-title", text = "Description" })
		if text(v.body) ~= "" then
			kit.el(sheet, "body", "div", { class = "rhi-text", text = v.body })
		else
			kit.el(sheet, "body", "div", { class = "rhs-more", text = "No description" })
		end
		local comments = if type(v.comments) == "table" then v.comments else {}
		local ch = kit.el(sheet, "comments-head", "div", { class = "rhs-section-head" })
		kit.el(ch, "title", "span", { class = "rhs-title", text = "Comments" })
		kit.el(ch, "count", "span", { class = "rhs-count", text = tostring(#comments + (tonumber(v.earlier) or 0)) })
		if (tonumber(v.earlier) or 0) > 0 then
			kit.el(sheet, "earlier", "div", { class = "rhs-more", text = `{v.earlier} earlier comment{if v.earlier == 1 then "" else "s"} not shown: Open issue shows them` })
		end
		for i, c in comments do
			local at = text(c.at)
			local box = kit.el(sheet, `comment {i}`, "div", { class = "rhi-comment" })
			local by = kit.el(box, "by", "div", { class = "rhs-line" })
			kit.el(by, "author", "span", { class = "rhs-label", text = text(c.author) })
			kit.el(by, "at", "span", { class = "rhd-fact-label", text = `{string.sub(at, 1, 10)} {string.sub(at, 12, 16)}` })
			kit.el(box, "text", "div", { class = "rhi-text", text = text(c.body) })
		end

		-- the comment field: Comment (⌘↵) while there's text and nothing is posting; a failure says why under it
		local draft = drafts[k] or ""
		local posting = d.post and d.post.state == "busy"
		local function post(ui: PaneUI, key: string)
			if shut or posting or trim(drafts[k] or "") == "" then
				return
			end
			seq += 1
			was.post = seq
			send(ui, key, "comment", `{seq}\n{drafts[k]}`)
		end
		local box = kit.el(sheet, "compose", "div", { class = "rhi-compose" })
		kit.el(box, "field", "textarea", { class = "rhi-input", rows = 3, placeholder = `Comment on {id}`, ["aria-label"] = `Comment on {id}`, value = draft,
			disabled = shut ~= nil or posting, title = shut, keys = { ["cmd+enter"] = "post" }, on = {
				input = function(ui: PaneUI, ev: PaneEvent)
					local empty = trim(drafts[k] or "") == ""
					drafts[k], carets[k] = ev.value, ev.caret
					if empty ~= (trim(ev.value) == "") then
						s.render(ui) -- Comment's disabled state follows: no draw per key otherwise
					end
				end,
				shortcut = function(ui: PaneUI, ev: PaneEvent)
					post(ui, ev.key)
				end,
			} })
		kit.button(box, "post", { class = "rhd-button", title = shut or (if posting then "Posting…" elseif trim(draft) == "" then "Type a comment first" else "⌘↵"),
			disabled = shut ~= nil or posting or trim(draft) == "", on = {
				click = function(ui: PaneUI, ev: PaneEvent)
					post(ui, ev.key)
				end,
			} }, nil, if posting then "Posting…" else "Comment")
		if d.post and d.post.state == "failed" and d.post.seq == was.post then
			kit.el(sheet, "comment-error", "div", { class = "rhi-error", role = "alert", text = d.post.error or "" })
		end
	end

	Sheet.foot(sheet, s)
	return sheet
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
