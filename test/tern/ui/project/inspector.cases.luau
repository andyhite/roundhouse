--!strict
-- The Project block's inspector (tern/ui/project/inspector.luau, drawn by browser.luau, its events run by tern/host/project.luau
-- and dashboard.luau's issueEvent) on the fake SDK: an issue and a parent inspected (head, criteria, relations that
-- navigate), criteria that open in place on their findings (a failed one, a stale one, through a refresh),
-- from the Tree and from the Board; comments with kata's threaded replies, the hold note, one post at a time,
-- a failed reply that keeps its draft and target, a refresh while typing, a stale reply target refused, a post refused
-- before it ran (on its way across a new model; on a closed or unlisted issue) giving its draft back; History with
-- several attempts and with none; the same id in two projects; keys between the tabs and back to the row. FIXTURES:
-- `proj-rich` (project.fixtures.js, real towerView output) and `det-*` (inspector.fixtures.js, real `roundhouse issue
-- --json` output). Every name starts with "inspector:".
local fake, FIXTURES = ...
local eq, same, yes, has, lacks = fake.eq, fake.same, fake.yes, fake.has, fake.lacks
local function case(name: string, run: (any) -> ())
	fake.case("inspector: " .. name, run)
end

local KITE, KITE2 = "/r/kite", "/r/kite-2"
local TOOL = "/plugin/bin/roundhouse"
local BR = "p/body/browser"
local MAIN = BR .. "/body/main"
local SHEET = BR .. "/body/sheet"
local Q = SHEET .. "/issue"
local TABS = Q .. "/head/tabs"
local FIELD = Q .. "/comments/compose/field"
local POST = Q .. "/comments/compose/foot/post"

-- The host with kite and kite-2 listed and proj-rich answered. Reads of `roundhouse issue <id> --json` are answered from
-- the det-* fixtures by folder and id (o.details overrides one: "<dir> <id>" -> fixture); a post (comment, reply) is
-- answered as o.post says: "ok", "fail" or "hold" (left pending for the case).
local function scene(w: any, o: any?): any
	local opts = o or {}
	opts.post = opts.post or "ok"
	opts.details = opts.details or {}
	w.respond(function(call)
		if call.argv[3] == "issue" and call.argv[5] == "--json" then
			local name = opts.details[`{call.cwd} {call.argv[4]}`]
				or (if call.cwd == KITE2 then `det-{call.argv[4]}-2` else `det-{call.argv[4]}`)
			return if FIXTURES[name] then { stdout = FIXTURES[name] } else { status = 1, stderr = `roundhouse issue: no {name}` }
		elseif call.argv[3] == "issue" and call.argv[5] == "comment" then
			if opts.post == "hold" then
				return nil
			end
			return if opts.post == "ok" then { stdout = "Posted." } else { status = 1, stderr = "roundhouse issue: kata comment: the kata daemon is down" }
		end
		return if table.find(call.argv, "supervise") then { status = 0, stdout = '{"projects":[]}' } else nil
	end)
	w.kv.set("projects", { { path = KITE }, { path = KITE2 } })
	w.load("host")
	w.flush()
	w.say(w.children[1], FIXTURES[opts.fixture or "proj-rich"])
	w.flush()
	return opts
end

local function project(w: any, pane: number, dir: string, saved: any?): any
	local b = w.open(pane, { "open", dir }, saved, "project")
	w.flush()
	return b
end

-- Every node under key (itself included) in tree order.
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

local function at(m: any, id: string): string
	for _, n in walk(m, MAIN) do
		if (n.attrs.role == "treeitem" or n.attrs.role == "option") and string.match(n.key, "[^/]+$") == id then
			return n.key
		end
	end
	error(`no row for {id}`)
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

-- The tool's runs, each its arguments after `bun <tool>` and the folder it ran in.
local function runs(w: any): { string }
	local out = {}
	for _, c in w.calls do
		if c.argv[1] == "bun" and c.argv[2] == TOOL then
			table.insert(out, `{c.cwd}: {table.concat(c.argv, " ", 3)}`)
		end
	end
	return out
end

local function posts(w: any): { string }
	local out = {}
	for _, r in runs(w) do
		if string.find(r, " comment ", 1, true) then
			table.insert(out, r)
		end
	end
	return out
end

local function inspect(w: any, m: any, id: string)
	m.click(at(m, id))
	w.flush()
end

