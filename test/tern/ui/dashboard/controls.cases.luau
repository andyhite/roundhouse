--!strict
-- The Dashboard's controls (tern/ui/dashboard/main.luau's quick buttons, anchored Manage and All loops menus and their
-- dialogs; tern/host/dashboard.luau checking each request against the answer as it is now, tern/host/shell.luau running
-- it) on the fake SDK, in one world: a press in the block's pane (b.mount) leads to the command the host runs, and what
-- the host says of it comes back drawn. The menus' rows per loop state; Escape and a pick giving focus back; a control
-- busy while it runs and refused twice; Stop's Drain and Stop now; Restart; Start's dialog and its read-only dry run; a
-- running loop's Project settings… dialog (Display name, Checkout path, Regular slots: one Save, its refusals, a shrink with work in flight); a failed control and a failed start's Retry; All loops' counts, its dialogs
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

-- The Project settings dialog's form, the proj requests the UI sent (decoded), and opening dir's dialog from its menu.
local F = DLG .. "/form"
local function projs(m: any): { any }
	local out = {}
	for _, s in m.sent do
		if s.ev == "proj" then
			table.insert(out, decode(s.value))
		end
	end
	return out
end
local function openEdit(m: any, dir: string)
	m.click(menuOf(dir))
	m.pick(menuOf(dir), "edit")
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
	same(rows(m, menuOf(ALPHA)), { "pause Pause", "restart Restart…", "stop Stop…", "-", "open-project Open Project", "edit Project settings…", "-",
		"move-up Move up (disabled)", "move-down Move down", "-", "remove Remove…" }, "alpha's: first, so no Move up; no source, so no Sync now")
	eq(m.node(menuOf(ALPHA)).attrs["aria-expanded"], "true", "said open")
	m.pick(menuOf(ALPHA), "")
	eq(m.focused, menuOf(ALPHA), "a cancel gives focus back")
	eq(m.node(menuOf(ALPHA)).attrs["aria-expanded"], "false", "closed")
	eq(textOf(m.node(row(BETA) .. "/acts/ctl/quick")), "Start", "stopped: Start beside it")
	m.click(menuOf(BETA))
	same(rows(m, menuOf(BETA)), { "open-project Open Project", "edit Project settings…", "-", "move-up Move up", "move-down Move down", "-", "remove Remove…" }, "beta's menu: no second Start")
	m.pick(menuOf(BETA), "open-project")
	eq(last(m.sent).ev, "open", "Open Project")
	eq(last(m.sent).value, `{m.model.rev}\nproject\n{BETA}`, "on beta")
	m.click(menuOf(GAMMA))
	same(rows(m, menuOf(GAMMA)), { "pause Pause", "restart Restart…", "stop Stop…", "-", "open-project Open Project", "edit Project settings…", "-", "move-up Move up", "move-down Move down (disabled)", "-", "remove Remove…" }, "gamma's: last")
	m.pick(menuOf(GAMMA), "")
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

