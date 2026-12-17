--!strict
-- The Project block's inspector: one issue or parent, the same wherever it was selected (Tree, List, Board, Queue,
-- Needs you), drawn with tern.kit into the caller's sheet (browser.luau, queue.luau, requests.luau). Its head stays
-- while sections change: Back (narrow; names the collection it replaces), the parent's title (a press inspects it) and
-- qualified id, Discuss (discuss.luau), the title, the ticket status · what happens now or needs you · priority, and
-- the Issue, Comments and History tabs (←/→ move between them), each with a muted count once read. It reads and runs
-- nothing: it draws the caller's row and the host half's detail (`roundhouse issue <id> --json`, bounded by
-- tern/host/dashboard.luau) and sends data the host half checks:
-- - issue-retry "<dir>\n<id>": Retry on a failed read;
-- - comment "<dir>\n<id>\n<seq>\n<text>": Comment (or ⌘↵ in the field);
-- - reply "<dir>\n<id>\n<seq>\n<c:handle>\n<text>": Post reply to the comment its Reply chose (kata's threading). The
--   target is checked first: one no longer on the issue disables Post reply and says so, draft kept. One post at a time
--   per issue (the host half's too): while one is on its way its text and target can't change. A failure, or a refusal
--   before anything ran (the host half ends the post failed, saying why), gives the draft and target back with the
--   reason; nothing is resent until Post is pressed. Neither changes the issue's status: a comment never releases a
--   hold, and the field says so while the issue waits on a person;
-- - label, labels, issue-act events of the labels, attachments and actions shared with the dashboard's sheet
--   (issue-sheet.luau's Sheet.labels, Sheet.files, Sheet.foot).
-- Issue tab: what it asks of you first (decide.luau's panel), where the loop has it (queue place or why held back, with
-- the issue it shares files with a press away), description, acceptance criteria, work children (each with its status
-- as the list draws it: Inspector.state of the list's row, which knows what the loop does, else of the detail's, kata's
-- alone; Unknown when neither says), Blocked by, Blocks,
-- Publication (publication.luau), labels, attachments, actions. Comments: oldest first, Reply on each (a reply quotes
-- its comment), then the field. History: attempts newest first, newest open, rest folded: role, outcome, duration,
-- cost; opened: model, why sent back, handoff, blocker, what verified, commit, branch, worktree, run, diagnostics.
-- Unknown is never drawn as zero: an unrecorded cost or model says so, as does a checkout whose session records can't
-- be read. Kept per this pane, by project and issue: the section shown (per project), each issue's draft (text, caret,
-- reply target), open attempts; a reload restores the section and drafts (Inspector.saved).
-- Issue text (body, comments, handoffs) is kata's and the agents', untrusted: plain wrapped text, never
-- anything that runs.
local kit = tern.kit
local Sheet = require("issue-sheet")
local Decide = require("decide")
local Discuss = require("discuss")
local Publication = require("publication")
local Run = require("run")

local Inspector = {}

local PRI = { "Urgent", "High", "Normal", "Low", "Lowest" }
local TICKETS = { backlog = "Backlog", todo = "To do", ["in-progress"] = "In progress", blocked = "Blocked", closed = "Closed" }
local TABS = { { id = "issue", label = "Issue" }, { id = "comments", label = "Comments" }, { id = "history", label = "History" } }
local RETURNED = { review = "Review asked for changes", verification = "A check failed", conflict = "Its branch had a merge conflict" }
local KINDS = { reply = "Replying to", supersede = "Superseding", refute = "Refuting", confirm = "Confirming" }
local CRITERIA = { passed = { "check", "success" }, ["needs-work"] = { "wrench", "warning" }, ["not-reviewed"] = { "ring", "muted" }, closed = { "minus", "muted" } }
-- An activity's symbol and tone: working ones in the accent, waiting ones muted.
local ACTIVITY = {
	implementing = { "code", "accent" },
	revising = { "pen", "accent" },
	reworking = { "pen", "accent" },
	fixing = { "wrench", "accent" },
	rebasing = { "rebase", "accent" },
	reviewing = { "eye", "accent" },
	merging = { "merge", "accent" },
	verifying = { "check", "accent" },
	["awaiting-verification"] = { "clock", "muted" },
	["awaiting-review"] = { "eye", "muted" },
	["awaiting-revision"] = { "undo", "muted" },
	["awaiting-fix"] = { "wrench", "muted" },
	["awaiting-rebase"] = { "rebase", "muted" },
	["sent-back"] = { "undo", "muted" },
	["awaiting-approval"] = { "shield", "muted" },
	["awaiting-merge"] = { "merge", "muted" },
	interrupted = { "slash-circle", "warning" },
	unknown = { "slash-circle", "muted" },
	run = { "activity", "accent" }, -- a Manual Run's own issue (src/tower/runs.js markRuns)
	["run-wait"] = { "clock", "muted" },
}
-- What a hold that needs you says: the request itself, not its plumbing.
local HOLD = { question = { "help", "Question" }, approval = { "file-code", "Proposal" } }

-- A row's status (an issues view row, or a child of the detail, which has the same fields): { icon (a glyph, or "ring":
-- Ready's open circle), label, tone, keep (its text stays at any width: what needs you) }, nil for an issue with none.
-- Every collection and the inspector's children draw this one.
function Inspector.state(r: any): any
	if r.closed then
		return { icon = if r.note == "Done" then "check" else "minus", label = r.note or "Closed", tone = "muted" }
	elseif r.attention then
		local h = HOLD[r.hold or ""] or { "warn", "Needs you" }
		return { icon = h[1], label = h[2], tone = "warning", keep = true }
	elseif r.activity and ACTIVITY[r.activity.key] then
		local a = ACTIVITY[r.activity.key]
		return { icon = a[1], label = r.activity.label, tone = a[2] }
	elseif r.blockers then
		return { icon = "lock", label = `Blocked by {r.blockers}`, tone = "muted" }
	elseif r.held then
		return { icon = "lock", label = "Held back", tone = "muted", why = r.held }
	elseif r.ticket == "blocked" then
		return { icon = "lock", label = "Blocked", tone = "muted" }
	elseif r.ticket == "todo" then
		return { icon = "ring", label = "Ready", tone = "muted" }
	elseif r.ticket == "backlog" then
		return { icon = "inbox", label = "Not scheduled", tone = "muted" }
	elseif r.ticket == "in-progress" then
		return { icon = "activity", label = "In progress", tone = "muted" }
	end
	return nil
end

local tabs: { [string]: string } = {} -- the section shown, by project
local drafts: { [string]: any } = {} -- each issue's draft { text, caret, to (the c:handle it answers) }, by dir .. "\n" .. id
local sent: { [string]: number } = {} -- each issue's post on its way: its seq
local folds: { [string]: boolean } = {} -- an attempt opened (true) or folded (false), by dir\nid\nrun
local seq = 0

local function trim(s: string): string
	return string.match(s, "^%s*(.-)%s*$") or ""
end

local function text(s: any): string
	return if type(s) == "string" or type(s) == "number" then tostring(s) else ""
end

-- What a reload keeps: sections shown and each draft, one on its way too (whether it posts is unknown to a reload; host
-- half drops it from what it keeps once it posted).
function Inspector.saved(): any
	local out = { tabs = tabs, drafts = {} }
	for k, d in drafts do
		if d.text ~= "" or d.to then
			out.drafts[k] = d
		end
	end
	return out
end

function Inspector.restore(t: any)
	t = if type(t) == "table" then t else {}
	for dir, id in (if type(t.tabs) == "table" then t.tabs else {}) do
		if type(dir) == "string" and (id == "issue" or id == "comments" or id == "history") then
			tabs[dir] = id
		end
	end
	for k, d in (if type(t.drafts) == "table" then t.drafts else {}) do
		if type(k) == "string" and type(d) == "table" and type(d.text) == "string" then
			drafts[k] = { text = d.text, caret = if type(d.caret) == "number" then d.caret else nil, to = if type(d.to) == "string" then d.to else nil }
		end
	end
end

local function span(ms: number): string
	local m = math.floor(ms / 60000 + 0.5)
	if m < 1 then
		return "<1 min"
	elseif m < 60 then
		return `{m} min`
	end
	return `{m // 60} h {m % 60} min`
end

local function money(n: number): string
	return string.format("$%.2f", n)
end

local function when(at: any): string
	local s = text(at)
	return if s == "" then "" else `{string.sub(s, 1, 10)} {string.sub(s, 12, 16)}`
end

local function heading(parent: any, key: string, label: string, count: string?)
	local h = kit.el(parent, key, "div", { class = "rhq-h" })
	kit.el(h, "t", "span", { text = label })
	if count then
		kit.el(h, "n", "span", { class = "rhs-count", text = count })
	end
end

-- s: { dir, row (the issues view's, or one caller made for issue it doesn't list), ref (its qualified id), up ({ id,
-- title } of its parent in the list, or nil), state (Inspector.state's), detail (the host half's, or nil before its first
-- answer), session, listed (id -> whether list has it), rowOf (id -> the list's row, or nil), go (ui, id), back (ui),
-- from (the collection Back returns to: Issues when nil), need (decide.luau's need for this issue, or nil), queue (its
-- place: { rank, role } while it's a
-- pick, { held = { kind, why, with } } while it's held back, else nil), stopped (the loop is stopped), title (id -> a
-- listed issue's title), dialogKey (where caller draws Decide.dialog), send (ui, key, ev, value), needSend (ui, key,
-- op, id, extra), render (ui), link (ui: Graph's Link from this issue, while Graph shows it; nil elsewhere) }. Returns
-- inspector's node.
function Inspector.draw(parent: any, s: any): any
	local r, d = s.row, s.detail
	local id = r.issue
	local k = s.dir .. "\n" .. id
	local v = if d and type(d.data) == "table" then d.data else nil
	local tab = tabs[s.dir] or "issue"
	-- what host half says of a post on its way: once posted its draft goes; a failure keeps it
	if d and d.post and d.post.seq == sent[k] and d.post.state ~= "busy" then
		if d.post.state == "done" then
			drafts[k] = nil
		end
		sent[k] = nil
	end
	local box = kit.el(parent, "issue", "div", { class = "rhq", ["aria-label"] = `Issue {s.ref}` })

	-- head: Back, parent and id, title, status line, tabs
	local head = kit.el(box, "head", "div", { class = "rhq-head" })
	local nav = kit.el(head, "nav", "div", { class = "rhq-nav" })
	kit.button(nav, "back", { class = "rhd-button rhp-back", title = `Back to {s.from or "Issues"} (Esc)`, on = {
		click = function(ui: PaneUI, _ev: PaneEvent)
			s.back(ui)
		end,
	} }, "back", s.from or "Issues")
	if s.up then
		kit.button(nav, "up", { class = "rhq-crumb", title = `Inspect {s.up.title}`, disabled = not s.listed(s.up.id), on = {
			click = function(ui: PaneUI, _ev: PaneEvent)
				s.go(ui, s.up.id)
			end,
		} }, nil, s.up.title)
		kit.glyph(nav, "sep", "chev-r", "rhq-sep")
	end
	kit.el(nav, "ref", "span", { class = "rhq-ref", text = s.ref })
	local title = if v and type(v.title) == "string" then v.title else r.title
	kit.el(head, "title", "div", { class = "rhq-title", role = "heading", ["aria-level"] = "2", text = title })
	local line = kit.el(head, "line", "div", { class = "rhq-line" })
	local ticket = if r.closed then (r.note or "Closed") else TICKETS[r.ticket or ""]
	local status = {}
	if ticket then
		kit.el(line, "ticket", "span", { text = ticket })
		table.insert(status, ticket)
	end
	local st = s.state
	if st and st.label ~= ticket and not r.closed then
		-- a Run's own state on its issue is the Run line's (Run.line, under this one): said once, there
		if not (r.activity and r.activity.run) then
			kit.el(line, "now", "span", { class = "rhq-now", ["data-tone"] = st.tone, text = st.label, title = st.why })
		end
		table.insert(status, st.label)
	end
	-- reason: what issue's attention says (the detail's), else what holds it back
	local why = if v and type(v.attention) == "table" and type(v.attention.message) == "string" then v.attention.message
		elseif st and type(st.why) == "string" then st.why else ""
	Discuss.button(nav, { dir = s.dir, id = id, ref = s.ref, title = title, status = if #status > 0 then table.concat(status, " · ") else "Open",
		why = if #why > 200 then string.sub(why, 1, (utf8.offset(why, 198) or 199) - 1) .. "…" else why, render = s.render })
	Run.button(nav, { dir = s.dir, id = id, title = title, pub = v and v.publication })
	if s.link then
		kit.button(nav, "link", { class = "rhd-button rhq-link-b", title = "Link this issue to another: choose it in the graph", on = {
			click = function(ui: PaneUI, _ev: PaneEvent)
				s.link(ui)
			end,
		} }, nil, "Link")
	end
	local n = if type(r.priority) == "string" then tonumber(string.sub(r.priority, 2)) else nil
	if n and PRI[n + 1] then
		local p = kit.el(line, "prio", "span", { class = "rhq-prio", ["data-urgent"] = n == 0 })
		if n == 0 then
			kit.el(p, "flag", "span", { class = "rhp-flag", ["aria-hidden"] = "true" })
		end
		kit.el(p, "t", "span", { text = PRI[n + 1] })
	end
	Run.line(head, id)
	local comments = if v and type(v.comments) == "table" then v.comments else {}
	local h = if v and type(v.history) == "table" then v.history else nil
	local counts = {
		comments = if v then tostring(#comments + (tonumber(v.earlier) or 0)) else nil,
		history = if h and type(h.attempts) == "table" then tostring(#h.attempts + (tonumber(h.more) or 0) + Run.count(id)) else nil,
	}
	local strip = kit.el(head, "tabs", "div", { class = "rhq-tabs", role = "tablist", ["aria-label"] = "Issue sections", keys = { left = "prev", right = "next" }, on = {
		shortcut = function(ui: PaneUI, ev: PaneEvent)
			local at = 1
			for i, t in TABS do
				if t.id == tab then
					at = i
				end
			end
			local to = TABS[(at + (if ev.value == "next" then 0 else -2)) % #TABS + 1].id
			tabs[s.dir] = to
			s.render(ui)
			ui.focus(`{ev.key}/{to}`)
		end,
	} })
	for _, t in TABS do
		local b = kit.el(strip, t.id, "button", { class = "rhq-tab", type = "button", role = "tab", ["aria-selected"] = if t.id == tab then "true" else "false",
			tabindex = if t.id == tab then "0" else "-1", on = {
				click = function(ui: PaneUI, _ev: PaneEvent)
					tabs[s.dir] = t.id
					s.render(ui)
				end,
			} })
		kit.el(b, "t", "span", { text = t.label })
		if counts[t.id] then
			kit.el(b, "n", "span", { class = "rhs-count", text = counts[t.id] })
		end
	end

	local pane = kit.el(box, tab, "div", { class = "rhq-pane", role = "tabpanel", ["aria-label"] = tab })
	if tab == "issue" then
		-- what it asks of you, then where loop has it: drawn before its detail is read
		if s.need then
			Decide.panel(pane, s.need, { render = s.render, send = s.needSend, dialogKey = s.dialogKey, history = function(ui: PaneUI)
				tabs[s.dir] = "history"
				s.render(ui)
				ui.focus(`{strip.key}/history`)
			end })
		end
		local qn = s.queue
		if qn then
			local note = kit.el(pane, "queue", "div", { class = "rhq-note", role = "note" })
			kit.el(note, "sym", "span", { class = "rhp-sym", icon = if qn.held then (if qn.held.kind == "collision" then "file-code" else "lock") else "sliders", ["aria-hidden"] = "true" })
			local t = kit.el(note, "t", "div", { class = "rhq-note-text" })
			if qn.held then
				kit.el(t, "title", "div", { class = "rhq-note-title", text = "Held back" })
				kit.el(t, "why", "div", { class = "rhq-quiet", text = text(qn.held.why) })
			else
				kit.el(t, "title", "div", { class = "rhq-note-title", text = `#{qn.rank} in queue · {qn.role}` })
				kit.el(t, "why", "div", { class = "rhq-quiet", text = (if qn.rank == 1 then "Next when the loop picks up work." else `{qn.rank - 1} issue{if qn.rank == 2 then "" else "s"} go first.`)
					.. (if s.stopped then " The loop is stopped: it starts here once it runs." else "") })
			end
		end
	end
	if tab == "history" then
		Run.history(pane, id) -- the Runs' own record: the status read's, not this issue's detail
	end
	if d and d.error then
		local err = kit.el(pane, "error", "div", { class = "rhd-banner", role = "status", ["data-tone"] = "error" })
		kit.el(err, "why", "span", { class = "rhd-banner-text", text = d.error })
		kit.button(err, "retry", { class = "rhd-button", on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				s.send(ui, ev.key, "issue-retry", `{s.dir}\n{id}`)
			end,
		} }, nil, "Retry")
		return box
	elseif not v then
		kit.el(pane, "loading", "div", { class = "rhs-more", role = "status", text = if s.listed(id) then `Reading {s.ref}…` else `{s.ref} isn't in this project's issue list now.` })
		return box
	end

	-- a related issue: its title (a press inspects it, when the list has it) and its status, with its symbol when st
	-- (Inspector.state's) gives one
	local function rel(at: any, key: string, x: any, status: string, st: any?)
		local listed = s.listed(x.id)
		local title = if type(x.title) == "string" then x.title else x.id
		local b = kit.el(at, key, "button", { class = "rhq-rel", type = "button", disabled = not listed,
			title = if listed then `Inspect {title}` else `{x.id} isn't in this list`, on = {
				click = function(ui: PaneUI, _ev: PaneEvent)
					s.go(ui, x.id)
				end,
			} })
		if st then
			kit.el(b, "sym", "span", { class = if st.icon == "ring" then "rhp-sym rhp-ring" else "rhp-sym", icon = if st.icon == "ring" then nil else st.icon,
				["data-tone"] = st.tone, ["aria-hidden"] = "true" })
		end
		kit.el(b, "title", "span", { class = "rhq-rel-title", text = title })
		if status ~= "" then
			kit.el(b, "status", "span", { class = "rhq-rel-status", text = status })
		end
	end

	if tab == "issue" then
		-- session a collision waits for, a press away
		local held = s.queue and s.queue.held
		if held and held.kind == "collision" and type(held.with) == "table" and #held.with > 0 then
			local sec = kit.el(pane, "shares", "section", { class = "rhq-section" })
			heading(sec, "h", "Shares files with")
			for i, other in held.with do
				rel(sec, `{i}`, { id = other, title = s.title(other) }, "In flight")
			end
		end
		local desc = kit.el(pane, "desc", "section", { class = "rhq-section" })
		heading(desc, "h", "Description")
		if text(v.body) ~= "" then
			kit.el(desc, "body", "div", { class = "rhq-text", text = v.body })
		else
			kit.el(desc, "body", "div", { class = "rhs-more", text = "No description" })
		end
		local crit = if type(v.criteria) == "table" then v.criteria else {}
		local isCriterion = {}
		if #crit > 0 then
			local sec = kit.el(pane, "criteria", "section", { class = "rhq-section", role = "list", ["aria-label"] = "Acceptance criteria" })
			heading(sec, "h", "Acceptance criteria")
			for _, c in crit do
				if type(c) == "table" and type(c.id) == "string" then
					isCriterion[c.id] = true
					local look = CRITERIA[c.state] or CRITERIA["not-reviewed"]
					local row = kit.el(sec, c.id, "div", { class = "rhq-crit", role = "listitem" })
					if look[1] == "ring" then
						kit.el(row, "sym", "span", { class = "rhp-sym rhp-ring", ["data-tone"] = look[2], ["aria-hidden"] = "true" })
					else
						kit.el(row, "sym", "span", { class = "rhp-sym", icon = look[1], ["data-tone"] = look[2], ["aria-hidden"] = "true" })
					end
					local txt = kit.el(row, "t", "div", { class = "rhq-crit-text" })
					kit.el(txt, "title", "div", { text = text(c.title) })
					kit.el(txt, "state", "div", { class = "rhq-quiet", text = text(c.label) })
				end
			end
		end
		local kids, closed = {}, 0
		for _, c in (if type(v.children) == "table" then v.children else {}) do
			if type(c) == "table" and type(c.id) == "string" and not isCriterion[c.id] then
				table.insert(kids, c)
				closed += if c.closed then 1 else 0
			end
		end
		if #kids > 0 then
			local sec = kit.el(pane, "children", "section", { class = "rhq-section" })
			heading(sec, "h", "Children", `{closed}/{#kids}`)
			for i, c in kids do
				-- the list's row knows what the loop does (a live session, its check, a followed pull request); the detail's only kata
				local listedRow = if s.rowOf and not c.closed then s.rowOf(c.id) else nil
				local st = (listedRow and Inspector.state(listedRow)) or Inspector.state(c)
				rel(sec, `{i}`, c, if st then st.label else "Unknown", st or { icon = "slash-circle", tone = "muted" })
			end
		end
		for _, part in { { "blockedBy", "Blocked by" }, { "blocks", "Blocks" } } do
			local list = if type(v[part[1]]) == "table" then v[part[1]] else {}
			if #list > 0 then
				local sec = kit.el(pane, part[1], "section", { class = "rhq-section" })
				heading(sec, "h", part[2])
				for i, x in list do
					if type(x) == "table" and type(x.id) == "string" then
						rel(sec, `{i}`, x, if x.open then "Open" else "Closed")
					end
				end
			end
		end
		Publication.summary(pane, { dir = s.dir, issue = id, pub = v.publication, render = s.render })
		local more = kit.el(pane, "more", "section", { class = "rhq-section" })
		Sheet.labels(more, s)
		Sheet.files(more, s)
		Sheet.foot(more, s)
	elseif tab == "comments" then
		local byRef = {}
		for _, c in comments do
			if type(c) == "table" and type(c.ref) == "string" then
				byRef[c.ref] = c
			end
		end
		local function excerpt(c: any): string
			local t = string.gsub(text(c.body), "%s+", " ")
			return if #t > 160 then string.sub(t, 1, 157) .. "…" else t
		end
		local draft = drafts[k] or { text = "" }
		local posting = d.post ~= nil and d.post.state == "busy"
		local busy = posting or sent[k] ~= nil
		local shut = if r.closed then Sheet.SHUT else nil
		if (tonumber(v.earlier) or 0) > 0 then
			kit.el(pane, "earlier", "div", { class = "rhs-more", text = `{v.earlier} earlier comment{if v.earlier == 1 then "" else "s"} not shown: Open issue shows them` })
		elseif #comments == 0 then
			kit.el(pane, "none", "div", { class = "rhs-more", text = "No comments yet" })
		end
		local list = kit.el(pane, "list", "div", { class = "rhq-comments" })
		for i, c in comments do
			if type(c) == "table" then
				local item = kit.el(list, if type(c.id) == "string" then c.id else `{i}`, "article", { class = "rhq-comment", ["data-target"] = draft.to ~= nil and draft.to == c.ref })
				local top = kit.el(item, "by", "div", { class = "rhq-by" })
				kit.el(top, "author", "span", { class = "rhq-author", text = text(c.author) })
				kit.el(top, "at", "span", { class = "rhq-quiet", text = when(c.at) })
				if type(c.ref) == "string" then
					kit.button(top, "reply", { class = "rhq-link", title = shut or (if busy then "Wait for the post on its way" else `Reply to {text(c.author)}`), disabled = shut ~= nil or busy, on = {
						click = function(ui: PaneUI, _ev: PaneEvent)
							local dr = drafts[k] or { text = "" }
							dr.to = c.ref
							drafts[k] = dr
							s.render(ui)
							ui.focus(`{pane.key}/compose/field`)
						end,
					} }, nil, "Reply")
				end
				if type(c.reply) == "table" then
					local target = byRef[c.reply.ref or ""] or c.reply
					kit.el(item, "quote", "div", { class = "rhq-quote", text = `{KINDS[c.reply.kind or "reply"] or "Replying to"} {text(target.author)}: {excerpt(target)}` })
				end
				kit.el(item, "text", "div", { class = "rhq-text", text = text(c.body) })
			end
		end

		-- field: Comment, or Post reply while it answers a comment; ⌘↵ posts
		local target = if draft.to then byRef[draft.to] else nil
		local stale = draft.to ~= nil and target == nil
		local function post(ui: PaneUI, key: string)
			local dr = drafts[k]
			if shut or posting or sent[k] or not dr or trim(dr.text) == "" or (dr.to and not byRef[dr.to]) then
				return
			end
			seq += 1
			sent[k] = seq
			if dr.to then
				s.send(ui, key, "reply", `{s.dir}\n{id}\n{seq}\n{dr.to}\n{dr.text}`)
			else
				s.send(ui, key, "comment", `{s.dir}\n{id}\n{seq}\n{dr.text}`)
			end
			s.render(ui)
		end
		local compose = kit.el(pane, "compose", "div", { class = "rhq-compose" })
		if draft.to then
			local bar = kit.el(compose, "to", "div", { class = "rhq-replying" })
			kit.el(bar, "t", "span", { class = "rhq-replying-text", text = if target then `Replying to {text(target.author)}: {excerpt(target)}` else "The comment this answers is no longer on the issue" })
			kit.button(bar, "cancel", { class = "rhq-link", title = if busy then "Wait for the post on its way" else "Comment without replying", disabled = busy, on = {
				click = function(ui: PaneUI, _ev: PaneEvent)
					draft.to = nil
					s.render(ui)
					ui.focus(`{compose.key}/field`)
				end,
			} }, nil, "Cancel")
		end
		kit.el(compose, "field", "textarea", { class = "rhi-input", rows = 3, placeholder = if draft.to then "Write a reply…" else "Write a comment…",
			["aria-label"] = if draft.to then "Reply" else `Comment on {s.ref}`, value = draft.text, disabled = shut ~= nil or busy, title = shut,
			keys = { ["cmd+enter"] = "post" }, on = {
				input = function(ui: PaneUI, ev: PaneEvent)
					local dr = drafts[k] or { text = "" }
					local empty = trim(dr.text) == ""
					dr.text, dr.caret = ev.value, ev.caret
					drafts[k] = dr
					if empty ~= (trim(ev.value) == "") then
						s.render(ui) -- the post button's disabled state follows: no draw per key otherwise
					end
				end,
				shortcut = function(ui: PaneUI, ev: PaneEvent)
					post(ui, ev.key)
				end,
			} })
		local foot = kit.el(compose, "foot", "div", { class = "rhq-compose-foot" })
		local held = r.attention ~= nil or r.hold ~= nil or r.ticket == "blocked"
		kit.el(foot, "note", "span", { class = "rhq-quiet", text = if held then "A comment won't release this hold." else "⌘↵ posts" })
		local label = if busy then "Posting…" elseif draft.to then "Post reply" else "Comment"
		kit.button(foot, "post", { class = "rhd-button", disabled = shut ~= nil or busy or stale or trim(draft.text) == "",
			title = shut or (if stale then "Choose another comment, or Cancel to comment without replying" elseif trim(draft.text) == "" then "Type something first" else "⌘↵"), on = {
				click = function(ui: PaneUI, ev: PaneEvent)
					post(ui, ev.key)
				end,
			} }, nil, label)
		if d.post and d.post.state == "failed" and drafts[k] then
			kit.el(compose, "error", "div", { class = "rhi-error", role = "alert", text = text(d.post.error) })
		end
	else
		if not h then
			kit.el(pane, "unknown", "div", { class = "rhs-more", text = "Roundhouse can't read this checkout's session records, so its attempts are unknown." })
			return box
		end
		local attempts = if type(h.attempts) == "table" then h.attempts else {}
		if #attempts == 0 then
			kit.el(pane, "none", "div", { class = "rhs-more", text = "No session has worked on this issue yet." })
			return box
		end
		local running = 0
		for _, a in attempts do
			running += if a.running then 1 else 0
		end
		local done = #attempts - running
		local parts = { `{done} finished session{if done == 1 then "" else "s"}` }
		if done > 0 then
			table.insert(parts, span(tonumber(h.ran) or 0))
		end
		table.insert(parts, if type(h.cost) ~= "number" then "cost unknown"
			elseif (tonumber(h.unknownCost) or 0) > 0 then `{money(h.cost)} + {h.unknownCost} unknown` else money(h.cost))
		if running > 0 then
			table.insert(parts, `{running} running`)
		end
		kit.el(pane, "sum", "div", { class = "rhq-quiet rhq-sum", text = table.concat(parts, " · ") })
		local list = kit.el(pane, "list", "div", { class = "rhq-attempts" })
		for i, a in attempts do
			local key = if type(a.run) == "string" then a.run else `{i}`
			local fk = `{k}\n{key}`
			local open = if folds[fk] == nil then i == 1 else folds[fk]
			local item = kit.el(list, key, "div", { class = "rhq-attempt" })
			local b = kit.el(item, "head", "button", { class = "rhq-attempt-head", type = "button", ["aria-expanded"] = if open then "true" else "false", on = {
				click = function(ui: PaneUI, _ev: PaneEvent)
					folds[fk] = not open
					s.render(ui)
				end,
			} })
			kit.glyph(b, "chev", "chev-r", if open then "rhp-chev open" else "rhp-chev")
			local l = kit.el(b, "l", "span", { class = "rhq-attempt-l" })
			kit.el(l, "label", "span", { class = "rhq-attempt-label", text = text(a.label) })
			kit.el(l, "outcome", "span", { class = "rhq-quiet", text = text(a.outcome) })
			local rt = kit.el(b, "r", "span", { class = "rhq-attempt-r" })
			kit.el(rt, "ran", "span", { class = "rhq-attempt-label", text = if a.running then "running" elseif type(a.ran) == "number" then span(a.ran) else "time unknown" })
			kit.el(rt, "cost", "span", { class = "rhq-quiet", text = if type(a.cost) == "number" then money(a.cost) else "cost unknown" })
			if open then
				local body = kit.el(item, "body", "div", { class = "rhq-attempt-body" })
				if text(a.message) ~= "" then
					kit.el(body, "message", "div", { class = "rhq-text", text = a.message })
				end
				local facts = kit.el(body, "facts", "dl", { class = "rhq-facts" })
				local function fact(key2: string, label2: string, value: string, mono: boolean?)
					if value ~= "" then
						kit.el(facts, key2 .. "-l", "dt", { text = label2 })
						kit.el(facts, key2, "dd", { class = if mono then "rhq-mono" else nil, text = value })
					end
				end
				fact("model", "Model", if text(a.model) ~= "" then a.model else "not recorded", text(a.model) ~= "")
				fact("returned", "Sent back", RETURNED[a.cause or ""] or "")
				fact("blocker", "Blocker", text(a.blocker))
				fact("started", "Started", when(a.start))
				local verified = {}
				for _, c in (if type(a.criteria) == "table" then a.criteria else {}) do
					table.insert(verified, `{c.id} {if c.result == "passed" then "passed" else "failed"}`)
				end
				fact("criteria", "Criteria", table.concat(verified, ", "))
				fact("evidence", "Evidence", table.concat(if type(a.evidence) == "table" then a.evidence else {}, "\n"), true)
				fact("commit", "Commit", string.sub(text(a.commit), 1, 12), true)
				fact("branch", "Branch", text(v.branch), true)
				fact("worktree", "Worktree", text(a.worktree), true)
				fact("run", "Run", text(a.run), true)
				fact("notes", "Diagnostics", table.concat(if type(a.notes) == "table" then a.notes else {}, "\n"))
			end
		end
		if (tonumber(h.more) or 0) > 0 then
			kit.el(pane, "more", "div", { class = "rhs-more", text = `{h.more} older session{if h.more == 1 then "" else "s"} not shown` })
		end
	end
	return box
end

return Inspector
