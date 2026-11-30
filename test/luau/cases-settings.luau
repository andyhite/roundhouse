--!strict
-- The settings page cases on the fake SDK: the rail's Settings, the dropdown's and the palette command open a `prefs`
-- page in main (Close and Esc go back to the page before); its pages and rows are settingsView's (fixture
-- cases-settings.fixtures.js: ralpha runs and sets push false and limits.infra 4, rbeta sets only its check, rcarol isn't
-- set up, the user config sets limits.rounds 5), each control's event runs its `roundhouse config` command, a refusal
-- shows on its row, a running project's Restart restarts it, and typing searches every page. The tower answer is
-- settingsTower (ralpha's loop runs, with a Restart). Every case name starts with "settings:".
local fake, FIXTURES = ...
local case, eq, same, yes, has = fake.case, fake.eq, fake.same, fake.yes, fake.has
local find = fake.find

local ALPHA, BETA, CAROL = "/r/ralpha", "/r/rbeta", "/r/rcarol"
local SETTINGS = "main.settings"

-- The host half with the three projects listed, a block open in pane 5 and the tower drawn. `config view` answers
-- FIXTURES.settings until a write succeeds, then FIXTURES.settingsAfter; `config set`/`unset` answer refuse(call)'s
-- reply, else success; anything else (a preview, a loop control) succeeds.
local function scene(w: any, refuse: ((any) -> any?)?): any
	local wrote = false
	w.respond(function(call)
		if table.find(call.argv, "--dry-run") then
			return { status = 1, stdout = '{"error":"no preview here"}' }
		elseif table.find(call.argv, "view") then
			return { stdout = if wrote then FIXTURES.settingsAfter else FIXTURES.settings }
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
	return find(b.view().main, "prefs", "settings")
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

case("settings: the rail's Settings opens the prefs page in main in place of the frame; Close and Esc go back to the page shown before", function(w)
	local b = scene(w)
	b.event({ ev = "select", id = "main.frame.rail.projects", item = "main.frame.rail.projects." .. ALPHA })
	local p = open(b, w)
	eq(find(b.view().main, "split", "frame"), nil, "no frame while it shows")
	eq(b.view().dock, nil, "no status bar")
	eq(args(configCalls(w, "view")[1]), `config view {ALPHA} {BETA} {CAROL}`, "it reads every listed project")
	eq(p.p.page, "global", "Global first")
	b.event({ ev = "action", id = SETTINGS, act = "close" })
	eq(prefs(b), nil, "Close closes it")
	yes(find(b.view().main, "split", "frame"), "the frame is back")
	eq(b.state.scope, ALPHA, "on ralpha's page, as before")
	open(b, w)
	b.key("escape")
	eq(prefs(b), nil, "Esc closes it")
	eq(b.state.scope, ALPHA, "ralpha's page again")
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
	eq(r[`checks.concurrent@global`], nil, "nor checks.*")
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
	same({ at("route.roles.generator").control.k, at("checks.scope").control.k, at("holdWhenLocked").control.k }, { "choice", "choice", "switch" }, "the rest by schema")
	same({ at("route.roles.generator").control.value, at("route.roles.evaluator").control.value, at("route.roles.generator").changed }, { "auto", "auto", false }, "route.roles unset anywhere: the effective auto")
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
