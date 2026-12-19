--!strict
-- The loops cases on the fake SDK (test/tern/fake-tern.luau): what the block runs for a project's loop (argv, cwd, env),
-- what it shows for towerView's and `roundhouse --dry-run --json`'s answers, and what the host does about a loop
-- process's start and exit (supervise's answers, the process_exit event). The tower answers are real towerView output
-- (test/tern/host/loops.fixtures.js); supervise's and the dry run's answers are the case's (the CLI's own decisions are
-- supervision.test.js's supervision, loop-*.test.js's dry-run tests and cli.test.js's Restart).
local fake, FIXTURES = ...
local eq, same, yes, has, lacks = fake.eq, fake.same, fake.yes, fake.has, fake.lacks
-- every case name starts with `loops: `, the filter that runs this file's cases alone
local function case(name: string, run: (any) -> ())
	fake.case("loops: " .. name, run)
end
local decode, encode = fake.jsonDecode, fake.jsonEncode

local DIR = "/r/alpha"
local BIN = "/plugin/bin/roundhouse"
local PATH = "/usr/bin:/bin" -- the host's PATH for its processes when none of bun's usual folders exist
local EPOCH_MS = 1800000000 * 1000

-- What the real CLI always sends as `notChecked` (src/loop/dry-run.ts:110, no route configured): the panel must not show it.
local NOT_CHECKED = "whether a generator would wait for a running one (clash detection needs the judge model)"

-- A dry run's answer (`roundhouse --dry-run --json`): { slots, inUse, main, paused, launch, skipped, notChecked }.
local function plan(slots: number, o: any?): any
	local p = { slots = slots, inUse = {}, main = {}, paused = false, launch = {}, skipped = {}, notChecked = NOT_CHECKED }
	for k, v in o or {} do
		p[k] = v
	end
	return p
end

-- The slot count a dry run was asked for (--slots N), else `default`.
local function slotsOf(call: any, default: number): number
	local at = table.find(call.argv, "--slots")
	return if at then tonumber(call.argv[at + 1]) :: number else default
end

-- supervise's whole answer for a decision d (supervision()'s act, delay, quick, args, error) about ask p at now: what
-- bookkeeping() in src/projects/supervise.ts adds (keep, set, wake, launch, warn), which supervise.test.js covers; the host applies it.
local function book(p: any, d: any, now: number): any
	local was = { backoff = p.backoff or 0, quick = p.quick or 0, due = p.due, retrying = nil :: number? }
	local out, set = table.clone(d), {}
	if p.restart ~= nil and d.act ~= "restarting" and d.act ~= "retry" then
		set.restart = false
	end
	local keep: any = was
	if d.act == "retry" then
		keep = { backoff = was.backoff, quick = was.quick, due = was.due, retrying = p.retrying or now }
	elseif d.act == "stopped" or d.act == "failed" then
		set.run, keep, out.warn = false, {}, d.error
	elseif d.act == "start" then
		local due = was.due or now + d.delay
		if was.due == nil and d.delay > 0 then
			out.wake = d.delay
		end
		if now >= due then
			set.since, set.pid, out.launch = now, false, true
			keep = { backoff = d.delay, quick = d.quick or 0 }
		else
			keep = { backoff = was.backoff, quick = was.quick, due = due }
		end
	elseif d.act ~= "restarting" then
		keep = { backoff = was.backoff, quick = was.quick }
		if d.act == "running" and p.since == nil then
			set.since = now
		end
	end
	out.keep = keep
	if next(set) ~= nil then
		out.set = set
	end
	return out
end

