--!strict
-- The dashboard preview's Needs you inbox (sidebar/needs.luau) on the fake SDK, with the window half (sidebar/window.luau)
-- reading needs.json and checking each press against it, and roundhouse's host half (host/shell.luau) running what it
-- hands over with the block's own inbox code: filters and counts, grouping and project scoping, every kind of item,
-- structured questions with options, custom replies, a waiting agent's bound answer, proposals with their diffs and the
-- in-place Approve and Reject, holds, Plan, Unblock and Walk me through all; Show tab, Evidence and Open issue; busy, sent,
-- failed and retried; drafts through refreshes, IME and multiline input; identical issue ids in two projects; removal,
-- reload, the events checked and the bounds. FIXTURES `need*` are real towerView answers (cases-dashboard-needs.fixtures.js).
local fake, FIXTURES = ...
local case, eq, same, yes, has, lacks = fake.case, fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local decode, encode = fake.jsonDecode, fake.jsonEncode

local SIDEBAR = "roundhouse-sidebar"
local DATA = "/state/plugin-data/roundhouse/"
local DASH = "roundhouse-dashboard"
local ALPHA, BETA = "/r/alpha", "/r/beta"
local TOOL = "/roundhouse/bin/roundhouse"
local ALL = "shell/body/page/inbox" -- the Overview's Needs you
local TAB = "shell/body/page/tab/inbox" -- a project's Needs you tab
local LIMITS = decode(FIXTURES["need-limits"])

local function part(s: string): string
	return (string.gsub(s, "/", "%%2F"))
end
local Q1, P1, A1, S1, R7, O5, O6 = "ask /r/alpha#q1", "ask /r/alpha#p1", "ask /r/alpha#a1", "ask /r/alpha#s1", "run r7", "run o5", "run o6"
local BQ1, BH2 = "ask /r/beta#q1", "ask /r/beta#h2"

