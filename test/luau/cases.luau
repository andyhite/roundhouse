--!strict
-- The plugin's cases on the fake SDK (test/luau/fake-tern.luau), one fresh world each. FIXTURES are real
-- towerView answers (src/tower-view.js), computed by test/luau/run.js: what `roundhouse tower --watch` prints.
local fake, FIXTURES = ...
local case, eq, same, yes, has, lacks = fake.case, fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local decode = fake.jsonDecode

local DIR = "/r/alpha"

-- The host half loaded with one listed project and a block open in pane 5, its watcher started and the tower
-- answer `fixture` drawn: (block, watcher). A running loop's preview (`roundhouse --dry-run --json`) answers that it
-- can't: these cases aren't about it.
local function hostScene(w: any, fixture: string): (any, any)
	w.respond(function(call)
		return if table.find(call.argv, "--dry-run") then { status = 1, stdout = '{"error":"no preview here"}' } else nil
	end)
	w.kv.set("projects", { { path = DIR } })
	w.load("host")
	local b = w.open(5)
	w.flush() -- the watcher starts on the next tick
	eq(#w.children, 1, "watchers started")
	local watcher = w.children[1]
	same({ watcher.argv[3], watcher.argv[4] }, { "tower", "--watch" }, "the watcher's command")
	yes(table.find(watcher.argv, DIR), "the watcher is given the listed project")
	w.say(watcher, FIXTURES[fixture])
	return b, watcher
end

-- ---- a view: Needs you rows from a tower answer

case("Needs you lists the answer's question and waiting agent, each with its kind's icon and what it asks", function(w)
	local b = hostScene(w, "running")
	lacks(b.text("main"), "Red or blue?", "the Overview's Projects view")
	b.event({ ev = "select", id = "main.frame.page.nav", item = "needs" })
	local main = b.text("main")
	for _, t in { "help", "Which colour?", "q1", "Red or blue?", "message", "Fix the widget", "g1", "Proceed?" } do
		has(main, t, "the Needs you inbox")
	end
end)

-- ---- a control: Stop's confirm modal

-- Selects alpha's card and picks Stop… in its "…" menu: the modal opens in the layer with both choices and Cancel.
local function openStop(w: any, b: any)
	local row = b.state.data.sections[1].row.id
	b.event({ ev = "select", item = row })
	lacks(b.text("layer"), "Let them finish", "the layer before Stop")
	b.choose("main", "stop", row)
	local dock = b.text("layer")
	for _, t in { "Stop alpha's loop?", "Let them finish", "Stop now", "Cancel" } do
		has(dock, t, "Stop's modal")
	end
	eq(#w.callsWith("--stop"), 0, "runs before a choice")
end

local function stopRan(w: any, b: any, watcher: any, want: { string })
	local runs = w.callsWith("--stop")
	eq(#runs, 1, "stop runs")
	local argv = runs[1].argv
	same({ table.unpack(argv, 3) }, want, "the stop's arguments")
	eq(argv[2], "/plugin/bin/roundhouse", "the stop's program")
	eq(runs[1].cwd, DIR, "the stop's directory")
	local before = #watcher.writes
	w.reply(runs[1], { status = 0 })
	w.flush()
	eq(#watcher.writes, before + 1, "the watcher asked again after the stop")
	lacks(b.text("layer"), "Let them finish", "the layer after the choice")
end

case("Stop's Let them finish runs roundhouse --stop in the project", function(w)
	local b, watcher = hostScene(w, "running")
	openStop(w, b)
	b.press("layer", "stop")
	stopRan(w, b, watcher, { "--stop" })
end)

case("Stop's Stop now runs roundhouse --stop --now in the project", function(w)
	local b, watcher = hostScene(w, "running")
	openStop(w, b)
	b.press("layer", "stop-now")
	stopRan(w, b, watcher, { "--stop", "--now" })
end)

case("Stop's modal and the selected card stay through a resize across the rail's width, and Let them finish then still runs", function(w)
	local b, watcher = hostScene(w, "running")
	openStop(w, b)
	local sel = b.state.sel
	for _, cols in { 100, 220, 120 } do
		b.cx.cols = cols
		has(b.text("layer"), "Let them finish", `the modal at {cols} columns`)
		eq(b.state.sel, sel, `the selection at {cols} columns`)
	end
	eq(#w.callsWith("--stop"), 0, "nothing ran on the resizes")
	b.press("layer", "stop")
	stopRan(w, b, watcher, { "--stop" })
end)

-- ---- a poll: the watcher's backstop on the virtual clock

case("the watcher gets its inputs again every 10 s, the backstop", function(w)
	local _, watcher = hostScene(w, "running")
	eq(#watcher.writes, 0, "writes as it starts")
	w.advance(9999 - w.now)
	eq(#watcher.writes, 0, "writes before 10 s")
	w.advance(1)
	eq(#watcher.writes, 1, "writes at 10 s")
	local line = decode(watcher.writes[1])
	yes(type(line.at) == "number" and line.at > 0, "the line's at")
	yes(table.find(line.args, "--project") and table.find(line.args, DIR), "the line names the listed project")
	w.advance(10000)
	eq(#watcher.writes, 2, "writes at 20 s")
	yes(decode(watcher.writes[2]).at > line.at, "each line has a later at")
end)

-- ---- the window half: the status-line segment

-- The window half loaded with kv `tower` as the host leaves it for `fixture`, and an agent in pane 7.
local function windowScene(w: any, fixture: string, state: string)
	local data = decode(FIXTURES[fixture])
	w.kv.set("tower", { sessions = data.sessions, status = data.status, carly = data.carly })
	w.agents = { { pane = 7, state = state, last_message = "Proceed?" } }
	w.load("window")
	w.flush()
end

case("the status line shows a running loop's segments in its repo and below it, nothing elsewhere", function(w)
	windowScene(w, "running", "working")
	yes(w.status, "a status formatter")
	for _, cwd in { DIR, DIR .. "/src/deep" } do
		local segs = w.status({ pane = 3, cwd = cwd })
		yes(segs, `segments in {cwd}`)
		eq(segs[1].text, "alpha 1/2 busy", `the first segment in {cwd}`)
		eq(segs[1].command, "plugin.roundhouse.loops", "the segment's command")
	end
	eq(w.status({ pane = 3, cwd = "/r/alphabet" }), nil, "segments in a sibling folder")
	eq(w.status({ pane = 3, cwd = "/home/u" }), nil, "segments elsewhere")
	eq(w.status({ pane = 3 }), nil, "segments with no cwd")
end)
