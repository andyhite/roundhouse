--!strict
-- The dashboard block's forms (tern/ui/dashboard/forms.luau drawn by tern/ui/dashboard/main.luau, tern/host/dashboard.luau checking each request against
-- the answer as it is now, tern/host/projects.luau and tern/host/shell.luau running it) on the fake SDK, in one world: a press or a
-- submit in the block's pane (b.mount) leads to the roundhouse command the host runs, and what the command says comes back
-- drawn. Add project draws inside the one page (shell/page), reached from the head (Add project); the Settings page's own cases are
-- test/tern/ui/project/settings.cases.luau; a project row's
-- Manage menu opens the Set up and Remove… dialogs (shell/veil/dialog), runs Sync now and Move up and down (a failure under the row),
-- and opens Project settings…, whose cases are in controls.cases.luau. Add project (its choices, Other folder…, a name), a
-- project's Set up, Remove, Sync now and Move, two projects of one display name; drafts that outlive polls; the checks before sending,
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

-- ---- Add project

case("Add project: the head's button opens it, asking for its choices; a choice and a name run one projects prepare; Add reads busy and a second press runs nothing", function(w)
	local m, b = host(w, "form")
	m.click(HEAD .. "/add")
	local c = w.callsWith("candidates")[1]
	same(args(c), { "projects", "candidates", "--listed", ALPHA, "--listed", BETA, GAMMA }, "listed ones and the found loop left out")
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
	local add = w.callsWith("prepare")
	eq(#add, 1, "one add")
	same(args(add[1]), { "projects", "prepare", "/src/delta" }, "projects prepare")
	eq(m.node(ADD .. "/actions/go").attrs["aria-busy"], "true", "busy")
	eq(m.node(ADD .. "/actions/go").attrs.disabled, "true", "a second press can't land: Add is disabled")
	m.submit(ADD .. "/label/input")
	eq(#w.callsWith("prepare"), 1, "nothing run twice")
	-- the same request from elsewhere while it's on its way: refused
	send(b, "proj", { op = "add", path = "/src/delta" })
	eq(#w.callsWith("prepare"), 1, "refused")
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
	eq(#w.callsWith("prepare"), 0, "nothing ran")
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
	eq(#w.callsWith("prepare"), 0, "neither ran anything")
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
	same(args(w.callsWith("prepare")[1]), { "projects", "prepare", "~/src/zeta" }, "run")
	eq(m.node(ADD .. "/actions/go").attrs["aria-busy"], "true", "busy while the host adds it")
	reply(w, "prepare", { status = 1, stdout = encode({ error = "~/src/zeta is no repo's checkout" }) })
	has(textOf(m.node(ADD .. "/outcome")), "Can't add that project: ~/src/zeta is no repo's checkout", "why")
	eq(m.node(ADD .. "/outcome/error").attrs.role, "alert", "announced")
	eq(m.focused, ADD .. "/path/input", "focus on its field")
	eq(m.node(ADD .. "/path/input").value, "~/src/zeta", "kept, to fix")
	m.focus(ADD .. "/label/input")
	w.say(watcher, FIXTURES["form-synced-bad"])
	eq(m.focused, ADD .. "/label/input", "the same error doesn't take focus again")
	m.type(ADD .. "/path/input", "/src/zeta")
	m.click(ADD .. "/actions/go")
	reply(w, "prepare", { status = 0, stdout = encode({ path = "/src/zeta", name = "zeta", kata = "zeta" }) })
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
	reply(w, "prepare", { status = 0, stdout = encode({ path = "/src/x", name = "x", warning = "kata init failed: name taken" }) })
	has(textOf(m.node(ADD .. "/outcome")), "Added x; kata isn't set up: kata init failed: name taken", "the missing prerequisite")
	m.type(ADD .. "/path/input", ALPHA)
	m.click(ADD .. "/actions/go")
	reply(w, "prepare", { status = 0, stdout = encode({ path = ALPHA, name = "alpha" }) })
	has(textOf(m.node(ADD .. "/outcome")), "alpha is listed already.", "listed already")
	same(listed(w), { ALPHA, BETA, "/src/x" }, "not twice")
	-- the kv store refuses the write
	w.kvReadOnly = true
	m.type(ADD .. "/path/input", "/src/eps")
	m.click(ADD .. "/actions/go")
	reply(w, "prepare", { status = 0, stdout = encode({ path = "/src/eps", name = "eps" }) })
	w.kvReadOnly = false
	has(textOf(m.node(ADD .. "/outcome")), "Permission denied", "why, in place")
	eq(m.focused, ADD .. "/path/input", "on its field")
	same(listed(w), { ALPHA, BETA, "/src/x" }, "nothing listed")
	-- gamma, a loop found running in no listed project
	m.click(PAGE .. "/bar/back")
	eq(m.node(rowKey(GAMMA) .. "/acts/ctl/quick").text, "Add", "gamma's quick button")
	m.click(rowKey(GAMMA) .. "/acts/ctl/quick")
	same(args(last(w.callsWith("prepare"))), { "projects", "prepare", GAMMA }, "gamma's own checkout")
	settle(w)
end)

-- ---- a project's dialogs and menu

local DLG = "shell/veil/dialog"

-- The menu open on key: its rows as "id label (disabled)".
local function menuRows(m: any, key: string): { string }
	local out = {}
	for _, r in m.menus[key].rows do
		table.insert(out, if type(r) == "string" then r else `{r.id} {r.label}{if r.disabled then " (disabled)" else ""}`)
	end
	return out
end

-- A project row's note under it (a failure of Sync now, Move or Remove).
local function noteKey(dir: string): string
	return `{TABLE}/{fake.kitPart(dir)}/note`
end

case("Set up: the row's Set up opens a dialog with towerView's suggestions; an empty check is refused; Set up runs projects setup with check and project; Running… while it runs", function(w)
	local m = host(w, "form")
	m.click(rowKey(BETA) .. "/acts/ctl/quick")
	eq(m.node(DLG).attrs.role, "dialog", "a dialog")
	has(textOf(m.node(DLG .. "/title")), "Set up beta", "its title")
	eq(m.node(DLG .. "/check/input").value, "bun test", "the suggested check")
	eq(m.node(DLG .. "/project/input").value, "beta", "the suggested kata project")
	eq(m.focused, DLG .. "/check/input", "focus on the check")
	m.type(DLG .. "/check/input", "  ")
	m.submit(DLG .. "/check/input")
	has(textOf(m.node(DLG .. "/check")), "Type a check command first", "refused")
	eq(#w.callsWith("setup"), 0, "nothing ran")
	m.type(DLG .. "/check/input", "bun test/check.js")
	m.type(DLG .. "/project/input", "beta-two")
	m.click(DLG .. "/actions/go")
	local s = w.callsWith("setup")[1]
	same(args(s), { "projects", "setup", BETA, "--check", "bun test/check.js", "--project", "beta-two" }, "init's argv")
	has(textOf(m.node(DLG)), "Running roundhouse init…", "running")
	eq(m.node(DLG .. "/actions/go").attrs["aria-busy"], "true", "Set up busy")
	eq(m.node(DLG .. "/check/input").value, "bun test/check.js", "its draft kept")
	m.type(DLG .. "/check/input", "bun test/check.js")
	eq(#w.callsWith("setup"), 1, "one at a time")
	settle(w)
end)

case("Set up: init's refusal of the kata project focuses that field; the outcome lists what it wrote, its notes, warnings and next steps; Dismiss closes the dialog and drops it", function(w)
	local m, b, watcher = host(w, "form")
	m.click(rowKey(BETA) .. "/acts/ctl/quick")
	m.click(DLG .. "/actions/go")
	local s = w.callsWith("setup")[1]
	same(args(s), { "projects", "setup", BETA, "--check", "bun test", "--project", "beta" }, "the suggestions as they are")
	w.reply(s, { status = 1, stdout = encode({ ok = false, error = "kata project beta is another checkout's", field = "project" }) })
	w.flush()
	has(textOf(m.node(DLG .. "/project")), "kata project beta is another checkout's", "under the project field")
	eq(m.focused, DLG .. "/project/input", "focused")
	eq(b.mount.model.work.setups[BETA].field, "project", "the host names the field it refused")
	m.click(DLG .. "/actions/go")
	w.reply(w.callsWith("setup")[2], { status = 0, stdout = encode({ ok = true, wrote = { ".roundhouse/config.json" }, notes = { "budget: none" }, warnings = { "kata isn't on PATH for omp" }, next = { "Commit .roundhouse/config.json" } }) })
	w.flush()
	w.say(watcher, FIXTURES["form-setup"])
	has(textOf(m.node(DLG .. "/outcome")), "roundhouse init wrote: .roundhouse/config.json Commit them on a branch and merge it to main (README › Set up a project). Roundhouse commits nothing. budget: none kata isn't on PATH for omp Next: Commit .roundhouse/config.json Dismiss", "the outcome")
	eq(m.node(DLG .. "/check"), nil, "no form once set up")
	m.click(DLG .. "/outcome/actions/dismiss")
	eq(m.node(DLG), nil, "closed")
	eq(m.model.work.setups[BETA], nil, "and dropped")
	eq(m.focused, rowKey(BETA) .. "/acts/ctl/quick", "focus back on what opened it")
	settle(w)
end)

case("Set up with a kata project .kata.toml binds: its field is disabled and the run carries no project; Escape closes the dialog, running nothing", function(w)
	local m = host(w, "form-bound")
	m.click(rowKey(BETA) .. "/acts/ctl/quick")
	eq(m.node(DLG .. "/project/input").attrs.disabled, "true", "disabled")
	has(textOf(m.node(DLG .. "/project")), "Bound by .kata.toml.", "said")
	m.click(DLG .. "/actions/go")
	same(args(w.callsWith("setup")[1]), { "projects", "setup", BETA, "--check", "bun test" }, "no project")
	reply(w, "setup", { status = 0, stdout = encode({ ok = true, wrote = {}, notes = {}, warnings = {}, next = {} }) })
	m.click(DLG .. "/outcome/actions/dismiss")
	eq(m.node(DLG), nil, "dismissed")
	m.click(rowKey(BETA) .. "/acts/ctl/quick")
	m.focus(DLG .. "/check/input")
	yes(m.press("escape"), "Escape taken")
	eq(m.node(DLG), nil, "closed")
	eq(#w.callsWith("setup"), 1, "nothing more ran")
	settle(w)
end)

case("Set up: an outcome that came in with its dialog closed shows under the row with Show, which reopens the dialog on it; Dismiss drops it", function(w)
	local m, _, watcher = host(w, "form")
	m.click(rowKey(BETA) .. "/acts/ctl/quick")
	m.click(DLG .. "/actions/go")
	m.focus(DLG .. "/check/input")
	m.press("escape")
	eq(m.node(DLG), nil, "closed while it runs")
	reply(w, "setup", { status = 0, stdout = encode({ ok = true, wrote = { ".roundhouse/config.json" }, notes = {}, warnings = {}, next = {} }) })
	w.say(watcher, FIXTURES["form-setup"])
	local note = `{TABLE}/{fake.kitPart(BETA)}/setup-note`
	has(textOf(m.node(note)), "Set up finished", "said under the row")
	m.click(note .. "/show")
	has(textOf(m.node(DLG .. "/outcome")), "roundhouse init wrote: .roundhouse/config.json", "the outcome")
	eq(m.node(note), nil, "the note gives way to the dialog")
	m.click(DLG .. "/outcome/actions/dismiss")
	eq(m.node(note), nil, "dropped")
	eq(m.model.work.setups[BETA], nil, "the host dropped it")
	settle(w)
end)

case("Remove… asks in a dialog with Cancel focused; Escape and Cancel send nothing; Remove lists it no more; a denied kv write shows under the row", function(w)
	local m, _, watcher = host(w, "form")
	local menu = rowKey(ALPHA) .. "/acts/ctl/menu"
	pickRow(m, ALPHA, "remove")
	has(textOf(m.node(DLG)), "Remove alpha from Roundhouse? Only the list changes: its checkout, its kata project and a loop running there are untouched. Add it again any time.", "asks")
	eq(m.node(DLG).attrs.role, "dialog", "a dialog")
	eq(m.focused, DLG .. "/actions/cancel", "Cancel focused")
	m.press("escape")
	eq(m.node(DLG), nil, "Escape")
	eq(m.focused, menu, "focus back on Manage")
	pickRow(m, ALPHA, "remove")
	m.click(DLG .. "/actions/cancel")
	same(listed(w), { ALPHA, BETA }, "nothing removed")
	for _, e in m.sent do
		yes(e.ev ~= "proj", "nothing sent")
	end
	w.kvReadOnly = true
	pickRow(m, ALPHA, "remove")
	m.click(DLG .. "/actions/go")
	has(textOf(m.node(noteKey(ALPHA))), "Can't remove it: ", "the failure")
	has(textOf(m.node(noteKey(ALPHA))), "Permission denied", "a denied write")
	eq(m.node(noteKey(ALPHA)).attrs.role, "alert", "announced")
	w.kvReadOnly = false
	pickRow(m, ALPHA, "remove")
	m.click(DLG .. "/actions/go")
	same(listed(w), { BETA }, "removed")
	eq(#w.callsWith("--forget"), 1, "its snapshot entry forgotten")
	w.say(watcher, FIXTURES["form-gone"])
	eq(m.node(rowKey(ALPHA)), nil, "once it's gone: no row")
	settle(w)
end)

case("the Manage menu: Sync now only with a source, Syncing… while it runs, its failure under the row; Move up and down are disabled at the ends and run the step", function(w)
	local m, b, watcher = host(w, "form")
	local menu = rowKey(ALPHA) .. "/acts/ctl/menu"
	m.click(menu)
	same(menuRows(m, menu), { "open-project Open Project", "edit Project settings…", "sync Sync now · Synced 2m ago", "-", "move-up Move up (disabled)", "move-down Move down", "-", "remove Remove…" }, "alpha: a source and its state, first")
	m.pick(menu, "sync")
	local sync = w.callsWith("sync")
	eq(sync[1].cwd, ALPHA, "in the project")
	m.click(menu)
	same(menuRows(m, menu)[3], "sync Syncing… (disabled)", "busy while it runs")
	m.pick(menu, "")
	send(b, "proj", { op = "sync", dir = ALPHA })
	eq(#w.callsWith("sync"), 1, "one at a time")
	w.reply(sync[1], { status = 1, stderr = "tracker said 401\n" })
	w.flush()
	w.say(watcher, FIXTURES["form-synced-bad"])
	has(textOf(m.node(noteKey(ALPHA))), "Sync failed: tracker said 401", "its failure under the row")
	eq(m.node(noteKey(ALPHA)).attrs.role, "alert", "announced")
	m.click(menu)
	same(menuRows(m, menu)[3], "sync Sync now · tracker said 401", "free again, with the failed pass's state")
	m.pick(menu, "")
	local beta = rowKey(BETA) .. "/acts/ctl/menu"
	m.click(beta)
	same(menuRows(m, beta), { "open-project Open Project", "edit Project settings…", "-", "move-up Move up", "move-down Move down (disabled)", "-", "remove Remove…" }, "beta: last, and no source, no Sync now")
	m.pick(beta, "")
	w.kvReadOnly = true
	m.click(beta)
	m.pick(beta, "move-up")
	w.kvReadOnly = false
	has(textOf(m.node(noteKey(BETA))), "Can't move it: ", "a failed move under its row")
	same(listed(w), { ALPHA, BETA }, "nothing moved")
	m.click(menu)
	m.pick(menu, "move-down")
	same(listed(w), { BETA, ALPHA }, "moved down")
	send(b, "proj", { op = "move", dir = ALPHA, by = -1 })
	eq(last(w.toasts).text, "It's already first", "the host refuses a step past the end of what's listed")
	same(listed(w), { BETA, ALPHA }, "and moved nothing")
	settle(w)
end)

case("two projects with the same display name: each one's dialog and its More settings act on its own checkout", function(w)
	local m, _, watcher = host(w, "form-twins")
	pickRow(m, BETA, "edit")
	has(textOf(m.node(DLG .. "/title")), "/r/beta · Project settings", "beta's, by what tells them apart")
	eq(m.node(DLG .. "/form/path/input").value, "/r/beta", "its checkout")
	m.click(DLG .. "/form/more")
	eq(last(m.sent).ev, "open", "More settings opens a pane")
	eq(last(m.sent).value, `{m.model.rev}\nsettings\n{BETA}`, "by dir, never by name")
	local urls = {}
	for _, e in w.events do
		if e.open then
			table.insert(urls, e.open)
		end
	end
	same(urls, { "roundhouse://project/%2Fr%2Fbeta/settings/_" }, "the Project block on beta's settings")
	m.type(DLG .. "/form/name/input", "Beta")
	m.click(DLG .. "/actions/go")
	eq(decode(w.store.projects)[2].name, "Beta", "beta's entry named")
	eq(decode(w.store.projects)[1].name, nil, "alpha's untouched")
	w.say(watcher, FIXTURES["form-twins"])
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