case("Start on a loop running Runs alone detaches it first, then starts the project's loop after it to adopt them", function(w)
	local m = host(w, "ctl-runs")
	eq(textOf(m.node(row(BETA) .. "/acts/ctl/quick")), "Start", "stopped as far as its scheduling goes: Start")
	m.click(row(BETA) .. "/acts/ctl/quick")
	m.click(DLG .. "/actions/go")
	local stops = w.callsWith("--stop")
	eq(#stops, 1, "the Runs-only loop is detached first")
	same(args(stops[1]), { "--stop", "--now" }, "detached, not drained: its sessions and Runs go on")
	eq(stops[1].cwd, BETA, "in beta")
	eq(entry(w, BETA).run, nil, "nothing kept running before it went")
	w.reply(stops[1], { status = 0 })
	w.flush()
	same({ entry(w, BETA).run, entry(w, BETA).slots, entry(w, BETA).restart }, { true, 3, 5151 }, "then kept running at its slots, after pid 5151 goes")
	settle(w)
end)

case("Project settings…: the dialog opens on the project's own values; Cancel and Escape send nothing and give focus back to Manage", function(w)
	local m, _, watcher = host(w, "ctl")
	m.focus(menuOf(ALPHA))
	openEdit(m, ALPHA)
	has(textOf(m.node(DLG .. "/title")), "alpha · Project settings", "its title")
	eq(m.node(F .. "/name/input").value, "", "no display name set: blank")
	eq(m.node(F .. "/name/input").attrs.placeholder, "alpha", "the folder's name stands in")
	eq(m.node(F .. "/path/input").value, "/r/alpha", "its checkout")
	eq(textOf(m.node(F .. "/stepper/value")), "2", "a running loop's slots")
	has(textOf(m.node(DLG)), "The slot limit persists across restarts. Reducing it lets active sessions finish.", "the note")
	has(textOf(m.node(F .. "/more")), "More settings", "its link")
	eq(m.focused, F .. "/name/input", "focus on the first field")
	local calls = #w.calls
	m.type(F .. "/name/input", "Typed")
	w.say(watcher, FIXTURES.ctl)
	eq(m.node(F .. "/name/input").value, "Typed", "a draft outlives a model update")
	m.click(DLG .. "/actions/cancel")
	eq(m.node(DLG), nil, "Cancel closes")
	eq(m.focused, menuOf(ALPHA), "focus back on Manage")
	openEdit(m, ALPHA)
	eq(m.node(F .. "/name/input").value, "", "its draft went with it")
	m.focus(F .. "/path/input")
	yes(m.press("escape"), "Escape taken")
	eq(m.node(DLG), nil, "Escape closes")
	eq(m.focused, menuOf(ALPHA), "focus back on Manage")
	eq(#projs(m), 0, "nothing sent")
	eq(#w.calls, calls, "nothing run")
	settle(w)
end)

case("Project settings: Save with only a name renames the project and changes nothing else; a blank name is the folder's again; nothing changed just closes", function(w)
	local m = host(w, "ctl")
	openEdit(m, ALPHA)
	m.click(DLG .. "/actions/go")
	eq(#projs(m), 0, "nothing changed: nothing sent")
	eq(m.node(DLG), nil, "it closed")
	openEdit(m, ALPHA)
	m.type(F .. "/name/input", "  Alpha Two ")
	m.click(DLG .. "/actions/go")
	same(projs(m)[1], { op = "edit", dir = ALPHA, name = "Alpha Two" }, "only the name, trimmed")
	local e = entry(w, ALPHA)
	same({ e.path, e.name, e.slots, e.run }, { ALPHA, "Alpha Two", 2, true }, "its entry: the name, the rest as it was")
	eq(m.node(DLG), nil, "closed on success")
	eq(#w.callsWith("check-move"), 0, "no path to check")
	eq(#w.callsWith("--slots"), 0, "no loop told")
	openEdit(m, ALPHA)
	eq(m.node(F .. "/name/input").value, "Alpha Two", "the name it has")
	m.type(F .. "/name/input", "")
	m.click(DLG .. "/actions/go")
	eq(entry(w, ALPHA).name, nil, "cleared: the folder's name again")
	m.click(menuOf(ALPHA))
	m.pick(menuOf(ALPHA), "edit")
	m.type(F .. "/name/input", string.rep("n", 201))
	m.click(DLG .. "/actions/go")
	has(textOf(m.node(F .. "/name")), "A name is at most 200 bytes", "too long, in place")
	eq(m.focused, F .. "/name/input", "focused")
	eq(#projs(m), 2, "nothing more sent")
	settle(w)
end)

case("Project settings: slots on a stopped loop go to its entry, no process runs; the stepper stops at 1", function(w)
	local m = host(w, "ctl")
	openEdit(m, BETA)
	eq(textOf(m.node(F .. "/stepper/value")), "3", "the slots a start keeps")
	m.click(F .. "/stepper/dec")
	m.click(F .. "/stepper/dec")
	eq(m.node(F .. "/stepper/dec").attrs.disabled, "true", "− stops at 1")
	m.click(F .. "/stepper/inc")
	m.click(DLG .. "/actions/go")
	same(projs(m)[1], { op = "edit", dir = BETA, slots = 2 }, "only the slots")
	eq(entry(w, BETA).slots, 2, "stored")
	eq(entry(w, BETA).run, nil, "not started")
	eq(#w.callsWith("--slots"), 0, "no loop to tell")
	eq(m.node(DLG), nil, "closed")
	settle(w)
end)

case("Project settings: shrinking a running loop's slots with a session in flight runs roundhouse --slots and stops nothing", function(w)
	local m, _, watcher = host(w, "ctl")
	yes(m.node(`shell/desk/loops/table/{fake.kitPart(ALPHA)}/flight`), "a session is in flight")
	openEdit(m, ALPHA)
	m.click(F .. "/stepper/dec")
	m.click(DLG .. "/actions/go")
	local slots = w.callsWith("--slots")
	eq(#slots, 1, "one command")
	same(args(slots[1]), { "--slots", "1" }, "the new count")
	eq(slots[1].cwd, ALPHA, "in the project")
	eq(#w.callsWith("--stop"), 0, "no stop")
	eq(#w.callsWith("--pause"), 0, "no pause")
	eq(entry(w, ALPHA).slots, 2, "the entry follows once the loop runs it")
	eq(m.node(DLG), nil, "closed")
	w.reply(slots[1], { status = 0 })
	w.say(watcher, FIXTURES["ctl-slots-3"])
	settle(w)
end)

case("Project settings: a new checkout is checked by projects check-move first; once it passes only the entry's path changes, and the old snapshot is forgotten", function(w)
	local m = host(w, "ctl")
	local before = w.store.projects
	local pane = w.open(6, { "open", BETA }, nil, "project")
	w.flush()
	eq(pane.mount.model.dir, BETA, "a Project block on beta")
	openEdit(m, BETA)
	m.type(F .. "/path/input", " ~/src/beta-new ")
	m.click(DLG .. "/actions/go")
	same(projs(m)[1], { op = "edit", dir = BETA, path = "~/src/beta-new" }, "only the path")
	local c = w.callsWith("check-move")[1]
	same(args(c), { "projects", "check-move", BETA, "~/src/beta-new", "--listed", ALPHA, "--listed", BETA, "--listed", GAMMA }, "check-move, with what's listed")
	eq(m.node(DLG .. "/actions/go").attrs["aria-busy"], "true", "Save is busy")
	eq(w.store.projects, before, "nothing written before it passed")
	w.reply(c, { status = 0, stdout = encode({ path = "/home/x/src/beta-new", name = "beta-new", kata = "beta", same = false }) })
	w.flush()
	local paths = {}
	for _, p in decode(w.store.projects) do
		table.insert(paths, p.path)
	end
	same(paths, { ALPHA, "/home/x/src/beta-new", GAMMA }, "beta's entry, in its place, at the new path")
	local e = entry(w, "/home/x/src/beta-new")
	same({ e.slots, e.name, e.run }, { 3, nil, nil }, "its slots kept, nothing else made up")
	same(args(w.callsWith("--forget")[1]), { "tower", "--forget", BETA }, "the old snapshot forgotten")
	eq(m.node(DLG), nil, "closed")
	eq(pane.mount.model.dir, "/home/x/src/beta-new", "the Project block that showed beta follows it to its new checkout")
	settle(w)
end)

case("Project settings: a path relocate refuses saves nothing and shows its reason under Checkout path; a running loop's checkout isn't offered to change", function(w)
	local m, b = host(w, "ctl")
	local before = w.store.projects
	openEdit(m, BETA)
	m.type(F .. "/name/input", "Beta Two")
	m.type(F .. "/path/input", "/nowhere")
	m.click(DLG .. "/actions/go")
	local c = w.callsWith("check-move")[1]
	w.reply(c, { status = 1, stdout = encode({ error = "/nowhere is no repo's checkout: give its main checkout.", field = "path" }) })
	w.flush()
	eq(w.store.projects, before, "kv byte-identical: not even the name saved")
	has(textOf(m.node(F .. "/path")), "/nowhere is no repo's checkout: give its main checkout.", "under Checkout path")
	eq(m.node(F .. "/path/error").attrs.role, "alert", "announced")
	eq(m.focused, F .. "/path/input", "focused")
	eq(m.node(F .. "/path/input").value, "/nowhere", "kept, to fix")
	eq(m.node(F .. "/name/input").value, "Beta Two", "so is the name")
	eq(m.node(DLG .. "/actions/go").attrs["aria-busy"], nil, "Save is free again")
	m.click(DLG .. "/actions/cancel")
	-- a running loop: refused in place before anything is sent, and by the host whatever sends it
	openEdit(m, ALPHA)
	m.type(F .. "/path/input", "/r/elsewhere")
	m.click(DLG .. "/actions/go")
	has(textOf(m.node(F .. "/path")), "Stop its loop first", "said in place")
	eq(m.focused, F .. "/path/input", "focused")
	eq(#w.callsWith("check-move"), 1, "check-move ran only for beta")
	b.event({ ev = "proj", value = encode({ op = "edit", dir = ALPHA, path = "/r/elsewhere" }) })
	local e = m.model.work.edits[ALPHA]
	same({ e.field, string.find(e.error, "Stop its loop first", 1, true) ~= nil }, { "path", true }, "the host says it too")
	eq(#w.callsWith("check-move"), 1, "and runs nothing")
	eq(w.store.projects, before, "kv untouched")
	settle(w)
end)

case("Project settings: a Start that lands while relocate runs refuses the new path and saves nothing", function(w)
	local m = host(w, "ctl")
	openEdit(m, BETA)
	m.type(F .. "/path/input", "/src/b2")
	m.click(DLG .. "/actions/go")
	local c = w.callsWith("check-move")[1]
	local list = decode(w.store.projects)
	for _, p in list do
		if p.path == BETA then
			p.run = true -- Start pressed meanwhile
		end
	end
	w.kv.set("projects", list)
	local before = w.store.projects
	w.reply(c, { status = 0, stdout = encode({ path = "/src/b2", name = "b2", kata = "beta", same = false }) })
	w.flush()
	eq(w.store.projects, before, "nothing saved")
	has(textOf(m.node(F .. "/path")), "Stop its loop first", "said under Checkout path")
	settle(w)
end)

case("Project settings: a checkout another add or move listed while relocate ran is refused at the write; the draft stays to fix", function(w)
	local m = host(w, "ctl")
	openEdit(m, BETA)
	m.type(F .. "/name/input", "Beta Two")
	m.type(F .. "/path/input", "/src/b2")
	m.click(DLG .. "/actions/go")
	local c = w.callsWith("check-move")[1]
	local list = decode(w.store.projects)
	table.insert(list, { path = "/src/b2" }) -- an add (or another project's move) to the same checkout, meanwhile
	w.kv.set("projects", list)
	local before = w.store.projects
	w.reply(c, { status = 0, stdout = encode({ path = "/src/b2", name = "b2", kata = "beta", same = false }) })
	w.flush()
	eq(w.store.projects, before, "nothing saved: not the path, not the name")
	has(textOf(m.node(F .. "/path")), "/src/b2 is already in the list", "said under Checkout path")
	eq(m.node(F .. "/path/input").value, "/src/b2", "the path kept, to fix")
	eq(m.node(F .. "/name/input").value, "Beta Two", "so is the name")
	eq(#w.callsWith("--forget"), 0, "nothing forgotten")
	settle(w)
end)

case("Project settings: a moved project's Project block is published at its new checkout, a same-named one's stays, and a reload keeps it", function(w)
	local m = host(w, "ctl")
	local list = decode(w.store.projects)
	list[3].name = "beta" -- gamma shows as beta too
	w.kv.set("projects", list)
	w.open(6, { "open", BETA }, nil, "project")
	w.open(7, { "open", GAMMA }, nil, "project")
	w.flush()
	openEdit(m, BETA)
	m.type(F .. "/path/input", "/src/b2")
	m.click(DLG .. "/actions/go")
	w.reply(w.callsWith("check-move")[1], { status = 0, stdout = encode({ path = "/src/b2", name = "b2", kata = "beta", same = false }) })
	w.flush()
	local function views(): any
		local v = decode(w.store.views)
		return { v["6"] and v["6"].dir, v["7"] and v["7"].dir }
	end
	same(views(), { "/src/b2", GAMMA }, "Open Dojo finds beta at its new checkout, none at the old; gamma's untouched")
	local saved = w.blocks[6].saved
	w.close(6)
	same(views(), { nil, GAMMA }, "closed: gone")
	local again = w.open(6, { "open", BETA }, saved, "project")
	w.flush()
	eq(again.mount.model.dir, "/src/b2", "reopened on the new checkout")
	same(views(), { "/src/b2", GAMMA }, "and published there")
	eq(entry(w, GAMMA).name, "beta", "gamma's entry as it was")
	settle(w)
end)

case("Project settings: a project gone while its dialog is open closes it, saying so; a save that was sent for a stale project is refused", function(w)
	local m, b, watcher = host(w, "ctl")
	openEdit(m, BETA)
	m.type(F .. "/name/input", "Typed")
	w.say(watcher, FIXTURES["ctl-gone"])
	eq(m.node(DLG), nil, "closed")
	has(textOf(m.node("shell/desk/loops/note")), "beta isn't listed now: its dialog closed.", "said")
	local sent = #projs(m)
	b.event({ ev = "proj", value = encode({ op = "edit", dir = BETA, name = "Late" }) })
	eq(last(w.toasts).text, "That project is no longer listed", "the host refuses it")
	eq(#projs(m), sent, "nothing sent from the dialog")
	for _, p in decode(w.store.projects) do
		eq(p.name, nil, "no name written")
	end
	settle(w)
end)

case("Project settings: the host checks a save's fields: none, a long name, an empty path, slots out of range or not whole", function(w)
	local m, b = host(w, "ctl")
	local function refused(body: any, why: string)
		local n = #w.calls
		body.op, body.dir = "edit", BETA
		b.event({ ev = "proj", value = encode(body) })
		eq(last(w.toasts).text, why, why)
		eq(#w.calls, n, "nothing ran")
	end
	refused({}, "Nothing to change")
	refused({ name = string.rep("n", 201) }, "A name is at most 200 bytes")
	refused({ path = "  " }, "Type the path of the project's checkout")
	refused({ slots = 0 }, "Slots are a whole number from 1 to 999")
	refused({ slots = 1000 }, "Slots are a whole number from 1 to 999")
	refused({ slots = 1.5 }, "Slots are a whole number from 1 to 999")
	eq(entry(w, BETA).slots, 3, "beta's slots as they were")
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
