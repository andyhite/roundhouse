--!strict
-- Issues: the Issues and Board tabs and the issue sheet (Issues' functions: their rows, controls, reads, comments and
-- labels) and issuesView.
local H = require("./base")
local PATH = H.PATH
local trim = H.trim
local failureText = H.failureText
local errorLine = H.errorLine
local roundhouse = H.roundhouse
local u16 = H.u16
local Caret = H.Caret
local Issues = H.Issues
local blocks = H.blocks
local keyed = H.keyed
local pageHead = H.pageHead
local needle = H.needle
local PAGE = H.PAGE
local RAIL_COLS = H.RAIL_COLS
local emptyLine = H.emptyLine
local menuLabel = H.menuLabel

-- The Issues view's controls in the scope (its project's, kept through polls and tab changes): sort (towerView's
-- orders: queue, priority, updated, created), status (all, or one work.status), closed (hide, or recent: the last doneDays
-- days') and shut (the parents closed, by row id; every parent starts open).
function Issues.ui(state: any): any
	local u = state.issueUi[state.scope]
	if not u then
		u = { sort = "queue", status = "all", closed = "hide", shut = {} }
		state.issueUi[state.scope] = u
	end
	return u
end

-- The scope's Issues tab (towerView's scoped issues), nil in the Overview.
function Issues.of(state: any): any
	local s = state.data and state.scope ~= "all" and state.data.scoped[state.scope]
	return s and s.issues
end

-- The Issues row whose id is id, in the scope's Issues tab.
function Issues.row(state: any, id: string?): any
	local v = Issues.of(state)
	for _, r in (if v and id then v.rows else {}) do
		if r.id == id then
			return r
		end
	end
	return nil
end

-- The Issues rows drawn, in the sort's order. Queue (towerView's orders.queue: the loop's picks, in pick order) is a
-- flat list: each pick the status and `/` filters keep, no ancestors, nothing folded. The other sorts are the tree: a
-- row the status, closed and `/` filters keep, and each of its ancestors for context, minus what a closed parent hides.
-- A context row of towerView's (r.context: a parent shown only for the issues under it) is never kept itself, whatever
-- the controls say. Each { row, at (its index in the rows, as a row's up names its parent's), context (an ancestor only
-- shown for a match under it, drawn muted) }.
function Issues.rows(state: any): { any }
	local v, out = Issues.of(state), {}
	if not v then
		return out
	end
	local u, n, rows, keep = Issues.ui(state), needle(state), v.rows, {}
	for i, r in rows do
		if not r.context and (u.status == "all" or r.status == u.status) and (not r.closed or u.closed == "recent") and (not n or string.find(string.lower(r.issue .. " " .. r.title), n, 1, true)) then
			keep[i] = "match"
			local up = Issues.up(state, r)
			while up and not keep[up] do
				keep[up] = "context"
				up = rows[up].up
			end
		end
	end
	for _, at in v.orders[u.sort] or v.orders.queue do
		local up, hidden = Issues.up(state, rows[at]), false
		while up and not hidden do
			hidden = u.shut[rows[up].id] == true
			up = rows[up].up
		end
		if keep[at] and not hidden then
			table.insert(out, { row = rows[at], at = at, context = keep[at] == "context" })
		end
	end
	return out
end

-- Row r's parent's place in the rows as the Issues view draws it: none under Queue, whose list is flat.
function Issues.up(state: any, r: any): number?
	return if Issues.ui(state).sort == "queue" then nil else r.up
end

-- → (open true), ← (false) or a double-click (nil: the other way) on the selected Issues row: its children shown or
-- hidden; false when it has none drawn (a leaf, or any row of Queue's flat list).
function Issues.fold(state: any, open: boolean?): boolean
	local r = Issues.row(state, state.sel)
	if not (r and r.kids > 0) or Issues.ui(state).sort == "queue" then
		return false
	end
	local shut = Issues.ui(state).shut
	if open == nil then
		open = shut[r.id] == true
	end
	shut[r.id] = if open then nil else true
	return true
end

-- The selected Issues row (or Board card) whose sheet shows (Issues.sheet), nil outside the Issues and Board views.
function Issues.picked(state: any): any
	return (state.view == "issues" or state.view == "board") and Issues.row(state, state.sel) or nil
end

-- The target of the session running on issue in the scope's project (one of its Sessions rows with a tab), else nil.
function Issues.session(state: any, issue: string): any
	local s = state.data and state.data.scoped[state.scope]
	for _, r in (if s then s.rows else {}) do
		local t = state.data.targets[r.id]
		if t and t.id == issue and t.pane then
			return t
		end
	end
	return nil
end

-- Reads row r's detail (`roundhouse issue <id> --json` in the scope's project) into state.issueDetail[r.id]: { updated
-- (r.updated when asked), busy, data (the answer), error (why it failed) }. A detail already shown stays while it is
-- read again; a failure replaces it with the reason.
function Issues.read(state: any, cx: BlockCx, r: any)
	local d = state.issueDetail[r.id] or {}
	state.issueDetail[r.id] = d
	d.busy, d.updated, d.error = true, r.updated, nil
	local ok, err = pcall(roundhouse, { "issue", r.issue, "--json" }, state.scope, 30000, function(res: any)
		d.busy = false
		local okJson, v = pcall(tern.json.decode, res.stdout or "")
		if res.status == 0 and okJson and type(v) == "table" then
			d.data = v
		else
			d.data, d.error = nil, failureText(res, "roundhouse issue", 30000)
		end
		if blocks[cx] then
			cx:render()
		end
	end)
	if not ok then
		d.busy, d.data, d.error = false, nil, errorLine(err)
	end
end

