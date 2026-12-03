--!strict
-- The Overview cases on the fake SDK (test/luau/fake-tern.luau): one card per listed project (status chip or state badge,
-- slot meter, main, queue, check with its chart, running sessions as agent rows), the head's split Restart all / Start
-- all / Stop all, the stats strip, collapsing, which card is toned, selection and opening, and each card's menu. Their
-- fixture is cases-overview.fixtures.js (a towerView answer: oalpha runs two sessions with a ready and a blocked run, a
-- recorded check and a failing main with a repair issue; obeta is stopped; ogamma is paused; odelta has a question
-- waiting). Every case name starts with "overview:".
local fake, FIXTURES = ...
local case, eq, same, yes, has, lacks = fake.case, fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local find = fake.find

local BIN = "/plugin/bin/roundhouse"
local ALPHA, BETA, GAMMA, DELTA = "/r/oalpha", "/r/obeta", "/r/ogamma", "/r/odelta"
local PROJECTS = "main.frame.rail.projects"

-- The host half loaded with the four projects listed, a block open in pane 5 and the fixture drawn. Previews of a
-- running loop (--dry-run) are answered with an error; supervise starts a stopped project's loop in a session named
-- after it. The controls' (--pause, --stop, …) are left for the case to reply to.
local function scene(w: any): any
	w.respond(function(call)
		local a = call.argv
		if table.find(a, "--dry-run") then
			return { status = 1, stdout = '{"error":"no preview here"}' }
		elseif a[3] == "supervise" then
			local out, now = {}, 1800000000000 + w.now
			for _, p in fake.jsonDecode(a[5]) do
				local name = string.match(p.dir, "[^/]+$")
				-- bookkeeping()'s answer (src/core.js): a loop running, or one started at once
				table.insert(out, if p.own or p.since then { dir = p.dir, act = "running", keep = {} }
					else { dir = p.dir, act = "start", delay = 0, args = { "run", "--session", name, "--slots", tostring(p.slots) }, set = { since = now, pid = false }, keep = { backoff = 0, quick = 0 }, launch = true })
			end
			return { stdout = fake.jsonEncode({ now = now, projects = out }) }
		end
		return nil
	end)
	-- the three running projects are kept running by this host (so Restart all applies); obeta is stopped
	w.kv.set("projects", { { path = ALPHA, run = true, since = 1800000000000 }, { path = BETA }, { path = GAMMA, run = true, since = 1800000000000 }, { path = DELTA, run = true, since = 1800000000000 } })
	w.load("window")
	w.load("host")
	local b = w.open(5)
	w.flush() -- the watcher starts on the next tick
	w.say(w.children[1], FIXTURES.overview)
	w.flush()
	return b
end

local function page(b: any): any
	return find(b.view().main, "col", "page")
end

local function card(b: any, dir: string): any
	return find(page(b), "card", "project " .. dir)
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

-- The first node in `n` with key `key`, of any kind.
local function keyed(n: any, key: string): any
	local hit = nil
	walk(n, function(x)
		if hit == nil and type(x.p) == "table" and x.p.key == key then
			hit = x
		end
	end)
	return hit
end

-- A text node's words: its spans joined.
local function line(n: any): string
	local out = {}
	for _, s in n.p.spans do
		table.insert(out, s.t)
	end
	return table.concat(out)
end

local function badgeTexts(a: any): { string }
	local out = {}
	for _, x in a.p.badges or {} do
		table.insert(out, x.text)
	end
	return out
end

