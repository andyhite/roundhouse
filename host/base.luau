--!strict
-- Shared by every host module (host.luau requires them in order; see it): H, the table they share, and what all of
-- them use: the tower watcher's periods, PATH and the roundhouse runner, the caret editor, small node helpers, the Names
-- and Issues tables the other modules add to, and the state more than one of them reads.
-- How modules share: each imports the locals of earlier modules it uses at its top (local x = H.x) and exports at its
-- bottom (H.x = x) those later ones use. A name another module assigns (latest, gen), or one a module calls before the
-- module defining it has loaded (pollNow, settle, openProject, refreshLives, allAction), is read through H at each use.
local H: any = {}

-- The tower watcher's periods (see "the tower watcher" in watcher.luau), scaled down by the tests (test/tern-harness.js) as
-- the loop's are. Every BACKSTOP_MS the watcher gets its inputs again and answers, and every AGENTS_MS when the window's kv
-- agents or asked changed (waiting is what they say); one silent for 3 BACKSTOP_MS is killed. One that exits starts again
-- RESTART_MS later, the delay doubling up to RESTART_MAX_MS while each exits before a usable answer.
local SCALE = tonumber(tern.getenv("ROUNDHOUSE_TIME_SCALE") or "") or 1
local BACKSTOP_MS = 10000 * SCALE
local AGENTS_MS = 2000 * SCALE
local RESTART_MS = 1000 * SCALE
local RESTART_MAX_MS = 30000 * SCALE
-- tern.kv keys: each has one writer, since two VMs setting at once race (kv.json is rewritten whole and the
-- later rename wins). Host (host.luau and its modules): projects, tower. Window (window.luau): agents, asked.
local PROJECTS = "projects"
-- The daemon's environment isn't the login shell's (it takes the PATH of whatever started Tern): every
-- process here gets bun's usual homes first, then the daemon's PATH, then the OS's usual system folders, the ones that exist
-- when the plugin loads (the OS is tern.runtime.os):
--   macOS: ~/.bun/bin, mise's install, ~/.local/bin, Tern's omp; then PATH, Homebrew's and /usr/local/bin.
--   Linux: ~/.bun/bin, mise's install, ~/.local/bin; then PATH and /usr/local/bin.
--   Windows: %USERPROFILE%\.bun\bin; then PATH. (The SDK names no omp folder for Windows.) Folders join with `;` and `\`.
-- ponytail: fixed folders, read once; read a configured bun path if one turns up elsewhere.
-- PATH, and NO_BUN: why bun can't start when none of those folders holds it (read once, as the folders are); nil when one
-- does.
local PATH, NO_BUN = (function(): (string, string?)
	local platform = tern.runtime.os
	local windows = platform == "windows"
	local sep, slash = if windows then ";" else ":", if windows then "\\" else "/"
	local home = (tern.getenv(if windows then "USERPROFILE" else "HOME")) or ""
	local dirs, seen = {}, {}
	local function add(dir: string)
		local ok, there = pcall(tern.fs.exists, dir)
		if ok and there and not seen[dir] then
			seen[dir] = true
			table.insert(dirs, dir)
		end
	end
	add(`{home}{slash}.bun{slash}bin`)
	if not windows then
		-- mise keeps each bun version in installs/bun/<version>: its `latest` link, else the last version listed
		local mise = home .. "/.local/share/mise/installs/bun"
		local ok, versions = pcall(tern.fs.list, mise)
		if ok and #versions > 0 then
			local version = if table.find(versions, "latest") then "latest" else versions[#versions]
			add(`{mise}/{version}/bin`)
		end
		add(home .. "/.local/bin")
	end
	if platform == "macos" then
		add(home .. "/Library/Application Support/Tern/omp/bin")
	end
	for dir in string.gmatch(tern.getenv("PATH") or (if windows then "" else "/usr/bin:/bin"), `[^{sep}]+`) do
		add(dir)
	end
	if platform == "macos" then
		add("/opt/homebrew/bin")
	end
	if not windows then
		add("/usr/local/bin")
	end
	local bun = if windows then "bun.exe" else "bun"
	for _, dir in dirs do
		local ok, there = pcall(tern.fs.exists, `{dir}{slash}{bun}`)
		if ok and there then
			return table.concat(dirs, sep), nil
		end
	end
	return table.concat(dirs, sep), `bun not found in {if #dirs > 0 then table.concat(dirs, ", ") else "any folder on PATH"}`
end)()
-- The plugin package is the whole repo, linked or installed, so the tool is always beside host.luau (tern.plugin.dir).
local BIN = tern.plugin.dir .. "/bin/roundhouse"
-- The argv of `bun BIN <args>`; bun is found on PATH, so no /usr/bin/env (Windows has none).
local function roundhouseArgv(args: { string }): { string }
	local argv = { "bun", BIN }
	for _, a in args do
		table.insert(argv, a)
	end
	return argv
