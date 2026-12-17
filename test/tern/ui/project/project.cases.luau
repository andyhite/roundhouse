--!strict
-- The `roundhouse.project` block (tern/host/project.luau) and its `project` UI entry (tern/ui/project/main.luau) on the fake
-- SDK: a stopped project's issues read and drawn with nothing started; several Project panes, two on one checkout and one
-- on another, each with its own draft, filter and selection through refreshes, a close during a read and a reload; the
-- events the host refuses (another mount, another project, a replaced model) and why; a project no longer listed. The
-- `loops` block, when open, keeps its own selection. FIXTURES `proj*` are real towerView answers
-- (test/tern/ui/project/project.fixtures.js). Every name starts with "project:".
local fake, FIXTURES = ...
local eq, same, yes, has, lacks = fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local encode = fake.jsonEncode
local function case(name: string, run: (any) -> ())
	fake.case("project: " .. name, run)
end

local KITE, KITE2 = "/r/kite", "/r/kite-2"
local TOOL = "/plugin/bin/roundhouse"
local ISS = "p/body/issues"
local LIST = ISS .. "/body/list"
local DETAIL = ISS .. "/body/sheet/issue"
local FILTER = ISS .. "/head/q"
local FIELD = DETAIL .. "/compose/field"

local function detail(id: string, title: string): string
	return encode({ id = id, title = title, status = "ready", priority = 2, labels = {}, created = "2026-11-01T10:00:00Z", updated = "2026-12-01T10:00:00Z",
		blockedBy = {}, blocks = {}, children = {}, attachments = {}, body = `The body of {id}.`, comments = {} })
end

-- The host with kite and kite-2 listed and the watcher's first answer proj. Reads of `roundhouse issue <id> --json` in a
-- folder are answered at once, unless held names the folder: those wait for the case's own w.reply.
local function scene(w: any, held: string?)
	w.respond(function(call)
		if call.argv[3] == "issue" and call.argv[5] == "--json" and call.cwd ~= held then
			return { stdout = detail(call.argv[4], `{call.cwd} {call.argv[4]}`) }
		elseif call.argv[3] == "issue" and call.argv[5] == "comment" then
			return { stdout = "" }
		end
		return if table.find(call.argv, "supervise") then { status = 0, stdout = '{"projects":[]}' } else nil
	end)
	w.kv.set("projects", { { path = KITE }, { path = KITE2 } })
	w.load("host")
	w.flush()
	w.say(w.children[1], FIXTURES.proj)
	w.flush()
end

local function project(w: any, pane: number, dir: string, saved: any?): any
	local b = w.open(pane, { "open", dir }, saved, "project")
	w.flush()
	return b
end

local function answer(w: any, fixture: string)
	w.say(w.children[1], FIXTURES[fixture])
	w.flush()
end

-- The tool's runs, each its arguments after `bun <tool>` and the folder it ran in.
local function runs(w: any): { string }
	local out = {}
	for _, c in w.calls do
		if c.argv[1] == "bun" and c.argv[2] == TOOL then
			table.insert(out, `{c.cwd}: {table.concat(c.argv, " ", 3)}`)
		end
	end
	return out
end

local function rows(m: any): { string }
	local out = {}
	for _, c in m.node(LIST).children do
		if c.attrs.role == "treeitem" then
			table.insert(out, string.match(c.key, "[^/]+$") :: string)
		end
	end
	return out
end

local function toasts(w: any): { string }
	local out = {}
	for _, t in w.toasts do
		table.insert(out, `{t.text}` .. (if t.sub then ` | {t.sub}` else ""))
	end
	return out
end

case("a Project pane on a stopped loop draws its project, the issue tree and counts, and selecting an issue only reads it", function(w)
	scene(w)
	local b = project(w, 11, KITE)
	local m = b.mount
	eq(m.model.state, "live", "answered")
	eq(w.blockDefs.project.title(b.state), "Roundhouse · kite", "its title")
	has(m.text(), "kite", "its name")
	has(m.text(), "stopped", "the loop's state, stopped")
	same(rows(m), { "e1", "k1", "k2", "k3" }, "the tree: the epic over its children, then k3; closed hidden")
	has(m.node("p/foot").text .. m.text(), "4 open", "the open count")
	has(m.text(), "1 closed in 3d", "the closed count")
	m.click(LIST .. "/k2")
	w.flush()
	has(m.text(), "The body of k2.", "its detail")
	same(runs(w), { "/r/kite: issue k2 --json" }, "one read in its folder; nothing started")
end)

