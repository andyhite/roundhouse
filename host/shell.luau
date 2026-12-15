--!strict
-- The dashboard preview's controls and what it's told of them. The roundhouse-sidebar package's `dashboard` entry draws
-- towerView's shell (its controls included) and asks first itself (Stop's and Stop all's choices, the Start panel's slot
-- count); its window half checks each request against shell.json and hands it to an open block as action `shell` (its
-- JSON), or to a new one as its argument { "shell", <JSON> }. A request: { kind, dir?, act?, slots? }:
-- - ctl: act on dir's loop: pause, resume, restart, a Stop choice (stop-now, stop) or unwant (Cancel start), run here as
--   the block's own button or modal choice runs it (control: one at a time per loop, Restart kept running by the supervisor);
-- - all: one of the head's all-actions (start, restart, update, or a Stop all choice), as allAction runs it, failures by
--   project in state.all;
-- - start (Start loop with slots, kept in the project's entry as the block's Start panel does) and retry-start;
-- - slots: a running loop's `roundhouse --slots N`, as its Slots panel's Apply;
-- - preview: what dir's loop would launch with slots (`roundhouse --dry-run --json --slots N`, read-only), the one the
--   shell shows; with no dir, none. key (the loop's live key, or "") reruns it when the loop changed.
-- - proj: project management, as the block's own Add project, Set up and project buttons run it (host/projects.luau):
--   op candidates (Add project's choices), add (path, label: `project add`, then the kv list), setup (dir, check,
--   project: `project setup`, its outcome in the block's setups; init's refusal of the name names its field instead of
--   opening the block's overlay), setup-done (dir: its outcome dismissed), remove (dir), sync (dir: Sync now) and move
--   (dir, by -1 or 1: one place up or down the list);
-- - pref: the Settings page, as the block's own runs it (host/settings.luau): op read (page: "global" or a listed dir:
--   `roundhouse config view` of it, kept here with its rows' argv), set (id, value: the row's own write, its `swaps`
--   choice, a choice's Not set its unset, the Name row a rename), reset (id: its unset, or the folder's name again) and
--   act (id, drafts: an action row, its `needs` filled from drafts: restart, restart-all, route-on, route-off,
--   task-add, task-remove, task-run). A write runs in its page's repo (Global's in HOME), then the page is read again;
--   a refusal is the row's warning.
-- Each checks the block's own answer first: what its section no longer offers says so and runs nothing. Before the
-- block's first answer it waits for it (pendingShell, publish).
-- H.shellWork is what host/watcher.luau writes beside the shell (shell.json's `work`): busy ({ [dir]: the control
-- running there }), failed ({ [dir]: its last control's failure }), all (the last all-action's failures: { label, failed:
-- [{ dir, text }] }, null with none), slots ({ [dir]: the count a Start keeps, Start's default }), preview ({ dir, slots,
-- key, busy, error, plan: { slots, paused, inUse, launch: [{ role, id, title }], skipped: [{ id, why }], more } }, null
-- with none), adding (Add project's choices: { busy, items: [{ path, name, group, detail }], error }), added (the last
-- add: { busy, path, dir, name, warning, kata, already, error }), setups ({ [dir]: Set up's run: { busy } or { wrote,
-- notes, warnings, next, error, field } }), syncing ({ [dir]: true }), syncFailed ({ [dir]: why }), ops ({ ["remove
-- <dir>" | "move <dir>"]: { error } }) and settings (the page read: { page, busy, error, lead, disabled, sections: [{ id,
-- title, rows: [{ id, label, hint, changed, defaultLabel, control, disabled, draft, needs, confirm, task, reset, warning,
-- saving, running }] }] }: no argv, which stays here), every list and text bounded.
local H = require("./base")
local blocks = H.blocks

