--!strict
-- The capacity boost in the Dashboard (tern/ui/dashboard/main.luau's amber "+N more?" chip in the Slots cell, the sheet of
-- tern/ui/shared/boost.luau, tern/host/dashboard.luau's boost event and tern/host/shell.luau running it) on the fake SDK:
-- the chip only while a loop's offer stands and beside the blue extra marks, never in place of them; the sheet naming the
-- project; Add sending exactly the offer shown and the host running `roundhouse --boost --batch|--keep …` for it; Keep slots
-- keeping the new count in the project's entry, This batch not; a refusal kept in the sheet; the host running nothing for a
-- plan that isn't the one the shell carries. FIXTURES: `boost-*` (test/tern/ui/project/boost.fixtures.js).
local fake, FIXTURES = ...
local eq, same, yes, has = fake.eq, fake.same, fake.yes, fake.has
local decode, encode = fake.jsonDecode, fake.jsonEncode
local function case(name: string, run: (any) -> ())
	fake.case("boost dashboard: " .. name, run)
end

local KITE, KITE2 = "/r/kite", "/r/kite-2"
local TOOL = "/plugin/bin/roundhouse"
local D = "shell/boostveil/boost"
local STALE = "No slots added: the plan changed since you saw it: now k10, a1, a2 can start (you confirmed k10, a1). Check it and confirm again."

local function row(dir: string): string
	return `shell/desk/loops/table/{fake.kitPart(dir)}/row`
end
local CHIP = row(KITE) .. "/slots/boost"

-- The dashboard with kite listed and `fixture` answered; `--boost` answered as o.boost says ("ok" or a stderr line).
local function host(w: any, fixture: string, o: any?): (any, any)
	local opts = o or {}
	w.respond(function(call)
		if call.argv[3] == "--boost" then
			return if opts.boost == nil or opts.boost == "ok" then { stdout = "" } else { status = 1, stderr = opts.boost }
		end
		return if table.find(call.argv, "supervise") then { status = 0, stdout = '{"projects":[]}' } else nil
	end)
	w.kv.set("projects", { { path = KITE, slots = 3, run = true }, { path = KITE2, slots = 2, run = true } })
	w.load("host")
	local b = w.open(5)
	w.flush()
	w.say(w.children[1], FIXTURES[fixture])
	w.flush()
	return b, opts
end

local function answer(w: any, fixture: string)
	w.say(w.children[1], FIXTURES[fixture])
	w.flush()
end

local function textOf(n: any): string
	local out = {}
	local function go(x: any)
		if x.text ~= "" then
			table.insert(out, x.text)
		end
		for _, c in x.children do
			go(c)
		end
	end
	go(n)
	return table.concat(out, " ")
end

local function boosts(w: any): { any }
	local out = {}
	for _, c in w.calls do
		if c.argv[2] == TOOL and c.argv[3] == "--boost" then
			table.insert(out, table.move(c.argv, 3, #c.argv, 1, {}))
		end
	end
	return out
end

local function sent(b: any): { any }
	local out = {}
	for _, s in b.mount.sent do
		if s.ev == "boost" then
			table.insert(out, decode(s.value))
		end
	end
	return out
end

local function slotsOf(w: any, dir: string): any
	for _, p in decode(w.store.projects) do
		if p.path == dir then
			return p.slots
		end
	end
	return nil
end

case("the chip shows only while an offer stands, beside the marks and never in place of them", function(w)
	local b = host(w, "boost-offer")
	local m = b.mount
	eq(textOf(m.node(CHIP)), "+2 more?", "what more slots would start")
	has(m.node(CHIP).attrs["aria-label"], "kite", "named for its project")
	has(m.node(CHIP).attrs["aria-label"], "2 more issues can start now", "and what it offers")
	eq(m.node(CHIP).attrs["aria-haspopup"], "dialog", "it opens a sheet")
	eq(m.node(row(KITE2) .. "/slots/boost"), nil, "a project with no offer has no chip")
	local busy, extra = 0, 0
	for _, n in m.node(row(KITE) .. "/slots/marks").children do
		busy += if n.attrs["data-busy"] == "true" then 1 else 0
		extra += if n.attrs["data-extra"] == "true" then 1 else 0
	end
	eq(busy, 3, "three busy regular marks")
	eq(extra, 0, "an offer adds no mark")
	answer(w, "boost-mixed")
	extra = 0
	for _, n in m.node(row(KITE) .. "/slots/marks").children do
		extra += if n.attrs["data-extra"] == "true" then 1 else 0
	end
	eq(extra, 2, "a batch's temporary slots stay blue marks")
	eq(textOf(m.node(CHIP)), "+2 more?", "the offer beside them")
	answer(w, "boost-batch")
	eq(m.node(CHIP), nil, "a batch alone offers nothing")
	answer(w, "boost-stopped")
	eq(m.node(CHIP), nil, "a stopped loop offers nothing")
	answer(w, "boost-none")
	eq(m.node(CHIP), nil, "no gain, no chip")
	eq(m.node("shell/desk/loops/table/" .. fake.kitPart(KITE) .. "/row/slots/marks") ~= nil, true, "the marks are untouched")
end)

case("the sheet names the project and its plan; Add sends exactly the offer, and the host runs it as This batch without keeping slots", function(w)
	local b = host(w, "boost-offer")
	local m = b.mount
	m.click(CHIP)
	w.flush()
	eq(m.node(D .. "/title").text, "Add 2 slots to kite?", "its title")
	eq(m.node(D .. "/cap/t/n").text, "3 → 5 slots", "now and after")
	eq(m.node(D .. "/starts/2/title").text, "Create single-use recovery tokens", "what starts")
	eq(m.node(D .. "/starts/2/role").text, "Implement", "in what role")
	has(m.node(D .. "/wait1").text, "would wait", "what waits")
	eq(m.node(D .. "/modes/batch").attrs["aria-checked"], "true", "This batch by default")
	m.click(D .. "/actions/go")
	w.flush()
	local s = sent(b)
	eq(#s, 1, "one request")
	same({ s[1].dir, s[1].mode, s[1].expect, s[1].owner }, { KITE, "batch", "k10,a1", "41" }, "exactly the offer shown")
	same(boosts(w), { { "--boost", "--batch", "--expect", "k10,a1", "--plan", "00000000000000a1", "--owner", "41" } }, "run for it, in its project")
	eq(m.node(D), nil, "done closes the sheet")
	eq(m.focused, CHIP, "focus back on the chip")
	eq(slotsOf(w, KITE), 3, "nothing kept")
end)

case("Keep slots runs --keep and keeps the project's new normal limit", function(w)
	local b = host(w, "boost-offer")
	local m = b.mount
	m.click(CHIP)
	w.flush()
	m.click(D .. "/modes/keep")
	w.flush()
	m.click(D .. "/actions/go")
	w.flush()
	same(boosts(w), { { "--boost", "--keep", "--expect", "k10,a1", "--plan", "00000000000000a1", "--owner", "41" } }, "keep")
	eq(slotsOf(w, KITE), 5, "the entry's slots")
	eq(slotsOf(w, KITE2), 2, "another project's untouched")
end)

case("a refusal keeps the sheet with the CLI's words; Escape closes it and gives focus back", function(w)
	local _, o = host(w, "boost-offer", { boost = STALE })
	local m = w.blocks[5].mount
	m.click(CHIP)
	w.flush()
	m.click(D .. "/actions/go")
	w.flush()
	yes(m.node(D), "the sheet stays")
	eq(m.node(D .. "/error").text, STALE, "why")
	answer(w, "boost-changed")
	eq(m.node(D .. "/cap/t/n").text, "3 → 6 slots", "the plan as it is now")
	o.boost = "ok"
	m.click(D .. "/actions/go")
	w.flush()
	same(boosts(w)[2], { "--boost", "--batch", "--expect", "k10,a1,a2", "--plan", "00000000000000c2", "--owner", "41" }, "confirmed again on the new plan")
	eq(m.node(D), nil, "done")
	m.click(CHIP)
	w.flush()
	m.press("escape")
	w.flush()
	eq(m.node(D), nil, "Escape closes it")
	eq(m.focused, CHIP, "focus back on the chip")
end)

case("the host runs nothing for a plan that isn't the shell's now", function(w)
	local b = host(w, "boost-changed")
	local function send(body: any)
		b.event({ ev = "boost", value = encode(body) })
		w.flush()
	end
	local function word(): any
		return b.mount.model.work.boosts[KITE]
	end
	send({ dir = KITE, seq = 1, mode = "batch", expect = "k10,a1", plan = "00000000000000a1", owner = "41" })
	has(word().error, "the plan changed since you saw it", "a plan that grew")
	send({ dir = KITE, seq = 2, mode = "batch", expect = "k10,a1,a2", plan = "00000000000000c2", owner = "somebody-else" })
	has(word().error, "plan changed", "another loop's owner")
	send({ dir = KITE2, seq = 3, mode = "batch", expect = "k10,a1,a2", plan = "00000000000000c2", owner = "41" })
	has(b.mount.model.work.boosts[KITE2].error, "wouldn't start anything", "a project with no offer")
	send({ dir = KITE, seq = 4, mode = "forever", expect = "k10,a1,a2", plan = "00000000000000c2", owner = "41" })
	has(word().error, "can't be read", "a mode that isn't batch or keep")
	eq(#boosts(w), 0, "nothing ran")
	answer(w, "boost-none")
	send({ dir = KITE, seq = 5, mode = "keep", expect = "k10,a1,a2", plan = "00000000000000c2", owner = "41" })
	has(word().error, "wouldn't start anything", "an offer that went")
	eq(#boosts(w), 0, "still nothing")
end)
