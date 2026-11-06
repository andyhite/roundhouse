--!strict
-- Window half (runs in the UI): the Build loops palette command, which opens the host's `loops` block.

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
