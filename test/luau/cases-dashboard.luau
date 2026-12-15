--!strict
-- The dashboard preview (sidebar/, package roundhouse-sidebar: its window half mounting its `dashboard` entry in
-- overlay.modal) on the fake SDK: offered only with ROUNDHOUSE_PREVIEW=1; mount, update and unmount on the file roundhouse's
-- host half writes (shell.json); what it draws (the Overview's tiles and cards, Needs you, a project's page and tabs, the
-- rail, the dock, freshness, the empty, offline, stale and failing states); navigation (rail, narrow jump menu, tabs, keys,
-- the rail's divider) kept in kv and restored by the next mount, in any window; what it sends checked (a stale rev, a
-- target no longer listed, a nav naming nothing listed); Retry; the payload's bounds; and roundhouse's side, the host half
-- writing the file. FIXTURES `dash*` are real towerView answers' shells (cases-dashboard.fixtures.js).
local fake, FIXTURES = ...
local case, eq, same, yes, has, lacks = fake.case, fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local decode, encode = fake.jsonDecode, fake.jsonEncode

local SIDEBAR = "roundhouse-sidebar"
local FILE = "/state/plugin-data/roundhouse/shell.json"
local DASH = "roundhouse-dashboard"
local ALPHA, BETA = "/r/alpha", "/r/beta"
local LIMITS = decode(FIXTURES["dash-limits"])

