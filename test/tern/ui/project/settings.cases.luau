--!strict
-- The settings page both surfaces draw (tern/ui/shared/settings.luau; tern/host/settings.luau holding each page, tern/host/shell.luau
-- and tern/host/project.luau running its writes) on the fake SDK: the dashboard's cog opens Roundhouse's own settings, Global
-- only, and a Project pane's cog opens that project's, in the pane, Back (Esc) to the destination it came from. Search by
-- label, hint, key or value; the sections as categories (a rail wide, a select narrow, Tasks gathering a project's task
-- sections, Applying a lead on top); drafts, Save and Revert, Reset and its inheritance, validation, routing as one write;
-- each pane its own drafts, filter and category, kept through a model update and a reload; More settings' open lands in
-- the right project's page when two share a display name. FIXTURES: settings.fixtures.js's (forms.fixtures.js's, renamed). Every name
-- starts with "settings:".
local fake, ALL = ...
local eq, same, yes, has, lacks = fake.eq, fake.same, fake.yes, fake.has, fake.lacks
-- the fixtures this file draws, under the names the cases use
local FIXTURES = { form = ALL["set-form"], ["form-synced-bad"] = ALL["set-sync-bad"], view = ALL["set-view"], dup = ALL["set-dup"], ["dup-view"] = ALL["set-dup-view"], ["view-beta-off"] = ALL["set-view-beta-off"] }
local decode, encode = fake.jsonDecode, fake.jsonEncode
local function case(name: string, run: (any) -> ())
	fake.case("settings: " .. name, run)
end

local ALPHA, BETA = "/r/alpha", "/r/beta"
local HEAD = "shell/head/actions"
local DSET = "shell/page/set" -- the dashboard's page
local PSET = "p/settings/set" -- a Project pane's

-- A settings row's node key under its page: its section, then its id, each without its "@<page>", as the kit keys a part.
local function row(set: string, sec: string, id: string): string
	return `{set}/body/main/{fake.kitPart(sec)}/r/{fake.kitPart(id)}`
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

local function args(call: any): { string }
	return { table.unpack(call.argv, 3) }
end

local function toasts(w: any): { string }
	local out = {}
	for _, t in w.toasts do
		table.insert(out, t.text)
	end
	return out
end

-- What `config view` answers now (host sets it; a case may change it, as a write that took would).
local live = { view = "" }

-- The host with alpha and beta listed, the watcher's first answer `fixture` and the dashboard open in pane 5. `config view`
-- answers `view` (FIXTURES.view, or JSON text given) at once; a call whose argv holds a word of `hold` waits for the case's
-- own w.reply, any other config write succeeds.
local function host(w: any, fixture: string?, view: string?, hold: { string }?, projects: { any }?): any
	live.view = FIXTURES[view or "view"] or view :: string
	w.respond(function(call)
		if table.find(call.argv, "supervise") then
			return { status = 0, stdout = '{"projects":[]}' }
		elseif table.find(call.argv, "view") then
			return { status = 0, stdout = live.view }
		end
		for _, word in hold or {} do
			if table.find(call.argv, word) then
				return nil
			end
		end
		return if table.find(call.argv, "config") then { status = 0 } else nil
	end)
	w.kv.set("projects", projects or { { path = ALPHA }, { path = BETA } })
	w.load("host")
	local b = w.open(5)
	w.flush()
	w.say(w.children[1], FIXTURES[fixture or "form"])
	w.flush()
	return b
end

-- A Project pane in `pane` on dir (args more: kind, id), from `saved` when given.
local function pane(w: any, n: number, dir: string, more: { string }?, saved: any?): any
	local args2 = { "open", dir }
	for _, a in more or {} do
		table.insert(args2, a)
	end
	local b = w.open(n, args2, saved, "project")
	w.flush()
	return b
end

-- The pane on dir with its settings view open (the cog pressed).
local function settingsOf(w: any, n: number, dir: string): any
	local b = pane(w, n, dir)
	b.mount.click("p/head/cog")
	w.flush()
	return b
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

-- The view with the given rows' revs set (by id), after `extra` has changed it.
local function revised(revs: { [string]: string }, extra: ((any) -> ())?): string
	local v = decode(FIXTURES.view)
	if extra then
		extra(v)
	end
	for _, s in v.sections do
		for _, r in s.rows do
			r.rev = revs[r.id] or r.rev
		end
	end
	return encode(v)
end

-- argv as the host runs it once a row's rev is bound: `--rev <its rev>` after `config set|unset` (the rows the page read).
local function bound(st: any, id: string, argv: { string }): { string }
	local out = table.clone(argv)
	for _, s in st.sections do
		for _, r in s.rows do
			if r.id == id and r.rev then
				table.insert(out, 3, "--rev")
				table.insert(out, 4, r.rev)
			end
		end
	end
	return out
end

-- The ids of the rows drawn under a page's main (in order).
local function drawn(m: any, set: string): { string }
	local out = {}
	local main = m.node(`{set}/body/main`)
	for _, sec in (if main then main.children else {}) do
		local list = m.node(`{sec.key}/r`)
		for _, r in (if list then list.children else {}) do
			table.insert(out, string.match(r.key, "[^/]+$") :: string)
		end
	end
	return out
end

-- ---- entry points

case("the dashboard's cog opens Roundhouse settings: Global only, no page select, no project's rows; a project's page isn't read from there", function(w)
	local b = host(w)
	local m = b.mount
	m.click(HEAD .. "/settings")
	w.flush()
	eq(m.node(DSET .. "/head/title").text, "Roundhouse settings", "titled")
	eq(m.node(DSET .. "/head/page"), nil, "no page select")
	has(textOf(m.node(DSET)), "Your user config: every project reads it", "Global's scope")
	local views = configCalls(w, "view")
	same({ #views, args(views[1]) }, { 1, { "config", "view" } }, "one read of the user config alone")
	for _, s in m.model.work.settings.sections do
		yes(string.find(s.id, "@global", 1, true), `only Global's sections: {s.id}`)
	end
	lacks(encode(m.model.work.settings), "argv", "no argv in what the pane gets")
	lacks(textOf(m.node(DSET)), "Check command", "no project-only key")
	-- a request for a project's page is refused by the host
	b.event({ ev = "pref", value = encode({ op = "read", page = ALPHA }) })
	eq(#configCalls(w, "view"), 1, "nothing read")
	eq(toasts(w)[#toasts(w)], "A project's settings open from its own Project pane", "and where it is said")
	m.click("shell/page/bar/back")
	yes(m.node("shell/desk"), "Back is the dashboard")
end)

case("a Project pane's cog opens its own project's settings in place of the destinations; Back and Esc return to the collection with its selection and inspector", function(w)
	host(w)
	local b = pane(w, 6, ALPHA)
	local m = b.mount
	eq(m.node("p/head/cog").attrs["aria-label"], "Project settings", "the cog")
	yes(m.node("p/tabs"), "the destinations")
	m.click("p/head/cog")
	w.flush()
	yes(not m.node("p/tabs") and not m.node("p/body"), "the settings view takes their place")
	eq(m.node(PSET .. "/head/title").text, "alpha · Project settings", "titled with the project")
	local view = configCalls(w, "view")
	eq(args(view[#view])[#args(view[#view])], ALPHA, "its own dir's page read")
	for _, s in m.model.settings.sections do
		yes(string.find(s.id, "@" .. ALPHA, 1, true), `only its sections: {s.id}`)
	end
	lacks(encode(m.model.settings), "argv", "no argv in what the pane gets")
	eq(m.node(row(PSET, "models", "name")), nil, "no Name row: the display name is the dashboard's")
	m.click(PSET .. "/head/back")
	yes(m.node("p/tabs") and m.node("p/body"), "Back shows the destinations again")
	eq(m.node("p/settings"), nil, "the view is gone")
	eq(m.focused, "p/head/cog", "focus back on the cog that opened it")
	-- Esc leaves it too; a selection made before stays
	m.click("p/head/cog")
	w.flush()
	m.focus(PSET .. "/q")
	m.press("escape")
	yes(m.node(PSET), "Esc in the filter only clears it")
	m.focus(PSET .. "/head/back")
	yes(m.press("escape"), "Esc taken")
	yes(m.node("p/tabs"), "Esc returned")
	eq(m.focused, "p/head/cog", "focus back on the cog after Esc too")
end)

case("Back returns to the destination the pane showed, its selection intact", function(w)
	host(w)
	local b = pane(w, 6, ALPHA)
	local m = b.mount
	m.click("p/tabs/needs")
	m.click("p/head/cog")
	w.flush()
	eq(m.node("p/tabs"), nil, "settings in place")
	m.click(PSET .. "/head/back")
	eq(m.node("p/tabs/needs").attrs["aria-selected"], "true", "the Needs you tab it came from")
	eq(m.node("p/head/cog").attrs["aria-pressed"], "false", "the cog says closed")
end)

case("a pane whose project is not set up says why instead of rows; one no longer listed has no cog and offers the listed ones", function(w)
	host(w, nil, "view-beta-off")
	local m = settingsOf(w, 6, BETA).mount
	has(textOf(m.node(PSET)), "Can't read this project's settings: not set up: run roundhouse init", "the disabled text")
	eq(m.node(PSET .. "/body"), nil, "no rows")
	local g = pane(w, 7, "/r/gone").mount
	eq(g.node("p/head/cog"), nil, "no cog for an unlisted project")
	has(g.text(), "/r/gone is no longer a listed Roundhouse project.", "the existing choice")
end)

-- ---- search, categories, Tasks and Applying

case("search finds a row by key, label, hint or value across categories, shows nothing else, says when nothing matches, and Esc clears it", function(w)
	host(w)
	local m = settingsOf(w, 6, ALPHA).mount
	same(drawn(m, PSET)[1], "model.default", "the first category: Models")
	m.type(PSET .. "/q", "limits.rounds")
	same(drawn(m, PSET), { "limits.rounds" }, "by its key, from another category")
	eq(m.node(PSET .. "/body/cats"), nil, "no rail while filtering")
	eq(m.node(PSET .. "/body/cat"), nil, "no select either")
	m.type(PSET .. "/q", "REVIEW ROUNDS")
	same(drawn(m, PSET), { "limits.rounds" }, "by its label, in any case")
	m.type(PSET .. "/q", "bun test")
	has(textOf(m.node(PSET)), "Check command", "by its current value")
	m.type(PSET .. "/q", "zzz-nothing")
	same(drawn(m, PSET), {}, "no row")
	has(textOf(m.node(PSET .. "/body/main/none")), "No setting matches", "the empty state")
	m.focus(PSET .. "/q")
	m.press("escape")
	eq(m.node(PSET .. "/q").value, "", "Esc clears it")
	yes(m.node(PSET .. "/body/cats"), "the categories are back")
	same(drawn(m, PSET)[1], "model.default", "on the category it was")
end)

case("categories: the rail and the select name the same sections and switch the category; Tasks gathers tasks and task.<name>; Applying is a lead on top, not a category", function(w)
	local v = decode(FIXTURES.view)
	table.insert(v.sections, { id = `task.nightly@{ALPHA}`, page = ALPHA, title = "nightly", rows = {
		{ id = `tasks.nightly.at@{ALPHA}`, label = "Daily at", hint = "When it runs.", changed = true, unset = { "config", "unset", "--project", "tasks.nightly.at" },
			set = { "config", "set", "--project", "--text", "tasks.nightly.at", { value = true } }, defaultLabel = "Default: 09:00", control = { k = "text", value = "02:00" } } } })
	table.insert(v.sections, { id = `applying@{ALPHA}`, page = ALPHA, title = "Applying", rows = {
		{ id = `restart@{ALPHA}`, label = "Restart loop", hint = "Running loops read settings when they start.", control = { k = "action", act = "restart", label = "Restart" } } } })
	v.leads = { [ALPHA] = "Running loops read settings when they start. This project's loop is running." }
	host(w, nil, encode(v))
	local m = settingsOf(w, 6, ALPHA).mount
	local rail = {}
	for _, c in m.node(PSET .. "/body/cats").children do
		table.insert(rail, textOf(c))
	end
	same(rail, { "Models", "Routing", "Budget and limits", "Checks", "Worktrees", "Publishing", "Intake and questions", "Source", "Board", "Notifications", "MCP servers", "Tasks" }, "the rail: sections by title, one Tasks, no Applying")
	local opts = {}
	m.click(PSET .. "/body/cat")
	for _, r in m.menus[PSET .. "/body/cat"].rows do
		table.insert(opts, r.label)
	end
	same(opts, rail, "the select says the same")
	m.pick(PSET .. "/body/cat", "budget") -- the narrow select switches the category
	eq(m.node(PSET .. "/body/cats/budget").attrs["aria-current"], "true", "the rail follows")
	same(drawn(m, PSET)[1], "holdWhenLocked", "Budget and limits' rows")
	m.click(PSET .. "/body/cats/tasks") -- the wide rail switches it too
	same(drawn(m, PSET), { "task-name", "task-add", "tasks.nightly.at" }, "Tasks: the tasks section and each task's, together")
	has(textOf(m.node(PSET .. "/lead")), "This project's loop is running.", "the lead")
	yes(m.node(PSET .. "/lead/act"), "Applying's Restart is the lead's inline button")
	eq(m.node(PSET .. "/applying"), nil, "Applying is no section of its own")
end)

case("a write in one pane re-reads the other pane on the same project, so its next write isn't built on stale rows", function(w)
	host(w)
	local a, b = settingsOf(w, 6, ALPHA), settingsOf(w, 7, ALPHA)
	local other = pane(w, 8, BETA) -- another project's pane: not re-read
	local before = #configCalls(w, "view")
	local v = decode(FIXTURES.view)
	for _, s in v.sections do
		for _, r in s.rows do
			if r.id == "check@" .. ALPHA then
				r.control.value = "make a"
			end
		end
	end
	live.view = encode(v) -- what the file says once A's write took
	a.mount.click(PSET .. "/body/cats/checks")
	a.mount.type(row(PSET, "checks", "check") .. "/c/f/input", "make a")
	a.mount.submit(row(PSET, "checks", "check") .. "/c/f/input")
	w.flush()
	eq(#configCalls(w, "view") - before, 2, "A's own re-read and B's, nobody else's")
	local seen = ""
	for _, s in b.mount.model.settings.sections do
		for _, r in s.rows do
			if r.id == "check@" .. ALPHA then
				seen = r.control.value
			end
		end
	end
	eq(seen, "make a", "B holds the file's new value before its next write")
	_ = other
end)

-- ---- rows

case("rows: a switch, a choice keeping a value its schema doesn't list, a number and a text field, each a native control that runs its own write; the hint is a tooltip; Set here and Reset", function(w)
	host(w)
	local m = settingsOf(w, 6, ALPHA).mount
	m.click(PSET .. "/body/cats/publishing")
	local push = row(PSET, "publishing", "push")
	eq(m.node(push .. "/c/switch").attrs.role, "switch", "a switch")
	eq(m.node(push .. "/c/switch").attrs["aria-checked"], "true", "on, its default")
	m.click(push .. "/c/switch")
	w.flush()
	local set = configCalls(w, "set")[1]
	same(args(set), bound(m.model.settings, "push@" .. ALPHA, { "config", "set", "--project", "--text", "push", "false" }), "switched off, in the project's file")
	eq(set.cwd, ALPHA, "in its repo")
	m.click(PSET .. "/body/cats/budget")
	local keep = row(PSET, "budget", "keepAwake") .. "/c/select"
	eq(textOf(m.node(keep)), "hibernate (current)", "the unknown value shown")
	m.click(keep)
	local opts = {}
	for _, r in m.menus[keep].rows do
		table.insert(opts, r.label)
	end
	same(opts, { "Off", "No idle sleep", "Display on too", "No sleep at all", "hibernate (current)" }, "every choice, and it")
	m.pick(keep, "display")
	w.flush()
	same(args(configCalls(w, "set")[2]), bound(m.model.settings, "keepAwake@" .. ALPHA, { "config", "set", "--project", "--text", "keepAwake", "display" }), "a choice")
	m.click(PSET .. "/body/cats/models")
	local preset = row(PSET, "models", "model.evaluatorPreset")
	has(textOf(m.node(preset .. "/head")), "Evaluator preset Set here ?", "set here")
	eq(m.node(preset .. "/reset").attrs.title, "Back to Default: not set", "Reset says to what")
	m.click(preset .. "/reset")
	w.flush()
	same(args(configCalls(w, "unset")[1]), bound(m.model.settings, "model.evaluatorPreset@" .. ALPHA, { "config", "unset", "--project", "model.evaluatorPreset" }), "Reset unsets")
	local gen = row(PSET, "models", "model.generatorPreset")
	eq(m.node(gen .. "/c/f/input").attrs.placeholder, "fast", "the inherited value as its placeholder")
	has(textOf(m.node(gen)), "Global: fast", "and beside it")
	eq(m.node(gen .. "/reset"), nil, "no Reset: not set here")
	local tip = gen .. "/head/tip"
	eq(m.node(tip), nil, "no tooltip until asked")
	m.focus(gen .. "/head/info")
	eq(m.node(tip).attrs.role, "tooltip", "a tooltip on keyboard focus")
	has(textOf(m.node(tip)), "omp model preset (modelPresets) generator sessions start on", "its hint")
	m.event(gen .. "/head/info", "blur")
	eq(m.node(tip), nil, "gone on blur")
end)

case("a text draft outlives a model update and a poll; Save runs the row's write, Saving… until it ends, then the draft goes; a refusal keeps it, shows why on the row and focuses the field; Revert drops a draft", function(w)
	host(w, nil, nil, { "check" })
	local b = settingsOf(w, 6, ALPHA)
	local m = b.mount
	m.click(PSET .. "/body/cats/checks")
	local check = row(PSET, "checks", "check")
	local input = check .. "/c/f/input"
	m.type(input, "bun test --bail")
	eq(m.node(check .. "/c/a/save").tag, "button", "Save once it differs")
	w.say(w.children[1], FIXTURES["form-synced-bad"])
	eq(m.node(input).value, "bun test --bail", "the draft through a poll")
	m.submit(input)
	local set = configCalls(w, "set")[1]
	same(args(set), bound(m.model.settings, "check@" .. ALPHA, { "config", "set", "--project", "--text", "check", "bun test --bail" }), "↵ saves")
	eq(set.cwd, ALPHA, "in its repo")
	has(textOf(m.node(check)), "Saving…", "saving")
	eq(m.node(check .. "/c/a/save").attrs["aria-busy"], "true", "Save busy")
	w.reply(set, { status = 1, stderr = ".roundhouse/config.json has local changes on main: permission denied\n" })
	w.flush()
	has(textOf(m.node(check)), "permission denied", "why")
	eq(m.node(check .. "/c/f/error").attrs.role, "alert", "announced")
	eq(m.focused, input, "focus on the field")
	eq(m.node(input).value, "bun test --bail", "the draft kept")
	m.submit(input)
	local v = decode(FIXTURES.view)
	for _, s in v.sections do
		for _, r in s.rows do
			if r.id == "check@" .. ALPHA then
				r.control.value = "bun test --bail"
			end
		end
	end
	live.view = encode(v) -- what the file says once the write took
	w.reply(configCalls(w, "set")[2], { status = 0 })
	w.flush()
	eq(m.node(check .. "/c/a/save"), nil, "no draft left: it matches the file")
	local n = #w.calls
	m.type(input, "make")
	m.click(check .. "/c/a/revert")
	eq(m.node(input).value, "bun test --bail", "reverted to the file's value")
	eq(#w.calls, n, "nothing ran")
end)

case("a number out of its range or not whole is refused in place, focused, running nothing; one in range is written; the host checks the same, whatever sends it", function(w)
	host(w)
	local b = settingsOf(w, 6, ALPHA)
	local m = b.mount
	m.click(PSET .. "/body/cats/intake")
	local prio = row(PSET, "intake", "intake.defaultPriority")
	local input = prio .. "/c/f/input"
	eq(m.node(input).attrs.inputmode, "numeric", "a number field")
	has(textOf(m.node(prio)), "0–4", "its range")
	local n = #w.calls
	m.type(input, "2.5")
	m.submit(input)
	has(textOf(m.node(prio)), "Type a whole number", "not whole")
	eq(m.focused, input, "focused")
	m.type(input, "9")
	m.submit(input)
	has(textOf(m.node(prio)), "At most 4", "past its max")
	eq(#w.calls, n, "nothing ran")
	m.type(input, " 3 ")
	m.submit(input)
	w.flush()
	same(args(configCalls(w, "set")[1]), bound(m.model.settings, "intake.defaultPriority@" .. ALPHA, { "config", "set", "--project", "--text", "intake.defaultPriority", "3" }), "in range")
	local function refused(body: any, want: string)
		local mm = m.model
		b.event({ ev = "pref", value = `{mm.mount}\n{mm.dir}\n{mm.rev}\n{encode(body)}` })
		eq(toasts(w)[#toasts(w)], want, want)
	end
	refused({ op = "set", id = "intake.defaultPriority@" .. ALPHA, value = "50" }, "At most 4")
	refused({ op = "set", id = "keepAwake@" .. ALPHA, value = "hibernate2" }, "Pick one of its choices")
	refused({ op = "reset", id = "limits.noProgress@" .. ALPHA }, "It isn't set here")
	refused({ op = "set", id = "nope@" .. ALPHA, value = "1" }, "That setting can't change now")
	refused({ op = "set", id = "push@" .. ALPHA, value = "yes" }, "A switch is on or off")
	refused({ op = "set", id = "check@" .. ALPHA, value = string.rep("x", 5000) }, "At most 4096 bytes")
	eq(#configCalls(w, "set"), 1, "only the one in range ran")
end)

case("Turn on routing (Global, from the dashboard's cog) stays disabled until its three tiers hold something, then runs them as one route; the drafts go once it took", function(w)
	local b = host(w)
	local m = b.mount
	m.click(HEAD .. "/settings")
	w.flush()
	m.click(DSET .. "/body/cats/routing")
	local on = row(DSET, "routing", "route-on") .. "/c/act"
	eq(m.node(on).attrs.disabled, "true", "disabled")
	eq(m.node(on).attrs.title, "Fill in Light tier model, Standard tier model, Heavy tier model first.", "saying what")
	for t, v in { light = "@smol", standard = "@default", heavy = "@slow" } do
		m.type(row(DSET, "routing", "route.tiers." .. t) .. "/c/f/input", v)
	end
	eq(m.node(on).attrs.disabled, nil, "enabled once all three hold something")
	m.click(on)
	w.flush()
	local set = configCalls(w, "set")[1]
	same(args(set), bound(m.model.work.settings, "route-on@global", { "config", "set", "--user", "route", '{"tiers":{"light":"@smol","standard":"@default","heavy":"@slow"}}' }), "one route, in the user config")
	eq(set.cwd, "/home/u", "in HOME")
	eq(m.node(row(DSET, "routing", "route.tiers.light") .. "/c/f/input").value, "", "the drafts gone once it took")
end)

case("a task whose name runs long keeps every node key within Tern's 128 bytes, its Remove asking in place with Cancel focused and running its own removal", function(w)
	local long = string.rep("nightly-dependency-refresh-", 3)
	local v = decode(FIXTURES.view)
	table.insert(v.sections, { id = `task.{long}@{ALPHA}`, page = ALPHA, title = long, rows = {
		{ id = `tasks.{long}.issue.labels@{ALPHA}`, label = "Issue labels", hint = "Labels the issue gets.", changed = true, unset = { "config", "unset", "--project", `tasks.{long}.issue.labels` },
			set = { "config", "set", "--project", `tasks.{long}.issue.labels`, { value = true } }, defaultLabel = "Default: none", control = { k = "text", value = "chore", placeholder = "None" } },
		{ id = `task-remove.{long}@{ALPHA}`, label = "Remove task", hint = "Removes it.", confirm = { label = `Remove {long}?`, hint = "Press Remove again", button = "Remove" },
			run = { "config", "unset", "--project", `tasks.{long}` }, control = { k = "action", act = "task-remove", label = "Remove…" } },
	} })
	host(w, nil, encode(v))
	local m = settingsOf(w, 6, ALPHA).mount
	m.click(PSET .. "/body/cats/tasks")
	local sec = `task.{long}`
	local labels = row(PSET, sec, `tasks.{long}.issue.labels`)
	m.type(labels .. "/c/f/input", "chore, deps")
	yes(m.node(labels .. "/c/a/save"), "its Save, keyed whole")
	local remove = row(PSET, sec, `task-remove.{long}`)
	m.click(remove .. "/c/act")
	eq(m.focused, remove .. "/c/k/a/cancel", "Cancel focused")
	m.click(remove .. "/c/k/a/go")
	w.flush()
	same(args(configCalls(w, "unset")[1]), { "config", "unset", "--project", `tasks.{long}` }, "Remove runs its own write")
	for _, k in m.tabbable() do
		yes(#k <= 128, `{k} within 128 bytes`)
	end
end)

-- ---- writes bound to a rev

case("a write carries its row's rev as --rev: Save, a switch, a choice, Reset and Turn on/off routing", function(w)
	local ids = { "check@" .. ALPHA, "push@" .. ALPHA, "keepAwake@" .. ALPHA, "model.evaluatorPreset@" .. ALPHA, "route-on@global", "route-off@global" }
	local v = decode(revised({ [ids[1]] = "rc", [ids[2]] = "rp", [ids[3]] = "rk", [ids[4]] = "rm", [ids[5]] = "rr", ["route.tiers.light@global"] = "rr", ["route.tiers.standard@global"] = "rr", ["route.tiers.heavy@global"] = "rr" }))
	for _, s in v.sections do
		if s.id == "routing@global" then
			table.insert(s.rows, { id = ids[6], label = "Turn off routing", rev = "rr", run = { "config", "unset", "--user", "route" }, control = { k = "action", act = "route-off", label = "Turn off" } })
		end
	end
	local b = host(w, nil, encode(v))
	local m = settingsOf(w, 6, ALPHA).mount
	m.click(PSET .. "/body/cats/checks")
	local input = row(PSET, "checks", "check") .. "/c/f/input"
	m.type(input, "make a")
	m.click(row(PSET, "checks", "check") .. "/c/a/save")
	m.click(PSET .. "/body/cats/publishing")
	m.click(row(PSET, "publishing", "push") .. "/c/switch")
	m.click(PSET .. "/body/cats/budget")
	local keep = row(PSET, "budget", "keepAwake") .. "/c/select"
	m.click(keep)
	m.pick(keep, "display")
	m.click(PSET .. "/body/cats/models")
	m.click(row(PSET, "models", "model.evaluatorPreset") .. "/reset")
	w.flush()
	same(args(configCalls(w, "set")[1]), { "config", "set", "--rev", "rc", "--project", "--text", "check", "make a" }, "Save: the row's rev")
	same(args(configCalls(w, "set")[2]), { "config", "set", "--rev", "rp", "--project", "--text", "push", "false" }, "a switch")
	same(args(configCalls(w, "set")[3]), { "config", "set", "--rev", "rk", "--project", "--text", "keepAwake", "display" }, "a choice")
	same(args(configCalls(w, "unset")[1]), { "config", "unset", "--rev", "rm", "--project", "model.evaluatorPreset" }, "Reset")
	local g = b.mount
	g.click(HEAD .. "/settings")
	w.flush()
	g.click(DSET .. "/body/cats/routing")
	for t, x in { light = "@smol", standard = "@default", heavy = "@slow" } do
		g.type(row(DSET, "routing", "route.tiers." .. t) .. "/c/f/input", x)
	end
	g.click(row(DSET, "routing", "route-on") .. "/c/act")
	g.click(row(DSET, "routing", "route-off") .. "/c/act")
	w.flush()
	same(args(configCalls(w, "set")[4]), { "config", "set", "--rev", "rr", "--user", "route", '{"tiers":{"light":"@smol","standard":"@default","heavy":"@slow"}}' }, "Turn on routing: the route's rev")
	same(args(configCalls(w, "unset")[2]), { "config", "unset", "--rev", "rr", "--user", "route" }, "Turn off routing: the route's rev")
end)

case("a draft stays bound to the rev it was first edited on though the page reads a newer one; the refusal shows in place, the draft kept, and the next Save sends the fresh rev", function(w)
	local id = "check@" .. ALPHA
	host(w, nil, revised({ [id] = "revA" }), { "check" })
	local m = settingsOf(w, 6, ALPHA).mount
	m.click(PSET .. "/body/cats/checks")
	local check = row(PSET, "checks", "check")
	local input = check .. "/c/f/input"
	m.type(input, "bun test --bail")
	live.view = revised({ [id] = "revB" }) -- the file changed under the draft; the page reads it again
	m.click(PSET .. "/head/reload")
	w.flush()
	eq(m.node(input).value, "bun test --bail", "the draft kept through the read")
	m.submit(input)
	local first = configCalls(w, "set")[1]
	same(args(first), { "config", "set", "--rev", "revA", "--project", "--text", "check", "bun test --bail" }, "bound at the first edit: revA")
	w.reply(first, { status = 1, stderr = "check changed since you reviewed it: it is make a now\n" })
	w.flush()
	has(textOf(m.node(check)), "check changed since you reviewed it", "the refusal under the row")
	eq(m.node(input).value, "bun test --bail", "the draft kept")
	m.submit(input)
	same(args(configCalls(w, "set")[2]), { "config", "set", "--rev", "revB", "--project", "--text", "check", "bun test --bail" }, "rebound: the next Save sends revB")
	w.reply(configCalls(w, "set")[2], { status = 0 })
	w.flush()
end)

case("a task's Remove sends the rev its first press showed, though the page read another before the second", function(w)
	local function task(rev: string): string
		return revised({}, function(v)
			table.insert(v.sections, { id = `task.nightly@{ALPHA}`, page = ALPHA, title = "nightly", rows = {
				{ id = `task-remove.nightly@{ALPHA}`, label = "Remove task", hint = "Removes it.", rev = rev, confirm = { label = "Remove nightly?", hint = "Press Remove again", button = "Remove" },
					run = { "config", "unset", "--project", "tasks.nightly" }, control = { k = "action", act = "task-remove", label = "Remove…" } } } })
		end)
	end
	host(w, nil, task("T1"))
	local m = settingsOf(w, 6, ALPHA).mount
	local other = settingsOf(w, 7, ALPHA).mount -- its write reads this pane's page again
	m.click(PSET .. "/body/cats/tasks")
	local remove = row(PSET, "task.nightly", "task-remove.nightly")
	m.click(remove .. "/c/act")
	live.view = task("T2")
	other.click(PSET .. "/body/cats/checks")
	other.type(row(PSET, "checks", "check") .. "/c/f/input", "make a")
	other.submit(row(PSET, "checks", "check") .. "/c/f/input")
	w.flush()
	m.click(remove .. "/c/k/a/go")
	w.flush()
	same(args(configCalls(w, "unset")[1]), { "config", "unset", "--rev", "T1", "--project", "tasks.nightly" }, "the first press's rev")
end)

-- ---- per pane state, reloads, and which project

case("two Project panes on one project keep separate drafts, filters and categories, each through a model update and a reload; a write names its own pane's project", function(w)
	host(w)
	local a, c = settingsOf(w, 6, ALPHA), settingsOf(w, 7, ALPHA)
	local A, C = a.mount, c.mount
	A.click(PSET .. "/body/cats/checks")
	A.type(row(PSET, "checks", "check") .. "/c/f/input", "make a")
	C.type(PSET .. "/q", "rounds")
	same(drawn(C, PSET), { "limits.rounds" }, "C's filter")
	same(drawn(A, PSET)[1], "check", "A's own category, no filter")
	eq(A.node(PSET .. "/q").value or "", "", "A's filter is its own")
	w.say(w.children[1], FIXTURES["form-synced-bad"])
	eq(A.node(row(PSET, "checks", "check") .. "/c/f/input").value, "make a", "A's draft through a model update")
	eq(C.node(PSET .. "/q").value, "rounds", "C's filter through it")
	-- a reload: a fresh host VM, each pane from its own save
	local savedA, savedC = a.saved, c.saved
	local w2 = fake.world(fake.sources)
	host(w2)
	local A2, C2 = pane(w2, 6, ALPHA, nil, savedA).mount, pane(w2, 7, ALPHA, nil, savedC).mount
	yes(A2.node(PSET), "A comes back on its settings view")
	eq(A2.node(row(PSET, "checks", "check") .. "/c/f/input").value, "make a", "A's draft back")
	eq(A2.node(PSET .. "/body/cats/checks").attrs["aria-current"], "true", "and its category")
	eq(C2.node(PSET .. "/q").value, "rounds", "C's filter back")
	eq(C2.node(row(PSET, "checks", "check") .. "/c/f/input"), nil, "and no draft of A's")
	w2.finish()
end)

case("the filter survives a new answer, and a draft of a row the filter hides is kept for when Esc brings it back (Global)", function(w)
	local b = host(w)
	local m = b.mount
	m.click(HEAD .. "/settings")
	w.flush()
	m.click(DSET .. "/body/cats/checks")
	local timeout = row(DSET, "checks", "checks.timeout")
	m.type(timeout .. "/c/f/input", "45m")
	m.type(DSET .. "/q", "keep")
	eq(m.node(timeout), nil, "the row is hidden")
	w.say(w.children[1], FIXTURES.form)
	w.flush()
	eq(m.node(DSET .. "/q").value, "keep", "the filter survives a new answer")
	eq(m.node(timeout), nil, "still filtered")
	m.focus(DSET .. "/q")
	m.press("escape")
	eq(m.node(DSET .. "/q").value, "", "Esc clears it")
	eq(m.node(timeout .. "/c/f/input").value, "45m", "the hidden row's draft was kept")
end)

case("a dashboard reopened on Settings before the watcher's first answer reads the page once the answer is in, with no toast before", function(w)
	w.respond(function(call)
		if table.find(call.argv, "supervise") then
			return { status = 0, stdout = '{"projects":[]}' }
		end
		return if table.find(call.argv, "view") then { status = 0, stdout = FIXTURES.view } else nil
	end)
	w.kv.set("projects", { { path = ALPHA } })
	w.load("host")
	local b = w.open(5, nil, { nav = { entry = "settings" } })
	w.flush()
	eq(#configCalls(w, "view"), 0, "nothing asked before the answer")
	eq(#w.toasts, 0, "and nothing refused")
	w.say(w.children[1], FIXTURES.form)
	w.flush()
	eq(#configCalls(w, "view"), 1, "config view ran once the answer was in")
	yes(b.mount.node(DSET .. "/body"), "the page draws")
	w.say(w.children[1], FIXTURES.form)
	w.flush()
	eq(#configCalls(w, "view"), 1, "a later answer doesn't read it again")
end)

case("More settings' open lands in the settings of that dir, not of the project sharing its display name; each pane reads its own page", function(w)
	host(w, "dup", "dup-view", nil, { { path = "/r/app-a" }, { path = "/r/app-b" } })
	w.load("window")
	w.flush()
	local n = #w.newBlocks
	same(w.link({ url = "roundhouse://project/%2Fr%2Fapp-b/settings/_", pane = 5 }, w.cx), { handled = true }, "the window claims it")
	same(w.newBlocks[n + 1].args, { "open", "/r/app-b", "settings", "_" }, "a Project block on that dir, in settings")
	local pb = w.open(6, w.newBlocks[n + 1].args, nil, "project")
	w.flush()
	local m = pb.mount
	yes(m.node(PSET), "straight into its settings view")
	eq(m.model.go.tab, "settings", "by the go")
	eq(m.model.dir, "/r/app-b", "app-b's pane")
	m.click(PSET .. "/body/cats/checks")
	eq(m.node(row(PSET, "checks", "check") .. "/c/f/input").value, "make b", "app-b's own check, not app-a's")
	local other = settingsOf(w, 7, "/r/app-a").mount
	other.click(PSET .. "/body/cats/checks")
	eq(other.node(row(PSET, "checks", "check") .. "/c/f/input").value, "make a", "app-a's pane shows its own")
end)
