--!strict
-- What the dashboard preview keeps across a reload, a restart or another window (dashboard.luau's keep, sidebar/
-- window.luau's kv `dashboard`): its page, each page's selection and filters, and its drafts with their carets, restored
-- at the next mount sending nothing; a draft whose answer is on its way isn't kept; and with nothing kept of its own, the
-- legacy dashboard block's save (host/shell.luau's work.legacy) migrated. FIXTURES `route` is a real towerView answer
-- (cases-dashboard-routes.fixtures.js).
local fake, FIXTURES = ...
local case, eq, same, yes = fake.case, fake.eq, fake.same, fake.yes
local decode, encode = fake.jsonDecode, fake.jsonEncode

local SIDEBAR = "roundhouse-sidebar"
local DATA = "/state/plugin-data/roundhouse/"
local DASH = "roundhouse-dashboard"
local TOOL = "/roundhouse/bin/roundhouse"
local ALPHA = "/r/alpha"
local BQ1 = "ask /r/beta#q1"

-- The files as roundhouse's host half writes them, from the `route` answer, shell.json's work as given.
local function write(w: any, work: any?)
	for name, doc in decode(FIXTURES.route).files do
		if name == "sidebar.json" or name == "shell.json" then
			doc.at = fake.EPOCH + w.now // 1000
			doc.work = if name == "shell.json" then work else nil
		end
		w.files[DATA .. name] = encode(doc)
	end
end

-- The sidebar package's window half in preview mode (a dashboard block open in pane 5), kv from store when given (another
-- window, or the same after a reload), the preview opened; its mount.
local function scene(w: any, opts: any?): any
	local o = opts or {}
	write(w, o.work)
	if o.store then
		for k, v in o.store do
			w.store[k] = v
		end
	end
	w.paths[TOOL] = {}
	w.panes = { 5 }
	w.respond(function(call)
		return if call.argv[3] == "issue" then { stdout = encode({ id = call.argv[4], title = "Port the rows", status = "building", labels = {}, comments = {}, attachments = {}, body = "" }) } else nil
	end)
	w.env.ROUNDHOUSE_PREVIEW = "1"
	w.kv.set("indicator", false)
	w.load("window")
	w.flush()
	w.commands.dashboard.run(w.cx)
	return w.mounts[DASH]
end

-- The key of the first node under base whose tag is tag.
local function first(m: any, base: string, tag: string): string
	local found = nil
	local function walk(n: any)
		if not found and n.tag == tag then
			found = n.key
		end
		for _, c in n.children do
			walk(c)
		end
	end
	walk(m.node(base))
	return assert(found, `no {tag} under {base}`)
end

local function kept(w: any): any
	return decode(w.store.dashboard).keep
end

local REPLY = "shell/body/page/inbox/body/item"

