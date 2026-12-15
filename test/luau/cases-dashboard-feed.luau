--!strict
-- The dashboard preview's Feed tab (sidebar/feed.luau) on the fake SDK, with the window half (sidebar/window.luau) reading
-- the project's feed file: day groups newest first, the level and text filters kept through polling and tab switches,
-- Show more holding the entries already drawn, keys, issue navigation to the Issues tab, the charts on the kit's canvas
-- with their text equivalents and read-out, entries keyed through polling and a midnight rollover, empty history, a large
-- feed, a torn read recovered, and roundhouse's side, the host half writing the files.
-- FIXTURES `feed*` are real towerView answers (cases-dashboard-feed.fixtures.js).
local fake, FIXTURES = ...
local case, eq, same, yes, has, lacks = fake.case, fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local decode, encode = fake.jsonDecode, fake.jsonEncode

local SIDEBAR = "roundhouse-sidebar"
local DATA = "/state/plugin-data/roundhouse/"
local DASH = "roundhouse-dashboard"
local ALPHA, BETA = "/r/alpha", "/r/beta"
local TOOL = "/roundhouse/bin/roundhouse"
local TAB = "shell/body/page/tab"
local FEED = TAB .. "/feed"
local LIST = FEED .. "/list"
local HEAT = FEED .. "/charts/heat"
local TODAY = FEED .. "/charts/today"
local LIMITS = decode(FIXTURES["feed-limits"])

