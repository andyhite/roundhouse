--!strict
-- The dashboard block's controls (tern/ui/dashboard/main.luau's cards, Stop's and Start's panels and the all-actions, tern/host/dashboard.luau
-- checking each request against the answer as it is now, tern/host/shell.luau running it) on the fake SDK, in one world: a
-- press in the block's pane (b.mount) leads to the command the host runs, and what the host says of it comes back drawn.
-- Expandable cards and what they count; Stop and Stop all asking first; a control busy while it runs and refused twice;
-- the Start and Slots panels and their read-only dry run; the all-actions, the update notice and the failures; a refresh
-- during a confirm, removed projects and a stale rev; Restart keeping the loop running; a dry run following its loop; and
-- the block opened with a control as its argument. FIXTURES `ctl*` are real towerView answers (test/tern/ui/dashboard/controls.fixtures.js).
local fake, FIXTURES = ...
local case, eq, same, yes, has = fake.case, fake.eq, fake.same, fake.yes, fake.has
local decode, encode = fake.jsonDecode, fake.jsonEncode

local ALPHA, BETA, GAMMA = "/r/alpha", "/r/beta", "/r/gamma"
local A, B = "%2Fr%2Falpha", "%2Fr%2Fbeta"
local CARDS = "shell/body/page/cards/"

