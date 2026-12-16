--!strict
-- What the native dashboard (tern/ui/dashboard/main.luau, mounted in the roundhouse package's `loops` block) draws that the other
-- dashboard case files don't pin, on the fake SDK: a check waiting for the verification lock, a project at a path with
-- a # in it, projects sharing a folder name, a kept navigation the block cleans, and projects whose state can't be read.
-- Their tower answers are fixtures of cases-service.fixtures.js (towerView output), which the whole run shares.
local fake, FIXTURES = ...
local eq, same, yes, has, lacks = fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local decode, encode = fake.jsonDecode, fake.jsonEncode
local function case(name: string, run: (any) -> ())
	fake.case("dashboard-more: " .. name, run)
end

local DRY = { status = 1, stdout = '{"error":"no preview here"}' } -- a running loop's preview: not what these cases are about

-- The host half with `projects` listed, a block open in pane 5 and its watcher started, answered with `fixture`:
-- (block, watcher).
local function scene(w: any, projects: { string }, fixture: string?): (any, any)
	w.respond(function(call)
		return if table.find(call.argv, "--dry-run") then DRY else nil
	end)
	local list = {}
	for _, p in projects do
		table.insert(list, { path = p })
	end
	w.kv.set("projects", list)
	w.load("host")
	local b = w.open(5)
	w.flush()
	local watcher = w.children[1]
	if fixture then
		yes(FIXTURES[fixture], `no fixture {fixture}`)
		w.say(watcher, FIXTURES[fixture])
	end
	return b, watcher
end

local function go(b: any, dir: string)
	b.event({ ev = "action", act = "project", value = dir })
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

-- ---- a check waiting for the verification lock

case("a check waiting for the verification lock shows with its holder and place in line, and the wait clears when its check starts or is cancelled", function(w)
	local dir = "/r/omicron"
	local b, watcher = scene(w, { dir }, "mainb-verify-waits")
	go(b, dir)
	local text = b.mount.text()
	eq(count(text, "waiting for verification"), 2, "two waits in the Sessions cards")
	has(text, "runs the check · 4 min", "the holder's card")
	has(text, "Publish omicron", "the merge's session card")
	has(text, "waits for the check, 1st in line · 12 min · held by check by hand (4 min)", "the merge's card")
	has(text, "waits for the check, 2nd in line · 18 min · held by check by hand (4 min)", "the third check's card")
	-- the third check is cancelled: its card goes
	w.say(watcher, FIXTURES["mainb-verify-cancelled"])
	text = b.mount.text()
	eq(count(text, "waiting for verification"), 1, "one wait left")
	lacks(text, "2nd in line", "the cancelled wait")
	-- the holder finishes and the merge's check starts: its card says checking
	w.say(watcher, FIXTURES["mainb-verify-started"])
	text = b.mount.text()
	lacks(text, "waiting for verification", "no wait left")
	has(text, "checking", "the merge's card")
	has(text, "runs the check · 0 min", "the merge's card")
end)

case("in machine scope a waiting check names every held slot, another repo's by its repo", function(w)
	local dir = "/r/chi"
	local b = scene(w, { dir }, "mainb-verify-machine")
	go(b, dir)
	local text = b.mount.text()
	has(text, "waits for the check, 1st in line · 0 min · 2 of 2 slots held: psi t7 (0 min), check by hand (0 min)", "the session's wait")
	has(text, "runs the check · 0 min", "its second line")
end)

-- ---- a path with # in it

case("a project at a path with # in it has its questions answered in its own directory: the reply names the question, not a part of the path", function(w)
	local dir = "/r/c#-app"
	local b = scene(w, { dir }, "mainb-hash")
	local id = `ask {dir}#q1`
	b.event({ ev = "need", value = encode({ op = "reply", id = id, text = "Plum" }) })
	local reply = w.callsWith("reply")
	eq(#reply, 1, "reply runs")
	same({ table.unpack(reply[1].argv, 3) }, { "reply", "q1", "-m", "Plum" }, "the reply's arguments")
	eq(reply[1].cwd, dir, "the reply's directory")
	w.reply(reply[1], { status = 0 })
	w.flush()
end)

-- ---- projects that share a folder name

case("two projects with the same folder name are told apart by their paths, each page listing only its own session", function(w)
	local b = scene(w, { "/r/work/app", "/r/side/app" }, "views_samename")
	for _, x in { { "/r/side/app", "s1 work", "w1 work" }, { "/r/work/app", "w1 work", "s1 work" } } do
		go(b, x[1])
		local text = b.mount.text()
		has(text, x[1], "the page's head")
		has(text, x[2], `{x[1]}'s session`)
		lacks(text, x[3], `{x[1]}'s page`)
	end
end)

-- ---- a kept navigation

case("a block opened with a kept rail share draws it there, held to the rail's bounds; a share that isn't a number is the default", function(w)
	w.kv.set("dashboard", { entry = "overview", tab = "", rail = 3000 })
	local b = scene(w, { "/r/alpha" }, "service overview")
	eq(b.mount.model.nav.rail, 3000, "the kept share")
	w.close(5)
	w.kv.set("dashboard", { entry = "overview", tab = "", rail = 99999 })
	eq(w.open(5).mount.model.nav.rail, 5000, "held to its widest")
	w.close(5)
	w.kv.set("dashboard", { entry = "overview", tab = "", rail = "wide" })
	eq(w.open(5).mount.model.nav.rail, nil, "the default split")
end)

-- ---- projects whose state can't be read

case("a project that can't be read is listed, drawn as an error and counted nowhere: the head and the dock say the answer is partial, Needs you lists it as unknown with why, and a cost it can't know is never $0", function(w)
	local b = scene(w, { "/r/alpha", "/r/beta", "/r/delta", "/r/gamma" }, "service overview")
	local text = b.mount.text()
	has(text, "4 projects · 2 loops running partial · gamma, delta not fully read", "the head")
	has(text, "Busy 2/5 2 loops running", "the stats count only what was read")
	has(text, "Spent today $2.25+ 2 sessions · 1 cost unknown", "an unknown cost is a floor, never $0")
	has(text, "delta error gamma 0/? · not set up (partial)", "the rail")
	has(text, "$2.25+ today partial · gamma, delta not fully read", "the dock")
	w.close(5)
	w.kv.set("dashboard", { entry = "needs", tab = "", rail = 2400 })
	text = w.open(5).mount.text()
	has(text, "2 items · oldest 12m", "only what was read counts as needing you")
	has(text, "delta unknown delta delta · ENOTDIR: not a directory, scandir '/r/delta/.git/roundhouse/runs'", "delta, unknown, with why")
	has(text, "gamma unknown gamma gamma · Unreadable state: /r/gamma/.git/roundhouse/runs/torn.json", "gamma, unknown, with why")
	w.close(5)
	w.kv.set("dashboard", { entry = "/r/delta", tab = "sessions", rail = 2400 })
	text = w.open(5).mount.text()
	has(text, "delta error /r/delta", "delta's page")
	has(text, "Slots ? not read Main unknown", "nothing read of it is a figure")
end)
