--!strict
-- The inspector's Runs (tern/ui/project/run.luau, its starts and controls run by tern/host/project.luau) on the fake SDK:
-- Run epic… and Run issue… beside Discuss only on what may start one; the dialog's counts, worker stepper (an epic's, one
-- by default), models and Publication Edit that comes back with the choices kept; one start (a double click's too) as
-- `roundhouse run --session <project> --epic|--issue <id> …`, a refusal kept with why; the host refusing a start or a
-- control the model no longer offers, another project's or a stale one; an active Run's progress line, parent row and Run
-- menu (Pause or Resume, workers, Stop Run… that says what drains, what is held and which submitted requests can still
-- merge) running `roundhouse --run <id> … --revision --owner`; the issue's line beside it (in progress, the Run's state once);
-- approval, merge and child-request waits apart, and what a Run with no worker waits on; an ended Run in History; the
-- head's regular and manual marks. FIXTURES: `run-*` (run.fixtures.js, real towerView output on proj-rich's kite) and
-- `pub-win`, `pub-win-frozen`, `pub-w142` (publication.fixtures.js). Every name starts with "run:".
local fake, FIXTURES = ...
local eq, same, yes, has = fake.eq, fake.same, fake.yes, fake.has
local function case(name: string, run: (any) -> ())
	fake.case("run: " .. name, run)
end

local KITE = "/r/kite"
local TOOL = "/plugin/bin/roundhouse"
local LOOP = "1799997600000" -- the loop's run as run.fixtures.js's status keeps it (a number), in decimal as `--owner` takes it
local MAIN = "p/body/browser/body/main"
local Q = "p/body/browser/body/sheet/issue"
local NAV = Q .. "/head/nav"
local D = "p/runveil/run"
local PD = "p/pubveil/publication"