-- The host with alpha, beta and gamma listed (alpha and gamma kept running, beta's kept count 3), its watcher's first
-- answer `fixture`, and the block open in pane 5: its mount, the block and the watcher.
local function host(w: any, fixture: string): (any, any, any)
	w.respond(function(call)
		return if table.find(call.argv, "supervise") then { status = 0, stdout = '{"projects":[]}' } else nil
	end)
	w.kv.set("projects", { { path = ALPHA, slots = 2, run = true }, { path = BETA, slots = 3 }, { path = GAMMA, slots = 1, run = true } })
	w.load("host")
	local b = w.open(5)
	w.flush()
	local watcher = w.children[1]
	w.say(watcher, FIXTURES[fixture])
	return b.mount, b, watcher
end

-- Answers every call still waiting: a dry run with an empty plan, anything else with success.
local function settle(w: any)
	for _, c in w.calls do
		if not c.answered then
			w.reply(c, { status = 0, stdout = if table.find(c.argv, "--dry-run") then encode({ slots = 1, paused = false, inUse = {}, launch = {}, skipped = {} }) else "" })
		end
	end
	w.flush()
end

local function textOf(n: any): string
	local parts = {}
	local function walk(x: any)
		if x.text ~= "" then
			table.insert(parts, x.text)
		end
		for _, c in x.children do
			walk(c)
		end
	end
	walk(n)
	return table.concat(parts, " ")
end

local function last(list: { any }): any
	return list[#list]
end

local function card(dir: string): string
	return CARDS .. dir
end

local function args(call: any): { string }
	return { table.unpack(call.argv, 3) }
end

local function entry(w: any, dir: string): any
	for _, p in decode(w.store.projects) do
		if p.path == dir then
			return p
		end
	end
	return nil
end

-- A control as the UI sends it, on a model drawn at `rev`.
local function act(b: any, rev: number, kind: string, dir: string, arg: string)
	b.event({ ev = "act", value = `{rev}\n{kind}\n{dir}\n{arg}` })
end

local function plan(slots: number, launch: any, skipped: any): string
	return encode({ slots = slots, paused = false, inUse = {}, launch = launch, skipped = skipped })
end

-- ---- cards

case("cards: each project's head opens its page; a card with no loop and no session starts folded, its toggle opens and folds it; counts, update and waiting show", function(w)
	local m, b = host(w, "ctl")
	local calls = #w.calls
	local beta = card(B)
	eq(m.node(beta .. "/head/fold").attrs["aria-expanded"], "false", "beta folded")
	eq(m.node(beta .. "/facts"), nil, "nothing under its head")
	m.click(beta .. "/head/fold")
	eq(m.node(beta .. "/head/fold").attrs["aria-expanded"], "true", "opened")
	has(textOf(m.node(beta)), "beta stopped Main not verified Start", "its facts and Start")
	m.click(beta .. "/head/fold")
	eq(m.node(beta .. "/facts"), nil, "folded again")
	eq(#w.calls, calls, "folding runs nothing")
	has(textOf(m.node(card(A))), "alpha running Slots 1/2 busy Main ok Queue 0 Pause Restart Stop… Slots… working a1 Parse the config", "alpha's counts, controls and sessions")
	has(textOf(m.node(CARDS .. "%2Fr%2Fgamma")), "gamma update ready Slots 0/1 busy Main ok Queue 0 Update ready · Restart runs it", "gamma's update")
	-- the head is a button: a press (pointer, or ↵ and Space on it) opens its page
	eq(m.node(card(A) .. "/head/top").tag, "button", "a button")
	m.click(card(A) .. "/head/top")
	eq(m.node("shell/body/rail/" .. A).attrs["aria-current"], "page", "alpha's page")
	has(m.text(), "alpha running /r/alpha Pause Restart Stop… Slots…", "its page head has its controls")
	eq(b.state.dash.nav.entry, ALPHA, "the block is on it")
end)

-- ---- a project's controls

case("Pause runs at once, without focus moving; its button reads busy and the rest wait; a second press runs nothing; Restart follows once it's done", function(w)
	local m, b = host(w, "ctl")
	m.click(card(A) .. "/controls/buttons/pause")
	local runs = w.callsWith("--pause")
	eq(#runs, 1, "Pause ran")
	eq(runs[1].cwd, ALPHA, "in the project")
	eq(w.focused, nil, "focus stays")
	eq(#w.newBlocks, 0, "nothing opened")
	local pause = card(A) .. "/controls/buttons/pause"
	eq(m.node(pause).attrs["aria-busy"], "true", "busy")
	eq(m.node(card(A) .. "/controls/buttons/stop").attrs.title, "A change is running", "Stop waits")
	-- disabled: Tern delivers no click to them (the fake refuses one)
	eq(m.node(pause).attrs.disabled, "true", "a second press can't land")
	eq(m.node(card(A) .. "/controls/buttons/restart").attrs.disabled, "true", "the rest wait")
	-- the same request from a model drawn before: refused
	act(b, m.model.rev, "ctl", ALPHA, "pause")
	eq(#w.callsWith("--pause"), 1, "refused")
	eq(last(w.toasts).text, "That's already on its way", "said")
	w.reply(runs[1], { status = 0 })
	w.flush()
	eq(m.node(pause).attrs["aria-busy"], nil, "done: the button is back")
	m.click(card(A) .. "/controls/buttons/restart")
	eq(#w.callsWith("--stop"), 1, "Restart")
	settle(w)
end)

case("Stop asks in place: its choices say what each does, Stop now focused; Esc and Cancel run nothing and give focus back; Let them finish and Stop now run their own stop", function(w)
	local m = host(w, "ctl")
	local box = card(A) .. "/controls"
	m.click(box .. "/buttons/stop")
	has(textOf(m.node(box .. "/confirm")), "Stop alpha's loop? 1 session is running: a1 (generator). Stop now It exits at once; it keeps running without a loop, and the next start picks it up. Let them finish It starts nothing new, lets it finish first, then exits. Cancel Stop now Let them finish", "the strip")
	eq(m.node(box .. "/confirm").attrs.role, "alertdialog", "a dialog")
	eq(m.focused, box .. "/confirm/actions/stop-now", "Stop now focused")
	eq(m.node(box .. "/confirm/actions/stop-now").attrs["data-variant"], "danger", "Stop now is the danger")
	yes(m.press("escape"), "Esc taken")
	eq(m.node(box .. "/confirm"), nil, "Esc closed it")
	eq(m.focused, box .. "/buttons/stop", "focus back on Stop")
	m.click(box .. "/buttons/stop")
	m.click(box .. "/confirm/actions/cancel")
	eq(m.node(box .. "/confirm"), nil, "Cancel closed it")
	eq(#w.callsWith("--stop"), 0, "neither ran anything")
	m.click(box .. "/buttons/stop")
	m.click(box .. "/confirm/actions/stop")
	eq(m.node(box .. "/confirm"), nil, "closed once chosen")
	local stop = w.callsWith("--stop")[1]
	same(args(stop), { "--stop" }, "Let them finish")
	eq(stop.cwd, ALPHA, "in the project")
	w.reply(stop, { status = 0 })
	w.flush()
	m.click(box .. "/buttons/stop")
	m.click(box .. "/confirm/actions/stop-now")
	same(args(w.callsWith("--stop")[2]), { "--stop", "--now" }, "Stop now")
	settle(w)
	eq(entry(w, ALPHA).run, nil, "not started again (its mark cleared)")
end)

case("a refresh during Stop's strip: a draining loop's strip stays with only Stop now; a loop that stopped closes it, saying so; a choice pressed on the model before is refused", function(w)
	local m, b, watcher = host(w, "ctl")
	local box = card(A) .. "/controls"
	m.click(box .. "/buttons/stop")
	w.say(watcher, FIXTURES["ctl-draining"])
	yes(m.node(box .. "/confirm/actions/stop-now"), "still asking")
	eq(m.node(box .. "/confirm/actions/stop"), nil, "Let them finish gone")
	local rev = m.model.rev
	w.say(watcher, FIXTURES["ctl-stopped"])
	eq(m.node(box .. "/confirm"), nil, "closed")
	has(textOf(m.node(card(A))), "Stop isn't offered now: its loop changed.", "said")
	act(b, m.model.rev, "ctl", ALPHA, "stop-now")
	eq(last(w.toasts).text, "That loop no longer offers it", "refused")
	act(b, rev, "ctl", ALPHA, "stop-now")
	eq(last(w.toasts).text, "That changed before your click", "a stale rev too")
	eq(#w.callsWith("--stop"), 0, "nothing ran")
end)

case("Start opens a panel at the project's kept slots and asks for its dry run; the stepper asks again; Cancel drops it; Start loop keeps the count and starts the loop", function(w)
	local m, _, watcher = host(w, "ctl")
	m.click(card(B) .. "/head/fold")
	m.click(card(B) .. "/controls/buttons/start")
	local panel = card(B) .. "/controls/start"
	eq(textOf(m.node(panel .. "/stepper/value")), "3", "its kept count")
	local dry = w.callsWith("--dry-run")
	eq(#dry, 1, "a dry run")
	same(args(dry[1]), { "--dry-run", "--json", "--slots", "3" }, "at the count asked")
	eq(dry[1].cwd, BETA, "in the project")
	has(textOf(m.node(panel)), "Working out what it would launch…", "until it answers")
	m.click(panel .. "/stepper/inc")
	eq(textOf(m.node(panel .. "/stepper/value")), "4", "+")
	eq(#w.callsWith("--dry-run"), 2, "asked again")
	same(args(w.callsWith("--dry-run")[2]), { "--dry-run", "--json", "--slots", "4" }, "at 4")
	w.reply(dry[1], { status = 0, stdout = plan(3, {}, {}) })
	w.reply(w.callsWith("--dry-run")[2], { status = 0, stdout = plan(4, { { role = "generator", id = "b1", title = "Build it" } }, { { id = "b2", why = "blocked by b1" } }) })
	w.flush()
	has(textOf(m.node(panel .. "/preview")), "With 4 slots it would launch now: generator b1 Build it Skipped: b2 blocked by b1", "the preview")
	m.click(panel .. "/actions/cancel")
	eq(m.node(panel), nil, "Cancel closed it")
	eq(m.model.work.preview, nil, "and its dry run dropped")
	for _, c in w.calls do
		yes(table.find(c.argv, "--dry-run") or table.find(c.argv, "supervise"), "only dry runs: " .. table.concat(c.argv, " "))
	end
	eq(entry(w, BETA).run, nil, "nothing started")
	m.click(card(B) .. "/controls/buttons/start")
	m.click(panel .. "/stepper/dec")
	m.click(panel .. "/stepper/dec")
	eq(m.node(panel .. "/stepper/dec").attrs.disabled, "true", "− stops at 1")
	eq(textOf(m.node(panel .. "/stepper/value")), "1", "never below 1")
	m.click(panel .. "/actions/go")
	same({ entry(w, BETA).run, entry(w, BETA).slots }, { true, 1 }, "beta kept running at 1")
	w.say(watcher, FIXTURES.ctl)
	settle(w)
end)

case("a running loop's Slots panel: its dry run at the loop's count, Apply only while the count differs, Revert puts it back, Close drops the dry run; Apply runs --slots and reads busy", function(w)
	local m, _, watcher = host(w, "ctl")
	m.click(card(A) .. "/controls/buttons/slots")
	local panel = card(A) .. "/controls/slots"
	same(args(w.callsWith("--dry-run")[1]), { "--dry-run", "--json", "--slots", "2" }, "its preview at the loop's count")
	eq(m.node(panel .. "/actions/apply").attrs.title, "The loop already runs 2 slots", "Apply while it matches")
	eq(m.node(panel .. "/actions/revert"), nil, "no Revert")
	m.click(panel .. "/stepper/inc")
	eq(m.node(panel .. "/actions/apply").attrs.disabled, nil, "Apply once it differs")
	m.click(panel .. "/actions/revert")
	eq(textOf(m.node(panel .. "/stepper/value")), "2", "Revert")
	m.click(panel .. "/stepper/inc")
	m.click(panel .. "/actions/apply")
	local set = w.callsWith("--slots")
	local run = last(set)
	same(args(run), { "--slots", "3" }, "Apply")
	eq(run.cwd, ALPHA, "in the project")
	eq(m.node(panel .. "/actions/apply").attrs["aria-busy"], "true", "busy")
	w.reply(run, { status = 0 })
	w.say(watcher, FIXTURES["ctl-slots-3"])
	eq(m.node(panel .. "/actions/apply").attrs.title, "The loop already runs 3 slots", "the loop runs it")
	local n = #w.calls
	m.click(panel .. "/actions/close")
	eq(m.node(panel), nil, "closed")
	eq(m.model.work.preview, nil, "only its dry run dropped")
	eq(#w.calls, n, "nothing else ran")
	settle(w)
end)

case("a failed control shows its error on the card; a failed start's Retry starts it again", function(w)
	local m, _, watcher = host(w, "ctl")
	m.click(card(A) .. "/controls/buttons/pause")
	w.reply(w.callsWith("--pause")[1], { status = 1, stderr = "no loop here\n" })
	w.flush()
	has(textOf(m.node(card(A) .. "/controls/failed")), "no loop here", "the failure")
	eq(m.node(card(A) .. "/controls/failed").attrs.role, "alert", "announced")
	w.say(watcher, FIXTURES["ctl-failed"])
	m.click(card(B) .. "/head/fold")
	m.click(card(B) .. "/controls/buttons/retry-start")
	eq(entry(w, BETA).run, true, "Retry started it at its kept slots")
	eq(entry(w, BETA).slots, 3, "its kept count")
	settle(w)
end)

-- ---- the all-actions

case("Start all, Restart all and Stop all: each disabled saying why when it applies to none; Stop all asks with its choices and counts; the update notice restarts", function(w)
	local m, b, watcher = host(w, "ctl")
	local all = "shell/body/page/all"
	has(textOf(m.node(all)), "Start all Restart all Stop all… Add project Update ready: restart 1 loop gamma Restart", "the all-actions, Add project and the notice")
	m.click(all .. "/buttons/start")
	eq(entry(w, BETA).run, true, "beta started at its kept slots")
	eq(entry(w, BETA).slots, 3, "its kept slots")
	w.advance(10000) -- the start's outcome is the loop appearing in the answer; nothing came of it
	m.click(all .. "/buttons/stop")
	has(textOf(m.node(all .. "/confirm")), "Stop 2 loops? 1 session is running across them. Stop now Each exits at once", "Stop all's strip")
	eq(m.focused, all .. "/confirm/actions/stop-now", "Stop now focused")
	m.click(all .. "/confirm/actions/stop")
	local stops = w.callsWith("--stop")
	eq(#stops, 2, "alpha's and gamma's")
	same(args(stops[1]), { "--stop" }, "Let them finish")
	for _, c in stops do
		w.reply(c, { status = 0 })
	end
	w.flush()
	m.click(all .. "/update/restart")
	eq(#w.callsWith("--stop"), 3, "the update's Restart stops gamma to restart it")
	settle(w)
	-- nothing stopped: Start all says why and runs nothing
	w.say(watcher, FIXTURES["ctl-gone"])
	eq(m.node(all .. "/buttons/start").attrs.title, "No stopped project to start", "why")
	eq(m.node(all .. "/buttons/start").attrs.disabled, "true", "disabled")
	local n = #w.calls
	act(b, m.model.rev, "all", "", "start")
	eq(#w.calls, n, "nothing ran")
	eq(last(w.toasts).text, "Nothing listed takes that now", "refused")
end)

case("an all-action's failures show by project until Dismiss, which runs nothing", function(w)
	local m = host(w, "ctl")
	local all = "shell/body/page/all"
	m.click(all .. "/buttons/stop")
	m.click(all .. "/confirm/actions/stop-now")
	local stops = w.callsWith("--stop")
	w.reply(stops[1], { status = 0 })
	w.reply(stops[2], { status = 1, stderr = "gamma's lock is held\n" })
	w.flush()
	local f = all .. "/failed"
	has(textOf(m.node(f)), "Stop all: 1 project didn't gamma: gamma's lock is held Dismiss", "listed")
	local n = #w.calls
	m.click(f .. "/dismiss")
	eq(m.node(f), nil, "dismissed")
	eq(#w.calls, n, "nothing ran")
end)

-- ---- removed projects, and what the block refuses

case("a project removed while its Start panel is open closes it; a request naming it is refused; a malformed one does nothing", function(w)
	local m, b, watcher = host(w, "ctl")
	m.click(card(B) .. "/head/fold")
	m.click(card(B) .. "/controls/buttons/start")
	w.say(watcher, FIXTURES["ctl-gone"])
	eq(m.node(card(B)), nil, "its card gone")
	local n = #w.calls
	act(b, m.model.rev, "start", BETA, "2")
	eq(last(w.toasts).text, "That project is no longer listed", "refused")
	local toasts = #w.toasts
	for _, v in { { "ctl", ALPHA, "rm -rf /" }, { "start", ALPHA, "lots" }, { "slots", ALPHA, "0" }, { "run", ALPHA, "x" } } do
		act(b, m.model.rev, v[1], v[2], v[3])
	end
	b.event({ ev = "act", value = "nope" })
	eq(#w.calls, n, "nothing ran")
	eq(entry(w, BETA).run, nil, "nothing started")
	yes(#w.toasts >= toasts, "only refusals said")
	settle(w)
end)

-- ---- running what's asked

case("Restart keeps the loop's slots; a Start on a running loop is refused; Apply on a count it already runs is refused", function(w)
	local m, b = host(w, "ctl")
	m.click(card(A) .. "/controls/buttons/restart")
	local r = w.callsWith("--stop")[1]
	w.reply(r, { status = 0 })
	w.flush()
	local e = entry(w, ALPHA)
	same({ e.run, e.slots, e.restart }, { true, 2, 4242 }, "kept running, waiting for 4242 to go")
	act(b, m.model.rev, "start", ALPHA, "2")
	eq(last(w.toasts).text, "That project can't be started now", "a running loop has no Start")
	act(b, m.model.rev, "slots", ALPHA, "2")
	eq(last(w.toasts).text, "That loop's slots can't change to that now", "nor a change to its own count")
	settle(w)
end)

case("a Stop now ends the loop and clears its mark; Pause on a stopped project is refused", function(w)
	local m, b = host(w, "ctl")
	m.click(card(A) .. "/controls/buttons/stop")
	m.click(card(A) .. "/controls/confirm/actions/stop-now")
	local stop = w.callsWith("--stop")[1]
	same(args(stop), { "--stop", "--now" }, "Stop now")
	w.reply(stop, { status = 0 })
	w.flush()
	eq(entry(w, ALPHA).run, nil, "not started again")
	act(b, m.model.rev, "ctl", BETA, "pause")
	eq(last(w.toasts).text, "That loop no longer offers it", "a stopped loop has no Pause")
	settle(w)
end)

case("a running loop's dry run follows it: an answer whose loop changed (its slots, Pause, its sessions) runs it again; one that didn't runs nothing", function(w)
	local m, _, watcher = host(w, "ctl")
	m.click(card(A) .. "/controls/buttons/slots")
	eq(#w.callsWith("--dry-run"), 1, "one dry run")
	w.say(watcher, FIXTURES.ctl)
	eq(#w.callsWith("--dry-run"), 1, "the same loop: nothing more")
	w.say(watcher, FIXTURES["ctl-slots-3"])
	eq(#w.callsWith("--dry-run"), 2, "its loop changed: again")
	same(args(w.callsWith("--dry-run")[2]), { "--dry-run", "--json", "--slots", "2" }, "at the panel's count")
	settle(w)
end)

case("the block opened with a control as its argument runs it once its answer is in", function(w)
	w.kv.set("projects", { { path = ALPHA }, { path = BETA }, { path = GAMMA } })
	w.load("host")
	local b = w.open(5, { "ctl", "pause", ALPHA })
	w.flush()
	eq(#w.callsWith("--pause"), 0, "nothing before the answer")
	w.say(w.children[1], FIXTURES.ctl)
	eq(#w.callsWith("--pause"), 1, "Pause ran")
	eq(b.mount.model.work.busy[ALPHA], "pause", "and reads busy")
	w.reply(w.callsWith("--pause")[1], { status = 0 })
	w.flush()
end)

-- ---- Stop's confirm strip and the command each choice runs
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
end
