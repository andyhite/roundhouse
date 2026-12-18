--!strict
-- Shared by every host module (main.luau requires them; see it): the tower watcher's periods, PATH and the roundhouse
-- runner, the Names table the other modules add to, and the state more than one of them reads or writes (latest, gen,
-- blocks, kept: owned here, and read as Base.latest, Base.gen at each use, since the watcher reassigns them).
-- How modules share: each requires the modules whose exports it uses (`local Watcher = require("./watcher")`) and returns
-- its own exports, so no load order matters. Tern's require caches per VM and a cycle is an error, so where two modules call
-- each other the later one sets a slot on the earlier one's table (Watcher.later, set by shell.luau and dashboard.luau;
-- Supervisor.pollNow, set by watcher.luau), each commented where it is read.
local Base: any = {}

-- The tower watcher's periods (see "the tower watcher" in watcher.luau), scaled down by the tests (test/integration/tern-harness.js) as
-- the loop's are. Every BACKSTOP_MS the watcher gets its inputs again and answers, and every AGENTS_MS when the window's kv
-- agents or asked changed (waiting is what they say); one silent for 3 BACKSTOP_MS is killed. One that exits starts again
-- RESTART_MS later, the delay doubling up to RESTART_MAX_MS while each exits before a usable answer.
local SCALE = tonumber(tern.getenv("ROUNDHOUSE_TIME_SCALE") or "") or 1
local BACKSTOP_MS = 10000 * SCALE
local AGENTS_MS = 2000 * SCALE
local RESTART_MS = 1000 * SCALE
local RESTART_MAX_MS = 30000 * SCALE
-- tern.kv keys: each has one writer, since two VMs setting at once race (kv.json is rewritten whole and the
-- later rename wins). Host (main.luau and its modules): projects, tower, summary, discuss. Window (tern/window/main.luau
-- and dojo.luau): agents, asked, interactive, shown, indicator.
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
-- The plugin package is the whole repo, linked or installed, so the tool is always beside main.luau (tern.plugin.dir).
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

local function trim(s: string): string
	return string.match(s, "^%s*(.-)%s*$") or ""
end

-- s percent-encoded, every byte outside [A-Za-z0-9-._~] (a path's slashes too), for one part of a roundhouse:// URL.
local function esc(s: string): string
	return (string.gsub(s, "[^%w%-%._~]", function(c: string): string
		return string.format("%%%02X", string.byte(c))
	end))
end

-- The projects' display names (a kv entry's `name`), in one table. folder: what a project is called until it has a name
-- of its own (src/projects/project.ts's basename).
local Names: any = {}
function Names.folder(dir: string): string
	return string.match(dir, "([^/\\]+)[/\\]*$") or dir
end

-- s with each HOME path in it shown as ~ (src/runtime/platform.ts's homeText): HOME itself or HOME/…, not inside a longer
-- path or name. For display only: keys and argv keep the absolute path.
local HOME = tern.getenv("HOME") or ""
local function homeText(s: string): string
	if HOME == "" or HOME == "/" then
		return s
	end
	local out, i = {}, 1
	while true do
		local a, b = string.find(s, HOME, i, true)
		if not a then
			break
		end
		local before, after = if a > 1 then string.sub(s, a - 1, a - 1) else "", string.sub(s, b + 1, b + 1)
		local whole = not string.match(before, "[%w%.~/@%+%-]") and not string.match(after, "[%w%._%-]")
		table.insert(out, string.sub(s, i, a - 1) .. (if whole then "~" else HOME))
		i = b + 1
	end
	table.insert(out, string.sub(s, i))
	return table.concat(out)
end

-- Why process result r (what, run with a timeout of ms) failed: killed at its timeout, else its stderr, else its exit
-- status. A killed process has no status: "exited nil" would say nothing.
local function failureText(r: any, what: string, ms: number): string
	if r.timed_out then
		return `{what} timed out after {math.round(ms / 1000)} s`
	end
	return homeText(trim(if (r.stderr or "") ~= "" then r.stderr else `{what} exited {r.status}`))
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

Base.latest = {} -- { data, error } from the watcher's last answer; every block shows it
local blocks: { [BlockCx]: any } = {} -- each open `loops` block and its state (block.luau)
Base.projectBlocks = {} :: { [BlockCx]: any } -- each open `project` block and its state (project.luau)
-- Publishes each open Project block's project in kv `views` ({ [pane]: { dir, mount } }, written only through this), so
-- the window half (tern/window/dojo.luau) reuses a Project block beside a conversation only when it shows that project.
function Base.publishViews()
	local all = {}
	for cx, s in Base.projectBlocks do
		if s.dir then
			all[tostring(cx.pane)] = { dir = s.dir, mount = s.mount }
		end
	end
	pcall(tern.kv.set, "views", if next(all) then all else nil)
end
Base.gen = 0 -- inputs sent to the watcher (and its starts); a sent reply hides its issue until an answer to a later one

-- Repos whose loop was stopped from a block: false until a poll shows it stopped, then true until a poll
-- shows it running again, when it's dropped. Removing the project drops it too, so its card goes.
local kept: { [string]: boolean } = {}

Base.SCALE = SCALE
Base.BACKSTOP_MS = BACKSTOP_MS
Base.AGENTS_MS = AGENTS_MS
Base.RESTART_MS = RESTART_MS
Base.RESTART_MAX_MS = RESTART_MAX_MS
Base.PROJECTS = PROJECTS
Base.PATH = PATH
Base.NO_BUN = NO_BUN
Base.roundhouseArgv = roundhouseArgv
Base.trim = trim
Base.esc = esc
Base.Names = Names
Base.failureText = failureText
Base.homeText = homeText
Base.errorLine = errorLine
Base.roundhouse = roundhouse
Base.blocks = blocks
Base.kept = kept
return Base