end
-- (roundhouse(), which runs it, is below errorLine.)

-- Button icons. A button shows an icon or keycaps, never both: a keycap already marks it, and both crowd it. So the
-- buttons that take keys (Reply, Show tab, Evidence, Open issue, Retry, the dialogs' ↵ and Esc, a modal's default) have
-- none. LOOP_ICONS: a project's own buttons and its card menu's rows, by act (towerView's buttons and card.menu ids).
local LOOP_ICONS = { start = "play", ["retry-start"] = "repeat", setup = "wrench", add = "plus", pause = "pause", resume = "play",
	restart = "repeat", stop = "stop", slots = "sliders", open = "open", remove = "trash" }

local function trim(s: string): string
	return string.match(s, "^%s*(.-)%s*$") or ""
end

-- The projects' display names (a kv entry's `name`), in one table. folder: what a project is called until it has a name
-- of its own (src/project.js's basename); FIELD: the name field's id in the overlay.
local Names: any = {}
function Names.folder(dir: string): string
	return string.match(dir, "([^/\\]+)[/\\]*$") or dir
end

-- Why process result r (what, run with a timeout of ms) failed: killed at its timeout, else its stderr, else its exit
-- status. A killed process has no status: "exited nil" would say nothing.
local function failureText(r: any, what: string, ms: number): string
	if r.timed_out then
		return `{what} timed out after {math.round(ms / 1000)} s`
	end
	return trim(if (r.stderr or "") ~= "" then r.stderr else `{what} exited {r.status}`)
end

-- A raised error's first line, without Luau's `runtime error: ` (not its traceback).
local function errorLine(e: any): string
	return (string.gsub(string.match(tostring(e), "^[^\n]*") or "", "^runtime error: ", ""))
end
-- Runs `bun BIN <args>` in cwd and calls done with the process result; a run that can't start throws, naming why (callers that must survive pcall it).
local function roundhouse(args: { string }, cwd: string, timeout: number, done: (any) -> ())
	local ok, err = pcall(tern.process.run, roundhouseArgv(args), { cwd = cwd, env = { PATH = PATH }, timeout_ms = timeout }, done)
	if not ok then
		error(NO_BUN or errorLine(err), 0)
	end
end

-- The editor's offsets (cursor, edit events) are in UTF-16 units; drafts are Luau byte strings.
local function u16(s: string): number
	local n = 0
	for _, c in utf8.codes(s) do
		n += if c > 0xFFFF then 2 else 1
	end
	return n
end

-- The byte index where UTF-16 offset u falls in s: inside a surrogate pair rounds down, past the end clamps.
local function at16(s: string, u: number): number
	local n = 0
	for p, c in utf8.codes(s) do
		local w = if c > 0xFFFF then 2 else 1
		if n + w > u then
			return p
		end
		n += w
	end
	return #s + 1
end

-- Puts text over UTF-16 range from..to of texts[key], the caret (carets[key]) after it, or at caret when given: a
-- reply or answer draft (state.drafts, state.cursors) or an overlay's field (the dialog and its carets).
local function splice(texts: any, carets: any, key: string, from: number, to: number, text: string, caret: number?)
	local d = texts[key] or ""
	local head = string.sub(d, 1, at16(d, math.min(from, to)) - 1) .. text
	texts[key] = head .. string.sub(d, at16(d, math.max(from, to)))
	carets[key] = caret or u16(head)
end

-- The UTF-16 offset of the character boundary before (by -1) or after (by 1) offset c in s, clamped to its ends.
local function step16(s: string, c: number, by: number): number
	local b = at16(s, c)
	local to = if by < 0 then (if b > 1 then utf8.offset(s, -1, b) else 1) else (if b <= #s then utf8.offset(s, 2, b) else #s + 1)
	return u16(string.sub(s, 1, (to :: number) - 1))
end

local Caret = {}

-- The block's one caret editor, under every field (the reply and answer drafts, the issue sheet's comment and Add label,
-- the overlay's fields, the filter, the settings' text rows and search): texts[field] and its caret carets[field] (the
-- end until one is placed), in UTF-16 units. A one-line field (lines false) drops the newlines typed or pasted into it.
-- Caret.edit puts text over from..to, the caret after it (or at caret, when nothing was dropped).
function Caret.edit(texts: any, carets: any, field: string, from: number, to: number, text: string, lines: boolean?, caret: number?)
	local clean = if lines then text else (string.gsub(text, "[\r\n]", ""))
	splice(texts, carets, field, from, to, clean, if clean == text then caret else nil)
end

-- A key in that editor: ←/→, Home and End move the caret ("move"); ⌫, typing and paste edit at it, and ↵ too in a
-- multi-line field ("edit"); nil for a key it doesn't take (⌘ and ⌃ chords but paste among them).
function Caret.key(texts: any, carets: any, field: string, key: Key, lines: boolean?): string?
	local s = texts[field] or ""
	local c = carets[field] or u16(s)
	if key.name == "left" or key.name == "right" then
		carets[field] = step16(s, c, if key.name == "left" then -1 else 1)
		return "move"
	elseif key.name == "home" or key.name == "end" then
		carets[field] = if key.name == "home" then 0 else u16(s)
		return "move"
	elseif key.name == "backspace" then
		Caret.edit(texts, carets, field, step16(s, c, -1), c, "", lines)
	elseif key.name == "enter" and lines then
		Caret.edit(texts, carets, field, c, c, "\n", lines)
	elseif key.text and not ((key.meta or key.ctrl) and key.name ~= "paste") then
		Caret.edit(texts, carets, field, c, c, key.text, lines)
	else
		return nil
	end
	return "edit"
end

-- The node id of the view's only editor (the reply or answer field, or a structured question's Something else… input),
-- as the worker names it: each child
-- is <parent id>.<its key, else its 0-based index>. The focus op names it.
local function editorId(n: any, id: string): string?
	if (n.k == "editor" and not (n.p and n.p.key == "issue-comment")) or (n.k == "input" and n.p and n.p.key == "ask.other") then
		return id
	end
	for i, c in n.c or {} do
		local found = editorId(c, id .. "." .. tostring(if c.p and c.p.key ~= nil then c.p.key else i - 1))
		if found then
			return found
		end
	end
	return nil
