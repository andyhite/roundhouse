--!strict
-- The loops cases on the fake SDK (test/luau/fake-tern.luau): what the block runs for a project's loop (argv, cwd, env),
-- what it shows for towerView's and `roundhouse --dry-run --json`'s answers, and what the host does about a loop
-- process's start and exit (supervise's answers, the process_exit event). The tower answers are real towerView output
-- (test/luau/cases-loops.fixtures.js); supervise's and the dry run's answers are the case's (the CLI's own decisions are
-- core.test.js's supervision, loop-*.test.js's dry-run tests and cli.test.js's Restart).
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

-- What the real CLI always sends as `notChecked` (src/dry-run.js:110, no route configured): the panel must not show it.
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
-- bookkeeping() in src/core.js adds (keep, set, wake, launch, warn), which supervise.test.js covers; the host applies it.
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
-- --slots) and the project setup's: the case replies to those after looking at what ran.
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
	-- Selects a project's row (its card shows).
	function S.select(dir: string?)
		S.b.event({ ev = "select", item = "project " .. (dir or DIR) })
	end
	-- The args of the last line the host wrote to the watcher.
	function S.lastArgs(): any
		return decode(S.watcher.writes[#S.watcher.writes]).args
	end
	-- The one run of a control word (--pause, --stop, …) so far: its argv's tail, program, cwd, env and timeout checked,
	-- left for the case to reply to.
	function S.ran(word: string, want: { string }, dir: string?): any
		local runs = w.callsWith(word)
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

local function walk(n: any, f: (any) -> ())
	if type(n) ~= "table" then
		return
	end
	f(n)
	for _, c in (if type(n.c) == "table" then n.c else {}) do
		walk(c, f)
	end
end

-- The label of the button on ↵ in the layer (a modal's default choice), else nil.
local function enterLabel(b: any): string?
	local label = nil
	walk(b.view().layer, function(n)
		if n.k == "button" and type(n.p.keys) == "table" and table.find(n.p.keys, "enter") then
			label = n.p.text
		end
	end)
	return label
end

-- The button keyed `key` in `region` as drawn now, else nil.
local function button(b: any, region: string, key: string): any
	return fake.find(b.view()[region], "button", key)
end

-- The item `id` of the menu keyed `key` in main as drawn now, else nil.
local function menuItem(b: any, key: string, id: string): any
	for _, it in fake.find(b.view().main, "menu", key).p.items do
		if type(it) == "table" and it.id == id then
			return it
		end
	end
	return nil
end

-- ---- Pause and Resume

case("Pause and Resume run roundhouse --pause and --resume in the project, one at a time, and the card follows the loop's answer", function(w)
	local S = scene(w, "loops-running")
	local b = S.b
	S.select()
	has(b.text("main"), "Pause", "the running loop's card")
	lacks(b.text("main"), "Resume", "the running loop's card")
	lacks(b.text("main"), "Stop now", "the card (Stop's choices are in the layer's modal)")

	b.choose("main", "pause")
	local pause = S.ran("--pause", { "--pause" })
	b.choose("main", "pause") -- the loop's control is running: a second click does nothing
	eq(#w.callsWith("--pause"), 1, "pause runs while one is running")
	yes(S.finish(pause, { status = 0 }) >= 1, "the watcher asked again after Pause")

	S.answer("loops-paused")
	has(b.text("main"), "Resume", "the paused loop's card")
	lacks(b.text("main"), "Pause", "the paused loop's card")
	b.choose("main", "resume")
	local resume = S.ran("--resume", { "--resume" })
	yes(S.finish(resume, { status = 0 }) >= 1, "the watcher asked again after Resume")
	S.answer("loops-running")
	has(b.text("main"), "Pause", "the resumed loop's card")
	lacks(b.text("main"), "Resume", "the resumed loop's card")
end)

case("a failed Pause shows roundhouse's error in the card and runs again on the next click", function(w)
	local S = scene(w, "loops-running")
	S.select()
	S.b.choose("main", "pause")
	S.finish(S.ran("--pause", { "--pause" }), { status = 1, stderr = "No loop is running here.\n" })
	has(S.b.text("main"), "No loop is running here.", "the card")
	S.b.choose("main", "pause")
	eq(#w.callsWith("--pause"), 2, "pause runs after a failed one")
	w.reply(w.callsWith("--pause")[2], { status = 0 })
	w.flush()
	lacks(S.b.text("main"), "No loop is running here.", "the card once a control runs")
end)

-- ---- Stop's modal

case("Stop opens its modal in the layer with what each choice does to the running sessions; Cancel runs nothing; Let them finish runs --stop and the project is no longer kept running", function(w)
	local S = scene(w, "loops-running", { projects = { { path = DIR, run = true } } })
	local b = S.b
	S.select()
	eq(S.entry(DIR).run, true, "kept running before Stop")
	b.choose("main", "stop")
	local dock = b.text("layer")
	for _, t in { "Stop alpha's loop?", "2 sessions are running: g1 (evaluator), g2 (generator).", "they keep running without a loop", "lets them finish first, then exits", "Cancel", "Let them finish", "Stop now" } do
		has(dock, t, "Stop's modal")
	end
	lacks(b.text("main"), "loop?", "the card (the modal is in the layer)")
	eq(enterLabel(b), "Stop now", "the choice on ↵")
	eq(#w.callsWith("--stop"), 0, "runs before a choice")

	b.press("layer", "cancel")
	lacks(b.text("layer"), "Stop alpha's loop?", "the layer after Cancel")
	eq(#w.callsWith("--stop"), 0, "runs after Cancel")
	eq(S.entry(DIR).run, true, "kept running after Cancel")

	b.choose("main", "stop")
	b.press("layer", "stop")
	local stop = S.ran("--stop", { "--stop" })
	lacks(b.text("layer"), "Stop alpha's loop?", "the layer once a choice runs")
	eq(S.entry(DIR).run, true, "kept running until the stop succeeds")
	yes(S.finish(stop, { status = 0 }) >= 1, "the watcher asked again after the stop")
	eq(S.entry(DIR).run, nil, "kept running after the stop")
	-- the card says what it keeps: --keep until a poll shows the loop running again
	yes(table.find(S.lastArgs(), "--keep"), "the watcher's inputs keep the stopped project")
end)

case("Stop now runs roundhouse --stop --now with its 15 s limit, and a stop that fails leaves the project kept running", function(w)
	local S = scene(w, "loops-running", { projects = { { path = DIR, run = true } } })
	S.select()
	S.b.choose("main", "stop")
	S.b.press("layer", "stop-now")
	local call = S.ran("--stop", { "--stop", "--now" })
	S.finish(call, { status = 1, stderr = "Couldn't signal loop 4242: EPERM\n" })
	eq(S.entry(DIR).run, true, "kept running after a failed stop")
	has(S.b.text("main"), "Couldn't signal loop 4242: EPERM", "the card")
end)

case("a stopped project's kept state follows the polls: kept while stopped, dropped once its loop runs again", function(w)
	local S = scene(w, "loops-running", { projects = { { path = DIR, run = true } } })
	S.select()
	S.b.choose("main", "stop")
	S.b.press("layer", "stop")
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

case("while a loop drains, Stop's modal offers only Stop now: s and the Stop button open it, Stop now on ↵; Esc cancels", function(w)
	local S = scene(w, "loops-draining")
	local b = S.b
	b.event({ ev = "select", item = "run r2" })
	eq(b.key("s", "s"), true, "s on a draining loop")
	has(b.text("layer"), "Stop alpha's loop?", "the layer after s")
	eq(b.key("S", "S"), true, "⇧S taken by the modal, doing nothing")
	eq(enterLabel(b), "Stop now", "the choice on ↵")
	lacks(b.text("layer"), "Let them finish", "the draining modal")
	eq(b.key("escape"), true, "Esc on the modal")
	lacks(b.text("layer"), "Stop alpha's loop?", "the layer after Esc")
	S.select()
	b.choose("main", "stop")
	eq(enterLabel(b), "Stop now", "the Stop button's choice on ↵")
	lacks(b.text("layer"), "Let them finish", "the Stop button's modal")
	eq(#w.callsWith("--stop"), 0, "runs while only asking")
end)

case("Stop's modal drops Let them finish once its loop drains, keeping Stop now on ↵, and closes once the loop exited by itself", function(w)
	local S = scene(w, "loops-running")
	S.select()
	S.b.choose("main", "stop")
	has(S.b.text("layer"), "Let them finish", "the modal")
	S.answer("loops-draining") -- Let them finish is no longer a choice; Stop now still is
	has(S.b.text("layer"), "Stop alpha's loop?", "the modal once the loop drains")
	lacks(S.b.text("layer"), "Let them finish", "the modal once the loop drains")
	eq(enterLabel(S.b), "Stop now", "the choice on ↵")
	S.answer("loops-stopped")
	lacks(S.b.text("layer"), "Stop alpha's loop?", "the modal once the loop exited")
end)

-- ---- keys and a session row's right-click menu: what s, S and p do on the selected row's loop

case("s on a selected session row opens Stop's modal with Stop now on ↵, which ↵ runs as --stop --now; Esc cancels it", function(w)
	local S = scene(w, "loops-running")
	local b = S.b
	b.event({ ev = "select", item = "run r2" })
	eq(b.key("s", "s"), true, "s on a session row")
	has(b.text("layer"), "Stop alpha's loop?", "the layer after s")
	eq(enterLabel(b), "Stop now", "the choice on ↵")
	eq(b.key("escape"), true, "Esc on the modal")
	lacks(b.text("layer"), "Stop alpha's loop?", "the layer after Esc")
	eq(#w.callsWith("--stop"), 0, "runs while only asking")
	eq(b.key("s", "s"), true, "s again")
	eq(b.key("enter"), true, "↵ on Stop now")
	local runs = w.callsWith("--stop")
	eq(#runs, 1, "runs of --stop")
	same({ table.unpack(runs[1].argv, 3) }, { "--stop", "--now" }, "s's arguments")
	w.reply(runs[1], { status = 0 })
	w.flush()
end)

case("p pauses and resumes the selected row's loop; the right-click menu's Pause loop, Resume loop and Stop loop do what p and s do", function(w)
	local S = scene(w, "loops-running")
	local b = S.b
	b.event({ ev = "action", act = "open", value = DIR }) -- Project mode: its Sessions
	has(encode(b.view().main), "pause-loop", "a session row's menu while the loop runs")
	lacks(encode(b.view().main), "resume-loop", "a session row's menu while the loop runs")
	has(encode(b.view().main), "stop-loop", "a session row's menu")
	-- a choice selects the row (not selected) and runs what its key does
	b.event({ ev = "action", act = "stop-loop", item = "run r2" })
	has(b.text("layer"), "Stop alpha's loop?", "the layer after Stop loop")
	eq(enterLabel(b), "Stop now", "Stop loop's choice on ↵")
	eq(b.key("escape"), true, "Esc on the modal")
	b.event({ ev = "action", act = "pause-loop", item = "run r2" })
	S.finish(S.ran("--pause", { "--pause" }), { status = 0 })
	S.answer("loops-paused")
	has(encode(b.view().main), "resume-loop", "a session row's menu once the loop is paused")
	lacks(encode(b.view().main), "pause-loop", "a session row's menu once the loop is paused")
	eq(b.key("p", "p"), true, "p on the selected row")
	local resume = w.callsWith("--resume")
	eq(#resume, 1, "p on a paused loop runs --resume")
	w.reply(resume[1], { status = 0 })
	w.flush()
	b.event({ ev = "action", act = "stop-loop", item = "run r1" })
	eq(enterLabel(b), "Stop now", "Stop loop on another session")
end)

-- ---- Start's panel: the dry run behind the slot count

local function issue(id: string, title: string): any
	return { role = "generator", id = id, title = title }
end

-- The panel's (or a running loop's) slot field's count.
local function count(b: any, key: string): number?
	local n = fake.find(b.view().main, "input", key)
	return if n then tonumber(n.p.text) else nil
end

-- A click on the stepper of the field keyed `key`.
local function step(b: any, act: string, key: string)
	b.event({ ev = "action", act = act, id = "main." .. key })
end

-- The dry runs asked so far.
local function dryRuns(w: any): { any }
	return w.callsWith("--dry-run")
end

-- xi's plans: three ready issues, one needing you and one blocked.
local function xiPlans(S: any)
	local x1, x2, x3 = issue("x1", "Xi x1"), issue("x2", "Xi x2"), issue("x3", "Xi x3")
	local x4 = { id = "x4", title = "Xi x4", why = "held: waiting on you" }
	local x5 = { id = "x5", title = "Xi x5", why = "blocked by x1" }
	local function full(n: number): any
		return { id = "x" .. (n + 1), title = `Xi x{n + 1}`, why = `no free slot ({n} slots, 0 in use)` }
	end
	S.plans[8] = plan(8, { launch = { x1, x2, x3 }, skipped = { x4, x5 } })
	S.plans[3] = plan(3, { launch = { x1, x2, x3 }, skipped = { x4, x5 } })
	S.plans[6] = plan(6, { launch = { x1, x2, x3 }, skipped = { x4, x5 } })
	S.plans[2] = plan(2, { launch = { x1, x2 }, skipped = { { id = "x3", title = "Xi x3", why = "no free slot (2 slots, 0 in use)" }, x4, x5 } })
	S.plans[1] = plan(1, { launch = { x1 }, skipped = { full(1), x4, x5 } })
end

case("Start's panel runs the dry run at the project's last slots (2 by default) and shows what it would launch and why the rest is skipped; Start loop is then the primary button", function(w)
	local S = scene(w, "loops-stopped")
	local b = S.b
	xiPlans(S)
	S.hold = true
	S.select()
	has(b.text("main"), "stopped", "the stopped project's row")
	eq(button(b, "main", "start").p.variant, "primary", "Start before its panel opens")
	b.press("main", "start")
	eq(count(b, "slots " .. DIR), 2, "the panel's slots")
	local calls = dryRuns(w)
	eq(#calls, 1, "dry runs when the panel opens")
	eq(calls[1].argv[2], BIN, "the dry run's program")
	same({ table.unpack(calls[1].argv, 3) }, { "--dry-run", "--json", "--slots", "2" }, "the dry run's arguments")
	eq(calls[1].cwd, DIR, "the dry run's directory")
	eq(calls[1].env.PATH, PATH, "the dry run's PATH")
	eq(calls[1].timeout, 30000, "the dry run's timeout")
	has(b.text("main"), "Working out what it would launch…", "the panel before the answer")
	w.reply(calls[1], { stdout = encode(S.plans[2]) })
	w.flush()
	local t = b.text("main")
	for _, s in { "With 2 slots it would launch now:", "x1", "Xi x1", "x2", "Skipped:", "x3", "no free slot (2 slots, 0 in use)", "x4", "held: waiting on you", "x5" } do
		has(t, s, "the preview at 2 slots")
	end
	lacks(t, "Working out", "the preview once answered")
	lacks(t, "Not checked", "the preview: the CLI's notChecked is not shown")
	lacks(t, NOT_CHECKED, "the preview: the CLI's notChecked text is not shown")
	eq(button(b, "main", "start-loop").p.variant, "primary", "Start loop")
	eq(button(b, "main", "start").p.variant, "default", "Start while its panel is open")
	eq(#w.children, 1, "processes: a preview starts only a dry run, no loop")
	b.press("main", "start-cancel")
	lacks(b.text("main"), "With 2 slots", "the card after Cancel")
	eq(button(b, "main", "start").p.variant, "primary", "Start after Cancel")
end)

case("Start's panel follows the slot count: a click shows its count at once with Updating…, quick clicks start one dry run (150 ms after the last) for the last click's count, and the stepper never goes below 1", function(w)
	local S = scene(w, "loops-stopped")
	local b = S.b
	xiPlans(S)
	S.select()
	b.press("main", "start")
	w.flush()
	eq(#dryRuns(w), 1, "dry runs when the panel opens")
	local key = "slots " .. DIR
	has(b.text("main"), "With 2 slots it would launch now:", "the first preview")
	has(b.text("main"), "no free slot (2 slots, 0 in use)", "x3's reason")
	yes(string.find(b.text("main"), "x3", 1, true) :: number > string.find(b.text("main"), "Skipped:", 1, true) :: number, "x3 is skipped")
	for _ = 1, 4 do
		step(b, "inc", key)
	end
	eq(count(b, key), 6, "the field after four clicks")
	has(b.text("main"), "Updating…", "the card while the dry run waits")
	has(b.text("main"), "With 2 slots it would launch now:", "the old preview while it waits")
	eq(button(b, "main", "start-loop").p.variant, "primary", "Start loop")
	w.advance(149)
	eq(#dryRuns(w), 1, "dry runs before 150 ms")
	w.advance(1)
	local calls = dryRuns(w)
	eq(#calls, 2, "dry runs after 150 ms")
	same({ table.unpack(calls[2].argv, 3) }, { "--dry-run", "--json", "--slots", "6" }, "the dry run's arguments")
	local t = b.text("main")
	has(t, "With 6 slots it would launch now:", "the preview at 6 slots")
	lacks(t, "Updating…", "the preview once answered")
	lacks(t, "no free slot", "the preview at 6 slots")
	for _ = 1, 3 do
		step(b, "dec", key)
	end
	w.advance(1000)
	eq(#dryRuns(w), 3, "dry runs for the three quick clicks beside the earlier ones")
	same({ table.unpack(dryRuns(w)[3].argv, 3) }, { "--dry-run", "--json", "--slots", "3" }, "the last click's dry run")
	has(b.text("main"), "With 3 slots it would launch now:", "the preview at 3 slots")
	-- down to 1 and no lower
	for _ = 1, 2 do
		step(b, "dec", key)
	end
	w.advance(150)
	eq(count(b, key), 1, "the field at 1")
	has(b.text("main"), "With 1 slots it would launch now:", "the preview at 1 slot")
	step(b, "dec", key)
	w.advance(1000)
	eq(count(b, key), 1, "the field below 1")
	eq(#dryRuns(w), 4, "dry runs for a click below 1")
	eq(#w.children, 1, "processes: no loop started by a preview")
end)

case("an answer to an earlier slot count's dry run is dropped once a later click asks for another", function(w)
	local S = scene(w, "loops-stopped")
	local b = S.b
	S.select()
	b.press("main", "start")
	w.flush()
	local key = "slots " .. DIR
	S.hold = true
	step(b, "inc", key)
	w.advance(150)
	local late = dryRuns(w)[2]
	same({ table.unpack(late.argv, 3) }, { "--dry-run", "--json", "--slots", "3" }, "the first dry run")
	step(b, "inc", key) -- 4, while 3's runs
	w.reply(late, { stdout = encode(plan(3)) })
	w.flush()
	lacks(b.text("main"), "With 3 slots", "the card after 3's late answer")
	w.advance(150)
	w.reply(dryRuns(w)[3], { stdout = encode(plan(4)) })
	w.flush()
	has(b.text("main"), "With 4 slots it would launch nothing now.", "the card after 4's answer")
end)

case("Start's panel says why it can't tell what the loop would launch: dry-run's error, a failure with no JSON, its time limit; the next dry run replaces it and Start loop stays", function(w)
	local S = scene(w, "loops-stopped")
	local b = S.b
	local key = "slots " .. DIR
	S.select()
	b.press("main", "start")
	w.flush()
	has(b.text("main"), "With 2 slots it would launch nothing now.", "the first preview")
	local function cant(why: string)
		local t = b.text("main")
		has(t, "Can't tell what it would launch:", "the panel")
		has(t, why, "the panel")
		yes(button(b, "main", "start-loop"), "Start loop stays")
	end
	S.dry = function()
		return { status = 1, stdout = encode({ error = "kata: can't reach the kata daemon" }) }
	end
	step(b, "inc", key)
	w.advance(150)
	cant("can't reach the kata daemon")
	S.dry = function()
		return { status = 1, stdout = encode({ error = "~/r/alpha/.roundhouse.json isn't valid JSON: bad" }) }
	end
	step(b, "dec", key)
	w.advance(150)
	cant(".roundhouse.json isn't valid JSON")
	lacks(b.text("main"), "can't reach the kata daemon", "the config's error replaces kata's")
	S.dry = function()
		return { status = 2, stderr = "bun: crashed\n" }
	end
	step(b, "inc", key)
	w.advance(150)
	cant("bun: crashed")
	S.dry = function()
		return { status = 0, timedOut = true }
	end
	step(b, "inc", key)
	w.advance(150)
	cant("roundhouse --dry-run timed out after 30 s")
	S.dry = nil
	step(b, "dec", key)
	w.advance(150)
	lacks(b.text("main"), "Can't tell", "the panel after a working dry run")
	has(b.text("main"), "With 3 slots it would launch nothing now.", "the panel after a working dry run")
end)

-- ---- Start loop: what the host runs, and what it does about the loop's exits

-- supervise's answer for a loop this host started (running), one that exited (start again after 1 s), or none yet.
local function sup(p: any): any
	if p.own then
		return { dir = p.dir, act = "running" }
	end
	return { dir = p.dir, act = "start", delay = if p.exit then 1000 else 0, args = { "run", "--session", "alpha-work", "--slots", tostring(p.slots) } }
end

-- Start loop at `slots` on alpha's panel; returns the scene and the loop's child (w.children[2]).
local function started(w: any, fixture: string?, opts: any?, slots: number?): (any, any)
	local S = scene(w, fixture or "loops-stopped", opts)
	S.sup = sup
	S.select()
	S.b.press("main", "start")
	local want = slots or 2
	for _ = 1, math.abs(want - 2) do
		step(S.b, if want > 2 then "inc" else "dec", "slots " .. DIR)
	end
	w.advance(150)
	S.b.press("main", "start-loop")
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
	local b = S.b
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
	eq(entry.since, EPOCH_MS + 150, "the launch time (after the panel's 150 ms)")
	eq(entry.pid, loop.pid, "the loop's pid")
	lacks(b.text("main"), "With 2 slots", "the card once Start loop closes its panel")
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

case("with no bun in any PATH folder the block's error names bun and the folders it looked in", function(w)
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
	local main = b.text("main")
	has(main, "Can't read the loops", "the error card")
	has(main, "roundhouse tower couldn't start: bun not found in /home/u/.local/bin, /usr/bin, /bin", "the error names bun and the folders")
	lacks(main, "No such file", "the OS's own words")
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

case("Stop now stops a project for good: it isn't started again and no round asks about it; Start then offers the slots it last started with", function(w)
	local S, loop = started(w, nil, nil, 3)
	S.answer("loops-slots-3")
	S.select()
	S.b.choose("main", "stop")
	S.b.press("layer", "stop-now")
	S.finish(S.ran("--stop", { "--stop", "--now" }), { status = 0 })
	eq(S.entry(DIR).run, nil, "kept running after Stop now")
	eq(S.entry(DIR).slots, 3, "the kept slots")
	local asks = #S.asks
	w.exit(loop, 0, "")
	w.advance(60000)
	eq(#S.asks, asks, "rounds about a stopped project")
	eq(#w.children, 2, "processes")
	S.answer("loops-stopped")
	S.b.press("main", "start")
	w.flush()
	eq(count(S.b, "slots " .. DIR), 3, "Start's slots")
	has(S.b.text("main"), "With 3 slots it would launch nothing now.", "Start's preview")
	same({ table.unpack(dryRuns(w)[#dryRuns(w)].argv, 3) }, { "--dry-run", "--json", "--slots", "3" }, "Start's dry run")
end)

case("Remove drops the project: its kv entry, the card, and what the watcher is told; its loop, killed later, isn't started again", function(w)
	local S, loop = started(w, nil, nil, 1)
	S.answer("loops-running")
	S.select()
	S.b.choose("main", "stop") -- Stop's strip asks about it
	has(S.b.text("layer"), "Stop alpha's loop?", "the modal")
	S.b.choose("main", "remove")
	w.flush()
	eq(S.entry(DIR), nil, "the kv entry")
	lacks(S.b.text("layer"), "Stop alpha's loop?", "the modal goes with the project")
	local forget = w.callsWith("--forget")
	eq(#forget, 1, "tower --forget runs")
	same({ table.unpack(forget[1].argv, 3) }, { "tower", "--forget", DIR }, "tower --forget's arguments")
	eq(forget[1].cwd, "/plugin", "tower --forget runs in the plugin's folder")
	eq(forget[1].timeout, 10000, "tower --forget's limit")
	yes(#S.watcher.writes > 0, "the watcher asked again")
	local args = S.lastArgs()
	lacks(table.concat(args, " "), DIR, "the watcher's inputs after Remove")
	S.answer("loops-empty")
	has(S.b.text("main"), "No projects yet", "the block with no project")
	-- the loop it started runs on; killed, nothing starts it again
	local asks = #S.asks
	w.exit(loop, 137, "")
	w.advance(60000)
	eq(#S.asks, asks, "rounds about a removed project")
	eq(#w.children, 2, "processes: the loop isn't started again")
	lacks(table.concat(S.lastArgs(), " "), DIR, "the watcher's inputs a minute later")
end)

case("Remove with a project's Start panel open drops the panel: listed again, its card offers Start and no panel", function(w)
	local S = scene(w, "loops-stopped")
	local b = S.b
	S.select()
	b.press("main", "start")
	w.flush()
	has(b.text("main"), "With 2 slots", "the panel")
	b.choose("main", "remove")
	w.flush()
	S.answer("loops-empty")
	lacks(b.text("main"), "alpha", "the block after Remove")
	w.kv.set("projects", { { path = DIR } })
	S.answer("loops-stopped")
	S.select()
	eq(button(b, "main", "start-loop"), nil, "Start loop")
	lacks(b.text("main"), "With 2 slots", "the card")
	eq(button(b, "main", "start").p.variant, "primary", "Start is the primary button again")
end)

-- ---- Cancel start, a loop that fails at startup, a loop that ends after a plugin reload

case("Cancel start is offered while a start waits for supervise's delay and stops it; once the host launched the loop's process it isn't offered, and a click on a card drawn before does nothing", function(w)
	local S = scene(w, "loops-starting", { projects = { { path = DIR, run = true, slots = 2 } } })
	local b = S.b
	local delay = 2000
	S.sup = function(p)
		return { dir = p.dir, act = "start", delay = delay, args = { "run", "--session", "alpha-work", "--slots", "2" } }
	end
	S.select()
	yes(button(b, "main", "unwant"), "Cancel start before the first round")
	w.advance(500) -- the round: start in 2 s
	yes(button(b, "main", "unwant"), "Cancel start while the start waits")
	has(b.text("main"), "starting", "the project's state")
	eq(#w.children, 1, "processes while it waits")
	b.press("main", "unwant")
	eq(S.entry(DIR).run, nil, "kept running after Cancel start")
	w.advance(10000)
	eq(#w.children, 1, "processes after Cancel start")
	eq(#S.asks, 1, "rounds once nothing is kept running")

	-- launched: no Cancel start from then on
	w.kv.set("projects", { { path = DIR, run = true, slots = 2 } })
	delay = 0
	w.advance(10000) -- the next round launches it
	eq(#w.children, 2, "processes once launched")
	eq(button(b, "main", "unwant"), nil, "Cancel start once its process is launched")
	local before = b.renders
	b.click("unwant=" .. DIR) -- a click drawn before the launch
	eq(S.entry(DIR).run, true, "kept running after a click drawn before the launch")
	yes(b.renders > before, "the block redrawn")
	eq(#w.children, 2, "processes")
	-- the process ends: it waits to start again, and Cancel start is back
	delay = 3000
	w.exit(w.children[2], 1, "")
	w.flush()
	yes(button(b, "main", "unwant"), "Cancel start once its process ended")
end)

case("launching a loop redraws the blocks at once: Cancel start goes in the same tick", function(w)
	local S = scene(w, "loops-starting", { projects = { { path = DIR, run = true, slots = 2 } } })
	S.sup = function(p)
		return { dir = p.dir, act = "start", delay = 0, args = { "run", "--session", "alpha-work", "--slots", "2" } }
	end
	S.select()
	local before = S.b.renders
	w.advance(500)
	eq(#w.children, 2, "processes")
	yes(S.b.renders > before, "the block redrawn by the launch")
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

case("a kv write that fails as a loop launches leaves it unlaunched: the next round spawns it, and its card isn't stuck on starting", function(w)
	local S = scene(w, "loops-starting", { projects = { { path = DIR, run = true, slots = 2 } } })
	S.sup = sup
	S.select()
	tornKv(w, "set", "projects", true)
	w.advance(500) -- the round says start now; the entry can't be written
	eq(#w.children, 1, "processes after the failed write")
	same({ S.entry(DIR).since, S.entry(DIR).pid }, { nil, nil }, "the entry after the failed write")
	yes(button(S.b, "main", "unwant"), "Cancel start still offered: the project isn't marked launched")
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
	lacks(S.b.text("main"), "No projects yet", "the block")
	has(S.b.text("main"), "alpha", "the block shows the project")
end)

case("while Stop's modal asks, every key but ↵ and Esc does nothing: p pauses no loop and the modal still asks", function(w)
	local S = scene(w, "loops-running")
	S.select()
	S.b.choose("main", "stop")
	has(S.b.text("layer"), "Stop alpha's loop?", "the modal")
	for _, k in { { "p", "p" }, { "s", "s" }, { "/", "/" }, { "tab" }, { "down" }, { "e", "e" }, { "i", "i" } } do
		eq(S.b.key(k[1], k[2]), true, `{k[1]} taken by the modal`)
	end
	w.flush()
	same({ #w.callsWith("--pause"), #w.callsWith("--resume") }, { 0, 0 }, "pause and resume runs")
	has(S.b.text("layer"), "Stop alpha's loop?", "the modal still asks")
	yes(S.b.state.confirm, "the confirm")
	S.b.key("escape")
	eq(S.b.state.confirm, nil, "Esc still cancels")
end)

local ERR = "Model bad/nope (generator, evaluator) failed its startup probe"

case("a loop that exits at startup: supervise says failed, the project isn't kept running or started again; the card shows the error, a toast (once) and Retry, which starts it at its last slots", function(w)
	local S = scene(w, "loops-stopped", { projects = { { path = DIR, slots = 3 } } })
	local b = S.b
	S.sup = function(p)
		if p.exit then
			return { dir = p.dir, act = "failed", error = ERR }
		end
		return { dir = p.dir, act = "start", delay = 0, args = { "run", "--session", "alpha-work", "--slots", tostring(p.slots) } }
	end
	S.select()
	b.press("main", "start")
	w.flush()
	eq(count(b, "slots " .. DIR), 3, "the panel offers the slots kept")
	b.press("main", "start-loop")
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
	local t = b.text("main")
	has(t, "The loop exited at startup: " .. ERR, "the card")
	has(t, "Start failed", "the card's facts")
	has(t, "· failed", "the project's state")
	yes(button(b, "main", "retry-start"), "Retry")
	eq(button(b, "main", "start"), nil, "Start")
	eq(#w.toasts, 1, "toasts with two blocks open")
	same(w.toasts[1], { level = "error", text = "alpha: the loop failed to start", sub = ERR }, "the toast")
	local status = w.statuses[#w.statuses]
	same({ status.state, status.opts.msg }, { "error", "alpha: the loop exited at startup" }, "the block's status")
	second.event({ ev = "select", item = "project " .. DIR })
	has(second.text("main"), "The loop exited at startup", "the second block")

	b.press("main", "retry-start")
	w.flush()
	local retried = w.children[3]
	yes(retried, "Retry starts the loop")
	same(retried.argv, loop.argv, "the retried loop's command: the slots it last ran")
	eq(S.entry(DIR).run, true, "kept running after Retry")
	eq(S.asks[#S.asks][1].exit, nil, "supervise's account after Retry")
	S.answer("loops-slots-3")
	lacks(b.text("main"), "The loop exited at startup", "the card once the loop runs")
end)

local SILENT = "exited 137 after 0.2 s with no output, 5 times in a row"

case("a loop that exits at once and silent keeps its count across launches; the fifth is failed and the card shows the text, and Retry starts the count again", function(w)
	local S, loop = started(w, "loops-stopped", nil, 3)
	S.sup = function(p) -- supervision()'s rule for fast silent exits (core.test.js has it): the delay doubles, the count rides on the answer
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
	has(S.b.text("main"), "The loop exited at startup: " .. SILENT, "the card on the project's row")
	has(S.b.text("main"), "· failed", "the project's state")
	S.b.press("main", "retry-start")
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

-- ---- a running loop's Slots field, Apply, and its preview

local function occurrences(text: string, needle: string): number
	local n = 0
	for _ in string.gmatch(text, (string.gsub(needle, "%p", "%%%0"))) do
		n += 1
	end
	return n
end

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

local function apply(b: any): any
	return button(b, "main", "live-apply")
end

case("a running loop's Slots field only changes the field: Apply sends one roundhouse --slots, Revert and Esc put the count back, the preview stays at the loop's own slots and follows Pause, Resume and the loop's slot changes", function(w)
	local S = scene(w, "loops-running", { before = livePlans })
	local b = S.b
	S.select()
	b.choose("main", "slots")
	local live = "live-slots " .. DIR
	w.flush()
	-- the first preview: at the loop's own slots, which the dry run reads from its lock (no --slots)
	local first = dryRuns(w)[1]
	same({ table.unpack(first.argv, 3) }, { "--dry-run", "--json" }, "the preview's arguments")
	eq(first.cwd, DIR, "the preview's directory")
	eq(first.timeout, 30000, "the preview's limit")
	eq(#dryRuns(w), 1, "previews")
	local t = b.text("main")
	has(t, "With 2 slots, 2 in use it would launch nothing now.", "the preview at 2 slots")
	eq(occurrences(t, "no free slot (2 slots, 2 in use)"), 4, "the skipped issues")
	lacks(t, "Not checked", "the live preview: the CLI's notChecked is not shown")
	lacks(t, NOT_CHECKED, "the live preview: the CLI's notChecked text is not shown")
	eq(count(b, live), 2, "the field")
	eq(apply(b).p.disabled, "The loop already runs 2 slots", "Apply while the field matches")
	eq(button(b, "main", "live-revert"), nil, "Revert while the field matches")

	step(b, "inc", live)
	eq(count(b, live), 3, "the field after +")
	eq(apply(b).p.disabled, nil, "Apply once the field differs")
	yes(button(b, "main", "live-revert"), "Revert once the field differs")
	step(b, "dec", live)
	eq(count(b, live), 2, "the field after + and -")
	yes(apply(b).p.disabled, "Apply once the field matches again")
	eq(button(b, "main", "live-revert"), nil, "Revert once the field matches again")
	for _ = 1, 3 do
		step(b, "inc", live)
	end
	eq(count(b, live), 5, "the field at 5")
	w.advance(20000) -- polls pass
	eq(#w.callsWith("--slots"), 0, "the stepper sends nothing")
	has(b.text("main"), "With 2 slots, 2 in use it would launch nothing now.", "the preview is still the loop's own")
	b.press("main", "live-revert")
	eq(count(b, live), 2, "the field after Revert")
	yes(apply(b).p.disabled, "Apply after Revert")
	step(b, "inc", live)
	eq(count(b, live), 3, "the field at 3 again")
	eq(b.key("escape"), true, "Esc with a draft")
	eq(count(b, live), nil, "the panel after Esc: closed, its draft dropped")
	-- Esc has no draft left to revert, so it gives the rail the keys (taken), whose hints the bar then shows
	eq(b.key("escape"), true, "Esc with no draft gives the rail the keys")
	eq(b.state.railFocus, true, "the rail holds the keys")
	has(b.text("dock"), " move", "the bar shows the rail's keys")
	b.choose("main", "slots")
	eq(count(b, live), 2, "the field when the panel opens again")
	for _ = 1, 3 do
		step(b, "inc", live)
	end

	-- Apply: one `roundhouse --slots 5`, in the project; while it runs another click sends nothing
	b.press("main", "live-apply")
	local call = S.ran("--slots", { "--slots", "5" })
	eq(apply(b).p.busy, true, "Apply while it runs")
	eq(apply(b).p.disabled, "A change is running", "Apply while it runs")
	b.click("live-apply=" .. DIR)
	eq(#w.callsWith("--slots"), 1, "sends while one runs")
	S.finish(call, { status = 0 })
	eq(count(b, live), 5, "the field keeps its count until the loop runs it")
	w.advance(20000)
	eq(#w.callsWith("--slots"), 1, "sends after the first (one send)")
	S.loopSlots = 5
	S.answer("loops-slots-5")
	has(b.text("main"), "With 5 slots, 2 in use it would launch now:", "the preview at 5 slots")
	eq(count(b, live), 5, "the field once the loop runs 5")
	yes(apply(b).p.disabled, "Apply once the loop runs 5")
	eq(S.entry(DIR).slots, 5, "the entry's kept slots")
	S.loopSlots = 3
	S.answer("loops-slots-3")
	local t3 = b.text("main")
	has(t3, "With 3 slots, 2 in use it would launch now:", "the preview at 3 slots")
	has(t3, "owned by generator (building)", "the running issue's reason")
	local o2at, skippedAt = string.find(t3, "o2", 1, true), string.find(t3, "Skipped:", 1, true)
	yes(o2at and skippedAt and o2at < skippedAt, "o2 launches, ahead of what's skipped")
	eq(count(b, live), 3, "the field once the loop runs 3")
	eq(occurrences(b.text("main"), "no free slot (3 slots, 2 in use)"), 3, "o3, o4 and o5 wait")
	eq(S.entry(DIR).slots, 3, "the entry's kept slots after another change")

	-- Pause: nothing would launch; Resume: the launches are back
	b.choose("main", "pause")
	S.finish(S.ran("--pause", { "--pause" }), { status = 0 })
	S.loopPaused = true
	S.answer("loops-slots-3-paused")
	t = b.text("main")
	has(t, "The loop is paused: it launches nothing until it's resumed.", "the paused preview")
	has(t, "With 3 slots, 2 in use it would launch nothing now.", "the paused preview")
	b.choose("main", "resume")
	S.finish(S.ran("--resume", { "--resume" }), { status = 0 })
	S.loopPaused = false
	S.answer("loops-slots-3")
	lacks(b.text("main"), "The loop is paused", "the resumed preview")
	has(b.text("main"), "With 3 slots, 2 in use it would launch now:", "the resumed preview")

	-- a refresh keeps the selected row
	eq(b.state.sel, "project " .. DIR, "the selection")
	S.loopSlots = 2
	S.answer("loops-running")
	eq(b.state.sel, "project " .. DIR, "the selection after a refresh")
	has(b.text("main"), "With 2 slots, 2 in use it would launch nothing now.", "the preview after a refresh")

	-- a refresh while a reply is half typed keeps the selected row and the draft
	local key = "ask " .. DIR .. "#h1"
	b.event({ ev = "select", id = "main.frame.page.nav", item = "needs" })
	b.event({ ev = "select", item = key })
	for c in string.gmatch("Half a rep", ".") do
		b.key(c, c)
	end
	eq(b.state.drafts[key], "Half a rep", "the draft")
	S.loopSlots = 4
	S.answer("loops-slots-4")
	w.advance(30000)
	eq(b.state.drafts[key], "Half a rep", "the draft after refreshes")
	eq(b.state.sel, key, "the selected row after refreshes")
	has(b.text("main"), "Slotted h1", "h1's card")
	b.event({ ev = "select", id = "main.frame.page.nav", item = "projects" })
	has(b.text("main"), "With 4 slots, 2 in use it would launch now:", "the preview behind the Needs you view")
	b.event({ ev = "select", id = "main.frame.page.nav", item = "needs" })
	eq(b.state.drafts[key], "Half a rep", "the draft after the views")
	-- nothing in kata: the block ran only dry runs and the loop's controls
	for _, c in w.calls do
		yes(table.find({ "--dry-run", "--slots", "--pause", "--resume" }, c.argv[3]), "an unexpected command: " .. table.concat(c.argv, " "))
	end
end)

case("a Slots Apply that fails shows roundhouse's error in the card and keeps the field's count with Apply enabled, for a retry", function(w)
	local S = scene(w, "loops-running")
	local b = S.b
	S.select()
	b.choose("main", "slots")
	local live = "live-slots " .. DIR
	step(b, "inc", live)
	b.press("main", "live-apply")
	S.finish(S.ran("--slots", { "--slots", "3" }), { status = 1, stderr = "Loop 4242 predates --slots; Stop and Start it to use it.\n" })
	has(b.text("main"), "Loop 4242 predates --slots; Stop and Start it to use it.", "the card")
	eq(count(b, live), 3, "the field")
	eq(apply(b).p.disabled, nil, "Apply")
	b.press("main", "live-apply")
	eq(#w.callsWith("--slots"), 2, "Apply tries again")
	lacks(b.text("main"), "predates --slots", "the card while it retries")
	S.finish(w.callsWith("--slots")[2], { status = 1, timedOut = true })
	has(b.text("main"), "roundhouse --slots 3 timed out after 15 s", "the card after a timeout")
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

-- The head's failure card: its title, Dismiss, and the project it names with its error.
local function failedHead(text: string, title: string, who: string, why: string)
	for _, part in { title, "Dismiss", who, why } do
		has(text, part, "the head's failure card")
	end
end

-- supervise's answer for the fleet: a loop this host launched or adopted runs, a stopped one starts in a session named
-- after its project, at its slots (or the session a Restart kept), and one a Restart detached is awaited until `gone`.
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
		return { dir = p.dir, act = "start", delay = 0, args = { "run", "--session", p.session or name(p.dir), "--slots", tostring(p.slots) } }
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
	local b = S.b
	eq(menuItem(b, "more", "start").disabled, nil, "Start all with four stopped projects")
	eq(menuItem(b, "more", "stop-all").disabled, "No loop is running", "Stop all with none running")
	eq(button(b, "main", "all-restart").p.disabled, "No loop is running", "Restart all with none running")
	b.choose("main", "start")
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
	-- it keeps running those: Start all is disabled once every project runs
	S.answer("loops-fleet-four")
	eq(menuItem(b, "more", "start").disabled, "No stopped project to start", "Start all once every project runs")
	eq(menuItem(b, "more", "stop-all").disabled, nil, "Stop all once they run")
	eq(button(b, "main", "all-restart").p.disabled, nil, "Restart all once they run")
end)

case("Start all asks supervise with each project's name in the block, none for a project under its folder's", function(w)
	local S = fleetScene(w, "loops-fleet-stopped", { { path = RHO, slots = 2, name = "Rho Main" }, { path = SIGMA, slots = 3 }, { path = TAU, slots = 1, name = false }, { path = PHI } })
	S.b.choose("main", "start")
	w.flush()
	same({ lastAsk(S, RHO).name, lastAsk(S, SIGMA).name, lastAsk(S, TAU).name }, { "Rho Main", nil, nil }, "the names supervise is asked with")
end)

case("Restart on one project detaches its loop with --stop --now, keeps it running with the same slots and session, and starts the next loop only once supervise says the detached one is gone; the others are untouched", function(w)
	local S = fleetScene(w, "loops-fleet-three", running(RHO, SIGMA, TAU))
	local b = S.b
	S.select(RHO)
	b.choose("main", "restart", "project " .. RHO)
	S.finish(S.ran("--stop", { "--stop", "--now" }, RHO), { status = 0 })
	local entry = S.entry(RHO)
	same({ entry.run, entry.slots, entry.session, entry.restart, entry.since }, { true, 2, "rho", 11, nil }, "rho's entry after Restart")
	local ask = lastAsk(S, RHO)
	same({ ask.slots, ask.session, ask.restart, ask.own }, { 2, "rho", 11, false }, "what supervise is asked about rho")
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

case("a Restart whose --stop --now fails shows the error in the card and keeps the project as it was", function(w)
	local S = fleetScene(w, "loops-fleet-three", running(RHO, SIGMA, TAU))
	S.select(RHO)
	S.b.choose("main", "restart", "project " .. RHO)
	S.finish(S.ran("--stop", { "--stop", "--now" }, RHO), { status = 1, stderr = "Couldn't signal loop 11: EPERM\n" })
	has(S.b.text("main"), "Couldn't signal loop 11: EPERM", "the card")
	eq(S.entry(RHO).restart, nil, "restart after a failed one")
	eq(#S.asks, 0, "rounds")
end)

case("the update notice counts the loops on older code and its Restart restarts only them", function(w)
	local S = fleetScene(w, "loops-fleet-three", running(RHO, SIGMA, TAU))
	local b = S.b
	lacks(b.text("main"), "Update ready", "the block while no loop runs older code")
	S.answer("loops-fleet-update")
	has(b.text("main"), "Update ready: restart 1 loop", "the update notice")
	has(b.text("main"), "sigma", "the notice names the loops")
	b.press("main", "restart")
	eq(#w.callsWith("--stop"), 1, "runs: only sigma's loop")
	answerIn(w, SIGMA, "--stop --now" == "" and "" or "--stop")
	local entry = S.entry(SIGMA)
	same({ entry.slots, entry.session, entry.restart, entry.run }, { 3, "sigma", 12, true }, "sigma's entry")
	same({ S.entry(RHO).restart, S.entry(TAU).restart }, { nil, nil }, "the others' entries")
	S.answer("loops-fleet-three")
	lacks(b.text("main"), "Update ready", "the notice once the loops run this code")
end)

case("Restart all restarts every running loop and names a project that failed, with its error, until Dismiss; a stopped project is left stopped", function(w)
	local S = fleetScene(w, "loops-fleet-phi", running(RHO, SIGMA, PHI))
	local b = S.b
	b.press("main", "all-restart")
	same({ #ranIn(w, RHO, "--stop"), #ranIn(w, SIGMA, "--stop"), #ranIn(w, PHI, "--stop"), #ranIn(w, TAU, "--stop") }, { 1, 1, 1, 0 }, "runs of --stop --now")
	same({ table.unpack(ranIn(w, RHO, "--stop")[1].argv, 3) }, { "--stop", "--now" }, "rho's command")
	answerIn(w, PHI, "--stop", { status = 1, stderr = "Couldn't signal loop 1: EPERM\n" })
	answerIn(w, RHO, "--stop")
	answerIn(w, SIGMA, "--stop")
	local t = b.text("main")
	failedHead(t, "Restart all: 1 project failed", "phi: ", "Couldn't signal loop 1: EPERM")
	same({ S.entry(RHO).restart, S.entry(SIGMA).restart, S.entry(PHI).restart }, { 11, 12, nil }, "the entries' restarts")
	same({ S.entry(TAU).run, S.entry(TAU).restart }, { nil, nil }, "the stopped project's entry")
	eq(#ranIn(w, TAU, "--stop"), 0, "runs in the stopped project")
	b.press("main", "dismiss")
	lacks(b.text("main"), "project failed", "the head after Dismiss")
	-- the failure goes with the next all-action too
	b.press("main", "all-restart")
	lacks(b.text("main"), "phi: ", "the head while the next Restart all runs")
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
			event = function(_self, pane, ev)
				table.insert(did, { event = ev, pane = pane })
				return true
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
	S.w.commands[id].run(cx)
	return did
end

case("Stop all opens its modal with each choice's effect, Let them finish runs --stop in every running loop, Stop now --stop --now, and the modal closes; Cancel and Esc run nothing", function(w)
	local S = fleetScene(w, "loops-fleet-four", running(RHO, SIGMA, TAU, PHI))
	local b = S.b
	b.choose("main", "stop-all")
	local dock = b.text("layer")
	for _, t in { "Stop 4 loops?", "No session is running.", "Cancel", "Let them finish", "Stop now", "Each starts nothing new, lets its running sessions finish first, then exits.", "Each exits at once" } do
		has(dock, t, "Stop all's modal")
	end
	eq(enterLabel(b), "Stop now", "the choice on ↵")
	b.press("layer", "cancel")
	lacks(b.text("layer"), "Stop 4 loops?", "the layer after Cancel")
	b.choose("main", "stop-all")
	eq(b.key("escape"), true, "Esc on the modal")
	lacks(b.text("layer"), "Stop 4 loops?", "the layer after Esc")
	eq(#w.callsWith("--stop"), 0, "runs while only asking")

	b.choose("main", "stop-all")
	b.press("layer", "stop-now")
	lacks(b.text("layer"), "Stop 4 loops?", "the layer once a choice runs")
	for _, dir in { RHO, SIGMA, TAU, PHI } do
		same({ table.unpack(ranIn(w, dir, "--stop")[1].argv, 3) }, { "--stop", "--now" }, `{dir}'s command`)
		eq(#ranIn(w, dir, "--stop"), 1, `runs in {dir}`)
	end
	for _, dir in { RHO, SIGMA, TAU } do
		answerIn(w, dir, "--stop")
		eq(S.entry(dir).run, nil, `{dir} kept running after Stop now`)
	end
	eq(S.entry(PHI).run, true, "phi kept running until its stop ends")
	answerIn(w, PHI, "--stop")
	eq(S.entry(PHI).run, nil, "phi kept running after Stop now")
	S.answer("loops-fleet-stopped")
	eq(menuItem(b, "more", "start").disabled, nil, "Start all once every loop stopped")

	-- Let them finish: --stop in each
	S.answer("loops-fleet-four")
	b.choose("main", "stop-all")
	b.press("layer", "stop")
	for _, dir in { RHO, SIGMA, TAU, PHI } do
		eq(#ranIn(w, dir, "--stop"), 2, `runs in {dir}`)
		same({ table.unpack(ranIn(w, dir, "--stop")[2].argv, 3) }, { "--stop" }, `{dir}'s command`)
		w.reply(ranIn(w, dir, "--stop")[2], { status = 0 })
	end
	w.flush()
end)

-- ---- A press outside a modal, the Start panel or an edited Slots field closes it as Esc does, in the same click as what it lands on

case("a press outside Stop's modal closes it and runs nothing; a press on its own choice still runs that choice; a press on another control also acts on it", function(w)
	local S = scene(w, "loops-running", { projects = { { path = DIR, run = true } } })
	local b = S.b
	S.select()
	b.choose("main", "stop")
	local before = #w.calls
	b.outside()
	lacks(b.text("layer"), "Stop alpha's loop?", "the layer after a press outside")
	eq(#w.calls, before, "commands run by a press outside")
	eq(S.entry(DIR).run, true, "kept running after a press outside")

	-- its own choice: inside the modal, so the modal stays until the choice runs it
	b.choose("main", "stop")
	b.outside("layer", "stop")
	has(b.text("layer"), "Stop alpha's loop?", "the modal after a press on its own choice")
	b.press("layer", "stop")
	S.finish(S.ran("--stop", { "--stop" }), { status = 0 })
	lacks(b.text("layer"), "Stop alpha's loop?", "the layer once the choice runs")
end)

case("a press elsewhere, with Stop's modal open, closes the modal, and a pick in the card menu then runs as one click", function(w)
	local S = scene(w, "loops-running")
	local b = S.b
	S.select()
	b.choose("main", "stop")
	b.outside() -- a press on the card menu is outside the modal
	lacks(b.text("layer"), "Stop alpha's loop?", "the layer after the press")
	eq(#w.callsWith("--stop"), 0, "stops run")
	b.choose("main", "pause")
	S.finish(S.ran("--pause", { "--pause" }), { status = 0 })
end)

case("a press outside Stop all's modal closes it and runs nothing; a press on its own choice still runs that choice", function(w)
	local S = fleetScene(w, "loops-fleet-four", running(RHO, SIGMA, TAU, PHI))
	local b = S.b
	b.choose("main", "stop-all")
	b.outside()
	lacks(b.text("layer"), "Stop 4 loops?", "the layer after a press outside")
	eq(#w.callsWith("--stop"), 0, "stops run")

	b.choose("main", "stop-all")
	b.outside("layer", "stop-now")
	has(b.text("layer"), "Stop 4 loops?", "the modal after a press on its own choice")
	b.press("layer", "stop-now")
	eq(#ranIn(w, RHO, "--stop"), 1, "the choice runs in rho")
	for _, dir in { RHO, SIGMA, TAU, PHI } do
		answerIn(w, dir, "--stop")
	end
end)

case("a press outside an edited Slots field puts it back to the count the loop runs and runs nothing; Apply, inside, keeps it; an unedited field listens for nothing", function(w)
	local S = scene(w, "loops-running", { before = livePlans })
	local b = S.b
	S.select()
	b.choose("main", "slots")
	w.flush()
	local live = "live-slots " .. DIR
	local before = #w.calls
	b.outside()
	eq(#w.calls, before, "commands run by a press outside an unedited field")
	step(b, "inc", live)
	step(b, "inc", live)
	eq(count(b, live), 4, "the edited field")
	b.outside()
	eq(count(b, live), 2, "the field after a press outside")
	eq(#w.callsWith("--slots"), 0, "slots commands run")

	step(b, "inc", live)
	b.outside("main", "live-apply")
	eq(count(b, live), 3, "the field after a press on Apply")
	b.press("main", "live-apply")
	S.finish(S.ran("--slots", { "--slots", "3" }), { status = 0 })
end)

case("a press outside Start's panel closes it as Cancel does and runs nothing; a press on Start loop, inside, still starts", function(w)
	local S = scene(w, "loops-stopped")
	local b = S.b
	xiPlans(S)
	S.select()
	b.press("main", "start")
	w.flush()
	has(b.text("main"), "With 2 slots", "the open panel")
	local before = #w.calls
	b.outside()
	lacks(b.text("main"), "With 2 slots", "the card after a press outside")
	eq(#w.calls, before, "commands run by a press outside")
	eq(#w.children, 1, "processes: no loop starts")

	b.press("main", "start")
	w.flush()
	b.outside("main", "start-loop")
	has(b.text("main"), "With 2 slots", "the panel after a press on Start loop")
end)

case("Stop all names a project whose stop failed and stops the others", function(w)
	local S = fleetScene(w, "loops-fleet-four", running(RHO, SIGMA, TAU, PHI))
	S.b.choose("main", "stop-all")
	S.b.press("layer", "stop-now")
	answerIn(w, PHI, "--stop", { status = 1, stderr = "Couldn't signal loop 1: EPERM\n" })
	for _, dir in { RHO, SIGMA, TAU } do
		answerIn(w, dir, "--stop")
	end
	failedHead(S.b.text("main"), "Stop all: 1 project failed", "phi: ", "Couldn't signal loop 1: EPERM")
	eq(S.entry(PHI).run, true, "phi kept running")
	eq(S.entry(RHO).run, nil, "rho kept running")
end)

case("the palette's Start all, Restart all and Stop all run the head's action in the open block, else in one they open, once its first answer is in", function(w)
	local S = fleetScene(w, nil, running(RHO, SIGMA))
	-- Start all, no block of the session open: one opens with { all, start }, and acts on its first answer
	local did = palette(S, "start-all", {})
	same(did, { { block = "roundhouse.loops", args = { "all", "start" }, where = "beside" } }, "what Start all did")
	local opened = w.open(6, did[1].args)
	eq(#w.callsWith("--stop"), 0, "runs before an answer")
	eq(#w.children, 1, "processes before an answer")
	S.answer("loops-fleet-two")
	eq(#w.children, 3, "processes once the answer is in: tau and phi start")
	same({ table.unpack(w.children[2].argv, 3) }, { "run", "--session", "tau", "--slots", "1" }, "tau's loop")
	same({ table.unpack(w.children[3].argv, 3) }, { "run", "--session", "phi", "--slots", "2" }, "phi's loop")
	eq(#ranIn(w, RHO, "--stop") + #ranIn(w, SIGMA, "--stop"), 0, "rho and sigma are left alone")
	yes(opened, "the block")
	-- Restart all, a block open: its pane gets the event and the focus; every running loop restarts
	S.answer("loops-fleet-four")
	did = palette(S, "restart-all", { { pane = 5, block = "roundhouse.loops" } })
	same({ did[1], did[2].event, did[2].pane }, { { focus = 5 }, { ev = "action", act = "all=restart" }, 5 }, "what Restart all did")
	eq(#did, 2, "what Restart all did: no block opened")
	S.b.event(did[2].event)
	for _, dir in { RHO, SIGMA, TAU, PHI } do
		eq(#ranIn(w, dir, "--stop"), 1, `runs of --stop --now in {dir}`)
	end
	-- Stop all opens its modal there, as its button does
	did = palette(S, "stop-all", { { pane = 5, block = "roundhouse.loops" } })
	same(did[2].event, { ev = "action", act = "all=stop-all" }, "what Stop all did")
	S.b.event(did[2].event)
	has(S.b.text("layer"), "Stop 4 loops?", "Stop all's modal")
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