-- The host with kite listed and `fixture` answered; `issue <id> --json` answered by pub-<id> when there is one (o.pub: the
-- fixture win's read answers instead; o.hold, a table: each such read held there for the case to answer); a Run
-- control answered as o.ctl says ("ok", a stderr line, or "hold").
local function scene(w: any, fixture: string, o: any?): any
	local opts = o or {}
	w.respond(function(call)
		if call.argv[3] == "issue" and call.argv[5] == "--json" then
			if opts.hold then
				table.insert(opts.hold, call)
				return nil
			end
			local f = FIXTURES[if call.argv[4] == "win" and opts.pub then opts.pub else `pub-{call.argv[4]}`]
			return if f then { stdout = f } else { status = 1, stderr = "no detail" }
		elseif call.argv[3] == "--run" then
			if opts.ctl == "hold" then
				return nil
			end
			return if opts.ctl == nil or opts.ctl == "ok" then { stdout = "ok" } else { status = 1, stderr = opts.ctl }
		elseif call.argv[3] == "issue" and call.argv[5] == "publication" then
			return { stdout = `Saved {call.argv[4]}'s publication.` }
		end
		return if table.find(call.argv, "supervise") then { status = 0, stdout = '{"projects":[]}' } else nil
	end)
	w.kv.set("projects", { { path = KITE }, { path = "/r/kite-2" } })
	w.load("host")
	w.flush()
	w.say(w.children[1], FIXTURES[fixture])
	w.flush()
	return opts
end

local function walk(m: any, key: string): { any }
	local out = {}
	local function go(n: any)
		table.insert(out, n)
		for _, c in n.children do
			go(c)
		end
	end
	local n = m.node(key)
	if n then
		go(n)
	end
	return out
end

local function textOf(m: any, key: string): string
	local out = {}
	for _, n in walk(m, key) do
		if n.text and n.text ~= "" then
			table.insert(out, n.text)
		end
	end
	return table.concat(out, " ")
end

local function rowOf(m: any, id: string): string
	for _, n in walk(m, MAIN) do
		if (n.attrs.role == "treeitem" or n.attrs.role == "option") and string.match(n.key, "[^/]+$") == id then
			return n.key
		end
	end
	error(`no row for {id}`)
end

local function inspect(w: any, m: any, id: string)
	m.click(rowOf(m, id))
	w.flush()
end

local function project(w: any, saved: any?): any
	local b = w.open(11, { "open", KITE }, saved, "project")
	w.flush()
	return b
end

-- The Run processes spawned (the watcher is children[1]): their argv after the tool, and cwd.
local function starts(w: any): { any }
	local out = {}
	for i, c in w.children do
		if i > 1 and c.argv[2] == TOOL then
			table.insert(out, { argv = table.move(c.argv, 3, #c.argv, 1, {}), cwd = c.cwd, child = c })
		end
	end
	return out
end

local function controls(w: any): { any }
	local out = {}
	for _, c in w.calls do
		if c.argv[2] == TOOL and c.argv[3] == "--run" then
			table.insert(out, table.move(c.argv, 3, #c.argv, 1, {}))
		end
	end
	return out
end

case("Run epic… and Run issue… sit beside Discuss only on what may start one", function(w)
	scene(w, "run-offer")
	local m = project(w).mount
	inspect(w, m, "win")
	eq(textOf(m, NAV .. "/run"), "Run epic…", "an epic's")
	eq(m.node(NAV .. "/run").attrs["data-variant"], "primary", "the one primary action")
	yes(m.node(NAV .. "/discuss"), "beside Discuss")
	inspect(w, m, "k10")
	eq(textOf(m, NAV .. "/run"), "Run issue…", "a ready leaf's")
	for _, id in { "a3", "n601", "y7hp" } do
		inspect(w, m, id)
		eq(m.node(NAV .. "/run"), nil, `{id}: owned, waiting on you or in flight: nothing to start`)
	end
end)

case("Run epic: its counts, one worker by default, models, and Edit publication returns with the choices kept; one start", function(w)
	scene(w, "run-offer")
	local m = project(w).mount
	inspect(w, m, "win")
	m.click(NAV .. "/run")
	w.flush()
	yes(m.node(D), "the dialog is open")
	eq(m.node(D .. "/title").text, "Run epic", "its title")
	eq(m.node(D .. "/what").text, "Window restoration", "its scope")
	eq(m.node(D .. "/counts").text, "5 open · 0 ready now · 5 waiting or in flight", "readiness")
	eq(m.node(D .. "/workers/step/n").text, "1", "one worker by default")
	eq(m.node(D .. "/workers/step/less").attrs.disabled, "true", "never below one")
	m.click(D .. "/workers/step/more")
	w.flush()
	eq(m.node(D .. "/workers/step/n").text, "2", "two")
	eq(textOf(m, D .. "/models/gen/pick"), "Project routing", "project routing by default")
	m.click(D .. "/models/gen/pick")
	m.pick(D .. "/models/gen/pick", "@slow")
	w.flush()
	eq(m.node(D .. "/note").text, "Uses independent workers, not project slots. Normal checks and budgets still apply.", "no regular slot")
	-- Edit publication: the editor takes the dialog's place, and Cancel brings the dialog back as it was
	m.click(D .. "/publication/h/edit")
	w.flush()
	eq(m.node(D), nil, "the Run dialog steps aside")
	eq(m.node(PD .. "/what").text, "Window restoration", "the publication editor of the epic")
	m.click(PD .. "/actions/cancel")
	w.flush()
	yes(m.node(D), "back to the Run dialog")
	eq(m.node(D .. "/workers/step/n").text, "2", "its workers kept")
	eq(textOf(m, D .. "/models/gen/pick"), "@slow", "its model kept")
	eq(m.focused, D .. "/publication/h/edit", "focus back on Edit")
	m.click(D .. "/actions/go")
	m.event(D .. "/actions/go", "click") -- a double click: the second lands on a busy button
	w.flush()
	local s = starts(w)
	eq(#s, 1, "one start")
	same(s[1].argv, { "run", "--session", "kite", "--epic", "win", "--workers", "2", "--generator-model", "@slow" }, "the Run as chosen, in kite's session")
	eq(s[1].cwd, KITE, "in its project")
	eq(textOf(m, D .. "/actions/go"), "Starting…", "busy while it starts")
	w.exit(s[1].child, 0)
	w.flush()
	eq(m.node(D), nil, "handed to the loop: done")
	eq(m.focused, NAV .. "/run", "focus back where it opened")
	eq(m.node(Q .. "/head/title").text, "Window restoration", "the same ticket stays selected")
end)

-- Tern mounts the entry again on its own (Reload on an entry paused for overrunning its budget): the new instance has
-- no done to hand the editor back with, yet Cancel or Save still returns to the Run dialog with its choices, sending nothing.
case("Run epic across a reload: the dialog and its choices come back, the editor's Cancel and Save return to it, nothing sent", function(w)
	scene(w, "run-offer")
	local b = project(w)
	inspect(w, b.mount, "win")
	local m0 = b.mount
	m0.click(NAV .. "/run")
	w.flush()
	m0.click(D .. "/workers/step/more")
	m0.click(D .. "/models/gen/pick")
	m0.pick(D .. "/models/gen/pick", "@slow")
	w.flush()
	local function kept(what: string)
		local m = b.mount
		yes(m.node(D), `{what}: back to the Run dialog`)
		eq(m.node(D .. "/workers/step/n").text, "2", `{what}: its workers kept`)
		eq(textOf(m, D .. "/models/gen/pick"), "@slow", `{what}: its model kept`)
		eq(#starts(w), 0, `{what}: nothing started`)
	end
	b.remount()
	w.flush()
	kept("a reload with the dialog open")
	-- a reload while the editor is open: the editor comes back, the dialog behind it; Cancel returns to it
	b.mount.click(D .. "/publication/h/edit")
	w.flush()
	b.remount()
	w.flush()
	yes(b.mount.node(PD), "the editor is back")
	eq(b.mount.node(D), nil, "the Run dialog still behind it")
	b.mount.click(PD .. "/actions/cancel")
	w.flush()
	kept("Cancel after a reload")
	eq(b.mount.focused, D .. "/publication/h/edit", "focus back on Edit")
	-- and Save
	b.mount.click(D .. "/publication/h/edit")
	w.flush()
	b.remount()
	w.flush()
	b.mount.click(PD .. "/fields/publish/pick")
	b.mount.pick(PD .. "/fields/publish/pick", "merge")
	b.mount.click(PD .. "/actions/save")
	w.flush()
	w.flush()
	eq(b.mount.node(PD), nil, "saved: the editor closes")
	kept("Save after a reload")
	-- a start on its way isn't kept: a reload then brings back no dialog and sends nothing again
	b.mount.click(D .. "/actions/go")
	w.flush()
	eq(#starts(w), 1, "one start")
	b.remount()
	w.flush()
	eq(b.mount.node(D), nil, "no dialog to send it again from")
	eq(#starts(w), 1, "still one start")
end)

-- A plugin reload under the open editor: the host starts again from what the block kept and reads the detail again, so
-- the remounted dialog may have no detail yet, or one whose plan froze meanwhile (a Run started elsewhere). Cancel and
-- Save still return to the dialog with its choices, sending no start, and focus lands only on a control it draws.
case("Run epic across a plugin reload: back to the dialog, focus on Edit only when the detail now draws one", function(w)
	local o = scene(w, "run-offer")
	local b = project(w)
	inspect(w, b.mount, "win")
	b.mount.click(NAV .. "/run")
	w.flush()
	b.mount.click(D .. "/workers/step/more")
	b.mount.click(D .. "/models/gen/pick")
	b.mount.pick(D .. "/models/gen/pick", "@slow")
	w.flush()
	local function reload(): any
		b.mount.click(D .. "/publication/h/edit")
		w.flush()
		local saved = b.saved
		w.close(11)
		b = project(w, saved)
		yes(b.mount.node(PD), "the editor is back after the reload")
		eq(b.mount.node(D), nil, "the Run dialog behind it")
		return b.mount
	end
	local function kept(m: any, what: string)
		yes(m.node(D), `{what}: back to the Run dialog`)
		eq(m.node(D .. "/workers/step/n").text, "2", `{what}: its workers kept`)
		eq(textOf(m, D .. "/models/gen/pick"), "@slow", `{what}: its model kept`)
		eq(#starts(w), 0, `{what}: nothing started`)
	end
	-- the detail not read yet: Cancel focuses the dialog itself
	o.hold = {}
	local m = reload()
	m.click(PD .. "/actions/cancel")
	w.flush()
	kept(m, "Cancel before the detail")
	eq(m.node(D .. "/publication"), nil, "no Publication before its detail")
	eq(m.focused, D, "focus on the dialog, not an Edit it doesn't draw")
	-- the detail arrives: Edit shows where it was, focus stays put; Escape closes as ever
	local held = o.hold
	o.hold = nil
	for _, c in held do
		w.reply(c, { stdout = FIXTURES[`pub-{c.argv[4]}`] or "" })
	end
	w.flush()
	yes(m.node(D .. "/publication/h/edit"), "Edit once the detail is read")
	eq(m.focused, D, "focus left on the dialog")
	-- ordinary Cancel with no reload: focus back on Edit
	m.click(D .. "/publication/h/edit")
	w.flush()
	m.click(PD .. "/actions/cancel")
	w.flush()
	kept(m, "an ordinary Cancel")
	eq(m.focused, D .. "/publication/h/edit", "focus back on Edit")
	-- the plan froze meanwhile: Save returns to the dialog, its frozen plan shown, no Edit, focus on the dialog
	o.pub = "pub-win-frozen"
	m = reload()
	w.flush()
	m.click(PD .. "/fields/publish/pick")
	m.pick(PD .. "/fields/publish/pick", "merge")
	m.click(PD .. "/actions/save")
	w.flush()
	w.flush()
	eq(m.node(PD), nil, "saved: the editor closes")
	kept(m, "Save on a frozen plan")
	eq(m.node(D .. "/publication/h/source").text, "Fixed at start", "the frozen plan")
	eq(m.node(D .. "/publication/h/edit"), nil, "no Edit on a frozen plan")
	eq(m.focused, D, "focus on the dialog")
	-- the keyboard still works from there: Escape closes it, focus back on Run epic…
	yes(m.press("escape"), "Escape reaches the dialog")
	w.flush()
	eq(m.node(D), nil, "closed")
	eq(m.focused, NAV .. "/run", "focus back where it opened")
	eq(#starts(w), 0, "nothing started")
end)

case("Run issue: no worker stepper; a refusal keeps the dialog and says why", function(w)
	scene(w, "run-offer")
	local m = project(w).mount
	inspect(w, m, "k10")
	m.click(NAV .. "/run")
	w.flush()
	eq(m.node(D .. "/title").text, "Run issue", "its title")
	eq(m.node(D .. "/workers"), nil, "one session at a time")
	eq(m.node(D .. "/counts"), nil, "no counts for one issue")
	m.click(D .. "/actions/go")
	w.flush()
	local s = starts(w)
	same(s[1].argv, { "run", "--session", "kite", "--issue", "k10" }, "project routing: no model flags")
	w.exit(s[1].child, 1, "No Run started: k10 is held by a generator run of the loop (running).")
	w.flush()
	yes(m.node(D), "the dialog stays")
	has(m.node(D .. "/error").text, "held by a generator run", "why")
	eq(m.node(D .. "/actions/go").attrs.disabled, nil, "it can be tried again")
end)

case("the host starts nothing the model no longer offers, nor for another project or an older model", function(w)
	scene(w, "run-epic")
	local b = project(w)
	local function send(dir: string, rev: number, id: string, body: string)
		b.event({ ev = "run-start", value = `{b.state.mount}\n{dir}\n{rev}\n{dir}\n{id}\n9\n{body}` })
		w.flush()
	end
	send(KITE, b.state.rev, "a1", '{"kind":"issue"}') -- in w142's Run now
	has(b.state.runStart.error, "can't start a Run now", "a1 is the Run's")
	send(KITE, b.state.rev, "win", '{"kind":"epic","workers":99}')
	has(b.state.runStart.error, "worker count", "more workers than its open issues")
	send(KITE, b.state.rev, "k10", '{"kind":"issue","generator":"gpt-x"}')
	has(b.state.runStart.error, "model", "a model the project doesn't name")
	send("/r/kite-2", b.state.rev, "k1", '{"kind":"issue"}')
	has(b.state.runStart.error, "another project", "another project's")
	send(KITE, b.state.rev - 1, "k10", '{"kind":"issue"}')
	has(b.state.runStart.error, "changed before your click", "an older model's")
	eq(#starts(w), 0, "nothing spawned")
end)

case("an active epic Run: its progress under the status line, Running on its row, and its Run menu's controls", function(w)
	scene(w, "run-epic")
	local m = project(w).mount
	has(textOf(m, rowOf(m, "w142")), "Running", "the parent row says the Run runs")
	inspect(w, m, "w142")
	eq(m.node(Q .. "/head/run/t").text, "Manual Run · Running · 1/2 workers busy", "its state and workers")
	eq(m.node(Q .. "/head/run/bar").attrs["aria-label"], "1 of 4 closed", "its progress, live")
	-- the issue's own line: the ticket in progress, the Run's state said once (on the Run line), not "To do · Running"
	eq(m.node(Q .. "/head/line/ticket").text, "In progress", "the issue a Run works on is in progress")
	eq(m.node(Q .. "/head/line/now"), nil, "Running is the Run line's, not repeated beside the ticket")
	-- its publication as the Run froze it
	eq(m.node(Q .. "/issue/publication/h/source").text, "Fixed at start", "the Run's frozen target")
	eq(m.node(Q .. "/issue/publication/h/edit"), nil, "no Edit under an active Run")
	eq(textOf(m, NAV .. "/run"), "Run", "Run, not another start")
	m.click(NAV .. "/run")
	w.flush()
	eq(m.node(D .. "/title").text, "Manual Run", "the Run's dialog")
	eq(textOf(m, D .. "/models"), "Implementation · @slow Review · Project routing", "its models")
	m.click(D .. "/ctl/pause")
	w.flush()
	same(controls(w)[1], { "--run", "run1", "--pause", "--revision", "0", "--owner", LOOP }, "pause, at its revision, under its loop")
	eq(m.node(D), nil, "done closes it")
	-- workers: Done applies a changed count; Stop asks first and says it drains
	m.click(NAV .. "/run")
	w.flush()
	m.click(D .. "/workers/step/more")
	m.click(D .. "/actions/go")
	w.flush()
	same(controls(w)[2], { "--run", "run1", "--workers", "3", "--revision", "0", "--owner", LOOP }, "three workers")
	m.click(NAV .. "/run")
	w.flush()
	m.click(D .. "/ctl/stop")
	w.flush()
	eq(m.node(D .. "/title").text, "Stop this Run?", "it asks")
	has(m.node(D .. "/what").text, "running session finishes and is kept; nothing new starts", "what a stop does: it drains")
	has(m.node(D .. "/what").text, "feature/WEB-142-account-recovery stays unpublished: the epic is held for you", "the unsubmitted epic is held")
	has(m.node(D .. "/what").text, "project loop is left alone", "the loop's own work goes on")
	has(m.node(D .. "/what").text, "It ends once it finishes.", "when it ends")
	eq(#controls(w), 2, "asking runs nothing")
	m.click(D .. "/actions/go")
	w.flush()
	same(controls(w)[3], { "--run", "run1", "--stop", "--confirm", "--revision", "0", "--owner", LOOP }, "a confirmed stop")
end)

case("a Run starting or ending reads the inspected issue's detail again: its plan was frozen or let go", function(w)
	scene(w, "run-offer")
	local m = project(w).mount
	inspect(w, m, "w142")
	local function reads(): number
		local n = 0
		for _, c in w.calls do
			n += if c.argv[3] == "issue" and c.argv[4] == "w142" and c.argv[5] == "--json" then 1 else 0
		end
		return n
	end
	local n = reads()
	yes(n >= 1, "read once inspected")
	w.say(w.children[1], FIXTURES["run-epic"])
	w.flush()
	eq(reads(), n + 1, "read again once the Run started")
	eq(m.node(Q .. "/issue/publication/h/source").text, "Fixed at start", "its frozen plan")
	w.say(w.children[1], FIXTURES["run-paused"])
	w.flush()
	eq(reads(), n + 1, "not again while the same Run goes on")
	w.say(w.children[1], FIXTURES["run-ended"])
	w.flush()
	eq(reads(), n + 2, "and again once it ended")
end)

case("a stale control runs nothing and says so; a refused one keeps the dialog", function(w)
	scene(w, "run-paused", { ctl = "Run run1 changed since revision 3 (it is at 4): read it again" })
	local b = project(w)
	b.event({ ev = "run-ctl", value = `{b.state.mount}\n{KITE}\n{b.state.rev}\n{KITE}\nrun1\n9\n2\n{LOOP}\nresume\n` })
	w.flush()
	has(b.state.runCtl.error, "changed before your click", "an older revision")
	eq(#controls(w), 0, "nothing run")
	local m = b.mount
	inspect(w, m, "w142")
	eq(m.node(Q .. "/head/run/t").text, "Manual Run · Paused · 0/2 workers busy", "paused")
	m.click(NAV .. "/run")
	w.flush()
	eq(textOf(m, D .. "/ctl/pause"), "Resume", "Resume while paused")
	m.click(D .. "/ctl/pause")
	w.flush()
	same(controls(w)[1], { "--run", "run1", "--resume", "--revision", "3", "--owner", LOOP }, "resume at revision 3")
	has(m.node(D .. "/error").text, "changed since revision 3", "the CLI's refusal under it")
end)

case("a loop running Runs alone takes all four controls under its numeric run", function(w)
	scene(w, "run-only")
	local b = project(w)
	local function ctl(rv: number, op: string, arg: string?)
		b.event({ ev = "run-ctl", value = `{b.state.mount}\n{KITE}\n{b.state.rev}\n{KITE}\nrun1\n9\n{rv}\n{LOOP}\n{op}\n{arg or ""}` })
		w.flush()
	end
	ctl(0, "pause")
	ctl(0, "workers", "1")
	ctl(0, "stop")
	w.say(w.children[1], FIXTURES["run-only-paused"])
	w.flush()
	ctl(3, "resume")
	same(controls(w), {
		{ "--run", "run1", "--pause", "--revision", "0", "--owner", LOOP },
		{ "--run", "run1", "--workers", "1", "--revision", "0", "--owner", LOOP },
		{ "--run", "run1", "--stop", "--confirm", "--revision", "0", "--owner", LOOP },
		{ "--run", "run1", "--resume", "--revision", "3", "--owner", LOOP },
	}, "pause, workers, a confirmed stop and resume, each under the loop's run")
end)

case("a running loop that names no usable run gets no control: nothing runs and it says why", function(w)
	scene(w, "run-unowned")
	local b = project(w)
	for _, op in { "pause", "resume", "stop", "workers" } do
		b.event({ ev = "run-ctl", value = `{b.state.mount}\n{KITE}\n{b.state.rev}\n{KITE}\nrun1\n9\n0\n\n{op}\n{if op == "workers" then "1" else ""}` })
		w.flush()
		has(b.state.runCtl.error, "predates Run controls", op .. " refused")
	end
	eq(#controls(w), 0, "nothing run")
end)

-- What a dialog stands for is the Run it opened on (R11's stale action contract): its id, revision, loop and workers.
local function stale(m: any, what: string, why: string)
	has(m.node(D .. "/error").text, why, `{what}: says why`)
	has(m.node(D .. "/error").text, "Nothing was sent", `{what}: and that nothing went`)
	eq(m.node(D .. "/actions/go").attrs.disabled, "true", `{what}: its action is off`)
	eq(m.node(D .. "/ctl"), nil, `{what}: no Pause or Stop on what it didn't review`)
	eq(m.node(D .. "/workers"), nil, `{what}: no stepper either`)
	m.event(D .. "/actions/go", "click")
end

case("two panes: another pane's worker change leaves this pane's Run dialog stale, and its Done never writes back", function(w)
	scene(w, "run-epic")
	local a = project(w).mount
	local b = w.open(12, { "open", KITE }, nil, "project").mount
	w.flush()
	for _, m in { a, b } do
		inspect(w, m, "w142")
		m.click(NAV .. "/run")
		w.flush()
	end
	b.click(D .. "/workers/step/more")
	b.click(D .. "/actions/go")
	w.flush()
	same(controls(w), { { "--run", "run1", "--workers", "3", "--revision", "0", "--owner", LOOP } }, "the other pane's three workers")
	w.say(w.children[1], FIXTURES["run-epic-3"])
	w.flush()
	eq(b.node(D), nil, "its own done closed the other pane's")
	stale(a, "this pane, its stepper still at 2", "changed since you opened it")
	w.flush()
	eq(#controls(w), 1, "nothing overwrote the 3")
	a.click(D .. "/actions/cancel")
	w.flush()
	eq(a.node(D), nil, "Cancel closes it")
	a.click(NAV .. "/run")
	w.flush()
	eq(a.node(D .. "/workers/step/n").text, "3", "reviewed again: the Run as it is")
	a.click(D .. "/actions/go")
	w.flush()
	eq(a.node(D), nil, "Done with nothing changed closes")
	eq(#controls(w), 1, "and sends nothing")
end)

case("a Stop confirmation whose Run was replaced stops nothing, across a reload too; the new Run stops once after review", function(w)
	scene(w, "run-epic")
	local b = project(w)
	inspect(w, b.mount, "w142")
	b.mount.click(NAV .. "/run")
	w.flush()
	b.mount.click(D .. "/ctl/stop")
	w.flush()
	b.remount() -- a reload before anything changed: still the confirmation of run1, still live
	w.flush()
	eq(b.mount.node(D .. "/title").text, "Stop this Run?", "the confirmation came back")
	eq(b.mount.node(D .. "/actions/go").attrs.disabled, nil, "still live: nothing changed")
	w.say(w.children[1], FIXTURES["run-replaced"])
	w.flush()
	eq(b.mount.node(D .. "/title").text, "Stop this Run?", "still the confirmation it was")
	stale(b.mount, "replaced", "was replaced")
	b.remount()
	w.flush()
	stale(b.mount, "replaced, after a reload", "was replaced")
	w.flush()
	eq(#controls(w), 0, "run2 not stopped in run1's place")
	b.mount.click(D .. "/actions/cancel")
	w.flush()
	b.mount.click(NAV .. "/run")
	w.flush()
	b.mount.click(D .. "/ctl/stop")
	w.flush()
	b.mount.click(D .. "/actions/go")
	b.mount.event(D .. "/actions/go", "click") -- a double click
	w.flush()
	same(controls(w), { { "--run", "run2", "--stop", "--confirm", "--revision", "0", "--owner", LOOP } }, "the reviewed Run, once")
end)

case("a loop restarted under an open Run dialog: the pane acts on nothing, and the host refuses the old owner", function(w)
	scene(w, "run-epic")
	local b = project(w)
	local m = b.mount
	inspect(w, m, "w142")
	m.click(NAV .. "/run")
	w.flush()
	w.say(w.children[1], FIXTURES["run-restarted"])
	w.flush()
	stale(m, "restarted", "loop running this Run restarted")
	w.flush()
	b.event({ ev = "run-ctl", value = `{b.state.mount}\n{KITE}\n{b.state.rev}\n{KITE}\nrun1\n9\n0\n{LOOP}\nstop\n` })
	w.flush()
	has(b.state.runCtl.error, "restarted before your click", "the host checks the owner reviewed")
	eq(#controls(w), 0, "nothing run")
end)

case("a refresh that changes nothing material keeps the Run dialog live: its Stop stops that Run once", function(w)
	scene(w, "run-epic")
	local m = project(w).mount
	inspect(w, m, "w142")
	m.click(NAV .. "/run")
	w.flush()
	m.click(D .. "/ctl/stop")
	w.flush()
	w.say(w.children[1], FIXTURES["run-epic-busy"])
	w.flush()
	eq(m.node(D .. "/error"), nil, "no complaint: same Run, revision and loop")
	eq(m.node(D .. "/actions/go").attrs.disabled, nil, "live")
	m.click(D .. "/actions/go")
	m.event(D .. "/actions/go", "click")
	w.flush()
	same(controls(w), { { "--run", "run1", "--stop", "--confirm", "--revision", "0", "--owner", LOOP } }, "one stop of run1")
	eq(m.node(D), nil, "done closes it")
end)

case("waiting on the team's approval and on the merge are told apart; an ended Run stays in History", function(w)
	scene(w, "run-approval")
	local m = project(w).mount
	inspect(w, m, "w142")
	eq(m.node(Q .. "/head/run/t").text, "Manual Run · Awaiting approval · 0/2 workers busy", "approval, no worker held")
	eq(m.node(Q .. "/head/run/note").text, "Merge request !84 · main", "which request, into what")
	has(textOf(m, rowOf(m, "w142")), "Awaiting approval", "its row too")
	w.say(w.children[1], FIXTURES["run-merge"])
	w.flush()
	eq(m.node(Q .. "/head/run/t").text, "Manual Run · Awaiting merge · 0/2 workers busy", "then the merge")
	w.say(w.children[1], FIXTURES["run-ended"])
	w.flush()
	eq(m.node(Q .. "/head/run"), nil, "no controls once it ended")
	eq(textOf(m, NAV .. "/run"), "Run epic…", "it may run again")
	m.click(Q .. "/head/tabs/history")
	w.flush()
	eq(m.node(Q .. "/history/run1").text, "Manual Run · Merged · 2 workers · Project routing / Project routing · feature/WEB-142-account-recovery · merge-request", "its history kept")
end)

case("with no worker the Run says what its work waits on; child requests are its waits, and Stop says they can still merge", function(w)
	scene(w, "run-waiting")
	local m = project(w).mount
	inspect(w, m, "w142")
	eq(m.node(Q .. "/head/run/t").text, "Manual Run · Waiting · 0/2 workers busy", "no worker")
	eq(m.node(Q .. "/head/run/note").text, "1 blocked · 1 ready to start", "what its members wait on, not a guess")
	m.click(NAV .. "/run")
	w.flush()
	m.click(D .. "/ctl/stop")
	w.flush()
	has(m.node(D .. "/what").text, "Nothing new starts.", "no session to drain")
	has(m.node(D .. "/what").text, "held for you", "unsubmitted: held")
	has(m.node(D .. "/what").text, "It ends now.", "nothing left to follow")
	m.click(D .. "/actions/cancel")
	w.flush()
	w.say(w.children[1], FIXTURES["run-children"])
	w.flush()
	eq(m.node(Q .. "/head/run/t").text, "Manual Run · Awaiting approval · 0/2 workers busy", "a child's request awaits approval")
	eq(m.node(Q .. "/head/run/note").text, "2 merge requests open · !12 awaiting approval · !13 checks running", "each child request, its own wait")
	has(textOf(m, rowOf(m, "w142")), "Awaiting approval", "its row too")
	m.click(NAV .. "/run")
	w.flush()
	m.click(D .. "/ctl/stop")
	w.flush()
	local t = m.node(D .. "/what").text
	has(t, "Merge requests !12 and !13 were already submitted: the stop doesn't close or cancel them, so each can still merge.", "submitted work can still merge")
	has(t, "It ends once every request has merged or closed.", "it ends when they settle")
	eq(string.find(t, "held", 1, true), nil, "nothing held: the children publish as their own requests")
end)

case("the head: regular slots beside manual workers, and only manual ones while the loop runs Runs alone", function(w)
	scene(w, "run-epic")
	local m = project(w).mount
	local function marks(): (number, number)
		local busy, extra = 0, 0
		for _, n in walk(m, "p/head/loop/marks") do
			busy += if n.attrs["data-busy"] == "true" then 1 else 0
			extra += if n.attrs["data-extra"] == "true" then 1 else 0
		end
		return busy, extra
	end
	same({ marks() }, { 3, 1 }, "3 regular busy, 1 manual")
	has(m.node("p/head/loop").attrs["aria-label"], "1 manual worker", "said, not only drawn")
	w.say(w.children[1], FIXTURES["run-only"])
	w.flush()
	same({ marks() }, { 0, 2 }, "no regular mark while stopped, two manual")
	eq(m.node("p/head/loop/text").text, "Stopped", "the loop reads stopped")
end)

-- The inspector (its Run button) goes with Back while the dialog stays over the block: focus has nowhere to go back to, and
-- asking a real Tern to focus a key the entry no longer draws faults the whole entry.
case("Cancel, Escape and the start's word give focus back to Run only while it's drawn", function(w)
	scene(w, "run-offer")
	local m = project(w).mount
	inspect(w, m, "win")
	m.click(NAV .. "/run")
	w.flush()
	m.click(D .. "/actions/cancel")
	eq(m.focused, NAV .. "/run", "Cancel: back on the Run that opened it")
	m.click(NAV .. "/run")
	w.flush()
	m.click(D .. "/actions/cancel")
	m.click(NAV .. "/run")
	m.press("escape")
	eq(m.node(D), nil, "Escape closes it")
	eq(m.focused, NAV .. "/run", "Escape: back on the Run that opened it")
	m.click(NAV .. "/run")
	w.flush()
	m.click(NAV .. "/back")
	w.flush()
	eq(m.node(NAV .. "/run"), nil, "the inspector went")
	yes(m.node(D), "the dialog still open")
	m.click(D .. "/actions/cancel")
	eq(m.node(D), nil, "Cancel closes it")
	yes(m.node(MAIN), "the block still drawn")
	m.click(rowOf(m, "win"))
	w.flush()
	m.click(NAV .. "/run")
	w.flush()
	m.click(NAV .. "/back")
	w.flush()
	m.focus(D)
	m.press("escape")
	eq(m.node(D), nil, "Escape closes it")
	yes(m.node(MAIN), "the block still drawn")
	m.click(rowOf(m, "win"))
	w.flush()
	m.click(NAV .. "/run")
	w.flush()
	m.click(D .. "/actions/go")
	w.flush()
	m.click(NAV .. "/back")
	w.flush()
	local s = starts(w)
	eq(#s, 1, "one start")
	w.exit(s[1].child, 0)
	w.flush()
	eq(m.node(D), nil, "handed to the loop: done")
	yes(m.node(MAIN), "the block still drawn")
end)
