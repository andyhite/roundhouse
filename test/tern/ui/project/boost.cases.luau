--!strict
-- The capacity boost in the Project block (tern/ui/project/queue.luau's offer above the groups, tern/ui/shared/boost.luau's
-- sheet, tern/host/project.luau's boost event and tern/host/shell.luau running it) on the fake SDK: the offer only while
-- more slots would start work now, a batch's note while its temporary slots run, nothing with the loop stopped; the
-- sheet's plan (what starts with its role, what still waits and why), This batch preselected and Keep slots explicit;
-- Add running `roundhouse --boost --batch|--keep --expect <ids> --plan <key> --owner <run>` with exactly the offer shown, once; Keep
-- slots keeping the new count in the project's entry and This batch not; the CLI's refusal kept in the sheet with the
-- refreshed plan, to confirm again; an offer that goes while the sheet is open; the host refusing an event whose plan
-- isn't the model's, from another project or an older model, with nothing run. FIXTURES: `boost-*` (boost.fixtures.js, real
-- towerView output on proj-rich's kite). Every name starts with "boost:".
local fake, FIXTURES = ...
local eq, same, yes, has = fake.eq, fake.same, fake.yes, fake.has
local function case(name: string, run: (any) -> ())
	fake.case("boost: " .. name, run)
end

local KITE = "/r/kite"
local TOOL = "/plugin/bin/roundhouse"
local TABS = "p/tabs"
local MAIN = "p/body/queue/body/main"
local CTA = MAIN .. "/boost"
local D = "p/boostveil/boost"
local STALE = "No slots added: the plan changed since you saw it: now k10, a1, a2 can start (you confirmed k10, a1). Check it and confirm again."

-- The host with kite listed and `fixture` answered; `--boost` answered as o.boost says ("ok", a stderr line, or "hold").
local function scene(w: any, fixture: string, o: any?): any
	local opts = o or {}
	w.respond(function(call)
		if call.argv[3] == "--boost" then
			if opts.boost == "hold" then
				return nil
			end
			return if opts.boost == nil or opts.boost == "ok" then { stdout = "" } else { status = 1, stderr = opts.boost }
		end
		return if table.find(call.argv, "supervise") then { status = 0, stdout = '{"projects":[]}' } else nil
	end)
	w.kv.set("projects", { { path = KITE }, { path = "/r/kite-2" } })
	w.load("host")
	w.flush()
	w.say(w.children[1], FIXTURES[fixture])
	w.flush()
	return opts
end

local function textOf(m: any, key: string): string
	local out = {}
	local function go(n: any)
		if n.text and n.text ~= "" then
			table.insert(out, n.text)
		end
		for _, c in n.children do
			go(c)
		end
	end
	local n = m.node(key)
	if n then
		go(n)
	end
	return table.concat(out, " ")
end

-- The block open on the Queue.
local function queue(w: any): any
	local b = w.open(11, { "open", KITE }, nil, "project")
	w.flush()
	b.mount.click(TABS .. "/queue")
	w.flush()
	return b
end

local function answer(w: any, fixture: string)
	w.say(w.children[1], FIXTURES[fixture])
	w.flush()
end

-- The `roundhouse --boost` runs so far: argv after the tool.
local function boosts(w: any): { any }
	local out = {}
	for _, c in w.calls do
		if c.argv[2] == TOOL and c.argv[3] == "--boost" then
			table.insert(out, table.move(c.argv, 3, #c.argv, 1, {}))
		end
	end
	return out
end

local function slotsOf(w: any): any
	for _, p in fake.jsonDecode(w.store.projects) do
		if p.path == KITE then
			return p.slots
		end
	end
	return nil
end

case("the Queue offers more slots only while more would start; a batch's note only while it runs; nothing with the loop stopped", function(w)
	scene(w, "boost-offer")
	local b = queue(w)
	local m = b.mount
	eq(m.node(CTA .. "/t/lead").text, "2 more issues can start now", "what more slots would start")
	eq(m.node(CTA .. "/t/sub").text, "All 3 slots are busy.", "why not already")
	eq(textOf(m, CTA .. "/add"), "Add 2 slots…", "its one button")
	eq(m.node(CTA .. "/add").attrs["aria-haspopup"], "dialog", "it opens a sheet")
	answer(w, "boost-none")
	eq(m.node(CTA), nil, "no gain: no offer")
	answer(w, "boost-stopped")
	eq(m.node(CTA), nil, "a stopped loop's leftover is no offer")
	answer(w, "boost-batch")
	eq(m.node(CTA .. "/t/lead").text, "2 slots for this batch", "the temporary slots now")
	eq(m.node(CTA .. "/t/sub").text, "Back to 3 when these issues finish or block.", "where capacity returns")
	eq(m.node(CTA .. "/add"), nil, "nothing to press: no dead control")
	answer(w, "boost-mixed")
	eq(m.node(CTA .. "/t/lead").text, "2 more issues can start now", "an offer beside a batch leads")
	eq(m.node(CTA .. "/add").attrs["aria-haspopup"], "dialog", "with its button")
end)

case("the sheet: the plan with each role, what still waits, This batch preselected, Keep slots explicit; Cancel and Escape give focus back", function(w)
	scene(w, "boost-offer")
	local m = queue(w).mount
	m.click(CTA .. "/add")
	w.flush()
	yes(m.node(D), "the sheet is open")
	eq(m.node(D).attrs.role, "dialog", "a dialog")
	eq(m.node(D .. "/title").text, "Add 2 slots?", "its title")
	eq(m.node(D .. "/cap/t/n").text, "3 → 5 slots", "now and after")
	eq(m.node(D .. "/cap/t/of").text, "kite · Project loop", "whose")
	eq(m.node(D .. "/together").text, "Can start together", "what starts")
	eq(m.node(D .. "/starts/1/title").text, "Check launch performance", "its first")
	eq(m.node(D .. "/starts/1/role").text, "Implement", "the role it takes")
	eq(m.node(D .. "/starts/2/title").text, "Create single-use recovery tokens", "its second")
	has(m.node(D .. "/wait1").text, "would wait. It may change the same files as “Check launch performance”", "what still waits and why")
	eq(m.node(D .. "/modes/batch").attrs["aria-checked"], "true", "This batch is the default")
	eq(m.node(D .. "/modes/keep").attrs["aria-checked"], "false", "Keep slots is a choice")
	eq(m.node(D .. "/modes/batch/text/what").text,
		"Each extra slot follows one issue through review and merge. It retires when the issue finishes or blocks. The normal limit stays at 3.", "what a batch does")
	eq(m.node(D .. "/modes/keep/text/what").text, "Set the normal limit to 5. New issues can use these slots, even after a restart.", "what keeping does")
	eq(m.node(D .. "/note").text, "More workers can increase spend. Budgets and verification limits still apply.", "the spend note")
	eq(textOf(m, D .. "/actions/go"), "Add 2 slots", "the primary action")
	eq(#boosts(w), 0, "opening runs nothing")
	m.click(D .. "/actions/cancel")
	w.flush()
	eq(m.node(D), nil, "Cancel closes it")
	eq(m.focused, CTA .. "/add", "focus back on the offer")
	m.click(CTA .. "/add")
	w.flush()
	m.press("escape")
	w.flush()
	eq(m.node(D), nil, "Escape closes it")
	eq(m.focused, CTA .. "/add", "focus back on the offer")
	eq(#boosts(w), 0, "nothing ran")
end)

case("Add with This batch runs the offer exactly, once, and keeps no slots; its sheet closes when it ran", function(w)
	scene(w, "boost-offer", { boost = "hold" })
	local m = queue(w).mount
	m.click(CTA .. "/add")
	w.flush()
	m.click(D .. "/actions/go")
	m.event(D .. "/actions/go", "click") -- a double click: the second lands on a busy button
	w.flush()
	same(boosts(w), { { "--boost", "--batch", "--expect", "k10,a1", "--plan", "00000000000000a1", "--owner", "41" } }, "this batch, the ids it showed, under its loop")
	eq(textOf(m, D .. "/actions/go"), "Adding…", "busy while it runs")
	eq(m.node(D .. "/actions/go").attrs.disabled, "true", "and not pressable")
	for _, c in w.calls do
		if c.argv[3] == "--boost" and not c.answered then
			eq(c.cwd, KITE, "in the project")
			w.reply(c, { status = 0 })
		end
	end
	w.flush()
	eq(m.node(D), nil, "done closes it")
	eq(m.focused, CTA .. "/add", "focus back on the offer")
	eq(slotsOf(w), 3, "the normal limit stays where the loop runs it: nothing kept")
end)

case("Keep slots runs --keep and keeps the new count in the project's entry", function(w)
	scene(w, "boost-offer")
	local m = queue(w).mount
	m.click(CTA .. "/add")
	w.flush()
	m.click(D .. "/modes/keep")
	w.flush()
	eq(m.node(D .. "/modes/keep").attrs["aria-checked"], "true", "chosen")
	eq(m.node(D .. "/modes/batch").attrs["aria-checked"], "false", "and the other not")
	m.click(D .. "/actions/go")
	w.flush()
	same(boosts(w), { { "--boost", "--keep", "--expect", "k10,a1", "--plan", "00000000000000a1", "--owner", "41" } }, "keep, the same plan")
	eq(m.node(D), nil, "done closes it")
	eq(slotsOf(w), 5, "the entry's slots are the new normal limit")
end)

case("a refusal keeps the sheet with its reason and the refreshed plan; confirming again sends that plan", function(w)
	local o = scene(w, "boost-offer", { boost = STALE })
	local m = queue(w).mount
	m.click(CTA .. "/add")
	w.flush()
	m.click(D .. "/modes/keep")
	m.click(D .. "/actions/go")
	w.flush()
	yes(m.node(D), "the sheet stays")
	eq(m.node(D .. "/error").text, STALE, "the CLI's own words")
	eq(m.node(D .. "/actions/go").attrs.disabled, nil, "it can be confirmed again")
	eq(slotsOf(w), 3, "nothing kept for a refused boost")
	answer(w, "boost-changed")
	eq(m.node(D .. "/cap/t/n").text, "3 → 6 slots", "the plan as it is now")
	eq(m.node(D .. "/starts/3/title").text, "Build the recovery form", "a third would start")
	eq(m.node(D .. "/wait1"), nil, "nothing waits now")
	eq(m.node(D .. "/modes/keep").attrs["aria-checked"], "true", "the choice is kept")
	has(m.node(D .. "/error").text, "the plan changed", "its reason stays until it is confirmed again")
	o.boost = "ok"
	m.click(D .. "/actions/go")
	w.flush()
	eq(#boosts(w), 2, "a new confirmation, a new run")
	same(boosts(w)[2], { "--boost", "--keep", "--expect", "k10,a1,a2", "--plan", "00000000000000c2", "--owner", "41" }, "exactly the plan it shows now")
	eq(m.node(D), nil, "done closes it")
	eq(slotsOf(w), 6, "kept at the new total")
end)

case("an offer that goes while the sheet is open closes it, focus on the Queue tab; one on its way keeps its plan", function(w)
	scene(w, "boost-offer", { boost = "hold" })
	local m = queue(w).mount
	m.click(CTA .. "/add")
	w.flush()
	answer(w, "boost-none")
	eq(m.node(D), nil, "no offer: closed")
	eq(m.focused, TABS .. "/queue", "its opener went with the offer: focus on the Queue tab")
	eq(#boosts(w), 0, "nothing ran")
	answer(w, "boost-offer")
	m.click(CTA .. "/add")
	w.flush()
	m.click(D .. "/actions/go")
	w.flush()
	answer(w, "boost-none") -- the loop took it before its answer came
	eq(textOf(m, D .. "/actions/go"), "Adding…", "on its way: the sheet stays")
	eq(m.node(D .. "/cap/t/n").text, "3 → 5 slots", "with the plan it sent")
	for _, c in w.calls do
		if c.argv[3] == "--boost" and not c.answered then
			w.reply(c, { status = 0 })
		end
	end
	w.flush()
	eq(m.node(D), nil, "done closes it")
	eq(m.focused, TABS .. "/queue", "the offer is gone: focus on the Queue tab")
end)

case("the host runs nothing for a plan that isn't the model's, another project's or an older model's", function(w)
	scene(w, "boost-changed")
	local b = w.open(11, { "open", KITE }, nil, "project")
	w.flush()
	local function send(dir: string, rev: number, body: any)
		b.event({ ev = "boost", value = `{b.state.mount}\n{dir}\n{rev}\n{fake.jsonEncode(body)}` })
		w.flush()
	end
	local function word(): any
		return b.mount.model.issues.boosted
	end
	local plan = { dir = KITE, seq = 1, mode = "batch", expect = "k10,a1", plan = "00000000000000a1", owner = "41" } -- what was shown before the plan grew
	send(KITE, b.state.rev, plan)
	eq(word().state, "failed", "refused")
	has(word().error, "the plan changed since you saw it", "it says so")
	send(KITE, b.state.rev, { dir = KITE, seq = 2, mode = "batch", expect = "k10,a1,a2", plan = "00000000000000c2", owner = "other" })
	has(word().error, "the plan changed", "another loop's owner")
	send("/r/kite-2", b.state.rev, { dir = "/r/kite-2", seq = 3, mode = "batch", expect = "k10,a1,a2", plan = "00000000000000c2", owner = "41" })
	eq(word().seq, 3, "another project's is refused here")
	has(word().error, "another project", "and says so")
	send(KITE, b.state.rev - 1, { dir = KITE, seq = 4, mode = "batch", expect = "k10,a1,a2", plan = "00000000000000c2", owner = "41" })
	has(word().error, "plan changed", "an older model's")
	send(KITE, b.state.rev, { dir = KITE, seq = 5, mode = "everything", expect = "k10,a1,a2", plan = "00000000000000c2", owner = "41" })
	has(word().error, "can't be read", "a mode that isn't batch or keep")
	eq(#boosts(w), 0, "nothing ran")
	send(KITE, b.state.rev, { dir = KITE, seq = 6, mode = "batch", expect = "k10,a1,a2", plan = "00000000000000c2", owner = "41" })
	eq(#boosts(w), 1, "the model's own plan runs")
end)

case("the same ids under another plan (a role changed since) run nothing for the plan that was shown", function(w)
	scene(w, "boost-role")
	local b = w.open(11, { "open", KITE }, nil, "project")
	w.flush()
	local function send(seq: number, plan: string)
		b.event({ ev = "boost", value = `{b.state.mount}\n{KITE}\n{b.state.rev}\n{fake.jsonEncode({ dir = KITE, seq = seq, mode = "keep", expect = "k10,a1", plan = plan, owner = "41" })}` })
		w.flush()
	end
	send(1, "00000000000000a1") -- the plan shown before a1 went to review: its ids are still k10, a1
	eq(b.mount.model.issues.boosted.state, "failed", "refused")
	has(b.mount.model.issues.boosted.error, "the plan changed since you saw it", "it says so")
	eq(#boosts(w), 0, "nothing ran")
	send(2, "00000000000000e1")
	same(boosts(w), { { "--boost", "--keep", "--expect", "k10,a1", "--plan", "00000000000000e1", "--owner", "41" } }, "the plan the model carries now runs")
end)

case("Keep slots the loop applied but the project's entry can't keep says so: no saved limit, a warning, not success", function(w)
	scene(w, "boost-offer", { boost = "hold" })
	local m = queue(w).mount
	m.click(CTA .. "/add")
	w.flush()
	m.click(D .. "/modes/keep")
	m.click(D .. "/actions/go")
	w.flush()
	w.kv.set("projects", { { path = "/r/kite-2" } }) -- kite was removed from the list meanwhile
	for _, c in w.calls do
		if c.argv[3] == "--boost" and not c.answered then
			w.reply(c, { status = 0 })
		end
	end
	w.flush()
	eq(m.node(D), nil, "the loop applied it: the sheet closes")
	eq(slotsOf(w), nil, "no entry was written")
	local t = w.toasts[#w.toasts]
	eq(t.level, "warning", "not a success")
	eq(t.text, "Added 2 slots until the loop restarts", "what holds")
	has(t.sub, "The new limit of 5 wasn't saved", "and what didn't")
	for _, x in w.toasts do
		yes(x.level ~= "success", "no success toast")
	end
end)

-- The offer goes with its tab while the sheet stays over the block: focus has nowhere to go back to, and asking a real Tern
-- to focus a key the entry no longer draws faults the whole entry.
case("Cancel, Escape and the word give focus back to the offer only while it's drawn", function(w)
	scene(w, "boost-offer", { boost = "hold" })
	local m = queue(w).mount
	m.click(CTA .. "/add")
	w.flush()
	m.click(D .. "/actions/cancel")
	eq(m.focused, CTA .. "/add", "Cancel: back on the offer")
	m.click(CTA .. "/add")
	w.flush()
	m.click(TABS .. "/issues")
	w.flush()
	eq(m.node(CTA), nil, "the offer went with the tab")
	yes(m.node(D), "the sheet still open")
	m.click(D .. "/actions/cancel")
	eq(m.node(D), nil, "Cancel closes it")
	yes(m.node(TABS), "the block still drawn")
	m.click(TABS .. "/queue")
	w.flush()
	m.click(CTA .. "/add")
	w.flush()
	m.click(TABS .. "/issues")
	w.flush()
	m.focus(D)
	m.press("escape")
	eq(m.node(D), nil, "Escape closes it")
	yes(m.node(TABS), "the block still drawn")
	m.click(TABS .. "/queue")
	w.flush()
	m.click(CTA .. "/add")
	w.flush()
	m.click(D .. "/actions/go")
	w.flush()
	m.click(TABS .. "/issues")
	w.flush()
	for _, c in w.calls do
		if c.argv[3] == "--boost" and not c.answered then
			w.reply(c, { status = 0 })
		end
	end
	w.flush()
	eq(m.node(D), nil, "done closes it")
	yes(m.node(TABS), "the block still drawn")
end)
