--!strict
-- The Tern plugin's host half following `roundhouse tower --watch`, and the window half's agents, on the fake SDK:
-- kv `agents` and `asked`, tab
-- titles, the watcher's inputs and cadence on the virtual clock, failed answers and restarts, toasts, the running loops'
-- previews, timeouts reported. FIXTURES `host-*` are real towerView answers (test/tern/host/watcher.fixtures.js).
local fake, FIXTURES = ...
local case, eq, same, yes, has, lacks = fake.case, fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local decode, encode = fake.jsonDecode, fake.jsonEncode

local DIR = "/r/alpha"
local TOWER = { "bun", "/plugin/bin/roundhouse", "tower" }

-- The host half loaded with `projects` listed (kv), the watcher started and `respond` (then dry runs, which answer
-- that they can't) answering the processes it runs. Returns the watcher: the one spawned child.
local function hostScene(w: any, opts: any?): any
	local o = opts or {}
	if o.scale then
		w.env.ROUNDHOUSE_TIME_SCALE = tostring(o.scale)
	end
	w.respond(function(call)
		local reply = if o.respond then o.respond(call) else nil
		if reply then
			return reply
		end
		return if table.find(call.argv, "--dry-run") then { status = 1, stdout = '{"error":"no preview here"}' } else nil
	end)
	w.kv.set("projects", o.projects or { { path = DIR } })
	w.load("host")
	w.flush() -- the watcher starts on the next tick
	eq(#w.children, 1, "watchers started")
	return w.children[1]
end

-- What kv `tower` says of the first loop's status line.
local function segments(w: any): string
	local tower = w.kv.get("tower")
	local out = {}
	for _, s in (if tower and tower.status and tower.status[1] then tower.status[1].segments else {}) do
		table.insert(out, s.text)
	end
	return table.concat(out, " | ")
end

-- The inputs the watcher got as its n-th line.
local function line(watcher: any, n: number): any
	yes(watcher.writes[n], `the watcher's line {n}`)
	return decode(watcher.writes[n])
end

-- The key of the first button in the mount whose text is `label`, else nil.
local function buttonText(m: any, label: string): string?
	local found: string? = nil
	local function walk(n: any)
		if not found and n.tag == "button" and n.text == label then
			found = n.key
		end
		for _, c in n.children do
			walk(c)
		end
	end
	walk(m.node(""))
	return found
end

-- Clicks the button labelled `label`; whether there was one.
local function pressText(m: any, label: string): boolean
	local key = buttonText(m, label)
	if key then
		m.click(key)
	end
	return key ~= nil
end

-- What the window filed for a block (its `agents` actions: inbox requests) is delivered by the host's poll, every 250 ms
-- times the case's time scale (30 here): the returned function runs the clock past one.
local function forwarder(w: any, _b: any): () -> ()
	return function()
		w.advance(8000)
	end
end

-- ---- the window half: kv agents and asked

case("kv agents follows each agent, an exited one leaves it, and the plugin toasts no agent event", function(w)
	w.agents = { { pane = 3, state = "working" }, { pane = 4, state = "working" }, { pane = 5, state = "working" }, { pane = 6, state = "working" } }
	w.load("window")
	w.flush()
	same(w.kv.get("agents"), { ["3"] = "working", ["4"] = "working", ["5"] = "working", ["6"] = "working" }, "agents as the window loads")
	-- a session's agent waits for input (what Tern banners), and says what it asked
	w.agents[2].state, w.agents[2].last_message = "waiting_input", "Proceed?"
	w.fire("agent_state", { pane = 4, state = "waiting_input" })
	eq(w.kv.get("agents")["4"], "waiting_input", "the waiting agent")
	same(w.kv.get("asked"), { ["4"] = "Proceed?" }, "what it asked")
	-- a turn ends; another agent fails (idle)
	w.agents[1].state = "idle"
	w.fire("agent_state", { pane = 3, state = "idle" })
	eq(w.kv.get("agents")["3"], "idle", "the agent whose turn ended")
	-- an agent exits (Tern lists it as exited) and one's tab closes (it is no longer listed): both leave kv at once
	w.agents[4].state = "exited"
	w.fire("agent_finished", { pane = 6 })
	table.remove(w.agents, 3)
	w.fire("agent_finished", { pane = 5 })
	same(w.kv.get("agents"), { ["3"] = "idle", ["4"] = "waiting_input" }, "agents once two are gone")
	eq(#w.toasts, 0, "toasts for any agent event")
	-- a change no event announced reaches kv at the backstop, every 10 s
	w.agents[1].state = "working"
	w.advance(9999 - w.now)
	eq(w.kv.get("agents")["3"], "idle", "kv before the backstop")
	w.advance(1)
	eq(w.kv.get("agents")["3"], "working", "kv at the 10 s backstop")
	eq(#w.toasts, 0, "toasts after the backstop")
end)

case("the window's agents backstop follows ROUNDHOUSE_TIME_SCALE", function(w)
	w.env.ROUNDHOUSE_TIME_SCALE = "0.5"
	w.agents = { { pane = 3, state = "working" } }
	w.load("window")
	w.flush()
	w.agents[1].state = "idle"
	w.advance(4999 - w.now)
	eq(w.kv.get("agents")["3"], "working", "kv before 5 s")
	w.advance(1)
	eq(w.kv.get("agents")["3"], "idle", "kv at 5 s")
end)

case("a kv set that fails in the window's sync is tried again at the backstop: agents and asked get the new text", function(w)
	w.agents = { { pane = 3, state = "working" } }
	w.load("window")
	w.flush()
	local kv = w.tern.kv
	local set = rawget(kv, "set")
	rawset(kv, "set", function(k: string, v: any)
		if k == "asked" then
			rawset(kv, "set", set) -- once
			error("EOF while parsing a list at line 1 column 14", 0)
		end
		return set(k, v)
	end)
	w.agents[1].state, w.agents[1].last_message = "waiting_input", "Proceed?"
	eq(pcall(w.fire, "agent_state", { pane = 3, state = "waiting_input" }), false, "the sync raised")
	same(w.kv.get("asked"), {}, "kv asked after the failed set")
	w.advance(10000 - w.now) -- the backstop
	same(w.kv.get("agents"), { ["3"] = "waiting_input" }, "kv agents at the backstop")
	same(w.kv.get("asked"), { ["3"] = "Proceed?" }, "kv asked at the backstop")
end)

case("the window writes agents and asked to kv as it loads, and Answer waiting agent is there", function(w)
	local data = decode(FIXTURES["host-waiting"])
	w.kv.set("tower", { sessions = data.sessions, waiting = data.waiting, status = data.status, carly = data.carly })
	w.kv.set("agents", {})
	w.kv.set("asked", {})
	w.agents = { { pane = 7, state = "waiting_input", last_message = "Proceed?" } }
	w.load("window")
	w.flush() -- the load timer, at virtual 0: no 10 s timer, no draw comes between the load and the read
	eq(w.now, 0, "the clock at the first sync")
	same(w.kv.get("agents"), { ["7"] = "waiting_input" }, "kv agents as it loads")
	same(w.kv.get("asked"), { ["7"] = "Proceed?" }, "kv asked as it loads")
	local answer = w.commands.answer
	yes(answer.available(), "Answer waiting agent is available")
	answer.run(w.cx)
	eq(#w.picks, 1, "the answer pick")
	local item = w.picks[1].opts.items[1]
	eq(item.label, "g1 (generator)", "the pick's session")
	eq(item.detail, "Proceed?", "what it asked")
	eq(item.group, "alpha", "its project")
	eq(item.pane, 7, "its pane")
	-- the agent goes back to work: the tower's next answer lists nothing waiting, and the command is gone
	w.agents[1].state = "working"
	w.fire("agent_state", { pane = 7, state = "working" })
	local working = decode(FIXTURES["host-working"])
	w.kv.set("tower", { sessions = working.sessions, waiting = working.waiting, status = working.status, carly = working.carly })
	yes(not answer.available(), "Answer waiting agent while nothing waits")
end)

case("an agent_state event for a waiting pane reads its transcript again though its last_message is unchanged: a new question shows; another pane's event leaves the read alone", function(w)
	local function question(text: string): any
		return { { tools = { { name = "ask", status = "running", target = text } } } }
	end
	w.transcripts[4] = question("Red or blue?")
	w.agents = { { pane = 4, state = "waiting_input", last_message = "" }, { pane = 5, state = "working" } }
	w.load("window")
	w.fire("agent_state", { pane = 4, new = "waiting_input" })
	same(w.kv.get("asked"), { ["4"] = "Red or blue?" }, "the first question")
	local reads = #w.transcriptCalls
	-- a second question with the same (empty) last_message
	w.transcripts[4] = question("Which size?")
	w.fire("agent_state", { pane = 5, new = "working" })
	same(w.kv.get("asked"), { ["4"] = "Red or blue?" }, "another pane's event: no new read")
	eq(#w.transcriptCalls, reads, "no transcript read")
	w.fire("agent_state", { pane = 4, old = "waiting_input", new = "waiting_input" })
	same(w.kv.get("asked"), { ["4"] = "Which size?" }, "its own event: the new question")
	eq(#w.transcriptCalls, reads + 1, "one more read")
end)

case("the window writes agents and asked on window_start, before any timer", function(w)
	w.agents = { { pane = 7, state = "waiting_input", last_message = "Proceed?" } }
	w.load("window")
	w.fire("window_start")
	same(w.kv.get("agents"), { ["7"] = "waiting_input" }, "kv agents at window_start")
	same(w.kv.get("asked"), { ["7"] = "Proceed?" }, "kv asked at window_start")
end)

case("a waiting agent's 200,000-character last message starts the watcher with every argument under 128 KiB", function(w)
	w.agents = { { pane = 7, state = "waiting_input", last_message = string.rep("é", 200000) } }
	w.load("window")
	w.flush()
	eq(utf8.len(w.kv.get("asked")["7"]), 16000, "the characters kv asked keeps")
	local watcher = hostScene(w)
	yes(table.find(watcher.argv, "--asked"), "the watcher's --asked")
	for i, a in watcher.argv do
		yes(#a < 128 * 1024, `argument {i} is {#a} bytes`)
	end
end)

case("a waiting pane's transcript is read when it starts waiting, not on every sync; leaving and re-entering reads it again", function(w)
	local function ask(q: string): any
		return { { tools = { { name = "ask", status = "running", target = q } } } }
	end
	w.agents = { { pane = 7, state = "working" } }
	w.load("window")
	w.fire("window_start")
	eq(#w.transcriptCalls, 0, "nothing read while it works")
	w.agents[1].state = "waiting_input"
	w.transcripts[7] = ask("Which one?")
	w.fire("agent_state", { pane = 7, state = "waiting_input" })
	same(w.kv.get("asked"), { ["7"] = "Which one?" }, "the open ask's question")
	for _ = 1, 3 do
		w.fire("agent_state", { pane = 8, state = "working" })
	end
	eq(#w.transcriptCalls, 1, "one read over three further syncs")
	same(w.kv.get("asked"), { ["7"] = "Which one?" }, "the question kept")
	-- a changed last_message is read again
	w.agents[1].last_message = "Proceed?"
	w.fire("agent_state", { pane = 7, state = "waiting_input" })
	eq(#w.transcriptCalls, 2, "a read for the new last_message")
	same(w.kv.get("asked"), { ["7"] = "Proceed?\n\nWhich one?" }, "message and question")
	-- leaving drops it; entering again reads the new question
	w.agents[1].state = "working"
	w.fire("agent_state", { pane = 7, state = "working" })
	same(w.kv.get("asked"), {}, "dropped once it stops waiting")
	w.agents[1].state, w.agents[1].last_message = "waiting_input", nil
	w.transcripts[7] = ask("Another?")
	w.fire("agent_state", { pane = 7, state = "waiting_input" })
	eq(#w.transcriptCalls, 3, "a read as it re-enters")
	same(w.kv.get("asked"), { ["7"] = "Another?" }, "the new question")
end)

case("a second pane entering waiting_input reads only its own transcript", function(w)
	w.agents = { { pane = 7, state = "waiting_input" }, { pane = 9, state = "working" } }
	w.transcripts[7] = { { tools = { { name = "ask", status = "running", target = "One?" } } } }
	w.transcripts[9] = { { tools = { { name = "ask", status = "running", target = "Two?" } } } }
	w.load("window")
	w.fire("window_start")
	same(w.transcriptCalls, { 7 }, "pane 7 read as the window starts")
	w.agents[2].state = "waiting_input"
	w.fire("agent_state", { pane = 9, state = "waiting_input" })
	same(w.transcriptCalls, { 7, 9 }, "only pane 9 read")
	same(w.kv.get("asked"), { ["7"] = "One?", ["9"] = "Two?" }, "both questions")
	w.agents[1].state = "exited"
	w.fire("agent_finished", { pane = 7 })
	same(w.kv.get("asked"), { ["9"] = "Two?" }, "an exited pane's text dropped")
end)

-- ---- the host's watcher: its answers with nothing open, and what opening a block asks

case("with no block open the watcher's answers keep kv tower current and start no other tower; opening a block asks at once", function(w)
	local watcher = hostScene(w, { scale = 0.5 })
	w.say(watcher, FIXTURES["host-quiet"])
	eq(segments(w), "alpha 0/2 busy | main ✓ ok | none need you | updated just now", "kv tower after the first answer")
	-- a run's change: the watcher prints it, and kv follows at once, ahead of the backstop (5 s at this scale)
	w.say(watcher, FIXTURES["host-busy"])
	eq(w.now, 0, "the clock when the change shows")
	has(segments(w), "alpha 1/2 busy", "kv tower after a run's change")
	eq(#w.callsWith("--dry-run"), 0, "previews with no block open")
	eq(#w.callsWith("tower"), 0, "processes that are no watcher")
	eq(#w.children, 1, "watchers")
	same({ watcher.argv[3], watcher.argv[4] }, { "tower", "--watch" }, "the watcher's command")
	-- opening the block: the watcher is asked at once and the answer drawn is the fresh one
	local before = #watcher.writes
	local b = w.open(5)
	eq(#watcher.writes, before + 1, "the watcher asked as the block opens")
	eq(w.now, 0, "the clock as the block opens")
	has(b.mount.text(), "1/2", "the Busy tile")
	w.say(watcher, FIXTURES["host-busy"])
	eq(#w.callsWith("tower"), 0, "processes that are no watcher once open")
	eq(#w.children, 1, "watchers once open")
end)

case("a session whose pane exits updates its row at once, ahead of the poll; the agent's changes reach the watcher at once", function(w)
	local watcher = hostScene(w, { scale = 30 }) -- the polls come five minutes apart
	local b = w.open(5)
	w.say(watcher, FIXTURES["host-working"])
	w.agents = { { pane = 7, state = "working" } }
	w.load("window")
	local send = forwarder(w, b)
	w.flush()
	send()
	local n = #watcher.writes
	same(line(watcher, n).args, { "--agents", '{"7":"working"}', "--asked", "{}", "--interactive", '{"7":{"managed":false}}', "--project", DIR }, "the watcher's inputs with the agent working")
	b.event({ ev = "action", act = "item", value = "run r1" })
	has(b.mount.text(), "Working", "the session's row")
	-- the agent waits for input: the window's agent_state, its `agents` action to the block, a line to the watcher
	w.agents[1].state, w.agents[1].last_message = "waiting_input", "Proceed?"
	w.fire("agent_state", { pane = 7, state = "waiting_input" })
	send()
	eq(#watcher.writes, n + 1, "a line for the agent waiting")
	same(line(watcher, n + 1).args, { "--agents", '{"7":"waiting_input"}', "--asked", '{"7":"Proceed?"}', "--interactive", '{"7":{"managed":false}}', "--project", DIR }, "the inputs with the agent waiting")
	w.say(watcher, FIXTURES["host-waiting"])
	has(b.mount.text(), "Asks you", "the row while its agent asks")
	-- working again
	w.agents[1].state = "working"
	w.fire("agent_state", { pane = 7, state = "working" })
	send()
	eq(#watcher.writes, n + 2, "a line for the agent working again")
	w.say(watcher, FIXTURES["host-working"])
	has(b.mount.text(), "Working", "the sheet working again")
	-- the pane exits: Tern reports no agent_finished for an agent typed into a shell; pane_exited is the host's word
	w.fire("pane_exited", { pane = 7 })
	eq(#watcher.writes, n + 3, "a line for the pane's exit")
	same(line(watcher, n + 3).args, { "--agents", "{}", "--asked", "{}", "--interactive", "{}", "--project", DIR }, "the inputs without the exited pane, whatever kv agents says")
	eq(w.kv.get("agents")["7"], "working", "kv agents still lists it until the window writes")
	w.say(watcher, FIXTURES["host-ended"])
	has(b.mount.text(), "running", "the sheet once its pane exited")
	lacks(b.mount.text(), "working", "the sheet once its pane exited")
	yes(w.now < 300000, "the clock: far short of the five-minute poll")
	-- a user's own shell polls nothing, a session's command line does
	w.fire("pane_exited", { pane = 99 })
	eq(#watcher.writes, n + 3, "a line for a pane no loop session runs in")
	w.fire("command_started", { pane = 99, line = "ls" })
	eq(#watcher.writes, n + 3, "a line for a user's own command")
	w.fire("command_started", { pane = 99, line = "ROUNDHOUSE_SESSION=alpha-g1 omp" })
	eq(#watcher.writes, n + 4, "a line for a loop's session command")
end)

case("an idle block starts no tower process and at most a quarter of the supervise processes the 2 s timers did", function(w)
	local supervise = 0
	local watcher = hostScene(w, {
		projects = { { path = DIR, run = true } },
		respond = function(call)
			if table.find(call.argv, "supervise") then
				supervise += 1
				return { status = 0, stdout = encode({ now = 1, projects = { { dir = DIR, act = "running" } } }) }
			end
			return nil
		end,
	})
	local b = w.open(5)
	w.say(watcher, FIXTURES["host-quiet"])
	has(b.mount.text(), "0/2", "the block's session count")
	w.advance(10000 - w.now) -- the block's opening has settled
	local from, writes, towers, spawned = supervise, #watcher.writes, #w.callsWith("tower"), #w.children
	for _ = 1, 6 do -- a minute, the watcher answering each backstop's line
		w.advance(10000)
		w.say(watcher, FIXTURES["host-quiet"])
	end
	eq(#w.callsWith("tower") - towers, 0, "towers started in a minute")
	eq(#w.children - spawned, 0, "watchers started in a minute")
	eq(#watcher.writes - writes, 6, "the backstop's lines to the one watcher in a minute")
	eq(supervise - from, 6, "supervise rounds in a minute")
	yes(supervise - from <= 30 / 4, "at most a quarter of the 30 rounds a 2 s timer starts")
end)

case("a failing tower with no earlier data shows the offline card with Reconnect, which starts the watcher again at once", function(w)
	local tries = 0
	w.spawnFails = function(_argv)
		tries += 1
		return "Argument list too long (os error 7)"
	end
	w.env.ROUNDHOUSE_TIME_SCALE = "30" -- restarts 30 s apart, doubling
	local asked = {}
	w.respond(function(call)
		if table.find(call.argv, "--outage") then
			table.insert(asked, call)
			return { status = 1, stderr = "no snapshot" } -- nothing is kept to draw stale
		end
		return nil
	end)
	w.kv.set("projects", { { path = "/r/" .. string.rep("x", 100) } })
	w.load("host")
	w.flush()
	eq(tries, 1, "start attempts")
	local b = w.open(5)
	w.flush()
	local main = b.mount.text()
	has(main, "Roundhouse isn't connected", "the offline card: no answer yet")
	has(main, "roundhouse tower couldn't start: Argument list too long", "the tool's error under it")
	lacks(main, "No projects yet", "the empty state")
	yes(buttonText(b.mount, "Reconnect"), "Reconnect on the card")
	eq(#asked, 1, "the stale snapshot asked for when the start failed")
	-- the restarts come 30 s, then 60 s apart
	w.advance(29999 - w.now)
	eq(tries, 1, "start attempts before 30 s")
	w.advance(1)
	eq(tries, 2, "start attempts at 30 s")
	w.advance(59999)
	eq(tries, 2, "start attempts before 90 s")
	w.advance(1)
	eq(tries, 3, "start attempts at 90 s")
	eq(#asked, 3, "the stale snapshot asked for after each failed start")
	-- fixed, then `r`: the watcher starts at once, not when its backoff ends
	w.spawnFails = nil
	w.kv.set("projects", {})
	pressText(b.mount, "Reconnect")
	local pressed = w.now
	w.flush()
	eq(w.now, pressed, "the clock when the watcher starts")
	eq(#w.children, 1, "watchers after r")
	w.say(w.children[1], FIXTURES["host-empty"])
	has(b.mount.text(), "No projects yet", "the empty state")
	lacks(b.mount.text(), "isn't connected", "the offline card once it answers")
end)

case("a tower answer of null or JSON without sections is a failed answer: the status goes stale and the next answer still lands", function(w)
	local outages = {}
	local watcher = hostScene(w, {
		respond = function(call)
			if table.find(call.argv, "--outage") then
				table.insert(outages, call)
				return { status = 0, stdout = FIXTURES["host-stale"] }
			end
			return nil
		end,
	})
	local b = w.open(5)
	w.say(watcher, FIXTURES["host-quiet"])
	eq(segments(w), "alpha 0/2 busy | main ✓ ok | none need you | updated just now", "kv tower before")
	for i, bad in { "null", "{}" } do
		w.say(watcher, bad)
		w.flush()
		eq(#outages, i, `outages asked after ${bad}`)
		local call = outages[i]
		same({ table.unpack(call.argv, 1, 4) }, { "bun", "/plugin/bin/roundhouse", "tower", "--outage" }, "the outage's command")
		has(call.argv[5], "roundhouse tower's answer was unusable", "why it asked")
		eq(call.cwd, "/plugin", "the outage's directory")
		eq(call.timeout, 10000, "the outage's timeout")
		has(segments(w), "stale · updated", "kv tower stale")
		has(b.mount.text(), "stale", "the block stale")
	end
	eq(#w.children, 1, "watchers: the stand-in answered all of them")
	-- the watcher runs on: its next answer is drawn fresh, and a restart carries its seen on
	w.say(watcher, FIXTURES["host-busy"])
	has(segments(w), "alpha 1/2 busy", "kv tower after the fresh answer")
	lacks(segments(w), "stale", "kv tower after the fresh answer")
	eq(#outages, 2, "outages asked after a good answer")
	-- the watcher exits: the snapshot drawn stale again, the next one 1 s later with the last answer's seen
	w.exit(watcher, -1)
	w.flush()
	eq(#outages, 3, "outages asked after the exit")
	has(outages[3].argv[5], "roundhouse tower --watch exited -1", "why it asked after the exit")
	w.advance(999)
	eq(#w.children, 1, "watchers before the restart")
	w.advance(1)
	eq(#w.children, 2, "watchers after the restart")
	yes(table.find(w.children[2].argv, "--seen"), "the restarted watcher carries seen on")
	w.say(w.children[2], FIXTURES["host-busy"])
	lacks(segments(w), "stale", "kv tower once the restarted watcher answers")
end)

case("a kv write that raises while drawing an answer doesn't stop later answers", function(w)
	local outages = 0
	local watcher = hostScene(w, {
		respond = function(call)
			if table.find(call.argv, "--outage") then
				outages += 1
				return { status = 0, stdout = FIXTURES["host-stale"] }
			end
			return nil
		end,
	})
	w.open(5)
	w.say(watcher, FIXTURES["host-quiet"])
	w.kvReadOnly = true
	w.say(watcher, FIXTURES["host-busy"]) -- writing the tower raises in the callback
	w.flush()
	eq(outages, 1, "outages asked for the answer that raised")
	has(segments(w), "alpha 0/2 busy", "kv tower while read-only")
	lacks(segments(w), "1/2", "kv tower while read-only")
	w.kvReadOnly = false
	w.say(watcher, FIXTURES["host-busy"])
	has(segments(w), "alpha 1/2 busy", "kv tower after it is writable again")
	eq(#w.children, 1, "watchers: the same one answered")
end)

-- ---- a toast, the previews, timeouts

case("an answer carrying an info notice and an alert shows one toast at the alert's level, both texts in it", function(w)
	local watcher = hostScene(w)
	w.open(5)
	w.open(6)
	w.say(watcher, FIXTURES["host-toast-first"]) -- the first answer only learns
	eq(#w.toasts, 0, "toasts for the first answer")
	w.say(watcher, FIXTURES["host-toast"])
	eq(#w.toasts, 1, "toasts for the answer with both notices (two blocks open)")
	eq(w.toasts[1].level, "error", "the toast's level: the alert's")
	eq(w.toasts[1].text, "alpha: t1 (generator) is blocked: its tab is gone · alpha: Pick a name needs you", "the toast's text, the alert's first")
	has(w.toasts[1].sub, "t5 · which product name?", "the toast's sub line")
end)

-- Each fixture in turn, as the watcher answers; returns the toasts each one raised, as "level: text" (none: "").
local function toastsOver(w: any, watcher: any, names: { string }): { string }
	local out = {}
	for _, name in names do
		local before = #w.toasts
		w.say(watcher, FIXTURES[name])
		local t = w.toasts[before + 1]
		eq(#w.toasts - before, if t then 1 else 0, `toasts for {name}`)
		table.insert(out, if t then `{t.level}: {t.text}` else "")
	end
	return out
end

case("a live approval Tern announces raises no toast: on a restart, repeated polls, resolution or a covered recurrence; one with no tab listed still does", function(w)
	local watcher = hostScene(w, { projects = { { path = DIR }, { path = "/r/beta" } } })
	w.open(5)
	same(toastsOver(w, watcher, { "live-restart", "live-approval", "live-again", "live-resolved", "live-recurs" }), { "", "", "", "", "" }, "toasts while Tern lists the agent")
	-- a live approval is the session's state, not a need: the count stays empty
	w.say(watcher, FIXTURES["live-recurs"])
	has(segments(w), "none need you", "the status line")
	same(toastsOver(w, watcher, { "live-uncovered" }), { "error: alpha: g1 (Fix the widget) is waiting for you to approve write in its tab." }, "the fallback toast")
end)

case("blocked runs, a failing main, proposals and budget holds in two projects toast once per transition, with no tab", function(w)
	local watcher = hostScene(w, { projects = { { path = DIR }, { path = "/r/beta" } } })
	w.open(5)
	same(toastsOver(w, watcher, { "hold-quiet", "hold-new", "hold-again", "hold-cleared", "hold-recurs" }), {
		"",
		"error: alpha: t1 (generator) is blocked: its tab is gone · alpha: main fails the check at abcdef12: t9 is the only work admitted. · beta: The loop is draining: this run spent $1.25 of its $1.00 budget. · beta: Tidy config needs you · beta: Big refactor needs you",
		"",
		"",
		"info: beta: Big refactor needs you",
	}, "the toasts")
end)

case("an agent's live question raises no toast; once its session leaves it as a held question, one toast says so", function(w)
	local watcher = hostScene(w)
	w.open(5)
	same(toastsOver(w, watcher, { "ask-quiet", "ask-live", "ask-held" }), { "", "", "info: alpha: Fix the widget needs you" }, "the toasts")
end)

case("a session start with no Slots panel open runs no dry run; open panels in two blocks run one per loop and key; agents actions that change nothing ask the watcher nothing", function(w)
	local watcher = hostScene(w)
	local b1, b2 = w.open(5), w.open(6)
	w.say(watcher, FIXTURES["host-quiet"])
	w.flush()
	eq(#w.callsWith("--dry-run"), 0, "dry runs with no Slots panel open")
	-- a session starts (the live key changes): still no panel open, no dry run
	w.say(watcher, FIXTURES["host-busy"])
	w.flush()
	eq(#w.callsWith("--dry-run"), 0, "dry runs for a session start with no Slots panel open")
	-- opening the panel runs it once; the second block opening it too runs none
	b1.event({ ev = "preview", value = DIR .. "\n2" })
	w.flush()
	local runs = w.callsWith("--dry-run")
	eq(#runs, 1, "dry runs once the panel opens")
	same({ table.unpack(runs[1].argv, 3) }, { "--dry-run", "--json", "--slots", "2" }, "the dry run's arguments")
	eq(runs[1].cwd, DIR, "the dry run's directory")
	eq(runs[1].timeout, 30000, "the dry run's timeout")
	b2.event({ ev = "preview", value = DIR .. "\n2" })
	w.flush()
	eq(#w.callsWith("--dry-run"), 2, "dry runs once the second block asks again: the first one failed, and a failed preview is asked again")
	w.say(watcher, FIXTURES["host-busy"])
	eq(#w.callsWith("--dry-run"), 2, "dry runs for the same live key")
	-- the loop's live key changes (the session ends): both panels open, one more dry run
	w.say(watcher, FIXTURES["host-quiet"])
	w.flush()
	eq(#w.callsWith("--dry-run"), 3, "dry runs for the new key: one for both blocks")
	-- twenty `agents` actions with the agents as they were: no line of inputs
	local quiet = #watcher.writes
	for _ = 1, 20 do
		b1.event({ ev = "action", act = "agents" })
	end
	eq(#watcher.writes, quiet, "lines for agents that changed nothing")
	-- agents that did change: one line, with them; the second block told of the same change costs none
	w.kv.set("agents", { ["4242"] = "working" })
	b1.event({ ev = "action", act = "agents" })
	b2.event({ ev = "action", act = "agents" })
	eq(#watcher.writes, quiet + 1, "lines for agents that changed")
	has(watcher.writes[#watcher.writes], "4242", "the line's agents")
	eq(#w.callsWith("tower"), 0, "processes that are no watcher")
	eq(#w.children, 1, "all of it went to the one watcher")
end)

-- The Overview with nu's loop running a session and xi set up and stopped; a press in a project's card.
local function nuXi(w: any): (any, any)
	local calls = {}
	local watcher = hostScene(w, {
		projects = { { path = "/r/nu" }, { path = "/r/xi" } },
		respond = function(call)
			if table.find(call.argv, "--pause") or table.find(call.argv, "--dry-run") then
				table.insert(calls, call)
				return { status = -1, timedOut = true, delay = call.timeout } -- killed at its timeout
			end
			return nil
		end,
	})
	local b = w.open(5)
	w.say(watcher, FIXTURES["host-nu-xi"])
	return b, watcher
end

-- Presses a control as the UI sends it, on the model it last drew: act "<rev>\n<kind>\n<dir>\n<arg>".
local function press(b: any, kind: string, dir: string, arg: string)
	b.event({ ev = "act", value = `{b.mount.model.rev}\n{kind}\n{dir}\n{arg}` })
end

-- The text of project name's page (nu or xi), showing it.
local function page(b: any, name: string): string
	b.event({ ev = "action", act = "project", value = "/r/" .. name })
	return b.mount.text()
end

case("a roundhouse process that times out is reported as timed out: a control, a dry run, the Start panel's preview", function(w)
	local b = nuXi(w)
	eq(#w.callsWith("--dry-run"), 0, "dry runs before nu's Slots panel opens")
	b.event({ ev = "preview", value = "/r/nu\n2" }) -- its Slots panel shows the running loop's preview
	local runs = w.callsWith("--dry-run")
	eq(#runs, 1, "dry runs: nu's own preview")
	eq(runs[1].cwd, "/r/nu", "nu's dry run's directory")
	eq(runs[1].timeout, 30000, "its timeout")
	press(b, "ctl", "/r/nu", "pause")
	local pause = w.callsWith("--pause")
	eq(#pause, 1, "pauses")
	same({ table.unpack(pause[1].argv, 3) }, { "--pause" }, "the pause's arguments")
	eq(pause[1].cwd, "/r/nu", "the pause's directory")
	eq(pause[1].timeout, 15000, "the pause's timeout")
	b.event({ ev = "preview", value = "/r/xi\n2" }) -- the Start panel's Slots preview
	local starts = {}
	for _, c in w.callsWith("--slots") do
		if c.cwd == "/r/xi" then
			table.insert(starts, c)
		end
	end
	eq(#starts, 1, "the Start panel's dry runs")
	eq(starts[1].timeout, 30000, "its timeout")
	lacks(b.mount.text(), "timed out", "any page before the deadlines")
	w.advance(14999)
	lacks(page(b, "nu"), "roundhouse --pause timed out", "nu's page before its pause's 15 s")
	w.advance(1)
	has(page(b, "nu"), "roundhouse --pause timed out after 15 s", "nu's page after its pause's 15 s")
	lacks(b.mount.text(), "roundhouse --dry-run timed out", "nu's page before its dry run's 30 s")
	w.advance(15000)
	local nu = page(b, "nu")
	has(nu, "roundhouse --pause timed out after 15 s", "nu's page at 30 s")
	lacks(nu, "Can't tell what it would launch:", "nu's page: the one preview is xi's now, the latest asked")
	page(b, "xi")
	local preview = b.mount.model.work.preview
	eq(preview.dir, "/r/xi", "the preview is xi's")
	has(preview.error, "roundhouse --dry-run timed out after 30 s", "xi's Start panel's reason")
end)

case("a watcher that finds no bun (exit 127) starts no --outage, and starts again 1 s, 2 s, then 4 s later", function(w)
	local outages = 0
	local watcher = hostScene(w, {
		respond = function(call)
			if table.find(call.argv, "--outage") then
				outages += 1
				return { status = 0, stdout = FIXTURES["host-stale"] }
			end
			return nil
		end,
	})
	local b = w.open(5)
	w.say(watcher, FIXTURES["host-quiet"])
	-- the watcher killed: only its exit asks for the kept snapshot
	w.exit(watcher, -1)
	w.flush()
	eq(outages, 1, "outages asked for the killed watcher")
	local at = w.now
	for i, wait in { 1000, 2000, 4000 } do
		w.advance(wait - 1)
		eq(#w.children, i, `watchers before start {i + 1}`)
		w.advance(1)
		eq(#w.children, i + 1, `watchers at start {i + 1}`)
		eq(w.now, at + wait, `the clock at start {i + 1}`)
		at = w.now
		w.exit(w.children[i + 1], 127, "env: bun: No such file or directory")
		w.flush()
		has(b.mount.text(), "stale", "the block stays on its stale snapshot")
	end
	eq(outages, 1, "outages asked once three starts found no bun")
	-- no stderr: the exit says its status
	w.advance(8000)
	w.exit(w.children[5], 127)
	has(b.mount.text(), "stale", "the block stale with no stderr")
	eq(outages, 1, "outages asked after the 127 with no stderr")
end)

case("a watcher silent for 3 backstop periods is killed, its exit draws the outage and the next one starts", function(w)
	local outages = 0
	local watcher = hostScene(w, {
		respond = function(call)
			if table.find(call.argv, "--outage") then
				outages += 1
				return { status = 0, stdout = FIXTURES["host-stale"] }
			end
			return nil
		end,
	})
	local b = w.open(5)
	w.say(watcher, FIXTURES["host-quiet"])
	-- one that answers each backstop's line runs on
	for _ = 1, 4 do
		w.advance(10000)
		w.say(watcher, FIXTURES["host-quiet"])
	end
	eq(rawget(watcher, "killed"), nil, "an answering watcher killed")
	-- silent from here: three backstop periods aren't more than three
	w.advance(30000)
	eq(rawget(watcher, "killed"), nil, "the watcher killed after 3 silent backstop periods")
	lacks(b.text("main"), "stale", "the block before the kill")
	w.advance(10000)
	yes(watcher.killed, "the watcher killed after 4 silent backstop periods")
	eq(#w.children, 1, "watchers before its exit")
	w.exit(watcher, -1)
	w.flush()
	eq(outages, 1, "outages asked for the killed watcher")
	has(b.text("main"), "stale", "the block once it exits")
	w.advance(1000)
	eq(#w.children, 2, "watchers after the restart")
	w.say(w.children[2], FIXTURES["host-quiet"])
	lacks(b.text("main"), "stale", "the block once the new watcher answers")
end)

case("reopen drops a loop omp's --session-id and prompt only when Tern restores that session, and leaves every other command", function(w)
	w.load("host")
	local reopen = w.handlers.reopen[1]
	local id = "0b6f6a2e-1f6c-4c3e-9d2a-5d1c2b3a4f5e"
	local cmd = `omp --model m --config /r/.git/roundhouse/runs/a.config.yml -e /p/omp/extensions/roundhouse.ts --session-id {id}`
	local kept = "omp --model m --config /r/.git/roundhouse/runs/a.config.yml -e /p/omp/extensions/roundhouse.ts"
	local own = `/h/.omp/agent/sessions/--r--/2026-12-14T10-00-00-000Z_{id}.jsonl`
	local ev = function(command: string, session: string, agent: string?): any
		return { pane = 3, cwd = "/r", shell = "/bin/zsh", agent = agent or "omp", session = session, how = "restore", command = command }
	end
	eq(reopen(ev(cmd, own)), kept, "its own session")
	eq(reopen(ev(`omp --session-id={id} --model m`, own)), "omp --model m", "the = form, mid-command")
	eq(reopen(ev(`omp '--session-id' '{id}'`, own)), "omp", "a quoted pair")
	eq(reopen(ev(cmd, "/h/.omp/agent/sessions/--r--/2026-12-14T10-00-00-000Z_11111111-2222-3333-4444-555555555555.jsonl")), nil, "another session: omp refuses it")
	eq(reopen(ev(kept, own)), nil, "no --session-id")
	eq(reopen(ev(cmd, `claude:{id}`, "acp")), nil, "a tern acp chat")
	-- what Tern 0.9.58–0.9.60 passes for a loop session (roundhouse#g0rq's park probe): the env prefix and the prompt kept
	local env = "env ROUNDHOUSE_SESSION=r1 /b/omp --config /s/runs/r1.config.yml"
	local real = `{env} --session-id {id} '/roundhouse-next generator r1 roundhouse rejected'`
	eq(reopen(ev(real, own)), env, "its own session: the prompt dropped too, the env kept")
	local pinned = `{env} --session-id {id} '/roundhouse-next@1.2.0 evaluator r1 roundhouse'`
	eq(reopen(ev(pinned, own)), env, "an installed release's pinned prompt: dropped too")
	eq(reopen(ev(real, "/h/.omp/agent/sessions/--r--/x_11111111-2222-3333-4444-555555555555.jsonl")), nil, "another session: left as it was")
	eq(reopen(ev(`{env} --session-id {id} '/other prompt'`, own)), `{env} '/other prompt'`, "a prompt that isn't the loop's")
end)

-- ---- the watcher's backstop on the virtual clock
-- (in a block of its own: it keeps the scene helpers it was written with)
do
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
end
