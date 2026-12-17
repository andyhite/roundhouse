--!strict
-- The Dashboard's controls (tern/ui/dashboard/main.luau's quick buttons, anchored Manage and All loops menus and their
-- dialogs; tern/host/dashboard.luau checking each request against the answer as it is now, tern/host/shell.luau running
-- it) on the fake SDK, in one world: a press in the block's pane (b.mount) leads to the command the host runs, and what
-- the host says of it comes back drawn. The menus' rows per loop state; Escape and a pick giving focus back; a control
-- busy while it runs and refused twice; Stop's Drain and Stop now; Restart; Start's dialog and its read-only dry run; a
-- running loop's slots on its settings page; a failed control and a failed start's Retry; All loops' counts, its dialogs
-- naming their targets, a project gone while one is open, and per-project outcomes until Dismiss; the update in the foot.
-- FIXTURES `ctl*` are real towerView answers (test/tern/ui/dashboard/controls.fixtures.js).
local fake, FIXTURES = ...
local case, eq, same, yes, has, lacks = fake.case, fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local encode = fake.jsonEncode
local decode = fake.jsonDecode

local ALPHA, BETA, GAMMA = "/r/alpha", "/r/beta", "/r/gamma"
local DLG = "shell/veil/dialog"
local ALL = "shell/head/actions/all"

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

local function row(dir: string): string
	return `shell/desk/loops/table/{fake.kitPart(dir)}/row`
end
local function menuOf(dir: string): string
	return row(dir) .. "/acts/ctl/menu"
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

local function act(b: any, rev: number, kind: string, dir: string, arg: string)
	b.event({ ev = "act", value = `{rev}\n{kind}\n{dir}\n{arg}` })
end

local function plan(slots: number, launch: any, skipped: any): string
	return encode({ slots = slots, paused = false, inUse = {}, launch = launch, skipped = skipped })
end

-- The menu open on key: its rows as "id label [keys] (disabled)".
local function rows(m: any, key: string): { string }
	local out = {}
	for _, r in m.menus[key].rows do
		table.insert(out, if type(r) == "string" then r else `{r.id} {r.label}{if r.keys then " " .. r.keys else ""}{if r.disabled then " (disabled)" else ""}`)
	end
	return out
end

-- ---- the rows' controls and menus

case("each row's menu offers what its loop does now, a quick control beside it when there's one; Escape gives focus back", function(w)
	local m = host(w, "ctl")
	eq(m.node(row(ALPHA) .. "/acts/ctl/quick"), nil, "a running loop: no quick control")
	eq(textOf(m.node(menuOf(ALPHA))), "Manage", "Manage")
	m.focus(menuOf(ALPHA))
	m.click(menuOf(ALPHA))
	same(rows(m, menuOf(ALPHA)), { "pause Pause", "restart Restart…", "stop Stop…", "-", "open-project Open Project", "manage Project settings…" }, "alpha's")
	eq(m.node(menuOf(ALPHA)).attrs["aria-expanded"], "true", "said open")
	m.pick(menuOf(ALPHA), "")
	eq(m.focused, menuOf(ALPHA), "a cancel gives focus back")
	eq(m.node(menuOf(ALPHA)).attrs["aria-expanded"], "false", "closed")
	eq(textOf(m.node(row(BETA) .. "/acts/ctl/quick")), "Start", "stopped: Start beside it")
	m.click(menuOf(BETA))
	same(rows(m, menuOf(BETA)), { "open-project Open Project", "manage Project settings…" }, "beta's menu: no second Start")
	m.pick(menuOf(BETA), "open-project")
	eq(last(m.sent).ev, "open", "Open Project")
	eq(last(m.sent).value, `{m.model.rev}\nproject\n{BETA}`, "on beta")
end)

