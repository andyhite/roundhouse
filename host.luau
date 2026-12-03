--!strict
-- Host half (runs in the daemon). It hands the projects the block lists and the window's agent states (tern.kv
-- `agents`, written by window.luau) to one long-lived `roundhouse tower --watch` (src/tower.js, beside this plugin; see
-- "the tower watcher" below), which answers at once when Tern reports a change to a loop session (EVENTS below), the
-- window says its agents changed (and they differ from what the watcher last got), a block opens, or an action or Start
-- runs; whenever a listed loop's state files change (a feed line, a claim, main's check); and every 10 s, the backstop for
-- what neither shows. What it answers feeds:
-- - the `roundhouse.loops` blocks: a resizable rail (towerView's rail: Overview, Needs you with its count, then each
--   project with its busy/slots · state, needs-you count and tone, Add project and Settings at its bottom) beside the page of the
--   entry selected; a block narrower than RAIL_COLS shows a dropdown of the same entries at its top instead. The
--   Overview's page: a head row (the name, towerView's head meta and freshness, and at its right Restart all as a split
--   button whose menu holds Start all and Stop all, then Add project), the update notice and the stats strip under it
--   (towerView's all and stats, none while no project is listed), then one card per project (towerView's sections' card:
--   its state, needs you, slot meter, main, queue, check time and running sessions as agent rows; see projectsView). Needs
--   you's page: the inbox (inboxView), its head its count and filter (All, Questions, Proposals, Approvals: towerView's
--   inbox), then every project's questions, proposals, waiting agents, alerts and blocked runs (and a project that
--   can't be read, as unknown) in a list beside the selected item, answered in place. ↵ on a selected card, a click on its
--   summary or a session row, or Open in its menu opens a project's page (as do its rail entry, the block's project
--   argument, or window.luau's Go to project):
--   its name, state badge, path and freshness, its own buttons at the right, its stats strip (towerView's section page),
--   then its tabs, each with only that project's rows (towerView's views and scoped lists): Sessions, its sessions,
--   idle slots, waits and blocked runs as rows of fixed columns over a second line (sessionRow), its held-back issues
--   as one muted line, then under a Recent head and its count the project's latest finished sessions as rows of the
--   same columns (towerView's recent: an outcome badge, how long each ran, its cost, when it ended; a range pager under
--   them); Needs you, its own inbox; Issues, its head row (the filter field, the
--   sort: Queue, Priority, Updated, Created; the status: All or one; closed issues: Hide or Last <doneDays> days, none with 0), then the
--   project's issues as a tree, each child's node nested in its parent's (towerView's scoped issues: Queue numbers
--   the loop's picks in its order and mutes the rest, why after their title); a parent's chevron, ←/→ and a double-click
--   close and open it, and the parents closed, the sort, the controls and the selection outlive a poll;
--   Board, a column per board.columns entry with its count (towerView's scoped issues' board: by default Triage … Blocked, then Done,
--   which doneDays 0 removes), each open
--   issue's card in its status's column, scrolling sideways when they don't fit (Issues.boardView); its head says how many open issues no column shows; ↑/↓ move within a
--   column, ←/→ to the next column with a card, and the selected card's column is kept in view, a poll moving it too;
--   Feed, its head row (the filter field and the level filter: All, Warn+, Landed), the landed heatmap of the last 7 days
--   by hour and today's bars by hour, then its loop's feed entries newest first as a timeline under a rule per day, a Show more row
--   under them. A selected session (Sessions: a running or a recent one) opens its sheet at the right (sessionSheet), a
--   selected issue (Issues, or a Board card) its own (Issues.sheet; in a narrow block in the page's place); another selected
--   row's card stacks under its list (none while nothing is selected); Needs you's selected item is beside its list.
--   Tab/⇧Tab, [ and ] or
--   a click switch tabs; ↑/↓ step through both Sessions sections as one list, ←/→ page Recent while a row in it is selected (dropping a selected row the new page doesn't show), and show more or fewer of
--   the Feed; `/` there and in Issues opens a one-line filter (a row's `find` text, or an issue's id and title, holds what's typed, ignoring case; the pager counts
--   the matches; Esc clears it and closes the field; a tab change clears it too); a click in the field opens it
--   too. Esc, where nothing else takes it, gives the rail (or dropdown)
--   the keys: ↑/↓ show the entry before or after, ↵, → or Esc give them back to the page. A status bar pinned under
--   the view (the view's dock, towerView's bar) shows the loops' live status, and its ? the keys that act on the selection (towerView's keys);
-- - tern.kv `tower`, for the window: `sessions` (pane -> project, issue, role, title), `waiting` (the loop
--   sessions whose agent waits, in pane order, which Next waiting agent picks from: towerView's own),
--   `status` (each running loop's repo and worktree dirs, with its status-line segments) and `carly`
--   (towerView's context line and loops export for Carly), set only when kv holds something else.
-- - `cx:status` on each block (towerView's blockStatus): an error, a question waiting on you, else cleared.
-- What to show, in what order, what each row's actions act on, which row ↑/↓ and the loop keys reach, which button is
-- primary and what deserves a toast are decided there (towerView's select and toast), where `bun test` covers it. A
-- watcher that exits, or an answer that can't be drawn, runs `roundhouse tower --outage` (not when env found no bun: that
-- would fail the same way): its kept snapshot drawn stale (towerView's head, rows and status-line segments) until the
-- watcher, started again, answers. If that fails too the old answer stays with the error card (Retry or `r` starts it at
-- once); a process killed at its timeout says so (failureText). With nothing to draw the view's place is a
-- skeleton until the first answer, an empty state with Add project while no project is listed, or that error
-- card; each view's table says what's missing with no rows (towerView's views' `empty`).
--
-- The projects it lists are the plugin's, in tern.kv PROJECTS ({ {path} }, each a main checkout), shown
-- whether or not their loop runs. Add project opens an overlay in the block's layer: a filter over
-- `roundhouse project candidates`, grouped, with Other folder… last, which swaps the filter for a path
-- field; Add on a loop it doesn't list adds that repo, and either goes through `project resolve`. Set up
-- opens one with the check and the kata Project (towerView's suggestions filled in; Project read-only when .kata.toml
-- binds one, Tab moves between them) and runs `project setup` (roundhouse init, --project the Project), then lists what
-- it wrote and says to commit it; init's refusal of a name another checkout uses opens the overlay again with the
-- refusal, Project focused. Remove only drops the entry. An overlay never takes the
-- keyboard: while one is open (state.dialog) every key goes to it, as typing goes to the drafts. Its fields edit at
-- a caret that ←/→, Home, End and a click move.
--
-- Start (a listed, set-up, stopped project) opens a panel in its card: the slot count (the project's
-- kv entry keeps the last one used; else 2) in a stepper field, and `roundhouse --dry-run --json` for that
-- count, rerun on each change. Start loop keeps the count and marks the project to keep running: the host half runs its
-- loop headless, with no tab or pane of its own, and keeps it running (see "keeping loops running" below).
-- Its row and card show it starting (Cancel start drops the mark until the loop's process is launched; from then on
-- it's stopped, not cancelled), then running or the loop's startup error.
--
-- Row actions: a click selects a row (each view keeps its own selection), ↑/↓ move it within the active view; a
-- selected row a poll no longer lists is dropped, its card with it.
-- The selected session's sheet (towerView's target detail; sessionSheet) shows its facts, its lifecycle and its recent tool
-- steps, Evidence, Stop session and Open tab in its footer; Esc or its close button closes it, ↑/↓ move to the next
-- session. Stop session asks in a modal, then closes the session's tab (`tern close`, as the loop does).
-- A Needs you row's card shows, under its head, its Show tab, Evidence and Open issue buttons (every card has its action
-- row there), then its facts. ↵, Open tab, Show tab or a double-click on a running session shows its Tern tab:
-- focusing is window-only, so the block opens roundhouse://focus/<pane>, which window.luau claims. `e` or
-- Evidence opens the issue's .evidence/<id>/ in its worktree, `i` or Open issue runs `kata ui <id>` in the repo's main checkout
-- (kata's web UI on that issue). Needs you's items and Feed rows name each issue by its title, its id after it.
-- A right-click on a row offers towerView's menu for it (the actions that can run
-- there); a choice selects the row and runs what its key runs (menuKeys, rowKey), Reply only selecting it.
--
-- Selecting an issue waiting on you in Needs you shows, beside the list, the session's message and a reply field, focused.
-- Keys typed while one is selected edit its draft at its caret, which a click places; typing over Tern's own selection
-- arrives as an `edit` event (the block's `edit` feature). Reply (or ⌘↵) runs `roundhouse reply <id> -m <draft>` in the
-- repo, which posts it as yours and puts the issue back in the queue. A failed reply keeps the draft and shows the
-- error; sending again never posts twice (reply's own rule). A sent issue stays hidden until a poll started after it,
-- which drops it from towerView's needs once its needs-human label is gone, and the next item is selected in its place.
-- A structured question (work.question) is a `questions` of its options, the recommended one marked: a click picks
-- one, Something else… takes a typed answer instead, and its Reply sends the answer picked or typed the same way.
-- A question (towerView's target `unblock`, its project's count of questions) also has Unblock with agent and, from two,
-- Walk me through all N: `roundhouse unblock <id>` (or `--all`) in the repo opens an omp tab that walks you through them
-- (src/unblock.js), which the block then shows (roundhouse://focus/<block>); a failure toasts why. A tracker ticket's
-- mirror (towerView's target `plan`) has Plan with agent in their place: `roundhouse plan <id>` (src/plan.js) the same way.
--
-- A project with a source (towerView's section `sync`) shows in its page's head the last sync's state (under its name)
-- and Sync now (first of its buttons), which runs `roundhouse sync` in its checkout (loop running or not): disabled,
-- reading Syncing…, until it ends, then a poll draws the new state; a failure toasts its error. One run per project at
-- a time in a block (its state.syncing).
-- An issue with a pending proposed change to the guarded files (276f) is an item of kind proposal: it shows its files,
-- branch and author, its diff, a reason field, Approve (`roundhouse approve <id>`, ⌘↵ while no question comes with it)
-- and Reject (`roundhouse approve <id> --reject -m <draft>`, the draft being the reason; disabled while it's empty). An
-- error shows under it and keeps the item; a success toasts the command's message and hides it as a sent reply does.
--
-- A running loop's card head has its controls (towerView's `controls`, among its `buttons`): Pause or Resume, Restart
-- (a listed project's loop) and Stop, each running `roundhouse <flags>` in the repo; `p` does the same for the selected row's loop. Stop asks
-- first in a modal over the block, saying how many of its sessions run: Stop now (`--stop --now`, the default on ↵:
-- they run on and its next start picks them up), Let them finish (`--stop`) and Cancel. Stop and `s` open it; Esc or
-- Cancel closes it, and so does its loop stopping by itself or its project's removal. A loop
-- stopped from here stays shown, as stopped, until it runs again (`--keep`). Restart runs `--stop --now`, then keeps
-- the project running with the loop's slots and session (keepRunning); the supervisor starts the next loop once the
-- detached one is gone. The head row's Start all, Stop all and Restart all, the update notice's Restart and the
-- palette's commands (window.luau) run one project's action on each listed project towerView's `all` names
-- (allAction), Stop all through the same modal; the head lists the projects whose action failed.
-- A running loop that isn't draining (towerView's `live`) has Slots… in its Overview card's menu, which opens in the card a Slots stepper that only changes the
-- field; Apply runs `roundhouse --slots N` in the repo once (enabled while the field differs from the count the loop
-- runs), Revert puts it back, Close or Esc closes it, and the project's kv entry follows the count the loop runs, so a restart
-- keeps it. Under it, read-only, what the loop would launch now and why the rest is skipped: `roundhouse
-- --dry-run --json` at the loop's own slots, rerun whenever live.key changes (a slot change, Pause or Resume,
-- a session starting or ending). It claims nothing and calls no model, so it can't run clash detection.
-- Selecting a session whose agent waits for input (kv `asked`, from window.luau, says what it asked) shows
-- that above an answer field in its card, edited the same way. cx.agents is window-only, so Send publishes the answer
-- as main.ask and opens roundhouse://answer (see ask); window.luau delivers it and answers with an `answered`
-- action: the draft goes, or stays with the reason under the field.
--
-- Selecting a blocked run shows in its card why it's blocked and the steps to clear it (clearSteps in src/core.js);
-- a session the loop's watch alerts about, what the alert says.
-- A loop's alerts toast once, as error toasts naming the project, like the other notices (towerView's toast: notices
-- new at once share one, at the most severe one's level).
--
-- One button on screen is primary (the design guide's rule; primary below): an open overlay's (a confirm modal's too), else
-- the selected field's Send, else Start loop on the panel opened or stepped last, else the selected project's
-- Start or Set up. The rest draw default. ↵ on a project's card in the Overview opens its Project mode (Start loop while its
-- Start panel's button is the primary).
-- A plugin reload or Tern restart starts each open block again from what its save returned: its drafts (not
-- one being sent) and their cursors, its mode, view and selected row. Its first poll drops a selection or project that's gone.

-- The tower watcher's periods here (see "the tower watcher" below), scaled down by the tests (test/tern-harness.js) as
-- the loop's are. Every BACKSTOP_MS the watcher gets its inputs again and answers, and every AGENTS_MS when the window's kv
-- agents or asked changed (waiting is what they say); one silent for 3 BACKSTOP_MS is killed. One that exits starts again
-- RESTART_MS later, the delay doubling up to RESTART_MAX_MS while each exits before a usable answer.
local SCALE = tonumber(tern.getenv("ROUNDHOUSE_TIME_SCALE") or "") or 1
local BACKSTOP_MS = 10000 * SCALE
local AGENTS_MS = 2000 * SCALE
local RESTART_MS = 1000 * SCALE
local RESTART_MAX_MS = 30000 * SCALE
-- tern.kv keys: each has one writer, since two VMs setting at once race (kv.json is rewritten whole and the
-- later rename wins). Host (this file): projects, tower. Window (window.luau): agents, asked.
local PROJECTS = "projects"
-- The daemon's environment isn't the login shell's (it takes the PATH of whatever started Tern): every
-- process here gets bun's usual homes first, then the daemon's PATH, then the OS's usual system folders, the ones that exist
-- when the plugin loads (the OS is tern.runtime.os):
--   macOS: ~/.bun/bin, mise's install, ~/.local/bin, Tern's omp; then PATH, Homebrew's and /usr/local/bin.
--   Linux: ~/.bun/bin, mise's install, ~/.local/bin; then PATH and /usr/local/bin.
--   Windows: %USERPROFILE%\.bun\bin; then PATH. (The SDK names no omp folder for Windows.) Folders join with `;` and `\`.
-- ponytail: fixed folders, read once; read a configured bun path if one turns up elsewhere.
-- PATH, and NO_BUN: why bun can't start when none of those folders holds it (read once, as the folders are); nil when one
-- does. One function, so the main chunk gains no locals (Luau allows it 200).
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
-- The plugin package is the whole repo, linked or installed, so the tool is always beside this file.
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
-- buttons that take keys (Reply, Show tab, Evidence, Open tab, Retry, the dialogs' ↵ and Esc, a modal's default) have
-- none. LOOP_ICONS: a project's own buttons and its card menu's rows, by act (towerView's buttons and card.menu ids).
local LOOP_ICONS = { start = "play", ["retry-start"] = "repeat", setup = "wrench", add = "plus", pause = "pause", resume = "play",
	restart = "repeat", stop = "stop", slots = "sliders", open = "open", remove = "trash" }

local function trim(s: string): string
	return string.match(s, "^%s*(.-)%s*$") or ""
end

-- The projects' display names (a kv entry's `name`), in one table: the main chunk's locals are nearly spent. folder: what
-- a project is called until it has a name of its own (src/project.js's basename); FIELD: the name field's id in the overlay.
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
-- The Issues view's parts, in one table (a Luau chunk holds at most 200 locals). SORTS and CLOSED's choices
-- (closedItems): the sorts, and Hide or Last <doneDays> days for closed issues (board.doneDays). HEAD (its head row's
-- id) and its functions follow below.
local Issues: any = {
	SORTS = { { id = "queue", label = "Queue" }, { id = "priority", label = "Priority" }, { id = "updated", label = "Updated" }, { id = "created", label = "Created" } },
}
-- The closed control's choices for a project whose Done window is days (>0) long.
function Issues.closedItems(days: number): { any }
	return { { id = "hide", label = "Hide" }, { id = "recent", label = `Last {days} {if days == 1 then "day" else "days"}` } }
end
-- An issue's Attempts table in the selected row's card (towerView's history part with rows): oldest first, its
-- Total last. A card too narrow for all six hides #, then Ran, then Started, then Role; Outcome and Cost stay.
local ATTEMPT_COLS = {
	{ id = "n", head = "#", align = "end", mono = true, priority = 1 },
	{ id = "role", head = "Role", priority = 4 },
	{ id = "started", head = "Started", mono = true, priority = 3 },
	{ id = "ran", head = "Ran", mono = true, priority = 2 },
	{ id = "outcome", head = "Outcome", grow = 1, priority = 5 },
	{ id = "cost", head = "Cost", align = "end", mono = true, priority = 5 },
} :: { any }

local latest: any = {} -- { data, error } from the watcher's last answer; every block draws it
local blocks: { [BlockCx]: any } = {} -- each open block and its state (selection, drafts, replies)
local gen = 0 -- inputs sent to the watcher (and its starts); a sent reply hides its issue until an answer to a later one
-- The watcher's last answer's toast (towerView's: what's new since the answer before), shown once by the next publish,
-- and its seen, which a watcher started again carries on from (--seen), so a restart neither drops nor repeats one.
-- nil after a load: the first answer only learns.
local toast: any = nil
local seen: any = nil
-- tern.kv `tower` for the window, set only when kv holds something else (a stale answer carries towerView's
-- stale segments). Another VM's set at the same instant can drop this one (the last rename wins, and the
-- window writes `agents` on every agent change), so it's compared with what kv holds, not what was last set.
local function writeTower(data: any)
	local tower = { sessions = data.sessions, waiting = data.waiting, status = data.status, carly = data.carly }
	local text = tern.json.encode(tower)
	local ok, held = pcall(tern.kv.get, "tower")
	if not ok or tern.json.encode(held) ~= text then
		tern.kv.set("tower", tower)
	end
end
-- Repos whose loop was stopped from a block: false until a poll shows it stopped, then true until a poll
-- shows it running again, when it's dropped. Removing the project drops it too, so its card goes.
local kept: { [string]: boolean } = {}
-- Each running loop's preview, shared by every open block (see refreshLives).
local lives: { [string]: any } = {}

-- The listed projects' paths, in the order they were added; while kv can't be read, the last list it read (not none:
-- the watcher would forget every project and the block draw "No projects yet"). The last list lives in a do block:
-- the main chunk is at Luau's 200-local limit.
local listed: () -> { string }
do
	local last: { string } = {}
	function listed(): { string }
		local ok, list = pcall(tern.kv.get, PROJECTS)
		if not ok then
			return last
		end
		local paths = {}
		for _, p in (if type(list) == "table" then list else {}) do
			if type(p) == "table" and type(p.path) == "string" then
				table.insert(paths, p.path)
			end
		end
		last = paths
		return paths
	end
end

-- ── keeping loops running ──────────────────────────────────────────────────────────────────────
-- A listed project's kv entry has run = true from Start until a stop: Stop or Stop now from the block, or
-- `roundhouse supervise` finding the loop stopped or failed at startup. While any has it, this
-- asks `roundhouse supervise` (src/supervise.js; the rule is supervision() in src/core.js, where bun test
-- covers it) what to do about each, and starts `bun <the plugin's bin/roundhouse> run --session S --slots N`
-- in the main checkout when it says start, waiting the delay it gives. A loop that's already running (its
-- lock's owner lives: one this VM started, one an earlier load of the plugin or daemon left running, or one
-- started by hand) is adopted: watched through its lock, never started twice. The entry's `since` is when
-- its loop was last launched, or first adopted (supervise's clock), so a loop that stops after it, a reload in between or not, isn't
-- taken for a crash. The loop is a tern.process.spawn child, never stopped by this VM going away; the entry's `pid` is
-- that child's, so a loop that ends after a reload (Tern reports that as a process_exit event, its exit callback having
-- gone with the old VM) is matched to its project and reaches supervise with its status and stderr, as one this VM
-- watched does. What only this VM can know (its process while it runs, the backoff) is lost on reload.
-- Supervise rounds come every SUPERVISE_MS, the backstop for a loop this VM didn't start, and at once when a loop
-- this VM started exits or a start's delay falls due.
local SUPERVISE_MS = 10000 * SCALE
local pollNow: () -> () -- below: a loop launched or exited changes what the block shows
local STDERR_KEEP = 4000 -- bytes of a loop's stderr kept for supervise
local procs: { [string]: boolean } = {} -- dirs whose loop process this VM started and that still runs
local exits: { [string]: any } = {} -- how that process ended ({ status, ms, stderr, timedOut }), until the next launch
local backoff: { [string]: number } = {} -- the delay its last restart waited
local quick: { [string]: number } = {} -- fast silent exits in a row up to its last launch (supervise's `quick`)
local due: { [string]: number } = {} -- tern.now() at which a start supervise answered may launch
local retrying: { [string]: number } = {} -- supervise's `now` on the first of an unbroken run of retry answers
local supervising = false
local again = false -- a round was asked for while one ran: run it once that one's answer is in
local supervise: () -> ()

local function entries(): { any }
	local ok, list = pcall(tern.kv.get, PROJECTS)
	return if ok and type(list) == "table" then list else {}
end

-- Sets fields (false clears one) on dir's kv entry, if it's still listed. A kv.get that raises raises here, before
-- anything is written: writing back a list it couldn't read would delete every project.
local function setEntry(dir: string, fields: { [string]: any })
	local list = tern.kv.get(PROJECTS)
	if type(list) ~= "table" then
		return
	end
	for _, p in list do
		if type(p) == "table" and p.path == dir then
			for k, v in fields do
				p[k] = if v == false then nil else v
			end
		end
	end
	tern.kv.set(PROJECTS, list)
end

-- The listed projects' display names (kv entries' `name`) as tower's --names JSON; nil while none has one.
function Names.arg(): string?
	local names, any = {}, false
	for _, p in entries() do
		if type(p) == "table" and type(p.path) == "string" and type(p.name) == "string" and p.name ~= "" then
			names[p.path], any = p.name, true
		end
	end
	return if any then tern.json.encode(names) else nil
end

local function wanted(): { any }
	local out = {}
	for _, p in entries() do
		if type(p) == "table" and type(p.path) == "string" and p.run == true then
			table.insert(out, p)
		end
	end
	return out
end

-- Moves the listed project dir to the 0-based place `to` among the shown projects (a drag's value, or one step of ⌥↑/⌥↓):
-- kv projects is the order everywhere (the tower lists --project's order), and the answers already drawn follow it at
-- once, so a dragged row doesn't spring back while the next answer comes. False when dir isn't listed or doesn't move.
local function moveProject(state: any, dir: string, to: number): boolean
	local list, from = entries(), nil
	for i, p in list do
		if type(p) == "table" and p.path == dir then
			from = i
		end
	end
	to = math.clamp(to + 1, 1, #list)
	if not from or from == to then
		return false
	end
	table.insert(list, to, table.remove(list, from))
	tern.kv.set(PROJECTS, list)
	local at = {}
	for i, p in list do
		if type(p) == "table" then
			at[p.path] = i
		end
	end
	for _, data in { state.data, latest.data } do
		if data then
			local was = {}
			for i, s in data.sections do
				was[s] = i
			end
			table.sort(data.sections, function(a, b) -- unlisted ones last, in the order they came
				local x, y = at[a.dir] or math.huge, at[b.dir] or math.huge
				return if x ~= y then x < y else was[a] < was[b]
			end)
			local ids = {}
			for _, s in data.sections do
				table.insert(ids, s.row.id)
			end
			data.select.pages.all.projects = { ids }
		end
	end
	pollNow()
	return true
end

local function launch(p: any, args: { string }, since: number, delay: number, fast: number)
	local dir, started = p.path, tern.now()
	-- the entry first: when kv can't take it, nothing is marked launched and the next round tries again
	if not pcall(setEntry, dir, { since = since, pid = false }) then
		return
	end
	procs[dir], exits[dir], due[dir], backoff[dir], quick[dir] = true, nil, nil, delay, fast
	for cx in blocks do -- its card stops offering Cancel start now, not a poll later
		cx:render()
	end
	local said = ""
	local ok, child = pcall(tern.process.spawn, roundhouseArgv(args), {
		cwd = dir,
		env = { PATH = PATH },
		stderr = function(line: string)
			said = string.sub(said .. line .. "\n", -STDERR_KEEP)
			tern.log.warn(`roundhouse: {dir}: {line}`) -- as it arrives, not once the loop ends
		end,
		exit = function(r: any)
			procs[dir] = nil
			exits[dir] = { status = r.status, ms = tern.now() - started, stderr = said, timedOut = false }
			pcall(setEntry, dir, { pid = false }) -- a kv that can't be written still lets supervise see the exit
			supervise()
			pollNow()
		end,
	})
	if ok then
		pcall(setEntry, dir, { pid = child.pid })
	else
		procs[dir] = nil
		exits[dir] = { status = 127, ms = 0, stderr = NO_BUN or tostring(child), timedOut = false }
	end
	pollNow()
end

-- A loop an earlier load of this plugin launched ended after it: its exit callback went with that VM, so Tern says so
-- here, and its project is the entry holding its pid. It ran from the entry's `since` (epoch ms) until now.
tern.on("process_exit", function(ev: any)
	for _, p in entries() do
		if type(p) == "table" and type(p.path) == "string" and p.pid == ev.pid then
			exits[p.path] = { status = ev.status, ms = math.max(0, os.time() * 1000 - (p.since or 0)), stderr = string.sub(ev.stderr, -STDERR_KEEP), timedOut = ev.timed_out }
			setEntry(p.path, { pid = false })
			supervise()
			pollNow()
		end
	end
end)

function supervise()
	local want = wanted()
	if supervising then
		again = true
		return
	elseif #want == 0 then
		return
	end
	supervising = true
	local ask, restarts = {}, {}
	for _, p in want do
		restarts[p.path] = p.restart or false
		table.insert(ask, { dir = p.path, slots = p.slots, session = p.session, own = procs[p.path] == true, exit = exits[p.path], since = p.since, backoff = backoff[p.path] or 0, quick = quick[p.path] or 0, retrying = retrying[p.path], restart = p.restart })
	end
	local ok = pcall(roundhouse, { "supervise", "--projects", tern.json.encode(ask) }, tern.plugin.dir, 15000, function(r)
		supervising = false
		if again then
			again = false
			tern.timer(0, supervise) -- after this answer is applied
		end
		local decoded, answer = pcall(tern.json.decode, r.stdout)
		if r.status ~= 0 or not decoded or type(answer) ~= "table" then
			tern.log.warn(`roundhouse: {failureText(r, "roundhouse supervise", 15000)}`)
			return
		end
		local still = {}
		for _, p in wanted() do
			still[p.path] = p
		end
		for _, d in answer.projects do
			local p = still[d.dir]
			if not p or (p.restart or false) ~= restarts[d.dir] then
				continue -- stopped from the block meanwhile, or restarted: this answer is about the loop before
			end
			retrying[d.dir] = if d.act == "retry" then retrying[d.dir] or answer.now else nil
			if p.restart and d.act ~= "restarting" and d.act ~= "retry" then
				setEntry(d.dir, { restart = false }) -- the detached loop is gone (or another holds the lock): the restart is done
			end
			if d.act == "stopped" or d.act == "failed" then
				if d.error then
					tern.log.warn(`roundhouse: {d.dir}: {d.error}`)
				end
				setEntry(d.dir, { run = false })
				exits[d.dir], due[d.dir], backoff[d.dir], quick[d.dir] = nil, nil, nil, nil
			elseif d.act == "start" then
				if not due[d.dir] and d.delay > 0 then
					tern.timer(d.delay, supervise) -- when it falls due, not a backstop round later
				end
				due[d.dir] = due[d.dir] or tern.now() + d.delay
				if tern.now() >= due[d.dir] then
					launch(p, d.args, answer.now, d.delay, d.quick or 0)
				end
			elseif d.act ~= "retry" and d.act ~= "restarting" then -- retry: git couldn't answer this round; keep everything, ask again next round. restarting: the detached loop is still going
				due[d.dir] = nil
				if d.act == "running" and p.since == nil then
					setEntry(d.dir, { since = answer.now }) -- adopted before any launch: a stop from now on is a stop
				end
			end
		end
	end)
	if not ok then
		supervising = false
	end
end

local function superviseTick()
	tern.timer(SUPERVISE_MS, superviseTick) -- first, so nothing below can end it
	supervise()
end
tern.timer(500, superviseTick)

-- Marks dir's loop to keep running from now on (Start loop, Start all, Restart) and supervises at once: with slots and,
-- for a Restart, the Tern session its next loop runs in and the pid of the loop it detached, which supervise waits
-- for to go (supervision's restarting). Start clears both: supervise picks the session, as for a first start.
local function keepRunning(dir: string, slots: number, session: string?, restart: number?)
	setEntry(dir, { slots = slots, run = true, since = false, session = session or false, restart = restart or false })
	exits[dir], backoff[dir], quick[dir], due[dir] = nil, nil, nil, nil
	supervise()
end

local settle: (any) -> () -- a block's mode and view kept drawable (below)
local openProject: (any, BlockCx, string) -> () -- Project mode for the project a path is in (below)

-- A restored block's saved selection, mode and view, checked against the first poll it gets: a row, project or view
-- that's gone is dropped without a word (settle).
local function restored(state: any)
	if not (state.restoring and state.data) then
		return
	end
	state.restoring = nil
	if state.sel and not state.data.ids[state.sel] then
		state.sel = nil
	end
	settle(state)
end

local refreshLives: (any) -> () -- the running loops' previews (below)
local allAction: (any, BlockCx, string) -> () -- the head's all-actions (below)

local function section(state: any, dir: string): any
	for _, s in (if state.data then state.data.sections else {}) do
		if s.dir == dir then
			return s
		end
	end
	return nil
end

-- The control (towerView's controls entry, or one of Stop's choices) of the loop in dir that runs act.
local function choice(s: any, act: string): any
	for _, c in (if s then s.controls else {}) do
		for _, x in (if c.confirm then c.confirm.choices else { c }) do
			if x.act == act and x.args then
				return x
			end
		end
	end
	return nil
end

-- Whether Stop all's modal offers choice act on some listed loop (towerView's all.stop).
local function stopAllOffers(data: any, act: string): boolean
	for _, x in data.all.stop.confirm.choices do
		if x.act == act and #x.dirs > 0 then
			return true
		end
	end
	return false
end

-- Hands the last poll's answer (latest) to every open block; poll `at` is the one that produced it. Its toast
-- (towerView's) shows once, through the first block, whatever the number open.
local function publish(at: number)
	local panes = {}
	for _, p in tern.pane.list() do
		panes[p.pane] = true
	end
	local shown = if latest.error == nil then toast else nil
	toast = nil
	if next(blocks) ~= nil then -- previews only while a block can draw them
		refreshLives(latest.data)
	end
	for cx, state in blocks do
		if panes[cx.pane] then
			state.data, state.error = latest.data, latest.error
			restored(state)
			settle(state) -- a project removed from the list takes its Project mode with it
			-- a running loop's Slots field goes back to following the loop once it runs the count asked for
			for _, s in (if state.data then state.data.sections else {}) do
				if s.live and state.liveSlots[s.dir] == s.live.slots and not state.running[s.dir] then
					state.liveSlots[s.dir] = nil
				end
			end
			if latest.error == nil then
				-- this poll started after those replies went out: it says whether they're still waiting
				for key, sent in state.hidden do
					if sent < at then
						state.hidden[key] = nil
					end
				end
				-- a selected row this answer doesn't list is dropped with its card, so nothing acts on it and typing edits
				-- no hidden draft; a sent reply's or answer's row stays selected until a later poll
				local sel = state.sel
				if sel and not state.data.ids[sel] and not state.hidden[sel] then
					state.sel = nil
				end
				-- Stop's modal closes once its loop no longer offers its ↵ choice: the loop stopped by itself, or drains;
				-- Stop all's once no listed loop offers it; Stop session's once its session has no tab
				local want = state.confirm
				local t = want and want.session and state.data.targets[want.session]
				if want and not (if want.all then stopAllOffers(state.data, want.act) elseif want.session then t and t.pane ~= nil else choice(section(state, want.dir), want.act)) then
					state.confirm = nil
				end
				if state.pendingAll then -- a palette command that opened this block: now there's an answer to act on
					local act = state.pendingAll
					state.pendingAll = nil
					allAction(state, cx, act)
				end
				if state.pendingProject then -- opened with a project (its argument, or the palette's Go to project)
					local path = state.pendingProject
					state.pendingProject = nil
					openProject(state, cx, path)
				end
				if shown then
					cx:toast(shown.level, shown.text, shown.sub)
					shown = nil
				end
			end
			-- cx:status came in Tern 0.9.24; an older Tern has none, and calling it would end this publish before render
			if latest.data and cx.status then
				local bs = latest.data.blockStatus
				if bs then
					cx:status(bs.state, { msg = bs.msg, kind = bs.kind })
				else
					cx:status(nil)
				end
			end
			cx:render()
		else
			blocks[cx] = nil
		end
	end
end

-- Panes whose program exited (pane_exited): their agent is gone, whatever kv `agents` says until the window writes it.
local exited: { [string]: boolean } = {}
-- kv key's { [pane]: value } without the exited panes; a kv read that fails would end the watcher's inputs, so it reads as none.
local function livePanes(key: string): any
	local ok, map = pcall(tern.kv.get, key)
	local out = {}
	for pane, v in (if ok and type(map) == "table" then map else {}) do
		if not exited[pane] then
			out[pane] = v
		end
	end
	return out
end

-- ── the tower watcher ─────────────────────────────────────────────────────────────────────────
-- One `roundhouse tower --watch` (src/tower.js) per host, a tern.process.spawn child. It answers at once for the inputs it
-- started with, then on each line pollNow writes to its stdin (the inputs as they are now: what Tern reports, the window's
-- agents, an action, Start, and every BACKSTOP_MS the backstop for what no file shows, such as kata's labels, a dead pid or
-- kv projects another VM wrote) and whenever a listed repo's .git/roundhouse/ changes (a feed line, a claim, main's
-- check). Each answer line is drawn as it comes (answer); no process starts for any of it. A watcher that exits, or
-- can't start, has the kept snapshot drawn stale (failed: `tower --outage`) and starts again after a backoff; Retry (`r`
-- on the error card) starts it at once. Unload stops it: a child outliving its VM would watch on for nobody.
local watcher: any = nil -- the running child
local spawnAt = 0 -- gen when it started: its answers with `at` 0 are for the inputs it started with
local restartIn = RESTART_MS -- the delay before the next start after an exit
local restartTimer: any = nil
local fresh = 0 -- usable answers drawn: an outage drawing that finishes after one is dropped
local heard = 0 -- tern.now() of the watcher's last answer (or its start): the backstop kills one silent too long
local startWatcher: () -> ()

-- The watcher's inputs, as `tower` flags. The project list is what finds loops: no pane's working directory is passed.
local sent = "" -- the agents and asked these inputs handed it last (see agentsMoved)
local function towerArgs(): { string }
	local agents, asked = tern.json.encode(livePanes("agents")), tern.json.encode(livePanes("asked"))
	sent = agents .. "\n" .. asked
	local args = { "--agents", agents, "--asked", asked }
	local names = Names.arg()
	if names then
		table.insert(args, "--names")
		table.insert(args, names)
	end
	for _, path in listed() do
		table.insert(args, "--project")
		table.insert(args, path)
	end
	for _, p in wanted() do
		table.insert(args, "--wanted")
		table.insert(args, p.path)
	end
	for dir in kept do
		table.insert(args, "--keep")
		table.insert(args, dir)
	end
	return args
end

-- Whether kv agents or asked differ from what the watcher last got: the window's `agents` action asks for an answer only
-- then, so busy agents' events that change nothing it reads (and every block but the first told of one change) cost none.
local function agentsMoved(): boolean
	return tern.json.encode(livePanes("agents")) .. "\n" .. tern.json.encode(livePanes("asked")) ~= sent
end

-- Fresh data now (a block opened, an event, an action, Start): the watcher gets the inputs as they are, and answers.
-- With none running, one starts on the next tick (never inside the caller's handler), unless a restart is already due.
function pollNow()
	if watcher then
		gen += 1
		local line = tern.json.encode({ at = gen, args = towerArgs() }) .. "\n"
		pcall(watcher.write, watcher, line) -- raises once the child ended: its exit starts the next one
	elseif not restartTimer then
		restartTimer = tern.timer(0, startWatcher)
	end
end

-- Retry on the error card: a watcher that's down starts now, not when its backoff ends.
local function retry()
	if not watcher and restartTimer then
		restartTimer:cancel()
		restartTimer = nil
	end
	pollNow()
end

-- The watcher failed (exited, couldn't start, or an answer that can't be drawn): ask for the kept snapshot drawn stale
-- (--outage, with none of the inputs: they may be what failed). If that fails too, the old answer stays with the error;
-- head.error is the error of a projection that worked. A usable answer drawn meanwhile wins over it. missing: env found
-- no bun (127), which --outage would only meet again: the old answer stays with the error at once.
local function failed(why: string, missing: boolean?)
	local since = fresh
	local function keep(data: any)
		if fresh ~= since then
			return
		end
		pcall(function() -- a raise here (a kv write) must not cost the publish
			if data then
				latest = { data = data, error = data.head.error }
				writeTower(data)
			else
				latest = { data = latest.data, error = why }
			end
		end)
		publish(gen)
	end
	if missing then
		return keep(nil)
	end
	local outageArgs = { "tower", "--outage", string.sub(why, 1, 2000) }
	local names = Names.arg()
	if names then
		table.insert(outageArgs, "--names")
		table.insert(outageArgs, names)
	end
	-- the listed projects, in kv order: without them the outage ranks every kept repo alike, by name, and a drag or
	-- ⌥↑/⌥↓ on a card drawn there would move a project by a place it doesn't hold in the list
	for _, path in listed() do
		table.insert(outageArgs, "--project")
		table.insert(outageArgs, path)
	end
	local asked, _ = pcall(roundhouse, outageArgs, tern.plugin.dir, 10000, function(r)
		local ok, data = pcall(tern.json.decode, r.stdout)
		keep(if r.status == 0 and ok and type(data) == "table" then data else nil)
	end)
	if not asked then
		keep(nil)
	end
end

-- One line the watcher printed: towerView's answer, drawn in every block.
local function answer(line: string)
	heard = tern.now()
	local ok, data = pcall(tern.json.decode, line)
	-- an answer without sections (null, a number, {}) or a projection that raises (a kv write) fails like an exit,
	-- but the watcher runs on: its next answer is drawn as ever
	local worked, why = false, nil
	if ok and type(data) == "table" and type(data.sections) == "table" then
		worked, why = pcall(function()
			for _, s in data.sections do
				local running = #s.controls > 0
				if kept[s.dir] ~= nil and running == kept[s.dir] then
					kept[s.dir] = if running then nil else true
				end
			end
			-- a running loop's entry keeps the count it runs, however it changed (the card's Slots, roundhouse
			-- --slots N): the supervisor restarts it with that, and Start offers it
			local list, changed = entries(), false
			for _, s in data.sections do
				for _, p in (if s.live then list else {}) do
					if type(p) == "table" and p.path == s.dir and p.slots ~= s.live.slots then
						p.slots, changed = s.live.slots, true
					end
				end
			end
			if changed then
				tern.kv.set(PROJECTS, list)
			end
			writeTower(data)
			latest = { data = data }
			toast, seen = data.toast, data.seen
		end)
	end
	if worked then
		fresh += 1
		restartIn = RESTART_MS
		publish(if type(data.at) == "number" and data.at > 0 then data.at else spawnAt)
	else
		failed(`roundhouse tower's answer was unusable: {string.sub(tostring(why or line), 1, 200)}`)
	end
end

local function restartLater()
	restartTimer = tern.timer(restartIn, startWatcher)
	restartIn = math.min(restartIn * 2, RESTART_MAX_MS)
end

function startWatcher()
	restartTimer = nil
	gen += 1
	spawnAt = gen
	local argv = roundhouseArgv({ "tower", "--watch" })
	for _, a in towerArgs() do
		table.insert(argv, a)
	end
	if seen ~= nil then
		table.insert(argv, "--seen")
		table.insert(argv, tern.json.encode(seen))
	end
	local said = "" -- the tail of its stderr: why it exited
	local ok, child = pcall(tern.process.spawn, argv, {
		cwd = tern.plugin.dir,
		env = { PATH = PATH },
		stdout = answer,
		stderr = function(line: string)
			said = string.sub(said .. line .. "\n", -2000)
		end,
		exit = function(r: any)
			watcher = nil
			local why = trim(said)
			failed(if why ~= "" then why else `roundhouse tower --watch exited {r.status}`, r.status == 127)
			restartLater()
		end,
	})
	if ok then
		watcher, heard = child, tern.now()
	else
		-- raised at the call (the program couldn't start, an argument list too long): no exit comes
		local why = NO_BUN or errorLine(child) -- not its traceback
		failed(`roundhouse tower couldn't start: {why}`)
		restartLater()
	end
end
restartTimer = tern.timer(0, startWatcher)

-- The backstop also notices a watcher alive but silent (a read blocked on a stalled mount, say): one with no answer for
-- 3 backstop periods is killed, and its exit draws the outage and starts the next, as any exit does.
local function backstop()
	tern.timer(BACKSTOP_MS, backstop) -- first, so nothing below can end it
	if watcher and tern.now() - heard > 3 * BACKSTOP_MS then
		pcall(watcher.kill, watcher)
		return
	end
	pollNow()
end
tern.timer(BACKSTOP_MS, backstop)

-- The window's agents and asked reach the watcher at once through a block's `agents` action; with no block open this
-- timer is what notices them (agentsMoved reads kv, so it costs no process while they stand still).
local function agentsTick()
	tern.timer(AGENTS_MS, agentsTick) -- first, so nothing below can end it
	if agentsMoved() then
		pollNow()
	end
end
tern.timer(AGENTS_MS, agentsTick)

tern.on("unload", function()
	if watcher then
		watcher:kill()
	end
end)

-- Tern's events that change a loop session, each polling at once, and how one is told to be a session's: "pane",
-- a pane kv tower names (its `sessions`); "line", the command line the loop types into a session's tab
-- (src/loop.js), which sets ROUNDHOUSE_SESSION. A user's own shells poll nothing.
local EVENTS = {
	pane_exited = "pane",
	command_started = "line",
	command_finished = "line",
}
for name, by in EVENTS do
	tern.on(name, function(ev: any)
		local pane = tostring(ev.pane)
		if name == "pane_exited" then
			exited[pane] = true
		end
		local sessions = (latest.data or {}).sessions or {}
		if (by == "pane" and sessions[pane]) or (by == "line" and string.find(ev.line or "", "ROUNDHOUSE_SESSION=", 1, true)) then
			pollNow()
		end
	end)
end

-- Runs `roundhouse project <args>` and calls done with its JSON answer, or nil and why it failed.
local function project(args: { string }, timeout: number, done: (any, string?) -> ())
	roundhouse({ "project", table.unpack(args) }, tern.plugin.dir, timeout, function(r)
		local ok, data = pcall(tern.json.decode, r.stdout)
		if not ok or type(data) ~= "table" then
			return done(nil, failureText(r, `roundhouse project {args[1]}`, timeout))
		end
		done(data, if r.status ~= 0 then data.error or `roundhouse project exited {r.status}` else nil)
	end)
end

-- Asks the window: what (a table) becomes the hidden node main.ask, which roundhouse://<kind>/<seq> claims. Not kv:
-- each machine has its own, and the window runs on another one than this block when it shows a remote host. seq
-- names this ask, so the window never takes an older one still on screen. Only `answer` needs this. It stays only
-- until that answer is settled (dropAsk): a link opened again later finds no node to deliver.
local asks = 0
local function ask(cx: BlockCx, kind: string, what: any)
	asks += 1
	what.kind, what.seq = kind, asks
	blocks[cx].ask, blocks[cx].askFor = tern.json.encode(what), what.key
	cx:render() -- on screen before the window is told to read it
	cx:open(`roundhouse://{kind}/{asks}`)
end
local function dropAsk(state: any, key: string)
	if state.askFor == key then
		state.ask, state.askFor = nil, nil
	end
end

-- The overlay's text fields: its one (Set up's check), and Set up's kata project under it; the caret shows in the one
-- that is the surface's focus.
local FIELD = "layer.ask.field"
local PROJECT_FIELD = "layer.ask.project"
Names.FIELD = "layer.ask.label"
local function openDialog(state: any, cx: BlockCx, d: any, focus: string?)
	d.carets = {} -- the field's caret, UTF-16 like the drafts' (none: at its end)
	state.dialog = d
	cx:render()
	cx:frame({ { "focus", focus or FIELD } })
end

-- Set up's overlay for section s: its check filled in with towerView's suggestion, its Project with the kata project
-- init would bind (read-only when .kata.toml binds one already).
local function openSetup(state: any, cx: BlockCx, s: any)
	local su = s.setup
	openDialog(state, cx, {
		kind = "setup",
		dir = s.dir,
		name = s.name,
		text = if type(su.check) == "string" then su.check else "",
		project = if type(su.project) == "string" then su.project else "",
		bound = su.bound == true,
		focus = "text",
	})
end

local function addProject(state: any, cx: BlockCx)
	if state.adding then
		return
	end
	state.adding = true
	cx:render()
	local args = { "candidates" }
	for _, path in listed() do
		table.insert(args, "--listed")
		table.insert(args, path)
	end
	for _, s in (if state.data then state.data.sections else {}) do
		if not s.listed then
			table.insert(args, s.dir)
		end
	end
	project(args, 20000, function(data, err)
		state.adding = false
		if blocks[cx] then
			local e = err or (data and data.error)
			openDialog(state, cx, { kind = "add", items = if data and type(data.items) == "table" then data.items else {}, error = if type(e) == "string" and e ~= "" then e else nil, query = "", label = "", sel = 1 })
		end
	end)
end

-- path: picked or typed; its repo's main checkout is what's listed. label: its display name, "" for the folder's.
local function add(state: any, cx: BlockCx, path: string, label: string)
	project({ "resolve", path }, 10000, function(data, err)
		if err or not data then
			cx:toast("error", "Can't add that project", err)
			return
		end
		-- a torn kv.json raises on get (and on set): the list it can't read is never written over
		local read, held = pcall(tern.kv.get, PROJECTS)
		local list = if read and type(held) == "table" then held else {}
		for _, p in list do
			if type(p) == "table" and p.path == data.path then
				cx:toast("info", `{data.name} is listed already`)
				return
			end
		end
		table.insert(list, { path = data.path, name = if label ~= "" then label else nil })
		local wrote, why = false, held
		if read then
			wrote, why = pcall(tern.kv.set, PROJECTS, list)
		end
		if not wrote then
			cx:toast("error", "Can't add that project", errorLine(why))
			return
		end
		pollNow()
		cx:toast("success", `Added {if label ~= "" then label else data.name}`, data.path)
	end)
end

-- Rename (the settings page's Name row): the project's kv entry takes the name (a blank one clears it: the folder's
-- name again). Display only: the kata project, the checkout and the sessions' names are untouched.
function Names.rename(cx: BlockCx, dir: string, label: string)
	local ok, why = pcall(setEntry, dir, { name = if label == "" then false else label })
	if not ok then
		cx:toast("error", "Can't rename that project", errorLine(why))
		return
	end
	pollNow()
end

local OTHER = { name = "Other folder…", detail = "Type the path of a checkout", group = "Other", other = true }
-- The candidates whose name or detail holds the filter (any case), then Other folder…, always.
-- ponytail: substring filter in Luau, no process per keystroke; fuzzy matching if names get long.
local function choices(d: any): { any }
	local q, out = string.lower(trim(d.query)), {}
	for _, it in d.items do
		if q == "" or string.find(string.lower(`{it.name} {it.detail or ""}`), q, 1, true) then
			table.insert(out, it)
		end
	end
	table.insert(out, OTHER)
	return out
end

-- The add overlay's row i: Other folder… swaps the filter for a path field; any other adds its checkout.
local function choose(state: any, cx: BlockCx, i: number)
	local d = state.dialog
	local it = d and d.kind == "add" and not d.path and choices(d)[i]
	if not it then
		return
	elseif it.other then
		d.path, d.focus = "", nil
		cx:frame({ { "focus", FIELD } })
	else
		state.dialog = nil
		add(state, cx, it.path, trim(d.label))
	end
end

-- Remove: the project's kv entry goes, and with it what this VM keeps for it: the supervisor's (a project listed
-- again starts afresh, no restart of the old one due) and every open block's (its Start panel, Stop's modal, a
-- running loop's preview and Slots field; the others redraw on the poll that follows). A loop this VM started runs
-- on (procs), untouched.
local function remove(cx: BlockCx, dir: string)
	-- as add: a torn kv.json raises, and the list it can't read is never written over
	local read, held = pcall(tern.kv.get, PROJECTS)
	local keep = {}
	for _, p in (if read and type(held) == "table" then held else {}) do
		if not (type(p) == "table" and p.path == dir) then
			table.insert(keep, p)
		end
	end
	local wrote, why = false, held
	if read then
		wrote, why = pcall(tern.kv.set, PROJECTS, keep)
	end
	if not wrote then
		cx:toast("error", "Can't remove that project", errorLine(why))
		return
	end
	exits[dir], due[dir], backoff[dir], quick[dir], retrying[dir], kept[dir], lives[dir] = nil, nil, nil, nil, nil, nil, nil
	for _, st in blocks do
		st.setups[dir], st.starts[dir], st.liveSlots[dir], st.ctlFailed[dir] = nil, nil, nil, nil
		if st.all then
			st.all.failed[dir] = nil
		end
		if st.startDir == dir then
			st.startDir = nil
		end
		if st.confirm and st.confirm.dir == dir then
			st.confirm = nil
		end
	end
	cx:render()
	-- its snapshot entry goes too (tower.json keeps repos a poll didn't read), or an outage would draw it again; the poll follows
	local asked = pcall(roundhouse, { "tower", "--forget", dir }, tern.plugin.dir, 10000, function(_)
		pollNow()
	end)
	if not asked then
		pollNow()
	end
end

-- Runs roundhouse init for Set up's overlay d: its check, and its Project as --project (unless .kata.toml binds one).
-- init's refusal of the name (another checkout's kata project) opens the overlay again as it was, the refusal in it and
-- the Project field focused; any other outcome shows in the project's section.
local function setup(state: any, cx: BlockCx, d: any)
	local dir = d.dir
	if (state.setups[dir] and state.setups[dir].busy) or trim(d.text) == "" then
		return
	end
	state.setups[dir] = { busy = true }
	cx:render()
	local args = { "setup", dir, "--check", trim(d.text) }
	if not d.bound and trim(d.project) ~= "" then
		table.insert(args, "--project")
		table.insert(args, trim(d.project))
	end
	project(args, 90000, function(data, err)
		if data and data.field == "project" and blocks[cx] and not state.dialog then
			state.setups[dir] = nil
			d.error, d.focus = err, "project"
			openDialog(state, cx, d, PROJECT_FIELD)
			return
		end
		state.setups[dir] = { wrote = if data and data.wrote then data.wrote else {}, notes = if data and type(data.notes) == "table" then data.notes else {}, warnings = if data and data.warnings then data.warnings else {}, next = if data and data.next then data.next else {}, error = err }
		pollNow()
		if blocks[cx] then
			cx:render()
		end
	end)
end

-- What Set up shows in its section: init running, its error, or the files it wrote, the defaults it chose (project setup's
-- notes: budget, push), its warnings and what to do next.
local function setupNotes(run: any, dir: string): { any }
	if run.busy then
		return { tern.ui.text(tern.ui.span("Running roundhouse init…", "muted")) }
	end
	local nodes = {}
	if run.error then
		table.insert(nodes, tern.ui.text({ tern.ui.span("roundhouse init failed: ", "error"), tern.ui.span(run.error, "error") }))
	else
		local files = {}
		for _, f in run.wrote do
			table.insert(files, { label = tern.ui.span(f, "path"), icon = "file" })
		end
		table.insert(nodes, tern.ui.text(tern.ui.span(if #files > 0 then "roundhouse init wrote:" else "roundhouse init wrote no files to commit.")))
		if #files > 0 then
			table.insert(nodes, tern.ui.list(files))
			table.insert(nodes, tern.ui.text({
				tern.ui.span("Commit them on a branch and merge it to main "),
				tern.ui.span("(README › Set up a project)", "muted"),
				tern.ui.span(". The block commits nothing."),
			}))
		end
		for _, n in run.notes or {} do
			table.insert(nodes, tern.ui.text(tern.ui.span(n)))
		end
		for _, w in run.warnings do
			table.insert(nodes, tern.ui.text(tern.ui.span(w, "warning")))
		end
		if #run.next > 0 then
			table.insert(nodes, tern.ui.text(tern.ui.span("Next:", "muted")))
			for _, step in run.next do
				table.insert(nodes, tern.ui.text(tern.ui.span(step)))
			end
		end
	end
	table.insert(nodes, tern.ui.button("Dismiss", { key = "dismiss", size = "sm", variant = "quiet", actions = { click = "setup-done=" .. dir } }))
	return nodes
end

-- ↵ or the overlay's primary button: Set up runs init with the check, the path field adds that folder,
-- the filter takes its selected row.
local function submit(state: any, cx: BlockCx)
	local d = state.dialog
	if not d then
		return
	elseif d.kind == "setup" then
		if trim(d.text) ~= "" then
			state.dialog = nil
			setup(state, cx, d)
		end
	elseif d.path then
		if trim(d.path) ~= "" then
			state.dialog = nil
			add(state, cx, trim(d.path), trim(d.label))
		end
	else
		choose(state, cx, d.sel)
	end
end

-- The overlay's field: Set up's check or (focused, not bound) its Project, Add's name (focused), Other folder…'s
-- path, else the add list's filter.
local function dialogField(d: any): string
	if d.kind == "setup" then
		return if d.focus == "project" and not d.bound then "project" else "text"
	elseif d.focus == "label" then
		return "label"
	end
	return if d.path then "path" else "query"
end

-- Puts text over UTF-16 range from..to of the overlay's field, the caret after it (or at caret); newlines become
-- spaces (every field is one line). A change to the filter selects its first row again.
local function dialogEdit(d: any, from: number, to: number, text: string, caret: number?)
	local f = dialogField(d)
	local before, clean = d[f], string.gsub(text, "[\r\n]+", " ")
	splice(d, d.carets, f, from, to, clean, if clean == text then caret else nil)
	if f == "query" and d.query ~= before then
		d.sel = 1
	end
end

-- Keys while an overlay is open: Esc closes it, ↵ submits, ↑/↓ move the add list's selection, Tab and ⇧Tab move between
-- Set up's check and its Project (unless bound), ←/→, Home and End move the field's caret, and typing, paste and ⌫ edit the
-- field at it.
local function dialogKey(state: any, key: Key, cx: BlockCx): boolean
	local d = state.dialog
	local f = dialogField(d)
	local s = d[f]
	local c = d.carets[f] or u16(s)
	if key.name == "escape" then
		state.dialog = nil
	elseif key.name == "enter" then
		submit(state, cx)
	elseif key.name == "tab" then
		if d.kind == "setup" and not d.bound then
			d.focus = if f == "project" then "text" else "project"
			cx:frame({ { "focus", if d.focus == "project" then PROJECT_FIELD else FIELD } })
		elseif d.kind == "add" then
			d.focus = if f == "label" then nil else "label"
			cx:frame({ { "focus", if d.focus == "label" then Names.FIELD else FIELD } })
		else
			return false
		end
	elseif key.name == "up" or key.name == "down" then
		if f ~= "query" then
			return false
		end
		d.sel = math.clamp(d.sel + (if key.name == "down" then 1 else -1), 1, #choices(d))
	elseif key.name == "left" or key.name == "right" then
		d.carets[f] = step16(s, c, if key.name == "left" then -1 else 1)
	elseif key.name == "home" or key.name == "end" then
		d.carets[f] = if key.name == "home" then 0 else u16(s)
	elseif key.name == "backspace" then
		dialogEdit(d, step16(s, c, -1), c, "")
	elseif key.text and not ((key.meta or key.ctrl) and key.name ~= "paste") then
		dialogEdit(d, c, c, key.text)
	else
		return false
	end
	return true
end

local function keyed(n: any, key: string): any
	n.p = n.p or {}
	n.p.key = key
	return n
end

-- The one header shape every page and detail pane has: an icon tile toned for what it heads (styles.css's rh-tile), a
-- title with what sits beside it (a state badge), one line under it (spans: what, where, when), and its actions at the
-- right, aligned with the title's top rather than centred on the taller block. key names the row; its children keep
-- the head's ids: `title` (tile and text) then `actions`.
local function pageHead(key: string, icon: string, tone: string?, title: string, beside: any?, sub: { any }, actions: { any }): any
	local line1 = { tern.ui.node("text", { key = "name", spans = { tern.ui.span(title, "title") }, shrink = 0 }) }
	if beside then
		table.insert(line1, beside)
	end
	local text = tern.ui.node("col", { key = "text", gap = "xs", shrink = 1, min = { w = "0ch" } }, {
		tern.ui.node("row", { key = "line1", gap = "sm", align = "center" }, line1),
		tern.ui.node("text", { key = "sub", spans = sub, truncate = "middle" }),
	})
	local tile = tern.ui.el("div", { key = "tile", class = "rh-tile", tone = tone or "accent" }, { tern.ui.node("icon", { key = "icon", name = icon }) })
	return tern.ui.node("row", { key = key, justify = "between", align = "start", gap = "md" }, {
		tern.ui.node("row", { key = "title", gap = "md", align = "center", shrink = 1 }, { tile, text }),
		tern.ui.node("row", { key = "actions", gap = "sm" }, actions),
	})
end

-- The overlay state.dialog asks with, in the block's layer.
local function dialogOverlay(d: any): any
	local body, head, icon, primary = {}, "Add project", "plus", nil
	-- f: which of d's texts the field shows (default the one the keys edit); only that one draws the caret
	local function field(placeholder: string, fieldIcon: string?, key: string?, f: string?, disabled: string?)
		f = f or dialogField(d)
		local cursor = if f == dialogField(d) then d.carets[f] or u16(d[f]) else nil
		table.insert(body, tern.ui.node("input", { key = key or "field", text = d[f], cursor = cursor, placeholder = placeholder, icon = fieldIcon, disabled = disabled }))
	end
	if d.kind == "setup" then
		head, icon = `Set up {d.name}`, "check"
		table.insert(body, keyed(tern.ui.text(tern.ui.span(`Check command for {d.name}: exits 0 when it builds and its tests pass.`, "muted")), "about"))
		field("Check command", nil, "field", "text")
		table.insert(body, keyed(tern.ui.text(tern.ui.span(if d.bound then "Project: the kata project .kata.toml binds." else "Project: the kata project whose issues this loop builds.", "muted")), "project-about"))
		field("Project", nil, "project", "project", if d.bound then "Bound by .kata.toml" else nil)
		table.insert(body, keyed(tern.ui.text(tern.ui.span("Also links slash commands into omp's prompts folder and adds the project to kata. Details: docs/files.md.", "muted")), "outside"))
		if d.error then
			table.insert(body, keyed(tern.ui.text(tern.ui.span(d.error, "error")), "error"))
		end
		primary = tern.ui.button("Set up", { key = "ok", variant = "primary", keys = { "↵" }, disabled = if trim(d.text) == "" then "Type a check command first" else nil, actions = { click = "ask-ok" } })
	elseif d.path then
		field("Full path of the project's checkout", "folder", nil, "path")
		field("Name (optional: the folder's by default)", nil, "label", "label")
		primary = tern.ui.button("Add", { key = "ok", variant = "primary", keys = { "↵" }, disabled = if trim(d.path) == "" then "Type a path first" else nil, actions = { click = "ask-ok" } })
	else
		field("Filter projects", "search", nil, "query")
		field("Name (optional: the folder's by default)", nil, "label", "label")
		if d.error then
			table.insert(body, keyed(tern.ui.text({ tern.ui.span("kata's projects aren't listed: ", "error"), tern.ui.span(d.error, "error") }), "error"))
		end
		local rows, group = {}, nil
		for i, it in choices(d) do
			if it.group ~= group then
				group = it.group
				table.insert(rows, keyed(tern.ui.text(tern.ui.span(group or "", "muted")), `g{i}`))
			end
			table.insert(rows, tern.ui.node("item", { key = `i{i}`, label = it.name, detail = it.detail, icon = if it.other then "folder" else "repeat", actions = { click = `pick={i}` } }))
		end
		table.insert(body, tern.ui.node("list", { key = "list", selected = `layer.ask.list.i{d.sel}`, filter = d.query, max = { lines = 12 } }, rows))
	end
	local foot = { tern.ui.button("Cancel", { key = "cancel", variant = "quiet", keys = { "Esc" }, actions = { click = "ask-cancel" } }) }
	table.insert(foot, primary)
	table.insert(body, tern.ui.node("row", { key = "foot", gap = "sm", justify = "end" }, foot))
	return tern.ui.node("overlay", { key = "ask", head = head, icon = icon, anchor = "top", size = "md", modal = true, foot = "layer.ask.foot", actions = { outside = "ask-cancel" } }, body)
end

-- The project's last slot count (Start's, or the one its running loop ran last: see poll), else 2.
local function slotsOf(dir: string): number
	for _, p in entries() do
		if type(p) == "table" and p.path == dir and type(p.slots) == "number" then
			return p.slots
		end
	end
	return 2
end

-- Runs `roundhouse --dry-run --json` (then args) in dir for st, a Start panel's or a running loop's preview
-- ({ seq, busy, plan, error }), then render(). Only the answer to st's latest run is kept, and only while current()
-- says st shows.
local function dryRun(st: any, dir: string, args: { string }, current: () -> boolean, render: () -> ())
	st.seq += 1
	local seq = st.seq
	st.busy = true
	roundhouse({ "--dry-run", "--json", table.unpack(args) }, dir, 30000, function(r)
		if not current() or st.seq ~= seq then
			return
		end
		local ok, data = pcall(tern.json.decode, r.stdout)
		st.busy = false
		if ok and type(data) == "table" and r.status == 0 then
			st.plan, st.error = data, nil
		else
			st.plan = nil
			st.error = if ok and type(data) == "table" and data.error then data.error else failureText(r, "roundhouse --dry-run", 30000)
		end
		render()
	end)
end

-- What the loop would launch with the Start panel's slots.
local function preview(state: any, cx: BlockCx, dir: string)
	local st = state.starts[dir]
	if not st or not state.data then
		return
	end
	dryRun(st, dir, { "--slots", tostring(st.slots) }, function()
		return state.starts[dir] == st
	end, function()
		if blocks[cx] then
			cx:render()
		end
	end)
end

-- The Start panel's stepper: a click shows its count at once, Updating…, and its dry run waits STEP_MS, each later click
-- starting the wait again and dropping any answer still to come, so a run of quick clicks starts one dry run, for
-- the count the last left. (tern.process.run gives no handle to stop a run already started.)
local STEP_MS = 150
local function previewSoon(state: any, cx: BlockCx, dir: string)
	local st = state.starts[dir]
	st.seq += 1
	st.busy = true
	local seq = st.seq
	tern.timer(STEP_MS, function()
		if blocks[cx] and state.starts[dir] == st and st.seq == seq then
			preview(state, cx, dir)
		end
	end)
end

-- Each running loop's preview (towerView's live), one per loop while some open block shows its Slots panel (livePanel,
-- state.slotsOpen): its dry run at the loop's own slots (the dry run reads them from its lock), rerun whenever live.key
-- changes: a slot change, Pause or Resume, a session starting or ending. A loop no open panel shows runs none (the dry
-- run runs admission over kata, and may start the omp gateway); opening one runs it (see the card's "slots" action).
-- An answer only replaces lives[dir] and redraws the blocks: the selection, drafts and the rest of the screen stay as
-- they are.
local function slotsShown(dir: string): boolean
	for _, state in blocks do
		if state.slotsOpen[dir] then
			return true
		end
	end
	return false
end

function refreshLives(data: any)
	local shown = {}
	for _, s in (if data then data.sections else {}) do
		if s.live and slotsShown(s.dir) then
			local dir, lv = s.dir, lives[s.dir] or { seq = 0 }
			shown[dir], lives[dir] = true, lv
			if lv.key ~= s.live.key then
				lv.key = s.live.key
				dryRun(lv, dir, {}, function()
					return lives[dir] == lv
				end, function()
					for cx in blocks do
						cx:render()
					end
				end)
			end
		end
	end
	for dir in lives do
		if not shown[dir] then
			lives[dir] = nil
		end
	end
end

-- The running loop's Slots Apply: `roundhouse --slots N` in dir with the field's count, one control at a time per
-- loop. The field keeps the count until the loop runs it (publish), so a failure leaves it to retry.
local function setSlots(state: any, cx: BlockCx, dir: string)
	local n = state.liveSlots[dir]
	if not n or state.running[dir] then
		return
	end
	state.running[dir], state.ctlFailed[dir] = "slots", nil
	roundhouse({ "--slots", tostring(n) }, dir, 15000, function(r)
		state.running[dir] = nil
		pollNow()
		if r.status ~= 0 then
			state.ctlFailed[dir] = failureText(r, `roundhouse --slots {n}`, 15000)
		end
		if blocks[cx] then
			cx:render()
		end
	end)
end

local function openStart(state: any, cx: BlockCx, dir: string)
	state.starts[dir] = { slots = slotsOf(dir), seq = 0, busy = true }
	state.startDir = dir
	preview(state, cx, dir)
	cx:render()
end

-- Start loop: keeps the slot count in the project's kv entry and marks it to keep running; the supervisor
-- above launches it at once. The panel closes: the polls show the loop starting, then running or its error.
-- Retry (a failed start's card) takes the same path with the slots it last ran, without the panel.
local function start(state: any, cx: BlockCx, dir: string)
	local st = state.starts[dir]
	if not st then
		return
	end
	keepRunning(dir, st.slots)
	state.starts[dir] = nil
	pollNow()
	cx:render()
end

local function retryStart(state: any, cx: BlockCx, dir: string)
	state.starts[dir] = { slots = slotsOf(dir) }
	start(state, cx, dir)
end

-- A preview's lines: what it would launch, why the rest is skipped, and what a dry run can't tell.
local function planNodes(st: any): { any }
	local nodes = {}
	if st.error then
		table.insert(nodes, tern.ui.text({ tern.ui.span("Can't tell what it would launch: ", "error"), tern.ui.span(st.error, "error") }))
	elseif not st.plan then
		table.insert(nodes, tern.ui.text(tern.ui.span("Working out what it would launch…", "muted")))
	else
		local p = st.plan
		local launch = {}
		for _, l in p.launch do
			table.insert(launch, { label = { tern.ui.span(l.role .. " ", "muted"), tern.ui.span(l.id, "code"), tern.ui.span("  " .. l.title) } })
		end
		if p.paused then
			table.insert(nodes, tern.ui.text(tern.ui.span("The loop is paused: it launches nothing until it's resumed.", "warning")))
		end
		local inUse = if #p.inUse > 0 then `, {#p.inUse} in use` else ""
		table.insert(nodes, tern.ui.text(tern.ui.span(if #launch > 0 then `With {p.slots} slots{inUse} it would launch now:` else `With {p.slots} slots{inUse} it would launch nothing now.`)))
		if #launch > 0 then
			table.insert(nodes, tern.ui.list(launch))
		end
		local skipped = {}
		for _, s in p.skipped do
			table.insert(skipped, { label = { tern.ui.span(s.id, "code"), tern.ui.span("  " .. s.why, "muted") } })
		end
		if #skipped > 0 then
			table.insert(nodes, tern.ui.text(tern.ui.span("Skipped:")))
			table.insert(nodes, tern.ui.list(skipped))
		end
	end
	if st.busy and st.plan then
		table.insert(nodes, tern.ui.text(tern.ui.span("Updating…", "muted")))
	end
	return nodes
end

-- A slots row (the Start panel's, a running loop's Slots panel): its "Slots" label beside the stepper, then the panel's
-- buttons, all one line and the buttons the input's height, so nothing sits off its baseline (a `field` put its label
-- above the input, which pushed the input below the buttons). props: the row's own (an outside action).
local function slotsRow(key: string, at: number, buttons: { any }, props: any?): any
	local row = {
		tern.ui.text(tern.ui.span("Slots", "muted")),
		tern.ui.node("input", { key = key, text = tostring(at), stepper = true, unit = "slots", aria = "Slots" }),
	}
	for _, b in buttons do
		table.insert(row, b)
	end
	local p = props or {}
	p.gap, p.align = "sm", "center"
	return tern.ui.node("row", p, row)
end

-- The Start panel: the slot count, what the loop would launch with it and why the rest is skipped.
-- The count's stepper sends inc/dec from the input keyed "slots <dir>" (see event).
local function startPanel(st: any, dir: string, primary: boolean): { any }
	local nodes = {
		slotsRow("slots " .. dir, st.slots, {
			tern.ui.button("Start loop", { key = "start-loop", icon = "play", variant = if primary then "primary" else "default", actions = { click = "start-loop=" .. dir } }),
			tern.ui.button("Cancel", { key = "start-cancel", variant = "quiet", actions = { click = "start-cancel=" .. dir } }),
		}),
	}
	for _, n in planNodes(st) do
		table.insert(nodes, n)
	end
	return nodes
end

-- A running loop's Slots panel, in its Overview card while opened from its menu (state.slotsOpen): its Slots stepper (the
-- input keyed "live-slots <dir>") only changes the field; Apply (`roundhouse --slots N`, once) is enabled while it
-- differs from the count the loop runs, Revert puts it back, and Close (Esc) closes the panel, dropping an edit. Under
-- them, read-only, its preview.
local function livePanel(state: any, s: any): { any }
	local dir, running = s.dir, s.live.slots
	local at = state.liveSlots[dir] or running
	local row = {
		tern.ui.button("Apply", {
			key = "live-apply", icon = "check", busy = state.running[dir] == "slots",
			disabled = if at == running then `The loop already runs {running} slots` elseif state.running[dir] then "A change is running" else nil,
			actions = { click = "live-apply=" .. dir },
		}),
	}
	if at ~= running then
		table.insert(row, tern.ui.button("Revert", { key = "live-revert", icon = "undo", variant = "quiet", actions = { click = "live-revert=" .. dir } }))
	end
	table.insert(row, tern.ui.button("Close", { key = "live-close", variant = "quiet", keys = { "Esc" }, actions = { click = "live-close=" .. dir } }))
	local nodes = { slotsRow("live-slots " .. dir, at, row, { actions = { outside = if at ~= running then "live-revert=" .. dir else nil } }) }
	for _, n in planNodes(lives[dir] or {}) do
		table.insert(nodes, n)
	end
	return nodes
end

-- The selected project's section (a row of the Projects view), else nil.
local function picked(state: any): any
	for _, x in (if state.data then state.data.sections else {}) do
		if x.row.id == state.sel then
			return x
		end
	end
	return nil
end

-- ⌥↑/⌥↓ in the Overview's Projects view: the selected project one place up or down. True for any project row there,
-- moved or not (the first one's ⌥↑ does nothing, and isn't a plain ↑).
local function nudge(state: any, by: number): boolean
	local s = picked(state)
	if state.view ~= "projects" or state.scope ~= "all" or not s then
		return false
	end
	for i, x in state.data.sections do
		if x == s then
			moveProject(state, s.dir, i - 1 + by)
			break
		end
	end
	return true
end

-- The selected row's own primary button (towerView's select.primary: Send, Start, Retry or Set up), else nil, and nil while
-- a sent reply or answer hides its row until a later poll.
local function rowPrimary(state: any): string?
	local sel = state.sel
	return if sel and state.data and not state.hidden[sel] then state.data.select.primary[sel] else nil
end

-- The target of the selected session row while its answer field shows: its agent waits for input (its Send is its
-- primary), or there's a draft or a failed answer to keep. Nil otherwise, and while a sent answer awaits the next poll.
local function answering(state: any): any
	local key = state.sel
	local t = key and string.sub(key, 1, 4) == "run " and state.data and state.data.targets[key]
	if not t or type(t.pane) ~= "number" or state.hidden[key] then
		return nil
	end
	return if rowPrimary(state) == "send" or (state.drafts[key] or "") ~= "" or state.failed[key] then t else nil
end

-- Whether a row id is an issue waiting on you ("ask <repo dir>#<issue id>"): by its prefix, since a project's dir
-- (in every other row's id) may itself hold a "#".
local function isQuestion(key: string?): boolean
	return key ~= nil and string.sub(key, 1, 4) == "ask "
end

-- The session the sheet shows: the selected row's in a project's Sessions (running or recent), when towerView gives it a lifecycle
-- (a session's detail); nil anywhere else (Needs you keeps its card).
local function sheetTarget(state: any): any
	if state.view ~= "sessions" then
		return nil
	end
	local t = state.sel and state.data and state.data.targets[state.sel]
	return if t and t.detail and t.detail.lifecycle then t else nil
end

-- What the one primary button is: "dialog" (an open overlay's own), "confirm", "send" (the selected reply or
-- answer field's), "sheet" (the session sheet's Open tab, while its session has a tab) or "start=<dir>" (the Start panel opened or stepped last); nil
-- leaves it to the selected project's card (towerView's buttons). An overlay (a confirm modal too) covers everything under it; the
-- rest is rowPrimary's.
local function primary(state: any): string?
	if state.dialog then
		return "dialog"
	elseif state.confirm then
		return "confirm"
	elseif rowPrimary(state) == "send" or answering(state) then
		return "send"
	elseif (sheetTarget(state) or {}).pane ~= nil then
		return "sheet"
	elseif state.startDir and state.starts[state.startDir] then
		return "start=" .. state.startDir
	end
	return nil
end

-- Send, inside a reply or answer editor.
local function sendButton(state: any, key: string, empty: string): any
	return {
		act = "send=" .. key,
		text = "Send",
		variant = if primary(state) == "send" then "primary" else "default",
		keys = { "⌘", "↵" },
		busy = state.sending[key] ~= nil,
		disabled = if trim(state.drafts[key] or "") == "" then empty else nil,
	}
end

-- A reply, answer or decision went out (sent, below order): its row hides until a later poll.
local sent: (state: any, key: string) -> ()

-- key: "run <run id>", the session's row id. The window answers with an `answered` action (event below);
-- with no answer in 10 s (no window has this plugin) the field says so and Send works again.
local function answerSend(state: any, cx: BlockCx, key: string)
	local t = state.data and state.data.targets[key]
	local text = trim(state.drafts[key] or "")
	if not t or type(t.pane) ~= "number" or text == "" or state.sending[key] then
		return
	end
	state.sending[key], state.failed[key] = gen, nil
	local at = gen
	ask(cx, "answer", { key = key, pane = t.pane, text = text })
	tern.timer(10000, function()
		if state.sending[key] == at and blocks[cx] then
			state.sending[key], state.failed[key] = nil, "No Tern window answered: is the roundhouse plugin loaded there?"
			dropAsk(state, key)
			cx:render()
		end
	end)
end

-- The window took the ask (or failed it): main.ask goes, so a stale roundhouse://answer link finds nothing.
local function answered(state: any, cx: BlockCx, key: string, err: string?)
	state.sending[key] = nil
	dropAsk(state, key)
	if err then
		state.failed[key] = err
	else
		state.drafts[key], state.cursors[key], state.failed[key] = nil, nil, nil
		sent(state, key)
	end
	cx:render()
end

local function answerField(state: any, t: any): { any }
	local key = state.sel
	local draft = state.drafts[key] or ""
	local said = type(t.asked) == "string" and string.find(t.asked, "%S")
	local nodes = {
		tern.ui.text({ tern.ui.span(t.id, "code"), tern.ui.span(if type(t.asked) == "string" then "  its agent asks" else "  its agent isn't waiting now", "muted") }),
		-- an agent's and a comment's text are untrusted: drawn as text, never markdown, so a link in them is no link
		if said then tern.ui.text(t.asked)
			elseif type(t.asked) == "string" then tern.ui.text(tern.ui.span("It said nothing before waiting: its tab has the whole conversation.", "muted"))
			else tern.ui.text(tern.ui.span("Send tries again; its tab has the whole conversation.", "muted")),
		tern.ui.node("editor", { key = "answer", text = draft, cursor = state.cursors[key] or u16(draft), placeholder = `Answer {t.id}'s agent`, maxLines = 8, buttons = { sendButton(state, key, "Type an answer first") } }),
	}
	if state.failed[key] then
		table.insert(nodes, tern.ui.text(tern.ui.span(state.failed[key], "error")))
	end
	return nodes
end

-- What a reply to the issue waiting on you sends: the draft (a structured question's Something else… answer too), else
-- the answer of the option picked in its `questions` (state.picks; picking one clears the draft), else "".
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
		pollNow()
		if r.status == 0 then
			state.drafts[key], state.cursors[key], state.picks[key] = nil, nil, nil
			sent(state, key)
		else
			state.failed[key] = failureText(r, "roundhouse reply", 30000)
		end
		if blocks[cx] then
			cx:render()
		end
	end)
end

-- Approve (reject false) or Reject (the draft is the reason) of the proposed change an issue waits on, `roundhouse approve`
-- in its repo. An error shows under the item and keeps it (and the draft); a success toasts the command's message and
-- hides the item as a sent reply does. key: the waiting row's id.
local function decide(state: any, cx: BlockCx, key: string, reject: boolean)
	local dir, id = string.match(key, "^ask (.*)#([^#]+)$")
	local reason = trim(state.drafts[key] or "")
	if not dir or not id or not state.data or state.sending[key] or (reject and reason == "") then
		return
	end
	state.sending[key], state.failed[key] = true, nil
	roundhouse(if reject then { "approve", id, "--reject", "-m", reason } else { "approve", id }, dir, 60000, function(r)
		state.sending[key] = nil
		pollNow()
		if r.status == 0 then
			state.drafts[key], state.cursors[key] = nil, nil
			sent(state, key)
			if blocks[cx] and trim(r.stdout) ~= "" then
				cx:toast("success", trim(r.stdout))
			end
		else
			state.failed[key] = if not r.timed_out and r.stderr == "" and r.stdout ~= "" then trim(r.stdout) else failureText(r, "roundhouse approve", 60000)
		end
		if blocks[cx] then
			cx:render()
		end
	end)
end

-- Runs a control of the loop in dir; one at a time per loop. Restart, once its `--stop --now` detached the loop, keeps
-- the project running with that loop's slots and session (keepRunning): the supervisor waits for it to go, then
-- starts the next, which adopts its running sessions. fromAll: one project's part of an all-action, whose failure the
-- head lists too, by project.
local function control(state: any, cx: BlockCx, dir: string, act: string, fromAll: boolean?)
	local c = choice(section(state, dir), act)
	if not c or state.running[dir] then
		return
	end
	state.confirm, state.running[dir], state.ctlFailed[dir] = nil, act, nil
	roundhouse(c.args, dir, 15000, function(r)
		state.running[dir] = nil
		if r.status == 0 then
			if act == "stop" or act == "stop-now" then
				kept[dir] = kept[dir] or false
				setEntry(dir, { run = false }) -- asked to stop: not started again
			elseif act == "restart" and c.restart then
				keepRunning(dir, c.restart.slots, c.restart.session, c.restart.pid)
			end
		else
			state.ctlFailed[dir] = failureText(r, `roundhouse {table.concat(c.args, " ")}`, 15000)
			if fromAll and state.all then
				state.all.failed[dir] = state.ctlFailed[dir]
			end
		end
		pollNow()
		if blocks[cx] then
			cx:render()
		end
	end)
end

-- A click on a control: Stop opens its confirm modal with its first choice (Stop now) on ↵; the others run.
local function press(state: any, cx: BlockCx, dir: string, act: string)
	local s = section(state, dir)
	for _, c in (if s then s.controls else {}) do
		if c.act == act then
			if c.confirm then
				state.confirm = { dir = dir, act = c.confirm.choices[1].act }
				cx:render()
			else
				control(state, cx, dir, act)
			end
		end
	end
end

-- The head's all-actions (towerView's all, act one of start, restart, update, stop-all, or a Stop all choice: stop or
-- stop-now): Start all keeps each stopped project running at its kept slots; Restart all and the update notice's Restart
-- run each listed loop's Restart; Stop all (stop-all) opens its confirm modal, whose choice runs that Stop on each loop it lists.
-- Each project gets its own action, so one that fails leaves the others acted on; state.all lists the failures by
-- project in the head until the next all-action or Dismiss. Before the first answer (a palette command that opened the
-- block), it waits for it (pendingAll, publish).
function allAction(state: any, cx: BlockCx, act: string)
	local all = state.data and state.data.all
	if not all then
		state.pendingAll = act
		return
	end
	if act == "stop-all" then
		if #all.stop.dirs > 0 then
			state.confirm = { all = true, act = all.stop.confirm.choices[1].act }
		end
		cx:render()
		return
	end
	local a = if act == "update" then all.update elseif act == "stop" or act == "stop-now" then all.stop else all[act]
	if not a or (a == all.stop and not (state.confirm and state.confirm.all)) then
		return -- a Stop all choice runs only from its open modal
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
	state.confirm = nil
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
	pollNow()
	cx:render()
end

-- The open confirmation, a modal in the block's layer: Stop's (or Stop all's) question, how many sessions run, what
-- each choice does, then Cancel and the choices (the default, Stop now, the primary on ↵); the session sheet's Stop
-- session asks the same way, its one choice closing that session's tab. Esc, Cancel or a press on its backdrop
-- (`actions.outside`, as on the Add project overlay) closes it, running nothing.
local function confirmModal(head: string, icon: string, lead: string?, choices: { any }, cancel: string, default: string, click: (string) -> string): any
	local body = {}
	if lead then
		table.insert(body, keyed(tern.ui.text(tern.ui.span(lead)), "lead"))
	end
	local foot, last = { tern.ui.button("Cancel", { key = "cancel", variant = "quiet", keys = { "esc" }, actions = { click = cancel } }) }, nil
	for _, x in choices do
		table.insert(body, keyed(tern.ui.text({ tern.ui.span(x.label .. "  ", "strong"), tern.ui.span(x.what, "muted") }), "what " .. x.act))
		local on = x.act == default
		local b = tern.ui.button(x.label, {
			key = x.act,
			variant = if on then "primary" else "default",
			keys = if on then { "enter" } else nil,
			actions = { click = click(x.act) },
		})
		if on then last = b else table.insert(foot, b) end
	end
	-- the default (primary) button last, in the corner
	if last then
		table.insert(foot, last)
	end
	table.insert(body, tern.ui.node("row", { key = "foot", gap = "sm", justify = "end" }, foot))
	return tern.ui.node("overlay", { key = "confirm", icon = icon, head = head, size = "sm", modal = true, tone = "error", foot = "layer.confirm.foot", actions = { outside = cancel } }, body)
end
local function confirmOverlay(state: any): any?
	local want = state.confirm
	local session = want and want.session and state.data and state.data.targets[want.session]
	if session then
		return confirmModal(`Stop {session.id}'s session?`, "terminal", nil, {
			{ act = "stop-session-ok", label = "Stop session", what = "Closes its tab, ending its agent; the loop records the run as tab closed, as when you close the tab yourself." },
		}, "cancel=session", "stop-session-ok", function(act: string): string return act end)
	end
	local stopAll = want and want.all and state.data and state.data.all.stop.confirm
	if stopAll then
		return confirmModal(stopAll.head, "warn", stopAll.lead, stopAll.choices, "cancel=all", want.act, function(act: string): string return "all=" .. act end)
	end
	local s = want and want.dir and section(state, want.dir)
	for _, c in (if s then s.controls else {}) do
		if c.confirm and choice(s, want.act) then
			return confirmModal(c.confirm.head, "warn", c.confirm.lead, c.confirm.choices, "cancel=" .. s.dir, want.act, function(act: string): string return `confirm={act} {s.dir}` end)
		end
	end
	return nil
end

-- The loop p, s and ⇧S act on (towerView's select.loops and only): the selected row's own project's, and nothing
-- when that project has no running loop; with no selection, or one no list shows, the only running loop in the Overview,
-- and in Project mode its project's.
local function selectedLoop(state: any): string?
	local select = state.data and state.data.select
	if not select then
		return nil
	end
	local dir = select.loops[state.sel or ""]
	if dir == nil and state.scope ~= "all" then
		dir = select.loops["project " .. state.scope]
	end
	if dir == nil then
		return select.only
	end
	return dir or nil
end

-- The mode a block shows is state.scope (towerView's scopes): "all", the Overview (its Projects and one Needs you across
-- every project), or a project's dir, its Project mode (that project's Sessions with its Recent section, Needs you, Issues and Feed, its
-- lists towerView's scoped, recent and feed pages for it: no row of another project's). Each scope keeps its own views.

-- The Needs you rows to draw: the scope's (towerView's needs, or the project's), less the ones a sent reply or answer
-- hides until a later poll.
local function needRows(state: any): { any }
	local rows = {}
	for _, r in (if state.scope == "all" then state.data.needs else state.data.scoped[state.scope].needs) do
		if not state.hidden[r.id] then
			table.insert(rows, r)
		end
	end
	return rows
end

-- The inbox's rows: needRows the active filter (state.inbox) shows, by towerView's row item filter; All shows every one.
local function inboxRows(state: any): { any }
	local f, rows = state.inbox or "all", {}
	for _, r in needRows(state) do
		if f == "all" or r.item.filter == f then
			table.insert(rows, r)
		end
	end
	return rows
end

-- The scope's tabs (towerView's views), in tab order.
local function viewsOf(state: any): { any }
	return state.data.views[state.scope] or state.data.views.all
end

-- The Feed's filter text, lower case, while it has any (state.filter is nil unless the field is open in the Feed).
local function needle(state: any): string?
	local t = state.filter and state.filter.text
	return if t and t ~= "" then string.lower(t) else nil
end

-- The active view's pages in the scope (towerView's select.pages: each page the row ids ↑/↓ step through, as drawn; a
-- project's Sessions has one per page of its Recent section), and the page shown: the view's own, clamped into them.
local function pagesOf(state: any): ({ { string } }, number)
	local pages = state.data.select.pages[state.scope][state.view]
	return pages, math.clamp(state.pages[state.view] or 1, 1, #pages)
end

-- The project's Recent section under its Sessions (towerView's recent): the rows of the page shown, and how many finished
-- sessions it holds in all.
local function recentRows(state: any): ({ any }, number)
	local _, p = pagesOf(state)
	local pages, n = state.data.recent.pages[state.scope], 0
	for _, pg in pages do
		n += #pg
	end
	return pages[p], n
end

-- Whether row id is one of the Recent rows shown, the only place ←/→ page.
local function inRecent(state: any, id: string?): boolean
	if id == nil or state.view ~= "sessions" or state.scope == "all" then
		return false
	end
	for _, r in (recentRows(state)) do
		if r.id == id then
			return true
		end
	end
	return false
end

-- The Feed's entries in the scope that the level filter (state.level: all, warn or landed) and the text filter keep,
-- newest first (towerView's feed rows).
local function feedRows(state: any): { any }
	local level, n, out = state.level or "all", needle(state), {}
	for _, r in state.data.feed.rows[state.scope] or {} do
		if (level == "all" or (level == "warn" and r.warn) or (level == "landed" and r.landed)) and (not n or string.find(r.find, n, 1, true)) then
			table.insert(out, r)
		end
	end
	return out
end

-- How many of the Feed's pages show (state.pages.feed: one, then one more per Show more or →), clamped to n entries'.
local function feedLoaded(state: any, n: number): number
	return math.clamp(state.pages.feed or 1, 1, math.max(1, math.ceil(n / state.data.feed.size)))
end

-- The Issues view's controls in the scope (its project's, kept through polls and tab changes): sort (towerView's
-- orders: queue, priority, updated, created), status (all, or one work.status), closed (hide, or recent: the last doneDays
-- days') and shut (the parents closed, by row id; every parent starts open).
function Issues.ui(state: any): any
	local u = state.issueUi[state.scope]
	if not u then
		u = { sort = "queue", status = "all", closed = "hide", shut = {} }
		state.issueUi[state.scope] = u
	end
	return u
end

-- The scope's Issues tab (towerView's scoped issues), nil in the Overview.
function Issues.of(state: any): any
	local s = state.data and state.scope ~= "all" and state.data.scoped[state.scope]
	return s and s.issues
end

-- The Issues row whose id is id, in the scope's Issues tab.
function Issues.row(state: any, id: string?): any
	local v = Issues.of(state)
	for _, r in (if v and id then v.rows else {}) do
		if r.id == id then
			return r
		end
	end
	return nil
end

-- The Issues rows drawn, in the sort's order: a row the status, closed and `/` filters keep, and each of its
-- ancestors for context, minus what a closed parent hides. A context row of towerView's (r.context: a parent shown only
-- for the issues under it) is never kept itself, whatever the controls say. Each { row, at (its index in the rows, as a
-- row's up names its parent's), context (an ancestor only shown for a match under it, drawn muted) }.
function Issues.rows(state: any): { any }
	local v, out = Issues.of(state), {}
	if not v then
		return out
	end
	local u, n, rows, keep = Issues.ui(state), needle(state), v.rows, {}
	for i, r in rows do
		if not r.context and (u.status == "all" or r.status == u.status) and (not r.closed or u.closed == "recent") and (not n or string.find(string.lower(r.issue .. " " .. r.title), n, 1, true)) then
			keep[i] = "match"
			local up = r.up
			while up and not keep[up] do
				keep[up] = "context"
				up = rows[up].up
			end
		end
	end
	for _, at in v.orders[u.sort] or v.orders.queue do
		local up, hidden = rows[at].up, false
		while up and not hidden do
			hidden = u.shut[rows[up].id] == true
			up = rows[up].up
		end
		if keep[at] and not hidden then
			table.insert(out, { row = rows[at], at = at, context = keep[at] == "context" })
		end
	end
	return out
end

-- → (open true), ← (false) or a double-click (nil: the other way) on the selected Issues row: its children shown or
-- hidden; false when it has none.
function Issues.fold(state: any, open: boolean?): boolean
	local r = Issues.row(state, state.sel)
	if not (r and r.kids > 0) then
		return false
	end
	local shut = Issues.ui(state).shut
	if open == nil then
		open = shut[r.id] == true
	end
	shut[r.id] = if open then nil else true
	return true
end

-- The selected Issues row (or Board card) whose sheet shows (Issues.sheet), nil outside the Issues and Board views.
function Issues.picked(state: any): any
	return (state.view == "issues" or state.view == "board") and Issues.row(state, state.sel) or nil
end

-- The target of the session running on issue in the scope's project (one of its Sessions rows with a tab), else nil.
function Issues.session(state: any, issue: string): any
	local s = state.data and state.data.scoped[state.scope]
	for _, r in (if s then s.rows else {}) do
		local t = state.data.targets[r.id]
		if t and t.id == issue and t.pane then
			return t
		end
	end
	return nil
end

-- Reads row r's detail (`roundhouse issue <id> --json` in the scope's project) into state.issueDetail[r.id]: { updated
-- (r.updated when asked), busy, data (the answer), error (why it failed) }. A detail already shown stays while it is
-- read again; a failure replaces it with the reason.
function Issues.read(state: any, cx: BlockCx, r: any)
	local d = state.issueDetail[r.id] or {}
	state.issueDetail[r.id] = d
	d.busy, d.updated, d.error = true, r.updated, nil
	local ok, err = pcall(roundhouse, { "issue", r.issue, "--json" }, state.scope, 30000, function(res: any)
		d.busy = false
		local okJson, v = pcall(tern.json.decode, res.stdout or "")
		if res.status == 0 and okJson and type(v) == "table" then
			d.data = v
		else
			d.data, d.error = nil, failureText(res, "roundhouse issue", 30000)
		end
		if blocks[cx] then
			cx:render()
		end
	end)
	if not ok then
		d.busy, d.data, d.error = false, nil, errorLine(err)
	end
end

-- The selected issue's detail, read when it isn't yet (or a failed read was retried: issue-retry) and again when the
-- tower answer shows the issue updated since (its row's updated); the view runs it on every draw.
function Issues.load(state: any, cx: BlockCx)
	local r = Issues.picked(state)
	local d = r and state.issueDetail[r.id]
	if r and not (d and (d.busy or (d.updated == r.updated and (d.data or d.error)))) then
		Issues.read(state, cx, r)
	end
end

-- A relation row's click in the sheet: that issue selected in the list, its ancestors opened; when the controls or
-- the filter would hide it, they go back to showing everything (closed ones too, for a closed one).
function Issues.go(state: any, id: string)
	local r = Issues.row(state, id)
	local v = Issues.of(state)
	if not (r and v) then
		return
	end
	local u = Issues.ui(state)
	local up = r.up
	while up do
		u.shut[v.rows[up].id] = nil
		up = v.rows[up].up
	end
	local shown = false
	for _, x in Issues.rows(state) do
		shown = shown or x.row.id == id
	end
	if not shown then
		u.status, state.filter = "all", nil
		if r.closed then
			u.closed = "recent"
		end
	end
	state.sel = id
end

-- The issue sheet's comment field and label chips. LOCKED: the labels roundhouse sets itself (planning marks an acceptance
-- criterion, the sync a tracker ticket's mirror), which `roundhouse issue label` refuses too: their chips have no remove
-- control and typing one is refused, with its reason. SHUT: why the controls of a closed issue are disabled.
Issues.LOCKED = {
	acceptance = "acceptance marks an acceptance criterion of its parent: planning sets it",
	source = "source marks a tracker ticket's mirror: the sync sets it",
}
Issues.SHUT = "This issue is closed"

-- The comment draft's key in state.drafts, cursors, sending and failed (a reply's is its row's id).
function Issues.ckey(r: any): string
	return "comment " .. r.id
end

-- The field of the picked issue's sheet the keys edit: "comment" or "label", set by a click in it (or Add label) and
-- ending with the selection; nil while none is.
function Issues.typing(state: any): string?
	local t = state.typing
	if t and not (t.sel == state.sel and Issues.picked(state)) then
		state.typing = nil
		return nil
	end
	return if t then t.kind else nil
end

-- The project's label names, read into state.labelNames[scope] for Add label to offer; a failed read offers none.
function Issues.names(state: any, cx: BlockCx)
	local scope = state.scope
	pcall(roundhouse, { "issue", "--labels" }, scope, 20000, function(res: any)
		local ok, v = pcall(tern.json.decode, res.stdout or "")
		if res.status == 0 and ok and type(v) == "table" then
			local names = {}
			for _, n in v do
				if type(n) == "string" then
					table.insert(names, n)
				end
			end
			state.labelNames[scope] = names
			if blocks[cx] then
				cx:render()
			end
		end
	end)
end

-- The labels Add label offers for what's typed: the project's, not on the issue yet and not locked, whose name holds
-- the text (any case); six at the most.
function Issues.suggest(state: any, d: any): { string }
	local have = {}
	for _, l in (if type(d.data) == "table" and type(d.data.labels) == "table" then d.data.labels else {}) do
		have[l] = true
	end
	local q, out = string.lower(trim(d.add.text)), {}
	for _, name in (state.labelNames[state.scope] or {}) do
		if not have[name] and not Issues.LOCKED[name] and (q == "" or string.find(string.lower(name), q, 1, true)) then
			table.insert(out, name)
			if #out == 6 then
				break
			end
		end
	end
	return out
end

-- Posts the picked issue's comment draft as the user's own comment (`roundhouse issue <id> comment`) in the scope's
-- project. One post at a time; a failure keeps the draft and says why under the field; a post clears it and reads the
-- issue again, so the sheet shows it.
function Issues.post(state: any, cx: BlockCx, r: any)
	local key = Issues.ckey(r)
	local text = state.drafts[key] or ""
	if r.closed or trim(text) == "" or state.sending[key] then
		return
	end
	state.sending[key], state.failed[key] = true, nil
	local ok, err = pcall(roundhouse, { "issue", r.issue, "comment", "-m", text }, state.scope, 30000, function(res: any)
		state.sending[key] = nil
		if res.status == 0 then
			state.drafts[key], state.cursors[key] = nil, nil
			pollNow()
			Issues.read(state, cx, r)
		else
			state.failed[key] = failureText(res, "roundhouse issue", 30000)
		end
		if blocks[cx] then
			cx:render()
		end
	end)
	if not ok then
		state.sending[key], state.failed[key] = nil, errorLine(err)
	end
end

-- Attaches (op "add") or detaches (op "rm") label name on the picked issue: one change at a time. A locked label is
-- refused with its reason and no command. The chips are only ever kata's own: the issue is read again once the change
-- ends, whichever way, and a failure shows its error under them (the Add label field stays, with what was typed).
function Issues.label(state: any, cx: BlockCx, r: any, op: string, name: string)
	local d = state.issueDetail[r.id]
	name = trim(name)
	if not d or r.closed or d.labelBusy or name == "" then
		return
	end
	d.labelError = nil
	if Issues.LOCKED[name] then
		d.labelError = if op == "add" then Issues.LOCKED[name] else nil
		return
	end
	d.labelBusy = true
	local ok, err = pcall(roundhouse, { "issue", r.issue, "label", op, name }, state.scope, 30000, function(res: any)
		d.labelBusy = false
		if res.status == 0 then
			if op == "add" then
				d.add = nil
				if state.typing and state.typing.kind == "label" then
					state.typing = nil
				end
			end
			pollNow()
		else
			d.labelError = failureText(res, "roundhouse issue", 30000)
		end
		Issues.read(state, cx, r)
		if blocks[cx] then
			cx:render()
		end
	end)
	if not ok then
		d.labelBusy, d.labelError = false, errorLine(err)
	end
end

-- Add label's ↵ (or its Add button): the suggestion highlighted, else what's typed.
function Issues.commit(state: any, cx: BlockCx, r: any)
	local d = state.issueDetail[r.id]
	if d and d.add then
		Issues.label(state, cx, r, "add", Issues.suggest(state, d)[d.add.hi or 0] or d.add.text)
	end
end

-- Add label opens its one-line field (open true; the keys edit it, and it takes the focus once drawn) or closes it.
function Issues.openLabel(state: any, cx: BlockCx, open: boolean)
	local r = Issues.picked(state)
	local d = r and state.issueDetail[r.id]
	if not (r and d) or r.closed then
		return
	end
	if open then
		d.add, d.labelError = { text = "", carets = {} }, nil
		state.typing, state.wantFocus, state.railFocus = { kind = "label", sel = state.sel }, "label", false
		Issues.names(state, cx)
	else
		d.add = nil
		if Issues.typing(state) == "label" then
			state.typing = nil
		end
	end
	cx:render()
end

-- The keys of the field being typed in (Issues.typing), nil for ones it doesn't take: Esc leaves it (the comment draft
-- stays; Add label's field closes), ⌘↵ posts the comment, ↵ in Add label adds the label (↑/↓ highlight a suggestion),
-- and typing, paste, ↵ (a new line in the comment), ⌫, ←/→, Home and End edit at the caret.
function Issues.key(state: any, key: Key, cx: BlockCx): boolean?
	local kind, r = Issues.typing(state), Issues.picked(state)
	if not (kind and r) or r.closed then
		return nil
	end
	local d = state.issueDetail[r.id]
	if key.name == "escape" then
		if kind == "label" and d then
			d.add = nil
		end
		state.typing = nil
		return true
	end
	local texts, carets, field
	if kind == "comment" then
		texts, carets, field = state.drafts, state.cursors, Issues.ckey(r)
		if key.name == "enter" and (key.meta or key.ctrl) then
			Issues.post(state, cx, r)
			return true
		end
		if state.sending[field] then
			return nil
		end
	elseif d and d.add then
		texts, carets, field = d.add, d.add.carets, "text"
		if key.name == "enter" then
			Issues.commit(state, cx, r)
			return true
		elseif key.name == "up" or key.name == "down" then
			local n = #Issues.suggest(state, d)
			if n == 0 then
				return nil
			end
			local at = math.clamp((d.add.hi or 0) + (if key.name == "down" then 1 else -1), 0, n)
			d.add.hi = if at == 0 then nil else at
			return true
		end
	else
		state.typing = nil
		return nil
	end
	local text = texts[field] or ""
	local c = carets[field] or u16(text)
	if key.name == "left" or key.name == "right" then
		carets[field] = step16(text, c, if key.name == "left" then -1 else 1)
		return true
	elseif key.name == "home" or key.name == "end" then
		carets[field] = if key.name == "home" then 0 else u16(text)
		return true
	end
	local from, to, put
	if key.name == "enter" and kind == "comment" then
		from, to, put = c, c, "\n"
	elseif key.name == "backspace" then
		from, to, put = step16(text, c, -1), c, ""
	elseif key.text and not ((key.meta or key.ctrl) and key.name ~= "paste") then
		from, to, put = c, c, key.text
	else
		return nil
	end
	if kind == "label" then
		put = string.gsub(put, "[\r\n]+", " ")
		d.add.hi, d.labelError = nil, nil
	end
	splice(texts, carets, field, from, to, put)
	return true
end

-- An `edit` event in the comment or label field (Tern's selection typed over, or a click placing the caret); one
-- computed against another text than the field's (len) is stale: dropped.
function Issues.edit(state: any, ev: UiEvent)
	local r = Issues.picked(state)
	if not r or r.closed or type(ev.from) ~= "number" or type(ev.to) ~= "number" or type(ev.cursor) ~= "number" then
		return
	end
	local text = if type(ev.text) == "string" then ev.text else ""
	if ev.id == state.cfield then
		local key = Issues.ckey(r)
		if not state.sending[key] and ev.len == u16(state.drafts[key] or "") then
			splice(state.drafts, state.cursors, key, ev.from, ev.to, text, ev.cursor)
		end
	else
		local d = state.issueDetail[r.id]
		if d and d.add and ev.len == u16(d.add.text) then
			local clean = string.gsub(text, "[\r\n]+", " ")
			splice(d.add, d.add.carets, "text", ev.from, ev.to, clean, if clean == text then ev.cursor else nil)
			d.add.hi, d.labelError = nil, nil
		end
	end
end

-- The Board's columns (towerView's scoped issues' board), each { id, label, cards = { { row, card } } } in its order.
function Issues.columns(state: any): { any }
	local v, out = Issues.of(state), {}
	for _, c in (if v and v.board then v.board else {}) do
		local cards = {}
		for _, k in c.cards do
			table.insert(cards, { row = v.rows[k.at], card = k })
		end
		table.insert(out, { id = c.id, label = c.label, cards = cards })
	end
	return out
end

-- Where the selected card is on the Board: its column's place and its own in it, nil when nothing on it is selected.
function Issues.at(state: any, cols: { any }): (number?, number?)
	for i, c in cols do
		for j, x in c.cards do
			if x.row.id == state.sel then
				return i, j
			end
		end
	end
	return nil, nil
end

-- An arrow on the Board: ↑/↓ the card above or below in its column, ←/→ the nearest card (the same place, else its
-- last) in the next column that has one that way. With nothing selected, the first card of the first column with one.
function Issues.step(state: any, name: string): boolean
	local cols = Issues.columns(state)
	local ci, ri = Issues.at(state, cols)
	if not (ci and ri) then
		for _, c in cols do
			if #c.cards > 0 then
				state.sel = c.cards[1].row.id
				return true
			end
		end
		return false
	end
	if name == "up" or name == "down" then
		local cards = cols[ci].cards
		state.sel = cards[math.clamp(ri + (if name == "down" then 1 else -1), 1, #cards)].row.id
		return true
	end
	local by = if name == "right" then 1 else -1
	local i = ci + by
	while cols[i] and #cols[i].cards == 0 do
		i += by
	end
	if cols[i] then
		local cards = cols[i].cards
		state.sel = cards[math.min(ri, #cards)].row.id
	end
	return true
end

-- The row ids ↑/↓ step through on the page shown; in Needs you the inbox's rows (inboxRows: filtered, less the ones a
-- sent reply or answer hides) that aren't disabled.
local function order(state: any): { string }
	local ids = {}
	if not state.data then
		return ids
	end
	if state.view == "board" then
		for _, c in Issues.columns(state) do
			for _, x in c.cards do
				table.insert(ids, x.row.id)
			end
		end
		return ids
	elseif state.view == "issues" then
		for _, x in Issues.rows(state) do
			table.insert(ids, x.row.id)
		end
		return ids
	elseif state.view == "needs" then
		for _, r in inboxRows(state) do
			if not r.disabled then
				table.insert(ids, r.id)
			end
		end
		return ids
	end
	local pages, p = pagesOf(state)
	for _, id in pages[p] do
		table.insert(ids, id)
	end
	return ids
end

-- A selected row the active view doesn't show (another page, another view or scope) is dropped, its card with it, so
-- ↑/↓ start from the first or last row shown.
local function dropHidden(state: any)
	if state.sel and not table.find(order(state), state.sel) then
		state.sel = nil
	end
end

-- A sent reply, answer or decision's row hides until a poll started after it answers; selected in Needs you, the next
-- row (else the one before) is selected in its place, so the inbox moves on to what's left.
sent = function(state: any, key: string)
	local ids = if state.sel == key and state.view == "needs" then order(state) else {}
	local i = table.find(ids, key)
	state.hidden[key] = gen
	if state.sel == key then
		state.sel = if i then ids[i + 1] or ids[i - 1] else nil
	end
end

-- Keeps the scope and view drawable against the data: a project that's gone (removed) goes back to the Overview, and a
-- view its scope doesn't have to the scope's first.
function settle(state: any)
	if not state.data then
		return
	end
	if not state.data.views[state.scope] then
		state.scope, state.sel = "all", nil
	end
	for _, v in viewsOf(state) do
		if v.id == state.view then
			return
		end
	end
	state.view, state.sel, state.filter = viewsOf(state)[1].id, nil, nil
end

-- Each scope's views keep their own selection: switching puts the one left aside and takes up the one the view had, if
-- its row is still there.
local function switch(state: any, to: string)
	local known = false
	for _, v in (if state.data then viewsOf(state) else {}) do
		known = known or v.id == to
	end
	if to == state.view or not known then
		return
	end
	state.picked[state.scope .. " " .. state.view] = state.sel
	if state.filter then
		state.pages[state.view] = 1 -- the page number was the filter's
	end
	state.view, state.filter = to, nil
	local back = state.picked[state.scope .. " " .. to]
	state.sel = if back and state.data.ids[back] then back else nil
	dropHidden(state)
end

-- A project's page for dir (its rail entry, ↵ or a double-click on its Overview row, the block's project argument, the
-- palette's Go to project): its Sessions first, Recent and Feed on their first page. Nothing for a dir no scope names.
local function enter(state: any, dir: string): boolean
	if not (state.data and state.data.views[dir]) or state.scope == dir then
		return false
	end
	state.picked[state.scope .. " " .. state.view] = state.sel
	state.scope, state.view, state.sel, state.confirm, state.filter = dir, "sessions", nil, nil, nil
	state.pages.sessions, state.pages.feed, state.level = 1, 1, nil
	return true
end

-- Back to the Overview (the rail's Overview or Needs you, window.luau's Open overview), nothing selected: a card's ring
-- is the keyboard's cursor, so only ↑/↓ put it there.
local function leave(state: any): boolean
	if state.scope == "all" then
		return false
	end
	state.scope, state.view, state.confirm, state.filter, state.sel = "all", "projects", nil, nil, nil
	return true
end

-- The view tree's ids the events name: the page beside the rail (main.frame, a split: the rail and the page; in a narrow
-- block the page alone, the dropdown JUMP above it), its tabs, and the rail's two lists, whose items' ids are theirs,
-- a dot and the entry's id.
local PAGE = "main.frame.page"
local TABS = PAGE .. ".nav"
local JUMP = "main.jump"
local PLACES = "main.frame.rail.places"
local PROJECT_LIST = "main.frame.rail.projects"
-- A block narrower than this many columns has no room for the rail beside a readable page: the dropdown stands in for it.
local RAIL_COLS = 140
-- The Overview's project cards (projectsView), each keyed by its row id, and the head's Start all / Stop all menu (the
-- split beside Restart all).
local CARDS = PAGE .. ".projects.list.cards"
local ALL_MENU = PAGE .. ".head.actions.all.more"
-- The section whose Overview card, or that card's "…" menu, is node id, else nil.
local function cardOf(state: any, id: string): any
	for _, s in (if state.data then state.data.sections else {}) do
		local card = CARDS .. "." .. s.row.id
		if id == card or id == `{card}.end.loop-menu {s.dir}` then
			return s
		end
	end
	return nil
end

-- The rail entry (towerView's rail id) whose page shows: the project's dir, else Needs you or the Overview.
local function here(state: any): string
	if state.scope ~= "all" then
		return state.scope
	end
	return if state.view == "needs" then "needs" else "overview"
end

-- Shows rail entry id's page: the Overview's Projects or Needs you, or a project's page. False when it shows already
-- or no entry has that id.
local function go(state: any, id: string): boolean
	if id == "overview" or id == "needs" then
		if here(state) == id then
			return false
		end
		leave(state)
		switch(state, if id == "needs" then "needs" else "projects")
		return true
	end
	return enter(state, id)
end

-- ↑/↓ while the rail holds the keys: the entry before or after the one shown, and its page.
local function railStep(state: any, by: number): boolean
	local entries = state.data and state.data.rail
	if not entries then
		return false
	end
	local at = 1
	for i, e in entries do
		if e.id == here(state) then
			at = i
		end
	end
	local to = entries[math.clamp(at + by, 1, #entries)]
	go(state, to.id)
	return true
end

-- The project a path is in (a pane's working directory: the palette's Go to project, the block's project argument): the
-- section with the deepest of its dirs (towerView's: the main checkout and its worktrees) at or above it, else nil.
local function projectOf(state: any, path: string): string?
	local best, len = nil, 0
	for _, s in (if state.data then state.data.sections else {}) do
		for _, d in s.dirs or { s.dir } do
			if #d > len and (path == d or string.sub(path, 1, #d + 1) == d .. "/") then
				best, len = s.dir, #d
			end
		end
	end
	return best
end

-- Opens Project mode for the project path is in; a path in no listed project says so and stays where it is. Before the
-- first answer it waits for it (pendingProject, publish).
function openProject(state: any, cx: BlockCx, path: string)
	if not state.data then
		state.pendingProject = path
		return
	end
	local dir = projectOf(state, path)
	if dir then
		enter(state, dir)
	else
		cx:toast("info", "No Roundhouse project here", path)
	end
	cx:render()
end

-- What the row actions (↵, e, i and the right-click menu's) act on: towerView's target for the selection, or for an
-- Issues row its issue in the scope's project (its evidence folder, when it has one; the tab of a session running on it).
local function target(state: any): any
	local t = state.sel and state.data and state.data.targets[state.sel]
	if t then
		return t
	end
	local r = Issues.row(state, state.sel)
	local s = r and Issues.session(state, r.issue)
	return r and { dir = state.scope, id = r.issue, pane = s and s.pane, hasEvidence = r.evidence ~= nil, evidence = r.evidence and r.evidence.path, evidenceShown = r.evidence and r.evidence.shown }
end

local function reveal(state: any, cx: BlockCx): boolean
	local t = target(state)
	if not (t and t.pane) then
		return false
	end
	cx:open(`roundhouse://focus/{t.pane}`)
	return true
end

-- Stop session's modal, confirmed: `tern close <pane>` closes the session's tab, as the loop closes its own tabs; the loop
-- then records the run as tab closed, as it does when you close the tab yourself. A failure toasts why.
local function stopSession(state: any, cx: BlockCx)
	local want = state.confirm
	local t = want and want.session and state.data and state.data.targets[want.session]
	state.confirm = nil
	if not (t and t.pane) then
		return
	end
	local ok, err = pcall(tern.process.run, { "tern", "close", tostring(t.pane) }, { cwd = t.dir, env = { PATH = PATH }, timeout_ms = 15000 }, function(r: any)
		if r.status == 0 then
			cx:toast("success", `Stopped {t.id}'s session`)
			pollNow()
		else
			cx:toast("error", `Can't stop {t.id}'s session`, failureText(r, "tern close", 15000))
		end
	end)
	if not ok then
		cx:toast("error", `Can't stop {t.id}'s session`, tostring(err))
	end
end

-- Opens a file or folder with the OS's own opener (cx:open takes a file and shows an error for a folder: the opener shows a
-- folder in its file manager); a failure toasts why under title. Every opener is an argv, no shell: cmd's start would
-- re-parse &, |, ^ and %VAR% in the path. explorer exits 1 even when it opened the path, so on Windows only a failed
-- spawn is a failure.
function Issues.opener(cx: BlockCx, path: string, title: string)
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

-- An attachment of issue r selected in its sheet: downloaded (`kata docbank attachments get`, in the scope's project) to
-- <temp>/roundhouse-attachments/<issue>/<id>/<name>, a folder outside every repo, replacing an earlier download, then opened
-- with the OS's opener. One download of a file at a time; a failure of either step toasts why.
function Issues.download(state: any, cx: BlockCx, r: any, id: string)
	local d = state.issueDetail[r.id]
	local file
	for _, a in (if d and d.data and type(d.data.attachments) == "table" then d.data.attachments else {}) do
		if type(a) == "table" and a.id == id then
			file = a
		end
	end
	if not file or d.getting == id then
		return
	end
	local title = `Can't open {tostring(file.name)}`
	-- names are kata's: only plain characters reach the path, whatever the file is called
	local function plain(s: any): string
		return (string.gsub(tostring(s), "[^%w%._%- ]", "_"))
	end
	local windows = tern.runtime.os == "windows"
	local slash = if windows then "\\" else "/"
	local tmp = tern.getenv(if windows then "TEMP" else "TMPDIR") or (if windows then "C:\\Windows\\Temp" else "/tmp")
	local dir = table.concat({ (string.gsub(tmp, "[/\\]+$", "")), "roundhouse-attachments", plain(r.issue), plain(id) }, slash)
	local path = `{dir}{slash}{(string.gsub(plain(file.name), "^%.+", "_"))}`
	local made, why = pcall(tern.fs.mkdir, dir)
	if not made then
		cx:toast("error", title, tostring(why))
		return
	end
	d.getting = id
	local ok, err = pcall(tern.process.run, { "kata", "docbank", "attachments", "get", r.issue, id, "-o", path, "--force" }, { cwd = state.scope, env = { PATH = PATH }, timeout_ms = 120000 }, function(res: any)
		d.getting = nil
		if res.status == 0 then
			Issues.opener(cx, path, title)
		else
			cx:toast("error", title, failureText(res, "kata docbank attachments get", 120000))
		end
	end)
	if not ok then
		d.getting = nil
		cx:toast("error", title, tostring(err))
	end
end

local function evidence(state: any, cx: BlockCx): boolean
	local t = target(state)
	if not t then
		return false
	end
	if t.hasEvidence then
		Issues.opener(cx, t.evidence, `Can't open {t.id}'s evidence folder`)
	else
		cx:toast("info", `{t.id} has no evidence folder`, t.evidenceShown)
	end
	return true
end

-- i or Open issue: `kata ui <id>` in its repo's main checkout opens the issue in kata's web UI; a failure says why.
local function openIssue(state: any, cx: BlockCx): boolean
	local t = target(state)
	if not t then
		return false
	end
	local ok, err = pcall(tern.process.run, { "kata", "ui", t.id }, { cwd = t.dir, env = { PATH = PATH }, timeout_ms = 30000 }, function(r: any)
		if r.status == 0 then
			cx:toast("success", `Opened {t.id} in kata's web UI`)
		else
			cx:toast("error", `Can't open {t.id}`, failureText(r, "kata ui", 30000))
		end
	end)
	if not ok then
		cx:toast("error", `Can't open {t.id}`, tostring(err))
	end
	return true
end

-- Unblock with agent ("unblock"; "unblock-all" = Walk me through all N): `roundhouse unblock <id>` (or `--all`) in the
-- question's project opens an omp tab that walks you through it (src/unblock.js); only on a question there is to reply
-- to (towerView's target `unblock`: that project's count of them). Plan with agent ("plan"): `roundhouse plan <id>` in a
-- tracker ticket's mirror's project (towerView's target `plan`) opens an omp tab that plans it into issues (src/plan.js).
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

-- ↵ on a project's row in the Overview opens its Project mode, but presses Start loop while its card's Start panel is
-- open and that button is the primary. Nothing while another button is primary (a confirm modal, a field's Send).
local function pressProject(state: any, cx: BlockCx): boolean
	local s = state.view == "projects" and picked(state)
	if not s then
		return false
	end
	local p = primary(state)
	if p == "start=" .. s.dir and rowPrimary(state) == "start" then
		start(state, cx, s.dir)
	elseif p == nil then
		enter(state, s.dir)
	else
		return false
	end
	return true
end

-- What a row key does on the selection: ↵ (enter) shows its tab, e its evidence, i opens the issue, p
-- pauses or resumes, s opens Stop's modal with Stop now on ↵, when Stop offers it.
-- The keys and the rows' right-click menus (towerView's `row=<key>` items) both run it.
local function rowKey(state: any, cx: BlockCx, k: string): boolean
	if k == "enter" then
		return reveal(state, cx) or pressProject(state, cx)
	elseif k == "e" then
		return evidence(state, cx)
	elseif k == "i" then
		return openIssue(state, cx)
	elseif k == "unblock" or k == "plan" then -- the right-click menu's Unblock or Plan with agent (no key of their own)
		return agent(state, cx, k)
	elseif k ~= "p" and k ~= "s" then
		return false
	end
	local dir = selectedLoop(state)
	local s = dir and section(state, dir)
	if not s then
		return false
	end
	if k == "p" then
		press(state, cx, s.dir, if s.controls[1].act == "resume" then "resume" else "pause")
		return true
	end
	if not choice(s, "stop-now") then
		return false
	end
	state.confirm = { dir = s.dir, act = "stop-now" }
	return true
end

-- The key hints in the bar: while the rail holds the keys, towerView's for the rail on the entry shown; else its keys
-- for an open reply or answer field, else for the selected row, else for nothing selected; then ←→ pages while the view
-- has more than one, and Esc to the rail where nothing else takes it.
local function hint(state: any): any
	local keys = state.data and state.data.keys
	if not keys then
		return nil
	end
	local spans = {}
	local function add(k: any)
		table.insert(spans, tern.ui.span(k.key, "key"))
		table.insert(spans, tern.ui.span(` {k.what}   `, "muted"))
	end
	if state.railFocus and keys.rail then
		for _, k in keys.rail[state.scope] or keys.rail.all do
			add(k)
		end
		return tern.ui.text(spans)
	end
	local sel = state.sel
	local picked = sel and state.data.targets[sel]
	local field = sel and (isQuestion(sel) or answering(state))
	local row = not field and Issues.row(state, sel)
	local list = if field then (if picked and picked.proposal and not picked.question then keys.proposal else keys.field) elseif row and state.view == "board" and keys.board then keys.board[state.scope] elseif row and keys.issues then keys.issues[state.scope] else (sel and keys.rows[sel]) or (state.scope ~= "all" and keys.scoped[state.scope]) or keys.none
	for i, k in list do
		add(k)
		if i == 1 and row and row.kids > 0 and state.view == "issues" then
			add(keys.fold) -- a parent's ←→ after ↑↓
		end
	end
	if inRecent(state, sel) and #pagesOf(state) > 1 then
		add(keys.pages)
	elseif state.view == "feed" and keys.more and #feedRows(state) > state.data.feed.size then
		add(keys.more)
	end
	if not field and #spans > 0 then
		add(keys.back)
	end
	return if #spans > 0 then tern.ui.text(spans) else nil
end

-- The bar under the page, on every page: towerView's bar segments, then at its right a ? whose hovercard lists the key
-- hints (hint). The segs drop by priority as the block narrows; ? ranks above them all. A poll whose projection also
-- failed keeps the old data, and its old freshness isn't drawn (as in the head).
local function statusBar(state: any): any
	local data = state.data
	if not (data and data.bar) then
		return nil
	end
	local segs = {}
	for _, s in data.bar do
		if s.key ~= "updated" or not state.error or data.head.stale then
			table.insert(segs, tern.ui.node("seg", { key = s.key, icon = s.icon, text = s.text, tone = s.tone, side = s.side, priority = s.priority, title = s.title,
				min = if s.min then { w = s.min } else nil, actions = if s.act then { click = s.act } else nil }))
		end
	end
	local keys = hint(state)
	if keys then
		table.insert(segs, tern.ui.node("seg", { key = "keys", text = "?", side = "right", priority = 9, hovercard = keys }))
	end
	return tern.ui.node("status", { key = "bar" }, segs)
end

-- Why the selected blocked run is blocked and, in order, what clears it (clearSteps' lead, steps and after).
local function clearNotes(t: any): { any }
	local nodes = {
		tern.ui.text({ tern.ui.span(t.id, "code"), tern.ui.span("  blocked: " .. (t.reason or ""), "error") }),
		tern.ui.text(t.clear.lead),
	}
	local steps = {}
	for i, step in t.clear.steps do
		table.insert(steps, { tern.ui.span(`{i}.`, "muted"), step })
	end
	table.insert(nodes, tern.ui.kv(steps))
	if t.clear.after then
		table.insert(nodes, tern.ui.text(t.clear.after))
	end
	return nodes
end

-- node with its key set (builders that take no props).
local function keyed(node: any, key: string): any
	local p: { [string]: any } = node.p or {}
	p.key = key
	node.p = p
	return node
end

-- The selected row's card under the Needs you and Projects lists (towerView's target detail; a session's shows in its
-- sheet instead, sessionSheet): under its head the action row (buttons for ↵ and e), then its facts,
-- a session's agent with its live timer, what the loop's watch alerts about it, a blocked run's clear steps, a
-- waiting agent's answer field, an issue waiting on you's question and reply field (Send stays in its editor),
-- then its issue's history (detail.history: a rule and a kv per part, a table for Attempts, which hides its least
-- useful columns first in a narrow pane: ATTEMPT_COLS' priorities).
--
-- With a row selected the card is the second pane of a stacked split under the list, at a fixed height (INSPECTOR's
-- least: the split's shares only ask for the least of it, which its minimum then holds, and styles.css takes the
-- divider's drag away), each pane scrolling on its own. With nothing selected there is no second pane: the list
-- alone takes the view.
local INSPECTOR = { "6lines", "16lines" }
local function beside(key: string, list: any, card: any): any
	if not card then
		return tern.ui.node("col", { key = key, grow = 1 }, { list })
	end
	return tern.ui.node("split", { key = key, grow = 1, dir = "col", sizes = { 0.999, 0.001 }, min = INSPECTOR }, { list, card })
end

-- A session's or issue's history under its card or sheet (detail.history): a rule and a kv per part, a table for Attempts.
local function historyNodes(d: any, body: { any })
	for _, h in d.history or {} do
		table.insert(body, keyed(tern.ui.rule(h.title), "rule " .. h.title))
		table.insert(body, keyed(if h.rows then tern.ui.table(ATTEMPT_COLS, h.rows) else tern.ui.kv(h.facts), "history " .. h.title))
	end
end

local function detailCard(state: any, asking: any): any
	local t = target(state)
	local d = t and t.detail
	if not d or sheetTarget(state) then
		return nil
	end
	-- the action row under the head, as in every card: Show tab, then Evidence and Open issue
	local buttons = {}
	if t.pane then
		table.insert(buttons, tern.ui.button("Show tab", { key = "reveal", size = "sm", keys = { "enter" }, actions = { click = "reveal" } }))
	end
	table.insert(buttons, tern.ui.button("Evidence", { key = "evidence", size = "sm", keys = { "e" }, actions = { click = "evidence" } }))
	table.insert(buttons, tern.ui.button("Open issue", { key = "issue", size = "sm", keys = { "i" }, actions = { click = "issue" } }))
	local body = { tern.ui.node("row", { key = "actions", gap = "sm" }, buttons) }
	if t.unblock then -- an issue waiting on your reply: an agent to walk you through it, or all of its project's (a row of
		-- their own: the inspector's 56 columns don't hold them beside the others)
		local agentButtons = { tern.ui.button("Unblock with agent", { key = "unblock", icon = "app-omp", size = "sm", actions = { click = "unblock" } }) }
		if t.unblock > 1 then
			table.insert(agentButtons, tern.ui.button(`Walk me through all {t.unblock}`, { key = "unblock-all", icon = "list-checks", size = "sm", actions = { click = "unblock-all" } }))
		end
		table.insert(body, tern.ui.node("row", { key = "unblock", gap = "sm" }, agentButtons))
	elseif t.plan then -- a tracker ticket's mirror: an agent to plan it into issues
		table.insert(body, tern.ui.node("row", { key = "plan", gap = "sm" }, { tern.ui.button("Plan with agent", { key = "plan", icon = "app-omp", size = "sm", actions = { click = "plan" } }) }))
	end
	table.insert(body, tern.ui.kv(d.facts))
	if d.agent then
		local agent = table.clone(d.agent)
		agent.key = "agent"
		table.insert(body, tern.ui.node("agent", agent))
	end
	if type(t.alert) == "string" then
		table.insert(body, tern.ui.text({ tern.ui.span(t.id, "code"), tern.ui.span("  " .. t.alert, "warning") }))
	end
	if type(t.clear) == "table" then
		table.insert(body, tern.ui.col(clearNotes(t)))
	end
	if asking then
		table.insert(body, tern.ui.col(answerField(state, asking)))
	end
	historyNodes(d, body)
	return tern.ui.card(d.head, body, { key = "detail", meta = d.meta })
end

-- The selected session's sheet (sheetTarget: a project's Sessions row, running or recent; an Overview card's session row opens
-- its project with that row selected), docked right in the block's layer, not modal, so the list beside it still takes
-- clicks and ↑/↓ move the selection, the sheet following. Its head: the issue id and title, a close button (Esc does the
-- same). Its body: towerView's facts, what the watch alerts about it, a blocked run's clear steps, a waiting agent's
-- answer field, its lifecycle as a checklist (detail.lifecycle), its recent tool steps as a trace (detail.trace: none
-- without a readable transcript), then its issue's history. Its footer: Evidence (e), Stop session (danger: asks in
-- a confirm modal, then closes its tab) and Open tab (↵, primary), the last two only while it has a tab.
local function sessionSheet(state: any, asking: any): any
	local t = sheetTarget(state)
	if not t then
		return nil
	end
	local d = t.detail
	local live = t.pane ~= nil
	-- its head (pageHead): the issue's title, under it the project and role (towerView's meta), its state and its model
	-- (when known); then Started and Cost as a stats strip ("—" for an unknown one), and the rest of its facts
	-- (Worktree, issue spend) as a kv
	local title = trim(if type(d.head) == "table" and d.head[2] then d.head[2].t else t.id)
	local inHead = { State = true, Model = true, Project = true, Role = true }
	local tiles, rest, now, model = {}, {}, nil, nil -- now: the State fact's span (its text and tone); model: the Model's
	for _, f in d.facts do
		local label, spans = f[1], f[2]
		if label == "State" then
			now = spans[1]
		elseif label == "Model" and spans[1] and spans[1].s ~= "muted" then
			model = spans[1].t
		end
		if label == "Started" or label == "Cost" then
			local unknown = spans[1] and spans[1].s == "muted"
			table.insert(tiles, { label = label, value = if unknown then "—" else spans, sub = if unknown then spans else nil })
		elseif not inHead[label] then
			table.insert(rest, f)
		end
	end
	local sub = { tern.ui.span(d.meta or "", "muted") }
	if now then
		table.insert(sub, tern.ui.span(" · ", "muted"))
		table.insert(sub, tern.ui.span(now.t, now.s))
	end
	if model then
		table.insert(sub, tern.ui.span(" · " .. model, "muted"))
	end
	local body = {
		tern.ui.button("", { key = "close", icon = "x", size = "sm", variant = "quiet", title = "Close", keys = { "esc" }, actions = { click = "sheet-close" } }),
		pageHead("head", "terminal", now and now.s, title, nil, sub, {}),
		tern.ui.node("stats", { key = "stats", items = tiles }),
	}
	if #rest > 0 then
		table.insert(body, keyed(tern.ui.kv(rest), "facts"))
	end
	if type(t.alert) == "string" then
		table.insert(body, tern.ui.text({ tern.ui.span(t.id, "code"), tern.ui.span("  " .. t.alert, "warning") }))
	end
	if type(t.clear) == "table" then
		table.insert(body, tern.ui.col(clearNotes(t)))
	end
	if asking then
		table.insert(body, tern.ui.col(answerField(state, asking)))
	end
	table.insert(body, tern.ui.node("checklist", { key = "lifecycle", phases = { { id = "lifecycle", title = "Lifecycle", items = d.lifecycle } } }))
	if d.trace and #d.trace > 0 then
		table.insert(body, tern.ui.node("trace", { key = "steps", lines = d.trace }))
	end
	historyNodes(d, body)
	table.insert(body, tern.ui.node("row", { key = "foot", gap = "sm", justify = "end" }, {
		tern.ui.button("Evidence", { key = "evidence", variant = "quiet", keys = { "e" }, actions = { click = "evidence" } }),
		tern.ui.button("Stop session", { key = "stop-session", icon = "stop", variant = "danger", disabled = if live then nil else "Its tab isn't open", actions = { click = "stop-session" } }),
		tern.ui.button("Open tab", { key = "reveal", variant = if primary(state) == "sheet" then "primary" else "default", keys = { "enter" },
			disabled = if live then nil else "Its tab isn't open", actions = { click = "reveal" } }),
	}))
	return tern.ui.node("overlay", { key = "sheet", side = "right", size = "md", head = { tern.ui.span("Session  ", "muted"), tern.ui.span(t.id, "code") }, ["end"] = "layer.sheet.close", foot = "layer.sheet.foot" }, body)
end

-- The sheet's labels: a chip each with a remove control (none on a locked one), then Add label, which opens a one-line
-- field (Add and close beside it) with the labels it offers as you type under the row, and under them the last label
-- change's error. A closed issue's controls are disabled, their tooltip saying so.
function Issues.labels(state: any, r: any, d: any, v: any): any
	local shut = if r.closed then Issues.SHUT else nil
	local row = { tern.ui.node("text", { key = "head", spans = { tern.ui.span("Labels", "muted") } }) }
	for _, name in (if type(v.labels) == "table" then v.labels else {}) do
		if type(name) == "string" then
			local chip = { tern.ui.node("badge", { key = "name", text = name, tone = "muted", title = Issues.LOCKED[name] }) }
			if not Issues.LOCKED[name] then
				table.insert(chip, tern.ui.button("", { key = "rm", icon = "x", size = "sm", variant = "quiet", title = shut or `Remove {name}`, disabled = shut or d.labelBusy == true,
					actions = { click = "label-rm=" .. name } }))
			end
			table.insert(row, tern.ui.node("row", { key = "chip " .. name, gap = "xs", align = "center" }, chip))
		end
	end
	local nodes = {}
	if d.add and not shut then
		local typed = trim(d.add.text)
		table.insert(row, tern.ui.node("input", { key = "issue-label", text = d.add.text, cursor = d.add.carets.text or u16(d.add.text), placeholder = "Add label", min = { w = "16ch" } }))
		table.insert(row, tern.ui.button("Add", { key = "label-go", size = "sm", busy = d.labelBusy == true,
			disabled = if d.labelBusy then "Adding…" elseif typed == "" and not d.add.hi then "Type a label first" else nil, actions = { click = "label-add-typed" } }))
		table.insert(row, tern.ui.button("", { key = "label-x", icon = "x", size = "sm", variant = "quiet", title = "Close", actions = { click = "label-close" } }))
		local offered = {}
		for i, name in Issues.suggest(state, d) do
			table.insert(offered, tern.ui.button(name, { key = "offer " .. name, size = "sm", variant = if i == d.add.hi then "default" else "quiet", actions = { click = "label-add=" .. name } }))
		end
		table.insert(nodes, tern.ui.node("row", { key = "labels", gap = "sm", align = "center", wrap = true }, row))
		if #offered > 0 then
			table.insert(nodes, tern.ui.node("row", { key = "offered", gap = "xs", align = "center", wrap = true }, offered))
		end
	else
		table.insert(row, tern.ui.button("Add label", { key = "add", icon = "plus", size = "sm", variant = "quiet", title = shut, disabled = shut, actions = { click = "label-open" } }))
		table.insert(nodes, tern.ui.node("row", { key = "labels", gap = "sm", align = "center", wrap = true }, row))
	end
	if d.labelError then
		table.insert(nodes, tern.ui.node("text", { key = "label-error", spans = { tern.ui.span(d.labelError, "error") } }))
	end
	return tern.ui.node("col", { key = "label-box", gap = "xs" }, nodes)
end

-- The sheet's comment field under the comments: an editor (the draft, its caret) with a Comment button, disabled while
-- the draft is empty (or only blank) or the post is in flight, and under it the error of a failed post. On a closed
-- issue both are disabled, their tooltip saying so.
function Issues.commentBox(state: any, r: any): { any }
	local key = Issues.ckey(r)
	local draft = state.drafts[key] or ""
	local shut = if r.closed then Issues.SHUT else nil
	local sending = state.sending[key] ~= nil
	local nodes = { tern.ui.node("editor", { key = "issue-comment", text = draft, cursor = state.cursors[key] or u16(draft), placeholder = `Comment on {r.issue}`, maxLines = 8, title = shut, disabled = shut,
		buttons = { { act = "comment-post", text = "Comment", keys = { "⌘", "↵" }, busy = sending,
			disabled = shut or (if sending then "Posting…" elseif trim(draft) == "" then "Type a comment first" else nil) } } }) }
	if state.failed[key] then
		table.insert(nodes, tern.ui.node("text", { key = "comment-error", spans = { tern.ui.span(state.failed[key], "error") } }))
	end
	return nodes
end

-- The selected issue's sheet (Issues.picked: an Issues row; its detail Issues.load reads, `roundhouse issue --json`):
-- its head (the title, under it its id and status), then, once read, its facts (status, attention, owner, priority; closed
-- and why), its labels as chips (Issues.labels), its parent, children and blockers as rows of a table (a click selects
-- that issue: Issues.go), its attachments as rows of another (a click downloads the file and opens it: Issues.download;
-- none, no section), its body and then its comments, oldest first, as Markdown whose shell code blocks offer no Run
-- (issue text is untrusted), and under them the comment field (Issues.commentBox). While the first read runs a skeleton
-- stands under the head; a failed read shows its reason and Retry.
-- Returns its body's nodes and its footer row (Show tab while a session runs on it, Evidence when it has a folder, Open
-- issue), or nil with no issue picked. A wide block docks them in the layer's sheet; a narrow one shows them in the
-- page's place (the block's view).
Issues.REL = {
	{ id = "rel", head = "", priority = 3 },
	{ id = "title", head = "Issue", grow = 1, priority = 5 },
	{ id = "id", head = "Id", mono = true, priority = 4 },
	{ id = "status", head = "Status", priority = 2 },
}
Issues.ATT = {
	{ id = "name", head = "File", grow = 1, priority = 5 },
	{ id = "size", head = "Size", priority = 4 },
}
-- A file's size as the sheet shows it: bytes, then KB, MB and GB with one decimal; blank when kata gave none.
function Issues.size(n: any): string
	if type(n) ~= "number" then
		return ""
	elseif n < 1024 then
		return `{n} B`
	elseif n < 1024 * 1024 then
		return string.format("%.1f KB", n / 1024)
	elseif n < 1024 * 1024 * 1024 then
		return string.format("%.1f MB", n / (1024 * 1024))
	end
	return string.format("%.1f GB", n / (1024 * 1024 * 1024))
end
function Issues.sheet(state: any): ({ any }?, any)
	local r = Issues.picked(state)
	if not r then
		return nil, nil
	end
	local d = state.issueDetail[r.id] or {}
	local v = d.data
	local badge = r.badge or { text = "no status", tone = "muted" }
	local body = { pageHead("head", "list-checks", badge.tone, if v and type(v.title) == "string" then v.title else r.title, nil,
		{ tern.ui.span(r.issue, "code"), tern.ui.span(" · ", "muted"), tern.ui.span(badge.text, badge.tone) }, {}) }
	if d.error then
		table.insert(body, tern.ui.node("row", { key = "error", gap = "sm", align = "center" }, {
			tern.ui.node("text", { key = "why", spans = { tern.ui.span(d.error, "error") }, grow = 1, shrink = 1 }),
			tern.ui.button("Retry", { key = "retry", size = "sm", actions = { click = "issue-retry" } }),
		}))
	elseif not v then
		table.insert(body, tern.ui.node("skeleton", { key = "loading", shape = "rows", rows = 6 }))
	else
		local function text(s: any): string
			return if type(s) == "string" or type(s) == "number" then tostring(s) else ""
		end
		local function fact(label: string, value: string, tone: string?): any
			return { label, { tern.ui.span(if value == "" then "—" else value, if value == "" then "muted" else tone) } }
		end
		local facts = { fact("Status", text(v.status), badge.tone) }
		if type(v.attention) == "table" then
			table.insert(facts, fact("Attention", text(v.attention.state) .. (if text(v.attention.message) ~= "" then " · " .. text(v.attention.message) else ""), "warning"))
		end
		table.insert(facts, fact("Owner", text(v.owner)))
		table.insert(facts, fact("Priority", if type(v.priority) == "number" then `P{v.priority}` else ""))
		local labels = Issues.labels(state, r, d, v)
		if type(v.closed) == "table" then
			table.insert(facts, fact("Closed", string.sub(text(v.closed.at), 1, 10) .. (if text(v.closed.reason) ~= "" then " · " .. text(v.closed.reason) else ""), "muted"))
		end
		table.insert(body, keyed(tern.ui.kv(facts), "facts"))
		table.insert(body, labels)
		-- the relations: a row each, its id the Issues row's when the list has that issue (else a click does nothing)
		local rels = {}
		local function rel(kind: string, x: any, status: string)
			if type(x) ~= "table" or type(x.id) ~= "string" then
				return
			end
			local id = `issue {state.scope} {x.id}`
			table.insert(rels, { id = if Issues.row(state, id) then id else "missing " .. x.id, cells = {
				tern.ui.span(kind, "muted"),
				{ text = { tern.ui.span(if type(x.title) == "string" then x.title else x.id) }, title = text(x.title) },
				tern.ui.span(x.id, "mono"),
				tern.ui.span(status, if status == "closed" or status == "" then "muted" else nil),
			} })
		end
		rel("Parent", v.parent, "")
		for _, c in (if type(v.children) == "table" then v.children else {}) do
			rel("Child", c, text(c.status))
		end
		for _, b in (if type(v.blockedBy) == "table" then v.blockedBy else {}) do
			rel("Blocked by", b, if b.open then "open" else "closed")
		end
		for _, b in (if type(v.blocks) == "table" then v.blocks else {}) do
			rel("Blocks", b, if b.open then "open" else "closed")
		end
		if #rels > 0 then
			table.insert(body, keyed(tern.ui.rule("Relations"), "rule-rel"))
			table.insert(body, keyed(tern.ui.table(Issues.REL, rels, { selectable = true }), "rel"))
		end
		-- the attachments: a row each, in kata's order (a click downloads and opens it: Issues.download); none, no section
		local files = {}
		for _, a in (if type(v.attachments) == "table" then v.attachments else {}) do
			if type(a) == "table" and type(a.id) == "string" then
				local name = if type(a.name) == "string" then a.name else a.id
				table.insert(files, { id = a.id, cells = {
					{ text = { tern.ui.span(name) }, title = name },
					tern.ui.span(Issues.size(a.size), "muted"),
				} })
			end
		end
		if #files > 0 then
			table.insert(body, keyed(tern.ui.rule({ tern.ui.span("Attachments "), tern.ui.span(tostring(#files), "muted") }), "rule-att"))
			table.insert(body, keyed(tern.ui.table(Issues.ATT, files, { selectable = true }), "att"))
		end
		table.insert(body, keyed(tern.ui.rule("Description"), "rule-body"))
		if text(v.body) ~= "" then
			table.insert(body, tern.ui.node("md", { key = "body", text = v.body, run = false }))
		else
			table.insert(body, keyed(tern.ui.text(tern.ui.span("No description", "muted")), "body"))
		end
		local comments = if type(v.comments) == "table" then v.comments else {}
		table.insert(body, keyed(tern.ui.rule({ tern.ui.span("Comments "), tern.ui.span(tostring(#comments), "muted") }), "rule-comments"))
		for i, c in comments do
			local at = text(c.at)
			table.insert(body, tern.ui.node("col", { key = `comment {i}`, gap = "xs" }, {
				keyed(tern.ui.text({ tern.ui.span(text(c.author), "strong"), tern.ui.span(`  {string.sub(at, 1, 10)} {string.sub(at, 12, 16)}`, "muted") }), "by"),
				tern.ui.node("md", { key = "text", text = text(c.body), run = false }),
			}))
		end
		for _, n in Issues.commentBox(state, r) do
			table.insert(body, n)
		end
	end
	local buttons = {}
	if Issues.session(state, r.issue) then
		table.insert(buttons, tern.ui.button("Show tab", { key = "reveal", keys = { "enter" }, actions = { click = "reveal" } }))
	end
	if r.evidence then
		table.insert(buttons, tern.ui.button("Evidence", { key = "evidence", variant = "quiet", keys = { "e" }, actions = { click = "evidence" } }))
	end
	table.insert(buttons, tern.ui.button("Open issue", { key = "issue", keys = { "i" }, actions = { click = "issue" } }))
	return body, tern.ui.node("row", { key = "foot", gap = "sm", justify = "end" }, buttons)
end

-- A range pager under a paged table: page of total items, size a page.
local function pager(page: number, total: number, size: number, label: string): any
	return tern.ui.node("pager", { key = "pager", page = page, total = total, size = size, label = label })
end

-- The `empty` line towerView gives view id's table in the scope.
local function emptyLine(state: any, id: string): string?
	if id == state.view and needle(state) then
		return `No rows match "{state.filter.text}"`
	end
	if id == "feed" and state.level == "warn" then
		return "No warnings or errors"
	elseif id == "feed" and state.level == "landed" then
		return "Nothing landed in the feed"
	end
	for _, v in viewsOf(state) do
		if v.id == id then
			return v.empty
		end
	end
	return nil
end

-- A project's Sessions: each of its rows as a session row (sessionRow, below), each free slot an idle row (a
-- placeholder), then the project's held-back issues as one muted line (towerView's held, when any); under them a Recent
-- head with its count and the page shown of the project's latest finished sessions (towerView's recent), each a session
-- row of the same columns, then the range pager. A click on a row selects it (`row`), a double-click shows its tab
-- (`open-row`), a right-click offers towerView's menu for it (`rowmenu`, as a table row's), and the selected one draws as
-- such (styles.css, its role). A disabled row (idle slots, a merge) takes none, its tooltip towerView's. The selected
-- row's session opens in the sheet; any other card stacks under the list (beside).
local function menuLabel(name: string): string
	local words = string.gsub(name, "%-", " ")
	return string.upper(string.sub(words, 1, 1)) .. string.sub(words, 2)
end
-- One row of a project's Sessions, from towerView's row r (its agent props, and cols: role and state badges and the
-- second line): line one is glyph, issue id, role, state, title (the rest of the width, cut with an ellipsis), model,
-- tool count, cost and age (counting on while it runs, frozen once it ended); line two, always there so every row is as
-- tall, starts under the title: the tool a plain working session runs (name, target and its own timer under the age),
-- else towerView's text (muted; "Working…", a state's meaning, a reason, or nothing). click is its click action. With
-- card (an Overview card's rows, click showing it on its page) it is Tern's `agent` row of r's agent props instead.
local function sessionRow(state: any, r: any, click: string, card: boolean?): any
	local props: any = { key = r.id, role = "roundhouse.slot" }
	if r.disabled then
		props.title = if type(r.disabled) == "string" then r.disabled else nil
	else
		local menu = {}
		for _, name in r.menu or {} do
			table.insert(menu, { id = `rowmenu={name} {r.id}`, label = menuLabel(name) })
		end
		props.actions = { click = click, dblclick = "open-row=" .. r.id, menu = if #menu > 0 then menu else nil }
		props.role = if r.id == state.sel then "roundhouse.picked" else "roundhouse.row"
	end
	local a, c = r.agent or { name = r.id, status = "pending" }, r.cols or {}
	if card then
		local p = table.clone(a)
		for k, v in props do
			p[k] = v
		end
		p.role = if r.disabled then nil else p.role
		return tern.ui.node("agent", p)
	end
	local stats = a.stats or {}
	local NBSP = "\u{A0}"
	local function str(s: any): string
		return if type(s) == "string" then s else ""
	end
	-- A column: a node whose key styles.css gives a fixed width (`c-<name>`), the same in every row and on both lines, so
	-- a part sits at the same x down the list; a blank one holds its place (Tern drops an empty node's room).
	local function column(name: string, child: any?): any
		if child == nil then
			return tern.ui.node("text", { key = "c-" .. name, spans = { tern.ui.span(NBSP) } })
		end
		return tern.ui.node("row", { key = "c-" .. name }, { child })
	end
	local function cellText(name: string, spans: any, extra: any?): any
		local p: any = { key = "c-" .. name, spans = spans, truncate = "end" }
		for k, v in extra or {} do
			p[k] = v
		end
		return tern.ui.node("text", p)
	end
	-- the glyph by its status (pending: its state badge's tone): a live dot, a check, a triangle, a square or a ring
	local g = ({ running = { "●", "success" }, done = { "✓", "success" }, failed = { "▲", "error" }, aborted = { "■", "muted" } })[a.status]
		or { "○", if a.status == "pending" and c.state then c.state.tone else "muted" }
	local glyph = tern.ui.span(g[1], g[2])
	if a.status == "running" then
		glyph.fx = "pulse"
	end
	local function badge(b: any?): any?
		return if b then tern.ui.node("badge", { key = "b", text = b.text, tone = b.tone }) else nil
	end
	local timer = nil
	if type(stats.age) == "number" and (a.status == "running" or a.status == "pending") then
		timer = tern.ui.node("elapsed", { key = "t", age = stats.age })
	elseif type(stats.took or stats.age) == "number" then
		timer = tern.ui.node("elapsed", { key = "t", stopped = stats.took or stats.age })
	end
	local model = if type(a.model) == "string" then a.model else nil
	local short = if model then string.match(model, "[^/]+$") else nil
	local cost = stats.cost
	local head = {
		cellText("glyph", { glyph }, { aria = str(a.status) }),
		cellText("id", { tern.ui.span(str(a.name), "strong mono") }),
		column("role", badge(c.role)),
		column("state", badge(c.state)),
		cellText("task", { tern.ui.span(str(a.task)) }),
		if short then cellText("model", { tern.ui.span(short, "muted") }, { title = if short ~= model then model else nil }) else column("model"),
		if type(stats.tools) == "number" and stats.tools > 0 then cellText("tools", { tern.ui.span("\u{F0AD}", "icon muted"), tern.ui.span(tostring(stats.tools), "muted mono") }) else column("tools"),
		if type(cost) == "number" and cost > 0 then cellText("cost", { tern.ui.span(if cost < 0.01 then "<$0.01" else string.format("$%.2f", cost), "mono") }) else column("cost"),
		column("age", timer),
	}
	local line = c.line or {}
	-- line two has every column line one has, blank but the title's and the age's, so a narrow pane cuts both alike
	local tool = if type(line.tool) == "table" then line.tool else nil
	local lineText = if tool then "" else str(line.text)
	local intent = tern.ui.span(if tool and tool.intent then "  " .. tool.intent else "", "muted")
	intent.fx = "shimmer"
	local now = {
		column("glyph"), column("id"), column("role"), column("state"),
		if tool then cellText("task", { tern.ui.span(str(tool.name)), intent }) else cellText("task", { tern.ui.span(if lineText ~= "" then lineText else NBSP, "muted") }),
		column("model"), column("tools"), column("cost"),
		column("age", if tool and type(tool.age) == "number" then tern.ui.node("elapsed", { key = "t", age = tool.age }) else nil),
	}
	return tern.ui.node("col", props, {
		tern.ui.node("row", { key = "head", gap = "sm" }, head),
		tern.ui.node("row", { key = "now", gap = "sm" }, now),
	})
end
local function sessionsView(state: any, asking: any): any
	local scoped = state.data.scoped[state.scope]
	local list = {}
	for _, r in scoped.rows do
		table.insert(list, sessionRow(state, r, "row=" .. r.id))
	end
	if #list == 0 then
		table.insert(list, tern.ui.text(tern.ui.span(emptyLine(state, "sessions") or "", "muted")))
	end
	local recent, total = recentRows(state)
	local done = {}
	for _, r in recent do
		table.insert(done, sessionRow(state, r, "row=" .. r.id))
	end
	if total == 0 then
		table.insert(done, tern.ui.text(tern.ui.span(state.data.recent.empty, "muted")))
	end
	local _, p = pagesOf(state)
	local pane = { tern.ui.node("col", { key = "agents" }, list) }
	if type(scoped.held) == "string" then
		table.insert(pane, keyed(tern.ui.text(tern.ui.span(scoped.held, "muted")), "held"))
	end
	table.insert(pane, keyed(tern.ui.rule({ tern.ui.span("Recent "), tern.ui.span(tostring(total), "muted") }), "recent-head"))
	table.insert(pane, tern.ui.node("col", { key = "recent" }, done))
	if total > 0 then
		table.insert(pane, pager(p, total, state.data.recent.size, "sessions"))
	end
	return beside("sessions", tern.ui.node("col", { key = "pane", grow = 1, basis = 0 }, {
		tern.ui.node("scroll", { key = "list" }, pane),
	}), detailCard(state, asking))
end

-- The inbox's filter, a segmented strip: All, Questions, Proposals, Approvals with their counts (towerView's inbox).
local function inboxFilter(state: any): any
	local items = {}
	for _, f in state.data.inbox[state.scope].filters do
		table.insert(items, { id = f.id, label = { tern.ui.span(f.label .. " "), tern.ui.span(tostring(f.count), "muted") } })
	end
	return tern.ui.node("tabs", { key = "inbox-filter", variant = "segmented", active = state.inbox, items = items })
end

-- The selected question or proposal, answered in place: its head (pageHead: its kind's icon, the issue's title, then
-- kind · issue · project · who · when, with Open session and Unblock with agent at its right) and a rule; what
-- was asked as a message (towerView's item body: the issue's question, or what the waiting agent said, as markdown made
-- inert, its code running nothing); what roundhouse said after it, muted. A structured question (towerView's ask) is a
-- `questions` of its options (one click picks one; its consequence under it, the recommended one marked) with a Something
-- else… field, the draft, and its own submit is Reply; any other question a reply field. A proposal adds its files,
-- branch and author, its diff, and a reason field (Reject's). Under them, the error of a failed send, then the answer's
-- actions, when it has any: Reject and Approve (⌘↵ while no question asks), Reply (⌘↵).
-- Anything else (an alert, a blocked run) is its card as Sessions shows it.
local function inboxDetail(state: any, row: any): any
	local t = state.data.targets[row.id]
	local it, key = row.item, row.id
	if not t or (it.filter ~= "questions" and it.filter ~= "proposals") then
		return detailCard(state, answering(state))
	end
	local p, q = t.proposal, t.ask
	local draft = state.drafts[key] or ""
	-- its head (pageHead): the kind's icon and tone, the issue's title, then kind · id · project, role and age; Open session
	-- and Unblock with agent (Walk me through all N) at its right, the answers' buttons staying under the form
	local headActs = {}
	if t.pane then
		table.insert(headActs, tern.ui.button("Open session", { key = "reveal", icon = "terminal", variant = "quiet", actions = { click = "reveal" } }))
	end
	if t.unblock then
		table.insert(headActs, tern.ui.button("Unblock with agent", { key = "unblock", icon = "app-omp", variant = "quiet", actions = { click = "unblock" } }))
		if t.unblock > 1 then
			table.insert(headActs, tern.ui.button(`Walk me through all {t.unblock}`, { key = "unblock-all", icon = "list-checks", variant = "quiet", actions = { click = "unblock-all" } }))
		end
	elseif t.plan then
		table.insert(headActs, tern.ui.button("Plan with agent", { key = "plan", icon = "app-omp", variant = "quiet", actions = { click = "plan" } }))
	end
	local kind = string.upper(string.sub(it.kind, 1, 1)) .. string.sub(it.kind, 2)
	local nodes = {
		pageHead("head", it.icon or "inbox", it.tone, it.label, nil,
			{ tern.ui.span(kind, it.tone or "muted"), tern.ui.span(" · ", "muted"), tern.ui.span(t.id, "code"), tern.ui.span(" · " .. it.meta, "muted") }, headActs),
		tern.ui.node("rule", { key = "rule" }),
	}
	if it.body then
		table.insert(nodes, tern.ui.node("message", { key = "message", author = it.author or t.id, time = if it.value ~= "" then it.value .. " ago" else nil }, {
			tern.ui.node("md", { text = it.body, run = false }),
		}))
	elseif not p then
		table.insert(nodes, tern.ui.text(tern.ui.span(if t.pane then "It said nothing before waiting: its tab has the whole conversation." else "No question asked", "muted")))
	end
	if t.said then
		table.insert(nodes, tern.ui.text(tern.ui.span(t.said, "muted")))
	end
	if q then
		local choices = {}
		for n, o in q.options do
			table.insert(choices, { value = tostring(n), label = if o.answer == q.recommended then o.answer .. " · recommended" else o.answer, detail = o.consequence })
		end
		local answer = if trim(draft) ~= "" then draft elseif state.picks[key] then tostring(state.picks[key]) else nil
		-- its own Submit, labelled Reply, sends it (one click on a choice, then Reply); required: no Skip, and Reply waits for an answer
		table.insert(nodes, tern.ui.node("questions", { key = "ask", submit = "Reply", answers = { ask = answer }, items = {
			{ id = "ask", prompt = q.decision, description = `Recommended: {q.recommended}. {q.why}`, choices = choices, other = { placeholder = "Something else…" }, required = true },
		} }, {
			tern.ui.node("input", { key = "ask.other", text = draft, cursor = state.cursors[key] or u16(draft), placeholder = "Something else…" }),
		}))
		if type(q.context) == "string" and q.context ~= "" then
			table.insert(nodes, tern.ui.text(tern.ui.span(q.context, "muted")))
		end
	end
	if p then
		local files = {}
		for i, f in p.files do
			table.insert(files, tern.ui.span(if i > 1 then ", " .. f else f, "path"))
		end
		local by = p.by or "unknown"
		if p.when and p.when ~= "" then
			by ..= ` · {p.when} ago`
		end
		table.insert(nodes, tern.ui.kv({
			{ { tern.ui.span("Files") }, files },
			{ { tern.ui.span("Branch") }, { tern.ui.span(p.branch or "unknown", if p.branch then "code" else "muted") } },
			{ { tern.ui.span("By") }, { tern.ui.span(by) } },
		}))
		table.insert(nodes, tern.ui.card({ tern.ui.span(table.concat(p.files, ", "), "path") }, { tern.ui.node("diff", { key = "diff", text = p.diff, path = p.files[1] }) }, { key = "diff" }))
	end
	if not q then
		table.insert(nodes, tern.ui.node("editor", { key = "reply", text = draft, cursor = state.cursors[key] or u16(draft), maxLines = 8,
			placeholder = if p and not t.question then `Reason for rejecting {t.id}'s proposal` elseif t.pane then `Answer {t.id}'s agent` else `Reply to {t.id}` }))
	end
	if state.failed[key] then
		table.insert(nodes, tern.ui.text(tern.ui.span(state.failed[key], "error")))
	end
	local busy, lead = state.sending[key] ~= nil, primary(state) == "send"
	local acts = {}
	if p then
		table.insert(acts, tern.ui.button("Reject", { key = "reject", variant = "danger", busy = busy, disabled = if trim(draft) == "" then "Type the reason first" else nil, actions = { click = "reject=" .. key } }))
		table.insert(acts, tern.ui.button("Approve", { key = "approve", variant = if lead and not t.question then "primary" else "default", busy = busy,
			keys = if t.question then nil else { "cmd", "enter" }, actions = { click = "approve=" .. key } }))
	end
	if not q and (t.question or not p) then
		table.insert(acts, tern.ui.button("Reply", { key = "reply", variant = if lead then "primary" else "default", busy = busy, keys = { "cmd", "enter" },
			disabled = if trim(if t.pane then draft else replyText(state, t, key)) == "" then "Type a reply first" else nil, actions = { click = "send=" .. key } }))
	end
	if #acts > 0 then
		table.insert(nodes, tern.ui.node("row", { key = "acts", gap = "sm", justify = "end" }, acts))
	end
	return tern.ui.node("col", { key = "detail", gap = "md" }, nodes)
end

-- The Needs you page (the Overview's, and a project's tab): the inbox, a split of the list of what needs you (towerView's
-- row items: icon and tone by kind, the title, project · issue · reason, the age; the filter's only) and the selected
-- one beside it (inboxDetail), each pane scrolling on its own. A project's tab heads it with its count and the filter (the
-- Overview's page has them in its head). A click selects an item, a double-click also shows its tab, a right-click
-- offers towerView's menu for it (as a Sessions row's); an unknown row is disabled, its reason its tooltip.
local INBOX = PAGE .. ".needs.split.items.list"
local function inboxView(state: any): any
	local rows, items, pickedRow = inboxRows(state), {}, nil
	for _, r in rows do
		local menu = {}
		for _, name in r.menu or {} do
			table.insert(menu, { id = `rowmenu={name} {r.id}`, label = menuLabel(name) })
		end
		local it = r.item
		table.insert(items, tern.ui.node("item", { key = r.id, label = it.label, detail = it.detail, value = it.value, icon = it.icon, tone = it.tone,
			disabled = if r.disabled then true else nil, title = if type(r.disabled) == "string" then r.disabled else nil,
			actions = if #menu > 0 then { menu = menu } else nil }))
		if r.id == state.sel then
			pickedRow = r
		end
	end
	local list = if #items > 0 then tern.ui.node("list", { key = "list", selected = if pickedRow then `{INBOX}.{pickedRow.id}` else nil }, items)
		else tern.ui.node("empty", { key = "list", icon = "inbox", title = emptyLine(state, "needs") })
	local detail = if pickedRow then inboxDetail(state, pickedRow)
		else tern.ui.node("empty", { key = "detail", icon = "inbox", title = if #items > 0 then "Select an item to answer it" else "" })
	local nodes = {}
	if state.scope ~= "all" then
		table.insert(nodes, tern.ui.node("row", { key = "bar", justify = "between", align = "center" }, {
			tern.ui.text(tern.ui.span(state.data.inbox[state.scope].meta, "muted")), inboxFilter(state),
		}))
	end
	table.insert(nodes, tern.ui.node("split", { key = "split", grow = 1, sizes = { 0.36, 0.64 }, min = { "20ch", "36ch" } }, {
		tern.ui.node("scroll", { key = "items" }, { list }),
		tern.ui.node("scroll", { key = "answer" }, { detail }),
	}))
	-- gap: a project's tab's count and filter bar stands clear of the inbox's frame under it
	return tern.ui.node("col", { key = "needs", grow = 1, gap = "sm" }, nodes)
end

-- The Feed view: its head row, the filter field (state.filter: a click in it or `/` opens it) and the level filter
-- (All, Warn+, Landed); then, scrolling under it (styles.css), the landed charts (towerView's feed charts: none
-- without a read), the entries feedRows keeps, as many as Show more has loaded, each day's under a rule naming it
-- (Today, Yesterday, a date) as one `trace` timeline, and the Show more row while they're more than a page.
local LEVELS = { { id = "all", label = "All" }, { id = "warn", label = "Warn+" }, { id = "landed", label = "Landed" } }
local function feedView(state: any): any
	local f, feed = state.filter, state.data.feed
	local rows = feedRows(state)
	local loaded = feedLoaded(state, #rows)
	local list = {}
	local c = feed.charts[state.scope]
	if c then
		table.insert(list, tern.ui.node("row", { key = "charts", gap = "lg" }, {
			tern.ui.node("chart", { key = "heat", kind = "heatmap", token = "success", rows = c.heat.rows, cols = c.heat.cols, cells = c.heat.cells, tips = c.heat.tips, summary = c.heat.summary }),
			tern.ui.node("chart", { key = "today", kind = "bars", size = "sm", series = c.today.series, summary = c.today.summary }),
		}))
	end
	local days = {}
	for i = 1, math.min(#rows, loaded * feed.size) do
		local r = rows[i]
		if #days == 0 or days[#days].day ~= r.day then
			table.insert(days, { day = r.day, lines = {} })
		end
		table.insert(days[#days].lines, r.line)
	end
	for _, d in days do
		table.insert(list, keyed(tern.ui.rule(d.day), "day " .. d.day))
		table.insert(list, tern.ui.node("trace", { key = "lines " .. d.day, lines = d.lines }))
	end
	if #rows == 0 then
		table.insert(list, keyed(tern.ui.text(tern.ui.span(emptyLine(state, "feed") or "", "muted")), "empty"))
	elseif #rows > feed.size then
		table.insert(list, tern.ui.node("pager", { key = "more", variant = "more", page = loaded, total = #rows, size = feed.size, label = "entries" }))
	end
	return tern.ui.node("col", { key = "feed", gap = "sm" }, {
		tern.ui.node("row", { key = "head", gap = "sm", align = "center", justify = "end" }, {
			tern.ui.node("input", { key = "filter", text = if f then f.text else "", cursor = if f then f.carets.text or u16(f.text) else 0, placeholder = "Filter events", icon = "search", min = { w = "24ch" } }),
			tern.ui.node("tabs", { key = "level", variant = "segmented", active = state.level or "all", items = LEVELS }),
		}),
		tern.ui.node("scroll", { key = "entries", gap = "sm" }, list),
	})
end

-- The Issues view: its head row (the filter field, `/` or a click opening it, as the Feed's; the sort; the status, All or
-- one; closed issues hidden or the last doneDays days', none with 0), then the project's issues (issueRows) as a tree of
-- nodes: each issue a `col` keyed by its id holding its row and, while it is open, a `kids` col of its children's nodes,
-- which styles.css indents and draws a guide down. A row: under Queue the pick number, then the chevron (an icon button
-- a click on folds or unfolds the parent, turned while open; a leaf's hidden but keeping its place), the title (the spare
-- width, cut with an ellipsis), the waits-on-you marker, the muted note (a closed issue's close reason; under Queue why it
-- isn't picked), then the status badge and the id at fixed widths. Muted: a closed issue, an ancestor shown only for
-- context, and under Queue an issue the loop wouldn't pick. A click on a row selects it (`row`), a double-click folds it
-- (`open-row`), a right-click offers its menu (`rowmenu`). A failed issue read is an error card with Retry in the list's place.
-- At a narrow width the id drops, then the note (Issues.fit); the selected row is revealed once per place (see the view's reveal).
Issues.SHEET_COLS = 64 -- the docked issue sheet's 480 px (`md`), in the columns of an ordinary cell: styles.css pads the tree by its px
Issues.DEEP = 3 -- from this depth the tree's indent stops growing (styles.css)

-- What a row keeps at this width: { id, note (a row's parts that drop, the id first, then the muted note), narrow (the
-- indent per level shrinks), sheeted (the docked sheet covers the list's right side, so styles.css pads the tree clear of it) }.
-- The chevron, title and status badge always stay, and the title keeps a readable width (TITLE) before a part drops: the
-- list's room (the block less the rail, less the sheet while it docks) must hold them, the deepest drawn level's indent
-- (INDENT per level) and the parts kept.
function Issues.fit(state: any, queue: boolean, deepest: number): any
	local cols = state.cols or RAIL_COLS
	local wide = cols >= RAIL_COLS
	local sheeted = wide and Issues.picked(state) ~= nil
	local room = if wide then cols - math.max(math.floor(cols * 0.2), 22) else cols
	if sheeted then
		room -= Issues.SHEET_COLS
	end
	local TITLE, CHEV, BADGE, ID, NOTE, INDENT = 24, 3, 18, 6, 12, 3
	local base = CHEV + TITLE + BADGE + 3 + math.min(deepest, Issues.DEEP) * INDENT + (if queue then 3 else 0)
	local id = room >= base + NOTE + ID + 2
	return { id = id, note = room >= base + NOTE + 1, narrow = not id, sheeted = sheeted }
end

-- Row r's node path under the tree: its ancestors' ids (parents first) each followed by "kids", then its own id and "row", as
-- Tern joins the keys of nested nodes into an id.
function Issues.path(state: any, r: any): string
	local v, parts = Issues.of(state), { "row", r.id }
	local up = r.up
	while up do
		table.insert(parts, "kids")
		table.insert(parts, v.rows[up].id)
		up = v.rows[up].up
	end
	local out = {}
	for i = #parts, 1, -1 do
		table.insert(out, parts[i])
	end
	return table.concat(out, ".")
end

-- Where the selected issue is in the rows drawn ("<id> <index>"), nil when it isn't drawn: what the list scrolls to
-- show once, not again while a poll leaves it there.
function Issues.spot(state: any, shown: { any }): string?
	for i, x in shown do
		if x.row.id == state.sel then
			return `{state.sel} {i}`
		end
	end
	return nil
end

function Issues.node(state: any, x: any, kids: { any }, queue: boolean, fit: any, depth: number): any
	local r, u = x.row, Issues.ui(state)
	local muted = x.context or r.closed or (queue and r.n == nil)
	local tone = if muted then "muted" else nil
	local cells = {}
	if queue then
		table.insert(cells, tern.ui.node("text", { key = "n", role = "roundhouse.pick", spans = { tern.ui.span(if r.n then tostring(r.n) else "", "mono muted") } }))
	end
	local open = not u.shut[r.id]
	table.insert(cells, if r.kids > 0
		then tern.ui.button("", { key = "chev", icon = "chev-r", variant = "quiet", size = "sm", title = if open then "Close" else "Open",
			role = if open then "roundhouse.chev-open" else "roundhouse.chev", actions = { click = "fold=" .. r.id } })
		else tern.ui.button("", { key = "chev", icon = "chev-r", variant = "quiet", size = "sm", disabled = true, role = "roundhouse.chev-none" }))
	table.insert(cells, tern.ui.node("text", { key = "title", grow = 1, truncate = "end", title = r.title, spans = { tern.ui.span(r.title, tone) } }))
	if r.waits then
		-- without room for the note, the marker is its dot alone: the title keeps its width
		table.insert(cells, tern.ui.node("text", { key = "waits", wrap = "none", title = if fit.note then nil else "waits on you",
			spans = { tern.ui.span(if fit.note then "● waits on you" else "●", "warning") } }))
	end
	local note = r.note or (queue and r.why)
	if note and fit.note then
		table.insert(cells, tern.ui.node("text", { key = "note", truncate = "end", title = note, spans = { tern.ui.span(note, "muted") } }))
	end
	table.insert(cells, tern.ui.node("row", { key = "status", role = "roundhouse.status" },
		if r.badge then { tern.ui.node("badge", { key = "badge", text = r.badge.text, tone = r.badge.tone, title = r.badge.title }) } else {}))
	if fit.id then
		table.insert(cells, tern.ui.node("text", { key = "id", role = "roundhouse.id", wrap = "none", spans = { tern.ui.span(r.issue, if muted then "mono muted" else "mono") } }))
	end
	local menu = {}
	for _, name in r.menu or {} do
		table.insert(menu, { id = `rowmenu={name} {r.id}`, label = menuLabel(name) })
	end
	local nodes = { tern.ui.node("row", { key = "row", gap = "sm", role = if r.id == state.sel then "roundhouse.issue-picked" else "roundhouse.issue",
		actions = { click = "row=" .. r.id, dblclick = "open-row=" .. r.id, menu = if #menu > 0 then menu else nil } }, cells) }
	if #kids > 0 then
		table.insert(nodes, tern.ui.node("col", { key = "kids", role = if depth + 1 >= Issues.DEEP then "roundhouse.kids roundhouse.deep" else "roundhouse.kids" }, kids))
	end
	return tern.ui.node("col", { key = r.id }, nodes)
end
local function issuesView(state: any): any
	local v, u, f = Issues.of(state), Issues.ui(state), state.filter
	local statuses = { { value = "all", label = "All statuses" } }
	for _, s in v.statuses do
		table.insert(statuses, { value = s, label = s })
	end
	local head = tern.ui.node("row", { key = "head", gap = "sm", align = "center", wrap = true }, {
		tern.ui.node("input", { key = "filter", text = if f then f.text else "", cursor = if f then f.carets.text or u16(f.text) else 0, placeholder = "Filter issues", icon = "search", min = { w = "20ch" } }),
		tern.ui.node("tabs", { key = "sort", variant = "segmented", active = u.sort, items = Issues.SORTS }),
		tern.ui.node("select", { key = "status", value = u.status, options = statuses }),
		if v.doneDays > 0 then tern.ui.node("tabs", { key = "closed", variant = "segmented", active = u.closed, items = Issues.closedItems(v.doneDays) }) else nil,
	})
	if v.error then
		return tern.ui.node("col", { key = "issues", gap = "sm" }, { head, tern.ui.card({ tern.ui.span("Can't read the issues") }, {
			tern.ui.button("Retry", { key = "end", actions = { click = "issues-retry" } }),
			tern.ui.code(v.error),
		}, { key = "error", tone = "error", ["end"] = PAGE .. ".issues.error.end" }) })
	end
	-- the rows drawn come parents first (an ancestor of a drawn row is always drawn), so each one's children are known
	-- once the list has been walked; the nodes are built from the bottom up
	local queue, shown, kids, top, depth, deepest = u.sort == "queue", Issues.rows(state), {}, {}, {}, 0
	for _, x in shown do
		kids[x.at] = {}
	end
	for _, x in shown do
		table.insert(if x.row.up then kids[x.row.up] else top, x)
		depth[x.at] = if x.row.up then depth[x.row.up] + 1 else 0
		deepest = math.max(deepest, depth[x.at])
	end
	local fit = Issues.fit(state, queue, deepest)
	local function build(list: { any }): { any }
		local out = {}
		for _, x in list do
			table.insert(out, Issues.node(state, x, build(kids[x.at]), queue, fit, depth[x.at]))
		end
		return out
	end
	local tree = build(top)
	if #tree == 0 then
		local empty = if #v.rows == 0 or needle(state) then emptyLine(state, "issues") elseif u.status ~= "all" then `No {u.status} issues` else "No open issues"
		tree = { tern.ui.node("text", { key = "empty", spans = { tern.ui.span(empty or "", "muted") } }) }
	end
	-- the tree's role is a list of marks (styles.css): the queue's pick column, a narrow list's smaller indent, the sheet's padding
	local role = "roundhouse.tree" .. (if queue then " roundhouse.queue" else "") .. (if fit.narrow then " roundhouse.narrow" else "") .. (if fit.sheeted then " roundhouse.sheeted" else "")
	return tern.ui.node("col", { key = "issues", gap = "sm" }, {
		head,
		tern.ui.node("scroll", { key = "list" }, { tern.ui.node("col", { key = "tree", role = role }, tree) }),
	})
end

-- The Board view: one column per towerView's board column (the project's board.columns, then Done unless doneDays is 0), side by side in a row that
-- scrolls sideways when they don't fit (styles.css; a column never narrower than Issues.BOARD_MIN), each its name and
-- count over its cards, which scroll down on their own. A card (an `issue <dir> <id>` row, the selection Issues and its
-- sheet share): its title, then its id, priority, owner and children closed/total; a warning marker while it waits on a
-- person, a blocked badge naming its open blockers; a Done card its close reason. A click selects it (`row`), a
-- double-click shows a session's tab (`open-row`), a right-click offers its row's menu (`rowmenu`). A failed issue
-- read is an error card with Retry in the columns' place.
Issues.BOARD_MIN = "28ch"
function Issues.boardView(state: any): any
	local v = Issues.of(state)
	if v.error then
		return tern.ui.node("col", { key = "board", gap = "sm" }, { tern.ui.card({ tern.ui.span("Can't read the issues") }, {
			tern.ui.button("Retry", { key = "end", actions = { click = "issues-retry" } }),
			tern.ui.code(v.error),
		}, { key = "error", tone = "error", ["end"] = PAGE .. ".board.error.end" }) })
	end
	local cols = {}
	for _, c in Issues.columns(state) do
		local cards = {}
		for _, x in c.cards do
			local r, k = x.row, x.card
			local meta = { tern.ui.span(r.issue, "mono muted") }
			for _, s in { r.priority or "", r.owner or "", if r.children then r.children .. " children" else "" } do
				if s ~= "" then
					table.insert(meta, tern.ui.span(" · " .. s, "muted"))
				end
			end
			local body = {
				tern.ui.node("text", { key = "title", spans = { tern.ui.span(r.title, if r.closed then "muted" else "strong") } }),
				tern.ui.node("text", { key = "meta", spans = meta }),
			}
			local marks = {}
			if k.warn then
				table.insert(marks, tern.ui.node("text", { key = "warn", spans = { tern.ui.span("● " .. k.warn, "warning") } }))
			end
			if k.blocked then
				table.insert(marks, tern.ui.node("badge", { key = "blocked", text = k.blocked, tone = "error" }))
			end
			if r.closed then
				table.insert(marks, tern.ui.node("text", { key = "note", spans = { tern.ui.span(r.note, "muted") } }))
			end
			if #marks > 0 then
				table.insert(body, tern.ui.node("row", { key = "marks", gap = "sm", wrap = true }, marks))
			end
			local menu = {}
			for _, name in r.menu or {} do
				table.insert(menu, { id = `rowmenu={name} {r.id}`, label = menuLabel(name) })
			end
			table.insert(cards, tern.ui.node("card", { key = r.id, selected = r.id == state.sel, title = r.title,
				actions = { click = "row=" .. r.id, dblclick = "open-row=" .. r.id, menu = menu } }, body))
		end
		local n = #c.cards
		table.insert(cols, tern.ui.node("col", { key = c.id, gap = "sm", grow = 1, basis = 0, min = { w = Issues.BOARD_MIN } }, {
			tern.ui.node("text", { key = "head", spans = { tern.ui.span(c.label .. "  ", "strong"), tern.ui.span(tostring(n), if n == 0 then "muted" else "mono") } }),
			tern.ui.node("scroll", { key = "list", gap = "sm", grow = 1, basis = 0 }, cards),
		}))
	end
	-- while the issue sheet docks over its right side, the columns get room past their end (styles.css), so the selected
	-- card's column, Done's too, can scroll clear of it
	local sheeted = Issues.picked(state) ~= nil and (state.cols or RAIL_COLS) >= RAIL_COLS
	-- the head: how many open issues no column shows (the project's board.columns leave their statuses out)
	local head = if v.hidden > 0 then tern.ui.node("text", { key = "hidden", spans = { tern.ui.span(`{v.hidden} open issue{if v.hidden == 1 then "" else "s"} hidden: their status is in no column`, "muted") } }) else nil
	local row = tern.ui.node("row", { key = "cols", gap = "md", align = "stretch", grow = 1, basis = 0, role = if sheeted then "roundhouse.sheeted" else nil }, cols)
	return tern.ui.node("col", { key = "board", gap = "sm" }, if head then { head, row } else { row })
end

-- A project's action buttons (towerView's buttons: the one primary, its loop controls, Add or Cancel start, Stop last),
-- in its Project mode's head and, its loop controls left to its menu (noControls), in its Overview card's. The primary
-- stays the screen's only one: it yields to an open confirm modal or Start panel (other, primary's).
local function projectButtons(state: any, s: any, other: string?, noControls: boolean?, size: string?): { any }
	local buttons = {}
	for _, b in s.buttons do
		if b.act == "unwant" and procs[s.dir] or noControls and b.control then
			continue -- a launched loop is stopped (Stop, once it's up), not cancelled; a card's controls are its menu's
		end
		table.insert(buttons, tern.ui.button(b.label, {
			key = b.act,
			icon = LOOP_ICONS[b.act],
			size = size or "sm",
			variant = if b.variant == "primary" and other then "default" else b.variant,
			busy = if b.act == "setup" then state.setups[s.dir] ~= nil and state.setups[s.dir].busy == true
				elseif b.act == "stop" then state.running[s.dir] == "stop" or state.running[s.dir] == "stop-now"
				elseif b.control then state.running[s.dir] == b.act
				else nil,
			actions = { click = if b.control then `ctl={b.act} {s.dir}` else `{b.act}={s.dir}` },
		}))
	end
	return buttons
end

-- What a project's buttons leave to show, under them: a control that failed, its errors, its open Start panel and Set
-- up's notes.
local function projectNotes(state: any, s: any, other: string?): { any }
	local body = {}
	if state.ctlFailed[s.dir] then
		table.insert(body, tern.ui.text(tern.ui.span(state.ctlFailed[s.dir], "error")))
	end
	for _, line in s.errors do
		table.insert(body, tern.ui.text(line))
	end
	local st = state.starts[s.dir]
	if st and s.buttons[1] and s.buttons[1].act == "start" then
		table.insert(body, tern.ui.node("col", { actions = { outside = "start-cancel=" .. s.dir } }, startPanel(st, s.dir, other == "start=" .. s.dir)))
	end
	if state.setups[s.dir] then
		table.insert(body, tern.ui.col(setupNotes(state.setups[s.dir], s.dir)))
	end
	return body
end

-- The Overview's Projects page: one card per project (towerView's sections' card) in their order, which a drag moves.
-- Its head: the name and path, then at its end the needs-you badge, its state's badge (where the card's status chip
-- doesn't say it), its buttons but its loop controls (projectButtons: Start, Retry, Set up, Cancel start, Add; primary
-- only while its card is selected) and its "…" menu (card.menu: the loop controls, Open, Remove; the card's right-click
-- offers the same); toned error while its main fails; folded while nothing runs, and any card folds. Its body: a summary
-- row (the slot meter as blocks, main, queue, the check median beside a sparkline of its last runs; its facts as its
-- hovercard) whose click opens the project's page, its running sessions as agent rows (a click opens the project's page
-- with that row selected, a double-click shows its tab, a right-click offers its menu), then projectNotes. ↑/↓ select a
-- card (drawn selected), ↵ opens it.
local function cardMenu(c: any): { any }
	local items = {}
	for _, m in c.menu do
		local item = if type(m) == "table" then table.clone(m) else m
		if type(item) == "table" and item.id and not item.icon then
			item.icon = LOOP_ICONS[item.id]
		end
		table.insert(items, item)
	end
	return items
end
local function projectCard(state: any, s: any, rows: { [string]: any }): any
	local c, picked = s.card, s.row.id == state.sel
	local other = primary(state)
	local head = {}
	if c.needs then
		table.insert(head, tern.ui.node("badge", { key = "needs", text = c.needs, tone = "warning" }))
	end
	if c.badge then
		table.insert(head, tern.ui.node("badge", { key = "state", text = c.badge.text, tone = c.badge.tone }))
	end
	for _, b in projectButtons(state, s, if picked then other else "card", true) do
		table.insert(head, b)
	end
	table.insert(head, tern.ui.node("menu", { key = "loop-menu " .. s.dir, size = "sm", trigger = "quiet", align = "end", title = s.name .. " actions", items = cardMenu(c) }))
	local body = { tern.ui.node("row", { key = "end", gap = "sm", align = "center" }, head) }
	if c.main then
		local summary = {}
		if c.meter then
			local m = c.meter
			table.insert(summary, tern.ui.node("meter", { key = "slots", style = "blocks", size = "sm", steps = if m.slots >= 1 and m.slots <= 20 then m.slots else nil,
				value = if m.slots > 0 then math.min(1, m.busy / m.slots) else 0, label = m.text, grow = 0 }))
		end
		table.insert(summary, tern.ui.text({ tern.ui.span("main ", "muted"), tern.ui.span(c.main.text, c.main.tone) }))
		if c.queue then
			table.insert(summary, tern.ui.text({ tern.ui.span("queue ", "muted"), tern.ui.span(tostring(c.queue), "mono") }))
		end
		if c.check then
			table.insert(summary, tern.ui.text({ tern.ui.span("check ", "muted"), tern.ui.span(c.check.text, c.check.tone) }))
			if #c.check.series > 0 then
				local series = {}
				for i, ms in c.check.series do
					series[i] = { value = ms, label = tostring(i) }
				end
				table.insert(summary, tern.ui.node("chart", { key = "check-times", kind = "spark", series = series, token = c.check.tone }))
			end
		end
		table.insert(body, tern.ui.node("row", { key = "summary", gap = "md", align = "center", title = "Open " .. s.name,
			hovercard = if #s.facts > 0 then tern.ui.kv(s.facts) else nil, actions = { click = "open=" .. s.dir } }, summary))
	end
	local agents = {}
	for _, id in c.sessions do
		if rows[id] then
			table.insert(agents, sessionRow(state, rows[id], "go-row=" .. id, true))
		end
	end
	if #agents > 0 then
		table.insert(body, tern.ui.node("col", { key = "agents", gap = "xs" }, agents))
	end
	if s.live and state.slotsOpen[s.dir] then
		table.insert(body, tern.ui.col(livePanel(state, s)))
	end
	-- what its buttons left to show (Start's panel, a failed control, Set up's notes) unfolds a folded card: else Start
	-- on a stopped project's card opened its panel out of sight
	local notes = projectNotes(state, s, other)
	for _, n in notes do
		table.insert(body, n)
	end
	return tern.ui.node("card", { key = s.row.id, head = { tern.ui.span(s.name, "strong") }, meta = { tern.ui.span(s.path, "path") }, ["end"] = `{CARDS}.{s.row.id}.end`,
		status = c.status, tone = c.tone, collapsible = true, collapsed = c.collapsed and #notes == 0, selected = picked,
		actions = { menu = cardMenu(c) } }, body)
end
local function projectsView(state: any): any
	local rows = {}
	for _, r in state.data.rows do
		rows[r.id] = r
	end
	local cards = {}
	for _, x in state.data.sections do
		table.insert(cards, projectCard(state, x, rows))
	end
	return tern.ui.node("col", { key = "projects", grow = 1 }, {
		tern.ui.node("scroll", { key = "list", grow = 1, basis = 0 }, { tern.ui.node("col", { key = "cards", gap = "sm", drag = "reorder" }, cards) }),
	})
end

-- The tabs strip: the scope's views with their counts (towerView's views).
local function nav(state: any): any
	local items = {}
	for _, v in viewsOf(state) do
		table.insert(items, { id = v.id, label = { tern.ui.span(v.label .. " "), tern.ui.span(tostring(v.count), "muted") } })
	end
	return tern.ui.node("tabs", { key = "nav", active = state.view, items = items })
end

-- The filter field (`/`, in Project mode) of the Feed and of Issues, always in its view's head row (feedView,
-- issuesView): the block's input node "filter", nil in another view; its caret is UTF-16 like the drafts'.
local function filterField(state: any): string?
	return if state.view == "feed" or state.view == "issues" then `{PAGE}.{state.view}.head.filter` else nil
end
local LEVEL = PAGE .. ".feed.head.level"
Issues.HEAD = PAGE .. ".issues.head"

-- Puts text over UTF-16 range from..to of the filter, the caret after it (or at caret); newlines become spaces. A change
-- shows the matches from their first page, dropping a selection they don't hold.
local function filterEdit(state: any, from: number, to: number, text: string, caret: number?)
	local f = state.filter
	local before, clean = f.text, (string.gsub(text, "[\r\n]+", " "))
	splice(f, f.carets, "text", from, to, clean, if clean == text then caret else nil)
	if f.text ~= before then
		state.pages[state.view] = 1
		dropHidden(state)
	end
end

-- Keys for the filter: `/` in the Feed or Issues (Project mode) opens it; while it is open Esc clears it and closes the
-- field, ←/→, Home and End move its caret and typing, paste and ⌫ edit it there. Nil for a key it doesn't take (↑/↓, ↵
-- and the like go on to the rows).
local function filterKey(state: any, key: Key, cx: BlockCx): boolean?
	local f = state.filter
	if not f then
		local field = filterField(state)
		if key.text == "/" and not (key.meta or key.ctrl) and state.data and state.scope ~= "all" and field then
			state.filter = { text = "", carets = {} }
			cx:render()
			cx:frame({ { "focus", field } })
			return true
		end
		return nil
	end
	local s = f.text
	local c = f.carets.text or u16(s)
	if key.name == "escape" then
		state.filter = nil
		state.pages[state.view] = 1
		dropHidden(state)
	elseif key.name == "left" or key.name == "right" then
		f.carets.text = step16(s, c, if key.name == "left" then -1 else 1)
	elseif key.name == "home" or key.name == "end" then
		f.carets.text = if key.name == "home" then 0 else u16(s)
	elseif key.name == "backspace" then
		filterEdit(state, step16(s, c, -1), c, "")
	elseif key.text and not ((key.meta or key.ctrl) and key.name ~= "paste") then
		filterEdit(state, c, c, key.text)
	else
		return nil
	end
	return true
end

-- The rail's entries (towerView's rail), or before the first answer Overview and Needs you alone.
local BARE_RAIL = { { id = "overview", label = "Overview", icon = "home" }, { id = "needs", label = "Needs you", icon = "inbox" } }
local function railEntries(state: any): { any }
	return if state.data and state.data.rail then state.data.rail else BARE_RAIL
end

-- The rail, the frame's left pane: Overview and Needs you (its count), then under a Projects rule each project with its
-- busy/slots · state, its needs-you count and its tone, the entry shown selected; Add project at its bottom. A click
-- shows that entry's page and gives the rail the keys (↑↓ walk it); its role says so while it holds them (styles.css).
local function railNode(state: any): any
	local places, projects = {}, {}
	for i, e in railEntries(state) do
		table.insert(if i <= 2 then places else projects, tern.ui.node("item", { key = e.id, label = e.label, detail = e.detail, value = e.value, icon = e.icon, tone = e.tone }))
	end
	local at = here(state)
	local place = at == "overview" or at == "needs"
	return tern.ui.node("col", { key = "rail", gap = "sm", role = if state.railFocus then "roundhouse.rail-focused" else "roundhouse.rail" }, {
		tern.ui.node("list", { key = "places", selected = if place then `{PLACES}.{at}` else nil }, places),
		keyed(tern.ui.rule("Projects"), "rule"),
		tern.ui.node("list", { key = "projects", selected = if place then nil else `{PROJECT_LIST}.{at}` }, projects),
		tern.ui.node("spacer", { key = "fill", grow = 1 }),
		tern.ui.button("Add project", { key = "add-project", icon = "plus", variant = "quiet", busy = state.adding, actions = { click = "add-project" } }),
		tern.ui.button("Settings", { key = "settings", icon = "gear", variant = "quiet", actions = { click = "settings" } }),
	})
end

-- The narrow block's dropdown at its top, in the rail's place: the same entries, the projects under their group, each
-- with its busy/slots · state and needs-you count; choosing one shows its page (a `change`).
local function jumpNode(state: any): any
	local options = {}
	for i, e in railEntries(state) do
		local detail = {}
		if e.detail and e.detail ~= "" then
			table.insert(detail, e.detail)
		end
		if e.value and e.value ~= "" then
			table.insert(detail, `{e.value} need you`)
		end
		table.insert(options, { value = e.id, label = e.label, icon = e.icon, detail = if #detail > 0 then table.concat(detail, " · ") else nil, group = if i > 2 then "Projects" else nil })
	end
	table.insert(options, { value = "settings", label = "Settings", icon = "gear" })
	return tern.ui.node("select", { key = "jump", value = here(state), options = options, role = if state.railFocus then "roundhouse.rail-focused" else "roundhouse.rail" })
end

-- ── the settings page ──────────────────────────────────────────────────────────────────────────
-- Settings (the rail's entry, the dropdown's, window.luau's Roundhouse: Settings) draws a Tern `prefs` page in the
-- block's layer, where Tern draws it as a modal window over the block (as its own Settings): the rail, the page and
-- the bar stay drawn, dimmed, behind it and keep following the polls. (Inside an `overlay` node the installed Tern
-- draws prefs as an empty 32 px strip, so it goes in the layer itself.)
-- Its pages: Global (the user config), then a page per listed project. What it shows is settingsView's
-- (src/settings.js), from `roundhouse config view <dirs>`, read again after every write. A row's id is
-- `<key>@<page>` (a page is "global" or a project's dir). A change runs `roundhouse config set --<scope> --text <key>
-- <value>`, Reset and a choice's Not set `unset`, in that project's repo (Global's in HOME); a refusal shows as the row's
-- warning and the row keeps the file's value. A page with no route shows the route's three leaves as `draft` rows,
-- whose text stays in st.drafts until Turn on routing writes them as one `route` (disabled, naming what's empty, until
-- all three hold something); Turn off routing unsets the route, or sets it null where the row's `off` says so.
-- A project's Name row (`name@<dir>`) is no config key: its change renames the project in kv (Names.rename; Reset or
-- an empty one goes back to the folder's name), and the read after it hands `config view` the names (--names).
-- A project's Tasks (settingsView's task rows): Add task, once the New task draft holds a name, runs `config set
-- --project --new tasks.<name> <row.add>` and then edits the new task's command; a choice with `swaps` writes the whole
-- task (`config set --project <row.key> <swaps[value]>`, one write; nothing for an option without one), then edits
-- `then[value]`; Run now runs `roundhouse task run <name>` in the project (as Sync now runs sync: one at a time per row,
-- reading Running… and disabled until it answers, the rows read again then, a failure toasted); Remove shows its
-- `confirm` row until a second press unsets `row.key` (Esc, or another page, keeps the task).
-- A text row edits in the key handler (editing.draft at editing.cursor; ↵ commits, Esc
-- cancels); with no row editing, typing goes to the search, which keeps the rows whose label or hint holds it, across
-- pages. Close and a press on the backdrop (both its plain `close`; an edit or open menu closes first) and Esc with no
-- edit or search close it, leaving the page behind as it was. While it is open it is the layer's only node (the
-- session sheet, Add project and a confirm stay in state for after) and every event not its own is dropped, so
-- nothing behind reacts.
local SETTINGS = "layer.prefs"
local HOME = tern.getenv("HOME") or "/"

local function readSettings(state: any, cx: BlockCx)
	local args = { "config", "view" }
	local names = Names.arg()
	if names then
		table.insert(args, "--names")
		table.insert(args, names)
	end
	for _, dir in listed() do
		table.insert(args, dir)
	end
	roundhouse(args, HOME, 30000, function(r)
		local st = state.settings
		if not (blocks[cx] and st) then
			return
		end
		local ok, v = pcall(tern.json.decode, r.stdout or "")
		if r.status == 0 and ok and type(v) == "table" then
			st.view, st.error = v, nil
		else
			st.error = failureText(r, "roundhouse config view", 30000)
		end
		cx:render()
	end)
end

local function openSettings(state: any, cx: BlockCx)
	if not state.settings then
		state.settings = { page = "global", query = "", warn = {}, drafts = {}, taskRuns = {} }
	end
	readSettings(state, cx)
	cx:render()
end

-- The row with id `id` as settingsView drew it, else nil.
local function settingsRow(st: any, id: string): any
	for _, s in (if st.view then st.view.sections else {}) do
		for _, r in s.rows do
			if r.id == id then
				return r
			end
		end
	end
	return nil
end

-- Runs row id's change: value as its text, or nil for Reset (unset); a draft row keeps it instead. args, when given,
-- is the `roundhouse config` command to run in value's place. It runs on the row's page scope, in its repo (Global's in
-- HOME); then the rows read again, a refusal on the row; done runs after a success.
local function settingsSet(state: any, cx: BlockCx, id: string, value: string?, args: { string }?, done: (() -> ())?)
	local key, page = string.match(id, "^([^@]+)@(.+)$")
	local r = settingsRow(state.settings, id)
	if not (key and page) then
		return
	elseif key == "name" then
		Names.rename(cx, page :: string, if value then trim(value) else "")
		readSettings(state, cx)
		return
	elseif not args and r and r.draft then
		state.settings.drafts[id] = if value and trim(value) ~= "" then value else nil
		return
	end
	local argv = args or (if value == nil then { "config", "unset", key :: string } else { "config", "set", "--text", key :: string, value })
	table.insert(argv, 3, if page == "global" then "--user" else "--project")
	roundhouse(argv, if page == "global" then HOME else page :: string, 30000, function(res)
		local st = state.settings
		if not (blocks[cx] and st) then
			return
		end
		st.warn[id] = if res.status == 0 then nil else failureText(res, "roundhouse config", 30000)
		if res.status == 0 and done then
			done()
		end
		readSettings(state, cx)
		cx:render()
	end)
end

-- The prefs node: the page's sections, or with a search every page's rows whose label or hint holds it.
local function settingsNode(state: any): any
	local st = state.settings
	local v = st.view or { pages = { { id = "global", label = "Global", icon = "globe" } }, leads = {}, sections = {} }
	local q = string.lower(trim(st.query))
	local sections = {}
	for _, s in v.sections do
		local rows = {}
		for _, r in s.rows do
			if (q == "" and s.page == st.page) or (q ~= "" and string.find(string.lower(`{r.label} {r.hint or ""}`), q, 1, true)) then
				local row = table.clone(r)
				row.warning = st.warn[r.id]
				if st.confirm == r.id and r.confirm then
					row.label, row.hint = r.confirm.label, r.confirm.hint
					row.control = table.clone(r.control)
					row.control.label = r.confirm.button
				elseif st.taskRuns[r.id] then
					row.control = table.clone(r.control)
					row.control.label = "Running…"
					row.disabled = "Running…"
				end
				if r.draft then
					row.control = table.clone(r.control)
					row.control.value = st.drafts[r.id] or ""
				elseif r.needs then
					-- Turn on routing: disabled, naming its empty drafts
					local missing = {}
					for _, need in r.needs do
						if not st.drafts[need] then
							local n = settingsRow(st, need)
							table.insert(missing, if n then n.label else need)
						end
					end
					row.disabled = if #missing > 0 then `Fill in {table.concat(missing, ", ")} first.` else nil
				end
				table.insert(rows, row)
			end
		end
		if #rows > 0 then
			table.insert(sections, { id = s.id, title = s.title, page = s.page, rows = rows })
		end
	end
	local lead = if st.error then st.error elseif st.view then v.leads[st.page] else "Reading the settings…"
	return tern.ui.node("prefs", { key = "prefs", title = "Roundhouse", pages = v.pages, page = st.page, lead = lead, sections = sections,
		query = st.query, cursor = if st.editing then nil else u16(st.query), editing = st.editing })
end

local function settingsEvent(state: any, ev: UiEvent, cx: BlockCx)
	local st = state.settings
	if ev.id ~= SETTINGS then
		return -- the page behind: it takes nothing while the settings show
	end
	if ev.ev == "action" and ev.act == "close" and ev.value == nil then
		-- Close, or a press on the backdrop (Tern sends the same): an edit or an open menu closes first
		if st.editing then
			st.editing = nil
		else
			state.settings = nil
		end
	elseif ev.ev == "action" and ev.act == "close" then
		st.editing = nil -- an open menu's button again, or a click outside it
	elseif ev.ev == "action" and ev.act == "page" and type(ev.value) == "string" then
		st.page, st.query, st.editing, st.confirm = ev.value, "", nil, nil
	elseif ev.ev == "action" and ev.act == "restart" and type(ev.value) == "string" then
		press(state, cx, string.match(ev.value, "@(.+)$") or "", "restart")
	elseif ev.ev == "action" and ev.act == "restart-all" then
		allAction(state, cx, "restart")
	elseif ev.ev == "action" and (ev.act == "route-on" or ev.act == "route-off") and type(ev.value) == "string" then
		local r, page = settingsRow(st, ev.value), string.match(ev.value, "@(.+)$")
		if r and ev.act == "route-off" then
			settingsSet(state, cx, ev.value, nil, if r.off == "null" then { "config", "set", "route", "null" } else { "config", "unset", "route" })
		elseif r and r.needs then
			-- Turn on routing, once every draft it needs holds something (Tern sends nothing for it while disabled):
			-- the page's three drafts as one route, in the order a person reads it
			for _, need in r.needs do
				if not st.drafts[need] then
					return
				end
			end
			local function at(key: string): string
				return tern.json.encode(trim(st.drafts[`{key}@{page}`]))
			end
			local json = `\{"tiers":\{"light":{at("route.tiers.light")},"standard":{at("route.tiers.standard")},"heavy":{at("route.tiers.heavy")}}}`
			settingsSet(state, cx, ev.value, nil, { "config", "set", "route", json }, function()
				for _, need in r.needs do
					st.drafts[need] = nil
				end
			end)
		end
	elseif ev.ev == "action" and ev.act == "task-add" and type(ev.value) == "string" then
		-- Add task, once its name draft holds something: the task its row writes, then its command edits
		local r, page = settingsRow(st, ev.value), string.match(ev.value, "@(.+)$")
		local name = r and r.needs and st.drafts[r.needs[1]]
		if r and name then
			name = trim(name)
			settingsSet(state, cx, ev.value, nil, { "config", "set", "--new", `tasks.{name}`, r.add }, function()
				st.drafts[r.needs[1]] = nil
				st.editing = { row = `tasks.{name}.{r["then"]}@{page}`, draft = "", cursor = 0 }
			end)
		end
	elseif ev.ev == "action" and ev.act == "task-remove" and type(ev.value) == "string" then
		local r = settingsRow(st, ev.value)
		if r and st.confirm ~= ev.value then
			st.confirm = ev.value
		elseif r then
			st.confirm = nil
			settingsSet(state, cx, ev.value, nil, { "config", "unset", r.key })
		end
	elseif ev.ev == "action" and ev.act == "task-run" and type(ev.value) == "string" then
		local r, page, id = settingsRow(st, ev.value), string.match(ev.value, "@(.+)$"), ev.value
		if r and page and not r.disabled and not st.taskRuns[id] then
			local function settle()
				st.taskRuns[id] = nil
				if blocks[cx] and state.settings == st then
					readSettings(state, cx)
					cx:render()
				end
			end
			st.taskRuns[id] = true
			local ok, err = pcall(roundhouse, { "task", "run", r.task }, page, r.wait, function(res: any)
				if res.status ~= 0 and blocks[cx] then
					cx:toast("error", `Task {r.task} failed`, failureText(res, "roundhouse task run", r.wait))
				end
				settle()
			end)
			if not ok then
				cx:toast("error", `Task {r.task} failed`, tostring(err))
				settle()
			end
		end
	elseif ev.ev == "activate" and type(ev.item) == "string" then
		-- a text field: its draft, the caret at its end; a popup choice: its menu
		local r = settingsRow(st, ev.item)
		if r and r.control.k == "text" then
			local v = if r.draft then st.drafts[ev.item] or "" else r.control.value
			st.editing = { row = ev.item, draft = v, cursor = u16(v) }
		elseif r then
			st.editing = { row = ev.item }
		end
	elseif ev.ev == "change" and type(ev.item) == "string" then
		st.editing = nil
		local r = settingsRow(st, ev.item)
		if r and r.swaps then
			-- a task's Trigger or Action: the whole task in one write, then the row it names edits
			local json = r.swaps[tostring(ev.value)]
			local after = r["then"] and r["then"][tostring(ev.value)]
			if json then
				settingsSet(state, cx, ev.item, nil, { "config", "set", r.key, json }, function()
					if after then
						st.editing = { row = after, draft = "", cursor = 0 }
					end
				end)
			end
		else
			-- Reset sends null; a choice's Not set "", which unsets too (the loop reads its default)
			settingsSet(state, cx, ev.item, if ev.value == nil or ev.value == "" then nil else tostring(ev.value))
		end
	else
		return
	end
	cx:render()
end

-- Keys while the settings page shows: a text row's draft while one edits, else the search; Esc cancels the edit,
-- then clears the search, then closes the page.
local function settingsKey(state: any, key: Key, cx: BlockCx): boolean
	local st = state.settings
	local e = st.editing
	if key.name == "escape" then
		if e then
			st.editing = nil
		elseif st.confirm then
			st.confirm = nil
		elseif st.query ~= "" then
			st.query = ""
		else
			state.settings = nil
		end
		return true
	end
	if e and e.draft == nil then
		return false -- an open menu: its clicks choose
	end
	local texts = { d = if e then e.draft else st.query }
	local carets = { d = if e then e.cursor else u16(st.query) }
	local c = carets.d
	if e and key.name == "enter" then
		st.editing = nil
		-- an unset field left empty stays unset (its placeholder is what applies), rather than writing a blank
		local r = settingsRow(st, e.row)
		if (r and r.draft) or not (e.draft == "" and r and not r.changed) then
			settingsSet(state, cx, e.row, e.draft)
		end
		return true
	elseif e and (key.name == "left" or key.name == "right") then
		carets.d = step16(texts.d, c, if key.name == "left" then -1 else 1)
	elseif e and (key.name == "home" or key.name == "end") then
		carets.d = if key.name == "home" then 0 else u16(texts.d)
	elseif key.name == "backspace" then
		splice(texts, carets, "d", step16(texts.d, c, -1), c, "")
	elseif key.text and not ((key.meta or key.ctrl) and key.name ~= "paste") then
		splice(texts, carets, "d", c, c, key.text)
	else
		return false
	end
	if e then
		e.draft, e.cursor = texts.d, carets.d
	else
		st.query = texts.d
	end
	return true
end

tern.block.define("loops", {
	font = "sans",
	features = { "edit" },
	init = function(cx, args, saved)
		-- the watcher's latest answer until the next
		local state = { scope = "all", view = "projects", inbox = "all", picked = {}, pages = {}, hidden = {}, drafts = {}, cursors = {}, picks = {}, sending = {}, failed = {}, running = {}, ctlFailed = {}, setups = {}, starts = {}, liveSlots = {}, slotsOpen = {}, syncing = {}, issueUi = {}, issueDetail = {}, labelNames = {}, adding = false, data = latest.data, error = latest.error }
		-- after a reload or a Tern restart: the drafts, their cursors, the mode, its view and its selection (save below)
		if type(saved) == "table" then
			local cursors = if type(saved.cursors) == "table" then saved.cursors else {}
			for key, d in (if type(saved.drafts) == "table" then saved.drafts else {}) do
				if type(key) == "string" and type(d) == "string" then
					state.drafts[key] = d
					-- a cursor past its draft's end (or not a number) is dropped: the caret goes to the end
					local c = cursors[key]
					if type(c) == "number" and c >= 0 and c <= u16(d) then
						state.cursors[key] = c
					end
				end
			end
			state.scope = if type(saved.scope) == "string" then saved.scope else "all"
			state.view = if type(saved.view) == "string" then saved.view else "projects"
			state.sel = if type(saved.sel) == "string" then saved.sel else nil
			state.restoring = true
			restored(state)
		end
		settle(state)
		blocks[cx] = state
		pollNow() -- fresh data at once, not up to BACKSTOP_MS later
		-- window.luau's Add project… opens the block with args { "add" }. Not on a reload (saved): it was asked once.
		if not saved and type(args) == "table" and table.find(args, "add") then
			tern.timer(0, function()
				if blocks[cx] then
					addProject(state, cx)
				end
			end)
		end
		-- window.luau's Roundhouse: Settings opens it with { "settings" }
		if not saved and type(args) == "table" and table.find(args, "settings") then
			tern.timer(0, function()
				if blocks[cx] then
					openSettings(state, cx)
				end
			end)
		end
		-- its Restart all, Stop all and Start all open it, when no block is open in that session, with { "all", act }:
		-- acted on once the first answer is in (publish)
		if not saved and type(args) == "table" and args[1] == "all" and type(args[2]) == "string" then
			state.pendingAll = args[2]
		end
		-- a project argument, { "project", path } (window.luau's Open project, with the focused pane's working directory;
		-- or a project's dir): it opens in that project's Project mode once an answer is in (publish; pollNow above asks for one)
		if not saved and type(args) == "table" and args[1] == "project" and type(args[2]) == "string" then
			state.pendingProject = args[2]
		end
		return state
	end,
	-- What init rebuilds the block from. A draft being sent isn't kept: it may go out before the reload ends,
	-- and one sent already is gone from drafts. Sending, failures and hidden rows start afresh.
	save = function(state)
		local drafts, cursors = {}, {}
		for key, d in state.drafts do
			if d ~= "" and not state.sending[key] then
				drafts[key], cursors[key] = d, state.cursors[key]
			end
		end
		return { drafts = drafts, cursors = cursors, scope = state.scope, view = state.view, sel = state.sel }
	end,
	title = function(state)
		return if state.data then state.data.title else "Roundhouse"
	end,
	view = function(state, cx)
		local data = state.data
		state.cols = cx.cols -- the rail gives way to its dropdown in a narrow block
		local overview = state.scope == "all"
		local proj = if overview then nil else section(state, state.scope)
		-- the Overview's Needs you page: its head is the inbox's (its count and the filter), with no stats strip
		local inboxPage = overview and state.view == "needs" and data ~= nil and #data.sections > 0
		local headEnd = {}
		if proj then
			-- a project's page: its own buttons (its Overview card's), the head's size, as the Overview's; Sync now first while
			-- it has a source (towerView's sync; Syncing…, disabled, while roundhouse sync runs)
			if proj.sync then
				local busy = state.syncing[proj.dir] == true
				table.insert(headEnd, tern.ui.button(if busy then "Syncing…" else "Sync now", { key = "sync", icon = "repeat", size = "md", disabled = busy, busy = busy, actions = { click = "sync=" .. proj.dir } }))
			end
			for _, b in projectButtons(state, proj, primary(state), nil, "md") do
				table.insert(headEnd, b)
			end
		elseif inboxPage then
			table.insert(headEnd, inboxFilter(state))
		else
			-- Restart all as a split button whose menu holds Start all and Stop all (towerView's all) while a project is
			-- listed, each disabled while it applies to none; all default: the head stays quiet, and Stop all's modal
			-- (error-toned) is where it asks
			if data and data.all and #data.sections > 0 then
				local r = data.all.restart
				local items = {}
				for _, a in { data.all.start, data.all.stop } do
					table.insert(items, { id = if a.act == "stop" then "stop-all" else a.act, label = a.label, icon = if a.act == "stop" then "stop" else "play", disabled = if #a.dirs == 0 then a.none else nil })
				end
				table.insert(headEnd, tern.ui.node("buttons", { key = "all", variant = "split" }, {
					tern.ui.button(r.label, { key = "all-restart", icon = "repeat", disabled = if #r.dirs == 0 then r.none else nil, actions = { click = "all=restart" } }),
					tern.ui.node("menu", { key = "more", icon = "chev", align = "end", title = "Start all, Stop all", items = items }),
				}))
			end
			table.insert(headEnd, tern.ui.button("Add project", { key = "add-project", icon = "plus", size = "md", busy = state.adding, actions = { click = "add-project" } }))
		end
		-- freshness is towerView's (head.updated); the status bar says it on every page, so the head says it only while
		-- it's stale (amber). A poll whose projection also failed keeps the old data with its error card, and its old
		-- freshness isn't drawn
		local updated, tone = "", "muted"
		if data and data.head.stale then
			updated, tone = " · " .. data.head.updated, "warning"
		end
		-- the page from the top: the head (pageHead), the stats strip and the tabs directly on it, never in a card,
		-- then the active view (only it is drawn)
		local head
		if proj then
			-- a project's page: its name and its state's badge (towerView's page), the tile toned as that state; under them
			-- its path (cut in the middle, keeping the checkout's own name), its source's last sync (muted, or its error)
			-- and freshness while stale
			local badge = proj.page and proj.page.badge
			head = pageHead("head", "repeat", badge and badge.tone, proj.name, badge and tern.ui.node("badge", { key = "state", text = badge.text, tone = badge.tone }),
				{ tern.ui.span(proj.path, "path muted"), tern.ui.span(if proj.sync then " · " else "", "muted"), tern.ui.span(if proj.sync then proj.sync.text else "", if proj.sync then proj.sync.tone else "muted"), tern.ui.span(updated, tone) }, headEnd)
		elseif inboxPage then
			head = pageHead("head", "inbox", "warning", "Needs you", nil, { tern.ui.span(data.inbox.all.meta, "muted"), tern.ui.span(updated, tone) }, headEnd)
		else
			-- the Overview: what's listed and running, then how many things need you (amber, while any do)
			local sub = { tern.ui.span(if data then data.head.meta else "Reading the loops…", "muted") }
			for _, e in (if data and data.rail then data.rail else {}) do
				local n = tostring(e.value or "")
				if e.id == "needs" and n ~= "" and n ~= "0" then
					table.insert(sub, tern.ui.span(" · ", "muted"))
					table.insert(sub, tern.ui.span(`{n} need{if n == "1" then "s" else ""} you`, "warning"))
				end
			end
			table.insert(sub, tern.ui.span(updated, tone))
			head = pageHead("head", "home", "accent", "Overview", nil, sub, headEnd)
		end
		local nodes = { head }
		-- the update notice, the Overview's: the loops running older code than this install, and Restart for exactly those.
		-- A callout (styles.css's rh-callout), not a card, so it doesn't read as one more project: a tinted strip with its
		-- tile, what's ready over the loops it names, and its button centred at the end
		local update = overview and data and data.all and data.all.update
		if update then
			table.insert(nodes, tern.ui.el("div", { key = "update", class = "rh-callout", tone = "warning" }, {
				tern.ui.el("div", { key = "tile", class = "rh-tile", tone = "warning" }, { tern.ui.node("icon", { key = "icon", name = "sparkle" }) }),
				tern.ui.node("col", { key = "text", gap = "xs", grow = 1, shrink = 1, min = { w = "0ch" } }, {
					tern.ui.text(tern.ui.span(update.text, "strong")),
					tern.ui.node("text", { key = "sub", spans = { tern.ui.span(update.sub, "muted") }, truncate = "end" }),
				}),
				tern.ui.button(update.label, { key = "restart", icon = "repeat", actions = { click = "all=update" } }),
			}))
		end
		-- a project's page: what its buttons leave to show (a failed control, its errors, its Start panel, Set up's notes)
		local notes = if proj then projectNotes(state, proj, primary(state)) else {}
		if #notes > 0 then
			table.insert(nodes, tern.ui.card({ tern.ui.span(proj.name, "strong") }, notes, { key = "project" }))
		end
		-- the last all-action's failures, each naming its project, until the next one or Dismiss
		local failed = {}
		for dir, why in (if state.all then state.all.failed else {}) do
			local s = section(state, dir)
			table.insert(failed, tern.ui.text({ tern.ui.span((if s then s.name else dir) .. ": ", "strong"), tern.ui.span(why, "error") }))
		end
		if #failed > 0 then
			table.insert(failed, 1, tern.ui.node("row", { key = "end", gap = "sm" }, { tern.ui.button("Dismiss", { key = "dismiss", size = "sm", variant = "quiet", actions = { click = "all-dismiss" } }) }))
			table.insert(nodes, tern.ui.card({ tern.ui.span(`{state.all.label}: {#failed - 1} project{if #failed == 2 then "" else "s"} failed`) }, failed, { key = "all-failed", tone = "error", ["end"] = PAGE .. ".all-failed.end" }))
		end
		-- the stats strip: the Overview's across the projects, a project's own (towerView's page)
		local stats = if inboxPage then nil elseif overview then data and data.stats else proj and proj.page and proj.page.stats
		if stats then
			table.insert(nodes, tern.ui.node("stats", { key = "stats", items = stats }))
		end
		local any = data ~= nil and #data.sections > 0
		-- a project's tabs; the Overview's two pages are the rail's entries
		if any and not overview then
			table.insert(nodes, nav(state))
		end
		-- the four states: a failed poll with nothing to draw is an error card in the view's place (with data, it
		-- sits above the view drawn stale); before the first answer a skeleton; no project listed, an empty state
		if state.error then
			local key = if any then "error" else state.view
			table.insert(nodes, tern.ui.card({ tern.ui.span("Can't read the loops") }, {
				tern.ui.button("Retry", { key = "end", keys = { "r" }, actions = { click = "retry" } }),
				tern.ui.code(state.error),
			}, { key = key, tone = "error", ["end"] = `{PAGE}.{key}.end` }))
		end
		if any then
			local asking = answering(state)
			table.insert(nodes, if state.view == "projects" then projectsView(state)
				elseif state.view == "needs" then inboxView(state)
				elseif state.view == "feed" then feedView(state)
				elseif state.view == "issues" then issuesView(state)
				elseif state.view == "board" then Issues.boardView(state)
				else sessionsView(state, asking))
		elseif not data and not state.error then
			table.insert(nodes, tern.ui.node("skeleton", { key = state.view, shape = "rows", rows = 6 }))
		elseif not state.error then
			table.insert(nodes, tern.ui.node("empty", {
				key = state.view,
				icon = "inbox",
				title = "No projects yet",
				text = "Add project lists this machine's kata checkouts. Start then runs a project's loop here, with no terminal pane.",
			}, {
				tern.ui.button("Add project", { key = "add", variant = "primary", icon = "plus", busy = state.adding, actions = { click = "add-project" } }),
			}))
		end
		-- the selected issue's sheet (Issues.sheet; its detail read first, Issues.load): docked at the right in the layer,
		-- or in a block too narrow for list and sheet side by side, in the page's place under a Back control (Esc too)
		Issues.load(state, cx)
		local issueBody, issueFoot = Issues.sheet(state)
		local wide = (state.cols or RAIL_COLS) >= RAIL_COLS
		if issueBody and not wide then
			local picked = Issues.picked(state)
			nodes = { tern.ui.node("col", { key = "issue", gap = "sm" }, {
				tern.ui.node("row", { key = "back", gap = "sm", align = "center" }, {
					tern.ui.button("Back", { key = "back", variant = "quiet", keys = { "esc" }, actions = { click = "sheet-close" } }),
					tern.ui.text({ tern.ui.span("Issue  ", "muted"), tern.ui.span(picked.issue, "code") }),
				}),
				tern.ui.node("col", { key = "pane" }, { tern.ui.node("scroll", { key = "list" }, issueBody) }),
				issueFoot,
			}) }
		end
		-- the frame: the rail beside the page, resizable; a block too narrow for both shows the page alone (a split of one
		-- pane, so the page's ids stay the same) under the dropdown
		local page = tern.ui.node("col", { key = "page", grow = 1, gap = "md" }, nodes)
		local frame = if wide
			then tern.ui.node("split", { key = "frame", grow = 1, sizes = { 0.2, 0.8 }, min = { "22ch", "60ch" } }, { railNode(state), page })
			else tern.ui.node("split", { key = "frame", grow = 1 }, { page })
		local mainNodes = if wide then { frame } else { jumpNode(state), frame }
		-- the answer window.luau reads by its id, main.ask: a child of main itself, whatever the frame holds
		if state.ask then
			table.insert(mainNodes, tern.ui.node("text", { key = "ask", text = state.ask, hidden = true }))
		end
		local main = tern.ui.col(mainNodes)
		-- the layer: the selected session's sheet, under an open Add project or Set up overlay, under an open confirmation;
		-- while the settings show, only their prefs node (Tern's modal Settings window; it narrows its nav to an icon strip
		-- in a narrow block). Nothing in the settings asks a confirm (Restart all doesn't).
		local overlays = {}
		if state.settings then
			table.insert(overlays, settingsNode(state))
		else
			local sheet = sessionSheet(state, answering(state))
			if sheet then
				table.insert(overlays, sheet)
			elseif issueBody and wide then
				local picked = Issues.picked(state)
				table.insert(issueBody, 1, tern.ui.button("", { key = "close", icon = "x", size = "sm", variant = "quiet", title = "Close", keys = { "esc" }, actions = { click = "sheet-close" } }))
				table.insert(issueBody, issueFoot)
				table.insert(overlays, tern.ui.node("overlay", { key = "sheet", side = "right", size = "md", head = { tern.ui.span("Issue  ", "muted"), tern.ui.span(picked.issue, "code") }, ["end"] = "layer.sheet.close", foot = "layer.sheet.foot" }, issueBody))
			end
			if state.dialog then
				table.insert(overlays, dialogOverlay(state.dialog))
			end
			local confirm = confirmOverlay(state)
			if confirm then
				table.insert(overlays, confirm)
			end
		end
		local layer = if #overlays > 0 then tern.ui.col(overlays) else nil
		-- the issue sheet's comment and Add label fields (it holds one at most), whose ids the events name
		state.cfield = keyedId(main, "main", "issue-comment") or (layer and keyedId(layer, "layer", "issue-comment"))
		state.lfield = keyedId(main, "main", "issue-label") or (layer and keyedId(layer, "layer", "issue-label"))
		-- the Board keeps the selected card's column in view (it scrolls sideways): revealed once per card and column, so
		-- a card a poll moves to another column is brought into view there too. The Issues list does the same for the
		-- selected row: once per place in the rows drawn ("nearest": no scroll when it is in view already), so ↑/↓, a
		-- relation's click in the sheet and a poll that moves it bring it into view, and a poll that leaves it doesn't
		local listed = (wide or not issueBody) and any
		local cols = if state.view == "board" and listed then Issues.columns(state) else {}
		local ci = Issues.at(state, cols)
		local at = if state.view == "issues" and listed and Issues.of(state) then Issues.spot(state, Issues.rows(state)) else nil
		local shown = if ci then `{state.sel} {cols[ci].id}` else at
		if shown and shown ~= state.revealed then
			local r = Issues.row(state, state.sel)
			cx:frame({ { "reveal", if ci then `{PAGE}.board.cols.{cols[ci].id}.list.{state.sel}` else `{PAGE}.issues.list.tree.{Issues.path(state, r)}`, "nearest" } })
		end
		state.revealed = shown
		-- A reply or answer field showing for a new selection takes the focus, so its caret draws live (a session's
		-- answer field is in its sheet, in the layer).
		-- Ops queued here apply after this view's frame, which adds the field.
		state.field = editorId(main, "main") or (layer and editorId(layer, "layer"))
		-- the field is one line (a structured question's Something else…): ↵ sends there, as ⌘↵ does
		state.oneLine = state.field ~= nil and string.sub(state.field, -10) == ".ask.other"
		local want = state.field and `{state.sel} {state.field}`
		local held = state.dialog or state.settings
		if want and want ~= state.focused and not held then
			cx:frame({ { "focus", state.field } })
		end
		-- while an overlay holds the focus, forget it so the field takes it back when the overlay closes
		state.focused = if held then nil else want
		-- Add label's field takes the focus once drawn
		local wanted = if state.wantFocus == "label" then state.lfield else nil
		if wanted then
			cx:frame({ { "focus", wanted } })
		end
		state.wantFocus = nil
		local bar = statusBar(state)
		return { main = main, dock = if bar then tern.ui.col({ bar }) else nil, layer = layer }
	end,
	event = function(state: any, ev: UiEvent, cx: BlockCx)
		if state.settings then
			settingsEvent(state, ev, cx)
		elseif ev.ev == "action" and ev.act == "settings" then
			openSettings(state, cx) -- the rail's Settings, or window.luau's Roundhouse: Settings in a block open already
		elseif ev.ev == "change" and ev.id == JUMP and ev.value == "settings" then
			openSettings(state, cx)
		elseif ev.ev == "edit" and ev.id == state.field and state.sel and not state.sending[state.sel] then
			-- Native editing: Tern's selection typed or deleted over, or the caret placed by a click. An edit
			-- computed against another text than the draft (len) is stale: dropped.
			if type(ev.from) == "number" and type(ev.to) == "number" and type(ev.cursor) == "number" and ev.len == u16(state.drafts[state.sel] or "") then
				splice(state.drafts, state.cursors, state.sel, ev.from, ev.to, if type(ev.text) == "string" then ev.text else "", ev.cursor)
			end
		elseif ev.ev == "edit" and ev.id ~= nil and (ev.id == state.cfield or ev.id == state.lfield) then
			-- the issue sheet's comment draft or Add label field, edited the same way
			Issues.edit(state, ev)
			cx:render()
		elseif ev.ev == "edit" and (ev.id == FIELD or ev.id == PROJECT_FIELD or ev.id == Names.FIELD) and state.dialog and not (ev.id == PROJECT_FIELD and (state.dialog.kind ~= "setup" or state.dialog.bound)) and not (ev.id == Names.FIELD and state.dialog.kind == "setup") then
			-- the overlay's fields, edited the same way (Set up's Project: unless .kata.toml binds it; the name: Add's)
			local d = state.dialog
			if d.kind == "setup" then
				d.focus = if ev.id == PROJECT_FIELD then "project" else "text"
			elseif d.kind == "add" then
				d.focus = if ev.id == Names.FIELD then "label" else nil
			end
			if type(ev.from) == "number" and type(ev.to) == "number" and type(ev.cursor) == "number" and ev.len == u16(d[dialogField(d)]) then
				dialogEdit(d, ev.from, ev.to, if type(ev.text) == "string" then ev.text else "", ev.cursor)
				cx:render()
			end
		elseif ev.ev == "edit" and ev.id == filterField(state) then
			-- the filter, edited the same way (the Feed's and Issues' field is always there: an edit in it opens the filter)
			state.filter = state.filter or { text = "", carets = {} }
			local f = state.filter
			if type(ev.from) == "number" and type(ev.to) == "number" and type(ev.cursor) == "number" and ev.len == u16(f.text) then
				filterEdit(state, ev.from, ev.to, if type(ev.text) == "string" then ev.text else "", ev.cursor)
			end
			cx:render()
		elseif ev.ev == "focus" and type(ev.id) == "string" then
			-- a click in the issue sheet's comment field (or Add label's) is where the keys go; in any other, they go elsewhere
			if ev.id == state.cfield or ev.id == state.lfield then
				if state.sel and Issues.picked(state) then
					state.typing, state.railFocus = { kind = if ev.id == state.cfield then "comment" else "label", sel = state.sel }, false
				end
			else
				state.typing = nil
			end
			-- a click in the Feed's or Issues' field opens the filter, so what's typed goes there and the page holds the keys
			if ev.id == filterField(state) and not state.filter then
				state.filter, state.railFocus = { text = "", carets = {} }, false
				cx:render()
			end
			-- a click in one of Set up's fields makes it the one the keys edit (a bound Project takes none)
			local d = state.dialog
			if d and d.kind == "setup" and (ev.id == FIELD or (ev.id == PROJECT_FIELD and not d.bound)) then
				d.focus = if ev.id == PROJECT_FIELD then "project" else "text"
			end
			if d and d.kind == "add" and (ev.id == FIELD or ev.id == Names.FIELD) then
				d.focus = if ev.id == Names.FIELD then "label" else nil
			end
			cx:frame({ { "focus", ev.id } })
		elseif (ev.ev == "select" or ev.ev == "activate") and ev.id == INBOX and type(ev.item) == "string" then
			-- an inbox item: a click selects it, a double-click also shows its tab
			local id = string.sub(ev.item, #INBOX + 2)
			if state.data and state.data.ids[id] then
				state.sel, state.railFocus = id, false
				if ev.ev == "activate" then
					reveal(state, cx)
				end
				cx:render()
			end
		elseif ev.ev == "select" and type(ev.id) == "string" and string.match(ev.id, "%.inbox%-filter$") and type(ev.item) == "string" then
			-- the inbox's filter: only that kind's items, a selection it doesn't show dropped
			state.inbox, state.railFocus = ev.item, false
			dropHidden(state)
			cx:render()
		elseif ev.ev == "change" and type(ev.id) == "string" and string.match(ev.id, "%.ask$") and ev.item == "ask" and state.sel then
			-- a structured question's option picked: its answer is the reply, the Something else… draft cleared
			local n = tonumber(ev.value)
			if n then
				state.picks[state.sel], state.drafts[state.sel], state.cursors[state.sel] = n, nil, nil
				cx:render()
			end
		elseif ev.ev == "action" and ev.act == "submit" and type(ev.id) == "string" and string.match(ev.id, "%.ask$") and state.sel then
			-- the questions' own Reply (its submit), with every answer as the user left it: a choice's value or typed text
			local v = if type(ev.value) == "table" then ev.value.ask else nil
			if type(v) == "string" and trim(v) ~= "" then
				local n = tonumber(v)
				local t = state.data and state.data.targets[state.sel]
				if n and t and t.ask and t.ask.options[n] then
					state.picks[state.sel], state.drafts[state.sel], state.cursors[state.sel] = n, nil, nil
				else
					state.drafts[state.sel] = v
				end
			end
			send(state, cx, state.sel)
		elseif ev.ev == "select" and ev.id == TABS and type(ev.item) == "string" then
			switch(state, ev.item)
			state.railFocus = false -- a click on the page's tabs: the page holds the keys
			cx:render()
		elseif ev.ev == "select" and ev.id == LEVEL and (ev.item == "all" or ev.item == "warn" or ev.item == "landed") then
			-- the Feed's level filter: its entries from the first page again
			state.level, state.pages.feed, state.railFocus = ev.item, 1, false
			cx:render()
		elseif ev.ev == "select" and (ev.id == Issues.HEAD .. ".sort" or ev.id == Issues.HEAD .. ".closed") and type(ev.item) == "string" and state.view == "issues" then
			-- the Issues' sort, or Hide / Last N days for closed ones: a selection the rows no longer show dropped
			Issues.ui(state)[if ev.id == Issues.HEAD .. ".sort" then "sort" else "closed"] = ev.item
			state.railFocus = false
			dropHidden(state)
			cx:render()
		elseif ev.ev == "change" and ev.id == Issues.HEAD .. ".status" and type(ev.value) == "string" and state.view == "issues" then
			-- the Issues' status: All, or one status's issues with their ancestors
			Issues.ui(state).status = ev.value
			dropHidden(state)
			cx:render()
		elseif ev.ev == "action" and ev.act == "issues-retry" then
			pollNow() -- a failed issue read: the watcher reads them again
		elseif ev.ev == "action" and ev.act == "issue-retry" then
			-- the issue sheet's Retry: its detail read again
			local r = Issues.picked(state)
			if r then
				Issues.read(state, cx, r)
			end
			cx:render()
		elseif ev.ev == "action" and ev.act == "comment-post" then
			local r = Issues.picked(state)
			if r then
				Issues.post(state, cx, r)
			end
			cx:render()
		elseif ev.ev == "action" and (ev.act == "label-open" or ev.act == "label-close") then
			Issues.openLabel(state, cx, ev.act == "label-open")
		elseif ev.ev == "action" and (ev.act == "label-rm" or ev.act == "label-add") and type(ev.value) == "string" then
			local r = Issues.picked(state)
			if r then
				Issues.label(state, cx, r, string.sub(ev.act, 7), ev.value)
			end
			cx:render()
		elseif ev.ev == "action" and ev.act == "label-add-typed" then
			local r = Issues.picked(state)
			if r then
				Issues.commit(state, cx, r)
			end
			cx:render()
		elseif ev.ev == "select" and type(ev.id) == "string" and string.match(ev.id, "%.att$") and type(ev.item) == "string" and (state.view == "issues" or state.view == "board") then
			-- a file row in the issue sheet's attachments: downloaded to a temporary folder and opened
			local r = Issues.picked(state)
			if r then
				Issues.download(state, cx, r, ev.item)
			end
			cx:render()
		elseif (ev.ev == "select" or ev.ev == "activate") and type(ev.id) == "string" and string.match(ev.id, "%.rel$") and type(ev.item) == "string" and (state.view == "issues" or state.view == "board") then
			-- a parent, child or blocker row in the issue sheet: that issue selected in the list, its detail shown; on the
			-- Board, its card, or in Issues when it has none
			if state.view == "board" and table.find(order(state), ev.item) then
				state.sel = ev.item
			else
				switch(state, "issues")
				Issues.go(state, ev.item)
			end
			state.railFocus = false
			cx:render()
		elseif (ev.ev == "select" or ev.ev == "activate") and (ev.id == PLACES or ev.id == PROJECT_LIST) and type(ev.item) == "string" then
			-- a rail entry: its page, and the rail takes the keys (↑↓ walk it)
			go(state, string.sub(ev.item, #ev.id + 2))
			state.railFocus = true
			cx:render()
		elseif ev.ev == "change" and ev.id == JUMP and type(ev.value) == "string" then
			-- the narrow block's dropdown: the entry chosen's page
			go(state, ev.value)
			cx:render()
		elseif ev.ev == "action" and ev.act == "needs" then
			-- the bar's needs-you count: the Needs you page
			go(state, "needs")
		elseif ev.ev == "action" and type(ev.act) == "string" and ev.id == ALL_MENU then
			-- the head's split menu: Start all or Stop all, as their own buttons did
			allAction(state, cx, ev.act)
		elseif ev.ev == "action" and type(ev.act) == "string" and type(ev.id) == "string" and cardOf(state, ev.id) then
			-- a project card's "…" menu or its right-click: a loop control (Stop asks in its modal), Open or Remove
			local s = cardOf(state, ev.id)
			if ev.act == "open" then
				enter(state, s.dir)
				state.railFocus = false
			elseif ev.act == "slots" then
				if not slotsShown(s.dir) then
					lives[s.dir] = nil -- followed by no panel until now: its preview runs afresh
				end
				state.slotsOpen[s.dir] = true
				refreshLives(latest.data)
			elseif ev.act == "remove" then
				remove(cx, s.dir)
			else
				press(state, cx, s.dir, ev.act)
			end
			cx:render()
		elseif ev.ev == "action" and ev.act == "go-row" and type(ev.value) == "string" then
			-- a session row in a project's Overview card: that project's page, the row selected there
			for _, r in (if state.data then state.data.rows else {}) do
				if r.id == ev.value and enter(state, r.dir) then
					state.sel, state.railFocus = r.id, false
				end
			end
			cx:render()
		elseif ev.ev == "action" and (ev.act == "row" or ev.act == "open-row") and type(ev.value) == "string" then
			-- an agent row of a project's Sessions, a Board card or an Issues row: a click selects it, a double-click also
			-- shows its session's tab, and folds or unfolds an Issues parent
			if state.data and state.data.ids[ev.value] then
				state.sel, state.railFocus = ev.value, false
				if ev.act == "open-row" then
					reveal(state, cx)
					if state.view == "issues" then
						Issues.fold(state)
					end
				end
				if state.view == "issues" and Issues.of(state) then
					state.revealed = Issues.spot(state, Issues.rows(state)) -- a row clicked is in view: no scroll
				end
				cx:render()
			end
		elseif ev.ev == "action" and ev.act == "fold" and type(ev.value) == "string" and state.view == "issues" then
			-- an Issues parent's chevron: its children hidden or shown, the selection left where it was
			local u = Issues.ui(state)
			u.shut[ev.value] = if u.shut[ev.value] then nil else true
			state.railFocus = false
			cx:render()
		elseif ev.ev == "action" and ev.act == "rowmenu" and type(ev.value) == "string" then
			-- an agent row's right-click choice: as a table row's (below), the row selected, then its key run on it
			local name, id = string.match(ev.value, "^(%S+) (.+)$")
			local k = name and state.data and state.data.menuKeys and state.data.menuKeys[name]
			if k and id and state.data.ids[id] then
				state.sel, state.railFocus = id, false
				rowKey(state, cx, k)
				cx:render()
			end
		elseif (ev.ev == "select" or ev.ev == "activate") and type(ev.item) == "string" then
			state.sel, state.railFocus = ev.item, false
			if ev.ev == "activate" then
				-- a double-click: a session's tab, or a project's page
				if not reveal(state, cx) and state.view == "projects" and picked(state) then
					enter(state, picked(state).dir)
				end
			end
			cx:render()
		elseif ev.ev == "action" and ev.act == "reorder" and type(ev.id) == "string" and type(ev.item) == "string" and type(ev.value) == "number" then
			-- a project's grip dragged to another place: the child's id is its container's, a dot, and its key (the row's id)
			for _, x in (if state.data then state.data.sections else {}) do
				if ev.item == ev.id .. "." .. x.row.id then
					moveProject(state, x.dir, ev.value)
				end
			end
			cx:render()
		elseif ev.ev == "action" and ev.act == "open" and type(ev.value) == "string" then
			enter(state, ev.value) -- a project card's Open
			cx:render()
		elseif ev.ev == "action" and ev.act == "back" then
			leave(state) -- window.luau's Open overview
			cx:render()
		elseif ev.ev == "action" and ev.act == "project" and type(ev.value) == "string" then
			openProject(state, cx, ev.value) -- window.luau's Go to project, in a block open already
		elseif ev.ev == "action" and ev.act == "add" then
			addProject(state, cx) -- window.luau's Add project…, in a block open already
		elseif ev.ev == "action" and ev.act == "send" and type(ev.value) == "string" then
			send(state, cx, ev.value)
		elseif ev.ev == "action" and (ev.act == "approve" or ev.act == "reject") and type(ev.value) == "string" then
			decide(state, cx, ev.value, ev.act == "reject")
		elseif ev.ev == "action" and ev.act == "ctl" and type(ev.value) == "string" then
			local act, dir = string.match(ev.value, "^(%S+) (.+)$")
			if act and dir then
				press(state, cx, dir, act)
			end
		elseif ev.ev == "action" and ev.act == "confirm" and type(ev.value) == "string" then
			local act, dir = string.match(ev.value, "^(%S+) (.+)$")
			if act and dir and state.confirm and state.confirm.dir == dir then
				control(state, cx, dir, act)
			end
			cx:render()
		elseif ev.ev == "action" and type(ev.act) == "string" and (ev.act == "all" or string.sub(ev.act, 1, 4) == "all=") then
			-- the head's buttons, Stop all's modal and the update notice (a click splits "all=<act>"), and a palette
			-- command, whose event (cx.session:event) arrives unsplit
			local act = if ev.act == "all" then ev.value else string.sub(ev.act, 5)
			if type(act) == "string" then
				allAction(state, cx, act)
			end
		elseif ev.ev == "action" and ev.act == "all-dismiss" then
			state.all = nil
			cx:render()
		elseif ev.ev == "action" and ev.act == "cancel" then
			state.confirm = nil
			cx:render()
		elseif ev.ev == "action" and ev.act == "sheet-close" then
			state.sel = nil -- the session sheet's close button, as Esc
			cx:render()
		elseif ev.ev == "action" and ev.act == "stop-session" then
			-- the sheet's Stop session asks first, in a confirm modal
			local t = sheetTarget(state)
			if t and t.pane then
				state.confirm = { session = state.sel }
			end
			cx:render()
		elseif ev.ev == "action" and ev.act == "stop-session-ok" then
			stopSession(state, cx)
			cx:render()
		elseif ev.ev == "action" and ev.act == "pick" and type(ev.value) == "string" then
			choose(state, cx, tonumber(ev.value) or 0)
			cx:render()
		elseif ev.ev == "action" and ev.act == "ask-ok" then
			submit(state, cx)
			cx:render()
		elseif ev.ev == "action" and ev.act == "ask-cancel" then
			state.dialog = nil
			cx:render()
		elseif ev.ev == "action" and ev.act == "retry" then
			retry()
		elseif ev.ev == "action" and ev.act == "agents" then -- window.luau's agents changed
			if agentsMoved() then
				pollNow()
			end
		elseif ev.ev == "action" and ev.act == "add-project" then
			addProject(state, cx)
		elseif ev.ev == "action" and ev.act == "remove" and type(ev.value) == "string" then
			remove(cx, ev.value)
		elseif ev.ev == "action" and ev.act == "setup" and type(ev.value) == "string" then
			for _, s in (if state.data then state.data.sections else {}) do
				if s.dir == ev.value and s.setup then
					openSetup(state, cx, s)
				end
			end
		elseif ev.ev == "action" and ev.act == "answered" and type(ev.value) == "string" then
			local ok, v = pcall(tern.json.decode, ev.value)
			if ok and type(v) == "table" and type(v.key) == "string" then
				answered(state, cx, v.key, if type(v.error) == "string" then v.error else nil)
			end
		elseif ev.ev == "action" and ev.act == "reveal" then
			reveal(state, cx)
		elseif ev.ev == "action" and ev.act == "evidence" then
			evidence(state, cx)
		elseif ev.ev == "action" and ev.act == "issue" then
			openIssue(state, cx)
		elseif ev.ev == "action" and (ev.act == "unblock" or ev.act == "unblock-all" or ev.act == "plan") then
			agent(state, cx, ev.act)
		elseif ev.ev == "action" and ev.act == "sync" and type(ev.value) == "string" then
			-- Sync now: `roundhouse sync` in that project (120 s: the source command may be a slow tracker query), one at a
			-- time per project in this block; once it ends a poll brings the state it recorded, and a failure toasts
			local dir = ev.value
			if not state.syncing[dir] then
				local function settle()
					state.syncing[dir] = nil
					pollNow()
					if blocks[cx] then
						cx:render()
					end
				end
				state.syncing[dir] = true
				local ok, err = pcall(roundhouse, { "sync" }, dir, 120000, function(r: any)
					if r.status ~= 0 and blocks[cx] then
						cx:toast("error", "Sync failed", failureText(r, "roundhouse sync", 120000))
					end
					settle()
				end)
				if not ok then
					cx:toast("error", "Sync failed", tostring(err))
					settle()
				else
					cx:render()
				end
			end
		elseif ev.ev == "action" and type(ev.item) == "string" and state.data and state.data.menuKeys and state.data.menuKeys[ev.act] then
			-- a row's right-click choice (towerView's menu): the row becomes the selection, then its key runs on it
			if state.data.ids[ev.item] then
				state.sel = ev.item
				rowKey(state, cx, state.data.menuKeys[ev.act])
				cx:render()
			end
		elseif ev.ev == "action" and ev.act == "setup-done" and type(ev.value) == "string" then
			state.setups[ev.value] = nil
			cx:render()
		elseif ev.ev == "action" and ev.act == "start" and type(ev.value) == "string" then
			openStart(state, cx, ev.value)
		elseif ev.ev == "action" and ev.act == "retry-start" and type(ev.value) == "string" then
			retryStart(state, cx, ev.value)
		elseif ev.ev == "action" and (ev.act == "inc" or ev.act == "dec") and type(ev.id) == "string" and string.match(ev.id, "%.live%-slots .+$") then
			-- a running loop's Slots stepper (livePanel)
			local dir = string.match(ev.id, "%.live%-slots (.+)$") :: string
			local s = section(state, dir)
			if s and s.live then
				local at = state.liveSlots[dir] or s.live.slots
				local n = math.max(1, at + (if ev.act == "inc" then 1 else -1))
				if n ~= at then
					state.liveSlots[dir] = if n == s.live.slots then nil else n
					cx:render()
				end
			end
		elseif ev.ev == "action" and (ev.act == "inc" or ev.act == "dec") and type(ev.id) == "string" then
			local dir = string.match(ev.id, "%.slots (.+)$")
			local st = dir and state.starts[dir]
			local n = st and math.max(1, st.slots + (if ev.act == "inc" then 1 else -1))
			if st and n ~= st.slots then
				st.slots, state.startDir = n, dir
				previewSoon(state, cx, dir :: string)
				cx:render()
			end
		elseif ev.ev == "action" and ev.act == "start-loop" and type(ev.value) == "string" then
			start(state, cx, ev.value)
		elseif ev.ev == "action" and ev.act == "start-cancel" and type(ev.value) == "string" then
			state.starts[ev.value] = nil
			cx:render()
		elseif ev.ev == "action" and ev.act == "live-apply" and type(ev.value) == "string" then
			setSlots(state, cx, ev.value)
			cx:render()
		elseif ev.ev == "action" and ev.act == "live-revert" and type(ev.value) == "string" then
			state.liveSlots[ev.value] = nil
			cx:render()
		elseif ev.ev == "action" and ev.act == "live-close" and type(ev.value) == "string" then
			state.liveSlots[ev.value], state.slotsOpen[ev.value] = nil, nil
			cx:render()
		elseif ev.ev == "action" and ev.act == "unwant" and type(ev.value) == "string" then
			-- Cancel start: a loop that's starting or waiting to restart isn't started again. Once this VM launched its
			-- process the card no longer offers it (a click on a card drawn before that does nothing): Stop stops it.
			if not procs[ev.value] then
				setEntry(ev.value, { run = false })
				due[ev.value] = nil
			end
			cx:render()
		elseif ev.ev == "change" and type(ev.id) == "string" and string.match(ev.id, "%.pager$") and type(ev.value) == "number" then
			state.pages[state.view] = ev.value
			dropHidden(state)
			cx:render()
		elseif ev.ev == "action" and ev.act == "more" and state.data and state.view == "feed" then
			-- the Feed's Show more: one more page of what its filters keep
			state.pages.feed = feedLoaded(state, #feedRows(state)) + 1
			cx:render()
		end
	end,
	key = function(state: any, key: Key, cx: BlockCx): boolean?
		if state.settings then
			return settingsKey(state, key, cx)
		end
		-- An open Add project or Set up overlay takes every key; what it doesn't use does nothing.
		if state.dialog then
			return dialogKey(state, key, cx)
		end
		-- While Stop's (or Stop session's) modal asks, ↵ runs its ↵ choice and Esc cancels; other keys leave it asking.
		if state.confirm then
			if key.name == "enter" then
				if state.confirm.all then
					allAction(state, cx, state.confirm.act)
				elseif state.confirm.session then
					stopSession(state, cx)
				else
					control(state, cx, state.confirm.dir, state.confirm.act)
				end
				return true
			elseif key.name == "escape" then
				state.confirm = nil
				return true
			end
			return true -- every other key does nothing while it asks
		end
		-- Esc closes an Overview card's open Slots panel, putting its field back to the count the loop runs
		if key.name == "escape" and state.scope == "all" and next(state.slotsOpen) then
			for dir in state.slotsOpen do
				state.liveSlots[dir] = nil
			end
			state.slotsOpen = {}
			return true
		end
		-- Tab and ⇧Tab switch views anywhere, an open field included; [ and ] where they aren't typed (below)
		local function step(by: number): boolean
			if not (state.data and #state.data.sections > 0) then
				return false
			end
			local views = viewsOf(state)
			local at = 1
			for i, v in views do
				if v.id == state.view then
					at = i
				end
			end
			switch(state, views[(at - 1 + by) % #views + 1].id)
			return true
		end
		if key.name == "tab" then
			return step(if key.shift then -1 else 1)
		end
		-- While the rail holds the keys (Esc from the page, or a click on it): ↑/↓ show the entry before or after, ↵, → and
		-- Esc give the keys back to the page, and p, s and ⇧S act on the loop of the page shown (rowKey), as there
		if state.railFocus then
			if key.name == "up" or key.name == "down" then
				return railStep(state, if key.name == "down" then 1 else -1)
			elseif key.name == "enter" or key.name == "right" or key.name == "escape" then
				state.railFocus = false
				return true
			elseif key.text == "r" and state.error then
				retry()
				return true
			end
			return rowKey(state, cx, key.text or "")
		end
		-- the issue sheet's comment or Add label field, once clicked into (or opened), takes its keys before the page's
		local typed = Issues.key(state, key, cx)
		if typed ~= nil then
			return typed
		end
		-- `/` and the open filter's keys come before the draft's and the row keys
		local filtered = filterKey(state, key, cx)
		if filtered ~= nil then
			return filtered
		end
		if key.alt and (key.name == "up" or key.name == "down") and nudge(state, if key.name == "down" then 1 else -1) then
			return true
		end
		-- While an issue waiting on you, or a session whose answer field shows, is selected, typing edits
		-- its draft; keys the draft doesn't take (↑/↓) fall through to the row actions.
		local sel = state.sel
		if sel and (isQuestion(sel) or answering(state)) then
			if key.name == "escape" then
				state.sel = nil
				return true
			end
			if key.name == "enter" and (key.meta or key.ctrl or state.oneLine) then
				-- ⌘↵ (↵ in a one-line field): Reply, or Approve on a proposal no question comes with
				local t = state.data and state.data.targets[sel]
				if t and t.proposal and not t.question then
					decide(state, cx, sel, false)
				else
					send(state, cx, sel)
				end
				return true
			end
			-- typed text, a paste, Enter and Backspace act at the kept caret (the end until one is placed)
			if not state.sending[sel] and not ((key.meta or key.ctrl) and key.name ~= "paste") then
				local d = state.drafts[sel] or ""
				local c = state.cursors[sel] or u16(d)
				if key.name == "enter" then
					splice(state.drafts, state.cursors, sel, c, c, "\n")
					return true
				elseif key.name == "backspace" then
					splice(state.drafts, state.cursors, sel, step16(d, c, -1), c, "")
					return true
				elseif key.text then
					splice(state.drafts, state.cursors, sel, c, c, key.text)
					return true
				end
			end
			if key.name ~= "up" and key.name ~= "down" then
				return false
			end
		end
		-- Esc closes the session or issue sheet (the selection goes); where nothing above took it, it gives the rail the keys (it
		-- no longer goes back: the rail is the way to any page)
		if key.name == "escape" then
			if sheetTarget(state) or Issues.picked(state) then
				state.sel = nil
			else
				state.railFocus = true
			end
			return true
		end
		if key.text == "[" or key.text == "]" then
			return step(if key.text == "[" then -1 else 1)
		end
		-- ←/→ page Recent while a row in it is selected, show fewer or more of the Feed, and close or open the selected
		-- Issues parent
		if (key.name == "left" or key.name == "right") and state.data then
			if state.view == "feed" then
				local n = #feedRows(state)
				state.pages.feed = math.clamp(feedLoaded(state, n) + (if key.name == "right" then 1 else -1), 1, math.max(1, math.ceil(n / state.data.feed.size)))
				return true
			elseif state.view == "issues" then
				return Issues.fold(state, key.name == "right")
			elseif state.view == "board" then
				return Issues.step(state, key.name)
			elseif not inRecent(state, state.sel) then
				return false
			end
			local pages, p = pagesOf(state)
			state.pages.sessions = math.clamp(p + (if key.name == "right" then 1 else -1), 1, #pages)
			dropHidden(state)
			return true
		end
		if (key.name == "up" or key.name == "down") and state.view == "board" and state.data then
			return Issues.step(state, key.name)
		end
		if key.name == "up" or key.name == "down" then
			local ids = order(state)
			if #ids == 0 then
				return false
			end
			local at = table.find(ids, state.sel or "")
			at = if at == nil then (if key.name == "down" then 1 else #ids) else math.clamp(at + (if key.name == "down" then 1 else -1), 1, #ids)
			state.sel = ids[at]
			return true
		elseif key.text == "r" and state.error then
			retry() -- Retry on the error card
			return true
		end
		return rowKey(state, cx, if key.name == "enter" then "enter" else key.text or "")
	end,
})
