--!strict
-- A block drawn by a UI entry on the fake SDK: the block-probe package (test/tern/block-probe/), whose host defines `count`
-- with model/event/save. The fake's render cycle (model after each handler and cx:render, update only when the model's
-- JSON changed, events from the entry to the host, save kept, close) is here, as are its refusals of a block whose
-- definition and manifest disagree.
local fake = ...
local case, eq, yes = fake.case, fake.eq, fake.yes

local PROBE = "block-probe"

local function raises(fn: () -> ()): string
	local ok, err = pcall(fn)
	yes(not ok, "it raised")
	return tostring(err)
end

case("opening a block mounts its UI entry with the model, in the pane body", function(w)
	w.load("host")
	local b = w.open(7, nil, nil, "count")
	eq(b.mount.entry, "probe", "the entry")
	eq(b.mount.slot, "pane.body", "its slot")
	eq(b.text(), "count 0 Bump Tick", "drawn from the model")
	eq(b.kind, "block-probe.count", "the block's kind")
end, PROBE)

case("a send reaches the host's event, and the update follows; a model that didn't change hands over no update", function(w)
	w.load("host")
	local b = w.open(7, nil, nil, "count")
	local count = b.mount.node("count")
	b.mount.click("bump")
	eq(b.text(), "count 1 Bump Tick", "the bump")
	eq(b.mount.updates, 1, "one update")
	yes(b.mount.node("count") == count, "in place")
	eq(#b.mount.sent, 1, "the entry sent it")
	b.mount.click("tick")
	eq(b.state.ticks, 1, "the host heard the tick")
	eq(b.mount.updates, 1, "the model was the same: no update")
end, PROBE)

case("cx:render from a timer re-runs the model", function(w)
	w.load("host")
	local b = w.open(7, nil, nil, "count")
	w.advance(1000)
	eq(b.text(), "count 10 Bump Tick", "the timer's render")
	eq(b.mount.updates, 1, "handed over")
end, PROBE)

case("save keeps the last result; reopening with it restores the state; close unmounts and drops the pane", function(w)
	w.load("host")
	local b = w.open(7, nil, nil, "count")
	b.mount.click("bump")
	b.mount.click("bump")
	fake.same(b.saved, { count = 2 }, "saved")
	eq(#w.cx.session:panes(), 1, "listed")
	eq(w.cx.session:panes()[1].block, "block-probe.count", "by kind")
	local state = b.state
	w.close(7)
	yes(state.unmounted, "def.unmount ran")
	eq(w.mounts["pane-7"], nil, "the entry's mount is gone")
	eq(#w.cx.session:panes(), 0, "the pane is gone")
	local again = w.open(7, nil, b.saved, "count")
	eq(again.text(), "count 2 Bump Tick", "restored")
	w.advance(1000) -- the closed block's timer renders nothing
	eq(b.mount.updates, 2, "the closed block's mount stayed as it was")
end, PROBE)

case("the window's session:event is recorded but never reaches a UI block's event, as in Tern 0.9.55", function(w)
	w.load("host")
	local b = w.open(7, nil, nil, "count")
	w.cx.session:event(7, { key = "bump" })
	eq(#w.events, 1, "recorded")
	eq(b.text(), "count 0 Bump Tick", "not delivered")
end, PROBE)

case("a block defined with view while its manifest names a ui raises; so does model without one", function(w)
	w.load("host")
	fake.has(raises(function() w.open(7, nil, nil, "viewy") end), "must define model, not view", "view in a UI package")
	fake.has(raises(function() w.open(8, nil, nil, "bare") end), "names no ui", "model-less manifest")
	fake.has(raises(function() w.open(9, nil, nil, "nomodel") end), "must define model", "a model-less block")
end, PROBE)
