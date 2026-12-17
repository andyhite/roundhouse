--!strict
-- The Project block's Discuss (tern/ui/project/discuss.luau, its events run by tern/host/project.luau, its Send by
-- tern/window/dojo.luau) on the fake SDK, both halves loaded: the dialog's destination, reference, status, context and
-- question; nothing asked of any agent on open, choice or Cancel, exactly one ask after Send (a double click included);
-- a blank question, a busy, vanished, wrong-project or other conversation sending nothing, the draft kept and the reason
-- shown; Copy reference and Open Dojo with no conversation. FIXTURES: `dojo-*` (test/tern/window/dojo.fixtures.js) and
-- `det-n601` (inspector.fixtures.js). Every name starts with "discuss:".
local fake, FIXTURES = ...
local eq, same, yes, has, lacks = fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local function case(name: string, run: (any) -> ())
	fake.case("discuss: " .. name, run)
end

local KITE = "/r/kite"
local Q = "p/body/browser/body/sheet/issue"
local D = "p/veil/discuss"

-- The host answered with fixture, the window loaded with kite's conversations (more: pane -> state), a Project block on
-- kite in pane 11, n601 inspected and its Discuss pressed. Returns the block.
local function scene(w: any, fixture: string, more: { [number]: string }?): any
	w.respond(function(call)
		if call.argv[3] == "issue" and call.argv[5] == "--json" then
			local name = `det-{call.argv[4]}`
			return if FIXTURES[name] then { stdout = FIXTURES[name] } else { status = 1, stderr = `roundhouse issue: no {name}` }
		end
		return if table.find(call.argv, "supervise") then { status = 0, stdout = '{"projects":[]}' } else nil
	end)
	w.kv.set("projects", { { path = KITE }, { path = "/r/kite-2" }, { path = "/o/kite" } })
	w.load("host")
	w.flush()
	w.say(w.children[1], FIXTURES[fixture])
	w.flush()
	local cwds = { [21] = KITE, [25] = KITE .. "/src" }
	w.agents = {}
	for pane, state in more or {} do
		table.insert(w.agents, { pane = pane, cwd = cwds[pane], state = state, command = "omp" })
		w.paneInfo[pane] = { pane = pane, cwd = cwds[pane] }
	end
	w.load("window")
	w.flush()
	local b = w.open(11, { "open", KITE }, nil, "project")
	w.flush()
	local function find(n: any)
		if n.attrs.role == "treeitem" and string.match(n.key, "[^/]+$") == "n601" then
			b.mount.click(n.key)
			return
		end
		for _, c in n.children do
			find(c)
		end
	end
	find(b.mount.node("p/body/browser/body/main"))
	w.flush()
	b.mount.click(Q .. "/head/nav/discuss")
	return b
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

-- The block's roundhouse:// opens not yet handed on, handed to the window's route as Tern does, then the inbox read.
local handed = 0
local function deliver(w: any)
	local list = {}
	for _, e in w.events do
		if e.open then
			table.insert(list, e)
		end
	end
	for i = handed + 1, #list do
		w.link({ url = list[i].open, pane = list[i].pane }, w.cx)
	end
	handed = #list
	w.advance(1000)
	w.flush()
end

