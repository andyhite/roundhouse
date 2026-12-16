--!strict
-- The plugin's cases on the fake SDK (test/luau/fake-tern.luau), one fresh world each. FIXTURES are real
-- towerView answers (src/tower/tower-view.js), computed by test/luau/run.js: what `roundhouse tower --watch` prints.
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

case("Needs you lists the answer's question and waiting agent, each with what it asks", function(w)
	local b = hostScene(w, "running")
	lacks(b.mount.text(), "Red or blue?", "the Overview")
	b.event({ ev = "action", act = "item", value = "ask /r/alpha#q1" })
	local main = b.mount.text()
	for _, t in { "Which colour?", "Red or blue?", "Fix the widget", "Proceed?" } do
		has(main, t, "the Needs you inbox")
	end
end)

-- ---- a control: Stop's confirm strip

-- The key of the node in the mount whose key ends with `tail`.
local function keyEnding(m: any, tail: string): string
	local found: string? = nil
	local function walk(n: any)
		if string.sub(n.key, -#tail) == tail then
			found = n.key
		end
		for _, c in n.children do
			walk(c)
		end
	end
	walk(m.node(""))
	return found :: string
end

-- Asks for Stop on alpha as the window does: the strip opens in its page with both choices and Cancel, running nothing.
local function openStop(w: any, b: any)
	local m = b.mount
	lacks(m.text(), "Let them finish", "the page before Stop")
	b.event({ ev = "action", act = "ctl", value = "stop " .. DIR })
	for _, t in { "Stop alpha's loop?", "Let them finish", "Stop now", "Cancel" } do
		has(m.text(), t, "Stop's strip")
	end
	eq(#w.callsWith("--stop"), 0, "runs before a choice")
end

local function stopRan(w: any, watcher: any, want: { string })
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
end

case("Stop's Let them finish runs roundhouse --stop in the project", function(w)
	local b, watcher = hostScene(w, "running")
	openStop(w, b)
	b.mount.click(keyEnding(b.mount, "/confirm/actions/stop"))
	stopRan(w, watcher, { "--stop" })
	lacks(b.mount.text(), "Let them finish", "the strip after the choice")
end)

case("Stop's Stop now runs roundhouse --stop --now in the project", function(w)
	local b, watcher = hostScene(w, "running")
	openStop(w, b)
	b.mount.click(keyEnding(b.mount, "/confirm/actions/stop-now"))
	stopRan(w, watcher, { "--stop", "--now" })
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
	w.kv.set("indicator", false) -- the segment is off while this window's indicator is mounted, as it is by default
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
