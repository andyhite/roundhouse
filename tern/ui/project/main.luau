--!strict
-- The `project` UI entry: the `roundhouse.project` block's UI, one project's issues beside a conversation, drawn with
-- tern.kit's keyed view from the model the host half builds (tern/host/project.luau): { v (the protocol version: any other
-- than PROTOCOL below draws only a notice and sends nothing), mount, rev, state = "live" | "stale" | "missing", age (a stale
-- one's), error, dir, project (its name, path, detail, tone, badge, meter and sessions; nil when not listed), issues
-- ({ dir, view, detail }: the dashboard's Issues tab's), choose (the listed projects, while its own isn't), keep (what
-- this UI kept, handed back at mount) }.
-- Every Project pane is an instance of its own: its browser and inspector (browser.luau and inspector.luau, loaded per
-- instance) keep this pane's search, View options, folds, selection, scroll, inspector section and drafts, never another
-- pane's, even on the same project.
-- What it draws: the head (a folder mark and the project's name, its checkout's path its tooltip; the loop's state at the
-- right, quiet: a mark per slot, busy ones filled, and `Running · 1/2`, or `Stopped` with no marks; issues browse the
-- same either way), a banner for an answer that's missing, stale or failing, the body (the issue browser with the issue
-- sheet; a project no longer listed: a choice of the listed ones) and the foot (how many issues are open and recently
-- closed). It reads nothing and runs nothing: what it sends is data the host checks, each value prefixed
-- "<mount>\n<dir>\n<rev>\n" so the host acts only for this pane, this project and (for a write) what this pane shows now:
-- - keep "<JSON>": { browser, inspector } (Browser.saved and Inspector.saved), after an event that changed it;
-- - choose "<dir>": a listed project chosen in place of one no longer listed;
-- - the browser's and the inspector's own (browser.luau's and inspector.luau's headers).
local kit = tern.kit
local PROTOCOL = 1 -- the model's `v` this UI speaks (tern/host/project.luau's)
local json = require("json")
local Browser = require("browser")
local Inspector = require("inspector")

local view = kit.view()
local model: any = nil
local kept: string? = nil -- the keep last sent (or restored)

local function send(ui: PaneUI, key: string, ev: string, value: string)
	ui.send(key, ev, `{model.mount}\n{model.dir or ""}\n{model.rev}\n{value}`)
end

local function saved(): any
	return { browser = Browser.saved(), inspector = Inspector.saved() }
end

-- The loop's state as the head says it: its word, capitalized, and the busy and total slots while it has them.
local function loopOf(p: any): (string, number?, number?)
	local word = if type(p.badge) == "table" and type(p.badge.text) == "string" then p.badge.text else ""
	word = string.upper(string.sub(word, 1, 1)) .. string.sub(word, 2)
	local m = p.meter
	if type(m) == "table" and type(m.busy) == "number" and type(m.slots) == "number" then
		return word, m.busy, m.slots
	end
	return word, nil, nil
end

local render: (ui: PaneUI) -> ()

local function draw(root: any, _ui: PaneUI)
	local box = kit.el(root, "p", "div", { class = "rhp" })
	if model.v ~= PROTOCOL then
		kit.el(box, "proto", "div", { class = "rhd-banner", role = "status", ["data-tone"] = "error",
			text = "This Project pane and the Roundhouse host half don't match: reload the plugin" })
		return
	end
	local p = model.project
	local head = kit.el(box, "head", "div", { class = "rhp-head" })
	kit.glyph(head, "ico", "folder", "rhp-ico")
	kit.el(head, "name", "span", { class = "rhp-name", title = if p and type(p.path) == "string" then p.path else nil,
		text = if p then p.name elseif model.dir then string.match(model.dir, "([^/\\]+)[/\\]*$") or model.dir else "Project" })
	if p then
		local word, busy, slots = loopOf(p)
		local text = if busy and slots then `{word} · {busy}/{slots}` else word
		local about = if busy and slots then `Loop: {word}, {busy} of {slots} slot{if slots == 1 then "" else "s"} busy` else `Loop: {word}`
		local loop = kit.el(head, "loop", "div", { class = "rhp-loop", tabindex = "0", ["data-tone"] = p.tone, ["aria-label"] = about,
			title = if type(p.detail) == "string" and p.detail ~= "" then `{about}. {p.detail}` else about })
		if busy and slots then
			local marks = kit.el(loop, "marks", "span", { class = "rhp-marks", ["aria-hidden"] = "true" })
			for n = 1, math.min(slots, 12) do
				kit.el(marks, n, "i", { ["data-busy"] = n <= busy })
			end
		end
		kit.el(loop, "text", "span", { text = text })
	end
	if model.state == "missing" then
		kit.el(box, "wait", "div", { class = "rhd-banner", role = "status", ["data-tone"] = if model.error then "error" else nil,
			text = if model.error then `Roundhouse can't read its projects: {model.error}` else "Waiting for Roundhouse's first answer…" })
	elseif model.state == "stale" then
		kit.el(box, "stale", "div", { class = "rhd-banner", role = "status", ["data-tone"] = "warning", text = `Not updated for {model.age or "a while"}: this is what Roundhouse last said` })
	end

	local body = kit.el(box, "body", "div", { class = "rhp-body" })
	if model.choose then
		local c = kit.el(body, "choose", "div", { class = "rhp-choose", role = "group", ["aria-label"] = "Choose a project" })
		kit.el(c, "why", "div", { text = if model.dir then `{model.dir} is no longer a listed Roundhouse project.` else "This pane shows no project yet." })
		if #model.choose == 0 then
			kit.el(c, "none", "div", { class = "rhs-more", text = "No project is listed: add one with Roundhouse: Add project…" })
		end
		for _, x in model.choose do
			kit.button(c, x.dir, { class = "rhd-button", title = x.path, on = {
				click = function(u: PaneUI, ev: PaneEvent)
					send(u, ev.key, "choose", x.dir)
				end,
			} }, nil, `Show {x.name}`)
		end
	elseif model.issues then
		Browser.draw(body, { issues = model.issues, project = p, send = send, render = render })
	end

	local v = model.issues and model.issues.view
	if v then
		local open, closed = Browser.counts(v)
		local foot = kit.el(box, "foot", "div", { class = "rhp-foot", role = "status" })
		kit.el(foot, "open", "span", { text = `{open} open` })
		if closed > 0 then
			kit.el(foot, "closed", "span", { text = `· {closed} closed in {v.doneDays or 0}d` })
		end
	end
end

function render(ui: PaneUI)
	view.render(ui, "", nil, function(root)
		draw(root, ui)
	end)
	Browser.after(ui)
end

return {
	mount = function(ui: PaneUI, m: any)
		model = m
		local k = if type(m.keep) == "table" then m.keep else nil
		if k then
			Browser.restore(k.browser)
			Inspector.restore(k.inspector)
		end
		kept = json.encode(saved())
		render(ui)
	end,
	-- a pane UI may send only inside its event hook: nothing is sent from mount or update
	update = function(ui: PaneUI, m: any)
		model = m
		render(ui)
	end,
	event = function(ui: PaneUI, ev: PaneEvent)
		view.event(ui, ev)
		if model.v == PROTOCOL and model.dir then
			local text = json.encode(saved())
			if text ~= kept then
				kept = text
				send(ui, ev.key, "keep", text)
			end
		end
	end,
	unmount = function(_ui: PaneUI)
		view.reset()
	end,
}
