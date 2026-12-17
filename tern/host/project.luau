--!strict
-- The `project` block: one project's issues beside a conversation (Roundhouse: Open Project Beside, tern/window/main.luau),
-- its pane mounting the package's `project` UI (tern/ui/project/main.luau). Any number can be open, several on one
-- project; each keeps its own state here (in Base.projectBlocks), shared with no other block and not with the dashboard:
-- - mount: the block's identity, new on each init (a plugin reload's too), which every event its UI sends must name;
-- - dir: the project it shows (the window's args { "open", dir }, else what save kept); one no longer listed shows a
--   choice of the listed ones instead;
-- - want, details, labelNames: its selection and the detail reads, the store dashboard.luau's issue parts and events run on;
-- - keep: what its UI keeps across a reload (its filter, sort, folds, selection and drafts: the UI's JSON, at most
--   KEEP_READ bytes), handed back in the model;
-- - rev: counts changes of the model without mount, rev and keep (sent: the model last counted).
-- Data is the watcher's last answer in memory, as the dashboard's: no watcher or poll of its own. The watcher's publish
-- settles and draws every open Project block (projectSettle), the dashboard's tick draws it when the answer goes stale,
-- and unmount drops it: a closed block hears nothing more, and a read it started finds it gone and draws nothing.
-- The UI sends data, each value "<mount>\n<dir>\n<rev>\n<event's own value>". One naming another mount or another
-- project runs nothing; a write (comment, reply, label, issue-act, need) from a model since replaced (its rev isn't the
-- last handed) runs nothing either. Each refusal toasts why; a comment or reply refused for this mount also ends its post
-- failed (Dashboard.refusePost), so the UI that sent it gets its draft back. A post that ran drops its draft from keep,
-- so a reload doesn't bring back text already posted. The events: keep (the UI's JSON), choose (a listed project's dir:
-- the block shows it), the Issues tree's and inspector's (dashboard.luau's issueEvent: issue, issue-retry, comment,
-- reply, label, labels, issue-act), whose own value names this block's project, and need (a Needs you answer or action,
-- dashboard.luau's projectNeed: JSON { op, id, text?, digest?, ask? } on a row of this block's project).
local Base = require("./base")
local Watcher = require("./watcher")
local Dashboard = require("./dashboard")
local projectBlocks = Base.projectBlocks

local PROTOCOL = 1 -- tern/ui/project/main.luau's PROTOCOL says the same
local WRITES = { comment = true, reply = true, label = true, ["issue-act"] = true, need = true }
local seq = 0

local function projectIn(shell: any, dir: any): any
	for _, p in (if shell and type(dir) == "string" then shell.projects else {}) do
		if p.dir == dir then
			return p
		end
	end
	return nil
end

-- The listed projects a block whose own isn't listed offers instead.
local function listed(shell: any): { any }
	local out = {}
	for _, p in (if shell then shell.projects else {}) do
		if p.listed then
			table.insert(out, { dir = p.dir, name = p.name, path = p.path })
		end
	end
	return out
end

local function settle(state: any, cx: BlockCx)
	if state.dir then
		Dashboard.wantDetail(state, cx, state.dir)
	end
end
Watcher.later.projectSettle = settle

-- Why an event's envelope (mount, dir, rev) doesn't fit the block now, or nil when it does.
local function refusal(state: any, name: string, mount: string, dir: string, rev: string): (string?, string?)
	if mount ~= state.mount then
		return "Nothing done: that came from another Project view", "Roundhouse acts only on what this pane shows now"
	elseif dir ~= (state.dir or "") then
		return `Nothing done: that was for {Base.Names.folder(dir)}`, `This pane shows {if state.dir then Base.Names.folder(state.dir) else "no project"}`
	elseif WRITES[name] and tonumber(rev) ~= state.rev then
		return "Nothing done: that changed before your click", "This pane shows what Roundhouse lists now"
	end
	return nil, nil
end

