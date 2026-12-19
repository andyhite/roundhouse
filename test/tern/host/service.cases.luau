--!strict
-- The plugin's service half on the fake SDK (test/tern/fake-tern.luau): what the host and window halves do that no
-- pane draws: the block's title and answer-following model, toasts, the status the block reports to Tern, kv's `tower`
-- (Carly's context line and loops export, the status line), the window's palette commands and the links it claims, the
-- processes a press in the dashboard starts (kata's web UI, the OS's folder opener, `tern close`) with their PATH, the
-- watcher's restarts and outage, the project list in kv (order, names, entries it didn't write, a torn kv.json), and the
-- Settings page's writes (tern/host/shell.luau's pref requests, the rows the model hands the UI). The dashboard's own events
-- are sent to the block as the UI sends them (b.event). Tower answers are real towerView output
-- (test/tern/host/service.fixtures.js). Every name starts with "service:".
local fake, FIXTURES = ...
local eq, same, yes, has, lacks = fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local decode, encode = fake.jsonDecode, fake.jsonEncode
local function case(name: string, run: (any) -> ())
	fake.case("service: " .. name, run)
end

local function fx(name: string): string
	local text = FIXTURES["service " .. name] or FIXTURES[name] -- the zeta, eta, epsilon and phi answers are "service <name>"; the others keep their names
	yes(text, `no fixture {name}`)
	return text
end

local PLUGIN = "/plugin/bin/roundhouse"
local DRY = { status = 1, stdout = '{"error":"no preview here"}' } -- a running loop's preview (`roundhouse --dry-run --json`): not what these cases are about

-- The host half loaded with `projects` listed (their dirs), a block open in pane 5 and its watcher started, answered
-- with fixture `first` (none: no answer yet): (block, watcher).
local function scene(w: any, projects: { any }, first: string?): (any, any)
	w.respond(function(call)
		return if table.find(call.argv, "--dry-run") then DRY else nil
	end)
	if #projects > 0 then
		local list = {}
		for _, p in projects do
			table.insert(list, if type(p) == "string" then { path = p } else p)
		end
		w.kv.set("projects", list)
	end
	w.load("host")
	local b = w.open(5)
	w.flush() -- the watcher starts on the next tick
	local watcher = w.children[1]
	if first then
		w.say(watcher, fx(first))
	end
	return b, watcher
end

local OVERVIEW = { "/r/alpha", "/r/beta", "/r/delta", "/r/gamma" }

local function toastTexts(w: any): { string }
	local out = {}
	for _, t in w.toasts do
		table.insert(out, if t.sub then `{t.level}: {t.text} | {t.sub}` else `{t.level}: {t.text}`)
	end
	return out
end

