--!strict
-- The find cases on the fake SDK (test/tern/fake-tern.luau): tern/window/main.luau's Roundhouse: Find… (its picker over towerView's
-- find, each choice and what the block does with it, with the block open already or opened by it), the roundhouse://issue
-- route, and the command lenses (tern/host/lens.luau) with the commands plugin.toml lets them claim. An issue ends in the
-- Project block: the dashboard block asks the window for roundhouse://project/<dir>/issue/<id>. Their fixtures are
-- test/tern/window/find.fixtures.js (towerView answers, the manifest's claims). Every case name starts with "find:".
local fake, FIXTURES = ...
local case, eq, same, yes = fake.case, fake.eq, fake.same, fake.yes
local decode = fake.jsonDecode

-- The host half with alpha and beta listed, a block in pane 5 answered with fixture, then the window half. shown: the
-- block sits in tab 1 of the current Tern session (else it has no tab: Find… opens a block of its own). alpha's
-- session g1 runs in pane 7, tab 2 of the session "loops".
local function scene(w: any, fixture: string, shown: boolean): any
	w.respond(function(call)
		if call.argv[3] == "issue" then
			return { status = 1, stderr = "no detail here" } -- the sheet's read: these cases look at where the block went
		end
		return if table.find(call.argv, "--dry-run") then { status = 1, stdout = '{"error":"no preview here"}' } else nil
	end)
	w.kv.set("projects", { { path = "/r/alpha" }, { path = "/r/beta" } })
	w.load("host")
	local b = w.open(5)
	w.flush()
	w.say(w.children[1], FIXTURES[fixture])
	w.load("window")
	w.flush()
	w.sessionList = { { id = 1, name = "Default", current = true, tabs = if shown then { 1 } else {} }, { id = 2, name = "loops", current = false, tabs = { 2 } } }
	w.tabOf = if shown then { [5] = 1, [7] = 2 } else { [7] = 2 }
	w.focused = 9
	return b
end

-- Runs Find… and returns its picker's request.
local function find(w: any): any
	local before = #w.picks
	w.commands.find.run(w.cx)
	eq(#w.picks, before + 1, "Find… asks with a picker")
	return w.picks[#w.picks]
end

-- Chooses the picker's item whose label is label.
local function choose(w: any, pick: any, label: string)
	for _, item in pick.opts.items do
		if item.label == label then
			pick.cb(item, nil, w.cx)
			return
		end
	end
	error(`no item {label}`)
end

-- The events the window sent since n, handed to the block as Tern would.
local function deliver(b: any, w: any, from: number)
	for i = from + 1, #w.events do
		if w.events[i].ev then
			b.event(w.events[i].ev)
		end
	end
end

local function toasts(w: any): { string }
	local out = {}
	for _, t in w.toasts do
		table.insert(out, `{t.level}: {t.text}` .. (if t.sub then ` | {t.sub}` else ""))
	end
	return out
end

-- What the block asked its host to open (cx:open) since the n-th event.
local function opens(w: any, from: number): { string }
	local out = {}
	for i = from + 1, #w.events do
		if w.events[i].open then
			table.insert(out, w.events[i].open)
		end
	end
	return out
end

case("find: Find… lists every project, its running session, its queue in pick order and its held issues with why, grouped by project; the same id in two projects is two rows", function(w)
	scene(w, "find-two", true)
	eq(w.commands.find.title, "Roundhouse: Find…", "its title")
	same(w.commands.find.keys, { "ctrl+alt+shift+f" }, "its key")
	local rows = {}
	for _, i in find(w).opts.items do
		table.insert(rows, `{i.group} | {i.label} | {i.detail}`)
	end
	same(rows, {
		"alpha | alpha | 1/2 · running",
		"alpha | g1 Fix the widget | alpha · generator · working",
		"alpha | top Top task | alpha · #1 in queue",
		"alpha | low Low task | alpha · #2 in queue",
		"alpha | blk Blocked work | alpha · held: blocked by top",
		"beta | beta | 0/2 · running",
		"beta | top Beta's top | beta · #1 in queue",
	}, "the rows")
end)

case("find: choosing an issue with the block open sends it the issue, and the block opens that project's Project block on it: beta's top, not alpha's", function(w)
	local b = scene(w, "find-two", true)
	local n = #w.events
	choose(w, find(w), "top Beta's top")
	same(w.events[#w.events], { pane = 5, ev = { ev = "action", act = "issue", value = '{"id":"top","path":"/r/beta"}' } }, "the event")
	eq(#w.newBlocks, 0, "no block opened")
	eq(w.focused, 5, "the block shown")
	deliver(b, w, n)
	same(opens(w, n), { "roundhouse://project/%2Fr%2Fbeta/issue/top" }, "beta's Project block on its top")
	choose(w, find(w), "blk Blocked work")
	deliver(b, w, n + 1)
	same(opens(w, n), { "roundhouse://project/%2Fr%2Fbeta/issue/top", "roundhouse://project/%2Fr%2Falpha/issue/blk" }, "a held issue of alpha's")
	eq(#w.toasts, 0, "no toast")
end)

case("find: choosing an issue with no block shown opens one with { issue, dir, id }, which opens the Project block on it once its first answer is in, and not again on a reload", function(w)
	scene(w, "find-two", false)
	choose(w, find(w), "top Top task")
	same(w.newBlocks, { { kind = "roundhouse.loops", args = { "issue", "/r/alpha", "top" }, how = "beside" } }, "the block it opens")
	local n = #w.events
	local b = w.open(8, w.newBlocks[1].args)
	w.flush()
	same(opens(w, n), { "roundhouse://project/%2Fr%2Falpha/issue/top" }, "the answer is in already: the Project block on alpha's top at once")
	w.say(w.children[#w.children], FIXTURES["find-two"])
	eq(#opens(w, n), 1, "once")
	b.event({ ev = "action", act = "back" })
	local saved = decode(fake.jsonEncode(w.blockDefs.loops.save(b.state)))
	local again = w.open(9, w.newBlocks[1].args, saved)
	w.flush()
	w.say(w.children[#w.children], FIXTURES["find-two"])
	eq(again.mount.model.nav.entry, "overview", "a reload opens no issue")
	eq(again.mount.model.go, nil, "and goes nowhere")
	eq(#opens(w, n), 1, "and opens no block")
end)

case("find: choosing a session shows its own tab, switching Tern session; choosing a project reveals its row in the block", function(w)
	local b = scene(w, "find-two", true)
	choose(w, find(w), "g1 Fix the widget")
	eq(w.focused, 7, "the session's tab")
	eq(w.sessionList[2].current, true, "in its Tern session")
	local n = #w.events
	choose(w, find(w), "beta")
	same(w.events[#w.events].ev, { ev = "action", act = "project", value = "/r/beta" }, "the project's event")
	deliver(b, w, n)
	same({ b.mount.model.nav.entry, b.mount.model.go.entry, #opens(w, n) }, { "/r/beta", "/r/beta", 0 }, "beta's row, no block opened")
end)

case("find: a choice gone since the picker opened says so: a row the tower no longer lists, a session this window has no tab for, an issue the block no longer lists", function(w)
	local b = scene(w, "find-two", true)
	-- the row is gone from kv by the time it's chosen (the tower answered without it)
	local pick = find(w)
	local tower = w.kv.get("tower")
	local kept = {}
	for _, r in tower.find do
		if r.label ~= "low Low task" then
			table.insert(kept, r)
		end
	end
	tower.find = kept
	w.kv.set("tower", tower)
	choose(w, pick, "low Low task")
	-- no tab for it here, while the tower still lists it running: it's in another window, not gone
	w.tabOf[7] = nil
	choose(w, find(w), "g1 Fix the widget")
	-- the block's answer lost alpha's top before the event reached it
	local n = #w.events
	choose(w, find(w), "top Top task")
	w.say(w.children[1], FIXTURES["find-notop"])
	deliver(b, w, n)
	same(toasts(w), { "info: That's no longer listed | low Low task", "info: That session isn't in this window | It still runs: show it from the Tern window that has it", "info: That issue is no longer listed | top" }, "the toasts")
	eq(#w.moved, 0, "nothing moved into this window for it")
	same(opens(w, n), { "roundhouse://project/%2Fr%2Falpha" }, "alpha's Project block, nothing selected")
end)

case("find: dismissing the picker does nothing; with nothing listed Find… toasts instead of an empty picker", function(w)
	scene(w, "find-two", true)
	local events = #w.events
	local pick = find(w)
	pick.cb(nil, nil, w.cx)
	same({ #w.events - events, #w.newBlocks, #w.toasts, w.focused }, { 0, 0, 0, 9 }, "nothing happened")
	w.say(w.children[1], FIXTURES["find-none"])
	w.commands.find.run(w.cx)
	eq(#w.picks, 1, "no picker")
	same(toasts(w), { "info: Nothing to find | No Roundhouse project is listed yet" }, "the toast")
end)

case("find: a project with more than 50 sessions and issues lists its first 50, then a more row that opens its Project block alone", function(w)
	local b = scene(w, "find-many", true)
	local items = find(w).opts.items
	same({ #items, items[2].label, items[51].label, items[52].label, items[52].detail }, { 52, "m1 Many 1", "m50 Many 50", "10 more in many", "opens its Issues tab" }, "the rows")
	local n = #w.events
	choose(w, w.picks[1], "10 more in many")
	same(decode(w.events[#w.events].ev.value), { path = "/r/many" }, "no issue named")
	deliver(b, w, n)
	same(opens(w, n), { "roundhouse://project/%2Fr%2Fmany" }, "its Project block")
end)

-- ---------------------------------------------------------------- the lenses

-- A lens capture of `line` in cwd: { state, cx (its opened URLs and toasts), view() }, fed `lines`, finished with status
-- when given.
local function capture(w: any, id: string, line: string, cwd: string?, lines: { string }, status: number?): any
	local def = w.lensDefs[id]
	yes(def, `no lens {id}`)
	local words = string.split(line, " ")
	local cap: any = { opened = {}, toasts = {} }
	cap.cx = {
		open = function(_self: any, target: string)
			table.insert(cap.opened, target)
		end,
		toast = function(_self: any, level: string, text: string)
			table.insert(cap.toasts, `{level}: {text}`)
		end,
	}
	cap.state = def.open({ line = line, typed = line, cwd = cwd, program = words[1], args = { table.unpack(words, 2) } }, cap.cx)
	for _, t in lines do
		def.line(cap.state, { text = t, links = {} })
	end
	if status then
		def.finish(cap.state, status)
	end
	cap.view = function(): any
		return def.view(cap.state)
	end
	cap.event = function(ev: any)
		def.event(cap.state, ev, cap.cx)
	end
	return cap
end

local function tableOf(node: any): any
	for _, c in node.c do
		if c.k == "table" then
			return c
		end
	end
	return nil
end

local function cellText(c: any): string
	if type(c) == "string" then
		return c
	end
	local out = {}
	for _, s in c do
		table.insert(out, s.t)
	end
	return table.concat(out)
end

local function rowTexts(t: any): { string }
	local out = {}
	for _, r in t.p.rows do
		local cells = {}
		for _, c in r.cells do
			table.insert(cells, cellText(c))
		end
		table.insert(out, `{r.id} | {table.concat(cells, " | ")}`)
	end
	return out
end

local QUEUE = '{"ready":[{"role":"generator","id":"top","title":"Top task","priority":0},{"role":"evaluator","id":"low","title":"Low task","priority":3}],'
	.. '"notReady":[{"id":"blk","title":"Blocked work","priority":1,"why":"blocked by top"}]}'

case("find: plugin.toml's lenses claim only `roundhouse next --queue` and `roundhouse waiting`, each defined by the host; run, claims and every other command stay plain", function(w)
	w.load("host")
	local ids = decode(FIXTURES["lens-ids"])
	same(ids, { "queue", "waiting" }, "the manifest's lenses")
	for _, id in ids do
		yes(w.lensDefs[id], `lens {id} defined`)
	end
	same(decode(FIXTURES["lens-claims"]), {
		["roundhouse next --queue"] = "queue",
		["roundhouse waiting"] = "waiting",
		["roundhouse next"] = "none",
		["roundhouse next --claim"] = "none",
		["roundhouse next --queue --claim"] = "none",
		["roundhouse next --claim --role generator"] = "none",
		["roundhouse run --session x"] = "none",
		["roundhouse status"] = "none",
		["roundhouse status --json"] = "none",
		["roundhouse reply ab -m hi"] = "none",
		["roundhouse --stop"] = "none",
		["roundhouse approve ab"] = "none",
		["roundhouse merge b --verified s"] = "none",
		["roundhouse waiting --json"] = "none",
		["kata list"] = "none",
	}, "what each command line gets")
end)

case("find: the queue lens shows the picks in order with their role, then the held issues with why; a row opens roundhouse://issue for the shell's folder, which opens it in the Project block", function(w)
	local b = scene(w, "find-two", true)
	local cap = capture(w, "queue", "roundhouse next --queue", "/r/alpha/src dir", { string.sub(QUEUE, 1, 60), string.sub(QUEUE, 61) })
	same(cap.view().c[1].p.spans[1].t, "Reading…", "while it runs")
	w.lensDefs.queue.finish(cap.state, 0)
	local t = tableOf(cap.view())
	same(rowTexts(t), { "i:top | 1 | top | Top task | generator", "i:low | 2 | low | Low task | evaluator", "i:blk |  | blk | Blocked work | held: blocked by top" }, "the rows")
	eq(t.p.selectable, true, "rows take clicks")
	cap.event({ ev = "select", id = "t", item = "i:blk" })
	same(cap.opened, { "roundhouse://issue/%2Fr%2Falpha%2Fsrc%20dir/blk" }, "the link it opens")
	local n = #w.events
	same(w.link({ url = cap.opened[1], pane = 3 }, w.cx), { handled = true }, "the window claims it")
	deliver(b, w, n)
	same(opens(w, n), { "roundhouse://project/%2Fr%2Falpha/issue/blk" }, "alpha's Project block on blk (its folder under alpha's checkout)")
end)

case("find: the waiting lens lists each issue with its title and why; a failed command or output that isn't its JSON keeps the raw output; no folder, no links", function(w)
	w.load("host")
	local waiting = '[{"id":"q1","title":"Pick a name","why":"which\\nname?","question":null},{"id":"q2","title":"Tidy","why":null,"question":{"body":"ok to drop it?"}}]'
	local cap = capture(w, "waiting", "roundhouse waiting", "/r/alpha", { waiting }, 0)
	same(rowTexts(tableOf(cap.view())), { "i:q1 | q1 | Pick a name | which name?", "i:q2 | q2 | Tidy | ok to drop it?" }, "the rows")
	eq(capture(w, "waiting", "roundhouse waiting", "/r/alpha", { "kata: not a kata project" }, 1).view(), nil, "a failure: raw")
	eq(capture(w, "queue", "roundhouse next --queue", "/r/alpha", { "[]" }, 0).view(), nil, "not the queue's shape: raw")
	eq(capture(w, "queue", "roundhouse next --queue", "/r/alpha", { "{" }, 0).view(), nil, "not JSON: raw")
	local empty = capture(w, "waiting", "roundhouse waiting", "/r/alpha", { "[]" }, 0)
	same({ #tableOf(empty.view()).p.rows, tableOf(empty.view()).p.empty[1].t }, { 0, "Nothing waits on you" }, "nothing waiting")
	local nowhere = capture(w, "queue", "roundhouse next --queue", nil, { QUEUE }, 0)
	eq(tableOf(nowhere.view()).p.selectable, false, "no folder: rows take no clicks")
	nowhere.event({ ev = "select", item = "i:top" })
	same(nowhere.opened, {}, "and open nothing")
end)

case("find: the queue lens draws at most 200 rows, then Tern's overflow line with how many more", function(w)
	w.load("host")
	local held = {}
	for n = 1, 250 do
		table.insert(held, `\{"id":"h{n}","title":"Held {n}","why":"someday"\}`)
	end
	local cap = capture(w, "queue", "roundhouse next --queue", "/r/alpha", { `\{"ready":[],"notReady":[{table.concat(held, ",")}]\}` }, 0)
	local v = cap.view()
	eq(#tableOf(v).p.rows, 200, "rows drawn")
	same(v.c[#v.c], { k = "overflow", p = { hidden = 50 } }, "the overflow line")
end)
