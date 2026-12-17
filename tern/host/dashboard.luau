--!strict
-- The dashboard service of a `loops` block: what its native UI (tern/ui/dashboard/main.luau) draws and what it may do. The block's
-- `model` is Dashboard.dashModel, its `event` Dashboard.dashEvent; the block keeps the shell handlers' own state (running, setups, ...)
-- and this file adds state.dash beside it: nav (entry, tab, rail, keep), go, rev, asked, palette and the shown project's
-- detail reads.
-- - Data is the watcher's last answer in memory (Base.latest.data: `shell`, and by project key `shellIssues`,
--   `shellSessions`, `shellFeed`; `shellNeeds`) and Shell.shellWork() (what the controls run, shell.luau). The model's
--   `state` is "missing" before the first answer, "stale" while the latest answer is an outage snapshot or none usable
--   arrived for STALE_S, "live" otherwise; `age` says how long it has been stale.
-- - What the UI sends is data, checked here against the answer as it is now (listedEntry, refusal, projRefusal,
--   prefRefusal, needRefusal, the rows an event names) before anything runs; a request goes to Shell.shellAction, which runs
--   it as the block's own buttons do. An open, a retry or an act from a model since replaced (its rev isn't the last
--   handed) is refused, saying so. A request with the same one on its way, or running, is refused (asked, running).
-- - Navigation is kept in state.dash.nav and tern.kv `dashboard` as the UI moves, so a block reopened (save) or a new one
--   in any window starts there. An entry point (the window's and the sidebar's `action` events, the block's init
--   args) becomes `go`, resolved against the shell as it is now (goTo); before the first answer it waits for it.
-- - `rev` counts changes of the model without rev, nav and go; the UI applies nav at mount only. v is the protocol
--   version: tern/ui/dashboard/main.luau's PROTOCOL says the same. A pane UI can send only inside its event hook, so the model has no
--   command: the UI reports what acts and the host replays that send.
-- - The processes it starts are the shown project's `roundhouse issue` and `roundhouse answer`, `tern close`, the OS
--   opener, `kata docbank` and `kata ui`, each only on a press there. Effects on the window go through cx:open
--   (roundhouse://focus/<pane>, roundhouse://browse/<url>).
-- - tern.kv `actions` ({ [pane]: ids }): which of show-tab, open-evidence, open-issue and retry act on the pane's
--   selection, as its `acts` event (JSON { [id]: { ev, value } }) says, for tern/window/main.luau's palette commands; state.dash.palette
--   keeps each id's send, and a palette command replays it through dashEvent. dashEnd drops the pane's entry.
local Base = require("./base")
local Watcher = require("./watcher")
local Selection = require("./selection")
local Shell = require("./shell")
local Dashboard: any = {}
local blocks = Base.blocks
local trim = Base.trim
local failureText = Base.failureText
local PATH = Base.PATH

local PROTOCOL = 1
-- Scaled down with roundhouse's own periods by the tests (ROUNDHOUSE_TIME_SCALE).
local READ_MS = 2000 * Base.SCALE
-- Three of the watcher's 10 s backstops, and a little: an answer older than this came from a watcher that stopped.
local STALE_S = 35 * Base.SCALE
local ASKED_S = 10
local RAIL_MIN, RAIL_MAX = 1200, 5000 -- the rail's share, in basis points (tern/ui/dashboard/main.luau's)
-- The detail handed over is bounded: its body's first DETAIL_BODY bytes, its last DETAIL_COMMENTS comments (earlier: how
-- many before them), each its first DETAIL_COMMENT bytes, its first DETAIL_FILES attachments, its newest DETAIL_ATTEMPTS
-- attempts (more: how many after them), each message and blocker its first DETAIL_TEXT bytes.
local DETAIL_BODY, DETAIL_COMMENT, DETAIL_COMMENTS, DETAIL_FILES, DETAIL_ATTEMPTS, DETAIL_TEXT = 16 * 1024, 2 * 1024, 24, 100, 30, 500
local LOCKED = { -- the labels roundhouse sets itself, which `roundhouse issue label` refuses too (src/issues/issue.js's)
	acceptance = "acceptance marks an acceptance criterion of its parent: planning sets it",
	source = "source marks a tracker ticket's mirror: the sync sets it",
}
local REPLY = 32 * 1024 -- the longest answer a request sends (shell.luau's bound)
local VALUE = 4096 -- the longest text a form sends (shell.luau's bound)
local NAME = 200 -- a display name's or a kata project name's
local KEEP_READ = 256 * 1024 -- the most a `keep` event keeps
local ACTIONS_KV = "actions"
local PALETTE = { "show-tab", "open-evidence", "open-issue", "retry" }

local function get(key: string): any
	local ok, value = pcall(tern.kv.get, key) -- a torn kv.json raises; it retries on the next call
	return if ok then value else nil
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

-- "5 s", "3 min", "2 h": how long the answer has been stale.
local function ago(s: number): string
	if s < 60 then
		return `{s} s`
	elseif s < 3600 then
		return `{s // 60} min`
	end
	return `{s // 3600} h`
end

local function rerender(cx: BlockCx)
	if blocks[cx] or Base.projectBlocks[cx] then
		cx:render()
	end
end

-- ── what the watcher last answered ───────────────────────────────────────────────────────────────────────────────────
local seenLatest: any = nil -- the Base.latest last looked at (a new answer or failure replaces the table)
local goodAt = 0 -- os.time() when the last answer without an error arrived (the first one seen, before any)

local function touch()
	if Base.latest ~= seenLatest then
		seenLatest = Base.latest
		if Base.latest.error == nil or goodAt == 0 then
			goodAt = os.time()
		end
	end
end

-- { state = "missing", error? (why the watcher failed) } before the first answer, else { state, age (seconds stale), shell, data }.
local function read(): any
	touch()
	local data = Base.latest.data
	if type(data) ~= "table" or type(data.shell) ~= "table" then
		return { state = "missing", error = if type(Base.latest.error) == "string" then Base.latest.error else nil }
	end
	local age = math.max(0, os.time() - goodAt)
	local stale = Base.latest.error ~= nil or age > STALE_S
	return { state = if stale then "stale" else "live", age = age, shell = data.shell, data = data }
end

local function shellNow(): any
	touch()
	local data = Base.latest.data
	return if type(data) == "table" then data.shell else nil
end

-- The block's own state sees the same answer the shell handlers check against.
local function sync(state: any)
	state.data, state.error = Base.latest.data, Base.latest.error
end

local function find(from: any, list: string, field: string, value: string): any
	for _, x in (if from then from[list] else nil) or {} do
		if x[field] == value then
			return x
		end
	end
	return nil
end

local function projectIn(shell: any, dir: string): any
	return find(shell, "projects", "dir", dir)
end

-- dir's `kind` view (shellIssues, shellSessions or shellFeed, by the project's key; nil: none yet), and its project (nil:
-- not listed).
local function projectFile(shell: any, kind: string, dir: string): (any, any)
	local p = projectIn(shell, dir)
	if not (p and type(p.issues) == "string" and string.match(p.issues, "^%x+$")) then
		return nil, nil
	end
	local all = if type(Base.latest.data) == "table" then Base.latest.data[kind] else nil
	local v = if type(all) == "table" then all[p.issues] else nil
	return if type(v) == "table" and type(v.rows) == "table" then v else nil, p
end

local function rowOf(view: any, issue: string): any
	for _, r in (if view then view.rows else {}) do
		if r.issue == issue then
			return r
		end
	end
	return nil
end

-- towerView's shellNeeds: every scope's filters, the rows and each one's target; nil when none answered.
local function needsView(): any
	local v = if type(Base.latest.data) == "table" then Base.latest.data.shellNeeds else nil
	return if type(v) == "table" and type(v.rows) == "table" and type(v.targets) == "table" and type(v.inbox) == "table" then v else nil
end

-- Whether entry names something the dashboard can show in this shell: overview, needs, add (Add project), settings or a
-- listed project's dir.
local function listedEntry(shell: any, entry: string): boolean
	if entry == "overview" or entry == "needs" or entry == "add" or entry == "settings" then
		return true
	end
	return projectIn(shell, entry) ~= nil
end

-- A navigation (kv `dashboard`, or a saved block's) as a nav; keep, what the UI keeps beside it (selections, filters,
-- drafts), as it was sent. With a shell, an entry no longer listed is the Overview.
local function cleanNav(n: any, shell: any?): any
	if type(n) ~= "table" then
		return nil
	end
	return {
		entry = if type(n.entry) == "string" and (not shell or listedEntry(shell, n.entry)) then n.entry else "overview",
		tab = if type(n.tab) == "string" then n.tab else "",
		rail = if type(n.rail) == "number" then math.clamp(n.rail, RAIL_MIN, RAIL_MAX) else nil,
		keep = if type(n.keep) == "table" then n.keep else nil,
	}
end

-- The tab a project's page is on: the UI opens a project on Sessions when nothing says otherwise.
local function tabOf(nav: any): string
	return if nav.tab ~= "" then nav.tab else "sessions"
end

-- ── tools ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- Runs `bun <roundhouse> <args>` in dir; done hears the process result, or (on the next tick) why it couldn't start.
local function tool(args: { string }, dir: string, ms: number, done: (any) -> ())
	local ok, err = pcall(Base.roundhouse, args, dir, ms, done)
	if not ok then
		tern.timer(0, function()
			done({ status = 127, stdout = "", stderr = tostring(err) })
		end)
	end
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

-- `roundhouse issue --json`'s answer, bounded for the model: its last comments (each with its id, ref and the comment it
-- answers), its first files and its newest attempts, each text cut.
local function bounded(v: any): any
	local out = table.clone(v)
	local comments = if type(v.comments) == "table" then v.comments else {}
	local from = math.max(1, #comments - DETAIL_COMMENTS + 1)
	out.comments = {}
	for i = from, #comments do
		local c = comments[i]
		if type(c) == "table" then
			local r = if type(c.reply) == "table" then c.reply else nil
			table.insert(out.comments, { id = c.id, ref = c.ref, author = c.author, at = c.at, body = cut(c.body, DETAIL_COMMENT),
				reply = if r then { id = r.id, ref = r.ref, kind = r.kind, author = r.author, body = cut(r.body, DETAIL_TEXT) } else nil })
		end
	end
	out.earlier, out.body = from - 1, cut(v.body, DETAIL_BODY)
	local files = if type(v.attachments) == "table" then v.attachments else {}
	out.attachments = table.move(files, 1, math.min(#files, DETAIL_FILES), 1, {})
	local h = v.history
	if type(h) == "table" and type(h.attempts) == "table" then
		out.history = table.clone(h)
		out.history.attempts = {}
		for i = 1, math.min(#h.attempts, DETAIL_ATTEMPTS) do
			if type(h.attempts[i]) == "table" then
				local a = table.clone(h.attempts[i])
				a.message, a.blocker = if a.message then cut(a.message, DETAIL_TEXT) else nil, if a.blocker then cut(a.blocker, DETAIL_TEXT) else nil
				table.insert(out.history.attempts, a)
			end
		end
		out.history.more = #h.attempts - #out.history.attempts
	end
	return out
end

-- Opens a file or folder with the OS's own opener (an argv, no shell); a failure toasts why under title. explorer exits 1
-- even when it opened the path, so on Windows only a failed spawn is a failure. (roundhouse's Issues.opener.)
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

-- An attachment of issue in dir: downloaded (`kata docbank attachments get`) to <temp>/roundhouse-attachments/<issue>/<id>/
-- <name>, a folder outside every repo, replacing an earlier download, then opened with the OS's opener; one download of a
-- file at a time, a failure of either step toasting why. (roundhouse's Issues.download.)
local getting: { [string]: boolean } = {}
local function download(cx: BlockCx, dir: string, issue: string, file: any)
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
	local ok, err = pcall(tern.process.run, { "kata", "docbank", "attachments", "get", issue, file.id, "-o", path, "--force" }, { cwd = dir, env = { PATH = PATH }, timeout_ms = 120000 }, function(res: any)
		getting[key] = nil
		if res.status == 0 then
			opener(cx, path, title)
		else
			cx:toast("error", title, failureText(res, "kata docbank attachments get", 120000))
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
local function openIssue(cx: BlockCx, dir: string, issue: string)
	local ok, err = pcall(tern.process.run, { "sh", "-c", KATA_URL, "kata", "ui", issue }, { cwd = dir, env = { PATH = PATH }, timeout_ms = 30000 }, function(r: any)
		local okJson, v = pcall(tern.json.decode, r.stdout or "")
		if r.status == 0 and okJson and type(v) == "table" and type(v.url) == "string" and string.match(v.url, "^https?://") then
			cx:open(`roundhouse://browse/{v.url}`)
		else
			cx:toast("error", `Can't open {issue}`, failureText(r, "kata ui", 30000))
		end
	end)
	if not ok then
		cx:toast("error", `Can't open {issue}`, tostring(err))
	end
end

-- Shows pane's tab; false when it isn't open.
local function focusPane(cx: BlockCx, pane: any): boolean
	for _, p in tern.pane.list() do
		if p.pane == pane then
			cx:open(`roundhouse://focus/{pane}`)
			return true
		end
	end
	return false
end

-- ── the shown project's Issues, Sessions, Needs you and Feed parts of the model ──────────────────────────────────────
-- The issue parts take a store d: { want ({ dir, issue }: the selected issue), details (by "<dir>\n<id>"), labelNames
-- (by dir), posted (optional: (k, cx) once a post of issue k ran, so a block can drop the draft it keeps) }, a `loops`
-- block's state.dash or a `project` block's state (project.luau): each block its own.
-- Reads issue's detail in dir again (its row's updated, as asked); what's shown stays while it reads, a failure
-- replaces it with why.
local function readDetail(store: any, cx: BlockCx, dir: string, issue: string, updated: any)
	local details = store.details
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
		rerender(cx)
	end)
end

-- Reads store's selected issue's detail when project dir's issues list its row and it isn't read yet, or the row shows it
-- updated since (even mid-read: that answer may predate it). Reads start here, not in the model.
local function wantDetail(store: any, cx: BlockCx, dir: string)
	local view, p = projectFile(shellNow(), "shellIssues", dir)
	local r = if p and store.want and store.want.dir == p.dir then rowOf(view, store.want.issue) else nil
	if r then
		local x = store.details[p.dir .. "\n" .. r.issue]
		if not (x and x.updated == r.updated and (x.busy or x.data or x.error)) then
			readDetail(store, cx, p.dir, r.issue, r.updated)
		end
	end
end

-- The same while the Issues or Board tab shows the selection.
local function ensureDetail(state: any, cx: BlockCx)
	local d = state.dash
	local tab = tabOf(d.nav)
	if (tab == "issues" or tab == "board") and d.want then
		wantDetail(d, cx, d.nav.entry)
	end
end

-- A listed project's issues as the Issues tree and its sheet draw them: { dir, view (nil when none reads), detail (store's
-- selected issue's, while its row is listed: { issue, busy, data, error, post, label, names }) }; nil when dir isn't listed.
local function issuesPart(store: any, shell: any, dir: any): any
	if type(dir) ~= "string" then
		return nil
	end
	local view, p = projectFile(shell, "shellIssues", dir)
	if not p then
		return nil
	end
	local m: any = { dir = p.dir, view = view }
	local r = if store.want and store.want.dir == p.dir then rowOf(view, store.want.issue) else nil
	if r then
		local x = store.details[p.dir .. "\n" .. r.issue]
		m.detail = { issue = r.issue, busy = if x then x.busy else true, data = if x then x.data else nil, error = if x then x.error else nil,
			post = if x then x.post else nil, label = if x then x.label else nil, names = store.labelNames[p.dir] }
	end
	return m
end

-- The Issues and Board tabs' part of the model, while the nav is on one of a listed project's.
local function issuesModel(state: any, shell: any): any
	local d = state.dash
	local tab = tabOf(d.nav)
	if tab ~= "issues" and tab ~= "board" then
		return nil
	end
	return issuesPart(d, shell, d.nav.entry)
end

-- The Sessions tab's part: { dir, view (nil when none reads), acts (by row id: what runs for it here) }.
local function sessionsModel(state: any, shell: any): any
	local d = state.dash
	if tabOf(d.nav) ~= "sessions" or type(d.nav.entry) ~= "string" then
		return nil
	end
	local view, p = projectFile(shell, "shellSessions", d.nav.entry)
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
	for k, a in table.clone(d.acts) do
		local dir, id = string.match(k, "^(.-)\n(.*)$")
		if dir == p.dir and view and not listed[id] then
			d.acts[k] = nil -- its session is gone from both lists: what ran for it is over
		elseif dir == p.dir then
			mine[id] = a
		end
	end
	return { dir = p.dir, view = view, acts = mine }
end

-- The Needs you page's part, while the nav shows one (the Overview's, or a project's tab): { scope ("all" or a listed
-- project's dir), view (nil when none answered) }.
local function needsModel(state: any, shell: any): any
	local n = state.dash.nav
	local scope = if n.entry == "needs" then "all" elseif tabOf(n) == "needs" and type(n.entry) == "string" and projectIn(shell, n.entry) then n.entry else nil
	return if scope then { scope = scope, view = needsView() } else nil
end

-- The Feed tab's part: { dir, view, stale (the view is the last good one, not this answer's) }; with no view yet, none.
local function feedModel(state: any, shell: any): any
	local d = state.dash
	if tabOf(d.nav) ~= "feed" or type(d.nav.entry) ~= "string" then
		return nil
	end
	local view, p = projectFile(shell, "shellFeed", d.nav.entry)
	if not p then
		return nil
	elseif view then
		d.feedKept[p.dir] = view
		return { dir = p.dir, view = view }
	end
	return { dir = p.dir, view = d.feedKept[p.dir], stale = if d.feedKept[p.dir] then true else nil }
end

-- The block's model without rev, nav and go: the answer's state and age, the shell, work and, unless bare, pending
-- ({ [target]: act }: what asked holds), issues, sessions, feed and needs: block-local, so not in the bare model whose
-- change drops what asked holds.
local function modelOf(state: any, r: any, bare: boolean?): any
	local pending = {}
	for k in (if bare then {} else state.dash.asked) do
		local target, act = string.match(k, "^(.-) (%S+)$")
		if target then
			pending[target] = act
		end
	end
	local work = if r.data then Shell.shellWork() else nil
	return { v = PROTOCOL, state = r.state, age = if r.state == "stale" then ago(r.age) else nil, error = cut(r.error, 500), shell = r.shell, work = work,
		pending = if bare then nil else pending,
		issues = if bare then nil else issuesModel(state, r.shell), sessions = if bare then nil else sessionsModel(state, r.shell),
		feed = if bare then nil else feedModel(state, r.shell), needs = if bare then nil else needsModel(state, r.shell) }
end

function Dashboard.dashModel(state: any, _cx: BlockCx): any
	local d = state.dash
	local r = read()
	local base = tern.json.encode(modelOf(state, r, true))
	local now = os.time()
	for k, at in table.clone(d.asked) do
		if base ~= d.base or now - at >= ASKED_S then
			d.asked[k] = nil -- the model moved on (the host took it, or it ran), or nothing came of it
		end
	end
	d.base = base
	local model = modelOf(state, r)
	local text = tern.json.encode(model)
	if text ~= d.sent then
		d.sent = text
		d.rev += 1
	end
	model.rev, model.nav, model.go = d.rev, d.nav, d.go
	return model
end

-- ── requests ─────────────────────────────────────────────────────────────────────────────────────────────────────────
-- Whether the request req ({ kind, dir?, act?, slots? }) is what shell offers now (its project's buttons and Stop's
-- choices, the all-actions' counts, a running loop's live count): towerView decides what's offered, this only checks a
-- request names it. nil when it is, else why not.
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

-- The Needs you row with id in the answer as it is now, and its target; nil when it's not listed (or can't be acted on).
local function needOf(view: any, id: any): (any, any)
	for _, r in (if view and type(id) == "string" then view.rows else {}) do
		if r.id == id and not r.disabled then
			return r, view.targets[id]
		end
	end
	return nil, nil
end

-- nil when the need request req (op reply, approve, reject, unblock, walk or plan) is what its row offers now, else why
-- not: a reply where the item takes one, typed on what it still asks (req.ask, the target's asks), Approve and Reject while
-- the proposal is the patch shown (Approve only with patch text; Reject and a reply with text, at most REPLY bytes),
-- Unblock with agent, Walk me through all (two or more) and Plan with agent where offered. A row a session holds (an
-- alert, a blocked run) takes no reply: a live question is its session's, never a Needs you request. shell.luau checks
-- the same against the block's answer before it runs anything.
local function needRefusal(req: any): string?
	local r, t = needOf(needsView(), req.id)
	local text = req.text or ""
	if not (r and t) then
		return "That item is no longer listed"
	elseif (req.op == "reply" or req.op == "reject") and (trim(text) == "" or #text > REPLY) then
		return if trim(text) == "" then "Type it first" else `At most {REPLY // 1024} KB can be sent`
	elseif req.op == "reply" then
		local offered = t.inbox and t.ask ~= nil
		for _, b in (if t.inbox then t.inbox.buttons else {}) do
			offered = offered or b.act == "send"
		end
		return if not offered then "That item takes no reply"
			elseif type(t.asks) == "string" and req.ask ~= t.asks then "What it asks changed since you typed: read it again, then send"
			else nil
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

-- Whether the block runs req's target now (Shell.shellWork).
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
-- project request and "pref:<id or page>" for a setting (the UI reads them back as pending).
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

-- A request the UI pressed, checked against the answer as it is now and run by the block's own handlers
-- (Shell.shellAction). A target with the same request on its way, or running, refuses it (a read or a refresh of Add
-- project's choices quietly: it's already coming).
local function request(state: any, cx: BlockCx, req: any)
	local r = read()
	local work = if r.data then Shell.shellWork() else nil
	local why = if not r.shell then "Roundhouse isn't connected"
		elseif req.kind == "proj" then projRefusal(r.shell, req)
		elseif req.kind == "pref" then prefRefusal(r.shell, work, req)
		elseif req.kind == "need" then needRefusal(req)
		else refusal(r.shell, req)
	local d = state.dash
	local key = askedKey(req)
	if why then
		cx:toast("info", why, "The dashboard shows what Roundhouse offers now")
	elseif d.asked[key] or running(work, req) then
		if req.op ~= "candidates" and req.op ~= "read" then
			cx:toast("info", "That's already on its way", "The dashboard shows it busy until it's done")
		end
	else
		sync(state)
		Shell.shellAction(state, cx, req)
		d.asked[key] = os.time()
		local n = get("dashboard")
		local drafts = type(n) == "table" and type(n.keep) == "table" and type(n.keep.needs) == "table" and n.keep.needs.drafts
		if req.kind == "need" and (req.op == "reply" or req.op == "reject") and type(drafts) == "table" and drafts[req.id] then
			-- an answer on its way: its draft isn't kept, so a reload never brings back what went
			drafts[req.id] = nil
			d.nav.keep = n.keep
			setKept({ keep = n.keep })
		end
	end
	rerender(cx)
end

-- What dir's loop would launch with slots (a read-only dry run in the block); an empty value: none.
local function previewRequest(state: any, cx: BlockCx, v: string)
	local dir, slots = string.match(v, "^(.-)\n(%d+)$")
	local p = if dir then projectIn(shellNow(), dir) else nil
	local n = tonumber(slots)
	sync(state)
	Shell.shellAction(state, cx, if p and n and n >= 1 and n <= 999 then { kind = "preview", dir = dir, slots = n } else { kind = "preview" })
end

-- ── entry points ─────────────────────────────────────────────────────────────────────────────────────────────────────
-- The project a path is in (a pane's working directory, a lens row's or a link's repo): the listed project with the
-- deepest of its dir and dirs (towerView's shell: its checkout and its worktrees) at or above it, else nil.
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

-- Moves the block to what args name, resolved against the shell as it is now: { "back" } the Overview; { "add" } and
-- { "settings" } their pages (asking for Add project's choices, or reading Global settings, as their own entries do);
-- { "project", path } the page of the project path is in; { "issue", path, id? } its Issues tab, id selected with its sheet
-- open; { "item", id } a Needs you row (Needs you, it selected) or a running session (its project's Sessions tab, it
-- selected, the inspector open); { "ctl", act, dir } Stop's strip on its page, any other control run as the UI's own
-- button does (request) with its page shown; { "all", act } Stop all's strip on the Overview (act stop-all or stop),
-- any other all-action run at once. What's no longer listed says so: a path in no project goes nowhere, an issue or item
-- gone opens its page without it.
local function goTo(state: any, cx: BlockCx, args: { string })
	local d = state.dash
	local shell = shellNow()
	local kind, a, b = args[1], args[2], args[3]
	local t: any = nil
	if kind == "back" then
		t = { entry = "overview" }
	elseif kind == "add" or kind == "settings" then
		t = { entry = kind }
	elseif not shell then
		t = { entry = "overview" } -- nothing to find it in: the offline state, with Retry
	elseif (kind == "project" or kind == "issue") and a then
		local dir = projectAt(shell, a)
		if not dir then
			cx:toast("info", "No Roundhouse project here", a)
			return
		end
		t = { entry = dir }
		if kind == "issue" then
			t.tab = "issues"
			local view = projectFile(shell, "shellIssues", dir)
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
			request(state, cx, { kind = "ctl", dir = b, act = a })
		end
	elseif kind == "all" and a then
		local strip = a == "stop-all" or a == "stop"
		t = { entry = "overview", confirm = if strip then "stop-all" else nil }
		if not strip then
			request(state, cx, { kind = "all", act = a })
		end
	else
		return
	end
	-- a project's tab: the one asked, else the one the block is (or was last) on there, else its first
	local p = find(shell, "projects", "dir", t.entry)
	if p then
		local function has(id: any): boolean
			return find(p, "tabs", "id", id) ~= nil
		end
		t.tab = if has(t.tab) then t.tab elseif has(d.nav.tab) then d.nav.tab else (if p.tabs[1] then p.tabs[1].id else "sessions")
	end
	d.goSeq += 1
	d.go = { seq = d.goSeq, entry = t.entry, tab = t.tab, sel = t.sel, confirm = t.confirm }
	local tab = t.tab or d.nav.tab
	d.nav = { entry = t.entry, tab = tab, rail = d.nav.rail, keep = d.nav.keep }
	setKept({ entry = t.entry, tab = tab })
	if t.tab == "issues" and t.sel then
		d.want = { dir = t.entry, issue = t.sel }
	end
	ensureDetail(state, cx)
	if t.entry == "add" and not (type(Shell.shellWork().adding) == "table" and Shell.shellWork().adding.busy) then
		request(state, cx, { kind = "proj", op = "candidates" })
	elseif t.entry == "settings" then
		request(state, cx, { kind = "pref", op = "read", page = "global" })
	end
	rerender(cx)
end

-- The init args, as the window and the sidebar hand them over: { "back" }, { "add" }, { "settings" }, { "project", path },
-- { "item", id }, { "issue", path, id? }, { "ctl", act, dir }, { "all", act } and { "answer", json }.
local function argsEvent(state: any, cx: BlockCx, args: { string })
	if args[1] == "answer" and type(args[2]) == "string" then
		Selection.answerLive(cx, args[2])
	else
		goTo(state, cx, args)
	end
end

-- Runs the args that waited for the first answer.
local function drain(state: any, cx: BlockCx)
	local d = state.dash
	if d.waiting and type(Base.latest.data) == "table" then
		local args = d.waiting
		d.waiting = nil
		argsEvent(state, cx, args)
	end
end

-- What a press of `kind` on `value` does, checked against the answer as it is now: kind item (a running session or a
-- needs item by id: its tab when it has one, else its selection) or project (by dir: its page).
local function openDash(state: any, cx: BlockCx, kind: string, value: string)
	local now = shellNow()
	if kind == "project" then
		if find(now, "projects", "dir", value) then
			goTo(state, cx, { "project", value })
		else
			cx:toast("info", "That project is no longer listed")
		end
	elseif kind == "item" then
		local x = find(now, "needs", "id", value)
		for _, p in (if x or not now then {} else now.projects) do
			x = x or find(p, "sessions", "id", value)
		end
		if not x then
			cx:toast("info", "That item is no longer listed", "The dashboard shows what Roundhouse lists now")
		elseif not (type(x.pane) == "number" and focusPane(cx, x.pane)) then
			goTo(state, cx, { "item", value })
		end
	end
end

-- A comment or reply ("<dir>\n<id>\n<seq>\n…") refused before anything ran: its post ends failed, saying why, so the UI
-- that sent it gets its draft back to edit or post again. Never over a post of that issue still on its way: that one's
-- own result is still to come. Store d as readDetail's.
local function refusePost(d: any, v: string, why: string)
	local dir, issue, seq = string.match(v, "^([^\n]+)\n([^\n]+)\n(%d+)\n")
	if not (dir and issue and seq) then
		return
	end
	local k = dir .. "\n" .. issue
	local x = d.details[k] or { seq = 0 }
	if not (x.post and x.post.state == "busy") then
		x.post = { seq = tonumber(seq), state = "failed", error = why }
		d.details[k] = x
	end
end

-- ── the UI's events ──────────────────────────────────────────────────────────────────────────────────────────────────
-- The Issues tab's and sheet's events (a Project block's too, project.luau), each "<dir>\n…", on the block's store d (see
-- readDetail), checked against the answer as it is now (its project listed, the issue in its rows; a write not on a
-- closed issue) before anything runs, and only in that project's folder:
-- - issue "<dir>\n<id>": that issue selected (its detail read and handed over); "<dir>\n" selects none;
-- - issue-retry "<dir>\n<id>": its detail read again;
-- - comment "<dir>\n<id>\n<seq>\n<text>": the text posted as your comment, one at a time per issue (post: its seq, state);
-- - reply "<dir>\n<id>\n<seq>\n<c:handle>\n<text>": the text posted as your reply to that comment, which the issue's detail
--   as last read must still hold (else refused, nothing run; `roundhouse issue` checks kata again); it shares comment's
--   one-at-a-time post. Neither touches the issue's status: no hold is released;
-- - label "<dir>\n<id>\n<seq>\n<add|rm>\n<name>": that label attached or detached, one change at a time; a locked one
--   refused with its reason, no command;
-- - labels "<dir>": the project's label names read, for Add label;
-- - issue-act "<dir>\n<id>\n<act>[\n<arg>]": show-tab (the tab of the session running on it), evidence (its folder
--   opened), open-issue (kata's web UI in a browser block) or attachment (arg: its id, in the detail read: downloaded
--   and opened).
local function issueEvent(d: any, name: string, v: string, cx: BlockCx)
	local dir, rest = string.match(v, "^([^\n]+)\n?(.*)$")
	if not dir then
		return
	end
	local view, p = projectFile(shellNow(), "shellIssues", dir)
	if not p then
		cx:toast("info", "That project is no longer listed")
		if name == "comment" or name == "reply" then
			refusePost(d, v, "Not posted: this project is no longer listed")
		end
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
				d.labelNames[dir] = list
				rerender(cx)
			end
		end)
		return
	end
	local issue, tail = string.match(rest, "^([^\n]*)\n?(.*)$")
	if name == "issue" and issue == "" then
		d.want = nil
		rerender(cx)
		return
	end
	local r = if issue then rowOf(view, issue) else nil
	if not r then
		cx:toast("info", "That issue is no longer listed", "The Issues tab shows what Roundhouse lists now")
		if name == "comment" or name == "reply" then
			refusePost(d, v, `Not posted: {issue or "that issue"} is no longer listed`)
			rerender(cx)
		end
		return
	end
	local k = dir .. "\n" .. r.issue
	if name == "issue" then
		d.want = { dir = dir, issue = r.issue }
		wantDetail(d, cx, dir)
		rerender(cx)
	elseif name == "issue-retry" then
		readDetail(d, cx, dir, r.issue, r.updated)
		rerender(cx)
	elseif name == "comment" or name == "label" or name == "reply" then
		local seq, body = string.match(tail, "^(%d+)\n(.*)$")
		if not seq then
			return
		elseif r.closed then
			cx:toast("info", "This issue is closed", "Its comments and labels can't change")
			if name ~= "label" then
				refusePost(d, v, `Not posted: {r.issue} is closed`)
				rerender(cx)
			end
			return
		end
		local x = d.details[k] or { seq = 0 }
		d.details[k] = x
		local n = tonumber(seq)
		local function finished(field: string, res: any)
			x[field] = if res.status == 0 then { seq = n, state = "done" } else { seq = n, state = "failed", error = failureText(res, "roundhouse issue", 30000) }
			if field == "post" and res.status == 0 and d.posted then
				d.posted(k, cx)
			end
			readDetail(d, cx, dir, r.issue, r.updated)
			rerender(cx)
		end
		if name == "comment" or name == "reply" then
			local to: string? = nil
			if name == "reply" then
				local ref, text = string.match(body, "^(c:[%w]+)\n(.*)$")
				if not ref then
					return
				end
				to, body = ref, text
			end
			if (x.post and x.post.state == "busy") or trim(body) == "" then
				return
			end
			if to and not (x.data and find(x.data, "comments", "ref", to)) then
				x.post = { seq = n, state = "failed", error = `That comment is no longer on {r.issue}: nothing posted` }
				rerender(cx)
				return
			end
			x.post = { seq = n, state = "busy" }
			tool(if to then { "issue", r.issue, "comment", "-m", body, "--reply", to } else { "issue", r.issue, "comment", "-m", body }, dir, 30000, function(res: any)
				finished("post", res)
			end)
		else
			local op, label = string.match(body, "^(%a+)\n(.*)$")
			label = trim(label or "")
			if not (op == "add" or op == "rm") or label == "" or (x.label and x.label.state == "busy") then
				return
			elseif LOCKED[label] then
				x.label = { seq = n, state = "failed", error = LOCKED[label] }
				rerender(cx)
				return
			end
			x.label = { seq = n, state = "busy" }
			tool({ "issue", r.issue, "label", op, label }, dir, 30000, function(res: any)
				finished("label", res)
			end)
		end
		rerender(cx)
	elseif name == "issue-act" then
		local act, arg = string.match(tail, "^([%w%-]+)\n?(.*)$")
		if act == "show-tab" then
			local s = find(p, "sessions", "issue", r.issue)
			if not (s and type(s.pane) == "number" and focusPane(cx, s.pane)) then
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
		elseif act == "attachment" then
			local x = d.details[k]
			local file = if x and x.data then find(x.data, "attachments", "id", arg) else nil
			if file then
				download(cx, dir, r.issue, file)
			else
				cx:toast("info", "That file is no longer listed")
			end
		end
	end
end

local ISSUE_EVENTS = { issue = true, ["issue-retry"] = true, comment = true, reply = true, label = true, labels = true, ["issue-act"] = true }

-- The Sessions tab's and inspector's events, each "<dir>\n<row id>\n…", checked against the project's sessions as they are
-- now (its project listed, the row in its Sessions or Recent rows) before anything runs, and only in that project:
-- - session-act "<dir>\n<id>\n<act>[\n<arg>]": show-tab (its tab shown), evidence (its folder opened), stop (arg: the pane
--   the confirm was asked on; only a running row whose tab is still that pane: `tern close <pane>`, one at a time per
--   session) or copy (arg: the report reviewed; copied only while the answer's report for that row is that exact text, so
--   what's shown is what's copied);
-- - answer "<dir>\n<id>\n<seq>\n<ask>\n<text>": the text answers the question its draft was typed on (ask), only while the
--   row's agent still asks that one, one at a time per session (acts' answer: its seq and state).
local SESSION_EVENTS = { ["session-act"] = true, answer = true }
local function sessionEvent(state: any, name: string, v: string, cx: BlockCx)
	local dir, id, tail = string.match(v, "^([^\n]+)\n([^\n]+)\n?(.*)$")
	if not dir then
		return
	end
	local d = state.dash
	local view, p = projectFile(shellNow(), "shellSessions", dir)
	if not p then
		cx:toast("info", "That project is no longer listed")
		return
	end
	local r, isRunning = nil, false
	for _, x in (if view then view.rows else {}) do
		if x.id == id then
			r, isRunning = x, true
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
	local a = d.acts[k] or {}
	d.acts[k] = a
	if name == "answer" then
		local seq, ask, text = string.match(tail, "^(%d+)\n([^\n]+)\n(.*)$")
		if not seq or trim(text) == "" or (a.answer and a.answer.state == "busy") then
			return
		end
		local n, i = tonumber(seq), t.input
		if not (isRunning and type(i) == "table" and i.kind == "ask" and i.ask == ask and type(i.run) == "string") then
			a.answer = { seq = n, state = "failed", error = "Its agent isn't asking that question now: nothing was sent" }
			rerender(cx)
			return
		end
		a.answer = { seq = n, state = "busy" }
		tool({ "answer", i.run, "--ask", ask, "-m", trim(text) }, dir, 20000, function(res: any)
			a.answer = if res.status == 0 then { seq = n, state = "done" } else { seq = n, state = "failed", error = failureText(res, "roundhouse answer", 20000) }
			rerender(cx)
		end)
		rerender(cx)
		return
	end
	local act, arg = string.match(tail, "^([%w%-]+)\n?(.*)$")
	if act == "show-tab" then
		if not (type(t.pane) == "number" and focusPane(cx, t.pane)) then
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
		elseif not (isRunning and type(t.pane) == "number" and tostring(t.pane) == arg) then
			cx:toast("info", "That session's tab changed before your click", "Nothing was stopped")
			return
		end
		a.stop = { state = "busy" }
		local ok, err = pcall(tern.process.run, { "tern", "close", tostring(t.pane) }, { cwd = dir, env = { PATH = PATH }, timeout_ms = 15000 }, function(res: any)
			if res.status == 0 then
				a.stop = { state = "done" } -- until its row goes: the loop records it as tab closed
				cx:toast("success", `Stopped {t.issue}'s session`)
			else
				a.stop = { state = "failed", error = failureText(res, "tern close", 15000) }
			end
			rerender(cx)
		end)
		if not ok then
			a.stop = { state = "failed", error = tostring(err) }
		end
		rerender(cx)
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

-- A need event's JSON { op, id, text?, digest?, ask? } as a request (only those fields, each a string), else nil.
local function needReq(v: string): any
	local ok, body = pcall(tern.json.decode, v)
	if not (ok and type(body) == "table" and type(body.op) == "string" and type(body.id) == "string") then
		return nil
	end
	local req: any = { kind = "need", op = body.op, id = body.id }
	for _, f in { "text", "digest", "ask" } do
		req[f] = if type(body[f]) == "string" then body[f] else nil
	end
	return req
end

local HERE = { ["show-tab"] = true, evidence = true, ["open-issue"] = true, ["open-patch"] = true }
-- What runs here for a need request on row r (target t): show-tab (its session's tab), evidence (its issue's folder
-- opened), open-patch (a cut proposal's stored file opened) and open-issue (kata's web UI beside).
local function needHere(cx: BlockCx, req: any, r: any, t: any)
	if req.op == "show-tab" then
		if not (type(t.pane) == "number" and focusPane(cx, t.pane)) then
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
	end
end

-- The Needs you inbox's events: need (needReq's), checked against the inbox as it is now (its row listed and not
-- disabled). What runs here (needHere) runs here; the rest are requests (needRefusal, request).
local function needEvent(state: any, v: string, cx: BlockCx)
	local req = needReq(v)
	if not req then
		return
	elseif not HERE[req.op] then
		request(state, cx, req)
		return
	end
	local r, t = needOf(needsView(), req.id)
	if not (r and t) then
		cx:toast("info", "That item is no longer listed", "The dashboard shows what Roundhouse lists now")
	else
		needHere(cx, req, r, t)
	end
end

-- A Project block's need event (project.luau, its envelope checked: value needReq's), only on a row of its project dir:
-- what runs here at once, a request checked as the dashboard's is (needRefusal), then run by the inbox's own code
-- (shell.luau: one answer at a time per row, a sent row hidden until a later poll), the pane drawn with it busy.
function Dashboard.projectNeed(cx: BlockCx, dir: string, v: string)
	local req = needReq(v)
	if not req then
		return
	end
	local r, t = needOf(needsView(), req.id)
	if not (r and t) then
		cx:toast("info", "That item is no longer listed", "This pane shows what Roundhouse lists now")
		return
	elseif r.dir ~= dir then
		cx:toast("info", "Nothing done: that was for another project", `This pane shows {Base.Names.folder(dir)}`)
		return
	elseif HERE[req.op] then
		needHere(cx, req, r, t)
		return
	end
	local why = needRefusal(req)
	if why then
		cx:toast("info", why, "This pane shows what Roundhouse lists now")
		return
	end
	Shell.shellAction({ data = Base.latest.data }, cx, req)
	rerender(cx)
end

-- A Project block's Needs you: project dir's rows in shellNeeds (not a disabled one: its reason is cant) with their
-- targets, its inbox head (meta, order: oldest first, types) and work (by row id, what the inbox's own code says of an
-- answer: { busy }, { sent } or { error }); nil before an answer.
function Dashboard.needsPart(dir: string): any
	local view = needsView()
	if not view then
		return nil
	end
	local rows, targets, cant = {}, {}, nil
	for _, r in view.rows do
		if r.dir == dir and r.disabled then
			cant = r.item.detail
		elseif r.dir == dir then
			table.insert(rows, r)
			targets[r.id] = view.targets[r.id]
		end
	end
	local all = Shell.shellWork().needs or {}
	local work = {}
	for _, r in rows do
		work[r.id] = all[r.id]
	end
	return { inbox = view.inbox[dir], rows = rows, targets = targets, work = work, cant = cant, more = view.more }
end

-- What the UI keeps beside its navigation (keep: its JSON), kept in the block's nav and kv `dashboard` for the next block
-- in any window: at most KEEP_READ bytes (a bigger one keeps nothing new), and no Needs you draft whose answer is on its
-- way (asked here, or busy or sent in the shell's work): a reload never brings back what went.
local function keepEvent(state: any, v: string)
	if #v > KEEP_READ then
		return
	end
	local ok, body = pcall(tern.json.decode, v)
	if not (ok and type(body) == "table") then
		return
	end
	local d = state.dash
	local needs = type(body.needs) == "table" and body.needs.drafts
	if type(needs) == "table" then
		local w = Shell.shellWork().needs
		local busy = if type(w) == "table" then w else {}
		for id in table.clone(needs) do
			local on = d.asked[`need:{id} reply`] ~= nil or d.asked[`need:{id} reject`] ~= nil
			if on or (type(busy[id]) == "table" and (busy[id].busy or busy[id].sent)) then
				needs[id] = nil
			end
		end
	end
	d.nav.keep = body
	setKept({ keep = body })
end

-- ── tern.kv `actions` ────────────────────────────────────────────────────────────────────────────────────────────────
local sharedActions: { [string]: string } = {}
local function writeActions(pane: string, ids: { string }?)
	local text = if ids then table.concat(ids, " ") else nil
	if sharedActions[pane] == text then
		return
	end
	local map = get(ACTIONS_KV)
	local all = if type(map) == "table" then map else {}
	all[pane] = if ids and #ids > 0 then ids else nil
	if pcall(tern.kv.set, ACTIONS_KV, all) then -- one that fails is tried again on the next event
		sharedActions[pane] = text :: string
	end
end

-- The UI's events, which are data: nav "<rail>\n<tab>\n<entry>", keep (its JSON), followed "<go seq>", open "<rev>\n<kind>\n<value>", retry
-- "<rev>", act "<rev>\n<kind>\n<dir>\n<act or slots>" (a control: request), preview "<dir>\n<slots>" (or "" for none), acts
-- (JSON: which of show-tab, open-evidence, open-issue and retry act on its selection, each with the send it makes), the Issues tab's (issueEvent) and
-- the Sessions tab's (sessionEvent), need, and proj and pref, a form's request as JSON ({ op, dir?, path?, label?, check?,
-- project?, by? } and { op, page?, id?, value?, drafts? }), checked against the answer as it is now rather than a rev: a
-- form outlives the models drawn while it's filled in. Anything else, or a malformed one, does nothing.
local function uiEvent(state: any, ev: any, cx: BlockCx)
	local d = state.dash
	local v = if type(ev.value) == "string" then ev.value else ""
	if ISSUE_EVENTS[ev.ev] then
		issueEvent(state.dash, ev.ev, v, cx)
		return
	elseif SESSION_EVENTS[ev.ev] then
		sessionEvent(state, ev.ev, v, cx)
		return
	end
	if ev.ev == "nav" then
		local rail, tab, entry = string.match(v, "^(%d+)\n([%w%-]*)\n(.+)$")
		if rail and listedEntry(shellNow(), entry) then
			local clamped = math.clamp(tonumber(rail) :: number, RAIL_MIN, RAIL_MAX)
			setKept({ entry = entry, tab = tab, rail = clamped })
			local moved = d.nav.entry ~= entry or d.nav.tab ~= tab
			d.nav = { entry = entry, tab = tab, rail = clamped, keep = d.nav.keep }
			if moved then
				ensureDetail(state, cx)
				rerender(cx)
			end
		end
		return
	elseif ev.ev == "keep" then
		keepEvent(state, v)
		return
	elseif ev.ev == "followed" then
		if d.go and tostring(d.go.seq) == v then
			d.go.followed = true -- a remounted UI (Tern reloading the entry) starts from the nav, not this go again
		end
		return
	elseif ev.ev == "preview" then
		previewRequest(state, cx, v)
		return
	elseif ev.ev == "need" then
		needEvent(state, v, cx)
		return
	elseif ev.ev == "acts" then
		-- JSON { [id]: { ev, value } } for the ids among PALETTE that act on the selection now, each a send the UI's own key or
		-- button makes; only those ids, only string ev and value, are kept
		local ok, body = pcall(tern.json.decode, v)
		local map, ids = {}, {}
		if ok and type(body) == "table" then
			for _, id in PALETTE do
				local a = body[id]
				if type(a) == "table" and type(a.ev) == "string" and type(a.value) == "string" and #a.ev <= 32 and #a.value <= 4096 then
					map[id] = { ev = a.ev, value = a.value }
					table.insert(ids, id)
				end
			end
		end
		d.palette = map
		writeActions(tostring(cx.pane), ids)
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
		request(state, cx, req)
		return
	end
	local at, rest = string.match(v, "^(%d+)(.*)$")
	if (ev.ev ~= "open" and ev.ev ~= "retry" and ev.ev ~= "act") or not at then
		return
	end
	if tonumber(at) ~= d.rev then
		cx:toast("info", "That changed before your click", "The dashboard shows what Roundhouse lists now")
		return
	end
	if ev.ev == "act" then
		local kind, dir, arg = string.match(rest, "^\n([%w%-]+)\n(.-)\n(.*)$")
		if kind == "all" and dir == "" then
			request(state, cx, { kind = "all", act = arg })
		elseif kind == "ctl" and dir ~= "" then
			request(state, cx, { kind = "ctl", dir = dir, act = arg })
		elseif (kind == "start" or kind == "slots") and dir ~= "" and string.match(arg, "^%d+$") then
			request(state, cx, { kind = kind, dir = dir, slots = tonumber(arg) })
		elseif kind == "retry-start" and dir ~= "" then
			request(state, cx, { kind = kind, dir = dir })
		end
		return
	end
	if ev.ev == "retry" then
		local r = read()
		if r.state ~= "live" or r.shell.head.error then
			Watcher.retry()
		end
		return
	end
	local kind, value = string.match(rest, "^\n(%S+)\n(.*)$")
	if kind then
		openDash(state, cx, kind, value)
	end
end

-- The window's and the sidebar's `action` events (ev.act, ev.value): back (the Overview), add (Add project), settings,
-- project <path>, item <id>, issue (JSON { path, id? }), ctl "<act> <dir>", all (value the act) or all=<act> (a click
-- splits it), answer-live and answer (JSON, a waiting agent's answer: Selection.answerLive), agents (the window's agents changed:
-- the watcher polls when they differ from what it last got), palette <id> (show-tab, open-evidence, open-issue or retry:
-- runs the send the UI said that id makes on its current selection) and retry (the watcher starts again at once).
local function actionEvent(state: any, ev: any, cx: BlockCx)
	local d = state.dash
	local act, value = ev.act, ev.value
	if act == "back" or act == "add" or act == "settings" then
		goTo(state, cx, { act })
	elseif act == "project" and type(value) == "string" then
		goTo(state, cx, { "project", value })
	elseif act == "item" and type(value) == "string" then
		goTo(state, cx, { "item", value })
	elseif act == "issue" and type(value) == "string" then
		local ok, want = pcall(tern.json.decode, value)
		if ok and type(want) == "table" and type(want.path) == "string" then
			goTo(state, cx, { "issue", want.path, if type(want.id) == "string" then want.id else nil :: any })
		end
	elseif act == "ctl" and type(value) == "string" then
		local a, dir = string.match(value, "^(%S+) (.+)$")
		if a and dir then
			goTo(state, cx, { "ctl", a, dir })
		end
	elseif type(act) == "string" and (act == "all" or string.sub(act, 1, 4) == "all=") then
		local a = if act == "all" then value else string.sub(act, 5)
		if type(a) == "string" and a ~= "" then
			goTo(state, cx, { "all", a })
		end
	elseif (act == "answer-live" or act == "answer") and type(value) == "string" then
		Selection.answerLive(cx, value)
	elseif act == "agents" then
		if Watcher.agentsMoved() then
			Watcher.pollNow()
		end
	elseif act == "palette" then
		local a = if type(value) == "string" then d.palette[value] else nil
		if value == "retry" and a then
			Watcher.retry() -- Retry's own rev may predate an update that came with no event, which would refuse it
		elseif a then
			-- the very send the UI's key or button makes, so its rev and refusal checks apply
			Dashboard.dashEvent(state, { ev = a.ev, value = a.value, key = "" }, cx)
		else
			cx:toast("info", "That action isn't available here now")
		end
	elseif act == "retry" then
		Watcher.retry()
	end
end

-- ── the block's hooks ────────────────────────────────────────────────────────────────────────────────────────────────
-- A kept Add project or Settings page asks for what it shows, as its entry does when it opens: once, and only with the
-- first answer in (before it a request is refused), so dashSettle runs it for a block reopened ahead of the watcher.
local function openedPage(state: any, cx: BlockCx)
	local d = state.dash
	if d.paged or not shellNow() then
		return
	end
	d.paged = true
	if d.waiting then
		return
	end
	local pg = d.nav.entry
	if pg == "add" then
		request(state, cx, { kind = "proj", op = "candidates" })
	elseif pg == "settings" then
		local f = d.nav.keep and d.nav.keep.forms
		local page = if type(f) == "table" and type(f.page) == "string" and (f.page == "global" or projectIn(shellNow(), f.page)) then f.page else "global"
		request(state, cx, { kind = "pref", op = "read", page = page })
	end
end

-- Adds the dashboard's fields to a block's state: nav from what the block saved, else kv `dashboard`; the init args (not a
-- reload's: they were handled once) as an entry point, waiting for the first answer.
function Dashboard.dashInit(state: any, cx: BlockCx, args: any, saved: any)
	local shell = shellNow()
	local nav = (if type(saved) == "table" then cleanNav(saved.nav, shell) else nil) or cleanNav(get("dashboard"), shell) or { entry = "overview", tab = "" }
	local d: any = { nav = nav, rev = 0, goSeq = 0, asked = {}, details = {}, labelNames = {}, acts = {}, palette = {}, feedKept = {} }
	state.dash = d
	sync(state)
	-- a kept selection on an Issues or Board tab names the issue whose detail reads first
	local keptIssue = nav.keep and type(nav.keep.issues) == "table" and nav.keep.issues[nav.entry]
	if (tabOf(nav) == "issues" or tabOf(nav) == "board") and type(keptIssue) == "table" and type(keptIssue.sel) == "string" then
		d.want = { dir = nav.entry, issue = keptIssue.sel }
	end
	if not saved and type(args) == "table" and #args > 0 then
		d.waiting = args
	end
	tern.timer(0, function()
		if blocks[cx] then
			drain(state, cx)
			ensureDetail(state, cx)
			openedPage(state, cx)
		end
	end)
end

-- After a new answer, before the block draws it: the shell the block checks against, an entry or go that's no longer listed
-- dropped, and what waited for the first answer run.
function Dashboard.dashSettle(state: any, cx: BlockCx)
	local d = state.dash
	sync(state)
	touch()
	local shell = shellNow()
	if shell then
		if not listedEntry(shell, d.nav.entry) then
			d.nav = { entry = "overview", tab = d.nav.tab, rail = d.nav.rail, keep = d.nav.keep }
		end
		if d.go and not listedEntry(shell, d.go.entry) then
			d.go = nil
		end
	end
	drain(state, cx)
	ensureDetail(state, cx)
	openedPage(state, cx)
end

-- What init rebuilds the navigation from.
function Dashboard.dashSave(state: any): any
	local n = state.dash.nav
	return { nav = { entry = n.entry, tab = n.tab, rail = n.rail, keep = n.keep } }
end

-- The block ended: its entry in tern.kv `actions` goes.
function Dashboard.dashEnd(_state: any, pane: any)
	writeActions(tostring(pane), nil)
end

-- Every event a block gets: the UI's sends and the window's and the sidebar's `action` events.
function Dashboard.dashEvent(state: any, ev: any, cx: BlockCx)
	if ev.ev == "action" then
		actionEvent(state, ev, cx)
	else
		uiEvent(state, ev, cx)
	end
end

-- ── draws outside a handler ──────────────────────────────────────────────────────────────────────────────────────────
-- What changes without an event reaches the UI through a draw of every block: the shell's controls and settings read
-- finishing (Watcher.shellBeat, which draws every block, is where shell.luau says its work moved), an answer going stale
-- (the Project blocks too: they show the same state), a request that's waited ASKED_S.
local function renderAll()
	for cx in blocks do
		cx:render()
	end
	for cx in Base.projectBlocks do
		cx:render()
	end
end
Watcher.later.dashSettle = Dashboard.dashSettle
Watcher.later.dashEnd = Dashboard.dashEnd

local shown = "" -- the state and age the blocks were last drawn with
local function tick()
	tern.timer(READ_MS, tick) -- first, so nothing below can end it
	if next(blocks) == nil and next(Base.projectBlocks) == nil then
		return
	end
	local r = read()
	local key = r.state .. (if r.state == "stale" then ago(r.age) else "")
	if key ~= shown then
		shown = key
		renderAll()
		return
	end
	local now = os.time()
	for cx, state in blocks do
		for _, at in (if state.dash then state.dash.asked else {}) do
			if now - at >= ASKED_S then
				cx:render()
				break
			end
		end
	end
end
tern.timer(READ_MS, tick)

-- ── the inbox ────────────────────────────────────────────────────────────────────────────────────────────────────────
-- Tern drops a session event sent to a block whose manifest names a `ui`, so the window halves (tern/window/block.luau,
-- for tern/window/surfaces.luau's presses and dojo.luau's Discuss outcomes too) hand an open block its `action` events as files: <data>/inbox/<at>-<seq>-<random>.json = { pane, ev, at }
-- (at: epoch seconds), one whole file per request. While a block is open this polls every INBOX_MS, oldest name first, at
-- most INBOX_BATCH files a poll; each file is read (at most INBOX_MAX bytes) and deleted, and applied through dashEvent
-- (a Project block's through Dashboard.projectAction, project.luau's) only when it is well formed, no older than
-- INBOX_STALE_S, and names a pane a block is open in: anything else is dropped
-- (a window that finds no block opens a new one with args instead). With no block open nothing is read; what waits there
-- is stale by the time one opens.
local INBOX_MS = 250 * Base.SCALE
local INBOX_STALE_S = 10
local INBOX_MAX = 64 * 1024
local INBOX_BATCH = 50
local function inboxApply(text: string)
	local ok, req = pcall(tern.json.decode, text)
	if not (ok and type(req) == "table" and type(req.pane) == "number" and type(req.at) == "number" and type(req.ev) == "table") then
		return
	end
	local ev = req.ev
	if ev.ev ~= "action" or type(ev.act) ~= "string" or (ev.value ~= nil and type(ev.value) ~= "string") or os.time() - req.at > INBOX_STALE_S then
		return
	end
	for cx, state in blocks do
		if cx.pane == req.pane then
			Dashboard.dashEvent(state, { ev = "action", act = ev.act, value = ev.value }, cx)
			cx:render()
			return
		end
	end
	for cx, state in Base.projectBlocks do
		if cx.pane == req.pane then
			Dashboard.projectAction(state, ev.act, ev.value or "", cx)
			cx:render()
			return
		end
	end
end
local function inboxPoll()
	tern.timer(INBOX_MS, inboxPoll) -- first, so nothing below can end it
	if next(blocks) == nil and next(Base.projectBlocks) == nil then
		return
	end
	local dir = tern.plugin.data .. "/inbox"
	local listed, names = pcall(tern.fs.list, dir)
	if not listed or type(names) ~= "table" then
		return
	end
	for i = 1, math.min(#names, INBOX_BATCH) do
		local path = `{dir}/{names[i]}`
		local read, text = pcall(tern.fs.read, path, INBOX_MAX)
		pcall(tern.fs.remove, path)
		if read and type(text) == "string" then
			local applied, err = pcall(inboxApply, text)
			if not applied then
				pcall(tern.log.warn, `roundhouse inbox: {tostring(err)}`)
			end
		end
	end
end
tern.timer(INBOX_MS, inboxPoll)

-- What a Project block (project.luau) shares with the dashboard: the answer as it is now, its issue parts and events
-- (each on the block's own store), and the bounds and texts the dashboard uses.
Dashboard.read = read
Dashboard.ago = ago
Dashboard.cut = cut
Dashboard.issuesPart = issuesPart
Dashboard.wantDetail = wantDetail
Dashboard.issueEvent = issueEvent
Dashboard.refusePost = refusePost
Dashboard.ISSUE_EVENTS = ISSUE_EVENTS
Dashboard.KEEP_READ = KEEP_READ
return Dashboard
