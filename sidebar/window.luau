--!strict
-- The roundhouse-sidebar window half. It mounts the package's UI entries in Tern's window slots (tern.ui.mount) and hands
-- them what to draw; the entries send back what was pressed, and this half acts on it.
-- - What they draw is one file: sidebar.json, which roundhouse's host half writes in its own data folder (the sibling of
--   this package's, `<state>/plugin-data/roundhouse/`) on every tower answer and outage, and again on its backstop
--   (host/watcher.luau): towerView's bounded `sidebar` summary and `at`, when it was written. Each window reads it on one
--   timer (READ_MS), whatever is mounted, and hands a mount a new model only when what it would draw changed; nothing
--   here polls per mount or supervises a loop, and only the preview's Issues tab starts a process (below).
-- - What the entries show (the model's `state`): "live"; "stale", when the file's `at` is older than STALE_S (the host half
--   stopped answering: Tern quit, roundhouse unloaded) and still drawn, saying how old; "missing", with no readable file
--   (roundhouse isn't installed or hasn't answered yet). An outage or partial read the tower itself reports is its head's.
-- - The sidebar (`sidebar` entry, slot sidebar.panel): Roundhouse: Toggle sidebar shows or hides it, and tern.kv `shown`
--   keeps the choice for every window: each window's read follows it (one already in that state does nothing), and a
--   window or a reload mounts it again while it's on. A mount that fails leaves it off in that window until the next toggle.
-- - The indicator (`indicator` entry, slot statusbar.widget): busy/slots and how many need you, in the status bar, on while
--   tern.kv `indicator` isn't false (Roundhouse: Toggle status bar indicator, every window's next read follows it). A press
--   opens the overview: the sidebar's program as the `overview` entry (model.popover, slot statusbar.popover), from the
--   same reads (Roundhouse: Quick overview does the same from the palette). Escape (with focus in it), a press outside or
--   the indicator again dismisses it and focus goes back to the pane that had it; a press on a row ends it, as the
--   press's own target takes focus. Opening it only mounts: it starts nothing and acts on nothing.
-- - While an indicator is mounted this half keeps a heartbeat file (indicator, in this package's data folder, the time it
--   was last written; 0 once it's gone): roundhouse's window half leaves its own status-line segment off while it's fresh,
--   so one status bar never shows the same loops twice.
-- - What a press does, checked against the file as it is now (an item, project or control the summary no longer lists says
--   so and opens nothing): a session or a waiting agent with a tab shows that tab (switching Tern session if needed); any
--   other item, a project, or a tab that's gone opens roundhouse's dashboard (the `roundhouse.loops` block) on that item's
--   selection or that project's page, in the open block (shown, switching Tern session if needed) or, with none open, a
--   new one given it as its argument; Dashboard opens its Overview. A project's Pause, Resume or Stop is that loop's
--   control as the dashboard offers it: it's handed to the dashboard, which presses it as its own button does (it checks
--   the loop still offers it, and Stop asks in its own modal), so nothing here confirms or stops a loop.
-- - The dashboard preview (`dashboard` entry, slot overlay.modal): the native dashboard shell, offered only while
--   ROUNDHOUSE_PREVIEW=1 (the isolated smoke harness sets it; until the dashboard moves to a UI entry, roundhouse's own
--   `loops` block stays the dashboard). Roundhouse: Dashboard preview mounts it or takes it down. What it draws is shell.json,
--   which roundhouse's host half writes beside sidebar.json (towerView's bounded `shell`, and `work`: what its controls
--   run there), read on the same timer only while it's mounted, at most SHELL_READ bytes (a bigger file reads as none),
--   and handed over with a rev, the count of models handed, only when what it would draw changed. Its navigation (entry,
--   tab, rail width) is kept in tern.kv `dashboard` as it moves, checked against what's listed, and a mount (in any window)
--   starts from it. What it sends is data, checked here (dashEvent): a nav naming nothing listed isn't kept; an open, a
--   retry or an act from a model since replaced (its rev isn't the last handed) is refused, saying so; an open checks its
--   target against the file as it is now and does what the sidebar's press does (openDash), then the preview goes; Retry
--   reads again and, still not live or failing, hands Retry to an open dashboard block, whose watcher starts again (none
--   open: it says to open it). An act (a loop control the preview already asked about) is checked against what the file
--   offers now (refusal) and handed to roundhouse's dashboard (request: an open block's `shell` action, else a new block
--   with it as its argument), which runs it as its own buttons do; the same one again while it's on its way is refused
--   (asked). A preview ask goes to an open block only (a read-only dry run there); with none, the preview says so.
--   Its Issues and Board tabs and issue sheet read the shown project's issues file and run `roundhouse issue` there (see "the
--   preview's Issues tab" below); its Sessions tab and session inspector read the shown project's sessions file and run
--   `tern close`, `roundhouse answer` or the evidence opener there on a press (see "the preview's Sessions tab"); its Needs
--   you inbox reads needs.json and opens a tab, an evidence folder, a stored proposal or kata's web UI on a press, handing
--   its answers to roundhouse's dashboard (see "the preview's Needs you inbox"): the only processes this half starts, and
--   only on what a tab shows or a press in it. Its Feed tab reads the shown project's feed file (see "the preview's Feed
--   tab") and runs nothing: an entry's issue opens on its Issues tab, as a selection there.
--   Its forms (Add project, a project's management, Settings: forms.luau) send proj and pref, a request as JSON, which is
--   checked against the file as it is now (projRefusal, prefRefusal: what's listed, set up or synced; the settings row
--   the host last read, its control's kind, choices and range) rather than the rev, and handed over the same way; a read,
--   or a refresh of Add project's choices, already on its way is dropped quietly.
-- - Entry points, while the preview takes them (preview mode, and Roundhouse: Dashboard preview takes entry points on: kv
--   `entries`): what would open roundhouse's dashboard on something opens the preview on it instead (goTo, which resolves
--   it against shell.json as it is now and hands the preview a `go`): the sidebar's and the popover's presses, and what
--   roundhouse's window half hands over in preview-go.json (its palette commands, the status-line segment,
--   roundhouse://issue links and the lenses' rows: goTick). The preview's own presses on a project or an item with no tab
--   move it in place either way; its Dashboard button still opens roundhouse's own block. Without them nothing changes.

local PANEL, IND, POP = "roundhouse", "roundhouse-indicator", "roundhouse-popover"
-- Scaled down with roundhouse's own periods by the tests (ROUNDHOUSE_TIME_SCALE).
local SCALE = tonumber(tern.getenv("ROUNDHOUSE_TIME_SCALE") or "") or 1
local READ_MS = 2000 * SCALE
-- Three of the host half's 10 s backstops, and a little: a file older than this was written by a host half that stopped.
local STALE_S = 35 * SCALE
-- The heartbeat's period: a third of what roundhouse's window half takes as fresh (STALE_S, the same 35 s there).
local BEAT_S = 10 * SCALE
-- The summary is bounded where it's made (towerView's sidebar); this bounds what a read takes whatever is there.
local MAX_BYTES = 256 * 1024
local DATA = string.match(tern.plugin.data, "^(.*)[/\\][^/\\]+[/\\]?$") or "."
local FILE = DATA .. "/roundhouse/sidebar.json"
local BEAT_FILE = tern.plugin.data .. "/indicator"
local BLOCK = "roundhouse.loops"
local DASH = "roundhouse-dashboard"
local SHELL_FILE = DATA .. "/roundhouse/shell.json"
-- towerView's SHELL_READ: the writer keeps the model under SHELL_BYTES (64 KiB of JSON; \u escapes at most triple it), so
-- a file past this was never one
local SHELL_READ = 256 * 1024
local PREVIEW = tern.getenv("ROUNDHOUSE_PREVIEW") == "1"
local RAIL_MIN, RAIL_MAX = 1200, 5000 -- the rail's share, in basis points (dashboard.luau's)

local panelMounted, panelFailed = false, false -- panelFailed: a mount that failed in this window: off until the next toggle
local indMounted, indFailed = false, false
local popMounted = false
local dashMounted = false
local dashSent: string? = nil -- the model last handed to the preview, without its rev
local rev = 0 -- models handed to the preview: an event names the one it was pressed on
local panelSent: string?, indSent: string?, popSent: string? = nil, nil, nil -- the models last handed to each mount
local before: number? = nil -- the pane that had focus when the popover opened
local beatAt = 0 -- os.time() of the last heartbeat written

local function get(key: string): any
	local ok, value = pcall(tern.kv.get, key) -- a torn kv.json raises; it retries on the next call
	return if ok then value else nil
end

