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
-- `config set`/`unset` answer refuse(call)'s reply, else success; `task run` waits for the case's reply (w.reply), the
-- next read then FIXTURES.settingsAfter; anything else (a preview, a loop control) succeeds.
local function scene(w: any, refuse: ((any) -> any?)?, first: string?): any
	local wrote = false
	w.respond(function(call)
		if table.find(call.argv, "--dry-run") then
			return { status = 1, stdout = '{"error":"no preview here"}' }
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

case("settings: Models holds a preset row per role, kept on a routed page that hides the role models; a set one shows its name, and typing one writes model.generatorPreset", function(w)
	local b = scene(w, nil, "settingsPresets")
	open(b, w)
	page(b, ALPHA)
	local function ids(dir: string): { string }
		local out = {}
		for _, s in (prefs(b) :: any).p.sections do
			if s.id == `models@{dir}` then
				for _, r in s.rows do
					table.insert(out, (string.gsub(r.id, "@.*", "")))
				end
			end
		end
		return out
	end
	same(ids(ALPHA), { "model.default", "model.generator", "model.evaluator", "model.judge", "model.generatorPreset", "model.evaluatorPreset", "model.judgeType" }, "an unrouted page: the role models, then the presets")
	local gen = rows(b)[`model.generatorPreset@{ALPHA}`]
	same({ gen.label, gen.control.k, gen.control.value, gen.changed }, { "Generator preset", "text", "", false }, "not set")
	has(gen.hint, "not set: omp's default preset", "its hint says what an unset one means")
	page(b, BETA)
	same(ids(BETA), { "model.judge", "model.generatorPreset", "model.evaluatorPreset", "model.judgeType" }, "a routed page keeps the presets: a route picks the model, never the preset")
	local set = rows(b)[`model.generatorPreset@{BETA}`]
	same({ set.control.value, set.changed }, { "fast", true }, "rbeta's own preset")
	b.event({ ev = "activate", id = SETTINGS, item = `model.evaluatorPreset@{BETA}` })
	for _, ch in { "d", "e", "e", "p" } do
		b.key(ch, ch)
	end
	b.key("enter")
	w.flush()
	local sets = configCalls(w, "set")
	same({ args(sets[1]), sets[1].cwd }, { "config set --project --text model.evaluatorPreset deep", BETA }, "the write, in rbeta's repo")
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

case("settings: a paste into a text row drops its newlines: a\\nb stores ab", function(w)
	local b = scene(w)
	open(b, w)
	page(b, ALPHA)
	b.event({ ev = "activate", id = SETTINGS, item = "notify@" .. ALPHA })
	b.key("paste", "a\nb", { meta = true })
	same((prefs(b) :: any).p.editing, { row = "notify@" .. ALPHA, draft = "ab", cursor = 2 }, "the draft holds ab, the caret after it")
	b.key("enter")
	w.flush()
	eq(args(configCalls(w, "set")[1]), "config set --project --text notify ab", "ab is what it stores")
end)

case("settings: a project's Name row renames it in the block's project list, with no config write, and the next read is handed the names; Reset goes back to the folder's name", function(w)
	local b = scene(w)
	open(b, w)
	page(b, ALPHA)
	local name = rows(b)["name@" .. ALPHA]
	same({ name.control.k, name.control.value, name.control.placeholder }, { "text", "", "ralpha" }, "the Name row: empty, the folder's name its placeholder")
	b.event({ ev = "activate", id = SETTINGS, item = "name@" .. ALPHA })
	for _, ch in { "A", "l" } do
		b.key(ch, ch)
	end
	b.key("enter")
	w.flush()
	local function names(): { any }
		local out = {}
		for _, p in w.kv.get("projects") do
			table.insert(out, p.name or false)
		end
		return out
	end
	same(names(), { "Al", false, false }, "ralpha renamed, the others untouched")
	local views = configCalls(w, "view")
	yes(#views == 2 and table.find(views[2].argv, "--names"), "the rows read again, with the names")
	has(args(views[2]), '"Al"', "the new name among them")
	b.event({ ev = "change", id = SETTINGS, item = "name@" .. ALPHA, value = nil })
	w.flush()
	same(names(), { false, false, false }, "Reset clears the name")
	eq(args(configCalls(w, "view")[3]), `config view {ALPHA} {BETA} {CAROL}`, "read again with no names")
	same({ #configCalls(w, "set"), #configCalls(w, "unset") }, { 0, 0 }, "no config write")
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

case("settings: with no route, Routing holds the three tiers as drafts and Turn on routing, disabled naming the empty ones; once all three are filled it sends one write of the whole route", function(w)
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
	same(routing(), { `route.tiers.light@{ALPHA}`, `route.tiers.standard@{ALPHA}`, `route.tiers.heavy@{ALPHA}`, `route-on@{ALPHA}` }, "the three fields and the action, nothing a lone leaf can't write")
	local on = `route-on@{ALPHA}`
	same({ rows(b)[on].control.k, rows(b)[on].control.act }, { "action", "route-on" }, "Turn on routing")
	eq(rows(b)[on].disabled, "Fill in Light tier model, Standard tier model, Heavy tier model first.", "disabled, naming all three")
	fill(b, `route.tiers.light@{ALPHA}`, "p/light")
	fill(b, `route.tiers.standard@{ALPHA}`, "p/std")
	w.flush()
	same({ #configCalls(w, "set"), #configCalls(w, "unset") }, { 0, 0 }, "filling a field writes nothing")
	same({ rows(b)[`route.tiers.light@{ALPHA}`].control.value, rows(b)[on].disabled }, { "p/light", "Fill in Heavy tier model first." }, "the drafts show; one left empty, named")
	b.event({ ev = "action", id = SETTINGS, act = "route-on", value = on })
	w.flush()
	eq(#configCalls(w, "set"), 0, "a press while one is empty sends nothing")
	-- a field edits from its draft
	b.event({ ev = "activate", id = SETTINGS, item = `route.tiers.light@{ALPHA}` })
	same((prefs(b) :: any).p.editing, { row = `route.tiers.light@{ALPHA}`, draft = "p/light", cursor = 7 }, "editing the light tier's draft")
	b.key("escape")
	fill(b, `route.tiers.heavy@{ALPHA}`, "p/heavy")
	eq(rows(b)[on].disabled, nil, "all three filled: enabled")
	b.event({ ev = "action", id = SETTINGS, act = "route-on", value = on })
	w.flush()
	local sets = configCalls(w, "set")
	eq(#sets, 1, "one write")
	eq(args(sets[1]), 'config set --project route {"tiers":{"light":"p/light","standard":"p/std","heavy":"p/heavy"}}', "holding the whole route")
	eq(sets[1].cwd, ALPHA, "in ralpha's repo")
	eq(rows(b)[`route.tiers.light@{ALPHA}`].control.value, "", "the drafts cleared once written")
end)

case("settings: with a route, Not set for the subagent tier sends an unset, roles show their effective auto, and Turn off routing unsets the route", function(w)
	local b = scene(w, nil, "settingsRouted")
	open(b, w)
	page(b, BETA)
	local r = rows(b)
	same({ r[`route.tiers.light@{BETA}`].draft, r[`route.tiers.light@{BETA}`].control.value, r[`route.tiers.light@{BETA}`].changed }, { nil, "l/m", true }, "each leaf its own row, as the file sets it")
	same({ r[`route.roles.generator@{BETA}`].control.value, r[`route.roles.evaluator@{BETA}`].control.value }, { "auto", "auto" }, "route.roles unset: the effective auto")
	same({ r[`route.subagents@{BETA}`].control.value, r[`route.subagents@{BETA}`].control.options[1].label }, { "light", "Not set" }, "the subagent tier, Not set first")
	eq(r[`route-on@{BETA}`], nil, "no Turn on")
	b.event({ ev = "change", id = SETTINGS, item = `route.subagents@{BETA}`, value = "" })
	w.flush()
	same({ #configCalls(w, "set"), args(configCalls(w, "unset")[1]), configCalls(w, "unset")[1].cwd }, { 0, "config unset --project route.subagents", BETA }, "Not set: an unset, in rbeta's repo")
	eq(r[`route-off@{BETA}`].control.act, "route-off", "Turn off routing")
	b.event({ ev = "action", id = SETTINGS, act = "route-off", value = `route-off@{BETA}` })
	w.flush()
	eq(args(configCalls(w, "unset")[2]), "config unset --project route", "it removes the route")
end)

-- A project's Tasks (settingsView's task rows, FIXTURES.settings: ralpha's nightly command task and triage issue task).
local function section(b: any, title: string): { string }
	local out = {}
	for _, s in (prefs(b) :: any).p.sections do
		if s.title == title then
			for _, r in s.rows do
				table.insert(out, (string.gsub(r.id, "@.*$", "")))
			end
		end
	end
	return out
end

case("settings: a project's Tasks section draws New task and Add task, then a group per task headed by its name: a command task's and an issue task's rows; Global and a project not set up have none", function(w)
	local b = scene(w)
	open(b, w)
	page(b, ALPHA)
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
	page(b, "global")
	same({ section(b, "Tasks"), section(b, "nightly") }, { {}, {} }, "Global: no Tasks")
	local carol
	for _, pg in (prefs(b) :: any).p.pages do
		if pg.id == CAROL then
			carol = pg
		end
	end
	eq(carol.disabled, "Set up first", "a project not set up: its page, Tasks with it, disabled")
	for id in rows(b) do
		yes(not string.find(id, CAROL, 1, true), `{id}: nothing of rcarol's drawn`)
	end
end)

case("settings: switching a task's Action to Issue is one write of the whole task, command, worktree and timeout gone and issue.title set, then its title edits; Trigger swaps every and at the same way", function(w)
	local b = scene(w)
	open(b, w)
	page(b, ALPHA)
	b.event({ ev = "change", id = SETTINGS, item = `tasks.nightly.action@{ALPHA}`, value = "issue" })
	w.flush()
	local sets = configCalls(w, "set")
	eq(#sets, 1, "one write")
	eq(args(sets[1]), 'config set --project tasks.nightly {"at":"02:00","issue":{"title":"Task nightly"}}', "the whole task: no command, worktree or timeout; an issue title")
	eq(sets[1].cwd, ALPHA, "in ralpha's repo")
	same((prefs(b) :: any).p.editing, { row = `tasks.nightly.issue.title@{ALPHA}`, draft = "", cursor = 0 }, "the title field edits next")
	b.key("escape")
	b.event({ ev = "change", id = SETTINGS, item = `tasks.triage.trigger@{ALPHA}`, value = "at" })
	w.flush()
	eq(args(configCalls(w, "set")[2]), 'config set --project tasks.triage {"issue":{"title":"Triage the inbox","labels":["chore"]},"at":"09:00"}', "every out, at 09:00 in, in one write")
	b.event({ ev = "change", id = SETTINGS, item = `tasks.triage.trigger@{ALPHA}`, value = "every" })
	w.flush()
	eq(#configCalls(w, "set"), 2, "the option it shows already writes nothing")
	-- a leaf writes as any row does
	b.event({ ev = "change", id = SETTINGS, item = `tasks.nightly.worktree@{ALPHA}`, value = false })
	w.flush()
	eq(args(configCalls(w, "set")[3]), "config set --project --text tasks.nightly.worktree false", "the Worktree toggle")
end)

case("settings: Add task with a taken name shows the refusal on its row; a free one writes it daily at 09:00 and edits its command", function(w)
	local taken = "tasks.nightly: a task named nightly exists already. Nothing changed."
	local b = scene(w, function(call)
		return if table.find(call.argv, "tasks.nightly") then { status = 1, stderr = taken } else nil
	end)
	open(b, w)
	page(b, ALPHA)
	local add = `task-add@{ALPHA}`
	eq(rows(b)[add].disabled, "Fill in New task first.", "disabled until it has a name")
	fill(b, `task-name@{ALPHA}`, "nightly")
	eq(#configCalls(w, "set"), 0, "the name alone writes nothing")
	b.event({ ev = "action", id = SETTINGS, act = "task-add", value = add })
	w.flush()
	eq(args(configCalls(w, "set")[1]), 'config set --project --new tasks.nightly {"at":"09:00"}', "--new: refused when the name is taken")
	same({ rows(b)[add].warning, (prefs(b) :: any).p.editing, rows(b)[`task-name@{ALPHA}`].control.value }, { taken, nil, "nightly" }, "the refusal on Add task, nothing edits, the name kept")
	b.event({ ev = "activate", id = SETTINGS, item = `task-name@{ALPHA}` })
	for _ = 1, 7 do
		b.key("backspace")
	end
	typed(b, "lint")
	b.key("enter")
	b.event({ ev = "action", id = SETTINGS, act = "task-add", value = add })
	w.flush()
	eq(args(configCalls(w, "set")[2]), 'config set --project --new tasks.lint {"at":"09:00"}', "the free name")
	same({ rows(b)[add].warning, (prefs(b) :: any).p.editing }, { nil, { row = `tasks.lint.command@{ALPHA}`, draft = "", cursor = 0 } }, "its command field edits")
	typed(b, "make lint")
	b.key("enter")
	w.flush()
	eq(args(configCalls(w, "set")[3]), "config set --project --text tasks.lint.command make lint", "↵ writes the command, completing it")
end)

case("settings: Remove asks once, then removes the task; Esc keeps it", function(w)
	local b = scene(w)
	open(b, w)
	page(b, ALPHA)
	local id = `task-remove.triage@{ALPHA}`
	b.event({ ev = "action", id = SETTINGS, act = "task-remove", value = id })
	w.flush()
	same({ rows(b)[id].label, rows(b)[id].control.label, #configCalls(w, "unset") }, { "Remove triage?", "Remove", 0 }, "it asks, nothing removed")
	b.key("escape")
	same({ rows(b)[id].label, prefs(b) ~= nil }, { "Remove task", true }, "Esc keeps it, the settings stay")
	b.event({ ev = "action", id = SETTINGS, act = "task-remove", value = id })
	b.event({ ev = "action", id = SETTINGS, act = "task-remove", value = id })
	w.flush()
	local unsets = configCalls(w, "unset")
	same({ #unsets, args(unsets[1]), unsets[1].cwd }, { 1, "config unset --project tasks.triage", ALPHA }, "the second press removes it")
end)

case("settings: Run now runs roundhouse task run in the project, reads Running… until it answers, then the head shows the new last run; a failure toasts its error", function(w)
	local b = scene(w)
	open(b, w)
	page(b, ALPHA)
	local id = `task-run.nightly@{ALPHA}`
	b.event({ ev = "action", id = SETTINGS, act = "task-run", value = id })
	w.flush()
	local calls = w.callsWith("task")
	eq(#calls, 1, "one run")
	same({ args(calls[1]), calls[1].cwd }, { "task run nightly", ALPHA }, "roundhouse task run nightly, in ralpha")
	same({ rows(b)[id].control.label, rows(b)[id].disabled }, { "Running…", "Running…" }, "Running…, disabled")
	b.event({ ev = "action", id = SETTINGS, act = "task-run", value = id })
	eq(#w.callsWith("task"), 1, "a second press runs nothing more")
	local views = #configCalls(w, "view")
	w.reply(calls[1], { status = 0, stdout = "task nightly passed" })
	w.flush()
	eq(#configCalls(w, "view"), views + 1, "the rows read again")
	same({ rows(b)[id].control.label, rows(b)[id].disabled }, { "Run now", nil }, "Run now again")
	has(rows(b)[id].label, "passed 4m ago", "the head shows the new last run")
	eq(#w.toasts, 0, "a pass toasts nothing")
	b.event({ ev = "action", id = SETTINGS, act = "task-run", value = id })
	w.flush()
	w.reply(w.callsWith("task")[2], { status = 1, stderr = "task nightly failed: it exited 2" })
	w.flush()
	same({ w.toasts[1].level, w.toasts[1].text, w.toasts[1].sub }, { "error", "Task nightly failed", "task nightly failed: it exited 2" }, "a failure toasts its error")
end)

case("settings: a task the loop is running already has Run now disabled", function(w)
	local b = scene(w, nil, "settingsBusy")
	open(b, w)
	page(b, ALPHA)
	local id = `task-run.nightly@{ALPHA}`
	eq(rows(b)[id].disabled, "Running now: the loop's run, or another roundhouse task run.", "disabled while a run holds it")
	b.event({ ev = "action", id = SETTINGS, act = "task-run", value = id })
	w.flush()
	eq(#w.callsWith("task"), 0, "nothing runs")
	eq(rows(b)[`task-run.triage@{ALPHA}`].disabled, nil, "another task's stays enabled")
end)
