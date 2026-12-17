--!strict
-- What the dashboard block does with an open of a Needs you request, an issue or a project (tern/host/dashboard.luau's
-- openDash and goTo, project.luau's go): the Project block opened beside through roundhouse://project/<dir>[/issue/<id> |
-- /need/<row id>] (each part percent-encoded; the window claims it), the one already showing that project given the go
-- and shown instead, and a target gone since the model was drawn said so. FIXTURES `loops-running` (alpha with the request
-- "ask /r/alpha#h1" and its session) and `find-two` (alpha's and beta's issues) are real towerView answers. Every name
-- starts with "open:".
local fake, FIXTURES = ...
local eq, same, yes = fake.eq, fake.same, fake.yes
local function case(name: string, run: (any) -> ())
	fake.case("open: " .. name, run)
end

local ALPHA, BETA = "/r/alpha", "/r/beta"
local NEED = "ask /r/alpha#h1"
local NEED_URL = "roundhouse://project/%2Fr%2Falpha/need/ask%20%2Fr%2Falpha%23h1"

-- The host and window halves with alpha and beta listed, block 5 answered with fixture.
local function scene(w: any, fixture: string): any
	w.respond(function(call)
		if call.argv[3] == "issue" then
			return { status = 1, stderr = "no detail here" }
		end
		return if table.find(call.argv, "--dry-run") then { status = 1, stdout = '{"error":"no preview here"}' } else nil
	end)
	w.kv.set("projects", { { path = ALPHA }, { path = BETA } })
	w.load("host")
	local b = w.open(5)
	w.flush()
	w.say(w.children[1], FIXTURES[fixture])
	w.load("window")
	w.flush()
	return b
end

local function urls(w: any, from: number): { string }
	local out = {}
	for i = from + 1, #w.events do
		if w.events[i].open then
			table.insert(out, w.events[i].open)
		end
	end
	return out
end

-- An open as the UI sends it, on the model it last drew.
local function open(b: any, kind: string, value: string)
	b.event({ ev = "open", value = `{b.mount.model.rev}\n{kind}\n{value}` })
end

case("a click on a Needs you request asks the window for the project's block on that request; the window opens it beside the pane, which follows it", function(w)
	local b = scene(w, "loops-running")
	local n = #w.events
	open(b, "need", NEED)
	same(urls(w, n), { NEED_URL }, "the link")
	same(w.link({ url = NEED_URL, pane = 5 }, w.cx), { handled = true }, "the window claims it")
	local nb = w.newBlocks[#w.newBlocks]
	same({ nb.kind, nb.args, nb.opts.target, nb.opts.focus }, { "roundhouse.project", { "open", ALPHA, "need", NEED }, 5, true }, "a Project block beside pane 5, shown: the press asked to see it")
	local pb = w.open(6, nb.args, nil, "project")
	w.flush()
	local go = pb.mount.model.go
	same({ go.seq, go.tab, go.need, go.issue }, { 1, "needs", NEED, nil }, "its go")
end)

case("a second click on the same project reuses its open block: it gets the go and the focus, no block is asked for", function(w)
	local b = scene(w, "loops-running")
	local pb = w.open(6, { "open", ALPHA }, nil, "project")
	w.flush()
	eq(pb.mount.model.go, nil, "no go for a plain open")
	local n = #w.events
	open(b, "need", NEED)
	same(urls(w, n), { "roundhouse://focus/6" }, "the open block shown, no project link")
	local go = pb.mount.model.go
	same({ go.seq, go.tab, go.need }, { 1, "needs", NEED }, "and handed the go")
	open(b, "need", NEED)
	eq(pb.mount.model.go.seq, 2, "each click its own go")
	same({ #urls(w, n), #w.newBlocks }, { 2, 0 }, "still no block")
end)

case("an issue entry point lands in the Project block on that issue: its go, its detail read; with the block open, it's reused", function(w)
	local b = scene(w, "find-two")
	local n = #w.events
	b.event({ ev = "action", act = "issue", value = '{"path":"/r/alpha/src","id":"top"}' })
	same(urls(w, n), { "roundhouse://project/%2Fr%2Falpha/issue/top" }, "the link")
	local nb = { kind = "", args = {} }
	w.link({ url = urls(w, n)[1], pane = 5 }, w.cx)
	nb = w.newBlocks[#w.newBlocks]
	same(nb.args, { "open", ALPHA, "issue", "top" }, "its args")
	local pb = w.open(6, nb.args, nil, "project")
	w.flush()
	local go = pb.mount.model.go
	same({ go.tab, go.issue }, { "issues", "top" }, "its go")
	local read = false
	for _, c in w.calls do
		read = read or (c.cwd == ALPHA and c.argv[3] == "issue" and c.argv[4] == "top")
	end
	yes(read, "its detail read")
	b.event({ ev = "action", act = "issue", value = '{"path":"/r/alpha","id":"low"}' })
	eq(#w.newBlocks, 1, "no second block")
	same({ pb.mount.model.go.issue, pb.mount.model.go.seq }, { "low", 2 }, "the open one retargeted")
end)

case("a project gone between the menu and the click says so and opens nothing; so does an issue or a request gone", function(w)
	local b = scene(w, "find-two")
	w.say(w.children[1], FIXTURES["find-none"])
	local n = #w.events
	open(b, "project", BETA)
	open(b, "need", NEED)
	open(b, "issue", `{BETA}\ntop`)
	same({ #urls(w, n), #w.newBlocks }, { 0, 0 }, "nothing opened")
	eq(#w.toasts, 3, "each said")
	eq(w.toasts[1].text, "That project is no longer listed", "the project")
	eq(w.toasts[2].text, "That item is no longer listed", "the request")
	eq(w.toasts[3].text, "That project is no longer listed", "the issue's project")
end)

case("Open Project opens the project's block, a session item goes to the dashboard's own go", function(w)
	local b = scene(w, "loops-running")
	local n = #w.events
	open(b, "project", ALPHA)
	same(urls(w, n), { "roundhouse://project/%2Fr%2Falpha" }, "the project's block")
	open(b, "item", "run r1")
	same(#urls(w, n), 1, "a session opens no block")
	local go = b.mount.model.go
	same({ go.entry, go.tab, go.sel }, { ALPHA, "sessions", "run r1" }, "its details in the dashboard")
end)
