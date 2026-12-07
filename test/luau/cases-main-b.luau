--!strict
-- The plugin's decisions that test/tern-plugin.test.js used to show on a real Tern, on the fake SDK
-- (test/luau/fake-tern.luau): reload restore, the status line, Add project, Set up, Remove, Stop's strip, the
-- block's modes, p/s/⇧S, what a poll drops, Needs you groups, the head row and inspector, the columns the tables
-- declare, a check waiting for the verification lock, the watcher's idle updates. FIXTURES (cases-main-b.fixtures.js)
-- are real towerView answers.
local fake, FIXTURES = ...
local case, eq, same, yes, has, lacks = fake.case, fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local decode, encode, find = fake.jsonDecode, fake.jsonEncode, fake.find

local PLUGIN = "/plugin"

-- The watcher's answer for its latest input line: the fixture with that line's `at`, which `tower --watch` echoes (a
-- sent reply stays hidden until an answer to a later line). No line yet: the answer to the inputs it started with.
local function answer(w: any, watcher: any, fixture: string)
	local text = FIXTURES[fixture]
	yes(text, `no fixture {fixture}`)
	local n = #watcher.writes
	local at = if n > 0 then decode(watcher.writes[n]).at else 0
	if at > 0 then
		text = string.sub(text, 1, -2) .. `,"at":{at}}`
	end
	w.say(watcher, text)
	w.flush()
end

