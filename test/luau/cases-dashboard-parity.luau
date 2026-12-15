--!strict
-- The dashboard preview's parity with the legacy roundhouse.loops block (sidebar/dashboard.luau): a card's right-click
-- menu (and its rail entry's), the p and s keys on a card and a project's page, and the ? keys help. FIXTURES `ctl*` are
-- cases-controls.fixtures.js's real towerView answers.
local fake, FIXTURES = ...
local case, eq, same, yes, has, lacks = fake.case, fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local decode, encode = fake.jsonDecode, fake.jsonEncode

local SIDEBAR = "roundhouse-sidebar"
local FILE = "/state/plugin-data/roundhouse/shell.json"
local DASH = "roundhouse-dashboard"
local ALPHA = "/r/alpha"
local A, B = "%2Fr%2Falpha", "%2Fr%2Fbeta"
local CARDS = "shell/body/page/cards/"

local function write(w: any, fixture: string, work: any?)
	w.files[FILE] = encode({ at = fake.EPOCH + w.now // 1000, shell = decode(FIXTURES[fixture]).shell, work = work or { busy = {}, failed = {}, slots = {} } })
end

local function scene(w: any, fixture: string, work: any?): any
	write(w, fixture, work)
	w.panes = { 5 }
	w.env.ROUNDHOUSE_PREVIEW = "1"
	w.kv.set("indicator", false)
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

local function handed(w: any): { any }
	local out = {}
	for _, e in w.events do
		if e.ev.act == "shell" then
			table.insert(out, decode(e.ev.value))
		end
	end
	return out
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
	eq(m.menus["shell/body/rail/overview"], nil, "no menu on the Overview's entry")
end, SIDEBAR)

case("card menu: each choice does what its button does: handed, strip open, panel open, the page", function(w)
	local m = scene(w, "ctl")
	local head = card(A) .. "/head"
	rows(m, head)
	m.pick(head, "pause")
	same(handed(w), { { kind = "ctl", dir = ALPHA, act = "pause" } }, "Pause handed")
	write(w, "ctl")
	w.advance(10000)
	rows(m, head)
	m.pick(head, "stop")
	eq(m.node(card(A) .. "/controls/confirm").attrs.role, "alertdialog", "Stop opened its strip")
	eq(m.focused, card(A) .. "/controls/confirm/actions/stop-now", "Stop now focused")
	eq(#handed(w), 1, "nothing more sent")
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
	eq(handed(w)[#handed(w)].act, "restart", "the rail entry's choice is handed too")
end, SIDEBAR)

case("card menu: its controls are disabled, saying so, while another runs on the project", function(w)
	local m = scene(w, "ctl", { busy = { [ALPHA] = "pause" }, failed = {}, slots = {} })
	local ids = rows(m, card(A) .. "/head")
	same(ids, { "open", "pause!", "restart!", "stop!", "slots-open!" }, "all but Open")
	has(m.menus[card(A) .. "/head"].rows[2].label, "a change is running", "the reason")
end, SIDEBAR)

case("p and s: on a card and on a project's page", function(w)
	local m = scene(w, "ctl")
	m.focus(card(A) .. "/head/top")
	yes(m.press("p"), "p on a card")
	same(handed(w), { { kind = "ctl", dir = ALPHA, act = "pause" } }, "Pause handed")
	write(w, "ctl")
	w.advance(10000)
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
	eq(handed(w)[#handed(w)].act, "pause", "p on the page")
end, SIDEBAR)

case("p and s: nothing for a project that offers neither, nor while a control runs", function(w)
	local m = scene(w, "ctl")
	m.focus(card(B) .. "/head/top")
	m.press("p")
	m.press("s")
	eq(#handed(w) + #w.newBlocks, 0, "beta stopped: nothing")
	eq(m.node(card(B) .. "/controls/confirm"), nil, "no strip")
	write(w, "ctl", { busy = { [ALPHA] = "pause" }, failed = {}, slots = {} })
	w.advance(2000)
	m.focus(card(A) .. "/head/top")
	m.press("s")
	eq(m.node(card(A) .. "/controls/confirm"), nil, "busy: no strip")
end, SIDEBAR)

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
end, SIDEBAR)
