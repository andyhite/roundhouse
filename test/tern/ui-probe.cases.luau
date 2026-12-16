--!strict
-- A named UI entry on the fake SDK: the ui-probe test package (test/tern/ui-probe/), its window entry mounting its
-- `probe` entry with tern.ui.mount, updating it on the entry's events and unmounting it, as the smoke test does in a
-- real Tern. The fake's own rules for window mounts are here too.
local fake = ...
local case, eq, yes = fake.case, fake.eq, fake.yes

local PROBE = "ui-probe"

-- The error `fn` raises, or a failure when it raises none.
local function raises(fn: () -> ()): string
	local ok, err = pcall(fn)
	yes(not ok, "it raised")
	return tostring(err)
end

case("Show mounts the named probe entry in the overlay slot; Bump updates its count in place; Hide unmounts it", function(w)
	w.load("window")
	w.commands.show.run(w.cx)
	local m = w.mounts.probe
	yes(m, "the probe is mounted")
	eq(m.entry, "probe", "the entry mounted")
	eq(m.slot, "overlay.modal", "its slot")
	eq(m.text(), "count 0 Bump", "what it shows")
	eq(m.node("count").classes, "probe-count", "the count's class (its entry's style sheet styles it)")
	local count = m.node("count")
	m.click("bump")
	m.click("bump")
	eq(m.text(), "count 2 Bump", "two bumps later")
	yes(m.node("count") == count, "update kept the count's node")
	eq(#m.sent, 2, "the entry sent each click on to the window")
	eq(m.sent[1].ev, "bump", "as bump")
	w.commands.hide.run(w.cx)
	eq(w.mounts.probe, nil, "Hide unmounted it")
	yes(not w.tern.ui.unmount("probe"), "a second unmount finds none")
end, PROBE)

case("Show after Hide mounts the kept count; Escape dismissing it starts the count again from 0", function(w)
	w.load("window")
	w.commands.show.run(w.cx)
	w.mounts.probe.click("bump")
	w.commands.hide.run(w.cx)
	w.commands.show.run(w.cx)
	eq(w.mounts.probe.text(), "count 1 Bump", "the kept count")
	w.dismiss("probe")
	eq(w.mounts.probe, nil, "dismissed")
	w.commands.show.run(w.cx)
	eq(w.mounts.probe.text(), "count 0 Bump", "closed reset the count")
end, PROBE)

case("fake window mounts: window only, a window slot, an entry the package has, a known id; a PaneUI call it lacks fails by name", function(w)
	w.load("window")
	local ui = w.tern.ui
	fake.has(raises(function() ui.mount("x", { ui = "nope", slot = "overlay.modal" }) end), "no UI entry nope", "an unknown entry")
	fake.has(raises(function() ui.mount("x", { ui = "probe", slot = "pane.body" }) end), "slot pane.body is not a window slot", "a pane slot")
	fake.has(raises(function() ui.update("x", {}) end), "no mount x", "an unknown id")
	w.commands.show.run(w.cx)
	fake.has(raises(function() w.mounts.probe.ui.svg("count", "<svg/>") end), "fake PaneUI has no member svg", "a PaneUI call the fake lacks")
	fake.has(raises(function() w.mounts.probe.click("count") end), "count has no click binding", "an unbound node")
end, PROBE)

case("fake window mounts: the host half can't mount; roundhouse's package names its dashboard entry, and no other", function(w)
	w.load("host")
	fake.has(raises(function() w.tern.ui.mount("x", { slot = "overlay.modal" }) end), "window only", "from the host half")
	w.load("window")
	fake.has(raises(function() w.tern.ui.mount("x", { slot = "overlay.modal" }) end), "has no UI entry main", "no entry named by default")
	w.tern.ui.mount("d", { ui = "dashboard", slot = "overlay.modal", model = { v = 1, nav = {} } })
	yes(w.mounts.d, "the dashboard entry mounts in a window slot")
end)
