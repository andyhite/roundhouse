--!strict
-- The `roundhouse.project` block (tern/host/project.luau) and its `project` UI entry (tern/ui/project/main.luau, browser.luau,
-- view.luau) on the fake SDK: a stopped project's issues read and drawn with nothing started; several Project panes, two
-- on one checkout and one on another, each with its own draft, filter, View options and selection through refreshes, a
-- close during a read and a reload; the events the host refuses (another mount, another project, a replaced model) and
-- why; a project no longer listed. The browser: the Tree (parents and their counts, folds apart from selection, closed
-- issues behind a row, acceptance criteria left out, no ids or P-labels drawn but each in the row's name, the search
-- keeping ancestors, no match vs no issues), the View dialog (tiles with Graph, per-layout grouping, Cancel changes
-- nothing, Apply changes this pane alone, its preview), List, two-line titles and bars, the Board (lanes, cards, keys,
-- the sheet beside a card) and what a refresh, a layout change and Back keep. The `loops` block, when open, keeps its own
-- selection. FIXTURES `proj*` are real towerView answers (test/tern/ui/project/project.fixtures.js). Every name starts
-- with "project:".
local fake, FIXTURES = ...
local eq, same, yes, has, lacks = fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local encode = fake.jsonEncode
local function case(name: string, run: (any) -> ())
	fake.case("project: " .. name, run)
end

local KITE, KITE2 = "/r/kite", "/r/kite-2"
local TOOL = "/plugin/bin/roundhouse"
local BR = "p/body/browser"
local MAIN = BR .. "/body/main"
local SHEET = BR .. "/body/sheet"
local DETAIL = SHEET .. "/issue"
local FILTER = BR .. "/tools/find/q"
local TABS = DETAIL .. "/head/tabs"
local FIELD = DETAIL .. "/comments/compose/field"
local VIEW = BR .. "/veil/view"

local function detail(id: string, title: string): string
	return encode({ id = id, title = title, status = "ready", priority = 2, labels = {}, created = "2026-11-01T10:00:00Z", updated = "2026-12-01T10:00:00Z",
		blockedBy = {}, blocks = {}, children = {}, attachments = {}, body = `The body of {id}.`, bodyMd = { { t = "div", a = { class = "rhq-text rhq-md-p", text = `The body of {id}.` }, k = {} } }, comments = {} })
end

-- The host with kite and kite-2 listed and the watcher's first answer (proj, or the one named). Reads of
-- `roundhouse issue <id> --json` in a folder are answered at once, unless held names the folder: those wait for the
-- case's own w.reply.
local function scene(w: any, held: string?, first: string?)
	w.respond(function(call)
		if call.argv[3] == "issue" and call.argv[5] == "--json" and call.cwd ~= held then
			return { stdout = detail(call.argv[4], `{call.cwd} {call.argv[4]}`) }
		elseif call.argv[3] == "issue" and call.argv[5] == "comment" then
			return { stdout = "" }
		end
		return if table.find(call.argv, "supervise") then { status = 0, stdout = '{"projects":[]}' } else nil
	end)
	w.kv.set("projects", { { path = KITE }, { path = KITE2 } })
	w.load("host")
	w.flush()
	w.say(w.children[1], FIXTURES[first or "proj"])
	w.flush()
end

local function project(w: any, pane: number, dir: string, saved: any?): any
	local b = w.open(pane, { "open", dir }, saved, "project")
	w.flush()
	return b
end

local function answer(w: any, fixture: string)
	w.say(w.children[1], FIXTURES[fixture])
	w.flush()
end

-- The tool's runs, each its arguments after `bun <tool>` and the folder it ran in.
local function runs(w: any): { string }
	local out = {}
	for _, c in w.calls do
		if c.argv[1] == "bun" and c.argv[2] == TOOL then
			table.insert(out, `{c.cwd}: {table.concat(c.argv, " ", 3)}`)
		end
	end
	return out
end

