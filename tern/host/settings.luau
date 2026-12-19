--!strict
-- The Settings page's reads and writes: `roundhouse config view` and the argv of a row's write. What the page shows is
-- settingsView's (src/config/settings.ts). A page is one holder (Prefs.new): the dashboard keeps one for "global", each
-- Project block one for its project's dir (project.luau); shell.luau's prefAction hands a request to it. A write carries
-- the `rev` the UI bound it to (req.rev: the row's when its draft was first edited, Remove's at its first press) as
-- `--rev`, so the CLI refuses it when what it writes changed since; the UI keeps the draft and rebinds it.
local Base = require("./base")
local Config: any = {}
local trim = Base.trim
local Names = Base.Names
local failureText = Base.failureText
local roundhouse = Base.roundhouse

local HOME = tern.getenv("HOME") or "/"

-- `roundhouse config view` of the user config and dirs' projects (the projects' names as --names), in HOME: done(its
-- answer) or done(nil, why it failed).
local function configView(dirs: { string }, done: (any, string?) -> ())
	local args = { "config", "view" }
	local names = Names.arg()
	if names then
		table.insert(args, "--names")
		table.insert(args, names)
	end
	for _, dir in dirs do
		table.insert(args, dir)
	end
	roundhouse(args, HOME, 30000, function(r)
		local ok, v = pcall(tern.json.decode, r.stdout or "")
		if r.status == 0 and ok and type(v) == "table" then
			done(v, nil)
		else
			done(nil, failureText(r, "roundhouse config view", 30000))
		end
	end)
end

local Settings = {}

-- The argv a row's write runs, from settingsView's (src/config/settings.ts says its parts): value fills a { value } part, as
-- typed (with no value the part stays, for a later fill: a `then` row's set); a { draft } part is that draft's text,
-- trimmed (JSON-encoded with json). rev goes in as `--rev <rev>` after `config set|unset`.
function Settings.argv(st: any, argv: { any }, value: string?, rev: string?): { any }
	local function part(p: any): any
		if type(p) == "string" then
			return p
		elseif p.value then
			return value or p
		end
		local t = trim(st.drafts[p.draft] or "")
		return if p.json then tern.json.encode(t) else t
	end
	local out = {}
	for _, a in argv do
		if type(a) == "table" and a[1] ~= nil then
			local s = ""
			for _, p in a do
				s ..= part(p)
			end
			table.insert(out, s)
		else
			table.insert(out, part(a))
		end
	end
	if rev then
		table.insert(out, 3, "--rev")
		table.insert(out, 4, rev)
	end
	return out
end

-- ── a page's holder ────────────────────────────────────────────────────────────────────────────────────────────────
local Prefs = {}
local TEXT, LINE, VALUE = 120, 400, 4096 -- every text the UI gets is bounded

local function cap(s: any, n: number?): string?
	if type(s) ~= "string" then
		return nil
	end
	local max = n or TEXT
	return if #s > max then string.sub(s, 1, max - 3) .. "..." else s
end

-- A holder for page ("global" or a project's dir): { page, seq, asked, busy, error, lead, disabled, sections (config view's,
-- argv kept), warn, saving, runs, beat (draws whatever shows it), closed }.
local holders: { [any]: boolean } = setmetatable({}, { __mode = "k" }) :: any -- every holder, so a write can refresh the others
function Prefs.new(page: string, beat: () -> ()): any
	local p = { page = page, seq = 0, sections = {}, warn = {}, saving = {}, runs = {}, beat = beat }
	holders[p] = true
	return p
end

-- Reads the page again; what it held stays shown (and its warnings) while it reads. Only the latest read's answer is kept.
function Prefs.read(p: any)
	p.seq += 1
	local seq = p.seq
	p.asked, p.busy = true, true
	configView(if p.page == "global" then {} else { p.page }, function(v, err)
		if p.seq ~= seq or p.closed then
			return
		end
		p.busy, p.error = false, err
		if v then
			local sections = {}
			for _, sec in (if type(v.sections) == "table" then v.sections else {}) do
				if sec.page == p.page then
					table.insert(sections, sec)
				end
			end
			p.sections, p.lead, p.disabled = sections, if type(v.leads) == "table" then v.leads[p.page] else nil, nil
			for _, pg in (if type(v.pages) == "table" then v.pages else {}) do
				if pg.id == p.page and type(pg.disabled) == "string" then
					p.disabled = pg.disabled
				end
			end
		end
		p.beat()
	end)
end

function Prefs.row(p: any, id: string): any
	for _, sec in p.sections do
		for _, r in sec.rows do
			if r.id == id then
				return r
			end
		end
	end
	return nil
end