case("an issue: its head stays across the tabs, its criteria, the issue it blocks and its parent a press away", function(w)
	scene(w)
	local m = project(w, 11, KITE).mount
	inspect(w, m, "n601")
	eq(textOf(m, Q .. "/head/nav/up"), "Window restoration", "its parent's title before the id")
	eq(m.node(Q .. "/head/nav/ref").text, "kite#n601", "its qualified id")
	eq(m.node(Q .. "/head/title").text, "Restore windows after a crash without reopening the last active window twice", "its whole title")
	eq(textOf(m, Q .. "/head/line"), "Blocked Question Urgent", "ticket status · what needs you · priority")
	eq(m.node(Q .. "/head/line/now").attrs["data-tone"], "warning", "what needs you in the warning tone, and in words")
	eq(textOf(m, TABS), "Issue Comments 2 History 6", "the tabs with muted counts")
	eq(m.node(TABS .. "/issue").attrs["aria-selected"], "true", "Issue first")
	-- Issue: the description, then each criterion with its state, then what it blocks
	local issue = textOf(m, Q .. "/issue")
	has(issue, "Description Reopen each project window exactly once.", "the description first")
	lacks(issue, "Retry limit", "no intervention chrome before R4c")
	same({ textOf(m, Q .. "/issue/criteria/ac1"), textOf(m, Q .. "/issue/criteria/ac2"), textOf(m, Q .. "/issue/criteria/ac3") }, {
		"Restore all windows after a forced quit. Passed", "Open the last active window exactly once. Failed in round 1",
		"Preserve the selected document. Round 1 result is stale: the criterion changed since" }, "criterion-level state")
	eq(m.node(Q .. "/issue/criteria/ac2/head/sym").icon, "warn", "a failed round has its own symbol")
	eq(m.node(Q .. "/issue/children"), nil, "criteria aren't listed again as children")
	has(textOf(m, Q .. "/issue/blocks"), "Blocks Retain split ratios across display changes Open", "what it blocks")
	has(textOf(m, Q .. "/issue/more"), "restore.png", "its attachment kept")
	has(textOf(m, Q .. "/issue/more"), "Open issue", "its actions kept")
	-- History: the head stays
	m.click(TABS .. "/history")
	eq(m.node(Q .. "/head/nav/ref").text, "kite#n601", "the head stays on History")
	-- the related issue it blocks: selected and inspected, the section kept
	m.click(TABS .. "/issue")
	m.click(Q .. "/issue/blocks/1")
	w.flush()
	eq(m.model.issues.detail.issue, "long", "the blocked issue selected")
	eq(m.node(at(m, "long")).attrs["aria-selected"], "true", "and drawn selected")
	-- the parent from the head
	inspect(w, m, "n601")
	m.click(Q .. "/head/nav/up")
	w.flush()
	eq(m.model.issues.detail.issue, "win", "the parent inspected")
end)

case("a parent: its children with closed/total, each a press away, and no history yet", function(w)
	scene(w)
	local m = project(w, 11, KITE).mount
	inspect(w, m, "win")
	eq(m.node(Q .. "/head/nav/up"), nil, "a top-level parent has no parent crumb")
	eq(textOf(m, Q .. "/issue/children/h"), "Children 1/3", "closed/total of its children")
	has(textOf(m, Q .. "/issue/children"), "Session layout Ready", "a child and its status, as the list says it")
	eq(textOf(m, Q .. "/issue/children/1"), "Restore windows after a crash without reopening the last active window twice Question",
		"the list's row says what needs you where kata's own read only knows it is blocked")
	has(textOf(m, Q .. "/issue/desc"), "No description", "an empty description said so")
	eq(textOf(m, TABS), "Issue Comments 0 History 0", "nothing yet, counted as 0")
	m.click(TABS .. "/history")
	eq(textOf(m, Q .. "/history"), "No session has worked on this issue yet.", "empty history, not unknown")
	m.click(TABS .. "/comments")
	has(textOf(m, Q .. "/comments"), "No comments yet", "no comments")
	m.click(TABS .. "/issue")
	m.click(Q .. "/issue/children/2")
	w.flush()
	eq(m.model.issues.detail.issue, "lay", "a child inspected")
end)

local MIX = {
	{ "Tighten the restore path Revising", "pen", "accent" },
	{ "Repair the launch test Awaiting fix", "wrench", "muted" },
	{ "Publish the notes Blocked by 1", "lock", "muted" },
	{ "Choose the default theme Question", "help", "warning" },
	{ "Sign the build Verifying", "check", "accent" },
	{ "Merge the changelog Unknown", "slash-circle", "muted" },
	{ "WEB-7 mirror Unknown", "slash-circle", "muted" },
	{ "Bump the version Done", "check", "muted" },
	{ "Drop the legacy installer Won't fix", "minus", "muted" },
	{ "Bump the version again Duplicate", "minus", "muted" },
	{ "Old release script Superseded", "minus", "muted" },
	{ "Tidy the readme Closed", "minus", "muted" },
}

