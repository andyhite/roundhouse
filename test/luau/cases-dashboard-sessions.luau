--!strict
-- The dashboard preview's Sessions tab (sidebar/sessions.luau) and its session inspector (sidebar/session-sheet.luau) on the
-- fake SDK, with the window half (sidebar/window.luau) reading the project's sessions file and running what a press asks
-- for there: every kind of card, identity through reorder, Recent's pages, the keys, the inspector's parts (lifecycle,
-- cost, model and fallback, context, subagents, tool steps, alerts, recovery steps), the diagnostic report's review and
-- Copy, Evidence, Show tab, the guarded live answer, the confirmed Stop session and its races, active-to-recent, absent
-- metrics, long model names, narrow Back, drafts per session, the events checked, and the host half writing the files.
-- FIXTURES `ses*` are real towerView answers (cases-dashboard-sessions.fixtures.js).
local fake, FIXTURES = ...
local case, eq, same, yes, has, lacks = fake.case, fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local decode, encode = fake.jsonDecode, fake.jsonEncode

local SIDEBAR = "roundhouse-sidebar"
local DATA = "/state/plugin-data/roundhouse/"
local DASH = "roundhouse-dashboard"
local ALPHA, BETA = "/r/alpha", "/r/beta"
local TOOL = "/roundhouse/bin/roundhouse"
local SES = "shell/body/page/tab/sessions"
local LIST = SES .. "/body/list"
local RUN = LIST .. "/running"
local RECENT = LIST .. "/recent"
local SHEET = SES .. "/body/sheet"
local DETAIL = SHEET .. "/session"
local LIMITS = decode(FIXTURES["ses-limits"])

-- The files as roundhouse's host half writes them: shell.json and each project's sessions file, from fixture.
local function write(w: any, fixture: string)
	local a = decode(FIXTURES[fixture])
	w.files[DATA .. "shell.json"] = encode({ at = fake.EPOCH + w.now // 1000, shell = a.shell })
	for key, f in a.files do
		w.files[`{DATA}sessions-{key}.json`] = encode(f)
	end
end

-- The window half with the files from fixture, the preview opened on dir's Sessions tab (alpha's by default).
local function scene(w: any, fixture: string, dir: string?): any
	write(w, fixture)
	w.paths[TOOL] = {}
	w.env.ROUNDHOUSE_PREVIEW = "1"
	w.kv.set("indicator", false)
	w.kv.set("dashboard", { entry = dir or ALPHA, tab = "sessions", rail = 2400 })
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
	same(cards(m, RUN), { "run r1", "run r2", "idle %2Fr%2Falpha 1 -", "run r3", "merging %2Fr%2Falpha m1 -" }, "running, idle, blocked, merging")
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
	has(textOf(m.node(LIST .. "/held")), "1 held back: a4 waits for a1", "the held line")
	has(textOf(m.node(LIST .. "/recent-head")), "Recent 25", "Recent's count")
	eq(#cards(m, RECENT), 20, "a page of it")
	same({ cards(m, RECENT)[1], cards(m, RECENT)[2] }, { "done f0", "done f1" }, "newest first")
	has(textOf(m.node(done("done f0"))), "z0 generator tab closed Crashed work", "a finished one's outcome")
	has(textOf(m.node(LIST .. "/pager")), "Newer 1–20 of 25 Older", "the pager")
	eq(m.node(LIST .. "/pager/newer").attrs.disabled, "true", "nothing newer")
	eq(#w.calls, 0, "drawing runs nothing")
end, SIDEBAR)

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
end, SIDEBAR)

case("cards keep their identity when the list reorders; Recent pages with the pager and ←/→", function(w)
	local m = scene(w, "ses")
	local r2 = m.node(card("run r2"))
	local f1 = m.node(done("done f1"))
	write(w, "ses-ended") -- a1 finished: r2 moves up, done r1 heads Recent
	w.advance(2000)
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
end, SIDEBAR)

-- ---- selection, keys and the inspector

case("keys: ↑/↓, Home and End move between the cards that take a selection; ↵ opens the inspector, Esc goes back; e Evidence, t Show tab", function(w)
	w.tabOf[11] = 3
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
	eq(w.focused, 11, "t: its tab")
	eq(w.mounts[DASH], nil, "and the preview goes")
end, SIDEBAR)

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
end, SIDEBAR)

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
	has(textOf(m.node(DETAIL .. "/steps")), "src/loop.js", "its recent tool steps")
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
end, SIDEBAR)

