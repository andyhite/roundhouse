--!strict
-- The rail cases on the fake SDK (test/luau/fake-tern.luau): the rail beside the page in a wide block and the dropdown in
-- a narrow one, a project's page (head, stats, tabs), its Sessions as agent rows, and the keyboard-only way through it all
-- (Esc to the rail, ↑↓ walking its entries, p, s and ⇧S on the page shown, Tab between tabs). Their fixture is
-- cases-rail.fixtures.js (a towerView answer: ralpha runs two sessions, a blocked run and an idle slot with a failing main
-- and a run limit; rbeta runs nothing; rcarol is stopped). Every case name starts with "rail:".
local fake, FIXTURES = ...
local case, eq, same, yes, has, lacks = fake.case, fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local find, decode = fake.find, fake.jsonDecode

local BIN = "/plugin/bin/roundhouse"
local ALPHA, BETA, CAROL = "/r/ralpha", "/r/rbeta", "/r/rcarol"
local RAIL, PLACES, PROJECTS = "main.frame.rail", "main.frame.rail.places", "main.frame.rail.projects"

-- The host half loaded with the three projects listed, a block open in pane 5 and the fixture drawn. Previews of a
-- running loop (--dry-run) are answered with an error: no case here is about them.
local function scene(w: any, fixture: string?): any
	w.respond(function(call)
		if table.find(call.argv, "--dry-run") then
			return { status = 1, stdout = '{"error":"no preview here"}' }
		end
		return nil
	end)
	w.kv.set("projects", { { path = ALPHA }, { path = BETA }, { path = CAROL } })
	w.load("host")
	local b = w.open(5)
	w.flush() -- the watcher starts on the next tick
	w.say(w.children[1], FIXTURES[fixture or "rail"])
	return b
end

local function page(b: any): any
	return find(b.view().main, "col", "page")
end

local function walk(n: any, f: (any) -> ())
	if type(n) ~= "table" then
		return
	end
	f(n)
	for _, c in (if type(n.c) == "table" then n.c else {}) do
		walk(c, f)
	end
end

-- A click on a rail entry: the places list's ("overview", "needs") or the projects list's (a dir).
local function railPick(b: any, entry: string)
	local list = if entry == "overview" or entry == "needs" then PLACES else PROJECTS
	b.event({ ev = "select", id = list, item = `{list}.{entry}` })
end

