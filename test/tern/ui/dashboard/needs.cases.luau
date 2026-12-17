--!strict
-- The roundhouse.loops block's Needs you inbox (tern/ui/dashboard/needs.luau) on the fake SDK, with the host (tern/host/dashboard.luau and
-- tern/host/shell.luau) holding the watcher's answer and running what the UI sends with the block's own inbox code: filters and
-- counts, grouping and project scoping, every kind of item, structured questions with options, custom replies, a reply
-- bound to the question it was typed on, proposals with their diffs and the in-place Approve and Reject, holds, Plan, Unblock and Walk me
-- through all; Show tab, Evidence and Open issue; busy, sent, failed and retried; drafts through new answers, IME and
-- multiline input; identical issue ids in two projects; removal, reopening, the events checked and the bounds.
-- FIXTURES `need*` are real towerView answers (test/tern/ui/dashboard/needs.fixtures.js).
local fake, FIXTURES = ...
local case, eq, same, yes, has, lacks = fake.case, fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local decode, encode = fake.jsonDecode, fake.jsonEncode

local ALPHA, BETA = "/r/alpha", "/r/beta"
local ALL = "shell/body/page/inbox" -- the Overview's Needs you
local TAB = "shell/body/page/tab/inbox" -- a project's Needs you tab

local function part(s: string): string
	return (string.gsub(s, "/", "%%2F"))
end
local Q1, P1, A1, S1, R7, O5, O6 = "ask /r/alpha#q1", "ask /r/alpha#p1", "ask /r/alpha#a1", "ask /r/alpha#s1", "run r7", "run o5", "run o6"
local BQ1, BH2 = "ask /r/beta#q1", "ask /r/beta#h2"

-- The host with alpha and beta listed, the block (pane 5) opened on Needs you and the watcher's first answer `fixture`.
-- Returns the block's mount and the block.
local function scene(w: any, fixture: string): (any, any)
	w.respond(function(call)
		return if table.find(call.argv, "supervise") then { status = 0, stdout = '{"projects":[]}' } else nil
	end)
	w.kv.set("projects", { { path = ALPHA, slots = 4, run = true }, { path = BETA, slots = 1, run = true } })
	w.kv.set("dashboard", { entry = "needs", tab = "needs", rail = 2400 })
	w.load("host")
	local b = w.open(5)
	w.flush()
	w.say(w.children[1], FIXTURES[fixture])
	return b.mount, b
end

-- The watcher's next answer.
local function answer(w: any, fixture: string)
	w.say(w.children[1], FIXTURES[fixture])
	w.flush()
end

-- The whole answer as a poll started at gen `at` answers it.
local function answerAt(w: any, at: number)
	local a = decode(FIXTURES.need)
	a.at = at
	w.say(w.children[1], encode(a))
	w.flush()
end

-- Answers every process still open (a reply a case never finishes), so the case may end.
local function settle(w: any)
	for _, c in w.calls do
		if not c.answered then
			w.reply(c, { status = 0, stdout = '{"block":9}' })
		end
	end
	w.flush()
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

-- The `roundhouse <verb>` runs the host started, in order.
local function tool(w: any, verb: string): { any }
	local out = {}
	for _, c in w.calls do
		if c.argv[3] == verb then
			table.insert(out, c)
		end
	end
	return out
end

-- A run's command after the tool's own path.
local function args(c: any): { string }
	return { table.unpack(c.argv, 3) }
end

-- The targets the block asked its window to open.
local function opens(w: any): { string }
	local out = {}
	for _, e in w.events do
		if e.open then
			table.insert(out, e.open)
		end
	end
	return out
end

-- A need event as the UI sends it, delivered to the block.
local function need(b: any, req: any)
	b.event({ key = "x", ev = "need", value = encode(req) })
end

-- What a reply to row id is typed against in fixture's answer (its target's asks), as the UI sends it.
local function asks(id: string, fixture: string?): string
	return decode(FIXTURES[fixture or "need"]).shellNeeds.targets[id].asks
end

-- The shell's work as the model hands it to the UI.
local function work(b: any): any
	return b.mount.model.work
end

-- ---- the list: filters, counts, grouping, scope

