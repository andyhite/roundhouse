--!strict
-- The dashboard preview's controls (sidebar/dashboard.luau, its window half's checks in sidebar/window.luau, and
-- roundhouse's host half running them, host/shell.luau) on the fake SDK: expandable cards and what they count; each
-- control's press as the request the window half hands roundhouse's dashboard (open, or opened with it), asked first
-- where it asks (Stop, Stop all), busy while it runs and refused twice; the Start and Slots panels and their read-only
-- preview; the all-actions, the update notice and the failures; a refresh during a confirm, removed projects, a stale
-- rev; and the host half running each request as the dashboard's own buttons do, writing what runs and failed beside the
-- shell. FIXTURES `ctl*` are real towerView answers (cases-controls.fixtures.js).
local fake, FIXTURES = ...
local case, eq, same, yes, has, lacks = fake.case, fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local decode, encode = fake.jsonDecode, fake.jsonEncode

local SIDEBAR = "roundhouse-sidebar"
local FILE = "/state/plugin-data/roundhouse/shell.json"
local DASH = "roundhouse-dashboard"
local ALPHA, BETA, GAMMA = "/r/alpha", "/r/beta", "/r/gamma"
local A, B = "%2Fr%2Falpha", "%2Fr%2Fbeta"
local CARDS = "shell/body/page/cards/"

