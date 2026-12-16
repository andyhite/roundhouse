--!strict
-- The roundhouse.loops block's parity with the legacy block's keys and menus (tern/ui/dashboard/main.luau): a card's right-click
-- menu (and its rail entry's), the p and s keys on a card and a project's page, and the ? keys help, with the host
-- (tern/host/dashboard.luau) running the controls. FIXTURES `ctl*` are cases-controls.fixtures.js's real towerView answers.
local fake, FIXTURES = ...
local case, eq, same, yes, has, lacks = fake.case, fake.eq, fake.same, fake.yes, fake.has, fake.lacks

local ALPHA = "/r/alpha"
local A, B = "%2Fr%2Falpha", "%2Fr%2Fbeta"
local CARDS = "shell/body/page/cards/"

-- The host with alpha (running), beta (stopped) and gamma listed, the block (pane 5) on the Overview and the watcher's
-- first answer `fixture`. Returns the block's mount.
local function scene(w: any, fixture: string): any
	w.respond(function(call)
		return if table.find(call.argv, "supervise") then { status = 0, stdout = '{"projects":[]}' } else nil
	end)
	w.kv.set("projects", { { path = ALPHA, slots = 2, run = true }, { path = "/r/beta" }, { path = "/r/gamma" } })
	w.load("host")
	local b = w.open(5)
	w.flush()
	w.say(w.children[1], FIXTURES[fixture])
	return b.mount
end

-- Answers every process still open, so the case may end.
local function settle(w: any)
	for _, c in w.calls do
		if not c.answered then
			w.reply(c, { status = 0 })
		end
	end
	w.flush()
end

-- The `roundhouse --<flag>` runs the host started (the control's own flag).
local function runs(w: any, flag: string): { any }
	return w.callsWith("--" .. flag)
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

local function card(dir: string): string
	return CARDS .. dir
end

-- The rows of the menu a right-click on key opens, as "id" (or "id!" disabled).
local function rows(m: any, key: string): { string }
	m.event(key, "contextmenu")
	local out = {}
	for _, r in m.menus[key].rows do
		table.insert(out, r.id .. (if r.disabled then "!" else ""))
	end
	return out
end

case("card menu: a running project offers Open, its buttons and Slots…; a stopped one Open and Start; the rail entry offers the same", function(w)
	local m = scene(w, "ctl")
	same(rows(m, card(A) .. "/head"), { "open", "pause", "restart", "stop", "slots-open" }, "alpha, from the head")
	m.pick(card(A) .. "/head", "")
	same(rows(m, card(A) .. "/head/top"), { "open", "pause", "restart", "stop", "slots-open" }, "alpha, from its name")
	local labels = {}
	for _, r in m.menus[card(A) .. "/head/top"].rows do
		table.insert(labels, r.label)
	end
	same(labels, { "Open", "Pause", "Restart", "Stop…", "Slots…" }, "labels")
	same(rows(m, "shell/body/rail/" .. A), { "open", "pause", "restart", "stop", "slots-open" }, "alpha's rail entry")
	same(rows(m, card(B) .. "/head"), { "open", "start" }, "beta stopped")
	yes(m.node("shell/body/rail/overview"), "the Overview's entry")
	eq(m.menus["shell/body/rail/overview"], nil, "no menu on the Overview's entry")
end)

case("card menu: each choice does what its button does: runs, strip open, panel open, the page", function(w)
	local m = scene(w, "ctl")
	local head = card(A) .. "/head"
	rows(m, head)
	m.pick(head, "pause")
	eq(#runs(w, "pause"), 1, "Pause ran")
	eq(runs(w, "pause")[1].cwd, ALPHA, "in alpha")
	settle(w)
	rows(m, head)
	m.pick(head, "stop")
	eq(m.node(card(A) .. "/controls/confirm").attrs.role, "alertdialog", "Stop opened its strip")
	eq(m.focused, card(A) .. "/controls/confirm/actions/stop-now", "Stop now focused")
	eq(#runs(w, "pause") + #runs(w, "stop"), 1, "nothing more run")
	m.press("escape")
	rows(m, head)
	m.pick(head, "slots-open")
	yes(m.node(card(A) .. "/controls/slots"), "the Slots panel")
	rows(m, card(B) .. "/head")
	m.pick(card(B) .. "/head", "start")
	yes(m.node(card(B) .. "/controls/start"), "the Start panel")
	rows(m, card(B) .. "/head")
	m.pick(card(B) .. "/head", "open")
	eq(m.node("shell/body/rail/" .. B).attrs["aria-current"], "page", "Open goes to beta's page")
	rows(m, "shell/body/rail/" .. A)
	m.pick("shell/body/rail/" .. A, "restart")
	eq(#runs(w, "now"), 1, "the rail entry's Restart (a stop now) runs too")
	settle(w)
end)

case("card menu: its controls are disabled, saying so, while another runs on the project", function(w)
	local m = scene(w, "ctl")
	m.click(card(A) .. "/head/top")
	m.click("shell/body/page/controls/buttons/pause")
	eq(#runs(w, "pause"), 1, "Pause is running")
	m.click("shell/body/rail/overview")
	local ids = rows(m, card(A) .. "/head")
	same(ids, { "open", "pause!", "restart!", "stop!", "slots-open!" }, "all but Open")
	has(m.menus[card(A) .. "/head"].rows[2].label, "a change is running", "the reason")
	settle(w)
end)

case("p and s: on a card and on a project's page", function(w)
	local m = scene(w, "ctl")
	m.focus(card(A) .. "/head/top")
	yes(m.press("p"), "p on a card")
	eq(#runs(w, "pause"), 1, "Pause ran")
	settle(w)
	m.focus(card(A) .. "/head/top")
	yes(m.press("s"), "s on a card")
	yes(m.node(card(A) .. "/controls/confirm"), "the strip opens in place")
	eq(m.focused, card(A) .. "/controls/confirm/actions/stop-now", "focused")
	m.press("escape")
	m.click(card(A) .. "/head/top")
	m.focus("shell/body/page/controls/buttons/restart")
	m.press("s")
	yes(m.node("shell/body/page/controls/confirm"), "s on the page")
	m.press("escape")
	m.focus("shell/body/page/controls/buttons/restart")
	m.press("p")
	eq(#runs(w, "pause"), 2, "p on the page")
	settle(w)
end)

case("p and s: nothing for a project that offers neither, nor while a control runs", function(w)
	local m = scene(w, "ctl")
	m.focus(card(B) .. "/head/top")
	m.press("p")
	m.press("s")
	eq(#runs(w, "pause") + #runs(w, "stop") + #w.newBlocks, 0, "beta stopped: nothing")
	eq(m.node(card(B) .. "/controls/confirm"), nil, "no strip")
	m.focus(card(A) .. "/head/top")
	m.press("p")
	eq(#runs(w, "pause"), 1, "alpha's Pause runs")
	m.focus(card(A) .. "/head/top")
	m.press("s")
	eq(m.node(card(A) .. "/controls/confirm"), nil, "busy: no strip")
	settle(w)
end)

case("?: opens the keys help from the dock or the key, Esc or ? closes it and gives focus back; the list follows the page and tab", function(w)
	local m = scene(w, "ctl")
	local from = card(A) .. "/head/top"
	m.focus(from)
	yes(m.press("?"), "? taken")
	eq(m.node("shell/keys").attrs.role, "dialog", "a dialog")
	has(textOf(m.node("shell/keys")), "Rail ↑ ↓ Home End Move between entries", "the rail's keys")
	has(textOf(m.node("shell/keys")), "Overview p Pause or Resume", "the Overview's keys")
	lacks(textOf(m.node("shell/keys")), "Tabs", "no tabs on the Overview")
	eq(m.node("shell/dock/help").attrs["aria-expanded"], "true", "the button says so")
	eq(m.focused, "shell/keys/head/close", "focus in the panel")
	yes(m.press("escape"), "Esc taken")
	eq(m.node("shell/keys"), nil, "closed")
	eq(m.focused, from, "focus back where it was")
	m.click("shell/dock/help")
	yes(m.node("shell/keys"), "the dock's ? opens it")
	eq(m.node("shell/dock/help").attrs["aria-label"], "Keys", "labelled")
	m.press("escape")
	-- a project's page: its tabs and the shown tab's keys
	m.click(card(A) .. "/head/top")
	m.focus("shell/body/page/controls/buttons/restart")
	m.press("?")
	has(textOf(m.node("shell/keys")), "Sessions ↑ ↓ Home End Move between sessions", "Sessions' keys")
	has(textOf(m.node("shell/keys")), "Tabs ← →", "the tabs' keys")
	m.press("escape")
	m.click("shell/body/page/tabs/issues")
	m.focus("shell/body/page/controls/buttons/restart")
	m.press("?")
	has(textOf(m.node("shell/keys")), "Issues / Search", "Issues' keys")
	lacks(textOf(m.node("shell/keys")), "Newer or older session", "not Sessions'")
end)