-- The files as roundhouse's host half writes them: shell.json and each project's feed and issues files, from fixture.
local function write(w: any, fixture: string)
	local a = decode(FIXTURES[fixture])
	w.files[DATA .. "shell.json"] = encode({ at = fake.EPOCH + w.now // 1000, shell = a.shell })
	for key, f in a.files do
		w.files[`{DATA}feed-{key}.json`] = encode(f)
	end
	for key, f in a.issues do
		w.files[`{DATA}issues-{key}.json`] = encode(f)
	end
end

-- The window half with the files from fixture, the preview opened on dir's Feed tab (alpha's by default).
local function scene(w: any, fixture: string, dir: string?): any
	write(w, fixture)
	w.paths[TOOL] = {}
	w.env.ROUNDHOUSE_PREVIEW = "1"
	w.kv.set("indicator", false)
	w.kv.set("dashboard", { entry = dir or ALPHA, tab = "feed", rail = 2400 })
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

-- The entries drawn: each day group's heading, then its entries' clocks (+ " *" selected), in order.
local function entries(m: any): { string }
	local out = {}
	for _, g in (m.node(LIST) or { children = {} }).children do
		if g.attrs.role == "group" then
			table.insert(out, `# {g.attrs["aria-label"]}`)
			for _, e in g.children do
				if e.tag == "article" then
					table.insert(out, textOf(m.node(e.key .. "/line/clock")) .. (if e.attrs["aria-selected"] == "true" then " *" else ""))
				end
			end
		end
	end
	return out
end

local function count(m: any): number
	local n = 0
	for _, g in (m.node(LIST) or { children = {} }).children do
		for _, e in g.children do
			n += if e.tag == "article" then 1 else 0
		end
	end
	return n
end

local function rows(fixture: string, dir: string?): { any }
	return decode(FIXTURES[fixture]).files[if dir == BETA then LIMITS.beta else LIMITS.alpha].rows
end

local function entry(id: string): string
	return `{LIST}/{id}`
end

-- ---- what it draws

case("the Feed tab draws its entries newest first under a heading per day, each its time, kind, issue, title and text; nothing runs", function(w)
	local m = scene(w, "feed")
	same(entries(m), { "# Today", "14:55", "14:40", "14:20", "14:00", "14:00", "13:00", "# Yesterday", "19:00" }, "newest first, grouped by day")
	local r = rows("feed")
	has(textOf(m.node(entry(r[1].id))), "14:55 Landed a1 Parse the config a1 landed at 0ec731b3", "a landing: its kind, issue, the issue's title and its text")
	eq(m.node(entry(r[1].id)).attrs["data-tone"], "success", "in its kind's tone")
	eq(m.node(entry(r[2].id)).attrs["data-status"], "error", "an alert reads as an error")
	has(textOf(m.node(entry(r[6].id))), "Warning Draining: no new sessions", "a further line under the text")
	eq(m.node(entry(r[6].id) .. "/detail").text, "no new sessions", "its detail")
	has(m.node(entry(r[1].id)).attrs["aria-label"], "14:55, Landed, a1, Parse the config, a1 landed at", "an entry's whole name for assistive tech")
	eq(m.node(entry(r[1].id)).attrs["aria-posinset"], "1", "its place")
	eq(m.node(entry(r[1].id)).attrs["aria-setsize"], "7", "of how many")
	eq(m.node(LIST).attrs.role, "feed", "a feed of articles")
	eq(m.node(FEED .. "/head/count").text, "7 entries", "how many")
	eq(#w.calls, 0, "drawing runs nothing")
end, SIDEBAR)

case("no history: the empty state, no charts without a landings read; a project's tab before its file is written reads so", function(w)
	local m = scene(w, "feed", BETA)
	has(textOf(m.node(TAB)), "No loop events yet", "the empty state")
	eq(m.node(FEED .. "/charts"), nil, "no charts without a read")
	eq(m.node(LIST), nil, "no list")
	w.files[`{DATA}feed-{LIMITS.alpha}.json`] = nil
	m.click("shell/body/rail/%2Fr%2Falpha")
	eq(w.kv.get("dashboard").tab, "feed", "alpha's Feed tab")
	has(textOf(m.node(TAB)), "Reading the feed…", "nothing read yet")
end, SIDEBAR)

-- ---- the filters

case("Warn+, Landed and the text filter keep their entries; Esc clears the text; each says how many it keeps and why none", function(w)
	local m = scene(w, "feed")
	m.click(FEED .. "/head/level/warn")
	same(entries(m), { "# Today", "14:40", "13:00" }, "warnings and errors")
	eq(m.node(FEED .. "/head/level/warn").attrs["aria-pressed"], "true", "pressed")
	eq(m.node(FEED .. "/head/count").text, "2 of 7", "kept of all")
	m.click(FEED .. "/head/level/landed")
	same(entries(m), { "# Today", "14:55" }, "landings")
	m.click(FEED .. "/head/level/all")
	m.type(FEED .. "/head/q", "parse")
	same(entries(m), { "# Today", "14:55", "14:40" }, "the issue's title matches, from its Issues tab")
	m.type(FEED .. "/head/q", "nothing like it")
	has(textOf(m.node(LIST)), "No entries match “nothing like it”", "why none")
	m.focus(FEED .. "/head/q")
	m.press("escape")
	eq(count(m), 7, "Esc clears it")
	m.click(FEED .. "/head/level/warn")
	m.type(FEED .. "/head/q", "landed")
	has(textOf(m.node(LIST)), "No entries match “landed”", "the text says why first")
	m.type(FEED .. "/head/q", "")
	eq(count(m), 2, "Warn+ alone again")
end, SIDEBAR)

case("the filters and the selection are kept through polling and a tab switch; an entry keeps its node, a new one comes on top", function(w)
	local m = scene(w, "feed")
	local r = rows("feed")
	m.click(FEED .. "/head/level/warn")
	m.click(entry(r[2].id))
	local alert = m.node(entry(r[2].id))
	local heat = m.node(HEAT .. "/canvas")
	write(w, "feed-new")
	w.advance(2000)
	same(entries(m), { "# Today", "15:00", "14:40 *", "13:00" }, "the new failure on top, the filter and selection kept")
	yes(rawequal(m.node(entry(r[2].id)), alert), "the same node, not drawn again")
	eq(heat.canvases, 1, "the charts unchanged: their canvas not sent again")
	m.click("shell/body/page/tabs/sessions")
	m.click("shell/body/page/tabs/feed")
	eq(m.node(FEED .. "/head/level/warn").attrs["aria-pressed"], "true", "Warn+ still on after a tab switch")
	same(entries(m), { "# Today", "15:00", "14:40 *", "13:00" }, "and the selection")
end, SIDEBAR)

-- ---- pages, keys and the reader's place

case("a large feed draws a page; Show more and → add the next, keep every entry drawn and move focus to the first new one", function(w)
	local m = scene(w, "feed-many")
	local r = rows("feed-many")
	eq(count(m), 50, "a page")
	has(m.node(FEED .. "/more").text, "Show 50 more of 70", "what's left")
	local first, fiftieth = m.node(entry(r[1].id)), m.node(entry(r[50].id))
	m.click(FEED .. "/more")
	eq(count(m), 100, "the next page added")
	yes(rawequal(m.node(entry(r[1].id)), first) and rawequal(m.node(entry(r[50].id)), fiftieth), "the entries read so far stay put")
	eq(m.focused, entry(r[51].id), "focus on the first new entry: the reader carries on from there")
	eq(m.node(entry(r[51].id)).attrs["aria-selected"], "true", "selected")
	m.press("right")
	eq(count(m), 120, "→ adds the rest")
	eq(m.node(FEED .. "/more"), nil, "nothing more")
	m.press("home")
	eq(m.focused, entry(r[1].id), "Home the newest")
	m.press("down")
	eq(m.focused, entry(r[2].id), "↓ the next")
	m.press("end")
	eq(m.focused, entry(r[120].id), "End the last drawn")
	m.press("up")
	eq(m.focused, entry(r[119].id), "↑ the one before")
	m.focus(FEED .. "/head/q")
	m.press("down")
	eq(m.focused, entry(r[119].id), "↓ from the filter to the selected entry")
	m.press("/")
	eq(m.focused, FEED .. "/head/q", "/ the filter")
	m.type(FEED .. "/head/q", "step 1")
	eq(m.node(FEED .. "/head/count").text, "31 of 120", "a filter starts at the first page again")
end, SIDEBAR)

case("a feed past FEED_BYTES keeps its newest entries and says how many older ones it left out", function(w)
	local m = scene(w, "feed-big")
	local f = decode(FIXTURES["feed-big"]).files[LIMITS.alpha]
	yes(#encode(f) <= LIMITS.bytes, "within the bound")
	yes(f.more > 0 and #f.rows + f.more == 200, "every entry kept or counted")
	eq(count(m), 50, "a page drawn")
	has(textOf(m.node(FEED .. "/cut")), `{f.more} older entries in the dashboard`, "what the file left out")
end, SIDEBAR)

-- ---- issue navigation

case("an entry's issue opens it on the Issues tab, selected with its sheet; ↵ does the same; one the tab doesn't list is plain text", function(w)
	w.respond(function(call)
		return if call.argv[3] == "issue" then { stdout = encode({ id = "a1", title = "Parse the config", status = "ready", labels = {}, comments = {}, attachments = {}, body = "" }) } else nil
	end)
	local m = scene(w, "feed")
	local r = rows("feed")
	eq(m.node(entry(r[7].id) .. "/line/issue").tag, "span", "a2: not on the Issues tab, plain")
	m.focus(entry(r[7].id))
	m.click(entry(r[7].id))
	m.press("enter")
	eq(w.kv.get("dashboard").tab, "feed", "↵ on it goes nowhere")
	eq(m.node(entry(r[1].id) .. "/line/issue").tag, "button", "a1: a button")
	m.event(entry(r[1].id), "click", nil, entry(r[1].id) .. "/line/issue")
	eq(w.kv.get("dashboard").tab, "issues", "the Issues tab, kept")
	eq(m.node("shell/body/page/tabs/issues").attrs["aria-selected"], "true", "shown")
	eq(m.node(TAB .. "/issues/body/list/a1").attrs["aria-selected"], "true", "a1 selected")
	yes(m.node(TAB .. "/issues/body/sheet") ~= nil, "its sheet open")
	local read = false
	for _, c in w.calls do
		read = read or table.concat(c.argv, " ") == `bun {TOOL} issue a1 --json`
	end
	yes(read, "its detail read, as the tree's press does")
	m.click("shell/body/page/tabs/feed")
	m.click(entry(r[2].id))
	m.press("enter")
	eq(w.kv.get("dashboard").tab, "issues", "↵ on a1's alert opens it too")
end, SIDEBAR)

-- ---- the charts

case("the charts are canvases in theme tokens, each an image named by its summary, with a read-out and every day and hour as text", function(w)
	local m = scene(w, "feed")
	local heat, bars = m.node(HEAT .. "/canvas"), m.node(TODAY .. "/canvas")
	eq(heat.attrs.role, "img", "an image")
	eq(heat.attrs["aria-label"], "4 issues landed in the last 7 days", "named by its summary")
	eq(bars.attrs["aria-label"], "3 issues landed today", "today's too")
	eq(textOf(m.node(HEAT .. "/head")), "4 issues landed in the last 7 days", "its summary over it")
	local wells, filled, inks = 0, {}, {}
	for _, it in heat.canvas do
		inks[it.fill or it.ink] = true
		if it[1] == "rect" and it.fill == "--l2" then
			wells += 1
		elseif it[1] == "rect" then
			filled[it.hit] = it[4]
		end
	end
	eq(wells, 7 * 24, "a well per day and hour")
	same(filled, { ["7:9"] = 12, ["7:14"] = 8, ["5:11"] = 8 }, "today's 09:00 the busiest, full; 14:00 and two days ago's 11:00 half, two steps smaller")
	for ink in inks do
		yes(string.sub(ink, 1, 2) == "--", `{ink}: a theme token, so it follows the theme`)
	end
	has(textOf(m.node(HEAT .. "/text")), "Today: 09:00: 2 landed, 14:00: 1 landed", "today's hours as text")
	has(textOf(m.node(HEAT .. "/text")), "Tue: none landed", "a quiet day too")
	has(textOf(m.node(TODAY .. "/text")), "09:00: 2 landed 14:00: 1 landed", "today's bars as text")
	m.event(HEAT .. "/canvas", "hover", "7:9")
	has(m.node(HEAT .. "/readout").text, "09:00: 2 landed", "the cell under the pointer read out")
	eq(m.node(HEAT .. "/readout").attrs["aria-live"], "polite", "said as it changes")
	m.event(HEAT .. "/canvas", "hover", "")
	eq(m.node(HEAT .. "/readout").text, " ", "none off the cells")
	m.event(TODAY .. "/canvas", "hit", "14")
	eq(m.node(TODAY .. "/readout").text, "14:00: 1 landed", "a pressed bar")
	write(w, "feed-new")
	w.advance(2000)
	eq(m.node(TODAY .. "/readout").text, "14:00: 1 landed", "kept through polling")
end, SIDEBAR)

-- ---- through time

case("at midnight Today's entries move under Yesterday, each the same node", function(w)
	local m = scene(w, "feed-late")
	local r = rows("feed-late")
	same(entries(m), { "# Today", "23:50", "21:59" }, "before midnight")
	local e = m.node(entry(r[1].id))
	write(w, "feed-early")
	w.advance(2000)
	same(entries(m), { "# Yesterday", "23:50", "21:59" }, "after it")
	yes(rawequal(m.node(entry(r[1].id)), e), "moved, not drawn again")
	eq(e.parent, LIST .. "/day Yesterday", "under its new heading")
	eq(m.node(LIST .. "/day Today"), nil, "Today's heading gone")
end, SIDEBAR)

case("a torn read keeps the last one, saying so, until a read succeeds; a file past the read bound with none kept reads as none", function(w)
	local m = scene(w, "feed")
	local file = `{DATA}feed-{LIMITS.alpha}.json`
	w.files[file] = "{\"rows\": [tor"
	w.advance(2000)
	eq(count(m), 7, "the last good read still drawn")
	has(textOf(m.node(FEED .. "/stale")), "Showing the last feed read", "and says so")
	write(w, "feed-new")
	w.advance(2000)
	eq(m.node(FEED .. "/stale"), nil, "recovered")
	eq(count(m), 8, "the new read drawn")
	w.dismiss(DASH)
	w.files[file] = encode({ rows = {}, pad = string.rep("x", LIMITS.read) })
	w.commands.dashboard.run(w.cx)
	has(textOf(w.mounts[DASH].node(TAB)), "Reading the feed…", "past the bound, nothing kept from before the preview went: none")
end, SIDEBAR)

-- ---- roundhouse's side

case("the host half writes each listed project's feed file beside shell.json on an answer, only when it changed", function(w)
	w.respond(function(call)
		return if table.find(call.argv, "--dry-run") then { status = 1, stdout = '{"error":"no preview here"}' } else nil
	end)
	w.kv.set("projects", { { path = ALPHA } })
	w.load("host")
	w.flush()
	local watcher = w.children[1]
	local full = decode(FIXTURES["feed-whole"])
	w.say(watcher, FIXTURES["feed-whole"])
	for key, f in full.shellFeed do
		same(decode(w.files[`{DATA}feed-{key}.json`]), f, `feed-{key}.json`)
	end
	w.files[`{DATA}feed-{LIMITS.alpha}.json`] = "untouched"
	w.say(watcher, FIXTURES["feed-whole"])
	eq(w.files[`{DATA}feed-{LIMITS.alpha}.json`], "untouched", "the same answer writes nothing again")
	lacks(w.files[`{DATA}feed-{LIMITS.beta}.json`], "rows\":[{", "beta's has no entry")
end)
