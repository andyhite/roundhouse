--!strict
-- What the `roundhouse.loops` block's dashboard keeps across a reload, a restart or another pane: its page, each page's
-- selection and filters, and its drafts with their carets. A reload is the block's own save (w.close, then w.open with
-- b.saved); a block opened elsewhere starts from kv `dashboard`. Either restores with nothing sent; a draft whose answer
-- is on its way isn't kept; a reloaded block doesn't replay the args it opened with. FIXTURES `route` is a real towerView
-- answer (test/tern/ui/dashboard/entry-points.fixtures.js).
local fake, FIXTURES = ...
local case, eq, same, yes = fake.case, fake.eq, fake.same, fake.yes
local decode, encode = fake.jsonDecode, fake.jsonEncode

local ALPHA, BETA = "/r/alpha", "/r/beta"
local BQ1 = "ask /r/beta#q1"
local ROW = "shell/body/page/inbox/body/list/g %2Fr%2Fbeta/" .. (string.gsub(BQ1, "/", "%%2F"))
local REPLY = "shell/body/page/inbox/body/item"

-- roundhouse's host half with alpha and beta listed and the watcher's `route` answer drawn; no block open.
local function scene(w: any)
	w.kv.set("projects", { { path = ALPHA }, { path = BETA } })
	w.respond(function(call)
		return if table.find(call.argv, "reply") then { status = 0, stdout = "{}" } else nil
	end)
	w.load("host")
	w.flush()
	w.say(w.children[1], FIXTURES.route)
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

-- What a reopened or new block's mount must not have done: sent anything but what acts on the selection (the palette's
-- `acts`), started a process or handed a pane an event.
local function quiet(w: any, m: any, calls: number, events: number)
	for _, s in m.sent do
		eq(s.ev, "acts", "only the selection's actions sent")
	end
	eq(#w.calls, calls, "no process started")
	eq(#w.events, events, "nothing handed to a pane")
end

case("a reload brings back the page, its selection and its draft (with its caret), a block in any pane too, sending nothing", function(w)
	scene(w)
	local b = w.open(5)
	local m = b.mount
	m.click("shell/body/rail/needs")
	m.click(ROW)
	m.type(first(m, REPLY, "textarea"), "Call it parse 🚀")
	local k = kept(w)
	eq(k.needs.drafts[BQ1].text, "Call it parse 🚀", "the draft kept as it's typed")
	eq(k.needs.drafts[BQ1].caret, #"Call it parse 🚀", "with its caret, in bytes")
	eq(k.needs.ui.all.sel, BQ1, "the selection kept")
	local calls, events = #w.calls, #w.events
	local saved = b.saved
	w.close(5)
	for _, how in { "its own save", "kv `dashboard` in another pane" } do
		local again = if how == "its own save" then w.open(5, nil, saved) else w.open(6)
		local m2 = again.mount
		eq(m2.node("shell/body/rail/needs").attrs["aria-current"], "page", `{how}: on Needs you`)
		eq(m2.node(ROW).attrs["aria-selected"], "true", `{how}: q1 selected`)
		eq(m2.node(first(m2, REPLY, "textarea")).value, "Call it parse 🚀", `{how}: its draft back in its field`)
		quiet(w, m2, calls, events)
		w.close(if how == "its own save" then 5 else 6)
	end
end)

-- The page modules load only when a page draws them (tern/ui/dashboard/main.luau's lazy): what's kept for a page not shown yet is
-- written back unchanged by every event, and comes back once that page opens.
case("a draft kept for a page not shown survives the events before it opens, and comes back there", function(w)
	scene(w)
	local m = w.open(5).mount
	m.click("shell/body/rail/needs")
	m.click(ROW)
	m.type(first(m, REPLY, "textarea"), "Call it parse")
	w.close(5)
	local d = decode(w.store.dashboard)
	d.entry = "overview" -- the next block opens on the Overview, Needs you's draft only kept
	w.kv.set("dashboard", d)
	local calls, events = #w.calls, #w.events
	local m2 = w.open(6).mount
	eq(m2.node("shell/body/rail/overview").attrs["aria-current"], "page", "on the Overview")
	m2.click("shell/body/rail/%2Fr%2Falpha") -- events on other pages write what's kept again
	m2.click("shell/body/rail/overview")
	eq(kept(w).needs.drafts[BQ1].text, "Call it parse", "still kept after them")
	m2.click("shell/body/rail/needs")
	eq(m2.node(first(m2, REPLY, "textarea")).value, "Call it parse", "its draft back in its field")
	eq(#w.calls, calls, "no process started")
	eq(#w.events, events, "nothing handed to a pane")
end)

case("a draft whose answer went isn't kept: the next block's field is empty and nothing is sent again", function(w)
	scene(w)
	local b = w.open(5)
	local m = b.mount
	m.click("shell/body/rail/needs")
	m.click(ROW)
	local field = first(m, REPLY, "textarea")
	m.type(field, "parse")
	m.focus(field)
	m.press("cmd+enter")
	local replies = w.callsWith("reply")
	eq(#replies, 1, "the reply run once")
	same({ replies[1].argv[3], replies[1].argv[4], replies[1].argv[6] }, { "reply", "q1", "parse" }, "its id and text")
	m.click("shell/body/rail/overview") -- an event after it: what's kept is written again
	eq(kept(w).needs.drafts[BQ1], nil, "not kept while it's on its way")
	local saved = b.saved
	w.close(5)
	local m2 = w.open(5, nil, saved).mount
	m2.click("shell/body/rail/needs")
	m2.click(ROW)
	eq(m2.node(first(m2, REPLY, "textarea")).value or "", "", "no draft")
	eq(#w.callsWith("reply"), 1, "nothing sent again")
end)

case("a reload keeps its page and doesn't replay the args it first opened with; a new block's args win over kv", function(w)
	scene(w)
	local b = w.open(5, { "project", ALPHA })
	w.flush()
	eq(b.mount.node("shell/body/rail/%2Fr%2Falpha").attrs["aria-current"], "page", "alpha, by its args")
	local saved = b.saved
	b.mount.click("shell/body/rail/%2Fr%2Fbeta")
	saved = b.saved
	w.close(5)
	local again = w.open(5, { "project", ALPHA }, saved)
	w.flush()
	eq(again.mount.node("shell/body/rail/%2Fr%2Fbeta").attrs["aria-current"], "page", "still beta: the args were handled once")
	w.close(5)
	local fresh = w.open(5, { "item", "run r1" })
	w.flush()
	eq(fresh.mount.node("shell/body/rail/%2Fr%2Falpha").attrs["aria-current"], "page", "a new block's args beat what was kept")
	yes(fresh.mount.node("shell/body/page/tab/sessions/body/sheet/session"), "its session open")
end)

-- Tern mounts a block's UI entry again on its own (Reload on an entry paused for overrunning its budget, which a busy
-- machine does): the new instance draws where the user went, not where the entry point first sent the block.
case("a UI entry mounted again stays where the user went, not on the entry point's target", function(w)
	scene(w)
	local b = w.open(5, { "project", ALPHA })
	w.flush()
	eq(b.mount.node("shell/body/rail/%2Fr%2Falpha").attrs["aria-current"], "page", "alpha, by its args")
	b.mount.click("shell/body/rail/%2Fr%2Fbeta")
	b.remount()
	eq(b.mount.node("shell/body/rail/%2Fr%2Fbeta").attrs["aria-current"], "page", "still beta")
	b.mount.click("shell/body/rail/overview")
	b.remount()
	eq(b.mount.node("shell/body/rail/overview").attrs["aria-current"], "page", "still the Overview")
end)