case("Pause runs at once from the menu; its project reads busy and its controls wait; the same request twice is refused", function(w)
	local m, b = host(w, "ctl")
	m.click(menuOf(ALPHA))
	m.pick(menuOf(ALPHA), "pause")
	local runs = w.callsWith("--pause")
	eq(#runs, 1, "Pause ran")
	eq(runs[1].cwd, ALPHA, "in the project")
	eq(textOf(m.node(menuOf(ALPHA))), "Manage…", "busy")
	m.click(menuOf(ALPHA))
	for _, r in m.menus[menuOf(ALPHA)].rows do
		if type(r) == "table" and r.id == "stop" then
			eq(r.label, "Stop… (a change is running)", "Stop waits")
			eq(r.disabled, true, "disabled")
		end
	end
	m.pick(menuOf(ALPHA), "")
	act(b, m.model.rev, "ctl", ALPHA, "pause")
	eq(#w.callsWith("--pause"), 1, "refused")
	eq(last(w.toasts).text, "That's already on its way", "said")
	w.reply(runs[1], { status = 0 })
	w.flush()
	eq(textOf(m.node(menuOf(ALPHA))), "Manage", "done")
end)

case("Stop asks in a dialog: Drain chosen first, Stop now its other choice; Cancel and Escape run nothing, focus back; each runs its own stop", function(w)
	local m = host(w, "ctl")
	m.focus(menuOf(ALPHA))
	m.click(menuOf(ALPHA))
	m.pick(menuOf(ALPHA), "stop")
	has(textOf(m.node(DLG)), "Stop alpha? 1 session is running: a1 (generator). Drain Stop picking up work. Finish current sessions first. Stop now Detach from active sessions without killing them. Cancel Stop", "the dialog")
	eq(m.node(DLG .. "/choices/stop").attrs["aria-checked"], "true", "Drain chosen")
	eq(m.node(DLG .. "/actions/go").attrs["data-variant"], "danger", "Stop is the danger")
	eq(m.focused, DLG .. "/actions/cancel", "Cancel focused")
	yes(m.press("escape"), "Esc taken")
	eq(m.node(DLG), nil, "closed")
	eq(m.focused, menuOf(ALPHA), "focus back")
	m.click(menuOf(ALPHA))
	m.pick(menuOf(ALPHA), "stop")
	m.click(DLG .. "/actions/cancel")
	eq(#w.callsWith("--stop"), 0, "nothing ran")
	m.click(menuOf(ALPHA))
	m.pick(menuOf(ALPHA), "stop")
	m.click(DLG .. "/actions/go")
	same(args(w.callsWith("--stop")[1]), { "--stop" }, "Drain")
	w.reply(w.callsWith("--stop")[1], { status = 0 })
	w.flush()
	m.click(menuOf(ALPHA))
	m.pick(menuOf(ALPHA), "stop")
	m.click(DLG .. "/choices/stop-now")
	eq(m.node(DLG .. "/choices/stop-now").attrs["aria-checked"], "true", "Stop now chosen")
	m.click(DLG .. "/actions/go")
	same(args(w.callsWith("--stop")[2]), { "--stop", "--now" }, "Stop now")
	settle(w)
	eq(entry(w, ALPHA).run, nil, "not started again")
end)

case("a refresh during Stop: a draining loop offers only Stop now; a loop that stopped closes it, saying so; a stale choice is refused", function(w)
	local m, b, watcher = host(w, "ctl")
	m.click(menuOf(ALPHA))
	m.pick(menuOf(ALPHA), "stop")
	w.say(watcher, FIXTURES["ctl-draining"])
	eq(m.node(DLG .. "/choices/stop"), nil, "Drain gone")
	eq(m.node(DLG .. "/choices/stop-now").attrs["aria-checked"], "true", "Stop now")
	has(textOf(m.node(row(ALPHA))), "Draining", "its loop drains")
	local rev = m.model.rev
	w.say(watcher, FIXTURES["ctl-stopped"])
	eq(m.node(DLG), nil, "closed")
	has(textOf(m.node(`shell/desk/loops/table/{fake.kitPart(ALPHA)}/note`)), "Stop isn't offered now: its loop changed.", "said under its row")
	act(b, rev, "ctl", ALPHA, "stop-now")
	eq(last(w.toasts).text, "That changed before your click", "stale")
	eq(#w.callsWith("--stop"), 0, "nothing ran")
end)

case("Restart asks, then runs the loop's own restart keeping its slots", function(w)
	local m = host(w, "ctl")
	m.click(menuOf(ALPHA))
	m.pick(menuOf(ALPHA), "restart")
	has(textOf(m.node(DLG)), "Restart alpha? Keep the current slots and reconnect to active sessions. Cancel Restart", "asks")
	m.click(DLG .. "/actions/go")
	local r = w.callsWith("--stop")[1]
	w.reply(r, { status = 0 })
	w.flush()
	local e = entry(w, ALPHA)
	same({ e.run, e.slots, e.restart }, { true, 2, 4242 }, "kept running")
	settle(w)
end)

case("Start opens a dialog at the kept slots with its dry run; the stepper asks again; Cancel drops it; Start loop starts at the count", function(w)
	local m = host(w, "ctl")
	m.click(row(BETA) .. "/acts/ctl/quick")
	eq(textOf(m.node(DLG .. "/stepper/value")), "3", "its kept count")
	same(args(w.callsWith("--dry-run")[1]), { "--dry-run", "--json", "--slots", "3" }, "a dry run at it")
	has(textOf(m.node(DLG .. "/preview")), "Working out what it would launch…", "until it answers")
	m.click(DLG .. "/stepper/inc")
	same(args(w.callsWith("--dry-run")[2]), { "--dry-run", "--json", "--slots", "4" }, "asked again at 4")
	w.reply(w.callsWith("--dry-run")[1], { status = 0, stdout = plan(3, {}, {}) })
	w.reply(w.callsWith("--dry-run")[2], { status = 0, stdout = plan(4, { { role = "generator", id = "b1", title = "Build it" } }, { { id = "b2", why = "blocked by b1" } }) })
	w.flush()
	has(textOf(m.node(DLG .. "/preview")), "With 4 slots it would launch now: generator b1 Build it Skipped: b2 blocked by b1", "the preview")
	m.click(DLG .. "/actions/cancel")
	eq(m.node(DLG), nil, "closed")
	eq(m.model.work.preview, nil, "its dry run dropped")
	eq(entry(w, BETA).run, nil, "nothing started")
	m.click(row(BETA) .. "/acts/ctl/quick")
	m.click(DLG .. "/stepper/dec")
	m.click(DLG .. "/stepper/dec")
	eq(m.node(DLG .. "/stepper/dec").attrs.disabled, "true", "− stops at 1")
	m.click(DLG .. "/actions/go")
	same({ entry(w, BETA).run, entry(w, BETA).slots }, { true, 1 }, "started at 1")
	settle(w)
end)

case("Project settings: a running loop's slots with its dry run, Apply only while the count differs, Revert; then its management", function(w)
	local m, _, watcher = host(w, "ctl")
	m.click(menuOf(ALPHA))
	m.pick(menuOf(ALPHA), "manage")
	has(textOf(m.node("shell/page")), "alpha · Project settings", "its page")
	eq(decode(w.store.dashboard).entry, ALPHA, "kept")
	local panel = "shell/page/slots"
	eq(m.node(panel .. "/actions/apply").attrs.title, "The loop already runs 2 slots", "Apply waits for a change")
	m.click(panel .. "/stepper/inc")
	same(args(last(w.callsWith("--dry-run"))), { "--dry-run", "--json", "--slots", "3" }, "the preview at 3")
	m.click(panel .. "/actions/revert")
	eq(textOf(m.node(panel .. "/stepper/value")), "2", "Revert")
	m.click(panel .. "/stepper/inc")
	m.click(panel .. "/actions/apply")
	same(args(last(w.callsWith("--slots"))), { "--slots", "3" }, "Apply")
	w.reply(last(w.callsWith("--slots")), { status = 0 })
	w.say(watcher, FIXTURES["ctl-slots-3"])
	eq(m.node(panel .. "/actions/apply").attrs.title, "The loop already runs 3 slots", "the loop runs it")
	has(textOf(m.node("shell/page")), "Move up Move down Settings Remove…", "its management")
	m.click("shell/page/bar/back")
	yes(m.node(row(ALPHA)) ~= nil, "back to the table")
	eq(m.focused, row(ALPHA) .. "/name/id", "on its row")
	settle(w)
end)

case("a failed control shows under its row; a failed start's Retry starts it again; a starting loop's Cancel unwants it", function(w)
	local m, _, watcher = host(w, "ctl")
	m.click(menuOf(ALPHA))
	m.pick(menuOf(ALPHA), "pause")
	w.reply(w.callsWith("--pause")[1], { status = 1, stderr = "no loop here\n" })
	w.flush()
	local note = `shell/desk/loops/table/{fake.kitPart(ALPHA)}/note`
	has(textOf(m.node(note)), "no loop here", "the failure")
	eq(m.node(note).attrs.role, "alert", "announced")
	w.say(watcher, FIXTURES["ctl-failed"])
	has(textOf(m.node(row(BETA))), "Failed", "its loop failed to start")
	eq(textOf(m.node(row(BETA) .. "/acts/ctl/quick")), "Retry", "Retry")
	m.click(row(BETA) .. "/acts/ctl/quick")
	same({ entry(w, BETA).run, entry(w, BETA).slots }, { true, 3 }, "started at its kept slots")
	w.say(watcher, FIXTURES["ctl-starting"])
	has(textOf(m.node(row(BETA))), "Starting", "starting")
	eq(textOf(m.node(row(BETA) .. "/acts/ctl/quick")), "Cancel", "Cancel")
	m.click(row(BETA) .. "/acts/ctl/quick")
	eq(entry(w, BETA).run, nil, "not wanted any more")
	settle(w)
end)

-- ---- All loops

case("All loops lists its actions with how many each affects; Stop active loops names its targets and runs each one's own stop", function(w)
	local m = host(w, "ctl")
	m.focus(ALL)
	m.click(ALL)
	same(rows(m, ALL), { "all-start Start stopped loops… 1", "all-restart Restart active loops… 2", "-", "all-stop Stop active loops… 2" }, "the counts")
	m.pick(ALL, "")
	eq(m.focused, ALL, "a cancel gives focus back")
	m.click(ALL)
	m.pick(ALL, "all-stop")
	has(textOf(m.node(DLG)), "Stop 2 loops? alpha, gamma Drain", "its targets by name")
	m.click(DLG .. "/actions/go")
	local stops = w.callsWith("--stop")
	eq(#stops, 2, "each one's own")
	same(args(stops[1]), { "--stop" }, "Drain")
	eq(m.focused, ALL, "focus back")
	settle(w)
end)

case("a project removed while a bulk dialog is open is said to be skipped; the others still run, and the outcome lists by project until Dismiss", function(w)
	local m, _, watcher = host(w, "ctl")
	m.click(ALL)
	m.pick(ALL, "all-restart")
	has(textOf(m.node(DLG)), "Restart 2 loops? alpha, gamma", "both")
	w.say(watcher, FIXTURES["ctl-no-gamma"])
	has(textOf(m.node(DLG)), "gamma is no longer listed: it will be skipped.", "said")
	local rev = m.model.rev
	m.click(DLG .. "/actions/go")
	eq(last(m.sent).value, `{rev}\nall\n\nrestart\n{ALPHA}\n{GAMMA}`, "the targets confirmed, never widened")
	local stops = w.callsWith("--stop")
	eq(#stops, 1, "only alpha restarts")
	eq(stops[1].cwd, ALPHA, "alpha")
	w.reply(stops[1], { status = 1, stderr = "alpha's lock is held\n" })
	w.flush()
	local out = "shell/desk/loops/outcome"
	has(textOf(m.node(out)), "alpha: alpha's lock is held", "alpha's failure")
	has(textOf(m.node(out)), "skipped", "gamma skipped")
	local n = #w.calls
	m.click(out .. "/dismiss")
	eq(m.node(out), nil, "dismissed")
	eq(#w.calls, n, "nothing ran")
	settle(w)
end)

case("Update available in the foot names the loops it restarts and restarts them", function(w)
	local m = host(w, "ctl")
	has(textOf(m.node("shell/foot")), "Update available", "offered")
	m.click("shell/foot/update")
	has(textOf(m.node(DLG)), "Update and restart 1 loop? gamma", "its targets")
	m.click(DLG .. "/actions/go")
	eq(#w.callsWith("--stop"), 1, "gamma's restart")
	eq(w.callsWith("--stop")[1].cwd, GAMMA, "gamma")
	settle(w)
end)

case("what the block refuses: a project no longer listed, malformed requests", function(w)
	local m, b, watcher = host(w, "ctl")
	w.say(watcher, FIXTURES["ctl-gone"])
	eq(m.node(row(BETA)), nil, "its row gone")
	local n = #w.calls
	act(b, m.model.rev, "start", BETA, "2")
	eq(last(w.toasts).text, "That project is no longer listed", "refused")
	for _, v in { { "ctl", ALPHA, "rm -rf /" }, { "start", ALPHA, "lots" }, { "slots", ALPHA, "0" }, { "run", ALPHA, "x" } } do
		act(b, m.model.rev, v[1], v[2], v[3])
	end
	b.event({ ev = "act", value = "nope" })
	eq(#w.calls, n, "nothing ran")
	lacks(textOf(m.node("shell")), "beta", "beta nowhere")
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
