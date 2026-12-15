--!strict
-- A failed session's Copy diagnostic report…, on real towerView answers (cases-report.fixtures.js): gamma's finished
-- sessions, six of them: five whose sheet offers it (src/diagnostic.js builds the text), one that landed. The review that
-- shows exactly what would be copied, the clipboard written only by a click or ↵ on its Copy (success told only then; a
-- refusal told as one and the review kept), and a report that went stale (another selection, a poll that changed or
-- dropped it).
local fake, FIXTURES = ...
local case, eq, same, yes, has, lacks = fake.case, fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local decode, find = fake.jsonDecode, fake.find

local DIR = "/r/gamma"

-- The watcher's answer `fixture`, at its latest input line's `at`.
local function answer(w: any, watcher: any, fixture: string)
	local text = FIXTURES[fixture]
	local n = #watcher.writes
	local at = if n > 0 then decode(watcher.writes[n]).at else 0
	if at > 0 then
		text = string.sub(text, 1, -2) .. `,"at":{at}}`
	end
	w.say(watcher, text)
	w.flush()
end

-- The host half with gamma listed, a block open on its Sessions and `report` answered: (block, watcher).
local function scene(w: any): (any, any)
	w.respond(function(call)
		return if table.find(call.argv, "--dry-run") then { status = 1, stdout = '{"error":"no preview here"}' } else nil
	end)
	w.kv.set("projects", { { path = DIR } })
	w.load("host")
	local b = w.open(5)
	w.flush()
	local watcher = w.children[1]
	answer(w, watcher, "report")
	b.event({ ev = "action", act = "open", value = DIR })
	b.event({ ev = "select", id = "main.frame.page.nav", item = "sessions" })
	return b, watcher
end

local function select(b: any, run: string)
	b.event({ ev = "action", act = "row", value = `done {run}` })
	b.view()
end
local function sheet(b: any): any
	return find(b.view().layer, "overlay", "sheet")
end
local function review(b: any): any
	return find(b.view().layer, "overlay", "report")
end
-- The text of the report towerView gave `run` in fixture (the one the block has to show and copy).
local function reportOf(fixture: string, run: string): string
	return decode(FIXTURES[fixture]).targets[`done {run}`].report
end
local function toasts(w: any, level: string): number
	local n = 0
	for _, t in w.toasts do
		n += if t.level == level then 1 else 0
	end
	return n
end

