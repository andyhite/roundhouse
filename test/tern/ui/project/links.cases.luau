--!strict
-- The Graph's dependency editing (tern/ui/project/links.luau, through graph.luau, browser.luau and the host's link event in
-- tern/host/project.luau) on the fake SDK: Link on the selected card kept through Open and a reload, a direction chosen and reversed,
-- Cancel and Escape, the refusals (self, a parent and its own child, closed, duplicate, cycle), a confirmed link run once
-- whatever the clicks, an edge's one confirmation and its grouped pairs (one removed, the dashed edge kept until the last),
-- a stale pair or graph refused with nothing run, the narrow way in (the inspector's Link, a relation pressed) and the
-- keys. FIXTURES `links*` are real towerView answers (test/tern/ui/project/links.fixtures.js). Every name starts with
-- "links:".
local fake, FIXTURES = ...
local eq, same, yes, has, lacks = fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local function case(name: string, run: (any) -> ())
	fake.case("links: " .. name, run)
end

local DIR = "/r/ballast"
local TOOL = "/plugin/bin/roundhouse"
local BR = "p/body/browser"
local MAIN = BR .. "/body/main"
local SHEET = BR .. "/body/sheet"
local VIEW = BR .. "/veil/view"
local DLG = BR .. "/veil/link"
local BAR = MAIN .. "/gbar"
local PROMPT = MAIN .. "/gprompt"
local LEVEL = MAIN .. "/glevel"
local DRAW = LEVEL .. "/wide/stage/draw"
local NARROW = LEVEL .. "/narrow"

-- held: the link runs left pending (w.reply answers them), else each answers as ok
local function scene(w: any, held: boolean?)
	w.respond(function(call)
		if call.argv[3] == "issue" and call.argv[5] == "--json" then
			return { stdout = fake.jsonEncode({ id = call.argv[4], title = call.argv[4], status = "ready", priority = 2, labels = {}, created = "2026-11-01T10:00:00Z",
				updated = "2026-12-01T10:00:00Z", blockedBy = {}, blocks = {}, children = {}, attachments = {}, body = `The body of {call.argv[4]}.`, bodyMd = { { t = "div", a = { class = "rhq-text rhq-md-p", text = `The body of {call.argv[4]}.` }, k = {} } }, comments = {} }) }
		elseif call.argv[3] == "issue" and call.argv[5] == "blocked-by" then
			return if held then nil else { status = 0, stdout = "ok" }
		end
		return if table.find(call.argv, "supervise") then { status = 0, stdout = '{"projects":[]}' } else nil
	end)
	w.kv.set("projects", { { path = DIR } })
	w.load("host")
	w.flush()
	w.say(w.children[1], FIXTURES.links)
	w.flush()
end

local function answer(w: any, fixture: string)
	w.say(w.children[1], FIXTURES[fixture])
	w.flush()
end

local function graph(w: any): (any, any)
	local b = w.open(11, { "open", DIR }, nil, "project")
	local m = b.mount
	w.flush()
	m.click(BR .. "/tools/view")
	m.click(VIEW .. "/layouts/graph")
	m.click(VIEW .. "/actions/apply")
	return m, b
end

-- the drawing's hit names, flat
local function hits(m: any): { [string]: boolean }
	local out = {}
	local function go(list: { any })
		for _, it in list do
			if it[1] == "transform" then
				go(it[3])
			elseif it.hit then
				out[it.hit] = true
			end
		end
	end
	go(m.node(DRAW).canvas)
	return out
end
local function textOf(m: any, key: string): string
	local out = {}
	local function go(n: any)
		if n.text and n.text ~= "" then
			table.insert(out, n.text)
		end
		for _, c in n.children do
			go(c)
		end
	end
	local n = m.node(key)
	if n then
		go(n)
	end
	return table.concat(out, " ")
end
-- the link runs: "<dependent> <op> <blocker>"
local function links(w: any): { string }
	local out = {}
	for _, c in w.calls do
		if c.argv[2] == TOOL and c.argv[5] == "blocked-by" then
			table.insert(out, `{c.argv[4]} {c.argv[6]} {c.argv[7]}`)
		end
	end
	return out
end
local function crumbs(m: any): { string }
	local out = {}
	for _, n in m.node(BAR .. "/crumbs").children do
		if n.text and n.text ~= "" then
			table.insert(out, n.text)
		end
	end
	return out
end
local function rowOf(m: any, id: string): any
	for _, r in m.model.issues.view.rows do
		if r.issue == id then
			return r
		end
	end
	return nil
end

case("Link on the selected card, kept through Open and a reload; a direction chosen and reversed, Cancel and Escape write nothing", function(w)
	scene(w)
	local m, b = graph(w)
	for k in hits(m) do
		yes(string.sub(k, 1, 2) ~= "l\t", `no Link before a card is selected: {k}`)
	end
	m.event(DRAW, "hit", "c\tguide")
	w.flush()
	yes(hits(m)["l\tguide"], "Link on the selected card")
	m.event(DRAW, "hit", "l\tguide")
	has(textOf(m, PROMPT), "Refresh the troubleshooting guide", "the prompt names the first endpoint")
	has(textOf(m, PROMPT), "to another ticket. Choose the direction next.", "and what comes next")
	eq(m.node(SHEET), nil, "the inspector gives way to the choice")
	-- across epics: open WEB-142 and choose one of its children
	m.event(DRAW, "hit", "o\tweb")
	same(crumbs(m), { "ballast", "WEB-142 · Account recovery" }, "a level down")
	yes(m.node(PROMPT), "the first endpoint kept through Open")
	-- Tern mounts the entry again (Reload on a paused entry): still choosing, the second card opens Add dependency
	local w2 = fake.world(fake.sources)
	scene(w2)
	local m2 = w2.open(11, { "open", DIR }, b.saved, "project").mount
	w2.flush()
	has(textOf(m2, PROMPT), "Refresh the troubleshooting guide", "the first endpoint kept through a reload")
	m2.event(DRAW, "hit", "c\tw3")
	has(textOf(m2, DLG), "Add dependency", "the choice goes on after it")
	w2.finish()
	m.event(DRAW, "hit", "c\tw3")
	yes(m.node(DLG), "Add dependency")
	has(textOf(m, DLG), "Add dependency", "its title")
	has(textOf(m, DLG .. "/a"), "Refresh the troubleshooting guide", "the first card")
	has(textOf(m, DLG .. "/a"), "External · ballast", "outside this level: External")
	has(textOf(m, DLG .. "/b"), "Create single-use recovery tokens", "the second card")
	eq(m.node(DLG .. "/dir/blocks").attrs["aria-checked"], "true", "Blocks by default")
	eq(m.node(DLG .. "/say").text, "“Refresh the troubleshooting guide” must finish before “Create single-use recovery tokens” can start.", "which finishes first")
	m.click(DLG .. "/dir/blocked-by")
	eq(m.node(DLG .. "/say").text, "“Create single-use recovery tokens” must finish before “Refresh the troubleshooting guide” can start.", "reversed")
	m.focus(DLG .. "/dir/blocked-by")
	m.press("left")
	eq(m.node(DLG .. "/dir/blocks").attrs["aria-checked"], "true", "the arrow keys flip it back")
	m.click(DLG .. "/actions/cancel")
	eq(m.node(DLG), nil, "Cancel closes the dialog")
	yes(m.node(PROMPT), "and keeps choosing")
	m.event(DRAW, "hit", "c\tw3")
	m.focus(DLG)
	m.press("escape")
	eq(m.node(DLG), nil, "Escape closes it too")
	m.focus(DRAW)
	m.press("escape")
	eq(m.node(PROMPT), nil, "Escape on the graph ends the choosing")
	same(crumbs(m), { "ballast", "WEB-142 · Account recovery" }, "without going back a level")
	same(links(w), {}, "nothing written")
end)

case("a confirmed link runs once whatever the clicks; the graph, the details, a poll and the Queue follow", function(w)
	scene(w, true)
	local m = graph(w)
	eq(rowOf(m, "w3").queue, 1, "w3 the loop's next pick before the link")
	m.event(DRAW, "hit", "c\tguide")
	m.event(DRAW, "hit", "l\tguide")
	m.event(DRAW, "hit", "o\tweb")
	m.event(DRAW, "hit", "c\tw3")
	local polls = #w.children[1].writes
	m.click(DLG .. "/actions/go")
	w.flush()
	eq(m.node(DLG .. "/actions/go").attrs.disabled, "true", "busy: no second confirm")
	has(textOf(m, DLG .. "/actions/go"), "Adding…", "and says so")
	-- a second click (a double click), even past the disabled button: the host runs nothing more
	m.event(DLG .. "/actions/go", "click")
	w.flush()
	same(links(w), { "w3 add guide" }, "one run: guide blocks w3")
	local run = w.callsWith("blocked-by")[1]
	eq(run.cwd, DIR, "in the project's folder")
	w.reply(run, { status = 0, stdout = "guide now blocks w3." })
	w.flush()
	eq(m.node(DLG), nil, "done: the dialog closed")
	eq(m.node(PROMPT), nil, "the choosing ended")
	yes(#w.children[1].writes > polls, "the watcher asked for a poll at once")
	answer(w, "links-added")
	m.click(BAR .. "/back")
	yes(hits(m)["e\tguide\tweb\ti"], "the new link drawn: guide before WEB-142, through w3")
	same(links(w), { "w3 add guide" }, "still the one run")
	-- the Queue from the poll's real eligibility: w3 held back for guide
	m.click("p/tabs/queue")
	lacks(textOf(m, "p/body/queue/body/main/next"), "Create single-use recovery tokens", "w3 no longer up next")
	has(textOf(m, "p/body/queue/body/main/held/rows/w3"), "Waiting for Refresh the troubleshooting guide.", "held back for the new blocker")
end)

case("refused choices write nothing: the same card, a parent and its own child, closed, a duplicate, a cycle", function(w)
	scene(w)
	local m = graph(w)
	m.event(DRAW, "hit", "c\twin")
	m.event(DRAW, "hit", "l\twin")
	m.event(DRAW, "hit", "c\twin")
	has(textOf(m, PROMPT), "Select a different ticket.", "the same card")
	m.event(DRAW, "hit", "o\twin")
	m.event(DRAW, "hit", "c\tn601")
	has(textOf(m, PROMPT), "A parent and its own child can't be linked.", "its own child")
	eq(m.node(DLG), nil, "no dialog for either")
	m.click(PROMPT .. "/cancel")
	-- a closed end
	m.event(DRAW, "hit", "c\tratio")
	m.event(DRAW, "hit", "l\tratio")
	m.event(DRAW, "hit", "c\tsave")
	has(m.node(DLG .. "/say").text, "“Save window frames” is closed", "closed")
	eq(m.node(DLG .. "/say").attrs["data-tone"], "warning", "said as a warning")
	eq(m.node(DLG .. "/actions/go").attrs.disabled, "true", "no confirm")
	m.click(DLG .. "/actions/cancel")
	m.click(PROMPT .. "/cancel")
	-- inside Session layout: split already blocks recov; recov before split would close a cycle
	m.event(DRAW, "hit", "o\tlay")
	m.event(DRAW, "hit", "c\tsplit")
	m.event(DRAW, "hit", "l\tsplit")
	m.event(DRAW, "hit", "c\trecov")
	eq(m.node(DLG .. "/say").text, "These tickets already have this dependency.", "a duplicate")
	eq(m.node(DLG .. "/actions/go").attrs.disabled, "true", "no confirm")
	m.click(DLG .. "/dir/blocked-by")
	eq(m.node(DLG .. "/say").text, "This direction would create a dependency cycle.", "a cycle")
	eq(m.node(DLG .. "/actions/go").attrs.disabled, "true", "no confirm")
	m.event(DLG .. "/actions/go", "click") -- past the disabled button: the dialog sends nothing
	w.flush()
	same(links(w), {}, "nothing written")
end)

case("an edge of several pairs: one choice per pair, Remove off until one is chosen; the dashed edge stays until the last goes", function(w)
	scene(w)
	local m = graph(w)
	m.event(DRAW, "hit", "o\twin")
	yes(hits(m)["e\tlay\trecov\ti"], "the dashed edge is a hit region")
	m.event(DRAW, "hit", "e\tlay\trecov\ti")
	has(textOf(m, DLG), "Remove underlying dependency?", "its title")
	has(textOf(m, DLG), "The dashed arrow stays until the last dependency is removed.", "what stays")
	eq(m.node(DLG .. "/pairs").attrs.role, "radiogroup", "one choice")
	eq(m.node(DLG .. "/pairs/1").attrs["aria-label"], "Preserve split positions blocks Recover unsaved documents when a display disconnects during restore", "a pair, named")
	eq(m.node(DLG .. "/pairs/2").attrs["aria-label"], "Restore the selected tab blocks Recover unsaved documents when a display disconnects during restore", "the other")
	has(textOf(m, DLG .. "/pairs/1/cards/b"), "Preserve split positions", "the prerequisite's card")
	has(textOf(m, DLG .. "/pairs/1/cards/b"), "External · Session layout", "outside this level: External")
	eq(m.node(DLG .. "/actions/go").attrs.disabled, "true", "off until one is chosen")
	m.click(DLG .. "/pairs/1")
	eq(m.node(DLG .. "/pairs/1").attrs["aria-checked"], "true", "chosen")
	m.click(DLG .. "/actions/go")
	w.flush()
	same(links(w), { "recov rm split" }, "only that pair")
	eq(m.node(DLG), nil, "closed")
	answer(w, "links-one-gone")
	yes(hits(m)["e\tlay\trecov\ti"], "the dashed edge kept: tab still blocks recov")
	m.event(DRAW, "hit", "e\tlay\trecov\ti")
	has(textOf(m, DLG), "This arrow comes from the following dependency.", "one pair left: one confirmation")
	eq(m.node(DLG .. "/pairs").attrs.role, nil, "nothing to choose")
	eq(m.node(DLG .. "/actions/go").attrs.disabled, nil, "Remove on")
	m.click(DLG .. "/actions/go")
	w.flush()
	same(links(w), { "recov rm split", "recov rm tab" }, "the last pair")
	answer(w, "links-all-gone")
	eq(hits(m)["e\tlay\trecov\ti"], nil, "the edge gone with it")
end)

case("a direct edge: one confirmation; a stale pair or graph is refused with nothing run", function(w)
	scene(w)
	local m = graph(w)
	m.event(DRAW, "hit", "o\twin")
	m.event(DRAW, "hit", "e\tn601\trecov\td")
	has(textOf(m, DLG), "Remove dependency?", "one confirmation")
	has(textOf(m, DLG), "Only this dependency will be removed.", "what it does")
	has(textOf(m, DLG .. "/pairs/1/cards/dir"), "Blocks", "its direction between the cards")
	m.focus(DLG)
	m.press("escape")
	eq(m.node(DLG), nil, "Escape: nothing removed")
	-- a pair chosen, then gone before the confirm: nothing is chosen for you
	m.event(DRAW, "hit", "e\tlay\trecov\ti")
	m.click(DLG .. "/pairs/1")
	answer(w, "links-one-gone")
	has(textOf(m, DLG), "The pair you chose is no longer there: nothing was removed.", "said")
	eq(m.node(DLG .. "/pairs/1").attrs["aria-checked"], "false", "the remaining pair not chosen for you")
	eq(m.node(DLG .. "/actions/go").attrs.disabled, "true", "Remove off")
	same(links(w), {}, "nothing run")
end)

case("an edge both solid and dashed: the solid arrow one confirmation of its own pair, the dashed one its child's", function(w)
	scene(w)
	local m = graph(w)
	answer(w, "links-mixed")
	yes(hits(m)["e\tguide\tweb\td"], "the solid arrow a hit region")
	yes(hits(m)["e\tguide\tweb\ti"], "the dashed one its own")
	m.event(DRAW, "hit", "e\tguide\tweb\td")
	has(textOf(m, DLG), "Remove dependency?", "one confirmation")
	has(textOf(m, DLG), "Only this dependency will be removed.", "what it does")
	eq(m.node(DLG .. "/pairs").attrs.role, nil, "nothing to choose")
	eq(m.node(DLG .. "/pairs/2"), nil, "only its own pair")
	has(textOf(m, DLG .. "/pairs/1/cards/d"), "Account recovery", "guide blocks WEB-142 itself")
	m.click(DLG .. "/actions/cancel")
	m.event(DRAW, "hit", "e\tguide\tweb\ti")
	has(textOf(m, DLG), "Remove underlying dependency?", "the dashed arrow's")
	eq(m.node(DLG .. "/pairs/2"), nil, "only the child's pair")
	has(textOf(m, DLG .. "/pairs/1/cards/d"), "Create single-use recovery tokens", "guide blocks w3")
	m.click(DLG .. "/actions/go")
	w.flush()
	same(links(w), { "w3 rm guide" }, "that pair alone")
end)

case("a change confirmed while another is on its way is refused in the dialog; a failure toasts with the dialog closed", function(w)
	scene(w, true)
	local m = graph(w)
	m.event(DRAW, "hit", "o\twin")
	m.event(DRAW, "hit", "e\tn601\trecov\td")
	m.click(DLG .. "/actions/go")
	w.flush()
	m.focus(DLG)
	m.press("escape")
	eq(m.node(DLG), nil, "closed while it runs")
	m.event(DRAW, "hit", "e\tlay\trecov\ti")
	m.click(DLG .. "/pairs/1")
	m.click(DLG .. "/actions/go")
	w.flush()
	has(textOf(m, DLG .. "/error"), "another dependency change is on its way", "refused where it was confirmed")
	has(textOf(m, DLG .. "/actions/go"), "Remove dependency", "not left on Removing…")
	eq(m.node(DLG .. "/actions/go").attrs.disabled, nil, "and can be confirmed again")
	same(links(w), { "recov rm n601" }, "the first alone ran")
	w.reply(w.callsWith("blocked-by")[1], { status = 1, stderr = "kata: refused" })
	w.flush()
	local t = w.toasts[#w.toasts]
	eq(t.level, "error", "the failure toasted")
	eq(t.text, "Couldn't remove the dependency", "said")
end)

case("the host refuses what the graph no longer shows: a replaced model, a gone pair, a closed or unlisted end, the same issue twice", function(w)
	scene(w)
	local m, b = graph(w)
	local mount, rev = m.model.mount, m.model.rev
	local function link(r: number, body: string): string?
		b.event({ ev = "link", value = `{mount}\n{DIR}\n{r}\n{DIR}\n7\n{body}` })
		w.flush()
		local l = m.model.issues.link
		return if l and l.seq == 7 and l.state == "failed" then l.error else nil
	end
	answer(w, "links-one-gone")
	yes(m.model.rev > rev, "the model moved on")
	has(link(rev, "rm\ntab\nrecov") or "", "the graph changed before your click", "a replaced model")
	has(link(m.model.rev, "rm\nsplit\nrecov") or "", "no longer shown here", "a pair gone")
	has(link(m.model.rev, "add\nsave\nratio") or "", "save is closed", "a closed end")
	has(link(m.model.rev, "add\nnope\nratio") or "", "no longer lists that issue", "an unlisted end")
	has(link(m.model.rev, "add\nratio\nratio") or "", "can't block itself", "the same issue twice")
	same(links(w), {}, "nothing run")
	-- the current one runs
	eq(link(m.model.rev, "rm\ntab\nrecov"), nil, "accepted")
	same(links(w), { "recov rm tab" }, "the one pair")
end)

case("narrow and keys: the inspector's Link, Enter on a card, d on a card and a relation pressed open the same dialogs", function(w)
	scene(w)
	local m = graph(w)
	m.event(DRAW, "hit", "o\twin")
	m.event(DRAW, "hit", "c\tratio")
	w.flush()
	m.click(SHEET .. "/issue/head/nav/link")
	eq(m.node(SHEET), nil, "the inspector gives way")
	has(textOf(m, PROMPT), "Retain split ratios", "linking from it")
	-- a narrow item chosen
	m.click(NARROW .. "/recov")
	has(textOf(m, DLG), "Add dependency", "the dialog")
	eq(m.node(DLG .. "/say").text, "“" .. m.model.issues.view.rows[(function()
		for i, r in m.model.issues.view.rows do
			if r.issue == "ratio" then
				return i
			end
		end
		return 0
	end)()].title .. "” must finish before “Recover unsaved documents when a display disconnects during restore” can start.", "ratio before recov")
	m.click(DLG .. "/actions/cancel")
	m.click(PROMPT .. "/cancel")
	-- keys on the drawing: l links from the selection, Enter chooses
	m.focus(DRAW)
	m.press("l")
	yes(m.node(PROMPT), "l starts linking from the selected card")
	m.press("left")
	m.press("enter")
	yes(m.node(DLG), "Enter chooses the card the keys moved to")
	m.focus(DLG)
	m.press("escape")
	m.focus(DRAW)
	m.press("escape")
	-- d: a dependency of the selected card
	m.event(DRAW, "hit", "c\trecov")
	m.focus(DRAW)
	m.press("d")
	has(textOf(m, DLG), "Remove a dependency?", "every pair of recov's edges")
	eq(m.node(DLG .. "/pairs").attrs.role, "radiogroup", "one choice each")
	m.click(DLG .. "/actions/cancel")
	-- a narrow relation pressed
	m.click(NARROW .. "/n601/r1")
	has(textOf(m, DLG), "Remove dependency?", "its edge's dialog")
	m.click(DLG .. "/actions/cancel")
	-- d on a card with no dependency on its level (Help at the top): nothing to remove, no dialog
	m.click(BAR .. "/back")
	m.event(DRAW, "hit", "c\thelp")
	m.focus(DRAW)
	m.press("d")
	eq(m.node(DLG), nil, "no dialog")
	same(links(w), {}, "nothing written")
end)

case("a project past the shell's limit: cut links said, both kinds kept wide and narrow, only listed pairs offered", function(w)
	scene(w)
	answer(w, "links-trimmed")
	local m = graph(w)
	local h = hits(m)
	-- P > A has only a cut pair left: still dashed; Q > A both solid and dashed
	yes(h["e\tP\tA\ti"] and not h["e\tP\tA\td"], "P > A dashed only")
	yes(h["e\tQ\tA\td"] and h["e\tQ\tA\ti"], "Q > A both arrows")
	has(textOf(m, MAIN .. "/gmore"), "2 more dependencies here involve issues past this project's listing limit", "the cut said")
	-- narrow: each kind its own relation
	has(textOf(m, NARROW .. "/Q/r1"), "Blocks Issue A", "Q's solid relation")
	eq(m.node(NARROW .. "/Q/r1").attrs["data-indirect"], nil, "solid")
	has(textOf(m, NARROW .. "/Q/r2"), "Blocks Issue A (through a child)", "and its dashed one")
	eq(m.node(NARROW .. "/Q/r2").attrs["data-indirect"], "true", "dashed")
	has(textOf(m, NARROW .. "/P/r1"), "Blocks Issue A (through a child)", "P's dashed relation")
	eq(m.node(NARROW .. "/P/r2"), nil, "and no solid one")
	-- P > A dashed: nothing listed, nothing offered
	m.event(DRAW, "hit", "e\tP\tA\ti")
	has(textOf(m, DLG), "1 dependency runs through issues past this project's listing limit and can't be listed here: nothing to remove.", "said")
	eq(m.node(DLG .. "/pairs/1"), nil, "no pair")
	eq(m.node(DLG .. "/actions/go").attrs.disabled, "true", "no confirm")
	m.event(DLG .. "/actions/go", "click")
	m.click(DLG .. "/actions/cancel")
	-- Q's solid relation pressed: its one direct pair, nothing cut
	m.click(NARROW .. "/Q/r1")
	has(textOf(m, DLG), "Remove dependency?", "one confirmation")
	lacks(textOf(m, DLG), "listing limit", "no cut pair on the solid arrow")
	eq(m.node(DLG .. "/pairs/2"), nil, "one pair")
	m.click(DLG .. "/actions/cancel")
	-- Q > A dashed: the listed q1 > a0 offered, the cut one counted, never offered
	m.event(DRAW, "hit", "e\tQ\tA\ti")
	has(textOf(m, DLG), "Only this dependency can be removed here. 1 more runs through issues past this project's listing limit", "said")
	eq(m.node(DLG .. "/pairs/2"), nil, "one pair")
	m.click(DLG .. "/actions/go")
	same(links(w), { "a0 rm q1" }, "only the listed pair removed")
	-- Q's level: the External a0 kept, the cut a598 said
	m.event(DRAW, "hit", "o\tQ")
	yes(hits(m)["e\tq1\ta0\td"], "q1 > a0 drawn")
	has(textOf(m, MAIN .. "/gmore"), "1 more dependency here involves issues past", "the cut External said")
end)
