-- The block-probe host: a `count` block with model/event/save (Bump raises the count, Tick changes nothing the model
-- shows, a timer adds 10 and renders), and the two blocks the fake must refuse: `viewy` (names a ui, defined with view)
-- and `bare` (names no ui, defined with model).
tern.block.define("count", {
	init = function(cx, _args, saved)
		local state = { count = if saved then saved.count else 0, ticks = 0, unmounted = false }
		tern.timer(1000, function()
			state.count += 10
			cx:render()
		end)
		return state
	end,
	model = function(state, _cx)
		return { count = state.count }
	end,
	event = function(state, ev, _cx)
		if ev.key == "bump" then
			state.count += 1
		else
			state.ticks += 1
		end
	end,
	save = function(state)
		return { count = state.count }
	end,
	unmount = function(state, _cx)
		state.unmounted = true
	end,
})

tern.block.define("viewy", {
	init = function()
		return {}
	end,
	view = function()
		return { main = tern.ui.col({}) }
	end,
})

tern.block.define("bare", {
	init = function()
		return {}
	end,
	model = function()
		return {}
	end,
})

tern.block.define("nomodel", {
	init = function()
		return {}
	end,
})
