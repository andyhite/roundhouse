--!strict
-- The settings cases on the fake SDK: the rail's Settings, the dropdown's and the palette command open a `prefs` page in
-- the block's layer, a modal over the frame (Close, a press on its backdrop and Esc close it); its pages and rows are settingsView's (fixture
-- cases-settings.fixtures.js: ralpha runs and sets push false and limits.infra 4, rbeta sets only its check, rcarol isn't
-- set up, the user config sets limits.rounds 5), each control's event runs its `roundhouse config` command, a refusal
-- shows on its row, a running project's Restart restarts it, and typing searches every page. The tower answer is
-- settingsTower (ralpha's loop runs, with a Restart). Every case name starts with "settings:".
local fake, FIXTURES = ...
local case, eq, same, yes, has = fake.case, fake.eq, fake.same, fake.yes, fake.has
local find = fake.find

local ALPHA, BETA, CAROL = "/r/ralpha", "/r/rbeta", "/r/rcarol"
local SETTINGS = "layer.prefs"

-- The host half with the three projects listed, a block open in pane 5 and the tower drawn. `config view` answers
-- FIXTURES[first] throughout when given, else FIXTURES.settings until a write succeeds, then FIXTURES.settingsAfter;
-- `config set`/`unset` answer refuse(call)'s reply, else success; anything else (a preview, a loop control) succeeds.
local function scene(w: any, refuse: ((any) -> any?)?, first: string?): any
	local wrote = false
	w.respond(function(call)
		if table.find(call.argv, "--dry-run") then
			return { status = 1, stdout = '{"error":"no preview here"}' }
		elseif table.find(call.argv, "view") then
			return { stdout = if first then FIXTURES[first] elseif wrote then FIXTURES.settingsAfter else FIXTURES.settings }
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
	return b
end

local function prefs(b: any): any?
	local layer = b.view().layer
	return layer and find(layer, "prefs", "prefs")
end

local function open(b: any, w: any): any
	b.press("main", "settings")
	w.flush()
	local p = prefs(b)
	yes(p, "the settings page")
	return p :: any
end

-- The rows drawn now, by id.
local function rows(b: any): { [string]: any }
	local out = {}
	for _, s in (prefs(b) :: any).p.sections do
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

local function page(b: any, id: string)
	b.event({ ev = "action", id = SETTINGS, act = "page", value = id })
end

case("settings: the rail's Settings opens the prefs page in the layer over the frame, which stays drawn; Close, a press on its backdrop and Esc close it, leaving the page as it was", function(w)
	local b = scene(w)
	b.event({ ev = "select", id = "main.frame.rail.projects", item = "main.frame.rail.projects." .. ALPHA })
	local mainBefore = b.text("main")
	local p = open(b, w)
	local v = b.view()
	yes(find(v.main, "split", "frame"), "the frame stays drawn behind it")
	yes(find(v.main, "col", "rail"), "the rail too")
	yes(v.dock, "and the status bar")
	same({ #v.layer.c, v.layer.c[1].k }, { 1, "prefs" }, "the layer holds only the settings")
	eq(find(v.main, "prefs", "prefs"), nil, "nothing of it in main")
	eq(b.text("main"), mainBefore, "the page behind as it was")
	eq(args(configCalls(w, "view")[1]), `config view {ALPHA} {BETA} {CAROL}`, "it reads every listed project")
	eq(p.p.page, "global", "Global first")
	-- the tower's polls still reach the page behind
	local polls = #w.children
	w.say(w.children[1], FIXTURES.settingsTower)
	yes(find(b.view().main, "split", "frame") and polls == #w.children, "still drawn after a poll")
	b.event({ ev = "action", id = SETTINGS, act = "close" })
	eq(prefs(b), nil, "Close closes it")
	eq(b.view().layer, nil, "nothing left in the layer")
	eq(b.state.scope, ALPHA, "on ralpha's page, as before")
	eq(b.text("main"), mainBefore, "the page unchanged")
	open(b, w)
	b.key("escape")
	eq(prefs(b), nil, "Esc closes it")
	eq(b.state.scope, ALPHA, "ralpha's page again")
end)

case("settings: a press on the backdrop (Tern sends prefs' plain close, as Close does) closes an edit or an open menu first, then the settings", function(w)
	local b = scene(w)
	open(b, w)
	page(b, ALPHA)
	b.event({ ev = "activate", id = SETTINGS, item = "notify@" .. ALPHA })
	b.key("x", "x")
	b.event({ ev = "action", id = SETTINGS, act = "close" })
	same({ prefs(b) ~= nil, (prefs(b) :: any).p.editing, #configCalls(w, "set") }, { true, nil, 0 }, "the text edit closes, nothing sent, the settings stay")
	b.event({ ev = "activate", id = SETTINGS, item = "keepAwake@" .. ALPHA })
	same((prefs(b) :: any).p.editing, { row = "keepAwake@" .. ALPHA }, "a menu open")
	b.event({ ev = "action", id = SETTINGS, act = "close" })
	same({ prefs(b) ~= nil, (prefs(b) :: any).p.editing }, { true, nil }, "the menu closes, the settings stay")
	b.event({ ev = "action", id = SETTINGS, act = "close" })
	eq(prefs(b), nil, "the next press closes the settings")
	eq(b.state.scope, "all", "the page behind as it was")
end)

case("settings: while they show, keys and events reach only them: the page's keys, its rail, palette commands and native edits do nothing, and no sheet, dialog or confirm draws under them", function(w)
	local b = scene(w)
	b.event({ ev = "select", id = "main.frame.rail.projects", item = "main.frame.rail.projects." .. ALPHA })
	local view, sel, rail = b.state.view, b.state.sel, b.state.railFocus
	open(b, w)
	for _, k in { { "]", "]" }, { "[", "[" }, { "/", "/" }, { "s", "s" }, { "p", "p" } } do
		eq(b.key(k[1], k[2]), true, `{k[1]} taken by the settings`)
	end
	b.key("tab")
	b.key("down")
	same({ (prefs(b) :: any).p.query, b.state.view == view, b.state.sel == sel, b.state.filter == nil, b.state.confirm == nil, b.state.railFocus == rail }, { "][/sp", true, true, true, true, true }, "typed into the search; the page's view, selection, filter and controls untouched")
	local calls = #w.calls
	b.event({ ev = "select", id = "main.frame.rail.projects", item = "main.frame.rail.projects." .. BETA })
	b.event({ ev = "action", act = "add-project" })
	b.event({ ev = "action", act = "all", value = "stop" })
	b.event({ ev = "edit", id = "main.frame.page.draft", from = 0, to = 0, text = "hi", cursor = 2, len = 0 })
	b.click("stop=" .. ALPHA)
	same({ b.state.scope, b.state.dialog, b.state.confirm, b.state.adding }, { ALPHA, nil, nil, false }, "nothing behind reacted")
	eq(#w.calls, calls, "and nothing ran")
	same({ #b.view().layer.c, b.view().layer.c[1].k }, { 1, "prefs" }, "the layer still holds only the settings")
	-- a sheet or confirm open before the palette's Settings waits under them, drawn again once they close
	b.key("escape")
	b.key("escape")
	eq(prefs(b), nil, "closed")
	b.key("s", "s")
	yes(b.state.confirm, "Stop's modal, from the page")
	b.event({ ev = "action", act = "settings" })
	w.flush()
	same({ #b.view().layer.c, b.view().layer.c[1].k }, { 1, "prefs" }, "the settings over it, alone")
	b.key("escape")
	yes(b.view().layer and find(b.view().layer, "overlay", "confirm"), "Stop's modal again once they close")
end)

case("settings: the narrow block's dropdown and the palette command open it", function(w)
	local b = scene(w)
	rawset(b.cx, "cols", 100)
	local jump = b.view().main.c[1]
	eq(jump.p.options[#jump.p.options].value, "settings", "the dropdown's last entry")
	b.event({ ev = "change", id = "main.jump", value = "settings" })
	w.flush()
	yes(prefs(b), "the dropdown opens it")
	b.key("escape")
	b.event({ ev = "action", act = "settings" }) -- window.luau's command, in a block open already
	w.flush()
	yes(prefs(b), "the palette's event opens it")
	-- with no block open, the command opens one with { "settings" }
	local b2 = w.open(6, { "settings" })
	w.flush()
	yes(prefs(b2), "a block opened by the command shows it")
	w.load("window")
	local cmd
	for _, c in w.commands do
		if c.id == "settings" then
			cmd = c
		end
	end
	eq(cmd and cmd.title, "Roundhouse: Settings", "the palette command")
end)

case("settings: the nav lists Global then each project under Projects with its changed count; a project not set up is disabled; Global holds only user-config keys", function(w)
	local b = scene(w)
	local p = open(b, w)
	local nav = {}
	for _, pg in p.p.pages do
		table.insert(nav, `{pg.id}|{pg.label}|{pg.group or ""}|{pg.changed or ""}|{pg.disabled or ""}`)
	end
	same(nav, { "global|Global||1|", `{ALPHA}|ralpha|Projects|4|`, `{BETA}|rbeta|Projects|1|`, `{CAROL}|rcarol|Projects||Set up first` }, "the nav")
	local r = rows(b)
	eq(r[`check@global`], nil, "no check on Global: it's project-only")
	eq(r[`shared@global`], nil, "nor shared")
	same({ r[`checks.concurrent@global`].changed, r[`checks.concurrent@global`].defaultLabel }, { false, "Default: 1" }, "checks.* is on Global, unset there")
	same({ r["limits.rounds@global"].changed, r["limits.rounds@global"].control.value, r["limits.rounds@global"].defaultLabel }, { true, 5, "Default: 3" }, "limits.rounds: the user's 5, changed from 3")
	for id in r do
		yes(string.match(id, "@global$") ~= nil, `{id} is Global's`)
	end
	has(p.p.lead, "Running now: ralpha", "Global's lead names the running loop")
	yes(r["restart-all@global"], "Restart all")
end)

case("settings: a project's rows map to controls by schema, with its effective value, a changed dot where its file sets it and the inherited value as defaultLabel", function(w)
	local b = scene(w)
	open(b, w)
	page(b, ALPHA)
	local r = rows(b)
	local function at(key: string): any
		return r[`{key}@{ALPHA}`]
	end
	same({ at("push").control.k, at("push").control.on, at("push").changed, at("push").defaultLabel }, { "switch", false, true, "Default: true" }, "push: a switch, off, set by the project")
	same({ at("publish").control.k, at("publish").control.value, at("publish").changed }, { "choice", "local", false }, "publish: a choice")
	same({ at("limits.rounds").control.k, at("limits.rounds").control.value, at("limits.rounds").changed, at("limits.rounds").defaultLabel }, { "number", 5, false, "Global: 5" }, "limits.rounds: a stepper showing the user's 5")
	same({ at("limits.infra").control.value, at("limits.infra").changed }, { 4, true }, "limits.infra: the project's 4")
	same({ at("notify").control.k, at("notify").control.mono }, { "text", true }, "notify: mono text")
	same({ at("shared").control.k, at("shared").control.value }, { "text", ".env, .envrc" }, "shared: comma-separated text")
	same({ at("check").control.k, at("check").control.value, at("check").changed }, { "text", "bun test", true }, "check")
	same({ at("keepAwake").control.k, at("checks.scope").control.k, at("holdWhenLocked").control.k }, { "choice", "choice", "switch" }, "the rest by schema")
	has((prefs(b) :: any).p.lead, "Running loops read settings when they start", "the restart notice")
	same({ at("restart").control.k, at("restart").control.act }, { "action", "restart" }, "its Restart")
	page(b, BETA)
	eq(rows(b)[`restart@{BETA}`], nil, "a stopped project has no Restart")
	eq((prefs(b) :: any).p.lead, nil, "nor the notice")
end)

case("settings: a switch, a stepper, a choice and a text field each run config set --text in the project's repo, then the rows read again; Reset runs unset", function(w)
	local b = scene(w)
	open(b, w)
	page(b, ALPHA)
	b.event({ ev = "change", id = SETTINGS, item = "push@" .. ALPHA, value = true })
	w.flush()
	local sets = configCalls(w, "set")
	eq(args(sets[1]), "config set --project --text push true", "the switch")
	eq(sets[1].cwd, ALPHA, "in ralpha's repo")
	same({ rows(b)["push@" .. ALPHA].control.on, #configCalls(w, "view") }, { true, 2 }, "the row shows the new value from the next read")
	b.event({ ev = "change", id = SETTINGS, item = "limits.rounds@" .. ALPHA, value = 6 })
	b.event({ ev = "change", id = SETTINGS, item = "publish@" .. ALPHA, value = "pr" })
	w.flush()
	sets = configCalls(w, "set")
	eq(args(sets[2]), "config set --project --text limits.rounds 6", "the stepper")
	eq(args(sets[3]), "config set --project --text publish pr", "the choice")
	-- a text field: a click starts its draft at its value, typing edits it, ↵ commits
	b.event({ ev = "activate", id = SETTINGS, item = "notify@" .. ALPHA })
	same((prefs(b) :: any).p.editing, { row = "notify@" .. ALPHA, draft = "", cursor = 0 }, "editing an empty notify")
	for _, ch in { "s", "a", "y" } do
		b.key(ch, ch)
	end
	b.key("backspace")
	b.key("y", "y")
	eq((prefs(b) :: any).p.editing.draft, "say", "the draft")
	b.key("enter")
	w.flush()
	eq(args(configCalls(w, "set")[4]), "config set --project --text notify say", "↵ commits it")
	eq((prefs(b) :: any).p.editing, nil, "editing ends")
	-- Esc cancels an edit, running nothing
	b.event({ ev = "activate", id = SETTINGS, item = "notify@" .. ALPHA })
	b.key("x", "x")
	b.key("escape")
	same({ #configCalls(w, "set"), (prefs(b) :: any).p.editing }, { 4, nil }, "nothing sent")
	yes(prefs(b), "the page stays")
	-- Reset: unset; on Global, --user in HOME
	b.event({ ev = "change", id = SETTINGS, item = "limits.infra@" .. ALPHA, value = nil })
	b.event({ ev = "change", id = SETTINGS, item = "limits.rounds@global", value = nil })
	w.flush()
	local unsets = configCalls(w, "unset")
	eq(args(unsets[1]), "config unset --project limits.infra", "Reset on a project")
	eq(args(unsets[2]), "config unset --user limits.rounds", "Reset on Global")
	b.event({ ev = "change", id = SETTINGS, item = "limits.rounds@global", value = 4 })
	w.flush()
	eq(args(configCalls(w, "set")[5]), "config set --user --text limits.rounds 4", "Global's rows write the user config")
end)

case("settings: a refused value shows the loop's message on its row and the row keeps the file's value", function(w)
	local why = ".roundhouse.json: check must be a command. Nothing changed."
	local b = scene(w, function(call)
		return if table.find(call.argv, "check") then { status = 1, stderr = why } else nil
	end)
	open(b, w)
	page(b, ALPHA)
	b.event({ ev = "activate", id = SETTINGS, item = "check@" .. ALPHA })
	for _ = 1, 8 do
		b.key("backspace")
	end
	b.key("enter")
	w.flush()
	eq(args(configCalls(w, "set")[1]), "config set --project --text check ", "the blank check sent")
	local row = rows(b)["check@" .. ALPHA]
	same({ row.warning, row.control.value }, { why, "bun test" }, "the refusal on the row, the old value kept")
	b.event({ ev = "change", id = SETTINGS, item = "push@" .. ALPHA, value = true })
	w.flush()
	eq(rows(b)["check@" .. ALPHA].warning, why, "another row's write leaves it")
end)

case("settings: Restart on a running project's page restarts its loop; Restart all on Global restarts the running loops", function(w)
	local b = scene(w)
	open(b, w)
	page(b, ALPHA)
	b.event({ ev = "action", id = SETTINGS, act = "restart", value = "restart@" .. ALPHA })
	w.flush()
	local stops = w.callsWith("--stop")
	eq(#stops, 1, "one stop")
	same({ stops[1].cwd, table.find(stops[1].argv, "--now") ~= nil }, { ALPHA, true }, "ralpha's loop, --stop --now: Restart")
	page(b, "global")
	b.event({ ev = "action", id = SETTINGS, act = "restart-all", value = "restart-all@global" })
	w.flush()
	yes(#w.callsWith("--stop") > 1, "Restart all stops the running loops to restart them")
end)

case("settings: typing searches every page; the matching rows come with their page, and Esc clears the search before it closes", function(w)
	local b = scene(w)
	open(b, w)
	for _, ch in { "r", "o", "u", "n", "d", "s" } do
		b.key(ch, ch)
	end
	local p = prefs(b) :: any
	same({ p.p.query, p.p.cursor }, { "rounds", 6 }, "the search field")
	local found = {}
	for _, s in p.p.sections do
		for _, r in s.rows do
			table.insert(found, `{s.page} {r.id}`)
		end
	end
	same(found, { "global limits.rounds@global", `{ALPHA} limits.rounds@{ALPHA}`, `{BETA} limits.rounds@{BETA}` }, "limits.rounds on each page that has it")
	b.key("backspace")
	eq((prefs(b) :: any).p.query, "round", "⌫ edits it")
	b.key("escape")
	eq((prefs(b) :: any).p.query, "", "Esc clears it")
	eq(#(prefs(b) :: any).p.sections > 1, true, "the page's sections again")
	b.key("escape")
	eq(prefs(b), nil, "then closes the page")
end)

local function found(b: any): { string }
	local out = {}
	for _, s in (prefs(b) :: any).p.sections do
		for _, r in s.rows do
			table.insert(out, r.id)
		end
	end
	return out
end

local function typed(b: any, q: string)
	for i = 1, #q do
		local ch = string.sub(q, i, i)
		b.key(ch, ch)
	end
end

case("settings: rows are named, not keypathed; searching the keypath or the label narrows to the row, and a change on it runs the raw key", function(w)
	local b = scene(w)
	open(b, w)
	page(b, ALPHA)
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
		{ "Local fast-forward", "Pull request", "pr" },
		"option labels, raw values"
	)
	typed(b, "limits.rounds")
	same(found(b), { "limits.rounds@global", `limits.rounds@{ALPHA}`, `limits.rounds@{BETA}` }, "the keypath narrows to the row on each page that has it")
	b.key("escape")
	typed(b, "review rounds")
	same(found(b), { "limits.rounds@global", `limits.rounds@{ALPHA}`, `limits.rounds@{BETA}` }, "so does its label")
	b.key("escape")
	b.event({ ev = "change", id = SETTINGS, item = "limits.rounds@" .. ALPHA, value = 6 })
	b.event({ ev = "change", id = SETTINGS, item = "publish@" .. ALPHA, value = "pr" })
	w.flush()
	local sets = configCalls(w, "set")
	same({ args(sets[1]), args(sets[2]) }, { "config set --project --text limits.rounds 6", "config set --project --text publish pr" }, "the same commands, raw key and value")
end)

-- Types text into text row id: a click, the characters, ↵.
local function fill(b: any, id: string, text: string)
	b.event({ ev = "activate", id = SETTINGS, item = id })
	typed(b, text)
	b.key("enter")
end

case("settings: with no route, Routing holds the judge and three tiers as drafts and Turn on routing, disabled naming the empty ones; once all four are filled it sends one write of the whole route", function(w)
	local b = scene(w)
	open(b, w)
	page(b, ALPHA)
	local function routing(): { string }
		local out = {}
		for _, s in (prefs(b) :: any).p.sections do
			if s.title == "Routing" then
				for _, r in s.rows do
					table.insert(out, r.id)
				end
			end
		end
		return out
	end
	same(routing(), { `route.judge@{ALPHA}`, `route.tiers.light@{ALPHA}`, `route.tiers.standard@{ALPHA}`, `route.tiers.heavy@{ALPHA}`, `route-on@{ALPHA}` }, "the four fields and the action, nothing a lone leaf can't write")
	local on = `route-on@{ALPHA}`
	same({ rows(b)[on].control.k, rows(b)[on].control.act }, { "action", "route-on" }, "Turn on routing")
	eq(rows(b)[on].disabled, "Fill in Routing judge, Light tier model, Standard tier model, Heavy tier model first.", "disabled, naming all four")
	fill(b, `route.judge@{ALPHA}`, "p/judge")
	fill(b, `route.tiers.light@{ALPHA}`, "p/light")
	fill(b, `route.tiers.standard@{ALPHA}`, "p/std")
	w.flush()
	same({ #configCalls(w, "set"), #configCalls(w, "unset") }, { 0, 0 }, "filling a field writes nothing")
	same({ rows(b)[`route.judge@{ALPHA}`].control.value, rows(b)[on].disabled }, { "p/judge", "Fill in Heavy tier model first." }, "the drafts show; one left empty, named")
	b.event({ ev = "action", id = SETTINGS, act = "route-on", value = on })
	w.flush()
	eq(#configCalls(w, "set"), 0, "a press while one is empty sends nothing")
	-- a field edits from its draft
	b.event({ ev = "activate", id = SETTINGS, item = `route.judge@{ALPHA}` })
	same((prefs(b) :: any).p.editing, { row = `route.judge@{ALPHA}`, draft = "p/judge", cursor = 7 }, "editing the judge's draft")
	b.key("escape")
	fill(b, `route.tiers.heavy@{ALPHA}`, "p/heavy")
	eq(rows(b)[on].disabled, nil, "all four filled: enabled")
	b.event({ ev = "action", id = SETTINGS, act = "route-on", value = on })
	w.flush()
	local sets = configCalls(w, "set")
	eq(#sets, 1, "one write")
	eq(args(sets[1]), 'config set --project route {"judge":"p/judge","tiers":{"light":"p/light","standard":"p/std","heavy":"p/heavy"}}', "holding the whole route")
	eq(sets[1].cwd, ALPHA, "in ralpha's repo")
	eq(rows(b)[`route.judge@{ALPHA}`].control.value, "", "the drafts cleared once written")
end)

case("settings: with a route, Not set for the subagent tier sends an unset, roles show their effective auto, and Turn off routing unsets the route", function(w)
	local b = scene(w, nil, "settingsRouted")
	open(b, w)
	page(b, BETA)
	local r = rows(b)
	same({ r[`route.judge@{BETA}`].draft, r[`route.judge@{BETA}`].control.value, r[`route.judge@{BETA}`].changed }, { nil, "j/judge", true }, "each leaf its own row, as the file sets it")
	same({ r[`route.roles.generator@{BETA}`].control.value, r[`route.roles.evaluator@{BETA}`].control.value }, { "auto", "auto" }, "route.roles unset: the effective auto")
	same({ r[`route.subagents@{BETA}`].control.value, r[`route.subagents@{BETA}`].control.options[1].label }, { "light", "Not set" }, "the subagent tier, Not set first")
	eq(r[`route-on@{BETA}`], nil, "no Turn on")
	b.event({ ev = "change", id = SETTINGS, item = `route.subagents@{BETA}`, value = "" })
	w.flush()
	same({ #configCalls(w, "set"), args(configCalls(w, "unset")[1]), configCalls(w, "unset")[1].cwd }, { 0, "config unset --project route.subagents", BETA }, "Not set: an unset, in rbeta's repo")
	same({ r[`route-off@{BETA}`].control.act, r[`route-off@{BETA}`].off }, { "route-off", "unset" }, "Turn off routing")
	b.event({ ev = "action", id = SETTINGS, act = "route-off", value = `route-off@{BETA}` })
	w.flush()
	eq(args(configCalls(w, "unset")[2]), "config unset --project route", "it removes the route")
end)