-- The rail entry drawn selected, as its id: the one list's `selected` less the list's own id.
local function shown(b: any): string?
	local rail = find(b.view().main, "col", "rail")
	for _, k in { "places", "projects" } do
		local list = find(rail, "list", k)
		if list.p.selected then
			return string.sub(list.p.selected, #`{RAIL}.{k}` + 2)
		end
	end
	return nil
end

-- The dropdown's value (narrow block).
local function jumped(b: any): string
	return b.view().main.c[1].p.value
end

local function narrow(b: any)
	rawset(b.cx, "cols", 100)
end

local function title(b: any): string
	return fake.text(find(page(b), "row", "title"))
end

local function badgeTexts(a: any): { string }
	local out = {}
	for _, x in a.p.badges or {} do
		table.insert(out, x.text)
	end
	return out
end

-- ---------------------------------------------------------------- the rail

case("rail: the rail lists Overview, Needs you with its count and each project with busy/slots · state, its needs-you count and its tone", function(w)
	local b = scene(w)
	local rail = find(b.view().main, "col", "rail")
	yes(rail, "the rail")
	local places, projects = find(rail, "list", "places"), find(rail, "list", "projects")
	same({ places.c[1].p.key, places.c[2].p.key }, { "overview", "needs" }, "the places")
	eq(places.c[1].p.label, "Overview", "Overview")
	eq(places.c[2].p.label, "Needs you", "Needs you")
	eq(places.c[2].p.value, "2", "Needs you's count: a1's agent waits, a3 is blocked")
	has(fake.text(find(rail, "rule", "rule")), "Projects", "the rule")
	local want = {
		{ ALPHA, "ralpha", "2/3 · running", "2", "error" }, -- main failing
		{ BETA, "rbeta", "0/2 · running", "", "success" },
		{ CAROL, "rcarol", "0/? · stopped", "", "muted" },
	}
	eq(#projects.c, #want, "one item per project")
	for i, e in want do
		local p = projects.c[i].p
		same({ p.key, p.label, p.detail, p.value, p.tone }, e, `project {i}`)
	end
	local add = find(rail, "button", "add-project")
	eq(add.p.variant, "quiet", "Add project")
	eq(shown(b), "overview", "the Overview shows first")
	eq(find(page(b), "tabs", "nav"), nil, "the Overview has no tabs")
end)

case("rail: selecting a project shows its page: name, state badge, path, its buttons, the stats strip and its tabs; no breadcrumb or back button anywhere", function(w)
	local b = scene(w)
	railPick(b, ALPHA)
	eq(shown(b), ALPHA, "the rail follows")
	local head = find(page(b), "row", "head")
	local t = find(head, "row", "title")
	has(fake.text(find(t, "text", "name")), "ralpha", "the name")
	has(fake.text(find(t, "badge", "state")), "running", "the state badge")
	has(fake.text(find(t, "text", "sub")), "/r/ralpha", "the path")
	local actions = find(head, "row", "actions")
	has(fake.text(find(actions, "button", "pause")), "Pause", "Pause")
	has(fake.text(find(actions, "button", "stop")), "Stop", "Stop")
	local stats = fake.text(find(page(b), "stats", "stats"))
	for _, s in { "Slots", "Main", "Check", "Run budget" } do
		has(stats, s, "ralpha's stats")
	end
	has(stats, "failing", "its main")
	local tabs = fake.text(find(page(b), "tabs", "nav"))
	for _, s in { "Sessions", "Needs you", "Issues", "Feed" } do
		has(tabs, s, "its tabs")
	end
	lacks(tabs, "Recent", "no Recent tab")
	walk(b.view().main, function(n)
		yes(n.k ~= "breadcrumb" and (n.p == nil or (n.p.key ~= "back" and n.p.key ~= "trail" and n.p.key ~= "breadcrumb")), `no breadcrumb or back: {n.k}`)
	end)
	-- Run budget only where a run limit is configured; a stopped project offers Start
	railPick(b, BETA)
	lacks(fake.text(find(page(b), "stats", "stats")), "Run budget", "rbeta has no run limit")
	has(fake.text(find(page(b), "stats", "stats")), "Slots", "rbeta's stats")
	railPick(b, CAROL)
	has(fake.text(find(find(page(b), "row", "head"), "row", "actions")), "Start", "rcarol's buttons")
	has(fake.text(find(page(b), "row", "title")), "stopped", "rcarol's badge")
end)

-- ---------------------------------------------------------------- the dropdown

case("rail: a block narrower than 140 columns has the dropdown first and no rail; choosing an entry shows its page; wide again, the rail is back", function(w)
	local b = scene(w)
	narrow(b)
	local main = b.view().main
	eq(find(main, "col", "rail"), nil, "no rail")
	local jump = main.c[1]
	same({ jump.k, jump.p.key }, { "select", "jump" }, "the dropdown is main's first child")
	local values, labels = {}, {}
	for _, o in jump.p.options do
		table.insert(values, o.value)
		table.insert(labels, o.label)
	end
	same(values, { "overview", "needs", ALPHA, BETA, CAROL, "settings" }, "its entries, Settings last")
	same(labels, { "Overview", "Needs you", "ralpha", "rbeta", "rcarol", "Settings" }, "their labels")
	eq(jump.p.value, "overview", "the entry shown")
	b.event({ ev = "change", id = "main.jump", value = BETA })
	eq(jumped(b), BETA, "the dropdown follows")
	has(title(b), "rbeta", "rbeta's page")
	b.event({ ev = "change", id = "main.jump", value = "needs" })
	eq(jumped(b), "needs", "Needs you")
	rawset(b.cx, "cols", 140)
	yes(find(b.view().main, "col", "rail"), "the rail is back")
	eq(find(b.view().main, "select", "jump"), nil, "no dropdown")
end)

-- ---------------------------------------------------------------- Sessions as cards

case("rail: a project's Sessions are a card each (issue id, role and state badges, title, model, tool count, cost and age) over a second line; an idle slot is a card with no actions", function(w)
	local b = scene(w)
	railPick(b, ALPHA)
	local list = find(page(b), "col", "agents")
	local byName = {}
	local rows = fake.sessionRows(list)
	eq(#rows, #list.c, "every row is a session row")
	for _, a in rows do
		byName[a.p.name] = a
	end
	local a1, a2, idle = byName.a1, byName.a2, byName.idle
	same({ a1.p.task, a1.p.model, a1.p.stats.cost, a1.p.stats.age }, { "Parse the config", "claude-sonnet-5-5:low", 1.5, 720000 }, "a1")
	same(badgeTexts(a1), { "generator", "asks you" }, "a1 asks you: a state badge")
	same(badgeTexts(a2), { "evaluator" }, "a2 works: its role alone")
	eq(a1.p.line, "waiting for an answer", "a1's second line: its state's own text, never Working…")
	same({ a2.p.tool.name, a2.p.tool.intent, a2.p.tool.age }, { "bash", "bun test test/loop.test.js", 8000 }, "a2's second line: the tool it runs")
	same(byName.a2.cols, { "glyph", "id", "role", "task", "model", "tools", "cost", "age" }, "a2's card: glyph, id, role badge, title, then model, tool count, cost and age, each as wide as it is")
	same(byName.a2.cols2, { "text", "age" }, "its second line: the tool at the card's edge, its timer at the right")
	eq(a1.p.key, "run r1", "the key is the row's id")
	eq(a1.p.actions.click, "row=run r1", "click")
	eq(a1.p.actions.dblclick, "open-row=run r1", "double-click")
	eq(a1.p.role, "roundhouse.row", "unselected")
	same({ idle.p.status, idle.p.actions, idle.p.line }, { "idle", nil, "" }, "the idle slot, its second line kept, empty")
	has(idle.p.title, "free slot", "its tooltip")
	-- the tooltips on the rows: one line, at most two sentences
	for _, r in rows do
		if r.p.title then
			yes(not string.find(r.p.title, "\n") and #r.p.title <= 120 and select(2, string.gsub(r.p.title, "[.;] ", "")) <= 1, r.id .. "'s tooltip: " .. r.p.title)
		end
	end
	eq(find(page(b), "split", "sessions"), nil, "nothing selected: no split")
	yes(find(page(b), "col", "sessions"), "the list alone")
	lacks(b.text("main"), "selected", "no empty-state pane")
	eq(find(page(b), "card", "detail"), nil, "no card")
end)

-- The session sheet, its texts in order: { "<title> <target>  <took/age> <status> <detail>" } of its trace's lines.
local function traceLines(sheet: any): { string }
	local out = {}
	for _, l in find(sheet, "trace", "steps").p.lines do
		table.insert(out, `{l.icon} {l.title} {l.target} {l.status} {l.took or l.age} {l.detail or ""}`)
	end
	return out
end
local function sheetOf(b: any): any
	return b.view().layer and find(b.view().layer, "overlay", "sheet")
end

case("rail: a session row on a project's card in the Overview shows its current tool and target under it and its tool count; a click opens its project's page with its sheet at the right", function(w)
	local b = scene(w)
	local row = find(find(b.view().main, "card", "project " .. ALPHA), "agent", "run r2")
	same({ row.p.tool.name, row.p.tool.intent, row.p.tool.age, row.p.stats.tools }, { "bash", "bun test test/loop.test.js", 8000, 7 }, "a2's tool line and its tool count")
	eq(find(find(b.view().main, "card", "project " .. ALPHA), "agent", "run r1").p.tool, nil, "a1, with no transcript read, has no tool line")
	eq(#fake.sessionRows(find(b.view().main, "card", "project " .. ALPHA)), 0, "the Overview's rows are Tern's agent rows, no card each")
	b.event({ ev = "action", act = "go-row", value = "run r2" })
	eq(shown(b), ALPHA, "its project's page")
	local sheet = sheetOf(b)
	yes(sheet, "a2's sheet")
	same({ sheet.p.side, sheet.p.modal, sheet.p.head[2].t }, { "right", nil, "a2" }, "docked right, not modal, headed by the issue")
	-- the same row on the project's page, with its tool line
	local r2
	for _, r in fake.sessionRows(page(b)) do
		r2 = if r.id == "run r2" then r else r2
	end
	same({ r2.p.tool.intent, r2.p.stats.tools, r2.p.role }, { "bun test test/loop.test.js", 7, "roundhouse.picked" }, "the row on its page: its tool and count, selected")
end)

case("rail: the sheet shows the session's facts, its lifecycle at its stage and its recent steps, a failed one with its note; no card stacks under the list; a double-click opens its tab", function(w)
	local b = scene(w)
	railPick(b, ALPHA)
	b.event({ ev = "action", act = "row", value = "run r2" })
	eq(find(page(b), "split", "sessions"), nil, "no card under the list")
	local roles = {}
	for _, r in fake.sessionRows(page(b)) do
		roles[r.id] = r.p.role
	end
	eq(roles["run r2"], "roundhouse.picked", "the row picked")
	eq(roles["run r1"], "roundhouse.row", "the other one not")
	local sheet = sheetOf(b)
	local text = fake.text(sheet)
	for _, t in { "working", "evaluator", "claude-sonnet-5-5:low", "Started", "12m ago", "Cost", "$1.50", "Worktree" } do
		has(text, t, "the sheet's facts")
	end
	local items = {}
	for _, it in find(sheet, "checklist", "lifecycle").p.phases[1].items do
		table.insert(items, it.status)
	end
	same(items, { "done", "done", "done", "active", "pending" }, "an evaluator reviewing: claimed, generator and precheck done, evaluator active")
	same(traceLines(sheet), {
		"terminal Ran bun test test/loop.test.js error 41000 2 failed",
		"pen Edited src/loop.js done 900 ",
		"terminal Running bun test test/loop.test.js running 8000 ",
	}, "its steps oldest first, the one in progress last")
	same(w.events, {}, "a click opens nothing")
	b.event({ ev = "action", act = "open-row", value = "run r2" })
	same(w.events, { { pane = 5, open = "roundhouse://focus/12" } }, "the double-click's open")
end)

-- The sheet's stats strip and its kv, as label lists.
local function sheetSlots(b: any): ({ string }, { string })
	local sheet = sheetOf(b)
	local tiles, kv = {}, {}
	for _, it in find(sheet, "stats", "stats").p.items do
		table.insert(tiles, it.label)
	end
	for _, row in find(sheet, "kv", "facts").p.items do
		table.insert(kv, row[1])
	end
	return tiles, kv
end

case("rail: the sheet places each fact by the slot towerView gives it: Started and Cost as tiles, Worktree in the kv", function(w)
	local b = scene(w)
	railPick(b, ALPHA)
	b.event({ ev = "action", act = "row", value = "run r2" })
	local tiles, kv = sheetSlots(b)
	same(tiles, { "Started", "Cost" }, "the stats strip")
	same(kv, { "Worktree" }, "the kv")
	same(find(sheetOf(b), "stats", "stats").p.items[2].value, { { t = "$1.50", s = "mono" } }, "the Cost tile's value")
end)

case("rail: Cost renamed in src/ (the fixture's label) stays the second tile with its value: the sheet places by slot, never by label", function(w)
	local b = scene(w, "rail-cost-renamed")
	railPick(b, ALPHA)
	b.event({ ev = "action", act = "row", value = "run r2" })
	local tiles, kv = sheetSlots(b)
	same(tiles, { "Started", "Spend" }, "the stats strip with Cost renamed")
	same(kv, { "Worktree" }, "the kv with Cost renamed")
	same(find(sheetOf(b), "stats", "stats").p.items[2].value, { { t = "$1.50", s = "mono" } }, "the renamed tile's value")
end)

-- The sheet's live part `title` (detail.live): its kv as "label value" lines, and its trace's lines if any.
local function livePart(b: any, title: string): ({ string }?, { string })
	local kv = find(sheetOf(b), "kv", "live " .. title)
	if not kv then
		return nil, {}
	end
	local rows, lines = {}, {}
	for _, row in kv.p.items do
		local text = {}
		for _, s in row[2] do
			table.insert(text, `{s.t}{if s.s == "muted" then " (muted)" else ""}`)
		end
		table.insert(rows, `{row[1]} {table.concat(text)}`)
	end
	local trace = find(sheetOf(b), "trace", "lines " .. title)
	for _, l in if trace then trace.p.lines else {} do
		table.insert(lines, `{l.icon} {l.title} {l.target} {l.status} {l.age} {l.detail}`)
	end
	return rows, lines
end

case("rail: a running session's sheet shows its context (zero as 0) and its running subagents with omp's estimates marked as such; a session whose omp can't say reads unavailable", function(w)
	local b = scene(w, "rail-live")
	railPick(b, ALPHA)
	b.event({ ev = "action", act = "row", value = "run r2" })
	local context = livePart(b, "Context")
	same(context, { "Used 42k of 200k (21%)", "Free 138k", "Compaction reserve 20k", "System prompt 9.2k", "Skills 0", "Messages 33k" }, "a2's context, its skills at 0")
	local agents, lines = livePart(b, "Subagents")
	same(agents, { "Running 2", "Finished 1" }, "a2's subagent counts")
	same(lines, {
		"app-omp ParserTests running running 180000 ~40% done (estimate)",
		"app-omp DocsPass running running 60000 no estimate",
	}, "each running subagent, its estimate marked, none claimed where omp has none")
	has(fake.text(sheetOf(b)), "Lifecycle", "under the lifecycle as before")
	b.key("up")
	eq(b.state.sel, "run r1", "a1")
	same(livePart(b, "Context"), { "Context unavailable (muted)" }, "a1's omp can't say its context")
	local a1agents, a1lines = livePart(b, "Subagents")
	same({ a1agents, a1lines }, { { "Subagents unavailable (muted)" }, {} }, "nor its subagents")
end)

case("rail: a running session whose omp has reported neither (an older extension, no read yet) shows no context or subagents part", function(w)
	local b = scene(w)
	railPick(b, ALPHA)
	b.event({ ev = "action", act = "row", value = "run r2" })
	eq(livePart(b, "Context"), nil, "no context part")
	eq(find(sheetOf(b), "rule", "rule Subagents"), nil, "nor a subagents part")
end)

case("rail: with the sheet open ↑↓ move to the next session and the sheet follows; Esc closes it, and so does its close button", function(w)
	local b = scene(w)
	railPick(b, ALPHA)
	b.event({ ev = "action", act = "row", value = "run r2" })
	eq(sheetOf(b).p.head[2].t, "a2", "a2's sheet")
	b.key("up")
	eq(b.state.sel, "run r1", "↑ selects a1")
	eq(sheetOf(b).p.head[2].t, "a1", "the sheet follows to a1")
	b.key("down")
	eq(sheetOf(b).p.head[2].t, "a2", "↓ back to a2")
	yes(b.key("escape"), "Esc is taken")
	eq(sheetOf(b), nil, "Esc closed the sheet")
	eq(b.state.sel, nil, "and dropped the selection")
	yes(not b.state.railFocus, "the page keeps the keys")
	b.event({ ev = "action", act = "row", value = "run r2" })
	same({ sheetOf(b).p["end"], find(sheetOf(b), "button", "close").p.actions.click }, { "layer.sheet.close", "sheet-close" }, "the close button at the head's end")
	b.press("layer", "close")
	eq(sheetOf(b), nil, "the close button closed it")
end)

case("rail: the sheet's Show tab shows its tab and Evidence its evidence; Stop session asks in a modal first: Cancel runs nothing, its Stop session closes the session's tab with tern close", function(w)
	local b = scene(w)
	railPick(b, ALPHA)
	b.event({ ev = "action", act = "row", value = "run r2" })
	local foot = find(sheetOf(b), "row", "foot")
	local labels = {}
	for _, x in foot.c do
		table.insert(labels, `{x.p.text}:{x.p.variant}`)
	end
	same(labels, { "Evidence:quiet", "Stop session:danger", "Show tab:primary" }, "the footer")
	b.press("layer", "reveal")
	same(w.events, { { pane = 5, open = "roundhouse://focus/12" } }, "Show tab shows its tab")
	b.press("layer", "evidence")
	eq(w.toasts[#w.toasts].text, "a2 has no evidence folder", "Evidence says it has none")
	-- Stop session: the modal asks; Cancel closes it and runs nothing
	b.press("layer", "stop-session")
	has(b.text("layer"), "Stop a2's session?", "the modal asks")
	eq(find(sheetOf(b), "button", "reveal").p.variant, "default", "the modal's choice is the one primary")
	b.press("layer", "cancel")
	lacks(b.text("layer"), "Stop a2's session?", "Cancel closed the modal")
	b.key("escape") -- Esc in the modal cancels too; a second closes the sheet
	b.event({ ev = "action", act = "row", value = "run r2" })
	b.press("layer", "stop-session")
	yes(b.key("escape"), "Esc in the modal")
	lacks(b.text("layer"), "Stop a2's session?", "Esc closed the modal")
	yes(sheetOf(b), "the sheet stays")
	eq(#w.callsWith("close"), 0, "nothing stopped")
	-- its Stop session (↵ too) closes the session's tab, then toasts
	w.respond(function(call)
		return if call.argv[1] == "tern" and call.argv[2] == "close" then { status = 0 } else nil
	end)
	b.press("layer", "stop-session")
	b.key("enter")
	local runs = w.callsWith("close")
	eq(#runs, 1, "tern close runs once")
	same(runs[1].argv, { "tern", "close", "12" }, "it closes a2's tab")
	eq(runs[1].cwd, ALPHA, "in its project")
	lacks(b.text("layer"), "Stop a2's session?", "the modal closed")
	w.flush()
	eq(w.toasts[#w.toasts].text, "Stopped a2's session", "the toast once it closed")
end)

case("rail: Stop session runs tern by name, and finds it through the plugin's PATH: tern's folders first, then the daemon's", function(w)
	w.os = "linux"
	w.env.PATH = "/opt/tools/bin"
	w.paths["/home/u/.local/bin"], w.paths["/opt/tools/bin"] = {}, {}
	w.respond(function(call)
		return if call.argv[1] == "tern" then { status = 0 } else nil
	end)
	local b = scene(w)
	railPick(b, ALPHA)
	b.event({ ev = "action", act = "row", value = "run r2" })
	b.press("layer", "stop-session")
	b.key("enter")
	local runs = w.callsWith("close")
	eq(#runs, 1, "tern close runs once")
	eq(runs[1].argv[1], "tern", "a bare name, left to the PATH")
	eq(runs[1].env.PATH, "/home/u/.local/bin:/opt/tools/bin", "the plugin's PATH, where tern lives")
end)

case("rail: a Stop session that fails toasts why; a blocked run's sheet offers no Stop session or Show tab", function(w)
	local b = scene(w)
	railPick(b, ALPHA)
	w.respond(function(call)
		return if call.argv[2] == "close" then { status = 1, stderr = "tern: no block 12\n" } else nil
	end)
	b.event({ ev = "action", act = "row", value = "run r2" })
	b.press("layer", "stop-session")
	b.press("layer", "stop-session-ok")
	w.flush()
	same({ w.toasts[#w.toasts].text, w.toasts[#w.toasts].sub }, { "Can't stop a2's session", "tern: no block 12" }, "why it failed")
	b.event({ ev = "select", item = "run r3" })
	same({ find(sheetOf(b), "button", "stop-session").p.disabled, find(sheetOf(b), "button", "reveal").p.disabled }, { "Its tab isn't open", "Its tab isn't open" }, "a3 has no tab")
	b.event({ ev = "action", act = "stop-session" })
	lacks(b.text("layer"), "Stop a2's session?", "nothing to ask about")
end)

-- ---------------------------------------------------------------- keyboard

case("rail: Esc gives the rail the keys and ↑↓ walk Overview, Needs you and each project, clamped at the ends; ↵ gives them back", function(w)
	local b = scene(w)
	yes(b.key("escape"), "Esc is taken")
	for _, t in { "↑↓", "move", "page" } do
		has(b.text("dock"), t, "the rail's keys")
	end
	lacks(b.text("dock"), "pause", "the Overview offers no loop keys (several run)")
	local function step(key: string, want: string)
		yes(b.key(key), key)
		eq(shown(b), want, `after {key}`)
	end
	step("up", "overview") -- clamped
	step("down", "needs")
	step("down", ALPHA)
	has(title(b), "ralpha", "ralpha's page")
	step("down", BETA)
	has(title(b), "rbeta", "rbeta's page")
	step("down", CAROL)
	step("down", CAROL) -- clamped
	step("up", BETA)
	step("up", ALPHA)
	step("up", "needs")
	step("up", "overview")
	step("up", "overview")
	step("down", "needs")
	step("down", ALPHA)
	-- ↵ gives the keys back: ↓ now selects a row of the page, not the next entry
	yes(b.key("enter"), "↵")
	lacks(b.text("dock"), "move", "the page's keys")
	b.key("down")
	eq(shown(b), ALPHA, "the rail stays")
	eq(b.state.sel, "run r1", "↓ selects the first row")
	-- r1's agent waits for input, so its answer field takes the first Esc; the next one goes to the rail
	b.key("escape")
	eq(b.state.sel, nil, "the field's Esc")
	b.key("escape")
	has(b.text("dock"), "move", "the rail's keys again")
	b.key("right")
	eq(b.state.railFocus, false, "→ gives them back")
	-- a click on the page's row gives the page the keys
	b.key("escape")
	b.event({ ev = "action", act = "row", value = "run r2" })
	eq(b.state.railFocus, false, "a click on a row")
end)

case("rail: a page's bar says Esc rail", function(w)
	local b = scene(w)
	railPick(b, ALPHA)
	b.key("enter") -- the page has the keys
	has(b.text("dock"), "Esc", "the page's bar")
	has(b.text("dock"), "rail", "the page's bar")
end)

case("rail: in the narrow block the same Esc and ↑↓ change the dropdown's value", function(w)
	local b = scene(w)
	narrow(b)
	b.key("escape")
	eq(jumped(b), "overview", "Esc alone shows nothing new")
	b.key("down")
	eq(jumped(b), "needs", "↓")
	b.key("down")
	eq(jumped(b), ALPHA, "↓")
	b.key("up")
	eq(jumped(b), "needs", "↑")
end)

case("rail: with a project's page shown from the rail, p pauses its loop in its dir, s opens Stop's modal with Stop now on ↵ (Esc closes it) and ⇧S does nothing", function(w)
	local b = scene(w)
	b.key("escape")
	b.key("down")
	b.key("down")
	eq(shown(b), ALPHA, "ralpha's page")
	b.key("p", "p")
	local pause = w.callsWith("--pause")
	eq(#pause, 1, "one pause")
	same({ table.unpack(pause[1].argv, 1, 2) }, { "bun", BIN }, "the program")
	same({ table.unpack(pause[1].argv, 3) }, { "--pause" }, "the arguments")
	eq(pause[1].cwd, ALPHA, "ralpha's dir")
	w.reply(pause[1], { status = 0 })
	w.flush()
	b.key("s", "s")
	has(b.text("layer"), "Let them finish", "Stop's modal")
	has(b.text("layer"), "Stop ralpha's loop?", "for ralpha's loop")
	eq(find(b.view().layer, "button", "stop-now").p.variant, "primary", "Stop now on ↵")
	b.key("escape")
	lacks(b.text("layer"), "Let them finish", "closed by Esc")
	b.key("S", "S", { shift = true })
	lacks(b.text("layer"), "Stop ralpha's loop?", "⇧S opens nothing")
	b.key("escape")
	eq(#w.callsWith("--stop"), 0, "nothing stopped")
end)

case("rail: Tab moves between a project's tabs while the rail holds the keys", function(w)
	local b = scene(w)
	railPick(b, ALPHA)
	local seen = {}
	for i = 1, 5 do
		table.insert(seen, b.state.view)
		b.key("tab")
	end
	same(seen, { "sessions", "needs", "issues", "board", "feed" }, "the tabs in order")
	eq(shown(b), ALPHA, "the rail stays on the project")
end)
