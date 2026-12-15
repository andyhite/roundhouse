-- The `probe` UI entry: a count, a Bump button and a Tick button that does nothing the model shows. A click asks the host
-- (ui.send); the host's model comes back through update, which rewrites only the count's text.
return {
	mount = function(ui, model)
		ui.el("count", "", "span")
		ui.text("count", `count {model.count}`)
		ui.el("bump", "", "button")
		ui.text("bump", "Bump")
		ui.bind("bump", "click")
		ui.el("tick", "", "button")
		ui.text("tick", "Tick")
		ui.bind("tick", "click")
	end,
	update = function(ui, model)
		ui.text("count", `count {model.count}`)
	end,
	event = function(ui, ev)
		if ev.ev == "click" then
			ui.send(ev.key, "click", "")
		end
	end,
}
