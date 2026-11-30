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
local function scene(w: any): any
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
	w.say(w.children[1], FIXTURES.rail)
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
	has(fake.text(find(t, "text", "path")), "/r/ralpha", "the path")
	local actions = find(head, "row", "actions")
	has(fake.text(find(actions, "button", "pause")), "Pause", "Pause")
	has(fake.text(find(actions, "button", "stop")), "Stop", "Stop")
	local stats = fake.text(find(page(b), "stats", "stats"))
	for _, s in { "Slots", "Main", "Check", "Run budget" } do
		has(stats, s, "ralpha's stats")
	end
	has(stats, "failing", "its main")
	local tabs = fake.text(find(page(b), "tabs", "nav"))
	for _, s in { "Sessions", "Needs you", "Queue", "Recent", "Feed" } do
		has(tabs, s, "its tabs")
	end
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
	same(values, { "overview", "needs", ALPHA, BETA, CAROL }, "its entries")
	same(labels, { "Overview", "Needs you", "ralpha", "rbeta", "rcarol" }, "their labels")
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

-- ---------------------------------------------------------------- Sessions as agent rows

case("rail: a project's Sessions are agent rows (issue id, role and state badges, title, model, cost and age); an idle slot is a row with no actions", function(w)
	local b = scene(w)
	railPick(b, ALPHA)
	local list = find(page(b), "col", "agents")
	local byName = {}
	for _, a in list.c do
		eq(a.k, "agent", "every row is an agent node")
		byName[a.p.name] = a
	end
	local a1, a2, idle = byName.a1, byName.a2, byName["1 idle"]
	same({ a1.p.task, a1.p.model, a1.p.stats.cost, a1.p.stats.age }, { "Parse the config", "claude-sonnet-5-5:low", 1.5, 720000 }, "a1")
	same(badgeTexts(a1), { "generator", "needs you" }, "a1 waits on you: a state badge")
	same(badgeTexts(a2), { "evaluator" }, "a2 works: its role alone")
	eq(a1.p.key, "run r1", "the key is the row's id")
	eq(a1.p.actions.click, "row=run r1", "click")
	eq(a1.p.actions.dblclick, "open-row=run r1", "double-click")
	eq(a1.p.role, "roundhouse.row", "unselected")
	same({ idle.p.status, idle.p.actions }, { "idle", nil }, "the idle slot")
	has(idle.p.title, "free slot", "its reason")
	eq(find(page(b), "split", "sessions"), nil, "nothing selected: no split")
	yes(find(page(b), "col", "sessions"), "the list alone")
	lacks(b.text("main"), "selected", "no empty-state pane")
	eq(find(page(b), "card", "detail"), nil, "no card")
end)

case("rail: clicking an agent row selects it and stacks its card under the list; a double-click on a running session opens its tab", function(w)
	local b = scene(w)
	railPick(b, ALPHA)
	b.event({ ev = "action", act = "row", value = "run r2" })
	local split = find(page(b), "split", "sessions")
	yes(split, "the split")
	eq(split.p.dir, "col", "stacked")
	same(split.p.sizes, { 0.999, 0.001 }, "sizes")
	same(split.p.min, { "6lines", "16lines" }, "min")
	eq(split.c[1].p.key, "pane", "the list first")
	yes(find(split.c[2], "card", "detail"), "the card under it")
	eq(find(split, "agent", "run r2").p.role, "roundhouse.picked", "the row picked")
	eq(find(split, "agent", "run r1").p.role, "roundhouse.row", "the other one not")
	same(w.events, {}, "a click opens nothing")
	b.event({ ev = "action", act = "open-row", value = "run r2" })
	same(w.events, { { pane = 5, open = "roundhouse://focus/12" } }, "the double-click's open")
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

case("rail: with a project's page shown from the rail, p pauses its loop in its dir, s opens Stop's strip (Esc closes it) and ⇧S opens it with Stop now on ↵", function(w)
	local b = scene(w)
	b.key("escape")
	b.key("down")
	b.key("down")
	eq(shown(b), ALPHA, "ralpha's page")
	b.key("p", "p")
	local pause = w.callsWith("--pause")
	eq(#pause, 1, "one pause")
	same({ table.unpack(pause[1].argv, 1, 3) }, { "/usr/bin/env", "bun", BIN }, "the program")
	same({ table.unpack(pause[1].argv, 4) }, { "--pause" }, "the arguments")
	eq(pause[1].cwd, ALPHA, "ralpha's dir")
	w.reply(pause[1], { status = 0 })
	w.flush()
	b.key("s", "s")
	has(b.text("dock"), "Let them finish", "Stop's strip")
	has(b.text("dock"), "Stop ralpha's loop?", "for ralpha's loop")
	b.key("escape")
	lacks(b.text("dock"), "Let them finish", "closed by Esc")
	b.key("S", "S", { shift = true })
	has(b.text("dock"), "Stop ralpha's loop?", "Stop now's strip")
	eq(find(b.view().dock, "button", "stop-now").p.variant, "primary", "Stop now on ↵")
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
	same(seen, { "sessions", "needs", "queue", "recent", "feed" }, "the tabs in order")
	eq(shown(b), ALPHA, "the rail stays on the project")
end)
