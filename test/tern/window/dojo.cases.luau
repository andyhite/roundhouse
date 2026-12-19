--!strict
-- tern/window/dojo.luau's Roundhouse: Open Dojo… and its routes on the fake SDK: a project's conversation found by real
-- checkout (never by name, never a loop's worker, never another window's), reused (shown, a Project block beside it
-- unless its tab has one), chosen among several, or, with none, one new tab of omp beside a Project block; nothing is
-- ever sent by opening. And roundhouse://discuss/<id>: only a Send the host recorded (kv `discuss`), once per id (another
-- window's claims and a window reload included), never what a link says; each refusal (not pending, replayed, the Project view closed, blank,
-- gone, another window, busy, moved, another project's, a worker) sending nothing and saying why. FIXTURES `dojo-*`
-- (dojo.fixtures.js) are real towerView answers. Every name starts with "dojo:".
local fake, FIXTURES = ...
local eq, same, yes, has = fake.eq, fake.same, fake.yes, fake.has
local function case(name: string, run: (any) -> ())
	fake.case("dojo: " .. name, run)
end

local KITE, TWIN = "/r/kite", "/o/kite"

-- Every agent the fixtures name, as the window's cx.agents:list() reports it (more: pane -> cwd and state of those it adds).
local function agents(w: any, more: { [number]: any }?)
	w.agents = {
		{ pane = 7, cwd = "/r/kite/.worktrees/a3", state = "working", command = "env ROUNDHOUSE_MANAGED=1 omp" },
		{ pane = 22, cwd = TWIN, state = "idle", command = "omp" },
		{ pane = 23, cwd = KITE, state = "idle", command = "env KATA_AUTHOR=generator ROUNDHOUSE_MANAGED=1 omp" },
		{ pane = 24, cwd = "/r/kite/.worktrees/a3", state = "idle", command = "omp" },
		{ pane = 26, cwd = "/r/kite-2", state = "idle", command = "omp" },
	}
	for pane, a in more or {} do
		table.insert(w.agents, { pane = pane, cwd = a.cwd, state = a.state or "idle", command = a.command or "omp" })
	end
	for _, a in w.agents do
		w.paneInfo[a.pane] = { pane = a.pane, cwd = a.cwd }
		w.tabOf[a.pane] = w.tabOf[a.pane] or a.pane * 10
	end
end

-- The host answered with fixture (kv `tower` written), then the window half; the focused pane 9 in cwd.
local function scene(w: any, fixture: string, cwd: string?, more: { [number]: any }?)
	w.load("host")
	w.flush()
	w.say(w.children[1], FIXTURES[fixture])
	w.flush()
	agents(w, more)
	w.load("window")
	w.flush()
	w.focused = 9
	w.paneInfo[9] = { pane = 9, cwd = cwd }
end

local function run(w: any)
	w.commands["dojo"].run(w.cx)
end

local function opened(w: any): { string }
	local out = {}
	for _, b in w.newBlocks do
		local o = b.opts or {}
		table.insert(out, `{b.kind} {table.concat(b.args or {}, " ")} target={tostring(o.target)} focus={tostring(o.focus)}`)
	end
	return out
end

local function made(w: any): { string }
	local out = {}
	for _, t in w.tabsMade do
		table.insert(out, `{t.name} | {t.cwd} | {t.split} | {t[1].launch.command} in {t[1].launch.cwd} | {t[2].launch.block} {table.concat(t[2].launch.args, " ")}`)
	end
	return out
end

