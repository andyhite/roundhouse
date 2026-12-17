--!strict
-- The `roundhouse.loops` block's Dashboard (tern/ui/dashboard/main.luau, served by tern/host/dashboard.luau) on the fake
-- SDK, in a world of roundhouse's host half with its watcher's answers (`w.say(watcher, …)`): the head's summary, the
-- project table (its order, sort, folds by dir through refreshes and a rename, the in-flight lists with their breadcrumbs,
-- phases and latest actions, slot marks, unknown and zero spend), the global Needs you and Activity (never scoped by the
-- table), a session's details (no loop control, focus back), the anchored menus' rows, the offline, empty and
-- different-version states, the foot, and what a reopen keeps. FIXTURES `desk*` are real towerView answers
-- (test/tern/ui/dashboard/main.fixtures.js).
local fake, FIXTURES = ...
local case, eq, same, yes, has, lacks = fake.case, fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local decode = fake.jsonDecode

local HOME = "/home/sam/Code/"
local function D(name: string): string
	return HOME .. name
end
local function K(name: string): string
	return fake.kitPart(D(name))
end
local TABLE = "shell/desk/loops/table"
local function row(name: string): string
	return `{TABLE}/{K(name)}/row`
end

local function scene(w: any, fixture: string?): (any, any, any)
	local list = {}
	for _, n in { "roundhouse", "ballast", "vig", "brainforge", "audit-toolkit", "atlas", "ballast-2" } do
		table.insert(list, { path = D(n) })
	end
	w.kv.set("projects", list)
	w.respond(function(call)
		return if table.find(call.argv, "candidates") or table.find(call.argv, "config") then { status = 0, stdout = "{}" } else nil
	end)
	w.load("host")
	w.flush()
	local watcher = w.children[1]
	if fixture then
		w.say(watcher, FIXTURES[fixture])
	end
	local b = w.open(5)
	return b, b.mount, watcher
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

-- The projects' names in the table's order.
local function order(m: any): { string }
	local out = {}
	for _, g in m.node(TABLE).children do
		local n = m.node(g.key .. "/row/name/id/names/name")
		if n then
			table.insert(out, n.text)
		end
	end
	return out
end

local function sent(m: any, ev: string): any
	for i = #m.sent, 1, -1 do
		if m.sent[i].ev == ev then
			return m.sent[i]
		end
	end
	return nil
end

local function hand(m: any, model: any)
	m.model = model
	m.program.update(m.ui, model)
	m.settle()
end

-- ---- what it draws