local LIST, TEXT, LINE, VALUE = 20, 120, 400, 4096
local preview: any = nil -- the shell's launch preview: { dir, slots, key, seq, busy, plan, error }
local adding: any = nil -- Add project's choices: { busy, items, error }
local added: any = nil -- the last add: { busy, path, dir, name, warning, kata, already, error }
local ops: { [string]: any } = {} -- "remove <dir>", "move <dir>": { error }
-- The Settings page read: { page, seq, busy, error, lead, disabled, sections (config view's, argv kept), warn, saving, runs }
local prefs: any = nil

local function cap(s: any, n: number?): string?
	if type(s) ~= "string" then
		return nil
	end
	local max = n or TEXT
	return if #s > max then string.sub(s, 1, max - 3) .. "..." else s
end

-- A list of text lines, each bounded, at most LIST of them.
local function lines(list: any): { string }
	local out = {}
	for i, x in (if type(list) == "table" then list else {}) do
		if i <= LIST and type(x) == "string" then
			table.insert(out, cap(x, LINE) :: string)
		end
	end
	return out
end

-- Whether s's card offers act, among its buttons or Stop's choices.
local function offers(s: any, act: string): boolean
	for _, b in (if s then s.buttons else {}) do
		if b.act == act then
			return true
		end
	end
	return H.choice(s, act) ~= nil
end

local function planOf(p: any): any
	if type(p) ~= "table" then
		return nil
	end
	local launch, skipped = {}, {}
	for i, l in (if type(p.launch) == "table" then p.launch else {}) do
		if i <= LIST then
			table.insert(launch, { role = cap(l.role), id = cap(l.id), title = cap(l.title) })
		end
	end
	for i, s in (if type(p.skipped) == "table" then p.skipped else {}) do
		if i <= LIST then
			table.insert(skipped, { id = cap(s.id), why = cap(s.why) })
		end
	end
	local more = math.max(0, #(p.launch or {}) - LIST) + math.max(0, #(p.skipped or {}) - LIST)
	return { slots = p.slots, paused = p.paused == true, inUse = if type(p.inUse) == "table" then #p.inUse else 0, launch = launch, skipped = skipped, more = more }
end

-- A settings row as the preview draws it: no argv; reset when its scope's file sets it (or the Name row names it).
local function rowOf(r: any): any
	local c = table.clone(r.control or {})
	if type(c.value) == "string" and #c.value > VALUE then
		c.k, c.value = "long", cap(c.value) -- too long to edit in a field: the dashboard's
	end
	c.placeholder = cap(c.placeholder)
	local key = string.match(r.id, "^([^@]+)@")
	return { id = r.id, label = cap(r.label), hint = cap(r.hint, LINE), changed = r.changed == true, defaultLabel = cap(r.defaultLabel), control = c,
		disabled = r.disabled, draft = r.draft == true, needs = r.needs, confirm = r.confirm, task = r.task,
		reset = r.changed == true and (r.unset ~= nil or key == "name"), warning = cap(prefs.warn[r.id], LINE), saving = prefs.saving[r.id] == true,
		running = prefs.runs[r.id] == true }
end

local function settingsOf(): any
	if not prefs then
		return nil
	end
	local sections = {}
	for _, s in prefs.sections do
		local rows = {}
		for _, r in s.rows do
			table.insert(rows, rowOf(r))
		end
		table.insert(sections, { id = s.id, title = cap(s.title), rows = rows })
	end
	return { page = prefs.page, busy = prefs.busy == true, error = cap(prefs.error, LINE), lead = cap(prefs.lead, LINE), disabled = cap(prefs.disabled, LINE), sections = sections }
end

function H.shellWork(): any
	local busy, failed, all, setups, syncing, syncFailed = {}, {}, nil, {}, {}, {}
	for _, state in blocks do
		for dir, act in state.running do
			busy[dir] = act
		end
		for dir, why in state.ctlFailed do
			failed[dir] = cap(why)
		end
		if state.all and next(state.all.failed) then
			local list = {}
			for dir, why in state.all.failed do
				table.insert(list, { dir = dir, text = cap(why) })
			end
			table.sort(list, function(a, b)
				return a.dir < b.dir
			end)
			all = { label = state.all.label, failed = list }
		end
		for dir, s in state.setups do
			setups[dir] = if s.busy then { busy = true } else { wrote = lines(s.wrote), notes = lines(s.notes), warnings = lines(s.warnings), next = lines(s.next), error = cap(s.error, LINE), field = s.field }
		end
		for dir in state.syncing do
			syncing[dir] = true
		end
		for dir, why in state.syncFailed or {} do
			syncFailed[dir] = cap(why, LINE)
		end
	end
	local slots = {}
	for _, s in (if H.latest.data then H.latest.data.sections else {}) do
		if s.listed then
			slots[s.dir] = H.slotsOf(s.dir)
		end
	end
	local items = {}
	for i, it in (if adding then adding.items else {}) do
		if i <= 50 and type(it) == "table" and type(it.path) == "string" then
			table.insert(items, { path = it.path, name = cap(it.name), group = cap(it.group), detail = cap(it.detail) })
		end
	end
	local p = preview
	return { busy = busy, failed = failed, all = all, slots = slots,
		preview = p and { dir = p.dir, slots = p.slots, key = p.key, busy = p.busy == true, error = cap(p.error), plan = planOf(p.plan) },
		adding = adding and { busy = adding.busy == true, items = items, error = cap(adding.error, LINE) },
		added = added and { busy = added.busy == true, path = added.path, dir = added.dir, name = cap(added.name), warning = cap(added.warning, LINE), kata = cap(added.kata), already = added.already == true, error = cap(added.error, LINE) },
		setups = setups, syncing = syncing, syncFailed = syncFailed, ops = ops, settings = settingsOf() }
end

-- Cancel start: a loop that's starting or waiting to restart isn't started again. Once this VM launched its process the
-- card no longer offers it: Stop stops it.
function H.unwant(dir: string)
	if not H.procs[dir] then
		H.setEntry(dir, { run = false })
		H.books[dir] = nil
	end
end

-- A slot count: a whole number from 1 (the Slots steppers' floor) to 999 (a bound on what a request names).
local function count(n: any): number?
	return if type(n) == "number" and n == math.floor(n) and n >= 1 and n <= 999 then n else nil
end

-- Runs the shell's preview's dry run (one at a time: only the latest's answer is kept).
local function runPreview(dir: string, n: number, key: string)
	local st = { dir = dir, slots = n, key = key, seq = 0 }
	preview = st
	H.dryRun(st, dir, { "--slots", tostring(n) }, function()
		return preview == st
	end, H.shellBeat)
end

-- A running loop's preview follows it, as the dashboard's own Slots panel does: a new answer whose live key differs (a
-- slot change, Pause or Resume, a session starting or ending) runs it again. A Start panel's (key "") doesn't.
function H.shellFollow(data: any)
	local p = preview
	if not (p and p.key ~= "") then
		return
	end
	for _, s in (if data then data.sections else {}) do
		if s.dir == p.dir and s.live and s.live.key ~= p.key then
			runPreview(p.dir, p.slots, s.live.key)
		end
	end
end

-- ── project management (proj) ───────────────────────────────────────────────────────────────────────────────────────

local function said(cx: BlockCx, text: string)
	cx:toast("info", text, "The dashboard preview shows what Roundhouse offers now")
end

local function projAction(state: any, cx: BlockCx, req: any)
	local op = req.op
	local s = if type(req.dir) == "string" then H.section(state, req.dir) else nil
	if op == "candidates" then
		if not (adding and adding.busy) then
			adding = { busy = true, items = if adding then adding.items else {} }
			H.candidates(state, function(items, err)
				adding = { items = items, error = err }
				H.shellBeat()
			end)
		end
	elseif op == "add" and type(req.path) == "string" and H.trim(req.path) ~= "" then
		if not (added and added.busy) then
			local path, label = H.trim(req.path), if type(req.label) == "string" then H.trim(req.label) else ""
			added = { busy = true, path = path }
			H.listPath(path, label, function(err, data)
				added = { path = path, error = err }
				if data then
					added.dir, added.name, added.warning, added.kata, added.already = data.path, if label ~= "" then label else data.name, data.warning, data.kata, data.already
				end
				H.shellBeat()
			end)
		end
	elseif op == "setup" and s and s.setup and type(req.check) == "string" and H.trim(req.check) ~= "" then
		local bound = s.setup.bound == true
		H.setup(state, cx, { dir = s.dir, text = req.check, project = if not bound and type(req.project) == "string" then req.project else "", bound = bound, shell = true })
	elseif op == "setup-done" and s then
		for _, st in blocks do
			if not (st.setups[s.dir] and st.setups[s.dir].busy) then
				st.setups[s.dir] = nil
			end
		end
	elseif op == "remove" and s and s.listed then
		local why = H.remove(cx, s.dir, true)
		ops["remove " .. s.dir] = if why then { error = cap(why, LINE) } else nil
	elseif op == "sync" and s and s.sync then
		H.sync(state, cx, s.dir, true)
	elseif op == "move" and s and s.listed and (req.by == 1 or req.by == -1) then
		local ok, list = pcall(tern.kv.get, H.PROJECTS)
		local at = nil
		for i, e in (if ok and type(list) == "table" then list else {}) do
			if type(e) == "table" and e.path == s.dir then
				at = i
			end
		end
		local moved, err = false, if ok then nil else list
		if at then
			moved, err = pcall(H.moveProject, state, s.dir, at - 1 + req.by)
		end
		ops["move " .. s.dir] = if moved or not err then nil else { error = cap(H.errorLine(err), LINE) }
	else
		said(cx, "That project no longer offers it")
	end
end

-- ── the Settings page (pref) ────────────────────────────────────────────────────────────────────────────────────────

-- Reads page's settings again: what it held stays shown (and its warnings) while it reads, unless it's another page.
local function readPrefs(page: string)
	local same = prefs and prefs.page == page
	local seq = (if prefs then prefs.seq else 0) + 1
	prefs = { page = page, seq = seq, busy = true, sections = if same then prefs.sections else {}, lead = if same then prefs.lead else nil,
		warn = if same then prefs.warn else {}, saving = if same then prefs.saving else {}, runs = if same then prefs.runs else {} }
	H.configView(if page == "global" then {} else { page }, function(v, err)
		if not (prefs and prefs.seq == seq) then
			return -- a later read, or another page, replaced it
		end
		prefs.busy, prefs.error = false, err
		if v then
			local sections = {}
			for _, sec in (if type(v.sections) == "table" then v.sections else {}) do
				if sec.page == page then
					table.insert(sections, sec)
				end
			end
			prefs.sections, prefs.lead, prefs.disabled = sections, if type(v.leads) == "table" then v.leads[page] else nil, nil
			for _, pg in (if type(v.pages) == "table" then v.pages else {}) do
				if pg.id == page and type(pg.disabled) == "string" then
					prefs.disabled = pg.disabled
				end
			end
		end
		H.shellBeat()
	end)
end

local function prefRow(id: string): any
	for _, sec in (if prefs then prefs.sections else {}) do
		for _, r in sec.rows do
			if r.id == id then
				return r
			end
		end
	end
	return nil
end

-- Runs row id's write argv (or `task run`, task given) in its page's repo, then reads the page again; a failure is the
-- row's warning. after runs on a success.
local function prefRun(id: string, argv: { string }, wait: number, what: string, after: (() -> ())?)
	local page = prefs.page
	local function settle(why: string?)
		if not (prefs and prefs.page == page) then
			return
		end
		prefs.saving[id], prefs.runs[id] = nil, nil
		prefs.warn[id] = why
		if not why and after then
			after()
		end
		readPrefs(page)
		H.shellBeat()
	end
	if what == "roundhouse task run" then
		prefs.runs[id] = true
	else
		prefs.saving[id] = true
	end
	prefs.warn[id] = nil
	local ok, err = pcall(H.roundhouse, argv, if page == "global" then H.HOME else page, wait, function(res: any)
		settle(if res.status == 0 then nil else H.failureText(res, what, wait))
	end)
	if not ok then
		settle(tostring(err))
	end
end

local function prefAction(state: any, cx: BlockCx, req: any)
	local op, id = req.op, req.id
	if op == "read" then
		local page = req.page
		if page == "global" or (type(page) == "string" and H.section(state, page) and H.section(state, page).listed) then
			readPrefs(page)
		else
			said(cx, "That project is no longer listed")
		end
		return
	end
	local r = if type(id) == "string" then prefRow(id) else nil
	if not r or r.disabled or prefs.saving[id] or prefs.runs[id] then
		said(cx, "That setting can't change now")
		return
	end
	local Settings = H.Settings
	local key, dir = string.match(id, "^([^@]+)@(.+)$")
	local value = if type(req.value) == "string" then req.value else nil
	local c = r.control or {}
	local st = { drafts = {} }
	if op == "set" and value and #value <= VALUE and not r.draft and c.k ~= "action" and c.k ~= "long" then
		if key == "name" then
			H.Names.rename(cx, dir :: string, H.trim(value))
			readPrefs(prefs.page)
		elseif r.swaps then
			local argv = r.swaps[value]
			if argv then
				prefRun(id, Settings.argv(st, argv), 30000, "roundhouse config")
			end
		else
			prefRun(id, Settings.argv(st, if c.k == "choice" and value == "" then r.unset else r.set, value), 30000, "roundhouse config")
		end
	elseif op == "reset" and r.changed and key == "name" then
		H.Names.rename(cx, dir :: string, "")
		readPrefs(prefs.page)
	elseif op == "reset" and r.changed and r.unset then
		prefRun(id, Settings.argv(st, r.unset), 30000, "roundhouse config")
	elseif op == "act" and c.k == "action" then
		local drafts = if type(req.drafts) == "table" then req.drafts else {}
		for _, need in r.needs or {} do
			local d = drafts[need]
			if type(d) ~= "string" or H.trim(d) == "" or #d > VALUE then
				said(cx, "Fill in what it needs first")
				return
			end
			st.drafts[need] = d
		end
		if c.act == "restart" then
			H.press(state, cx, dir :: string, "restart")
		elseif c.act == "restart-all" then
			H.allAction(state, cx, "restart")
		elseif c.act == "task-run" and type(r.task) == "string" then
			local wait = if type(r.wait) == "number" then r.wait else 600000
			prefRun(id, { "task", "run", r.task }, wait, "roundhouse task run")
		elseif r.run then
			prefRun(id, Settings.argv(st, r.run), 30000, "roundhouse config")
		end
	else
		said(cx, "That setting can't change now")
	end
end

function H.shellAction(state: any, cx: BlockCx, req: any)
	if not state.data then
		state.pendingShell = req
		return
	end
	local kind, dir, act = req.kind, req.dir, req.act
	local s = if type(dir) == "string" then H.section(state, dir) else nil
	local function no()
		cx:toast("info", "That loop no longer offers it", "The dashboard shows what Roundhouse offers now")
	end
	if kind == "proj" then
		projAction(state, cx, req)
	elseif kind == "pref" then
		prefAction(state, cx, req)
	elseif kind == "ctl" and s and type(act) == "string" then
		if not offers(s, act) then
			no()
		elseif act == "unwant" then
			H.unwant(s.dir)
		elseif H.choice(s, act) then
			H.control(state, cx, s.dir, act)
		else
			no() -- Stop itself: the shell sends the choice it asked for
		end
	elseif kind == "all" and type(act) == "string" then
		if act == "stop" or act == "stop-now" then
			state.confirm = { all = true, act = act } -- the shell asked, as Stop all's modal does
		end
		H.allAction(state, cx, act)
	elseif (kind == "start" or kind == "retry-start") and s then
		local n = if kind == "start" then count(req.slots) else H.slotsOf(s.dir)
		if not (n and offers(s, kind)) then
			no()
		else
			state.starts[s.dir] = { slots = n }
			H.start(state, cx, s.dir)
		end
	elseif kind == "slots" and s then
		local n = count(req.slots)
		if not (n and s.live) then
			no()
		elseif n ~= s.live.slots then
			state.liveSlots[s.dir] = n
			H.setSlots(state, cx, s.dir)
		end
	elseif kind == "preview" then
		local n = count(req.slots)
		local key = if s and s.live then s.live.key else "" -- a running loop's: its preview follows it (shellFollow)
		if not (s and n) then
			preview = nil
		elseif not (preview and preview.dir == s.dir and preview.slots == n and preview.key == key and not preview.error) then
			runPreview(s.dir, n, key)
		end
	else
		no() -- a project no longer listed, or a request of no known kind
	end
	H.shellBeat()
	cx:render()
end