case("a reload brings back the page, its selection and its draft (with its caret) in any window, sending nothing", function(w)
	local m = scene(w)
	m.click("shell/body/rail/needs")
	m.click("shell/body/page/inbox/body/list/g %2Fr%2Fbeta/" .. (string.gsub(BQ1, "/", "%%2F")))
	local field = first(m, REPLY, "textarea")
	m.type(field, "Call it parse 🚀")
	local k = kept(w)
	eq(k.needs.drafts[BQ1].text, "Call it parse 🚀", "the draft kept as it's typed")
	eq(k.needs.drafts[BQ1].caret, #"Call it parse 🚀", "with its caret, in bytes")
	eq(k.needs.ui.all.sel, BQ1, "the selection kept")
	-- the window again after a reload, or another window: same kv
	local w2 = fake.world(fake.sources.packages[SIDEBAR])
	local m2 = scene(w2, { store = w.store })
	yes(m2, "mounted")
	eq(m2.node("shell/body/rail/needs").attrs["aria-current"], "page", "on Needs you")
	eq(m2.node("shell/body/page/inbox/body/list/g %2Fr%2Fbeta/" .. (string.gsub(BQ1, "/", "%%2F"))).attrs["aria-selected"], "true", "q1 selected")
	eq(m2.node(first(m2, REPLY, "textarea")).value, "Call it parse 🚀", "its draft back in its field")
	eq(#w2.events, 0, "nothing handed to the dashboard")
	eq(#m2.sent, 0, "the mount sent nothing")
end, SIDEBAR)

-- The page modules load only when a page draws them (dashboard.luau's lazy): what's kept for a page not shown yet is
-- written back unchanged by every event, and comes back once that page opens.
case("a draft kept for a page not shown survives the events before it opens, and comes back there", function(w)
	local m = scene(w)
	m.click("shell/body/rail/needs")
	m.click("shell/body/page/inbox/body/list/g %2Fr%2Fbeta/" .. (string.gsub(BQ1, "/", "%%2F")))
	m.type(first(m, REPLY, "textarea"), "Call it parse")
	local d = decode(w.store.dashboard)
	d.entry = "overview" -- the next mount opens on the Overview, Needs you's draft only kept
	local w2 = fake.world(fake.sources.packages[SIDEBAR])
	local m2 = scene(w2, { store = { dashboard = encode(d) } })
	eq(m2.node("shell/body/rail/overview").attrs["aria-current"], "page", "on the Overview")
	m2.click("shell/body/rail/%2Fr%2Falpha") -- events on other pages write what's kept again
	m2.click("shell/body/rail/overview")
	eq(kept(w2).needs.drafts[BQ1].text, "Call it parse", "still kept after them")
	m2.click("shell/body/rail/needs")
	eq(m2.node(first(m2, REPLY, "textarea")).value, "Call it parse", "its draft back in its field")
	eq(#w2.events, 0, "nothing handed to the dashboard")
end, SIDEBAR)

case("a draft whose answer went isn't kept: the next mount's field is empty and nothing is sent again", function(w)
	local m = scene(w)
	m.click("shell/body/rail/needs")
	m.click("shell/body/page/inbox/body/list/g %2Fr%2Fbeta/" .. (string.gsub(BQ1, "/", "%%2F")))
	local field = first(m, REPLY, "textarea")
	m.type(field, "parse")
	m.focus(field)
	m.press("cmd+enter")
	local sent = decode(w.events[#w.events].ev.value)
	same({ sent.kind, sent.op, sent.id, sent.text }, { "need", "reply", BQ1, "parse" }, "the reply handed over")
	m.click("shell/body/rail/overview") -- an event after it: what's kept is written again
	eq(kept(w).needs.drafts[BQ1], nil, "not kept while it's on its way")
	local w2 = fake.world(fake.sources.packages[SIDEBAR])
	local m2 = scene(w2, { store = w.store })
	m2.click("shell/body/rail/needs")
	m2.click("shell/body/page/inbox/body/list/g %2Fr%2Fbeta/" .. (string.gsub(BQ1, "/", "%%2F")))
	eq(m2.node(first(m2, REPLY, "textarea")).value or "", "", "no draft")
	eq(#w2.events, 0, "nothing sent again")
end, SIDEBAR)

case("with nothing kept, the preview starts from the legacy dashboard's save: its page, selection and drafts, its UTF-16 cursors as byte carets", function(w)
	local legacy = { scope = ALPHA, view = "issues", sel = `issue {ALPHA} c1`,
		drafts = { [BQ1] = "Call it 🚀 now", [`comment issue {ALPHA} c1`] = "Looks right", ["run r1"] = "yes" },
		cursors = { [BQ1] = 10, [`comment issue {ALPHA} c1`] = 4 }, askAt = { ["run r1"] = "a-1" } }
	local m = scene(w, { work = { busy = {}, failed = {}, slots = {}, needs = {}, legacy = legacy } })
	eq(m.node("shell/body/rail/%2Fr%2Falpha").attrs["aria-current"], "page", "alpha")
	eq(m.node("shell/body/page/tabs/issues").attrs["aria-selected"], "true", "its Issues tab")
	eq(m.node("shell/body/page/tab/issues/body/list/c1").attrs["aria-selected"], "true", "c1 selected")
	local read = false
	for _, c in w.calls do
		read = read or (c.argv[3] == "issue" and c.argv[4] == "c1")
	end
	yes(read, "its detail read")
	w.advance(2000) -- its answer handed over
	eq(m.node(first(m, "shell/body/page/tab/issues/body/sheet", "textarea")).value, "Looks right", "its comment draft")
	m.click("shell/body/rail/needs") -- the first event writes what's kept
	local k = kept(w)
	eq(k.needs.drafts[BQ1].text, "Call it 🚀 now", "the Needs you draft")
	eq(k.needs.drafts[BQ1].caret, #"Call it 🚀", "10 UTF-16 units past the rocket: 12 bytes")
	eq(k.comments[ALPHA .. "\nc1"].caret, 4, "ASCII: the same")
	same(k.answers[ALPHA .. "\nrun r1"], { text = "yes", ask = "a-1" }, "the session's answer, bound to its question")
	-- once the preview keeps its own, the legacy save no longer applies
	w.dismiss(DASH)
	w.commands.dashboard.run(w.cx)
	eq(w.mounts[DASH].node("shell/body/rail/needs").attrs["aria-current"], "page", "its own page")
end, SIDEBAR)

case("an entry point's go opens the preview where it names, reading that tab's file, whatever was kept or the legacy save says", function(w)
	write(w, { busy = {}, failed = {}, slots = {}, needs = {}, legacy = { scope = "all", view = "projects", drafts = {}, cursors = {}, askAt = {} } })
	w.paths[TOOL] = {}
	w.env.ROUNDHOUSE_PREVIEW = "1"
	w.kv.set("indicator", false)
	w.kv.set("shown", true)
	w.kv.set("entries", true)
	w.load("window")
	w.flush()
	local side = w.mounts.roundhouse
	local key = nil
	local function walk(n: any)
		if not key and n.classes == "rhs-go" and string.find(n.key, "/session ", 1, true) then
			key = n.key
		end
		for _, c in n.children do
			walk(c)
		end
	end
	walk(side.node(""))
	side.click(assert(key, "the session's row"))
	local m = w.mounts[DASH]
	eq(m.node("shell/body/page/tab/sessions/body/list/running/run r1").attrs["aria-selected"], "true", "its card, read and selected")
end, SIDEBAR)