end
-- The node id of the first node under n (whose id is id) keyed key, else nil: the issue sheet's comment and label fields,
-- which editorId leaves out (they take no focus of their own: a click or Add label does).
local function keyedId(n: any, id: string, key: string): string?
	if n.p and n.p.key == key then
		return id
	end
	for i, c in n.c or {} do
		local found = keyedId(c, id .. "." .. tostring(if c.p and c.p.key ~= nil then c.p.key else i - 1), key)
		if found then
			return found
		end
	end
	return nil
end
-- The Issues view's parts, in one table, which every module adds to. SORTS and CLOSED's choices
-- (closedItems): the sorts, and Hide or Last <doneDays> days for closed issues (board.doneDays). HEAD (its head row's
-- id, views.luau) and its functions follow in issues.luau.
local Issues: any = {
	SORTS = { { id = "queue", label = "Queue" }, { id = "priority", label = "Priority" }, { id = "updated", label = "Updated" }, { id = "created", label = "Created" } },
}
-- The closed control's choices for a project whose Done window is days (>0) long.
function Issues.closedItems(days: number): { any }
	return { { id = "hide", label = "Hide" }, { id = "recent", label = `Last {days} {if days == 1 then "day" else "days"}` } }
end

H.latest = {} -- { data, error } from the watcher's last answer; every block draws it
local blocks: { [BlockCx]: any } = {} -- each open block and its state (selection, drafts, replies)
H.gen = 0 -- inputs sent to the watcher (and its starts); a sent reply hides its issue until an answer to a later one

-- Repos whose loop was stopped from a block: false until a poll shows it stopped, then true until a poll
-- shows it running again, when it's dropped. Removing the project drops it too, so its card goes.
local kept: { [string]: boolean } = {}
-- Each running loop's preview, shared by every open block (see refreshLives).
local lives: { [string]: any } = {}

-- node with its key set (builders that take no props).
local function keyed(n: any, key: string): any
	n.p = n.p or {}
	n.p.key = key
	return n
end

H.SCALE = SCALE
H.BACKSTOP_MS = BACKSTOP_MS
H.AGENTS_MS = AGENTS_MS
H.RESTART_MS = RESTART_MS
H.RESTART_MAX_MS = RESTART_MAX_MS
H.PROJECTS = PROJECTS
H.PATH = PATH
H.NO_BUN = NO_BUN
H.roundhouseArgv = roundhouseArgv
H.LOOP_ICONS = LOOP_ICONS
H.trim = trim
H.Names = Names
H.failureText = failureText
H.errorLine = errorLine
H.roundhouse = roundhouse
H.u16 = u16
H.Caret = Caret
H.editorId = editorId
H.keyedId = keyedId
H.Issues = Issues
H.blocks = blocks
H.kept = kept
H.lives = lives
H.keyed = keyed
return H
