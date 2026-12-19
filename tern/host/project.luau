--!strict
-- The `project` block: one project's issues beside a conversation (Roundhouse: Open Project Beside, tern/window/main.luau),
-- its pane mounting the package's `project` UI (tern/ui/project/main.luau). Any number can be open, several on one
-- project; each keeps its own state here (in Base.projectBlocks), shared with no other block and not with the dashboard:
-- - mount: the block's identity, new on each init (a plugin reload's too), which every event its UI sends must name;
-- - dir: the project it shows (the window's args { "open", dir, kind?, id? }, else what save kept); one no longer listed shows a
--   choice of the listed ones instead;
-- - want, details, labelNames: its selection and the detail reads, the store dashboard.luau's issue parts and events run on;
-- - keep: what its UI keeps across a reload (its filter, sort, folds, selection and drafts: the UI's JSON, at most
--   KEEP_READ bytes), handed back in the model; its `view` = "settings" (the settings view open) has init read the page;
-- - go: a one-shot { seq, tab = "issues" | "needs" | "settings", issue? | need?, followed? } for the UI to follow once (that
--   issue selected with its inspector open, that request, or the settings view), from the args' kind ("issue", "need" or
--   "settings") and id, or from the dashboard giving this block one (Dashboard.projectGo: it shows that project already,
--   and a settings go reads its settings page); the UI says it followed (`followed` event), after which a remount starts
--   from what it kept; not saved, so a reload goes nowhere (the UI's keep brings back the view it was in);
-- - rev: counts changes of the model without mount, rev, keep and go (sent: the model last counted).
-- Data is the watcher's last answer in memory, as the dashboard's: no watcher or poll of its own. The watcher's publish
-- settles and draws every open Project block (projectSettle), the dashboard's tick draws it when the answer goes stale,
-- and unmount drops it: a closed block hears nothing more, and a read it started finds it gone and draws nothing.
-- The UI sends data, each value "<mount>\n<dir>\n<rev>\n<event's own value>". One naming another mount or another
-- project runs nothing; a write (comment, reply, label, issue-act, need) from a model since replaced (its rev isn't the
-- last handed) runs nothing either. Each refusal toasts why; a comment or reply refused for this mount also ends its post
-- failed (Dashboard.refusePost), so the UI that sent it gets its draft back. A post that ran drops its draft from keep,
-- so a reload doesn't bring back text already posted. The events: keep (the UI's JSON), followed (the go's seq), choose (a listed project's dir:
-- the block shows it), the Issues tree's and inspector's (dashboard.luau's issueEvent: issue, issue-retry, comment,
-- reply, label, labels, issue-act), whose own value names this block's project, need (a Needs you answer or action,
-- dashboard.luau's projectNeed: JSON { op, id, text?, digest?, ask? } on a row of this block's project), pref (this
-- project's settings view, below), and Discuss's (tern/ui/project/discuss.luau), each for this block's project:
-- - pref "<JSON>": { op: read | set | reset | act, id?, value?, drafts? } on this project's settings page (settings.luau's
--   Prefs, one holder per block, rebuilt when the block's project changes): read refreshes it; a write (checked against the
--   page as the model carries it, dashboard.luau's prefRefusal, and refused from a model since replaced like any write)
--   runs the row's own `roundhouse config` write in the project's repo, then reads the page again. Its rows are the
--   model's `settings` ({ page, busy, error, lead, disabled, sections }, no argv: settings.luau's export). A Restart row
--   runs the loop's restart control on an open dashboard's state (so both show it busy), else on this block's own `ctl`.
-- - discuss "<dir>\n<id>\n<seq>\n<pane>\n<message>": Send. Refused (the model's dojo.send says why, the UI keeps its
--   draft) while another is on its way, for an issue the project doesn't list, a blank or overlong message (DISCUSS_MAX
--   bytes), or a pane that isn't one of the project's idle conversations (towerView's dojo). Else recorded as pending in
--   kv PENDING under a new unguessable id (<mount>-<seq>-<nonce>) bound to this block's pane and mount, the project, the
--   issue, the conversation (pane and folder) and the exact message, and handed to the window as roundhouse://discuss/<id>:
--   the link carries the id alone, never the text. tern/window/dojo.luau acts only on an id recorded here, once, checks it
--   again live and asks that agent. The model's dojo.send stays busy until the window's word comes back through the inbox
--   (projectAction's `discussed`) or DISCUSS_MS pass with none (expired). The entry goes on the word, on expiry, on
--   discuss-cancel and on unmount, so the window refuses the id after any of those; a host load drops every entry a
--   previous host left. Sent drops the issue's draft from keep, as a post does.
-- - discuss-cancel "<dir>\n<id>\n<seq>": the dialog closed while that Send waits for the window: its entry goes.
-- - copy-ref "<dir>\n<id>": the issue's qualified reference to the clipboard; dojo "<dir>": the project's Dojo
--   (roundhouse://dojo/<dir>). Neither sends anything to an agent.
-- And the Graph's dependency editing (tern/ui/project/graph.luau), a write:
-- - link "<dir>\n<seq>\n<add|rm>\n<blocker>\n<dependent>": the one kata link "<blocker> blocks <dependent>" added or
--   removed by `roundhouse issue <dependent> blocked-by add|rm <blocker>` (src/issues/issue.ts, which checks kata's own
--   read again: self, a parent and its own child, closed, duplicate, cycle, stale). One change at a time per block (a
--   second while one runs, a double click's too, is refused, nothing run). Refused here first: an issue this project
--   doesn't list (add: either end; rm: the dependent), add on one issue twice, a closed end or an acceptance criterion,
--   rm of a pair the graph shown no longer has. The model's issues.link { seq, op, state (busy, done, failed), error }
--   says how it went (an envelope refused also ends it failed); once it ran, the watcher polls at once (the Graph, the
--   Queue's eligibility) and both ends' details are read again (the inspector).
-- And the inspector's Publication editor (tern/ui/project/publication.luau), a write:
-- - publication "<dir>\n<id>\n<seq>\n<digest>\n<JSON>": the choices the editor changes on issue id (each a value or
--   "inherit"), run as `roundhouse issue <id> publication --rev <digest> [--integration|--publish|--auto-merge|--branch v]`
--   (src/issues/issue.ts, which reads the issue's publication again and refuses a stale digest, a value or branch it
--   can't use and a plan the change would break). One at a time per block, a double click's too. Refused here first: an
--   issue this project doesn't list, an empty or unreadable change, a key or value of no publication choice. The model's
--   issues.publication { seq, id, state (busy, done, failed), error } says how it went (an envelope refused also ends it
--   failed); once it ran, every detail of the project is read again (a parent's change reaches its children's plans).
-- And the inspector's Runs (tern/ui/project/run.luau), each a write, one start and one control at a time per block:
-- - run-start "<dir>\n<id>\n<seq>\n<JSON { kind, workers?, generator?, evaluator? }>": refused here unless the issue is
--   listed and the model's runs.offers still offers that kind (src/tower/runs.ts), each model is one runs.models lists and an
--   epic's workers run from 1 to its open issues; then spawns `roundhouse run --session <the project's session> --issue|--epic
--   <id> [--workers N] [--generator-model m] [--evaluator-model m]`, which hands the Run to the running loop or becomes the
--   loop itself with its scheduling off (never marking the project to keep running). The model's issues.runStart { seq,
--   issue, state, error } is done once runs.active lists the Run (or the process exited 0), failed with what it said.
-- - run-ctl "<dir>\n<run id>\n<seq>\n<revision>\n<owner>\n<op>\n<workers>": op pause, resume, workers (an epic Run's) or
--   stop, on a Run runs.active lists at that revision under that loop owner (runs.owner, as the pane reviewed it), run as
--   `roundhouse --run <id> --pause|--resume|--workers N|--stop --confirm --revision N --owner <runs.owner>`, which checks
--   scope, revision and owner again. issues.runCtl says how it went.
-- - boost "<JSON { dir, seq, mode (batch | keep), expect, plan, owner }>" (tern/ui/shared/boost.luau): refused unless issues.view.boost
--   is that offer, then Shell.boost runs `roundhouse --boost --batch|--keep --expect <ids> --plan <key> --owner <run>` (--keep also
--   keeps the count in the project's entry). issues.boosted { seq, state, error } says how it went.
-- Each block's project is also published in kv `views` ({ [pane]: { dir, mount } }, Base.publishViews) as it opens, is
-- chosen and closes, or its project moves (Projects.edit), so the window half (tern/window/dojo.luau) reuses a Project
-- block beside a conversation only when it shows that conversation's own project.
local Base = require("./base")
local Watcher = require("./watcher")
local Dashboard = require("./dashboard")
local projectBlocks = Base.projectBlocks
local Shell = require("./shell")
local Config = require("./settings")
local Supervisor = require("./supervisor")

local PROTOCOL = 1 -- tern/ui/project/main.luau's PROTOCOL says the same
local WRITES = { comment = true, reply = true, label = true, ["issue-act"] = true, need = true, link = true, publication = true, ["run-start"] = true, ["run-ctl"] = true, boost = true }
local DISCUSS = { discuss = true, ["discuss-cancel"] = true, ["copy-ref"] = true, dojo = true }
local DISCUSS_MAX = 8000
local DISCUSS_MS = 15000 * Base.SCALE
local PENDING = "discuss" -- kv, written here only: the Sends on their way, { [id]: { block, mount, dir, issue, pane, cwd, text } }
local seq = 0

-- Records (entry) or drops (nil) Send id in kv PENDING; false when kv can't be read or written.
local function pending(id: string, entry: any): boolean
	return (pcall(function()
		local all = tern.kv.get(PENDING)
		all = if type(all) == "table" then all else {}
		all[id] = entry
		tern.kv.set(PENDING, if next(all) then all else nil)
	end))
end
pcall(tern.kv.set, PENDING, nil) -- a previous host's Sends: none is on its way any more

pcall(tern.kv.set, "views", nil) -- kv `views` (Base.publishViews): a previous host's blocks; this host's re-register as they open
local publishViews = Base.publishViews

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
		Dashboard.goWant(state)
		Dashboard.wantDetail(state, cx, state.dir)
	end
end
Watcher.later.projectSettle = settle

-- Why an event's envelope (mount, dir, rev) doesn't fit the block now, or nil when it does.
local function refusal(state: any, mount: string, dir: string, rev: string, write: boolean?): (string?, string?)
	if mount ~= state.mount then
		return "Nothing done: that came from another Project view", "Roundhouse acts only on what this pane shows now"
	elseif dir ~= (state.dir or "") then
		return `Nothing done: that was for {Base.Names.folder(dir)}`, `This pane shows {if state.dir then Base.Names.folder(state.dir) else "no project"}`
	elseif write and tonumber(rev) ~= state.rev then
		return "Nothing done: that changed before your click", "This pane shows what Roundhouse lists now"
	end
	return nil, nil
end

-- The project's conversations (towerView's dojo): { pane, cwd, state }.
local function agentsOf(dir: string?): { any }
	local d = Base.latest.data
	local all = if type(d) == "table" and type(d.dojo) == "table" then d.dojo else {}
	local list = if dir then all[dir] else nil
	return if type(list) == "table" then list else {}
end

-- Issue id's row in the block's project's issues as listed now, and that list.
local function rowIn(state: any, id: string?): (any, any)
	local part = Dashboard.issuesPart(state, Dashboard.read().shell, state.dir)
	local view = part and part.view
	for _, r in (if view and id then view.rows else {}) do
		if r.issue == id then
			return r, view
		end
	end
	return nil, view
end

-- Discuss's Send (see the header).
local function discuss(state: any, rest: string, cx: BlockCx)
	local dir, id, n, at, text = string.match(rest, "^([^\n]*)\n([^\n]*)\n(%d+)\n(%d+)\n(.*)$")
	if not (dir and id and n and at and text) then
		return
	end
	local s, pane = tonumber(n), tonumber(at)
	if state.discuss and state.discuss.state == "busy" then
		cx:toast("info", "Nothing sent: another Discuss is on its way", "Send again once it went")
		return
	end
	local function fail(why: string)
		state.discuss = { seq = s, issue = id, pane = pane, state = "failed", error = why }
	end
	local agent = nil
	for _, a in agentsOf(state.dir) do
		if a.pane == pane then
			agent = a
		end
	end
	if dir ~= state.dir then
		fail("Nothing sent: that was for another project")
	elseif not rowIn(state, id) then
		fail("Nothing sent: this project no longer lists that issue")
	elseif not string.find(text, "%S") then
		fail("Nothing sent: the message is blank")
	elseif #text > DISCUSS_MAX then
		fail(`Nothing sent: the message is longer than {DISCUSS_MAX} bytes`)
	elseif not agent then
		fail("Nothing sent: that conversation is no longer one of this project's")
	elseif agent.state ~= "idle" then
		fail("Nothing sent: that conversation is busy")
	else
		local sid = string.format("%s-%d-%08x", state.mount, s :: number, math.random(0, 0x7fffffff))
		if not pending(sid, { block = cx.pane, mount = state.mount, dir = state.dir, issue = id, pane = pane, cwd = agent.cwd, text = text }) then
			fail("Nothing sent: Roundhouse couldn't record that Send. Try again")
			return
		end
		state.discuss = { seq = s, issue = id, pane = pane, cwd = agent.cwd, state = "busy", id = sid }
		cx:open(`roundhouse://discuss/{sid}`)
		tern.timer(DISCUSS_MS, function()
			local d = state.discuss
			if d and d.id == sid and d.state == "busy" then
				pending(sid, nil)
				d.state, d.error = "failed", "No word from Tern's window on that Send: look in the conversation before you send it again"
				if projectBlocks[cx] then
					cx:render()
				end
			end
		end)
	end
end

-- The window's word on a Send (tern/window/dojo.luau, through dashboard.luau's inbox): `discussed` { id, ok, error }.
-- Only the Send on its way, by its id, takes it; one cancelled meanwhile still takes a word that it was sent.
Dashboard.projectAction = function(state: any, act: string, value: string, cx: BlockCx)
	local ok, r = pcall(tern.json.decode, value)
	local d = state.discuss
	if act ~= "discussed" or not (ok and type(r) == "table" and d and d.id == r.id and (d.state == "busy" or (d.cancelled and r.ok == true))) then
		return
	end
	pending(d.id, nil)
	if r.ok == true then
		d.state = "sent"
		local kept = state.keep and state.keep.discuss
		local k = `{state.dir}\n{d.issue}`
		if type(kept) == "table" and kept[k] ~= nil then
			kept[k] = nil
			cx:save()
		end
		cx:toast("success", `Sent to omp in {Base.Names.folder(d.cwd)}`, `pane {d.pane}`)
	else
		d.state, d.error = "failed", if type(r.error) == "string" then r.error else "Not sent"
	end
end

-- The link event (see the header), rest its value after the envelope.
local function link(state: any, rest: string, cx: BlockCx)
	local dir, n, op, blocker, dependent = string.match(rest, "^([^\n]*)\n(%d+)\n(%a+)\n([^\n]+)\n([^\n]+)$")
	if not (dir and (op == "add" or op == "rm")) then
		return
	end
	local s = tonumber(n)
	if state.link and state.link.state == "busy" then
		cx:toast("info", "Nothing changed: another dependency change is on its way", "Try again once it's done")
		return
	end
	local function fail(why: string)
		state.link = { seq = s, op = op, state = "failed", error = why }
	end
	local d, view = rowIn(state, dependent)
	local b = rowIn(state, blocker)
	local paired = false
	for _, l in (if view and view.graph then view.graph.levels else {}) do
		for _, e in l.edges do
			for _, p in e.pairs do
				local pb = if type(p[1]) == "number" then (view.rows[p[1]] or {}).issue else p[1]
				paired = paired or (pb == blocker and (view.rows[p[2]] or {}).issue == dependent)
			end
		end
	end
	if dir ~= state.dir then
		fail("Nothing changed: that was for another project")
	elseif not d or (op == "add" and not b) then
		fail("Nothing changed: this project no longer lists that issue")
	elseif op == "add" and blocker == dependent then
		fail("Nothing changed: an issue can't block itself")
	elseif op == "add" and (d.closed or b.closed) then
		fail(`Nothing changed: {if d.closed then dependent else blocker} is closed`)
	elseif op == "add" and (d.acceptance or b.acceptance) then
		fail("Nothing changed: an acceptance criterion isn't work to link")
	elseif op == "rm" and not paired then
		fail("Nothing changed: that dependency is no longer shown here")
	else
		state.link = { seq = s, op = op, state = "busy" }
		local here = state.dir
		local ok, err = pcall(Base.roundhouse, { "issue", dependent, "blocked-by", op, blocker }, here, 30000, function(res: any)
			if res.status == 0 then
				state.link = { seq = s, op = op, state = "done" }
				cx:toast("success", if op == "add" then "Added the dependency" else "Removed the dependency",
					`{(b or {}).title or blocker} {if op == "add" then "blocks" else "no longer blocks"} {d.title or dependent}`)
			else
				state.link = { seq = s, op = op, state = "failed", error = Base.failureText(res, "roundhouse issue", 30000) }
				cx:toast("error", if op == "add" then "Couldn't add the dependency" else "Couldn't remove the dependency", state.link.error) -- seen with the dialog closed too
			end
			-- what the change touched, read again: both ends' details and, through a poll, the graph and the Queue
			for _, id in { blocker, dependent } do
				state.details[here .. "\n" .. id] = nil
			end
			Watcher.pollNow()
			if projectBlocks[cx] then
				Dashboard.wantDetail(state, cx, here)
				cx:render()
			end
		end)
		if not ok then
			fail(Base.errorLine(err))
		end
	end
	cx:render()
end

-- The publication event (see the header), rest its value after the envelope.
local PUB_FLAGS = { integration = "--integration", publish = "--publish", autoMerge = "--auto-merge", branch = "--branch" }
local function publication(state: any, rest: string, cx: BlockCx)
	local dir, id, n, digest, body = string.match(rest, "^([^\n]*)\n([^\n]+)\n(%d+)\n(%x+)\n(.*)$")
	if not (dir and id and n and digest and body) then
		return
	end
	local s = tonumber(n)
	if state.publication and state.publication.state == "busy" then
		cx:toast("info", "Nothing saved: another publication change is on its way", "Try again once it's done")
		return
	end
	local function fail(why: string)
		state.publication = { seq = s, id = id, state = "failed", error = why }
	end
	local ok, want = pcall(tern.json.decode, body)
	local argv = { "issue", id, "publication", "--rev", digest }
	local bad = not (ok and type(want) == "table")
	for k, v in (if bad then {} else want) do
		if not PUB_FLAGS[k] or type(v) ~= "string" or v == "" or string.find(v, "^%-") then
			bad = true
		else
			table.insert(argv, PUB_FLAGS[k])
			table.insert(argv, v)
		end
	end
	if dir ~= state.dir then
		fail("Nothing saved: that was for another project")
	elseif not rowIn(state, id) then
		fail("Nothing saved: this project no longer lists that issue")
	elseif bad or #argv == 5 then
		fail("Nothing saved: that change can't be read")
	else
		state.publication = { seq = s, id = id, state = "busy" }
		local here = state.dir
		local okRun, err = pcall(Base.roundhouse, argv, here, 30000, function(res: any)
			if res.status == 0 then
				state.publication = { seq = s, id = id, state = "done" }
				cx:toast("success", "Saved the publication", (rowIn(state, id) or {}).title or id)
			else
				state.publication = { seq = s, id = id, state = "failed", error = Base.failureText(res, "roundhouse issue", 30000) }
			end
			-- a parent's choices reach its children's plans: every detail of the project is read again, each shown as it
			-- was until its new answer comes
			for k, x in state.details do
				if string.sub(k, 1, #here + 1) == here .. "\n" then
					x.updated = false -- matches no row's updated: wantDetail reads it again
				end
			end
			Watcher.pollNow()
			if projectBlocks[cx] then
				Dashboard.wantDetail(state, cx, here)
				cx:render()
			end
		end)
		if not okRun then
			fail(Base.errorLine(err))
		end
	end
	cx:render()
end

-- ── Runs (tern/ui/project/run.luau) ────────────────────────────────────────────────────────────────────────────────
-- The session a Run's loop opens its tabs in: the project's as supervise names it (its kv name, else its folder).
local function sessionName(dir: string): string
	for _, p in Supervisor.entries() do
		if type(p) == "table" and p.path == dir and type(p.name) == "string" and Base.trim(p.name) ~= "" then
			return Base.trim(p.name)
		end
	end
	return Base.Names.folder(dir)
end

-- The model's runs for the block's project (runsOf's, src/tower/runs.ts), else nil.
local function runsIn(state: any): any
	local _, view = rowIn(state, nil)
	return view and view.runs
end

-- The run-start event (see the header), rest its value after the envelope.
local function runStart(state: any, rest: string, cx: BlockCx)
	local dir, id, n, body = string.match(rest, "^([^\n]*)\n([^\n]+)\n(%d+)\n(.*)$")
	if not (dir and id and n and body) then
		return
	end
	local s = tonumber(n)
	if state.runStart and state.runStart.state == "busy" then
		cx:toast("info", "Nothing started: another Run is on its way", "Try again once it started")
		return
	end
	local function fail(why: string)
		state.runStart = { seq = s, issue = id, state = "failed", error = why }
	end
	local ok, want = pcall(tern.json.decode, body)
	want = if ok and type(want) == "table" then want else {}
	local runs = runsIn(state)
	local offer = runs and runs.offers and runs.offers[id]
	local known = {}
	for _, m in (if runs and type(runs.models) == "table" then runs.models else {}) do
		known[m] = true
	end
	local workers = want.workers
	if dir ~= state.dir then
		fail("Nothing started: that was for another project")
	elseif not rowIn(state, id) then
		fail("Nothing started: this project no longer lists that issue")
	elseif not offer or offer.kind ~= want.kind then
		fail("Nothing started: that issue can't start a Run now")
	elseif (want.generator ~= nil and not known[want.generator]) or (want.evaluator ~= nil and not known[want.evaluator]) then
		fail("Nothing started: that model isn't one this project offers")
	elseif want.kind == "epic" and not (type(workers) == "number" and workers == math.floor(workers) and workers >= 1 and workers <= math.max(1, offer.open)) then
		fail("Nothing started: that worker count can't be used")
	else
		local argv = { "run", "--session", sessionName(state.dir), if want.kind == "epic" then "--epic" else "--issue", id }
		if want.kind == "epic" then
			table.insert(argv, "--workers")
			table.insert(argv, tostring(workers))
		end
		for _, role in { "generator", "evaluator" } do
			if want[role] ~= nil then
				table.insert(argv, `--{role}-model`)
				table.insert(argv, want[role])
			end
		end
		-- With a loop running the Run is handed to it and this exits; with none this process becomes the loop, scheduling
		-- off, and lives on (a tern.process.spawn child: this VM going away doesn't stop it). The Run showing in the
		-- model settles it (model, below); a refusal says why on stderr as it exits.
		state.runStart = { seq = s, issue = id, state = "busy" }
		local said, here = "", state.dir
		local started, child = pcall(tern.process.spawn, Base.roundhouseArgv(argv), { cwd = here, env = { PATH = Base.PATH },
			stderr = function(line: string)
				said = string.sub(said .. line .. "\n", -2000)
			end,
			exit = function(r: any)
				local st = state.runStart
				if st and st.seq == s and st.state == "busy" then
					if r.status == 0 then
						st.state = "done"
					else
						st.state, st.error = "failed", Dashboard.cut(Base.trim(said) ~= "" and Base.trim(said) or `roundhouse run exited {r.status}`, 500)
						cx:toast("error", "No Run started", st.error)
					end
				end
				Watcher.pollNow()
				if projectBlocks[cx] then
					cx:render()
				end
			end,
		})
		if not started then
			fail(Base.errorLine(child))
		end
		Watcher.pollNow()
	end
	cx:render()
end

-- The run-ctl event (see the header), rest its value after the envelope.
local RUN_OPS = { pause = { "--pause" }, resume = { "--resume" }, stop = { "--stop", "--confirm" } }
local function runCtl(state: any, rest: string, cx: BlockCx)
	local dir, id, n, rv, owner, op, arg = string.match(rest, "^([^\n]*)\n([^\n]+)\n(%d+)\n(%d+)\n([^\n]*)\n(%a+)\n?(%d*)$")
	if not (dir and id and n and rv and op) then
		return
	end
	local s = tonumber(n)
	if state.runCtl and state.runCtl.state == "busy" then
		cx:toast("info", "Nothing changed: another Run control is on its way", "Try again once it's done")
		return
	end
	local function fail(why: string)
		state.runCtl = { seq = s, run = id, op = op, state = "failed", error = why }
	end
	local runs = runsIn(state)
	local run = nil
	for _, r in (if runs then runs.active else {}) do
		run = if r.id == id then r else run
	end
	local workers = tonumber(arg)
	if dir ~= state.dir then
		fail("Nothing changed: that was for another project")
	elseif not run then
		fail("Nothing changed: that Run is no longer active")
	elseif tonumber(rv) ~= run.revision then
		fail("Nothing changed: the Run changed before your click. Check it and try again")
	elseif type(runs.owner) ~= "string" then
		fail("Nothing changed: the running loop predates Run controls. Restart it first")
	elseif owner ~= runs.owner then
		fail("Nothing changed: the loop running that Run restarted before your click. Check it and try again")
	elseif not RUN_OPS[op] and not (op == "workers" and run.kind == "epic" and workers and workers >= 1 and workers <= 64) then
		fail("Nothing changed: that control can't be used on this Run")
	else
		local argv = { "--run", id }
		for _, a in (if op == "workers" then { "--workers", tostring(workers) } else RUN_OPS[op]) do
			table.insert(argv, a)
		end
		for _, a in { "--revision", tostring(run.revision), "--owner", runs.owner } do
			table.insert(argv, a)
		end
		state.runCtl = { seq = s, run = id, op = op, state = "busy" }
		local okRun, err = pcall(Base.roundhouse, argv, state.dir, 15000, function(res: any)
			if res.status == 0 then
				state.runCtl = { seq = s, run = id, op = op, state = "done" }
			else
				state.runCtl = { seq = s, run = id, op = op, state = "failed", error = Base.failureText(res, "roundhouse --run", 15000) }
				cx:toast("error", "The Run didn't change", state.runCtl.error)
			end
			Watcher.pollNow()
			if projectBlocks[cx] then
				cx:render()
			end
		end)
		if not okRun then
			fail(Base.errorLine(err))
		end
	end
	cx:render()
end

-- The boost event (see the header), rest its JSON { dir, seq, mode, expect, plan, owner }: runs only the offer this block's model
-- carries now (its expect and plan), by Shell.boost, which checks the shell's too.
local function boost(state: any, rest: string, cx: BlockCx)
	local ok, body = pcall(tern.json.decode, rest)
	if not (ok and type(body) == "table" and type(body.seq) == "number") then
		return
	end
	local _, view = rowIn(state, nil)
	local offer = view and view.boost
	if body.dir ~= state.dir or not state.dir then
		Shell.boostFail(state.dir or "", body.seq, "No slots added: that was for another project")
	elseif not offer or offer.expect ~= body.expect or offer.plan ~= body.plan or offer.owner ~= body.owner then
		Shell.boostFail(state.dir, body.seq, "No slots added: the plan changed since you saw it. Check it and confirm again.")
	else
		Shell.boost(cx, state.dir, body)
	end
end

-- ── the settings view (pref) ────────────────────────────────────────────────────────────────────────────────────────
-- The block's settings page holder (settings.luau's Prefs) for the project it shows now; one for a project it no longer
-- shows (chosen, or retargeted by a changed checkout path) is dropped, and the new one reads when the view asks.
local function holder(state: any, cx: BlockCx): any
	local h = state.prefs
	if not h or h.page ~= (state.dir or "") then
		if h then
			h.closed = true
		end
		h = Config.Prefs.new(state.dir or "", function()
			if projectBlocks[cx] then
				cx:render()
			end
		end)
		state.prefs = h
	end
	return h
end

-- What the Restart row's loop control runs on: an open dashboard's state when there is one (its running table is the one
-- the dashboard shows busy, so a restart there and here can't run at once), else this block's own (ctl).
local function ctlState(state: any): any
	local _, dash = next(Base.blocks)
	if dash then
		return dash
	end
	state.ctl.data = Base.latest.data
	return state.ctl
end

-- The page as the model carries it, its Restart row running or failed as the control it stands for says.
local function settingsOf(state: any, cx: BlockCx): any
	local s = Config.Prefs.export(holder(state, cx))
	local c = ctlState(state)
	local failed = if state.dir then c.ctlFailed[state.dir] else nil
	for _, sec in (if s then s.sections else {}) do
		for _, r in sec.rows do
			if r.control.act == "restart" and state.dir then
				r.running = r.running or c.running[state.dir] ~= nil
				r.warning = r.warning or (if failed then Dashboard.cut(failed, 400) else nil)
			end
		end
	end
	return s
end

-- A settings request ("<JSON>": { op, id?, value?, drafts? }) on this project's page, checked against the page as the
-- model carries it (dashboard.luau's prefRefusal: the row, its control's kind and range) before it runs.
local function prefEvent(state: any, cx: BlockCx, rest: string)
	local ok, body = pcall(tern.json.decode, rest)
	if not (ok and type(body) == "table" and type(body.op) == "string") then
		return
	end
	local p = projectIn(Dashboard.read().shell, state.dir)
	if not (p and p.listed) then
		cx:toast("info", "That project is no longer listed")
		return
	end
	local req: any = { kind = "pref", op = body.op, page = state.dir }
	for _, f in { "id", "value", "rev" } do
		req[f] = if type(body[f]) == "string" then body[f] else nil
	end
	if type(body.drafts) == "table" then
		req.drafts = {}
		for k, x in body.drafts do
			if type(k) == "string" and type(x) == "string" then
				req.drafts[k] = x
			end
		end
	end
	local h = holder(state, cx)
	local why = if req.op == "read" then nil else Dashboard.prefRefusal({ settings = Config.Prefs.export(h) }, req)
	if why then
		cx:toast("info", why, "This pane shows what Roundhouse reads now")
		return
	end
	Shell.prefAction(h, ctlState(state), cx, req)
	cx:render()
end

tern.block.define("project", {
	init = function(cx, args, saved)
		seq += 1
		local s = if type(saved) == "table" then saved else {}
		local dir = if type(s.dir) == "string" then s.dir elseif args[1] == "open" and type(args[2]) == "string" then args[2] else nil
		local state: any = { mount = string.format("%d-%d-%06d", cx.pane, seq, math.random(0, 999999)), dir = dir, details = {}, labelNames = {}, rev = 0,
			keep = if type(s.keep) == "table" then s.keep else nil, ctl = { running = {}, ctlFailed = {}, starts = {} } }
		state.holder = function()
			return holder(state, cx)
		end
		if dir and type(s.sel) == "string" then
			state.want = { dir = dir, issue = s.sel }
		end
		if dir and not saved and (args[3] == "issue" or args[3] == "need" or args[3] == "settings") and type(args[4]) == "string" then
			Dashboard.projectGo(state, args[3], args[4])
		end
		if dir and state.keep and state.keep.view == "settings" then
			Config.Prefs.read(state.holder()) -- a reload brings the view back: its page too
		end
		projectBlocks[cx] = state
		publishViews()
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
	-- issues (dashboard.luau's issuesPart on this block's store: the Issues and Queue tabs, with link: the Graph's last
	-- dependency change, { seq, op, state, error }, see link), needs (its needsPart: the
	-- Needs you tab), dojo ({ agents: its conversations, send: the last Discuss Send's { seq, issue, pane, state, error } }),
	-- choose (the listed projects, while its own isn't), keep, go (the one-shot: see above) }
	model = function(state, cx)
		local r = Dashboard.read()
		local p = projectIn(r.shell, state.dir)
		local m: any = { v = PROTOCOL, state = r.state, age = if r.state == "stale" then Dashboard.ago(r.age) else nil, error = Dashboard.cut(r.error, 500), dir = state.dir,
			shown = if state.dir then Base.homeText(state.dir) else nil,
			project = if p then { dir = p.dir, name = p.name, path = p.path, detail = p.detail, tone = p.tone, badge = p.badge, meter = p.meter, sessions = p.sessions, listed = p.listed } else nil,
			issues = Dashboard.issuesPart(state, r.shell, state.dir), needs = if p then Dashboard.needsPart(p.dir) else nil, choose = if r.shell and not p then listed(r.shell) else nil,
			dojo = if p then { agents = agentsOf(p.dir), send = if state.discuss then { seq = state.discuss.seq, issue = state.discuss.issue, pane = state.discuss.pane,
				state = state.discuss.state, error = state.discuss.error } else nil } else nil,
			settings = settingsOf(state, cx) }
		if m.issues and state.link then
			m.issues.link = { seq = state.link.seq, op = state.link.op, state = state.link.state, error = state.link.error }
		end
		if m.issues and state.publication then
			m.issues.publication = { seq = state.publication.seq, id = state.publication.id, state = state.publication.state, error = state.publication.error }
		end
		-- a Run start settles once its Run is listed (with no loop, the process that started it stays on as the loop)
		local st, view = state.runStart, m.issues and m.issues.view
		for _, x in (if st and st.state == "busy" and view and view.runs then view.runs.active else {}) do
			if x.issue == st.issue then
				st.state = "done"
			end
		end
		if m.issues and st then
			m.issues.runStart = { seq = st.seq, issue = st.issue, state = st.state, error = st.error }
		end
		if m.issues and state.runCtl then
			m.issues.runCtl = { seq = state.runCtl.seq, run = state.runCtl.run, op = state.runCtl.op, state = state.runCtl.state, error = state.runCtl.error }
		end
		if m.issues and state.dir then
			m.issues.boosted = Shell.boostWord(state.dir)
		end
		local text = tern.json.encode(m)
		if text ~= state.sent then
			state.sent = text
			state.rev += 1
		end
		m.mount, m.rev, m.keep, m.go = state.mount, state.rev, state.keep, state.go
		return m
	end,
	event = function(state, ev, cx)
		local v = if type(ev.value) == "string" then ev.value else ""
		local mount, dir, rev, rest = string.match(v, "^([^\n]*)\n([^\n]*)\n(%d*)\n(.*)$")
		local name = ev.ev
		local write = WRITES[name]
		if name == "pref" then
			local ok, body = pcall(tern.json.decode, rest)
			write = not (ok and type(body) == "table" and body.op == "read")
		end
		if not (mount and dir and rev and rest) or not (name == "keep" or name == "followed" or name == "choose" or name == "need" or name == "link" or name == "publication" or name == "run-start" or name == "run-ctl" or name == "boost" or name == "pref" or DISCUSS[name] or Dashboard.ISSUE_EVENTS[name]) then
			return
		end
		local why, sub = refusal(state, mount, dir, rev, write)
		if why then
			cx:toast("info", why, sub)
			if mount == state.mount and (name == "comment" or name == "reply") then
				Dashboard.refusePost(state, rest, `Not posted: {if dir ~= (state.dir or "") then "that was for another project" else "the issues changed before it was sent"}`)
				cx:render()
			elseif mount == state.mount and name == "discuss" and not (state.discuss and state.discuss.state == "busy") then
				local id, s = string.match(rest, "^[^\n]*\n([^\n]*)\n(%d+)\n")
				state.discuss = { seq = tonumber(s), issue = id, state = "failed", error = "Nothing sent: that was for another project" }
				cx:render()
			elseif mount == state.mount and name == "link" and not (state.link and state.link.state == "busy") then
				local s, op = string.match(rest, "^[^\n]*\n(%d+)\n(%a+)\n")
				state.link = { seq = tonumber(s), op = op, state = "failed", error = if dir ~= (state.dir or "") then "Nothing changed: that was for another project"
					else "Nothing changed: the graph changed before your click. Check it and confirm again" }
				cx:render()
			elseif mount == state.mount and name == "publication" and not (state.publication and state.publication.state == "busy") then
				local id, s = string.match(rest, "^[^\n]*\n([^\n]*)\n(%d+)\n")
				state.publication = { seq = tonumber(s), id = id, state = "failed", error = if dir ~= (state.dir or "") then "Nothing saved: that was for another project"
					else "Nothing saved: the issues changed before your click. Check and save again" }
				cx:render()
			elseif mount == state.mount and name == "boost" then
				local okB, body = pcall(tern.json.decode, rest)
				if okB and type(body) == "table" and type(body.seq) == "number" and state.dir then
					Shell.boostFail(state.dir, body.seq, if dir ~= (state.dir or "") then "No slots added: that was for another project"
						else "No slots added: the plan changed since you saw it. Check it and confirm again.")
				end
			elseif mount == state.mount and (name == "run-start" or name == "run-ctl") then
				local id, s = string.match(rest, "^[^\n]*\n([^\n]*)\n(%d+)\n")
				local why2 = if dir ~= (state.dir or "") then "Nothing done: that was for another project" else "Nothing done: the issues changed before your click. Check and try again"
				if name == "run-start" and not (state.runStart and state.runStart.state == "busy") then
					state.runStart = { seq = tonumber(s), issue = id, state = "failed", error = why2 }
				elseif name == "run-ctl" and not (state.runCtl and state.runCtl.state == "busy") then
					state.runCtl = { seq = tonumber(s), run = id, op = string.match(rest, "\n(%a+)\n?%d*$"), state = "failed", error = why2 }
				end
				cx:render()
			end
			return
		end
		if name == "followed" then
			if state.go and tostring(state.go.seq) == rest then
				state.go.followed = true -- a remounted UI starts from what it kept, not this go again
			end
		elseif name == "keep" then
			local ok, body = pcall(tern.json.decode, rest)
			if #rest <= Dashboard.KEEP_READ and ok and type(body) == "table" then
				state.keep = body
				cx:save()
			end
		elseif name == "choose" then
			if projectIn(Base.latest.data and Base.latest.data.shell, rest) then
				state.dir, state.want, state.keep, state.go = rest, nil, nil, nil
				publishViews()
				cx:save()
			else
				cx:toast("info", "That project is no longer listed")
			end
		elseif name == "pref" then
			prefEvent(state, cx, rest)
		elseif name == "need" then
			if state.dir then
				Dashboard.projectNeed(cx, state.dir, rest)
			end
		elseif name == "discuss" then
			discuss(state, rest, cx)
		elseif name == "link" then
			link(state, rest, cx)
		elseif name == "publication" then
			publication(state, rest, cx)
		elseif name == "run-start" then
			runStart(state, rest, cx)
		elseif name == "run-ctl" then
			runCtl(state, rest, cx)
		elseif name == "boost" then
			boost(state, rest, cx)
		elseif name == "discuss-cancel" then
			local id, n = string.match(rest, "^[^\n]*\n([^\n]*)\n(%d+)$")
			local d = state.discuss
			if d and d.state == "busy" and d.issue == id and d.seq == tonumber(n) then
				pending(d.id, nil)
				d.state, d.cancelled = "failed", true
				d.error = "Cancelled: withdrawn, unless Tern's window had already sent it (it says so if it did)"
			end
		elseif name == "copy-ref" or name == "dojo" then
			local d, id = string.match(rest, "^([^\n]*)\n?(.*)$")
			local r, view = rowIn(state, id)
			if d ~= state.dir then
				cx:toast("info", "Nothing done: that was for another project")
			elseif name == "dojo" then
				cx:open(`roundhouse://dojo/{Base.esc(d)}`)
			elseif not r then
				cx:toast("info", "That issue is no longer listed here")
			else
				local ref = if view and type(view.kata) == "string" and view.kata ~= "" then `{view.kata}#{id}` else id
				local copied, err = pcall(cx.copy, cx, ref)
				if copied then
					cx:toast("success", `Copied {ref}`)
				else
					cx:toast("error", "Can't copy the reference", tostring(err))
				end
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
	unmount = function(state, cx)
		if state.discuss and state.discuss.state == "busy" then
			pending(state.discuss.id, nil)
		end
		if state.prefs then
			state.prefs.closed = true -- a read or write still running draws nothing
		end
		projectBlocks[cx] = nil
		publishViews()
	end,
})

return {}
