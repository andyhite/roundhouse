--!strict
-- Host half (runs in the daemon): defines the `build-loop.loops` block. For now it shows only the empty
-- state; discovering loops and rendering `build-loop status --json` come with later children of cy37.

tern.block.define("loops", {
	init = function(_cx, _args, _saved)
		return {}
	end,
	title = function(_state)
		return "Build loops"
	end,
	view = function(_state, _cx)
		return {
			main = tern.ui.col({
				tern.ui.card({ tern.ui.span("No build loop is running") }, {
					tern.ui.text({
						tern.ui.span("Start one with "),
						tern.ui.span("build-loop", "code"),
						tern.ui.span(" in a Tern pane in the project's main checkout."),
					}),
				}),
			}),
		}
	end,
})