local function lastToast(w: any): any
	return w.toasts[#w.toasts]
end

-- What the block asked its host to open (cx:open), in order.
local function opened(w: any): { string }
	local out = {}
	for _, e in w.events do
		if e.open then
			table.insert(out, e.open)
		end
	end
	return out
end

-- Opens dir's page in the block, as the window's Go to project does.
local function openProject(b: any, dir: string)
	b.event({ ev = "action", act = "project", value = dir })
end

-- ---- the block's title and what it says before an answer

case("the block's title is Roundhouse until an answer, then counts busy slots and what needs you across the projects; its model says missing, then live", function(w)
	local b, watcher = scene(w, OVERVIEW)
	eq(w.blockDefs.loops.title(b.state), "Roundhouse", "the title before an answer")
	eq(b.mount.model.state, "missing", "no answer yet")
	for _ = 1, 5 do -- frames pass with no answer: nothing changes
		w.advance(100)
		eq(b.mount.model.state, "missing", "still unanswered")
	end
	w.say(watcher, fx("empty"))
	eq(w.blockDefs.loops.title(b.state), "Roundhouse", "the title with no project listed")
	eq(b.mount.model.state, "live", "answered")
	w.say(watcher, fx("overview"))
	eq(w.blockDefs.loops.title(b.state), "Roundhouse · 2/5 busy · 1 needs you", "a3's blocked run (a2's live approval is its session's state, not a need); gamma and delta, unreadable, aren't counted")
end)

-- ---- Carly

case("Carly gets the context line and the loops export from the same state: loops running, who needs you, each loop's busy slots and what needs you in it", function(w)
	scene(w, OVERVIEW, "overview")
	w.load("window") -- the window half reads kv `tower`, which the host's answer wrote
	w.flush()
	eq(w.carlyContext(w.cx), "2 loops running; 1 needs you: alpha a3", "Carly's context line: the block title's one need, a3's blocked run; a2's live approval is Tern's")
	local out = {}
	for _, l in w.exports.loops.fn(w.cx, {}) do
		local needs = {}
		for _, x in l.needsYou do
			table.insert(needs, x.kind .. " " .. x.issue .. " " .. x.why)
		end
		table.insert(out, l.project .. " " .. l.state .. " " .. l.busy .. "/" .. tostring(l.slots) .. " [" .. table.concat(needs, ", ") .. "]")
	end
	eq(table.concat(out, "; "), "alpha running 2/3 [blocked a3 claim intent left by a crashed loop]; beta running 0/2 []; delta error 0/nil []; gamma not set up 0/nil []", "the loops export")
end)

case("Carly's loops export cuts a 5000-character question and why to 200 characters", function(w)
	scene(w, { "/r/epsilon", "/r/eta", "/r/theta" }, "epsilon h4")
	w.load("window")
	w.flush()
	local found = nil
	for _, l in w.exports.loops.fn(w.cx, {}) do
		for _, x in l.needsYou do
			if x.issue == "h4" then
				found = utf8.len(x.question) .. " " .. utf8.len(x.why) .. " " .. string.sub(x.question, 1, 3)
			end
		end
	end
	eq(found, "200 200 qqq", "h4's question and why")
end)

-- ---- toasts

-- zeta: a running session, finished ones in its log, then the notices that toast.
local ZETA = FIXTURES["service zeta dir"] -- under the fixtures' private HOME, so paths show with ~
local function zeta(w: any, first: string?): (any, any)
	w.paths["/usr/bin"], w.paths["/bin"] = {}, {} -- the folders the host builds its PATH from (it reads them once, as it loads)
	local b, watcher = scene(w, { ZETA }, first or "zeta")
	openProject(b, ZETA)
	return b, watcher
end

case("merges, a failed push, an issue waiting on you and a loop's alert each toast once, naming the project and the issue by its title, at their level; later answers and a block opened later repeat none", function(w)
	local b, watcher = zeta(w)
	eq(#w.toasts, 0, "the first answer only learns")
	local function answer(name: string)
		w.say(watcher, fx(name))
	end
	for _, name in { "zeta working", "zeta removed" } do
		answer(name)
		eq(#w.toasts, 0, name .. " raises no notice")
	end
	answer("zeta merged")
	same(toastTexts(w), { "success: zeta: z1 reached main, push disabled | Zeta at work" }, "the merge toast")
	answer("zeta merged again")
	eq(#w.toasts, 1, "the next poll doesn't repeat it")
	answer("zeta push failed") -- a publication whose push failed toasts once with its retry
	eq(toastTexts(w)[2], "error: zeta: ffffffff is on main but its push to origin failed | Retry: roundhouse push", "the push toast")
	eq(#w.toasts, 2, "one toast")
	answer("zeta needs human") -- an issue waiting on you: its title, its id and why below
	eq(toastTexts(w)[3], "info: zeta: Pick a name needs you | z5 · which product name?", "the needs-human toast")
	eq(#w.toasts, 3, "one toast")
	eq(w.blockDefs.loops.title(b.state), "Roundhouse · 1/1 busy · 1 needs you", "the title counts it")
	answer("zeta feed")
	answer("zeta fed")
	eq(#w.toasts, 3, "feed entries below alert raise no toast")
	answer("zeta alert")
	eq(toastTexts(w)[4], "error: zeta: z1 (generator) is blocked: its tab is gone | Zeta at work", "the alert's toast names the title below, the text not doing so")
	answer("zeta alert again")
	w.open(6) -- a block opened later repeats nothing
	w.say(watcher, fx("zeta alert again"))
	eq(#w.toasts, 4, "a block opened later repeats no toast")
end)

local KEYS_ALARM, KVS = "/r/alarm", "/r/kvs"

case("notices new in the same poll share one toast that names each", function(w)
	local _, watcher = scene(w, { "/r/toasty" }, "views_toasty_quiet")
	eq(#w.toasts, 0, "toasts on the first answer")
	w.say(watcher, fx("views_toasty_alerts"))
	eq(#w.toasts, 1, "toasts for the two alerts")
	has(lastToast(w).text, "toasty: t1 is blocked: its tab is gone", "the toast")
	has(lastToast(w).text, "toasty: t2 looks stuck", "the toast")
end)

-- ---- what the block reports to Tern

case("the block reports to Tern: a question waiting on you as nothing, a failing main as an error naming the project", function(w)
	local b, watcher = scene(w, { "/r/phi" }, "phi asked")
	local function last(): any
		return w.statuses[#w.statuses]
	end
	eq(last() and last().state, nil, "a question reports no status")
	w.say(watcher, fx("phi answered"))
	eq(last().state, nil, "answered: cleared")
	w.say(watcher, fx("phi failing"))
	same({ last().state, last().opts.msg, last().opts.kind }, { "error", "phi: main fails its check", nil }, "the error reported")
	w.say(watcher, fx("phi answered"))
	eq(last().state, nil, "main passes again: cleared")
	yes(b.mount, "the block mounted its UI")
end)

-- ---- the status line (kv `tower`, the window half's status segments)

case("panes in a looped repo or its worktrees show that loop in the status line; others show nothing from the plugin", function(w)
	w.kv.set("projects", { { path = "/r/alpha" }, { path = "/r/beta" }, { path = "/r/gamma" } })
	w.kv.set("indicator", false) -- the segment is off while this window's indicator is mounted, as it is by default
	w.load("window")
	w.load("host")
	w.flush()
	local watcher = w.children[1]
	local function answer(fixture: string) -- the watcher's answer to its latest input line
		local text = FIXTURES[fixture]
		local n = #watcher.writes
		local at = if n > 0 then decode(watcher.writes[n]).at else 0
		w.say(watcher, if at > 0 then string.sub(text, 1, -2) .. `,"at":{at}}` else text)
		w.flush()
	end
	local function line(cwd: string): string?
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
	answer("mainb-status")
	local alphaLine = "alpha 2/3 busy | main ✓ ok | none need you | updated just now"
	eq(line("/r/alpha"), alphaLine, "alpha")
	eq(line("/outside"), nil, "a folder outside any repo")
	eq(line("/r/alpha/.worktrees/w1"), alphaLine, "a worktree inside alpha's folder")
	eq(line("/r/gamma"), nil, "gamma has no loop")
	eq(line("/tmp/alpha-w2"), alphaLine, "a worktree beside alpha")
	eq(line("/r/beta"), "beta 0/2 busy | main ✓ ok | none need you | updated just now", "beta")
	-- the window's 2 s timer redraws the status line once the loops changed, and only then
	w.advance(2000)
	local drawn = w.refreshes
	w.advance(4000)
	eq(w.refreshes, drawn, "no redraw while nothing changed")
	answer("mainb-status-beta2")
	w.advance(1999)
	eq(w.refreshes, drawn, "no redraw before the tick")
	w.advance(1)
	yes(w.refreshes > drawn, "redrawn at the 2 s tick")
	eq(line("/r/beta"), "beta 1/2 busy | main ✓ ok | none need you | updated just now", "beta with a session")
	-- alpha's status read fails: its line says so, with the last read's age, until a read succeeds
	answer("mainb-status-stale")
	eq(line("/r/alpha"), "alpha 2/3 busy | stale · updated 30s ago", "alpha stale")
	eq(line("/r/beta"), "beta 1/2 busy | main ✓ ok | none need you | updated just now", "beta unaffected")
	answer("mainb-status")
	eq(line("/r/alpha"), alphaLine, "alpha fresh again")
end)

case("the status line of a pane in pmb's checkout is pmb's loop and counts every project's needs, whichever page the block shows", function(w)
	local b = scene(w, { "/r/pma", "/r/pmb", "/r/pmc" }, "views_modes")
	openProject(b, "/r/pma") -- pma's page narrows the block, not the status line
	w.kv.set("indicator", false) -- the segment is off while this window's indicator is mounted, as it is by default
	w.load("window")
	w.flush()
	local segs = w.status({ pane = 3, cwd = "/r/pmb" })
	yes(segs, "segments in pmb's checkout")
	eq(segs[1].text, "pmb 1/2 busy", "the loop segment")
	eq(segs[3].text, "1 needs you: 1 alert", "the needs segment")
	has(w.blockDefs.loops.title(b.state), "2 need you", "the title")
end)

-- ---- the palette's agent commands (tern/window/main.luau), on two loop sessions whose agents wait for input

-- The host half with eta's two sessions drawn (panes 21 and 22; tabs 1 and 2 of the Tern session "agents"), answered
-- with the tower's answer for agents that wait ("eta") or none ("eta idle"), and the window half loaded, its agents
-- listed as waiting (or none) and synced, as an agent_state event does: (block, watcher).
local function etaScene(w: any, waiting: boolean, fixture: string?): (any, any)
	local b, watcher = scene(w, { "/r/eta" }, fixture or if waiting then "eta" else "eta idle")
	w.load("window")
	w.tabOf = { [21] = 1, [22] = 2 }
	w.sessionList = { { id = 1, name = "Default", current = true, tabs = { 5 } }, { id = 2, name = "agents", current = false, tabs = { 1, 2 } } }
	w.focused = 5
	w.agents = if waiting then { { pane = 21, state = "waiting_input", last_message = "" }, { pane = 22, state = "waiting_input", last_message = "" } } else {}
	w.flush()
	w.fire("agent_state", { pane = 21, state = if waiting then "waiting_input" else "working" })
	return b, watcher
end

local function currentSession(w: any): string
	for _, s in w.sessionList do
		if s.current then
			return s.name
		end
	end
	return ""
end

case("palette: Answer waiting agent and Next waiting agent are offered only while a loop session's agent waits, Add project always; the two keys are their commands' keys", function(w)
	local _, watcher = etaScene(w, false)
	eq(w.commands.add.title, "Roundhouse: Add project…", "Add project's title")
	eq(w.commands.add.available, nil, "Add project has no condition")
	eq(w.commands.loops.available, nil, "Open overview has no condition")
	eq(w.commands.loops.title, "Roundhouse: Open overview", "Open overview's title")
	eq(w.commands["open-project"].title, "Roundhouse: Go to project", "Go to project's title")
	eq(w.commands.answer.title, "Roundhouse: Answer waiting agent…", "Answer's title")
	eq(w.commands.next.title, "Roundhouse: Next waiting agent", "Next's title")
	eq(w.commands.answer.available(), false, "Answer while none waits")
	eq(w.commands.next.available(), false, "Next while none waits")
	same(w.commands.loops.keys, { "ctrl+alt+shift+r" }, "the Open overview key")
	same(w.commands.next.keys, { "ctrl+alt+shift+n" }, "the Next waiting agent key")
	-- both agents wait: the window's kv says so, the host's timer hands it to the watcher (no block is told here) and it answers
	w.agents = { { pane = 21, state = "waiting_input", last_message = "" }, { pane = 22, state = "waiting_input", last_message = "" } }
	w.fire("agent_state", { pane = 21, state = "waiting_input" })
	w.advance(2000)
	same(decode(watcher.writes[#watcher.writes]).args[2], '{"21":"waiting_input","22":"waiting_input"}', "the agents the watcher is asked with")
	w.say(watcher, fx("eta"))
	eq(w.commands.answer.available(), true, "Answer while they wait")
	eq(w.commands.next.available(), true, "Next while they wait")
	-- one that no loop session runs isn't one
	w.agents = { { pane = 99, state = "waiting_input", last_message = "" } }
	w.fire("agent_state", { pane = 99, state = "waiting_input" })
	w.advance(2000)
	w.say(watcher, fx("eta stray"))
	eq(w.commands.next.available(), false, "a waiting agent no loop session runs")
	-- Open overview with no block shown (the scene's is parked: no tab) opens one beside, on the Overview whatever page it kept
	w.commands.loops.run(w.cx)
	same(w.newBlocks, { { kind = "roundhouse.loops", args = { "back" }, how = "beside" } }, "the block it opens")
	-- with the block in a tab of another Tern session: it shows that block, back on its Overview, and opens none
	local pane = w.cx.session:panes()[1].pane
	w.tabOf = { [pane] = 3 }
	w.sessionList = { { id = 1, name = "Default", current = true, tabs = { 1 } }, { id = 2, name = "work", current = false, tabs = { 3 } } }
	w.commands.loops.run(w.cx)
	same({ w.focused, currentSession(w), #w.newBlocks }, { pane, "work", 1 }, "the block shown, in its session, and blocks opened")
	same(w.events[#w.events], { pane = pane, ev = { ev = "action", act = "back" } }, "the event it sent")
	-- Add project there asks the open block for its picker
	w.respond(function(call)
		return if table.find(call.argv, "candidates") then { status = 0, stdout = '{"items":[]}' } else nil
	end)
	w.commands.add.run(w.cx)
	same({ w.events[#w.events], #w.newBlocks }, { { pane = pane, ev = { ev = "action", act = "add" } }, 1 }, "Add project's event, and blocks opened")
	-- the block parked (Tern's Park pane: no tab, still running): Open overview deals it into a tab of its own session and
	-- shows it there, and opens no second block
	w.tabOf = {}
	w.paneInfo[pane] = { pane = pane, parked = true }
	w.commands.loops.run(w.cx)
	same({ w.moved, w.focused, #w.newBlocks }, { { { pane = pane } }, pane, 1 }, "the parked block moved to a new tab and shown, and blocks opened")
	same(w.events[#w.events], { pane = pane, ev = { ev = "action", act = "back" } }, "the event it sent the parked block")
end)

case("palette: Next waiting agent cycles through the waiting sessions' tabs, switching to the Tern session they live in: e1's, then e2's, then e1's again", function(w)
	etaScene(w, true)
	for _, pane in { 21, 22, 21 } do
		w.commands.next.run(w.cx)
		same({ w.focused, currentSession(w) }, { pane, "agents" }, `Next to show pane {pane}'s tab`)
	end
	eq(#w.toasts, 0, "no toast")
	-- e2 has no tab in this window (the loop's session is in another window) while the loop still lists it waiting: Next
	-- says so, and shows or moves nothing here
	w.tabOf[22] = nil
	w.commands.next.run(w.cx)
	same({ w.focused, #w.moved, toastTexts(w) }, { 21, 0, { "info: That session isn't in this window | It still runs: show it from the Tern window that has it" } }, "Next to a session in another window")
end)

case("palette: Next waiting agent from a pane past the last waiting one wraps to the first, and from one before them goes to the first", function(w)
	etaScene(w, true)
	for _, at in { 40, 3 } do
		w.focused = at
		w.commands.next.run(w.cx)
		eq(w.focused, 21, `Next from pane {at}`)
	end
	eq(#w.toasts, 0, "no toast")
end)

case("palette: Next waiting agent run with none waiting says so and focuses nothing", function(w)
	etaScene(w, false)
	w.commands.next.run(w.cx)
	same({ toastTexts(w), w.focused }, { { "info: No loop session's agent is waiting" }, 5 }, "the toast, and the focus left alone")
end)

-- Answer waiting agent…'s pick, the prompt after it, and what the window hands the block: { pick items, the event it sent }.
local function palette(w: any, which: number): (any, any)
	w.commands.answer.run(w.cx)
	local pick = w.picks[#w.picks]
	pick.cb(pick.opts.items[which], nil, w.cx)
	w.prompts[#w.prompts].cb("Keep the old flag", nil, w.cx)
	local sent = w.events[#w.events]
	w.advance(300) -- the host's inbox poll hands the block what the window filed
	return pick.opts.items, sent
end

case("palette: Answer waiting agent lists only the agents asking an omp question, not one waiting for an approval or in a dialog, while Next waiting agent still cycles through all of them", function(w)
	etaScene(w, true, "eta mixed")
	w.commands.answer.run(w.cx)
	local labels = {}
	for _, i in w.picks[1].opts.items do
		table.insert(labels, i.label)
	end
	same(labels, { "e1 (generator)" }, "only e1 asks")
	for _, pane in { 21, 22, 21 } do
		w.commands.next.run(w.cx)
		eq(w.focused, pane, `Next shows pane {pane}`)
	end
end)

case("palette: Answer waiting agent hands its answer to the open block, which runs roundhouse answer with the run and ask ids and toasts the outcome; no focus change, nothing interrupted", function(w)
	etaScene(w, true)
	local items, sent = palette(w, 2)
	same({ items[1].label, items[2].label }, { "e1 (generator)", "e2 (evaluator)" }, "both ask")
	same(sent.pane, 5, "the block's pane")
	eq(sent.ev.act, "answer-live", "the action")
	same(decode(sent.ev.value), { dir = "/r/eta", run = "r2", ask = "call-2", issue = "e2", text = "Keep the old flag" }, "its value")
	eq(w.focused, 5, "the focus stays")
	local runs = w.callsWith("answer") -- the block took it as it was sent
	eq(#runs, 1, "roundhouse answer runs once")
	same(runs[1].argv, { "bun", PLUGIN, "answer", "r2", "--ask", "call-2", "-m", "Keep the old flag" }, "the command")
	eq(runs[1].cwd, "/r/eta", "in the repo")
	eq(runs[1].timeout, 20000, "its deadline")
	w.reply(runs[1], { status = 0, stdout = "Answered e2's agent.\n" })
	w.flush()
	same(toastTexts(w), { "success: Answered e2's agent" }, "the toast")
	-- the command's refusal is the toast's reason; the answer isn't tried again
	items, sent = palette(w, 1)
	runs = w.callsWith("answer")
	eq(#runs, 2, "the second answer ran")
	w.reply(runs[2], { status = 1, stderr = "e1's agent asks something else now: read its new question first. Nothing was sent.\n" })
	w.flush()
	same(toastTexts(w)[2], "error: e1's agent didn't get the answer | e1's agent asks something else now: read its new question first. Nothing was sent.", "the refusal")
	eq(#w.callsWith("answer"), 2, "no retry")
end)

case("palette: Answer waiting agent with no block open in the session opens one with { answer, json }, which sends it once and not on a reload", function(w)
	etaScene(w, true)
	w.close(5)
	w.commands.answer.run(w.cx)
	local pick = w.picks[1]
	pick.cb(pick.opts.items[1], nil, w.cx)
	w.prompts[1].cb("Use the block", nil, w.cx)
	eq(#w.newBlocks, 1, "one block opened")
	eq(w.newBlocks[1].args[1], "answer", "its first argument")
	same(decode(w.newBlocks[1].args[2]), { dir = "/r/eta", run = "r1", ask = "call-1", issue = "e1", text = "Use the block" }, "its value")
	local b = w.open(7, w.newBlocks[1].args)
	w.flush()
	eq(#w.callsWith("answer"), 1, "sent once as it opens")
	w.reply(w.callsWith("answer")[1], { status = 0 })
	w.flush()
	local saved = decode(encode(w.blockDefs.loops.save(b.state)))
	w.open(8, nil, saved)
	w.flush()
	eq(#w.callsWith("answer"), 1, "a reload sends nothing")
end)

case("palette: Add project opens the block asking for it, and the block asks for the picker's choices with the listed projects passed on", function(w)
	etaScene(w, false)
	w.respond(function(call)
		return if table.find(call.argv, "candidates") then { status = 0, stdout = '{"items":[]}' } else nil
	end)
	w.commands.add.run(w.cx)
	same(w.newBlocks, { { kind = "roundhouse.loops", args = { "add" }, how = "beside" } }, "the block it opens")
	local b = w.open(7, { "add" })
	w.flush()
	local runs = w.callsWith("candidates")
	eq(#runs, 1, "candidates runs once")
	same({ table.unpack(runs[1].argv, 3) }, { "projects", "candidates", "--listed", "/r/eta" }, "its arguments: the listed project")
	eq(b.mount.model.nav.entry, "add", "the block is on Add project's page")
end)

case("palette: Go to project opens the focused pane's project page in the open block", function(w)
	local b = scene(w, { "/r/pma", "/r/pmb", "/r/pmc" }, "views_modes")
	w.load("window")
	w.flush()
	w.tabOf[b.pane] = 1
	w.sessionList[1].tabs = { 1 }
	rawset(w.cx.session, "focused", function(_self: any)
		return 9
	end)
	rawset(w.cx.session, "pane", function(_self: any, pane: number)
		return { pane = pane, cwd = "/r/pmb" }
	end)
	rawset(w.cx.session, "panes", function(_self: any)
		return { { pane = b.pane, block = "roundhouse.loops" } }
	end)
	w.commands["open-project"].run(w.cx)
	w.advance(300) -- the host's inbox poll applies it
	same(w.events[#w.events], { pane = 5, ev = { ev = "action", act = "project", value = "/r/pmb" } }, "the event it sent")
	eq(#w.newBlocks, 0, "blocks it opened")
	eq(b.mount.model.nav.entry, "/r/pmb", "pmb's page")
end)

case("palette: Go to project with no block open opens one, which opens the pane's project page once its first answer is in", function(w)
	w.respond(function(call)
		return if table.find(call.argv, "--dry-run") then DRY else nil
	end)
	w.kv.set("projects", { { path = "/r/pma" }, { path = "/r/pmb" }, { path = "/r/pmc" } })
	w.load("host")
	w.load("window")
	rawset(w.cx.session, "focused", function(_self: any)
		return 9
	end)
	rawset(w.cx.session, "pane", function(_self: any, pane: number)
		return { pane = pane, cwd = "/r/pmb" }
	end)
	w.commands["open-project"].run(w.cx)
	same(w.newBlocks, { { kind = "roundhouse.loops", args = { "project", "/r/pmb" }, how = "beside" } }, "the block it opens")
	local b = w.open(6, w.newBlocks[1].args)
	w.flush()
	eq(b.mount.model.nav.entry, "overview", "the Overview before an answer")
	w.say(w.children[1], fx("views_modes"))
	eq(b.mount.model.nav.entry, "/r/pmb", "pmb's page once the answer is in")
end)

-- ---- links the window claims

case("the window claims roundhouse://focus/<pane> the block opens for ↵, Show tab and a double-click: it shows the session's tab, in the Tern session it lives in; a parked tab is dealt into a new tab of its own session; one this window lacks says whether it ended or runs in another window", function(w)
	local b = zeta(w)
	w.load("window")
	w.tabOf = { [12] = 3 }
	w.sessionList = { { id = 1, name = "Default", current = true, tabs = { 1 } }, { id = 2, name = "work", current = false, tabs = { 3 } } }
	w.focused = 5
	table.insert(w.panes, 12) -- z1's tab
	b.event({ ev = "open", value = `{b.mount.model.rev}\nitem\nrun z1` })
	local link = opened(w)[1]
	eq(link, "roundhouse://focus/12", "the link the block opens")
	same(w.link({ url = link, pane = 5 }, w.cx), { handled = true }, "the window claims it")
	same({ w.focused, currentSession(w) }, { 12, "work" }, "z1's tab shown in the work session")
	w.tabOf = {}
	w.link({ url = link, pane = 5 }, w.cx)
	same(toastTexts(w), { "error: That session's tab is gone" }, "a tab that's gone: the loops no longer list it")
	-- pane 16 isn't in this window, but the loops still list a session on it running: another window has it
	local tower = w.kv.get("tower")
	w.kv.set("tower", { find = { { id = "z1", kind = "session", pane = 16 } } })
	w.link({ url = "roundhouse://focus/16", pane = 5 }, w.cx)
	same({ w.focused, #w.moved, toastTexts(w)[2] }, { 12, 0, "info: That session isn't in this window | It still runs: show it from the Tern window that has it" }, "a session in another window: nothing moved here")
	w.kv.set("tower", tower)
	w.paneInfo[14] = { pane = 14, parked = true } -- z1's tab, parked in Tern's deck: in no tab
	w.link({ url = "roundhouse://focus/14", pane = 5 }, w.cx)
	same({ w.moved, w.focused, #toastTexts(w) }, { { { pane = 14 } }, 14, 2 }, "dealt into a new tab of its own session and shown, not into the shown tab")
	eq(w.link({ url = "https://example.com", pane = 5 }, w.cx), nil, "any other link is left alone")
end)

case("the window claims roundhouse://browse/<url>: it opens the URL in a browser block beside the block's pane; a failed open says why", function(w)
	etaScene(w, false)
	w.load("window")
	local url = "http://127.0.0.1:1/kata?scope=S&issue=I"
	same(w.link({ url = "roundhouse://browse/" .. url, pane = 5 }, w.cx), { handled = true }, "the window claims it")
	same(w.browsers[1].op, { op = "open", owner = 5, url = url, how = "beside" }, "a browser block beside the block, on the whole URL")
	w.browsers[1].cb({ ok = { block = 30, url = url } }, nil, w.cx)
	eq(#w.toasts, 0, "no toast once it opened")
	w.link({ url = "roundhouse://browse/" .. url, pane = 5 }, w.cx)
	w.browsers[2].cb({ error = { kind = "failed", message = "no window" } }, nil, w.cx)
	same(toastTexts(w), { "error: Can't open kata's web UI | no window" }, "a failed open says why")
	eq(w.link({ url = "roundhouse://browse/file:///etc/passwd", pane = 5 }, w.cx), nil, "only an http(s) URL")
end)

-- ---- processes a press starts: kata's web UI (a Project block's Open issue)

-- kata's `ui` runs answered with status 0 and the issue's URL, as `kata ui <id> --json` prints it.
local function kataOpens(w: any)
	w.respond(function(call)
		return if table.find(call.argv, "ui") then { status = 0, stdout = `\{"kata_api_version":1,"url":"http://127.0.0.1:1/kata?issue={call.argv[6]}"}` } else nil
	end)
end

-- A Project block on ZETA in pane 6, and an event as its UI sends it ("<mount>\n<dir>\n<rev>\n<value>").
local function projectPane(w: any): any
	local pb = w.open(6, { "open", ZETA }, nil, "project")
	w.flush()
	return pb
end
local function projectSend(pb: any, name: string, value: string)
	local m = pb.mount.model
	pb.event({ ev = name, value = `{m.mount}\n{ZETA}\n{m.rev}\n{value}` })
end

case("Evidence on a request with no evidence folder says so; Open issue runs kata ui <id> --json in zeta's checkout with no-op browser openers, then opens roundhouse://browse/<its URL>", function(w)
	kataOpens(w)
	zeta(w, "zeta needs human")
	local pb = projectPane(w)
	table.clear(w.toasts) -- the answer's own notice
	projectSend(pb, "need", encode({ op = "evidence", id = `ask {ZETA}#z5` }))
	same(toastTexts(w), { "info: z5 has no evidence folder" }, "Evidence's toast")
	eq(#opened(w), 0, "nothing was opened")
	projectSend(pb, "need", encode({ op = "open-issue", id = `ask {ZETA}#z5` }))
	local runs = w.callsWith("ui")
	eq(#runs, 1, "kata ui runs once")
	same({ runs[1].argv[1], runs[1].argv[2] }, { "sh", "-c" }, "through sh")
	same({ table.unpack(runs[1].argv, 4) }, { "kata", "ui", "z5" }, "kata's command")
	has(runs[1].argv[3], 'PATH="$d:$PATH" "$0" "$@" --json', "run with --json and no-op browser openers first on its PATH")
	eq(runs[1].cwd, ZETA, "its directory: zeta's checkout")
	eq(runs[1].env.PATH, "/usr/bin:/bin", "its PATH: the host's")
	eq(runs[1].timeout, 30000, "its deadline")
	w.flush()
	same(opened(w), { "roundhouse://browse/http://127.0.0.1:1/kata?issue=z5" }, "the block opens kata's URL through the window")
	eq(#w.toasts, 1, "no toast once it opened")
end)

case("Open issue: a failed kata ui toasts why, home paths in it as ~, and opens nothing", function(w)
	zeta(w, "zeta needs human")
	local pb = projectPane(w)
	table.clear(w.toasts)
	w.respond(function(call)
		return if table.find(call.argv, "ui") then { status = 4, stderr = "issue not found in /home/u/kite (/home/u, /home/user/x, /mnt/home/u/y)" } else nil
	end)
	projectSend(pb, "need", encode({ op = "open-issue", id = `ask {ZETA}#z5` }))
	w.flush()
	eq(#opened(w), 0, "nothing opened")
	same(toastTexts(w), { "error: Can't open z5 | issue not found in ~/kite (~, /home/user/x, /mnt/home/u/y)" }, "the toast, with kata's error")
end)

case("Open issue runs kata by name, and finds it through the plugin's PATH: tern's folders first, then the daemon's", function(w)
	w.os = "linux"
	w.env.PATH = "/opt/tools/bin"
	w.paths["/home/u/.local/bin"], w.paths["/opt/tools/bin"] = {}, {}
	kataOpens(w)
	zeta(w, "zeta needs human")
	projectSend(projectPane(w), "need", encode({ op = "open-issue", id = `ask {ZETA}#z5` }))
	local runs = w.callsWith("ui")
	eq(#runs, 1, "kata ui runs once")
	eq(runs[1].argv[4], "kata", "a bare name, left to the PATH")
	eq(runs[1].env.PATH, "/home/u/.local/bin:/opt/tools/bin", "the plugin's PATH, where kata lives")
end)

-- ---- the watcher: a feed line at once, an outage, a restart

case("a feed line the watcher answers shows at once with no new tower process; a killed watcher's block goes stale and comes back live by itself", function(w)
	local dir = "/r/watched"
	local b, watcher = scene(w, { dir }, "mainb-watched")
	local function answer(w2: any, wt: any, fixture: string) -- the answer to the watcher's latest input line
		local text = FIXTURES[fixture]
		local n = #wt.writes
		local at = if n > 0 then decode(wt.writes[n]).at else 0
		w2.say(wt, if at > 0 then string.sub(text, 1, -2) .. `,"at":{at}}` else text)
		w2.flush()
	end
	local function towers(): number
		return #w.callsWith("tower")
	end
	openProject(b, dir)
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
	has(fake.jsonEncode(b.mount.model.shell.activity), "watched line one", "the appended feed line")
	eq(#w.children + towers(), 1, "still nothing started")
	-- the watcher is killed: tower --outage draws the last answer stale
	w.exit(watcher, 137, "roundhouse tower --watch exited 137")
	local outage = w.callsWith("--outage")
	eq(#outage, 1, "the kept snapshot is asked for")
	same({ table.unpack(outage[1].argv, 3) }, { "tower", "--outage", "roundhouse tower --watch exited 137", "--project", "/r/watched" }, "its arguments: the listed projects, in kv order")
	eq(outage[1].cwd, "/plugin", "its directory")
	w.reply(outage[1], { status = 0, stdout = FIXTURES["mainb-watched-outage"] })
	w.flush()
	eq(b.mount.model.state, "stale", "the model says stale")
	has(fake.jsonEncode(b.mount.model.shell.activity), "watched line one", "the last answer, kept")
	-- the restart's backoff (1 s) later a new watcher answers and the block is live again
	eq(#w.children, 1, "waiting out the backoff")
	w.advance(999)
	eq(#w.children, 1, "not before 1 s")
	w.advance(1)
	eq(#w.children, 2, "the watcher started again")
	same({ w.children[2].argv[3], w.children[2].argv[4] }, { "tower", "--watch" }, "the new watcher's command")
	answer(w, w.children[2], "mainb-watched-two")
	eq(b.mount.model.state, "live", "live again")
	has(fake.jsonEncode(b.mount.model.shell.activity), "watched line two", "following the feed as before")
	eq(#w.callsWith("--outage"), 1, "one outage run, between the two watchers")
end)

case("an outage lists the projects in kv order, and Move up on a project moves the one it names", function(w)
	local outages = {}
	local KV = { "/r/gamma", "/r/alpha", "/r/beta" }
	w.respond(function(call)
		if table.find(call.argv, "--dry-run") then
			return DRY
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
	eq(b.mount.model.state, "stale", "drawn stale")
	local dirs = {}
	for _, p in b.mount.model.shell.projects do
		table.insert(dirs, p.dir)
	end
	same(dirs, KV, "the outage's projects, in kv order")
	b.event({ ev = "proj", value = encode({ op = "move", dir = "/r/beta", by = -1 }) })
	local paths = {}
	for _, p in w.kv.get("projects") do
		table.insert(paths, p.path)
	end
	same(paths, { "/r/gamma", "/r/beta", "/r/alpha" }, "kv projects: beta one place up")
end)

-- ---- the project list in kv

local function listedPaths(w: any): { string }
	local out = {}
	for _, p in w.kv.get("projects") do
		table.insert(out, p.path)
	end
	return out
end

local function inputs(watcher: any): { string }
	local out = {}
	local l = decode(watcher.writes[#watcher.writes]).args
	for i, a in l do
		if a == "--project" then
			table.insert(out, l[i + 1])
		end
	end
	return out
end

case("Move up and Move down rewrite kv projects in that order and tell the watcher; the first can't move up, the last not down, and nothing is asked of the watcher", function(w)
	local b, watcher = scene(w, { "/r/alpha", "/r/beta", "/r/gamma" }, "mainb-status")
	local function move(dir: string, by: number)
		b.event({ ev = "proj", value = encode({ op = "move", dir = dir, by = by }) })
	end
	local writes = #watcher.writes
	move("/r/gamma", -1)
	same(listedPaths(w), { "/r/alpha", "/r/gamma", "/r/beta" }, "kv projects")
	eq(#watcher.writes, writes + 1, "the watcher gets its inputs again")
	same(inputs(watcher), { "/r/alpha", "/r/gamma", "/r/beta" }, "--project in the new order")
	writes = #watcher.writes
	move("/r/alpha", -1)
	move("/r/beta", 1)
	same(listedPaths(w), { "/r/alpha", "/r/gamma", "/r/beta" }, "Move up on the first and Move down on the last do nothing")
	eq(#watcher.writes, writes, "nothing asked of the watcher")
	move("/r/alpha", 1)
	same(listedPaths(w), { "/r/gamma", "/r/alpha", "/r/beta" }, "Move down moves it one place")
end)

-- Replaces what a reload does to the plugin: the block's save goes through JSON as Tern keeps it, the host half
-- unloads (its watcher stops) and loads afresh, the block opens again from what it saved; kv stays. (new block, new watcher)
local function reload(w: any, b: any): (any, any)
	local saved = decode(encode(w.blockDefs.loops.save(b.state)))
	w.fire("unload")
	w.load("host")
	local nb = w.open(5, nil, saved)
	w.flush()
	return nb, w.children[#w.children]
end

local function namesOf(argv: { string }): any
	local i = table.find(argv, "--names")
	return if i then decode(argv[i + 1]) else nil
end

case("Add project takes an optional name, which kv keeps and the watcher is handed, and a reload keeps it", function(w)
	local b, watcher = scene(w, {}, "mainb-empty")
	b.event({ ev = "proj", value = encode({ op = "add", path = "/r/sigma", label = "Roundhouse app" }) })
	local add = w.callsWith("prepare")[1]
	same({ table.unpack(add.argv, 3) }, { "projects", "prepare", "/r/sigma" }, "prepare's arguments")
	w.reply(add, { status = 0, stdout = '{"path":"/r/sigma","name":"sigma"}' })
	w.flush()
	same(w.kv.get("projects"), { { path = "/r/sigma", name = "Roundhouse app" } }, "sigma listed under its name")
	same(namesOf(decode(watcher.writes[#watcher.writes]).args), { ["/r/sigma"] = "Roundhouse app" }, "the watcher is handed the name")
	b.event({ ev = "proj", value = encode({ op = "add", path = "/r/omega" }) })
	local add2 = w.callsWith("prepare")[2]
	w.reply(add2, { status = 0, stdout = '{"path":"/r/omega","name":"omega"}' })
	w.flush()
	same(w.kv.get("projects"), { { path = "/r/sigma", name = "Roundhouse app" }, { path = "/r/omega" } }, "omega listed with no name")
	local _, nw = reload(w, b) -- the plugin loads afresh from kv and hands its new watcher the name
	same(namesOf(nw.argv), { ["/r/sigma"] = "Roundhouse app" }, "the new watcher's names")
end)

-- A kv the plugin didn't write: alarm runs a loop whose feed raises a notice, kvs is a set-up project, stopped, for
-- Start (slotsOf) and Remove. Entries that aren't maps, a path that's a number, kvs's slots a string, a toasted list
-- that isn't a map.
local function junk(): { any }
	return { 5, "junk", { path = 7 }, { path = KEYS_ALARM }, { path = KVS, slots = "x" } }
end

local function malformed(w: any, fixture: string?, preview: ((any) -> any?)?): (any, any)
	w.kv.set("toasted", "junk")
	w.respond(function(call)
		if table.find(call.argv, "--dry-run") then
			return (if preview then preview(call) else nil) or DRY
		end
		return nil
	end)
	w.kv.set("projects", junk())
	w.load("host")
	local b = w.open(5)
	w.flush()
	local watcher = w.children[1]
	if fixture then
		w.say(watcher, FIXTURES[fixture])
	end
	return b, watcher
end

case("a feed alert toasts and the loop's slots land in kv past project entries that aren't maps and a toasted list that isn't one", function(w)
	local _, watcher = malformed(w, "views_alarm_quiet")
	same({ table.unpack(watcher.argv, 5) }, { "--agents", "{}", "--asked", "{}", "--interactive", "{}", "--project", KEYS_ALARM, "--project", KVS }, "the watcher's inputs: the entries that are maps with a path")
	eq(#w.toasts, 0, "toasts on the first answer")
	w.say(watcher, FIXTURES.views_alarm_a1)
	same(lastToast(w), { level = "error", text = "alarm: a1 looks stuck" }, "the alert's toast")
	-- alarm's slots: what its loop runs (the poll), the rest as they were
	same(w.kv.get("projects"), { 5, "junk", { path = 7 }, { path = KEYS_ALARM, slots = 1 }, { path = KVS, slots = "x" } }, "the kv entries")
end)

case("Start all starts a stopped project at 2 slots when its entry's slots isn't a number", function(w)
	local b = malformed(w, "views_alarm_quiet")
	w.respond(function(call)
		return if table.find(call.argv, "supervise") then { status = 0, stdout = '{"projects":[]}' } else nil
	end)
	b.event({ ev = "act", value = `{b.mount.model.rev}\nall\n\nstart` })
	local entry = nil
	for _, p in w.kv.get("projects") do
		if type(p) == "table" and p.path == KVS then
			entry = p
		end
	end
	same({ entry.run, entry.slots }, { true, 2 }, "kvs is kept running at 2 slots")
end)

case("Add and Remove leave entries that aren't maps as they were", function(w)
	local b, watcher = malformed(w, "views_alarm_quiet")
	w.say(watcher, FIXTURES.views_alarm_a1) -- alarm's slots land in kv
	b.event({ ev = "proj", value = encode({ op = "add", path = "/r/kvt" }) })
	local add = w.callsWith("prepare")[1]
	w.reply(add, { status = 0, stdout = encode({ path = "/r/kvt", name = "kvt" }) })
	w.flush()
	same(w.kv.get("projects"), { 5, "junk", { path = 7 }, { path = KEYS_ALARM, slots = 1 }, { path = KVS, slots = "x" }, { path = "/r/kvt" } }, "the entries once kvt is added")
	w.say(watcher, FIXTURES.views_alarm_kvt)
	b.event({ ev = "proj", value = encode({ op = "remove", dir = "/r/kvt" }) })
	local forget = w.callsWith("--forget")[1]
	same({ table.unpack(forget.argv, 3) }, { "tower", "--forget", "/r/kvt" }, "the snapshot's forget")
	w.reply(forget, { status = 0, stdout = "" })
	w.flush()
	same(w.kv.get("projects"), { 5, "junk", { path = 7 }, { path = KEYS_ALARM, slots = 1 }, { path = KVS, slots = "x" } }, "the entries once kvt is removed")
end)

-- kv.json torn: every kv.get and kv.set raises until it's whole again (the case's w.kv still reads what it was set to).
-- Returns the keys set was asked for, and the function that makes the file whole.
local function tear(w: any): ({ string }, () -> ())
	local kv, sets = w.tern.kv, {}
	local get, set = rawget(kv, "get"), rawget(kv, "set")
	local message = "EOF while parsing a list at line 1 column 14"
	rawset(kv, "get", function(_key: string)
		error(message, 0)
	end)
	rawset(kv, "set", function(key: string, _value: any)
		table.insert(sets, key)
		error(message, 0)
	end)
	return sets, function()
		rawset(kv, "get", get)
		rawset(kv, "set", set)
	end
end

case("a torn kv.json keeps the last answer stale with its error, refuses Add and Remove writing nothing, and is whole again with the next alert toasted", function(w)
	local b, watcher = scene(w, { { path = KEYS_ALARM }, { path = KVS } }, nil)
	w.say(watcher, FIXTURES.views_alarm_a1)
	w.respond(function(call)
		return if table.find(call.argv, "--outage") then { status = 1, stderr = "no snapshot kept" } else nil
	end)
	local sets, whole = tear(w)
	-- the next answer can't be kept: the block keeps what it drew, with the error
	w.say(watcher, FIXTURES.views_alarm_again)
	local outage = w.callsWith("--outage")[1]
	same({ outage.argv[3], outage.argv[4] }, { "tower", "--outage" }, "the outage read")
	has(outage.argv[5], "EOF while parsing", "the outage read's reason")
	w.flush()
	eq(b.mount.model.state, "stale", "the model keeps the last answer, stale")
	-- Remove and Add say they can't, in the page's own work (the dashboard shows it in place), writing nothing
	b.event({ ev = "proj", value = encode({ op = "remove", dir = KEYS_ALARM }) })
	has(b.mount.model.work.ops["remove " .. KEYS_ALARM].error, "EOF while parsing", "Remove's reason")
	b.event({ ev = "proj", value = encode({ op = "add", path = "/r/kvt" }) })
	w.reply(w.callsWith("prepare")[1], { status = 0, stdout = encode({ path = "/r/kvt", name = "kvt" }) })
	w.flush()
	has(b.mount.model.work.added.error, "EOF while parsing", "Add's reason")
	eq(table.find(sets, "projects"), nil, "a write of the project list")
	-- whole again: fresh, and the next alert toasts
	whole()
	w.kv.set("projects", { { path = KEYS_ALARM }, { path = KVS } })
	w.say(watcher, FIXTURES.views_alarm_again)
	eq(b.mount.model.state, "live", "live once the kv is whole")
	w.say(watcher, FIXTURES.views_alarm_a2)
	same(lastToast(w), { level = "error", text = "alarm: a2 looks stuck" }, "the next alert's toast")
	for _, t in w.toasts do
		yes(not (string.find(t.text, "failed", 1, true) or string.find(t.text, "attempt to", 1, true)), `a raised error toasted: {t.text}`)
	end
end)

-- ---- the Settings pages: Global on the dashboard, a project's in its Project pane; what the rows are, and the writes a change runs

local ALPHA, BETA, CAROL = "/r/ralpha", "/r/rbeta", "/r/rcarol"

-- The host half with the three projects listed, the dashboard in pane 5 on Settings (Global) and the tower drawn: it.
-- `config view` answers FIXTURES[first] throughout when given, else FIXTURES.settings until a write succeeds, then
-- FIXTURES.settingsAfter; `config set`/`unset` answer refuse(call)'s reply, else success; `task run` waits for the case's
-- reply (w.reply), the next read then FIXTURES.settingsAfter; anything else (a preview, a loop control) succeeds.
local function settings(w: any, refuse: ((any) -> any?)?, first: string?): any
	local wrote = false
	w.respond(function(call)
		if table.find(call.argv, "--dry-run") then
			return DRY
		elseif table.find(call.argv, "view") then
			return { stdout = if first then FIXTURES[first] elseif wrote then FIXTURES.settingsAfter else FIXTURES.settings }
		elseif call.argv[3] == "task" then
			wrote = true
			return nil
		elseif table.find(call.argv, "config") then
			local no = refuse and refuse(call)
			if no then
				return no
			end
			wrote = true
			return { status = 0, stdout = "ok" }
		end
		return { status = 0, stdout = "" }
	end)
	w.kv.set("projects", { { path = ALPHA }, { path = BETA }, { path = CAROL } })
	w.load("host")
	local b = w.open(5)
	w.flush()
	w.say(w.children[1], FIXTURES.settingsTower)
	b.event({ ev = "action", act = "settings" })
	w.flush()
	return b
end

-- A Project block in `pane` opened on dir's settings view (the open args { "open", dir, "settings", "_" }: the go reads it).
local function project(w: any, dir: string, pane: number?): any
	local b = w.open(pane or 6, { "open", dir, "settings", "_" }, nil, "project")
	w.flush()
	return b
end

-- The page as the block's model hands it: the dashboard's Global, or a Project block's.
local function stOf(b: any): any
	return b.mount.model.settings or b.mount.model.work.settings
end

local function sectionsOf(b: any): { any }
	return stOf(b).sections
end

local function rows(b: any): { [string]: any }
	local out = {}
	for _, s in sectionsOf(b) do
		for _, r in s.rows do
			out[r.id] = r
		end
	end
	return out
end

local function configCalls(w: any, verb: string): { any }
	local out = {}
	for _, c in w.calls do
		if table.find(c.argv, "config") and table.find(c.argv, verb) then
			table.insert(out, c)
		end
	end
	return out
end

-- The argv after the tool's path.
local function args(call: any): string
	return table.concat(call.argv, " ", 3)
end

-- A settings request as the UI sends it: the dashboard's is the JSON alone, a Project block's carries its envelope.
local function pref(b: any, req: any)
	local m = b.mount.model
	b.event({ ev = "pref", value = if m.mount then `{m.mount}\n{m.dir}\n{m.rev}\n{encode(req)}` else encode(req) })
end

local function set(b: any, id: string, value: string)
	pref(b, { op = "set", id = id, value = value })
end

local function section(b: any, title: string): { string }
	local out = {}
	for _, s in sectionsOf(b) do
		if s.title == title then
			for _, r in s.rows do
				table.insert(out, (string.gsub(r.id, "@.*$", "")))
			end
		end
	end
	return out
end

case("Settings: Global holds only user-config keys, and the dashboard reads no project's page; a project not set up has no rows in its pane", function(w)
	local b = settings(w)
	local st = stOf(b)
	eq(st.page, "global", "Global is read first")
	local r = rows(b)
	eq(r["check@global"], nil, "no check on Global: it's project-only")
	eq(r["shared@global"], nil, "nor shared")
	same({ r["checks.concurrent@global"].changed, r["checks.concurrent@global"].defaultLabel }, { false, "Default: 1" }, "checks.* is on Global, unset there")
	same({ r["limits.rounds@global"].changed, r["limits.rounds@global"].control.value, r["limits.rounds@global"].defaultLabel }, { true, 5, "Default: 3" }, "limits.rounds: the user's 5, changed from 3")
	for id in r do
		yes(string.match(id, "@global$") ~= nil, `{id} is Global's`)
	end
	has(st.lead, "Running now: ralpha", "Global's lead names the running loop")
	yes(r["restart-all@global"], "Restart all")
	local views = #configCalls(w, "view")
	pref(b, { op = "read", page = CAROL })
	w.flush()
	eq(#configCalls(w, "view"), views, "the dashboard reads no project's page")
	eq(stOf(b).page, "global", "it still shows Global")
	eq(w.toasts[#w.toasts].text, "A project's settings open from its own Project pane", "and says where it is")
	local c = project(w, CAROL)
	yes(type(stOf(c).disabled) == "string", "rcarol, not set up: its pane says why")
	eq(#sectionsOf(c), 0, "no rows")
end)

case("Settings: a project's rows map to controls by schema, with its effective value, a changed dot where its file sets it and the inherited value as defaultLabel", function(w)
	settings(w)
	local b = project(w, ALPHA)
	local r = rows(b)
	local function at(key: string): any
		return r[`{key}@{ALPHA}`]
	end
	same({ at("push").control.k, at("push").control.on, at("push").changed, at("push").defaultLabel }, { "switch", false, true, "Default: true" }, "push: a switch, off, set by the project")
	same({ at("publish").control.k, at("publish").control.value, at("publish").changed }, { "choice", "merge", false }, "publish: a choice")
	same({ at("limits.rounds").control.k, at("limits.rounds").control.value, at("limits.rounds").changed, at("limits.rounds").defaultLabel }, { "number", 5, false, "Global: 5" }, "limits.rounds: a stepper showing the user's 5")
	same({ at("limits.infra").control.value, at("limits.infra").changed }, { 4, true }, "limits.infra: the project's 4")
	same({ at("notify").control.k, at("notify").control.mono }, { "text", true }, "notify: mono text")
	same({ at("shared").control.k, at("shared").control.value }, { "text", ".env, .envrc" }, "shared: comma-separated text")
	same({ at("check").control.k, at("check").control.value, at("check").changed }, { "text", "bun test", true }, "check")
	same({ at("keepAwake").control.k, at("checks.scope").control.k, at("holdWhenLocked").control.k }, { "choice", "choice", "switch" }, "the rest by schema")
	has(stOf(b).lead, "Running loops read settings when they start", "the restart notice")
	same({ at("restart").control.k, at("restart").control.act }, { "action", "restart" }, "its Restart")
	eq(r[`name@{ALPHA}`], nil, "no Name row: the display name is the dashboard dialog's")
	local c = project(w, BETA, 7)
	eq(rows(c)[`restart@{BETA}`], nil, "a stopped project has no Restart")
	eq(stOf(c).lead, nil, "nor the notice")
end)

case("Settings: rows are named, not keypathed, with the keypath in the hint and option labels over raw values", function(w)
	settings(w)
	local b = project(w, ALPHA)
	local r = rows(b)
	same({ r[`limits.rounds@{ALPHA}`].label, r[`push@{ALPHA}`].label, r[`publish@{ALPHA}`].label }, { "Review rounds", "Push main after publishing", "Publish method" }, "labels")
	has(r[`limits.rounds@{ALPHA}`].hint, "(limits.rounds)", "the keypath stays in the hint")
	for id, row in r do
		local key = string.match(id, "^([^@]+)@")
		if key and not string.find(id, "^restart") then
			yes(row.label ~= key, `{id} is labelled with its keypath`)
		end
	end
	same(
		{ r[`publish@{ALPHA}`].control.options[1].label, r[`publish@{ALPHA}`].control.options[2].label, r[`publish@{ALPHA}`].control.options[2].value },
		{ "Merge to main", "Merge request", "merge-request" },
		"option labels, raw values"
	)
	set(b, `limits.rounds@{ALPHA}`, "6")
	set(b, `publish@{ALPHA}`, "merge-request")
	w.flush()
	local sets = configCalls(w, "set")
	same({ args(sets[1]), args(sets[2]) }, { "config set --project --text limits.rounds 6", "config set --project --text publish merge-request" }, "a change runs the raw key and value")
end)

case("Settings: Models holds a preset row per role, kept on a routed page that hides the role models; typing one writes model.<role>Preset", function(w)
	settings(w, nil, "settingsPresets")
	local b, c = project(w, ALPHA), project(w, BETA, 7)
	local function ids(blk: any, dir: string): { string }
		local out = {}
		for _, s in sectionsOf(blk) do
			if s.id == `models@{dir}` then
				for _, r in s.rows do
					table.insert(out, (string.gsub(r.id, "@.*", "")))
				end
			end
		end
		return out
	end
	same(ids(b, ALPHA), { "model.default", "model.generator", "model.evaluator", "model.judge", "model.generatorPreset", "model.evaluatorPreset", "model.judgeType" }, "an unrouted page: the role models, then the presets")
	local gen = rows(b)[`model.generatorPreset@{ALPHA}`]
	same({ gen.label, gen.control.k, gen.control.value, gen.changed }, { "Generator preset", "text", "", false }, "not set")
	has(gen.hint, "not set: omp's default preset", "its hint says what an unset one means")
	same(ids(c, BETA), { "model.judge", "model.generatorPreset", "model.evaluatorPreset", "model.judgeType" }, "a routed page keeps the presets: a route picks the model, never the preset")
	local on = rows(c)[`model.generatorPreset@{BETA}`]
	same({ on.control.value, on.changed }, { "fast", true }, "rbeta's own preset")
	set(c, `model.evaluatorPreset@{BETA}`, "deep")
	w.flush()
	local sets = configCalls(w, "set")
	same({ args(sets[1]), sets[1].cwd }, { "config set --project --text model.evaluatorPreset deep", BETA }, "the write, in rbeta's repo")
end)

case("Settings: a switch, a stepper, a choice and a text field each run config set --text in the project's repo, then the rows read again; Reset runs unset", function(w)
	local d = settings(w)
	local b = project(w, ALPHA)
	set(b, "push@" .. ALPHA, "true")
	w.flush()
	local sets = configCalls(w, "set")
	eq(args(sets[1]), "config set --project --text push true", "the switch")
	eq(sets[1].cwd, ALPHA, "in ralpha's repo")
	same({ rows(b)["push@" .. ALPHA].control.on, #configCalls(w, "view") }, { true, 3 }, "the row shows the new value from the next read")
	set(b, "limits.rounds@" .. ALPHA, "6")
	set(b, "publish@" .. ALPHA, "merge-request")
	set(b, "notify@" .. ALPHA, "say")
	w.flush()
	sets = configCalls(w, "set")
	eq(args(sets[2]), "config set --project --text limits.rounds 6", "the stepper")
	eq(args(sets[3]), "config set --project --text publish merge-request", "the choice")
	eq(args(sets[4]), "config set --project --text notify say", "the text field")
	-- Reset: unset; on Global, --user in HOME
	pref(b, { op = "reset", id = "limits.infra@" .. ALPHA })
	w.flush()
	pref(b, { op = "reset", id = "limits.rounds@global" }) -- another page's row: refused, nothing runs
	w.flush()
	pref(d, { op = "reset", id = "limits.rounds@global" })
	w.flush()
	local unsets = configCalls(w, "unset")
	eq(args(unsets[1]), "config unset --project limits.infra", "Reset on a project")
	eq(args(unsets[2]), "config unset --user limits.rounds", "Reset on Global")
	eq(unsets[2].cwd, "/home/u", "in HOME")
	set(d, "limits.rounds@global", "4")
	w.flush()
	eq(args(configCalls(w, "set")[5]), "config set --user --text limits.rounds 4", "Global's rows write the user config")
end)

case("Settings: a refused value shows the loop's message on its row and the row keeps the file's value", function(w)
	local why = ".roundhouse/config.json: check must be a command. Nothing changed."
	settings(w, function(call)
		return if table.find(call.argv, "check") then { status = 1, stderr = why } else nil
	end)
	local b = project(w, ALPHA)
	set(b, "check@" .. ALPHA, "")
	w.flush()
	eq(args(configCalls(w, "set")[1]), "config set --project --text check ", "the blank check sent")
	local row = rows(b)["check@" .. ALPHA]
	same({ row.warning, row.control.value }, { why, "bun test" }, "the refusal on the row, the old value kept")
	set(b, "push@" .. ALPHA, "true")
	w.flush()
	eq(rows(b)["check@" .. ALPHA].warning, why, "another row's write leaves it")
end)

case("Settings: a write from a replaced model, another mount or another project runs nothing; two panes on one project each read and write their own page", function(w)
	settings(w)
	local b, c, other = project(w, ALPHA), project(w, ALPHA, 7), project(w, BETA, 8)
	local m = b.mount.model
	local id = "push@" .. ALPHA
	local function raw(blk: any, mount: string, dir: string, rev: any, req: any)
		blk.event({ ev = "pref", value = `{mount}\n{dir}\n{rev}\n{encode(req)}` })
		w.flush()
	end
	raw(b, m.mount, ALPHA, m.rev - 1, { op = "set", id = id, value = "true" })
	eq(#configCalls(w, "set"), 0, "a model since replaced: nothing runs")
	eq(w.toasts[#w.toasts].text, "Nothing done: that changed before your click", "and says why")
	raw(b, c.mount.model.mount, ALPHA, m.rev, { op = "set", id = id, value = "true" })
	eq(#configCalls(w, "set"), 0, "another pane's mount: nothing runs")
	raw(b, m.mount, BETA, m.rev, { op = "set", id = id, value = "true" })
	eq(#configCalls(w, "set"), 0, "another project: nothing runs")
	raw(b, m.mount, ALPHA, m.rev, { op = "set", id = `push@{BETA}`, value = "true" })
	eq(#configCalls(w, "set"), 0, "a row of another project's page: nothing runs")
	raw(b, m.mount, ALPHA, m.rev - 1, { op = "read" })
	eq(#configCalls(w, "view"), 5, "a read is no write: the stale one reads (global, the three panes', this one's again)")
	set(c, id, "true")
	w.flush()
	same({ #configCalls(w, "set"), configCalls(w, "set")[1].cwd }, { 1, ALPHA }, "the current one writes, in its project's repo")
	set(other, `push@{BETA}`, "false")
	w.flush()
	eq(#configCalls(w, "set"), 2, "the other project's pane writes its own page")
end)

case("Settings: Restart on a project's page restarts its loop, with or without a dashboard open; Restart all on Global restarts the running loops", function(w)
	local d = settings(w)
	local b = project(w, ALPHA)
	pref(b, { op = "act", id = "restart@" .. ALPHA })
	w.flush()
	local stops = w.callsWith("--stop")
	eq(#stops, 1, "one stop")
	same({ stops[1].cwd, table.find(stops[1].argv, "--now") ~= nil }, { ALPHA, true }, "ralpha's loop, --stop --now: Restart")
	pref(d, { op = "act", id = "restart-all@global" })
	w.flush()
	yes(#w.callsWith("--stop") > 1, "Restart all stops the running loops to restart them")
	-- with no dashboard open the pane's own state runs the control
	w.close(5)
	local before = #w.callsWith("--stop")
	pref(b, { op = "act", id = "restart@" .. ALPHA })
	w.flush()
	eq(#w.callsWith("--stop"), before + 1, "a pane with no dashboard restarts it too")
end)

case("Settings: with no route, Routing holds the three tiers as drafts and Turn on routing, disabled naming the empty ones, sends one write of the whole route once all three are filled", function(w)
	settings(w)
	local b = project(w, ALPHA)
	same(section(b, "Routing"), { "route.tiers.light", "route.tiers.standard", "route.tiers.heavy", "route-on" }, "the three fields and the action, nothing a lone leaf can't write")
	local on = `route-on@{ALPHA}`
	same({ rows(b)[on].control.k, rows(b)[on].control.act }, { "action", "route-on" }, "Turn on routing")
	same(rows(b)[on].needs, { `route.tiers.light@{ALPHA}`, `route.tiers.standard@{ALPHA}`, `route.tiers.heavy@{ALPHA}` }, "it needs all three")
	pref(b, { op = "act", id = on, drafts = { [`route.tiers.light@{ALPHA}`] = "p/light", [`route.tiers.standard@{ALPHA}`] = "p/std" } })
	w.flush()
	eq(#configCalls(w, "set"), 0, "a press while one is empty sends nothing")
	pref(b, { op = "act", id = on, drafts = { [`route.tiers.light@{ALPHA}`] = "p/light", [`route.tiers.standard@{ALPHA}`] = "p/std", [`route.tiers.heavy@{ALPHA}`] = "p/heavy" } })
	w.flush()
	local sets = configCalls(w, "set")
	eq(#sets, 1, "one write")
	eq(args(sets[1]), 'config set --project route {"tiers":{"light":"p/light","standard":"p/std","heavy":"p/heavy"}}', "holding the whole route")
	eq(sets[1].cwd, ALPHA, "in ralpha's repo")
end)

case("Settings: with a route, Not set for the subagent tier sends an unset, roles show their effective auto, and Turn off routing unsets the route", function(w)
	settings(w, nil, "settingsRouted")
	local b = project(w, BETA)
	local r = rows(b)
	same({ r[`route.tiers.light@{BETA}`].draft, r[`route.tiers.light@{BETA}`].control.value, r[`route.tiers.light@{BETA}`].changed }, { false, "l/m", true }, "each leaf its own row, as the file sets it")
	same({ r[`route.roles.generator@{BETA}`].control.value, r[`route.roles.evaluator@{BETA}`].control.value }, { "auto", "auto" }, "route.roles unset: the effective auto")
	same({ r[`route.subagents@{BETA}`].control.value, r[`route.subagents@{BETA}`].control.options[1].label }, { "light", "Not set" }, "the subagent tier, Not set first")
	eq(r[`route-on@{BETA}`], nil, "no Turn on")
	set(b, `route.subagents@{BETA}`, "")
	w.flush()
	same({ #configCalls(w, "set"), args(configCalls(w, "unset")[1]), configCalls(w, "unset")[1].cwd }, { 0, "config unset --project route.subagents", BETA }, "Not set: an unset, in rbeta's repo")
	eq(r[`route-off@{BETA}`].control.act, "route-off", "Turn off routing")
	pref(b, { op = "act", id = `route-off@{BETA}` })
	w.flush()
	eq(args(configCalls(w, "unset")[2]), "config unset --project route", "it removes the route")
end)

case("Settings: a project's Tasks section has New task and Add task, then a group per task headed by its name: a command task's and an issue task's rows; Global has none", function(w)
	local d = settings(w)
	local b = project(w, ALPHA)
	same(section(b, "Tasks"), { "task-name", "task-add" }, "the section: a name and Add task")
	same(section(b, "nightly"), { "task-run.nightly", "tasks.nightly.trigger", "tasks.nightly.at", "tasks.nightly.if", "tasks.nightly.action", "tasks.nightly.command", "tasks.nightly.worktree", "tasks.nightly.timeout", "task-remove.nightly" }, "a command task, daily at")
	same(section(b, "triage"), { "task-run.triage", "tasks.triage.trigger", "tasks.triage.every", "tasks.triage.if", "tasks.triage.action", "tasks.triage.issue.title", "tasks.triage.issue.body", "tasks.triage.issue.priority", "tasks.triage.issue.labels", "task-remove.triage" }, "an issue task, every N seconds")
	local r = rows(b)
	local function at(id: string): any
		return r[`{id}@{ALPHA}`]
	end
	same({ at("tasks.nightly.trigger").control.k, at("tasks.nightly.trigger").control.value, at("tasks.nightly.trigger").control.options[2].label }, { "choice", "at", "Daily at" }, "the trigger select")
	same({ at("tasks.nightly.at").control.k, at("tasks.nightly.at").control.value }, { "text", "02:00" }, "beside it the HH:MM field")
	same({ at("tasks.triage.every").control.k, at("tasks.triage.every").control.value, at("tasks.triage.every").control.min }, { "number", 3600, 60 }, "or the seconds stepper")
	same({ at("tasks.nightly.if").control.k, at("tasks.nightly.if").control.mono }, { "text", true }, "if: monospace text")
	same({ at("tasks.nightly.action").control.value, at("tasks.triage.action").control.value }, { "command", "issue" }, "the action select")
	same({ at("tasks.nightly.command").control.value, at("tasks.nightly.command").control.mono, at("tasks.nightly.worktree").control.k, at("tasks.nightly.worktree").control.on, at("tasks.nightly.timeout").control.k, at("tasks.nightly.timeout").control.value }, { "make nightly", true, "switch", true, "number", 600 }, "command: a mono field, the Worktree toggle and the Timeout stepper")
	same({ at("tasks.triage.issue.title").control.value, at("tasks.triage.issue.body").control.k, at("tasks.triage.issue.priority").control.k, at("tasks.triage.issue.priority").control.max, at("tasks.triage.issue.labels").control.value }, { "Triage the inbox", "text", "number", 4, "chore" }, "issue: title, body, the priority stepper, comma-separated labels")
	has(at("task-run.nightly").label, "never run; next ", "the head: last run and next due, as status words them")
	same({ at("task-run.nightly").control.label, at("task-run.nightly").disabled }, { "Run now", nil }, "Run now")
	has(at("task-name").hint, "Running loops read settings when they start", "the section says when changes apply")
	same({ section(d, "Tasks"), section(d, "nightly") }, { {}, {} }, "Global: no Tasks")
end)

case("Settings: switching a task's Action to Issue is one write of the whole task, command, worktree and timeout gone and issue.title set; Trigger swaps every and at the same way", function(w)
	settings(w)
	local b = project(w, ALPHA)
	set(b, `tasks.nightly.action@{ALPHA}`, "issue")
	w.flush()
	local sets = configCalls(w, "set")
	eq(#sets, 1, "one write")
	eq(args(sets[1]), 'config set --project tasks.nightly {"at":"02:00","issue":{"title":"Task nightly"}}', "the whole task: no command, worktree or timeout; an issue title")
	eq(sets[1].cwd, ALPHA, "in ralpha's repo")
	set(b, `tasks.triage.trigger@{ALPHA}`, "at")
	w.flush()
	eq(args(configCalls(w, "set")[2]), 'config set --project tasks.triage {"issue":{"title":"Triage the inbox","labels":["chore"]},"at":"09:00"}', "every out, at 09:00 in, in one write")
	set(b, `tasks.triage.trigger@{ALPHA}`, "every")
	w.flush()
	eq(#configCalls(w, "set"), 2, "the option it shows already writes nothing")
	-- a leaf writes as any row does
	set(b, `tasks.nightly.worktree@{ALPHA}`, "false")
	w.flush()
	eq(args(configCalls(w, "set")[3]), "config set --project --text tasks.nightly.worktree false", "the Worktree toggle")
end)

case("Settings: Add task with a taken name shows the refusal on its row; a free one writes it daily at 09:00", function(w)
	local taken = "tasks.nightly: a task named nightly exists already. Nothing changed."
	settings(w, function(call)
		return if table.find(call.argv, "tasks.nightly") then { status = 1, stderr = taken } else nil
	end)
	local b = project(w, ALPHA)
	local add = `task-add@{ALPHA}`
	same(rows(b)[add].needs, { `task-name@{ALPHA}` }, "needs a name")
	pref(b, { op = "act", id = add, drafts = { [`task-name@{ALPHA}`] = "nightly" } })
	w.flush()
	eq(args(configCalls(w, "set")[1]), 'config set --project --new tasks.nightly {"at":"09:00"}', "--new: refused when the name is taken")
	eq(rows(b)[add].warning, taken, "the refusal on Add task")
	pref(b, { op = "act", id = add, drafts = { [`task-name@{ALPHA}`] = "lint" } })
	w.flush()
	eq(args(configCalls(w, "set")[2]), 'config set --project --new tasks.lint {"at":"09:00"}', "the free name")
	eq(rows(b)[add].warning, nil, "no refusal")
end)

case("Settings: Remove task asks once, then removes the task", function(w)
	settings(w)
	local b = project(w, ALPHA)
	local id = `task-remove.triage@{ALPHA}`
	same({ rows(b)[id].label, rows(b)[id].control.label }, { "Remove task", "Remove…" }, "the row")
	pref(b, { op = "act", id = id })
	w.flush()
	local unsets = configCalls(w, "unset")
	same({ #unsets, args(unsets[1]), unsets[1].cwd }, { 1, "config unset --project tasks.triage", ALPHA }, "the press removes it")
end)

case("Settings: Run now runs roundhouse task run in the project, reads Running… until it answers, then the head shows the new last run; a failure toasts its error", function(w)
	settings(w)
	local b = project(w, ALPHA)
	local id = `task-run.nightly@{ALPHA}`
	pref(b, { op = "act", id = id })
	w.flush()
	local calls = w.callsWith("task")
	eq(#calls, 1, "one run")
	same({ args(calls[1]), calls[1].cwd }, { "task run nightly", ALPHA }, "roundhouse task run nightly, in ralpha")
	same({ rows(b)[id].running, rows(b)[id].control.label }, { true, "Run now" }, "running")
	pref(b, { op = "act", id = id })
	eq(#w.callsWith("task"), 1, "a second press runs nothing more")
	table.clear(w.toasts) -- the refusal of the second press
	local views = #configCalls(w, "view")
	w.reply(calls[1], { status = 0, stdout = "task nightly passed" })
	w.flush()
	eq(#configCalls(w, "view"), views + 1, "the rows read again")
	eq(rows(b)[id].running, false, "running no more")
	has(rows(b)[id].label, "passed 4m ago", "the head shows the new last run")
	eq(#w.toasts, 0, "a pass toasts nothing")
	pref(b, { op = "act", id = id })
	w.flush()
	w.reply(w.callsWith("task")[2], { status = 1, stderr = "task nightly failed: it exited 2" })
	w.flush()
	eq(rows(b)[id].warning, "task nightly failed: it exited 2", "a failure is the row's warning")
end)

case("Settings: a task the loop is running already has Run now disabled and runs nothing", function(w)
	settings(w, nil, "settingsBusy")
	local b = project(w, ALPHA)
	local id = `task-run.nightly@{ALPHA}`
	eq(rows(b)[id].disabled, "Running now: the loop's run, or another roundhouse task run.", "disabled while a run holds it")
	pref(b, { op = "act", id = id })
	w.flush()
	eq(#w.callsWith("task"), 0, "nothing runs")
	eq(rows(b)[`task-run.triage@{ALPHA}`].disabled, nil, "another task's stays enabled")
end)

case("Settings: More settings' go (the open args, or the dashboard's go to a pane already on the project) lands in that project's settings, not one sharing its name", function(w)
	settings(w)
	local b = project(w, ALPHA)
	eq(b.mount.model.go.tab, "settings", "the go names the settings view")
	eq(stOf(b).page, ALPHA, "the page read is the pane's own project's")
	local views = configCalls(w, "view")
	eq(views[#views].cwd, "/home/u", "read in HOME, naming the dir")
	yes(table.find(views[#views].argv, ALPHA) ~= nil, "of ralpha's dir")
end)

-- ---- the status-line segment of a running loop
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
end