-- The rail's selected project entry, as its dir, or "overview" while the Overview shows.
local function shown(b: any): string?
	local rail = find(b.view().main, "col", "rail")
	local places = find(rail, "list", "places")
	if places.p.selected then
		return "overview"
	end
	local list = find(rail, "list", "projects")
	return if list.p.selected then string.sub(list.p.selected, #PROJECTS + 2) else nil
end

-- The cards' keys in order, the selected one's.
local function selected(b: any): string?
	local hit = nil
	for _, c in find(page(b), "col", "cards").c do
		if c.p.selected then
			hit = c.p.key
		end
	end
	return hit
end

-- ---- the head and the stats strip

case("overview: the head names Overview with the project count (freshness is the status bar's while fresh); Restart all is the split's button, Start all and Stop all its menu's items, then Add project", function(w)
	local b = scene(w)
	local head = find(page(b), "row", "head")
	local title = fake.text(head.c[1])
	for _, s in { "Overview", "4 projects · 3 loops running" } do
		has(title, s, "the head's title")
	end
	lacks(title, "updated", "the head's title while fresh")
	has(b.text("dock"), "updated just now", "the status bar says it")
	local all = find(head, "buttons", "all")
	eq(all.p.variant, "split", "the split")
	local restart = find(all, "button", "all-restart")
	has(fake.text(restart), "Restart all", "its button")
	eq(restart.p.actions.click, "all=restart", "its click")
	local more = find(all, "menu", "more")
	same({ more.p.items[1].id, more.p.items[1].label, more.p.items[1].disabled }, { "start", "Start all", nil }, "Start all: obeta is stopped")
	same({ more.p.items[2].id, more.p.items[2].label, more.p.items[2].disabled }, { "stop-all", "Stop all", nil }, "Stop all: three run")
	has(fake.text(find(head, "button", "add-project")), "Add project", "Add project")
	eq(find(head, "button", "all-start"), nil, "no Start all button")
	eq(find(head, "button", "all-stop"), nil, "no Stop all button")
end)

case("overview: the stats strip has Busy, Needs you with its breakdown, Main naming the failing project with its repair issue, and Spent today", function(w)
	local b = scene(w)
	local items = find(page(b), "stats", "stats").p.items
	eq(#items, 4, "four tiles")
	same({ items[1].label, items[1].value, items[1].sub }, { "Busy", "2/6", "3 loops running" }, "Busy")
	same({ items[2].label, items[2].value, items[2].sub, items[2].tone }, { "Needs you", "3", "1 question · 1 agent ask · 1 blocked run", "pending" }, "Needs you")
	same({ items[3].label, items[3].value, items[3].sub, items[3].tone }, { "Main", "1 failing", "oalpha · repair fix1", "error" }, "Main")
	same({ items[4].label, items[4].value, items[4].sub }, { "Spent today", "$3.00", "2 sessions" }, "Spent today")
end)

-- ---- the cards

case("overview: one card per listed project, in order, each with its name and path", function(w)
	local b = scene(w)
	local cards = find(page(b), "col", "cards")
	eq(cards.p.drag, "reorder", "the cards reorder by drag")
	local keys = {}
	for _, c in cards.c do
		eq(c.k, "card", "every child is a card")
		table.insert(keys, c.p.key)
	end
	same(keys, { "project " .. ALPHA, "project " .. BETA, "project " .. GAMMA, "project " .. DELTA }, "the cards")
	has(fake.text(card(b, ALPHA)), "oalpha", "the name")
	same(card(b, ALPHA).p.meta, { { s = "path", t = ALPHA } }, "the path")
end)

case("overview: a running project's card has its status chip, slot meter, main, queue and check with the chart of its series", function(w)
	local b = scene(w)
	local c = card(b, ALPHA)
	same({ c.p.status, c.p.collapsible, c.p.collapsed }, { "running", true, false }, "the card")
	local summary = find(c, "row", "summary")
	eq(summary.p.actions.click, "open=" .. ALPHA, "the summary opens the page")
	local meter = find(summary, "meter", "slots")
	same({ meter.p.style, meter.p.steps, meter.p.value, meter.p.label }, { "blocks", 3, 2 / 3, "2/3 busy" }, "the slot meter")
	same({ line(summary.c[2]), line(summary.c[3]), line(summary.c[4]) }, { "main failing", "queue 1", "check 2m00s" }, "main, queue and check")
	local chart = find(summary, "chart", "check-times")
	yes(chart, "the check's chart")
	same({ chart.p.kind, chart.p.token }, { "spark", "success" }, "a spark in the check's tone")
	local values = {}
	for _, pt in chart.p.series do
		table.insert(values, pt.value)
	end
	same(values, { 100000, 120000, 140000, 120000 }, "the series")
end)

case("overview: a running project's card lists its running sessions as the agent rows its Sessions page has, then a placeholder for each free slot", function(w)
	local b = scene(w)
	local agents = find(card(b, ALPHA), "col", "agents")
	eq(#agents.c, 3, "the two running sessions and alpha's one free slot")
	same({ agents.c[3].p.key, agents.c[3].p.name, agents.c[3].p.status, agents.c[3].p.actions }, { "idle /r/oalpha 1", "idle", "idle", nil }, "the free slot is a placeholder with no click")
	local a1, a2 = agents.c[1], agents.c[2]
	same({ a1.k, a1.p.key, a1.p.name, a1.p.task, a1.p.model, a1.p.stats.cost, a1.p.stats.age, a1.p.status }, { "agent", "run r1", "a1", "Parse the config", "claude-sonnet-5-5:low", 1.5, 720000, "pending" }, "a1")
	same(badgeTexts(a1), { "generator", "needs you" }, "a1 waits on you")
	same(badgeTexts(a2), { "evaluator" }, "a2 works")
	same({ a1.p.actions.click, a1.p.actions.dblclick }, { "go-row=run r1", "open-row=run r1" }, "a1's clicks")
	-- the same props as its Sessions page
	b.event({ ev = "select", id = PROJECTS, item = PROJECTS .. "." .. ALPHA })
	local own
	for _, r in fake.sessionRows(find(page(b), "col", "agents")) do
		own = if r.id == "run r1" then r else own
	end
	same({ own.p.name, own.p.task, own.p.model, own.p.stats, own.p.status, badgeTexts(own) }, { a1.p.name, a1.p.task, a1.p.model, a1.p.stats, a1.p.status, badgeTexts(a1) }, "a1 on its page")
end)

case("overview: a project with nothing running is drawn with its main, queue and check and a placeholder per free slot; a paused one says paused and an idle one needs-you count", function(w)
	local b = scene(w)
	local g = card(b, GAMMA)
	eq(g.p.status, nil, "paused: no chip")
	same({ find(g, "badge", "state").p.text, find(g, "badge", "state").p.tone }, { "paused", "warning" }, "paused: the state badge")
	eq(g.p.collapsed, false, "a paused loop's card is open")
	local gs = find(g, "row", "summary")
	same({ line(gs.c[2]), line(gs.c[3]), line(gs.c[4]) }, { "main ok", "queue 0", "check 2m00s" }, "ogamma's summary")
	local free = find(g, "col", "agents")
	same({ #free.c, free.c[1].p.key, free.c[2].p.key, free.c[1].p.task, free.c[2].p.task }, { 2, "idle /r/ogamma 1", "idle /r/ogamma 2", "paused", "paused" }, "ogamma's two free slots, both paused")
	local d = card(b, DELTA)
	same({ d.p.status, d.p.tone }, { "running", nil }, "odelta")
	same({ find(d, "badge", "needs").p.text, find(d, "badge", "needs").p.tone }, { "1 needs you", "warning" }, "a question waits: the needs badge")
end)

case("overview: a stopped, set-up project's card is collapsed with Start in its head and no body figures", function(w)
	local b = scene(w)
	local c = card(b, BETA)
	same({ c.p.collapsible, c.p.collapsed, c.p.status }, { true, true, nil }, "the card")
	local start = find(find(c, "row", "end"), "button", "start")
	has(fake.text(start), "Start", "Start in the end row")
	eq(start.p.actions.click, "start=" .. BETA, "Start's click")
	eq(find(c, "meter", "slots"), nil, "no slot meter")
	eq(find(c, "col", "agents"), nil, "no sessions")
	local t = fake.text(c)
	lacks(t, "queue", "no queue figure")
	lacks(t, "check ", "no check figure")
end)

case("overview: every card is collapsible (Tern draws the caret); only the project with no loop and no session starts collapsed", function(w)
	local b = scene(w)
	for dir, collapsed in { [ALPHA] = false, [BETA] = true, [GAMMA] = false, [DELTA] = false } do
		same({ card(b, dir).p.collapsible, card(b, dir).p.collapsed }, { true, collapsed }, `{dir}`)
	end
end)

-- ---- Start all and Stop all in the split's menu

case("overview: Start all in the split's menu starts each stopped project (obeta, with 2 slots) and then stays disabled", function(w)
	local b = scene(w)
	b.choose("main", "start")
	w.flush()
	eq(#w.children, 2, "processes: the watcher and one loop")
	eq(w.children[2].cwd, BETA, "the loop's directory")
	same({ table.unpack(w.children[2].argv, 3) }, { "run", "--session", "obeta", "--slots", "2" }, "its command")
end)

case("overview: Stop all in the split's menu opens Stop all's modal in the layer; Cancel runs nothing and Let them finish runs --stop in every running loop", function(w)
	local b = scene(w)
	b.choose("main", "stop-all")
	local dock = b.text("layer")
	for _, t in { "Stop 3 loops?", "Cancel", "Let them finish", "Stop now" } do
		has(dock, t, "Stop all's modal")
	end
	b.press("layer", "cancel")
	lacks(b.text("layer"), "Stop 3 loops?", "the layer after Cancel")
	eq(#w.callsWith("--stop"), 0, "runs while only asking")
	b.choose("main", "stop-all")
	b.press("layer", "stop")
	eq(#w.callsWith("--stop"), 3, "one --stop per running loop")
	local dirs = {}
	for _, c in w.callsWith("--stop") do
		table.insert(dirs, c.cwd)
		same({ table.unpack(c.argv, 3) }, { "--stop" }, "the command")
	end
	table.sort(dirs)
	same(dirs, { ALPHA, DELTA, GAMMA }, "the running loops")
	for _, c in w.callsWith("--stop") do
		w.reply(c, { status = 0 })
	end
	w.flush()
end)

-- ---- tone

case("overview: the failing project's card is toned error and the Main tile names it with its repair issue; the other cards are untoned", function(w)
	local b = scene(w)
	eq(card(b, ALPHA).p.tone, "error", "oalpha")
	for _, dir in { BETA, GAMMA, DELTA } do
		eq(card(b, dir).p.tone, nil, `{dir} is untoned`)
	end
	local main = find(page(b), "stats", "stats").p.items[3]
	same({ main.value, main.sub, main.tone }, { "1 failing", "oalpha · repair fix1", "error" }, "the Main tile")
end)

-- ---- selection and opening

case("overview: a click on a card's summary opens that project's page", function(w)
	local b = scene(w)
	eq(shown(b), "overview", "the Overview shows first")
	b.click(find(card(b, GAMMA), "row", "summary").p.actions.click)
	eq(shown(b), GAMMA, "ogamma's page")
end)

case("overview: a click on a session's agent row opens its project's page with that row selected", function(w)
	local b = scene(w)
	b.click(find(card(b, ALPHA), "agent", "run r2").p.actions.click)
	eq(shown(b), ALPHA, "oalpha's page")
	local roles = {}
	for _, r in fake.sessionRows(page(b)) do
		roles[r.id] = r.p.role
	end
	eq(roles["run r2"], "roundhouse.picked", "the row picked")
	eq(roles["run r1"], "roundhouse.row", "the other not")
end)

case("overview: a card's menu Open opens that project's page", function(w)
	local b = scene(w)
	b.choose("main", "open", "project " .. DELTA)
	eq(shown(b), DELTA, "odelta's page")
end)

case("overview: ↑ and ↓ select cards and ↵ opens the selected one's page", function(w)
	local b = scene(w)
	eq(selected(b), nil, "nothing selected at first")
	b.key("down")
	eq(selected(b), "project " .. ALPHA, "↓ selects the first card")
	b.key("down")
	eq(selected(b), "project " .. BETA, "↓ the next")
	b.key("down")
	b.key("up")
	eq(selected(b), "project " .. BETA, "↑ steps back")
	eq(shown(b), "overview", "still the Overview")
	yes(b.key("enter"), "↵")
	eq(shown(b), BETA, "obeta's page")
end)

-- ---- a card's menu

case("overview: a card's menu Pause runs roundhouse --pause in that project", function(w)
	local b = scene(w)
	local menu = find(card(b, DELTA), "menu", "loop-menu " .. DELTA)
	eq(menu.p.items[1].id, "pause", "Pause first")
	b.choose("main", "pause", "project " .. DELTA)
	local runs = w.callsWith("--pause")
	eq(#runs, 1, "runs of --pause")
	eq(runs[1].cwd, DELTA, "its directory")
	same({ table.unpack(runs[1].argv, 2) }, { BIN, "--pause" }, "its command")
	w.reply(runs[1], { status = 0 })
	w.flush()
	eq(#w.callsWith("--pause"), 1, "no other loop paused")
end)

case("overview: a card's menu Stop opens Stop's modal in the layer and Cancel runs nothing", function(w)
	local b = scene(w)
	b.choose("main", "stop", "project " .. ALPHA)
	local dock = b.text("layer")
	for _, t in { "Stop oalpha's loop?", "a1 (generator)", "a2 (evaluator)", "Cancel", "Let them finish", "Stop now" } do
		has(dock, t, "Stop's modal")
	end
	b.press("layer", "cancel")
	lacks(b.text("layer"), "Stop oalpha's loop?", "the layer after Cancel")
	eq(#w.callsWith("--stop"), 0, "runs")
end)

case("overview: a card's menu Slots… opens the Slots panel in that card only and Esc closes it", function(w)
	local b = scene(w)
	eq(keyed(card(b, DELTA), "live-slots " .. DELTA), nil, "closed at first")
	b.choose("main", "slots", "project " .. DELTA)
	w.flush()
	yes(keyed(card(b, DELTA), "live-slots " .. DELTA), "the panel in odelta's card")
	eq(keyed(card(b, ALPHA), "live-slots " .. ALPHA), nil, "none in oalpha's")
	yes(find(card(b, DELTA), "button", "live-close"), "its Close")
	yes(b.key("escape"), "Esc")
	eq(keyed(card(b, DELTA), "live-slots " .. DELTA), nil, "the panel after Esc")
end)
