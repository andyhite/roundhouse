--!strict
-- What the `roundhouse.loops` block's dashboard keeps across a reload, a restart or another pane: the page it was on
-- (the dashboard, Add project or Settings: its nav entry; a saved project's dir lands on the dashboard), the table's sort and folds, and the
-- forms' drafts, page and filter (keep: { forms, table }). A reload is the block's own save (w.close, then w.open with
-- b.saved); a block opened elsewhere starts from kv `dashboard`. Either restores with nothing sent; a draft whose submit is
-- on its way isn't kept; a reloaded block doesn't replay the args it opened with, while a new block's args beat what kv
-- kept, and a UI entry mounted again stays where the user went. FIXTURES `route` is a real towerView answer
-- (test/tern/ui/dashboard/entry-points.fixtures.js).
local fake, FIXTURES = ...
local case, eq, same, yes = fake.case, fake.eq, fake.same, fake.yes
local decode, encode = fake.jsonDecode, fake.jsonEncode

local ALPHA, BETA = "/r/alpha", "/r/beta"
local TABLE = "shell/desk/loops/table"
local ROW = `{TABLE}/%2Fr%2Falpha/row`
local ADD = "shell/page/add"
local PATH = ADD .. "/path/input"

-- roundhouse's host half with alpha and beta listed and the watcher's `route` answer drawn; no block open.
local function scene(w: any)
	w.kv.set("projects", { { path = ALPHA }, { path = BETA } })
	w.respond(function(call)
		return if table.find(call.argv, "candidates") then { status = 0, stdout = encode({ items = {} }) } elseif table.find(call.argv, "config") then { status = 0, stdout = "{}" } else nil
	end)
	w.load("host")
	w.flush()
	w.say(w.children[1], FIXTURES.route)
end

local function kept(w: any): any
	return decode(w.store.dashboard).keep
end

-- What a reopened or new block's mount must not have done: sent anything but what acts on the selection (the palette's
-- `acts`), started a process or handed a pane an event.
local function quiet(w: any, m: any, calls: number, events: number)
	for _, s in m.sent do
		eq(s.ev, "acts", "only the selection's actions sent")
	end
	eq(#w.calls, calls, "no process started")
	eq(#w.events, events, "nothing handed to a pane")
end

-- Add project with a typed path, as the user leaves it (no candidates: Other folder… is the only choice).
local function typeAdd(w: any, m: any)
	m.click("shell/head/actions/add")
	w.flush()
	m.type(PATH, "~/src/zeta")
end

case("a reload brings back the page and its draft, a block in any pane too, sending nothing", function(w)
	scene(w)
	local b = w.open(5)
	local m = b.mount
	typeAdd(w, m)
	eq(kept(w).forms.drafts["add.path"], "~/src/zeta", "the draft kept as it's typed")
	eq(decode(w.store.dashboard).entry, "add", "the page kept")
	local calls, events = #w.calls, #w.events
	local saved = b.saved
	w.close(5)
	for _, how in { "its own save", "kv `dashboard` in another pane" } do
		local again = if how == "its own save" then w.open(5, nil, saved) else w.open(6)
		local m2 = again.mount
		yes(m2.node(ADD), `{how}: on Add project`)
		eq(m2.node(PATH).value, "~/src/zeta", `{how}: its draft back in its field`)
		quiet(w, m2, calls, events)
		w.close(if how == "its own save" then 5 else 6)
	end
end)

-- The forms load only when a page draws them (tern/ui/dashboard/main.luau's lazy): what's kept for a form not shown is
-- written back unchanged by every event, and comes back once its page opens.
case("a draft kept for a form not shown survives the events before it opens, and comes back there", function(w)
	scene(w)
	local b = w.open(5)
	local m = b.mount
	typeAdd(w, m)
	m.click("shell/page/bar/back") -- Dashboard keeps the draft, Cancel drops it
	yes(m.node(TABLE), "on the dashboard")
	w.close(5)
	local m2 = w.open(6).mount
	yes(m2.node(TABLE), "the next block opens on the dashboard")
	m2.click(ROW .. "/name/id") -- events on the table write what's kept again
	m2.click(ROW .. "/name/id")
	eq(kept(w).forms.drafts["add.path"], "~/src/zeta", "still kept after them")
	local events = #w.events
	m2.click("shell/head/actions/add")
	eq(m2.node(PATH).value, "~/src/zeta", "its draft back in its field")
	eq(#w.events, events, "nothing handed to a pane")
end)

case("a page saved as a project's dir (the retired project page) comes back as the dashboard with that row focused: a reload and another pane", function(w)
	scene(w)
	w.kv.set("dashboard", { entry = ALPHA, tab = "", rail = 2400 })
	local b = w.open(5)
	local m = b.mount
	yes(m.node(TABLE), "its own: on the dashboard")
	eq(m.node("shell/page"), nil, "no page of the project")
	eq(m.focused, ROW .. "/name/id", "alpha's row focused")
	local saved = b.saved
	w.close(5)
	local calls = #w.calls
	local again = w.open(5, nil, saved).mount
	yes(again.node(TABLE), "a reload: the dashboard")
	w.close(5)
	yes(w.open(6).mount.node(TABLE), "kv in another pane: the dashboard too")
	eq(#w.calls, calls, "no process started")
end)

case("a reload keeps the table's sort and folds, a block in another pane too, sending nothing", function(w)
	scene(w)
	local b = w.open(5)
	local m = b.mount
	m.click(TABLE .. "/head/name/sort")
	m.click(ROW .. "/name/id")
	same({ kept(w).table.sort, kept(w).table.desc }, { "name", false }, "the sort kept")
	eq(kept(w).table.folds[ALPHA], false, "alpha's fold kept")
	local calls, events = #w.calls, #w.events
	local saved = b.saved
	w.close(5)
	for _, how in { "its own save", "kv `dashboard` in another pane" } do
		local again = if how == "its own save" then w.open(5, nil, saved) else w.open(6)
		eq(again.mount.node(TABLE .. "/head/name").attrs["aria-sort"], "ascending", `{how}: sorted by name`)
		eq(again.mount.node(ROW .. "/name/id").attrs["aria-expanded"], "false", `{how}: alpha folded`)
		quiet(w, again.mount, calls, events)
		w.close(if how == "its own save" then 5 else 6)
	end
end)

case("a reload keeps its page and doesn't replay the args it first opened with; a new block's args win over kv", function(w)
	scene(w)
	local b = w.open(5, { "project", ALPHA })
	w.flush()
	eq(b.mount.focused, ROW .. "/name/id", "alpha's row, by its args")
	b.mount.click("shell/head/actions/add")
	local saved = b.saved
	w.close(5)
	local again = w.open(5, { "project", ALPHA }, saved)
	w.flush()
	yes(again.mount.node(ADD), "still Add project: the args were handled once")
	w.close(5)
	local fresh = w.open(5, { "item", "run r1" })
	w.flush()
	eq(fresh.mount.model.nav.entry, ALPHA, "a new block's args beat what was kept")
	yes(fresh.mount.node("shell/veil/dialog"), "its session's details open")
end)

-- Tern mounts a block's UI entry again on its own (Reload on an entry paused for overrunning its budget, which a busy
-- machine does): the new instance draws where the user went, not where the entry point first sent the block.
case("a UI entry mounted again stays where the user went, not on the entry point's target", function(w)
	scene(w)
	local b = w.open(5, { "project", ALPHA })
	w.flush()
	eq(b.mount.focused, ROW .. "/name/id", "alpha's row, by its args")
	b.mount.click("shell/head/actions/settings")
	b.remount()
	yes(b.mount.node("shell/page/set"), "still Settings")
	b.mount.click("shell/page/bar/back")
	b.remount()
	yes(b.mount.node(TABLE), "still the dashboard")
	eq(b.mount.node("shell/page"), nil, "with no page")
end)
