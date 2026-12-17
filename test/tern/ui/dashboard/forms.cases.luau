--!strict
-- The dashboard block's forms (tern/ui/dashboard/forms.luau drawn by tern/ui/dashboard/main.luau, tern/host/dashboard.luau checking each request against
-- the answer as it is now, tern/host/projects.luau and tern/host/shell.luau running it) on the fake SDK, in one world: a press or a
-- submit in the block's pane (b.mount) leads to the roundhouse command the host runs, and what the command says comes back
-- drawn. The forms draw inside the one page (shell/page), reached from the head (Add project, the cog) or a project row's
-- menu (Project settings… → its page, Set up, an unlisted loop's Add). Add project (its choices, Other folder…, a name), a
-- project's page (Set up, Sync now, Move up and down, Remove, Settings) and Settings (a page per scope, each row's native
-- control, inheritance, Reset, routing drafts, a task's Remove); drafts that outlive polls; the checks before sending,
-- the host's refusals, permission denials and failed writes shown in place with focus on the field; cancellation; busy
-- submits that run nothing twice; keyboard order. FIXTURES `form*` are real towerView answers and `view` a real
-- `roundhouse config view` (test/tern/ui/dashboard/forms.fixtures.js).
local fake, FIXTURES = ...
local case, eq, same, yes, has, lacks = fake.case, fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local decode, encode = fake.jsonDecode, fake.jsonEncode

local ALPHA, BETA, GAMMA = "/r/alpha", "/r/beta", "/r/gamma"
local PAGE = "shell/page"
local HEAD = "shell/head/actions"
local TABLE = "shell/desk/loops/table"
local ADD = PAGE .. "/add"
local MANAGE = PAGE .. "/manage"
local SET = PAGE .. "/set"

-- A project row's key under the table.
local function rowKey(dir: string): string
	return `{TABLE}/{fake.kitPart(dir)}/row`
end

-- Picks `id` from dir's row menu.
local function pickRow(m: any, dir: string, id: string)
	local menu = rowKey(dir) .. "/acts/ctl/menu"
	m.click(menu)
	m.pick(menu, id)
end

-- The host with alpha and beta listed (gamma a loop found running, not listed), its watcher's first answer `fixture`, and
-- the block open in pane 5, on `entry`'s project settings page when given (nil: the dashboard): its mount, the block and
-- the watcher.
local function host(w: any, fixture: string, entry: string?): (any, any, any)
	w.respond(function(call)
		return if table.find(call.argv, "supervise") then { status = 0, stdout = '{"projects":[]}' } else nil
	end)
	w.kv.set("projects", { { path = ALPHA }, { path = BETA } })
	w.load("host")
	local b = w.open(5)
	w.flush()
	local watcher = w.children[1]
	w.say(watcher, FIXTURES[fixture])
	if entry then
		pickRow(b.mount, entry, "manage")
	end
	return b.mount, b, watcher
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

local function args(call: any): { string }
	return { table.unpack(call.argv, 3) }
end

-- Answers the first call still waiting that holds `word` in its argv.
local function reply(w: any, word: string, res: any): any
	for _, c in w.calls do
		if not c.answered and table.find(c.argv, word) then
			w.reply(c, res)
			w.flush()
			return c
		end
	end
	error(`no call waiting for {word}`)
end

-- Answers every call still waiting: a config view with `view` (the view fixture's by default), anything else with success.
local function settle(w: any, view: string?)
	for _ = 1, 10 do -- an answered write reads its page again
		local waiting = false
		for _, c in w.calls do
			if not c.answered then
				waiting = true
				w.reply(c, if table.find(c.argv, "view") then { status = 0, stdout = view or FIXTURES.view } else { status = 0 })
			end
		end
		w.flush()
		if not waiting then
			return
		end
	end
end

local function listed(w: any): { string }
	local out = {}
	for _, p in decode(w.store.projects) do
		table.insert(out, p.path)
	end
	return out
end

local function toasts(w: any): number
	return #w.toasts
end

-- A request as the UI sends it (ev "proj" or "pref", its JSON body), delivered to the block as the pane would.
local function send(b: any, ev: string, body: any)
	b.event({ ev = ev, value = if type(body) == "string" then body else encode(body) })
end

-- A settings row's node key: the section it's in, then its id, each without its "@<page>", as the kit keys a part.
local function row(w: any, id: string, sections: any?): string
	for _, s in (sections or decode(FIXTURES.view).sections) do
		for _, r in s.rows do
			if r.id == id then
				return `{SET}/{fake.kitPart(string.match(s.id, "^([^@]+)@") :: string)}/r/{fake.kitPart(string.match(id, "^([^@]+)@") :: string)}`
			end
		end
	end
	error(`no row {id}`)
end

-- The view fixture with the row `id`'s control value replaced (what the file says after a write took).
local function viewWith(id: string, value: string): string
	local v = decode(FIXTURES.view)
	for _, s in v.sections do
		for _, r in s.rows do
			if r.id == id then
				r.control.value = value
			end
		end
	end
	return encode(v)
end

-- The Settings page on `page` read: the rail's entry, Global's view answered, alpha's too when page is ALPHA.
local function settingsOn(w: any, m: any, page: string)
	m.click(HEAD .. "/settings")
	reply(w, "view", { status = 0, stdout = FIXTURES.view })
	if page == ALPHA then
		m.click(SET .. "/head/page")
		m.pick(SET .. "/head/page", ALPHA)
		reply(w, "view", { status = 0, stdout = FIXTURES.view })
	end
end

-- ---- Add project

case("Add project: the rail opens it, asking for its choices; a choice and a name run one project add; Add reads busy and a second press runs nothing", function(w)
	local m, b = host(w, "form")
	m.click(HEAD .. "/add")
	local c = w.callsWith("candidates")[1]
	same(args(c), { "project", "candidates", "--listed", ALPHA, "--listed", BETA, GAMMA }, "listed ones and the found loop left out")
	has(textOf(m.node(ADD)), "Add project", "the page")
	eq(m.node(ADD .. "/pick/line/select").attrs.role, "combobox", "a native select")
	has(textOf(m.node(ADD .. "/pick/line/select")), "Looking for projects…", "while they come")
	w.reply(c, { status = 0, stdout = encode({ items = { { path = "/src/delta", name = "delta", group = "kata", detail = "~/src/delta" }, { path = "/src/eps", name = "eps", group = "kata" } } }) })
	w.flush()
	m.click(ADD .. "/pick/line/select")
	local labels = {}
	for _, r in m.menus[ADD .. "/pick/line/select"].rows do
		table.insert(labels, if type(r) == "table" then r.label else r)
	end
	same(labels, { "delta · ~/src/delta", "eps", "-", "Other folder…" }, "each checkout, then Other folder…")
	m.pick(ADD .. "/pick/line/select", "/src/delta")
	m.type(ADD .. "/label/input", "Delta")
	m.click(ADD .. "/actions/go")
	local add = w.callsWith("add")
	eq(#add, 1, "one add")
	same(args(add[1]), { "project", "add", "/src/delta" }, "project add")
	eq(m.node(ADD .. "/actions/go").attrs["aria-busy"], "true", "busy")
	eq(m.node(ADD .. "/actions/go").attrs.disabled, "true", "a second press can't land: Add is disabled")
	m.submit(ADD .. "/label/input")
	eq(#w.callsWith("add"), 1, "nothing run twice")
	-- the same request from elsewhere while it's on its way: refused
	send(b, "proj", { op = "add", path = "/src/delta" })
	eq(#w.callsWith("add"), 1, "refused")
	eq(last(w.toasts).text, "That's already on its way", "said")
	w.reply(add[1], { status = 0, stdout = encode({ path = "/src/delta", name = "delta", kata = "delta" }) })
	w.flush()
	same(listed(w), { ALPHA, BETA, "/src/delta" }, "listed")
	eq(decode(w.store.projects)[3].name, "Delta", "under its name")
end)

case("Add project: Other folder… takes a typed path; an empty one or a name too long is refused in place, focused, running nothing; Esc and Cancel drop the drafts", function(w)
	local m = host(w, "form")
	m.click(HEAD .. "/add")
	reply(w, "candidates", { status = 0, stdout = encode({ items = {} }) })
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
	eq(#w.callsWith("add"), 0, "nothing ran")
	-- Esc cancels: the drafts go, the Overview shows
	m.focus(ADD .. "/path/input")
	yes(m.press("escape"), "Esc taken")
	eq(m.node(PAGE), nil, "back on the dashboard")
	yes(m.node(TABLE), "its table")
	m.click(HEAD .. "/add")
	eq(m.node(ADD .. "/path/input").value, "", "its path gone")
	m.type(ADD .. "/path/input", "~/src/zeta")
	m.click(ADD .. "/actions/cancel")
	m.click(HEAD .. "/add")
	eq(m.node(ADD .. "/path/input").value, "", "Cancel too")
	eq(#w.callsWith("add"), 0, "neither ran anything")
	settle(w)
end)

case("Add project: drafts outlive polls; a failed add shows why and focuses its field, keeping them; a success says so, clears them and opens the project", function(w)
	local m, _, watcher = host(w, "form")
	m.click(HEAD .. "/add")
	reply(w, "candidates", { status = 0, stdout = encode({ items = {} }) })
	m.type(ADD .. "/path/input", "~/src/zeta")
	m.type(ADD .. "/label/input", "Zeta")
	w.say(watcher, FIXTURES["form-synced-bad"])
	eq(m.node(ADD .. "/path/input").value, "~/src/zeta", "the draft through a poll")
	m.click(ADD .. "/actions/go")
	same(args(w.callsWith("add")[1]), { "project", "add", "~/src/zeta" }, "run")
	eq(m.node(ADD .. "/actions/go").attrs["aria-busy"], "true", "busy while the host adds it")
	reply(w, "add", { status = 1, stdout = encode({ error = "~/src/zeta is no repo's checkout" }) })
	has(textOf(m.node(ADD .. "/outcome")), "Can't add that project: ~/src/zeta is no repo's checkout", "why")
	eq(m.node(ADD .. "/outcome/error").attrs.role, "alert", "announced")
	eq(m.focused, ADD .. "/path/input", "focus on its field")
	eq(m.node(ADD .. "/path/input").value, "~/src/zeta", "kept, to fix")
	m.focus(ADD .. "/label/input")
	w.say(watcher, FIXTURES["form-synced-bad"])
	eq(m.focused, ADD .. "/label/input", "the same error doesn't take focus again")
	m.type(ADD .. "/path/input", "/src/zeta")
	m.click(ADD .. "/actions/go")
	reply(w, "add", { status = 0, stdout = encode({ path = "/src/zeta", name = "zeta", kata = "zeta" }) })
	w.say(watcher, FIXTURES["form-added"])
	has(textOf(m.node(ADD .. "/outcome")), "Added Zeta · kata project zeta. Open Zeta", "said, with Open")
	eq(m.node(ADD .. "/path/input").value, "", "its drafts gone")
	m.click(ADD .. "/outcome/open")
	eq(m.node(PAGE), nil, "Open leaves the page")
	yes(m.node(rowKey("/src/zeta")), "for its row on the dashboard")
	eq(m.focused, rowKey("/src/zeta") .. "/name/id", "focused")
end)

case("Add project: kata's warning and a project listed already say so; a denied kv write lists nothing; an unlisted loop's Add runs its own checkout", function(w)
	local m = host(w, "form")
	m.click(HEAD .. "/add")
	reply(w, "candidates", { status = 0, stdout = encode({ items = {}, error = "kata projects: not found" }) })
	has(textOf(m.node(ADD)), "kata's projects aren't listed: kata projects: not found", "kata's listing")
	m.type(ADD .. "/path/input", "/src/x")
	m.click(ADD .. "/actions/go")
	reply(w, "add", { status = 0, stdout = encode({ path = "/src/x", name = "x", warning = "kata init failed: name taken" }) })
	has(textOf(m.node(ADD .. "/outcome")), "Added x; kata isn't set up: kata init failed: name taken", "the missing prerequisite")
	m.type(ADD .. "/path/input", ALPHA)
	m.click(ADD .. "/actions/go")
	reply(w, "add", { status = 0, stdout = encode({ path = ALPHA, name = "alpha" }) })
	has(textOf(m.node(ADD .. "/outcome")), "alpha is listed already.", "listed already")
	same(listed(w), { ALPHA, BETA, "/src/x" }, "not twice")
	-- the kv store refuses the write
	w.kvReadOnly = true
	m.type(ADD .. "/path/input", "/src/eps")
	m.click(ADD .. "/actions/go")
	reply(w, "add", { status = 0, stdout = encode({ path = "/src/eps", name = "eps" }) })
	w.kvReadOnly = false
	has(textOf(m.node(ADD .. "/outcome")), "Permission denied", "why, in place")
	eq(m.focused, ADD .. "/path/input", "on its field")
	same(listed(w), { ALPHA, BETA, "/src/x" }, "nothing listed")
	-- gamma, a loop found running in no listed project
	m.click(PAGE .. "/bar/back")
	eq(m.node(rowKey(GAMMA) .. "/acts/ctl/quick").text, "Add", "gamma's quick button")
	m.click(rowKey(GAMMA) .. "/acts/ctl/quick")
	same(args(last(w.callsWith("add"))), { "project", "add", GAMMA }, "gamma's own checkout")
	settle(w)
end)

-- ---- a project's management

case("Set up: the card's Set up opens the project's panel with towerView's suggestions; an empty check is refused; Set up runs project setup with check and project; Running… while it runs", function(w)
	local m = host(w, "form")
	m.click(rowKey(BETA) .. "/acts/ctl/quick")
	eq(decode(w.store.dashboard).entry, BETA, "beta's page")
	local panel = MANAGE .. "/setup"
	eq(m.node(panel .. "/check/input").value, "bun test", "the suggested check")
	eq(m.node(panel .. "/project/input").value, "beta", "the suggested kata project")
	eq(m.focused, panel .. "/check/input", "focus on the check")
	m.type(panel .. "/check/input", "  ")
	m.submit(panel .. "/check/input")
	has(textOf(m.node(panel .. "/check")), "Type a check command first", "refused")
	eq(#w.callsWith("setup"), 0, "nothing ran")
	m.type(panel .. "/check/input", "bun test/check.js")
	m.type(panel .. "/project/input", "beta-two")
	m.click(panel .. "/actions/go")
	local s = w.callsWith("setup")[1]
	same(args(s), { "project", "setup", BETA, "--check", "bun test/check.js", "--project", "beta-two" }, "init's argv")
	has(textOf(m.node(panel)), "Running roundhouse init…", "running")
	eq(m.node(panel .. "/actions/go").attrs["aria-busy"], "true", "Set up busy")
	eq(m.node(panel .. "/check/input").value, "bun test/check.js", "its draft kept")
	m.type(panel .. "/check/input", "bun test/check.js")
	eq(#w.callsWith("setup"), 1, "one at a time")
	settle(w)
end)

case("Set up: init's refusal of the kata project focuses that field; the outcome lists what it wrote, its notes, warnings and next steps; Dismiss drops it", function(w)
	local m, b, watcher = host(w, "form", BETA)
	local panel = MANAGE .. "/setup"
	m.click(MANAGE .. "/buttons/setup")
	m.click(panel .. "/actions/go")
	local s = w.callsWith("setup")[1]
	same(args(s), { "project", "setup", BETA, "--check", "bun test", "--project", "beta" }, "the suggestions as they are")
	w.reply(s, { status = 1, stdout = encode({ ok = false, error = "kata project beta is another checkout's", field = "project" }) })
	w.flush()
	has(textOf(m.node(panel .. "/project")), "kata project beta is another checkout's", "under the project field")
	eq(m.focused, panel .. "/project/input", "focused")
	eq(b.mount.model.work.setups[BETA].field, "project", "the host names the field it refused")
	m.click(panel .. "/actions/go")
	w.reply(w.callsWith("setup")[2], { status = 0, stdout = encode({ ok = true, wrote = { ".roundhouse.json" }, notes = { "budget: none" }, warnings = { "kata isn't on PATH for omp" }, next = { "Commit .roundhouse.json" } }) })
	w.flush()
	w.say(watcher, FIXTURES["form-setup"])
	has(textOf(m.node(panel)), "roundhouse init wrote: .roundhouse.json Commit them on a branch and merge it to main (README › Set up a project). Roundhouse commits nothing. budget: none kata isn't on PATH for omp Next: Commit .roundhouse.json Dismiss", "the outcome")
	eq(m.node(panel .. "/check"), nil, "no form once set up")
	m.click(panel .. "/outcome/dismiss")
	eq(m.model.work.setups[BETA], nil, "dismissed")
	eq(m.node(panel), nil, "and gone")
end)

case("Set up with a kata project .kata.toml binds: its field is disabled and the run carries no project; Esc closes the panel, running nothing", function(w)
	local m = host(w, "form-bound", BETA)
	m.click(MANAGE .. "/buttons/setup")
	local panel = MANAGE .. "/setup"
	eq(m.node(panel .. "/project/input").attrs.disabled, "true", "disabled")
	has(textOf(m.node(panel .. "/project")), "Bound by .kata.toml.", "said")
	m.click(panel .. "/actions/go")
	same(args(w.callsWith("setup")[1]), { "project", "setup", BETA, "--check", "bun test" }, "no project")
	reply(w, "setup", { status = 0, stdout = encode({ ok = true, wrote = {}, notes = {}, warnings = {}, next = {} }) })
	m.click(panel .. "/outcome/dismiss")
	m.click(MANAGE .. "/buttons/setup")
	m.focus(panel .. "/check/input")
	m.press("escape")
	eq(m.node(panel), nil, "closed")
	eq(#w.callsWith("setup"), 1, "nothing more ran")
end)

case("Remove asks in place with Cancel focused; Esc and Cancel run nothing; Remove lists it no more; a denied kv write shows on the page", function(w)
	local m, _, watcher = host(w, "form", ALPHA)
	m.click(MANAGE .. "/buttons/remove")
	has(textOf(m.node(MANAGE .. "/remove")), "Remove alpha from Roundhouse? Only the list changes: its checkout, its kata project and a loop running there are untouched.", "asks")
	eq(m.node(MANAGE .. "/remove").attrs.role, "alertdialog", "a dialog")
	eq(m.focused, MANAGE .. "/remove/actions/cancel", "Cancel focused")
	m.press("escape")
	eq(m.node(MANAGE .. "/remove"), nil, "Esc")
	m.click(MANAGE .. "/buttons/remove")
	m.click(MANAGE .. "/remove/actions/cancel")
	same(listed(w), { ALPHA, BETA }, "nothing removed")
	w.kvReadOnly = true
	m.click(MANAGE .. "/buttons/remove")
	m.click(MANAGE .. "/remove/actions/go")
	has(textOf(m.node(MANAGE)), "Can't remove it: ", "the failure")
	has(textOf(m.node(MANAGE)), "Permission denied", "a denied write")
	w.kvReadOnly = false
	m.click(MANAGE .. "/buttons/remove")
	m.click(MANAGE .. "/remove/actions/go")
	same(listed(w), { BETA }, "removed")
	eq(#w.callsWith("--forget"), 1, "its snapshot entry forgotten")
	w.say(watcher, FIXTURES["form-gone"])
	eq(m.node(PAGE), nil, "once it's gone: the dashboard")
	settle(w)
end)

case("Sync now beside its source's state; busy while it syncs; its failure is an alert; Move up and down are disabled at the ends and run the step", function(w)
	local m, b, watcher = host(w, "form", ALPHA)
	has(textOf(m.node(MANAGE .. "/buttons")), "Synced 2m ago Sync now Move up Move down Settings Remove…", "the row")
	m.click(MANAGE .. "/buttons/sync")
	local sync = w.callsWith("sync")
	eq(sync[1].cwd, ALPHA, "in the project")
	eq(m.node(MANAGE .. "/buttons/sync").attrs["aria-busy"], "true", "busy")
	send(b, "proj", { op = "sync", dir = ALPHA })
	eq(#w.callsWith("sync"), 1, "one at a time")
	w.reply(sync[1], { status = 1, stderr = "tracker said 401\n" })
	w.flush()
	w.say(watcher, FIXTURES["form-synced-bad"])
	has(textOf(m.node(MANAGE)), "tracker said 401 Sync now", "the failed pass's state")
	eq(m.node(MANAGE .. "/sync-failed").attrs.role, "alert", "the failure announced")
	eq(m.node(MANAGE .. "/buttons/up").attrs.disabled, "true", "first: no Move up")
	eq(m.node(MANAGE .. "/buttons/up").attrs.title, "It's first", "saying why")
	m.click(MANAGE .. "/buttons/down")
	same(listed(w), { BETA, ALPHA }, "moved down")
	send(b, "proj", { op = "move", dir = ALPHA, by = -1 })
	eq(last(w.toasts).text, "It's already first", "the host refuses a step past the end of what's listed")
	same(listed(w), { BETA, ALPHA }, "and moved nothing")
	settle(w)
end)

case("the host checks what a form sends: a project no longer listed, a check left out, a name too long, malformed bodies, unknown fields, a project with no source", function(w)
	local m, b = host(w, "form")
	local n = #w.calls
	send(b, "proj", { op = "setup", dir = ALPHA, check = "x" })
	eq(last(w.toasts).text, "That project is set up already", "alpha is")
	send(b, "proj", { op = "setup", dir = BETA, check = "" })
	eq(last(w.toasts).text, "Type a check command first", "an empty check")
	send(b, "proj", { op = "add", path = "" })
	eq(last(w.toasts).text, "Type the path of a checkout", "an empty path")
	send(b, "proj", { op = "add", path = "/src/x", label = string.rep("n", 201) })
	eq(last(w.toasts).text, "A name is at most 200 bytes", "a long name")
	send(b, "proj", { op = "remove", dir = GAMMA })
	eq(last(w.toasts).text, "That project isn't listed", "gamma isn't")
	send(b, "proj", { op = "sync", dir = "/r/nowhere" })
	eq(last(w.toasts).text, "That project is no longer listed", "nowhere")
	send(b, "proj", { op = "sync", dir = BETA })
	eq(last(w.toasts).text, "That project has no source to sync", "beta has none")
	send(b, "proj", { op = "rm-rf", dir = ALPHA })
	eq(last(w.toasts).text, "That isn't something the dashboard does", "no such op")
	local said = toasts(w)
	send(b, "proj", "{not json")
	send(b, "proj", { dir = ALPHA })
	eq(toasts(w), said, "malformed: nothing said or done")
	eq(#w.calls, n, "nothing ran")
	send(b, "proj", { op = "sync", dir = ALPHA, argv = { "rm", "-rf" }, cwd = "/" })
	local sync = w.callsWith("sync")[1]
	eq(sync.cwd, ALPHA, "only the request's own fields go on: its project")
	yes(not table.find(sync.argv, "rm"), "never the request's argv")
	eq(m.node(MANAGE), nil, "(the Overview stayed)")
	settle(w)
end)

-- ---- Settings

case("Settings: the rail opens it on Global, reading that page; Reading… until it's in; a project's Settings and the page select read another", function(w)
	local m = host(w, "form")
	m.click(HEAD .. "/settings")
	local global = w.callsWith("view")[1]
	same({ table.unpack(args(global), 1, 2) }, { "config", "view" }, "config view")
	eq(m.node(SET .. "/head/reload").attrs["aria-busy"], "true", "Reload reads busy until it's in")
	w.reply(global, { status = 0, stdout = FIXTURES.view })
	w.flush()
	has(textOf(m.node(SET)), "Your user config: every project reads it", "Global's scope")
	local gp = row(w, "model.generatorPreset@global")
	has(textOf(m.node(gp .. "/head")), "Generator preset Set here ?", "a model preset, set in the user config")
	eq(textOf(m.node(gp .. "/default")), "Default: not set", "what it falls back to")
	m.click(SET .. "/head/page")
	local pages = {}
	for _, r in m.menus[SET .. "/head/page"].rows do
		table.insert(pages, r.label)
	end
	same(pages, { "Global (your user config)", "alpha", "beta" }, "Global and each listed project")
	m.pick(SET .. "/head/page", ALPHA)
	local view = w.callsWith("view")[2]
	eq(last(view.argv), ALPHA, "alpha's page")
	eq(m.node(SET .. "/head/reload").attrs["aria-busy"], "true", "busy until alpha's is in")
	eq(m.node(row(w, "push@/r/alpha") .. "/c/switch"), nil, "none of its rows yet")
	w.reply(view, { status = 0, stdout = FIXTURES.view })
	w.flush()
	for _, s in m.model.work.settings.sections do
		yes(string.find(s.id, "@/r/alpha", 1, true), "only its sections: " .. s.id)
	end
	lacks(encode(m.model.work.settings), "argv", "no argv in what the pane gets")
	m.click(PAGE .. "/bar/back")
	pickRow(m, ALPHA, "manage")
	m.click(MANAGE .. "/buttons/settings")
	eq(decode(w.store.dashboard).entry, "settings", "on the Settings page")
	eq(m.model.work.settings.page, ALPHA, "a project's Settings reads its page")
	settle(w)
end)

case("Settings rows: a switch, a choice keeping a value its schema doesn't list, a number and a text field, each a native control that runs its own write; the hint is a tooltip; Set here and Reset", function(w)
	local m = host(w, "form")
	settingsOn(w, m, ALPHA)
	local push = row(w, "push@/r/alpha")
	eq(m.node(push .. "/c/switch").attrs.role, "switch", "a switch")
	eq(m.node(push .. "/c/switch").attrs["aria-checked"], "true", "on, its default")
	m.click(push .. "/c/switch")
	local set = w.callsWith("set")[1]
	same(args(set), { "config", "set", "--project", "--text", "push", "false" }, "switched off, in the project's file")
	eq(set.cwd, ALPHA, "in its repo")
	-- keepAwake: hibernate, which the schema doesn't list, stays an option, current
	local keep = row(w, "keepAwake@/r/alpha") .. "/c/select"
	eq(textOf(m.node(keep)), "hibernate (current)", "the unknown value shown")
	m.click(keep)
	local opts = {}
	for _, r in m.menus[keep].rows do
		table.insert(opts, r.label)
	end
	same(opts, { "Off", "No idle sleep", "Display on too", "No sleep at all", "hibernate (current)" }, "every choice, and it")
	m.pick(keep, "display")
	same(args(w.callsWith("set")[2]), { "config", "set", "--project", "--text", "keepAwake", "display" }, "a choice")
	-- the evaluator preset is set in this project's file: Set here, Reset back to what it falls back to
	local preset = row(w, "model.evaluatorPreset@/r/alpha")
	has(textOf(m.node(preset .. "/head")), "Evaluator preset Set here ?", "set here")
	eq(textOf(m.node(preset .. "/default")), "Default: not set", "what it falls back to")
	eq(m.node(preset .. "/c/f/input").value, "deep", "its value")
	eq(m.node(preset .. "/reset").attrs.title, "Back to Default: not set", "Reset says to what")
	m.click(preset .. "/reset")
	same(args(w.callsWith("unset")[1]), { "config", "unset", "--project", "model.evaluatorPreset" }, "Reset unsets")
	-- a generator preset the user config sets: the project row falls back to it
	local gen = row(w, "model.generatorPreset@/r/alpha")
	eq(m.node(gen .. "/c/f/input").attrs.placeholder, "fast", "the inherited value as its placeholder")
	has(textOf(m.node(gen)), "Global: fast", "and beside it")
	eq(m.node(gen .. "/reset"), nil, "no Reset: not set here")
	-- MCP servers, where configurable (a project's)
	local mcp = row(w, "mcpServers@/r/alpha")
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
	m.focus(row(w, "model.default@/r/alpha") .. "/head/info")
	eq(m.node(tip), nil, "one at a time")
	settle(w)
end)

case("Settings: a text draft outlives polls; Save runs the row's write, Saving… until it ends, then the draft goes; a refusal keeps it, shows why on the row and focuses the field; Revert drops a draft", function(w)
	local m, _, watcher = host(w, "form")
	settingsOn(w, m, ALPHA)
	local check = row(w, "check@/r/alpha")
	local input = check .. "/c/f/input"
	m.type(input, "bun test --bail")
	eq(m.node(check .. "/c/a/save").tag, "button", "Save once it differs")
	w.say(watcher, FIXTURES["form-synced-bad"])
	eq(m.node(input).value, "bun test --bail", "the draft through a poll")
	m.submit(input)
	local set = w.callsWith("set")[1]
	same(args(set), { "config", "set", "--project", "--text", "check", "bun test --bail" }, "↵ saves")
	eq(set.cwd, ALPHA, "in its repo")
	has(textOf(m.node(check)), "Saving…", "saving")
	for k in decode(w.store.dashboard).keep.forms.drafts do
		yes(not string.find(k, "check@/r/alpha", 1, true), "a draft whose save is on its way isn't kept for a reload: " .. k)
	end
	eq(m.node(check .. "/c/a/save").attrs["aria-busy"], "true", "Save busy")
	-- refused: the row keeps the file's value and says why; the draft stays
	w.reply(set, { status = 1, stderr = ".roundhouse.json has local changes on main: permission denied\n" })
	w.flush()
	has(textOf(m.node(check)), "permission denied", "why")
	eq(m.node(check .. "/c/f/error").attrs.role, "alert", "announced")
	eq(m.focused, input, "focus on the field")
	eq(m.node(input).value, "bun test --bail", "the draft kept")
	eq(#w.callsWith("view"), 3, "the page read again")
	reply(w, "view", { status = 0, stdout = FIXTURES.view })
	has(textOf(m.node(check)), "local changes", "the refusal kept through the read")
	-- again: this time it takes
	m.submit(input)
	reply(w, "set", { status = 0 })
	reply(w, "view", { status = 0, stdout = viewWith("check@/r/alpha", "bun test --bail") })
	eq(m.node(input).value, "bun test --bail", "the file's value")
	eq(m.node(check .. "/c/actions"), nil, "no draft: nothing to save")
	-- Revert drops a draft, running nothing
	local n = #w.calls
	m.type(input, "make")
	m.click(check .. "/c/a/revert")
	eq(m.node(input).value, "bun test --bail", "reverted")
	eq(#w.calls, n, "nothing ran")
	settle(w)
end)

case("Settings: a number out of its range or not whole is refused in place, focused, running nothing; one in range is written; an unset field left empty stays unset; the host checks the same, whatever sends it", function(w)
	local m, b = host(w, "form")
	settingsOn(w, m, ALPHA)
	local prio = row(w, "intake.defaultPriority@/r/alpha")
	local input = prio .. "/c/f/input"
	eq(m.node(input).attrs.inputmode, "numeric", "a number field")
	has(textOf(m.node(prio)), "0–4", "its range")
	local rounds = row(w, "limits.rounds@/r/alpha")
	has(textOf(m.node(rounds)), "1 or more", "a range with no top")
	local n = #w.calls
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
	eq(#w.calls, n, "nothing ran")
	m.type(input, " 3 ")
	m.submit(input)
	same(args(w.callsWith("set")[1]), { "config", "set", "--project", "--text", "intake.defaultPriority", "3" }, "in range")
	local lock = row(w, "lock@/r/alpha") .. "/c/f/input"
	n = #w.calls
	m.type(lock, "x")
	m.type(lock, "")
	m.submit(lock)
	eq(#w.calls, n, "left empty: stays unset")
	-- the host checks the same
	local function refused(body: any, want: string)
		send(b, "pref", body)
		eq(last(w.toasts).text, want, want)
	end
	refused({ op = "set", id = "intake.defaultPriority@/r/alpha", value = "50" }, "At most 4")
	refused({ op = "set", id = "keepAwake@/r/alpha", value = "hibernate2" }, "Pick one of its choices")
	refused({ op = "reset", id = "limits.noProgress@/r/alpha" }, "It isn't set here")
	refused({ op = "set", id = "nope@/r/alpha", value = "1" }, "That setting can't change now")
	refused({ op = "set", id = "push@/r/alpha", value = "yes" }, "A switch is on or off")
	refused({ op = "read", page = GAMMA }, "That project is no longer listed")
	refused({ op = "set", id = "check@/r/alpha", value = string.rep("x", 5000) }, "At most 4096 bytes")
	refused({ op = "act", id = "route-on@global", drafts = { ["route.tiers.light@global"] = "@smol" } }, "That setting can't change now")
	eq(#w.callsWith("set"), 1, "only the one in range ran")
	settle(w)
end)

case("Settings: Turn on routing stays disabled until its three tiers hold something, then runs them as one route; the drafts go once it took; with a tier missing the host runs nothing", function(w)
	local m, b = host(w, "form")
	settingsOn(w, m, "global")
	local on = row(w, "route-on@global") .. "/c/act"
	eq(m.node(on).attrs.disabled, "true", "disabled")
	eq(m.node(on).attrs.title, "Fill in Light tier model, Standard tier model, Heavy tier model first.", "saying what")
	send(b, "pref", { op = "act", id = "route-on@global", drafts = { ["route.tiers.light@global"] = "@smol" } })
	eq(last(w.toasts).text, "Fill in what it needs first", "the host refuses two tiers short")
	eq(#w.callsWith("route"), 0, "nothing ran")
	for t, v in { light = "@smol", standard = "@default", heavy = "@slow" } do
		m.type(row(w, `route.tiers.{t}@global`) .. "/c/f/input", v)
	end
	eq(m.node(on).attrs.disabled, nil, "enabled once all three hold something")
	m.click(on)
	local set = w.callsWith("route")[1]
	same(args(set), { "config", "set", "--user", "route", '{"tiers":{"light":"@smol","standard":"@default","heavy":"@slow"}}' }, "one route, in the user config")
	eq(set.cwd, "/home/u", "in HOME")
	has(textOf(m.node(row(w, "route-on@global"))), "Saving…", "saving")
	w.reply(set, { status = 0 })
	w.flush()
	reply(w, "view", { status = 0, stdout = FIXTURES.view })
	eq(m.node(row(w, "route.tiers.light@global") .. "/c/f/input").value, "", "the drafts gone once it took")
	-- a switch on Global writes the user config, in HOME
	m.click(row(w, "push@global") .. "/c/switch")
	local g = w.callsWith("set")[2]
	same(args(g), { "config", "set", "--user", "--text", "push", "false" }, "user-scoped")
	eq(g.cwd, "/home/u", "in HOME")
	settle(w)
end)

case("Settings: a task whose name runs long keeps every node key within Tern's 128 bytes, its Remove asking in place with Cancel focused and running its own removal", function(w)
	local long = string.rep("nightly-dependency-refresh-", 3)
	local v = decode(FIXTURES.view)
	local sec = `task.{long}@/r/alpha`
	table.insert(v.sections, { id = sec, page = ALPHA, title = long, rows = {
		{ id = `tasks.{long}.issue.labels@/r/alpha`, label = "Issue labels", hint = "Labels the issue gets.", changed = true, unset = { "config", "unset", "--project", `tasks.{long}.issue.labels` },
			set = { "config", "set", "--project", `tasks.{long}.issue.labels`, { value = true } }, defaultLabel = "Default: none", control = { k = "text", value = "chore", placeholder = "None" } },
		{ id = `task-remove.{long}@/r/alpha`, label = "Remove task", hint = "Removes it.", confirm = { label = `Remove {long}?`, hint = "Press Remove again", button = "Remove" },
			run = { "config", "unset", "--project", `tasks.{long}` }, control = { k = "action", act = "task-remove", label = "Remove…" } },
	} })
	local m = host(w, "form")
	m.click(HEAD .. "/settings")
	reply(w, "view", { status = 0, stdout = encode(v) })
	m.click(SET .. "/head/page")
	m.pick(SET .. "/head/page", ALPHA)
	reply(w, "view", { status = 0, stdout = encode(v) })
	local labels = row(w, `tasks.{long}.issue.labels@/r/alpha`, v.sections)
	m.type(labels .. "/c/f/input", "chore, deps")
	yes(m.node(labels .. "/c/a/save"), "its Save, keyed whole")
	local remove = row(w, `task-remove.{long}@/r/alpha`, v.sections)
	m.click(remove .. "/c/act")
	eq(m.focused, remove .. "/c/k/a/cancel", "Cancel focused")
	m.click(remove .. "/c/k/a/go")
	same(args(w.callsWith("unset")[1]), { "config", "unset", "--project", `tasks.{long}` }, "Remove runs its own write")
	for _, k in m.tabbable() do
		yes(#k <= 128, `{k} within 128 bytes`)
	end
	settle(w, encode(v))
end)

case("Settings: the Name row renames in the list, its Reset puts the folder's name back and writes no config", function(w)
	local m, b = host(w, "form")
	settingsOn(w, m, ALPHA)
	local input = row(w, "name@/r/alpha") .. "/c/f/input"
	m.type(input, " Alpha One ")
	m.submit(input)
	eq(decode(w.store.projects)[1].name, "Alpha One", "renamed")
	reply(w, "view", { status = 0, stdout = FIXTURES.view })
	send(b, "pref", { op = "reset", id = "name@/r/alpha" })
	eq(#w.callsWith("unset"), 0, "the Name row writes no config")
	eq(#w.callsWith("set"), 0, "nor sets one")
	settle(w)
end)

-- ---- keyboard

case("keyboard: the Add form's controls are in reading order (choice, Refresh, folder, name, Add, Cancel); ↑ on the choice steps it", function(w)
	local m = host(w, "form")
	m.click(HEAD .. "/add")
	reply(w, "candidates", { status = 0, stdout = encode({ items = { { path = "/src/delta", name = "delta" } } }) })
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
end)

-- ---- the Settings page's filter
-- (in a block of its own: it keeps the scene helpers it was written with)
do
local case, eq, same, yes, has = fake.case, fake.eq, fake.same, fake.yes, fake.has

local ALPHA = "/r/alpha"

-- The host with alpha and beta listed (and gamma), the block (pane 5) opened on `entry`'s `tab` and the watcher's first
-- answer `fixture`; `more` answers the other processes. Returns the block's mount.
local function scene(w: any, fixture: string, entry: string, tab: string, more: ((any) -> any?)?): any
	w.respond(function(call)
		if table.find(call.argv, "supervise") then
			return { status = 0, stdout = '{"projects":[]}' }
		end
		return if more then more(call) else nil
	end)
	w.kv.set("projects", { { path = ALPHA, slots = 4, run = true }, { path = "/r/beta", slots = 1, run = true }, { path = "/r/gamma" } })
	w.kv.set("dashboard", { entry = entry, tab = tab, rail = 2400 })
	w.load("host")
	local b = w.open(5)
	w.flush()
	w.say(w.children[1], FIXTURES[fixture])
	w.flush()
	return b.mount
end

-- The watcher's next answer.
local function answer(w: any, fixture: string)
	w.say(w.children[1], FIXTURES[fixture])
	w.flush()
end

-- The targets the block asked its window to open.
local function opens(w: any): { string }
	local out = {}
	for _, e in w.events do
		if e.open then
			table.insert(out, e.open)
		end
	end
	return out
end

-- Answers every process still open, so the case may end.
local function settle(w: any)
	for _, c in w.calls do
		if not c.answered then
			w.reply(c, { status = 0, stdout = '{"block":9}' })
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

local function labels(menu: any): { string }
	local out = {}
	for _, r in menu.rows do
		table.insert(out, r.label)
	end
	return out
end

local SET = "shell/page/set"
local Q = SET .. "/q"

-- `roundhouse config view` answers with the settings pages of FIXTURES.view.
local function setScene(w: any): any
	local m = scene(w, "form", "overview", "", function(call)
		return if table.find(call.argv, "view") then { status = 0, stdout = FIXTURES.view } else nil
	end)
	m.click("shell/head/actions/settings") -- the page reads when it opens, once the answer is in
	w.flush()
	return m
end

local function setRow(section: string, id: string): string
	return `{SET}/{fake.kitPart(string.match(section, "^([^@]+)@") :: string)}/r/{fake.kitPart(string.match(id, "^([^@]+)@") :: string)}`
end

case("the Settings filter keeps the rows whose label, hint, id or value match, any case; a section with none is hidden; nothing matching says so", function(w)
	local m = setScene(w)
	yes(m.node(SET .. "/budget"), "every section before")
	m.type(Q, "KEEP AW")
	yes(m.node(setRow("budget@global", "keepAwake@global")), "its label, in any case")
	eq(m.node(setRow("budget@global", "limits.rounds@global")), nil, "another row of that section hidden")
	eq(m.node(SET .. "/models"), nil, "a section with no kept row hidden")
	m.type(Q, "limits.")
	yes(m.node(setRow("budget@global", "limits.rounds@global")), "its id")
	m.type(Q, "hibernate")
	yes(m.node(setRow("budget@global", "keepAwake@global")), "its current value")
	eq(m.node(setRow("budget@global", "limits.rounds@global")), nil, "and no other")
	m.type(Q, "zzz no such")
	eq(textOf(m.node(SET .. "/none")), "No setting matches", "nothing matches")
	eq(m.node(SET .. "/budget"), nil, "no section")
	m.type(Q, "")
	eq(m.node(SET .. "/none"), nil, "an empty filter shows all")
	yes(m.node(SET .. "/models"), "every section")
end)

case("Settings filter: Esc clears it, a new answer keeps it, a page change resets it, and a hidden row's draft is kept", function(w)
	local m = setScene(w)
	local timeout = setRow("checks@global", "checks.timeout@global")
	m.type(timeout .. "/c/f/input", "45m")
	m.type(Q, "keep")
	eq(m.node(timeout), nil, "the row is hidden")
	answer(w, "form")
	eq(m.node(Q).value, "keep", "the filter survives a new answer")
	eq(m.node(timeout), nil, "still filtered")
	m.focus(Q)
	m.press("escape")
	eq(m.node(Q).value, "", "Esc clears it")
	eq(m.node(timeout .. "/c/f/input").value, "45m", "the hidden row's draft was kept")
	m.type(Q, "keep")
	m.click(SET .. "/head/page")
	m.pick(SET .. "/head/page", ALPHA)
	w.flush()
	eq(m.node(Q).value, "", "another page starts unfiltered")
end)

case("a block reopened on Settings before the watcher's first answer reads the page once the answer is in, with no toast before", function(w)
	w.respond(function(call)
		if table.find(call.argv, "supervise") then
			return { status = 0, stdout = '{"projects":[]}' }
		end
		return if table.find(call.argv, "view") then { status = 0, stdout = FIXTURES.view } else nil
	end)
	w.kv.set("projects", { { path = ALPHA, slots = 4, run = true } })
	w.load("host")
	local b = w.open(5, nil, { nav = { entry = "settings", tab = "", rail = 2400 } })
	w.flush()
	eq(#w.callsWith("view"), 0, "nothing asked before the answer")
	eq(#w.toasts, 0, "and nothing refused")
	answer(w, "form")
	eq(#w.callsWith("view"), 1, "config view ran once the answer was in")
	yes(b.mount.node(SET .. "/budget"), "the page draws")
	answer(w, "form")
	eq(#w.callsWith("view"), 1, "a later answer doesn't read it again")
end)
end