-- Runs row id's write argv (or `task run`) in its page's repo (Global's in HOME), then reads the page again; a failure is the
-- row's warning.
local function run(p: any, id: string, argv: { string }, wait: number, what: string)
	local function settle(why: string?)
		if p.closed then
			return
		end
		p.saving[id], p.runs[id] = nil, nil
		p.warn[id] = why
		Prefs.read(p)
		for o in holders do -- another pane on this page, read before: its rows (and a task swap's whole-task argv) are stale now
			if o ~= p and o.page == p.page and o.asked and not o.closed then
				Prefs.read(o)
			end
		end
		p.beat()
	end
	if what == "roundhouse task run" then
		p.runs[id] = true
	else
		p.saving[id] = true
	end
	p.warn[id] = nil
	local ok, err = pcall(roundhouse, argv, if p.page == "global" then HOME else p.page, wait, function(res: any)
		settle(if res.status == 0 then nil else failureText(res, what, wait))
	end)
	if not ok then
		settle(tostring(err))
	end
end

-- A row's write: req { op: set (id, value: the row's own write, its `swaps` choice, a choice's Not set its unset), reset (id:
-- its unset) or act (id, drafts: an action row, its `needs` filled from drafts) }. said(text) tells why nothing ran; ctl
-- runs the loop controls the page's Restart rows stand for: restart(dir) and restartAll().
function Prefs.write(p: any, req: any, said: (string) -> (), ctl: any)
	local op, id = req.op, req.id
	local r = if type(id) == "string" then Prefs.row(p, id) else nil
	if not r or r.disabled or p.saving[id] or p.runs[id] then
		said("That setting can't change now")
		return
	end
	local dir = string.match(id, "^[^@]+@(.+)$")
	local value = if type(req.value) == "string" then req.value else nil
	local rev = if type(req.rev) == "string" and req.rev ~= "" then req.rev else nil
	local c = r.control or {}
	local st = { drafts = {} }
	if op == "set" and value and #value <= VALUE and not r.draft and c.k ~= "action" and c.k ~= "long" then
		if r.swaps then
			local argv = r.swaps[value]
			if argv then
				run(p, id, Settings.argv(st, argv, nil, rev), 30000, "roundhouse config")
			end
		else
			run(p, id, Settings.argv(st, if c.k == "choice" and value == "" then r.unset else r.set, value, rev), 30000, "roundhouse config")
		end
	elseif op == "reset" and r.changed and r.unset then
		run(p, id, Settings.argv(st, r.unset, nil, rev), 30000, "roundhouse config")
	elseif op == "act" and c.k == "action" then
		local drafts = if type(req.drafts) == "table" then req.drafts else {}
		for _, need in r.needs or {} do
			local d = drafts[need]
			if type(d) ~= "string" or trim(d) == "" or #d > VALUE then
				said("Fill in what it needs first")
				return
			end
			st.drafts[need] = d
		end
		if c.act == "restart" and dir == p.page and p.page ~= "global" then
			ctl.restart(dir)
		elseif c.act == "restart-all" and p.page == "global" then
			ctl.restartAll()
		elseif c.act == "task-run" and type(r.task) == "string" then
			run(p, id, { "task", "run", r.task }, if type(r.wait) == "number" then r.wait else 600000, "roundhouse task run")
		elseif r.run then
			run(p, id, Settings.argv(st, r.run, nil, rev), 30000, "roundhouse config")
		end
	else
		said("That setting can't change now")
	end
end

-- A settings row as the UI draws it: no argv; reset when its scope's file sets it. Too long a value is shown, not edited.
local function rowOf(p: any, r: any): any
	local c = table.clone(r.control or {})
	if type(c.value) == "string" and #c.value > VALUE then
		c.k, c.value = "long", cap(c.value)
	end
	c.placeholder = cap(c.placeholder)
	return { id = r.id, label = cap(r.label), hint = cap(r.hint, LINE), changed = r.changed == true, defaultLabel = cap(r.defaultLabel), control = c, rev = if type(r.rev) == "string" then r.rev else nil,
		disabled = r.disabled, draft = r.draft == true, needs = r.needs, confirm = r.confirm, task = r.task,
		reset = r.changed == true and r.unset ~= nil, warning = cap(p.warn[r.id], LINE), saving = p.saving[r.id] == true, running = p.runs[r.id] == true }
end

-- The page as the model carries it ({ page, busy, error, lead, disabled, sections }; nil before the first read).
function Prefs.export(p: any): any
	if not p.asked then
		return nil
	end
	local sections = {}
	for _, s in p.sections do
		local rows = {}
		for _, r in s.rows do
			table.insert(rows, rowOf(p, r))
		end
		table.insert(sections, { id = s.id, title = cap(s.title), rows = rows })
	end
	return { page = p.page, busy = p.busy == true, error = cap(p.error, LINE), lead = cap(p.lead, LINE), disabled = cap(p.disabled, LINE), sections = sections }
end

Config.configView = configView
Config.Settings = Settings
Config.Prefs = Prefs
Config.HOME = HOME
return Config
