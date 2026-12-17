--!strict
-- The inspector's Publication (tern/ui/project/publication.luau, its Save run by tern/host/project.luau) on the fake SDK: an
-- epic root, an inherited child, the project's defaults, a fixed plan and a plan that can't be made, each as `roundhouse
-- issue --json` words it; the editor's fields following the draft (Integration for a parent, Auto-merge only with a
-- merge request, Epic branch only for an epic), Cancel and Escape writing nothing and handing focus back to Edit, one
-- Save (a double click's too) running exactly the changed choices against the editor's issue and digest, a refused
-- Save keeping the draft with the reason, and a reload bringing the open editor and its draft back. FIXTURES:
-- `proj-rich` (project.fixtures.js, real towerView output) and `pub-*` (publication.fixtures.js, real `roundhouse issue
-- --json` output). Every name starts with "publication:".
local fake, FIXTURES = ...
local eq, same, yes, has, lacks = fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local function case(name: string, run: (any) -> ())
	fake.case("publication: " .. name, run)
end

local KITE = "/r/kite"
local TOOL = "/plugin/bin/roundhouse"
local MAIN = "p/body/browser/body/main"
local Q = "p/body/browser/body/sheet/issue"
local PUB = Q .. "/issue/publication"
local D = "p/pubveil/publication"

-- The host with kite listed and proj-rich answered; `issue <id> --json` answered from o.details[id] or pub-<id>; a Save
-- as o.save says: "ok" (and then o.after's details answer the reads), a stderr line to fail with, or "hold".
local function scene(w: any, o: any?): any
	local opts = o or {}
	opts.details = opts.details or {}
	w.respond(function(call)
		if call.argv[3] == "issue" and call.argv[5] == "--json" then
			local name = opts.details[call.argv[4]] or `pub-{call.argv[4]}`
			return if FIXTURES[name] then { stdout = FIXTURES[name] } else { status = 1, stderr = `roundhouse issue: no {name}` }
		elseif call.argv[3] == "issue" and call.argv[5] == "publication" then
			if opts.save == "hold" then
				return nil
			elseif opts.save == nil or opts.save == "ok" then
				for k, v in opts.after or {} do
					opts.details[k] = v
				end
				return { stdout = `Saved {call.argv[4]}'s publication.` }
			end
			return { status = 1, stderr = opts.save }
		end
		return if table.find(call.argv, "supervise") then { status = 0, stdout = '{"projects":[]}' } else nil
	end)
	w.kv.set("projects", { { path = KITE }, { path = "/r/kite-2" } })
	w.load("host")
	w.flush()
	w.say(w.children[1], FIXTURES["proj-rich"])
	w.flush()
	return opts
end

local function walk(m: any, key: string): { any }
	local out = {}
	local function go(n: any)
		table.insert(out, n)
		for _, c in n.children do
			go(c)
		end
	end
	local n = m.node(key)
	if n then
		go(n)
	end
	return out
end

local function textOf(m: any, key: string): string
	local out = {}
	for _, n in walk(m, key) do
		if n.text and n.text ~= "" then
			table.insert(out, n.text)
		end
	end
	return table.concat(out, " ")
end

local function inspect(w: any, m: any, id: string)
	for _, n in walk(m, MAIN) do
		if (n.attrs.role == "treeitem" or n.attrs.role == "option") and string.match(n.key, "[^/]+$") == id then
			m.click(n.key)
			w.flush()
			return
		end
	end
	error(`no row for {id}`)
end

-- The Saves run: each { id, rev, flags = { [flag] = value } }.
local function saves(w: any): { any }
	local out = {}
	for _, c in w.calls do
		if c.argv[1] == "bun" and c.argv[2] == TOOL and c.argv[3] == "issue" and c.argv[5] == "publication" then
			local flags = {}
			for i = 8, #c.argv, 2 do
				flags[c.argv[i]] = c.argv[i + 1]
			end
			eq(c.argv[6], "--rev", "the digest first")
			table.insert(out, { id = c.argv[4], rev = c.argv[7], flags = flags, cwd = c.cwd })
		end
	end
	return out
end

local function choose(m: any, sel: string, id: string)
	m.click(sel)
	m.pick(sel, id)
end

local function project(w: any, saved: any?): any
	local b = w.open(11, { "open", KITE }, saved, "project")
	w.flush()
	return b
end

case("an epic root: its branch and one merge request for team review; the editor offers the fields an epic has", function(w)
	scene(w, { after = { win = "pub-win-auto" } })
	local m = project(w).mount
	inspect(w, m, "win")
	eq(textOf(m, PUB .. "/h"), "Publication Edit", "no source word for its own choices, no Override")
	eq(m.node(PUB .. "/path").text, "feature/WEB-142-account-recovery → main", "the epic branch and where it goes")
	eq(m.node(PUB .. "/line").text, "One merge request for the epic · Team review", "what publishing does")
	m.click(PUB .. "/h/edit")
	w.flush()
	yes(m.node(D), "the editor is open")
	eq(m.focused, D .. "/fields", "its fields take focus")
	eq(m.node(D .. "/what").text, "Window restoration", "whose choices it edits")
	same({ m.node(D .. "/fields/integration/pick") ~= nil, m.node(D .. "/fields/publish/pick") ~= nil, m.node(D .. "/fields/autoMerge/pick") ~= nil,
		m.node(D .. "/fields/branch/input") ~= nil }, { true, true, true, true }, "integration, publish, auto-merge and the epic branch")
	eq(m.node(D .. "/fields/branch/input").value, "feature/WEB-142-account-recovery", "the branch it sets")
	eq(m.node(D .. "/path").text, "Epic branch → Merge request → main", "the path it gives")
	eq(m.node(D .. "/note").text, "Applies to future Runs and continuous work. Active Runs keep their plan.", "future work only")
	eq(m.node(D .. "/actions/save").attrs.disabled, "true", "nothing changed yet")
	-- merge: auto-merge has nothing to act on, so it goes; back to a merge request brings it back
	choose(m, D .. "/fields/publish/pick", "merge")
	eq(m.node(D .. "/fields/autoMerge"), nil, "no auto-merge for a direct merge")
	eq(m.node(D .. "/path").text, "Epic branch → main", "the path follows")
	choose(m, D .. "/fields/publish/pick", "merge-request")
	choose(m, D .. "/fields/autoMerge/pick", "on")
	m.click(D .. "/actions/save")
	m.event(D .. "/actions/save", "click") -- a double click: the second lands on Save now disabled
	w.flush()
	local s = saves(w)
	eq(#s, 1, "one Save run")
	same({ s[1].id, s[1].cwd, s[1].flags }, { "win", KITE, { ["--auto-merge"] = "true" } }, "only what changed, on win, in its project")
	eq(s[1].rev, string.match(FIXTURES["pub-win"], '"rev":"(%x+)","own"'), "against the digest the editor opened on")
	w.flush()
	eq(m.node(D), nil, "done closes the editor")
	eq(m.focused, PUB .. "/h/edit", "focus back on Edit")
	eq(m.node(PUB .. "/line").text, "One merge request for the epic · Auto-merge", "the summary read again")
end)

case("an inherited child: where its plan comes from, and Edit opens its epic's choices; Cancel and Escape write nothing", function(w)
	scene(w)
	local m = project(w).mount
	inspect(w, m, "n601")
	eq(m.node(PUB .. "/h/source").text, "Inherited from Window restoration", "inheritance in words, no Override badge")
	eq(m.node(PUB .. "/path").text, "feature/WEB-142-account-recovery", "the epic branch it integrates on")
	eq(m.node(PUB .. "/line").text, "Integrate on the epic branch. This issue won't publish the epic.", "it won't publish the epic")
	eq(m.node(PUB .. "/h/edit").attrs.title, "Edit Window restoration's publication", "Edit says whose")
	m.click(PUB .. "/h/edit")
	w.flush()
	eq(m.node(D .. "/what").text, "Window restoration", "the epic's choices")
	choose(m, D .. "/fields/publish/pick", "merge")
	m.click(D .. "/actions/cancel")
	w.flush()
	eq(m.node(D), nil, "Cancel closes it")
	eq(m.focused, PUB .. "/h/edit", "focus back on Edit")
	m.click(PUB .. "/h/edit")
	w.flush()
	eq(textOf(m, D .. "/fields/publish/pick"), "merge-request", "a cancelled draft is gone: the epic's own choice again")
	m.focus(D .. "/fields")
	yes(m.press("escape"), "Escape is bound")
	w.flush()
	eq(m.node(D), nil, "Escape closes it")
	eq(#saves(w), 0, "nothing saved")
end)

case("the project's defaults: no integration or branch for a lone issue, auto-merge only with a merge request", function(w)
	scene(w)
	local m = project(w).mount
	inspect(w, m, "k10")
	eq(m.node(PUB .. "/h/source").text, "Project defaults", "where it comes from")
	eq(m.node(PUB .. "/path"), nil, "no branch path for an issue landing by itself")
	eq(m.node(PUB .. "/line").text, "Merge this issue into main", "what publishing does")
	m.click(PUB .. "/h/edit")
	w.flush()
	same({ m.node(D .. "/fields/integration"), m.node(D .. "/fields/branch"), m.node(D .. "/fields/autoMerge") }, {}, "only Publish")
	eq(m.node(D .. "/path").text, "Issue branches → main", "the path it gives")
	choose(m, D .. "/fields/publish/pick", "merge-request")
	yes(m.node(D .. "/fields/autoMerge"), "auto-merge with a merge request")
	eq(m.node(D .. "/path").text, "Issue branches → Merge request → main", "the path follows")
end)

case("a plan the loop already kept is fixed: no Edit", function(w)
	scene(w)
	local m = project(w).mount
	inspect(w, m, "k9")
	eq(m.node(PUB .. "/h/source").text, "Fixed at start", "fixed, not editable")
	eq(m.node(PUB .. "/h/edit"), nil, "no Edit")
	eq(m.node(PUB .. "/line").text, "Merge this issue into main", "the plan it keeps")
end)

case("a plan that can't be made says why, and Edit opens the issue's own conflicting choice", function(w)
	scene(w)
	local m = project(w).mount
	inspect(w, m, "long")
	has(m.node(PUB .. "/problem").text, "conflicts with epic win", "why")
	eq(m.node(PUB .. "/line"), nil, "no plan to describe")
	m.click(PUB .. "/h/edit")
	w.flush()
	eq(m.node(D .. "/what").text, "Retain split ratios across display changes", "its own choices")
end)

case("a refused Save keeps the draft with the reason; nothing else runs", function(w)
	scene(w, { save = "long's publication changed since it was shown: nothing changed. Look at it again and save once more." })
	local m = project(w).mount
	inspect(w, m, "win")
	m.click(PUB .. "/h/edit")
	w.flush()
	m.type(D .. "/fields/branch/input", "feature/other")
	m.click(D .. "/actions/save")
	w.flush()
	eq(#saves(w), 1, "it ran once")
	same(saves(w)[1].flags, { ["--branch"] = "feature/other" }, "the branch alone")
	yes(m.node(D), "the editor stays")
	has(m.node(D .. "/error").text, "changed since it was shown", "the reason under the draft")
	eq(m.node(D .. "/fields/branch/input").value, "feature/other", "the draft kept")
	eq(m.node(D .. "/actions/save").attrs.disabled, nil, "Save again once checked")
end)

case("a save that stopped partway: its decision shows with why, and Save, unchanged, sends every shown choice to finish it", function(w)
	scene(w, { details = { win = "pub-win-unfinished" } })
	local m = project(w).mount
	inspect(w, m, "win")
	has(m.node(PUB .. "/unfinished").text, "Save again to finish it", "why to save again")
	eq(m.node(PUB .. "/line").text, "One merge request for the epic · Auto-merge", "the saved decision applies")
	m.click(PUB .. "/h/edit")
	w.flush()
	eq(m.node(D .. "/actions/save").attrs.disabled, nil, "Save with nothing changed")
	m.click(D .. "/actions/save")
	w.flush()
	same(saves(w)[1].flags, { ["--integration"] = "epic", ["--publish"] = "merge-request", ["--auto-merge"] = "true", ["--branch"] = "feature/WEB-142-account-recovery" }, "the whole decision")
end)

case("a reload brings the open editor and its draft back, and Save still goes to the same issue", function(w)
	scene(w)
	local b = project(w)
	inspect(w, b.mount, "win")
	b.mount.click(PUB .. "/h/edit")
	w.flush()
	choose(b.mount, D .. "/fields/publish/pick", "merge")
	w.flush()
	local saved = b.saved
	w.close(11)
	local m = project(w, saved).mount
	w.flush()
	yes(m.node(D), "the editor is back")
	eq(m.node(D .. "/fields/autoMerge"), nil, "its draft too: merge, so no auto-merge")
	m.click(D .. "/actions/save")
	w.flush()
	same(saves(w)[1].flags, { ["--publish"] = "merge" }, "the kept draft saved")
	eq(saves(w)[1].id, "win", "on the issue it was opened for")
end)
