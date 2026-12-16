--!strict
-- Sends and controls: sending a reply, answer or proposal decision, a loop's controls and the all-actions, the agents
-- Unblock and Plan open and the OS's opener. They act on a block's state (data, drafts, sending, failed, hidden, running,
-- ctlFailed, all, starts) and on the row `state.sel` names (target); shell.luau and dashboard.luau drive them.
local Base = require("./base")
local Supervisor = require("./supervisor")
local Watcher = require("./watcher")
local Start = require("./start")
local Selection: any = {}
local PATH = Base.PATH
local trim = Base.trim
local failureText = Base.failureText
local errorLine = Base.errorLine
local roundhouse = Base.roundhouse
local blocks = Base.blocks
local kept = Base.kept
local setEntry = Supervisor.setEntry
local keepRunning = Supervisor.keepRunning
local section = Watcher.section
local choice = Watcher.choice
local slotsOf = Start.slotsOf

-- A reply, answer or decision went out (sent, below): its row hides until a poll started after it answers.
local sent: (state: any, key: string) -> ()

-- Why the answer to session t (row key) can't be sent now, else nil: only a live omp question takes one, and only the one
-- its draft was started on (state.askAt), never another that replaced it meanwhile.
local function answerOff(state: any, key: string, t: any): string?
	local i = t.input
	if type(i) ~= "table" or i.kind ~= "ask" then
		return "Its agent isn't asking a question now"
	end
	local bound = state.askAt[key]
	if bound and bound ~= i.ask then
		return "Its agent asks something else now: clear the draft to answer that"
	end
	return nil
end

-- `roundhouse answer <run> --ask <ask> -m <text>` in dir: the one command an answer to a live omp question goes by (the
-- CLI checks again that the run still asks that question, and its omp delivers it without interrupting anything).
local function answerRun(a: any, done: (any) -> ())
	roundhouse({ "answer", a.run, "--ask", a.ask, "-m", a.text }, a.dir, 20000, done)
end

-- key: "run <run id>", the session's row id.
local function answerSend(state: any, cx: BlockCx, key: string)
	local t = state.data and state.data.targets[key]
	local text = trim(state.drafts[key] or "")
	if not t or type(t.dir) ~= "string" or text == "" or state.sending[key] or answerOff(state, key, t) then
		return
	end
	state.sending[key], state.failed[key] = true, nil
	answerRun({ dir = t.dir, run = t.input.run, ask = t.input.ask, text = text }, function(r)
		state.sending[key] = nil
		Watcher.pollNow()
		if r.status == 0 then
			state.drafts[key], state.askAt[key] = nil, nil
			sent(state, key)
		else
			state.failed[key] = failureText(r, "roundhouse answer", 20000)
		end
		if state.after then
			state.after() -- the Needs you inbox's own state: its outcome is drawn at once (shell.luau)
		end
		if blocks[cx] then
			cx:render()
		end
	end)
end

-- A palette answer (tern/window/main.luau's Answer waiting agent…, value: JSON { dir, run, ask, issue, text }): the same command,
-- its outcome toasted on this block. Nothing else of the block changes.
function Selection.answerLive(cx: BlockCx, value: string)
	local ok, a = pcall(tern.json.decode, value)
	if not ok or type(a) ~= "table" or type(a.dir) ~= "string" or type(a.run) ~= "string" or type(a.ask) ~= "string" or type(a.issue) ~= "string" or type(a.text) ~= "string" or trim(a.text) == "" then
		return
	end
	local function told(r: any)
		Watcher.pollNow()
		if not blocks[cx] then
			return
		elseif r.status == 0 then
			cx:toast("success", `Answered {a.issue}'s agent`)
		else
			cx:toast("error", `{a.issue}'s agent didn't get the answer`, failureText(r, "roundhouse answer", 20000))
		end
	end
	local ran, err = pcall(answerRun, { dir = a.dir, run = a.run, ask = a.ask, text = trim(a.text) }, told)
	if not ran then
		cx:toast("error", `{a.issue}'s agent didn't get the answer`, tostring(err))
	end
end

-- What a reply to the issue waiting on you sends: the draft (a structured question's Something else… answer too), else
-- the answer of the option picked in its `questions` (state.picks), else "".
local function replyText(state: any, t: any, key: string): string
	local d = state.drafts[key] or ""
	if trim(d) ~= "" then
		return d
	end
	local o = t and t.ask and state.picks[key] and t.ask.options[state.picks[key]]
	return if o then o.answer else ""
end

-- key: "ask <repo dir>#<issue id>", the waiting row's id (its reply is replyText's), or a session's "run <run id>" (answerSend).
local function send(state: any, cx: BlockCx, key: string)
	if string.sub(key, 1, 4) == "run " then
		return answerSend(state, cx, key)
	end
	local dir, id = string.match(key, "^ask (.*)#([^#]+)$")
	-- a proposal's row has no reply to send (its Approve and Reject are decide's), unless an issue also asks something
	local at = state.data and state.data.targets[key]
	if at and at.proposal and not at.question then
		return
	end
	local text = replyText(state, at, key)
	if not dir or not id or not state.data or trim(text) == "" or state.sending[key] then
		return
	end
	state.sending[key], state.failed[key] = true, nil
	roundhouse({ "reply", id, "-m", text }, dir, 30000, function(r)
		state.sending[key] = nil
		Watcher.pollNow()
		if r.status == 0 then
			state.drafts[key], state.picks[key] = nil, nil
			sent(state, key)
		else
			state.failed[key] = failureText(r, "roundhouse reply", 30000)
		end
		if state.after then
			state.after()
		end
		if blocks[cx] then
			cx:render()
		end
	end)