tern.block.define("project", {
	init = function(cx, args, saved)
		seq += 1
		local s = if type(saved) == "table" then saved else {}
		local dir = if type(s.dir) == "string" then s.dir elseif args[1] == "open" and type(args[2]) == "string" then args[2] else nil
		local state: any = { mount = string.format("%d-%d-%06d", cx.pane, seq, math.random(0, 999999)), dir = dir, details = {}, labelNames = {}, rev = 0,
			keep = if type(s.keep) == "table" then s.keep else nil }
		if dir and type(s.sel) == "string" then
			state.want = { dir = dir, issue = s.sel }
		end
		projectBlocks[cx] = state
		state.posted = function(k: string, bcx: BlockCx)
			local ins = state.keep and state.keep.inspector
			if type(ins) == "table" and type(ins.drafts) == "table" and ins.drafts[k] ~= nil then
				ins.drafts[k] = nil
				bcx:save()
			end
		end
		tern.timer(0, function()
			if projectBlocks[cx] then
				settle(state, cx)
			end
		end)
		Watcher.pollNow() -- fresh data at once, not up to BACKSTOP_MS later
		return state
	end,
	save = function(state)
		return { dir = state.dir, sel = if state.want then state.want.issue else nil, keep = state.keep }
	end,
	title = function(state)
		local p = projectIn(type(Base.latest.data) == "table" and Base.latest.data.shell, state.dir)
		return `Roundhouse · {if p then p.name elseif state.dir then Base.Names.folder(state.dir) else "Project"}`
	end,
	-- { v, mount, rev, state ("missing" before the first answer, "stale", "live"), age (a stale one's), error, dir,
	-- project (its shell entry's name, path, detail, tone, badge, meter, sessions and listed; nil when not listed),
	-- issues (dashboard.luau's issuesPart on this block's store: the Issues and Queue tabs), needs (its needsPart: the
	-- Needs you tab), choose (the listed projects, while its own isn't), keep }
	model = function(state, _cx)
		local r = Dashboard.read()
		local p = projectIn(r.shell, state.dir)
		local m: any = { v = PROTOCOL, state = r.state, age = if r.state == "stale" then Dashboard.ago(r.age) else nil, error = Dashboard.cut(r.error, 500), dir = state.dir,
			project = if p then { dir = p.dir, name = p.name, path = p.path, detail = p.detail, tone = p.tone, badge = p.badge, meter = p.meter, sessions = p.sessions, listed = p.listed } else nil,
			issues = Dashboard.issuesPart(state, r.shell, state.dir), needs = if p then Dashboard.needsPart(p.dir) else nil, choose = if r.shell and not p then listed(r.shell) else nil }
		local text = tern.json.encode(m)
		if text ~= state.sent then
			state.sent = text
			state.rev += 1
		end
		m.mount, m.rev, m.keep = state.mount, state.rev, state.keep
		return m
	end,
	event = function(state, ev, cx)
		local v = if type(ev.value) == "string" then ev.value else ""
		local mount, dir, rev, rest = string.match(v, "^([^\n]*)\n([^\n]*)\n(%d*)\n(.*)$")
		local name = ev.ev
		if not (mount and dir and rev and rest) or not (name == "keep" or name == "choose" or name == "need" or Dashboard.ISSUE_EVENTS[name]) then
			return
		end
		local why, sub = refusal(state, name, mount, dir, rev)
		if why then
			cx:toast("info", why, sub)
			if mount == state.mount and (name == "comment" or name == "reply") then
				Dashboard.refusePost(state, rest, `Not posted: {if dir ~= (state.dir or "") then "that was for another project" else "the issues changed before it was sent"}`)
				cx:render()
			end
			return
		end
		if name == "keep" then
			local ok, body = pcall(tern.json.decode, rest)
			if #rest <= Dashboard.KEEP_READ and ok and type(body) == "table" then
				state.keep = body
				cx:save()
			end
		elseif name == "choose" then
			if projectIn(Base.latest.data and Base.latest.data.shell, rest) then
				state.dir, state.want, state.keep = rest, nil, nil
				cx:save()
			else
				cx:toast("info", "That project is no longer listed")
			end
		elseif name == "need" then
			if state.dir then
				Dashboard.projectNeed(cx, state.dir, rest)
			end
		elseif state.dir and (rest == state.dir or string.sub(rest, 1, #state.dir + 1) == state.dir .. "\n") then
			Dashboard.issueEvent(state, name, rest, cx)
			cx:save()
		else
			cx:toast("info", "Nothing done: that was for another project", `This pane shows {if state.dir then Base.Names.folder(state.dir) else "no project"}`)
			if name == "comment" or name == "reply" then
				Dashboard.refusePost(state, rest, "Not posted: that was for another project")
				cx:render()
			end
		end
	end,
	unmount = function(_state, cx)
		projectBlocks[cx] = nil
	end,
})

return {}
