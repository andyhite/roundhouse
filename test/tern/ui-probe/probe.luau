-- The `probe` UI entry: a count and a Bump button. A click asks the window entry for the next count (ui.send); the
-- window's tern.ui.update hands it back through update, which rewrites only the count's text.
return {
	mount = function(ui, model)
		ui.el("count", "", "span")
		ui.classes("count", "probe-count")
		ui.text("count", `count {model.count}`)
		ui.el("bump", "", "button")
		ui.text("bump", "Bump")
		ui.bind("bump", "click")
	end,
	update = function(ui, model)
		ui.text("count", `count {model.count}`)
	end,
	event = function(ui, ev)
		if ev.key == "bump" and ev.ev == "click" then
			ui.send("bump", "bump", "")
		end
	end,
}