-- The file as roundhouse's host half writes it: fixture's shell and `work` (none: the host's empty record).
local function write(w: any, fixture: string, work: any?)
	w.files[FILE] = encode({ at = fake.EPOCH + w.now // 1000, shell = decode(FIXTURES[fixture]).shell, work = work or { busy = {}, failed = {}, slots = {} } })
end

-- The preview mounted on `fixture`, a dashboard block open in pane 5 when `open`: its mount.
local function scene(w: any, fixture: string, open: boolean?, work: any?): any
	write(w, fixture, work)
	if open then
		w.panes = { 5 }
	end
	w.env.ROUNDHOUSE_PREVIEW = "1"
	w.kv.set("indicator", false)
	w.load("window")
	w.flush()
	w.commands.dashboard.run(w.cx)
	return w.mounts[DASH]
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

-- The requests handed to the open dashboard (pane 5), decoded.
local function handed(w: any): { any }
	local out = {}
	for _, e in w.events do
		if e.ev.act == "shell" then
			table.insert(out, decode(e.ev.value))
		end
	end
	return out
end

local function last(list: { any }): any
	return list[#list]
end

local function card(dir: string): string
	return CARDS .. dir
end

-- ---- cards

case("cards: each project's head opens its page; a card with no loop and no session starts folded, its toggle opens and folds it; counts, update and waiting show", function(w)
	local m = scene(w, "ctl")
	local beta = card(B)
	eq(m.node(beta .. "/head/fold").attrs["aria-expanded"], "false", "beta folded")
	eq(m.node(beta .. "/facts"), nil, "nothing under its head")
	m.click(beta .. "/head/fold")
	eq(m.node(beta .. "/head/fold").attrs["aria-expanded"], "true", "opened")
	has(textOf(m.node(beta)), "beta stopped Main not verified Start", "its facts and Start")
	m.click(beta .. "/head/fold")
	eq(m.node(beta .. "/facts"), nil, "folded again")
	eq(#m.sent, 0, "folding sends nothing")
	has(textOf(m.node(card(A))), "alpha running Slots 1/2 busy Main ok Queue 0 Pause Restart Stop… Slots… working a1 Parse the config", "alpha's counts, controls and sessions")
	has(textOf(m.node(CARDS .. "%2Fr%2Fgamma")), "gamma update ready Slots 0/1 busy Main ok Queue 0 Update ready · Restart runs it", "gamma's update")
	-- the head is a button: a press (pointer, or ↵ and Space on it) opens its page
	eq(m.node(card(A) .. "/head/top").tag, "button", "a button")
	m.click(card(A) .. "/head/top")
	eq(m.node("shell/body/rail/" .. A).attrs["aria-current"], "page", "alpha's page")
	has(m.text(), "alpha running /r/alpha Pause Restart Stop… Slots…", "its page head has its controls")
end, SIDEBAR)

-- ---- a project's controls

case("Pause is handed to the open dashboard at once, without focus moving; its button reads busy and the rest wait; a second press sends nothing", function(w)
	local m = scene(w, "ctl", true)
	m.click(card(A) .. "/controls/buttons/pause")
	same(handed(w), { { kind = "ctl", dir = ALPHA, act = "pause" } }, "handed")
	eq(w.events[1].pane, 5, "to the open dashboard")
	eq(w.focused, nil, "focus stays in the preview")
	eq(#w.newBlocks, 0, "nothing opened")
	local b = m.node(card(A) .. "/controls/buttons/pause")
	eq(b.attrs["aria-busy"], "true", "busy")
	eq(m.node(card(A) .. "/controls/buttons/stop").attrs.title, "A change is running", "Stop waits")
	-- disabled: Tern delivers no click to them (the fake refuses one)
	eq(m.node(card(A) .. "/controls/buttons/pause").attrs.disabled, "true", "a second press can't send")
	eq(m.node(card(A) .. "/controls/buttons/restart").attrs.disabled, "true", "the rest wait")
	eq(#handed(w), 1, "nothing more sent")
	-- the same request from a model drawn before: refused by the window half
	m.spec.event({ key = "x", ev = "act", value = `{m.model.rev}\nctl\n{ALPHA}\npause` }, w.cx)
	eq(#handed(w), 1, "refused")
	eq(last(w.toasts).text, "That's already on its way", "said")
	-- the host takes it (busy in its record), then it's done: the button is back
	write(w, "ctl", { busy = { [ALPHA] = "pause" }, failed = {}, slots = {} })
	w.advance(2000)
	eq(m.node(card(A) .. "/controls/buttons/pause").attrs["aria-busy"], "true", "busy while the host runs it")
	write(w, "ctl")
	w.advance(2000)
	eq(m.node(card(A) .. "/controls/buttons/pause").attrs["aria-busy"], nil, "done")
	m.click(card(A) .. "/controls/buttons/restart")
	same(last(handed(w)), { kind = "ctl", dir = ALPHA, act = "restart" }, "Restart")
end, SIDEBAR)

case("with no dashboard open a control opens one with it as its argument", function(w)
	local m = scene(w, "ctl")
	m.click(card(A) .. "/controls/buttons/pause")
	eq(#w.newBlocks, 1, "one opened")
	eq(w.newBlocks[1].kind, "roundhouse.loops", "the dashboard")
	eq(w.newBlocks[1].args[1], "shell", "with the request")
	same(decode(w.newBlocks[1].args[2]), { kind = "ctl", dir = ALPHA, act = "pause" }, "Pause")
	w.noBlock = true
	write(w, "ctl-slots-3")
	w.advance(2000)
	m.click(card(A) .. "/controls/buttons/restart")
	eq(last(w.toasts).text, "Roundhouse is not loaded on this host", "no roundhouse: said")
end, SIDEBAR)

case("Stop asks in place: its choices say what each does, Stop now focused; Esc and Cancel send nothing and give focus back; Let them finish and Stop now are handed over", function(w)
	local m = scene(w, "ctl", true)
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
	eq(#w.events + #w.newBlocks, 0, "neither sent anything")
	m.click(box .. "/buttons/stop")
	m.click(box .. "/confirm/actions/stop")
	same(handed(w), { { kind = "ctl", dir = ALPHA, act = "stop" } }, "Let them finish")
	eq(m.node(box .. "/confirm"), nil, "closed once chosen")
	w.advance(10000) -- nothing came of it (the host's record never said): the preview lets go of it
	m.click(box .. "/buttons/stop")
	m.click(box .. "/confirm/actions/stop-now")
	same(last(handed(w)), { kind = "ctl", dir = ALPHA, act = "stop-now" }, "Stop now")
end, SIDEBAR)

case("a refresh during Stop's strip: a draining loop's strip stays with only Stop now; a loop that stopped closes it, saying so", function(w)
	local m = scene(w, "ctl", true)
	local box = card(A) .. "/controls"
	m.click(box .. "/buttons/stop")
	write(w, "ctl-draining")
	w.advance(2000)
	yes(m.node(box .. "/confirm/actions/stop-now"), "still asking")
	eq(m.node(box .. "/confirm/actions/stop"), nil, "Let them finish gone")
	write(w, "ctl-stopped")
	w.advance(2000)
	eq(m.node(box .. "/confirm"), nil, "closed")
	has(textOf(m.node(card(A))), "Stop isn't offered now: its loop changed.", "said")
	-- its choice pressed on the model before the change: refused, nothing handed
	m.spec.event({ key = "x", ev = "act", value = `{m.model.rev}\nctl\n{ALPHA}\nstop-now` }, w.cx)
	eq(last(w.toasts).text, "That loop no longer offers it", "refused")
	m.spec.event({ key = "x", ev = "act", value = `1\nctl\n{ALPHA}\nstop-now` }, w.cx)
	eq(last(w.toasts).text, "That changed before your click", "a stale rev too")
	eq(#handed(w), 0, "nothing handed")
end, SIDEBAR)

case("Start opens a panel at the project's kept slots; the stepper and Cancel send only the preview's ask; Start loop hands the count over", function(w)
	local m = scene(w, "ctl", true, { busy = {}, failed = {}, slots = { [BETA] = 3 } })
	m.click(card(B) .. "/head/fold")
	m.click(card(B) .. "/controls/buttons/start")
	local panel = card(B) .. "/controls/start"
	eq(textOf(m.node(panel .. "/stepper/value")), "3", "its kept count")
	same(last(handed(w)), { kind = "preview", dir = BETA, slots = 3 }, "the preview asked")
	has(textOf(m.node(panel)), "Working out what it would launch…", "until it answers")
	m.click(panel .. "/stepper/inc")
	eq(textOf(m.node(panel .. "/stepper/value")), "4", "+")
	same(last(handed(w)), { kind = "preview", dir = BETA, slots = 4 }, "asked again")
	-- the host's answer
	write(w, "ctl", { busy = {}, failed = {}, slots = { [BETA] = 3 }, preview = { dir = BETA, slots = 4, key = "", busy = false,
		plan = { slots = 4, paused = false, inUse = 0, launch = { { role = "generator", id = "b1", title = "Build it" } }, skipped = { { id = "b2", why = "blocked by b1" } }, more = 0 } } })
	w.advance(2000)
	has(textOf(m.node(panel .. "/preview")), "With 4 slots it would launch now: generator b1 Build it Skipped: b2 blocked by b1", "the preview")
	m.click(panel .. "/actions/cancel")
	eq(m.node(panel), nil, "Cancel closed it")
	same(last(handed(w)), { kind = "preview" }, "and asked for no preview")
	for _, r in handed(w) do
		eq(r.kind, "preview", "only previews handed")
	end
	m.click(card(B) .. "/controls/buttons/start")
	m.click(panel .. "/stepper/dec")
	m.click(panel .. "/stepper/dec")
	eq(m.node(panel .. "/stepper/dec").attrs.disabled, "true", "− stops at 1")
	eq(textOf(m.node(panel .. "/stepper/value")), "1", "never below 1")
	m.click(panel .. "/actions/go")
	same(handed(w)[#handed(w) - 1], { kind = "start", dir = BETA, slots = 1 }, "Start loop with 1 slot")
end, SIDEBAR)

case("with no dashboard open the Start panel's preview says so and offers to open it, opening nothing itself", function(w)
	local m = scene(w, "ctl")
	m.click(card(B) .. "/head/fold")
	m.click(card(B) .. "/controls/buttons/start")
	has(textOf(m.node(card(B) .. "/controls/start/preview")), "Open Roundhouse's dashboard to see what it would launch. Open the dashboard", "said")
	eq(#w.newBlocks + #w.events, 0, "nothing opened or sent")
	m.click(card(B) .. "/controls/start/actions/cancel")
	eq(#w.newBlocks + #w.events, 0, "Cancel neither")
end, SIDEBAR)

case("a running loop's Slots panel: Apply only while the count differs, Revert puts it back, Close sends nothing; Apply hands the count over and reads busy", function(w)
	local m = scene(w, "ctl", true)
	m.click(card(A) .. "/controls/buttons/slots")
	local panel = card(A) .. "/controls/slots"
	same(last(handed(w)), { kind = "preview", dir = ALPHA, slots = 2 }, "its preview at the loop's count")
	eq(m.node(panel .. "/actions/apply").attrs.title, "The loop already runs 2 slots", "Apply while it matches")
	eq(m.node(panel .. "/actions/revert"), nil, "no Revert")
	m.click(panel .. "/stepper/inc")
	eq(m.node(panel .. "/actions/apply").attrs.disabled, nil, "Apply once it differs")
	m.click(panel .. "/actions/revert")
	eq(textOf(m.node(panel .. "/stepper/value")), "2", "Revert")
	m.click(panel .. "/stepper/inc")
	m.click(panel .. "/actions/apply")
	same(last(handed(w)), { kind = "slots", dir = ALPHA, slots = 3 }, "Apply")
	eq(m.node(panel .. "/actions/apply").attrs["aria-busy"], "true", "busy")
	write(w, "ctl-slots-3")
	w.advance(2000)
	eq(m.node(panel .. "/actions/apply").attrs.title, "The loop already runs 3 slots", "the loop runs it")
	local n = #handed(w)
	m.click(panel .. "/actions/close")
	eq(m.node(panel), nil, "closed")
	same(handed(w)[n + 1], { kind = "preview" }, "only its preview dropped")
	eq(#handed(w), n + 1, "nothing else")
end, SIDEBAR)

case("a failed control shows its error on the card; a failed start's Retry is handed over; Set up opens the project in the dashboard", function(w)
	local m = scene(w, "ctl-failed", true, { busy = {}, failed = { [ALPHA] = "roundhouse --pause failed: no loop" }, slots = {} })
	has(textOf(m.node(card(A) .. "/controls/failed")), "roundhouse --pause failed: no loop", "the failure")
	eq(m.node(card(A) .. "/controls/failed").attrs.role, "alert", "announced")
	m.click(card(B) .. "/head/fold")
	m.click(card(B) .. "/controls/buttons/retry-start")
	same(last(handed(w)), { kind = "retry-start", dir = BETA }, "Retry")
end, SIDEBAR)

-- ---- the all-actions

case("Start all, Restart all and Stop all: each disabled saying why when it applies to none; Stop all asks with its choices and counts; the update notice restarts", function(w)
	local m = scene(w, "ctl", true)
	local all = "shell/body/page/all"
	has(textOf(m.node(all)), "Start all Restart all Stop all… Update ready: restart 1 loop gamma Restart", "the all-actions and the notice")
	m.click(all .. "/buttons/start")
	same(last(handed(w)), { kind = "all", act = "start" }, "Start all")
	w.advance(10000)
	m.click(all .. "/buttons/stop")
	has(textOf(m.node(all .. "/confirm")), "Stop 2 loops? 1 session is running across them. Stop now Each exits at once", "Stop all's strip")
	eq(m.focused, all .. "/confirm/actions/stop-now", "Stop now focused")
	m.click(all .. "/confirm/actions/stop")
	same(last(handed(w)), { kind = "all", act = "stop" }, "Let them finish")
	w.advance(10000)
	m.click(all .. "/update/restart")
	same(last(handed(w)), { kind = "all", act = "update" }, "the update's Restart")
	-- nothing stopped: Start all says why and sends nothing
	write(w, "ctl-gone")
	w.advance(2000)
	eq(m.node(all .. "/buttons/start").attrs.title, "No stopped project to start", "why")
	local n = #handed(w)
	eq(m.node(all .. "/buttons/start").attrs.disabled, "true", "disabled")
	m.spec.event({ key = "x", ev = "act", value = `{m.model.rev}\nall\n\nstart` }, w.cx)
	eq(#handed(w), n, "nothing sent")
	eq(last(w.toasts).text, "Nothing listed takes that now", "refused")
end, SIDEBAR)

case("an all-action's failures show by project until Dismiss, which sends nothing", function(w)
	local m = scene(w, "ctl", true, { busy = {}, failed = {}, slots = {}, all = { label = "Restart all", failed = { { dir = GAMMA, text = "roundhouse --stop --now timed out after 15 s" } } } })
	local f = "shell/body/page/all/failed"
	has(textOf(m.node(f)), "Restart all: 1 project didn't gamma: roundhouse --stop --now timed out after 15 s Dismiss", "listed")
	m.click(f .. "/dismiss")
	eq(m.node(f), nil, "dismissed")
	eq(#w.events, 0, "nothing sent")
end, SIDEBAR)

-- ---- removed projects, and what the window half refuses

case("a project removed while its Start panel is open closes it; a request naming it is refused; a malformed one does nothing", function(w)
	local m = scene(w, "ctl", true)
	m.click(card(B) .. "/head/fold")
	m.click(card(B) .. "/controls/buttons/start")
	write(w, "ctl-gone")
	w.advance(2000)
	eq(m.node(card(B)), nil, "its card gone")
	local n = #handed(w)
	m.spec.event({ key = "x", ev = "act", value = `{m.model.rev}\nstart\n{BETA}\n2` }, w.cx)
	eq(last(w.toasts).text, "That project is no longer listed", "refused")
	for _, v in { `{m.model.rev}\nctl\n{ALPHA}\nrm -rf /`, `{m.model.rev}\nstart\n{ALPHA}\nlots`, `{m.model.rev}\nslots\n{ALPHA}\n0`, `{m.model.rev}\nrun\n{ALPHA}\nx`, "nope" } do
		m.spec.event({ key = "x", ev = "act", value = v }, w.cx)
	end
	eq(#handed(w), n, "nothing handed")
end, SIDEBAR)

-- ---- roundhouse's side: the dashboard runs what the preview asks

-- roundhouse's host half with alpha, beta and gamma listed, its watcher's first answer `fixture`, and a block open in pane 5
local function host(w: any, fixture: string): (any, any)
	w.respond(function(call)
		return if table.find(call.argv, "supervise") then { status = 0, stdout = '{"projects":[]}' } else nil
	end)
	w.kv.set("projects", { { path = ALPHA, slots = 2, run = true }, { path = BETA, slots = 3 }, { path = GAMMA, slots = 1, run = true } })
	w.load("host")
	local b = w.open(5)
	w.flush()
	local watcher = w.children[1]
	w.say(watcher, FIXTURES[fixture])
	return watcher, b
end

local function ask(b: any, req: any)
	b.event({ ev = "action", act = "shell", value = encode(req) })
end

local function entry(w: any, dir: string): any
	for _, p in decode(w.store.projects) do
		if p.path == dir then
			return p
		end
	end
	return nil
end

local function work(w: any): any
	return decode(w.files[FILE]).work
end

case("the dashboard runs a control the preview asks for as its own button does, with no modal: busy in the file while it runs, its failure after", function(w)
	local _, b = host(w, "ctl")
	ask(b, { kind = "ctl", dir = ALPHA, act = "pause" })
	local runs = w.callsWith("--pause")
	eq(#runs, 1, "Pause ran")
	eq(runs[1].cwd, ALPHA, "in the project")
	eq(work(w).busy[ALPHA], "pause", "busy in the file")
	ask(b, { kind = "ctl", dir = ALPHA, act = "pause" })
	eq(#w.callsWith("--pause"), 1, "one at a time")
	w.reply(runs[1], { status = 1, stderr = "no loop here\n" })
	w.flush()
	eq(work(w).busy[ALPHA], nil, "not busy once it ended")
	has(work(w).failed[ALPHA], "no loop here", "its failure")
	ask(b, { kind = "ctl", dir = ALPHA, act = "stop-now" })
	eq(b.state.confirm, nil, "no modal: the preview asked")
	local stop = w.callsWith("--stop")[1]
	same({ table.unpack(stop.argv, 3) }, { "--stop", "--now" }, "Stop now")
	w.reply(stop, { status = 0 })
	w.flush()
	eq(entry(w, ALPHA).run, nil, "not started again (its mark cleared)")
	ask(b, { kind = "ctl", dir = BETA, act = "pause" })
	eq(last(w.toasts).text, "That loop no longer offers it", "a stopped loop has no Pause")
	ask(b, { kind = "ctl", dir = ALPHA, act = "stop" })
	same({ table.unpack(w.callsWith("--stop")[2].argv, 3) }, { "--stop" }, "Let them finish")
	w.reply(w.callsWith("--stop")[2], { status = 0 })
	w.flush()
end)

case("Restart keeps the loop running with its slots and session; Start keeps the count asked; Apply runs --slots", function(w)
	local _, b = host(w, "ctl")
	ask(b, { kind = "ctl", dir = ALPHA, act = "restart" })
	local r = w.callsWith("--stop")[1]
	w.reply(r, { status = 0 })
	w.flush()
	local e = entry(w, ALPHA)
	same({ e.run, e.slots, e.session, e.restart }, { true, 2, "rh-alpha", 4242 }, "kept running, waiting for 4242 to go")
	ask(b, { kind = "start", dir = BETA, slots = 4 })
	same({ entry(w, BETA).run, entry(w, BETA).slots }, { true, 4 }, "beta kept running at 4")
	ask(b, { kind = "start", dir = ALPHA, slots = 2 })
	eq(last(w.toasts).text, "That loop no longer offers it", "a running loop has no Start")
	ask(b, { kind = "slots", dir = ALPHA, slots = 5 })
	same({ table.unpack(w.callsWith("--slots")[1].argv, 3) }, { "--slots", "5" }, "--slots 5")
	eq(work(w).busy[ALPHA], "slots", "busy")
	w.reply(w.callsWith("--slots")[1], { status = 0 })
	w.flush()
	eq(work(w).busy[ALPHA], nil, "not once it ended")
end)

case("Start all and Stop all from the preview run each project's own action; one that fails is listed by project in the file", function(w)
	local _, b = host(w, "ctl")
	ask(b, { kind = "all", act = "start" })
	eq(entry(w, BETA).run, true, "beta started at its kept slots")
	eq(entry(w, BETA).slots, 3, "its kept slots")
	ask(b, { kind = "all", act = "stop-now" })
	local stops = w.callsWith("--stop")
	eq(#stops, 2, "alpha's and gamma's")
	w.reply(stops[1], { status = 0 })
	w.reply(stops[2], { status = 1, stderr = "gamma's lock is held\n" })
	w.flush()
	local all = work(w).all
	eq(all.label, "Stop all", "the action")
	eq(#all.failed, 1, "one failed")
	has(all.failed[1].text, "gamma's lock is held", "why")
end)

case("the preview's ask runs a dry run at its count, read-only, written to the file; its key or count changing runs it again; none drops it", function(w)
	local _, b = host(w, "ctl")
	ask(b, { kind = "preview", dir = BETA, slots = 3 })
	local dry = w.callsWith("--dry-run")
	eq(#dry, 1, "one dry run")
	same({ table.unpack(dry[1].argv, 3) }, { "--dry-run", "--json", "--slots", "3" }, "at the count asked")
	eq(dry[1].cwd, BETA, "in the project")
	eq(work(w).preview.busy, true, "working")
	ask(b, { kind = "preview", dir = BETA, slots = 3 })
	eq(#w.callsWith("--dry-run"), 1, "the same ask runs nothing more")
	w.reply(dry[1], { status = 0, stdout = encode({ slots = 3, paused = false, inUse = {}, launch = { { role = "generator", id = "b1", title = "Build it" } }, skipped = {} }) })
	w.flush()
	same(work(w).preview.plan.launch, { { role = "generator", id = "b1", title = "Build it" } }, "its answer in the file")
	ask(b, { kind = "preview", dir = BETA, slots = 4 })
	eq(#w.callsWith("--dry-run"), 2, "another count")
	w.reply(w.callsWith("--dry-run")[2], { status = 0, stdout = encode({ slots = 4, paused = false, inUse = {}, launch = {}, skipped = {} }) })
	w.flush()
	eq(work(w).preview.plan.slots, 4, "the new count's")
	ask(b, { kind = "preview" })
	eq(work(w).preview, nil, "dropped")
	for _, c in w.calls do
		yes(table.find(c.argv, "--dry-run") or table.find(c.argv, "supervise"), "only dry runs: " .. table.concat(c.argv, " "))
	end
end)

case("a running loop's preview follows it: an answer whose loop changed (its slots, Pause, its sessions) runs it again; one that didn't runs nothing", function(w)
	local watcher, b = host(w, "ctl")
	ask(b, { kind = "preview", dir = ALPHA, slots = 2 })
	eq(#w.callsWith("--dry-run"), 1, "one dry run")
	w.say(watcher, FIXTURES.ctl)
	eq(#w.callsWith("--dry-run"), 1, "the same loop: nothing more")
	w.say(watcher, FIXTURES["ctl-slots-3"])
	eq(#w.callsWith("--dry-run"), 2, "its loop changed: again")
	same({ table.unpack(w.callsWith("--dry-run")[2].argv, 3) }, { "--dry-run", "--json", "--slots", "2" }, "at the panel's count")
	for _, c in w.callsWith("--dry-run") do
		w.reply(c, { status = 0, stdout = encode({ slots = 2, paused = false, inUse = {}, launch = {}, skipped = {} }) })
	end
	w.flush()
end)

case("the dashboard opened with the preview's request runs it once its answer is in", function(w)
	w.kv.set("projects", { { path = ALPHA }, { path = BETA }, { path = GAMMA } })
	w.load("host")
	local b = w.open(5, { "shell", encode({ kind = "ctl", dir = ALPHA, act = "pause" }) })
	w.flush()
	eq(#w.callsWith("--pause"), 0, "nothing before the answer")
	w.say(w.children[1], FIXTURES.ctl)
	eq(#w.callsWith("--pause"), 1, "Pause ran")
	w.reply(w.callsWith("--pause")[1], { status = 0 })
	w.flush()
	yes(b.state, "the block")
end)

case("what the window half hands over is what the dashboard runs", function(w)
	local side = fake.world(fake.sources.packages[SIDEBAR])
	local m = scene(side, "ctl", true)
	m.click(card(A) .. "/controls/buttons/pause")
	local _, b = host(w, "ctl")
	b.event(side.events[1].ev)
	eq(#w.callsWith("--pause"), 1, "Pause ran")
	w.reply(w.callsWith("--pause")[1], { status = 0 })
	w.flush()
end)
