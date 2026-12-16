--!strict
-- The roundhouse.loops block's Issues tab (tern/ui/dashboard/issues.luau) and issue sheet (tern/ui/dashboard/issue-sheet.luau) on the fake SDK, with the
-- host (tern/host/dashboard.luau) holding the watcher's answer and running `roundhouse issue`: the tree (Queue's picks with
-- their places, the other sorts' hierarchy, folding, the filter, status and closed controls, held reasons), selection and
-- keys through new answers, row menus, the sheet (facts, labels, relations, attachments, body, comments) and its writes
-- (comments, labels, locked labels, failures), the drafts kept through answers, removed rows, stale reads, narrow Back, a
-- large list, and the events checked.
-- FIXTURES `iss*` are real towerView answers (test/tern/ui/dashboard/issues.fixtures.js).
local fake, FIXTURES = ...
local case, eq, same, yes, has, lacks = fake.case, fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local decode, encode = fake.jsonDecode, fake.jsonEncode

local ALPHA = "/r/alpha"
local TOOL = "/plugin/bin/roundhouse" -- the fake's plugin dir is /plugin
local ISS = "shell/body/page/tab/issues"
local LIST = ISS .. "/body/list"
local SHEET = ISS .. "/body/sheet"
local DETAIL = SHEET .. "/issue"
local LIMITS = decode(FIXTURES["iss-limits"])


-- `roundhouse issue <id> --json`'s answer for id, as src/issues/issue.js prints it, with over's fields.
local function detail(id: string, over: any?): string
	local d: any = { id = id, title = "Port the rows", status = "building", owner = "generator", priority = 2, labels = { "urgent", "source" },
		created = "2026-11-01T10:00:00Z", updated = "2026-12-01T10:00:00Z",
		parent = { id = "p1", title = "Rebuild the tree" }, children = { { id = "g1", title = "Keys for the rows", status = "ready" } },
		blockedBy = {}, blocks = { { id = "z9", title = "Somewhere else", open = true } }, attachments = { { id = "f1", name = "plan.pdf", size = 2048 } },
		body = "Port every row.\nKeep the keys.", comments = { { author = "andy", at = "2026-12-01T10:20:00Z", body = "First pass looks right" } } }
	for k, v in over or {} do
		d[k] = v
	end
	return encode(d)
end

-- The host with the projects listed and the watcher's first answer `fixture`, the block (pane 5) opened on alpha's Issues
-- tab; reads of `roundhouse issue` answered from details ({ [id]: its --json answer }) unless reads is false.
-- Returns the mount and the block.
local function scene(w: any, fixture: string, details: any?, reads: boolean?): (any, any)
	if reads ~= false then
		w.respond(function(call)
			if call.argv[3] == "issue" and call.argv[5] == "--json" then
				local d = (details or {})[call.argv[4]]
				return if d then { stdout = d } else { status = 1, stderr = `roundhouse issue: kata doesn't know {call.argv[4]} in this project` }
			end
			return if table.find(call.argv, "supervise") then { status = 0, stdout = '{"projects":[]}' } else nil
		end)
	end
	w.kv.set("projects", { { path = ALPHA }, { path = "/r/beta" } })
	w.kv.set("dashboard", { entry = ALPHA, tab = "issues", rail = 2400 })
	w.load("host")
	local b = w.open(5)
	w.flush()
	w.say(w.children[1], FIXTURES[fixture])
	return b.mount, b
end

-- The watcher's next answer.
local function answer(w: any, fixture: string)
	w.say(w.children[1], FIXTURES[fixture])
	w.flush()
end

-- The targets the block asked its window to open.
local function opens(w: any): { string }
	local out = {}
	for _, e in w.events do
		if e.open then
			table.insert(out, e.open)
		end
	end
	return out
end

local function textOf(n: any): string
	local parts = {}
	local function walk(x: any)
		if x.text ~= "" then
			table.insert(parts, x.text)
		end
		for _, c in x.children do
			walk(c)
		end
	end
	walk(n)
	return table.concat(parts, " ")
end

-- The rows drawn, each "<id>" (+ " ~" muted, " >" a folded parent), in order.
local function rows(m: any): { string }
	local out = {}
	for _, c in m.node(LIST).children do
		if c.attrs.role == "treeitem" then
			table.insert(out, string.match(c.key, "[^/]+$") .. (if c.attrs["data-muted"] then " ~" else "") .. (if c.attrs["aria-expanded"] == "false" then " >" else ""))
		end
	end
	return out
