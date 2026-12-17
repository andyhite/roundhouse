--!strict
-- The entry points of the `roundhouse.loops` block's dashboard: roundhouse's own window half (its palette commands, the
-- status-line segment's command, roundhouse://issue links and Find…, in one world with its host half and the block) and the
-- sidebar package's window (its rows and the popover's, a world of their own sharing roundhouse's data folder and kv). Each
-- opens a block with args when none is open, else hands the open one an `action` event (cx.session:event); the block turns
-- either into its dashboard's go (a project's row revealed and focused, a session's details dialog, Stop's dialogs, the
-- Add project and Settings pages) or, for an issue or a Needs you request, into a Project block opened beside it
-- (roundhouse://project/<dir>/issue/<id> | /need/<row id>): what's gone said so. FIXTURES `route` is a real towerView answer
-- (test/tern/ui/dashboard/entry-points.fixtures.js).
local fake, FIXTURES = ...
local case, eq, same, yes, has = fake.case, fake.eq, fake.same, fake.yes, fake.has
local decode, encode = fake.jsonDecode, fake.jsonEncode

local ALPHA, BETA = "/r/alpha", "/r/beta"
local A = "%2Fr%2Falpha"
local ROW = `shell/desk/loops/table/{A}/row/name/id`
local DIALOG = "shell/veil/dialog"
local BLOCK = "roundhouse.loops"
local PROJECT = "roundhouse://project/"
local Q1 = "ask%20%2Fr%2Fbeta%23q1"

-- roundhouse's host and window halves in one world, alpha and beta listed, the watcher's answer `fixture` drawn; no block
-- open. `roundhouse issue <id> --json` and the forms' reads answered.
local function scene(w: any, fixture: string): any
	w.kv.set("projects", { { path = ALPHA }, { path = BETA } })
	w.respond(function(call)
		if call.argv[3] == "issue" then
			return { stdout = encode({ id = call.argv[4], title = "Port the rows", status = "building", labels = {}, comments = {}, attachments = {}, body = "" }) }
		end
		return if table.find(call.argv, "candidates") or table.find(call.argv, "config") or table.find(call.argv, "--pause") then { status = 0, stdout = "{}" } else nil
	end)
	-- The status-line segment is off while this window's indicator is mounted (and it is by default): off here, so the
	-- segment is there; sidebar() turns the indicator and sidebar on.
	w.kv.set("indicator", false)
	w.load("host")
	w.load("window")
	w.flush()
	local watcher = w.children[1]
	w.say(watcher, FIXTURES[fixture])
	return watcher
end

local function entry(m: any): string
	return m.model.nav.entry
end

local function opened(w: any): { string }
	local out = {}
	for _, b in w.newBlocks do
		table.insert(out, b.kind)
	end
	return out
end

-- What the block asked the window to open (cx:open), in order.
local function urls(w: any): { string }
	local out = {}
	for _, e in w.events do
		if e.open then
			table.insert(out, e.open)
		end
	end
	return out
end

-- Runs an entry point twice, each time checked by check(mount, how): with no block open (a block opens with the args the
-- window gave: the first answer is in, so the block's init acts on them once its timer runs), then, moved back to the
-- Overview, with the block open in pane 5 (it hears an action event in that pane and no second block opens).
local function both(w: any, run: () -> (), check: (any, string) -> ())
	local was = #w.newBlocks
	run()
	eq(#w.newBlocks, was + 1, "a block opened")
	eq(w.newBlocks[#w.newBlocks].kind, BLOCK, "the loops block")
	local b = w.open(5, w.newBlocks[#w.newBlocks].args)
	w.tabOf[5] = 1
	w.flush()
	check(b.mount, "new block")
	b.event({ ev = "action", act = "back" })
	local events = #w.events
	run()
	eq(#w.newBlocks, was + 1, "no second block")
	eq(w.events[events + 1].pane, 5, "the open block's pane")
	eq(w.events[events + 1].ev.ev, "action", "an action event")
	w.advance(300) -- the host's inbox poll applies it
	check(b.mount, "open block")
	w.close(5)
end

-- ---- roundhouse's window half

case("Open overview, the status segment's command and Go to project: the Overview, and the row of the project the focused pane's folder is in, a worktree's too", function(w)
	scene(w, "route")
	yes(w.status({ cwd = "/r/alpha/.worktrees/c1" }), "the status-line segment in a worktree")
	both(w, function()
		w.commands.loops.run(w.cx)
	end, function(m, how)
		eq(entry(m), "overview", `{how}: the Overview`)
	end)
	w.paneInfo[3] = { pane = 3, cwd = "/r/alpha/.worktrees/c1" }
	both(w, function()
		w.focused = 3
		w.commands["open-project"].run(w.cx)
	end, function(m, how)
		eq(entry(m), ALPHA, `{how}: alpha`)
		eq(m.focused, ROW, `{how}: its row focused`)
	end)
end)

case("Go to project from a folder in no project says so and moves nothing; a pane with no folder says so at once", function(w)
	scene(w, "route")
	w.paneInfo[3] = { pane = 3, cwd = "/elsewhere" }
	w.focused = 3
	w.commands["open-project"].run(w.cx)
	local b = w.open(5, w.newBlocks[1].args)
	w.flush()
	eq(w.toasts[#w.toasts].text, "No Roundhouse project here", "said")
	eq(entry(b.mount), "overview", "still the Overview")
	w.paneInfo[4] = { pane = 4 }
	w.focused = 4
	w.commands["open-project"].run(w.cx)
	eq(w.toasts[#w.toasts].text, "The focused pane has no working directory", "said")
	eq(#w.newBlocks, 1, "no block")
end)

case("Add project… and Settings open their pages, the block asking for what each reads; Stop all opens the Stop-all dialog", function(w)
	scene(w, "route")
	both(w, function()
		w.commands.add.run(w.cx)
	end, function(m, how)
		eq(entry(m), "add", `{how}: Add project`)
		yes(m.node("shell/page"), `{how}: its page`)
	end)
	yes(#w.callsWith("candidates") >= 2, "its choices asked")
	both(w, function()
		w.commands.settings.run(w.cx)
	end, function(m, how)
		eq(entry(m), "settings", `{how}: Settings`)
		yes(m.node("shell/page"), `{how}: its page`)
	end)
	yes(#w.callsWith("config") >= 2, "its page read")
	both(w, function()
		w.commands["stop-all"].run(w.cx)
	end, function(m, how)
		eq(entry(m), "overview", `{how}: the Overview`)
		yes(m.node(DIALOG), `{how}: Stop all's dialog`)
	end)
end)

case("a roundhouse://issue link (a lens row's) opens the project's Project block on the issue, once, whether a dashboard block is open or not; one no longer listed says so", function(w)
	scene(w, "route")
	same(w.link({ url = "roundhouse://issue/%2Fr%2Falpha%2F.worktrees%2Fc1%2Fsrc/c1", pane = 3 }, w.cx), { handled = true }, "the link claimed")
	local b = w.open(5, w.newBlocks[#w.newBlocks].args)
	w.tabOf[5] = 1
	w.flush()
	same(urls(w), { PROJECT .. A .. "/issue/c1" }, "the Project block on c1")
	eq(entry(b.mount), "overview", "the dashboard stays")
	w.link({ url = "roundhouse://issue/%2Fr%2Falpha/u1", pane = 3 }, w.cx)
	w.advance(300)
	eq(#w.newBlocks, 1, "no second dashboard block")
	same(urls(w), { PROJECT .. A .. "/issue/c1", PROJECT .. A .. "/issue/u1" }, "and the Project block on u1")
	w.link({ url = "roundhouse://issue/%2Fr%2Falpha/zz", pane = 3 }, w.cx)
	w.advance(300)
	eq(w.toasts[#w.toasts].text, "That issue is no longer listed", "said")
	eq(urls(w)[3], PROJECT .. A, "the project's block, no issue")
end)

case("Find… opens an issue in its Project block, a project's row in the dashboard", function(w)
	scene(w, "route")
	local function pick(label: string)
		w.commands.find.run(w.cx)
		local p = w.picks[#w.picks]
		local item = nil
		for _, it in p.opts.items do
			if string.find(it.label, label, 1, true) then
				item = it
			end
		end
		p.cb(assert(item, `Find… lists {label}`), nil, w.cx)
	end
	pick("u1")
	local b = w.open(5, w.newBlocks[#w.newBlocks].args)
	w.tabOf[5] = 1
	w.flush()
	same(urls(w), { PROJECT .. A .. "/issue/u1" }, "u1 in alpha's Project block")
	pick("alpha")
	w.advance(300)
	eq(entry(b.mount), ALPHA, "alpha's row")
	eq(#urls(w), 1, "no Project block for a project row")
end)

-- ---- the sidebar's presses

-- The same world with the indicator and the sidebar on, read now (window_start syncs at once, as a window opening does).
local function sidebar(w: any): any
	w.kv.set("indicator", true)
	w.kv.set("shown", true)
	w.fire("window_start")
	w.flush()
	return w
end

-- The sidebar's row button whose text holds want, in the part of its key `section` names when given (the popover's
-- "projects/", "needs/"; the panel's "/session ", its sessions' rows).
local function row(m: any, want: string, section: string?): string
	local found = nil
	local function text(n: any): string
		local parts = { n.text }
		for _, c in n.children do
			table.insert(parts, text(c))
		end
		return table.concat(parts, " ")
	end
	local function walk(n: any)
		if not found and n.classes == "rhs-go" and string.find(text(n), want, 1, true) and (not section or string.find(n.key, section, 1, true)) then
			found = n.key
		end
		for _, c in n.children do
			walk(c)
		end
	end
	walk(m.node(""))
	return assert(found, `no row holds {want}`)
end

-- The status bar's popover, opened (the sidebar panel lists no projects: their rows are the popover's).
local function popover(side: any): any
	side.mounts["roundhouse-indicator"].click("ind")
	return side.mounts["roundhouse-popover"]
end

-- A control button of the popover on alpha's project row.
local function ctl(m: any, act: string): string
	local found = nil
	local function walk(n: any)
		if not found and string.find(n.classes or "", "rhs-ctl", 1, true) and string.match(n.key, "/" .. act .. "$") and string.find(n.attrs["aria-label"] or "", "alpha", 1, true) then
			found = n.key
		end
		for _, c in n.children do
			walk(c)
		end
	end
	walk(m.node(""))
	return assert(found, `no {act} control`)
end

case("a sidebar press on a project opens a block revealing its row, or tells the open block; its Needs you row opens the Project block on the request", function(w)
	scene(w, "route")
	local side = sidebar(w)
	local m = popover(side)
	m.click(row(m, "alpha", "projects/"))
	same(opened(side), { BLOCK }, "no block open: one opens")
	same(side.newBlocks[1].args, { "project", ALPHA }, "on alpha")
	local b = w.open(5, side.newBlocks[1].args)
	w.flush()
	eq(entry(b.mount), ALPHA, "alpha")
	eq(b.mount.focused, ROW, "focus on its row")
	eq(decode(w.store.dashboard).entry, ALPHA, "kept for the next block")
	-- the block open: the press is an event for it, and the block moves
	side.panes, side.tabOf[5] = { 5 }, 1
	m = popover(side)
	m.click(row(m, "beta", "projects/"))
	same(side.events[1], { pane = 5, ev = { ev = "action", act = "project", value = BETA } }, "handed to the open block")
	b.event(side.events[1].ev)
	eq(entry(b.mount), BETA, "beta")
	m = popover(side)
	m.click(row(m, "q1", "needs/"))
	b.event(side.events[2].ev)
	same(urls(w), { PROJECT .. "%2Fr%2Fbeta/need/" .. Q1 }, "the Project block on q1's request")
end)

case("a session with no tab open opens the dashboard's session dialog; one with a tab shows the tab, handing the block nothing", function(w)
	scene(w, "route")
	local side = sidebar(w)
	local m = side.mounts.roundhouse
	m.click(row(m, "c1", "/session "))
	same(side.newBlocks[1].args[1], "item", "an item")
	local b = w.open(5, side.newBlocks[1].args)
	w.flush()
	eq(entry(b.mount), ALPHA, "alpha")
	yes(b.mount.node(DIALOG), "its details dialog")
	side.tabOf[7] = 1
	local blocks, events = #side.newBlocks, #side.events
	m.click(row(m, "c1", "/session "))
	eq(side.focused, 7, "its tab shown")
	eq(#side.newBlocks + #side.events, blocks + events, "no block opened or told")
end)

case("the popover's Stop opens the block with its project's Stop dialog, sending nothing; its Pause runs as the block's button does", function(w)
	scene(w, "route")
	local side = sidebar(w)
	side.mounts["roundhouse-indicator"].click("ind")
	local pop = side.mounts["roundhouse-popover"]
	pop.click(ctl(pop, "stop"))
	same(side.newBlocks[1].args, { "ctl", "stop", ALPHA }, "the args")
	local calls = #w.calls
	local b = w.open(5, side.newBlocks[1].args)
	w.flush()
	eq(entry(b.mount), ALPHA, "alpha")
	yes(b.mount.node(DIALOG), "Stop's dialog")
	eq(#w.calls, calls, "nothing run")
	-- Pause: the open block hears it as an event and asks the loop, checking what the answer offers
	side.panes, side.tabOf[5] = { 5 }, 1
	side.mounts["roundhouse-indicator"].click("ind")
	pop = side.mounts["roundhouse-popover"]
	pop.click(ctl(pop, "pause"))
	same(side.events[1], { pane = 5, ev = { ev = "action", act = "ctl", value = `pause {ALPHA}` } }, "handed to the open block")
	b.event(side.events[1].ev)
	eq(#w.callsWith("--pause"), 1, "the loop asked to pause")
end)

case("a sidebar press on a project no longer listed says so and opens nothing", function(w)
	scene(w, "route")
	local side = sidebar(w)
	local m = popover(side)
	local key = row(m, "alpha", "projects/")
	w.say(w.children[1], FIXTURES["route-long"]) -- another set of projects: alpha's folder is gone
	m.click(key)
	eq(side.toasts[#side.toasts].text, "That project is no longer listed", "said")
	eq(#side.newBlocks + #side.events, 0, "nothing opened or told")
end)

-- ---- long folders

case("long folders: a request opens its Project block and a project's row is found within Tern's 128-byte UI keys", function(w)
	w.kv.set("projects", { { path = "/private/var/tmp/roundhouse-tern-501/12860-sPCAQ2/projects/alpha" }, { path = "/private/var/tmp/roundhouse-tern-501/12860-sPCAQ2/projects/beta" } })
	w.load("host")
	w.flush()
	local answer = decode(FIXTURES["route-long"])
	w.say(w.children[1], FIXTURES["route-long"])
	local b = w.open(5, { "item", answer.shell.needs[1].id })
	w.flush()
	eq(#urls(w), 1, "the request's Project block") -- the fake, as Tern, refuses a key past 128 bytes
	b.event({ ev = "action", act = "project", value = answer.shell.projects[1].dir })
	eq(entry(b.mount), answer.shell.projects[1].dir, "its row")
	b.event({ ev = "action", act = "back" })
	eq(entry(b.mount), "overview", "the Overview")
end)

-- ---- the dashboard's own presses

case("an open of a running session with no tab goes to its details dialog; a need opens its Project block, a second click on the same project reuses it", function(w)
	scene(w, "route")
	local b = w.open(5)
	w.flush()
	local function open(kind: string, value: string)
		b.event({ ev = "open", value = `{b.mount.model.rev}\n{kind}\n{value}` })
	end
	open("item", "run r1")
	eq(entry(b.mount), ALPHA, "alpha")
	yes(b.mount.node(DIALOG), "its details dialog")
	eq(#w.newBlocks, 0, "no other block")
	open("need", "ask /r/beta#q1")
	same(urls(w), { PROJECT .. "%2Fr%2Fbeta/need/" .. Q1 }, "q1's Project block")
	local pb = w.open(6, { "open", BETA, "need", "ask /r/beta#q1" }, nil, "project")
	w.flush()
	open("need", "ask /r/beta#q1")
	same(urls(w)[2], "roundhouse://focus/6", "the open block shown instead")
	eq(#urls(w), 2, "no second block asked for")
	eq(pb.mount.model.go.seq, 2, "and handed the go")
end)

-- ---- project identity: the same issue id in two projects, a reordered list, two Project mounts, stale presses

local BETAQ = "%2Fr%2Fbeta"

-- The newest go a Project block was handed, or nil.
local function goOf(pb: any): any
	return pb.mount.model.go
end

case("the same issue id in two projects: the dashboard's press, Find… and a lens link each reach the Project block of the project they name; the other project's open block is left alone", function(w)
	scene(w, "route-dup")
	local b = w.open(5)
	w.tabOf[5] = 1
	local pa = w.open(6, { "open", ALPHA }, nil, "project")
	local pb = w.open(7, { "open", BETA }, nil, "project")
	w.flush()
	local a0 = goOf(pa)
	-- an Activity row's press, as the dashboard sends it: beta's u1, by folder and id
	b.event({ ev = "open", value = `{b.mount.model.rev}\nissue\n{BETA}\nu1` })
	eq(urls(w)[#urls(w)], "roundhouse://focus/7", "beta's own block shown")
	same({ goOf(pb).tab, goOf(pb).issue }, { "issues", "u1" }, "and handed beta's u1")
	same(goOf(pa), a0, "alpha's block untouched")
	-- Find… on alpha's u1: its project's block, the one in pane 6
	w.commands.find.run(w.cx)
	local item = nil
	for _, it in w.picks[#w.picks].opts.items do
		if string.find(it.label, "Untangle the keys", 1, true) then
			item = it
		end
	end
	w.picks[#w.picks].cb(assert(item, "Find… lists alpha's u1"), nil, w.cx)
	w.advance(300)
	eq(urls(w)[#urls(w)], "roundhouse://focus/6", "alpha's own block shown")
	same({ goOf(pa).issue, goOf(pb).seq }, { "u1", goOf(pb).seq }, "alpha's block handed its u1, beta's not handed another")
	local bseq = goOf(pb).seq
	-- a lens row's link naming beta's folder
	w.link({ url = `roundhouse://issue/{BETAQ}/u1`, pane = 3 }, w.cx)
	w.advance(300)
	eq(urls(w)[#urls(w)], "roundhouse://focus/7", "beta's block again")
	eq(goOf(pb).seq, bseq + 1, "handed one more go")
	eq(#w.newBlocks, 0, "no block opened for any of it")
end)

case("a reordered list: once beta moves above alpha, a project's row, a session and a request still reach their own project by folder", function(w)
	scene(w, "route-dup")
	local b = w.open(5)
	w.flush()
	b.event({ ev = "proj", value = encode({ op = "move", dir = BETA, by = -1 }) })
	eq(w.kv.get("projects")[1].path, BETA, "beta first in the list")
	w.say(w.children[1], FIXTURES["route-moved"])
	w.flush()
	eq(b.mount.model.shell.projects[1].dir, BETA, "and first on the table")
	b.event({ ev = "action", act = "project", value = "/r/alpha/.worktrees/c1" })
	eq(entry(b.mount), ALPHA, "a worktree's folder: alpha")
	eq(b.mount.focused, ROW, "alpha's own row focused")
	b.event({ ev = "open", value = `{b.mount.model.rev}\nitem\nrun r1` })
	has(b.mount.text(), "alpha · Regular slot · c1", "r1's details, alpha's")
	b.event({ ev = "open", value = `{b.mount.model.rev}\nneed\nask /r/beta#q1` })
	b.event({ ev = "open", value = `{b.mount.model.rev}\nissue\n{ALPHA}\nu1` })
	same(urls(w), { PROJECT .. BETAQ .. "/need/" .. Q1, PROJECT .. A .. "/issue/u1" }, "q1 in beta's block, u1 in alpha's")
end)

case("stale presses: an open or a control on a model since replaced runs nothing and says so; a session's details an entry point opened don't open again after a reload", function(w)
	scene(w, "route")
	local b = w.open(5)
	w.flush()
	local old = b.mount.model.rev
	w.say(w.children[1], FIXTURES["route-dup"]) -- beta's u1 arrives: a new model
	w.flush()
	yes(b.mount.model.rev ~= old, "the model moved on")
	b.event({ ev = "open", value = `{old}\nissue\n{ALPHA}\nu1` })
	eq(w.toasts[#w.toasts].text, "That changed before your click", "said")
	b.event({ ev = "act", value = `{old}\nctl\n{ALPHA}\npause` })
	same({ #urls(w), #w.callsWith("--pause") }, { 0, 0 }, "nothing opened or run")
	-- an entry point's session details, followed once; a reload starts from the page, not that go again
	b.event({ ev = "action", act = "item", value = "run r1" })
	yes(b.mount.node(DIALOG), "r1's details")
	b.mount.press("escape")
	eq(b.mount.node(DIALOG), nil, "closed")
	local saved = b.saved
	w.close(5)
	local again = w.open(5, nil, saved)
	w.flush()
	eq(entry(again.mount), ALPHA, "the page kept")
	eq(again.mount.node(DIALOG), nil, "the details not opened again")
end)

-- ---- the host's inbox

case("the inbox: a request is applied once and deleted; a stale one, one for a pane with no block and a malformed one are dropped and deleted", function(w)
	scene(w, "route")
	local b = w.open(5)
	w.flush()
	local dir = "/state/plugin-data/roundhouse/inbox/"
	local now = fake.EPOCH + w.now // 1000
	local function file(name: string, doc: any)
		w.files[dir .. name] = if type(doc) == "string" then doc else encode(doc)
	end
	file("1-a.json", { pane = 5, at = now - 60, ev = { ev = "action", act = "project", value = ALPHA } }) -- stale
	file("2-b.json", { pane = 9, at = now, ev = { ev = "action", act = "project", value = ALPHA } }) -- no such block
	file("3-c.json", "{ torn")
	file("4-d.json", { pane = 5, at = now, ev = { ev = "run", act = "x" } }) -- not an action
	w.advance(300)
	eq(entry(b.mount), "overview", "none applied")
	file("5-e.json", { pane = 5, at = fake.EPOCH + w.now // 1000, ev = { ev = "action", act = "project", value = ALPHA } })
	w.advance(300)
	eq(entry(b.mount), ALPHA, "a fresh request for the open pane applied")
	for _, n in { "1-a", "2-b", "3-c", "4-d", "5-e" } do
		eq(w.files[dir .. n .. ".json"], nil, `{n} deleted`)
	end
end)