case("report: a failed, blocked or tab-closed session's sheet offers Copy diagnostic report…, a session that landed has none, and nothing is copied by drawing, selecting or polling", function(w)
	local b, watcher = scene(w)
	for _, run in { "f1r", "f2r", "f3r", "f4r", "f6r" } do
		select(b, run)
		local button = find(sheet(b), "button", "copy-report")
		yes(button, `{run}'s sheet has the button`)
		eq(button.p.text, "Copy diagnostic report…", "its label")
		eq(button.p.actions.click, `report-open=done {run}`, "it opens the review of its own row")
		yes(not review(b), "and the review is closed until it is pressed")
	end
	select(b, "f5r")
	yes(sheet(b), "the landed session's sheet")
	eq(find(sheet(b), "button", "copy-report"), nil, "no report for a session that landed")
	answer(w, watcher, "report")
	eq(#w.copies, 0, "nothing was copied")
	eq(toasts(w, "success"), 0, "and nothing said it was")
end)

case("report: its review shows exactly the text that would be copied, and copies nothing until Copy; Cancel, Esc and a press outside close it", function(w)
	local b = scene(w)
	select(b, "f1r")
	b.press("layer", "copy-report")
	yes(review(b), "the review opens")
	eq(review(b).p.modal, true, "a modal over the block")
	eq(find(review(b), "code", "text").p.text, reportOf("report", "f1r"), "exactly the report's text")
	has(fake.text(review(b)), "Nothing is copied until you press Copy", "it says so")
	same({ find(review(b), "button", "copy").p.variant, find(review(b), "button", "copy").p.keys }, { "primary", { "enter" } }, "Copy is its primary button, on ↵")
	eq(#w.copies, 0, "shown, not copied")
	b.press("layer", "cancel")
	yes(not review(b), "Cancel closes it")
	b.press("layer", "copy-report")
	b.key("escape")
	b.view()
	yes(not review(b), "Esc closes it")
	b.press("layer", "copy-report")
	b.key("a", "a")
	b.view()
	yes(review(b), "another key leaves it open")
	b.outside()
	yes(not review(b), "a press outside closes it")
	eq(#w.copies, 0, "no copy by any of them")
	eq(toasts(w, "success"), 0, "and no success")
	yes(sheet(b), "the sheet is still there")
end)

case("report: Copy puts the reviewed text on the clipboard once per click or ↵, and says so only then", function(w)
	local b = scene(w)
	select(b, "f1r")
	b.press("layer", "copy-report")
	b.press("layer", "copy")
	eq(#w.copies, 1, "one copy")
	same({ w.copies[1].pane, w.copies[1].text }, { 5, reportOf("report", "f1r") }, "of the reviewed text, from this block")
	yes(not review(b), "the review is closed")
	same({ w.toasts[#w.toasts].level, w.toasts[#w.toasts].text }, { "success", "Copied the diagnostic report" }, "and told")
	eq(toasts(w, "success"), 1, "once")
	-- ↵ does what Copy does
	b.press("layer", "copy-report")
	b.key("enter")
	b.view()
	eq(#w.copies, 2, "↵ copies too")
	eq(toasts(w, "success"), 2, "and says so")
	-- the report the secrets were taken out of is what was copied
	local copied = w.copies[2].text
	for _, secret in decode(FIXTURES.secrets) do
		lacks(copied, secret, "no synthetic credential, home path or terminal escape in the copy")
	end
	has(copied, "[redacted]", "the credentials are marked")
end)

case("report: a clipboard that refuses toasts the error, never success, and keeps the review for another try", function(w)
	local b = scene(w)
	select(b, "f1r")
	b.press("layer", "copy-report")
	w.copyFails = "Permission denied (os error 13)"
	b.press("layer", "copy")
	eq(#w.copies, 0, "nothing was copied")
	eq(toasts(w, "success"), 0, "no success toast")
	same({ w.toasts[#w.toasts].level, w.toasts[#w.toasts].text }, { "error", "Can't copy the report" }, "the error says so")
	has(w.toasts[#w.toasts].sub or "", "Permission denied", "and why")
	yes(review(b), "the review stays open")
	b.key("enter")
	b.view()
	eq(toasts(w, "success"), 0, "↵ is refused the same way")
	w.copyFails = nil
	b.press("layer", "copy")
	eq(#w.copies, 1, "the next try copies")
	eq(toasts(w, "success"), 1, "and only that one says so")
end)

case("report: a stale click copies nothing: the selection moved, a poll changed the report, or its session went", function(w)
	local b, watcher = scene(w)
	-- the button drawn for f1, pressed after the selection moved to f2: no review of either
	select(b, "f1r")
	local stale = find(sheet(b), "button", "copy-report").p.actions.click
	select(b, "f2r")
	b.click(stale)
	b.view()
	yes(not review(b), "no review opens for the session no longer selected")
	eq(w.toasts[#w.toasts].text, "That session isn't selected any more", "and it says so")
	-- a poll changed f1's report under the open review: the review closes
	select(b, "f1r")
	b.press("layer", "copy-report")
	yes(review(b), "f1's review is open")
	answer(w, watcher, "changed")
	yes(not review(b), "closed by the poll that changed its report")
	yes(sheet(b), "f1's sheet shows on")
	eq(#w.copies, 0, "nothing copied")
	-- a Copy that still reaches an out-of-date review (an event queued before the poll) refuses it
	b.state.report = { key = "done f1r", text = reportOf("report", "f1r") }
	b.click("report-copy")
	b.view()
	yes(not review(b), "refused")
	eq(#w.copies, 0, "nothing copied from the old text")
	same({ w.toasts[#w.toasts].level, w.toasts[#w.toasts].text }, { "warning", "That report changed or its session is gone" }, "and said")
	eq(toasts(w, "success"), 0, "never success")
	-- the session gone from the answer: the review and the sheet go with it
	b.press("layer", "copy-report")
	yes(review(b), "reviewed again")
	answer(w, watcher, "gone")
	yes(not review(b), "the review goes with its session")
	eq(b.state.report, nil, "its state too")
	eq(#w.copies, 0, "still nothing copied")
end)

case("report: what is missing reads unavailable, and a huge last comment is cut from its start and marked", function(w)
	local b = scene(w)
	local none = reportOf("report", "f2r")
	for _, line in { "omp session: unavailable", "Model: unavailable", "Started: unavailable", "Last comment on the issue when it ended: unavailable" } do
		has(none, line, "f2, which the log kept almost nothing of")
	end
	local big = reportOf("report", "f3r")
	has(big, "[truncated]", "f3's cut comment says so")
	has(big, "the last line", "from its start: the end stays")
	lacks(big, "noise line 0\n", "and the beginning is left out")
	yes(#big < 2500, "bounded")
	select(b, "f3r")
	b.press("layer", "copy-report")
	eq(find(review(b), "code", "text").p.text, big, "the review shows the cut text as it is")
end)