-- The host half with `projects` listed and a block open in pane 5, its watcher started; answers `fixture` if given.
-- A running loop's preview (`roundhouse --dry-run --json`) answers that it can't: these cases aren't about it.
local function scene(w: any, projects: { string }, fixture: string?): (any, any)
	w.respond(function(call)
		return if table.find(call.argv, "--dry-run") then { status = 1, stdout = '{"error":"no preview here"}' } else nil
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
	w.flush()
	local watcher = w.children[1]
	if fixture then
		answer(w, watcher, fixture)
	end
	return b, watcher
end

-- A plugin reload, as an edit to the package makes one: the block's save goes through JSON as Tern keeps it, the host
-- half unloads (its watcher stops) and loads afresh, the block opens again from what it saved. kv stays. Returns the
-- new block and its watcher, which has answered nothing yet.
local function reload(w: any, b: any): (any, any, any)
	local saved = decode(encode(w.blockDefs.loops.save(b.state)))
	w.fire("unload")
	w.load("host")
	local nb = w.open(5, nil, saved)
	w.flush()
	return nb, w.children[#w.children], saved
end

local function args(call: any): { string }
	return { table.unpack(call.argv, 3) }
end

-- Every node of `kind` under root, in tree order.
local function nodes(root: any, kind: string): { any }
	local out = {}
	local function walk(n: any)
		if type(n) ~= "table" then
			return
		end
		if n.k == kind then
			table.insert(out, n)
		end
		for _, c in (if type(n.c) == "table" then n.c else {}) do
			walk(c)
		end
	end
	walk(root)
	return out
end

-- The text of every span in `tone` under main, in tree order.
local function tonedTexts(b: any, tone: string): { string }
	local out = {}
	for _, n in nodes(b.view().main, "text") do
		local spans = n.p.spans
		for _, s in (if spans.t then { spans } else spans) do
			if s.s == tone then
				table.insert(out, s.t)
			end
		end
	end
	return out
end

local function main(b: any): string
	return b.text("main")
end

-- The page beside the rail: what main held before the rail, so reads of rules, tables and tabs don't see the rail's.
local function page(b: any): any
	return find(b.view().main, "col", "page")
end
local function home(b: any)
	b.event({ ev = "select", id = "main.frame.rail.places", item = "main.frame.rail.places.overview" })
end

local function typeText(b: any, s: string)
	b.key(s, s)
end

local function open(b: any, dir: string)
	b.event({ ev = "action", act = "open", value = dir })
end
local function nav(b: any, item: string)
	b.event({ ev = "select", id = "main.frame.page.nav", item = item })
end
local function pick(b: any, id: string)
	b.event({ ev = "select", item = id })
end

-- A tab's label and count as the strip draws them, "Sessions 1".
local function tabCount(b: any, id: string): string
	local tabs = find(b.view().main, "tabs", "nav")
	yes(tabs, "no tabs strip")
	for _, it in tabs.p.items do
		if it.id == id then
			return (string.gsub(it.label[1].t, "%s+$", "")) .. " " .. it.label[2].t
		end
	end
	return `no tab {id}`
end

local function activeTab(b: any): string
	return find(b.view().main, "tabs", "nav").p.active
end

-- The reply field's draft and caret, or nil with no field.
local function editor(b: any): any
	return find(b.view().main, "editor", "reply") or find(b.view().main, "editor", "answer")
end
local function draft(b: any): string?
	local e = editor(b)
	return if e then e.p.text else nil
end

local function lastToast(w: any): any
	return w.toasts[#w.toasts]
end

local function press(w: any, mods: any, b: any)
	w.blockDefs.loops.key(b.state, mods, b.cx)
end
-- ⌘↵ in a field.
local function send(w: any, b: any)
	press(w, { name = "enter", meta = true, ctrl = false, alt = false, shift = false }, b)
end

local function count(haystack: string, needle: string): number
	local n, from = 0, 1
	while true do
		local at = string.find(haystack, needle, from, true)
		if not at then
			return n
		end
		n += 1
		from = at + #needle
	end
end

local function before(haystack: string, a: string, b: string, what: string)
	local x, y = string.find(haystack, a, 1, true), string.find(haystack, b, 1, true)
	yes(x and y and x < y, `{what}: expected {a} before {b} in {haystack}`)
end

-- ---- the block keeps what the user left across a plugin reload

local TAU = "/r/tau"
local T1, T2 = "ask /r/tau#t1", "ask /r/tau#t2"

case("main-b: a plugin reload restores drafts with their carets, the mode and the view; a sent reply, or a row or project that's gone, isn't restored", function(w)
	local b, watcher = scene(w, { TAU, "/r/upsilon" }, "mainb-reload-both")
	open(b, TAU)
	nav(b, "needs")
	for _, t in { "Name the t1 thing", "Name the t2 thing", "Which colour?" } do
		has(main(b), t, "tau's Needs you")
	end

	-- t2: a reply field, its draft, sent with ⌘↵ (roundhouse reply in tau's repo); the draft goes, the row stays hidden
	pick(b, T2)
	has(main(b), "Reply to t2", "t2's reply field")
	eq(draft(b), "", "t2's new field")
	typeText(b, "Large")
	eq(draft(b), "Large", "t2's draft")
	send(w, b)
	local sent = w.callsWith("reply")
	eq(#sent, 1, "reply runs")
	same(args(sent[1]), { "reply", "t2", "-m", "Large" }, "the reply's arguments")
	eq(sent[1].cwd, TAU, "the reply's directory")
	w.reply(sent[1], { status = 0 })
	w.flush()
	eq(b.state.drafts[T2], nil, "t2's draft goes once sent")
	yes(b.state.sel and b.state.sel ~= T2, "the next item is selected in its place")
	lacks(main(b), "Name the t2 thing", "t2 hidden until a poll shows it answered")
	-- a later poll, which no longer lists it
	w.advance(10000)
	answer(w, watcher, "mainb-reload-t1")
	lacks(main(b), "Name the t2 thing", "t2 answered")
	-- it asks again: its field opens empty, the reply sent isn't a draft
	w.advance(10000)
	answer(w, watcher, "mainb-reload-both")
	pick(b, T2)
	eq(draft(b), "", "t2 asked again")

	-- t1: a draft with its caret at the start, not the end, where a draft restored without its cursor puts it
	pick(b, T1)
	typeText(b, "Blue, I think, but")
	eq(draft(b), "Blue, I think, but", "t1's draft")
	b.view()
	b.event({ ev = "edit", id = b.state.field, from = 0, to = 0, text = "", len = 18, cursor = 0 })
	eq(editor(b).p.cursor, 0, "the caret at the start")
	-- Feed, tau's alone, and back: t1 still selected there, its draft and caret as left
	nav(b, "feed")
	has(main(b), "tau's feed entry", "tau's Feed")
	lacks(main(b), "upsilon's feed entry", "tau's Feed")
	nav(b, "needs")
	eq(draft(b), "Blue, I think, but", "the draft after Feed")

	local b2, watcher2, saved = reload(w, b)
	same(saved.drafts, { [T1] = "Blue, I think, but" }, "what the block saved: t1's draft only")
	eq(saved.cursors[T1], 0, "its caret saved")
	eq(saved.scope, TAU, "the mode saved")
	eq(saved.view, "needs", "the view saved")
	lacks(main(b2), "Reply to", "nothing is drawn before the first answer")
	answer(w, watcher2, "mainb-reload-both")
	eq(activeTab(b2), "needs", "the view it was on")
	eq(draft(b2), "Blue, I think, but", "t1's draft back")
	eq(editor(b2).p.cursor, 0, "its caret back")
	typeText(b2, "Oh, ")
	eq(draft(b2), "Oh, Blue, I think, but", "typing at the restored caret")
	has(b2.text("dock"), "reply", "t1 selected: the bar names its field's keys")
	nav(b2, "feed")
	has(main(b2), "tau's feed entry", "tau's mode kept")
	lacks(main(b2), "upsilon's feed entry", "tau's mode kept")
	nav(b2, "needs")
	-- t2 asks: its field is empty (the reply sent before the reload isn't restored)
	pick(b2, T2)
	eq(draft(b2), "", "t2's field after the reload")

	-- t1 and tau gone by the next reload: nothing is selected, no error, the Overview
	pick(b2, T1)
	eq(draft(b2), "Oh, Blue, I think, but", "t1's draft")
	w.kv.set("projects", { { path = "/r/upsilon" } })
	local b3, watcher3 = reload(w, b2)
	yes(table.find(watcher3.argv, "/r/upsilon") and not table.find(watcher3.argv, TAU), "the new watcher's projects")
	answer(w, watcher3, "mainb-reload-ups")
	eq(editor(b3), nil, "no field for the row that's gone")
	lacks(main(b3), "Can't read the loops", "no error")
	eq(b3.state.scope, "all", "the Overview: tau's mode went with it")
	nav(b3, "projects")
	has(main(b3), "upsilon", "upsilon's row")
	lacks(main(b3), "tau", "tau's row is gone")
	-- back again: nothing is selected, the block is in the Overview
	w.kv.set("projects", { { path = TAU }, { path = "/r/upsilon" } })
	nav(b3, "needs")
	w.advance(10000)
	answer(w, watcher3, "mainb-reload-both")
	has(main(b3), "Name the t1 thing", "t1 back")
	eq(editor(b3), nil, "nothing selected")
	eq(b3.state.scope, "all", "still the Overview")
	eq(b3.state.view, "needs", "still Needs you")
end)

-- ---- the status line

local function line(w: any, cwd: string): string?
	local segs = w.status({ pane = 3, cwd = cwd })
	if not segs then
		return nil
	end
	local out = {}
	for _, s in segs do
		table.insert(out, s.text)
	end
	return table.concat(out, " | ")
end

case("main-b: panes in a looped repo or its worktrees show that loop in the status line; others show nothing from the plugin", function(w)
	w.respond(function(_call)
		return nil
	end)
	w.kv.set("projects", { { path = "/r/alpha" }, { path = "/r/beta" }, { path = "/r/gamma" } })
	w.load("window")
	w.load("host")
	w.flush()
	local watcher = w.children[1]
	answer(w, watcher, "mainb-status")
	local alphaLine = "alpha 2/3 busy | main ✓ ok | 1 needs you | updated just now"
	eq(line(w, "/r/alpha"), alphaLine, "alpha")
	eq(line(w, "/outside"), nil, "a folder outside any repo")
	eq(line(w, "/r/alpha/.worktrees/w1"), alphaLine, "a worktree inside alpha's folder")
	eq(line(w, "/r/gamma"), nil, "gamma has no loop")
	eq(line(w, "/tmp/alpha-w2"), alphaLine, "a worktree beside alpha")
	eq(line(w, "/r/beta"), "beta 0/2 busy | main ✓ ok | none need you | updated just now", "beta")
	-- the window's 2 s timer redraws the status line once the loops changed, and only then
	w.advance(2000)
	local drawn = w.refreshes
	w.advance(4000)
	eq(w.refreshes, drawn, "no redraw while nothing changed")
	answer(w, watcher, "mainb-status-beta2")
	w.advance(1999)
	eq(w.refreshes, drawn, "no redraw before the tick")
	w.advance(1)
	yes(w.refreshes > drawn, "redrawn at the 2 s tick")
	eq(line(w, "/r/beta"), "beta 1/2 busy | main ✓ ok | none need you | updated just now", "beta with a session")
	-- alpha's status read fails: its line says so, with the last read's age, until a read succeeds
	answer(w, watcher, "mainb-status-stale")
	eq(line(w, "/r/alpha"), "alpha 2/3 busy | stale · updated 30s ago", "alpha stale")
	eq(line(w, "/r/beta"), "beta 1/2 busy | main ✓ ok | none need you | updated just now", "beta unaffected")
	answer(w, watcher, "mainb-status")
	eq(line(w, "/r/alpha"), alphaLine, "alpha fresh again")
end)

-- ---- Add project

local function candidates(w: any, n: number): any
	local calls = w.callsWith("candidates")
	eq(#calls, n, "candidates runs")
	eq(calls[n].cwd, PLUGIN, "candidates' directory")
	eq(calls[n].timeout, 20000, "candidates' timeout")
	return calls[n]
end

local function added(w: any, n: number, path: string): any
	local calls = w.callsWith("add")
	eq(#calls, n, "add runs")
	same(args(calls[n]), { "project", "add", path }, "add's arguments")
	eq(calls[n].cwd, PLUGIN, "add's directory")
	return calls[n]
end

local ITEMS = encode({ items = {
	{ path = "/r/omega", name = "omega", group = "kata projects", detail = "omega · /r/omega" },
	{ path = "/r/sigma", name = "sigma", group = "kata projects", detail = "sigma · /r/sigma" },
}, error = fake.jsonDecode("null") })

case("main-b: Add project offers the CLI's candidates, filters them, adds the first with ↵ and lists it; typed paths go through project add", function(w)
	local b, watcher = scene(w, {}, "mainb-empty")
	has(main(b), "No projects yet", "the empty state")
	b.press("main", "add")
	same(args(candidates(w, 1)), { "project", "candidates" }, "candidates' arguments with nothing listed")
	w.reply(w.calls[#w.calls], { status = 0, stdout = ITEMS })
	w.flush()
	local layer = b.text("layer")
	for _, t in { "omega", "omega · /r/omega", "sigma", "sigma · /r/sigma", "Other folder…", "kata projects", "Add project" } do
		has(layer, t, "the Add project overlay")
	end
	-- typing filters the rows (Other folder… always stays); ↵ adds the first
	typeText(b, "SIG")
	layer = b.text("layer")
	lacks(layer, "omega", "the filtered rows")
	has(layer, "sigma · /r/sigma", "the filtered rows")
	has(layer, "Other folder…", "the filtered rows")
	b.key("enter")
	eq(b.view().layer, nil, "choosing closes the overlay")
	w.reply(added(w, 1, "/r/sigma"), { status = 0, stdout = '{"path":"/r/sigma","name":"sigma"}' })
	w.flush()
	same(w.kv.get("projects"), { { path = "/r/sigma" } }, "sigma listed")
	same(lastToast(w), { level = "success", text = "Added sigma", sub = "/r/sigma" }, "the toast")
	local line = decode(watcher.writes[#watcher.writes])
	yes(table.find(line.args, "--project") and table.find(line.args, "/r/sigma"), "the watcher is asked again with sigma")

	-- a typed path: omega's checkout is offered (the CLI leaves the listed one out: --listed names it), ↓ ↵ takes Other folder…
	b.press("main", "add-project")
	same(args(candidates(w, 2)), { "project", "candidates", "--listed", "/r/sigma" }, "candidates' arguments with sigma listed")
	w.reply(w.calls[#w.calls], { status = 0, stdout = encode({ items = { { path = "/r/omega", name = "omega", group = "kata projects", detail = "omega · /r/omega" } } }) })
	w.flush()
	has(b.text("layer"), "omega", "omega offered")
	lacks(b.text("layer"), "sigma", "sigma not offered again")
	b.key("down")
	b.key("enter")
	has(b.text("layer"), "Full path of the project's checkout", "the path field")
	typeText(b, "/r/rho")
	b.key("enter")
	eq(b.view().layer, nil, "adding closes the overlay")
	w.reply(added(w, 2, "/r/rho"), { status = 0, stdout = '{"path":"/r/rho","name":"rho","kata":"bound kata project rho: commit .kata.toml and .gitignore","warning":null}' })
	w.flush()
	same(w.kv.get("projects"), { { path = "/r/sigma" }, { path = "/r/rho" } }, "rho listed after sigma")
	same(lastToast(w), { level = "success", text = "Added rho", sub = "/r/rho · bound kata project rho: commit .kata.toml and .gitignore" }, "the toast says kata was bound")
	answer(w, watcher, "mainb-added")
	for _, t in { "rho", "sigma", "stopped" } do
		has(main(b), t, "the added projects")
	end

	-- the next Add project names both; ↓ ↵ the path field; Esc closes the overlay, adding nothing
	b.press("main", "add-project")
	same(args(candidates(w, 3)), { "project", "candidates", "--listed", "/r/sigma", "--listed", "/r/rho" }, "candidates' arguments with both listed")
	w.reply(w.calls[#w.calls], { status = 0, stdout = ITEMS })
	w.flush()
	b.key("down")
	b.key("down")
	b.key("down")
	b.key("enter")
	has(b.text("layer"), "Full path of the project's checkout", "the path field")
	b.key("escape")
	eq(b.view().layer, nil, "Esc closes the overlay")
	eq(#w.callsWith("add"), 2, "nothing added")

	-- after a restart (the plugin loads afresh; kv stays) the projects are asked of the new watcher; omega isn't one
	local nb, nw = reload(w, b)
	local started = {}
	for i, a in nw.argv do
		if a == "--project" then
			table.insert(started, nw.argv[i + 1])
		end
	end
	same(started, { "/r/sigma", "/r/rho" }, "the new watcher's projects")
	answer(w, nw, "mainb-added")
	has(main(nb), "sigma", "listed after the restart")
	has(main(nb), "rho", "listed after the restart")
	lacks(main(nb), "omega", "never listed")
end)

case("main-b: a typed path that's listed already says so, one the CLI refuses says why", function(w)
	local b = scene(w, { "/r/sigma", "/r/rho" }, "mainb-added")
	b.press("main", "add-project")
	w.reply(candidates(w, 1), { status = 0, stdout = ITEMS })
	w.flush()
	b.key("down")
	b.key("down")
	b.key("down")
	b.key("enter")
	typeText(b, "/r/sigma/src")
	b.key("enter")
	w.reply(added(w, 1, "/r/sigma/src"), { status = 0, stdout = '{"path":"/r/sigma","name":"sigma"}' })
	w.flush()
	same(lastToast(w), { level = "info", text = "sigma is listed already" }, "a listed project")
	same(w.kv.get("projects"), { { path = "/r/sigma" }, { path = "/r/rho" } }, "nothing added twice")
	b.press("main", "add-project")
	w.reply(candidates(w, 2), { status = 0, stdout = ITEMS })
	w.flush()
	b.key("down")
	b.key("down")
	b.key("down")
	b.key("enter")
	typeText(b, "/r/nowhere")
	b.key("enter")
	w.reply(added(w, 2, "/r/nowhere"), { status = 1, stdout = '{"error":"/r/nowhere is not a git checkout"}' })
	w.flush()
	same(lastToast(w), { level = "error", text = "Can't add that project", sub = "/r/nowhere is not a git checkout" }, "the refusal")
	eq(#w.kv.get("projects"), 2, "nothing added")
end)

case("main-b: a typed path whose kata isn't set up is still listed, the toast saying why", function(w)
	local b = scene(w, { "/r/sigma", "/r/rho" }, "mainb-added")
	b.press("main", "add-project")
	w.reply(candidates(w, 1), { status = 0, stdout = ITEMS })
	w.flush()
	b.key("down")
	b.key("down")
	b.key("down")
	b.key("enter")
	typeText(b, "/r/api")
	b.key("enter")
	local call = added(w, 1, "/r/api")
	eq(call.timeout, 60000, "add's timeout: kata init can take a while")
	w.reply(call, { status = 0, stdout = '{"path":"/r/api","name":"api","kata":null,"warning":"kata already has a project named api. Set up asks for another name."}' })
	w.flush()
	same(w.kv.get("projects"), { { path = "/r/sigma" }, { path = "/r/rho" }, { path = "/r/api" } }, "api listed")
	same(lastToast(w), { level = "info", text = "Added api; kata isn't set up", sub = "kata already has a project named api. Set up asks for another name." }, "the warning")
end)

-- ---- a project's display name

-- The display names the watcher was handed (tower's --names), nil when none.
local function namesOf(argv: { string }): any
	local i = table.find(argv, "--names")
	return if i then decode(argv[i + 1]) else nil
end

local function backspaces(b: any, n: number)
	for _ = 1, n do
		b.key("backspace")
	end
end

case("main-b: Add project takes an optional name, and the name survives a reload", function(w)
	local b, watcher = scene(w, {}, "mainb-empty")
	-- named: ↓ to sigma, Tab to the name field, type it, ↵
	b.press("main", "add")
	w.reply(w.calls[#w.calls], { status = 0, stdout = ITEMS })
	w.flush()
	has(b.text("layer"), "Name (optional", "the name field")
	b.key("down")
	b.key("tab")
	typeText(b, "Roundhouse app")
	b.key("enter")
	w.reply(added(w, 1, "/r/sigma"), { status = 0, stdout = '{"path":"/r/sigma","name":"sigma"}' })
	w.flush()
	same(w.kv.get("projects"), { { path = "/r/sigma", name = "Roundhouse app" } }, "sigma listed under its name")
	same(lastToast(w), { level = "success", text = "Added Roundhouse app", sub = "/r/sigma" }, "the toast names it")
	same(namesOf(decode(watcher.writes[#watcher.writes]).args), { ["/r/sigma"] = "Roundhouse app" }, "the watcher is handed the name")
	-- unnamed: omega, ↵ at once: the entry has no name
	b.press("main", "add-project")
	w.reply(w.calls[#w.calls], { status = 0, stdout = encode({ items = { { path = "/r/omega", name = "omega", group = "kata projects", detail = "omega · /r/omega" } } }) })
	w.flush()
	b.key("enter")
	w.reply(added(w, 2, "/r/omega"), { status = 0, stdout = '{"path":"/r/omega","name":"omega"}' })
	w.flush()
	same(w.kv.get("projects"), { { path = "/r/sigma", name = "Roundhouse app" }, { path = "/r/omega" } }, "omega listed with no name")
	same(lastToast(w), { level = "success", text = "Added omega", sub = "/r/omega" }, "the toast names the folder")
	answer(w, watcher, "mainb-added")

	-- a reload keeps it: the plugin loads afresh from kv and hands its new watcher the name
	local _, nw = reload(w, b)
	same(namesOf(nw.argv), { ["/r/sigma"] = "Roundhouse app" }, "the new watcher's names")
end)

-- ---- a check waiting for the verification lock

case("main-b: a check waiting for the verification lock shows in the block with its holder, and the wait clears when its check starts or is cancelled", function(w)
	local dir = "/r/omicron"
	local b, watcher = scene(w, { dir }, "mainb-verify-waits")
	open(b, dir)
	local held = "held by check by hand (4 min)"
	local sessions = main(b)
	eq(count(sessions, "waiting for verification"), 2, "two waits in the Sessions rows")
	has(sessions, "runs the check · 4 min", "the holder's row")
	-- each row's title on its first line, its place in line on its second
	has(sessions, "Publish omicron", "the merge's session row")
	has(sessions, "waits for the check, 1st in line · 12 min · " .. held, "the merge's session row's second line")
	has(sessions, "waits for the check, 2nd in line · 18 min · " .. held, "the third check's row")
	has(sessions, "o1", "the merge's session row")
	-- the project card's Check fact keeps the durations, with the holder
	b.event({ ev = "action", act = "back" })
	has(main(b), "check by hand 4 min · 2 waiting, longest 18 min", "the card's durations")
	-- the third check is cancelled: its row and its count go
	answer(w, watcher, "mainb-verify-cancelled")
	has(main(b), "check by hand 4 min · 1 waiting, longest 12 min", "the card after the cancel")
	open(b, dir)
	eq(count(main(b), "waiting for verification"), 1, "one wait left")
	lacks(main(b), "o2 · waits", "the cancelled wait's row")
	-- the holder finishes and the merge's check starts: its row says checking
	answer(w, watcher, "mainb-verify-started")
	lacks(main(b), "waiting for verification", "no wait left")
	has(main(b), "checking", "the merge's session row")
	has(main(b), "runs the check · 0 min", "the merge's session row")
	has(main(b), "o1", "the merge's session row")
end)

case("main-b: in machine scope a waiting check names every held slot in the block, another repo's by its repo", function(w)
	local dir = "/r/chi"
	local b = scene(w, { dir }, "mainb-verify-machine")
	open(b, dir)
	has(main(b), "waits for the check, 1st in line · 0 min · 2 of 2 slots held: psi t7 (0 min), check by hand (0 min)", "the session's wait")
	has(main(b), "psi t7", "another repo's holder, by its repo")
	has(main(b), "runs the check · 0 min", "its second line")
	b.event({ ev = "action", act = "back" })
	has(main(b), "psi t7 0 min, check by hand 0 min · 1 waiting, longest 0 min", "the card naming both holders")
end)

-- ---- the head row, stats and bar

case("main-b: the head row shows the title, its meta and Add project at its right, the stats strip under it in no card, the tabs then the table; the bar holds the key hints and an open Stop modal is in the layer", function(w)
	local paths = {}
	for i = 0, 23 do
		table.insert(paths, string.format("/r/many%02d", i))
	end
	local b = scene(w, paths, "mainb-many")
	local view = b.view()
	local frame = view.main.c[1]
	eq(frame.p.key, "frame", "the first thing in the block is the frame: the rail beside the page")
	local pg = page(b)
	local head = pg.c[1]
	eq(head.p.key, "head", "the page's first thing is its head row")
	has(fake.text(head), "Overview", "the head row's title")
	has(fake.text(head), "24 projects · 1 loop running", "the head row's meta")
	yes(find(head, "button", "add-project"), "Add project in the head row")
	eq(find(view.dock, "button", "add-project"), nil, "Add project isn't in the bar")
	-- the stats strip: directly under the head row, above the table, in no card
	eq(pg.c[2].k, "stats", "the stats strip follows the head row, a child of the page rather than of a card")
	for _, t in { "Busy", "1/1", "1 loop running", "Needs you", "Main", "all ok", "Spent today" } do
		has(fake.text(pg.c[2]), t, "the stats strip")
	end
	lacks(fake.text(pg.c[2]), "Blocked", "no Blocked tile")
	eq(find(pg, "tabs", "nav"), nil, "the Overview has no tabs strip: the rail's entries are its pages")
	eq(#find(pg, "col", "cards").c, 24, "every project has a card")
	for _, t in { "select", "pause / resume", "stop", "views" } do
		has(b.text("dock"), t, "the key hints")
	end
	-- s: the only running loop's Stop modal, in the layer (the bar holds only the key hints); Esc closes it
	b.key("s", "s")
	local layer = b.text("layer")
	has(layer, "Stop many00's loop?", "Stop's modal")
	has(layer, "Let them finish", "Stop's modal")
	lacks(b.text("dock"), "Stop many00's loop?", "the bar")
	b.key("escape")
	lacks(b.text("layer"), "Stop many00's loop?", "the modal closed")
	-- Add project in the head row opens the picker
	b.press("main", "add-project")
	local call = w.callsWith("candidates")[1]
	eq(count(table.concat(call.argv, " "), "--listed"), 24, "candidates is told every listed project")
	w.reply(call, { status = 0, stdout = ITEMS })
	w.flush()
	has(b.text("layer"), "Other folder…", "the picker")
	b.key("escape")
	-- opening many01 leaves only its entries
	open(b, "/r/many01")
	nav(b, "feed")
	has(main(b), "many01's entry", "many01's Feed")
	lacks(main(b), "many00's entry", "many01's Feed")
	eq(#nodes(b.view().main, "trace"), 1, "many01's Feed: one day's timeline")
end)

-- ---- the inspector
local function split(b: any, key: string): any
	local s = find(b.view().main, "split", key)
	yes(s, `no split {key}`)
	return s
end

local function rowActions(card: any): ({ string }, { any })
	local row = find(card, "row", "actions")
	yes(row, "no action row")
	local labels, variants = {}, {}
	for _, bt in row.c do
		table.insert(labels, bt.p.text)
		table.insert(variants, bt.p.variant or "")
	end
	return labels, variants
end

-- ---- the inspector
-- The project card keyed `key`, its end row's buttons ({ text, variant }) and its menu's items ({ id }), as drawn now.
local function card(b: any, key: string): any
	local c = find(b.view().main, "card", key)
	yes(c, `no card {key}`)
	return c
end

local function actions(b: any, key: string): ({ string }, { any }, { string })
	local row = find(card(b, key), "row", "end")
	yes(row, "no end row")
	local labels, variants, items = {}, {}, {}
	for _, bt in row.c do
		if bt.k == "button" then
			table.insert(labels, bt.p.text)
			table.insert(variants, bt.p.variant or "")
		elseif bt.k == "menu" then
			for _, it in bt.p.items do
				table.insert(items, it.id)
			end
		end
	end
	return labels, variants, items
end

case("main-b: the Overview is one card per project, none selected at first; the selected card carries its buttons and menu at any width", function(w)
	local dir = "/r/inspect"
	local b = scene(w, { dir }, "mainb-inspect")
	local key = "project " .. dir
	yes(find(b.view().main, "col", "cards"), "the cards")
	eq(find(b.view().main, "split", "projects"), nil, "no pane")
	yes(not card(b, key).p.selected, "nothing selected")
	lacks(main(b), "No project selected", "no empty state")
	pick(b, key)
	yes(card(b, key).p.selected, "the card is selected")
	local labels, variants, items = actions(b, key)
	same(labels, { "Set up" }, "the card's buttons: Set up")
	same(variants, { "primary" }, "Set up the only primary")
	same(items, { "pause", "stop", "slots", "open", "remove" }, "the card's menu")
	rawset(b.cx, "cols", 100)
	yes(card(b, key).p.selected, "selected in a narrow block too")
	rawset(b.cx, "cols", 140)
	-- each other view: the list alone, then the row's details: a session's sheet (Sessions, running or recent) with Evidence and
	-- its tab's buttons disabled (no tab), Needs you's card under the list with Evidence and Open issue
	open(b, dir)
	for _, v in { { "sessions", "run s01" }, { "sessions", "done f00" } } do
		nav(b, v[1])
		yes(find(b.view().main, "col", v[1]), `{v[1]} nothing selected: the list alone`)
		eq(find(b.view().main, "split", v[1]), nil, `{v[1]} has no pane`)
		if v[1] == "sessions" then
			b.event({ ev = "action", act = "row", value = v[2] })
		else
			pick(b, v[2])
		end
		if v[1] == "needs" then
			local s = split(b, v[1])
			eq(s.p.dir, "col", `{v[1]} stacked`)
			eq(s.c[2].k, "card", `{v[1]}'s card`)
			same((rowActions(s.c[2])), { "Evidence", "Open issue" }, `{v[1]}'s action row`)
		else
			eq(find(b.view().main, "split", v[1]), nil, `{v[1]}: no card under the list`)
			local sheet = find(b.view().layer, "overlay", "sheet")
			yes(sheet, `{v[1]}'s sheet`)
			local foot = find(sheet, "row", "foot")
			local labels = {}
			for _, bt in foot.c do
				table.insert(labels, `{bt.p.text}{if bt.p.disabled then " (disabled)" else ""}`)
			end
			same(labels, { "Evidence", "Stop session (disabled)", "Open tab (disabled)" }, `{v[1]}'s sheet footer`)
		end
	end
	-- Needs you is an inbox: its list beside the selected item, side by side at any width
	nav(b, "needs")
	s = split(b, "split")
	eq(s.p.dir, nil, "the inbox's panes side by side")
	has(fake.text(s.c[2]), "Select an item to answer it", "nothing selected yet")
	pick(b, "run s00")
	s = split(b, "split")
	eq(s.c[2].c[1].k, "card", "the blocked run's card beside the list")
	same((rowActions(s.c[2].c[1])), { "Evidence", "Open issue" }, "its action row")
end)

-- ---- the columns the tables declare

case("main-b: Sessions' cards, running and recent, carry their texts whole whatever a poll brings; a selection or a row going changes none of that", function(w)
	local dir = "/r/columns"
	local b, watcher = scene(w, { dir }, "mainb-columns-p0")
	open(b, dir)
	-- each session is a card carrying its whole texts, for Tern to cut with an ellipsis as it fits
	answer(w, watcher, "mainb-columns-p1")
	local rows = fake.sessionRows(b.view().main)
	local agent = rows[1]
	eq(agent.p.key, "run c1r", "the row's key is its id")
	eq(agent.p.name, "c1", "the issue id")
	eq(agent.p.status, "running", "the status")
	eq(agent.p.badges[1].text, "generator", "the role badge")
	yes(#agent.p.model > 60 and #agent.p.task > 60, "the long model and title come whole")
	eq(agent.p.actions.click, "row=run c1r", "a click selects it")
	-- the finished session's row under Recent: its title and model whole as well, the outcome a badge
	local finished = rows[#rows]
	same({ finished.p.key, finished.p.name, finished.p.status, finished.p.badges[2].text }, { "done d1d", "d1", "done", "to review" }, "the finished row")
	yes(#finished.p.model > 60 and #finished.p.task > 60, "its long model and title come whole")
	same(agent.cols, { "glyph", "id", "role", "task", "model", "age" }, "the running card's head: its meta (the model and age it has) after the title")
	same(finished.cols, { "glyph", "id", "role", "state", "task", "model" }, "the finished card's: its outcome badge as well, and nothing for the meta it has no value for")
	same({ agent.cols2, finished.cols2 }, { { "text" }, { "text" } }, "both keep a second line")
	-- selecting a row opens its sheet; its row going takes the sheet
	answer(w, watcher, "mainb-columns-p3")
	b.event({ ev = "action", act = "row", value = "run c1r" })
	yes(find(b.view().layer, "overlay", "sheet"), "c1's sheet")
	eq(fake.sessionRows(b.view().main)[1].p.role, "roundhouse.picked", "the selected row says so")
	answer(w, watcher, "mainb-columns-gone")
	eq(b.view().layer, nil, "c1 ended: its sheet with it")
	eq(find(b.view().main, "split", "sessions"), nil, "the list alone")
	eq(fake.sessionRows(b.view().main)[1].p.key, "done d1d", "the finished session's row remains")
end)

-- ---- Project mode

case("main-b: Project mode shows only the opened project's rows and counts in Sessions (with its Recent), Needs you, Issues and Feed; the Overview lists both projects and has no filter", function(w)
	local b = scene(w, { "/r/pfa", "/r/pfb" }, "mainb-modes")
	local alerts = { pfa = "wants approval for a tool in its tab", pfb = "looks stuck: no activity from its agent for a while" }
	local function noSelect()
		eq(#nodes(b.view().main, "select"), 0, "no filter select")
	end
	-- the Overview: both projects once, the needs-you count across both, no select
	eq(find(page(b), "tabs", "nav"), nil, "the Overview has no tabs strip")
	local places, projectsList = find(b.view().main, "list", "places"), find(b.view().main, "list", "projects")
	eq(#projectsList.c, 2, "the rail lists both projects")
	has(fake.text(find(places, "item", "needs")), "2", "the rail's needs you count across both")
	has(main(b), "pfa", "the Overview")
	has(main(b), "pfb", "the Overview")
	noSelect()
	-- each project's mode: its own rows and counts in every view, the other's in none
	for _, p in { { "pfa", "pa", "pfb", "pb" }, { "pfb", "pb", "pfa", "pa" } } do
		local name, id, other, oid = p[1], p[2], p[3], p[4]
		open(b, "/r/" .. name)
		yes(find(find(b.view().main, "row", "title"), "text", "name"), `{name}'s head`)
		has(main(b), `{id} session`, `{name}'s Sessions`)
		lacks(main(b), `{oid} session`, `{name}'s Sessions`)
		eq(#nodes(page(b), "rule"), 1, `{name}'s Sessions: Recent's heading alone`)
		eq(tabCount(b, "sessions"), "Sessions 1", `{name}'s Sessions count`)
		noSelect()
		nav(b, "needs")
		has(main(b), alerts[name], `{name}'s Needs you`)
		lacks(main(b), alerts[other], `{name}'s Needs you`)
		eq(#nodes(page(b), "rule"), 0, `{name}'s Needs you: no heading`)
		eq(tabCount(b, "needs"), "Needs you 1", `{name}'s Needs you count`)
		nav(b, "issues")
		has(main(b), "No open issues", `{name}'s Issues`)
		eq(tabCount(b, "issues"), "Issues 0", `{name}'s Issues count`)
		nav(b, "sessions")
		has(main(b), `{id}2 finished`, `{name}'s Recent`)
		lacks(main(b), `{oid}2 finished`, `{name}'s Recent`)
		nav(b, "feed")
		has(main(b), `{id} feed entry`, `{name}'s Feed`)
		lacks(main(b), `{oid} feed entry`, `{name}'s Feed`)
		eq(tabCount(b, "feed"), "Feed 1", `{name}'s Feed count`)
		eq(#nodes(b.view().main, "trace"), 1, `{name}'s Feed: one day's timeline`)
		home(b)
		eq(b.state.scope, "all", "back in the Overview")
	end
	-- back in the Overview: both projects again, and its Needs you lists both alerts
	eq(#find(b.view().main, "list", "projects").c, 2, "the rail's projects again")
	nav(b, "needs")
	for _, t in alerts do
		has(main(b), t, "the Overview's Needs you")
	end
end)

-- ---- p, s and ⇧S

case("main-b: p and s act only on the selected row's own project's loop, ⇧S nothing: a stopped project's Recent or Needs you row never reaches another project's running loop", function(w)
	local b = scene(w, { "/r/pga", "/r/pgb" }, "mainb-pskeys")
	local function asks(name: string): boolean
		return string.find(b.text("layer"), `Stop {name}'s loop?`, 1, true) ~= nil
	end
	-- positive control: a pga row's s opens pga's Stop modal with Stop now on ↵; ⇧S opens nothing
	open(b, "/r/pga")
	pick(b, "run pga1r")
	b.key("s", "s")
	yes(asks("pga"), "pga's Stop modal")
	eq(find(b.view().layer, "button", "stop-now").p.variant, "primary", "Stop now on ↵")
	b.key("escape")
	yes(not asks("pga"), "the modal closed")
	b.key("S", "S")
	yes(not asks("pga"), "⇧S opens nothing")
	b.key("escape")
	b.event({ ev = "action", act = "back" })
	-- pgb's Recent row, then its Needs you row: no pause, no strip for pga's loop, none for pgb's own
	for _, v in { { "sessions", "done pgb2" }, { "needs", "run pgb1r" } } do
		open(b, "/r/pgb")
		nav(b, v[1])
		if v[1] == "sessions" then
			b.event({ ev = "action", act = "row", value = v[2] })
		else
			pick(b, v[2])
		end
		for _, k in { "p", "s", "S" } do
			b.key(k, k)
			yes(not asks("pga") and not asks("pgb"), `{v[1]} {k}: no strip`)
			eq(#w.callsWith("--pause"), 0, `{v[1]} {k}: no pause`)
		end
		b.event({ ev = "action", act = "back" })
	end
	-- pga's own row: p pauses its loop, in its repo
	open(b, "/r/pga")
	pick(b, "run pga1r")
	b.key("p", "p")
	local pause = w.callsWith("--pause")
	eq(#pause, 1, "pause runs")
	same(args(pause[1]), { "--pause" }, "the pause's arguments")
	eq(pause[1].cwd, "/r/pga", "the pause's directory")
	w.reply(pause[1], { status = 0 })
	w.flush()
end)

-- ---- a selected row a poll no longer lists

case("main-b: a selected row a poll no longer lists is dropped from the selection, its sheet with it", function(w)
	local b, watcher = scene(w, { "/r/vga", "/r/vgb" }, "mainb-drop-with")
	open(b, "/r/vga")
	pick(b, "run vga1r")
	yes(b.view().layer and find(b.view().layer, "overlay", "sheet"), "its sheet")
	answer(w, watcher, "mainb-drop-without")
	lacks(main(b), "vga session", "the row is gone")
	eq(b.view().layer, nil, "its sheet with it")
	eq(find(b.view().main, "split", "sessions"), nil, "no pane for the row that's gone")
	yes(find(b.view().main, "col", "sessions"), "the list alone")
	-- p with nothing selected in vga's mode acts on vga's own loop only (the mode's loop keys), never vgb's
	b.key("p", "p")
	local pause = w.callsWith("--pause")
	eq(#pause, 1, "one pause")
	eq(pause[1].cwd, "/r/vga", "vga's own loop")
	w.reply(pause[1], { status = 0 })
	w.flush()
	answer(w, watcher, "mainb-drop-with") -- the same row again: nothing selects it
	has(main(b), "vga session", "the row back")
	eq(b.view().layer, nil, "not selected")
	eq(find(b.view().main, "split", "sessions"), nil, "still nothing selected")
end)

-- ---- Needs you groups

case("main-b: the Overview's Needs you is one inbox, its items in project order each naming its project (↑/↓ moves across projects); Project mode's views are its own rows, no heading", function(w)
	local b = scene(w, { "/r/gra", "/r/grb", "/r/grc" }, "mainb-groups")
	nav(b, "needs")
	local function rules(): { string }
		local out = {}
		for _, r in nodes(page(b), "rule") do
			table.insert(out, r.p.label[1].t)
		end
		return out
	end
	local function details(): { string }
		local out = {}
		for _, it in find(b.view().main, "list", "list").c do
			table.insert(out, (string.match(it.p.detail, "^(%a+) · ")))
		end
		return out
	end
	same(details(), { "gra", "grb" }, "the items, each naming its project, in project order")
	same(rules(), {}, "no heading: one list")
	eq(find(b.view().main, "card", "detail"), nil, "nothing selected")
	-- ↓ from nothing: gra's item, then on to grb's; ↑ back
	local moves = {}
	for _, k in { "down", "down", "up" } do
		b.key(k)
		local card = find(b.view().main, "card", "detail")
		yes(card, `{k} selects an item`)
		table.insert(moves, if string.find(fake.text(card), "ga1 work", 1, true) then "ga1 work" elseif string.find(fake.text(card), "gb1 work", 1, true) then "gb1 work" else "?")
	end
	same(moves, { "ga1 work", "gb1 work", "ga1 work" }, "↓ ↓ ↑")
	-- gra's mode: one table per view, no heading, only gra's rows (its sessions its own, newest finished first)
	open(b, "/r/gra")
	local sessions = main(b)
	has(sessions, "ga1 work", "gra's Sessions")
	has(sessions, "ga2 work", "gra's Sessions")
	yes(not string.find(sessions, "gb%d"), "no grb row")
	before(sessions, "ga1 work", "ga2 work", "gra's sessions, the alerting one first")
	eq(#nodes(b.view().main, "table"), 0, "Sessions draws agent rows, not a table")
	eq(#fake.sessionRows(b.view().main), 4, "a row per session, then one per finished session")
	same(rules(), { "Recent " }, "one heading: Recent's")
	has(sessions, "ga3 finished", "gra's Recent")
	has(sessions, "ga4 finished", "gra's Recent")
	before(sessions, "ga3 finished", "ga4 finished", "newest finished first")
	before(sessions, "ga2 work", "ga3 finished", "the running rows, then Recent")
	nav(b, "needs")
	has(main(b), "ga1 work", "gra's alert")
	lacks(main(b), "ga2 work", "gra's alert")
	same(details(), { "gra" }, "only gra's items")
	same(rules(), {}, "no heading")
	-- grb's mode: its own rows, though its sessions ended between gra's
	b.event({ ev = "action", act = "back" })
	open(b, "/r/grb")
	has(main(b), "gb3 finished", "grb's Recent")
	has(main(b), "gb4 finished", "grb's Recent")
	yes(not string.find(main(b), "ga%d"), "no gra row")
	-- grc runs nothing: the empty line
	b.event({ ev = "action", act = "back" })
	open(b, "/r/grc")
	has(main(b), "Nothing is running", "grc's empty Sessions")
	has(main(b), "No finished sessions yet", "and its empty Recent")
	same(rules(), { "Recent " }, "Recent's heading alone")
end)

-- ---- Set up

case("main-b: Set up asks for the check, runs roundhouse init with it, lists what init wrote and says to commit it; a failing init shows its error", function(w)
	local b, watcher = scene(w, { "/r/lambda", "/r/mu" }, "mainb-setup")
	local function overlay(): string
		return b.text("layer")
	end
	pick(b, "project /r/lambda")
	b.press("main", "setup")
	for _, t in { "Set up lambda", "Check command for lambda", "scripts/check", "Cancel", "Set up", "Also links slash commands into omp's prompts folder and adds the project to kata. Details: docs/files.md." } do
		has(overlay(), t, "the check overlay, the suggestion filled in")
	end
	-- Esc closes the overlay and runs nothing
	b.key("escape")
	eq(b.view().layer, nil, "Esc closes the overlay")
	eq(#w.callsWith("setup"), 0, "nothing ran")
	b.press("main", "setup")
	b.key("enter") -- the suggestion, as it stands
	eq(b.view().layer, nil, "↵ closes the overlay")
	local runs = w.callsWith("setup")
	eq(#runs, 1, "init runs")
	same(args(runs[1]), { "project", "setup", "/r/lambda", "--check", "scripts/check" }, "setup's arguments")
	eq(runs[1].cwd, PLUGIN, "setup's directory")
	eq(runs[1].timeout, 90000, "setup's timeout")
	has(main(b), "Running roundhouse init…", "while it runs")
	w.reply(runs[1], { status = 0, stdout = '{"wrote":[".roundhouse.json",".kata.toml"],"notes":["budget: $10 per issue, $50 per run (change it in .roundhouse.json or the block\'s settings)","push: off (this repo has no remote)"],"warnings":[],"next":["Commit .kata.toml, .gitignore and .roundhouse.json on a branch and merge it to main.","Start the loop from Tern\'s Roundhouse block."]}' })
	w.flush()
	for _, t in { "roundhouse init wrote:", ".roundhouse.json", ".kata.toml", "Commit them on a branch and merge it to main ", "(README › Set up a project)", "The block commits nothing.", "budget: $10 per issue, $50 per run (change it in .roundhouse.json or the block's settings)", "push: off (this repo has no remote)", "Next:", "Start the loop from Tern's Roundhouse block." } do
		has(main(b), t, "what init wrote and the defaults it chose")
	end
	-- a clean Set up: the Next steps follow the files to commit, and no warning area
	local m = main(b)
	yes(string.find(m, "roundhouse init wrote:", 1, true) < string.find(m, "Next:", 1, true), "the Next steps come after the files")
	same(tonedTexts(b, "warning"), {}, "no warning lines")
	-- the next poll says it's set up: no Set up button, the notes stay until dismissed
	answer(w, watcher, "mainb-setup-lambda-done")
	pick(b, "project /r/lambda")
	same((actions(b, "project /r/lambda")), { "Start" }, "lambda set up")
	has(main(b), "roundhouse init wrote:", "the notes stay")
	b.press("main", "dismiss")
	lacks(main(b), "roundhouse init wrote:", "dismissed")

	-- mu: no suggestion, a blank check can't be set up; a typed one runs init, whose failure is shown, Set up kept
	pick(b, "project /r/mu")
	b.press("main", "setup")
	eq(find(b.view().layer, "button", "ok").p.disabled, "Type a check command first", "Set up disabled while the check is blank")
	b.key("enter")
	eq(#w.callsWith("setup"), 1, "a blank check runs nothing")
	typeText(b, "make check")
	has(overlay(), "make check", "the typed check")
	b.press("layer", "ok")
	runs = w.callsWith("setup")
	eq(#runs, 2, "init runs for mu")
	same(args(runs[2]), { "project", "setup", "/r/mu", "--check", "make check" }, "mu's arguments")
	w.reply(runs[2], { status = 1, stdout = '{"error":"kata init failed: kata: init refused: no daemon"}' })
	w.flush()
	has(main(b), "roundhouse init failed", "mu's failure")
	has(main(b), "kata init failed: kata: init refused: no daemon", "mu's failure")
	same((actions(b, "project /r/mu")), { "Set up" }, "mu still offers Set up")
end)

case("main-b: Set up's Project field starts at init's name and goes as --project; init's refusal of the name opens the overlay again with it, Project focused; a bound one is read-only", function(w)
	local b = scene(w, { "/r/nu", "/r/xi" }, "mainb-setup-project")
	local function overlay(): string
		return b.text("layer")
	end
	-- the last field the block asked Tern to focus
	local function focused(): string?
		local last = nil
		for _, f in w.frames do
			for _, op in f.ops do
				if op[1] == "focus" then
					last = op[2]
				end
			end
		end
		return last
	end
	pick(b, "project /r/nu")
	b.press("main", "setup")
	local field = find(b.view().layer, "input", "project")
	yes(field, "the Project field")
	eq(field.p.text, "nu", "prefilled with the name init would use")
	eq(field.p.disabled, nil, "editable")
	has(overlay(), "Project: the kata project whose issues this loop builds.", "its label")
	eq(focused(), "layer.ask.field", "the check field has the focus first")
	-- Tab moves to Project, typing edits it there; the check keeps its text
	b.key("tab")
	eq(focused(), "layer.ask.project", "Tab focuses Project")
	eq(find(b.view().layer, "input", "field").p.cursor, nil, "the caret leaves the check")
	eq(find(b.view().layer, "input", "project").p.cursor, 2, "and shows at Project's end")
	typeText(b, "-x")
	eq(find(b.view().layer, "input", "project").p.text, "nu-x", "typed into Project")
	eq(find(b.view().layer, "input", "field").p.text, "scripts/check", "the check untouched")
	b.key("enter")
	local runs = w.callsWith("setup")
	eq(#runs, 1, "init runs")
	same(args(runs[1]), { "project", "setup", "/r/nu", "--check", "scripts/check", "--project", "nu-x" }, "the Project goes as --project")
	-- the refusal: the overlay again, as it was, with the refusal and Project focused; nothing in the section
	local refusal = "kata already has a project named nu-x, used by /r/other. Sharing a name shares one issue queue. Run again with --project <another name>. Nothing changed."
	w.reply(runs[1], { status = 1, stdout = encode({ ok = false, wrote = {}, output = "", error = refusal, field = "project" }) })
	w.flush()
	has(overlay(), refusal, "the refusal in the overlay")
	eq(find(b.view().layer, "input", "project").p.text, "nu-x", "Project as it was")
	eq(find(b.view().layer, "input", "field").p.text, "scripts/check", "the check as it was")
	eq(focused(), "layer.ask.project", "Project focused")
	lacks(main(b), "roundhouse init failed", "not shown in the section")
	-- typing goes to Project now: a new name, sent
	for _ = 1, 2 do
		b.key("backspace")
	end
	typeText(b, "-two")
	b.press("layer", "ok")
	runs = w.callsWith("setup")
	eq(#runs, 2, "init runs again")
	same(args(runs[2]), { "project", "setup", "/r/nu", "--check", "scripts/check", "--project", "nu-two" }, "the new name")
	w.reply(runs[2], { status = 0, stdout = '{"ok":true,"wrote":[".roundhouse.json",".kata.toml"],"field":null}' })
	w.flush()
	eq(b.view().layer, nil, "no overlay on success")
	has(main(b), "roundhouse init wrote:", "what init wrote")

	-- xi: .kata.toml binds "shared": Project shows it read-only, Tab and edits leave it, and no --project is sent
	b.event({ ev = "action", act = "setup", value = "/r/xi" }) -- xi's Set up (nu's still shows until a poll)
	field = find(b.view().layer, "input", "project")
	eq(field.p.text, "shared", "the bound name")
	eq(field.p.disabled, "Bound by .kata.toml", "read-only")
	b.key("tab")
	typeText(b, "!")
	b.event({ ev = "edit", id = "layer.ask.project", from = 0, to = 6, text = "other", cursor = 5, len = 6 })
	eq(find(b.view().layer, "input", "project").p.text, "shared", "Project unchanged")
	eq(find(b.view().layer, "input", "field").p.text, "make check!", "the keys went to the check")
	b.key("enter")
	runs = w.callsWith("setup")
	same(args(runs[3]), { "project", "setup", "/r/xi", "--check", "make check!" }, "no --project for a bound checkout")
	w.reply(runs[3], { status = 0, stdout = '{"ok":true,"wrote":[".roundhouse.json"],"field":null}' })
	w.flush()
end)

case("main-b: Set up shows init's warnings, each one line in the warning tone, then its Next steps in plain lines, until the project is dismissed", function(w)
	local b = scene(w, { "/r/lambda", "/r/mu" }, "mainb-setup")
	pick(b, "project /r/lambda")
	b.press("main", "setup")
	b.key("enter")
	local run = w.callsWith("setup")[1]
	-- what `roundhouse project setup` printed with omp off PATH (test/project.test.js)
	local omp = "Install omp, or put it on PATH."
	w.reply(run, { status = 0, stdout = encode({ ok = true, wrote = { ".roundhouse.json" }, warnings = { omp, "bun 1.4.0 at /x is older than 1.4.3." }, next = { "Make sure AGENTS.md says how to build." }, output = "" }) })
	w.flush()
	same(tonedTexts(b, "warning"), { omp, "bun 1.4.0 at /x is older than 1.4.3." }, "each warning is a line in the warning tone")
	has(main(b), "Next:", "the Next heading")
	has(main(b), "Make sure AGENTS.md says how to build.", "the next step")
	local m = main(b)
	yes(string.find(m, "roundhouse init wrote:", 1, true) < string.find(m, omp, 1, true) and string.find(m, omp, 1, true) < string.find(m, "Make sure AGENTS.md", 1, true), "files, then warnings, then Next")
	b.press("main", "dismiss")
	lacks(main(b), omp, "dismissed")
end)

-- ---- A press on an overlay's backdrop does what Esc does there

case("main-b: a press on the backdrop of the Add project overlay (its list, then its path field) and of Set up's overlay closes it and runs nothing, as Esc does", function(w)
	local b = scene(w, { "/r/lambda", "/r/mu" }, "mainb-setup")
	b.press("main", "add-project")
	w.reply(candidates(w, 1), { status = 0, stdout = ITEMS })
	w.flush()
	has(b.text("layer"), "Add project", "the Add project overlay")
	b.outside()
	eq(b.view().layer, nil, "a press on the backdrop closes the list")

	b.press("main", "add-project")
	w.reply(candidates(w, 2), { status = 0, stdout = ITEMS })
	w.flush()
	for _ = 1, 3 do
		b.key("down")
	end
	b.key("enter")
	typeText(b, "/r/rho")
	has(b.text("layer"), "Full path of the project's checkout", "the path field")
	b.outside()
	eq(b.view().layer, nil, "a press on the backdrop closes the path field")
	eq(#w.callsWith("add"), 0, "nothing added")

	pick(b, "project /r/lambda")
	b.press("main", "setup")
	has(b.text("layer"), "Set up lambda", "the check overlay")
	b.outside()
	eq(b.view().layer, nil, "a press on the backdrop closes Set up's overlay")
	eq(#w.callsWith("setup"), 0, "nothing ran")
end)

-- ---- Remove

case("main-b: Remove forgets the project and runs nothing against its checkout, kata project or running loop", function(w)
	local b, watcher = scene(w, { "/r/sigma", "/r/kappa" }, "mainb-remove-two")
	pick(b, "project /r/sigma")
	b.choose("main", "remove", "project /r/sigma")
	same(w.kv.get("projects"), { { path = "/r/kappa", slots = 2 } }, "sigma forgotten; kappa keeps the slots its loop runs")
	local forget = w.callsWith("--forget")
	eq(#forget, 1, "the snapshot's entry is forgotten")
	same(args(forget[1]), { "tower", "--forget", "/r/sigma" }, "forget's arguments")
	eq(forget[1].cwd, PLUGIN, "forget's directory")
	local before = #watcher.writes
	w.reply(forget[1], { status = 0 })
	w.flush()
	eq(#watcher.writes, before + 1, "a poll follows")
	pick(b, "project /r/kappa")
	b.choose("main", "remove", "project /r/kappa")
	same(w.kv.get("projects"), {}, "kappa forgotten")
	forget = w.callsWith("--forget")
	same(args(forget[2]), { "tower", "--forget", "/r/kappa" }, "forget's arguments")
	w.reply(forget[2], { status = 0 })
	w.flush()
	answer(w, watcher, "mainb-empty")
	lacks(main(b), "sigma", "sigma gone")
	lacks(main(b), "kappa", "kappa gone")
	-- a poll later they are still gone: no input names them
	w.advance(10000)
	local line = decode(watcher.writes[#watcher.writes])
	yes(not table.find(line.args, "/r/sigma") and not table.find(line.args, "/r/kappa"), "the watcher is asked about neither")
	-- the plugin ran nothing else: only the two forgets (and the running loop's preview); no stop, nothing killed
	for _, c in w.calls do
		yes(table.find(c.argv, "--forget") or table.find(c.argv, "--dry-run"), "unexpected run: " .. table.concat(c.argv, " "))
	end
	eq(rawget(w.children[1], "killed"), nil, "the watcher runs on")
	eq(#w.children, 1, "no loop started or stopped from here")
end)

-- ---- Stop's strip

case("main-b: Stop's strip closes when its loop stops by itself or its project is removed, and ↵ then opens the project's mode rather than answering the strip", function(w)
	local dir = "/r/hm"
	local b, watcher = scene(w, { dir }, "mainb-hm-running")
	local function asks(): boolean
		return string.find(b.text("layer"), "Stop hm's loop?", 1, true) ~= nil
	end
	pick(b, "project " .. dir)
	b.choose("main", "stop")
	yes(asks(), "Stop's strip")
	-- the loop exits by itself before an answer: the strip goes, Start comes
	answer(w, watcher, "mainb-hm-stopped")
	yes(not asks(), "the strip is gone")
	yes(find(b.view().main, "button", "start"), "Start in its place")
	b.key("enter") -- ↵ on the project's row opens its mode
	yes(find(b.view().main, "row", "title"), "hm's Project mode")
	yes(not asks(), "no strip")
	home(b)
	pick(b, "project " .. dir)
	b.press("main", "start") -- the card's primary: its panel opens
	yes(find(b.view().main, "button", "start-loop"), "Start's panel")
	b.press("main", "start-cancel")
	eq(find(b.view().main, "button", "start-loop"), nil, "the panel closed")
	-- running again, Stop asks, then the project is removed: the strip goes with it
	answer(w, watcher, "mainb-hm-running")
	b.choose("main", "stop")
	yes(asks(), "Stop's strip again")
	b.choose("main", "remove")
	yes(not asks(), "the strip goes with the project")
	w.reply(w.callsWith("--forget")[1], { status = 0 })
	w.flush()
	answer(w, watcher, "mainb-empty")
	eq(find(b.view().main, "card", "project " .. dir), nil, "hm's card is gone")
	-- listed again, its loop still running: no strip comes back
	w.kv.set("projects", { { path = dir } })
	answer(w, watcher, "mainb-hm-running")
	pick(b, "project " .. dir)
	yes(select(3, actions(b, "project " .. dir))[2] == "stop", "Stop again")
	w.advance(20000)
	answer(w, watcher, "mainb-hm-running")
	yes(not asks(), "no strip")
end)

-- ---- the Add project overlay's field

case("main-b: the Add project overlay's field moves its caret with ←/→ and edits mid-text, multibyte text included", function(w)
	local b = scene(w, {}, "mainb-empty")
	b.press("main", "add")
	w.reply(candidates(w, 1), { status = 0, stdout = encode({ items = {} }) })
	w.flush()
	b.key("enter") -- Other folder…, the only row
	local function field(): any
		return find(b.view().layer, "input", "field").p
	end
	local function reads(text: string, caret: number?, what: string)
		eq(field().text, text, what)
		if caret then
			eq(field().cursor, caret, what .. "'s caret")
		end
	end
	typeText(b, "/srv/ab")
	reads("/srv/ab", 7, "typed")
	b.key("left")
	b.key("left")
	typeText(b, "X")
	reads("/srv/Xab", 6, "X at the caret")
	typeText(b, "é")
	reads("/srv/Xéab", 7, "é")
	b.key("backspace")
	reads("/srv/Xab", 6, "⌫")
	typeText(b, "😀")
	reads("/srv/X😀ab", 8, "an astral character: two UTF-16 units")
	b.key("left")
	reads("/srv/X😀ab", 6, "← over it at once")
	typeText(b, "Y")
	reads("/srv/XY😀ab", 7, "Y before it")
	b.key("right")
	reads("/srv/XY😀ab", 9, "→ over it at once")
	b.key("backspace")
	reads("/srv/XYab", 7, "⌫ deletes it whole")
	b.key("home")
	typeText(b, "~")
	reads("~/srv/XYab", 1, "Home")
	b.key("end")
	typeText(b, "/")
	reads("~/srv/XYab/", 11, "End")
	b.key("escape")
	eq(b.view().layer, nil, "Esc closes the overlay")
	eq(#w.callsWith("add"), 0, "adding nothing")
end)

-- ---- the watcher while the block is idle

case("main-b: a feed line the watcher answers shows at once with no new tower process; a killed watcher's block goes stale and comes back live by itself", function(w)
	local dir = "/r/watched"
	local b, watcher = scene(w, { dir }, "mainb-watched")
	local function towers(): number
		return #w.callsWith("tower")
	end
	open(b, dir)
	nav(b, "feed")
	eq(#w.children, 1, "the one watcher")
	-- idle past the old poll's backstop (10 s here, at the real scale): the watcher is asked again, no process starts
	w.advance(15000)
	eq(#watcher.writes, 1, "one backstop line to the watcher")
	eq(#w.children, 1, "no new process")
	eq(towers(), 0, "no tower run")
	-- a feed line appended: the watcher's answer shows with no wait at all
	local at = w.now
	answer(w, watcher, "mainb-watched-one")
	eq(w.now, at, "no time passed")
	has(main(b), "watched line one", "the appended feed line")
	eq(#w.children + towers(), 1, "still nothing started")
	-- the watcher is killed: tower --outage draws the last answer stale
	w.exit(watcher, 137, "roundhouse tower --watch exited 137")
	local outage = w.callsWith("--outage")
	eq(#outage, 1, "the kept snapshot is asked for")
	same(args(outage[1]), { "tower", "--outage", "roundhouse tower --watch exited 137", "--project", "/r/watched" }, "its arguments: the listed projects, in kv order")
	eq(outage[1].cwd, PLUGIN, "its directory")
	w.reply(outage[1], { status = 0, stdout = FIXTURES["mainb-watched-outage"] })
	w.flush()
	has(main(b), "stale", "the head says stale")
	has(main(b), "watched line one", "the last answer, kept")
	-- the restart's backoff (1 s) later a new watcher answers and the block is live again
	eq(#w.children, 1, "waiting out the backoff")
	w.advance(999)
	eq(#w.children, 1, "not before 1 s")
	w.advance(1)
	eq(#w.children, 2, "the watcher started again")
	same({ w.children[2].argv[3], w.children[2].argv[4] }, { "tower", "--watch" }, "the new watcher's command")
	answer(w, w.children[2], "mainb-watched-two")
	lacks(main(b), "stale", "live again")
	has(main(b), "watched line two", "following the feed as before")
	-- HEAD's starts() == ["--watch", "--outage", "--watch"]: the two watchers are spawned (children), the outage a run between them
	local starts = {}
	for _, c in w.children do
		table.insert(starts, c.argv[4])
	end
	same(starts, { "--watch", "--watch" }, "the watchers spawned, the first and its restart")
	eq(#w.callsWith("--outage"), 1, "one outage run, between them")
end)

-- ---- a path with # in it

case("main-b: a project at a path with # in it gets its row's keys when selected, not a reply field; its question's reply runs in it", function(w)
	local dir = "/r/c#-app"
	local b = scene(w, { dir }, "mainb-hash")
	pick(b, "project " .. dir)
	has(b.text("dock"), "pause", "its row's keys")
	lacks(b.text("dock"), "send", "no reply field's keys")
	eq(editor(b), nil, "no reply field")
	b.key("x", "x")
	eq(editor(b), nil, "typing opened no draft")
	lacks(b.text("dock"), "send", "still no reply field's keys")
	-- the question's row id is "ask <dir>#<id>": it is a question, replied to in the project's own directory
	nav(b, "needs")
	pick(b, "ask " .. dir .. "#q1")
	eq(draft(b), "", "q1's reply field")
	typeText(b, "Plum")
	send(w, b)
	local reply = w.callsWith("reply")
	eq(#reply, 1, "reply runs")
	same(args(reply[1]), { "reply", "q1", "-m", "Plum" }, "the reply's arguments")
	eq(reply[1].cwd, dir, "the reply's directory")
	w.reply(reply[1], { status = 0 })
	w.flush()
end)

-- ---- reordering the Projects table

-- The Overview's cards' keys (the rows' ids), in the order drawn; the cards col's id.
local function projectRows(b: any): { string }
	local out = {}
	for _, c in find(b.view().main, "col", "cards").c do
		table.insert(out, c.p.key)
	end
	return out
end
local function cardsId(b: any): string
	for _, c in fake.allWithIds(b.view().main, "main", "col", {}) do
		if c.node.p.key == "cards" then
			return c.id
		end
	end
	error("no cards col")
end
-- What Tern sends when a card is dropped at the 0-based place `to`: the container, the child (its id the
-- container's, a dot and its key, the row's id) and the place.
local function drag(b: any, dir: string, to: number)
	local cards = cardsId(b)
	b.event({ ev = "action", id = cards, act = "reorder", item = `{cards}.project {dir}`, value = to })
end
-- kv projects' paths, in kv's order.
local function listedPaths(w: any): { string }
	local out = {}
	for _, p in w.kv.get("projects") do
		table.insert(out, p.path)
	end
	return out
end
local function alt(w: any, b: any, name: string)
	press(w, { name = name, alt = true, ctrl = false, shift = false, meta = false }, b)
end

case("main-b: dragging the third project's row to the first place rewrites kv projects in that order, the next view lists it first and the watcher is told", function(w)
	local b, watcher = scene(w, { "/r/alpha", "/r/beta", "/r/gamma" }, "mainb-status")
	same(projectRows(b), { "project /r/alpha", "project /r/beta", "project /r/gamma" }, "the order it was added in")
	eq(find(b.view().main, "col", "cards").p.drag, "reorder", "the cards can be dragged")
	local writes = #watcher.writes
	drag(b, "/r/gamma", 0)
	same(listedPaths(w), { "/r/gamma", "/r/alpha", "/r/beta" }, "kv projects")
	same(projectRows(b), { "project /r/gamma", "project /r/alpha", "project /r/beta" }, "the next view")
	eq(#watcher.writes, writes + 1, "the watcher gets its inputs again")
	local projects = {}
	local l = decode(watcher.writes[#watcher.writes]).args
	for i, a in l do
		if a == "--project" then
			table.insert(projects, l[i + 1])
		end
	end
	same(projects, { "/r/gamma", "/r/alpha", "/r/beta" }, "--project in the new order")
	-- ↓ steps through the rows as drawn
	pick(b, "project /r/gamma")
	b.key("down")
	eq(b.state.sel, "project /r/alpha", "↓ follows the new order")
	-- a drop where the row started changes nothing
	drag(b, "/r/gamma", 0)
	same(listedPaths(w), { "/r/gamma", "/r/alpha", "/r/beta" }, "kv projects after a drop in place")
end)

case("main-b: ⌥↑ on the selected second project makes it first, ⌥↑ on the first does nothing, ⌥↓ moves one place down", function(w)
	local b, watcher = scene(w, { "/r/alpha", "/r/beta", "/r/gamma" }, "mainb-status")
	pick(b, "project /r/beta")
	alt(w, b, "up")
	same(listedPaths(w), { "/r/beta", "/r/alpha", "/r/gamma" }, "kv projects")
	same(projectRows(b), { "project /r/beta", "project /r/alpha", "project /r/gamma" }, "the next view")
	eq(b.state.sel, "project /r/beta", "it stays selected")
	local writes = #watcher.writes
	alt(w, b, "up")
	same(listedPaths(w), { "/r/beta", "/r/alpha", "/r/gamma" }, "kv projects after ⌥↑ on the first")
	eq(b.state.sel, "project /r/beta", "the selection stays too")
	eq(#watcher.writes, writes, "nothing asked of the watcher")
	alt(w, b, "down")
	same(listedPaths(w), { "/r/alpha", "/r/beta", "/r/gamma" }, "⌥↓ moves it back")
	pick(b, "project /r/gamma")
	alt(w, b, "down")
	same(listedPaths(w), { "/r/alpha", "/r/beta", "/r/gamma" }, "⌥↓ on the last does nothing")
end)

case("main-b: an outage draws the cards in kv order, and ⌥↑ on a card moves the project it names", function(w)
	local outages = {}
	local KV = { "/r/gamma", "/r/alpha", "/r/beta" }
	w.respond(function(call)
		if table.find(call.argv, "--dry-run") then
			return { status = 1, stdout = '{"error":"no preview here"}' }
		end
		if table.find(call.argv, "--outage") then
			table.insert(outages, call)
			local projects = {}
			for i, a in call.argv do
				if a == "--project" then
					table.insert(projects, call.argv[i + 1])
				end
			end
			-- tower --outage keeps --project's order; without it, every kept repo ranks alike, by name
			local kv = #projects == 3 and projects[1] == KV[1] and projects[2] == KV[2] and projects[3] == KV[3]
			return { status = 0, stdout = FIXTURES[if kv then "mainb-outage-kv" else "mainb-outage-abc"] }
		end
		return nil
	end)
	w.kv.set("projects", { { path = KV[1] }, { path = KV[2] }, { path = KV[3] } })
	w.load("host")
	local b = w.open(5)
	w.flush()
	w.exit(w.children[1], -1, "a stalled mount")
	w.flush()
	eq(#outages, 1, "outages asked")
	has(b.text("main"), "stale", "the cards drawn stale")
	same(projectRows(b), { "project /r/gamma", "project /r/alpha", "project /r/beta" }, "the outage's cards, in kv order")
	pick(b, "project /r/beta")
	alt(w, b, "up")
	same(listedPaths(w), { "/r/gamma", "/r/beta", "/r/alpha" }, "kv projects: beta one place up")
end)