-- The files as roundhouse's host half writes them: shell.json (with work) and needs.json, from fixture.
local function write(w: any, fixture: string, work: any?)
	local a = decode(FIXTURES[fixture])
	w.files[DATA .. "shell.json"] = encode({ at = fake.EPOCH + w.now // 1000, shell = a.shell, work = work or { busy = {}, failed = {}, slots = {}, needs = {} } })
	w.files[DATA .. "needs.json"] = encode(a.needs)
end

-- The window half with the files from fixture, the preview opened on Needs you (or dir's tab), a dashboard block open in
-- pane 5 when `open`.
local function scene(w: any, fixture: string, dir: string?, open: boolean?): any
	write(w, fixture)
	w.paths[TOOL] = {}
	if open then
		w.panes = { 5 }
	end
	w.env.ROUNDHOUSE_PREVIEW = "1"
	w.kv.set("indicator", false)
	w.kv.set("dashboard", { entry = dir or "needs", tab = "needs", rail = 2400 })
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

-- A row's key in the Overview's inbox (under its project's group) or a project's tab.
local function row(id: string, dir: string?): string
	if dir then
		return `{TAB}/body/list/{part(id)}`
	end
	local d = string.match(id, "^ask (.-)#") or ALPHA
	return `{ALL}/body/list/g {part(d)}/{part(id)}`
end
local function item(base: string?): string
	return (base or ALL) .. "/body/item/need"
end

-- The rows drawn, each its id (+ " *" selected), in order.
local function rows(m: any, base: string?): { string }
	local out = {}
	local function walk(n: any)
		if n.attrs.role == "option" then
			table.insert(out, string.match(n.key, "[^/]+$") .. (if n.attrs["aria-selected"] == "true" then " *" else ""))
		end
		for _, c in n.children do
			walk(c)
		end
	end
	walk(m.node((base or ALL) .. "/body/list"))
	return out
end

-- The need requests handed to the open dashboard (pane 5), decoded.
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

-- ---- the list: filters, counts, grouping, scope

case("Needs you lists every project's items under its name, with the filters and their counts; nothing runs", function(w)
	local m = scene(w, "need")
	has(textOf(m.node(ALL .. "/head")), "9 items · oldest 11m All 9 Questions 6 Proposals 1 Approvals 1", "its count line and filters")
	same(rows(m), { part(Q1), part(P1), part(A1), part(S1), part(R7), part(O5), part(O6), part(BQ1), part(BH2) }, "every item, in towerView's order")
	has(textOf(m.node(`{ALL}/body/list/g {part(ALPHA)}/name`)), "alpha", "alpha's heading")
	has(textOf(m.node(`{ALL}/body/list/g {part(BETA)}/name`)), "beta", "beta's")
	has(textOf(m.node(row(Q1))), "question Name the command q1 6m", "its kind, title, id and age")
	has(textOf(m.node(row(Q1))), "alpha · q1 · Should the new command be called sync or pull?", "project · issue · why")
	has(textOf(m.node(row(BQ1))), "question Beta's own q1 q1", "beta's q1: the same id, its own row")
	has(textOf(m.node(ALL .. "/body/item")), "Select an item to answer it", "nothing selected")
	eq(m.node(ALL .. "/body").split.bp, 4000, "the list beside the item, a divider between them")
	eq(#w.calls, 0, "drawing runs nothing")
	eq(#w.events, 0, "nor hands anything over")
end, SIDEBAR)

case("the filter shows its kind alone; a project's tab shows its own items, counted as its own", function(w)
	local m = scene(w, "need")
	m.click(ALL .. "/head/filter/proposals")
	same(rows(m), { part(A1) }, "Proposals")
	m.click(ALL .. "/head/filter/approvals")
	same(rows(m), { part(O5) }, "Approvals: the alert")
	m.click(ALL .. "/head/filter/questions")
	eq(#rows(m), 6, "Questions: questions and the agent asking")
	m.click(ALL .. "/head/filter/all")
	eq(#rows(m), 9, "All")
	m.click("shell/body/rail/" .. part(BETA))
	m.click("shell/body/page/tabs/needs")
	has(textOf(m.node(TAB .. "/head")), "2 items · oldest 5m All 2 Questions 2 Proposals 0", "beta's own count")
	same(rows(m, TAB), { part(BQ1), part(BH2) }, "beta's alone, no heading")
	m.click(row(BQ1, BETA))
	has(textOf(m.node(item(TAB))), "Beta's own q1 question q1", "beta's q1")
	has(textOf(m.node(item(TAB))), "Which name should beta's parser use?", "its own question")
end, SIDEBAR)

-- ---- questions, custom replies and the agent's answer

case("a structured question: its options with consequences, the recommended one marked, why and context; a pick or Something else… is the reply, sent once", function(w)
	local m = scene(w, "need", nil, true)
	m.click(row(Q1))
	local it = item()
	has(textOf(m.node(it .. "/ask")), "Should the new command be called sync or pull? Recommended: sync. the README already says sync", "the decision and the recommendation")
	has(textOf(m.node(it .. "/ask/1")), "sync · recommended matches the other tools' verb", "an option, marked, its consequence")
	has(textOf(m.node(it .. "/ask/2")), "pull matches git's verb", "another")
	has(textOf(m.node(it .. "/ask/context")), "Both names are free.", "the context")
	local reply = it .. "/answer/buttons/reply"
	eq(m.node(reply).attrs.disabled, "true", "Reply waits for an answer")
	m.click(it .. "/ask/2")
	eq(m.node(it .. "/ask/2").attrs["aria-checked"], "true", "picked")
	eq(m.node(reply).attrs.disabled, nil, "Reply on")
	m.type(it .. "/ask/other", "Neither: call it fetch")
	eq(m.node(it .. "/ask/2").attrs["aria-checked"], "false", "typing replaces the pick")
	m.click(reply)
	same(handed(w), { { kind = "need", op = "reply", id = Q1, text = "Neither: call it fetch" } }, "the typed answer handed over")
	eq(m.node(reply).attrs.disabled, "true", "busy: a second press can't send")
	eq(m.node(reply).attrs["aria-busy"], "true", "it says so")
	m.spec.event({ key = "x", ev = "need", value = encode({ op = "reply", id = Q1, text = "again" }) }, w.cx)
	eq(#handed(w), 1, "the same request on its way is refused")
	eq(w.toasts[#w.toasts].text, "That's already on its way", "said")
end, SIDEBAR)

case("a prose question's reply is multiline; ⌘↵ sends it; a pick of an option alone sends the option's answer", function(w)
	local m = scene(w, "need", nil, true)
	m.click(row(P1))
	local field = item() .. "/answer/field"
	has(textOf(m.node(item())), "Keep the old flag?", "what was asked")
	has(textOf(m.node(item() .. "/message/body")), "roundhouse://answer/1", "as plain text: a link in it is no link")
	eq(m.node(item() .. "/message/body").tag, "div", "a text block, nothing that opens")
	has(textOf(m.node(item() .. "/said")), "roundhouse: 3 sessions in a row left p1 where it was.", "what roundhouse said after it")
	eq(m.node(field).tag, "textarea", "a multiline field")
	m.type(field, "Keep it.\nBut rename it to --legacy.")
	m.focus(field)
	m.press("cmd+enter")
	same(handed(w)[1], { kind = "need", op = "reply", id = P1, text = "Keep it.\nBut rename it to --legacy." }, "both lines")
	m.click(row(Q1))
	m.click(item() .. "/ask/1")
	m.click(item() .. "/answer/buttons/reply")
	same(handed(w)[2], { kind = "need", op = "reply", id = Q1, text = "sync" }, "the picked option's answer")
end, SIDEBAR)

case("a draft stays through refreshes and is never written back over what's being typed, IME composition included", function(w)
	local m = scene(w, "need", nil, true)
	m.click(row(P1))
	local field = item() .. "/answer/field"
	-- an IME composing: the field reports each step; a refresh arrives in the middle
	m.type(field, "こ")
	m.type(field, "こん")
	local sets = m.node(field).fields or 0
	write(w, "need-replaced")
	w.advance(2000)
	m.type(field, "こんにちは")
	write(w, "need")
	w.advance(2000)
	eq(m.node(field).value, "こんにちは", "the composed text")
	eq(m.node(field).fields or 0, sets, "never set again over what was typed")
	m.click(row(BQ1))
	eq(m.node(item() .. "/answer/field").value, "", "beta's q1 has its own draft")
	m.type(item() .. "/answer/field", "beta's answer")
	m.click(row(P1))
	eq(m.node(field).value, "こんにちは", "p1's kept")
	m.click(item() .. "/answer/buttons/reply")
	same(handed(w)[1], { kind = "need", op = "reply", id = P1, text = "こんにちは" }, "sent as composed")
	m.click(row(BQ1))
	m.click(item() .. "/answer/buttons/reply")
	same(handed(w)[2], { kind = "need", op = "reply", id = BQ1, text = "beta's answer" }, "beta's own id, its own text")
end, SIDEBAR)

case("a waiting agent's answer is bound to the question it was typed on: another one disables Reply and the window half refuses the old one", function(w)
	local m = scene(w, "need", nil, true)
	m.click(row(R7))
	local it = item()
	has(textOf(m.node(it .. "/asked")), "Which config format?", "what it asks")
	m.type(it .. "/answer/field", "TOML")
	write(w, "need-asks")
	w.advance(2000)
	has(textOf(m.node(it .. "/asked")), "Which shell?", "it asks something else now")
	eq(m.node(it .. "/answer/buttons/reply").attrs.disabled, "true", "Reply off")
	has(textOf(m.node(it .. "/answer/off")), "Its agent asks something else now", "saying why")
	m.spec.event({ key = "x", ev = "need", value = encode({ op = "reply", id = R7, text = "TOML", ask = "call-1" }) }, w.cx)
	eq(#handed(w), 0, "the old question's answer goes nowhere")
	eq(w.toasts[#w.toasts].text, "Its agent isn't asking that question now: nothing was sent", "said")
	m.type(it .. "/answer/field", "")
	m.type(it .. "/answer/field", "zsh")
	m.click(it .. "/answer/buttons/reply")
	same(handed(w)[1], { kind = "need", op = "reply", id = R7, text = "zsh", ask = "call-2" }, "bound to call-2")
end, SIDEBAR)

-- ---- proposals

case("a proposal: its facts, a card per file with its diff a line each; Approve asks in place, Cancel and Esc send nothing, Approve hands the patch shown", function(w)
	local m = scene(w, "need", nil, true)
	m.click(row(A1))
	local it = item()
	has(textOf(m.node(it .. "/facts")), "Files AGENTS.md Branch roundhouse/a1 By generator · 11m ago Patch sha256", "its facts")
	has(textOf(m.node(it .. "/patch1/head")), "AGENTS.md modified +1 −1", "its file")
	local diff = m.node(it .. "/patch1/diff")
	eq(diff.tag, "pre", "its diff")
	eq(m.node(it .. "/patch1/diff/6").attrs["data-k"], "del", "a removed line")
	eq(m.node(it .. "/patch1/diff/7").attrs["data-k"], "add", "an added one")
	eq(m.node(it .. "/patch1/diff/4").attrs["data-k"], "hunk", "its hunk")
	local approve, reject = it .. "/answer/buttons/approve", it .. "/answer/buttons/reject"
	eq(m.node(reject).attrs.disabled, "true", "Reject waits for a reason")
	eq(m.node(reject).attrs.title, "Type the reason first", "saying so")
	m.click(approve)
	has(textOf(m.node(it .. "/answer/confirm")), "Approve a1's proposal? It applies the whole patch (sha256", "it asks")
	eq(m.focused, it .. "/answer/confirm/actions/go", "Approve focused")
	m.click(it .. "/answer/confirm/actions/cancel")
	eq(m.node(it .. "/answer/confirm"), nil, "Cancel")
	m.focus(it .. "/answer/field")
	m.press("cmd+enter")
	yes(m.node(it .. "/answer/confirm"), "⌘↵ asks too, a proposal alone")
	m.press("escape")
	eq(m.node(it .. "/answer/confirm"), nil, "Esc")
	eq(#w.events, 0, "nothing handed")
	m.click(approve)
	m.click(it .. "/answer/confirm/actions/go")
	local digest = decode(FIXTURES.need).needs.targets[A1].proposal.digest
	same(handed(w), { { kind = "need", op = "approve", id = A1, digest = digest } }, "the patch shown")
	eq(m.node(approve).attrs.disabled, "true", "busy")
end, SIDEBAR)

case("Reject sends its reason with the patch shown; a strip whose proposal changed closes saying so, and the old patch's decision is refused", function(w)
	local m = scene(w, "need", nil, true)
	m.click(row(A1))
	local it = item()
	m.type(it .. "/answer/field", "Too broad")
	m.click(it .. "/answer/buttons/reject")
	has(textOf(m.node(it .. "/answer/confirm")), "Reject a1's proposal?", "it asks")
	local old = decode(FIXTURES.need).needs.targets[A1].proposal.digest
	write(w, "need-replaced")
	w.advance(2000)
	eq(m.node(it .. "/answer/confirm"), nil, "the strip closed")
	has(textOf(m.node(it .. "/answer/noted")), "The proposal changed: review it again before you decide", "saying why")
	m.spec.event({ key = "x", ev = "need", value = encode({ op = "approve", id = A1, digest = old }) }, w.cx)
	eq(#handed(w), 0, "the old patch's Approve goes nowhere")
	eq(w.toasts[#w.toasts].text, "The proposal changed since it was shown: review it again", "said")
	has(textOf(m.node(it .. "/patch1/diff")), "+another line", "the new patch shown")
	m.click(it .. "/answer/buttons/reject")
	m.click(it .. "/answer/confirm/actions/go")
	local new = decode(FIXTURES["need-replaced"]).needs.targets[A1].proposal.digest
	same(handed(w), { { kind = "need", op = "reject", id = A1, digest = new, text = "Too broad" } }, "the reason and the new patch")
end, SIDEBAR)

case("a cut proposal says what its preview leaves out and opens the stored file", function(w)
	w.respond(function(call)
		return if call.argv[1] == "open" then { status = 0 } else nil
	end)
	local m = scene(w, "need-cut")
	m.click(row(A1))
	has(textOf(m.node(item() .. "/notice")), "Showing the first", "what it leaves out")
	m.click(item() .. "/notice/open-patch")
	w.flush()
	same(w.callsWith("open")[1].argv, { "open", "/r/alpha/.git/roundhouse/proposals/a1.json" }, "the stored proposal")
end, SIDEBAR)

-- ---- holds, alerts, plan and agents

case("holds and alerts: a blocked run's steps, an approval answered in its tab; Plan, Unblock and Walk me through all are handed over", function(w)
	local m = scene(w, "need", nil, true)
	m.click(row(O6))
	has(textOf(m.node(item() .. "/clear")), "blocked: claim intent left by a crashed loop", "why it's held")
	yes(#m.node(item() .. "/clear/steps").children > 1, "the steps that clear it")
	eq(m.node(item() .. "/answer"), nil, "nothing to answer")
	m.click(row(O5))
	has(textOf(m.node(item() .. "/alert")), "o5 wants approval for a tool in its tab", "the alert")
	has(textOf(m.node(item() .. "/note")), "in its tab", "where to answer it")
	yes(m.node(item() .. "/acts/show-tab"), "Show tab")
	m.click(row(S1))
	m.click(item() .. "/acts/plan")
	m.click(row(P1))
	has(textOf(m.node(item() .. "/acts")), "Unblock with agent Walk me through all 2", "two questions in alpha")
	m.click(item() .. "/acts/unblock")
	m.click(row(BH2))
	m.click(item() .. "/acts/walk")
	same(handed(w), { { kind = "need", op = "plan", id = S1 }, { kind = "need", op = "unblock", id = P1 }, { kind = "need", op = "walk", id = BH2 } }, "each handed over")
	m.click(row(O5))
	eq(m.node(item() .. "/acts/plan"), nil, "no Plan where nothing is planned")
	m.spec.event({ key = "x", ev = "need", value = encode({ op = "plan", id = P1 }) }, w.cx)
	eq(w.toasts[#w.toasts].text, "That item has nothing to plan now", "refused")
	m.spec.event({ key = "x", ev = "need", value = encode({ op = "reply", id = A1, text = "yes" }) }, w.cx)
	eq(w.toasts[#w.toasts].text, "That item takes no reply", "refused")
	eq(#handed(w), 3, "nothing more")
end, SIDEBAR)

case("Show tab, Evidence and Open issue run here, each in its own project: one issue id in two projects opens its own", function(w)
	w.respond(function(call)
		if call.argv[1] == "open" then
			return { status = 0 }
		elseif call.argv[5] == "ui" then
			return { status = 0, stdout = encode({ url = `http://127.0.0.1:7777/{call.cwd}/{call.argv[6]}` }) }
		end
		return nil
	end)
	w.tabOf[32] = 3
	local m = scene(w, "need")
	m.click(row(P1))
	m.click(item() .. "/acts/evidence")
	w.flush()
	same(w.callsWith("open")[1].argv, { "open", "/r/alpha/.worktrees/p1/.evidence/p1" }, "p1's folder")
	m.click(row(Q1))
	m.click(item() .. "/acts/evidence")
	eq(w.toasts[#w.toasts].text, "q1 has no evidence folder", "q1 has none")
	m.click(row(BQ1))
	m.click(item() .. "/acts/open-issue")
	w.flush()
	local ui = w.callsWith("ui")[1]
	same({ ui.argv[5], ui.argv[6], ui.cwd }, { "ui", "q1", BETA }, "beta's q1, in beta")
	eq(w.mounts[DASH], nil, "the preview goes")
	w.commands.dashboard.run(w.cx)
	m = w.mounts[DASH]
	m.click(row(R7))
	m.click(item() .. "/acts/show-tab")
	eq(w.focused, 32, "its session's tab")
	eq(w.mounts[DASH], nil, "the preview goes")
	eq(#handed(w), 0, "nothing handed over for these")
end, SIDEBAR)

-- ---- busy, sent, failed, removed

case("an answer on its way: its buttons busy; sent, its row hides, the next takes its place and the draft goes; a failure keeps the draft and says why, and Reply retries", function(w)
	local m = scene(w, "need", nil, true)
	m.click(row(P1))
	local field, reply = item() .. "/answer/field", item() .. "/answer/buttons/reply"
	m.type(field, "Keep it")
	m.click(reply)
	eq(#handed(w), 1, "handed")
	write(w, "need", { busy = {}, failed = {}, slots = {}, needs = { [P1] = { busy = true } } })
	w.advance(2000)
	eq(m.node(reply).attrs["aria-busy"], "true", "running there")
	eq(m.node(item() .. "/acts/unblock").attrs.disabled, "true", "its agents wait too")
	write(w, "need", { busy = {}, failed = {}, slots = {}, needs = { [P1] = { error = "roundhouse reply: kata is locked" } } })
	w.advance(2000)
	has(textOf(m.node(item() .. "/answer/error")), "roundhouse reply: kata is locked", "why it failed")
	eq(m.node(field).value, "Keep it", "the draft kept")
	m.click(reply)
	eq(#handed(w), 2, "Reply again retries")
	write(w, "need", { busy = {}, failed = {}, slots = {}, needs = { [P1] = { sent = true } } })
	w.advance(2000)
	lacks(table.concat(rows(m), " "), part(P1), "sent: hidden until a later poll")
	eq(rows(m)[2], part(A1) .. " *", "the next one selected in its place")
	write(w, "need")
	w.advance(2000)
	m.click(row(P1))
	eq(m.node(field).value, "", "its draft went with it")
end, SIDEBAR)

case("an item answered elsewhere goes, its selection to the next; a request naming it is refused; a malformed event does nothing", function(w)
	local m = scene(w, "need", nil, true)
	m.click(row(Q1))
	m.click(item() .. "/ask/1")
	write(w, "need-gone")
	w.advance(2000)
	eq(m.node(row(Q1)), nil, "q1 gone")
	eq(rows(m)[1], part(P1) .. " *", "p1 in its place")
	m.spec.event({ key = "x", ev = "need", value = encode({ op = "reply", id = Q1, text = "sync" }) }, w.cx)
	eq(w.toasts[#w.toasts].text, "That item is no longer listed", "refused")
	for _, v in { "nope", encode({ op = "reply" }), encode({ id = P1 }), encode({ op = "reply", id = P1, text = "  " }), encode({ op = "rm", id = P1 }), encode({ op = "reply", id = "ask /etc#x", text = "hi" }) } do
		m.spec.event({ key = "x", ev = "need", value = v }, w.cx)
	end
	eq(#handed(w), 0, "nothing handed")
	eq(#w.calls, 0, "nothing ran")
end, SIDEBAR)

-- ---- keys, narrow, reload, bounds

case("keys: ↑/↓, Home and End move between items; ↵ opens the item, Esc goes back; narrow Back shows the list again", function(w)
	local m = scene(w, "need")
	m.click(row(Q1))
	m.focus(row(Q1))
	m.press("down")
	eq(m.focused, row(P1), "↓")
	m.press("end")
	eq(m.focused, row(BH2), "End: beta's last")
	m.press("home")
	eq(m.focused, row(Q1), "Home")
	m.press("enter")
	eq(m.node(ALL).attrs["data-open"], "true", "↵ opens it")
	eq(m.focused, ALL .. "/body/item", "focus in it")
	m.press("escape")
	eq(m.node(ALL).attrs["data-open"], nil, "Esc goes back")
	eq(m.focused, row(Q1), "to its row")
	m.click(row(P1))
	m.click(ALL .. "/body/item/back")
	eq(m.node(ALL).attrs["data-open"], nil, "Back")
	eq(m.node(row(P1)).attrs["aria-selected"], "true", "still selected")
end, SIDEBAR)

case("a reload starts the inbox afresh from what's kept: nothing pending is sent again; unmount forgets drafts and strips", function(w)
	local m = scene(w, "need", nil, true)
	m.click(row(A1))
	m.click(item() .. "/answer/buttons/approve")
	m.click(row(P1))
	m.type(item() .. "/answer/field", "half")
	w.commands.dashboard.run(w.cx) -- taken down
	eq(w.mounts[DASH], nil, "gone")
	w.commands.dashboard.run(w.cx)
	m = w.mounts[DASH]
	eq(m.node(ALL .. "/body/list") ~= nil, true, "on Needs you again (kept in kv)")
	m.click(row(A1))
	eq(m.node(item() .. "/answer/confirm"), nil, "no strip carried over")
	eq(#w.events, 0, "nothing sent by the reload")
end, SIDEBAR)

case("a large file draws what it holds and says how many it left out; one past the read bound reads as none", function(w)
	local m = scene(w, "need-big")
	has(textOf(m.node(ALL .. "/body/list/more")), "more in the dashboard", "what the file left out")
	w.files[DATA .. "needs.json"] = encode({ rows = {}, targets = {}, inbox = {}, pad = string.rep("x", LIMITS.read) })
	w.advance(2000)
	has(textOf(m.node("shell/body/page")), "Reading what needs you…", "past the bound: none")
end, SIDEBAR)

-- ---- roundhouse's side: the dashboard runs what the preview asks, with its own inbox code

local function host(w: any): (any, any)
	w.respond(function(call)
		return if table.find(call.argv, "supervise") then { status = 0, stdout = '{"projects":[]}' } else nil
	end)
	w.kv.set("projects", { { path = ALPHA, slots = 4, run = true }, { path = BETA, slots = 1, run = true } })
	w.load("host")
	local b = w.open(5)
	w.flush()
	local watcher = w.children[1]
	w.say(watcher, FIXTURES["need-whole"])
	return watcher, b
end

-- The whole answer, as a poll started at gen `at` answers it.
local function answerAt(at: number): string
	local a = decode(FIXTURES["need-whole"])
	a.at = at
	return encode(a)
end

local function ask(b: any, req: any)
	req.kind = "need"
	b.event({ ev = "action", act = "shell", value = encode(req) })
end

local function work(w: any): any
	return decode(w.files[DATA .. "shell.json"]).work
end

local function tool(w: any, verb: string): { any }
	local out = {}
	for _, c in w.calls do
		if c.argv[3] == verb then
			table.insert(out, c)
		end
	end
	return out
end

case("the host half writes needs.json beside shell.json on an answer, only when it changed", function(w)
	local watcher = host(w)
	same(decode(w.files[DATA .. "needs.json"]), decode(FIXTURES["need-whole"]).shellNeeds, "needs.json")
	w.files[DATA .. "needs.json"] = "untouched"
	w.say(watcher, FIXTURES["need-whole"])
	eq(w.files[DATA .. "needs.json"], "untouched", "the same answer writes nothing again")
end)

case("a reply runs roundhouse reply in its own project: busy in the file while it runs, sent after, hidden until a later poll; once at a time", function(w)
	local watcher, b = host(w)
	ask(b, { op = "reply", id = Q1, text = "sync" })
	local r = tool(w, "reply")
	eq(#r, 1, "one reply")
	same({ table.unpack(r[1].argv, 3) }, { "reply", "q1", "-m", "sync" }, "the block's command")
	eq(r[1].cwd, ALPHA, "in alpha")
	eq(work(w).needs[Q1].busy, true, "busy in the file")
	ask(b, { op = "reply", id = Q1, text = "sync" })
	eq(#tool(w, "reply"), 1, "a second one while it runs is refused")
	eq(w.toasts[#w.toasts].text, "That's already on its way", "said")
	ask(b, { op = "reply", id = BQ1, text = "beta's" })
	eq(tool(w, "reply")[2].cwd, BETA, "beta's q1 in beta")
	same({ table.unpack(tool(w, "reply")[2].argv, 3) }, { "reply", "q1", "-m", "beta's" }, "its own")
	w.reply(r[1], { status = 0, stdout = "Replied." })
	w.flush()
	w.say(watcher, answerAt(1)) -- the answer to a poll started before it went
	eq(work(w).needs[Q1].sent, true, "sent")
	ask(b, { op = "reply", id = Q1, text = "sync" })
	eq(#tool(w, "reply"), 2, "nothing more while it's hidden")
	has(w.toasts[#w.toasts].text, "That's already sent", "said")
	w.say(watcher, answerAt(1e9)) -- a poll started after it
	eq(work(w).needs[Q1], nil, "shown again if it still waits")
	w.reply(tool(w, "reply")[2], { status = 1, stderr = "kata: locked\n" })
	w.flush()
	has(work(w).needs[BQ1].error, "kata: locked", "a failure says why")
	eq(b.state.drafts[Q1], nil, "the block's own drafts untouched")
end)

case("a waiting agent's answer goes through roundhouse answer for the question it names; another is refused", function(w)
	local _, b = host(w)
	ask(b, { op = "reply", id = R7, text = "zsh", ask = "call-9" })
	eq(#tool(w, "answer"), 0, "not the question it asks")
	eq(w.toasts[#w.toasts].text, "Its agent isn't asking that question now: nothing was sent", "said")
	ask(b, { op = "reply", id = R7, text = "TOML", ask = "call-1" })
	same({ table.unpack(tool(w, "answer")[1].argv, 3) }, { "answer", "r7", "--ask", "call-1", "-m", "TOML" }, "the block's command")
	w.reply(tool(w, "answer")[1], { status = 0 })
	w.flush()
end)

case("Approve and Reject run roundhouse approve with the patch shown; a replaced patch, a blank reason or no proposal runs nothing", function(w)
	local _, b = host(w)
	local digest = decode(FIXTURES["need-whole"]).targets[A1].proposal.digest
	ask(b, { op = "approve", id = A1, digest = "0000" })
	eq(#tool(w, "approve"), 0, "another patch's")
	eq(w.toasts[#w.toasts].text, "The proposal changed since it was shown: review it again", "said")
	ask(b, { op = "reject", id = A1, digest = digest, text = "  " })
	eq(#tool(w, "approve"), 0, "no reason")
	ask(b, { op = "approve", id = P1, digest = digest })
	eq(w.toasts[#w.toasts].text, "That item has no proposal now", "not a proposal")
	ask(b, { op = "approve", id = A1, digest = digest })
	same({ table.unpack(tool(w, "approve")[1].argv, 3) }, { "approve", "a1", "--patch", digest }, "Approve")
	w.reply(tool(w, "approve")[1], { status = 0, stdout = "Applied a1's change to main." })
	w.flush()
	eq(w.toasts[#w.toasts].text, "Applied a1's change to main.", "its message")
	ask(b, { op = "reject", id = A1, digest = digest, text = "Too broad" })
	eq(#tool(w, "approve"), 1, "sent: nothing more until a later poll lists it")
	has(w.toasts[#w.toasts].text, "That's already sent", "said")
end)

case("Reject runs roundhouse approve --reject with the reason", function(w)
	local _, b = host(w)
	local digest = decode(FIXTURES["need-whole"]).targets[A1].proposal.digest
	ask(b, { op = "reject", id = A1, digest = digest, text = "Too broad" })
	same({ table.unpack(tool(w, "approve")[1].argv, 3) }, { "approve", "a1", "--reject", "-m", "Too broad", "--patch", digest }, "Reject")
	eq(tool(w, "approve")[1].cwd, ALPHA, "in alpha")
	w.reply(tool(w, "approve")[1], { status = 0 })
	w.flush()
end)

case("Unblock with agent, Walk me through all and Plan with agent open their agent through the block's own command", function(w)
	local _, b = host(w)
	ask(b, { op = "unblock", id = P1 })
	ask(b, { op = "walk", id = BH2 })
	ask(b, { op = "plan", id = S1 })
	same({ table.unpack(tool(w, "unblock")[1].argv, 3) }, { "unblock", "p1" }, "Unblock")
	eq(tool(w, "unblock")[1].cwd, ALPHA, "in alpha")
	same({ table.unpack(tool(w, "unblock")[2].argv, 3) }, { "unblock", "--all" }, "Walk me through all")
	eq(tool(w, "unblock")[2].cwd, BETA, "in beta")
	same({ table.unpack(tool(w, "plan")[1].argv, 3) }, { "plan", "s1" }, "Plan")
	ask(b, { op = "plan", id = P1 })
	eq(w.toasts[#w.toasts].text, "That item has nothing to plan now", "refused")
	ask(b, { op = "walk", id = O5 })
	eq(w.toasts[#w.toasts].text, "That item has no agent to walk you through it now", "refused")
	eq(#tool(w, "unblock") + #tool(w, "plan"), 3, "nothing more")
	eq(b.state.sel, nil, "the block's selection untouched")
	for _, c in { tool(w, "unblock")[1], tool(w, "unblock")[2], tool(w, "plan")[1] } do
		w.reply(c, { status = 0, stdout = '{"block":9}' })
	end
	w.flush()
end)

case("what the window half hands over is what the dashboard runs", function(w)
	local side = fake.world(fake.sources.packages[SIDEBAR])
	local m = scene(side, "need", nil, true)
	m.click(row(P1))
	m.type(item() .. "/answer/field", "Keep it")
	m.click(item() .. "/answer/buttons/reply")
	local _, b = host(w)
	b.event(side.events[1].ev)
	same({ table.unpack(tool(w, "reply")[1].argv, 3) }, { "reply", "p1", "-m", "Keep it" }, "the reply ran")
	w.reply(tool(w, "reply")[1], { status = 0 })
	w.flush()
end)