-- The selected issue's detail, read when it isn't yet (or a failed read was retried: issue-retry) and again when the
-- tower answer shows the issue updated since (its row's updated); the view runs it on every draw.
function Issues.load(state: any, cx: BlockCx)
	local r = Issues.picked(state)
	local d = r and state.issueDetail[r.id]
	if r and not (d and (d.busy or (d.updated == r.updated and (d.data or d.error)))) then
		Issues.read(state, cx, r)
	end
end

-- A relation row's click in the sheet: that issue selected in the list, its ancestors opened; when the controls or
-- the filter would hide it, they go back to showing everything (closed ones too, for a closed one).
function Issues.go(state: any, id: string)
	local r = Issues.row(state, id)
	local v = Issues.of(state)
	if not (r and v) then
		return
	end
	local u = Issues.ui(state)
	local up = r.up
	while up do
		u.shut[v.rows[up].id] = nil
		up = v.rows[up].up
	end
	local shown = false
	for _, x in Issues.rows(state) do
		shown = shown or x.row.id == id
	end
	if not shown then
		u.status, state.filter = "all", nil
		if r.closed then
			u.closed = "recent"
		end
	end
	state.sel = id
end

-- The issue sheet's comment field and label chips. LOCKED: the labels roundhouse sets itself (planning marks an acceptance
-- criterion, the sync a tracker ticket's mirror), which `roundhouse issue label` refuses too: their chips have no remove
-- control and typing one is refused, with its reason. SHUT: why the controls of a closed issue are disabled.
Issues.LOCKED = {
	acceptance = "acceptance marks an acceptance criterion of its parent: planning sets it",
	source = "source marks a tracker ticket's mirror: the sync sets it",
}
Issues.SHUT = "This issue is closed"

-- The comment draft's key in state.drafts, cursors, sending and failed (a reply's is its row's id).
function Issues.ckey(r: any): string
	return "comment " .. r.id
end

-- The field of the picked issue's sheet the keys edit: "comment" or "label", set by a click in it (or Add label) and
-- ending with the selection; nil while none is.
function Issues.typing(state: any): string?
	local t = state.typing
	if t and not (t.sel == state.sel and Issues.picked(state)) then
		state.typing = nil
		return nil
	end
	return if t then t.kind else nil
end

-- The project's label names, read into state.labelNames[scope] for Add label to offer; a failed read offers none.
function Issues.names(state: any, cx: BlockCx)
	local scope = state.scope
	pcall(roundhouse, { "issue", "--labels" }, scope, 20000, function(res: any)
		local ok, v = pcall(tern.json.decode, res.stdout or "")
		if res.status == 0 and ok and type(v) == "table" then
			local names = {}
			for _, n in v do
				if type(n) == "string" then
					table.insert(names, n)
				end
			end
			state.labelNames[scope] = names
			if blocks[cx] then
				cx:render()
			end
		end
	end)
end

-- The labels Add label offers for what's typed: the project's, not on the issue yet and not locked, whose name holds
-- the text (any case); six at the most.
function Issues.suggest(state: any, d: any): { string }
	local have = {}
	for _, l in (if type(d.data) == "table" and type(d.data.labels) == "table" then d.data.labels else {}) do
		have[l] = true
	end
	local q, out = string.lower(trim(d.add.text)), {}
	for _, name in (state.labelNames[state.scope] or {}) do
		if not have[name] and not Issues.LOCKED[name] and (q == "" or string.find(string.lower(name), q, 1, true)) then
			table.insert(out, name)
			if #out == 6 then
				break
			end
		end
	end
	return out
end

-- Posts the picked issue's comment draft as the user's own comment (`roundhouse issue <id> comment`) in the scope's
-- project. One post at a time; a failure keeps the draft and says why under the field; a post clears it and reads the
-- issue again, so the sheet shows it.
function Issues.post(state: any, cx: BlockCx, r: any)
	local key = Issues.ckey(r)
	local text = state.drafts[key] or ""
	if r.closed or trim(text) == "" or state.sending[key] then
		return
	end
	state.sending[key], state.failed[key] = true, nil
	local ok, err = pcall(roundhouse, { "issue", r.issue, "comment", "-m", text }, state.scope, 30000, function(res: any)
		state.sending[key] = nil
		if res.status == 0 then
			state.drafts[key], state.cursors[key] = nil, nil
			H.pollNow()
			Issues.read(state, cx, r)
		else
			state.failed[key] = failureText(res, "roundhouse issue", 30000)
		end
		if blocks[cx] then
			cx:render()
		end
	end)
	if not ok then
		state.sending[key], state.failed[key] = nil, errorLine(err)
	end
end

-- Attaches (op "add") or detaches (op "rm") label name on the picked issue: one change at a time. A locked label is
-- refused with its reason and no command. The chips are only ever kata's own: the issue is read again once the change
-- ends, whichever way, and a failure shows its error under them (the Add label field stays, with what was typed).
function Issues.label(state: any, cx: BlockCx, r: any, op: string, name: string)
	local d = state.issueDetail[r.id]
	name = trim(name)
	if not d or r.closed or d.labelBusy or name == "" then
		return
	end
	d.labelError = nil
	if Issues.LOCKED[name] then
		d.labelError = if op == "add" then Issues.LOCKED[name] else nil
		return
	end
	d.labelBusy = true
	local ok, err = pcall(roundhouse, { "issue", r.issue, "label", op, name }, state.scope, 30000, function(res: any)
		d.labelBusy = false
		if res.status == 0 then
			if op == "add" then
				d.add = nil
				if state.typing and state.typing.kind == "label" then
					state.typing = nil
				end
			end
			H.pollNow()
		else
			d.labelError = failureText(res, "roundhouse issue", 30000)
		end
		Issues.read(state, cx, r)
		if blocks[cx] then
			cx:render()
		end
	end)
	if not ok then
		d.labelBusy, d.labelError = false, errorLine(err)
	end
end

-- Add label's ↵ (or its Add button): the suggestion highlighted, else what's typed.
function Issues.commit(state: any, cx: BlockCx, r: any)
	local d = state.issueDetail[r.id]
	if d and d.add then
		Issues.label(state, cx, r, "add", Issues.suggest(state, d)[d.add.hi or 0] or d.add.text)
	end
end

-- Add label opens its one-line field (open true; the keys edit it, and it takes the focus once drawn) or closes it.
function Issues.openLabel(state: any, cx: BlockCx, open: boolean)
	local r = Issues.picked(state)
	local d = r and state.issueDetail[r.id]
	if not (r and d) or r.closed then
		return
	end
	if open then
		d.add, d.labelError = { text = "", carets = {} }, nil
		state.typing, state.wantFocus, state.railFocus = { kind = "label", sel = state.sel }, "label", false
		Issues.names(state, cx)
	else
		d.add = nil
		if Issues.typing(state) == "label" then
			state.typing = nil
		end
	end
	cx:render()
end

-- The keys of the field being typed in (Issues.typing), nil for ones it doesn't take: Esc leaves it (the comment draft
-- stays; Add label's field closes), ⌘↵ posts the comment, ↵ in Add label adds the label (↑/↓ highlight a suggestion),
-- and typing, paste, ↵ (a new line in the comment), ⌫, ←/→, Home and End edit at the caret.
function Issues.key(state: any, key: Key, cx: BlockCx): boolean?
	local kind, r = Issues.typing(state), Issues.picked(state)
	if not (kind and r) or r.closed then
		return nil
	end
	local d = state.issueDetail[r.id]
	if key.name == "escape" then
		if kind == "label" and d then
			d.add = nil
		end
		state.typing = nil
		return true
	end
	local texts, carets, field
	if kind == "comment" then
		texts, carets, field = state.drafts, state.cursors, Issues.ckey(r)
		if key.name == "enter" and (key.meta or key.ctrl) then
			Issues.post(state, cx, r)
			return true
		end
		if state.sending[field] then
			return nil
		end
	elseif d and d.add then
		texts, carets, field = d.add, d.add.carets, "text"
		if key.name == "enter" then
			Issues.commit(state, cx, r)
			return true
		elseif key.name == "up" or key.name == "down" then
			local n = #Issues.suggest(state, d)
			if n == 0 then
				return nil
			end
			local at = math.clamp((d.add.hi or 0) + (if key.name == "down" then 1 else -1), 0, n)
			d.add.hi = if at == 0 then nil else at
			return true
		end
	else
		state.typing = nil
		return nil
	end
	local took = Caret.key(texts, carets, field, key, kind == "comment")
	if took == "edit" and kind == "label" then
		d.add.hi, d.labelError = nil, nil
	end
	return if took then true else nil
end

-- An `edit` event in the comment or label field (Tern's selection typed over, or a click placing the caret); one
-- computed against another text than the field's (len) is stale: dropped.
function Issues.edit(state: any, ev: UiEvent)
	local r = Issues.picked(state)
	if not r or r.closed or type(ev.from) ~= "number" or type(ev.to) ~= "number" or type(ev.cursor) ~= "number" then
		return
	end
	local text = if type(ev.text) == "string" then ev.text else ""
	if ev.id == state.cfield then
		local key = Issues.ckey(r)
		if not state.sending[key] and ev.len == u16(state.drafts[key] or "") then
			Caret.edit(state.drafts, state.cursors, key, ev.from, ev.to, text, true, ev.cursor)
		end
	else
		local d = state.issueDetail[r.id]
		if d and d.add and ev.len == u16(d.add.text) then
			Caret.edit(d.add, d.add.carets, "text", ev.from, ev.to, text, false, ev.cursor)
			d.add.hi, d.labelError = nil, nil
		end
	end
end

-- The Board's columns (towerView's scoped issues' board), each { id, label, cards = { { row, card } } } in its order.
function Issues.columns(state: any): { any }
	local v, out = Issues.of(state), {}
	for _, c in (if v and v.board then v.board else {}) do
		local cards = {}
		for _, k in c.cards do
			table.insert(cards, { row = v.rows[k.at], card = k })
		end
		table.insert(out, { id = c.id, label = c.label, cards = cards })
	end
	return out
end

-- Where the selected card is on the Board: its column's place and its own in it, nil when nothing on it is selected.
function Issues.at(state: any, cols: { any }): (number?, number?)
	for i, c in cols do
		for j, x in c.cards do
			if x.row.id == state.sel then
				return i, j
			end
		end
	end
	return nil, nil
end

-- An arrow on the Board: ↑/↓ the card above or below in its column, ←/→ the nearest card (the same place, else its
-- last) in the next column that has one that way. With nothing selected, the first card of the first column with one.
function Issues.step(state: any, name: string): boolean
	local cols = Issues.columns(state)
	local ci, ri = Issues.at(state, cols)
	if not (ci and ri) then
		for _, c in cols do
			if #c.cards > 0 then
				state.sel = c.cards[1].row.id
				return true
			end
		end
		return false
	end
	if name == "up" or name == "down" then
		local cards = cols[ci].cards
		state.sel = cards[math.clamp(ri + (if name == "down" then 1 else -1), 1, #cards)].row.id
		return true
	end
	local by = if name == "right" then 1 else -1
	local i = ci + by
	while cols[i] and #cols[i].cards == 0 do
		i += by
	end
	if cols[i] then
		local cards = cols[i].cards
		state.sel = cards[math.min(ri, #cards)].row.id
	end
	return true
end

-- Opens a file or folder with the OS's own opener (cx:open takes a file and shows an error for a folder: the opener shows a
-- folder in its file manager); a failure toasts why under title. Every opener is an argv, no shell: cmd's start would
-- re-parse &, |, ^ and %VAR% in the path. explorer exits 1 even when it opened the path, so on Windows only a failed
-- spawn is a failure.
function Issues.opener(cx: BlockCx, path: string, title: string)
	local os = tern.runtime.os
	local argv = if os == "macos" then { "open", path } elseif os == "windows" then { "explorer", path } else { "xdg-open", path }
	local ok, err = pcall(tern.process.run, argv, { env = { PATH = PATH }, timeout_ms = 15000 }, function(r: any)
		if r.status ~= 0 and os ~= "windows" then
			cx:toast("error", title, failureText(r, argv[1], 15000))
		end
	end)
	if not ok then
		cx:toast("error", title, tostring(err))
	end
end

-- An attachment of issue r selected in its sheet: downloaded (`kata docbank attachments get`, in the scope's project) to
-- <temp>/roundhouse-attachments/<issue>/<id>/<name>, a folder outside every repo, replacing an earlier download, then opened
-- with the OS's opener. One download of a file at a time; a failure of either step toasts why.
function Issues.download(state: any, cx: BlockCx, r: any, id: string)
	local d = state.issueDetail[r.id]
	local file
	for _, a in (if d and d.data and type(d.data.attachments) == "table" then d.data.attachments else {}) do
		if type(a) == "table" and a.id == id then
			file = a
		end
	end
	if not file or d.getting == id then
		return
	end
	local title = `Can't open {tostring(file.name)}`
	-- names are kata's: only plain characters reach the path, whatever the file is called
	local function plain(s: any): string
		return (string.gsub(tostring(s), "[^%w%._%- ]", "_"))
	end
	local windows = tern.runtime.os == "windows"
	local slash = if windows then "\\" else "/"
	local tmp = tern.getenv(if windows then "TEMP" else "TMPDIR") or (if windows then "C:\\Windows\\Temp" else "/tmp")
	local dir = table.concat({ (string.gsub(tmp, "[/\\]+$", "")), "roundhouse-attachments", plain(r.issue), plain(id) }, slash)
	local path = `{dir}{slash}{(string.gsub(plain(file.name), "^%.+", "_"))}`
	local made, why = pcall(tern.fs.mkdir, dir)
	if not made then
		cx:toast("error", title, tostring(why))
		return
	end
	d.getting = id
	local ok, err = pcall(tern.process.run, { "kata", "docbank", "attachments", "get", r.issue, id, "-o", path, "--force" }, { cwd = state.scope, env = { PATH = PATH }, timeout_ms = 120000 }, function(res: any)
		d.getting = nil
		if res.status == 0 then
			Issues.opener(cx, path, title)
		else
			cx:toast("error", title, failureText(res, "kata docbank attachments get", 120000))
		end
	end)
	if not ok then
		d.getting = nil
		cx:toast("error", title, tostring(err))
	end
end

-- The sheet's labels: a chip each with a remove control (none on a locked one), then Add label, which opens a one-line
-- field (Add and close beside it) with the labels it offers as you type under the row, and under them the last label
-- change's error. A closed issue's controls are disabled, their tooltip saying so.
function Issues.labels(state: any, r: any, d: any, v: any): any
	local shut = if r.closed then Issues.SHUT else nil
	local row = { tern.ui.node("text", { key = "head", spans = { tern.ui.span("Labels", "muted") } }) }
	for _, name in (if type(v.labels) == "table" then v.labels else {}) do
		if type(name) == "string" then
			local chip = { tern.ui.node("badge", { key = "name", text = name, tone = "muted", title = Issues.LOCKED[name] }) }
			if not Issues.LOCKED[name] then
				table.insert(chip, tern.ui.button("", { key = "rm", icon = "x", size = "sm", variant = "quiet", title = shut or `Remove {name}`, disabled = shut or d.labelBusy == true,
					actions = { click = "label-rm=" .. name } }))
			end
			table.insert(row, tern.ui.node("row", { key = "chip " .. name, gap = "xs", align = "center" }, chip))
		end
	end
	local nodes = {}
	if d.add and not shut then
		local typed = trim(d.add.text)
		table.insert(row, tern.ui.node("input", { key = "issue-label", text = d.add.text, cursor = d.add.carets.text or u16(d.add.text), placeholder = "Add label", icon = "tag", min = { w = "16ch" } }))
		table.insert(row, tern.ui.button("Add", { key = "label-go", size = "sm", busy = d.labelBusy == true,
			disabled = if d.labelBusy then "Adding…" elseif typed == "" and not d.add.hi then "Type a label first" else nil, actions = { click = "label-add-typed" } }))
		table.insert(row, tern.ui.button("", { key = "label-x", icon = "x", size = "sm", variant = "quiet", title = "Close", actions = { click = "label-close" } }))
		local offered = {}
		for i, name in Issues.suggest(state, d) do
			table.insert(offered, tern.ui.button(name, { key = "offer " .. name, size = "sm", variant = if i == d.add.hi then "default" else "quiet", actions = { click = "label-add=" .. name } }))
		end
		table.insert(nodes, tern.ui.node("row", { key = "labels", gap = "sm", align = "center", wrap = true }, row))
		if #offered > 0 then
			table.insert(nodes, tern.ui.node("row", { key = "offered", gap = "xs", align = "center", wrap = true }, offered))
		end
	else
		table.insert(row, tern.ui.button("Add label", { key = "add", icon = "plus", size = "sm", variant = "quiet", title = shut, disabled = shut, actions = { click = "label-open" } }))
		table.insert(nodes, tern.ui.node("row", { key = "labels", gap = "sm", align = "center", wrap = true }, row))
	end
	if d.labelError then
		table.insert(nodes, tern.ui.node("text", { key = "label-error", spans = { tern.ui.span(d.labelError, "error") } }))
	end
	return tern.ui.node("col", { key = "label-box", gap = "xs" }, nodes)
end

-- The sheet's comment field under the comments: an editor (the draft, its caret) with a Comment button, disabled while
-- the draft is empty (or only blank) or the post is in flight, and under it the error of a failed post. On a closed
-- issue both are disabled, their tooltip saying so.
function Issues.commentBox(state: any, r: any): { any }
	local key = Issues.ckey(r)
	local draft = state.drafts[key] or ""
	local shut = if r.closed then Issues.SHUT else nil
	local sending = state.sending[key] ~= nil
	local nodes = { tern.ui.node("editor", { key = "issue-comment", text = draft, cursor = state.cursors[key] or u16(draft), placeholder = `Comment on {r.issue}`, maxLines = 8, title = shut, disabled = shut,
		buttons = { { act = "comment-post", text = "Comment", keys = { "⌘", "↵" }, busy = sending,
			disabled = shut or (if sending then "Posting…" elseif trim(draft) == "" then "Type a comment first" else nil) } } }) }
	if state.failed[key] then
		table.insert(nodes, tern.ui.node("text", { key = "comment-error", spans = { tern.ui.span(state.failed[key], "error") } }))
	end
	return nodes
end

-- The selected issue's sheet (Issues.picked: an Issues row; its detail Issues.load reads, `roundhouse issue --json`):
-- its head (the title, under it its id and status), then, once read, its facts (status, attention, owner, priority; closed
-- and why), its labels as chips (Issues.labels), its parent, children and blockers as rows of a table (a click selects
-- that issue: Issues.go), its attachments as rows of another (a click downloads the file and opens it: Issues.download;
-- none, no section), its body and then its comments, oldest first, as Markdown whose shell code blocks offer no Run
-- (issue text is untrusted), and under them the comment field (Issues.commentBox). While the first read runs a skeleton
-- stands under the head; a failed read shows its reason and Retry.
-- Returns its body's nodes and its footer row (Show tab while a session runs on it, Evidence when it has a folder, Open
-- issue), or nil with no issue picked. A wide block docks them in the layer's sheet; a narrow one shows them in the
-- page's place (the block's view).
Issues.REL = {
	{ id = "rel", head = "", priority = 3 },
	{ id = "title", head = "Issue", grow = 1, priority = 5 },
	{ id = "id", head = "Id", mono = true, priority = 4 },
	{ id = "status", head = "Status", priority = 2 },
}
Issues.ATT = {
	{ id = "name", head = "File", grow = 1, priority = 5 },
	{ id = "size", head = "Size", priority = 4 },
}
-- A file's size as the sheet shows it: bytes, then KB, MB and GB with one decimal; blank when kata gave none.
function Issues.size(n: any): string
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
function Issues.sheet(state: any): ({ any }?, any)
	local r = Issues.picked(state)
	if not r then
		return nil, nil
	end
	local d = state.issueDetail[r.id] or {}
	local v = d.data
	local badge = r.badge or { text = "no status", tone = "muted" }
	local body = { pageHead("head", "list-checks", badge.tone, if v and type(v.title) == "string" then v.title else r.title, nil,
		{ tern.ui.span(r.issue, "code"), tern.ui.span(" · ", "muted"), tern.ui.span(badge.text, badge.tone) }, {}) }
	if d.error then
		table.insert(body, tern.ui.node("row", { key = "error", gap = "sm", align = "center" }, {
			tern.ui.node("text", { key = "why", spans = { tern.ui.span(d.error, "error") }, grow = 1, shrink = 1 }),
			tern.ui.button("Retry", { key = "retry", size = "sm", actions = { click = "issue-retry" } }),
		}))
	elseif not v then
		table.insert(body, tern.ui.node("skeleton", { key = "loading", shape = "rows", rows = 6 }))
	else
		local function text(s: any): string
			return if type(s) == "string" or type(s) == "number" then tostring(s) else ""
		end
		local function fact(label: string, value: string, tone: string?): any
			return { label, { tern.ui.span(if value == "" then "—" else value, if value == "" then "muted" else tone) } }
		end
		local facts = { fact("Status", text(v.status), badge.tone) }
		if type(v.attention) == "table" then
			table.insert(facts, fact("Attention", text(v.attention.state) .. (if text(v.attention.message) ~= "" then " · " .. text(v.attention.message) else ""), "warning"))
		end
		table.insert(facts, fact("Owner", text(v.owner)))
		table.insert(facts, fact("Priority", if type(v.priority) == "number" then `P{v.priority}` else ""))
		local labels = Issues.labels(state, r, d, v)
		if type(v.closed) == "table" then
			table.insert(facts, fact("Closed", string.sub(text(v.closed.at), 1, 10) .. (if text(v.closed.reason) ~= "" then " · " .. text(v.closed.reason) else ""), "muted"))
		end
		table.insert(body, keyed(tern.ui.kv(facts), "facts"))
		table.insert(body, labels)
		-- the relations: a row each, its id the Issues row's when the list has that issue (else a click does nothing)
		local rels = {}
		local function rel(kind: string, x: any, status: string)
			if type(x) ~= "table" or type(x.id) ~= "string" then
				return
			end
			local id = `issue {state.scope} {x.id}`
			table.insert(rels, { id = if Issues.row(state, id) then id else "missing " .. x.id, cells = {
				tern.ui.span(kind, "muted"),
				{ text = { tern.ui.span(if type(x.title) == "string" then x.title else x.id) }, title = text(x.title) },
				tern.ui.span(x.id, "mono"),
				tern.ui.span(status, if status == "closed" or status == "" then "muted" else nil),
			} })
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
			table.insert(body, keyed(tern.ui.rule("Relations"), "rule-rel"))
			table.insert(body, keyed(tern.ui.table(Issues.REL, rels, { selectable = true }), "rel"))
		end
		-- the attachments: a row each, in kata's order (a click downloads and opens it: Issues.download); none, no section
		local files = {}
		for _, a in (if type(v.attachments) == "table" then v.attachments else {}) do
			if type(a) == "table" and type(a.id) == "string" then
				local name = if type(a.name) == "string" then a.name else a.id
				table.insert(files, { id = a.id, cells = {
					{ text = { tern.ui.span(name) }, title = name },
					tern.ui.span(Issues.size(a.size), "muted"),
				} })
			end
		end
		if #files > 0 then
			table.insert(body, keyed(tern.ui.rule({ tern.ui.span("Attachments "), tern.ui.span(tostring(#files), "muted") }), "rule-att"))
			table.insert(body, keyed(tern.ui.table(Issues.ATT, files, { selectable = true }), "att"))
		end
		table.insert(body, keyed(tern.ui.rule("Description"), "rule-body"))
		if text(v.body) ~= "" then
			table.insert(body, tern.ui.node("md", { key = "body", text = v.body, run = false }))
		else
			table.insert(body, keyed(tern.ui.text(tern.ui.span("No description", "muted")), "body"))
		end
		local comments = if type(v.comments) == "table" then v.comments else {}
		table.insert(body, keyed(tern.ui.rule({ tern.ui.span("Comments "), tern.ui.span(tostring(#comments), "muted") }), "rule-comments"))
		for i, c in comments do
			local at = text(c.at)
			table.insert(body, tern.ui.node("col", { key = `comment {i}`, gap = "xs" }, {
				keyed(tern.ui.text({ tern.ui.span(text(c.author), "strong"), tern.ui.span(`  {string.sub(at, 1, 10)} {string.sub(at, 12, 16)}`, "muted") }), "by"),
				tern.ui.node("md", { key = "text", text = text(c.body), run = false }),
			}))
		end
		for _, n in Issues.commentBox(state, r) do
			table.insert(body, n)
		end
	end
	local buttons = {}
	if Issues.session(state, r.issue) then
		table.insert(buttons, tern.ui.button("Show tab", { key = "reveal", keys = { "enter" }, actions = { click = "reveal" } }))
	end
	if r.evidence then
		table.insert(buttons, tern.ui.button("Evidence", { key = "evidence", variant = "quiet", keys = { "e" }, actions = { click = "evidence" } }))
	end
	table.insert(buttons, tern.ui.button("Open issue", { key = "issue", keys = { "i" }, actions = { click = "issue" } }))
	return body, tern.ui.node("row", { key = "foot", gap = "sm", justify = "end" }, buttons)
end

-- The Issues view: its head row (the filter field, `/` or a click opening it, as the Feed's; the sort; the status, All or
-- one; closed issues hidden or the last doneDays days', none with 0), then the project's issues (Issues.rows): under Queue
-- the loop's picks as a flat list, in pick order, else a tree of nodes: each issue a `col` keyed by its id holding its row
-- and, while it is open, a `kids` col of its children's nodes, which styles.css indents and draws a guide down. A row:
-- the chevron (a tree's parent only: an icon button a click on folds or unfolds it, turned while open; a leaf's hidden
-- but keeping its place when a sibling has one, so their ids line up, and gone when none does), the id as a chip
-- (styles.css), the title (as wide as its text, cut with an ellipsis), right beside it the muted note (a closed issue's
-- close reason), then at the row's end the owner, the age (since it was updated), the priority and the status badge,
-- each a fixed-width column (styles.css). Muted: a closed
-- issue and an ancestor shown only for context. A click on a row selects it (`row`), a double-click folds it
-- (`open-row`), a right-click offers its menu (`rowmenu`). A failed issue read is an error card with Retry in the list's place.
-- At a narrow width the owner and age drop, then the id, then the note (Issues.fit); the selected row is revealed once per place (see the view's reveal).
Issues.SHEET_COLS = 64 -- the docked issue sheet's 480 px (`md`), in the columns of an ordinary cell: styles.css pads the tree by its px
Issues.DEEP = 3 -- from this depth the tree's indent stops growing (styles.css)
Issues.PRIORITY_TONE = { P0 = "strong error", P1 = "warning", P2 = "info" } -- the priority column's colors; P3, P4 muted

-- What a row keeps at this width: { meta, id, note (a row's parts that drop: the owner and age columns first, then the
-- id, then the muted note), narrow (the indent per level shrinks), sheeted (the docked sheet covers the list's right
-- side, so styles.css pads the tree clear of it) }. The chevron, title, priority and status badge always stay, and the
-- title keeps a readable width (TITLE) before a part drops: the list's room (the block less the rail, less the sheet
-- while it docks) must hold them, the deepest drawn level's indent (INDENT per level) and the parts kept.
function Issues.fit(state: any, deepest: number): any
	local cols = state.cols or RAIL_COLS
	local wide = cols >= RAIL_COLS
	local sheeted = wide and Issues.picked(state) ~= nil
	local room = if wide then cols - math.max(math.floor(cols * 0.2), 22) else cols
	if sheeted then
		room -= Issues.SHEET_COLS
	end
	local TITLE, CHEV, PRI, BADGE, META, ID, NOTE, INDENT = 24, 3, 3, 11, 22, 6, 12, 3
	local base = CHEV + TITLE + PRI + BADGE + 4 + math.min(deepest, Issues.DEEP) * INDENT
	local id = room >= base + NOTE + ID + 2
	return { meta = room >= base + NOTE + ID + META + 3, id = id, note = room >= base + NOTE + 1, narrow = not id, sheeted = sheeted }
end

-- Row r's node path under the tree: its ancestors' ids (parents first) each followed by "kids", then its own id and "row", as
-- Tern joins the keys of nested nodes into an id.
function Issues.path(state: any, r: any): string
	local v, parts = Issues.of(state), { "row", r.id }
	local up = Issues.up(state, r)
	while up do
		table.insert(parts, "kids")
		table.insert(parts, v.rows[up].id)
		up = v.rows[up].up
	end
	local out = {}
	for i = #parts, 1, -1 do
		table.insert(out, parts[i])
	end
	return table.concat(out, ".")
end

-- Where the selected issue is in the rows drawn ("<id> <index>"), nil when it isn't drawn: what the list scrolls to
-- show once, not again while a poll leaves it there.
function Issues.spot(state: any, shown: { any }): string?
	for i, x in shown do
		if x.row.id == state.sel then
			return `{state.sel} {i}`
		end
	end
	return nil
end

function Issues.node(state: any, x: any, kids: { any }, flat: boolean, fit: any, depth: number, gutter: boolean): any
	local r, u = x.row, Issues.ui(state)
	local tone = if x.context or r.closed then "muted" else nil
	local cells = {}
	local open = not u.shut[r.id]
	if r.kids > 0 and not flat then
		table.insert(cells, tern.ui.button("", { key = "chev", icon = "chev-r", variant = "quiet", size = "sm", title = if open then "Close" else "Open",
			role = if open then "roundhouse.chev-open" else "roundhouse.chev", actions = { click = "fold=" .. r.id } }))
	elseif gutter then
		table.insert(cells, tern.ui.button("", { key = "chev", icon = "chev-r", variant = "quiet", size = "sm", disabled = true, role = "roundhouse.chev-none" }))
	end
	if fit.id then
		table.insert(cells, tern.ui.node("badge", { key = "id", role = "roundhouse.id", text = r.issue, tone = "muted" }))
	end
	table.insert(cells, tern.ui.node("text", { key = "title", role = "roundhouse.title", truncate = "end", title = r.title, spans = { tern.ui.span(r.title, tone) } }))
	local note = r.note
	if note and fit.note then
		table.insert(cells, tern.ui.node("text", { key = "note", truncate = "end", title = note, spans = { tern.ui.span(note, "muted") } }))
	end
	-- the right-hand columns at fixed widths (styles.css), the first of them pushed to the row's end (roundhouse.lead)
	if fit.meta then
		table.insert(cells, tern.ui.node("text", { key = "owner", role = "roundhouse.owner roundhouse.lead", truncate = "end", title = r.owner, spans = { tern.ui.span(r.owner or "", "muted") } }))
		table.insert(cells, tern.ui.node("text", { key = "age", role = "roundhouse.age", wrap = "none", title = if r.age then `updated {r.age} ago` else nil, spans = { tern.ui.span(if r.age then `{r.age} ago` else "", "muted") } }))
	end
	table.insert(cells, tern.ui.node("text", { key = "prio", role = if fit.meta then "roundhouse.prio" else "roundhouse.prio roundhouse.lead", wrap = "none",
		spans = { tern.ui.span(r.priority or "", Issues.PRIORITY_TONE[r.priority] or "muted") } }))
	table.insert(cells, tern.ui.node("row", { key = "status", role = "roundhouse.status" },
		if r.badge then { tern.ui.node("badge", { key = "badge", text = r.badge.text, tone = r.badge.tone, title = r.badge.title }) } else {}))
	local menu = {}
	for _, name in r.menu or {} do
		table.insert(menu, { id = `rowmenu={name} {r.id}`, label = menuLabel(name) })
	end
	local nodes = { tern.ui.node("row", { key = "row", gap = "sm", role = if r.id == state.sel then "roundhouse.issue-picked" else "roundhouse.issue",
		actions = { click = "row=" .. r.id, dblclick = "open-row=" .. r.id, menu = if #menu > 0 then menu else nil } }, cells) }
	if #kids > 0 then
		table.insert(nodes, tern.ui.node("col", { key = "kids", role = if depth + 1 >= Issues.DEEP then "roundhouse.kids roundhouse.deep" else "roundhouse.kids" }, kids))
	end
	return tern.ui.node("col", { key = r.id }, nodes)
end
local function issuesView(state: any): any
	local v, u, f = Issues.of(state), Issues.ui(state), state.filter
	local statuses = { { value = "all", label = "All statuses" } }
	for _, s in v.statuses do
		table.insert(statuses, { value = s, label = s })
	end
	local head = tern.ui.node("row", { key = "head", gap = "sm", align = "center", wrap = true }, {
		tern.ui.node("input", { key = "filter", text = if f then f.text else "", cursor = if f then f.carets.text or u16(f.text) else 0, placeholder = "Filter issues", icon = "search", min = { w = "20ch" } }),
		tern.ui.node("tabs", { key = "sort", variant = "segmented", active = u.sort, items = Issues.SORTS }),
		tern.ui.node("select", { key = "status", value = u.status, options = statuses }),
		if v.doneDays > 0 then tern.ui.node("tabs", { key = "closed", variant = "segmented", active = u.closed, items = Issues.closedItems(v.doneDays) }) else nil,
	})
	if v.error then
		return tern.ui.node("col", { key = "issues", gap = "sm" }, { head, tern.ui.card({ tern.ui.span("Can't read the issues") }, {
			tern.ui.button("Retry", { key = "end", actions = { click = "issues-retry" } }),
			tern.ui.code(v.error),
		}, { key = "error", tone = "error", ["end"] = PAGE .. ".issues.error.end" }) })
	end
	-- the rows drawn come parents first (an ancestor of a drawn row is always drawn), so each one's children are known
	-- once the list has been walked; the nodes are built from the bottom up
	local flat, shown, kids, top, depth, deepest = u.sort == "queue", Issues.rows(state), {}, {}, {}, 0
	for _, x in shown do
		kids[x.at] = {}
	end
	for _, x in shown do
		local up = Issues.up(state, x.row)
		table.insert(if up then kids[up] else top, x)
		depth[x.at] = if up then depth[up] + 1 else 0
		deepest = math.max(deepest, depth[x.at])
	end
	local fit = Issues.fit(state, deepest)
	local function build(list: { any }): { any }
		local out, gutter = {}, false
		for _, x in list do
			gutter = gutter or (x.row.kids > 0 and not flat)
		end
		for _, x in list do
			table.insert(out, Issues.node(state, x, build(kids[x.at]), flat, fit, depth[x.at], gutter))
		end
		return out
	end
	local tree = build(top)
	if #tree == 0 then
		local empty = if #v.rows == 0 or needle(state) then emptyLine(state, "issues") elseif u.status ~= "all" then `No {u.status} issues` elseif flat then "Nothing queued to pick up" else "No open issues"
		tree = { tern.ui.node("text", { key = "empty", spans = { tern.ui.span(empty or "", "muted") } }) }
	end
	-- the tree's role is a list of marks (styles.css): a narrow list's smaller indent, the sheet's padding
	local role = "roundhouse.tree" .. (if fit.narrow then " roundhouse.narrow" else "") .. (if fit.sheeted then " roundhouse.sheeted" else "")
	return tern.ui.node("col", { key = "issues", gap = "sm" }, {
		head,
		tern.ui.node("scroll", { key = "list" }, { tern.ui.node("col", { key = "tree", role = role }, tree) }),
	})
end

-- The Board view: one column per towerView's board column (the project's board.columns, then Done unless doneDays is 0), side by side in a row that
-- scrolls sideways when they don't fit (styles.css; a column never narrower than Issues.BOARD_MIN), each its name and
-- count over its cards, which scroll down on their own. A card (an `issue <dir> <id>` row, the selection Issues and its
-- sheet share): its title, then its id, priority, owner and children closed/total; a warning marker while it waits on a
-- person, a blocked badge naming its open blockers; a Done card its close reason. A click selects it (`row`), a
-- double-click shows a session's tab (`open-row`), a right-click offers its row's menu (`rowmenu`). A failed issue
-- read is an error card with Retry in the columns' place.
Issues.BOARD_MIN = "28ch"
function Issues.boardView(state: any): any
	local v = Issues.of(state)
	if v.error then
		return tern.ui.node("col", { key = "board", gap = "sm" }, { tern.ui.card({ tern.ui.span("Can't read the issues") }, {
			tern.ui.button("Retry", { key = "end", actions = { click = "issues-retry" } }),
			tern.ui.code(v.error),
		}, { key = "error", tone = "error", ["end"] = PAGE .. ".board.error.end" }) })
	end
	local cols = {}
	for _, c in Issues.columns(state) do
		local cards = {}
		for _, x in c.cards do
			local r, k = x.row, x.card
			local meta = { tern.ui.span(r.issue, "mono muted") }
			for _, s in { r.priority or "", r.owner or "", if r.children then r.children .. " children" else "" } do
				if s ~= "" then
					table.insert(meta, tern.ui.span(" · " .. s, "muted"))
				end
			end
			local body = {
				tern.ui.node("text", { key = "title", spans = { tern.ui.span(r.title, if r.closed then "muted" else "strong") } }),
				tern.ui.node("text", { key = "meta", spans = meta }),
			}
			local marks = {}
			if k.warn then
				table.insert(marks, tern.ui.node("text", { key = "warn", spans = { tern.ui.span("● " .. k.warn, "warning") } }))
			end
			if k.blocked then
				table.insert(marks, tern.ui.node("badge", { key = "blocked", text = k.blocked, tone = "error" }))
			end
			if r.closed then
				table.insert(marks, tern.ui.node("text", { key = "note", spans = { tern.ui.span(r.note, "muted") } }))
			end
			if #marks > 0 then
				table.insert(body, tern.ui.node("row", { key = "marks", gap = "sm", wrap = true }, marks))
			end
			local menu = {}
			for _, name in r.menu or {} do
				table.insert(menu, { id = `rowmenu={name} {r.id}`, label = menuLabel(name) })
			end
			table.insert(cards, tern.ui.node("card", { key = r.id, selected = r.id == state.sel, title = r.title,
				actions = { click = "row=" .. r.id, dblclick = "open-row=" .. r.id, menu = menu } }, body))
		end
		local n = #c.cards
		table.insert(cols, tern.ui.node("col", { key = c.id, gap = "sm", grow = 1, basis = 0, min = { w = Issues.BOARD_MIN } }, {
			tern.ui.node("text", { key = "head", spans = { tern.ui.span(c.label .. "  ", "strong"), tern.ui.span(tostring(n), if n == 0 then "muted" else "mono") } }),
			tern.ui.node("scroll", { key = "list", gap = "sm", grow = 1, basis = 0 }, cards),
		}))
	end
	-- while the issue sheet docks over its right side, the columns get room past their end (styles.css), so the selected
	-- card's column, Done's too, can scroll clear of it
	local sheeted = Issues.picked(state) ~= nil and (state.cols or RAIL_COLS) >= RAIL_COLS
	-- the head: how many open issues no column shows (the project's board.columns leave their statuses out)
	local head = if v.hidden > 0 then tern.ui.node("text", { key = "hidden", spans = { tern.ui.span(`{v.hidden} open issue{if v.hidden == 1 then "" else "s"} hidden: their status is in no column`, "muted") } }) else nil
	local row = tern.ui.node("row", { key = "cols", gap = "md", align = "stretch", grow = 1, basis = 0, role = if sheeted then "roundhouse.sheeted" else nil }, cols)
	return tern.ui.node("col", { key = "board", gap = "sm" }, if head then { head, row } else { row })
end

H.issuesView = issuesView
