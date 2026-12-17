--!strict
-- tern/window/main.luau's Roundhouse: Open Project Beside on the fake SDK: the focused pane's directory matched to a listed
-- project (its checkout or a worktree, the deepest; a similar name is no match), the Project block split to its right
-- without taking focus, and the pickers when that can't decide (in no project: Add a project… and the listed ones; in two
-- at once: just those two; no directory: every listed one). FIXTURES `proj*` (test/tern/ui/project/project.fixtures.js)
-- and `find-none` (test/tern/window/find.fixtures.js) are real towerView answers. Every name starts with "beside:".
local fake, FIXTURES = ...
local eq, same, yes = fake.eq, fake.same, fake.yes
local function case(name: string, run: (any) -> ())
	fake.case("beside: " .. name, run)
end

-- The host answered with fixture (its kv `tower` written), then the window half, the focused pane 9 in cwd (nil: none).
local function scene(w: any, fixture: string, cwd: string?)
	w.load("host")
	w.flush()
	w.say(w.children[1], FIXTURES[fixture])
	w.flush()
	w.load("window")
	w.flush()
	w.focused = 9
	w.paneInfo[9] = { pane = 9, cwd = cwd }
	w.commands["project-beside"].run(w.cx)
end

local function opened(w: any): { string }
	local out = {}
	for _, b in w.newBlocks do
		local o = b.opts or {}
		table.insert(out, `{b.kind} {table.concat(b.args or {}, " ")} {b.how} target={tostring(o.target)} dir={tostring(o.dir)} focus={tostring(o.focus)}`)
	end
	return out
end

local function items(w: any): { string }
	local out = {}
	for _, i in w.picks[#w.picks].opts.items do
		table.insert(out, `{i.group} | {i.label} | {i.detail}`)
	end
	return out
end

local function choose(w: any, label: string)
	local pick = w.picks[#w.picks]
	for _, item in pick.opts.items do
		if item.label == label then
			pick.cb(item, nil, w.cx)
			return
		end
	end
	error(`no item {label}`)
end

case("a pane in a project's checkout, a worktree of it or a similarly named project's opens that project beside it, unfocused", function(w)
	eq(#w.picks, 0, "nothing asked yet")
	scene(w, "proj", "/r/kite/src/deep")
	eq(w.commands["project-beside"].title, "Roundhouse: Open Project Beside", "its title")
	w.paneInfo[9] = { pane = 9, cwd = "/r/kite/.worktrees/k2/x" }
	w.commands["project-beside"].run(w.cx)
	w.paneInfo[9] = { pane = 9, cwd = "/r/kite-2" }
	w.commands["project-beside"].run(w.cx)
	same(opened(w), {
		"roundhouse.project open /r/kite beside target=9 dir=right focus=false",
		"roundhouse.project open /r/kite beside target=9 dir=right focus=false",
		"roundhouse.project open /r/kite-2 beside target=9 dir=right focus=false",
	}, "each split off pane 9, the conversation keeping focus")
	eq(#w.picks, 0, "no picker")
	eq(w.focused, 9, "focus stayed")
end)

case("a folder in no project asks: Add a project… opens the Roundhouse block's Add project, a listed one opens beside", function(w)
	scene(w, "proj", "/elsewhere")
	same(items(w), {
		"Not in a Roundhouse project | Add a project… | /elsewhere",
		"Not in a Roundhouse project: open another | kite | /r/kite",
		"Not in a Roundhouse project: open another | kite-2 | /r/kite-2",
	}, "the choices")
	choose(w, "Add a project…")
	choose(w, "kite-2")
	same(opened(w), {
		"roundhouse.loops add beside target=nil dir=nil focus=nil",
		"roundhouse.project open /r/kite-2 beside target=9 dir=right focus=false",
	}, "Add project in the Roundhouse block, then kite-2 beside pane 9")
end)

case("a folder in two projects at once asks which, listing just those; no folder lists every project; a dismissal opens nothing", function(w)
	scene(w, "proj-shared", "/r/kite/.worktrees/k2/src")
	same(items(w), {
		"This folder is in more than one project | kite | /r/kite",
		"This folder is in more than one project | fork | /r/kite/.worktrees/k2",
	}, "the two")
	choose(w, "fork")
	w.paneInfo[9] = { pane = 9 }
	w.commands["project-beside"].run(w.cx)
	same(items(w), { "Projects | kite | /r/kite", "Projects | fork | /r/kite/.worktrees/k2" }, "no folder: every project")
	w.picks[#w.picks].cb(nil, nil, w.cx)
	same(opened(w), { "roundhouse.project open /r/kite/.worktrees/k2 beside target=9 dir=right focus=false" }, "fork once; the dismissal nothing")
end)

case("a choice gone by the time it's made says so; with no project listed and no folder, a toast says how to add one", function(w)
	scene(w, "proj", "/elsewhere")
	w.say(w.children[1], FIXTURES["proj-one"])
	w.flush()
	choose(w, "kite-2")
	eq(#w.newBlocks, 0, "nothing opened")
	eq(w.toasts[#w.toasts].text, "That project is no longer listed", "says so")
	w.say(w.children[1], FIXTURES["find-none"])
	w.flush()
	w.paneInfo[9] = { pane = 9 }
	local asked = #w.picks
	w.commands["project-beside"].run(w.cx)
	eq(#w.picks, asked, "no empty picker")
	yes(w.toasts[#w.toasts].text == "No Roundhouse project is listed yet", "a toast instead")
end)
