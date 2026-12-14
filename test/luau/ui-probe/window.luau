-- The ui-probe window entry: Probe: Show mounts the `probe` entry as a modal overlay (a slot `tern serve` draws with no
-- setup, unlike the sidebar) at the current count, each Bump the entry sends hands it the next count, and Probe: Hide
-- unmounts it, keeping the count. Escape dismissing it (`closed`) starts the count again from 0.
local count = 0

tern.command({
	id = "show",
	title = "Probe: Show",
	run = function(_cx)
		tern.ui.mount("probe", {
			ui = "probe",
			slot = "overlay.modal",
			model = { count = count },
			event = function(ev, _cx)
				if ev.ev == "bump" then
					count += 1
					tern.ui.update("probe", { count = count })
				end
			end,
			closed = function(_reason, _err, _cx)
				count = 0
			end,
		})
	end,
})

tern.command({
	id = "hide",
	title = "Probe: Hide",
	run = function(_cx)
		tern.ui.unmount("probe")
	end,
})