end

-- Approve (reject false) or Reject (the draft is the reason) of the proposed change an issue waits on, `roundhouse approve`
-- in its repo, naming the patch that is shown (--patch <sha256>: a proposal replaced since is refused by the command, the
-- item and the draft kept). Approve of a proposal with no patch text does nothing. An error shows under the item and keeps
-- it (and the draft); a success toasts the command's message and hides the item as a sent reply does. key: the waiting row's id.
local function decide(state: any, cx: BlockCx, key: string, reject: boolean)
	local dir, id = string.match(key, "^ask (.*)#([^#]+)$")
	local reason = trim(state.drafts[key] or "")
	local proposal = state.data and state.data.targets[key] and state.data.targets[key].proposal
	if not dir or not id or not proposal or state.sending[key] or (reject and reason == "") or (not reject and not proposal.digest) then
		return
	end
	state.sending[key], state.failed[key] = true, nil
	local args = if reject then { "approve", id, "--reject", "-m", reason } else { "approve", id }
	if proposal.digest then
		table.insert(args, "--patch")
		table.insert(args, proposal.digest)
	end
	roundhouse(args, dir, 60000, function(r)
		state.sending[key] = nil
		Watcher.pollNow()
		if r.status == 0 then
			state.drafts[key] = nil
			sent(state, key)
			if blocks[cx] and trim(r.stdout) ~= "" then
				cx:toast("success", trim(r.stdout))
			end
		else
			state.failed[key] = if not r.timed_out and r.stderr == "" and r.stdout ~= "" then trim(r.stdout) else failureText(r, "roundhouse approve", 60000)
		end
		if state.after then
			state.after()
		end
		if blocks[cx] then
			cx:render()
		end
	end)
end

-- Opens a file or folder with the OS's own opener (cx:open takes a file and shows an error for a folder: the opener shows a
-- folder in its file manager); a failure toasts why under title. Every opener is an argv, no shell: cmd's start would
-- re-parse &, |, ^ and %VAR% in the path. explorer exits 1 even when it opened the path, so on Windows only a failed
-- spawn is a failure.
local function opener(cx: BlockCx, path: string, title: string)
	local os = tern.runtime.os
	local argv = if os == "macos" then { "open", path } elseif os == "windows" then { "explorer", path } else { "xdg-open", path }
	local ok, err = pcall(tern.process.run, argv, { env = { PATH = PATH }, timeout_ms = 15000 }, function(r: any)
		if r.status ~= 0 and os ~= "windows" then
			cx:toast("error", title, failureText(r, argv[1], 15000))
		end
	end)
	if not ok then
		cx:toast("error", title, tostring(err))
	end
end

-- Open stored proposal: the file that holds a cut preview's whole patch, with the OS's opener.
local function openPatch(state: any, cx: BlockCx, key: string)
	local proposal = state.data and state.data.targets[key] and state.data.targets[key].proposal
	if proposal and proposal.path then
		opener(cx, proposal.path, "Can't open the stored proposal")
	end
end