case("the head sums every loop; the table lists each project once by name over its path, its loop, slots, ready, main, today and controls", function(w)
	local b, m = scene(w, "desk")
	eq(m.entry, "dashboard", "its entry")
	eq(b.kind, "roundhouse.loops", "the loops block")
	eq((string.gsub(textOf(m.node("shell/head/summary")), "%s+", " ")), "5/7 running 7/13 slots busy $10.00 today · partial", "running/listed, regular busy/slots, spend partial")
	lacks(textOf(m.node("shell/head")), "extra", "no extra workers: none shown")
	eq(textOf(m.node(TABLE .. "/head")), "Project Loop Slots Ready Main Today", "the sortable head")
	same(order(m), { "roundhouse", "ballast", "vig", "brainforge", "audit-toolkit", "atlas", "ballast-2" }, "the listed order")
	eq(textOf(m.node(row("roundhouse"))), "roundhouse ~/Code/roundhouse Running 6 Failing $2.50 Manage", "a running loop: Manage, main failing, its spend")
	eq(textOf(m.node(row("audit-toolkit"))), "audit-toolkit ~/Code/audit-toolkit Paused 7 Passing $0.00 Resume", "paused: Resume beside its menu")
	eq(textOf(m.node(row("atlas"))), "atlas ~/Code/atlas Stopped 8 Passing $0.00 Start", "stopped: Start")
	eq(#m.node(row("roundhouse") .. "/slots/marks").children, 4, "a mark per regular slot")
	eq(m.node(row("roundhouse") .. "/slots/marks").attrs["aria-label"], "3 of 4 regular slots busy", "its count in words")
	eq(m.node(row("atlas") .. "/slots/marks"), nil, "a stopped idle loop: no marks")
	eq(m.node(row("roundhouse") .. "/main").attrs["data-tone"], "error", "a failing main reads error")
	eq(m.node(row("roundhouse") .. "/today").attrs.title, "Some sessions' costs aren't known", "partial spend says so")
	has(textOf(m.node("shell/foot")), "Updated just now", "freshness")
end)

case("a project with sessions in flight unfolds into a list: activity, phase and elapsed, its ancestors then its title, what it does now", function(w)
	local _, m = scene(w, "desk")
	local flight = `{TABLE}/{K("ballast")}/flight`
	local rows = {}
	for _, c in m.node(flight).children do
		table.insert(rows, textOf(c))
	end
	same(rows, {
		"Fixing for 9m Window restoration Session layout Restore the selected tab Editing SessionStore.swift",
		"Implementing for 6m Release preparation Publish Homebrew formula Updating the release script",
		"Reviewing for 4m Window restoration Session layout Preserve split positions Checking saved window layouts",
	}, "three levels of breadcrumbs, each session one line")
	eq(m.node(flight .. "/run y2/icon").icon, "wrench", "fixing's icon")
	eq(m.node(flight .. "/run y3/icon").icon, "code", "implementing's")
	eq(m.node(flight .. "/run y1/icon").icon, "eye", "reviewing's")
	eq(m.node(flight .. "/run y1/trail/s1").icon, "chev-r", "a small chevron between ancestors")
	has(m.node(flight .. "/run y1").attrs.title, "Window restoration › Session layout › Preserve split positions · Reviewing for 4m", "the whole path in its tooltip")
	-- two workers at one stage: two rows, no new column
	local rh = `{TABLE}/{K("roundhouse")}/flight`
	eq(textOf(m.node(rh .. "/run x2/phase")), "Reviewing for 4m", "one reviewer")
	eq(textOf(m.node(rh .. "/run x3/phase")), "Reviewing for 2m", "the other")
	eq(#m.node(TABLE .. "/head").children, 7, "still seven columns")
	eq(m.node(`{TABLE}/{K("brainforge")}/flight`), nil, "an idle project has no list")
	eq(m.node(row("brainforge") .. "/name/id").tag, "div", "and no fold")
	eq(m.node(row("ballast") .. "/name/id").attrs["aria-expanded"], "true", "in flight: open by default")
end)

case("Needs you and Activity list every project's: decision first, project and type, age; newest activity first", function(w)
	local _, m = scene(w, "desk")
	local needs = m.node("shell/desk/side/needs")
	eq(textOf(m.node("shell/desk/side/needs/heading")), "Needs you 3", "a global count")
	has(textOf(needs), "Which shortcut should open project search? ballast · Question 7m", "a question")
	has(textOf(needs), "Review the new verification instructions brainforge · Proposal 27m", "a proposal")
	has(textOf(needs), "roundhouse · Blocked run", "a blocked run")
	local acts = {}
	for _, c in m.node("shell/desk/side/activity").children do
		if c.key ~= "shell/desk/side/activity/heading" then
			table.insert(acts, textOf(c))
		end
	end
	eq(#acts, 3, "three events")
	has(acts[1], "vig · Claimed", "newest first")
	has(acts[3], "ballast · Landed", "oldest last")
	has(textOf(m.node("shell/desk/side/activity/heading")), "Today", "all of today")
end)

-- ---- table interaction keeps the global lists

case("sort, fold and expand all follow each project by its dir through a refresh and a rename, and never touch the global lists", function(w)
	local _, m, watcher = scene(w, "desk")
	local side = textOf(m.node("shell/desk/side"))
	m.click(TABLE .. "/head/ready/sort")
	same(order(m), { "vig", "brainforge", "ballast-2", "ballast", "roundhouse", "audit-toolkit", "atlas" }, "Ready ascending, ties as listed")
	eq(m.node(TABLE .. "/head/ready").attrs["aria-sort"], "ascending", "said on its header")
	m.click(TABLE .. "/head/ready/sort")
	same(order(m), { "atlas", "audit-toolkit", "roundhouse", "ballast", "vig", "brainforge", "ballast-2" }, "again: descending")
	m.click(row("ballast") .. "/name/id")
	eq(m.node(`{TABLE}/{K("ballast")}/flight`), nil, "ballast folded")
	m.click(`{TABLE}/{K("roundhouse")}/flight/run x2`)
	m.press("escape")
	eq(textOf(m.node("shell/desk/side")), side, "sorting, folding and a session's details leave both lists as they were")
	w.say(watcher, FIXTURES["desk-moved"])
	same(order(m), { "atlas", "audit-toolkit", "roundhouse", "Ballast app", "vig", "brainforge", "ballast-2" }, "the sort holds; the renamed project keeps its place")
	eq(m.node(`{TABLE}/{K("ballast")}/flight`), nil, "its fold followed it through the rename")
	yes(m.node(`{TABLE}/{K("roundhouse")}/flight`) ~= nil, "roundhouse still open")
	eq(m.node(row("vig") .. "/name/id").tag, "div", "vig's last session ended: nothing to fold")
	eq(m.node(TABLE .. "/head/name/fold").attrs["aria-label"], "Expand all projects", "not all open")
	m.click(TABLE .. "/head/name/fold")
	yes(m.node(`{TABLE}/{K("ballast")}/flight`) ~= nil, "expand all opens ballast")
	eq(m.node(TABLE .. "/head/name/fold").attrs["aria-label"], "Collapse all projects", "now collapse")
	m.click(TABLE .. "/head/name/fold")
	eq(m.node(`{TABLE}/{K("roundhouse")}/flight`), nil, "collapse all folds every one")
	eq(m.node(`{TABLE}/{K("ballast")}/flight`), nil, "ballast too")
end)

-- ---- a session's details

case("a session opens its details: its path, project and origin, phase, latest activity and Show tab; never a loop control; Escape gives focus back", function(w)
	local _, m = scene(w, "desk")
	table.insert(w.panes, 21) -- its tab is open
	local key = `{TABLE}/{K("ballast")}/flight/run y1`
	m.focus(key)
	m.click(key)
	local dlg = m.node("shell/veil/dialog")
	yes(dlg ~= nil, "the dialog")
	eq(dlg.attrs.role, "dialog", "a dialog")
	eq(textOf(m.node("shell/veil/dialog/title")), "Window restoration › Session layout › Preserve split positions", "its whole path")
	has(textOf(dlg), "ballast · Regular slot · b1", "project, origin and issue")
	has(textOf(dlg), "Reviewing · 4m", "phase")
	has(textOf(dlg), "Latest activity Checking saved window layouts", "what it does now")
	for _, word in { "Pause", "Stop", "Restart", "Resume", "Manage" } do
		lacks(textOf(dlg), word, "no loop control: " .. word)
	end
	eq(m.focused, "shell/veil/dialog/actions/cancel", "Close focused")
	local acts = decode(sent(m, "acts").value)
	eq(acts["show-tab"].value, `{m.model.rev}\nitem\nrun y1`, "the palette's Show tab")
	m.click("shell/veil/dialog/actions/tab")
	eq(sent(m, "open").value, `{m.model.rev}\nitem\nrun y1`, "Show tab: its tab")
	m.press("escape")
	eq(m.node("shell/veil"), nil, "closed")
	eq(m.focused, key, "focus back on its row")
end)

case("manual workers: blue marks beside the regular ones, never in the denominator; zero regular marks while the loop is stopped", function(w)
	local _, m, watcher = scene(w, "desk-runs")
	local function marks(): (number, number, number)
		local all, busy, extra = 0, 0, 0
		for _, c in m.node(row("atlas") .. "/slots/marks").children do
			all += 1
			busy += if c.attrs["data-busy"] == "true" then 1 else 0
			extra += if c.attrs["data-extra"] == "true" then 1 else 0
		end
		return all - extra, busy, extra
	end
	eq(textOf(m.node(row("atlas") .. "/loop")), "Stopped", "a loop running Runs alone reads stopped")
	same({ marks() }, { 0, 0, 2 }, "stopped plus two: exactly two blue marks")
	eq(m.node(row("atlas") .. "/slots/marks").attrs["aria-label"], "No regular slots: the loop is stopped · 2 manual workers", "said in words")
	has(textOf(m.node(row("atlas"))), "Start", "Start stays offered")
	has(textOf(m.node("shell/head/summary")), "+2 extra", "the head counts them apart")
	-- flat under the project: no group or repeated label, each a blue icon with its origin on hover
	local flight = `{TABLE}/{K("atlas")}/flight`
	eq(#m.node(flight).children, 2, "two rows, no group heading")
	lacks(textOf(m.node(flight)), "Manual Run", "no repeated source label")
	for _, id in { "run m1", "run m2" } do
		eq(m.node(`{flight}/{id}`).attrs["data-origin"], "extra", `{id}: the blue worker icon`)
		has(m.node(`{flight}/{id}`).attrs.title, "Manual Run", `{id}: its origin on hover`)
	end
	-- its details: the origin, and never a loop or Run control
	m.focus(`{flight}/run m1`)
	m.click(`{flight}/run m1`)
	local dlg = m.node("shell/veil/dialog")
	has(textOf(dlg), "atlas · Manual Run · t1", "project, origin and issue")
	for _, word in { "Pause", "Stop", "Restart", "Resume", "Manage" } do
		lacks(textOf(dlg), word, "no control: " .. word)
	end
	m.press("escape")
	-- running with both kinds: three regular, all busy, plus the two blue
	w.say(watcher, FIXTURES["desk-mixed"])
	w.flush()
	same({ marks() }, { 3, 3, 2 }, "3/3 plus two manual workers")
	eq(textOf(m.node(row("atlas") .. "/loop")), "Running", "running")
	eq(#m.node(flight).children, 5, "all five at one depth")
	local blue = {}
	for _, c in m.node(flight).children do
		if c.attrs["data-origin"] == "extra" then
			table.insert(blue, string.match(c.key, "[^/]+$"))
		end
	end
	same(blue, { "run m1", "run m2" }, "only the manual ones blue, in among the regular ones by when they started")
end)

-- ---- the global lists act

case("a Needs you row opens that request in a Project block; an activity row naming an issue opens it; neither scopes the lists", function(w)
	local _, m = scene(w, "desk")
	local before = textOf(m.node("shell/desk/side"))
	m.click(`shell/desk/side/needs/{fake.kitPart("ask " .. D("ballast") .. "#b9")}`)
	eq(sent(m, "open").value, `{m.model.rev}\nneed\nask {D("ballast")}#b9`, "the request, by its row id")
	m.click(`shell/desk/side/activity/{fake.kitPart(D("vig") .. "\n2027-01-15T07:57:00.000Z")}`)
	eq(sent(m, "open").value, `{m.model.rev}\nissue\n{D("vig")}\nv1`, "the issue, in its project")
	eq(m.node(`shell/desk/side/activity/{fake.kitPart(D("atlas") .. "\n2027-01-15T07:52:00.000Z")}`).tag, "div", "an entry naming no issue opens nothing")
	eq(textOf(m.node("shell/desk/side")), before, "the lists as they were")
end)

-- ---- states

case("no project listed: the empty state with Add project, which opens its page; Dashboard goes back", function(w)
	local _, m = scene(w, "desk-empty")
	has(textOf(m.node("shell/empty")), "No projects yet Add a checkout to monitor it here. Its loop stays stopped. Add project", "the empty state")
	eq(m.node("shell/head/summary"), nil, "no summary")
	eq(m.node("shell/head/actions/all"), nil, "no All loops")
	m.click("shell/empty/add")
	has(textOf(m.node("shell/page")), "Add project", "its page")
	eq(decode(w.store.dashboard).entry, "add", "kept")
	m.click("shell/page/bar/back")
	yes(m.node("shell/empty") ~= nil, "back")
end)

case("a failing refresh keeps the snapshot readable: controls disabled, Reconnect asks again; the lists and details still open", function(w)
	local _, m = scene(w, "desk-down")
	has(textOf(m.node("shell/banner")), "Loop controls are unavailable.", "says why")
	yes(m.node("shell/head/actions/all").attrs.disabled ~= nil, "All loops disabled")
	yes(m.node("shell/head/actions/add").attrs.disabled ~= nil, "Add project disabled")
	yes(m.node(row("atlas") .. "/acts/ctl/quick").attrs.disabled ~= nil, "Start disabled")
	m.click(row("roundhouse") .. "/acts/ctl/menu")
	for _, r in m.menus[row("roundhouse") .. "/acts/ctl/menu"].rows do
		if type(r) == "table" and (r.id == "pause" or r.id == "stop") then
			eq(r.disabled, true, r.id .. " disabled")
		end
	end
	m.pick(row("roundhouse") .. "/acts/ctl/menu", "")
	m.click(`{TABLE}/{K("ballast")}/flight/run y1`)
	yes(m.node("shell/veil/dialog") ~= nil, "a session's details still open")
	m.press("escape")
	m.click("shell/banner/retry")
	eq(sent(m, "retry").value, tostring(m.model.rev), "Reconnect")
	eq(decode(sent(m, "acts").value).retry.ev, "retry", "the palette's Retry")
end)

case("a model from a host of another version draws only the notice and sends nothing", function(w)
	local _, m = scene(w, "desk")
	local model = m.model
	local older = table.clone(model)
	older.v = model.v + 1
	hand(m, older)
	has(m.text(), "This Roundhouse host runs a different version", "the notice")
	eq(m.node("shell"), nil, "nothing else")
	hand(m, model)
	yes(m.node(TABLE) ~= nil, "drawn again")
end)

-- ---- a reopen

case("a reopened block keeps its sort and folds and the page it was on, sending nothing but what acts", function(w)
	local b, m = scene(w, "desk")
	m.click(TABLE .. "/head/name/sort")
	m.click(row("ballast") .. "/name/id")
	local saved, calls = b.saved, #w.calls
	w.close(5)
	local m2 = w.open(5, nil, saved).mount
	same(order(m2), { "atlas", "audit-toolkit", "ballast", "ballast-2", "brainforge", "roundhouse", "vig" }, "sorted by name")
	eq(m2.node(`{TABLE}/{K("ballast")}/flight`), nil, "ballast folded")
	yes(m2.node(`{TABLE}/{K("roundhouse")}/flight`) ~= nil, "roundhouse open")
	eq(#w.calls, calls, "no process started")
end)
