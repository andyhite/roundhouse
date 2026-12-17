-- The park-probe host half: every 500 ms it writes the host's panes (tern.pane.list, what the Roundhouse host's
-- Show tab checks before it asks the window) to <plugin data>/host-panes.json, for test/integration/park-probe.js.
local function tick()
	tern.timer(500, tick)
	local ids = {}
	for _, p in tern.pane.list() do
		table.insert(ids, p.pane)
	end
	pcall(function()
		tern.fs.mkdir(tern.plugin.data)
		tern.fs.write(tern.plugin.data .. "/host-panes.json", tern.json.encode(tern.json.array(ids)))
	end)
end
tern.timer(500, tick)