-- Runs a control of the loop in dir (one of towerView's controls, or one of Stop's choices: the dashboard asks first);
-- one at a time per loop. Restart, once its `--stop --now` detached the loop, keeps the project running with that loop's
-- slots (keepRunning): the supervisor waits for it to go, then starts the next, which adopts its running
-- sessions. fromAll: one project's part of an all-action, whose failure the head lists too, by project.
local function control(state: any, cx: BlockCx, dir: string, act: string, fromAll: boolean?)
	local c = choice(section(state, dir), act)
	if not c or state.running[dir] then
		return
	end
	state.running[dir], state.ctlFailed[dir] = act, nil
	roundhouse(c.args, dir, 15000, function(r)
		state.running[dir] = nil
		if r.status == 0 then
			if act == "stop" or act == "stop-now" then
				kept[dir] = kept[dir] or false
				setEntry(dir, { run = false }) -- asked to stop: not started again
			elseif act == "restart" and c.restart then
				keepRunning(dir, c.restart.slots, c.restart.pid)
			end
		else
			state.ctlFailed[dir] = failureText(r, `roundhouse {table.concat(c.args, " ")}`, 15000)
			if fromAll and state.all then
				state.all.failed[dir] = state.ctlFailed[dir]
			end
		end
		Watcher.shellBeat() -- the models carry what runs and why it failed: every block draws it again
		Watcher.pollNow()
	end)
end

-- The head's all-actions (towerView's all, act one of start, restart, update, or a Stop all choice, stop or stop-now,
-- which arrives already chosen): Start all keeps each stopped project running at its kept slots; Restart all and the
-- update notice's Restart run each listed loop's Restart; a Stop all choice runs that Stop on each loop it lists. Each
-- project gets its own action, so one that fails leaves the others acted on; state.all lists the failures by project
-- until the next all-action.
function Selection.allAction(state: any, cx: BlockCx, act: string)
	local all = state.data and state.data.all
	if not all then
		return
	end
	local a = if act == "update" then all.update elseif act == "stop" or act == "stop-now" then all.stop else all[act]
	if not a then
		return
	end
	local dirs = a.dirs
	if a.confirm then
		dirs = {}
		for _, x in a.confirm.choices do
			if x.act == act then
				dirs = x.dirs
			end
		end
	end
	state.all = { label = a.label, failed = {} }
	for _, dir in dirs do
		if act == "start" then
			local ok, why = pcall(keepRunning, dir, slotsOf(dir))
			state.starts[dir] = nil
			if not ok then
				state.all.failed[dir] = errorLine(why)
			end
		else
			control(state, cx, dir, if act == "update" then "restart" else act, true)
		end
	end
	Watcher.pollNow()
	Watcher.shellBeat()
end

-- What the row actions act on: towerView's target for the selection (state.sel).
local function target(state: any): any
	return state.sel and state.data and state.data.targets[state.sel]
end

-- A sent reply, answer or decision's row hides until a poll started after it answers.
sent = function(state: any, key: string)
	state.hidden[key] = Base.gen
end

-- Unblock with agent ("unblock"; "unblock-all" = Walk me through all N): `roundhouse unblock <id>` (or `--all`) in the
-- question's project opens an omp tab that walks you through it (src/issues/unblock.js); only on a question there is to reply
-- to (towerView's target `unblock`: that project's count of them). Plan with agent ("plan"): `roundhouse plan <id>` in a
-- tracker ticket's mirror's project (towerView's target `plan`) opens an omp tab that plans it into issues (src/issues/plan.js).
-- Either prints { block }: the block then shows that tab, and a failure says why.
local function agent(state: any, cx: BlockCx, kind: string): boolean
	local t = target(state)
	if not (t and (if kind == "plan" then t.plan else t.unblock)) then
		return false
	end
	local all = kind == "unblock-all"
	local args = if kind == "plan" then { "plan", t.id } else { "unblock", if all then "--all" else t.id }
	local what = if all then `{t.unblock} issues waiting on you` else t.id
	local ok, err = pcall(roundhouse, args, t.dir, 30000, function(r: any)
		local okJson, v = pcall(tern.json.decode, r.stdout or "")
		if r.status == 0 and okJson and type(v) == "table" and v.block ~= nil then
			cx:open(`roundhouse://focus/{v.block}`)
			cx:toast("success", `Opened an agent for {what}`)
		else
			cx:toast("error", `Can't open an agent for {what}`, failureText(r, "roundhouse " .. args[1], 30000))
		end
	end)
	if not ok then
		cx:toast("error", `Can't open an agent for {what}`, tostring(err))
	end
	return true
end

Selection.send = send
Selection.decide = decide
Selection.opener = opener
Selection.openPatch = openPatch
Selection.control = control
Selection.agent = agent
return Selection