-- Every node under key (itself included) in tree order.
local function walk(m: any, key: string): { any }
	local out = {}
	local function go(n: any)
		table.insert(out, n)
		for _, c in n.children do
			go(c)
		end
	end
	local n = m.node(key)
	if n then
		go(n)
	end
	return out
end

local function isRow(n: any): boolean
	return n.attrs.role == "treeitem" or n.attrs.role == "option"
end

-- The issues drawn (rows and cards), each its id, in order.
local function rows(m: any): { string }
	local out = {}
	for _, n in walk(m, MAIN) do
		if isRow(n) then
			table.insert(out, string.match(n.key, "[^/]+$") :: string)
		end
	end
	return out
end

-- The key of issue id's row or card (its first).
local function at(m: any, id: string): string
	for _, n in walk(m, MAIN) do
		if isRow(n) and string.match(n.key, "[^/]+$") == id then
			return n.key
		end
	end
	error(`no row for {id}`)
end

-- All the text under key.
local function textOf(m: any, key: string): string
	local out = {}
	for _, n in walk(m, key) do
		if n.text and n.text ~= "" then
			table.insert(out, n.text)
		end
	end
	return table.concat(out, " ")
end

local function toasts(w: any): { string }
	local out = {}
	for _, t in w.toasts do
		table.insert(out, `{t.text}` .. (if t.sub then ` | {t.sub}` else ""))
	end
	return out
end

-- The View dialog: opened, a layout tile, a select's choice (by its field key under the dialog), Apply or Cancel.
local function choose(m: any, sel: string, id: string)
	m.click(sel)
	m.pick(sel, id)
end
local function viewWith(m: any, layout: string?, picks: { { string } }?, apply: boolean?)
	m.click(BR .. "/tools/view")
	yes(m.node(VIEW), "the View dialog is open")
	if layout then
		m.click(`{VIEW}/layouts/{layout}`)
	end
	for _, x in picks or {} do
		if string.sub(x[1], 1, 4) == "seg:" then
			m.click(`{VIEW}/rows/{string.sub(x[1], 5)}/seg/{x[2]}`)
		else
			choose(m, `{VIEW}/{x[1]}/pick`, x[2])
		end
	end
	if apply ~= false then
		m.click(VIEW .. "/actions/apply")
	end
end

case("a Project pane on a stopped loop draws its project, the issue tree and counts, and selecting an issue only reads it", function(w)
	scene(w)
	local b = project(w, 11, KITE)
	local m = b.mount
	eq(m.model.state, "live", "answered")
	eq(w.blockDefs.project.title(b.state), "Roundhouse · kite", "its title")
	eq(m.node("p/head/name").text, "kite", "its name")
	eq(m.node("p/head/name").attrs.title, "/r/kite", "its checkout only in the tooltip")
	eq(m.node("p/head/loop/text").text, "Stopped", "the loop's state, stopped, with no slot marks")
	eq(m.node("p/head/loop/marks"), nil, "no marks")
	same(rows(m), { "e1", "k1", "k2", "k3" }, "the tree: the epic over its children, then k3; closed folded")
	has(m.text(), "No epic", "k3 under No epic")
	has(m.node("p/foot").text .. m.text(), "4 open", "the open count")
	has(m.text(), "1 closed in 3d", "the closed count")
	m.click(at(m, "k2"))
	w.flush()
	has(m.text(), "The body of k2.", "its detail")
	same(runs(w), { "/r/kite: issue k2 --json" }, "one read in its folder; nothing started")
end)