-- The host half loaded with `projects` listed (default: alpha) and a block open in pane 5, its watcher started and the
-- tower answer `fixture` drawn. Every process the block runs is answered here but the controls' (--pause, --stop, …,
-- --slots) and the projects setup's: the case replies to those after looking at what ran.
--   S.sup(ask) -> decision: supervision()'s decision for each project asked about (default: running), answered as book's
--   S.plans[n] / S.dry(call): the dry run's answer at n slots (default: launches nothing); S.loopSlots and
--   S.loopPaused: what the running loop's own lock says; S.hold: dry runs wait for the case's reply
--   opts.paths: the folders that exist (default /usr/bin and /bin), opts.path: the PATH the host then builds
local function scene(w: any, fixture: string?, opts: any?): any
	local o = opts or {}
	local S: any = { asks = {}, plans = {}, w = w, loopSlots = 2, loopPaused = false, hold = false, path = o.path or PATH }
	for path, entries in o.paths or { ["/usr/bin"] = {}, ["/bin"] = {} } do
		w.paths[path] = entries
	end
	w.kv.set("projects", o.projects or { { path = DIR } })
	function S.entry(dir: string): any
		for _, p in w.kv.get("projects") do
			if p.path == dir then
				return p
			end
		end
		return nil
	end
	w.respond(function(call)
		local a = call.argv
		if a[3] == "--dry-run" then
			if S.hold then
				return nil
			elseif S.dry then
				return S.dry(call)
			end
			local n = slotsOf(call, S.loopSlots)
			local p = S.plans[n] or plan(n)
			if S.loopPaused and not table.find(call.argv, "--slots") then
				p = plan(n, { paused = true, inUse = p.inUse })
			end
			return { stdout = encode(p) }
		elseif a[3] == "supervise" then
			local ask = decode(a[5])
			table.insert(S.asks, ask)
			local out, now = {}, EPOCH_MS + w.now
			for _, p in ask do
				table.insert(out, book(p, if S.sup then S.sup(p) else { dir = p.dir, act = "running" }, now))
			end
			return { stdout = encode({ now = now, projects = out }) }
		elseif a[3] == "tower" and a[4] == "--forget" then
			return { status = 0 }
		end
		return nil
	end)
	if o.window then
		w.load("window") -- first, so the host's callbacks (which the fake gives a window cx only while the window is the last half loaded) get none
	end
	w.load("host")
	S.b = w.open(5)
	w.flush() -- the watcher starts on the next tick
	S.watcher = w.children[1]
	function S.answer(name: string)
		w.say(S.watcher, FIXTURES[name])
		w.flush()
	end
	-- Shows a project's page (alpha's by default).
	function S.select(dir: string?)
		S.b.event({ ev = "action", act = "project", value = dir or DIR })
	end
	-- Presses a control as the UI sends it, on the model it last drew: act "<rev>\n<kind>\n<dir>\n<arg>".
	function S.press(kind: string, dir: string, arg: any)
		S.b.event({ ev = "act", value = `{S.b.mount.model.rev}\n{kind}\n{dir}\n{arg}` })
	end
	-- What the block's page shows.
	function S.text(): string
		return S.b.mount.text()
	end
	-- The shell's launch preview (work.preview) as the model hands it to the UI.
	function S.preview(): any
		return S.b.mount.model.work.preview
	end
	-- The args of the last line the host wrote to the watcher.
	function S.lastArgs(): any
		return decode(S.watcher.writes[#S.watcher.writes]).args
	end
	-- The one run of a control word (--pause, --stop, …) so far: its argv's tail, program, cwd, env and timeout checked,
	-- left for the case to reply to.
	-- The runs of a control word (--pause, --stop, --slots, …): the dry runs' --slots argument isn't one.
	function S.runs(word: string): { any }
		local out = {}
		for _, c in w.callsWith(word) do
			if c.argv[3] == word then
				table.insert(out, c)
			end
		end
		return out
	end
	function S.ran(word: string, want: { string }, dir: string?): any
		local runs = S.runs(word)
		eq(#runs, 1, `runs of {word}`)
		local call = runs[1]
		eq(call.argv[2], BIN, `{word}'s program`)
		same({ table.unpack(call.argv, 3) }, want, `{word}'s arguments`)
		eq(call.cwd, dir or DIR, `{word}'s directory`)
		eq(call.env.PATH, S.path, `{word}'s PATH`)
		eq(call.timeout, 15000, `{word}'s timeout`)
		return call
	end
	-- Replies to a control's run and lets the host's follow-up (its next watcher input) happen: how many inputs it wrote.
	function S.finish(call: any, reply: any): number
		local before = #S.watcher.writes
		w.reply(call, reply)
		w.flush()
		return #S.watcher.writes - before
	end
	if o.before then
		o.before(S)
	end
	if fixture then
		S.answer(fixture)
	end
	return S
end

local function issue(id: string, title: string): any
	return { role = "generator", id = id, title = title }
end

-- The dry runs asked so far.
local function dryRuns(w: any): { any }
	return w.callsWith("--dry-run")
end

-- ---- Pause and Resume

case("Pause and Resume run roundhouse --pause and --resume in the project, one at a time, and the page follows the loop's answer", function(w)
	local S = scene(w, "loops-running")
	S.select()
	has(S.text(), "Running", "the running loop's row")
	lacks(S.text(), "Resume", "the running loop's page")

	S.press("ctl", DIR, "pause")
	local pause = S.ran("--pause", { "--pause" })
	S.press("ctl", DIR, "pause") -- the loop's control is running: a second press does nothing
	eq(#w.callsWith("--pause"), 1, "pause runs while one is running")
	eq(w.toasts[#w.toasts].text, "That's already on its way", "said")
	yes(S.finish(pause, { status = 0 }) >= 1, "the watcher asked again after Pause")

	S.answer("loops-paused")
	has(S.text(), "Resume", "the paused loop's page")
	has(S.text(), "alpha /r/alpha Paused", "the paused loop's page")
	S.press("ctl", DIR, "resume")
	local resume = S.ran("--resume", { "--resume" })
	yes(S.finish(resume, { status = 0 }) >= 1, "the watcher asked again after Resume")
	S.answer("loops-running")
	has(S.text(), "Running", "the resumed loop's page")
	lacks(S.text(), "Resume", "the resumed loop's page")
end)

case("a failed Pause shows roundhouse's error in the page and runs again on the next press", function(w)
	local S = scene(w, "loops-running")
	S.select()
	S.press("ctl", DIR, "pause")
	S.finish(S.ran("--pause", { "--pause" }), { status = 1, stderr = "No loop is running here.\n" })
	has(S.text(), "No loop is running here.", "the page")
	S.press("ctl", DIR, "pause")
	eq(#w.callsWith("--pause"), 2, "pause runs after a failed one")
	w.reply(w.callsWith("--pause")[2], { status = 0 })
	w.flush()
	lacks(S.text(), "No loop is running here.", "the page once a control runs")
end)

-- ---- Stop

case("Stop's Let them finish runs --stop and the project is no longer kept running; asking for Stop runs nothing", function(w)
	local S = scene(w, "loops-running", { projects = { { path = DIR, run = true } } })
	S.select()
	eq(S.entry(DIR).run, true, "kept running before Stop")
	S.b.event({ ev = "action", act = "ctl", value = "stop " .. DIR }) -- the page's strip asks first
	eq(#w.callsWith("--stop"), 0, "runs before a choice")
	S.press("ctl", DIR, "stop")
	local stop = S.ran("--stop", { "--stop" })
	eq(S.entry(DIR).run, true, "kept running until the stop succeeds")
	yes(S.finish(stop, { status = 0 }) >= 1, "the watcher asked again after the stop")
	eq(S.entry(DIR).run, nil, "kept running after the stop")
	-- the page says what it keeps: --keep until a poll shows the loop running again
	yes(table.find(S.lastArgs(), "--keep"), "the watcher's inputs keep the stopped project")
end)

case("Stop now runs roundhouse --stop --now with its 15 s limit, and a stop that fails leaves the project kept running", function(w)
	local S = scene(w, "loops-running", { projects = { { path = DIR, run = true } } })
	S.select()
	S.press("ctl", DIR, "stop-now")
	local call = S.ran("--stop", { "--stop", "--now" })
	S.finish(call, { status = 1, stderr = "Couldn't signal loop 4242: EPERM\n" })
	eq(S.entry(DIR).run, true, "kept running after a failed stop")
	has(S.text(), "Couldn't signal loop 4242: EPERM", "the page")
end)

case("a stopped project's kept state follows the polls: kept while stopped, dropped once its loop runs again", function(w)
	local S = scene(w, "loops-running", { projects = { { path = DIR, run = true } } })
	S.select()
	S.press("ctl", DIR, "stop")
	S.finish(S.ran("--stop", { "--stop" }), { status = 0 })
	S.answer("loops-draining")
	w.advance(10000)
	yes(table.find(S.lastArgs(), "--keep"), "kept while it drains")
	S.answer("loops-stopped")
	w.advance(10000)
	yes(table.find(S.lastArgs(), "--keep"), "kept once it stopped")
	S.answer("loops-running")
	w.advance(10000)
	lacks(table.concat(S.lastArgs(), " "), "--keep", "the watcher's inputs after the loop runs again")
end)

case("while a loop drains only Stop now is offered: Let them finish runs nothing; a loop that exited by itself offers neither", function(w)
	local S = scene(w, "loops-draining")
	S.select()
	S.press("ctl", DIR, "stop")
	eq(#w.callsWith("--stop"), 0, "Let them finish on a draining loop")
	eq(w.toasts[#w.toasts].text, "That loop no longer offers it", "said")
	S.press("ctl", DIR, "stop-now")
	S.finish(S.ran("--stop", { "--stop", "--now" }), { status = 0 })
	S.answer("loops-stopped")
	S.press("ctl", DIR, "stop-now")
	eq(#w.callsWith("--stop"), 1, "Stop now on a loop that exited")
end)

-- ---- Start's preview: the dry run behind the slot count

-- xi's plans: three ready issues, one needing you and one blocked.
local function xiPlans(S: any)
	local x1, x2, x3 = issue("x1", "Xi x1"), issue("x2", "Xi x2"), issue("x3", "Xi x3")
	local x4 = { id = "x4", title = "Xi x4", why = "held: waiting on you" }
	local x5 = { id = "x5", title = "Xi x5", why = "blocked by x1" }
	S.plans[2] = plan(2, { launch = { x1, x2 }, skipped = { { id = "x3", title = "Xi x3", why = "no free slot (2 slots, 0 in use)" }, x4, x5 } })
	S.plans[3] = plan(3, { launch = { x1, x2, x3 }, skipped = { x4, x5 } })
end

case("a preview runs the dry run at the asked slots in the project and keeps what it would launch and why the rest is skipped, without its notChecked", function(w)
	local S = scene(w, "loops-stopped")
	xiPlans(S)
	S.hold = true
	S.select()
	S.b.event({ ev = "preview", value = DIR .. "\n2" })
	local calls = dryRuns(w)
	eq(#calls, 1, "dry runs when the preview is asked")
	eq(calls[1].argv[2], BIN, "the dry run's program")
	same({ table.unpack(calls[1].argv, 3) }, { "--dry-run", "--json", "--slots", "2" }, "the dry run's arguments")
	eq(calls[1].cwd, DIR, "the dry run's directory")
	eq(calls[1].env.PATH, PATH, "the dry run's PATH")
	eq(calls[1].timeout, 30000, "the dry run's timeout")
	eq(S.preview().busy, true, "busy before the answer")
	w.reply(calls[1], { stdout = encode(S.plans[2]) })
	w.flush()
	local p = S.preview()
	same({ p.dir, p.slots, p.busy }, { DIR, 2, false }, "the preview once answered")
	local text = encode(p.plan)
	for _, s in { "x1", "Xi x1", "x2", "x3", "no free slot (2 slots, 0 in use)", "x4", "held: waiting on you", "x5" } do
		has(text, s, "the preview at 2 slots")
	end
	lacks(text, "notChecked", "the CLI's notChecked is not kept")
	lacks(text, NOT_CHECKED, "the CLI's notChecked text is not kept")
	eq(#w.children, 1, "processes: a preview starts only a dry run, no loop")
end)

case("an answer to an earlier slot count's dry run is dropped once a later press asks for another", function(w)
	local S = scene(w, "loops-stopped")
	S.select()
	S.b.event({ ev = "preview", value = DIR .. "\n2" })
	w.flush()
	S.hold = true
	S.b.event({ ev = "preview", value = DIR .. "\n3" })
	local late = dryRuns(w)[2]
	same({ table.unpack(late.argv, 3) }, { "--dry-run", "--json", "--slots", "3" }, "the first dry run")
	S.b.event({ ev = "preview", value = DIR .. "\n4" }) -- 4, while 3's runs
	w.reply(late, { stdout = encode(plan(3)) })
	w.flush()
	eq(S.preview().slots, 4, "the preview after 3's late answer")
	eq(S.preview().busy, true, "still waiting for 4")
	w.reply(dryRuns(w)[3], { stdout = encode(plan(4)) })
	w.flush()
	same({ S.preview().slots, S.preview().busy, S.preview().plan.slots }, { 4, false, 4 }, "the preview after 4's answer")
end)

case("a preview says why it can't tell what the loop would launch: dry-run's error, a failure with no JSON, its time limit; the next dry run replaces it", function(w)
	local S = scene(w, "loops-stopped")
	S.select()
	local slots = 2
	local function ask(): any
		slots += 1
		S.b.event({ ev = "preview", value = `{DIR}\n{slots}` })
		w.flush()
		return S.preview()
	end
	S.dry = function()
		return { status = 1, stdout = encode({ error = "kata: can't reach the kata daemon" }) }
	end
	has(ask().error, "can't reach the kata daemon", "dry-run's error")
	S.dry = function()
		return { status = 1, stdout = encode({ error = "~/r/alpha/.roundhouse/config.json isn't valid JSON: bad" }) }
	end
	local p = ask()
	has(p.error, ".roundhouse/config.json isn't valid JSON", "the config's error")
	lacks(p.error, "can't reach the kata daemon", "the config's error replaces kata's")
	S.dry = function()
		return { status = 2, stderr = "bun: crashed\n" }
	end
	has(ask().error, "bun: crashed", "a failure with no JSON")
	S.dry = function()
		return { status = 0, timedOut = true }
	end
	has(ask().error, "roundhouse --dry-run timed out after 30 s", "its time limit")
	S.dry = nil
	p = ask()
	eq(p.error, nil, "no error after a working dry run")
	eq(p.plan.slots, slots, "the plan of the working dry run")
end)

-- ---- Start loop: what the host runs, and what it does about the loop's exits

-- supervise's answer for a loop this host started (running), one that exited (start again after 1 s), or none yet.
local function sup(p: any): any
	if p.own then
		return { dir = p.dir, act = "running" }
	end
	return { dir = p.dir, act = "start", delay = if p.exit then 1000 else 0, args = { "run", "--session", "alpha-work", "--slots", tostring(p.slots) } }
end

-- Start loop at `slots` on alpha 150 ms in; returns the scene and the loop's child (w.children[2]).
local function started(w: any, fixture: string?, opts: any?, slots: number?): (any, any)
	local S = scene(w, fixture or "loops-stopped", opts)
	S.sup = sup
	S.select()
	w.advance(150)
	S.press("start", DIR, slots or 2)
	w.flush()
	return S, w.children[2]
end

case("Start loop runs the loop as bun in the project under the plugin's PATH (bun's folders before Tern's), keeping the slots; no pane or tab of its own, even with no bun on Tern's PATH", function(w)
	local HOME = "/home/u"
	local mise = HOME .. "/.local/share/mise/installs/bun"
	local bun, local_bin = HOME .. "/.bun/bin", HOME .. "/.local/bin"
	local S, loop = started(w, "loops-stopped", {
		paths = { [bun] = {}, [mise] = { "1.0.0" }, [mise .. "/1.0.0/bin"] = {}, [local_bin] = {}, ["/usr/bin"] = {}, ["/bin"] = {}, ["/usr/local/bin"] = {} },
		path = `{bun}:{mise}/1.0.0/bin:{local_bin}:/usr/bin:/bin:/usr/local/bin`,
	}, 2)
	eq(#S.asks, 1, "supervise rounds")
	local ask = S.asks[1][1]
	eq(ask.dir, DIR, "supervise's project")
	eq(ask.slots, 2, "supervise's slots")
	eq(ask.own, false, "supervise: this host's process")
	eq(ask.backoff, nil, "supervise's backoff: nothing kept before the first answer")
	eq(ask.exit, nil, "supervise: how its last process ended")
	local calls = w.callsWith("supervise")
	same({ table.unpack(calls[1].argv, 1, 4) }, { "bun", BIN, "supervise", "--projects" }, "supervise's command")
	eq(calls[1].cwd, "/plugin", "supervise runs in the plugin's folder")
	eq(calls[1].timeout, 15000, "supervise's limit")
	yes(loop, "the loop's process")
	same(loop.argv, { "bun", BIN, "run", "--session", "alpha-work", "--slots", "2" }, "the loop's command")
	eq(loop.cwd, DIR, "the loop's directory")
	eq(loop.env.PATH, S.path, "the loop's PATH")
	local entry = S.entry(DIR)
	eq(entry.run, true, "kept running")
	eq(entry.slots, 2, "the kept slots")
	eq(entry.since, EPOCH_MS + 150, "the launch time (after 150 ms)")
	eq(entry.pid, loop.pid, "the loop's pid")
	-- the host's own children: the watcher and the loop; no tab, pane or Tern command
	eq(#w.children, 2, "processes")
	eq(#w.panes, 1, "panes")
	for _, c in w.calls do
		eq(c.argv[1], "bun", "every run is a bun script, never a tern command")
	end
	eq(S.watcher.argv[1], "bun", "the watcher")
	eq(S.watcher.env.PATH, S.path, "the watcher's PATH")
end)

-- Every process the host started (runs and spawns): none goes through /usr/bin/env, and each is a bun script.
local function allBun(w: any)
	local argvs = {}
	for _, c in w.calls do
		table.insert(argvs, c.argv)
	end
	for _, c in w.children do
		table.insert(argvs, c.argv)
	end
	yes(#argvs >= 3, "the host ran its processes")
	for _, argv in argvs do
		eq(argv[1], "bun", "program of " .. table.concat(argv, " "))
		eq(table.find(argv, "/usr/bin/env"), nil, "no /usr/bin/env in " .. table.concat(argv, " "))
	end
end

case("on Linux the plugin's PATH is `:`-joined from bun's folders, ~/.local/bin, PATH and /usr/local/bin, with no macOS folder, and every process starts as bun", function(w)
	w.os = "linux"
	local home = "/home/u"
	local want = `{home}/.bun/bin:{home}/.local/bin:/usr/bin:/bin:/usr/local/bin`
	local S, loop = started(w, "loops-stopped", {
		paths = {
			[home .. "/.bun/bin"] = {}, [home .. "/.local/bin"] = {}, ["/usr/local/bin"] = {},
			-- macOS's folders exist here too: Linux must not take them
			[home .. "/Library/Application Support/Tern/omp/bin"] = {}, ["/opt/homebrew/bin"] = {},
		},
		path = want,
	}, 2)
	eq(S.path, want, "the expected PATH")
	eq(loop.env.PATH, want, "the loop's PATH")
	eq(S.watcher.env.PATH, want, "the watcher's PATH")
	eq(string.find(loop.env.PATH, "Library", 1, true), nil, "no Library folder")
	eq(string.find(loop.env.PATH, "homebrew", 1, true), nil, "no Homebrew folder")
	same(loop.argv, { "bun", BIN, "run", "--session", "alpha-work", "--slots", "2" }, "the loop's command")
	allBun(w)
end)

case("on Windows the plugin's PATH is `;`-joined, its folders built with `\\` from USERPROFILE, and no process goes through /usr/bin/env", function(w)
	w.os = "windows"
	w.env.USERPROFILE = "C:\\Users\\u"
	w.env.PATH = "C:\\Windows\\System32;C:\\Tools"
	local want = "C:\\Users\\u\\.bun\\bin;C:\\Windows\\System32;C:\\Tools"
	local S, loop = started(w, "loops-stopped", {
		paths = {
			["C:\\Users\\u\\.bun\\bin"] = {}, ["C:\\Windows\\System32"] = {}, ["C:\\Tools"] = {},
			-- POSIX folders exist here too: Windows must not take them
			["/usr/local/bin"] = {}, ["/home/u/.bun/bin"] = {},
		},
		path = want,
	}, 2)
	eq(loop.env.PATH, want, "the loop's PATH")
	eq(S.watcher.env.PATH, want, "the watcher's PATH")
	same(loop.argv, { "bun", BIN, "run", "--session", "alpha-work", "--slots", "2" }, "the loop's command")
	allBun(w)
end)

case("with no bun in any PATH folder the watcher doesn't start and the block is offline, asking for the kept snapshot", function(w)
	w.os = "linux"
	w.noBun = true
	w.paths["/home/u/.local/bin"] = {}
	w.spawnFails = function(_argv)
		return "No such file or directory (os error 2)"
	end
	w.respond(function(call)
		return if table.find(call.argv, "--outage") then { status = 1, stderr = "no snapshot" } else nil
	end)
	w.kv.set("projects", { { path = DIR } })
	w.load("host")
	w.flush()
	local b = w.open(5)
	w.flush()
	has(b.mount.text(), "Roundhouse isn't connected", "the offline card")
	eq(#w.children, 0, "no watcher started")
	eq(#w.callsWith("--outage"), 1, "the stale snapshot was asked for")
	has(w.callsWith("--outage")[1].argv[5], "bun not found in /home/u/.local/bin, /usr/bin, /bin", "why: bun and the folders it looked in")
	has(b.mount.text(), "bun not found in /home/u/.local/bin, /usr/bin, /bin", "the offline card says why")
	lacks(b.mount.text(), "No such file", "the OS's own words")
end)

case("supervise rounds come 500 ms after load, then every 10 s, only while some project is kept running", function(w)
	local S = scene(w, "loops-running", { projects = { { path = DIR, run = true, since = EPOCH_MS } } })
	eq(#S.asks, 0, "rounds at load")
	w.advance(499)
	eq(#S.asks, 0, "rounds before 500 ms")
	w.advance(1)
	eq(#S.asks, 1, "rounds at 500 ms")
	w.advance(9999)
	eq(#S.asks, 1, "rounds before 10.5 s")
	w.advance(1)
	eq(#S.asks, 2, "rounds at 10.5 s")
	w.advance(10000)
	eq(#S.asks, 3, "rounds at 20.5 s")
	same({ S.asks[3][1].dir, S.asks[3][1].own, S.asks[3][1].since }, { DIR, false, EPOCH_MS }, "what a round asks of an adopted loop")
	eq(#w.children, 1, "an adopted loop is never started again")
	S.entry(DIR).run = nil
	w.kv.set("projects", { { path = DIR } })
	w.advance(30000)
	eq(#S.asks, 3, "rounds once nothing is kept running")
end)

case("a loop adopted before any launch (a lock whose owner lives) has its adoption time kept as `since`, so a stop from then on is a stop", function(w)
	local S = scene(w, "loops-running", { projects = { { path = DIR, run = true } } })
	w.advance(500)
	eq(#S.asks, 1, "rounds")
	eq(S.asks[1][1].since, nil, "since before the round")
	eq(S.entry(DIR).since, EPOCH_MS + 500, "since after supervise said running")
	w.advance(10000)
	eq(S.asks[2][1].since, EPOCH_MS + 500, "since in the next round")
end)

case("a loop killed under the plugin is started again after the delay supervise gives, on the exact tick; the exit's status, time and stderr reach supervise", function(w)
	local S, loop = started(w)
	w.advance(5000)
	local asks = #S.asks
	w.exit(loop, 137, "")
	w.flush()
	eq(#S.asks, asks + 1, "supervise asked at once about the exit")
	local ask = S.asks[#S.asks][1]
	same({ ask.own, ask.exit.status, ask.exit.ms, ask.exit.stderr, ask.exit.timedOut }, { false, 137, 5000, "", false }, "supervise's account of the exit")
	eq(S.entry(DIR).pid, nil, "the entry's pid once the loop ended")
	eq(#w.children, 2, "processes right after the exit")
	w.advance(999)
	eq(#w.children, 2, "processes before the delay")
	w.advance(1)
	eq(#w.children, 3, "processes when the delay falls due")
	local again = w.children[3]
	same(again.argv, loop.argv, "the new loop's command")
	eq(S.entry(DIR).pid, again.pid, "the entry's pid after the restart")
	eq(S.entry(DIR).since, EPOCH_MS + 6150, "the entry's launch time after the restart")
	eq(S.entry(DIR).run, true, "kept running")
	-- supervise's answer to the second round: the exit, until the next launch, then the new process
	local last = S.asks[#S.asks][1]
	eq(last.exit.status, 137, "the second round's account")
	eq(last.backoff, 0, "the second round's backoff")
	w.advance(10000)
	local round = S.asks[#S.asks][1]
	same({ round.own, round.exit, round.backoff }, { true, nil, 1000 }, "a round about the new process: its delay is the backoff")
end)

case("Stop now stops a project for good: it isn't started again and no round asks about it; a Start then keeps the slots it last started with", function(w)
	local S, loop = started(w, nil, nil, 3)
	S.answer("loops-slots-3")
	S.press("ctl", DIR, "stop-now")
	S.finish(S.ran("--stop", { "--stop", "--now" }), { status = 0 })
	eq(S.entry(DIR).run, nil, "kept running after Stop now")
	eq(S.entry(DIR).slots, 3, "the kept slots")
	local asks = #S.asks
	w.exit(loop, 0, "")
	w.advance(60000)
	eq(#S.asks, asks, "rounds about a stopped project")
	eq(#w.children, 2, "processes")
	S.answer("loops-stopped")
	eq(S.b.mount.model.work.slots[DIR], 3, "Start's slots: the ones it last started with")
end)

case("Remove drops the project: its kv entry, the page, and what the watcher is told; its loop, killed later, isn't started again", function(w)
	local S, loop = started(w, nil, nil, 1)
	S.answer("loops-running")
	S.select()
	S.b.event({ ev = "action", act = "ctl", value = "stop " .. DIR }) -- Stop's strip asks about it
	yes(S.b.mount.node("shell/veil/dialog"), "Stop's dialog")
	S.b.event({ ev = "proj", value = encode({ op = "remove", dir = DIR }) })
	w.flush()
	eq(S.entry(DIR), nil, "the kv entry")
	local forget = w.callsWith("--forget")
	eq(#forget, 1, "tower --forget runs")
	same({ table.unpack(forget[1].argv, 3) }, { "tower", "--forget", DIR }, "tower --forget's arguments")
	eq(forget[1].cwd, "/plugin", "tower --forget runs in the plugin's folder")
	eq(forget[1].timeout, 10000, "tower --forget's limit")
	yes(#S.watcher.writes > 0, "the watcher asked again")
	local args = S.lastArgs()
	lacks(table.concat(args, " "), DIR, "the watcher's inputs after Remove")
	S.answer("loops-empty")
	has(S.text(), "No projects yet", "the block with no project")
	lacks(S.text(), "Stop alpha's loop?", "the strip goes with the project")
	-- the loop it started runs on; killed, nothing starts it again
	local asks = #S.asks
	w.exit(loop, 137, "")
	w.advance(60000)
	eq(#S.asks, asks, "rounds about a removed project")
	eq(#w.children, 2, "processes: the loop isn't started again")
	lacks(table.concat(S.lastArgs(), " "), DIR, "the watcher's inputs a minute later")
end)

-- ---- Cancel start, a loop that fails at startup, a loop that ends after a plugin reload

case("Cancel start is offered while a start waits for supervise's delay and stops it; once the host launched the loop's process it isn't offered, and a press on a page drawn before does nothing", function(w)
	local S = scene(w, "loops-starting", { projects = { { path = DIR, run = true, slots = 2 } } })
	local delay = 2000
	S.sup = function(p)
		return { dir = p.dir, act = "start", delay = delay, args = { "run", "--session", "alpha-work", "--slots", "2" } }
	end
	S.select()
	has(S.text(), "Cancel", "Cancel start before the first round")
	w.advance(500) -- the round: start in 2 s
	has(S.text(), "Cancel", "Cancel start while the start waits")
	has(S.text(), "Starting", "the project's state")
	eq(#w.children, 1, "processes while it waits")
	S.press("ctl", DIR, "unwant")
	eq(S.entry(DIR).run, nil, "kept running after Cancel start")
	w.advance(10000)
	eq(#w.children, 1, "processes after Cancel start")
	eq(#S.asks, 1, "rounds once nothing is kept running")

	-- launched: no Cancel start from then on
	w.kv.set("projects", { { path = DIR, run = true, slots = 2 } })
	delay = 0
	w.advance(10000) -- the next round launches it
	eq(#w.children, 2, "processes once launched")
	S.answer("loops-running") -- the tower's next answer: the loop is up
	lacks(S.text(), "Cancel ", "Cancel start once its process is launched")
	S.press("ctl", DIR, "unwant") -- a press on a page drawn before the launch
	eq(S.entry(DIR).run, true, "kept running after a press drawn before the launch")
	eq(w.toasts[#w.toasts].text, "That loop no longer offers it", "said")
	eq(#w.children, 2, "processes")
	-- the process ends: it waits to start again, and Cancel start is back
	delay = 3000
	w.exit(w.children[2], 1, "")
	w.flush()
	S.answer("loops-starting") -- the tower's next answer: it waits to start again
	has(S.text(), "Cancel", "Cancel start once its process ended")
end)

case("launching a loop redraws the blocks at once: Cancel start goes in the same tick", function(w)
	local S = scene(w, "loops-starting", { projects = { { path = DIR, run = true, slots = 2 } } })
	S.sup = function(p)
		return { dir = p.dir, act = "start", delay = 0, args = { "run", "--session", "alpha-work", "--slots", "2" } }
	end
	S.select()
	has(S.text(), "Cancel", "Cancel start before the launch")
	local asked = #S.watcher.writes
	w.advance(500)
	eq(#w.children, 2, "processes")
	yes(#S.watcher.writes > asked, "the watcher asked at once, so the tower learns of the launch in the same tick")
end)

-- kv.json torn for `key`: tern.kv's `op` (get or set) raises for it until the returned function makes it whole, or only on
-- its next call with `once` (the case's w.kv still reads and writes as before).
local function tornKv(w: any, op: string, key: string, once: boolean?): () -> ()
	local kv = w.tern.kv
	local real = rawget(kv, op)
	local function whole()
		rawset(kv, op, real)
	end
	rawset(kv, op, function(k: string, ...: any)
		if k ~= key then
			return real(k, ...)
		elseif once then
			whole()
		end
		error("EOF while parsing a list at line 1 column 14", 0)
	end)
	return whole
end

case("a kv write that fails as a loop launches leaves it unlaunched: the next round spawns it, and its page isn't stuck on starting", function(w)
	local S = scene(w, "loops-starting", { projects = { { path = DIR, run = true, slots = 2 } } })
	S.sup = sup
	S.select()
	tornKv(w, "set", "projects", true)
	w.advance(500) -- the round says start now; the entry can't be written
	eq(#w.children, 1, "processes after the failed write")
	same({ S.entry(DIR).since, S.entry(DIR).pid }, { nil, nil }, "the entry after the failed write")
	has(S.text(), "Cancel", "Cancel start still offered: the project isn't marked launched")
	w.advance(10000) -- the next round
	eq(S.asks[2][1].own, false, "the next round: no process of this host's")
	eq(#w.children, 2, "processes once the next round launched it")
	same({ S.entry(DIR).since, S.entry(DIR).pid }, { EPOCH_MS + 10500, w.children[2].pid }, "the entry once launched")
	w.advance(10000)
	eq(S.asks[3][1].own, true, "the round after: its process runs")
end)

case("a kv read that fails while an exit writes the entry writes nothing over the list, the watcher keeps the projects it last read, and supervise still hears of the exit", function(w)
	local S, loop = started(w)
	local before = w.kv.get("projects")
	local whole = tornKv(w, "get", "projects")
	local writes = #S.watcher.writes
	w.exit(loop, 137, "")
	w.flush()
	yes(#S.watcher.writes > writes, "the exit polled the watcher")
	local args = table.concat(S.lastArgs(), " ")
	has(args, "--project " .. DIR, "the watcher's projects while kv can't be read")
	whole()
	same(w.kv.get("projects"), before, "the stored list")
	w.advance(10000)
	local ask = S.asks[#S.asks][1]
	same({ ask.own, ask.exit and ask.exit.status }, { false, 137 }, "the next round's account of the exit")
	S.answer("loops-running")
	lacks(S.text(), "No projects yet", "the block")
	has(S.text(), "alpha", "the block shows the project")
end)

local ERR = "Model bad/nope (generator, evaluator) failed its startup probe"

case("a loop that exits at startup: supervise says failed, the project isn't kept running or started again; the page shows the error, a toast (once) and Retry, which starts it at its last slots", function(w)
	local S = scene(w, "loops-stopped", { projects = { { path = DIR, slots = 3 } } })
	local b = S.b
	S.sup = function(p)
		if p.exit then
			return { dir = p.dir, act = "failed", error = ERR }
		end
		return { dir = p.dir, act = "start", delay = 0, args = { "run", "--session", "alpha-work", "--slots", tostring(p.slots) } }
	end
	S.select()
	eq(b.mount.model.work.slots[DIR], 3, "Start offers the slots kept")
	S.press("start", DIR, 3)
	w.flush()
	local loop = w.children[2]
	same(loop.argv, { "bun", BIN, "run", "--session", "alpha-work", "--slots", "3" }, "the loop's command")
	w.advance(300)
	w.exit(loop, 1, ERR .. "\n")
	w.flush()
	local ask = S.asks[#S.asks][1]
	same({ ask.own, ask.exit.status, ask.exit.ms, ask.exit.stderr }, { false, 1, 300, ERR .. "\n" }, "supervise's account of the exit")
	eq(S.entry(DIR).run, nil, "kept running after failed")
	has(table.concat(w.logs, "\n"), `roundhouse: {DIR}: {ERR}`, "the log")
	local asks = #S.asks
	w.advance(60000)
	eq(#S.asks, asks, "rounds about a failed project")
	eq(#w.children, 2, "processes: not started again")

	-- the tower's next answer: the error, the toast through the first of two blocks, Retry in Start's place
	local second = w.open(6)
	S.answer("loops-failed")
	local t = S.text()
	has(t, "The loop exited at startup: " .. ERR, "the page shows the error")
	has(t, "Failed", "the project's state")
	has(t, "Retry", "Retry")
	eq(#w.toasts, 1, "toasts with two blocks open")
	same(w.toasts[1], { level = "error", text = "alpha: the loop failed to start", sub = ERR }, "the toast")
	local status = w.statuses[#w.statuses]
	same({ status.state, status.opts.msg }, { "error", "alpha: the loop exited at startup" }, "the block's status")
	second.event({ ev = "action", act = "project", value = DIR })
	has(second.mount.text(), "Failed", "the second block")

	S.press("retry-start", DIR, "")
	w.flush()
	local retried = w.children[3]
	yes(retried, "Retry starts the loop")
	same(retried.argv, loop.argv, "the retried loop's command: the slots it last ran")
	eq(S.entry(DIR).run, true, "kept running after Retry")
	eq(S.asks[#S.asks][1].exit, nil, "supervise's account after Retry")
	S.answer("loops-slots-3")
	lacks(encode(b.mount.model.shell), "The loop exited at startup", "the model once the loop runs")
end)

local SILENT = "exited 137 after 0.2 s with no output, 5 times in a row"

case("a loop that exits at once and silent keeps its count across launches; the fifth is failed and the page shows the text, and Retry starts the count again", function(w)
	local S, loop = started(w, "loops-stopped", nil, 3)
	S.sup = function(p) -- supervision()'s rule for fast silent exits (supervision.test.js has it): the delay doubles, the count rides on the answer
		if p.own then
			return { dir = p.dir, act = "running" }
		elseif p.exit and p.quick >= 4 then
			return { dir = p.dir, act = "failed", error = SILENT }
		end
		local args = { "run", "--session", "alpha-work", "--slots", tostring(p.slots) }
		if not p.exit then
			return { dir = p.dir, act = "start", delay = 0, args = args }
		end
		return { dir = p.dir, act = "start", delay = math.max(1000, p.backoff * 2), quick = p.quick + 1, args = args }
	end
	local delays, counts = {}, {}
	for _ = 1, 4 do
		w.advance(200)
		w.exit(loop, 137, "")
		w.flush()
		local ask = S.asks[#S.asks][1]
		table.insert(counts, ask.quick)
		table.insert(delays, ask.backoff)
		local children = #w.children
		w.advance(1)
		w.advance(ask.backoff * 2 + 1000) -- past any delay of the doubling
		eq(#w.children, children + 1, "launched again")
		loop = w.children[#w.children]
	end
	same(counts, { 0, 1, 2, 3 }, "the count supervise was given at each exit")
	same(delays, { 0, 1000, 2000, 4000 }, "the backoff it was given")
	w.advance(200)
	w.exit(loop, 137, "")
	w.flush()
	eq(S.asks[#S.asks][1].quick, 4, "the count at the fifth exit")
	eq(S.entry(DIR).run, nil, "kept running after the fifth")
	has(table.concat(w.logs, "\n"), `roundhouse: {DIR}: {SILENT}`, "the log")
	local children = #w.children
	w.advance(60000)
	eq(#w.children, children, "processes: not started again")

	S.answer("loops-failed-silent")
	S.select()
	has(S.text(), "The loop exited at startup: " .. SILENT, "the page shows the text")
	has(S.text(), "Failed", "the project's state")
	S.press("retry-start", DIR, "")
	w.flush()
	eq(S.asks[#S.asks][1].quick, nil, "the count after Retry: forgotten, as supervise counts nothing kept from 0")
	eq(#w.children, children + 1, "Retry starts the loop")
end)

case("a loop that ends after a plugin reload reaches supervise through Tern's process_exit with its status, time and the tail of its stderr: the project fails fast, not started again", function(w)
	local line = "omega loop crashed: known stderr line"
	local since = EPOCH_MS - 120000
	local S = scene(w, "loops-running", { projects = { { path = DIR, run = true, slots = 1, since = since, pid = 777 } } })
	S.sup = function(p)
		if p.exit then
			return { dir = p.dir, act = "failed", error = line }
		end
		return { dir = p.dir, act = "running" }
	end
	w.advance(500)
	same({ #S.asks, S.asks[1][1].own, S.asks[1][1].exit, S.asks[1][1].since }, { 1, false, nil, since }, "the first round: the adopted loop")
	eq(#w.children, 1, "processes: an adopted loop isn't started again")
	w.fire("process_exit", { pid = 1234, status = 3, stderr = "another process", timed_out = false })
	w.flush()
	eq(#S.asks, 1, "rounds for another process's exit")
	eq(S.entry(DIR).pid, 777, "the entry's pid after another process's exit")
	w.advance(2000)
	local long = string.rep("x", 5000) .. "\n" .. line .. "\n"
	w.fire("process_exit", { pid = 777, status = 3, stderr = long, timed_out = false })
	w.flush()
	eq(#S.asks, 2, "rounds for the loop's exit")
	local exit = S.asks[2][1].exit
	same({ exit.status, exit.ms, exit.timedOut, #exit.stderr }, { 3, 122000, false, 4000 }, "supervise's account of the exit")
	eq(string.sub(exit.stderr, -#line - 1), line .. "\n", "the end of its stderr")
	eq(S.entry(DIR).pid, nil, "the entry's pid once it ended")
	eq(S.entry(DIR).run, nil, "kept running after failed")
	has(table.concat(w.logs, "\n"), `roundhouse: {DIR}: {line}`, "the log")
	w.advance(60000)
	eq(#S.asks, 2, "rounds after it failed")
	eq(#w.children, 1, "processes: not started again")
end)

-- ---- a running loop's Slots Apply, and its preview

-- the preview of a loop running g1 and g2 at n slots with o2..o5 ready: what a dry run says
local function livePlans(S: any)
	local ready = { issue("o2", "Slotted o2"), issue("o3", "Slotted o3"), issue("o4", "Slotted o4"), issue("o5", "Slotted o5") }
	for n = 2, 5 do
		local launch, skipped = {}, {}
		for i, r in ready do
			if i <= n - 2 then
				table.insert(launch, r)
			else
				table.insert(skipped, { id = r.id, title = r.title, why = `no free slot ({n} slots, 2 in use)` })
			end
		end
		table.insert(skipped, 1, { id = "g1", title = "Slotted g1", why = "owned by generator (building)" })
		S.plans[n] = plan(n, { inUse = { { role = "evaluator", id = "g1" }, { role = "generator", id = "g2" } }, launch = launch, skipped = skipped })
	end
end

-- Project settings' save of a running loop's Regular slots, as the dialog sends it.
local function saveSlots(S: any, n: number)
	S.b.event({ ev = "proj", value = encode({ op = "edit", dir = DIR, slots = n }) })
end

case("Project settings' Regular slots on a running loop sends one roundhouse --slots in the project, refuses a second while it runs, and the preview follows the loop's slot changes", function(w)
	local S = scene(w, "loops-running", { before = livePlans })
	S.select()
	S.b.event({ ev = "preview", value = DIR .. "\n2" }) -- a preview at the loop's own slots
	w.flush()
	eq(#dryRuns(w), 1, "previews")
	eq(dryRuns(w)[1].cwd, DIR, "the preview's directory")
	eq(dryRuns(w)[1].timeout, 30000, "the preview's limit")
	eq(S.preview().plan.slots, 2, "the preview at 2 slots")
	has(encode(S.preview().plan), "no free slot (2 slots, 2 in use)", "the skipped issues")

	-- Save: one `roundhouse --slots 5`, in the project; while it runs another save sends nothing
	saveSlots(S, 5)
	local call = S.ran("--slots", { "--slots", "5" })
	saveSlots(S, 5)
	eq(#S.runs("--slots"), 1, "sends while one runs")
	S.finish(call, { status = 0 })
	w.advance(20000)
	eq(#S.runs("--slots"), 1, "sends after the first (one send)")
	local runs = #dryRuns(w)
	S.loopSlots = 5
	S.answer("loops-slots-5")
	yes(#dryRuns(w) > runs, "the preview follows the loop's new slots")
	eq(S.entry(DIR).slots, 5, "the entry's kept slots")
	S.loopSlots = 3
	S.answer("loops-slots-3")
	has(encode(S.preview().plan), "owned by generator (building)", "the running issue's reason")
	S.b.event({ ev = "preview", value = DIR .. "\n3" }) -- asked again at its own count
	w.flush()
	eq(S.preview().plan.slots, 3, "the preview at 3 slots")
	eq(S.entry(DIR).slots, 3, "the entry's kept slots after another change")
	-- nothing in kata: the block ran only dry runs and the loop's controls
	for _, c in w.calls do
		yes(table.find({ "--dry-run", "--slots", "--pause", "--resume" }, c.argv[3]), "an unexpected command: " .. table.concat(c.argv, " "))
	end
end)

case("a running loop's Regular slots that roundhouse refuses shows its error in the page and runs again on the next save", function(w)
	local S = scene(w, "loops-running")
	S.select()
	saveSlots(S, 3)
	S.finish(S.ran("--slots", { "--slots", "3" }), { status = 1, stderr = "Loop 4242 predates --slots; Stop and Start it to use it.\n" })
	has(S.text(), "Loop 4242 predates --slots; Stop and Start it to use it.", "the page")
	saveSlots(S, 3)
	eq(#S.runs("--slots"), 2, "the save tries again")
	lacks(S.text(), "predates --slots", "the page while it retries")
	S.finish(S.runs("--slots")[2], { status = 1, timedOut = true })
	has(S.text(), "roundhouse --slots 3 timed out after 15 s", "the page after a timeout")
end)

-- ---- Restart, and the head's Start all, Stop all and Restart all (and the palette commands that run them)

local RHO, SIGMA, TAU, PHI = "/r/rho", "/r/sigma", "/r/tau", "/r/phi"
-- each project's kept slot count, which Start all starts it with (phi has none: 2)
local LISTED = { { path = RHO, slots = 2 }, { path = SIGMA, slots = 3 }, { path = TAU, slots = 1 }, { path = PHI } }
-- the same, kept running since the epoch
local function running(...: string): { any }
	local out = {}
	for _, p in LISTED do
		table.insert(out, { path = p.path, slots = p.slots, run = table.find({ ... }, p.path) ~= nil or nil, since = EPOCH_MS })
	end
	return out
end

local function name(dir: string): string
	return string.match(dir, "[^/]+$") :: string
end

-- The head's failure: the all-action's label and the project it names with its error.
local function failedHead(S: any, label: string, dir: string, why: string)
	local all = S.b.mount.model.work.all
	eq(all.label, label, "the head's failure label")
	same({ all.failed[1].dir }, { dir }, "the project it names")
	has(all.failed[1].text, why, "its error")
end

-- supervise's answer for the fleet: a loop this host launched or adopted runs, a stopped one starts in a session named
-- after its project, at its slots, and one a Restart detached is awaited until `gone`.
local function fleetScene(w: any, fixture: string?, projects: any?, gone: { string }?): any
	local S = scene(w, fixture, { projects = projects or LISTED, window = true })
	local detached = gone or {}
	S.gone = detached
	S.sup = function(p)
		if p.restart and not table.find(detached, p.dir) then
			return { dir = p.dir, act = "restarting" }
		elseif p.own or (p.since and not p.restart) then
			return { dir = p.dir, act = "running" }
		end
		return { dir = p.dir, act = "start", delay = 0, args = { "run", "--session", p.name or name(p.dir), "--slots", tostring(p.slots) } }
	end
	return S
end

-- The runs of `word` in dir, in order.
local function ranIn(w: any, dir: string, word: string): { any }
	local out = {}
	for _, c in w.callsWith(word) do
		if c.cwd == dir then
			table.insert(out, c)
		end
	end
	return out
end

-- Replies to the one run of `word` in dir (--stop --now, …) and lets the host follow up.
local function answerIn(w: any, dir: string, word: string, reply: any?)
	local runs = ranIn(w, dir, word)
	eq(#runs, 1, `runs of {word} in {dir}`)
	w.reply(runs[1], reply or { status = 0 })
	w.flush()
end

-- The supervise round's ask about dir in its last round.
local function lastAsk(S: any, dir: string): any
	for _, p in S.asks[#S.asks] do
		if p.dir == dir then
			return p
		end
	end
	return nil
end

case("Start all keeps every stopped project running at its kept slots (2 for one with none), one supervise round starting each loop in a session named after it", function(w)
	local S = fleetScene(w, "loops-fleet-stopped")
	S.press("all", "", "start")
	w.flush()
	eq(#w.children, 5, "processes: the watcher and four loops")
	local argvs = {}
	for i = 2, 5 do
		table.insert(argvs, table.concat({ table.unpack(w.children[i].argv, 3) }, " "))
		eq(w.children[i].cwd, ({ RHO, SIGMA, TAU, PHI })[i - 1], `loop {i - 1}'s directory`)
	end
	same(argvs, { "run --session rho --slots 2", "run --session sigma --slots 3", "run --session tau --slots 1", "run --session phi --slots 2" }, "the loops' commands")
	for i, p in { RHO, SIGMA, TAU, PHI } do
		local entry = S.entry(p)
		same({ entry.run, entry.slots, entry.pid }, { true, ({ 2, 3, 1, 2 })[i], w.children[i + 1].pid }, `{p}'s entry`)
	end
	same({ lastAsk(S, TAU).slots, lastAsk(S, TAU).session, lastAsk(S, TAU).restart }, { 1, nil, nil }, "what supervise is asked about tau")
	-- it keeps running those: once every project runs, Start all is no longer offered
	S.answer("loops-fleet-four")
	S.press("all", "", "start")
	eq(#w.children, 5, "processes: nothing to start")
end)

case("Start all asks supervise with each project's name in the block, none for a project under its folder's", function(w)
	local S = fleetScene(w, "loops-fleet-stopped", { { path = RHO, slots = 2, name = "Rho Main" }, { path = SIGMA, slots = 3 }, { path = TAU, slots = 1, name = false }, { path = PHI } })
	S.press("all", "", "start")
	w.flush()
	same({ lastAsk(S, RHO).name, lastAsk(S, SIGMA).name, lastAsk(S, TAU).name }, { "Rho Main", nil, nil }, "the names supervise is asked with")
end)

case("Restart keeps the slots and waits for the detached loop to exit before starting in the project's session; the others are untouched", function(w)
	local S = fleetScene(w, "loops-fleet-three", running(RHO, SIGMA, TAU))
	S.select(RHO)
	S.press("ctl", RHO, "restart")
	S.finish(S.ran("--stop", { "--stop", "--now" }, RHO), { status = 0 })
	local entry = S.entry(RHO)
	same({ entry.run, entry.slots, entry.restart, entry.since }, { true, 2, 11, nil }, "rho's entry after Restart")
	local ask = lastAsk(S, RHO)
	same({ ask.slots, ask.session, ask.restart, ask.own }, { 2, nil, 11, false }, "what supervise is asked about rho")
	eq(#w.children, 1, "processes while the detached loop holds the lock")
	w.advance(10000)
	eq(#w.children, 1, "processes a round later")
	eq(S.entry(RHO).restart, 11, "rho's restart while it waits")
	table.insert(S.gone, RHO)
	w.advance(10000)
	eq(#w.children, 2, "processes once the detached loop is gone")
	same({ table.unpack(w.children[2].argv, 3) }, { "run", "--session", "rho", "--slots", "2" }, "the next loop's command")
	eq(w.children[2].cwd, RHO, "the next loop's directory")
	eq(S.entry(RHO).restart, nil, "rho's restart once it started")
	eq(S.entry(RHO).run, true, "rho kept running")
	same({ #w.callsWith("--stop"), S.entry(SIGMA).restart, S.entry(TAU).restart }, { 1, nil, nil }, "the others")
end)

case("a Restart whose --stop --now fails shows the error in the page and keeps the project as it was", function(w)
	local S = fleetScene(w, "loops-fleet-three", running(RHO, SIGMA, TAU))
	S.select(RHO)
	S.press("ctl", RHO, "restart")
	S.finish(S.ran("--stop", { "--stop", "--now" }, RHO), { status = 1, stderr = "Couldn't signal loop 11: EPERM\n" })
	has(S.text(), "Couldn't signal loop 11: EPERM", "the page")
	eq(S.entry(RHO).restart, nil, "restart after a failed one")
	eq(#S.asks, 0, "rounds")
end)

case("the update notice counts the loops on older code and its Restart restarts only them", function(w)
	local S = fleetScene(w, "loops-fleet-three", running(RHO, SIGMA, TAU))
	lacks(S.text(), "Update ready", "the block while no loop runs older code")
	S.answer("loops-fleet-update")
	has(S.text(), "Update ready", "the update notice")
	has(S.text(), "sigma", "the notice names the loops")
	S.press("all", "", "update")
	eq(#w.callsWith("--stop"), 1, "runs: only sigma's loop")
	answerIn(w, SIGMA, "--stop")
	local entry = S.entry(SIGMA)
	same({ entry.slots, entry.restart, entry.run }, { 3, 12, true }, "sigma's entry")
	same({ S.entry(RHO).restart, S.entry(TAU).restart }, { nil, nil }, "the others' entries")
	S.answer("loops-fleet-three")
	lacks(S.text(), "Update ready", "the notice once the loops run this code")
end)

case("Restart all restarts every running loop and names a project that failed, with its error; a stopped project is left stopped", function(w)
	local S = fleetScene(w, "loops-fleet-phi", running(RHO, SIGMA, PHI))
	S.press("all", "", "restart")
	same({ #ranIn(w, RHO, "--stop"), #ranIn(w, SIGMA, "--stop"), #ranIn(w, PHI, "--stop"), #ranIn(w, TAU, "--stop") }, { 1, 1, 1, 0 }, "runs of --stop --now")
	same({ table.unpack(ranIn(w, RHO, "--stop")[1].argv, 3) }, { "--stop", "--now" }, "rho's command")
	answerIn(w, PHI, "--stop", { status = 1, stderr = "Couldn't signal loop 1: EPERM\n" })
	answerIn(w, RHO, "--stop")
	answerIn(w, SIGMA, "--stop")
	failedHead(S, "Restart all", PHI, "Couldn't signal loop 1: EPERM")
	same({ S.entry(RHO).restart, S.entry(SIGMA).restart, S.entry(PHI).restart }, { 11, 12, nil }, "the entries' restarts")
	same({ S.entry(TAU).run, S.entry(TAU).restart }, { nil, nil }, "the stopped project's entry")
	eq(#ranIn(w, TAU, "--stop"), 0, "runs in the stopped project")
	S.press("all", "", "restart")
	for _, c in w.calls do
		if not c.answered then
			w.reply(c, { status = 0 })
		end
	end
	w.flush()
end)

-- ---- Stop all and the palette

-- the palette command `id`'s window cx: the panes it finds Roundhouse blocks in, and what it did there
local function palette(S: any, id: string, panes: { any }): { any }
	local did = {}
	local cx = {
		session = {
			panes = function(_self)
				return panes
			end,
			event = function(_self, _pane, _ev)
				error("a session event never reaches a block with a ui: the window files an inbox request")
			end,
			tab_of = function(_self, _pane)
				return 1
			end,
			sessions = function(_self)
				return { { id = 1, name = "Default", current = true, tabs = { 1 } } }
			end,
		},
		layout = {
			focus = function(_self, pane)
				table.insert(did, { focus = pane })
			end,
		},
		new_block = function(_self, block, args, where)
			table.insert(did, { block = block, args = args, where = where })
			return true
		end,
		toast = function(_self, level, text)
			table.insert(did, { toast = text })
		end,
	}
	local before = #S.w.events
	S.w.commands[id].run(cx)
	for i = before + 1, #S.w.events do -- the request it filed in the inbox for the open block (the window's event for it)
		table.insert(did, { event = S.w.events[i].ev, pane = S.w.events[i].pane })
	end
	return did
end

case("Stop all's Let them finish runs --stop in every running loop and Stop now --stop --now; a stop that fails names its project and the others stop", function(w)
	local S = fleetScene(w, "loops-fleet-four", running(RHO, SIGMA, TAU, PHI))
	S.press("all", "", "stop-now")
	for _, dir in { RHO, SIGMA, TAU, PHI } do
		same({ table.unpack(ranIn(w, dir, "--stop")[1].argv, 3) }, { "--stop", "--now" }, `{dir}'s command`)
		eq(#ranIn(w, dir, "--stop"), 1, `runs in {dir}`)
	end
	answerIn(w, PHI, "--stop", { status = 1, stderr = "Couldn't signal loop 1: EPERM\n" })
	for _, dir in { RHO, SIGMA, TAU } do
		answerIn(w, dir, "--stop")
		eq(S.entry(dir).run, nil, `{dir} kept running after Stop now`)
	end
	failedHead(S, "Stop all", PHI, "Couldn't signal loop 1: EPERM")
	eq(S.entry(PHI).run, true, "phi kept running until its stop succeeds")

	-- Let them finish: --stop in each
	S.answer("loops-fleet-four")
	S.press("all", "", "stop")
	for _, dir in { RHO, SIGMA, TAU, PHI } do
		eq(#ranIn(w, dir, "--stop"), 2, `runs in {dir}`)
		same({ table.unpack(ranIn(w, dir, "--stop")[2].argv, 3) }, { "--stop" }, `{dir}'s command`)
		w.reply(ranIn(w, dir, "--stop")[2], { status = 0 })
	end
	w.flush()
end)

case("a bulk Stop confirmed for rho, sigma and tau acts on rho and tau only when sigma was removed before the click, and reports sigma skipped", function(w)
	local S = fleetScene(w, "loops-fleet-three", running(RHO, SIGMA, TAU))
	S.answer("loops-fleet-no-sigma") -- the dialog was drawn from the answer above; sigma is gone by the click
	S.press("all", "", `stop-now\n{RHO}\n{SIGMA}\n{TAU}`)
	same({ #ranIn(w, RHO, "--stop"), #ranIn(w, SIGMA, "--stop"), #ranIn(w, TAU, "--stop"), #ranIn(w, PHI, "--stop") }, { 1, 0, 1, 0 }, "runs of --stop")
	same({ table.unpack(ranIn(w, RHO, "--stop")[1].argv, 3) }, { "--stop", "--now" }, "rho's command")
	answerIn(w, RHO, "--stop")
	answerIn(w, TAU, "--stop")
	same(S.b.mount.model.work.all, { label = "Stop all", failed = {}, skipped = { { dir = SIGMA, text = "It is no longer listed" } } }, "sigma reported, not acted on")
end)

case("a bulk Stop for two projects where one fails leaves the other stopped and lists the failure; projects outside the confirmed list are never touched", function(w)
	local S = fleetScene(w, "loops-fleet-four", running(RHO, SIGMA, TAU, PHI))
	S.press("all", "", `stop-now\n{RHO}\n{SIGMA}`)
	same({ #ranIn(w, RHO, "--stop"), #ranIn(w, SIGMA, "--stop"), #ranIn(w, TAU, "--stop"), #ranIn(w, PHI, "--stop") }, { 1, 1, 0, 0 }, "runs of --stop: only the confirmed")
	answerIn(w, RHO, "--stop", { status = 1, stderr = "Couldn't signal loop 11: EPERM\n" })
	answerIn(w, SIGMA, "--stop")
	local all = S.b.mount.model.work.all
	same({ all.label, #all.failed, all.failed[1].dir, #all.skipped }, { "Stop all", 1, RHO, 0 }, "the failure is rho's")
	has(all.failed[1].text, "Couldn't signal loop 11: EPERM", "its error")
	eq(S.entry(SIGMA).run, nil, "sigma stopped")
	eq(S.entry(RHO).run, true, "rho kept running until its stop succeeds")
end)

case("a bulk Stop names a confirmed project that no longer offers it, and acts on the others", function(w)
	local S = fleetScene(w, "loops-fleet-two", running(RHO, SIGMA))
	S.press("all", "", `stop-now\n{RHO}\n{TAU}`) -- tau stopped since the dialog was drawn
	same({ #ranIn(w, RHO, "--stop"), #ranIn(w, TAU, "--stop") }, { 1, 0 }, "runs of --stop")
	answerIn(w, RHO, "--stop")
	same(S.b.mount.model.work.all, { label = "Stop all", failed = {}, skipped = { { dir = TAU, text = "It no longer offers that" } } }, "tau reported")
end)

case("the palette's Start all, Restart all and Stop all open the head's All loops dialog in the open block, else in one they open, once its first answer is in; nothing runs before its confirmation", function(w)
	local S = fleetScene(w, nil, running(RHO, SIGMA))
	local GO = "shell/veil/dialog/actions/go"
	-- Start all, no block of the session open: one opens with { all, start }, and shows the dialog on its first answer
	local did = palette(S, "start-all", {})
	same(did, { { block = "roundhouse.loops", args = { "all", "start" }, where = "beside" } }, "what Start all did")
	local opened = w.open(6, did[1].args)
	S.answer("loops-fleet-two")
	eq(#w.children, 1, "nothing started: the dialog asks first")
	has(opened.mount.text(), "Start 2 loops?", "the Start dialog, naming tau and phi")
	opened.mount.click(GO)
	w.flush()
	eq(#w.children, 3, "confirmed: tau and phi start")
	same({ table.unpack(w.children[2].argv, 3) }, { "run", "--session", "tau", "--slots", "1" }, "tau's loop")
	same({ table.unpack(w.children[3].argv, 3) }, { "run", "--session", "phi", "--slots", "2" }, "phi's loop")
	eq(#ranIn(w, RHO, "--stop") + #ranIn(w, SIGMA, "--stop"), 0, "rho and sigma are left alone")
	w.close(6)
	-- Restart all, a block open: its pane gets the event and the focus, and the dialog; Restart restarts every running loop
	S.answer("loops-fleet-four")
	did = palette(S, "restart-all", { { pane = 5, block = "roundhouse.loops" } })
	same({ did[1], did[2].event, did[2].pane }, { { focus = 5 }, { ev = "action", act = "all=restart" }, 5 }, "what Restart all did")
	eq(#did, 2, "what Restart all did: no block opened")
	S.b.event(did[2].event)
	has(S.text(), "Restart 4 loops?", "Restart all's dialog")
	eq(#w.callsWith("--stop"), 0, "nothing restarted before the confirmation")
	S.b.mount.click(GO)
	for _, dir in { RHO, SIGMA, TAU, PHI } do
		eq(#ranIn(w, dir, "--stop"), 1, `runs of --stop --now in {dir}`)
	end
	-- Stop all opens its dialog there, as its button does
	did = palette(S, "stop-all", { { pane = 5, block = "roundhouse.loops" } })
	same(did[2].event, { ev = "action", act = "all=stop-all" }, "what Stop all did")
	S.b.event(did[2].event)
	has(S.text(), "Stop 4 loops?", "Stop all's dialog")
	for _, dir in { RHO, SIGMA, TAU, PHI } do
		w.reply(ranIn(w, dir, "--stop")[1], { status = 0 })
	end
	w.flush()
end)

case("a palette command with no Roundhouse plugin on the host says so", function(w)
	local S = fleetScene(w, nil, running())
	local did = {}
	local cx = {
		session = { panes = function(_self) return {} end },
		new_block = function(_self) return false end,
		toast = function(_self, level, text) table.insert(did, { level, text }) end,
	}
	S.w.commands["stop-all"].run(cx)
	same(did, { { "error", "The roundhouse plugin is not loaded on this host" } }, "the toast")
end)
