--!strict
-- The `project` UI entry: the `roundhouse.project` block's UI, one project's issues beside a conversation, drawn with
-- tern.kit's keyed view from the model the host half builds (tern/host/project.luau): { v (the protocol version: any other
-- than PROTOCOL below draws only a notice and sends nothing), mount, rev, state = "live" | "stale" | "missing", age (a stale
-- one's), error, dir, project (its name, path, detail, tone, badge, meter and sessions; nil when not listed), issues
-- ({ dir, view, detail }: the issues and the loop's queue), needs ({ inbox, rows, targets, work, cant }: its Needs you),
-- dojo ({ agents, send }: its conversations and the last Discuss Send, discuss.luau's), choose (the listed projects, while
-- its own isn't), keep (what this UI kept, handed back at mount), go (a one-shot to follow) }.
-- Every Project pane is an instance of its own: its collections and inspector (browser.luau, queue.luau, requests.luau,
-- inspector.luau and decide.luau, loaded per instance) keep this pane's tab, search, View options, folds, selection,
-- scroll, inspector section and drafts, never another pane's, even on the same project.
-- What it draws: the head (a folder mark and the project's name, its checkout's path its tooltip; the loop's state at the
-- right, quiet: a mark per slot, busy ones filled, and `Running · 1/2`, or `Stopped` with no marks; issues browse the
-- same either way), its three destinations (Issues; Queue with how many are up next; Needs you with how many requests
-- wait, in the warning tone while any do: ←/→ move between them), a banner for an answer that's missing, stale or
-- failing, the body (the destination shown, each with the one inspector; a project no longer listed: a choice of the
-- listed ones) and the foot (Issues: how many are open and recently closed; Queue: queued, in flight and held back;
-- Needs you: how many are outstanding, oldest first) and, over it all, the inspector's Discuss dialog (discuss.luau) and
-- Publication editor (publication.luau). It reads nothing and runs nothing: what it sends is data the host
-- checks, each value prefixed "<mount>\n<dir>\n<rev>\n" so the host acts only for this pane, this project and (for a
-- write) what this pane shows now:
-- - keep "<JSON>": { browser, inspector, tabs, queue, needs, decide, discuss, publication, view ("settings" while the
--   settings view is open), settings (its page's saved: drafts, filter, category) } (each module's saved), after an event that changed it;
-- - choose "<dir>": a listed project chosen in place of one no longer listed;
-- - followed "<seq>": the model's go (one-shot: { seq, tab = "issues" | "needs" | "settings", issue? | need?, followed? }) was
--   followed: its tab shown with that issue selected and its inspector open (or that request, or the settings view), once per
--   seq at mount or on an update, never once the host marks it followed (told by the next event, so a remount doesn't follow
--   it again);
-- - pref "<JSON>" ({ op: read | set | reset | act, id?, value?, drafts? }): the settings view's reads and writes (the shared
--   tern/ui/shared/settings.luau, loaded on first use; the model's `settings` is the page the host read);
-- - issue "<dir>\n<id>" (or "<dir>\n" for none) as the destination shown inspects another issue, need (a Needs you
--   answer or action: JSON { op, id, text?, digest?, ask? }) and the browser's and the inspector's own.
-- The head's cog (aria-label "Project settings", only for a listed project) opens that view in place of the destinations and
-- the body; its Back (Escape) returns to the destination it came from, its tab, selection and scroll as they were.
local kit = tern.kit
local PROTOCOL = 1 -- the model's `v` this UI speaks (tern/host/project.luau's)
local json = require("json")
local Browser = require("browser")
local Inspector = require("inspector")
local Queue = require("queue")
local Requests = require("requests")
local Decide = require("decide")
local Discuss = require("discuss")
local Publication = require("publication")

local view = kit.view()
local model: any = nil
local kept: string? = nil -- the keep last sent (or restored)
local tabs: { [string]: string } = {} -- the destination shown, by project: issues, queue or needs
local TABS = { { id = "issues", label = "Issues" }, { id = "queue", label = "Queue" }, { id = "needs", label = "Needs you" } }
local followed: number? = nil -- the go's seq last followed
local acked: number? = nil -- the last followed seq the host was told of
local inSettings = false -- the settings view shows in place of the destinations
local onSettings = false -- this render drew it
local Settings: any = nil -- tern/ui/shared/settings.luau, once loaded
local heldSettings: any = nil -- what it kept, until it loads

local function send(ui: PaneUI, key: string, ev: string, value: string)
	ui.send(key, ev, `{model.mount}\n{model.dir or ""}\n{model.rev}\n{value}`)
end

local function saved(): any
	return { browser = Browser.saved(), inspector = Inspector.saved(), tabs = tabs, queue = Queue.saved(), needs = Requests.saved(), decide = Decide.saved(), discuss = Discuss.saved(),
		publication = Publication.saved(),
		view = if inSettings then "settings" else nil, settings = if Settings then Settings.saved() else heldSettings }
end

-- Follows the model's go once (see the header): the destination its tab names, that issue or request selected and open.
local function follow(m: any)
	local g = m.go
	if type(g) ~= "table" or type(g.seq) ~= "number" or g.seq == followed or g.followed == true or type(m.dir) ~= "string" then
		return
	end
	followed = g.seq
	inSettings = g.tab == "settings"
	if g.tab == "settings" then
		return -- the host reads the page itself: an update can't send
	end
	if g.tab == "issues" and type(g.issue) == "string" then
		tabs[m.dir] = "issues"
		local u = Browser.ui(m.dir)
		u.sel, u.open = g.issue, true
	elseif g.tab == "needs" and type(g.need) == "string" then
		tabs[m.dir] = "needs"
		local issue: string? = nil
		for _, r in (if m.needs then m.needs.rows else {}) do
			if r.id == g.need and type(r.item.issue) == "string" then
				issue = r.item.issue
			end
		end
		Requests.go(m.dir, g.need, issue)
	end
end

-- What the destinations share, from this model: need (issue -> decide.luau's need: its oldest request), needAt (row id ->
-- the same), queued (issue -> its place in the queue), title (issue -> its title), rowOf (issue -> its row), stopped (no
-- loop runs), needSend (ui, key, op, id, extra: a need event).
local function shared(p: any): any
	local n = model.needs
	local view = model.issues and model.issues.view
	local byId, byIssue, rows, place = {}, {}, {}, {}
	for _, r in (if view then view.rows else {}) do
		rows[r.issue] = rows[r.issue] or r
	end
	for _, id in (if n and n.inbox and type(n.inbox.order) == "table" then n.inbox.order else {}) do
		for _, r in n.rows do
			local t = n.targets[r.id]
			local w = n.work[r.id]
			if r.id == id and t and not (type(w) == "table" and w.sent) then
				local need = { row = r, t = t, work = w, rev = model.rev }
				byId[r.id] = need
				if type(r.item.issue) == "string" and not byIssue[r.item.issue] then
					byIssue[r.item.issue] = need
				end
			end
		end
	end
	local q = view and view.queue
	for _, x in (if q then q.next else {}) do
		local r = view.rows[x.at]
		if r then
			place[r.issue] = { rank = x.rank, role = x.role }
		end
	end
	for _, x in (if q then q.held else {}) do
		local r = view.rows[x.at]
		if r then
			place[r.issue] = { held = x }
		end
	end
	return {
		need = function(issue: string): any
			return byIssue[issue]
		end,
		needAt = function(id: string): any
			return byId[id]
		end,
		queued = function(issue: string): any
			return place[issue]
		end,
		title = function(issue: string): string
			return if rows[issue] then rows[issue].title else issue
		end,
		rowOf = function(issue: string): any
			return rows[issue]
		end,
		stopped = not (p and type(p.meter) == "table" and type(p.meter.slots) == "number"),
		needSend = function(ui: PaneUI, key: string, op: string, id: string, extra: any?)
			local req: any = { op = op, id = id }
			for k, v in extra or {} do
				req[k] = v
			end
			send(ui, key, "need", json.encode(req))
		end,
	}
end

-- The issue the destination tab of dir inspects now, else nil.
local function inspected(dir: string, tab: string): string?
	if tab == "queue" then
		return Queue.inspected(dir)
	elseif tab == "needs" then
		return Requests.inspected(dir)
	end
	local u = Browser.ui(dir)
	return if u.open then u.sel else nil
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

-- The settings page (tern/ui/shared/settings.luau), loaded on first use: Tern loads an entry and every module it requires
-- under one budget, and most panes never open it. Until then what mount handed it waits in heldSettings.
local leaveSettings: (ui: PaneUI) -> ()

local function settings(): any
	if not Settings then
		Settings = require("settings")
		Settings.init({
			st = function(): any
				return model.settings
			end,
			page = function(): string
				return model.dir or ""
			end,
			title = function(): string
				local p = model.project
				return `{if p then p.name else model.dir} · Project settings`
			end,
			scope = function(): string
				return "This project's .roundhouse.json on main: each change is a commit there. An empty field falls back to what it shows."
			end,
			back = function(ui: PaneUI)
				leaveSettings(ui)
			end,
			send = function(ui: PaneUI, key: string, req: any)
				send(ui, key, "pref", json.encode(req))
			end,
			render = function(ui: PaneUI)
				render(ui)
			end,
		})
		if heldSettings ~= nil then
			Settings.restore(heldSettings)
			heldSettings = nil
		end
	end
	return Settings
end

-- Back from the settings view to the destination it came from: its selection and scroll as they were, focus on the cog
-- that opened it (the view's own controls are gone, so focus would be left on nothing in the pane).
function leaveSettings(ui: PaneUI)
	inSettings = false
	Browser.restore(Browser.saved())
	render(ui)
	ui.focus("p/head/cog")
end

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
	if p and p.listed then
		kit.button(head, "cog", { class = "rhd-button rhb-icon-button", ["aria-label"] = "Project settings", title = "Project settings", ["aria-pressed"] = if inSettings then "true" else "false", on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				if inSettings then
					leaveSettings(ui)
				else
					inSettings = true
					settings().enter(ui, ev.key)
					render(ui)
				end
			end,
		} }, "gear")
	end
	-- the three destinations, while the project is listed (the settings view takes their place while it's open)
	local showSettings = inSettings and p ~= nil and p.listed == true
	local sh = if p and model.issues and not showSettings then shared(p) else nil
	if p and model.issues and not showSettings then
		local dir = model.issues.dir
		local cur = tabs[dir] or "issues"
		local counts = { queue = Queue.upNext(model.issues.view), needs = Requests.count({ needs = model.needs, needAt = sh.needAt }) }
		local strip = kit.el(box, "tabs", "div", { class = "rhp-tabs", role = "tablist", ["aria-label"] = "Project", keys = { left = "prev", right = "next" }, on = {
			shortcut = function(ui: PaneUI, ev: PaneEvent)
				local at = 1
				for i, t in TABS do
					at = if t.id == cur then i else at
				end
				local to = TABS[(at + (if ev.value == "next" then 0 else -2)) % #TABS + 1].id
				tabs[dir] = to
				send(ui, ev.key, "issue", `{dir}\n{inspected(dir, to) or ""}`)
				render(ui)
				ui.focus(`{ev.key}/{to}`)
			end,
		} })
		for _, t in TABS do
			local n = counts[t.id]
			local b = kit.el(strip, t.id, "button", { class = "rhp-tab", type = "button", role = "tab", ["aria-selected"] = if t.id == cur then "true" else "false",
				tabindex = if t.id == cur then "0" else "-1", ["aria-label"] = if n then `{t.label}, {n}` else t.label, on = {
					click = function(ui: PaneUI, ev: PaneEvent)
						if tabs[dir] ~= t.id then
							tabs[dir] = t.id
							send(ui, ev.key, "issue", `{dir}\n{inspected(dir, t.id) or ""}`)
						end
						render(ui)
					end,
				} })
			kit.el(b, "t", "span", { text = t.label })
			if n then
				kit.el(b, "n", "span", { class = "rhp-tab-n", ["data-warn"] = t.id == "needs" and n > 0, text = tostring(n) })
			end
		end
	end
	if model.state == "missing" then
		kit.el(box, "wait", "div", { class = "rhd-banner", role = "status", ["data-tone"] = if model.error then "error" else nil,
			text = if model.error then `Roundhouse can't read its projects: {model.error}` else "Waiting for Roundhouse's first answer…" })
	elseif model.state == "stale" then
		kit.el(box, "stale", "div", { class = "rhd-banner", role = "status", ["data-tone"] = "warning", text = `Not updated for {model.age or "a while"}: this is what Roundhouse last said` })
	end

	if showSettings then
		local sbox = kit.el(box, "settings", "div", { class = "rhp-body rhp-settings", keys = { escape = "back" }, on = {
			shortcut = function(ui: PaneUI, _ev: PaneEvent)
				leaveSettings(ui)
			end,
		} })
		onSettings = true
		settings().draw(sbox)
		return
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
		return
	elseif not model.issues then
		return
	end
	local dir = model.issues.dir
	local tab = tabs[dir] or "issues"
	local s = sh or shared(p)
	if model.needs then
		Decide.settle(model.rev, model.needs.work)
	end
	Discuss.settle(model.rev, model.dojo)
	Publication.settle(model.rev, model.issues.publication)
	local c = { issues = model.issues, needs = model.needs, project = p, send = send, render = render, need = s.need, needAt = s.needAt, queued = s.queued,
		title = s.title, rowOf = s.rowOf, stopped = s.stopped, needSend = s.needSend }
	if tab == "queue" then
		Queue.draw(body, c)
	elseif tab == "needs" then
		Requests.draw(body, c)
	else
		Browser.draw(body, c)
	end

	local v = model.issues.view
	local foot = kit.el(box, "foot", "div", { class = "rhp-foot", role = "status" })
	if tab == "queue" and v and v.queue then
		kit.el(foot, "queue", "span", { text = Queue.counts(v.queue) })
	elseif tab == "needs" then
		kit.el(foot, "needs", "span", { text = `{Requests.count(c)} outstanding · Oldest first` })
	elseif v then
		local open, closed = Browser.counts(v)
		kit.el(foot, "open", "span", { text = `{open} open` })
		if closed > 0 then
			kit.el(foot, "closed", "span", { text = `· {closed} closed in {v.doneDays or 0}d` })
		end
	end
	Discuss.dialog(box, { dir = dir, project = if p then p.name else dir, dojo = model.dojo, rev = model.rev, render = render, send = send })
	Publication.dialog(box, { dir = dir, rev = model.rev, render = render, send = send })
end

function render(ui: PaneUI)
	if Settings then
		Settings.begin()
	end
	onSettings = false
	view.render(ui, "", nil, function(root)
		draw(root, ui)
	end)
	if onSettings then
		local fk = Settings.focus() -- a row that refused, or an error that just came in
		if fk then
			ui.focus(fk)
		end
	else
		Browser.after(ui)
		Requests.after(ui)
		Publication.after(ui)
	end
end

return {
	mount = function(ui: PaneUI, m: any)
		model = m
		local k = if type(m.keep) == "table" then m.keep else nil
		if k then
			Browser.restore(k.browser)
			Inspector.restore(k.inspector)
			Queue.restore(k.queue)
			Requests.restore(k.needs)
			Decide.restore(k.decide)
			Discuss.restore(k.discuss)
			Publication.restore(k.publication)
			for d, t in (if type(k.tabs) == "table" then k.tabs else {}) do
				if type(d) == "string" and (t == "issues" or t == "queue" or t == "needs") then
					tabs[d] = t
				end
			end
			inSettings, heldSettings = k.view == "settings", k.settings
		end
		kept = json.encode(saved())
		follow(m)
		render(ui)
	end,
	-- a pane UI may send only inside its event hook: nothing is sent from mount or update
	update = function(ui: PaneUI, m: any)
		model = m
		follow(m)
		render(ui)
	end,
	event = function(ui: PaneUI, ev: PaneEvent)
		view.event(ui, ev)
		if followed and followed ~= acked and model.v == PROTOCOL and model.dir then
			acked = followed
			send(ui, ev.key, "followed", tostring(followed))
		end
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
		inSettings, heldSettings = false, nil
		if Settings then
			Settings.reset()
		end
	end,
}
