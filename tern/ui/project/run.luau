--!strict
-- The inspector's Runs, from the model's issues.view.runs (src/tower/runs.js): beside Discuss, Run issue… or Run epic… on
-- what may start one (its dialog: scope and counts, outside blockers, the epic's workers, each role's model, the
-- Publication summary whose Edit returns here with the choices kept), else Run on an active Run (Manual Run: its state,
-- workers, models, Pause or Resume, Stop Run… with what a stop does); under the status line the Run's progress; in History
-- its ended Runs. It sends data the host half checks again (tern/host/project.luau): run-start "<dir>\n<id>\n<seq>\n<JSON>"
-- and run-ctl "<dir>\n<run>\n<seq>\n<revision>\n<owner>\n<op>\n<workers>"; its word (issues.runStart, runCtl) closes the dialog
-- on done, else keeps it with the reason. Run's dialog (and Stop's confirmation) is bound to the Run it opened on: its id,
-- revision, loop owner and worker count. A Run replaced, changed or under a restarted loop since leaves the dialog saying
-- so with every control off: it never acts on, nor overwrites, what the person didn't review. A reload keeps the open
-- dialog, its binding and its choices (R.saved), one whose word is on its way excepted: a reload never sends it again. A
-- dialog left hidden behind an editor the reload closed or that no longer hands back (its done is gone with the old
-- instance) comes back once that editor is gone.
local kit = tern.kit
local json = require("json")
local Publication = require("publication")

local R = {}
local m: any = {}
local dlg: any = nil -- { kind (start, manage, stop), dir, id, title, back, workers, gen, eval, err, hidden; manage and stop: run, rev, owner, base (its workers) }
local wait: any = nil -- { seq, rev, kind (runStart, runCtl) }
local at, seq, refocus = "", 0, nil
local pubs: { [string]: any } = {}

-- After a render: a dialog its word closed hands focus back to what opened it.
function R.after(ui: PaneUI)
	if refocus then
		ui.focus(refocus)
		refocus = nil
	end
end

function R.count(id: string): number
	return #((m.runs and m.runs.history and m.runs.history[id]) or {})
end

local function runOf(id: string): any
	for _, r in (if m.runs then m.runs.active else {}) do
		if r.issue == id then
			return r
		end
	end
	return nil
end

function R.saved(): any
	local d = dlg
	return if d and not wait then { kind = d.kind, dir = d.dir, id = d.id, title = d.title, back = d.back, workers = d.workers, gen = d.gen, eval = d.eval, hidden = d.hidden,
		run = d.run, rev = d.rev, owner = d.owner, base = d.base } else nil
end

function R.restore(t: any)
	local function str(v: any): string?
		return if type(v) == "string" then v else nil
	end
	local function int(v: any, min: number): boolean
		return type(v) == "number" and v >= min and v == math.floor(v)
	end
	-- a manage or stop dialog without the Run it was reviewed on is dropped: it never binds to whatever runs now
	if type(t) == "table" and (t.kind == "start" or t.kind == "manage" or t.kind == "stop") and str(t.dir) and str(t.id) and str(t.title) and int(t.workers, 1)
		and (t.kind == "start" or (str(t.run) and int(t.rev, 0) and int(t.base, 1))) then
		dlg = { kind = t.kind, dir = t.dir, id = t.id, title = t.title, back = str(t.back), workers = t.workers, gen = str(t.gen), eval = str(t.eval), hidden = t.hidden == true }
		if t.kind ~= "start" then
			dlg.run, dlg.rev, dlg.owner, dlg.base = t.run, t.rev, str(t.owner), t.base
		end
	end
end

