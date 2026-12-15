--!strict
-- The dashboard preview's parity rows (sidebar/sessions.luau, needs.luau, forms.luau) on the fake SDK: a Sessions card's and a
-- Needs you row's right-click menu (what each offers per row kind; each choice sends what its button sends, the guarded ones
-- only opening their in-place confirmation; a removed row's menu sends nothing), ⌥←/⌥→ on the Needs divider (a step, clamped
-- as a drag is, kept), and the Settings page's filter (matches, none, Esc, polls, page changes, drafts of hidden rows).
-- FIXTURES `ses`, `need` and `form`/`view` are real towerView answers (the cases-dashboard-*.fixtures.js files).
local fake, FIXTURES = ...
local case, eq, same, yes, has = fake.case, fake.eq, fake.same, fake.yes, fake.has
local decode, encode = fake.jsonDecode, fake.jsonEncode

local SIDEBAR = "roundhouse-sidebar"
local DATA = "/state/plugin-data/roundhouse/"
local DASH = "roundhouse-dashboard"
local ALPHA = "/r/alpha"
local TOOL = "/roundhouse/bin/roundhouse"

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

local function labels(menu: any): { string }
	local out = {}
	for _, r in menu.rows do
		table.insert(out, r.label)
	end
	return out
end

-- ---- Sessions cards

local SES = "shell/body/page/tab/sessions"
local LIST = SES .. "/body/list"
local DETAIL = SES .. "/body/sheet/session"