local function childRows(m: any): { string }
	local out = {}
	for i = 1, #MIX do
		local sym = m.node(`{Q}/issue/children/{i}/sym`)
		table.insert(out, `{textOf(m, `{Q}/issue/children/{i}`)} [{sym and sym.icon or ""} {sym and sym.attrs["data-tone"] or ""}]`)
	end
	return out
end

local function mixWant(over: { [number]: string }?): { string }
	local out = {}
	for i, x in MIX do
		table.insert(out, (over and over[i]) or `{x[1]} [{x[2]} {x[3]}]`)
	end
	return out
end

case("a parent's children say what the Issues list says: what runs, what needs you, what blocks them and how each closed", function(w)
	scene(w, { fixture = "proj-mix" })
	local m = project(w, 11, KITE).mount
	inspect(w, m, "mix")
	eq(textOf(m, Q .. "/issue/children/h"), "Children 5/12", "every resolved child counted, shipped or not; the criterion apart")
	same(childRows(m), mixWant(), "each child with the list's status, symbol and tone; the check its session runs is the loop's to say")
	has(textOf(m, Q .. "/issue/criteria"), "The build is signed Not yet reviewed", "the acceptance criterion kept apart")
	m.click(Q .. "/issue/children/2")
	w.flush()
	eq(m.model.issues.detail.issue, "fix", "a child inspected")
end)

case("children the list doesn't have say what kata alone says, Unknown where that is nothing, and aren't a press away", function(w)
	scene(w, { details = { [`{KITE} win`] = "det-mix" } })
	local m = project(w, 11, KITE).mount
	inspect(w, m, "win")
	eq(textOf(m, Q .. "/issue/children/h"), "Children 5/12", "closed/total from the detail")
	same(childRows(m), mixWant({ [5] = "Sign the build Implementing [code accent]" }), "no loop facts: its check isn't known, and nothing is invented")
	eq(m.node(Q .. "/issue/children/2").attrs.disabled, "true", "not in this list: no press")
end)

case("criteria: a failed one opens in place on its round and evidence, a stale one says so, kept through a refresh; no child listed twice, Back to the row", function(w)
	scene(w)
	local m = project(w, 11, KITE).mount
	inspect(w, m, "n601")
	local C = Q .. "/issue/criteria"
	eq(textOf(m, C .. "/h"), "Criteria 1/3", "passed of the active criteria")
	eq(m.node(C .. "/ac3/head/sym").icon, "clock", "a finding made against other text is stale")
	eq(m.node(C .. "/ac2/head/sym").icon, "warn", "a failure in the warning tone")
	eq(m.node(C .. "/ac2/head/sym").attrs["data-tone"], "warning", "and its tone")
	eq(m.node(C .. "/ac2/head").attrs["aria-expanded"], "false", "folded")
	-- the failed criterion: a native button (↵ and Space press it), focus kept on it through the redraw
	m.focus(C .. "/ac2/head")
	m.click(C .. "/ac2/head")
	eq(m.node(C .. "/ac2/head").attrs["aria-expanded"], "true", "a press opens it")
	eq(m.focused, C .. "/ac2/head", "focus stays on it")
	local c2 = textOf(m, C .. "/ac2/body")
	has(c2, "Round 1 · Failed", "its round and result")
	has(c2, "Finding Two windows opened after a forced quit", "the evaluator's finding")
	has(c2, "Commit 111111111111", "the reviewed commit")
	has(c2, "Evaluator e1", "by which attempt")
	has(c2, "Evidence bun test restore (exit 1)", "its evidence")
	m.click(C .. "/ac3/head")
	has(textOf(m, C .. "/ac3/body"), "Round 1 · Passed · stale", "the stale round, said so")
	eq(m.node(Q .. "/issue/children"), nil, "no criterion listed again as a child")
	-- a refresh keeps both open
	w.say(w.children[1], FIXTURES["proj-rich-moved"])
	w.flush()
	eq(m.node(C .. "/ac2/head").attrs["aria-expanded"], "true", "the criterion open through a refresh")
	yes(m.node(C .. "/ac3/body"), "the stale one too")
	-- folded again, then Back to its row
	m.click(C .. "/ac2/head")
	eq(m.node(C .. "/ac2/body"), nil, "folded")
	m.click(Q .. "/head/nav/back")
	eq(m.node(SHEET), nil, "Back closes the inspector")
	eq(m.focused, at(m, "n601"), "focus back on its row")
end)