case("two panes on one checkout and one on another keep their own draft, filter and selection through refreshes, a close mid-read and a reload", function(w)
	scene(w, KITE2)
	local dash = w.open(5) -- the `loops` block too: it shares the answer, not the selection
	w.flush()
	local a, bb, c = project(w, 11, KITE), project(w, 12, KITE), project(w, 13, KITE2)
	local A, B, C = a.mount, bb.mount, c.mount
	yes(A.model.mount ~= B.model.mount, "each pane its own mount")
	-- A: k1 selected, a draft typed under it
	A.click(at(A, "k1"))
	w.flush()
	A.click(TABS .. "/comments")
	A.type(FIELD, "Draft in A")
	-- B: filtered to the split issue, which it selects
	B.type(FILTER, "split")
	same(rows(B), { "e1", "k2" }, "B's filter keeps k2 and its parent")
	B.click(at(B, "k2"))
	w.flush()
	B.click(TABS .. "/comments")
	same(rows(A), { "e1", "k1", "k2", "k3" }, "A's tree isn't filtered")
	eq(A.node(FILTER).value or "", "", "A's filter is its own")
	eq(B.node(FIELD).value or "", "", "B's field has no draft")
	-- C: kite-2's own k1, its read held
	C.click(at(C, "k1"))
	w.flush()
	local read = nil
	for _, call in w.calls do
		if call.cwd == KITE2 and not call.answered then
			read = call
		end
	end
	yes(read, "C's read of kite-2's k1 is on its way")
	-- C closes during a refresh, its read still out
	local renders = c.renders
	w.close(13)
	answer(w, "proj-moved")
	eq(c.renders, renders, "C draws nothing after it closed")
	w.reply(read, { stdout = detail("k1", "late") })
	w.flush()
	eq(c.renders, renders, "nor when its read comes in")
	-- A and B through the refresh
	eq(A.node(FIELD).value, "Draft in A", "A's draft stays")
	eq(A.model.issues.detail.issue, "k1", "A's selection")
	eq(B.model.issues.detail.issue, "k2", "B's selection")
	same(rows(B), { "e1", "k2" }, "B's filter stays")
	eq(dash.mount.model.issues, nil, "the loops block shows no issue page: it went nowhere")
	-- a reload: a fresh host VM, each pane from its own save
	local savedA, savedB = a.saved, bb.saved
	local w2 = fake.world(fake.sources)
	scene(w2)
	local A2, B2 = project(w2, 11, KITE, savedA).mount, project(w2, 12, KITE, savedB).mount
	yes(A2.model.mount ~= A.model.mount, "a new mount after the reload")
	eq(A2.node(FIELD).value, "Draft in A", "A's draft back")
	eq(A2.model.issues.detail.issue, "k1", "A's selection back")
	same(rows(A2), { "e1", "k1", "k2", "k3" }, "A unfiltered")
	eq(B2.node(FILTER).value, "split", "B's filter back")
	same(rows(B2), { "e1", "k2" }, "B's rows")
	eq(B2.model.issues.detail.issue, "k2", "B's selection back")
	eq(B2.node(FIELD).value or "", "", "and no draft of A's")
	w2.finish()
end)