local function opens(w: any, prefix: string): number
	local n = 0
	for _, e in w.events do
		if e.open and string.sub(e.open, 1, #prefix) == prefix then
			n += 1
		end
	end
	return n
end

case("one conversation: the exact destination, reference, status, context and question; zero asks until Send, one after", function(w)
	handed = 0
	local b = scene(w, "dojo-one", { [21] = "idle" })
	local m = b.mount
	yes(m.node(D), "the dialog is open")
	eq(m.focused, D .. "/field", "the question has focus")
	eq(m.node(D .. "/ref").text, "kite#n601", "the qualified reference")
	has(m.node(D .. "/what").text, "Restore windows after a crash without reopening the last active window twice · Blocked · Question", "title and status")
	eq(m.node(D .. "/to").text, "To omp in kite · idle · pane 21", "the exact destination")
	eq(m.node(D .. "/context").text, "Let's discuss kite#n601: Restore windows after a crash without reopening the last active window twice\nStatus: Blocked · Question\n"
		.. "Why: Which window wins?\nRead the current issue with: kata show kite#n601", "the concise context, pointing at kata, no thread")
	eq(m.node(D .. "/actions/go").attrs.disabled, "true", "nothing to send yet")
	m.type(D .. "/field", "Which launch path should own the restore?")
	eq(m.node(D .. "/actions/go").attrs.disabled, nil, "Send now")
	m.click(D .. "/actions/go")
	m.event(D .. "/actions/go", "click") -- a double click: the second lands on the button now disabled
	eq(opens(w, "roundhouse://discuss/"), 1, "one Send handed to the window")
	eq(textOf(m, D .. "/actions/go"), "Sending…", "says so")
	deliver(w)
	eq(#w.asks, 1, "one ask")
	eq(w.asks[1].pane, 21, "to that conversation")
	eq(w.asks[1].text, "Let's discuss kite#n601: Restore windows after a crash without reopening the last active window twice\nStatus: Blocked · Question\n"
		.. "Why: Which window wins?\nRead the current issue with: kata show kite#n601\n\nWhich launch path should own the restore?", "the context, then the question")
	eq(m.node(D), nil, "sent: the dialog closed")
	eq(w.toasts[#w.toasts].text, "Sent to omp in kite", "says where it went")
	-- opened again: the draft went
	m.click(Q .. "/head/nav/discuss")
	eq(m.node(D .. "/field").value or "", "", "a fresh question")
	m.click(D .. "/actions/cancel")
	eq(m.node(D), nil, "Cancel closed it")
	eq(#w.asks, 1, "still one ask")
end)

case("several: a choice you must make; choosing, Cancel and Escape send nothing; a chosen one gone is never swapped", function(w)
	handed = 0
	local b = scene(w, "dojo-two", { [21] = "idle", [25] = "idle" })
	local m = b.mount
	has(textOf(m, D .. "/to-h"), "2 conversations are open in r/kite's checkout: choose one", "says to choose")
	same({ textOf(m, D .. "/to/21"), textOf(m, D .. "/to/25") }, { "omp in kite /r/kite · idle · pane 21", "omp in src /r/kite/src · idle · pane 25" }, "each its folder, state and pane")
	m.type(D .. "/field", "Is this ready?")
	eq(m.node(D .. "/actions/go").attrs.disabled, "true", "no destination chosen yet")
	eq(m.node(D .. "/why").text, "Choose a conversation", "says why")
	m.click(D .. "/to/25")
	eq(m.node(D .. "/to/25").attrs["aria-checked"], "true", "chosen")
	m.click(D .. "/actions/cancel")
	m.click(Q .. "/head/nav/discuss")
	eq(m.node(D .. "/field").value, "Is this ready?", "the draft kept through Cancel")
	m.focus(D)
	m.press("escape")
	eq(m.node(D), nil, "Escape closed it")
	eq(#w.asks, 0, "nothing asked")
	eq(opens(w, "roundhouse://discuss/"), 0, "nothing handed on")
	-- 25 closes: kite has 21 alone, and the choice isn't moved to it
	m.click(Q .. "/head/nav/discuss")
	w.say(w.children[1], FIXTURES["dojo-one"])
	w.flush()
	eq(m.node(D .. "/actions/go").attrs.disabled, "true", "not sent to another")
	has(m.node(D .. "/why").text, "gone: choose another", "says so")
	eq(m.node(D .. "/field").value, "Is this ready?", "the draft kept")
	m.click(D .. "/to/21")
	eq(m.node(D .. "/actions/go").attrs.disabled, nil, "a new choice can send")
end)

case("refusals send nothing and keep the draft: blank, busy, vanished, another project's, and the window's own word", function(w)
	handed = 0
	local b = scene(w, "dojo-busy", { [21] = "working" })
	local m = b.mount
	m.type(D .. "/field", "   ")
	eq(m.node(D .. "/actions/go").attrs.disabled, "true", "a blank question can't go")
	m.type(D .. "/field", "Ready?")
	eq(m.node(D .. "/actions/go").attrs.disabled, "true", "a working conversation can't take it")
	has(m.node(D .. "/why").text, "working: send once its turn ends", "says why")
	-- sent anyway: the host refuses, the dialog says why
	local function sendRaw(dir: string, pane: number, text: string)
		b.event({ ev = "discuss", value = `{m.model.mount}\n{dir}\n{m.model.rev}\n{dir}\nn601\n77\n{pane}\n{text}` })
		w.flush()
	end
	sendRaw(KITE, 21, "Ready?")
	has(m.node(D .. "/error").text, "that conversation is busy", "busy, refused by the host")
	sendRaw(KITE, 21, "  ")
	has(m.node(D .. "/error").text, "the message is blank", "blank, refused by the host")
	sendRaw(KITE, 26, "Ready?")
	has(m.node(D .. "/error").text, "no longer one of this project's", "kite-2's conversation, for kite")
	sendRaw("/r/kite-2", 26, "Ready?")
	has(w.toasts[#w.toasts].text, "that was for kite-2", "another project's send refused")
	has(m.node(D .. "/error").text, "that was for another project", "and said in the dialog")
	-- 21 goes idle: Send goes to the window, where it's working again by then
	w.say(w.children[1], FIXTURES["dojo-one"])
	w.flush()
	m.click(D .. "/actions/go")
	w.agents[1].state = "working"
	deliver(w)
	has(m.node(D .. "/error").text, "is working", "the window's own check, said in the dialog")
	eq(m.node(D .. "/field").value, "Ready?", "the draft kept")
	-- and gone altogether
	w.say(w.children[1], FIXTURES["dojo-none"])
	w.flush()
	has(m.node(D .. "/none/text").text, "No omp conversation is open in r/kite's checkout", "no conversation now")
	eq(m.node(D .. "/actions/go").attrs.disabled, "true", "nothing to send it to")
	eq(m.node(D .. "/field").value, "Ready?", "the draft still kept")
	eq(#w.asks, 0, "nothing ever asked")
end)

case("a stale listing: the conversation now in an unverified /private/… folder gets nothing, the window says why, the draft kept", function(w)
	handed = 0
	local b = scene(w, "dojo-one", { [21] = "idle" })
	local m = b.mount
	m.type(D .. "/field", "Ready?")
	w.agents[1].cwd = "/private" .. KITE -- the tower still lists /r/kite and verified no other spelling
	m.click(D .. "/actions/go")
	deliver(w)
	has(m.node(D .. "/error").text, "no longer one of this project's", "the window's refusal, said in the dialog")
	eq(m.node(D .. "/field").value, "Ready?", "the draft kept")
	eq(#w.asks, 0, "nothing asked")
end)

case("no conversation: Copy reference copies the qualified id, Open Dojo opens the project's Dojo, nothing is sent", function(w)
	handed = 0
	local b = scene(w, "dojo-none")
	local m = b.mount
	lacks(textOf(m, D), "pane", "no destination drawn")
	m.click(D .. "/actions/copy")
	same(w.copies[#w.copies], { pane = 11, text = "kite#n601" }, "the qualified reference copied")
	eq(w.toasts[#w.toasts].text, "Copied kite#n601", "says so")
	m.click(D .. "/none/dojo")
	eq(opens(w, "roundhouse://dojo/%2Fr%2Fkite"), 1, "the project's Dojo asked for")
	deliver(w)
	eq(#w.tabsMade, 1, "a new Dojo tab")
	eq(w.tabsMade[1][2].launch.args[2], KITE, "on kite, beside its Project block")
	eq(#w.asks, 0, "nothing sent")
end)

case("Cancel gives focus back to Discuss when it's drawn, and closes cleanly when the issue's sheet went meanwhile", function(w)
	handed = 0
	local b = scene(w, "dojo-one", { [21] = "idle" })
	local m = b.mount
	m.click(D .. "/actions/cancel")
	eq(m.focused, Q .. "/head/nav/discuss", "back on the Discuss that opened it")
	-- opened again, then the sheet behind it goes (Back): the button that opened it isn't drawn any more
	m.click(Q .. "/head/nav/discuss")
	m.click(Q .. "/head/nav/back")
	eq(m.node(Q), nil, "the sheet went")
	yes(m.node(D), "the dialog still open")
	m.click(D .. "/actions/cancel")
	eq(m.node(D), nil, "Cancel closed it")
	yes(m.node("p/body/browser/body/main"), "the block still drawn")
	eq(#w.asks, 0, "nothing asked")
end)

case("Send's link carries only an id; expired, cancelled, replayed (a window reload too) or closed-block Sends ask nothing", function(w)
	handed = 0
	local b = scene(w, "dojo-one", { [21] = "idle" })
	local m = b.mount
	local function last(): string
		local u = ""
		for _, e in w.events do
			if e.open then
				u = e.open
			end
		end
		return u
	end
	m.type(D .. "/field", "Secret plan?")
	m.click(D .. "/actions/go")
	local url = last()
	yes(string.match(url, "^roundhouse://discuss/[%w%-]+$"), "an id alone")
	lacks(url, "Secret", "no message text in the link")
	-- expired: no word for DISCUSS_MS, then the link arrives late
	w.advance(16000)
	w.flush()
	has(m.node(D .. "/error").text, "No word from Tern's window", "expired, said")
	deliver(w)
	eq(#w.asks, 0, "an expired Send asks nothing")
	has(w.toasts[#w.toasts].text, "isn't pending", "the window says why")
	eq(m.node(D .. "/field").value, "Secret plan?", "the draft kept")
	-- cancelled while it waits for the window
	m.click(D .. "/actions/go")
	eq(textOf(m, D .. "/actions/go"), "Sending…", "on its way")
	m.click(D .. "/actions/cancel")
	eq(m.node(D), nil, "Cancel closed it")
	deliver(w)
	eq(#w.asks, 0, "a cancelled Send asks nothing")
	m.click(Q .. "/head/nav/discuss")
	has(m.node(D .. "/error").text, "Cancelled", "says so")
	eq(m.node(D .. "/field").value, "Secret plan?", "the draft kept")
	-- sent once; the same link again after the window reloads asks nothing
	m.click(D .. "/actions/go")
	local sent = last()
	deliver(w)
	eq(#w.asks, 1, "sent once")
	eq(w.asks[1].text, "Let's discuss kite#n601: Restore windows after a crash without reopening the last active window twice\nStatus: Blocked · Question\n"
		.. "Why: Which window wins?\nRead the current issue with: kata show kite#n601\n\nSecret plan?", "the exact message pressed")
	w.load("window")
	w.flush()
	w.link({ url = sent, pane = 11 }, w.cx)
	eq(#w.asks, 1, "the replay asked nothing")
	-- a Send whose Project view closes before the window takes it: withdrawn
	m.click(Q .. "/head/nav/discuss")
	m.type(D .. "/field", "Another?")
	m.click(D .. "/actions/go")
	yes(w.kv.get("discuss") ~= nil, "pending")
	w.close(11)
	eq(w.kv.get("discuss"), nil, "withdrawn on close")
	deliver(w)
	eq(#w.asks, 1, "still the one ask")
end)