case("two panes on one checkout and one on another keep their own draft, filter and selection through refreshes, a close mid-read and a reload", function(w)
	scene(w, KITE2)
	local dash = w.open(5) -- the `loops` block too: it shares the answer, not the selection
	w.flush()
	local a, bb, c = project(w, 11, KITE), project(w, 12, KITE), project(w, 13, KITE2)
	local A, B, C = a.mount, bb.mount, c.mount
	yes(A.model.mount ~= B.model.mount, "each pane its own mount")
	-- A: k1 selected, a draft typed under it
	A.click(LIST .. "/k1")
	w.flush()
	A.type(FIELD, "Draft in A")
	-- B: filtered to the split issue, which it selects
	B.type(FILTER, "split")
	same(rows(B), { "e1", "k2" }, "B's filter keeps k2 and its parent")
	B.click(LIST .. "/k2")
	w.flush()
	same(rows(A), { "e1", "k1", "k2", "k3" }, "A's tree isn't filtered")
	eq(A.node(FILTER).value or "", "", "A's filter is its own")
	eq(B.node(FIELD).value or "", "", "B's field has no draft")
	-- C: kite-2's own k1, its read held
	C.click(LIST .. "/k1")
	w.flush()
	local read = nil
	for _, call in w.calls do
		if call.cwd == KITE2 and not call.answered then
			read = call
		end
	end
	yes(read, "C's read of kite-2's k1 is on its way")
	-- C closes during a refresh, its read still out
	local renders = c.renders
	w.close(13)
	answer(w, "proj-moved")
	eq(c.renders, renders, "C draws nothing after it closed")
	w.reply(read, { stdout = detail("k1", "late") })
	w.flush()
	eq(c.renders, renders, "nor when its read comes in")
	-- A and B through the refresh
	eq(A.node(FIELD).value, "Draft in A", "A's draft stays")
	eq(A.model.issues.detail.issue, "k1", "A's selection")
	eq(B.model.issues.detail.issue, "k2", "B's selection")
	same(rows(B), { "e1", "k2" }, "B's filter stays")
	eq(dash.mount.model.issues, nil, "the loops block shows no issue page: it went nowhere")
	-- a reload: a fresh host VM, each pane from its own save
	local savedA, savedB = a.saved, bb.saved
	local w2 = fake.world(fake.sources)
	scene(w2)
	local A2, B2 = project(w2, 11, KITE, savedA).mount, project(w2, 12, KITE, savedB).mount
	yes(A2.model.mount ~= A.model.mount, "a new mount after the reload")
	eq(A2.node(FIELD).value, "Draft in A", "A's draft back")
	eq(A2.model.issues.detail.issue, "k1", "A's selection back")
	same(rows(A2), { "e1", "k1", "k2", "k3" }, "A unfiltered")
	eq(B2.node(FILTER).value, "split", "B's filter back")
	same(rows(B2), { "e1", "k2" }, "B's rows")
	eq(B2.model.issues.detail.issue, "k2", "B's selection back")
	eq(B2.node(FIELD).value or "", "", "and no draft of A's")
	w2.finish()
end)

case("an event from another mount, for another project or from a replaced model runs nothing and says why; the current one runs", function(w)
	scene(w)
	local b = project(w, 11, KITE)
	local m = b.mount
	m.click(LIST .. "/k1")
	w.flush()
	local mount, rev = m.model.mount, m.model.rev
	local function comment(env: string, inner: string?)
		b.event({ ev = "comment", value = `{env}\n{inner or KITE}\nk1\n1\nHello` })
	end
	local function posts(): number
		local n = 0
		for _, r in runs(w) do
			n += if string.find(r, "comment", 1, true) then 1 else 0
		end
		return n
	end
	comment(`other-mount\n{KITE}\n{rev}`)
	comment(`{mount}\n{KITE2}\n{rev}`, KITE2)
	comment(`{mount}\n{KITE}\n{rev}`, KITE2)
	answer(w, "proj-moved") -- k2 updated: a new model
	yes(m.model.rev > rev, "the model moved on")
	comment(`{mount}\n{KITE}\n{rev}`)
	eq(posts(), 0, "nothing posted")
	same(toasts(w), {
		"Nothing done: that came from another Project view | Roundhouse acts only on what this pane shows now",
		"Nothing done: that was for kite-2 | This pane shows kite",
		"Nothing done: that was for another project | This pane shows kite",
		"Nothing done: that changed before your click | This pane shows what Roundhouse lists now",
	}, "each refusal says why")
	comment(`{mount}\n{KITE}\n{m.model.rev}`)
	eq(posts(), 1, "the current one posts")
	same(runs(w)[#runs(w)], "/r/kite: issue k1 comment -m Hello", "in its folder")
end)

case("a pane whose project is no longer listed offers the listed ones, and a choice shows it", function(w)
	scene(w)
	local b = project(w, 11, KITE2)
	answer(w, "proj-one")
	local m = b.mount
	has(m.text(), "/r/kite-2 is no longer a listed Roundhouse project.", "says so")
	eq(m.model.issues, nil, "no issues")
	m.click("p/body/choose/" .. fake.kitPart(KITE))
	eq(b.state.dir, KITE, "it shows kite now")
	same(rows(m), { "e1", "k1", "k2", "k3" }, "kite's tree")
	eq(b.saved.dir, KITE, "kept for a reload")
end)