case("the Board's card opens the same inspector, beside the lanes", function(w)
	scene(w)
	local m = project(w, 11, KITE).mount
	m.click(BR .. "/tools/view")
	m.click(BR .. "/veil/view/layouts/board")
	m.click(BR .. "/veil/view/actions/apply")
	m.click(MAIN .. "/blocked/cards/n601")
	w.flush()
	m.focus(MAIN .. "/blocked/cards/n601")
	m.press("enter")
	eq(m.node(BR).attrs["data-open"], "true", "beside the lanes")
	eq(m.node(Q .. "/head/nav/ref").text, "kite#n601", "the same issue")
	eq(textOf(m, TABS), "Issue Comments 2 History 6", "the same tabs")
end)

case("comments: a reply quotes what it answers, posts through kata's threading and never releases the hold", function(w)
	local o = scene(w, { post = "hold" })
	local b = project(w, 11, KITE)
	local m = b.mount
	inspect(w, m, "n601")
	m.click(TABS .. "/comments")
	local L = Q .. "/comments/list"
	same({ textOf(m, L .. "/01C1/by"), textOf(m, L .. "/01C2/by") }, { "evaluator 2026-12-10 09:40 Reply", "generator 2026-12-10 10:10 Reply" }, "author, time and Reply")
	has(m.node(L .. "/01C2/quote").text, "Replying to evaluator: The last active window appears twice", "the reply quotes what it answers")
	eq(m.node(L .. "/01C1/quote"), nil, "a plain comment quotes nothing")
	eq(m.node(Q .. "/comments/compose/foot/note").text, "A comment won't release this hold.", "the hold note")
	-- Reply on the first comment: the field answers it
	m.click(L .. "/01C1/by/reply")
	has(m.node(Q .. "/comments/compose/to/t").text, "Replying to evaluator: The last active window", "the target above the field")
	eq(m.node(POST).attrs.disabled, "true", "nothing to post yet")
	m.type(FIELD, "Restore wins; skip the default window.")
	eq(textOf(m, POST), "Post reply", "Post reply")
	-- a refresh while typing keeps the text and its target
	w.say(w.children[1], FIXTURES["proj-rich-moved"])
	w.flush()
	eq(m.node(FIELD).value, "Restore wins; skip the default window.", "the draft through a refresh")
	yes(m.node(Q .. "/comments/compose/to"), "and its target")
	m.click(POST)
	w.flush()
	same(posts(w), { "/r/kite: issue n601 comment -m Restore wins; skip the default window. --reply c:aaaa01" }, "one threaded reply, in its folder")
	eq(m.node(POST).attrs.disabled, "true", "Posting… can't post again")
	eq(textOf(m, POST), "Posting…", "says so")
	-- a second post sent anyway is refused by the host: one at a time per issue
	b.event({ ev = "reply", value = `{m.model.mount}\n{KITE}\n{m.model.rev}\n{KITE}\nn601\n99\nc:aaaa01\nAgain` })
	w.flush()
	eq(#posts(w), 1, "no second post while the first is on its way")
	-- nothing but the comment ran: no status write, no reply/unblock
	for _, r in runs(w) do
		yes(string.match(r, "^/r/kite: issue %w+ %-%-json$") or string.match(r, "^/r/kite: issue n601 comment %-m "), `only reads and the comment ran: {r}`)
	end
	-- posted: the draft and its target go
	o.post = "ok"
	local pending = nil
	for _, c in w.calls do
		if not c.answered and c.argv[5] == "comment" then
			pending = c
		end
	end
	w.reply(pending, { stdout = "Posted your reply on n601." })
	w.flush()
	eq(m.node(FIELD).value or "", "", "the draft went")
	eq(m.node(Q .. "/comments/compose/to"), nil, "and its target")
	eq(textOf(m, POST), "Comment", "back to Comment")
end)

case("a failed reply keeps its text and target and says why; a plain comment posts without --reply", function(w)
	local o = scene(w, { post = "fail" })
	local m = project(w, 11, KITE).mount
	inspect(w, m, "n601")
	m.click(TABS .. "/comments")
	m.click(Q .. "/comments/list/01C2/by/reply")
	m.type(FIELD, "Which test?")
	m.click(POST)
	w.flush()
	has(m.node(Q .. "/comments/compose/error").text, "the kata daemon is down", "why it failed")
	eq(m.node(FIELD).value, "Which test?", "the text kept")
	has(m.node(Q .. "/comments/compose/to/t").text, "Replying to generator", "the target kept")
	-- Cancel the target: a plain comment
	o.post = "ok"
	m.click(Q .. "/comments/compose/to/cancel")
	m.click(POST)
	w.flush()
	local p = posts(w)
	eq(p[#p], "/r/kite: issue n601 comment -m Which test?", "a plain comment, no --reply")
	eq(m.node(FIELD).value or "", "", "posted: the draft went")
end)

case("a reply whose target left the issue is refused before anything runs, by the inspector and by the host", function(w)
	local o = scene(w)
	local b = project(w, 11, KITE)
	local m = b.mount
	inspect(w, m, "n601")
	m.click(TABS .. "/comments")
	m.click(Q .. "/comments/list/01C1/by/reply")
	m.type(FIELD, "Agreed")
	-- the issue read again, the first comment gone
	o.details[`{KITE} n601`] = "det-n601-gone"
	b.event({ ev = "issue-retry", value = `{m.model.mount}\n{KITE}\n{m.model.rev}\n{KITE}\nn601` })
	w.flush()
	eq(m.node(Q .. "/comments/list/01C1"), nil, "the target is gone")
	eq(m.node(Q .. "/comments/compose/to/t").text, "The comment this answers is no longer on the issue", "said in its place")
	eq(m.node(POST).attrs.disabled, "true", "Post reply can't post")
	eq(m.node(FIELD).value, "Agreed", "the draft kept")
	m.focus(FIELD)
	m.press("cmd+enter")
	w.flush()
	eq(#posts(w), 0, "⌘↵ posts nothing either")
	-- the host refuses the same reply sent anyway
	b.event({ ev = "reply", value = `{m.model.mount}\n{KITE}\n{m.model.rev}\n{KITE}\nn601\n7\nc:aaaa01\nAgreed` })
	w.flush()
	eq(#posts(w), 0, "nothing posted")
	eq(m.model.issues.detail.post.error, "That comment is no longer on n601: nothing posted", "the host says why")
end)

case("a reply refused before it ran (the issues changed on its way) gives its draft and target back, through a reload; Post sends it once", function(w)
	local o = scene(w, { post = "hold" })
	local b = project(w, 11, KITE)
	local m = b.mount
	local L = Q .. "/comments/list"
	local K = `{KITE}\nn601`
	inspect(w, m, "n601")
	m.click(TABS .. "/comments")
	m.click(L .. "/01C1/by/reply")
	m.type(FIELD, "Restore wins.")
	-- the click's events held on their way to the host while a new answer moves the pane's model on
	local deliver, held = m.spec.event, {}
	m.spec.event = function(ev: any)
		table.insert(held, ev)
	end
	m.click(POST)
	m.spec.event = deliver
	eq(textOf(m, POST), "Posting…", "on its way")
	eq(m.node(L .. "/01C2/by/reply").attrs.disabled, "true", "Reply can't retarget a post on its way")
	eq(m.node(Q .. "/comments/compose/to/cancel").attrs.disabled, "true", "nor can Cancel")
	local rev = m.model.rev
	w.say(w.children[1], FIXTURES["proj-rich-moved"])
	w.flush()
	yes(m.model.rev > rev, "the model moved on")
	for _, ev in held do
		deliver(ev)
	end
	w.flush()
	eq(#posts(w), 0, "nothing posted")
	local t = w.toasts[#w.toasts]
	eq(t.text, "Nothing done: that changed before your click", "the refusal says why")
	eq(m.node(Q .. "/comments/compose/error").text, "Not posted: the issues changed before it was sent", "and under the field")
	eq(m.node(FIELD).attrs.disabled, nil, "the field editable again")
	eq(m.node(FIELD).value, "Restore wins.", "the text kept")
	has(m.node(Q .. "/comments/compose/to/t").text, "Replying to evaluator", "and its original target")
	eq(textOf(m, POST), "Post reply", "Post reply again, not Posting…")
	eq(m.node(L .. "/01C2/by/reply").attrs.disabled, nil, "Reply free again")
	eq(#posts(w), 0, "nothing sent again on its own")
	-- a reload brings back the same draft and target
	local w2 = fake.world(fake.sources)
	scene(w2)
	local m2 = project(w2, 11, KITE, b.saved).mount
	eq(m2.node(FIELD).value, "Restore wins.", "the text after a reload")
	has(m2.node(Q .. "/comments/compose/to/t").text, "Replying to evaluator", "the target after a reload")
	eq(m2.node(FIELD).attrs.disabled, nil, "editable after a reload")
	w2.finish()
	-- Post, pressed: exactly one threaded reply
	m.click(POST)
	w.flush()
	same(posts(w), { "/r/kite: issue n601 comment -m Restore wins. --reply c:aaaa01" }, "one write, to the original target")
	o.post = "ok"
	for _, c in w.calls do
		if not c.answered and c.argv[5] == "comment" then
			w.reply(c, { stdout = "Posted your reply on n601." })
		end
	end
	w.flush()
	eq(m.node(FIELD).value or "", "", "posted: the draft went")
	eq(m.node(Q .. "/comments/compose/to"), nil, "and its target")
	eq(b.saved.keep.inspector.drafts[K], nil, "and what a reload keeps")
	eq(#posts(w), 1, "one write in all")
end)

case("a comment refused on a closed or unlisted issue ends its post failed, saying why; one on its way isn't overwritten", function(w)
	scene(w, { post = "hold" })
	local b = project(w, 11, KITE)
	local m = b.mount
	local function comment(id: string, n: number)
		b.event({ ev = "comment", value = `{m.model.mount}\n{KITE}\n{m.model.rev}\n{KITE}\n{id}\n{n}\nHello` })
		w.flush()
	end
	b.event({ ev = "issue", value = `{m.model.mount}\n{KITE}\n{m.model.rev}\n{KITE}\nd1` }) -- closed rows wait behind a row
	w.flush()
	comment("d1", 4)
	same(m.model.issues.detail.post, { seq = 4, state = "failed", error = "Not posted: d1 is closed" }, "closed: refused, with its seq")
	comment("gone", 5)
	eq(w.toasts[#w.toasts].text, "That issue is no longer listed", "an issue no longer listed says so")
	inspect(w, m, "n601")
	comment("n601", 6)
	eq(#posts(w), 1, "a post on its way")
	b.event({ ev = "comment", value = `{m.model.mount}\n{KITE}\n0\n{KITE}\nn601\n7\nAgain` })
	w.flush()
	same(m.model.issues.detail.post, { seq = 6, state = "busy" }, "a stale second one leaves the first on its way")
	eq(#posts(w), 1, "and posts nothing")
	for _, c in w.calls do
		if not c.answered then
			w.reply(c, { stdout = "Posted." })
		end
	end
	w.flush()
end)

case("history: newest first, the newest open, older ones folded and opened on a press; unknown cost apart from zero", function(w)
	scene(w)
	local m = project(w, 11, KITE).mount
	inspect(w, m, "n601")
	m.click(TABS .. "/history")
	local H = Q .. "/history"
	eq(m.node(H .. "/sum").text, "6 finished sessions · 37 min · $5.32 + 1 unknown", "the total, the unknown cost not counted as zero")
	local heads = {}
	for _, n in m.node(H .. "/list").children do
		table.insert(heads, textOf(m, n.key .. "/head"))
	end
	same(heads, {
		"Review Changes requested 3 min $0.62",
		"Revision Sent for review 9 min cost unknown",
		"Review Changes requested 4 min $0.81",
		"Revision Sent for review 6 min $1.20",
		"Review Changes requested 3 min $0.55",
		"Implementation Sent for review 12 min $2.14",
	}, "each attempt's work, outcome, duration and cost, newest first")
	eq(m.node(H .. "/list/r6/head").attrs["aria-expanded"], "true", "the newest open")
	has(textOf(m, H .. "/list/r6/body"), "a second one still opens when the default launch handler runs", "its handoff")
	has(textOf(m, H .. "/list/r6/body"), "Model claude-opus:high", "its model and effort")
	eq(m.node(H .. "/list/r1/body"), nil, "older ones folded")
	m.click(H .. "/list/r5/head")
	local r5 = textOf(m, H .. "/list/r5/body")
	has(r5, "Sent back Review asked for changes", "why it was sent back")
	has(r5, "Diagnostics kept /r/kite/.worktrees/n601: open", "the loop's diagnostics")
	m.click(H .. "/list/r1/head")
	local r1 = textOf(m, H .. "/list/r1/body")
	has(r1, "Criteria ac1 passed, ac3 passed", "what it verified")
	has(r1, "Evidence .evidence/n601/restore.png", "its evidence")
	has(r1, "Commit aaaaaaaaaaaa", "its commit")
	has(r1, "Branch n601", "its branch")
	has(r1, "Worktree /r/kite/.worktrees/n601", "its worktree")
	m.click(H .. "/list/r6/head")
	eq(m.node(H .. "/list/r6/body"), nil, "the newest folds on a press")
end)

case("the same id in two projects: each pane inspects its own, with its own draft, posting in its own folder", function(w)
	scene(w, { fixture = "proj" }) -- kite and kite-2 each with their own k1
	local A = project(w, 11, KITE).mount
	local B = project(w, 12, KITE2).mount
	inspect(w, A, "k1")
	inspect(w, B, "k1")
	eq(A.node(Q .. "/head/nav/ref").text, "kite#k1", "kite's")
	eq(B.node(Q .. "/head/nav/ref").text, "kite-2#k1", "kite-2's")
	has(textOf(A, Q .. "/issue/desc"), "kite's own k1.", "kite's detail")
	has(textOf(B, Q .. "/issue/desc"), "kite-2's own k1.", "kite-2's detail")
	A.click(TABS .. "/comments")
	B.click(TABS .. "/comments")
	A.type(FIELD, "For kite")
	eq(B.node(FIELD).value or "", "", "kite-2's field has no draft of kite's")
	B.type(FIELD, "For kite-2")
	B.click(POST)
	w.flush()
	same(posts(w), { "/r/kite-2: issue k1 comment -m For kite-2" }, "in kite-2's folder")
	eq(A.node(FIELD).value, "For kite", "kite's draft untouched")
end)

case("keys: ←/→ move between the tabs, Escape and Back return to the row, the section and draft kept by issue", function(w)
	scene(w)
	local b = project(w, 11, KITE)
	local m = b.mount
	m.focus(at(m, "n601"))
	m.press("enter")
	w.flush()
	yes(m.node(SHEET), "↵ opens the inspector")
	m.focus(TABS .. "/issue")
	m.press("right")
	eq(m.focused, TABS .. "/comments", "→ to Comments")
	eq(m.node(TABS .. "/comments").attrs["aria-selected"], "true", "shown")
	m.press("left")
	m.press("left")
	eq(m.focused, TABS .. "/history", "← wraps to History")
	m.press("right")
	m.press("right")
	m.type(FIELD, "Half a thought")
	m.focus(SHEET)
	m.press("escape")
	eq(m.node(SHEET), nil, "Escape closes it")
	eq(m.focused, at(m, "n601"), "focus back on its row")
	-- open another, then back to n601: its draft and the pane's section are there
	inspect(w, m, "win")
	m.focus(at(m, "win"))
	m.press("enter")
	w.flush()
	eq(m.node(TABS .. "/comments").attrs["aria-selected"], "true", "the section kept for the pane")
	eq(m.node(FIELD).value or "", "", "win has no draft")
	m.click(Q .. "/head/nav/back")
	eq(m.focused, at(m, "win"), "Back returns to its row")
	inspect(w, m, "n601")
	m.focus(at(m, "n601"))
	m.press("enter")
	w.flush()
	eq(m.node(FIELD).value, "Half a thought", "n601's draft kept")
	-- a reload keeps the section and the draft
	local saved = b.saved
	local w2 = fake.world(fake.sources)
	scene(w2)
	local m2 = project(w2, 11, KITE, saved).mount
	eq(m2.node(FIELD).value, "Half a thought", "the draft after a reload")
	w2.finish()
end)

-- The description as the issue read hands it over (bodyMd, src/issues/markdown.ts: the elements to draw): n601's real read with
-- another description (inspector.fixtures.js's det-md-*), its blocks keyed 1, 2, … under DESC.
local DESC = Q .. "/issue/desc/body"
local function described(w: any, fixture: string): any
	scene(w, { details = { [`{KITE} n601`] = fixture } })
	local m = project(w, 11, KITE).mount
	inspect(w, m, "n601")
	return m
end

local function nodesOf(m: any, key: string, class: string): { any }
	local out = {}
	for _, n in walk(m, key) do
		if n.classes and table.find(string.split(n.classes, " "), class) then
			table.insert(out, n)
		end
	end
	return out
end

-- nothing the description draws can act: no handler bound, no link or source attribute
local function inert(m: any)
	for _, n in walk(m, DESC) do
		eq(next(n.binds), nil, `{n.key} has no handler`)
		eq(n.attrs.href, nil, `{n.key} has no href`)
		eq(n.attrs.src, nil, `{n.key} has no src`)
	end
end

case("description: headings, paragraphs, lists, checkboxes, emphasis, links, quotes and code are drawn, code literally", function(w)
	local m = described(w, "det-md-rich")
	local h = m.node(DESC .. "/1")
	same({ h.attrs.role, h.attrs["data-level"], h.text }, { "heading", "1", "Plan" }, "a heading")
	eq(textOf(m, nodesOf(m, DESC, "rhq-md-strong")[1].key), "each", "strong")
	eq(textOf(m, nodesOf(m, DESC, "rhq-md-em")[1].key), "once", "emphasis")
	eq(nodesOf(m, DESC .. "/2", "rhq-md-ic")[1].text, "restore()", "inline code")
	local link = nodesOf(m, DESC .. "/2", "rhq-md-link")[1]
	same({ m.node(link.key .. "/1").text, m.node(link.key .. "/2").text }, { "the doc", " (https://example.com/doc)" }, "a link shows its label and where it goes")
	eq(link.attrs.title, "https://example.com/doc", "and says so on hover")
	has(textOf(m, DESC .. "/2"), "Second line.", "a paragraph's lines")
	same({ textOf(m, DESC .. "/3/1/1"), textOf(m, DESC .. "/3/1/2"), textOf(m, DESC .. "/3/2/1"), textOf(m, DESC .. "/3/2/2/1") },
		{ "1.", "First", "2.", "Second" }, "a numbered list")
	same({ textOf(m, DESC .. "/3/2/2/2/1/1"), textOf(m, DESC .. "/3/2/2/2/1/2") }, { "•", "nested point" }, "a nested bullet")
	local done, open = m.node(DESC .. "/4/1/1"), m.node(DESC .. "/4/2/1")
	same({ done.attrs["aria-checked"], done.icon, open.attrs["aria-checked"], open.icon }, { "true", "check", "false", nil }, "checkboxes show the text's own state")
	same({ textOf(m, DESC .. "/4/1/2"), textOf(m, DESC .. "/4/2/2") }, { "done step", "open step" }, "and their text without the brackets")
	same({ textOf(m, DESC .. "/5/1/1"), textOf(m, DESC .. "/5/1/2") }, { "quoted ", "note" }, "a quote, its emphasis kept")
	local pre = m.node(DESC .. "/6")
	same({ pre.tag, pre.text, pre.attrs["data-lang"] }, { "pre", "  local x = 1\n**not bold** [x](javascript:alert(1))\n    kept", "lua" },
		"a fence is literal: indentation, markup and an unsafe link inside it untouched (a leading tab is four spaces)")
	eq(m.node(DESC .. "/7").attrs.role, "separator", "a rule")
	inert(m)
end)

case("description: untrusted markup and unsafe links are text, nothing loads or acts", function(w)
	local m = described(w, "det-md-hostile")
	local text = textOf(m, DESC)
	for _, piece in { "click", "rel", "[image: pic]", "<script>alert(1)</script>", "https://example.com/a", "[ref][1]", "[1]: roundhouse://answer/1" } do
		has(text, piece, "drawn as text: " .. piece)
	end
	lacks(text, "javascript", "an unsafe target isn't shown")
	lacks(text, "evil.example", "nor an image's source")
	eq(#nodesOf(m, DESC, "rhq-md-link"), 1, "only the http(s) autolink is link-styled")
	inert(m)
end)

case("description: plain text, a long line, unsupported syntax and an unclosed fence stay as written", function(w)
	local m = described(w, "det-md-plain")
	same({ m.node(DESC .. "/1").text, m.node(DESC .. "/1").tag }, { "Just words,\nover two lines.", "div" }, "plain text is one paragraph with its line breaks")
	eq(m.node(DESC .. "/2").text, string.rep("verylongwordwithoutbreaks", 40), "a long line is whole")
	eq(m.node(DESC .. "/3").text, "Title\n=====", "a setext heading stays as text")
	eq(m.node(DESC .. "/4").text, "| a | b |\n|---|---|\n| 1 | 2 |", "table lines are kept as written")
	eq(m.node(DESC .. "/5").text, "**unclosed and [broken](link and `tick", "unclosed markup stays as text")
	eq(m.node(DESC .. "/6").text, "never closed\n  still code", "an unclosed fence runs to the end")
	inert(m)
end)

case("description: an empty or a blank body says so", function(w)
	local m = described(w, "det-md-blank")
	eq(textOf(m, Q .. "/issue/desc"), "Description No description", "blank")
	inspect(w, m, "win")
	eq(textOf(m, Q .. "/issue/desc"), "Description No description", "empty")
end)

case("description: text built to be quadratic, and deeply nested quotes and lists, still draw", function(w)
	local m = described(w, "det-md-evil")
	has(textOf(m, DESC), string.sub(string.rep("*a [b ", 1500), 1, 60), "the text is there")
	has(textOf(m, DESC), "deep quote", "a quote nested past the limit")
	has(textOf(m, DESC), "deep list", "a list nested past the limit")
end)

case("description: switching issues shows each its own body, and a refresh keeps the one inspected", function(w)
	local m = described(w, "det-md-rich")
	has(textOf(m, DESC), "Plan", "the Markdown issue")
	inspect(w, m, "win")
	lacks(textOf(m, Q .. "/issue/desc"), "Plan", "another issue has none of it")
	eq(textOf(m, Q .. "/issue/desc"), "Description No description", "its own empty body")
	inspect(w, m, "n601")
	has(textOf(m, DESC), "First", "back on the first")
	w.say(w.children[1], FIXTURES["proj-rich"])
	w.flush()
	eq(m.model.issues.detail.issue, "n601", "a refresh keeps the inspected issue")
	has(textOf(m, DESC .. "/3"), "Second", "and its body")
end)