case("an event from another mount, for another project or from a replaced model runs nothing and says why; the current one runs", function(w)
	scene(w)
	local b = project(w, 11, KITE)
	local m = b.mount
	m.click(at(m, "k1"))
	w.flush()
	local mount, rev = m.model.mount, m.model.rev
	local function comment(env: string, inner: string?)
		b.event({ ev = "comment", value = `{env}\n{inner or KITE}\nk1\n1\nHello` })
	end
	local function posts(): number
		local n = 0
		for _, r in runs(w) do
			n += if string.find(r, "comment", 1, true) then 1 else 0
		end
		return n
	end
	comment(`other-mount\n{KITE}\n{rev}`)
	comment(`{mount}\n{KITE2}\n{rev}`, KITE2)
	comment(`{mount}\n{KITE}\n{rev}`, KITE2)
	answer(w, "proj-moved") -- k2 updated: a new model
	yes(m.model.rev > rev, "the model moved on")
	comment(`{mount}\n{KITE}\n{rev}`)
	eq(posts(), 0, "nothing posted")
	same(toasts(w), {
		"Nothing done: that came from another Project view | Roundhouse acts only on what this pane shows now",
		"Nothing done: that was for kite-2 | This pane shows kite",
		"Nothing done: that was for another project | This pane shows kite",
		"Nothing done: that changed before your click | This pane shows what Roundhouse lists now",
	}, "each refusal says why")
	comment(`{mount}\n{KITE}\n{m.model.rev}`)
	eq(posts(), 1, "the current one posts")
	same(runs(w)[#runs(w)], "/r/kite: issue k1 comment -m Hello", "in its folder")
end)

case("a pane whose project is no longer listed offers the listed ones, and a choice shows it", function(w)
	scene(w)
	local b = project(w, 11, KITE2)
	answer(w, "proj-one")
	local m = b.mount
	has(m.text(), "/r/kite-2 is no longer a listed Roundhouse project.", "says so")
	eq(m.model.issues, nil, "no issues")
	m.click("p/body/choose/" .. fake.kitPart(KITE))
	eq(b.state.dir, KITE, "it shows kite now")
	same(rows(m), { "e1", "k1", "k2", "k3" }, "kite's tree")
	eq(b.saved.dir, KITE, "kept for a reload")
end)

case("the Tree: epics head their sections with closed/total beside the title, nested parents fold apart from selection, closed issues wait behind a row, acceptance criteria are left out", function(w)
	scene(w, nil, "proj-rich")
	local m = project(w, 11, KITE).mount
	eq(m.node("p/head/loop/text").text, "Running · 3/3", "the loop's state and occupancy")
	eq(#m.node("p/head/loop/marks").children, 3, "a mark per slot")
	same(rows(m), { "w142", "a1", "a2", "a3", "win", "n601", "lay", "y7hp", "qjvn", "long", "k10", "k9" }, "sections by epic, nested lay, No epic last")
	-- the epic's head: its title, its pill beside it (resolved of total, Won't fix counted), its own priority apart
	local w142 = at(m, "w142")
	eq(m.node(w142 .. "/title").text, "WEB-142 · Account recovery", "the epic's title")
	eq(m.node(w142 .. "/pill").text, "1/4", "closed/total beside it")
	eq(m.node(w142 .. "/pill").attrs.title, "1 of 4 closed", "said as closed, not done")
	eq(m.node(at(m, "lay") .. "/prio").attrs["aria-label"], "Urgent priority", "lay's own urgent flag")
	eq(m.node(at(m, "lay") .. "/pill").text, "0/2", "lay's pill")
	-- no ids or P-labels drawn; each row's name says them
	for _, id in { "w142", "a1", "n601", "y7hp", "k10" } do
		lacks(textOf(m, MAIN), id, `no visible id {id}`)
	end
	lacks(textOf(m, MAIN), "P0", "no P-label")
	local n601 = m.node(at(m, "n601"))
	eq(n601.attrs["aria-label"], "Restore windows after a crash without reopening the last active window twice · kite#n601 · Urgent priority · Blocked · Question",
		"its full title, qualified id, priority and status")
	eq(n601.attrs.title, n601.attrs["aria-label"], "the same as its tooltip")
	eq(m.node(at(m, "n601") .. "/state").text, "Question", "needs you: its request")
	eq(m.node(at(m, "n601") .. "/state").attrs["data-keep"], "true", "kept at any width")
	eq(m.node(at(m, "n601") .. "/prio").classes, "rhp-flag", "the urgent flag")
	eq(m.node(at(m, "a1") .. "/prio"), nil, "no mark on a normal one (Urgent only)")
	-- states
	eq(m.node(at(m, "a1") .. "/state").text, "Ready", "a1 ready")
	eq(m.node(at(m, "a2") .. "/state").text, "Blocked by 1", "a2 waits on a1")
	eq(m.node(at(m, "a3") .. "/state").text, "Implementing", "a3")
	eq(m.node(at(m, "y7hp") .. "/state").text, "Reviewing", "y7hp")
	eq(m.node(at(m, "qjvn") .. "/state").text, "Fixing", "qjvn: a failed check sent it back")
	eq(m.node(at(m, "long") .. "/state").text, "Held back", "long")
	eq(m.node(at(m, "k9") .. "/state").text, "Not scheduled", "k9 backlog")
	eq(m.node(at(m, "long") .. "/title").text, string.sub(string.rep("Retain split ratios across display changes, ", 7), 1, 300), "the 300-character title whole")
	lacks(textOf(m, MAIN), "The email links", "the acceptance criterion isn't a row")
	-- the closed issues under each epic wait behind a row; showing w142's shows Won't fix
	has(textOf(m, MAIN), "1 closed", "a row for them")
	m.click(MAIN .. "/e:w142/kids/closed:>w142")
	same(rows(m), { "w142", "a1", "a2", "a3", "a4", "win", "n601", "lay", "y7hp", "qjvn", "long", "k10", "k9" }, "a4 shown")
	eq(m.node(at(m, "a4") .. "/state").text, "Won't fix", "resolved, not delivered")
	eq(m.node(at(m, "a4")).attrs["data-muted"], "true", "muted")
	-- the fold control folds; the title selects
	local before = #runs(w)
	m.event(at(m, "lay"), "click", nil, at(m, "lay") .. "/fold")
	same(rows(m), { "w142", "a1", "a2", "a3", "a4", "win", "n601", "lay", "long", "k10", "k9" }, "lay folded")
	eq(#runs(w), before, "folding read nothing")
	eq(m.node(at(m, "lay")).attrs["aria-selected"], "false", "nor selected it")
	m.click(at(m, "lay"))
	w.flush()
	eq(m.model.issues.detail.issue, "lay", "the title selects the parent")
	same(rows(m), { "w142", "a1", "a2", "a3", "a4", "win", "n601", "lay", "long", "k10", "k9" }, "and leaves it folded")
end)

case("the search keeps a descendant's ancestors, matches qualified ids, and no match is told apart from no issues", function(w)
	scene(w, nil, "proj-rich")
	local m = project(w, 11, KITE).mount
	m.type(FILTER, "selected tab")
	same(rows(m), { "win", "lay", "qjvn" }, "only qjvn, under its parent and grandparent")
	eq(m.node(at(m, "win")).attrs["data-muted"], "true", "the ancestors muted: context")
	m.type(FILTER, "kite#y7hp")
	same(rows(m), { "win", "lay", "y7hp" }, "by qualified id")
	m.type(FILTER, "drop sms")
	same(rows(m), { "w142", "a4" }, "a search shows a matching closed issue")
	m.type(FILTER, "nothing like this")
	same(rows(m), {}, "nothing")
	has(textOf(m, MAIN), "No issues match “nothing like this”", "says no match")
	m.click(MAIN .. "/empty/clear")
	eq(m.node(FILTER).value or "", "", "Clear search clears it")
	eq(#rows(m), 12, "everything back")
	answer(w, "proj-empty")
	same(rows(m), {}, "no issues")
	has(textOf(m, MAIN), "No issues yet", "said apart from no match")
	eq(m.node(MAIN .. "/empty/clear"), nil, "nothing to clear")
end)

case("View: illustrated tiles with Graph, a live preview, per-layout grouping; Cancel changes nothing and Apply changes this pane alone", function(w)
	scene(w, nil, "proj-rich")
	local a, b = project(w, 11, KITE).mount, project(w, 12, KITE).mount
	viewWith(a, nil, nil, false)
	local dlg = a.node(VIEW)
	eq(dlg.attrs["aria-modal"], "true", "a modal dialog")
	eq(a.node(BR .. "/veil").classes, "rhp-veil", "on a veil over this block (not a window layer)")
	eq(a.focused, VIEW .. "/layouts/tree", "focus on the current tile")
	local tiles = {}
	for _, n in a.node(VIEW .. "/layouts").children do
		table.insert(tiles, `{string.match(n.key, "[^/]+$")}={n.attrs["aria-checked"]}`)
	end
	same(tiles, { "tree=true", "list=false", "board=false", "graph=false" }, "Tree, List, Board and Graph")
	has(textOf(a, VIEW .. "/preview"), "Window restoration", "the preview draws a parent of this project")
	has(textOf(a, VIEW .. "/preview"), "Question", "and what needs you, first")
	eq(a.node(VIEW .. "/org/group/pick/v").text, "Epic", "Tree groups by Epic")
	-- List remembers its own grouping, which offers None
	a.click(VIEW .. "/layouts/list")
	eq(a.node(VIEW .. "/org/group/pick/v").text, "Ticket status", "List groups by status")
	a.click(VIEW .. "/org/group/pick")
	local ids = {}
	for _, r in a.menus[VIEW .. "/org/group/pick"].rows do
		table.insert(ids, r.id)
	end
	a.pick(VIEW .. "/org/group/pick", "")
	same(ids, { "epic", "status", "priority", "activity", "attention", "none" }, "None for List")
	a.click(VIEW .. "/layouts/board")
	eq(a.node(VIEW .. "/rows/status"), nil, "Board has no Status choice")
	a.click(VIEW .. "/rows/titles/seg/two")
	-- Cancel: nothing changed
	a.press("escape")
	eq(a.node(VIEW), nil, "Escape closes it")
	eq(a.focused, BR .. "/tools/view", "focus back on View")
	eq(a.node(MAIN).attrs["data-titles"], "one", "titles as they were")
	same(rows(a), { "w142", "a1", "a2", "a3", "win", "n601", "lay", "y7hp", "qjvn", "long", "k10", "k9" }, "the tree as it was")
	viewWith(a, "board", nil, false)
	a.click(VIEW .. "/actions/cancel")
	eq(a.node(BR).attrs["data-layout"], "tree", "Cancel keeps the tree")
	-- Apply List grouped by status: this pane only
	viewWith(a, "list", { { "org/group", "status" } })
	eq(a.node(VIEW), nil, "applied and closed")
	local heads = {}
	for _, n in a.node(MAIN).children do
		table.insert(heads, n.attrs["aria-label"])
	end
	same(heads, { "Backlog", "To do", "In progress", "Blocked", "Closed" }, "List by ticket status, Closed's folded")
	same(rows(a), { "k9", "k10", "a1", "long", "a3", "y7hp", "qjvn", "a2", "n601" }, "each status's issues flat, in project order, parents left to the tree")
	eq(b.node(BR).attrs["data-layout"], "tree", "the other pane keeps its tree")
	same(rows(b), { "w142", "a1", "a2", "a3", "win", "n601", "lay", "y7hp", "qjvn", "long", "k10", "k9" }, "and its rows")
end)

case("two-line titles, bars and comfortable rows reach the rows; sorting by title reorders siblings", function(w)
	scene(w, nil, "proj-rich")
	local m = project(w, 11, KITE).mount
	viewWith(m, nil, { { "seg:titles", "two" }, { "seg:density", "comfortable" }, { "rows/priority", "bars" }, { "org/sort", "title" } })
	eq(m.node(MAIN).attrs["data-titles"], "two", "two lines")
	eq(m.node(MAIN).attrs["data-density"], "comfortable", "comfortable")
	local bars = m.node(at(m, "win") .. "/prio")
	eq(bars.classes, "rhp-bars", "bars")
	eq(bars.attrs["aria-label"], "High priority", "named")
	local on = 0
	for _, i in bars.children do
		on += if i.attrs["data-on"] == "true" then 1 else 0
	end
	eq(on, 3, "three of four for High")
	eq(m.node(at(m, "n601") .. "/prio").attrs["data-urgent"], "true", "urgent bars marked")
	same(rows(m), { "w142", "a2", "a1", "a3", "win", "n601", "long", "lay", "y7hp", "qjvn", "k10", "k9" }, "siblings A to Z")
	viewWith(m, nil, { { "rows/priority", "hidden" } })
	eq(m.node(at(m, "n601") .. "/prio"), nil, "hidden")
end)

case("the Board: a lane per ticket status with counts, cards for issues (not parents), arrow keys across lanes, the sheet beside a card and back, and no drag", function(w)
	scene(w, nil, "proj-rich")
	local m = project(w, 11, KITE).mount
	viewWith(m, "board")
	local lanes = {}
	for _, n in m.node(MAIN).children do
		table.insert(lanes, n.attrs["aria-label"])
	end
	same(lanes, { "Backlog, 1", "To do, 3", "In progress, 3", "Blocked, 2", "Closed, 2" }, "every column, with counts")
	same(rows(m), { "k9", "k10", "a1", "long", "a3", "y7hp", "qjvn", "a2", "n601" }, "cards: parents and closed folded out")
	has(textOf(m, MAIN .. "/closed"), "2 closed", "Closed's behind a row")
	eq(m.node(MAIN .. "/todo/cards/a1/ctx").text, "WEB-142 · Account recovery", "a card's parent")
	eq(m.node(MAIN .. "/todo/cards/a1/info").text, "#1", "its queue place")
	eq(m.node(MAIN .. "/in-progress/cards/qjvn/ctx").text, "Session layout", "its own parent, nested")
	has(m.node(BR .. "/tools/group/pick/v").text, "Ticket status", "the Board's grouping beside the search")
	-- keys: from a1, → to In progress, ↓, ← back to To do
	m.focus(MAIN .. "/todo/cards/a1")
	m.press("down")
	eq(m.focused, MAIN .. "/todo/cards/long", "↓ in its lane")
	m.press("right")
	eq(m.focused, MAIN .. "/in-progress/cards/qjvn", "→ the same place in the next lane")
	m.press("right")
	eq(m.focused, MAIN .. "/blocked/cards/n601", "→ again")
	m.press("left")
	m.press("up")
	eq(m.focused, MAIN .. "/in-progress/cards/a3", "← and ↑")
	eq(m.node(SHEET), nil, "no sheet yet: the Board has the pane")
	m.press("enter")
	w.flush()
	yes(m.node(SHEET), "↵ opens the sheet beside")
	eq(m.node(BR).attrs["data-open"], "true", "open")
	has(m.text(), "The body of a3.", "a3's")
	m.focus(SHEET)
	m.press("escape")
	eq(m.node(SHEET), nil, "Escape closes it")
	eq(m.focused, MAIN .. "/in-progress/cards/a3", "focus back on its card")
	for _, n in walk(m, MAIN) do
		yes(not n.binds.drop and not n.binds.pointerdown, `{n.key} takes no drag`)
	end
	-- grouped by epic: a lane per epic
	choose(m, BR .. "/tools/group/pick", "epic")
	local by = {}
	for _, n in m.node(MAIN).children do
		table.insert(by, n.attrs["aria-label"])
	end
	same(by, { "WEB-142 · Account recovery, 4", "Window restoration, 5", "No epic, 2" }, "lanes by epic")
	eq(m.node(MAIN .. "/e:w142/cards/a1/ctx").text, "To do", "a card's status, by epic")
end)

case("the Board's cards: how long a live session has run, else the queue place; no time for an unknown start or another project's session on the same id; the selection scrolled into view", function(w)
	scene(w, nil, "proj-rich")
	local m = project(w, 11, KITE).mount
	viewWith(m, "board")
	local function info(lane: string, id: string): string
		return m.node(`{MAIN}/{lane}/cards/{id}/info`).text
	end
	same({ info("in-progress", "a3"), info("in-progress", "y7hp"), info("in-progress", "qjvn") }, { "4m", "4m", "4m" }, "each active card its session's time")
	same({ info("todo", "a1"), info("todo", "k10"), info("blocked", "n601"), info("backlog", "k9") }, { "#1", "#2", "", "" }, "waiting work its true queue place, the rest none")
	has(m.node(MAIN .. "/in-progress/cards/a3").attrs["aria-label"], "running for 4m", "the time in its name")
	has(m.node(MAIN .. "/todo/cards/k10").attrs["aria-label"], "#2 in queue", "the place in its name")
	-- a pointer opens the sheet: the card is scrolled into view after the lanes narrow
	local n = #m.scrolled
	m.click(MAIN .. "/blocked/cards/n601")
	w.flush()
	yes(m.node(SHEET), "the sheet beside")
	same(m.scrolled[#m.scrolled], { key = MAIN .. "/blocked/cards/n601", align = "nearest" }, "the clicked card in view")
	yes(#m.scrolled > n, "scrolled")
	-- keys move the selection and keep it in view, only as far as it takes
	m.focus(MAIN .. "/blocked/cards/n601")
	m.press("left")
	eq(m.focused, MAIN .. "/in-progress/cards/y7hp", "← to the same place in In progress")
	same(m.scrolled[#m.scrolled], { key = MAIN .. "/in-progress/cards/y7hp", align = "nearest" }, "its card in view")
	-- a refresh: a3's session has no known start, and kite-2's session on its own k10 is not kite's
	n = #m.scrolled
	answer(w, "proj-rich-times")
	same({ info("in-progress", "a3"), info("in-progress", "y7hp"), info("todo", "k10") }, { "", "4m", "#2" }, "no time invented, none borrowed from kite-2")
	eq(m.node(MAIN .. "/in-progress/cards/y7hp").attrs["aria-selected"], "true", "the selection kept")
	eq(#m.scrolled, n, "a refresh scrolls nothing")
end)

case("selection, folds, closed rows shown, search and scroll survive a refresh, a layout change, Back and a reload", function(w)
	scene(w, nil, "proj-rich")
	local b = project(w, 11, KITE)
	local m = b.mount
	m.click(at(m, "qjvn"))
	w.flush()
	m.event(at(m, "w142"), "click", nil, at(m, "w142") .. "/fold")
	m.click(MAIN .. "/e:win/kids/closed:>win")
	m.event(MAIN, "scroll", nil)
	local tree = { "w142", "win", "n601", "lay", "y7hp", "qjvn", "long", "d1", "k10", "k9" }
	same(rows(m), tree, "w142 folded, win's closed shown")
	answer(w, "proj-rich-moved")
	same(rows(m), tree, "the same after a refresh")
	eq(m.model.issues.detail.issue, "qjvn", "the selection")
	eq(m.node(at(m, "qjvn")).attrs["aria-selected"], "true", "drawn selected")
	-- Back closes the sheet, focus on its row
	m.focus(SHEET)
	m.press("escape")
	eq(m.focused, at(m, "qjvn"), "focus back on qjvn")
	-- to the Board and back: folds and selection kept, the selection brought into view
	viewWith(m, "board")
	eq(m.node(MAIN .. "/in-progress/cards/qjvn").attrs["aria-selected"], "true", "selected on the Board")
	eq(m.focused, MAIN .. "/in-progress/cards/qjvn", "focus on its card")
	viewWith(m, "tree")
	same(rows(m), tree, "the tree as it was")
	eq(m.focused, at(m, "qjvn"), "focus on its row")
	eq(m.scrolled[#m.scrolled].key, at(m, "qjvn"), "scrolled into view")
	-- a reload
	m.type(FILTER, "restore")
	local saved = b.saved
	local w2 = fake.world(fake.sources)
	scene(w2, nil, "proj-rich")
	local m2 = project(w2, 11, KITE, saved).mount
	eq(m2.node(FILTER).value, "restore", "the search back")
	same(rows(m2), rows(m), "the same rows")
	eq(m2.model.issues.detail.issue, "qjvn", "the selection back")
	yes(#m2.scrolls > 0 and m2.scrolls[1].key == MAIN, "the list scrolled back")
	viewWith(m2, "list")
	eq(m2.node(BR).attrs["data-layout"], "list", "a layout applied after a reload")
	w2.finish()
end)
