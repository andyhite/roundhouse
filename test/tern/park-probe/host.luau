-- The park-probe host half: every 500 ms it writes the host's panes (tern.pane.list, what the Roundhouse host's
-- Show tab checks before it asks the window) to <plugin data>/host-panes.json, for test/integration/park-probe.js.
-- Its reopen filter appends each reopen event Tern raises to <plugin data>/reopen.jsonl. A command the loop launched
-- (`--session-id <uuid>` naming the session Tern restores) gets what roundhouse's own filter (tern/host/reopen.luau)
-- returns: its command without that pair. Any other reopens with the probe's stand-in omp ($PARK_PROBE_OMP, an
-- absolute path): Tern would otherwise type plain `omp` at a login shell's prompt, which finds the user's real omp.
-- PARK_PROBE_REOPEN=off leaves reopening to roundhouse's own filter (test/integration/host-probe.js links the plugin).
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

local omp = tern.getenv("PARK_PROBE_OMP")
local SESSION_ID = "%s+'?%-%-session%-id'?[%s=]+'?(%x+%-%x+%-%x+%-%x+%-%x+)'?"
if tern.getenv("PARK_PROBE_REOPEN") ~= "off" then tern.on("reopen", function(ev: ReopenEvent): string?
	pcall(function()
		tern.fs.mkdir(tern.plugin.data)
		local file = tern.plugin.data .. "/reopen.jsonl"
		local ok, was = pcall(tern.fs.read, file, 1048576)
		tern.fs.write(file, (if ok and was then was else "") .. tern.json.encode(ev) .. "\n")
	end)
	local from, to, id = string.find(ev.command, SESSION_ID)
	if id and string.find(ev.session, id, 1, true) then
		return string.sub(ev.command, 1, from - 1) .. string.sub(ev.command, to + 1)
	end
	return omp
end) end
