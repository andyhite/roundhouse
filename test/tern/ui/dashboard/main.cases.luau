--!strict
-- The `roundhouse.loops` block's native dashboard (tern/ui/dashboard/main.luau, served by tern/host/dashboard.luau) on the fake SDK, in a
-- world of roundhouse's host half with its watcher's answers (`w.say(watcher, …)`): what it draws (the Overview's tiles and
-- cards, Needs you, a project's page and tabs, the rail, the dock, freshness, the empty, offline, stale and failing
-- states); a fresh install (offline, then the Overview at the first answer) and a native reopen (the block's save: same
-- page, tab and drafts, nothing sent); navigation (rail, narrow jump menu, tabs, keys, the rail's divider) kept in kv
-- `dashboard` and restored by the next block, in any pane; what it sends checked (a stale rev, a target no longer
-- listed, a nav naming nothing listed); Retry; the version the host speaks (a different one draws only a notice and
-- sends nothing); no capabilities granted; and the payload's bounds. FIXTURES `dash*` are real towerView answers
-- (test/tern/ui/dashboard/main.fixtures.js).
local fake, FIXTURES = ...
local case, eq, same, yes, has, lacks = fake.case, fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local decode, encode = fake.jsonDecode, fake.jsonEncode

local ALPHA, BETA = "/r/alpha", "/r/beta"
local LIMITS = decode(FIXTURES["dash-limits"])

-- roundhouse's host half with alpha and beta listed, its watcher's first answer `fixture` (none: not yet), and a block open
-- in pane 5. Returns the block, its mount and the watcher.
local function scene(w: any, fixture: string?): (any, any, any)
	w.kv.set("projects", { { path = ALPHA }, { path = BETA } })
	w.respond(function(call) -- Add project's choices and Settings' values, asked when those pages open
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

-- Every text under node n, joined with spaces.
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

-- The first node of class `class` (or a button, with none) whose text holds `want`: its key.
local function find(m: any, want: string, class: string?): string
	local hit = nil
	local function walk(n: any)
		if not hit and (if class then string.find(" " .. (n.classes or "") .. " ", " " .. class .. " ", 1, true) ~= nil else n.tag == "button") and string.find(textOf(n), want, 1, true) then
			hit = n.key
		end
		for _, c in n.children do
			walk(c)
		end
	end
	walk(m.node(""))
	if not hit then
		error(`no {class or "button"} holds {want}`)
	end
	return hit :: string
end

-- The rail's entries as drawn: { label text, current }.
local function rail(m: any): { string }
	local out = {}
	for _, c in m.node("shell/body/rail").children do
		table.insert(out, textOf(c) .. (if c.attrs["aria-current"] == "page" then " *" else ""))
	end
	return out
end

local function sent(m: any): any
	return m.sent[#m.sent]
end

-- A model with another protocol version than the host's, as an older host half would have handed this UI: handed to the
-- mount's update as the block's render would (the host's own version is one local constant, so a case can't change it).
local function hand(m: any, model: any)
	m.model = model
	m.program.update(m.ui, model)
	m.settle()
end

-- ---- mounted, updated, unmounted

case("the block mounts its dashboard in the pane's body with the Overview: tiles, a card per project, the rail and the dock", function(w)
	local b, m = scene(w, "dash")
	yes(m, "mounted")
	eq(m.entry, "dashboard", "its entry")
	eq(m.slot, "pane.body", "its slot")
	eq(b.kind, "roundhouse.loops", "the loops block")
	local text = m.text()
	has(text, "2 projects · 1 loop running", "the head's meta")
	has(text, "updated just now", "its freshness")
	for _, t in { "Busy 2/2", "Needs you 1 1 question", "Main all ok", "Spent today" } do
		has(text, t, "a tile")
	end
	has(textOf(m.node(find(m, "alpha", "rhd-card"))), "alpha running Slots 2/2 busy Main ok Queue 0 Waiting 1 for input Pause Stop… Slots… asks you a1 Parse the config generator working a2 Check the parser generator", "alpha's card")
	has(textOf(m.node(find(m, "beta", "rhd-card"))), "beta stopped 1 needs you", "beta's card, folded: no loop and no session")
	same(rail(m), { "Overview *", "Needs you 1", "alpha 2/2 · running", "beta 1 0/? · stopped", "Add project", "Settings" }, "the rail, the Overview current, Add project and Settings last")
	eq(textOf(m.node("shell/dock")), "1 loop running · 2/2 busy 1 needs you spend unknown updated just now ?", "the dock, ending in the Keys button")
	eq(m.focused, "shell/body/rail/overview", "focus on the selected entry")
	lacks(text, "not updated", "live")
	eq(m.node("shell/body").split.bp, 2400, "the rail's share")
end)

case("a new answer is handed over once under the next rev, its nodes kept; an unchanged one isn't; the closed block draws nothing more", function(w)
	local b, m, watcher = scene(w, "dash")
	local card = m.node(find(m, "alpha", "rhd-card"))
	local rev, updates = m.model.rev, m.updates
	w.say(watcher, FIXTURES.dash)
	eq(m.updates, updates, "no update while nothing changed")
	eq(m.model.rev, rev, "under the same rev")
	w.say(watcher, FIXTURES["dash-quiet"])
	eq(m.updates, (updates or 0) + 1, "one update")
	eq(m.model.rev, rev + 1, "under the next rev")
	yes(m.node(find(m, "alpha", "rhd-card")) == card, "the card's node kept")
	lacks(textOf(card), "Check the parser", "the ended session gone from it")
	w.close(5)
	eq(w.mounts["pane-5"], nil, "unmounted")
	local renders = b.renders
	w.say(watcher, FIXTURES.dash)
	eq(b.renders, renders, "nothing draws it any more")
end)

case("a fresh install, with no kept navigation and no save, is offline until the first answer, then the Overview", function(w)
	eq(w.store.dashboard, nil, "nothing kept")
	local _, m, watcher = scene(w)
	eq(m.model.state, "missing", "no answer yet")
	has(m.text(), "not connected", "the badge")
	has(m.text(), "Roundhouse isn't connected", "the offline state")
	eq(m.node("shell/body"), nil, "no rail or page")
	w.say(watcher, FIXTURES.dash)
	eq(m.model.state, "live", "live")
	same(rail(m)[1], "Overview *", "the Overview")
	lacks(m.text(), "isn't connected", "online")
	has(m.text(), "alpha", "its projects")
end)

case("a reopened block (its save) comes back on the same page and tab with its draft, sending nothing", function(w)
	local b, m = scene(w, "dash")
	m.click("shell/body/rail/%2Fr%2Fbeta")
	m.click("shell/body/page/tabs/needs")
	m.click("shell/body/page/tab/inbox/body/list/ask %2Fr%2Fbeta#q1")
	local field = nil
	local function walk(n: any)
		if not field and n.tag == "textarea" then
			field = n.key
		end
		for _, c in n.children do
			walk(c)
		end
	end
	walk(m.node("shell/body/page/tab"))
	m.type(assert(field, "the reply field"), "Call it parse 🚀")
	local saved, calls, events = b.saved, #w.calls, #w.events
	w.close(5)
	local b2 = w.open(5, nil, saved)
	local m2 = b2.mount
	same(rail(m2)[4], "beta 1 0/? · stopped *", "beta current")
	eq(m2.node("shell/body/page/tabs/needs").attrs["aria-selected"], "true", "its Needs you tab")
	local again = nil
	local function find2(n: any)
		if not again and n.tag == "textarea" then
			again = n.key
		end
		for _, c in n.children do
			find2(c)
		end
	end
	find2(m2.node("shell/body/page/tab"))
	eq(m2.node(assert(again, "the reply field again")).value, "Call it parse 🚀", "its draft back in its field")
	for _, s in m2.sent do
		eq(s.ev, "acts", "only what acts on its selection, which the palette needs")
	end
	eq(#w.calls, calls, "no process started")
	eq(#w.events, events, "nothing handed to a pane")
end)

case("the dashboard entry declares no capabilities, and every page draws and acts without ui.cap", function(w)
	eq(decode(FIXTURES["dash-manifest"]).capabilities, false, "plugin.toml's [ui.dashboard] asks for none")
	local _, m = scene(w, "dash")
	-- PaneUI is the fake's strict table: reading an unknown member (ui.cap among them) raises, so a draw or an event that
	-- touched a grant would fail here
	for _, entry in { "shell/body/rail/needs", "shell/body/rail/%2Fr%2Falpha", "shell/body/rail/add", "shell/body/rail/settings", "shell/body/rail/overview" } do
		m.click(entry)
		yes(m.text() ~= "", "drew")
	end
	m.click("shell/body/rail/%2Fr%2Falpha")
	for _, t in { "sessions", "needs", "issues", "board", "feed" } do
		m.click("shell/body/page/tabs/" .. t)
		eq(m.node("shell/body/page/tabs/" .. t).attrs["aria-selected"], "true", t)
	end
end)

case("a model from a host of another version draws only the notice and sends nothing; the right version draws normally again", function(w)
	local _, m = scene(w, "dash")
	local model = m.model
	local sends = #m.sent
	local older = table.clone(model)
	older.v = model.v + 1
	hand(m, older)
	local text = m.text()
	has(text, "This Roundhouse host runs a different version: reload the plugin (or restart Tern)", "the notice")
	lacks(text, "alpha", "nothing else drawn")
	eq(m.node("shell/body"), nil, "no rail or page")
	-- an event on what was drawn before reaches the entry's hook and sends nothing
	local ok = pcall(m.program.event, m.ui, { key = "shell/body/rail/needs", ev = "click", value = "", target = "shell/body/rail/needs", shift = false, alt = false, primary = false, secondary = false, clicks = 1, x = 0, y = 0, clientX = 0, clientY = 0, dx = 0, dy = 0 })
	yes(ok, "the hook took it")
	eq(#m.sent, sends, "nothing sent")
	hand(m, model)
	lacks(m.text(), "different version", "the notice gone")
	has(m.text(), "alpha", "drawn again")
	same(rail(m)[1], "Overview *", "the Overview")
end)

-- ---- navigation

case("the rail opens Needs you and a project's page, whose tabs switch; each move is kept and the next block starts there", function(w)
	local b, m = scene(w, "dash")
	m.click("shell/body/rail/needs")
	local function navOf(): any
		local d = decode(w.store.dashboard)
		return { entry = d.entry, tab = d.tab, rail = d.rail }
	end
	same(navOf(), { entry = "needs", tab = "sessions", rail = 2400 }, "kept")
	m.click("shell/body/rail/%2Fr%2Falpha")
	same(rail(m)[3], "alpha 2/2 · running *", "alpha current")
	has(m.text(), "alpha running /r/alpha Pause Stop… Slots… Move up Move down Settings Remove… Slots 2 / 2 2 generators", "its head, controls, management and tiles")
	eq(m.node("shell/body/page/tabs/sessions").attrs["aria-selected"], "true", "Sessions first")
	m.click("shell/body/page/tabs/needs")
	has(textOf(m.node("shell/body/page/tab")), "Nothing needs you", "its own Needs you inbox: a live ask is the session's state, not a need")
	lacks(textOf(m.node("shell/body/page/tab")), "q1", "not beta's")
	m.click("shell/body/page/tabs/issues")
	same(navOf(), { entry = ALPHA, tab = "issues", rail = 2400 }, "kept")
	local b2 = w.open(6)
	local m2 = b2.mount
	eq(m2.node("shell/body/page/tabs/issues").attrs["aria-selected"], "true", "the next block on alpha's Issues")
	eq(m2.focused, "shell/body/rail/%2Fr%2Falpha", "focus on its entry")
	same(b.saved.nav.entry, ALPHA, "this block's own save")
end)

case("a kept project that's no longer listed opens the Overview; the open block leaves a page whose project went", function(w)
	w.kv.set("dashboard", { entry = BETA, tab = "needs", rail = 3000 })
	local _, m, watcher = scene(w, "dash-alpha")
	same(rail(m)[1], "Overview *", "the Overview")
	eq(m.node("shell/body").split.bp, 3000, "the kept rail share")
	w.say(watcher, FIXTURES.dash)
	m.click("shell/body/rail/%2Fr%2Fbeta")
	same(rail(m)[4], "beta 1 0/? · stopped *", "on beta")
	w.say(watcher, FIXTURES["dash-alpha"])
	same(rail(m)[1], "Overview *", "back on the Overview once beta went")
end)

case("two blocks keep one navigation: what one moves to, a block opened after starts from, the open one staying put", function(w)
	local _, a = scene(w, "dash")
	local b = w.open(6).mount
	a.click("shell/body/rail/%2Fr%2Fbeta")
	same(rail(b)[1], "Overview *", "the other block stays put")
	b.click("shell/body/rail/needs")
	same(rail(a)[4], "beta 1 0/? · stopped *", "and this one")
	same(rail(w.open(7).mount)[2], "Needs you 1 *", "the next block: the last move")
end)

case("narrow navigation: the head's jump menu lists every entry with its count and opens the one picked; a cancel changes nothing", function(w)
	local _, m = scene(w, "dash")
	local jump = "shell/head/jump"
	eq(textOf(m.node(jump)), "Overview", "it names the page")
	m.click(jump)
	local menu = m.menus[jump]
	local items = {}
	for _, r in menu.rows do
		table.insert(items, r.label)
	end
	same(items, { "Overview", "Needs you · 1", "alpha", "beta · 1", "Add project", "Settings" }, "every entry")
	eq(menu.opts.select, "overview", "on the page shown")
	m.pick(jump, BETA)
	eq(textOf(m.node(jump)), "beta", "beta shown")
	same(decode(w.store.dashboard).entry, BETA, "kept")
	m.click(jump)
	m.pick(jump, "")
	eq(textOf(m.node(jump)), "beta", "a cancel stays")
end)

case("the rail's divider is bound; a drag's share is kept, held between 12% and 50%", function(w)
	local _, m = scene(w, "dash")
	local split = m.node("shell/body").split
	same({ split.first, split.grip, split.second }, { "shell/body/rail", "shell/body/grip", "shell/body/page" }, "the three slots")
	m.event("shell/body", "resize", "0.31")
	eq(decode(w.store.dashboard).rail, 3100, "kept")
	m.event("shell/body", "resize", "0.9")
	eq(decode(w.store.dashboard).rail, 5000, "at most half")
	m.event("shell/body", "resize", "0.01")
	eq(decode(w.store.dashboard).rail, 1200, "at least 12%")
	eq(w.open(6).mount.node("shell/body").split.bp, 1200, "the next block's")
end)

case("keys: ↑/↓, Home and End move focus along the rail; ←/→ and [ ] switch a project's tabs", function(w)
	local _, m = scene(w, "dash")
	yes(m.press("down"), "↓ claimed in the rail")
	eq(m.focused, "shell/body/rail/needs", "↓")
	m.press("end")
	eq(m.focused, "shell/body/rail/settings", "End")
	m.press("home")
	eq(m.focused, "shell/body/rail/overview", "Home")
	m.press("up")
	eq(m.focused, "shell/body/rail/overview", "↑ at the top stays")
	m.focus("shell/body/rail/%2Fr%2Falpha")
	m.click("shell/body/rail/%2Fr%2Falpha")
	m.focus("shell/body/page/tabs/sessions")
	m.press("right")
	eq(m.focused, "shell/body/page/tabs/needs", "→ moves to the next tab")
	eq(m.node("shell/body/page/tabs/needs").attrs["aria-selected"], "true", "and shows it")
	m.press("left")
	m.press("left")
	eq(m.node("shell/body/page/tabs/sessions").attrs["aria-selected"], "true", "← stops at the first")
	m.press("[")
	eq(m.node("shell/body/page/tabs/feed").attrs["aria-selected"], "true", "[ wraps to the last")
	m.press("]")
	eq(m.node("shell/body/page/tabs/sessions").attrs["aria-selected"], "true", "] wraps to the first")
	same(decode(w.store.dashboard).tab, "sessions", "each switch kept")
end)

-- ---- presses and what's checked

case("a session's row shows its tab", function(w)
	local _, m = scene(w, "dash")
	table.insert(w.panes, 7)
	m.click(find(m, "asks you a1"))
	same(w.events[#w.events], { pane = 5, open = "roundhouse://focus/7" }, "the session's pane shown")
end)

case("an open or a retry from a model since replaced is refused, saying so, and does nothing", function(w)
	local b, m, watcher = scene(w, "dash")
	table.insert(w.panes, 7)
	local stale = m.model.rev
	w.say(watcher, FIXTURES["dash-quiet"])
	eq(m.model.rev, stale + 1, "a newer model handed")
	local events, writes = #w.events, #watcher.writes
	b.event({ ev = "open", value = `{stale}\nitem\nrun r1` })
	eq(#w.events, events, "no tab shown")
	eq(w.toasts[#w.toasts].text, "That changed before your click", "said")
	b.event({ ev = "retry", value = `{stale}` })
	eq(#w.toasts, 2, "a stale retry too")
	eq(#watcher.writes, writes, "no retry")
	-- the same press on the current model goes through
	b.event({ ev = "open", value = `{m.model.rev}\nitem\nrun r1` })
	same(w.events[#w.events], { pane = 5, open = "roundhouse://focus/7" }, "shown")
end)

case("an open naming what the answer no longer lists says so; a nav naming nothing listed isn't kept; malformed events do nothing", function(w)
	local b, m, watcher = scene(w, "dash")
	m.click("shell/body/rail/%2Fr%2Fbeta")
	local kept = w.store.dashboard
	w.say(watcher, FIXTURES["dash-alpha"]) -- beta leaves the answer
	local at = m.model.rev
	b.event({ ev = "open", value = `{at}\nproject\n/r/beta` })
	eq(w.toasts[#w.toasts].text, "That project is no longer listed", "a project gone")
	b.event({ ev = "open", value = `{at}\nitem\nask /r/beta#q1` })
	eq(w.toasts[#w.toasts].text, "That item is no longer listed", "an item gone")
	eq(#w.newBlocks, 0, "nothing opened")
	kept = w.store.dashboard
	b.event({ ev = "nav", value = "2400\nneeds\n/r/beta" })
	b.event({ ev = "nav", value = "2400\nneeds\n/etc" })
	eq(w.store.dashboard, kept, "neither kept")
	local calls, events = #w.calls, #w.events
	for _, ev in { { ev = "open", value = "1\nctl\nstop /r/alpha" }, { ev = "open", value = "nope" }, { ev = "run", value = "rm -rf /" }, { ev = "nav", value = "x\ny" }, { ev = "open" } } do
		b.event(ev)
	end
	eq(#w.newBlocks + #w.events - events, 0, "nothing acted on")
	eq(#w.calls, calls, "no process started")
	eq(w.store.dashboard, kept, "nothing kept")
end)

-- ---- states

case("with no answer the block is offline with Retry, which asks the watcher again", function(w)
	local _, m, watcher = scene(w)
	has(m.text(), "not connected", "the badge")
	has(m.text(), "Roundhouse isn't connected", "the offline state")
	local writes = #watcher.writes
	m.click(find(m, "Retry"))
	eq(#watcher.writes, writes + 1, "the watcher asked at once")
	w.say(watcher, FIXTURES.dash)
	has(m.text(), "alpha", "the answer drawn")
	lacks(m.text(), "isn't connected", "online")
end)

case("a silent watcher leaves its last answer under a banner with its age and Retry, which asks again; a new answer clears it", function(w)
	local _, m, watcher = scene(w, "dash")
	w.advance(120000)
	has(m.text(), "not updated for 2 min", "the badge")
	has(textOf(m.node("shell/banner")), "Roundhouse hasn't updated this for 2 min Retry", "the banner")
	has(m.text(), "alpha", "its last answer still drawn")
	local writes = #watcher.writes
	m.click("shell/banner/retry")
	yes(#watcher.writes > writes, "the watcher asked again")
	w.say(watcher, FIXTURES.dash)
	eq(m.node("shell/banner"), nil, "the banner gone once it's live")
end)

case("the tower's own failure shows as an error banner over its kept answer; no project listed is an empty state", function(w)
	local _, m, watcher = scene(w, "dash-down")
	eq(m.node("shell/banner").attrs["data-tone"], "error", "an error banner")
	has(textOf(m.node("shell/banner")), "roundhouse tower --watch exited 1", "its error")
	has(m.text(), "alpha", "its kept answer")
	w.say(watcher, FIXTURES["dash-empty"])
	has(m.text(), "No projects yet Add a checkout to start building its kata issues. Add project Settings", "the empty state")
	eq(m.node("shell/body"), nil, "no rail or page")
	m.click(find(m, "Add project"))
	eq(m.node("shell/body/rail/add").attrs["aria-current"], "page", "its Add project opens that page, with the rail")
end)

-- ---- bounds

case("a large answer's shell stays within its bounds and draws, saying how many the dashboard holds besides", function(w)
	local s = decode(FIXTURES["dash-big"]).shell
	eq(#s.projects + s.more.projects, 45, "every project shown or counted")
	eq(#s.needs + s.more.needs, 60, "every item shown or counted")
	for _, p in s.projects do
		yes(#p.sessions <= LIMITS.sessions, "sessions within their bound")
		eq(#p.sessions + p.more, 10, `{p.dir}'s sessions shown or counted`)
	end
	local _, m = scene(w, "dash-big")
	has(m.text(), `{s.more.projects} more projects not shown`, "the projects left out")
	eq(#m.node("shell/body/rail").children, 4 + #s.projects, "a rail entry per project shown, and Add project and Settings")
end)

-- ==== the Overview and rail at their edges: a waiting check, a path with #, shared folder names, a kept rail share,
-- projects that can't be read. Their answers are host/service.fixtures.js's; in a block of its own, with its scene helpers.
do
local eq, same, yes, has, lacks = fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local decode, encode = fake.jsonDecode, fake.jsonEncode
local function case(name: string, run: (any) -> ())
	fake.case("dashboard-more: " .. name, run)
end

local DRY = { status = 1, stdout = '{"error":"no preview here"}' } -- a running loop's preview: not what these cases are about

-- The host half with `projects` listed, a block open in pane 5 and its watcher started, answered with `fixture`:
-- (block, watcher).
local function scene(w: any, projects: { string }, fixture: string?): (any, any)
	w.respond(function(call)
		return if table.find(call.argv, "--dry-run") then DRY else nil
	end)
	local list = {}
	for _, p in projects do
		table.insert(list, { path = p })
	end
	w.kv.set("projects", list)
	w.load("host")
	local b = w.open(5)
	w.flush()
	local watcher = w.children[1]
	if fixture then
		yes(FIXTURES[fixture], `no fixture {fixture}`)
		w.say(watcher, FIXTURES[fixture])
	end
	return b, watcher
end

local function go(b: any, dir: string)
	b.event({ ev = "action", act = "project", value = dir })
end

local function count(haystack: string, needle: string): number
	local n, from = 0, 1
	while true do
		local at = string.find(haystack, needle, from, true)
		if not at then
			return n
		end
		n += 1
		from = at + #needle
	end
end

-- ---- a check waiting for the verification lock
case("a check waiting for the verification lock shows with its holder and place in line, and the wait clears when its check starts or is cancelled", function(w)
	local dir = "/r/omicron"
	local b, watcher = scene(w, { dir }, "mainb-verify-waits")
	go(b, dir)
	local text = b.mount.text()
	eq(count(text, "waiting for verification"), 2, "two waits in the Sessions cards")
	has(text, "runs the check · 4 min", "the holder's card")
	has(text, "Publish omicron", "the merge's session card")
	has(text, "waits for the check, 1st in line · 12 min · held by check by hand (4 min)", "the merge's card")
	has(text, "waits for the check, 2nd in line · 18 min · held by check by hand (4 min)", "the third check's card")
	-- the third check is cancelled: its card goes
	w.say(watcher, FIXTURES["mainb-verify-cancelled"])
	text = b.mount.text()
	eq(count(text, "waiting for verification"), 1, "one wait left")
	lacks(text, "2nd in line", "the cancelled wait")
	-- the holder finishes and the merge's check starts: its card says checking
	w.say(watcher, FIXTURES["mainb-verify-started"])
	text = b.mount.text()
	lacks(text, "waiting for verification", "no wait left")
	has(text, "checking", "the merge's card")
	has(text, "runs the check · 0 min", "the merge's card")
end)

case("in machine scope a waiting check names every held slot, another repo's by its repo", function(w)
	local dir = "/r/chi"
	local b = scene(w, { dir }, "mainb-verify-machine")
	go(b, dir)
	local text = b.mount.text()
	has(text, "waits for the check, 1st in line · 0 min · 2 of 2 slots held: psi t7 (0 min), check by hand (0 min)", "the session's wait")
	has(text, "runs the check · 0 min", "its second line")
end)

-- ---- a path with # in it
case("a project at a path with # in it has its questions answered in its own directory: the reply names the question, not a part of the path", function(w)
	local dir = "/r/c#-app"
	local b = scene(w, { dir }, "mainb-hash")
	local id = `ask {dir}#q1`
	b.event({ ev = "need", value = encode({ op = "reply", id = id, text = "Plum", ask = decode(FIXTURES["mainb-hash"]).shellNeeds.targets[id].asks }) })
	local reply = w.callsWith("reply")
	eq(#reply, 1, "reply runs")
	same({ table.unpack(reply[1].argv, 3) }, { "reply", "q1", "-m", "Plum" }, "the reply's arguments")
	eq(reply[1].cwd, dir, "the reply's directory")
	w.reply(reply[1], { status = 0 })
	w.flush()
end)

-- ---- projects that share a folder name
case("two projects with the same folder name are told apart by their paths, each page listing only its own session", function(w)
	local b = scene(w, { "/r/work/app", "/r/side/app" }, "views_samename")
	for _, x in { { "/r/side/app", "s1 work", "w1 work" }, { "/r/work/app", "w1 work", "s1 work" } } do
		go(b, x[1])
		local text = b.mount.text()
		has(text, x[1], "the page's head")
		has(text, x[2], `{x[1]}'s session`)
		lacks(text, x[3], `{x[1]}'s page`)
	end
end)

-- ---- a kept navigation
case("a block opened with a kept rail share draws it there, held to the rail's bounds; a share that isn't a number is the default", function(w)
	w.kv.set("dashboard", { entry = "overview", tab = "", rail = 3000 })
	local b = scene(w, { "/r/alpha" }, "service overview")
	eq(b.mount.model.nav.rail, 3000, "the kept share")
	w.close(5)
	w.kv.set("dashboard", { entry = "overview", tab = "", rail = 99999 })
	eq(w.open(5).mount.model.nav.rail, 5000, "held to its widest")
	w.close(5)
	w.kv.set("dashboard", { entry = "overview", tab = "", rail = "wide" })
	eq(w.open(5).mount.model.nav.rail, nil, "the default split")
end)

-- ---- projects whose state can't be read
case("a project that can't be read is listed, drawn as an error and counted nowhere: the head and the dock say the answer is partial, Needs you lists it as unknown with why, and a cost it can't know is never $0", function(w)
	local b = scene(w, { "/r/alpha", "/r/beta", "/r/delta", "/r/gamma" }, "service overview")
	local text = b.mount.text()
	has(text, "4 projects · 2 loops running partial · gamma, delta not fully read", "the head")
	has(text, "Busy 2/5 2 loops running", "the stats count only what was read")
	has(text, "Spent today $2.25+ 2 sessions · 1 cost unknown", "an unknown cost is a floor, never $0")
	has(text, "delta error gamma 0/? · not set up (partial)", "the rail")
	has(text, "$2.25+ today partial · gamma, delta not fully read", "the dock")
	w.close(5)
	w.kv.set("dashboard", { entry = "needs", tab = "", rail = 2400 })
	text = w.open(5).mount.text()
	has(text, "1 item · oldest 12m", "only what was read counts as needing you")
	has(text, "delta unknown delta delta · ENOTDIR: not a directory, scandir '/r/delta/.git/roundhouse/runs'", "delta, unknown, with why")
	has(text, "gamma unknown gamma gamma · Unreadable state: /r/gamma/.git/roundhouse/runs/torn.json", "gamma, unknown, with why")
	w.close(5)
	w.kv.set("dashboard", { entry = "/r/delta", tab = "sessions", rail = 2400 })
	text = w.open(5).mount.text()
	has(text, "delta error /r/delta", "delta's page")
	has(text, "Slots ? not read Main unknown", "nothing read of it is a figure")
end)
end
