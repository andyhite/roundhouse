--!strict
-- The `project` UI entry: the `roundhouse.project` block's UI, one project's issues beside a conversation, drawn with
-- tern.kit's keyed view from the model the host half builds (tern/host/project.luau): { v (the protocol version: any other
-- than PROTOCOL below draws only a notice and sends nothing), mount, rev, state = "live" | "stale" | "missing", age (a stale
-- one's), error, dir, project (its name, path, detail, tone, badge, meter and sessions; nil when not listed), issues
-- ({ dir, view, detail }: the dashboard's Issues tab's), choose (the listed projects, while its own isn't), keep (what
-- this UI kept, handed back at mount) }.
-- Every Project pane is an instance of its own: its Issues tree and sheet (the dashboard's issues.luau and
-- issue-sheet.luau, loaded per instance) keep this pane's filter, sort, folds, selection, scroll and drafts, never another
-- pane's, even on the same project.
-- What it draws: the head (the project's name, its path under it, the loop's state and occupancy at the right), a
-- banner for an answer that's missing, stale or failing, the body (the Issues tree with the issue sheet; a project no
-- longer listed: a choice of the listed ones) and the foot (how many issues are open and recently closed). It reads
-- nothing and runs nothing: what it sends is data the host checks, each value prefixed "<mount>\n<dir>\n<rev>\n" so the
-- host acts only for this pane, this project and (for a write) what this pane shows now:
-- - keep "<JSON>": { issues, sheet } (Issues.saved and the sheet's drafts), after an event that changed it;
-- - choose "<dir>": a listed project chosen in place of one no longer listed;
-- - the Issues tree's and the sheet's own (issues.luau's and issue-sheet.luau's headers).
local kit = tern.kit
local PROTOCOL = 1 -- the model's `v` this UI speaks (tern/host/project.luau's)
local json = require("json")
local Issues = require("issues")
local Sheet = require("issue-sheet")

local view = kit.view()
local model: any = nil
local kept: string? = nil -- the keep last sent (or restored)
-- The projects whose Issues controls are set: the tree (Priority) the first time one shows, unless a kept one came back.
-- The dashboard starts on Queue, the loop's picks; a Project pane is for the work itself, loop running or not.
local seeded: { [string]: boolean } = {}

local function send(ui: PaneUI, key: string, ev: string, value: string)
	ui.send(key, ev, `{model.mount}\n{model.dir or ""}\n{model.rev}\n{value}`)
end

local function saved(): any
	return { issues = Issues.saved(), sheet = Sheet.saved() }
end

local function loopText(p: any): string
	local state = if type(p.badge) == "table" and type(p.badge.text) == "string" then p.badge.text else ""
	local m = p.meter
	if type(m) == "table" and type(m.busy) == "number" and type(m.slots) == "number" then
		return `{state} · {m.busy}/{m.slots}`
	end
	return state
end

local render: (ui: PaneUI) -> ()

local function draw(root: any, ui: PaneUI)
	local box = kit.el(root, "p", "div", { class = "rhp" })
	if model.v ~= PROTOCOL then
		kit.el(box, "proto", "div", { class = "rhd-banner", role = "status", ["data-tone"] = "error",
			text = "This Project pane and the Roundhouse host half don't match: reload the plugin" })
		return
	end
	local p = model.project
	local head = kit.el(box, "head", "div", { class = "rhp-head" })
	local who = kit.el(head, "who", "div", { class = "rhp-who" })
	kit.el(who, "name", "span", { class = "rhp-name", text = if p then p.name elseif model.dir then string.match(model.dir, "([^/\\]+)[/\\]*$") or model.dir else "Project" })
	if p and type(p.path) == "string" then
		kit.el(who, "path", "span", { class = "rhp-path", text = p.path, title = p.path })
	end
	if p then
		local loop = loopText(p)
		kit.el(head, "loop", "span", { class = "rhp-loop", ["data-tone"] = p.tone, title = if type(p.detail) == "string" then p.detail else nil,
			["aria-label"] = `Loop: {loop}`, text = loop })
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
		local dir = model.issues.dir
		if not seeded[dir] then
			seeded[dir] = true
			Issues.ui(dir).sort = "priority"
		end
		Issues.draw(body, { issues = model.issues, project = p, send = send, render = render })
	end

	local v = model.issues and model.issues.view
	if v then
		local open, closed = 0, 0
		for _, r in v.rows do
			if not r.context then
				if r.closed then
					closed += 1
				else
					open += 1
				end
			end
		end
		local foot = kit.el(box, "foot", "div", { class = "rhp-foot", role = "status" })
		kit.el(foot, "open", "span", { text = `{open} open` })
		if closed > 0 then
			kit.el(foot, "closed", "span", { text = `{closed} closed in {v.doneDays or 0}d` })
		end
	end
end

function render(ui: PaneUI)
	view.render(ui, "", nil, function(root)
		draw(root, ui)
	end)
end

return {
	mount = function(ui: PaneUI, m: any)
		model = m
		local k = if type(m.keep) == "table" then m.keep else nil
		if k then
			Issues.restore(k.issues)
			Sheet.restore(k.sheet)
			for dir in (if type(k.issues) == "table" then k.issues else {}) do
				seeded[dir] = true
			end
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
