--!strict
-- The `indicator` UI entry: Roundhouse's one status bar button (tern/window/surfaces.luau mounts it in statusbar.widget), drawn with
-- tern.kit's view from the model it's handed ({ state, loops, busy, slots, needs, projects, warn }): the repeat icon, how many
-- of the running loops' slots are busy and, while any need you, a warning badge with that count. A summary that isn't
-- live says so instead (not connected, stale), and one with no project listed says that. It reads nothing and runs nothing: a
-- press is sent to the window half as { ev = "toggle" }, which opens or closes the overview.
local kit = tern.kit

local view = kit.view()

local function plural(n: number, one: string): string
	return `{n} {if n == 1 then one else one .. "s"}`
end

-- The label, its tone and the sentence the tooltip and screen readers get.
local function say(model: any): (string, string, string)
	if model.state == "missing" then
		return "not connected", "muted", "Roundhouse isn't connected: its plugin hasn't reported yet"
	elseif model.projects == 0 then
		return "no projects", "muted", "Roundhouse has no project listed"
	end
	local loops = `{plural(model.loops, "loop")} running, {model.busy}/{model.slots} busy, {model.needs} need{if model.needs == 1 then "s" else ""} you`
	if model.state == "stale" then
		return "stale", "warning", "Roundhouse's summary is not being updated: " .. loops
	elseif model.loops == 0 then
		return "idle", "muted", "No Roundhouse loop is running"
	end
	return `{model.busy}/{model.slots}`, if model.warn then "warning" else "ok", loops
end

local function render(ui: PaneUI, model: any)
	view.render(ui, "", nil, function(root)
		local label, tone, title = say(model)
		local b = kit.button(root, "ind", {
			class = "rhs-ind",
			["data-tone"] = tone,
			title = title .. ". Open the overview",
			["aria-label"] = title,
			["aria-haspopup"] = "dialog",
			on = {
				click = function(u: PaneUI, ev: PaneEvent)
					u.send(ev.key, "toggle", "")
				end,
			},
		}, "repeat", label)
		if model.needs and model.needs > 0 and model.state ~= "missing" then
			kit.badge(b, "needs", tostring(model.needs), "warning")
		end
	end)
end

return {
	mount = render,
	update = render,
	event = function(ui: PaneUI, ev: PaneEvent)
		view.event(ui, ev)
	end,
	unmount = function(_ui: PaneUI)
		view.reset()
	end,
}
