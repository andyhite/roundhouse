--!strict
-- The Project block's Queue and Needs you (tern/ui/project/queue.luau, requests.luau) and the inspector's decisions
-- (decide.luau, drawn by inspector.luau), with the host (tern/host/project.luau, dashboard.luau's projectNeed and
-- needsPart, shell.luau's inbox) running what they send, on the fake SDK: the Queue's groups, true ranks and roles kept
-- through a search, work in flight, held-back causes (a clash apart from kata's blockers) and the related issue a press
-- away, a stopped loop, no match; Needs you oldest first with its types and filter, Reset after no match, Nothing needs
-- you; Reply and unblock, a timed-out question's options and written answer, whole-patch Approve and reasoned Reject,
-- each through its dialog and the host's checks; a question or patch that changes under a draft (refused, the draft
-- kept); a sent decision advancing the selection and the counts; the same decision reached from the Issues tab; the same
-- id in another project; keys and focus back to the row. FIXTURES `dec*` are real towerView answers
-- (test/tern/ui/project/decisions.fixtures.js). Every name starts with "decisions:".
local fake, FIXTURES = ...
local eq, same, yes, has, lacks = fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local decode, encode = fake.jsonDecode, fake.jsonEncode
local function case(name: string, run: (any) -> ())
	fake.case("decisions: " .. name, run)
end

local KITE, KITE2 = "/r/kite", "/r/kite-2"
local TOOL = "/plugin/bin/roundhouse"
local Q = "p/body/queue"
local QMAIN = Q .. "/body/main"
local QSHEET = Q .. "/body/sheet/issue"
local N = "p/body/needs"
local NMAIN = N .. "/body/main"
local NSHEET = N .. "/body/sheet/issue"
local N601, WACZ, V91S = "ask /r/kite#n601", "ask /r/kite#wacz", "ask /r/kite#v91s"

local function part(s: string): string
	return (string.gsub(s, "/", "%%2F"))
end

local function detail(id: string, title: string): string
	return encode({ id = id, title = title, status = "ready", priority = 2, labels = {}, created = "2026-11-01T10:00:00Z", updated = "2026-12-01T10:00:00Z",
		blockedBy = {}, blocks = {}, children = {}, attachments = {}, body = `The body of {id}.`, bodyMd = { { t = "div", a = { class = "rhq-text rhq-md-p", text = `The body of {id}.` }, k = {} } }, comments = {}, history = { attempts = {} } })
end

-- The host with kite and kite-2 listed and the watcher's first answer (dec, or the one named). Reads of `roundhouse issue
-- <id> --json` are answered at once; a decision (reply, approve) is left for the case to answer.
local function scene(w: any, first: string?)
	w.respond(function(call)
		if call.argv[3] == "issue" and call.argv[5] == "--json" then
			return { stdout = detail(call.argv[4], `{call.cwd} {call.argv[4]}`) }
		end
		return if table.find(call.argv, "supervise") then { status = 0, stdout = '{"projects":[]}' } else nil
	end)
	w.kv.set("projects", { { path = KITE }, { path = KITE2 } })
	w.load("host")
	w.flush()
	w.say(w.children[1], FIXTURES[first or "dec"])
	w.flush()
end

local function project(w: any, pane: number, dir: string, saved: any?): any
	local b = w.open(pane, { "open", dir }, saved, "project")
	w.flush()
	return b
end

local function answer(w: any, fixture: string, at: number?)
	local a = decode(FIXTURES[fixture])
	a.at = at
	w.say(w.children[1], encode(a))
	w.flush()
end

-- The tool's decision runs (reply, approve), each its folder and arguments after `bun <tool>`.
local function decisions(w: any): { string }
	local out = {}
	for _, c in w.calls do
		if c.argv[1] == "bun" and c.argv[2] == TOOL and (c.argv[3] == "reply" or c.argv[3] == "approve") then
			table.insert(out, `{c.cwd}: {table.concat(c.argv, " ", 3)}`)
		end
	end
	return out
end
local function call(w: any, verb: string): any
	for _, c in w.calls do
		if c.argv[3] == verb then
			return c
		end
	end
	return nil
end

-- Answers every process still open (a decision the case doesn't finish), so the case may end.
local function settle(w: any)
	for _, c in w.calls do
		if not c.answered then
			w.reply(c, { status = 0, stdout = "" })
		end
	end
	w.flush()
end

local function walk(m: any, key: string): { any }
	local out = {}
	local function go(n: any)
		table.insert(out, n)
		for _, c in n.children do
			go(c)
		end
	end
	local n = m.node(key)
	if n then
		go(n)
	end
	return out
end

local function textOf(m: any, key: string): string
	local out = {}
	for _, n in walk(m, key) do
		if n.text and n.text ~= "" then
			table.insert(out, n.text)
		end
	end
	return table.concat(out, " ")
end

-- The rows (role option) under key, each its last key part (+ " *" selected), in order.
local function rows(m: any, key: string): { string }
	local out = {}
	for _, n in walk(m, key) do
		if n.attrs.role == "option" then
			table.insert(out, (string.match(n.key, "[^/]+$") :: string) .. (if n.attrs["aria-selected"] == "true" then " *" else ""))
		end
	end
	return out
end

local function target(fixture: string, id: string): any
	return decode(FIXTURES[fixture]).shellNeeds.targets[id]
end

local function tab(m: any, id: string)
	m.click(`p/tabs/{id}`)
end

-- ---- the Queue

case("the Queue: the loop's picks with their true rank and role, work in flight, and why each is held back; a search keeps the ranks", function(w)
	scene(w)
	local m = project(w, 11, KITE).mount
	eq(textOf(m, "p/tabs"), "Issues Queue 3 Needs you 3", "three destinations with their counts")
	eq(m.node("p/tabs/needs/n").attrs["data-warn"], "true", "what needs you in warning")
	tab(m, "queue")
	eq(m.node("p/tabs/queue").attrs["aria-selected"], "true", "Queue shown")
	same(rows(m, QMAIN .. "/next"), { "vs", "a1", "rn" }, "Up next in the loop's order")
	eq(textOf(m, QMAIN .. "/next/head"), "Up next 3 Dispatch order", "its heading, count and order")
	eq(textOf(m, QMAIN .. "/next/rows/vs"), "1 Verify release signatures Implement", "rank, title and role")
	yes(m.node(QMAIN .. "/next/rows/vs/prio"), "an urgent one's flag")
	eq(textOf(m, QMAIN .. "/next/rows/rn"), "3 Update release notes Revise", "a review's revision")
	same(rows(m, QMAIN .. "/flight"), { "qjvn", "y7hp" }, "In flight, longest first")
	eq(textOf(m, QMAIN .. "/flight/rows/qjvn"), "Restore the selected tab Fixing 9m", "its activity and elapsed")
	same(rows(m, QMAIN .. "/held"), { "long", "a2", "k9" }, "Held back")
	has(textOf(m, QMAIN .. "/held/rows/long"), "May change the same files as “Preserve split positions” (both change src/layout.js)", "a clash: temporary")
	eq(m.node(QMAIN .. "/held/rows/long/sym").icon, "file-code", "its own symbol")
	has(textOf(m, QMAIN .. "/held/rows/a2"), "Waiting for Create single-use recovery tokens.", "a kata blocker")
	eq(m.node(QMAIN .. "/held/rows/a2/sym").icon, "lock", "a lock")
	eq(textOf(m, "p/foot"), "3 queued · 2 in flight · 3 held back", "the foot")
	-- a search keeps each pick's rank
	m.type(Q .. "/tools/find/q", "notes")
	same(rows(m, QMAIN), { "rn" }, "the match alone")
	eq(m.node(QMAIN .. "/next/rows/rn/rank").text, "3", "its true rank")
	m.type(Q .. "/tools/find/q", "nothing like it")
	has(textOf(m, QMAIN .. "/empty"), "No issues match “nothing like it”", "no match")
	m.click(QMAIN .. "/empty/clear")
	eq(#rows(m, QMAIN), 8, "Clear search brings every row back")
	-- no reordering: a group folds, nothing drags
	m.click(QMAIN .. "/held/head/fold")
	same(rows(m, QMAIN .. "/held"), {}, "Held back folded")
	eq(#decisions(w), 0, "nothing runs")
end)

case("a held-back issue in the inspector: why, and the session it shares files with a press away; Back returns to its row", function(w)
	scene(w)
	local m = project(w, 11, KITE).mount
	tab(m, "queue")
	m.click(QMAIN .. "/held/rows/long")
	w.flush()
	eq(m.node(Q).attrs["data-open"], "true", "the inspector open")
	has(textOf(m, QSHEET .. "/issue/queue"), "Held back May change the same files as “Preserve split positions”", "why it's held")
	has(textOf(m, QSHEET .. "/issue/shares"), "Shares files with Preserve split positions In flight", "what it waits for")
	eq(textOf(m, QSHEET .. "/head/nav/back"), "Queue", "Back names the Queue")
	m.click(QSHEET .. "/issue/shares/1")
	w.flush()
	has(textOf(m, QSHEET .. "/head/title"), "y7hp", "the session's issue inspected")
	-- a pick: its place and what the session will do
	m.click(QMAIN .. "/next/rows/a1")
	has(textOf(m, QSHEET .. "/issue/queue"), "#2 in queue · Implement 1 issue go first.", "its place")
	m.focus(Q .. "/body/sheet")
	m.press("escape")
	eq(m.focused, QMAIN .. "/next/rows/a1", "Esc: back on its row")
	eq(m.node(Q).attrs["data-open"], nil, "Esc closes it")
	m.click(QMAIN .. "/next/rows/vs")
	has(textOf(m, QSHEET .. "/issue/queue"), "#1 in queue · Implement Next when the loop picks up work.", "the next")
	m.click(QSHEET .. "/head/nav/back")
	eq(m.focused, QMAIN .. "/next/rows/vs", "focus back on its row")
end)

case("a stopped loop's Queue: the order it starts them in, nothing in flight; nothing queued is told apart", function(w)
	scene(w, "dec-stopped")
	local m = project(w, 11, KITE).mount
	tab(m, "queue")
	has(textOf(m, QMAIN .. "/stopped"), "The loop is stopped: Up next is the order it starts them in.", "said")
	same(rows(m, QMAIN .. "/next"), { "vs", "a1", "rn", "long" }, "every pick, no clash without a loop")
	eq(m.node(QMAIN .. "/flight"), nil, "nothing in flight")
	m.click(QMAIN .. "/next/rows/a1")
	has(textOf(m, QSHEET .. "/issue/queue"), "The loop is stopped", "the inspector says so too")
end)

-- ---- Needs you

case("Needs you: oldest first, each its type, decision, reason, context and age; a type filter and a search, Reset when nothing matches", function(w)
	scene(w)
	local m = project(w, 11, KITE).mount
	tab(m, "needs")
	same(rows(m, NMAIN), { part(N601), part(WACZ), part(V91S) }, "oldest first")
	eq(textOf(m, `{NMAIN}/{part(N601)}`), "Blocked run 42m Retry limit reached Three reviews flagged the same duplicate window. Window restoration · Restore windows after a crash without reopening the last active window twice",
		"type, age, decision, reason, context")
	yes(m.node(`{NMAIN}/{part(N601)}/top/prio`), "an urgent issue's flag")
	has(textOf(m, `{NMAIN}/{part(WACZ)}`), "Proposal 18m Review changes to 2 restricted files AGENTS.md and .roundhouse/config.json Release preparation", "a proposal")
	has(textOf(m, `{NMAIN}/{part(V91S)}`), "Question 7m Which shortcut should open project search?", "a timed-out question")
	eq(textOf(m, "p/foot"), "3 outstanding · Oldest first", "the foot")
	has(textOf(m, `{N}/body/sheet`), "Select a request to decide it.", "nothing chosen yet")
	m.click(N .. "/tools/type")
	m.pick(N .. "/tools/type", "proposal")
	same(rows(m, NMAIN), { part(WACZ) }, "Proposals alone")
	m.type(N .. "/tools/find/q", "shortcut")
	has(textOf(m, NMAIN .. "/empty"), "No requests match “shortcut”", "a filtered search that finds nothing")
	m.click(NMAIN .. "/empty/reset")
	same(rows(m, NMAIN), { part(N601), part(WACZ), part(V91S) }, "Reset: every request")
	eq(m.focused, N .. "/tools/find/q", "focus on the search")
	-- the same id in kite-2: its own, in its own pane
	local m2 = project(w, 12, KITE2).mount
	tab(m2, "needs")
	same(rows(m2, NMAIN), { part("ask /r/kite-2#n601") }, "kite-2's own n601")
	eq(#decisions(w), 0, "nothing runs")
end)

case("Reply and unblock: a dialog that needs instructions, roundhouse reply in its project; once sent its row leaves, the next is selected and the counts follow", function(w)
	scene(w)
	local b = project(w, 11, KITE)
	local m = b.mount
	tab(m, "needs")
	m.click(`{NMAIN}/{part(N601)}`)
	eq(m.node(N).attrs["data-open"], "true", "its inspector")
	local panel = NSHEET .. "/issue/decide"
	has(textOf(m, panel), "Retry limit reached Three reviews flagged the same duplicate window.", "what stopped it, first")
	m.click(panel .. "/acts/attempts")
	eq(m.node(NSHEET .. "/head/tabs/history").attrs["aria-selected"], "true", "Review attempts: its History")
	m.click(NSHEET .. "/head/tabs/issue")
	m.click(panel .. "/acts/reply")
	local dlg = N .. "/veil/decide"
	eq(textOf(m, dlg .. "/title"), "Reply and unblock", "the dialog")
	eq(m.focused, dlg .. "/field", "its field focused")
	eq(m.node(dlg .. "/actions/go").attrs.disabled, "true", "nothing to send yet")
	m.press("escape")
	eq(m.node(dlg), nil, "Esc cancels")
	eq(m.focused, panel .. "/acts/reply", "focus back on Reply and unblock")
	eq(#decisions(w), 0, "nothing sent")
	m.click(panel .. "/acts/reply")
	m.type(dlg .. "/field", "Isolate the duplicate-window path first.")
	m.click(dlg .. "/actions/go")
	same(decisions(w), { "/r/kite: reply n601 -m Isolate the duplicate-window path first." }, "roundhouse reply, in kite")
	eq(m.node(dlg), nil, "the dialog closed")
	eq(m.node(panel .. "/acts/reply").attrs.disabled, "true", "busy: no second send")
	w.reply(call(w, "reply"), { status = 0, stdout = "Posted your reply on n601; back to ready." })
	w.flush()
	same(rows(m, NMAIN), { part(WACZ) .. " *", part(V91S) }, "its row left, the next selected")
	eq(m.focused, `{NMAIN}/{part(WACZ)}`, "focus on it")
	eq(textOf(m, "p/tabs/needs"), "Needs you 2", "the count follows")
	eq(textOf(m, "p/foot"), "2 outstanding · Oldest first", "and the foot")
	answer(w, "dec-answered", 1e9)
	same(rows(m, NMAIN), { part(WACZ) .. " *", part(V91S) }, "the next poll agrees")
end)

case("a failed reply keeps its draft and says why; the dialog reopens with it", function(w)
	scene(w)
	local m = project(w, 11, KITE).mount
	tab(m, "needs")
	m.click(`{NMAIN}/{part(N601)}`)
	local panel, dlg = NSHEET .. "/issue/decide", N .. "/veil/decide"
	m.click(panel .. "/acts/reply")
	m.type(dlg .. "/field", "Try the restore path alone.")
	m.click(dlg .. "/actions/go")
	w.reply(call(w, "reply"), { status = 1, stderr = "roundhouse reply: kata is locked\n" })
	w.flush()
	has(textOf(m, panel .. "/error"), "kata is locked", "why")
	m.click(panel .. "/acts/reply")
	eq(m.node(dlg .. "/field").value, "Try the restore path alone.", "the draft kept")
end)

case("a reply passes on the hold it was typed against as --hold", function(w)
	scene(w, "dec-hold")
	local m = project(w, 11, KITE).mount
	tab(m, "needs")
	m.click(`{NMAIN}/{part(N601)}`)
	local panel, dlg = NSHEET .. "/issue/decide", N .. "/veil/decide"
	m.click(panel .. "/acts/reply")
	m.type(dlg .. "/field", "Keep it.")
	m.click(dlg .. "/actions/go")
	same(decisions(w), { "/r/kite: reply n601 --hold 0123456789abcdef -m Keep it." }, "the hold it was typed against, passed on")
	w.reply(call(w, "reply"), { status = 0, stdout = "Posted your reply on n601; back to ready." })
	w.flush()
end)

case("a timed-out question: its options with consequences, the recommendation, Something else; the answer goes by roundhouse reply", function(w)
	scene(w)
	local m = project(w, 11, KITE).mount
	tab(m, "needs")
	m.click(`{NMAIN}/{part(V91S)}`)
	local panel, dlg = NSHEET .. "/issue/decide", N .. "/veil/decide"
	has(textOf(m, panel), "Question Which shortcut should open project search?", "the decision")
	has(textOf(m, panel), "Recommended: Use ⇧⌘F", "the recommendation")
	m.click(panel .. "/acts/answer")
	eq(textOf(m, dlg .. "/title"), "Which shortcut should open project search?", "the dialog asks it")
	eq(textOf(m, dlg .. "/options/1"), "Use ⇧⌘F Recommended. Keeps the system search shortcut free.", "an option, its consequence, recommended")
	eq(textOf(m, dlg .. "/options/2"), "Use ⌘K Moves the command menu to a different shortcut.", "another")
	eq(m.node(dlg .. "/actions/go").attrs.disabled, "true", "nothing picked")
	m.click(dlg .. "/options/else")
	m.type(dlg .. "/other", "Use ⌘P")
	m.click(dlg .. "/options/2")
	eq(m.node(dlg .. "/options/2").attrs["aria-checked"], "true", "picked")
	eq(m.node(dlg .. "/actions/go").text, "Answer and unblock", "its send")
	m.click(dlg .. "/actions/go")
	same(decisions(w), { "/r/kite: reply v91s -m Use ⌘K" }, "the option's answer")
	settle(w)
end)

case("a question asked again under a draft: the dialog says so and sends nothing, the draft kept; the host refuses the old one too", function(w)
	scene(w)
	local b = project(w, 11, KITE)
	local m = b.mount
	tab(m, "needs")
	m.click(`{NMAIN}/{part(V91S)}`)
	local panel, dlg = NSHEET .. "/issue/decide", N .. "/veil/decide"
	m.click(panel .. "/acts/answer")
	m.click(dlg .. "/options/else")
	m.type(dlg .. "/other", "Use ⌘P")
	answer(w, "dec-asked")
	has(textOf(m, dlg .. "/stale"), "What it asks changed since you started this draft", "said")
	eq(m.node(dlg .. "/other").value, "Use ⌘P", "the draft kept")
	eq(m.node(dlg .. "/actions/go").attrs.disabled, "true", "its send off")
	-- the host, asked with the old binding, runs nothing
	local old = target("dec", V91S).asks
	b.event({ key = "x", ev = "need", value = `{b.mount.model.mount}\n{KITE}\n{b.mount.model.rev}\n{encode({ op = "reply", id = V91S, text = "Use ⌘P", ask = old })}` })
	w.flush()
	eq(#decisions(w), 0, "nothing run")
	eq(w.toasts[#w.toasts].text, "What it asks changed since you typed: read it again, then send", "refused")
	m.click(dlg .. "/stale/rebind")
	eq(m.node(dlg .. "/stale"), nil, "bound to the new question")
	m.click(dlg .. "/actions/go")
	same(decisions(w), { "/r/kite: reply v91s -m Use ⌘P" }, "the written answer")
	settle(w)
end)

case("restricted edits: the files and their diffs, Approve names the whole patch and runs roundhouse approve with its digest", function(w)
	scene(w)
	local m = project(w, 11, KITE).mount
	tab(m, "needs")
	m.click(`{NMAIN}/{part(WACZ)}`)
	local panel, dlg = NSHEET .. "/issue/decide", N .. "/veil/decide"
	has(textOf(m, panel), "Restricted edits · 2 files Review the full proposal before applying it to the project.", "what it asks")
	has(textOf(m, panel .. "/file1"), "AGENTS.md", "the first file")
	has(textOf(m, panel .. "/file1/diff"), "+Verify the signature before uploading the archive.", "its diff")
	has(textOf(m, panel .. "/file2"), ".roundhouse/config.json", "the second")
	has(textOf(m, panel .. "/facts"), "roundhouse/wacz · by generator", "branch and author")
	m.click(panel .. "/acts/approve")
	eq(textOf(m, dlg .. "/title"), "Approve both edits?", "the dialog")
	has(textOf(m, dlg), "AGENTS.md and .roundhouse/config.json", "the exact files")
	has(textOf(m, dlg .. "/lead"), "the whole patch (sha256 ", "and the whole patch, by its digest")
	eq(m.focused, dlg .. "/actions/go", "its send focused")
	m.click(dlg .. "/actions/go")
	same(decisions(w), { `/r/kite: approve wacz --patch {target("dec", WACZ).proposal.digest}` }, "roundhouse approve, the digest shown")
	settle(w)
end)

case("Reject needs a reason; a patch replaced under the dialog closes it, saying so, the reason kept; the host refuses the old digest", function(w)
	scene(w)
	local b = project(w, 11, KITE)
	local m = b.mount
	tab(m, "needs")
	m.click(`{NMAIN}/{part(WACZ)}`)
	local panel, dlg = NSHEET .. "/issue/decide", N .. "/veil/decide"
	m.click(panel .. "/acts/reject")
	eq(textOf(m, dlg .. "/title"), "Reject this proposal?", "the dialog")
	eq(m.node(dlg .. "/actions/go").attrs.disabled, "true", "a reason first")
	m.type(dlg .. "/field", "Keep the check fast.")
	answer(w, "dec-replaced")
	eq(m.node(dlg), nil, "closed by itself")
	has(textOf(m, panel .. "/noted"), "The proposal changed: review it again before you decide.", "saying why")
	b.event({ key = "x", ev = "need", value = `{m.model.mount}\n{KITE}\n{m.model.rev}\n{encode({ op = "reject", id = WACZ, text = "Keep the check fast.", digest = target("dec", WACZ).proposal.digest })}` })
	w.flush()
	eq(#decisions(w), 0, "the old digest runs nothing")
	eq(w.toasts[#w.toasts].text, "The proposal changed since it was shown: review it again", "refused")
	m.click(panel .. "/acts/reject")
	eq(m.node(dlg .. "/field").value, "Keep the check fast.", "the reason kept")
	m.click(dlg .. "/actions/go")
	same(decisions(w), { `/r/kite: approve wacz --reject -m Keep the check fast. --patch {target("dec-replaced", WACZ).proposal.digest}` }, "rejected, the new patch named")
	settle(w)
end)

case("the same decision from the Issues tab; a comment there doesn't release the hold; Nothing needs you once all are decided", function(w)
	scene(w)
	local m = project(w, 11, KITE).mount
	local main = "p/body/browser/body/main"
	local key = nil
	for _, n in walk(m, main) do
		if string.match(n.key, "[^/]+$") == "n601" and n.attrs.role == "treeitem" then
			key = n.key
		end
	end
	m.click(key :: string)
	w.flush()
	local sheet = "p/body/browser/body/sheet/issue"
	has(textOf(m, sheet .. "/issue/decide"), "Retry limit reached", "the same decision")
	eq(textOf(m, sheet .. "/head/nav/back"), "Issues", "Back names Issues")
	m.click(sheet .. "/head/tabs/comments")
	has(textOf(m, sheet .. "/comments/compose/foot/note"), "A comment won't release this hold.", "a comment is no decision")
	answer(w, "dec-none")
	tab(m, "needs")
	has(textOf(m, NMAIN .. "/empty"), "Nothing needs you Questions, proposals and blocked runs will appear here.", "all decided")
	has(textOf(m, N .. "/body/sheet"), "All caught up", "beside it")
	eq(textOf(m, "p/tabs/needs"), "Needs you 0", "counted")
	lacks(textOf(m, NMAIN), "Reset", "not a filter's empty")
end)

case("a request for another project's row, or one no longer listed, runs nothing and says why", function(w)
	scene(w)
	local b = project(w, 11, KITE2)
	local m = b.mount
	b.event({ key = "x", ev = "need", value = `{m.model.mount}\n{KITE2}\n{m.model.rev}\n{encode({ op = "reply", id = N601, text = "hi", ask = target("dec", N601).asks })}` })
	w.flush()
	eq(w.toasts[#w.toasts].text, "Nothing done: that was for another project", "kite's row from kite-2's pane")
	answer(w, "dec-answered")
	local k = project(w, 12, KITE)
	k.event({ key = "x", ev = "need", value = `{k.mount.model.mount}\n{KITE}\n{k.mount.model.rev}\n{encode({ op = "reply", id = N601, text = "hi", ask = target("dec", N601).asks })}` })
	w.flush()
	eq(w.toasts[#w.toasts].text, "That item is no longer listed", "answered elsewhere")
	eq(#decisions(w), 0, "nothing ran")
end)

-- The tool's agent runs (unblock, plan), each its folder and arguments after `bun <tool>`.
local function agentRuns(w: any): { string }
	local out = {}
	for _, c in w.calls do
		if c.argv[1] == "bun" and c.argv[2] == TOOL and (c.argv[3] == "unblock" or c.argv[3] == "plan") then
			table.insert(out, `{c.cwd}: {table.concat(c.argv, " ", 3)}`)
		end
	end
	return out
end

case("Unblock with agent and Walk me through all N beside a question's answer, Plan with agent on a mirror: each opens its agent's tab in its own project, answering nothing", function(w)
	scene(w)
	local m = project(w, 11, KITE).mount
	tab(m, "needs")
	m.click(`{NMAIN}/{part(N601)}`)
	local acts = NSHEET .. "/issue/decide/acts"
	eq(textOf(m, acts), "Reply and unblock… Review attempts Unblock with agent Walk me through all 2", "a blocked run's answer, then its agent actions")
	m.click(acts .. "/unblock")
	same(agentRuns(w), { "/r/kite: unblock n601 --tern" }, "roundhouse unblock, in kite, in a Tern tab")
	w.reply(call(w, "unblock"), { status = 0, stdout = '{"block":42}' })
	w.flush()
	local opens = {}
	for _, e in w.events do
		if e.open then
			table.insert(opens, e.open)
		end
	end
	same(opens, { "roundhouse://focus/42" }, "its tab shown")
	eq(w.toasts[#w.toasts].text, "Opened an agent for n601", "said")
	m.click(acts .. "/walk")
	eq(agentRuns(w)[2], "/r/kite: unblock --all --tern", "Walk me through all: every question of kite")
	settle(w)
	same(rows(m, NMAIN), { part(N601) .. " *", part(WACZ), part(V91S) }, "the hold stays: nothing was answered")
	eq(#decisions(w), 0, "no reply or approve ran")
	-- the same id in kite-2: its one question, no Walk, run in kite-2
	local m2 = project(w, 12, KITE2).mount
	tab(m2, "needs")
	m2.click(`{NMAIN}/{part("ask /r/kite-2#n601")}`)
	eq(m2.node(acts .. "/walk"), nil, "one question: no Walk me through")
	m2.click(acts .. "/unblock")
	eq(agentRuns(w)[3], "/r/kite-2: unblock n601 --tern", "kite-2's own n601, in kite-2")
	settle(w)
end)

case("a tracker ticket's mirror offers Plan with agent instead of Unblock with agent; the question left has no Walk me through", function(w)
	scene(w, "dec-mirror")
	local m = project(w, 11, KITE).mount
	tab(m, "needs")
	m.click(`{NMAIN}/{part(N601)}`)
	local acts = NSHEET .. "/issue/decide/acts"
	eq(m.node(acts .. "/unblock"), nil, "no Unblock with agent on a mirror")
	m.click(acts .. "/plan")
	same(agentRuns(w), { "/r/kite: plan n601 --tern" }, "roundhouse plan, in kite, in a Tern tab")
	settle(w)
	m.click(`{NMAIN}/{part(V91S)}`)
	yes(m.node(acts .. "/unblock"), "the question: Unblock with agent")
	eq(m.node(acts .. "/walk"), nil, "the only one: no Walk me through")
end)

case("keys: ←/→ between destinations, ↑/↓ and ↵ in Needs you, Esc back to the row; a reload keeps the tab, selection and drafts", function(w)
	scene(w)
	local b = project(w, 11, KITE)
	local m = b.mount
	m.focus("p/tabs/issues")
	m.press("right")
	eq(m.node("p/tabs/queue").attrs["aria-selected"], "true", "→ Queue")
	m.press("right")
	eq(m.focused, "p/tabs/needs", "→ Needs you, focused")
	m.click(`{NMAIN}/{part(N601)}`)
	m.press("escape")
	m.focus(`{NMAIN}/{part(N601)}`)
	m.press("down")
	eq(m.focused, `{NMAIN}/{part(WACZ)}`, "↓")
	m.press("enter")
	eq(m.node(N).attrs["data-open"], "true", "↵ opens it")
	m.press("escape")
	eq(m.focused, `{NMAIN}/{part(WACZ)}`, "Esc: back on its row")
	m.click(`{NMAIN}/{part(N601)}`)
	m.click(NSHEET .. "/issue/decide/acts/reply")
	m.type(N .. "/veil/decide/field", "Half a thought")
	m.press("escape")
	w.close(11)
	local b2 = project(w, 11, KITE, b.saved)
	m = b2.mount
	eq(m.node("p/tabs/needs").attrs["aria-selected"], "true", "the tab kept")
	eq(m.node(`{NMAIN}/{part(N601)}`).attrs["aria-selected"], "true", "the selection kept")
	m.click(NSHEET .. "/issue/decide/acts/reply")
	eq(m.node(N .. "/veil/decide/field").value, "Half a thought", "the draft kept")
	eq(#decisions(w), 0, "nothing sent by any of it")
end)

case("an arrival on a request (the open args' need) shows Needs you with it selected and its inspector open, its issue read, once; an arrival on an issue shows the Issues tab on it", function(w)
	scene(w)
	local m = w.open(11, { "open", KITE, "need", WACZ }, nil, "project")
	w.flush()
	local mount = m.mount
	eq(mount.node("p/tabs/needs").attrs["aria-selected"], "true", "Needs you shown")
	same(rows(mount, NMAIN), { part(N601), part(WACZ) .. " *", part(V91S) }, "wacz selected")
	yes(mount.node(NSHEET), "its inspector open")
	local c = call(w, "issue")
	same({ c.cwd, c.argv[4] }, { KITE, "wacz" }, "its issue read")
	mount.click(`{NMAIN}/{part(V91S)}`)
	answer(w, "dec")
	same(rows(mount, NMAIN), { part(N601), part(WACZ), part(V91S) .. " *" }, "the arrival isn't followed again")
	local i = w.open(12, { "open", KITE, "issue", "a1" }, nil, "project")
	w.flush()
	eq(i.mount.node("p/tabs/issues").attrs["aria-selected"], "true", "Issues shown")
	eq(i.mount.node("p/body/browser/body/sheet/issue/head/nav/ref").text, "kite#a1", "a1's inspector open")
	settle(w)
end)

-- The Issues tab's inspector goes with Back while the dialog stays over the block: focus has nowhere to go back to, and
-- asking a real Tern to focus a key the entry no longer draws faults the whole entry.
case("Cancel, Escape and a send give focus back to the decision's button only while it's drawn", function(w)
	scene(w)
	local m = project(w, 11, KITE).mount
	local sheet, dlg = "p/body/browser/body/sheet/issue", "p/body/browser/veil/decide"
	local function open()
		for _, n in walk(m, "p/body/browser/body/main") do
			if string.match(n.key, "[^/]+$") == "n601" and n.attrs.role == "treeitem" then
				m.click(n.key)
			end
		end
		w.flush()
		m.click(sheet .. "/issue/decide/acts/reply")
		w.flush()
	end
	open()
	m.click(dlg .. "/actions/cancel")
	eq(m.focused, sheet .. "/issue/decide/acts/reply", "Cancel: back on Reply and unblock")
	m.click(sheet .. "/issue/decide/acts/reply")
	m.click(sheet .. "/head/nav/back")
	w.flush()
	eq(m.node(sheet), nil, "the inspector went")
	yes(m.node(dlg), "the dialog still open")
	m.click(dlg .. "/actions/cancel")
	eq(m.node(dlg), nil, "Cancel closes it")
	yes(m.node("p/body/browser/body/main"), "the block still drawn")
	open()
	m.click(sheet .. "/head/nav/back")
	m.focus(dlg)
	m.press("escape")
	eq(m.node(dlg), nil, "Escape closes it")
	yes(m.node("p/body/browser/body/main"), "the block still drawn")
	open()
	m.type(dlg .. "/field", "Isolate the duplicate-window path first.")
	m.click(sheet .. "/head/nav/back")
	m.click(dlg .. "/actions/go")
	same(decisions(w), { "/r/kite: reply n601 -m Isolate the duplicate-window path first." }, "sent")
	eq(m.node(dlg), nil, "the dialog closed")
	yes(m.node("p/body/browser/body/main"), "the block still drawn")
	settle(w)
end)
