--!strict
-- The dashboard preview's forms (sidebar/forms.luau, its window half's checks in sidebar/window.luau, and roundhouse's host
-- half running them, host/shell.luau) on the fake SDK: Add project (its choices, Other folder…, a name), a project's
-- management (Set up, Sync now, Move up and down, Remove, an unlisted loop's Add) and Settings (a page per scope, each
-- row's native control, inheritance, Reset, routing drafts, a task's Remove); drafts that outlive polls; the checks before
-- sending, refusals, permission denials and failed writes shown in place with focus on the field; cancellation; busy
-- submits that send nothing twice; keyboard order; and the host half running each request with roundhouse's own commands.
-- FIXTURES `form*` are real towerView answers and `view` a real `roundhouse config view` (cases-forms.fixtures.js).
local fake, FIXTURES = ...
local case, eq, same, yes, has, lacks = fake.case, fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local decode, encode = fake.jsonDecode, fake.jsonEncode

local SIDEBAR = "roundhouse-sidebar"
local FILE = "/state/plugin-data/roundhouse/shell.json"
local DASH = "roundhouse-dashboard"
local ALPHA, BETA, GAMMA = "/r/alpha", "/r/beta", "/r/gamma"
local A, B = "%2Fr%2Falpha", "%2Fr%2Fbeta"
local PAGE = "shell/body/page"
local ADD = PAGE .. "/add"
local MANAGE = PAGE .. "/manage"
local SET = PAGE .. "/set"

-- The settings page `page` as roundhouse's host half writes it in work (host/shell.luau's settingsOf): the view fixture's
-- sections of that page, no argv, each row's reset, warning, saving and running; over: { [row id]: fields to change }.
local function settings(page: string, over: any?): any
	local sections = {}
	for _, s in decode(FIXTURES.view).sections do
		if s.page == page then
			local rows = {}
			for _, r in s.rows do
				local key = string.match(r.id, "^([^@]+)@")
				local row = { id = r.id, label = r.label, hint = r.hint, changed = r.changed == true, defaultLabel = r.defaultLabel, control = r.control, disabled = r.disabled,
					draft = r.draft == true, needs = r.needs, confirm = r.confirm, task = r.task, reset = r.changed == true and (r.unset ~= nil or key == "name"), saving = false, running = false }
				for k, v in (over and over[r.id]) or {} do
					row[k] = v
				end
				table.insert(rows, row)
			end
			table.insert(sections, { id = s.id, title = s.title, rows = rows })
		end
	end
	return { page = page, busy = false, sections = sections }
end

local function baseWork(): any
	return { busy = {}, failed = {}, slots = {}, setups = {}, syncing = {}, syncFailed = {}, ops = {} }
end