local function sesScene(w: any): any
	local a = decode(FIXTURES.ses)
	w.files[DATA .. "shell.json"] = encode({ at = fake.EPOCH + w.now // 1000, shell = a.shell })
	for key, f in a.files do
		w.files[`{DATA}sessions-{key}.json`] = encode(f)
	end
	w.paths[TOOL] = {}
	w.env.ROUNDHOUSE_PREVIEW = "1"
	w.kv.set("indicator", false)
	w.kv.set("dashboard", { entry = ALPHA, tab = "sessions", rail = 2400 })
	w.load("window")
	w.flush()
	w.commands.dashboard.run(w.cx)
	return w.mounts[DASH]
end

local function run(id: string): string
	return `{LIST}/running/{id}`
end
local function fin(id: string): string
	return `{LIST}/recent/{id}`
end

case("a session card's menu offers what its inspector offers for that row: a running one Inspect, Show tab and Stop session…, a finished one Inspect and Evidence when it has a folder", function(w)
	local m = sesScene(w)
	m.event(run("run r2"), "contextmenu")
	eq(m.node(run("run r2")).attrs["aria-selected"], "true", "the right-click selects it")
	same(labels(m.menus[run("run r2")]), { "Inspect", "Show tab", "Stop session…" }, "a running one with a tab (no evidence folder)")
	m.pick(run("run r2"), "")
	m.event(fin("done f1"), "contextmenu")
	same(labels(m.menus[fin("done f1")]), { "Inspect", "Evidence" }, "a finished one with an evidence folder")
	m.pick(fin("done f1"), "")
	m.event(fin("done f0"), "contextmenu")
	same(labels(m.menus[fin("done f0")]), { "Inspect" }, "a finished one with neither")
	m.pick(fin("done f0"), "")
	m.event(run("run r3"), "contextmenu")
	same(labels(m.menus[run("run r3")]), { "Inspect" }, "a blocked run has no tab to show or stop")
	eq(#w.calls, 0, "choosing nothing runs nothing")
end, SIDEBAR)

case("a session card's choices run the inspector's own: Inspect opens it, Show tab and Evidence send the events its buttons send, Stop session… asks in place and stops nothing until its Stop session", function(w)
	w.tabOf[12] = 3
	w.respond(function(call)
		return if call.argv[1] == "open" or call.argv[2] == "close" then { status = 0 } else nil
	end)
	local m = sesScene(w)
	m.event(fin("done f1"), "contextmenu")
	m.pick(fin("done f1"), "inspect")
	eq(m.node(SES).attrs["data-open"], "true", "Inspect opens it")
	eq(m.focused, SES .. "/body/sheet", "focus in it")
	m.event(fin("done f1"), "contextmenu")
	m.pick(fin("done f1"), "evidence")
	w.flush()
	same(w.callsWith("open")[1].argv, { "open", "/r/alpha/.worktrees/z1/.evidence/z1" }, "its evidence folder opened")
	m.event(run("run r2"), "contextmenu")
	m.pick(run("run r2"), "stop")
	has(textOf(m.node(DETAIL .. "/confirm")), "Stop a2's session? Closes its tab, ending its agent", "it asks in the inspector")
	eq(m.focused, DETAIL .. "/confirm/actions/ok", "its Stop session focused")
	eq(#w.callsWith("close"), 0, "nothing stopped by the menu")
	m.click(DETAIL .. "/confirm/actions/ok")
	same(w.callsWith("close")[1].argv, { "tern", "close", "12" }, "only the strip stops it")
	w.advance(2000)
	m.event(run("run r2"), "contextmenu")
	same(labels(m.menus[run("run r2")]), { "Inspect", "Show tab" }, "no second Stop while one is on its way")
	m.pick(run("run r2"), "show-tab")
	eq(w.focused, 12, "Show tab: its tab")
end, SIDEBAR)

case("a session card's menu for a row that left the list sends nothing", function(w)
	local m = sesScene(w)
	m.event(run("run r1"), "contextmenu")
	local gone = run("run r1")
	w.files[DATA .. "shell.json"] = encode({ at = fake.EPOCH + w.now // 1000, shell = decode(FIXTURES.ses).shell })
	local a = decode(FIXTURES["ses-ended"])
	for key, f in a.files do
		w.files[`{DATA}sessions-{key}.json`] = encode(f)
	end
	w.advance(2000)
	eq(m.node(gone), nil, "its card is gone")
	local ok = pcall(m.pick, gone, "evidence")
	yes(not ok, "the answer finds nothing to run")
	eq(#w.calls, 0, "nothing ran")
	eq(#w.events, 0, "nothing sent")
end, SIDEBAR)

-- ---- Needs you rows

local ALL = "shell/body/page/inbox"
local Q1, P1, A1, S1, R7, O5 = "ask /r/alpha#q1", "ask /r/alpha#p1", "ask /r/alpha#a1", "ask /r/alpha#s1", "run r7", "run o5"

local function part(s: string): string
	return (string.gsub(s, "/", "%%2F"))
end

local function needRow(id: string): string
	local d = string.match(id, "^ask (.-)#") or ALPHA
	return `{ALL}/body/list/g {part(d)}/{part(id)}`
end

local function needScene(w: any): any
	local a = decode(FIXTURES.need)
	w.files[DATA .. "shell.json"] = encode({ at = fake.EPOCH + w.now // 1000, shell = a.shell, work = { busy = {}, failed = {}, slots = {}, needs = {} } })
	w.files[DATA .. "needs.json"] = encode(a.needs)
	w.paths[TOOL] = {}
	w.panes = { 5 }
	w.env.ROUNDHOUSE_PREVIEW = "1"
	w.kv.set("indicator", false)
	w.kv.set("dashboard", { entry = "needs", tab = "needs", rail = 2400 })
	w.load("window")
	w.flush()
	w.commands.dashboard.run(w.cx)
	return w.mounts[DASH]
end

local function handed(w: any): { any }
	local out = {}
	for _, e in w.events do
		if e.ev.act == "shell" then
			local r = decode(e.ev.value)
			if r.kind == "need" then
				table.insert(out, r)
			end
		end
	end
	return out
end

case("a Needs you row's menu offers its item's actions as the item draws them, and selects the row", function(w)
	local m = needScene(w)
	m.event(needRow(Q1), "contextmenu")
	eq(m.node(needRow(Q1)).attrs["aria-selected"], "true", "selected")
	same(labels(m.menus[needRow(Q1)]), { "Open issue", "Unblock with agent", "Walk me through all 2" }, "a question: no tab, no evidence")
	m.pick(needRow(Q1), "")
	m.event(needRow(P1), "contextmenu")
	same(labels(m.menus[needRow(P1)]), { "Evidence", "Open issue", "Unblock with agent", "Walk me through all 2" }, "with an evidence folder")
	m.pick(needRow(P1), "")
	m.event(needRow(S1), "contextmenu")
	same(labels(m.menus[needRow(S1)]), { "Open issue", "Plan with agent" }, "a plan")
	m.pick(needRow(S1), "")
	m.event(needRow(R7), "contextmenu")
	same(labels(m.menus[needRow(R7)]), { "Show tab", "Open issue" }, "a waiting agent with a tab")
	m.pick(needRow(R7), "")
	m.event(needRow(A1), "contextmenu")
	same(labels(m.menus[needRow(A1)]), { "Open issue", "Reject…", "Approve…" }, "a proposal")
	yes(m.menus[needRow(A1)].rows[2].disabled, "Reject waits for a reason, as its button does")
	yes(not m.menus[needRow(A1)].rows[3].disabled, "Approve doesn't")
	eq(#w.events, 0, "nothing sent by opening")
end, SIDEBAR)

case("a Needs you row's choices send what its buttons send; Approve… and Reject… only open the in-place strip", function(w)
	w.tabOf[32] = 3
	local m = needScene(w)
	m.event(needRow(P1), "contextmenu")
	m.pick(needRow(P1), "unblock")
	m.event(needRow(Q1), "contextmenu")
	m.pick(needRow(Q1), "walk")
	m.event(needRow(S1), "contextmenu")
	m.pick(needRow(S1), "plan")
	same(handed(w), { { kind = "need", op = "unblock", id = P1 }, { kind = "need", op = "walk", id = Q1 }, { kind = "need", op = "plan", id = S1 } }, "each handed over")
	m.event(needRow(R7), "contextmenu")
	m.pick(needRow(R7), "show-tab")
	eq(w.focused, 32, "Show tab: its session's tab")
	w.commands.dashboard.run(w.cx)
	m = w.mounts[DASH]
	m.event(needRow(A1), "contextmenu")
	m.pick(needRow(A1), "approve")
	local it = ALL .. "/body/item/need"
	has(textOf(m.node(it .. "/answer/confirm")), "Approve a1's proposal?", "it asks")
	eq(m.focused, it .. "/answer/confirm/actions/go", "Approve focused")
	eq(#handed(w), 3, "nothing sent by the menu")
	m.press("escape")
	m.type(it .. "/answer/field", "Too broad")
	m.event(needRow(A1), "contextmenu")
	yes(not m.menus[needRow(A1)].rows[2].disabled, "Reject is on with a reason")
	m.pick(needRow(A1), "reject")
	has(textOf(m.node(it .. "/answer/confirm")), "Reject a1's proposal?", "Reject asks")
	eq(#handed(w), 3, "still nothing sent")
	m.click(it .. "/answer/confirm/actions/go")
	eq(handed(w)[4].op, "reject", "only the strip's button sends")
end, SIDEBAR)

case("a Needs you row's menu for a row that left the list sends nothing", function(w)
	local m = needScene(w)
	m.event(needRow(Q1), "contextmenu")
	-- its answer went elsewhere: the row hides until a later poll lists it
	local a = decode(FIXTURES.need)
	w.files[DATA .. "shell.json"] = encode({ at = fake.EPOCH + w.now // 1000, shell = a.shell, work = { busy = {}, failed = {}, slots = {}, needs = { [Q1] = { sent = true } } } })
	w.advance(2000)
	eq(m.node(needRow(Q1)), nil, "its row is gone")
	pcall(m.pick, needRow(Q1), "unblock")
	eq(#handed(w), 0, "nothing handed over")
end, SIDEBAR)

-- ---- ⌥←/⌥→ on the divider

case("⌥←/⌥→ in the Needs list or its item move the divider 500 bp, clamped as a drag is, and keep it", function(w)
	local m = needScene(w)
	local body = ALL .. "/body"
	m.click(needRow(Q1))
	m.focus(needRow(Q1))
	m.press("alt+left")
	eq(m.node(body).split.bp, 3500, "⌥← narrows the list")
	m.press("alt+left")
	m.press("alt+left")
	m.press("alt+left")
	eq(m.node(body).split.bp, 2500, "the drag's minimum")
	m.press("alt+right")
	eq(m.node(body).split.bp, 3000, "⌥→ widens it")
	m.focus(body .. "/item")
	for _ = 1, 12 do
		m.press("alt+right")
	end
	eq(m.node(body).split.bp, 7000, "the drag's maximum, from the item too")
	w.advance(2000)
	eq(m.node(body).split.bp, 7000, "kept through a poll")
	m.event(body, "resize", "0.5")
	m.press("alt+left")
	eq(m.node(body).split.bp, 4500, "from where a drag left it")
end, SIDEBAR)

-- ---- Settings filter

local SET = "shell/body/page/set"
local Q = SET .. "/q"

local function settings(page: string): any
	local sections = {}
	for _, s in decode(FIXTURES.view).sections do
		if s.page == page then
			local rows = {}
			for _, r in s.rows do
				table.insert(rows, { id = r.id, label = r.label, hint = r.hint, changed = r.changed == true, defaultLabel = r.defaultLabel, control = r.control, disabled = r.disabled,
					draft = r.draft == true, needs = r.needs, confirm = r.confirm, task = r.task, saving = false, running = false })
			end
			table.insert(sections, { id = s.id, title = s.title, rows = rows })
		end
	end
	return { page = page, busy = false, sections = sections }
end

local function setScene(w: any, page: string): any
	local f = DATA .. "shell.json"
	w.files[f] = encode({ at = fake.EPOCH + w.now // 1000, shell = decode(FIXTURES.form).shell, work = { busy = {}, failed = {}, slots = {}, setups = {}, syncing = {}, syncFailed = {}, ops = {}, settings = settings(page) } })
	w.panes = { 5 }
	w.kv.set("dashboard", { entry = "settings", tab = "", rail = 2400 })
	w.env.ROUNDHOUSE_PREVIEW = "1"
	w.kv.set("indicator", false)
	w.load("window")
	w.flush()
	w.commands.dashboard.run(w.cx)
	return w.mounts[DASH]
end

local function setRow(section: string, id: string): string
	return `{SET}/{fake.kitPart(string.match(section, "^([^@]+)@") :: string)}/r/{fake.kitPart(string.match(id, "^([^@]+)@") :: string)}`
end

case("the Settings filter keeps the rows whose label, hint, id or value match, any case; a section with none is hidden; nothing matching says so", function(w)
	local m = setScene(w, "global")
	yes(m.node(SET .. "/budget"), "every section before")
	m.type(Q, "KEEP AW")
	yes(m.node(setRow("budget@global", "keepAwake@global")), "its label, in any case")
	eq(m.node(setRow("budget@global", "limits.rounds@global")), nil, "another row of that section hidden")
	eq(m.node(SET .. "/models"), nil, "a section with no kept row hidden")
	m.type(Q, "limits.")
	yes(m.node(setRow("budget@global", "limits.rounds@global")), "its id")
	m.type(Q, "hibernate")
	yes(m.node(setRow("budget@global", "keepAwake@global")), "its current value")
	eq(m.node(setRow("budget@global", "limits.rounds@global")), nil, "and no other")
	m.type(Q, "zzz no such")
	eq(textOf(m.node(SET .. "/none")), "No setting matches", "nothing matches")
	eq(m.node(SET .. "/budget"), nil, "no section")
	m.type(Q, "")
	eq(m.node(SET .. "/none"), nil, "an empty filter shows all")
	yes(m.node(SET .. "/models"), "every section")
end, SIDEBAR)

case("Settings filter: Esc clears it, a poll keeps it, a page change resets it, and a hidden row's draft is kept", function(w)
	local m = setScene(w, "global")
	local timeout = setRow("checks@global", "checks.timeout@global")
	m.type(timeout .. "/c/f/input", "45m")
	m.type(Q, "keep")
	eq(m.node(timeout), nil, "the row is hidden")
	w.files[DATA .. "shell.json"] = encode({ at = fake.EPOCH + w.now // 1000, shell = decode(FIXTURES.form).shell, work = { busy = {}, failed = {}, slots = {}, setups = {}, syncing = {}, syncFailed = {}, ops = {}, settings = settings("global") } })
	w.advance(2000)
	eq(m.node(Q).value, "keep", "the filter survives a poll")
	eq(m.node(timeout), nil, "still filtered")
	m.focus(Q)
	m.press("escape")
	eq(m.node(Q).value, "", "Esc clears it")
	eq(m.node(timeout .. "/c/f/input").value, "45m", "the hidden row's draft was kept")
	m.type(Q, "keep")
	m.click(SET .. "/head/page")
	m.pick(SET .. "/head/page", ALPHA)
	w.files[DATA .. "shell.json"] = encode({ at = fake.EPOCH + w.now // 1000, shell = decode(FIXTURES.form).shell, work = { busy = {}, failed = {}, slots = {}, setups = {}, syncing = {}, syncFailed = {}, ops = {}, settings = settings(ALPHA) } })
	w.advance(2000)
	eq(m.node(Q).value, "", "another page starts unfiltered")
end, SIDEBAR)
