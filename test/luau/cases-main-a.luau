--!strict
-- The plugin's cases for the block's views, rows, toasts, palette and replies on the fake SDK
-- (test/luau/fake-tern.luau), the decisions test/tern-plugin.test.js's tests of the block used to make in a real Tern.
-- Their tower answers are real towerView output (cases-main-a.fixtures.js, for hand-built repos), drawn by the real
-- host.luau and window.luau; a view is read as the tree the block returns (no layout, no CSS: those stay real).
local eq, same, yes, has, lacks = fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local function case(name: string, run: (any) -> ()) -- every name starts main-a: so `run.js main-a` runs these
	fake.case("main-a: " .. name, run)
end
local decode = fake.jsonDecode

local function fx(name: string): string
	return FIXTURES["main-a " .. name]
end

local PLUGIN = "/plugin/bin/roundhouse"
local DRY = { status = 1, stdout = '{"error":"no preview here"}' } -- a running loop's preview (`roundhouse --dry-run --json`): not what these cases are about

-- The host half loaded with `projects` listed (their dirs), a block open in pane 5 and its watcher started, answered
-- with fixture `first` (none: no answer yet): (block, watcher).
local function scene(w: any, projects: { string }, first: string?): (any, any)
	w.respond(function(call)
		return if table.find(call.argv, "--dry-run") then DRY else nil
	end)
	if #projects > 0 then
		local list = {}
		for _, p in projects do
			table.insert(list, { path = p })
		end
		w.kv.set("projects", list)
	end
	w.load("host")
	local b = w.open(5)
	w.flush() -- the watcher starts on the next tick
	local watcher = w.children[1]
	if first then
		w.say(watcher, fx(first))
	end
	return b, watcher
end

local OVERVIEW = { "/r/alpha", "/r/beta", "/r/delta", "/r/gamma" }

-- ---- reading a view

local function trim(s: string): string
	return (string.match(s, "^%s*(.-)%s*$") :: string)
end

-- A cell or span list as text: each span trimmed (a column's padding is a span of spaces of its own), joined by sep.
local function cellText(c: any, sep: string?): string
	if type(c) == "string" then
		return trim(c)
	elseif type(c) ~= "table" then
		return ""
	elseif c.t ~= nil then
		return trim(tostring(c.t))
	elseif c.badge ~= nil then
		return cellText(c.badge.text, sep)
	elseif c.text ~= nil then
		return cellText(c.text, sep)
	end
	local out = {}
	for _, x in c do
		local t = cellText(x, sep)
		if t ~= "" then
			table.insert(out, t)
		end
	end
	return table.concat(out, sep or "")
end

local function walk(n: any, f: (any) -> ())
	if type(n) ~= "table" then
		return
	end
	if n.k then
		f(n)
	end
	for _, c in (if type(n.c) == "table" then n.c else {}) do
		walk(c, f)
	end
end

-- Every node of `kind` in the view's regions (main, dock, layer), in tree order.
local function nodesOf(b: any, kind: string): { any }
	local out = {}
	local v = b.view()
	for _, region in { "main", "dock", "layer" } do
		walk(v[region], function(n)
			if n.k == kind then
				table.insert(out, n)
			end
		end)
	end
	return out
end

local function keyed(b: any, kind: string, key: string): any
	local v = b.view()
	for _, region in { "main", "dock", "layer" } do
		local hit = fake.find(v[region], kind, key)
		if hit then
			return hit
		end
	end
	return nil
end

-- The rows of the view's table n (1 = the first): { id, cells = trimmed texts, row }.
local function rowsOf(b: any, n: number?): { any }
	local t = nodesOf(b, "table")[n or 1]
	yes(t, "the view has a table")
	local out = {}
	for _, r in t.p.rows do
		local cells = {}
		for _, c in r.cells do
			table.insert(cells, cellText(c))
		end
		table.insert(out, { id = r.id, cells = cells, row = r })
	end
	return out
end

local function rowWith(b: any, text: string): any
	for _, t in nodesOf(b, "table") do
		for _, r in t.p.rows do
			for _, c in r.cells do
				if cellText(c) == text or cellText(c, " ") == text then
					return r
				end
			end
		end
	end
	error("no row with a cell " .. text, 2)
end

-- What a project's Overview card says: its state (the status chip, else the state badge), its sessions' count, and its
-- summary's texts by label ("main", "queue", "check") with that label's value; nothing for a text the card omits.
local function cardFacts(b: any, name: string): any
	local card = keyed(b, "card", "project /r/" .. name)
	yes(card, "the card of " .. name)
	local state = card.p.status
	for _, bd in fake.allWithIds(card, "x", "badge", {}) do
		if bd.node.p.key == "state" then
			state = bd.node.p.text
		end
	end
	local out = { state = state, sessions = 0, idle = 0 }
	for _, a in fake.allWithIds(card, "x", "agent", {}) do
		if string.sub(a.node.p.key, 1, 5) == "idle " then
			out.idle += 1
		else
			out.sessions += 1
		end
	end
	local summary = fake.find(card, "row", "summary")
	for _, t in (if summary then summary.c else {}) do
		if t.k == "text" then
			local label, value = string.match(cellText(t.p.spans, " "), "^(%S+) ?(.*)$")
			out[label] = value
		end
	end
	return out
end

-- A project's tabs. The Overview has none (its two pages are the rail's entries), so the cases read its view's id.
local function tabs(b: any): { string }
	local out = {}
	for _, i in keyed(b, "tabs", "nav").p.items do
		table.insert(out, cellText(i.label, " "))
	end
	return out
end

local function activeTab(b: any): string
	local t = keyed(b, "tabs", "nav")
	return if t then t.p.active else b.state.view
end

-- The page: everything in main but the rail (or the dropdown), for reads the rail's own rules and text would confuse.
local function page(b: any): any
	return fake.find(b.view().main, "col", "page")
end

-- Every node of `kind` in the page, in tree order.
local function pageNodes(b: any, kind: string): { any }
	local out = {}
	walk(page(b), function(n)
		if n.k == kind then
			table.insert(out, n)
		end
	end)
	return out
end

-- The rail's entries, { key, label, detail, value }: Overview and Needs you, then a project each.
local function railItems(b: any): { any }
	local out = {}
	for _, list in { "places", "projects" } do
		for _, i in fake.find(b.view().main, "list", list).c do
			table.insert(out, { key = i.p.key, label = i.p.label, detail = i.p.detail, value = i.p.value })
		end
	end
	return out
end