-- The file as roundhouse's host half writes it: fixture's shell and work (fields over the empty record's).
local function write(w: any, fixture: string, work: any?)
	local wk = baseWork()
	for k, v in work or {} do
		wk[k] = v
	end
	w.files[FILE] = encode({ at = fake.EPOCH + w.now // 1000, shell = decode(FIXTURES[fixture]).shell, work = wk })
end

-- The preview mounted on `fixture` with a dashboard block open in pane 5, navigated to entry (nil: the Overview).
local function scene(w: any, fixture: string, work: any?, entry: string?): any
	write(w, fixture, work)
	w.panes = { 5 }
	if entry then
		w.kv.set("dashboard", { entry = entry, tab = "", rail = 2400 })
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

-- A settings row's node key: the section it's in, then its id, each without its "@<page>", as the kit keys a part.
local function row(section: string, id: string): string
	return `{SET}/{fake.kitPart(string.match(section, "^([^@]+)@") :: string)}/r/{fake.kitPart(string.match(id, "^([^@]+)@") :: string)}`
end

-- ---- Add project

case("Add project: the rail opens it, asking for its choices; a choice and a name are handed over as one add; Add reads busy and a second press sends nothing", function(w)
	local m = scene(w, "form")
	m.click("shell/body/rail/add")
	same(last(handed(w)), { kind = "proj", op = "candidates" }, "its choices asked")
	has(textOf(m.node(ADD)), "Add project", "the page")
	eq(m.node(ADD .. "/pick/line/select").attrs.role, "combobox", "a native select")
	has(textOf(m.node(ADD .. "/pick/line/select")), "Looking for projects…", "while they come")
	write(w, "form", { adding = { busy = false, items = { { path = "/src/delta", name = "delta", group = "kata", detail = "~/src/delta" }, { path = "/src/eps", name = "eps", group = "kata" } } } })
	w.advance(2000)
	m.click(ADD .. "/pick/line/select")
	local menu = m.menus[ADD .. "/pick/line/select"]
	local labels = {}
	for _, r in menu.rows do
		table.insert(labels, if type(r) == "table" then r.label else r)
	end
	same(labels, { "delta · ~/src/delta", "eps", "-", "Other folder…" }, "each checkout, then Other folder…")
	m.pick(ADD .. "/pick/line/select", "/src/delta")
	m.type(ADD .. "/label/input", "Delta")
	m.click(ADD .. "/actions/go")
	same(last(handed(w)), { kind = "proj", op = "add", path = "/src/delta", label = "Delta" }, "handed over")
	eq(m.node(ADD .. "/actions/go").attrs["aria-busy"], "true", "busy")
	local n = #handed(w)
	eq(m.node(ADD .. "/actions/go").attrs.disabled, "true", "a second press can't land: Add is disabled")
	m.submit(ADD .. "/label/input")
	eq(#handed(w), n, "nothing sent twice")
	-- the same request from elsewhere while it's on its way: the window half refuses it
	m.spec.event({ key = "x", ev = "proj", value = encode({ op = "add", path = "/src/delta" }) }, w.cx)
	eq(#handed(w), n, "refused")
	eq(last(w.toasts).text, "That's already on its way", "said")
end, SIDEBAR)

case("Add project: Other folder… takes a typed path; an empty one or a name too long is refused in place, focused, sending nothing; Esc and Cancel drop the drafts", function(w)
	local m = scene(w, "form", { adding = { busy = false, items = {} } }, "add")
	eq(#handed(w), 0, "its choices are in: nothing asked")
	has(textOf(m.node(ADD .. "/pick/line/select")), "Other folder…", "with no choice, Other folder…")
	m.click(ADD .. "/actions/go")
	has(textOf(m.node(ADD .. "/path")), "Type the path of the project's checkout", "refused in place")
	eq(m.node(ADD .. "/path/error").attrs.role, "alert", "announced")
	eq(m.node(ADD .. "/path/input").attrs["aria-invalid"], "true", "marked")
	eq(m.focused, ADD .. "/path/input", "focus on the field")
	m.type(ADD .. "/path/input", "~/src/zeta")
	eq(m.node(ADD .. "/path/error"), nil, "typing clears it")
	m.type(ADD .. "/label/input", string.rep("n", 201))
	m.submit(ADD .. "/label/input")
	has(textOf(m.node(ADD .. "/label")), "A name is at most 200 bytes", "too long")
	eq(m.focused, ADD .. "/label/input", "focused")
	eq(#handed(w), 0, "nothing sent")
	-- Esc cancels: the drafts go, the Overview shows
	m.focus(ADD .. "/path/input")
	yes(m.press("escape"), "Esc taken")
	eq(m.node("shell/body/rail/overview").attrs["aria-current"], "page", "back on the Overview")
	m.click("shell/body/rail/add")
	eq(m.node(ADD .. "/path/input").value, "", "its path gone")
	m.type(ADD .. "/path/input", "~/src/zeta")
	m.click(ADD .. "/actions/cancel")
	m.click("shell/body/rail/add")
	eq(m.node(ADD .. "/path/input").value, "", "Cancel too")
	eq(#handed(w), 0, "neither sent anything")
end, SIDEBAR)

case("Add project: drafts outlive polls; a failed add shows why and focuses its field, keeping them; a success says so, clears them and opens the project", function(w)
	local m = scene(w, "form", { adding = { busy = false, items = {} } }, "add")
	m.type(ADD .. "/path/input", "~/src/zeta")
	m.type(ADD .. "/label/input", "Zeta")
	write(w, "form-synced-bad", { adding = { busy = false, items = {} } })
	w.advance(2000)
	eq(m.node(ADD .. "/path/input").value, "~/src/zeta", "the draft through a poll")
	m.click(ADD .. "/actions/go")
	same(last(handed(w)), { kind = "proj", op = "add", path = "~/src/zeta", label = "Zeta" }, "handed over")
	write(w, "form", { adding = { busy = false, items = {} }, added = { busy = true, path = "~/src/zeta" } })
	w.advance(2000)
	eq(m.node(ADD .. "/actions/go").attrs["aria-busy"], "true", "busy while the host adds it")
	write(w, "form", { adding = { busy = false, items = {} }, added = { busy = false, path = "~/src/zeta", error = "~/src/zeta is no repo's checkout" } })
	w.advance(2000)
	has(textOf(m.node(ADD .. "/outcome")), "Can't add that project: ~/src/zeta is no repo's checkout", "why")
	eq(m.node(ADD .. "/outcome/error").attrs.role, "alert", "announced")
	eq(m.focused, ADD .. "/path/input", "focus on its field")
	eq(m.node(ADD .. "/path/input").value, "~/src/zeta", "kept, to fix")
	m.focus(ADD .. "/label/input")
	w.advance(2000)
	eq(m.focused, ADD .. "/label/input", "the same error doesn't take focus again")
	m.type(ADD .. "/path/input", "~/src/alpha")
	m.click(ADD .. "/actions/go")
	write(w, "form", { adding = { busy = false, items = {} }, added = { busy = false, path = "~/src/alpha", dir = ALPHA, name = "Zeta", kata = "alpha" } })
	w.advance(2000)
	has(textOf(m.node(ADD .. "/outcome")), "Added Zeta · kata project alpha. Open Zeta", "said, with Open")
	eq(m.node(ADD .. "/path/input").value, "", "its drafts gone")
	m.click(ADD .. "/outcome/open")
	eq(m.node("shell/body/rail/" .. A).attrs["aria-current"], "page", "Open shows it")
end, SIDEBAR)

case("Add project: kata's warning and a project listed already say so; an unlisted loop's Add hands its own checkout over", function(w)
	local m = scene(w, "form", { adding = { busy = false, items = {}, error = "kata projects: not found" }, added = { busy = false, path = "/src/x", dir = BETA, name = "beta", warning = "kata init failed: name taken" } }, "add")
	has(textOf(m.node(ADD)), "kata's projects aren't listed: kata projects: not found", "kata's listing")
	has(textOf(m.node(ADD .. "/outcome")), "Added beta; kata isn't set up: kata init failed: name taken", "the missing prerequisite")
	write(w, "form", { added = { busy = false, path = "/src/x", dir = BETA, name = "beta", already = true } })
	w.advance(2000)
	has(textOf(m.node(ADD .. "/outcome")), "beta is listed already.", "listed already")
	m.click("shell/body/rail/overview")
	local gamma = PAGE .. "/cards/%2Fr%2Fgamma/controls/buttons/add"
	m.click(gamma)
	same(last(handed(w)), { kind = "proj", op = "add", path = GAMMA, label = "" }, "gamma's own checkout")
end, SIDEBAR)

-- ---- a project's management

case("Set up: the card's Set up opens the project's panel with towerView's suggestions; an empty check is refused; Set up hands check and project over; Running… while it runs", function(w)
	local m = scene(w, "form")
	m.click(PAGE .. "/cards/" .. B .. "/head/fold")
	m.click(PAGE .. "/cards/" .. B .. "/controls/buttons/setup")
	eq(m.node("shell/body/rail/" .. B).attrs["aria-current"], "page", "beta's page")
	local panel = MANAGE .. "/setup"
	eq(m.node(panel .. "/check/input").value, "bun test", "the suggested check")
	eq(m.node(panel .. "/project/input").value, "beta", "the suggested kata project")
	eq(m.focused, panel .. "/check/input", "focus on the check")
	m.type(panel .. "/check/input", "  ")
	m.submit(panel .. "/check/input")
	has(textOf(m.node(panel .. "/check")), "Type a check command first", "refused")
	eq(#handed(w), 0, "nothing sent")
	m.type(panel .. "/check/input", "bun test/check.js")
	m.type(panel .. "/project/input", "beta-two")
	m.click(panel .. "/actions/go")
	same(last(handed(w)), { kind = "proj", op = "setup", dir = BETA, check = "bun test/check.js", project = "beta-two" }, "handed over")
	write(w, "form", { setups = { [BETA] = { busy = true } } })
	w.advance(2000)
	has(textOf(m.node(panel)), "Running roundhouse init…", "running")
	eq(m.node(panel .. "/actions/go").attrs["aria-busy"], "true", "Set up busy")
	eq(m.node(panel .. "/check/input").value, "bun test/check.js", "its draft kept")
end, SIDEBAR)

case("Set up: init's refusal of the kata project focuses that field; the outcome lists what it wrote, its notes, warnings and next steps; Dismiss hands setup-done over", function(w)
	local m = scene(w, "form", nil, BETA)
	local panel = MANAGE .. "/setup"
	m.click(MANAGE .. "/buttons/setup")
	m.click(panel .. "/actions/go")
	same(last(handed(w)), { kind = "proj", op = "setup", dir = BETA, check = "bun test", project = "beta" }, "the suggestions as they are")
	write(w, "form", { setups = { [BETA] = { error = "kata project beta is another checkout's", field = "project", wrote = {}, notes = {}, warnings = {}, next = {} } } })
	w.advance(2000)
	has(textOf(m.node(panel .. "/project")), "kata project beta is another checkout's", "under the project field")
	eq(m.focused, panel .. "/project/input", "focused")
	write(w, "form-setup", { setups = { [BETA] = { wrote = { ".roundhouse.json" }, notes = { "budget: none" }, warnings = { "kata isn't on PATH for omp" }, next = { "Commit .roundhouse.json" } } } })
	w.advance(2000)
	has(textOf(m.node(panel)), "roundhouse init wrote: .roundhouse.json Commit them on a branch and merge it to main (README › Set up a project). Roundhouse commits nothing. budget: none kata isn't on PATH for omp Next: Commit .roundhouse.json Dismiss", "the outcome")
	eq(m.node(panel .. "/check"), nil, "no form once set up")
	m.click(panel .. "/outcome/dismiss")
	same(last(handed(w)), { kind = "proj", op = "setup-done", dir = BETA }, "Dismiss")
end, SIDEBAR)

case("Set up with a kata project .kata.toml binds: its field is disabled and the request carries no project; Esc closes the panel, sending nothing", function(w)
	local m = scene(w, "form-bound", nil, BETA)
	m.click(MANAGE .. "/buttons/setup")
	local panel = MANAGE .. "/setup"
	eq(m.node(panel .. "/project/input").attrs.disabled, "true", "disabled")
	has(textOf(m.node(panel .. "/project")), "Bound by .kata.toml.", "said")
	m.click(panel .. "/actions/go")
	same(last(handed(w)), { kind = "proj", op = "setup", dir = BETA, check = "bun test" }, "no project")
	local n = #handed(w)
	write(w, "form-bound")
	w.advance(2000)
	m.focus(panel .. "/check/input")
	m.press("escape")
	eq(m.node(panel), nil, "closed")
	eq(#handed(w), n, "nothing sent")
end, SIDEBAR)

case("Remove asks in place with Cancel focused; Esc and Cancel send nothing; Remove hands it over; a failed write shows on the page", function(w)
	local m = scene(w, "form", nil, ALPHA)
	m.click(MANAGE .. "/buttons/remove")
	has(textOf(m.node(MANAGE .. "/remove")), "Remove alpha from Roundhouse? Only the list changes: its checkout, its kata project and a loop running there are untouched.", "asks")
	eq(m.node(MANAGE .. "/remove").attrs.role, "alertdialog", "a dialog")
	eq(m.focused, MANAGE .. "/remove/actions/cancel", "Cancel focused")
	m.press("escape")
	eq(m.node(MANAGE .. "/remove"), nil, "Esc")
	m.click(MANAGE .. "/buttons/remove")
	m.click(MANAGE .. "/remove/actions/cancel")
	eq(#handed(w), 0, "nothing sent")
	m.click(MANAGE .. "/buttons/remove")
	m.click(MANAGE .. "/remove/actions/go")
	same(last(handed(w)), { kind = "proj", op = "remove", dir = ALPHA }, "handed over")
	write(w, "form", { ops = { ["remove " .. ALPHA] = { error = "kv.json: permission denied" } } })
	w.advance(2000)
	has(textOf(m.node(MANAGE)), "Can't remove it: kv.json: permission denied", "the failure")
	write(w, "form-gone")
	w.advance(2000)
	eq(m.node("shell/body/rail/overview").attrs["aria-current"], "page", "once it's gone: the Overview")
end, SIDEBAR)

case("Sync now beside its source's state; busy while it syncs; its failure is an alert; Move up and down are disabled at the ends and hand the step over", function(w)
	local m = scene(w, "form", nil, ALPHA)
	has(textOf(m.node(MANAGE .. "/buttons")), "Synced 2m ago Sync now Move up Move down Settings Remove…", "the row")
	m.click(MANAGE .. "/buttons/sync")
	same(last(handed(w)), { kind = "proj", op = "sync", dir = ALPHA }, "Sync now")
	eq(m.node(MANAGE .. "/buttons/sync").attrs["aria-busy"], "true", "busy")
	write(w, "form-synced-bad", { syncFailed = { [ALPHA] = "roundhouse sync exited 1: tracker said 401" } })
	w.advance(2000)
	has(textOf(m.node(MANAGE)), "tracker said 401 Sync now", "the failed pass's state")
	eq(m.node(MANAGE .. "/sync-failed").attrs.role, "alert", "the failure announced")
	eq(m.node(MANAGE .. "/buttons/up").attrs.disabled, "true", "first: no Move up")
	eq(m.node(MANAGE .. "/buttons/up").attrs.title, "It's first", "saying why")
	m.click(MANAGE .. "/buttons/down")
	same(last(handed(w)), { kind = "proj", op = "move", dir = ALPHA, by = 1 }, "Move down")
	m.spec.event({ key = "x", ev = "proj", value = encode({ op = "move", dir = ALPHA, by = -1 }) }, w.cx)
	eq(last(w.toasts).text, "It's already first", "the window half refuses a step past the end")
end, SIDEBAR)

case("the window half checks what a form sends: a project no longer listed, a check left out, a malformed body, unknown fields", function(w)
	local m = scene(w, "form")
	local function ev(kind: string, body: any)
		m.spec.event({ key = "x", ev = kind, value = if type(body) == "string" then body else encode(body) }, w.cx)
	end
	ev("proj", { op = "setup", dir = ALPHA, check = "x" })
	eq(last(w.toasts).text, "That project is set up already", "alpha is")
	ev("proj", { op = "setup", dir = BETA, check = "" })
	eq(last(w.toasts).text, "Type a check command first", "an empty check")
	ev("proj", { op = "remove", dir = GAMMA })
	eq(last(w.toasts).text, "That project isn't listed", "gamma isn't")
	ev("proj", { op = "sync", dir = "/r/nowhere" })
	eq(last(w.toasts).text, "That project is no longer listed", "nowhere")
	ev("proj", { op = "rm-rf", dir = ALPHA })
	eq(last(w.toasts).text, "That isn't something the dashboard does", "no such op")
	local toasts = #w.toasts
	ev("proj", "{not json")
	ev("proj", { dir = ALPHA })
	eq(#w.toasts, toasts, "malformed: nothing said or done")
	eq(#handed(w), 0, "nothing handed")
	ev("proj", { op = "sync", dir = ALPHA, argv = { "rm", "-rf" }, cwd = "/" })
	same(last(handed(w)), { kind = "proj", op = "sync", dir = ALPHA }, "only the request's own fields go on")
end, SIDEBAR)

-- ---- Settings

case("Settings: the rail opens it on Global, asking for that page; Reading… until it's in; a project's Settings and the page select read another", function(w)
	local m = scene(w, "form")
	m.click("shell/body/rail/settings")
	same(last(handed(w)), { kind = "pref", op = "read", page = "global" }, "Global read")
	has(textOf(m.node(SET)), "Reading the settings…", "until it's in")
	write(w, "form", { settings = settings("global") })
	w.advance(2000)
	has(textOf(m.node(SET)), "Your user config: every project reads it", "Global's scope")
	local gp = row("models@global", "model.generatorPreset@global")
	has(textOf(m.node(gp .. "/head")), "Generator preset Set here ?", "a model preset, set in the user config")
	eq(textOf(m.node(gp .. "/default")), "Default: not set", "what it falls back to")
	m.click(SET .. "/head/page")
	local pages = {}
	for _, r in m.menus[SET .. "/head/page"].rows do
		table.insert(pages, r.label)
	end
	same(pages, { "Global (your user config)", "alpha", "beta" }, "Global and each listed project")
	m.pick(SET .. "/head/page", ALPHA)
	same(last(handed(w)), { kind = "pref", op = "read", page = ALPHA }, "alpha read")
	has(textOf(m.node(SET)), "Reading the settings…", "until alpha's is in")
	m.click("shell/body/rail/" .. A)
	m.click(MANAGE .. "/buttons/settings")
	same(last(handed(w)), { kind = "pref", op = "read", page = ALPHA }, "a project's Settings reads its page")
	eq(m.node("shell/body/rail/settings").attrs["aria-current"], "page", "on the Settings page")
end, SIDEBAR)

case("Settings rows: a switch, a choice keeping a value its schema doesn't list, a number and a text field, each a native control; a change is handed over as the row's set; the hint is a tooltip; Set here and Reset", function(w)
	local m = scene(w, "form", { settings = settings(ALPHA) }, "settings")
	m.click(SET .. "/head/page")
	m.pick(SET .. "/head/page", ALPHA)
	local push = row("publishing@/r/alpha", "push@/r/alpha")
	eq(m.node(push .. "/c/switch").attrs.role, "switch", "a switch")
	eq(m.node(push .. "/c/switch").attrs["aria-checked"], "true", "on, its default")
	m.click(push .. "/c/switch")
	same(last(handed(w)), { kind = "pref", op = "set", id = "push@/r/alpha", value = "false" }, "switched off")
	-- keepAwake: hibernate, which the schema doesn't list, stays an option, current
	local keep = row("budget@/r/alpha", "keepAwake@/r/alpha") .. "/c/select"
	eq(textOf(m.node(keep)), "hibernate (current)", "the unknown value shown")
	m.click(keep)
	local opts = {}
	for _, r in m.menus[keep].rows do
		table.insert(opts, r.label)
	end
	same(opts, { "Off", "No idle sleep", "Display on too", "No sleep at all", "hibernate (current)" }, "every choice, and it")
	m.pick(keep, "display")
	same(last(handed(w)), { kind = "pref", op = "set", id = "keepAwake@/r/alpha", value = "display" }, "a choice")
	-- the evaluator preset is set in this project's file: Set here, Reset back to what it falls back to
	local preset = row("models@/r/alpha", "model.evaluatorPreset@/r/alpha")
	has(textOf(m.node(preset .. "/head")), "Evaluator preset Set here ?", "set here")
	eq(textOf(m.node(preset .. "/default")), "Default: not set", "what it falls back to")
	eq(m.node(preset .. "/c/f/input").value, "deep", "its value")
	eq(m.node(preset .. "/reset").attrs.title, "Back to Default: not set", "Reset says to what")
	m.click(preset .. "/reset")
	same(last(handed(w)), { kind = "pref", op = "reset", id = "model.evaluatorPreset@/r/alpha" }, "Reset")
	-- a generator preset the user config sets: the project row falls back to it
	local gen = row("models@/r/alpha", "model.generatorPreset@/r/alpha")
	eq(m.node(gen .. "/c/f/input").attrs.placeholder, "fast", "the inherited value as its placeholder")
	has(textOf(m.node(gen)), "Global: fast", "and beside it")
	eq(m.node(gen .. "/reset"), nil, "no Reset: not set here")
	-- MCP servers, where configurable (a project's)
	local mcp = row("mcp@/r/alpha", "mcpServers@/r/alpha")
	eq(m.node(mcp .. "/c/f/input").attrs.placeholder, "Every server omp finds (comma-separated to limit)", "MCP servers")
	-- the hint: a tooltip on ?, shown on keyboard focus
	local tip = gen .. "/head/tip"
	eq(m.node(tip), nil, "no tooltip until asked")
	m.focus(gen .. "/head/info")
	eq(m.node(tip).attrs.role, "tooltip", "a tooltip on keyboard focus")
	eq(m.node(tip).layer, "tooltip", "in the tooltip layer")
	eq(m.node(tip).anchor, gen .. "/head/info", "on ?")
	eq(m.node(gen .. "/head/info").attrs["aria-expanded"], "true", "said")
	has(textOf(m.node(tip)), "omp model preset (modelPresets) generator sessions start on", "its hint")
	m.event(gen .. "/head/info", "blur")
	eq(m.node(tip), nil, "gone on blur")
	m.event(gen .. "/head/info", "pointerenter")
	yes(m.node(tip), "shown under the pointer")
	m.focus(row("models@/r/alpha", "model.default@/r/alpha") .. "/head/info")
	eq(m.node(tip), nil, "one at a time")
end, SIDEBAR)

case("Settings: a text draft outlives polls; Save hands it over, Saving… until the row reads it, then the draft goes; a refusal keeps it, shows why and focuses the field", function(w)
	local m = scene(w, "form", { settings = settings(ALPHA) }, "settings")
	m.click(SET .. "/head/page")
	m.pick(SET .. "/head/page", ALPHA)
	local check = row("checks@/r/alpha", "check@/r/alpha")
	local input = check .. "/c/f/input"
	m.type(input, "bun test --bail")
	eq(m.node(check .. "/c/a/save").tag, "button", "Save once it differs")
	write(w, "form-synced-bad", { settings = settings(ALPHA) })
	w.advance(2000)
	eq(m.node(input).value, "bun test --bail", "the draft through a poll")
	m.submit(input)
	same(last(handed(w)), { kind = "pref", op = "set", id = "check@/r/alpha", value = "bun test --bail" }, "↵ saves")
	write(w, "form", { settings = settings(ALPHA, { ["check@/r/alpha"] = { saving = true } }) })
	w.advance(2000)
	has(textOf(m.node(check)), "Saving…", "saving")
	eq(m.node(check .. "/c/a/save").attrs["aria-busy"], "true", "Save busy")
	-- refused: the row keeps the file's value and says why; the draft stays
	write(w, "form", { settings = settings(ALPHA, { ["check@/r/alpha"] = { warning = "roundhouse config exited 1: .roundhouse.json has local changes on main: permission denied" } }) })
	w.advance(2000)
	has(textOf(m.node(check)), "permission denied", "why")
	eq(m.node(check .. "/c/f/error").attrs.role, "alert", "announced")
	eq(m.focused, input, "focus on the field")
	eq(m.node(input).value, "bun test --bail", "the draft kept")
	-- again: this time it takes
	m.submit(input)
	write(w, "form", { settings = settings(ALPHA, { ["check@/r/alpha"] = { saving = true } }) })
	w.advance(2000)
	local v = settings(ALPHA)
	for _, s in v.sections do
		for _, r in s.rows do
			if r.id == "check@/r/alpha" then
				r.control = table.clone(r.control)
				r.control.value = "bun test --bail"
			end
		end
	end
	write(w, "form", { settings = v })
	w.advance(2000)
	eq(m.node(input).value, "bun test --bail", "the file's value")
	eq(m.node(check .. "/c/actions"), nil, "no draft: nothing to save")
	-- Revert drops a draft, sending nothing
	local n = #handed(w)
	m.type(input, "make")
	m.click(check .. "/c/a/revert")
	eq(m.node(input).value, "bun test --bail", "reverted")
	eq(#handed(w), n, "nothing sent")
end, SIDEBAR)

case("Settings: a number out of its range or not whole is refused in place, focused, sending nothing; one in range is handed over; an unset field left empty stays unset", function(w)
	local m = scene(w, "form", { settings = settings(ALPHA) }, "settings")
	m.click(SET .. "/head/page")
	m.pick(SET .. "/head/page", ALPHA)
	local prio = row("intake@/r/alpha", "intake.defaultPriority@/r/alpha")
	local input = prio .. "/c/f/input"
	eq(m.node(input).attrs.inputmode, "numeric", "a number field")
	has(textOf(m.node(prio)), "0–4", "its range")
	local rounds = row("budget@/r/alpha", "limits.rounds@/r/alpha")
	has(textOf(m.node(rounds)), "1 or more", "a range with no top")
	local n = #handed(w)
	m.type(input, "2.5")
	m.submit(input)
	has(textOf(m.node(prio)), "Type a whole number", "not whole")
	eq(m.focused, input, "focused")
	m.type(input, "9")
	m.submit(input)
	has(textOf(m.node(prio)), "At most 4", "past its max")
	m.type(rounds .. "/c/f/input", "0")
	m.submit(rounds .. "/c/f/input")
	has(textOf(m.node(rounds)), "At least 1", "under its min")
	eq(m.focused, rounds .. "/c/f/input", "that one focused")
	eq(#handed(w), n, "nothing sent")
	m.type(input, " 3 ")
	m.submit(input)
	same(last(handed(w)), { kind = "pref", op = "set", id = "intake.defaultPriority@/r/alpha", value = "3" }, "in range")
	local lock = row("checks@/r/alpha", "lock@/r/alpha") .. "/c/f/input"
	n = #handed(w)
	m.type(lock, "x")
	m.type(lock, "")
	m.submit(lock)
	eq(#handed(w), n, "left empty: stays unset")
	-- the window half checks the same, whatever sends it
	m.spec.event({ key = "x", ev = "pref", value = encode({ op = "set", id = "intake.defaultPriority@/r/alpha", value = "50" }) }, w.cx)
	eq(last(w.toasts).text, "At most 4", "out of range")
	m.spec.event({ key = "x", ev = "pref", value = encode({ op = "set", id = "keepAwake@/r/alpha", value = "hibernate2" }) }, w.cx)
	eq(last(w.toasts).text, "Pick one of its choices", "not a choice")
	m.spec.event({ key = "x", ev = "pref", value = encode({ op = "reset", id = "limits.noProgress@/r/alpha" }) }, w.cx)
	eq(last(w.toasts).text, "It isn't set here", "nothing to reset")
	m.spec.event({ key = "x", ev = "pref", value = encode({ op = "set", id = "nope@/r/alpha", value = "1" }) }, w.cx)
	eq(last(w.toasts).text, "That setting can't change now", "no such row")
	m.spec.event({ key = "x", ev = "pref", value = encode({ op = "set", id = "push@/r/alpha", value = "yes" }) }, w.cx)
	eq(last(w.toasts).text, "A switch is on or off", "a switch")
	m.spec.event({ key = "x", ev = "pref", value = encode({ op = "read", page = GAMMA }) }, w.cx)
	eq(last(w.toasts).text, "That project is no longer listed", "an unlisted page")
end, SIDEBAR)

case("Settings: Turn on routing stays disabled until its three tiers hold something, then hands them over as drafts; drafts go once it took", function(w)
	local m = scene(w, "form", { settings = settings("global") }, "settings")
	m.click("shell/body/rail/settings")
	local on = row("routing@global", "route-on@global") .. "/c/act"
	eq(m.node(on).attrs.disabled, "true", "disabled")
	eq(m.node(on).attrs.title, "Fill in Light tier model, Standard tier model, Heavy tier model first.", "saying what")
	for t, v in { light = "@smol", standard = "@default", heavy = "@slow" } do
		m.type(row("routing@global", `route.tiers.{t}@global`) .. "/c/f/input", v)
	end
	write(w, "form", { settings = settings("global") })
	w.advance(2000)
	eq(m.node(on).attrs.disabled, nil, "enabled once all three hold something")
	m.click(on)
	same(last(handed(w)), { kind = "pref", op = "act", id = "route-on@global", drafts = { ["route.tiers.light@global"] = "@smol", ["route.tiers.standard@global"] = "@default", ["route.tiers.heavy@global"] = "@slow" } }, "the drafts")
	write(w, "form", { settings = settings("global", { ["route-on@global"] = { saving = true } }) })
	w.advance(2000)
	write(w, "form", { settings = settings("global") })
	w.advance(2000)
	eq(m.node(row("routing@global", "route.tiers.light@global") .. "/c/f/input").value, "", "the drafts gone once it took")
end, SIDEBAR)

case("Settings: a task whose name runs long keeps every node key within Tern's 128 bytes, its Remove asking in place with Cancel focused", function(w)
	local long = string.rep("nightly-dependency-refresh-", 3)
	local st = settings(ALPHA)
	table.insert(st.sections, { id = `task.{long}@/r/alpha`, title = long, rows = {
		{ id = `tasks.{long}.issue.labels@/r/alpha`, label = "Issue labels", hint = "Labels the issue gets.", changed = true, reset = true, defaultLabel = "Default: none", control = { k = "text", value = "chore", placeholder = "None" } },
		{ id = `task-remove.{long}@/r/alpha`, label = "Remove task", hint = "Removes it.", confirm = { label = `Remove {long}?`, hint = "Press Remove again", button = "Remove" }, control = { k = "action", act = "task-remove", label = "Remove…" } },
	} })
	local m = scene(w, "form", { settings = st }, "settings")
	m.click(SET .. "/head/page")
	m.pick(SET .. "/head/page", ALPHA)
	local sec = `task.{long}@/r/alpha`
	local labels = row(sec, `tasks.{long}.issue.labels@/r/alpha`)
	m.type(labels .. "/c/f/input", "chore, deps")
	yes(m.node(labels .. "/c/a/save"), "its Save, keyed whole")
	local remove = row(sec, `task-remove.{long}@/r/alpha`)
	m.click(remove .. "/c/act")
	eq(m.focused, remove .. "/c/k/a/cancel", "Cancel focused")
	m.click(remove .. "/c/k/a/go")
	same(last(handed(w)), { kind = "pref", op = "act", id = `task-remove.{long}@/r/alpha`, drafts = {} }, "Remove handed over")
	for _, k in m.tabbable() do
		yes(#k <= 128, `{k} within 128 bytes`)
	end
end, SIDEBAR)

case("keyboard: the Add form's controls are in reading order (choice, Refresh, folder, name, Add, Cancel); ↑ on the choice steps it", function(w)
	local m = scene(w, "form", { adding = { busy = false, items = { { path = "/src/delta", name = "delta" } } } }, "add")
	m.click(ADD .. "/pick/line/select")
	m.pick(ADD .. "/pick/line/select", "\0other")
	local order = {}
	for _, k in m.tabbable() do
		if string.sub(k, 1, #ADD) == ADD then
			table.insert(order, string.sub(k, #ADD + 2))
		end
	end
	same(order, { "pick/line/select", "pick/line/refresh", "path/input", "label/input", "actions/go", "actions/cancel" }, "reading order")
	eq(m.focused, ADD .. "/path/input", "Other folder… gives the path field focus")
	m.focus(ADD .. "/pick/line/select")
	m.press("up")
	eq(textOf(m.node(ADD .. "/pick/line/select")), "delta", "↑ on the select steps to the choice before")
end, SIDEBAR)

-- ---- roundhouse's side: the dashboard runs what the forms ask

-- roundhouse's host half with alpha and beta listed, its watcher's first answer `fixture`, and a block open in pane 5
local function host(w: any, fixture: string): (any, any)
	w.respond(function(call)
		return if table.find(call.argv, "supervise") then { status = 0, stdout = '{"projects":[]}' } else nil
	end)
	w.kv.set("projects", { { path = ALPHA }, { path = BETA } })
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

local function work(w: any): any
	return decode(w.files[FILE]).work
end

local function args(call: any): { string }
	return { table.unpack(call.argv, 3) }
end

-- Answers every call still waiting: a config view with the view fixture, anything else with success.
local function answerRest(w: any)
	for _, c in w.calls do
		if not c.answered then
			w.reply(c, if table.find(c.argv, "view") then { status = 0, stdout = FIXTURES.view } else { status = 0 })
		end
	end
	w.flush()
end

local function listed(w: any): { string }
	local out = {}
	for _, p in decode(w.store.projects) do
		table.insert(out, p.path)
	end
	return out
end

case("the dashboard runs Add project's requests with roundhouse project: its choices, then an add binding kata and listing it; listed already; a kv write that's denied lists nothing", function(w)
	local _, b = host(w, "form")
	ask(b, { kind = "proj", op = "candidates" })
	local c = w.callsWith("candidates")[1]
	same(args(c), { "project", "candidates", "--listed", ALPHA, "--listed", BETA, GAMMA }, "listed ones and the found loop left out")
	eq(work(w).adding.busy, true, "busy")
	w.reply(c, { status = 0, stdout = encode({ items = { { path = "/src/delta", name = "delta", group = "kata", detail = "~/src/delta" } }, error = nil }) })
	w.flush()
	same(work(w).adding, { busy = false, items = { { path = "/src/delta", name = "delta", group = "kata", detail = "~/src/delta" } } }, "its choices in the file")
	ask(b, { kind = "proj", op = "add", path = " /src/delta ", label = "Delta" })
	local add = w.callsWith("add")[1]
	same(args(add), { "project", "add", "/src/delta" }, "project add, trimmed")
	eq(work(w).added.busy, true, "busy")
	ask(b, { kind = "proj", op = "add", path = "/src/delta" })
	eq(#w.callsWith("add"), 1, "one at a time")
	w.reply(add, { status = 0, stdout = encode({ path = "/src/delta", name = "delta", kata = "delta" }) })
	w.flush()
	same(listed(w), { ALPHA, BETA, "/src/delta" }, "listed")
	eq(decode(w.store.projects)[3].name, "Delta", "under its name")
	local a = work(w).added
	same({ a.busy, a.dir, a.name, a.kata, a.already, a.error }, { false, "/src/delta", "Delta", "delta", false, nil }, "said")
	ask(b, { kind = "proj", op = "add", path = ALPHA })
	w.reply(w.callsWith("add")[2], { status = 0, stdout = encode({ path = ALPHA, name = "alpha" }) })
	w.flush()
	eq(work(w).added.already, true, "listed already")
	eq(#listed(w), 3, "not twice")
	-- the kv store refuses the write
	w.kvReadOnly = true
	ask(b, { kind = "proj", op = "add", path = "/src/eps" })
	w.reply(w.callsWith("add")[3], { status = 0, stdout = encode({ path = "/src/eps", name = "eps" }) })
	w.flush()
	has(work(w).added.error, "Permission denied", "why")
	eq(#listed(w), 3, "nothing listed")
	w.kvReadOnly = false
	-- project add's own refusal
	ask(b, { kind = "proj", op = "add", path = "/nowhere" })
	w.reply(w.callsWith("add")[4], { status = 1, stdout = encode({ error = "/nowhere is no repo's checkout" }) })
	w.flush()
	eq(work(w).added.error, "/nowhere is no repo's checkout", "its refusal")
end)

case("the dashboard runs Set up with roundhouse project setup: its outcome in the file; init's refusal of the name names its field and opens no overlay; setup-done drops it", function(w)
	local _, b = host(w, "form")
	ask(b, { kind = "proj", op = "setup", dir = BETA, check = "bun test", project = "beta-two" })
	local s = w.callsWith("setup")[1]
	same(args(s), { "project", "setup", BETA, "--check", "bun test", "--project", "beta-two" }, "init's argv")
	eq(work(w).setups[BETA].busy, true, "running")
	w.reply(s, { status = 1, stdout = encode({ ok = false, error = "kata project beta-two is another checkout's", field = "project" }) })
	w.flush()
	eq(work(w).setups[BETA].field, "project", "the field it refused")
	eq(work(w).setups[BETA].error, "kata project beta-two is another checkout's", "why")
	eq(b.state.dialog, nil, "no overlay opened")
	ask(b, { kind = "proj", op = "setup", dir = BETA, check = "bun test", project = "beta" })
	w.reply(w.callsWith("setup")[2], { status = 0, stdout = encode({ ok = true, wrote = { ".roundhouse.json" }, notes = { "budget: none" }, warnings = {}, next = { "Commit it" } }) })
	w.flush()
	same(work(w).setups[BETA], { wrote = { ".roundhouse.json" }, notes = { "budget: none" }, warnings = {}, next = { "Commit it" } }, "the outcome")
	ask(b, { kind = "proj", op = "setup-done", dir = BETA })
	eq(work(w).setups[BETA], nil, "dismissed")
	ask(b, { kind = "proj", op = "setup", dir = ALPHA, check = "x" })
	eq(#w.callsWith("setup"), 2, "a set-up project: nothing ran")
	eq(last(w.toasts).text, "That project no longer offers it", "said")
end)

case("the dashboard removes, syncs and moves as its own buttons do: a denied kv write is the remove's error; a failed sync its syncFailed", function(w)
	local _, b = host(w, "form")
	ask(b, { kind = "proj", op = "move", dir = ALPHA, by = 1 })
	same(listed(w), { BETA, ALPHA }, "moved down")
	ask(b, { kind = "proj", op = "sync", dir = ALPHA })
	local sync = w.callsWith("sync")[1]
	eq(sync.cwd, ALPHA, "in the project")
	eq(work(w).syncing[ALPHA], true, "syncing")
	ask(b, { kind = "proj", op = "sync", dir = ALPHA })
	eq(#w.callsWith("sync"), 1, "one at a time")
	w.reply(sync, { status = 1, stderr = "tracker said 401\n" })
	w.flush()
	has(work(w).syncFailed[ALPHA], "tracker said 401", "its failure")
	eq(work(w).syncing[ALPHA], nil, "done")
	ask(b, { kind = "proj", op = "sync", dir = BETA })
	eq(#w.callsWith("sync"), 1, "beta has no source")
	w.kvReadOnly = true
	ask(b, { kind = "proj", op = "remove", dir = ALPHA })
	has(work(w).ops["remove " .. ALPHA].error, "Permission denied", "a denied write")
	w.kvReadOnly = false
	ask(b, { kind = "proj", op = "remove", dir = ALPHA })
	same(listed(w), { BETA }, "removed")
	eq(work(w).ops["remove " .. ALPHA], nil, "its error gone")
	eq(#w.callsWith("--forget"), 1, "its snapshot entry forgotten")
	answerRest(w)
end)

case("the dashboard runs Settings with roundhouse config: the page read keeps its argv home; a set runs the row's own write in its repo, then reads again; a refusal is the row's warning", function(w)
	local _, b = host(w, "form")
	ask(b, { kind = "pref", op = "read", page = ALPHA })
	local view = w.callsWith("view")[1]
	same({ table.unpack(args(view), 1, 2) }, { "config", "view" }, "config view")
	eq(last(view.argv), ALPHA, "of alpha's page")
	eq(work(w).settings.busy, true, "reading")
	w.reply(view, { status = 0, stdout = FIXTURES.view })
	w.flush()
	local st = work(w).settings
	eq(st.page, ALPHA, "alpha's page")
	for _, s in st.sections do
		yes(string.find(s.id, "@/r/alpha", 1, true), "only its sections: " .. s.id)
	end
	lacks(w.files[FILE], "config\",\"set", "no argv in the file")
	local function rowOf(id: string): any
		for _, s in work(w).settings.sections do
			for _, r in s.rows do
				if r.id == id then
					return r
				end
			end
		end
		return nil
	end
	ask(b, { kind = "pref", op = "set", id = "limits.rounds@/r/alpha", value = "6" })
	local set = w.callsWith("set")[1]
	same(args(set), { "config", "set", "--project", "--text", "limits.rounds", "6" }, "its own write, project-scoped")
	eq(set.cwd, ALPHA, "in its repo")
	eq(rowOf("limits.rounds@/r/alpha").saving, true, "saving")
	w.reply(set, { status = 1, stderr = ".roundhouse.json has local changes on main\n" })
	w.flush()
	has(rowOf("limits.rounds@/r/alpha").warning, ".roundhouse.json has local changes on main", "the refusal on the row")
	eq(#w.callsWith("view"), 2, "read again")
	w.reply(w.callsWith("view")[2], { status = 0, stdout = FIXTURES.view })
	w.flush()
	has(rowOf("limits.rounds@/r/alpha").warning, "local changes", "kept through the read")
	-- a choice's Not set unsets, Reset unsets, a switch writes true
	ask(b, { kind = "pref", op = "reset", id = "model.evaluatorPreset@/r/alpha" })
	same(args(w.callsWith("unset")[1]), { "config", "unset", "--project", "model.evaluatorPreset" }, "Reset")
	w.reply(w.callsWith("unset")[1], { status = 0 })
	w.flush()
	w.reply(w.callsWith("view")[3], { status = 0, stdout = FIXTURES.view })
	w.flush()
	-- Global's writes are the user config's, in HOME
	ask(b, { kind = "pref", op = "read", page = "global" })
	w.reply(w.callsWith("view")[4], { status = 0, stdout = FIXTURES.view })
	w.flush()
	ask(b, { kind = "pref", op = "set", id = "push@global", value = "true" })
	local g = w.callsWith("set")[2]
	same(args(g), { "config", "set", "--user", "--text", "push", "true" }, "user-scoped")
	eq(g.cwd, "/home/u", "in HOME")
	w.reply(g, { status = 0 })
	w.flush()
	-- what the page no longer has, or a write past the bound, runs nothing
	local n = #w.calls
	ask(b, { kind = "pref", op = "set", id = "limits.rounds@/r/alpha", value = "6" })
	ask(b, { kind = "pref", op = "set", id = "push@global", value = string.rep("x", 5000) })
	ask(b, { kind = "pref", op = "act", id = "route-on@global", drafts = { ["route.tiers.light@global"] = "@smol" } })
	eq(#w.calls, n, "nothing ran")
	eq(last(w.toasts).text, "Fill in what it needs first", "Turn on routing without its tiers")
	answerRest(w)
end)

case("the dashboard runs Settings' actions: Turn on routing writes the three tiers as one route; the Name row renames in kv", function(w)
	local _, b = host(w, "form")
	ask(b, { kind = "pref", op = "read", page = "global" })
	w.reply(w.callsWith("view")[1], { status = 0, stdout = FIXTURES.view })
	w.flush()
	ask(b, { kind = "pref", op = "act", id = "route-on@global", drafts = { ["route.tiers.light@global"] = "@smol", ["route.tiers.standard@global"] = "@default", ["route.tiers.heavy@global"] = "@slow" } })
	local set = w.callsWith("route")[1]
	same(args(set), { "config", "set", "--user", "route", '{"tiers":{"light":"@smol","standard":"@default","heavy":"@slow"}}' }, "one route")
	w.reply(set, { status = 0 })
	w.flush()
	ask(b, { kind = "pref", op = "read", page = ALPHA })
	w.reply(w.callsWith("view")[3], { status = 0, stdout = FIXTURES.view })
	w.flush()
	ask(b, { kind = "pref", op = "set", id = "name@/r/alpha", value = " Alpha One " })
	eq(decode(w.store.projects)[1].name, "Alpha One", "renamed")
	ask(b, { kind = "pref", op = "reset", id = "name@/r/alpha" })
	eq(#w.callsWith("unset"), 0, "the Name row writes no config")
	answerRest(w)
end)

case("what the forms send through the window half is what the dashboard runs", function(w)
	local side = fake.world(fake.sources.packages[SIDEBAR])
	local m = scene(side, "form", nil, BETA)
	m.click(MANAGE .. "/buttons/setup")
	m.click(MANAGE .. "/setup/actions/go")
	local _, b = host(w, "form")
	b.event(side.events[#side.events].ev)
	same(args(w.callsWith("setup")[1]), { "project", "setup", BETA, "--check", "bun test", "--project", "beta" }, "Set up ran")
	w.reply(w.callsWith("setup")[1], { status = 0, stdout = encode({ ok = true, wrote = {}, notes = {}, warnings = {}, next = {} }) })
	w.flush()
end)