end

local function row(id: string): string
	return `{LIST}/{id}`
end

-- The tool's runs, each its arguments after `bun <tool>`, joined with spaces.
local function runs(w: any): { string }
	local out = {}
	for _, c in w.calls do
		if c.argv[1] == "bun" and c.argv[2] == TOOL then
			table.insert(out, table.concat(c.argv, " ", 3))
		end
	end
	return out
end

-- ---- the tree

case("the Issues tab draws the project's file: Queue lists the loop's picks flat with their places; nothing runs and nothing is claimed", function(w)
	local m, b = scene(w, "iss")
	same(rows(m), { "c2", "u1" }, "the picks, in pick order")
	has(textOf(m.node(row("c2"))), "c2 Port the sheet #1", "its place")
	has(textOf(m.node(row("u1"))), "u1 Ünïcödé 🚀 wide title", "a long Unicode title")
	yes(string.find(m.node(row("u1")).attrs.title, "wide title wide title", 1, true), "its whole title as the tooltip")
	eq(#w.calls, 0, "reading the issues runs nothing: no claim, no queue read")
end)

case("the other sorts draw the tree: nested parents, held reasons, owners, a blocked badge, closed issues on request, a parent folding", function(w)
	local m, b = scene(w, "iss")
	m.click(ISS .. "/head/sort/priority")
	eq(m.node(ISS .. "/head/sort/priority").attrs["aria-pressed"], "true", "Priority pressed")
	same(rows(m), { "p1", "c1", "g1", "c2", "a1", "b1", "u1" }, "every open issue, each child under its parent")
	same({ m.node(row("p1")).attrs["aria-level"], m.node(row("c1")).attrs["aria-level"], m.node(row("g1")).attrs["aria-level"] }, { "1", "2", "3" }, "their depths")
	has(textOf(m.node(row("g1"))), "held: blocked by c2", "a held issue says why")
	has(textOf(m.node(row("c1"))), "generator", "its owner")
	has(textOf(m.node(row("b1"))), "blocked", "a blocked one's badge")
	has(textOf(m.node(row("p1"))), "P1", "its priority")
	m.click(ISS .. "/head/closed/recent")
	same(rows(m), { "p1", "c1", "g1", "c2", "a1", "b1", "u1", "x1 ~" }, "the closed one of the last days, muted")
	has(textOf(m.node(row("x1"))), "closed: done", "with its reason")
	m.click(ISS .. "/head/closed/hide")
	-- the fold control folds p1; a double-click opens it again
	m.event(row("p1"), "click", nil, row("p1") .. "/chev")
	same(rows(m), { "p1 >", "b1", "u1" }, "p1's children hidden")
	eq(m.node(row("p1") .. "/chev").classes, "rhi-chev", "its control turned shut")
	m.event(row("p1"), "dblclick")
	same(rows(m), { "p1", "c1", "g1", "c2", "a1", "b1", "u1" }, "open again")
end)

case("the filter, status and closed controls: a match keeps its ancestors muted for context; each empty case says what it is", function(w)
	local m, b = scene(w, "iss")
	m.click(ISS .. "/head/sort/priority")
	m.type(ISS .. "/head/q", "keys")
	same(rows(m), { "p1 ~", "c1 ~", "g1" }, "g1 matches, its ancestors for context")
	m.type(ISS .. "/head/q", "nothing like it")
	has(textOf(m.node(LIST)), "No issues match “nothing like it”", "an empty match")
	m.focus(ISS .. "/head/q")
	m.press("escape")
	eq(m.node(ISS .. "/head/q").value, "", "Esc cleared the filter")
	same(#rows(m), 7, "every open issue again")
	m.click(ISS .. "/head/status")
	local menu = m.menus[ISS .. "/head/status"]
	eq(menu.rows[1].label, "All statuses", "All first")
	m.pick(ISS .. "/head/status", "building")
	same(rows(m), { "p1 ~", "c1" }, "building: c1, its parent for context")
	eq(textOf(m.node(ISS .. "/head/status")), "building", "the control names it")
	m.click(ISS .. "/head/status")
	m.pick(ISS .. "/head/status", "review")
	has(textOf(m.node(LIST)), "No review issues", "none")
	m.click(ISS .. "/head/status")
	m.pick(ISS .. "/head/status", "all")
	m.click(ISS .. "/head/sort/queue")
	m.type(ISS .. "/head/q", "zzz")
	has(textOf(m.node(LIST)), "No issues match", "Queue filtered to nothing")
end)

-- ---- selection, keys and the sheet

case("a click selects a row and reads its detail; the sheet draws its facts, labels, relations, attachments, body and comments", function(w)
	local m, b = scene(w, "iss", { c1 = detail("c1") })
	m.click(ISS .. "/head/sort/priority")
	m.click(row("c1"))
	eq(m.node(row("c1")).attrs["aria-selected"], "true", "selected")
	same(runs(w), { "issue c1 --json" }, "its detail read")
	eq(w.calls[1].cwd, ALPHA, "in its project")
	has(textOf(m.node(DETAIL)), "Reading c1…", "while it reads")
	w.flush()
	local t = textOf(m.node(DETAIL))
	has(t, "Port the rows c1 building", "its head")
	has(t, "Status building Owner generator Priority P2", "its facts")
	has(t, "Labels urgent source Add label", "its labels")
	yes(m.node(DETAIL .. "/labels/chip urgent/rm"), "urgent has a remove control")
	eq(m.node(DETAIL .. "/labels/chip source/rm"), nil, "source, locked, has none")
	has(t, "Parent Rebuild the tree p1 Child Keys for the rows g1 ready Blocks Somewhere else z9 open", "its relations")
	eq(m.node(DETAIL .. "/rels/3").attrs.disabled, "true", "one the list doesn't have is disabled")
	has(t, "Attachments 1 plan.pdf 2.0 KB", "its files")
	has(t, "Description Port every row.\nKeep the keys.", "its body, as plain text")
	has(t, "Comments 1 andy 2026-12-01 10:20 First pass looks right", "its comments")
	has(textOf(m.node(DETAIL .. "/foot")), "Show tab Evidence Open issue", "its actions: a session runs on it, it has evidence")
	w.advance(10000)
	same(runs(w), { "issue c1 --json" }, "not read again while it hasn't changed")
end)

case("keys: ↑/↓, Home and End move the selection; → and ← open, fold and walk the tree; ↵ opens the sheet; / focuses the filter", function(w)
	local m, b = scene(w, "iss", { p1 = detail("p1"), c1 = detail("c1"), g1 = detail("g1"), u1 = detail("u1"), c2 = detail("c2") })
	m.click(ISS .. "/head/sort/priority")
	m.click(row("p1"))
	m.focus(row("p1"))
	m.press("down")
	eq(m.focused, row("c1"), "↓ to c1")
	eq(m.node(row("c1")).attrs["aria-selected"], "true", "c1 selected")
	m.press("left")
	same(rows(m)[2], "c1 >", "← folds c1")
	m.press("left")
	eq(m.focused, row("p1"), "← again goes to its parent")
	m.press("end")
	eq(m.focused, row("u1"), "End")
	m.press("home")
	eq(m.focused, row("p1"), "Home")
	m.focus(row("c1"))
	m.click(row("c1"))
	m.press("right")
	same(rows(m)[3], "g1", "→ opens c1")
	m.press("right")
	eq(m.focused, row("g1"), "→ again goes to its first child")
	m.press("enter")
	eq(m.node(ISS).attrs["data-open"], "true", "↵ opens the sheet")
	eq(m.focused, SHEET, "focus in it")
	m.press("escape")
	eq(m.node(ISS).attrs["data-open"], nil, "Esc goes back")
	eq(m.focused, row("g1"), "to its row")
	m.press("/")
	eq(m.focused, ISS .. "/head/q", "/ focuses the filter")
	m.press("down")
	eq(m.focused, row("g1"), "↓ from the filter goes back to the selection")
	m.press("e")
	eq(w.toasts[#w.toasts].text, "g1 has no evidence folder", "e: its evidence")
	local reads = runs(w)
	eq(reads[#reads], "issue g1 --json", "each selection read")
end)

case("narrow: the sheet takes the list's place while open; Back goes back to the row", function(w)
	local m, b = scene(w, "iss", { c2 = detail("c2") })
	m.click(row("c2"))
	eq(m.node(ISS).attrs["data-open"], "true", "a click opens the sheet (what a narrow tab shows)")
	eq(m.node(ISS .. "/body").classes, "rhi-body sheeted", "beside the list when wide")
	yes(m.node(SHEET .. "/back"), "Back is there (the sheet's CSS shows it narrow)")
	m.click(SHEET .. "/back")
	eq(m.node(ISS).attrs["data-open"], nil, "back to the list")
	eq(m.focused, row("c2"), "on its row")
	eq(m.node(row("c2")).attrs["aria-selected"], "true", "still selected")
end)

case("a row's menu: Show tab shows its session's tab, Evidence opens its folder, Open issue kata's web UI; an attachment downloads and opens", function(w)
	table.insert(w.panes, 7) -- the session's tab is open
	local m = scene(w, "iss", { c1 = detail("c1") })
	w.respond(function(call)
		if call.argv[1] == "sh" then
			return { stdout = '{"url":"http://127.0.0.1:7777/issues/c1"}' }
		elseif call.argv[1] == "open" or call.argv[1] == "kata" then
			return { status = 0 }
		end
		return nil
	end)
	m.click(ISS .. "/head/sort/priority")
	m.event(row("c1"), "contextmenu")
	local menu = m.menus[row("c1")]
	same({ menu.rows[1].label, menu.rows[2].label, menu.rows[3].label }, { "Show tab", "Evidence", "Open issue" }, "its actions")
	m.pick(row("c1"), "evidence")
	w.flush()
	same(w.callsWith("open")[1].argv, { "open", "/r/alpha/.worktrees/c1/.evidence/c1" }, "its folder opened")
	m.click(DETAIL .. "/files/f1")
	w.flush()
	local get = w.callsWith("docbank")[1]
	same({ get.argv[4], get.argv[5], get.argv[6], get.cwd }, { "get", "c1", "f1", ALPHA }, "downloaded in its project")
	eq(w.callsWith("open")[2].argv[2], get.argv[8], "then opened")
	m.event(row("u1"), "contextmenu")
	same(#m.menus[row("u1")].rows, 1, "no session, no evidence: Open issue alone")
	m.pick(row("u1"), "")
	m.event(row("c1"), "contextmenu")
	m.pick(row("c1"), "show-tab")
	same(opens(w), { "roundhouse://focus/7" }, "its session's tab shown")
	m.click(row("c2"))
	m.click(DETAIL .. "/foot/open")
	w.flush()
	same(w.callsWith("ui")[1].argv, { "sh", "-c", w.callsWith("ui")[1].argv[3], "kata", "ui", "c2" }, "kata ui")
	eq(opens(w)[2], "roundhouse://browse/http://127.0.0.1:7777/issues/c1", "its page in a browser block")
end)

-- ---- writes

case("a comment posts through roundhouse issue; the draft and its caret stay through polling; a failed post keeps it and says why", function(w)
	local m, b = scene(w, "iss", { c1 = detail("c1") })
	m.click(ISS .. "/head/sort/priority")
	m.click(row("c1"))
	w.flush()
	local field = DETAIL .. "/compose/field"
	eq(m.node(DETAIL .. "/compose/post").attrs.disabled, "true", "Comment waits for text")
	m.type(field, "Looks good")
	eq(m.node(DETAIL .. "/compose/post").attrs.disabled, nil, "then it's on")
	local sets = m.node(field).fields or 0
	answer(w, "iss-moved") -- a poll that changes the list (c1 updated: its detail read again)
	w.advance(2000)
	w.flush()
	eq(m.node(field).value, "Looks good", "the draft kept")
	eq(m.node(field).fields or 0, sets, "never set again over what was typed: the caret stays")
	w.respond(function(call)
		if call.argv[5] == "comment" then
			return if #w.callsWith("comment") == 1 then { status = 1, stderr = "roundhouse issue: kata is offline" } else { stdout = "Posted your comment on c1." }
		end
		return nil
	end)
	m.click(DETAIL .. "/compose/post")
	eq(m.node(DETAIL .. "/compose/field").attrs.disabled, "true", "the field waits while it posts")
	w.flush()
	same(w.callsWith("comment")[1].argv, { "bun", TOOL, "issue", "c1", "comment", "-m", "Looks good" }, "posted as typed")
	has(textOf(m.node(DETAIL .. "/comment-error")), "roundhouse issue: kata is offline", "the failure, under the field")
	eq(m.node(field).value, "Looks good", "the draft kept")
	m.focus(field)
	m.press("cmd+enter")
	w.flush()
	eq(#w.callsWith("comment"), 2, "⌘↵ posts again")
	eq(m.node(field).value, "", "posted: the draft cleared")
	eq(m.node(DETAIL .. "/comment-error"), nil, "no error")
	eq(runs(w)[#runs(w)], "issue c1 --json", "the detail read again to show it")
end)

case("drafts are each issue's: switching the selection and back finds it as typed", function(w)
	local m, b = scene(w, "iss", { c1 = detail("c1"), c2 = detail("c2") })
	m.click(row("c2"))
	w.flush()
	m.type(DETAIL .. "/compose/field", "Half a thought")
	m.click(row("u1"))
	m.click(row("c2"))
	w.flush()
	eq(m.node(DETAIL .. "/compose/field").value, "Half a thought", "c2's draft")
end)

case("labels: Add label offers the project's labels as you type, ↵ adds the highlighted one; a chip's control removes one; a locked one is refused", function(w)
	local m, b = scene(w, "iss", { c1 = detail("c1") })
	w.respond(function(call)
		if call.argv[4] == "--labels" then
			return { stdout = '["urgent","backend","backlog","acceptance","source"]' }
		elseif call.argv[5] == "label" then
			return { stdout = "ok" }
		end
		return nil
	end)
	m.click(ISS .. "/head/sort/priority")
	m.click(row("c1"))
	w.flush()
	m.click(DETAIL .. "/labels/add")
	eq(m.focused, DETAIL .. "/labels/field", "the field takes focus")
	w.flush()
	same(runs(w)[2], "issue --labels", "the names read")
	has(textOf(m.node(DETAIL .. "/offered")), "backend backlog", "every label not on it and not locked")
	m.type(DETAIL .. "/labels/field", "back")
	m.press("down")
	m.press("down")
	eq(m.node(DETAIL .. "/offered/backlog").attrs["aria-selected"], "true", "↓ highlights")
	m.press("enter")
	w.flush()
	same(w.callsWith("label")[1].argv, { "bun", TOOL, "issue", "c1", "label", "add", "backlog" }, "the highlighted one added")
	eq(m.node(DETAIL .. "/labels/field"), nil, "the field closed once it went through")
	m.click(DETAIL .. "/labels/chip urgent/rm")
	w.flush()
	same(w.callsWith("label")[2].argv, { "bun", TOOL, "issue", "c1", "label", "rm", "urgent" }, "removed")
	m.click(DETAIL .. "/labels/add")
	m.type(DETAIL .. "/labels/field", "source")
	m.press("enter")
	w.flush()
	eq(#w.callsWith("label"), 2, "a locked label runs nothing")
	has(textOf(m.node(DETAIL .. "/label-error")), "source marks a tracker ticket's mirror", "refused with its reason")
	yes(m.node(DETAIL .. "/labels/field"), "the field stays with what was typed")
	eq(m.node(DETAIL .. "/labels/field").value, "source", "as typed")
end)

case("a closed issue's comment field and label controls are disabled, saying why; the window half refuses a write on it anyway", function(w)
	local m, b = scene(w, "iss", { x1 = detail("x1", { title = "Old work", status = "approved", closed = { at = "2026-12-13T00:00:00Z", reason = "done" }, labels = { "urgent" } }) })
	m.click(ISS .. "/head/sort/priority")
	m.click(ISS .. "/head/closed/recent")
	m.click(row("x1"))
	w.flush()
	has(textOf(m.node(DETAIL)), "Closed 2026-12-13 · done", "when and why")
	eq(m.node(DETAIL .. "/compose/field").attrs.disabled, "true", "no comment")
	eq(m.node(DETAIL .. "/compose/field").attrs.title, "This issue is closed", "saying why")
	eq(m.node(DETAIL .. "/labels/add").attrs.disabled, "true", "no Add label")
	eq(m.node(DETAIL .. "/labels/chip urgent/rm").attrs.disabled, "true", "no remove")
	m.spec.event({ key = "x", ev = "comment", value = `{ALPHA}\nx1\n1\nsneaky` }, w.cx)
	eq(#w.callsWith("comment"), 0, "nothing posted")
	eq(w.toasts[#w.toasts].text, "This issue is closed", "said")
end)

case("a relation selects its issue, opening its ancestors and lifting the filters that hide it", function(w)
	local m, b = scene(w, "iss", { c1 = detail("c1"), g1 = detail("g1"), p1 = detail("p1") })
	m.click(ISS .. "/head/sort/priority")
	m.click(row("c1"))
	m.event(row("c1"), "dblclick") -- fold c1: g1 hidden
	m.type(ISS .. "/head/q", "port")
	w.flush()
	lacks(table.concat(rows(m), " "), "g1", "g1 not shown")
	m.click(DETAIL .. "/rels/2")
	eq(m.node(row("g1")).attrs["aria-selected"], "true", "g1 selected")
	eq(m.node(ISS .. "/head/q").value, "", "the filter lifted")
	eq(m.focused, row("g1"), "focus on it")
end)

-- ---- polling: removed rows, stale answers, failures

case("polling keeps the selection and the controls; a selected issue that leaves the list takes its sheet with it", function(w)
	local m, b = scene(w, "iss", { c2 = detail("c2"), c1 = detail("c1") })
	m.click(ISS .. "/head/sort/priority")
	m.click(row("c2"))
	w.flush()
	m.type(ISS .. "/head/q", "port")
	local before = m.updates
	answer(w, "iss-moved")
	w.advance(2000)
	yes(m.updates > before, "a new model")
	eq(m.node(SHEET), nil, "c2 gone: its sheet too")
	eq(m.node(ISS .. "/head/q").value, "port", "the filter kept")
	eq(m.node(ISS .. "/head/sort/priority").attrs["aria-pressed"], "true", "the sort kept")
	same(rows(m), { "p1 ~", "c1" }, "what's left")
	m.click(row("c1"))
	w.flush()
	answer(w, "iss")
	w.advance(2000)
	eq(m.node(row("c1")).attrs["aria-selected"], "true", "a selection that stays listed stays")
end)

case("an answer older than the last read asked of the issue is dropped; a failed read says why, Retry reads again", function(w)
	local m, b = scene(w, "iss", nil, false)
	m.click(ISS .. "/head/sort/priority")
	m.click(row("c1"))
	local first = w.calls[#w.calls]
	answer(w, "iss-moved") -- c1 updated since: read again
	w.advance(2000)
	local second = w.calls[#w.calls]
	yes(first ~= second, "read again")
	w.reply(second, { stdout = detail("c1", { title = "The newer read" }) })
	w.flush()
	has(textOf(m.node(DETAIL)), "The newer read", "the newer answer")
	w.reply(first, { stdout = detail("c1", { title = "The older read" }) })
	w.flush()
	lacks(textOf(m.node(DETAIL)), "The older read", "the late, older answer dropped")
	m.click(row("u1"))
	w.reply(w.calls[#w.calls], { status = 1, stderr = "roundhouse issue: kata doesn't know u1 in this project" })
	w.flush()
	has(textOf(m.node(DETAIL .. "/error")), "kata doesn't know u1", "why")
	m.click(DETAIL .. "/error/retry")
	eq(w.calls[#w.calls].argv[4], "u1", "Retry reads again")
	w.reply(w.calls[#w.calls], { stdout = detail("u1", { title = "Read at last" }) })
	w.flush()
	has(textOf(m.node(DETAIL)), "Read at last", "and draws it")
end)

case("events are checked: another project's or an unlisted issue, a malformed one, an unknown act do nothing but say so", function(w)
	local m, b = scene(w, "iss")
	local n = #w.calls
	b.event({ ev = "issue", value = "/etc\nc1" })
	eq(w.toasts[#w.toasts].text, "That project is no longer listed", "a project not listed")
	m.spec.event({ key = "x", ev = "comment", value = `{ALPHA}\nzz\n1\nhello` }, w.cx)
	eq(w.toasts[#w.toasts].text, "That issue is no longer listed", "an issue not in its file")
	m.spec.event({ key = "x", ev = "label", value = `{ALPHA}\nc1\nnope` }, w.cx)
	m.spec.event({ key = "x", ev = "issue-act", value = `{ALPHA}\nc1\nrm -rf` }, w.cx)
	b.event({ ev = "comment" })
	m.spec.event({ key = "x", ev = "issue-act", value = `{ALPHA}\nc1\nattachment\nf9` }, w.cx)
	eq(w.toasts[#w.toasts].text, "That file is no longer listed", "an attachment not read")
	eq(#w.calls, n, "nothing ran")
end)

-- ---- bounds

case("a large list is bounded where it's made and drawn a page at a time, saying how many more there are", function(w)
	local a = decode(FIXTURES["iss-big"])
	local f = a.shellIssues[a.shell.projects[1].issues]
	yes(#f.rows <= LIMITS.rows, "within ISSUE_ROWS")
	eq(#f.rows + f.more, 600, "every issue shown or counted")
	local m = scene(w, "iss-big")
	m.click(ISS .. "/head/sort/priority")
	eq(#rows(m), 200, "a page drawn")
	has(textOf(m.node(LIST .. "/more")), `Show {math.min(200, #f.rows - 200)} more of {#f.rows - 200}`, "Show more")
	has(textOf(m.node(LIST .. "/cut")), `{f.more} more issues not shown`, "the ones the answer left out")
	m.click(LIST .. "/more")
	eq(#rows(m), math.min(400, #f.rows), "the next page")
	m.focus(row("e0"))
	m.click(row("e0"))
	m.press("end")
	eq(m.focused, row(f.rows[#f.rows].issue), "End reaches the last, drawing it")
end)

-- ---- empty, context and the sheet's edges

case("Queue with nothing the loop would pick says so", function(w)
	local m = scene(w, "iss-nopicks")
	has(textOf(m.node(LIST)), "Nothing queued to pick up", "the empty Queue")
end)

case("a project with no issues says so", function(w)
	local m = scene(w, "iss-empty")
	has(textOf(m.node(LIST)), "No issues yet", "no issues at all")
end)

case("a parent closed long ago is a muted context row above its open child, uncounted, and goes when nothing under it shows", function(w)
	local m = scene(w, "iss-context")
	m.click(ISS .. "/head/sort/priority")
	same(rows(m), { "old ~", "orph" }, "the context parent, its open child right under it")
	has(textOf(m.node(row("old"))), "closed: done", "with its close reason")
	same({ m.node(row("old")).attrs["aria-level"], m.node(row("orph")).attrs["aria-level"] }, { "1", "2" }, "the child one level under it")
	has(textOf(m.node("shell/body/page/tabs/issues")), "1", "the open issues counted, the context parent not")
	m.click(ISS .. "/head/closed/recent")
	yes(m.node(row("old")), "shown under the closed window too")
	m.click(ISS .. "/head/status")
	m.pick(ISS .. "/head/status", "review")
	same(rows(m), {}, "a status nothing under it has: the context parent goes too")
end)

case("a body holding a shell code block is drawn as text, with no Run control", function(w)
	local m = scene(w, "iss", { c1 = detail("c1", { body = "```sh\nrm -rf build\n```", comments = { { author = "andy", at = "2026-12-01T10:20:00Z", body = "```sh\nmake\n```" } } }) })
	m.click(ISS .. "/head/sort/priority")
	m.click(row("c1"))
	w.flush()
	has(textOf(m.node(DETAIL)), "rm -rf build", "the code block")
	lacks(textOf(m.node(DETAIL)), "Run", "no Run control, in the body or the comments")
end)

case("attachments are a section of their own, in kata's order; an issue with none has no section; a failed download toasts why and opens nothing", function(w)
	local m = scene(w, "iss", { c1 = detail("c1", { attachments = { { id = "f1", name = "plan.pdf", size = 2048 }, { id = "f2", name = "notes.txt", size = 12 } } }), c2 = detail("c2", { attachments = {} }) })
	w.respond(function(call)
		return if call.argv[2] == "docbank" then { status = 4, stderr = "kata: attachment not found" } else nil
	end)
	m.click(ISS .. "/head/sort/priority")
	m.click(row("c1"))
	w.flush()
	has(textOf(m.node(DETAIL)), "Attachments 2 plan.pdf 2.0 KB notes.txt 12 B", "both files, in kata's order")
	m.click(DETAIL .. "/files/f2")
	w.flush()
	eq(#w.callsWith("open"), 0, "nothing opened after a failed download")
	same({ w.toasts[#w.toasts].level, w.toasts[#w.toasts].text }, { "error", "Can't open notes.txt" }, "the toast")
	has(w.toasts[#w.toasts].sub or "", "attachment not found", "says why")
	m.click(row("c2"))
	w.flush()
	lacks(textOf(m.node(DETAIL)), "Attachments", "no section for none")
end)

case("an answer where the selected issue's updated time changed reads it again; one where it didn't does not", function(w)
	local m = scene(w, "iss", { c1 = detail("c1") })
	m.click(ISS .. "/head/sort/priority")
	m.click(row("c1"))
	w.flush()
	eq(#runs(w), 1, "read once")
	answer(w, "iss")
	eq(#runs(w), 1, "the same updated time: not read again")
	answer(w, "iss-moved")
	same(runs(w), { "issue c1 --json", "issue c1 --json" }, "updated since: read again, once")
end)

case("Comment disables while it posts, running one command; a failed post keeps the draft", function(w)
	local m = scene(w, "iss", { c1 = detail("c1") })
	w.respond(function(call)
		return if call.argv[5] == "comment" then { status = 1, stderr = "roundhouse issue: kata can't reach the kata daemon" } else nil
	end)
	m.click(ISS .. "/head/sort/priority")
	m.click(row("c1"))
	w.flush()
	m.type(DETAIL .. "/compose/field", "oops")
	m.click(DETAIL .. "/compose/post")
	eq(m.node(DETAIL .. "/compose/post").attrs.disabled, "true", "Comment is disabled while it posts")
	w.flush()
	eq(#w.callsWith("comment"), 1, "one command")
	eq(m.node(DETAIL .. "/compose/field").value, "oops", "the draft kept")
	has(textOf(m.node(DETAIL .. "/comment-error")), "can't reach the kata daemon", "the error under the field")
	same(runs(w), { "issue c1 --json", "issue c1 comment -m oops", "issue c1 --json" }, "the post, then the detail read again to show what kata has")
end)

case("a failed label change shows its error and leaves the chips as kata has them; one on an issue under review works", function(w)
	local m = scene(w, "iss", { c1 = detail("c1", { status = "review" }) })
	local fail = true
	w.respond(function(call)
		if call.argv[5] == "label" then
			return if fail then { status = 1, stderr = "roundhouse issue: kata can't reach the kata daemon" } else { stdout = "ok" }
		elseif call.argv[5] == "comment" then
			return { stdout = "Posted." }
		end
		return nil
	end)
	m.click(ISS .. "/head/sort/priority")
	m.click(row("c1"))
	w.flush()
	m.click(DETAIL .. "/labels/chip urgent/rm")
	w.flush()
	has(textOf(m.node(DETAIL .. "/label-error")), "can't reach the kata daemon", "the error under the chips")
	yes(m.node(DETAIL .. "/labels/chip urgent/rm"), "the chip is still there")
	fail = false
	m.click(DETAIL .. "/labels/chip urgent/rm")
	w.flush()
	eq(#w.callsWith("label"), 2, "a change after a failure runs, on an issue under review")
	m.type(DETAIL .. "/compose/field", "fine")
	m.focus(DETAIL .. "/compose/field")
	m.press("cmd+enter")
	w.flush()
	eq(w.callsWith("comment")[1].argv[7], "fine", "a comment on it")
end)

case("a failed read says why and its Retry button reads the issue again, once", function(w)
	local m = scene(w, "iss", nil, false)
	m.click(ISS .. "/head/sort/priority")
	m.click(row("c1"))
	w.reply(w.calls[#w.calls], { status = 1, stderr = "roundhouse issue: kata can't reach the kata daemon" })
	w.flush()
	has(textOf(m.node(DETAIL .. "/error")), "can't reach the kata daemon", "the failure")
	local n = #runs(w)
	m.click(DETAIL .. "/error/retry")
	eq(#runs(w), n + 1, "read again, once")
	w.reply(w.calls[#w.calls], { status = 1, stderr = "roundhouse issue: still down" })
end)