-- The model's word on what this pane sent, by seq; a newer model without one: refused before it ran.
function R.model(dir: string, issues: any, rev: number, send: any, render: any)
	m = { dir = dir, runs = issues.view and issues.view.runs, runStart = issues.runStart, runCtl = issues.runCtl, rev = rev, send = send, render = render }
	local w = wait and m[wait.kind]
	if not wait then
		return
	elseif w and w.seq == wait.seq then
		if w.state == "done" then
			wait, refocus, dlg = nil, dlg and dlg.back, nil
		elseif w.state ~= "busy" then
			wait = nil
			if dlg then
				dlg.err = w.error or "Not done"
			end
		end
	elseif wait.rev ~= rev then
		wait = nil
		if dlg then
			dlg.err = "Nothing done: the issues changed before it was sent. Check and try again"
		end
	end
end

local function line(parent: any, r: any)
	local l = kit.el(parent, "run", "div", { class = "rhq-run", role = "status" })
	local p = r.progress
	if p and p.total > 1 then
		local bar = kit.el(l, "bar", "span", { class = "rhq-run-bar", role = "img", ["aria-label"] = `{p.closed} of {p.total} closed` })
		for i = 1, 10 do
			kit.el(bar, i, "i", { ["data-done"] = i <= math.floor(p.closed / p.total * 10 + 0.5) })
		end
	end
	kit.el(l, "t", "span", { text = `Manual Run · {r.label} · {r.busy}/{r.workers} worker{if r.workers == 1 then "" else "s"} busy` })
	if r.note ~= "" then
		kit.el(l, "note", "span", { class = "rhq-quiet", text = r.note })
	end
end

