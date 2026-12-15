--!strict
-- Host half (runs in the daemon). It hands the projects the block lists and the window's agent states (tern.kv
-- `agents`, written by window.luau) to one long-lived `roundhouse tower --watch` (src/tower/tower.js, beside this plugin; see
-- "the tower watcher" in host/watcher.luau), which answers at once when Tern reports a change to a loop session (EVENTS
-- there), the window says its agents changed (and they differ from what the watcher last got), a block opens, or an action
-- or Start runs; whenever a listed loop's state files change (a feed line, a claim, main's check); and every 10 s, the
-- backstop for what neither shows. What it answers feeds:
-- - the `roundhouse.loops` blocks. A block's pane mounts the package's `dashboard` UI (plugin.toml, ui/dashboard.luau, the
--   native dashboard: rail, Overview, Needs you, each project's Sessions, Issues, Board and Feed, the forms and Settings),
--   which draws a model the host hands it and sends back what was pressed. The watcher's answer (H.latest.data: towerView's
--   whole answer, the shell and its per-project reads, in memory) and what the host runs for the UI (H.shellWork,
--   host/shell.luau) make that model (host/dashboard.luau's `model`); each answer and each change of what runs draws every
--   block again. host/block.luau is the block itself, thin: `init`, `model`, `event`, `save`, `title`, `unmount`.
-- - tern.kv `tower`, for the window: `sessions` (pane -> project, issue, role, title), `waiting` (the loop
--   sessions whose agent waits, in pane order, which Next waiting agent picks from: towerView's own),
--   `status` (each running loop's repo and worktree dirs, with its status-line segments), `carly`
--   (towerView's context line and loops export for Carly) and `find` (what window.luau's Find… picks from), set only
--   when kv holds something else.
-- - sidebar.json in this plugin's data folder: towerView's bounded `sidebar` summary, with when it was written, on every
--   answer and outage and again each backstop, for the roundhouse-sidebar package (sidebar/; host/watcher.luau).
-- - the command lenses for `roundhouse next --queue` and `roundhouse waiting` (host/lens.luau), whose rows open an issue
--   through roundhouse://issue, as Find… does: the block's `issue` action (or its init args { "issue", path, id })
--   opens that project's Issues tab with the issue selected.
-- - `cx:status` on each block (towerView's blockStatus): an error, a question waiting on you, else cleared.
-- What to show, in what order, what each row's actions act on and what deserves a toast are decided in towerView, where
-- `bun test` covers it. A watcher that exits, or an answer that can't be drawn, runs `roundhouse tower --outage` (not when
-- env found no bun: that would fail the same way): its kept snapshot drawn stale (towerView's head, rows and status-line
-- segments) until the watcher, started again, answers. If that fails too the old answer stays with the error (Retry starts
-- the watcher at once); a process killed at its timeout says so (failureText). With nothing to draw the dashboard shows a
-- skeleton until the first answer, an empty state with Add project while no project is listed, or that error.
--
-- The projects it lists are the plugin's, in tern.kv PROJECTS ({ {path} }, each a main checkout), shown whether or not
-- their loop runs. Adding one (`project add`, which binds kata first), Set up (`project setup`: roundhouse init with the
-- check and the kata Project), Remove (only drops the entry), Sync now (`roundhouse sync`) and a move in the list are
-- requests the dashboard sends (host/shell.luau's proj, host/projects.luau).
--
-- Start (a listed, set-up, stopped project) keeps the slot count (the project's kv entry keeps the last one used; else 2)
-- and marks the project to keep running: the host half runs its loop headless, with no tab or pane of its own, and keeps
-- it running (see "keeping loops running" in host/supervisor.luau). The dashboard's launch preview is `roundhouse
-- --dry-run --json` for a count (H.shellWork's preview). Its row and card show it starting (Cancel start drops the mark
-- until the loop's process is launched; from then on it's stopped, not cancelled), then running or the loop's startup error.
--
-- A running loop's controls (towerView's `controls`): Pause or Resume, Restart (a listed project's loop) and Stop, each
-- running `roundhouse <flags>` in the repo (host/selection.luau's control) after the dashboard asked its own questions
-- (Stop now or Let them finish: the choice arrives chosen). A loop stopped from here stays shown, as stopped, until it
-- runs again (`--keep`). Restart runs `--stop --now`, then keeps the project running with the loop's slots and session
-- (keepRunning); the supervisor starts the next loop once the detached one is gone. The head's Start all, Stop all and
-- Restart all, the update notice's Restart and the palette's commands (window.luau) run one project's action on each
-- listed project towerView's `all` names (allAction); the head lists the projects whose action failed. A running loop that
-- isn't draining (towerView's `live`) has its Slots changed by `roundhouse --slots N` in the repo (setSlots), and the
-- project's kv entry follows the count the loop runs, so a restart keeps it.
--
-- Needs you answers run through host/selection.luau (send, decide, agent): a reply runs `roundhouse reply <id> -m <text>`
-- in the repo, an omp question's answer `roundhouse answer <run> --ask <ask> -m <text>` (no interrupt: its omp takes the
-- answer as a queued message), a proposal's Approve and Reject `roundhouse approve`; Unblock with agent and Plan with agent
-- open an omp tab. The palette's Answer waiting agent… sends the same command through the block's `answer-live` action (or
-- its init args).
--
-- Window-only effects go through routes window.luau claims: roundhouse://focus/<pane> shows a Tern tab,
-- roundhouse://browse/<url> opens kata's web UI in a browser block beside the block. A loop's alerts toast once, as error
-- toasts naming the project, like the other notices (towerView's toast: notices new at once share one, at the most severe
-- one's level), but for a live approval Tern lists as waiting: Tern announces it.
-- A plugin reload or Tern restart starts each open block again from what its save returned: its navigation. Its first
-- answer drops a selection or project that's gone. A Tern restart runs a loop session's omp again on its own session
-- (reopen: the `--session-id` it started with dropped).
--
-- The host half is the modules under host/, required here in order: each one's header says what it holds. base comes
-- first (what they share, and how); block last (the block itself, over the rest).
require("./host/base")
require("./host/supervisor")
require("./host/watcher")
require("./host/reopen")
require("./host/projects")
require("./host/start")
require("./host/selection")
require("./host/settings")
require("./host/shell")
require("./host/dashboard")
require("./host/lens")
require("./host/block")