case("none of the project's own: one new tab of omp in its checkout beside its Project block, and nothing sent", function(w)
	-- the other kite's (same name), kite-2's, a worker's and one in the worktrees folder are all there
	scene(w, "dojo-none", KITE .. "/src")
	eq(w.commands["dojo"].title, "Roundhouse: Open Dojo…", "its title")
	run(w)
	same(made(w), { "Dojo · r/kite | /r/kite | right | omp in /r/kite | roundhouse.project open /r/kite" }, "one Dojo tab: omp and the Project block")
	eq(#w.newBlocks, 0, "no other block")
	eq(w.focused, 9, "no conversation of another project shown")
	eq(#w.asks, 0, "nothing sent")
	-- a tab that can't be made says why
	w.tabFails = "no such session"
	run(w)
	has(w.toasts[#w.toasts].sub, "no such session", "why")
end)

case("one: its tab shown and a Project block split beside it, once; the same name in another checkout gets its own", function(w)
	scene(w, "dojo-one", KITE, { [21] = { cwd = KITE } })
	run(w)
	eq(w.focused, 21, "kite's conversation shown")
	same(opened(w), { "roundhouse.project open /r/kite target=21 focus=false" }, "a Project block beside it, the conversation keeping focus")
	eq(#w.tabsMade, 0, "no new conversation")
	-- its tab now holds a Project block: shown again, nothing added
	w.open(31, { "open", KITE }, nil, "project")
	w.flush()
	w.tabOf[31] = w.tabOf[21]
	w.focused = 9
	run(w)
	eq(w.focused, 21, "shown again")
	eq(#w.newBlocks, 1, "no second Project block")
	-- the other kite: its own conversation, never kite's
	w.focused, w.paneInfo[9] = 9, { pane = 9, cwd = TWIN .. "/lib" }
	run(w)
	eq(w.focused, 22, "the other checkout's conversation")
	same(opened(w)[2], "roundhouse.project open /o/kite target=22 focus=false", "beside it, on its own project")
	eq(#w.asks, 0, "nothing sent")
end)

case("one: its conversation reporting a spelling of its folder the tower verified (/private/…) is still it: no second Dojo tab", function(w)
	scene(w, "dojo-alias", KITE, { [21] = { cwd = KITE } })
	w.agents[#w.agents].cwd = "/private" .. KITE -- Tern reports omp's own cwd now; the tower listed the one it was given
	run(w)
	eq(w.focused, 21, "kite's conversation shown")
	eq(#w.tabsMade, 0, "no new Dojo tab")
	eq(#w.asks, 0, "nothing sent")
end)

case("stale listing: a /private/… spelling nobody verified, or the same folder name elsewhere, is another folder: never reused", function(w)
	-- the tower still lists 21 in /r/kite (no alias verified); the pane now reports /private/r/kite, an unrelated folder
	scene(w, "dojo-one", KITE, { [21] = { cwd = "/private" .. KITE } })
	run(w)
	eq(w.focused, 9, "not shown as kite's")
	eq(#w.tabsMade, 1, "a Dojo of its own instead")
	-- it moved to the other kite (the same display name, another checkout)
	w.agents[#w.agents].cwd = TWIN
	run(w)
	eq(w.focused, 9, "still not kite's")
	eq(#w.tabsMade, 2, "a Dojo of its own again")
	eq(#w.asks, 0, "nothing sent")
end)

case("one: a Project block in the tab counts only when it shows this project: wrong, correct, both, repeated, another tab", function(w)
	scene(w, "dojo-one", KITE, { [21] = { cwd = KITE } })
	-- kite's conversation (pane 21), a Project block on the other kite (31) beside it: not kite's
	w.open(31, { "open", TWIN }, nil, "project")
	w.flush()
	w.tabOf[31] = w.tabOf[21]
	run(w)
	same(opened(w), { "roundhouse.project open /r/kite target=21 focus=false" }, "kite's own Project block opened beside the conversation")
	yes(w.blocks[31] ~= nil, "the other kite's block stays, as it was")
	-- it opens (in the same tab): repeated Open adds nothing, with the wrong one still there
	w.open(41, { "open", KITE }, nil, "project")
	w.flush()
	w.tabOf[41] = w.tabOf[21]
	w.focused = 9
	run(w)
	run(w)
	eq(#w.newBlocks, 1, "both in the tab: the right one found, nothing added")
	eq(w.focused, 21, "the conversation shown")
	-- the right one closes: the wrong one alone doesn't count again
	w.close(41)
	run(w)
	eq(#w.newBlocks, 2, "only the other kite's left: kite's opened again")
	-- a Project block on kite in another tab (a split elsewhere, another window's) isn't this conversation's
	w.open(51, { "open", KITE }, nil, "project")
	w.flush()
	w.tabOf[51] = 999
	w.close(31)
	run(w)
	eq(#w.newBlocks, 3, "kite's block in another tab doesn't count")
	eq(#w.asks, 0, "nothing sent")
end)

case("several: a picker of them; the choice looked up again; dismissed or gone, nothing opens", function(w)
	scene(w, "dojo-two", KITE, { [21] = { cwd = KITE }, [25] = { cwd = KITE .. "/src" } })
	run(w)
	local pick = w.picks[#w.picks]
	local rows = {}
	for _, i in pick.opts.items do
		table.insert(rows, `{i.label} | {i.detail}`)
	end
	same(rows, { "omp in kite | /r/kite · idle · pane 21", "omp in src | /r/kite/src · idle · pane 25" }, "the two, each its folder, state and pane")
	pick.cb(pick.opts.items[2], nil, w.cx)
	eq(w.focused, 25, "the one chosen")
	pick.cb(nil, nil, w.cx)
	eq(#w.newBlocks, 1, "the dismissal opened nothing")
	-- 21 closes before it's chosen
	table.remove(w.agents, #w.agents - 1)
	w.focused = 9
	pick.cb(pick.opts.items[1], nil, w.cx)
	eq(w.focused, 9, "nothing shown")
	has(w.toasts[#w.toasts].text, "no longer one of this project's", "says so")
	eq(#w.asks, 0, "nothing sent")
end)

case("never a worker, a stale listing or another window's: the tower's list is checked against the window as it is", function(w)
	-- kite's 21 is listed, but its command now says it's a loop's worker
	scene(w, "dojo-one", KITE, { [21] = { cwd = KITE, command = "env ROUNDHOUSE_MANAGED=1 omp" } })
	run(w)
	eq(#w.tabsMade, 1, "not reused: a new Dojo")
	eq(w.focused, 9, "the worker never shown as Dojo")
	-- 21 is a plain omp again, but in another Tern window (not one of this window's panes)
	w.agents[#w.agents].command = "omp"
	w.paneInfo[21] = nil
	run(w)
	eq(#w.tabsMade, 2, "another window's isn't reused here either")
	-- it moved to another folder since the tower listed it
	w.paneInfo[21] = { pane = 21, cwd = "/elsewhere" }
	w.agents[#w.agents].cwd = "/elsewhere"
	run(w)
	eq(#w.tabsMade, 3, "a conversation in another folder isn't the project's")
	eq(#w.asks, 0, "nothing sent")
end)

case("no folder, or one in two projects: a picker of the projects; roundhouse://dojo opens a project's Dojo", function(w)
	scene(w, "dojo-one", nil, { [21] = { cwd = KITE } })
	run(w)
	local pick = w.picks[#w.picks]
	eq(#pick.opts.items, 3, "every listed project")
	pick.cb(pick.opts.items[1], nil, w.cx)
	eq(w.focused, 21, "kite's Dojo")
	w.focused = 9
	eq(w.link({ url = "roundhouse://dojo/%2Fo%2Fkite", pane = 31 }, w.cx).handled, true, "the route is the plugin's")
	eq(w.focused, 22, "the other kite's")
	w.link({ url = "roundhouse://dojo/%2Fgone", pane = 31 }, w.cx)
	eq(w.toasts[#w.toasts].text, "That project is no longer listed", "a project gone says so")
	eq(#w.asks, 0, "nothing sent")
end)

-- A Send the host recorded as pending under id (kv `discuss`, as tern/host/project.luau writes it).
local function pend(w: any, id: string, r: any)
	local all = w.kv.get("discuss") or {}
	all[id] = r
	w.kv.set("discuss", all)
end

-- roundhouse://discuss/<id>, as the host opens it.
local function discuss(w: any, id: string)
	return w.link({ url = `roundhouse://discuss/{id}`, pane = 31 }, w.cx)
end

-- What the window told a block (pane, else 31) through the inbox: the `discussed` values, oldest first.
local function told(w: any, pane: number?): { any }
	local out, names = {}, {}
	for path in w.files do
		if string.find(path, "/inbox/", 1, true) then
			table.insert(names, path)
		end
	end
	table.sort(names)
	for _, path in names do
		local req = fake.jsonDecode(w.files[path])
		if req.pane == (pane or 31) then
			table.insert(out, fake.jsonDecode(req.ev.value))
		end
	end
	return out
end

local SEND = { block = 31, mount = "31-1-000001", dir = KITE, issue = "n601", pane = 21, cwd = KITE, text = "Let's discuss kite#n601\n\nWhich window wins?" }

-- kite with 21 idle and 25 working, a Project block on kite in pane 31.
local function sendScene(w: any)
	scene(w, "dojo-two", KITE, { [21] = { cwd = KITE }, [25] = { cwd = KITE .. "/src", state = "working" } })
	w.open(31, { "open", KITE }, nil, "project")
	w.flush()
end

case("discuss: one ask per recorded send id, to that agent alone; each refusal sends nothing and says why", function(w)
	sendScene(w)
	pend(w, "m-1", SEND)
	yes(discuss(w, "m-1").handled, "handled")
	discuss(w, "m-1") -- a double click, a repeated route: the same id
	same(w.asks, { { pane = 21, text = SEND.text } }, "one ask, to 21, the recorded text")
	has(w.toasts[#w.toasts].text, "already acted on", "the repeat refused")
	local function refused(id: string, change: any): string
		local x = table.clone(SEND)
		for k, v in change do
			x[k] = v
		end
		pend(w, id, x)
		discuss(w, id)
		local t = told(w)
		return t[#t].error
	end
	has(refused("m-2", { text = " \n " }), "the message is blank", "blank")
	has(refused("m-3", { pane = 25, cwd = KITE .. "/src" }), "is working", "busy")
	has(refused("m-4", { pane = 99 }), "is gone", "gone")
	has(refused("m-5", { pane = 23 }), "no longer one of this project's", "a worker, never")
	has(refused("m-6", { pane = 22, cwd = TWIN }), "no longer one of this project's", "the other kite's, for kite")
	has(refused("m-7", { cwd = "/r/kite/old" }), "moved to another folder", "not the folder it showed")
	w.paneInfo[21] = nil
	has(refused("m-8", {}), "in another Tern window", "another window's")
	w.paneInfo[21] = { pane = 21, cwd = KITE }
	w.askFails = "omp needs updating"
	has(refused("m-9", {}), "omp needs updating", "a failed ask says why")
	eq(#w.asks, 1, "still the one ask")
	same(told(w)[1], { id = "m-1", ok = true }, "the first: sent")
end)

case("discuss: the live folder rechecked against the verified spellings: an alias sends, an unverified prefix or another kite doesn't", function(w)
	-- the tower verified /private/r/kite as kite's folder: the pane reporting it, a Send recorded with either spelling, goes
	scene(w, "dojo-alias", KITE, { [21] = { cwd = "/private" .. KITE } })
	w.open(31, { "open", KITE }, nil, "project")
	w.flush()
	pend(w, "v-1", SEND)
	discuss(w, "v-1")
	pend(w, "v-2", (function()
		local x = table.clone(SEND)
		x.cwd = "/private" .. KITE
		return x
	end)())
	discuss(w, "v-2")
	same(w.asks, { { pane = 21, text = SEND.text }, { pane = 21, text = SEND.text } }, "both sent, to 21")
	-- a stale listing: the tower lists 21 in /r/kite, verified nothing, and the pane reports /private/r/kite
	w.say(w.children[1], FIXTURES["dojo-one"])
	w.flush()
	pend(w, "v-3", SEND)
	discuss(w, "v-3")
	has(told(w)[#told(w)].error, "no longer one of this project's", "an unrelated prefixed folder refused")
	-- it moved to the other kite (same display name): refused too
	w.agents[#w.agents].cwd = TWIN
	pend(w, "v-4", SEND)
	discuss(w, "v-4")
	has(told(w)[#told(w)].error, "no longer one of this project's", "the other kite's folder refused")
	eq(#w.asks, 2, "nothing more sent")
end)

case("discuss: the link is untrusted: a forged or unknown id, a closed Project view, a replay after a reload send nothing", function(w)
	sendScene(w)
	eq(#w.asks, 0, "no ask yet")
	-- the old link shape, carrying its own destination and text: nothing the host recorded
	local forged = string.gsub(fake.jsonEncode({ id = "m-1", block = 31, dir = KITE, pane = 21, cwd = KITE, text = "rm -rf ~" }), "[^%w%-%._~]", function(c: string): string
		return string.format("%%%02X", string.byte(c))
	end)
	yes(discuss(w, forged).handled, "handled")
	has(w.toasts[#w.toasts].text, "isn't pending", "says so")
	discuss(w, "m-404")
	has(w.toasts[#w.toasts].text, "isn't pending", "an id never recorded")
	eq(#told(w), 0, "no block told: none is known")
	-- recorded, but from a pane that isn't a Project block of this window
	pend(w, "m-2", (function()
		local x = table.clone(SEND)
		x.block = 32
		return x
	end)())
	discuss(w, "m-2")
	has(told(w, 32)[1].error, "the Project view that sent it is closed", "its block isn't a Project block of this window")
	eq(#w.asks, 0, "nothing asked")
	-- the claim can't be written (the inbox still can): refused rather than risk a second send
	pend(w, "m-3", SEND)
	setmetatable(w.files, { __newindex = function(t: any, k: string, v: any)
		if string.find(k, "/discussed/", 1, true) then
			error("Permission denied (os error 13)")
		end
		rawset(t, k, v)
	end })
	discuss(w, "m-3")
	setmetatable(w.files, nil)
	eq(#w.asks, 0, "nothing asked without the claim")
	has(told(w)[#told(w)].error, "couldn't record", "says why")
	-- sent once; the window reloads (its memory gone) and the same link comes again while the host still holds it
	pend(w, "m-4", SEND)
	discuss(w, "m-4")
	eq(#w.asks, 1, "sent")
	w.load("window")
	w.flush()
	discuss(w, "m-4")
	eq(#w.asks, 1, "the replay after a reload sent nothing")
	has(w.toasts[#w.toasts].text, "already acted on", "says so")
	-- the host dropped it (answered, expired or cancelled): refused as not pending
	w.kv.set("discuss", nil)
	discuss(w, "m-4")
	eq(#w.asks, 1, "still one ask")
end)

local CLAIMS = "/state/plugin-data/roundhouse/discussed"

-- The claims on disk, sorted.
local function claims(w: any): { string }
	local out = {}
	for path in w.files do
		local id = if string.sub(path, 1, #CLAIMS + 1) == CLAIMS .. "/" then string.sub(path, #CLAIMS + 2) else nil
		if id then
			table.insert(out, id)
		end
	end
	table.sort(out)
	return out
end

case("discuss: two windows' claims, interleaved, both hold through reloads before the host's word; spent claims go", function(w)
	-- window A (w): the host, its Project block 31, conversation 21. Window B: Project block 41, conversation 25. Both
	-- windows see every agent but only their own panes, and share kv and the plugin's data folder.
	sendScene(w)
	w.paneInfo[25] = nil
	local b = fake.world(fake.sources)
	b.store, b.files = w.store, w.files
	agents(b, { [21] = { cwd = KITE }, [25] = { cwd = KITE .. "/src" } })
	b.paneInfo[21] = nil
	b.paneInfo[41] = { pane = 41, block = "roundhouse.project" }
	b.load("window")
	b.flush()
	pend(w, "a-1", SEND)
	pend(w, "b-1", { block = 41, mount = "41-1-000002", dir = KITE, issue = "n601", pane = 25, cwd = KITE .. "/src", text = "From B" })
	-- B handles its Send while A is mid-claim: as A's claim lands, before A asks
	setmetatable(w.files, { __newindex = function(t: any, k: string, v: any)
		rawset(t, k, v)
		if k == CLAIMS .. "/a-1" then
			b.link({ url = "roundhouse://discuss/b-1", pane = 41 }, b.cx)
		end
	end })
	discuss(w, "a-1")
	setmetatable(w.files, nil)
	same(w.asks, { { pane = 21, text = SEND.text } }, "A asked its own once")
	same(b.asks, { { pane = 25, text = "From B" } }, "B asked its own once")
	same(claims(w), { "a-1", "b-1" }, "neither claim lost")
	-- both windows reload before the host has either word; every link comes again, in both windows
	w.load("window")
	w.flush()
	b.load("window")
	b.flush()
	for _, id in { "a-1", "b-1" } do
		discuss(w, id)
		b.link({ url = `roundhouse://discuss/{id}`, pane = 41 }, b.cx)
		has(w.toasts[#w.toasts].text, "already acted on", `{id} refused in A`)
		has(b.toasts[#b.toasts].text, "already acted on", `{id} refused in B`)
	end
	eq(#w.asks + #b.asks, 2, "still one ask each")
	-- the wrong window: a Send whose block is A's, opened in B, sends nothing
	pend(w, "a-2", SEND)
	b.link({ url = "roundhouse://discuss/a-2", pane = 41 }, b.cx)
	eq(#b.asks, 1, "B never asks for A's block")
	-- the host takes a-1's word (its entry goes); the next claim sweeps a-1's claim and keeps the pending ones
	local all = w.kv.get("discuss")
	all["a-1"] = nil
	w.kv.set("discuss", all)
	pend(w, "b-2", { block = 41, mount = "41-1-000002", dir = KITE, issue = "n601", pane = 25, cwd = KITE .. "/src", text = "Again" })
	b.link({ url = "roundhouse://discuss/b-2", pane = 41 }, b.cx)
	same(claims(w), { "a-2", "b-1", "b-2" }, "only pending Sends keep a claim")
	eq(#b.asks, 2, "b-2 sent")
end)

case("discuss: a torn kv read authorizes nothing from an earlier read: a cancelled Send isn't sent, a newer claim stays", function(w)
	sendScene(w)
	pend(w, "m-0", SEND)
	pend(w, "m-1", SEND)
	discuss(w, "m-0") -- a read of `discuss` that still held m-1
	eq(#w.asks, 1, "m-0 sent")
	-- the host answers m-0 and cancels m-1; another window claims b-1, recorded since
	local all = w.kv.get("discuss")
	all["m-0"], all["m-1"] = nil, nil
	w.kv.set("discuss", all)
	pend(w, "b-1", { block = 41, mount = "41-1-000002", dir = KITE, issue = "n601", pane = 25, cwd = KITE .. "/src", text = "From B" })
	w.files[CLAIMS .. "/b-1"] = ""
	local kv = w.tern.kv
	local real = rawget(kv, "get")
	rawset(kv, "get", function()
		error("EOF while parsing a list at line 1 column 14", 0)
	end)
	discuss(w, "m-1")
	discuss(w, "m-0")
	eq(#w.asks, 1, "nothing sent on a torn read")
	has(w.toasts[#w.toasts].text, "isn't pending", "refused as not pending")
	same(claims(w), { "b-1", "m-0" }, "no claim swept or written")
	-- the read recovers: the cancelled Send stays refused, a new one goes once, the pending claim survives the sweep
	rawset(kv, "get", real)
	discuss(w, "m-1")
	eq(#w.asks, 1, "the cancelled Send refused")
	pend(w, "m-2", SEND)
	discuss(w, "m-2")
	discuss(w, "m-2")
	same(w.asks, { { pane = 21, text = SEND.text }, { pane = 21, text = SEND.text } }, "m-2 sent once")
	same(claims(w), { "b-1", "m-2" }, "b-1 still pending keeps its claim; m-0's spent one swept")
end)
