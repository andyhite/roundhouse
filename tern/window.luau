--!strict
-- Window half (runs in the UI): the Build loops palette command, which opens the host's `loops` block, and
-- the route that shows a session's tab when the block opens build-loop://focus/<pane> (focusing a pane is
-- window-only, so the host block asks through cx:open).

tern.command({
	id = "loops",
	title = "Build loops",
	icon = "repeat",
	run = function(cx)
		if not cx:new_block("build-loop.loops", nil, "beside") then
			cx:toast("error", "The build-loop plugin is not loaded on this host")
		end
	end,
})

tern.route.link(function(req, cx)
	local pane = tonumber(string.match(req.url, "^build%-loop://focus/(%d+)$"))
	if not pane then
		return nil
	end
	local tab = cx.session:tab_of(pane)
	if not tab then
		cx:toast("error", "That session's tab is gone")
		return { handled = true }
	end
	-- Its tab may live in another Tern session: show that one first.
	for _, s in cx.session:sessions() do
		if table.find(s.tabs, tab) then
			if not s.current then
				cx.sessions:switch(s.id)
			end
			break
		end
	end
	cx.layout:focus(pane)
	return { handled = true }
end)
