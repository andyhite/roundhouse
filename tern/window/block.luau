--!strict
-- How the window half reaches the Roundhouse block (`roundhouse.loops`), a Project block (`roundhouse.project`) and a
-- session's tab: kv reads (fresh, or kept through a torn kv.json for what is only drawn), a pane's tab shown, a request
-- handed to an open block, the one Roundhouse block per window every palette command, route and surface press
-- (surfaces.luau) goes to, and a Project block opened beside a pane. main.luau and surfaces.luau require it; it requires
-- nothing.
local M = {}

M.BLOCK = "roundhouse.loops"
M.PROJECT = "roundhouse.project"

-- A torn kv.json raises; get then answers nil (it retries on the next call). Anything that authorizes an action, names
-- an agent or a claim reads with get: a value from an earlier read may since have been cancelled or outgrown.
function M.get(key: string): any
	local ok, value = pcall(tern.kv.get, key)
	return if ok then value else nil
end
local lastRead: { [string]: any } = {}
-- get for presentation only (the sidebar's switches and rows): a torn read answers the key's last value read whole, as
-- nil would read as unset and turn the sidebar off or flip a toggle on a read that only failed.
function M.kept(key: string): any
	local ok, value = pcall(tern.kv.get, key)
	if ok then
		lastRead[key] = value
		return value
	end
	return lastRead[key]
end
-- Sets key and remembers it as its last value: a torn read right after answers what was just set.
function M.set(key: string, value: any)
	tern.kv.set(key, value)
	lastRead[key] = value
end

-- A percent-encoded part of a roundhouse:// URL, decoded.
function M.unescape(s: string): string
	return (string.gsub(s, "%%(%x%x)", function(h: string): string
		return string.char(tonumber(h, 16) :: number)
	end))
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

-- Whether the loops still run a session on pane, as kv `tower` (the host's last answer) lists them: a Find session row
-- or a waiting entry. The loop drops a session once it has seen it end (its omp exited or its tab closed).
function M.listed(pane: number): boolean
	local tower = M.get("tower") or {}
	for _, r in tower.find or {} do
		if r.kind == "session" and r.pane == pane then
			return true
		end
	end
	for _, w in tower.waiting or {} do
		if w.pane == pane then
			return true
		end
	end
	return false
end

-- Shows pane's tab, switching to the Tern session it lives in first: "shown". A parked pane (no tab: Tern's Park
-- pane) is dealt into a new tab of its own session and shown there, so the shown session's arrangement (the user's
-- Dojo) stays as it was; unpark would deal it into the shown tab instead. A pane this window doesn't have is
-- "elsewhere" while the loops still list it (a second window sees only its own sessions: the worker runs on), else
-- "gone": its session ended.
function M.focus(cx: WindowCx, pane: number): "shown" | "elsewhere" | "gone"
	local tab = cx.session:tab_of(pane)
	if not tab then
		local info = cx.session:pane(pane)
		if info ~= nil and info.parked == true and cx.layout:move_to_new_tab(pane) ~= nil then
			return "shown"
		end
		return if info == nil and M.listed(pane) then "elsewhere" else "gone"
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
	return "shown"
end

-- M.focus for a session the user asked to see (Show tab, Find, Next): says why when it can't. Redirects nothing:
-- a worker in another window stays there, and no tab here is rearranged for it.
function M.show(cx: WindowCx, pane: number)
	local how = M.focus(cx, pane)
	if how == "elsewhere" then
		cx:toast("info", "That session isn't in this window", "It still runs: show it from the Tern window that has it")
	elseif how == "gone" then
		cx:toast("error", "That session's tab is gone")
	end
end

-- One Roundhouse block per window: everything that shows it goes to the first one M.focus can show (a parked one is
-- dealt into a tab of its own), sends it ev and shows it, switching Tern session if needed; with none, it opens one with args, which its init
-- acts on once its first answer is in. The block is `fullscreen` (plugin.toml), so Tern opens it in a tab of its own
-- whatever `where` says. Loops don't depend on it: they run in the host whatever blocks are open.
function M.toBlock(cx: WindowCx, ev: any?, args: { string }?)
	for _, p in cx.session:panes() do
		if p.block == M.BLOCK and M.focus(cx, p.pane) == "shown" then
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

-- The listed projects (kv `tower`'s places: { dir, name, path, dirs }) path is in: those whose checkout or one of its
-- worktrees is path or above it, at the deepest such folder. Two at once is ambiguous (one project's checkout is a
-- worktree of another's); none, path is in no listed project.
function M.placesAt(places: { any }, path: string): { any }
	local best, len = {}, 0
	for _, p in places do
		local deepest = 0
		for _, d in { p.dir, table.unpack(if type(p.dirs) == "table" then p.dirs else {}) } do
			if type(d) == "string" and #d > deepest and (path == d or string.sub(path, 1, #d + 1) == d .. "/") then
				deepest = #d
			end
		end
		if deepest > len then
			best, len = { p }, deepest
		elseif deepest > 0 and deepest == len then
			table.insert(best, p)
		end
	end
	return best
end

-- Opens a Project block on dir, split off pane (the one the command was run from, else the focused one) to its right, a
-- third of the width, without taking focus: the conversation in that pane stays where it was. Every call opens one more:
-- two Project panes on one project are two views, each its own. kind ("issue" or "need") and id (an issue's id, a Needs
-- you row's id) make the block open on that issue or request (tern/host/project.luau's go). show: it takes focus and
-- its tab is shown, for a press that asked to see it (the Dashboard's, which Tern keeps in a tab of its own, so the
-- block lands in another tab).
function M.toProject(cx: WindowCx, dir: string, pane: number?, kind: string?, id: string?, show: boolean?)
	local args = if kind and id then { "open", dir, kind, id } else { "open", dir }
	local opened = cx:new_block(M.PROJECT, args, "beside", { target = pane, dir = "right", ratio = 0.36, focus = show == true })
	if not opened then
		cx:toast("error", "The roundhouse plugin is not loaded on this host")
	elseif show then
		M.focus(cx, opened)
	end
end

return M
