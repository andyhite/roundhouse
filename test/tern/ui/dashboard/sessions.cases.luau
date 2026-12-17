--!strict
-- The roundhouse.loops block's Sessions tab (tern/ui/dashboard/sessions.luau) and session inspector (tern/ui/dashboard/session-sheet.luau) on the fake
-- SDK, with the host (tern/host/dashboard.luau) holding the watcher's answer and running what a press asks for: every kind of
-- card, identity through reorder, Recent's pages, the keys, the inspector's parts (lifecycle, cost, model and fallback,
-- context, subagents, tool steps, alerts, recovery steps), Evidence, Show tab, the guarded live answer, the confirmed Stop
-- session and its races, active-to-recent, absent metrics, long model names, narrow Back, drafts per session, the events
-- checked, and the bound. The diagnostic report's review and Copy are in the same file's last cases.
-- FIXTURES `ses*` and `rep*` are real towerView answers (test/tern/ui/dashboard/sessions.fixtures.js).
local fake, FIXTURES = ...
local case, eq, same, yes, has, lacks = fake.case, fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local decode = fake.jsonDecode

local ALPHA, BETA, GAMMA = "/r/alpha", "/r/beta", "/r/gamma"
local TOOL = "/plugin/bin/roundhouse"
local SES = "shell/body/page/tab/sessions"
local LIST = SES .. "/body/list"
local RUN = LIST .. "/running"
local RECENT = LIST .. "/recent"
local SHEET = SES .. "/body/sheet"
local DETAIL = SHEET .. "/session"