case("Needs you lists every project's items under its name, with the filters and their counts; nothing runs", function(w)
	local m = scene(w, "need")
	has(textOf(m.node(ALL .. "/head")), "8 items · oldest 11m All 8 Questions 5 Proposals 1", "its count line and filters")
	same(rows(m), { part(Q1), part(P1), part(A1), part(S1), part(O5), part(O6), part(BQ1), part(BH2) }, "every durable item, in towerView's order: r7's live ask is its session's state, not a row")
	has(textOf(m.node(`{ALL}/body/list/g {part(ALPHA)}/name`)), "alpha", "alpha's heading")
	has(textOf(m.node(`{ALL}/body/list/g {part(BETA)}/name`)), "beta", "beta's")
	has(textOf(m.node(row(Q1))), "question Name the command q1 6m", "its kind, title, id and age")
	has(textOf(m.node(row(Q1))), "alpha · q1 · Should the new command be called sync or pull?", "project · issue · why")
	has(textOf(m.node(row(BQ1))), "question Beta's own q1 q1", "beta's q1: the same id, its own row")
	has(textOf(m.node(ALL .. "/body/item")), "Select an item to answer it", "nothing selected")
	eq(m.node(ALL .. "/body").split.bp, 4000, "the list beside the item, a divider between them")
	eq(#w.calls, 0, "drawing runs nothing")
	eq(#w.events, 0, "nor sends anything")
end)

case("the filter shows its kind alone; a project's tab shows its own items, counted as its own", function(w)
	local m = scene(w, "need")
	m.click(ALL .. "/head/filter/proposals")
	same(rows(m), { part(A1) }, "Proposals")
	m.click(ALL .. "/head/filter/questions")
	eq(#rows(m), 5, "Questions: the questions alone")
	m.click(ALL .. "/head/filter/all")
	eq(#rows(m), 8, "All")
	m.click("shell/body/rail/" .. part(BETA))
	m.click("shell/body/page/tabs/needs")
	has(textOf(m.node(TAB .. "/head")), "2 items · oldest 5m All 2 Questions 2 Proposals 0", "beta's own count")
	same(rows(m, TAB), { part(BQ1), part(BH2) }, "beta's alone, no heading")
	m.click(row(BQ1, BETA))
	has(textOf(m.node(item(TAB))), "Beta's own q1 question q1", "beta's q1")
	has(textOf(m.node(item(TAB))), "Which name should beta's parser use?", "its own question")
end)

-- ---- questions, custom replies and the agent's answer

case("a structured question: its options with consequences, the recommended one marked, why and context; a pick or Something else… is the reply, sent once", function(w)
	local m, b = scene(w, "need")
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
	eq(#tool(w, "reply"), 1, "one reply run")
	same(args(tool(w, "reply")[1]), { "reply", "q1", "-m", "Neither: call it fetch" }, "the typed answer, run")
	eq(tool(w, "reply")[1].cwd, ALPHA, "in alpha")
	eq(m.node(reply).attrs.disabled, "true", "busy: a second press can't send")
	eq(m.node(reply).attrs["aria-busy"], "true", "it says so")
	need(b, { op = "reply", id = Q1, text = "again", ask = asks(Q1) })
	eq(#tool(w, "reply"), 1, "the same request on its way is refused")
	eq(w.toasts[#w.toasts].text, "That's already on its way", "said")
	settle(w)
end)

case("a prose question's reply is multiline; ⌘↵ sends it; a pick of an option alone sends the option's answer", function(w)
	local m = scene(w, "need")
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
	same(args(tool(w, "reply")[1]), { "reply", "p1", "-m", "Keep it.\nBut rename it to --legacy." }, "both lines")
	m.click(row(Q1))
	m.click(item() .. "/ask/1")
	m.click(item() .. "/answer/buttons/reply")
	same(args(tool(w, "reply")[2]), { "reply", "q1", "-m", "sync" }, "the picked option's answer")
	settle(w)
end)

case("a reply typed before its question changed waits, its draft kept: cleared, it answers what's asked now", function(w)
	local m = scene(w, "need")
	m.click(row(P1))
	local field, reply = item() .. "/answer/field", item() .. "/answer/buttons/reply"
	m.type(field, "Keep it.")
	answer(w, "need-asks")
	has(textOf(m.node(item() .. "/message/body")), "Keep the old flag, or drop it now?", "the new question shows")
	eq(m.node(field).value, "Keep it.", "the draft kept")
	eq(m.node(reply).attrs.disabled, "true", "Reply waits")
	has(textOf(m.node(item() .. "/answer/off")), "What it asks changed since you typed", "and says why")
	m.focus(field)
	m.press("cmd+enter")
	eq(#tool(w, "reply"), 0, "⌘↵ sends nothing either")
	m.type(field, "")
	m.type(field, "Drop it.")
	eq(m.node(reply).attrs.disabled, nil, "a draft begun on the new question sends")
	m.click(reply)
	same(args(tool(w, "reply")[1]), { "reply", "p1", "-m", "Drop it." }, "the new answer")
	settle(w)
end)

case("a reply passes on the hold it was typed against; the same words held again refuse it, before a poll or after, the draft kept and the question refreshed", function(w)
	local m, b = scene(w, "need-hold")
	m.click(row(P1))
	local field, reply = item() .. "/answer/field", item() .. "/answer/buttons/reply"
	m.type(field, "Keep it.")
	m.click(reply)
	same(args(tool(w, "reply")[1]), { "reply", "p1", "--hold", "0123456789abcdef", "-m", "Keep it." }, "the hold it was typed against, passed on")
	-- held again before any poll saw it: the command refuses the reply
	w.reply(tool(w, "reply")[1], { status = 2, stderr = "p1 asks something else now than what you replied to (a new question, or the same one asked again): nothing posted. Read what it asks now, then reply.\n" })
	w.flush()
	has(textOf(m.node(item() .. "/answer/error")), "asks something else now", "the refusal shown")
	eq(m.node(field).value, "Keep it.", "the draft kept")
	-- the next poll lists the new hold: the same words, but the draft is bound to the old one
	answer(w, "need-held")
	has(textOf(m.node(item() .. "/message/body")), "Keep the old flag?", "the same words")
	eq(m.node(field).value, "Keep it.", "the draft still kept")
	has(textOf(m.node(item() .. "/answer/off")), "What it asks changed since you typed", "says it's stale")
	eq(m.node(reply).attrs.disabled, "true", "Reply waits")
	need(b, { op = "reply", id = P1, text = "Keep it.", ask = asks(P1, "need-hold") })
	eq(#tool(w, "reply"), 1, "a request typed against the old hold runs nothing")
	eq(w.toasts[#w.toasts].text, "What it asks changed since you typed: read it again, then send", "said")
	m.type(field, "")
	m.type(field, "Drop it.")
	m.click(reply)
	same(args(tool(w, "reply")[2]), { "reply", "p1", "--hold", "fedcba9876543210", "-m", "Drop it." }, "the new answer, on the new hold")
	settle(w)
end)

case("a draft stays through new answers and is never written back over what's being typed, IME composition included", function(w)
	local m = scene(w, "need")
	m.click(row(P1))
	local field = item() .. "/answer/field"
	-- an IME composing: the field reports each step; a new answer arrives in the middle
	m.type(field, "こ")
	m.type(field, "こん")
	local sets = m.node(field).fields or 0
	answer(w, "need-replaced")
	m.type(field, "こんにちは")
	answer(w, "need")
	eq(m.node(field).value, "こんにちは", "the composed text")
	eq(m.node(field).fields or 0, sets, "never set again over what was typed")
	m.click(row(BQ1))
	eq(m.node(item() .. "/answer/field").value, "", "beta's q1 has its own draft")
	m.type(item() .. "/answer/field", "beta's answer")
	m.click(row(P1))
	eq(m.node(field).value, "こんにちは", "p1's kept")
	m.click(item() .. "/answer/buttons/reply")
	same(args(tool(w, "reply")[1]), { "reply", "p1", "-m", "こんにちは" }, "sent as composed")
	m.click(row(BQ1))
	m.click(item() .. "/answer/buttons/reply")
	same(args(tool(w, "reply")[2]), { "reply", "q1", "-m", "beta's answer" }, "beta's own id, its own text")
	eq(tool(w, "reply")[2].cwd, BETA, "in beta")
	settle(w)
end)

-- ---- proposals

case("a proposal: its facts, a card per file with its diff a line each; Approve asks in place, Cancel and Esc send nothing, Approve runs the patch shown", function(w)
	local m = scene(w, "need")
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
	eq(#tool(w, "approve"), 0, "nothing run")
	m.click(approve)
	m.click(it .. "/answer/confirm/actions/go")
	local digest = decode(FIXTURES.need).shellNeeds.targets[A1].proposal.digest
	eq(#tool(w, "approve"), 1, "one run")
	same(args(tool(w, "approve")[1]), { "approve", "a1", "--patch", digest }, "the patch shown")
	eq(m.node(approve).attrs.disabled, "true", "busy")
	settle(w)
end)

case("Reject sends its reason with the patch shown; a strip whose proposal changed closes saying so, and the old patch's decision is refused", function(w)
	local m, b = scene(w, "need")
	m.click(row(A1))
	local it = item()
	m.type(it .. "/answer/field", "Too broad")
	m.click(it .. "/answer/buttons/reject")
	has(textOf(m.node(it .. "/answer/confirm")), "Reject a1's proposal?", "it asks")
	local old = decode(FIXTURES.need).shellNeeds.targets[A1].proposal.digest
	answer(w, "need-replaced")
	eq(m.node(it .. "/answer/confirm"), nil, "the strip closed")
	has(textOf(m.node(it .. "/answer/noted")), "The proposal changed: review it again before you decide", "saying why")
	need(b, { op = "approve", id = A1, digest = old })
	eq(#tool(w, "approve"), 0, "the old patch's Approve goes nowhere")
	eq(w.toasts[#w.toasts].text, "The proposal changed since it was shown: review it again", "said")
	has(textOf(m.node(it .. "/patch1/diff")), "+another line", "the new patch shown")
	m.click(it .. "/answer/buttons/reject")
	m.click(it .. "/answer/confirm/actions/go")
	local new = decode(FIXTURES["need-replaced"]).shellNeeds.targets[A1].proposal.digest
	same(args(tool(w, "approve")[1]), { "approve", "a1", "--reject", "-m", "Too broad", "--patch", new }, "the reason and the new patch")
	eq(tool(w, "approve")[1].cwd, ALPHA, "in alpha")
	settle(w)
end)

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
end)

-- ---- holds, alerts, plan and agents

case("holds and alerts: a blocked run's steps, a stuck session's alert pointing at its tab; Plan, Unblock and Walk me through all run", function(w)
	local m, b = scene(w, "need")
	m.click(row(O6))
	has(textOf(m.node(item() .. "/clear")), "blocked: claim intent left by a crashed loop", "why it's held")
	yes(#m.node(item() .. "/clear/steps").children > 1, "the steps that clear it")
	eq(m.node(item() .. "/answer"), nil, "nothing to answer")
	m.click(row(O5))
	has(textOf(m.node(item() .. "/alert")), "o5 looks stuck: no activity from its agent for a while", "the alert")
	has(textOf(m.node(item() .. "/note")), "in its tab", "where to answer it")
	yes(m.node(item() .. "/acts/show-tab"), "Show tab")
	m.click(row(S1))
	m.click(item() .. "/acts/plan")
	m.click(row(P1))
	has(textOf(m.node(item() .. "/acts")), "Unblock with agent Walk me through all 2", "two questions in alpha")
	m.click(item() .. "/acts/unblock")
	m.click(row(BH2))
	m.click(item() .. "/acts/walk")
	same(args(tool(w, "plan")[1]), { "plan", "s1" }, "Plan")
	same(args(tool(w, "unblock")[1]), { "unblock", "p1" }, "Unblock")
	same(args(tool(w, "unblock")[2]), { "unblock", "--all" }, "Walk me through all")
	eq(tool(w, "unblock")[2].cwd, BETA, "in beta")
	m.click(row(O5))
	eq(m.node(item() .. "/acts/plan"), nil, "no Plan where nothing is planned")
	need(b, { op = "plan", id = P1 })
	eq(w.toasts[#w.toasts].text, "That item has nothing to plan now", "refused")
	need(b, { op = "reply", id = A1, text = "yes" })
	eq(w.toasts[#w.toasts].text, "That item takes no reply", "refused")
	eq(#tool(w, "plan") + #tool(w, "unblock"), 3, "nothing more")
	settle(w)
end)

case("Show tab, Evidence and Open issue run here, each in its own project: one issue id in two projects opens its own", function(w)
	w.respond(function(call)
		if call.argv[1] == "open" then
			return { status = 0 }
		elseif call.argv[5] == "ui" then
			return { status = 0, stdout = encode({ url = `http://127.0.0.1:7777/{call.cwd}/{call.argv[6]}` }) }
		end
		return nil
	end)
	table.insert(w.panes, 31) -- o5's agent tab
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
	same(opens(w), { "roundhouse://browse/http://127.0.0.1:7777//r/beta/q1" }, "its web UI opened beside")
	m.click(row(O5))
	m.click(item() .. "/acts/show-tab")
	same(opens(w)[2], "roundhouse://focus/31", "its session's tab")
	eq(#tool(w, "reply") + #tool(w, "answer"), 0, "no answer run for these")
end)

-- ---- busy, sent, failed, removed

case("an answer on its way: its buttons busy; sent, its row hides, the next takes its place and the draft goes; a failure keeps the draft and says why, and Reply retries", function(w)
	local m, b = scene(w, "need")
	m.click(row(P1))
	local field, reply = item() .. "/answer/field", item() .. "/answer/buttons/reply"
	m.type(field, "Keep it")
	m.click(reply)
	eq(#tool(w, "reply"), 1, "run")
	eq(m.node(reply).attrs["aria-busy"], "true", "running there")
	eq(m.node(item() .. "/acts/unblock").attrs.disabled, "true", "its agents wait too")
	w.reply(tool(w, "reply")[1], { status = 1, stderr = "roundhouse reply: kata is locked\n" })
	w.flush()
	has(textOf(m.node(item() .. "/answer/error")), "kata is locked", "why it failed")
	eq(m.node(field).value, "Keep it", "the draft kept")
	m.click(reply)
	eq(#tool(w, "reply"), 2, "Reply again retries")
	w.reply(tool(w, "reply")[2], { status = 0, stdout = "Replied." })
	w.flush()
	lacks(table.concat(rows(m), " "), part(P1), "sent: hidden until a later poll")
	eq(rows(m)[2], part(A1) .. " *", "the next one selected in its place")
	eq(work(b).needs[P1].sent, true, "sent in the work")
	answerAt(w, 1e9)
	m.click(row(P1))
	eq(m.node(field).value, "", "its draft went with it")
end)

case("an item answered elsewhere goes, its selection to the next; a request naming it is refused; a malformed event does nothing", function(w)
	local m, b = scene(w, "need")
	m.click(row(Q1))
	m.click(item() .. "/ask/1")
	answer(w, "need-gone")
	eq(m.node(row(Q1)), nil, "q1 gone")
	eq(rows(m)[1], part(P1) .. " *", "p1 in its place")
	need(b, { op = "reply", id = Q1, text = "sync" })
	eq(w.toasts[#w.toasts].text, "That item is no longer listed", "refused")
	for _, v in { "nope", encode({ op = "reply" }), encode({ id = P1 }), encode({ op = "reply", id = P1, text = "  " }), encode({ op = "rm", id = P1 }), encode({ op = "reply", id = "ask /etc#x", text = "hi" }) } do
		b.event({ key = "x", ev = "need", value = v })
	end
	eq(#tool(w, "reply"), 0, "nothing run")
	eq(#w.calls, 0, "nothing ran")
end)

-- ---- keys, narrow, reopen, bounds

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
end)

case("a reopened block starts the inbox afresh from what's kept: nothing pending is run again; no confirm strip carries over", function(w)
	local m, b = scene(w, "need")
	m.click(row(A1))
	m.click(item() .. "/answer/buttons/approve")
	m.click(row(P1))
	m.type(item() .. "/answer/field", "half")
	w.close(5)
	local b2 = w.open(5, nil, b.saved)
	w.flush()
	m = b2.mount
	yes(m.node(ALL .. "/body/list"), "on Needs you again (kept)")
	m.click(row(A1))
	eq(m.node(item() .. "/answer/confirm"), nil, "no strip carried over")
	eq(#tool(w, "approve") + #tool(w, "reply"), 0, "nothing run by the reopening")
end)

case("a large answer draws what it holds and says how many it left out", function(w)
	local m = scene(w, "need-big")
	has(textOf(m.node(ALL .. "/body/list/more")), "more not shown", "what the answer left out")
end)

-- ---- the host runs what the UI sends, with its own inbox code

case("a reply runs roundhouse reply in its own project: busy in the work while it runs, sent after, hidden until a later poll; once at a time; one typed against another question runs nothing", function(w)
	local _, b = scene(w, "need")
	need(b, { op = "reply", id = Q1, text = "sync", ask = "0123456789abcdef" })
	eq(#tool(w, "reply"), 0, "typed against a question it no longer asks: nothing run")
	eq(w.toasts[#w.toasts].text, "What it asks changed since you typed: read it again, then send", "said")
	need(b, { op = "reply", id = Q1, text = "sync" })
	eq(#tool(w, "reply"), 0, "nor one that names no question")
	need(b, { op = "reply", id = Q1, text = "sync", ask = asks(Q1) })
	local r = tool(w, "reply")
	eq(#r, 1, "one reply")
	same(args(r[1]), { "reply", "q1", "-m", "sync" }, "the block's command")
	eq(r[1].cwd, ALPHA, "in alpha")
	eq(work(b).needs[Q1].busy, true, "busy in the work")
	need(b, { op = "reply", id = Q1, text = "sync", ask = asks(Q1) })
	eq(#tool(w, "reply"), 1, "a second one while it runs is refused")
	eq(w.toasts[#w.toasts].text, "That's already on its way", "said")
	need(b, { op = "reply", id = BQ1, text = "beta's", ask = asks(BQ1) })
	eq(tool(w, "reply")[2].cwd, BETA, "beta's q1 in beta")
	same(args(tool(w, "reply")[2]), { "reply", "q1", "-m", "beta's" }, "its own")
	w.reply(r[1], { status = 0, stdout = "Replied." })
	w.flush()
	answerAt(w, 1) -- the answer to a poll started before it went
	eq(work(b).needs[Q1].sent, true, "sent")
	need(b, { op = "reply", id = Q1, text = "sync", ask = asks(Q1) })
	eq(#tool(w, "reply"), 2, "nothing more while it's hidden")
	yes(w.toasts[#w.toasts].text ~= "", "said")
	answerAt(w, 1e9) -- a poll started after it
	eq(work(b).needs[Q1], nil, "shown again if it still waits")
	w.reply(tool(w, "reply")[2], { status = 1, stderr = "kata: locked\n" })
	w.flush()
	has(work(b).needs[BQ1].error, "kata: locked", "a failure says why")
end)

case("Approve and Reject run roundhouse approve with the patch shown; a replaced patch, a blank reason or no proposal runs nothing", function(w)
	local _, b = scene(w, "need")
	local digest = decode(FIXTURES.need).shellNeeds.targets[A1].proposal.digest
	need(b, { op = "approve", id = A1, digest = "0000" })
	eq(#tool(w, "approve"), 0, "another patch's")
	eq(w.toasts[#w.toasts].text, "The proposal changed since it was shown: review it again", "said")
	need(b, { op = "reject", id = A1, digest = digest, text = "  " })
	eq(#tool(w, "approve"), 0, "no reason")
	need(b, { op = "approve", id = P1, digest = digest })
	eq(w.toasts[#w.toasts].text, "That item has no proposal now", "not a proposal")
	need(b, { op = "approve", id = A1, digest = digest })
	same(args(tool(w, "approve")[1]), { "approve", "a1", "--patch", digest }, "Approve")
	w.reply(tool(w, "approve")[1], { status = 0, stdout = "Applied a1's change to main." })
	w.flush()
	eq(w.toasts[#w.toasts].text, "Applied a1's change to main.", "its message")
	need(b, { op = "reject", id = A1, digest = digest, text = "Too broad" })
	eq(#tool(w, "approve"), 1, "sent: nothing more until a later poll lists it")
end)

case("Reject runs roundhouse approve --reject with the reason", function(w)
	local _, b = scene(w, "need")
	local digest = decode(FIXTURES.need).shellNeeds.targets[A1].proposal.digest
	need(b, { op = "reject", id = A1, digest = digest, text = "Too broad" })
	same(args(tool(w, "approve")[1]), { "approve", "a1", "--reject", "-m", "Too broad", "--patch", digest }, "Reject")
	eq(tool(w, "approve")[1].cwd, ALPHA, "in alpha")
	settle(w)
end)

case("Unblock with agent, Walk me through all and Plan with agent open their agent through the block's own command", function(w)
	local _, b = scene(w, "need")
	need(b, { op = "unblock", id = P1 })
	need(b, { op = "walk", id = BH2 })
	need(b, { op = "plan", id = S1 })
	same(args(tool(w, "unblock")[1]), { "unblock", "p1" }, "Unblock")
	eq(tool(w, "unblock")[1].cwd, ALPHA, "in alpha")
	same(args(tool(w, "unblock")[2]), { "unblock", "--all" }, "Walk me through all")
	eq(tool(w, "unblock")[2].cwd, BETA, "in beta")
	same(args(tool(w, "plan")[1]), { "plan", "s1" }, "Plan")
	need(b, { op = "plan", id = P1 })
	eq(w.toasts[#w.toasts].text, "That item has nothing to plan now", "refused")
	need(b, { op = "walk", id = O5 })
	eq(w.toasts[#w.toasts].text, "That item has no agent to walk you through it now", "refused")
	eq(#tool(w, "unblock") + #tool(w, "plan"), 3, "nothing more")
	settle(w)
end)

-- ---- Needs you rows from a whole tower answer
-- (in a block of its own: it keeps the scene helpers it was written with)
do
local case, eq, same, yes, has, lacks = fake.case, fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local decode = fake.jsonDecode

local DIR = "/r/alpha"

-- The host half loaded with one listed project and a block open in pane 5, its watcher started and the tower
-- answer `fixture` drawn: (block, watcher). A running loop's preview (`roundhouse --dry-run --json`) answers that it
-- can't: these cases aren't about it.
local function hostScene(w: any, fixture: string): (any, any)
	w.respond(function(call)
		return if table.find(call.argv, "--dry-run") then { status = 1, stdout = '{"error":"no preview here"}' } else nil
	end)
	w.kv.set("projects", { { path = DIR } })
	w.load("host")
	local b = w.open(5)
	w.flush() -- the watcher starts on the next tick
	eq(#w.children, 1, "watchers started")
	local watcher = w.children[1]
	same({ watcher.argv[3], watcher.argv[4] }, { "tower", "--watch" }, "the watcher's command")
	yes(table.find(watcher.argv, DIR), "the watcher is given the listed project")
	w.say(watcher, FIXTURES[fixture])
	return b, watcher
end

case("Needs you lists the answer's question; a waiting agent's live ask is its session's state, not a row", function(w)
	local b = hostScene(w, "running")
	lacks(b.mount.text(), "Red or blue?", "the Overview")
	b.event({ ev = "action", act = "item", value = "ask /r/alpha#q1" })
	local main = b.mount.text()
	for _, t in { "Which colour?", "Red or blue?" } do
		has(main, t, "the Needs you inbox")
	end
	lacks(main, "Proceed?", "the live ask isn't a need")
end)
end

-- ---- a Needs you row's right-click menu
-- (in a block of its own: it keeps the scene helpers it was written with)
do
local case, eq, same, yes, has = fake.case, fake.eq, fake.same, fake.yes, fake.has

local ALPHA = "/r/alpha"

-- The host with alpha and beta listed (and gamma), the block (pane 5) opened on `entry`'s `tab` and the watcher's first
-- answer `fixture`; `more` answers the other processes. Returns the block's mount.
local function scene(w: any, fixture: string, entry: string, tab: string, more: ((any) -> any?)?): any
	w.respond(function(call)
		if table.find(call.argv, "supervise") then
			return { status = 0, stdout = '{"projects":[]}' }
		end
		return if more then more(call) else nil
	end)
	w.kv.set("projects", { { path = ALPHA, slots = 4, run = true }, { path = "/r/beta", slots = 1, run = true }, { path = "/r/gamma" } })
	w.kv.set("dashboard", { entry = entry, tab = tab, rail = 2400 })
	w.load("host")
	local b = w.open(5)
	w.flush()
	w.say(w.children[1], FIXTURES[fixture])
	w.flush()
	return b.mount
end

-- The watcher's next answer.
local function answer(w: any, fixture: string)
	w.say(w.children[1], FIXTURES[fixture])
	w.flush()
end

-- The targets the block asked its window to open.
local function opens(w: any): { string }
	local out = {}
	for _, e in w.events do
		if e.open then
			table.insert(out, e.open)
		end
	end
	return out
end

-- Answers every process still open, so the case may end.
local function settle(w: any)
	for _, c in w.calls do
		if not c.answered then
			w.reply(c, { status = 0, stdout = '{"block":9}' })
		end
	end
	w.flush()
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

local function labels(menu: any): { string }
	local out = {}
	for _, r in menu.rows do
		table.insert(out, r.label)
	end
	return out
end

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
	return scene(w, "need", "needs", "needs")
end

-- The `roundhouse <verb>` runs the host started.
local function tool(w: any, verb: string): { any }
	local out = {}
	for _, c in w.calls do
		if c.argv[3] == verb then
			table.insert(out, c)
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
	m.event(needRow(O5), "contextmenu")
	same(labels(m.menus[needRow(O5)]), { "Show tab", "Open issue" }, "a stuck session with a tab")
	m.pick(needRow(O5), "")
	m.event(needRow(A1), "contextmenu")
	same(labels(m.menus[needRow(A1)]), { "Open issue", "Reject…", "Approve…" }, "a proposal")
	yes(m.menus[needRow(A1)].rows[2].disabled, "Reject waits for a reason, as its button does")
	yes(not m.menus[needRow(A1)].rows[3].disabled, "Approve doesn't")
	eq(#w.events, 0, "nothing sent by opening")
end)

case("a Needs you row's choices send what its buttons send; Approve… and Reject… only open the in-place strip", function(w)
	table.insert(w.panes, 31) -- o5's agent tab
	local m = needScene(w)
	m.event(needRow(P1), "contextmenu")
	m.pick(needRow(P1), "unblock")
	m.event(needRow(Q1), "contextmenu")
	m.pick(needRow(Q1), "walk")
	m.event(needRow(S1), "contextmenu")
	m.pick(needRow(S1), "plan")
	same({ table.unpack(tool(w, "unblock")[1].argv, 3) }, { "unblock", "p1" }, "Unblock ran")
	same({ table.unpack(tool(w, "unblock")[2].argv, 3) }, { "unblock", "--all" }, "Walk me through all ran")
	same({ table.unpack(tool(w, "plan")[1].argv, 3) }, { "plan", "s1" }, "Plan ran")
	m.event(needRow(O5), "contextmenu")
	m.pick(needRow(O5), "show-tab")
	same(opens(w), { "roundhouse://focus/31" }, "Show tab: its session's tab")
	m.event(needRow(A1), "contextmenu")
	m.pick(needRow(A1), "approve")
	local it = ALL .. "/body/item/need"
	has(textOf(m.node(it .. "/answer/confirm")), "Approve a1's proposal?", "it asks")
	eq(m.focused, it .. "/answer/confirm/actions/go", "Approve focused")
	eq(#tool(w, "approve"), 0, "nothing run by the menu")
	m.press("escape")
	m.type(it .. "/answer/field", "Too broad")
	m.event(needRow(A1), "contextmenu")
	yes(not m.menus[needRow(A1)].rows[2].disabled, "Reject is on with a reason")
	m.pick(needRow(A1), "reject")
	has(textOf(m.node(it .. "/answer/confirm")), "Reject a1's proposal?", "Reject asks")
	eq(#tool(w, "approve"), 0, "still nothing run")
	m.click(it .. "/answer/confirm/actions/go")
	eq(table.find(tool(w, "approve")[1].argv, "--reject") ~= nil, true, "only the strip's button runs it")
	settle(w)
end)

case("a Needs you row's menu for a row that left the list sends nothing", function(w)
	local m = needScene(w)
	m.event(needRow(Q1), "contextmenu")
	-- its answer went elsewhere: the row is gone
	answer(w, "need-gone")
	eq(m.node(needRow(Q1)), nil, "its row is gone")
	pcall(m.pick, needRow(Q1), "unblock")
	eq(#tool(w, "unblock"), 0, "nothing ran")
end)

-- ⌥←/⌥→ on the Needs divider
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
	answer(w, "need")
	eq(m.node(body).split.bp, 7000, "kept through a new answer")
	m.event(body, "resize", "0.5")
	m.press("alt+left")
	eq(m.node(body).split.bp, 4500, "from where a drag left it")
end)
end
