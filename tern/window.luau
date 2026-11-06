--!strict
-- Window half (runs in the UI): the Build loops palette command, which opens the host's `loops` block, and
-- the routes the block opens for what only the window can do (host.luau says why):
-- - build-loop://focus/<pane>: shows a session's tab (focusing a pane is window-only).
-- - build-loop://add: the Add project picker, from the items the block left in kv ask.<its pane>, with
--   Other folder… for a typed path; the choice goes back to the block as an `add` action.
-- - build-loop://setup: asks for the check command of the project in kv ask.<its pane>, the block's
--   suggestion filled in; the answer goes back as a `setup-run` action.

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

local function claimAsk(req: any, cx: WindowCx, kind: string)
	local key = "ask." .. req.pane
	local a = tern.kv.get(key)
	tern.kv.set(key, nil)
	if type(a) ~= "table" or a.kind ~= kind then
		cx:toast("error", "That request came from no Build loops block")
		return
	end
	local function answer(cx2: WindowCx, act: string, value: string)
		cx2.session:event(req.pane, { ev = "action", act = act, value = value })
	end
	if kind == "setup" then
		cx:prompt({ value = a.check, placeholder = `Check command for {a.name}: exits 0 when it builds and its tests pass`, icon = "check", action = "set up" }):next(function(text, _, cx2)
			if cx2 and text and string.find(text, "%S") then
				answer(cx2, "setup-run", tern.json.encode({ dir = a.dir, check = text }))
			end
		end)
		return
	end
	if type(a.error) == "string" and a.error ~= "" then
		cx:toast("error", "kata's projects aren't listed", a.error)
	end
	local items: { PickItem } = {}
	for _, it in if type(a.items) == "table" then a.items else {} do
		table.insert(items, { label = it.name, detail = it.detail, group = it.group, path = it.path })
	end
	table.insert(items, { label = "Other folder…", detail = "Type the path of a checkout", group = "Other", icon = "folder", typed = true })
	cx:pick({ items = items, placeholder = "Add project…", icon = "repeat", action = "add" }):next(function(item, _, cx2)
		if not item or not cx2 then
			return
		elseif item.typed then
			cx2:prompt({ placeholder = "Full path of the project's checkout", icon = "folder", action = "add" }):next(function(text, _, cx3)
				if cx3 and text and string.find(text, "%S") then
					answer(cx3, "add", text)
				end
			end)
		else
			answer(cx2, "add", item.path)
		end
	end)
end

tern.route.link(function(req, cx)
	local kind = string.match(req.url, "^build%-loop://(%a+)$")
	if kind == "add" or kind == "setup" then
		claimAsk(req, cx, kind)
		return { handled = true }
	end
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