-- The host with the projects listed and the watcher's first answer `fixture`, the block (pane 5) opened on dir's Sessions
-- tab (alpha's by default), pane 11 open as a1's tab: (the block's mount, the block).
local function scene(w: any, fixture: string, dir: string?): (any, any)
	w.respond(function(call)
		return if table.find(call.argv, "supervise") then { status = 0, stdout = '{"projects":[]}' } else nil
	end)
	w.kv.set("projects", { { path = ALPHA }, { path = BETA }, { path = GAMMA } })
	w.kv.set("dashboard", { entry = dir or ALPHA, tab = "sessions", rail = 2400 })
	table.insert(w.panes, 11)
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

-- The cards of a group drawn, each its id (+ " -" disabled, " *" selected), in order.
local function cards(m: any, group: string): { string }
	local out = {}
	for _, c in m.node(group).children do
		if c.attrs.role == "option" then
			table.insert(out, string.match(c.key, "[^/]+$") .. (if c.attrs["aria-disabled"] then " -" else "") .. (if c.attrs["aria-selected"] == "true" then " *" else ""))
		end
	end
	return out
end

local function card(id: string): string
	return `{RUN}/{id}`
end

local function done(id: string): string
	return `{RECENT}/{id}`
end

-- The tool's runs, each its arguments after `bun <tool>`, joined with spaces.
local function runs(w: any): { string }
	local out = {}
	for _, c in w.calls do
		if c.argv[1] == "bun" and c.argv[2] == TOOL then
			table.insert(out, table.concat(c.argv, " ", 3))
		end
	end
	return out
end

-- ---- the cards

case("the Sessions tab draws every kind of card in towerView's order, the held line and Recent's first page; nothing runs", function(w)
	local m = scene(w, "ses")
	same(cards(m, RUN), { "run r1", "run r2", "idle %2Fr%2Falpha 1 -", "run r3", "merging %2Fr%2Falpha m1 -", "merging %2Fr%2Falpha m2 -" }, "running, idle, blocked, merging")
	has(textOf(m.node(card("run r1"))), "a1 generator asks you Parse the config", "a waiting session: its role and state")
	has(textOf(m.node(card("run r1"))), "$1.50 12m Which config format?", "its cost, age and what it asks")
	has(textOf(m.node(card("run r2"))), "a2 evaluator Check the parser claude-sonnet-5-5:low 7 tools", "a working one: its model's short name and tool count")
	has(textOf(m.node(card("run r2") .. "/now")), "bash bun test test/loop.test.js 8s", "the tool it runs now")
	eq(m.node(card("run r2")).attrs["data-status"], "running", "live")
	local idle = m.node(card("idle %2Fr%2Falpha 1"))
	yes(idle.attrs.title and idle.attrs.title ~= "", "an idle slot says why nothing acts on it")
	eq(idle.binds.click, nil, "and takes no press")
	has(textOf(m.node(card("run r3"))), "a3 generator blocked Old claim", "a blocked run")
	has(textOf(m.node(card("merging %2Fr%2Falpha m1"))), "m1 waiting for review Merge the lexer", "a merge")
	local manual = m.node(card("merging %2Fr%2Falpha m2"))
	has(textOf(manual), "m2 waiting for someone to merge it Ship the parser", "a merge waiting on a person")
	has(textOf(manual), "anyone allowed to merge it can merge", "who merges it")
	has(manual.attrs.title, "merge it at its link", "and what to do")
	eq(manual.binds.click, nil, "it takes no press")
	has(textOf(m.node(LIST .. "/held")), "1 held back: a4 waits for a1", "the held line")
	has(textOf(m.node(LIST .. "/recent-head")), "Recent 25", "Recent's count")
	eq(#cards(m, RECENT), 20, "a page of it")
	same({ cards(m, RECENT)[1], cards(m, RECENT)[2] }, { "done f0", "done f1" }, "newest first")
	has(textOf(m.node(done("done f0"))), "z0 generator tab closed Crashed work", "a finished one's outcome")
	has(textOf(m.node(LIST .. "/pager")), "Newer 1–20 of 25 Older", "the pager")
	eq(m.node(LIST .. "/pager/newer").attrs.disabled, "true", "nothing newer")
	eq(#w.calls, 0, "drawing runs nothing")
end)

case("a very long model name is cut to the card's room, named whole on hover and in the inspector; absent metrics are left out of a card and read unknown in its inspector", function(w)
	local m = scene(w, "ses")
	local model = m.node(card("run r1") .. "/head/model")
	has(model.attrs.title, "claude-opus-5-5-preview-with-a-very-long-experimental-routing-name-that-keeps-going:max → gpt-6-astra", "its whole name and the fallback it switched to")
	eq(model.classes, "rhx-meta rhx-model", "the class the card cuts with an ellipsis")
	m.click(card("run r1"))
	has(textOf(m.node(DETAIL .. "/facts")), "Model claude-opus-5-5-preview-with-a-very-long-experimental-routing-name-that-keeps-going:max → gpt-6-astra", "whole in its facts")
	m.click("shell/body/rail/%2Fr%2Fbeta")
	local b1 = textOf(m.node(card("run b1")))
	has(b1, "b1 generator asks you Fresh session", "a session the reads know little of")
	for _, part in { "model", "tools", "cost", "age" } do
		eq(m.node(card("run b1") .. "/head/" .. part), nil, `no {part}: left out, never 0`)
	end
	m.click(card("run b1"))
	has(textOf(m.node(DETAIL .. "/facts")), "Model unknown Project beta Started unknown Cost unknown", "unknown in its inspector")
end)

case("cards keep their identity when the list reorders; Recent pages with the pager and ←/→", function(w)
	local m = scene(w, "ses")
	local r2 = m.node(card("run r2"))
	local f1 = m.node(done("done f1"))
	answer(w, "ses-ended") -- a1 finished: r2 moves up, done r1 heads Recent
	same(cards(m, RUN)[1], "run r2", "r2 first now")
	yes(rawequal(m.node(card("run r2")), r2), "the same card, moved")
	yes(rawequal(m.node(done("done f1")), f1), "a Recent card too")
	same({ cards(m, RECENT)[1], cards(m, RECENT)[2] }, { "done r1", "done f0" }, "done r1 first")
	m.click(LIST .. "/pager/older")
	same(cards(m, RECENT), { "done f19", "done f20", "done f21", "done f22", "done f23" }, "page 2")
	has(textOf(m.node(LIST .. "/pager")), "21–25 of 25", "where it is")
	m.click(card("run r2"))
	m.focus(card("run r2"))
	m.press("left")
	eq(cards(m, RECENT)[1], "done r1", "← the newer page")
	m.press("right")
	eq(cards(m, RECENT)[1], "done f19", "→ the older")
end)

-- ---- selection, keys and the inspector

case("keys: ↑/↓, Home and End move between the cards that take a selection; ↵ opens the inspector, Esc goes back; e Evidence, t Show tab", function(w)
	local m = scene(w, "ses")
	m.click(card("run r1"))
	m.focus(card("run r1"))
	m.press("down")
	eq(m.focused, card("run r2"), "↓ to r2")
	m.press("down")
	eq(m.focused, card("run r3"), "the idle slot skipped")
	m.press("down")
	eq(m.focused, done("done f0"), "the merge skipped: on to Recent")
	m.press("end")
	eq(m.focused, done("done f19"), "End: the page's last")
	m.press("home")
	eq(m.focused, card("run r1"), "Home")
	eq(m.node(card("run r1")).attrs["aria-selected"], "true", "selected")
	m.press("enter")
	eq(m.node(SES).attrs["data-open"], "true", "↵ opens the inspector")
	eq(m.focused, SHEET, "focus in it")
	m.press("escape")
	eq(m.node(SES).attrs["data-open"], nil, "Esc goes back")
	eq(m.focused, card("run r1"), "to its card")
	m.press("e")
	eq(w.toasts[#w.toasts].text, "a1 has no evidence folder", "e: its evidence")
	m.press("t")
	same(w.events, { { pane = 5, open = "roundhouse://focus/11" } }, "t: its tab shown by the block")
end)

case("narrow: the inspector takes the list's place while open; Back goes back to the card, still selected", function(w)
	local m = scene(w, "ses")
	m.click(card("run r2"))
	eq(m.node(SES).attrs["data-open"], "true", "a press opens it")
	eq(m.node(SES .. "/body").classes, "rhi-body sheeted", "beside the list when wide")
	yes(m.node(SHEET .. "/back"), "Back (the sheet's CSS shows it narrow)")
	m.click(SHEET .. "/back")
	eq(m.node(SES).attrs["data-open"], nil, "back to the list")
	eq(m.focused, card("run r2"), "on its card")
	eq(m.node(card("run r2")).attrs["aria-selected"], "true", "still selected")
end)

case("the inspector: lifecycle, cost, model and fallback, recent tool activity, context and subagents with estimates marked; Show tab and Stop while its tab is open", function(w)
	w.respond(function(call)
		return if call.argv[1] == "open" then { status = 0 } else nil
	end)
	local m = scene(w, "ses")
	m.click(card("run r2"))
	local t = textOf(m.node(DETAIL))
	has(t, "Check the parser a2 alpha · evaluator", "its head")
	has(textOf(m.node(DETAIL .. "/facts")), "State working Role evaluator Model claude-sonnet-5-5:low Project alpha Started 5m ago Cost unknown", "its facts")
	has(textOf(m.node(DETAIL .. "/lifecycle")), "✓ Claimed from kata", "its lifecycle")
	eq(m.node(DETAIL .. "/lifecycle/evaluator").attrs["aria-current"], "step", "the step it's at")
	has(textOf(m.node(DETAIL .. "/lifecycle/main")), "○ On main", "one still to come")
	has(textOf(m.node(DETAIL .. "/steps")), "src/loop/loop.js", "its recent tool steps")
	has(textOf(m.node(DETAIL .. "/steps")), "▲", "a failed one marked")
	has(textOf(m.node(DETAIL .. "/steps")), "2 failed", "with its note")
	has(textOf(m.node(DETAIL .. "/live Context")), "Used 42k of 200k (21%)", "its context")
	has(textOf(m.node(DETAIL .. "/lines Subagents")), "ParserTests running 3m ~40% done (estimate)", "a subagent, its estimate marked")
	has(textOf(m.node(DETAIL .. "/lines Subagents")), "DocsPass running 1m no estimate", "one without")
	has(textOf(m.node(DETAIL)), "Attempts", "its issue's history")
	has(textOf(m.node(DETAIL .. "/foot")), "Evidence Stop session Show tab", "its actions")
	m.click(card("run r1"))
	has(textOf(m.node(DETAIL .. "/facts")), "Cost $1.50", "a known cost")
	has(textOf(m.node(DETAIL .. "/live Context")), "Context unavailable", "an omp that can't say: unavailable, never 0")
	m.click(done("done f1"))
	eq(m.node(DETAIL .. "/foot/stop"), nil, "a finished one: no Stop")
	eq(m.node(DETAIL .. "/foot/reveal"), nil, "nor Show tab")
	m.click(DETAIL .. "/foot/evidence")
	w.flush()
	same(w.callsWith("open")[1].argv, { "open", "/r/alpha/.worktrees/z1/.evidence/z1" }, "its evidence folder opened")
end)

case("alerts and recovery: a blocked run says why and the steps that clear it; a failed run's report is reviewed, then copied only from the review", function(w)
	local m, b = scene(w, "ses")
	m.click(card("run r3"))
	has(textOf(m.node(DETAIL .. "/clear")), "blocked: claim intent left by a crashed loop Nothing is released or deleted for you", "why, then the steps")
	yes(#m.node(DETAIL .. "/clear/steps").children > 1, "each step")
	m.click(done("done f0"))
	eq(m.node(DETAIL .. "/report/text"), nil, "nothing shown before you ask")
	m.click(DETAIL .. "/report/open")
	has(m.node(DETAIL .. "/report/text").text, "Outcome: tab closed", "the exact text")
	eq(m.focused, DETAIL .. "/report/actions/copy", "Copy focused")
	eq(#w.copies, 0, "nothing copied yet")
	local shown = m.node(DETAIL .. "/report/text").text
	m.click(DETAIL .. "/report/actions/copy")
	same(w.copies, { { pane = 5, text = shown } }, "copied as shown")
	eq(w.toasts[#w.toasts].text, "Copied the diagnostic report", "said")
	m.click(DETAIL .. "/report/open")
	answer(w, "ses-report") -- the report changes while it's shown
	eq(m.node(DETAIL .. "/report/text"), nil, "the review closed")
	has(textOf(m.node(DETAIL .. "/note")), "The report changed: review it again before copying", "saying why")
	b.event({ ev = "session-act", value = `{ALPHA}\ndone f0\ncopy\n{shown}` })
	eq(#w.copies, 1, "a stale copy copies nothing")
	eq(w.toasts[#w.toasts].text, "That report changed or its session is gone", "said")
	w.copyFails = "the clipboard refused"
	m.click(DETAIL .. "/report/open")
	m.click(DETAIL .. "/report/actions/copy")
	eq(w.toasts[#w.toasts].text, "Can't copy the report", "a refusal says why")
end)

-- ---- the live answer

case("a live answer goes through roundhouse answer for the question it was typed on; the draft stays through polling and failures, and clears once sent", function(w)
	local m = scene(w, "ses")
	m.click(card("run r1"))
	local field, send = DETAIL .. "/answer/field", DETAIL .. "/answer/send"
	has(textOf(m.node(DETAIL .. "/answer")), "a1's agent asks Which config format?", "what it asks")
	eq(m.node(send).attrs.disabled, "true", "Send waits for text")
	m.type(field, "TOML")
	eq(m.node(send).attrs.disabled, nil, "then it's on")
	local sets = m.node(field).fields or 0
	answer(w, "ses")
	eq(m.node(field).value, "TOML", "kept through polling")
	eq(m.node(field).fields or 0, sets, "never set again over what was typed")
	w.respond(function(call)
		if call.argv[3] == "answer" then
			return if #w.callsWith("answer") == 1 then { status = 1, stderr = "roundhouse answer: r1 isn't waiting on call-1 any more" } else { stdout = "Answered." }
		end
		return nil
	end)
	m.click(send)
	w.flush()
	same(w.callsWith("answer")[1].argv, { "bun", TOOL, "answer", "r1", "--ask", "call-1", "-m", "TOML" }, "the block's command, for the question typed on")
	eq(w.callsWith("answer")[1].cwd, ALPHA, "in its project")
	has(textOf(m.node(DETAIL .. "/answer/error")), "isn't waiting on call-1", "a failure says why")
	eq(m.node(field).value, "TOML", "and keeps the draft")
	m.focus(field)
	m.press("cmd+enter")
	w.flush()
	eq(#w.callsWith("answer"), 2, "⌘↵ sends again")
	eq(m.node(field).value, "", "sent: the draft cleared")
end)

case("a draft is its own session's and its question's: another question disables Send until it's cleared; another session's field never shows it; the window half refuses a stale answer", function(w)
	w.respond(function(call)
		return if call.argv[3] == "answer" then { stdout = "Answered." } else nil
	end)
	local m, b = scene(w, "ses")
	m.click(card("run r1"))
	local field, send = DETAIL .. "/answer/field", DETAIL .. "/answer/send"
	m.type(field, "TOML")
	answer(w, "ses-asks") -- its agent asks something else now
	eq(m.node(send).attrs.disabled, "true", "Send off")
	has(textOf(m.node(DETAIL .. "/answer/off")), "Its agent asks something else now: clear the draft to answer that", "saying why")
	b.event({ ev = "answer", value = `{ALPHA}\nrun r1\n1\ncall-1\nTOML` })
	eq(#w.callsWith("answer"), 0, "an answer to the old question sends nothing")
	m.type(field, "")
	m.type(field, "YAML")
	eq(m.node(send).attrs.disabled, nil, "cleared and typed again: bound to the new one")
	m.click(send)
	w.flush()
	same(w.callsWith("answer")[1].argv, { "bun", TOOL, "answer", "r1", "--ask", "call-2", "-m", "YAML" }, "answers call-2")
	m.type(field, "Half a thought")
	m.click("shell/body/rail/%2Fr%2Fbeta")
	m.click(card("run b1"))
	has(textOf(m.node(DETAIL .. "/answer")), "b1's agent asks Which branch?", "beta's session")
	eq(m.node(field).value, "", "a1's draft isn't b1's")
	m.type(field, "main")
	m.click(send)
	w.flush()
	same(w.callsWith("answer")[2].argv, { "bun", TOOL, "answer", "b1", "--ask", "call-9", "-m", "main" }, "b1's own, in its project")
	eq(w.callsWith("answer")[2].cwd, BETA, "beta")
	m.click("shell/body/rail/%2Fr%2Falpha")
	m.click(card("run r1"))
	eq(m.node(field).value, "Half a thought", "a1's draft as typed")
end)

-- ---- Stop session and its races

case("Stop session asks in place, then closes its tab; Cancel and Esc stop nothing; a second press while it's on its way is refused", function(w)
	w.respond(function(call)
		return if call.argv[2] == "close" then { status = 0 } else nil
	end)
	local m, b = scene(w, "ses")
	m.click(card("run r2"))
	m.click(DETAIL .. "/foot/stop")
	has(textOf(m.node(DETAIL .. "/confirm")), "Stop a2's session? Closes its tab, ending its agent", "it asks")
	eq(m.focused, DETAIL .. "/confirm/actions/ok", "its Stop session focused")
	eq(m.node(DETAIL .. "/foot/stop").attrs.disabled, "true", "the button waits for the answer")
	m.click(DETAIL .. "/confirm/actions/cancel")
	eq(m.node(DETAIL .. "/confirm"), nil, "Cancel")
	m.click(DETAIL .. "/foot/stop")
	m.press("escape")
	eq(m.node(DETAIL .. "/confirm"), nil, "Esc")
	eq(#w.callsWith("close"), 0, "nothing stopped")
	m.click(DETAIL .. "/foot/stop")
	m.click(DETAIL .. "/confirm/actions/ok")
	same(w.callsWith("close")[1].argv, { "tern", "close", "12" }, "its tab closed, as the block's Stop session does")
	has(textOf(m.node(DETAIL .. "/foot/stop")), "Stopping…", "busy")
	eq(m.node(DETAIL .. "/foot/stop").attrs.disabled, "true", "and off")
	b.event({ ev = "session-act", value = `{ALPHA}\nrun r2\nstop\n12` })
	eq(#w.callsWith("close"), 1, "a second press runs nothing")
	eq(w.toasts[#w.toasts].text, "That's already on its way", "said")
	w.flush()
	eq(w.toasts[#w.toasts].text, "Stopped a2's session", "done")
end)

case("stop races: a confirmation whose session moved tabs closes saying so; a confirmed stop for a tab that changed stops nothing; a failed stop says why", function(w)
	local m, b = scene(w, "ses")
	m.click(card("run r2"))
	m.click(DETAIL .. "/foot/stop")
	answer(w, "ses-ended") -- r2 is on tab 13 now
	eq(m.node(DETAIL .. "/confirm"), nil, "the confirmation closed")
	has(textOf(m.node(DETAIL .. "/note")), "a2's session ended before you confirmed: nothing was stopped", "saying why")
	b.event({ ev = "session-act", value = `{ALPHA}\nrun r2\nstop\n12` })
	eq(#w.callsWith("close"), 0, "the old tab's stop runs nothing")
	eq(w.toasts[#w.toasts].text, "That session's tab changed before your click", "said")
	b.event({ ev = "session-act", value = `{ALPHA}\ndone f0\nstop\n12` })
	eq(#w.callsWith("close"), 0, "a finished one can't be stopped")
	w.respond(function(call)
		return if call.argv[2] == "close" then { status = 1, stderr = "tern: no pane 13" } else nil
	end)
	m.click(DETAIL .. "/foot/stop")
	m.click(DETAIL .. "/confirm/actions/ok")
	w.flush()
	same(w.callsWith("close")[1].argv, { "tern", "close", "13" }, "its tab now")
	has(textOf(m.node(DETAIL .. "/stop-error")), "Can't stop a2's session: tern: no pane 13", "why it failed")
	eq(m.node(DETAIL .. "/foot/stop").attrs.disabled, nil, "and it can be tried again")
end)

-- ---- polling: active to recent, removed selections

case("a running session that finishes takes its selection to its Recent card; a selection whose session left both lists goes with its inspector", function(w)
	local m = scene(w, "ses")
	m.click(card("run r1"))
	answer(w, "ses-ended")
	eq(m.node(done("done r1")).attrs["aria-selected"], "true", "its Recent card selected")
	has(textOf(m.node(DETAIL)), "Parse the config a1", "the inspector follows")
	has(textOf(m.node(DETAIL .. "/facts")), "Outcome tab closed", "as a finished one")
	eq(m.node(DETAIL .. "/answer"), nil, "nothing to answer now")
	yes(m.node(DETAIL .. "/report/open"), "its report offered")
	answer(w, "ses")
	m.click(LIST .. "/pager/older")
	m.click(done("done f24"))
	answer(w, "ses-ended") -- f24 leaves Recent
	eq(m.node(SHEET), nil, "its inspector gone")
	eq(m.node(SES).attrs["data-open"], nil, "nothing open")
end)

case("events are checked: another project's or an unlisted session, a malformed one, an unknown act do nothing but say so", function(w)
	local m, b = scene(w, "ses")
	local n = #w.calls
	b.event({ ev = "session-act", value = "/etc\nrun r1\nshow-tab" })
	eq(w.toasts[#w.toasts].text, "That project is no longer listed", "a project not listed")
	b.event({ ev = "session-act", value = `{ALPHA}\nrun zz\nstop\n12` })
	eq(w.toasts[#w.toasts].text, "That session is no longer listed", "a row not in its file")
	b.event({ ev = "session-act", value = `{ALPHA}\nidle /r/alpha 1\nshow-tab` })
	eq(w.toasts[#w.toasts].text, "That session is no longer listed", "an idle slot has nothing to act on")
	b.event({ ev = "session-act", value = `{ALPHA}\nrun r2\nrm -rf` })
	b.event({ ev = "answer", value = `{ALPHA}\nrun r2\n1\ncall-1\nhello` })
	b.event({ ev = "answer" })
	b.event({ ev = "session-act", value = `{ALPHA}\nrun r1\nstop\nnot-a-pane` })
	eq(#w.calls, n, "nothing ran")
	eq(#runs(w), 0, "no roundhouse run")
end)

-- ---- bounds

case("a large answer draws its pages and says how many finished sessions it left out", function(w)
	local m = scene(w, "ses-big")
	has(textOf(m.node(LIST .. "/cut")), "more not shown", "what the answer left out")
	eq(#cards(m, RECENT), 20, "a page drawn")
end)

-- ---- the diagnostic report (gamma's finished sessions: f1r to f4r and f6r offer it, f5r landed)

-- The report text towerView gave the finished session `id` in fixture: what the block has to show and copy.
local function reportOf(fixture: string, id: string): string
	for _, view in decode(FIXTURES[fixture]).shellSessions do
		return view.targets[`done {id}`].report
	end
	error("no sessions")
end

local function successes(w: any): number
	local n = 0
	for _, t in w.toasts do
		n += if t.level == "success" then 1 else 0
	end
	return n
end

-- Gamma's Sessions tab with the finished session `id` selected and its inspector open: the mount, the block.
local function reported(w: any, id: string): (any, any)
	local m, b = scene(w, "rep", GAMMA)
	m.click(done(`done {id}`))
	return m, b
end

case("report: a failed, blocked or tab-closed session's inspector offers Copy diagnostic report…, a session that landed has none, and nothing is copied by drawing, selecting or polling", function(w)
	local m = scene(w, "rep", GAMMA)
	for _, id in { "f1r", "f2r", "f3r", "f4r", "f6r" } do
		m.click(done(`done {id}`))
		eq(textOf(m.node(DETAIL .. "/report/open")), "Copy diagnostic report…", `{id} has the button`)
		eq(m.node(DETAIL .. "/report/text"), nil, "and the review is closed until it is pressed")
	end
	m.click(done("done f5r"))
	yes(m.node(DETAIL), "the landed session's inspector")
	eq(m.node(DETAIL .. "/report"), nil, "no report for a session that landed")
	answer(w, "rep")
	eq(#w.copies, 0, "nothing was copied")
	eq(successes(w), 0, "and nothing said it was")
end)

case("report: its review shows exactly the text that would be copied, and copies nothing until Copy; Cancel and Esc close it", function(w)
	local m = reported(w, "f1r")
	m.click(DETAIL .. "/report/open")
	eq(m.node(DETAIL .. "/report/text").text, reportOf("rep", "f1r"), "exactly the report's text")
	has(textOf(m.node(DETAIL .. "/report/lead")), "Nothing is copied until you press Copy", "it says so")
	eq(m.focused, DETAIL .. "/report/actions/copy", "Copy focused")
	eq(#w.copies, 0, "shown, not copied")
	m.click(DETAIL .. "/report/actions/cancel")
	eq(m.node(DETAIL .. "/report/text"), nil, "Cancel closes it")
	m.click(DETAIL .. "/report/open")
	m.press("escape")
	eq(m.node(DETAIL .. "/report/text"), nil, "Esc closes it")
	eq(#w.copies, 0, "no copy by either")
	eq(successes(w), 0, "and no success")
	yes(m.node(DETAIL), "the inspector is still there")
end)

case("report: Copy puts the reviewed text, redacted, on the clipboard once per review, from this block, and says so only then", function(w)
	local m = reported(w, "f1r")
	m.click(DETAIL .. "/report/open")
	m.click(DETAIL .. "/report/actions/copy")
	eq(#w.copies, 1, "one copy")
	same(w.copies[1], { pane = 5, text = reportOf("rep", "f1r") }, "of the reviewed text, from this block")
	eq(m.node(DETAIL .. "/report/text"), nil, "the review is closed")
	same({ w.toasts[#w.toasts].level, w.toasts[#w.toasts].text }, { "success", "Copied the diagnostic report" }, "and told")
	m.click(DETAIL .. "/report/open")
	m.click(DETAIL .. "/report/actions/copy")
	eq(#w.copies, 2, "each review copies once")
	eq(successes(w), 2, "and says so")
	for _, secret in decode(FIXTURES["rep-secrets"]) do
		lacks(w.copies[2].text, secret, "no synthetic credential, home path or terminal escape in the copy")
	end
	has(w.copies[2].text, "[redacted]", "the credentials are marked")
end)

case("report: a clipboard that refuses toasts the error with why, never success; the next review copies", function(w)
	local m = reported(w, "f1r")
	m.click(DETAIL .. "/report/open")
	w.copyFails = "Permission denied (os error 13)"
	m.click(DETAIL .. "/report/actions/copy")
	eq(#w.copies, 0, "nothing was copied")
	eq(successes(w), 0, "no success toast")
	same({ w.toasts[#w.toasts].level, w.toasts[#w.toasts].text }, { "error", "Can't copy the report" }, "the error says so")
	has(w.toasts[#w.toasts].sub or "", "Permission denied", "and why")
	w.copyFails = nil
	m.click(DETAIL .. "/report/open")
	m.click(DETAIL .. "/report/actions/copy")
	eq(#w.copies, 1, "the next try copies")
	eq(successes(w), 1, "and only that one says so")
end)

case("report: a stale Copy copies nothing: a poll changed the report (the review closes, saying so), or its session went", function(w)
	local m, b = reported(w, "f1r")
	local old = reportOf("rep", "f1r")
	m.click(DETAIL .. "/report/open")
	answer(w, "rep-changed")
	eq(m.node(DETAIL .. "/report/text"), nil, "closed by the poll that changed its report")
	has(textOf(m.node(DETAIL .. "/note")), "The report changed: review it again before copying", "saying why")
	b.event({ ev = "session-act", value = `{GAMMA}\ndone f1r\ncopy\n{old}` })
	eq(#w.copies, 0, "the old text is refused")
	same({ w.toasts[#w.toasts].level, w.toasts[#w.toasts].text }, { "warning", "That report changed or its session is gone" }, "and said")
	m.click(DETAIL .. "/report/open")
	eq(m.node(DETAIL .. "/report/text").text, reportOf("rep-changed", "f1r"), "the review shows the new text")
	answer(w, "rep-gone")
	eq(m.node(DETAIL .. "/report/text"), nil, "the review goes with its session")
	b.event({ ev = "session-act", value = `{GAMMA}\ndone f1r\ncopy\n{old}` })
	eq(w.toasts[#w.toasts].text, "That session is no longer listed", "a copy for a session that left says so")
	eq(#w.copies, 0, "still nothing copied")
	eq(successes(w), 0, "never success")
end)

case("report: what is missing reads unavailable, and a huge last comment is cut from its start and marked", function(w)
	local none = reportOf("rep", "f2r")
	for _, line in { "omp session: unavailable", "Model: unavailable", "Started: unavailable", "Last comment on the issue when it ended: unavailable" } do
		has(none, line, "f2, which the log kept almost nothing of")
	end
	local big = reportOf("rep", "f3r")
	has(big, "[truncated]", "f3's cut comment says so")
	has(big, "the last line", "from its start: the end stays")
	lacks(big, "noise line 0\n", "and the beginning is left out")
	yes(#big < 2500, "bounded")
	local m = reported(w, "f3r")
	m.click(DETAIL .. "/report/open")
	eq(m.node(DETAIL .. "/report/text").text, big, "the review shows the cut text as it is")
end)

-- ---- a session card's right-click menu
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

local SES = "shell/body/page/tab/sessions"
local LIST = SES .. "/body/list"
local DETAIL = SES .. "/body/sheet/session"

local function sesScene(w: any, more: ((any) -> any?)?): any
	return scene(w, "ses", ALPHA, "sessions", more)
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
end)

case("a session card's choices run the inspector's own: Inspect opens it, Show tab and Evidence send the events its buttons send, Stop session… asks in place and stops nothing until its Stop session", function(w)
	table.insert(w.panes, 12) -- r2's agent tab
	local m = sesScene(w, function(call)
		return if call.argv[1] == "open" or call.argv[2] == "close" then { status = 0 } else nil
	end)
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
	m.event(run("run r2"), "contextmenu")
	same(labels(m.menus[run("run r2")]), { "Inspect", "Show tab" }, "no second Stop while one is on its way")
	m.pick(run("run r2"), "show-tab")
	same(opens(w), { "roundhouse://focus/12" }, "Show tab: its tab")
end)

case("a session card's menu for a row that left the list sends nothing", function(w)
	local m = sesScene(w)
	m.event(run("run r1"), "contextmenu")
	local gone = run("run r1")
	answer(w, "ses-ended")
	eq(m.node(gone), nil, "its card is gone")
	local ok = pcall(m.pick, gone, "evidence")
	yes(not ok, "the answer finds nothing to run")
	eq(#w.calls, 0, "nothing ran")
	eq(#opens(w), 0, "nothing opened")
end)
end