-- The file as roundhouse's host half writes it: fixture's shell, written `ago` seconds before now.
local function write(w: any, fixture: string, ago: number?)
	w.files[FILE] = encode({ at = fake.EPOCH + w.now // 1000 - (ago or 0), shell = decode(FIXTURES[fixture]).shell })
end

-- The sidebar package's window half with the file written from `fixture` (none: no file), the preview on, and the preview
-- opened: its mount.
local function scene(w: any, fixture: string?): any
	if fixture then
		write(w, fixture)
	end
	w.env.ROUNDHOUSE_PREVIEW = "1"
	w.kv.set("indicator", false) -- the status bar's button and its reads aside: only the preview here
	w.load("window")
	w.flush()
	w.commands.dashboard.run(w.cx)
	return w.mounts[DASH]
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

-- ---- offered, mounted, updated, unmounted

case("the preview is offered only with ROUNDHOUSE_PREVIEW=1; without it the command mounts nothing", function(w)
	write(w, "dash")
	w.load("window")
	w.flush()
	yes(not w.commands.dashboard.available(), "not offered")
	w.commands.dashboard.run(w.cx)
	eq(w.mounts[DASH], nil, "nothing mounted")
	local w2 = fake.world(fake.sources.packages[SIDEBAR])
	w2.env.ROUNDHOUSE_PREVIEW = "1"
	w2.load("window")
	yes(w2.commands.dashboard.available(), "offered with it")
end, SIDEBAR)

case("the preview mounts its named entry in the modal slot with the Overview: tiles, a card per project, the rail and the dock", function(w)
	local m = scene(w, "dash")
	yes(m, "mounted")
	eq(m.entry, "dashboard", "its entry")
	eq(m.slot, "overlay.modal", "its slot")
	eq(m.model.rev, 1, "the first model's rev")
	local text = m.text()
	has(text, "2 projects · 1 loop running", "the head's meta")
	has(text, "updated just now", "its freshness")
	for _, t in { "Busy 2/2", "Needs you 2 1 question · 1 agent ask", "Main all ok", "Spent today" } do
		has(text, t, "a tile")
	end
	has(textOf(m.node(find(m, "alpha", "rhd-card"))), "alpha running 1 needs you Slots 2/2 busy Main ok Queue 0 Waiting 1 for input Pause Stop… Slots… asks you a1 Parse the config generator working a2 Check the parser generator", "alpha's card")
	has(textOf(m.node(find(m, "beta", "rhd-card"))), "beta stopped 1 needs you", "beta's card, folded: no loop and no session")
	same(rail(m), { "Overview *", "Needs you 2", "alpha 1 2/2 · running", "beta 1 0/? · stopped", "Add project", "Settings" }, "the rail, the Overview current, Add project and Settings last")
	eq(textOf(m.node("shell/dock")), "1 loop running · 2/2 busy 2 need you spend unknown updated just now", "the dock")
	eq(m.focused, "shell/body/rail/overview", "focus on the selected entry")
	lacks(text, "not updated", "live")
	eq(m.node("shell/body").split.bp, 2400, "the rail's share")
end, SIDEBAR)

case("a changed file is handed over once under the next rev, its nodes kept; an unchanged one isn't; the command again unmounts it and its reads stop", function(w)
	local m = scene(w, "dash")
	local card = m.node(find(m, "alpha", "rhd-card"))
	w.advance(10000)
	eq(m.updates, nil, "no update while nothing changed")
	write(w, "dash-quiet")
	w.advance(2000)
	eq(m.updates, 1, "one update")
	eq(m.model.rev, 2, "under the next rev")
	yes(m.node(find(m, "alpha", "rhd-card")) == card, "the card's node kept")
	lacks(textOf(card), "Check the parser", "the ended session gone from it")
	w.commands.dashboard.run(w.cx)
	eq(w.mounts[DASH], nil, "unmounted")
	local reads = 0
	for _, p in w.fileReads do
		reads += if p == FILE then 1 else 0
	end
	w.advance(10000)
	local after = 0
	for _, p in w.fileReads do
		after += if p == FILE then 1 else 0
	end
	eq(after, reads, "no reads of shell.json once it's gone")
end, SIDEBAR)

-- ---- navigation

case("the rail opens Needs you and a project's page, whose tabs switch; each move is kept and the next mount starts there", function(w)
	local m = scene(w, "dash")
	m.click("shell/body/rail/needs")
	has(m.text(), "question q1 Name the parser beta · Which name for q1?", "Needs you lists every item")
	same(decode(w.store.dashboard), { entry = "needs", tab = "sessions", rail = 2400 }, "kept")
	m.click("shell/body/rail/%2Fr%2Falpha")
	same(rail(m)[3], "alpha 1 2/2 · running *", "alpha current")
	has(m.text(), "alpha running /r/alpha Pause Stop… Slots… Move up Move down Settings Remove… Slots 2 / 2 2 generators", "its head, controls, management and tiles")
	eq(m.node("shell/body/page/tabs/sessions").attrs["aria-selected"], "true", "Sessions first")
	has(textOf(m.node("shell/body/page/tab")), "Reading the sessions…", "the native Sessions tab, before its file is written")
	m.click("shell/body/page/tabs/needs")
	has(textOf(m.node("shell/body/page/tab")), "agent asks a1 Parse the config", "its own needs")
	lacks(textOf(m.node("shell/body/page/tab")), "q1", "not beta's")
	m.click("shell/body/page/tabs/issues")
	has(textOf(m.node("shell/body/page/tab")), "Reading the issues…", "the native Issues tab, before its file is written")
	same(decode(w.store.dashboard), { entry = ALPHA, tab = "issues", rail = 2400 }, "kept")
	w.commands.dashboard.run(w.cx)
	w.commands.dashboard.run(w.cx)
	local m2 = w.mounts[DASH]
	eq(m2.node("shell/body/page/tabs/issues").attrs["aria-selected"], "true", "the next mount on alpha's Issues")
	eq(m2.focused, "shell/body/rail/%2Fr%2Falpha", "focus on its entry")
end, SIDEBAR)

case("a kept project that's no longer listed opens the Overview; the open preview leaves a page whose project went", function(w)
	write(w, "dash-alpha")
	w.kv.set("dashboard", { entry = BETA, tab = "needs", rail = 3000 })
	local m = scene(w, nil)
	same(rail(m)[1], "Overview *", "the Overview")
	eq(m.node("shell/body").split.bp, 3000, "the kept rail share")
	write(w, "dash")
	w.advance(2000)
	m.click("shell/body/rail/%2Fr%2Fbeta")
	same(rail(m)[4], "beta 1 0/? · stopped *", "on beta")
	write(w, "dash-alpha")
	w.advance(2000)
	same(rail(m)[1], "Overview *", "back on the Overview once beta went")
end, SIDEBAR)

case("two windows keep one navigation: what one moves to, the other's next mount starts from, its open one staying put", function(w)
	local a = scene(w, "dash")
	local w2 = fake.world(fake.sources.packages[SIDEBAR])
	w2.files, w2.store = w.files, w.store
	local b = scene(w2, nil)
	a.click("shell/body/rail/%2Fr%2Fbeta")
	same(rail(b)[1], "Overview *", "the other window's open preview stays put")
	b.click("shell/body/rail/needs")
	same(rail(a)[4], "beta 1 0/? · stopped *", "and this one's")
	w2.commands.dashboard.run(w2.cx)
	w2.commands.dashboard.run(w2.cx)
	same(rail(w2.mounts[DASH])[2], "Needs you 2 *", "the other window's next mount: the last move")
	w.commands.dashboard.run(w.cx)
	w.commands.dashboard.run(w.cx)
	same(rail(w.mounts[DASH])[2], "Needs you 2 *", "this one's too")
end, SIDEBAR)

case("narrow navigation: the head's jump menu lists every entry with its count and opens the one picked; a cancel changes nothing", function(w)
	local m = scene(w, "dash")
	local jump = "shell/head/jump"
	eq(textOf(m.node(jump)), "Overview", "it names the page")
	m.click(jump)
	local menu = m.menus[jump]
	local items = {}
	for _, r in menu.rows do
		table.insert(items, r.label)
	end
	same(items, { "Overview", "Needs you · 2", "alpha · 1", "beta · 1", "Add project", "Settings" }, "every entry")
	eq(menu.opts.select, "overview", "on the page shown")
	m.pick(jump, BETA)
	eq(textOf(m.node(jump)), "beta", "beta shown")
	same(decode(w.store.dashboard).entry, BETA, "kept")
	m.click(jump)
	m.pick(jump, "")
	eq(textOf(m.node(jump)), "beta", "a cancel stays")
end, SIDEBAR)

case("the rail's divider is bound; a drag's share is kept, held between 12% and 50%", function(w)
	local m = scene(w, "dash")
	local split = m.node("shell/body").split
	same({ split.first, split.grip, split.second }, { "shell/body/rail", "shell/body/grip", "shell/body/page" }, "the three slots")
	m.event("shell/body", "resize", "0.31")
	eq(decode(w.store.dashboard).rail, 3100, "kept")
	m.event("shell/body", "resize", "0.9")
	eq(decode(w.store.dashboard).rail, 5000, "at most half")
	m.event("shell/body", "resize", "0.01")
	eq(decode(w.store.dashboard).rail, 1200, "at least 12%")
	w.commands.dashboard.run(w.cx)
	w.commands.dashboard.run(w.cx)
	eq(w.mounts[DASH].node("shell/body").split.bp, 1200, "the next mount's")
end, SIDEBAR)

case("keys: ↑/↓, Home and End move focus along the rail; ←/→ and [ ] switch a project's tabs", function(w)
	local m = scene(w, "dash")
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
end, SIDEBAR)

-- ---- presses and what's checked

case("a session's row shows its tab and the preview goes; a needs item opens its dashboard selection; Dashboard its Overview; a project's tab its page", function(w)
	w.tabOf[7] = 3
	local m = scene(w, "dash")
	m.click(find(m, "asks you a1"))
	eq(w.focused, 7, "the session's pane focused")
	eq(w.mounts[DASH], nil, "the preview gone")
	w.commands.dashboard.run(w.cx)
	m = w.mounts[DASH]
	m.click("shell/body/rail/needs")
	m.click(find(m, "question q1"))
	same(w.newBlocks[1], { kind = "roundhouse.loops", args = { "item", "ask /r/beta#q1" }, how = "beside" }, "the dashboard opened on the question")
	w.commands.dashboard.run(w.cx)
	m = w.mounts[DASH]
	m.click("shell/head/dashboard")
	same(w.newBlocks[2].args, {}, "Dashboard: the Overview")
	w.commands.dashboard.run(w.cx)
	m = w.mounts[DASH]
	m.click("shell/body/rail/%2Fr%2Falpha")
	m.click("shell/body/page/tabs/board")
	m.click(find(m, "Open in the dashboard"))
	same(w.newBlocks[3].args, { "project", ALPHA }, "a tab the preview doesn't draw opens its project's page")
end, SIDEBAR)

case("an open or a retry from a model since replaced is refused, saying so, and does nothing", function(w)
	w.tabOf[7] = 3
	local m = scene(w, "dash")
	write(w, "dash-quiet")
	w.advance(2000)
	eq(m.model.rev, 2, "a newer model handed")
	m.spec.event({ key = "x", ev = "open", value = "1\nitem\nrun r1" }, w.cx)
	eq(w.focused, nil, "no tab shown")
	eq(#w.newBlocks, 0, "no dashboard opened")
	yes(w.mounts[DASH] == m, "the preview stays")
	eq(w.toasts[#w.toasts].text, "That changed before your click", "said")
	m.spec.event({ key = "x", ev = "retry", value = "1" }, w.cx)
	eq(#w.toasts, 2, "a stale retry too")
	-- the same press on the current model goes through
	m.spec.event({ key = "x", ev = "open", value = "2\nitem\nrun r1" }, w.cx)
	eq(w.focused, 7, "shown")
end, SIDEBAR)

case("an open naming what the file no longer lists says so; a nav naming nothing listed isn't kept; malformed events do nothing", function(w)
	local m = scene(w, "dash")
	m.click("shell/body/rail/%2Fr%2Fbeta")
	local kept, at = w.store.dashboard, m.model.rev -- the move hands a new model: beta's Sessions tab
	-- beta leaves the file before the next read hands the preview a new model
	write(w, "dash-alpha")
	m.spec.event({ key = "x", ev = "open", value = `{at}\nproject\n/r/beta` }, w.cx)
	eq(w.toasts[#w.toasts].text, "That project is no longer listed", "a project gone")
	m.spec.event({ key = "x", ev = "open", value = `{at}\nitem\nask /r/beta#q1` }, w.cx)
	eq(w.toasts[#w.toasts].text, "That item is no longer listed", "an item gone")
	eq(#w.newBlocks, 0, "nothing opened")
	m.spec.event({ key = "x", ev = "nav", value = "2400\nneeds\n/r/beta" }, w.cx)
	m.spec.event({ key = "x", ev = "nav", value = "2400\nneeds\n/etc" }, w.cx)
	eq(w.store.dashboard, kept, "neither kept")
	for _, ev in { { ev = "open", value = "1\nctl\nstop /r/alpha" }, { ev = "open", value = "nope" }, { ev = "run", value = "rm -rf /" }, { ev = "nav", value = "x\ny" }, { ev = "open" } } do
		m.spec.event({ key = "x", ev = ev.ev, value = ev.value }, w.cx)
	end
	eq(#w.newBlocks + #w.events, 0, "nothing acted on")
	eq(w.store.dashboard, kept, "nothing kept")
end, SIDEBAR)

-- ---- states

case("with no file the preview is offline with Retry and Open the dashboard; Retry reads again, and with nothing open says how to start it", function(w)
	local m = scene(w, nil)
	has(m.text(), "not connected", "the badge")
	has(m.text(), "Roundhouse isn't connected", "the offline state")
	m.click(find(m, "Retry"))
	eq(w.toasts[#w.toasts].text, "Roundhouse's dashboard isn't open", "said")
	eq(#w.newBlocks, 0, "Retry opens nothing")
	write(w, "dash")
	m.click(find(m, "Retry"))
	has(m.text(), "alpha", "read again at once")
	lacks(m.text(), "isn't connected", "online")
	eq(#w.toasts, 1, "a live answer needs nothing more")
end, SIDEBAR)

case("a stale file draws its last answer under a banner with its age and Retry, which hands an open dashboard its own retry", function(w)
	write(w, "dash", 120)
	local m = scene(w, nil)
	has(m.text(), "not updated for 2 min", "the badge")
	has(textOf(m.node("shell/banner")), "Roundhouse hasn't updated this for 2 min Retry", "the banner")
	has(m.text(), "alpha", "its last answer still drawn")
	w.panes = { 5 }
	m.click("shell/banner/retry")
	same(w.events[#w.events], { pane = 5, ev = { ev = "action", act = "retry" } }, "the dashboard's own retry")
	write(w, "dash")
	w.advance(2000)
	eq(m.node("shell/banner"), nil, "the banner gone once it's live")
end, SIDEBAR)

case("the tower's own failure shows as an error banner over its kept answer; no project listed is an empty state", function(w)
	local m = scene(w, "dash-down")
	eq(m.node("shell/banner").attrs["data-tone"], "error", "an error banner")
	has(textOf(m.node("shell/banner")), "roundhouse tower --watch exited 1", "its error")
	has(m.text(), "alpha", "its kept answer")
	write(w, "dash-empty")
	w.advance(2000)
	has(m.text(), "No projects yet Add a checkout to start building its kata issues. Add project Settings", "the empty state")
	eq(m.node("shell/body"), nil, "no rail or page")
	m.click(find(m, "Add project"))
	eq(m.node("shell/body/rail/add").attrs["aria-current"], "page", "its Add project opens that page, with the rail")
end, SIDEBAR)

-- ---- bounds

case("a large answer's shell stays within its bounds and draws, saying how many the dashboard holds besides", function(w)
	local s = decode(FIXTURES["dash-big"]).shell
	eq(#s.projects + s.more.projects, 45, "every project shown or counted")
	eq(#s.needs + s.more.needs, 60, "every item shown or counted")
	for _, p in s.projects do
		yes(#p.sessions <= LIMITS.sessions, "sessions within their bound")
		eq(#p.sessions + p.more, 10, `{p.dir}'s sessions shown or counted`)
	end
	local m = scene(w, "dash-big")
	has(m.text(), `{s.more.projects} more projects in the dashboard`, "the projects left out")
	m.click("shell/body/rail/needs")
	has(m.text(), `{s.more.needs} more in the dashboard`, "the items left out")
	eq(#m.node("shell/body/rail").children, 4 + #s.projects, "a rail entry per project shown, and Add project and Settings")
end, SIDEBAR)

case("a file past the read bound, or torn, reads as not connected", function(w)
	w.files[FILE] = encode({ at = fake.EPOCH, shell = decode(FIXTURES.dash).shell, pad = string.rep("x", LIMITS.read) })
	local m = scene(w, nil)
	has(m.text(), "Roundhouse isn't connected", "a file past the bound")
	w.files[FILE] = "{ torn"
	w.advance(2000)
	has(m.text(), "Roundhouse isn't connected", "a torn file")
end, SIDEBAR)

-- ---- roundhouse's side

case("the host half writes the preview's shell beside the sidebar's on each answer, and again on each backstop", function(w)
	w.respond(function(call)
		return if table.find(call.argv, "--dry-run") then { status = 1, stdout = '{"error":"no preview here"}' } else nil
	end)
	w.kv.set("projects", { { path = ALPHA }, { path = BETA } })
	w.load("host")
	w.flush()
	local watcher = w.children[1]
	local answer = decode(FIXTURES["dash-answer"]).shell
	w.say(watcher, FIXTURES["dash-answer"])
	same(decode(w.files[FILE]).shell, answer, "the answer's shell")
	eq(decode(w.files[FILE]).at, fake.EPOCH, "written now")
	w.advance(10000)
	eq(decode(w.files[FILE]).at, fake.EPOCH + 10, "written again by the backstop")
end)
