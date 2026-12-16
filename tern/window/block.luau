--!strict
-- How the window half reaches the Roundhouse block (`roundhouse.loops`) and a session's tab: kv reads that survive a torn
-- kv.json, a pane's tab shown, a request handed to an open block, and the one block per window every palette command,
-- route and surface press (surfaces.luau) goes to. main.luau and surfaces.luau require it; it requires nothing.
local M = {}

M.BLOCK = "roundhouse.loops"

function M.get(key: string): any
	local ok, value = pcall(tern.kv.get, key) -- a torn kv.json raises; it retries on the next call
	return if ok then value else nil
end

-- Hand-offs to an open block go through a file inbox, not cx.session:event: Tern drops a session event for a block whose
-- manifest names a `ui`. One whole file per request in <data>/inbox, `<at>-<seq>-<random>.json` = { pane, ev, at } (at in
-- epoch seconds, so names sort in send order), written whole so two windows never lose each other's; the host's
-- dashboard poll (tern/host/dashboard.luau) reads, deletes and applies them. false: it couldn't be written.
local inboxSeq = 0
function M.toPane(pane: number, ev: any): boolean
	local dir = tern.plugin.data .. "/inbox"
	inboxSeq += 1
	local at = os.time()
	return (pcall(function()
		tern.fs.mkdir(dir)
		tern.fs.write(string.format("%s/%d-%06d-%06d.json", dir, at, inboxSeq, math.random(0, 999999)), tern.json.encode({ pane = pane, ev = ev, at = at }))
	end))
end

-- Shows pane's tab, switching to the Tern session it lives in first; false when its tab is gone.
function M.focus(cx: WindowCx, pane: number): boolean
	local tab = cx.session:tab_of(pane)
	if not tab then
		return false
	end
	for _, s in cx.session:sessions() do
		if table.find(s.tabs, tab) then
			if not s.current then
				cx.sessions:switch(s.id)
			end
			break
		end
	end
	cx.layout:focus(pane)
	return true
end

-- One Roundhouse block per window: everything that shows it goes to the first one with a tab (a parked one can't be
-- shown), sends it ev and shows it, switching Tern session if needed; with none, it opens one with args, which its init
-- acts on once its first answer is in. The block is `fullscreen` (plugin.toml), so Tern opens it in a tab of its own
-- whatever `where` says. Loops don't depend on it: they run in the host whatever blocks are open.
function M.toBlock(cx: WindowCx, ev: any?, args: { string }?)
	for _, p in cx.session:panes() do
		if p.block == M.BLOCK and M.focus(cx, p.pane) then
			if ev then
				M.toPane(p.pane, ev)
			end
			return
		end
	end
	if not cx:new_block(M.BLOCK, args, "beside") then
		cx:toast("error", "The roundhouse plugin is not loaded on this host")
	end
end

return M