-- Beside Discuss. s: { dir, id, title, pub (the detail's publication, or nil) }.
function R.button(nav: any, s: any)
	pubs[s.id] = s.pub
	local r, o = runOf(s.id), m.runs and m.runs.offers and m.runs.offers[s.id]
	if not (r or o) or m.dir ~= s.dir then
		return
	end
	-- primary until a dialog opens: its own action is then the one primary
	kit.button(nav, "run", { class = if r then "rhd-button rhq-run-b" else "rhd-button", ["data-variant"] = if r or dlg then nil else "primary", ["aria-haspopup"] = "dialog",
		title = if r then `Manage the Manual Run of {s.title}` else `Run {s.title} with workers of its own`, on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				dlg = { kind = if r then "manage" else "start", dir = s.dir, id = s.id, title = s.title, back = ev.key, workers = if r then r.workers else 1 }
				if r then
					dlg.run, dlg.rev, dlg.owner, dlg.base = r.id, r.revision, m.runs.owner, r.workers
				end
				m.render(ui)
				ui.focus(at)
			end,
		} }, if r then "chev" else nil, if r then "Run" else (if o.kind == "epic" then "Run epic…" else "Run issue…"))
end

function R.line(head: any, id: string)
	local r = runOf(id)
	if r then
		line(head, r)
	end
end

function R.history(pane: any, id: string)
	local h = m.runs and m.runs.history and m.runs.history[id]
	for i, x in h or {} do
		kit.el(pane, `run{i}`, "div", { class = "rhq-pub rhq-run-hist", title = x.reason, text = x.text })
	end
end

local function stepper(parent: any, d: any, max: number)
	local row = kit.el(parent, "workers", "div", { class = "rhp-field" })
	kit.el(row, "name", "span", { class = "rhp-field-name", text = "Parallel workers" })
	local st = kit.el(row, "step", "div", { class = "rhq-step", role = "group", ["aria-label"] = "Parallel workers" })
	for _, b in { { "less", "−", -1, "Fewer workers" }, { "n" }, { "more", "+", 1, "More workers" } } do
		if b[1] == "n" then
			kit.el(st, "n", "span", { class = "rhq-step-n", text = tostring(d.workers) })
		else
			local to = d.workers + b[3]
			kit.button(st, b[1], { class = "rhd-button", ["aria-label"] = b[4], disabled = wait ~= nil or to < 1 or to > max, on = {
				click = function(ui: PaneUI, _ev: PaneEvent)
					d.workers, d.err = to, nil
					m.render(ui)
				end,
			} }, nil, b[2])
		end
	end
end

-- value: what follows "<dir>\n<id>\n<seq>\n".
local function send(ui: PaneUI, key: string, ev: string, id: string, value: string, kind: string)
	seq += 1
	wait = { seq = seq, rev = m.rev, kind = kind }
	m.send(ui, key, ev, `{dlg.dir}\n{id}\n{seq}\n{value}`)
	m.render(ui)
end

-- The open dialog over the block (main.luau draws it last). c: { dir (the block's project: another's closes it) }.
function R.dialog(box: any, c: any)
	local d = dlg
	if d and d.hidden and not Publication.isOpen() then
		d.hidden, d.heal = false, true -- its editor went without handing back (a reload): back to the dialog, nothing sent
	end
	if not d or d.hidden then
		return
	elseif d.dir ~= c.dir then
		dlg = nil
		return
	end
	local r, o = runOf(d.id), m.runs and m.runs.offers and m.runs.offers[d.id]
	if d.kind ~= "start" and not r then
		dlg = nil -- the Run ended meanwhile: its History has it
		return
	end
	local busy = wait ~= nil
	-- what it was opened on is gone: say so, act on nothing (one on its way is this pane's own, its word settles it)
	local stale = if d.kind == "start" or busy then nil
		elseif r.id ~= d.run then "This Run was replaced by another since you opened it. Nothing was sent: close this and review the new one"
		elseif m.runs.owner ~= d.owner then "The loop running this Run restarted since you opened it. Nothing was sent: close this and review it again"
		elseif r.revision ~= d.rev then "This Run changed since you opened it. Nothing was sent: close this and review it again"
		else nil
	local function close(ui: PaneUI)
		if not busy then
			dlg = nil
			m.render(ui)
			ui.focus(d.back)
		end
	end
	local epic = (r and r.kind or o and o.kind) == "epic"
	local name = if d.kind == "stop" then "Stop this Run?" elseif d.kind == "manage" then "Manual Run" elseif epic then "Run epic" else "Run issue"
	local veil = kit.el(box, "runveil", "div", { class = "rhp-veil" })
	local dl = kit.el(veil, "run", "div", { class = "rhp-dialog rhq-dialog", role = "dialog", ["aria-modal"] = "true", ["aria-label"] = name, tabindex = "-1",
		keys = { escape = "cancel" }, on = {
			shortcut = function(ui: PaneUI, _ev: PaneEvent)
				close(ui)
			end,
		} })
	at = dl.key
	if d.heal then
		d.heal, refocus = nil, `{at}/publication/h/edit`
	end
	kit.el(dl, "title", "h2", { class = "rhp-dialog-title", text = name })
	local go, label, why = nil, "", stale
	if stale then
		kit.el(dl, "what", "div", { class = "rhq-pub-what", text = d.title })
		label = if d.kind == "stop" then "Stop Run" else "Done"
	elseif d.kind == "stop" then
		kit.el(dl, "what", "p", { class = "rhq-text", text = `Stop unfinished work in {d.title}. {r.stop}` })
		label = if busy then "Stopping…" else "Stop Run"
		go = function(ui: PaneUI, key: string)
			send(ui, key, "run-ctl", d.run, `{d.rev}\n{d.owner or ""}\nstop\n`, "runCtl")
		end
	elseif d.kind == "manage" then
		kit.el(dl, "what", "div", { class = "rhq-pub-what", text = d.title })
		line(dl, r)
		if epic then
			stepper(dl, d, 64)
		end
		local ms = kit.el(dl, "models", "div", { class = "rhq-quiet" })
		kit.el(ms, "gen", "div", { text = `Implementation · {r.models.generator or "Project routing"}` })
		kit.el(ms, "eval", "div", { text = `Review · {r.models.evaluator or "Project routing"}` })
		local row = kit.el(dl, "ctl", "div", { class = "rhq-run-ctl" })
		kit.button(row, "pause", { class = "rhd-button", disabled = busy, on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				send(ui, ev.key, "run-ctl", d.run, `{d.rev}\n{d.owner or ""}\n{if r.state == "paused" then "resume" else "pause"}\n`, "runCtl")
			end,
		} }, nil, if r.state == "paused" then "Resume" else "Pause")
		kit.button(row, "stop", { class = "rhq-link rhq-run-stop", disabled = busy, ["aria-haspopup"] = "dialog", on = {
			click = function(ui: PaneUI, _ev: PaneEvent)
				d.kind, d.err = "stop", nil
				m.render(ui)
				ui.focus(at)
			end,
		} }, nil, "Stop Run…")
		label = "Done"
		go = function(ui: PaneUI, key: string)
			if d.workers == d.base then
				close(ui) -- nothing changed here: never write back what another pane set
			else
				send(ui, key, "run-ctl", d.run, `{d.rev}\n{d.owner or ""}\nworkers\n{d.workers}`, "runCtl")
			end
		end
	else
		kit.el(dl, "what", "div", { class = "rhq-pub-what", text = d.title })
		if not o then
			why = "This issue can't start a Run now"
		elseif epic then
			kit.el(dl, "counts", "div", { class = "rhq-quiet", text = `{o.open} open · {o.ready} ready now · {o.waiting} waiting or in flight` })
			stepper(dl, d, math.max(1, o.open))
		end
		local fields = kit.el(dl, "models", "div", { class = "rhp-fields" })
		for _, f in { { "gen", "Implementation model" }, { "eval", "Review model" } } do
			local opts = { { id = "", label = "Project routing" } }
			for _, x in (if m.runs then m.runs.models else {}) do
				table.insert(opts, { id = x, label = x })
			end
			local row = kit.el(fields, f[1], "div", { class = "rhp-field" })
			kit.el(row, "name", "span", { class = "rhp-field-name", text = f[2] })
			kit.select(row, "pick", { class = "rhp-select", ["aria-label"] = f[2], disabled = busy }, opts, d[f[1]] or "", function(ui: PaneUI, v: string)
				d[f[1]] = if v == "" then nil else v
				m.render(ui)
			end)
		end
		local pub = pubs[d.id]
		Publication.summary(dl, { dir = d.dir, issue = d.id, pub = pub, render = m.render, edit = function(ui: PaneUI, key: string)
			d.hidden = true
			Publication.open(ui, { dir = d.dir, editor = pub.editor, done = function(u: PaneUI)
				d.hidden = false
				m.render(u)
				u.focus(key)
			end })
		end })
		if o and #o.external > 0 then
			local t = {}
			for _, x in o.external do
				table.insert(t, x.title)
			end
			kit.el(dl, "outside", "div", { class = "rhq-run-out", text = `Outside scope: {table.concat(t, ", ")}. This Run won't claim external work.` })
		end
		kit.el(dl, "note", "div", { class = "rhq-quiet", text = "Uses independent workers, not project slots. Normal checks and budgets still apply." })
		label = if busy then "Starting…" else name
		go = function(ui: PaneUI, key: string)
			send(ui, key, "run-start", d.id, json.encode({ kind = o.kind, workers = if epic then d.workers else nil, generator = d.gen, evaluator = d.eval }), "runStart")
		end
	end
	if stale or d.err then
		kit.el(dl, "error", "div", { class = "rhi-error", role = "alert", text = stale or d.err })
	end
	local acts = kit.el(dl, "actions", "div", { class = "rhp-actions" })
	kit.button(acts, "cancel", { class = "rhd-button", disabled = busy, on = {
		click = function(ui: PaneUI, _ev: PaneEvent)
			close(ui)
		end,
	} }, nil, "Cancel")
	kit.button(acts, "go", { class = "rhd-button", ["data-variant"] = "primary", disabled = busy or why ~= nil, title = why, ["aria-busy"] = if busy then "true" else nil, on = {
		click = function(ui: PaneUI, ev: PaneEvent)
			if not (busy or why) then
				go(ui, ev.key)
			end
		end,
	} }, nil, label)
end

return R