-- The rows of a project's Sessions' running part (fake.sessionRows: { id, p = the row's props and what its cells show }):
-- unselectable ones (an idle slot, a merge) have no actions. The Recent section's rows are recentOf's.
local function agentsOf(b: any): { any }
	return fake.sessionRows(keyed(b, "col", "agents"))
end

-- The rows of a project's Recent section, as agentsOf's.
local function recentOf(b: any): { any }
	return fake.sessionRows(keyed(b, "col", "recent"))
end

-- The head's title row (tile, name, state badge, sub line: path or meta and freshness) as one text.
local function headText(b: any): string
	return fake.text(keyed(b, "row", "head").c[1])
end

-- Every button's label but the rail's own (Add project and Settings, quiet).
local function buttonLabels(b: any): { string }
	local out = {}
	for _, n in nodesOf(b, "button") do
		if n.p.variant ~= "quiet" or (n.p.key ~= "add-project" and n.p.key ~= "settings") then
			table.insert(out, n.p.text)
		end
	end
	return out
end

-- The key hints of the bar under the view (its ? seg's hovercard), as one line.
local function bar(b: any): string
	local keys = b.view().dock and fake.find(b.view().dock, "seg", "keys")
	if not keys then
		return ""
	end
	local parts = {}
	for _, s in keys.p.hovercard.p.spans do
		table.insert(parts, trim(s.t))
	end
	return table.concat(parts, " ")
end

local function showView(b: any, id: string)
	b.event({ ev = "select", id = "main.frame.page.nav", item = id })
end

local function openProject(b: any, dir: string)
	b.event({ ev = "action", act = "open", value = dir })
end

local function toastTexts(w: any): { string }
	local out = {}
	for _, t in w.toasts do
		table.insert(out, if t.sub then `{t.level}: {t.text} | {t.sub}` else `{t.level}: {t.text}`)
	end
	return out
end

-- ---- no answer yet, and no project listed

case("the block draws a skeleton until the first poll answers, never No projects yet; then an empty state says no project is listed, with Add project in its head and as its one action, no stats and no key hints, and Add project opens its picker", function(w)
	local b, watcher = scene(w, {})
	yes(keyed(b, "skeleton", "projects"), "the skeleton")
	eq(w.blockDefs.loops.title(b.state), "Roundhouse", "the title before an answer")
	for _ = 1, 5 do -- frames pass with no answer: the skeleton stays
		w.advance(100)
		lacks(b.text("main"), "No projects yet", "the view before the first answer")
		yes(keyed(b, "skeleton", "projects"), "the skeleton while unanswered")
	end
	w.say(watcher, fx("empty"))
	eq(keyed(b, "skeleton", "projects"), nil, "the skeleton after the answer")
	eq(w.blockDefs.loops.title(b.state), "Roundhouse", "the title with no project")
	has(b.text("main"), "No projects yet", "the empty state")
	has(b.text("main"), "Add project lists this machine's kata checkouts. Start then runs a project's loop here, with no terminal pane.", "the empty state's text")
	has(headText(b), "0 projects · 0 loops running", "the head row's meta")
	lacks(b.text("main"), "Busy", "no stats tiles with no project")
	eq(bar(b), "", "no key hints: nothing to select or act on")
	has(b.text("dock"), "0 loops running · 0/0 busy", "the status bar still shows")
	same(buttonLabels(b), { "Add project", "Add project" }, "the head's Add project, then the empty state's")
	yes(fake.find(b.view().main, "button", "add-project"), "the rail's own Add project")
	-- the empty state's Add project asks `roundhouse project candidates` (no listed project to pass) and opens the picker
	b.press("main", "add")
	local runs = w.callsWith("candidates")
	eq(#runs, 1, "candidates runs")
	same({ table.unpack(runs[1].argv, 1, 4) }, { "bun", PLUGIN, "project", "candidates" }, "the candidates' command")
	eq(#runs[1].argv, 4, "no project listed: no --listed")
	eq(runs[1].cwd, "/plugin", "the candidates' directory")
	w.reply(runs[1], { status = 0, stdout = '{"items":[{"name":"kata-one","detail":"/r/one","path":"/r/one","group":"Kata projects"}]}' })
	w.flush()
	yes(b.view().layer, "the picker")
	for _, t in { "Add project", "Filter projects", "Kata projects", "kata-one", "Other folder…" } do
		has(b.text("layer"), t, "the Add project picker")
	end
	b.key("escape")
	eq(b.view().layer, nil, "the picker after Esc")
end)

-- ---- the Overview

case("the Overview lists the four projects in the rail with their counts; the title, the rail and the stats strip count what needs you across all of them, the gamma and delta that can't be read as unknown, not counted; it has no tabs strip", function(w)
	local b = scene(w, OVERVIEW, "overview")
	eq(b.state.scope, "all", "the mode")
	eq(activeTab(b), "projects", "the view the block opens on")
	eq(w.blockDefs.loops.title(b.state), "Roundhouse · 2/5 busy · 2 need you", "the title: a2's approval and a3's blocked run")
	eq(keyed(b, "tabs", "nav"), nil, "no tabs strip: Projects and Needs you are the rail's Overview and Needs you")
	local rail = {}
	for _, i in railItems(b) do
		table.insert(rail, `{i.label}={i.value}`)
	end
	same(rail, { "Overview=nil", "Needs you=2", "alpha=2", "beta=", "delta=", "gamma=" }, "the rail's entries and what needs you in each")
	eq(fake.find(b.view().main, "list", "places").p.selected, "main.frame.rail.places.overview", "the Overview is the entry shown")
	has(headText(b), "4 projects · 2 loops running", "the head row's meta")
	same(keyed(b, "stats", "stats").p.items, {
		{ label = "Busy", value = "2/5", sub = "2 loops running" },
		{ label = "Needs you", value = "2", sub = "1 alert · 1 blocked run", tone = "pending" },
		{ label = "Main", value = "1 failing", sub = "alpha · repair fix1", tone = "error" },
		{ label = "Spent today", value = "$2.25+", sub = "2 sessions · 1 cost unknown" },
	}, "the stats strip")
	eq(keyed(b, "card", "detail"), nil, "no card while no row is selected")
	yes(keyed(b, "col", "projects"), "the list alone takes the view")
	eq(keyed(b, "split", "projects"), nil, "no split with nothing selected")
	lacks(b.text("main"), "No project selected", "no empty inspector")
end)

-- The status bar's segs, in tree order, as "key=text|tone|side|priority".
local function segs(b: any): { string }
	local out = {}
	for _, s in fake.find(b.view().dock, "status", "bar").c do
		table.insert(out, `{s.p.key}={s.p.text}|{s.p.tone or ""}|{s.p.side or ""}|{s.p.priority}`)
	end
	return out
end

case("the dock is a status bar: loops and busy/slots, the needs-you count, main failing with its project, spent today and the updated time; ? holds the key hints and ranks above every seg, spend next; the needs-you count opens Needs you; a project's page shows the same bar", function(w)
	local b = scene(w, OVERVIEW, "overview")
	local want = {
		"loops=2 loops running · 2/5 busy|||2",
		"needs=2 need you|warning||3",
		"failing=main failing: alpha|error||4",
		"spent=$2.25+ today||right|5",
		"updated=partial · gamma, delta not fully read|warning|right|1",
		"keys=?||right|9",
	}
	same(segs(b), want, "the bar")
	eq(fake.find(b.view().dock, "seg", "needs").p.actions.click, "needs", "the needs-you count is clickable")
	eq(fake.find(b.view().dock, "seg", "spent").p.title, "2 sessions · 1 cost unknown", "spend's tooltip: what it covers")
	-- no key hints drawn in the bar itself: they are the ? seg's hovercard, for the selection
	eq(#fake.find(b.view().dock, "status", "bar").c, #want, "nothing but segs in the bar")
	has(bar(b), "↑↓ select", "the keys with nothing selected")
	-- the needs-you count opens the Needs you page
	b.event({ ev = "action", id = "dock.bar.needs", act = "needs" })
	eq(b.state.view, "needs", "Needs you shows")
	eq(fake.find(b.view().main, "list", "places").p.selected, "main.frame.rail.places.needs", "the rail's Needs you is the entry shown")
	-- a project's page: the same bar
	openProject(b, "/r/alpha")
	eq(b.state.scope, "/r/alpha", "alpha's page")
	same(segs(b), want, "the bar on a project's page")
end)

case("the Overview has a card per project: its status chip, summary (main, queue, check), needs-you and state badges, the slower check in warning; its slots, main and budget are the summary's hovercard, Pause and Stop its menu's, and a project that can't be read shows its errors, each path as the project's own", function(w)
	local b = scene(w, OVERVIEW, "overview")
	eq(keyed(b, "tabs", "nav"), nil, "no tabs strip")
	eq(#nodesOf(b, "table"), 0, "no table")
	local function card(name: string): any
		return keyed(b, "card", "project /r/" .. name)
	end
	local function summaryRow(name: string): any
		return fake.find(card(name), "row", "summary")
	end
	-- the summary's texts, each "label value"
	local function summary(name: string): { string }
		local out = {}
		for _, t in summaryRow(name).c do
			if t.k == "text" then
				table.insert(out, cellText(t.p.spans, " "))
			end
		end
		return out
	end
	local function badges(name: string): { string }
		local out = {}
		for _, bd in fake.allWithIds(card(name), "x", "badge", {}) do
			table.insert(out, `{bd.node.p.key}={bd.node.p.text}`)
		end
		return out
	end
	same({ summary("alpha"), summary("beta"), summary("gamma") }, {
		{ "main failing", "queue 3", "check 6m00s" }, -- alpha's sessions and needs you: a2's approval, a3's blocked run
		{ "main ok", "queue 0", "check 2m00s" },
		{ "main not verified" },
	}, "the summaries")
	same({ card("alpha").p.status, card("beta").p.status, card("delta").p.status, card("gamma").p.status }, { "running", "running", "error", nil }, "the status chips")
	same({ card("alpha").p.tone, card("beta").p.tone }, { "error", nil }, "alpha's card is toned error while its main fails")
	same({ badges("alpha"), badges("beta"), badges("delta"), badges("gamma") }, {
		{ "needs=2 need you" },
		{},
		{},
		{ "state=not set up (partial)" },
	}, "the needs-you and state badges: delta's chip says error, so it has no state badge")
	local check = nil
	for _, t in summaryRow("alpha").c do
		if t.k == "text" and cellText(t.p.spans, " ") == "check 6m00s" then
			check = t.p.spans[2]
		end
	end
	eq(check and check.s, "warning", "alpha's slower check is in warning")
	for _, name in { "alpha", "beta", "delta", "gamma" } do
		eq(cellText(card(name).p.head), name, "the card's head")
		eq(cellText(card(name).p.meta), "/r/" .. name, "the card's meta: the project's own path")
		if name == "alpha" then
			has(fake.text(card(name)), "Parse the config", "alpha's running session is an agent row in its card")
		else
			lacks(fake.text(card(name)), "Parse the config", "no session in a card that runs none")
		end
	end
	-- gamma's and delta's cards: errors with the message first, Node's code and syscall gone, each path one mono muted span
	local gamma = fake.text(card("gamma"))
	has(gamma, "Unreadable state:", "gamma's card")
	has(gamma, ".git/roundhouse/runs/torn.json", "gamma's card names the file relative to the project")
	local delta = fake.text(card("delta"))
	has(delta, "not a directory", "delta's card")
	has(delta, ".git/roundhouse/runs", "delta's card names the folder relative to the project")
	for _, x in { "ENOTDIR", "scandir", "/r/delta/.git" } do
		lacks(delta, x, "delta's card")
	end
	local path = nil
	for _, line in b.state.data.sections[3].errors do
		for _, s in line do
			if type(s) == "table" and s.t == ".git/roundhouse/runs" then
				path = s
			end
		end
	end
	eq(path and path.s, "mono muted", "the path's style")
	-- alpha's card: its slots, main and run budget in the summary's hovercard; Pause and Stop in its menu
	local facts = string.gsub(fake.text(summaryRow("alpha").p.hovercard), "%s+", " ")
	for _, t in { "2/3 busy", "main failing · repair fix1", "Infra failures", "Done this run", "6m00s median of 20 runs, 45s wait", "slower than the 20 before (4m00s)" } do
		has(facts, t, "alpha's facts")
	end
	has(facts, "Run budget $0.00 completed, unknown (1 cost unknown) active", "alpha's run budget: unknown running costs, never $0")
	lacks(facts, "limit configured", "no run limit configured")
	local menu = fake.text(fake.find(card("alpha"), "menu", "loop-menu /r/alpha"))
	for _, t in { "Pause", "Stop" } do
		has(menu, t, "alpha's card menu")
	end
end)

case("Needs you across all projects lists a2's alert and a3's blocked run, then delta and gamma as unknown, never all clear; an item that can't be acted on is disabled with its reason as its tooltip", function(w)
	local b = scene(w, OVERVIEW, "overview")
	showView(b, "needs")
	local s = b.text("main")
	for _, t in { "warn", "a2", "wants approval for a tool in its tab", "lock", "a3", "slash-circle", "gamma", "delta" } do
		has(s, t, "Needs you")
	end
	eq(keyed(b, "card", "detail"), nil, "no card while nothing is selected")
	-- one list, grouped by project in the Projects table's order (delta before gamma), each item naming its project
	local list = keyed(b, "list", "list")
	local items = {}
	for _, it in list.c do
		table.insert(items, `{it.p.key} {it.p.disabled and "disabled" or ""}`)
		if it.p.disabled then
			eq(it.p.title, "Nothing here can be answered until its next read succeeds.", `{it.p.key}'s tooltip: what its detail doesn't say`)
		end
	end
	same(items, { "run r2 ", "run r3 ", "unknown /r/delta disabled", "unknown /r/gamma disabled" }, "the items")
	b.key("down")
	eq(b.state.sel, "run r2", "↓ selects the first")
	b.key("down")
	b.key("down")
	eq(b.state.sel, "run r3", "↓ steps over the disabled items")
end)

-- ---- alpha's Project mode: Sessions

case("alpha's Project mode lists its sessions as cards, the ones that need you first, an idle slot as a muted placeholder saying why and a held-back issue in no row of its own; beta's two free slots are two rows", function(w)
	local b = scene(w, OVERVIEW, "overview")
	openProject(b, "/r/alpha")
	eq(b.state.scope, "/r/alpha", "the mode")
	-- the head: name, the state's badge, then its path; no breadcrumb, no back button
	local head = keyed(b, "row", "head")
	same({ keyed(b, "text", "name").p.spans[1].t, keyed(b, "badge", "state").p.text, keyed(b, "text", "sub").p.spans[1].t }, { "alpha", "running", "/r/alpha" }, "the head's name, state and path")
	yes(fake.find(head, "row", "actions"), "the project's buttons")
	has(headText(b), "alpha", "the head names the project")
	has(headText(b), "/r/alpha", "the head names its path")
	eq(activeTab(b), "sessions", "the view Project mode opens on")
	same(tabs(b), { "Sessions 3", "Needs you 2", "Issues 0", "Board 0", "Feed 0" }, "alpha's tabs")
	local labels = {}
	for _, i in keyed(b, "stats", "stats").p.items do
		table.insert(labels, i.label)
	end
	same(labels, { "Slots", "Main", "Check" }, "the project's own stats strip, no run budget without a limit")
	eq(#nodesOf(b, "table"), 0, "no table: the sessions are agent rows")
	eq(#pageNodes(b, "rule"), 1, "no project rule: only Recent's head")
	local rows = agentsOf(b)
	local seen = {}
	for _, r in rows do
		local badges = {}
		for _, x in r.p.badges or {} do
			table.insert(badges, x.text)
		end
		table.insert(seen, { r.p.name, r.p.task, r.p.status, table.concat(badges, "/"), r.p.line or ("tool " .. r.p.tool.name) })
	end
	same(seen, {
		{ "a2", "Check the parser", "pending", "evaluator/wants approval", "wants approval for a tool in its tab" },
		{ "a1", "Parse the config", "running", "generator", "Working…" }, -- plain running: the glyph says it, no badge; no tool running
		{ "idle", "Waiting for a ready issue", "idle", "", "" },
		{ "a3", "Old claim", "failed", "generator/blocked", "claim intent left by a crashed loop" },
	}, "the sessions' rows: needs you first, then running, the idle slot, the blocked run; each with its second line")
	-- every row, idle and blocked too, is a card: the head line's parts in order (glyph, id, role, state, title, then the
	-- meta: model, tools, cost, age), none held in place when it has nothing to show, and the second line kept
	local ORDER = { glyph = 1, id = 2, role = 3, state = 4, task = 5, model = 6, tools = 7, cost = 8, age = 9 }
	for _, r in rows do
		local last = 0
		for _, name in r.cols do
			yes(ORDER[name] ~= nil and ORDER[name] > last, `{r.id}'s head line: {name} is a part, in order`)
			last = ORDER[name] or last
		end
		same({ r.cols[1], r.cols[2] }, { "glyph", "id" }, r.id .. "'s head line starts with its glyph and id")
		yes(table.find(r.cols, "task") ~= nil, r.id .. "'s title")
		eq(r.cols2[1], "text", r.id .. "'s second line starts at the card's own edge")
	end
	same(rows[2].cols, { "glyph", "id", "role", "task", "cost", "age" }, "a1's head: no state badge while it just works, no model or tool count it hasn't got, its meta at the end")
	same(rows[3].cols, { "glyph", "id", "task" }, "the free slot has nothing but its glyph, id and title: no blank cells")
	same(rows[3].cols2, { "text" }, "its second line is kept, empty")
	-- the held-back issue: no row of its own and no word in a slot's row; one muted line under the slots names it
	has(fake.text(keyed(b, "text", "held")), "1 held back: a4 waits for a1 (both touch the parser)", "the held line")
	same({ rows[1].id, rows[2].id, rows[4].id }, { "run r2", "run r1", "run r3" }, "a row's key is its id")
	-- a session row is clickable (select, open its tab, a right-click menu); an idle slot is a placeholder with its reason as the tooltip
	same({ rows[1].p.actions.click, rows[1].p.actions.dblclick, rows[1].p.actions.menu[1].id }, { "row=run r2", "open-row=run r2", "rowmenu=open-issue run r2" }, "a session row's actions")
	eq(rows[1].p.role, "roundhouse.row", "an unselected row")
	eq(rows[3].p.actions, nil, "the idle row takes no click")
	eq(rows[3].p.title, "A free slot: the loop starts a session here when it can.", "the idle row's tooltip")
	eq(rows[1].p.title, nil, "a session row is no placeholder")
	for _, r in rows do
		yes(r.p.name ~= "a4", "the held issue has no row")
	end
	lacks(b.text("main"), "Unreadable state:", "only the active view is drawn: no project card or errors")
	eq(keyed(b, "overlay", "sheet"), nil, "no sheet until a row is selected")
	eq(keyed(b, "split", "sessions"), nil, "no split with nothing selected")
	-- clicking a row selects it: it draws as picked and its sheet opens at the right, no card under the list
	b.event({ ev = "action", act = "row", value = "run r2" })
	eq(agentsOf(b)[1].p.role, "roundhouse.picked", "the selected row")
	eq(keyed(b, "overlay", "sheet").p.side, "right", "the session's sheet docks right")
	eq(keyed(b, "split", "sessions"), nil, "no card stacks under the list")
	-- beta's: its two free slots, one row saying why; none of alpha's rows
	openProject(b, "/r/beta") -- Project mode of another project, from this one
	rows = agentsOf(b)
	eq(#rows, 2, "beta's rows: one per free slot")
	same({ rows[1].p.name, rows[1].p.task, rows[1].p.title, rows[1].p.actions }, { "idle", "nothing is ready", "A free slot: the loop starts a session here when it can.", nil }, "beta's first idle row")
	same({ rows[2].p.name, rows[2].p.task, rows[2].p.title, rows[2].p.actions, rows[2].id }, { "idle", "nothing is ready", "A free slot: the loop starts a session here when it can.", nil, "idle /r/beta 2" }, "beta's second idle row, the same")
	eq(keyed(b, "text", "held"), nil, "nothing held back: no held line")
	lacks(b.text("main"), "Parse the config", "none of alpha's rows")
	same(tabs(b), { "Sessions 0", "Needs you 0", "Issues 0", "Board 0", "Feed 0" }, "beta's tabs")
end)

for _, f in { { "overview idle held", "Waiting for a ready issue" }, { "overview idle paused", "paused" } } do
	case(`every free slot of a loop reads the same ({f[1]}); the holds are one muted line under the slots naming each, never a count in a slot`, function(w)
		local b = scene(w, OVERVIEW, f[1])
		openProject(b, "/r/alpha")
		local idle = {}
		for _, r in agentsOf(b) do
			if r.p.name == "idle" then
				table.insert(idle, { r.p.task, r.p.line, r.p.title, r.p.status, r.p.actions })
			end
		end
		eq(#idle, 3, "a row per free slot")
		for i, r in idle do
			same(r, { f[2], "", "A free slot: the loop starts a session here when it can.", "idle", nil }, `free slot {i}`)
		end
		has(fake.text(keyed(b, "text", "held")), "2 held back: a4 waits for a1 (both touch the parser); a5 waits for a2 (linked in kata)", "the held line")
		lacks(fake.text(keyed(b, "col", "agents")), "held back", "no slot row says held back")
	end)
end

-- ---- Carly, and switching views

case("Carly gets the context line and the loops export from the same state: loops running, who needs you, each loop's busy slots and what needs you in it", function(w)
	scene(w, OVERVIEW, "overview")
	w.load("window") -- the window half reads kv `tower`, which the host's answer wrote
	w.flush()
	eq(w.carlyContext(w.cx), "2 loops running; 1 needs you: alpha a2", "Carly's context line")
	local out = {}
	for _, l in w.exports.loops.fn(w.cx, {}) do
		local needs = {}
		for _, x in l.needsYou do
			table.insert(needs, x.kind .. " " .. x.issue .. " " .. x.why)
		end
		table.insert(out, l.project .. " " .. l.state .. " " .. l.busy .. "/" .. tostring(l.slots) .. " [" .. table.concat(needs, ", ") .. "]")
	end
	eq(table.concat(out, "; "), "alpha running 2/3 [session a2 wants approval]; beta running 0/2 []; delta error 0/nil []; gamma not set up 0/nil []", "the loops export")
end)

case("Tab, ⇧Tab, [ and ] switch views, each drawing only its own: the Overview's two, then alpha's five, wrapping at the ends", function(w)
	local b = scene(w, OVERVIEW, "overview")
	b.event({ ev = "select", item = "project /r/alpha" }) -- its card shows 2/3 busy
	has(b.text("main"), "2/3 busy", "the Projects view")
	b.key("tab")
	eq(activeTab(b), "needs", "Tab to Needs you")
	lacks(b.text("main"), "2/3 busy", "Needs you draws no project card")
	b.key("tab", nil, { shift = true })
	eq(activeTab(b), "projects", "⇧Tab back to Projects")
	has(b.text("main"), "2/3 busy", "Projects again")
	b.key("bracketright", "]")
	eq(activeTab(b), "needs", "] to Needs you")
	b.key("bracketleft", "[")
	eq(activeTab(b), "projects", "[ to Projects")
	openProject(b, "/r/alpha")
	b.key("tab")
	eq(activeTab(b), "needs", "Tab to alpha's Needs you")
	has(b.text("main"), "wants approval for a tool in its tab", "alpha's Needs you")
	lacks(b.text("main"), "Parse the config", "alpha's Needs you draws no session table")
	b.key("tab", nil, { shift = true })
	eq(activeTab(b), "sessions", "⇧Tab back to Sessions")
	has(b.text("main"), "Parse the config", "alpha's Sessions")
	b.key("bracketleft", "[")
	eq(activeTab(b), "feed", "[ wraps to Feed")
	has(b.text("main"), "No loop events yet", "the empty Feed")
	b.key("bracketleft", "[")
	eq(activeTab(b), "board", "[ to Board")
	has(b.text("main"), "Triage", "the Board's columns")
	b.key("bracketleft", "[")
	eq(activeTab(b), "issues", "[ to Issues")
	has(b.text("main"), "No open issues", "the empty Issues")
	b.key("bracketright", "]")
	eq(activeTab(b), "board", "] to Board")
	b.key("bracketright", "]")
	eq(activeTab(b), "feed", "] to Feed")
	b.key("tab")
	eq(activeTab(b), "sessions", "Tab wraps to Sessions")
end)

-- ---- following changes: every answer the watcher prints is drawn at once, in the block already open

case("the open block follows each answer at once: a session starting and ending, main passing, a loop stopping and starting, a loop draining; the broken projects keep their errors meanwhile", function(w)
	local b, watcher = scene(w, OVERVIEW, "overview")
	b.event({ ev = "select", item = "project /r/alpha" })
	local function row(name: string): any
		return cardFacts(b, name)
	end
	local function draws(fixture: string)
		local before = b.renders
		w.say(watcher, fx(fixture))
		yes(b.renders > before, "the answer redraws the block")
	end
	same({ row("beta").sessions, row("beta").idle }, { 0, 2 }, "beta's sessions and idle slots")
	draws("overview beta session")
	same({ row("beta").sessions, row("beta").idle }, { 1, 1 }, "beta's new session takes one of its two slots")
	draws("overview")
	same({ row("beta").sessions, row("beta").idle }, { 0, 2 }, "beta's session gone, its slot free again")
	local flat = function(): string
		return string.gsub(b.text("main"), "%s+", " ")
	end
	has(flat(), "main failing · repair fix1", "alpha's main failing")
	draws("overview main ok")
	lacks(flat(), "main failing", "alpha's main passes")
	has(flat(), "main ✓ ok", "alpha's main ok")
	eq(row("alpha").main, "ok", "alpha's main text")
	draws("overview beta stopped")
	eq(row("beta").state, nil, "beta's loop stopped: no chip and no badge says so, its Start does")
	eq(row("beta").queue, nil, "its card has no queue while it isn't running")
	draws("overview main ok")
	eq(row("beta").state, "running", "beta's loop is back")
	eq(row("beta").queue, "0", "its queue is back")
	draws("overview draining")
	eq(row("alpha").state, "draining", "alpha drains")
	-- the broken repos kept their errors while the others updated
	has(fake.text(keyed(b, "card", "project /r/gamma")), ".git/roundhouse/runs/torn.json", "gamma's card")
	has(fake.text(keyed(b, "card", "project /r/delta")), "not a directory", "delta's card")
end)

-- ---- a blocked run's steps, the rows ↑/↓ step through, a long title, activity, the reported state

local function spansOf(v: any, out: { any }?): { any }
	local o = out or {}
	if type(v) == "table" then
		if type(v.t) == "string" then
			table.insert(o, v)
		end
		for _, x in v do
			spansOf(x, o)
		end
	end
	return o
end

case("selecting the blocked run shows, in its sheet, its reason and the steps to clear it numbered, each command in code style, then its facts and its issue's budget", function(w)
	local b = scene(w, OVERVIEW, "overview draining")
	openProject(b, "/r/alpha")
	b.event({ ev = "select", item = "run r3" })
	-- the sheet docks at the right in the layer; no card stacks under the list
	eq(keyed(b, "split", "sessions"), nil, "no stacked card")
	local card = keyed(b, "overlay", "sheet")
	eq(card.p.side, "right", "the sheet docks right")
	local text = fake.text(card)
	has(text, "a3", "the card's head names the issue")
	local lines = string.split(text, "\n")
	local function at(t: string, from: number?): number
		for i = from or 1, #lines do
			if string.find(lines[i], t, 1, true) then
				return i
			end
		end
		return -1
	end
	local reason = at("blocked: claim intent left by a crashed loop")
	local lead = at("Nothing is released or deleted for you.")
	yes(reason > 0 and lead > reason, "its reason, then the lead")
	local last = lead
	for _, n in { "1.", "2.", "3.", "4.", "5." } do
		local i = at(n, last + 1)
		yes(i > last, `step {n} follows the one before`)
		last = i
	end
	local code = {}
	for _, s in spansOf(card) do
		if s.s == "code" then
			table.insert(code, s.t)
		end
	end
	for _, c in { "roundhouse --stop --now", "ps", "kata show a3", "kata meta set a3 work.status <status> --if-value building", "kata --as generator unassign a3 --expect-owner generator", "rm '/r/alpha/.git/roundhouse/runs/r3.json'" } do
		yes(table.find(code, c), `{c} is drawn in code style`)
	end
	-- the sheet's facts (its issue's budget among them, no limit row: none is configured) and its Evidence button
	for _, t in { "blocked", "alpha · generator", "Started", "Cost", "Worktree", "unknown", "Issue spend", "$0.00 completed, unknown (1 cost unknown) active", "Evidence" } do
		has(text, t, "the sheet's facts")
	end
	lacks(text, "Issue limit", "no issue limit configured")
	lacks(text, "limit configured", "no limit configured")
	same(buttonLabels(b), { "Stop", "", "Evidence", "Stop session", "Show tab" }, "the head's (Stop) and the sheet's buttons (a draining loop has no Pause), the sheet's close first")
	same({ keyed(b, "button", "stop-session").p.disabled, keyed(b, "button", "reveal").p.disabled }, { "Its tab isn't open", "Its tab isn't open" }, "a blocked run has no tab to stop or show")
end)

case("↑ and ↓ step over the sessions and past the idle placeholder, r3 → r1 → r2 and back down to r3, no further; a placeholder is no row to select", function(w)
	local b = scene(w, OVERVIEW, "overview draining")
	openProject(b, "/r/alpha")
	b.event({ ev = "action", act = "row", value = "run r3" })
	local titles = {}
	for _, r in agentsOf(b) do
		titles[r.id] = r.p.task
	end
	local moves = {}
	for _, k in { "up", "up", "down", "down", "down" } do
		b.key(k)
		table.insert(moves, titles[b.state.sel])
	end
	same(moves, { "Parse the config", "Check the parser", "Parse the config", "Old claim", "Old claim" }, "the selection after each key")
	local placeholder = nil
	for _, r in agentsOf(b) do
		if r.p.actions == nil then
			placeholder = r.id
		end
	end
	yes(placeholder, "the idle row is a placeholder")
	eq(b.state.data.ids[placeholder], nil, "a placeholder is no row the block can select")
	yes(not table.find(b.state.data.select.pages["/r/alpha"].sessions[1], placeholder), "↑/↓ pass over it")
	-- a click on a placeholder's row selects nothing: it has no action to send, and a stray event is dropped
	b.event({ ev = "action", act = "row", value = placeholder })
	yes(b.state.sel ~= placeholder, "a placeholder isn't selected")
end)

case("a long title stays whole in its card; Projects says gamma and delta are not fully read", function(w)
	local long = "Make the parser accept every config file the old loader took, including the ones with comments after values and tabs before keys"
	local b, watcher = scene(w, OVERVIEW, "overview long")
	openProject(b, "/r/alpha")
	local found = nil
	for _, r in agentsOf(b) do
		if r.p.name == "a9" then
			found = r.p.task
		end
	end
	eq(found, long, "the row's task is the whole title")
	-- a feed event naming a1 is no longer drawn as its activity (only towerView's cells hold it): the row shows its tool
	w.say(watcher, fx("overview feed"))
	lacks(b.text("main"), "a1: handoff written", "a feed event is no activity on an agent row")
	for _, r in agentsOf(b) do
		if r.p.name == "a1" then
			same({ r.p.tool, r.p.line }, { nil, "Working…" }, "no tool before the session reports one: its second line says it works")
		end
	end
	b.event({ ev = "action", act = "back" })
	has(headText(b), "not fully read", "the head: gamma and delta are unavailable, not a fresh block")
end)

case("a session's own reported state is drawn on its row: the tool it runs now, its cost and its age", function(w)
	local b, watcher = scene(w, OVERVIEW, "overview feed")
	openProject(b, "/r/alpha")
	w.say(watcher, fx("overview reported"))
	local a1 = nil
	for _, r in agentsOf(b) do
		if r.p.name == "a1" then
			a1 = r.p
		end
	end
	same({ a1.tool.name, a1.tool.intent, a1.tool.age, a1.line, a1.status, a1.stats.age, a1.stats.cost }, { "bash", "bun test", 4 * 60_000, nil, "running", 12 * 60_000, 2.25 }, "a1's tool on its second line with its own timer, its state, age and cost")
	lacks(b.text("main"), "a1: handoff written", "the feed event never drew")
end)

case("a failed status read keeps alpha's last rows, stale, with the error; the next read that succeeds clears it; a running loop's card carries its run budget, unknown running costs never $0", function(w)
	local b, watcher = scene(w, OVERVIEW, "overview reported")
	openProject(b, "/r/alpha")
	lacks(b.text("main"), "(stale)", "a fresh read")
	w.say(watcher, fx("overview stale"))
	for _, r in agentsOf(b) do
		if r.p.name == "a1" then
			eq(r.p.status, "parked", "alpha's session rows, stale")
		end
	end
	has(b.text("main"), "Parse the config", "its last rows stay")
	b.event({ ev = "action", act = "back" })
	local head = headText(b)
	yes(string.match(head, "stale · alpha updated %d+s ago") ~= nil, "the stale head: " .. head)
	local card = string.gsub(b.text("main"), "%s+", " ")
	has(card, "not a directory", "alpha's card keeps the error")
	b.event({ ev = "select", item = "project /r/alpha" })
	has(b.text("main"), "not a directory", "its card keeps the error")
	eq(cardFacts(b, "alpha").state, "draining (stale)", "its card keeps its last state, stale")
	w.say(watcher, fx("overview reported"))
	lacks(headText(b), "stale · alpha", "alpha fresh again")
	lacks(fake.text(keyed(b, "card", "project /r/alpha")), "not a directory", "its card's error cleared")
	eq(cardFacts(b, "alpha").state, "draining", "its card fresh again")
	local fresh = string.gsub(b.text("main"), "%s+", " ")
	yes(string.match(fresh, "Run budget %$0%.00 completed, .*unknown.* active") ~= nil, "alpha's run budget")
	lacks(fresh, "run limit", "no run limit configured")
	lacks(fresh, "limit configured", "no limit configured")
	openProject(b, "/r/alpha")
	lacks(b.text("main"), "(stale)", "its rows fresh")
end)

-- ---- Feed

-- The Feed's timeline lines in the order they draw (each day's `trace` under its rule).
local function feedLines(b: any): { any }
	local out = {}
	for _, t in nodesOf(b, "trace") do
		for _, l in t.p.lines do
			table.insert(out, l)
		end
	end
	return out
end

-- The labels of the Feed's day rules, in order (keyed "day <label>").
local function dayRules(b: any): { string }
	local out = {}
	for _, r in nodesOf(b, "rule") do
		if type(r.p.key) == "string" and string.sub(r.p.key, 1, 4) == "day " then
			table.insert(out, string.sub(r.p.key, 5))
		end
	end
	return out
end

case("Feed (Project mode) draws each project's own entries newest first as a timeline under its day's rule: an icon, tone and status per kind, the issue, the time muted; the Overview has no feed", function(w)
	local b = scene(w, OVERVIEW, "overview feed")
	local function feed(name: string): { any }
		openProject(b, "/r/" .. name)
		showView(b, "feed")
		return feedLines(b)
	end
	local alpha = feed("alpha")
	same({ alpha[1].target, alpha[2].target }, { "a0 reached main", "a1: handoff written" }, "alpha's entries, newest first, the loop's clock cut")
	lacks(b.text("main"), "beta's feed entry", "alpha's feed holds none of beta's")
	same(dayRules(b), { b.state.data.feed.rows["/r/alpha"][1].day }, "one day's rule over both, naming it")
	eq(#nodesOf(b, "trace"), 1, "one day's timeline")
	same({ alpha[1].icon, alpha[1].status, alpha[2].icon, alpha[2].status }, { "check", "done", "info", "done" }, "alpha's kinds: ok and info")
	for _, l in alpha do
		eq(l.title[1].s, "muted", "the time is muted")
	end
	same(alpha[2].title[2], { t = "  a1", s = "code" }, "the issue after the time")
	eq(keyed(b, "chart", "heat"), nil, "no charts without a landed read")
	local beta = feed("beta")
	same({ beta[1].icon, beta[1].title[2], beta[1].status }, { "warn", { t = "  Warning", s = "warning" }, "done" }, "a warning in its tone")
	same({ beta[2].icon, beta[2].title[2], beta[2].status }, { "warn", { t = "  Error", s = "error" }, "error" }, "an error in its tone, its line an error")
	lacks(b.text("main"), "a1: handoff written", "beta's feed holds none of alpha's")
	-- the Overview: no tabs at all, no Feed or Hide feed button
	b.event({ ev = "action", act = "back" })
	eq(keyed(b, "tabs", "nav"), nil, "the Overview has no tabs strip")
	for _, label in { "Feed", "Hide feed" } do
		yes(not table.find(buttonLabels(b), label), `no {label} button`)
	end
end)

-- ---- zeta: a running session's card, its tab, evidence and issue; the finished sessions of Recent

-- Every string a node draws (kv labels, spans, cells), trimmed, one per entry.
local function strings(n: any): { string }
	local out = {}
	for _, l in string.split(fake.text(n), "\n") do
		if trim(l) ~= "" then
			table.insert(out, trim(l))
		end
	end
	return out
end

local ZETA = FIXTURES["main-a zeta dir"] -- under the fixtures' private HOME, so the block shows its paths with ~
local LOOP_KEYS = "p pause / resume s stop ⇥ views Esc rail"

-- What the block asked its host to open (cx:open), in order.
local function opened(w: any): { string }
	local out = {}
	for _, e in w.events do
		if e.open then
			table.insert(out, e.open)
		end
	end
	return out
end

-- kata's `ui` runs answered with status 0 and the issue's URL, as `kata ui <id> --json` prints it.
local function kataOpens(w: any)
	w.respond(function(call)
		return if table.find(call.argv, "ui") then { status = 0, stdout = `\{"kata_api_version":1,"url":"http://127.0.0.1:1/kata?issue={call.argv[6]}"}` } else nil
	end)
end

local function zeta(w: any, first: string?): (any, any)
	w.paths["/usr/bin"], w.paths["/bin"] = {}, {} -- the folders the host builds its PATH from (it reads them once, as it loads)
	local b, watcher = scene(w, { ZETA }, first or "zeta")
	openProject(b, ZETA)
	return b, watcher
end

-- The selected row's details: a session's sheet, else a Needs you row's card.
local function card(b: any): any
	return keyed(b, "overlay", "sheet") or keyed(b, "card", "detail")
end

case("selecting the running session opens its sheet at the right: its facts under HOME with ~, its lifecycle, its history, its footer (Evidence, Stop session, Show tab), the row's model and the keys that act on it", function(w)
	local b = zeta(w)
	local rows = agentsOf(b)
	eq(#rows, 1, "zeta's rows")
	eq(rows[1].p.model, "claude-sonnet-5-5:low", "the row's model")
	lacks(b.text("main"), "· light", "the routing tier stays out of the row")
	-- the bar: only the keys that act on the selection; zeta's loop runs, so its keys show
	eq(bar(b), "↑↓ select " .. LOOP_KEYS, "the keys with nothing selected")
	b.event({ ev = "action", act = "row", value = "run z1" })
	eq(agentsOf(b)[1].p.role, "roundhouse.picked", "the row is picked")
	eq(keyed(b, "split", "sessions"), nil, "no card stacks under the list")
	same({ card(b).p.side, card(b).p.modal }, { "right", nil }, "the sheet docks right and leaves the list usable")
	same(card(b).p.head, { { t = "Session  ", s = "muted" }, { t = "z1", s = "code" } }, "the sheet's head: Session and the id")
	local texts = strings(card(b))
	for _, t in { "z1", "Zeta at work", "running", "Started", "12m ago", "Cost", "unknown", "Worktree", "Issue spend", "Lifecycle", "Handoff", "Attempts", "Total", "Acceptance", "Criteria", "Evidence links", "Links" } do
		yes(table.find(texts, t), `the sheet says {t}`)
	end
	-- its lifecycle: claimed, then the generator at work, the rest still to come
	local life = fake.find(card(b), "checklist", "lifecycle")
	local steps = {}
	for _, it in life.p.phases[1].items do
		table.insert(steps, `{it.text}: {it.status}`)
	end
	same(steps, { "Claimed from kata: done", "Generator: implement and hand off: active", "Precheck (roundhouse verify --pre): pending", "Evaluator: review and merge: pending", "On main: pending" }, "the lifecycle checklist")
	eq(fake.find(card(b), "trace", "steps"), nil, "no steps without a readable transcript")
	-- its close button at the head's end, its actions in the footer
	same({ card(b).p["end"], card(b).p.foot }, { "layer.sheet.close", "layer.sheet.foot" }, "the head's end and the footer")
	local foot = fake.find(card(b), "row", "foot")
	local labels, variants = {}, {}
	for _, x in foot.c do
		table.insert(labels, x.p.text)
		table.insert(variants, x.p.variant)
	end
	same({ labels, variants }, { { "Evidence", "Stop session", "Show tab" }, { "quiet", "danger", "primary" } }, "the footer: Evidence, Stop session (danger), Show tab (primary)")
	-- a path span: under HOME, with ~; the real path never shows
	local path = nil
	for _, s in spansOf(card(b)) do
		if s.s == "path" then
			path = s.t
		end
	end
	eq(path, "~/zeta/.worktrees/z1", "the worktree")
	lacks(fake.text(card(b)), "/var/tmp", "no path under HOME shows whole")
	-- its issue's budget: an unreported running cost is unknown, never $0; no limit is configured, so none shows
	has(fake.text(card(b)), "$0.00 completed, unknown (1 cost unknown) active", "the issue's spend")
	lacks(fake.text(card(b)), "Issue limit", "no limit")
	-- its issue's history: no log yet, so its one attempt is the one running and the rest is unknown
	local attempts = nil
	walk(card(b), function(n)
		if n.k == "table" then
			attempts = n
		end
	end)
	local cols = {}
	for _, c in attempts.p.cols do
		table.insert(cols, c.head)
	end
	same(cols, { "#", "Role", "Started", "Ran", "Outcome", "Cost" }, "the Attempts table's columns")
	eq(#attempts.p.rows, 2, "the running attempt, then Total")
	-- the sheet draws no agent row of its own: the list beside it has the live one
	eq(fake.find(card(b), "agent", "agent"), nil, "no agent in the sheet")
end)

case("a session whose agent waits for input shows what it asked and an answer field in its sheet; the bar names the field's keys; once it works again both go", function(w)
	local b, watcher = zeta(w)
	b.event({ ev = "select", item = "run z1" })
	w.say(watcher, fx("zeta asking"))
	local c = card(b)
	has(fake.text(c), "Which colour should it be?", "what it asked")
	yes(fake.find(c, "editor", "answer"), "the answer field is in the sheet")
	eq(keyed(b, "split", "sessions"), nil, "not under the list")
	has(fake.text(c), "Show tab", "Show tab stays in the sheet")
	eq(bar(b), "⌘↵ reply Esc closes", "the field's keys")
	lacks(b.text("main"), "Esc closes", "the keys are the bar's, not the card's")
	w.say(watcher, fx("zeta working"))
	lacks(b.text("main"), "Which colour should it be?", "the question after it works again")
	eq(card(b).k, "overlay", "the sheet remains")
	eq(fake.find(card(b), "editor", "answer"), nil, "the field is gone")
end)

case("↵, Show tab and a double-click on a running session show its tab: the block opens roundhouse://focus/<pane>", function(w)
	local b = zeta(w)
	b.event({ ev = "select", item = "run z1" })
	b.key("enter")
	same(opened(w), { "roundhouse://focus/12" }, "↵")
	b.press("layer", "reveal")
	same(opened(w), { "roundhouse://focus/12", "roundhouse://focus/12" }, "Show tab")
	b.event({ ev = "activate", item = "run z1" })
	same(opened(w), { "roundhouse://focus/12", "roundhouse://focus/12", "roundhouse://focus/12" }, "a double-click")
	eq(#w.toasts, 0, "none of these toasted")
	-- a running session's keys
	eq(bar(b), "↵ Show tab i Open issue " .. LOOP_KEYS, "the bar for a running session: no e, it has no evidence folder")
end)

case("e on a session with no evidence folder says so, its folder with ~; Evidence does the same; i and Open issue run kata ui <id> --json in zeta's checkout with no-op browser openers, then open roundhouse://browse/<its URL>", function(w)
	kataOpens(w)
	local b = zeta(w)
	b.event({ ev = "select", item = "run z1" })
	b.key("e", "e")
	same(toastTexts(w), { "info: z1 has no evidence folder | ~/zeta/.worktrees/z1/.evidence/z1" }, "e's toast")
	b.press("layer", "evidence")
	eq(#w.toasts, 2, "Evidence's toast")
	eq(w.toasts[2].text, "z1 has no evidence folder", "Evidence says so too")
	eq(#opened(w), 0, "nothing was opened")
	b.key("i", "i")
	local runs = w.callsWith("ui")
	eq(#runs, 1, "kata ui runs once")
	same({ runs[1].argv[1], runs[1].argv[2] }, { "sh", "-c" }, "through sh")
	same({ table.unpack(runs[1].argv, 4) }, { "kata", "ui", "z1" }, "kata's command")
	has(runs[1].argv[3], 'PATH="$d:$PATH" "$0" "$@" --json', "run with --json and no-op browser openers first on its PATH")
	eq(runs[1].cwd, ZETA, "its directory: zeta's checkout")
	eq(runs[1].env.PATH, "/usr/bin:/bin", "its PATH: the host's")
	eq(runs[1].timeout, 30000, "its deadline")
	w.flush()
	same(opened(w), { "roundhouse://browse/http://127.0.0.1:1/kata?issue=z1" }, "the block opens kata's URL through the window")
	eq(#w.toasts, 2, "no toast once it opened")
end)

case("Open issue: a failed kata ui toasts why and opens nothing", function(w)
	local b = zeta(w)
	w.respond(function(call)
		return if table.find(call.argv, "ui") then { status = 4, stderr = "issue not found" } else nil
	end)
	b.event({ ev = "select", item = "run z1" })
	b.key("i", "i")
	w.flush()
	eq(#opened(w), 0, "nothing opened")
	same(toastTexts(w), { "error: Can't open z1 | issue not found" }, "the toast, with kata's error")
end)

case("Open issue runs kata by name, and finds it through the plugin's PATH: tern's folders first, then the daemon's", function(w)
	w.os = "linux"
	w.env.PATH = "/opt/tools/bin"
	w.paths["/home/u/.local/bin"], w.paths["/opt/tools/bin"] = {}, {}
	kataOpens(w)
	local b = scene(w, { ZETA }, "zeta")
	openProject(b, ZETA)
	b.event({ ev = "select", item = "run z1" })
	b.key("i", "i")
	local runs = w.callsWith("ui")
	eq(#runs, 1, "kata ui runs once")
	eq(runs[1].argv[4], "kata", "a bare name, left to the PATH")
	eq(runs[1].env.PATH, "/home/u/.local/bin:/opt/tools/bin", "the plugin's PATH, where kata lives")
end)

case("Sessions' Recent section lists the finished sessions newest first as agent rows with their model, outcome, run time and cost, with no sheet until a row is selected; selecting one shows its sheet, its issue's history, its worktree with ~ (removed once gone, not recorded for an old record); e opens its evidence folder, o does nothing, Open issue opens its issue", function(w)
	kataOpens(w)
	w.respond(function(call)
		return if call.argv[1] == "open" then { status = 0 } else nil
	end)
	local b, watcher = zeta(w)
	local rows = recentOf(b)
	same({ #rows, rows[1].p.name, rows[2].p.name, rows[3].p.name }, { 3, "z0", "z8", "z0" }, "the finished sessions, newest first")
	same({ rows[1].p.task, rows[1].p.model, rows[1].p.status, rows[1].p.stats }, { "Merged", "claude-opus-5-5:high", "done", { cost = 1.25, took = 4_200_000 } }, "z0's evaluator record: its model, its cost and the 70 minutes it ran")
	same({ rows[2].p.task, rows[2].p.model, rows[2].p.status }, { "Older", nil, "aborted" }, "z8's record: it predates models, so no model; sent back")
	lacks(b.text("main"), "· heavy", "the routing tier stays out")
	eq(card(b), nil, "no sheet until a row is selected")
	-- z0's card: its keys have no ↵
	b.event({ ev = "action", act = "row", value = "done f1" })
	eq(bar(b), "e Evidence i Open issue " .. LOOP_KEYS, "a Recent row's keys: no ↵")
	local text = fake.text(card(b))
	local spans = strings(card(b))
	for _, t in { "z0", "Merged", "Outcome", "closed", "Ended", "Criteria", "2/3", "Commit", "01234567", "$1.25" } do
		yes(table.find(spans, t), `the card says {t}`)
	end
	same(card(b).p.head, { { t = "Session  ", s = "muted" }, { t = "z0", s = "code" } }, "the sheet's head")
	-- z0's history: both attempts oldest first in a table, their total, its criteria, and the first attempt's handoff and evidence
	for _, t in { "Attempts", "generator", "evaluator", "to review", "$0.50", "Total", "$1.75", "Acceptance", "z0a", "z0b", "passed", "1 more", "Handoff", "ffffffff", "Claims", "z0a z0b", "Evidence links" } do
		yes(table.find(spans, t), `the history says {t}`)
	end
	yes(table.find(spans, ".evidence/z0/report.txt"), "the evidence link")
	local lines = string.split(text, "\n")
	local function at(t: string): number
		for i, l in lines do
			if trim(l) == t then
				return i
			end
		end
		return -1
	end
	yes(at("Attempts") > 0 and at("Attempts") < at("to review") and at("$0.50") < at("$1.75"), "the history's order: Attempts, then their rows")
	local attempts = nil
	walk(card(b), function(n)
		if n.k == "table" then
			attempts = n
		end
	end)
	eq(#attempts.p.rows, 3, "two attempts, then Total")
	-- its Worktree: the path it ran in (HOME as ~), marked removed once the directory is gone
	yes(table.find(spans, "~/worktrees/z0-run"), "the worktree under HOME")
	yes(not table.find(spans, "removed"), "the worktree exists")
	w.say(watcher, fx("zeta removed"))
	spans = strings(card(b))
	yes(table.find(spans, "~/worktrees/z0-run") and table.find(spans, "· removed"), "the worktree marked removed")
	-- a record logged before the loop logged worktrees says so, never unknown
	b.event({ ev = "action", act = "row", value = "done f0" })
	local older = strings(card(b))
	yes(table.find(older, "not recorded"), "z8's worktree is not recorded")
	b.event({ ev = "action", act = "row", value = "done f1" })
	-- o does nothing (Copy resume is gone), e opens z0's evidence folder, Open issue opens z0
	eq(b.key("o", "o"), false, "o is no key")
	eq(#w.toasts, 0, "o toasts nothing")
	b.key("e", "e")
	eq(#opened(w), 0, "no cx:open: Tern's open takes a file, not a folder")
	local shown = w.callsWith("open")
	eq(#shown, 1, "e runs the OS opener once")
	same(shown[1].argv, { "open", ZETA .. "/.worktrees/z0/.evidence/z0" }, "macOS's open, on z0's evidence folder")
	eq(shown[1].env.PATH, "/usr/bin:/bin", "its PATH: the host's")
	w.flush()
	eq(#w.toasts, 0, "no toast once it opened")
	b.key("i", "i")
	local runs = w.callsWith("ui")
	same({ #runs, runs[1].argv[6], runs[1].cwd }, { 1, "z0", ZETA }, "Open issue runs kata ui z0 in zeta's checkout")
	eq(runs[1].env.PATH, "/usr/bin:/bin", "kata ui's PATH: the host's")
	w.flush()
	same(opened(w), { "roundhouse://browse/http://127.0.0.1:1/kata?issue=z0" }, "it opens z0's URL")
end)

case("Evidence runs each OS's folder opener as an argv (Windows: explorer, whose exit 1 is no failure) and toasts when it fails", function(w)
	w.respond(function(call)
		return if call.argv[1] == "xdg-open" then { status = 3, stderr = "no handler" } elseif call.argv[1] == "explorer" then { status = 1 } else { status = 0 }
	end)
	local b = zeta(w)
	b.event({ ev = "action", act = "row", value = "done f1" })
	local folder = ZETA .. "/.worktrees/z0/.evidence/z0"
	for _, case in { { "macos", { "open", folder } }, { "windows", { "explorer", folder } }, { "linux", { "xdg-open", folder } } } do
		w.os = case[1]
		b.key("e", "e")
		same(w.calls[#w.calls].argv, case[2], case[1])
		w.flush()
	end
	eq(#w.toasts, 1, "only the failed opener toasted: xdg-open's, not explorer's exit 1")
	yes(string.find(w.toasts[1].text, "Can't open z0's evidence folder", 1, true), "its toast")
end)

case("Sessions draws the running rows, then a Recent head with its count, then a row per finished session: the outcome toned (landed success, sent back warning, crashed error), how long it ran, what it cost and how long ago it ended", function(w)
	local b = scene(w, { "/r/mix" }, "mix")
	openProject(b, "/r/mix")
	eq(#nodesOf(b, "table"), 0, "no table anywhere in Sessions")
	eq(keyed(b, "tabs", "nav").p.active, "sessions", "no Recent tab: Project mode opens on Sessions")
	same(tabs(b), { "Sessions 2", "Needs you 0", "Issues 0", "Board 0", "Feed 0" }, "the Sessions count is the running sessions'")
	local running = agentsOf(b)
	same({ #running, running[1].p.name, running[2].p.name }, { 2, "m1", "m2" }, "the running rows")
	same(strings(keyed(b, "rule", "recent-head")), { "rule", "Recent", "3" }, "the Recent head and its count")
	local text = b.text("main")
	yes(string.find(text, "Run m2", 1, true) < string.find(text, "Recent", 1, true) and string.find(text, "Recent", 1, true) < string.find(text, "Done d3", 1, true), "the running rows, then Recent, then the finished ones")
	local seen = {}
	for _, r in recentOf(b) do
		local badges = {}
		for _, x in r.p.badges do
			table.insert(badges, `{x.text}:{x.tone}`)
		end
		table.insert(seen, { r.p.name, r.p.task, r.p.status, table.concat(badges, " "), r.p.stats.took, r.p.stats.cost, r.p.line })
	end
	same(seen, {
		{ "d3", "Done d3", "failed", "generator:info failed:error", 600_000, 0.25, "ended 20m ago" },
		{ "d2", "Done d2", "aborted", "generator:info sent back:warning", 900_000, 0.5, "ended 45m ago" },
		{ "d1", "Done d1", "done", "evaluator:accent closed:success", 600_000, 1.5, "ended 1h30m ago" },
	}, "each finished row: its glyph, role, outcome badge toned; its run time and cost; when it ended on its second line")
	eq(recentOf(b)[1].p.actions.click, "row=done d3", "a recent row selects like a running one's")
	eq(recentOf(b)[1].p.role, "roundhouse.row", "drawn as a row")
	eq(keyed(b, "pager", "pager").p.total, 3, "the pager stays under the section")
end)

case("↓ from the last running row selects the first recent row and opens its session sheet, with Evidence in its footer; ↑ goes back to the running row", function(w)
	local b = scene(w, { "/r/mix" }, "mix")
	openProject(b, "/r/mix")
	b.event({ ev = "action", act = "row", value = "run m2" })
	eq(card(b).p.head[2].t, "m2", "the running row's sheet")
	b.key("down")
	eq(b.state.sel, "done d3", "the first recent row")
	eq(recentOf(b)[1].p.role, "roundhouse.picked", "it draws as picked")
	same(card(b).p.head, { { t = "Session  ", s = "muted" }, { t = "d3", s = "code" } }, "its session sheet opens")
	local labels = {}
	for _, x in fake.find(card(b), "row", "foot").c do
		table.insert(labels, x.p.text)
	end
	same(labels, { "Evidence", "Stop session", "Show tab" }, "Evidence is in its footer")
	b.key("up")
	eq(b.state.sel, "run m2", "↑ steps back through both sections as one list")
end)

case("with no finished session Recent says so under its head, and the running part's empty text is unchanged; no pager", function(w)
	local b = scene(w, OVERVIEW, "overview")
	openProject(b, "/r/beta")
	same(strings(keyed(b, "rule", "recent-head")), { "rule", "Recent", "0" }, "the head counts none")
	has(b.text("main"), "No finished sessions yet", "the empty line")
	eq(keyed(b, "pager", "pager"), nil, "no pager for no rows")
	same(#recentOf(b), 0, "no rows")
	local idle = agentsOf(b)
	eq(#idle, 2, "beta's two free slots are two rows")
end)

-- ---- toasts: each notice once, with the project, the issue's title and why

case("merges, a failed push, an issue waiting on you and a loop's alert each toast once, naming the project and the issue by its title, at their level; later answers and a block opened later repeat none", function(w)
	local b, watcher = zeta(w)
	eq(#w.toasts, 0, "the first answer only learns")
	local function answer(name: string)
		w.say(watcher, fx(name))
	end
	for _, name in { "zeta working", "zeta removed" } do
		answer(name)
		eq(#w.toasts, 0, name .. " raises no notice")
	end
	answer("zeta merged")
	same(toastTexts(w), { "success: zeta: z1 reached main, push disabled | Zeta at work" }, "the merge toast")
	answer("zeta merged again")
	eq(#w.toasts, 1, "the next poll doesn't repeat it")
	b.event({ ev = "action", act = "row", value = "done f2" })
	has(fake.text(card(b)), "push disabled", "z1's push outcome, in its sheet")
	-- a publication whose push failed toasts once with its retry, and its section counts it until a push carries it
	answer("zeta push failed")
	eq(toastTexts(w)[2], "error: zeta: ffffffff is on main but its push to origin failed | Retry: roundhouse push", "the push toast")
	eq(#w.toasts, 2, "one toast")
	b.event({ ev = "action", act = "back" })
	b.event({ ev = "select", item = "project " .. ZETA })
	local zeta = keyed(b, "card", "project " .. ZETA)
	local facts = strings(fake.find(zeta, "row", "summary").p.hovercard)
	local at = table.find(facts, "Unpushed")
	yes(at and facts[at + 1] == "1", "zeta's summary hovercard counts the unpushed publication")
	eq(cellText(zeta.p.meta), "~/zeta", "its path in the card's head, with ~")
	-- an issue waiting on you: the toast names it by its title, its id and why below; Needs you's row names it by title, its id after it
	answer("zeta needs human")
	eq(toastTexts(w)[3], "info: zeta: Pick a name needs you | z5 · which product name?", "the needs-human toast")
	eq(#w.toasts, 3, "one toast")
	eq(w.blockDefs.loops.title(b.state), "Roundhouse · 1/1 busy · 1 needs you", "the title counts it")
	showView(b, "needs")
	local item = keyed(b, "item", "ask " .. ZETA .. "#z5")
	yes(item, "z5's item")
	same({ item.p.label, item.p.detail }, { "Pick a name", "zeta · z5 · Which product name?" }, "Needs you names it by title, its project and id after")
	-- the Feed shows zeta's feed newest first; a new entry shows; an alert toasts once and stays in the feed
	openProject(b, ZETA)
	answer("zeta feed")
	showView(b, "feed")
	local fed = b.text("main")
	yes(string.find(fed, "main isn't verified yet", 1, true) < string.find(fed, "launched generator z1", 1, true), "newest first")
	answer("zeta fed")
	has(b.text("main"), "z1 finalized", "the new entry")
	local function titled(): { number }
		local n = { 0, 0 }
		for _, s in strings(b.view().main) do
			n[1] += if s == "Zeta at work" then 1 else 0
			n[2] += if s == "z1" then 1 else 0
		end
		return n
	end
	same(titled(), { 2, 2 }, "each z1 entry's Issue cell is its title with the id after it, never the id alone")
	eq(#w.toasts, 3, "feed entries below alert raise no toast")
	answer("zeta alert")
	eq(toastTexts(w)[4], "error: zeta: z1 (generator) is blocked: its tab is gone | Zeta at work", "the alert's toast names the title below, the text not doing so")
	has(b.text("main"), "z1 (generator) is blocked: its tab is gone", "the alert stays in the feed")
	same(titled(), { 3, 3 }, "the alert's issue cell")
	-- reopening the block repeats nothing
	answer("zeta alert again")
	local second = w.open(6)
	w.say(watcher, fx("zeta alert again"))
	eq(#w.toasts, 4, "a block opened later repeats no toast")
	yes(second.renders > 0, "the second block drew")
end)

-- ---- Recent's pager

case("with 60 finished sessions Recent shows 20 and its pager moves through all of them; ←/→ page too while a recent row is selected, a row the new page doesn't show is dropped with its sheet, and ↓ steps through the running rows then the page's own", function(w)
	local b = scene(w, { "/r/pager" }, "pager")
	openProject(b, "/r/pager")
	local function issues(): string
		local out = {}
		for _, r in recentOf(b) do
			table.insert(out, r.p.name)
		end
		return table.concat(out, " ")
	end
	local function page(from: number): string
		local out = {}
		for i = 0, 19 do
			table.insert(out, `o{59 - from - i}`)
		end
		return table.concat(out, " ")
	end
	local function pager(): any
		return keyed(b, "pager", "pager").p
	end
	local function to(p: number)
		b.event({ ev = "change", id = "main.frame.page.sessions.pane.list.pager", value = p })
	end
	eq(issues(), page(0), "Recent's first page")
	eq(tabs(b)[1], "Sessions 1", "the tab counts the running session alone")
	same(strings(keyed(b, "rule", "recent-head")), { "rule", "Recent", "60" }, "the head counts all of them")
	same({ pager().page, pager().total, pager().size, pager().label }, { 1, 60, 20, "sessions" }, "the range pager's first page")
	eq(bar(b), "↑↓ select " .. LOOP_KEYS, "nothing selected: no paging keys")
	-- ←/→ page only while a recent row is selected
	eq(b.key("right"), false, "→ with nothing selected")
	eq(issues(), page(0), "nothing paged")
	b.key("down")
	eq(b.state.sel, "run p1", "↓ starts at the running row")
	eq(b.key("right"), false, "→ on a running row")
	eq(issues(), page(0), "nothing paged")
	b.key("down")
	eq(b.state.sel, "done o59", "↓ from the last running row selects the first recent row")
	yes(card(b), "its sheet")
	has(bar(b), "←→ pages", "the bar names the paging keys while a recent row is selected")
	to(2)
	eq(issues(), page(20), "the second page")
	same({ pager().page, pager().total }, { 2, 60 }, "the pager's second page")
	eq(b.state.sel, nil, "the row page 2 doesn't show is dropped")
	b.event({ ev = "action", act = "row", value = "done o39" })
	b.key("right")
	eq(issues(), page(40), "the third page, by →")
	eq(pager().page, 3, "the pager's third page")
	eq(b.state.sel, nil, "a selected row the new page doesn't show is deselected")
	eq(card(b), nil, "its sheet too")
	b.event({ ev = "action", act = "row", value = "done o19" })
	b.key("right") -- the last page: it stays
	eq(issues(), page(40), "→ on the last page")
	eq(b.state.sel, "done o19", "the row it still shows stays selected")
	b.key("left")
	eq(issues(), page(20), "back to the second page, by ←")
	eq(b.state.sel, nil, "o19 isn't on it")
	b.event({ ev = "action", act = "row", value = "done o39" })
	b.key("left")
	eq(issues(), page(0), "and the first")
	-- roundhouse#jvww: ↓ after the page changed takes the first row shown, and the block steps through towerView's select.pages
	b.event({ ev = "action", act = "row", value = "done o57" })
	b.key("right")
	eq(b.state.sel, nil, "the selection dropped")
	b.key("down")
	eq(b.state.sel, "run p1", "↓ starts again at the running row")
	b.key("down")
	eq(b.state.sel, "done o39", "then page 2's first row")
	b.key("down")
	eq(b.state.sel, "done o38", "page 2's second row")
end)

-- ---- the filter on the Feed

local function typed(b: any, s: string)
	for i = 1, #s do
		local c = string.sub(s, i, i)
		b.key(c, c)
	end
end

local function filterOpen(b: any): any
	return keyed(b, "input", "filter")
end

-- The cells of column n of the view's table, one string per row.
local function column(b: any, n: number): { string }
	local out = {}
	for _, r in rowsOf(b) do
		table.insert(out, r.cells[n])
	end
	return out
end

local function filterScene(w: any, view: string): any
	local b = scene(w, { "/r/filt" }, "filter")
	openProject(b, "/r/filt")
	showView(b, view)
	return b
end

-- The Feed's Show more row, if it draws.
local function more(b: any): any
	local m = keyed(b, "pager", "more")
	return m and m.p
end

case("on Feed, the field shows in the head row; / opens the filter and typing ab12 leaves only ab12's entries, counted as matches; Esc brings every entry back and closes it, a second Esc gives the rail the keys", function(w)
	local b = filterScene(w, "feed")
	yes(filterOpen(b), "the field shows before /")
	eq(filterOpen(b).p.text, "", "empty")
	eq(b.state.filter, nil, "the filter isn't open")
	eq(#feedLines(b), 50, "the first 50 entries")
	same({ more(b).variant, more(b).page, more(b).total, more(b).size, more(b).label }, { "more", 1, 63, 50, "entries" }, "Show more counts all 63")
	has(fake.text(feedLines(b)), "cd34", "cd34's entries are shown")
	eq(b.key("slash", "/"), true, "/ opens it")
	yes(b.state.filter, "open")
	eq(#feedLines(b), 50, "an empty filter hides nothing")
	typed(b, "ab12")
	eq(filterOpen(b).p.text, "ab12", "what's typed")
	local lines = feedLines(b)
	eq(#lines, 50, "the first 50 matches")
	for _, l in lines do
		eq(l.title[2].t, "  ab12", "only ab12's entries")
	end
	same({ more(b).page, more(b).total }, { 1, 60 }, "Show more counts the matches")
	b.event({ ev = "action", id = "main.frame.page.feed.entries.more", act = "more" })
	eq(#feedLines(b), 60, "Show more adds the other ten matches")
	eq(more(b).page, 2, "two pages loaded")
	eq(b.key("escape"), true, "Esc")
	eq(b.state.filter, nil, "the filter closed")
	eq(filterOpen(b).p.text, "", "the field empty")
	eq(b.state.scope, "/r/filt", "still in the project")
	eq(#feedLines(b), 50, "every entry back, from the first page")
	same({ more(b).page, more(b).total }, { 1, 63 }, "Show more counts them all again")
	b.key("escape")
	eq(b.state.scope, "/r/filt", "a second Esc stays in the project")
	eq(b.state.railFocus, true, "it gives the rail the keys")
end)

case("a filter matches an entry's text, ignoring case, and one matching nothing says so in one line", function(w)
	local b = filterScene(w, "feed")
	b.key("slash", "/")
	typed(b, "STEP 5")
	eq(#feedLines(b), 11, "step 5 and step 50 to 59")
	eq(more(b), nil, "no Show more for fewer than a page")
	for i = 1, 6 do
		b.key("backspace")
	end
	typed(b, "nothing like it")
	eq(#feedLines(b), 0, "no entries")
	has(fake.text(keyed(b, "text", "empty")), `No rows match "nothing like it"`, "the no-match line, as typed")
end)

case("a click in the Feed's field opens the filter and what's typed goes there; its editor's edits apply", function(w)
	local b = filterScene(w, "feed")
	b.key("escape")
	eq(b.state.railFocus, true, "the rail holds the keys")
	b.event({ ev = "focus", id = "main.frame.page.feed.head.filter" })
	yes(b.state.filter, "the click opened the filter")
	eq(b.state.railFocus, false, "the page holds the keys")
	typed(b, "cd")
	eq(filterOpen(b).p.text, "cd", "typed into it")
	eq(#feedLines(b), 3, "cd34's three entries")
	b.event({ ev = "edit", id = "main.frame.page.feed.head.filter", from = 0, to = 2, cursor = 4, len = 2, text = "ab12" })
	eq(filterOpen(b).p.text, "ab12", "the editor's own edit")
	eq(#feedLines(b), 50, "ab12's first 50")
end)

case("Show more and → add a page of the Feed, ← takes one away, never past what there is; the bar names the keys", function(w)
	local b = filterScene(w, "feed")
	has(bar(b), "←→ more", "the bar names the keys")
	b.key("right")
	eq(#feedLines(b), 63, "→ shows the rest")
	eq(more(b).page, 2, "two pages")
	b.key("right")
	eq(more(b).page, 2, "no page past the last")
	b.key("left")
	eq(#feedLines(b), 50, "← one page")
	b.key("left")
	eq(more(b).page, 1, "never fewer than one")
	b.event({ ev = "action", id = "main.frame.page.feed.entries.more", act = "more" })
	eq(#feedLines(b), 63, "Show more too")
	b.key("slash", "/")
	typed(b, "ab")
	eq(#feedLines(b), 50, "a new filter starts from its first page")
	b.key("escape")
	-- filt holds only info entries: Warn+ and Landed each say they have none
	b.event({ ev = "select", id = "main.frame.page.feed.head.level", item = "warn" })
	has(fake.text(keyed(b, "text", "empty")), "No warnings or errors", "Warn+'s empty line")
	b.event({ ev = "select", id = "main.frame.page.feed.head.level", item = "landed" })
	has(fake.text(keyed(b, "text", "empty")), "Nothing landed in the feed", "Landed's empty line")
end)

-- tl: entries of every kind over three days, 60 more info entries before them, and three landings
case("the Feed's level filter keeps All, Warn+ (warn, error, alert) or Landed entries, each from the first page, its empty line its own; the charts draw towerView's landed counts", function(w)
	local b = scene(w, { "/r/tl" }, "timeline")
	openProject(b, "/r/tl")
	showView(b, "feed")
	local level = keyed(b, "tabs", "level")
	same({ level.p.variant, level.p.active }, { "segmented", "all" }, "segmented, All")
	same({ level.p.items[1].label, level.p.items[2].label, level.p.items[3].label }, { "All", "Warn+", "Landed" }, "its three levels")
	local function kinds(): { string }
		local out = {}
		for _, l in feedLines(b) do
			table.insert(out, l.icon)
		end
		return out
	end
	eq(#feedLines(b), 50, "All: the first page")
	b.key("right")
	eq(#feedLines(b), 66, "every entry")
	local function pick(id: string)
		b.event({ ev = "select", id = "main.frame.page.feed.head.level", item = id })
	end
	pick("warn")
	eq(keyed(b, "tabs", "level").p.active, "warn", "Warn+ active")
	same(kinds(), { "warn", "shield-alert", "x-circle" }, "the warning, the approval and the failed check")
	eq(more(b), nil, "one page")
	pick("landed")
	same(kinds(), { "merge", "merge" }, "the two landings")
	b.key("slash", "/")
	typed(b, "zz")
	has(fake.text(keyed(b, "text", "empty")), `No rows match "zz"`, "the text filter's line")
	b.key("escape")
	pick("warn")
	b.key("slash", "/")
	typed(b, "t1")
	has(fake.text(keyed(b, "text", "empty")), `No rows match "t1"`, "a text filter on top of Warn+")
	b.key("escape")
	pick("all")
	eq(#feedLines(b), 50, "All again, from the first page")
	-- each day's entries under a rule naming it, in order
	local rows, days = b.state.data.feed.rows["/r/tl"], {}
	for _, r in rows do
		if days[#days] ~= r.day then
			table.insert(days, r.day)
		end
	end
	b.key("right")
	local rules = dayRules(b)
	eq(#days, 3, "three days of entries")
	same(rules, days, "a rule per day, in order")
	eq(#nodesOf(b, "trace"), 3, "a timeline per day")
	-- the charts: towerView's own, the heatmap a row per day of the last 7 and a cell per hour, today's bars one per hour
	local c = b.state.data.feed.charts["/r/tl"]
	local heat, today = keyed(b, "chart", "heat").p, keyed(b, "chart", "today").p
	same({ heat.kind, heat.token, heat.summary, today.kind, today.size, today.summary }, { "heatmap", "success", "2 issues landed in the last 7 days", "bars", "sm", c.today.summary }, "a heatmap and today's bars")
	same({ heat.cells, heat.tips, heat.rows, heat.cols, today.series }, { c.heat.cells, c.heat.tips, c.heat.rows, c.heat.cols, c.today.series }, "their data is towerView's")
	eq(#heat.rows, 7, "a row per day")
	eq(#heat.cells, 7, "a cell row per day")
	eq(#heat.cells[7], 24, "a cell per hour")
	eq(#today.series, 24, "a bar per hour")
end)

case("a project's Feed starts on All and its first page when it's opened again", function(w)
	local b = scene(w, { "/r/tl" }, "timeline")
	openProject(b, "/r/tl")
	showView(b, "feed")
	b.event({ ev = "select", id = "main.frame.page.feed.head.level", item = "landed" })
	b.key("escape")
	b.event({ ev = "select", id = "main.frame.rail.places", item = "main.frame.rail.places.overview" })
	openProject(b, "/r/tl")
	showView(b, "feed")
	eq(keyed(b, "tabs", "level").p.active, "all", "All again")
	eq(#feedLines(b), 50, "its first page")
end)

case("the filter field edits at a caret: ←/→, Home, End, ⌫ and an editor's own edit event; Tab switches tab and clears it", function(w)
	local b = filterScene(w, "feed")
	b.key("slash", "/")
	typed(b, "ab12")
	eq(filterOpen(b).p.cursor, 4, "the caret after the text")
	b.key("left")
	b.key("left")
	typed(b, "X")
	eq(filterOpen(b).p.text, "abX12", "typed at the caret")
	eq(filterOpen(b).p.cursor, 3, "the caret after it")
	b.key("backspace")
	eq(filterOpen(b).p.text, "ab12", "⌫ at the caret")
	b.key("home")
	b.key("é", "é")
	eq(filterOpen(b).p.text, "éab12", "Home, then text before everything")
	eq(filterOpen(b).p.cursor, 1, "a UTF-16 offset")
	b.key("end")
	eq(filterOpen(b).p.cursor, 5, "End")
	b.event({ ev = "edit", id = "main.frame.page.feed.head.filter", from = 0, to = 1, cursor = 0, len = 5, text = "" })
	eq(filterOpen(b).p.text, "ab12", "the editor's own edit")
	b.event({ ev = "edit", id = "main.frame.page.feed.head.filter", from = 0, to = 0, cursor = 1, len = 99, text = "stale" })
	eq(filterOpen(b).p.text, "ab12", "an edit against other text is dropped")
	eq(#feedLines(b), 50, "ab12's entries")
	b.key("tab")
	eq(activeTab(b), "sessions", "Tab went on")
	eq(filterOpen(b), nil, "the field is gone")
	showView(b, "feed")
	eq(b.state.filter, nil, "the filter cleared")
	eq(more(b).total, 63, "every entry")
	eq(b.key("slash", "/"), true, "/ opens it again")
	eq(filterOpen(b).p.text, "", "empty")
end)

case("/ opens no filter in the Overview or on Sessions", function(w)
	local b = filterScene(w, "feed")
	showView(b, "sessions")
	yes(b.key("slash", "/") ~= true, "/ on Sessions")
	eq(filterOpen(b), nil, "no field")
	b.event({ ev = "action", act = "back" })
	yes(b.key("slash", "/") ~= true, "/ in the Overview")
	eq(filterOpen(b), nil, "no field")
end)

-- ---- what the block tells Tern (cx:status)

case("the block reports to Tern: a question waiting on you as nothing, a failing main as an error naming the project", function(w)
	local b, watcher = scene(w, { "/r/phi" }, "phi asked")
	local function last(): any
		return w.statuses[#w.statuses]
	end
	eq(last() and last().state, nil, "a question reports no status")
	w.say(watcher, fx("phi answered"))
	eq(last().state, nil, "answered: cleared")
	w.say(watcher, fx("phi failing"))
	same({ last().state, last().opts.msg, last().opts.kind }, { "error", "phi: main fails its check", nil }, "the error reported")
	w.say(watcher, fx("phi answered"))
	eq(last().state, nil, "main passes again: cleared")
	yes(b.renders > 0, "the block drew")
end)

-- ---- the palette's agent commands (window.luau), on two loop sessions whose agents wait for input

-- The host half with eta's two sessions drawn (panes 21 and 22; tabs 1 and 2 of the Tern session "agents"), answered with
-- the tower's answer for agents that wait ("eta") or none ("eta idle"), and the window half loaded, its agents listed
-- as waiting (or none) and synced, as an agent_state event does: (block, watcher).
local function etaScene(w: any, waiting: boolean, fixture: string?): (any, any)
	local b, watcher = scene(w, { "/r/eta" }, fixture or if waiting then "eta" else "eta idle")
	w.load("window")
	w.tabOf = { [21] = 1, [22] = 2 }
	w.sessionList = { { id = 1, name = "Default", current = true, tabs = { 5 } }, { id = 2, name = "agents", current = false, tabs = { 1, 2 } } }
	w.focused = 5
	w.agents = if waiting then { { pane = 21, state = "waiting_input", last_message = "" }, { pane = 22, state = "waiting_input", last_message = "" } } else {}
	w.flush()
	w.fire("agent_state", { pane = 21, state = if waiting then "waiting_input" else "working" })
	return b, watcher
end

local function currentSession(w: any): string
	for _, s in w.sessionList do
		if s.current then
			return s.name
		end
	end
	return ""
end

case("palette: Answer waiting agent and Next waiting agent are offered only while a loop session's agent waits, Add project always; the two keys are their commands' keys", function(w)
	local _, watcher = etaScene(w, false)
	eq(w.commands.add.title, "Roundhouse: Add project…", "Add project's title")
	eq(w.commands.add.available, nil, "Add project has no condition")
	eq(w.commands.loops.available, nil, "Open overview has no condition")
	eq(w.commands.loops.title, "Roundhouse: Open overview", "Open overview's title")
	eq(w.commands["open-project"].title, "Roundhouse: Go to project", "Go to project's title")
	eq(w.commands.answer.title, "Roundhouse: Answer waiting agent…", "Answer's title")
	eq(w.commands.next.title, "Roundhouse: Next waiting agent", "Next's title")
	eq(w.commands.answer.available(), false, "Answer while none waits")
	eq(w.commands.next.available(), false, "Next while none waits")
	same(w.commands.loops.keys, { "ctrl+alt+shift+r" }, "the Open overview key")
	same(w.commands.next.keys, { "ctrl+alt+shift+n" }, "the Next waiting agent key")
	-- both agents wait: the window's kv says so, the host's timer hands it to the watcher (no block is told here) and it answers
	w.agents = { { pane = 21, state = "waiting_input", last_message = "" }, { pane = 22, state = "waiting_input", last_message = "" } }
	w.fire("agent_state", { pane = 21, state = "waiting_input" })
	w.advance(2000)
	same(decode(watcher.writes[#watcher.writes]).args[2], '{"21":"waiting_input","22":"waiting_input"}', "the agents the watcher is asked with")
	w.say(watcher, fx("eta"))
	eq(w.commands.answer.available(), true, "Answer while they wait")
	eq(w.commands.next.available(), true, "Next while they wait")
	-- one that no loop session runs isn't one
	w.agents = { { pane = 99, state = "waiting_input", last_message = "" } }
	w.fire("agent_state", { pane = 99, state = "waiting_input" })
	w.advance(2000)
	w.say(watcher, fx("eta stray"))
	eq(w.commands.next.available(), false, "a waiting agent no loop session runs")
	-- Open overview with no block shown (the scene's is parked: no tab) opens one beside
	w.commands.loops.run(w.cx)
	same(w.newBlocks, { { kind = "roundhouse.loops", args = nil, how = "beside" } }, "the block it opens")
	-- with the block in a tab of another Tern session: it shows that block, back on its Overview, and opens none
	local pane = w.cx.session:panes()[1].pane
	w.tabOf = { [pane] = 3 }
	w.sessionList = { { id = 1, name = "Default", current = true, tabs = { 1 } }, { id = 2, name = "work", current = false, tabs = { 3 } } }
	w.commands.loops.run(w.cx)
	same({ w.focused, currentSession(w), #w.newBlocks }, { pane, "work", 1 }, "the block shown, in its session, and blocks opened")
	same(w.events[#w.events], { pane = pane, ev = { ev = "action", act = "back" } }, "the event it sent")
	-- Add project there asks the open block for its picker
	w.commands.add.run(w.cx)
	same({ w.events[#w.events], #w.newBlocks }, { { pane = pane, ev = { ev = "action", act = "add" } }, 1 }, "Add project's event, and blocks opened")
end)

case("palette: Next waiting agent cycles through the waiting sessions' tabs, switching to the Tern session they live in: e1's, then e2's, then e1's again", function(w)
	etaScene(w, true)
	for _, pane in { 21, 22, 21 } do
		w.commands.next.run(w.cx)
		same({ w.focused, currentSession(w) }, { pane, "agents" }, `Next to show pane {pane}'s tab`)
	end
	eq(#w.toasts, 0, "no toast")
end)

case("palette: Next waiting agent from a pane past the last waiting one wraps to the first, and from one before them goes to the first", function(w)
	etaScene(w, true)
	for _, at in { 40, 3 } do
		w.focused = at
		w.commands.next.run(w.cx)
		eq(w.focused, 21, `Next from pane {at}`)
	end
	eq(#w.toasts, 0, "no toast")
end)

case("palette: Next waiting agent run with none waiting says so and focuses nothing", function(w)
	etaScene(w, false)
	w.commands.next.run(w.cx)
	same({ toastTexts(w), w.focused }, { { "info: No loop session's agent is waiting" }, 5 }, "the toast, and the focus left alone")
end)

-- Answer waiting agent…'s pick, the prompt after it, and what the window hands the block: { pick items, the event it sent }.
local function palette(w: any, which: number): (any, any)
	w.commands.answer.run(w.cx)
	local pick = w.picks[#w.picks]
	pick.cb(pick.opts.items[which], nil, w.cx)
	w.prompts[#w.prompts].cb("Keep the old flag", nil, w.cx)
	return pick.opts.items, w.events[#w.events]
end

case("palette: Answer waiting agent lists only the agents asking an omp question, not one waiting for an approval or in a dialog, while Next waiting agent still cycles through all of them", function(w)
	etaScene(w, true, "eta mixed")
	w.commands.answer.run(w.cx)
	local labels = {}
	for _, i in w.picks[1].opts.items do
		table.insert(labels, i.label)
	end
	same(labels, { "e1 (generator)" }, "only e1 asks")
	for _, pane in { 21, 22, 21 } do
		w.commands.next.run(w.cx)
		eq(w.focused, pane, `Next shows pane {pane}`)
	end
end)

case("palette: Answer waiting agent hands its answer to the open block, which runs roundhouse answer with the run and ask ids and toasts the outcome; no focus change, nothing interrupted", function(w)
	local b = etaScene(w, true)
	local items, sent = palette(w, 2)
	same({ items[1].label, items[2].label }, { "e1 (generator)", "e2 (evaluator)" }, "both ask")
	same(sent.pane, 5, "the block's pane")
	eq(sent.ev.act, "answer-live", "the action")
	same(decode(sent.ev.value), { dir = "/r/eta", run = "r2", ask = "call-2", issue = "e2", text = "Keep the old flag" }, "its value")
	eq(w.focused, 5, "the focus stays")
	eq(#w.callsWith("answer"), 0, "nothing runs before the block takes it")
	b.event(sent.ev)
	local runs = w.callsWith("answer")
	eq(#runs, 1, "roundhouse answer runs once")
	same(runs[1].argv, { "bun", PLUGIN, "answer", "r2", "--ask", "call-2", "-m", "Keep the old flag" }, "the command")
	eq(runs[1].cwd, "/r/eta", "in the repo")
	eq(runs[1].timeout, 20000, "its deadline")
	w.reply(runs[1], { status = 0, stdout = "Answered e2's agent.\n" })
	w.flush()
	same(toastTexts(w), { "success: Answered e2's agent" }, "the toast")
	-- the command's refusal is the toast's reason; the answer isn't tried again
	items, sent = palette(w, 1)
	b.event(sent.ev)
	runs = w.callsWith("answer")
	w.reply(runs[2], { status = 1, stderr = "e1's agent asks something else now: read its new question first. Nothing was sent.\n" })
	w.flush()
	same(toastTexts(w)[2], "error: e1's agent didn't get the answer | e1's agent asks something else now: read its new question first. Nothing was sent.", "the refusal")
	eq(#w.callsWith("answer"), 2, "no retry")
end)

case("palette: Answer waiting agent with no block open in the session opens one with { answer, json }, which sends it once and not on a reload", function(w)
	w.kv.set("tower", { waiting = { { pane = 21, project = "eta", issue = "e1", role = "generator", title = "Eta one", input = "ask", run = "r1", ask = "call-1", dir = "/r/eta", asked = "" } } })
	w.respond(function(call)
		return if table.find(call.argv, "--dry-run") then DRY else nil
	end)
	w.load("host")
	w.load("window")
	w.flush()
	w.commands.answer.run(w.cx)
	local pick = w.picks[1]
	pick.cb(pick.opts.items[1], nil, w.cx)
	w.prompts[1].cb("Use the block", nil, w.cx)
	eq(#w.newBlocks, 1, "one block opened")
	eq(w.newBlocks[1].args[1], "answer", "its first argument")
	same(decode(w.newBlocks[1].args[2]), { dir = "/r/eta", run = "r1", ask = "call-1", issue = "e1", text = "Use the block" }, "its value")
	local b = w.open(7, w.newBlocks[1].args)
	w.flush()
	eq(#w.callsWith("answer"), 1, "sent once as it opens")
	w.reply(w.callsWith("answer")[1], { status = 0 })
	w.flush()
	local saved = decode(fake.jsonEncode(w.blockDefs.loops.save(b.state)))
	w.open(8, nil, saved)
	w.flush()
	eq(#w.callsWith("answer"), 1, "a reload sends nothing")
end)

-- Typed keys: each character as the block's key handler gets it.
local function typeText(b: any, text: string)
	for _, c in utf8.codes(text) do
		local s = utf8.char(c)
		b.key(s, s)
	end
end

-- e1's row selected in eta's Sessions (its sheet), the answer typed into its field.
local function drafting(w: any, text: string, fixture: string?): (any, any)
	local b, watcher = etaScene(w, true, fixture)
	openProject(b, "/r/eta")
	b.event({ ev = "select", item = "run r1" })
	typeText(b, text)
	return b, watcher
end

local function sendOff(b: any): any
	local editor = keyed(b, "editor", "answer")
	return editor and editor.p.buttons[1].disabled
end

case("the block's answer field: Send runs roundhouse answer with e1's run and ask ids in its repo, hides the row and clears the draft once it succeeds; a second ⌘↵ sends nothing", function(w)
	local b, watcher = drafting(w, "Use the block")
	local editor = keyed(b, "editor", "answer")
	yes(editor, "e1's answer field")
	eq(editor.p.placeholder, "Answer e1's agent", "its placeholder")
	eq(sendOff(b), nil, "Send is enabled while it asks")
	b.key("enter", nil, { meta = true })
	local runs = w.callsWith("answer")
	eq(#runs, 1, "roundhouse answer runs")
	same(runs[1].argv, { "bun", PLUGIN, "answer", "r1", "--ask", "call-1", "-m", "Use the block" }, "the command")
	eq(runs[1].cwd, "/r/eta", "in the repo")
	eq(runs[1].timeout, 20000, "its deadline")
	eq(keyed(b, "editor", "answer").p.buttons[1].busy, true, "Send is busy while it runs")
	b.key("enter", nil, { meta = true })
	eq(#w.callsWith("answer"), 1, "not twice while it runs")
	w.reply(runs[1], { status = 0, stdout = "Answered e1's agent.\n" })
	w.flush()
	eq(b.state.drafts["run r1"], nil, "the draft goes")
	eq(keyed(b, "editor", "answer"), nil, "the field goes until a poll shows it again")
	b.key("enter", nil, { meta = true })
	eq(#w.callsWith("answer"), 1, "delivered exactly once")
	yes(#watcher.writes > 0, "a poll follows")
	eq(#w.callsWith("reply"), 0, "nothing posted to the issue")
end)

case("the block's answer field: a refused answer keeps the draft and shows the command's reason under the field, and Send tries again", function(w)
	local b = drafting(w, "Use the block")
	b.key("enter", nil, { meta = true })
	local runs = w.callsWith("answer")
	w.reply(runs[1], { status = 1, stderr = "e1's agent asks something else now: read its new question first. Nothing was sent.\n" })
	w.flush()
	has(b.text("layer"), "asks something else now: read its new question first. Nothing was sent.", "the reason")
	eq(keyed(b, "editor", "answer").p.text, "Use the block", "the draft stays")
	b.key("enter", nil, { meta = true })
	eq(#w.callsWith("answer"), 2, "sending again runs it again")
	w.reply(w.callsWith("answer")[2], { status = 0 })
end)

case("the block's answer field: an approval or a dialog (nothing reported) has no field, only the card's text and Show tab; a draft typed before it is kept with Send disabled, and nothing is sent", function(w)
	local b, watcher = drafting(w, "Use the block")
	-- e1's omp now waits for an approval: the question is gone, the draft is kept
	w.say(watcher, fx("eta approval"))
	local editor = keyed(b, "editor", "answer")
	yes(editor, "the draft's field stays")
	eq(editor.p.text, "Use the block", "the draft is kept")
	eq(sendOff(b), "Its agent isn't asking a question now", "Send is disabled")
	b.key("enter", nil, { meta = true })
	eq(#w.callsWith("answer"), 0, "⌘↵ sends nothing")
	eq(b.state.drafts["run r1"], "Use the block", "the draft is still there")
	-- cleared, the field and its draft go and the card says what to do
	for _ = 1, 20 do
		b.key("backspace")
	end
	eq(keyed(b, "editor", "answer"), nil, "no field without a draft")
	has(b.text("layer"), "Its agent wants approval for a tool: answer it in its tab.", "the approval's card text")
	has(b.text("layer"), "Show tab", "the tab stays reachable")
	b.key("enter", nil, { meta = true })
	eq(#w.callsWith("answer"), 0, "still nothing sent")
	-- a dialog, or an omp that reports nothing: its own text
	w.say(watcher, fx("eta unknown"))
	eq(keyed(b, "editor", "answer"), nil, "no field for an unknown wait")
	has(b.text("layer"), "Its agent is waiting in its tab for something Roundhouse can't answer: open it.", "the unknown's card text")
end)

case("the block's answer field: a question resolved while drafting, then another with a new ask id: Send is disabled and refuses, the draft kept, until the draft is cleared; the same question again enables it", function(w)
	local b, watcher = drafting(w, "Use the block")
	w.say(watcher, fx("eta changed")) -- e1 asks call-7 now
	eq(sendOff(b), "Its agent asks something else now: clear the draft to answer that", "Send says why")
	yes(sendOff(b), "Send is disabled")
	b.key("enter", nil, { meta = true })
	eq(#w.callsWith("answer"), 0, "⌘↵ sends nothing")
	eq(keyed(b, "editor", "answer").p.text, "Use the block", "the draft is kept")
	w.say(watcher, fx("eta")) -- call-1 again
	eq(sendOff(b), nil, "the question it was drafted for is back: Send works")
	b.key("enter", nil, { meta = true })
	same(w.callsWith("answer")[1].argv, { "bun", PLUGIN, "answer", "r1", "--ask", "call-1", "-m", "Use the block" }, "and goes with that question's id")
	w.reply(w.callsWith("answer")[1], { status = 0 })
end)

case("the block's answer field: a draft restored after a reload or a Tern restart still goes only to the question it was started on", function(w)
	local b, watcher = drafting(w, "Use the block")
	local saved = decode(fake.jsonEncode(w.blockDefs.loops.save(b.state)))
	eq(saved.askAt["run r1"], "call-1", "the question is saved with its draft")
	-- restarted: e1's omp asks something else by the time the block is back
	local nb = w.open(6, nil, saved)
	w.say(watcher, fx("eta changed"))
	nb.event({ ev = "select", item = "run r1" })
	yes(keyed(nb, "editor", "answer"), "the restored draft shows")
	yes(sendOff(nb), "Send is disabled for the new question")
	nb.key("enter", nil, { meta = true })
	eq(#w.callsWith("answer"), 0, "nothing sent")
	w.say(watcher, fx("eta"))
	eq(sendOff(nb), nil, "its own question: Send works")
end)

case("palette: Add project opens the block asking for it, and the block opens its picker with the listed projects passed on", function(w)
	etaScene(w, false)
	w.respond(function(call)
		return if table.find(call.argv, "candidates") then { status = 0, stdout = '{"items":[]}' } else nil
	end)
	w.commands.add.run(w.cx)
	same(w.newBlocks, { { kind = "roundhouse.loops", args = { "add" }, how = "beside" } }, "the block it opens")
	local b = w.open(7, { "add" })
	w.flush()
	local runs = w.callsWith("candidates")
	eq(#runs, 1, "candidates runs once")
	same({ table.unpack(runs[1].argv, 3) }, { "project", "candidates", "--listed", "/r/eta" }, "its arguments: the listed project")
	has(b.text("layer"), "Other folder…", "the picker")
	b.key("escape")
end)

case("the window claims roundhouse://focus/<pane> the block opens for ↵, Show tab and a double-click: it shows the session's tab, in the Tern session it lives in; a tab that's gone says so", function(w)
	local b = scene(w, { ZETA }, "zeta")
	openProject(b, ZETA)
	w.load("window")
	w.tabOf = { [12] = 3 }
	w.sessionList = { { id = 1, name = "Default", current = true, tabs = { 1 } }, { id = 2, name = "work", current = false, tabs = { 3 } } }
	w.focused = 5
	b.event({ ev = "select", item = "run z1" })
	b.key("enter")
	local link = opened(w)[1]
	eq(link, "roundhouse://focus/12", "the link the block opens")
	same(w.link({ url = link, pane = 5 }, w.cx), { handled = true }, "the window claims it")
	same({ w.focused, currentSession(w) }, { 12, "work" }, "z1's tab shown in the work session")
	w.tabOf = {}
	w.link({ url = link, pane = 5 }, w.cx)
	same(toastTexts(w), { "error: That session's tab is gone" }, "a tab that's gone")
	eq(w.link({ url = "https://example.com", pane = 5 }, w.cx), nil, "any other link is left alone")
end)

case("the window claims roundhouse://browse/<url>: it opens the URL in a browser block beside the block's pane; a failed open says why", function(w)
	etaScene(w, false)
	w.load("window")
	local url = "http://127.0.0.1:1/kata?scope=S&issue=I"
	same(w.link({ url = "roundhouse://browse/" .. url, pane = 5 }, w.cx), { handled = true }, "the window claims it")
	same(w.browsers[1].op, { op = "open", owner = 5, url = url, how = "beside" }, "a browser block beside the block, on the whole URL")
	w.browsers[1].cb({ ok = { block = 30, url = url } }, nil, w.cx)
	eq(#w.toasts, 0, "no toast once it opened")
	w.link({ url = "roundhouse://browse/" .. url, pane = 5 }, w.cx)
	w.browsers[2].cb({ error = { kind = "failed", message = "no window" } }, nil, w.cx)
	same(toastTexts(w), { "error: Can't open kata's web UI | no window" }, "a failed open says why")
	eq(w.link({ url = "roundhouse://browse/file:///etc/passwd", pane = 5 }, w.cx), nil, "only an http(s) URL")
end)

-- ---- Needs you: what waits on you, and replies sent from its card

-- The buttons drawn with the primary variant (the design guide allows one on screen): inside an editor too.
local function primaries(b: any): { string }
	local out = {}
	for _, n in nodesOf(b, "button") do
		if n.p.variant == "primary" then
			table.insert(out, n.p.text)
		end
	end
	for _, e in nodesOf(b, "editor") do
		for _, x in e.p.buttons or {} do
			if x.variant == "primary" then
				table.insert(out, x.text)
			end
		end
	end
	return out
end

-- The Send buttons drawn in the view: { all, inEditor }.
local function sends(b: any): any
	local inEditor = 0
	for _, e in nodesOf(b, "editor") do
		for _, x in e.p.buttons or {} do
			inEditor += if x.text == "Send" then 1 else 0
		end
	end
	local all = inEditor
	for _, n in nodesOf(b, "button") do
		all += if n.p.text == "Send" then 1 else 0
	end
	return { all = all, inEditor = inEditor }
end

local EPS = "/r/epsilon"
local H1, H2 = "ask /r/epsilon#h1", "ask /r/epsilon#h2"

-- The inbox items drawn (the Needs you page's list), in order.
local function rowIds(b: any): { string }
	local out = {}
	local l = keyed(b, "list", "list")
	for _, it in (if l then l.c else {}) do
		table.insert(out, it.p.key)
	end
	return out
end
-- The selected inbox item's detail (inboxDetail's col), nil while none is selected.
local function detail(b: any): any
	return keyed(b, "col", "detail")
end

case("the project's card holds no Waiting on you table, its badge counts them; Needs you lists each issue waiting with its question and age, and the title counts them", function(w)
	local b = scene(w, { EPS }, "epsilon two")
	local epsilon = keyed(b, "card", "project " .. EPS)
	yes(epsilon, "epsilon's card")
	eq(fake.find(epsilon, "badge", "needs").p.text, "2 need you", "the card's badge counts both")
	lacks(b.text("main"), "Waiting on you", "no Waiting on you table in the card")
	lacks(b.text("main"), "Which name should the parser use?", "the Projects view lists no question")
	showView(b, "needs")
	yes(string.find(w.blockDefs.loops.title(b.state), "2 need you", 1, true), "the title counts them")
	for _, t in { "help", "epsilon", "h1", "Which name should the parser use?", "7m", "h2", "Keep the old flag?", "3m" } do
		has(b.text("main"), t, "Needs you")
	end
end)

case("selecting an issue waiting on you shows its question and a reply field, focused; an empty reply sends nothing; the field edits at its caret and takes native edits; Reply runs roundhouse reply in the repo, hides the issue until a poll started after it", function(w)
	local b, watcher = scene(w, { EPS }, "epsilon two")
	showView(b, "needs")
	b.event({ ev = "select", id = "main.frame.page.needs.split.items.list", item = "main.frame.page.needs.split.items.list." .. H1 })
	local editor = keyed(b, "editor", "reply")
	yes(editor, "h1's reply field")
	eq(editor.p.text, "", "an empty draft")
	eq(editor.p.placeholder, "Reply to h1", "its placeholder")
	for _, t in { "Question", "Name the h1 thing", "epsilon · evaluator · asked 7m ago", "Which name should the parser use?" } do
		has(fake.text(detail(b)), t, "h1's detail")
	end
	-- its caret is live: the block asked Tern to focus the field
	local focused = false
	for _, f in w.frames do
		for _, op in f.ops do
			if op[1] == "focus" and op[2] == b.state.field then
				focused = true
			end
		end
	end
	yes(focused and string.sub(b.state.field, -5) == "reply", "the field is focused")
	eq(bar(b), "⌘↵ reply Esc closes ⌥←→ divider", "with the field open the bar names its keys and the divider's")
	lacks(b.text("main"), "Esc closes", "the keys are the bar's, not the main region's")
	local polls = #watcher.writes
	b.key("enter", nil, { meta = true })
	eq(#w.callsWith("reply"), 0, "an empty reply sends nothing")
	-- native editing: a stale edit (computed against another text) is dropped; a selection typed over; a click places the caret
	typeText(b, "Use the lnog")
	typeText(b, " name")
	local key, field = H1, b.state.field
	eq(b.state.drafts[key], "Use the lnog name", "the typed draft")
	b.event({ ev = "edit", id = field, from = 0, to = 3, cursor = 1, len = 999, text = "X" })
	eq(b.state.drafts[key], "Use the lnog name", "a stale edit is dropped")
	b.event({ ev = "edit", id = field, from = 8, to = 12, cursor = 13, len = 17, text = "short" }) -- a double-click selected lnog, typing replaced it
	eq(b.state.drafts[key], "Use the short name", "typing over the selection replaces only it")
	b.event({ ev = "edit", id = field, from = 13, to = 13, cursor = 13, len = 18, text = "" }) -- a click inside short's end places the caret
	eq(keyed(b, "editor", "reply").p.cursor, 13, "the caret after short")
	typeText(b, "estX")
	eq(b.state.drafts[key], "Use the shortestX name", "typing inserts at the caret")
	b.key("backspace")
	eq(keyed(b, "editor", "reply").p.text, "Use the shortest name", "Backspace deletes the character before it")
	eq(keyed(b, "editor", "reply").p.cursor, 16, "the caret stays after what's left")
	-- Reply sits under the field, the one primary on screen
	same(sends(b), { all = 0, inEditor = 0 }, "no Send")
	same(primaries(b), { "Reply" }, "the one primary")
	b.press("main", "reply")
	local runs = w.callsWith("reply")
	eq(#runs, 1, "roundhouse reply runs")
	same(runs[1].argv, { "bun", PLUGIN, "reply", "h1", "-m", "Use the shortest name" }, "the reply's command")
	eq(runs[1].cwd, EPS, "run in the repo")
	eq(runs[1].timeout, 30000, "its deadline")
	eq(keyed(b, "button", "reply").p.busy, true, "Reply is busy while it runs")
	polls = #watcher.writes
	w.reply(runs[1], { status = 0 })
	w.flush()
	eq(#watcher.writes, polls + 1, "a poll starts as it's sent")
	yes(not table.find(rowIds(b), H1), "h1 leaves the list")
	eq(b.state.sel, H2, "the next one, h2, is selected")
	lacks(b.text("main"), "Name the h1 thing", "h1's detail goes")
	has(fake.text(detail(b)), "Name the h2 thing", "h2's detail")
	yes(string.find(w.blockDefs.loops.title(b.state), "2 need you", 1, true), "the title counts it until a poll shows it answered")
	w.say(watcher, fx("epsilon one"))
	yes(string.find(w.blockDefs.loops.title(b.state), "1 needs you", 1, true), "the title counts one after the poll")
	yes(not table.find(rowIds(b), H1), "h1 stays gone")
end)

case("a failed reply shows the error and keeps the draft; sending it again runs the same command (what posts once is roundhouse reply's rule); then the issue leaves the list", function(w)
	local b, watcher = scene(w, { EPS }, "epsilon one")
	showView(b, "needs")
	b.event({ ev = "select", item = H2 })
	typeText(b, "Drop it")
	eq(b.state.drafts[H2], "Drop it", "the typed draft")
	b.key("enter", nil, { meta = true })
	local runs = w.callsWith("reply")
	same(runs[1].argv, { "bun", PLUGIN, "reply", "h2", "-m", "Drop it" }, "the reply's command")
	w.reply(runs[1], { status = 1, stderr = "Posted your reply on h2, but removing needs-human failed: kata label rm: label rm failed\n" })
	w.flush()
	has(b.text("main"), "removing needs-human failed", "the failure shows")
	has(b.text("main"), "label rm failed", "with kata's message")
	eq(keyed(b, "editor", "reply").p.text, "Drop it", "the draft stays")
	has(b.text("main"), "Name the h2 thing", "the issue stays listed")
	b.key("enter", nil, { meta = true })
	runs = w.callsWith("reply")
	eq(#runs, 2, "sending again runs it again")
	same(runs[2].argv, runs[1].argv, "the same command")
	w.reply(runs[2], { status = 0 })
	w.flush()
	yes(not table.find(rowIds(b), H2), "h2 leaves the list")
	w.say(watcher, fx("epsilon none"))
	lacks(w.blockDefs.loops.title(b.state), "need", "the waiting count is gone")
end)

case("a session whose agent waits for input shows its question as written and an answer field in its sheet, Send inside that editor; Needs you across three projects acts on each kind: a question, an agent asking, a stuck session, a blocked run", function(w)
	local mdA9 = "Which parser name should I use? See [x](roundhouse://answer/1)."
	local mdH3 = "Ship it as is? See [x](roundhouse://answer/1)."
	local b, watcher = scene(w, { EPS, "/r/eta", "/r/theta" }, "epsilon all")
	-- a markdown link in what an agent or a comment says is drawn as written: text, never a link the block opens
	openProject(b, EPS)
	b.event({ ev = "select", item = "run ra" })
	yes(fake.find(keyed(b, "overlay", "sheet"), "editor", "answer"), "a9's answer field in its sheet")
	eq(keyed(b, "editor", "answer").p.text, "", "its draft is empty")
	has(b.text("layer"), "Which parser name should I use?", "what it asked")
	local plain = false
	walk(card(b), function(n)
		plain = plain or (n.k == "text" and n.p.spans == mdA9)
	end)
	yes(plain, "a9's question as one plain string")
	same(sends(b), { all = 1, inEditor = 1 }, "Send is inside that editor")
	same(primaries(b), { "Send" }, "the one primary")
	has(b.text("layer"), "Show tab", "the sheet's Show tab, beside the field")
	-- Needs you across the projects: one inbox, each item's detail acting on its kind
	b.event({ ev = "action", act = "back" })
	showView(b, "needs")
	local function needKinds(): { string }
		local out = {}
		for _, id in rowIds(b) do
			table.insert(out, keyed(b, "item", id).p.icon)
		end
		return out
	end
	local kinds = needKinds()
	for _, k in { "help", "message", "warn", "lock" } do
		yes(table.find(kinds, k), `a {k} item`)
	end
	for _, t in { "Ship it as is?", "Which parser name should I use?", "looks stuck: no activity from its agent for a while", "claim intent left by a crashed loop", "eta", "theta", "e1", "t7" } do
		has(b.text("main"), t, "Needs you")
	end
	b.event({ ev = "select", item = "run rb" })
	has(b.text("main"), "Release only a claim you have proven", "e1's clear steps")
	b.event({ ev = "select", item = "run rt" })
	local alert = 0
	for _, s in strings(b.view().main) do
		alert += if string.find(s, "looks stuck: no activity from its agent for a while", 1, true) then 1 else 0
	end
	yes(alert >= 2 and string.find(fake.text(card(b)), "Quiet one", 1, true) ~= nil, "t7's alert in its card as well as its item")
	-- an agent asking and an issue's question: what they said, as markdown no link forms in
	b.event({ ev = "select", item = "run ra" })
	eq(keyed(b, "editor", "reply").p.text, "", "a9's answer field in Needs you")
	eq(keyed(b, "editor", "reply").p.placeholder, "Answer a9's agent", "it answers the agent")
	local md = nil
	walk(detail(b), function(n)
		md = if n.k == "md" then n else md
	end)
	eq(md.p.text, "Which parser name should I use? See [x]\\(roundhouse://answer/1).", "a9's question, its link inert")
	b.event({ ev = "select", item = "ask /r/epsilon#h3" })
	md = nil
	walk(detail(b), function(n)
		md = if n.k == "md" then n else md
	end)
	eq(md.p.text, "Ship it as is? See [x]\\(roundhouse://answer/1).", "h3's question, its link inert")
	eq(md.p.run, false, "its code runs nothing")
	-- resolved: the blocked run cleared and the alert gone leave the list at the next poll
	w.say(watcher, fx("epsilon resolved"))
	local ids = rowIds(b)
	yes(not table.find(ids, "run rb") and not table.find(ids, "run rt"), "e1 and t7 leave")
	kinds = needKinds()
	same(kinds, { "help", "message" }, "what's left")
end)

case("Carly's loops export cuts a 5000-character question and why to 200 characters", function(w)
	scene(w, { EPS, "/r/eta", "/r/theta" }, "epsilon h4")
	w.load("window")
	w.flush()
	local found = nil
	for _, l in w.exports.loops.fn(w.cx, {}) do
		for _, x in l.needsYou do
			if x.issue == "h4" then
				found = utf8.len(x.question) .. " " .. utf8.len(x.why) .. " " .. string.sub(x.question, 1, 3)
			end
		end
	end
	eq(found, "200 200 qqq", "h4's question and why")
end)