-- Whether the preview takes the entry points (goTo): only in preview mode, while kv `entries` is on (Roundhouse: Dashboard
-- preview takes entry points), so the isolated harness can try either. ENTRIES_FILE says so to roundhouse's window half,
-- which hands its own entry points over only then (window.luau's toPreview).
local ENTRIES_FILE = tern.plugin.data .. "/entries"
local function routing(): boolean
	return PREVIEW and get("entries") == true
end

-- What a summary file says now: { state = "live" | "stale" | "missing", age (seconds since it was written), [field],
-- work (shell.json's: what the preview's controls run in roundhouse's host half, host/shell.luau) }.
local function readDoc(path: string, field: string, max: number): any
	local ok, text = pcall(tern.fs.read, path, max)
	local okJson, doc = false, nil
	if ok then
		okJson, doc = pcall(tern.json.decode, text)
	end
	if not okJson or type(doc) ~= "table" or type(doc[field]) ~= "table" or type(doc.at) ~= "number" then
		return { state = "missing" }
	end
	local age = math.max(0, os.time() - doc.at)
	return { state = if age > STALE_S then "stale" else "live", age = age, [field] = doc[field], work = if type(doc.work) == "table" then doc.work else nil }
end
local function read(): any
	return readDoc(FILE, "sidebar", MAX_BYTES)
end
local function readShell(): any
	return readDoc(SHELL_FILE, "shell", SHELL_READ)
end

-- "5 s", "3 min", "2 h": how long ago the file was written, for a stale one.
local function ago(s: number): string
	if s < 60 then
		return `{s} s`
	elseif s < 3600 then
		return `{s // 60} min`
	end
	return `{s // 3600} h`
end

-- The sidebar's model, and the popover's (the same, with popover): the read's state (and, stale, how old), and the summary.
local function modelOf(r: any, popover: boolean?): any
	return { state = r.state, age = if r.state == "stale" then ago(r.age) else nil, sidebar = r.sidebar, popover = popover }
end

-- The indicator's model: only what the status bar draws, so it changes (and is handed over) no more often than that does.
local function indicatorOf(r: any): any
	local s = r.sidebar
	if not s then
		return { state = r.state }
	end
	local t = s.totals
	return { state = r.state, loops = t.loops, busy = t.busy, slots = t.slots, needs = t.needs, projects = #s.projects, warn = s.head.stale or s.head.error ~= nil }
end

-- Shows pane's tab, switching to the Tern session it lives in first; false when its tab is gone.
local function focus(cx: WindowCx, pane: number): boolean
	local tab = cx.session:tab_of(pane)
	if not tab then
		return false
	end
	for _, s in cx.session:sessions() do
		if table.find(s.tabs, tab) then
			if not s.current then
				cx.sessions:switch(s.id)
			end
			break
		end
	end
	cx.layout:focus(pane)
	return true
end

local onEvent: (from: string, ev: any, cx: WindowCx) -> ()

-- Mounts entry `ui` in `slot` as mount `id` with `model`; whether it mounted. A mount that goes by itself says why: a
-- failed one is off in this window until its next toggle, a dismissed popover gives focus back.
local function mount(id: string, ui: string, slot: string, model: any, closed: (reason: string, cx: WindowCx) -> ()): boolean
	local ok, err = pcall(tern.ui.mount, id, {
		ui = ui,
		slot = slot,
		model = model,
		event = function(ev: any, cx: WindowCx)
			onEvent(id, ev, cx)
		end,
		closed = function(reason: string, why: string?, cx: WindowCx)
			if reason == "failed" then
				tern.log.warn(`roundhouse-sidebar: {id} failed`, why or "")
			end
			closed(reason, cx)
		end,
	})
	if not ok then
		tern.log.warn(`roundhouse-sidebar: can't mount {id}`, tostring(err))
	end
	return ok
end

-- The heartbeat: now while an indicator is mounted (written again every BEAT_S), 0 once it isn't. A write that fails
-- costs nothing but roundhouse's own segment staying.
local function beat(on: boolean)
	local now = os.time()
	if on and now - beatAt < BEAT_S then
		return
	end
	beatAt = if on then now else 0
	pcall(tern.fs.write, BEAT_FILE, tostring(if on then now else 0))
end

local function closePopover(cx: WindowCx?, restore: boolean)
	local was = popMounted
	if was then
		tern.ui.unmount(POP)
	end
	popMounted, popSent = false, nil
	local pane = before
	before = nil
	if restore and was and cx and pane then
		focus(cx, pane)
	end
end

local function openPopover(cx: WindowCx, r: any)
	local model = modelOf(r, true)
	before = cx.session:focused()
	popSent = tern.json.encode(model)
	popMounted = mount(POP, "overview", "statusbar.popover", model, function(reason: string, cx2: WindowCx)
		popMounted, popSent = false, nil
		local pane = before
		before = nil
		if reason == "dismissed" and pane then
			focus(cx2, pane)
		end
	end)
	if not popMounted then
		before, popSent = nil, nil
	end
end

-- ── the dashboard preview ──────────────────────────────────────────────────────────────────────────────────────────
-- Whether entry names something the preview can show in this shell: overview, needs, add (Add project), settings or a
-- listed project's dir.
local function listedEntry(shell: any, entry: string): boolean
	if entry == "overview" or entry == "needs" or entry == "add" or entry == "settings" then
		return true
	end
	for _, p in (if shell then shell.projects else {}) do
		if p.dir == entry then
			return true
		end
	end
	return false
end

-- The kept navigation (kv `dashboard`) as it holds against shell: an entry no longer listed is the Overview; keep, what
-- the preview keeps beside it (dashboard.luau's keep: selections, filters, drafts), as it was sent.
local function savedNav(shell: any): any
	local n = get("dashboard")
	if type(n) ~= "table" then
		return nil
	end
	return {
		entry = if type(n.entry) == "string" and listedEntry(shell, n.entry) then n.entry else "overview",
		tab = if type(n.tab) == "string" then n.tab else "",
		rail = if type(n.rail) == "number" then math.clamp(n.rail, RAIL_MIN, RAIL_MAX) else nil,
		keep = if type(n.keep) == "table" then n.keep else nil,
	}
end

-- Writes kv `dashboard` with fields replacing their own, the rest as kept.
local function setKept(fields: any)
	local n = get("dashboard")
	local t = if type(n) == "table" then table.clone(n) else {}
	for k, v in fields do
		t[k] = v
	end
	pcall(tern.kv.set, "dashboard", t)
end

-- A UTF-16 offset into text (the legacy block's cursors) as a byte offset (the preview's carets); past the end: nil.
local function byteCaret(text: string, units: any): number?
	if type(units) ~= "number" or units < 0 then
		return nil
	end
	local n = 0
	for at, cp in utf8.codes(text) do
		if n >= units then
			return at - 1
		end
		n += if cp >= 0x10000 then 2 else 1
	end
	return if n >= units then #text else nil
end

-- The legacy dashboard block's save (shell.json's work.legacy, host/shell.luau's H.saveOf: scope, view, sel, drafts,
-- cursors, askAt) as the preview's kept navigation, for a preview that keeps none of its own yet: scope "all" the Overview
-- (Needs you on its view needs), a listed project its page on that view's tab; the selection where that tab keeps one
-- (an Issues or Board row's issue id); each draft where the preview keeps it (a Needs you row's by its id, a running
-- session's answer by its project and row, an issue's comment by its project and id), its cursor a byte caret.
local function migrate(shell: any, L: any, rail: number?): any
	local entry, tab = "overview", ""
	local function dirOf(scope: any): any
		for _, p in (if shell then shell.projects else {}) do
			if p.dir == scope then
				return p
			end
		end
		return nil
	end
	local p = dirOf(L.scope)
	if L.scope == "all" and L.view == "needs" then
		entry = "needs"
	elseif p then
		entry = p.dir
		for _, t in p.tabs do
			tab = if t.id == L.view then t.id else tab
		end
	end
	local keep: any = { needs = { ui = {}, drafts = {} }, sessions = {}, answers = {}, issues = {}, comments = {} }
	local sel = if type(L.sel) == "string" then L.sel else nil
	if sel and entry == "needs" then
		keep.needs.ui.all = { sel = sel, open = true, filter = "all" }
	elseif sel and p and tab == "needs" then
		keep.needs.ui[p.dir] = { sel = sel, open = true, filter = "all" }
	elseif sel and p and tab == "sessions" then
		keep.sessions[p.dir] = { sel = sel, open = true }
	elseif sel and p and (tab == "issues" or tab == "board") then
		local id = string.match(sel, "^issue .- (%S+)$")
		keep.issues[p.dir] = if id then { sel = id, open = true } else nil
	end
	local cursors = if type(L.cursors) == "table" then L.cursors else {}
	local askAt = if type(L.askAt) == "table" then L.askAt else {}
	for key, text in (if type(L.drafts) == "table" then L.drafts else {}) do
		if type(key) == "string" and type(text) == "string" and text ~= "" then
			local caret, ask = byteCaret(text, cursors[key]), if type(askAt[key]) == "string" then askAt[key] else nil
			local cdir, cid = string.match(key, "^comment issue (.-) (%S+)$")
			if cdir then
				keep.comments[cdir .. "\n" .. cid] = { text = text, caret = caret }
			elseif string.sub(key, 1, 4) == "run " then
				for _, q in (if shell then shell.projects else {}) do
					for _, x in q.sessions do
						if x.id == key then
							keep.answers[q.dir .. "\n" .. key] = { text = text, caret = caret, ask = ask }
						end
					end
				end
			else
				keep.needs.drafts[key] = { text = text, caret = caret, ask = ask }
			end
		end
	end
	return { entry = entry, tab = tab, rail = rail, keep = keep }
end

-- ── the preview's Issues tab and issue sheet ────────────────────────────────────────────────────────────────────────
-- What the Issues and Board tabs draw is their project's issues-<key>.json (towerView's shellIssues, which roundhouse's
-- host half writes beside shell.json for each listed project; shell.json's project names its key), read on the same timer
-- only while the preview is on one of those tabs, at most ISSUE_READ bytes (a bigger or torn file reads as none). The sheet's detail and
-- its writes run `roundhouse issue` (the block's sheet's command, with its validation: a locked label, an empty comment)
-- in that project's folder: read (`<id> --json`, again whenever the file shows the issue updated since; an answer older
-- than the last read asked of it is dropped), `comment -m`, `label add|rm` and `--labels`. The tool is roundhouse's own:
-- the sibling package's bin (as DATA is its data's sibling), else, from a checkout, the repo's. Nothing here reads the
-- queue or claims anything: the rows, their queue places and held reasons are the host half's file.
local ISSUE_READ = 512 * 1024 -- towerView's ISSUE_READ
-- The detail handed over is bounded: its body's first DETAIL_BODY bytes, its last DETAIL_COMMENTS comments (earlier: how
-- many before them), each its first DETAIL_COMMENT bytes, its first DETAIL_FILES attachments.
local DETAIL_BODY, DETAIL_COMMENT, DETAIL_COMMENTS, DETAIL_FILES = 16 * 1024, 2 * 1024, 24, 100
local LOCKED = { -- the labels roundhouse sets itself, which `roundhouse issue label` refuses too (src/issue.js's)
	acceptance = "acceptance marks an acceptance criterion of its parent: planning sets it",
	source = "source marks a tracker ticket's mirror: the sync sets it",
}
local here: any = {} -- where the open preview is ({ entry, tab }: its nav), which says what file it reads
local want: any = nil -- { dir, issue }: the issue selected in its Issues tab
-- by dir .. "\n" .. issue: { seq (reads asked), busy, updated (the row's when asked), data, error, post, label }; post and
-- label are the last comment's and label change's { seq (the entry's), state: busy | done | failed, error }
local details: { [string]: any } = {}
local labelNames: { [string]: { string } } = {} -- each project's label names, once Add label asked for them
local dashSync: (r: any?) -> ()
-- where an entry point last asked the open preview to go ({ seq, entry, tab?, sel?, confirm? }: dashboard.luau's follow),
-- handed over in its model until the preview goes; goSeq counts them
local goNow: any = nil
local goSeq = 0
local goTo: (cx: WindowCx, args: { string }) -> ()
local request: (cx: WindowCx, req: any) -> ()

local function trim(s: string): string
	return string.match(s, "^%s*(.-)%s*$") or ""
end

-- The daemon's PATH isn't the login shell's: bun's and kata's usual homes first (as roundhouse's host half's, shortened).
local PATH = (function(): string
	local windows = tern.runtime.os == "windows"
	local sep, slash = if windows then ";" else ":", if windows then "\\" else "/"
	local home = tern.getenv(if windows then "USERPROFILE" else "HOME") or ""
	local dirs = { `{home}{slash}.bun{slash}bin` }
	if not windows then
		table.insert(dirs, home .. "/.local/bin")
	end
	table.insert(dirs, tern.getenv("PATH") or "")
	if not windows then
		table.insert(dirs, "/opt/homebrew/bin")
		table.insert(dirs, "/usr/local/bin")
	end
	return table.concat(dirs, sep)
end)()

-- Why process result r (what, run with a timeout of ms) failed: killed at its timeout, else its stderr, else its status.
local function failureText(r: any, what: string, ms: number): string
	if r.timed_out then
		return `{what} timed out after {math.round(ms / 1000)} s`
	end
	return trim(if (r.stderr or "") ~= "" then r.stderr else `{what} exited {r.status}`)
end

-- roundhouse's tool: the sibling package's bin, else (a checkout, where this package is its sidebar/) the repo's.
local function toolPath(): string?
	local parent = string.match(tern.plugin.dir, "^(.*)[/\\][^/\\]+[/\\]?$") or "."
	for _, p in { parent .. "/roundhouse/bin/roundhouse", tern.plugin.dir .. "/../bin/roundhouse" } do
		local ok, there = pcall(tern.fs.exists, p)
		if ok and there then
			return p
		end
	end
	return nil
end

-- Runs `bun <roundhouse> <args>` in dir; done hears the process result, or (on the next tick) why it couldn't start.
local function tool(args: { string }, dir: string, ms: number, done: (any) -> ())
	local bin = toolPath()
	local why = if bin then nil else "roundhouse isn't installed beside the sidebar"
	if bin then
		local argv = { "bun", bin }
		for _, a in args do
			table.insert(argv, a)
		end
		local ok, err = pcall(tern.process.run, argv, { cwd = dir, env = { PATH = PATH }, timeout_ms = ms }, function(r: any)
			done(r)
		end)
		why = if ok then nil else tostring(err)
	end
	if why then
		tern.timer(0, function()
			done({ status = 127, stdout = "", stderr = why })
		end)
	end
end

local function projectIn(shell: any, dir: string): any
	for _, p in (if shell then shell.projects else {}) do
		if p.dir == dir then
			return p
		end
	end
	return nil
end

-- dir's `kind` file (issues or sessions) as it is now (nil: none yet, torn or past max), and its project (nil: not listed).
local function readProjectFile(shell: any, dir: string, kind: string, max: number, field: string): (any, any)
	local p = projectIn(shell, dir)
	if not (p and type(p.issues) == "string" and string.match(p.issues, "^%x+$")) then
		return nil, nil
	end
	local ok, text = pcall(tern.fs.read, `{DATA}/roundhouse/{kind}-{p.issues}.json`, max)
	local okJson, v = false, nil
	if ok then
		okJson, v = pcall(tern.json.decode, text)
	end
	return if okJson and type(v) == "table" and type(v[field]) == "table" then v else nil, p
end

local function readIssues(shell: any, dir: string): (any, any)
	return readProjectFile(shell, dir, "issues", ISSUE_READ, "rows")
end

local function rowOf(view: any, issue: string): any
	for _, r in (if view then view.rows else {}) do
		if r.issue == issue then
			return r
		end
	end
	return nil
end

-- s's first n bytes, never splitting a character, an ellipsis saying it was cut.
local function cut(s: any, n: number): string
	if type(s) ~= "string" then
		return ""
	elseif #s <= n then
		return s
	end
	local i = n
	while i > 0 and bit32.band(string.byte(s, i + 1) or 0, 0xC0) == 0x80 do
		i -= 1
	end
	return string.sub(s, 1, i) .. "…"
end

-- `roundhouse issue --json`'s answer, bounded for the model.
local function bounded(v: any): any
	local out = table.clone(v)
	local comments = if type(v.comments) == "table" then v.comments else {}
	local from = math.max(1, #comments - DETAIL_COMMENTS + 1)
	out.comments = {}
	for i = from, #comments do
		local c = comments[i]
		if type(c) == "table" then
			table.insert(out.comments, { author = c.author, at = c.at, body = cut(c.body, DETAIL_COMMENT) })
		end
	end
	out.earlier, out.body = from - 1, cut(v.body, DETAIL_BODY)
	local files = if type(v.attachments) == "table" then v.attachments else {}
	out.attachments = table.move(files, 1, math.min(#files, DETAIL_FILES), 1, {})
	return out
end

-- Reads issue's detail in dir again (its row's updated, as asked); what's shown stays while it reads, a failure
-- replaces it with why.
local function readDetail(dir: string, issue: string, updated: any)
	local k = dir .. "\n" .. issue
	local d = details[k] or { seq = 0 }
	details[k] = d
	d.seq += 1
	local seq = d.seq
	d.busy, d.updated, d.error = true, updated, nil
	tool({ "issue", issue, "--json" }, dir, 30000, function(res: any)
		if d.seq ~= seq then
			return -- a later read was asked since: this answer is stale
		end
		d.busy = false
		local ok, v = pcall(tern.json.decode, res.stdout or "")
		if res.status == 0 and ok and type(v) == "table" then
			d.data = bounded(v)
		else
			d.data, d.error = nil, failureText(res, "roundhouse issue", 30000)
		end
		dashSync()
	end)
end

-- The Issues and Board tabs' part of the model, while the preview is on one of a listed project's: { dir, view (its
-- file, nil when none reads), detail (the selected issue's, while its row is listed: { issue, busy, data, error, post,
-- label, names }) }.
-- A selected issue's detail is read when it isn't yet, or its row shows it updated since.
local function issuesModel(shell: any): any
	if (here.tab ~= "issues" and here.tab ~= "board") or type(here.entry) ~= "string" then
		return nil
	end
	local view, p = readIssues(shell, here.entry)
	if not p then
		return nil
	end
	local m: any = { dir = p.dir, view = view }
	local r = if want and want.dir == p.dir then rowOf(view, want.issue) else nil
	if r then
		local k = p.dir .. "\n" .. r.issue
		local d = details[k]
		-- read when it isn't yet, or the row shows it updated since it was asked (even mid-read: that answer may predate it)
		if not (d and d.updated == r.updated and (d.busy or d.data or d.error)) then
			readDetail(p.dir, r.issue, r.updated)
			d = details[k]
		end
		m.detail = { issue = r.issue, busy = d.busy, data = d.data, error = d.error, post = d.post, label = d.label, names = labelNames[p.dir] }
	end
	return m
end
-- ── the preview's Sessions tab and session inspector ─────────────────────────────────────────────────────────────────
-- What the Sessions tab draws is its project's sessions-<key>.json (towerView's shellSessions, beside the issues file),
-- read on the same timer only while the preview is on that tab, at most SESSION_READ bytes (a bigger or torn file reads as
-- none). What it runs, each only on a press there and checked against that file as it is now (sessionEvent): `tern close
-- <pane>` for a confirmed Stop session (as the block's), `roundhouse answer <run> --ask <ask> -m <text>` for a live answer
-- (the block's command: it checks the question again), the evidence folder's opener, a session's tab shown, and the
-- clipboard for a reviewed diagnostic report.
local SESSION_READ = 768 * 1024 -- towerView's SESSION_READ
-- what this half runs for a session, by dir .. "\n" .. row id: stop ({ state: busy | failed, error }), answer ({ seq (the
-- entry's), state: busy | done | failed, error })
local acts: { [string]: any } = {}

local function readSessions(shell: any, dir: string): (any, any)
	return readProjectFile(shell, dir, "sessions", SESSION_READ, "rows")
end

-- The Sessions tab's part of the model, while the preview is on a listed project's: { dir, view (its file, nil when none
-- reads), acts (by row id: what runs for it here, acts') }.
local function sessionsModel(shell: any): any
	if here.tab ~= "sessions" or type(here.entry) ~= "string" then
		return nil
	end
	local view, p = readSessions(shell, here.entry)
	if not p then
		return nil
	end
	local listed = {}
	for _, x in (if view then view.rows else {}) do
		listed[x.id] = true
	end
	for _, x in (if view and type(view.recent) == "table" then view.recent.rows else {}) do
		listed[x.id] = true
	end
	local mine = {}
	for k, a in table.clone(acts) do
		local dir, id = string.match(k, "^(.-)\n(.*)$")
		if dir == p.dir and view and not listed[id] then
			acts[k] = nil -- its session is gone from both lists: what ran for it is over
		elseif dir == p.dir then
			mine[id] = a
		end
	end
	return { dir = p.dir, view = view, acts = mine }
end
-- ── the preview's Needs you inbox ───────────────────────────────────────────────────────────────────────────────────
-- What the inbox draws is needs.json (towerView's shellNeeds: every scope's filters, the rows and each one's target), which
-- roundhouse's host half writes beside shell.json, read on the same timer only while the preview shows a Needs you page
-- (the Overview's, or a project's tab: its scope), at most NEED_READ bytes (a bigger or torn file reads as none). What a
-- press there does is checked against that file as it is now (needEvent): Show tab, Evidence and Open issue run here, as
-- the Sessions tab's do; a reply, Approve, Reject, Unblock with agent, Walk me through all and Plan with agent are handed
-- to roundhouse's dashboard as a `need` request (request, below), which runs them with the block's own code
-- (host/shell.luau), their outcome back in shell.json's work.needs.
local NEED_READ = 1536 * 1024 -- towerView's NEED_READ
local NEED_FILE = DATA .. "/roundhouse/needs.json"
local REPLY = 32 * 1024 -- the longest answer a request sends (host/shell.luau's bound)

local function readNeeds(): any
	local ok, text = pcall(tern.fs.read, NEED_FILE, NEED_READ)
	local okJson, v = false, nil
	if ok then
		okJson, v = pcall(tern.json.decode, text)
	end
	return if okJson and type(v) == "table" and type(v.rows) == "table" and type(v.targets) == "table" and type(v.inbox) == "table" then v else nil
end

-- The Needs you page's part of the model, while the preview shows one: { scope ("all" or a listed project's dir), view
-- (the file, nil when none reads) }.
local function needsModel(shell: any): any
	local scope = if here.entry == "needs" then "all" elseif here.tab == "needs" and type(here.entry) == "string" and projectIn(shell, here.entry) then here.entry else nil
	return if scope then { scope = scope, view = readNeeds() } else nil
end


-- ── the preview's Feed tab ──────────────────────────────────────────────────────────────────────────────────────────
-- What the Feed tab draws is its project's feed-<key>.json (towerView's shellFeed, beside the issues file), read on the
-- same timer only while the preview is on that tab, at most FEED_READ bytes. A read that fails (torn mid-write, past
-- FEED_READ) hands over the project's last good one marked stale, so the tab keeps what it showed and says so until a
-- read succeeds again; with none yet it reads as none.
local FEED_READ = 512 * 1024 -- towerView's FEED_READ
local feedKept: { [string]: any } = {} -- each project's last good feed file, by dir, while the preview is open

-- The Feed tab's part of the model, while the preview is on a listed project's: { dir, view (its file, nil when none
-- reads), stale (the view is the last good read, not this one) }.
local function feedModel(shell: any): any
	if here.tab ~= "feed" or type(here.entry) ~= "string" then
		return nil
	end
	local view, p = readProjectFile(shell, here.entry, "feed", FEED_READ, "rows")
	if not p then
		return nil
	elseif view then
		feedKept[p.dir] = view
		return { dir = p.dir, view = view }
	end
	return { dir = p.dir, view = feedKept[p.dir], stale = if feedKept[p.dir] then true else nil }
end

-- Requests handed to roundhouse's dashboard and not yet seen there: { [target .. " " .. act]: os.time() }, target a dir or
-- "*" for an all-action. One is dropped once the model changes (the host took it, or it ran) or after ASKED_S; while it's
-- held the same request is refused and the preview draws its button busy.
local asked: { [string]: number } = {}
local ASKED_S = 10
-- The preview's launch preview when no dashboard is open to run it: { dir, slots, nohost = true }.
local noHost: any = nil

-- The preview's model: the read's state and age, the shell, work (with noHost's preview in place of the host's) and, unless
-- bare, pending ({ [target]: act }: what asked holds), issues (the Issues tab's), sessions (the Sessions tab's) and feed
-- (the Feed tab's): window-local, so not in the bare model whose change drops what asked holds.
local function dashModelOf(r: any, bare: boolean?): any
	local pending = {}
	for k in (if bare then {} else asked) do
		local target, act = string.match(k, "^(.-) (%S+)$")
		if target then
			pending[target] = act
		end
	end
	local work = r.work
	if noHost then
		work = table.clone(work or {})
		work.preview = noHost
	end
	return { state = r.state, age = if r.state == "stale" then ago(r.age) else nil, shell = r.shell, work = work, pending = if bare then nil else pending,
		issues = if bare then nil else issuesModel(r.shell), sessions = if bare then nil else sessionsModel(r.shell), feed = if bare then nil else feedModel(r.shell),
		needs = if bare then nil else needsModel(r.shell), go = if bare then nil else goNow }
end

local dashBase: string? = nil -- the last read's model without pending: a change drops what asked holds

-- Hands the preview what it would draw now, when that changed, under the next rev.
function dashSync(r: any?)
	if not dashMounted then
		return
	end
	local read = r or readShell()
	local base = tern.json.encode(dashModelOf(read, true))
	local now = os.time()
	for k, at in asked do
		if base ~= dashBase or now - at >= ASKED_S then
			asked[k] = nil -- the model moved on (the host took it, or it ran), or nothing came of it
		end
	end
	dashBase = base
	local model = dashModelOf(read)
	local text = tern.json.encode(model)
	if text ~= dashSent then
		dashSent = text
		rev += 1
		model.rev = rev
		tern.ui.update(DASH, model)
	end
end

local function closeDash()
	if dashMounted then
		tern.ui.unmount(DASH)
	end
	dashMounted, dashSent, dashBase, noHost, want, goNow = false, nil, nil, nil, nil, nil
	table.clear(asked)
	table.clear(feedKept)
end

-- Mounts the preview on what's kept (savedNav; with nothing kept of its own yet, the legacy block's save migrated), the
-- issue a kept selection names on an Issues or Board tab read; with cx (the command's), what a kept Add project or
-- Settings page reads asked too, as their entries ask when they open (a mount can't send).
local function openDashboard(cx: WindowCx?)
	local r = readShell()
	local nav = savedNav(r.shell)
	if not (nav and nav.keep) and r.shell and type(r.work) == "table" and type(r.work.legacy) == "table" then
		nav = migrate(r.shell, r.work.legacy, nav and nav.rail)
	end
	-- the bundle opens a project on Sessions when nothing kept says otherwise (dashboard.luau's nav); a go keeps the issue
	-- it selects (goTo)
	here = { entry = nav and nav.entry, tab = if nav and nav.tab ~= "" then nav.tab else "sessions" }
	if not goNow then
		local k = nav and nav.keep and type(nav.keep.issues) == "table" and nav.keep.issues[here.entry]
		want = if (here.tab == "issues" or here.tab == "board") and type(k) == "table" and type(k.sel) == "string" then { dir = here.entry, issue = k.sel } else nil
	end
	local model = dashModelOf(r)
	dashSent, dashBase = tern.json.encode(model), tern.json.encode(dashModelOf(r, true))
	rev += 1
	model.rev, model.nav = rev, nav
	dashMounted = mount(DASH, "dashboard", "overlay.modal", model, function(_reason: string, _cx: WindowCx)
		dashMounted, dashSent, dashBase, noHost, want, goNow = false, nil, nil, nil, nil, nil
		table.clear(asked)
		table.clear(feedKept)
	end)
	if not dashMounted then
		dashSent, dashBase = nil, nil
	elseif cx and here.entry == "add" and not (type(r.work) == "table" and r.work.adding) then
		request(cx, { kind = "proj", op = "candidates" })
	elseif cx and here.entry == "settings" then
		local f = nav and nav.keep and nav.keep.forms
		local page = if type(f) == "table" and type(f.page) == "string" and (f.page == "global" or projectIn(r.shell, f.page)) then f.page else "global"
		request(cx, { kind = "pref", op = "read", page = page })
	end
end

-- One read: each mount follows its switch (kv `shown`, kv `indicator`), and a mounted one gets its model when it changed.
local function sync()
	dashSync()
	local wantPanel, wantInd = get("shown") == true, get("indicator") ~= false
	if not wantPanel then
		if panelMounted then
			tern.ui.unmount(PANEL)
			panelMounted, panelSent = false, nil
		end
		panelFailed = false
	end
	if not wantInd then
		if indMounted then
			tern.ui.unmount(IND)
			indMounted, indSent = false, nil
		end
		indFailed = false
		closePopover(nil, false)
		beat(false)
	end
	if not (wantPanel or wantInd) then
		return
	end
	local r = read()
	if wantPanel and not panelFailed then
		local model = modelOf(r)
		if not panelMounted then
			panelSent = tern.json.encode(model)
			panelMounted = mount(PANEL, "sidebar", "sidebar.panel", model, function(reason: string, _cx: WindowCx)
				panelMounted, panelSent = false, nil
				panelFailed = reason == "failed"
			end)
			panelFailed = not panelMounted
		elseif tern.json.encode(model) ~= panelSent then
			panelSent = tern.json.encode(model)
			tern.ui.update(PANEL, model)
		end
	end
	if wantInd and not indFailed then
		local model = indicatorOf(r)
		if not indMounted then
			indSent = tern.json.encode(model)
			beatAt = 0
			indMounted = mount(IND, "indicator", "statusbar.widget", model, function(reason: string, cx: WindowCx)
				indMounted, indSent = false, nil
				indFailed = reason == "failed"
				closePopover(cx, false)
				beat(false)
			end)
			indFailed = not indMounted
		elseif tern.json.encode(model) ~= indSent then
			indSent = tern.json.encode(model)
			tern.ui.update(IND, model)
		end
		if indMounted then
			beat(true)
		end
	end
	if popMounted then
		local model = modelOf(r, true)
		if tern.json.encode(model) ~= popSent then
			popSent = tern.json.encode(model)
			tern.ui.update(POP, model)
		end
	end
end

local function tick()
	tern.timer(READ_MS, tick) -- first, so nothing below can end the reading
	sync()
end
-- The first read as the window loads (window_start for a window that opens with the plugin loaded; the load timer for a
-- reload, which runs no window_start); the ticks start from load either way.
tern.timer(0, tick)
tern.on("window_start", function(_cx: WindowCx)
	sync()
end)

tern.command({
	id = "toggle",
	title = "Roundhouse: Toggle sidebar",
	icon = "repeat",
	run = function(_cx)
		tern.kv.set("shown", not (get("shown") == true))
		panelFailed = false
		sync()
	end,
})

tern.command({
	id = "toggle-indicator",
	title = "Roundhouse: Toggle status bar indicator",
	icon = "repeat",
	run = function(_cx)
		tern.kv.set("indicator", not (get("indicator") ~= false))
		indFailed = false
		sync()
	end,
})

-- Roundhouse: Quick overview opens the status bar's overview from the palette (or closes it).
tern.command({
	id = "quick",
	title = "Roundhouse: Quick overview",
	icon = "repeat",
	available = function()
		return get("indicator") ~= false
	end,
	run = function(cx)
		if popMounted then
			closePopover(cx, true)
		else
			openPopover(cx, read())
		end
	end,
})

-- roundhouse's dashboard block: the first open block with a tab gets ev (shown first), else a new one opens with args.
local function block(cx: WindowCx, ev: any, args: { string })
	for _, p in cx.session:panes() do
		if p.block == BLOCK and focus(cx, p.pane) then
			pcall(cx.session.event, cx.session, p.pane, ev)
			return
		end
	end
	if not cx:new_block(BLOCK, args, "beside") then
		cx:toast("error", "Roundhouse is not loaded on this host", "Its dashboard opens from the roundhouse plugin")
	end
end

-- Where a press opens the dashboard on args (the block's own arguments): the block, or while preview mode is on the
-- preview, on the same target (goTo).
local function dashboard(cx: WindowCx, ev: any, args: { string })
	if routing() then
		goTo(cx, if #args > 0 then args else { "back" })
	else
		block(cx, ev, args)
	end
end

-- The summary's entry with that id (sessions and needs) or dir (projects), as the file says now.
local function find(sidebar: any, list: string, field: string, value: string): any
	for _, x in (if sidebar then sidebar[list] else nil) or {} do
		if x[field] == value then
			return x
		end
	end
	return nil
end

-- What a press of `kind` on `value` does: true when it did something (so a popover ends), false when it said why it
-- couldn't. kind item (a session or a needs item by id: its tab when it has one, else its dashboard selection), dash (the
-- same item's dashboard selection), project (by dir), ctl (`<act> <dir>`: a project's loop control, handed to the
-- dashboard) or dashboard.
local function open(cx: WindowCx, kind: string, value: string): boolean
	if kind == "dashboard" then
		dashboard(cx, { ev = "action", act = "back" }, {})
		return true
	end
	local now = read().sidebar
	if kind == "project" then
		if find(now, "projects", "dir", value) then
			dashboard(cx, { ev = "action", act = "project", value = value }, { "project", value })
			return true
		end
		cx:toast("info", "That project is no longer listed")
	elseif kind == "ctl" then
		local act, dir = string.match(value, "^(%S+) (.+)$")
		local p = if act then find(now, "projects", "dir", dir) else nil
		local offered = false
		for _, c in (if p then p.controls else nil) or {} do
			offered = offered or c.act == act
		end
		if offered then
			dashboard(cx, { ev = "action", act = "ctl", value = value }, { "ctl", act, dir })
			return true
		end
		cx:toast("info", "That loop no longer offers it", "The overview shows what Roundhouse offers now")
	elseif kind == "item" or kind == "dash" then
		local x = find(now, "needs", "id", value) or find(now, "sessions", "id", value)
		if not x then
			cx:toast("info", "That item is no longer listed", "The sidebar shows what Roundhouse lists now")
		else
			if kind == "dash" or not (type(x.pane) == "number" and focus(cx, x.pane)) then
				dashboard(cx, { ev = "action", act = "item", value = value }, { "item", value })
			end
			return true
		end
	end
	sync()
	return false
end

-- What a preview press of `kind` on `value` does, checked against shell.json as it is now: true when it left the preview
-- (so the preview goes), false when it moved within it or said why it couldn't. kind item (a running session or a needs
-- item by id: its tab when it has one, else its selection in the preview), project (by dir: its page in the preview) or
-- dashboard (roundhouse's own dashboard block, on its Overview).
local function openDash(cx: WindowCx, kind: string, value: string): boolean
	if kind == "dashboard" then
		block(cx, { ev = "action", act = "back" }, {})
		return true
	end
	local now = readShell().shell
	if kind == "project" then
		if find(now, "projects", "dir", value) then
			goTo(cx, { "project", value })
			return false
		end
		cx:toast("info", "That project is no longer listed")
	elseif kind == "item" then
		local x = find(now, "needs", "id", value)
		for _, p in (if x or not now then {} else now.projects) do
			x = x or find(p, "sessions", "id", value)
		end
		if not x then
			cx:toast("info", "That item is no longer listed", "The dashboard shows what Roundhouse lists now")
		elseif type(x.pane) == "number" and focus(cx, x.pane) then
			return true
		else
			goTo(cx, { "item", value })
		end
	end
	return false
end

-- Opens a file or folder with the OS's own opener (an argv, no shell); a failure toasts why under title. explorer exits 1
-- even when it opened the path, so on Windows only a failed spawn is a failure. (roundhouse's Issues.opener.)
local function opener(cx: WindowCx, path: string, title: string)
	local os = tern.runtime.os
	local argv = if os == "macos" then { "open", path } elseif os == "windows" then { "explorer", path } else { "xdg-open", path }
	local ok, err = pcall(tern.process.run, argv, { env = { PATH = PATH }, timeout_ms = 15000 }, function(r: any, cx2: WindowCx)
		if r.status ~= 0 and os ~= "windows" then
			cx2:toast("error", title, failureText(r, argv[1], 15000))
		end
	end)
	if not ok then
		cx:toast("error", title, tostring(err))
	end
end

-- An attachment of issue in dir: downloaded (`kata docbank attachments get`) to <temp>/roundhouse-attachments/<issue>/<id>/
-- <name>, a folder outside every repo, replacing an earlier download, then opened with the OS's opener; one download of a
-- file at a time, a failure of either step toasting why. (roundhouse's Issues.download.)
local getting: { [string]: boolean } = {}
local function download(cx: WindowCx, dir: string, issue: string, file: any)
	local key = `{dir}\n{issue}\n{file.id}`
	if getting[key] then
		return
	end
	local title = `Can't open {tostring(file.name or file.id)}`
	local function plain(s: any): string -- names are kata's: only plain characters reach the path
		return (string.gsub(tostring(s), "[^%w%._%- ]", "_"))
	end
	local windows = tern.runtime.os == "windows"
	local slash = if windows then "\\" else "/"
	local tmp = tern.getenv(if windows then "TEMP" else "TMPDIR") or (if windows then "C:\\Windows\\Temp" else "/tmp")
	local folder = table.concat({ (string.gsub(tmp, "[/\\]+$", "")), "roundhouse-attachments", plain(issue), plain(file.id) }, slash)
	local path = `{folder}{slash}{(string.gsub(plain(file.name or file.id), "^%.+", "_"))}`
	local made, why = pcall(tern.fs.mkdir, folder)
	if not made then
		cx:toast("error", title, tostring(why))
		return
	end
	getting[key] = true
	local ok, err = pcall(tern.process.run, { "kata", "docbank", "attachments", "get", issue, file.id, "-o", path, "--force" }, { cwd = dir, env = { PATH = PATH }, timeout_ms = 120000 }, function(res: any, cx2: WindowCx)
		getting[key] = nil
		if res.status == 0 then
			opener(cx2, path, title)
		else
			cx2:toast("error", title, failureText(res, "kata docbank attachments get", 120000))
		end
	end)
	if not ok then
		getting[key] = nil
		cx:toast("error", title, tostring(err))
	end
end

-- `kata ui <id> --json` prints its web UI's URL for the issue; kata has no switch to skip opening the system browser, so it
-- runs with no-op `open`/`xdg-open` first on its PATH (roundhouse's KATA_URL). The URL opens in a browser block beside.
local KATA_URL = [[d=$(mktemp -d) || exit 1; trap 'rm -rf "$d"' EXIT
for b in open xdg-open; do printf '#!/bin/sh\n' >"$d/$b"; chmod +x "$d/$b"; done
PATH="$d:$PATH" "$0" "$@" --json]]
local function openIssue(cx: WindowCx, dir: string, issue: string)
	local ok, err = pcall(tern.process.run, { "sh", "-c", KATA_URL, "kata", "ui", issue }, { cwd = dir, env = { PATH = PATH }, timeout_ms = 30000 }, function(r: any, cx2: WindowCx)
		local okJson, v = pcall(tern.json.decode, r.stdout or "")
		if r.status == 0 and okJson and type(v) == "table" and type(v.url) == "string" and string.match(v.url, "^https?://") then
			cx2.browser:call({ op = "open", url = v.url, how = "beside" }):next(function(res: any, why: any, cx3: WindowCx)
				local failed = why or (res and res.error and res.error.message)
				if failed then
					cx3:toast("error", "Can't open kata's web UI", tostring(failed))
				end
			end)
		else
			cx2:toast("error", `Can't open {issue}`, failureText(r, "kata ui", 30000))
		end
	end)
	if not ok then
		cx:toast("error", `Can't open {issue}`, tostring(err))
	end
end

-- The Issues tab's and sheet's events, each "<dir>\n…", checked against the files as they are now (its project listed, the
-- issue in its rows; a write not on a closed issue) before anything runs, and only in that project's folder:
-- - issue "<dir>\n<id>": that issue selected (its detail read and handed over); "<dir>\n" selects none;
-- - issue-retry "<dir>\n<id>": its detail read again;
-- - comment "<dir>\n<id>\n<seq>\n<text>": the text posted as your comment, one at a time per issue (post: its seq, state);
-- - label "<dir>\n<id>\n<seq>\n<add|rm>\n<name>": that label attached or detached, one change at a time; a locked one
--   refused with its reason, no command;
-- - labels "<dir>": the project's label names read, for Add label;
-- - issue-act "<dir>\n<id>\n<act>[\n<arg>]": show-tab (the tab of the session running on it, and the preview goes),
--   evidence (its folder opened), open-issue (kata's web UI in a browser block, and the preview goes) or attachment
--   (arg: its id, in the detail read: downloaded and opened).
local function issueEvent(name: string, v: string, cx: WindowCx)
	local dir, rest = string.match(v, "^([^\n]+)\n?(.*)$")
	if not dir then
		return
	end
	local shell = readShell().shell
	local view, p = readIssues(shell, dir)
	if not p then
		cx:toast("info", "That project is no longer listed")
		return
	end
	if name == "labels" then
		tool({ "issue", "--labels" }, dir, 20000, function(res: any)
			local ok, names = pcall(tern.json.decode, res.stdout or "")
			if res.status == 0 and ok and type(names) == "table" then
				local list = {}
				for _, n in names do
					if type(n) == "string" then
						table.insert(list, n)
					end
				end
				labelNames[dir] = list
				dashSync()
			end
		end)
		return
	end
	local issue, tail = string.match(rest, "^([^\n]*)\n?(.*)$")
	if name == "issue" and issue == "" then
		want = nil
		dashSync()
		return
	end
	local r = if issue then rowOf(view, issue) else nil
	if not r then
		cx:toast("info", "That issue is no longer listed", "The Issues tab shows what Roundhouse lists now")
		return
	end
	local k = dir .. "\n" .. r.issue
	if name == "issue" then
		want = { dir = dir, issue = r.issue }
		dashSync()
	elseif name == "issue-retry" then
		readDetail(dir, r.issue, r.updated)
		dashSync()
	elseif name == "comment" or name == "label" then
		local seq, body = string.match(tail, "^(%d+)\n(.*)$")
		if not seq then
			return
		elseif r.closed then
			cx:toast("info", "This issue is closed", "Its comments and labels can't change")
			return
		end
		local d = details[k] or { seq = 0 }
		details[k] = d
		local n = tonumber(seq)
		local function finished(field: string, res: any)
			d[field] = if res.status == 0 then { seq = n, state = "done" } else { seq = n, state = "failed", error = failureText(res, "roundhouse issue", 30000) }
			readDetail(dir, r.issue, r.updated)
			dashSync()
		end
		if name == "comment" then
			if (d.post and d.post.state == "busy") or trim(body) == "" then
				return
			end
			d.post = { seq = n, state = "busy" }
			tool({ "issue", r.issue, "comment", "-m", body }, dir, 30000, function(res: any)
				finished("post", res)
			end)
		else
			local op, label = string.match(body, "^(%a+)\n(.*)$")
			label = trim(label or "")
			if not (op == "add" or op == "rm") or label == "" or (d.label and d.label.state == "busy") then
				return
			elseif LOCKED[label] then
				d.label = { seq = n, state = "failed", error = LOCKED[label] }
				dashSync()
				return
			end
			d.label = { seq = n, state = "busy" }
			tool({ "issue", r.issue, "label", op, label }, dir, 30000, function(res: any)
				finished("label", res)
			end)
		end
		dashSync()
	elseif name == "issue-act" then
		local act, arg = string.match(tail, "^([%w%-]+)\n?(.*)$")
		if act == "show-tab" then
			local s = find(p, "sessions", "issue", r.issue)
			if s and type(s.pane) == "number" and focus(cx, s.pane) then
				closeDash()
			else
				cx:toast("info", `No session runs on {r.issue} now`)
			end
		elseif act == "evidence" then
			if type(r.evidence) == "table" and type(r.evidence.path) == "string" then
				opener(cx, r.evidence.path, `Can't open {r.issue}'s evidence folder`)
			else
				cx:toast("info", `{r.issue} has no evidence folder`)
			end
		elseif act == "open-issue" then
			openIssue(cx, dir, r.issue)
			closeDash()
		elseif act == "attachment" then
			local d = details[k]
			local file = if d and d.data then find(d.data, "attachments", "id", arg) else nil
			if file then
				download(cx, dir, r.issue, file)
			else
				cx:toast("info", "That file is no longer listed")
			end
		end
	end
end

local ISSUE_EVENTS = { issue = true, ["issue-retry"] = true, comment = true, label = true, labels = true, ["issue-act"] = true }

-- The Sessions tab's and inspector's events, each "<dir>\n<row id>\n…", checked against the project's sessions file as it
-- is now (its project listed, the row in its Sessions or Recent rows) before anything runs, and only in that project:
-- - session-act "<dir>\n<id>\n<act>[\n<arg>]": show-tab (its tab shown, and the preview goes), evidence (its folder
--   opened), stop (arg: the pane the confirm was asked on; only a running row whose tab is still that pane: `tern close
--   <pane>`, one at a time per session) or copy (arg: the report reviewed; copied only while the file's report for that
--   row is that exact text, so what's shown is what's copied);
-- - answer "<dir>\n<id>\n<seq>\n<ask>\n<text>": the text answers the question its draft was typed on (ask), only while the
--   row's agent still asks that one, one at a time per session (acts' answer: its seq and state).
local SESSION_EVENTS = { ["session-act"] = true, answer = true }
local function sessionEvent(name: string, v: string, cx: WindowCx)
	local dir, id, tail = string.match(v, "^([^\n]+)\n([^\n]+)\n?(.*)$")
	if not dir then
		return
	end
	local view, p = readSessions(readShell().shell, dir)
	if not p then
		cx:toast("info", "That project is no longer listed")
		return
	end
	local r, running = nil, false
	for _, x in (if view then view.rows else {}) do
		if x.id == id then
			r, running = x, true
		end
	end
	for _, x in (if view and not r and type(view.recent) == "table" then view.recent.rows else {}) do
		r = if x.id == id then x else r
	end
	local t = if r and type(view.targets) == "table" then view.targets[id] else nil
	if not t then
		cx:toast("info", "That session is no longer listed", "The Sessions tab shows what Roundhouse lists now")
		return
	end
	local k = dir .. "\n" .. id
	local a = acts[k] or {}
	acts[k] = a
	if name == "answer" then
		local seq, ask, text = string.match(tail, "^(%d+)\n([^\n]+)\n(.*)$")
		if not seq or trim(text) == "" or (a.answer and a.answer.state == "busy") then
			return
		end
		local n, i = tonumber(seq), t.input
		if not (running and type(i) == "table" and i.kind == "ask" and i.ask == ask and type(i.run) == "string") then
			a.answer = { seq = n, state = "failed", error = "Its agent isn't asking that question now: nothing was sent" }
			dashSync()
			return
		end
		a.answer = { seq = n, state = "busy" }
		tool({ "answer", i.run, "--ask", ask, "-m", trim(text) }, dir, 20000, function(res: any)
			a.answer = if res.status == 0 then { seq = n, state = "done" } else { seq = n, state = "failed", error = failureText(res, "roundhouse answer", 20000) }
			dashSync()
		end)
		dashSync()
		return
	end
	local act, arg = string.match(tail, "^([%w%-]+)\n?(.*)$")
	if act == "show-tab" then
		if type(t.pane) == "number" and focus(cx, t.pane) then
			closeDash()
		else
			cx:toast("info", `{t.issue}'s tab isn't open`)
		end
	elseif act == "evidence" then
		if t.hasEvidence and type(t.evidence) == "string" then
			opener(cx, t.evidence, `Can't open {t.issue}'s evidence folder`)
		else
			cx:toast("info", `{t.issue} has no evidence folder`)
		end
	elseif act == "stop" then
		if a.stop and a.stop.state ~= "failed" then
			cx:toast("info", "That's already on its way", "The session's card shows it until it's gone")
			return
		elseif not (running and type(t.pane) == "number" and tostring(t.pane) == arg) then
			cx:toast("info", "That session's tab changed before your click", "Nothing was stopped")
			return
		end
		a.stop = { state = "busy" }
		local ok, err = pcall(tern.process.run, { "tern", "close", tostring(t.pane) }, { cwd = dir, env = { PATH = PATH }, timeout_ms = 15000 }, function(res: any, cx2: WindowCx)
			if res.status == 0 then
				a.stop = { state = "done" } -- until its row goes: the loop records it as tab closed
				cx2:toast("success", `Stopped {t.issue}'s session`)
			else
				a.stop = { state = "failed", error = failureText(res, "tern close", 15000) }
			end
			dashSync()
		end)
		if not ok then
			a.stop = { state = "failed", error = tostring(err) }
		end
		dashSync()
	elseif act == "copy" then
		if type(t.report) ~= "string" or t.report ~= arg then
			cx:toast("warning", "That report changed or its session is gone", "Nothing was copied")
			return
		end
		local ok, err = pcall(cx.copy, cx, arg)
		if ok then
			cx:toast("success", "Copied the diagnostic report", "Paste it where it's needed")
		else
			cx:toast("error", "Can't copy the report", tostring(err))
		end
	end
end

-- The first open dashboard block's pane, with no focus change (a parked one too): what a request is handed to.
local function blockPane(cx: WindowCx): number?
	for _, p in cx.session:panes() do
		if p.block == BLOCK then
			return p.pane
		end
	end
	return nil
end

-- Whether the preview's request req ({ kind, dir?, act?, slots? }) is what shell offers now (its project's buttons and
-- Stop's choices, the all-actions' counts, a running loop's live count): towerView decides what's offered, this only
-- checks a request names it. nil when it is, else why not.
local function refusal(shell: any, req: any): string?
	local p = if req.dir then find(shell, "projects", "dir", req.dir) else nil
	if req.kind ~= "all" and not p then
		return "That project is no longer listed"
	end
	local function offered(act: string): boolean
		for _, b in p.buttons or {} do
			for _, x in (if b.confirm then b.confirm.choices else { b }) do
				if x.act == act then
					return true
				end
			end
		end
		return false
	end
	local n = req.slots
	local okCount = type(n) == "number" and n == math.floor(n) and n >= 1 and n <= 999
	if req.kind == "ctl" then
		-- Stop itself asks first: what comes here is a choice of its (stop-now, or stop: Let them finish)
		local ok = table.find({ "pause", "resume", "restart", "stop-now", "stop", "unwant" }, req.act) ~= nil and offered(req.act)
		return if ok then nil else "That loop no longer offers it"
	elseif req.kind == "start" or req.kind == "retry-start" then
		return if offered(req.kind) and (req.kind == "retry-start" or okCount) then nil else "That project can't be started now"
	elseif req.kind == "slots" then
		return if p.live and okCount and n ~= p.live.slots then nil else "That loop's slots can't change to that now"
	elseif req.kind == "all" then
		local all = shell.all or {}
		local a = if req.act == "start" or req.act == "restart" then all[req.act] elseif req.act == "update" then all.update else nil
		local count = if a then a.count else 0
		for _, x in (if req.act == "stop" or req.act == "stop-now" then all.stop.confirm.choices else {}) do
			count = if x.act == req.act then x.count else count
		end
		return if count > 0 then nil else "Nothing listed takes that now"
	end
	return "That isn't something the dashboard does"
end

-- The Needs you row with id in needs.json as it is now, and its target; nil when it's not listed (or can't be acted on).
local function needOf(view: any, id: any): (any, any)
	for _, r in (if view and type(id) == "string" then view.rows else {}) do
		if r.id == id and not r.disabled then
			return r, view.targets[id]
		end
	end
	return nil, nil
end

-- nil when the need request req (op reply, approve, reject, unblock, walk or plan) is what its row offers in needs.json
-- now, else why not: a reply where the item takes one (a waiting agent's only while it still asks the question the reply
-- was typed on), Approve and Reject while the proposal is the patch shown (Approve only with patch text; Reject and a
-- reply with text, at most REPLY bytes), Unblock with agent, Walk me through all (two or more) and Plan with agent where
-- offered. host/shell.luau checks the same against the block's answer before it runs anything.
local function needRefusal(req: any): string?
	local r, t = needOf(readNeeds(), req.id)
	local text = req.text or ""
	if not (r and t) then
		return "That item is no longer listed"
	elseif (req.op == "reply" or req.op == "reject") and (trim(text) == "" or #text > REPLY) then
		return if trim(text) == "" then "Type it first" else `At most {REPLY // 1024} KB can be sent`
	elseif req.op == "reply" then
		if string.sub(r.id, 1, 4) == "run " then
			local i = t.input
			return if type(i) == "table" and i.kind == "ask" and i.ask == req.ask then nil else "Its agent isn't asking that question now: nothing was sent"
		end
		local offered = t.inbox and t.ask ~= nil
		for _, b in (if t.inbox then t.inbox.buttons else {}) do
			offered = offered or b.act == "send"
		end
		return if offered then nil else "That item takes no reply"
	elseif req.op == "approve" or req.op == "reject" then
		local p = t.proposal
		return if not p then "That item has no proposal now"
			elseif (p.digest or "") ~= (req.digest or "") then "The proposal changed since it was shown: review it again"
			elseif req.op == "approve" and not p.digest then "There is no patch to apply"
			else nil
	elseif req.op == "unblock" or req.op == "walk" then
		return if type(t.unblock) == "number" and (req.op == "unblock" or t.unblock > 1) then nil else "That item has no agent to walk you through it now"
	elseif req.op == "plan" then
		return if t.plan then nil else "That item has nothing to plan now"
	end
	return "That isn't something the dashboard does"
end

-- ── the preview's forms: project management (proj) and Settings (pref) ──────────────────────────────────────────────
-- What they send is checked here against shell.json as it is now (towerView's shell: what's listed, set up, synced;
-- work.settings: the settings page roundhouse's host half last read, each row's control), then handed over as the
-- controls are; host/shell.luau runs it with roundhouse's own commands. Nothing here writes config or the project list.
local VALUE = 4096 -- the longest text a form sends (host/shell.luau's bound)
local NAME = 200 -- a display name's or a kata project name's

-- v when it's a string of at most max bytes with no NUL, and not blank unless blank is allowed; else nil.
local function textOf(v: any, max: number, blank: boolean?): string?
	if type(v) ~= "string" or #v > max or string.find(v, "\0", 1, true) or (not blank and string.match(v, "^%s*$")) then
		return nil
	end
	return v
end

-- nil when the project request req is one shell offers now, else why not.
local function projRefusal(shell: any, req: any): string?
	local op = req.op
	if op == "candidates" then
		return nil
	elseif op == "add" then
		return if not textOf(req.path, VALUE) then "Type the path of a checkout"
			elseif req.label ~= nil and not textOf(req.label, NAME, true) then `A name is at most {NAME} bytes`
			else nil
	end
	local p = if type(req.dir) == "string" then find(shell, "projects", "dir", req.dir) else nil
	if not p then
		return "That project is no longer listed"
	elseif op == "setup" then
		return if not p.setup then "That project is set up already"
			elseif not textOf(req.check, VALUE) then "Type a check command first"
			elseif req.project ~= nil and not textOf(req.project, NAME, true) then `A kata project name is at most {NAME} bytes`
			else nil
	elseif op == "setup-done" then
		return nil
	elseif op == "remove" then
		return if p.listed then nil else "That project isn't listed"
	elseif op == "sync" then
		return if p.sync then nil else "That project has no source to sync"
	elseif op == "move" then
		local list = {}
		for _, x in shell.projects do
			if x.listed then
				table.insert(list, x.dir)
			end
		end
		local at = table.find(list, p.dir)
		return if not (at and (req.by == 1 or req.by == -1)) then "That project can't move"
			elseif at + req.by < 1 or at + req.by > #list then `It's already {if req.by < 0 then "first" else "last"}`
			else nil
	end
	return "That isn't something the dashboard does"
end

-- The settings row id as work.settings shows it, else nil.
local function prefRow(work: any, id: any): any
	local st = work and work.settings
	for _, s in (if type(st) == "table" and type(st.sections) == "table" then st.sections else {}) do
		for _, r in s.rows do
			if r.id == id then
				return r
			end
		end
	end
	return nil
end

-- nil when the settings request req is one the page roundhouse read offers now (its row, its control's kind and range),
-- else why not.
local function prefRefusal(shell: any, work: any, req: any): string?
	if req.op == "read" then
		local p = if req.page == "global" then true elseif type(req.page) == "string" then find(shell, "projects", "dir", req.page) else nil
		return if p == true or (p and p.listed) then nil else "That project is no longer listed"
	end
	local r = prefRow(work, req.id)
	local c = if r then r.control or {} else {}
	if not r or r.disabled then
		return "That setting can't change now"
	elseif req.op == "reset" then
		return if r.reset then nil else "It isn't set here"
	elseif req.op == "act" then
		if c.k ~= "action" then
			return "That setting can't change now"
		end
		for _, need in r.needs or {} do
			if not (type(req.drafts) == "table" and textOf(req.drafts[need], VALUE)) then
				return "Fill in what it needs first"
			end
		end
		return nil
	elseif req.op ~= "set" or r.draft or c.k == "action" or c.k == "long" then
		return "That setting can't change here"
	end
	local v = req.value
	if c.k == "switch" then
		return if v == "true" or v == "false" then nil else "A switch is on or off"
	elseif c.k == "choice" then
		for _, o in c.options or {} do
			if o.value == v then
				return nil
			end
		end
		return "Pick one of its choices"
	elseif c.k == "number" then
		local n = if type(v) == "string" then tonumber(v) else nil
		return if not (n and n == math.floor(n)) then "Type a whole number"
			elseif type(c.min) == "number" and n < c.min then `At least {c.min}`
			elseif type(c.max) == "number" and n > c.max then `At most {c.max}`
			else nil
	end
	return if textOf(v, VALUE, true) then nil else `At most {VALUE} bytes`
end

-- Whether roundhouse's host half runs req's target now (shell.json's work).
local function running(work: any, req: any): boolean
	local w = if type(work) == "table" then work else {}
	local function on(t: any, k: any): any
		return type(t) == "table" and t[k]
	end
	if req.kind == "proj" then
		return if req.op == "add" then on(w.added, "busy")
			elseif req.op == "candidates" then on(w.adding, "busy")
			elseif req.op == "setup" then on(on(w.setups, req.dir), "busy")
			elseif req.op == "sync" then on(w.syncing, req.dir)
			else false
	elseif req.kind == "pref" then
		local r = if req.op == "read" then nil else prefRow(w, req.id)
		return if r then r.saving or r.running else (on(w.settings, "busy") and on(w.settings, "page") == req.page)
	elseif req.kind == "need" then
		local n = on(w.needs, req.id)
		return on(n, "busy") or on(n, "sent")
	end
	return on(w.busy, req.dir or "*")
end

-- The key asked holds a request under: "<target> <act>", target a dir or "*" for a control, "proj:<op>:<dir>" for a
-- project request and "pref:<id or page>" for a setting (the preview reads them back as pending).
local function askedKey(req: any): string
	if req.kind == "proj" then
		return `proj:{req.op}:{req.dir or ""} {req.op}`
	elseif req.kind == "pref" then
		return `pref:{req.id or req.page} {req.op}`
	elseif req.kind == "need" then
		return `need:{req.id} {req.op}`
	end
	return `{req.dir or "*"} {req.act or req.kind}`
end

-- A request the preview pressed, checked against shell.json as it is now and handed to roundhouse's dashboard, which runs
-- it as its own buttons do (host/shell.luau): an open one is told (action `shell`), with none one opens with it as its
-- argument. A target with the same request on its way, or running there, refuses it (a read or a refresh of Add
-- project's choices quietly: it's already coming).
function request(cx: WindowCx, req: any)
	local r = readShell()
	local why = if not r.shell then "Roundhouse isn't connected"
		elseif req.kind == "proj" then projRefusal(r.shell, req)
		elseif req.kind == "pref" then prefRefusal(r.shell, r.work, req)
		elseif req.kind == "need" then needRefusal(req)
		else refusal(r.shell, req)
	local key = askedKey(req)
	if why then
		cx:toast("info", why, "The dashboard preview shows what Roundhouse offers now")
	elseif asked[key] or running(r.work, req) then
		if req.op ~= "candidates" and req.op ~= "read" then
			cx:toast("info", "That's already on its way", "The dashboard preview shows it busy until it's done")
		end
	else
		local text = tern.json.encode(req)
		local pane = blockPane(cx)
		if pane then
			pcall(cx.session.event, cx.session, pane, { ev = "action", act = "shell", value = text })
		elseif not cx:new_block(BLOCK, { "shell", text }, "beside") then
			cx:toast("error", "Roundhouse is not loaded on this host", "Its dashboard runs the loops' controls")
			return
		end
		asked[key] = os.time()
		local n = get("dashboard")
		local d = type(n) == "table" and type(n.keep) == "table" and type(n.keep.needs) == "table" and n.keep.needs.drafts
		if req.kind == "need" and (req.op == "reply" or req.op == "reject") and type(d) == "table" and d[req.id] then
			-- an answer on its way: its draft isn't kept, so a reload never brings back what went
			d[req.id] = nil
			setKept({ keep = n.keep })
		end
	end
	dashSync(r)
end

-- The preview's launch preview: what dir's loop would launch with slots, run by an open dashboard (read-only: a dry run);
-- with none open it says so (noHost) rather than open one. An empty value: none.
local function previewRequest(cx: WindowCx, v: string)
	local dir, slots = string.match(v, "^(.-)\n(%d+)$")
	local shell = readShell().shell
	local p = if dir then find(shell, "projects", "dir", dir) else nil
	local n = tonumber(slots)
	local pane = blockPane(cx)
	noHost = nil
	if p and n and n >= 1 and n <= 999 and not pane then
		noHost = { dir = dir, slots = n, nohost = true }
	elseif pane then
		local req = if p and n and n >= 1 and n <= 999 then { kind = "preview", dir = dir, slots = n } else { kind = "preview" }
		pcall(cx.session.event, cx.session, pane, { ev = "action", act = "shell", value = tern.json.encode(req) })
	end
	dashSync()
end

-- ── entry points, while preview mode is on ─────────────────────────────────────────────────────────────────────────
-- The project a path is in (a pane's working directory, a lens row's or a link's repo): the listed project with the
-- deepest of its dir and dirs (towerView's shell: its checkout and its worktrees) at or above it, else nil.
-- (host/selection's projectOf.)
local function projectAt(shell: any, path: string): string?
	local best, len = nil, 0
	for _, p in (if shell then shell.projects else {}) do
		for _, d in { p.dir, table.unpack(if type(p.dirs) == "table" then p.dirs else {}) } do
			if type(d) == "string" and #d > len and (path == d or string.sub(path, 1, #d + 1) == d .. "/") then
				best, len = p.dir, #d
			end
		end
	end
	return best
end

-- Opens the preview (or moves the open one) on what args name: the block's own arguments, as roundhouse's palette, its
-- links and lenses (through goTick), the sidebar, the popover and the preview's own presses pass them, resolved against
-- shell.json as it is now. { "back" } the Overview; { "add" } and { "settings" } their pages (asking for Add project's
-- choices, or reading Global settings, as their own entries do); { "project", path } the page of the project path is in;
-- { "issue", path, id? } its Issues tab, id selected with its sheet open; { "item", id } a Needs you row (Needs you, it
-- selected) or a running session (its project's Sessions tab, it selected, the inspector open); { "ctl", act, dir }
-- Stop's strip on its page, any other control handed over as the preview's own button does (request) with its page
-- shown; { "all", act } Stop all's strip on the Overview, Start all and Restart all handed over at once. What's no longer
-- listed says so: a path in no project opens nothing, an issue or item gone opens its page without it.
function goTo(cx: WindowCx, args: { string })
	local now = readShell()
	local shell = now.shell
	local kind, a, b = args[1], args[2], args[3]
	local t: any = nil
	if kind == "back" then
		t = { entry = "overview" }
	elseif kind == "add" or kind == "settings" then
		t = { entry = kind }
	elseif not shell then
		t = { entry = "overview" } -- nothing to find it in: the preview's offline state, with Retry
	elseif (kind == "project" or kind == "issue") and a then
		local dir = projectAt(shell, a)
		if not dir then
			cx:toast("info", "No Roundhouse project here", a)
			return
		end
		t = { entry = dir }
		if kind == "issue" then
			t.tab = "issues"
			local view = readIssues(shell, dir)
			if b and view and rowOf(view, b) then
				t.sel = b
			elseif b then
				cx:toast("info", "That issue is no longer listed", b)
			end
		end
	elseif kind == "item" and a then
		if find(shell, "needs", "id", a) then
			t = { entry = "needs", sel = a }
		end
		for _, p in shell.projects do
			if not t and find(p, "sessions", "id", a) then
				t = { entry = p.dir, tab = "sessions", sel = a }
			end
		end
		if not t then
			cx:toast("info", "That item is no longer listed", "The dashboard shows what Roundhouse lists now")
			return
		end
	elseif kind == "ctl" and a and b then
		if not find(shell, "projects", "dir", b) then
			cx:toast("info", "That project is no longer listed")
			return
		end
		t = { entry = b, confirm = if a == "stop" then "stop" else nil }
		if a ~= "stop" then
			request(cx, { kind = "ctl", dir = b, act = a })
		end
	elseif kind == "all" and (a == "stop-all" or a == "start" or a == "restart") then
		t = { entry = "overview", confirm = if a == "stop-all" then "stop-all" else nil }
		if a ~= "stop-all" then
			request(cx, { kind = "all", act = a })
		end
	else
		return
	end
	-- a project's tab: the one asked, else the one the preview is (or was last) on there, else its first
	local p = find(shell, "projects", "dir", t.entry)
	if p then
		local function has(id: any): boolean
			for _, x in p.tabs do
				if x.id == id then
					return true
				end
			end
			return false
		end
		local kept = savedNav(shell)
		local cur = if dashMounted then here.tab else kept and kept.tab
		t.tab = if has(t.tab) then t.tab elseif has(cur) then cur else (p.tabs[1] and p.tabs[1].id or "sessions")
	end
	goSeq += 1
	goNow = { seq = goSeq, entry = t.entry, tab = t.tab, sel = t.sel, confirm = t.confirm }
	local n = get("dashboard")
	local tab = t.tab or (if type(n) == "table" and type(n.tab) == "string" then n.tab else "")
	setKept({ entry = t.entry, tab = tab })
	here = { entry = t.entry, tab = tab }
	if t.tab == "issues" and t.sel then
		want = { dir = t.entry, issue = t.sel }
	end
	if dashMounted then
		dashSync()
	else
		openDashboard()
	end
	if t.entry == "add" and not (type(now.work) == "table" and now.work.adding) then
		request(cx, { kind = "proj", op = "candidates" })
	elseif t.entry == "settings" then
		request(cx, { kind = "pref", op = "read", page = "global" })
	end
end

-- roundhouse's window half hands an entry point over in preview-go.json ({ id, window (its key), at, args }: window.luau's
-- toPreview); this half reads it every GO_MS while preview mode is on, and the window it names goes there once, within
-- GO_S of when it was written. What the file held when this half loaded is never replayed (a reload, a restart).
local GO_FILE = DATA .. "/roundhouse/preview-go.json"
local GO_MS = 250 * SCALE
local GO_S = 10 * SCALE
local goSeen: string? = nil
local goLoaded = false
local function goTick(cx: WindowCx?)
	tern.timer(GO_MS, goTick) -- first, so nothing below can end the reading
	local ok, text = pcall(tern.fs.read, GO_FILE, 16 * 1024)
	local okJson, doc = false, nil
	if ok then
		okJson, doc = pcall(tern.json.decode, text)
	end
	local valid = okJson and type(doc) == "table" and type(doc.id) == "string" and type(doc.args) == "table"
	if not goLoaded then
		goLoaded, goSeen = true, if valid then doc.id else nil
		return
	elseif not valid or doc.id == goSeen or not cx then
		return
	end
	goSeen = doc.id
	if not routing() or doc.window ~= cx:window_key() or type(doc.at) ~= "number" or os.time() - doc.at > GO_S then
		return -- not taken, another window's, or written long ago
	end
	local args = {}
	for i = 1, 3 do
		local x = doc.args[i]
		if type(x) ~= "string" then
			break
		end
		args[i] = x
	end
	if #args > 0 then
		goTo(cx, args)
	end
end
if PREVIEW then
	tern.timer(0, goTick)
	pcall(tern.fs.write, ENTRIES_FILE, if routing() then "1" else "0")
end

-- Roundhouse: Dashboard preview takes entry points turns goTo on or off for every entry point (kv `entries`, and its file
-- for roundhouse's window half); only while ROUNDHOUSE_PREVIEW=1.
tern.command({
	id = "preview-entries",
	title = "Roundhouse: Dashboard preview takes entry points",
	icon = "repeat",
	available = function()
		return PREVIEW
	end,
	run = function(cx)
		if not PREVIEW then
			return
		end
		local on = not routing()
		tern.kv.set("entries", on)
		pcall(tern.fs.write, ENTRIES_FILE, if on then "1" else "0")
		cx:toast("info", if on then "The dashboard preview takes the entry points" else "The entry points open the dashboard")
	end,
})

-- The Needs you inbox's events: need, a JSON { op, id, text?, digest?, ask? } checked against needs.json as it is now
-- (its row listed and not disabled; only those fields, each a string). show-tab (its session's tab, and the preview goes),
-- evidence (its issue's folder opened), open-patch (a cut proposal's stored file opened) and open-issue (kata's web UI
-- beside, and the preview goes) run here; the rest are requests (needRefusal, request).
local function needEvent(v: string, cx: WindowCx)
	local ok, body = pcall(tern.json.decode, v)
	if not (ok and type(body) == "table" and type(body.op) == "string" and type(body.id) == "string") then
		return
	end
	local req: any = { kind = "need", op = body.op, id = body.id }
	for _, f in { "text", "digest", "ask" } do
		req[f] = if type(body[f]) == "string" then body[f] else nil
	end
	if req.op ~= "show-tab" and req.op ~= "evidence" and req.op ~= "open-issue" and req.op ~= "open-patch" then
		request(cx, req)
		return
	end
	local r, t = needOf(readNeeds(), req.id)
	if not (r and t) then
		cx:toast("info", "That item is no longer listed", "The dashboard preview shows what Roundhouse lists now")
	elseif req.op == "show-tab" then
		if type(t.pane) == "number" and focus(cx, t.pane) then
			closeDash()
		else
			cx:toast("info", `{t.issue}'s tab isn't open`)
		end
	elseif req.op == "evidence" then
		if t.hasEvidence and type(t.evidence) == "string" then
			opener(cx, t.evidence, `Can't open {t.issue}'s evidence folder`)
		else
			cx:toast("info", `{t.issue} has no evidence folder`)
		end
	elseif req.op == "open-patch" then
		local p = t.proposal
		if type(p) == "table" and p.full and type(p.path) == "string" then
			opener(cx, p.path, "Can't open the stored proposal")
		else
			cx:toast("info", "That proposal isn't cut: it's all shown")
		end
	else
		openIssue(cx, r.dir, t.issue)
		closeDash()
	end
end

-- What the preview keeps beside its navigation (keep: dashboard.luau's JSON), kept in kv `dashboard` for the next mount
-- in any window: at most KEEP_READ bytes (a bigger one keeps nothing new), and no Needs you draft whose answer is on its
-- way (asked here, or busy or sent in roundhouse's dashboard): a reload never brings back what went.
local KEEP_READ = 256 * 1024
local function keepEvent(v: string)
	if #v > KEEP_READ then
		return
	end
	local ok, body = pcall(tern.json.decode, v)
	if not (ok and type(body) == "table") then
		return
	end
	local needs = type(body.needs) == "table" and body.needs.drafts
	if type(needs) == "table" then
		local w = readShell().work
		local running = if type(w) == "table" and type(w.needs) == "table" then w.needs else {}
		for id in table.clone(needs) do
			local on = asked[`need:{id} reply`] ~= nil or asked[`need:{id} reject`] ~= nil
			if on or (type(running[id]) == "table" and (running[id].busy or running[id].sent)) then
				needs[id] = nil
			end
		end
	end
	setKept({ keep = body })
end

-- The preview's events, which are data: nav "<rail>\n<tab>\n<entry>", open "<rev>\n<kind>\n<value>", retry "<rev>", act
-- "<rev>\n<kind>\n<dir>\n<act or slots>" (a control: request), preview "<dir>\n<slots>" (or "" for none), the Issues
-- tab's (issueEvent) and the Sessions tab's (sessionEvent), and proj and pref, a form's request as JSON ({ op, dir?,
-- path?, label?, check?, project?, by? } and { op, page?, id?, value?, drafts? }), checked against the file as it is now
-- rather than a rev: a form outlives the models drawn while it's filled in. Anything else, or a malformed one, does
-- nothing.
local function dashEvent(ev: any, cx: WindowCx)
	local v = if type(ev.value) == "string" then ev.value else ""
	if ISSUE_EVENTS[ev.ev] then
		issueEvent(ev.ev, v, cx)
		return
	elseif SESSION_EVENTS[ev.ev] then
		sessionEvent(ev.ev, v, cx)
		return
	end
	if ev.ev == "nav" then
		local rail, tab, entry = string.match(v, "^(%d+)\n([%w%-]*)\n(.+)$")
		if rail and listedEntry(readShell().shell, entry) then
			setKept({ entry = entry, tab = tab, rail = math.clamp(tonumber(rail) :: number, RAIL_MIN, RAIL_MAX) })
			if here.entry ~= entry or here.tab ~= tab then
				here = { entry = entry, tab = tab }
				dashSync()
			end
		end
		return
	elseif ev.ev == "keep" then
		keepEvent(v)
		return
	elseif ev.ev == "preview" then
		previewRequest(cx, v)
		return
	elseif ev.ev == "need" then
		needEvent(v, cx)
		return
	elseif ev.ev == "proj" or ev.ev == "pref" then
		local ok, body = pcall(tern.json.decode, v)
		if not (ok and type(body) == "table" and type(body.op) == "string") then
			return
		end
		-- only the fields a request has, each of its type: anything else in the body goes no further
		local req: any = { kind = ev.ev, op = body.op }
		for _, f in { "dir", "path", "label", "check", "project", "page", "id", "value" } do
			req[f] = if type(body[f]) == "string" then body[f] else nil
		end
		req.by = if type(body.by) == "number" then body.by else nil
		if type(body.drafts) == "table" then
			req.drafts = {}
			for k, x in body.drafts do
				if type(k) == "string" and type(x) == "string" then
					req.drafts[k] = x
				end
			end
		end
		request(cx, req)
		return
	end
	local at, rest = string.match(v, "^(%d+)(.*)$")
	if (ev.ev ~= "open" and ev.ev ~= "retry" and ev.ev ~= "act") or not at then
		return
	end
	if tonumber(at) ~= rev then
		cx:toast("info", "That changed before your click", "The dashboard preview shows what Roundhouse lists now")
		return
	end
	if ev.ev == "act" then
		local kind, dir, arg = string.match(rest, "^\n([%w%-]+)\n(.-)\n(.*)$")
		if kind == "all" and dir == "" then
			request(cx, { kind = "all", act = arg })
		elseif kind == "ctl" and dir ~= "" then
			request(cx, { kind = "ctl", dir = dir, act = arg })
		elseif (kind == "start" or kind == "slots") and dir ~= "" and string.match(arg, "^%d+$") then
			request(cx, { kind = kind, dir = dir, slots = tonumber(arg) })
		elseif kind == "retry-start" and dir ~= "" then
			request(cx, { kind = kind, dir = dir })
		end
		return
	end
	if ev.ev == "retry" then
		local r = readShell()
		dashSync(r)
		if r.state ~= "live" or r.shell.head.error then
			for _, p in cx.session:panes() do
				if p.block == BLOCK then
					pcall(cx.session.event, cx.session, p.pane, { ev = "action", act = "retry" })
					return
				end
			end
			cx:toast("info", "Roundhouse's dashboard isn't open", "Open it to start Roundhouse's watcher again")
		end
		return
	end
	local kind, value = string.match(rest, "^\n(%S+)\n(.*)$")
	if kind and openDash(cx, kind, value) then
		closeDash()
	end
end

-- Roundhouse: Dashboard preview mounts the preview in a modal over the window (or takes it down); only while
-- ROUNDHOUSE_PREVIEW=1.
tern.command({
	id = "dashboard",
	title = "Roundhouse: Dashboard preview",
	icon = "repeat",
	available = function()
		return PREVIEW
	end,
	run = function(cx)
		if not PREVIEW then
			return
		elseif dashMounted then
			closeDash()
		else
			openDashboard(cx)
		end
	end,
})

-- The entries' events: { ev = "open", value = "<kind> <value>" } from the sidebar and the popover (open says what each
-- does), { ev = "toggle" } from the indicator: the popover, mounted with the summary as it is now or ended with
-- focus back where it was; and the preview's (dashEvent).
function onEvent(from: string, ev: any, cx: WindowCx)
	if from == DASH then
		dashEvent(ev, cx)
		return
	end
	if from == IND and ev.ev == "toggle" then
		if popMounted then
			closePopover(cx, true)
		else
			openPopover(cx, read())
		end
		return
	end
	if ev.ev ~= "open" or type(ev.value) ~= "string" then
		return
	end
	local kind, value = string.match(ev.value, "^(%S+) ?(.*)$")
	if kind and open(cx, kind, value) and from == POP then
		closePopover(cx, false)
	end
end