case("alerts and recovery: a blocked run says why and the steps that clear it; a failed run's report is reviewed, then copied only from the review", function(w)
	local m = scene(w, "ses")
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
	same(w.copies, { { text = shown } }, "copied as shown")
	eq(w.toasts[#w.toasts].text, "Copied the diagnostic report", "said")
	m.click(DETAIL .. "/report/open")
	write(w, "ses-report") -- the report changes while it's shown
	w.advance(2000)
	eq(m.node(DETAIL .. "/report/text"), nil, "the review closed")
	has(textOf(m.node(DETAIL .. "/note")), "The report changed: review it again before copying", "saying why")
	m.spec.event({ key = "x", ev = "session-act", value = `{ALPHA}\ndone f0\ncopy\n{shown}` }, w.cx)
	eq(#w.copies, 1, "a stale copy copies nothing")
	eq(w.toasts[#w.toasts].text, "That report changed or its session is gone", "said")
	w.copyFails = "the clipboard refused"
	m.click(DETAIL .. "/report/open")
	m.click(DETAIL .. "/report/actions/copy")
	eq(w.toasts[#w.toasts].text, "Can't copy the report", "a refusal says why")
end, SIDEBAR)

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
	w.advance(2000)
	write(w, "ses")
	w.advance(2000)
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
end, SIDEBAR)

case("a draft is its own session's and its question's: another question disables Send until it's cleared; another session's field never shows it; the window half refuses a stale answer", function(w)
	w.respond(function(call)
		return if call.argv[3] == "answer" then { stdout = "Answered." } else nil
	end)
	local m = scene(w, "ses")
	m.click(card("run r1"))
	local field, send = DETAIL .. "/answer/field", DETAIL .. "/answer/send"
	m.type(field, "TOML")
	write(w, "ses-asks") -- its agent asks something else now
	w.advance(2000)
	eq(m.node(send).attrs.disabled, "true", "Send off")
	has(textOf(m.node(DETAIL .. "/answer/off")), "Its agent asks something else now: clear the draft to answer that", "saying why")
	m.spec.event({ key = "x", ev = "answer", value = `{ALPHA}\nrun r1\n1\ncall-1\nTOML` }, w.cx)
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
end, SIDEBAR)

-- ---- Stop session and its races

case("Stop session asks in place, then closes its tab; Cancel and Esc stop nothing; a second press while it's on its way is refused", function(w)
	w.respond(function(call)
		return if call.argv[2] == "close" then { status = 0 } else nil
	end)
	local m = scene(w, "ses")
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
	m.spec.event({ key = "x", ev = "session-act", value = `{ALPHA}\nrun r2\nstop\n12` }, w.cx)
	eq(#w.callsWith("close"), 1, "a second press runs nothing")
	eq(w.toasts[#w.toasts].text, "That's already on its way", "said")
	w.flush()
	eq(w.toasts[#w.toasts].text, "Stopped a2's session", "done")
end, SIDEBAR)

case("stop races: a confirmation whose session moved tabs closes saying so; a confirmed stop for a tab that changed stops nothing; a failed stop says why", function(w)
	local m = scene(w, "ses")
	m.click(card("run r2"))
	m.click(DETAIL .. "/foot/stop")
	write(w, "ses-ended") -- r2 is on tab 13 now
	w.advance(2000)
	eq(m.node(DETAIL .. "/confirm"), nil, "the confirmation closed")
	has(textOf(m.node(DETAIL .. "/note")), "a2's session ended before you confirmed: nothing was stopped", "saying why")
	m.spec.event({ key = "x", ev = "session-act", value = `{ALPHA}\nrun r2\nstop\n12` }, w.cx)
	eq(#w.callsWith("close"), 0, "the old tab's stop runs nothing")
	eq(w.toasts[#w.toasts].text, "That session's tab changed before your click", "said")
	m.spec.event({ key = "x", ev = "session-act", value = `{ALPHA}\ndone f0\nstop\n12` }, w.cx)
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
end, SIDEBAR)

-- ---- polling: active to recent, removed selections

case("a running session that finishes takes its selection to its Recent card; a selection whose session left both lists goes with its inspector", function(w)
	local m = scene(w, "ses")
	m.click(card("run r1"))
	write(w, "ses-ended")
	w.advance(2000)
	eq(m.node(done("done r1")).attrs["aria-selected"], "true", "its Recent card selected")
	has(textOf(m.node(DETAIL)), "Parse the config a1", "the inspector follows")
	has(textOf(m.node(DETAIL .. "/facts")), "Outcome tab closed", "as a finished one")
	eq(m.node(DETAIL .. "/answer"), nil, "nothing to answer now")
	yes(m.node(DETAIL .. "/report/open"), "its report offered")
	write(w, "ses")
	w.advance(2000)
	m.click(LIST .. "/pager/older")
	m.click(done("done f24"))
	write(w, "ses-ended") -- f24 leaves Recent
	w.advance(2000)
	eq(m.node(SHEET), nil, "its inspector gone")
	eq(m.node(SES).attrs["data-open"], nil, "nothing open")
end, SIDEBAR)

case("events are checked: another project's or an unlisted session, a malformed one, an unknown act do nothing but say so", function(w)
	local m = scene(w, "ses")
	local n = #w.calls
	m.spec.event({ key = "x", ev = "session-act", value = "/etc\nrun r1\nshow-tab" }, w.cx)
	eq(w.toasts[#w.toasts].text, "That project is no longer listed", "a project not listed")
	m.spec.event({ key = "x", ev = "session-act", value = `{ALPHA}\nrun zz\nstop\n12` }, w.cx)
	eq(w.toasts[#w.toasts].text, "That session is no longer listed", "a row not in its file")
	m.spec.event({ key = "x", ev = "session-act", value = `{ALPHA}\nidle /r/alpha 1\nshow-tab` }, w.cx)
	eq(w.toasts[#w.toasts].text, "That session is no longer listed", "an idle slot has nothing to act on")
	m.spec.event({ key = "x", ev = "session-act", value = `{ALPHA}\nrun r2\nrm -rf` }, w.cx)
	m.spec.event({ key = "x", ev = "answer", value = `{ALPHA}\nrun r2\n1\ncall-1\nhello` }, w.cx)
	m.spec.event({ key = "x", ev = "answer" }, w.cx)
	m.spec.event({ key = "x", ev = "session-act", value = `{ALPHA}\nrun r1\nstop\nnot-a-pane` }, w.cx)
	eq(#w.calls, n, "nothing ran")
	eq(#runs(w), 0, "no roundhouse run")
end, SIDEBAR)

-- ---- bounds

case("a file past the read bound reads as none; a large one draws its pages and says how many it left out", function(w)
	local m = scene(w, "ses-big")
	has(textOf(m.node(LIST .. "/cut")), "more in the dashboard", "what the file left out")
	eq(#cards(m, RECENT), 20, "a page drawn")
	w.files[`{DATA}sessions-{LIMITS.alpha}.json`] = encode({ rows = {}, pad = string.rep("x", LIMITS.read) })
	w.advance(2000)
	has(textOf(m.node("shell/body/page/tab")), "Reading the sessions…", "past the bound: none")
end, SIDEBAR)

-- ---- roundhouse's side

case("the host half writes each listed project's sessions file beside shell.json on an answer, only when it changed", function(w)
	w.respond(function(call)
		return if table.find(call.argv, "--dry-run") then { status = 1, stdout = '{"error":"no preview here"}' } else nil
	end)
	w.kv.set("projects", { { path = ALPHA } })
	w.load("host")
	w.flush()
	local watcher = w.children[1]
	local full = decode(FIXTURES["ses-whole"])
	w.say(watcher, FIXTURES["ses-whole"])
	for key, f in full.shellSessions do
		same(decode(w.files[`{DATA}sessions-{key}.json`]), f, `sessions-{key}.json`)
	end
	w.files[`{DATA}sessions-{LIMITS.alpha}.json`] = "untouched"
	w.say(watcher, FIXTURES["ses-whole"])
	eq(w.files[`{DATA}sessions-{LIMITS.alpha}.json`], "untouched", "the same answer writes nothing again")
end)
